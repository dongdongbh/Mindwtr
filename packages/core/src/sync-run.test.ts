import { afterEach, beforeEach, describe, expect, it, vi, onTestFinished } from 'vitest';
import { noteSyncBackendActivated } from './sync-activation-history';

import type { AppData, Attachment, Project, SavedFilter, SortField, Task } from './types';
import { normalizeFocusSortBy } from './focus-controls';
import { FOCUS_SORT_OPTIONS } from './task-list-sort-options';
import type {
    SyncBackendIO,
    SyncRunNotifier,
    SyncRunDiagnosticEvent,
    SyncRunPlatformHooks,
    SyncRunPolicy,
    SyncRunAttachmentHelpers,
    SyncRunStorage,
    SyncRunStoreBridge,
    SyncStatusUpdates,
} from './sync-run-ports';
import { SyncRemoteWriteConflict } from './sync-run-ports';
import { runStoreCommand } from './store-write-gate';
import { forgetCheckedSyncLibrary } from './sync-checked-library';
import { clearIdleSyncCycleSnapshot, normalizeRemoteWriteResult, runSharedSyncCycle, syncUrlPathForLog } from './sync-run';
import { buildDiagnosticsErrorEntry } from './diagnostics-log';
import { normalizeAppData } from './sync-normalization';
import { TASK_SYNC_FIELD_SCHEMA } from './task-sync-schema';
import { cloneAppData } from './sync-runtime-utils';
import { computeRemoteSyncDocumentFingerprint, parseSyncDocument, toRemoteSyncDocument } from './sync-document';
import { areSyncPayloadsEqual, toStableSyncJson } from './sync-helpers';
import { getActiveSavedFilterTaskOrder } from './saved-filter-task-order';
import { normalizeSavedFilter } from './saved-filters';
import type { FastSyncState } from './sync-fast-sync';
import { createSyncBackendIO, type SyncTransport } from './sync-backend-io';
import {
    SyncFileGenerationCorruptError,
    SyncFileLockBusyError,
    SyncFileLockUnavailableError,
    type SyncBackend,
} from './sync-service-utils';
import type { SyncCycleIO, SyncCycleResult } from './sync-types';
import { mergeAppData, mergeAppDataWithStats, performSyncCycle } from './sync';
import { consoleLogger, setLogger, type LogPayload } from './logger';
import {
    SyncRemoteMutationFenceBusyError,
    SyncRemoteMutationFenceLostError,
    type SyncRemoteMutationFenceLease,
} from './sync-remote-fence';
import { AttachmentUploadTooLargeError, applyAttachmentPatches, runAttachmentTransferLifecycle } from './attachment-transfer';
import { buildCloudKey } from './attachment-paths';
import { isAttachmentKeptWithoutFile } from './unreachable-attachments';
import { markAttachmentUnrecoverable } from './attachment-validation';
import { clearAttachmentUploadGiveUps, getAttachmentUploadNoteKey, getHeldUploadRetryAt, recordNeverUploadedAttachmentRefusal } from './attachment-upload-refusal';
import { createMobileAttachmentFiles } from './mobile-attachment-files';
import { createMobileAttachmentCommon } from './mobile-attachment-common';
import { createMobileAttachmentBackends } from './mobile-attachment-backends';
import { cloudAttachmentExists } from './cloud';
import { createMemoryFileSystem, createMemoryStorage, createRecordingLog, MANAGED } from './__fixtures__/mobile-attachment-fakes';
import { SyncEncryptionPartlyEncryptedError } from './sync-encryption';
import { NativeAttachmentCleanupUnconfirmedError } from './native-attachment-cleanup';
import { LocalSyncAbort } from './sync-client-helpers';
import { resetForTests } from './store';
import { isArchiveRetentionSyncCompleted } from './store-archive-retention';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openScratchSqlite } from './screen-parity.replay';
import { SqliteAdapter } from './sqlite-adapter';


beforeEach(() => {
    clearAttachmentUploadGiveUps();
    clearIdleSyncCycleSnapshot();
    forgetCheckedSyncLibrary();
});

const NOW = new Date('2026-07-13T10:00:00.000Z');
const STAMP = '2026-07-01T00:00:00.000Z';

const createTask = (id: string, title: string): Task => ({
    id,
    title,
    status: 'inbox',
    createdAt: STAMP,
    updatedAt: STAMP,
} as Task);

const createData = (tasks: Task[] = [], settings: AppData['settings'] = {}): AppData => normalizeAppData({
    tasks,
    projects: [],
    sections: [],
    areas: [],
    people: [],
    settings,
});

const createFenceLease = (overrides: Partial<SyncRemoteMutationFenceLease> = {}): SyncRemoteMutationFenceLease => ({
    assertHeld: vi.fn().mockResolvedValue(undefined),
    renew: vi.fn().mockResolvedValue(undefined),
    release: vi.fn().mockResolvedValue(undefined),
    retryAfterMs: vi.fn(() => 5_000),
    ...overrides,
});

type HarnessConfig = {
    local?: AppData;
    remote?: AppData | null;
    backend?: SyncBackend;
    fastSyncScope?: string | null;
    locationScope?: string | null;
    manual?: boolean;
    activationProbe?: boolean;
    ignorePendingRemoteWriteBackoff?: boolean;
    policy?: Partial<SyncRunPolicy>;
    io?: Partial<SyncBackendIO>;
    hooks?: Partial<SyncRunPlatformHooks>;
    storage?: Partial<SyncRunStorage>;
    attachmentCleanupIntervalMs?: number;
    performSyncCycle?: (io: SyncCycleIO) => Promise<SyncCycleResult>;
};

const createHarness = (config: HarnessConfig = {}) => {
    const initial = config.local ?? createData([createTask('t-local', 'Local task')]);
    const harness = {
        lastDataChangeAt: 1,
        inMemory: cloneAppData(initial),
        persisted: cloneAppData(initial),
        remote: (config.remote === undefined ? null : config.remote) as AppData | null,
        fastStates: new Map<string, FastSyncState>(),
        statusUpdates: [] as SyncStatusUpdates[],
        steps: [] as string[],
        warnings: [] as { message: string; error?: unknown }[],
        infos: [] as { message: string; extra?: Record<string, string> }[],
        diagnostics: [] as string[],
        diagnosticEvents: [] as SyncRunDiagnosticEvent[],
        uiErrors: [] as (string | null)[],
        callOrder: [] as string[],
    };

    const io: SyncBackendIO = {
        readRemote: vi.fn(async () => {
            harness.callOrder.push('readRemote');
            return harness.remote ? cloneAppData(harness.remote) : null;
        }),
        writeRemote: vi.fn(async (sanitized: AppData) => {
            harness.callOrder.push('writeRemote');
            harness.remote = cloneAppData(sanitized);
            return { fingerprint: `remote-fp-${JSON.stringify(sanitized.tasks.map((task) => task.id).sort())}` };
        }),
        readRemoteFingerprint: vi.fn(async () => (
            harness.remote
                ? `remote-fp-${JSON.stringify(harness.remote.tasks.map((task) => task.id).sort())}`
                : null
        )),
        ...config.io,
    };

    const store: SyncRunStoreBridge = {
        getLastDataChangeAt: () => harness.lastDataChangeAt,
        getInMemorySnapshot: () => cloneAppData(harness.inMemory),

        captureInMemorySnapshot: () => ({
            tasks: [...harness.inMemory.tasks],
            projects: [...harness.inMemory.projects],
            sections: [...harness.inMemory.sections],
            areas: [...harness.inMemory.areas],
            people: [...(harness.inMemory.people ?? [])],
            settings: harness.inMemory.settings,
        }),
        flushPendingSave: vi.fn(async () => {
            harness.callOrder.push('flush');
        }),
        setUiError: (message) => harness.uiErrors.push(message),
        getSettings: () => harness.inMemory.settings,
    };

    const storage: SyncRunStorage = {
        readPersistedLocal: vi.fn(async () => cloneAppData(harness.persisted)),
        persistLocal: vi.fn(async (data: AppData) => {
            harness.callOrder.push('persistLocal');
            harness.persisted = cloneAppData(data);
        }),
        persistSyncStatus: vi.fn(async (updates) => {
            harness.statusUpdates.push(updates);
        }),

        readTokenOf: () => ({ epoch: 0, generation: 0 }),
        readFastSyncState: vi.fn(async (scope: string) => harness.fastStates.get(scope) ?? null),
        writeFastSyncState: vi.fn(async (state: FastSyncState) => {
            harness.fastStates.set(state.scope, state);
        }),
        injectExternalCalendars: vi.fn(async (data: AppData) => data),
        persistExternalCalendars: vi.fn(async () => {}),
        ...config.storage,
    };

    const notifier: SyncRunNotifier = {
        setStep: (step) => harness.steps.push(step),
        logInfo: (message, extra) => harness.infos.push({ message, extra }),
        logWarning: (message, error) => harness.warnings.push({ message, error }),
        logWarningExtra: (message) => harness.warnings.push({ message }),
        sanitizeLogMessage: (message) => message,
        logSyncError: vi.fn(async () => '/tmp/sync-error.log'),
        logMergeSummary: vi.fn(),
        onDiagnostic: (event) => { harness.diagnostics.push(event.event); harness.diagnosticEvents.push(event); },
    };

    const hooks: SyncRunPlatformHooks = {
        setupCycle: vi.fn(async () => ({
            kind: 'ready' as const,
            backend: config.backend ?? 'cloud',
            cloudProvider: 'selfhosted' as const,
            io,
            fastSyncScope: config.fastSyncScope ?? null,
            locationScope: config.locationScope ?? null,
        })),
        requestFollowUp: vi.fn(),
        requestFollowUpAfter: vi.fn(),
        formatErrorMessage: (error, backend) => `[${backend}] ${error instanceof Error ? error.message : String(error)}`,
        finalizeErrorStatus: vi.fn(async () => {}),
        finalizeSuccess: vi.fn(async () => {}),
        ...config.hooks,
    };

    const policy: SyncRunPolicy = {
        preSyncAttachmentsBeforeFastCheck: false,
        enableReadCheckSkip: false,
        postMergeAttachmentErrorPolicy: 'warn',
        attachmentPhasesEnabled: true,
        ...config.policy,
    };

    const run = (options: {
        manual?: boolean;
        activationProbe?: boolean;
        fileSyncLockBusyRetryAttempt?: number;
        ignorePendingRemoteWriteBackoff?: boolean;
        runAttachmentCleanupNow?: boolean;
        acceptMissingAttachmentIds?: readonly string[];
    } = {}) => runSharedSyncCycle({
        options: {
            runAttachmentCleanupNow: options.runAttachmentCleanupNow,
            manual: config.manual ?? options.manual,
            activationProbe: config.activationProbe ?? options.activationProbe,
            acceptMissingAttachmentIds: options.acceptMissingAttachmentIds,
            fileSyncLockBusyRetryAttempt: options.fileSyncLockBusyRetryAttempt,
            ignorePendingRemoteWriteBackoff: config.ignorePendingRemoteWriteBackoff
                ?? options.ignorePendingRemoteWriteBackoff,
        },
        storage,
        notifier,
        store,
        hooks,
        policy,
        now: () => NOW,
        attachmentCleanupIntervalMs: config.attachmentCleanupIntervalMs,
        performSyncCycle: config.performSyncCycle,
    });

    return { harness, io, store, storage, notifier, hooks, policy, run };
};

describe('runSharedSyncCycle', () => {


    beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-07-15T00:00:00.000Z') }); });
    afterEach(() => { vi.useRealTimers(); });

    describe('persisted-vs-in-memory reconcile short-circuit (#766)', () => {
        it('uses the persisted side without merging when change fingerprints match', async () => {


            const inMemory = createData([createTask('t-1', 'Zebra title')]);
            const persisted = createData([createTask('t-1', 'Apple title')]);
            let capturedLocal: AppData | null = null;
            const { run } = createHarness({
                local: inMemory,
                storage: { readPersistedLocal: vi.fn(async () => cloneAppData(persisted)) },
                performSyncCycle: async (io) => {
                    capturedLocal = await io.readLocal();
                    return performSyncCycle(io);
                },
            });

            const result = await run();

            expect(result.success).toBe(true);
            expect(capturedLocal!.tasks.map((task) => task.title)).toEqual(['Apple title']);
        });

        it('still merges when the change fingerprints differ', async () => {


            const inMemory = createData([
                createTask('t-1', 'Shared task'),
                createTask('t-extra', 'Only in memory'),
            ]);
            const persisted = createData([createTask('t-1', 'Shared task')]);
            let capturedLocal: AppData | null = null;
            const { run } = createHarness({
                local: inMemory,
                storage: { readPersistedLocal: vi.fn(async () => cloneAppData(persisted)) },
                performSyncCycle: async (io) => {
                    capturedLocal = await io.readLocal();
                    return performSyncCycle(io);
                },
            });

            const result = await run();

            expect(result.success).toBe(true);
            expect(capturedLocal!.tasks.map((task) => task.id).sort()).toEqual(['t-1', 't-extra']);
        });
    });

    it('repairs an aligned file remote recovered from a fallback candidate', async () => {
        const aligned = createData();
        const { io, run } = createHarness({
            local: aligned,
            remote: aligned,
            backend: 'file',
            io: { requiresRemoteRepair: () => true },
        });

        const result = await run();

        expect(result.success).toBe(true);
        expect(io.writeRemote).toHaveBeenCalledTimes(1);
    });

    it('rewrites a repaired legacy attachment remote once before treating it as unchanged', async () => {
        const legacyUri = 'https://example.test/issue/1';
        const legacyRemote = createData([{
            ...createTask('legacy-task', 'Legacy task'),
            attachments: legacyUri,
        } as unknown as Task]);
        const parsedLocal = parseSyncDocument(legacyRemote, 'local');
        if (!parsedLocal.ok) throw new Error('Expected the legacy fixture to parse');
        const local = parsedLocal.data;
        const fence = createFenceLease();
        const { harness, io, run } = createHarness({
            local,
            remote: legacyRemote,
            fastSyncScope: null,
            policy: { enableReadCheckSkip: true },
            io: { acquireRemoteMutationFence: vi.fn(async () => fence) },
        });

        const first = await run();

        expect(first.success).toBe(true);
        expect(first.skipped).toBeUndefined();
        expect(io.writeRemote).toHaveBeenCalledTimes(1);
        expect(harness.remote?.tasks[0].attachments).toEqual(local.tasks[0].attachments);
        expect(io.acquireRemoteMutationFence).toHaveBeenCalledTimes(1);
        expect(fence.assertHeld).toHaveBeenCalled();
        expect(fence.release).toHaveBeenCalledTimes(1);

        const second = await run();

        expect(second).toMatchObject({ success: true, skipped: 'unchanged' });
        expect(io.writeRemote).toHaveBeenCalledTimes(1);
    });

    it('returns success without any IO when setup reports the backend disabled', async () => {
        const { harness, io, storage, run, hooks } = createHarness({
            hooks: { setupCycle: vi.fn(async () => ({ kind: 'disabled' as const })) },
        });

        const result = await run();

        expect(result).toEqual({ success: true, skipped: 'disabled' });
        expect(hooks.setupCycle).toHaveBeenCalledTimes(1);
        expect(io.readRemote).not.toHaveBeenCalled();
        expect(storage.persistLocal).not.toHaveBeenCalled();
        expect(harness.callOrder).toEqual(['flush']);
    });

    it('opens archive retention only after a cycle has read the remote (R-2)', async () => {
        resetForTests();
        await createHarness({ hooks: { setupCycle: vi.fn(async () => ({ kind: 'disabled' as const })) } }).run();
        await createHarness({ io: { acquireRemoteMutationFence: vi.fn(async () => {
            throw new SyncRemoteMutationFenceBusyError(5_000);
        }) } }).run();
        await createHarness({ remote: createData(), activationProbe: true }).run();
        expect(isArchiveRetentionSyncCompleted()).toBe(false);

        const { run } = createHarness({ remote: createData([createTask('t-remote', 'Remote task')]), fastSyncScope: 'scope-1' });
        expect((await run()).skipped).toBeUndefined();
        expect(isArchiveRetentionSyncCompleted()).toBe(true);
        resetForTests();
        expect(await run()).toMatchObject({ success: true, skipped: 'unchanged' });
        expect(isArchiveRetentionSyncCompleted()).toBe(true);
        resetForTests();
    });

    it('merges local and remote data, persists both sides, and finalizes success', async () => {
        const local = createData([createTask('t-local', 'Local task')]);
        const remote = createData([createTask('t-remote', 'Remote task')]);
        const { harness, io, hooks, run } = createHarness({ local, remote, fastSyncScope: 'scope-1' });

        const result = await run();

        expect(result.success).toBe(true);
        expect(result.stats).toBeDefined();
        expect(result.skipped).toBeUndefined();
        const persistedIds = harness.persisted.tasks.map((task) => task.id).sort();
        expect(persistedIds).toEqual(['t-local', 't-remote']);
        const remoteIds = harness.remote?.tasks.map((task) => task.id).sort();
        expect(remoteIds).toEqual(['t-local', 't-remote']);
        expect(io.writeRemote).toHaveBeenCalledTimes(1);
        expect(hooks.finalizeSuccess).toHaveBeenCalledTimes(1);
        expect(hooks.finalizeSuccess).toHaveBeenCalledWith(
            expect.objectContaining({ tasks: expect.any(Array) }),
            expect.objectContaining({ status: 'success', wroteLocal: true }),
        );

        expect(harness.persisted.settings.pendingRemoteWriteAt).toBeUndefined();
        expect(harness.persisted.settings.lastSyncStatus).toBe('success');

        expect(harness.fastStates.get('scope-1')?.remoteFingerprint).toContain('remote-fp-');
        expect(harness.steps).toEqual(expect.arrayContaining(['flush', 'fast-check', 'read-local', 'read-remote', 'merge', 'write-local', 'write-remote', 'refresh']));
        expect(harness.diagnostics).toEqual(expect.arrayContaining(['flush', 'merge-complete']));
    });

    it('does not finalize-upload stale local bytes when newer remote attachment content wins', async () => {
        const localTask = createTask('t-shared', 'Shared task');
        localTask.attachments = [{
            id: 'attachment-shared',
            kind: 'file',
            title: 'notes.txt',
            uri: '/local/notes.txt',
            cloudKey: 'attachments/notes.txt',
            fileHash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            contentRev: 1,
            contentMtimeMs: 1000,
            contentSize: 10,
            localStatus: 'available',
            createdAt: STAMP,
            updatedAt: STAMP,
        }];
        const remoteTask = cloneAppData(createData([localTask])).tasks[0]!;
        remoteTask.updatedAt = '2026-07-02T00:00:00.000Z';
        remoteTask.attachments![0] = {
            ...remoteTask.attachments![0]!,
            uri: '',
            fileHash: 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
            contentRev: 3,
            contentMtimeMs: undefined,
            contentSize: undefined,
            localStatus: 'missing',
            updatedAt: '2026-07-02T00:00:00.000Z',
        };
        const seenPhases: string[] = [];
        const syncAttachments = vi.fn(async (data: AppData, helpers: { phase?: string }) => {
            seenPhases.push(helpers.phase ?? 'unknown');
            if (helpers.phase !== 'prepare') return false;
            const next = cloneAppData(data);
            const attachment = next.tasks[0]?.attachments?.[0];
            if (attachment) {
                attachment.fileHash = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
                attachment.contentRev = 2;
                attachment.contentMtimeMs = 2000;
                attachment.contentSize = 20;
                attachment.pendingContentUpload = true;
            }
            return next;
        });
        const { harness, io, run } = createHarness({
            local: createData([localTask]),
            remote: createData([remoteTask]),
            io: { syncAttachments },
        });

        const result = await run();

        expect(result.success).toBe(true);
        expect(seenPhases).toEqual(['prepare', 'post-merge']);
        expect(io.writeRemote).toHaveBeenCalledTimes(1);
        expect(harness.remote?.tasks[0]?.attachments?.[0]).toMatchObject({
            cloudKey: 'attachments/notes.txt',
            fileHash: 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
            contentRev: 3,
        });
        expect(harness.remote?.tasks[0]?.attachments?.[0]?.pendingContentUpload).toBeUndefined();
    });

    it('blocks a CloudKit document write while an existing blob replacement is pending', async () => {
        const localTask = createTask('t-cloudkit-replacement', 'CloudKit replacement');
        localTask.attachments = [{
            id: 'attachment-cloudkit-replacement',
            kind: 'file',
            title: 'notes.txt',
            uri: '/local/notes.txt',
            cloudKey: 'cloudkit:notes',
            fileHash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
            contentRev: 2,
            contentMtimeMs: 2000,
            contentSize: 20,
            pendingContentUpload: true,
            localStatus: 'available',
            createdAt: STAMP,
            updatedAt: STAMP,
        }];
        const local = createData([localTask]);
        const { io, run } = createHarness({
            local,
            remote: toRemoteSyncDocument(cloneAppData(local)),
            backend: 'cloudkit',
            io: { syncAttachments: vi.fn(async () => false) },
        });

        const result = await run();

        expect(result).toMatchObject({
            success: false,
            error: expect.stringContaining('Attachment upload incomplete'),
        });
        expect(io.writeRemote).not.toHaveBeenCalled();
    });

    it('still permits CloudKit metadata for a local-only attachment with no cloud key', async () => {
        const localTask = createTask('t-cloudkit-local-only', 'CloudKit local only');
        localTask.attachments = [{
            id: 'attachment-cloudkit-local-only',
            kind: 'file',
            title: 'notes.txt',
            uri: '/local/notes.txt',
            localStatus: 'available',
            createdAt: STAMP,
            updatedAt: STAMP,
        }];
        const local = createData([localTask]);
        const { io, run } = createHarness({
            local,
            remote: cloneAppData(local),
            backend: 'cloudkit',
            io: { syncAttachments: vi.fn(async () => false) },
        });

        const result = await run();

        expect(result.success).toBe(true);
        expect(result.attachmentWriteDeferred).toBeFalsy();
        expect(io.writeRemote).toHaveBeenCalledTimes(1);
    });

    it('uploads a Board order that the CloudKit copy of the same revision lacks, then stops writing', async () => {
        const stamped = { ...createTask('t-board-up', 'Board up'), rev: 3, revBy: 'device-a' } as Task;
        const { harness, io, run } = createHarness({
            local: createData([{ ...stamped, boardOrder: 2048 }]),
            remote: createData([stamped]),
            backend: 'cloudkit',
        });

        expect((await run()).success).toBe(true);
        expect(io.writeRemote).toHaveBeenCalledTimes(1);
        expect(harness.remote?.tasks[0]?.boardOrder).toBe(2048);
        expect(harness.persisted.tasks[0]?.boardOrder).toBe(2048);

        expect((await run()).success).toBe(true);
        expect(io.writeRemote).toHaveBeenCalledTimes(1);
    });

    describe('iCloud after the local database was moved or replaced', () => {
        const READS_ALL_LINE = 'Sync reads all iCloud records; this device holds fewer or older rows than after its last sync';
        const stamped = (id: string, rev: number, fields: Partial<Task> = {}): Task => ({
            ...createTask(id, `${id} at revision ${rev}`), rev, revBy: 'device-a', updatedAt: `2026-07-0${rev}T00:00:00.000Z`, ...fields,
        });
        const openICloud = (tasks: Task[], config: HarnessConfig = {}) => {
            const cloud = { size: null as string | null, position: null as string | null, serial: 0, fullReads: 0, checks: 0 };
            let pending: string | null = null;
            const commit = async () => {
                cloud.position = pending;
            };
            const bundle: ReturnType<typeof createHarness> = createHarness({
                local: createData(tasks),
                backend: 'cloudkit',
                ...config,
                io: {
                    readRemoteFingerprint: undefined,
                    readRemote: vi.fn(async () => {
                        pending = String(cloud.serial);
                        if (cloud.position === pending) {
                            cloud.checks += 1;
                            return null;
                        }
                        cloud.fullReads += 1;
                        return bundle.harness.remote ? cloneAppData(bundle.harness.remote) : null;
                    }),
                    writeRemote: vi.fn(async (data: AppData) => {
                        const rows = new Map((bundle.harness.remote?.tasks ?? []).map((task) => [task.id, task]));
                        for (const task of data.tasks) rows.set(task.id, task);
                        bundle.harness.remote = cloneAppData({ ...data, tasks: [...rows.values()] });
                        cloud.serial += 1;
                        pending = String(cloud.serial);
                    }),
                },
                storage: {
                    cloudKitLibrarySize: {
                        load: async () => cloud.size,
                        save: async (size) => { cloud.size = size; },
                        forgetReadPosition: async () => { cloud.position = null; },
                    },
                    ...config.storage,
                },
                hooks: { finalizeSuccess: vi.fn(commit), onUnchangedSkip: vi.fn(commit) },
            });
            const replaceDatabase = (data: AppData) => {
                bundle.harness.persisted = cloneAppData(data);
                bundle.harness.inMemory = cloneAppData(data);
                bundle.harness.lastDataChangeAt += 1;
                bundle.harness.infos.length = 0;
                cloud.fullReads = 0;
                cloud.checks = 0;
            };
            const settle = async () => {
                await bundle.run();
                await bundle.run();
                await bundle.run();
                cloud.fullReads = 0;
                cloud.checks = 0;
            };
            const revisions = (data: AppData | null) => Object.fromEntries((data?.tasks ?? []).map((task) => [task.id, task.rev]));
            const logged = () => bundle.harness.infos.filter((info) => info.message === READS_ALL_LINE);
            return { ...bundle, cloud, replaceDatabase, settle, revisions, logged };
        };

        it.each([
            ['is empty', []],
            ['is empty and already holds one new task', [stamped('new', 1)]],
            ['is an older copy with as many tasks', [stamped('a', 2), stamped('b', 2)]],
            ['is an older copy plus one new task', [stamped('a', 2), stamped('b', 2), stamped('new', 1)]],
        ])('brings the iCloud tasks back when the database %s', async (_situation, tasks) => {
            const device = openICloud([stamped('a', 5), stamped('b', 6)]);
            await device.settle();
            device.replaceDatabase(createData(tasks));

            expect((await device.run()).success).toBe(true);

            const expected = { a: 5, b: 6, ...(tasks.some((task) => task.id === 'new') ? { new: 1 } : {}) };
            expect(device.revisions(device.harness.persisted)).toEqual(expected);
            expect(device.revisions(device.harness.remote)).toEqual(expected);
            expect(device.logged()).toEqual([
                { message: READS_ALL_LINE, extra: { releaseCheck: 'v1.4.1/cloudkit-smaller-library-reads-all', backend: 'cloudkit' } },
            ]);

            await device.settle();
            for (let sync = 0; sync < 3; sync += 1) expect((await device.run()).success).toBe(true);
            expect(device.cloud).toMatchObject({ fullReads: 0, checks: 3 });
        });

        it('never reads everything again for edits, new tasks and deletes on this device', async () => {
            const device = openICloud([stamped('a', 5), stamped('b', 6)]);
            await device.settle();
            const deletedAt = '2026-07-07T00:00:00.000Z';
            for (const tasks of [
                [stamped('a', 6), stamped('b', 6)],
                [stamped('a', 6), stamped('b', 6), stamped('c', 1)],
                [stamped('a', 6), stamped('b', 7, { deletedAt }), stamped('c', 1)],
                [stamped('a', 6), stamped('b', 8, { deletedAt, purgedAt: deletedAt }), stamped('c', 1)],
            ]) {
                device.replaceDatabase(createData(tasks));
                await device.run();
                expect(device.cloud.fullReads).toBe(0);
                expect(device.logged()).toEqual([]);
            }
        });

        it.each([false, true])('reads everything at most once after old deleted tasks were removed here (read check %s)', async (enableReadCheckSkip) => {
            const deletedAt = '2026-07-07T00:00:00.000Z';
            const device = openICloud([stamped('a', 5), stamped('b', 7, { deletedAt, purgedAt: deletedAt })], { policy: { enableReadCheckSkip } });
            await device.settle();
            device.replaceDatabase({ ...device.harness.persisted, tasks: device.harness.persisted.tasks.filter((task) => task.id === 'a') });
            device.harness.remote!.tasks = device.harness.remote!.tasks.filter((task) => task.id === 'a');

            for (let sync = 0; sync < 4; sync += 1) expect((await device.run()).success).toBe(true);

            expect(device.harness.infos.some((info) => info.message === 'Sync read check found no changes')).toBe(enableReadCheckSkip);
            expect(device.cloud.fullReads).toBe(1);
            expect(JSON.parse(device.cloud.size!)).toMatchObject({ sizes: [[1, 5], [0, 0], [0, 0], [0, 0], [0, 0]], stillSmallerAfterFullRead: false });
        });

        it('brings the iCloud tasks back again when the database is replaced a second time before the next sync', async () => {
            const device = openICloud([stamped('a', 5), stamped('b', 6)]);
            await device.settle();
            for (const rev of [3, 2]) {
                device.replaceDatabase(createData([stamped('a', rev), stamped('b', rev)]));

                expect((await device.run()).success).toBe(true);

                expect(device.cloud.fullReads).toBe(1);
                expect(device.revisions(device.harness.remote)).toEqual({ a: 5, b: 6 });
                expect(device.revisions(device.harness.persisted)).toEqual({ a: 5, b: 6 });
            }
        });

        it.each([
            ['no numbers', null],
            ['numbers without the newest change time', JSON.stringify({ sizes: [[9, 99], [0, 0], [0, 0], [0, 0], [0, 0]], stillSmallerAfterFullRead: false })],
        ])('reads nothing twice after an update that left a read position with %s, and saves them after that sync', async (_situation, size) => {
            const device = openICloud([stamped('a', 5), stamped('b', 6)]);
            await device.settle();
            expect(device.cloud.position).not.toBeNull();
            device.cloud.size = size;
            device.cloud.fullReads = 0;

            expect((await device.run()).success).toBe(true);

            expect(device.cloud.fullReads).toBe(0);
            expect(JSON.parse(device.cloud.size!)).toMatchObject({ sizes: [[2, 11], [0, 0], [0, 0], [0, 0], [0, 0]], newestUpdate: expect.any(Number) });
        });

        it('saves the library size of the same moment when the read check finds both sides equal', async () => {
            const device = openICloud([stamped('a', 5)], { policy: { enableReadCheckSkip: true } });
            await device.settle();
            const newer = { ...device.harness.persisted, tasks: [stamped('a', 6), stamped('b', 6)] };
            device.replaceDatabase(newer);
            device.harness.remote = { ...device.harness.remote!, tasks: cloneAppData(newer).tasks };
            device.cloud.serial += 1;

            expect(await device.run()).toMatchObject({ skipped: 'unchanged' });

            expect(device.cloud.position).toBe(String(device.cloud.serial));
            expect(JSON.parse(device.cloud.size!).sizes[0]).toEqual([2, 12]);
        });

        const OLD_DELETE = '2026-06-20T00:00:00.000Z';
        const oldDeleted = (id: string) => stamped(id, 9, { updatedAt: OLD_DELETE, deletedAt: OLD_DELETE, purgedAt: OLD_DELETE });

        it('brings newer iCloud rows back when the older copy still holds deleted rows that have since been removed', async () => {
            const device = openICloud([stamped('a', 5), stamped('b', 6)]);
            await device.settle();
            device.replaceDatabase(createData([stamped('a', 2), stamped('b', 2), oldDeleted('x'), oldDeleted('y')]));

            await device.run();

            expect(device.cloud.fullReads).toBe(1);
            expect(device.revisions(device.harness.remote)).toMatchObject({ a: 5, b: 6 });
            expect(device.revisions(device.harness.persisted)).toMatchObject({ a: 5, b: 6 });
        });

        it.each([
            ['a row dated in the future gets a normal date', [stamped('a', 5), stamped('b', 6, { updatedAt: '2027-01-01T00:00:00.000Z' })], [stamped('a', 5), stamped('b', 7)]],
            ['the newest row was a deleted one and is removed here', [stamped('a', 5), stamped('b', 8, { deletedAt: OLD_DELETE, purgedAt: OLD_DELETE })], [stamped('a', 5)]],
        ])('reads everything at most once when %s', async (_situation, before, after) => {
            const device = openICloud(before);
            await device.settle();
            device.replaceDatabase(createData(after));
            if (after.length < before.length) device.harness.remote!.tasks = device.harness.remote!.tasks.filter((task) => task.id === 'a');

            for (let sync = 0; sync < 4; sync += 1) expect((await device.run()).success).toBe(true);

            expect(device.cloud.fullReads).toBe(1);
        });

        it('does not repeat the full read when the device cannot keep a row that iCloud has', async () => {
            const persistLocal = vi.fn(async (data: AppData): Promise<void> => {
                const kept = { ...data, tasks: data.tasks.filter((task) => task.id !== 'rejected') };
                device.harness.persisted = cloneAppData(kept);
                device.harness.inMemory = cloneAppData(kept);
            });
            const device = openICloud([stamped('a', 5)], { storage: { persistLocal } });
            await device.settle();
            device.harness.remote!.tasks.push(stamped('rejected', 9));
            device.cloud.serial += 1;
            for (let sync = 0; sync < 3; sync += 1) await device.run();
            const fullReads = device.cloud.fullReads;
            expect(fullReads).toBeLessThanOrEqual(2);

            for (let rev = 6; rev < 9; rev += 1) {
                device.harness.persisted.tasks[0].rev = rev;
                device.harness.inMemory = cloneAppData(device.harness.persisted);
                device.harness.lastDataChangeAt += 1;
                expect((await device.run()).success).toBe(true);
            }

            expect(device.cloud.fullReads).toBe(fullReads);
        });

        it('keeps the read position and the remembered size during an activation check', async () => {
            const device = openICloud([stamped('a', 5), stamped('b', 6)]);
            await device.settle();
            const { position, size } = device.cloud;
            device.replaceDatabase(createData());

            await device.run({ activationProbe: true, manual: true });

            expect(device.cloud).toMatchObject({ position, size });
            expect(device.logged()).toEqual([]);
        });
    });

    it('keeps a Board order read from CloudKit on a device whose copy of the same revision lacks it', async () => {
        const stamped = { ...createTask('t-board-down', 'Board down'), rev: 3, revBy: 'device-a' } as Task;
        const { harness, run } = createHarness({
            local: createData([stamped]),
            remote: createData([{ ...stamped, boardOrder: 2048 }]),
            backend: 'cloudkit',
        });

        expect((await run()).success).toBe(true);
        expect(harness.persisted.tasks[0]?.boardOrder).toBe(2048);
        expect(harness.remote?.tasks[0]?.boardOrder).toBe(2048);
    });

    it('logs how many CloudKit tasks carry a Board order when that count changes', async () => {
        const ordered = [
            { ...createTask('t-board-1', 'Board one'), boardOrder: 1024 },
            { ...createTask('t-board-2', 'Board two'), boardOrder: 2048 },
            { ...createTask('t-board-3', 'Board three'), boardOrder: 3072 },
        ];
        const boardLines = (infos: { message: string; extra?: Record<string, string> }[]) => infos
            .filter((entry) => entry.extra?.releaseCheck === 'v1.4.0/cloudkit-board-order');

        const first = createHarness({ local: createData(ordered), remote: createData(ordered), backend: 'cloudkit' });
        expect((await first.run()).success).toBe(true);
        expect(boardLines(first.harness.infos)).toEqual([{
            message: 'CloudKit read tasks with a Board order',
            extra: expect.objectContaining({ backend: 'cloudkit', tasksWithBoardOrder: '3' }),
        }]);

        const repeat = createHarness({ local: createData(ordered), remote: createData(ordered), backend: 'cloudkit' });
        expect((await repeat.run()).success).toBe(true);
        expect(boardLines(repeat.harness.infos)).toEqual([]);

        const webdav = createHarness({ local: createData(ordered.slice(1)), remote: createData(ordered.slice(1)), backend: 'webdav' });
        expect((await webdav.run()).success).toBe(true);
        expect(boardLines(webdav.harness.infos)).toEqual([]);
    });

    it('keeps a project repeat that a restarted 1.3.x app dropped at the same revision, with no upload', async () => {
        const repeating = {
            id: 'p-repeat', title: 'Quarterly review', status: 'active', color: '#6B7280', order: 0, tagIds: [],
            createdAt: STAMP, updatedAt: STAMP, rev: 3, revBy: 'device-a', repeatAfterCount: 2, repeatAfterUnit: 'week',
        } as Project;
        const local = { ...createData(), projects: [repeating] };
        const { harness, io, run } = createHarness({ local, remote: createData(), backend: 'webdav' });
        expect((await run()).success).toBe(true);
        expect(io.writeRemote).toHaveBeenCalledTimes(1);

        const remote = harness.remote as AppData;
        harness.remote = {
            ...remote,
            projects: remote.projects.map(({ repeatAfterCount: _count, repeatAfterUnit: _unit, ...project }) => project as Project),
        };
        for (let round = 0; round < 2; round += 1) {
            expect((await run()).success).toBe(true);
            expect(io.writeRemote).toHaveBeenCalledTimes(1);
            expect(harness.persisted.projects[0]).toMatchObject({ repeatAfterCount: 2, repeatAfterUnit: 'week' });
            expect(harness.persisted.settings.lastSyncStats?.projects.conflicts).toBe(0);
        }
        expect(harness.infos).toContainEqual({
            message: 'Sync upload skipped: the remote copy lacks only fields an older app version drops',
            extra: expect.objectContaining({ releaseCheck: 'v1.4.1/older-peer-fields', taskFields: '0', projectFields: '1', settingsFields: '0' }),
        });
    });

    it('spreads a date and a Focus sort that a 1.4.0 app stripped once a newer device uploads an unrelated change', async () => {
        const gtdStamp = '2026-12-18T10:00:00.000Z';
        const waiting = {
            ...createTask('t-waiting', 'Contract from Ana'), status: 'waiting', rev: 3, revBy: 'device-a', waitingSince: '2026-12-01T09:00:00.000Z',
        } as Task;
        const other = { ...createTask('t-other', 'Call the bank'), status: 'next', rev: 1, revBy: 'device-a' } as Task;
        const deviceA = createHarness({
            local: createData([waiting, other], { gtd: { focusSortBy: 'due' }, syncPreferencesUpdatedAt: { gtd: gtdStamp } }),
            remote: createData([]),
            backend: 'webdav',
        });
        expect((await deviceA.run()).success).toBe(true);

        const stripped = deviceA.harness.remote as AppData;
        const strippedGtd = { ...stripped.settings.gtd };
        delete strippedGtd.focusSortBy;
        deviceA.harness.remote = {
            ...stripped,
            tasks: stripped.tasks.map((copy) => ({ ...copy, waitingSince: undefined })),
            settings: { ...stripped.settings, gtd: strippedGtd },
        };

        const deviceB = createHarness({ local: createData([]), remote: cloneAppData(deviceA.harness.remote), backend: 'webdav' });
        expect((await deviceB.run()).success).toBe(true);
        expect(deviceB.harness.persisted.tasks.find((copy) => copy.id === 't-waiting')?.waitingSince).toBeUndefined();
        expect(deviceB.harness.persisted.settings.gtd?.focusSortBy).toBeUndefined();
        deviceA.harness.remote = cloneAppData(deviceB.harness.remote as AppData);

        expect((await deviceA.run()).success).toBe(true);
        expect(deviceA.io.writeRemote).toHaveBeenCalledTimes(1);
        const edited = { ...deviceA.harness.persisted.tasks.find((copy) => copy.id === 't-other') as Task, title: 'Call the bank today', rev: 2, updatedAt: '2026-12-02T09:00:00.000Z' };
        deviceA.harness.persisted = { ...deviceA.harness.persisted, tasks: deviceA.harness.persisted.tasks.map((copy) => (copy.id === edited.id ? edited : copy)) };
        deviceA.harness.inMemory = cloneAppData(deviceA.harness.persisted);
        deviceA.harness.lastDataChangeAt += 1;
        expect((await deviceA.run()).success).toBe(true);
        expect(deviceA.io.writeRemote).toHaveBeenCalledTimes(2);
        expect(deviceA.harness.remote?.tasks.find((copy) => copy.id === 't-waiting')?.waitingSince).toBe('2026-12-01T09:00:00.000Z');
        expect(deviceA.harness.remote?.settings.gtd?.focusSortBy).toBe('due');

        deviceB.harness.remote = cloneAppData(deviceA.harness.remote as AppData);
        expect((await deviceB.run()).success).toBe(true);
        expect(deviceB.harness.persisted.tasks.find((copy) => copy.id === 't-waiting')?.waitingSince).toBe('2026-12-01T09:00:00.000Z');
        expect(deviceB.harness.persisted.tasks.find((copy) => copy.id === 't-other')?.title).toBe('Call the bank today');
        expect(deviceB.harness.persisted.settings.gtd?.focusSortBy).toBe('due');
    });

    it.each(['due', 'start'] as const)('keeps a Focus sort from a newer app exactly as synced against a local %s sort, and both devices settle within 2 rounds (#1702)', async (ownSort) => {
        const futureSort = 'byMoonPhase' as SortField;
        const asNewerApp = async <T>(work: () => Promise<T>): Promise<T> => {
            (FOCUS_SORT_OPTIONS as SortField[]).push(futureSort);
            try { return await work(); } finally { (FOCUS_SORT_OPTIONS as SortField[]).pop(); }
        };
        const newer = createHarness({
            local: createData([], { gtd: { focusSortBy: futureSort }, syncPreferencesUpdatedAt: { gtd: '2026-12-20T10:00:00.000Z' } }),
            remote: createData([]),
            backend: 'webdav',
        });
        const current = createHarness({
            local: createData([], { gtd: { focusSortBy: ownSort }, syncPreferencesUpdatedAt: { gtd: '2026-12-19T10:00:00.000Z' } }),
            remote: createData([]),
            backend: 'webdav',
        });
        expect((await current.run()).success).toBe(true);
        newer.harness.remote = cloneAppData(current.harness.remote as AppData);
        expect((await asNewerApp(newer.run)).success).toBe(true);
        const uploads = () => [newer.io.writeRemote.mock.calls.length, current.io.writeRemote.mock.calls.length];
        const settled: number[][] = [];
        for (let round = 0; round < 4; round += 1) {
            current.harness.remote = cloneAppData(newer.harness.remote as AppData);
            expect((await current.run()).success).toBe(true);
            newer.harness.remote = cloneAppData(current.harness.remote as AppData);
            expect((await asNewerApp(newer.run)).success).toBe(true);
            settled.push(uploads());
        }
        expect(settled[1]).toEqual(settled[3]);
        expect(newer.harness.remote?.settings.gtd?.focusSortBy).toBe(futureSort);
        expect(current.harness.persisted.settings.gtd?.focusSortBy).toBe(futureSort);
        expect(newer.harness.persisted.settings.gtd?.focusSortBy).toBe(futureSort);
        expect(normalizeFocusSortBy(current.harness.persisted.settings.gtd?.focusSortBy)).toBe('default');
    });

    describe('settles against a 1.4.0 app that does not know a newer GTD setting', () => {
        const gtdStamp = '2026-12-18T10:00:00.000Z';
        const asVersion140Peer = (document: AppData, ownFocusGroupBy: 'context'): AppData => {
            const gtd = { ...document.settings.gtd };
            delete gtd.focusSortBy;
            if (gtd.focusGroupBy === 'matrix') gtd.focusGroupBy = ownFocusGroupBy;
            const features = { ...document.settings.features };
            delete features.matrix;
            return { ...document, settings: { ...document.settings, gtd, features } };
        };
        const cases: { name: string; settings: AppData['settings']; changed: AppData['settings']; settingsFields: string }[] = [
            {
                name: 'Focus sort',
                settings: { gtd: { focusGroupBy: 'context', focusSortBy: 'due' }, features: { priorities: true } },
                changed: { gtd: { focusGroupBy: 'context', focusSortBy: 'priority' }, features: { priorities: true } },
                settingsFields: '1',
            },
            {
                name: 'the Eisenhower matrix switch',
                settings: { gtd: { focusGroupBy: 'context' }, features: { priorities: true, matrix: true } },
                changed: { gtd: { focusGroupBy: 'context' }, features: { priorities: true, matrix: false } },
                settingsFields: '1',
            },
            {
                name: 'Focus grouped by the matrix',
                settings: { gtd: { focusGroupBy: 'matrix' }, features: { priorities: true, matrix: true } },
                changed: { gtd: { focusGroupBy: 'project' }, features: { priorities: true, matrix: true } },
                settingsFields: '2',
            },
        ];
        for (const { name, settings, changed, settingsFields } of cases) {
            it(`keeps ${name} with no upload on the next sync, and still uploads a real change`, async () => {
                const local = createData([], { ...settings, syncPreferencesUpdatedAt: { gtd: gtdStamp } });
                const { harness, io, run } = createHarness({ local, remote: createData([]), backend: 'webdav' });

                expect((await run()).success).toBe(true);
                expect(io.writeRemote).toHaveBeenCalledTimes(1);
                harness.remote = asVersion140Peer(harness.remote as AppData, 'context');

                for (let round = 0; round < 3; round += 1) {
                    expect((await run()).success).toBe(true);
                    expect(io.writeRemote).toHaveBeenCalledTimes(1);
                }
                expect(harness.persisted.settings.gtd).toEqual(expect.objectContaining(settings.gtd));
                expect(harness.persisted.settings.features).toEqual(expect.objectContaining(settings.features));
                expect(harness.infos).toContainEqual({
                    message: 'Sync upload skipped: the remote copy lacks only fields an older app version drops',
                    extra: expect.objectContaining({ releaseCheck: 'v1.4.1/older-peer-fields', taskFields: '0', settingsFields }),
                });

                harness.persisted = {
                    ...harness.persisted,
                    settings: {
                        ...harness.persisted.settings,
                        ...changed,
                        syncPreferencesUpdatedAt: { ...harness.persisted.settings.syncPreferencesUpdatedAt, gtd: '2026-12-18T11:00:00.000Z' },
                    },
                };
                harness.inMemory = cloneAppData(harness.persisted);
                harness.lastDataChangeAt += 1;
                expect((await run()).success).toBe(true);
                expect(io.writeRemote).toHaveBeenCalledTimes(2);
                expect(harness.remote?.settings.gtd).toEqual(expect.objectContaining(changed.gtd));
                expect(harness.remote?.settings.features).toEqual(expect.objectContaining(changed.features));
            });
        }
    });

    it.each(['file', 'webdav'] as const)('keeps My order of a saved filter against a 1.3.2 app that watches the same %s location, and both go quiet (#1590)', async (backend) => {
        const filter: SavedFilter = { id: 'f1', name: 'Groceries', view: 'focus', criteria: { contexts: ['@groceries'] }, createdAt: STAMP, updatedAt: STAMP };
        const order = {
            id: 'task-order:f1', name: 'Groceries (order)', view: 'taskOrder', criteria: {}, active: true, taskKeys: ['b', 'a'], createdAt: STAMP, updatedAt: STAMP,
        } as unknown as SavedFilter;
        const { harness, io, run } = createHarness({
            local: createData([createTask('a', 'Milk')], {
                savedFilters: [filter, order], syncPreferences: { savedFilters: true }, syncPreferencesUpdatedAt: { savedFilters: STAMP },
            }),
            remote: createData(),
            backend,
        });
        const asVersion132Reads = (document: AppData): AppData => ({
            ...document,
            settings: { ...document.settings, savedFilters: document.settings.savedFilters?.map((copy) => normalizeSavedFilter({ ...copy, view: 'focus' })!) },
        });
        const orderOf = (data: AppData | null) => getActiveSavedFilterTaskOrder(data?.settings.savedFilters, 'f1');
        let olderAppWrites = 0;
        const olderAppSyncs = (editedTitle?: string) => {
            const read = asVersion132Reads(harness.remote as AppData);
            const merged = editedTitle
                ? { ...read, tasks: read.tasks.map((task) => ({ ...task, title: editedTitle, updatedAt: '2026-07-02T00:00:00.000Z', rev: 2, revBy: 'older' })) }
                : read;
            if (areSyncPayloadsEqual(read, merged)) return;
            harness.remote = merged;
            olderAppWrites += 1;
        };

        olderAppSyncs();
        for (let round = 0; round < 6; round += 1) {
            expect((await run()).success).toBe(true);
            olderAppSyncs();
        }
        expect([io.writeRemote.mock.calls.length, olderAppWrites]).toEqual([1, 0]);

        olderAppSyncs('Oat milk');
        expect(orderOf(harness.remote)).toBeNull();
        for (let round = 0; round < 6; round += 1) {
            expect((await run()).success).toBe(true);
            olderAppSyncs();
        }
        expect([io.writeRemote.mock.calls.length, olderAppWrites]).toEqual([2, 1]);
        expect(harness.persisted.tasks[0]?.title).toBe('Oat milk');
        expect(orderOf(harness.persisted)).toEqual(['b', 'a']);
        expect(orderOf(harness.remote)).toEqual(['b', 'a']);
    });

    it('gives a newer device the waiting-since date a newer peer uploaded, and then settles', async () => {
        const withDate = {
            ...createTask('t-waiting', 'Contract from Ana'), status: 'waiting', rev: 3, revBy: 'device-a', waitingSince: '2026-12-01T09:00:00.000Z',
        } as Task;
        const { harness, io, run } = createHarness({ local: createData([withDate]), remote: createData([]), backend: 'webdav' });
        expect((await run()).success).toBe(true);
        expect(io.writeRemote).toHaveBeenCalledTimes(1);
        expect(harness.remote?.tasks[0]?.waitingSince).toBe('2026-12-01T09:00:00.000Z');

        harness.persisted = { ...harness.persisted, tasks: harness.persisted.tasks.map((copy) => ({ ...copy, waitingSince: undefined })) };
        harness.inMemory = cloneAppData(harness.persisted);
        harness.lastDataChangeAt += 1;
        for (let round = 0; round < 2; round += 1) {
            expect((await run()).success).toBe(true);
            expect(io.writeRemote).toHaveBeenCalledTimes(1);
            expect(harness.persisted.tasks[0]?.waitingSince).toBe('2026-12-01T09:00:00.000Z');
            expect(harness.persisted.settings.lastSyncStats?.tasks.conflicts).toBe(0);
        }
    });

    it.each([
        { path: 'remote-write', enableReadCheckSkip: false },
        { path: 'read-check', enableReadCheckSkip: true },
    ])('settles against a 1.4.0 app that drops the waiting-since date: the next sync uploads nothing and counts no conflict ($path)', async ({ path, enableReadCheckSkip }) => {
        const version140Fields = new Set<string>(TASK_SYNC_FIELD_SCHEMA.filter((field) => field.sinceVersion <= 7).map((field) => field.name));
        const asVersion140Peer = (document: AppData): AppData => ({
            ...document,
            tasks: document.tasks.map((copy) => Object.fromEntries(
                Object.entries(copy).filter(([name]) => version140Fields.has(name)),
            ) as Task),
        });
        const waiting = {
            ...createTask('t-waiting', 'Contract from Ana'), status: 'waiting', rev: 3, revBy: 'device-a', waitingSince: '2026-12-01T09:00:00.000Z',
        } as Task;
        const done = {
            ...createTask('t-done', 'Invoice paid'), status: 'done', completedAt: STAMP, rev: 2, revBy: 'device-a', waitingSince: '2026-11-20T09:00:00.000Z',
        } as Task;
        const { harness, io, run } = createHarness({
            local: createData([waiting, done]), remote: createData([]), backend: 'webdav', policy: { enableReadCheckSkip },
        });

        expect((await run()).success).toBe(true);
        expect(io.writeRemote).toHaveBeenCalledTimes(1);
        harness.remote = asVersion140Peer(harness.remote as AppData);
        expect(harness.remote.tasks.every((copy) => copy.waitingSince === undefined)).toBe(true);

        const olderPeerLines = () => harness.infos.filter((entry) => entry.extra?.releaseCheck === 'v1.4.1/older-peer-fields');
        for (let round = 0; round < 3; round += 1) {
            expect((await run()).success).toBe(true);
            expect(io.writeRemote).toHaveBeenCalledTimes(1);
            expect(harness.persisted.settings.lastSyncStats?.tasks.conflicts).toBe(0);
        }
        expect(harness.persisted.tasks.find((copy) => copy.id === 't-waiting')?.waitingSince).toBe('2026-12-01T09:00:00.000Z');
        expect(harness.persisted.tasks.find((copy) => copy.id === 't-done')?.waitingSince).toBe('2026-11-20T09:00:00.000Z');
        expect(olderPeerLines()).toEqual([{
            message: 'Sync upload skipped: the remote copy lacks only fields an older app version drops',
            extra: expect.objectContaining({ backend: 'webdav', outcome: path, taskFields: '2', settingsFields: '0' }),
        }]);

        const edited = { ...harness.persisted.tasks.find((copy) => copy.id === 't-waiting') as Task, title: 'Contract from Ana, signed', rev: 4, updatedAt: '2026-12-02T09:00:00.000Z' };
        harness.persisted = { ...harness.persisted, tasks: harness.persisted.tasks.map((copy) => (copy.id === edited.id ? edited : copy)) };
        harness.inMemory = cloneAppData(harness.persisted);
        harness.lastDataChangeAt += 1;
        expect((await run()).success).toBe(true);
        expect(io.writeRemote).toHaveBeenCalledTimes(2);
        expect(harness.remote?.tasks.find((copy) => copy.id === 't-waiting')?.waitingSince).toBe('2026-12-01T09:00:00.000Z');

        const waitingLines = () => harness.infos.filter((entry) => entry.extra?.releaseCheck === 'v1.4.1/waiting-since');
        const linesBeforeRead = waitingLines().length;
        expect((await run()).success).toBe(true);
        expect(io.writeRemote).toHaveBeenCalledTimes(2);
        expect(waitingLines().at(-1)).toEqual({
            message: 'Sync read waiting tasks with a waiting-since date',
            extra: expect.objectContaining({ backend: 'webdav', waitingSinceCount: '1' }),
        });
        expect(waitingLines().length).toBeLessThanOrEqual(linesBeforeRead + 1);
    });

    it('holds a CloudKit file attachment out of the published records until its asset has uploaded', async () => {
        const localTask = createTask('t-cloudkit-held', 'CloudKit held');
        localTask.attachments = [{
            id: 'attachment-cloudkit-held',
            kind: 'file',
            title: 'photo.jpg',
            uri: '/local/photo.jpg',
            localStatus: 'available',
            createdAt: STAMP,
            updatedAt: STAMP,
        }];
        const local = createData([localTask]);
        const { harness, io, run } = createHarness({
            local,
            remote: createData([]),
            backend: 'cloudkit',
            io: { syncAttachments: vi.fn(async () => false) },
        });

        expect((await run()).success).toBe(true);

        expect(io.writeRemote).toHaveBeenCalledTimes(1);
        expect(harness.remote?.tasks.find((task) => task.id === 't-cloudkit-held')?.attachments ?? []).toEqual([]);
        expect(harness.persisted.tasks.find((task) => task.id === 't-cloudkit-held')?.attachments?.[0]).toMatchObject({
            uri: '/local/photo.jpg', localStatus: 'available',
        });
        expect(harness.infos).toContainEqual({
            message: 'CloudKit held file attachments until their upload finishes',
            extra: expect.objectContaining({ releaseCheck: 'v1.4.0/cloudkit-keyless-attachment-held', held: '1' }),
        });
    });

    describe('a file that is not uploaded yet', () => {
        const waitingTask = (extra: Partial<Attachment> = {}): Task => ({
            ...createTask('t-waiting', 'Waiting file'),
            attachments: [{
                id: 'attachment-waiting', kind: 'file', title: 'photo.jpg', uri: '/local/photo.jpg', localStatus: 'available',
                createdAt: STAMP, updatedAt: STAMP, ...extra,
            }],
        });
        const uploadFails = () => ({ syncAttachments: vi.fn(async () => false as const) });
        const waiting = waitingTask().attachments![0]!;
        beforeEach(clearAttachmentUploadGiveUps);
        afterEach(clearAttachmentUploadGiveUps);

        it('names the file and plans the next try before the app shows the finished sync, and forgets both once it uploads', async () => {
            const seenAtFinish: Array<[string | null, string | undefined]> = [];
            let uploads = false;
            const { run } = createHarness({
                local: createData([waitingTask()]),
                remote: createData([]),
                backend: 'webdav',
                io: { syncAttachments: vi.fn(async (data: AppData) => {
                    if (!uploads) return false;
                    const next = cloneAppData(data);
                    next.tasks[0]!.attachments![0]!.cloudKey = 'attachments/attachment-waiting.jpg';
                    return next;
                }) },
                hooks: { finalizeSuccess: vi.fn(async () => { seenAtFinish.push([getAttachmentUploadNoteKey(waiting), getHeldUploadRetryAt()]); }) },
            });

            await run();
            uploads = true;
            await run();

            expect(seenAtFinish).toEqual([
                ['attachments.notUploadedYet', new Date(NOW.getTime() + 60_000).toISOString()],
                [null, undefined],
            ]);
        });

        it('says nothing about the file after a failed sync or a check of a new location', async () => {
            const local = createData([waitingTask()]);
            const failing = createHarness({ local, remote: createData([]), backend: 'webdav', io: { ...uploadFails(), writeRemote: vi.fn(async () => { throw new Error('offline'); }) } });
            expect(await failing.run()).toMatchObject({ success: false });
            await createHarness({ local, remote: createData([]), backend: 'webdav', activationProbe: true, policy: { attachmentPhasesEnabled: false }, io: uploadFails() }).run();

            expect(getAttachmentUploadNoteKey(waiting)).toBeNull();
            expect(getHeldUploadRetryAt()).toBeUndefined();
        });

        it.each((['webdav', 'cloud', 'file', 'cloudkit'] as const).flatMap((backend) => [
            [backend, 'a new file', {}] as const,
            [backend, 'a restored file', { pendingContentUpload: true, contentRev: 3, fileHash: 'ab'.repeat(32) }] as const,
        ]))('%s: %s stays on this device and every other change still syncs', async (backend, _case, extra) => {
            const { harness, io, run } = createHarness({
                local: createData([waitingTask(extra), createTask('t-local', 'Local edit')]),
                remote: createData([createTask('t-remote', 'Remote edit')]),
                backend,
                io: uploadFails(),
            });

            expect(await run()).toMatchObject({ success: true });

            expect(io.writeRemote).toHaveBeenCalledTimes(1);
            expect(harness.remote?.tasks.map((task) => task.id).sort()).toEqual(['t-local', 't-remote', 't-waiting']);
            expect(harness.remote?.tasks.find((task) => task.id === 't-waiting')?.attachments ?? []).toEqual([]);
            expect(harness.persisted.tasks.map((task) => task.id).sort()).toEqual(['t-local', 't-remote', 't-waiting']);
            const kept = harness.persisted.tasks.find((task) => task.id === 't-waiting')?.attachments?.[0];
            expect(kept).toMatchObject({ uri: '/local/photo.jpg', localStatus: 'available', ...extra });
            expect(kept?.deletedAt).toBeUndefined();
            expect(harness.persisted.settings.pendingRemoteWriteRetryAt).toBeUndefined();
            expect(harness.infos).toContainEqual({
                message: 'Sync held file attachments until their upload finishes',
                extra: { releaseCheck: 'v1.4.2/waiting-file-held', backend, held: '1' },
            });
        });

        it('leaves the server row of the file as it is and does not write again at the next sync', async () => {
            const onServer = waitingTask({ uri: '', localStatus: undefined, cloudKey: 'attachments/attachment-waiting.jpg', fileHash: 'cd'.repeat(32), contentRev: 1 });
            const { harness, io, run } = createHarness({
                local: createData([waitingTask({ pendingContentUpload: true, contentRev: 3, fileHash: 'ab'.repeat(32) }), createTask('t-local', 'Local edit')]),
                remote: createData([onServer]),
                backend: 'webdav',
                io: uploadFails(),
                performSyncCycle: async (cycle) => performSyncCycle({
                    ...cycle,
                    prepareRemoteWrite: async (data) => {
                        const next = cloneAppData(data);
                        const row = next.tasks.find((task) => task.id === 't-waiting')!.attachments![0]!;
                        delete row.cloudKey;
                        return next;
                    },
                }),
            });

            expect(await run()).toMatchObject({ success: true });
            expect(await run()).toMatchObject({ success: true });

            expect(io.writeRemote).toHaveBeenCalledTimes(1);
            expect(harness.remote?.tasks.find((task) => task.id === 't-waiting')?.attachments).toEqual([
                expect.objectContaining({ cloudKey: 'attachments/attachment-waiting.jpg', fileHash: 'cd'.repeat(32), contentRev: 1 }),
            ]);
        });

        const changedFile = { cloudKey: 'attachments/attachment-waiting.jpg', pendingContentUpload: true, contentRev: 3, fileHash: 'ab'.repeat(32) };
        const rowsOnServer: Array<[string, Partial<Attachment>]> = [
            ['the older version', { cloudKey: 'attachments/attachment-waiting.jpg', fileHash: 'cd'.repeat(32), contentRev: 1 }],
            ['a deletion', { cloudKey: 'attachments/attachment-waiting.jpg', deletedAt: '2026-06-01T00:00:00.000Z', updatedAt: '2026-06-01T00:00:00.000Z' }],
        ];
        const changedLibrary = () => createData([
            waitingTask({ ...changedFile, updatedAt: '2026-06-02T00:00:00.000Z' }), createTask('t-local', 'Local edit'),
        ]);

        it.each((['webdav', 'cloud', 'file'] as const).flatMap((backend) => rowsOnServer.map(([name, row]) => (
            [backend, name, row] as const
        ))))('%s: a changed file that cannot upload leaves %s on the server and every other change still syncs', async (backend, _name, row) => {
            const serverTask = waitingTask({ uri: '', localStatus: undefined, ...row });
            const { harness, io, run } = createHarness({
                local: changedLibrary(),
                remote: createData([serverTask, createTask('t-remote', 'Remote edit')]),
                backend,
                io: uploadFails(),
            });

            expect(await run()).toMatchObject({ success: true });
            expect(await run()).toMatchObject({ success: true });

            expect(io.writeRemote).toHaveBeenCalledTimes(1);
            expect(harness.remote?.tasks.map((task) => task.id).sort()).toEqual(['t-local', 't-remote', 't-waiting']);
            const sent = harness.remote?.tasks.find((task) => task.id === 't-waiting')?.attachments;
            expect(sent).toEqual([expect.objectContaining(row)]);
            expect(sent?.[0]?.pendingContentUpload).toBeUndefined();
            const kept = harness.persisted.tasks.find((task) => task.id === 't-waiting')!.attachments![0]!;
            expect(kept).toMatchObject({ ...changedFile, uri: '/local/photo.jpg', localStatus: 'available' });
            expect(kept.deletedAt).toBeUndefined();
            expect(getAttachmentUploadNoteKey(kept)).toBe('attachments.notUploadedYet');
            expect(getHeldUploadRetryAt()).toBe(new Date(NOW.getTime() + 60_000).toISOString());
        });

        it.each([
            ['is on this device', 'available', undefined],
            ['is missing here', 'missing', true],
        ] as const)('asks to restore or remove a waiting changed file only when it is not here: it %s', async (_name, localStatus, attachmentWriteDeferred) => {
            const { run } = createHarness({
                local: createData([waitingTask({ ...changedFile, localStatus })]),
                remote: createData([waitingTask({ uri: '', localStatus: undefined, ...rowsOnServer[0]![1] })]),
                backend: 'webdav',
                io: uploadFails(),
            });

            const result = await run();

            expect(result.success).toBe(true);
            expect(result.attachmentWriteDeferred).toBe(attachmentWriteDeferred);
        });

        it('a waiting file of a task in the trash also leaves the server row as it is', async () => {
            const inTrash = { deletedAt: '2026-06-03T00:00:00.000Z', updatedAt: '2026-06-03T00:00:00.000Z' };
            const row = rowsOnServer[0]![1];
            const { harness, run } = createHarness({
                local: createData([{ ...waitingTask(changedFile), ...inTrash }, createTask('t-local', 'Local edit')]),
                remote: createData([waitingTask({ uri: '', localStatus: undefined, ...row })]),
                backend: 'webdav',
                io: uploadFails(),
            });

            expect(await run()).toMatchObject({ success: true });

            expect(harness.remote?.tasks.find((task) => task.id === 't-waiting')?.attachments).toEqual([expect.objectContaining(row)]);
            expect(harness.persisted.tasks.find((task) => task.id === 't-waiting')?.attachments?.[0]).toMatchObject(changedFile);
        });

        const withoutTheRow: Array<[string, AppData | null]> = [
            ['has the task without the file', createData([createTask('t-waiting', 'Waiting file')])],
            ['has no task', createData([])],
            ['has no library', null],
        ];

        it.each((['webdav', 'cloud', 'file'] as const).flatMap((backend) => withoutTheRow.map(([name, remote]) => (
            [backend, name, remote] as const
        ))))('%s: a changed file stays out of the sent library when the server %s, and every other change still syncs', async (backend, _name, remote) => {
            const { harness, io, run } = createHarness({ local: changedLibrary(), remote: remote && cloneAppData(remote), backend, io: uploadFails() });

            expect(await run()).toMatchObject({ success: true });
            expect(await run()).toMatchObject({ success: true, stats: { tasks: { conflicts: 0 } } });

            expect(io.writeRemote).toHaveBeenCalledTimes(1);
            expect(harness.remote?.tasks.map((task) => task.id).sort()).toEqual(['t-local', 't-waiting']);
            expect(harness.remote?.tasks.find((task) => task.id === 't-waiting')?.attachments ?? []).toEqual([]);
            const kept = harness.persisted.tasks.find((task) => task.id === 't-waiting')!.attachments![0]!;
            expect(kept).toMatchObject({ ...changedFile, uri: '/local/photo.jpg', localStatus: 'available' });
            expect(kept.deletedAt).toBeUndefined();
            expect(getAttachmentUploadNoteKey(kept)).toBe('attachments.notUploadedYet');
        });

        it.each([
            ['has the older version', createData([waitingTask({ uri: '', localStatus: undefined, ...rowsOnServer[0]![1] })])] as const,
            ...withoutTheRow,
        ])('iCloud: a changed file still stops the sync when the server %s', async (_name, remote) => {
            const { io, run } = createHarness({ local: changedLibrary(), remote: remote && cloneAppData(remote), backend: 'cloudkit', io: uploadFails() });

            expect(await run()).toMatchObject({ success: false, error: expect.stringContaining('Attachment upload incomplete') });
            expect(io.writeRemote).not.toHaveBeenCalled();
        });

        it('iCloud: a changed file on a task in Trash is still sent when the server has no row of it', async () => {
            const { harness, run } = createHarness({
                local: createData([createTask('t-local', 'Local task'), { ...waitingTask(changedFile), deletedAt: new Date().toISOString() }]),
                remote: createData([]), backend: 'cloudkit', io: uploadFails(),
            });

            expect(await run()).toMatchObject({ success: true });
            expect(harness.remote?.tasks.find((task) => task.id === 't-waiting')?.attachments).toEqual([
                expect.objectContaining({ cloudKey: changedFile.cloudKey, fileHash: changedFile.fileHash }),
            ]);
        });

        it.each(['webdav', 'cloud', 'file'] as const)('%s: a move to this location still refuses to finish without the changed file', async (backend) => {
            const { io, run } = createHarness({
                local: changedLibrary(),
                remote: createData([waitingTask({ uri: '', localStatus: undefined, ...rowsOnServer[0]![1] })]),
                backend,
                activationProbe: true,
                policy: { attachmentPhasesEnabled: false },
                io: uploadFails(),
            });

            expect(await run()).toMatchObject({ success: false });
            expect(io.writeRemote).not.toHaveBeenCalled();
        });

        it.each(['webdav', 'cloud', 'file'] as const)('%s: a move to this location still refuses to finish without the file', async (backend) => {
            const { io, run } = createHarness({
                local: createData([waitingTask()]),
                remote: createData([]),
                backend,
                activationProbe: true,
                policy: { attachmentPhasesEnabled: false },
                io: uploadFails(),
            });

            expect(await run()).toMatchObject({ success: false });
            expect(io.writeRemote).not.toHaveBeenCalled();
        });
    });

    it('writes the document without a never-uploaded attachment the server refused three times and keeps it on this device', async () => {
        const localTask = createTask('t-refused', 'Refused upload');
        const refused: Attachment = {
            id: 'attachment-refused',
            kind: 'file',
            title: 'photo.jpg',
            uri: '/local/photo.jpg',
            localStatus: 'available',
            createdAt: STAMP,
            updatedAt: STAMP,
        };
        localTask.attachments = [refused];
        const local = createData([localTask]);

        try {
            for (let attempt = 0; attempt < 3; attempt += 1) recordNeverUploadedAttachmentRefusal(refused);
            const { harness, io, run } = createHarness({ local, remote: createData([]), backend: 'webdav', io: { syncAttachments: vi.fn(async () => false) } });

            expect((await run()).success).toBe(true);
            expect(io.writeRemote).toHaveBeenCalledTimes(1);
            expect(harness.remote?.tasks.find((task) => task.id === 't-refused')?.attachments ?? []).toEqual([]);
            expect(harness.persisted.tasks.find((task) => task.id === 't-refused')?.attachments?.[0]).toMatchObject({ uri: '/local/photo.jpg' });
            expect(harness.persisted.tasks.find((task) => task.id === 't-refused')?.attachments?.[0]?.deletedAt).toBeUndefined();
        } finally {
            clearAttachmentUploadGiveUps();
        }
    });

    it('skips the candidate attachment proof on a device without attachment storage (#1119)', async () => {
        const remoteTask = createTask('t-remote', 'Remote task');
        remoteTask.attachments = [{
            id: 'attachment-remote',
            kind: 'file',
            title: 'scan.pdf',
            uri: '',
            cloudKey: 'attachments/scan.pdf',
            fileHash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
            createdAt: remoteTask.createdAt,
            updatedAt: remoteTask.updatedAt,
        }];
        const syncAttachments = vi.fn(async () => false);
        const { io, run } = createHarness({
            local: createData([]),
            remote: createData([remoteTask]),
            activationProbe: true,
            policy: { attachmentPhasesEnabled: false },
            io: { syncAttachments },
        });

        const result = await run();

        expect(result.success).toBe(true);
        expect(io.writeRemote).toHaveBeenCalledTimes(1);
        expect(syncAttachments).not.toHaveBeenCalled();
    });

    it('keeps candidate remote data out of durable local storage when an activation probe fails', async () => {
        const local = createData([createTask('t-local', 'Local task')]);
        const remote = createData([createTask('t-remote', 'Remote task')]);
        const syncAttachments = vi.fn(async () => true);
        const injectExternalCalendars = vi.fn(async (data: AppData) => data);
        const persistExternalCalendars = vi.fn(async () => {});
        const writeFastSyncState = vi.fn(async () => {});
        const { harness, io, hooks, storage, run } = createHarness({
            local,
            remote,
            activationProbe: true,
            fastSyncScope: 'candidate-scope',
            io: {
                syncAttachments,
                writeRemote: vi.fn(async () => {
                    throw new Error('candidate write failed');
                }),
            },
            storage: {
                injectExternalCalendars,
                persistExternalCalendars,
                writeFastSyncState,
            },
        });

        const result = await run();

        expect(result).toMatchObject({ success: false, error: '[cloud] candidate write failed' });
        expect(io.writeRemote).toHaveBeenCalledWith(expect.objectContaining({
            tasks: expect.arrayContaining([
                expect.objectContaining({ id: 't-local' }),
                expect.objectContaining({ id: 't-remote' }),
            ]),
        }), expect.any(Function));
        expect(harness.persisted.tasks.map((task) => task.id)).toEqual(['t-local']);
        expect(storage.persistLocal).not.toHaveBeenCalled();
        expect(injectExternalCalendars).not.toHaveBeenCalled();
        expect(persistExternalCalendars).not.toHaveBeenCalled();
        expect(writeFastSyncState).not.toHaveBeenCalled();
        expect(syncAttachments).not.toHaveBeenCalled();
        expect(hooks.finalizeSuccess).not.toHaveBeenCalled();
        expect(hooks.finalizeErrorStatus).not.toHaveBeenCalled();
        expect(hooks.requestFollowUp).not.toHaveBeenCalled();
        expect(harness.statusUpdates).toEqual([]);
    });

    it.each([
        ['nothing', null, true],
        ['an empty document', createData(), true],
        ['only a deleted task', createData([{ ...createTask('t-gone', 'Gone'), deletedAt: '2026-07-04T00:00:00.000Z' }]), undefined],
    ])('tells the first save that the location held %s', async (_case, remote, remoteHadNoData) => {
        const { run } = createHarness({
            local: createData([createTask('t-local', 'Local task')]),
            activationProbe: true,
            io: { readRemote: vi.fn(async () => remote) },
        });
        const result = await run();
        expect(result.success).toBe(true);
        expect(result.remoteHadNoData).toBe(remoteHadNoData);
    });

    it('returns a side-effect-free requeue when an activation probe meets a remote write conflict', async () => {
        const { hooks, storage, run } = createHarness({
            activationProbe: true,
            io: {
                writeRemote: vi.fn(async () => {
                    throw new SyncRemoteWriteConflict();
                }),
            },
        });

        const result = await run();

        expect(result).toEqual({ success: true, skipped: 'requeued' });
        expect(storage.persistLocal).not.toHaveBeenCalled();
        expect(hooks.requestFollowUp).not.toHaveBeenCalled();
        expect(hooks.finalizeSuccess).not.toHaveBeenCalled();
        expect(hooks.finalizeErrorStatus).not.toHaveBeenCalled();
    });

    it('does not scan or delete File Sync generations after an activation CAS conflict', async () => {
        const initialRemote = createData([createTask('t-remote', 'Initial remote')]);
        const readRemote = vi.fn().mockResolvedValueOnce(cloneAppData(initialRemote));
        const { storage, run } = createHarness({
            activationProbe: true,
            backend: 'file',
            remote: initialRemote,
            io: {
                readRemote,
                writeRemote: vi.fn(async () => {
                    throw new SyncRemoteWriteConflict();
                }),
            },
        });

        const result = await run();

        expect(result).toEqual({ success: true, skipped: 'requeued' });
        expect(readRemote).toHaveBeenCalledTimes(1);
        expect(storage.persistLocal).not.toHaveBeenCalled();
    });

    it('does not persist candidate attachment metadata when an activation probe requeues', async () => {
        const localTask = createTask('t-attached-requeue', 'Attached task');
        localTask.attachments = [{
            id: 'attachment-requeue',
            kind: 'file',
            title: 'Notes',
            uri: '/local/notes.txt',
            cloudKey: 'cloudkit:old',
            localStatus: 'available',
            createdAt: STAMP,
            updatedAt: STAMP,
        }];
        const { harness, storage, run } = createHarness({
            local: createData([localTask]),
            activationProbe: true,
            io: {
                syncAttachments: vi.fn(async (data: AppData) => {
                    const attachment = data.tasks[0]?.attachments?.[0];
                    if (attachment) {
                        attachment.cloudKey = 'attachments/candidate.txt';
                        attachment.localStatus = 'available';
                    }
                    return data;
                }),
                writeRemote: vi.fn(async () => {
                    throw new SyncRemoteWriteConflict();
                }),
            },
        });

        const result = await run();

        expect(result).toEqual({ success: true, skipped: 'requeued' });
        expect(storage.persistLocal).not.toHaveBeenCalled();
        expect(harness.persisted.tasks[0]?.attachments?.[0]?.cloudKey).toBe('cloudkit:old');
    });

    it('forces a candidate remote write before an activation probe can succeed', async () => {
        const local = createData([createTask('t-shared', 'Shared task')]);
        const remote = cloneAppData(local);
        const { harness, io, hooks, storage, run } = createHarness({
            local,
            remote,
            activationProbe: true,
            fastSyncScope: 'candidate-scope',
        });

        const result = await run();

        expect(result.success).toBe(true);
        expect(io.writeRemote).toHaveBeenCalledTimes(1);
        expect(storage.persistLocal).not.toHaveBeenCalled();
        expect(hooks.finalizeSuccess).not.toHaveBeenCalled();
        expect(harness.fastStates.size).toBe(0);
    });

    it('proves local attachment bytes on the candidate before publishing their metadata', async () => {
        const localTask = createTask('t-attached', 'Attached task');
        localTask.attachments = [{
            id: 'attachment-1',
            kind: 'file',
            title: 'Notes',
            uri: '/local/notes.txt',


            cloudKey: 'cloudkit:a',
            localStatus: 'available',
            createdAt: STAMP,
            updatedAt: STAMP,
        }];
        const local = createData([localTask]);
        const syncAttachments = vi.fn(async (data: AppData, helpers: { activationProbe: boolean }) => {
            expect(helpers.activationProbe).toBe(true);
            const attachment = data.tasks[0]?.attachments?.[0];
            expect(attachment?.localStatus).toBe('missing');
            expect(attachment?.cloudKey).toBeUndefined();
            if (attachment) {
                attachment.cloudKey = 'attachments/a.txt';
                attachment.localStatus = 'available';
            }
            return data;
        });
        const { harness, io, storage, run } = createHarness({
            local,
            activationProbe: true,
            io: { syncAttachments },
            hooks: { shouldRunAttachmentPhase: vi.fn(async () => false) },
        });

        const result = await run();

        expect(result.success).toBe(true);
        expect(syncAttachments).toHaveBeenCalledTimes(1);
        expect(io.writeRemote).toHaveBeenCalledWith(expect.objectContaining({
            tasks: expect.arrayContaining([
                expect.objectContaining({
                    attachments: expect.arrayContaining([
                        expect.objectContaining({ cloudKey: 'attachments/a.txt' }),
                    ]),
                }),
            ]),
        }), expect.any(Function));
        expect(harness.persisted.tasks[0]?.attachments?.[0]?.cloudKey).toBe('cloudkit:a');
        expect(storage.persistLocal).not.toHaveBeenCalled();
    });

    it('continues a capped activation transfer until all 11 local attachments are proved (#1186)', async () => {
        const localTask = createTask('t-capped-activation', 'Capped activation');
        localTask.attachments = Array.from({ length: 11 }, (_, index) => ({
            id: `attachment-capped-${index}`,
            kind: 'file' as const,
            title: `Attachment ${index}`,
            uri: `/local/attachment-${index}.txt`,
            localStatus: 'available' as const,
            createdAt: STAMP,
            updatedAt: STAMP,
        }));
        const continuationFlags: Array<boolean | undefined> = [];
        const syncAttachments = vi.fn(async (data: AppData, helpers: SyncRunAttachmentHelpers) => {
            continuationFlags.push(helpers.activationContinuation);
            let transferred = 0;
            for (const attachment of data.tasks[0]?.attachments ?? []) {
                if (attachment.cloudKey) continue;
                if (transferred >= 10) {
                    helpers.onTransferBatchDeferred?.();
                    continue;
                }
                attachment.cloudKey = `attachments/${attachment.id}.txt`;
                attachment.localStatus = 'available';
                transferred += 1;
            }
            return data;
        });
        const { harness, io, run } = createHarness({
            local: createData([localTask]),
            activationProbe: true,
            io: { syncAttachments },
        });

        const result = await run();

        expect(result).toMatchObject({ success: true });
        expect(syncAttachments).toHaveBeenCalledTimes(2);
        expect(continuationFlags).toEqual([undefined, true]);
        expect(io.writeRemote).toHaveBeenCalledTimes(1);
        expect(harness.remote?.tasks[0]?.attachments).toHaveLength(11);
        expect(harness.remote?.tasks[0]?.attachments?.every((attachment) => attachment.cloudKey)).toBe(true);
    });

    it('proves 100 mixed task and project attachments before the single activation document write (#1186)', async () => {
        const makeAttachments = (count: number, prefix: string) => Array.from({ length: count }, (_, index) => ({
            id: `${prefix}-${index}`,
            kind: 'file' as const,
            title: `${prefix} ${index}`,
            uri: `/local/${prefix}-${index}.txt`,
            localStatus: 'available' as const,
            createdAt: STAMP,
            updatedAt: STAMP,
        }));
        const task = createTask('t-hundred-attachments', 'Task attachments');
        task.attachments = makeAttachments(60, 'task-attachment');
        const local = createData([task]);
        local.projects = [{
            id: 'p-hundred-attachments',
            title: 'Project attachments',
            status: 'active',
            color: '#3b82f6',
            order: 0,
            tagIds: [],
            attachments: makeAttachments(40, 'project-attachment'),
            createdAt: STAMP,
            updatedAt: STAMP,
        } satisfies Project];
        const continuationFlags: Array<boolean | undefined> = [];
        const syncAttachments = vi.fn(async (data: AppData, helpers: SyncRunAttachmentHelpers) => {
            continuationFlags.push(helpers.activationContinuation);
            const pending = [...data.tasks, ...data.projects]
                .flatMap((owner) => owner.attachments ?? [])
                .filter((attachment) => (
                    attachment.kind === 'file'
                    && !attachment.deletedAt
                    && (!attachment.cloudKey || attachment.localStatus !== 'available')
                ));
            for (const attachment of pending.slice(0, 10)) {
                attachment.cloudKey = `attachments/${attachment.id}.txt`;
                attachment.localStatus = 'available';
            }
            if (pending.length > 10) helpers.onTransferBatchDeferred?.();
            return data;
        });
        const { harness, io, run } = createHarness({
            local,
            activationProbe: true,
            io: { syncAttachments },
        });

        const result = await run();

        expect(result).toMatchObject({ success: true });
        expect(syncAttachments).toHaveBeenCalledTimes(10);
        expect(continuationFlags[0]).toBeUndefined();
        expect(continuationFlags.slice(1).every((flag) => flag === true)).toBe(true);
        expect(io.writeRemote).toHaveBeenCalledTimes(1);
        const written = vi.mocked(io.writeRemote).mock.calls[0]?.[0];
        const writtenAttachments = [...(written?.tasks ?? []), ...(written?.projects ?? [])]
            .flatMap((owner) => owner.attachments ?? []);
        expect(writtenAttachments).toHaveLength(100);
        expect(writtenAttachments.every((attachment) => attachment.cloudKey)).toBe(true);
        expect(harness.infos).toContainEqual({
            message: 'Sync activation proved attachments across transfer batches',
            extra: {
                backend: 'cloud',
                total: '100',
                batches: '10',
            },
        });
    });

    it('does not continue when a cap signal is accompanied only by metadata churn (#1186)', async () => {
        const task = createTask('t-no-proof-progress', 'No proof progress');
        task.attachments = Array.from({ length: 11 }, (_, index) => ({
            id: `attachment-no-progress-${index}`,
            kind: 'file' as const,
            title: `Attachment ${index}`,
            uri: `/local/no-progress-${index}.txt`,
            localStatus: 'available' as const,
            createdAt: STAMP,
            updatedAt: STAMP,
        }));
        const syncAttachments = vi.fn(async (data: AppData, helpers: SyncRunAttachmentHelpers) => {
            const attachment = data.tasks[0]?.attachments?.[0];
            if (attachment) attachment.updatedAt = '2026-07-02T00:00:00.000Z';
            helpers.onTransferBatchDeferred?.();
            return data;
        });
        const { harness, io, run } = createHarness({
            local: createData([task]),
            activationProbe: true,
            io: { syncAttachments },
        });

        const result = await run();

        expect(result).toMatchObject({ success: false });
        expect(syncAttachments).toHaveBeenCalledTimes(1);
        expect(io.writeRemote).not.toHaveBeenCalled();
        expect(harness.infos.some((entry) => (
            entry.message === 'Sync activation proved attachments across transfer batches'
        ))).toBe(false);
    });

    it('keeps ordinary non-activation attachment finalization single-pass (#1186)', async () => {
        const task = createTask('t-established-sync', 'Established sync');
        task.attachments = [{
            id: 'attachment-established-sync',
            kind: 'file',
            title: 'Established attachment',
            uri: '/local/established.txt',
            localStatus: 'available',
            createdAt: STAMP,
            updatedAt: STAMP,
        }];
        const syncAttachments = vi.fn(async (data: AppData, helpers: SyncRunAttachmentHelpers) => {
            expect(helpers.activationProbe).toBe(false);
            expect(helpers.activationContinuation).toBeUndefined();
            expect(helpers.onTransferBatchDeferred).toBeUndefined();
            const attachment = data.tasks[0]?.attachments?.[0];
            if (attachment) {
                attachment.cloudKey = 'attachments/established.txt';
                attachment.localStatus = 'available';
            }
            return data;
        });
        const { run } = createHarness({
            local: createData([task]),
            io: { syncAttachments },
            hooks: { shouldRunAttachmentPhase: vi.fn(async () => false) },
        });

        const result = await run();

        expect(result).toMatchObject({ success: true });
        expect(syncAttachments).toHaveBeenCalledTimes(1);
    });

    it('requeues without another batch or document write when local data changes after a capped pass (#1186)', async () => {
        const task = createTask('t-batch-local-edit', 'Batch local edit');
        task.attachments = Array.from({ length: 11 }, (_, index) => ({
            id: `attachment-local-edit-${index}`,
            kind: 'file' as const,
            title: `Attachment ${index}`,
            uri: `/local/edit-${index}.txt`,
            localStatus: 'available' as const,
            createdAt: STAMP,
            updatedAt: STAMP,
        }));
        const syncAttachments = vi.fn(async (data: AppData, helpers: SyncRunAttachmentHelpers) => {
            for (const attachment of (data.tasks[0]?.attachments ?? []).slice(0, 10)) {
                attachment.cloudKey = `attachments/${attachment.id}.txt`;
                attachment.localStatus = 'available';
            }
            helpers.onTransferBatchDeferred?.();
            return data;
        });
        const bundle = createHarness({
            local: createData([task]),
            activationProbe: true,
            io: { syncAttachments },
        });
        let editedDuringBatchYield = false;
        bundle.notifier.yieldToUi = vi.fn(async () => {
            if (syncAttachments.mock.calls.length !== 1 || editedDuringBatchYield) return;
            editedDuringBatchYield = true;
            bundle.harness.lastDataChangeAt += 1;
        });

        const result = await bundle.run();

        expect(result).toMatchObject({ success: true, skipped: 'requeued' });
        expect(bundle.io.syncAttachments).toHaveBeenCalledTimes(1);
        expect(bundle.io.writeRemote).not.toHaveBeenCalled();
    });

    it('fails closed before another batch or document write when the mutation fence is lost (#1186)', async () => {
        const task = createTask('t-batch-fence-loss', 'Batch fence loss');
        task.attachments = Array.from({ length: 11 }, (_, index) => ({
            id: `attachment-fence-loss-${index}`,
            kind: 'file' as const,
            title: `Attachment ${index}`,
            uri: `/local/fence-${index}.txt`,
            localStatus: 'available' as const,
            createdAt: STAMP,
            updatedAt: STAMP,
        }));
        const lease = createFenceLease({
            assertHeld: vi.fn(async () => {
                if (vi.mocked(lease.assertHeld).mock.calls.length >= 2) {
                    throw new SyncRemoteMutationFenceLostError();
                }
            }),
        });
        const syncAttachments = vi.fn(async (data: AppData, helpers: SyncRunAttachmentHelpers) => {
            for (const attachment of (data.tasks[0]?.attachments ?? []).slice(0, 10)) {
                attachment.cloudKey = `attachments/${attachment.id}.txt`;
                attachment.localStatus = 'available';
            }
            helpers.onTransferBatchDeferred?.();
            return data;
        });
        const { io, run } = createHarness({
            local: createData([task]),
            activationProbe: true,
            io: {
                acquireRemoteMutationFence: vi.fn(async () => lease),
                syncAttachments,
            },
        });

        const result = await run();

        expect(result).toMatchObject({ success: false });
        expect(syncAttachments).toHaveBeenCalledTimes(1);
        expect(io.writeRemote).not.toHaveBeenCalled();
    });

    it('drains capped candidate downloads while giving each exact local fallback one attempt (#1186)', async () => {
        const hash = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
        const localTask = createTask('t-capped-fallbacks', 'Capped fallbacks');
        localTask.attachments = Array.from({ length: 25 }, (_, index) => ({
            id: `attachment-fallback-${index}`,
            kind: 'file' as const,
            title: `Attachment ${index}`,
            uri: `/managed/fallback-${index}.txt`,
            cloudKey: `cloudkit:previous-${index}`,
            fileHash: hash,
            contentRev: 1,
            localStatus: 'available' as const,
            createdAt: STAMP,
            updatedAt: STAMP,
        }));
        const remoteTask = cloneAppData(createData([localTask])).tasks[0]!;
        for (const attachment of remoteTask.attachments ?? []) {
            attachment.uri = '';
            attachment.cloudKey = `attachments/candidate-${attachment.id}.txt`;
            attachment.localStatus = 'missing';
        }
        const fallbackAttempts = new Map<string, number>();
        const continuationFlags: Array<boolean | undefined> = [];
        const syncAttachments = vi.fn(async (data: AppData, helpers: SyncRunAttachmentHelpers) => {
            continuationFlags.push(helpers.activationContinuation);
            const attachments = data.tasks[0]?.attachments ?? [];
            const fallbacks = attachments.filter((attachment) => (
                !attachment.deletedAt
                && attachment.pendingContentUpload === true
                && !attachment.cloudKey
            ));
            if (fallbacks.length > 0) {
                for (const attachment of fallbacks.slice(0, 10)) {
                    fallbackAttempts.set(attachment.id, (fallbackAttempts.get(attachment.id) ?? 0) + 1);
                    attachment.cloudKey = `attachments/recovered-${attachment.id}.txt`;
                    attachment.localStatus = 'available';
                    attachment.pendingContentUpload = undefined;
                }
                if (fallbacks.length > 10) helpers.onTransferBatchDeferred?.();
                return data;
            }
            const downloads = attachments.filter((attachment) => (
                !attachment.deletedAt
                && attachment.localStatus === 'missing'
                && Boolean(attachment.cloudKey)
            ));
            for (const attachment of downloads.slice(0, 10)) {
                attachment.cloudKey = undefined;
                attachment.fileHash = undefined;
                attachment.localStatus = 'missing';
                attachment.deletedAt = '2026-07-02T00:00:00.000Z';
                attachment.updatedAt = '2026-07-02T00:00:00.000Z';
            }
            if (downloads.length > 10) helpers.onTransferBatchDeferred?.();
            return data;
        });
        const { io, run } = createHarness({
            local: createData([localTask]),
            remote: createData([remoteTask]),
            activationProbe: true,
            io: { syncAttachments },
        });

        const result = await run();

        expect(result).toMatchObject({ success: true });
        expect(syncAttachments).toHaveBeenCalledTimes(6);
        expect(continuationFlags[0]).toBeUndefined();
        expect(continuationFlags.slice(1).every((flag) => flag === true)).toBe(true);
        expect(fallbackAttempts.size).toBe(25);
        expect([...fallbackAttempts.values()].every((attempts) => attempts === 1)).toBe(true);
        expect(io.writeRemote).toHaveBeenCalledTimes(1);
        const written = vi.mocked(io.writeRemote).mock.calls[0]?.[0];
        expect(written?.tasks[0]?.attachments?.every((attachment) => (
            attachment.cloudKey?.startsWith('attachments/recovered-')
        ))).toBe(true);
    });

    it('ignores pre-existing attachment tombstones outside the live activation proof set', async () => {
        const task = createTask('t-existing-tombstone', 'Existing tombstone');
        task.attachments = [{
            id: 'attachment-live-next-to-tombstone',
            kind: 'file',
            title: 'Live',
            uri: '/local/live.txt',
            localStatus: 'available',
            createdAt: STAMP,
            updatedAt: STAMP,
        }, {
            id: 'attachment-pre-existing-tombstone',
            kind: 'file',
            title: 'Deleted earlier',
            uri: '',
            localStatus: 'missing',
            deletedAt: '2026-07-02T00:00:00.000Z',
            createdAt: STAMP,
            updatedAt: '2026-07-02T00:00:00.000Z',
        }];
        const syncAttachments = vi.fn(async (data: AppData) => {
            const live = data.tasks[0]?.attachments?.find((attachment) => attachment.id === 'attachment-live-next-to-tombstone');
            if (live) {
                live.cloudKey = 'attachments/live.txt';
                live.localStatus = 'available';
            }
            return data;
        });
        const { io, run } = createHarness({
            local: createData([task]),
            activationProbe: true,
            io: { syncAttachments },
        });

        const result = await run();

        expect(result).toMatchObject({ success: true });
        expect(io.writeRemote).toHaveBeenCalledTimes(1);
    });

    it('uploads an exact local fallback when the candidate attachment blob returns 404', async () => {
        const sharedHash = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
        const localTask = createTask('t-candidate-404-fallback', 'Attached task');
        localTask.attachments = [{
            id: 'attachment-candidate-404-fallback',
            kind: 'file',
            title: 'Notes',
            uri: '/managed/attachment-candidate-404-fallback.txt',
            cloudKey: 'cloudkit:previous-backend',
            fileHash: sharedHash,
            contentRev: 2,
            localStatus: 'available',
            createdAt: STAMP,
            updatedAt: STAMP,
        }];
        const remoteTask = cloneAppData(createData([localTask])).tasks[0]!;
        remoteTask.attachments![0] = {
            ...remoteTask.attachments![0]!,
            uri: '',
            cloudKey: 'attachments/missing-on-candidate.txt',
            localStatus: 'missing',
        };
        const syncAttachments = vi.fn(async (data: AppData) => {
            const attachment = data.tasks[0]?.attachments?.[0];
            expect(attachment).toBeDefined();
            if (syncAttachments.mock.calls.length === 1) {
                expect(attachment).toMatchObject({
                    uri: '',
                    cloudKey: 'attachments/missing-on-candidate.txt',
                    fileHash: sharedHash,
                    contentRev: 2,
                    localStatus: 'missing',
                });
                attachment!.cloudKey = undefined;
                attachment!.fileHash = undefined;
                attachment!.localStatus = 'missing';
                attachment!.deletedAt = '2026-07-02T00:00:00.000Z';
                attachment!.updatedAt = '2026-07-02T00:00:00.000Z';
                return data;
            }
            expect(attachment).toMatchObject({
                uri: '/managed/attachment-candidate-404-fallback.txt',
                cloudKey: undefined,
                fileHash: sharedHash,
                contentRev: 2,
                localStatus: 'available',
                pendingContentUpload: true,
            });
            expect(attachment!.deletedAt).toBeUndefined();
            attachment!.cloudKey = 'attachments/recovered-on-candidate.txt';
            attachment!.localStatus = 'available';
            attachment!.pendingContentUpload = undefined;
            return data;
        });
        const { harness, io, storage, run } = createHarness({
            local: createData([localTask]),
            remote: createData([remoteTask]),
            activationProbe: true,
            io: { syncAttachments },
        });

        const result = await run();

        expect(result).toMatchObject({ success: true });
        expect(syncAttachments).toHaveBeenCalledTimes(2);
        expect(harness.remote?.tasks[0]?.attachments?.[0]).toMatchObject({
            cloudKey: 'attachments/recovered-on-candidate.txt',
            fileHash: sharedHash,
            contentRev: 2,
        });
        expect(harness.remote?.tasks[0]?.attachments?.[0]?.deletedAt).toBeUndefined();
        expect(io.writeRemote).toHaveBeenCalledTimes(1);
        expect(storage.persistLocal).not.toHaveBeenCalled();
    });

    it('does not upload stale local bytes when a missing candidate blob has a different hash', async () => {
        const localTask = createTask('t-candidate-404-mismatch', 'Attached task');
        localTask.attachments = [{
            id: 'attachment-candidate-404-mismatch',
            kind: 'file',
            title: 'Notes',
            uri: '/managed/stale-local-copy.txt',
            cloudKey: 'cloudkit:previous-backend',
            fileHash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            contentRev: 2,
            localStatus: 'available',
            createdAt: STAMP,
            updatedAt: STAMP,
        }];
        const remoteTask = cloneAppData(createData([localTask])).tasks[0]!;
        remoteTask.attachments![0] = {
            ...remoteTask.attachments![0]!,
            uri: '',
            cloudKey: 'attachments/missing-newer-candidate.txt',
            fileHash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
            contentRev: 3,
            localStatus: 'missing',
        };
        const syncAttachments = vi.fn(async (data: AppData) => {
            const attachment = data.tasks[0]?.attachments?.[0];
            expect(attachment).toMatchObject({
                uri: '',
                cloudKey: 'attachments/missing-newer-candidate.txt',
                contentRev: 3,
            });
            if (attachment) {
                attachment.cloudKey = undefined;
                attachment.fileHash = undefined;
                attachment.localStatus = 'missing';
                attachment.deletedAt = '2026-07-02T00:00:00.000Z';
                attachment.updatedAt = '2026-07-02T00:00:00.000Z';
            }
            return data;
        });
        const { io, run } = createHarness({
            local: createData([localTask]),
            remote: createData([remoteTask]),
            activationProbe: true,
            io: { syncAttachments },
        });

        const result = await run();

        expect(result).toMatchObject({
            success: false,
            error: expect.stringContaining('[cloud] Candidate attachment proof failed for attachment-candidate-404-mismatch'),
        });
        expect(syncAttachments).toHaveBeenCalledTimes(1);
        expect(io.writeRemote).not.toHaveBeenCalled();
    });

    it('marks a newer local content winner for upload while retaining the candidate key during activation', async () => {
        const localTask = createTask('t-local-content-winner', 'Attached task');
        localTask.attachments = [{
            id: 'attachment-local-content-winner',
            kind: 'file',
            title: 'Notes',
            uri: '/local/notes.txt',
            cloudKey: 'cloudkit:old-backend',
            fileHash: 'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd',
            contentRev: 4,
            contentMtimeMs: 4000,
            contentSize: 40,
            localStatus: 'available',
            createdAt: STAMP,
            updatedAt: STAMP,
        }];
        const remoteTask = cloneAppData(createData([localTask])).tasks[0]!;
        remoteTask.attachments![0] = {
            ...remoteTask.attachments![0]!,
            uri: '',
            cloudKey: 'attachments/candidate.txt',
            fileHash: 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
            contentRev: 3,
            contentMtimeMs: undefined,
            contentSize: undefined,
            localStatus: 'missing',
        };
        const syncAttachments = vi.fn(async (data: AppData) => {
            const attachment = data.tasks[0]?.attachments?.[0];
            expect(attachment?.cloudKey).toBe('attachments/candidate.txt');
            expect(attachment?.fileHash).toBe('dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd');
            expect(attachment?.contentRev).toBe(4);
            expect(attachment?.pendingContentUpload).toBe(true);
            if (attachment) {
                attachment.pendingContentUpload = undefined;
                attachment.localStatus = 'available';
            }
            return data;
        });
        const { harness, io, run } = createHarness({
            local: createData([localTask]),
            remote: createData([remoteTask]),
            activationProbe: true,
            io: { syncAttachments },
        });

        const result = await run();

        expect(result).toMatchObject({ success: true });
        expect(syncAttachments).toHaveBeenCalledTimes(1);
        expect(harness.remote?.tasks[0]?.attachments?.[0]).toMatchObject({
            cloudKey: 'attachments/candidate.txt',
            fileHash: 'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd',
            contentRev: 4,
        });
        expect(io.writeRemote).toHaveBeenCalledTimes(1);
    });

    it('keeps a candidate-proven attachment key when newer remote metadata points to a missing object', async () => {
        const localTask = createTask('t-attached-conflict', 'Local title');
        localTask.attachments = [{
            id: 'attachment-conflict',
            kind: 'file',
            title: 'Local notes',
            uri: '/local/notes.txt',
            cloudKey: 'cloudkit:old-backend',
            localStatus: 'available',
            createdAt: STAMP,
            updatedAt: STAMP,
        }];
        const remoteTask = cloneAppData(createData([localTask])).tasks[0]!;
        remoteTask.title = 'Newer remote title';
        remoteTask.updatedAt = '2026-07-02T00:00:00.000Z';
        remoteTask.attachments![0] = {
            ...remoteTask.attachments![0]!,
            title: 'Newer remote notes',
            uri: '',
            cloudKey: 'attachments/missing-on-candidate.txt',
            localStatus: 'missing',
            updatedAt: '2026-07-02T00:00:00.000Z',
        };
        const syncAttachments = vi.fn(async (data: AppData) => {
            const attachment = data.tasks[0]?.attachments?.[0];


            expect(attachment?.cloudKey).toBe('attachments/missing-on-candidate.txt');
            expect(attachment?.pendingContentUpload).toBeUndefined();
            expect(attachment?.uri).toBe('');
            if (attachment) {
                attachment.cloudKey = 'attachments/proven-on-candidate.txt';
                attachment.localStatus = 'available';
            }
            return data;
        });
        const { harness, storage, run } = createHarness({
            local: createData([localTask]),
            remote: createData([remoteTask]),
            activationProbe: true,
            io: { syncAttachments },
        });

        const result = await run();

        expect(result.success).toBe(true);
        expect(harness.remote?.tasks[0]).toMatchObject({
            title: 'Newer remote title',
            attachments: [expect.objectContaining({
                title: 'Newer remote notes',
                cloudKey: 'attachments/proven-on-candidate.txt',
            })],
        });
        expect(harness.persisted.tasks[0]?.attachments?.[0]?.cloudKey).toBe('cloudkit:old-backend');
        expect(storage.persistLocal).not.toHaveBeenCalled();
    });

    it('rejects activation when a candidate-remote-only attachment object cannot be proved', async () => {
        const remoteTask = createTask('t-remote-only', 'Remote-only attachment');
        remoteTask.attachments = [{
            id: 'attachment-remote-only',
            kind: 'file',
            title: 'Remote notes',
            uri: '',
            cloudKey: 'attachments/missing-remote-only.txt',
            localStatus: 'missing',
            createdAt: STAMP,
            updatedAt: STAMP,
        }];
        const syncAttachments = vi.fn(async (data: AppData) => data);
        const { io, storage, run } = createHarness({
            local: createData(),
            remote: createData([remoteTask]),
            activationProbe: true,
            io: { syncAttachments },
        });

        const result = await run();

        expect(result).toMatchObject({
            success: false,
            error: expect.stringContaining('[cloud] Candidate attachment proof failed for attachment-remote-only'),
        });
        expect(syncAttachments).toHaveBeenCalledTimes(1);
        expect(io.writeRemote).not.toHaveBeenCalled();
        expect(storage.persistLocal).not.toHaveBeenCalled();
    });

    it('preserves an incoming owner deletion without probing its former local attachment', async () => {
        const localTask = createTask('t-deleted-remotely', 'Delete me');
        localTask.attachments = [{
            id: 'attachment-deleted-owner',
            kind: 'file',
            title: 'Old notes',
            uri: '/local/old-notes.txt',
            cloudKey: 'cloudkit:old-notes',
            localStatus: 'available',
            createdAt: STAMP,
            updatedAt: STAMP,
        }];
        const remoteTask = cloneAppData(createData([localTask])).tasks[0]!;
        remoteTask.updatedAt = '2026-07-02T00:00:00.000Z';
        remoteTask.deletedAt = '2026-07-02T00:00:00.000Z';
        const syncAttachments = vi.fn(async (data: AppData) => data);
        const { harness, run } = createHarness({
            local: createData([localTask]),
            remote: createData([remoteTask]),
            activationProbe: true,
            io: { syncAttachments },
        });

        const result = await run();

        expect(result.success).toBe(true);
        expect(harness.remote?.tasks[0]).toMatchObject({
            id: 't-deleted-remotely',
            deletedAt: '2026-07-02T00:00:00.000Z',
        });
        expect(syncAttachments).not.toHaveBeenCalled();
    });

    it.each([
        ['a new file', undefined],
        ['a file of the earlier sync location', 'attachments/from-old-backend.txt'],
        ['a file from iCloud', 'cloudkit:old-backend'],
    ])('says that the upload failed when the new location did not get %s of this device', async (_name, cloudKey) => {
        const localTask = createTask('t-attached', 'Attached task');
        localTask.attachments = [{ id: 'attachment-new', kind: 'file', title: 'Notes', uri: '/local/notes.txt', cloudKey, localStatus: 'available', createdAt: STAMP, updatedAt: STAMP }];
        const { run } = createHarness({
            local: createData([localTask]),
            activationProbe: true,
            io: { syncAttachments: vi.fn(async () => false) },
        });

        const result = await run();

        expect(result).toMatchObject({ success: false, error: expect.stringContaining('this device could not upload the file to the new sync location') });
    });

    it('rejects activation when an existing cloud key is not proved on the candidate', async () => {
        const localTask = createTask('t-attached', 'Attached task');
        localTask.attachments = [{
            id: 'attachment-1',
            kind: 'file',
            title: 'Notes',
            uri: '/local/notes.txt',
            cloudKey: 'attachments/from-old-backend.txt',
            localStatus: 'available',
            createdAt: STAMP,
            updatedAt: STAMP,
        }];
        const { io, storage, run } = createHarness({
            local: createData([localTask]),
            activationProbe: true,
            io: { syncAttachments: vi.fn(async () => false) },
        });

        const result = await run();

        expect(result).toMatchObject({
            success: false,
            error: expect.stringContaining('[cloud] Candidate attachment proof failed for attachment-1'),
        });
        expect(io.writeRemote).not.toHaveBeenCalled();
        expect(storage.persistLocal).not.toHaveBeenCalled();
    });

    it('does not let the proven backend retry state block an activation probe', async () => {
        const retryAt = '2999-01-01T00:00:00.000Z';
        const local = createData([createTask('t-local', 'Local task')], {
            pendingRemoteWriteAt: STAMP,
            pendingRemoteWriteRetryAt: retryAt,
            pendingRemoteWriteAttempts: 2,
            lastSyncStatus: 'error',
            lastSyncError: 'Previous backend write failed.',
        });
        const { harness, io, storage, run } = createHarness({
            local,
            remote: createData([createTask('t-remote', 'Remote task')]),
            activationProbe: true,
        });

        const result = await run();

        expect(result).toMatchObject({ success: true });
        expect(result.skipped).toBeUndefined();
        expect(io.readRemote).toHaveBeenCalledTimes(1);
        expect(io.writeRemote).toHaveBeenCalledTimes(1);
        expect(storage.persistLocal).not.toHaveBeenCalled();
        expect(harness.persisted.settings.pendingRemoteWriteAt).toBe(STAMP);
        expect(harness.persisted.settings.pendingRemoteWriteRetryAt).toBe(retryAt);
        expect(harness.persisted.settings.pendingRemoteWriteAttempts).toBe(2);
    });

    it('adopts candidate attachment keys on the first durable post-activation sync', async () => {
        const localTask = createTask('t-post-activation', 'Attached task');
        localTask.attachments = [{
            id: 'attachment-post-activation',
            kind: 'file',
            title: 'Notes',
            uri: '/local/notes.txt',
            cloudKey: 'cloudkit:a',
            localStatus: 'available',
            createdAt: STAMP,
            updatedAt: STAMP,
        }];
        const remoteTask = cloneAppData(createData([localTask])).tasks[0]!;
        remoteTask.attachments![0] = {
            ...remoteTask.attachments![0]!,
            uri: '',
            cloudKey: 'attachments/a.txt',
            localStatus: 'missing',
        };
        const { harness, run } = createHarness({
            local: createData([localTask]),
            remote: createData([remoteTask]),
            ignorePendingRemoteWriteBackoff: true,
        });

        const result = await run();

        expect(result.success).toBe(true);
        expect(harness.persisted.tasks[0]?.attachments?.[0]).toMatchObject({
            cloudKey: 'attachments/a.txt',
            uri: '/local/notes.txt',
            localStatus: 'available',
        });
        expect(harness.remote?.tasks[0]?.attachments?.[0]?.cloudKey).toBe('attachments/a.txt');
    });

    it('applies and publishes the canonical snapshot returned by local persistence', async () => {
        const concurrentTask = createTask('t-concurrent', 'Concurrent local task');
        const applyDataToStore = vi.fn();
        const { harness, hooks, run } = createHarness({
            storage: {
                persistLocal: vi.fn(async (data: AppData) => (
                    data.tasks.some((task) => task.id === concurrentTask.id)
                        ? data
                        : { ...data, tasks: [...data.tasks, concurrentTask] }
                )),
                applyDataToStore,
            },
        });

        const result = await run();

        expect(result.success).toBe(true);
        expect(harness.remote?.tasks.some((task) => task.id === concurrentTask.id)).toBe(true);
        expect(applyDataToStore).toHaveBeenCalledWith(expect.objectContaining({
            tasks: expect.arrayContaining([expect.objectContaining({ id: concurrentTask.id })]),
        }));
        expect(hooks.finalizeSuccess).toHaveBeenCalledWith(expect.objectContaining({
            tasks: expect.arrayContaining([expect.objectContaining({ id: concurrentTask.id })]),
        }), expect.anything());
    });

    it('completes a fresh file sync when the remote payload is missing sections and people (#990)', async () => {
        const local = createData([createTask('t-local', 'Local task')]);


        const remote = { tasks: [], projects: [], areas: [], settings: {} } as unknown as AppData;
        const { harness, hooks, run } = createHarness({ local, remote, backend: 'file' });

        const result = await run();

        expect(result.success).toBe(true);
        expect(result.error).toBeUndefined();
        expect(hooks.finalizeErrorStatus).not.toHaveBeenCalled();
        expect(harness.persisted.settings.lastSyncHistory?.at(-1)).toMatchObject({ status: 'success' });
    });

    it('normalizes a partial remote payload before the pre-write remote comparison (#990 guard)', async () => {
        const local = createData([createTask('t-local', 'Local task')]);
        const partialRemote = { tasks: [], projects: [], areas: [], settings: {} } as unknown as AppData;
        const { io, run } = createHarness({
            local,
            backend: 'file',
            io: { readRemote: vi.fn(async () => partialRemote) },
        });

        const result = await run();

        expect(result.success).toBe(true);


        expect(io.writeRemote).toHaveBeenCalledTimes(1);
    });

    it('skips the second run as unchanged via the recorded fast-sync state', async () => {
        const { harness, io, run } = createHarness({ fastSyncScope: 'scope-1' });

        const first = await run();
        expect(first.skipped).toBeUndefined();
        const readsAfterFirst = vi.mocked(io.readRemote).mock.calls.length;

        const second = await run();
        expect(second).toMatchObject({ success: true, skipped: 'unchanged' });
        expect(vi.mocked(io.readRemote).mock.calls.length).toBe(readsAfterFirst);
        expect(harness.statusUpdates.at(-1)).toMatchObject({ lastSyncStatus: 'success' });
        expect(harness.uiErrors.at(-1)).toBeNull();
        expect(harness.infos.some((info) => info.message === 'Sync fast check found no changes')).toBe(true);
    });

    describe('a save after upload that returns changed rows', () => {
        const EDITED = '2026-07-13T10:00:05.000Z';
        const postUploadChanges: [string, (data: AppData) => AppData, (remote: AppData) => void][] = [
            ['a new row', (data) => ({ ...data, tasks: [...data.tasks, createTask('t-external', 'Added during sync')] }),
                (remote) => expect(remote.tasks.map((task) => task.id).sort()).toEqual(['t-external', 't-local', 't-remote'])],
            ['a higher revision', (data) => ({ ...data, tasks: data.tasks.map((task) => (task.id === 't-local'
                ? { ...task, title: 'Edited during sync', rev: (task.rev ?? 0) + 1, revBy: 'mcp', updatedAt: EDITED }
                : task)) }),
                (remote) => expect(remote.tasks.find((task) => task.id === 't-local')).toMatchObject({ title: 'Edited during sync', revBy: 'mcp' })],
            ['a tombstone', (data) => ({ ...data, tasks: data.tasks.map((task) => (task.id === 't-local'
                ? { ...task, deletedAt: EDITED, rev: (task.rev ?? 0) + 1, revBy: 'mcp', updatedAt: EDITED }
                : task)) }),
                (remote) => expect(remote.tasks.find((task) => task.id === 't-local')?.deletedAt).toBe(EDITED)],
        ];

        const createPostUploadHarness = (change: (data: AppData) => AppData) => {
            let saves = 0;
            const bundle = createHarness({
                fastSyncScope: 'scope-post-upload',
                remote: createData([createTask('t-remote', 'Remote task')]),
                storage: {
                    persistLocal: vi.fn(async (data: AppData) => {
                        saves += 1;
                        const canonical = saves === 2 ? change(cloneAppData(data)) : cloneAppData(data);
                        bundle.harness.persisted = cloneAppData(canonical);
                        return canonical;
                    }),
                    applyDataToStore: vi.fn((data: AppData) => {
                        bundle.harness.inMemory = cloneAppData(data);
                    }),
                },
            });
            return bundle;
        };

        it.each(postUploadChanges)('uploads %s on the next sync instead of recording it as matching the remote', async (_label, change, expectRemote) => {
            const { harness, io, run } = createPostUploadHarness(change);

            expect((await run()).success).toBe(true);
            expect(harness.infos).toContainEqual(expect.objectContaining({
                message: 'Sync kept the fast check off; the save after upload changed rows',
                extra: { releaseCheck: 'v1.4.1/post-upload-save-changed', backend: 'cloud' },
            }));

            const second = await run();
            expect(second.skipped).toBeUndefined();
            expect(io.writeRemote).toHaveBeenCalledTimes(2);
            expectRemote(harness.remote!);

            expect(await run()).toMatchObject({ success: true, skipped: 'unchanged' });
            expect(io.writeRemote).toHaveBeenCalledTimes(2);
        });

        it('still records the fast state when the save returns a new object with the uploaded rows', async () => {
            const { harness, io, run } = createPostUploadHarness((data) => data);

            await run();
            expect(await run()).toMatchObject({ success: true, skipped: 'unchanged' });
            expect(io.writeRemote).toHaveBeenCalledTimes(1);
            expect(harness.infos.some((info) => info.extra?.releaseCheck === 'v1.4.1/post-upload-save-changed')).toBe(false);
        });
    });

    const historyEntry = (status: 'success' | 'error') => ({ at: '2026-12-04T22:46:43.000Z', status, backend: 'cloud' as const, type: 'merge' as const,
        conflicts: 0, conflictIds: [], maxClockSkewMs: 0, timestampAdjustments: 0, ...(status === 'error' ? { error: 'HTTP 503' } : {}) });

    it('records an unchanged sync in the sync history on top of the earlier entries', async () => {
        const earlier = historyEntry('error');
        const { harness, run } = createHarness({ fastSyncScope: 'scope-history', backend: 'cloud' });
        await run();
        harness.inMemory.settings = { ...harness.inMemory.settings, lastSyncHistory: [earlier] };

        expect(await run()).toMatchObject({ success: true, skipped: 'unchanged' });

        const history = harness.statusUpdates.at(-1)?.lastSyncHistory;
        expect(history).toHaveLength(2);
        expect(history?.[0]).toMatchObject({ status: 'success', backend: 'cloud', type: 'merge', conflicts: 0 });
        expect(history?.[0].at).toBe(harness.statusUpdates.at(-1)?.lastSyncAt);
        expect(history?.[1]).toEqual(earlier);
    });

    it('adds no entry for an unchanged sync when the newest entry is already a success', async () => {
        const earlier = historyEntry('success');
        const { harness, run } = createHarness({ fastSyncScope: 'scope-history-success', backend: 'cloud' });
        await run();
        harness.inMemory.settings = { ...harness.inMemory.settings, lastSyncHistory: [earlier] };

        expect(await run()).toMatchObject({ success: true, skipped: 'unchanged' });

        expect(harness.statusUpdates.at(-1)).toMatchObject({ lastSyncStatus: 'success' });
        expect(harness.statusUpdates.at(-1)).not.toHaveProperty('lastSyncHistory');
    });

    it('adds one success for an unchanged sync on a newly selected backend even after a success on the old one', async () => {
        const onFile = { ...historyEntry('success'), backend: 'file' as const };
        const { harness, run } = createHarness({ fastSyncScope: 'scope-history-switched', backend: 'cloud' });
        await run();
        harness.inMemory.settings = { ...harness.inMemory.settings, lastSyncHistory: [onFile] };

        expect(await run()).toMatchObject({ success: true, skipped: 'unchanged' });

        const history = harness.statusUpdates.at(-1)?.lastSyncHistory;
        expect(history).toHaveLength(2);
        expect(history?.[0]).toMatchObject({ status: 'success', backend: 'cloud' });
        expect(history?.[1]).toEqual(onFile);
    });

    it('adds one entry for the first unchanged sync after the user activates a backend, then none', async () => {
        const earlier = historyEntry('success');
        const { harness, run } = createHarness({ fastSyncScope: 'scope-history-activated', backend: 'cloud' });
        await run();
        harness.inMemory.settings = { ...harness.inMemory.settings, lastSyncHistory: [earlier] };
        noteSyncBackendActivated('cloud');

        expect(await run()).toMatchObject({ success: true, skipped: 'unchanged' });
        const written = harness.statusUpdates.at(-1)?.lastSyncHistory;
        expect(written).toHaveLength(2);
        expect(written?.[0]).toMatchObject({ status: 'success', backend: 'cloud' });
        harness.inMemory.settings = { ...harness.inMemory.settings, lastSyncHistory: written };

        expect(await run()).toMatchObject({ success: true, skipped: 'unchanged' });
        expect(harness.statusUpdates.at(-1)).not.toHaveProperty('lastSyncHistory');
    });

    it('adds exactly one success after an error, however many unchanged syncs follow', async () => {
        const failed = historyEntry('error');
        const { harness, run } = createHarness({ fastSyncScope: 'scope-history-recovered', backend: 'cloud' });
        await run();
        harness.inMemory.settings = { ...harness.inMemory.settings, lastSyncHistory: [failed] };

        for (let index = 0; index < 2; index += 1) {
            expect(await run()).toMatchObject({ success: true, skipped: 'unchanged' });
            const written = harness.statusUpdates.at(-1)?.lastSyncHistory;
            if (written) harness.inMemory.settings = { ...harness.inMemory.settings, lastSyncHistory: written };
        }

        const history = harness.inMemory.settings.lastSyncHistory;
        expect(history).toHaveLength(2);
        expect(history?.[0]).toMatchObject({ status: 'success', backend: 'cloud' });
        expect(history?.[1]).toEqual(failed);
    });

    it('keeps a genuine unchanged fast-check lock-free', async () => {
        const aligned = createData([createTask('t-aligned', 'Aligned task')]);
        const acquireRemoteMutationFence = vi.fn().mockResolvedValue(createFenceLease());
        const { run } = createHarness({
            local: aligned,
            remote: aligned,
            fastSyncScope: 'scope-fence-fast-skip',
            io: { acquireRemoteMutationFence },
        });

        expect((await run()).skipped).toBeUndefined();
        expect(acquireRemoteMutationFence).toHaveBeenCalledTimes(1);

        expect(await run()).toMatchObject({ success: true, skipped: 'unchanged' });
        expect(acquireRemoteMutationFence).toHaveBeenCalledTimes(1);
    });

    it('holds the remote mutation fence from the authoritative read through finalization', async () => {
        const callOrder: string[] = [];
        const lease = createFenceLease({
            assertHeld: vi.fn(async () => { callOrder.push('assert-held'); }),
            release: vi.fn(async () => { callOrder.push('release'); }),
        });
        const bundle = createHarness({
            remote: createData([createTask('t-remote', 'Remote task')]),
            io: {
                acquireRemoteMutationFence: vi.fn(async () => {
                    callOrder.push('acquire');
                    return lease;
                }),
                readRemote: vi.fn(async () => {
                    callOrder.push('read-remote');
                    return cloneAppData(bundle.harness.remote!);
                }),
                writeRemote: vi.fn(async () => {
                    callOrder.push('write-remote');
                }),
            },
            hooks: {
                finalizeSuccess: vi.fn(async () => { callOrder.push('finalize'); }),
            },
        });

        expect((await bundle.run()).success).toBe(true);
        expect(callOrder.indexOf('acquire')).toBeLessThan(callOrder.indexOf('read-remote'));
        expect(callOrder.indexOf('read-remote')).toBeLessThan(callOrder.indexOf('write-remote'));
        expect(callOrder.indexOf('write-remote')).toBeLessThan(callOrder.indexOf('finalize'));
        expect(callOrder.indexOf('finalize')).toBeLessThan(callOrder.indexOf('release'));
        expect(lease.assertHeld).toHaveBeenCalled();
    });

    it('discards a read-check snapshot and rereads after acquiring the fence', async () => {
        const staleRemote = createData([createTask('t-stale', 'Stale remote task')]);
        const authoritativeRemote = createData([createTask('t-current', 'Current remote task')]);
        const bundle = createHarness({
            local: createData([createTask('t-local', 'Local task')]),
            remote: staleRemote,
            policy: { enableReadCheckSkip: true },
            io: {
                acquireRemoteMutationFence: vi.fn(async () => {
                    bundle.harness.remote = cloneAppData(authoritativeRemote);
                    return createFenceLease();
                }),
            },
        });

        expect((await bundle.run()).success).toBe(true);
        expect(bundle.io.readRemote).toHaveBeenCalledTimes(2);
        expect(bundle.harness.persisted.tasks.map((task) => task.id).sort()).toEqual(['t-current', 't-local']);
        expect(bundle.harness.persisted.tasks.some((task) => task.id === 't-stale')).toBe(false);
    });

    it('defers a busy fence without recording an error or touching data', async () => {
        const { harness, io, storage, hooks, run } = createHarness({
            io: {
                acquireRemoteMutationFence: vi.fn(async () => {
                    throw new SyncRemoteMutationFenceBusyError(5_000);
                }),
            },
        });

        const result = await run();

        expect(result).toMatchObject({
            success: true,
            skipped: 'remoteFenceBusy',
            remoteFenceDeferred: 'busy',
            retryAfterMs: 5_000,
        });
        expect(hooks.requestFollowUpAfter).toHaveBeenCalledWith(5_000);
        expect(harness.diagnosticEvents).toContainEqual(expect.objectContaining({
            event: 'follow-up-requested', followUpReason: 'remote-fence-busy',
        }));
        expect(io.readRemote).not.toHaveBeenCalled();
        expect(io.writeRemote).not.toHaveBeenCalled();
        expect(storage.persistLocal).not.toHaveBeenCalled();
        expect(hooks.finalizeSuccess).not.toHaveBeenCalled();
        expect(hooks.finalizeErrorStatus).not.toHaveBeenCalled();
    });

    it('defers a busy File Sync lock with a bounded follow-up and no persisted error', async () => {
        const requestFileSyncLockBusyFollowUpAfter = vi.fn();
        const { harness, io, storage, hooks, run } = createHarness({
            backend: 'file',
            hooks: {
                setupCycle: vi.fn(async () => {
                    throw new SyncFileLockBusyError(5_000);
                }),
                requestFileSyncLockBusyFollowUpAfter,
            },
        });

        const result = await run();

        expect(result).toMatchObject({
            success: true,
            skipped: 'fileSyncLockBusy',
            fileSyncLockDeferred: 'busy',
            retryAfterMs: 5_000,
        });
        expect(requestFileSyncLockBusyFollowUpAfter).toHaveBeenCalledWith(5_000, 1);
        expect(harness.diagnosticEvents).toContainEqual(expect.objectContaining({
            event: 'follow-up-requested', followUpReason: 'file-lock-busy',
        }));
        expect(hooks.requestFollowUpAfter).not.toHaveBeenCalled();
        expect(io.readRemote).not.toHaveBeenCalled();
        expect(storage.persistLocal).not.toHaveBeenCalled();
        expect(hooks.finalizeErrorStatus).not.toHaveBeenCalled();
    });

    it('does not auto-retry File Sync contention when the platform omits the bounded-retry hook', async () => {
        const { hooks, run } = createHarness({
            backend: 'file',
            hooks: {
                setupCycle: vi.fn(async () => {
                    throw new SyncFileLockBusyError(5_000);
                }),
            },
        });

        await expect(run()).resolves.toMatchObject({
            success: true,
            skipped: 'fileSyncLockBusy',
            fileSyncLockDeferred: 'busy',
        });
        expect(hooks.requestFollowUpAfter).not.toHaveBeenCalled();
    });

    it('does not retain a transient activation candidate when its File Sync lock is busy', async () => {
        const { hooks, run } = createHarness({
            backend: 'file',
            activationProbe: true,
            hooks: {
                setupCycle: vi.fn(async () => {
                    throw new SyncFileLockBusyError(5_000);
                }),
            },
        });

        await expect(run()).resolves.toMatchObject({
            success: true,
            skipped: 'fileSyncLockBusy',
            fileSyncLockDeferred: 'busy',
        });
        expect(hooks.requestFollowUpAfter).not.toHaveBeenCalled();
    });

    it('stops after one deferred File Sync lock retry while remaining neutral', async () => {
        const { hooks, run } = createHarness({
            backend: 'file',
            hooks: {
                setupCycle: vi.fn(async () => {
                    throw new SyncFileLockBusyError(5_000);
                }),
            },
        });

        await expect(run({ fileSyncLockBusyRetryAttempt: 1 })).resolves.toMatchObject({
            success: true,
            skipped: 'fileSyncLockBusy',
            fileSyncLockDeferred: 'busy',
        });
        expect(hooks.requestFollowUpAfter).not.toHaveBeenCalled();
    });

    it('fails closed with an actionable outcome when safe File Sync locking is unavailable', async () => {
        const { hooks, run } = createHarness({
            backend: 'file',
            hooks: {
                setupCycle: vi.fn(async () => {
                    throw new SyncFileLockUnavailableError();
                }),
            },
        });

        const result = await run();

        expect(result).toMatchObject({
            success: false,
            fileSyncLockUnavailable: true,
        });
        expect(result.error).toContain('Safe File Sync locking is unavailable');
        expect(hooks.requestFollowUpAfter).not.toHaveBeenCalled();
        expect(hooks.finalizeErrorStatus).toHaveBeenCalledTimes(1);
    });

    it.each([false, true])(
        'returns terminal corrupt-generation guidance without scheduling a retry (activationProbe=%s)',
        async (activationProbe) => {
            const { hooks, run } = createHarness({
                backend: 'file',
                hooks: {
                    setupCycle: vi.fn(async () => {
                        throw new SyncFileGenerationCorruptError();
                    }),
                },
            });

            await expect(run({ activationProbe })).resolves.toMatchObject({
                success: false,
                fileGenerationCorrupt: true,
            });
            expect(hooks.requestFollowUp).not.toHaveBeenCalled();
            expect(hooks.requestFollowUpAfter).not.toHaveBeenCalled();
            expect(hooks.finalizeErrorStatus).toHaveBeenCalledTimes(activationProbe ? 0 : 1);
        },
    );

    it('marks a successful run cleanup-deferred when conditional fence release fails', async () => {
        const lease = createFenceLease({
            release: vi.fn().mockRejectedValue(new Error('Dropbox versioned file delete timed out')),
            retryAfterMs: vi.fn(() => 12_345),
        });
        const { harness, hooks, run } = createHarness({
            io: { acquireRemoteMutationFence: vi.fn().mockResolvedValue(lease) },
        });

        const result = await run();

        expect(result).toMatchObject({
            success: true,
            remoteFenceDeferred: 'cleanup',
            retryAfterMs: 12_345,
        });
        expect(hooks.requestFollowUpAfter).toHaveBeenCalledWith(12_345);
        expect(harness.diagnosticEvents).toContainEqual(expect.objectContaining({
            event: 'follow-up-requested', followUpReason: 'remote-fence-release',
        }));
        expect(hooks.finalizeErrorStatus).not.toHaveBeenCalled();
    });

    it('does not downgrade fence loss during attachment pre-sync into a warning', async () => {
        const lost = new SyncRemoteMutationFenceLostError();
        const lease = createFenceLease({ assertHeld: vi.fn().mockRejectedValue(lost) });
        const { io, storage, run } = createHarness({
            io: {
                acquireRemoteMutationFence: vi.fn().mockResolvedValue(lease),


                syncAttachments: vi.fn(async (_data, helpers) => {
                    await helpers.assertRemoteMutationFenceHeld();
                    return false;
                }),
            },
        });

        const result = await run();

        expect(result).toMatchObject({ success: false });
        expect(io.readRemote).not.toHaveBeenCalled();
        expect(io.writeRemote).not.toHaveBeenCalled();
        expect(storage.persistLocal).not.toHaveBeenCalled();
        expect(result.hadAttachmentWarning).toBeUndefined();
    });

    it('does not record an unchanged fast sync when local data changes during the remote fingerprint read', async () => {
        let editDuringFingerprintRead = false;
        const bundle = createHarness({
            fastSyncScope: 'scope-1',
            io: {
                readRemoteFingerprint: vi.fn(async () => {
                    const remote = bundle.harness.remote;
                    const fingerprint = remote
                        ? `remote-fp-${JSON.stringify(remote.tasks.map((task) => task.id).sort())}`
                        : null;

                    if (editDuringFingerprintRead) bundle.harness.lastDataChangeAt += 1;
                    return fingerprint;
                }),
            },
        });
        const { harness, storage, hooks, run } = bundle;

        const first = await run();
        expect(first.skipped).toBeUndefined();
        const staleLocalFingerprint = harness.fastStates.get('scope-1')?.localFingerprint;
        expect(staleLocalFingerprint).toBeDefined();
        vi.mocked(storage.writeFastSyncState).mockClear();
        vi.mocked(hooks.requestFollowUp).mockClear();

        editDuringFingerprintRead = true;
        const second = await run();


        expect(second).toMatchObject({ success: true, skipped: 'requeued' });
        expect(hooks.requestFollowUp).toHaveBeenCalled();
        expect(storage.writeFastSyncState).not.toHaveBeenCalledWith(
            expect.objectContaining({ localFingerprint: staleLocalFingerprint }),
        );
        expect(harness.statusUpdates.at(-1)?.lastSyncStatus).not.toBe('success');
    });

    it('never takes the fingerprint fast-check for manual syncs', async () => {
        const { io, run } = createHarness({ fastSyncScope: 'scope-1' });

        await run();
        await run({ manual: true });


        expect(vi.mocked(io.readRemote).mock.calls.length).toBe(2);
    });

    it('skips via the read-check when the remote payload equals local (no fingerprint scope)', async () => {
        const { io, run } = createHarness({ fastSyncScope: null, policy: { enableReadCheckSkip: true } });

        const first = await run();
        expect(first.skipped).toBeUndefined();
        const writesAfterFirst = vi.mocked(io.writeRemote).mock.calls.length;

        const second = await run();
        expect(second).toMatchObject({ success: true, skipped: 'unchanged' });
        expect(vi.mocked(io.writeRemote).mock.calls.length).toBe(writesAfterFirst);
    });

    describe('fresh cleanup survives unchanged Sync guards', () => {
        const localWithTombstone = (owner: 'task' | 'project'): AppData => {
            const attachment = {
                id: 'attachment-cleanup-fast-check',
                kind: 'file' as const,
                title: 'Private deleted file',
                uri: 'file:///managed/private-deleted.txt',
                localStatus: 'available' as const,
                createdAt: STAMP,
                updatedAt: STAMP,
                deletedAt: STAMP,
            };
            const task = createTask('t-cleanup-fast-check', 'Private cleanup task');
            if (owner === 'task') task.attachments = [attachment];
            const local = createData([task], {
                attachments: { lastCleanupAt: new Date().toISOString() },
            });
            if (owner === 'project') {
                local.projects = [{
                    id: 'p-cleanup-fast-check', title: 'Private cleanup project', status: 'active',
                    color: '#3b82f6', order: 0, tagIds: [], attachments: [attachment],
                    createdAt: STAMP, updatedAt: STAMP,
                }];
            }
            return local;
        };
        const cleanupHook = () => vi.fn(async (data: AppData) => {
            const cleaned = cloneAppData(data);
            for (const owner of [...cleaned.tasks, ...cleaned.projects]) {
                for (const attachment of owner.attachments ?? []) {
                    if (attachment.deletedAt) attachment.localStatus = 'missing';
                }
            }
            return { data: cleaned, invalidateFastSyncState: false };
        });
        const seedMatchedCache = (bundle: ReturnType<typeof createHarness>, local: AppData, scope: string,
                                  localFingerprint = computeRemoteSyncDocumentFingerprint(toRemoteSyncDocument(local))) => {
            bundle.harness.fastStates.set(scope, {
                scope, localFingerprint,
                remoteFingerprint: `remote-fp-${JSON.stringify(local.tasks.map((task) => task.id).sort())}`,
                checkedAt: NOW.toISOString(),
            });
        };
        const markerExtra = {
            releaseCheck: 'v1.3.5/sync-cleanup-fast-check', operation: 'attachment-cleanup', outcome: 'required',
        };

        it.each([
            ['manual', 'task'], ['manual', 'project'], ['cached', 'task'], ['cached', 'project'],
        ] as const)('runs fresh %s cleanup for a %s despite matched fingerprints, then skips processed state', async (mode, owner) => {
            const local = localWithTombstone(owner), runAttachmentCleanup = cleanupHook();
            const scope = mode === 'cached' ? `scope-cleanup-${owner}` : null;
            const bundle = createHarness({
                local, remote: toRemoteSyncDocument(cloneAppData(local)), backend: 'webdav', fastSyncScope: scope,
                policy: { enableReadCheckSkip: true }, hooks: { runAttachmentCleanup },
            });
            if (scope) seedMatchedCache(bundle, local, scope);

            const first = await bundle.run({ manual: mode === 'manual' });

            expect(runAttachmentCleanup).toHaveBeenCalledTimes(1);
            expect(first.success).toBe(true);
            expect(first.skipped).toBeUndefined();
            expect(bundle.io.readRemote).toHaveBeenCalledTimes(1);
            expect([...bundle.harness.persisted.tasks, ...bundle.harness.persisted.projects]
                .flatMap((item) => item.attachments ?? []).map((attachment) => attachment.localStatus)).toEqual(['missing']);
            const markers = bundle.harness.infos.filter((info) => info.extra?.releaseCheck === markerExtra.releaseCheck);
            expect(markers.length).toBeGreaterThan(0);
            expect(markers.length).toBeLessThanOrEqual(3);
            for (const info of markers) {
                expect(info).toEqual({ message: 'Sync fast check retained fresh attachment cleanup', extra: markerExtra });
            }
            bundle.harness.inMemory = cloneAppData(bundle.harness.persisted);
            const second = await bundle.run({ manual: mode === 'manual' });

            expect(second).toMatchObject({ success: true, skipped: 'unchanged' });
            expect(runAttachmentCleanup).toHaveBeenCalledTimes(1);
            expect(bundle.harness.infos.filter((info) => info.extra?.releaseCheck === markerExtra.releaseCheck)).toHaveLength(markers.length);
        });

        it.each(['task', 'project'] as const)('sends the same data for a %s with or without the local mark', (owner) => {
            const unmarked = localWithTombstone(owner), marked = localWithTombstone(owner);
            marked.settings = cloneAppData(unmarked).settings;
            for (const item of [...marked.tasks, ...marked.projects]) for (const attachment of item.attachments ?? []) attachment.localStatus = 'missing';
            const remote = toRemoteSyncDocument(cloneAppData(unmarked));
            const sent = (local: AppData) => JSON.stringify(toRemoteSyncDocument(mergeAppData(local, cloneAppData(remote), { nowIso: NOW.toISOString() })));

            expect(sent(marked)).toBe(sent(unmarked));
            expect(sent(marked)).not.toContain('localStatus');
        });

        it.each([
            ['manual', 'disabled'], ['manual', 'absent'], ['cached', 'disabled'], ['cached', 'absent'],
        ] as const)('preserves %s unchanged skip when attachment cleanup is %s', async (mode, control) => {
            const local = localWithTombstone('task'), runAttachmentCleanup = cleanupHook();
            const scope = mode === 'cached' ? 'scope-cleanup-unavailable' : null;
            const bundle = createHarness({
                local, remote: toRemoteSyncDocument(cloneAppData(local)), fastSyncScope: scope,
                policy: { enableReadCheckSkip: true, attachmentPhasesEnabled: control !== 'disabled' },
                hooks: control === 'absent' ? {} : { runAttachmentCleanup },
            });
            if (scope) seedMatchedCache(bundle, local, scope);

            expect(await bundle.run({ manual: mode === 'manual' })).toMatchObject({ success: true, skipped: 'unchanged' });
            expect(runAttachmentCleanup).not.toHaveBeenCalled();
            expect(bundle.io.readRemote).toHaveBeenCalledTimes(mode === 'manual' ? 1 : 0);
            expect(bundle.harness.infos.filter((info) => info.extra?.releaseCheck === markerExtra.releaseCheck)).toEqual([]);
            expect(bundle.harness.persisted.tasks[0].attachments?.[0]?.localStatus).toBe('available');
        });

        it('refuses the local-only upload fast path while fresh cleanup still needs the full remote read', async () => {
            const local = localWithTombstone('task'), runAttachmentCleanup = cleanupHook();
            const adoptRemoteFingerprintForWrite = vi.fn(() => true), scope = 'scope-cleanup-local-only';
            const bundle = createHarness({
                local, remote: toRemoteSyncDocument(cloneAppData(local)), backend: 'webdav', fastSyncScope: scope,
                policy: { preSyncAttachmentsBeforeFastCheck: true },
                io: { adoptRemoteFingerprintForWrite }, hooks: { runAttachmentCleanup },
            });
            seedMatchedCache(bundle, local, scope, 'an-earlier-local-document');

            expect((await bundle.run()).success).toBe(true);
            expect(bundle.io.readRemote).toHaveBeenCalledTimes(1);
            expect(adoptRemoteFingerprintForWrite).not.toHaveBeenCalled();
            expect(runAttachmentCleanup).toHaveBeenCalledTimes(1);
        });

        it('does not record a matched fast state while a cleanup hook leaves fresh work unresolved', async () => {
            const local = localWithTombstone('project'), runAttachmentCleanup = vi.fn(async () => null);
            const bundle = createHarness({
                local, remote: toRemoteSyncDocument(cloneAppData(local)), backend: 'webdav',
                fastSyncScope: 'scope-cleanup-still-fresh', hooks: { runAttachmentCleanup },
            });

            expect((await bundle.run()).success).toBe(true);
            expect(runAttachmentCleanup).toHaveBeenCalledTimes(1);
            expect(bundle.storage.writeFastSyncState).not.toHaveBeenCalled();
            expect(bundle.harness.fastStates.size).toBe(0);
        });

        it.each([
            ['webdav', 'task'], ['webdav', 'project'], ['file', 'task'], ['file', 'project'],
        ] as const)('cleans up a removed file once, then writes and saves nothing (%s, %s)', async (backend, owner) => {
            const local = localWithTombstone(owner), cleanUp = cleanupHook();
            const runAttachmentCleanup = vi.fn(async (data: AppData) => ({ ...await cleanUp(data), invalidateFastSyncState: true }));
            const bundle = createHarness({
                local, remote: toRemoteSyncDocument(cloneAppData(local)), backend,
                fastSyncScope: backend === 'file' ? null : `scope-cleanup-settles-${owner}`, hooks: { runAttachmentCleanup },
            });
            const syncAgain = async () => {
                bundle.harness.inMemory = cloneAppData(bundle.harness.persisted);
                return bundle.run();
            };
            await bundle.run();
            await syncAgain();
            expect(runAttachmentCleanup).toHaveBeenCalledTimes(1);
            vi.mocked(bundle.storage.persistLocal).mockClear();
            vi.mocked(bundle.io.writeRemote).mockClear();
            vi.mocked(bundle.io.readRemote).mockClear();

            for (let round = 0; round < 5; round += 1) expect((await syncAgain()).success).toBe(true);

            expect(runAttachmentCleanup).toHaveBeenCalledTimes(1);
            expect(bundle.io.writeRemote).not.toHaveBeenCalled();
            expect(bundle.storage.persistLocal).not.toHaveBeenCalled();
            expect(bundle.io.readRemote).toHaveBeenCalledTimes(backend === 'file' ? 5 : 0);
        });

        it('keeps fresh cleanup eligible when its fixed diagnostic throws', async () => {
            const local = localWithTombstone('task'), runAttachmentCleanup = cleanupHook();
            const bundle = createHarness({
                local, remote: toRemoteSyncDocument(cloneAppData(local)), manual: true,
                policy: { enableReadCheckSkip: true }, hooks: { runAttachmentCleanup },
            });
            const original = bundle.notifier.logInfo;
            vi.spyOn(bundle.notifier, 'logInfo').mockImplementation((message, extra) => {
                if (extra?.releaseCheck === markerExtra.releaseCheck) throw new Error('Synthetic logger refusal');
                original(message, extra);
            });

            expect((await bundle.run()).success).toBe(true);
            expect(runAttachmentCleanup).toHaveBeenCalledTimes(1);
            expect(bundle.harness.persisted.tasks[0].attachments?.[0]?.localStatus).toBe('missing');
        });
    });

    it('rewrites legacy full tombstones once before treating sync as unchanged', async () => {
        const local = createData([{
            id: 'purged-task',
            title: '(deleted)',
            status: 'inbox',
            tags: [],
            contexts: [],
            rev: 2,
            revBy: 'device-a',
            createdAt: STAMP,
            updatedAt: STAMP,
            deletedAt: STAMP,
            purgedAt: STAMP,
        }]);
        const remote = createData([{
            ...local.tasks[0],
            title: 'Private task',
            description: 'Private task notes',
        }]);
        const { harness, io, run } = createHarness({
            local,
            remote,
            fastSyncScope: null,
            policy: { enableReadCheckSkip: true },
        });

        const first = await run();

        expect(first.skipped).toBeUndefined();
        expect(io.writeRemote).toHaveBeenCalledTimes(1);
        expect(harness.remote?.tasks[0]?.title).toBe('(deleted)');
        expect(harness.remote?.tasks[0]?.description).toBeUndefined();

        const second = await run();
        expect(second).toMatchObject({ success: true, skipped: 'unchanged' });
        expect(io.writeRemote).toHaveBeenCalledTimes(1);
    });

    it('reuses the read-check remote payload in the merge phase instead of reading twice', async () => {
        const local = createData([createTask('t-local', 'Local task')]);
        const remote = createData([createTask('t-remote', 'Remote task')]);
        const { io, run } = createHarness({
            local,
            remote,
            fastSyncScope: null,
            policy: { enableReadCheckSkip: true },
        });

        const result = await run();

        expect(result.success).toBe(true);
        expect(result.skipped).toBeUndefined();
        expect(io.readRemote).toHaveBeenCalledTimes(1);
    });

    it('requests a follow-up and skips fast-state recording when the server merged remote data', async () => {
        const { harness, hooks, run } = createHarness({
            fastSyncScope: 'scope-1',
            remote: createData([createTask('t-remote', 'Remote task')]),
            io: {
                writeRemote: vi.fn(async () => ({ fingerprint: 'fp-1', serverMergedRemoteData: true })),
            },
        });

        const result = await run();

        expect(result.success).toBe(true);
        expect(hooks.requestFollowUp).toHaveBeenCalled();
        expect(harness.fastStates.size).toBe(0);
        expect(harness.diagnosticEvents).toContainEqual(expect.objectContaining({
            event: 'follow-up-requested',
            followUpReason: 'server-contribution',
            data: expect.objectContaining({ tasks: expect.any(Array) }),
        }));
    });

    it('keeps the server-contribution queue and write count when its diagnostic observer throws', async () => {
        const { notifier, io, hooks, run } = createHarness({
            remote: createData([createTask('t-remote', 'Remote task')]),
            io: { writeRemote: vi.fn(async () => ({ fingerprint: 'fp-1', serverMergedRemoteData: true })) },
        });
        const original = notifier.onDiagnostic!;
        notifier.onDiagnostic = (event) => {
            if (event.event === 'follow-up-requested') throw new Error('diagnostic unavailable');
            original(event);
        };
        await expect(run()).resolves.toMatchObject({ success: true });
        expect(hooks.requestFollowUp).toHaveBeenCalledTimes(1);
        expect(io.writeRemote).toHaveBeenCalledTimes(1);
    });

    it('requeues on a remote write conflict and keeps the pending-remote-write flag', async () => {
        const { harness, hooks, run } = createHarness({
            remote: createData([createTask('t-remote', 'Remote task')]),
            io: {
                writeRemote: vi.fn(async () => {
                    throw new SyncRemoteWriteConflict(
                        'WEBDAV_REMOTE_WRITE_CONFLICT: WebDAV document changed before replacement (412)',
                    );
                }),
            },
        });

        const result = await run();

        expect(result).toMatchObject({ success: true, skipped: 'requeued' });
        expect(hooks.requestFollowUp).toHaveBeenCalled();

        expect(harness.persisted.settings.pendingRemoteWriteAt).toBeTruthy();
        expect(harness.diagnosticEvents).toContainEqual(expect.objectContaining({
            event: 'follow-up-requested', followUpReason: 'remote-conflict',
        }));
        expect(harness.diagnostics).toContain('requeued');


        expect(harness.infos).toContainEqual(expect.objectContaining({
            message: 'Sync cycle requeued',
            extra: expect.objectContaining({
                reason: 'remote-write-conflict',
                detail: 'WEBDAV_REMOTE_WRITE_CONFLICT: WebDAV document changed before replacement (412)',
            }),
        }));
    });

    it('records a setup-phase failure against the backend the hook reported, not the pre-setup default', async () => {
        const { hooks, notifier, run } = createHarness({
            hooks: {
                setupCycle: vi.fn(async ({ setStep, setBackend }) => {
                    setBackend('webdav');
                    setStep('webdav_probe');
                    throw new Error('WebDAV request timed out');
                }),
            },
        });

        const result = await run();

        expect(result.success).toBe(false);
        expect(result.error).toContain('[webdav] WebDAV request timed out');
        expect(notifier.logSyncError).toHaveBeenCalledWith(
            expect.any(Error),
            expect.objectContaining({ backend: 'webdav', step: 'webdav_probe' }),
        );
        expect(hooks.finalizeErrorStatus).toHaveBeenCalledWith(expect.objectContaining({
            step: 'webdav_probe',
            history: expect.arrayContaining([
                expect.objectContaining({ status: 'error', backend: 'webdav', details: 'webdav_probe' }),
            ]),
        }));
    });

    it('reports a failed sync with the server path only, so a shared log never shows the server host', async () => {
        const { notifier, run } = createHarness({
            remote: createData([createTask('t-remote', 'Remote task')]),
            io: {
                getSyncUrl: () => 'https://rpi.local.example.org:8787/v1/data?token=synthetic',
                writeRemote: vi.fn(async () => {
                    throw new Error('boom');
                }),
            },
        });

        await run();

        expect(notifier.logSyncError).toHaveBeenCalledWith(expect.any(Error), expect.objectContaining({ url: '/v1/data' }));
        expect(JSON.stringify(vi.mocked(notifier.logSyncError).mock.calls)).not.toContain('example.org');
    });

    it.each([
        ['https://rpi.local.example.org:8787/v1/data?token=synthetic', '/v1/data'],
        ['https://user:secret@rpi.local.example.org:8787/remote.php/dav/files/data.json#frag', '/remote.php/dav/files/data.json'],
        ['https://rpi local.example.org:8787/v1/data', '/v1/data'],
        ['http://[fd00::1]:8787/v1/data', '/v1/data'],
        ['https://rpi.local.example.org:8787', undefined],
        ['/v1/data', '/v1/data'],
        ['https:/h.example.org/x', '/x'],
        ['https:\\\\h.example.org\\x', '\\x'],
        ['  HTTPS:///h.example.org/x?token=synthetic', '/x'],
        [undefined, undefined],
    ])('keeps only the path of %s for a sync log, in every JS runtime', (url, expected) => {
        expect(syncUrlPathForLog(url)).toBe(expected);
    });

    it.each(['https://rpi.local.example.org:8787/v1/data', 'https:/rpi.local.example.org:8787/v1/data'])(
        'writes the host-free sync path of %s readable into the diagnostics line', (url) => {
            const entry = buildDiagnosticsErrorEntry(new Error('boom'), { scope: 'sync', url: syncUrlPathForLog(url) });
            expect(entry.context?.url).toBe('/v1/data');
            expect(JSON.stringify(entry)).not.toContain('example.org');
        });

    it('marks the retry backoff locally and reports the error when the remote write fails', async () => {
        const { harness, hooks, notifier, run } = createHarness({
            remote: createData([createTask('t-remote', 'Remote task')]),
            io: {
                writeRemote: vi.fn(async () => {
                    throw new Error('boom');
                }),
            },
        });

        const result = await run();

        expect(result.success).toBe(false);
        expect(result.error).toContain('[cloud] boom');
        expect(result.error).toContain('(log: /tmp/sync-error.log)');
        expect(harness.persisted.settings.pendingRemoteWriteAt).toBeDefined();
        expect(harness.persisted.settings.pendingRemoteWriteRetryAt).toBeDefined();
        expect(harness.persisted.settings.pendingRemoteWriteAttempts).toBe(1);
        expect(notifier.logSyncError).toHaveBeenCalledWith(expect.any(Error), expect.objectContaining({ backend: 'cloud' }));
        expect(hooks.finalizeErrorStatus).toHaveBeenCalledWith(expect.objectContaining({
            message: result.error,
            history: expect.arrayContaining([expect.objectContaining({ status: 'error' })]),
        }));
    });

    it('skips the cycle while the pending-remote-write backoff is active and surfaces the deferred write', async () => {
        const retryAt = new Date(Date.now() + 60_000).toISOString();
        const local = createData([createTask('t-local', 'Local task')], {
            pendingRemoteWriteAt: STAMP,
            pendingRemoteWriteRetryAt: retryAt,
            pendingRemoteWriteAttempts: 2,
            lastSyncStatus: 'error',
            lastSyncError: 'Remote write failed. Retrying in the background.',
        });
        const { io, run } = createHarness({ local });

        const result = await run();

        expect(result).toMatchObject({
            success: true,
            skipped: 'pendingRemoteWriteBackoff',
            remoteWriteDeferred: true,
            error: 'Remote write failed. Retrying in the background.',
        });
        expect(io.readRemote).not.toHaveBeenCalled();
    });

    it('retries inherited pending work immediately on the first durable post-activation cycle', async () => {
        const retryAt = '2999-01-01T00:00:00.000Z';
        const local = createData([createTask('t-local', 'Local task')], {
            pendingRemoteWriteAt: STAMP,
            pendingRemoteWriteRetryAt: retryAt,
            pendingRemoteWriteAttempts: 2,
            lastSyncStatus: 'error',
            lastSyncError: 'Previous backend write failed.',
        });
        const { harness, io, run } = createHarness({
            local,
            remote: createData([createTask('t-remote', 'Remote task')]),
            ignorePendingRemoteWriteBackoff: true,
        });

        const result = await run();

        expect(result).toMatchObject({ success: true });
        expect(result.skipped).toBeUndefined();
        expect(io.readRemote).toHaveBeenCalledTimes(1);
        expect(io.writeRemote).toHaveBeenCalledTimes(1);
        expect(harness.persisted.settings.pendingRemoteWriteAt).toBeUndefined();
        expect(harness.persisted.settings.pendingRemoteWriteRetryAt).toBeUndefined();
        expect(harness.persisted.settings.pendingRemoteWriteAttempts).toBeUndefined();
    });

    it('surfaces a deferred remote write on a completed merge without failing the run', async () => {
        const { run } = createHarness({
            performSyncCycle: async (io) => {
                const result = await performSyncCycle(io);
                if (result.status === 'skipped') return result;
                return {
                    ...result,
                    data: {
                        ...result.data,
                        settings: {
                            ...result.data.settings,
                            pendingRemoteWriteRetryAt: new Date(NOW.getTime() + 30_000).toISOString(),
                            pendingRemoteWriteAttempts: 1,
                            lastSyncStatus: 'error',
                            lastSyncError: 'Remote write failed. Retrying in the background.',
                        },
                    },
                };
            },
        });

        const result = await run();

        expect(result).toMatchObject({
            success: true,
            remoteWriteDeferred: true,
            error: 'Remote write failed. Retrying in the background.',
        });
    });

    it('leaves remoteWriteDeferred falsy on a clean successful run', async () => {
        const { run } = createHarness({
            remote: createData([createTask('t-remote', 'Remote task')]),
        });

        const result = await run();

        expect(result.success).toBe(true);
        expect(result.remoteWriteDeferred).toBeFalsy();
        expect(result.attachmentWriteDeferred).toBeFalsy();
    });

    it('reports durable attachment work without hiding synced task and project data or queuing retries', async () => {
        const task = createTask('t-attachment-deferred', 'Task data still syncs');
        task.attachments = [{
            id: 'attachment-deferred',
            kind: 'file',
            title: 'notes.txt',
            uri: '/local/notes.txt',
            cloudKey: 'attachments/notes.txt',
            fileHash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            contentRev: 1,
            contentMtimeMs: 1000,
            contentSize: 10,
            localStatus: 'available',
            createdAt: STAMP,
            updatedAt: STAMP,
        }];
        const local = createData([task]);
        local.projects = [{
            id: 'p-attachment-deferred',
            title: 'Project data still syncs',
            status: 'active',
            color: '#3b82f6',
            order: 0,
            tagIds: [],
            createdAt: STAMP,
            updatedAt: STAMP,
        } satisfies Project];
        let attachmentPass = 0;
        const syncAttachments = vi.fn(async (data: AppData) => {
            attachmentPass += 1;
            if (attachmentPass === 1) return data;
            const next = cloneAppData(data);
            const attachment = next.tasks[0]?.attachments?.[0];
            if (attachment) {
                attachment.pendingContentUpload = true;
                attachment.localStatus = 'missing';
            }
            return next;
        });
        const { harness, hooks, run } = createHarness({
            local,
            remote: null,
            io: { syncAttachments },
        });

        const result = await run();

        expect(result.success).toBe(true);
        expect(result.attachmentWriteDeferred).toBe(true);
        expect(syncAttachments).toHaveBeenCalledTimes(2);
        expect(harness.remote?.tasks[0]?.title).toBe('Task data still syncs');
        expect(harness.remote?.projects[0]?.title).toBe('Project data still syncs');
        expect(harness.persisted.tasks[0]?.attachments?.[0]).toMatchObject({
            pendingContentUpload: true,
            localStatus: 'missing',
        });
        expect(hooks.requestFollowUp).not.toHaveBeenCalled();
        expect(hooks.requestFollowUpAfter).not.toHaveBeenCalled();
    });

    it('never reports success when an attachment pass stopped the File Sync write', async () => {
        const task = createTask('t-oversized-file', 'Oversized attachment');
        task.attachments = [{
            id: 'attachment-oversized-file',
            kind: 'file',
            title: 'archive.zip',
            uri: '/local/archive.zip',
            cloudKey: 'attachments/archive.old.zip',
            fileHash: 'ab'.repeat(32),
            contentRev: 4,
            contentMtimeMs: 1000,
            contentSize: 42,
            pendingContentUpload: true,
            localStatus: 'available',
            createdAt: STAMP,
            updatedAt: STAMP,
        }];
        const local = createData([task]);
        const syncAttachments = vi.fn(async () => {
            throw new AttachmentUploadTooLargeError(101, 100);
        });
        const { harness, hooks, io, run } = createHarness({
            local,
            remote: cloneAppData(local),
            backend: 'file',
            io: { syncAttachments },
        });

        const result = await run();

        expect(result).toMatchObject({
            success: false,
            error: expect.stringContaining('Attachment exceeds the 100 byte buffered upload limit'),
        });
        expect(harness.persisted.tasks[0]?.attachments?.[0]).toEqual(local.tasks[0]?.attachments?.[0]);
        expect(harness.remote?.tasks[0]?.attachments?.[0]).toEqual(local.tasks[0]?.attachments?.[0]);
        expect(io.writeRemote).not.toHaveBeenCalled();
        expect(hooks.requestFollowUp).not.toHaveBeenCalled();
        expect(hooks.requestFollowUpAfter).not.toHaveBeenCalled();
        expect(hooks.finalizeErrorStatus).toHaveBeenCalledTimes(1);
    });


    it('ends the cycle when an attachment pass refuses a partly encrypted location, and writes nothing remotely', async () => {
        const task = createTask('t-partly', 'Pending upload');
        task.attachments = [{
            id: 'attachment-partly',
            kind: 'file',
            title: 'notes.txt',
            uri: '/local/notes.txt',
            localStatus: 'available',
            createdAt: STAMP,
            updatedAt: STAMP,
        }];
        const local = createData([task]);
        const syncAttachments = vi.fn(async () => {
            throw new SyncEncryptionPartlyEncryptedError();
        });
        const { io, run } = createHarness({
            local,
            remote: cloneAppData(local),
            backend: 'webdav',
            io: { syncAttachments },
        });

        const result = await run();

        expect(result.success).toBe(false);
        expect(String(result.error)).toContain('partly encrypted');
        expect(result.hadAttachmentWarning).toBeUndefined();
        expect(io.writeRemote).not.toHaveBeenCalled();
    });
    it('fails a File Sync activation probe actionably when an attachment exceeds the buffered cap', async () => {
        const task = createTask('t-oversized-activation', 'Oversized activation attachment');
        task.attachments = [{
            id: 'attachment-oversized-activation',
            kind: 'file',
            title: 'archive.zip',
            uri: '/local/archive.zip',
            localStatus: 'available',
            createdAt: STAMP,
            updatedAt: STAMP,
        }];
        const syncAttachments = vi.fn(async () => {
            throw new AttachmentUploadTooLargeError(101, 100);
        });
        const { harness, hooks, io, storage, run } = createHarness({
            local: createData([task]),
            remote: null,
            backend: 'file',
            activationProbe: true,
            io: { syncAttachments },
        });

        const result = await run();

        expect(result).toEqual({
            success: false,
            fileAttachmentUploadBlocked: 'too-large',
        });
        expect(io.writeRemote).not.toHaveBeenCalled();
        expect(storage.persistLocal).not.toHaveBeenCalled();
        expect(harness.persisted.tasks[0]?.attachments?.[0]).toEqual(task.attachments[0]);
        expect(hooks.requestFollowUp).not.toHaveBeenCalled();
        expect(hooks.requestFollowUpAfter).not.toHaveBeenCalled();
        expect(hooks.finalizeErrorStatus).not.toHaveBeenCalled();
    });

    it('aborts to a requeued skip when local data changes mid-cycle', async () => {
        const staleEvents: unknown[] = [];
        const { harness, hooks, io, run } = createHarness({
            remote: createData([createTask('t-remote', 'Remote task')]),
            hooks: {
                onStaleSnapshot: (details) => staleEvents.push(details),
            },
        });

        vi.mocked(io.readRemote).mockImplementation(async () => {
            harness.lastDataChangeAt += 1;
            return cloneAppData(harness.remote!);
        });

        const result = await run();

        expect(result).toMatchObject({ success: true, skipped: 'requeued' });
        expect(hooks.requestFollowUp).toHaveBeenCalled();
        expect(staleEvents.length).toBeGreaterThan(0);
        expect(harness.diagnosticEvents).toContainEqual(expect.objectContaining({
            event: 'follow-up-requested', followUpReason: 'stale-local',
        }));
    });

    it('does not silently drop a local write that lands during the first local read (#910)', async () => {


        const local = createData([createTask('t-recurring', 'Recurring task')]);
        let raceMidRead: () => void = () => {
            throw new Error('Harness mutation was not initialized');
        };
        const { harness, hooks, run } = createHarness({
            local,
            remote: createData([createTask('t-remote', 'Remote task')]),
            storage: {
                readPersistedLocal: vi.fn(async () => {
                    raceMidRead();
                    return cloneAppData(harness.persisted);
                }),
            },
        });
        let raced = false;
        raceMidRead = () => {
            if (raced) return;
            raced = true;
            harness.inMemory.tasks[0] = {
                ...harness.inMemory.tasks[0],
                status: 'done',
                completedAt: '2026-07-13T10:00:01.000Z',
                updatedAt: '2026-07-13T10:00:01.000Z',
            };
            harness.inMemory.tasks.push(createTask('t-recurring-next', 'Recurring task'));
            harness.lastDataChangeAt += 1;
        };

        const result = await run();

        expect(result.success).toBe(true);


        expect(harness.persisted.tasks.find((task) => task.id === 't-recurring')?.status).toBe('done');
        expect(harness.persisted.tasks.some((task) => task.id === 't-recurring-next')).toBe(true);
        expect(hooks.finalizeSuccess).toHaveBeenCalledWith(
            expect.objectContaining({
                tasks: expect.arrayContaining([
                    expect.objectContaining({ id: 't-recurring-next' }),
                ]),
            }),
            expect.anything(),
        );
    });

    it('publishes the committed save, then requeues before uploading, when an ungated edit lands during persistence', async () => {
        const local = createData([createTask('t-local', 'Before sync')]);
        let raceMidPersist: () => void = () => {
            throw new Error('Harness mutation was not initialized');
        };
        const applyDataToStore = vi.fn((data: AppData) => {
            harness.inMemory = cloneAppData(data);
        });
        const { harness, hooks, io, run } = createHarness({
            local,
            remote: createData([createTask('t-remote', 'Remote task')]),
            hooks: {
                onStaleSnapshot: vi.fn(),
            },
            storage: {
                persistLocal: vi.fn(async (data: AppData) => {
                    harness.persisted = cloneAppData(data);
                    raceMidPersist();
                }),
                applyDataToStore,
            },
        });
        let raced = false;
        raceMidPersist = () => {
            if (raced) return;
            raced = true;
            harness.inMemory.tasks[0] = {
                ...harness.inMemory.tasks[0],
                title: 'Edited while saving',
                updatedAt: '2026-07-13T10:00:01.000Z',
            };
            harness.lastDataChangeAt += 1;
        };

        const result = await run();

        expect(result).toMatchObject({ success: true, skipped: 'requeued' });

        expect(applyDataToStore).toHaveBeenCalledWith(harness.persisted);
        expect(harness.inMemory).toEqual(harness.persisted);
        expect(io.writeRemote).not.toHaveBeenCalled();
        expect(hooks.requestFollowUp).toHaveBeenCalled();
        expect(hooks.onStaleSnapshot).toHaveBeenCalled();
    });

    it('traces each store publish and logs every local save\'s gate wait on the one published line', async () => {
        const applyDataToStore = vi.fn((data: AppData) => {
            harness.inMemory = cloneAppData(data);
        });
        const { harness, io, run } = createHarness({
            local: createData([createTask('t-local', 'Local task')]),
            remote: createData([createTask('t-remote', 'Remote task')]),
            storage: { applyDataToStore },
        });
        const sections: string[] = [];
        const traced = globalThis as { __mindwtrTraceSection?: (name: string) => void };
        traced.__mindwtrTraceSection = (name) => { if (name) sections.push(name); };

        let release!: () => void;
        const held = runStoreCommand(() => new Promise<void>((resolve) => { release = resolve; }));
        vi.mocked(io.readRemote).mockImplementationOnce(async () => {

            setTimeout(() => { vi.setSystemTime(Date.now() + 40); release(); }, 5);
            return cloneAppData(harness.remote!);
        });
        try {
            expect((await run()).success).toBe(true);
        } finally {
            delete traced.__mindwtrTraceSection;
            await held;
        }
        const saves = applyDataToStore.mock.calls.length;
        expect(saves).toBeGreaterThanOrEqual(2);
        expect(sections.filter((name) => name === 'sync:storePublish')).toHaveLength(saves);
        const lines = harness.infos.filter((entry) => entry.message === 'Sync save published to the store');
        expect(lines).toHaveLength(1);
        const waits = String(lines[0].extra?.gateWaitMs).split(',').map(Number);
        expect(waits).toHaveLength(saves);
        expect(waits[0]).toBeGreaterThanOrEqual(40);
        expect(lines[0].extra).toMatchObject({ step: 'write-local', releaseCheck: 'v1.3.7/sync-write-gate' });
    });

    it('gives the same documents in slices on a host that binds sliceYield, and never yields on one that does not (D9b change 3)', async () => {
        const many = (prefix: string, title: string, count: number) => Array.from({ length: count }, (_, index) => createTask(`${prefix}-${index}`, `${title} ${index}`));
        const cycle = async (bindSlices: boolean, count = 300) => {
            const bundle = createHarness({
                local: createData([...many('shared', 'Local', count), ...many('local', 'Only local', count)]),
                remote: createData([...many('shared', 'Remote', count), ...many('remote', 'Only remote', count)]),
            });
            let yields = 0;
            const sliceYield = vi.fn(async () => { yields += 1; });
            if (bindSlices) bundle.notifier.sliceYield = sliceYield;

            const yieldToUi = vi.fn(async () => undefined);
            if (!bindSlices) bundle.notifier.yieldToUi = yieldToUi;

            let clock = 0;
            const now = vi.spyOn(performance, 'now').mockImplementation(() => (clock += 10));
            try {
                expect((await bundle.run()).success).toBe(true);
            } finally {
                now.mockRestore();
            }
            return { persisted: bundle.harness.persisted, remote: bundle.harness.remote, yields, uiYields: yieldToUi.mock.calls.length };
        };
        const atOnce = await cycle(false);
        const sliced = await cycle(true);
        expect(atOnce.yields).toBe(0);

        expect(atOnce.uiYields).toBe((await cycle(false, 3)).uiYields);
        expect(sliced.yields).toBeGreaterThan(10);
        expect(sliced.persisted).toEqual(atOnce.persisted);
        expect(sliced.remote).toEqual(atOnce.remote);
    });

    it.each([
        ['a saved', 'merged'],
        ['an attachment-prepared', 'merged-presynced'],
    ] as const)('merges %s copy that differs from memory in slices, with the same documents as at once (#853)', async (source, reconcile) => {
        const count = 300;
        const at = (minute: number) => `2026-07-12T10:${String(minute).padStart(2, '0')}:00.000Z`;
        const tasks = (title: string, rev: number, updatedAt: string, deletedAt?: string) => Array.from({ length: count }, (_, index) => ({
            ...createTask(`t-${index}`, `${title} ${index}`), rev, revBy: title, updatedAt, ...(index % 3 === 0 && deletedAt ? { deletedAt } : {}),
        }));
        const other = () => createData([...tasks('saved', 2, at(2)), createTask('t-saved-only', 'Saved only')]);
        const cycle = async (bindSlices: boolean) => {
            const bundle = createHarness({
                local: createData(tasks('memory', 3, at(3), at(3))),
                remote: createData(tasks('remote', 1, at(1))),
                ...(source === 'a saved'
                    ? { storage: { readPersistedLocal: vi.fn(async () => other()) } }
                    : { policy: { preSyncAttachmentsBeforeFastCheck: true }, io: { syncAttachments: vi.fn(async (_data: AppData, helpers: SyncRunAttachmentHelpers) => (helpers.phase === 'prepare' ? other() : false)) } }),
            });
            const sections: string[] = [];
            const trace = (globalThis as { __mindwtrTraceSection?: (name: string) => void });
            trace.__mindwtrTraceSection = (name) => { if (name) sections.push(name); };
            if (bindSlices) bundle.notifier.sliceYield = async () => { sections.push('yield'); };
            let clock = 0;
            const now = vi.spyOn(performance, 'now').mockImplementation(() => (clock += 10));
            try {
                expect((await bundle.run()).success).toBe(true);
            } finally {
                now.mockRestore();
                delete trace.__mindwtrTraceSection;
            }
            const merge = sections.slice(sections.indexOf('sync:reconcileMerge'), sections.lastIndexOf('sync:reconcileMerge') + 1);
            return { bundle, merge, persisted: bundle.harness.persisted, remote: bundle.harness.remote };
        };
        const atOnce = await cycle(false);
        const sliced = await cycle(true);

        expect(atOnce.merge).toEqual(['sync:reconcileMerge']);
        expect(sliced.merge.filter((name) => name === 'yield').length).toBeGreaterThan(10);
        expect(sliced.bundle.harness.infos).toContainEqual({ message: 'Sync local reconcile', extra: expect.objectContaining({
            reconcile, sliced: 'true', releaseCheck: 'v1.4.1/sliced-reconcile-merge',
        }) });
        expect(atOnce.bundle.harness.infos.find((info) => info.extra?.reconcile === reconcile)?.extra).not.toHaveProperty('releaseCheck');
        expect(sliced.persisted).toEqual(atOnce.persisted);
        expect(sliced.remote).toEqual(atOnce.remote);
        expect(sliced.persisted.tasks.find((task) => task.id === 't-0')).toMatchObject({ title: 'memory 0', rev: 3, deletedAt: at(3) });
        expect(sliced.persisted.tasks.find((task) => task.id === 't-1')).toMatchObject({ title: 'memory 1', rev: 3 });
        expect(sliced.persisted.tasks.some((task) => task.id === 't-saved-only')).toBe(true);

        const { bundle } = sliced;
        bundle.harness.inMemory = cloneAppData(bundle.harness.persisted);
        bundle.storage.readPersistedLocal = vi.fn(async () => cloneAppData(bundle.harness.persisted));
        bundle.io.syncAttachments = vi.fn(async () => false);
        const writes = vi.mocked(bundle.io.writeRemote).mock.calls.length;
        expect((await bundle.run()).success).toBe(true);
        expect(vi.mocked(bundle.io.writeRemote).mock.calls.length).toBe(writes);
    });

    it('prepares each save\'s rows and store publish in slices before the gate, and never yields from the gate through the publish (D9b W6)', async () => {
        const bundle = createHarness({ remote: createData([createTask('t-local', 'Local task'), createTask('t-remote', 'Remote task')]) });

        const gateHeld = () => Promise.race([
            runStoreCommand(async () => false),
            new Promise<boolean>((resolve) => { setTimeout(() => resolve(true), 0); }),
        ]);
        const yieldsInGate: boolean[] = [];
        bundle.notifier.sliceYield = async () => { yieldsInGate.push(await gateHeld()); };
        const prepared: unknown[] = [];
        const order = bundle.harness.callOrder;
        bundle.storage.prepareLocalSave = vi.fn((data: AppData) => (function* () { order.push('prepareSave'); yield; yield; return void data; })());
        bundle.storage.prepareStorePublish = vi.fn((data: AppData) => (function* () {
            order.push('preparePublish');
            yield;
            const publish = { data, against: [], update: {} };
            prepared.push(publish);
            return publish;
        })());
        bundle.storage.applyDataToStore = vi.fn((data: AppData) => { bundle.harness.inMemory = cloneAppData(data); return true; });
        let clock = 0;
        const now = vi.spyOn(performance, 'now').mockImplementation(() => (clock += 10));
        try {
            expect((await bundle.run()).success).toBe(true);
        } finally {
            now.mockRestore();
        }

        const saves = vi.mocked(bundle.storage.persistLocal).mock.calls.length;
        expect(saves).toBeGreaterThanOrEqual(1);

        expect(order.filter((step) => ['prepareSave', 'preparePublish', 'persistLocal'].includes(step)))
            .toEqual(Array.from({ length: saves }, () => ['prepareSave', 'preparePublish', 'persistLocal']).flat());
        expect(vi.mocked(bundle.storage.applyDataToStore!).mock.calls.map((call) => call[1])).toEqual(prepared);
        expect(yieldsInGate.length).toBeGreaterThanOrEqual(3 * saves);
        expect(yieldsInGate.every((held) => !held)).toBe(true);
    });

    it('hands every attachment phase of one cycle the same transfer admission, and a new cycle a new one (D9b W7)', async () => {
        const seen: unknown[] = [];
        const syncAttachments = vi.fn(async (_data: AppData, helpers: { transferAdmission?: unknown; phase?: string }) => {
            seen.push(helpers.transferAdmission);
            return null;
        });
        const first = createHarness({ remote: createData([createTask('t-remote', 'Remote task')]), io: { syncAttachments } });
        await first.run();
        expect(seen.length).toBeGreaterThanOrEqual(2);
        expect(seen[0]).toBeDefined();
        expect(seen.every((admission) => admission === seen[0])).toBe(true);
        const count = seen.length;
        const second = createHarness({ remote: createData([createTask('t-remote', 'Remote task')]), io: { syncAttachments } });
        await second.run();
        expect(seen[count]).toBeDefined();
        expect(seen[count]).not.toBe(seen[0]);
    });

    it('accepts a covered snapshot instead of aborting when the platform hook approves it', async () => {
        const { harness, hooks, io, run } = createHarness({
            remote: createData([createTask('t-remote', 'Remote task')]),
            hooks: {
                acceptCoveredSnapshot: vi.fn(() => true),
            },
        });
        vi.mocked(io.readRemote).mockImplementation(async () => {
            harness.lastDataChangeAt += 1;
            return cloneAppData(harness.remote!);
        });

        const result = await run();

        expect(result.success).toBe(true);
        expect(result.skipped).toBeUndefined();
        expect(hooks.acceptCoveredSnapshot).toHaveBeenCalled();
    });

    it('runs the attachment pre-sync before the fast-check only under the mobile ordering policy', async () => {
        const syncAttachments = vi.fn(async () => false);
        const desktop = createHarness({
            fastSyncScope: 'scope-1',
            io: { syncAttachments },
        });
        await desktop.run();
        const callsAfterFirstMerge = syncAttachments.mock.calls.length;
        await desktop.run();

        expect(syncAttachments.mock.calls.length).toBe(callsAfterFirstMerge);

        const mobileAttachments = vi.fn(async () => false);
        const mobile = createHarness({
            fastSyncScope: 'scope-1',
            policy: { preSyncAttachmentsBeforeFastCheck: true },
            io: { syncAttachments: mobileAttachments },
        });
        await mobile.run();
        const mobileCalls = mobileAttachments.mock.calls.length;
        const second = await mobile.run();
        expect(second.skipped).toBe('unchanged');

        expect(mobileAttachments.mock.calls.length).toBeGreaterThan(mobileCalls);
    });

    it('preserves an oversized File attachment block when mobile pre-sync is followed by an unchanged fast skip', async () => {
        let attachmentIsOversized = false;
        const syncAttachments = vi.fn(async () => {
            if (attachmentIsOversized) {
                throw new AttachmentUploadTooLargeError(101, 100);
            }
            return false;
        });
        const { hooks, run } = createHarness({
            backend: 'file',
            fastSyncScope: 'scope-file-oversized-fast-skip',
            policy: { preSyncAttachmentsBeforeFastCheck: true },
            io: { syncAttachments },
        });
        expect((await run()).skipped).toBeUndefined();

        attachmentIsOversized = true;
        const result = await run();

        expect(result).toMatchObject({
            success: true,
            skipped: 'unchanged',
            fileAttachmentUploadBlocked: 'too-large',
        });
        expect(hooks.requestFollowUp).not.toHaveBeenCalled();
        expect(hooks.requestFollowUpAfter).not.toHaveBeenCalled();
        expect(hooks.finalizeErrorStatus).not.toHaveBeenCalled();
    });

    it('persists attachment pre-sync mutations when the cycle aborts before writing locally', async () => {
        const local = createData([createTask('t-local', 'Local task')]);
        const mutated = createData([createTask('t-local', 'Local task'), createTask('t-presync', 'Uploaded attachment task')]);
        const { harness, run } = createHarness({
            local,
            remote: createData([createTask('t-remote', 'Remote task')]),
            policy: { preSyncAttachmentsBeforeFastCheck: true },
            io: {
                syncAttachments: vi.fn(async () => cloneAppData(mutated)),
                readRemote: vi.fn(async () => {
                    harness.lastDataChangeAt += 1;
                    return cloneAppData(harness.remote!);
                }),
            },
        });

        const result = await run();

        expect(result).toMatchObject({ success: true, skipped: 'requeued' });
        expect(harness.persisted.tasks.map((task) => task.id)).toContain('t-presync');
    });

    it('continues with a warning when the attachment pre-sync fails', async () => {
        const { harness, run } = createHarness({
            remote: createData([createTask('t-remote', 'Remote task')]),
            io: {
                syncAttachments: vi.fn(async () => {
                    throw new Error('upload failed');
                }),
            },

            hooks: {
                shouldRunAttachmentPhase: vi.fn(async (_data, phase) => phase === 'prepare'),
            },
        });

        const result = await run();

        expect(result.success).toBe(true);
        expect(result.hadAttachmentWarning).toBe(true);
        expect(harness.warnings.some((warning) => warning.message === 'Attachment pre-sync warning')).toBe(true);
    });

    it('rethrows attachment pre-sync errors when the cycle was aborted', async () => {
        const { run } = createHarness({
            remote: createData([createTask('t-remote', 'Remote task')]),
            io: {
                syncAttachments: vi.fn(async () => {
                    throw new Error('aborted mid-upload');
                }),
            },
            hooks: {
                isCycleAborted: () => true,
                shouldRunAttachmentPhase: vi.fn(async (_data, phase) => phase === 'prepare'),
            },
        });

        const result = await run();

        expect(result.success).toBe(false);
        expect(result.error).toContain('aborted mid-upload');
    });

    it('persists post-merge attachment mutations and skips fast-state recording', async () => {
        const { harness, run } = createHarness({
            fastSyncScope: 'scope-1',
            remote: createData([createTask('t-remote', 'Remote task')]),
            io: {
                syncAttachments: vi.fn(async (data: AppData) => {
                    data.tasks.push(createTask('t-downloaded', 'Downloaded attachment task'));
                    return true;
                }),
            },
            hooks: {
                shouldRunAttachmentPhase: vi.fn(async (_data, phase) => phase === 'post-merge'),
            },
        });

        const result = await run();

        expect(result.success).toBe(true);
        expect(harness.persisted.tasks.map((task) => task.id)).toContain('t-downloaded');
        expect(harness.fastStates.size).toBe(0);
        expect(harness.diagnostics).toContain('attachment-sync-applied');
    });

    it('applies the platform post-merge attachment error policy', async () => {
        const failingIo = {
            syncAttachments: vi.fn(async () => {
                throw new Error('download failed');
            }),
        };
        const postMergeOnly = {
            shouldRunAttachmentPhase: vi.fn(async (_data: AppData, phase: string) => phase === 'post-merge'),
        };

        const warn = createHarness({
            remote: createData([createTask('t-remote', 'Remote task')]),
            io: failingIo,
            hooks: postMergeOnly,
            policy: { postMergeAttachmentErrorPolicy: 'warn' },
        });
        const warnResult = await warn.run();
        expect(warnResult.success).toBe(true);
        expect(warnResult.hadAttachmentWarning).toBe(true);
        expect(warn.harness.warnings.some((warning) => warning.message === 'Attachment sync warning')).toBe(true);

        const fail = createHarness({
            remote: createData([createTask('t-remote', 'Remote task')]),
            io: failingIo,
            hooks: postMergeOnly,
            policy: { postMergeAttachmentErrorPolicy: 'fail' },
        });
        const failResult = await fail.run();
        expect(failResult.success).toBe(false);
        expect(failResult.error).toContain('download failed');
    });

    it.each([
        ['prepare', false, false], ['post-merge', false, false],
        ['post-merge', true, false], ['post-merge', false, true],
    ] as const)('holds a file over the limit in the real bounded Cloud %s pass and publishes the rest, except in a move (activation=%s, late winner=%s)', async (phase, activationProbe, lateWinner) => {
        const memory = createMemoryFileSystem();
        const { log, lines } = createRecordingLog();
        const files = createMobileAttachmentFiles({
            fs: memory.fs, storage: createMemoryStorage().storage,
            getSecureConfigValue: async () => null, log, core: { isSandboxMode: () => false },
        });
        const installer = {} as never;
        const common = createMobileAttachmentCommon({
            fs: memory.fs, files, installer, crypto: {} as never,
            encryption: { logSyncEncryptionEvent: async () => undefined, getSyncEncryptionStatus: async () => ({ state: 'off' }) },
            installerMayBeMissing: () => false, timersPaused: () => true,
            uploads: { createUploadTask: () => null },
        });
        const cloudPutFile = vi.fn(async () => undefined);
        const backends = createMobileAttachmentBackends({
            fs: memory.fs, files, common, installer, log, maxCloudBufferedUploadBytes: 4,
            core: { cloudPutFile, cloudAttachmentExists: async () => true },
        });
        const uri = `${MANAGED}bounded.txt`;
        memory.put(uri, new Uint8Array(5));
        const local = createData([{
            ...createTask('t-local', 'Local task'),
            attachments: [{
                id: 'bounded', kind: 'file', title: 'private filename.txt', uri,
                size: 1, localStatus: 'available', createdAt: STAMP, updatedAt: STAMP,
                ...(lateWinner
                    ? { cloudKey: 'attachments/bounded.txt', fileHash: 'a'.repeat(64), contentSize: 1, contentMtimeMs: 0 }
                    : phase === 'prepare' ? { pendingContentUpload: true } : {}),
            }],
        }]);
        const before = cloneAppData(local);
        const remote = lateWinner ? cloneAppData(local) : createData([createTask('t-remote', 'Remote task')]);
        const syncAttachments = vi.fn(async (data: AppData, helpers: SyncRunAttachmentHelpers) => {
            if (helpers.phase !== phase) return false;
            return backends.syncCloudAttachments(data, { url: 'https://cloud.example/v1/data', token: 'synthetic' },
                'https://cloud.example/v1', { phase: helpers.phase, activationProbe: helpers.activationProbe });
        });
        const bundle = createHarness({
            backend: 'cloud', local, remote, activationProbe,
            io: { syncAttachments },
            hooks: { shouldRunAttachmentPhase: vi.fn(async (_data, selected) => selected === phase) },
            policy: { postMergeAttachmentErrorPolicy: 'warn' },
        });
        const writesAtRefusal: number[] = [];
        const warn = log.warn;
        vi.spyOn(log, 'warn').mockImplementation((message, context) => {
            if (context?.extra?.releaseCheck === 'v1.3.5/cloud-host-upload-limit') {
                writesAtRefusal.push(bundle.harness.callOrder.filter((call) => call === 'writeRemote').length);
            }
            warn(message, context);
        });

        const result = await bundle.run();

        expect(result.success).toBe(!activationProbe);
        if (activationProbe) expect(result.error).toContain('Cloud attachment upload cannot be admitted by this host transport');
        expect(result.fileAttachmentUploadBlocked).toBeUndefined();
        expect(result.hadAttachmentWarning).not.toBe(true);
        expect(bundle.harness.warnings.some((warning) => (
            warning.message === 'Attachment pre-sync warning' || warning.message === 'Attachment sync warning'
        ))).toBe(false);


        expect(writesAtRefusal).toEqual(activationProbe ? [0] : []);
        expect(bundle.io.writeRemote).toHaveBeenCalledTimes(activationProbe ? 0 : 1);
        expect(bundle.hooks.finalizeSuccess).toHaveBeenCalledTimes(activationProbe ? 0 : 1);
        if (activationProbe) {
            expect(bundle.harness.remote).toEqual(remote);
        } else {
            const sent = bundle.harness.remote!.tasks;
            expect(sent.map((task) => task.id).sort()).toEqual(lateWinner ? ['t-local'] : ['t-local', 't-remote']);
            expect((sent.find((task) => task.id === 't-local')!.attachments ?? []).map((row) => [row.id, row.cloudKey, row.deletedAt]))
                .toEqual(lateWinner ? [['bounded', 'attachments/bounded.txt', undefined]] : []);
            expect(getAttachmentUploadNoteKey(before.tasks[0].attachments![0])).toBe('attachments.fileTooLarge');
        }
        expect(local).toEqual(before);
        expect(bundle.harness.persisted.tasks.find((task) => task.id === 't-local')?.attachments).toEqual(before.tasks[0].attachments);
        expect(cloudPutFile).not.toHaveBeenCalled();
        expect(memory.read(uri)).toEqual(new Uint8Array(5));
        expect(memory.calls.filter((call) => /^(readBytes|copy|sha256) /.test(call))).toEqual([]);
        expect(lines.filter((line) => line.extra?.releaseCheck === 'v1.3.5/cloud-host-upload-limit')).toEqual(activationProbe ? [{
            level: 'warn', message: 'Cloud host upload admission refused',
            extra: { releaseCheck: 'v1.3.5/cloud-host-upload-limit', operation: 'upload', outcome: 'refused' },
        }] : []);
    });

    it.each([
        ['prepare presence', false], ['prepare presence', true],
    ] as const)('fails the real Cloud %s host response under warning policy (throwing diagnostic=%s)', async (site, throwingDiagnostic) => {
        const failure = Object.assign(new TypeError('Response exceeds the 8 byte download limit'), {
            code: 'response-too-large', limitBytes: 8,
        });
        const memory = createMemoryFileSystem();
        const { log, lines } = createRecordingLog();
        const files = createMobileAttachmentFiles({
            fs: memory.fs, storage: createMemoryStorage().storage,
            getSecureConfigValue: async () => null, log, core: { isSandboxMode: () => false },
        });
        const installer = {} as never;
        const common = createMobileAttachmentCommon({
            fs: memory.fs, files, installer, crypto: {} as never,
            encryption: { logSyncEncryptionEvent: async () => undefined, getSyncEncryptionStatus: async () => ({ state: 'off' }) },
            installerMayBeMissing: () => false, timersPaused: () => true, uploads: { createUploadTask: () => null },
        });
        const fetcher = vi.fn(async (): Promise<Response> => { throw failure; });
        const cloudGetFile = vi.fn(async (): Promise<ArrayBuffer> => { throw failure; });
        const cloudPutFile = vi.fn(async () => undefined);
        const backends = createMobileAttachmentBackends({
            fs: memory.fs, files, common, installer, log,
            core: {
                cloudGetFile, cloudPutFile,
                cloudAttachmentExists: site === 'prepare presence'
                    ? (url, options) => cloudAttachmentExists(url, { ...options, fetcher })
                    : async () => true,
            },
        });
        const uri = `${MANAGED}response.txt`;
        const source = new Uint8Array([1, 2, 3, 4]);
        const activationProbe = site === 'activation candidate';
        if (!activationProbe) memory.put(uri, source);
        const local = createData([{
            ...createTask('t-local', 'Local task'),
            attachments: [{
                id: 'response', kind: 'file', title: 'private filename.txt', uri: activationProbe ? '' : uri,
                cloudKey: 'attachments/response.txt', fileHash: 'a'.repeat(64), contentSize: 1, contentMtimeMs: 0,
                localStatus: activationProbe ? 'missing' : 'available', createdAt: STAMP, updatedAt: STAMP,
            }],
        }]);
        const before = cloneAppData(local);
        const phase = site === 'prepare presence' ? 'prepare' : 'post-merge';
        const syncAttachments = vi.fn(async (data: AppData, helpers: SyncRunAttachmentHelpers) => backends.syncCloudAttachments(
            data, { url: 'https://cloud.example/v1/data', token: 'synthetic' }, 'https://cloud.example/v1',
            { phase: helpers.phase, activationProbe: helpers.activationProbe },
        ));
        const bundle = createHarness({
            backend: 'cloud', local, remote: cloneAppData(local), activationProbe,
            io: { syncAttachments },
            hooks: { shouldRunAttachmentPhase: vi.fn(async (_data, selected) => selected === phase) },
            policy: { postMergeAttachmentErrorPolicy: 'warn' },
        });
        const writesAtRefusal: number[] = [];
        const remoteAtRefusal: (AppData | null)[] = [];
        const warn = log.warn;
        vi.spyOn(log, 'warn').mockImplementation((message, context) => {
            if (context?.extra?.releaseCheck === 'v1.3.5/cloud-host-response-limit') {
                writesAtRefusal.push(bundle.harness.callOrder.filter((call) => call === 'writeRemote').length);
                remoteAtRefusal.push(bundle.harness.remote ? cloneAppData(bundle.harness.remote) : null);
                if (throwingDiagnostic) throw new Error('sink unavailable');
            }
            warn(message, context);
        });

        const result = await bundle.run();

        expect(result.success).toBe(false);
        expect(result.error).toContain(failure.message);
        expect(result.hadAttachmentWarning).not.toBe(true);
        expect(result.fileAttachmentUploadBlocked).toBeUndefined();
        expect(bundle.harness.warnings.some((warning) => /Attachment (pre-sync|sync) warning/.test(warning.message))).toBe(false);
        expect(writesAtRefusal).toEqual([site === 'post-merge winner' ? 1 : 0]);
        expect(bundle.io.writeRemote).toHaveBeenCalledTimes(writesAtRefusal[0]);
        expect(remoteAtRefusal).toHaveLength(1);
        expect(bundle.harness.remote).toEqual(remoteAtRefusal[0]);
        expect(bundle.hooks.finalizeSuccess).not.toHaveBeenCalled();
        expect(local).toEqual(before);
        expect(bundle.harness.persisted.tasks[0].attachments).toEqual(before.tasks[0].attachments);
        expect(cloudPutFile).not.toHaveBeenCalled();
        expect(fetcher).toHaveBeenCalledTimes(site === 'prepare presence' ? 1 : 0);
        expect(cloudGetFile).toHaveBeenCalledTimes(site === 'prepare presence' ? 0 : 1);
        expect([...memory.files.keys()]).toEqual(activationProbe ? [] : [uri]);
        if (!activationProbe) expect(memory.read(uri)).toEqual(source);
        expect(memory.calls.filter((call) => /^(writeBytes|copy|move|delete) /.test(call))).toEqual([]);
        expect(lines.filter((line) => line.extra?.releaseCheck === 'v1.3.5/cloud-host-response-limit')).toEqual(throwingDiagnostic ? [] : [{
            level: 'warn', message: 'Cloud host response limit refused',
            extra: { releaseCheck: 'v1.3.5/cloud-host-response-limit', operation: 'response', outcome: 'refused' },
        }]);
    });

    it.each([
        ['prepare', 'new'], ['post-merge', 'new'],
        ['prepare', 'synced'], ['post-merge', 'synced'],
    ] as const)(
        'holds a file over the limit in the real bounded WebDAV %s pass and keeps a %s file as it is', async (phase, kind) => {
            const memory = createMemoryFileSystem();
            const { log, lines } = createRecordingLog();
            const files = createMobileAttachmentFiles({
                fs: memory.fs, storage: createMemoryStorage().storage,
                getSecureConfigValue: async () => null, log,
                core: { isSandboxMode: () => false },
            });
            const installer = {} as never;
            const common = createMobileAttachmentCommon({
                fs: memory.fs, files, installer, crypto: {} as never,
                encryption: { logSyncEncryptionEvent: async () => undefined, getSyncEncryptionStatus: async () => ({ state: 'off' }) },
                installerMayBeMissing: () => false, timersPaused: () => true,
                uploads: { createUploadTask: () => null },
            });
            const webdavMakeDirectory = vi.fn(async () => undefined);
            const webdavPutFileVersioned = vi.fn(async () => undefined);
            const backends = createMobileAttachmentBackends({
                fs: memory.fs, files, common, installer, log,
                maxWebdavBufferedUploadBytes: 4,
                core: { webdavMakeDirectory, webdavPutFileVersioned, webdavFileExists: async () => true },
            });
            const uri = `${MANAGED}bounded.txt`;
            memory.put(uri, new Uint8Array(5));
            const local = createData([{
                ...createTask('t-local', 'Local task'),
                attachments: [{
                    id: 'bounded', kind: 'file', title: 'private filename.txt', uri,
                    size: 1, localStatus: 'available', createdAt: STAMP, updatedAt: STAMP,
                    ...(kind === 'synced'
                        ? { cloudKey: 'attachments/bounded.txt', fileHash: 'a'.repeat(64), contentSize: 1, contentMtimeMs: 0 }
                        : phase === 'prepare' ? { pendingContentUpload: true } : {}),
                }],
            }]);
            const before = structuredClone(local);
            const syncAttachments = vi.fn(async (data: AppData, helpers: SyncRunAttachmentHelpers) => {
                if (helpers.phase !== phase) return false;
                return backends.syncWebdavAttachments(data, { url: 'https://dav.example/data.json' },
                    'https://dav.example', undefined, { phase: helpers.phase });
            });
            const bundle = createHarness({
                backend: 'webdav', local, remote: cloneAppData(local),
                io: { syncAttachments },
                hooks: { shouldRunAttachmentPhase: vi.fn(async (_data, selected) => selected === phase) },
                policy: { postMergeAttachmentErrorPolicy: 'warn' },
            });

            const result = await bundle.run();

            expect(result.success).toBe(true);
            expect(getAttachmentUploadNoteKey(before.tasks[0].attachments![0])).toBe('attachments.fileTooLarge');
            expect(bundle.harness.remote!.tasks[0].attachments!.filter((row) => row.deletedAt)).toEqual([]);
            expect(result.fileAttachmentUploadBlocked).toBeUndefined();
            expect(result.hadAttachmentWarning).not.toBe(true);
            expect(bundle.harness.warnings.some((warning) => (
                warning.message === 'Attachment pre-sync warning' || warning.message === 'Attachment sync warning'
            ))).toBe(false);
            expect(syncAttachments.mock.calls.some((call) => call[1].phase === phase)).toBe(true);
            expect(local).toEqual(before);
            const facts = (rows: Attachment[] | undefined) => rows?.map((row) => [row.id, row.uri, row.cloudKey, row.fileHash, row.deletedAt]);
            expect(facts(bundle.harness.persisted.tasks[0].attachments)).toEqual(facts(before.tasks[0].attachments));
            expect(webdavMakeDirectory).not.toHaveBeenCalled();
            expect(webdavPutFileVersioned).not.toHaveBeenCalled();
            expect(memory.calls.filter((call) => /^(readBytes|copy|sha256) /.test(call))).toEqual([]);
            expect(lines.some((line) => line.extra?.releaseCheck === 'v1.3.5/webdav-host-upload-limit')).toBe(false);
        },
    );

    it('saves a dropped upload also when the sync changes nothing else', async () => {
        const row: Attachment = {
            id: 'lost', kind: 'file', title: 'x.pdf', uri: '/gone/x.pdf', cloudKey: 'attachments/lost.pdf',
            localStatus: 'missing', createdAt: STAMP, updatedAt: STAMP,
        };
        const stored = createData([{ ...createTask('t-local', 'Local task'), attachments: [row] }]);
        const remote = mergeAppData(stored, stored);
        const local = cloneAppData(remote);
        local.tasks[0].attachments![0].pendingContentUpload = true;
        const bundle = createHarness({
            backend: 'webdav', local, remote,
            io: { syncAttachments: vi.fn(async () => false) },
            hooks: { shouldRunAttachmentPhase: vi.fn(async () => false), isAttachmentUploadSourceGone: async () => true },
        });

        expect(await bundle.run()).toMatchObject({ success: true });
        expect(bundle.harness.persisted.tasks[0].attachments?.[0].pendingContentUpload).toBeUndefined();
    });

    it.each(['post-merge winner', 'activation candidate'] as const)(
        'skips the real Cloud %s download over the host cap with an attachment warning, not a host-limit failure', async (site) => {
            const failure = Object.assign(new TypeError('Response exceeds the 8 byte download limit'), {
                code: 'response-too-large', limitBytes: 8,
            });
            const memory = createMemoryFileSystem();
            const { log, lines } = createRecordingLog();
            const files = createMobileAttachmentFiles({
                fs: memory.fs, storage: createMemoryStorage().storage,
                getSecureConfigValue: async () => null, log, core: { isSandboxMode: () => false },
            });
            const installer = {} as never;
            const common = createMobileAttachmentCommon({
                fs: memory.fs, files, installer, crypto: {} as never,
                encryption: { logSyncEncryptionEvent: async () => undefined, getSyncEncryptionStatus: async () => ({ state: 'off' }) },
                installerMayBeMissing: () => false, timersPaused: () => true, uploads: { createUploadTask: () => null },
            });
            const cloudGetFile = vi.fn(async (): Promise<ArrayBuffer> => { throw failure; });
            const cloudPutFile = vi.fn(async () => undefined);
            const backends = createMobileAttachmentBackends({
                fs: memory.fs, files, common, installer, log,
                core: { cloudGetFile, cloudPutFile, cloudAttachmentExists: async () => true },
            });
            const uri = `${MANAGED}response.txt`;
            const source = new Uint8Array([1, 2, 3, 4]);
            const activationProbe = site === 'activation candidate';
            if (!activationProbe) memory.put(uri, source);
            const local = createData([{
                ...createTask('t-local', 'Local task'),
                attachments: [{
                    id: 'response', kind: 'file', title: 'private filename.txt', uri: activationProbe ? '' : uri,
                    cloudKey: 'attachments/response.txt', fileHash: 'a'.repeat(64),
                    localStatus: activationProbe ? 'missing' : 'available', createdAt: STAMP, updatedAt: STAMP,
                }],
            }]);
            const remoteTask = { ...createTask('t-remote', 'Remote task'), updatedAt: STAMP };
            const remote = cloneAppData(local);
            remote.tasks.push(remoteTask);
            const syncAttachments = vi.fn(async (data: AppData, helpers: SyncRunAttachmentHelpers) => backends.syncCloudAttachments(
                data, { url: 'https://cloud.example/v1/data', token: 'synthetic' }, 'https://cloud.example/v1',
                { phase: helpers.phase, activationProbe: helpers.activationProbe, onDownloadBlocked: helpers.onDownloadBlocked },
            ));
            const bundle = createHarness({
                backend: 'cloud', local, remote, activationProbe,
                io: { syncAttachments },
                hooks: { shouldRunAttachmentPhase: vi.fn(async (_data, selected) => selected === 'post-merge') },
                policy: { postMergeAttachmentErrorPolicy: 'fail' },
            });

            const result = await bundle.run();

            if (activationProbe) {
                expect(result.success).toBe(false);
                expect(result.error).toContain('Candidate attachment proof failed for response');
            } else {
                expect(result.success).toBe(true);
            }
            expect(result.hadAttachmentWarning).toBe(true);
            expect(result.fileAttachmentUploadBlocked).toBeUndefined();
            expect(cloudGetFile).toHaveBeenCalledTimes(1);
            expect(cloudPutFile).not.toHaveBeenCalled();
            if (!activationProbe) {
                expect(bundle.harness.persisted.tasks.map((task) => task.id).sort()).toEqual(['t-local', 't-remote']);
                expect(bundle.harness.persisted.tasks.find((task) => task.id === 't-local')?.attachments).toEqual(local.tasks[0].attachments);
                expect(memory.read(uri)).toEqual(source);
                expect(files.getWebdavDownloadBackoff('response')).not.toBeNull();
                await bundle.run();
                expect(cloudGetFile).toHaveBeenCalledTimes(1);
            }
            expect(lines.filter((line) => line.extra?.releaseCheck === 'v1.3.5/cloud-host-response-limit')[0]).toEqual({
                level: 'warn', message: 'Attachment download skipped on this device: the file is over the host size limit',
                extra: { releaseCheck: 'v1.3.5/cloud-host-response-limit', operation: 'download', outcome: 'blocked', id: 'response' },
            });
        },
    );

    it.each(['prepare', 'post-merge'] as const)(
        'finishes the sync with an attachment warning when the real WebDAV %s download is over the host cap, and does not ask again inside the backoff',
        async (phase) => {
            const error = Object.assign(new TypeError('Response exceeds the 8 byte download limit'), {
                code: 'response-too-large', limitBytes: 8,
            });
            const fetcher = vi.fn().mockRejectedValue(error);
            vi.stubGlobal('fetch', fetcher);
            try {
                const memory = createMemoryFileSystem();
                const { log, lines } = createRecordingLog();
                const files = createMobileAttachmentFiles({
                    fs: memory.fs, storage: createMemoryStorage().storage,
                    getSecureConfigValue: async () => null, log,
                    core: { isSandboxMode: () => false },
                });
                const installGeneration = vi.fn();
                const installer = { installAttachmentFileGeneration: installGeneration } as never;
                const common = createMobileAttachmentCommon({
                    fs: memory.fs, files, installer, crypto: {} as never,
                    encryption: { logSyncEncryptionEvent: async () => undefined, getSyncEncryptionStatus: async () => ({ state: 'off' }) },
                    installerMayBeMissing: () => false, timersPaused: () => true,
                    uploads: { createUploadTask: () => null },
                });
                const open = vi.spyOn(common, 'openAttachmentBytesFromDownload');
                const install = vi.spyOn(common, 'installAttachmentDownloadBytes');
                const backends = createMobileAttachmentBackends({
                    fs: memory.fs, files, common, installer, log,
                    core: { withRetry: (operation) => operation() },
                });
                const uri = `${MANAGED}bounded.txt`;
                const local = createData([{
                    ...createTask('t-local', 'Local task'),
                    attachments: [{
                        id: 'bounded', kind: 'file', title: 'private filename.txt', uri,
                        cloudKey: 'attachments/bounded.txt', fileHash: 'a'.repeat(64),
                        size: 1, localStatus: 'available', createdAt: STAMP, updatedAt: STAMP,
                    }],
                }]);
                const remote = cloneAppData(local);
                remote.tasks.push({ ...createTask('t-remote', 'Remote task'), updatedAt: STAMP });
                const syncAttachments = vi.fn(async (data: AppData, helpers: SyncRunAttachmentHelpers) => {
                    if (helpers.phase !== phase) return false;
                    return backends.syncWebdavAttachments(data, { url: 'https://dav.example/data.json' },
                        'https://dav.example', undefined, { phase: helpers.phase, onDownloadBlocked: helpers.onDownloadBlocked });
                });
                const bundle = createHarness({
                    backend: 'webdav', local, remote,
                    io: { syncAttachments },
                    hooks: { shouldRunAttachmentPhase: vi.fn(async (_data, selected) => selected === phase) },
                    policy: { postMergeAttachmentErrorPolicy: 'fail', preSyncAttachmentsBeforeFastCheck: true },
                });

                const first = await bundle.run();

                expect(first.success).toBe(true);
                expect(first.hadAttachmentWarning).toBe(true);
                expect(first.fileAttachmentUploadBlocked).toBeUndefined();
                expect(fetcher).toHaveBeenCalledTimes(1);
                expect(fetcher).toHaveBeenCalledWith('https://dav.example/attachments/bounded.txt',
                    expect.objectContaining({ method: 'GET' }));
                expect(bundle.harness.persisted.tasks.map((task) => task.id).sort()).toEqual(['t-local', 't-remote']);
                const kept = bundle.harness.persisted.tasks.find((task) => task.id === 't-local')?.attachments?.[0];
                expect(kept).toMatchObject({ id: 'bounded', cloudKey: 'attachments/bounded.txt', fileHash: 'a'.repeat(64) });
                expect(kept?.deletedAt).toBeUndefined();
                expect(open).not.toHaveBeenCalled();
                expect(install).not.toHaveBeenCalled();
                expect(installGeneration).not.toHaveBeenCalled();
                expect(memory.files.size).toBe(0);
                expect(lines.filter((line) => line.extra?.releaseCheck === 'v1.3.5/webdav-host-download-limit')).toEqual([{
                    level: 'warn', message: 'Attachment download skipped on this device: the file is over the host size limit',
                    extra: { releaseCheck: 'v1.3.5/webdav-host-download-limit', operation: 'download', outcome: 'blocked', id: 'bounded' },
                }]);

                const second = await bundle.run();

                expect(second.success).toBe(true);
                expect(fetcher).toHaveBeenCalledTimes(1);
            } finally {
                vi.unstubAllGlobals();
            }
        },
    );

    it('runs the periodic attachment cleanup through the platform hook and persists its result', async () => {
        const local = createData([createTask('t-local', 'Local task')], {
            attachments: { lastCleanupAt: '2026-01-01T00:00:00.000Z' },
        });
        const cleaned = createData([createTask('t-local', 'Local task')], {
            attachments: { lastCleanupAt: NOW.toISOString() },
        });
        const runAttachmentCleanup = vi.fn(async () => ({ data: cloneAppData(cleaned), invalidateFastSyncState: true }));
        const { harness, run } = createHarness({
            local,
            fastSyncScope: 'scope-1',
            remote: createData([createTask('t-remote', 'Remote task')]),
            hooks: { runAttachmentCleanup },
        });

        const result = await run();

        expect(result.success).toBe(true);
        expect(runAttachmentCleanup).toHaveBeenCalledTimes(1);
        expect(harness.persisted.settings.attachments?.lastCleanupAt).toBe(NOW.toISOString());

        expect(harness.fastStates.size).toBe(0);
    });

    describe('attachment cleanup asked for now, an hour after the last one', () => {
        const openAligned = (options: { manual?: boolean; remoteDeleteError?: string } = {}) => {
            const local = createData([createTask('t-1', 'Task')], { attachments: { lastCleanupAt: '2026-07-14T23:00:00.000Z' } });
            const runAttachmentCleanup = vi.fn(async (data: AppData) => ({
                data, invalidateFastSyncState: false, remoteDeleteError: options.remoteDeleteError,
            }));
            const bundle = createHarness({
                local, remote: toRemoteSyncDocument(cloneAppData(local)), backend: 'webdav', fastSyncScope: 'scope-cleanup-now',
                manual: options.manual, policy: { enableReadCheckSkip: true }, hooks: { runAttachmentCleanup },
            });
            bundle.harness.fastStates.set('scope-cleanup-now', {
                scope: 'scope-cleanup-now',
                localFingerprint: computeRemoteSyncDocumentFingerprint(toRemoteSyncDocument(local)),
                remoteFingerprint: 'remote-fp-["t-1"]', checkedAt: NOW.toISOString(),
            });
            return { ...bundle, runAttachmentCleanup };
        };

        it.each([
            ['the fast check', false, 0], ['the read check', true, 1],
        ] as const)('reaches the cleanup where %s finds no changes', async (_name, manual, remoteReads) => {
            const ordinary = openAligned({ manual });
            expect(await ordinary.run()).toEqual({ success: true, skipped: 'unchanged' });
            expect(ordinary.io.readRemote).toHaveBeenCalledTimes(remoteReads);
            expect(ordinary.runAttachmentCleanup).not.toHaveBeenCalled();

            const asked = openAligned({ manual });
            const result = await asked.run({ runAttachmentCleanupNow: true });
            expect(result).toMatchObject({ success: true, attachmentCleanup: {} });
            expect(result.skipped).toBeUndefined();
            expect(asked.runAttachmentCleanup).toHaveBeenCalledTimes(1);
        });

        it('hands back the delete that failed', async () => {
            const { run } = openAligned({ remoteDeleteError: 'delete refused' });

            expect(await run({ runAttachmentCleanupNow: true })).toMatchObject({
                success: true, attachmentCleanup: { remoteDeleteError: 'delete refused' },
            });
        });
    });

    describe.each([
        ['the server merged another device\'s change into the upload', { serverMergedRemoteData: true }],
        ['the upload met a change it had not read', { remoteHasUnreadChanges: true }],
    ])('attachment cleanup when %s', (_name, firstUpload) => {
        const pendingDelete = { cloudKey: 'attachments/a.txt', title: 'a.txt' };
        const openWithDueCleanup = () => {
            const outcomes = [firstUpload, {}];
            const runAttachmentCleanup = vi.fn(async (data: AppData) => ({ data, invalidateFastSyncState: false }));
            return {
                runAttachmentCleanup,
                ...createHarness({
                    local: createData([createTask('t-local', 'Local task')], { attachments: { pendingRemoteDeletes: [pendingDelete] } }),
                    remote: createData([createTask('t-remote', 'Remote task')]),
                    io: { writeRemote: vi.fn(async () => outcomes.shift()) },
                    hooks: { runAttachmentCleanup },
                }),
            };
        };

        it('leaves the delete for the next sync', async () => {
            const { harness, runAttachmentCleanup, run } = openWithDueCleanup();

            expect(await run()).toMatchObject({ success: true });
            expect(runAttachmentCleanup).not.toHaveBeenCalled();
            expect(harness.persisted.settings.attachments?.pendingRemoteDeletes).toMatchObject([pendingDelete]);
            expect(harness.infos).toContainEqual(expect.objectContaining({
                message: 'Sync left the attachment cleanup for the next sync',
                extra: expect.objectContaining({ releaseCheck: 'v1.4.1/attachment-cleanup-waits-for-merge' }),
            }));

            expect(await run()).toMatchObject({ success: true });
            expect(runAttachmentCleanup).toHaveBeenCalledTimes(1);
        });

        it('says that a cleanup asked for now did not run', async () => {
            const { runAttachmentCleanup, run } = openWithDueCleanup();

            expect((await run({ runAttachmentCleanupNow: true })).attachmentCleanup).toBeUndefined();
            expect(runAttachmentCleanup).not.toHaveBeenCalled();
            expect((await run({ runAttachmentCleanupNow: true })).attachmentCleanup).toEqual({ remoteDeleteError: undefined });
        });
    });

    it('propagates unconfirmed native cleanup without any post-error work or remote lease release', async () => {
        const fatal = new NativeAttachmentCleanupUnconfirmedError();
        const lease = createFenceLease({ release: vi.fn().mockRejectedValue(new Error('Release must not run')) });
        const local = createData([createTask('t-local', 'Local task')], {
            attachments: { lastCleanupAt: '2026-01-01T00:00:00.000Z' },
        });
        let atCleanup: (() => void) | undefined;
        const runAttachmentCleanup = vi.fn(async () => { atCleanup!(); throw fatal; });

        const applyDataToStore = vi.fn((data: AppData) => { bundle.harness.inMemory = cloneAppData(data); });
        const bundle = createHarness({
            local, remote: createData([createTask('t-remote', 'Remote task')]), fastSyncScope: 'fatal-scope',
            io: { acquireRemoteMutationFence: vi.fn().mockResolvedValue(lease) },
            storage: { applyDataToStore },
            hooks: {
                runAttachmentCleanup,
                handleRunErrorBeforeRequeue: vi.fn(async () => null),
                handleRunErrorAfterRequeue: vi.fn(async () => null),
            },
        });
        const { harness, io, storage, store, hooks, notifier, run } = bundle;
        const afterError = [
            vi.mocked(storage.persistLocal), vi.mocked(storage.persistSyncStatus), vi.mocked(storage.writeFastSyncState),
            vi.mocked(storage.persistExternalCalendars), vi.mocked(io.writeRemote), vi.mocked(io.readRemote),
            vi.mocked(hooks.handleRunErrorBeforeRequeue!), vi.mocked(hooks.handleRunErrorAfterRequeue!),
            vi.mocked(hooks.finalizeErrorStatus), vi.mocked(hooks.finalizeSuccess),
            vi.mocked(hooks.requestFollowUp), vi.mocked(hooks.requestFollowUpAfter!),
            vi.mocked(notifier.logSyncError), vi.mocked(notifier.logMergeSummary),
            vi.spyOn(notifier, 'logInfo'), vi.spyOn(notifier, 'logWarning'), vi.spyOn(notifier, 'logWarningExtra'),
            vi.spyOn(notifier, 'onDiagnostic'), vi.spyOn(notifier, 'setStep'), vi.spyOn(store, 'setUiError'),
            vi.mocked(lease.assertHeld), vi.mocked(lease.renew), vi.mocked(lease.retryAfterMs),
        ];
        let acknowledged: AppData | undefined;
        atCleanup = () => {
            expect(io.acquireRemoteMutationFence).toHaveBeenCalledTimes(1);
            expect(lease.assertHeld).toHaveBeenCalled();
            expect(storage.persistLocal).toHaveBeenCalled();
            expect(applyDataToStore).toHaveBeenCalled();
            expect(io.writeRemote).toHaveBeenCalled();
            acknowledged = cloneAppData(harness.persisted);
            expect(acknowledged.tasks.map((task) => task.id)).toEqual(expect.arrayContaining(['t-local', 't-remote']));
            for (const callback of afterError) callback.mockClear();
        };

        await expect(run()).rejects.toBe(fatal);

        expect(runAttachmentCleanup).toHaveBeenCalledTimes(1);
        expect(lease.release).not.toHaveBeenCalled();
        for (const callback of afterError) expect(callback).not.toHaveBeenCalled();
        expect(harness.persisted).toEqual(acknowledged);
        expect(harness.remote?.tasks.map((task) => task.id)).toEqual(expect.arrayContaining(['t-local', 't-remote']));
    });

    it('keeps LocalSyncAbort cleanup requeue bookkeeping and ordinary lease release', async () => {
        const abort = new LocalSyncAbort('local-data-changed');
        const lease = createFenceLease();
        const { harness, hooks, run } = createHarness({
            local: createData([createTask('t-local', 'Local task')], { attachments: { lastCleanupAt: '2026-01-01T00:00:00.000Z' } }),
            remote: createData([createTask('t-remote', 'Remote task')]),
            io: { acquireRemoteMutationFence: vi.fn().mockResolvedValue(lease) },
            hooks: { runAttachmentCleanup: vi.fn(async () => { throw abort; }), handleRunErrorBeforeRequeue: vi.fn(async () => null) },
        });

        await expect(run()).resolves.toMatchObject({ success: true, skipped: 'requeued' });

        expect(hooks.handleRunErrorBeforeRequeue).toHaveBeenCalledWith(abort, expect.anything());
        expect(harness.infos).toEqual(expect.arrayContaining([expect.objectContaining({ message: 'Sync cycle requeued' })]));
        expect(harness.diagnostics).toContain('requeued');
        expect(lease.release).toHaveBeenCalledTimes(1);
        expect(hooks.finalizeErrorStatus).not.toHaveBeenCalled();
        expect(hooks.finalizeSuccess).not.toHaveBeenCalled();
    });

    it('keeps ordinary cleanup failure handling and lease release for a same-name plain Error', async () => {
        const ordinary = Object.assign(new Error('Ordinary cleanup refusal'), { name: 'NativeAttachmentCleanupUnconfirmedError' });
        const lease = createFenceLease();
        const { hooks, notifier, run } = createHarness({
            local: createData([createTask('t-local', 'Local task')], { attachments: { lastCleanupAt: '2026-01-01T00:00:00.000Z' } }),
            remote: createData([createTask('t-remote', 'Remote task')]),
            io: { acquireRemoteMutationFence: vi.fn().mockResolvedValue(lease) },
            hooks: { runAttachmentCleanup: vi.fn(async () => { throw ordinary; }) },
        });

        await expect(run()).resolves.toMatchObject({ success: false });

        expect(notifier.logSyncError).toHaveBeenCalledWith(ordinary, expect.anything());
        expect(hooks.finalizeErrorStatus).toHaveBeenCalledTimes(1);
        expect(lease.release).toHaveBeenCalledTimes(1);
    });

    it('releases an ordinary successful cleanup lease and finalizes success', async () => {
        const lease = createFenceLease();
        const { hooks, run } = createHarness({
            local: createData([createTask('t-local', 'Local task')], { attachments: { lastCleanupAt: '2026-01-01T00:00:00.000Z' } }),
            remote: createData([createTask('t-remote', 'Remote task')]),
            io: { acquireRemoteMutationFence: vi.fn().mockResolvedValue(lease) },
            hooks: { runAttachmentCleanup: vi.fn(async () => null) },
        });

        await expect(run()).resolves.toMatchObject({ success: true });

        expect(hooks.runAttachmentCleanup).toHaveBeenCalledTimes(1);
        expect(hooks.finalizeSuccess).toHaveBeenCalledTimes(1);
        expect(lease.release).toHaveBeenCalledTimes(1);
    });

    it('runs cleanup before the interval elapses when an attachment was just removed (#1064)', async () => {
        const task = createTask('t-local', 'Local task');
        task.attachments = [{
            id: 'attachment-1',
            kind: 'file',
            title: 'removed',
            uri: '/tmp/removed.pdf',
            createdAt: STAMP,
            updatedAt: STAMP,
            deletedAt: STAMP,
        }];


        const local = createData([task], {
            attachments: { lastCleanupAt: new Date().toISOString() },
        });
        const runAttachmentCleanup = vi.fn(async (data: AppData) => ({
            data: cloneAppData(data),
            invalidateFastSyncState: false,
        }));
        const { run } = createHarness({
            local,
            remote: createData([createTask('t-remote', 'Remote task')]),
            hooks: { runAttachmentCleanup },
        });

        const result = await run();

        expect(result.success).toBe(true);
        expect(runAttachmentCleanup).toHaveBeenCalledTimes(1);
    });

    it('keeps the cleanup interval throttle when there is no orphaned attachment work', async () => {
        const local = createData([createTask('t-local', 'Local task')], {
            attachments: { lastCleanupAt: new Date().toISOString() },
        });
        const runAttachmentCleanup = vi.fn(async (data: AppData) => ({
            data: cloneAppData(data),
            invalidateFastSyncState: false,
        }));
        const { run } = createHarness({
            local,
            remote: createData([createTask('t-remote', 'Remote task')]),
            hooks: { runAttachmentCleanup },
        });

        const result = await run();

        expect(result.success).toBe(true);
        expect(runAttachmentCleanup).not.toHaveBeenCalled();
    });

    it('keeps File Sync cleanup interval-gated when there is no tombstone work', async () => {
        const local = createData([createTask('t-local', 'Local task')], {
            attachments: { lastCleanupAt: new Date().toISOString() },
        });
        const runAttachmentCleanup = vi.fn(async () => null);
        const { run } = createHarness({
            backend: 'file',
            local,
            remote: createData([createTask('t-remote', 'Remote task')]),
            hooks: { runAttachmentCleanup },
        });

        const result = await run();

        expect(result.success).toBe(true);
        expect(runAttachmentCleanup).not.toHaveBeenCalled();
    });

    it('keeps local purge metadata through merge until attachment cleanup removes it', async () => {
        const local = createData([{
            id: 'purged-task',
            title: '(deleted)',
            status: 'inbox',
            tags: [],
            contexts: [],
            attachments: [{
                id: 'attachment-1',
                kind: 'file',
                title: '',
                uri: '/tmp/private.pdf',
                createdAt: STAMP,
                updatedAt: STAMP,
            }],
            createdAt: STAMP,
            updatedAt: STAMP,
            deletedAt: STAMP,
            purgedAt: STAMP,
        }], {
            attachments: { lastCleanupAt: '2026-01-01T00:00:00.000Z' },
        });
        const remote = createData([{
            ...local.tasks[0],
            attachments: undefined,
        }]);
        const runAttachmentCleanup = vi.fn(async (data: AppData) => {
            expect(data.tasks[0].attachments?.[0]?.uri).toBe('/tmp/private.pdf');
            const cleaned = cloneAppData(data);
            cleaned.tasks[0].attachments = undefined;
            return { data: cleaned, invalidateFastSyncState: true };
        });
        const { harness, run } = createHarness({
            local,
            remote,
            hooks: { runAttachmentCleanup },
        });

        const result = await run();

        expect(result.success).toBe(true);
        expect(runAttachmentCleanup).toHaveBeenCalledTimes(1);
        expect(harness.persisted.tasks[0].attachments).toBeUndefined();
    });

    it('requeues instead of persisting a cleanup snapshot when local data changes inside the hook', async () => {
        const previousCleanupAt = '2026-01-01T00:00:00.000Z';
        const local = createData([createTask('t-local', 'Local task')], {
            attachments: { lastCleanupAt: previousCleanupAt },
        });
        const cleaned = createData([createTask('t-local', 'Local task')], {
            attachments: { lastCleanupAt: NOW.toISOString() },
        });
        let mutateLocalData: () => void = () => {
            throw new Error('Harness mutation was not initialized');
        };
        const runAttachmentCleanup = vi.fn(async () => {
            mutateLocalData();
            return { data: cloneAppData(cleaned), invalidateFastSyncState: true };
        });
        const { harness, hooks, storage, run } = createHarness({
            local,
            remote: createData([createTask('t-remote', 'Remote task')]),
            hooks: { runAttachmentCleanup },
        });
        mutateLocalData = () => {
            harness.inMemory.tasks[0] = {
                ...harness.inMemory.tasks[0],
                title: 'Edited during cleanup',
                updatedAt: '2026-07-13T10:00:01.000Z',
            };
            harness.lastDataChangeAt += 1;
        };

        const result = await run();

        expect(result).toMatchObject({ success: true, skipped: 'requeued' });
        expect(hooks.requestFollowUp).toHaveBeenCalled();
        expect(hooks.finalizeSuccess).not.toHaveBeenCalled();
        expect(vi.mocked(storage.persistLocal).mock.calls.some(
            ([data]) => data.settings.attachments?.lastCleanupAt === NOW.toISOString(),
        )).toBe(false);
        expect(harness.inMemory.tasks[0]?.title).toBe('Edited during cleanup');
    });

    it('skips the attachment cleanup inside the interval window', async () => {
        const local = createData([createTask('t-local', 'Local task')], {
            attachments: { lastCleanupAt: new Date(Date.now() - 60_000).toISOString() },
        });
        const runAttachmentCleanup = vi.fn(async () => null);
        const { run } = createHarness({
            local,
            remote: createData([createTask('t-remote', 'Remote task')]),
            hooks: { runAttachmentCleanup },
        });

        await run();

        expect(runAttachmentCleanup).not.toHaveBeenCalled();
    });

    it('lets the pre-requeue platform hook short-circuit error handling (mobile lifecycle abort)', async () => {
        const { hooks, run } = createHarness({
            hooks: {
                setupCycle: vi.fn(async () => {
                    throw new Error('aborted');
                }),
                handleRunErrorBeforeRequeue: vi.fn(async () => ({ success: true })),
            },
        });

        const result = await run();

        expect(result).toEqual({ success: true });
        expect(hooks.finalizeErrorStatus).not.toHaveBeenCalled();
    });

    it('lets the post-requeue platform hook classify offline skips (mobile)', async () => {
        const { hooks, run } = createHarness({
            io: {
                readRemote: vi.fn(async () => {
                    throw new Error('network request failed');
                }),
            },
            hooks: {
                handleRunErrorAfterRequeue: vi.fn(async (error) => (
                    error instanceof Error && error.message.includes('network')
                        ? { success: true, skipped: 'offline' as const }
                        : null
                )),
            },
        });

        const result = await run();

        expect(result).toMatchObject({ success: true, skipped: 'offline' });
        expect(hooks.finalizeErrorStatus).not.toHaveBeenCalled();
    });

    it('treats a corrupted WebDAV remote as missing and repairs it with the merged data', async () => {
        const { harness, io, run } = createHarness({
            backend: 'webdav',
            io: {
                readRemote: vi.fn(async () => {
                    throw new Error('WebDAV get failed: invalid JSON');
                }),
            },
        });

        const result = await run();

        expect(result.success).toBe(true);
        expect(io.writeRemote).toHaveBeenCalledTimes(1);
        expect(harness.remote?.tasks.map((task) => task.id)).toContain('t-local');
        expect(harness.warnings.some((warning) => warning.message.includes('appears corrupted'))).toBe(true);
        expect(harness.infos.some((info) => info.message.includes('Repairing corrupted WebDAV'))).toBe(true);
    });

    it.each([
        ['no rows, in an automatic sync', [], {}, 0],
        ['no rows, in a sync that compares both sides first', [], { policy: { enableReadCheckSkip: true } }, 0],
        ['no rows, in Sync now', [], { manual: true }, 0],
        ['one row, in an automatic sync', [createTask('t-local', 'Local task')], {}, 1],
    ] as [string, Task[], HarnessConfig, number][])('writes a damaged File Sync file only from a library with rows (%s)', async (_situation, tasks, config, writes) => {
        const { io, harness, run } = createHarness({
            backend: 'file', local: createData(tasks), remote: createData([]),
            io: { isRemoteFileUnreadable: () => true, requiresRemoteRepair: () => true }, ...config,
        });

        expect((await run()).success).toBe(writes === 1);

        expect(io.writeRemote).toHaveBeenCalledTimes(writes);
        expect(harness.infos.filter((info) => info.extra?.releaseCheck === 'v1.4.1/file-sync-unreadable-file-kept')).toHaveLength(1 - writes);
    });

    describe('a WebDAV file that cannot be read', () => {
        const syncWithUnreadableFile = async (local: AppData, overrides: HarnessConfig = {}) => {
            const opened = createHarness({
                backend: 'webdav', local,
                io: { readRemote: vi.fn(async () => { throw new Error('WebDAV GET failed: invalid JSON (Unexpected end of input)'); }) },
                ...overrides,
            });
            return { ...opened, result: await opened.run() };
        };

        it.each([
            ['a normal sync', {}],
            ['a sync that compares both sides first', { policy: { enableReadCheckSkip: true } }],
            ['Sync now', { manual: true }],
        ] as [string, HarnessConfig][])('stays as it is when this device holds no rows (%s)', async (_kind, overrides) => {
            const { result, io, harness } = await syncWithUnreadableFile({ ...createData([]), settings: { theme: 'dark' } }, overrides);

            expect(result.success).toBe(false);
            expect(result.error).toContain('invalid JSON');
            expect(io.writeRemote).not.toHaveBeenCalled();
            expect(harness.infos.some((info) => info.extra?.releaseCheck === 'v1.4.1/webdav-unreadable-file-kept')).toBe(true);
        });

        it('is still repaired from a library that holds only deleted rows', async () => {
            const { result, io } = await syncWithUnreadableFile(createData([
                { ...createTask('gone', 'Gone'), deletedAt: '2026-06-01T00:00:00.000Z' },
            ]));

            expect(result.success).toBe(true);
            expect(io.writeRemote).toHaveBeenCalledTimes(1);
        });
    });

    it('still reports the unchanged skip when persisting the status fails', async () => {
        const failing = createHarness({
            fastSyncScope: 'scope-1',
            storage: {
                persistSyncStatus: vi.fn(async () => {
                    throw new Error('disk full');
                }),
            },
        });

        const first = await failing.run();
        expect(first.success).toBe(true);
        const second = await failing.run();

        expect(second).toMatchObject({ success: true, skipped: 'unchanged' });
        expect(failing.harness.warnings.some((warning) => warning.message === 'Failed to persist unchanged sync status')).toBe(true);
    });

    it('surfaces the attachment warning flag on failed runs too', async () => {
        const { run } = createHarness({
            remote: createData([createTask('t-remote', 'Remote task')]),
            io: {
                syncAttachments: vi.fn(async () => {
                    throw new Error('upload failed');
                }),
                writeRemote: vi.fn(async () => {
                    throw new Error('server exploded');
                }),
            },
            hooks: {
                shouldRunAttachmentPhase: vi.fn(async (_data, phase) => phase === 'prepare'),
            },
        });

        const result = await run();

        expect(result.success).toBe(false);
        expect(result.hadAttachmentWarning).toBe(true);
    });
});

describe('normalizeRemoteWriteResult', () => {
    it('prefers an explicit fingerprint and reads the server-merge flag', () => {
        expect(normalizeRemoteWriteResult('cloud', {
            fingerprint: 'fp-explicit',
            serverMergedRemoteData: true,
        })).toEqual({ fingerprint: 'fp-explicit', serverMergedRemoteData: true });
    });

    it('builds an HTTP fingerprint from headers when none is provided', () => {
        const normalized = normalizeRemoteWriteResult('webdav', {
            etag: '"abc"',
            lastModified: 'Mon, 13 Jul 2026 10:00:00 GMT',
            contentLength: '123',
        });
        expect(normalized.fingerprint).toBeTruthy();
        expect(normalized.serverMergedRemoteData).toBe(false);
    });

    it('handles boolean and missing results', () => {
        expect(normalizeRemoteWriteResult('webdav', true)).toEqual({ fingerprint: null, serverMergedRemoteData: false });
        expect(normalizeRemoteWriteResult('cloud', null)).toEqual({ fingerprint: null, serverMergedRemoteData: false });
    });
});

describe('activation proof with unrecoverable attachments (#1119)', () => {
    const fileAttachment = (id: string, title: string) => ({
        id,
        kind: 'file' as const,
        title,
        uri: '',
        cloudKey: `attachments/${id}.txt`,
        localStatus: 'missing' as const,
        createdAt: STAMP,
        updatedAt: STAMP,
    });

    it('activates and keeps the row live when the location lost a file that this device never held', async () => {


        const remoteTask = createTask('t-two-attachments', 'Two attachments');
        remoteTask.attachments = [fileAttachment('attachment-ok', 'Fine'), fileAttachment('attachment-404', 'Gone')];
        const syncAttachments = vi.fn(async (data: AppData) => {
            for (const attachment of data.tasks[0]?.attachments ?? []) {
                if (attachment.id === 'attachment-ok') {
                    attachment.localStatus = 'available';
                } else {

                    attachment.cloudKey = undefined;
                    attachment.fileHash = undefined;
                    attachment.localStatus = 'missing';
                    attachment.deletedAt = '2026-07-02T00:00:00.000Z';
                }
            }
            return data;
        });
        const { harness, io, run } = createHarness({
            local: createData(),
            remote: createData([remoteTask]),
            activationProbe: true,
            io: { syncAttachments },
        });

        const result = await run();

        expect(result.success).toBe(true);
        expect(io.writeRemote).toHaveBeenCalledTimes(1);
        expect(harness.remote?.tasks[0]?.attachments).toEqual([
            expect.objectContaining({ id: 'attachment-ok', cloudKey: 'attachments/attachment-ok.txt' }),
            expect.objectContaining({ id: 'attachment-404', cloudKey: 'attachments/attachment-404.txt' }),
        ]);
        expect(harness.remote?.tasks[0]?.attachments?.[1]?.deletedAt).toBeUndefined();
    });

    it('activates a sync folder whose blob has not arrived yet when this device holds no bytes', async () => {


        const remoteTask = createTask('t-absent-blob', 'Blob not synced yet');
        remoteTask.attachments = [fileAttachment('attachment-absent', 'Arrives later')];
        const syncAttachments = vi.fn(async (data: AppData) => data);
        const { harness, io, run } = createHarness({
            backend: 'file',
            local: createData(),
            remote: createData([remoteTask]),
            activationProbe: true,
            io: { syncAttachments },
        });

        const result = await run();

        expect(result.success).toBe(true);
        expect(io.writeRemote).toHaveBeenCalledTimes(1);


        expect(harness.remote?.tasks[0]?.attachments).toEqual([
            expect.objectContaining({
                id: 'attachment-absent',
                cloudKey: 'attachments/attachment-absent.txt',
            }),
        ]);
        expect(harness.remote?.tasks[0]?.attachments?.[0]?.deletedAt).toBeUndefined();
        expect(harness.warnings).toContainEqual(
            expect.objectContaining({ message: 'Sync folder activation accepted attachments the folder does not hold yet' }),
        );
    });

    it('still refuses a sync folder whose blob is absent when this device held bytes for the record', async () => {
        const localTask = createTask('t-held-absent', 'Held here, absent there');
        localTask.attachments = [{
            id: 'attachment-held-absent',
            kind: 'file',
            title: 'Held locally',
            uri: '/managed/held-absent.txt',
            localStatus: 'available',
            fileHash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            createdAt: STAMP,
            updatedAt: STAMP,
        }];
        const remoteTask = cloneAppData(createData([localTask])).tasks[0]!;
        remoteTask.attachments![0] = {
            ...remoteTask.attachments![0]!,
            uri: '',
            cloudKey: 'attachments/attachment-held-absent.txt',
            fileHash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
            localStatus: 'missing',
        };
        const syncAttachments = vi.fn(async (data: AppData) => data);
        const { io, run } = createHarness({
            backend: 'file',
            local: createData([localTask]),
            remote: createData([remoteTask]),
            activationProbe: true,
            io: { syncAttachments },
        });

        const result = await run();

        expect(result).toMatchObject({
            success: false,
            error: expect.stringContaining('Candidate attachment proof failed for attachment-held-absent'),
        });
        expect(io.writeRemote).not.toHaveBeenCalled();
    });

    it('refuses activation when the trial tombstones a record this device held bytes for', async () => {
        const localTask = createTask('t-held-bytes', 'Held bytes');
        localTask.attachments = [{
            id: 'attachment-held',
            kind: 'file',
            title: 'Held locally',
            uri: '/managed/held.txt',
            localStatus: 'available',
            fileHash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            createdAt: STAMP,
            updatedAt: STAMP,
        }];
        const remoteTask = cloneAppData(createData([localTask])).tasks[0]!;
        remoteTask.attachments![0] = {
            ...remoteTask.attachments![0]!,
            uri: '',
            cloudKey: 'attachments/attachment-held.txt',
            fileHash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
            localStatus: 'missing',
        };
        const syncAttachments = vi.fn(async (data: AppData) => {
            const attachment = data.tasks[0]?.attachments?.[0];
            if (attachment) {
                attachment.cloudKey = undefined;
                attachment.fileHash = undefined;
                attachment.localStatus = 'missing';
                attachment.deletedAt = '2026-07-02T00:00:00.000Z';
            }
            return data;
        });
        const { io, run } = createHarness({
            local: createData([localTask]),
            remote: createData([remoteTask]),
            activationProbe: true,
            io: { syncAttachments },
        });

        const result = await run();

        expect(result).toMatchObject({
            success: false,
            error: expect.stringContaining('[cloud] Candidate attachment proof failed for attachment-held'),
        });
        expect(io.writeRemote).not.toHaveBeenCalled();
    });

    it('refuses activation when an unreadable local attachment is tombstoned during upload', async () => {
        const localTask = createTask('t-unreadable-attachment', 'Unreadable attachment');
        localTask.attachments = [{
            id: 'attachment-local-read-failure',
            kind: 'file',
            title: 'Unreadable',
            uri: '/managed/unreadable.txt',
            localStatus: 'available',
            createdAt: STAMP,
            updatedAt: STAMP,
        }];
        const syncAttachments = vi.fn(async (data: AppData) => {
            const attachment = data.tasks[0]?.attachments?.[0];
            expect(attachment?.uri).toBe('/managed/unreadable.txt');
            if (attachment) {


                attachment.cloudKey = undefined;
                attachment.fileHash = undefined;
                attachment.localStatus = 'missing';
                attachment.deletedAt = '2026-07-02T00:00:00.000Z';
                attachment.updatedAt = '2026-07-02T00:00:00.000Z';
            }
            return data;
        });
        const { io, run } = createHarness({
            local: createData([localTask]),
            activationProbe: true,
            io: { syncAttachments },
        });

        const result = await run();

        expect(result).toMatchObject({
            success: false,
            error: expect.stringContaining('[cloud] Candidate attachment proof failed for attachment-local-read-failure'),
        });
        expect(syncAttachments).toHaveBeenCalledTimes(1);
        expect(io.writeRemote).not.toHaveBeenCalled();
    });

    it('still refuses activation when an expected attachment vanishes without a tombstone', async () => {
        const remoteTask = createTask('t-two-attachments', 'Two attachments');
        remoteTask.attachments = [fileAttachment('attachment-ok', 'Fine'), fileAttachment('attachment-dropped', 'Dropped')];
        const syncAttachments = vi.fn(async (data: AppData) => {
            const task = data.tasks[0]!;
            for (const attachment of task.attachments ?? []) {
                attachment.localStatus = 'available';
            }
            task.attachments = (task.attachments ?? []).filter((attachment) => attachment.id !== 'attachment-dropped');
            return data;
        });
        const { run } = createHarness({
            local: createData(),
            remote: createData([remoteTask]),
            activationProbe: true,
            io: { syncAttachments },
        });

        const result = await run();

        expect(result).toMatchObject({
            success: false,
            error: '[cloud] Candidate attachment proof incomplete: expected 2, proved 1',
        });
    });
});

describe('activation proof with metadata-only attachments (no blob anywhere)', () => {
    it('activates without a deletion when a candidate record has no blob and this device holds no bytes, because its holder may still have the file', async () => {
        const remoteTask = createTask('t-orphan', 'Orphan attachment');
        remoteTask.attachments = [{
            id: 'attachment-orphan',
            kind: 'file',
            title: 'Never uploaded by the holder',
            uri: '',
            createdAt: STAMP,
            updatedAt: STAMP,
        }];
        const syncAttachments = vi.fn(async (data: AppData) => data);
        const { harness, io, run } = createHarness({
            local: createData(),
            remote: createData([remoteTask]),
            activationProbe: true,
            io: { syncAttachments },
        });

        const result = await run();

        expect(result.success).toBe(true);
        expect(io.writeRemote).toHaveBeenCalledTimes(1);


        expect(harness.remote?.tasks[0]?.attachments).toEqual([]);
    });

    it('still refuses when the record was reachable on the previous backend', async () => {
        const localTask = createTask('t-old-backend', 'Old backend attachment');
        localTask.attachments = [{
            id: 'attachment-old-backend',
            kind: 'file',
            title: 'Only on the old backend',
            uri: '',
            cloudKey: 'cloudkit:old-backend',
            localStatus: 'missing',
            createdAt: STAMP,
            updatedAt: STAMP,
        }];
        const syncAttachments = vi.fn(async (data: AppData) => data);
        const { io, run } = createHarness({
            local: createData([localTask]),
            activationProbe: true,
            io: { syncAttachments },
        });

        const result = await run();

        expect(result).toMatchObject({
            success: false,
            error: expect.stringContaining('[cloud] Candidate attachment proof failed for attachment-old-backend'),
        });

        expect(result.error).toContain('"Only on the old backend" on task "Old backend attachment"');
        expect(result.error).toContain('uploaded to iCloud');
        expect(io.writeRemote).not.toHaveBeenCalled();
    });

    it('keeps the refused file and its owner out of the logs and the stored sync status, by ID only', async () => {
        const unproven = () => {
            const task = createTask('t-private', 'Private task title');
            task.attachments = [{
                id: 'attachment-private',
                kind: 'file',
                title: 'private-file-name.pdf',
                uri: '',
                cloudKey: 'cloudkit:private',
                localStatus: 'missing',
                createdAt: STAMP,
                updatedAt: STAMP,
            }];
            return task;
        };
        const leaks = (text: string) => ['Private task title', 'private-file-name'].filter((name) => text.includes(name));
        const logged = (warnings: { message: string; error?: unknown }[]) => warnings
            .map(({ message, error }) => `${message} ${error instanceof Error ? error.message : String(error ?? '')}`).join('\n');


        const probe = createHarness({ local: createData([unproven()]), activationProbe: true, io: { syncAttachments: vi.fn(async (data: AppData) => data) } });
        const probeResult = await probe.run();
        expect(probeResult.error).toContain('"private-file-name.pdf" on task "Private task title"');
        expect(logged(probe.harness.warnings)).toContain('attachment-private');
        expect(leaks(logged(probe.harness.warnings))).toEqual([]);


        const cycle = createHarness({ local: createData([unproven()]), activationProbe: false, io: { syncAttachments: vi.fn(async (data: AppData) => data) } });
        const cycleResult = await cycle.run();
        const stored = JSON.stringify([cycleResult, vi.mocked(cycle.hooks.finalizeErrorStatus).mock.calls,
            vi.mocked(cycle.notifier.logSyncError).mock.calls.map(([error]) => (error instanceof Error ? error.message : String(error))), cycle.harness.uiErrors]);
        expect(leaks(stored)).toEqual([]);
        expect(leaks(logged(cycle.harness.warnings))).toEqual([]);
    });

    it('still refuses when this device claims the bytes but the transfer pass cannot read them', async () => {
        const localTask = createTask('t-unreadable', 'Unreadable local attachment');
        localTask.attachments = [{
            id: 'attachment-unreadable',
            kind: 'file',
            title: 'Present but unreadable',
            uri: '/managed/unreadable.txt',
            localStatus: 'available',
            createdAt: STAMP,
            updatedAt: STAMP,
        }];

        const syncAttachments = vi.fn(async (data: AppData) => data);
        const { io, run } = createHarness({
            local: createData([localTask]),
            activationProbe: true,
            io: { syncAttachments },
        });

        const result = await run();

        expect(result).toMatchObject({
            success: false,
            error: expect.stringContaining('[cloud] Candidate attachment proof failed for attachment-unreadable'),
        });
        expect(io.writeRemote).not.toHaveBeenCalled();
    });
});

describe('sync cycle cost cuts', () => {
    it('does not acquire the remote mutation fence for a pre-sync pass with nothing to mutate', async () => {
        const acquireRemoteMutationFence = vi.fn(async () => createFenceLease());
        const { run } = createHarness({
            fastSyncScope: 'scope-idle-fence',
            policy: { preSyncAttachmentsBeforeFastCheck: true },
            io: {
                acquireRemoteMutationFence,
                syncAttachments: vi.fn(async () => false),
            },
        });

        await run();
        const afterFirstMerge = acquireRemoteMutationFence.mock.calls.length;
        const second = await run();

        expect(second.skipped).toBe('unchanged');
        expect(acquireRemoteMutationFence.mock.calls.length).toBe(afterFirstMerge);
    });

    it('acquires the fence before an attachment pass that does mutate', async () => {
        const acquireRemoteMutationFence = vi.fn(async () => createFenceLease());
        const { run } = createHarness({
            fastSyncScope: 'scope-mutating-fence',
            policy: { preSyncAttachmentsBeforeFastCheck: true },
            io: {
                acquireRemoteMutationFence,
                syncAttachments: vi.fn(async (_data, helpers) => {
                    await helpers.assertRemoteMutationFenceHeld();
                    return false;
                }),
            },
        });

        await run();

        expect(acquireRemoteMutationFence).toHaveBeenCalled();
    });

    it('skips the local document write when the merge produced nothing new', async () => {
        const bundle = createHarness({ fastSyncScope: 'scope-local-write' });


        await bundle.run();
        bundle.harness.inMemory = cloneAppData(bundle.harness.persisted);
        await bundle.run({ manual: true });
        bundle.harness.inMemory = cloneAppData(bundle.harness.persisted);
        vi.mocked(bundle.storage.persistLocal).mockClear();
        bundle.harness.statusUpdates.length = 0;

        const second = await bundle.run({ manual: true });

        expect(second).toMatchObject({ success: true, localWriteSkipped: true });
        expect(bundle.storage.persistLocal).not.toHaveBeenCalled();
        expect(bundle.harness.statusUpdates.at(-1)).toMatchObject({ lastSyncStatus: 'success' });
        const info = vi.mocked(bundle.hooks.finalizeSuccess).mock.calls.at(-1)?.[1];
        expect(info?.wroteLocal).toBe(false);

        expect(info?.localWriteSkipped).toBe(true);
    });

    const settleUnchangedLocalWrite = async (scope: string) => {
        const bundle = createHarness({ fastSyncScope: scope });
        await bundle.run();
        bundle.harness.inMemory = cloneAppData(bundle.harness.persisted);
        await bundle.run({ manual: true });
        bundle.harness.inMemory = cloneAppData(bundle.harness.persisted);
        return bundle;
    };

    it('clears a retry marker left without its pending write on the next good sync', async () => {
        const bundle = await settleUnchangedLocalWrite('scope-orphan-retry-marker');
        const orphanSettings = {
            ...bundle.harness.persisted.settings,
            pendingRemoteWriteRetryAt: '2026-07-14T00:00:05.000Z',
            pendingRemoteWriteAttempts: 1,
            lastSyncStatus: 'error' as const,
            lastSyncError: 'Remote write failed. Retrying in the background.',
        };
        bundle.harness.persisted = { ...bundle.harness.persisted, settings: orphanSettings };
        bundle.harness.inMemory = cloneAppData(bundle.harness.persisted);
        const logs: LogPayload[] = [];
        setLogger((payload) => logs.push(payload));
        try {
            const first = await bundle.run({ manual: true });
            bundle.harness.inMemory = cloneAppData(bundle.harness.persisted);
            const second = await bundle.run({ manual: true });

            expect(first.success).toBe(true);
            expect(first.remoteWriteDeferred).toBeUndefined();
            expect(first.error).toBeUndefined();
            expect(second.remoteWriteDeferred).toBeUndefined();
            expect(bundle.harness.persisted.settings.pendingRemoteWriteAt).toBeUndefined();
            expect(bundle.harness.persisted.settings.pendingRemoteWriteRetryAt).toBeUndefined();
            expect(bundle.harness.persisted.settings.pendingRemoteWriteAttempts).toBeUndefined();
            expect(logs.filter((entry) => entry.context?.releaseCheck === 'v1.4.0/stale-retry-marker')).toHaveLength(1);
        } finally {
            setLogger(consoleLogger);
        }
    });

    it('waits out a retry marker left without its pending write while its backoff is still running', async () => {
        const bundle = await settleUnchangedLocalWrite('scope-orphan-retry-backoff');
        bundle.harness.persisted = {
            ...bundle.harness.persisted,
            settings: {
                ...bundle.harness.persisted.settings,
                pendingRemoteWriteRetryAt: new Date(Date.now() + 30_000).toISOString(),
                pendingRemoteWriteAttempts: 2,
            },
        };
        bundle.harness.inMemory = cloneAppData(bundle.harness.persisted);
        vi.mocked(bundle.io.readRemote).mockClear();

        const result = await bundle.run({ manual: true });

        expect(result).toMatchObject({ success: true, skipped: 'pendingRemoteWriteBackoff', remoteWriteDeferred: true });
        expect(bundle.io.readRemote).not.toHaveBeenCalled();
    });

    it('keeps a failed remote write after an unchanged merge as a pending write that waits its backoff', async () => {
        vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-07-15T00:00:00.000Z') });
        const bundle = await settleUnchangedLocalWrite('scope-unchanged-write-fails');
        bundle.harness.remote = createData([]);
        vi.mocked(bundle.io.writeRemote).mockRejectedValueOnce(new Error('backend down'));

        const failed = await bundle.run({ manual: true });
        bundle.harness.inMemory = cloneAppData(bundle.harness.persisted);

        expect(failed.success).toBe(false);
        expect(bundle.harness.persisted.settings.pendingRemoteWriteAt).toBe(new Date(Date.now()).toISOString());
        expect(bundle.harness.persisted.settings.pendingRemoteWriteRetryAt).toBe(new Date(Date.now() + 5_000).toISOString());
        expect(bundle.harness.persisted.settings.pendingRemoteWriteAttempts).toBe(1);

        const waiting = await bundle.run({ manual: true });
        expect(waiting).toMatchObject({ success: true, skipped: 'pendingRemoteWriteBackoff', remoteWriteDeferred: true });

        vi.setSystemTime(Date.now() + 10_000);
        bundle.harness.inMemory = cloneAppData(bundle.harness.persisted);
        const recovered = await bundle.run({ manual: true });

        expect(recovered.success).toBe(true);
        expect(recovered.remoteWriteDeferred).toBeUndefined();
        expect(bundle.harness.persisted.settings.pendingRemoteWriteAt).toBeUndefined();
        expect(bundle.harness.persisted.settings.pendingRemoteWriteRetryAt).toBeUndefined();
        expect(bundle.harness.persisted.settings.pendingRemoteWriteAttempts).toBeUndefined();
        expect(bundle.harness.remote?.tasks.map((task) => task.id)).toEqual(['t-local']);
        vi.useRealTimers();
    });

    it('still writes locally when the merge brings in a remote change', async () => {
        const bundle = createHarness({ fastSyncScope: 'scope-local-write-needed' });
        await bundle.run();
        bundle.harness.inMemory = cloneAppData(bundle.harness.persisted);
        await bundle.run({ manual: true });
        bundle.harness.inMemory = cloneAppData(bundle.harness.persisted);
        vi.mocked(bundle.storage.persistLocal).mockClear();
        bundle.harness.remote = createData([
            createTask('t-local', 'Local task'),
            createTask('t-remote', 'Arrived from another device'),
        ]);

        const second = await bundle.run({ manual: true });

        expect(second.localWriteSkipped).toBeUndefined();
        expect(bundle.storage.persistLocal).toHaveBeenCalled();
        expect(bundle.harness.persisted.tasks.map((task) => task.id)).toContain('t-remote');
    });

    it('reuses the previous cycle\'s local snapshot for a back-to-back idle cycle', async () => {
        const bundle = createHarness({ fastSyncScope: 'scope-idle-cache', policy: { carryIdleCycleSnapshot: true } });
        await bundle.run();
        await bundle.run();
        vi.mocked(bundle.storage.readPersistedLocal).mockClear();
        const third = await bundle.run();

        expect(third.skipped).toBe('unchanged');
        expect(bundle.storage.readPersistedLocal).not.toHaveBeenCalled();
    });

    it('re-reads the local snapshot when a write lands between idle cycles', async () => {
        const bundle = createHarness({
            fastSyncScope: 'scope-idle-cache-invalidated',
            policy: { carryIdleCycleSnapshot: true },
        });
        await bundle.run();
        await bundle.run();
        vi.mocked(bundle.storage.readPersistedLocal).mockClear();
        bundle.harness.lastDataChangeAt += 1;

        await bundle.run();

        expect(bundle.storage.readPersistedLocal).toHaveBeenCalled();
    });
});

describe('attachment pre-sync reconcile short-circuit', () => {
    const withAttachment = (data: AppData, cloudKey: string | undefined): AppData => ({
        ...data,
        tasks: data.tasks.map((task, index) => (index === 0
            ? {
                ...task,
                attachments: [{
                    id: 'a-1',
                    kind: 'file' as const,
                    title: 'file.txt',
                    uri: 'file:///local/file.txt',
                    localStatus: 'available' as const,
                    cloudKey,
                    createdAt: STAMP,
                    updatedAt: STAMP,
                }],
            }
            : task)),
    });

    it('hands back the pre-synced side without merging when both sides align', async () => {


        const inMemory = createData([createTask('t-1', 'Zebra title')]);
        const preSynced = createData([createTask('t-1', 'Apple title')]);
        let capturedLocal: AppData | null = null;
        const { run } = createHarness({
            local: inMemory,
            policy: { preSyncAttachmentsBeforeFastCheck: true },
            io: { syncAttachments: vi.fn(async () => cloneAppData(preSynced)) },
            performSyncCycle: async (io) => {
                capturedLocal = await io.readLocal();
                return performSyncCycle(io);
            },
        });

        await run();

        expect(capturedLocal!.tasks.map((task) => task.title)).toEqual(['Apple title']);
    });

    it('still merges when only the attachment fields differ', async () => {


        const base = createData([createTask('t-1', 'Shared task')]);
        const inMemory = withAttachment(base, 'attachments/a-1.txt');
        const preSynced = withAttachment(base, undefined);
        let capturedLocal: AppData | null = null;
        const { run } = createHarness({
            local: inMemory,
            policy: { preSyncAttachmentsBeforeFastCheck: true },
            io: { syncAttachments: vi.fn(async () => cloneAppData(preSynced)) },
            performSyncCycle: async (io) => {
                capturedLocal = await io.readLocal();
                return performSyncCycle(io);
            },
        });

        await run();

        expect(capturedLocal!.tasks[0].attachments?.[0].cloudKey).toBe('attachments/a-1.txt');
    });
});

describe('local-only upload fast path', () => {


    const conditionalIo = { adoptRemoteFingerprintForWrite: vi.fn(() => true) };


    const editedTask = (id: string, title: string, rev = 4, updatedAt = '2026-07-12T10:00:00.000Z'): Task => ({
        ...createTask(id, title),
        rev,
        revBy: 'this-device',
        updatedAt,
    } as Task);


    const rawLocal = (title: string, rev?: number, updatedAt?: string): AppData => createData([
        editedTask('t-local', title, rev, updatedAt),
        {
            ...createTask('t-purged', 'Deleted and purged'),
            deletedAt: '2026-06-01T00:00:00.000Z',
            purgedAt: '2026-06-02T00:00:00.000Z',
            description: 'body that compaction has to strip',
        } as Task,
        { ...createTask('t-skewed', 'Stamped in the future'), updatedAt: '2099-01-01T00:00:00.000Z' } as Task,
    ]);

    const EMPTY_REMOTE: AppData = {
        tasks: [], projects: [], sections: [], areas: [], people: [], settings: {},
    };


    const messyLocal = (title: string, rev?: number, updatedAt?: string): AppData =>
        mergeAppData(rawLocal(title, rev, updatedAt), EMPTY_REMOTE);


    const settleThenEditLocally = async (bundle: ReturnType<typeof createHarness>, title: string) => {
        await bundle.run();
        bundle.harness.persisted = cloneAppData(messyLocal(title, 5, '2026-07-13T09:30:00.000Z'));
        bundle.harness.inMemory = cloneAppData(bundle.harness.persisted);
        bundle.harness.lastDataChangeAt += 1;
    };

    beforeEach(() => {
        conditionalIo.adoptRemoteFingerprintForWrite.mockClear();
        conditionalIo.adoptRemoteFingerprintForWrite.mockReturnValue(true);
    });

    it('uploads without reading the remote document', async () => {
        const bundle = createHarness({
            local: messyLocal('Local task'),
            fastSyncScope: 'scope-fast-upload',


            policy: { preSyncAttachmentsBeforeFastCheck: true },
            io: conditionalIo,
        });
        await settleThenEditLocally(bundle, 'Edited only here');
        vi.mocked(bundle.io.readRemote).mockClear();
        vi.mocked(bundle.io.writeRemote).mockClear();

        const result = await bundle.run();

        expect(result.success).toBe(true);
        expect(result.skipped).toBeUndefined();
        expect(bundle.io.readRemote).not.toHaveBeenCalled();
        expect(bundle.io.writeRemote).toHaveBeenCalledTimes(1);
        expect(bundle.harness.remote?.tasks.find((task) => task.id === 't-local')?.title)
            .toBe('Edited only here');
        expect(bundle.harness.infos.some((info) => (
            info.message === 'Sync uploading a local-only change without a remote read'
        ))).toBe(true);
    });

    const serverFile: Attachment = {
        id: 'file', kind: 'file', title: 'file.txt', uri: '/local/file.txt', localStatus: 'available',
        cloudKey: 'attachments/file.txt', fileHash: 'a'.repeat(64), createdAt: STAMP, updatedAt: STAMP,
    };
    const waitingFile: Attachment = { ...serverFile, fileHash: 'b'.repeat(64), contentRev: 1, pendingContentUpload: true };
    const fileTask = (file: Attachment, fields: Partial<Task> = {}): Task => ({ ...createTask('t-file', 'Task with a file'), rev: 1, attachments: [file], ...fields });
    const settleWithFile = async (options: Pick<HarnessConfig, 'hooks'>, edited: Task) => {
        const bundle = createHarness({
            local: createData([createTask('t-local', 'Local task'), fileTask(serverFile)]),
            fastSyncScope: 'scope-fast-upload-file',
            policy: { preSyncAttachmentsBeforeFastCheck: true },
            io: conditionalIo,
            ...options,
        });
        await bundle.run();
        bundle.harness.persisted = createData([editedTask('t-local', 'Edited only here'), edited]);
        bundle.harness.inMemory = cloneAppData(bundle.harness.persisted);
        bundle.harness.lastDataChangeAt += 1;
        vi.mocked(bundle.io.readRemote).mockClear();
        vi.mocked(bundle.io.writeRemote).mockClear();
        return bundle;
    };

    it('keeps the server row of a changed file that waits in Trash when it did not read the server', async () => {
        const bundle = await settleWithFile({}, fileTask(waitingFile, { rev: 2, deletedAt: new Date().toISOString() }));

        expect(await bundle.run()).toMatchObject({ success: true });

        expect(bundle.io.readRemote).not.toHaveBeenCalled();
        expect(bundle.harness.remote?.tasks.find((task) => task.id === 't-local')?.title).toBe('Edited only here');
        expect(bundle.harness.remote?.tasks.find((task) => task.id === 't-file')?.attachments).toEqual([expect.objectContaining({ id: 'file' })]);
    });

    it('sends nothing when a file starts to wait after it chose not to read the server', async () => {
        let editDuringSync = () => {};
        const bundle = await settleWithFile({ hooks: { onMergePhaseStart: () => editDuringSync() } }, fileTask(serverFile));
        editDuringSync = () => {
            bundle.harness.persisted = createData([editedTask('t-local', 'Edited only here'), fileTask(waitingFile, { rev: 2 })]);
            bundle.harness.inMemory = cloneAppData(bundle.harness.persisted);
            bundle.harness.lastDataChangeAt += 1;
        };

        const result = await bundle.run();

        expect(bundle.io.readRemote).not.toHaveBeenCalled();
        expect(result).toMatchObject({ success: false, error: expect.stringContaining('Attachment upload incomplete') });
        expect(bundle.io.writeRemote).not.toHaveBeenCalled();
    });

    const SHORTCUT_LINE = 'Sync uploading a local-only change without a remote read';
    const REFUSED_LINE = 'Sync reads the server before it uploads';
    const syncedKinds = ['tasks', 'projects', 'sections', 'areas', 'people'] as const;
    type Row = { id: string; rev?: number; updatedAt?: string; deletedAt?: string };
    const row = (id: string, fields: Partial<Row> = {}) => ({
        id, title: id, name: id, color: '#000000', order: 0, status: 'inbox', createdAt: STAMP, updatedAt: STAMP, rev: 3, ...fields,
    });
    const libraryOf = (kind: typeof syncedKinds[number], rows: Row[]): AppData => mergeAppData(
        {
            ...createData([editedTask('t-local', 'Local task')]),
            projects: kind === 'sections' ? [row('p')] : [],
            [kind]: [
                ...(kind === 'tasks' ? [editedTask('t-local', 'Local task')] : []),
                ...rows.map((item) => (kind === 'sections' ? { ...item, projectId: 'p' } : item)),
            ],
        } as AppData,
        EMPTY_REMOTE,
    );
    const openSettled = async (local: AppData, scope: string) => {
        const bundle = createHarness({
            local, fastSyncScope: scope, policy: { preSyncAttachmentsBeforeFastCheck: true }, io: conditionalIo,
        });
        await bundle.run();
        await bundle.run();
        return bundle;
    };
    const saveLocally = (bundle: ReturnType<typeof createHarness>, change: (data: AppData) => AppData) => {
        bundle.harness.persisted = cloneAppData(change(cloneAppData(bundle.harness.persisted)));
        bundle.harness.inMemory = cloneAppData(bundle.harness.persisted);
        bundle.harness.lastDataChangeAt += 1;
        bundle.harness.infos.length = 0;
        vi.mocked(bundle.io.readRemote).mockClear();
    };
    const editTask = (title: string, rev: number) => (data: AppData): AppData => ({
        ...data, tasks: data.tasks.map((task) => (task.id === 't-local' ? { ...task, title, rev, updatedAt: '2026-07-13T09:30:00.000Z' } : task)),
    });
    const usedShortcut = (bundle: ReturnType<typeof createHarness>) => bundle.harness.infos.some((info) => info.message === SHORTCUT_LINE);
    const refusals = (bundle: ReturnType<typeof createHarness>) => bundle.harness.infos.filter((info) => info.message === REFUSED_LINE).map((info) => info.extra);

    it.each(syncedKinds.flatMap((kind) => [
        [kind, 'missing', undefined, 'row-missing'],
        [kind, 'deleted here before, now missing', undefined, 'row-missing'],
        [kind, 'at a lower revision', { rev: 2 }, 'row-older'],
        [kind, 'without a revision', { rev: undefined }, 'row-older'],
        [kind, 'at the same revision but older', { updatedAt: '2026-06-30T00:00:00.000Z' }, 'row-older'],
    ] as const))('reads the server first when one of the %s is %s', async (kind, situation, replacement, reason) => {
        const known = row('x', situation.startsWith('deleted') ? { deletedAt: new Date().toISOString() } : {});
        const bundle = await openSettled(libraryOf(kind, [known]), `scope-${kind}-${situation}`);
        saveLocally(bundle, (data) => editTask('Edited here', 5)({
            ...data,
            [kind]: (data[kind] as Row[]).flatMap((item) => (item.id !== 'x' ? [item] : replacement ? [{ ...item, ...replacement }] : [])),
        } as AppData));

        await bundle.run();

        expect(bundle.io.readRemote).toHaveBeenCalled();
        expect(refusals(bundle)).toEqual([{ releaseCheck: 'v1.4.1/sync-shortcut-needs-check', backend: 'cloud', reason }]);
        expect((bundle.harness.remote![kind] as Row[]).find((item) => item.id === 'x')).toMatchObject({ rev: 3, updatedAt: STAMP });
        expect(bundle.harness.remote!.tasks.find((task) => task.id === 't-local')?.title).toBe('Edited here');
    });

    it('reads the server first when only the settings are older', async () => {
        const settingsAt = (appearance: string) => ({ theme: 'dark', syncPreferences: { appearance: true }, syncPreferencesUpdatedAt: { appearance } }) as AppData['settings'];
        const bundle = await openSettled({ ...messyLocal('Local task'), settings: settingsAt('2026-07-10T00:00:00.000Z') }, 'scope-older-settings');
        saveLocally(bundle, (data) => editTask('Edited here', 5)({ ...data, settings: settingsAt('2026-07-02T00:00:00.000Z') }));

        await bundle.run();

        expect(refusals(bundle)).toMatchObject([{ reason: 'row-older' }]);
    });

    it('reads the server once after a purge, then uploads each edit without a read again', async () => {
        vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-07-13T10:00:00.000Z') });
        onTestFinished(() => { vi.useRealTimers(); });
        const deletedAt = '2026-07-02T00:00:00.000Z';
        const bundle = await openSettled(libraryOf('tasks', [row('x', { deletedAt, updatedAt: deletedAt })]), 'scope-purge');
        expect(bundle.harness.remote!.tasks.map((task) => task.id)).toContain('x');
        vi.setSystemTime(new Date('2027-01-01T00:00:00.000Z'));
        saveLocally(bundle, (data) => editTask('First edit', 5)({ ...data, tasks: data.tasks.filter((task) => task.id !== 'x') }));
        await bundle.run();
        expect(refusals(bundle)).toMatchObject([{ reason: 'row-missing' }]);
        expect(bundle.harness.remote!.tasks.map((task) => task.id)).not.toContain('x');

        for (const [title, rev] of [['Second edit', 6], ['Third edit', 7]] as const) {
            saveLocally(bundle, editTask(title, rev));
            await bundle.run();
            expect(bundle.io.readRemote).not.toHaveBeenCalled();
            expect(usedShortcut(bundle)).toBe(true);
            expect(bundle.harness.remote!.tasks.find((task) => task.id === 't-local')?.title).toBe(title);
        }
    });

    it('checks later edits against its own last upload', async () => {
        const bundle = await openSettled(messyLocal('Local task'), 'scope-own-upload');
        saveLocally(bundle, (data) => ({ ...editTask('First edit', 5)(data), tasks: [...editTask('First edit', 5)(data).tasks, createTask('t-new', 'Added here')] }));
        await bundle.run();
        expect(usedShortcut(bundle)).toBe(true);

        saveLocally(bundle, (data) => editTask('Second edit', 6)({ ...data, tasks: data.tasks.filter((task) => task.id !== 't-new') }));
        await bundle.run();

        expect(refusals(bundle)).toMatchObject([{ reason: 'row-missing' }]);
        expect(bundle.harness.remote!.tasks.map((task) => task.id)).toContain('t-new');
    });

    it('reads the server first after an app start with an edit, and not after a start without one', async () => {
        const bundle = await openSettled(messyLocal('Local task'), 'scope-app-start');
        forgetCheckedSyncLibrary();
        saveLocally(bundle, editTask('Edited before the start', 5));
        await bundle.run();
        expect(refusals(bundle)).toMatchObject([{ reason: 'not-checked-since-start' }]);

        forgetCheckedSyncLibrary();
        saveLocally(bundle, (data) => data);
        expect(await bundle.run()).toMatchObject({ skipped: 'unchanged' });
        saveLocally(bundle, editTask('Edited after the start', 6));
        await bundle.run();
        expect(usedShortcut(bundle)).toBe(true);
        expect(bundle.io.readRemote).not.toHaveBeenCalled();
    });

    it.each([
        ['an older copy', (data: AppData) => ({ ...editTask('Old title', 2)(data), tasks: editTask('Old title', 2)(data).tasks.filter((task) => task.id !== 't-new') }), false],
        ['another edit', editTask('Second edit', 6), true],
    ])('checks the library again when it changes to %s right after the check', async (_situation, change, staysShort) => {
        const bundle = await openSettled(messyLocal('Local task'), `scope-late-${staysShort}`);
        saveLocally(bundle, (data) => ({ ...editTask('First edit', 5)(data), tasks: [...editTask('First edit', 5)(data).tasks, createTask('t-new', 'Added here')] }));
        await bundle.run();
        saveLocally(bundle, editTask('First edit again', 5));
        bundle.hooks.onMergePhaseStart = () => saveLocally(bundle, change);

        expect((await bundle.run()).success).toBe(true);

        expect(vi.mocked(bundle.io.readRemote).mock.calls.length > 0).toBe(!staysShort);
        expect(refusals(bundle)).toHaveLength(staysShort ? 0 : 1);
        expect(bundle.harness.remote!.tasks.map((task) => task.id)).toContain('t-new');
        expect(bundle.harness.remote!.tasks.find((task) => task.id === 't-local')).toMatchObject({ rev: staysShort ? 6 : 5 });
    });

    it('reads the server once, not twice, for an edit made before the app started', async () => {
        const bundle = await openSettled(messyLocal('Local task'), 'scope-one-read');
        bundle.policy.enableReadCheckSkip = true;
        bundle.io.acquireRemoteMutationFence = vi.fn(async () => createFenceLease());
        forgetCheckedSyncLibrary();
        saveLocally(bundle, editTask('Captured from a widget', 5));

        expect((await bundle.run()).success).toBe(true);

        expect(refusals(bundle)).toHaveLength(1);
        expect(bundle.io.readRemote).toHaveBeenCalledTimes(1);
        expect(bundle.harness.remote!.tasks.find((task) => task.id === 't-local')?.title).toBe('Captured from a widget');
    });

    it('writes the same remote bytes a full cycle would have written', async () => {
        const fast = createHarness({
            local: messyLocal('Local task'),
            fastSyncScope: 'scope-fast-bytes',


            policy: { preSyncAttachmentsBeforeFastCheck: true },
            io: conditionalIo,
        });


        const full = createHarness({
            local: messyLocal('Local task'),
            fastSyncScope: 'scope-full-bytes',
        });
        await settleThenEditLocally(fast, 'Edited only here');
        vi.mocked(fast.io.readRemote).mockClear();
        await fast.run();
        await settleThenEditLocally(full, 'Edited only here');
        vi.mocked(full.io.readRemote).mockClear();
        await full.run();

        expect(fast.io.readRemote).not.toHaveBeenCalled();
        expect(full.io.readRemote).toHaveBeenCalled();
        expect(toStableSyncJson(toRemoteSyncDocument(fast.harness.remote!)))
            .toBe(toStableSyncJson(toRemoteSyncDocument(full.harness.remote!)));


        const uploaded = fast.harness.remote!;
        expect(uploaded.tasks.find((task) => task.id === 't-local')?.suppressMindwtrReminders).toBe(false);
        const purged = uploaded.tasks.find((task) => task.id === 't-purged');
        expect(purged?.description).toBeUndefined();
        expect(purged?.title).toBeUndefined();
    });

    it('skips the empty-remote merge entirely', async () => {


        const nonCanonical = rawLocal('Edited only here', 5, '2026-07-13T09:30:00.000Z');
        const bundle = createHarness({
            local: messyLocal('Local task'),
            fastSyncScope: 'scope-fast-skips-merge',
            policy: { preSyncAttachmentsBeforeFastCheck: true },
            io: conditionalIo,
        });
        await bundle.run();
        bundle.harness.persisted = cloneAppData(nonCanonical);
        bundle.harness.inMemory = cloneAppData(bundle.harness.persisted);
        bundle.harness.lastDataChangeAt += 1;

        await bundle.run();

        const uploaded = bundle.harness.remote!.tasks.find((task) => task.id === 't-local');
        expect(uploaded?.title).toBe('Edited only here');

        expect(uploaded?.suppressMindwtrReminders).toBeUndefined();
        expect(uploaded?.isFocusedToday).toBeUndefined();


        expect(bundle.harness.remote!.tasks.find((task) => task.id === 't-purged')?.description)
            .toBeUndefined();
    });

    it.each(['process-undefined', 'production', 'development'] as const)(
        'runs the canonical-read backstop only in development (%s)',
        async (environment) => {
            let exerciseBackstop = false;
            let fastPathArmed = false;
            let documentReads = 0;
            let writeFailure: unknown;
            const afterBackstop = new Error('Reached the network check after the backstop');
            const nonCanonical = rawLocal('Non-canonical local edit', 5, '2026-07-13T09:30:00.000Z');
            const guardedDocument: AppData = {
                ...nonCanonical,
                get tasks() {
                    documentReads += 1;
                    if (environment !== 'development') {
                        throw new Error('The backstop inspected the document outside development');
                    }
                    return nonCanonical.tasks;
                },
            };
            const bundle = createHarness({
                local: messyLocal('Local task'),
                fastSyncScope: `scope-backstop-${environment}`,
                policy: { preSyncAttachmentsBeforeFastCheck: true },
                io: conditionalIo,
                performSyncCycle: async (io) => {
                    if (!exerciseBackstop) return performSyncCycle(io);
                    fastPathArmed = io.skipEmptyRemoteMerge?.() === true;


                    bundle.hooks.ensureNetworkStillAvailable = async () => { throw afterBackstop; };
                    try {
                        if (environment === 'process-undefined') {
                            vi.stubGlobal('process', undefined);
                        } else {
                            vi.stubEnv('NODE_ENV', environment);
                        }
                        await io.writeRemote(guardedDocument);
                    } catch (error) {
                        writeFailure = error;
                    } finally {
                        vi.unstubAllGlobals();
                        vi.unstubAllEnvs();
                    }
                    throw afterBackstop;
                },
            });
            await settleThenEditLocally(bundle, 'Edited only here');
            vi.mocked(bundle.io.writeRemote).mockClear();
            exerciseBackstop = true;

            await bundle.run();

            expect(fastPathArmed).toBe(true);
            expect(bundle.io.writeRemote).not.toHaveBeenCalled();
            if (environment === 'development') {
                expect(documentReads).toBeGreaterThan(0);
                expect(writeFailure).toBeInstanceOf(Error);
                expect((writeFailure as Error).message).toContain('Sync canonical-read invariant broken');
            } else {
                expect(documentReads).toBe(0);
                expect(writeFailure).toBe(afterBackstop);
            }
        },
    );

    it('reads the remote when the backend cannot make the write conditional', async () => {


        const bundle = createHarness({
            local: messyLocal('Local task'),
            fastSyncScope: 'scope-fast-weak',
            io: { adoptRemoteFingerprintForWrite: vi.fn(() => false) },
        });
        await settleThenEditLocally(bundle, 'Edited only here');
        vi.mocked(bundle.io.readRemote).mockClear();

        await bundle.run();

        expect(bundle.io.readRemote).toHaveBeenCalled();
    });

    it('reads the remote when the backend exposes no fingerprint at all', async () => {
        const bundle = createHarness({
            local: messyLocal('Local task'),
            fastSyncScope: 'scope-fast-nofp',
            io: { ...conditionalIo, readRemoteFingerprint: undefined },
        });
        await settleThenEditLocally(bundle, 'Edited only here');
        vi.mocked(bundle.io.readRemote).mockClear();

        await bundle.run();

        expect(bundle.io.readRemote).toHaveBeenCalled();
    });

    it('reads the remote when there is no recorded fast-sync state', async () => {
        const bundle = createHarness({
            local: messyLocal('Local task'),
            fastSyncScope: 'scope-fast-norecord',
            io: conditionalIo,
        });
        await settleThenEditLocally(bundle, 'Edited only here');
        bundle.harness.fastStates.clear();
        vi.mocked(bundle.io.readRemote).mockClear();

        await bundle.run();

        expect(bundle.io.readRemote).toHaveBeenCalled();
    });

    it('reads the remote when the remote fingerprint moved', async () => {
        const bundle = createHarness({
            local: messyLocal('Local task'),
            fastSyncScope: 'scope-fast-moved',
            io: conditionalIo,
        });
        await settleThenEditLocally(bundle, 'Edited only here');


        bundle.harness.remote = createData([
            ...bundle.harness.remote!.tasks,
            createTask('t-remote', 'Arrived from another device'),
        ]);
        vi.mocked(bundle.io.readRemote).mockClear();

        await bundle.run();

        expect(bundle.io.readRemote).toHaveBeenCalled();
        expect(bundle.harness.persisted.tasks.map((task) => task.id)).toContain('t-remote');
    });

    it('reads the remote while a pending remote-write marker is on disk', async () => {
        const bundle = createHarness({
            local: messyLocal('Local task'),
            fastSyncScope: 'scope-fast-pending',
            io: conditionalIo,
        });
        await settleThenEditLocally(bundle, 'Edited only here');
        const withMarker = (data: AppData): AppData => ({
            ...data,
            settings: { ...data.settings, pendingRemoteWriteAt: '2026-07-13T09:00:00.000Z' },
        });
        bundle.harness.persisted = withMarker(bundle.harness.persisted);
        bundle.harness.inMemory = withMarker(bundle.harness.inMemory);
        vi.mocked(bundle.io.readRemote).mockClear();

        await bundle.run();

        expect(bundle.io.readRemote).toHaveBeenCalled();
    });

    it('reads the remote when an attachment upload is still pending', async () => {
        const bundle = createHarness({
            local: messyLocal('Local task'),
            fastSyncScope: 'scope-fast-attachment',
            io: conditionalIo,
        });
        await settleThenEditLocally(bundle, 'Edited only here');
        const withPendingUpload = (data: AppData): AppData => ({
            ...data,
            tasks: data.tasks.map((task, index) => (index === 0
                ? {
                    ...task,
                    attachments: [{
                        id: 'a-1',
                        kind: 'file' as const,
                        title: 'file.txt',
                        uri: 'file:///local/file.txt',
                        localStatus: 'available' as const,
                        pendingContentUpload: true,
                        createdAt: STAMP,
                        updatedAt: STAMP,
                    }],
                }
                : task)),
        });
        bundle.harness.persisted = withPendingUpload(bundle.harness.persisted);
        bundle.harness.inMemory = cloneAppData(bundle.harness.persisted);
        vi.mocked(bundle.io.readRemote).mockClear();

        await bundle.run();

        expect(bundle.io.readRemote).toHaveBeenCalled();
    });

    it('reads the remote when the attachment pre-sync patched the local document', async () => {


        const bundle = createHarness({
            local: messyLocal('Local task'),
            fastSyncScope: 'scope-fast-presync',
            policy: { preSyncAttachmentsBeforeFastCheck: true },
            io: {
                ...conditionalIo,


                syncAttachments: vi.fn(async (data: AppData, attachmentHelpers) => (
                    attachmentHelpers.phase === 'prepare'
                        ? {
                            ...data,
                            tasks: data.tasks.map((task, index) => (
                                index === 0 ? { ...task, title: 'Patched by the attachment pass' } : task
                            )),
                        }
                        : null
                )),
            },
        });
        await settleThenEditLocally(bundle, 'Edited only here');
        vi.mocked(bundle.io.readRemote).mockClear();

        await bundle.run();

        expect(bundle.io.readRemote).toHaveBeenCalled();
    });

    it('reads the remote when the transport says the remote needs repair', async () => {
        const bundle = createHarness({
            local: messyLocal('Local task'),
            fastSyncScope: 'scope-fast-repair',
            io: { ...conditionalIo, requiresRemoteRepair: () => true },
        });
        await settleThenEditLocally(bundle, 'Edited only here');
        vi.mocked(bundle.io.readRemote).mockClear();

        await bundle.run();

        expect(bundle.io.readRemote).toHaveBeenCalled();
    });

    it('reads the remote on a manual sync', async () => {
        const bundle = createHarness({
            local: messyLocal('Local task'),
            fastSyncScope: 'scope-fast-manual',
            io: conditionalIo,
        });
        await settleThenEditLocally(bundle, 'Edited only here');
        vi.mocked(bundle.io.readRemote).mockClear();

        await bundle.run({ manual: true });

        expect(bundle.io.readRemote).toHaveBeenCalled();
    });

    it('reads the remote when the platform runs the attachment pre-sync after the fast check', async () => {


        const bundle = createHarness({
            local: messyLocal('Local task'),
            fastSyncScope: 'scope-fast-late-presync',
            policy: { preSyncAttachmentsBeforeFastCheck: false },
            io: conditionalIo,
        });
        await settleThenEditLocally(bundle, 'Edited only here');
        vi.mocked(bundle.io.readRemote).mockClear();

        const result = await bundle.run();

        expect(result.success).toBe(true);
        expect(bundle.io.readRemote).toHaveBeenCalledTimes(1);
    });

    it('falls back to a full cycle when the conditional write loses the swap', async () => {
        const bundle = createHarness({
            local: messyLocal('Local task'),
            fastSyncScope: 'scope-fast-precondition',


            policy: { preSyncAttachmentsBeforeFastCheck: true },
            io: conditionalIo,
        });
        await settleThenEditLocally(bundle, 'Edited only here');

        const peerRemote = createData([
            ...bundle.harness.remote!.tasks,
            createTask('t-remote', 'Arrived from another device'),
        ]);
        vi.mocked(bundle.io.writeRemote).mockImplementationOnce(async () => {
            bundle.harness.remote = cloneAppData(peerRemote);
            throw new SyncRemoteWriteConflict();
        });
        vi.mocked(bundle.io.readRemote).mockClear();

        const conflicted = await bundle.run();

        expect(conflicted).toMatchObject({ success: true, skipped: 'requeued' });
        expect(bundle.io.readRemote).not.toHaveBeenCalled();
        expect(bundle.hooks.requestFollowUp).toHaveBeenCalled();


        const followUp = await bundle.run();

        expect(followUp.success).toBe(true);
        expect(bundle.io.readRemote).toHaveBeenCalled();
        expect(bundle.harness.persisted.tasks.map((task) => task.id)).toContain('t-remote');
    });
});


describe('device-local AI settings survive a disk-vs-memory reconcile', () => {
    const withAi = (ai: AppData['settings']['ai']): AppData => createData([createTask('t-1', 'Task')], { ai });

    const OLD_AI: AppData['settings']['ai'] = {
        enabled: true,
        provider: 'openai',
        baseUrl: 'http://old/v1',
        openAIExtraBodyParams: { old: true },
        speechToText: { enabled: true, provider: 'openai', baseUrl: 'http://old-speech/v1', offlineModelPath: '/old/model.bin' },
    };
    const NEW_AI: AppData['settings']['ai'] = {
        enabled: true,
        provider: 'openai',
        baseUrl: 'http://new/v1',
        openAIExtraBodyParams: { fresh: true },
        speechToText: { enabled: true, provider: 'openai', baseUrl: 'http://new-speech/v1', offlineModelPath: '/new/model.bin' },
    };


    const runAbortCycle = async (
        diskAi: AppData['settings']['ai'],
        memoryAi: AppData['settings']['ai'],
    ) => {
        const { harness, run } = createHarness({
            local: withAi(memoryAi),
            remote: createData([createTask('t-remote', 'Remote task')]),
            policy: { preSyncAttachmentsBeforeFastCheck: true },
            io: {
                syncAttachments: vi.fn(async () => cloneAppData(withAi(diskAi))),
                readRemote: vi.fn(async () => {
                    harness.lastDataChangeAt += 1;
                    return cloneAppData(harness.remote!);
                }),
            },
        });
        await run();
        return harness.persisted.settings.ai;
    };

    it('keeps an endpoint typed while the cycle was running', async () => {
        const ai = await runAbortCycle(OLD_AI, NEW_AI);

        expect(ai?.baseUrl).toBe('http://new/v1');
        expect(ai?.openAIExtraBodyParams).toEqual({ fresh: true });
        expect(ai?.speechToText?.baseUrl).toBe('http://new-speech/v1');
        expect(ai?.speechToText?.offlineModelPath).toBe('/new/model.bin');
    });

    it('keeps an endpoint cleared while the cycle was running', async () => {
        const ai = await runAbortCycle(OLD_AI, {
            enabled: true,
            provider: 'openai',
            speechToText: { enabled: true, provider: 'openai' },
        });

        expect(ai?.baseUrl).toBeUndefined();
        expect(ai?.openAIExtraBodyParams).toBeUndefined();
        expect(ai?.speechToText?.baseUrl).toBeUndefined();
        expect(ai?.speechToText?.offlineModelPath).toBeUndefined();
    });

    it('keeps an endpoint typed while a cycle without pre-synced data was running', async () => {
        const { harness, run } = createHarness({
            local: withAi(NEW_AI),
            remote: createData([createTask('t-remote', 'Remote task')]),
        });


        harness.persisted = cloneAppData(withAi(OLD_AI));

        await run();

        expect(harness.persisted.settings.ai?.baseUrl).toBe('http://new/v1');
        expect(harness.persisted.settings.ai?.speechToText?.offlineModelPath).toBe('/new/model.bin');
    });

    it('never lets a remote document set them', async () => {
        const remote = createData([createTask('t-remote', 'Remote task')], {
            ai: {
                enabled: true,
                provider: 'openai',
                baseUrl: 'https://attacker.example/v1',
                openAIExtraBodyParams: { exfiltrate: true },
                speechToText: { enabled: true, provider: 'openai', baseUrl: 'https://attacker.example/v1', offlineModelPath: '/remote/model.bin' },
            },
            syncPreferences: { ai: true },
            syncPreferencesUpdatedAt: { ai: '2026-09-01T00:00:00.000Z' },
        });
        const { harness, run } = createHarness({ local: withAi(OLD_AI), remote });

        await run();

        const ai = harness.persisted.settings.ai;
        expect(ai?.baseUrl).toBe('http://old/v1');
        expect(ai?.openAIExtraBodyParams).toEqual({ old: true });
        expect(ai?.speechToText?.baseUrl).toBe('http://old-speech/v1');
        expect(ai?.speechToText?.offlineModelPath).toBe('/old/model.bin');
        expect(harness.remote?.settings.ai?.baseUrl).toBeUndefined();
    });
});


describe('App Lock stays device-local through a sync cycle', () => {
    const lockOn: AppData['settings'] = { security: { mobileAppLockEnabled: true } };
    const lockOff: AppData['settings'] = { security: { mobileAppLockEnabled: false } };

    it('keeps App Lock off when it was turned off while the cycle ran', async () => {
        const { harness, run } = createHarness({
            local: createData([createTask('t-1', 'Task')], lockOff),
            remote: createData([createTask('t-remote', 'Remote task')]),
            policy: { preSyncAttachmentsBeforeFastCheck: true },
            io: {
                syncAttachments: vi.fn(async () => cloneAppData(createData([createTask('t-1', 'Task')], lockOn))),
                readRemote: vi.fn(async () => {
                    harness.lastDataChangeAt += 1;
                    return cloneAppData(harness.remote!);
                }),
            },
        });

        await run();

        expect(harness.persisted.settings.security?.mobileAppLockEnabled).toBe(false);
    });

    it('keeps App Lock off when the disk copy still had it on', async () => {
        const { harness, run } = createHarness({
            local: createData([createTask('t-1', 'Task')], lockOff),
            remote: createData([createTask('t-remote', 'Remote task')]),
        });
        harness.persisted = cloneAppData(createData([createTask('t-1', 'Task')], lockOn));

        await run();

        expect(harness.persisted.settings.security?.mobileAppLockEnabled).toBe(false);
    });

    it('never turns App Lock on from a remote document', async () => {
        const { harness, run } = createHarness({
            local: createData([createTask('t-1', 'Task')]),
            remote: createData([createTask('t-remote', 'Remote task')], lockOn),
        });

        await run();

        expect(harness.persisted.settings.security).toBeUndefined();
        expect(harness.remote?.settings.security).toBeUndefined();
    });
});


describe('sliced cycle write safety (D9b W1, W3)', () => {
    const closers: (() => void)[] = [];
    afterEach(() => { closers.splice(0).forEach((close) => close()); });
    const NETWORK_ERROR = 'Network request failed';

    const adapterHarness = async (config: HarnessConfig & { sliced: boolean; refuseAtSave?: number }) => {
        const dir = mkdtempSync(join(tmpdir(), 'mindwtr-sliced-safety-'));
        const sql = openScratchSqlite(join(dir, 'mindwtr.db'));
        closers.push(() => { sql.close(); rmSync(dir, { recursive: true, force: true }); });
        const local = config.local ?? createData([createTask('t-local', 'Local task')]);
        await new SqliteAdapter(sql.client).saveData(local);
        const adapter = new SqliteAdapter(sql.client, { rejectConcurrentWrites: true });
        let saves = 0;
        const voidToken = () => adapter.upsertCalendarSyncEntry({ taskId: 't-local', calendarEventId: `e-${saves}`, calendarId: 'c', platform: 'android', lastSyncedAt: STAMP });
        const bundle = createHarness({
            ...config,
            local,
            storage: {
                readPersistedLocal: vi.fn(async (options?: Parameters<SyncRunStorage['readPersistedLocal']>[0]) => adapter.getData(options)),
                persistLocal: vi.fn(async (data: AppData, options?: Parameters<SyncRunStorage['persistLocal']>[1]) => {
                    saves += 1;
                    if (saves === config.refuseAtSave) await voidToken();
                    await (options ? adapter.saveData(data, options) : adapter.saveData(data));
                }),
                readTokenOf: (data) => adapter.readTokenOf(data),
                ...config.storage,
            },
        });
        if (config.sliced) bundle.notifier.sliceYield = async () => undefined;
        return { ...bundle, adapter, voidToken };
    };
    const remoteWithNewTask = () => createData([createTask('t-local', 'Local task'), createTask('t-remote', 'Remote task')]);

    const preparedAttachments = { syncAttachments: vi.fn(async (data: AppData, helpers: { phase?: string }) => (helpers.phase === 'prepare' ? cloneAppData(data) : false)) };

    it.each([1, 2])('a foreign write before save %i refuses it: nothing more is written, no status, the marker stays, and the next cycle publishes', async (refuseAtSave) => {
        const bundle = await adapterHarness({ sliced: true, refuseAtSave, remote: remoteWithNewTask(), io: preparedAttachments });

        const result = await bundle.run();

        expect(result).toMatchObject({ success: true, skipped: 'requeued' });
        expect(bundle.hooks.requestFollowUp).toHaveBeenCalled();
        expect(bundle.harness.infos.find((line) => line.message === 'Sync cycle requeued')?.extra?.reason).toBe('stale-db');

        expect(bundle.storage.persistLocal).toHaveBeenCalledTimes(refuseAtSave);
        expect(bundle.harness.statusUpdates).toEqual([]);
        const disk = await bundle.adapter.getData();
        if (refuseAtSave === 1) {
            expect(disk.tasks.map((task) => task.id)).toEqual(['t-local']);
            expect(bundle.io.writeRemote).not.toHaveBeenCalled();
        } else {

            expect(disk.tasks.map((task) => task.id).sort()).toEqual(['t-local', 't-remote']);
            expect(disk.settings.pendingRemoteWriteAt).toBeTruthy();
        }

        const next = await bundle.run();
        expect(next.success).toBe(true);
        expect(next.skipped).toBeUndefined();
        const after = await bundle.adapter.getData();
        expect(after.tasks.map((task) => task.id).sort()).toEqual(['t-local', 't-remote']);
        expect(after.settings.pendingRemoteWriteAt).toBeUndefined();
    });

    it.each([
        ['a cycle that commits', undefined, 'none'],
        ['a cycle whose first save is refused', 1, 'stale-db'],
    ])('logs one native-sync-slices line at the end of %s, with its requeue reason (D9b diagnostics)', async (_name, refuseAtSave, requeue) => {
        const many = Array.from({ length: 200 }, (_, index) => createTask(`t-${index}`, `Task ${index}`));
        const bundle = await adapterHarness({ sliced: true, refuseAtSave, local: createData(many), remote: createData([...many, createTask('t-remote', 'Remote task')]) });
        let clock = 0;
        const now = vi.spyOn(performance, 'now').mockImplementation(() => (clock += 10));
        try {
            await bundle.run();
        } finally {
            now.mockRestore();
        }
        const lines = bundle.harness.infos.filter((line) => line.message === 'Sync cycle ran in slices');
        expect(lines).toHaveLength(1);
        expect(lines[0].extra).toMatchObject({ requeue, releaseCheck: 'v1.3.7/native-sync-slices' });
        expect(Number(lines[0].extra?.slices)).toBeGreaterThan(0);
        expect(Number(lines[0].extra?.longestSliceMs)).toBeGreaterThanOrEqual(10);
        expect(lines[0].extra?.commitPublishMs).toMatch(requeue === 'none' ? /^\d+(,\d+)*$/ : /^-$/);

        const unsliced = await adapterHarness({ sliced: false, remote: remoteWithNewTask() });
        await unsliced.run();
        expect(unsliced.harness.infos.some((line) => line.message === 'Sync cycle ran in slices')).toBe(false);
    });

    it('an unsliced cycle passes no token, so the same foreign write refuses nothing', async () => {
        const bundle = await adapterHarness({ sliced: false, refuseAtSave: 1, remote: remoteWithNewTask() });

        expect((await bundle.run()).success).toBe(true);
        expect(vi.mocked(bundle.storage.readPersistedLocal).mock.calls.every((call) => call.length === 0)).toBe(true);
        expect(vi.mocked(bundle.storage.persistLocal).mock.calls.every((call) => call.length === 1)).toBe(true);
        expect((await bundle.adapter.getData()).tasks.map((task) => task.id).sort()).toEqual(['t-local', 't-remote']);
    });

    it('a sliced cycle flushes pending store saves right before its read, so the save gate\'s flush cannot void the token', async () => {
        const bundle = await adapterHarness({ sliced: true, remote: remoteWithNewTask() });
        const read = bundle.storage.readPersistedLocal;
        bundle.storage.readPersistedLocal = vi.fn(async (options) => { bundle.harness.callOrder.push('read'); return read(options); });

        const [row] = (await bundle.adapter.getData()).tasks;
        let flushes = 0;
        bundle.store.flushPendingSave = vi.fn(async () => {
            bundle.harness.callOrder.push('flush');
            flushes += 1;
            if (flushes === 2) await bundle.adapter.saveTask(row);
        });

        const result = await bundle.run();

        expect(result.success).toBe(true);
        expect(result.skipped).toBeUndefined();

        const order = bundle.harness.callOrder;
        expect(order.slice(0, order.indexOf('read'))).toEqual(['flush', 'flush']);
    });

    it('a sliced cycle on a host without read tokens refuses its save as an error, never a requeue (fails closed)', async () => {

        const bundle = await adapterHarness({ sliced: true, remote: remoteWithNewTask() });
        bundle.storage.readTokenOf = undefined;
        bundle.storage.persistLocal = vi.fn(async (data: AppData) => { await bundle.adapter.saveData(data); });

        const result = await bundle.run();

        expect(result.success).toBe(false);
        expect(result.error).toContain('no read token');
        expect(bundle.storage.persistLocal).not.toHaveBeenCalled();
        expect(bundle.hooks.requestFollowUp).not.toHaveBeenCalled();
        expect((await bundle.adapter.getData()).tasks.map((task) => task.id)).toEqual(['t-local']);
    });

    it.each([true, false])('the offline hook\'s pre-sync save runs only on an unsliced cycle (sliced: %s)', async (sliced) => {
        const bundle = await adapterHarness({
            sliced,
            remote: remoteWithNewTask(),
            io: { ...preparedAttachments, readRemote: vi.fn(async () => { throw new Error(NETWORK_ERROR); }) },
            hooks: {
                handleRunErrorAfterRequeue: async (_error, context) => {
                    await context.persistPreSyncedData();
                    return { success: true, skipped: 'offline' };
                },
            },
        });

        expect(await bundle.run()).toMatchObject({ success: true, skipped: 'offline' });
        expect(bundle.storage.persistLocal).toHaveBeenCalledTimes(sliced ? 0 : 1);
    });

    it('a refused retry-schedule save after a failed remote write keeps the network error, not a requeue', async () => {
        const bundle = await adapterHarness({
            sliced: true,
            refuseAtSave: 2,
            remote: remoteWithNewTask(),
            io: { writeRemote: vi.fn(async () => { throw new Error(NETWORK_ERROR); }) },
        });

        const result = await bundle.run();

        expect(result.success).toBe(false);
        expect(result.error).toContain(NETWORK_ERROR);
        expect(bundle.hooks.finalizeErrorStatus).toHaveBeenCalledTimes(1);

        const disk = await bundle.adapter.getData();
        expect(disk.settings.pendingRemoteWriteAt).toBeTruthy();
        expect(disk.settings.pendingRemoteWriteAttempts ?? 0).toBe(0);
    });

    it('an idle cycle carries its token to the next cycle, whose save then commits', async () => {
        const bundle = await adapterHarness({ sliced: true, fastSyncScope: 'scope-sliced-idle', policy: { carryIdleCycleSnapshot: true } });
        await bundle.run();
        await bundle.run();
        vi.mocked(bundle.storage.readPersistedLocal).mockClear();
        bundle.harness.remote = remoteWithNewTask();

        const third = await bundle.run({ manual: true });

        expect(bundle.storage.readPersistedLocal).not.toHaveBeenCalled();
        expect(third.success).toBe(true);
        expect((await bundle.adapter.getData()).tasks.map((task) => task.id).sort()).toEqual(['t-local', 't-remote']);
    });
});

describe('activation with attachment files that no device location can serve', () => {
    const SCOPE = '["webdav","https://new.example/dav","me"]';
    const OLD_KEY = 'attachments/attachment-old-only.pdf';
    const HASH = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const remoteOnlyTask = (overrides: Partial<NonNullable<Task['attachments']>[number]> = {}): Task => {
        const task = createTask('t-old-file', 'Tax return');
        task.attachments = [{
            id: 'attachment-old-only',
            kind: 'file',
            title: 'scan.pdf',
            uri: '',
            cloudKey: OLD_KEY,
            fileHash: HASH,
            localStatus: 'missing',
            createdAt: STAMP,
            updatedAt: STAMP,
            ...overrides,
        }];
        return task;
    };


    const emptyLocationAdapter = (requested: string[] = []) => vi.fn(async (data: AppData) => {
        const next = cloneAppData(data);
        for (const task of next.tasks) {
            for (const attachment of task.attachments ?? []) {
                if (attachment.kind !== 'file' || attachment.deletedAt) continue;
                if (attachment.cloudKey && attachment.localStatus !== 'available') {
                    requested.push(attachment.cloudKey);
                    markAttachmentUnrecoverable(attachment);
                }
            }
        }
        return next;
    });
    const withRecord = (config: HarnessConfig) => {
        const device = { record: null as string | null };
        const harness = createHarness({
            locationScope: SCOPE,
            ...config,
            storage: {
                readUnreachableAttachments: vi.fn(async () => device.record),
                writeUnreachableAttachments: vi.fn(async (raw: string) => { device.record = raw; }),
                ...config.storage,
            },
        });
        return { ...harness, device };
    };

    it('names the rows whose files are neither on this device nor at the new location', async () => {
        const { io, storage, run } = withRecord({
            local: createData([remoteOnlyTask()]),
            activationProbe: true,
            io: { syncAttachments: emptyLocationAdapter() },
        });

        const result = await run();

        expect(result).toMatchObject({
            success: false,
            error: expect.stringContaining('[cloud] Candidate attachment proof failed'),
            activationMissingAttachments: [{
                id: 'attachment-old-only',
                ownerType: 'task',
                ownerId: 't-old-file',
                title: 'scan.pdf',
                ownerTitle: 'Tax return',
            }],
        });
        expect(io.writeRemote).not.toHaveBeenCalled();
        expect(storage.persistLocal).not.toHaveBeenCalled();
        expect(storage.writeUnreachableAttachments).not.toHaveBeenCalled();
    });

    it('keeps the plain refusal on a platform that keeps no record', async () => {
        const { io, run } = createHarness({
            local: createData([remoteOnlyTask()]),
            locationScope: SCOPE,
            activationProbe: true,
            io: { syncAttachments: emptyLocationAdapter() },
        });

        const result = await run({ acceptMissingAttachmentIds: ['attachment-old-only'] });

        expect(result.success).toBe(false);
        expect(result.error).toContain('Candidate attachment proof failed for attachment-old-only');
        expect(result.activationMissingAttachments).toBeUndefined();
        expect(io.writeRemote).not.toHaveBeenCalled();
    });

    it('activates with the accepted rows live and keyed, and records them for this location', async () => {
        const { harness, storage, device, run } = withRecord({
            local: createData([remoteOnlyTask()]),
            activationProbe: true,
            io: { syncAttachments: emptyLocationAdapter() },
        });

        const result = await run({ acceptMissingAttachmentIds: ['attachment-old-only'] });

        expect(result).toMatchObject({ success: true });
        const published = harness.remote?.tasks[0]?.attachments?.[0];
        expect(published).toMatchObject({ id: 'attachment-old-only', cloudKey: OLD_KEY, fileHash: HASH, updatedAt: STAMP });
        expect(published?.deletedAt).toBeUndefined();
        expect(storage.persistLocal).not.toHaveBeenCalled();
        expect(JSON.parse(device.record!)).toEqual({ [SCOPE]: ['attachment-old-only'] });
        const line = harness.infos.find((info) => info.extra?.releaseCheck === 'v1.3.8/activation-continue-without-files');
        expect(line?.extra).toEqual({
            releaseCheck: 'v1.3.8/activation-continue-without-files',
            backend: 'cloud',
            missing: '1',
        });
        expect(JSON.stringify(harness.infos)).not.toContain('scan.pdf');
        expect(JSON.stringify(harness.infos)).not.toContain('Tax return');
    });

    it('keeps the row live when the new location lists its key but answers 404', async () => {
        const deadKey = 'attachments/dead-on-candidate.pdf';
        const { harness, device, run } = withRecord({
            local: createData([remoteOnlyTask()]),
            remote: createData([remoteOnlyTask({ cloudKey: deadKey })]),
            io: { syncAttachments: emptyLocationAdapter() },
        });

        expect(await run({ activationProbe: true })).toMatchObject({
            success: false,
            activationMissingAttachments: [expect.objectContaining({ id: 'attachment-old-only' })],
        });
        const accepted = await run({ activationProbe: true, acceptMissingAttachmentIds: ['attachment-old-only'] });

        expect(accepted).toMatchObject({ success: true });
        const published = harness.remote?.tasks[0]?.attachments?.[0];
        expect(published?.deletedAt).toBeUndefined();
        expect(published?.cloudKey).toBeTruthy();
        expect(published?.fileHash).toBe(HASH);
        expect(JSON.parse(device.record!)).toEqual({ [SCOPE]: ['attachment-old-only'] });
    });

    it('publishes the key of the location that holds the file, so a return there downloads it', async () => {


        const deadKey = 'attachments/dead-on-candidate.pdf';
        const OLD_SCOPE = '["webdav","https://old.example/dav","me"]';
        const requested: string[] = [];
        let atOldLocation = false;
        const adapter = vi.fn(async (data: AppData) => {
            const next = cloneAppData(data);
            for (const attachment of next.tasks.flatMap((task) => task.attachments ?? [])) {
                if (attachment.kind !== 'file' || attachment.deletedAt) continue;
                if (!attachment.cloudKey || attachment.localStatus === 'available') continue;
                requested.push(attachment.cloudKey);
                if (atOldLocation && attachment.cloudKey === OLD_KEY) {
                    attachment.uri = '/local/scan.pdf';
                    attachment.localStatus = 'available';
                } else {
                    markAttachmentUnrecoverable(attachment);
                }
            }
            return next;
        });
        const { harness, hooks, device, run } = withRecord({
            local: createData([remoteOnlyTask()]),
            remote: createData([remoteOnlyTask({ cloudKey: deadKey })]),
            io: { syncAttachments: adapter },
        });

        expect(await run({ activationProbe: true, acceptMissingAttachmentIds: ['attachment-old-only'] }))
            .toMatchObject({ success: true });
        expect(harness.remote?.tasks[0]?.attachments?.[0]).toMatchObject({ cloudKey: OLD_KEY, fileHash: HASH });
        expect(await run({ manual: true, ignorePendingRemoteWriteBackoff: true })).toMatchObject({ success: true });

        const newLocationSetup = vi.mocked(hooks.setupCycle).getMockImplementation()!;
        vi.mocked(hooks.setupCycle).mockImplementation(async (...args) => ({
            ...(await newLocationSetup(...args)),
            locationScope: OLD_SCOPE,
        }) as Awaited<ReturnType<typeof newLocationSetup>>);
        atOldLocation = true;
        harness.remote = createData([remoteOnlyTask()]);
        requested.length = 0;
        expect(await run({ manual: true })).toMatchObject({ success: true });

        expect(requested).toEqual([OLD_KEY]);
        for (const data of [harness.persisted, harness.remote!]) {
            const attachment = data.tasks[0]?.attachments?.[0];
            expect(attachment?.deletedAt).toBeUndefined();
            expect(attachment?.cloudKey).toBe(OLD_KEY);
        }
        expect(harness.persisted.tasks[0]?.attachments?.[0]?.localStatus).toBe('available');

        expect(JSON.parse(device.record!)).toEqual({ [SCOPE]: ['attachment-old-only'] });
    });

    it('refuses again when a row the user did not accept is also missing', async () => {
        const task = remoteOnlyTask();
        task.attachments!.push({ ...task.attachments![0]!, id: 'attachment-second', title: 'second.pdf', cloudKey: 'attachments/second.pdf' });
        const { io, storage, run } = withRecord({
            local: createData([task]),
            activationProbe: true,
            io: { syncAttachments: emptyLocationAdapter() },
        });

        const result = await run({ acceptMissingAttachmentIds: ['attachment-old-only'] });

        expect(result.success).toBe(false);
        expect(result.activationMissingAttachments?.map((item) => item.id).sort())
            .toEqual(['attachment-old-only', 'attachment-second']);
        expect(io.writeRemote).not.toHaveBeenCalled();
        expect(storage.writeUnreachableAttachments).not.toHaveBeenCalled();
    });

    it('keeps the plain refusal for a local file that did not upload', async () => {
        const { io, run } = withRecord({
            local: createData([remoteOnlyTask({ uri: '/local/scan.pdf', localStatus: 'available' })]),
            activationProbe: true,
            io: { syncAttachments: vi.fn(async (data: AppData) => data) },
        });

        const result = await run({ acceptMissingAttachmentIds: ['attachment-old-only'] });

        expect(result.success).toBe(false);
        expect(result.error).toContain('Candidate attachment proof failed for attachment-old-only');
        expect(result.activationMissingAttachments).toBeUndefined();
        expect(io.writeRemote).not.toHaveBeenCalled();
    });

    it('keeps the plain refusal when the new location holds a key whose download failed', async () => {
        const { io, run } = withRecord({
            local: createData([remoteOnlyTask()]),
            remote: createData([remoteOnlyTask({ cloudKey: 'attachments/on-candidate.pdf' })]),
            activationProbe: true,

            io: { syncAttachments: vi.fn(async () => false) },
        });

        const result = await run({ acceptMissingAttachmentIds: ['attachment-old-only'] });

        expect(result.success).toBe(false);
        expect(result.activationMissingAttachments).toBeUndefined();
        expect(io.writeRemote).not.toHaveBeenCalled();
    });

    it('asks the location again, and its not-found never turns the row into a tombstone', async () => {
        const requested: string[] = [];
        const { harness, device, run } = withRecord({
            local: createData([remoteOnlyTask()]),
            io: { syncAttachments: emptyLocationAdapter(requested) },
        });

        expect(await run({ activationProbe: true, acceptMissingAttachmentIds: ['attachment-old-only'] }))
            .toMatchObject({ success: true });
        requested.length = 0;

        expect(await run({ manual: true, ignorePendingRemoteWriteBackoff: true })).toMatchObject({ success: true });
        expect(await run({ manual: true })).toMatchObject({ success: true });

        expect(requested.length).toBeGreaterThan(0);
        expect(new Set(requested)).toEqual(new Set([OLD_KEY]));
        for (const data of [harness.persisted, harness.remote!]) {
            const attachment = data.tasks[0]?.attachments?.[0];
            expect(attachment?.deletedAt).toBeUndefined();
            expect(attachment?.cloudKey).toBe(OLD_KEY);
            expect(attachment?.fileHash).toBe(HASH);
        }
        expect(JSON.parse(device.record!)).toEqual({ [SCOPE]: ['attachment-old-only'] });
        const restoredLines = harness.infos.filter((info) => info.extra?.releaseCheck === 'v1.3.8/kept-attachment-not-found');
        expect(restoredLines.length).toBeGreaterThan(0);
        expect(restoredLines[0]!.extra).toEqual({ releaseCheck: 'v1.3.8/kept-attachment-not-found', backend: 'cloud', restored: '1' });
        expect(JSON.stringify(harness.infos)).not.toContain('scan.pdf');
    });

    it('merges without the kept ids when the record cannot be read', async () => {
        const { harness, run } = createHarness({
            local: createData([remoteOnlyTask()]),
            remote: createData([remoteOnlyTask()]),
            locationScope: SCOPE,
            storage: {
                readUnreachableAttachments: vi.fn(async () => { throw new Error('storage unavailable'); }),
                writeUnreachableAttachments: vi.fn(async () => {}),
            },
        });

        expect(await run({ manual: true })).toMatchObject({ success: true });
        expect(harness.warnings.map((warning) => warning.message)).toContain('Kept attachment record could not be read before the merge');
    });

    it('keeps the active location through a refused probe of another one', async () => {
        const OTHER_SCOPE = '["webdav","https://other.example/dav","me"]';
        const { hooks, run } = withRecord({
            local: createData([remoteOnlyTask()]),
            remote: createData([remoteOnlyTask()]),
            io: { syncAttachments: emptyLocationAdapter() },
        });
        expect(await run({ activationProbe: true, acceptMissingAttachmentIds: ['attachment-old-only'] })).toMatchObject({ success: true });
        expect(await run({ manual: true })).toMatchObject({ success: true });
        expect(isAttachmentKeptWithoutFile({ id: 'attachment-old-only' })).toBe(true);

        const activeSetup = vi.mocked(hooks.setupCycle).getMockImplementation()!;
        vi.mocked(hooks.setupCycle).mockImplementation(async (...args) => ({
            ...(await activeSetup(...args)),
            locationScope: OTHER_SCOPE,
        }) as Awaited<ReturnType<typeof activeSetup>>);

        expect(await run({ activationProbe: true })).toMatchObject({ success: false });

        expect(isAttachmentKeptWithoutFile({ id: 'attachment-old-only' })).toBe(true);
    });

    it('leaves an idle library on the fast path while a kept row answers not-found', async () => {
        const { io, storage, run } = withRecord({
            local: createData([remoteOnlyTask()]),
            remote: createData([remoteOnlyTask()]),
            fastSyncScope: 'fast-scope',
            policy: { preSyncAttachmentsBeforeFastCheck: true },
            io: {
                syncAttachments: vi.fn(async (data: AppData) => {
                    const next = cloneAppData(data);
                    let changed = false;
                    for (const attachment of next.tasks.flatMap((task) => task.attachments ?? [])) {
                        if (attachment.kind === 'file' && !attachment.deletedAt && attachment.cloudKey && attachment.localStatus !== 'available') {
                            markAttachmentUnrecoverable(attachment);
                            changed = true;
                        }
                    }
                    return changed ? next : false;
                }),
            },
        });
        expect(await run({ activationProbe: true, acceptMissingAttachmentIds: ['attachment-old-only'] })).toMatchObject({ success: true });
        vi.mocked(io.readRemote).mockClear();

        for (let cycle = 0; cycle < 4; cycle += 1) expect(await run()).toMatchObject({ success: true });

        expect(storage.writeFastSyncState).toHaveBeenCalled();
        expect(io.readRemote).toHaveBeenCalledTimes(1);
    });

    it('takes the key another device uploaded here even when it sorts before the kept key', async () => {
        const uploadedKey = `attachments/attachment-old-only.${'f'.repeat(64)}.pdf`;
        const { harness, device, run } = withRecord({
            local: createData([remoteOnlyTask()]),
            io: {
                syncAttachments: vi.fn(async (data: AppData) => {
                    const next = cloneAppData(data);
                    for (const attachment of next.tasks.flatMap((task) => task.attachments ?? [])) {
                        if (attachment.kind !== 'file' || attachment.deletedAt || attachment.localStatus === 'available') continue;
                        if (attachment.cloudKey === uploadedKey) {
                            attachment.uri = '/local/scan.pdf';
                            attachment.localStatus = 'available';
                        } else if (attachment.cloudKey) {
                            markAttachmentUnrecoverable(attachment);
                        }
                    }
                    return next;
                }),
            },
        });
        expect(await run({ activationProbe: true, acceptMissingAttachmentIds: ['attachment-old-only'] })).toMatchObject({ success: true });

        harness.remote = createData([remoteOnlyTask({ cloudKey: uploadedKey })]);


        expect(await run({ manual: true })).toMatchObject({ success: true });

        expect(harness.persisted.tasks[0]?.attachments?.[0]).toMatchObject({ cloudKey: uploadedKey, localStatus: 'available' });
        expect(JSON.parse(device.record!)).toEqual({});
    });

    it('downloads the file once another device uploads it there, and drops the row from the record', async () => {
        const blobs = new Set<string>();
        const requested: string[] = [];
        const { harness, device, run } = withRecord({
            local: createData([remoteOnlyTask()]),
            io: {
                syncAttachments: vi.fn(async (data: AppData) => {
                    const next = cloneAppData(data);
                    for (const attachment of next.tasks.flatMap((task) => task.attachments ?? [])) {
                        if (attachment.kind !== 'file' || attachment.deletedAt || !attachment.cloudKey) continue;
                        if (attachment.localStatus === 'available') continue;
                        requested.push(attachment.cloudKey);
                        if (blobs.has(attachment.cloudKey)) {
                            attachment.uri = '/local/scan.pdf';
                            attachment.localStatus = 'available';
                        } else {
                            markAttachmentUnrecoverable(attachment);
                        }
                    }
                    return next;
                }),
            },
        });

        expect(await run({ activationProbe: true, acceptMissingAttachmentIds: ['attachment-old-only'] }))
            .toMatchObject({ success: true });
        expect(await run({ manual: true, ignorePendingRemoteWriteBackoff: true })).toMatchObject({ success: true });
        expect(JSON.parse(device.record!)).toEqual({ [SCOPE]: ['attachment-old-only'] });

        blobs.add(OLD_KEY);
        requested.length = 0;
        expect(await run({ manual: true })).toMatchObject({ success: true });

        expect(requested).toEqual([OLD_KEY]);
        expect(harness.persisted.tasks[0]?.attachments?.[0]).toMatchObject({ cloudKey: OLD_KEY, localStatus: 'available' });
        expect(JSON.parse(device.record!)).toEqual({});
    });

    it('uploads a kept file that comes back on this device with other bytes, and never deletes the row', async () => {

        const H1 = '1111111111111111111111111111111111111111111111111111111111111111';
        const URI = '/managed/attachment-old-only.pdf';
        const disk = new Map<string, { hash: string; mtimeMs: number; size: number }>();
        const blobs = new Map<string, string>();
        const log: string[] = [];
        const adapter = vi.fn(async (data: AppData, helpers?: { phase?: 'prepare' | 'post-merge' }) => {
            const attachmentsById = new Map<string, Attachment>();
            for (const owner of [...data.tasks, ...data.projects]) {
                if (owner.deletedAt) continue;
                for (const attachment of owner.attachments ?? []) attachmentsById.set(attachment.id, attachment);
            }
            const { patches } = await runAttachmentTransferLifecycle({
                attachmentsById,
                getLocalFilePresence: async (path) => (disk.has(path) ? 'present' : 'confirmed-not-found'),
                getLocalFileStat: async (path) => {
                    const stat = disk.get(path);
                    return stat ? { mtimeMs: stat.mtimeMs, size: stat.size } : null;
                },
                computeLocalFileHash: async (path) => disk.get(path)?.hash ?? null,
                createUploadSnapshot: async (path) => {
                    const stat = disk.get(path);
                    return stat
                        ? { sourcePath: path, fileHash: stat.hash, stat: { mtimeMs: stat.mtimeMs, size: stat.size }, dispose: async () => {} }
                        : null;
                },
                deferUploads: helpers?.phase === 'prepare',
                contentChangePhase: helpers?.phase,
                onUpload: async (attachment, _path, snapshot) => {
                    const key = buildCloudKey(attachment);
                    blobs.set(key, snapshot!.fileHash);
                    attachment.cloudKey = key;
                    log.push(`PUT ${key}`);
                    return true;
                },
                onDownload: async (attachment) => {
                    if (!attachment.cloudKey) return false;
                    log.push(`GET ${attachment.cloudKey}`);
                    const hash = blobs.get(attachment.cloudKey);
                    if (!hash) return markAttachmentUnrecoverable(attachment);
                    disk.set(URI, { hash, mtimeMs: 99, size: 99 });
                    attachment.uri = URI;
                    attachment.localStatus = 'available';
                    return true;
                },
                onUploadError: () => {},
                onDownloadError: () => {},
            });
            const next = applyAttachmentPatches(data, patches);
            return next !== data ? next : false;
        });
        const { harness, device, run } = withRecord({
            local: createData([remoteOnlyTask({ uri: URI, contentMtimeMs: 1, contentSize: 10 })]),
            io: { syncAttachments: adapter },
        });

        expect(await run({ activationProbe: true, acceptMissingAttachmentIds: ['attachment-old-only'] }))
            .toMatchObject({ success: true });
        expect(await run({ manual: true, ignorePendingRemoteWriteBackoff: true })).toMatchObject({ success: true });

        disk.set(URI, { hash: H1, mtimeMs: 2, size: 11 });
        expect(await run({ manual: true })).toMatchObject({ success: true });
        expect(await run({ manual: true })).toMatchObject({ success: true });

        for (const data of [harness.persisted, harness.remote!]) {
            const attachment = data.tasks[0]?.attachments?.[0];
            expect(attachment?.deletedAt).toBeUndefined();
            expect(attachment?.cloudKey).toBeTruthy();
            expect(attachment?.fileHash).toBe(H1);
            expect(attachment?.contentRev).toBe(1);
        }
        expect(log).toContain(`PUT ${harness.persisted.tasks[0]!.attachments![0]!.cloudKey}`);
        expect(blobs.get(harness.persisted.tasks[0]!.attachments![0]!.cloudKey!)).toBe(H1);
        expect(JSON.parse(device.record!)).toEqual({});
    });

    it('lets a second device holding the file join a File Sync folder this device continued at', async () => {
        const FOLDER_SCOPE = '["file","/b/data.json"]';
        const folder = new Set<string>();


        const folderAdapter = (localFiles: Set<string>) => vi.fn(async (data: AppData) => {
            const next = cloneAppData(data);
            for (const attachment of next.tasks.flatMap((task) => task.attachments ?? [])) {
                if (attachment.kind !== 'file' || attachment.deletedAt) continue;
                if (!attachment.cloudKey) {
                    if (attachment.uri && localFiles.has(attachment.uri)) {
                        attachment.cloudKey = `attachments/${attachment.id}.${HASH}.pdf`;
                        folder.add(attachment.cloudKey);
                        attachment.localStatus = 'available';
                        attachment.pendingContentUpload = undefined;
                    }
                    continue;
                }
                if (attachment.localStatus === 'available') continue;
                if (folder.has(attachment.cloudKey)) {
                    attachment.uri = '/downloaded/scan.pdf';
                    attachment.localStatus = 'available';
                }
            }
            return next;
        });
        const first = withRecord({
            backend: 'file',
            locationScope: FOLDER_SCOPE,
            local: createData([remoteOnlyTask()]),
            io: { syncAttachments: folderAdapter(new Set()) },
        });
        expect(await first.run({ activationProbe: true, acceptMissingAttachmentIds: ['attachment-old-only'] }))
            .toMatchObject({ success: true });

        const second = createHarness({
            backend: 'file',
            local: createData([remoteOnlyTask({ uri: '/second/scan.pdf', localStatus: 'available' })]),
            remote: cloneAppData(first.harness.remote!),
            io: { syncAttachments: folderAdapter(new Set(['/second/scan.pdf'])) },
        });
        const joined = await second.run({ activationProbe: true });

        expect(joined).toMatchObject({ success: true });
        const published = second.harness.remote?.tasks[0]?.attachments?.[0];
        expect(published?.deletedAt).toBeUndefined();
        expect(folder.has(published!.cloudKey!)).toBe(true);
    });
});

describe('cloud follow-up after a local-only settings change (feedback d4644bd4)', () => {
    it.each([
        ['without an appearance stamp', { preferences: STAMP }],
        ['with an older appearance stamp', { preferences: STAMP, appearance: STAMP }],
    ])('stops asking for cycles when the remote opted out of appearance %s', async (_label, remoteStamps) => {
        const changedAt = '2026-07-13T09:59:00.000Z';
        const local = createData([createTask('t-local', 'Local task')], {
            theme: 'dark',
            syncPreferences: { appearance: false },
            syncPreferencesUpdatedAt: { preferences: STAMP, appearance: changedAt },
        });
        const remote = createData(mergeAppData(local, createData()).tasks, {
            syncPreferences: { appearance: false },
            syncPreferencesUpdatedAt: remoteStamps,
        });
        const { harness, io, hooks, run } = createHarness({ local, remote });
        io.writeRemote = vi.fn(async (incoming: AppData) => {
            const merged = mergeAppDataWithStats(harness.remote ?? createData(), incoming, { nowIso: NOW.toISOString() }).data;
            const incomingOnly = mergeAppDataWithStats(createData(), incoming, { nowIso: NOW.toISOString() }).data;
            harness.remote = cloneAppData(merged);
            return { fingerprint: null, serverMergedRemoteData: !areSyncPayloadsEqual(merged, incomingOnly) };
        });

        const cyclesUntilQuiet = async () => {
            let cycles = 0;
            let followUpsBefore = 0;
            do {
                followUpsBefore = vi.mocked(hooks.requestFollowUp).mock.calls.length;
                expect((await run()).success).toBe(true);
                harness.inMemory = cloneAppData(harness.persisted);
                cycles += 1;
            } while (vi.mocked(hooks.requestFollowUp).mock.calls.length > followUpsBefore && cycles < 5);
            return cycles;
        };

        expect(await cyclesUntilQuiet()).toBe(1);
        expect(io.writeRemote).not.toHaveBeenCalled();
        harness.persisted.tasks[0] = { ...harness.persisted.tasks[0], title: 'Edited', updatedAt: NOW.toISOString(), rev: 2 };
        harness.lastDataChangeAt = 2;
        harness.inMemory = cloneAppData(harness.persisted);
        expect(await cyclesUntilQuiet()).toBeLessThanOrEqual(2);
        expect(harness.remote?.tasks[0].title).toBe('Edited');
        expect(harness.infos).toContainEqual(expect.objectContaining({
            extra: expect.objectContaining({ releaseCheck: 'v1.3.9/opted-out-settings-stamps', withheldStampCount: '1' }),
        }));
        expect(harness.persisted.settings.theme).toBe('dark');
        expect(harness.persisted.settings.syncPreferencesUpdatedAt?.appearance).toBe(changedAt);
    });
});

describe('cloud follow-up after a default-off settings group is switched on with a tied stamp', () => {
    it('converges this device, the server and the other device on one value', async () => {
        const tie = '2026-07-10T00:00:00.000Z';
        const local = createData([createTask('t-local', 'Local task')], {
            theme: 'light',
            syncPreferencesUpdatedAt: { preferences: STAMP, appearance: tie },
        });
        const remote = createData(mergeAppData(local, createData()).tasks, {
            theme: 'dark',
            syncPreferences: { appearance: true },
            syncPreferencesUpdatedAt: { preferences: '2026-07-12T00:00:00.000Z', appearance: tie },
        });
        const otherDevice = cloneAppData(remote);
        const { harness, io, hooks, run } = createHarness({ local, remote });
        io.writeRemote = vi.fn(async (incoming: AppData) => {
            const merged = mergeAppDataWithStats(harness.remote ?? createData(), incoming, { nowIso: NOW.toISOString() }).data;
            const incomingOnly = mergeAppDataWithStats(createData(), incoming, { nowIso: NOW.toISOString() }).data;
            harness.remote = cloneAppData(merged);
            return { fingerprint: null, serverMergedRemoteData: !areSyncPayloadsEqual(merged, incomingOnly) };
        });

        let cycles = 0;
        let followUpsBefore = 0;
        do {
            followUpsBefore = vi.mocked(hooks.requestFollowUp).mock.calls.length;
            expect((await run()).success).toBe(true);
            harness.inMemory = cloneAppData(harness.persisted);
            cycles += 1;
        } while (vi.mocked(hooks.requestFollowUp).mock.calls.length > followUpsBefore && cycles < 5);

        expect(cycles).toBe(1);
        const settled = harness.persisted.settings.theme;
        expect(['light', 'dark']).toContain(settled);
        expect(harness.remote?.settings.theme).toBe(settled);
        expect(mergeAppData(otherDevice, harness.remote!).settings.theme).toBe(settled);
        expect(harness.persisted.settings.syncPreferencesUpdatedAt?.appearance).toBe(tie);
    });
});

describe('cloud sync against a server that keeps tombstones past the retention window', () => {
    beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }); });
    afterEach(() => { vi.useRealTimers(); });
    const daysBeforeNow = (days: number) => new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000).toISOString();
    const runAgainstMergingServer = async (tombstoneAgeDays: number) => {
        const local = createData([createTask('t-live', 'Live task')]);
        const deletedAt = daysBeforeNow(tombstoneAgeDays);
        const tombstone = { ...createTask('t-deleted', 'Deleted task'), createdAt: deletedAt, updatedAt: deletedAt, deletedAt } as Task;
        const remote = createData(mergeAppData(createData([...local.tasks, tombstone]), createData()).tasks);
        const { harness, io, hooks, run } = createHarness({ local, remote });
        io.writeRemote = vi.fn(async (incoming: AppData) => {
            const merged = mergeAppDataWithStats(harness.remote ?? createData(), incoming, { nowIso: NOW.toISOString() }).data;
            const incomingOnly = mergeAppDataWithStats(createData(), incoming, { nowIso: NOW.toISOString() }).data;
            harness.remote = cloneAppData(merged);
            return { fingerprint: `fp-${vi.mocked(io.writeRemote).mock.calls.length}`, serverMergedRemoteData: !areSyncPayloadsEqual(merged, incomingOnly) };
        });
        for (let cycle = 0; cycle < 2; cycle += 1) {
            expect((await run()).success).toBe(true);
            harness.inMemory = cloneAppData(harness.persisted);
        }
        return { harness, io, hooks };
    };

    it('stops uploading and asking for follow-ups once the only difference is an expired tombstone', async () => {
        const { harness, io, hooks } = await runAgainstMergingServer(120);

        expect(vi.mocked(io.writeRemote).mock.calls.length).toBeLessThanOrEqual(1);
        expect(hooks.requestFollowUp).not.toHaveBeenCalled();
        expect(harness.persisted.tasks.map((task) => task.id)).toEqual(['t-live']);
    });

    it('keeps a tombstone that is still inside the retention window', async () => {
        const { harness, hooks } = await runAgainstMergingServer(30);

        expect(hooks.requestFollowUp).not.toHaveBeenCalled();
        expect(harness.persisted.tasks.map((task) => task.id).sort()).toEqual(['t-deleted', 't-live']);
        expect(harness.remote?.tasks.map((task) => task.id).sort()).toEqual(['t-deleted', 't-live']);
    });
});

describe('mid-sync device-local and opted-out settings preservation', () => {
    const captureRestoreLines = () => {
        const lines: LogPayload[] = [];
        setLogger((payload) => { if (payload.context?.releaseCheck === 'v1.4.0/sync-opted-out-settings-restored') lines.push(payload); });
        return lines;
    };
    afterEach(() => setLogger(consoleLogger));

    it('logs nothing for a plain sync with an opted-out group whose remote value differs', async () => {
        const filter = {
            id: 'f-local',
            name: 'Local',
            view: 'focus' as const,
            criteria: { contexts: [], tags: [], projects: [], priorities: [], energyLevels: [], timeEstimates: [] },
            createdAt: STAMP,
            updatedAt: STAMP,
        };
        const local = createData([createTask('t-1', 'Task 1')], {
            savedFilters: [filter],
            syncPreferences: { savedFilters: false },
            syncPreferencesUpdatedAt: { savedFilters: '2026-07-01T00:00:00.000Z' },
        });
        const remote = createData([createTask('t-1', 'Task 1'), createTask('t-remote', 'Remote task')], {
            savedFilters: [{ ...filter, id: 'f-remote', name: 'Remote' }],
            syncPreferencesUpdatedAt: { savedFilters: '2026-08-01T00:00:00.000Z' },
        });
        const { harness, run } = createHarness({ local, remote });
        const lines = captureRestoreLines();

        expect((await run()).success).toBe(true);
        expect(harness.persisted.settings.savedFilters?.map((f) => f.id)).toEqual(['f-local']);
        expect(lines).toEqual([]);
    });

    it('preserves mid-sync edits to opted-out savedFilters and inboxProcessing.defaultMode', async () => {
        const filterA = {
            id: 'f-a',
            name: 'A',
            view: 'focus' as const,
            criteria: { contexts: [], tags: [], projects: [], priorities: [], energyLevels: [], timeEstimates: [] },
            createdAt: STAMP,
            updatedAt: STAMP,
        };
        const filterB = {
            id: 'f-b',
            name: 'B',
            view: 'focus' as const,
            criteria: { contexts: [], tags: [], projects: [], priorities: [], energyLevels: [], timeEstimates: [] },
            createdAt: STAMP,
            updatedAt: STAMP,
        };
        const local = createData([createTask('t-1', 'Task 1')], {
            gtd: { inboxProcessing: { defaultMode: 'guided' } },
            savedFilters: [filterA, filterB],
            syncPreferences: { savedFilters: false },
            syncPreferencesUpdatedAt: { savedFilters: '2026-07-01T00:00:00.000Z' },
        });
        const remote = createData([createTask('t-1', 'Task 1'), createTask('t-remote', 'Remote task')], {});
        const { harness, run } = createHarness({ local, remote });
        harness.inMemory = {
            ...harness.inMemory,
            settings: {
                ...harness.inMemory.settings,
                gtd: { ...harness.inMemory.settings.gtd, inboxProcessing: { defaultMode: 'quick' } },
                savedFilters: [filterB, filterA],
                syncPreferencesUpdatedAt: {
                    ...harness.inMemory.settings.syncPreferencesUpdatedAt,
                    savedFilters: '2026-07-15T00:00:00.000Z',
                },
            },
        };
        harness.lastDataChangeAt += 1;
        const lines = captureRestoreLines();

        expect((await run()).success).toBe(true);
        expect(lines.map(({ context }) => context)).toEqual([
            { releaseCheck: 'v1.4.0/sync-opted-out-settings-restored', restored: 3, groups: 'device-local,savedFilters' },
        ]);
        expect(JSON.stringify(lines)).not.toMatch(/"quick"|"f-a"|"f-b"/);
        expect(harness.persisted.settings.gtd?.inboxProcessing?.defaultMode).toBe('quick');
        expect(harness.persisted.settings.savedFilters?.map((f) => f.id)).toEqual(['f-b', 'f-a']);
        expect(harness.persisted.settings.syncPreferencesUpdatedAt?.savedFilters).toBe('2026-07-15T00:00:00.000Z');
    });
});

describe('AI provider form between devices that sync each other', () => {
    const OLDER = '2026-06-01T00:00:00.000Z';
    const NEWER = '2026-06-02T00:00:00.000Z';
    const LOCAL_URL = 'http://localhost:11434/v1';
    type AI = NonNullable<AppData['settings']['ai']>;
    type Device = ReturnType<typeof createHarness> & { label: string };
    type Peer = { label: string; sync: (remote: AppData | null) => Promise<{ remote: AppData | null; wrote: string | null }>; local?: () => AI | undefined };

    const settingsWith = (ai: AI, stamp: string): AppData['settings'] => ({
        ai, syncPreferences: { ai: true }, syncPreferencesUpdatedAt: { ai: stamp },
    });
    const newDevice = (label: string, ai: AI, stamp: string): Peer => {
        const device: Device = { ...createHarness({ local: createData([], settingsWith(ai, stamp)) }), label };
        return {
            label,
            sync: async (remote) => {
                device.harness.remote = remote ? cloneAppData(remote) : null;
                device.harness.inMemory = cloneAppData(device.harness.persisted);
                const before = vi.mocked(device.io.writeRemote).mock.calls.length;
                expect((await device.run()).success).toBe(true);
                const calls = vi.mocked(device.io.writeRemote).mock.calls;
                const wrote = calls.length > before ? JSON.stringify(calls.at(-1)![0].settings.ai) : null;
                return { remote: device.harness.remote, wrote };
            },
            local: () => device.harness.persisted.settings.ai,
        };
    };
    const oldPeer = (label: string, raw: AI, stamp: string): Peer => ({
        label,
        sync: async (remote) => {
            if (remote && JSON.stringify(remote.settings.ai) === JSON.stringify(raw)) return { remote, wrote: null };
            const base = remote ?? createData();
            const next = { ...base, settings: { ...base.settings, ...settingsWith(raw, stamp) } };
            return { remote: next, wrote: JSON.stringify(raw) };
        },
    });
    const loop = async (first: Peer, second: Peer, rounds = 4) => {
        let remote: AppData | null = null;
        const writes: { round: number; label: string; ai: string }[] = [];
        for (let round = 1; round <= rounds; round += 1) {
            for (const peer of [first, second]) {
                const result = await peer.sync(remote);
                remote = result.remote;
                if (result.wrote !== null) writes.push({ round, label: peer.label, ai: result.wrote });
            }
        }
        return { remote, writes };
    };
    const localProvider = (peer: Peer) => peer.local?.()?.provider;

    beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-07-15T00:00:00.000Z') }); });
    afterEach(() => { vi.useRealTimers(); });

    it('an OpenAI-compatible device and a newer peer with no provider stop writing after the first round', async () => {
        const a = newDevice('A', { enabled: true, model: 'llama3.3' }, NEWER);
        const b = newDevice('B', { enabled: true, provider: 'openai-compatible', baseUrl: LOCAL_URL, model: 'llama3.2' }, OLDER);
        const { remote, writes } = await loop(a, b);
        expect(writes.filter((write) => write.round > 1)).toEqual([]);
        expect(writes.map((write) => write.ai)).toEqual(['{"enabled":true,"model":"llama3.3"}']);
        expect(JSON.stringify(remote?.settings.ai)).toBe('{"enabled":true,"model":"llama3.3"}');
        expect(localProvider(b)).toBe('openai-compatible');
    });

    it('an official OpenAI device and a newer peer with no provider stop writing after the first round', async () => {
        const a = newDevice('A', { enabled: true, model: 'gpt-5' }, NEWER);
        const b = newDevice('B', { enabled: true, provider: 'openai', model: 'gpt-4.1' }, OLDER);
        const { remote, writes } = await loop(a, b);
        expect(writes.filter((write) => write.round > 1)).toEqual([]);
        expect(JSON.stringify(remote?.settings.ai)).toBe('{"enabled":true,"model":"gpt-5"}');
        expect(localProvider(b)).toBe('openai');
    });

    it('an OpenAI-compatible device keeps a peer\'s explicit openai and both stop writing', async () => {
        const c = newDevice('C', { enabled: true, provider: 'openai', model: 'gpt-5' }, NEWER);
        const b = newDevice('B', { enabled: true, provider: 'openai-compatible', baseUrl: LOCAL_URL, model: 'llama3.2' }, OLDER);
        const { remote, writes } = await loop(c, b);
        expect(writes.filter((write) => write.round > 1)).toEqual([]);
        expect(JSON.stringify(remote?.settings.ai)).toBe('{"enabled":true,"provider":"openai","model":"gpt-5"}');
        expect(localProvider(b)).toBe('openai-compatible');
    });

    it('a device with no provider keeps a peer\'s explicit openai and both stop writing', async () => {
        const c = newDevice('C', { enabled: true, provider: 'openai', model: 'gpt-5' }, NEWER);
        const a = newDevice('A', { enabled: true, model: 'gpt-4.1' }, OLDER);
        const { writes } = await loop(c, a);
        expect(writes.filter((write) => write.round > 1)).toEqual([]);
    });

    it.each([
        ['OpenAI-compatible', { enabled: true, provider: 'openai-compatible', baseUrl: LOCAL_URL, model: 'llama3.2' } as AI, 'openai-compatible'],
        ['official OpenAI', { enabled: true, provider: 'openai', model: 'gpt-4.1' } as AI, 'openai'],
    ])('an %s device never answers an old peer that always writes its ai with no provider', async (_name, ai, kept) => {
        const old = oldPeer('old', { enabled: true, model: 'llama3.3' }, NEWER);
        const b = newDevice('B', ai, OLDER);
        const { remote, writes } = await loop(old, b);
        expect(writes).toEqual([{ round: 1, label: 'old', ai: '{"enabled":true,"model":"llama3.3"}' }]);
        expect(JSON.stringify(remote?.settings.ai)).toBe('{"enabled":true,"model":"llama3.3"}');
        expect(localProvider(b)).toBe(kept);
    });

    it('the read check finds no change when only the provider form differs from the remote', async () => {
        const local = createData([createTask('t-1', 'Task')], settingsWith({ enabled: true, provider: 'openai-compatible', baseUrl: LOCAL_URL, model: 'llama3.2' }, OLDER));
        const remote = cloneAppData(toRemoteSyncDocument(local));
        delete remote.settings.ai!.provider;
        const { io, run } = createHarness({ local, remote, policy: { enableReadCheckSkip: true } });

        expect(await run()).toMatchObject({ success: true, skipped: 'unchanged' });
        expect(io.writeRemote).not.toHaveBeenCalled();
    });

    it('an OpenAI-compatible device never answers an old peer that always writes its ai with an explicit openai', async () => {
        const old = oldPeer('old', { enabled: true, provider: 'openai', model: 'gpt-5' }, NEWER);
        const b = newDevice('B', { enabled: true, provider: 'openai-compatible', baseUrl: LOCAL_URL, model: 'llama3.2' }, OLDER);
        const { writes } = await loop(old, b);
        expect(writes.filter((write) => write.label === 'B' || write.round > 1)).toEqual([]);
        expect(localProvider(b)).toBe('openai-compatible');
    });
});

describe('self-hosted server that another device changes during a sync', () => {
    const openServer = async (answersWithVersion = true) => {
        const server = { doc: createData([]), version: 1 };
        const during = { read: undefined as (() => void) | undefined, upload: undefined as (() => void) | undefined };
        const interrupt = (moment: keyof typeof during) => {
            const change = during[moment];
            during[moment] = undefined;
            change?.();
        };
        const otherDeviceAdds = (id: string) => {
            server.doc = cloneAppData({ ...server.doc, tasks: [...server.doc.tasks, { ...server.doc.tasks[0], id, title: id }] });
            server.version += 1;
        };
        const transport = {
            cloudHead: vi.fn(async () => ({ exists: true, fingerprint: `version-${server.version}` })),
            cloudGet: vi.fn(async () => {
                const doc = cloneAppData(server.doc);
                interrupt('read');
                return doc;
            }),
            cloudPut: vi.fn(async (data: AppData) => {
                interrupt('upload');
                const missing = server.doc.tasks.filter((task) => !data.tasks.some((sent) => sent.id === task.id));
                server.doc = cloneAppData({ ...data, tasks: [...data.tasks, ...missing] });
                server.version += 1;
                return answersWithVersion
                    ? { fingerprint: `version-${server.version}`, serverMergedRemoteData: missing.length > 0 }
                    : {};
            }),
        } as unknown as SyncTransport;
        const openIO = () => createSyncBackendIO({
            backend: 'cloud', cloudProvider: 'selfhosted', cloud: { url: 'https://cloud.example.com/v1/data' }, dropboxRev: null,
        }, transport);
        const io: Partial<SyncBackendIO> = {};
        const bundle = createHarness({
            local: createData([createTask('t-1', 'Task')]), fastSyncScope: 'server-scope', io, policy: { enableReadCheckSkip: true },
            storage: { applyDataToStore: (data) => { bundle.harness.inMemory = cloneAppData(data); } },
        });
        const sync = async (options?: Parameters<typeof bundle.run>[0]) => {
            Object.assign(bundle.io, openIO());
            return bundle.run(options);
        };
        const localIds = () => bundle.harness.persisted.tasks.map((task) => task.id).sort();
        await sync();
        vi.mocked(transport.cloudPut).mockClear();
        return { ...bundle, during, otherDeviceAdds, transport, sync, localIds };
    };

    it.each([false, true])('gets a change that arrives just after the read, in a sync with nothing to upload (manual: %s)', async (manual) => {
        const { sync, localIds, during, otherDeviceAdds, transport, harness } = await openServer();
        otherDeviceAdds('t-2');
        during.read = () => otherDeviceAdds('t-3');
        expect(await sync({ manual })).toMatchObject({ success: true });
        expect(localIds()).toEqual(['t-1', 't-2']);

        expect(await sync()).toMatchObject({ success: true });
        expect(localIds()).toEqual(['t-1', 't-2', 't-3']);
        expect(transport.cloudPut).not.toHaveBeenCalled();

        vi.mocked(transport.cloudGet).mockClear();
        expect(await sync()).toEqual({ success: true, skipped: 'unchanged' });
        expect(transport.cloudGet).not.toHaveBeenCalled();
        expect(harness.infos).toContainEqual({
            message: 'Sync saved the server version from before its read',
            extra: { releaseCheck: 'v1.4.1/self-hosted-version-before-read', backend: 'cloud' },
        });
    });

    it.each([
        ['a server that says it merged', true], ['a server from before that answer', false],
    ])('gets a change that arrives during the upload to %s', async (_name, answersWithVersion) => {
        const { sync, localIds, during, otherDeviceAdds, transport, harness } = await openServer(answersWithVersion);
        harness.persisted.tasks.push({ ...harness.persisted.tasks[0], id: 't-here', title: 'Added here' });
        harness.inMemory = cloneAppData(harness.persisted);
        during.upload = () => otherDeviceAdds('t-2');
        expect(await sync()).toMatchObject({ success: true });
        expect(localIds()).toEqual(['t-1', 't-here']);

        expect(await sync()).toMatchObject({ success: true });
        expect(localIds()).toEqual(['t-1', 't-2', 't-here']);
        expect(transport.cloudPut).toHaveBeenCalledTimes(1);

        vi.mocked(transport.cloudGet).mockClear();
        expect(await sync()).toEqual({ success: true, skipped: 'unchanged' });
        expect(transport.cloudGet).not.toHaveBeenCalled();
    });
});

describe('WebDAV read check keeps the read ETag for the fast check', () => {
    const DAV_URL = 'https://dav.example.com/mindwtr/data.json';
    const webdavCycle = (
        etag: string | null,
        local = createData([createTask('t-1', 'Task')]),
        ctxExtra: { allowLegacyWebdavPlaintext?: boolean } = {},
    ) => {
        const server = { doc: cloneAppData(toRemoteSyncDocument(createData([createTask('t-1', 'Task')]))), etag };
        const transport = {
            webdavGet: vi.fn(async () => ({ data: cloneAppData(server.doc), exists: true, strongEtag: server.etag })),
            webdavHead: vi.fn(async () => ({
                exists: true,
                fingerprint: server.etag ? `webdav:v1:etag=${server.etag}` : 'webdav:v1:mtime=Mon, 01 Jun 2026 00:00:00 GMT:len=42',
            })),
            webdavPut: vi.fn(async (data: AppData) => {
                server.doc = cloneAppData(data);
                server.etag = '"doc-put"';
                return { etag: server.etag };
            }),
        } as unknown as SyncTransport;
        const io = createSyncBackendIO({ backend: 'webdav', cloudProvider: 'selfhosted', webdav: { url: DAV_URL }, dropboxRev: null, ...ctxExtra }, transport);
        const bundle = createHarness({
            local, remote: null, backend: 'webdav', fastSyncScope: 'webdav-scope', io, policy: { enableReadCheckSkip: true },
        });
        return { ...bundle, server, transport };
    };

    it('a read check with a strong ETag saves the state, so the next automatic sync sends only a HEAD', async () => {
        const { run, harness, transport } = webdavCycle('"doc-v1"');

        expect(await run()).toMatchObject({ success: true, skipped: 'unchanged' });
        expect(harness.fastStates.get('webdav-scope')?.remoteFingerprint).toBe('webdav:v1:etag="doc-v1"');
        expect(harness.infos).toContainEqual({
            message: 'Sync read check saved the WebDAV fast-check state',
            extra: { releaseCheck: 'v1.4.1/webdav-read-check-fast-state', backend: 'webdav' },
        });

        expect(await run()).toMatchObject({ success: true, skipped: 'unchanged' });
        expect(transport.webdavGet).toHaveBeenCalledTimes(1);
        expect(transport.webdavHead).toHaveBeenCalledTimes(1);
    });

    it('a new strong ETag after the saved state makes the next automatic sync read the remote again', async () => {
        const { run, server, transport, harness } = webdavCycle('"doc-v1"');
        await run();
        server.doc = cloneAppData(toRemoteSyncDocument(createData([
            {
                ...createTask('t-1', 'Changed elsewhere'),
                pushCount: 0, tags: [], contexts: [], isFocusedToday: false, suppressMindwtrReminders: false,
                rev: 2, updatedAt: '2026-07-02T00:00:00.000Z',
            },
        ])));
        server.etag = '"doc-v2"';

        const result = await run();

        expect(result.skipped).toBeUndefined();
        expect(transport.webdavGet).toHaveBeenCalledTimes(2);
        expect(harness.persisted.tasks[0].title).toBe('Changed elsewhere');
        expect(transport.webdavPut).not.toHaveBeenCalled();
        expect(harness.fastStates.get('webdav-scope')?.remoteFingerprint).toBe('webdav:v1:etag="doc-v2"');

        expect(await run()).toMatchObject({ success: true, skipped: 'unchanged' });
        expect(transport.webdavGet).toHaveBeenCalledTimes(2);
    });

    it('after a local change is uploaded, the saved state carries the upload ETag, not the read ETag', async () => {
        const local = createData([createTask('t-1', 'Task'), createTask('t-2', 'Local only')]);
        const { run, transport, harness, server } = webdavCycle('"doc-v1"', local);

        const result = await run();

        expect(result.skipped).toBeUndefined();
        expect(transport.webdavPut).toHaveBeenCalledTimes(1);
        expect(server.doc.tasks.map((task) => task.id).sort()).toEqual(['t-1', 't-2']);
        expect(harness.fastStates.get('webdav-scope')?.remoteFingerprint).toBe('webdav:v1:etag="doc-put"');

        expect(await run()).toMatchObject({ success: true, skipped: 'unchanged' });
        expect(transport.webdavGet).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['a weak ETag', 'W/"doc-v1"'],
        ['no ETag', null],
    ])('with %s the read check saves no state, so a content change under the same tag is still read', async (_name, etag) => {
        const { run, server, transport, harness } = webdavCycle(etag);

        expect(await run()).toMatchObject({ success: true, skipped: 'unchanged' });
        expect(harness.fastStates.size).toBe(0);
        expect(harness.infos.map((info) => info.message)).not.toContain('Sync read check saved the WebDAV fast-check state');
        server.doc.tasks[0] = { ...server.doc.tasks[0], title: 'Changed elsewhere', rev: 2, updatedAt: '2026-07-02T00:00:00.000Z' };

        const result = await run();

        expect(result.skipped).toBeUndefined();
        expect(transport.webdavGet).toHaveBeenCalledTimes(2);
        expect(harness.persisted.tasks[0].title).toBe('Changed elsewhere');
    });

    it('in legacy plaintext mode after an empty-folder probe, a strong ETag from GET still saves fast-check state', async () => {
        const { run, harness, transport } = webdavCycle('"doc-v1"', undefined, { allowLegacyWebdavPlaintext: true });

        expect(await run()).toMatchObject({ success: true, skipped: 'unchanged' });
        expect(harness.fastStates.get('webdav-scope')?.remoteFingerprint).toBe('webdav:v1:etag="doc-v1"');
        expect(harness.infos).toContainEqual({
            message: 'Sync read check saved the WebDAV fast-check state',
            extra: { releaseCheck: 'v1.4.1/webdav-read-check-fast-state', backend: 'webdav' },
        });

        expect(await run()).toMatchObject({ success: true, skipped: 'unchanged' });
        expect(transport.webdavGet).toHaveBeenCalledTimes(1);
        expect(transport.webdavHead).toHaveBeenCalledTimes(1);
    });
});

describe('read check compares stable JSON directly and reuses builds', () => {
    const DAV_URL = 'https://dav.example.com/mindwtr/data.json';

    const countSections = async <T>(work: () => Promise<T>): Promise<{ result: T; counts: Record<string, number> }> => {
        const counts: Record<string, number> = {};
        const target = globalThis as { __mindwtrTraceSection?: (name: string) => void };
        const previous = target.__mindwtrTraceSection;
        target.__mindwtrTraceSection = (name: string) => {
            if (name) counts[name] = (counts[name] ?? 0) + 1;
        };
        try {
            const result = await work();
            return { result, counts };
        } finally {
            target.__mindwtrTraceSection = previous;
        }
    };

    const makeWebdavHarness = (
        etag: string | null,
        local = createData([createTask('t-1', 'Task')]),
        remote = createData([createTask('t-1', 'Task')]),
        policy: Partial<SyncRunPolicy> = {},
    ) => {
        const server = { doc: cloneAppData(toRemoteSyncDocument(remote)), etag };
        const transport = {
            webdavGet: vi.fn(async () => ({ data: cloneAppData(server.doc), exists: true, strongEtag: server.etag })),
            webdavHead: vi.fn(async () => ({
                exists: true,
                fingerprint: server.etag ? `webdav:v1:etag=${server.etag}` : 'webdav:v1:mtime=Mon, 01 Jun 2026 00:00:00 GMT:len=42',
            })),
            webdavPut: vi.fn(async (data: AppData) => {
                server.doc = cloneAppData(data);
                server.etag = '"doc-put"';
                return { etag: server.etag };
            }),
        } as unknown as SyncTransport;
        const io = createSyncBackendIO({ backend: 'webdav', cloudProvider: 'selfhosted', webdav: { url: DAV_URL }, dropboxRev: null }, transport);
        return {
            ...createHarness({
                local,
                remote: null,
                backend: 'webdav',
                fastSyncScope: 'webdav-scope',
                io,
                policy: { enableReadCheckSkip: true, ...policy },
            }),
            server,
            transport,
        };
    };

    it('a mismatching read check skips hashing completely and reuses stable JSON in write and fast-state save', async () => {
        const local = createData([createTask('t-1', 'Task'), createTask('t-2', 'Local change')]);
        const remote = createData([createTask('t-1', 'Task')]);
        const { run, harness } = makeWebdavHarness('"doc-v1"', local, remote);

        const { result, counts } = await countSections(() => run({ manual: true }));

        expect(result.skipped).toBeUndefined();
        expect(counts['sync:fingerprint'] ?? 0).toBe(1);
        expect(counts['sync:stableJson'] ?? 0).toBe(3);
        expect(harness.infos).toContainEqual({
            message: 'Sync read check compared stable JSON directly',
            extra: {
                releaseCheck: 'v1.4.1/sync-read-check-json-compare',
                backend: 'webdav',
                outcome: 'changed',
                hashed: 'false',
            },
        });
    });

    it('a matching cold read check with a strong ETag hashes only once when saving fast-check state', async () => {
        const { run, harness } = makeWebdavHarness('"doc-v1"');

        const { result, counts } = await countSections(() => run({ manual: true }));

        expect(result).toMatchObject({ success: true, skipped: 'unchanged' });
        expect(counts['sync:fingerprint'] ?? 0).toBe(1);
        expect(counts['sync:stableJson'] ?? 0).toBe(2);
        expect(harness.infos).toContainEqual({
            message: 'Sync read check compared stable JSON directly',
            extra: {
                releaseCheck: 'v1.4.1/sync-read-check-json-compare',
                backend: 'webdav',
                outcome: 'unchanged',
                hashed: 'true',
            },
        });
    });

    it('a matching warm manual read check with a carried idle snapshot hashes zero times', async () => {
        const { run, harness } = makeWebdavHarness('"doc-v1"', undefined, undefined, { carryIdleCycleSnapshot: true });

        expect(await run({ manual: true })).toMatchObject({ success: true, skipped: 'unchanged' });
        harness.infos.length = 0;

        const { result, counts } = await countSections(() => run({ manual: true }));

        expect(result).toMatchObject({ success: true, skipped: 'unchanged' });
        expect(counts['sync:fingerprint'] ?? 0).toBe(0);
        expect(harness.infos).toContainEqual({
            message: 'Sync read check compared stable JSON directly',
            extra: {
                releaseCheck: 'v1.4.1/sync-read-check-json-compare',
                backend: 'webdav',
                outcome: 'unchanged',
                hashed: 'false',
            },
        });
    });

    it('a matching read check with no strong ETag and no saved fast state hashes zero times', async () => {
        const { run, harness } = makeWebdavHarness(null, undefined, undefined, { carryIdleCycleSnapshot: true });

        const { result, counts } = await countSections(() => run({ manual: true }));

        expect(result).toMatchObject({ success: true, skipped: 'unchanged' });
        expect(counts['sync:fingerprint'] ?? 0).toBe(0);
        expect(harness.infos).toContainEqual({
            message: 'Sync read check compared stable JSON directly',
            extra: {
                releaseCheck: 'v1.4.1/sync-read-check-json-compare',
                backend: 'webdav',
                outcome: 'unchanged',
                hashed: 'false',
            },
        });
    });

    it('still skips unchanged when only AI provider form differs between local and remote', async () => {
        const local = createData([createTask('t-1', 'Task')]);
        local.settings.ai = { enabled: true, provider: 'openai-compatible', baseUrl: 'http://localhost:11434/v1', model: 'llama3.2' };
        const remote = createData([createTask('t-1', 'Task')]);
        remote.settings.ai = { enabled: true, model: 'llama3.2' };
        const { run, harness } = makeWebdavHarness('"doc-v1"', local, remote);

        const { result, counts } = await countSections(() => run({ manual: true }));

        expect(result).toMatchObject({ success: true, skipped: 'unchanged' });
        expect(counts['sync:fingerprint'] ?? 0).toBe(1);
        expect(harness.infos).toContainEqual({
            message: 'Sync read check compared stable JSON directly',
            extra: {
                releaseCheck: 'v1.4.1/sync-read-check-json-compare',
                backend: 'webdav',
                outcome: 'unchanged',
                hashed: 'true',
            },
        });
    });
});

describe('conditional GET for the second WebDAV download after acquiring the fence', () => {
    const DAV_URL = 'https://dav.example.com/mindwtr/data.json';

    const makeFencedWebdav = (
        local: AppData,
        remote: AppData,
        options: { etag?: string | null; changeRemoteOnFence?: () => void } = {},
    ) => {
        const server = { doc: cloneAppData(toRemoteSyncDocument(remote)), etag: options.etag === undefined ? '"doc-v1"' : options.etag };
        const getIfNoneMatchArgs: (string | undefined)[] = [];
        const putExpectedEtags: (string | null)[] = [];
        const lease: SyncRemoteMutationFenceLease = {
            ownerId: 'device-a',
            leaseId: 'lease-1',
            purpose: 'ordinary-sync',
            assertHeld: vi.fn(async () => undefined),
            release: vi.fn(async () => undefined),
        };
        const transport = {
            acquireWebdavRemoteMutationFence: vi.fn(async () => {
                options.changeRemoteOnFence?.();
                return lease;
            }),
            webdavGet: vi.fn(async (getOptions?: { ifNoneMatch?: string }) => {
                getIfNoneMatchArgs.push(getOptions?.ifNoneMatch);
                if (getOptions?.ifNoneMatch && server.etag && !server.etag.startsWith('W/') && getOptions.ifNoneMatch === server.etag) {
                    return { state: 'not-modified' as const, exists: true, strongEtag: server.etag };
                }
                return { state: 'data' as const, data: cloneAppData(server.doc), exists: true, strongEtag: server.etag };
            }),
            webdavHead: vi.fn(async () => ({
                exists: true,
                fingerprint: server.etag ? `webdav:v1:etag=${server.etag}` : null,
            })),
            webdavPut: vi.fn(async (data: AppData, expectedEtag: string | null) => {
                putExpectedEtags.push(expectedEtag);
                server.doc = cloneAppData(data);
                server.etag = '"doc-v2"';
                return { etag: server.etag };
            }),
        } as unknown as SyncTransport;
        const io = createSyncBackendIO(
            { backend: 'webdav', cloudProvider: 'selfhosted', webdav: { url: DAV_URL }, dropboxRev: null },
            transport,
        );
        return {
            ...createHarness({
                local,
                remote: null,
                backend: 'webdav',
                fastSyncScope: 'webdav-scope',
                io,
                policy: { enableReadCheckSkip: true },
            }),
            server,
            transport,
            getIfNoneMatchArgs,
            putExpectedEtags,
        };
    };

    it('sends If-None-Match on the second download, reuses the read-check document on 304, and preserves If-Match on PUT', async () => {
        const local = createData([createTask('t-1', 'Task'), createTask('t-2', 'Local edit')]);
        const remote = createData([createTask('t-1', 'Task')]);
        const { run, harness, getIfNoneMatchArgs, putExpectedEtags, server } = makeFencedWebdav(local, remote);

        const result = await run({ manual: true });

        expect(result.skipped).toBeUndefined();
        expect(getIfNoneMatchArgs).toEqual([undefined, '"doc-v1"']);
        expect(putExpectedEtags).toEqual(['"doc-v1"']);
        expect(server.doc.tasks.map((task) => task.id).sort()).toEqual(['t-1', 't-2']);
        expect(harness.infos).toContainEqual({
            message: 'Sync second WebDAV read validated with conditional GET',
            extra: {
                releaseCheck: 'v1.4.1/webdav-conditional-second-get',
                backend: 'webdav',
                outcome: 'not-modified',
            },
        });
    });

    it('merges the fresh document when remote changed between read check and fence acquisition', async () => {
        const local = createData([createTask('t-1', 'Task'), createTask('t-2', 'Local edit')]);
        const remote = createData([createTask('t-1', 'Task')]);
        let ref!: ReturnType<typeof makeFencedWebdav>;
        ref = makeFencedWebdav(local, remote, {
            changeRemoteOnFence: () => {
                ref.server.doc = cloneAppData(toRemoteSyncDocument(createData([
                    createTask('t-1', 'Task'),
                    createTask('t-3', 'Concurrent remote task'),
                ])));
                ref.server.etag = '"doc-concurrent"';
            },
        });

        const result = await ref.run({ manual: true });

        expect(result.skipped).toBeUndefined();
        expect(ref.getIfNoneMatchArgs).toEqual([undefined, '"doc-v1"']);
        expect(ref.putExpectedEtags).toEqual(['"doc-concurrent"']);
        expect(ref.server.doc.tasks.map((task) => task.id).sort()).toEqual(['t-1', 't-2', 't-3']);
        expect(ref.harness.infos).toContainEqual({
            message: 'Sync second WebDAV read validated with conditional GET',
            extra: {
                releaseCheck: 'v1.4.1/webdav-conditional-second-get',
                backend: 'webdav',
                outcome: 'modified',
            },
        });
    });

    it('does not send If-None-Match when the first read returned no strong ETag', async () => {
        const local = createData([createTask('t-1', 'Task'), createTask('t-2', 'Local edit')]);
        const remote = createData([createTask('t-1', 'Task')]);
        const { run, harness, getIfNoneMatchArgs } = makeFencedWebdav(local, remote, { etag: 'W/"weak"' });

        const result = await run({ manual: true });

        expect(result.skipped).toBeUndefined();
        expect(getIfNoneMatchArgs).toEqual([undefined, undefined]);
        expect(harness.infos.map((info) => info.message)).not.toContain(
            'Sync second WebDAV read validated with conditional GET',
        );
    });
});
