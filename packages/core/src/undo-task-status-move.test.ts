import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { flushPendingSave, resetForTests, setStorageAdapter, useTaskStore } from './store';
import { getReferenceTaskFieldClears } from './store-helpers';
import { getTaskReminderPolicy } from './task-reminder-policy';
import { runSyncStoreSave } from './store-write-gate';
import { mergeAppDataWithStats } from './sync';
import { mockAppData } from './sync-test-utils';
import type { Task, TaskStatus } from './types';
import { moveTaskWithUndo, undoTaskStatusMove } from './undo-task-status-move';

const store = () => useTaskStore.getState();
const taskById = (id: string) => store()._tasksById.get(id)!;

const addTask = async (title: string, props: Partial<Task>, after: Partial<Task> = {}): Promise<string> => {
    await store().addTask(title, props);
    const id = [...store()._allTasks].reverse().find((task) => task.title === title)!.id;
    if (Object.keys(after).length > 0) await store().updateTask(id, after);
    return id;
};

const movedFields = (task: Task) => {
    const fields = ['status', 'waitingSince', 'reminderPolicy', ...Object.keys(getReferenceTaskFieldClears(0, 0))] as (keyof Task)[];
    const values = Object.fromEntries(fields.map((field) => [field, task[field] ?? null]));
    return {
        ...values,
        recurrence: task.recurrence && typeof task.recurrence === 'object' ? task.recurrence.rule : task.recurrence ?? null,
        dueReminderLeadMinutes: task.dueReminderLeadMinutes ?? 0,
        startReminderLeadMinutes: task.startReminderLeadMinutes ?? 0,
    };
};

const moveAndUndo = async (id: string, status: TaskStatus) => {
    const before = movedFields(taskById(id));
    const moved = await moveTaskWithUndo(id, status);
    expect(moved.success).toBe(true);
    const undone = await undoTaskStatusMove(id, moved.undo!);
    expect(undone.success).toBe(true);
    return { before, after: movedFields(taskById(id)) };
};

describe('Undo of a status move', () => {
    beforeEach(() => {
        resetForTests();
        setStorageAdapter({
            getData: async () => ({ tasks: [], projects: [], sections: [], areas: [], settings: {} }),
            saveData: vi.fn(async () => undefined),
        });
        useTaskStore.setState({
            tasks: [], projects: [], sections: [], areas: [], settings: {},
            _allTasks: [], _allProjects: [], _allSections: [], _allAreas: [],
            _tasksById: new Map(), _projectsById: new Map(), _sectionsById: new Map(), _areasById: new Map(),
            isLoading: false, error: null, persistenceFailure: null, lastDataChangeAt: 0,
        });
    });
    afterEach(async () => { await flushPendingSave(); resetForTests(); });

    it('brings back due date, recurrence, priority, estimate, reminders and the Focus star after a move to Reference', async () => {
        const id = await addTask('Ref', {
            status: 'next', dueDate: '2027-01-20', priority: 'high', timeEstimate: '30min',
            recurrence: { rule: 'weekly' }, dueReminderLeadMinutes: 30,
        } as Partial<Task>, { isFocusedToday: true });
        await store().updateTask(id, { focusOrder: 2, boardOrder: 4 });

        const { before, after } = await moveAndUndo(id, 'reference');

        expect(before).toMatchObject({ status: 'next', dueDate: '2027-01-20', priority: 'high', isFocusedToday: true, focusOrder: 2 });
        expect(after).toEqual(before);
    });

    it('keeps the original waiting-since date when a move out of Waiting is undone', async () => {
        const id = await addTask('W', { status: 'waiting' } as Partial<Task>, { waitingSince: '2026-11-01T00:00:00.000Z' });

        const { before, after } = await moveAndUndo(id, 'someday');

        expect(after.waitingSince).toBe('2026-11-01T00:00:00.000Z');
        expect(after).toEqual(before);
    });

    it('keeps the Board order and the Focus order of a starred task after a move to Someday is undone', async () => {
        const id = await addTask('S', { status: 'next' } as Partial<Task>, { isFocusedToday: true });
        await store().updateTask(id, { focusOrder: 0, boardOrder: 3 });

        const { before, after } = await moveAndUndo(id, 'someday');

        expect(before).toMatchObject({ boardOrder: 3, focusOrder: 0, isFocusedToday: true });
        expect(after).toEqual(before);
    });

    const ORIGINS: TaskStatus[] = ['inbox', 'next', 'waiting', 'someday', 'reference'];
    const TARGETS: TaskStatus[] = ['inbox', 'next', 'waiting', 'someday', 'reference', 'archived'];
    const comparable = (task: Task) => {
        const { rev: _rev, revBy: _revBy, updatedAt: _updatedAt, ...rest } = task;
        return JSON.parse(JSON.stringify(rest));
    };

    it.each(ORIGINS.flatMap((from) => TARGETS.filter((to) => to !== from).map((to) => ({ from, to }))))(
        'leaves every field of a fully filled $from task as it was after a move to $to is undone',
        async ({ from, to }) => {
            await store().addProject('Home', '#000000');
            const projectId = store()._allProjects.find((project) => project.title === 'Home')!.id;
            await store().addSection(projectId, 'Garden');
            const sectionId = store()._allSections.find((section) => section.title === 'Garden')!.id;
            const id = await addTask('Loaded', {
                status: from, projectId, sectionId, contexts: ['@home'], tags: ['#yard'], assignedTo: 'Sam',
                dueDate: '2026-12-10', priority: 'high', timeEstimate: '30min', energyLevel: 'low',
                dueReminderLeadMinutes: 30, startReminderLeadMinutes: 15, description: 'Notes',
                reviewAt: '2027-02-01', repeatReminderMinutes: 15, reminderPolicy: 'skip',
            } as Partial<Task>, {
                recurrence: { rule: 'weekly' }, showFutureRecurrence: true, relativeStartOffset: { amount: -2, unit: 'day' },
            });
            const starrable = from !== 'inbox';
            if (starrable) await store().updateTask(id, { isFocusedToday: true });
            await store().updateTask(id, {
                ...(starrable ? { focusOrder: 1 } : {}), boardOrder: 2, pushCount: 3,
                ...(from === 'waiting' ? { waitingSince: '2026-11-01T00:00:00.000Z' } : {}),
            });
            const loaded = taskById(id);
            if (from !== 'reference') {
                const unstarred = starrable ? [] : ['isFocusedToday', 'focusOrder'];
                const clearedByReference = Object.keys(getReferenceTaskFieldClears(0, 0))
                    .filter((field) => field !== 'status' && !unstarred.includes(field));
                expect(clearedByReference.filter((field) => [undefined, null, false, 0].includes(loaded[field as keyof Task] as never))).toEqual([]);
            }
            const before = comparable(loaded);

            const moved = await moveTaskWithUndo(id, to);
            expect(moved.success).toBe(true);
            expect(comparable(taskById(id))).not.toEqual(before);
            expect((await undoTaskStatusMove(id, moved.undo!)).success).toBe(true);

            expect(comparable(taskById(id))).toEqual(before);
        },
    );

    it('keeps a legacy task without a reminder policy silent after a move to Reference is undone', async () => {
        const legacy = {
            id: 'legacy', title: 'Legacy', status: 'next', tags: [], contexts: [], rev: 1, revBy: 'old-device',
            createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
            dueDate: '2027-01-20', suppressMindwtrReminders: true,
        } as Task;
        useTaskStore.setState({ _allTasks: [legacy] });
        const meaning = (task: Task) => ({
            ...comparable(task), reminderPolicy: getTaskReminderPolicy(task), isFocusedToday: task.isFocusedToday === true,
            dueReminderLeadMinutes: task.dueReminderLeadMinutes ?? 0, startReminderLeadMinutes: task.startReminderLeadMinutes ?? 0,
        });
        const before = meaning(taskById('legacy'));

        const moved = await moveTaskWithUndo('legacy', 'reference');
        expect((await undoTaskStatusMove('legacy', moved.undo!)).success).toBe(true);

        expect(before.reminderPolicy).toBe('skip');
        expect(meaning(taskById('legacy'))).toEqual(before);
    });

    it('lets two quick Undo clicks restore once without a conflict', async () => {
        const id = await addTask('Double', { status: 'next', priority: 'high' } as Partial<Task>);
        const moved = await moveTaskWithUndo(id, 'reference');

        const [first, second] = await Promise.all([undoTaskStatusMove(id, moved.undo!), undoTaskStatusMove(id, moved.undo!)]);

        expect(first.success).toBe(true);
        expect(second.success).toBe(true);
        expect(taskById(id)).toMatchObject({ status: 'next', priority: 'high' });
    });

    it('snapshots the task a pending sync save wrote, so the Undo keeps the synced fields', async () => {
        const id = await addTask('Synced later', { status: 'next', dueDate: '2027-01-20' } as Partial<Task>);
        const local = taskById(id);
        let release!: () => void;
        const held = new Promise<void>((resolve) => { release = resolve; });
        const save = runSyncStoreSave(async () => {
            await held;
            useTaskStore.setState({ _allTasks: [{ ...local, dueDate: '2027-03-01', rev: (local.rev ?? 0) + 1, revBy: 'other-device' }] });
        });

        const move = moveTaskWithUndo(id, 'reference');
        release();
        await save;
        const moved = await move;
        expect((await undoTaskStatusMove(id, moved.undo!)).success).toBe(true);

        expect(taskById(id)).toMatchObject({ status: 'next', dueDate: '2027-03-01' });
    });

    it('refuses the Undo when the task was edited after the move, and keeps the edit', async () => {
        const id = await addTask('Edited', { status: 'next', dueDate: '2027-01-20' } as Partial<Task>);
        const moved = await moveTaskWithUndo(id, 'reference');
        await store().updateTask(id, { title: 'Edited later' });

        const undone = await undoTaskStatusMove(id, moved.undo!);

        expect(undone.success).toBe(false);
        expect(undone.error).toMatch(/^STALE_REVISION/);
        expect(taskById(id)).toMatchObject({ title: 'Edited later', status: 'reference' });
        expect(taskById(id).dueDate).toBeUndefined();
    });

    it('refuses the Undo when the task was deleted after the move', async () => {
        const id = await addTask('Gone', { status: 'next' } as Partial<Task>);
        const moved = await moveTaskWithUndo(id, 'someday');
        await store().deleteTask(id);

        const undone = await undoTaskStatusMove(id, moved.undo!);

        expect(undone.success).toBe(false);
        expect(store()._tasksById.get(id)?.deletedAt).toBeTruthy();
    });

    it('treats a second Undo of the same move as done, not as a conflict', async () => {
        const id = await addTask('Twice', { status: 'next', priority: 'high' } as Partial<Task>);
        const moved = await moveTaskWithUndo(id, 'reference');

        expect((await undoTaskStatusMove(id, moved.undo!)).success).toBe(true);
        const revision = taskById(id).rev;
        expect((await undoTaskStatusMove(id, moved.undo!)).success).toBe(true);
        expect(taskById(id).rev).toBe(revision);
        expect(taskById(id)).toMatchObject({ status: 'next', priority: 'high' });
    });

    it('restores every field but the star when Focus filled up after the move', async () => {
        useTaskStore.setState({ settings: { ...store().settings, gtd: { ...store().settings.gtd, focusTaskLimit: 1 } } });
        const id = await addTask('Starred', { status: 'next', dueDate: '2027-01-20' } as Partial<Task>, { isFocusedToday: true });
        const moved = await moveTaskWithUndo(id, 'reference');
        await addTask('Other', { status: 'next' } as Partial<Task>, { isFocusedToday: true });

        const undone = await undoTaskStatusMove(id, moved.undo!);

        expect(undone.success).toBe(true);
        expect(taskById(id)).toMatchObject({ status: 'next', dueDate: '2027-01-20', isFocusedToday: false });
        expect(store().getFocusedCount()).toBe(1);
    });

    it('converges: after the Undo syncs, merging again gives no conflicts and no changes', async () => {
        const id = await addTask('Synced', {
            status: 'next', dueDate: '2027-01-20', priority: 'high', recurrence: { rule: 'weekly' },
        } as Partial<Task>, { isFocusedToday: true });
        const peer = structuredClone(taskById(id));
        const moved = await moveTaskWithUndo(id, 'reference');
        await undoTaskStatusMove(id, moved.undo!);
        const local = structuredClone(taskById(id));

        const merged = (a: Task, b: Task) => mergeAppDataWithStats(mockAppData([a]), mockAppData([b]));
        const first = merged(local, peer);
        const synced = first.data.tasks.find((task) => task.id === id)!;
        const peerSynced = merged(peer, local).data.tasks.find((task) => task.id === id)!;
        const second = merged(synced, peerSynced);

        expect(first.stats.tasks.conflicts).toBe(0);
        expect(synced).toMatchObject({ status: 'next', dueDate: '2027-01-20', priority: 'high', isFocusedToday: true });
        expect(peerSynced).toEqual(synced);
        expect(second.stats.tasks.conflicts).toBe(0);
        expect(second.data.tasks.find((task) => task.id === id)).toEqual(synced);
    });
});
