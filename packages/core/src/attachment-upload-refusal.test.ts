import { afterEach, describe, expect, it } from 'vitest';
import type { AppData, Attachment, Task } from './types';
import { mergeAppData } from './sync';
import { normalizeAppData } from './sync-normalization';
import { areSyncPayloadsEqual, findPendingAttachmentUploads, sanitizeAppDataForRemote } from './sync-helpers';
import {
    AttachmentUploadRefusedError,
    clearAttachmentUploadGiveUps,
    countNeverUploadedRefusal,
    createAttachmentUploadFailureLedger,
    getAttachmentUploadNoteKey,
    getHeldUploadRetryAt,
    isNeverUploadedAttachmentRefusedHere,
    isPermanentAttachmentUploadRefusal,
    recordDownloadTooLargeHere,
    recordHeldUploads,
    recordNeverUploadedAttachmentRefusal,
    withholdOversizedUploads,
} from './attachment-upload-refusal';
import { assertBufferedAttachmentUploadSize } from './attachment-transfer';
import { consoleLogger, setLogger } from './logger';

const T0 = '2026-07-01T00:00:00.000Z';
const T1 = '2026-07-02T00:00:00.000Z';
const refused: Attachment = { id: 'x', kind: 'file', title: 'p.jpg', uri: 'file:///a/p.jpg', localStatus: 'available', createdAt: T0, updatedAt: T0 };
const task = (attachments?: Attachment[]): Task => ({
    id: 't1', title: 'T', status: 'inbox', tags: [], contexts: [], createdAt: T0, updatedAt: T0, rev: 1, revBy: 'a',
    ...(attachments ? { attachments } : {}),
} as Task);
const doc = (owner: Task): AppData => normalizeAppData({ tasks: [owner], projects: [], sections: [], areas: [], people: [], settings: {} } as AppData);
const refuseThreeTimes = (attachment: Attachment) => {
    for (let attempt = 0; attempt < 3; attempt += 1) recordNeverUploadedAttachmentRefusal(attachment);
};

afterEach(() => clearAttachmentUploadGiveUps());

describe('never-uploaded attachment refused by the server', () => {
    it('classifies only refusals of these bytes or this account as permanent', () => {
        for (const status of [403, 413, 415]) expect(isPermanentAttachmentUploadRefusal({ status })).toBe(true);
        for (const status of [401, 404, 408, 429, 500, 503]) expect(isPermanentAttachmentUploadRefusal({ status })).toBe(false);
        expect(isPermanentAttachmentUploadRefusal(new AttachmentUploadRefusedError('weak ETag'))).toBe(true);
        expect(isPermanentAttachmentUploadRefusal(new Error('network'))).toBe(false);
    });

    it('counts only rows never uploaded and forgets the count when the row changes', () => {
        const replacement = { ...refused, cloudKey: 'attachments/x.jpg', pendingContentUpload: true };
        refuseThreeTimes(replacement);
        expect(isNeverUploadedAttachmentRefusedHere(replacement)).toBe(false);

        recordNeverUploadedAttachmentRefusal(refused);
        recordNeverUploadedAttachmentRefusal(refused);
        expect(isNeverUploadedAttachmentRefusedHere(refused)).toBe(false);
        expect(recordNeverUploadedAttachmentRefusal(refused)).toEqual({ attempts: 3, reachedLimit: true });
        expect(isNeverUploadedAttachmentRefusedHere(refused)).toBe(true);
        expect(isNeverUploadedAttachmentRefusedHere({ ...refused, updatedAt: T1 })).toBe(false);
        expect(isNeverUploadedAttachmentRefusedHere({ ...refused, contentRev: 2 })).toBe(false);
        expect(isNeverUploadedAttachmentRefusedHere({ ...refused, pendingContentUpload: true })).toBe(true);
        expect(findPendingAttachmentUploads(doc(task([{ ...refused, pendingContentUpload: true }])))).toEqual([]);
        expect(findPendingAttachmentUploads(doc(task([replacement])))).toHaveLength(1);
        expect(isNeverUploadedAttachmentRefusedHere({ ...refused, cloudKey: 'attachments/x.jpg' })).toBe(false);
    });

    it('keeps the row on this device through another device editing the owner, and both devices settle without writes', () => {
        refuseThreeTimes(refused);
        type Device = { data: AppData };
        const remote: { doc: AppData | null } = { doc: null };
        const sync = (device: Device): boolean => {
            const merged = remote.doc ? mergeAppData(device.data, remote.doc) : device.data;
            device.data = merged;
            const next = sanitizeAppDataForRemote(merged);
            const wrote = !remote.doc || !areSyncPayloadsEqual(next, remote.doc);
            if (wrote) remote.doc = next;
            return wrote;
        };
        const a: Device = { data: doc(task([refused])) };
        const b: Device = { data: doc(task()) };

        expect(findPendingAttachmentUploads(a.data)).toEqual([]);
        sync(a);
        sync(b);
        b.data = { ...b.data, tasks: b.data.tasks.map((owner) => ({ ...owner, title: 'Edited on B', updatedAt: T1, rev: 2, revBy: 'b' })) };
        expect(sync(b)).toBe(true);
        sync(a);

        expect([sync(a), sync(b), sync(a), sync(b)]).toEqual([false, false, false, false]);
        expect(a.data.tasks[0]!.title).toBe('Edited on B');
        expect(a.data.tasks[0]!.attachments).toEqual([expect.objectContaining({ id: 'x', uri: 'file:///a/p.jpg' })]);
        expect(a.data.tasks[0]!.attachments![0]!.deletedAt).toBeUndefined();
        expect(b.data.tasks[0]!.attachments ?? []).toEqual([]);
    });
});

describe('attachment upload failure ledger', () => {
    it('keeps a first upload on this device only on the third failure and logs only the id', () => {
        const ledger = createAttachmentUploadFailureLedger();
        const first = { ...refused };

        expect(ledger.recordFailure(first, 'server_rejected')).toMatchObject({ attempts: 1, reachedLimit: false });
        expect(ledger.mayUpload(first)).toBe(true);
        expect(ledger.recordFailure(first, 'server_rejected')).toMatchObject({ attempts: 2, reachedLimit: false });
        const third = ledger.recordFailure(first, 'server_rejected');

        expect(third).toMatchObject({
            attempts: 3,
            reachedLimit: true,
            mutated: false,
            logFields: { releaseCheck: 'v1.4.0/attachment-upload-refused-terminal', attempts: '3' },
        });
        expect(third.logMessage).toContain('for x [attempt 3/3]; keeping it on this device only');
        expect(third.logMessage).not.toContain('p.jpg');
        expect(first).toEqual(refused);
        expect(ledger.mayUpload(first)).toBe(false);
        expect(isNeverUploadedAttachmentRefusedHere(first)).toBe(true);
        expect(ledger.mayUpload({ ...first, updatedAt: T1 })).toBe(true);
    });

    it('keeps a never-uploaded row the server refused live, out of the remote document and not pending', () => {
        const ledger = createAttachmentUploadFailureLedger();
        const data = doc(task([{ ...refused }]));
        const row = data.tasks[0]!.attachments![0]!;
        for (let attempt = 0; attempt < 3; attempt += 1) ledger.recordFailure(row, 'server_file_too_large');

        expect(row.deletedAt).toBeUndefined();
        expect(row.localStatus).toBe('available');
        expect(findPendingAttachmentUploads(data)).toEqual([]);
        expect(sanitizeAppDataForRemote(data).tasks[0]!.attachments ?? []).toEqual([]);
    });

    it('lets a backend activation probe retry a row another server refused, but not past three failures here', () => {
        const ledger = createAttachmentUploadFailureLedger();
        refuseThreeTimes(refused);

        expect(ledger.mayUpload(refused, { activationProbe: true })).toBe(true);
        expect(ledger.mayUpload(refused)).toBe(false);

        const replacement = { ...refused, cloudKey: 'attachments/x.jpg', fileHash: 'a'.repeat(64), pendingContentUpload: true };
        for (let attempt = 0; attempt < 3; attempt += 1) ledger.recordFailure(replacement, 'server_rejected');
        expect(ledger.mayUpload(replacement, { activationProbe: true })).toBe(false);
    });

    it('still marks an uploaded row unrecoverable on the third failure', () => {
        const ledger = createAttachmentUploadFailureLedger();
        const uploaded = { ...refused, cloudKey: 'attachments/x.jpg' };
        for (let attempt = 0; attempt < 2; attempt += 1) ledger.recordFailure(uploaded, 'server_rejected');
        const third = ledger.recordFailure(uploaded, 'server_rejected');

        expect(third).toMatchObject({ reachedLimit: true, mutated: true });
        expect(third.logMessage).toContain('marking attachment unrecoverable');
        expect(uploaded.deletedAt).toBeDefined();
        expect(uploaded.cloudKey).toBeUndefined();
    });

    it('keeps a refused replacement pending until its content changes or it uploads', () => {
        const ledger = createAttachmentUploadFailureLedger();
        const replacement = { ...refused, cloudKey: 'attachments/x.jpg', fileHash: 'a'.repeat(64), pendingContentUpload: true };
        for (let attempt = 0; attempt < 3; attempt += 1) ledger.recordFailure(replacement, 'server_rejected');

        expect(replacement).toMatchObject({ cloudKey: 'attachments/x.jpg', pendingContentUpload: true });
        expect(replacement.deletedAt).toBeUndefined();
        expect(ledger.mayUpload(replacement)).toBe(false);
        expect(ledger.mayUpload({ ...replacement, fileHash: 'b'.repeat(64) })).toBe(true);
        for (let attempt = 0; attempt < 3; attempt += 1) ledger.recordFailure(replacement, 'server_rejected');
        ledger.succeeded(replacement.id);
        expect(ledger.mayUpload(replacement)).toBe(true);
    });

    it('never counts an activation probe or a passing refusal', () => {
        for (let attempt = 0; attempt < 3; attempt += 1) {
            expect(countNeverUploadedRefusal(refused, { status: 413 }, true)).toBe(false);
            expect(countNeverUploadedRefusal(refused, { status: 503 }, false)).toBe(false);
        }
        expect(isNeverUploadedAttachmentRefusedHere(refused)).toBe(false);
        expect(countNeverUploadedRefusal(refused, { status: 413 }, false)).toBe(false);
        expect(countNeverUploadedRefusal(refused, { status: 413 }, undefined)).toBe(false);
        expect(countNeverUploadedRefusal(refused, { status: 413 }, false)).toBe(true);
    });
});

describe('attachment upload give-ups cleared line', () => {
    const clearLines = (act: () => void): number => {
        const logged: string[] = [];
        setLogger((payload) => { logged.push(JSON.stringify(payload)); });
        try {
            act();
        } finally {
            setLogger(consoleLogger);
        }
        return logged.filter((line) => line.includes('v1.4.0/attachment-give-ups-cleared')).length;
    };

    it('logs only when a live count is reset', () => {
        const ledger = createAttachmentUploadFailureLedger();
        const uploaded = { ...refused, cloudKey: 'attachments/x.jpg' };
        const replacement = { ...uploaded, fileHash: 'a'.repeat(64), pendingContentUpload: true };
        clearAttachmentUploadGiveUps();

        ledger.recordFailure(refused, 'server_rejected');
        ledger.succeeded(refused.id);
        expect(clearLines(clearAttachmentUploadGiveUps)).toBe(0);

        for (let attempt = 0; attempt < 3; attempt += 1) ledger.recordFailure({ ...uploaded }, 'server_rejected');
        expect(clearLines(clearAttachmentUploadGiveUps)).toBe(0);

        ledger.recordFailure(replacement, 'server_rejected');
        expect(ledger.mayUpload({ ...replacement, fileHash: 'b'.repeat(64) })).toBe(true);
        expect(clearLines(clearAttachmentUploadGiveUps)).toBe(0);

        ledger.recordFailure(refused, 'server_rejected');
        expect(clearLines(clearAttachmentUploadGiveUps)).toBe(1);
        ledger.succeeded(refused.id);
        expect(clearLines(clearAttachmentUploadGiveUps)).toBe(0);

        recordNeverUploadedAttachmentRefusal(refused);
        expect(clearLines(clearAttachmentUploadGiveUps)).toBe(1);
        expect(clearLines(clearAttachmentUploadGiveUps)).toBe(0);
    });
});

describe('a file a finished sync left on this device', () => {
    const NOW = Date.parse('2026-07-03T00:00:00.000Z');
    const waitMinutes = (nowMs: number) => (Date.parse(getHeldUploadRetryAt() ?? '') - nowMs) / 60_000;

    it('tries again after a growing wait and then stops', () => {
        const waits: number[] = [];
        let now = NOW;
        for (let round = 0; round < 20; round += 1) {
            recordHeldUploads([refused], now);
            const retryAt = getHeldUploadRetryAt();
            if (!retryAt) break;
            waits.push(waitMinutes(now));
            now = Date.parse(retryAt) + 1_000;
        }

        expect(waits).toEqual([1, 2, 4, 8, 10, 10]);
        recordHeldUploads([refused], now + 3_600_000);
        expect(getHeldUploadRetryAt()).toBeUndefined();
        expect(getAttachmentUploadNoteKey(refused)).toBe('attachments.notUploadedYet');
    });

    it('does not use up its tries when other syncs run during the wait', () => {
        for (let second = 0; second < 50; second += 1) recordHeldUploads([{ ...refused }], NOW + second * 1_000);
        expect(getHeldUploadRetryAt()).toBe(new Date(NOW + 60_000).toISOString());
    });

    it('starts the tries again for a new file and after a corrected clock', () => {
        recordHeldUploads([refused], NOW);
        recordHeldUploads([refused], NOW + 61_000);
        expect(waitMinutes(NOW + 61_000)).toBe(2);
        recordHeldUploads([refused, { ...refused, id: 'y' }], NOW + 62_000);
        expect(waitMinutes(NOW + 62_000)).toBe(1);

        const yearBefore = NOW - 365 * 86_400_000;
        recordHeldUploads([refused, { ...refused, id: 'y' }], yearBefore);
        expect(waitMinutes(yearBefore)).toBe(2);
    });

    it('is named on the file until it uploads, changes, or the sync settings change', () => {
        expect(getAttachmentUploadNoteKey(refused)).toBeNull();
        recordHeldUploads([refused], NOW);
        expect(getAttachmentUploadNoteKey(refused)).toBe('attachments.notUploadedYet');
        expect(getAttachmentUploadNoteKey({ ...refused, id: 'added-later' })).toBeNull();
        expect(getAttachmentUploadNoteKey({ ...refused, updatedAt: T1 })).toBeNull();
        expect(getAttachmentUploadNoteKey({ ...refused, cloudKey: 'attachments/x.jpg' })).toBeNull();
        recordHeldUploads([{ ...refused, cloudKey: 'attachments/x.jpg' }], NOW);
        expect(getHeldUploadRetryAt()).toBeUndefined();
        recordHeldUploads([refused], NOW);

        refuseThreeTimes(refused);
        expect(getAttachmentUploadNoteKey(refused)).toBe('attachments.serverRefused');

        clearAttachmentUploadGiveUps();
        expect(getAttachmentUploadNoteKey(refused)).toBeNull();
        expect(getHeldUploadRetryAt()).toBeUndefined();

        recordHeldUploads([refused], NOW);
        recordHeldUploads([], NOW);
        expect(getAttachmentUploadNoteKey(refused)).toBeNull();
        expect(getHeldUploadRetryAt()).toBeUndefined();
    });
});

describe('a file that is over the size limit of the sync method', () => {
    const file = (id: string, patch: Partial<Attachment> = {}): Attachment => ({ ...refused, id, uri: `file:///a/${id}`, ...patch });
    const synced = { cloudKey: 'attachments/k', contentSize: 9, contentMtimeMs: 1 };
    const screen = async (rows: Attachment[], sizes: Record<string, number | 'unmeasurable'>) => {
        const byId = new Map(rows.map((row) => [row.id, row]));
        await withholdOversizedUploads(byId, {
            statFile: async ({ id }) => (typeof sizes[id] === 'number' ? { size: sizes[id], mtimeMs: 1 } : null),
            isPresent: async ({ id }) => id in sizes,
            assertUploadStat: (stat) => assertBufferedAttachmentUploadSize(stat?.size ?? NaN, 5),
        });
        return [...byId.keys()];
    };

    it('leaves out only files that need an upload and cannot get one', async () => {
        const rows = [
            file('fits'), file('too-large'), file('edited', { ...synced, contentSize: 8 }), file('waiting', { ...synced, pendingContentUpload: true }),
            file('unchanged', synced), file('never-measured', { cloudKey: 'attachments/k' }), file('unmeasurable'), file('not-here', synced),
            file('removed', { deletedAt: T1 }), file('link', { kind: 'link' }), file('web', { uri: 'https://a.example/f' }),
        ];
        const sizes = { fits: 5, 'too-large': 6, edited: 9, waiting: 9, unchanged: 9, 'never-measured': 9, unmeasurable: 'unmeasurable', removed: 9, link: 9, web: 9 } as const;

        expect(await screen(rows, sizes)).toEqual(['fits', 'unchanged', 'not-here', 'removed', 'link', 'web']);
        expect(rows.filter((row) => getAttachmentUploadNoteKey(row) === 'attachments.fileTooLarge').map((row) => row.id)).toEqual(['too-large', 'edited', 'waiting']);
    });

    it('drops the sign when the file fits, changes, or the sync settings change, and logs a file once', async () => {
        const logged: string[] = [];
        setLogger((payload) => { logged.push(JSON.stringify(payload)); });
        try {
            for (let pass = 0; pass < 3; pass += 1) await screen([file('a')], { a: 6 });
            expect(logged.filter((line) => line.includes('v1.4.2/oversized-file-held'))).toHaveLength(1);
        } finally {
            setLogger(consoleLogger);
        }
        expect(getAttachmentUploadNoteKey(file('a'))).toBe('attachments.fileTooLarge');
        expect(getAttachmentUploadNoteKey(file('a', { updatedAt: T1 }))).toBeNull();
        expect(await screen([file('a')], { a: 5 })).toEqual(['a']);
        expect(getAttachmentUploadNoteKey(file('a'))).toBeNull();

        await screen([file('a')], { a: 6 });
        clearAttachmentUploadGiveUps();
        expect(getAttachmentUploadNoteKey(file('a'))).toBeNull();
    });
});

describe('a file that is too large to download here', () => {
    const synced = { id: 'big', kind: 'file' as const, title: 'big.pdf', uri: '', createdAt: T1, updatedAt: T1, cloudKey: 'attachments/big.pdf', fileHash: 'a'.repeat(64), contentRev: 2 };

    it('has a note until another version replaces it or the sync settings change, and is logged once per version', () => {
        const logged: string[] = [];
        setLogger((payload) => { logged.push(JSON.stringify(payload)); });
        try {
            for (let pass = 0; pass < 3; pass += 1) recordDownloadTooLargeHere(synced);
        } finally {
            setLogger(consoleLogger);
        }
        expect(logged.filter((line) => line.includes('v1.4.2/download-too-large-here'))).toHaveLength(1);
        expect(getAttachmentUploadNoteKey({ ...synced, updatedAt: 'later', uri: 'file:///old-copy.pdf' })).toBe('attachments.tooLargeToDownload');
        expect(getAttachmentUploadNoteKey({ ...synced, fileHash: 'b'.repeat(64) })).toBeNull();
        expect(getAttachmentUploadNoteKey({ ...synced, contentRev: 3 })).toBeNull();
        expect(getAttachmentUploadNoteKey({ ...synced, id: 'other' })).toBeNull();

        clearAttachmentUploadGiveUps();
        expect(getAttachmentUploadNoteKey(synced)).toBeNull();
    });
});
