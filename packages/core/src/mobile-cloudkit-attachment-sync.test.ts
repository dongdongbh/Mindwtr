import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppData, Attachment } from './types';
import { holdRestoreUndoAttachments, resetRestoreUndoAttachmentHold, settingsWithPurgedParentAttachmentDeletes } from './attachment-cleanup';
import { runMobileAttachmentCleanup } from './mobile-attachment-cleanup';
import { clearIdleSyncCycleSnapshot, runSharedSyncCycle } from './sync-run';
import { createMobileAttachmentFiles } from './mobile-attachment-files';
import { createMobileAttachmentCommon, type MobileAttachmentCommonHost } from './mobile-attachment-common';
import { createMobileAttachmentAvailability } from './mobile-attachment-availability';
import { SYNC_BACKEND_KEY } from './sync-storage-keys';
import { setSha256HexProvider } from './attachment-hash';
import { defaultSyncCryptoPrimitives } from './sync-crypto';
import { createMobileCloudKitAttachmentSync, type MobileCloudKitAttachmentAssetPort } from './mobile-cloudkit-attachment-sync';
import { createMemoryFileSystem, createMemoryStorage, createRecordingLog, MANAGED } from './__fixtures__/mobile-attachment-fakes';

const NOW = '2026-10-30T12:00:00.000Z';
const LOCAL = new Uint8Array([1, 2, 3]);
const REMOTE = new Uint8Array([9, 8, 7, 6]);
const TARGET = `${MANAGED}attachment-1.txt`;
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const attachment = (patch: Partial<Attachment> = {}): Attachment => ({
    id: 'attachment-1', kind: 'file', title: 'attachment-1.txt', mimeType: 'text/plain',
    uri: TARGET, localStatus: 'available', createdAt: NOW, updatedAt: NOW, ...patch,
});
const document = (file?: Attachment): AppData => ({
    tasks: [{ id: 'task-1', title: 'Synthetic task', status: 'next', tags: [], contexts: [],
        createdAt: NOW, updatedAt: NOW, attachments: file ? [file] : [] }],
    projects: [], sections: [], areas: [], settings: {},
});
const downloaded = (result: AppData | false) => result && result.tasks[0].attachments?.[0];

const setup = () => {
    const memory = createMemoryFileSystem({ sha256: async bytes => hash(bytes) });
    const { storage } = createMemoryStorage({ [SYNC_BACKEND_KEY]: 'cloudkit' });
    const { log, lines } = createRecordingLog();
    const files = createMobileAttachmentFiles({ fs: memory.fs, storage, log, fetch,
        getSecureConfigValue: async () => null,
        dropboxAuth: { getValidAccessToken: async () => '', forceRefreshAccessToken: async () => '' },
        core: { isSandboxMode: () => false },
    });
    const markReconciled = vi.spyOn(files, 'markAttachmentPresenceReconciled');
    const install = vi.fn<MobileAttachmentCommonHost['installer']['installAttachmentFileGeneration']>(async (stage, target) => {
        await memory.fs.move(stage, target);
        return { status: 'installed' };
    });
    const common = createMobileAttachmentCommon({ fs: memory.fs, files, crypto: defaultSyncCryptoPrimitives,
        encryption: { logSyncEncryptionEvent: async () => {} }, installer: { installAttachmentFileGeneration: install },
        installerMayBeMissing: () => false, timersPaused: () => false, uploads: { createUploadTask: () => null },
    });
    const save = vi.fn<MobileCloudKitAttachmentAssetPort['saveAttachmentAsset']>(async () => undefined);
    const fetchAsset = vi.fn<MobileCloudKitAttachmentAssetPort['fetchAttachmentAsset']>(async (_record, stage) => {
        await memory.fs.writeBytes(stage, REMOTE);
        return { attachmentId: 'attachment-1', ownerType: 'task', ownerId: 'task-1',
            title: 'Older remote title', mimeType: 'application/octet-stream', updatedAt: '2025-01-01T00:00:00.000Z', size: REMOTE.length };
    });
    const remove = vi.fn<MobileCloudKitAttachmentAssetPort['deleteAttachmentAssets']>(async () => {});
    const missing = new Error('Synthetic CloudKit asset not found');
    const cloudKit = { saveAttachmentAsset: save, fetchAttachmentAsset: fetchAsset, deleteAttachmentAssets: remove,
        isAttachmentNotFoundError: (error: unknown) => error === missing };
    const sync = createMobileCloudKitAttachmentSync({ files, common, cloudKit });
    const availability = createMobileAttachmentAvailability({ files, common, storage, cloudKit,
        encryption: { getSyncEncryptionMaterial: async () => null }, getDropboxClientId: async () => '',
        core: { isSandboxMode: () => false } });
    return { memory, sync, availability, save, fetchAsset, remove, missing, install, markReconciled, files, lines };
};

afterEach(() => vi.restoreAllMocks());

describe('shared CloudKit attachment sync', () => {
    it('defers prepare uploads, then uploads current bytes before publishing the key without changing the input', async () => {
        const f = setup(), input = document(attachment()), before = structuredClone(input);
        f.memory.put(TARGET, LOCAL);
        await f.sync(input, undefined, { phase: 'prepare', activationProbe: true });
        expect(f.save).not.toHaveBeenCalled();
        expect(f.markReconciled).not.toHaveBeenCalled();
        f.save.mockImplementation(async (record, uri, metadata) => {
            expect(record).toBe('attachment-1'); expect(f.memory.read(uri)).toEqual(LOCAL);
            expect(input.tasks[0].attachments?.[0].cloudKey).toBeUndefined();
            expect(metadata).toMatchObject({ attachmentId: record, ownerType: 'task', ownerId: 'task-1', fileHash: hash(LOCAL) });
        });
        const result = await f.sync(input, undefined, { phase: 'post-merge' });
        expect(f.save).toHaveBeenCalledOnce();
        expect(downloaded(result)).toMatchObject({ cloudKey: 'cloudkit:attachment-1', localStatus: 'available', size: LOCAL.length });
        expect(f.markReconciled).toHaveBeenCalledOnce();
        expect(input).toEqual(before);
    });

    it.each(['Invoice #123.pdf', 'Invoice 123.pdf', 'Bill.docx'])('finds a file that 1.4.1 stored without the ending when its title is %s', async (title) => {
        const stored = `${MANAGED}attachment-1`, f = setup();
        const row = attachment({ title, uri: stored, cloudKey: 'cloudkit:attachment-1', fileHash: hash(LOCAL), size: LOCAL.length });
        f.memory.put(stored, LOCAL);
        const before = [...f.memory.files.keys()];
        const result = await f.sync(document(row));
        expect(result ? downloaded(result) : row).toMatchObject({ uri: stored, cloudKey: 'cloudkit:attachment-1' });
        expect(await f.availability.ensureAttachmentAvailable({ ...row, uri: `file:///old-container/attachments/attachment-1`, localStatus: 'missing' })).toMatchObject({ uri: stored });
        expect([f.fetchAsset, f.save, f.install].map((call) => call.mock.calls.length)).toEqual([0, 0, 0]);
        expect([...f.memory.files.keys()]).toEqual(before);
    });

    it('fetches scratch and passes the original absent generation and verified hash to the installer', async () => {
        const f = setup(), input = document(attachment({ uri: '', localStatus: 'missing',
            cloudKey: 'cloudkit:attachment-1', fileHash: hash(REMOTE) })), before = structuredClone(input);
        const controller = new AbortController();
        const result = await f.sync(input, controller.signal, { phase: 'post-merge' });
        const stage = f.fetchAsset.mock.calls[0][1];
        expect(stage).toMatch(/\.mindwtr-download-.*\.staged$/); expect(stage).not.toBe(TARGET);
        expect(f.fetchAsset).toHaveBeenCalledWith('attachment-1', stage, { signal: controller.signal });
        expect(f.install).toHaveBeenCalledWith(stage, TARGET, { kind: 'absent' }, hash(REMOTE));
        expect(f.memory.read(TARGET)).toEqual(REMOTE); expect(f.memory.read(stage)).toBeUndefined();
        expect(downloaded(result)).toMatchObject({ title: 'attachment-1.txt', mimeType: 'text/plain', updatedAt: NOW,
            uri: TARGET, size: REMOTE.length, fileHash: hash(REMOTE), localStatus: 'available' });
        expect(input).toEqual(before);
    });

    it('downloads a file once that is too large to be read in one piece, then stays quiet and opens it', async () => {
        vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
        try {
            const f = setup();
            const { readBytes } = f.memory.fs;
            f.memory.fs.readBytes = async (uri: string) => {
                const bytes = await readBytes(uri);
                if (bytes.length >= REMOTE.length) throw new Error('Attachment file exceeds the bridge byte limit');
                return bytes;
            };
            setSha256HexProvider(async () => { throw new Error('Attachment file exceeds the bridge byte limit'); });
            let data = document(attachment({ uri: '', localStatus: 'missing', cloudKey: 'cloudkit:attachment-1', fileHash: hash(REMOTE) }));
            const syncAfterFiveMinutes = async () => {
                vi.setSystemTime(Date.now() + 5 * 60_000);
                for (const phase of ['prepare', 'post-merge'] as const) {
                    const result = await f.sync(data, undefined, { phase });
                    if (result) data = result;
                }
            };
            await syncAfterFiveMinutes();
            const row = () => data.tasks[0].attachments![0];
            expect(row()).toMatchObject({ uri: TARGET, localStatus: 'available', fileHash: hash(REMOTE), size: REMOTE.length });
            expect(f.lines).toContainEqual({ level: 'info', message: 'Attachment download from iCloud finished',
                extra: { releaseCheck: 'v1.4.2/icloud-download-finished', bytes: String(REMOTE.length) } });
            const settled = data;
            for (let run = 0; run < 10; run += 1) await syncAfterFiveMinutes();

            expect(f.fetchAsset).toHaveBeenCalledOnce();
            expect(data).toEqual(settled);
            expect(await f.availability.ensureAttachmentAvailable(row())).toMatchObject({ uri: TARGET, localStatus: 'available' });
            expect(f.memory.read(TARGET)).toEqual(REMOTE);
        } finally {
            setSha256HexProvider(null);
            vi.useRealTimers();
        }
    });

    it('refuses a file that is too large to be read in one piece when its content is not the wanted one', async () => {
        const f = setup(), input = document(attachment({ uri: '', localStatus: 'missing', cloudKey: 'cloudkit:attachment-1', fileHash: hash(LOCAL) }));
        f.memory.fs.readBytes = async () => { throw new Error('Attachment file exceeds the bridge byte limit'); };

        expect(await f.sync(input, undefined, { phase: 'post-merge' })).toBe(false);
        expect(f.install).not.toHaveBeenCalled();
        expect(f.memory.read(TARGET)).toBeUndefined();
    });

    it('during a setup check keeps the conflicting target and installer-owned scratch rather than publishing fetched metadata', async () => {
        const f = setup(), input = document(attachment({ uri: '', localStatus: 'missing',
            cloudKey: 'cloudkit:attachment-1', fileHash: hash(REMOTE) }));
        f.install.mockImplementation(async (stage, target, expected) => {
            expect(expected).toEqual({ kind: 'absent' });
            f.memory.put(target, LOCAL);
            return { status: 'conflict', preservedPath: stage };
        });
        expect(await f.sync(input, undefined, { phase: 'post-merge', activationProbe: true })).toBe(false);
        const stage = f.fetchAsset.mock.calls[0][1];
        expect(f.memory.read(TARGET)).toEqual(LOCAL); expect(f.memory.read(stage)).toEqual(REMOTE);
        expect(input.tasks[0].attachments?.[0].uri).toBe('');
    });

    it('replaces a file that no attachment uses and binds the exact bytes it set aside', async () => {
        const f = setup(), input = document(attachment({ uri: '', localStatus: 'missing',
            cloudKey: 'cloudkit:attachment-1', fileHash: hash(REMOTE) }));
        f.memory.put(TARGET, LOCAL);
        f.install.mockImplementation(async (stage, target, expected) => {
            if (expected.kind === 'absent') return { status: 'conflict', preservedPath: stage };
            expect(expected.sha256).toBe(hash(LOCAL));
            await f.memory.fs.move(stage, target);
            return { status: 'installed' };
        });
        const result = await f.sync(input, undefined, { phase: 'post-merge' });
        expect(f.memory.read(TARGET)).toEqual(REMOTE);
        expect(downloaded(result)).toMatchObject({ uri: TARGET, localStatus: 'available', fileHash: hash(REMOTE) });
    });

    it('keeps definitive absence live, backs off, and recovers the same identity', async () => {
        const f = setup(), original = attachment({ uri: '', localStatus: 'missing', cloudKey: 'cloudkit:attachment-1', fileHash: hash(REMOTE) });
        const input = document(original), before = structuredClone(input);
        f.fetchAsset.mockRejectedValueOnce(f.missing);
        expect(await f.sync(input)).toBe(false);
        expect(f.install).not.toHaveBeenCalled(); expect(input).toEqual(before);
        expect(f.files.getWebdavDownloadBackoff(original.id)).toBeGreaterThan(Date.now());
        expect(f.lines).toContainEqual(expect.objectContaining({
            level: 'warn', extra: expect.objectContaining({ releaseCheck: 'v1.3.8/attachment-not-found-kept' }),
        }));
        expect(await f.sync(input)).toBe(false); expect(f.fetchAsset).toHaveBeenCalledTimes(1);
        const result = await f.sync(input, undefined, { activationProbe: true });
        expect(downloaded(result)).toMatchObject({ cloudKey: original.cloudKey, fileHash: original.fileHash, localStatus: 'available' });
        expect(result && result.tasks[0].attachments?.[0].deletedAt).toBeUndefined();
        expect(f.memory.read(TARGET)).toEqual(REMOTE);
        expect(f.files.getWebdavDownloadBackoff(original.id)).not.toBeNull(); expect(input).toEqual(before);
    });

    it('backs off a CloudKit asset fetch that keeps failing instead of fetching it again next sync', async () => {
        const f = setup(), original = attachment({ uri: '', localStatus: 'missing', cloudKey: 'cloudkit:attachment-1', fileHash: hash(REMOTE) });
        f.fetchAsset.mockRejectedValue(new Error('Synthetic CloudKit asset fetch failure'));
        expect(await f.sync(document(original))).toBe(false);
        expect(await f.sync(document(original))).toBe(false);
        expect(f.fetchAsset).toHaveBeenCalledTimes(1);
        expect(f.files.getWebdavDownloadBackoff(original.id)).toBeGreaterThan(Date.now());
    });

    it('selected CloudKit recovery clears old backoff before a newer merged generation arrives', async () => {
        const f = setup(), original = attachment({ uri: '', localStatus: 'missing', cloudKey: 'cloudkit:attachment-1', fileHash: hash(REMOTE) });
        f.fetchAsset.mockRejectedValueOnce(f.missing);
        expect(await f.sync(document(original))).toBe(false);
        expect(f.files.getWebdavDownloadBackoff(original.id)).not.toBeNull();
        const selected = await f.availability.ensureAttachmentAvailableDetailed(original);
        if (selected.status !== 'available') throw new Error('Expected selected CloudKit recovery');
        expect(f.files.getWebdavDownloadBackoff(original.id)).toBeNull();
        const present = await f.sync(document(selected.attachment), undefined, { phase: 'post-merge' });
        const current = present ? present.tasks[0].attachments![0] : selected.attachment;
        f.fetchAsset.mockImplementation(async (_record, stage) => {
            await f.memory.fs.writeBytes(stage, LOCAL);
            return { attachmentId: original.id, ownerType: 'task', ownerId: 'task-1', title: original.title,
                mimeType: 'text/plain', updatedAt: NOW, size: LOCAL.length };
        });
        const winner = { ...current, fileHash: hash(LOCAL), contentRev: 2, contentMtimeMs: undefined, contentSize: undefined };
        const result = await f.sync(document(winner), undefined, { phase: 'post-merge' });
        expect(f.fetchAsset).toHaveBeenCalledTimes(3);
        expect(f.memory.read(TARGET)).toEqual(LOCAL);
        expect(downloaded(result)).toMatchObject({ fileHash: hash(LOCAL), contentRev: 2, localStatus: 'available' });
    });

    it.each([false, true])('verified current CloudKit bytes release old backoff only outside an activation probe (%s)', async activationProbe => {
        const f = setup();
        f.memory.put(TARGET, LOCAL);
        f.files.setWebdavDownloadBackoff('attachment-1', { status: 404 });
        const blockedUntil = f.files.getWebdavDownloadBackoff('attachment-1');
        const current = attachment({ cloudKey: 'cloudkit:attachment-1', fileHash: hash(LOCAL), contentRev: 1 });
        await f.sync(document(current), undefined, { phase: 'post-merge', activationProbe });
        expect(f.fetchAsset).not.toHaveBeenCalled();
        expect(f.files.getWebdavDownloadBackoff(current.id)).toBe(activationProbe ? blockedUntil : null);
        if (!activationProbe) {
            const winner = { ...current, fileHash: hash(REMOTE), contentRev: 2 };
            const result = await f.sync(document(winner), undefined, { phase: 'post-merge' });
            expect(f.fetchAsset).toHaveBeenCalledTimes(1);
            expect(f.memory.read(TARGET)).toEqual(REMOTE);
            expect(downloaded(result)).toMatchObject({ fileHash: hash(REMOTE), contentRev: 2, localStatus: 'available' });
        }
    });

    it('a missing CloudKit remote winner keeps backoff even when stale local bytes remain', async () => {
        const f = setup();
        f.memory.put(TARGET, LOCAL);
        const winner = attachment({ cloudKey: 'cloudkit:attachment-1', fileHash: hash(REMOTE), contentRev: 2 });
        f.fetchAsset.mockRejectedValue(f.missing);
        await f.sync(document(winner), undefined, { phase: 'post-merge' });
        const blockedUntil = f.files.getWebdavDownloadBackoff(winner.id);
        expect(blockedUntil).toBeGreaterThan(Date.now());
        await f.sync(document(winner), undefined, { phase: 'post-merge' });
        expect(f.fetchAsset).toHaveBeenCalledTimes(1);
        expect(f.files.getWebdavDownloadBackoff(winner.id)).toBe(blockedUntil);
        expect(f.memory.read(TARGET)).toEqual(LOCAL);
    });

    it('an activation probe ignores ordinary backoff and marks only its trial copy', async () => {
        const f = setup(), input = document(attachment({ uri: '', localStatus: 'missing', cloudKey: 'cloudkit:attachment-1' }));
        f.files.setWebdavDownloadBackoff('attachment-1', { status: 404 });
        const blockedUntil = f.files.getWebdavDownloadBackoff('attachment-1');
        f.fetchAsset.mockRejectedValue(f.missing);
        const result = await f.sync(input, undefined, { activationProbe: true });
        expect(result && result.tasks[0].attachments?.[0].deletedAt).toBeTruthy();
        expect(f.files.getWebdavDownloadBackoff('attachment-1')).toBe(blockedUntil);
        expect(input.tasks[0].attachments?.[0].deletedAt).toBeUndefined();
    });

    it.each([
        { phase: 'prepare' as const },
        { phase: 'post-merge' as const },
        { phase: 'post-merge' as const, activationProbe: true },
    ])('never deletes an iCloud file during the transfer pass (%o)', async (options) => {
        const f = setup(), input = document();
        input.settings.attachments = { pendingRemoteDeletes: [{ cloudKey: 'cloudkit:old-1' }] };
        expect(await f.sync(input, undefined, options)).toBe(false);
        expect(f.remove).not.toHaveBeenCalled();
    });

    it('cleans pre-install scratch and propagates fatal cancellation without recording reconciliation', async () => {
        const f = setup(), controller = new AbortController(), cancelled = new Error('Synthetic cancelled');
        const input = document(attachment({ uri: '', localStatus: 'missing', cloudKey: 'cloudkit:attachment-1' }));
        const before = structuredClone(input);
        f.fetchAsset.mockImplementation(async (_record, stage) => {
            await f.memory.fs.writeBytes(stage, REMOTE); controller.abort(cancelled); throw cancelled;
        });
        await expect(f.sync(input, controller.signal)).rejects.toBe(cancelled);
        expect(f.install).not.toHaveBeenCalled(); expect(f.markReconciled).not.toHaveBeenCalled();
        expect(f.memory.read(f.fetchAsset.mock.calls[0][1])).toBeUndefined(); expect(input).toEqual(before);
    });
});

describe('iCloud attachment deletes in a full sync', () => {
    const LATER = '2026-10-30T13:00:00.000Z';
    const SYNC_AT = '2026-10-30T14:00:00.000Z';
    const stored = () => attachment({ cloudKey: 'cloudkit:attachment-1', fileHash: hash(LOCAL) });
    const editedElsewhere = (): AppData => ({
        ...document(stored()),
        tasks: [{ ...document(stored()).tasks[0], title: 'Edited later', updatedAt: LATER, rev: 5, revBy: 'device-2' }],
    });
    const deletedForeverHere = (): AppData => {
        const live = { ...document(stored()).tasks[0], rev: 1, revBy: 'device-1' };
        return {
            ...document(),
            tasks: [{ ...live, deletedAt: NOW, purgedAt: NOW, rev: 3 }],
            settings: settingsWithPurgedParentAttachmentDeletes({}, [live], [], new Set([live.id]), new Set()),
        };
    };
    const turnedIntoProjectElsewhere = (): AppData => ({
        ...document(),
        tasks: [{ ...document(stored()).tasks[0], deletedAt: NOW, rev: 2, revBy: 'device-2' }],
        projects: [{ id: 'project-1', title: 'Synthetic project', status: 'active', color: '#fff', order: 0, tagIds: [],
            createdAt: NOW, updatedAt: LATER, rev: 1, revBy: 'device-2', attachments: [stored()] }],
    });

    const device = (local: AppData, remote: AppData) => {
        const f = setup();
        const disk = { data: structuredClone(local) };
        const cloud = { data: structuredClone(remote) };
        const events: string[] = [];
        f.memory.put(TARGET, LOCAL);
        f.remove.mockImplementation(async (names) => { events.push(`delete ${names.join()}`); });
        const cleanup = { signal: new AbortController().signal, logSyncWarning: vi.fn() };
        const run = async () => {
            clearIdleSyncCycleSnapshot();
            return runSharedSyncCycle({
                options: { manual: true }, now: () => new Date(SYNC_AT),
                storage: {
                    readPersistedLocal: async () => structuredClone(disk.data),
                    persistLocal: async (data) => { events.push('save'); disk.data = structuredClone(data); },
                    persistSyncStatus: async () => {}, readFastSyncState: async () => null, writeFastSyncState: async () => {},
                    injectExternalCalendars: async (data) => data, persistExternalCalendars: async () => {},
                },
                notifier: { setStep() {}, logInfo() {}, logWarning() {}, logWarningExtra() {}, sanitizeLogMessage: (message) => message,
                    logSyncError: async () => null, logMergeSummary() {} },
                store: { getLastDataChangeAt: () => 1, getInMemorySnapshot: () => structuredClone(disk.data),
                    captureInMemorySnapshot: () => structuredClone(disk.data), flushPendingSave: async () => {}, setUiError() {},
                    getSettings: () => disk.data.settings },
                hooks: {
                    setupCycle: async () => ({ kind: 'ready', backend: 'cloudkit', cloudProvider: 'selfhosted', fastSyncScope: null, locationScope: null,
                        io: {
                            readRemote: async () => structuredClone(cloud.data),
                            writeRemote: async (data) => { cloud.data = structuredClone(data); return null; },
                            readRemoteFingerprint: async () => null,
                            syncAttachments: (data, helpers) => f.sync(data, undefined, { phase: helpers.phase, activationProbe: helpers.activationProbe }),
                        } }),
                    requestFollowUp() {}, formatErrorMessage: (error) => String(error),
                    runAttachmentCleanup: async (data, context) => {
                        const result = await runMobileAttachmentCleanup({
                            appData: data, backend: 'cloudkit', webdavConfig: null, cloudConfig: null, cloudProvider: 'selfhosted', fetcher: fetch,
                            signal: cleanup.signal, ensureLocalSnapshotFresh: () => context.ensureLocalSnapshotFresh(),
                            deleteDropboxAttachment: async () => {}, isRemoteMissingError: () => false,
                            logSyncInfo: () => {}, logSyncWarning: cleanup.logSyncWarning,
                        }, { fs: f.memory.fs, deleteCloudKitAttachmentAssets: f.remove });
                        return { data: result.appData, invalidateFastSyncState: result.shouldInvalidateFastSyncState };
                    },
                    finalizeErrorStatus: async () => {}, finalizeSuccess: async () => {},
                },
                policy: { preSyncAttachmentsBeforeFastCheck: false, enableReadCheckSkip: false, postMergeAttachmentErrorPolicy: 'warn',
                    attachmentPhasesEnabled: true },
            });
        };
        const pending = () => disk.data.settings.attachments?.pendingRemoteDeletes;
        const cleanupIsDue = () => { disk.data.settings.attachments!.lastCleanupAt = undefined; };
        return { ...f, disk, cloud, events, run, pending, cleanup, cleanupIsDue };
    };

    beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date(SYNC_AT) }); });
    afterEach(() => { vi.useRealTimers(); resetRestoreUndoAttachmentHold(); });

    it.each([
        ['edited', editedElsewhere, 'Edited later'],
        ['turned into a project', turnedIntoProjectElsewhere, 'Synthetic project'],
    ])('keeps the file when the task deleted here was %s on another device', async (_name, remote, survivingTitle) => {
        const d = device(deletedForeverHere(), remote());
        expect(await d.run()).toMatchObject({ success: true });
        expect(d.remove).not.toHaveBeenCalled();
        for (const copy of [d.disk.data, d.cloud.data]) {
            const live = [...copy.tasks, ...copy.projects].filter((owner) => !owner.deletedAt && !owner.purgedAt);
            expect(live.map((owner) => owner.title)).toEqual([survivingTitle]);
            expect(live[0].attachments).toHaveLength(1);
            expect(live[0].attachments![0]).toMatchObject({ id: 'attachment-1', cloudKey: 'cloudkit:attachment-1' });
            expect(live[0].attachments![0].deletedAt).toBeUndefined();
        }
        expect(d.pending()).toBeUndefined();
    });

    it('deletes the file once, after the merged data is saved, when no row uses it', async () => {
        const local = deletedForeverHere(), d = device(local, document(stored()));
        await d.run();
        expect(d.remove.mock.calls).toEqual([[['attachment-1'], expect.anything()]]);
        expect(d.events.indexOf('save')).toBeGreaterThanOrEqual(0);
        expect(d.events.indexOf('save')).toBeLessThan(d.events.indexOf('delete attachment-1'));
        expect(d.pending()).toBeUndefined();
        await d.run();
        expect(d.remove).toHaveBeenCalledTimes(1);
    });

    it('waits while an Undo still holds the file, then deletes it', async () => {
        const d = device(deletedForeverHere(), document(stored()));
        holdRestoreUndoAttachments({ localUris: new Set(), cloudKeys: new Set(['cloudkit:attachment-1']) });
        await d.run();
        expect(d.remove).not.toHaveBeenCalled();
        expect(d.pending()).toMatchObject([{ cloudKey: 'cloudkit:attachment-1' }]);
        resetRestoreUndoAttachmentHold();
        d.cleanupIsDue();
        await d.run();
        expect(d.remove).toHaveBeenCalledTimes(1);
        expect(d.pending()).toBeUndefined();
    });

    it('keeps a failed delete, counts the attempt and tries it again', async () => {
        const local = document();
        local.settings.attachments = { pendingRemoteDeletes: [{ cloudKey: 'cloudkit:old-1' }, { cloudKey: 'attachments/other-backend.txt' }] };
        const d = device(local, document());
        d.remove.mockRejectedValueOnce(new Error('Synthetic delete failure'));
        expect(await d.run()).toMatchObject({ success: true });
        expect(d.pending()).toMatchObject([
            { cloudKey: 'cloudkit:old-1', attempts: 1 }, { cloudKey: 'attachments/other-backend.txt', attempts: 0 },
        ]);
        expect(d.cleanup.logSyncWarning).toHaveBeenCalledTimes(1);
        d.cleanupIsDue();
        await d.run();
        expect(d.remove).toHaveBeenCalledTimes(2);
        expect(d.pending()).toMatchObject([{ cloudKey: 'attachments/other-backend.txt', attempts: 0 }]);
    });

    it('does not count a cancelled delete as a failed attempt', async () => {
        const local = document();
        local.settings.attachments = { pendingRemoteDeletes: [{ cloudKey: 'cloudkit:old-1' }] };
        const d = device(local, document()), controller = new AbortController();
        d.cleanup.signal = controller.signal;
        d.remove.mockImplementation(async () => { controller.abort(); throw new Error('Synthetic cancelled'); });
        await d.run();
        expect(d.pending()).toEqual([{ cloudKey: 'cloudkit:old-1' }]);
    });
});
