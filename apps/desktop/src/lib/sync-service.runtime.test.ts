import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import {
    clearAttachmentPresenceStamp,
    markAttachmentPresenceReconciled,
} from './attachment-presence-scope';
import { applyImportSource, serializeBackupData, validateBackupJson, computeStableValueFingerprint, computeSyncPayloadFingerprint, consoleLogger, deriveSyncKeyMaterial, encryptSyncArtifact, getInMemoryAppDataSnapshot, inspectSyncArtifact, performSyncCycle, setLogger, useTaskStore, type AppData, type Attachment, type LogPayload, buildSyncLocationScope, syncEncryptionScopeLabel } from '@mindwtr/core';
import { clearSyncEncryptionMaterialCache } from './sync-encryption-service';
import { setNativeInvokeTransport } from './tauri-invoke';
import { rememberWebdavCapabilityProof } from './webdav-capability-proof';

type MockStoreState = {
    _allTasks: AppData['tasks'];
    _allProjects: AppData['projects'];
    _allSections: AppData['sections'];
    _allAreas: AppData['areas'];
    _allPeople: AppData['people'];
    lastDataChangeAt: number;
    settings: AppData['settings'];
    fetchData: ReturnType<typeof vi.fn>;
    updateSettings: ReturnType<typeof vi.fn>;
    setError: ReturnType<typeof vi.fn>;
};

const emptyStats = {
    tasks: { mergedTotal: 0, conflicts: 0, conflictIds: [], maxClockSkewMs: 0, timestampAdjustments: 0 },
    projects: { mergedTotal: 0, conflicts: 0, conflictIds: [], maxClockSkewMs: 0, timestampAdjustments: 0 },
    sections: { mergedTotal: 0, conflicts: 0, conflictIds: [], maxClockSkewMs: 0, timestampAdjustments: 0 },
    areas: { mergedTotal: 0, conflicts: 0, conflictIds: [], maxClockSkewMs: 0, timestampAdjustments: 0 },
};

const entityIds = (tasks: string[] = []) => ({
    tasks,
    projects: [],
    sections: [],
    areas: [],
    people: [],
});

const localData: AppData = {
    tasks: [
        {
            id: 'task-1',
            title: 'Task',
            status: 'inbox',
            tags: [],
            contexts: [],
            attachments: [
                {
                    id: 'att-1',
                    kind: 'file',
                    title: 'doc.txt',
                    uri: '/data/mindwtr/attachments/doc.txt',
                    createdAt: '2026-01-01T00:00:00.000Z',
                    updatedAt: '2026-01-01T00:00:00.000Z',
                },
            ],
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
        },
    ],
    projects: [],
    sections: [],
    areas: [],
    people: [],
    settings: {},
};
const LOCAL_ATTACHMENT_HASH = '039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81';

const buildResponse = (
    status: number,
    body: string,
    headers: Record<string, string> = {}
): Response => ({
    status,
    ok: status >= 200 && status < 300,
    headers: {
        get: (name: string) => headers[name.toLowerCase()] ?? null,
    } as Headers,
    text: async () => body,


    arrayBuffer: async () => {
        const bytes = new TextEncoder().encode(body);
        return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    },
    json: async () => {
        try {
            return JSON.parse(body);
        } catch {
            return {};
        }
    },
} as unknown as Response);

const REMOTE_FENCE_NAME = '.mindwtr-sync-fence-v1.json';
const REMOTE_FENCE_SERVER_DATE = 'Wed, 26 Aug 2026 12:00:00 GMT';


const withRemoteMutationFence = (
    delegate: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
) => {
    let bytes: Uint8Array | null = null;
    let version = 0;
    const currentVersion = () => `fence-v${version}`;
    const bodyBytes = (body: BodyInit | null | undefined): Uint8Array => {
        if (body instanceof Uint8Array) return new Uint8Array(body);
        if (body instanceof ArrayBuffer) return new Uint8Array(body);
        throw new Error('expected byte-array fence body');
    };

    return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        const headers = new Headers(init?.headers);
        const apiArg = headers.get('Dropbox-API-Arg');
        const dropboxArg = apiArg ? JSON.parse(apiArg) as {
            path?: string;
            mode?: { '.tag'?: string; update?: string };
        } : null;
        const deleteArg = url.endsWith('/delete_v2') && typeof init?.body === 'string'
            ? JSON.parse(init.body) as { path?: string; parent_rev?: string }
            : null;
        const isWebdavFence = url.includes(REMOTE_FENCE_NAME);
        const isDropboxFence = dropboxArg?.path === `/${REMOTE_FENCE_NAME}`
            || deleteArg?.path === `/${REMOTE_FENCE_NAME}`;

        if (!isDropboxFence && url.endsWith('/get_metadata') && typeof init?.body === 'string') {
            const metadataArg = JSON.parse(init.body) as { path?: string };
            if (metadataArg.path?.startsWith('/attachments/')) {
                return buildResponse(409, JSON.stringify({
                    error_summary: 'path/not_found/...',
                    error: { '.tag': 'path', path: { '.tag': 'not_found' } },
                }));
            }
        }

        if (!isWebdavFence && !isDropboxFence) return delegate(input, init);

        if (method === 'GET' || url.endsWith('/download')) {
            if (!bytes) {
                return isDropboxFence
                    ? buildResponse(409, '{"error_summary":"path/not_found/"}', { date: REMOTE_FENCE_SERVER_DATE })
                    : buildResponse(404, '', { date: REMOTE_FENCE_SERVER_DATE });
            }
            return buildResponse(200, new TextDecoder().decode(bytes), {
                date: REMOTE_FENCE_SERVER_DATE,
                ...(isDropboxFence
                    ? { 'dropbox-api-result': JSON.stringify({ rev: currentVersion() }) }
                    : { etag: `"${currentVersion()}"` }),
            });
        }

        if (method === 'PUT' || url.endsWith('/upload')) {
            const expected = isDropboxFence
                ? dropboxArg?.mode?.['.tag'] === 'update' ? dropboxArg.mode.update : null
                : headers.get('if-match')?.replace(/^"|"$/g, '') ?? null;
            const createOnly = isDropboxFence
                ? dropboxArg?.mode?.['.tag'] === 'add'
                : headers.get('if-none-match') === '*';
            if ((bytes && createOnly) || (bytes && expected !== currentVersion()) || (!bytes && expected)) {
                return buildResponse(isDropboxFence ? 409 : 412, '', { date: REMOTE_FENCE_SERVER_DATE });
            }
            bytes = bodyBytes(init?.body);
            version += 1;
            return buildResponse(isDropboxFence ? 200 : 201, JSON.stringify({ rev: currentVersion() }), {
                date: REMOTE_FENCE_SERVER_DATE,
            });
        }

        if (method === 'DELETE' || url.endsWith('/delete_v2')) {
            const expected = isDropboxFence
                ? deleteArg?.parent_rev
                : headers.get('if-match')?.replace(/^"|"$/g, '');
            if (!bytes || expected !== currentVersion()) {
                return buildResponse(isDropboxFence ? 409 : 412, '', { date: REMOTE_FENCE_SERVER_DATE });
            }
            bytes = null;
            return buildResponse(204, '', { date: REMOTE_FENCE_SERVER_DATE });
        }

        throw new Error(`unexpected fence ${method}`);
    });
};

const createRuntimeWebdavCapabilityFetch = (documentBody: string) => {
    let probeBytes: Uint8Array | null = null;
    let probeVersion = 0;
    return withRemoteMutationFence(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        const headers = new Headers(init?.headers);
        if (!url.includes('.mindwtr-etag-probe-')) {
            if (method === 'PUT') return buildResponse(200, '', { etag: '"pending-write"' });
            if (method !== 'GET') throw new Error(`unexpected document ${method}`);
            return buildResponse(200, documentBody, { etag: '"pending-read"' });
        }
        if (method === 'GET') {
            if (!probeBytes) return buildResponse(404, '');
            return buildResponse(
                200,
                new TextDecoder().decode(probeBytes),
                { etag: `"probe-v${probeVersion}"` },
            );
        }
        if (method === 'PUT') {
            const body = init?.body;
            if (!(body instanceof Uint8Array)) throw new Error('expected byte-array probe body');
            const currentEtag = probeBytes ? `"probe-v${probeVersion}"` : null;
            if (probeBytes && headers.get('if-none-match') === '*') return buildResponse(412, '');
            if (probeBytes && headers.has('if-match') && headers.get('if-match') !== currentEtag) {
                return buildResponse(412, '');
            }
            probeBytes = new Uint8Array(body);
            probeVersion += 1;
            return buildResponse(currentEtag ? 204 : 201, '');
        }
        if (method === 'DELETE') {
            if (!probeBytes || headers.get('if-match') !== `"probe-v${probeVersion}"`) {
                return buildResponse(412, '');
            }
            probeBytes = null;
            return buildResponse(204, '');
        }
        throw new Error(`unexpected ${method}`);
    });
};

const invokeMock = vi.hoisted(() => vi.fn());
const invokeWithFileSyncLeaseMock = vi.hoisted(() => vi.fn());
const markLocalWriteMock = vi.hoisted(() => vi.fn());
const markLocalSqliteWriteMock = vi.hoisted(() => vi.fn());
const flushPendingSaveMock = vi.hoisted(() => vi.fn());
const performSyncCycleMock = vi.hoisted(() => vi.fn());
const getInMemoryAppDataSnapshotMock = vi.hoisted(() => vi.fn());
const applySyncedDataToStoreMock = vi.hoisted(() => vi.fn());
const useTaskStoreGetStateMock = vi.hoisted(() => vi.fn());
const logInfoMock = vi.hoisted(() => vi.fn());
const logWarnMock = vi.hoisted(() => vi.fn());
const logSyncErrorMock = vi.hoisted(() => vi.fn());
const ensureCloudKitReadyMock = vi.hoisted(() => vi.fn());
const readRemoteCloudKitMock = vi.hoisted(() => vi.fn());
const writeRemoteCloudKitMock = vi.hoisted(() => vi.fn());
const commitCloudKitChangeTokenMock = vi.hoisted(() => vi.fn());
const externalCalendarGetMock = vi.hoisted(() => vi.fn());
const externalCalendarSetMock = vi.hoisted(() => vi.fn());
const fsMocks = vi.hoisted(() => ({
    BaseDirectory: { Data: 'data' },
    exists: vi.fn(),
    mkdir: vi.fn(),
    open: vi.fn(),
    readFile: vi.fn(),
    writeFile: vi.fn(),
    writeTextFile: vi.fn(),
    rename: vi.fn(),
    remove: vi.fn(),
    readDir: vi.fn(),
    watch: vi.fn(),


    stat: vi.fn().mockRejectedValue(new Error('not stubbed')),
}));


const syncFsMocks = vi.hoisted(() => ({
    abandonAttachmentGeneration: vi.fn(),
    exists: vi.fn(),
    mkdir: vi.fn(),
    publishAttachmentGeneration: vi.fn(),
    reserveAttachmentGeneration: vi.fn(),
    remove: vi.fn(),
    rename: vi.fn(),
    stat: vi.fn(),
}));
const pathMocks = vi.hoisted(() => ({
    dataDir: vi.fn(),
    dirname: vi.fn(),
    join: vi.fn(),
}));
const storeStateRef = vi.hoisted(() => ({
    current: {
        _allTasks: [],
        _allProjects: [],
        _allSections: [],
        _allAreas: [],
        _allPeople: [],
        lastDataChangeAt: 1,
        settings: {},
        fetchData: vi.fn(),
        updateSettings: vi.fn(),
        setError: vi.fn(),
    } as MockStoreState,
}));

vi.mock('@tauri-apps/plugin-fs', () => fsMocks);

vi.mock('./sync-fs', () => syncFsMocks);

vi.mock('@tauri-apps/api/path', () => pathMocks);

const syncServiceModulePromise = import('./sync-service');


const ESTABLISHED_FILE_LOCATION_SCOPE = JSON.stringify(['file', '/sync/data.json']);

describe('desktop sync-service runtime', () => {
    beforeEach(async () => {
        const syncServiceModule = await syncServiceModulePromise;
        await syncServiceModule.SyncService.resetForTests();


        (syncServiceModule.SyncService as any).didMigrate = true;
        vi.clearAllMocks();
        clearAttachmentPresenceStamp();
        markAttachmentPresenceReconciled(ESTABLISHED_FILE_LOCATION_SCOPE);

        storeStateRef.current = {
            _allTasks: structuredClone(localData.tasks),
            _allProjects: [],
            _allSections: [],
            _allAreas: [],
            _allPeople: [],
            lastDataChangeAt: 1,
            settings: {},
            fetchData: vi.fn().mockResolvedValue(undefined),
            updateSettings: vi.fn().mockResolvedValue(undefined),
            setError: vi.fn(),
        };

        useTaskStoreGetStateMock.mockImplementation(() => storeStateRef.current);
        flushPendingSaveMock.mockResolvedValue(undefined);
        getInMemoryAppDataSnapshotMock.mockImplementation(() => ({
            tasks: structuredClone(storeStateRef.current._allTasks),
            projects: structuredClone(storeStateRef.current._allProjects),
            sections: structuredClone(storeStateRef.current._allSections),
            areas: structuredClone(storeStateRef.current._allAreas),
            people: structuredClone(storeStateRef.current._allPeople),
            settings: structuredClone(storeStateRef.current.settings),
        }));
        applySyncedDataToStoreMock.mockImplementation((data: AppData) => {
            storeStateRef.current = {
                ...storeStateRef.current,
                _allTasks: structuredClone(data.tasks),
                _allProjects: structuredClone(data.projects),
                _allSections: structuredClone(data.sections),
                _allAreas: structuredClone(data.areas),
                _allPeople: structuredClone(data.people ?? []),
                settings: structuredClone(data.settings),
            };
        });
        externalCalendarGetMock.mockResolvedValue([]);
        externalCalendarSetMock.mockResolvedValue(undefined);
        logSyncErrorMock.mockResolvedValue(null);
        ensureCloudKitReadyMock.mockResolvedValue(undefined);
        readRemoteCloudKitMock.mockResolvedValue({
            tasks: [],
            projects: [],
            sections: [],
            areas: [],
            people: [],
            settings: {},
        });
        writeRemoteCloudKitMock.mockResolvedValue(undefined);

        fsMocks.exists.mockImplementation(async (path: string) => path === 'mindwtr/attachments/doc.txt');
        fsMocks.mkdir.mockResolvedValue(undefined);
        fsMocks.open.mockImplementation(async (_path: string, options?: { write?: boolean }) => {
            if (options?.write) {
                return {
                    write: vi.fn(async (bytes: Uint8Array) => bytes.byteLength),
                    close: vi.fn().mockResolvedValue(undefined),
                };
            }
            let finished = false;
            return {
                read: vi.fn(async (buffer: Uint8Array) => {
                    if (finished) return null;
                    buffer.set([1, 2, 3]);
                    finished = true;
                    return 3;
                }),
                close: vi.fn().mockResolvedValue(undefined),
            };
        });
        fsMocks.readFile.mockResolvedValue(new Uint8Array([1, 2, 3]));
        fsMocks.writeFile.mockResolvedValue(undefined);
        fsMocks.writeTextFile.mockResolvedValue(undefined);
        fsMocks.rename.mockResolvedValue(undefined);
        fsMocks.remove.mockResolvedValue(undefined);
        fsMocks.readDir.mockResolvedValue([]);
        syncFsMocks.exists.mockImplementation(async (path: string) => path === 'mindwtr/attachments/doc.txt');
        syncFsMocks.mkdir.mockResolvedValue(undefined);
        syncFsMocks.abandonAttachmentGeneration.mockResolvedValue(undefined);
        syncFsMocks.publishAttachmentGeneration.mockResolvedValue({ status: 'published' });
        syncFsMocks.reserveAttachmentGeneration.mockImplementation(async (
            _leaseToken: string,
            targetPath: string,
        ) => {
            const separatorIndex = Math.max(targetPath.lastIndexOf('/'), targetPath.lastIndexOf('\\'));
            const separator = targetPath.includes('\\') ? '\\' : '/';
            return {
                operationId: 'runtime-publication-1',
                scratchPath: `${targetPath.slice(0, separatorIndex)}${separator}.mindwtr-attachment-generation-runtime-publication-1.tmp`,
            };
        });
        syncFsMocks.rename.mockResolvedValue(undefined);
        syncFsMocks.remove.mockResolvedValue(undefined);
        syncFsMocks.stat.mockResolvedValue({
            mtimeMs: new Date('2026-01-01T00:00:00.000Z').getTime(),
            size: 3,
        });
        pathMocks.dataDir.mockResolvedValue('/data');
        pathMocks.dirname.mockImplementation(async (path: string) => path.replace(/[\\/][^\\/]+$/, ''));
        pathMocks.join.mockImplementation(async (...parts: string[]) => parts.join('/'));

        invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'get_sync_backend') return 'file';
            if (command === 'get_sync_path') return '/sync/data.json';
            if (command === 'create_data_snapshot') return undefined;
            if (command === 'get_data') return structuredClone(localData);
            if (command === 'save_data') return undefined;
            throw new Error(`Unexpected command: ${command} ${JSON.stringify(args)}`);
        });
        invokeWithFileSyncLeaseMock.mockImplementation(
            async (command: string, args?: Record<string, unknown>) => {
                if (command === 'acquire_file_sync_lease') return 'runtime-file-sync-lease';
                if (command === 'release_file_sync_lease') return undefined;
                return invokeMock(command, args);
            },
        );

        performSyncCycleMock.mockImplementation(async (io: {
            readLocal: () => Promise<AppData>;
            writeLocal: (data: AppData) => Promise<void>;
        }) => {
            const merged = await io.readLocal();
            storeStateRef.current = {
                ...storeStateRef.current,
                lastDataChangeAt: 2,
            };
            await io.writeLocal(merged);
            return { status: 'success', stats: emptyStats, data: merged };
        });

        syncServiceModule.__syncServiceTestUtils.resetDependenciesForTests();
        syncServiceModule.__syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: invokeWithFileSyncLeaseMock as unknown as <T>(
                command: string,
                args?: Record<string, unknown>,
            ) => Promise<T>,
            getStoreState: useTaskStoreGetStateMock as typeof useTaskStoreGetStateMock,
            flushPendingSave: flushPendingSaveMock as typeof flushPendingSaveMock,
            performSyncCycle: performSyncCycleMock as typeof performSyncCycleMock,
            getInMemoryAppDataSnapshot: getInMemoryAppDataSnapshotMock as typeof getInMemoryAppDataSnapshotMock,
            applySyncedDataToStore: applySyncedDataToStoreMock as typeof applySyncedDataToStoreMock,
            markLocalWrite: markLocalWriteMock as typeof markLocalWriteMock,
            markLocalSqliteWrite: markLocalSqliteWriteMock as typeof markLocalSqliteWriteMock,
            reportError: vi.fn(),
            logInfo: logInfoMock as typeof logInfoMock,
            logWarn: logWarnMock as typeof logWarnMock,
            logSyncError: logSyncErrorMock as typeof logSyncErrorMock,
            sanitizeLogMessage: (value: string) => value,
            getExternalCalendars: externalCalendarGetMock as typeof externalCalendarGetMock,
            setExternalCalendars: externalCalendarSetMock as typeof externalCalendarSetMock,
            ensureCloudKitReady: ensureCloudKitReadyMock as typeof ensureCloudKitReadyMock,
            readRemoteCloudKit: readRemoteCloudKitMock as typeof readRemoteCloudKitMock,
            writeRemoteCloudKit: writeRemoteCloudKitMock as typeof writeRemoteCloudKitMock,
            commitCloudKitChangeToken: commitCloudKitChangeTokenMock as typeof commitCloudKitChangeTokenMock,
        });
    }, 30_000);

    it('does not publish deferred attachment metadata when local changes abort before post-merge', async () => {
        const syncServiceModule = await syncServiceModulePromise;

        const result = await syncServiceModule.SyncService.performSync();

        expect(result).toEqual({ success: true, skipped: 'requeued' });
        expect(invokeWithFileSyncLeaseMock).toHaveBeenCalledWith('acquire_file_sync_lease', {
            path: '/sync/data.json',
        });
        expect(invokeWithFileSyncLeaseMock).toHaveBeenCalledWith('release_file_sync_lease', {
            token: 'runtime-file-sync-lease',
        });
        expect(markLocalWriteMock).toHaveBeenCalledTimes(1);
        expect(markLocalSqliteWriteMock).toHaveBeenCalledTimes(2);
        expect(invokeMock).toHaveBeenCalledWith('save_data', {
            baselineEntities: {
                settings: {},
                tasks: [expect.objectContaining({
                    id: 'task-1',
                    attachments: [expect.objectContaining({ id: 'att-1' })],
                })],
                observedEntityIds: entityIds(['task-1']),
                mergeSyncTaskEdits: true,
            },
            data: expect.objectContaining({
                tasks: [
                    expect.objectContaining({
                        id: 'task-1',
                        attachments: [
                            expect.objectContaining({
                                id: 'att-1',
                                cloudKey: undefined,
                                localStatus: 'available',
                                pendingContentUpload: undefined,
                            }),
                        ],
                    }),
                ],
            }),
        });
        expect(fsMocks.writeFile).not.toHaveBeenCalled();
        expect(syncFsMocks.rename).not.toHaveBeenCalled();
    });


    describe('fresh join on the file backend (#1138 / #1119 stamp)', () => {
        it('skips the attachment prepare phase until a cycle has completed against this location', async () => {
            const syncServiceModule = await syncServiceModulePromise;
            clearAttachmentPresenceStamp();

            await syncServiceModule.SyncService.performSync();

            expect(logInfoMock).toHaveBeenCalledWith(
                'Attachment pre-sync skipped',
                { scope: 'sync', extra: { backend: 'file', reason: 'encryption-recheck' } },
            );
        });

        it('runs the attachment prepare phase once the presence stamp names this location', async () => {
            const syncServiceModule = await syncServiceModulePromise;

            markAttachmentPresenceReconciled(ESTABLISHED_FILE_LOCATION_SCOPE);

            await syncServiceModule.SyncService.performSync();

            expect(logInfoMock).not.toHaveBeenCalledWith(
                'Attachment pre-sync skipped',
                expect.anything(),
            );
        });

        it('never lets a stamp from another sync folder establish this one', async () => {
            const syncServiceModule = await syncServiceModulePromise;
            clearAttachmentPresenceStamp();
            markAttachmentPresenceReconciled(JSON.stringify(['file', '/some/other/folder/data.json']));

            await syncServiceModule.SyncService.performSync();

            expect(logInfoMock).toHaveBeenCalledWith(
                'Attachment pre-sync skipped',
                { scope: 'sync', extra: { backend: 'file', reason: 'encryption-recheck' } },
            );
        });
    });

    it('treats pending remote write backoff as a skipped sync', async () => {
        const syncServiceModule = await syncServiceModulePromise;
        performSyncCycleMock.mockResolvedValue({
            status: 'skipped',
            skipped: 'pendingRemoteWriteBackoff',
            retryInMs: 5_000,
            message: 'Sync paused briefly after remote write failure. Retry in about 5s.',
            data: localData,
        });

        const result = await syncServiceModule.SyncService.performSync();

        expect(result).toEqual({ success: true, skipped: 'pendingRemoteWriteBackoff', remoteWriteDeferred: true });
        expect(storeStateRef.current.setError).not.toHaveBeenCalled();
    });

    it('clears a queued follow-up when the refreshed local snapshot already matches the sync result', async () => {
        const syncServiceModule = await syncServiceModulePromise;
        const syncedAttachment = {
            ...localData.tasks[0].attachments?.[0],
            cloudKey: 'attachments/att-1.txt',
            uri: '',
            localStatus: undefined,
        } as NonNullable<AppData['tasks'][number]['attachments']>[number];
        const baseData: AppData = {
            ...structuredClone(localData),
            tasks: [{
                ...localData.tasks[0],
                attachments: [syncedAttachment],
            }],
            settings: {},
        };
        const mergedData: AppData = {
            ...structuredClone(baseData),
            tasks: [{
                ...baseData.tasks[0],
                title: 'Merged from remote',
                updatedAt: '2026-01-01T00:01:00.000Z',
            }],
        };
        const localOnlyMergedData: AppData = {
            ...structuredClone(mergedData),
            tasks: [{
                ...mergedData.tasks[0],
                attachments: [{
                    ...mergedData.tasks[0].attachments?.[0],
                    uri: '/data/mindwtr/attachments/doc.txt',
                    localStatus: 'available',
                } as NonNullable<AppData['tasks'][number]['attachments']>[number]],
            }],
        };
        expect(computeSyncPayloadFingerprint(localOnlyMergedData)).toBe(computeSyncPayloadFingerprint(mergedData));
        let queuedResult: Promise<unknown> | null = null;

        storeStateRef.current = {
            ...storeStateRef.current,
            _allTasks: structuredClone(baseData.tasks),
            settings: {},
            lastDataChangeAt: 1,
        };
        getInMemoryAppDataSnapshotMock.mockImplementation(() => ({
            tasks: structuredClone(storeStateRef.current._allTasks),
            projects: [],
            sections: [],
            areas: [],
            people: [],
            settings: structuredClone(storeStateRef.current.settings),
        }));
        invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'get_sync_backend') return 'file';
            if (command === 'get_sync_path') return '/sync/data.json';
            if (command === 'create_data_snapshot') return undefined;
            if (command === 'get_data') return structuredClone(baseData);
            if (command === 'read_sync_file') return structuredClone(mergedData);
            if (command === 'save_data') return undefined;
            throw new Error(`Unexpected command: ${command} ${JSON.stringify(args)}`);
        });
        performSyncCycleMock.mockImplementation(async (io: {
            readLocal: () => Promise<AppData>;
            writeLocal: (data: AppData) => Promise<void>;
        }) => {
            await io.readLocal();
            await io.writeLocal(mergedData);
            storeStateRef.current = {
                ...storeStateRef.current,
                _allTasks: structuredClone(localOnlyMergedData.tasks),
                settings: structuredClone(localOnlyMergedData.settings),
                lastDataChangeAt: 2,
            };
            queuedResult = syncServiceModule.SyncService.performSync();
            return { status: 'success', stats: emptyStats, data: mergedData };
        });

        const result = await syncServiceModule.SyncService.performSync();
        await queuedResult;
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(result).toEqual({ success: true, stats: emptyStats });
        expect(performSyncCycleMock).toHaveBeenCalledTimes(1);
        expect(syncServiceModule.SyncService.getSyncStatus()).toMatchObject({
            inFlight: false,
            queued: false,
            lastResult: 'success',
        });
    });

    it('never publishes an idle status while a queued follow-up sync takes over', async () => {
        const syncServiceModule = await syncServiceModulePromise;
        const syncedAttachment = {
            ...localData.tasks[0].attachments?.[0],
            cloudKey: 'attachments/att-1.txt',
            uri: '',
            localStatus: undefined,
        } as NonNullable<AppData['tasks'][number]['attachments']>[number];
        const baseData: AppData = {
            ...structuredClone(localData),
            tasks: [{
                ...localData.tasks[0],
                attachments: [syncedAttachment],
            }],
            settings: {},
        };
        const mergedData: AppData = {
            ...structuredClone(baseData),
            tasks: [{
                ...baseData.tasks[0],
                title: 'Merged from remote',
                updatedAt: '2026-01-01T00:01:00.000Z',
            }],
        };


        const editedDuringSync: AppData = {
            ...structuredClone(mergedData),
            tasks: [{
                ...mergedData.tasks[0],
                title: 'Edited during sync',
                updatedAt: '2026-01-01T00:02:00.000Z',
            }],
        };
        expect(computeSyncPayloadFingerprint(editedDuringSync)).not.toBe(computeSyncPayloadFingerprint(mergedData));


        const renderedStatuses: Array<{ inFlight: boolean; queued: boolean }> = [];
        let pendingStatus: { inFlight: boolean; queued: boolean } | null = null;
        const unsubscribe = syncServiceModule.SyncService.subscribeSyncStatus((status) => {
            const alreadyScheduled = pendingStatus !== null;
            pendingStatus = { inFlight: status.inFlight, queued: status.queued };
            if (alreadyScheduled) return;
            queueMicrotask(() => {
                if (pendingStatus) renderedStatuses.push(pendingStatus);
                pendingStatus = null;
            });
        });

        storeStateRef.current = {
            ...storeStateRef.current,
            _allTasks: structuredClone(baseData.tasks),
            settings: {},
            lastDataChangeAt: 1,
        };
        getInMemoryAppDataSnapshotMock.mockImplementation(() => ({
            tasks: structuredClone(storeStateRef.current._allTasks),
            projects: [],
            sections: [],
            areas: [],
            people: [],
            settings: structuredClone(storeStateRef.current.settings),
        }));
        invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'get_sync_backend') return 'file';
            if (command === 'get_sync_path') return '/sync/data.json';
            if (command === 'create_data_snapshot') return undefined;
            if (command === 'get_data') return structuredClone(baseData);
            if (command === 'read_sync_file') return structuredClone(mergedData);
            if (command === 'save_data') return undefined;
            if (command === 'write_sync_file') return undefined;
            throw new Error(`Unexpected command: ${command} ${JSON.stringify(args)}`);
        });
        let queuedResult: Promise<unknown> | null = null;
        performSyncCycleMock.mockImplementation(async (io: {
            readLocal: () => Promise<AppData>;
            writeLocal: (data: AppData) => Promise<void>;
        }) => {
            const cycle = performSyncCycleMock.mock.calls.length;
            await io.readLocal();
            await io.writeLocal(mergedData);
            if (cycle === 1) {
                storeStateRef.current = {
                    ...storeStateRef.current,
                    _allTasks: structuredClone(editedDuringSync.tasks),
                    settings: structuredClone(editedDuringSync.settings),
                    lastDataChangeAt: 2,
                };
                queuedResult = syncServiceModule.SyncService.performSync();
            }
            return { status: 'success', stats: emptyStats, data: mergedData };
        });

        try {
            await syncServiceModule.SyncService.performSync();
            await queuedResult;
            expect(await syncServiceModule.SyncService.waitForSyncIdle(5000)).toBe(true);
        } finally {
            unsubscribe();
        }

        expect(performSyncCycleMock).toHaveBeenCalledTimes(2);
        const busy = renderedStatuses.map((status) => status.inFlight || status.queued);
        const firstBusy = busy.indexOf(true);
        const lastBusy = busy.lastIndexOf(true);
        expect(firstBusy).toBeGreaterThanOrEqual(0);
        expect(renderedStatuses.slice(firstBusy, lastBusy + 1))
            .not.toContainEqual({ inFlight: false, queued: false });
    });

    it('publishes an idle status when a sync cycle throws before its own idle publish', async () => {
        const syncServiceModule = await syncServiceModulePromise;
        invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'get_sync_backend') return 'file';
            if (command === 'get_sync_path') return '/sync/data.json';
            if (command === 'create_data_snapshot') return undefined;
            if (command === 'get_data') return structuredClone(localData);
            if (command === 'read_sync_file') return structuredClone(localData);
            if (command === 'save_data') return undefined;
            if (command === 'write_sync_file') return undefined;
            throw new Error(`Unexpected command: ${command} ${JSON.stringify(args)}`);
        });


        logWarnMock.mockImplementation(() => {
            throw new Error('log sink offline');
        });

        try {
            await expect(syncServiceModule.SyncService.performSync({ activationProbe: true }))
                .rejects.toThrow('log sink offline');
        } finally {
            logWarnMock.mockReset();
        }

        expect(syncServiceModule.SyncService.getSyncStatus()).toMatchObject({
            inFlight: false,
            step: null,
        });
    });

    it('keeps the pending remote marker when local edits abort after remote write succeeds', async () => {
        const syncServiceModule = await syncServiceModulePromise;
        const pendingAt = '2026-01-01T00:00:00.000Z';
        invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'get_sync_backend') return 'file';
            if (command === 'get_sync_path') return '/sync/data.json';
            if (command === 'create_data_snapshot') return undefined;
            if (command === 'get_data') return structuredClone(localData);
            if (command === 'save_data') return undefined;
            if (command === 'write_sync_file') return undefined;
            throw new Error(`Unexpected command: ${command} ${JSON.stringify(args)}`);
        });
        const syncData: AppData = {
            ...structuredClone(localData),
            tasks: [{
                ...localData.tasks[0],
                attachments: [],
            }],
        };
        const editedAfterRemote: AppData = {
            ...structuredClone(syncData),
            tasks: [{
                ...syncData.tasks[0],
                title: 'Edited after remote write',
            }],
            settings: {
                pendingRemoteWriteAt: pendingAt,
            },
        };
        performSyncCycleMock.mockImplementation(async (io: {
            writeLocal: (data: AppData) => Promise<void>;
            writeRemote: (data: AppData) => Promise<void>;
        }) => {
            const pendingData: AppData = {
                ...structuredClone(syncData),
                settings: {
                    pendingRemoteWriteAt: pendingAt,
                },
            };
            await io.writeLocal(pendingData);
            await io.writeRemote({
                ...pendingData,
                settings: {},
            });
            storeStateRef.current = {
                ...storeStateRef.current,
                lastDataChangeAt: 2,
            };
            getInMemoryAppDataSnapshotMock.mockReturnValue(editedAfterRemote);
            await io.writeLocal({
                ...pendingData,
                settings: {},
            });
            throw new Error('Expected final local write to abort');
        });

        const result = await syncServiceModule.SyncService.performSync();
        const saveDataCalls = invokeMock.mock.calls.filter(([command]) => command === 'save_data');
        const savedData = saveDataCalls[saveDataCalls.length - 1]?.[1]?.data as AppData | undefined;


        expect(result).toEqual({ success: true, skipped: 'requeued' });
        expect(saveDataCalls).toHaveLength(1);
        expect(savedData?.settings.pendingRemoteWriteAt).toBe(pendingAt);
    });

    it('uses native Tauri commands for self-hosted Cloud data sync on desktop', async () => {
        const syncServiceModule = await syncServiceModulePromise;
        const localCloudData: AppData = {
            tasks: [],
            projects: [],
            sections: [],
            areas: [],
            settings: {},
        };
        const remoteCloudData: AppData = {
            tasks: [{
                id: 'remote-task',
                title: 'Remote',
                status: 'next',
                tags: [],
                contexts: [],
                createdAt: '2026-06-08T00:00:00.000Z',
                updatedAt: '2026-06-08T00:00:00.000Z',
            }],
            projects: [],
            sections: [],
            areas: [],
            people: [],
            settings: {},
        };
        const mergedCloudData: AppData = {
            ...structuredClone(remoteCloudData),
            tasks: [{
                ...remoteCloudData.tasks[0],
                title: 'Merged remote',
                updatedAt: '2026-06-08T00:01:00.000Z',
            }],
            settings: { lastSyncStatus: 'success' },
        };
        const httpFetchMock = vi.fn(async () => {
            throw new Error('JS HTTP helper should not perform Cloud data sync');
        });

        storeStateRef.current = {
            ...storeStateRef.current,
            _allTasks: [],
            _allProjects: [],
            _allSections: [],
            _allAreas: [],
            settings: {},
        };
        getInMemoryAppDataSnapshotMock.mockImplementation(() => structuredClone(localCloudData));
        invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'get_sync_backend') return 'cloud';
            if (command === 'get_sync_cloud_provider') return 'selfhosted';
            if (command === 'get_cloud_config') return {
                url: 'https://sync.example.com',
                token: 'cloud-token',
                allowInsecureHttp: false,
            };
            if (command === 'create_data_snapshot') return undefined;
            if (command === 'get_data') return structuredClone(localCloudData);
            if (command === 'save_data') return undefined;
            if (command === 'cloud_get_json') return structuredClone(remoteCloudData);
            if (command === 'cloud_put_json') return true;
            throw new Error(`Unexpected command: ${command} ${JSON.stringify(args)}`);
        });
        syncServiceModule.__syncServiceTestUtils.setDependenciesForTests({
            getTauriFetch: async () => httpFetchMock as unknown as typeof fetch,
        });
        performSyncCycleMock.mockImplementation(async (io: {
            readLocal: () => Promise<AppData>;
            readRemote: () => Promise<AppData | null>;
            writeLocal: (data: AppData) => Promise<void>;
            writeRemote: (data: AppData) => Promise<void>;
        }) => {
            await io.readLocal();
            await expect(io.readRemote()).resolves.toEqual(remoteCloudData);
            await io.writeRemote(mergedCloudData);
            await io.writeLocal(mergedCloudData);
            return { status: 'success', stats: emptyStats, data: mergedCloudData };
        });

        const result = await syncServiceModule.SyncService.performSync();

        expect(result).toEqual({ success: true, stats: emptyStats });
        expect(invokeMock).toHaveBeenCalledWith('cloud_get_json', undefined);
        expect(invokeMock).toHaveBeenCalledWith('cloud_put_json', {
            data: expect.objectContaining({
                tasks: expect.arrayContaining([
                    expect.objectContaining({
                        id: 'remote-task',
                        title: 'Merged remote',
                    }),
                ]),
            }),
        });
        expect(invokeMock).toHaveBeenCalledWith('save_data', {
            baselineEntities: {
                settings: {},
                observedEntityIds: entityIds(),
                mergeSyncTaskEdits: true,
            },
            data: expect.objectContaining({
                tasks: expect.arrayContaining([
                    expect.objectContaining({
                        id: 'remote-task',
                        title: 'Merged remote',
                    }),
                ]),
                settings: expect.objectContaining(mergedCloudData.settings),
            }),
        });
        const syncSaves = invokeMock.mock.calls.filter(([command]) => command === 'save_data');
        expect(syncSaves.length).toBeGreaterThan(0);
        for (const [, args] of syncSaves) {
            expect(args.baselineEntities).toHaveProperty('mergeSyncTaskEdits', true);
            expect(args.baselineEntities).not.toHaveProperty('mergeOutdatedTaskEdits');
        }
        expect(httpFetchMock).not.toHaveBeenCalledWith(
            'https://sync.example.com/v1/data',
            expect.objectContaining({ method: 'GET' })
        );
        expect(httpFetchMock).not.toHaveBeenCalledWith(
            'https://sync.example.com/v1/data',
            expect.objectContaining({ method: 'PUT' })
        );
    });

    it('asks for the sync field merge only on the first save after a local read', async () => {
        const syncServiceModule = await syncServiceModulePromise;
        const task = {
            id: 'task-1',
            title: 'Local',
            status: 'next' as const,
            tags: [],
            contexts: [],
            rev: 1,
            createdAt: '2026-06-08T00:00:00.000Z',
            updatedAt: '2026-06-08T00:00:00.000Z',
        };
        const localData: AppData = { tasks: [task], projects: [], sections: [], areas: [], people: [], settings: {} };
        const firstSave: AppData = {
            ...structuredClone(localData),
            tasks: [{ ...task, title: 'Remote', rev: 2, updatedAt: '2026-06-08T00:01:00.000Z' }],
        };
        const secondSave: AppData = {
            ...structuredClone(firstSave),
            tasks: [{ ...firstSave.tasks[0], title: 'Remote again', rev: 3, updatedAt: '2026-06-08T00:02:00.000Z' }],
        };

        storeStateRef.current = { ...storeStateRef.current, _allTasks: [], _allProjects: [], _allSections: [], _allAreas: [], settings: {} };
        getInMemoryAppDataSnapshotMock.mockImplementation(() => structuredClone(localData));
        invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'get_sync_backend') return 'cloud';
            if (command === 'get_sync_cloud_provider') return 'selfhosted';
            if (command === 'get_cloud_config') return { url: 'https://sync.example.com', token: 'cloud-token', allowInsecureHttp: false };
            if (command === 'create_data_snapshot') return undefined;
            if (command === 'get_data') return structuredClone(localData);
            if (command === 'save_data') return undefined;
            if (command === 'cloud_get_json') return structuredClone(localData);
            if (command === 'cloud_put_json') return true;
            throw new Error(`Unexpected command: ${command} ${JSON.stringify(args)}`);
        });
        performSyncCycleMock.mockImplementation(async (io: {
            readLocal: () => Promise<AppData>;
            writeLocal: (data: AppData) => Promise<void>;
        }) => {
            await io.readLocal();
            await io.writeLocal(firstSave);
            await io.writeLocal(secondSave);
            return { status: 'success', stats: emptyStats, data: secondSave };
        });

        await syncServiceModule.SyncService.performSync();

        const syncSaves = invokeMock.mock.calls
            .filter(([command]) => command === 'save_data')
            .map(([, args]) => args.baselineEntities);
        expect(syncSaves).toHaveLength(2);
        expect(syncSaves[0]).toHaveProperty('mergeSyncTaskEdits', true);
        expect(syncSaves[1]).toHaveProperty('tasks');
        expect(syncSaves[1]).not.toHaveProperty('mergeSyncTaskEdits');
    });

    it('uses a session-only WebDAV config for its proving round trip', async () => {
        const syncServiceModule = await syncServiceModulePromise;
        storeStateRef.current = {
            ...storeStateRef.current,
            _allTasks: [],
        };
        const pendingRemote: AppData = {
            tasks: [],
            projects: [],
            sections: [],
            areas: [],
            people: [],
            settings: {},
        };
        const httpFetchMock = createRuntimeWebdavCapabilityFetch(JSON.stringify(pendingRemote));
        invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'create_data_snapshot') return undefined;
            if (command === 'get_data') return structuredClone(pendingRemote);
            if (command === 'save_data') return undefined;
            if (command === 'get_webdav_password') return 'persisted-password';
            throw new Error(`Unexpected command: ${command} ${JSON.stringify(args)}`);
        });
        syncServiceModule.__syncServiceTestUtils.setDependenciesForTests({
            getTauriFetch: async () => httpFetchMock as unknown as typeof fetch,
        });
        performSyncCycleMock.mockImplementation(async (io: {
            readLocal: () => Promise<AppData>;
            readRemote: () => Promise<AppData | null>;
            writeLocal: (data: AppData) => Promise<AppData | void>;
            writeRemote: (data: AppData) => Promise<void>;
        }) => {
            const local = await io.readLocal();
            await expect(io.readRemote()).resolves.toEqual(pendingRemote);
            const candidate = await io.writeLocal(local) ?? local;
            await io.writeRemote(candidate);
            return { status: 'success', stats: emptyStats, data: candidate };
        });

        const result = await syncServiceModule.SyncService.performSync({
            activationProbe: true,
            manual: true,
            configOverride: {
                backend: 'webdav',
                webdav: {
                    url: 'https://pending.example.com/mindwtr',
                    username: 'pending-user',
                    password: 'pending-password',
                    allowInsecureHttp: false,
                },
            },
        });

        expect(result).toEqual({ success: true, stats: emptyStats, remoteHadNoData: true });
        expect(httpFetchMock.mock.calls.some(([input, init]) => (
            String(input).includes(REMOTE_FENCE_NAME) && init?.method === 'PUT'
        ))).toBe(true);
        expect(httpFetchMock.mock.calls.some(([input, init]) => (
            String(input).includes(REMOTE_FENCE_NAME) && init?.method === 'DELETE'
        ))).toBe(true);
        expect(invokeMock).not.toHaveBeenCalledWith('get_sync_backend', undefined);
        expect(invokeMock).not.toHaveBeenCalledWith('get_webdav_config', undefined);
        expect(invokeMock).not.toHaveBeenCalledWith('webdav_get_json', undefined);
        expect(invokeMock).not.toHaveBeenCalledWith('webdav_put_json', expect.anything());
        expect(httpFetchMock).toHaveBeenCalledWith(
            'https://pending.example.com/mindwtr/data.json',
            expect.objectContaining({
                headers: expect.objectContaining({
                    Authorization: `Basic ${btoa('pending-user:pending-password')}`,
                }),
            }),
        );
        expect(invokeMock.mock.calls.some(([command]) => command === 'save_data')).toBe(false);
        expect(applySyncedDataToStoreMock).not.toHaveBeenCalled();
        expect(externalCalendarGetMock).not.toHaveBeenCalled();
        expect(externalCalendarSetMock).not.toHaveBeenCalled();
    });

    it('does not persist candidate remote data when a desktop activation probe write fails', async () => {
        const syncServiceModule = await syncServiceModulePromise;
        storeStateRef.current = {
            ...storeStateRef.current,
            _allTasks: [],
        };
        const pendingRemote: AppData = {
            tasks: [{
                id: 'remote-only',
                title: 'Remote only',
                status: 'inbox',
                tags: [],
                contexts: [],
                createdAt: '2026-01-01T00:00:00.000Z',
                updatedAt: '2026-01-01T00:00:00.000Z',
            }],
            projects: [],
            sections: [],
            areas: [],
            people: [],
            settings: {},
        };
        const httpFetchMock = withRemoteMutationFence(async (_input: RequestInfo | URL, init?: RequestInit) => {
            if (init?.method === 'PUT') throw new Error('candidate remote write failed');
            return buildResponse(200, JSON.stringify(pendingRemote), { etag: '"pending-read"' });
        });
        invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'create_data_snapshot') return undefined;
            if (command === 'get_data') return {
                tasks: [],
                projects: [],
                sections: [],
                areas: [],
                people: [],
                settings: {},
            } satisfies AppData;
            if (command === 'get_webdav_password') return 'persisted-password';
            throw new Error(`Unexpected command: ${command} ${JSON.stringify(args)}`);
        });
        syncServiceModule.__syncServiceTestUtils.setDependenciesForTests({
            getTauriFetch: async () => httpFetchMock as unknown as typeof fetch,
        });
        performSyncCycleMock.mockImplementation(async (io: {
            readLocal: () => Promise<AppData>;
            readRemote: () => Promise<AppData | null>;
            writeLocal: (data: AppData) => Promise<AppData | void>;
            writeRemote: (data: AppData) => Promise<void>;
        }) => {
            const local = await io.readLocal();
            const remote = await io.readRemote();
            const candidate = {
                ...local,
                tasks: [...local.tasks, ...(remote?.tasks ?? [])],
            };
            await io.writeLocal(candidate);
            await io.writeRemote(candidate);
            return { status: 'success', stats: emptyStats, data: candidate };
        });

        const result = await syncServiceModule.SyncService.performSync({
            activationProbe: true,
            manual: true,
            configOverride: {
                backend: 'webdav',
                webdav: {
                    url: 'https://pending.example.com/mindwtr',
                    username: 'pending-user',
                    password: 'pending-password',
                    allowInsecureHttp: false,
                },
            },
        });

        expect(result).toMatchObject({ success: false, error: expect.stringContaining('candidate remote write failed') });
        expect(invokeMock.mock.calls.some(([command]) => command === 'save_data')).toBe(false);
        expect(applySyncedDataToStoreMock).not.toHaveBeenCalled();
        expect(storeStateRef.current._allTasks.some((task) => task.id === 'remote-only')).toBe(false);
    });

    it('only emits sync payload trace logs when diagnostics logging is enabled', async () => {
        const syncServiceModule = await syncServiceModulePromise;
        const syncedData: AppData = {
            tasks: [{
                id: 'task-1',
                title: 'Task',
                status: 'inbox',
                tags: [],
                contexts: [],
                attachments: [{
                    id: 'att-1',
                    kind: 'file',
                    title: 'doc.txt',
                    uri: '/data/mindwtr/attachments/doc.txt',
                    cloudKey: 'attachments/att-1.txt',
                    localStatus: 'available',
                    createdAt: '2026-01-01T00:00:00.000Z',
                    updatedAt: '2026-01-01T00:00:00.000Z',
                }],
                createdAt: '2026-01-01T00:00:00.000Z',
                updatedAt: '2026-01-01T00:00:00.000Z',
            }],
            projects: [],
            sections: [],
            areas: [],
            people: [],
            settings: {},
        };
        const hasPayloadTraceLog = () => logInfoMock.mock.calls.some(([message]) =>
            typeof message === 'string' && message.startsWith('Sync trace')
        );
        const configureFileSync = () => {
            invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
                if (command === 'get_sync_backend') return 'file';
                if (command === 'get_sync_path') return '/sync/data.json';
                if (command === 'create_data_snapshot') return undefined;
                if (command === 'get_data') return structuredClone(syncedData);
                if (command === 'read_sync_file') return structuredClone(syncedData);
                if (command === 'save_data') return undefined;
                if (command === 'write_sync_file') return undefined;
                throw new Error(`Unexpected command: ${command} ${JSON.stringify(args)}`);
            });
            performSyncCycleMock.mockImplementation(async (io: {
                readLocal: () => Promise<AppData>;
                readRemote: () => Promise<AppData | null>;
                writeLocal: (data: AppData) => Promise<void>;
                writeRemote: (data: AppData) => Promise<void>;
            }) => {
                const local = await io.readLocal();
                await io.readRemote();
                await io.writeLocal(local);
                await io.writeRemote(local);
                return { status: 'success', stats: emptyStats, data: local };
            });
        };

        configureFileSync();
        await syncServiceModule.SyncService.performSync();

        expect(hasPayloadTraceLog()).toBe(false);

        await syncServiceModule.SyncService.resetForTests();
        vi.clearAllMocks();
        configureFileSync();
        storeStateRef.current = {
            ...storeStateRef.current,
            settings: {
                diagnostics: { loggingEnabled: true },
            },
        };

        await syncServiceModule.SyncService.performSync();

        expect(hasPayloadTraceLog()).toBe(true);
    });

    it('preserves local edits that land before a deferred file attachment upload', async () => {
        const syncServiceModule = await syncServiceModulePromise;

        fsMocks.stat.mockResolvedValue({ mtime: new Date('2026-01-01T00:00:00.000Z'), size: 3 });
        performSyncCycleMock.mockResolvedValue({
            status: 'success',
            stats: emptyStats,
            data: structuredClone(localData),
        });
        fsMocks.readFile.mockImplementation(async (path: string) => {
            if (path === 'mindwtr/attachments/doc.txt') {
                storeStateRef.current = {
                    ...storeStateRef.current,
                    _allTasks: storeStateRef.current._allTasks.map((task) =>
                        task.id === 'task-1'
                            ? { ...task, title: 'Edited during attachment sync', updatedAt: '2026-01-02T00:00:00.000Z' }
                            : task
                    ),
                    lastDataChangeAt: 2,
                };
            }
            return new Uint8Array([1, 2, 3]);
        });

        const result = await syncServiceModule.SyncService.performSync();

        expect(result).toEqual({ success: true, skipped: 'requeued' });
        expect(performSyncCycleMock).toHaveBeenCalledOnce();
        expect(fsMocks.readFile).toHaveBeenCalledWith('mindwtr/attachments/doc.txt', { baseDir: 'data' });
        expect(fsMocks.open).toHaveBeenCalledWith(
            expect.stringMatching(/^\/sync\/attachments\/\.mindwtr-attachment-generation-.*\.tmp$/),
            { write: true, createNew: true },
        );
        expect(syncFsMocks.reserveAttachmentGeneration).toHaveBeenCalledWith(
            'runtime-file-sync-lease',
            `/sync/attachments/att-1.${LOCAL_ATTACHMENT_HASH}.txt`,
            3,
            LOCAL_ATTACHMENT_HASH,
        );
        expect(syncFsMocks.publishAttachmentGeneration).toHaveBeenCalledWith(
            'runtime-file-sync-lease',
            'runtime-publication-1',
        );
        expect(invokeMock).toHaveBeenCalledWith('save_data', {
            baselineEntities: {
                settings: {},
                tasks: [expect.objectContaining({
                    id: 'task-1',
                    title: 'Task',
                    attachments: [expect.objectContaining({ id: 'att-1' })],
                })],
                observedEntityIds: entityIds(['task-1']),
                mergeSyncTaskEdits: true,
            },
            data: expect.objectContaining({
                tasks: [expect.objectContaining({
                    id: 'task-1',
                    title: 'Edited during attachment sync',
                    attachments: [expect.objectContaining({
                        id: 'att-1',
                        cloudKey: undefined,
                        localStatus: 'available',
                    })],
                })],
            }),
        });
        expect(storeStateRef.current._allTasks[0]).toMatchObject({
            id: 'task-1',
            title: 'Edited during attachment sync',
            attachments: [expect.objectContaining({
                id: 'att-1',
                cloudKey: undefined,
            })],
        });
    });

    it('splits file backend cloud keys into native path segments for Windows sync folders', async () => {
        const syncServiceModule = await syncServiceModulePromise;

        fsMocks.stat.mockResolvedValue({ mtime: new Date('2026-01-01T00:00:00.000Z'), size: 3 });
        performSyncCycleMock.mockResolvedValue({
            status: 'success',
            stats: emptyStats,
            data: structuredClone(localData),
        });

        invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'get_sync_backend') return 'file';
            if (command === 'get_sync_path') return 'C:\\Users\\Pjuter\\Documents\\Mindwtr_sync\\data.json';
            if (command === 'create_data_snapshot') return undefined;
            if (command === 'get_data') return structuredClone(localData);
            if (command === 'save_data') return undefined;
            throw new Error(`Unexpected command: ${command} ${JSON.stringify(args)}`);
        });
        pathMocks.join.mockImplementation(async (...parts: string[]) => {
            if (parts.slice(1).some((part) => part.includes('/'))) {
                throw new Error(`Invalid Windows path segment: ${parts.join(' | ')}`);
            }
            const joined = parts.join('\\');
            return joined.startsWith('\\\\?\\') ? joined : `\\\\?\\${joined}`;
        });

        const result = await syncServiceModule.SyncService.performSync();

        expect(result).toMatchObject({ success: true });
        expect(result).not.toHaveProperty('skipped');
        expect(performSyncCycleMock).toHaveBeenCalledOnce();
        expect(fsMocks.open).toHaveBeenCalledWith(
            expect.stringMatching(
                /^\\\\\?\\C:\\Users\\Pjuter\\Documents\\Mindwtr_sync\\attachments\\\.mindwtr-attachment-generation-.*\.tmp$/,
            ),
            { write: true, createNew: true },
        );
        expect(syncFsMocks.reserveAttachmentGeneration).toHaveBeenCalledWith(
            'runtime-file-sync-lease',
            `\\\\?\\C:\\Users\\Pjuter\\Documents\\Mindwtr_sync\\attachments\\att-1.${LOCAL_ATTACHMENT_HASH}.txt`,
            3,
            LOCAL_ATTACHMENT_HASH,
        );
        expect(syncFsMocks.publishAttachmentGeneration).toHaveBeenCalledWith(
            'runtime-file-sync-lease',
            'runtime-publication-1',
        );
    });

    it('cleans up the offline listener even when sync error logging fails', async () => {
        const syncServiceModule = await syncServiceModulePromise;
        const addEventListenerSpy = vi.spyOn(window, 'addEventListener');
        const removeEventListenerSpy = vi.spyOn(window, 'removeEventListener');

        invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'get_sync_backend') return 'cloud';
            if (command === 'get_sync_cloud_provider') return 'selfhosted';
            if (command === 'get_cloud_config') return { url: '', token: '' };
            if (command === 'create_data_snapshot') return undefined;
            if (command === 'get_data') return structuredClone(localData);
            if (command === 'save_data') return undefined;
            throw new Error(`Unexpected command: ${command} ${JSON.stringify(args)}`);
        });
        performSyncCycleMock.mockRejectedValue(new Error('remote read failed'));
        logSyncErrorMock.mockRejectedValue(new Error('disk full'));

        try {
            const result = await syncServiceModule.SyncService.performSync();

            expect(result).toEqual({
                success: false,
                error: 'Error: remote read failed',
            });
            const addedOfflineListeners = addEventListenerSpy.mock.calls.filter(([eventName]) => eventName === 'offline');
            const removedOfflineListeners = removeEventListenerSpy.mock.calls.filter(([eventName]) => eventName === 'offline');
            expect(addedOfflineListeners.length).toBeGreaterThan(0);
            const addedOfflineHandler = addedOfflineListeners[addedOfflineListeners.length - 1]?.[1];
            expect(removedOfflineListeners.some(([, handler]) => handler === addedOfflineHandler)).toBe(true);
            expect(syncServiceModule.SyncService.getSyncStatus()).toMatchObject({
                inFlight: false,
                lastResult: 'error',
            });
            expect(logWarnMock).toHaveBeenCalledWith(
                'Failed to write sync error log',
                expect.objectContaining({
                    scope: 'sync',
                }),
            );
        } finally {
            addEventListenerSpy.mockRestore();
            removeEventListenerSpy.mockRestore();
        }
    });

    const runCloudKitCycle = async (options: Record<string, unknown>, writeFails = false, remote?: AppData | null) => {
        const syncServiceModule = await syncServiceModulePromise;
        invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'get_sync_backend') return 'off';
            if (command === 'create_data_snapshot') return undefined;
            if (command === 'get_data') return structuredClone(localData);
            if (command === 'save_data') return undefined;
            throw new Error(`Unexpected command: ${command} ${JSON.stringify(args)}`);
        });
        readRemoteCloudKitMock.mockResolvedValue(remote === undefined ? { ...structuredClone(localData), settings: { theme: 'dark' } } : remote);
        if (writeFails) writeRemoteCloudKitMock.mockRejectedValue(new Error('CloudKit upload failed'));
        performSyncCycleMock.mockImplementation(async (io: {
            readLocal: () => Promise<AppData>;
            readRemote: () => Promise<AppData | null>;
            writeLocal: (data: AppData) => Promise<AppData | void>;
            writeRemote: (data: AppData) => Promise<void>;
        }) => {
            const local = await io.readLocal();
            const remote = await io.readRemote();
            const merged: AppData = { ...local, settings: { ...remote?.settings, theme: 'light' } };
            const written = await io.writeLocal(merged) ?? merged;
            await io.writeRemote(written);
            return { status: 'success', stats: emptyStats, data: written };
        });
        return syncServiceModule.SyncService.performSync(options);
    };

    it('commits the CloudKit change token only after a sync cycle stored what it read and wrote', async () => {
        const result = await runCloudKitCycle({ backendOverride: 'cloudkit' });

        expect(result.success).toBe(true);
        expect(readRemoteCloudKitMock).toHaveBeenCalled();
        expect(commitCloudKitChangeTokenMock).toHaveBeenCalledTimes(1);
        expect(commitCloudKitChangeTokenMock.mock.invocationCallOrder[0])
            .toBeGreaterThan(writeRemoteCloudKitMock.mock.invocationCallOrder[0]);
    });

    it('commits the CloudKit change token once when an idle sync reads no remote changes', async () => {
        const result = await runCloudKitCycle({ backendOverride: 'cloudkit' }, false, null);

        expect(result.success).toBe(true);
        expect(readRemoteCloudKitMock).toHaveBeenCalled();
        expect(commitCloudKitChangeTokenMock).toHaveBeenCalledTimes(1);
    });

    it.each([[1, 'token'], [50, null]])('reads from the start of iCloud only when the library here became smaller than %s tasks', async (count, tokenAtRead) => {
        localStorage.setItem('@mindwtr_cloudkit_change_token', 'token');
        localStorage.setItem('@mindwtr_cloudkit_library_size_v1', JSON.stringify({
            sizes: [[count, 0], [0, 0], [0, 0], [0, 0], [0, 0]], newestUpdate: 0, stillSmallerAfterFullRead: false,
        }));
        const tokens: (string | null)[] = [];
        commitCloudKitChangeTokenMock.mockImplementationOnce(() => { tokens.push(localStorage.getItem('@mindwtr_cloudkit_change_token')); });

        expect((await runCloudKitCycle({ backendOverride: 'cloudkit' }, false, null)).success).toBe(true);

        expect(tokens).toEqual([tokenAtRead]);
        expect(JSON.parse(localStorage.getItem('@mindwtr_cloudkit_library_size_v1')!).sizes[0][0]).toBe(localData.tasks.length);
    });

    it('keeps the old CloudKit change token when the iCloud library size cannot be saved', async () => {
        localStorage.removeItem('@mindwtr_cloudkit_library_size_v1');
        const setItem = localStorage.setItem.bind(localStorage);
        const refuseSize = vi.spyOn(localStorage, 'setItem').mockImplementation((name, value) => {
            if (name === '@mindwtr_cloudkit_library_size_v1') throw new Error('The quota has been exceeded.');
            setItem(name, value);
        });

        const result = await runCloudKitCycle({ backendOverride: 'cloudkit' });
        refuseSize.mockRestore();

        expect(result.success).toBe(true);
        expect(readRemoteCloudKitMock).toHaveBeenCalled();
        expect(commitCloudKitChangeTokenMock).not.toHaveBeenCalled();
    });

    it('never commits the CloudKit change token for an activation probe', async () => {
        const result = await runCloudKitCycle({ activationProbe: true, manual: true, configOverride: { backend: 'cloudkit' } });

        expect(readRemoteCloudKitMock).toHaveBeenCalled();
        expect(result.success).toBe(true);
        expect(commitCloudKitChangeTokenMock).not.toHaveBeenCalled();
    });

    it('does not commit the CloudKit change token when the cycle fails after the read', async () => {
        const result = await runCloudKitCycle({ backendOverride: 'cloudkit' }, true);

        expect(result.success).toBe(false);
        expect(readRemoteCloudKitMock).toHaveBeenCalled();
        expect(commitCloudKitChangeTokenMock).not.toHaveBeenCalled();
    });

    it('supports a one-off CloudKit sync before the backend is persisted', async () => {
        const syncServiceModule = await syncServiceModulePromise;

        invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'get_sync_backend') return 'off';
            if (command === 'create_data_snapshot') return undefined;
            if (command === 'get_data') return structuredClone(localData);
            if (command === 'save_data') return undefined;
            throw new Error(`Unexpected command: ${command} ${JSON.stringify(args)}`);
        });
        performSyncCycleMock.mockImplementation(async (io: {
            readLocal: () => Promise<AppData>;
            readRemote: () => Promise<AppData | null>;
        }) => {
            const merged = await io.readLocal();
            expect(await io.readRemote()).toEqual({
                tasks: [],
                projects: [],
                sections: [],
                areas: [],
                people: [],
                settings: {},
            });
            return { status: 'success', stats: emptyStats, data: merged };
        });

        const result = await syncServiceModule.SyncService.performSync({ backendOverride: 'cloudkit' });

        expect(result).toEqual({ success: true, stats: emptyStats });
        expect(ensureCloudKitReadyMock).toHaveBeenCalledTimes(1);
        expect(readRemoteCloudKitMock).toHaveBeenCalledTimes(1);
        expect(invokeMock).not.toHaveBeenCalledWith('get_sync_backend', undefined);
    });

    it('skips file-sync writes when remote data only differs by device-local sync history', async () => {
        const syncServiceModule = await syncServiceModulePromise;
        const localSyncedData: AppData = {
            tasks: [],
            projects: [],
            sections: [],
            areas: [],
            people: [],
            settings: {
                syncPreferences: { appearance: true },
                syncPreferencesUpdatedAt: {
                    appearance: '2026-04-16T00:00:00.000Z',
                    preferences: '2026-04-16T00:00:00.000Z',
                },
                theme: 'dark',
                lastSyncHistory: [
                    {
                        at: '2026-04-16T00:00:00.000Z',
                        status: 'success',
                        conflicts: 0,
                        conflictIds: [],
                        maxClockSkewMs: 0,
                        timestampAdjustments: 0,
                    },
                ],
            },
        };
        const remoteSyncedData: AppData = {
            ...localSyncedData,
            settings: {
                syncPreferences: { appearance: true },
                syncPreferencesUpdatedAt: {
                    appearance: '2026-04-16T00:00:00.000Z',
                    preferences: '2026-04-16T00:00:00.000Z',
                },
                theme: 'dark',
            },
        };

        storeStateRef.current = {
            ...storeStateRef.current,
            _allTasks: [],
            _allProjects: [],
            _allSections: [],
            _allAreas: [],
            settings: structuredClone(localSyncedData.settings),
        };

        invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'get_sync_backend') return 'file';
            if (command === 'get_sync_path') return '/sync/data.json';
            if (command === 'create_data_snapshot') return undefined;
            if (command === 'get_data') return structuredClone(localSyncedData);
            if (command === 'read_sync_file_versioned') {
                return {
                    data: structuredClone(remoteSyncedData),
                    fingerprint: 'file:v1:sha256=remote-synced-data',
                    source: 'primary',
                    needsRepair: false,
                };
            }
            if (command === 'save_data') return undefined;
            if (command === 'write_sync_file') return undefined;
            throw new Error(`Unexpected command: ${command} ${JSON.stringify(args)}`);
        });
        performSyncCycleMock.mockImplementation(async (io: {
            readLocal: () => Promise<AppData>;
            readRemote: () => Promise<AppData | null>;
            writeLocal: (data: AppData) => Promise<void>;
            writeRemote: (data: AppData) => Promise<void>;
        }) => {
            const local = await io.readLocal();
            const remote = await io.readRemote();
            expect(remote).toEqual(remoteSyncedData);
            await io.writeRemote(local);
            await io.writeLocal(local);
            return { status: 'success', stats: emptyStats, data: local };
        });

        const result = await syncServiceModule.SyncService.performSync();

        expect(result).toEqual({ success: true, stats: emptyStats });
        expect(invokeMock.mock.calls.some(([command]) => command === 'write_sync_file')).toBe(false);
    });

    it('skips CloudKit writes when the sanitized remote payload is unchanged', async () => {
        const syncServiceModule = await syncServiceModulePromise;
        const syncedData: AppData = {
            tasks: [],
            projects: [],
            sections: [],
            areas: [],
            people: [],
            settings: {
                syncPreferences: { appearance: true },
                theme: 'dark',
            },
        };

        storeStateRef.current = {
            ...storeStateRef.current,
            _allTasks: [],
            _allProjects: [],
            _allSections: [],
            _allAreas: [],
            settings: structuredClone(syncedData.settings),
        };
        readRemoteCloudKitMock.mockResolvedValue(structuredClone(syncedData));

        invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'get_sync_backend') return 'off';
            if (command === 'create_data_snapshot') return undefined;
            if (command === 'get_data') return structuredClone(syncedData);
            if (command === 'save_data') return undefined;
            throw new Error(`Unexpected command: ${command} ${JSON.stringify(args)}`);
        });
        performSyncCycleMock.mockImplementation(async (io: {
            readLocal: () => Promise<AppData>;
            readRemote: () => Promise<AppData | null>;
            writeLocal: (data: AppData) => Promise<void>;
            writeRemote: (data: AppData) => Promise<void>;
        }) => {
            const local = await io.readLocal();
            const remote = await io.readRemote();
            expect(remote).toEqual(syncedData);
            await io.writeRemote(remote ?? syncedData);
            await io.writeLocal(local);
            return { status: 'success', stats: emptyStats, data: local };
        });

        const result = await syncServiceModule.SyncService.performSync({ backendOverride: 'cloudkit' });

        expect(result).toEqual({ success: true, stats: emptyStats });
        expect(writeRemoteCloudKitMock).not.toHaveBeenCalled();
    });

    it('skips the full WebDAV merge when local and remote fingerprints are unchanged', async () => {
        const syncServiceModule = await syncServiceModulePromise;
        const syncedData: AppData = {
            tasks: [],
            projects: [],
            sections: [],
            areas: [],
            people: [],
            settings: {},
        };
        const remoteFingerprint = 'webdav:v1:etag="fast"';
        const scope = computeStableValueFingerprint({
            backend: 'webdav',
            url: 'https://sync.example.com/data.json',
            username: 'user',
        });
        const headFetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            expect(String(input)).toBe('https://sync.example.com/data.json');
            expect(init?.method).toBe('HEAD');
            return buildResponse(200, '', { etag: '"fast"', 'content-length': '2' });
        });

        storeStateRef.current = {
            ...storeStateRef.current,
            _allTasks: syncedData.tasks,
            _allProjects: [],
            _allSections: [],
            _allAreas: [],
            settings: {},
        };
        getInMemoryAppDataSnapshotMock.mockReturnValue(syncedData);
        localStorage.setItem('mindwtr-fast-sync-state-v1', JSON.stringify({
            scope,
            localFingerprint: computeSyncPayloadFingerprint(syncedData),
            remoteFingerprint,
            checkedAt: '2026-05-07T00:00:00.000Z',
        }));
        invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'get_sync_backend') return 'webdav';
            if (command === 'create_data_snapshot') return undefined;
            if (command === 'get_webdav_config') {
                return {
                    url: 'https://sync.example.com/data.json',
                    username: 'user',
                    password: 'pass',
                    hasPassword: true,
                    allowInsecureHttp: false,
                };
            }
            if (command === 'get_data') return structuredClone(syncedData);
            if (command === 'save_data') return undefined;
            throw new Error(`Unexpected command: ${command} ${JSON.stringify(args)}`);
        });
        rememberWebdavCapabilityProof({
            url: 'https://sync.example.com/data.json',
            username: 'user',
            allowInsecureHttp: false,
        });
        syncServiceModule.__syncServiceTestUtils.setDependenciesForTests({
            getTauriFetch: async () => headFetchMock as unknown as typeof fetch,
        });

        const result = await syncServiceModule.SyncService.performSync();

        expect(result).toEqual({ success: true, skipped: 'unchanged' });
        expect(performSyncCycleMock).not.toHaveBeenCalled();
        expect(headFetchMock).toHaveBeenCalled();
        expect(headFetchMock.mock.calls.some(([input, init]) =>
            init?.method === 'HEAD' || (typeof Request !== 'undefined' && input instanceof Request && input.method === 'HEAD')
        )).toBe(true);


        expect(headFetchMock.mock.calls).toHaveLength(1);
        expect(invokeMock.mock.calls.some(([command]) => command === 'save_data')).toBe(false);
        expect(JSON.parse(localStorage.getItem('mindwtr-local-sync-status-v1') ?? '{}')).toMatchObject({
            lastSyncStatus: 'success',
        });
        expect(storeStateRef.current.updateSettings).not.toHaveBeenCalled();
        expect(fsMocks.readFile).not.toHaveBeenCalled();
    });

    it('keeps an edit made after the unchanged WebDAV check read local data pending for auto sync', async () => {
        const syncServiceModule = await syncServiceModulePromise;
        const syncedData: AppData = { tasks: [], projects: [], sections: [], areas: [], people: [], settings: {} };
        const remoteFingerprint = 'webdav:v1:etag="fast"';
        const scope = computeStableValueFingerprint({
            backend: 'webdav',
            url: 'https://sync.example.com/data.json',
            username: 'user',
        });
        const headFetchMock = vi.fn(async () => buildResponse(200, '', { etag: '"fast"', 'content-length': '2' }));
        storeStateRef.current = {
            ...storeStateRef.current,
            _allTasks: syncedData.tasks,
            _allProjects: [],
            _allSections: [],
            _allAreas: [],
            settings: {},
            lastDataChangeAt: 1_000,
        };
        getInMemoryAppDataSnapshotMock.mockReturnValue(syncedData);
        localStorage.setItem('mindwtr-fast-sync-state-v1', JSON.stringify({
            scope,
            localFingerprint: computeSyncPayloadFingerprint(syncedData),
            remoteFingerprint,
            checkedAt: '2026-05-07T00:00:00.000Z',
        }));
        invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'get_sync_backend') return 'webdav';
            if (command === 'create_data_snapshot') return undefined;
            if (command === 'get_webdav_config') {
                return {
                    url: 'https://sync.example.com/data.json',
                    username: 'user',
                    password: 'pass',
                    hasPassword: true,
                    allowInsecureHttp: false,
                };
            }
            if (command === 'get_data') return structuredClone(syncedData);
            if (command === 'save_data') return undefined;
            throw new Error(`Unexpected command: ${command} ${JSON.stringify(args)}`);
        });
        rememberWebdavCapabilityProof({
            url: 'https://sync.example.com/data.json',
            username: 'user',
            allowInsecureHttp: false,
        });
        syncServiceModule.__syncServiceTestUtils.setDependenciesForTests({
            getTauriFetch: async () => headFetchMock as unknown as typeof fetch,
        });
        const setItem = localStorage.setItem.bind(localStorage);
        const setItemSpy = vi.spyOn(localStorage, 'setItem').mockImplementation((name: string, value: string) => {
            if (name === 'mindwtr-fast-sync-state-v1') storeStateRef.current.lastDataChangeAt = 2_000;
            setItem(name, value);
        });

        try {
            await expect(syncServiceModule.SyncService.performSync()).resolves.toEqual({ success: true, skipped: 'unchanged' });
        } finally {
            setItemSpy.mockRestore();
        }

        expect(storeStateRef.current.lastDataChangeAt).toBe(2_000);
        expect(syncServiceModule.SyncService.hasPendingLocalChangesForAutoSync()).toBe(true);
    });

    it('reuses the fast-check local snapshot when falling back to a full WebDAV sync', async () => {
        const syncServiceModule = await syncServiceModulePromise;
        const syncedData: AppData = {
            tasks: [],
            projects: [],
            sections: [],
            areas: [],
            people: [],
            settings: {},
        };
        const remoteChangedData: AppData = {
            ...syncedData,
            settings: {
                syncPreferences: { appearance: true },
                theme: 'dark',
            },
        };
        const cachedRemoteFingerprint = 'webdav:v1:etag="old"';
        const freshRemoteFingerprint = 'webdav:v1:etag="new"';
        const scope = computeStableValueFingerprint({
            backend: 'webdav',
            url: 'https://sync.example.com/data.json',
            username: 'user',
        });
        const headFetchMock = withRemoteMutationFence(async (input: RequestInfo | URL, init?: RequestInit) => {
            expect(String(input)).toBe('https://sync.example.com/data.json');
            expect(init?.method).toBe('HEAD');
            return buildResponse(200, '', { etag: '"new"', 'content-length': '2' });
        });

        storeStateRef.current = {
            ...storeStateRef.current,
            _allTasks: [],
            _allProjects: [],
            _allSections: [],
            _allAreas: [],
            settings: {},
        };
        getInMemoryAppDataSnapshotMock.mockReturnValue(syncedData);
        localStorage.setItem('mindwtr-fast-sync-state-v1', JSON.stringify({
            scope,
            localFingerprint: computeSyncPayloadFingerprint(syncedData),
            remoteFingerprint: cachedRemoteFingerprint,
            checkedAt: '2026-05-07T00:00:00.000Z',
        }));
        invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'get_sync_backend') return 'webdav';
            if (command === 'create_data_snapshot') return undefined;
            if (command === 'get_webdav_config') {
                return {
                    url: 'https://sync.example.com/data.json',
                    username: 'user',
                    password: 'pass',
                    hasPassword: true,
                    allowInsecureHttp: false,
                };
            }
            if (command === 'get_data') return structuredClone(syncedData);
            if (command === 'webdav_get_json') {
                return {
                    data: structuredClone(remoteChangedData),
                    exists: true,
                    strongEtag: '"remote-v2"',
                };
            }
            if (command === 'save_data') return undefined;
            throw new Error(`Unexpected command: ${command} ${JSON.stringify(args)}`);
        });
        rememberWebdavCapabilityProof({
            url: 'https://sync.example.com/data.json',
            username: 'user',
            allowInsecureHttp: false,
        });
        syncServiceModule.__syncServiceTestUtils.setDependenciesForTests({
            getTauriFetch: async () => headFetchMock as unknown as typeof fetch,
        });
        performSyncCycleMock.mockImplementation(async (io: {
            readLocal: () => Promise<AppData>;
            readRemote: () => Promise<AppData | null>;
        }) => {
            const local = await io.readLocal();
            const remote = await io.readRemote();
            expect(local.tasks).toEqual([]);
            expect(remote?.settings.theme).toBe('dark');
            return { status: 'success', stats: emptyStats, data: remoteChangedData };
        });

        const result = await syncServiceModule.SyncService.performSync();

        const getDataCalls = invokeMock.mock.calls.filter(([command]) => command === 'get_data');
        expect(result).toEqual({ success: true, stats: emptyStats });
        expect(getDataCalls).toHaveLength(1);
        expect(performSyncCycleMock).toHaveBeenCalledTimes(1);
        expect(headFetchMock).toHaveBeenCalled();
        expect(freshRemoteFingerprint).not.toBe(cachedRemoteFingerprint);
    });

    it('proves a first Dropbox connection with attachments using only the staged credential handle', async () => {
        const syncServiceModule = await syncServiceModulePromise;
        fsMocks.stat.mockResolvedValue({ mtime: new Date('2026-01-01T00:00:00.000Z'), size: 3 });
        const fetchMock = withRemoteMutationFence(async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            if (url === 'https://content.dropboxapi.com/2/files/upload') {
                expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer first-connect-token');
                return buildResponse(200, '{"rev":"attachment-rev"}');
            }
            if (url === 'https://content.dropboxapi.com/2/files/download') {
                expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer first-connect-token');
                return buildResponse(200, JSON.stringify({
                    tasks: [],
                    projects: [],
                    sections: [],
                    areas: [],
                    people: [],
                    settings: {},
                }), { 'dropbox-api-result': '{"rev":"data-rev"}' });
            }
            throw new Error(`Unexpected Dropbox fetch input: ${url}`);
        });
        vi.spyOn(syncServiceModule.SyncService, 'getDropboxAppKey').mockResolvedValue('dropbox-app-key');
        syncServiceModule.__syncServiceTestUtils.setDependenciesForTests({
            getTauriFetch: async () => fetchMock as unknown as typeof fetch,
        });
        storeStateRef.current = {
            ...storeStateRef.current,
            _allTasks: structuredClone(localData.tasks),
            _allProjects: [],
            _allSections: [],
            _allAreas: [],
            _allPeople: [],
            settings: {},
        };
        invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'create_data_snapshot') return undefined;
            if (command === 'get_data') return structuredClone(localData);
            if (command === 'get_dropbox_access_token') {
                if (args?.credentialHandle !== 'first-connect-handle') {
                    throw new Error('Dropbox is not connected');
                }
                return 'first-connect-token';
            }
            throw new Error(`Unexpected command: ${command} ${JSON.stringify(args)}`);
        });
        performSyncCycleMock.mockImplementation(async (io: {
            prepareRemoteWrite: (data: AppData) => Promise<AppData>;
            readLocal: () => Promise<AppData>;
            readRemote: () => Promise<AppData | null>;
            writeRemote: (data: AppData) => Promise<void>;
        }) => {
            const candidateLocal = await io.readLocal();
            expect(candidateLocal.tasks[0]?.attachments?.[0]).toMatchObject({
                uri: '/data/mindwtr/attachments/doc.txt',
            });
            await io.readRemote();
            const provenCandidate = await io.prepareRemoteWrite(candidateLocal);
            expect(provenCandidate.tasks[0]?.attachments?.[0]).toMatchObject({
                cloudKey: 'attachments/att-1.txt',
                localStatus: 'available',
            });
            await io.writeRemote(provenCandidate);
            return { status: 'success', stats: emptyStats, data: provenCandidate };
        });

        try {
            const result = await syncServiceModule.SyncService.performSync({
                activationProbe: true,
                configOverride: {
                    backend: 'cloud',
                    cloudProvider: 'dropbox',
                    dropboxCredentialHandle: 'first-connect-handle',
                },
                manual: true,
            });

            expect(result).toEqual(expect.objectContaining({ success: true }));
            expect(fetchMock.mock.calls.some(([, init]) => (
                new Headers(init?.headers).get('Dropbox-API-Arg')?.includes(REMOTE_FENCE_NAME)
            ))).toBe(true);
            const tokenCalls = invokeMock.mock.calls.filter(([command]) => (
                command === 'get_dropbox_access_token'
            ));
            expect(tokenCalls.length).toBeGreaterThan(0);
            expect(tokenCalls.every(([, args]) => (
                args?.credentialHandle === 'first-connect-handle'
            ))).toBe(true);
        } finally {
            vi.restoreAllMocks();
        }
    });

    it('never falls back to the old Dropbox account while refreshing reconnect attachment credentials', async () => {
        const syncServiceModule = await syncServiceModulePromise;
        fsMocks.stat.mockResolvedValue({ mtime: new Date('2026-01-01T00:00:00.000Z'), size: 3 });
        let attachmentUploadAttempts = 0;
        const authorizationHeaders: string[] = [];
        const fetchMock = withRemoteMutationFence(async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            const authorization = new Headers(init?.headers).get('Authorization') ?? '';
            authorizationHeaders.push(authorization);
            if (url === 'https://content.dropboxapi.com/2/files/upload') {
                attachmentUploadAttempts += 1;
                return attachmentUploadAttempts === 1
                    ? buildResponse(401, 'expired candidate token')
                    : buildResponse(200, '{"rev":"attachment-rev"}');
            }
            if (url === 'https://content.dropboxapi.com/2/files/download') {
                return buildResponse(200, JSON.stringify({
                    tasks: [],
                    projects: [],
                    sections: [],
                    areas: [],
                    people: [],
                    settings: {},
                }), { 'dropbox-api-result': '{"rev":"data-rev"}' });
            }
            throw new Error(`Unexpected Dropbox fetch input: ${url}`);
        });
        vi.spyOn(syncServiceModule.SyncService, 'getDropboxAppKey').mockResolvedValue('dropbox-app-key');
        syncServiceModule.__syncServiceTestUtils.setDependenciesForTests({
            getTauriFetch: async () => fetchMock as unknown as typeof fetch,
        });
        storeStateRef.current = {
            ...storeStateRef.current,
            _allTasks: structuredClone(localData.tasks),
            _allProjects: [],
            _allSections: [],
            _allAreas: [],
            _allPeople: [],
            settings: {},
        };
        invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'create_data_snapshot') return undefined;
            if (command === 'get_data') return structuredClone(localData);
            if (command === 'get_dropbox_access_token') {
                if (!args?.credentialHandle) return 'durable-old-account-token';
                return args.forceRefresh
                    ? 'refreshed-new-account-token'
                    : 'new-account-token';
            }
            throw new Error(`Unexpected command: ${command} ${JSON.stringify(args)}`);
        });
        performSyncCycleMock.mockImplementation(async (io: {
            prepareRemoteWrite: (data: AppData) => Promise<AppData>;
            readLocal: () => Promise<AppData>;
            readRemote: () => Promise<AppData | null>;
            writeRemote: (data: AppData) => Promise<void>;
        }) => {
            const candidateLocal = await io.readLocal();
            await io.readRemote();
            const provenCandidate = await io.prepareRemoteWrite(candidateLocal);
            await io.writeRemote(provenCandidate);
            return { status: 'success', stats: emptyStats, data: provenCandidate };
        });

        try {
            const result = await syncServiceModule.SyncService.performSync({
                activationProbe: true,
                configOverride: {
                    backend: 'cloud',
                    cloudProvider: 'dropbox',
                    dropboxCredentialHandle: 'reconnect-handle',
                },
                manual: true,
            });

            expect(result).toEqual(expect.objectContaining({ success: true }));
            expect(invokeMock).toHaveBeenCalledWith('get_dropbox_access_token', {
                clientId: 'dropbox-app-key',
                credentialHandle: 'reconnect-handle',
                forceRefresh: false,
            });
            expect(invokeMock).toHaveBeenCalledWith('get_dropbox_access_token', {
                clientId: 'dropbox-app-key',
                credentialHandle: 'reconnect-handle',
                forceRefresh: true,
            });
            expect(authorizationHeaders).toContain('Bearer new-account-token');
            expect(authorizationHeaders).toContain('Bearer refreshed-new-account-token');
            expect(authorizationHeaders).not.toContain('Bearer durable-old-account-token');
        } finally {
            vi.restoreAllMocks();
        }
    });

    it('keeps a staged Dropbox handle bound to both initial and refreshed token resolution', async () => {
        const syncServiceModule = await syncServiceModulePromise;
        const remoteData: AppData = {
            tasks: [],
            projects: [],
            sections: [],
            areas: [],
            people: [],
            settings: {},
        };
        let downloadAttempts = 0;
        const fetchMock = withRemoteMutationFence(async (input: RequestInfo | URL) => {
            if (String(input) !== 'https://content.dropboxapi.com/2/files/download') {
                throw new Error(`Unexpected Dropbox fetch input: ${String(input)}`);
            }
            downloadAttempts += 1;
            return downloadAttempts === 1
                ? buildResponse(401, 'expired token')
                : buildResponse(200, JSON.stringify(remoteData), {
                    'dropbox-api-result': '{"rev":"rev-candidate"}',
                });
        });
        vi.spyOn(syncServiceModule.SyncService, 'getDropboxAppKey').mockResolvedValue('dropbox-app-key');
        storeStateRef.current = {
            ...storeStateRef.current,
            _allTasks: [],
            _allProjects: [],
            _allSections: [],
            _allAreas: [],
            _allPeople: [],
            settings: {},
        };
        syncServiceModule.__syncServiceTestUtils.setDependenciesForTests({
            getTauriFetch: async () => fetchMock as unknown as typeof fetch,
        });
        invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'create_data_snapshot') return undefined;
            if (command === 'get_data') return structuredClone(remoteData);
            if (command === 'get_dropbox_access_token') {
                return args?.forceRefresh
                    ? 'refreshed-staged-access-token'
                    : 'staged-access-token';
            }
            throw new Error(`Unexpected command: ${command} ${JSON.stringify(args)}`);
        });
        performSyncCycleMock.mockImplementation(async (io: {
            readRemote: () => Promise<AppData | null>;
        }) => {
            const remote = await io.readRemote();
            return { status: 'success', stats: emptyStats, data: remote ?? remoteData };
        });

        try {
            const result = await syncServiceModule.SyncService.performSync({
                activationProbe: true,
                configOverride: {
                    backend: 'cloud',
                    cloudProvider: 'dropbox',
                    dropboxCredentialHandle: 'opaque-candidate-handle',
                },
                manual: true,
            });

            expect(result).toEqual(expect.objectContaining({ success: true }));
            expect(invokeMock).toHaveBeenCalledWith('get_dropbox_access_token', {
                clientId: 'dropbox-app-key',
                credentialHandle: 'opaque-candidate-handle',
                forceRefresh: false,
            });
            expect(invokeMock).toHaveBeenCalledWith('get_dropbox_access_token', {
                clientId: 'dropbox-app-key',
                credentialHandle: 'opaque-candidate-handle',
                forceRefresh: true,
            });
        } finally {
            vi.restoreAllMocks();
        }
    });

    it('falls back to browser fetch when native Dropbox download returns an empty body', async () => {
        const syncServiceModule = await syncServiceModulePromise;
        const dropboxRemoteData: AppData = {
            tasks: [
                {
                    id: 'remote-task-1',
                    title: 'Remote from Dropbox',
                    status: 'next',
                    tags: [],
                    contexts: [],
                    createdAt: '2026-04-23T00:00:00.000Z',
                    updatedAt: '2026-04-23T00:00:00.000Z',
                },
            ],
            projects: [],
            sections: [],
            areas: [],
            people: [],
            settings: {},
        };
        const localDropboxData: AppData = {
            tasks: [],
            projects: [],
            sections: [],
            areas: [],
            settings: {},
        };
        const nativeFetchMock = withRemoteMutationFence(async (input: RequestInfo | URL) => {
            if (String(input) === 'https://content.dropboxapi.com/2/files/download') {
                return buildResponse(200, '', { 'dropbox-api-result': '{"rev":"rev-native"}' });
            }
            throw new Error(`Unexpected native fetch input: ${String(input)}`);
        });
        const browserFetchMock = vi.fn(async (input: RequestInfo | URL) => {
            if (String(input) === 'https://content.dropboxapi.com/2/files/download') {
                return buildResponse(200, JSON.stringify(dropboxRemoteData), { 'dropbox-api-result': '{"rev":"rev-browser"}' });
            }
            throw new Error(`Unexpected browser fetch input: ${String(input)}`);
        });
        const originalFetch = globalThis.fetch;

        globalThis.fetch = browserFetchMock as unknown as typeof fetch;
        storeStateRef.current = {
            ...storeStateRef.current,
            _allTasks: [],
            _allProjects: [],
            _allSections: [],
            _allAreas: [],
            settings: {},
        };

        invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'get_sync_backend') return 'cloud';
            if (command === 'get_sync_cloud_provider') return 'dropbox';
            if (command === 'get_dropbox_access_token') return 'dropbox-token';
            if (command === 'create_data_snapshot') return undefined;
            if (command === 'get_data') return structuredClone(localDropboxData);
            if (command === 'save_data') return undefined;
            throw new Error(`Unexpected command: ${command} ${JSON.stringify(args)}`);
        });
        syncServiceModule.__syncServiceTestUtils.setDependenciesForTests({
            getTauriFetch: async () => nativeFetchMock as unknown as typeof fetch,
        });
        vi.spyOn(syncServiceModule.SyncService, 'getDropboxAppKey').mockResolvedValue('dropbox-app-key');
        performSyncCycleMock.mockImplementation(async (io: {
            readLocal: () => Promise<AppData>;
            readRemote: () => Promise<AppData | null>;
            writeLocal: (data: AppData) => Promise<void>;
        }) => {
            const remote = await io.readRemote();
            expect(remote).toEqual(dropboxRemoteData);
            await io.writeLocal(remote ?? localDropboxData);
            return { status: 'success', stats: emptyStats, data: remote ?? localDropboxData };
        });

        try {
            const result = await syncServiceModule.SyncService.performSync();

            expect(result).toEqual({ success: true, stats: emptyStats });
            const nativeDocumentCalls = nativeFetchMock.mock.calls.filter(([, init]) => {
                const apiArg = new Headers(init?.headers).get('Dropbox-API-Arg');
                return apiArg?.includes('"path":"/data.json"');
            });
            expect(nativeDocumentCalls).toHaveLength(1);
            expect(browserFetchMock).toHaveBeenCalledTimes(1);
            expect(logInfoMock).toHaveBeenCalledWith(
                'Retrying Dropbox remote read with browser fetch fallback',
                expect.objectContaining({ scope: 'sync' }),
            );
            expect(logInfoMock).toHaveBeenCalledWith(
                'Recovered Dropbox remote read via browser fetch fallback',
                expect.objectContaining({ scope: 'sync' }),
            );
            expect(invokeMock).toHaveBeenCalledWith('save_data', {
                data: dropboxRemoteData,
                baselineEntities: {
                    observedEntityIds: entityIds(),
                    mergeSyncTaskEdits: true,
                },
            });
        } finally {
            globalThis.fetch = originalFetch;
            vi.restoreAllMocks();
        }
    });

    describe('a sync file that another device changes while an edit here waits', () => {
        const row = (id: string) => ({ ...structuredClone(localData.tasks[0]), id, title: id, attachments: undefined });
        const library = (ids: string[]): AppData => ({ tasks: ids.map(row), projects: [], sections: [], areas: [], people: [], settings: {} });
        const ids = (data: AppData) => data.tasks.map((task) => task.id).sort();

        const openFolder = async (here: string[]) => {
            const { SyncService, __syncServiceTestUtils } = await syncServiceModulePromise;
            performSyncCycleMock.mockImplementation(performSyncCycle as never);
            const state = { local: library(here), file: library(['a', 'b']), version: 1, folderMissing: false, path: '/sync/data.json', reads: 0 };
            const showLocal = async () => useTaskStore.setState((current) => ({
                _allTasks: structuredClone(state.local.tasks),
                settings: { ...current.settings, ...structuredClone(state.local.settings) },
            }));
            useTaskStore.setState({ _allTasks: structuredClone(state.local.tasks), lastDataChangeAt: 0, settings: {}, fetchData: showLocal });
            __syncServiceTestUtils.setDependenciesForTests({
                getStoreState: () => useTaskStore.getState(),
                getInMemoryAppDataSnapshot,
                applySyncedDataToStore: () => { void showLocal(); },
            });
            invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
                if (command === 'get_sync_backend') return 'file';
                if (command === 'get_sync_path') return state.path;
                if (command === 'set_sync_path') {
                    state.path = args!.syncPath as string;
                    return { success: true, path: state.path };
                }
                if (command === 'recover_dropbox_credentials_before_sync_configuration') return true;
                if (command === 'set_sync_backend' || command === 'create_data_snapshot') return undefined;
                if (command === 'is_database_damaged') return false;
                if (command === 'get_data') return structuredClone(state.local);
                if (command === 'save_data') {
                    state.local = structuredClone(args!.data as AppData);
                    return undefined;
                }
                if (command === 'read_sync_file') return structuredClone(state.file);
                if (command === 'read_sync_file_versioned') {
                    state.reads += 1;
                    if (state.folderMissing) throw new Error('Sync folder is not available');
                    return { data: structuredClone(state.file), fingerprint: `v${state.version}`, source: 'primary', needsRepair: false };
                }
                if (command === 'write_sync_file') {
                    state.file = structuredClone(args!.data as AppData);
                    state.version += 1;
                    return true;
                }
                throw new Error(`Unexpected command: ${command}`);
            });
            const internals = SyncService as unknown as {
                handleFileChange: (paths: string[]) => Promise<void>;
                ignoreFileEventsUntil: number;
                pendingExternalSyncChange: unknown;
            };
            return {
                SyncService,
                state,
                asksUser: () => internals.pendingExternalSyncChange !== null,
                addHere: (id: string) => {
                    state.local.tasks.push(row(id));
                    void showLocal();
                    useTaskStore.setState({ lastDataChangeAt: useTaskStore.getState().lastDataChangeAt + 1 });
                },
                addElsewhere: async (id: string) => {
                    state.file.tasks.push(row(id));
                    state.version += 1;
                    internals.ignoreFileEventsUntil = 0;
                    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
                    await internals.handleFileChange(['/sync/data.json']);
                    vi.advanceTimersByTime(750);
                    vi.useRealTimers();
                },
            };
        };

        const initialStore = useTaskStore.getState();
        afterEach(() => {
            vi.useRealTimers();
            useTaskStore.setState(initialStore, true);
        });

        it.each([
            ['a fresh database', []],
            ['a healthy database', ['a', 'b']],
        ])('merges without a question on %s when the first sync failed', async (_label, here) => {
            const { SyncService, state, asksUser, addHere, addElsewhere } = await openFolder(here);
            state.folderMissing = true;
            expect((await SyncService.performSync()).success).toBe(false);
            expect(useTaskStore.getState().settings.lastSyncAt).toBeTruthy();
            state.folderMissing = false;
            addHere('new');

            await addElsewhere('peer');

            expect(asksUser()).toBe(false);
            await vi.waitFor(() => expect(ids(state.file)).toEqual(['a', 'b', 'new', 'peer']));
            expect(ids(state.local)).toEqual(['a', 'b', 'new', 'peer']);
        });

        it.each([false, true])('asks the user after a sync that worked (a later sync failed: %s)', async (laterSyncFails) => {
            const { SyncService, state, asksUser, addHere, addElsewhere } = await openFolder(['a', 'b']);
            expect((await SyncService.performSync()).success).toBe(true);
            addHere('new');
            if (laterSyncFails) {
                state.folderMissing = true;
                expect((await SyncService.performSync()).success).toBe(false);
            }

            await addElsewhere('peer');

            expect(asksUser()).toBe(true);
            expect(SyncService.getPendingExternalSyncChange()).toMatchObject({
                onlyHere: { tasks: 1, projects: 0 },
                onlyInFile: { tasks: 1, projects: 0 },
            });
            expect(ids(state.file)).toEqual(['a', 'b', 'peer']);
            expect(ids(state.local)).toEqual(['a', 'b', 'new']);
        });

        it('leaves everything as it is while the sync folder is missing, and syncs and watches again when it is back', async () => {
            const { SyncService, state, addHere } = await openFolder(['a', 'b']);
            const acquireLease = invokeWithFileSyncLeaseMock.getMockImplementation()!;
            const missing = 'The sync folder cannot be found. Connect its drive, make the folder again, or choose another one in Settings > Sync.';
            invokeWithFileSyncLeaseMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
                if (command === 'acquire_file_sync_lease') return Promise.reject(missing);
                return acquireLease(command, args);
            });
            const stopWatching = vi.fn();
            fsMocks.watch.mockReset();
            fsMocks.watch.mockResolvedValue(stopWatching);
            await SyncService.startFileWatcher();
            addHere('new');
            const before = structuredClone(state);

            const failed = await SyncService.performSync();
            await SyncService.performSync();

            expect(failed).toMatchObject({ success: false, error: expect.stringContaining(missing) });
            expect(state.local.tasks).toEqual(before.local.tasks);
            expect(state.file).toEqual(before.file);
            expect(state.reads).toBe(0);
            expect(stopWatching).toHaveBeenCalledOnce();
            expect(fsMocks.watch).toHaveBeenCalledOnce();

            invokeWithFileSyncLeaseMock.mockImplementation(acquireLease);
            expect((await SyncService.performSync()).success).toBe(true);
            await SyncService.performSync();

            expect(ids(state.file)).toEqual(['a', 'b', 'new']);
            expect(fsMocks.watch).toHaveBeenCalledTimes(2);
            expect(fsMocks.watch).toHaveBeenLastCalledWith('/sync/data.json', expect.any(Function));
        });

        it('watches the sync folder when its drive comes back between the start and the first sync', async () => {
            const { SyncService } = await openFolder(['a']);
            fsMocks.watch.mockReset();
            fsMocks.watch.mockRejectedValueOnce('No path was found.');
            fsMocks.watch.mockResolvedValue(vi.fn());
            await SyncService.startFileWatcher();
            expect(fsMocks.watch).toHaveBeenCalledOnce();

            expect((await SyncService.performSync()).success).toBe(true);
            await SyncService.performSync();

            expect(fsMocks.watch).toHaveBeenCalledTimes(2);
        });

        it('does not write the address of the sync folder into the log when it cannot be watched', async () => {
            const { SyncService } = await openFolder(['a']);
            fsMocks.watch.mockReset();
            fsMocks.watch.mockRejectedValue('No path was found. about ["/sync/data.json"]');

            await SyncService.startFileWatcher();

            expect(logWarnMock).toHaveBeenCalledWith('Failed to start sync file watcher', {
                scope: 'sync', extra: { error: 'No path was found.' },
            });
        });

        it('asks the user again after Use external worked', async () => {
            const { SyncService, state, asksUser, addHere, addElsewhere } = await openFolder(['a', 'b']);
            expect((await SyncService.resolveExternalSyncChange('use-external')).success).toBe(true);
            expect(ids(state.local)).toEqual(['a', 'b']);
            addHere('new');

            await addElsewhere('peer');

            expect(asksUser()).toBe(true);
        });

        it('keeps the edit and tries once per change while every sync fails', async () => {
            const { SyncService, state, asksUser, addHere, addElsewhere } = await openFolder([]);
            state.folderMissing = true;
            await SyncService.performSync();
            addHere('new');
            state.reads = 0;

            for (const [index, id] of ['peer-1', 'peer-2', 'peer-3'].entries()) {
                await addElsewhere(id);
                await vi.waitFor(() => expect(state.reads).toBe(index + 1));
            }
            await new Promise((resolve) => setTimeout(resolve, 100));

            expect(state.reads).toBe(3);
            expect(asksUser()).toBe(false);
            expect(ids(state.local)).toEqual(['new']);
            expect(ids(state.file)).toEqual(['a', 'b', 'peer-1', 'peer-2', 'peer-3']);
            expect(SyncService.hasPendingLocalChangesForAutoSync()).toBe(true);
        });

        it.each([
            ['folder', (service: typeof import('./sync-service').SyncService) => service.setSyncPath('/other/data.json')],
            ['sync method', (service: typeof import('./sync-service').SyncService) => service.setSyncBackend('file')],
        ] as const)('does not ask after a new %s is chosen, until a sync there worked', async (_label, change) => {
            const { SyncService, asksUser, addHere, addElsewhere, state } = await openFolder(['a', 'b']);
            expect((await SyncService.performSync()).success).toBe(true);
            await change(SyncService);
            addHere('new');

            await addElsewhere('peer');

            expect(asksUser()).toBe(false);
            await vi.waitFor(() => expect(ids(state.file)).toEqual(['a', 'b', 'new', 'peer']));
            await vi.waitFor(() => expect(SyncService.getSyncStatus().inFlight).toBe(false));
            addHere('second');
            await addElsewhere('peer-2');
            expect(asksUser()).toBe(true);
        });
    });

    describe('Clean up attachments now, before this device has read the other devices', () => {
        const CLOUD_KEY = 'attachments/att-1.txt';
        const DELETE_URL = `https://sync.example.com/v1/${CLOUD_KEY}`;
        const at = (time: string) => `2026-12-01T${time}:00.000Z`;
        const library = (rev: number, revBy: string, title: string, attachment: Partial<Attachment>): AppData => ({
            tasks: [{
                id: 'task-1', title, status: 'next', tags: [], contexts: [], createdAt: at('09:00'),
                updatedAt: attachment.updatedAt ?? at('09:00'), rev, revBy,
                attachments: [{
                    id: 'att-1', kind: 'file', title: 'doc.txt', uri: '', cloudKey: CLOUD_KEY, localStatus: 'missing',
                    createdAt: at('09:00'), updatedAt: at('09:00'), ...attachment,
                }],
            }],
            projects: [], sections: [], areas: [], people: [], settings: {},
        });
        const deletedHere = () => library(2, 'this-device', 'Task', { deletedAt: at('10:00'), updatedAt: at('10:00') });
        const restoredElsewhere = () => library(3, 'other-device', 'Edited elsewhere', { updatedAt: at('10:05') });

        const deletedForeverHere = (): AppData => ({
            ...library(4, 'this-device', '', {}),
            tasks: [{ ...library(4, 'this-device', '(deleted)', {}).tasks[0], attachments: undefined,
                updatedAt: at('10:00'), deletedAt: at('10:00'), purgedAt: at('10:00') }],
            settings: { attachments: { pendingRemoteDeletes: [{ cloudKey: CLOUD_KEY, title: 'doc.txt' }] } },
        });

        const pressButton = async (backend: 'cloud' | 'file', remoteAtStart: AppData, localAtStart = deletedHere()) => {
            const { SyncService, __syncServiceTestUtils } = await syncServiceModulePromise;
            let local = localAtStart;
            let remote = remoteAtStart;
            const deletedUrls: string[] = [];
            const cleanupLines: LogPayload[] = [];
            setLogger((line) => {
                if (line.context?.releaseCheck === 'v1.4.1/attachment-remote-delete-after-merge') cleanupLines.push(line);
            });
            storeStateRef.current = {
                ...storeStateRef.current, _allTasks: structuredClone(local.tasks), settings: structuredClone(local.settings),
            };
            invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
                if (command === 'get_sync_backend') return backend;
                if (command === 'get_sync_cloud_provider') return 'selfhosted';
                if (command === 'get_cloud_config') return { url: 'https://sync.example.com', token: 'cloud-token', allowInsecureHttp: false };
                if (command === 'get_sync_path') return '/sync/data.json';
                if (command === 'create_data_snapshot') return undefined;
                if (command === 'get_data') return structuredClone(local);
                if (command === 'save_data') {
                    local = structuredClone(args!.data as AppData);
                    return undefined;
                }
                if (command === 'cloud_get_json') return structuredClone(remote);
                if (command === 'read_sync_file_versioned') {
                    return { data: structuredClone(remote), fingerprint: computeStableValueFingerprint(remote), source: 'primary', needsRepair: false };
                }
                if (command === 'cloud_put_json' || command === 'write_sync_file') {
                    remote = structuredClone(args!.data as AppData);
                    return true;
                }
                throw new Error(`Unexpected command: ${command}`);
            });
            __syncServiceTestUtils.setDependenciesForTests({
                performSyncCycle,
                getTauriFetch: async () => (async (input: RequestInfo | URL, init?: RequestInit) => {
                    if (init?.method === 'DELETE') {
                        deletedUrls.push(String(input));
                        return buildResponse(200, '{}');
                    }
                    return buildResponse(404, '');
                }) as typeof fetch,
            });

            await SyncService.cleanupAttachmentsNow();
            await SyncService.performSync();
            setLogger(consoleLogger);
            return {
                deletedUrls, local: local.tasks[0], remote: remote.tasks[0],
                pending: local.settings.attachments?.pendingRemoteDeletes, cleanupCounts: cleanupLines.map((line) => line.context),
            };
        };

        it.each(['cloud', 'file'] as const)('keeps an attachment that another device restored, on the %s backend', async (backend) => {
            const result = await pressButton(backend, restoredElsewhere());

            expect(result.deletedUrls).toEqual([]);
            for (const task of [result.local, result.remote]) {
                expect(task.title).toBe('Edited elsewhere');
                expect(task.attachments).toHaveLength(1);
                expect(task.attachments![0]).toMatchObject({ id: 'att-1', cloudKey: CLOUD_KEY });
                expect(task.attachments![0].deletedAt).toBeUndefined();
            }
        });

        it('keeps the self-hosted file of a task deleted forever here and edited later on another device', async () => {
            const result = await pressButton('cloud', {
                ...library(5, 'other-device', 'Edited elsewhere', {}),
                tasks: [{ ...library(5, 'other-device', 'Edited elsewhere', {}).tasks[0], updatedAt: at('11:00') }],
            }, deletedForeverHere());

            expect(result.deletedUrls).toEqual([]);
            for (const task of [result.local, result.remote]) {
                expect(task.title).toBe('Edited elsewhere');
                expect(task.deletedAt).toBeUndefined();
                expect(task.purgedAt).toBeUndefined();
                expect(task.attachments).toHaveLength(1);
                expect(task.attachments![0]).toMatchObject({ id: 'att-1', cloudKey: CLOUD_KEY });
            }
            expect(result.pending).toBeUndefined();
            expect(result.cleanupCounts).toEqual([
                { releaseCheck: 'v1.4.1/attachment-remote-delete-after-merge', deleted: 0, keptLive: 1 },
            ]);
        });

        it('deletes the self-hosted file when no device uses it', async () => {
            const result = await pressButton('cloud', library(1, 'other-device', 'Task', {}));

            expect(result.deletedUrls).toEqual([DELETE_URL]);
            for (const task of [result.local, result.remote]) {
                expect(task.attachments![0].deletedAt).toBe(at('10:00'));
            }
        });
    });

    describe('a library on a remote service with a remote delete that failed an hour ago, and a replaced local database', () => {
        type RemoteDeleteService = 'WebDAV' | 'Dropbox' | 'self-hosted' | 'iCloud' | 'File';
        const SERVICES: RemoteDeleteService[] = ['WebDAV', 'Dropbox', 'self-hosted', 'iCloud'];
        const FILE_NAME = 'att-1.txt';

        const openLibrary = async (service: RemoteDeleteService) => {
            const { SyncService, __syncServiceTestUtils } = await syncServiceModulePromise;
            const hourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
            const cloudKey = service === 'iCloud' ? 'cloudkit:att-1' : `attachments/${FILE_NAME}`;
            const state = {
                local: {
                    tasks: [{
                        id: 'task-1', title: '(deleted)', status: 'next', tags: [], contexts: [], createdAt: hourAgo,
                        updatedAt: hourAgo, deletedAt: hourAgo, purgedAt: hourAgo, rev: 2, revBy: 'this-device',
                    }],
                    projects: [], sections: [], areas: [], people: [],
                    settings: { attachments: {
                        lastCleanupAt: hourAgo,
                        pendingRemoteDeletes: [{ cloudKey, title: 'doc.txt', attempts: 1, lastErrorAt: hourAgo }],
                    } },
                } as AppData,
                remote: null as AppData | null,
                uploads: 0,
                reads: 0,
                deletes: [] as string[],
                deleteFails: false,
                onRemoteRead: undefined as (() => void) | undefined,
            };
            state.remote = { ...structuredClone(state.local), settings: {} };
            const answerDelete = (sent: string) => {
                state.deletes.push(sent);
                return state.deleteFails ? buildResponse(500, '') : buildResponse(200, '{}');
            };
            const upload = (data: AppData) => {
                state.uploads += 1;
                state.remote = structuredClone(data);
            };
            const readRemote = () => {
                const read = state.onRemoteRead;
                state.onRemoteRead = undefined;
                state.reads += 1;
                read?.();
                return structuredClone(state.remote);
            };
            storeStateRef.current = {
                ...storeStateRef.current, _allTasks: structuredClone(state.local.tasks), settings: structuredClone(state.local.settings),
            };
            invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
                if (command === 'get_sync_backend') return { WebDAV: 'webdav', Dropbox: 'cloud', 'self-hosted': 'cloud', iCloud: 'cloudkit', File: 'file' }[service];
                if (command === 'get_sync_path') return '/sync/data.json';
                if (command === 'read_sync_file_versioned') {
                    return { data: readRemote(), fingerprint: 'file:v1:sha256=data-v1', source: 'primary', needsRepair: false };
                }
                if (command === 'get_sync_cloud_provider') return service === 'Dropbox' ? 'dropbox' : 'selfhosted';
                if (command === 'get_cloud_config') return { url: 'https://sync.example.com', token: 'cloud-token', allowInsecureHttp: false };
                if (command === 'get_webdav_config') {
                    return { url: 'https://dav.example.com/data.json', username: 'user', password: 'pass', hasPassword: true, allowInsecureHttp: false };
                }
                if (command === 'get_dropbox_access_token') return 'dropbox-token';
                if (command === 'create_data_snapshot') return undefined;
                if (command === 'get_data') return structuredClone(state.local);
                if (command === 'save_data') {
                    state.local = structuredClone(args!.data as AppData);
                    return undefined;
                }
                if (command === 'cloud_get_json') return readRemote();
                if (command === 'webdav_get_json') return { data: readRemote(), exists: true, strongEtag: '"data-v1"' };
                if (command === 'cloud_put_json' || command === 'webdav_put_json' || command === 'write_sync_file') {
                    upload(args!.data as AppData);
                    return true;
                }
                throw new Error(`Unexpected command: ${command}`);
            });
            readRemoteCloudKitMock.mockImplementation(async () => readRemote());
            writeRemoteCloudKitMock.mockImplementation(async (data: AppData) => upload(data));
            const server = withRemoteMutationFence(async (input, init) => {
                const url = String(input);
                const method = init?.method ?? 'GET';
                if (method === 'HEAD') return buildResponse(200, '', { etag: '"file-v1"' });
                if (method === 'DELETE' || url.endsWith('/delete_v2')) {
                    return answerDelete(url.endsWith('/delete_v2') ? (JSON.parse(String(init?.body)) as { path: string }).path : url);
                }
                if (method === 'GET' && url === 'https://dav.example.com/data.json') {
                    return buildResponse(200, JSON.stringify(readRemote()), { etag: '"data-v1"' });
                }
                if (method === 'PUT' || url === 'https://content.dropboxapi.com/2/files/upload') {
                    upload(JSON.parse(typeof init!.body === 'string' ? init!.body : new TextDecoder().decode(init!.body as Uint8Array)) as AppData);
                    return buildResponse(200, '{"rev":"data-v1"}', { etag: '"data-v1"' });
                }
                if (url.endsWith('/get_metadata')) return buildResponse(200, '{".tag":"file","rev":"data-v1"}');
                if (url === 'https://content.dropboxapi.com/2/files/download') {
                    return buildResponse(200, JSON.stringify(readRemote()), { 'dropbox-api-result': '{"rev":"data-v1"}' });
                }
                throw new Error(`Unexpected request: ${method} ${url}`);
            });
            if (service === 'WebDAV') {
                rememberWebdavCapabilityProof({ url: 'https://dav.example.com/data.json', username: 'user', allowInsecureHttp: false });
            }
            vi.spyOn(SyncService, 'getDropboxAppKey').mockResolvedValue('dropbox-app-key');
            if (service === 'iCloud') {
                vi.stubGlobal('__TAURI_INTERNALS__', {});
                vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
                setNativeInvokeTransport(async <T,>(command: string, args?: Record<string, unknown>): Promise<T> => {
                    if (command === 'cloudkit_delete_records' && !answerDelete((args!.recordIds as string[]).join()).ok) {
                        throw new Error('iCloud is unavailable');
                    }
                    return null as T;
                });
            }
            __syncServiceTestUtils.setDependenciesForTests({
                performSyncCycle,
                getTauriFetch: async () => (async (input: RequestInfo | URL, init?: RequestInit) => (
                    String(input).endsWith('/get_metadata') && String(init?.body).includes(FILE_NAME)
                        ? buildResponse(200, JSON.stringify({ '.tag': 'file', rev: 'file-v1' }))
                        : server(input, init)
                )) as typeof fetch,
            });
            return { SyncService, state, pending: () => state.local.settings.attachments?.pendingRemoteDeletes };
        };

        const addTaskHere = () => {
            const current = storeStateRef.current;
            storeStateRef.current = {
                ...current, lastDataChangeAt: current.lastDataChangeAt + 1,
                _allTasks: [...current._allTasks, { ...localData.tasks[0], id: 'added-here', attachments: undefined }],
            };
        };

        afterEach(() => {
            setNativeInvokeTransport(null);
            vi.unstubAllGlobals();
            vi.restoreAllMocks();
        });

        const libraryAt = (rev: number, ids = ['a', 'b']): AppData => ({
            tasks: ids.map((id) => ({
                ...localData.tasks[0], id, attachments: undefined, rev, title: `${id} at revision ${rev}`, updatedAt: `2026-04-0${rev}T00:00:00.000Z`,
            })),
            projects: [], sections: [], areas: [], people: [], settings: {},
        });
        const serverTitles = (state: { remote: AppData | null }) => state.remote!.tasks.map((task) => task.title).sort();
        const replaceDatabase = (state: { local: AppData }, library: AppData) => {
            state.local = structuredClone(library);
            storeStateRef.current = { ...storeStateRef.current, _allTasks: structuredClone(library.tasks), settings: structuredClone(library.settings) };
        };
        const openSyncedLibrary = async (service: RemoteDeleteService) => {
            localStorage.clear();
            const { SyncService, state } = await openLibrary(service);
            replaceDatabase(state, libraryAt(5));
            state.remote = libraryAt(5);
            await SyncService.performSync();
            await SyncService.performSync();
            state.uploads = 0;
            state.reads = 0;
            return { SyncService, state };
        };
        const restartApp = async (SyncService: Awaited<ReturnType<typeof openLibrary>>['SyncService']) => {
            const syncState = localStorage.getItem('mindwtr-fast-sync-state-v1');
            expect(syncState).not.toBeNull();
            await SyncService.resetForTests();
            (SyncService as unknown as { didMigrate: boolean }).didMigrate = true;
            localStorage.setItem('mindwtr-fast-sync-state-v1', syncState!);
        };
        const NEWEST = ['a at revision 5', 'b at revision 5'];

        const BOBS_FILE = 'C:\\Users\\Bob\\AppData\\Roaming\\mindwtr\\data\\attachments\\att-1.txt';
        const expectSyncAfterRestore = async (service: typeof SERVICES[number] | 'File', uri: string, presentPath: string | null) => {
            const { SyncService, state } = await openSyncedLibrary(service);
            const serverHash = (presentPath ? 'a' : 'b').repeat(64);
            const [message, releaseCheck] = presentPath
                ? ['Attachment uploads that the server already has left out', 'v1.4.2/upload-already-on-server']
                : ['Attachment uploads without a file on this device dropped', 'v1.4.2/lost-upload-dropped'];
            fsMocks.exists.mockImplementation(async (path: string) => {
                if (/^[A-Z]:/.test(path)) throw new Error(`forbidden path: ${path}`);
                return path === presentPath || presentPath?.endsWith(`/${path}`) === true;
            });
            syncFsMocks.exists.mockResolvedValue(false);
            const attached: Attachment = {
                id: 'att-1', kind: 'file', title: 'doc.txt', uri, localStatus: 'available', fileHash: 'a'.repeat(64),
                cloudKey: service === 'iCloud' ? 'cloudkit:att-1' : `attachments/${FILE_NAME}`,
                createdAt: '2026-04-01T00:00:00.000Z', updatedAt: '2026-04-02T00:00:00.000Z',
            };
            const withAttachment = (data: AppData, attachment: Attachment, title: string): AppData => ({
                ...data, tasks: data.tasks.map((task) => (task.id === 'a' ? { ...task, title, attachments: [attachment] } : task)),
            });
            replaceDatabase(state, withAttachment(libraryAt(6), {
                ...attached, contentRev: 2, contentMtimeMs: 1, contentSize: 3, pendingContentUpload: true, updatedAt: '2026-04-06T00:00:00.000Z',
            }, 'typed after the restore'));
            state.remote = withAttachment(libraryAt(5), { ...attached, uri: '', localStatus: undefined, contentRev: 1, fileHash: serverHash }, 'before');

            expect(await SyncService.performSync()).toMatchObject({ success: true });

            const [task] = state.remote!.tasks.filter((item) => item.id === 'a');
            expect(task.title).toBe('typed after the restore');
            expect(task.attachments).toHaveLength(1);
            expect(task.attachments![0]).toMatchObject({ cloudKey: attached.cloudKey, contentRev: 1, fileHash: serverHash });
            expect(task.attachments![0].deletedAt).toBeUndefined();
            expect(logInfoMock).toHaveBeenCalledWith(
                message,
                expect.objectContaining({ extra: expect.objectContaining({ releaseCheck, count: '1' }) }),
            );
            expect(state.local.tasks.find((item) => item.id === 'a')?.attachments?.[0].pendingContentUpload).toBeUndefined();

            expect(await SyncService.performSync()).toMatchObject({ success: true });
            expect(logInfoMock.mock.calls.filter(([logged]) => logged === message)).toHaveLength(1);
        };

        it.each(([...SERVICES, 'File'] as const).flatMap((service) => ([
            ['this computer', '/data/mindwtr/attachments/att-1.txt'],
            ['another computer', BOBS_FILE],
        ] as const).map(([owner, uri]) => ({ service, owner, uri }))))('$service sync works after a backup of $owner is restored without the attached file', async ({ service, uri }) => {
            await expectSyncAfterRestore(service, uri, null);
        });

        it.each(([...SERVICES, 'File'] as const).flatMap((service) => ([
            ['a copy of the file of another computer', BOBS_FILE, `/data/mindwtr/attachments/${FILE_NAME}`],
            ['a file outside the folders of the app', '/home/me/doc.txt', '/home/me/doc.txt'],
        ] as const).map(([held, uri, presentPath]) => ({ service, held, uri, presentPath }))))('$service sync works after a restore on a computer that holds $held', async ({ service, uri, presentPath }) => {
            await expectSyncAfterRestore(service, uri, presentPath);
        });

        describe('two computers that edit an attached file with File Sync', () => {
            type Disk = Map<string, { bytes: Uint8Array; mtimeMs: number }>;
            const MANAGED_FILE = '/data/mindwtr/attachments/att-1.txt';
            const DAY = 24 * 60 * 60 * 1000;

            const openComputers = async ({ encrypted = false } = {}) => {
                const { SyncService, state } = await openLibrary('File');
                const kdfParams = { mKib: 8, t: 1, p: 1 };
                const material = await deriveSyncKeyMaterial('made-up passphrase', new Uint8Array(16).fill(7), kdfParams);
                clearSyncEncryptionMaterialCache();
                const folder: Disk = new Map();
                const disks: Record<'one' | 'two', Disk> = { one: new Map(), two: new Map() };
                const libraries = { one: libraryAt(5), two: libraryAt(5, []) };
                let active: 'one' | 'two' = 'one';
                let failNextWrite = false;
                let refusesUploads = false;
                let unmounted = false;
                const locate = (path: string, options?: { baseDir?: unknown }): [Disk, string] => {
                    const full = options?.baseDir ? `/data/${path}` : path;
                    return [full.startsWith('/sync/') ? folder : disks[active], full];
                };
                const entryAt = (path: string, options?: { baseDir?: unknown }) => {
                    const [disk, full] = locate(path, options);
                    const entry = disk.get(full);
                    if (!entry) throw new Error(`No such file: ${full}`);
                    return entry;
                };
                const put = (path: string, bytes: Uint8Array, options?: { baseDir?: unknown }) => {
                    const [disk, full] = locate(path, options);
                    if (unmounted && disk === disks.one) throw new Error('The folder is not mounted');
                    disk.set(full, { bytes: Uint8Array.from(bytes), mtimeMs: Date.now() });
                };
                const move = (from: string, to: string) => {
                    const { bytes } = entryAt(from);
                    put(to, bytes);
                    locate(from)[0].delete(from);
                };
                const exists = async (path: string, options?: { baseDir?: unknown }) => {
                    const [disk, full] = locate(path, options);
                    return disk.has(full);
                };
                fsMocks.exists.mockImplementation(exists);
                fsMocks.readFile.mockImplementation(async (path: string, options?: { baseDir?: unknown }) => Uint8Array.from(entryAt(path, options).bytes));
                fsMocks.writeFile.mockImplementation(async (path: string, bytes: Uint8Array, options?: { baseDir?: unknown }) => put(path, bytes, options));
                fsMocks.remove.mockImplementation(async (path: string) => { locate(path)[0].delete(path); });
                fsMocks.stat.mockImplementation(async (path: string, options?: { baseDir?: unknown }) => {
                    const { bytes, mtimeMs } = entryAt(path, options);
                    return { mtime: new Date(mtimeMs), size: bytes.byteLength };
                });
                fsMocks.open.mockImplementation(async (path: string, options?: { write?: boolean }) => {
                    if (options?.write) {
                        return { write: async (bytes: Uint8Array) => { put(path, bytes); return bytes.byteLength; }, close: async () => undefined };
                    }
                    let unread: Uint8Array | null = entryAt(path).bytes;
                    return {
                        read: async (buffer: Uint8Array) => {
                            const next = unread;
                            unread = null;
                            if (next) buffer.set(next);
                            return next ? next.byteLength : null;
                        },
                        close: async () => undefined,
                    };
                });
                syncFsMocks.exists.mockImplementation(exists);
                syncFsMocks.stat.mockImplementation(async (path: string) => {
                    const { bytes, mtimeMs } = entryAt(path);
                    return { mtimeMs, size: bytes.byteLength };
                });
                let target = '';
                syncFsMocks.reserveAttachmentGeneration.mockImplementation(async (_lease: string, targetPath: string) => {
                    target = targetPath;
                    return { operationId: 'publication', scratchPath: '/sync/attachments/publication.tmp' };
                });
                syncFsMocks.publishAttachmentGeneration.mockImplementation(async () => {
                    if (refusesUploads) throw new Error('No space left');
                    move('/sync/attachments/publication.tmp', target);
                    return { status: 'published' };
                });
                vi.stubGlobal('__TAURI_INTERNALS__', {});
                setNativeInvokeTransport(async <T,>(command: string, args?: Record<string, unknown>): Promise<T> => {
                    if (encrypted && command === 'get_sync_encryption_status') return { state: 'enabled', kdfParams, hasKey: true } as T;
                    if (encrypted && command === 'get_sync_encryption_key_material') {
                        return { key: btoa(String.fromCharCode(...material.key)), salt: '07'.repeat(16), kdfParams } as T;
                    }
                    if (command !== 'install_attachment_download') return null as T;
                    const { stagedPath, targetPath, expected } = args as { stagedPath: string; targetPath: string; expected: { kind: string } };
                    if (expected.kind === 'absent' && await exists(targetPath)) return { kind: 'conflict', reason: 'target-exists' } as T;
                    move(stagedPath, targetPath);
                    return { kind: 'installed' } as T;
                });
                const answer = invokeMock.getMockImplementation()!;
                invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
                    if (command === 'write_sync_file' && failNextWrite) {
                        failNextWrite = false;
                        throw new Error('The folder is not available');
                    }
                    return answer(command, args);
                });
                const attachmentIn = (data: AppData | null) => data!.tasks.find((task) => task.id === 'a')?.attachments?.[0];
                const startAndSyncOn = async (computer: 'one' | 'two', { writeFails = false } = {}) => {
                    active = computer;
                    vi.setSystemTime(Date.now() + 2 * DAY);
                    localStorage.clear();
                    await SyncService.resetForTests();
                    (SyncService as unknown as { didMigrate: boolean }).didMigrate = true;
                    replaceDatabase(state, libraries[computer]);
                    expect(await SyncService.performSync({ manual: true })).toMatchObject({ success: true });
                    failNextWrite = writeFails;
                    const result = await SyncService.performSync({ manual: true });
                    libraries[computer] = structuredClone(state.local);
                    return result;
                };
                const setRow = (data: AppData, change: Partial<Attachment>): AppData => ({ ...data, tasks: data.tasks.map((task) => (
                    task.id === 'a' ? { ...task, attachments: [{ ...task.attachments![0], ...change }] } : task
                )) });
                return {
                    startAndSyncOn,
                    syncAgainOn: async (computer: 'one' | 'two') => {
                        const result = await SyncService.performSync({ manual: true });
                        libraries[computer] = structuredClone(state.local);
                        return result;
                    },
                    writeOldAddress: (old: Attachment) => {
                        const { cloudKey, fileHash, contentRev } = attachmentIn(state.remote)!;
                        const wrongRow = { cloudKey: old.cloudKey, fileHash, contentRev };
                        state.remote = setRow(state.remote!, wrongRow);
                        libraries.one = setRow(libraries.one, wrongRow);
                        libraries.two = setRow(libraries.two, { ...wrongRow, staleContentHash: old.fileHash, contentMtimeMs: undefined, contentSize: undefined });
                        const putInFolder = async (bytes: Uint8Array) => {
                            const stored = encrypted ? await encryptSyncArtifact(bytes, material, undefined, { kind: 'attachment', cloudKey: cloudKey! }) : bytes;
                            folder.set(`/sync/${cloudKey}`, { bytes: stored, mtimeMs: 1 });
                        };
                        return { wrongRow, rightFile: `/sync/${cloudKey}`, putInFolder };
                    },
                    restoreOwnBackup: (computer: 'one' | 'two') => {
                        const backup = validateBackupJson(serializeBackupData(libraries[computer])).data!;
                        libraries[computer] = applyImportSource('backup', libraries[computer], backup).data as AppData;
                    },
                    rowIn: (place: 'one' | 'two' | 'folder') => attachmentIn(place === 'folder' ? state.remote : libraries[place])!,
                    folder,
                    attach: (bytes: Uint8Array) => {
                        disks.one.set(MANAGED_FILE, { bytes, mtimeMs: Date.now() });
                        const attachment: Attachment = {
                            id: 'att-1', kind: 'file', title: 'doc.txt', uri: MANAGED_FILE, localStatus: 'available',
                            createdAt: '2026-04-01T00:00:00.000Z', updatedAt: '2026-04-01T00:00:00.000Z',
                        };
                        libraries.one = { ...libraries.one, tasks: libraries.one.tasks.map((task) => (task.id === 'a' ? { ...task, attachments: [attachment] } : task)) };
                        state.remote = libraryAt(5, []);
                    },
                    edit: (computer: 'one' | 'two', bytes: Uint8Array) => {
                        disks[computer].set(attachmentIn(libraries[computer])!.uri, { bytes, mtimeMs: Date.now() });
                    },
                    refuseUploads: (refuses: boolean) => { refusesUploads = refuses; },
                    takeAwayFromOne: (what: 'the file' | 'the folder') => {
                        const away = [...disks.one].filter(([path]) => path.startsWith('/data/mindwtr/attachments/'));
                        for (const [path] of away) disks.one.delete(path);
                        unmounted = what === 'the folder';
                        return () => {
                            unmounted = false;
                            for (const [path, file] of away) disks.one.set(path, file);
                        };
                    },
                    contentOn: (computer: 'one' | 'two') => disks[computer].get(attachmentIn(libraries[computer])!.uri)?.bytes,
                    contentInFolder: () => folder.get(`/sync/${attachmentIn(state.remote)!.cloudKey}`)?.bytes,
                };
            };

            beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-07-15T00:00:00.000Z') }); });
            afterEach(() => {
                vi.useRealTimers();
                clearSyncEncryptionMaterialCache();
            });

            it.each(['an edit', 'an edit, but the first write to the folder fails', 'an edit on each computer'] as const)('gives both computers the same file after %s', async (moment) => {
                const winner = moment === 'an edit on each computer' ? 'two' : 'one';
                for (let round = 0; round < 8; round += 1) {
                    const computers = await openComputers();
                    computers.attach(new Uint8Array([1, 2, round]));
                    await computers.startAndSyncOn('one');
                    await computers.startAndSyncOn('two');
                    expect(computers.contentOn('two')).toEqual(new Uint8Array([1, 2, round]));

                    const edits = { one: new Uint8Array([9, 9, 9, round]), two: new Uint8Array([8, 8, 8, 8, round]) };
                    computers.edit('one', edits.one);
                    if (moment === 'an edit on each computer') computers.edit('two', edits.two);
                    if (moment === 'an edit, but the first write to the folder fails') {
                        expect(await computers.startAndSyncOn('one', { writeFails: true })).toMatchObject({ success: false });
                    }
                    for (const computer of ['one', 'two', 'one', 'two', 'one'] as const) {
                        expect(await computers.startAndSyncOn(computer)).toMatchObject({ success: true });
                    }

                    expect(computers.contentOn('one')).toEqual(edits[winner]);
                    expect(computers.contentOn('two')).toEqual(edits[winner]);
                    expect(computers.contentInFolder()).toEqual(edits[winner]);
                }
            }, 60_000);

            it.each((['the file', 'the folder'] as const).flatMap((what) => [false, true].map((otherEdits) => ({ what, otherEdits }))))('uploads a waiting edit with $what away for a sync unless the other computer changed the file, other computer edits meanwhile $otherEdits', async ({ what, otherEdits }) => {
                const [EDIT, OTHER] = [new Uint8Array([9, 9, 9, 9]), new Uint8Array([8, 8, 8, 8, 8])];
                const newest = otherEdits ? OTHER : EDIT;
                const computers = await openComputers();
                computers.attach(new Uint8Array([1, 2, 3]));
                await computers.startAndSyncOn('one');
                await computers.startAndSyncOn('two');
                computers.edit('one', EDIT);
                computers.refuseUploads(true);
                await computers.startAndSyncOn('one');
                expect(computers.rowIn('one').pendingContentUpload).toBe(true);
                computers.refuseUploads(false);
                const comeBack = computers.takeAwayFromOne(what);
                if (otherEdits) {
                    computers.edit('two', OTHER);
                    await computers.startAndSyncOn('two');
                }
                await computers.startAndSyncOn('one');
                comeBack();
                for (const computer of ['one', 'two', 'one', 'two'] as const) await computers.startAndSyncOn(computer);

                expect(computers.contentOn('one')).toEqual(newest);
                expect(computers.contentOn('two')).toEqual(newest);
                expect(computers.contentInFolder()).toEqual(newest);
            });

            describe.each([false, true])('after a computer with an older version wrote an edit with the address of the old file, encryption %s', (encrypted) => {
                const [OLD, EDIT] = [new Uint8Array([1, 2, 3]), new Uint8Array([9, 9, 9, 9])];
                const downloadLogs = () => logInfoMock.mock.calls.filter(([, context]) => (
                    (context as { extra?: Record<string, string> } | undefined)?.extra?.releaseCheck === 'v1.4.2/attachment-download-by-checksum'
                ));
                const openWrongLibrary = async () => {
                    logInfoMock.mockClear();
                    const computers = await openComputers({ encrypted });
                    computers.attach(OLD);
                    await computers.startAndSyncOn('one');
                    await computers.startAndSyncOn('two');
                    const old = computers.rowIn('folder');
                    computers.edit('one', EDIT);
                    await computers.startAndSyncOn('one');
                    expect([...computers.folder.values()].some(({ bytes }) => String(bytes) === String(EDIT))).toBe(!encrypted);
                    expect(downloadLogs()).toEqual([]);
                    return { computers, ...computers.writeOldAddress(old) };
                };
                it('brings the edit to the other computer, leaves the row as it is, and keeps the edit after a restore', async () => {
                    const { computers, wrongRow } = await openWrongLibrary();
                    expect(await computers.startAndSyncOn('two')).toMatchObject({ success: true });
                    expect(computers.contentOn('two')).toEqual(EDIT);
                    for (const place of ['one', 'two', 'folder'] as const) expect(computers.rowIn(place)).toMatchObject(wrongRow);
                    expect(downloadLogs()).toHaveLength(1);

                    computers.restoreOwnBackup('two');
                    for (const computer of ['two', 'one', 'two', 'one'] as const) await computers.startAndSyncOn(computer);
                    for (const computer of ['one', 'two'] as const) expect(computers.contentOn(computer)).toEqual(EDIT);
                });

                it.each(['is not in the folder', 'has other content'] as const)('keeps the old file and waits before the next try when the file of the edit %s', async (fileState) => {
                    const { computers, wrongRow, rightFile, putInFolder } = await openWrongLibrary();
                    if (fileState === 'is not in the folder') computers.folder.delete(rightFile);
                    else await putInFolder(new Uint8Array([6, 6, 6, 6]));
                    const files = [...computers.folder.keys()];
                    expect(await computers.startAndSyncOn('two')).toMatchObject({ success: true });
                    fsMocks.open.mockClear();
                    syncFsMocks.exists.mockClear();
                    expect(await computers.syncAgainOn('two')).toMatchObject({ success: true });

                    expect(fsMocks.open).not.toHaveBeenCalled();
                    expect(syncFsMocks.exists).not.toHaveBeenCalledWith(rightFile);
                    expect(computers.contentOn('two')).toEqual(OLD);
                    expect(computers.contentOn('one')).toEqual(EDIT);
                    for (const place of ['one', 'two', 'folder'] as const) {
                        expect(computers.rowIn(place)).toMatchObject(wrongRow);
                        expect(computers.rowIn(place).deletedAt).toBeUndefined();
                    }
                    expect([...computers.folder.keys()]).toEqual(files);
                    expect(downloadLogs()).toEqual([]);
                });
            });
        });

        it.each(['WebDAV', 'Dropbox', 'self-hosted', 'File'] as const)('brings every %s task back when the app starts with a new empty database', async (service) => {
            const { SyncService, state } = await openSyncedLibrary(service);
            if (service !== 'File') await restartApp(SyncService);
            replaceDatabase(state, libraryAt(5, []));

            expect(await SyncService.performSync()).toMatchObject({ success: true });

            expect(serverTitles(state)).toEqual(NEWEST);
            expect(state.local.tasks.map((task) => task.title).sort()).toEqual(NEWEST);
        });

        it.each(['WebDAV', 'Dropbox'] as const)('keeps every %s task when a new empty database already holds one new task', async (service) => {
            const { SyncService, state } = await openSyncedLibrary(service);
            await restartApp(SyncService);
            replaceDatabase(state, libraryAt(5, []));
            addTaskHere();

            expect(await SyncService.performSync()).toMatchObject({ success: true });

            expect(serverTitles(state)).toEqual(['Task', ...NEWEST]);
            expect(state.local.tasks.map((task) => task.title).sort()).toEqual(['Task', ...NEWEST]);
        });

        it.each([
            ['WebDAV', 'the app starts'], ['WebDAV', 'the app is running'], ['Dropbox', 'the app starts'], ['Dropbox', 'the app is running'],
        ] as const)('keeps the newer %s rows when %s with an older copy that has as many tasks', async (service, moment) => {
            const { SyncService, state } = await openSyncedLibrary(service);
            if (moment === 'the app starts') await restartApp(SyncService);
            replaceDatabase(state, libraryAt(2));

            expect(await SyncService.performSync()).toMatchObject({ success: true });

            expect(serverTitles(state)).toEqual(NEWEST);
            expect(state.local.tasks.map((task) => task.title).sort()).toEqual(NEWEST);
        });

        describe('with the iCloud records of a Mac', () => {
            type CloudRow = Record<string, unknown> & { id: string; rev?: number };
            const DARK = {
                theme: 'dark', syncPreferences: { appearance: true }, syncPreferencesUpdatedAt: { appearance: '2026-04-05T00:00:00.000Z' },
            } as AppData['settings'];
            const revisions = (rows: readonly { id: string; rev?: number }[] = []) => Object.fromEntries(rows.map((row) => [row.id, row.rev]));

            const openMac = async (library: AppData) => {
                localStorage.clear();
                const { SyncService, state } = await openLibrary('iCloud');
                const { __syncServiceTestUtils } = await syncServiceModulePromise;
                const real = await vi.importActual<typeof import('./cloudkit-sync')>('./cloudkit-sync');
                const cloud: Record<string, CloudRow[]> = {};
                const changes: { recordType: string; id: string }[] = [];
                const commands: string[] = [];
                setNativeInvokeTransport((async (command: string, args: Record<string, string> & { recordIds: string[] }) => {
                    commands.push(command);
                    const stored = cloud[args?.recordType] ?? [];
                    if (command === 'cloudkit_fetch_all_records') return structuredClone(stored);
                    if (command === 'cloudkit_fetch_changes') {
                        const records: Record<string, CloudRow[]> = {};
                        const deletedIDs: Record<string, string[]> = {};
                        const unread = new Map(changes.slice(Number(args.changeToken ?? 0)).map((entry) => [`${entry.recordType}/${entry.id}`, entry]));
                        for (const { recordType, id } of unread.values()) {
                            const row = cloud[recordType]?.find((candidate) => candidate.id === id);
                            if (row) (records[recordType] ??= []).push(structuredClone(row));
                            else (deletedIDs[recordType] ??= []).push(id);
                        }
                        return { records, deletedIDs, changeToken: String(changes.length) };
                    }
                    if (command === 'cloudkit_save_records') {
                        const rows = JSON.parse(args.recordsJson) as CloudRow[];
                        cloud[args.recordType] = [...stored.filter((row) => !rows.some((saved) => saved.id === row.id)), ...rows];
                        changes.push(...rows.map(({ id }) => ({ recordType: args.recordType, id })));
                        return { conflictIDs: [], savedCount: rows.length };
                    }
                    if (command === 'cloudkit_delete_records') {
                        cloud[args.recordType] = stored.filter((row) => !args.recordIds.includes(row.id));
                        changes.push(...args.recordIds.map((id) => ({ recordType: args.recordType, id })));
                    }
                    return null;
                }) as Parameters<typeof setNativeInvokeTransport>[0]);
                __syncServiceTestUtils.setDependenciesForTests({
                    readRemoteCloudKit: real.readRemoteCloudKit,
                    writeRemoteCloudKit: real.writeRemoteCloudKit,
                    commitCloudKitChangeToken: real.commitCloudKitChangeToken,
                });
                const sync = async () => {
                    commands.length = 0;
                    expect(await SyncService.performSync()).toMatchObject({ success: true });
                    return { commands: [...commands], fullReads: commands.filter((command) => command === 'cloudkit_fetch_all_records').length / 6 };
                };
                replaceDatabase(state, library);
                for (let count = 0; count < 3; count += 1) await sync();
                return { state, cloud, sync };
            };

            it.each([
                ['is empty', { ...libraryAt(5, []), settings: {} }],
                ['is an older copy', libraryAt(2)],
            ])('brings all tasks and the settings back when the database %s, before anything goes up', async (_situation, replacement) => {
                const { state, cloud, sync } = await openMac({ ...libraryAt(5), settings: DARK });
                expect(cloud.MindwtrSettings).toHaveLength(1);
                replaceDatabase(state, replacement);

                const { commands, fullReads } = await sync();

                expect(fullReads).toBe(1);
                const firstUpload = commands.findIndex((command) => command === 'cloudkit_save_records' || command === 'cloudkit_delete_records');
                if (firstUpload >= 0) expect(firstUpload).toBeGreaterThan(commands.lastIndexOf('cloudkit_fetch_all_records'));
                expect(revisions(state.local.tasks)).toEqual({ a: 5, b: 5 });
                expect(revisions(cloud.MindwtrTask)).toEqual({ a: 5, b: 5 });
                expect(state.local.settings.theme).toBe('dark');
                expect(cloud.MindwtrSettings[0].payload).toMatchObject({ theme: 'dark' });
                expect((await sync()).fullReads).toBe(0);
            });

            it('reads nothing again for ten edits', async () => {
                const { state, cloud, sync } = await openMac(libraryAt(5));
                for (let edit = 1; edit <= 10; edit += 1) {
                    const [first, second] = libraryAt(5).tasks;
                    replaceDatabase(state, { ...state.local, tasks: [{ ...first, rev: 5 + edit, updatedAt: `2026-04-06T00:00:${10 + edit}.000Z` }, second] });
                    expect((await sync()).fullReads).toBe(0);
                }
                expect(revisions(cloud.MindwtrTask)).toEqual({ a: 15, b: 5 });
            });

            it('reads everything once because of a purge, and once more after its own delete', async () => {
                const deletedAt = '2026-04-04T00:00:00.000Z';
                const [task] = libraryAt(5).tasks;
                const purged = { ...task, id: 'x', rev: 4, updatedAt: deletedAt, deletedAt, purgedAt: deletedAt };
                vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-04-10T00:00:00.000Z') });
                onTestFinished(() => { vi.useRealTimers(); });
                const { state, cloud, sync } = await openMac({ ...libraryAt(5), tasks: [task, purged] });
                expect(revisions(cloud.MindwtrTask)).toHaveProperty('x');
                vi.setSystemTime(new Date('2026-08-01T00:00:00.000Z'));
                replaceDatabase(state, { ...state.local, tasks: state.local.tasks.filter((row) => row.id !== 'x') });

                const reads: number[] = [];
                for (let count = 0; count < 4; count += 1) reads.push((await sync()).fullReads);

                expect(reads).toEqual([1, 0, 1, 0]);
                expect(revisions(cloud.MindwtrTask)).toEqual({ a: 5 });
            });
        });

        it.each(['WebDAV', 'Dropbox'] as const)('uploads each %s edit without a download while the app runs, also after a start without edits', async (service) => {
            const { SyncService, state } = await openSyncedLibrary(service);
            await restartApp(SyncService);

            expect(await SyncService.performSync()).toMatchObject({ skipped: 'unchanged' });
            addTaskHere();
            expect(await SyncService.performSync()).toMatchObject({ success: true });

            expect(state.reads).toBe(0);
            expect(state.uploads).toBe(1);
            expect(serverTitles(state)).toEqual(['Task', ...NEWEST]);
        });

        it.each([
            { service: 'WebDAV' as const, reading: 'fails' },
            { service: 'WebDAV' as const, reading: 'finds no tasks' },
            { service: 'self-hosted' as const, reading: 'fails' },
            { service: 'self-hosted' as const, reading: 'finds no tasks' },
        ])('sends nothing to $service while the database here is damaged and reading it $reading', async ({ service, reading }) => {
            const { SyncService, state } = await openLibrary(service);
            const empty: AppData = { tasks: [], projects: [], sections: [], areas: [], people: [], settings: {} };
            const onServer = { ...empty, tasks: [{ ...localData.tasks[0], id: 'server-task', attachments: undefined }] };
            state.local = empty;
            state.remote = structuredClone(onServer);
            storeStateRef.current = { ...storeStateRef.current, _allTasks: [], settings: {}, lastDataChangeAt: 0 };
            const answer = invokeMock.getMockImplementation()!;
            invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
                if (command === 'save_data' || command === 'create_data_snapshot' || (command === 'get_data' && reading === 'fails')) {
                    throw new Error('file is not a database');
                }
                return answer(command, args);
            });

            await SyncService.performSync();
            await SyncService.performSync({ manual: true });
            addTaskHere();
            await SyncService.performSync();
            const result = await SyncService.performSync({ manual: true });

            expect(result.success).toBe(false);
            expect(state.uploads).toBe(0);
            expect(state.remote).toEqual(onServer);
        });

        it.each(SERVICES)('sends the %s delete again at once', async (service) => {
            const { SyncService, state, pending } = await openLibrary(service);

            await SyncService.cleanupAttachmentsNow();

            expect(state.deletes).toHaveLength(1);
            expect(state.deletes[0]).toContain('att-1');
            expect(pending()).toBeUndefined();
        });

        it.each(SERVICES)('sends the %s delete again when the sync finds nothing to change', async (service) => {
            const { SyncService, state, pending } = await openLibrary(service);
            await SyncService.performSync({ manual: true });
            expect(state.deletes).toEqual([]);
            state.uploads = 0;

            await SyncService.cleanupAttachmentsNow();

            expect(state.uploads).toBe(0);
            expect(state.deletes).toHaveLength(1);
            expect(pending()).toBeUndefined();
        });

        it.each(SERVICES)('leaves the %s delete for later in an ordinary sync', async (service) => {
            const { SyncService, state, pending } = await openLibrary(service);

            for (const options of [{}, { manual: true }]) {
                expect(await SyncService.performSync(options)).toMatchObject({ success: true });
            }

            expect(state.deletes).toEqual([]);
            expect(pending()).toMatchObject([{ attempts: 1 }]);
        });

        it.each(SERVICES)('reports an error when the %s delete fails again, and does not use up one of its tries', async (service) => {
            const { SyncService, state, pending } = await openLibrary(service);
            state.deleteFails = true;

            await expect(SyncService.cleanupAttachmentsNow()).rejects.toThrow(/^Attachment cleanup operation failed/);
            await SyncService.waitForSyncIdle(1_000);

            expect(state.deletes).toHaveLength(1);
            expect(pending()).toMatchObject([{ attempts: 1 }]);
        });

        it.each(SERVICES)('sends a %s delete that was never tried', async (service) => {
            const { SyncService, state, pending } = await openLibrary(service);
            const [{ cloudKey }] = pending()!;
            state.local.settings.attachments!.pendingRemoteDeletes = [{ cloudKey }];
            storeStateRef.current.settings = structuredClone(state.local.settings);

            await SyncService.cleanupAttachmentsNow();

            expect(state.deletes).toHaveLength(1);
            expect(pending()).toBeUndefined();
        });

        it.each(SERVICES)('removes unused local files when no %s delete waits', async (service) => {
            const { SyncService, state } = await openLibrary(service);
            const [task] = state.local.tasks;
            const strandedDownload = `mindwtr-download-${Date.now() - 30 * 24 * 60 * 60 * 1000}-abc123`;
            delete state.local.settings.attachments!.pendingRemoteDeletes;
            state.local.tasks = [{ ...task, attachments: [{
                id: 'att-1', kind: 'file', title: 'doc.txt', uri: '/data/mindwtr/attachments/att-1.txt',
                createdAt: task.createdAt, updatedAt: task.createdAt,
            }] }];
            storeStateRef.current = {
                ...storeStateRef.current, _allTasks: structuredClone(state.local.tasks), settings: structuredClone(state.local.settings),
            };
            const removed: unknown[] = [];
            vi.stubGlobal('__TAURI_INTERNALS__', {});
            setNativeInvokeTransport(async <T,>(command: string, args?: Record<string, unknown>): Promise<T> => {
                if (command === 'remove_unreferenced_managed_attachment') removed.push(args!.path);
                return (command === 'remove_unreferenced_managed_attachment' ? true : null) as T;
            });
            fsMocks.exists.mockResolvedValue(true);
            fsMocks.readDir.mockResolvedValue([{ name: strandedDownload, isFile: true }]);
            fsMocks.stat.mockResolvedValue({ mtime: new Date(0), size: 1 });

            await SyncService.cleanupAttachmentsNow();

            expect(removed).toEqual(['/data/mindwtr/attachments/att-1.txt']);
            expect(fsMocks.remove).toHaveBeenCalledWith(`/data/mindwtr/attachments/${strandedDownload}`);
            expect(state.deletes).toEqual([]);
        });

        it('still sends the delete after twelve presses that failed', async () => {
            const { SyncService, state, pending } = await openLibrary('self-hosted');
            state.deleteFails = true;
            for (let press = 1; press <= 12; press += 1) {
                await expect(SyncService.cleanupAttachmentsNow()).rejects.toThrow(/^Attachment cleanup operation failed/);
                expect(pending()).toMatchObject([{ attempts: 1 }]);
            }
            state.deleteFails = false;

            await SyncService.cleanupAttachmentsNow();

            expect(state.deletes).toHaveLength(13);
            expect(pending()).toBeUndefined();
        });

        it('counts a failed try of an ordinary sync', async () => {
            const { SyncService, state, pending } = await openLibrary('self-hosted');
            state.deleteFails = true;
            state.local.settings.attachments!.lastCleanupAt = '2026-01-01T00:00:00.000Z';
            storeStateRef.current.settings = structuredClone(state.local.settings);

            await SyncService.performSync({ manual: true });

            expect(state.deletes).toHaveLength(1);
            expect(pending()).toMatchObject([{ attempts: 2 }]);
        });

        it('tries the failed delete once when the user edits a task right after it', async () => {
            const { SyncService, state, pending } = await openLibrary('self-hosted');
            state.deleteFails = true;
            const stopWatching = SyncService.subscribeSyncStatus(({ step }) => {
                if (step !== 'refresh' || state.deletes.length !== 1) return;
                stopWatching();
                addTaskHere();
            });
            const performSync = vi.spyOn(SyncService, 'performSync');

            await expect(SyncService.cleanupAttachmentsNow()).rejects.toThrow(/^Attachment cleanup operation failed/);
            expect(await SyncService.waitForSyncIdle(5_000)).toBe(true);

            await expect(performSync.mock.results[0].value).resolves.toMatchObject({ skipped: 'requeued' });
            expect(state.deletes).toHaveLength(1);
            expect(pending()).toMatchObject([{ attempts: 1 }]);
        });

        it('sends the delete when an ordinary sync takes the place of the waiting button sync', async () => {
            const { SyncService, state, pending } = await openLibrary('self-hosted');
            let pressed: Promise<void> | undefined;
            let ordinary: Promise<unknown> | undefined;
            const buttonQueued = new Promise<void>((resolve) => {
                state.onRemoteRead = () => {
                    pressed = SyncService.cleanupAttachmentsNow();
                    void vi.waitFor(() => expect(SyncService.getSyncStatus().queued).toBe(true)).then(() => {
                        ordinary = SyncService.performSync({ manual: true });
                        resolve();
                    });
                };
            });
            const readJson = invokeMock.getMockImplementation()!;
            invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
                const answer = await readJson(command, args);
                if (command === 'cloud_get_json') await buttonQueued;
                return answer;
            });

            await SyncService.performSync();
            await Promise.all([pressed, ordinary]);

            expect(state.deletes).toHaveLength(1);
            expect(pending()).toBeUndefined();
        });

        it('sends the delete when the user edits a task while the button syncs', async () => {
            const { SyncService, state, pending } = await openLibrary('self-hosted');
            state.onRemoteRead = () => {
                addTaskHere();
            };

            await SyncService.cleanupAttachmentsNow();

            expect(state.deletes).toHaveLength(1);
            expect(pending()).toBeUndefined();
        });

        describe.each(['self-hosted', 'iCloud'] as const)('when another device edits the deleted task during the %s upload', (service) => {
            const openWithEditDuringUpload = async () => {
                const library = await openLibrary(service);
                const { state } = library;
                const cloudKey = state.local.settings.attachments!.pendingRemoteDeletes![0].cloudKey;
                const [deletedTask] = state.local.tasks;
                const liveTask = (patch: Partial<AppData['tasks'][number]>): AppData => ({
                    ...structuredClone(state.local), settings: {},
                    tasks: [{
                        ...deletedTask, title: 'Task', deletedAt: undefined, purgedAt: undefined, revBy: 'other-device',
                        attachments: [{
                            id: 'att-1', kind: 'file', title: 'doc.txt', uri: '', cloudKey,
                            createdAt: deletedTask.createdAt, updatedAt: deletedTask.createdAt,
                        }],
                        ...patch,
                    }],
                });
                state.remote = liveTask({ rev: 1 });
                const edited = liveTask({ rev: 5, title: 'Edited elsewhere', updatedAt: new Date().toISOString() });
                if (service === 'iCloud') {
                    writeRemoteCloudKitMock.mockImplementationOnce(async () => {
                        state.remote = edited;
                        return { remoteHasUnreadChanges: true };
                    });
                } else {
                    const answer = invokeMock.getMockImplementation()!;
                    let metEdit = false;
                    invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
                        if (command !== 'cloud_put_json' || metEdit) return answer(command, args);
                        metEdit = true;
                        state.remote = edited;
                        return { serverMergedRemoteData: true };
                    });
                }
                return { ...library, cloudKey };
            };
            const expectTaskBackWithItsFile = (library: Awaited<ReturnType<typeof openWithEditDuringUpload>>) => {
                const { state, pending, cloudKey } = library;
                expect(state.deletes).toEqual([]);
                expect(state.local.tasks[0]).toMatchObject({ title: 'Edited elsewhere', attachments: [{ cloudKey }] });
                expect(state.local.tasks[0].deletedAt).toBeUndefined();
                expect(state.local.tasks[0].purgedAt).toBeUndefined();
                expect(pending()).toBeUndefined();
            };

            it('Run cleanup syncs again and keeps the file', async () => {
                const library = await openWithEditDuringUpload();

                await library.SyncService.cleanupAttachmentsNow();

                expectTaskBackWithItsFile(library);
            });

            it('an ordinary sync leaves the delete for the next sync, which keeps the file', async () => {
                const library = await openWithEditDuringUpload();
                const { SyncService, state, pending } = library;
                state.local.settings.attachments!.lastCleanupAt = '2026-01-01T00:00:00.000Z';
                storeStateRef.current.settings = structuredClone(state.local.settings);

                await SyncService.performSync({ manual: true });
                await SyncService.waitForSyncIdle(5_000);
                expect(state.deletes).toEqual([]);
                expect(pending()).toHaveLength(1);

                await SyncService.performSync({ manual: true });
                expectTaskBackWithItsFile(library);
            });
        });

        it('reports an error when the sync ends before the cleanup', async () => {
            const { SyncService } = await openLibrary('self-hosted');
            const performSync = vi.spyOn(SyncService, 'performSync');

            for (const skipped of ['remoteFenceBusy', 'fileSyncLockBusy', 'offline', 'disabled'] as const) {
                performSync.mockClear().mockResolvedValue({ success: true, skipped });
                await expect(SyncService.cleanupAttachmentsNow()).rejects.toThrow('Attachment cleanup sync failed');
                expect(performSync).toHaveBeenCalledTimes(1);
            }
            performSync.mockClear().mockResolvedValue({ success: true, skipped: 'requeued' });
            await expect(SyncService.cleanupAttachmentsNow()).rejects.toThrow('Attachment cleanup sync failed');
            expect(performSync).toHaveBeenCalledTimes(3);
        });
    });

    describe('a device that encrypts, at a Dropbox folder whose encrypted library was replaced', () => {
        const PARAMS = { mKib: 8, t: 1, p: 1 };
        const TITLE = 'made-up private title';
        const OWN_SALT = '07'.repeat(16);

        const openDevice = async (keyIsAvailable = true, attachments?: Attachment[]) => {
            const { SyncService, __syncServiceTestUtils } = await syncServiceModulePromise;
            const own = await deriveSyncKeyMaterial('made-up passphrase', new Uint8Array(16).fill(7), PARAMS);
            const other = await deriveSyncKeyMaterial('another passphrase', new Uint8Array(16).fill(9), PARAMS);
            const files = new Map<string, Uint8Array>();
            const uploads: { path: string; text: string; bytes: Uint8Array }[] = [];
            const native = { state: 'enabled', holdsKey: undefined as boolean | undefined, keyIsStored: true, storeError: '' };
            clearSyncEncryptionMaterialCache();
            const holdsKey = () => native.state !== 'off' && (native.state !== 'remote-encrypted-no-key' || native.holdsKey === true);
            setNativeInvokeTransport(async <T,>(command: string): Promise<T> => {
                if (command === 'get_sync_encryption_status') {
                    return { ...native, kdfParams: PARAMS, hasKey: holdsKey() && keyIsAvailable } as T;
                }
                if (command === 'get_sync_encryption_key_material') {
                    return (holdsKey() && keyIsAvailable
                        ? { key: btoa(String.fromCharCode(...own.key)), salt: OWN_SALT, kdfParams: PARAMS } : null) as T;
                }
                if (command === 'derive_sync_encryption_key') return { key: btoa(String.fromCharCode(...own.key)) } as T;
                if (command === 'set_sync_encryption_key_material') native.state = 'enabled';
                if (command === 'clear_sync_encryption_key_material') native.state = 'off';
                if (command === 'mark_sync_encryption_remote_discovered') Object.assign(native, { state: 'remote-encrypted-no-key', holdsKey: true });
                if (command === 'mark_sync_encryption_remote_plaintext' && native.storeError) throw native.storeError;
                if (command === 'mark_sync_encryption_remote_plaintext' && native.keyIsStored) Object.assign(native, { state: 'remote-plaintext', holdsKey: undefined });
                return null as T;
            });
            vi.stubGlobal('__TAURI_INTERNALS__', {});
            let local = { ...structuredClone(localData), tasks: [{ ...localData.tasks[0], title: TITLE, attachments }] } as AppData;
            storeStateRef.current = { ...storeStateRef.current, _allTasks: structuredClone(local.tasks) };
            invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
                if (command === 'get_sync_backend') return 'cloud';
                if (command === 'get_sync_cloud_provider') return 'dropbox';
                if (command === 'get_dropbox_access_token') return 'dropbox-token';
                if (command === 'create_data_snapshot') return undefined;
                if (command === 'get_data') return structuredClone(local);
                if (command === 'save_data') { local = structuredClone(args!.data as AppData); return undefined; }
                throw new Error(`Unexpected command: ${command}`);
            });
            vi.spyOn(SyncService, 'getDropboxAppKey').mockResolvedValue('dropbox-app-key');
            const notFound = () => new Response('{"error_summary":"path/not_found/","error":{".tag":"path","path":{".tag":"not_found"}}}', { status: 409 });
            const server = withRemoteMutationFence(async (input, init) => {
                const url = String(input);
                const arg = new Headers(init?.headers).get('Dropbox-API-Arg');
                const { path } = JSON.parse(arg ?? String(init?.body)) as { path: string };
                if (url.endsWith('/upload')) {
                    const bytes = new Uint8Array(await new Response(init!.body).arrayBuffer());
                    uploads.push({ path, text: new TextDecoder().decode(bytes), bytes });
                    files.set(path, bytes);
                    return new Response('{"rev":"next"}', { status: 200 });
                }
                const file = files.get(path);
                if (!file) return notFound();
                if (url.endsWith('/get_metadata')) return new Response('{".tag":"file","rev":"current"}');
                return new Response(file.slice(), { headers: { 'dropbox-api-result': '{"rev":"current"}' } });
            });
            __syncServiceTestUtils.setDependenciesForTests({ performSyncCycle, getTauriFetch: async () => server as unknown as typeof fetch });
            const seal = (material: typeof own) => encryptSyncArtifact(
                new TextEncoder().encode(JSON.stringify({ ...local, tasks: [] })), material, undefined, { kind: 'document' });
            return { SyncService, files, uploads, native, sealedByOther: () => seal(other) };
        };

        afterEach(() => {
            setNativeInvokeTransport(null);
            vi.unstubAllGlobals();
            vi.restoreAllMocks();
        });

        it('uploads only encrypted data when Sync now runs after the replaced library is gone', async () => {
            const { SyncService, files, uploads, native, sealedByOther } = await openDevice();
            files.set('/data.json.enc', await sealedByOther());
            expect(await SyncService.performSync({ manual: true })).toMatchObject({ success: false });
            expect(native.state).toBe('remote-encrypted-no-key');

            files.clear();
            await SyncService.performSync({ manual: true });

            expect(uploads.filter(({ text }) => text.includes(TITLE))).toEqual([]);
            expect(uploads.map(({ path }) => path)).toEqual(['/data.json.enc']);
        });

        it.each([true, false])('after an earlier version locked it, Sync now asks for a choice only when its key is still stored (%s)', async (keyIsStored) => {
            const { SyncService, uploads, native } = await openDevice();
            Object.assign(native, { state: 'remote-encrypted-no-key', keyIsStored });

            const result = await SyncService.performSync({ manual: true });

            expect(uploads.map(({ path }) => path)).toEqual(keyIsStored ? [] : ['/data.json']);
            expect(result.success).toBe(!keyIsStored);
            expect(native.state).toBe(keyIsStored ? 'remote-plaintext' : 'remote-encrypted-no-key');
        });

        it('after an earlier version locked it, Sync now stops with the error of the password store and sends nothing', async () => {
            const { SyncService, uploads, native } = await openDevice();
            const storeError = 'The system password store did not answer. Nothing was saved. Unlock it and try again.';
            Object.assign(native, { state: 'remote-encrypted-no-key', storeError });

            const result = await SyncService.performSync({ manual: true });

            expect(uploads).toEqual([]);
            expect(result).toMatchObject({ success: false, error: expect.stringContaining(storeError) });
            expect(native.state).toBe('remote-encrypted-no-key');
        });

        it.each([
            ['encrypt this location', 'encrypted', '/data.json.enc'],
            ['turn encryption off here', 'plaintext', '/data.json'],
        ] as const)('after an earlier version locked it, "%s" uploads the waiting attachment once, as %s', async (answer, kind, document) => {
            fsMocks.stat.mockResolvedValue({ mtime: new Date('2026-01-01T00:00:00.000Z'), size: 3 });
            const { SyncService, uploads, native } = await openDevice(true, structuredClone(localData.tasks[0].attachments));
            native.state = 'remote-encrypted-no-key';
            await SyncService.performSync({ manual: true });
            expect({ state: native.state, uploads }).toEqual({ state: 'remote-plaintext', uploads: [] });

            await (answer === 'encrypt this location' ? SyncService.enableSyncEncryption('new passphrase') : SyncService.disableSyncEncryption());
            vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 10 * 60_000 });
            onTestFinished(() => { vi.useRealTimers(); });
            await SyncService.performSync({ manual: true });
            await SyncService.performSync({ manual: true });

            const kinds = uploads.filter(({ path }) => path.startsWith('/attachments/')).map(({ bytes }) => inspectSyncArtifact(bytes).kind);
            expect(kinds).toEqual([kind]);
            expect([...new Set(uploads.map(({ path }) => path).filter((path) => !path.startsWith('/attachments/')))]).toEqual([document]);
        });

        it('uploads nothing while its key store does not answer', async () => {
            const { SyncService, uploads } = await openDevice(false);

            expect(await SyncService.performSync({ manual: true })).toMatchObject({ success: false });

            expect(uploads).toEqual([]);
        });
    });

    describe('a readable attachment on a computer that an earlier version locked', () => {
        const BACKENDS = ['File', 'WebDAV', 'Dropbox', 'self-hosted'] as const;
        const LIBRARIES = ['missing', 'readable', 'readable and unchanged'] as const;

        afterEach(() => {
            setNativeInvokeTransport(null);
            vi.unstubAllGlobals();
            vi.restoreAllMocks();
        });

        const syncOnce = async (
            backend: typeof BACKENDS[number],
            library: typeof LIBRARIES[number] | 'encrypted',
            startState: 'off' | 'remote-encrypted-no-key' | 'remote-plaintext',
            { keyIsStored = true, attachmentWaits = true, answer }: { keyIsStored?: boolean; attachmentWaits?: boolean; answer?: 'enabled' | 'off' } = {},
        ) => {
            const { SyncService, __syncServiceTestUtils } = await syncServiceModulePromise;
            clearSyncEncryptionMaterialCache();
            const native = { state: startState as string };
            const discoveredScopeLabel = syncEncryptionScopeLabel(buildSyncLocationScope({
                backend: ({ File: 'file', WebDAV: 'webdav', Dropbox: 'cloud', 'self-hosted': 'cloud' } as const)[backend],
                syncPath: '/sync/data.json', webdavUrl: 'https://dav.example.com/data.json', webdavUsername: 'user',
                cloudProvider: backend === 'Dropbox' ? 'dropbox' : 'selfhosted', cloudUrl: 'https://sync.example.com',
            }));
            const attachmentUploads: string[] = [];
            const documentUploads: string[] = [];
            let local = structuredClone(localData);
            if (!attachmentWaits) local.tasks[0].attachments = undefined;
            if (!keyIsStored) local.tasks[0].attachments![0].cloudKey = 'attachments/att-1.txt';
            let remote: AppData | null = library === 'missing' || library === 'encrypted' ? null
                : library === 'readable' ? { ...structuredClone(localData), tasks: [{ ...localData.tasks[0], id: 'other', attachments: undefined }] }
                    : structuredClone(localData);
            const writeDocument = (data: AppData) => {
                if (keyIsStored && native.state !== 'off' && native.state !== 'enabled') {
                    native.state = 'remote-plaintext';
                    throw new Error('SYNC_ENCRYPTION_REMOTE_PLAINTEXT');
                }
                documentUploads.push(backend);
                remote = structuredClone(data);
                return true;
            };
            vi.stubGlobal('__TAURI_INTERNALS__', {});
            setNativeInvokeTransport(async <T,>(command: string): Promise<T> => {
                if (command === 'get_sync_encryption_status') return { ...native, hasKey: false, ...(native.state === 'off' ? {} : { discoveredScopeLabel }) } as T;
                if (command === 'get_sync_encryption_key_material' && keyIsStored && native.state !== 'off') {
                    return { key: btoa('k'.repeat(32)), ...(native.state === 'enabled' ? { salt: '07'.repeat(16), kdfParams: { mKib: 8, t: 1, p: 1 } } : {}) } as T;
                }
                if (command === 'mark_sync_encryption_remote_plaintext' && keyIsStored) native.state = 'remote-plaintext';
                return null as T;
            });
            fsMocks.stat.mockResolvedValue({ mtime: new Date('2026-01-01T00:00:00.000Z'), size: 3 });
            const recordAttachment = (bytes: Uint8Array) => {
                attachmentUploads.push(inspectSyncArtifact(bytes).kind === 'plaintext' ? backend : `${backend}, encrypted`);
            };
            const openLocalFile = fsMocks.open.getMockImplementation()!;
            let scratch = new Uint8Array();
            fsMocks.open.mockImplementation(async (path: string, options?: { write?: boolean }) => options?.write
                ? { write: async (bytes: Uint8Array) => { scratch = bytes.slice(); return bytes.byteLength; }, close: async () => undefined }
                : openLocalFile(path, options));
            syncFsMocks.publishAttachmentGeneration.mockImplementation(async () => {
                recordAttachment(scratch);
                return { status: 'published' };
            });
            const refuseEncryptedLibrary = () => {
                if (library === 'encrypted') throw new Error(`SYNC_ENCRYPTION_REMOTE_ENCRYPTED:${'09'.repeat(16)}:8:1:1`);
            };
            invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
                if (command === 'get_sync_backend') return { File: 'file', WebDAV: 'webdav', Dropbox: 'cloud', 'self-hosted': 'cloud' }[backend];
                if (command === 'get_sync_path') return '/sync/data.json';
                if (command === 'get_sync_cloud_provider') return backend === 'Dropbox' ? 'dropbox' : 'selfhosted';
                if (command === 'get_cloud_config') return { url: 'https://sync.example.com', token: 'cloud-token', allowInsecureHttp: false };
                if (command === 'get_webdav_config') {
                    return { url: 'https://dav.example.com/data.json', username: 'user', password: 'made-up', hasPassword: true, allowInsecureHttp: false };
                }
                if (command === 'get_dropbox_access_token') return 'dropbox-token';
                if (command === 'create_data_snapshot') return undefined;
                if (command === 'get_data') return structuredClone(local);
                if (command === 'save_data') { local = structuredClone(args!.data as AppData); return undefined; }
                if (command === 'cloud_get_json') return structuredClone(remote);
                if (command === 'read_sync_file_versioned') {
                    refuseEncryptedLibrary();
                    return { data: structuredClone(remote), fingerprint: 'file:v1:sha256=data-v1', source: 'primary', needsRepair: false };
                }
                if (command === 'webdav_get_json') refuseEncryptedLibrary();
                if (command === 'webdav_get_json') return { data: structuredClone(remote), exists: remote !== null, strongEtag: remote && '"data-v1"' };
                if (command === 'cloud_put_json' || command === 'webdav_put_json' || command === 'write_sync_file') return writeDocument(args!.data as AppData);
                throw new Error(`Unexpected command: ${command}`);
            });
            rememberWebdavCapabilityProof({ url: 'https://dav.example.com/data.json', username: 'user', allowInsecureHttp: false });
            vi.spyOn(SyncService, 'getDropboxAppKey').mockResolvedValue('dropbox-app-key');
            const sealedByOther = await encryptSyncArtifact(new TextEncoder().encode('{}'),
                await deriveSyncKeyMaterial('another passphrase', new Uint8Array(16).fill(9), { mKib: 8, t: 1, p: 1 }), undefined, { kind: 'document' });
            const notFound = () => buildResponse(409, '{"error_summary":"path/not_found/","error":{".tag":"path","path":{".tag":"not_found"}}}');
            const server = withRemoteMutationFence(async (input, init) => {
                const url = String(input);
                const method = init?.method ?? 'GET';
                const target = url + (new Headers(init?.headers).get('Dropbox-API-Arg') ?? '');
                const uploads = method === 'PUT' || url.endsWith('/files/upload');
                if (uploads && target.includes('attachments/')) {
                    recordAttachment(new Uint8Array(init!.body as ArrayBuffer));
                    return buildResponse(200, '{"rev":"file-v1"}', { etag: '"file-v1"' });
                }
                if (uploads) {
                    documentUploads.push(backend);
                    return buildResponse(200, '{"rev":"data-v2"}', { etag: '"data-v2"' });
                }
                if (url.endsWith('/files/download') && remote && !target.includes('.enc')) {
                    return buildResponse(200, JSON.stringify(remote), { 'dropbox-api-result': '{"rev":"data-v1"}' });
                }
                if (library === 'encrypted' && url.endsWith('/files/download') && target.includes('.enc')) return new Response(sealedByOther.slice(), { headers: { 'dropbox-api-result': '{"rev":"data-v1"}' } });
                if (url.includes('dropboxapi.com')) return notFound();
                return buildResponse(method === 'MKCOL' ? 201 : 404, '');
            });
            __syncServiceTestUtils.setDependenciesForTests({ performSyncCycle, getTauriFetch: async () => server as unknown as typeof fetch });

            const { error } = await SyncService.performSync({ manual: true });
            const afterFirstSync = { state: native.state, error };
            await SyncService.performSync({ manual: true });
            if (answer) {
                native.state = answer;
                clearSyncEncryptionMaterialCache();
                vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 10 * 60_000 });
                onTestFinished(() => { vi.useRealTimers(); });
                await SyncService.performSync({ manual: true });
                await SyncService.performSync({ manual: true });
            }
            return { attachmentUploads, documentUploads, afterFirstSync };
        };

        describe.each(BACKENDS)('on %s', (backend) => {
            it.each(LIBRARIES)('is never uploaded when the library there is %s', async (library) => {
                expect(await syncOnce(backend, library, 'remote-encrypted-no-key')).toMatchObject({ attachmentUploads: [], documentUploads: [] });
            });

            it.each(LIBRARIES)('is never uploaded while the computer waits for a choice and the library there is %s', async (library) => {
                expect(await syncOnce(backend, library, 'remote-plaintext')).toMatchObject({ attachmentUploads: [], documentUploads: [] });
            });

            it('is never uploaded again when the server lost it and the stored secret is gone', async () => {
                expect((await syncOnce(backend, 'missing', 'remote-encrypted-no-key', { keyIsStored: false })).attachmentUploads).toEqual([]);
            });

            it.each(LIBRARIES)('is uploaded without encryption when the library there is %s', async (library) => {
                expect((await syncOnce(backend, library, 'off')).attachmentUploads).toEqual([backend]);
            });

            it('is uploaded again without encryption when the server lost it', async () => {
                expect((await syncOnce(backend, 'missing', 'off', { keyIsStored: false })).attachmentUploads).toContain(backend);
            });
        });

        describe.each(['File', 'WebDAV', 'Dropbox'] as const)('on %s, where the person can choose', (backend) => {
            it.each([true, false])('the first sync asks how to continue, also when an attachment waits (%s)', async (attachmentWaits) => {
                for (const library of LIBRARIES) {
                    const { afterFirstSync } = await syncOnce(backend, library, 'remote-encrypted-no-key', { attachmentWaits });
                    expect(afterFirstSync, library).toEqual({ state: 'remote-plaintext', error: expect.stringMatching(/SYNC_ENCRYPTION_REMOTE_PLAINTEXT|no longer encrypted/) });
                }
            });

            it.each([true, false])('no question comes while the library is encrypted by another device (attachment waits: %s)', async (attachmentWaits) => {
                const { attachmentUploads, afterFirstSync } = await syncOnce(backend, 'encrypted', 'remote-encrypted-no-key', { attachmentWaits });
                expect(afterFirstSync).toMatchObject({ state: 'remote-encrypted-no-key', error: expect.stringContaining('SYNC_ENCRYPTION_REMOTE_ENCRYPTED') });
                expect(attachmentUploads).toEqual([]);
            });

            it.each([['enabled', `${backend}, encrypted`], ['off', backend]] as const)('the answer "%s" uploads the attachment once, as %s', async (answer, upload) => {
                const { attachmentUploads } = await syncOnce(backend, 'missing', 'remote-encrypted-no-key', { answer });
                expect(attachmentUploads).toEqual([upload]);
            });
        });
    });
});
