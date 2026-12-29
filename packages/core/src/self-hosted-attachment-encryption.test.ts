import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppData, Attachment, Task } from './types';
import { clearAttachmentUploadGiveUps, getAttachmentUploadNoteKey, getHeldUploadRetryAt } from './attachment-upload-refusal';
import { clearIdleSyncCycleSnapshot, runSharedSyncCycle } from './sync-run';
import { cloneAppData } from './sync-runtime-utils';
import { createMemoryFileSystem, createMemoryStorage, createRecordingLog, MANAGED } from './__fixtures__/mobile-attachment-fakes';
import { bytesToBase64 } from './base64-bytes';
import { createMobileAttachmentAvailability } from './mobile-attachment-availability';
import { createMobileAttachmentBackends } from './mobile-attachment-backends';
import { createMobileAttachmentCommon } from './mobile-attachment-common';
import { createMobileAttachmentFiles } from './mobile-attachment-files';
import { defaultSyncCryptoPrimitives, encryptSyncArtifact, SYNC_CRYPTO_DEFAULT_KDF_PARAMS } from './sync-crypto';
import {
    SyncEncryptionTerminalError,
    type SyncEncryptionLocalState,
} from './sync-encryption';
import { createSyncEncryptionStateStore } from './sync-encryption-local-state';
import {
    CLOUD_PROVIDER_KEY, CLOUD_TOKEN_KEY, CLOUD_URL_KEY, SYNC_BACKEND_KEY, SYNC_ENCRYPTION_KEY_KEY, SYNC_ENCRYPTION_STATE_KEY,
} from './sync-storage-keys';

const STAMP = '2026-07-01T00:00:00.000Z';
const BASE_URL = 'https://sync.example/v1';
const WEBDAV_SCOPE = '["webdav","https://dav.example/","u"]';
const SELF_HOSTED_SCOPE = '["cloud","selfhosted","https://sync.example/v1/data"]';
const TARGET = `${MANAGED}x.txt`;
const KEPT = new Uint8Array(32).fill(7);
const MATERIAL = { key: KEPT, salt: new Uint8Array(16).fill(9), params: SYNC_CRYPTO_DEFAULT_KDF_PARAMS };
const LOCAL_BYTES = new Uint8Array([1, 2, 3]);
const attachment = (patch: Partial<Attachment>): Attachment => ({
    id: 'x', kind: 'file', title: 'x.txt', uri: '', createdAt: STAMP, updatedAt: STAMP, ...patch,
});
const toUpload = attachment({ uri: TARGET, localStatus: 'available' });
const toDownload = attachment({ localStatus: 'missing', cloudKey: 'attachments/x.txt' });
const plainTask = (id: string): Task => ({ id, title: id, status: 'next', tags: [], contexts: [], createdAt: STAMP, updatedAt: STAMP });
const libraryWith = (item: Attachment): AppData => ({
    tasks: [{ id: 't', title: 'T', status: 'next', tags: [], contexts: [], createdAt: STAMP, updatedAt: STAMP, attachments: [item] }],
    projects: [], sections: [], areas: [], people: [], settings: {},
});

const used = { discoveredSalt: '09'.repeat(16), discoveredParams: SYNC_CRYPTO_DEFAULT_KDF_PARAMS, discoveredScope: WEBDAV_SCOPE };
const keptStates: [string, Partial<SyncEncryptionLocalState>, boolean][] = [
    ['the encryption of WebDAV is kept', { state: 'enabled', ...used }, true],
    ['the encryption of WebDAV is kept, but this device cannot read its secret', { state: 'enabled', ...used }, false],
    ['WebDAV is encrypted and this device was never unlocked', { state: 'remote-encrypted-no-key', ...used }, false],
    ['WebDAV waits for a choice about encryption', { state: 'remote-plaintext', ...used }, true],
];

const createPhone = async (state: Partial<SyncEncryptionLocalState>, holdsSecret: boolean, served: Uint8Array = LOCAL_BYTES) => {
    const memory = createMemoryFileSystem();
    const { storage } = createMemoryStorage();
    const { log } = createRecordingLog();
    await storage.setItem(SYNC_BACKEND_KEY, 'cloud');
    await storage.setItem(CLOUD_PROVIDER_KEY, 'selfhosted');
    await storage.setItem(CLOUD_URL_KEY, `${BASE_URL}/data`);
    await storage.setItem(SYNC_ENCRYPTION_STATE_KEY, JSON.stringify({ version: 1, ...state }));
    const secrets: Record<string, string> = { [CLOUD_TOKEN_KEY]: 'throwaway-token', ...(holdsSecret ? { [SYNC_ENCRYPTION_KEY_KEY]: bytesToBase64(KEPT) } : {}) };
    const store = createSyncEncryptionStateStore({
        storage, readActiveScope: async () => SELF_HOSTED_SCOPE, log: { info: () => undefined, warn: () => undefined },
        secureConfig: { getSecureConfigValue: async (name) => secrets[name] ?? null, setSecureConfigValue: async () => undefined, deleteSecureConfigValue: async (name) => { delete secrets[name]; } },
    });
    const put = vi.fn(async (..._args: unknown[]) => undefined);
    const files = createMobileAttachmentFiles({
        fs: memory.fs, storage, log, getSecureConfigValue: async (name) => secrets[name] ?? null,
        fetch: vi.fn() as unknown as typeof fetch, dropboxAuth: {} as never, core: { isSandboxMode: () => false },
    });
    const installer = { installAttachmentFileGeneration: async (staged: string, target: string) => {
        await memory.fs.move(staged, target);
        return { status: 'installed' };
    } } as never;
    const common = createMobileAttachmentCommon({
        fs: memory.fs, files, installer, crypto: defaultSyncCryptoPrimitives, encryption: { ...store, logSyncEncryptionEvent: async () => undefined },
        installerMayBeMissing: () => false, timersPaused: () => true, uploads: { createUploadTask: () => null },
    });
    const backends = createMobileAttachmentBackends({
        fs: memory.fs, files, common, installer, log,
        core: {
            withRetry: (operation) => operation(), cloudPutFile: put as never, cloudAttachmentExists: async () => true,
            webdavMakeDirectory: put as never, webdavPutFileVersioned: put as never, uploadDropboxFile: put as never,
        } as never,
    });
    const availability = createMobileAttachmentAvailability({
        files, common, storage, encryption: store, getDropboxClientId: async () => 'client',
        core: { withRetry: (operation: () => Promise<unknown>) => operation(), cloudGetFile: async () => served.slice().buffer } as never,
    });
    const library = { local: libraryWith(toDownload), server: null as AppData | null, writes: 0 };
    const sync = (activationProbe = false) => {
        clearIdleSyncCycleSnapshot();
        return runSharedSyncCycle({
            options: { manual: true, activationProbe },
            storage: {
                readPersistedLocal: async () => cloneAppData(library.local),
                persistLocal: async (data) => { library.local = cloneAppData(data); },
                persistSyncStatus: async () => undefined,
                readFastSyncState: async () => null,
                writeFastSyncState: async () => undefined,
                injectExternalCalendars: async (data) => data,
                persistExternalCalendars: async () => undefined,
            },
            notifier: {
                setStep: () => undefined, logInfo: () => undefined, logWarning: () => undefined, logWarningExtra: () => undefined,
                sanitizeLogMessage: (message) => message, logSyncError: async () => null, logMergeSummary: () => undefined,
            },
            store: {
                getLastDataChangeAt: () => 1,
                getInMemorySnapshot: () => cloneAppData(library.local),
                captureInMemorySnapshot: () => ({ ...cloneAppData(library.local), people: [] }),
                flushPendingSave: async () => undefined,
                setUiError: () => undefined,
                getSettings: () => library.local.settings,
            },
            hooks: {
                setupCycle: async () => ({
                    kind: 'ready' as const, backend: 'cloud' as const, cloudProvider: 'selfhosted' as const, fastSyncScope: null, locationScope: null,
                    io: {
                        readRemote: async () => (library.server ? cloneAppData(library.server) : null),
                        writeRemote: async (data) => {
                            library.server = JSON.parse(JSON.stringify(data)) as AppData;
                            library.writes += 1;
                        },
                        readRemoteFingerprint: async () => null,
                        syncAttachments: (data, helpers) => backends.syncCloudAttachments(
                            data, { url: `${BASE_URL}/data`, token: 'throwaway-token' }, BASE_URL,
                            { phase: helpers.phase, activationProbe: helpers.activationProbe },
                        ),
                    },
                }),
                requestFollowUp: () => undefined, requestFollowUpAfter: () => undefined,
                formatErrorMessage: (error) => (error instanceof Error ? error.message : String(error)),
                finalizeErrorStatus: async () => undefined, finalizeSuccess: async () => undefined,
            },
            policy: { preSyncAttachmentsBeforeFastCheck: true, enableReadCheckSkip: true, postMergeAttachmentErrorPolicy: 'fail', attachmentPhasesEnabled: true },
            now: () => new Date(),
        });
    };
    const setEncryption = async (next: Partial<SyncEncryptionLocalState> | null) => {
        await store.getSyncEncryptionStatus();
        store.syncEncryptionLocalState.write(next && { version: 1, ...next } as SyncEncryptionLocalState);
        if (next === null) delete secrets[SYNC_ENCRYPTION_KEY_KEY];
    };
    return { memory, secrets, put, backends, availability, library, sync, setEncryption };
};

describe('attachments on Self-Hosted sync while encryption of another sync method is kept', () => {
    beforeEach(clearAttachmentUploadGiveUps);
    afterEach(clearAttachmentUploadGiveUps);

    it.each(keptStates)('opens a file that is only on the server: %s', async (_label, state, holdsSecret) => {
        const phone = await createPhone(state, holdsSecret);
        const before = { ...phone.secrets };
        const opened = await phone.availability.ensureAttachmentAvailableDetailed(toDownload);

        expect(opened.status).toBe('available');
        expect(phone.memory.read(TARGET)).toEqual(LOCAL_BYTES);
        expect(phone.secrets).toEqual(before);
    });

    it('still opens an encrypted file that an older version uploaded there', async () => {
        const sealed = await encryptSyncArtifact(LOCAL_BYTES, MATERIAL, defaultSyncCryptoPrimitives, { kind: 'attachment', cloudKey: 'attachments/x.txt' });
        const phone = await createPhone(keptStates[0]![1], true, sealed);

        expect((await phone.availability.ensureAttachmentAvailableDetailed(toDownload)).status).toBe('available');
        expect(phone.memory.read(TARGET)).toEqual(LOCAL_BYTES);
    });

    it.each([
        ['an encryption change is not finished', { state: 'enabled', ...used, incompleteTransition: 'enable' }],
        ['this location is partly encrypted', { state: 'off', partlyEncryptedScope: SELF_HOSTED_SCOPE }],
    ] as const)('still refuses a readable file when %s', async (_label, state) => {
        const phone = await createPhone(state, true);

        expect((await phone.availability.ensureAttachmentAvailableDetailed(toDownload)).status).not.toBe('available');
        expect(phone.memory.read(TARGET)).toBeUndefined();
    });

    it.each(keptStates)('lets no other sync method send a file without encryption: %s', async (_label, state, holdsSecret) => {
        const phone = await createPhone(state, holdsSecret);
        phone.memory.put(TARGET, LOCAL_BYTES);
        const data = libraryWith(toUpload);
        const options = { phase: 'post-merge' as const, material: null };
        const runs = [
            () => phone.backends.syncWebdavAttachments(data, { url: 'https://dav.example/data.json', username: 'u', password: 'p' }, 'https://dav.example', undefined, options),
            () => phone.backends.syncDropboxAttachments(data, 'client', vi.fn() as unknown as typeof fetch, options),
            () => phone.backends.syncFileAttachments(data, 'file:///sync/data.json', undefined, options),
        ];
        for (const run of runs) await expect(run()).rejects.toBeInstanceOf(SyncEncryptionTerminalError);

        expect(phone.put).not.toHaveBeenCalled();
        expect([...phone.memory.files.keys()]).toEqual([TARGET]);
    });

    it.each(keptStates)('syncs everything else in both directions, keeps the file here and says why: %s', async (_label, state, holdsSecret) => {
        const phone = await createPhone(state, holdsSecret);
        phone.memory.put(TARGET, LOCAL_BYTES);
        phone.library.local = { ...libraryWith(toUpload), tasks: [...libraryWith(toUpload).tasks, plainTask('typed-here')] };
        phone.library.server = { ...libraryWith(toUpload), tasks: [plainTask('typed-there')] };
        const before = { ...phone.secrets };

        for (let round = 0; round < 3; round += 1) expect(await phone.sync()).toMatchObject({ success: true });

        expect(phone.library.server.tasks.map((task) => task.id).sort()).toEqual(['t', 'typed-here', 'typed-there']);
        expect(phone.library.server.tasks.find((task) => task.id === 't')?.attachments ?? []).toEqual([]);
        expect(phone.library.local.tasks.map((task) => task.id).sort()).toEqual(['t', 'typed-here', 'typed-there']);
        const kept = phone.library.local.tasks.find((task) => task.id === 't')!.attachments![0]!;
        expect(kept).toMatchObject({ uri: TARGET, localStatus: 'available' });
        expect(kept.cloudKey).toBeUndefined();
        expect(kept.deletedAt).toBeUndefined();
        expect(phone.put).not.toHaveBeenCalled();
        expect(phone.memory.read(TARGET)).toEqual(LOCAL_BYTES);
        expect(phone.secrets).toEqual(before);
        expect(getAttachmentUploadNoteKey(kept)).toBe('attachments.heldByEncryption');
        expect(getHeldUploadRetryAt()).toBeUndefined();
        expect(phone.library.writes).toBe(1);
    });

    it('keeps a changed file on this device and leaves the server row of the older version', async () => {
        const phone = await createPhone(keptStates[0]![1], true);
        phone.memory.put(TARGET, LOCAL_BYTES);
        const older = { cloudKey: 'attachments/x.txt', fileHash: 'cd'.repeat(32), contentRev: 1 };
        phone.library.local = libraryWith({ ...toUpload, cloudKey: 'attachments/x.txt', fileHash: 'ab'.repeat(32), contentRev: 2, pendingContentUpload: true });
        phone.library.server = libraryWith({ ...attachment({}), ...older });
        phone.library.local.tasks.push({ ...phone.library.local.tasks[0]!, id: 'typed-here', attachments: [] });

        expect(await phone.sync()).toMatchObject({ success: true });

        expect(phone.put).not.toHaveBeenCalled();
        expect(phone.library.server?.tasks.map((task) => task.id).sort()).toEqual(['t', 'typed-here']);
        expect(phone.library.server?.tasks.find((task) => task.id === 't')?.attachments).toEqual([expect.objectContaining(older)]);
        const kept = phone.library.local.tasks.find((task) => task.id === 't')!.attachments![0]!;
        expect(kept).toMatchObject({ fileHash: 'ab'.repeat(32), contentRev: 2, pendingContentUpload: true });
        expect(getAttachmentUploadNoteKey(kept)).toBe('attachments.heldByEncryption');
        expect(getHeldUploadRetryAt()).toBeUndefined();
    });

    it('keeps a changed file on this device and out of the sent library when the server has no row of it', async () => {
        const phone = await createPhone(keptStates[0]![1], true);
        phone.memory.put(TARGET, LOCAL_BYTES);
        const changed = { cloudKey: 'attachments/x.txt', fileHash: 'ab'.repeat(32), contentRev: 2, pendingContentUpload: true };
        phone.library.local = libraryWith({ ...toUpload, ...changed });
        phone.library.local.tasks.push({ ...phone.library.local.tasks[0]!, id: 'typed-here', attachments: [] });

        expect(await phone.sync()).toMatchObject({ success: true });

        expect(phone.put).not.toHaveBeenCalled();
        expect(phone.library.server?.tasks.map((task) => task.id).sort()).toEqual(['t', 'typed-here']);
        expect(phone.library.server?.tasks.flatMap((task) => task.attachments ?? [])).toEqual([]);
        const kept = phone.library.local.tasks.find((task) => task.id === 't')!.attachments![0]!;
        expect(kept).toMatchObject({ uri: TARGET, ...changed });
        expect(getAttachmentUploadNoteKey(kept)).toBe('attachments.heldByEncryption');
    });

    it('uploads the file at the next sync after the encryption is off', async () => {
        const phone = await createPhone(keptStates[0]![1], true);
        phone.memory.put(TARGET, LOCAL_BYTES);
        phone.library.local = libraryWith(toUpload);
        await phone.sync();
        await phone.setEncryption(null);

        expect(await phone.sync()).toMatchObject({ success: true });

        expect(phone.put).toHaveBeenCalledTimes(1);
        expect(phone.library.server?.tasks[0]?.attachments?.[0]).toMatchObject({ cloudKey: 'attachments/x.txt' });
        expect(getAttachmentUploadNoteKey(phone.library.local.tasks[0]!.attachments![0]!)).toBeNull();
    });

    it('a move to Self-Hosted still refuses to finish without the file', async () => {
        const phone = await createPhone(keptStates[0]![1], true);
        phone.memory.put(TARGET, LOCAL_BYTES);
        phone.library.local = libraryWith(toUpload);

        expect(await phone.sync(true)).toMatchObject({ success: false, error: expect.stringContaining('SYNC_ENCRYPTION_ATTACHMENT_POSTURE') });
        expect(phone.library.server).toBeNull();
        expect(phone.put).not.toHaveBeenCalled();
    });

    it.each([
        ['an encryption change is not finished', { state: 'enabled', ...used, incompleteTransition: 'enable' }],
        ['this location is partly encrypted', { state: 'off', partlyEncryptedScope: SELF_HOSTED_SCOPE }],
    ] as const)('sends nothing and stops when %s', async (_label, state) => {
        const phone = await createPhone(state, true);
        phone.memory.put(TARGET, LOCAL_BYTES);
        phone.library.local = libraryWith(toUpload);

        expect(await phone.sync()).toMatchObject({ success: false });
        expect(phone.library.server).toBeNull();
        expect(phone.put).not.toHaveBeenCalled();
    });

    it('asks again right before it sends, so an encryption that starts during the upload stops the file', async () => {
        const phone = await createPhone(keptStates[0]![1], false);
        await phone.setEncryption(null);
        phone.memory.put(TARGET, LOCAL_BYTES);
        const readBytes = phone.memory.fs.readBytes;
        phone.memory.fs.readBytes = async (uri) => {
            await phone.setEncryption(keptStates[0]![1]);
            return readBytes(uri);
        };
        await phone.backends.syncCloudAttachments(libraryWith(toUpload), { url: `${BASE_URL}/data`, token: 'throwaway-token' }, BASE_URL, { phase: 'post-merge' });
        expect(phone.put).not.toHaveBeenCalled();
    });
});
