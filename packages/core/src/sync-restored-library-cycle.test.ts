import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppData, Attachment, Project, Task } from './types';
import { computeSha256Hex } from './attachment-hash';
import { createMemoryFileSystem, createMemoryStorage, createRecordingLog, MANAGED } from './__fixtures__/mobile-attachment-fakes';
import { dropLostAttachmentUploads, leaveOutUploadsOnServer, runAttachmentCleanupLifecycle, markMissingLocalAttachmentFiles, preferServerVersionsToDroppedUploads } from './attachment-cleanup';
import { clearAttachmentUploadGiveUps, getAttachmentUploadNoteKey } from './attachment-upload-refusal';
import { serializeBackupData, validateBackupJson } from './backup-transfer';
import { ResponseTooLargeError } from './http-utils';
import { applyImportSource } from './import-runner';
import { consoleLogger, setLogger, type LogPayload } from './logger';
import { createMobileAttachmentBackends } from './mobile-attachment-backends';
import { createMobileAttachmentCommon, resolveAttachmentDownloadTargetPath } from './mobile-attachment-common';
import { createMobileAttachmentFiles } from './mobile-attachment-files';
import { defaultSyncCryptoPrimitives, encryptSyncArtifact, inspectSyncArtifact, SYNC_CRYPTO_DEFAULT_KDF_PARAMS, type SyncKeyMaterial } from './sync-crypto';
import { mergeAppData } from './sync';
import { areSyncPayloadsEqual, sanitizeAppDataForRemote } from './sync-helpers';
import { normalizeAppData } from './sync-normalization';
import type { FastSyncState } from './sync-fast-sync';
import { clearIdleSyncCycleSnapshot, runSharedSyncCycle } from './sync-run';
import { cloneAppData } from './sync-runtime-utils';

const STAMP = '2026-07-01T00:00:00.000Z';
const FILE = `${MANAGED}x.pdf`;
const BYTES = new Uint8Array([1, 2, 3, 4]);
const BASE_URL = 'https://dav.example/Mindwtr';
const MATERIAL: SyncKeyMaterial = { key: new Uint8Array(32).fill(7), salt: new Uint8Array(16).fill(1), params: SYNC_CRYPTO_DEFAULT_KDF_PARAMS };

const task = (id: string, attachments?: Attachment[]): Task => ({
    id, title: id, status: 'next', tags: [], contexts: [], createdAt: STAMP, updatedAt: STAMP, rev: 1, revBy: 'computer', attachments,
} as Task);
const library = (tasks: Task[], projects: Project[] = []): AppData => normalizeAppData({ tasks, projects, sections: [], areas: [], people: [], settings: {} } as AppData);
const neverUploaded: Attachment = {
    id: 'x', kind: 'file', title: 'x.pdf', uri: FILE, localStatus: 'available', createdAt: STAMP, updatedAt: STAMP,
};

const SYNC_FOLDER = 'file:///sync-folder/';
type Server = { document: AppData | null; reads: number; writes: number; downloads: number; failsDownloads: boolean; downloadsTooLarge: boolean; files: Map<string, { bytes: Uint8Array; version: number }>; folder: ReturnType<typeof createMemoryFileSystem>['files'] };

const createServer = (): Server => ({ document: null, reads: 0, writes: 0, downloads: 0, failsDownloads: false, downloadsTooLarge: false, files: new Map(), folder: new Map() });

const createDevice = (server: Server, options: { name: string; data: AppData; encrypted: boolean; newLocation: boolean; hasFile?: boolean; refusesUploads?: boolean; mergingServer?: boolean; checksFilesEverySync?: boolean; keepsExistingFiles?: boolean; usesFileSync?: boolean; comparesFingerprints?: boolean; service?: 'Self-Hosted' | 'Dropbox' }) => {
    const memory = createMemoryFileSystem();
    const { log, lines } = createRecordingLog();
    const material = options.encrypted ? MATERIAL : null;
    const files = createMobileAttachmentFiles({
        fs: memory.fs, storage: createMemoryStorage().storage, log, getSecureConfigValue: async () => null,
        fetch: vi.fn() as unknown as typeof fetch, dropboxAuth: {} as never, core: { isSandboxMode: () => false },
    });
    const installer = { installAttachmentFileGeneration: async (staged: string, target: string, expected: { kind: string }, downloadSha256: string) => {
        if (await computeSha256Hex(memory.read(staged)!) !== downloadSha256.toLowerCase()) throw new Error('The download has other content');
        const existing = memory.read(target);
        const hasOtherContent = existing && await computeSha256Hex(existing) !== downloadSha256.toLowerCase();
        if (options.keepsExistingFiles && expected.kind === 'absent' && hasOtherContent) return { status: 'conflict', preservedPath: staged };
        await memory.fs.move(staged, target);
        return { status: 'installed' };
    }, hashAttachmentFileGeneration: async (path: string) => ({ sha256: await computeSha256Hex(memory.read(path)!) }),
        recoverFileSyncAttachmentPublications: async () => undefined, clearFileSyncAttachmentPublicationRecovery: async () => undefined,
        reserveFileSyncAttachmentPublication: async (target: string) => ({ stagedPath: `${target}.stage` }),
        abandonFileSyncAttachmentPublication: async ({ stagedPath }: { stagedPath: string }) => { memory.files.delete(stagedPath); },
        claimFileSyncAttachmentPublication: async () => undefined, completeFileSyncAttachmentPublication: async () => undefined,
        publishImmutableAttachmentFileGeneration: async (staged: string, target: string) => {
            if (options.refusesUploads) throw new Error('ENOSPC');
            await memory.fs.move(staged, target);
            return { status: 'published' };
        } } as never;
    const common = createMobileAttachmentCommon({
        fs: memory.fs, files, installer, crypto: defaultSyncCryptoPrimitives,
        encryption: { logSyncEncryptionEvent: async () => undefined, getSyncEncryptionStatus: async () => ({ state: material ? 'enabled' : 'off' }) },
        installerMayBeMissing: () => false, timersPaused: () => true, uploads: { createUploadTask: () => null },
    });
    const keyOf = (url: string) => url.slice(BASE_URL.length + 1);
    const noteDownload = () => {
        server.downloads += 1;
        if (server.failsDownloads) throw Object.assign(new Error('HTTP 503'), { status: 503 });
        if (server.downloadsTooLarge) {
            throw options.usesFileSync ? new ResponseTooLargeError(8) : Object.assign(new Error('too large'), { code: 'response-too-large', limitBytes: 8 });
        }
    };
    const getFromServer = (key: string): ArrayBuffer => {
        noteDownload();
        const file = server.files.get(key);
        if (!file) throw Object.assign(new Error('HTTP 404'), { status: 404 });
        return file.bytes.slice().buffer as ArrayBuffer;
    };
    const copyInMemory = memory.fs.copy;
    memory.fs.copy = async (from, to) => {
        if (from.startsWith(SYNC_FOLDER)) noteDownload();
        await copyInMemory(from, to);
    };
    const putOnServer = (key: string, bytes: ArrayBuffer) => {
        if (options.refusesUploads) throw Object.assign(new Error('HTTP 413'), { status: 413 });
        server.files.set(key, { bytes: new Uint8Array(bytes).slice(), version: (server.files.get(key)?.version ?? 0) + 1 });
    };
    const etagOf = (key: string) => (server.files.has(key) ? `"v${server.files.get(key)!.version}"` : null);
    const backends = createMobileAttachmentBackends({
        fs: memory.fs, files, common, installer, log, eagerFileSyncDownloads: true,
        core: {
            withRetry: (operation) => operation(),
            webdavMakeDirectory: async () => undefined,
            webdavFileExists: async (url) => server.files.has(keyOf(url)),
            webdavHeadFile: async (url) => ({
                exists: server.files.has(keyOf(url)), etag: etagOf(keyOf(url)), fingerprint: null, lastModified: null, contentLength: null,
            }),
            webdavPutFileVersioned: async (url, bytes) => {
                putOnServer(keyOf(url), bytes as ArrayBuffer);
            },
            webdavGetFile: async (url) => getFromServer(keyOf(url)),
            cloudAttachmentExists: async (url) => server.files.has(keyOf(url)),
            cloudGetFile: async (url) => getFromServer(keyOf(url)),
            cloudPutFile: async (url, bytes) => { putOnServer(keyOf(url), bytes as ArrayBuffer); },
            listDropboxFolderFiles: async () => [...server.files.keys()].map((key) => ({ name: key.split('/').pop()! })) as never,
            getDropboxFileMetadata: async (_token, key) => ({ rev: etagOf(key) }) as never,
            isDropboxFileNotFoundError: (error) => (error as { status?: number }).status === 404,
            downloadDropboxFile: async (_token, key) => getFromServer(key),
            uploadDropboxFileVersioned: async (_token, key, bytes) => { putOnServer(key, bytes as ArrayBuffer); return { rev: etagOf(key)! } as never; },
        },
    });
    if (options.hasFile) memory.put(FILE, BYTES);

    const device = { name: options.name, data: options.data, memory, files, errors: [] as string[], logs: [] as { message: string; extra?: Record<string, string> }[], failsNextWrite: false, fileLogs: lines };
    let completedSyncs = 0;
    let fastSyncState: FastSyncState | null = null;
    const sync = async () => {
        clearIdleSyncCycleSnapshot();
        for (const [path, file] of server.folder) memory.files.set(path, file);
        const result = await runSharedSyncCycle({
            options: { manual: !options.comparesFingerprints, activationProbe: completedSyncs === 0 && options.newLocation, ignorePendingRemoteWriteBackoff: completedSyncs < 2 && options.newLocation },
            storage: {
                readPersistedLocal: async () => cloneAppData(device.data),
                persistLocal: async (data) => { device.data = cloneAppData(data); },
                persistSyncStatus: async () => undefined,
                readFastSyncState: async () => fastSyncState,
                writeFastSyncState: async (state) => { fastSyncState = state; },
                injectExternalCalendars: async (data) => data,
                persistExternalCalendars: async () => undefined,
                applyDataToStore: (data) => { device.data = cloneAppData(data); },
            },
            notifier: {
                setStep: () => undefined,
                logInfo: (message, extra) => { device.logs.push({ message, extra }); },
                logWarning: () => undefined,
                logWarningExtra: () => undefined,
                sanitizeLogMessage: (message) => message,
                logSyncError: async () => null,
                logMergeSummary: () => undefined,
            },
            store: {
                getLastDataChangeAt: () => 1,
                getInMemorySnapshot: () => cloneAppData(device.data),
                captureInMemorySnapshot: () => ({
                    tasks: [...device.data.tasks], projects: [...device.data.projects], sections: [], areas: [], people: [], settings: device.data.settings,
                }),
                flushPendingSave: async () => undefined,
                setUiError: () => undefined,
                getSettings: () => device.data.settings,
            },
            hooks: {
                setupCycle: async () => ({
                    kind: 'ready' as const, backend: options.usesFileSync ? 'file' as const : options.service ? 'cloud' as const : 'webdav' as const, cloudProvider: options.service === 'Dropbox' ? 'dropbox' as const : 'selfhosted' as const, fastSyncScope: options.comparesFingerprints && !options.usesFileSync ? 'location' : null, locationScope: null,
                    io: {
                        readRemote: async () => {
                            server.reads += 1;
                            return server.document ? cloneAppData(server.document) : null;
                        },
                        writeRemote: async (data) => {
                            if (device.failsNextWrite) {
                                device.failsNextWrite = false;
                                throw new Error('The sync location is not available');
                            }
                            const incoming = JSON.parse(JSON.stringify(data)) as AppData;
                            const stored = options.mergingServer && server.document
                                ? sanitizeAppDataForRemote(mergeAppData(server.document, incoming))
                                : incoming;
                            const serverMergedRemoteData = !areSyncPayloadsEqual(stored, incoming);
                            server.document = JSON.parse(JSON.stringify(stored)) as AppData;
                            server.writes += 1;
                            return { serverMergedRemoteData };
                        },
                        readRemoteFingerprint: async () => (options.comparesFingerprints ? await computeSha256Hex(new TextEncoder().encode(JSON.stringify(server.document))) : null),
                        syncAttachments: async (data, helpers) => options.usesFileSync ? backends.syncFileAttachments(
                            data, SYNC_FOLDER, undefined, { phase: helpers.phase, activationProbe: helpers.activationProbe, material },
                        ) : options.service === 'Self-Hosted' ? backends.syncCloudAttachments(
                            data, { url: `${BASE_URL}/data`, token: 't' }, BASE_URL, { phase: helpers.phase, activationProbe: helpers.activationProbe },
                        ) : options.service === 'Dropbox' ? backends.syncDropboxAttachments(data, 'app', fetch, {
                            phase: helpers.phase, activationProbe: helpers.activationProbe, resolveAccessToken: async () => 'token', transferAdmission: helpers.transferAdmission,
                        }) : backends.syncWebdavAttachments(
                            data, { url: `${BASE_URL}/data.json`, username: 'u', password: 'p' }, BASE_URL, undefined,
                            { phase: helpers.phase, activationProbe: helpers.activationProbe, material },
                        ),
                    },
                }),
                isAttachmentUploadSourceGone: (attachment) => files.isAttachmentUploadSourceGone(attachment),
                canUploadAttachment: (attachment) => files.canUploadAttachment(attachment),
                shouldRunAttachmentPhase: (data) => options.checksFilesEverySync === true || files.hasPendingAttachmentSyncWork(data, { contentCheckEnabled: true }),
                requestFollowUp: () => undefined,
                requestFollowUpAfter: () => undefined,
                formatErrorMessage: (error) => (error instanceof Error ? error.message : String(error)),
                finalizeErrorStatus: async () => undefined,
                finalizeSuccess: async () => undefined,
            },
            policy: {
                preSyncAttachmentsBeforeFastCheck: true, enableReadCheckSkip: !options.comparesFingerprints && !options.usesFileSync,
                postMergeAttachmentErrorPolicy: 'fail', attachmentPhasesEnabled: true,
            },
            now: () => new Date(),
        });
        server.folder = new Map([...memory.files].filter(([path]) => path.startsWith(SYNC_FOLDER)));
        for (const path of server.folder.keys()) memory.files.delete(path);
        if (result.success) completedSyncs += 1;
        else device.errors.push(String(result.error));
    };
    return Object.assign(device, { sync });
};

const restoreOnPhone = async (mode: 'backup' | 'backup-merge', source: AppData): Promise<AppData> => markMissingLocalAttachmentFiles(
    applyImportSource(mode, library([task('phone-task')]), validateBackupJson(serializeBackupData(source)).data!).data as AppData,
    async () => 'confirmed-not-found',
);
const attachmentOf = (data: AppData) => data.tasks.find((item) => item.id === 'with-file')?.attachments?.[0];
const orders = <T>(items: T[]): T[][] => (items.length < 2 ? [items] : items.flatMap((item, index) => (
    orders([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [item, ...rest])
)));

const cases = (['backup', 'backup-merge'] as const).flatMap((mode) => [true, false].flatMap((newLocation) => [true, false].flatMap((encrypted) => (
    [['computer', 'phone'], ['computer', 'phone', 'tablet']].flatMap((names) => orders(names).map((order) => ({ mode, newLocation, encrypted, order })))
))));

describe('full sync cycles after a backup of a computer is loaded on a phone', () => {
    beforeEach(() => { clearAttachmentUploadGiveUps(); vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-07-15T00:00:00.000Z') }); });
    afterEach(() => { vi.useRealTimers(); });

    it.each(cases)('$mode, new location $newLocation, encrypted $encrypted, order $order: the file stays, everyone gets it, and sync comes to rest', async ({ mode, newLocation, encrypted, order }) => {
        const source = library([task('with-file', [neverUploaded])]);
        const server = createServer();
        if (!newLocation) server.document = library([task('phone-task')]);
        const devices = {
            computer: createDevice(server, { name: 'computer', data: source, encrypted, newLocation, hasFile: true }),
            phone: createDevice(server, { name: 'phone', data: await restoreOnPhone(mode, source), encrypted, newLocation }),
            tablet: createDevice(server, { name: 'tablet', data: await restoreOnPhone('backup-merge', source), encrypted, newLocation }),
        };
        const participants = order.map((name) => devices[name as keyof typeof devices]);
        for (let round = 0; round < 3; round += 1) {
            for (const device of participants) {
                vi.setSystemTime(Date.now() + 60_000);
                await device.sync();
            }
        }
        const { writes } = server;
        for (const device of participants) await device.sync();

        expect(participants.flatMap((device) => device.errors)).toEqual([]);
        expect(server.writes).toBe(writes);
        for (const device of participants) {
            expect(attachmentOf(device.data)).toMatchObject({ localStatus: 'available', cloudKey: 'attachments/x.pdf' });
            expect(attachmentOf(device.data)?.deletedAt).toBeUndefined();
            expect(attachmentOf(device.data)?.pendingContentUpload).toBeUndefined();
            expect(device.memory.read(attachmentOf(device.data)!.uri)).toEqual(BYTES);
        }
        expect(inspectSyncArtifact(server.files.get('attachments/x.pdf')!.bytes).kind).toBe(encrypted ? 'encrypted' : 'plaintext');
        const removed: string[] = [];
        await runAttachmentCleanupLifecycle({ appData: devices.computer.data, deleteLocalAttachment: async (item) => { removed.push(item.uri); return true; } });
        expect(removed).toEqual([]);
        if (order[0] === 'phone') {
            expect(devices.phone.logs).toContainEqual({
                message: 'Sync kept file attachments that were never uploaded',
                extra: { releaseCheck: 'v1.4.2/missing-file-not-deleted', backend: 'webdav', count: '1', inTrash: '0' },
            });
        }
    });

    it.each([
        ['is missing on the phone', false, false],
        ['is missing on the phone and the server merges', false, true],
        ['is on the phone, but the server refuses it', true, false],
        ['is on the phone, but the server refuses it and merges', true, true],
    ])('comes to rest when a restore brings back an attachment that was deleted before, and its file %s', async (_label, refused, mergingServer) => {
        const source = library([task('with-file', [neverUploaded])]);
        const deleted = { ...neverUploaded, deletedAt: '2026-07-14T00:00:00.000Z', updatedAt: '2026-07-14T00:00:00.000Z' };
        const server = createServer();
        const phone = createDevice(server, {
            name: 'phone', data: library([task('with-file', [deleted])]), encrypted: false, newLocation: false, hasFile: refused, refusesUploads: refused, mergingServer,
        });
        const computer = createDevice(server, { name: 'computer', data: library([]), encrypted: false, newLocation: false, mergingServer });
        for (const device of [phone, computer, phone]) await device.sync();
        phone.data = refused
            ? applyImportSource('backup', phone.data, validateBackupJson(serializeBackupData(source)).data!).data as AppData
            : await markMissingLocalAttachmentFiles(
                applyImportSource('backup', phone.data, validateBackupJson(serializeBackupData(source)).data!).data as AppData,
                async () => 'confirmed-not-found',
            );
        const syncBoth = async (rounds: number) => {
            for (let round = 0; round < rounds; round += 1) for (const device of [phone, computer]) {
                vi.setSystemTime(Date.now() + 60_000);
                await device.sync();
            }
        };
        await syncBoth(4);
        const { writes } = server;
        await syncBoth(3);

        expect(server.writes).toBe(writes);
        expect(attachmentOf(server.document!)?.deletedAt).toBe(deleted.deletedAt);
        expect(attachmentOf(phone.data)?.deletedAt).toBeUndefined();
        expect(attachmentOf(phone.data)?.uri).toBe(FILE);
    });

    it.each([['no address', ''], ['an address without a file', `${MANAGED}gone.pdf`]])('keeps syncing after a restore of an older backup, from before the upload, that has %s for the file', async (_label, uri) => {
        const server = createServer();
        const computer = createDevice(server, { name: 'computer', data: library([task('with-file', [neverUploaded])]), encrypted: false, newLocation: false, hasFile: true });
        const phone = createDevice(server, { name: 'phone', data: library([]), encrypted: false, newLocation: false });
        const syncBoth = async (rounds: number) => {
            for (let round = 0; round < rounds; round += 1) for (const device of [phone, computer]) {
                vi.setSystemTime(Date.now() + 60_000);
                await device.sync();
            }
        };
        await syncBoth(3);
        const olderBackup = library([task('with-file', [{ ...neverUploaded, uri }]), task('only-in-the-backup')]);
        phone.data = await markMissingLocalAttachmentFiles(
            applyImportSource('backup', phone.data, validateBackupJson(serializeBackupData(olderBackup)).data!).data as AppData,
            async () => 'confirmed-not-found',
        );
        await syncBoth(4);
        const { writes } = server;
        await syncBoth(3);

        expect([...phone.errors, ...computer.errors]).toEqual([]);
        expect(server.writes).toBe(writes);
        expect(computer.data.tasks.map((item) => item.id)).toContain('only-in-the-backup');
        for (const device of [phone, computer]) {
            expect(attachmentOf(device.data)).toMatchObject({ cloudKey: 'attachments/x.pdf', localStatus: 'available' });
            expect(device.memory.read(attachmentOf(device.data)!.uri)).toEqual(BYTES);
        }
    });

    it.each((['before', 'after'] as const).flatMap((when) => (['phone', 'computer'] as const).map((first) => ({ when, first }))))(
        'a restore without the file never replaces the newer file of the computer: replaced $when the restore, $first syncs first',
        async ({ when, first }) => {
            const newer = new Uint8Array([9, 9, 9, 9, 9]);
            const server = createServer();
            const options = { encrypted: false, newLocation: false, checksFilesEverySync: true };
            const computer = createDevice(server, { name: 'computer', data: library([task('with-file', [neverUploaded])]), hasFile: true, ...options });
            const phone = createDevice(server, { name: 'phone', data: library([]), ...options });
            const syncBoth = async (devices: ReturnType<typeof createDevice>[], rounds: number) => {
                for (let round = 0; round < rounds; round += 1) for (const device of devices) {
                    vi.setSystemTime(Date.now() + 60_000);
                    await device.sync();
                }
            };
            await syncBoth([computer, phone], 3);
            if (when === 'before') computer.memory.put(FILE, newer);
            vi.setSystemTime(Date.now() + 60_000);
            phone.data = await markMissingLocalAttachmentFiles(
                applyImportSource('backup', phone.data, validateBackupJson(serializeBackupData(library([task('with-file', [{ ...neverUploaded, uri: '' }])]))).data!).data as AppData,
                async () => 'confirmed-not-found',
            );
            if (when === 'after') computer.memory.put(FILE, newer);
            await syncBoth(first === 'phone' ? [phone, computer] : [computer, phone], 4);

            expect([...phone.errors, ...computer.errors]).toEqual([]);
            expect(server.files.get('attachments/x.pdf')?.bytes).toEqual(newer);
            for (const device of [phone, computer]) expect(device.memory.read(attachmentOf(device.data)!.uri)).toEqual(newer);
        },
    );

    it.each([false, true])('stops writing after the update when the restored attachment of an older version waits in Trash without a checksum, server merges %s', async (mergingServer) => {
        const uploaded: Attachment = { ...neverUploaded, cloudKey: 'attachments/x.pdf', fileHash: 'a'.repeat(64), contentRev: 1 };
        const waiting: Attachment = { ...neverUploaded, cloudKey: 'attachments/x.pdf', contentRev: 1, localStatus: 'missing', pendingContentUpload: true };
        const inTrash = (attachment: Attachment) => library([{ ...task('with-file', [attachment]), deletedAt: STAMP }]);
        const server = createServer();
        server.document = sanitizeAppDataForRemote(inTrash(uploaded));
        const computer = createDevice(server, { name: 'computer', data: inTrash(uploaded), encrypted: false, newLocation: false, hasFile: true, mergingServer });
        const phone = createDevice(server, { name: 'phone', data: inTrash(waiting), encrypted: false, newLocation: false, mergingServer });
        const syncBoth = async (rounds: number) => {
            for (let round = 0; round < rounds; round += 1) for (const device of [phone, computer]) {
                vi.setSystemTime(Date.now() + 60_000);
                await device.sync();
            }
        };
        await syncBoth(3);
        const { writes } = server;
        await syncBoth(10);

        expect(server.writes).toBe(writes);
        expect(attachmentOf(server.document!)?.fileHash).toBe('a'.repeat(64));
        expect(attachmentOf(phone.data)?.pendingContentUpload).toBeUndefined();
    });

    it('still waits to upload the new content of a replaced file while that file is away', () => {
        const before: Attachment = { ...neverUploaded, uri: '', localStatus: undefined, cloudKey: 'attachments/x.pdf', fileHash: 'a'.repeat(64) };
        const replaced: Attachment = { ...before, uri: FILE, localStatus: 'missing', fileHash: 'b'.repeat(64), contentRev: 1, pendingContentUpload: true };

        expect(attachmentOf(mergeAppData(library([task('with-file', [replaced])]), library([task('with-file', [before])])))).toMatchObject({
            fileHash: 'b'.repeat(64), pendingContentUpload: true,
        });
    });

    it('uploads a file that was away for a while, for example on a drive that was not connected', async () => {
        const server = createServer();
        const computer = createDevice(server, { name: 'computer', data: library([task('with-file', [neverUploaded])]), encrypted: false, newLocation: false });
        await computer.sync();
        expect(attachmentOf(computer.data)).toMatchObject({ uri: FILE, localStatus: 'missing' });
        expect(attachmentOf(computer.data)?.deletedAt).toBeUndefined();
        expect(server.files.size).toBe(0);

        computer.memory.put(FILE, BYTES);
        await computer.sync();

        expect(computer.errors).toEqual([]);
        expect(attachmentOf(computer.data)).toMatchObject({ uri: FILE, localStatus: 'available', cloudKey: 'attachments/x.pdf' });
        expect(attachmentOf(server.document!)).toMatchObject({ cloudKey: 'attachments/x.pdf' });
        expect(server.files.get('attachments/x.pdf')?.bytes).toEqual(BYTES);
    });

    it('uploads a restored file that was edited after its first upload failed', async () => {
        const edited = new Uint8Array([9, 9, 9, 9, 9]);
        const server = createServer();
        server.document = library([]);
        const source = library([task('with-file', [neverUploaded])]);
        const restored = applyImportSource('backup', source, validateBackupJson(serializeBackupData(source)).data!).data as AppData;
        const options = { name: 'computer', data: restored, encrypted: false, newLocation: false, hasFile: true, refusesUploads: true };
        const computer = createDevice(server, options);
        const syncComputer = async () => { vi.setSystemTime(Date.now() + 60_000); await computer.sync(); };
        await syncComputer();
        expect(server.document && attachmentOf(server.document)).toBeFalsy();
        computer.memory.put(FILE, edited);
        options.refusesUploads = false;
        await syncComputer();
        await syncComputer();

        expect(computer.errors).toEqual([]);
        expect(server.files.get('attachments/x.pdf')?.bytes).toEqual(edited);
        expect(attachmentOf(computer.data)?.pendingContentUpload).toBeUndefined();
    });

    it('keeps a file whose temporary upload copy disappears during the upload, and uploads it at the next sync', async () => {
        const server = createServer();
        const phone = createDevice(server, { name: 'phone', data: library([task('with-file', [neverUploaded])]), encrypted: false, newLocation: false, hasFile: true });
        const readBytes = phone.memory.fs.readBytes;
        let reads = 0;
        phone.memory.fs.readBytes = async (uri) => {
            reads += 1;
            if (reads === 2) throw new Error('ENOENT: no such file or directory');
            return readBytes(uri);
        };
        await phone.sync();

        expect(attachmentOf(phone.data)).toMatchObject({ uri: FILE, localStatus: 'available' });
        expect(attachmentOf(phone.data)?.deletedAt).toBeUndefined();
        expect(server.document && attachmentOf(server.document)).toBeFalsy();

        vi.setSystemTime(Date.now() + 60_000);
        await phone.sync();

        expect(attachmentOf(server.document!)).toMatchObject({ cloudKey: 'attachments/x.pdf' });
        expect(server.files.get('attachments/x.pdf')?.bytes).toEqual(BYTES);
    });
});

describe('an uploaded file is edited on the computer', () => {
    beforeEach(() => { clearAttachmentUploadGiveUps(); vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-07-15T00:00:00.000Z') }); });
    afterEach(() => { vi.useRealTimers(); });

    it('keeps the edit and gives it to the other device, also when that device adds another file first', async () => {
        const edited = new Uint8Array([9, 9, 9, 9, 9]);
        const server = createServer();
        const computer = createDevice(server, { name: 'computer', data: library([task('with-file', [neverUploaded]), task('other')]), encrypted: false, newLocation: false, hasFile: true });
        const phone = createDevice(server, { name: 'phone', data: library([]), encrypted: false, newLocation: false });
        const syncInTurn = async (devices: ReturnType<typeof createDevice>[]) => {
            for (const device of devices) {
                vi.setSystemTime(Date.now() + 60_000);
                await device.sync();
            }
        };
        await syncInTurn([computer, phone, computer, phone]);
        computer.memory.put(FILE, edited);
        const addedUri = `${MANAGED}y.pdf`;
        const addedAt = new Date(Date.now()).toISOString();
        phone.memory.put(addedUri, new Uint8Array([7]));
        phone.data = { ...phone.data, tasks: phone.data.tasks.map((item) => (item.id === 'other' ? {
            ...item, rev: 2, revBy: 'phone', updatedAt: addedAt,
            attachments: [{ id: 'y', kind: 'file', title: 'y.pdf', uri: addedUri, localStatus: 'available', createdAt: addedAt, updatedAt: addedAt }],
        } : item)) };

        await syncInTurn([phone, computer]);
        expect(computer.memory.read(FILE)).toEqual(edited);

        await syncInTurn([computer, phone, computer]);
        expect([...phone.errors, ...computer.errors]).toEqual([]);
        expect(server.files.get('attachments/x.pdf')?.bytes).toEqual(edited);
        for (const device of [phone, computer]) expect(device.memory.read(attachmentOf(device.data)!.uri)).toEqual(edited);
        expect(attachmentOf(computer.data)?.contentRev).toBe(1);
    });
});

describe('a new device joins a sync location that lost an uploaded file', () => {
    beforeEach(() => { clearAttachmentUploadGiveUps(); vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-07-15T00:00:00.000Z') }); });
    afterEach(() => { vi.useRealTimers(); });

    it.each([false, true])('joins, keeps the attachment, and the only copy on the computer stays, server merges %s', async (mergingServer) => {
        const server = createServer();
        const options = { encrypted: false, mergingServer };
        const computer = createDevice(server, { name: 'computer', data: library([task('with-file', [neverUploaded])]), newLocation: false, hasFile: true, ...options });
        await computer.sync();
        const uploaded = server.files.get('attachments/x.pdf')!;
        server.files.clear();
        const phone = createDevice(server, { name: 'phone', data: library([]), newLocation: true, ...options });
        const removed: string[] = [];
        const syncBoth = async (rounds: number) => {
            for (let round = 0; round < rounds; round += 1) for (const device of [phone, computer]) {
                vi.setSystemTime(Date.now() + 60_000);
                await device.sync();
                device.data = (await runAttachmentCleanupLifecycle({
                    appData: device.data, deleteLocalAttachment: async (item) => { removed.push(item.uri); return true; },
                })).appData;
            }
        };
        await syncBoth(3);
        const { writes } = server;
        await syncBoth(3);

        expect([...phone.errors, ...computer.errors]).toEqual([]);
        expect(removed).toEqual([]);
        expect(server.writes).toBe(writes);
        for (const data of [phone.data, computer.data, server.document!]) {
            expect(attachmentOf(data)).toMatchObject({ cloudKey: 'attachments/x.pdf' });
            expect(attachmentOf(data)?.deletedAt).toBeUndefined();
        }
        expect(attachmentOf(phone.data)?.localStatus).toBe('missing');
        expect(phone.logs).toContainEqual({
            message: 'Sync setup kept attachments whose file the sync location does not have',
            extra: { releaseCheck: 'v1.4.2/setup-keeps-missing-attachment', backend: 'webdav', count: '1' },
        });

        server.files.set('attachments/x.pdf', uploaded);
        phone.files.clearWebdavDownloadBackoff('x');
        await syncBoth(1);
        expect(phone.memory.read(attachmentOf(phone.data)!.uri)).toEqual(BYTES);
    });
});

describe('a file that was never uploaded, on a task or project in Trash', () => {
    beforeEach(() => { clearAttachmentUploadGiveUps(); vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-07-15T00:00:00.000Z') }); });
    afterEach(() => { vi.useRealTimers(); });

    type Device = ReturnType<typeof createDevice>;
    type OwnerKind = 'task' | 'project' | 'task in a project';
    const ownersWithFile = (kind: OwnerKind, attachment: Attachment): AppData => {
        const project = { id: 'project', title: 'project', status: 'active', color: '#000000', order: 0, tagIds: [], createdAt: STAMP, updatedAt: STAMP, rev: 1, revBy: 'computer' } as unknown as Project;
        if (kind === 'task') return library([task('with-file', [attachment])]);
        if (kind === 'project') return library([], [{ ...project, attachments: [attachment] }]);
        return library([{ ...task('with-file', [attachment]), projectId: 'project' }], [project]);
    };
    const fileRow = (data: AppData) => [...data.tasks, ...data.projects].flatMap((owner) => owner.attachments ?? []).find((item) => item.id === 'x');
    const changeOwners = (device: Device, patch: () => { deletedAt?: string; purgedAt?: string }) => {
        vi.setSystemTime(Date.now() + 60_000);
        const change = <T extends Task | Project>(owner: T): T => ({
            ...owner, ...patch(), updatedAt: new Date().toISOString(), rev: (owner.rev ?? 0) + 1, revBy: device.name,
        });
        device.data = { ...device.data, tasks: device.data.tasks.map(change), projects: device.data.projects.map(change) };
    };
    const moveToTrash = (device: Device) => changeOwners(device, () => ({ deletedAt: new Date().toISOString() }));
    const restoreFromTrash = (device: Device) => changeOwners(device, () => ({ deletedAt: undefined }));
    const deleteForever = (device: Device) => changeOwners(device, () => ({ deletedAt: new Date().toISOString(), purgedAt: new Date().toISOString() }));
    const syncAndCleanUp = async (devices: Device[], rounds: number) => {
        for (let round = 0; round < rounds; round += 1) for (const device of devices) {
            vi.setSystemTime(Date.now() + 60_000);
            await device.sync();
            const cleanup = await runAttachmentCleanupLifecycle({ appData: device.data, deleteLocalAttachment: async (item) => {
                if (device.memory.read(item.uri)) await device.memory.fs.delete(item.uri);
                return true;
            } });
            device.data = cleanup.appData;
        }
    };
    const createDevices = (server: Server, names: string[], source: AppData, options: { refusesUploads?: boolean; mergingServer?: boolean } = {}) => names.map((name) => createDevice(server, {
        name, data: name === 'computer' ? source : library([]), encrypted: false, newLocation: false, hasFile: name === 'computer', ...options,
    }));

    const cases = (['task', 'project', 'task in a project'] as const).flatMap((kind) => [['computer', 'phone'], ['phone', 'computer', 'tablet']].flatMap((names) => (
        ['computer', 'phone'].flatMap((actor) => [false, true].flatMap((refusesUploads) => [false, true].map((mergingServer) => ({ kind, names, actor, refusesUploads, mergingServer }))))
    )));

    it.each(cases)('is still there after a restore from Trash: $kind, devices $names, restored on $actor, upload refused $refusesUploads, server merges $mergingServer', async ({ kind, names, actor, refusesUploads, mergingServer }) => {
        const server = createServer();
        const devices = createDevices(server, names, ownersWithFile(kind, neverUploaded), { refusesUploads, mergingServer });
        const computer = devices.find((device) => device.name === 'computer')!;
        moveToTrash(computer);
        await syncAndCleanUp(devices, 3);

        expect(computer.memory.read(FILE)).toEqual(BYTES);
        expect(fileRow(computer.data)?.deletedAt).toBeUndefined();
        expect(fileRow(server.document!)).toBeUndefined();
        expect(computer.logs).toContainEqual({
            message: 'Sync kept file attachments that were never uploaded',
            extra: { releaseCheck: 'v1.4.2/missing-file-not-deleted', backend: 'webdav', count: '0', inTrash: '1' },
        });

        restoreFromTrash(devices.find((device) => device.name === actor)!);
        await syncAndCleanUp(devices, 4);
        const { writes } = server;
        await syncAndCleanUp(devices, 3);

        expect(server.writes).toBe(writes);
        expect(computer.memory.read(FILE)).toEqual(BYTES);
        expect(fileRow(computer.data)?.deletedAt).toBeUndefined();
        if (refusesUploads) return;
        expect(devices.flatMap((device) => device.errors)).toEqual([]);
        for (const device of devices) {
            expect(fileRow(device.data)).toMatchObject({ cloudKey: 'attachments/x.pdf', localStatus: 'available' });
            expect(device.memory.read(fileRow(device.data)!.uri)).toEqual(BYTES);
        }
    });

    it.each(cases)('is removed from this device after Delete forever: $kind, devices $names, deleted on $actor, upload refused $refusesUploads, server merges $mergingServer', async ({ kind, names, actor, refusesUploads, mergingServer }) => {
        const server = createServer();
        const devices = createDevices(server, names, ownersWithFile(kind, neverUploaded), { refusesUploads, mergingServer });
        moveToTrash(devices.find((device) => device.name === 'computer')!);
        await syncAndCleanUp(devices, 2);
        deleteForever(devices.find((device) => device.name === actor)!);
        await syncAndCleanUp(devices, 3);
        const { writes } = server;
        await syncAndCleanUp(devices, 3);

        expect(server.writes).toBe(writes);
        expect(devices.find((device) => device.name === 'computer')!.memory.read(FILE)).toBeUndefined();
        expect(JSON.stringify(server.document)).not.toContain('x.pdf');
    });

    it.each(cases.filter(({ actor, refusesUploads }) => actor === 'computer' && refusesUploads))('comes to rest when the server still holds an older deletion of it: $kind, devices $names, server merges $mergingServer', async ({ kind, names, mergingServer }) => {
        const server = createServer();
        const attachedAgain = { ...neverUploaded, updatedAt: '2026-07-14T00:00:00.000Z' };
        const devices = createDevices(server, names, ownersWithFile(kind, attachedAgain), { mergingServer });
        server.document = sanitizeAppDataForRemote(ownersWithFile(kind, { ...neverUploaded, deletedAt: STAMP }));
        moveToTrash(devices.find((device) => device.name === 'computer')!);
        await syncAndCleanUp(devices, 4);
        const { writes } = server;
        await syncAndCleanUp(devices, 6);

        expect(server.writes).toBe(writes);
        expect(devices.flatMap((device) => device.errors)).toEqual([]);
        expect(fileRow(server.document!)?.deletedAt).toBe(STAMP);
        expect(devices.find((device) => device.name === 'computer')!.memory.read(FILE)).toEqual(BYTES);
    });

    const deletionByOlderVersion: Attachment = { ...neverUploaded, uri: '', localStatus: undefined, deletedAt: STAMP };
    const guardCases = cases.filter(({ actor }) => actor === 'computer').flatMap((item) => (['live', 'in Trash', 'restored later'] as const).map((state) => ({ ...item, state })));

    it.each(guardCases)('is kept when a phone with an older version sent it as deleted: $kind, $state, devices $names, upload refused $refusesUploads, server merges $mergingServer', async ({ kind, names, refusesUploads, mergingServer, state }) => {
        const server = createServer();
        const devices = createDevices(server, names, ownersWithFile(kind, neverUploaded), { refusesUploads, mergingServer });
        const computer = devices.find((device) => device.name === 'computer')!;
        for (const device of devices) if (device !== computer) device.data = ownersWithFile(kind, deletionByOlderVersion);
        if (state !== 'live') moveToTrash(computer);
        server.document = sanitizeAppDataForRemote(ownersWithFile(kind, deletionByOlderVersion));
        await syncAndCleanUp(devices, 3);
        if (state === 'restored later') {
            restoreFromTrash(computer);
            await syncAndCleanUp(devices, 3);
        }
        const { writes } = server;
        const updatedAt = fileRow(computer.data)?.updatedAt;
        await syncAndCleanUp(devices, 10);

        expect(server.writes).toBe(writes);
        expect(writes).toBeLessThanOrEqual(6);
        expect(computer.memory.read(FILE)).toEqual(BYTES);
        expect(fileRow(computer.data)).toMatchObject({ uri: FILE, updatedAt });
        expect(fileRow(computer.data)?.deletedAt).toBeUndefined();
        if (refusesUploads || state === 'in Trash') return;
        for (const device of devices) {
            expect(fileRow(device.data)?.deletedAt).toBeUndefined();
            expect(device.memory.read(fileRow(device.data)!.uri)).toEqual(BYTES);
        }
    });

    it('is removed when the person deletes it on this device, also when the server holds an older deletion', async () => {
        const server = createServer();
        const devices = createDevices(server, ['computer', 'phone'], ownersWithFile('task', neverUploaded), { refusesUploads: true });
        const computer = devices[0]!;
        server.document = sanitizeAppDataForRemote(ownersWithFile('task', deletionByOlderVersion));
        await syncAndCleanUp(devices, 3);
        const deletedAt = new Date().toISOString();
        computer.data = { ...computer.data, tasks: computer.data.tasks.map((owner) => ({
            ...owner, updatedAt: deletedAt, rev: (owner.rev ?? 0) + 1, attachments: owner.attachments?.map((item) => ({ ...item, deletedAt, updatedAt: deletedAt })),
        })) };
        await syncAndCleanUp(devices, 3);

        expect(fileRow(computer.data)?.deletedAt).toBe(deletedAt);
        expect(fileRow(server.document!)?.deletedAt).toBe(deletedAt);
        expect(computer.memory.read(FILE)).toBeUndefined();
    });

    it('stays deleted when the person deletes it while a sync runs', () => {
        const before = ownersWithFile('task', neverUploaded);
        const deletedMeanwhile = ownersWithFile('task', { ...neverUploaded, deletedAt: '2026-07-15T00:00:00.000Z', updatedAt: '2026-07-15T00:00:00.000Z' });

        expect(fileRow(mergeAppData(before, deletedMeanwhile))?.deletedAt).toBe('2026-07-15T00:00:00.000Z');
    });

    it('is removed when it was uploaded and the person deletes it on another device', async () => {
        const server = createServer();
        const devices = createDevices(server, ['computer', 'phone'], ownersWithFile('task', neverUploaded));
        await syncAndCleanUp(devices, 3);
        const phone = devices[1]!;
        const deletedAt = new Date().toISOString();
        phone.data = { ...phone.data, tasks: phone.data.tasks.map((owner) => ({
            ...owner, updatedAt: deletedAt, rev: (owner.rev ?? 0) + 1, attachments: owner.attachments?.map((item) => ({ ...item, deletedAt, updatedAt: deletedAt })),
        })) };
        await syncAndCleanUp(devices, 3);

        expect(fileRow(devices[0]!.data)?.deletedAt).toBe(deletedAt);
        expect(devices[0]!.memory.read(FILE)).toBeUndefined();
    });

    describe.each(['task', 'project'] as const)('comes back after every device cleaned it up, on a %s', (kind) => {
        const changeFile = (device: Device, patch: () => Partial<Attachment>) => {
            vi.setSystemTime(Date.now() + 60_000);
            const updatedAt = new Date().toISOString();
            const change = <T extends Task | Project>(owner: T): T => ({
                ...owner, updatedAt, rev: (owner.rev ?? 0) + 1, revBy: device.name,
                attachments: owner.attachments?.map((item) => ({ ...item, ...patch(), updatedAt })),
            });
            device.data = { ...device.data, tasks: device.data.tasks.map(change), projects: device.data.projects.map(change) };
        };

        it.each((['remover', 'other device', 'full backup', 'merged backup'] as const).flatMap((way) => [false, true].map((mergingServer) => ({ way, mergingServer }))))(
            'the mark goes away and the file opens on each device: $way, server merges $mergingServer', async ({ way, mergingServer }) => {
                const server = createServer();
                const devices = createDevices(server, ['computer', 'phone'], ownersWithFile(kind, neverUploaded), { mergingServer });
                const [computer, phone] = devices as [Device, Device];
                await syncAndCleanUp(devices, 3);
                const backup = serializeBackupData(phone.data);
                changeFile(phone, () => ({ deletedAt: new Date().toISOString() }));
                await syncAndCleanUp(devices, 3);
                for (const device of devices) {
                    expect(fileRow(device.data)?.localStatus).toBe('missing');
                    expect(device.memory.read(FILE)).toBeUndefined();
                }

                if (way === 'remover') changeFile(phone, () => ({ deletedAt: undefined }));
                else if (way === 'other device') changeFile(computer, () => ({ deletedAt: undefined }));
                else phone.data = await markMissingLocalAttachmentFiles(
                    applyImportSource(way === 'full backup' ? 'backup' : 'backup-merge', phone.data, validateBackupJson(backup).data!).data as AppData,
                    phone.files.getLocalAttachmentPresence,
                );
                const restoredByMerge = way === 'merged backup' && Boolean(fileRow(phone.data)?.deletedAt);
                await syncAndCleanUp(devices, 4);

                expect(devices.flatMap((device) => device.errors)).toEqual([]);
                for (const device of devices) {
                    const row = fileRow(device.data)!;
                    expect(Boolean(row.deletedAt)).toBe(restoredByMerge);
                    expect(row.localStatus).toBe(restoredByMerge ? 'missing' : 'available');
                    expect(device.memory.read(row.uri)).toEqual(restoredByMerge ? undefined : BYTES);
                }
            },
        );
    });
});

describe('a backup is restored on a phone that does not have the attached file', () => {
    beforeEach(() => { clearAttachmentUploadGiveUps(); vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-07-15T00:00:00.000Z') }); });
    afterEach(() => { vi.useRealTimers(); });

    const NEWER = new Uint8Array([9, 9, 9, 9, 9]);
    const DAY = 25 * 60 * 60_000;
    const syncLater = async (device: ReturnType<typeof createDevice>, wait = 60_000) => {
        vi.setSystemTime(Date.now() + wait);
        await device.sync();
    };
    const restore = (current: AppData, backup: string) => applyImportSource('backup', current, validateBackupJson(backup).data!).data as AppData;
    const typeOn = (device: ReturnType<typeof createDevice>) => {
        device.data = { ...device.data, tasks: device.data.tasks.map((item) => (
            item.id === 'other' ? { ...item, title: 'typed on the phone', rev: 99, updatedAt: new Date().toISOString() } : item
        )) };
    };
    const uploadedOnComputer = async (encrypted: boolean) => {
        const server = createServer();
        server.document = library([]);
        const computer = createDevice(server, { name: 'computer', data: library([task('with-file', [neverUploaded]), task('other')]), encrypted, newLocation: false, hasFile: true, checksFilesEverySync: true });
        await syncLater(computer);
        await syncLater(computer);
        return { server, computer, backup: serializeBackupData(computer.data) };
    };
    const contentOn = (device: ReturnType<typeof createDevice>) => device.memory.read(attachmentOf(device.data)!.uri);

    it.each([true, false].flatMap((encrypted) => (['never', 'before the restore', 'after the restore'] as const).flatMap((replaced) => (
        [true, false].map((phoneFirst) => ({ encrypted, replaced, phoneFirst }))
    ))))('syncs and keeps the newest file: %o', async ({ encrypted, replaced, phoneFirst }) => {
        const { server, computer, backup } = await uploadedOnComputer(encrypted);
        const replace = () => { computer.memory.put(FILE, NEWER); };
        if (replaced === 'before the restore') { replace(); await syncLater(computer, DAY); }
        const phone = createDevice(server, { name: 'phone', data: restore(library([]), backup), encrypted, newLocation: false });
        if (replaced === 'after the restore') replace();
        for (let round = 0; round < 4; round += 1) for (const device of phoneFirst ? [phone, computer] : [computer, phone]) await syncLater(device, DAY);
        typeOn(phone);
        await syncLater(phone);
        await syncLater(computer);

        expect(phone.errors).toEqual([]);
        expect(computer.errors).toEqual([]);
        expect(computer.data.tasks.find((item) => item.id === 'other')?.title).toBe('typed on the phone');
        const expected = replaced === 'never' ? BYTES : NEWER;
        expect(contentOn(phone)).toEqual(expected);
        expect(contentOn(computer)).toEqual(expected);
        expect(attachmentOf(server.document!)).toMatchObject({ cloudKey: 'attachments/x.pdf', fileHash: attachmentOf(computer.data)!.fileHash });
        expect(attachmentOf(phone.data)?.pendingContentUpload).toBeUndefined();
        expect(phone.logs.filter((line) => line.extra?.releaseCheck === 'v1.4.2/lost-upload-dropped')).toHaveLength(1);
    });

    it.each(['gone', 'not in the synced data'] as const)('syncs when the file on the server is %s', async (state) => {
        const { server, backup } = await uploadedOnComputer(false);
        if (state === 'gone') server.files.clear();
        else server.document = library([]);
        const phone = createDevice(server, { name: 'phone', data: restore(library([]), backup), encrypted: false, newLocation: false });
        await syncLater(phone);
        typeOn(phone);
        await syncLater(phone);

        expect(phone.errors).toEqual([]);
        expect(server.document!.tasks.find((item) => item.id === 'other')?.title).toBe('typed on the phone');
        expect(attachmentOf(server.document!)).toMatchObject({ id: 'x' });
        expect(attachmentOf(server.document!)?.deletedAt).toBeUndefined();
        if (state !== 'gone') expect(contentOn(phone)).toEqual(BYTES);
    });

    it.each([
        ['its own path', FILE], ['a path of a computer', 'C:\\\\Users\\\\Bob\\\\attachments\\\\x.pdf'],
    ])('connects the restored library to a new location: %s', async (_label, uri) => {
        const { server, backup } = await uploadedOnComputer(false);
        const phone = createDevice(server, { name: 'phone', data: restore(library([]), backup.replaceAll(FILE, uri)), encrypted: false, newLocation: true, keepsExistingFiles: true });
        for (let round = 0; round < 3; round += 1) await syncLater(phone);

        expect(phone.errors).toEqual([]);
        expect(attachmentOf(phone.data)).toMatchObject({ uri: FILE, localStatus: 'available' });
        expect(contentOn(phone)).toEqual(BYTES);
        expect(attachmentOf(server.document!)?.deletedAt).toBeUndefined();
    });

    it.each([
        ['a path of an earlier installation', 'file:///old-container/attachments/x.pdf'],
        ['a path of a computer', 'C:\\Users\\Bob\\attachments\\x.pdf'],
    ])('never replaces an edit that waits for its upload when the address changes to %s', async (_label, uri) => {
        const EDIT = new Uint8Array([7, 7, 7]);
        const { server, computer } = await uploadedOnComputer(false);
        const options = { name: 'phone', data: computer.data, encrypted: false, newLocation: false, hasFile: true, checksFilesEverySync: true, refusesUploads: false };
        const phone = createDevice(server, options);
        await syncLater(phone);
        phone.memory.put(FILE, EDIT);
        options.refusesUploads = true;
        await syncLater(phone, DAY);
        expect(attachmentOf(phone.data)).toMatchObject({ pendingContentUpload: true });
        phone.data = JSON.parse(JSON.stringify(phone.data).replaceAll(FILE, JSON.stringify(uri).slice(1, -1))) as AppData;
        const { getInfo } = phone.memory.fs;
        phone.memory.fs.getInfo = async (path) => {
            if (path.startsWith('file:///old-container/')) throw new Error('invalidRequest');
            return getInfo(path);
        };
        options.refusesUploads = false;
        for (let round = 0; round < 3; round += 1) await syncLater(phone, DAY);

        expect(phone.memory.read(FILE)).toEqual(EDIT);
        expect(attachmentOf(phone.data)).toMatchObject({ pendingContentUpload: true });
    });

    const BOBS_PATH = 'C:\\Users\\Bob\\attachments\\x.pdf';
    const atAddress = (backup: string, uri: string) => backup.replaceAll(FILE, JSON.stringify(uri).slice(1, -1));
    const failReadsOf = (device: ReturnType<typeof createDevice>, prefix: string, result: () => never) => {
        const { getInfo } = device.memory.fs;
        device.memory.fs.getInfo = async (path) => (path.startsWith(prefix) ? result() : getInfo(path));
    };
    const unreadable = () => { throw new Error('invalidRequest'); };
    const uploadsLeftOut = (device: ReturnType<typeof createDevice>) => device.logs.filter((line) => line.extra?.releaseCheck === 'v1.4.2/upload-already-on-server');

    describe.each([true, false])('and cannot upload it from the address in the backup, encryption %s', (encrypted) => {
        it.each([
            ['a document of another app that cannot be read', 'content://provider/document/1'],
            ['a recording in the folder of an earlier installation', 'file:///old-container/audio-captures/x.pdf'],
        ])('syncs when the server has the same content: %s', async (_label, uri) => {
            const { server, computer, backup } = await uploadedOnComputer(encrypted);
            const before = structuredClone(server.files.get('attachments/x.pdf'));
            const phone = createDevice(server, { name: 'phone', data: restore(library([]), atAddress(backup, uri)), encrypted, newLocation: false, keepsExistingFiles: true });
            failReadsOf(phone, uri.slice(0, 12), unreadable);
            await syncLater(phone);
            typeOn(phone);
            for (let round = 0; round < 3; round += 1) for (const device of [phone, computer]) await syncLater(device, DAY);

            expect(phone.errors).toEqual([]);
            expect(computer.data.tasks.find((item) => item.id === 'other')?.title).toBe('typed on the phone');
            expect(attachmentOf(phone.data)?.pendingContentUpload).toBeUndefined();
            expect(uploadsLeftOut(phone)).toEqual([{
                message: 'Attachment uploads that the server already has left out',
                extra: { releaseCheck: 'v1.4.2/upload-already-on-server', backend: 'webdav', count: '1' },
            }]);
            expect(server.files.get('attachments/x.pdf')).toEqual(before);
            expect(contentOn(computer)).toEqual(BYTES);
            expect(attachmentOf(phone.data)).toMatchObject({ uri, localStatus: 'available' });
        });

        it('syncs and keeps an edit in the copy that is here, when the backup has a path of a computer', async () => {
            const EDIT = new Uint8Array([7, 7, 7]);
            const { server, computer, backup } = await uploadedOnComputer(encrypted);
            const phone = createDevice(server, { name: 'phone', data: restore(library([]), atAddress(backup, BOBS_PATH)), encrypted, newLocation: false, keepsExistingFiles: true, checksFilesEverySync: true });
            phone.memory.put(FILE, EDIT);
            await syncLater(phone);
            typeOn(phone);
            for (let round = 0; round < 3; round += 1) for (const device of [phone, computer]) await syncLater(device, DAY);

            expect(phone.errors).toEqual([]);
            expect(computer.data.tasks.find((item) => item.id === 'other')?.title).toBe('typed on the phone');
            expect(phone.memory.read(FILE)).toEqual(EDIT);
            expect(uploadsLeftOut(phone)).toHaveLength(1);
        });

        it('takes the file that another device replaces after the restore', async () => {
            const { server, computer, backup } = await uploadedOnComputer(encrypted);
            const phone = createDevice(server, { name: 'phone', data: restore(library([]), atAddress(backup, 'content://provider/document/1')), encrypted, newLocation: false, keepsExistingFiles: true });
            failReadsOf(phone, 'content://', unreadable);
            await syncLater(phone);
            computer.memory.put(FILE, NEWER);
            for (let round = 0; round < 3; round += 1) for (const device of [computer, phone]) await syncLater(device, DAY);

            expect(phone.errors).toEqual([]);
            expect(contentOn(computer)).toEqual(NEWER);
            expect(attachmentOf(server.document!)?.fileHash).toBe(attachmentOf(computer.data)?.fileHash);
        });

        it('still waits when the server has other content', async () => {
            const { server, computer, backup } = await uploadedOnComputer(encrypted);
            computer.memory.put(FILE, NEWER);
            await syncLater(computer, DAY);
            const phone = createDevice(server, { name: 'phone', data: restore(library([]), atAddress(backup, BOBS_PATH)), encrypted, newLocation: false, keepsExistingFiles: true });
            phone.memory.put(FILE, BYTES);
            const newerOnServer = attachmentOf(server.document!);
            await syncLater(phone);

            expect(phone.errors).toEqual([]);
            expect(attachmentOf(server.document!)).toEqual(newerOnServer);
            expect(attachmentOf(phone.data)).toMatchObject({ pendingContentUpload: true });
            expect(uploadsLeftOut(phone)).toEqual([]);
        });

        it('a device that can upload sends the file when the server lost it', async () => {
            const { server, backup } = await uploadedOnComputer(encrypted);
            server.files.clear();
            const options = { name: 'phone', data: restore(library([]), backup), encrypted, newLocation: false, keepsExistingFiles: true, hasFile: true, refusesUploads: true };
            const phone = createDevice(server, options);
            await syncLater(phone);
            expect(attachmentOf(phone.data)).toMatchObject({ pendingContentUpload: true });
            options.refusesUploads = false;
            await syncLater(phone);

            expect(server.files.has('attachments/x.pdf')).toBe(true);
            expect(uploadsLeftOut(phone)).toEqual([]);
        });
    });

    it('leaves out only a waiting upload of which the live server row has the same key and checksum', async () => {
        const waiting: Attachment = { ...neverUploaded, cloudKey: 'attachments/x.pdf', fileHash: 'a'.repeat(64), contentRev: 4, contentMtimeMs: 1, contentSize: 3, pendingContentUpload: true };
        const onServer: Attachment = { ...waiting, uri: '', localStatus: undefined, fileHash: 'A'.repeat(64), contentRev: 3, contentMtimeMs: undefined, contentSize: undefined, pendingContentUpload: undefined };
        const kept: [Attachment, Attachment | null][] = [
            [{ ...waiting, id: 'other-key' }, { ...onServer, cloudKey: 'attachments/other.pdf' }],
            [{ ...waiting, id: 'other-checksum' }, { ...onServer, fileHash: 'b'.repeat(64) }],
            [{ ...waiting, id: 'no-checksum', fileHash: undefined }, { ...onServer, fileHash: undefined }],
            [{ ...waiting, id: 'not-waiting', pendingContentUpload: undefined }, onServer],
            [{ ...waiting, id: 'deleted-here', deletedAt: STAMP }, onServer],
            [{ ...waiting, id: 'deleted-there' }, { ...onServer, deletedAt: STAMP }],
            [{ ...waiting, id: 'not-there' }, null],
            [{ ...waiting, id: 'can-upload' }, onServer],
        ];
        const local = library([task('with-file', [waiting, ...kept.map(([row]) => row)]), task('trash-there', [{ ...waiting, id: 'in-trash' }])]);
        const server = library([
            task('with-file', [onServer, ...kept.flatMap(([{ id }, row]) => (row ? [{ ...row, id }] : []))]),
            { ...task('trash-there', [{ ...onServer, id: 'in-trash' }]), deletedAt: STAMP },
        ]);
        const { data, leftOut } = await leaveOutUploadsOnServer(local, server, async ({ id }) => id === 'can-upload');

        expect(leftOut).toBe(1);
        expect(data.tasks[0].attachments![0]).toEqual({ ...waiting, contentRev: 3, pendingContentUpload: undefined });
        expect(data.tasks[0].attachments!.slice(1)).toEqual(local.tasks[0].attachments!.slice(1));
        expect(data.tasks[1]).toEqual(local.tasks[1]);
    });

    describe.each([true, false])('with File Sync, encryption %s', (encrypted) => {
        it('brings an edit to a device that restored its backup without the file before it synced the edit', async () => {
            const server = createServer();
            const computer = createDevice(server, { name: 'computer', data: library([task('with-file', [neverUploaded])]), encrypted, newLocation: false, hasFile: true, usesFileSync: true, keepsExistingFiles: true });
            const phone = createDevice(server, { name: 'phone', data: library([]), encrypted, newLocation: false, usesFileSync: true, keepsExistingFiles: true });
            for (const device of [computer, phone]) await syncLater(device);
            const edit = new Uint8Array([9, 9, 9]);
            computer.memory.put(attachmentOf(computer.data)!.uri, edit);
            const backup = serializeBackupData(phone.data);
            phone.memory.files.clear();
            phone.data = await markMissingLocalAttachmentFiles(restore(phone.data, backup), phone.files.getLocalAttachmentPresence);
            for (const device of [computer, phone, computer, phone]) await syncLater(device, DAY);

            expect([computer.errors, phone.errors]).toEqual([[], []]);
            expect(contentOn(phone)).toEqual(edit);
            expect(contentOn(computer)).toEqual(edit);
        });

        it.each(['an edit', 'an edit and a failed write of the library', 'an edit on each device'] as const)('gives two devices the same file after %s', async (moment) => {
            for (let round = 0; round < 8; round += 1) {
                const server = createServer();
                const computer = createDevice(server, { name: 'computer', data: library([task('with-file', [neverUploaded])]), encrypted, newLocation: false, hasFile: true, usesFileSync: true, keepsExistingFiles: true });
                const phone = createDevice(server, { name: 'phone', data: library([]), encrypted, newLocation: false, usesFileSync: true, keepsExistingFiles: true });
                for (const device of [computer, phone]) await syncLater(device);
                expect(contentOn(phone)).toEqual(BYTES);

                const edits = [new Uint8Array([9, 9, 9, round]), new Uint8Array([8, 8, 8, 8, round])];
                computer.memory.put(attachmentOf(computer.data)!.uri, edits[0]);
                if (moment === 'an edit on each device') phone.memory.put(attachmentOf(phone.data)!.uri, edits[1]);
                computer.failsNextWrite = moment === 'an edit and a failed write of the library';
                const expectedErrors = computer.failsNextWrite ? 1 : 0;
                for (const device of [computer, computer, phone, computer, phone]) await syncLater(device, DAY);

                expect([computer.errors.length, phone.errors.length]).toEqual([expectedErrors, 0]);
                expect(contentOn(phone)).toEqual(contentOn(computer));
                expect(moment === 'an edit on each device' ? edits : [edits[0]]).toContainEqual(contentOn(computer));
                const { cloudKey, fileHash } = attachmentOf(server.document!)!;
                expect(cloudKey).toContain(fileHash);
                expect(server.folder.has(`${SYNC_FOLDER}${cloudKey}`)).toBe(true);
            }
        });
    });

    describe.each([true, false])('with File Sync, encryption %s, after a device with an older version wrote an edit with the address of the old file', (encrypted) => {
        const EDIT = new Uint8Array([9, 9, 9, 9, 9]);
        const downloadLogs = (device: ReturnType<typeof createDevice>) => device.fileLogs.filter(({ extra }) => (
            extra?.releaseCheck === 'v1.4.2/attachment-download-by-checksum'
        ));
        const addTask = (device: ReturnType<typeof createDevice>, id: string) => { device.data = { ...device.data, tasks: [...device.data.tasks, task(id)] }; };
        const openLibrary = async () => {
            const server = createServer();
            const phone = createDevice(server, { name: 'phone', data: library([]), encrypted, newLocation: false, usesFileSync: true, keepsExistingFiles: true });
            const computer = createDevice(server, { name: 'computer', data: library([task('with-file', [neverUploaded])]), encrypted, newLocation: false, hasFile: true, usesFileSync: true, keepsExistingFiles: true });
            for (const device of [computer, phone]) await syncLater(device);
            const old = attachmentOf(server.document!)!;
            computer.memory.put(attachmentOf(computer.data)!.uri, EDIT);
            await syncLater(computer, DAY);
            const edited = attachmentOf(server.document!)!;
            const withRow = (data: AppData, change: Partial<Attachment>): AppData => ({ ...data, tasks: data.tasks.map((item) => (
                item.id === 'with-file' ? { ...item, attachments: [{ ...item.attachments![0], ...change }] } : item
            )) });
            const wrongRow = { cloudKey: old.cloudKey, fileHash: edited.fileHash, contentRev: edited.contentRev };
            server.document = withRow(server.document!, wrongRow);
            computer.data = withRow(computer.data, wrongRow);
            phone.data = withRow(phone.data, { ...wrongRow, staleContentHash: old.fileHash, contentMtimeMs: undefined, contentSize: undefined });
            return { server, phone, computer, wrongRow, rightKey: edited.cloudKey! };
        };
        const syncWithNewTasks = async (devices: ReturnType<typeof createDevice>[], round: string) => {
            for (const [index, device] of devices.entries()) {
                addTask(device, `${round}-${index}`);
                await syncLater(device, DAY);
            }
        };

        it('brings the edit to the other device and to a new device, and leaves the row as it is', async () => {
            const { server, phone, computer, wrongRow } = await openLibrary();
            const laptop = createDevice(server, { name: 'laptop', data: library([]), encrypted, newLocation: false, usesFileSync: true, keepsExistingFiles: true });
            await syncWithNewTasks([phone, computer, laptop], 'first');
            for (const device of [phone, computer, laptop]) expect(contentOn(device)).toEqual(EDIT);
            for (const data of [server.document!, phone.data, computer.data, laptop.data]) expect(attachmentOf(data)).toMatchObject(wrongRow);
            for (const device of [phone, laptop]) expect(downloadLogs(device)).toHaveLength(1);
            expect(downloadLogs(computer)).toEqual([]);

            const writes = server.writes;
            for (const device of [phone, computer, laptop, phone, computer, laptop]) await syncLater(device, DAY);
            expect(server.writes).toBe(writes);
            expect([phone.errors, computer.errors, laptop.errors]).toEqual([[], [], []]);
            expect(downloadLogs(phone)).toHaveLength(1);
        });

        it('keeps the edit when the other device then restores its own backup', async () => {
            const { phone, computer } = await openLibrary();
            await syncWithNewTasks([phone, computer], 'first');
            phone.data = await markMissingLocalAttachmentFiles(restore(phone.data, serializeBackupData(phone.data)), phone.files.getLocalAttachmentPresence);
            await syncWithNewTasks([phone, computer, phone, computer], 'second');

            for (const device of [phone, computer]) expect(contentOn(device)).toEqual(EDIT);
        });

        it.each(['is not in the folder', 'has other content'] as const)('keeps the old file and tries no more often when the file of the edit %s', async (state) => {
            const { server, phone, computer, wrongRow, rightKey } = await openLibrary();
            const rightFile = `${SYNC_FOLDER}${rightKey}`;
            const otherContent = new Uint8Array([6, 6, 6, 6, 6]);
            const stored = encrypted ? await encryptSyncArtifact(otherContent, MATERIAL, undefined, { kind: 'attachment', cloudKey: rightKey }) : otherContent;
            if (state === 'is not in the folder') server.folder.delete(rightFile);
            else server.folder.set(rightFile, { bytes: stored, mtimeMs: 1 });
            const files = [...server.folder.keys()];
            await syncWithNewTasks([phone, computer, phone, computer], 'first');

            expect(contentOn(phone)).toEqual(BYTES);
            expect(contentOn(computer)).toEqual(EDIT);
            expect([phone.errors, computer.errors]).toEqual([[], []]);
            for (const data of [server.document!, phone.data, computer.data]) {
                expect(attachmentOf(data)).toMatchObject(wrongRow);
                expect(attachmentOf(data)!.deletedAt).toBeUndefined();
            }
            expect([...server.folder.keys()]).toEqual(files);
            expect(downloadLogs(phone)).toEqual([]);
        });

        it('brings an edit of a file in Trash to the other device after the task is restored', async () => {
            for (let round = 0; round < 8; round += 1) {
                const server = createServer();
                const computer = createDevice(server, { name: 'computer', data: library([task('with-file', [neverUploaded])]), encrypted, newLocation: false, hasFile: true, usesFileSync: true, keepsExistingFiles: true });
                const phone = createDevice(server, { name: 'phone', data: library([]), encrypted, newLocation: false, usesFileSync: true, keepsExistingFiles: true });
                for (const device of [computer, phone]) await syncLater(device);
                const setDeleted = (device: ReturnType<typeof createDevice>, deletedAt: string | undefined) => {
                    device.data = { ...device.data, tasks: device.data.tasks.map((item) => (
                        item.id === 'with-file' ? { ...item, deletedAt, rev: (item.rev ?? 0) + 1, revBy: device.name, updatedAt: new Date().toISOString() } : item
                    )) };
                };
                setDeleted(phone, new Date().toISOString());
                await syncLater(phone);
                const edit = new Uint8Array([9, 9, 9, round]);
                computer.memory.put(attachmentOf(computer.data)!.uri, edit);
                for (const device of [computer, phone]) await syncLater(device, DAY);
                setDeleted(phone, undefined);
                await syncWithNewTasks([phone, computer, phone, computer, phone], 'after');

                for (const device of [phone, computer]) expect(contentOn(device)).toEqual(edit);
            }
        });
    });

    it('downloads to the place of an edit that is away only when that place is in the attachments folder of the app', async () => {
        const waiting: Attachment = { ...neverUploaded, cloudKey: 'attachments/x.pdf', fileHash: 'a'.repeat(64), contentMtimeMs: 1, contentSize: 3, pendingContentUpload: true };
        const targetFor = async (uri: string) => {
            const { data } = await dropLostAttachmentUploads(library([task('with-file', [{ ...waiting, uri }])]), async () => true);
            return resolveAttachmentDownloadTargetPath(attachmentOf(data)!, `${MANAGED}x.generation.pdf`, { kind: 'absent' });
        };
        expect(await targetFor(FILE)).toBe(FILE);
        for (const uri of ['content://provider/document/12', 'file:///home/other/attachments/x.pdf']) {
            expect(await targetFor(uri)).toBe(`${MANAGED}x.generation.pdf`);
        }
    });

    const AWAY_EDIT = '0'.repeat(16) + 'a'.repeat(48);
    it.each([
        ['a file with the time of before the restore', {}, {}, 'a'.repeat(64)],
        ['a file that changed after the restore', { contentMtimeMs: Date.parse(STAMP) + 1 }, {}, AWAY_EDIT],
        ['an owner that was changed after the restore', {}, { updatedAt: '2026-07-02T00:00:00.000Z', revBy: 'computer' }, AWAY_EDIT],
        ['an owner that was never restored', {}, { revBy: 'computer' }, AWAY_EDIT],
    ])('takes the missing file for an old copy only when the row is as version 1.4.1 restored it: %s', async (_label, row, owner, expected) => {
        const waiting: Attachment = {
            ...neverUploaded, cloudKey: 'attachments/x.pdf', fileHash: 'a'.repeat(64), contentMtimeMs: Date.parse(STAMP), contentSize: 3, pendingContentUpload: true, ...row,
        };
        const restored = { ...task('with-file', [waiting]), revBy: 'backup-restore', ...owner };
        const project = { ...restored, id: 'project', status: 'active', color: '#000000', order: 0, tagIds: [], attachments: [{ ...waiting, id: 'y' }] } as unknown as Project;
        const { data } = await dropLostAttachmentUploads(library([restored], [project]), async () => true);

        expect([...data.tasks, ...data.projects].map((item) => item.attachments?.[0].staleContentHash)).toEqual([expected, expected]);
    });

    it('drops only an upload whose file is gone, and then takes the content of the sync location', async () => {
        const waiting: Attachment = { ...neverUploaded, cloudKey: 'attachments/x.pdf', fileHash: 'a'.repeat(64), contentRev: 4, pendingContentUpload: true };
        const others: Attachment[] = [
            { ...waiting, id: 'uploaded', pendingContentUpload: undefined },
            { ...waiting, id: 'no-copy', cloudKey: undefined },
            { ...waiting, id: 'deleted', deletedAt: STAMP },
            { ...waiting, id: 'here' },
        ];
        const before = library([task('with-file', [waiting, ...others])]);
        const { data, dropped } = await dropLostAttachmentUploads(before, async (attachment) => attachment.id !== 'here');

        expect(dropped).toEqual([waiting]);
        expect(data.tasks[0].attachments!.slice(1)).toEqual(before.tasks[0].attachments!.slice(1));
        expect(JSON.parse(JSON.stringify(data.tasks[0].attachments![0]))).toEqual({
            ...neverUploaded, localStatus: 'missing', cloudKey: 'attachments/x.pdf', staleContentHash: 'a'.repeat(64),
        });
        const onServer: Attachment = { ...neverUploaded, uri: '', localStatus: undefined, cloudKey: 'attachments/x.pdf', fileHash: 'b'.repeat(64) };
        for (const contentRev of [undefined, 1]) {
            const merged = attachmentOf(mergeAppData(data, library([task('with-file', [{ ...onServer, contentRev }])])));
            expect(merged).toMatchObject({ fileHash: 'b'.repeat(64), staleContentHash: 'a'.repeat(64), localStatus: 'missing' });
            expect(merged?.pendingContentUpload).toBeUndefined();
        }
    });

    it.each([
        ['the old content of the backup', BYTES, NEWER],
        ['other content', new Uint8Array([7, 7, 7]), new Uint8Array([7, 7, 7])],
    ])('a file that comes back with %s does not lose the newest content', async (_label, comesBack, expected) => {
        const { server, computer, backup } = await uploadedOnComputer(false);
        computer.memory.put(FILE, NEWER);
        await syncLater(computer, DAY);
        const phone = createDevice(server, { name: 'phone', data: restore(library([]), backup), encrypted: false, newLocation: false });
        server.files.delete('attachments/x.pdf');
        await syncLater(phone);
        server.files.set('attachments/x.pdf', { bytes: NEWER, version: 9 });
        phone.memory.put(FILE, comesBack);
        for (let round = 0; round < 3; round += 1) for (const device of [phone, computer]) await syncLater(device, DAY);

        expect(phone.errors).toEqual([]);
        expect(server.files.get('attachments/x.pdf')?.bytes).toEqual(expected);
        expect(contentOn(phone)).toEqual(expected);
        expect(contentOn(computer)).toEqual(expected);
    });

    it.each([
        ['has the content of the edit', { fileHash: 'a'.repeat(64), contentRev: 1 }, false],
        ['is older', { fileHash: 'b'.repeat(64), contentRev: undefined }, false],
        ['has as many edits with other content', { fileHash: 'b'.repeat(64), contentRev: 1 }, true],
        ['has more edits', { fileHash: 'b'.repeat(64), contentRev: 4 }, true],
        ['has as many edits and no checksum', { fileHash: undefined, contentRev: 1 }, true],
        ['has as many edits as an edit that was never sent', { fileHash: 'b'.repeat(64), contentRev: 1 }, false, 'a'.repeat(64)],
        ['has more edits than an edit that was never sent', { fileHash: 'b'.repeat(64), contentRev: 2 }, true, 'a'.repeat(64)],
    ])('lets a file at the sync location replace an edit that is away only when another device changed it: the row there %s', async (_label, row, replaced, staleContentHash?: string) => {
        const edited: Attachment = { ...neverUploaded, staleContentHash, cloudKey: 'attachments/x.pdf', fileHash: 'a'.repeat(64), contentRev: 1, contentMtimeMs: Date.parse(STAMP), contentSize: 3, pendingContentUpload: true };
        const { data, dropped } = await dropLostAttachmentUploads(library([task('with-file', [edited])]), async () => true);
        const onServer = library([{ ...task('with-file'), attachments: [{ ...edited, uri: '', localStatus: undefined, contentMtimeMs: undefined, contentSize: undefined, pendingContentUpload: undefined, ...row }] }]);
        const merged = mergeAppData(data, onServer);
        const result = preferServerVersionsToDroppedUploads(merged, onServer, new Map(dropped.map((attachment) => [attachment.id, attachment])));

        expect(result.preferred).toBe(replaced ? 1 : 0);
        expect(attachmentOf(result.data)?.staleContentHash).toBe(replaced ? 'a'.repeat(64) : AWAY_EDIT);
    });

    it('keeps waiting while it cannot tell whether the file is there', async () => {
        const { server, backup } = await uploadedOnComputer(false);
        const phone = createDevice(server, { name: 'phone', data: restore(library([]), backup), encrypted: false, newLocation: false });
        phone.memory.fs.getInfo = async () => { throw new Error('denied'); };
        const rowOnServer = attachmentOf(server.document!);
        await syncLater(phone);

        expect(phone.errors).toEqual([]);
        expect(attachmentOf(server.document!)).toEqual(rowOnServer);
        expect(attachmentOf(phone.data)).toMatchObject({ pendingContentUpload: true, fileHash: attachmentOf(server.document!)!.fileHash });
    });
});

describe.each(['WebDAV', 'File Sync', 'Self-Hosted', 'Dropbox'] as const)('the file of an edit that is not uploaded yet is away for a sync, with %s', (method) => {
    beforeEach(() => { clearAttachmentUploadGiveUps(); vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-07-15T00:00:00.000Z') }); });
    afterEach(() => { vi.useRealTimers(); });

    const DAY = 25 * 60 * 60_000;
    const [EDIT, OTHER] = [new Uint8Array([9, 9, 9, 9, 9]), new Uint8Array([8, 8, 8, 8, 8, 8])];
    const downloadsWithoutOpening = method !== 'Self-Hosted';
    type Device = ReturnType<typeof createDevice>;
    const contentOn = (device: Device) => device.memory.read(attachmentOf(device.data)!.uri);
    const syncLater = async (...devices: Device[]) => {
        for (const device of devices) {
            vi.setSystemTime(Date.now() + DAY);
            await device.sync();
        }
    };
    const edit = (device: Device, bytes: Uint8Array) => {
        const { uri } = attachmentOf(device.data)!;
        device.memory.put(uri, bytes);
        device.memory.files.get(uri)!.mtimeMs = Date.now();
    };
    const takeAway = ({ memory }: Device, what: 'the file' | 'the folder') => {
        const { fs, files } = memory;
        const away = [...files].filter(([path]) => path.startsWith(MANAGED));
        for (const [path] of away) files.delete(path);
        const { move, copy, writeBytes } = fs;
        const refuse = (path: string) => { if (path.startsWith(MANAGED)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); };
        if (what === 'the folder') Object.assign(fs, {
            move: async (from: string, to: string) => { refuse(to); await move(from, to); },
            copy: async (from: string, to: string) => { refuse(to); await copy(from, to); },
            writeBytes: async (path: string, bytes: Uint8Array) => { refuse(path); await writeBytes(path, bytes); },
        });
        return () => {
            Object.assign(fs, { move, copy, writeBytes });
            for (const [path, file] of away) files.set(path, file);
        };
    };
    const restore = async (device: Device, backup: string) => {
        const restored = applyImportSource('backup', device.data, validateBackupJson(backup).data!).data as AppData;
        device.data = await markMissingLocalAttachmentFiles(restored, device.files.getLocalAttachmentPresence);
    };
    const restoreWithVersion141 = async (device: Device, backup: string) => {
        const fromBackup = attachmentOf(JSON.parse(backup) as AppData)!;
        await restore(device, backup);
        const { contentMtimeMs, contentSize } = fromBackup;
        expect([contentMtimeMs, contentSize]).toEqual([expect.any(Number), expect.any(Number)]);
        device.data = { ...device.data, tasks: device.data.tasks.map((item) => ({
            ...item, attachments: item.attachments?.map((attachment) => ({ ...attachment, contentMtimeMs, contentSize, staleContentHash: undefined })),
        })) };
    };
    const openOnDevice = (device: Device) => {
        device.memory.put(FILE, BYTES);
        device.data = { ...device.data, tasks: device.data.tasks.map((item) => ({
            ...item, attachments: item.attachments?.map((attachment) => ({ ...attachment, uri: FILE, localStatus: 'available' as const })),
        })) };
    };
    const openDevices = async (comparesFingerprints = false) => {
        const server = createServer();
        const options = { encrypted: false, newLocation: false, usesFileSync: method === 'File Sync', keepsExistingFiles: true, checksFilesEverySync: true, refusesUploads: false, comparesFingerprints,
            ...(method === 'Self-Hosted' || method === 'Dropbox' ? { service: method, mergingServer: method === 'Self-Hosted' } : {}) };
        const editorOptions = { ...options, name: 'computer', data: library([task('with-file', [neverUploaded])]), hasFile: true };
        const editor = createDevice(server, editorOptions);
        const other = createDevice(server, { ...options, name: 'phone', data: library([]) });
        await syncLater(editor, other);
        if (method === 'Self-Hosted') {
            openOnDevice(other);
            await syncLater(other);
        }
        return { server, editor, other, refuseUploads: (refuses: boolean) => { editorOptions.refusesUploads = refuses; } };
    };
    const openWaitingEdit = async (beforeEdit: (devices: Awaited<ReturnType<typeof openDevices>>) => Promise<void> = async () => undefined) => {
        const devices = await openDevices();
        await beforeEdit(devices);
        edit(devices.editor, EDIT);
        devices.refuseUploads(true);
        await syncLater(devices.editor);
        expect(attachmentOf(devices.editor.data)).toMatchObject({ pendingContentUpload: true, fileHash: await computeSha256Hex(EDIT) });
        devices.refuseUploads(false);
        devices.editor.errors.length = 0;
        return devices;
    };

    it.each(['the file', 'the folder'] as const)('keeps and uploads the edit when %s comes back', async (what) => {
        const { editor, other } = await openWaitingEdit();
        const comeBack = takeAway(editor, what);
        await syncLater(editor, editor);
        expect(editor.errors).toEqual([]);
        comeBack();
        const lines: LogPayload[] = [];
        setLogger((payload) => { lines.push(payload); });
        try { await syncLater(editor, other, editor, other); } finally { setLogger(consoleLogger); }

        for (const device of [editor, other]) expect(contentOn(device)).toEqual(EDIT);
        expect([editor.errors, other.errors]).toEqual([[], []]);
        expect(lines.filter((line) => line.context?.releaseCheck === 'v1.4.2/away-edit-returned')).toHaveLength(what === 'the folder' || !downloadsWithoutOpening ? 1 : 0);
    });

    it.each([[1, 0], [3, 0], [0, 1], [0, 3], [1, 1], [1, 3]])('gives way to the version of another device while the folder is away: %i edits before the next sync of this device, %i after it', async (editsBefore, editsAfter) => {
        const { server, editor, other } = await openWaitingEdit();
        const newDevice = createDevice(server, { name: 'tablet', data: library([]), encrypted: false, newLocation: false, usesFileSync: method === 'File Sync',
            ...(method === 'Self-Hosted' || method === 'Dropbox' ? { service: method, mergingServer: method === 'Self-Hosted' } : {}) });
        const comeBack = takeAway(editor, 'the folder');
        const version = (count: number) => new Uint8Array([7, 7, 7, 7, count]);
        const newest = version(editsBefore + editsAfter);
        for (let count = 1; count <= editsBefore; count += 1) {
            edit(other, version(count));
            await syncLater(other);
        }
        await syncLater(editor, editor);
        for (let count = 1; count <= editsAfter; count += 1) {
            edit(other, version(editsBefore + count));
            await syncLater(other, editor);
        }
        const { writes } = server;
        const storedFiles = () => [...server.files.values(), ...server.folder.values()].map(({ bytes }) => String(bytes));
        const storedBefore = storedFiles();
        comeBack();
        const lines: LogPayload[] = [];
        setLogger((payload) => { lines.push(payload); });
        try { await syncLater(editor, other, editor, other, newDevice); } finally { setLogger(consoleLogger); }

        for (const device of [editor, other]) expect(contentOn(device)).toEqual(newest);
        if (downloadsWithoutOpening) expect(contentOn(newDevice)).toEqual(newest);
        expect(server.writes).toBe(writes);
        expect(storedFiles()).toEqual(storedBefore);
        expect(lines.map((line) => line.context?.releaseCheck)).not.toContain('v1.4.2/away-edit-returned');
        expect(attachmentOf(editor.data)).toMatchObject({ localStatus: 'available', fileHash: await computeSha256Hex(newest) });
        expect([editor.errors, other.errors, newDevice.errors]).toEqual([[], [], []]);
    });

    it.each([
        ['another name', { title: 'renamed.pdf' }],
        ['another version number', { contentRev: 7 }],
    ])('still uploads the edit when the row at the sync location only gets %s while the folder is away', async (_label, change) => {
        const { server, editor, other } = await openWaitingEdit();
        const comeBack = takeAway(editor, 'the folder');
        await syncLater(editor);
        const { fileHash } = attachmentOf(server.document!)!;
        vi.setSystemTime(Date.now() + DAY);
        const updatedAt = new Date().toISOString();
        other.data = { ...other.data, tasks: other.data.tasks.map((item) => ({
            ...item, updatedAt, rev: (item.rev ?? 0) + 1, revBy: 'phone', attachments: item.attachments?.map((attachment) => ({ ...attachment, ...change, updatedAt })),
        })) };
        await syncLater(other, editor);
        expect(attachmentOf(editor.data)).toMatchObject({ ...change, fileHash, localStatus: 'missing' });
        comeBack();
        await syncLater(editor, other, editor, other);

        for (const device of [editor, other]) expect(contentOn(device)).toEqual(EDIT);
        expect([editor.errors, other.errors]).toEqual([[], []]);
    });

    it('keeps the edit when the task is opened while the file is away', async () => {
        const { editor, other } = await openWaitingEdit();
        const comeBack = takeAway(editor, 'the folder');
        editor.data = await markMissingLocalAttachmentFiles(editor.data, editor.files.getLocalAttachmentPresence);
        expect(attachmentOf(editor.data)).toMatchObject({ localStatus: 'missing', pendingContentUpload: true });
        await syncLater(editor);
        comeBack();
        await syncLater(editor, other, editor, other);

        for (const device of [editor, other]) expect(contentOn(device)).toEqual(EDIT);
    });

    it('keeps an edit that was made after a backup was restored', async () => {
        const { editor, other } = await openWaitingEdit(async (devices) => {
            const backup = serializeBackupData(devices.editor.data);
            vi.setSystemTime(Date.now() + DAY);
            await restore(devices.editor, backup);
            await syncLater(devices.editor, devices.other);
        });
        const restored = editor.data.tasks.find((item) => item.id === 'with-file')!;
        expect(restored).toMatchObject({ revBy: 'backup-restore', updatedAt: attachmentOf(editor.data)!.updatedAt });
        const comeBack = takeAway(editor, 'the folder');
        await syncLater(editor);
        comeBack();
        await syncLater(editor, other, editor, other);

        for (const device of [editor, other]) expect(contentOn(device)).toEqual(EDIT);
    });

    it('keeps the edit when a backup of the same edit is restored while the file is away', async () => {
        const { editor, other } = await openWaitingEdit();
        const comeBack = takeAway(editor, 'the folder');
        await restore(editor, serializeBackupData(editor.data));
        await syncLater(editor);
        comeBack();
        await syncLater(editor, other, editor, other);

        for (const device of [editor, other]) expect(contentOn(device)).toEqual(EDIT);
    });

    it('gives way to the version of another device that then moved the task to Trash, after the task is restored', async () => {
        const { editor, other } = await openWaitingEdit();
        const comeBack = takeAway(editor, 'the folder');
        edit(other, OTHER);
        await syncLater(other);
        const setDeletedAt = (device: Device, deletedAt: string | undefined) => {
            vi.setSystemTime(Date.now() + DAY);
            const updatedAt = new Date().toISOString();
            device.data = { ...device.data, tasks: device.data.tasks.map((item) => ({ ...item, deletedAt, updatedAt, rev: (item.rev ?? 0) + 1, revBy: 'phone' })) };
        };
        setDeletedAt(other, new Date().toISOString());
        await syncLater(other, editor);
        expect(editor.data.tasks.find((item) => item.id === 'with-file')?.deletedAt).toBeDefined();
        setDeletedAt(other, undefined);
        await syncLater(other);
        comeBack();
        await syncLater(editor, other, editor, other);

        for (const device of [editor, other]) expect(contentOn(device)).toEqual(OTHER);
        expect([editor.errors, other.errors]).toEqual([[], []]);
    });

    it.each([
        ['nobody else edits it', 0, 0],
        ['another device edits it before the next sync of this device', 1, 0],
        ['another device edits it after the next sync of this device', 0, 1],
    ])('treats an earlier upload of this device as older than an edit that was never sent: %s', async (_label, editsBefore, editsAfter) => {
        const { server, editor, other } = await openWaitingEdit();
        const withAttachment = (data: AppData, change: (attachment: Attachment) => Partial<Attachment>): AppData => ({
            ...data, tasks: data.tasks.map((item) => ({ ...item, attachments: item.attachments?.map((attachment) => ({ ...attachment, ...change(attachment) })) })),
        });
        server.document = withAttachment(server.document!, () => ({ contentRev: 1 }));
        editor.data = withAttachment(editor.data, ({ fileHash }) => ({ staleContentHash: fileHash }));
        other.data = withAttachment(other.data, () => ({ contentRev: 1 }));
        const comeBack = takeAway(editor, 'the folder');
        if (editsBefore > 0) {
            edit(other, OTHER);
            await syncLater(other);
        }
        await syncLater(editor);
        if (editsAfter > 0) {
            edit(other, OTHER);
            await syncLater(other, editor);
        }
        comeBack();
        await syncLater(editor, other, editor, other);

        for (const device of [editor, other]) expect(contentOn(device)).toEqual(editsBefore + editsAfter > 0 ? OTHER : EDIT);
        expect([editor.errors, other.errors]).toEqual([[], []]);
    });

    it('keeps an edit of an uploaded edit whose library write failed', async () => {
        const devices = await openDevices();
        const { editor, other } = devices;
        editor.failsNextWrite = true;
        edit(editor, OTHER);
        await syncLater(editor);
        edit(editor, EDIT);
        devices.refuseUploads(true);
        await syncLater(editor);
        devices.refuseUploads(false);
        expect(attachmentOf(editor.data)).toMatchObject({ pendingContentUpload: true, contentRev: 2 });
        const comeBack = takeAway(editor, 'the folder');
        await syncLater(editor);
        comeBack();
        await syncLater(editor, other, editor, other);

        for (const device of [editor, other]) expect(contentOn(device)).toEqual(EDIT);
    });

    it('does not put the old file of a restored backup over the newer file when this device had a waiting edit before the restore', async () => {
        const { editor, other, refuseUploads } = await openDevices();
        const backup = serializeBackupData(editor.data);
        refuseUploads(true);
        edit(editor, EDIT);
        await syncLater(editor);
        refuseUploads(false);
        edit(other, OTHER);
        await syncLater(other);
        const comeBack = takeAway(editor, 'the folder');
        await restore(editor, backup);
        await syncLater(editor);
        comeBack();
        editor.memory.put(FILE, BYTES);
        await syncLater(editor, other, editor, other);

        for (const device of [editor, other]) expect(contentOn(device)).toEqual(OTHER);
    });

    it('takes the version of the sync location and comes to rest when the file never comes back', async () => {
        const { server, editor, other } = await openWaitingEdit();
        takeAway(editor, 'the file');
        await syncLater(editor, other, editor, other);
        const { writes } = server;
        await syncLater(editor, other, editor, other);

        expect(contentOn(editor)).toEqual(downloadsWithoutOpening ? BYTES : undefined);
        expect(contentOn(other)).toEqual(BYTES);
        expect(server.writes).toBe(writes);
        expect([editor.errors, other.errors]).toEqual([[], []]);
    });

    it.each([{ name: 'restored by this version', restoreBackup: restore }, { name: 'restored by version 1.4.1', restoreBackup: restoreWithVersion141 }])('does not put the old file of a restored backup over the newer file of the sync location, $name', async ({ restoreBackup }) => {
        const { editor, other } = await openDevices();
        const backup = serializeBackupData(editor.data);
        edit(other, OTHER);
        await syncLater(other);
        const comeBack = takeAway(editor, 'the folder');
        vi.setSystemTime(Date.now() + DAY);
        await restoreBackup(editor, backup);
        await syncLater(editor);
        comeBack();
        await syncLater(editor, other, editor, other);

        for (const device of [editor, other]) expect(contentOn(device)).toEqual(OTHER);
        expect([editor.errors, other.errors]).toEqual([[], []]);
    });

    describe.each([{ check: 'reads the library', comparesFingerprints: false }, { check: 'compares fingerprints', comparesFingerprints: true }])('and another device, which $check, waits for the newer version of a file', ({ comparesFingerprints }) => {
        const MINUTE = 60_000;
        const fullSyncs = (count: number) => (method === 'File Sync' ? 20 : count);
        const countsOf = (full: number, downloads: number) => ({
            early: 20 - full, reads: comparesFingerprints ? full : 20, writes: 0, downloads,
        });
        const waitForNewerFile = async () => {
            const devices = await openDevices(comparesFingerprints);
            edit(devices.editor, EDIT);
            await syncLater(devices.editor);
            devices.server.failsDownloads = true;
            await syncLater(devices.other);
            devices.server.failsDownloads = false;
            expect(contentOn(devices.other)).toEqual(BYTES);
            return devices;
        };
        const syncTwentyTimes = async ({ server }: Awaited<ReturnType<typeof openDevices>>, device: Device) => {
            const counts = { reads: server.reads, writes: server.writes, downloads: server.downloads };
            const linesBefore = device.logs.length;
            for (let run = 0; run < 20; run += 1) {
                vi.setSystemTime(Date.now() + 5 * MINUTE);
                await device.sync();
            }
            const early = device.logs.slice(linesBefore).filter((line) => line.extra?.releaseCheck === 'v1.2.7/cycle-unchanged-skip').length;
            return { early, reads: server.reads - counts.reads, writes: server.writes - counts.writes, downloads: server.downloads - counts.downloads };
        };

        it('gets the newer version after a failed download, without another change', async () => {
            const devices = await waitForNewerFile();
            expect(getAttachmentUploadNoteKey(attachmentOf(devices.other.data)!)).toBeNull();
            const counts = await syncTwentyTimes(devices, devices.other);

            expect(contentOn(devices.other)).toEqual(EDIT);
            expect(counts).toEqual(countsOf(fullSyncs(method === 'WebDAV' ? 2 : 1), 1));
        });

        it('ends early every time when no file waits', async () => {
            const devices = await openDevices(comparesFingerprints);
            await syncLater(devices.other);

            expect(await syncTwentyTimes(devices, devices.other)).toEqual(countsOf(fullSyncs(0), 0));
        });

        it('ends early between its attempts when the sync location has lost the file', async () => {
            const devices = await waitForNewerFile();
            devices.server.files.clear();
            for (const path of devices.server.folder.keys()) if (path.includes('/attachments/')) devices.server.folder.delete(path);
            const counts = await syncTwentyTimes(devices, devices.other);

            expect(contentOn(devices.other)).toEqual(BYTES);
            expect(devices.other.errors).toEqual([]);
            expect(counts).toEqual(countsOf(fullSyncs(7), method === 'File Sync' ? 0 : 7));
        });

        it('says that a newer version is too large, stops asking for it, and takes the next version that fits', async () => {
            const devices = await openDevices(comparesFingerprints);
            const note = () => getAttachmentUploadNoteKey(attachmentOf(devices.other.data)!);
            edit(devices.editor, EDIT);
            await syncLater(devices.editor);
            devices.server.downloadsTooLarge = true;
            await syncLater(devices.other);

            expect(note()).toBe('attachments.tooLargeToDownload');
            const { early, writes } = await syncTwentyTimes(devices, devices.other);
            expect({ early, writes }).toEqual({ early: 20 - fullSyncs(0), writes: 0 });
            expect(note()).toBe('attachments.tooLargeToDownload');
            expect(contentOn(devices.other)).toEqual(BYTES);
            expect(devices.other.errors).toEqual([]);

            devices.server.downloadsTooLarge = false;
            edit(devices.editor, OTHER);
            await syncLater(devices.editor, devices.other);
            vi.setSystemTime(Date.now() + 20 * MINUTE);
            await devices.other.sync();
            expect(contentOn(devices.other)).toEqual(OTHER);
            expect(note()).toBeNull();
        });

        it('drops the note about the size when the same version is downloaded after all', async () => {
            const devices = await openDevices(comparesFingerprints);
            const note = () => getAttachmentUploadNoteKey(attachmentOf(devices.other.data)!);
            edit(devices.editor, EDIT);
            await syncLater(devices.editor);
            devices.server.downloadsTooLarge = true;
            await syncLater(devices.other);
            expect(note()).toBe('attachments.tooLargeToDownload');

            devices.server.downloadsTooLarge = false;
            devices.editor.data = { ...devices.editor.data, tasks: [...devices.editor.data.tasks, task('another-change')] };
            vi.setSystemTime(Date.now() + 20 * MINUTE);
            await syncLater(devices.editor, devices.other);

            expect(contentOn(devices.other)).toEqual(EDIT);
            expect(note()).toBeNull();
        });

        it('ends early between its attempts when the old copy cannot be read', async () => {
            const devices = await waitForNewerFile();
            const { getInfo } = devices.other.memory.fs;
            devices.other.memory.fs.getInfo = async (path) => {
                if (path === attachmentOf(devices.other.data)!.uri) throw new Error('denied');
                return getInfo(path);
            };

            expect(await syncTwentyTimes(devices, devices.other)).toEqual(countsOf(fullSyncs(7), 0));
            expect(contentOn(devices.other)).toEqual(BYTES);
        });
    });
});
