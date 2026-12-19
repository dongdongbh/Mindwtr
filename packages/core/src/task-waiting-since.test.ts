import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { flushPendingSave, resetForTests, setStorageAdapter, useTaskStore } from './store';
import type { StorageAdapter } from './storage';
import { applyTaskUpdates } from './store-helpers';
import { mergeAppData, mergeAppDataWithStats } from './sync';
import { createMockTask, mockAppData } from './sync-test-utils';
import { normalizeTaskForLoad, normalizeTaskLifecycleFields } from './task-status';
import { TASK_SYNC_FIELD_SCHEMA } from './task-sync-schema';
import { createNextRecurringTask } from './recurrence';
import { undoTaskCompletion } from './undo-task-completion';
import type { Task } from './types';

const CREATED = '2026-11-01T09:00:00.000Z';
const ENTERED = '2026-12-01T15:30:00.000Z';
const EDITED = '2026-12-05T10:00:00.000Z';

const task = (overrides: Partial<Task> = {}): Task => ({
    ...createMockTask('t1', CREATED),
    createdAt: CREATED,
    status: 'next',
    rev: 2,
    revBy: 'device-a',
    ...overrides,
});

describe('waitingSince write rules', () => {
    it('stamps on entering waiting, keeps it through other edits, clears it on leaving and restamps on return', () => {
        const waiting = applyTaskUpdates(task(), { status: 'waiting' }, ENTERED).updatedTask;
        expect(waiting.waitingSince).toBe(ENTERED);

        const edited = applyTaskUpdates(waiting, { title: 'Renamed', assignedTo: 'Ana', dueDate: '2026-12-20' }, EDITED).updatedTask;
        expect(edited.waitingSince).toBe(ENTERED);

        const sameStatus = applyTaskUpdates(edited, { status: 'waiting', waitingSince: undefined }, EDITED).updatedTask;
        expect(sameStatus.waitingSince).toBe(ENTERED);

        const left = applyTaskUpdates(edited, { status: 'next' }, EDITED).updatedTask;
        expect(left.waitingSince).toBeUndefined();

        const back = applyTaskUpdates(left, { status: 'waiting' }, '2026-12-09T08:00:00.000Z').updatedTask;
        expect(back.waitingSince).toBe('2026-12-09T08:00:00.000Z');
    });

    it('honors an explicit valid timestamp, so undo and import restore the original date', () => {
        const restored = applyTaskUpdates(task({ status: 'done' }), { status: 'waiting', waitingSince: ENTERED }, EDITED).updatedTask;
        expect(restored.waitingSince).toBe(ENTERED);

        const invalid = applyTaskUpdates(task(), { status: 'waiting', waitingSince: '2026-12-01' }, EDITED).updatedTask;
        expect(invalid.waitingSince).toBe(EDITED);
    });

    it('keeps the date on a finished task, so Undo and reopening to Waiting continue the same wait', () => {
        const waiting = task({ status: 'waiting', waitingSince: ENTERED });
        for (const status of ['done', 'archived'] as const) {
            const finished = applyTaskUpdates(waiting, { status }, EDITED).updatedTask;
            expect(finished.waitingSince).toBe(ENTERED);
            expect(normalizeTaskForLoad(finished).waitingSince).toBe(ENTERED);
            expect(applyTaskUpdates(finished, { status: 'waiting' }, '2026-12-09T08:00:00.000Z').updatedTask.waitingSince).toBe(ENTERED);
            expect(applyTaskUpdates(finished, { status: 'next' }, '2026-12-09T08:00:00.000Z').updatedTask.waitingSince).toBeUndefined();
        }
        const completedNext = applyTaskUpdates(task(), { status: 'done' }, EDITED).updatedTask;
        expect(applyTaskUpdates(completedNext, { status: 'waiting' }, '2026-12-09T08:00:00.000Z').updatedTask.waitingSince)
            .toBe('2026-12-09T08:00:00.000Z');
    });

    it('keeps it across a project archive and restore', () => {
        const waiting = task({ status: 'waiting', waitingSince: ENTERED });

        const archivedByProject = normalizeTaskLifecycleFields({
            ...waiting,
            status: 'done',
            completedAt: EDITED,
            statusBeforeProjectArchive: 'waiting',
            projectArchivedAt: EDITED,
        });
        expect(archivedByProject.waitingSince).toBe(ENTERED);
        expect(normalizeTaskLifecycleFields({ ...waiting, status: 'someday' }).waitingSince).toBeUndefined();
    });

    it('drops a stray or malformed value on load without touching a valid one', () => {
        expect(normalizeTaskForLoad(task({ status: 'next', waitingSince: ENTERED })).waitingSince).toBeUndefined();
        expect(normalizeTaskForLoad(task({ status: 'waiting', waitingSince: 'yesterday' })).waitingSince).toBeUndefined();
        const valid = task({ status: 'waiting', waitingSince: ENTERED, pushCount: 0 });
        expect(normalizeTaskForLoad(valid).waitingSince).toBe(ENTERED);
    });

    it('starts a waiting recurring follow-up as waiting since its own creation', () => {
        const next = createNextRecurringTask(
            task({ status: 'waiting', waitingSince: ENTERED, dueDate: '2026-12-07', recurrence: { rule: 'weekly' } }),
            EDITED,
            'waiting',
        );
        expect(next?.status).toBe('waiting');
        expect(next?.waitingSince).toBe(EDITED);
    });
});

describe('waitingSince store writes', () => {
    beforeEach(() => {
        const storage: StorageAdapter = {
            getData: vi.fn().mockResolvedValue({ tasks: [], projects: [], sections: [], areas: [], people: [], settings: {} }),
            saveData: vi.fn().mockResolvedValue(undefined),
        };
        setStorageAdapter(storage);
        useTaskStore.setState({
            tasks: [], projects: [], sections: [], areas: [], people: [], settings: { deviceId: 'device-a' },
            isLoading: false, error: null, persistenceFailure: null,
            _allTasks: [], _allProjects: [], _allSections: [], _allAreas: [], _allPeople: [],
            _tasksById: new Map(), _projectsById: new Map(), _sectionsById: new Map(), _areasById: new Map(), _peopleById: new Map(),
            lastDataChangeAt: 0,
        });
        vi.useFakeTimers();
        vi.setSystemTime(new Date(ENTERED));
    });

    afterEach(async () => {
        await flushPendingSave();
        resetForTests();
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('stamps a task created as waiting and a task moved into waiting', async () => {
        const { addTask, moveTask } = useTaskStore.getState();
        await addTask('Reply from Ana', { status: 'waiting', assignedTo: 'Ana' });
        await addTask('Call the bank', { status: 'next' });
        const [created, other] = useTaskStore.getState()._allTasks;
        expect(created.waitingSince).toBe(ENTERED);
        expect(other.waitingSince).toBeUndefined();

        vi.setSystemTime(new Date(EDITED));
        await moveTask(other.id, 'waiting');
        expect(useTaskStore.getState()._tasksById.get(other.id)?.waitingSince).toBe(EDITED);
    });

    it('keeps the original date when a completed waiting task is undone', async () => {
        const { addTask, moveTask } = useTaskStore.getState();
        await addTask('Reply from Ana', { status: 'waiting' });
        const [created] = useTaskStore.getState()._allTasks;
        vi.setSystemTime(new Date(EDITED));
        await moveTask(created.id, 'done');
        vi.setSystemTime(new Date('2026-12-05T10:00:05.000Z'));
        await undoTaskCompletion(created.id, 'waiting', false);
        const restored = useTaskStore.getState()._tasksById.get(created.id);
        expect(restored?.status).toBe('waiting');
        expect(restored?.waitingSince).toBe(ENTERED);
    });
});

describe('waitingSince merge with a client that does not know the field', () => {
    const local = task({ status: 'waiting', waitingSince: ENTERED, rev: 4, updatedAt: ENTERED });

    it('keeps the date when the other copy has the same revision without the field', () => {
        const stripped = { ...local, waitingSince: undefined };
        expect(mergeAppData(mockAppData([local]), mockAppData([stripped])).tasks[0].waitingSince).toBe(ENTERED);
        expect(mergeAppData(mockAppData([stripped]), mockAppData([local])).tasks[0].waitingSince).toBe(ENTERED);
    });

    it('keeps the date when an old client edits the waiting task at a higher revision', () => {
        const oldClientEdit: Task = { ...local, waitingSince: undefined, title: 'Edited on an old app', rev: 5, revBy: 'old', updatedAt: EDITED };
        const merged = mergeAppData(mockAppData([local]), mockAppData([oldClientEdit]));
        expect(merged.tasks[0].title).toBe('Edited on an old app');
        expect(merged.tasks[0].waitingSince).toBe(ENTERED);
        expect(mergeAppDataWithStats(merged, mockAppData([merged.tasks[0]])).stats.tasks.conflicts).toBe(0);
    });

    it('never puts the date back on a task that left waiting', () => {
        const left: Task = { ...local, status: 'next', waitingSince: undefined, rev: 5, updatedAt: EDITED };
        expect(mergeAppData(mockAppData([local]), mockAppData([left])).tasks[0].waitingSince).toBeUndefined();
        expect(mergeAppData(mockAppData([left]), mockAppData([local])).tasks[0].waitingSince).toBeUndefined();
    });

    it('takes the newer stamp when both copies carry one', () => {
        const restamped: Task = { ...local, waitingSince: EDITED, rev: 6, updatedAt: EDITED };
        expect(mergeAppData(mockAppData([local]), mockAppData([restamped])).tasks[0].waitingSince).toBe(EDITED);
    });

    it('converges: a second merge of the result changes nothing', () => {
        const stripped = { ...local, waitingSince: undefined };
        const once = mergeAppData(mockAppData([local]), mockAppData([stripped]));
        const twice = mergeAppDataWithStats(once, mockAppData([once.tasks[0]]));
        expect(twice.data.tasks[0]).toEqual(once.tasks[0]);
        expect(twice.stats.tasks.conflicts).toBe(0);
    });

    const asVersion140Peer = (copy: Task): Task => Object.fromEntries(
        Object.entries(copy).filter(([name]) => TASK_SYNC_FIELD_SCHEMA.some((field) => field.name === name && field.sinceVersion <= 7)),
    ) as Task;

    it('counts no conflict when a 1.4.0 copy of the same revision only lacks the date', () => {
        for (const status of ['waiting', 'done', 'archived'] as const) {
            const ours = task({ status, waitingSince: ENTERED, rev: 4, updatedAt: ENTERED, ...(status === 'waiting' ? {} : { completedAt: EDITED }) });
            const peer = asVersion140Peer(ours);
            expect(peer.waitingSince).toBeUndefined();
            for (const [left, right] of [[ours, peer], [peer, ours]]) {
                const merged = mergeAppDataWithStats(mockAppData([left]), mockAppData([right]));
                expect(merged.stats.tasks.conflicts).toBe(0);
                expect(merged.data.tasks[0].waitingSince).toBe(ENTERED);
            }
        }
    });

    it('keeps the date when a 1.4.0 app completes the waiting task at a higher revision', () => {
        const completedOnOldApp = asVersion140Peer({ ...local, status: 'done', completedAt: EDITED, rev: 5, revBy: 'old', updatedAt: EDITED });
        const merged = mergeAppData(mockAppData([local]), mockAppData([completedOnOldApp]));
        expect(merged.tasks[0].status).toBe('done');
        expect(merged.tasks[0].waitingSince).toBe(ENTERED);
        expect(applyTaskUpdates(merged.tasks[0], { status: 'waiting' }, '2026-12-09T08:00:00.000Z').updatedTask.waitingSince).toBe(ENTERED);
    });

    it('does not bring the date back to a task this device moved to Next and then finished before it synced', () => {
        for (const finished of ['done', 'archived'] as const) {
            const finishedHere = task({ status: finished, completedAt: EDITED, rev: 6, revBy: 'device-a', updatedAt: EDITED });
            for (const [left, right] of [[local, finishedHere], [finishedHere, local]]) {
                const merged = mergeAppData(mockAppData([left]), mockAppData([right]));
                expect(merged.tasks[0].status).toBe(finished);
                expect(merged.tasks[0].waitingSince).toBeUndefined();
            }
        }
    });

    it('keeps the date when a 1.4.0 app archives a finished task in one step', () => {
        const done = task({ status: 'done', completedAt: EDITED, waitingSince: ENTERED, rev: 4, updatedAt: EDITED });
        const archivedOnOldApp = asVersion140Peer({ ...done, status: 'archived', rev: 5, revBy: 'old', updatedAt: '2026-12-09T08:00:00.000Z' });
        expect(mergeAppData(mockAppData([done]), mockAppData([archivedOnOldApp])).tasks[0].waitingSince).toBe(ENTERED);
    });

    it('lets a newer app clear the date by moving the task out of Waiting at a higher revision', () => {
        const done = task({ status: 'done', completedAt: EDITED, waitingSince: ENTERED, rev: 4, updatedAt: EDITED });
        const reopenedToNext = applyTaskUpdates(done, { status: 'next' }, '2026-12-09T08:00:00.000Z').updatedTask;
        expect(reopenedToNext.waitingSince).toBeUndefined();
        const newerCopy: Task = { ...reopenedToNext, rev: 5, revBy: 'device-b' };
        for (const [left, right] of [[done, newerCopy], [newerCopy, done]]) {
            const merged = mergeAppDataWithStats(mockAppData([left]), mockAppData([right]));
            expect(merged.data.tasks[0].status).toBe('next');
            expect(merged.data.tasks[0].waitingSince).toBeUndefined();
        }
    });
});
