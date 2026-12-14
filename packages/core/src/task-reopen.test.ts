import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { flushPendingSave, resetForTests, setStorageAdapter, useTaskStore } from './store';
import { mockAppData } from './sync-test-utils';
import { configureTaskReopenSnapshotStorage, disableTaskReopenTracking, TASK_REOPEN_FALLBACK_STATUS, TASK_REOPEN_SNAPSHOT_LIMIT } from './task-reopen-snapshots';
import type { Task } from './types';
import { reopenTask, settleTaskReopenFollowUps, undoTaskCompletion } from './undo-task-completion';
import { moveTaskWithUndo, undoTaskStatusMove } from './undo-task-status-move';

const NOW = new Date().toISOString();
const task = (id: string, extra: Partial<Task> = {}): Task => ({
    id, title: id, status: 'next', tags: [], contexts: [], createdAt: NOW, updatedAt: NOW, ...extra,
});

const memoryStorage = () => {
    let value: string | null = null;
    return { read: () => value, write: (next: string) => { value = next; } };
};

const seed = (tasks: Task[], gtd: { focusTaskLimit?: number } = {}) => {
    useTaskStore.setState({ _allTasks: tasks, settings: { deviceId: 'this-device', gtd }, isLoading: false, error: null });
};
const row = (id: string) => useTaskStore.getState()._tasksById.get(id)!;
const complete = async (id: string) => {
    expect((await useTaskStore.getState().updateTask(id, { status: 'done' })).success).toBe(true);
    expect(row(id)).toMatchObject({ status: 'done', isFocusedToday: false });
};

describe('reopening a completed task (#1302)', () => {
    beforeEach(() => {
        resetForTests();
        configureTaskReopenSnapshotStorage(null);
        setStorageAdapter({ getData: async () => mockAppData(), saveData: async () => undefined });
    });
    afterEach(async () => {
        await flushPendingSave();
        configureTaskReopenSnapshotStorage(null);
        resetForTests();
    });

    it('restores the status, the Focus star and its order', async () => {
        seed([task('a', { status: 'waiting', isFocusedToday: true, focusOrder: 3 })]);
        await complete('a');
        await reopenTask('a');
        expect(row('a')).toMatchObject({ status: 'waiting', isFocusedToday: true, focusOrder: 3 });
        expect(row('a').completedAt).toBeUndefined();
    });

    it('remembers the star across a restart through the device storage', async () => {
        const storage = memoryStorage();
        configureTaskReopenSnapshotStorage(storage);
        seed([task('a', { isFocusedToday: true, focusOrder: 1 })]);
        await complete('a');

        configureTaskReopenSnapshotStorage(null);
        configureTaskReopenSnapshotStorage(storage);
        await reopenTask('a');
        expect(row('a')).toMatchObject({ status: 'next', isFocusedToday: true, focusOrder: 1 });
        expect(JSON.parse(storage.read() ?? '[]')).toEqual([]);
    });

    it('reopens without the star when Focus is full', async () => {
        seed([
            task('a', { isFocusedToday: true, focusOrder: 0 }),
            task('b', { isFocusedToday: true, focusOrder: 1 }),
        ], { focusTaskLimit: 2 });
        await complete('a');
        useTaskStore.setState((state) => ({ _allTasks: [...state._allTasks, task('c', { isFocusedToday: true, focusOrder: 2 })] }));
        await reopenTask('a');
        expect(row('a')).toMatchObject({ status: 'next' });
        expect(row('a').isFocusedToday).not.toBe(true);
    });

    it('uses the fallback status when this device has no record of the completion', async () => {
        seed([task('a', { status: 'done', completedAt: NOW })]);
        await reopenTask('a');
        expect(TASK_REOPEN_FALLBACK_STATUS).toBe('next');
        expect(row('a').status).toBe('next');
    });

    it('ignores a record from an older completion of the same task', async () => {
        seed([task('a', { isFocusedToday: true })]);
        await complete('a');
        const later = new Date(Date.now() + 60_000).toISOString();
        useTaskStore.setState((state) => ({ _allTasks: state._allTasks.map((entry) => ({ ...entry, completedAt: later })) }));
        await reopenTask('a');
        expect(row('a').isFocusedToday).not.toBe(true);
    });

    it('keeps only the most recent completions', async () => {
        const storage = memoryStorage();
        configureTaskReopenSnapshotStorage(storage);
        const many = Array.from({ length: TASK_REOPEN_SNAPSHOT_LIMIT + 5 }, (_, index) => task(`t${index}`));
        seed(many);
        expect((await useTaskStore.getState().batchUpdateTasks(many.map((entry) => ({ id: entry.id, updates: { status: 'done' } })))).success).toBe(true);
        const stored = JSON.parse(storage.read() ?? '[]') as [string, unknown][];
        expect(stored).toHaveLength(TASK_REOPEN_SNAPSHOT_LIMIT);
        expect(stored[0][0]).toBe('t5');
    });

    it('removes the next occurrence of a recurring task when nothing edited it', async () => {
        seed([]);
        const created = await useTaskStore.getState().addTask('Water the plants', { status: 'next', recurrence: { rule: 'daily', strategy: 'strict' }, dueDate: '2026-10-25' });
        await complete(created.id);
        const next = useTaskStore.getState()._allTasks.find((entry) => entry.id !== created.id && !entry.deletedAt)!;
        await reopenTask(created.id);
        expect(row(created.id).status).toBe('next');
        expect(useTaskStore.getState()._allTasks.find((entry) => entry.id === next.id)?.deletedAt).toBeTruthy();
    });

    it('lets Undo of a completion restore the Focus order', async () => {
        seed([task('a', { isFocusedToday: true, focusOrder: 4 })]);
        await complete('a');
        await undoTaskCompletion('a', 'next', true);
        expect(row('a')).toMatchObject({ status: 'next', isFocusedToday: true, focusOrder: 4 });
    });

    it('keeps an explicitly chosen status and restores only the star', async () => {
        seed([task('a', { status: 'next', isFocusedToday: true, focusOrder: 2 })]);
        await complete('a');
        await useTaskStore.getState().moveTask('a', 'waiting');
        await settleTaskReopenFollowUps();
        expect(row('a')).toMatchObject({ status: 'waiting', isFocusedToday: true, focusOrder: 2 });
    });

    it.each([
        ['a task editor status change', (id: string) => useTaskStore.getState().updateTask(id, { status: 'waiting', title: 'Edited title' })],
        ['a Board drag or a navigation drop', (id: string) => useTaskStore.getState().moveTask(id, 'waiting')],
        ['a bulk status change', (id: string) => useTaskStore.getState().batchMoveTasks([id], 'waiting')],
        ['a bulk edit', (id: string) => useTaskStore.getState().batchUpdateTasks([{ id, updates: { status: 'waiting' } }])],
    ])('brings back the star and order when %s reopens a done task', async (_name, reopen) => {
        seed([task('a', { isFocusedToday: true, focusOrder: 5 })]);
        await complete('a');
        expect((await reopen('a')).success).toBe(true);
        await settleTaskReopenFollowUps();
        expect(row('a')).toMatchObject({ status: 'waiting', isFocusedToday: true, focusOrder: 5 });
    });

    it('lets Undo of the status move put the reopened task back in Done after its star came back', async () => {
        seed([task('a', { isFocusedToday: true, focusOrder: 5 })]);
        await complete('a');
        const moved = await moveTaskWithUndo('a', 'waiting');
        expect(row('a')).toMatchObject({ status: 'waiting', isFocusedToday: true, focusOrder: 5 });
        expect((await undoTaskStatusMove('a', moved.undo!)).success).toBe(true);
        expect(row('a')).toMatchObject({ status: 'done', isFocusedToday: false });
    });

    it('removes an untouched next occurrence when a status change reopens a recurring task', async () => {
        seed([]);
        const created = await useTaskStore.getState().addTask('Water the plants', { status: 'next', recurrence: { rule: 'daily', strategy: 'strict' }, dueDate: '2026-10-25' });
        await complete(created.id);
        const next = useTaskStore.getState()._allTasks.find((entry) => entry.id !== created.id && !entry.deletedAt)!;
        await useTaskStore.getState().moveTask(created.id, 'next');
        await settleTaskReopenFollowUps();
        expect(useTaskStore.getState()._allTasks.find((entry) => entry.id === next.id)?.deletedAt).toBeTruthy();
    });

    it('leaves the star and the record alone when sync or a reload reopens the task', async () => {
        seed([task('a', { isFocusedToday: true, focusOrder: 5 })]);
        await complete('a');
        const synced = { ...row('a'), status: 'next' as const, completedAt: undefined, rev: 9, revBy: 'other-device' };
        useTaskStore.setState((state) => ({ _allTasks: state._allTasks.map((entry) => entry.id === 'a' ? synced : entry) }));
        await settleTaskReopenFollowUps();
        expect(row('a')).toMatchObject({ status: 'next', isFocusedToday: false });
        expect(row('a').focusOrder).toBeUndefined();

        seed([task('b', { isFocusedToday: true, focusOrder: 6 })]);
        await complete('b');
        const doneB = row('b');
        const loaded = mockAppData([{ ...doneB, status: 'next', completedAt: undefined, rev: 9, revBy: 'other-device' }]);
        setStorageAdapter({ getData: async () => loaded, saveData: async () => undefined });
        await useTaskStore.getState().fetchData({ silent: true });
        await settleTaskReopenFollowUps();
        expect(row('b')).toMatchObject({ status: 'next', isFocusedToday: false });

        useTaskStore.setState((state) => ({ _allTasks: state._allTasks.map((entry) => entry.id === 'b' ? doneB : entry) }));
        expect((await useTaskStore.getState().moveTask('b', 'next')).success).toBe(true);
        await settleTaskReopenFollowUps();
        expect(row('b').isFocusedToday).toBe(true);
    });

    it('does nothing in a process that never turned tracking on, such as the MCP server', async () => {
        disableTaskReopenTracking();
        seed([task('a', { isFocusedToday: true, focusOrder: 5 })]);
        await complete('a');
        await useTaskStore.getState().moveTask('a', 'next');
        await settleTaskReopenFollowUps();
        expect(row('a').isFocusedToday).toBe(false);
    });
});
