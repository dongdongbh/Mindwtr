import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    clearAttachmentUploadGiveUps,
    findPendingAttachmentUploads,
    getAttachmentUploadNoteKey,
    getHeldUploadRetryAt,
    MAX_FILE_SYNC_BUFFERED_PLAINTEXT_BYTES,
    runSharedSyncCycle,
    sanitizeAppDataForRemote,
    SyncEncryptionTerminalError,
    SyncEncryptionTransitionIncompleteError,
    type AppData,
    type Attachment,
    type SyncRunAttachmentHelpers,
} from '@mindwtr/core';
import { clearSyncEncryptionMaterialCache } from './sync-encryption-service';
import {
    syncCloudAttachments,
    syncDropboxAttachments,
    syncFileAttachments,
    syncWebdavAttachments,
    type AttachmentBackendDeps,
} from './sync-attachment-backends';

const MANAGED = '/data/mindwtr/attachments';
const STAMP = '2026-07-01T00:00:00.000Z';
const BYTES = new Uint8Array([1, 2, 3]);
const KDF = { mKib: 19456, t: 2, p: 1 };
const SECRET = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));

const native = vi.hoisted(() => ({ status: {} as Record<string, unknown>, material: null as Record<string, unknown> | null, commands: [] as string[] }));
const disk = vi.hoisted(() => ({ files: new Map<string, Uint8Array>() }));
const sent = vi.hoisted(() => vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ rev: 'r1' })));

vi.mock('./tauri-invoke', () => {
    const invoke = async (command: string) => {
        native.commands.push(command);
        if (command === 'get_sync_encryption_status') return native.status;
        if (command === 'get_sync_encryption_key_material') return native.material;
        throw new Error(`unexpected command ${command}`);
    };
    return { invokeNative: invoke, invokeNativeOr: async (_fallback: unknown, command: string) => invoke(command) };
});
vi.mock('./app-log', () => ({ logInfo: vi.fn(async () => null), logWarn: vi.fn(async () => null) }));
vi.mock('./managed-paths', () => ({
    getManagedDataDir: async () => '/data/mindwtr',
    getManagedPath: async (...parts: string[]) => ['/data/mindwtr', ...parts].join('/'),
}));
vi.mock('@tauri-apps/api/path', () => ({ dataDir: async () => '/data', join: async (...parts: string[]) => parts.join('/'), dirname: async (path: string) => path.slice(0, path.lastIndexOf('/')) }));
const fileSystem = vi.hoisted(() => {
    const bytesAt = (path: string, options?: { baseDir?: unknown }): Uint8Array => {
        const bytes = disk.files.get(options?.baseDir ? `/data/${path}` : path);
        if (!bytes) throw new Error('No such file or directory');
        return bytes;
    };
    return {
        BaseDirectory: { Data: 'Data' },
        exists: async (path: string, options?: { baseDir?: unknown }) => disk.files.has(options?.baseDir ? `/data/${path}` : path),
        mkdir: async () => undefined,
        readFile: async (path: string, options?: { baseDir?: unknown }) => bytesAt(path, options).slice(),
        stat: async (path: string, options?: { baseDir?: unknown }) => ({ isFile: true, size: bytesAt(path, options).length, mtime: new Date('2026-07-01T00:00:00.000Z') }),
        open: async (path: string) => {
            const bytes = bytesAt(path);
            let position = 0;
            return {
                stat: async () => ({ isFile: true, size: bytes.length, mtime: new Date('2026-07-01T00:00:00.000Z') }),
                read: async (target: Uint8Array) => {
                    const part = bytes.slice(position, position + target.length);
                    target.set(part);
                    position += part.length;
                    return part.length || null;
                },
                close: async () => undefined,
            };
        },
        writeFile: vi.fn(async () => undefined),
        remove: async () => undefined,
        rename: vi.fn(async () => undefined),
    };
});
vi.mock('@tauri-apps/plugin-fs', () => fileSystem);
vi.mock('./sync-fs', () => ({
    ...fileSystem, abandonAttachmentGeneration: async () => undefined, reserveAttachmentGeneration: sent, publishAttachmentGeneration: sent,
}));
vi.mock('./dropbox-sync', () => ({
    downloadDropboxFile: vi.fn(), getDropboxFileMetadata: async () => ({ rev: null }), listDropboxFolderFiles: vi.fn(async () => []),
    uploadDropboxFileVersioned: sent,
    DropboxConflictError: class extends Error {}, DropboxFileNotFoundError: class extends Error {}, DropboxUnauthorizedError: class extends Error {},
}));

const uploads: { url: string; bytes: Uint8Array }[] = [];
const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'PUT') uploads.push({ url: String(input), bytes: new Uint8Array(await new Response(init.body).arrayBuffer()) });
    return new Response(init?.method === 'PROPFIND' ? '' : '{}', { status: init?.method === 'HEAD' ? 404 : 200 });
});
const deps = (): AttachmentBackendDeps => ({
    getTauriFetch: async () => fetcher as unknown as typeof fetch, isTauriRuntimeEnv: () => true,
    logSyncInfo: vi.fn(), logSyncWarning: vi.fn(), resolveWebdavPassword: async () => 'throwaway',
});
const library = (): AppData => {
    const attachment: Attachment = { id: 'x', kind: 'file', title: 'x.txt', uri: `${MANAGED}/x.txt`, localStatus: 'available', createdAt: STAMP, updatedAt: STAMP };
    return {
        tasks: [{ id: 't', title: 'T', status: 'next', tags: [], contexts: [], createdAt: STAMP, updatedAt: STAMP, attachments: [attachment] }],
        projects: [], sections: [], areas: [], people: [], settings: {},
    };
};
const selfHosted = (data = library(), helpers?: SyncRunAttachmentHelpers) => syncCloudAttachments(data, { url: 'https://sync.example/v1/data', token: 'throwaway' }, 'https://sync.example/v1', deps(), helpers);

const keptStates: [string, Record<string, unknown>, Record<string, unknown> | null][] = [
    ['the encryption of another sync method is kept', { state: 'enabled', kdfParams: KDF, hasKey: true }, { key: SECRET, salt: '09'.repeat(16), kdfParams: KDF }],
    ['encryption is on, but this device cannot read its secret', { state: 'enabled', kdfParams: KDF, hasKey: false }, null],
    ['another location is encrypted and this device was never unlocked', { state: 'remote-encrypted-no-key', kdfParams: KDF, hasKey: false }, null],
];

describe('desktop attachments on Self-Hosted sync while encryption of another sync method is kept', () => {
    beforeEach(() => {
        disk.files.clear();
        disk.files.set(`${MANAGED}/x.txt`, BYTES);
        uploads.length = 0;
        native.commands.length = 0;
        vi.clearAllMocks();
        clearSyncEncryptionMaterialCache();
        clearAttachmentUploadGiveUps();
    });
    afterAll(() => clearSyncEncryptionMaterialCache());

    it.each(keptStates)('keeps the file here, says why, and lets the rest of the sync go on: %s', async (_label, status, material) => {
        Object.assign(native, { status, material });
        const data = library();

        expect(await selfHosted(data)).toBe(false);

        expect(fetcher).not.toHaveBeenCalled();
        expect(findPendingAttachmentUploads(data)).toEqual([]);
        expect(getAttachmentUploadNoteKey(data.tasks[0]!.attachments![0]!)).toBe('attachments.heldByEncryption');
        expect(sanitizeAppDataForRemote(data).tasks[0]!.attachments ?? []).toEqual([]);
        expect(new Set(native.commands)).toEqual(new Set(['get_sync_encryption_status']));
    });

    it('uploads the file once the encryption is off', async () => {
        const data = library();
        Object.assign(native, { status: keptStates[0]![1], material: keptStates[0]![2] });
        await selfHosted(data);
        Object.assign(native, { status: { state: 'off', hasKey: false }, material: null });
        const result = await selfHosted(data);

        expect(uploads).toEqual([{ url: 'https://sync.example/v1/attachments/x.txt', bytes: BYTES }]);
        expect(result && result.tasks[0]!.attachments![0]!.cloudKey).toBe('attachments/x.txt');
        expect(getAttachmentUploadNoteKey(data.tasks[0]!.attachments![0]!)).toBeNull();
    });

    it('still refuses a move to Self-Hosted without the file', async () => {
        Object.assign(native, { status: keptStates[0]![1], material: keptStates[0]![2] });
        await expect(selfHosted(library(), { activationProbe: true } as SyncRunAttachmentHelpers)).rejects.toBeInstanceOf(SyncEncryptionTerminalError);
        expect(uploads).toEqual([]);
    });

    it('still refuses while an encryption change is not finished', async () => {
        Object.assign(native, { status: { ...keptStates[0]![1], incompleteTransition: 'enable' }, material: keptStates[0]![2] });

        await expect(selfHosted()).rejects.toBeInstanceOf(SyncEncryptionTransitionIncompleteError);
        expect(uploads).toEqual([]);
    });

    it.each([
        ['WebDAV', () => syncWebdavAttachments(library(), { url: 'https://dav.example/mindwtr', username: 'u' }, 'https://dav.example/mindwtr', deps())],
        ['Dropbox', () => syncDropboxAttachments(library(), async () => 'throwaway', deps())],
        ['File Sync', () => syncFileAttachments(library(), '/sync-root', deps())],
    ] as const)('never lets %s send a file without encryption', async (_method, run) => {
        const sentFiles = async (status: Record<string, unknown>): Promise<number> => {
            Object.assign(native, { status, material: null });
            clearSyncEncryptionMaterialCache();
            uploads.length = 0;
            sent.mockClear();
            await run().catch(() => undefined);
            return uploads.length + sent.mock.calls.length;
        };

        expect(await sentFiles({ state: 'off', hasKey: false })).toBeGreaterThan(0);
        for (const [, status] of keptStates) expect(await sentFiles(status)).toBe(0);
    });
});

describe('a file that is too large for File Sync on the desktop', () => {
    const FILE = `${MANAGED}/x.txt`;
    const plainTask = (id: string): AppData['tasks'][number] => ({ id, title: id, status: 'next', tags: [], contexts: [], createdAt: STAMP, updatedAt: STAMP });
    const createDesktop = (patch: Partial<Attachment> = {}) => {
        const local = library();
        Object.assign(local.tasks[0]!.attachments![0]!, patch);
        const state = {
            local: { ...local, tasks: [plainTask('typed-here'), ...local.tasks] },
            server: { ...library(), tasks: [plainTask('typed-there')] } as AppData,
            documents: 0,
        };
        const sync = (activationProbe = false) => runSharedSyncCycle({
            options: { manual: true, activationProbe },
            storage: {
                readPersistedLocal: async () => structuredClone(state.local),
                persistLocal: async (data) => { state.local = structuredClone(data); },
                persistSyncStatus: async () => undefined,
                readFastSyncState: async () => null, writeFastSyncState: async () => undefined,
                injectExternalCalendars: async (data) => data, persistExternalCalendars: async () => undefined,
            },
            notifier: {
                setStep: () => undefined, logInfo: () => undefined, logWarning: () => undefined, logWarningExtra: () => undefined,
                sanitizeLogMessage: (message) => message, logSyncError: async () => null, logMergeSummary: () => undefined,
            },
            store: {
                getLastDataChangeAt: () => 1,
                getInMemorySnapshot: () => structuredClone(state.local),
                captureInMemorySnapshot: () => ({ ...structuredClone(state.local), people: [] }),
                flushPendingSave: async () => undefined, setUiError: () => undefined, getSettings: () => state.local.settings,
            },
            hooks: {
                setupCycle: async () => ({
                    kind: 'ready' as const, backend: 'file' as const, cloudProvider: 'selfhosted' as const, fastSyncScope: null, locationScope: null,
                    io: {
                        readRemote: async () => structuredClone(state.server),
                        writeRemote: async (data) => { state.server = JSON.parse(JSON.stringify(data)) as AppData; state.documents += 1; },
                        readRemoteFingerprint: async () => null,
                        syncAttachments: (data, helpers) => syncFileAttachments(data, '/sync-root', deps(), helpers, 'lease'),
                    },
                }),
                requestFollowUp: () => undefined, requestFollowUpAfter: () => undefined,
                formatErrorMessage: (error) => (error instanceof Error ? error.message : String(error)),
                finalizeErrorStatus: async () => undefined, finalizeSuccess: async () => undefined,
            },
            policy: { preSyncAttachmentsBeforeFastCheck: true, enableReadCheckSkip: false, postMergeAttachmentErrorPolicy: 'warn', attachmentPhasesEnabled: true },
            now: () => new Date(),
        });
        const rows = (data: AppData) => data.tasks.find((task) => task.id === 't')?.attachments ?? [];
        return { state, sync, rows };
    };

    beforeEach(() => {
        disk.files.clear();
        disk.files.set(FILE, { length: MAX_FILE_SYNC_BUFFERED_PLAINTEXT_BYTES + 1 } as Uint8Array);
        Object.assign(native, { status: { state: 'off', hasKey: false }, material: null });
        sent.mockReset().mockResolvedValue({ rev: 'r1' });
        clearSyncEncryptionMaterialCache();
        clearAttachmentUploadGiveUps();
    });

    it('does not stop the other changes, is not tried again, and says that it is too large', async () => {
        const { state, sync, rows } = createDesktop();
        const before = structuredClone(rows(state.local));

        for (let round = 0; round < 3; round += 1) {
            expect(await sync()).toMatchObject({ success: true, fileAttachmentUploadBlocked: 'too-large' });
        }

        expect(state.documents).toBe(1);
        expect(state.server.tasks.map((task) => task.id).sort()).toEqual(['t', 'typed-here', 'typed-there']);
        expect(rows(state.server)).toEqual([]);
        expect(rows(state.local)).toEqual(before);
        expect(sent).not.toHaveBeenCalled();
        expect(getAttachmentUploadNoteKey(rows(state.local)[0]!)).toBe('attachments.fileTooLarge');
        expect(getHeldUploadRetryAt()).toBeUndefined();
    });

    it('is tried again when the file got smaller', async () => {
        const { state, sync, rows } = createDesktop();
        await sync();
        disk.files.set(FILE, BYTES);

        await sync();

        expect(sent).toHaveBeenCalled();
        expect(getAttachmentUploadNoteKey(rows(state.local)[0]!)).not.toBe('attachments.fileTooLarge');
    });

    it('still refuses a move to File Sync without the file', async () => {
        const { state, sync } = createDesktop();
        await sync();
        const written = state.documents;

        expect(await sync(true)).toMatchObject({ success: false, fileAttachmentUploadBlocked: 'too-large' });
        expect(state.documents).toBe(written);
    });

    it('keeps the server row of a synced file that grew over the limit', async () => {
        const synced = { cloudKey: 'attachments/x.txt', fileHash: 'a'.repeat(64), contentRev: 1, contentSize: 3, contentMtimeMs: 1 };
        const { state, sync, rows } = createDesktop(synced);
        state.server = structuredClone({ ...state.local, tasks: [plainTask('typed-there'), state.local.tasks[1]!] });

        expect(await sync()).toMatchObject({ success: true });

        expect(state.server.tasks.map((task) => task.id).sort()).toEqual(['t', 'typed-here', 'typed-there']);
        expect(rows(state.server)).toMatchObject([{ id: 'x', cloudKey: synced.cloudKey, fileHash: synced.fileHash }]);
        expect(rows(state.server)[0]!.deletedAt).toBeUndefined();
        expect(getAttachmentUploadNoteKey(rows(state.local)[0]!)).toBe('attachments.fileTooLarge');
    });
});
