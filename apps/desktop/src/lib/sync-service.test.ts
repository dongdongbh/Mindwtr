import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    acquireWorkspaceTransitionLock,
    runAfterStoreWriteLock,
    runDataTransferTransactionWithoutSnapshot,
    runSerializedSyncDocumentOperation,
    runStoreCommand,
    findPendingAttachmentUploads,
    mergeAppData,
    SyncFileLockBusyError,
    SyncRemoteWriteConflict,
    useTaskStore,
    isNeverUploadedAttachmentRefusedHere,
    recordNeverUploadedAttachmentRefusal,
    CLOUDKIT_WRITE_BASELINE_STORAGE_KEY,
    loadTranslations,
    type AppData,
    type Attachment,
} from '@mindwtr/core';
import { DropboxUnauthorizedError } from './dropbox-sync';
import {
    fallbackHashString,
    getFileSyncDir,
    hashString,
    normalizeSyncBackend,
    type SyncBackend,
} from './sync-service-utils';
import {
    CLOUD_ALLOW_INSECURE_HTTP_KEY,
    CLOUD_PROVIDER_KEY,
    CLOUD_REMEMBER_TOKEN_KEY,
    CLOUD_TOKEN_KEY,
    CLOUD_URL_KEY,
    SYNC_BACKEND_KEY,
    WEBDAV_ALLOW_INSECURE_HTTP_KEY,
    WEBDAV_ALLOW_WEAK_FINGERPRINT_KEY,
    WEBDAV_PASSWORD_KEY,
    WEBDAV_URL_KEY,
    WEBDAV_USERNAME_KEY,
    clearSyncPath,
    writeCloudConfig,
    writeCloudProvider,
    writeDropboxAppKey,
    writeSyncBackend,
    writeSyncPath,
    writeWebDavConfig,
} from './sync-service-config';
import { useUiStore } from '../store/ui-store';
import { WEBDAV_CAPABILITY_PROOF_STORAGE_KEY } from './webdav-capability-proof';

const markLocalWriteMock = vi.hoisted(() => vi.fn());
const markLocalSqliteWriteMock = vi.hoisted(() => vi.fn());


const MANAGED_ATTACHMENTS_DIR = '/app-data/mindwtr/attachments/';
vi.mock('./attachment-reference', async (importOriginal) => ({
    ...await importOriginal<typeof import('./attachment-reference')>(),
    loadManagedAttachmentsDirPrefix: vi.fn(async () => '/app-data/mindwtr/attachments/'),
}));


vi.mock('./sync-attachment-backends', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./sync-attachment-backends')>();
    return {
        ...actual,
        isAttachmentDownloadBackedOff: vi.fn(actual.isAttachmentDownloadBackedOff),
        getLocalAttachmentPresence: vi.fn(async () => 'confirmed-not-found' as const),
    };
});

import {
    clearAttachmentPresenceStamp,
    markAttachmentPresenceReconciled,
} from './attachment-presence-scope';
import { getLocalAttachmentPresence, isAttachmentDownloadBackedOff } from './sync-attachment-backends';
import { SyncService, __syncServiceTestUtils, externalSyncMergedMessage } from './sync-service';
import { createLocalDataWatcherController } from './local-data-watcher';

const waitForAssertion = async (assertion: () => void, maxAttempts = 200): Promise<void> => {
    let lastError: unknown = null;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        try {
            assertion();
            return;
        } catch (error) {
            lastError = error;
            await new Promise((resolve) => setTimeout(resolve, 0));
        }
    }
    throw lastError ?? new Error('Timed out waiting for expectation');
};

const ACTIVE_TRANSFER_EVENTS = [
    'transfer:flush',
    'transfer:read',
    'transfer:persist:start',
] as const;

const emptyAppData = (): AppData => ({
    tasks: [],
    projects: [],
    sections: [],
    areas: [],
    settings: {},
});

const startBlockedDataTransfer = async (events: string[], operation: string) => {
    const currentData = emptyAppData();
    let releaseTransfer!: () => void;
    const transferBarrier = new Promise<void>((resolve) => {
        releaseTransfer = resolve;
    });
    const transfer = runDataTransferTransactionWithoutSnapshot({
        operation,
        flushPendingSave: async () => {
            events.push('transfer:flush');
        },
        getCurrentChangeAt: () => 0,
        readCurrentData: async () => {
            events.push('transfer:read');
            return currentData;
        },
        apply: async (data) => ({ data, result: undefined }),
        persistData: async () => {
            events.push('transfer:persist:start');
            await transferBarrier;
            events.push('transfer:persist:end');
        },
        refreshData: async () => {
            events.push('transfer:refresh');
        },
    });
    await waitForAssertion(() => expect(events).toEqual(ACTIVE_TRANSFER_EVENTS));
    return { currentData, releaseTransfer, transfer };
};

const waitForResolutionToRemainBlocked = async (
    resolutionFlushStarted: Promise<void>,
): Promise<void> => {
    const resolutionState = await Promise.race([
        resolutionFlushStarted.then(() => 'started' as const),
        new Promise<'blocked'>((resolve) => setTimeout(() => resolve('blocked'), 0)),
    ]);
    expect(resolutionState).toBe('blocked');
};

const setPendingExternalSyncChangeForTests = () => {
    (SyncService as any).didMigrate = true;
    (SyncService as any).pendingExternalSyncChange = {
        path: '/tmp/mindwtr-sync.json',
        localHash: 'local-hash',
        incomingHash: 'incoming-hash',
    };
};

afterEach(async () => {
    __syncServiceTestUtils.resetDependenciesForTests();
    await SyncService.resetForTests();
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
});

describe('CloudKit write baseline across backend switches (#1667)', () => {
    it('forgets what iCloud last confirmed once another backend is saved, and keeps it while iCloud stays', async () => {
        localStorage.setItem(CLOUDKIT_WRITE_BASELINE_STORAGE_KEY, '{"v":1,"entries":{}}');
        await SyncService.noteSyncBackendPersisted('cloudkit');
        expect(localStorage.getItem(CLOUDKIT_WRITE_BASELINE_STORAGE_KEY)).not.toBeNull();

        await SyncService.noteSyncBackendPersisted('webdav');
        expect(localStorage.getItem(CLOUDKIT_WRITE_BASELINE_STORAGE_KEY)).toBeNull();
    });
});

describe('covered local snapshot', () => {
    const dataWithSettings = (settings: AppData['settings']): AppData => ({
        tasks: [],
        projects: [],
        sections: [],
        areas: [],
        people: [],
        settings,
    });

    it('rejects coverage when a device-local setting changed mid-cycle (#316)', () => {
        __syncServiceTestUtils.setDependenciesForTests({
            getStoreState: () => ({ lastDataChangeAt: 5 }) as any,
            getInMemoryAppDataSnapshot: () => dataWithSettings({ filters: { areaIds: ['area-2'] } }),
        });

        const covered = (SyncService as any).isCoveredLocalSnapshot(
            dataWithSettings({ filters: { areaIds: ['area-1'] } }),
        );

        expect(covered).toBe(false);
    });

    it('rejects coverage when the proxy changed mid-cycle', () => {
        __syncServiceTestUtils.setDependenciesForTests({
            getStoreState: () => ({ lastDataChangeAt: 5 }) as any,
            getInMemoryAppDataSnapshot: () => dataWithSettings({
                network: { proxyUrl: 'http://proxy-two.local:8080' },
            }),
        });

        const covered = (SyncService as any).isCoveredLocalSnapshot(
            dataWithSettings({ network: { proxyUrl: 'http://proxy-one.local:8080' } }),
        );

        expect(covered).toBe(false);
    });

    it('accepts coverage when the mid-cycle change left settings identical', () => {
        __syncServiceTestUtils.setDependenciesForTests({
            getStoreState: () => ({ lastDataChangeAt: 5 }) as any,
            getInMemoryAppDataSnapshot: () => dataWithSettings({ filters: { areaIds: ['area-1'] } }),
        });

        const covered = (SyncService as any).isCoveredLocalSnapshot(
            dataWithSettings({ filters: { areaIds: ['area-1'] }, lastSyncStatus: 'success' }),
        );

        expect(covered).toBe(true);
    });
});

describe('sync-service test utils', () => {
    it('serializes desktop sync document work with imports and restores', async () => {
        const events: string[] = [];
        let releaseTransfer!: () => void;
        const transferBarrier = new Promise<void>((resolve) => {
            releaseTransfer = resolve;
        });
        const transfer = runSerializedSyncDocumentOperation(async () => {
            events.push('transfer:start');
            await transferBarrier;
            events.push('transfer:end');
        });
        await waitForAssertion(() => expect(events).toEqual(['transfer:start']));

        const sync = __syncServiceTestUtils.runSyncDocumentExclusiveForTests(async () => {
            events.push('sync');
        });
        await Promise.resolve();
        expect(events).toEqual(['transfer:start']);

        releaseTransfer();
        await Promise.all([transfer, sync]);
        expect(events).toEqual(['transfer:start', 'transfer:end', 'sync']);
    });

    it('waits for an active data transfer before applying an external file replacement', async () => {
        const events: string[] = [];
        const { currentData, releaseTransfer, transfer } = await startBlockedDataTransfer(
            events,
            'test import',
        );
        const externalData = {
            ...currentData,
            tasks: [{
                id: 'external-task',
                title: 'External task',
                status: 'next' as const,
                tags: [],
                contexts: [],
                createdAt: '2026-08-09T12:00:00.000Z',
                updatedAt: '2026-08-09T12:00:00.000Z',
            }],
        } satisfies AppData;
        const fetchData = vi.fn(async () => {
            events.push('resolution:refresh');
        });
        let markResolutionFlushStarted!: () => void;
        const resolutionFlushStarted = new Promise<void>((resolve) => {
            markResolutionFlushStarted = resolve;
        });
        const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'get_sync_backend') return 'file';
            if (command === 'acquire_file_sync_lease') return 'external-resolution-lease';
            if (command === 'get_data') return currentData;
            if (command === 'read_sync_file') {
                expect(args?.leaseToken).toBe('external-resolution-lease');
                events.push('resolution:read-external');
                return externalData;
            }
            if (command === 'release_file_sync_lease') {
                expect(args?.token).toBe('external-resolution-lease');
                return undefined;
            }
            if (command === 'save_data') {
                events.push('resolution:save-external');
                return args?.data;
            }
            throw new Error(`unexpected command: ${command}`);
        });
        __syncServiceTestUtils.setDependenciesForTests({
            flushPendingSave: vi.fn(async () => {
                events.push('resolution:flush');
                markResolutionFlushStarted();
            }),
            getStoreState: () => ({
                fetchData,
                lastDataChangeAt: 0,
                settings: {},
            }) as any,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
            isTauriRuntime: () => true,
            markLocalSqliteWrite: vi.fn(),
            markLocalWrite: vi.fn(),
        });
        setPendingExternalSyncChangeForTests();

        const resolution = SyncService.resolveExternalSyncChange('use-external');
        try {
            await waitForResolutionToRemainBlocked(resolutionFlushStarted);
            expect(events).toEqual(ACTIVE_TRANSFER_EVENTS);

            releaseTransfer();
            await transfer;
            await expect(resolution).resolves.toEqual({ success: true });
            expect(events).toEqual([
                'transfer:flush',
                'transfer:read',
                'transfer:persist:start',
                'transfer:persist:end',
                'transfer:refresh',
                'resolution:flush',
                'resolution:read-external',
                'resolution:save-external',
                'resolution:refresh',
            ]);
        } finally {
            releaseTransfer();
            await Promise.allSettled([transfer, resolution]);
        }
    });

    it('blocks ordinary store writes through external exact replacement persistence', async () => {
        const events: string[] = [];
        let releaseExternalRead!: () => void;
        const externalReadBarrier = new Promise<void>((resolve) => {
            releaseExternalRead = resolve;
        });
        let markExternalReadStarted!: () => void;
        const externalReadStarted = new Promise<void>((resolve) => {
            markExternalReadStarted = resolve;
        });
        const externalData = emptyAppData();
        const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'get_sync_backend') return 'file';
            if (command === 'acquire_file_sync_lease') return 'external-resolution-lease';
            if (command === 'get_data') return emptyAppData();
            if (command === 'read_sync_file') {
                expect(args?.leaseToken).toBe('external-resolution-lease');
                events.push('resolution:read:start');
                markExternalReadStarted();
                await externalReadBarrier;
                events.push('resolution:read:end');
                return externalData;
            }
            if (command === 'release_file_sync_lease') {
                expect(args?.token).toBe('external-resolution-lease');
                return undefined;
            }
            if (command === 'save_data') {
                events.push('resolution:persist');
                return args?.data;
            }
            throw new Error(`unexpected command: ${command}`);
        });
        __syncServiceTestUtils.setDependenciesForTests({
            flushPendingSave: vi.fn(async () => undefined),
            getStoreState: () => ({
                fetchData: vi.fn(async () => undefined),
                lastDataChangeAt: 0,
                settings: {},
            }) as any,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
            isTauriRuntime: () => true,
            markLocalSqliteWrite: vi.fn(),
            markLocalWrite: vi.fn(),
        });
        setPendingExternalSyncChangeForTests();

        const resolution = SyncService.resolveExternalSyncChange('use-external');
        await externalReadStarted;
        const ordinaryWrite = runAfterStoreWriteLock(async () => {
            events.push('ordinary:write');
        });
        await Promise.resolve();
        const eventsBeforeRelease = [...events];

        releaseExternalRead();
        await expect(resolution).resolves.toEqual({ success: true });
        await ordinaryWrite;
        expect(eventsBeforeRelease).toEqual(['resolution:read:start']);
        expect(events).toEqual([
            'resolution:read:start',
            'resolution:read:end',
            'resolution:persist',
            'ordinary:write',
        ]);
    });

    it('keeps an edit made while the external file sync status is saved pending for auto sync', async () => {
        const invoke = vi.fn(async (command: string) => {
            if (command === 'get_sync_backend') return 'file';
            if (command === 'acquire_file_sync_lease') return 'external-resolution-lease';
            if (command === 'get_data' || command === 'read_sync_file' || command === 'save_data') return emptyAppData();
            if (command === 'release_file_sync_lease') return undefined;
            throw new Error(`unexpected command: ${command}`);
        });
        const storeState = { fetchData: vi.fn(async () => undefined), lastDataChangeAt: 1_000, settings: {} };
        __syncServiceTestUtils.setDependenciesForTests({
            flushPendingSave: vi.fn(async () => undefined),
            getStoreState: () => storeState as any,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
            isTauriRuntime: () => true,
            markLocalSqliteWrite: vi.fn(),
            markLocalWrite: vi.fn(),
        });
        setPendingExternalSyncChangeForTests();
        useTaskStore.setState((state) => ({ settings: { ...state.settings, lastSyncAt: '2000-01-01T00:00:00.000Z' } }));
        const unsubscribe = useTaskStore.subscribe((state, previous) => {
            if (state.settings?.lastSyncAt !== previous.settings?.lastSyncAt) storeState.lastDataChangeAt = 2_000;
        });
        try {
            await expect(SyncService.resolveExternalSyncChange('use-external')).resolves.toEqual({ success: true });
        } finally {
            unsubscribe();
        }
        expect(storeState.lastDataChangeAt).toBe(2_000);
        expect(SyncService.hasPendingLocalChangesForAutoSync()).toBe(true);
    });

    it('replaces local data with the external file only if local data is still what it read first', async () => {
        const localData = {
            ...emptyAppData(),
            tasks: [{
                id: 'local-task', title: 'Local task', status: 'next' as const, tags: [], contexts: [],
                createdAt: '2026-09-28T10:00:00.000Z', updatedAt: '2026-09-28T10:00:00.000Z',
            }],
        } satisfies AppData;
        const events: string[] = [];
        const invoke = vi.fn(async (command: string) => {
            events.push(command);
            if (command === 'get_sync_backend') return 'file';
            if (command === 'acquire_file_sync_lease') return 'external-resolution-lease';
            if (command === 'get_data') return localData;
            if (command === 'read_sync_file') return emptyAppData();
            if (command === 'release_file_sync_lease') return undefined;

            if (command === 'save_data') throw new Error('Local data changed during restore. Please try again.');
            throw new Error(`unexpected command: ${command}`);
        });
        const fetchData = vi.fn(async () => undefined);
        __syncServiceTestUtils.setDependenciesForTests({
            flushPendingSave: vi.fn(async () => undefined),
            getStoreState: () => ({ fetchData, lastDataChangeAt: 0, settings: {} }) as any,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
            isTauriRuntime: () => true,
            markLocalSqliteWrite: vi.fn(),
            markLocalWrite: vi.fn(),
        });
        setPendingExternalSyncChangeForTests();

        const result = await SyncService.resolveExternalSyncChange('use-external');

        expect(invoke).toHaveBeenCalledWith('save_data', {
            data: expect.anything(),
            mode: 'exact',
            expectedData: localData,
        });
        expect(events.indexOf('get_data')).toBeLessThan(events.indexOf('read_sync_file'));
        expect(result).toEqual({ success: false, error: expect.stringContaining('Local data changed') });
        expect(fetchData).not.toHaveBeenCalled();
        expect(SyncService.getPendingExternalSyncChange()).not.toBeNull();
    });

    it('waits for an active data transfer before keeping the local sync file', async () => {
        const events: string[] = [];
        const { currentData, releaseTransfer, transfer } = await startBlockedDataTransfer(
            events,
            'test restore',
        );

        let markResolutionFlushStarted!: () => void;
        const resolutionFlushStarted = new Promise<void>((resolve) => {
            markResolutionFlushStarted = resolve;
        });
        const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'get_sync_backend') return 'file';
            if (command === 'acquire_file_sync_lease') {
                events.push('resolution:lease:acquire');
                return 'lease-token';
            }
            if (command === 'release_file_sync_lease') {
                expect(args?.token).toBe('lease-token');
                events.push('resolution:lease:release');
                return undefined;
            }
            if (command === 'get_data') {
                events.push('resolution:read-local');
                return currentData;
            }
            if (command === 'is_database_damaged') return false;
            if (command === 'write_sync_file') {
                expect(args?.leaseToken).toBe('lease-token');
                events.push('resolution:write-sync-file');
                return true;
            }
            throw new Error(`unexpected command: ${command}`);
        });
        __syncServiceTestUtils.setDependenciesForTests({
            flushPendingSave: vi.fn(async () => {
                events.push('resolution:flush');
                markResolutionFlushStarted();
            }),
            getExternalCalendars: vi.fn(async () => []),
            getStoreState: () => ({
                lastDataChangeAt: 0,
                setError: vi.fn(),
                settings: {},
            }) as any,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
            isTauriRuntime: () => true,
        });
        setPendingExternalSyncChangeForTests();
        const performSyncSpy = vi.spyOn(SyncService, 'performSync').mockImplementation(() => (
            runSerializedSyncDocumentOperation(async () => {
                events.push('follow-up:sync');
                return { success: true };
            })
        ));

        const resolution = SyncService.resolveExternalSyncChange('keep-local');
        try {
            await waitForResolutionToRemainBlocked(resolutionFlushStarted);
            expect(events).toEqual(ACTIVE_TRANSFER_EVENTS);

            releaseTransfer();
            await transfer;
            await expect(resolution).resolves.toEqual({ success: true });
            expect(events).toEqual([
                'transfer:flush',
                'transfer:read',
                'transfer:persist:start',
                'transfer:persist:end',
                'transfer:refresh',
                'resolution:lease:acquire',
                'resolution:flush',
                'resolution:read-local',
                'resolution:write-sync-file',
                'resolution:lease:release',
                'follow-up:sync',
            ]);
        } finally {
            releaseTransfer();
            await Promise.allSettled([transfer, resolution]);
            performSyncSpy.mockRestore();
        }
    });

    it('normalizes known sync backends and defaults unknown values to off', () => {
        expect(normalizeSyncBackend('file')).toBe('file');
        expect(normalizeSyncBackend('webdav')).toBe('webdav');
        expect(normalizeSyncBackend('cloud')).toBe('cloud');
        expect(normalizeSyncBackend('off')).toBe('off');
        expect(normalizeSyncBackend('unknown')).toBe('off');
        expect(normalizeSyncBackend(null)).toBe('off');
    });

    it('extracts base directory for file sync paths', () => {
        expect(getFileSyncDir('/tmp/mindwtr/data.json', 'data.json', 'mindwtr-sync.json')).toBe('/tmp/mindwtr');
        expect(getFileSyncDir('/tmp/mindwtr/mindwtr-sync.json', 'data.json', 'mindwtr-sync.json')).toBe('/tmp/mindwtr');
        expect(getFileSyncDir('/tmp/mindwtr/', 'data.json', 'mindwtr-sync.json')).toBe('/tmp/mindwtr');
        expect(getFileSyncDir('', 'data.json', 'mindwtr-sync.json')).toBe('');
    });

    it('hashes sync payloads with sha256 output', async () => {
        const hash = await hashString('mindwtr');
        expect(hash).toBe('feb7a7b01b1c68e586e77288a4b2598d146ee3696ec7dbfac0074196b8d68c33');
    });

    it('formats fallback hashes as unsigned hex', () => {
        expect(fallbackHashString('mindwtr')).toMatch(/^[0-9a-f]+$/);
        expect(fallbackHashString('mindwtr')).not.toContain('-');
    });
});

describe('SyncService testability hooks', () => {
    const createTestWebdavCapabilityFetch = (documentBody: string | null = '{}') => {
        let probeBytes: Uint8Array | null = null;
        let probeVersion = 0;
        const methods: string[] = [];
        const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            const method = init?.method ?? 'GET';
            const headers = new Headers(init?.headers);
            methods.push(method);
            if (method === 'HEAD' && url.endsWith('/data.json.enc')) return new Response(null, { status: 404 });
            if (!url.includes('.mindwtr-etag-probe-')) {
                if (method !== 'GET') throw new Error(`unexpected document ${method}`);
                if (documentBody === null) return new Response(null, { status: 404 });
                return new Response(documentBody, { status: 200, headers: { etag: '"document-v1"' } });
            }
            if (method === 'GET') {
                if (!probeBytes) return new Response(null, { status: 404 });
                return new Response(probeBytes.slice().buffer, {
                    status: 200,
                    headers: { etag: `"probe-v${probeVersion}"` },
                });
            }
            if (method === 'PUT') {
                const body = init?.body;
                if (!(body instanceof Uint8Array)) throw new Error('expected byte-array probe body');
                const currentEtag = probeBytes ? `"probe-v${probeVersion}"` : null;
                if (probeBytes && headers.get('if-none-match') === '*') {
                    return new Response(null, { status: 412 });
                }
                if (probeBytes && headers.has('if-match') && headers.get('if-match') !== currentEtag) {
                    return new Response(null, { status: 412 });
                }
                probeBytes = new Uint8Array(body);
                probeVersion += 1;
                return new Response(null, { status: currentEtag ? 204 : 201 });
            }
            if (method === 'DELETE') {
                if (!probeBytes || headers.get('if-match') !== `"probe-v${probeVersion}"`) {
                    return new Response(null, { status: 412 });
                }
                probeBytes = null;
                return new Response(null, { status: 204 });
            }
            throw new Error(`unexpected ${method}`);
        });
        return { fetchSpy, methods };
    };

    it('retains one opaque Dropbox credential handle until its matching recovery completes', () => {
        const listener = vi.fn();
        const unsubscribe = SyncService.subscribePendingDropboxCredentialHandleForSession(listener);

        SyncService.rememberPendingDropboxCredentialHandleForSession('opaque-candidate-handle');
        expect(SyncService.getPendingDropboxCredentialHandleForSession()).toBe('opaque-candidate-handle');
        expect(() => {
            SyncService.rememberPendingDropboxCredentialHandleForSession('different-candidate-handle');
        }).toThrow('must be resolved');

        SyncService.forgetPendingDropboxCredentialHandleForSession('different-candidate-handle');
        expect(SyncService.getPendingDropboxCredentialHandleForSession()).toBe('opaque-candidate-handle');

        SyncService.forgetPendingDropboxCredentialHandleForSession('opaque-candidate-handle');
        expect(SyncService.getPendingDropboxCredentialHandleForSession()).toBeNull();
        expect(listener.mock.calls).toEqual([
            [null],
            ['opaque-candidate-handle'],
            [null],
        ]);
        unsubscribe();
    });

    it('supports resetting singleton state between tests', async () => {
        (SyncService as any).syncQueued = true;
        (SyncService as any).syncStatus = {
            inFlight: true,
            queued: true,
            step: 'syncing',
            lastResult: 'error',
            lastResultAt: '2025-01-01T00:00:00.000Z',
        };
        (SyncService as any).syncListeners.add(() => {});
        __syncServiceTestUtils.clearWebdavDownloadBackoff();
        (SyncService as any).externalSyncTimer = setTimeout(() => undefined, 1_000);

        await SyncService.resetForTests();

        expect(SyncService.getSyncStatus()).toEqual({
            inFlight: false,
            queued: false,
            step: null,
            lastResult: null,
            lastResultAt: null,
            backend: null,
        });
        expect((SyncService as any).syncListeners.size).toBe(0);
        expect((SyncService as any).syncOrchestrator.getState()).toEqual({
            inFlight: false,
            queued: false,
        });
        expect((SyncService as any).externalSyncTimer).toBeNull();
    });

    it('only surfaces attachment warnings after repeated sync runs', async () => {
        const originalShowToast = useUiStore.getState().showToast;
        const showToast = vi.fn();
        useUiStore.setState({ showToast });

        try {
            (SyncService as any).consecutiveAttachmentWarningRuns = 0;
            (SyncService as any).lastAttachmentWarningToastAt = 0;

            (SyncService as any).finalizeAttachmentWarningState({ hadAttachmentWarning: true }, { success: true });
            expect(showToast).not.toHaveBeenCalled();

            (SyncService as any).finalizeAttachmentWarningState({ hadAttachmentWarning: true }, { success: true });
            expect(showToast).toHaveBeenCalledWith(
                'Attachments still do not sync. Mindwtr will try again by itself.',
                'error',
                6000,
            );

            (SyncService as any).finalizeAttachmentWarningState({ hadAttachmentWarning: false }, { success: true });
            expect((SyncService as any).consecutiveAttachmentWarningRuns).toBe(0);
        } finally {
            useUiStore.setState({ showToast: originalShowToast });
        }
    });

    it('allows injecting tauri dependencies for orchestration tests', async () => {
        const invoke = vi.fn(async (command: string) => {
            if (command === 'get_sync_backend') return 'cloud';
            return '';
        });
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
        });
        (SyncService as any).didMigrate = true;

        const backend = await SyncService.getSyncBackend();

        expect(backend).toBe('cloud');
        expect(invoke).toHaveBeenCalledWith('get_sync_backend', undefined);
    });

    it('reports an unreadable saved WebDAV configuration before automatic sync probes the URL', async () => {
        const fetcher = vi.fn();
        const invoke = async (command: string) => {
            if (command === 'get_sync_backend') return 'webdav';
            if (command === 'get_webdav_config') throw new Error('Credential binding does not match any available secret authority');
            return undefined;
        };
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: invoke as <T>(command: string) => Promise<T>,
            getTauriFetch: async () => fetcher,
            flushPendingSave: async () => undefined,
        });
        (SyncService as any).didMigrate = true;

        const result = await SyncService.performSync();
        expect(result.success).toBe(false);
        expect(result.error).toContain('Could not read the saved WebDAV settings');
        expect(fetcher).not.toHaveBeenCalled();
    });

    it('proves a legacy persisted WebDAV backend before any sync-document IO', async () => {
        localStorage.setItem(SYNC_BACKEND_KEY, 'webdav');
        localStorage.setItem(WEBDAV_URL_KEY, 'https://sync.example.com');
        localStorage.setItem(WEBDAV_USERNAME_KEY, 'alice');
        localStorage.setItem(WEBDAV_ALLOW_INSECURE_HTTP_KEY, 'false');
        sessionStorage.setItem(WEBDAV_PASSWORD_KEY, 'secret');
        const performSyncCycleMock = vi.fn();
        const capabilityProbe = vi.spyOn(SyncService as any, 'probeWebDavCompatibility')
            .mockRejectedValue(
                new Error('SYNC_ENCRYPTION_REMOTE_VERSION_UNAVAILABLE: conditional writes unavailable'),
            );
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => false,
            flushPendingSave: vi.fn(async () => undefined),
            getInMemoryAppDataSnapshot: () => emptyAppData(),
            getStoreState: () => ({
                fetchData: vi.fn(async () => undefined),
                lastDataChangeAt: 0,
                settings: {},
                setError: vi.fn(),
                updateSettings: vi.fn(async () => undefined),
            }) as any,
            performSyncCycle: performSyncCycleMock as any,
        });

        try {
            await expect(SyncService.performSync({ manual: true })).resolves.toMatchObject({
                success: false,
                error: expect.stringContaining('conditional writes unavailable'),
            });
            expect(capabilityProbe).toHaveBeenCalledWith(
                expect.objectContaining({
                    url: 'https://sync.example.com',
                    username: 'alice',
                    password: 'secret',
                }),
                true,
            );
            expect(performSyncCycleMock).not.toHaveBeenCalled();
            expect(localStorage.getItem(WEBDAV_CAPABILITY_PROOF_STORAGE_KEY)).toBeNull();
        } finally {
            capabilityProbe.mockRestore();
        }
    });

    it('persists the cloud provider natively with exact readback before retiring legacy renderer state', async () => {
        let nativeProvider = 'selfhosted';
        const events: string[] = [];
        localStorage.setItem('mindwtr-cloud-provider', 'selfhosted');
        const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'recover_dropbox_credentials_before_sync_configuration') return true;
            if (command === 'set_sync_cloud_provider') {
                events.push(`set:${localStorage.getItem('mindwtr-cloud-provider')}`);
                nativeProvider = String(args?.provider);
                return true;
            }
            if (command === 'get_sync_cloud_provider') {
                events.push(`get:${localStorage.getItem('mindwtr-cloud-provider')}`);
                return nativeProvider;
            }
            return undefined;
        });
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
        });
        (SyncService as any).didMigrate = true;

        await SyncService.setCloudProvider('dropbox');

        expect(events).toEqual(['set:selfhosted', 'get:selfhosted']);
        expect(localStorage.getItem(CLOUD_PROVIDER_KEY)).toBeNull();
        await expect(SyncService.getCloudProvider()).resolves.toBe('dropbox');
    });

    it('rejects a cloud-provider write whose native readback disagrees and preserves the renderer cache', async () => {
        localStorage.setItem('mindwtr-cloud-provider', 'selfhosted');
        const invoke = vi.fn(async (command: string) => {
            if (command === 'recover_dropbox_credentials_before_sync_configuration') return true;
            if (command === 'set_sync_cloud_provider') return true;
            if (command === 'get_sync_cloud_provider') return 'selfhosted';
            return undefined;
        });
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
        });
        (SyncService as any).didMigrate = true;

        await expect(SyncService.setCloudProvider('dropbox')).rejects.toThrow(
            'Cloud sync provider did not persist correctly',
        );
        expect(localStorage.getItem(CLOUD_PROVIDER_KEY)).toBe('selfhosted');
    });

    it('migrates File sync without consulting an unavailable dormant Cloud authority (#1035, #1036)', async () => {
        localStorage.setItem(SYNC_BACKEND_KEY, 'file');
        localStorage.setItem(WEBDAV_URL_KEY, 'https://legacy-webdav.example.com');
        localStorage.setItem(WEBDAV_USERNAME_KEY, 'legacy-user');
        sessionStorage.setItem(WEBDAV_PASSWORD_KEY, 'legacy-password');
        let nativeWebdav = {
            url: '',
            username: '',
            password: '',
            hasPassword: false,
            allowInsecureHttp: false,
            allowWeakFingerprint: true,
        };
        const nativeSnapshot = () => ({
            backend: 'file' as const,
            syncPath: '/home/alice/Sync/Mindwtr',
            cloudProvider: 'selfhosted' as const,
            cloudProviderAuthority: 'uninitialized' as const,
            webdav: {
                ...nativeWebdav,
                password: nativeWebdav.hasPassword ? nativeWebdav.password : null,
                passwordAuthority: nativeWebdav.hasPassword ? 'known' as const : 'opaque' as const,
                hasPassword: nativeWebdav.hasPassword ? true : null,
            },
            cloud: {
                url: '',
                token: null,
                tokenAuthority: 'opaque' as const,
                allowInsecureHttp: false,
                rememberToken: false,
            },
        });
        const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'recover_dropbox_credentials_before_sync_configuration') return true;
            if (command === 'get_sync_configuration_snapshot') return nativeSnapshot();
            if (command === 'set_webdav_config') {
                nativeWebdav = {
                    url: String(args?.url ?? ''),
                    username: String(args?.username ?? ''),
                    password: String(args?.password ?? ''),
                    hasPassword: Boolean(args?.password),
                    allowInsecureHttp: args?.allowInsecureHttp === true,
                    allowWeakFingerprint: args?.allowWeakFingerprint !== false,
                };
                return undefined;
            }
            if (command === 'get_webdav_config') return nativeWebdav;
            if (command === 'get_cloud_config') {
                throw new Error('cloud credential authority is unavailable');
            }
            throw new Error(`Unexpected command: ${command}`);
        });
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
        });

        await expect(SyncService.getPersistedSyncConfigurationSnapshot()).resolves.toMatchObject({
            backend: 'file',
            syncPath: '/home/alice/Sync/Mindwtr',
        });
        expect(invoke.mock.calls.some(([command]) => command === 'get_cloud_config')).toBe(false);
        expect(nativeWebdav).toMatchObject({
            url: 'https://legacy-webdav.example.com',
            username: 'legacy-user',
            password: 'legacy-password',
        });
        expect(localStorage.getItem(SYNC_BACKEND_KEY)).toBeNull();
        expect(localStorage.getItem(WEBDAV_URL_KEY)).toBeNull();
        expect(sessionStorage.getItem(WEBDAV_PASSWORD_KEY)).toBeNull();
    });

    it('finishes provider-only legacy migration before returning the native configuration snapshot', async () => {
        let nativeProvider: 'selfhosted' | 'dropbox' = 'selfhosted';
        let providerAuthority: 'uninitialized' | 'native' = 'uninitialized';
        let releaseProviderWrite!: () => void;
        const events: string[] = [];
        localStorage.setItem(CLOUD_PROVIDER_KEY, 'dropbox');

        const nativeSnapshot = () => ({
            backend: 'cloud' as const,
            syncPath: '',
            cloudProvider: nativeProvider,
            cloudProviderAuthority: providerAuthority,
            webdav: {
                url: '',
                username: '',
                password: null,
                passwordAuthority: 'opaque' as const,
                hasPassword: null,
                allowInsecureHttp: false,
                allowWeakFingerprint: true,
            },
            cloud: {
                url: '',
                token: null,
                tokenAuthority: 'opaque' as const,
                allowInsecureHttp: false,
                rememberToken: false,
            },
        });
        const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
            events.push(command);
            if (command === 'recover_dropbox_credentials_before_sync_configuration') return true;
            if (command === 'get_sync_backend') return 'cloud';
            if (command === 'get_webdav_config') {
                return { url: '', username: '', hasPassword: false, allowInsecureHttp: false };
            }
            if (command === 'get_cloud_config') {
                return { url: '', token: '', allowInsecureHttp: false };
            }
            if (command === 'get_sync_cloud_provider_state') {
                return { provider: nativeProvider, authority: providerAuthority };
            }
            if (command === 'set_sync_cloud_provider') {
                await new Promise<void>((resolve) => {
                    releaseProviderWrite = resolve;
                });
                nativeProvider = args?.provider as typeof nativeProvider;
                providerAuthority = 'native';
                return true;
            }
            if (command === 'get_sync_configuration_snapshot') return nativeSnapshot();
            return undefined;
        });
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
        });

        const snapshotPromise = SyncService.getPersistedSyncConfigurationSnapshot();
        await waitForAssertion(() => expect(events).toContain('set_sync_cloud_provider'));
        expect(events.filter((event) => event === 'get_sync_configuration_snapshot')).toHaveLength(1);

        releaseProviderWrite();
        await expect(snapshotPromise).resolves.toMatchObject({
            backend: 'cloud',
            cloudProvider: 'dropbox',
        });
        expect(localStorage.getItem(CLOUD_PROVIDER_KEY)).toBeNull();
        expect(events[0]).toBe('recover_dropbox_credentials_before_sync_configuration');
        expect(events.indexOf('recover_dropbox_credentials_before_sync_configuration')).toBeLessThan(
            events.indexOf('set_sync_cloud_provider'),
        );
        expect(events.indexOf('set_sync_cloud_provider')).toBeLessThan(
            events.lastIndexOf('get_sync_configuration_snapshot'),
        );
        expect(events.filter((event) => event === 'get_sync_configuration_snapshot')).toHaveLength(2);
    });

    it('does not read or write native configuration when the migration recovery barrier fails', async () => {
        const events: string[] = [];
        localStorage.setItem(SYNC_BACKEND_KEY, 'cloud');
        localStorage.setItem(CLOUD_PROVIDER_KEY, 'dropbox');
        const invoke = vi.fn(async (command: string) => {
            events.push(command);
            if (command === 'recover_dropbox_credentials_before_sync_configuration') {
                throw new Error('native Dropbox recovery failed');
            }
            throw new Error(`Unexpected command: ${command}`);
        });
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
        });

        await expect(SyncService.getPersistedSyncConfigurationSnapshot()).rejects.toThrow(
            'native Dropbox recovery failed',
        );

        expect(events).toEqual(['recover_dropbox_credentials_before_sync_configuration']);
        expect(localStorage.getItem(SYNC_BACKEND_KEY)).toBe('cloud');
        expect(localStorage.getItem(CLOUD_PROVIDER_KEY)).toBe('dropbox');
    });

    it('makes concurrent native getters await the same provider migration', async () => {
        let nativeProvider: 'selfhosted' | 'dropbox' = 'selfhosted';
        let providerAuthority: 'uninitialized' | 'native' = 'uninitialized';
        let releaseProviderWrite!: () => void;
        let backendResolved = false;
        let providerResolved = false;
        localStorage.setItem(CLOUD_PROVIDER_KEY, 'dropbox');
        const nativeSnapshot = () => ({
            backend: 'cloud' as const,
            syncPath: '',
            cloudProvider: nativeProvider,
            cloudProviderAuthority: providerAuthority,
            webdav: {
                url: '',
                username: '',
                password: null,
                passwordAuthority: 'opaque' as const,
                hasPassword: null,
                allowInsecureHttp: false,
                allowWeakFingerprint: true,
            },
            cloud: {
                url: '',
                token: null,
                tokenAuthority: 'opaque' as const,
                allowInsecureHttp: false,
                rememberToken: false,
            },
        });

        const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'recover_dropbox_credentials_before_sync_configuration') return true;
            if (command === 'get_sync_configuration_snapshot') return nativeSnapshot();
            if (command === 'get_sync_backend') return 'cloud';
            if (command === 'get_webdav_config') {
                return { url: '', username: '', hasPassword: false, allowInsecureHttp: false };
            }
            if (command === 'get_cloud_config') {
                return { url: '', token: '', allowInsecureHttp: false };
            }
            if (command === 'get_sync_cloud_provider_state') {
                return { provider: nativeProvider, authority: providerAuthority };
            }
            if (command === 'set_sync_cloud_provider') {
                await new Promise<void>((resolve) => {
                    releaseProviderWrite = resolve;
                });
                nativeProvider = args?.provider as typeof nativeProvider;
                providerAuthority = 'native';
                return true;
            }
            if (command === 'get_sync_cloud_provider') return nativeProvider;
            return undefined;
        });
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
        });

        const backendPromise = SyncService.getSyncBackend().then((backend) => {
            backendResolved = true;
            return backend;
        });
        const providerPromise = SyncService.getCloudProvider().then((provider) => {
            providerResolved = true;
            return provider;
        });
        await waitForAssertion(() => {
            expect(invoke).toHaveBeenCalledWith('set_sync_cloud_provider', { provider: 'dropbox' });
        });
        expect(backendResolved).toBe(false);
        expect(providerResolved).toBe(false);
        expect(invoke.mock.calls.filter(([command]) => command === 'set_sync_cloud_provider')).toHaveLength(1);

        releaseProviderWrite();
        await expect(Promise.all([backendPromise, providerPromise])).resolves.toEqual(['cloud', 'dropbox']);
        expect(localStorage.getItem(CLOUD_PROVIDER_KEY)).toBeNull();
    });

    it('retains a failed legacy provider migration for a later successful retry', async () => {
        let nativeProvider: 'selfhosted' | 'dropbox' = 'selfhosted';
        let providerAuthority: 'uninitialized' | 'native' = 'uninitialized';
        let shouldFail = true;
        const events: string[] = [];
        const reportError = vi.fn();
        localStorage.setItem(CLOUD_PROVIDER_KEY, 'dropbox');

        const nativeSnapshot = () => ({
            backend: 'cloud' as const,
            syncPath: '',
            cloudProvider: nativeProvider,
            cloudProviderAuthority: providerAuthority,
            webdav: {
                url: '',
                username: '',
                password: null,
                passwordAuthority: 'opaque' as const,
                hasPassword: null,
                allowInsecureHttp: false,
                allowWeakFingerprint: true,
            },
            cloud: {
                url: '',
                token: null,
                tokenAuthority: 'opaque' as const,
                allowInsecureHttp: false,
                rememberToken: false,
            },
        });
        const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
            events.push(command);
            if (command === 'recover_dropbox_credentials_before_sync_configuration') return true;
            if (command === 'get_sync_backend') return 'cloud';
            if (command === 'get_webdav_config') {
                return { url: '', username: '', hasPassword: false, allowInsecureHttp: false };
            }
            if (command === 'get_cloud_config') {
                return { url: '', token: '', allowInsecureHttp: false };
            }
            if (command === 'get_sync_cloud_provider_state') {
                return { provider: nativeProvider, authority: providerAuthority };
            }
            if (command === 'set_sync_cloud_provider') {
                if (shouldFail) throw new Error('native provider unavailable');
                nativeProvider = args?.provider as typeof nativeProvider;
                providerAuthority = 'native';
                return true;
            }
            if (command === 'get_sync_configuration_snapshot') return nativeSnapshot();
            return undefined;
        });
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
            reportError,
        });

        await expect(SyncService.getPersistedSyncConfigurationSnapshot()).rejects.toThrow(
            'native provider unavailable',
        );
        expect(localStorage.getItem(CLOUD_PROVIDER_KEY)).toBe('dropbox');
        expect(events.filter((event) => event === 'get_sync_configuration_snapshot')).toHaveLength(1);
        expect(reportError).toHaveBeenCalledTimes(1);

        shouldFail = false;
        events.length = 0;
        await expect(SyncService.getPersistedSyncConfigurationSnapshot()).resolves.toMatchObject({
            backend: 'cloud',
            cloudProvider: 'dropbox',
        });
        expect(localStorage.getItem(CLOUD_PROVIDER_KEY)).toBeNull();
        expect(events).toContain('get_sync_configuration_snapshot');
        expect(invoke.mock.calls.filter(([command]) => command === 'set_sync_cloud_provider')).toHaveLength(2);
    });

    it('ignores a stale legacy provider once native authority has been established', async () => {
        const events: string[] = [];
        localStorage.setItem(CLOUD_PROVIDER_KEY, 'dropbox');
        const invoke = vi.fn(async (command: string) => {
            events.push(command);
            if (command === 'recover_dropbox_credentials_before_sync_configuration') return true;
            if (command === 'get_sync_backend') return 'cloud';
            if (command === 'get_webdav_config') {
                return { url: '', username: '', hasPassword: false, allowInsecureHttp: false };
            }
            if (command === 'get_cloud_config') {
                return { url: '', token: '', allowInsecureHttp: false };
            }
            if (command === 'get_sync_cloud_provider_state') {
                return { provider: 'selfhosted', authority: 'native' };
            }
            if (command === 'get_sync_configuration_snapshot') {
                return {
                    backend: 'cloud',
                    syncPath: '',
                    cloudProvider: 'selfhosted',
                    cloudProviderAuthority: 'native',
                    webdav: {
                        url: '',
                        username: '',
                        password: null,
                        passwordAuthority: 'opaque',
                        hasPassword: null,
                        allowInsecureHttp: false,
                        allowWeakFingerprint: true,
                    },
                    cloud: {
                        url: '',
                        token: null,
                        tokenAuthority: 'opaque',
                        allowInsecureHttp: false,
                        rememberToken: false,
                    },
                };
            }
            return undefined;
        });
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
        });

        await expect(SyncService.getPersistedSyncConfigurationSnapshot()).resolves.toMatchObject({
            backend: 'cloud',
            cloudProvider: 'selfhosted',
        });
        expect(events).not.toContain('set_sync_cloud_provider');
        expect(localStorage.getItem(CLOUD_PROVIDER_KEY)).toBeNull();
    });

    it('retires every inspected legacy field when populated native state needs no setters', async () => {
        const localLegacyValues: Record<string, string> = {
            [SYNC_BACKEND_KEY]: 'cloud',
            [WEBDAV_URL_KEY]: 'https://legacy-webdav.example.com',
            [WEBDAV_USERNAME_KEY]: 'legacy-user',
            [WEBDAV_PASSWORD_KEY]: 'legacy-local-password',
            [WEBDAV_ALLOW_INSECURE_HTTP_KEY]: 'true',
            [WEBDAV_ALLOW_WEAK_FINGERPRINT_KEY]: 'false',
            [CLOUD_URL_KEY]: 'https://legacy-cloud.example.com',
            [CLOUD_TOKEN_KEY]: 'legacy-local-token',
            [CLOUD_ALLOW_INSECURE_HTTP_KEY]: 'true',
            [CLOUD_REMEMBER_TOKEN_KEY]: 'false',
            [CLOUD_PROVIDER_KEY]: 'dropbox',
        };
        Object.entries(localLegacyValues).forEach(([key, value]) => localStorage.setItem(key, value));
        sessionStorage.setItem(WEBDAV_PASSWORD_KEY, 'legacy-session-password');
        sessionStorage.setItem(CLOUD_TOKEN_KEY, 'legacy-session-token');

        const nativeSnapshot = {
            backend: 'cloud' as const,
            syncPath: '',
            cloudProvider: 'selfhosted' as const,
            cloudProviderAuthority: 'native' as const,
            webdav: {
                url: 'https://native-webdav.example.com',
                username: 'native-user',
                password: null,
                passwordAuthority: 'opaque' as const,
                hasPassword: true,
                allowInsecureHttp: false,
                allowWeakFingerprint: true,
            },
            cloud: {
                url: 'https://native-cloud.example.com',
                token: null,
                tokenAuthority: 'opaque' as const,
                allowInsecureHttp: false,
                rememberToken: false,
            },
        };
        const invoke = vi.fn(async (command: string) => {
            if (command === 'recover_dropbox_credentials_before_sync_configuration') return true;
            if (command === 'get_sync_backend') return nativeSnapshot.backend;
            if (command === 'get_webdav_config') {
                return {
                    url: nativeSnapshot.webdav.url,
                    username: nativeSnapshot.webdav.username,
                    hasPassword: true,
                    allowInsecureHttp: false,
                    allowWeakFingerprint: true,
                };
            }
            if (command === 'get_cloud_config') {
                return {
                    url: nativeSnapshot.cloud.url,
                    token: 'native-token',
                    allowInsecureHttp: false,
                };
            }
            if (command === 'get_sync_cloud_provider_state') {
                return { provider: 'selfhosted', authority: 'native' };
            }
            if (command === 'get_sync_configuration_snapshot') return nativeSnapshot;
            throw new Error(`Unexpected command: ${command}`);
        });
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
        });

        await expect(SyncService.getPersistedSyncConfigurationSnapshot()).resolves.toMatchObject({
            backend: 'cloud',
            cloudProvider: 'selfhosted',
        });

        expect(invoke.mock.calls.some(([command]) => command.startsWith('set_'))).toBe(false);
        Object.keys(localLegacyValues).forEach((key) => expect(localStorage.getItem(key)).toBeNull());
        expect(sessionStorage.getItem(WEBDAV_PASSWORD_KEY)).toBeNull();
        expect(sessionStorage.getItem(CLOUD_TOKEN_KEY)).toBeNull();
    });

    it('migrates a legacy cloud url without replacing a known native token', async () => {
        localStorage.setItem(CLOUD_URL_KEY, 'https://legacy-cloud.example.com');
        localStorage.setItem(CLOUD_ALLOW_INSECURE_HTTP_KEY, 'true');
        let cloudUrl = '';
        let cloudToken = 'native-token';
        const snapshot = () => ({
            backend: 'file' as const,
            syncPath: '',
            cloudProvider: 'selfhosted' as const,
            cloudProviderAuthority: 'native' as const,
            webdav: {
                url: '',
                username: '',
                password: null,
                passwordAuthority: 'opaque' as const,
                hasPassword: null,
                allowInsecureHttp: false,
                allowWeakFingerprint: true,
            },
            cloud: {
                url: cloudUrl,
                token: cloudToken,
                tokenAuthority: 'known' as const,
                allowInsecureHttp: cloudUrl ? true : false,
                rememberToken: false,
            },
        });
        const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'recover_dropbox_credentials_before_sync_configuration') return true;
            if (command === 'get_sync_configuration_snapshot') return snapshot();
            if (command === 'set_cloud_config') {
                cloudUrl = String(args?.url ?? '');
                cloudToken = String(args?.token ?? '');
                return true;
            }
            if (command === 'get_cloud_config') {
                return { url: cloudUrl, token: cloudToken, allowInsecureHttp: true };
            }
            throw new Error(`Unexpected command: ${command}`);
        });
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
        });

        await expect(SyncService.getPersistedSyncConfigurationSnapshot()).resolves.toMatchObject({
            cloud: {
                url: 'https://legacy-cloud.example.com',
                token: 'native-token',
            },
        });
        expect(invoke).toHaveBeenCalledWith('set_cloud_config', {
            url: 'https://legacy-cloud.example.com',
            token: 'native-token',
            allowInsecureHttp: true,
        });
        expect(localStorage.getItem(CLOUD_URL_KEY)).toBeNull();
        expect(localStorage.getItem(CLOUD_ALLOW_INSECURE_HTTP_KEY)).toBeNull();
    });

    it('preserves a non-remembered local legacy token when native provider migration fails', async () => {
        localStorage.setItem(CLOUD_URL_KEY, 'https://legacy-cloud.example.com');
        localStorage.setItem(CLOUD_TOKEN_KEY, 'must-survive-failed-migration');
        localStorage.setItem(CLOUD_REMEMBER_TOKEN_KEY, 'false');
        localStorage.setItem(CLOUD_PROVIDER_KEY, 'dropbox');

        const invoke = vi.fn(async (command: string) => {
            if (command === 'recover_dropbox_credentials_before_sync_configuration') return true;
            if (command === 'get_sync_configuration_snapshot') {
                return {
                    backend: 'cloud',
                    syncPath: '',
                    cloudProvider: 'selfhosted',
                    cloudProviderAuthority: 'uninitialized',
                    webdav: {
                        url: '',
                        username: '',
                        password: null,
                        passwordAuthority: 'opaque',
                        hasPassword: null,
                        allowInsecureHttp: false,
                        allowWeakFingerprint: true,
                    },
                    cloud: {
                        url: 'https://native-cloud.example.com',
                        token: 'native-token',
                        tokenAuthority: 'known',
                        allowInsecureHttp: false,
                        rememberToken: false,
                    },
                };
            }
            if (command === 'get_sync_backend') return 'cloud';
            if (command === 'get_webdav_config') {
                return { url: '', username: '', hasPassword: false, allowInsecureHttp: false, allowWeakFingerprint: true };
            }
            if (command === 'get_cloud_config') {
                return { url: 'https://native-cloud.example.com', token: 'native-token', allowInsecureHttp: false };
            }
            if (command === 'get_sync_cloud_provider_state') {
                return { provider: 'selfhosted', authority: 'uninitialized' };
            }
            if (command === 'set_sync_cloud_provider') throw new Error('native provider unavailable');
            throw new Error(`Unexpected command: ${command}`);
        });
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
        });

        await expect(SyncService.getPersistedSyncConfigurationSnapshot()).rejects.toThrow(
            'native provider unavailable',
        );

        expect(localStorage.getItem(CLOUD_TOKEN_KEY)).toBe('must-survive-failed-migration');
        expect(localStorage.getItem(CLOUD_URL_KEY)).toBe('https://legacy-cloud.example.com');
        expect(localStorage.getItem(CLOUD_REMEMBER_TOKEN_KEY)).toBe('false');
        expect(localStorage.getItem(CLOUD_PROVIDER_KEY)).toBe('dropbox');
        expect(sessionStorage.getItem(CLOUD_TOKEN_KEY)).toBeNull();
    });

    it('commits self-hosted sync from the native provider snapshot after renderer storage is lost', async () => {
        let backend: SyncBackend = 'cloud';
        let nativeProvider: 'selfhosted' | 'dropbox' = 'dropbox';
        let cloudUrl = '';
        let cloudToken = '';
        const events: string[] = [];
        localStorage.removeItem('mindwtr-cloud-provider');
        const snapshot = (args?: Record<string, unknown>) => ({
            backend,
            cloudProvider: nativeProvider,
            syncPath: '',
            webdav: {
                url: '',
                username: '',
                password: null,
                passwordAuthority: 'opaque' as const,
                hasPassword: null,
                allowInsecureHttp: false,
                allowWeakFingerprint: true,
            },
            cloud: args?.requireCloudToken === true
                ? {
                    url: cloudUrl,
                    token: cloudToken,
                    tokenAuthority: 'known' as const,
                    allowInsecureHttp: false,
                    rememberToken: false,
                }
                : {
                    url: cloudUrl,
                    token: null,
                    tokenAuthority: 'opaque' as const,
                    allowInsecureHttp: false,
                    rememberToken: false,
                },
        });
        const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'recover_dropbox_credentials_before_sync_configuration') {
                events.push('dropbox:recover-before-configuration');
                return true;
            }
            if (command === 'get_sync_configuration_snapshot') {
                events.push(args?.requireCloudToken === true ? 'snapshot:strict-cloud' : 'snapshot:tolerant');
                return snapshot(args);
            }
            if (command === 'set_sync_backend') {
                backend = args?.backend as SyncBackend;
                events.push(`backend:${backend}`);
                return undefined;
            }
            if (command === 'set_cloud_config') {
                cloudUrl = String(args?.url ?? '');
                cloudToken = String(args?.token ?? '');
                events.push(`cloud:${cloudUrl}`);
                return undefined;
            }
            if (command === 'set_sync_cloud_provider') {
                nativeProvider = args?.provider as typeof nativeProvider;
                events.push(`provider:${nativeProvider}`);
                return true;
            }
            if (command === 'get_sync_cloud_provider') return nativeProvider;
            return undefined;
        });
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
        });
        (SyncService as any).didMigrate = true;

        await SyncService.commitProvenSyncConfiguration({
            backend: 'cloud',
            cloudProvider: 'selfhosted',
            cloud: {
                url: 'https://new-cloud.example.com',
                token: 'new-cloud-token',
            },
        });

        expect(backend).toBe('cloud');
        expect(nativeProvider).toBe('selfhosted');
        expect(cloudToken).toBe('new-cloud-token');
        expect(localStorage.getItem(CLOUD_PROVIDER_KEY)).toBeNull();
        expect(events[0]).toBe('dropbox:recover-before-configuration');
        expect(events).toContain('snapshot:strict-cloud');
        expect(events.indexOf('provider:selfhosted')).toBeLessThan(events.lastIndexOf('backend:cloud'));


        expect(events.lastIndexOf('snapshot:tolerant')).toBeGreaterThan(events.lastIndexOf('backend:cloud'));
        expect(SyncService.getLastKnownSyncSelection()).toMatchObject({
            backend: 'cloud',
            cloudProvider: 'selfhosted',
            configuration: { backend: 'cloud', cloud: { url: 'https://new-cloud.example.com' } },
        });
    });

    it('prevents every configuration read and write when native Dropbox recovery fails', async () => {
        const events: string[] = [];
        const invoke = vi.fn(async (command: string) => {
            events.push(command);
            if (command === 'recover_dropbox_credentials_before_sync_configuration') {
                throw new Error('native Dropbox recovery failed');
            }
            return undefined;
        });
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
        });
        (SyncService as any).didMigrate = true;

        await expect(SyncService.commitProvenSyncConfiguration({
            backend: 'file',
            syncPath: '/must-not-write',
        })).rejects.toThrow('native Dropbox recovery failed');

        expect(events).toEqual(['recover_dropbox_credentials_before_sync_configuration']);
    });

    it('restores above newer cancellation and deletion revisions, then converges on a second merge', async () => {
        const old = '2026-07-01T00:00:00.000Z';
        const newer = '2026-08-01T00:00:00.000Z';
        const task = (id: string, title: string) => ({
            id, title, status: 'next' as const, tags: [], contexts: [], createdAt: old, updatedAt: old,
        });
        const snapshot: AppData = {
            ...emptyAppData(),
            tasks: [task('cancelled', 'Recovered cancellation'), task('deleted', 'Recovered deletion')],
        };
        const current: AppData = {
            ...emptyAppData(),
            tasks: [
                { ...task('cancelled', 'Newer cancellation'), status: 'archived', cancelledAt: newer, updatedAt: newer, rev: 8, revBy: 'other' },
                { ...task('deleted', 'Newer tombstone'), deletedAt: newer, updatedAt: newer, rev: 9, revBy: 'other' },
            ],
        };
        const events: string[] = [];
        const logInfo = vi.fn(async () => null);
        let persisted: AppData | undefined;
        const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
            events.push(command);
            if (command === 'get_data') return current;
            if (command === 'read_data_snapshot') return snapshot;
            if (command === 'create_data_snapshot') return 'data.recovery.snapshot.json';
            if (command === 'save_data') {
                persisted = args?.data as AppData;
                return persisted;
            }
            throw new Error(`Unexpected native command: ${command}`);
        });
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
            flushPendingSave: vi.fn(async () => { events.push('flush'); }),
            getStoreState: () => ({
                fetchData: vi.fn(async () => { events.push('fetch'); }),
                lastDataChangeAt: 0,
            }) as any,
            logInfo,
        });

        await expect(SyncService.restoreDataSnapshot('data.2026-07-31.snapshot.json')).resolves.toEqual({ success: true });
        expect(events).toEqual(['flush', 'get_data', 'read_data_snapshot', 'create_data_snapshot', 'save_data', 'fetch']);
        expect(invoke).toHaveBeenCalledWith('save_data', { data: persisted, mode: 'exact', expectedData: current });
        expect(persisted?.tasks).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: 'cancelled', title: 'Recovered cancellation', rev: 9 }),
            expect.objectContaining({ id: 'deleted', title: 'Recovered deletion', rev: 10 }),
        ]));
        expect(persisted?.tasks.every((item) => !item.deletedAt && !item.cancelledAt)).toBe(true);
        const first = mergeAppData(persisted!, current);
        const second = mergeAppData(first, current);
        expect(first).toEqual(second);
        expect(first.tasks.map((item) => item.title)).toEqual(['Recovered cancellation', 'Recovered deletion']);
        expect(logInfo).toHaveBeenCalledWith('Recovery snapshot restore committed', {
            scope: 'sync',
            extra: { releaseCheck: 'v1.3.3/restore-snapshot-sync' },
        });
    });

    it('marks a file that is no longer on this computer as missing when a recovery snapshot is restored', async () => {
        const stamp = '2026-07-01T00:00:00.000Z';
        const snapshot: AppData = { ...emptyAppData(), tasks: [{
            id: 'task-1', title: 'Task', status: 'next', tags: [], contexts: [], createdAt: stamp, updatedAt: stamp,
            attachments: [{ id: 'x', kind: 'file', title: 'x.pdf', uri: '/data/x.pdf', localStatus: 'available', createdAt: stamp, updatedAt: stamp }],
        }] };
        let persisted: AppData | undefined;
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: (async (command: string, args?: Record<string, unknown>) => {
                if (command === 'get_data') return emptyAppData();
                if (command === 'read_data_snapshot') return snapshot;
                if (command === 'create_data_snapshot') return 'data.recovery.snapshot.json';
                persisted = args?.data as AppData;
                return persisted;
            }) as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
            flushPendingSave: vi.fn(async () => undefined),
            getStoreState: () => ({ fetchData: vi.fn(async () => undefined), lastDataChangeAt: 0 }) as any,
        });

        await expect(SyncService.restoreDataSnapshot('data.2026-07-31.snapshot.json')).resolves.toEqual({ success: true });

        expect(persisted?.tasks[0]?.attachments?.[0]).toMatchObject({ uri: '/data/x.pdf', localStatus: 'missing' });
        expect(findPendingAttachmentUploads(persisted!)).toEqual([]);
    });

    it('holds snapshot restore behind pending saves through the refresh', async () => {
        const events: string[] = [];
        let releaseFlush!: () => void;
        const flushPendingSave = vi.fn(() => {
            events.push('flush');
            return new Promise<void>((resolve) => {
                releaseFlush = resolve;
            });
        });
        const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
            events.push(command);
            if (command === 'get_data' || command === 'read_data_snapshot') return emptyAppData();
            if (command === 'create_data_snapshot') return 'data.recovery.snapshot.json';
            if (command === 'save_data') return args?.data;
            throw new Error(`Unexpected native command: ${command}`);
        });
        const fetchData = vi.fn(async () => {
            events.push('fetch');
        });
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
            flushPendingSave,
            getStoreState: () => ({ fetchData, lastDataChangeAt: 0 }) as any,
        });

        const restore = SyncService.restoreDataSnapshot('data.2026-07-31.snapshot.json');
        await Promise.resolve();
        await Promise.resolve();
        expect(events).toEqual(['flush']);

        releaseFlush();
        await expect(restore).resolves.toEqual({ success: true });
        expect(events).toEqual(['flush', 'get_data', 'read_data_snapshot', 'create_data_snapshot', 'save_data', 'fetch']);
        expect(invoke).toHaveBeenCalledWith('read_data_snapshot', {
            snapshotFileName: 'data.2026-07-31.snapshot.json',
        });
    });

    it('waits for an active sync write window before restoring a snapshot', async () => {
        const events: string[] = [];
        let releaseSync!: () => void;
        const activeSync = __syncServiceTestUtils.runSyncRestoreExclusiveForTests(async () => {
            events.push('sync:start');
            await new Promise<void>((resolve) => {
                releaseSync = resolve;
            });
            events.push('sync:end');
        });
        const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
            events.push(command);
            if (command === 'get_data' || command === 'read_data_snapshot') return emptyAppData();
            if (command === 'create_data_snapshot') return 'data.recovery.snapshot.json';
            if (command === 'save_data') return args?.data;
            throw new Error(`Unexpected native command: ${command}`);
        });
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
            flushPendingSave: vi.fn(async () => {
                events.push('flush');
            }),
            getStoreState: () => ({
                fetchData: vi.fn(async () => {
                    events.push('fetch');
                }),
                lastDataChangeAt: 0,
            }) as any,
        });

        const restore = SyncService.restoreDataSnapshot('data.2026-07-31.snapshot.json');
        await Promise.resolve();
        await Promise.resolve();
        expect(events).toEqual(['sync:start']);

        const releaseTransition = acquireWorkspaceTransitionLock();
        expect(releaseTransition).not.toBeNull();
        const idle = SyncService.waitForSyncIdle(1_000);
        try {
            releaseSync();
            await activeSync;
            await expect(restore).resolves.toEqual({ success: true });
            await expect(idle).resolves.toBe(true);
        } finally {
            releaseTransition?.();
        }
        expect(events).toEqual([
            'sync:start',
            'sync:end',
            'flush',
            'get_data',
            'read_data_snapshot',
            'create_data_snapshot',
            'save_data',
            'fetch',
        ]);
    });

    it.each(['read_data_snapshot', 'create_data_snapshot', 'save_data'])(
        'does not report restore success when %s fails', async (failedCommand) => {
            const commands: string[] = [];
            const logInfo = vi.fn(async () => null);
            const fetchData = vi.fn(async () => {});
            const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
                commands.push(command);
                if (command === failedCommand) throw new Error(`${command} failed`);
                if (command === 'get_data' || command === 'read_data_snapshot') return emptyAppData();
                if (command === 'create_data_snapshot') return 'data.recovery.snapshot.json';
                if (command === 'save_data') return args?.data;
                throw new Error(`Unexpected native command: ${command}`);
            });
            __syncServiceTestUtils.setDependenciesForTests({
                isTauriRuntime: () => true,
                invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
                flushPendingSave: vi.fn(async () => {}),
                getStoreState: () => ({ fetchData, lastDataChangeAt: 0 }) as any,
                logInfo,
            });

            await expect(SyncService.restoreDataSnapshot('data.2026-07-31.snapshot.json'))
                .resolves.toEqual({ success: false, error: `${failedCommand} failed` });
            expect(commands).not.toContain('restore_data_snapshot');
            expect(fetchData).not.toHaveBeenCalled();
            expect(logInfo).not.toHaveBeenCalledWith(
                'Recovery snapshot restore committed',
                expect.anything(),
            );
        },
    );

    it('aborts restore on a changed native baseline and prepares again on retry', async () => {
        let current = emptyAppData();
        const snapshot = emptyAppData();
        const fetchData = vi.fn(async () => {});
        const logInfo = vi.fn(async () => null);
        const baselines: AppData[] = [];
        const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'get_data') return current;
            if (command === 'read_data_snapshot') return snapshot;
            if (command === 'create_data_snapshot') return 'data.recovery.snapshot.json';
            if (command === 'save_data') {
                baselines.push(args?.expectedData as AppData);
                if (baselines.length === 1) {
                    current = { ...current, settings: { theme: 'dark' } };
                    throw new Error('Local data changed during restore. Please try again.');
                }
                expect(args?.expectedData).toEqual(current);
                return args?.data;
            }
            throw new Error(`Unexpected native command: ${command}`);
        });
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
            flushPendingSave: vi.fn(async () => {}),
            getStoreState: () => ({ fetchData, lastDataChangeAt: 0 }) as any,
            logInfo,
        });
        await expect(SyncService.restoreDataSnapshot('data.2026-07-31.snapshot.json'))
            .resolves.toMatchObject({ success: false, error: expect.stringContaining('Local data changed') });
        expect(fetchData).not.toHaveBeenCalled();
        expect(logInfo).not.toHaveBeenCalled();
        await expect(SyncService.restoreDataSnapshot('data.2026-07-31.snapshot.json'))
            .resolves.toEqual({ success: true });
        expect(baselines[0]).not.toEqual(baselines[1]);
        expect(fetchData).toHaveBeenCalledOnce();
    });

    it('reports a committed restore when reload fails after exact persistence', async () => {
        const commands: string[] = [];
        const logInfo = vi.fn(async () => null);
        const fetchData = vi.fn(async (options: { silent: boolean; throwOnError: boolean }) => {
            expect(options).toEqual({ silent: true, throwOnError: true });
            throw new Error('reload failed');
        });
        const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
            commands.push(command);
            if (command === 'get_data' || command === 'read_data_snapshot') return emptyAppData();
            if (command === 'create_data_snapshot') return 'data.recovery.snapshot.json';
            if (command === 'save_data') return args?.data;
            throw new Error(`Unexpected native command: ${command}`);
        });
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
            flushPendingSave: vi.fn(async () => {}),
            getStoreState: () => ({ fetchData, lastDataChangeAt: 0 }) as any,
            logInfo,
        });

        const result = await SyncService.restoreDataSnapshot('data.2026-07-31.snapshot.json');
        expect(result).toMatchObject({ success: false });
        expect(result.error).toContain('Data was saved');
        expect(commands).toContain('save_data');
        expect(logInfo).not.toHaveBeenCalled();
    });

    it.each(['cloud', 'webdav'] as const)('clears WebDAV settings while preserving an active %s backend safely', async (backend) => {
        __syncServiceTestUtils.setDependenciesForTests({ isTauriRuntime: () => false });
        localStorage.setItem(SYNC_BACKEND_KEY, backend);
        localStorage.setItem(WEBDAV_URL_KEY, 'https://dav.example.com');
        localStorage.setItem(WEBDAV_USERNAME_KEY, 'old-account');
        sessionStorage.setItem(WEBDAV_PASSWORD_KEY, 'old-secret');
        localStorage.setItem(WEBDAV_PASSWORD_KEY, 'legacy-secret');
        localStorage.setItem(CLOUD_URL_KEY, 'https://cloud.example.com');
        sessionStorage.setItem(CLOUD_TOKEN_KEY, 'cloud-secret');
        const logInfo = vi.fn(async () => null);
        __syncServiceTestUtils.setDependenciesForTests({ logInfo });

        const cleared = await SyncService.clearWebDavConfig();

        expect(cleared.backend).toBe(backend === 'webdav' ? 'off' : 'cloud');
        expect(cleared.webdav).toMatchObject({ url: '', username: '', password: '', hasPassword: false });
        expect(sessionStorage.getItem(WEBDAV_PASSWORD_KEY)).toBeNull();
        expect(localStorage.getItem(WEBDAV_PASSWORD_KEY)).toBeNull();
        expect(cleared.cloud).toMatchObject({ url: 'https://cloud.example.com', token: 'cloud-secret' });
        expect(SyncService.getLastKnownSyncSelection().configuration).toEqual(cleared);
        expect(logInfo).toHaveBeenCalledWith('WebDAV settings cleared', {
            scope: 'sync', extra: { releaseCheck: 'v1.3.5/webdav-settings-clear', backend: cleared.backend, outcome: 'cleared' },
        });
    });

    it('waits for the active sync configuration operation before clearing WebDAV settings', async () => {
        __syncServiceTestUtils.setDependenciesForTests({ isTauriRuntime: () => false });
        localStorage.setItem(WEBDAV_URL_KEY, 'https://dav.example.com');
        let release!: () => void;
        const blocker = __syncServiceTestUtils.runSyncRestoreExclusiveForTests(() => new Promise<void>((resolve) => { release = resolve; }));
        const clear = SyncService.clearWebDavConfig();
        await waitForAssertion(() => expect(release).toBeDefined());
        expect(localStorage.getItem(WEBDAV_URL_KEY)).toBe('https://dav.example.com');
        release();
        await blocker;
        expect((await clear).webdav.url).toBe('');
    });

    it.each([
        { backend: 'cloud' as const, lostResponse: false, newerLegacy: false },
        { backend: 'webdav' as const, lostResponse: false, newerLegacy: false },
        { backend: 'cloud' as const, lostResponse: true, newerLegacy: false },
        { backend: 'webdav' as const, lostResponse: true, newerLegacy: false },
        { backend: 'cloud' as const, lostResponse: false, newerLegacy: true },
    ])('verifies native WebDAV removal: $backend, lost response $lostResponse, newer legacy $newerLegacy', async ({ backend, lostResponse, newerLegacy }) => {
        localStorage.setItem(SYNC_BACKEND_KEY, 'webdav');
        localStorage.setItem(WEBDAV_URL_KEY, 'https://legacy-dav.example.com');
        localStorage.setItem(WEBDAV_USERNAME_KEY, 'legacy-account');
        localStorage.setItem(WEBDAV_PASSWORD_KEY, 'legacy-secret');
        sessionStorage.setItem(WEBDAV_PASSWORD_KEY, 'legacy-session-secret');
        let snapshot = {
            backend: backend as SyncBackend, syncPath: '', cloudProvider: 'selfhosted' as const,
            webdav: { url: 'https://old-dav.example.com', username: 'old-account', password: null as string | null,
                passwordAuthority: 'opaque' as 'opaque' | 'known', hasPassword: true, allowInsecureHttp: false, allowWeakFingerprint: true },
            cloud: { url: 'https://cloud.example.com', token: null, tokenAuthority: 'opaque' as const, rememberToken: true, allowInsecureHttp: false },
        };
        const originalCloud = structuredClone(snapshot.cloud);
        const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'recover_dropbox_credentials_before_sync_configuration') return true;
            if (command === 'get_sync_backend') return snapshot.backend;
            if (command === 'get_webdav_config') return snapshot.webdav;
            if (command === 'get_sync_configuration_snapshot') {
                if (snapshot.backend === 'webdav' && snapshot.webdav.passwordAuthority === 'opaque') throw new Error('old binding mismatch');
                return structuredClone(snapshot);
            }
            if (command === 'set_webdav_config') {
                expect(args).toMatchObject({ url: '', username: '', password: '', replacePassword: true });
                snapshot = { ...snapshot, backend: backend === 'webdav' ? 'off' : backend,
                    webdav: { ...snapshot.webdav, url: '', username: '', password: '', passwordAuthority: 'known', hasPassword: false } };
                if (newerLegacy) {
                    localStorage.setItem(WEBDAV_URL_KEY, 'https://newer-dav.example.com');
                    localStorage.setItem(WEBDAV_PASSWORD_KEY, 'newer-secret');
                    sessionStorage.setItem(WEBDAV_PASSWORD_KEY, 'newer-session-secret');
                }
                if (lostResponse) throw new Error('clear response lost');
                return;
            }
            throw new Error(`Unexpected command: ${command}`);
        });
        __syncServiceTestUtils.setDependenciesForTests({ isTauriRuntime: () => true, invoke: invoke as never });
        let cleared;
        if (lostResponse) {
            await expect(SyncService.clearWebDavConfig()).rejects.toThrow('clear response lost');
            cleared = SyncService.getLastKnownSyncSelection().configuration!;
        } else {
            cleared = await SyncService.clearWebDavConfig();
        }
        expect(cleared.backend).toBe(backend === 'webdav' ? 'off' : backend);
        expect(cleared.cloud).toEqual(originalCloud);
        expect(localStorage.getItem(WEBDAV_URL_KEY)).toBe(newerLegacy ? 'https://newer-dav.example.com' : null);
        expect(localStorage.getItem(WEBDAV_PASSWORD_KEY)).toBe(newerLegacy ? 'newer-secret' : null);
        expect(sessionStorage.getItem(WEBDAV_PASSWORD_KEY)).toBe(newerLegacy ? 'newer-session-secret' : null);
        expect(localStorage.getItem(SYNC_BACKEND_KEY)).toBeNull();
        expect(invoke).toHaveBeenCalledWith('get_sync_configuration_snapshot', { requireWebdavPassword: !lostResponse, requireCloudToken: false });
    });

    it('refreshes a durably disabled backend without reporting success when native clear fails', async () => {
        const logInfo = vi.fn(async () => null);
        localStorage.setItem(WEBDAV_URL_KEY, 'https://legacy-dav.example.com');
        localStorage.setItem(WEBDAV_PASSWORD_KEY, 'legacy-secret');
        const previous = {
            backend: 'webdav' as SyncBackend, syncPath: '', cloudProvider: 'selfhosted',
            webdav: { url: 'https://dav.example.com', username: 'old-account', password: 'old-secret', passwordAuthority: 'known', hasPassword: true },
            cloud: { url: '', token: '', tokenAuthority: 'known' },
        };
        const invoke = vi.fn(async (command: string) => {
            if (command === 'recover_dropbox_credentials_before_sync_configuration') return true;
            if (command === 'get_sync_backend') return previous.backend;
            if (command === 'get_sync_configuration_snapshot') return structuredClone(previous);
            if (command === 'set_webdav_config') previous.backend = 'off';
            throw new Error('native clear failed');
        });
        __syncServiceTestUtils.setDependenciesForTests({ isTauriRuntime: () => true, invoke: invoke as never, logInfo });
        await expect(SyncService.clearWebDavConfig()).rejects.toThrow('native clear failed');
        expect(SyncService.getLastKnownSyncSelection().backend).toBe('off');
        expect(localStorage.getItem(WEBDAV_URL_KEY)).toBe('https://legacy-dav.example.com');
        expect(localStorage.getItem(WEBDAV_PASSWORD_KEY)).toBe('legacy-secret');
        expect(logInfo).not.toHaveBeenCalled();
    });

    it('rejects a native clear whose strict snapshot cannot prove removal', async () => {
        const logInfo = vi.fn(async () => null);
        const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'recover_dropbox_credentials_before_sync_configuration') return true;
            if (command === 'set_webdav_config') return;
            if (command === 'get_sync_backend') return 'cloud';
            if (command === 'get_sync_configuration_snapshot') {
                if (args?.requireWebdavPassword) throw new Error('secret readback failed');
                return { backend: 'cloud', webdav: { url: '', username: '', passwordAuthority: 'opaque', hasPassword: null } };
            }
            throw new Error(`Unexpected command: ${command}`);
        });
        __syncServiceTestUtils.setDependenciesForTests({ isTauriRuntime: () => true, invoke: invoke as never, logInfo });
        await expect(SyncService.clearWebDavConfig()).rejects.toThrow('secret readback failed');
        expect(logInfo).not.toHaveBeenCalled();
    });

    it.each([
        {
            name: 'sync backend',
            label: 'Failed to set sync backend',
            save: () => SyncService.setSyncBackend('webdav'),
        },
        {
            name: 'WebDAV config',
            label: 'Failed to set WebDAV config',
            save: () => SyncService.setWebDavConfig({ url: 'https://dav.example.com' }),
        },
        {
            name: 'self-hosted config',
            label: 'Failed to set Self-Hosted config',
            save: () => SyncService.setCloudConfig({ url: 'https://sync.example.com' }),
        },
    ])('rejects when native $name persistence fails', async ({ label, save }) => {
        const persistenceError = new Error('native config write failed');
        const invoke = vi.fn(async (command: string) => {
            if (command === 'recover_dropbox_credentials_before_sync_configuration') return true;
            throw persistenceError;
        });
        const reportError = vi.fn();
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
            reportError,
        });

        await expect(save()).rejects.toBe(persistenceError);
        expect(reportError).toHaveBeenCalledWith(label, persistenceError);
    });

    it('marks direct sync save_data writes as local writes', async () => {
        const invoke = vi.fn(async () => undefined);
        const data: AppData = {
            tasks: [],
            projects: [],
            sections: [],
            areas: [],
            settings: {},
        };
        markLocalWriteMock.mockReset();
        markLocalSqliteWriteMock.mockReset();
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
            markLocalWrite: markLocalWriteMock as unknown as (data?: AppData) => void,
            markLocalSqliteWrite: markLocalSqliteWriteMock as unknown as () => void,
        });

        await __syncServiceTestUtils.persistLocalDataForTests(data);

        expect(markLocalWriteMock).toHaveBeenCalledWith(data);
        expect(markLocalSqliteWriteMock).toHaveBeenCalledTimes(2);
        expect(invoke).toHaveBeenCalledWith('save_data', { data });
    });

    it('persists Tauri sync status outside the data snapshot', async () => {
        const invoke = vi.fn(async (command: string, _args?: Record<string, unknown>) => {
            throw new Error(`unexpected command: ${command}`);
        });
        const updateSettings = vi.fn(async () => undefined);
        const flushPendingSave = vi.fn(async () => undefined);
        markLocalWriteMock.mockReset();
        markLocalSqliteWriteMock.mockReset();
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
            flushPendingSave,
            getStoreState: () => ({
                updateSettings,
                lastDataChangeAt: 123,
                settings: {},
            }) as any,
            markLocalWrite: markLocalWriteMock as unknown as (data?: AppData) => void,
            markLocalSqliteWrite: markLocalSqliteWriteMock as unknown as () => void,
        });

        const result = await (SyncService as any).persistSuccessfulSyncStatus(
            'success',
            '2026-06-12T00:00:00.000Z',
        );

        expect(result).toBe(true);
        expect(updateSettings).not.toHaveBeenCalled();
        expect(flushPendingSave).not.toHaveBeenCalled();
        expect(invoke).not.toHaveBeenCalled();
        expect(JSON.parse(localStorage.getItem('mindwtr-local-sync-status-v1') ?? '{}')).toMatchObject({
            lastSyncAt: '2026-06-12T00:00:00.000Z',
            lastSyncStatus: 'success',
        });
        expect(markLocalWriteMock).not.toHaveBeenCalled();
        expect(markLocalSqliteWriteMock).not.toHaveBeenCalled();
    });

    it('keeps browser self-hosted tokens session-only by default', async () => {
        await SyncService.setCloudConfig({
            url: 'https://sync.example.com',
            token: 'session-secret',
            allowInsecureHttp: false,
        });

        expect(sessionStorage.getItem(CLOUD_TOKEN_KEY)).toBe('session-secret');
        expect(localStorage.getItem(CLOUD_TOKEN_KEY)).toBeNull();
        expect(localStorage.getItem(CLOUD_REMEMBER_TOKEN_KEY)).toBeNull();
        expect(await SyncService.getCloudConfig()).toMatchObject({
            url: 'https://sync.example.com',
            token: 'session-secret',
            rememberToken: false,
        });

        sessionStorage.clear();

        expect(await SyncService.getCloudConfig()).toMatchObject({
            url: 'https://sync.example.com',
            token: '',
            rememberToken: false,
        });
    });

    it('persists browser self-hosted tokens when remember token is enabled', async () => {
        await SyncService.setCloudConfig({
            url: 'https://sync.example.com',
            token: 'persistent-secret',
            rememberToken: true,
            allowInsecureHttp: false,
        });

        expect(localStorage.getItem(CLOUD_TOKEN_KEY)).toBe('persistent-secret');
        expect(localStorage.getItem(CLOUD_REMEMBER_TOKEN_KEY)).toBe('true');
        expect(sessionStorage.getItem(CLOUD_TOKEN_KEY)).toBeNull();

        sessionStorage.clear();

        expect(await SyncService.getCloudConfig()).toMatchObject({
            url: 'https://sync.example.com',
            token: 'persistent-secret',
            rememberToken: true,
        });
    });

    it('defaults cloud provider to selfhosted and persists selection', async () => {
        expect(await SyncService.getCloudProvider()).toBe('selfhosted');
        await SyncService.setCloudProvider('dropbox');
        expect(await SyncService.getCloudProvider()).toBe('dropbox');
        await SyncService.setCloudProvider('selfhosted');
        expect(await SyncService.getCloudProvider()).toBe('selfhosted');
    });

    it('lets an attachment the server refused 3 times upload again after a sync settings change', async () => {
        const refused: Attachment = {
            id: 'attachment-refused', kind: 'file', title: 'photo.jpg', uri: '/local/photo.jpg',
            localStatus: 'available', createdAt: '2026-12-10T00:00:00.000Z', updatedAt: '2026-12-10T00:00:00.000Z',
        };
        for (const change of [
            () => SyncService.setSyncBackend('webdav'),
            () => SyncService.setWebDavConfig({ url: 'https://dav.example.com' }),
            () => SyncService.setCloudConfig({ url: 'https://cloud.example.com' }),
            () => SyncService.setCloudProvider('selfhosted'),
        ]) {
            for (let attempt = 0; attempt < 3; attempt += 1) recordNeverUploadedAttachmentRefusal(refused);
            expect(isNeverUploadedAttachmentRefusedHere(refused)).toBe(true);
            await change();
            expect(isNeverUploadedAttachmentRefusedHere(refused)).toBe(false);
        }
    });

    it('lets refused attachments upload again only after a sync settings write succeeds', async () => {
        const refused: Attachment = {
            id: 'attachment-refused', kind: 'file', title: 'photo.jpg', uri: '/local/photo.jpg',
            localStatus: 'available', createdAt: '2026-12-10T00:00:00.000Z', updatedAt: '2026-12-10T00:00:00.000Z',
        };
        const refuseThreeTimes = () => {
            for (let attempt = 0; attempt < 3; attempt += 1) recordNeverUploadedAttachmentRefusal(refused);
        };
        const configDeps = (write: 'fails' | 'succeeds', isTauriRuntimeEnv = true) => ({
            isTauriRuntimeEnv: () => isTauriRuntimeEnv,
            maybeMigrateLegacyLocalStorageToConfig: async () => {},
            reportError: vi.fn(),
            startFileWatcher: async () => {},
            invokeNative: async <T,>(command: string): Promise<T> => {
                if (write === 'fails') throw new Error('Keyring unavailable');
                if (command === 'get_sync_cloud_provider') return 'dropbox' as T;
                if (command === 'set_sync_path') return { success: true, path: '/sync' } as T;
                return undefined as T;
            },
        });
        type Deps = ReturnType<typeof configDeps>;
        const writers: Array<[string, (deps: Deps) => Promise<unknown>]> = [
            ['backend', (deps) => writeSyncBackend('webdav', deps)],
            ['webdav', (deps) => writeWebDavConfig({ url: 'https://dav.example.com' }, deps)],
            ['cloud', (deps) => writeCloudConfig({ url: 'https://cloud.example.com' }, deps)],
            ['provider', (deps) => writeCloudProvider('dropbox', deps)],
            ['sync path', (deps) => writeSyncPath('/sync', deps)],
            ['clear sync path', (deps) => clearSyncPath(deps)],
            ['dropbox app key', () => writeDropboxAppKey('')],
        ];
        const refusedAfter = async (write: () => Promise<unknown>) => {
            refuseThreeTimes();
            await write().catch(() => undefined);
            return isNeverUploadedAttachmentRefusedHere(refused);
        };

        for (const [name, write] of writers) {
            expect([name, await refusedAfter(() => write(configDeps('fails')))]).toEqual(
                [name, name !== 'dropbox app key'],
            );
            expect([name, await refusedAfter(() => write(configDeps('succeeds')))]).toEqual([name, false]);
        }
        expect(await refusedAfter(() => writeSyncPath('/sync', configDeps('succeeds', false)))).toBe(true);
        expect(await refusedAfter(() => writeSyncPath('/sync', {
            ...configDeps('succeeds'),
            invokeNative: async <T,>() => ({ success: false, path: '' }) as T,
        }))).toBe(true);
    });

    it('treats Dropbox app key as build-time config', async () => {
        const baseline = await SyncService.getDropboxAppKey();
        await SyncService.setDropboxAppKey('abc123');
        expect(await SyncService.getDropboxAppKey()).toBe(baseline);
        await SyncService.setDropboxAppKey('');
        expect(await SyncService.getDropboxAppKey()).toBe(baseline);
    });

    it('settles native recovery before staging OAuth after renderer lifecycle state was lost', async () => {
        const events: string[] = [];
        const invoke = vi.fn(async (command: string) => {
            events.push(command);
            if (command === 'recover_dropbox_credentials_before_sync_configuration') return true;
            if (command === 'connect_dropbox') return 'opaque-candidate-handle';
            if (command === 'get_dropbox_access_token') return 'candidate-access-token';
            return undefined;
        });
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
        });

        await expect(SyncService.connectDropbox('client-id')).resolves.toBe('opaque-candidate-handle');
        await expect(SyncService.getDropboxAccessToken('client-id', {
            credentialHandle: 'opaque-candidate-handle',
            forceRefresh: true,
        })).resolves.toBe('candidate-access-token');

        expect((SyncService as any).pendingDropboxFinalizeHandles.size).toBe(0);
        expect(events.slice(0, 2)).toEqual([
            'recover_dropbox_credentials_before_sync_configuration',
            'connect_dropbox',
        ]);
        expect(invoke).toHaveBeenNthCalledWith(2, 'connect_dropbox', { clientId: 'client-id' });
        expect(invoke).toHaveBeenNthCalledWith(3, 'get_dropbox_access_token', {
            clientId: 'client-id',
            credentialHandle: 'opaque-candidate-handle',
            forceRefresh: true,
        });
    });

    it('does not start Dropbox OAuth when native recovery fails', async () => {
        const events: string[] = [];
        const invoke = vi.fn(async (command: string) => {
            events.push(command);
            if (command === 'recover_dropbox_credentials_before_sync_configuration') {
                throw new Error('native Dropbox recovery failed');
            }
            throw new Error(`Unexpected command: ${command}`);
        });
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
        });

        await expect(SyncService.connectDropbox('client-id')).rejects.toThrow(
            'native Dropbox recovery failed',
        );

        expect(events).toEqual(['recover_dropbox_credentials_before_sync_configuration']);
        expect(SyncService.getPendingDropboxCredentialHandleForSession()).toBeNull();
    });

    it('keeps attachment cleanup token resolution on the staged Dropbox account', async () => {
        const invoke = vi.fn(async (command: string) => {
            if (command === 'get_dropbox_access_token') return 'candidate-access-token';
            return undefined;
        });
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
        });

        await expect(__syncServiceTestUtils.runSyncRestoreExclusiveForTests(() => (
            __syncServiceTestUtils.resolveDropboxCleanupTokenForTests(
                'client-id',
                'opaque-candidate-handle',
                true,
            )
        ))).resolves.toBe('candidate-access-token');

        expect(invoke).toHaveBeenCalledWith('get_dropbox_access_token', {
            clientId: 'client-id',
            credentialHandle: 'opaque-candidate-handle',
            forceRefresh: true,
        });
    });

    it('durably disables an active Dropbox backend before revoking its tokens', async () => {
        let backend: SyncBackend = 'cloud';
        const events: string[] = [];
        const snapshot = () => ({
            backend,
            cloudProvider: 'dropbox' as const,
            syncPath: '',
            webdav: {
                url: '',
                username: '',
                password: null,
                passwordAuthority: 'opaque' as const,
                hasPassword: null,
                allowInsecureHttp: false,
                allowWeakFingerprint: true,
            },
            cloud: {
                url: '',
                token: null,
                tokenAuthority: 'opaque' as const,
                allowInsecureHttp: false,
                rememberToken: false,
            },
        });
        const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
            events.push(command);
            if (command === 'recover_dropbox_credentials_before_sync_configuration') return true;
            if (command === 'get_sync_configuration_snapshot') return snapshot();
            if (command === 'set_sync_backend') {
                backend = args?.backend as SyncBackend;
                return undefined;
            }
            if (command === 'get_sync_backend') return backend;
            if (command === 'disconnect_dropbox') return true;
            return undefined;
        });
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
        });
        (SyncService as any).didMigrate = true;

        await SyncService.disconnectDropbox('client-id');

        expect(backend).toBe('off');
        expect(events.indexOf('set_sync_backend')).toBeGreaterThan(events.indexOf('get_sync_configuration_snapshot'));
        expect(events.lastIndexOf('get_sync_configuration_snapshot')).toBeGreaterThan(events.indexOf('set_sync_backend'));
        expect(events.indexOf('disconnect_dropbox')).toBeGreaterThan(events.lastIndexOf('get_sync_configuration_snapshot'));
    });

    it('does not revoke Dropbox tokens when disabling the active backend fails', async () => {
        const invoke = vi.fn(async (command: string) => {
            if (command === 'recover_dropbox_credentials_before_sync_configuration') return true;
            if (command === 'get_sync_configuration_snapshot') {
                return {
                    backend: 'cloud',
                    cloudProvider: 'dropbox',
                    syncPath: '',
                    webdav: {
                        url: '',
                        username: '',
                        password: null,
                        passwordAuthority: 'opaque',
                        hasPassword: null,
                        allowInsecureHttp: false,
                        allowWeakFingerprint: true,
                    },
                    cloud: {
                        url: '',
                        token: null,
                        tokenAuthority: 'opaque',
                        allowInsecureHttp: false,
                        rememberToken: false,
                    },
                };
            }
            if (command === 'set_sync_backend') throw new Error('disk full');
            return undefined;
        });
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
        });
        (SyncService as any).didMigrate = true;

        await expect(SyncService.disconnectDropbox('client-id')).rejects.toThrow('disk full');
        expect(invoke.mock.calls.some(([command]) => command === 'disconnect_dropbox')).toBe(false);
    });

    it('serializes Dropbox disconnect and reconnect so an older disconnect cannot lose the new handle', async () => {
        let releaseDisconnect!: () => void;
        const disconnectGate = new Promise<void>((resolve) => {
            releaseDisconnect = resolve;
        });
        const events: string[] = [];
        const invoke = vi.fn(async (command: string) => {
            if (command === 'recover_dropbox_credentials_before_sync_configuration') return true;
            if (command === 'get_sync_configuration_snapshot') {
                return {
                    backend: 'off',
                    cloudProvider: 'dropbox',
                    syncPath: '',
                    webdav: {
                        url: '',
                        username: '',
                        password: null,
                        passwordAuthority: 'opaque',
                        hasPassword: null,
                        allowInsecureHttp: false,
                        allowWeakFingerprint: true,
                    },
                    cloud: {
                        url: '',
                        token: null,
                        tokenAuthority: 'opaque',
                        allowInsecureHttp: false,
                        rememberToken: false,
                    },
                };
            }
            if (command === 'disconnect_dropbox') {
                events.push('disconnect:start');
                await disconnectGate;
                events.push('disconnect:finish');
                return true;
            }
            if (command === 'connect_dropbox') {
                events.push('connect');
                return 'new-opaque-handle';
            }
            return undefined;
        });
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
        });

        const disconnect = SyncService.disconnectDropbox('client-id');
        await waitForAssertion(() => expect(events).toContain('disconnect:start'));
        const reconnect = SyncService.connectDropbox('client-id');
        await new Promise((resolve) => setTimeout(resolve, 0));
        const connectedBeforeDisconnectFinished = events.includes('connect');

        releaseDisconnect();
        await expect(disconnect).resolves.toBeUndefined();
        await expect(reconnect).resolves.toBe('new-opaque-handle');
        expect(connectedBeforeDisconnectFinished).toBe(false);
        expect(events).toEqual(['disconnect:start', 'disconnect:finish', 'connect']);
        expect(SyncService.getPendingDropboxCredentialHandleForSession()).toBe('new-opaque-handle');
    });

    it('queues staged credential cleanup behind an in-flight configuration transaction', async () => {
        let releaseConfigurationRead!: () => void;
        const configurationReadGate = new Promise<void>((resolve) => {
            releaseConfigurationRead = resolve;
        });
        const events: string[] = [];
        let firstConfigurationRead = true;
        const snapshot = {
            backend: 'off' as const,
            cloudProvider: 'selfhosted' as const,
            syncPath: '',
            webdav: {
                url: '',
                username: '',
                password: null,
                passwordAuthority: 'opaque' as const,
                hasPassword: null,
                allowInsecureHttp: false,
                allowWeakFingerprint: true,
            },
            cloud: {
                url: '',
                token: null,
                tokenAuthority: 'opaque' as const,
                allowInsecureHttp: false,
                rememberToken: false,
            },
        };
        const invoke = vi.fn(async (command: string) => {
            if (command === 'recover_dropbox_credentials_before_sync_configuration') return true;
            if (command === 'get_sync_configuration_snapshot') {
                if (firstConfigurationRead) {
                    firstConfigurationRead = false;
                    events.push('transaction:start');
                    await configurationReadGate;
                }
                return snapshot;
            }
            if (command === 'get_sync_backend') return 'off';
            if (command === 'discard_staged_dropbox_credentials') {
                events.push('credential:discard');
                return true;
            }
            return undefined;
        });
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
        });
        (SyncService as any).didMigrate = true;
        SyncService.rememberPendingDropboxCredentialHandleForSession('opaque-candidate-handle');
        const appKeySpy = vi.spyOn(SyncService, 'getDropboxAppKey').mockResolvedValue('client-id');

        const transaction = SyncService.commitProvenSyncConfiguration({ backend: 'off' });
        await waitForAssertion(() => expect(events).toContain('transaction:start'));
        const cleanup = SyncService.resolvePendingDropboxCredentialForSession('opaque-candidate-handle');
        await new Promise((resolve) => setTimeout(resolve, 0));
        const cleanupStartedBeforeTransactionFinished = events.includes('credential:discard');

        releaseConfigurationRead();
        await expect(transaction).resolves.toEqual({
            committed: true,
            cleanupPending: false,
            handleFinalized: true,
        });
        await expect(cleanup).resolves.toBeUndefined();
        appKeySpy.mockRestore();

        expect(cleanupStartedBeforeTransactionFinished).toBe(false);
        expect(events).toContain('credential:discard');
        expect(SyncService.getPendingDropboxCredentialHandleForSession()).toBeNull();
    });

    it('queues Dropbox status and connection tests behind credential promotion without nesting the token queue', async () => {
        let releasePromotion!: () => void;
        const promotionGate = new Promise<void>((resolve) => {
            releasePromotion = resolve;
        });
        let backend: SyncBackend = 'cloud';
        let cloudProvider = 'dropbox' as const;
        const events: string[] = [];
        const snapshot = () => ({
            backend,
            cloudProvider,
            syncPath: '',
            webdav: {
                url: '',
                username: '',
                password: null,
                passwordAuthority: 'opaque' as const,
                hasPassword: null,
                allowInsecureHttp: false,
                allowWeakFingerprint: true,
            },
            cloud: {
                url: '',
                token: null,
                tokenAuthority: 'opaque' as const,
                allowInsecureHttp: false,
                rememberToken: false,
            },
        });
        const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'get_sync_configuration_snapshot') {
                events.push('snapshot:native');
                return snapshot();
            }
            if (command === 'get_sync_backend') return backend;
            if (command === 'set_sync_backend') {
                backend = args?.backend as SyncBackend;
                events.push(`backend:${backend}`);
                return undefined;
            }
            if (command === 'set_sync_cloud_provider') {
                cloudProvider = args?.provider as typeof cloudProvider;
                return true;
            }
            if (command === 'get_sync_cloud_provider') return cloudProvider;
            if (command === 'promote_staged_dropbox_credentials') {
                events.push('promotion:start');
                await promotionGate;
                events.push('promotion:finish');
                return true;
            }
            if (command === 'finalize_staged_dropbox_credentials') {
                events.push('promotion:finalize');
                return true;
            }
            if (command === 'is_dropbox_connected') {
                events.push('status:native');
                return true;
            }
            if (command === 'get_dropbox_access_token') {
                events.push('test:token');
                if (args?.credentialHandle) {
                    throw new Error('finalized candidate handle is invalid');
                }
                return 'durable-access-token';
            }
            return undefined;
        });
        const fetchSpy = vi.fn(async () => new Response('{}', { status: 200 }));
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
            getTauriFetch: async () => fetchSpy as unknown as typeof fetch,
        });
        (SyncService as any).didMigrate = true;
        SyncService.rememberPendingDropboxCredentialHandleForSession('opaque-candidate-handle');
        const appKeySpy = vi.spyOn(SyncService, 'getDropboxAppKey').mockResolvedValue('client-id');

        const commit = SyncService.commitProvenSyncConfiguration({
            backend: 'cloud',
            cloudProvider: 'dropbox',
            dropboxCredentialHandle: 'opaque-candidate-handle',
        });
        await waitForAssertion(() => expect(events).toContain('promotion:start'));
        const status = SyncService.isDropboxConnected('client-id');
        const test = SyncService.testDropboxConnection('client-id', {
            credentialHandle: 'opaque-candidate-handle',
        });
        const snapshotReadsBeforeRemount = events.filter((event) => event === 'snapshot:native').length;
        const remountSnapshot = SyncService.getPersistedSyncConfigurationSnapshot();
        await new Promise((resolve) => setTimeout(resolve, 0));
        const statusEnteredDuringPromotion = events.includes('status:native');
        const testEnteredDuringPromotion = events.includes('test:token');
        const remountReadEnteredDuringPromotion = events.filter(
            (event) => event === 'snapshot:native',
        ).length > snapshotReadsBeforeRemount;

        releasePromotion();
        await expect(commit).resolves.toEqual({
            committed: true,
            cleanupPending: false,
            handleFinalized: true,
        });
        await expect(status).resolves.toBe(true);
        await expect(test).resolves.toBeUndefined();
        await expect(remountSnapshot).resolves.toMatchObject({
            backend: 'cloud',
            cloudProvider: 'dropbox',
        });
        appKeySpy.mockRestore();

        expect(statusEnteredDuringPromotion).toBe(false);
        expect(testEnteredDuringPromotion).toBe(false);
        expect(remountReadEnteredDuringPromotion).toBe(false);
        expect(events.indexOf('status:native')).toBeGreaterThan(events.indexOf('promotion:finalize'));
        expect(events.indexOf('test:token')).toBeGreaterThan(events.indexOf('status:native'));
        expect(invoke).toHaveBeenCalledWith('get_dropbox_access_token', {
            clientId: 'client-id',
            credentialHandle: undefined,
            forceRefresh: false,
        });
        expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it.each(['journal-clear', 'entry-removal'] as const)(
        'keeps the committed Dropbox backend and retries finalize after a lost response at %s',
        async (lostResponseStage) => {
            let backend: SyncBackend = 'file';
            let cloudProvider = 'selfhosted' as 'selfhosted' | 'dropbox';
            let finalizeAttempts = 0;
            const events: string[] = [];
            const snapshot = () => ({
                backend,
                cloudProvider,
                syncPath: '/previous-file-sync',
                webdav: {
                    url: '',
                    username: '',
                    password: null,
                    passwordAuthority: 'opaque' as const,
                    hasPassword: null,
                    allowInsecureHttp: false,
                    allowWeakFingerprint: true,
                },
                cloud: {
                    url: '',
                    token: null,
                    tokenAuthority: 'opaque' as const,
                    allowInsecureHttp: false,
                    rememberToken: false,
                },
            });
            const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
                if (command === 'get_sync_configuration_snapshot') return snapshot();
                if (command === 'get_sync_backend') return backend;
                if (command === 'set_sync_backend') {
                    backend = args?.backend as SyncBackend;
                    events.push(`backend:${backend}`);
                    return undefined;
                }
                if (command === 'set_sync_cloud_provider') {
                    cloudProvider = args?.provider as typeof cloudProvider;
                    events.push(`provider:${cloudProvider}`);
                    return true;
                }
                if (command === 'get_sync_cloud_provider') return cloudProvider;
                if (command === 'promote_staged_dropbox_credentials') {
                    events.push(`promote:${String(args?.credentialHandle)}`);
                    return true;
                }
                if (command === 'finalize_staged_dropbox_credentials') {
                    finalizeAttempts += 1;
                    events.push(`finalize:${lostResponseStage}:${finalizeAttempts}`);
                    if (finalizeAttempts === 1) {
                        throw new Error(`lost response after ${lostResponseStage}`);
                    }
                    return true;
                }
                return undefined;
            });
            __syncServiceTestUtils.setDependenciesForTests({
                isTauriRuntime: () => true,
                invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
            });
            (SyncService as any).didMigrate = true;
            SyncService.rememberPendingDropboxCredentialHandleForSession('committed-handle');
            const appKeySpy = vi.spyOn(SyncService, 'getDropboxAppKey').mockResolvedValue('client-id');

            await expect(SyncService.commitProvenSyncConfiguration({
                backend: 'cloud',
                cloudProvider: 'dropbox',
                dropboxCredentialHandle: 'committed-handle',
            })).resolves.toEqual({
                committed: true,
                cleanupPending: true,
                handleFinalized: false,
            });
            await waitForAssertion(() => expect(finalizeAttempts).toBe(2));
            appKeySpy.mockRestore();

            expect(backend).toBe('cloud');
            expect(cloudProvider).toBe('dropbox');
            expect(SyncService.getPendingDropboxCredentialHandleForSession()).toBeNull();
            expect((SyncService as any).pendingDropboxFinalizeHandles.size).toBe(0);
            expect(events).not.toContain('backend:file');
            expect(events.some((event) => event.startsWith('rollback:'))).toBe(false);
        },
    );

    it('keeps finalize-pending credentials out of a later Sync and isolates a newer candidate', async () => {
        let backend: SyncBackend = 'file';
        let cloudProvider = 'selfhosted' as 'selfhosted' | 'dropbox';
        let finalizeAttempts = 0;
        const events: string[] = [];
        const snapshot = () => ({
            backend,
            cloudProvider,
            syncPath: '/previous-file-sync',
            webdav: {
                url: '',
                username: '',
                password: null,
                passwordAuthority: 'opaque' as const,
                hasPassword: null,
                allowInsecureHttp: false,
                allowWeakFingerprint: true,
            },
            cloud: {
                url: '',
                token: null,
                tokenAuthority: 'opaque' as const,
                allowInsecureHttp: false,
                rememberToken: false,
            },
        });
        const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'recover_dropbox_credentials_before_sync_configuration') return true;
            if (command === 'get_sync_configuration_snapshot') return snapshot();
            if (command === 'get_sync_backend') return backend;
            if (command === 'set_sync_backend') {
                backend = args?.backend as SyncBackend;
                events.push(`backend:${backend}`);
                return undefined;
            }
            if (command === 'set_sync_cloud_provider') {
                cloudProvider = args?.provider as typeof cloudProvider;
                return true;
            }
            if (command === 'get_sync_cloud_provider') return cloudProvider;
            if (command === 'promote_staged_dropbox_credentials') {
                events.push(`promote:${String(args?.credentialHandle)}`);
                return true;
            }
            if (command === 'finalize_staged_dropbox_credentials') {
                finalizeAttempts += 1;
                events.push(`finalize:${String(args?.credentialHandle)}:${finalizeAttempts}:failed`);
                throw new Error('finalize still unavailable');
            }
            if (command === 'discard_staged_dropbox_credentials') {
                events.push(`discard:${String(args?.credentialHandle)}`);
                return true;
            }
            if (command === 'rollback_staged_dropbox_credentials') {
                events.push(`rollback:${String(args?.credentialHandle)}`);
                return true;
            }
            return undefined;
        });
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
        });
        (SyncService as any).didMigrate = true;
        SyncService.rememberPendingDropboxCredentialHandleForSession('committed-handle');
        const appKeySpy = vi.spyOn(SyncService, 'getDropboxAppKey').mockResolvedValue('client-id');

        await expect(SyncService.commitProvenSyncConfiguration({
            backend: 'cloud',
            cloudProvider: 'dropbox',
            dropboxCredentialHandle: 'committed-handle',
        })).resolves.toMatchObject({ committed: true, cleanupPending: true });
        await waitForAssertion(() => expect(finalizeAttempts).toBeGreaterThanOrEqual(2));
        expect(SyncService.getPendingDropboxCredentialHandleForSession()).toBeNull();

        SyncService.rememberPendingDropboxCredentialHandleForSession('newer-candidate-handle');
        const backendSpy = vi.spyOn(SyncService, 'getSyncBackend').mockResolvedValue('off');
        await expect(SyncService.performSync({ manual: true })).resolves.toMatchObject({ success: true });
        backendSpy.mockRestore();
        appKeySpy.mockRestore();

        expect(finalizeAttempts).toBeGreaterThanOrEqual(3);
        expect(backend).toBe('cloud');
        expect(cloudProvider).toBe('dropbox');
        expect(SyncService.getPendingDropboxCredentialHandleForSession()).toBe('newer-candidate-handle');
        expect(events.filter((event) => event === 'promote:committed-handle')).toHaveLength(1);
        expect(events).not.toContain('promote:newer-candidate-handle');
        expect(events.some((event) => event.startsWith('discard:committed-handle'))).toBe(false);
        expect(events.some((event) => event.startsWith('rollback:committed-handle'))).toBe(false);
        expect((SyncService as any).pendingDropboxFinalizeHandles.has('committed-handle')).toBe(true);
    });

    it.each(['off', 'disconnect'] as const)(
        'settles committed Dropbox recovery before standalone %s mutation',
        async (action) => {
            let backend: SyncBackend = 'file';
            let cloudProvider = 'selfhosted' as 'selfhosted' | 'dropbox';
            let durableAccount = 'old-account';
            let revokedAccount: string | null = null;
            let journalPending = false;
            let finalizeAttempts = 0;
            const events: string[] = [];
            const snapshot = () => ({
                backend,
                cloudProvider,
                syncPath: '/previous-file-sync',
                webdav: {
                    url: '',
                    username: '',
                    password: null,
                    passwordAuthority: 'opaque' as const,
                    hasPassword: null,
                    allowInsecureHttp: false,
                    allowWeakFingerprint: true,
                },
                cloud: {
                    url: '',
                    token: null,
                    tokenAuthority: 'opaque' as const,
                    allowInsecureHttp: false,
                    rememberToken: false,
                },
            });
            const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
                if (command === 'get_sync_configuration_snapshot') return snapshot();
                if (command === 'get_sync_backend') return backend;
                if (command === 'set_sync_backend') {
                    backend = args?.backend as SyncBackend;
                    events.push(`backend:${backend}`);
                    return undefined;
                }
                if (command === 'set_sync_cloud_provider') {
                    cloudProvider = args?.provider as typeof cloudProvider;
                    return true;
                }
                if (command === 'get_sync_cloud_provider') return cloudProvider;
                if (command === 'promote_staged_dropbox_credentials') {
                    durableAccount = 'candidate-account';
                    journalPending = true;
                    events.push('promote:candidate-account');
                    return true;
                }
                if (command === 'finalize_staged_dropbox_credentials') {
                    finalizeAttempts += 1;
                    events.push(`finalize:${finalizeAttempts}:failed`);
                    throw new Error('finalize response unavailable');
                }
                if (command === 'recover_dropbox_credentials_before_sync_configuration') {
                    events.push(`recover:${backend}:${cloudProvider}`);
                    expect(backend).toBe('cloud');
                    expect(cloudProvider).toBe('dropbox');
                    expect(journalPending).toBe(true);
                    journalPending = false;
                    return true;
                }
                if (command === 'disconnect_dropbox') {
                    revokedAccount = durableAccount;
                    durableAccount = '';
                    events.push(`disconnect:${String(revokedAccount)}`);
                    return true;
                }
                return undefined;
            });
            __syncServiceTestUtils.setDependenciesForTests({
                isTauriRuntime: () => true,
                invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
            });
            (SyncService as any).didMigrate = true;
            SyncService.rememberPendingDropboxCredentialHandleForSession('committed-handle');
            const appKeySpy = vi.spyOn(SyncService, 'getDropboxAppKey').mockResolvedValue('client-id');

            await expect(SyncService.commitProvenSyncConfiguration({
                backend: 'cloud',
                cloudProvider: 'dropbox',
                dropboxCredentialHandle: 'committed-handle',
            })).resolves.toMatchObject({ committed: true, cleanupPending: true });
            await waitForAssertion(() => expect(finalizeAttempts).toBeGreaterThanOrEqual(2));

            if (action === 'off') {
                await SyncService.setSyncBackend('off');
            } else {
                await SyncService.disconnectDropbox('client-id');
            }
            appKeySpy.mockRestore();

            const recoveryIndex = events.indexOf('recover:cloud:dropbox');
            expect(recoveryIndex).toBeGreaterThan(-1);
            expect(events.lastIndexOf('backend:off')).toBeGreaterThan(recoveryIndex);
            expect(backend).toBe('off');
            expect(journalPending).toBe(false);
            expect((SyncService as any).pendingDropboxFinalizeHandles.size).toBe(0);
            if (action === 'off') {
                expect(durableAccount).toBe('candidate-account');
                expect(revokedAccount).toBeNull();
            } else {
                expect(revokedAccount).toBe('candidate-account');
                expect(durableAccount).toBe('');
            }
        },
    );

    it('publishes finalize-pending ownership before a queued Off barrier and emits no stale retry warning', async () => {
        let backend: SyncBackend = 'file';
        let cloudProvider = 'selfhosted' as 'selfhosted' | 'dropbox';
        let releaseFinalize!: () => void;
        let finalizeAttempts = 0;
        let barrierSawFinalizeOwnership = false;
        const finalizeGate = new Promise<void>((resolve) => {
            releaseFinalize = resolve;
        });
        const logWarn = vi.fn(async () => null);
        const showToast = vi.fn();
        const originalShowToast = useUiStore.getState().showToast;
        useUiStore.setState({ showToast });
        const snapshot = () => ({
            backend,
            cloudProvider,
            syncPath: '/previous-file-sync',
            webdav: {
                url: '',
                username: '',
                password: null,
                passwordAuthority: 'opaque' as const,
                hasPassword: null,
                allowInsecureHttp: false,
                allowWeakFingerprint: true,
            },
            cloud: {
                url: '',
                token: null,
                tokenAuthority: 'opaque' as const,
                allowInsecureHttp: false,
                rememberToken: false,
            },
        });
        const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'get_sync_configuration_snapshot') return snapshot();
            if (command === 'get_sync_backend') return backend;
            if (command === 'set_sync_backend') {
                backend = args?.backend as SyncBackend;
                return undefined;
            }
            if (command === 'set_sync_cloud_provider') {
                cloudProvider = args?.provider as typeof cloudProvider;
                return true;
            }
            if (command === 'get_sync_cloud_provider') return cloudProvider;
            if (command === 'promote_staged_dropbox_credentials') return true;
            if (command === 'finalize_staged_dropbox_credentials') {
                finalizeAttempts += 1;
                await finalizeGate;
                throw new Error('finalize response unavailable');
            }
            if (command === 'recover_dropbox_credentials_before_sync_configuration') {
                barrierSawFinalizeOwnership = (SyncService as any)
                    .pendingDropboxFinalizeHandles
                    .has('committed-handle');
                return true;
            }
            return undefined;
        });
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
            logWarn,
        });
        (SyncService as any).didMigrate = true;
        SyncService.rememberPendingDropboxCredentialHandleForSession('committed-handle');
        const appKeySpy = vi.spyOn(SyncService, 'getDropboxAppKey').mockResolvedValue('client-id');

        try {
            const commit = SyncService.commitProvenSyncConfiguration({
                backend: 'cloud',
                cloudProvider: 'dropbox',
                dropboxCredentialHandle: 'committed-handle',
            });
            await waitForAssertion(() => expect(finalizeAttempts).toBe(1));
            const disable = SyncService.setSyncBackend('off');

            releaseFinalize();
            await expect(commit).resolves.toMatchObject({ committed: true, cleanupPending: true });
            await expect(disable).resolves.toBeUndefined();

            expect(barrierSawFinalizeOwnership).toBe(true);
            expect(backend).toBe('off');
            expect(finalizeAttempts).toBe(1);
            expect((SyncService as any).pendingDropboxFinalizeHandles.size).toBe(0);
            expect(SyncService.getPendingDropboxCredentialHandleForSession()).toBeNull();
            expect(logWarn).not.toHaveBeenCalled();
            expect(showToast).not.toHaveBeenCalled();
        } finally {
            appKeySpy.mockRestore();
            useUiStore.setState({ showToast: originalShowToast });
        }
    });

    it.each([
        {
            label: 'file',
            candidate: { backend: 'file' as const, syncPath: '/next-file-sync' },
        },
        {
            label: 'self-hosted',
            candidate: {
                backend: 'cloud' as const,
                cloudProvider: 'selfhosted' as const,
                cloud: {
                    url: 'https://next-cloud.example.com',
                    token: 'next-cloud-token',
                },
            },
        },
    ])('settles finalize-pending Dropbox state before activating $label sync', async ({ candidate }) => {
        let backend: SyncBackend = 'file';
        let cloudProvider = 'selfhosted' as 'selfhosted' | 'dropbox';
        let syncPath = '/previous-file-sync';
        let cloudUrl = '';
        let cloudToken = '';
        let journalPending = false;
        let finalizeAttempts = 0;
        const events: string[] = [];
        const snapshot = (args?: Record<string, unknown>) => ({
            backend,
            cloudProvider,
            syncPath,
            webdav: {
                url: '',
                username: '',
                password: null,
                passwordAuthority: 'opaque' as const,
                hasPassword: null,
                allowInsecureHttp: false,
                allowWeakFingerprint: true,
            },
            cloud: args?.requireCloudToken === true
                ? {
                    url: cloudUrl,
                    token: cloudToken,
                    tokenAuthority: 'known' as const,
                    allowInsecureHttp: false,
                    rememberToken: false,
                }
                : {
                    url: cloudUrl,
                    token: null,
                    tokenAuthority: 'opaque' as const,
                    allowInsecureHttp: false,
                    rememberToken: false,
                },
        });
        const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'get_sync_configuration_snapshot') return snapshot(args);
            if (command === 'get_sync_backend') return backend;
            if (command === 'set_sync_backend') {
                backend = args?.backend as SyncBackend;
                events.push(`backend:${backend}`);
                return undefined;
            }
            if (command === 'set_sync_path') {
                syncPath = String(args?.syncPath ?? '');
                events.push(`path:${syncPath}`);
                return { success: true, path: syncPath };
            }
            if (command === 'set_cloud_config') {
                cloudUrl = String(args?.url ?? '');
                cloudToken = String(args?.token ?? '');
                events.push(`cloud:${cloudUrl}`);
                return true;
            }
            if (command === 'set_sync_cloud_provider') {
                cloudProvider = args?.provider as typeof cloudProvider;
                events.push(`provider:${cloudProvider}`);
                return true;
            }
            if (command === 'get_sync_cloud_provider') return cloudProvider;
            if (command === 'promote_staged_dropbox_credentials') {
                journalPending = true;
                events.push('promote:committed-handle');
                return true;
            }
            if (command === 'finalize_staged_dropbox_credentials') {
                finalizeAttempts += 1;
                events.push(`finalize:${finalizeAttempts}:failed`);
                throw new Error('finalize response unavailable');
            }
            if (command === 'recover_dropbox_credentials_before_sync_configuration') {
                events.push(`recover:${backend}:${cloudProvider}`);
                expect(backend).toBe('cloud');
                expect(cloudProvider).toBe('dropbox');
                expect(journalPending).toBe(true);
                journalPending = false;
                return true;
            }
            return undefined;
        });
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
        });
        (SyncService as any).didMigrate = true;
        SyncService.rememberPendingDropboxCredentialHandleForSession('committed-handle');
        const appKeySpy = vi.spyOn(SyncService, 'getDropboxAppKey').mockResolvedValue('client-id');

        await SyncService.commitProvenSyncConfiguration({
            backend: 'cloud',
            cloudProvider: 'dropbox',
            dropboxCredentialHandle: 'committed-handle',
        });
        await waitForAssertion(() => expect(finalizeAttempts).toBeGreaterThanOrEqual(2));

        await expect(SyncService.commitProvenSyncConfiguration(candidate)).resolves.toEqual({
            committed: true,
            cleanupPending: false,
            handleFinalized: true,
        });
        await SyncService.retryPendingDropboxCredentialFinalizationForSession();
        appKeySpy.mockRestore();

        const recoveryIndex = events.indexOf('recover:cloud:dropbox');
        expect(recoveryIndex).toBeGreaterThan(-1);
        expect(recoveryIndex).toBeLessThan(events.indexOf('backend:off', recoveryIndex));
        expect(backend).toBe(candidate.backend);
        expect(journalPending).toBe(false);
        expect(finalizeAttempts).toBe(2);
        expect((SyncService as any).pendingDropboxFinalizeHandles.size).toBe(0);
        if (candidate.backend === 'file') {
            expect(syncPath).toBe('/next-file-sync');
        } else {
            expect(cloudProvider).toBe('selfhosted');
            expect(cloudUrl).toBe('https://next-cloud.example.com');
            expect(cloudToken).toBe('next-cloud-token');
        }
    });

    it('rejects a queued stale credential request rather than touching a newer authorization', async () => {
        let releaseTransaction!: () => void;
        const transactionGate = new Promise<void>((resolve) => {
            releaseTransaction = resolve;
        });
        const invoke = vi.fn(async () => 'candidate-access-token');
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
        });
        SyncService.rememberPendingDropboxCredentialHandleForSession('old-candidate-handle');

        const transaction = __syncServiceTestUtils.runSyncRestoreExclusiveForTests(
            () => transactionGate,
        );
        const token = SyncService.getDropboxAccessToken('client-id', {
            credentialHandle: 'old-candidate-handle',
        });
        SyncService.forgetPendingDropboxCredentialHandleForSession('old-candidate-handle');
        SyncService.rememberPendingDropboxCredentialHandleForSession('new-candidate-handle');

        releaseTransaction();
        await transaction;
        await expect(token).rejects.toThrow('A different Dropbox authorization is pending');
        expect(invoke).not.toHaveBeenCalled();
        expect(SyncService.getPendingDropboxCredentialHandleForSession()).toBe('new-candidate-handle');
    });

    it('queues public backend writes behind a commit so a later Off action wins durably', async () => {
        let releasePromotion!: () => void;
        const promotionGate = new Promise<void>((resolve) => {
            releasePromotion = resolve;
        });
        let backend: SyncBackend = 'off';
        let cloudProvider = 'dropbox' as const;
        const events: string[] = [];
        const snapshot = () => ({
            backend,
            cloudProvider,
            syncPath: '',
            webdav: {
                url: '',
                username: '',
                password: null,
                passwordAuthority: 'opaque' as const,
                hasPassword: null,
                allowInsecureHttp: false,
                allowWeakFingerprint: true,
            },
            cloud: {
                url: '',
                token: null,
                tokenAuthority: 'opaque' as const,
                allowInsecureHttp: false,
                rememberToken: false,
            },
        });
        const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'recover_dropbox_credentials_before_sync_configuration') return true;
            if (command === 'get_sync_configuration_snapshot') return snapshot();
            if (command === 'get_sync_backend') return backend;
            if (command === 'set_sync_backend') {
                backend = args?.backend as SyncBackend;
                events.push(`backend:${backend}`);
                return undefined;
            }
            if (command === 'set_sync_cloud_provider') {
                cloudProvider = args?.provider as typeof cloudProvider;
                return true;
            }
            if (command === 'get_sync_cloud_provider') return cloudProvider;
            if (command === 'promote_staged_dropbox_credentials') {
                events.push('promotion:start');
                await promotionGate;
                events.push('promotion:finish');
                return true;
            }
            if (command === 'finalize_staged_dropbox_credentials') {
                events.push('promotion:finalize');
                return true;
            }
            return undefined;
        });
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
        });
        (SyncService as any).didMigrate = true;
        SyncService.rememberPendingDropboxCredentialHandleForSession('opaque-candidate-handle');
        const appKeySpy = vi.spyOn(SyncService, 'getDropboxAppKey').mockResolvedValue('client-id');

        const commit = SyncService.commitProvenSyncConfiguration({
            backend: 'cloud',
            cloudProvider: 'dropbox',
            dropboxCredentialHandle: 'opaque-candidate-handle',
        });
        await waitForAssertion(() => expect(events).toContain('promotion:start'));
        const disable = SyncService.setSyncBackend('off');
        await new Promise((resolve) => setTimeout(resolve, 0));
        const offWrittenDuringPromotion = events.includes('backend:off')
            && events.lastIndexOf('backend:off') > events.indexOf('promotion:start');

        releasePromotion();
        await commit;
        await disable;
        appKeySpy.mockRestore();

        expect(offWrittenDuringPromotion).toBe(false);
        expect(backend).toBe('off');
        expect(events.lastIndexOf('backend:off')).toBeGreaterThan(events.indexOf('promotion:finalize'));
    });

    it('queues manual attachment cleanup behind sync lifecycle transactions', async () => {
        let releaseTransaction!: () => void;
        const transactionGate = new Promise<void>((resolve) => {
            releaseTransaction = resolve;
        });
        const events: string[] = [];
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            flushPendingSave: async () => {
                events.push('cleanup:flush');
                throw new Error('stop after queue proof');
            },
        });

        const transaction = __syncServiceTestUtils.runSyncRestoreExclusiveForTests(async () => {
            events.push('transaction:start');
            await transactionGate;
            events.push('transaction:finish');
        });
        await waitForAssertion(() => expect(events).toContain('transaction:start'));
        const cleanup = SyncService.cleanupAttachmentsNow();
        const cleanupResult = cleanup.then(
            () => null,
            (error: unknown) => error,
        );
        await new Promise((resolve) => setTimeout(resolve, 0));
        const cleanupStartedDuringTransaction = events.includes('cleanup:flush');

        releaseTransaction();
        await transaction;
        const cleanupError = await cleanupResult;

        expect(cleanupStartedDuringTransaction).toBe(false);
        expect(events.indexOf('cleanup:flush')).toBeGreaterThan(events.indexOf('transaction:finish'));
        expect(cleanupError).toEqual(new Error('stop after queue proof'));
    });

    it.each([
        ['iCloud', 'cloudkit', undefined],
        ['WebDAV', 'webdav', undefined],
        ['File Sync', 'file', undefined],
        ['Dropbox', 'cloud', 'dropbox'],
        ['a self-hosted server', 'cloud', 'selfhosted'],
    ])('runs manual cleanup for %s as a full sync, so no file goes before the merge', async (_name, backend, provider) => {
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: vi.fn(async (command: string) => {
                if (command === 'get_sync_backend') return backend;
                if (command === 'get_sync_cloud_provider') return provider;
                throw new Error(`unexpected command: ${command}`);
            }) as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
        });
        const performSync = vi.spyOn(SyncService, 'performSync').mockResolvedValue({ success: true, attachmentCleanup: {} });

        try {
            await SyncService.cleanupAttachmentsNow();
            expect(performSync).toHaveBeenCalledTimes(1);
            expect(performSync).toHaveBeenCalledWith({
                manual: true, ignorePendingRemoteWriteBackoff: true, runAttachmentCleanupNow: true,
            });
        } finally {
            performSync.mockRestore();
        }
    });

    it('holds the store write gate through manual cleanup\'s save and publication, then refreshes after it', async () => {
        const events: string[] = [];
        const data = { tasks: [], projects: [], sections: [], areas: [], people: [], settings: {} } satisfies AppData;

        const canonical = { ...data, settings: { deviceId: 'canonical-device' } } satisfies AppData;
        let command: Promise<unknown> | null = null;
        const invoke = vi.fn(async (command_: string) => {
            if (command_ === 'get_sync_backend') return 'off';
            if (command_ === 'get_data') return data;
            if (command_ === 'save_data') {
                events.push('save');

                command ??= runStoreCommand(async () => { events.push('command'); });
                return canonical;
            }
            if (command_ === 'cleanup_attachment_temp_files') return undefined;
            throw new Error(`unexpected command: ${command_}`);
        });
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
            flushPendingSave: vi.fn(async () => undefined),
            applySyncedDataToStore: vi.fn((published: AppData) => { events.push(published === canonical ? 'publish' : 'publish-sent'); }),
            getStoreState: () => ({
                fetchData: vi.fn(async () => { events.push('refresh'); }),
                lastDataChangeAt: 0,
                settings: {},
            }) as any,
            markLocalSqliteWrite: vi.fn(),
            markLocalWrite: vi.fn(),
        });

        await SyncService.cleanupAttachmentsNow();
        await command;

        expect(events).toEqual(['save', 'publish', 'command', 'refresh']);
    });

    it('refuses manual cleanup\'s save when a command moves the change stamp while the cleanup waits for the gate', async () => {
        const events: string[] = [];
        const data = { tasks: [], projects: [], sections: [], areas: [], people: [], settings: {} } satisfies AppData;
        let stamp = 0;
        let releaseCommand!: () => void;
        const commandHeld = new Promise<void>((resolve) => { releaseCommand = resolve; });
        const invoke = vi.fn(async (command_: string) => {
            if (command_ === 'get_sync_backend') return 'off';
            if (command_ === 'get_data') { events.push('read'); return data; }
            if (command_ === 'save_data') { events.push('save'); return data; }
            if (command_ === 'cleanup_attachment_temp_files') return undefined;
            throw new Error(`unexpected command: ${command_}`);
        });
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
            flushPendingSave: vi.fn(async () => undefined),
            applySyncedDataToStore: vi.fn(() => { events.push('publish'); }),
            getStoreState: () => ({
                fetchData: vi.fn(async () => { events.push('refresh'); }),
                lastDataChangeAt: stamp,
                settings: {},
            }) as any,
            markLocalSqliteWrite: vi.fn(),
            markLocalWrite: vi.fn(),
        });

        const command = runStoreCommand(async () => { await commandHeld; stamp += 1; });

        const cleanup = SyncService.cleanupAttachmentsNow().then(() => null, (error: unknown) => error);
        await waitForAssertion(() => expect(events).toContain('read'));
        await new Promise((resolve) => setTimeout(resolve, 20));
        releaseCommand();
        await command;

        expect(await cleanup).toBeInstanceOf(Error);
        expect(events).not.toContain('save');
        expect(events).not.toContain('publish');
    });

    it('reports a missing WebDAV URL before normalizing the document path', async () => {
        await expect(SyncService.testWebDavConnection({ url: ' ' })).rejects.toThrow('WebDAV URL not configured');
    });

    it('tests WebDAV connectivity against the normalized data.json URL', async () => {
        const { fetchSpy } = createTestWebdavCapabilityFetch();
        __syncServiceTestUtils.setDependenciesForTests({
            getTauriFetch: async () => fetchSpy as unknown as typeof fetch,
        });

        await SyncService.testWebDavConnection({
            url: 'https://example.com/remote.php/dav/files/user/mindwtr/',
            username: 'alice',
            password: 'secret',
        });

        expect(fetchSpy).toHaveBeenCalledTimes(11);
        const firstCall = fetchSpy.mock.calls[0];
        expect(firstCall).toBeDefined();
        if (!firstCall) {
            throw new Error('Expected WebDAV fetch call');
        }
        expect(firstCall[0]).toBe('https://example.com/remote.php/dav/files/user/mindwtr/data.json');
        expect(firstCall[1]).toMatchObject({ method: 'GET' });
    });

    it('accepts an empty WebDAV location observationally without creating a capability probe', async () => {
        const { fetchSpy, methods } = createTestWebdavCapabilityFetch(null);
        __syncServiceTestUtils.setDependenciesForTests({
            getTauriFetch: async () => fetchSpy as unknown as typeof fetch,
        });

        await expect(SyncService.testWebDavConnection({
            url: 'https://example.com/remote.php/dav/files/user/mindwtr',
            username: 'alice',
            password: 'secret',
        })).resolves.toEqual({ locationIsEmpty: true });

        expect(methods).toEqual(['GET', 'HEAD']);
        expect(localStorage.getItem(WEBDAV_CAPABILITY_PROOF_STORAGE_KEY)).toBeNull();
    });

    it.each([
        ['missing', undefined],
        ['weak', 'W/"v1"'],
    ] as const)('accepts legacy plaintext WebDAV setup when data.json has a %s ETag', async (_case, etag) => {
        const fetchSpy = vi.fn(async () => new Response('{"tasks":[{"id":"one"}]}', {
            status: 200,
            headers: etag ? { etag } : undefined,
        }));
        __syncServiceTestUtils.setDependenciesForTests({
            getTauriFetch: async () => fetchSpy as unknown as typeof fetch,
        });

        await expect(SyncService.testWebDavConnection({
            url: 'https://example.com/remote.php/dav/files/user/mindwtr',
            username: 'alice',
            password: 'secret',
        })).resolves.toEqual({ locationIsEmpty: false });
        expect(fetchSpy).toHaveBeenCalledOnce();
        expect(localStorage.getItem(WEBDAV_CAPABILITY_PROOF_STORAGE_KEY)).toBeNull();
    });

    it.each([
        [{ state: 'off' }, true],
        [{ state: 'enabled' }, false],
        [{ state: 'off', incompleteTransition: 'enable' }, false],
    ] as const)('allows legacy plaintext WebDAV only for exact-off posture %j', (status, expected) => {
        expect(__syncServiceTestUtils.isLegacyWebdavPlaintextPostureAllowed(status)).toBe(expected);
    });


    describe('shouldDeferAttachmentPrepareUntilRead (fresh-join-attachment-posture packet -10)', () => {
        const base = {
            backend: 'webdav' as const,
            cloudProvider: 'selfhosted' as const,
            encryptionState: 'off' as const,
            discoveredScopeLabel: undefined,
            activeScopeLabel: 'webdav#aaaaaaaa',
            hasCompletedCycleAgainstLocation: false,
        };

        it.each([
            ['cloudkit', 'selfhosted'],
            ['cloud', 'selfhosted'],
        ] as const)('never defers for a backend encryption cannot apply to (%s/%s)', (backend, cloudProvider) => {
            expect(__syncServiceTestUtils.shouldDeferAttachmentPrepareUntilRead({
                ...base,
                backend,
                cloudProvider,
                hasCompletedCycleAgainstLocation: false,
            })).toBe(false);
        });

        it.each([
            ['file', 'selfhosted'],
            ['webdav', 'selfhosted'],
            ['cloud', 'dropbox'],
        ] as const)('defers for a genuinely fresh %s/%s device (no fast-sync record yet)', (backend, cloudProvider) => {
            expect(__syncServiceTestUtils.shouldDeferAttachmentPrepareUntilRead({
                ...base,
                backend,
                cloudProvider,
                hasCompletedCycleAgainstLocation: false,
            })).toBe(true);
        });

        it('does not defer once a fast-sync cycle has completed against this off-state location', () => {
            expect(__syncServiceTestUtils.shouldDeferAttachmentPrepareUntilRead({
                ...base,
                hasCompletedCycleAgainstLocation: true,
            })).toBe(false);
        });

        it('treats an unreadable ("unknown") posture the same as off — fail closed, defer', () => {
            expect(__syncServiceTestUtils.shouldDeferAttachmentPrepareUntilRead({
                ...base,
                encryptionState: 'unknown',
                hasCompletedCycleAgainstLocation: false,
            })).toBe(true);
        });

        it.each([


            ['enabled', 'webdav#aaaaaaaa', false],
            ['enabled', 'webdav#bbbbbbbb', false],
            ['enabled', undefined, false],
            ['remote-plaintext', 'webdav#aaaaaaaa', false],
            ['remote-plaintext', undefined, false],
            ['remote-encrypted-no-key', 'webdav#aaaaaaaa', false],
            ['remote-encrypted-no-key', 'webdav#bbbbbbbb', true],
            ['remote-encrypted-no-key', undefined, true],
        ] as const)('%s with discoveredScopeLabel %s -> defer=%s', (encryptionState, discoveredScopeLabel, expected) => {
            expect(__syncServiceTestUtils.shouldDeferAttachmentPrepareUntilRead({
                ...base,
                encryptionState,
                discoveredScopeLabel,
                hasCompletedCycleAgainstLocation: false,
            })).toBe(expected);
        });
    });


    describe('hasAttachmentSyncWork (#1119 follow-up)', () => {
        const SCOPE = JSON.stringify(['webdav', 'https://dav.example/mindwtr', 'alice']);

        const dataWith = (attachment: Partial<Attachment>): AppData => ({
            ...emptyAppData(),
            tasks: [{
                id: 'task-1',
                title: 'Task',
                status: 'next',
                tags: [],
                contexts: [],
                createdAt: '2026-09-01T00:00:00.000Z',
                updatedAt: '2026-09-01T00:00:00.000Z',
                attachments: [{
                    id: 'attachment-1',
                    kind: 'file',
                    title: 'doc.txt',
                    uri: `${MANAGED_ATTACHMENTS_DIR}doc.txt`,
                    cloudKey: 'attachments/attachment-1.txt',
                    localStatus: 'available',
                    contentMtimeMs: 1000,
                    contentSize: 3,
                    createdAt: '2026-09-01T00:00:00.000Z',
                    updatedAt: '2026-09-01T00:00:00.000Z',
                    ...attachment,
                }],
            }],
        });

        afterEach(() => {
            clearAttachmentPresenceStamp();
        });

        it('reports no work for a settled managed attachment inside the reconciliation interval', async () => {
            markAttachmentPresenceReconciled(SCOPE);
            await expect(__syncServiceTestUtils.hasAttachmentSyncWork(dataWith({}), SCOPE)).resolves.toBe(false);
        });

        it('reports work when the daily presence proof is due', async () => {
            await expect(__syncServiceTestUtils.hasAttachmentSyncWork(dataWith({}), SCOPE)).resolves.toBe(true);
        });

        it.each([
            ['no cloudKey yet', { cloudKey: undefined }],
            ['no local copy', { uri: '' }],
            ['localStatus missing', { localStatus: 'missing' as const }],
            ['localStatus downloading', { localStatus: 'downloading' as const }],
            ['localStatus not yet known', { localStatus: undefined }],
            ['a pending content upload', { pendingContentUpload: true }],


            ['no recorded content mtime', { contentMtimeMs: undefined }],
            ['no recorded content size', { contentSize: undefined }],


            ['an external file reference', { uri: '/home/user/Documents/spec.pdf' }],
        ])('still reports work with %s, even with a fresh stamp', async (_label, overrides) => {
            markAttachmentPresenceReconciled(SCOPE);
            await expect(
                __syncServiceTestUtils.hasAttachmentSyncWork(dataWith(overrides), SCOPE),
            ).resolves.toBe(true);
        });

        it('leaves a file that answered not-found out of the work while its backoff holds', async () => {

            markAttachmentPresenceReconciled(SCOPE);
            const missing = dataWith({ uri: '', localStatus: 'missing' });
            await expect(__syncServiceTestUtils.hasAttachmentSyncWork(missing, SCOPE)).resolves.toBe(true);
            vi.mocked(isAttachmentDownloadBackedOff).mockImplementation((id) => id === 'attachment-1');
            try {
                await expect(__syncServiceTestUtils.hasAttachmentSyncWork(missing, SCOPE)).resolves.toBe(false);
            } finally {
                vi.mocked(isAttachmentDownloadBackedOff).mockReset();
                vi.mocked(isAttachmentDownloadBackedOff).mockReturnValue(false);
            }
        });

        it('reports work for a file that was never uploaded only once it is back on this device', async () => {
            markAttachmentPresenceReconciled(SCOPE);
            const missing = dataWith({ cloudKey: undefined, localStatus: 'missing' });
            await expect(__syncServiceTestUtils.hasAttachmentSyncWork(missing, SCOPE)).resolves.toBe(false);
            vi.mocked(getLocalAttachmentPresence).mockResolvedValueOnce('present');
            await expect(__syncServiceTestUtils.hasAttachmentSyncWork(missing, SCOPE)).resolves.toBe(true);
        });

        it('reports work for a pending remote delete regardless of the stamp', async () => {
            markAttachmentPresenceReconciled(SCOPE);
            const data = dataWith({});
            data.settings.attachments = {
                pendingRemoteDeletes: [{ cloudKey: 'attachments/attachment-9.txt' }],
            };
            await expect(__syncServiceTestUtils.hasAttachmentSyncWork(data, SCOPE)).resolves.toBe(true);
        });

        it('reports no work at all for a library with no file attachments', async () => {
            markAttachmentPresenceReconciled(SCOPE);
            await expect(__syncServiceTestUtils.hasAttachmentSyncWork(emptyAppData(), SCOPE)).resolves.toBe(false);
        });
    });


    describe('hasCompletedCycleAgainstLocation (#1119 stamp feeding the #1138 posture gate)', () => {
        const FILE_SCOPE = JSON.stringify(['file', '/sync']);

        afterEach(() => {
            clearAttachmentPresenceStamp();
        });

        it('is not established on a fresh file-backend device, so the prepare phase defers', () => {
            const established = __syncServiceTestUtils.hasCompletedCycleAgainstLocation({
                backend: 'file',
                locationScope: FILE_SCOPE,
                fastSyncScope: null,
            });
            expect(established).toBe(false);
            expect(__syncServiceTestUtils.shouldDeferAttachmentPrepareUntilRead({
                backend: 'file',
                cloudProvider: 'selfhosted',
                encryptionState: 'off',
                discoveredScopeLabel: undefined,
                activeScopeLabel: 'file#aaaaaaaa',
                hasCompletedCycleAgainstLocation: established,
            })).toBe(true);
        });

        it('is established once a presence pass completed against this location', () => {
            markAttachmentPresenceReconciled(FILE_SCOPE);
            const established = __syncServiceTestUtils.hasCompletedCycleAgainstLocation({
                backend: 'file',
                locationScope: FILE_SCOPE,
                fastSyncScope: null,
            });
            expect(established).toBe(true);
            expect(__syncServiceTestUtils.shouldDeferAttachmentPrepareUntilRead({
                backend: 'file',
                cloudProvider: 'selfhosted',
                encryptionState: 'off',
                discoveredScopeLabel: undefined,
                activeScopeLabel: 'file#aaaaaaaa',
                hasCompletedCycleAgainstLocation: established,
            })).toBe(false);
        });

        it('never lets a stamp from another location vouch for this one', () => {
            markAttachmentPresenceReconciled(JSON.stringify(['file', '/other-sync']));
            expect(__syncServiceTestUtils.hasCompletedCycleAgainstLocation({
                backend: 'file',
                locationScope: FILE_SCOPE,
                fastSyncScope: null,
            })).toBe(false);
        });
    });

    it('rejects an HTML/login response with 200 and a strong ETag during WebDAV setup', async () => {
        const fetchSpy = vi.fn(async () => new Response('<html>Sign in</html>', {
            status: 200,
            headers: { etag: '"login-v1"' },
        }));
        __syncServiceTestUtils.setDependenciesForTests({
            getTauriFetch: async () => fetchSpy as unknown as typeof fetch,
        });

        await expect(SyncService.testWebDavConnection({
            url: 'https://example.com/remote.php/dav/files/user/mindwtr',
            username: 'alice',
            password: 'secret',
        })).rejects.toThrow('WebDAV GET failed: invalid JSON');
        expect(fetchSpy).toHaveBeenCalledOnce();
    });

    it('stops WebDAV verification before sending a request when the stored password cannot be read', async () => {
        const { fetchSpy } = createTestWebdavCapabilityFetch();
        __syncServiceTestUtils.setDependenciesForTests({
            getTauriFetch: async () => fetchSpy as unknown as typeof fetch,
            invoke: async () => { throw new Error('Credential binding does not match'); },
            isTauriRuntime: () => true,
        });

        await expect(SyncService.testWebDavConnection({
            url: 'https://example.com/webdav',
            username: 'alice',
            hasPassword: true,
        })).rejects.toThrow('Could not read the saved WebDAV password');
        expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('reuses the stored WebDAV password when settings only expose hasPassword', async () => {
        const { fetchSpy } = createTestWebdavCapabilityFetch();
        const invoke = vi.fn(async (command: string) => {
            if (command === 'get_webdav_password') return 'stored-secret';
            if (command === 'get_webdav_config') return { url: 'https://example.com/remote.php/dav/files/user', username: 'alice', hasPassword: true };
            throw new Error(`unexpected command: ${command}`);
        });
        __syncServiceTestUtils.setDependenciesForTests({
            getTauriFetch: async () => fetchSpy as unknown as typeof fetch,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
            isTauriRuntime: () => true,
        });

        await SyncService.testWebDavConnection({
            url: 'https://example.com/remote.php/dav/files/user/mindwtr',
            username: 'alice',
            hasPassword: true,
        });

        expect(invoke).toHaveBeenCalledWith('get_webdav_password', undefined);
        const firstCall = fetchSpy.mock.calls[0];
        expect(firstCall).toBeDefined();
        if (!firstCall) {
            throw new Error('Expected WebDAV fetch call');
        }
        const init = firstCall[1] as RequestInit | undefined;
        expect(init?.headers).toMatchObject({
            Authorization: 'Basic YWxpY2U6c3RvcmVkLXNlY3JldA==',
        });
    });

    it('never sends the saved WebDAV password to a server the user has not saved yet', async () => {
        const { fetchSpy } = createTestWebdavCapabilityFetch();
        const invoke = vi.fn(async (command: string) => {
            if (command === 'get_webdav_password') return 'stored-secret';
            if (command === 'get_webdav_config') return { url: 'https://saved.example.com/dav', username: 'alice', hasPassword: true };
            throw new Error(`unexpected command: ${command}`);
        });
        __syncServiceTestUtils.setDependenciesForTests({
            getTauriFetch: async () => fetchSpy as unknown as typeof fetch,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
            isTauriRuntime: () => true,
        });

        for (const url of ['https://other.example.net/dav', 'http://saved.example.com/dav', 'https://saved.example.com:8443/dav']) {
            fetchSpy.mockClear();
            await SyncService.testWebDavConnection({ url, username: 'alice', hasPassword: true, allowInsecureHttp: true }).catch(() => undefined);
            for (const [, init] of fetchSpy.mock.calls) {
                expect(JSON.stringify((init as RequestInit | undefined)?.headers ?? {})).not.toContain('YWxpY2U6c3RvcmVkLXNlY3JldA==');
            }
        }
        expect(fetchSpy).toHaveBeenCalled();
    });

    it('falls back to the stored WebDAV password when the form field is empty after a restart (#899)', async () => {
        const { fetchSpy } = createTestWebdavCapabilityFetch();
        const invoke = vi.fn(async (command: string) => {
            if (command === 'get_webdav_password') return 'stored-secret';
            if (command === 'get_webdav_config') return { url: 'https://example.com/remote.php/dav/files/user', username: 'alice', hasPassword: true };
            throw new Error(`unexpected command: ${command}`);
        });
        __syncServiceTestUtils.setDependenciesForTests({
            getTauriFetch: async () => fetchSpy as unknown as typeof fetch,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
            isTauriRuntime: () => true,
        });


        await SyncService.testWebDavConnection({
            url: 'https://example.com/remote.php/dav/files/user/mindwtr',
            username: 'alice',
            password: '',
            hasPassword: true,
        });

        expect(invoke).toHaveBeenCalledWith('get_webdav_password', undefined);
        const firstCall = fetchSpy.mock.calls[0];
        expect(firstCall).toBeDefined();
        if (!firstCall) {
            throw new Error('Expected WebDAV fetch call');
        }
        const init = firstCall[1] as RequestInit | undefined;
        expect(init?.headers).toMatchObject({
            Authorization: 'Basic YWxpY2U6c3RvcmVkLXNlY3JldA==',
        });
    });

    it('keeps file watcher ignores active until sync completion after writing the sync file', async () => {
        const getMonotonicNowSpy = vi.spyOn(SyncService as any, 'getMonotonicNow');
        getMonotonicNowSpy.mockReturnValue(9_000);

        await (SyncService as any).markSyncWrite({
            tasks: [],
            projects: [],
            sections: [],
            areas: [],
            settings: {},
        } satisfies AppData);

        expect((SyncService as any).fileWriteIgnoreActive).toBe(true);
        expect((SyncService as any).ignoreFileEventsUntil).toBe(Number.POSITIVE_INFINITY);

        (SyncService as any).finalizeSyncWriteIgnoreWindow();

        expect((SyncService as any).fileWriteIgnoreActive).toBe(false);
        expect((SyncService as any).ignoreFileEventsUntil).toBe(11_000);
        getMonotonicNowSpy.mockRestore();
    });

    it('finalizes the sync file ignore window when external keep-local writes fail', async () => {
        const getMonotonicNowSpy = vi.spyOn(SyncService as any, 'getMonotonicNow');
        getMonotonicNowSpy.mockReturnValue(9_000);
        const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'get_sync_backend') return 'file';
            if (command === 'save_data') return undefined;
            if (command === 'get_data') return { tasks: [], projects: [], sections: [], areas: [], settings: {} };
            if (command === 'is_database_damaged') return false;
            if (command === 'acquire_file_sync_lease') return 'lease-token';
            if (command === 'release_file_sync_lease') {
                expect(args?.token).toBe('lease-token');
                return undefined;
            }
            if (command === 'write_sync_file') {
                expect(args?.leaseToken).toBe('lease-token');
                throw new Error('disk full');
            }
            throw new Error(`unexpected command: ${command}`);
        });
        __syncServiceTestUtils.setDependenciesForTests({
            flushPendingSave: vi.fn(async () => undefined),
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
            isTauriRuntime: () => true,
        });
        await __syncServiceTestUtils.persistLocalDataForTests({
            tasks: [],
            projects: [],
            sections: [],
            areas: [],
            settings: {},
        });
        (SyncService as any).didMigrate = true;
        (SyncService as any).pendingExternalSyncChange = {
            path: '/tmp/mindwtr-sync.json',
            localHash: 'local-hash',
            incomingHash: 'incoming-hash',
        };

        const result = await SyncService.resolveExternalSyncChange('keep-local');

        expect(result).toEqual({ success: false, error: 'disk full' });
        expect((SyncService as any).pendingExternalSyncChange).toEqual({
            path: '/tmp/mindwtr-sync.json',
            localHash: 'local-hash',
            incomingHash: 'incoming-hash',
        });
        expect((SyncService as any).fileWriteIgnoreActive).toBe(false);
        expect((SyncService as any).ignoreFileEventsUntil).toBe(11_000);
        getMonotonicNowSpy.mockRestore();
    });


    it.each([
        { reason: 'save-failed', fails: 'flush' },
        { reason: 'read-failed', fails: 'get_data' },
        { reason: 'read-failed', fails: 'is_database_damaged' },
        { reason: 'database-damaged', fails: 'none' },
    ])('refuses Keep local and leaves the sync file alone when the saved tasks are not safe to use ($reason, $fails)', async ({ reason, fails }) => {
        const commands: string[] = [];
        const logInfo = vi.fn(async () => null);
        const performSync = vi.spyOn(SyncService, 'performSync').mockResolvedValue({ success: true });
        const answer = (command: string, reply: unknown) => {
            if (command === fails) throw new Error('file is not a database');
            return reply;
        };
        __syncServiceTestUtils.setDependenciesForTests({
            flushPendingSave: vi.fn(async () => { answer('flush', undefined); }),
            getExternalCalendars: vi.fn(async () => []),
            getStoreState: () => ({
                lastDataChangeAt: 1,
                setError: vi.fn(),
                settings: {},
                _allTasks: [{ id: 'new-task', title: 'New', status: 'inbox', tags: [], contexts: [], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }],
                _allProjects: [],
                _allSections: [],
                _allAreas: [],
                _allPeople: [],
            }) as any,
            invoke: (async (command: string) => {
                commands.push(command);
                if (command === 'get_sync_backend') return 'file';
                if (command === 'acquire_file_sync_lease') return 'lease-token';
                if (command === 'get_data') return answer(command, { tasks: [], projects: [], sections: [], areas: [], settings: {} });
                if (command === 'is_database_damaged') return answer(command, reason === 'database-damaged');
                return undefined;
            }) as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
            isTauriRuntime: () => true,
            logInfo,
        });
        setPendingExternalSyncChangeForTests();

        const result = await SyncService.resolveExternalSyncChange('keep-local');

        expect(commands).not.toContain('write_sync_file');
        expect(performSync).not.toHaveBeenCalled();
        expect(result).toEqual({
            success: false,
            error: 'Keep local refused',
            localDataUnsafe: true,
        });
        expect((SyncService as any).pendingExternalSyncChange).toMatchObject({ incomingHash: 'incoming-hash' });
        expect(commands).toContain('release_file_sync_lease');
        expect(logInfo).toHaveBeenCalledWith('Keep local refused', {
            scope: 'sync',
            extra: { releaseCheck: 'v1.4.1/desktop-keep-local-refused', reason },
            force: true,
        });
    });

    it('retries a transient Dropbox request failure before giving up', async () => {
        const operation = vi.fn()
            .mockRejectedValueOnce(new TypeError('Network request failed'))
            .mockResolvedValue('ok');

        await expect((SyncService as any).runDropboxTransientRetry(operation)).resolves.toBe('ok');

        expect(operation).toHaveBeenCalledTimes(2);
    });

    it('does not retry non-transient Dropbox failures', async () => {
        const operation = vi.fn(async () => {
            throw new Error('Dropbox download failed: HTTP 409');
        });

        await expect((SyncService as any).runDropboxTransientRetry(operation))
            .rejects
            .toThrow('HTTP 409');

        expect(operation).toHaveBeenCalledTimes(1);
    });

    it('does not retry an unauthorized Dropbox failure (the auth-retry policy lives in createSyncBackendIO)', async () => {
        const operation = vi.fn(async () => {
            throw new DropboxUnauthorizedError('Dropbox upload failed: HTTP 401');
        });

        await expect((SyncService as any).runDropboxTransientRetry(operation))
            .rejects
            .toBeInstanceOf(DropboxUnauthorizedError);

        expect(operation).toHaveBeenCalledTimes(1);
    });

    it('does not swallow a lifecycle abort during the browser Dropbox read fallback', async () => {
        const requestAbortController = new AbortController();
        const nativeFetch = vi.fn(async () => new Response('', {
            status: 200,
            headers: { 'dropbox-api-result': '{"rev":"native-rev"}' },
        })) as typeof fetch;
        const cancelBody = vi.fn();
        const browserFetch = vi.fn(async () => new Response(new ReadableStream({
            pull: () => new Promise<void>(() => undefined),
            cancel: cancelBody,
        }), {
            status: 200,
            headers: { 'dropbox-api-result': '{"rev":"browser-rev"}' },
        })) as typeof fetch;
        const originalFetch = globalThis.fetch;
        globalThis.fetch = browserFetch;
        __syncServiceTestUtils.setDependenciesForTests({
            getTauriFetch: async () => nativeFetch,
        });

        try {
            const download = (SyncService as any).downloadDropboxWithFallback(
                { requestAbortController },
                'dropbox-token',
            );
            await waitForAssertion(() => expect(browserFetch).toHaveBeenCalledOnce());

            requestAbortController.abort(new DOMException('Sync cycle cancelled', 'AbortError'));

            await expect(download).rejects.toMatchObject({ name: 'AbortError' });
            expect(browserFetch).toHaveBeenCalledOnce();
            expect(cancelBody).toHaveBeenCalledOnce();
        } finally {
            globalThis.fetch = originalFetch;
        }
    });

    it('maps a native file fingerprint mismatch to a shared remote-write conflict', async () => {
        const remote = emptyAppData();
        const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'read_sync_file_versioned') {
                expect(args?.leaseToken).toBe('cycle-lease');
                return { data: remote, fingerprint: 'file:v1:sha256=initial' };
            }
            if (command === 'write_sync_file') {
                expect(args?.expectedFingerprint).toBe('file:v1:sha256=initial');
                expect(args?.leaseToken).toBe('cycle-lease');
                throw new Error('SYNC_FILE_WRITE_CONFLICT');
            }
            throw new Error(`unexpected command: ${command}`);
        });
        __syncServiceTestUtils.setDependenciesForTests({
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
            isTauriRuntime: () => true,
        });
        const io = await (SyncService as any).createBackendIO({
            backend: 'file',
            usesConfigOverride: false,
            networkWentOffline: false,
            removeNetworkListener: null,
            requestAbortController: new AbortController(),
            webdavConfig: null,
            cloudProvider: 'selfhosted',
            cloudConfig: null,
            dropboxAppKey: '',
            dropboxCredentialHandle: null,
            cachedDropboxAccessToken: null,
            syncPath: '/tmp/mindwtr-sync',
            fileBaseDir: '/tmp/mindwtr-sync',
            fileSyncLeaseToken: 'cycle-lease',
        });

        await expect(io.readRemote()).resolves.toBe(remote);
        await expect(io.writeRemote(remote)).rejects.toBeInstanceOf(SyncRemoteWriteConflict);
    });
});

describe('SyncService orchestration', () => {
    const createDeferred = <T = void>() => {
        let resolve!: (value: T | PromiseLike<T>) => void;
        let reject!: (reason?: unknown) => void;
        const promise = new Promise<T>((nextResolve, nextReject) => {
            resolve = nextResolve;
            reject = nextReject;
        });
        return { promise, resolve, reject };
    };

    const countInFlightStarts = (snapshots: Array<ReturnType<typeof SyncService.getSyncStatus>>) => (
        snapshots.reduce((count, snapshot, index) => {
            const previous = snapshots[index - 1];
            if (!previous?.inFlight && snapshot.inFlight) {
                return count + 1;
            }
            return count;
        }, 0)
    );

    it('blocks a new automatic sync while a workspace transition owns admission', async () => {
        const backendSpy = vi.spyOn(SyncService as any, 'getSyncBackend');
        const release = acquireWorkspaceTransitionLock();
        expect(release).not.toBeNull();
        try {
            await expect(SyncService.performSync()).resolves.toEqual({
                success: true,
                skipped: 'disabled',
            });
            expect(backendSpy).not.toHaveBeenCalled();
            expect(SyncService.getSyncStatus()).toMatchObject({ inFlight: false, queued: false });
        } finally {
            release?.();
        }
    });

    it('includes admitted sync-service queue work in its idle gate', async () => {
        const operation = createDeferred();
        const queued = __syncServiceTestUtils.runSyncRestoreExclusiveForTests(() => operation.promise);
        let idleSettled = false;
        const idle = SyncService.waitForSyncIdle(1_000).then((result) => {
            idleSettled = true;
            return result;
        });

        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(idleSettled).toBe(false);
        operation.resolve();
        await queued;
        await expect(idle).resolves.toBe(true);
    });

    it('drains a document writer admitted behind outer queue work before the transition', async () => {
        const blocker = createDeferred();
        const first = __syncServiceTestUtils.runSyncRestoreExclusiveForTests(() => blocker.promise);
        const write = vi.fn(async () => undefined);
        const admittedWriter = __syncServiceTestUtils.runSyncDocumentWriteExclusiveForTests(write);
        const release = acquireWorkspaceTransitionLock();
        expect(release).not.toBeNull();
        try {
            const idle = SyncService.waitForSyncIdle(1_000);
            const lateWrite = vi.fn(async () => undefined);
            await expect(
                __syncServiceTestUtils.runSyncDocumentWriteExclusiveForTests(lateWrite),
            ).rejects.toThrow('switching workspaces');
            expect(lateWrite).not.toHaveBeenCalled();

            blocker.resolve();
            await first;
            await admittedWriter;
            expect(write).toHaveBeenCalledOnce();
            await expect(idle).resolves.toBe(true);
        } finally {
            release?.();
        }
    });

    it('normalizes a native busy File Sync lease into a neutral deferred result', async () => {
        __syncServiceTestUtils.setDependenciesForTests({
            flushPendingSave: vi.fn(async () => undefined),
            getStoreState: () => ({
                fetchData: vi.fn(async () => undefined),
                lastDataChangeAt: 0,
                settings: {},
                setError: vi.fn(),
                updateSettings: vi.fn(async () => undefined),
            }) as any,
            invoke: vi.fn(async (command: string) => {
                if (command === 'acquire_file_sync_lease') {
                    throw new Error('SYNC_FILE_LOCK_BUSY: lock held by another process');
                }
                throw new Error(`unexpected command: ${command}`);
            }) as any,
            isTauriRuntime: () => false,
        });

        const result = await SyncService.performSync({
            manual: true,
            configOverride: { backend: 'file', syncPath: '/tmp/mindwtr-sync/data.json' },
        });

        expect(result).toMatchObject({
            success: true,
            skipped: 'fileSyncLockBusy',
            fileSyncLockDeferred: 'busy',
        });
        expect(result.error).toBeUndefined();
        expect(SyncService.getSyncStatus()).toMatchObject({
            inFlight: false,
            lastResult: null,
            lastResultAt: null,
        });
    });

    it('returns an actionable failure when the native File Sync lease is unavailable', async () => {
        __syncServiceTestUtils.setDependenciesForTests({
            flushPendingSave: vi.fn(async () => undefined),
            getStoreState: () => ({
                fetchData: vi.fn(async () => undefined),
                lastDataChangeAt: 0,
                settings: {},
                setError: vi.fn(),
                updateSettings: vi.fn(async () => undefined),
            }) as any,
            invoke: vi.fn(async (command: string) => {
                if (command === 'acquire_file_sync_lease') {
                    throw new Error('SYNC_FILE_LOCK_UNAVAILABLE: platform lease API failed');
                }
                throw new Error(`unexpected command: ${command}`);
            }) as any,
            isTauriRuntime: () => false,
        });

        const result = await SyncService.performSync({
            manual: true,
            configOverride: { backend: 'file', syncPath: '/tmp/mindwtr-sync/data.json' },
        });

        expect(result).toMatchObject({ success: false, fileSyncLockUnavailable: true });
        expect(result.error).toContain('Safe File Sync locking is unavailable');
    });

    it('normalizes the native lock-open failure into localized File Sync recovery', async () => {
        __syncServiceTestUtils.setDependenciesForTests({
            flushPendingSave: vi.fn(async () => undefined),
            getStoreState: () => ({
                fetchData: vi.fn(async () => undefined),
                lastDataChangeAt: 0,
                settings: {},
                setError: vi.fn(),
                updateSettings: vi.fn(async () => undefined),
            }) as any,
            invoke: vi.fn(async (command: string) => {
                if (command === 'acquire_file_sync_lease') {
                    throw new Error('Failed to open sync lock: permission denied');
                }
                throw new Error(`unexpected command: ${command}`);
            }) as any,
            isTauriRuntime: () => false,
        });

        await expect(SyncService.performSync({
            manual: true,
            configOverride: { backend: 'file', syncPath: '/tmp/mindwtr-sync/data.json' },
        })).resolves.toMatchObject({
            success: false,
            fileSyncLockUnavailable: true,
            error: expect.stringContaining('Safe File Sync locking is unavailable'),
        });
    });

    it('keeps a completed desktop File Sync cycle successful when lease release is deferred', async () => {
        const setupSpy = vi.spyOn(SyncService as any, 'setupDesktopCycle').mockImplementation(async (context: any) => {
            context.backend = 'file';
            context.fileSyncLeaseToken = 'cycle-lease';
            return {
                kind: 'ready',
                backend: 'file',
                cloudProvider: 'selfhosted',
                fastSyncScope: null,
                io: {
                    readRemote: vi.fn(async () => null),
                    writeRemote: vi.fn(async () => undefined),
                },
            };
        });
        try {
            __syncServiceTestUtils.setDependenciesForTests({
                flushPendingSave: vi.fn(async () => undefined),
                getStoreState: () => ({
                    fetchData: vi.fn(async () => undefined),
                    lastDataChangeAt: 0,
                    settings: {},
                    setError: vi.fn(),
                    updateSettings: vi.fn(async () => undefined),
                }) as any,
                applySyncedDataToStore: vi.fn(),
                performSyncCycle: vi.fn(async () => ({
                    data: { tasks: [], projects: [], sections: [], areas: [], settings: {} },
                    status: 'success',
                    stats: { tasks: {}, projects: {}, sections: {}, areas: {} },
                })) as any,
                invoke: vi.fn(async (command: string) => {
                    if (command === 'release_file_sync_lease') {
                        throw new Error('SYNC_FILE_LOCK_UNAVAILABLE: release failed');
                    }
                    throw new Error(`unexpected command: ${command}`);
                }) as any,
                isTauriRuntime: () => false,
            });

            const result = await SyncService.performSync({ manual: true });

            expect(result).toMatchObject({ success: true, fileSyncLockDeferred: 'cleanup' });
        } finally {
            setupSpy.mockRestore();
        }
    });

    it('restores the File Sync contention retry budget after an ordinary follow-up', async () => {
        let setupAttempt = 0;
        const setupSpy = vi.spyOn(SyncService as any, 'setupDesktopCycle').mockImplementation(async () => {
            setupAttempt += 1;
            if (setupAttempt === 1 || setupAttempt === 3) {
                throw new SyncFileLockBusyError(5);
            }
            return {
                kind: 'ready',
                backend: 'file',
                cloudProvider: 'selfhosted',
                fastSyncScope: null,
                io: {
                    readRemote: vi.fn(async () => null),
                    writeRemote: vi.fn(async () => ({
                        serverMergedRemoteData: setupAttempt === 2,
                    })),
                },
            };
        });
        try {
            __syncServiceTestUtils.setDependenciesForTests({
                flushPendingSave: vi.fn(async () => undefined),
                getStoreState: () => ({
                    fetchData: vi.fn(async () => undefined),
                    lastDataChangeAt: 0,
                    settings: {},
                    setError: vi.fn(),
                    updateSettings: vi.fn(async () => undefined),
                }) as any,
                getInMemoryAppDataSnapshot: () => emptyAppData(),
                applySyncedDataToStore: vi.fn(),
                performSyncCycle: vi.fn(async (io: any) => {
                    const local = await io.readLocal();
                    await io.writeRemote(local);
                    return {
                        data: local,
                        status: 'success',
                        stats: { tasks: {}, projects: {}, sections: {}, areas: {} },
                    };
                }) as any,
                isTauriRuntime: () => false,
            });

            await expect(SyncService.performSync({ manual: true })).resolves.toMatchObject({
                success: true,
                fileSyncLockDeferred: 'busy',
            });

            await waitForAssertion(() => expect(setupSpy).toHaveBeenCalledTimes(4));
            await waitForAssertion(() => expect(SyncService.getSyncStatus()).toMatchObject({
                inFlight: false,
                queued: false,
            }));
        } finally {
            setupSpy.mockRestore();
        }
    });

    it('re-runs a queued sync cycle after the in-flight sync finishes', async () => {
        const firstRun = createDeferred();
        const backendSpy = vi.spyOn(SyncService as any, 'getSyncBackend');
        let backendCalls = 0;
        backendSpy.mockImplementation(async () => {
            backendCalls += 1;
            if (backendCalls === 1) {
                await firstRun.promise;
            }
            return 'off';
        });
        const snapshots: Array<ReturnType<typeof SyncService.getSyncStatus>> = [];
        const unsubscribe = SyncService.subscribeSyncStatus((status) => {
            snapshots.push({ ...status });
        });

        const first = SyncService.performSync();
        await waitForAssertion(() => {
            expect(SyncService.getSyncStatus()).toMatchObject({
                inFlight: true,
                queued: false,
            });
        });
        const second = SyncService.performSync();
        await waitForAssertion(() => {
            expect(SyncService.getSyncStatus()).toMatchObject({
                inFlight: true,
                queued: true,
            });
        });
        firstRun.resolve();

        const [firstResult, secondResult] = await Promise.all([first, second]);
        expect(firstResult.success).toBe(true);
        expect(secondResult.success).toBe(true);
        await waitForAssertion(() => {
            expect(SyncService.getSyncStatus()).toMatchObject({
                inFlight: false,
                queued: false,
                lastResult: 'success',
            });
            expect(countInFlightStarts(snapshots)).toBe(2);
        });
        unsubscribe();

        expect(snapshots.some((status) => status.queued === true)).toBe(true);
    });

    it('queues an additional follow-up when a new request lands during the queued rerun', async () => {
        const firstRun = createDeferred();
        const secondRun = createDeferred();
        const backendSpy = vi.spyOn(SyncService as any, 'getSyncBackend');
        let backendCalls = 0;
        backendSpy.mockImplementation(async () => {
            backendCalls += 1;
            if (backendCalls === 1) {
                await firstRun.promise;
            } else if (backendCalls === 2) {
                await secondRun.promise;
            }
            return 'off';
        });
        const snapshots: Array<ReturnType<typeof SyncService.getSyncStatus>> = [];
        const unsubscribe = SyncService.subscribeSyncStatus((status) => {
            snapshots.push({ ...status });
        });

        const first = SyncService.performSync();
        await waitForAssertion(() => {
            expect(SyncService.getSyncStatus()).toMatchObject({
                inFlight: true,
                queued: false,
            });
        });
        const second = SyncService.performSync();
        await waitForAssertion(() => {
            expect(SyncService.getSyncStatus()).toMatchObject({
                inFlight: true,
                queued: true,
            });
        });
        firstRun.resolve();
        await waitForAssertion(() => {
            expect(backendCalls).toBeGreaterThanOrEqual(2);
            expect(SyncService.getSyncStatus().inFlight).toBe(true);
        });
        const third = SyncService.performSync();
        await waitForAssertion(() => {
            expect(SyncService.getSyncStatus()).toMatchObject({
                inFlight: true,
                queued: true,
            });
        });
        secondRun.resolve();

        const [firstResult, secondResult, thirdResult] = await Promise.all([first, second, third]);
        expect(firstResult.success).toBe(true);
        expect(secondResult.success).toBe(true);
        expect(thirdResult.success).toBe(true);
        await waitForAssertion(() => {
            expect(SyncService.getSyncStatus()).toMatchObject({
                inFlight: false,
                queued: false,
                lastResult: 'success',
            });
            expect(countInFlightStarts(snapshots)).toBe(3);
        });
        unsubscribe();
    });

    it('emits queued status updates while a sync is already in flight', async () => {
        const firstRun = createDeferred();
        const backendSpy = vi.spyOn(SyncService as any, 'getSyncBackend');
        let backendCalls = 0;
        backendSpy.mockImplementation(async () => {
            backendCalls += 1;
            if (backendCalls === 1) {
                await firstRun.promise;
            }
            return 'off';
        });

        const snapshots: Array<ReturnType<typeof SyncService.getSyncStatus>> = [];
        const unsubscribe = SyncService.subscribeSyncStatus((status) => {
            snapshots.push({ ...status });
        });

        const first = SyncService.performSync();
        await waitForAssertion(() => {
            expect(SyncService.getSyncStatus()).toMatchObject({
                inFlight: true,
                queued: false,
            });
        });
        const second = SyncService.performSync();
        await waitForAssertion(() => {
            expect(SyncService.getSyncStatus()).toMatchObject({
                inFlight: true,
                queued: true,
            });
        });
        firstRun.resolve();
        await Promise.all([first, second]);
        await waitForAssertion(() => {
            expect(SyncService.getSyncStatus()).toMatchObject({
                inFlight: false,
                queued: false,
                lastResult: 'success',
            });
        });
        unsubscribe();

        expect(snapshots.some((status) => status.inFlight === true)).toBe(true);
        expect(snapshots.some((status) => status.queued === true)).toBe(true);
    });

    it('waits for the active cycle and then proves a transient configuration on its own run', async () => {


        const firstRun = createDeferred();
        const backendSpy = vi.spyOn(SyncService as any, 'getSyncBackend');
        backendSpy.mockImplementation(async () => {
            await firstRun.promise;
            return 'off';
        });

        const first = SyncService.performSync();
        await waitForAssertion(() => {
            expect(SyncService.getSyncStatus().inFlight).toBe(true);
        });
        let proofSettled = false;
        const proof = SyncService.performSync({
            activationProbe: true,
            configOverride: { backend: 'off' },
            manual: true,
        }).then((result) => {
            proofSettled = true;
            return result;
        });

        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(proofSettled).toBe(false);
        expect(SyncService.getSyncStatus().queued).toBe(false);

        firstRun.resolve();
        await first;
        const proofResult = await proof;
        expect(proofResult).not.toMatchObject({ skipped: 'requeued' });
        await waitForAssertion(() => {
            expect(SyncService.getSyncStatus()).toMatchObject({
                inFlight: false,
                queued: false,
            });
        });


        expect(backendSpy).toHaveBeenCalledTimes(1);
    });

    it('rechecks workspace admission after an activation probe waits for an active cycle', async () => {
        const firstRun = createDeferred();
        const backendSpy = vi.spyOn(SyncService as any, 'getSyncBackend');
        backendSpy.mockImplementation(async () => {
            await firstRun.promise;
            return 'off';
        });

        const active = SyncService.performSync();
        await waitForAssertion(() => expect(SyncService.getSyncStatus().inFlight).toBe(true));
        const probe = SyncService.performSync({
            activationProbe: true,
            configOverride: { backend: 'off' },
            manual: true,
        });
        const release = acquireWorkspaceTransitionLock();
        expect(release).not.toBeNull();
        try {
            firstRun.resolve();
            await active;
            await expect(probe).resolves.toEqual({ success: true, skipped: 'disabled' });
            expect(backendSpy).toHaveBeenCalledTimes(1);
        } finally {
            release?.();
        }
    });

    it('serializes re-entrant sync calls triggered by sync status listeners', async () => {
        const firstRun = createDeferred();
        const backendSpy = vi.spyOn(SyncService as any, 'getSyncBackend');
        backendSpy.mockImplementation(async () => {
            await firstRun.promise;
            return 'off';
        });
        const snapshots: Array<ReturnType<typeof SyncService.getSyncStatus>> = [];
        const unsubscribeSnapshots = SyncService.subscribeSyncStatus((status) => {
            snapshots.push({ ...status });
        });

        let triggered = false;
        const unsubscribe = SyncService.subscribeSyncStatus((status) => {
            if (status.inFlight && !triggered) {
                triggered = true;
                void SyncService.performSync().catch(() => undefined);
            }
        });

        const resultPromise = SyncService.performSync();
        await waitForAssertion(() => {
            expect(triggered).toBe(true);
            expect(SyncService.getSyncStatus()).toMatchObject({
                inFlight: true,
                queued: true,
            });
        });
        firstRun.resolve();
        const result = await resultPromise;
        await waitForAssertion(() => {
            expect(SyncService.getSyncStatus()).toMatchObject({
                inFlight: false,
                queued: false,
                lastResult: 'success',
            });
            expect(countInFlightStarts(snapshots)).toBe(2);
        });
        unsubscribe();
        unsubscribeSnapshots();

        expect(result.success).toBe(true);
        expect(snapshots.some((status) => status.queued === true)).toBe(true);
    });

    it('uses the latest queued sync options for the follow-up run', async () => {
        const firstRun = createDeferred();
        const backendSpy = vi.spyOn(SyncService as any, 'getSyncBackend');
        let backendCalls = 0;
        backendSpy.mockImplementation(async () => {
            backendCalls += 1;
            if (backendCalls === 1) {
                await firstRun.promise;
            }
            return 'off';
        });

        const first = SyncService.performSync();
        await waitForAssertion(() => {
            expect(SyncService.getSyncStatus()).toMatchObject({
                inFlight: true,
                queued: false,
            });
        });
        const second = SyncService.performSync({ backendOverride: 'cloud' });
        const third = SyncService.performSync({ backendOverride: 'off' });
        await waitForAssertion(() => {
            expect(SyncService.getSyncStatus()).toMatchObject({
                inFlight: true,
                queued: true,
            });
        });
        firstRun.resolve();

        const [firstResult, secondResult, thirdResult] = await Promise.all([first, second, third]);
        expect(firstResult.success).toBe(true);
        expect(secondResult.success).toBe(true);
        expect(thirdResult.success).toBe(true);
        await waitForAssertion(() => {
            expect(SyncService.getSyncStatus()).toMatchObject({
                inFlight: false,
                queued: false,
                lastResult: 'success',
            });
        });

        expect(backendCalls).toBe(1);
    });

    it('runs a queued follow-up sync after an in-flight failure and answers the queued request with it', async () => {
        const firstRun = createDeferred();
        const backendSpy = vi.spyOn(SyncService as any, 'getSyncBackend');
        let backendCalls = 0;
        backendSpy.mockImplementation(async () => {
            backendCalls += 1;
            if (backendCalls === 1) {
                await firstRun.promise;
                throw new Error('temporary backend failure');
            }
            return 'off';
        });

        const first = SyncService.performSync();
        await waitForAssertion(() => {
            expect(SyncService.getSyncStatus()).toMatchObject({
                inFlight: true,
                queued: false,
            });
        });
        const second = SyncService.performSync();
        await waitForAssertion(() => {
            expect(SyncService.getSyncStatus()).toMatchObject({
                inFlight: true,
                queued: true,
            });
        });
        firstRun.resolve();
        const [firstResult, secondResult] = await Promise.all([first, second]);

        expect(firstResult.success).toBe(false);
        expect(secondResult.success).toBe(true);

        await waitForAssertion(() => {
            expect(SyncService.getSyncStatus()).toMatchObject({
                inFlight: false,
                queued: false,
                lastResult: 'success',
            });
        });
    });

    it('does not advance the last successful local change marker if sync status persistence fails', async () => {
        const updateSettings = vi.fn(async () => {
            throw new Error('disk full');
        });
        const storeState = {
            lastDataChangeAt: 123,
            updateSettings,
        };
        __syncServiceTestUtils.setDependenciesForTests({
            getStoreState: () => storeState as any,
            logWarn: vi.fn(async () => undefined) as any,
        });

        const persisted = await (SyncService as any).persistSuccessfulSyncStatus(
            'success',
            '2026-04-01T00:00:00.000Z'
        );

        expect(persisted).toBe(false);
        expect(updateSettings).toHaveBeenCalledTimes(1);
        expect((SyncService as any).lastSuccessfulSyncLocalChangeAt).toBe(0);
    });

    it('reports pending local changes for desktop auto-sync only after local data changes', () => {
        const storeState = {
            lastDataChangeAt: 0,
        };
        __syncServiceTestUtils.setDependenciesForTests({
            getStoreState: () => storeState as any,
        });

        expect(SyncService.hasPendingLocalChangesForAutoSync()).toBe(false);

        (SyncService as any).lastSuccessfulSyncLocalChangeAt = 100;
        storeState.lastDataChangeAt = 100;
        expect(SyncService.hasPendingLocalChangesForAutoSync()).toBe(false);

        storeState.lastDataChangeAt = 101;
        expect(SyncService.hasPendingLocalChangesForAutoSync()).toBe(true);
    });

    it('refreshes store data without overwriting synced settings after a successful sync', async () => {
        const callOrder: string[] = [];
        const storeState = {
            lastDataChangeAt: 0,
            settings: {},
            fetchData: vi.fn(async () => {
                callOrder.push('fetchData');
            }),
            updateSettings: vi.fn(async () => {
                callOrder.push('updateSettings');
            }),
            setError: vi.fn(),
        };
        const setupSpy = vi.spyOn(SyncService as any, 'setupDesktopCycle').mockImplementation(async (context: any) => {
            context.backend = 'file';
            context.fileSyncLeaseToken = 'cycle-lease';
            return {
                kind: 'ready',
                backend: 'file',
                cloudProvider: 'selfhosted',
                fastSyncScope: null,
                io: {
                    readRemote: vi.fn(async () => null),
                    writeRemote: vi.fn(async () => undefined),
                },
            };
        });

        try {
            __syncServiceTestUtils.setDependenciesForTests({
                flushPendingSave: vi.fn(async () => undefined),
                invoke: vi.fn(async (command: string, args?: Record<string, unknown>) => {
                    if (command === 'release_file_sync_lease') {
                        expect(args?.token).toBe('cycle-lease');
                        callOrder.push('releaseFileSyncLease');
                        return undefined;
                    }
                    throw new Error(`unexpected command: ${command}`);
                }) as any,
                getStoreState: () => storeState as any,
                applySyncedDataToStore: vi.fn(() => {
                    callOrder.push('applySyncedDataToStore');
                }),
                performSyncCycle: vi.fn(async () => ({
                    data: {
                        tasks: [],
                        projects: [],
                        sections: [],
                        areas: [],
                        settings: {},
                    } satisfies AppData,
                    status: 'success' as const,
                    stats: {
                        tasks: {},
                        projects: {},
                        sections: {},
                        areas: {},
                    } as any,
                })),
            });

            const result = await SyncService.performSync();

            expect(result.success).toBe(true);
            expect(callOrder).toEqual(['applySyncedDataToStore', 'releaseFileSyncLease']);
            expect(storeState.fetchData).not.toHaveBeenCalled();
            expect(storeState.updateSettings).not.toHaveBeenCalled();
        } finally {
            setupSpy.mockRestore();
        }
    });

    it('keeps an edit made after the refresh step\'s last snapshot check in the store and pending for auto sync', async () => {
        const task = (title: string, rev: number) => ({
            id: 'task-1', title, status: 'next' as const, tags: [], contexts: [], rev, revBy: 'device',
            createdAt: '2026-04-01T00:00:00.000Z', updatedAt: `2026-04-01T00:0${rev}:00.000Z`,
        });
        const remoteProject = {
            id: 'project-1', title: 'From the other device', status: 'active' as const, color: '#94a3b8', order: 0, tagIds: [],
            createdAt: '2026-04-01T00:00:00.000Z', updatedAt: '2026-04-01T00:02:00.000Z', rev: 1, revBy: 'other-device',
        };
        const local: AppData = { tasks: [task('Local', 1)], projects: [], sections: [], areas: [], people: [], settings: {} };
        const merged: AppData = { ...local, tasks: [task('Merged', 2)], projects: [remoteProject] };
        const storeState = {
            lastDataChangeAt: 1_000,
            settings: {},
            fetchData: vi.fn(async () => undefined),
            updateSettings: vi.fn(async () => undefined),
            setError: vi.fn(),
        };
        let shown = local;
        let cycleReturned = false;
        let edited = false;
        const editInTheGap = async () => {
            if (!cycleReturned || edited) return;
            edited = true;
            shown = { ...shown, tasks: [task('Edited', 3)] };
            storeState.lastDataChangeAt = 2_000;
        };
        const applySyncedDataToStore = vi.fn((data: AppData) => { shown = data; });
        const logInfo = vi.fn(async () => undefined);
        const setupSpy = vi.spyOn(SyncService as any, 'setupDesktopCycle').mockImplementation(async () => ({
            kind: 'ready',
            backend: 'webdav',
            cloudProvider: 'selfhosted',
            fastSyncScope: null,
            io: {
                readRemote: vi.fn(async () => merged),
                writeRemote: vi.fn(async () => undefined),
                acquireRemoteMutationFence: async () => ({
                    assertHeld: editInTheGap, renew: async () => undefined, release: async () => undefined,
                    retryAfterMs: () => 0,
                }),
            },
        }));
        try {
            __syncServiceTestUtils.setDependenciesForTests({
                flushPendingSave: vi.fn(async () => undefined),
                invoke: vi.fn(async () => undefined) as any,
                getStoreState: () => storeState as any,
                getInMemoryAppDataSnapshot: () => shown,
                applySyncedDataToStore,
                logInfo: logInfo as any,
                performSyncCycle: vi.fn(async (io) => {
                    await io.writeLocal(merged);
                    await io.writeRemote(merged);
                    cycleReturned = true;
                    return { data: merged, status: 'success' as const, stats: { tasks: {}, projects: {}, sections: {}, areas: {} } as any };
                }),
            });

            expect((await SyncService.performSync()).success).toBe(true);

            expect(shown.tasks[0]?.title).toBe('Edited');
            expect(shown.projects).toEqual([expect.objectContaining({ id: 'project-1', title: 'From the other device' })]);
            expect(applySyncedDataToStore).toHaveBeenCalledTimes(1);
            expect(SyncService.hasPendingLocalChangesForAutoSync()).toBe(true);
            expect(logInfo).toHaveBeenCalledWith('Sync store refresh kept an edit made after the last snapshot check', expect.objectContaining({
                force: true, extra: expect.objectContaining({ releaseCheck: 'v1.3.9/sync-finalize-revert', outcome: 'kept-edit' }),
            }));
        } finally {
            setupSpy.mockRestore();
        }
    });

    it('does not record fast-sync state after post-remote attachment phases change the sync payload', async () => {
        const syncedData: AppData = {
            tasks: [{
                id: 'task-1',
                title: 'Before cleanup',
                status: 'next',
                tags: [],
                contexts: [],


                attachments: [{
                    id: 'attachment-1',
                    kind: 'file',
                    title: 'notes.pdf',
                    uri: '/tmp/notes.pdf',
                    createdAt: '2026-04-01T00:00:00.000Z',
                    updatedAt: '2026-04-01T00:00:00.000Z',
                }],
                createdAt: '2026-04-01T00:00:00.000Z',
                updatedAt: '2026-04-01T00:00:00.000Z',
            }],
            projects: [],
            sections: [],
            areas: [],
            settings: {},
        };
        const storeState = {
            lastDataChangeAt: 0,
            settings: {},
            fetchData: vi.fn(async () => undefined),
            updateSettings: vi.fn(async () => undefined),
            setError: vi.fn(),
        };
        const readRemoteFingerprint = vi.fn(async () => 'remote-fp-1');


        const setupSpy = vi.spyOn(SyncService as any, 'setupDesktopCycle').mockImplementation(async () => ({
            kind: 'ready',
            backend: 'file',
            cloudProvider: 'selfhosted',
            fastSyncScope: 'scope-fast-state-test',
            io: {
                readRemote: vi.fn(async () => null),
                writeRemote: vi.fn(async () => undefined),
                readRemoteFingerprint,
                syncAttachments: vi.fn(async (data: AppData) => ({
                    ...data,
                    tasks: [{
                        ...data.tasks[0],
                        title: 'After cleanup',
                    }],
                })),
            },
        }));
        localStorage.removeItem('mindwtr-fast-sync-state-v1');

        try {
            __syncServiceTestUtils.setDependenciesForTests({
                isTauriRuntime: () => true,
                invoke: vi.fn(async (command: string) => (
                    command === 'get_data' ? (syncedData as unknown) : undefined
                )) as any,
                markLocalWrite: vi.fn(),
                markLocalSqliteWrite: vi.fn(),
                applySyncedDataToStore: vi.fn(),
                getExternalCalendars: async () => [],
                setExternalCalendars: vi.fn(),
                flushPendingSave: vi.fn(async () => undefined),
                getStoreState: () => storeState as any,
                performSyncCycle: vi.fn(async () => ({
                    data: syncedData,
                    status: 'success' as const,
                    stats: {
                        tasks: {},
                        projects: {},
                        sections: {},
                        areas: {},
                    } as any,
                })),
            });

            const result = await SyncService.performSync();

            expect(result.success).toBe(true);
            expect(localStorage.getItem('mindwtr-fast-sync-state-v1')).toBeNull();
            expect(readRemoteFingerprint).not.toHaveBeenCalled();
        } finally {
            setupSpy.mockRestore();
            localStorage.removeItem('mindwtr-fast-sync-state-v1');
        }
    });
});


describe('Dropbox connection status probe reporting', () => {
    it('reports each distinct probe failure once, re-arming after success', async () => {
        const reportError = vi.fn();
        let failure: string | null = 'keyring down';
        const invoke = vi.fn(async (command: string) => {
            if (command === 'is_dropbox_connected') {
                if (failure) throw new Error(failure);
                return true;
            }
            return undefined;
        });
        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: invoke as unknown as <T>(command: string, args?: Record<string, unknown>) => Promise<T>,
            reportError,
        });

        await expect(SyncService.isDropboxConnected('app-key')).resolves.toBe(false);
        await expect(SyncService.isDropboxConnected('app-key')).resolves.toBe(false);
        expect(reportError).toHaveBeenCalledTimes(1);

        failure = 'portal denied';
        await expect(SyncService.isDropboxConnected('app-key')).resolves.toBe(false);
        expect(reportError).toHaveBeenCalledTimes(2);

        failure = null;
        await expect(SyncService.isDropboxConnected('app-key')).resolves.toBe(true);

        failure = 'keyring down';
        await expect(SyncService.isDropboxConnected('app-key')).resolves.toBe(false);
        expect(reportError).toHaveBeenCalledTimes(3);
    });
});

describe('desktop carryIdleCycleSnapshot and external DB write invalidation', () => {
    const makeTask = (id: string, title: string): AppData['tasks'][number] => ({
        id,
        title,
        status: 'inbox',
        tags: [],
        contexts: [],
        createdAt: '2026-07-01T00:00:00.000Z',
        updatedAt: '2026-07-01T00:00:00.000Z',
        rev: 1,
        revBy: 'desktop-a',
    });

    const createDesktopIdleHarness = async (options: {
        startWatcher?: boolean;
        failDataVersion?: boolean;
        editLockCount?: number;
    } = {}) => {
        const initialTask = makeTask('t-1', 'Initial task');
        let sqliteData: AppData = {
            tasks: [initialTask],
            projects: [],
            sections: [],
            areas: [],
            people: [],
            settings: {},
        };
        let remoteData: AppData = JSON.parse(JSON.stringify(sqliteData)) as AppData;
        let sqliteDataVersion = 7;
        let getDataCalls = 0;
        let writeRemoteCalls = 0;
        let localApiListener: (() => void) | null = null;
        const infoLogs: Array<{ message: string; extra?: Record<string, unknown> }> = [];
        const storeState = {
            lastDataChangeAt: 100,
            settings: {} as AppData['settings'],
            _allTasks: [...sqliteData.tasks],
            _allProjects: [],
            _allSections: [],
            _allAreas: [],
            _allPeople: [],
            fetchData: vi.fn(async () => undefined),
            updateSettings: vi.fn(async () => undefined),
            setError: vi.fn(),
        };

        const previousTauriInternals = (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
        (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};

        const watcher = createLocalDataWatcherController({
            isWindowVisible: () => false,
            getEditLockCount: () => options.editLockCount ?? 0,
            watchFile: async () => () => undefined,
            readDataVersion: async () => sqliteDataVersion,
            listenLocalApiWrite: async (onWrite) => {
                localApiListener = onWrite;
                return () => {
                    if (localApiListener === onWrite) localApiListener = null;
                };
            },
            startDataVersionPoll: () => () => undefined,
            logInfo: () => undefined,
            logWarn: () => undefined,
            logReleaseCheck: () => undefined,
        });
        if (options.startWatcher !== false) {
            await watcher.start('/tmp/mindwtr-test/data.json', '/tmp/mindwtr-test/mindwtr.db');
        }

        const setupSpy = vi.spyOn(SyncService as any, 'setupDesktopCycle').mockImplementation(async () => ({
            kind: 'ready',
            backend: 'webdav',
            cloudProvider: 'selfhosted',
            fastSyncScope: 'desktop-idle-scope',
            io: {
                readRemote: vi.fn(async () => JSON.parse(JSON.stringify(remoteData)) as AppData),
                writeRemote: vi.fn(async (sanitized: AppData) => {
                    writeRemoteCalls += 1;
                    remoteData = JSON.parse(JSON.stringify(sanitized)) as AppData;
                    return { fingerprint: `webdav:v1:etag="v${writeRemoteCalls + 1}"` };
                }),
                readRemoteFingerprint: vi.fn(async () => `webdav:v1:etag="v${writeRemoteCalls + 1}"`),
                getCachedRemoteFingerprint: () => `webdav:v1:etag="v${writeRemoteCalls + 1}"`,
            },
        }));

        __syncServiceTestUtils.setDependenciesForTests({
            isTauriRuntime: () => true,
            invoke: vi.fn(async (command: string, args?: Record<string, unknown>) => {
                if (command === 'get_sqlite_data_version') {
                    if (options.failDataVersion) throw new Error('sqlite version unavailable');
                    return sqliteDataVersion;
                }
                if (command === 'get_data') {
                    getDataCalls += 1;
                    return JSON.parse(JSON.stringify(sqliteData));
                }
                if (command === 'save_data') {
                    sqliteData = JSON.parse(JSON.stringify(args?.data ?? sqliteData)) as AppData;
                    return JSON.parse(JSON.stringify(sqliteData));
                }
                return undefined;
            }) as any,
            markLocalWrite: vi.fn(),
            markLocalSqliteWrite: vi.fn(),
            applySyncedDataToStore: vi.fn((data: AppData) => {
                storeState._allTasks = [...data.tasks];
            }),
            getExternalCalendars: async () => [],
            setExternalCalendars: vi.fn(),
            flushPendingSave: vi.fn(async () => undefined),
            getStoreState: () => storeState as any,
            getInMemoryAppDataSnapshot: () => JSON.parse(JSON.stringify({
                tasks: storeState._allTasks,
                projects: storeState._allProjects,
                sections: storeState._allSections,
                areas: storeState._allAreas,
                people: storeState._allPeople,
                settings: storeState.settings,
            })) as AppData,
            logInfo: vi.fn(async (message: string, context?: { extra?: Record<string, unknown> }) => {
                infoLogs.push({ message, extra: context?.extra });
                return null;
            }),
        });

        const primeIdleSnapshot = async () => {
            expect(await SyncService.performSync({ manual: false })).toMatchObject({ success: true });
            expect(await SyncService.performSync({ manual: false })).toMatchObject({ success: true, skipped: 'unchanged' });
        };

        return {
            watcher,
            setupSpy,
            infoLogs,
            getDataCalls: () => getDataCalls,
            writeRemoteCalls: () => writeRemoteCalls,
            getRemoteTasks: () => remoteData.tasks.map((task) => task.title),
            writeExternalSqlite: (task: AppData['tasks'][number], bumpDataVersion: boolean) => {
                sqliteData = { ...sqliteData, tasks: [...sqliteData.tasks, task] };
                if (bumpDataVersion) sqliteDataVersion += 1;
            },
            emitLocalApiDataChanged: () => {
                localApiListener?.();
            },
            primeIdleSnapshot,
            cleanup: () => {
                watcher.stop();
                setupSpy.mockRestore();
                if (previousTauriInternals === undefined) {
                    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
                } else {
                    (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = previousTauriInternals;
                }
            },
        };
    };

    it('reuses the carried idle snapshot on an unchanged automatic sync without calling get_data again', async () => {
        const h = await createDesktopIdleHarness();
        try {
            await h.primeIdleSnapshot();
            const callsBefore = h.getDataCalls();
            h.infoLogs.length = 0;

            const result = await SyncService.performSync({ manual: false });

            expect(result).toMatchObject({ success: true, skipped: 'unchanged' });
            expect(h.getDataCalls()).toBe(callsBefore);
            expect(h.infoLogs).toContainEqual({
                message: 'Desktop sync idle snapshot checked',
                extra: {
                    releaseCheck: 'v1.4.1/desktop-idle-sync-snapshot',
                    outcome: 'reused',
                },
            });
        } finally {
            h.cleanup();
        }
    });

    it('drops the carried idle snapshot when an external MCP or CLI write increments SQLite data_version', async () => {
        const h = await createDesktopIdleHarness();
        try {
            await h.primeIdleSnapshot();
            const callsBefore = h.getDataCalls();
            h.infoLogs.length = 0;

            h.writeExternalSqlite(makeTask('t-mcp', 'Written by MCP'), true);

            const result = await SyncService.performSync({ manual: false });

            expect(result.success).toBe(true);
            expect(result.skipped).toBeUndefined();
            expect(h.getDataCalls()).toBeGreaterThan(callsBefore);
            expect(h.getRemoteTasks()).toContain('Written by MCP');
            expect(h.infoLogs).toContainEqual({
                message: 'Desktop sync idle snapshot checked',
                extra: {
                    releaseCheck: 'v1.4.1/desktop-idle-sync-snapshot',
                    outcome: 'dropped',
                    reason: 'data-version',
                },
            });
        } finally {
            h.cleanup();
        }
    });

    it('drops the carried idle snapshot immediately on local-api-data-changed even when data_version is unchanged', async () => {
        const h = await createDesktopIdleHarness({ editLockCount: 1 });
        try {
            await h.primeIdleSnapshot();
            const callsBefore = h.getDataCalls();
            h.infoLogs.length = 0;

            h.writeExternalSqlite(makeTask('t-api', 'Written by Local API'), false);
            h.emitLocalApiDataChanged();

            const result = await SyncService.performSync({ manual: false });

            expect(result.success).toBe(true);
            expect(result.skipped).toBeUndefined();
            expect(h.getDataCalls()).toBeGreaterThan(callsBefore);
            expect(h.getRemoteTasks()).toContain('Written by Local API');
            expect(h.infoLogs).toContainEqual({
                message: 'Desktop sync idle snapshot checked',
                extra: {
                    releaseCheck: 'v1.4.1/desktop-idle-sync-snapshot',
                    outcome: 'dropped',
                    reason: 'local-api-event',
                },
            });
        } finally {
            h.cleanup();
        }
    });

    it('fails closed and still reads get_data when the local-api listener is inactive or data_version is unavailable', async () => {
        const hNoListener = await createDesktopIdleHarness({ startWatcher: false });
        try {
            await hNoListener.primeIdleSnapshot();
            const callsBefore = hNoListener.getDataCalls();
            await SyncService.performSync({ manual: false });
            expect(hNoListener.getDataCalls()).toBeGreaterThan(callsBefore);
        } finally {
            hNoListener.cleanup();
        }

        await SyncService.resetForTests();
        localStorage.clear();

        const hNoVersion = await createDesktopIdleHarness({ failDataVersion: true });
        try {
            await hNoVersion.primeIdleSnapshot();
            const callsBefore = hNoVersion.getDataCalls();
            await SyncService.performSync({ manual: false });
            expect(hNoVersion.getDataCalls()).toBeGreaterThan(callsBefore);
        } finally {
            hNoVersion.cleanup();
        }
    });
});

describe('external sync change toast', () => {
    it('uses the app language for the merged-changes toast', async () => {
        await loadTranslations('de');
        expect(externalSyncMergedMessage(0, 'de')).toBe('Die Synchronisierung hat externe Änderungen zusammengeführt.');
        expect(externalSyncMergedMessage(2, 'de')).toBe(
            'Die Synchronisierung hat externe Änderungen mit 2 gelösten Konflikt(en) zusammengeführt.',
        );
        expect(externalSyncMergedMessage(1, 'en')).toBe('Sync merged external changes with 1 conflict(s) resolved.');
    });
});
