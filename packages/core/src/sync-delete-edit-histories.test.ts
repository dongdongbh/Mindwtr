import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { consoleLogger, setLogger } from './logger';
import { SqliteAdapter } from './sqlite-adapter';
import { normalizeAppData } from './sync-normalization';
import { changeTimeAfter } from './sync-revision';
import { clearIdleSyncCycleSnapshot, runSharedSyncCycle, type SharedSyncCycleContext } from './sync-run';
import { createMockTask } from './sync-test-utils';
import type { AppData, Task } from './types';

type Action = 'edit' | 'delete' | 'purge' | 'restore';
type DeviceName = 'A' | 'B' | 'C';
type Step = readonly [at: string, device: DeviceName, step: Action | 'sync' | 'restart'];
type SharedFile = { document: AppData | null; uploads: number };
type Device = {
    act: (action: Action, title: string) => Promise<Task>;
    sync: () => Promise<void>;
    restart: () => Promise<void>;
    stored: () => Promise<Task>;
};

const DAY = '2026-12-01';
const databases: DatabaseSync[] = [];
let clock = 0;

const instant = (time: string): string => `${DAY}T${time}:00.000Z`;
const copyOf = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const documentOf = (task: Task): AppData => ({
    tasks: [task], projects: [], sections: [], areas: [], people: [], settings: {},
});

const openAdapter = (): SqliteAdapter => {
    const database = new DatabaseSync(':memory:');
    databases.push(database);
    const bind = (values: unknown[]) => values as SQLInputValue[];
    return new SqliteAdapter({
        run: async (sql, params = []) => { database.prepare(sql).run(...bind(params)); },
        all: async <T,>(sql: string, params: unknown[] = []) => database.prepare(sql).all(...bind(params)) as T[],
        get: async <T,>(sql: string, params: unknown[] = []) => database.prepare(sql).get(...bind(params)) as T | undefined,
        exec: async (sql) => { database.exec(sql); },
    }, { rejectConcurrentWrites: true });
};

const changedTask = (before: Task, action: Action, title: string, device: string): Task => {
    const at = new Date(clock).toISOString();
    const after: Task = { ...before, rev: (before.rev ?? 0) + 1, revBy: device, updatedAt: changeTimeAfter(at, before) };
    if (action === 'edit') return { ...after, title };
    if (action === 'delete') return { ...after, deletedAt: at };
    if (action === 'purge') return { ...after, deletedAt: before.deletedAt ?? at, purgedAt: at };
    return { ...after, title, deletedAt: undefined, purgedAt: undefined };
};

const openDevice = async (name: string, seed: Task, shared: SharedFile): Promise<Device> => {
    const adapter = openAdapter();
    await adapter.getData();
    await adapter.saveData(documentOf(copyOf(seed)));
    let shown = normalizeAppData(await adapter.getData());
    let changes = 1;
    return {
        act: async (action, title) => {
            const after = changedTask(shown.tasks[0], action, title, `device-${name}`);
            const next = { ...shown, tasks: [after] };
            await adapter.saveData(next);
            shown = normalizeAppData(copyOf(next));
            changes += 1;
            return after;
        },
        restart: async () => { shown = normalizeAppData(await adapter.getData()); },
        stored: async () => (await adapter.getData()).tasks[0],
        sync: async () => {
            clearIdleSyncCycleSnapshot();
            const result = await runSharedSyncCycle({
                options: {},
                now: () => new Date(clock),
                storage: {
                    readPersistedLocal: async (options) => adapter.getData(options),
                    persistLocal: async (data, options) => { await adapter.saveData(data, options); },
                    applyDataToStore: (data: AppData) => { shown = normalizeAppData(copyOf(data)); },
                    persistSyncStatus: async () => undefined,
                    readTokenOf: (data) => adapter.readTokenOf(data),
                    readFastSyncState: async () => null,
                    writeFastSyncState: async () => undefined,
                    injectExternalCalendars: async (data) => data,
                    persistExternalCalendars: async () => undefined,
                },
                notifier: {
                    setStep: () => undefined, logInfo: () => undefined, logWarning: () => undefined,
                    logWarningExtra: () => undefined, sanitizeLogMessage: (message) => message,
                    logSyncError: async () => null, logMergeSummary: () => undefined, onDiagnostic: () => undefined,
                },
                store: {
                    getLastDataChangeAt: () => changes, getInMemorySnapshot: () => copyOf(shown),
                    captureInMemorySnapshot: () => copyOf(shown), flushPendingSave: async () => undefined,
                    setUiError: () => undefined, getSettings: () => shown.settings,
                },
                hooks: {
                    setupCycle: async () => ({
                        kind: 'ready',
                        backend: 'file',
                        io: {
                            readRemote: async () => (shared.document ? copyOf(shared.document) : null),
                            writeRemote: async (data: AppData) => {
                                shared.document = copyOf(data);
                                shared.uploads += 1;
                                return { fingerprint: `upload-${shared.uploads}` };
                            },
                            readRemoteFingerprint: async () => null,
                        },
                        fastSyncScope: null,
                        locationScope: null,
                    }),
                    requestFollowUp: () => undefined,
                    requestFollowUpAfter: () => undefined,
                    formatErrorMessage: (error) => String(error),
                    finalizeErrorStatus: async () => undefined,
                    finalizeSuccess: async () => undefined,
                },
                policy: {
                    preSyncAttachmentsBeforeFastCheck: false,
                    enableReadCheckSkip: false,
                    postMergeAttachmentErrorPolicy: 'warn',
                    attachmentPhasesEnabled: false,
                },
            } as unknown as SharedSyncCycleContext);
            expect(result).toMatchObject({ success: true });
        },
    };
};

const stateOf = (task: Task): string => (task.purgedAt ? 'purged' : task.deletedAt ? 'trash' : 'live');
const seenOf = (task: Task) => ({ state: stateOf(task), title: task.deletedAt ? undefined : task.title });

const FOUR_OFFLINE_EDITS: readonly Step[] = [
    ['09:57', 'A', 'edit'], ['09:58', 'A', 'edit'], ['09:59', 'A', 'edit'], ['10:00', 'A', 'edit'],
];
const OLD_COPY_ON_C: readonly Step[] = [['10:01', 'A', 'sync'], ['10:02', 'C', 'sync']];
const B_DELETES_AND_A_LEARNS: readonly Step[] = [['12:00', 'B', 'delete'], ['12:01', 'B', 'sync'], ['12:03', 'A', 'sync']];
const A_RESTARTS_AND_RESTORES: readonly Step[] = [
    ['12:04', 'A', 'restart'], ['12:10', 'A', 'restore'], ['12:11', 'A', 'sync'], ['12:30', 'C', 'sync'],
];

const HISTORIES: ReadonlyArray<readonly [string, readonly Step[]]> = [
    ['one device deletes after two offline edits on another device',
        [['09:59', 'A', 'edit'], ['10:00', 'A', 'edit'], ...B_DELETES_AND_A_LEARNS]],
    ['a device edits a task again after an older delete with more changes arrives',
        [...FOUR_OFFLINE_EDITS.slice(0, 3), ['10:00', 'A', 'delete'], ['12:00', 'B', 'edit'], ['12:01', 'B', 'sync'],
            ['12:03', 'A', 'sync'], ['12:05', 'B', 'edit'], ['12:06', 'B', 'sync']]],
    ['a device deletes a task forever after another device sent four older edits',
        [...FOUR_OFFLINE_EDITS, ...B_DELETES_AND_A_LEARNS, ['12:05', 'B', 'purge'], ['12:06', 'B', 'sync']]],
    ['a device restores a task after another device sent four older edits',
        [...FOUR_OFFLINE_EDITS, ...B_DELETES_AND_A_LEARNS, ['12:05', 'B', 'restore'], ['12:06', 'B', 'sync']]],
    ['a third device returns with an old copy after a restore',
        [...FOUR_OFFLINE_EDITS, ...OLD_COPY_ON_C, ...B_DELETES_AND_A_LEARNS, ['12:05', 'B', 'restore'],
            ['12:06', 'B', 'sync'], ['12:07', 'A', 'sync'], ['12:30', 'C', 'sync']]],
    ['the device that edited restarts and restores, and a third device returns with an old copy',
        [...FOUR_OFFLINE_EDITS, ...OLD_COPY_ON_C, ...B_DELETES_AND_A_LEARNS, ...A_RESTARTS_AND_RESTORES]],
    ['the same history, but the third device never had the edits',
        [...FOUR_OFFLINE_EDITS, ['10:01', 'A', 'sync'], ...B_DELETES_AND_A_LEARNS, ...A_RESTARTS_AND_RESTORES]],
    ['the same history without a restart',
        [...FOUR_OFFLINE_EDITS, ...OLD_COPY_ON_C, ...B_DELETES_AND_A_LEARNS, ...A_RESTARTS_AND_RESTORES.slice(1)]],
    ['a third device returns after only two edits',
        [['09:58', 'A', 'edit'], ['10:00', 'A', 'edit'], ...OLD_COPY_ON_C, ...B_DELETES_AND_A_LEARNS,
            ...A_RESTARTS_AND_RESTORES.slice(0, 3), ['12:12', 'B', 'sync'], ['12:30', 'C', 'sync']]],
    ['a third device returns with an old delete after a task was deleted forever',
        [...FOUR_OFFLINE_EDITS.slice(0, 3), ['10:00', 'A', 'delete'], ...OLD_COPY_ON_C, ['12:00', 'B', 'edit'],
            ['12:01', 'B', 'sync'], ['12:03', 'A', 'sync'], ['12:04', 'A', 'restart'], ['12:10', 'A', 'delete'],
            ['12:11', 'A', 'purge'], ['12:12', 'A', 'sync'], ['12:30', 'C', 'sync']]],
    ['a device deletes a task that another device edited with a clock half an hour ahead',
        [['12:30', 'A', 'edit'], ['12:01', 'A', 'sync'], ['12:02', 'B', 'sync'], ['12:03', 'B', 'delete'],
            ['12:06', 'B', 'sync'], ['12:07', 'A', 'sync']]],
    ['a device edits a task again that another device edited with a clock half an hour ahead',
        [['12:30', 'A', 'edit'], ['12:01', 'A', 'sync'], ['12:02', 'B', 'sync'], ['12:03', 'B', 'delete'],
            ['12:04', 'B', 'restore'], ['12:06', 'B', 'sync'], ['12:07', 'A', 'sync']]],
];

const SETTLING_SYNCS: readonly Step[] = [
    ['12:40', 'A', 'sync'], ['12:41', 'B', 'sync'], ['12:42', 'C', 'sync'],
    ['12:43', 'A', 'sync'], ['12:44', 'B', 'sync'], ['12:45', 'C', 'sync'],
];

beforeEach(() => { setLogger(() => undefined); });
afterEach(() => {
    setLogger(consoleLogger);
    clearIdleSyncCycleSnapshot();
    databases.splice(0).forEach((database) => database.close());
});

describe('edits and deletes of one task on three devices with real databases', () => {
    it.each(HISTORIES)('keeps the last change everywhere: %s', async (_name, steps) => {
        clock = Date.parse(instant('00:00'));
        const shared: SharedFile = { document: null, uploads: 0 };
        const seed = createMockTask('task', new Date(clock).toISOString());
        const devices: Record<DeviceName, Device> = {
            A: await openDevice('a', { ...seed, title: 'Original', rev: 1, revBy: 'seed' }, shared),
            B: await openDevice('b', { ...seed, title: 'Original', rev: 1, revBy: 'seed' }, shared),
            C: await openDevice('c', { ...seed, title: 'Original', rev: 1, revBy: 'seed' }, shared),
        };
        for (const name of ['A', 'B', 'C'] as const) await devices[name].sync();

        let lastChange: Task | undefined;
        for (const [at, name, step] of [...steps, ...SETTLING_SYNCS]) {
            clock = Date.parse(instant(at));
            if (step === 'sync') await devices[name].sync();
            else if (step === 'restart') await devices[name].restart();
            else lastChange = await devices[name].act(step, `${name} at ${at}`);
        }

        const expected = seenOf(lastChange as Task);
        const copies = {
            a: seenOf(await devices.A.stored()), b: seenOf(await devices.B.stored()),
            c: seenOf(await devices.C.stored()), shared: seenOf((shared.document as unknown as AppData).tasks[0]),
        };
        expect(copies).toEqual({ a: expected, b: expected, c: expected, shared: expected });

        const uploadsWhenSettled = shared.uploads;
        for (const name of ['A', 'B', 'C'] as const) await devices[name].sync();
        expect(shared.uploads).toBe(uploadsWhenSettled);
    });
});
