import { describe, expect, it, vi } from 'vitest';
import type { AppData, Attachment } from './types';
import { runAttachmentTransferLifecycle } from './attachment-transfer';
import { assertNoPendingAttachmentContentReplacements, sanitizeAppDataForRemote } from './sync-helpers';
import { mergeAppData } from './sync';
import { consoleLogger, setLogger, type LogPayload } from './logger';
import { toAttachments } from './entity-sync-schema';


const OLD = 'a'.repeat(64);
const NEW = 'b'.repeat(64);
const EDIT = 'c'.repeat(64);
const BACKUP = 'd'.repeat(64);
const AT = '2026-01-01T00:00:00.000Z';
const LATER = '2026-01-02T00:00:00.000Z';

const base = (over: Partial<Attachment>): Attachment => ({
    id: 'att-1', kind: 'file', title: 'f.txt', uri: '/managed/att-1.txt', cloudKey: 'attachments/att-1.txt',
    localStatus: 'available', createdAt: AT, updatedAt: AT,
    ...over,
} as Attachment);

type Disk = { hash: string; stat: { mtimeMs: number; size: number } };

const pass = (attachment: Attachment, phase: 'prepare' | 'post-merge', disk: Disk, extra: {
    onDownload?: ReturnType<typeof vi.fn>;
    onUpload?: ReturnType<typeof vi.fn>;
    afterDownload?: () => void;
} = {}) => {
    const onDownload = extra.onDownload ?? vi.fn(async () => { extra.afterDownload?.(); return true; });
    return runAttachmentTransferLifecycle({
        attachmentsById: new Map([[attachment.id, attachment]]),
        getLocalFilePresence: async () => 'present',
        onUpload: extra.onUpload ?? vi.fn(async () => true),
        onUploadError: vi.fn(),
        onDownload: onDownload as never,
        onDownloadError: vi.fn(),
        deferUploads: phase === 'prepare',
        contentChangePhase: phase,
        getLocalFileStat: async () => ({ ...disk.stat }),
        computeLocalFileHash: async () => disk.hash,
        createUploadSnapshot: async () => ({
            sourcePath: '/private/snap', fileHash: disk.hash, stat: { ...disk.stat }, dispose: async () => undefined,
        }),
        requireUploadSnapshot: true,
    });
};

const docWith = (attachment: Attachment): AppData => ({
    tasks: [{ id: 't1', title: 't', status: 'next', tags: [], contexts: [], createdAt: AT, updatedAt: AT, rev: 1, revBy: 'a',
        attachments: [attachment] } as never],
    projects: [], sections: [], areas: [], people: [], settings: {},
} as unknown as AppData);
const attachmentOf = (data: AppData): Attachment => data.tasks[0].attachments![0];

describe('a remote attachment version merged but not installed yet', () => {
    it('is marked by the merge with the bytes this device holds, and the mark never leaves the device', () => {

        const local = docWith(base({ fileHash: OLD, contentRev: 1, contentMtimeMs: 1000, contentSize: 10 }));
        const incoming = docWith(base({ fileHash: NEW, contentRev: 2, uri: '', localStatus: undefined, updatedAt: LATER }));
        const merged = attachmentOf(mergeAppData(local, incoming));
        expect(merged).toMatchObject({ fileHash: NEW, contentRev: 2, staleContentHash: OLD });
        expect(merged.contentMtimeMs).toBeUndefined();
        expect(attachmentOf(sanitizeAppDataForRemote(docWith(merged))).staleContentHash).toBeUndefined();

        expect(attachmentOf(mergeAppData(local, docWith(base({ fileHash: OLD, contentRev: 1, uri: '' })))).staleContentHash).toBeUndefined();
    });

    it('is not uploaded as this device\'s own edit by the next prepare pass; the post-merge pass installs over exactly it', async () => {
        const winner = base({ fileHash: NEW, contentRev: 2, staleContentHash: OLD });
        const disk: Disk = { hash: OLD, stat: { mtimeMs: 1000, size: 10 } };
        const lines: LogPayload[] = [];
        setLogger((payload) => { lines.push(payload); });
        let afterPrepare: Attachment;
        try {
            afterPrepare = (await pass(winner, 'prepare', disk)).patches.get('att-1') ?? winner;
        } finally { setLogger(consoleLogger); }
        expect(afterPrepare.pendingContentUpload).toBeUndefined();
        expect(afterPrepare).toMatchObject({ fileHash: NEW, contentRev: 2 });
        expect(lines.filter((line) => line.context?.releaseCheck === 'v1.3.7/attachment-remote-winner-pending')
            .map((line) => line.context?.attachmentId)).toEqual(['att-1']);
        const onDownload = vi.fn(async () => { disk.hash = NEW; return true; });
        const installed = (await pass(afterPrepare, 'post-merge', disk, { onDownload })).patches.get('att-1')!;
        expect(onDownload).toHaveBeenCalledWith(expect.objectContaining({ fileHash: NEW }), { kind: 'present', sha256: OLD });

        expect(installed.staleContentHash).toBeUndefined();
        expect(installed.contentMtimeMs).toBe(1000);
    });

    it('A: a restored backup without recorded stats records the disk bytes and uploads them (stale-review P1-1)', async () => {
        const disk: Disk = { hash: EDIT, stat: { mtimeMs: 2000, size: 20 } };
        const restored = base({ fileHash: BACKUP, contentRev: 5, pendingContentUpload: true });
        const prepared = (await pass(restored, 'prepare', disk)).patches.get('att-1') ?? restored;
        expect(prepared).toMatchObject({ fileHash: EDIT, pendingContentUpload: true, contentMtimeMs: 2000 });
        const onUpload = vi.fn(async () => true);
        const posted = (await pass(prepared, 'post-merge', disk, { onUpload })).patches.get('att-1') ?? prepared;
        expect(onUpload).toHaveBeenCalledTimes(1);
        expect(() => assertNoPendingAttachmentContentReplacements(docWith(posted))).not.toThrow();
    });

    it('B: an edit saved right after the winner was installed stays this device\'s edit (stale-review P2-1)', async () => {
        const disk: Disk = { hash: OLD, stat: { mtimeMs: 1000, size: 10 } };
        const winner = base({ fileHash: NEW, contentRev: 2, staleContentHash: OLD });
        const installed = (await pass(winner, 'post-merge', disk, {
            afterDownload: () => { disk.hash = EDIT; disk.stat = { mtimeMs: 3000, size: 30 }; },
        })).patches.get('att-1') ?? winner;
        expect(installed.contentMtimeMs).toBeUndefined();
        const prepared = (await pass(installed, 'prepare', disk)).patches.get('att-1') ?? installed;
        expect(prepared).toMatchObject({ fileHash: EDIT, contentRev: 3, pendingContentUpload: true });
    });

    it('C: an in-place edit from before recorded stats existed is still this device\'s edit (stale-review P2-2)', async () => {
        const disk: Disk = { hash: EDIT, stat: { mtimeMs: 3000, size: 30 } };
        const legacy = base({ fileHash: OLD });
        const prepared = (await pass(legacy, 'prepare', disk)).patches.get('att-1') ?? legacy;
        expect(prepared).toMatchObject({ fileHash: EDIT, pendingContentUpload: true });
    });

    it('a later edit of the not-yet-installed file is this device\'s edit again', async () => {
        const disk: Disk = { hash: EDIT, stat: { mtimeMs: 3000, size: 30 } };
        const winner = base({ fileHash: NEW, contentRev: 2, staleContentHash: OLD });
        const prepared = (await pass(winner, 'prepare', disk)).patches.get('att-1') ?? winner;
        expect(prepared).toMatchObject({ fileHash: EDIT, contentRev: 3, pendingContentUpload: true });
        expect(prepared.staleContentHash).toBeUndefined();
    });

    it('survives this device\'s own storage (the attachments column) and nothing else', () => {
        expect(toAttachments([base({ fileHash: NEW, staleContentHash: OLD.toUpperCase() })])?.[0].staleContentHash).toBe(OLD);
        expect(toAttachments([base({ fileHash: NEW, staleContentHash: 'not-a-hash' })])?.[0].staleContentHash).toBeUndefined();
    });

    it('never applies to this device\'s own pending upload, even with a leftover mark', async () => {
        const disk: Disk = { hash: EDIT, stat: { mtimeMs: 2000, size: 20 } };
        const pending = base({ fileHash: BACKUP, contentRev: 5, pendingContentUpload: true, staleContentHash: EDIT });
        const prepared = (await pass(pending, 'prepare', disk)).patches.get('att-1') ?? pending;
        expect(prepared).toMatchObject({ fileHash: EDIT, pendingContentUpload: true, contentMtimeMs: 2000 });
    });
});

describe('an edited attachment that only the post-merge pass sees', () => {
    const edited = (): Disk => ({ hash: EDIT, stat: { mtimeMs: 3000, size: 30 } });
    const settled = base({ fileHash: OLD, contentRev: 1, contentMtimeMs: 1000, contentSize: 10 });
    const keep = async (row: Attachment, disk: Disk) => {
        const onDownload = vi.fn(async () => true);
        const kept = (await pass(row, 'post-merge', disk, { onDownload })).patches.get('att-1') ?? row;
        expect(onDownload).not.toHaveBeenCalled();
        return kept;
    };

    it('is kept in every such pass, and the next prepare pass sends it', async () => {
        const lines: LogPayload[] = [];
        setLogger((payload) => { lines.push(payload); });
        let kept: Attachment;
        try { kept = await keep(await keep(settled, edited()), edited()); } finally { setLogger(consoleLogger); }

        expect(kept).toMatchObject({ fileHash: OLD, contentRev: 1, staleContentHash: OLD });
        expect(kept.contentMtimeMs).toBeUndefined();
        expect(lines.filter((line) => line.context?.releaseCheck === 'v1.4.2/attachment-edit-kept')).toHaveLength(2);
        expect((await pass(kept, 'prepare', edited())).patches.get('att-1')).toMatchObject({
            fileHash: EDIT, contentRev: 2, pendingContentUpload: true, contentMtimeMs: 3000,
        });
    });

    it('is kept when another device replaced the file in the same sync', async () => {
        const merged = attachmentOf(mergeAppData(docWith(settled), docWith(base({ fileHash: NEW, contentRev: 2, uri: '', updatedAt: LATER }))));

        expect(await keep(merged, edited())).toMatchObject({ fileHash: NEW, contentRev: 2, staleContentHash: OLD });
    });

    it('is kept when another device replaces the file after the first pass kept it', async () => {
        const merged = attachmentOf(mergeAppData(docWith(await keep(settled, edited())), docWith(base({ fileHash: NEW, contentRev: 2, uri: '', updatedAt: LATER }))));

        expect(merged).toMatchObject({ fileHash: NEW, staleContentHash: OLD });
        await keep(merged, edited());
    });

    it('settles again when the user puts the old content back', async () => {
        const back: Disk = { hash: OLD, stat: { mtimeMs: 4000, size: 10 } };
        const row = await keep(settled, edited());

        expect((await pass(row, 'prepare', back)).patches.get('att-1')).toMatchObject({ fileHash: OLD, contentRev: 1, contentMtimeMs: 4000 });
        expect((await pass(row, 'prepare', back)).patches.get('att-1')?.pendingContentUpload).toBeUndefined();
    });

    it('does not hold back the server copy for a row that never recorded what this device has', async () => {
        const onDownload = vi.fn(async () => true);
        await pass(base({ fileHash: NEW, contentRev: 2 }), 'post-merge', edited(), { onDownload });

        expect(onDownload).toHaveBeenCalledTimes(1);
    });
});

describe('an attachment that waits for its first upload', () => {
    const waiting = base({ cloudKey: undefined, fileHash: OLD, pendingContentUpload: true, contentMtimeMs: 1000, contentSize: 10 });
    const prepare = async (row: Attachment, disk: Disk) => {
        const createUploadSnapshot = vi.fn(async () => ({
            sourcePath: '/private/snap', fileHash: disk.hash, stat: { ...disk.stat }, dispose: async () => undefined,
        }));
        const result = await runAttachmentTransferLifecycle({
            attachmentsById: new Map([[row.id, row]]),
            getLocalFilePresence: async () => 'present',
            onUpload: vi.fn(async () => true),
            onUploadError: vi.fn(),
            onDownload: vi.fn(async () => true),
            onDownloadError: vi.fn(),
            deferUploads: true,
            contentChangePhase: 'prepare',
            getLocalFileStat: async () => ({ ...disk.stat }),
            computeLocalFileHash: async () => disk.hash,
            createUploadSnapshot,
            requireUploadSnapshot: true,
        });
        return { row: result.patches.get('att-1') ?? row, reads: createUploadSnapshot.mock.calls.length };
    };

    it('gets the checksum of the new content after an edit, so the upload can finish', async () => {
        const disk: Disk = { hash: EDIT, stat: { mtimeMs: 3000, size: 30 } };
        const lines: LogPayload[] = [];
        setLogger((payload) => { lines.push(payload); });
        let prepared: Attachment;
        try { prepared = (await prepare(waiting, disk)).row; } finally { setLogger(consoleLogger); }

        expect(prepared).toMatchObject({ fileHash: EDIT, contentMtimeMs: 3000, contentSize: 30, pendingContentUpload: true });
        expect(lines.map((line) => line.context?.releaseCheck)).toContain('v1.4.2/waiting-upload-new-content');
        const onUpload = vi.fn(async () => true);
        const sent = (await pass({ ...prepared, cloudKey: undefined }, 'post-merge', disk, { onUpload })).patches.get('att-1');
        expect(onUpload).toHaveBeenCalledTimes(1);
        expect(sent?.pendingContentUpload).toBeUndefined();
    });

    it('is not read again at every sync while the file stays the same', async () => {
        const disk: Disk = { hash: OLD, stat: { mtimeMs: 1000, size: 10 } };
        expect((await prepare(waiting, disk)).reads).toBe(0);
    });

    it('is read once after its time changed without new content', async () => {
        const disk: Disk = { hash: OLD, stat: { mtimeMs: 2000, size: 10 } };
        const lines: LogPayload[] = [];
        setLogger((payload) => { lines.push(payload); });
        try {
            const first = await prepare(waiting, disk);
            expect(first.reads).toBe(1);
            expect(first.row).toMatchObject({ fileHash: OLD, contentMtimeMs: 2000 });
            expect(first.row.staleContentHash).toBeUndefined();
            expect((await prepare(first.row, disk)).reads).toBe(0);
        } finally { setLogger(consoleLogger); }
        expect(lines.filter((line) => line.context?.releaseCheck === 'v1.4.2/waiting-upload-new-content')).toEqual([]);
    });
});

describe('an edit of a file that the server got before this device recorded its checksum', () => {
    const onServer = (over: Partial<Attachment> = {}) => base({ fileHash: OLD, uri: '', localStatus: undefined, ...over });
    const syncOnce = async (row: Attachment, server: Attachment, disk: Disk) => {
        const prepared = (await pass(row, 'prepare', disk)).patches.get(row.id) ?? row;
        const withStoreCopy = mergeAppData(docWith(prepared), docWith(row));
        const merged = attachmentOf(mergeAppData(withStoreCopy, docWith(server)));
        const onDownload = vi.fn(async () => true);
        const onUpload = vi.fn(async () => true);
        const sent = (await pass(merged, 'post-merge', disk, { onDownload, onUpload })).patches.get(row.id) ?? merged;
        return { row: sent, downloads: onDownload.mock.calls.length, uploads: onUpload.mock.calls.length };
    };
    const edited: Disk = { hash: EDIT, stat: { mtimeMs: 3000, size: 30 } };
    const unchanged: Disk = { hash: OLD, stat: { mtimeMs: 1000, size: 10 } };
    const restored = { contentRev: 1, pendingContentUpload: true, fileHash: undefined } as const;

    it.each([
        ['restored and linked to the server', base(restored), onServer({ contentRev: 1 })],
        ['restored and not linked yet', base({ ...restored, cloudKey: undefined }), onServer({ contentRev: 1 })],
        ['restored, and renamed on another device', base({ ...restored, cloudKey: undefined }), onServer({ contentRev: 1, updatedAt: LATER })],
        ['restored with a checksum, and renamed on another device', base({ ...restored, cloudKey: undefined, fileHash: OLD }), onServer({ contentRev: 1, updatedAt: LATER })],
    ])('is sent in the same sync: %s', async (_name, row, server) => {
        const result = await syncOnce(row, server, edited);
        expect(result).toMatchObject({ downloads: 0, uploads: 1, row: { fileHash: EDIT, contentRev: 2, contentMtimeMs: 3000 } });
        expect(result.row.pendingContentUpload).toBeUndefined();
        expect(result.row.staleContentHash).toBeUndefined();
    });

    it.each([
        ['added here', base({ cloudKey: undefined }), onServer()],
        ['added here, and renamed on another device', base({ cloudKey: undefined }), onServer({ updatedAt: LATER })],
    ])('is kept, and the next sync sends it: %s', async (_name, row, server) => {
        const first = await syncOnce(row, server, edited);
        expect(first).toMatchObject({ downloads: 0, uploads: 0 });
        const second = await syncOnce(first.row, server, edited);
        expect(second).toMatchObject({ downloads: 0, uploads: 1, row: { fileHash: EDIT, contentRev: 1 } });
    });

    it('is not replaced when a file that waits without a checksum loses the merge', async () => {
        const merged = attachmentOf(mergeAppData(docWith(base(restored)), docWith(onServer({ contentRev: 1, updatedAt: LATER }))));
        const onDownload = vi.fn(async () => true);
        await pass(merged, 'post-merge', edited, { onDownload });
        expect(onDownload).not.toHaveBeenCalled();
    });

    it('loses its mark with the higher version, so a later version from another device still wins', () => {
        const waiting = base({ ...restored, fileHash: EDIT, staleContentHash: EDIT, contentMtimeMs: 3000, contentSize: 30 });
        const merged = attachmentOf(mergeAppData(docWith(waiting), docWith(onServer({ contentRev: 1 }))));
        expect(merged).toMatchObject({ fileHash: EDIT, contentRev: 2, pendingContentUpload: true });
        expect(merged.staleContentHash).toBeUndefined();
    });

    it('is not assumed by the merge for a file that was linked to the server before', async () => {
        const merged = attachmentOf(mergeAppData(docWith(base({})), docWith(onServer())));
        expect(merged.staleContentHash).toBeUndefined();
        const onDownload = vi.fn(async () => true);
        await pass(merged, 'post-merge', { hash: NEW, stat: { mtimeMs: 1000, size: 10 } }, { onDownload });
        expect(onDownload).toHaveBeenCalledTimes(1);
    });

    it('is not assumed for a file that is not here', () => {
        const absent = base({ cloudKey: undefined, uri: '', localStatus: 'missing' });
        expect(attachmentOf(mergeAppData(docWith(absent), docWith(onServer()))).staleContentHash).toBeUndefined();
    });

    it.each([
        ['added here', base({ cloudKey: undefined }), onServer()],
        ['restored', base({ ...restored, cloudKey: undefined }), onServer({ contentRev: 1 })],
    ])('settles without a new version while the file is unchanged: %s', async (_name, row, server) => {
        const result = await syncOnce(row, server, unchanged);
        expect(result.downloads).toBe(0);
        expect(result.row).toMatchObject({ fileHash: OLD, contentMtimeMs: 1000 });
        expect(result.row.contentRev).toBe(server.contentRev);
        expect(result.row.staleContentHash).toBeUndefined();
    });

    it.each([
        ['linked, unchanged', base(restored), unchanged, OLD],
        ['not linked, unchanged', base({ ...restored, cloudKey: undefined }), unchanged, OLD],
        ['linked, edited', base(restored), edited, EDIT],
        ['not linked, edited', base({ ...restored, cloudKey: undefined }), edited, EDIT],
    ])('wins over other content with the same version number after a restore: %s', async (_name, row, disk, fileHash) => {
        const result = await syncOnce(row, onServer({ fileHash: NEW, contentRev: 1 }), disk);
        expect(result).toMatchObject({ uploads: 1, downloads: 0, row: { fileHash, contentRev: 2 } });
    });

    it.each([
        ['added here', base({ cloudKey: undefined }), 1, unchanged],
        ['restored', base({ ...restored, cloudKey: undefined }), 2, unchanged],
        ['restored and linked', base(restored), 2, unchanged],
        ['restored and edited', base({ ...restored, cloudKey: undefined }), 2, edited],
        ['restored, linked and edited', base(restored), 2, edited],
    ])('never replaces a later version from another device: %s', async (_name, row, contentRev, disk) => {
        const result = await syncOnce(row, onServer({ fileHash: NEW, contentRev }), disk);
        expect(result).toMatchObject({ uploads: 0, downloads: 1, row: { fileHash: NEW, contentRev } });
    });
});

describe('the mark across merges (stale-review2)', () => {
    const Y = 'e'.repeat(64);
    const T3 = '2026-01-03T00:00:00.000Z';
    const docAt = (attachment: Attachment, updatedAt: string): AppData => {
        const data = docWith(attachment);
        (data.tasks[0] as { updatedAt: string }).updatedAt = updatedAt;
        return data;
    };

    const remote = (attachment: Attachment, updatedAt = LATER): AppData => sanitizeAppDataForRemote(docAt(attachment, updatedAt));
    const merge = (localRow: Attachment, incoming: AppData): Attachment => attachmentOf(mergeAppData(docWith(localRow), incoming));

    it('two remote winners in a row keep the first mark while the disk still holds the old bytes (N4)', async () => {
        const local = base({ fileHash: OLD, contentRev: 1, contentMtimeMs: 1000, contentSize: 10 });
        const first = merge(local, remote(base({ fileHash: NEW, contentRev: 2 })));
        const disk: Disk = { hash: OLD, stat: { mtimeMs: 1000, size: 10 } };
        const skipped = (await pass(first, 'prepare', disk)).patches.get('att-1') ?? first;
        const second = merge(skipped, remote(base({ fileHash: Y, contentRev: 3 }), T3));
        expect(second).toMatchObject({ fileHash: Y, contentRev: 3, staleContentHash: OLD });
        const prepared = (await pass(second, 'prepare', disk)).patches.get('att-1') ?? second;
        expect(prepared.pendingContentUpload).toBeUndefined();
        expect(prepared.contentRev).toBe(3);
    });

    it('a same-device merge whose result carries a recorded stat sets no mark, so a later winner never uploads the installed bytes (N1)', async () => {

        const sqlite = base({ fileHash: OLD, contentRev: 1, contentMtimeMs: 1000, contentSize: 10 });
        const reconciled = merge(sqlite, docAt(base({ fileHash: NEW, contentRev: 2, contentMtimeMs: 5000, contentSize: 50 }), LATER));
        expect(reconciled).toMatchObject({ fileHash: NEW, contentMtimeMs: 5000 });
        expect(reconciled.staleContentHash).toBeUndefined();
        const next = merge(reconciled, remote(base({ fileHash: Y, contentRev: 3 }), T3));
        expect(next.staleContentHash).toBe(NEW);
        const disk: Disk = { hash: NEW, stat: { mtimeMs: 5000, size: 50 } };
        const prepared = (await pass(next, 'prepare', disk)).patches.get('att-1') ?? next;
        expect(prepared.pendingContentUpload).toBeUndefined();
        expect(prepared.contentRev).toBe(3);
    });

    it('a successful install clears the mark even when its stat is not recorded (N2)', async () => {
        const winner = base({ fileHash: NEW, contentRev: 2, staleContentHash: OLD });
        const disk: { hash: string; stat: { mtimeMs: number; size: number } } = { hash: OLD, stat: { mtimeMs: 1000, size: 10 } };

        let statReadable = true;
        const installed = (await runAttachmentTransferLifecycle({
            attachmentsById: new Map([[winner.id, winner]]),
            getLocalFilePresence: async () => 'present',
            onUpload: vi.fn(async () => true),
            onUploadError: vi.fn(),
            onDownload: vi.fn(async () => { disk.hash = NEW; statReadable = false; return true; }),
            onDownloadError: vi.fn(),
            contentChangePhase: 'post-merge',
            getLocalFileStat: async () => (statReadable ? { ...disk.stat } : null),
            computeLocalFileHash: async () => disk.hash,
        })).patches.get('att-1') ?? winner;
        expect(installed.contentMtimeMs).toBeUndefined();
        expect(installed.staleContentHash).toBeUndefined();

        const next = merge(installed, remote(base({ fileHash: Y, contentRev: 3 }), T3));
        expect(next.staleContentHash).toBe(NEW);
        disk.stat = { mtimeMs: 5000, size: 50 };
        const prepared = (await pass(next, 'prepare', disk)).patches.get('att-1') ?? next;
        expect(prepared.pendingContentUpload).toBeUndefined();
    });

    it('a download adopted from its target clears the mark like an install, even when its stat is not recorded (D9b W7 + N2)', async () => {
        const winner = base({ fileHash: NEW, contentRev: 2, staleContentHash: OLD, uri: '' });
        const disk = { hash: NEW, stat: { mtimeMs: 1000, size: 10 } };
        const onDownload = vi.fn(async () => true);
        const adopted = (await runAttachmentTransferLifecycle({
            attachmentsById: new Map([[winner.id, winner]]),
            getLocalFilePresence: async () => 'present',
            onUpload: vi.fn(async () => true),
            onUploadError: vi.fn(),
            onDownload,
            onDownloadError: vi.fn(),
            adoptExistingDownload: async (attachment) => { attachment.uri = '/managed/att-1.txt'; return true; },
            contentChangePhase: 'post-merge',
            getLocalFileStat: async () => null,
            computeLocalFileHash: async () => disk.hash,
        })).patches.get('att-1') ?? winner;
        expect(onDownload).not.toHaveBeenCalled();
        expect(adopted.contentMtimeMs).toBeUndefined();
        expect(adopted.staleContentHash).toBeUndefined();
        const next = merge(adopted, remote(base({ fileHash: Y, contentRev: 3 }), T3));
        expect(next.staleContentHash).toBe(NEW);
        const prepared = (await pass(next, 'prepare', disk)).patches.get('att-1') ?? next;
        expect(prepared.pendingContentUpload).toBeUndefined();
    });

    it('a merge with no recorded stat still marks the local identity, which only matches exactly those bytes (N3)', async () => {
        const local = base({ fileHash: OLD, contentRev: 1 });
        const merged = merge(local, remote(base({ fileHash: NEW, contentRev: 2 })));
        expect(merged.staleContentHash).toBe(OLD);
        const prepared = (await pass(merged, 'prepare', { hash: OLD, stat: { mtimeMs: 1000, size: 10 } })).patches.get('att-1') ?? merged;
        expect(prepared.pendingContentUpload).toBeUndefined();
        const edited = (await pass(merged, 'prepare', { hash: EDIT, stat: { mtimeMs: 3000, size: 30 } })).patches.get('att-1') ?? merged;
        expect(edited).toMatchObject({ fileHash: EDIT, contentRev: 3, pendingContentUpload: true });
    });
});
