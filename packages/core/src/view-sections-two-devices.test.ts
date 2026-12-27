import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyTaskUpdates, normalizeTaskUpdate } from './store-helpers';
import { buildProcessInboxUndoRestoreUpdates } from './process-inbox-model';
import { normalizeProjectUpdate } from './project-status';
import { SqliteAdapter } from './sqlite-adapter';
import { clearIdleSyncCycleSnapshot, runSharedSyncCycle, type SharedSyncCycleContext } from './sync-run';
import { consoleLogger, setLogger, type LogPayload } from './logger';
import { createMockProject, createMockTask } from './sync-test-utils';
import { buildProjectViewSectionUpdate, setTaskViewSectionId } from './view-sections';
import type { AppData, Project, Task } from './types';

const BASE_AT = '2026-12-20T09:00:00.000Z';
const SECTION_AT = '2026-12-20T10:00:00.000Z';
const LATER_EDIT_AT = '2026-12-20T11:00:00.000Z';
const CLEAR_AT = '2026-12-20T15:00:00.000Z';
const SOMEDAY = { someday: 'books' };

type Entity = 'task' | 'project';
type Item = Task | Project;
type SharedFile = { document: AppData | null; uploads: number };
type Phone = {
    item: () => Promise<Item>;
    edit: (change: (current: Item) => Item) => Promise<void>;
    sync: () => Promise<void>;
};

const overTheWire = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const databases: DatabaseSync[] = [];
let clock = 0;

const documentOf = (entity: Entity, item: Item): AppData => ({
    tasks: entity === 'task' ? [item as Task] : [],
    projects: entity === 'project' ? [item as Project] : [],
    sections: [], areas: [], people: [], settings: {},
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
    });
};

const openPhone = async (entity: Entity, seed: Item, shared: SharedFile): Promise<Phone> => {
    const adapter = openAdapter();
    await adapter.saveData(documentOf(entity, seed));
    const item = async () => {
        const data = await adapter.getData();
        return (entity === 'task' ? data.tasks[0] : data.projects[0]) as Item;
    };
    return {
        item,
        edit: async (change) => { await adapter.saveData(documentOf(entity, change(await item()))); },
        sync: async () => {
            clearIdleSyncCycleSnapshot();
            clock += 60_000;
            const local = await adapter.getData();
            const result = await runSharedSyncCycle({
                options: {},
                now: () => new Date(clock),
                storage: {
                    readPersistedLocal: async (options) => adapter.getData(options),
                    persistLocal: async (data, options) => { await adapter.saveData(data, options); },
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
                    getLastDataChangeAt: () => 1, getInMemorySnapshot: () => local, captureInMemorySnapshot: () => local,
                    flushPendingSave: async () => undefined, setUiError: () => undefined, getSettings: () => local.settings,
                },
                hooks: {
                    setupCycle: async () => ({
                        kind: 'ready', backend: 'file', fastSyncScope: null, locationScope: null,
                        io: {
                            readRemote: async () => shared.document ? overTheWire(shared.document) : null,
                            writeRemote: async (data: AppData) => {
                                shared.document = overTheWire(data);
                                shared.uploads += 1;
                                return { fingerprint: `upload-${shared.uploads}` };
                            },
                            readRemoteFingerprint: async () => null,
                        },
                    }),
                    requestFollowUp: () => undefined, requestFollowUpAfter: () => undefined,
                    formatErrorMessage: String, finalizeErrorStatus: async () => undefined, finalizeSuccess: async () => undefined,
                },
                policy: {
                    preSyncAttachmentsBeforeFastCheck: false, enableReadCheckSkip: false,
                    postMergeAttachmentErrorPolicy: 'warn', attachmentPhasesEnabled: false,
                },
            } as unknown as SharedSyncCycleContext);
            expect(result.error).toBeUndefined();
        },
    };
};

const itemOf = (entity: Entity, patch: Partial<Item>): Item => ({
    ...(entity === 'task' ? { ...createMockTask('item', BASE_AT), status: 'someday' } : createMockProject('item', BASE_AT)),
    ...patch,
}) as Item;

const sharedItem = (entity: Entity, shared: SharedFile): Item => (
    (entity === 'task' ? shared.document!.tasks[0] : shared.document!.projects[0]) as Item
);

const twoPhones = async (entity: Entity) => {
    const shared: SharedFile = { document: null, uploads: 0 };
    const phoneA = await openPhone(entity, itemOf(entity, {
        viewSectionIds: SOMEDAY, rev: 2, revBy: 'phone-a', updatedAt: SECTION_AT,
    }), shared);
    const phoneB = await openPhone(entity, itemOf(entity, {
        title: 'Edited on phone B', rev: 2, revBy: 'phone-b', updatedAt: LATER_EDIT_AT,
    }), shared);
    return { shared, phoneA, phoneB };
};

const clearBySectionPicker = (entity: Entity) => (current: Item): Item => {
    const updates = entity === 'task'
        ? { viewSectionIds: setTaskViewSectionId(current.viewSectionIds, 'someday', undefined) }
        : buildProjectViewSectionUpdate(current as Project, 'someday')!;
    return { ...current, ...updates, rev: (current.rev ?? 0) + 1, revBy: 'phone-a', updatedAt: CLEAR_AT } as Item;
};

const clearByInboxUndo = (current: Item): Item => {
    const beforeFiling = { ...current, viewSectionIds: undefined } as Task;
    const updates = normalizeTaskUpdate(current as Task, buildProcessInboxUndoRestoreUpdates(beforeFiling));
    return { ...applyTaskUpdates(current as Task, updates, CLEAR_AT).updatedTask, rev: (current.rev ?? 0) + 1, revBy: 'phone-a' };
};

const clearByEmptyProjectPatch = (current: Item): Item => ({
    ...current, ...normalizeProjectUpdate(current as Project, { viewSectionIds: undefined }),
    rev: (current.rev ?? 0) + 1, revBy: 'phone-a', updatedAt: CLEAR_AT,
}) as Item;

beforeEach(() => { clock = Date.parse('2026-12-20T13:00:00.000Z'); });
afterEach(() => { setLogger(consoleLogger); databases.splice(0).forEach((database) => database.close()); });

describe('a section in a view on two phones that each store their data in SQLite', () => {
    it.each(['task', 'project'] as const)('keeps the %s section after a later edit on the other phone, and uploads stop', async (entity) => {
        const lines: LogPayload[] = [];
        setLogger((line) => { lines.push(line); });
        const { shared, phoneA, phoneB } = await twoPhones(entity);
        for (let round = 0; round < 3; round += 1) {
            await phoneA.sync();
            await phoneB.sync();
        }
        expect(lines.filter((line) => line.context?.releaseCheck === 'v1.4.1/view-sections-kept').map((line) => line.context))
            .toEqual([{ releaseCheck: 'v1.4.1/view-sections-kept', entityType: entity, count: 1 }]);
        const uploadsWhenSettled = shared.uploads;
        for (let round = 0; round < 3; round += 1) {
            await phoneA.sync();
            await phoneB.sync();
        }
        expect(shared.uploads).toBe(uploadsWhenSettled);
        for (const phone of [phoneA, phoneB]) {
            expect(await phone.item()).toMatchObject({ title: 'Edited on phone B', viewSectionIds: SOMEDAY });
        }
        expect(sharedItem(entity, shared)).toMatchObject({ title: 'Edited on phone B', viewSectionIds: SOMEDAY });
    });

    it.each([
        ['task', 'the section picker', clearBySectionPicker('task')],
        ['project', 'the section picker', clearBySectionPicker('project')],
        ['task', 'Process Inbox Undo', clearByInboxUndo],
        ['project', 'an update without a section', clearByEmptyProjectPatch],
    ] as const)('takes a %s section removed by %s to the other phone', async (entity, _source, clear) => {
        const { shared, phoneA, phoneB } = await twoPhones(entity);
        for (const phone of [phoneA, phoneB, phoneA, phoneB]) await phone.sync();
        expect((await phoneB.item()).viewSectionIds).toEqual(SOMEDAY);
        await phoneA.edit(clear);
        for (const phone of [phoneA, phoneB, phoneA, phoneB]) await phone.sync();
        const uploadsWhenSettled = shared.uploads;
        for (const phone of [phoneA, phoneB]) {
            await phone.sync();
            expect((await phone.item()).viewSectionIds).toEqual({});
            expect((await phone.item()).title).toBe('Edited on phone B');
        }
        expect(sharedItem(entity, shared)).toMatchObject({ title: 'Edited on phone B' });
        expect(sharedItem(entity, shared).viewSectionIds).toEqual({});
        expect(shared.uploads).toBe(uploadsWhenSettled);
    });
});

describe('an update that removes every view section', () => {
    it.each([undefined, null])('stores an empty map for %s only when the item had one', (value) => {
        const updates = { viewSectionIds: value as undefined };
        const task = itemOf('task', {}) as Task;
        const project = itemOf('project', {}) as Project;
        expect(normalizeTaskUpdate({ ...task, viewSectionIds: SOMEDAY }, updates).viewSectionIds).toEqual({});
        expect(normalizeProjectUpdate({ ...project, viewSectionIds: SOMEDAY }, updates).viewSectionIds).toEqual({});
        expect(normalizeTaskUpdate(task, updates).viewSectionIds).toBeUndefined();
        expect(normalizeProjectUpdate(project, updates).viewSectionIds).toBeUndefined();
    });

    it('reads as no section when Undo compares the task with the one before filing', () => {
        const undone = itemOf('task', { viewSectionIds: {} }) as Task;
        expect(buildProcessInboxUndoRestoreUpdates(undone)).toEqual(buildProcessInboxUndoRestoreUpdates({ ...undone, viewSectionIds: undefined }));
    });
});
