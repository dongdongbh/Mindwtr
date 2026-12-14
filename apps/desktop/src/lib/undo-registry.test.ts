import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    flushPendingSave,
    mergeAppData,
    resetForTests,
    setStorageAdapter,
    undoTaskCompletion,
    useTaskStore,
    type AppData,
    type Task,
} from '@mindwtr/core';
import { mockAppData } from '../../../../packages/core/src/sync-test-utils';
import { useUiStore } from '../store/ui-store';
import { createTaskListScope } from '../components/views/list/task-list-scope';
import { clearUndoableAction, registerUndoableAction, showUndoToast, takeRedoableAction, takeUndoableAction } from './undo-registry';

describe('undo-registry', () => {
    beforeEach(() => {
        clearUndoableAction();
    });

    it('returns the last registered action once', () => {
        const action = vi.fn();
        registerUndoableAction(action);

        const undo = takeUndoableAction();
        undo?.();

        expect(action).toHaveBeenCalledTimes(1);
        expect(takeUndoableAction()).toBeNull();
    });

    it('keeps only the most recent action', () => {
        const first = vi.fn();
        const second = vi.fn();
        registerUndoableAction(first);
        registerUndoableAction(second);

        takeUndoableAction()?.();

        expect(first).not.toHaveBeenCalled();
        expect(second).toHaveBeenCalledTimes(1);
    });

    it('clears the registry when the returned closure runs (toast click)', () => {
        const action = vi.fn();
        const undo = registerUndoableAction(action);

        undo();

        expect(action).toHaveBeenCalledTimes(1);
        expect(takeUndoableAction()).toBeNull();
    });

    it('does not clear a newer action when a stale closure runs', () => {
        const first = vi.fn();
        const second = vi.fn();
        const undoFirst = registerUndoableAction(first);
        registerUndoableAction(second);

        undoFirst();

        expect(takeUndoableAction()).not.toBeNull();
    });
});

describe('redo', () => {
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
    const showToast = vi.fn();

    beforeEach(() => {
        clearUndoableAction();
        showToast.mockReset();
        useUiStore.setState({ showToast });
        useTaskStore.setState((state) => ({
            settings: { ...state.settings, undoNotificationsEnabled: true },
            _allTasks: [{ id: 't1', title: 'Task 1', status: 'done', rev: 2, revBy: 'this-device', updatedAt: '2026-12-14T10:00:00.000Z' } as Task],
        }));
    });

    it('re-applies the undone action once the undo write settles, then offers undo again', async () => {
        const undo = vi.fn(async () => ({ success: true }));
        const redo = vi.fn(async () => ({ success: true }));
        registerUndoableAction(undo, { taskIds: ['t1'], redo });

        expect(takeRedoableAction()).toBeNull();
        takeUndoableAction()?.();
        await settle();
        takeRedoableAction()?.();
        await settle();

        expect(redo).toHaveBeenCalledTimes(1);
        expect(takeRedoableAction()).toBeNull();
        takeUndoableAction()?.();
        expect(undo).toHaveBeenCalledTimes(2);
    });

    it('drops the redo when a new undoable action happens', async () => {
        const redo = vi.fn();
        registerUndoableAction(async () => ({ success: true }), { taskIds: ['t1'], redo });
        takeUndoableAction()?.();
        await settle();

        registerUndoableAction(vi.fn());

        expect(takeRedoableAction()).toBeNull();
        expect(redo).not.toHaveBeenCalled();
    });

    it('offers no redo when the undo failed', async () => {
        registerUndoableAction(async () => ({ success: false, error: 'STALE_REVISION' }), { taskIds: ['t1'], redo: vi.fn() });
        takeUndoableAction()?.();
        await settle();

        expect(takeRedoableAction()).toBeNull();
    });

    it('refuses with a conflict message when the task changed after the undo', async () => {
        const redo = vi.fn();
        registerUndoableAction(async () => ({ success: true }), { taskIds: ['t1'], redo });
        takeUndoableAction()?.();
        await settle();
        useTaskStore.setState({
            _allTasks: [{ id: 't1', title: 'Task 1', status: 'next', rev: 3, revBy: 'this-device', updatedAt: '2026-12-14T10:01:00.000Z' } as Task],
        });

        takeRedoableAction()?.();
        await settle();

        expect(redo).not.toHaveBeenCalled();
        expect(showToast).toHaveBeenCalledWith(expect.stringMatching(/changed since the undo/), 'error');
    });

    it('shows the action message again with Undo after a redo from a toast action', async () => {
        const undo = vi.fn(async () => ({ success: true }));
        showUndoToast('Task 1 marked Done', undo, undefined, { taskIds: ['t1'], redo: async () => ({ success: true }) });
        takeUndoableAction()?.();
        await settle();
        showToast.mockReset();

        takeRedoableAction()?.();
        await settle();

        expect(showToast).toHaveBeenCalledWith('Task 1 marked Done', 'info', 5000, expect.objectContaining({ onClick: expect.any(Function) }));
    });
});

describe('undo then redo of a recurring completion, then sync', () => {
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
    let saved: AppData = mockAppData();

    beforeEach(() => {
        clearUndoableAction();
        resetForTests();
        setStorageAdapter({
            getData: async () => mockAppData(),
            saveData: async (data: AppData) => { saved = structuredClone(data); },
        });
        useTaskStore.setState({ _allTasks: [], tasks: [], _tasksById: new Map(), _allProjects: [], projects: [],
            _allSections: [], sections: [], _allAreas: [], areas: [], settings: { deviceId: 'this-device' }, isLoading: false, error: null });
    });
    afterEach(async () => { await flushPendingSave(); resetForTests(); });

    it('walks a keyboard status move through undo, redo and undo again in the real store', async () => {
        const store = () => useTaskStore.getState();
        const added = await store().addTask('Call the bank', { status: 'next' });
        const taskId = added.id ?? '';
        const scope = createTaskListScope({
            getTasks: () => store()._allTasks.filter((task) => !task.deletedAt),
            getSelectedIndex: () => 0,
            setSelectedIndex: () => undefined,
            t: (key) => key,
        });
        const status = () => store()._tasksById.get(taskId)?.status;

        scope.setStatusSelected?.('someday');
        await vi.waitFor(() => expect(status()).toBe('someday'));
        await settle();
        takeUndoableAction()?.();
        await vi.waitFor(() => expect(status()).toBe('next'));
        await settle();
        takeRedoableAction()?.();
        await vi.waitFor(() => expect(status()).toBe('someday'));
        await settle();
        takeUndoableAction()?.();
        await vi.waitFor(() => expect(status()).toBe('next'));
    });

    it('drops the redo when a local edit that registers no undo happens after the undo', async () => {
        const store = () => useTaskStore.getState();
        const moved = (await store().addTask('Call the bank', { status: 'next' })).id ?? '';
        const other = (await store().addTask('Pay rent', { status: 'next' })).id ?? '';
        const scope = createTaskListScope({
            getTasks: () => store()._allTasks.filter((task) => task.id === moved),
            getSelectedIndex: () => 0,
            setSelectedIndex: () => undefined,
            t: (key) => key,
        });

        scope.setStatusSelected?.('someday');
        await vi.waitFor(() => expect(store()._tasksById.get(moved)?.status).toBe('someday'));
        await settle();
        takeUndoableAction()?.();
        await vi.waitFor(() => expect(store()._tasksById.get(moved)?.status).toBe('next'));
        await settle();
        await store().updateTask(other, { title: 'Pay rent today' });

        expect(takeRedoableAction()).toBeNull();
        expect(store()._tasksById.get(moved)?.status).toBe('next');
    });

    it('keeps the redo when nothing was written after the undo', async () => {
        const store = () => useTaskStore.getState();
        const moved = (await store().addTask('Call the bank', { status: 'next' })).id ?? '';
        const scope = createTaskListScope({
            getTasks: () => store()._allTasks.filter((task) => task.id === moved),
            getSelectedIndex: () => 0,
            setSelectedIndex: () => undefined,
            t: (key) => key,
        });

        scope.setStatusSelected?.('someday');
        await vi.waitFor(() => expect(store()._tasksById.get(moved)?.status).toBe('someday'));
        await settle();
        takeUndoableAction()?.();
        await vi.waitFor(() => expect(store()._tasksById.get(moved)?.status).toBe('next'));
        await settle();

        expect(takeRedoableAction()).not.toBeNull();
    });

    it('leaves one live next occurrence and no diff after merging with a device that saw the completion', async () => {
        const store = () => useTaskStore.getState();
        const added = await store().addTask('Water the plants', { status: 'next', recurrence: { rule: 'daily', strategy: 'strict' }, dueDate: '2026-10-25' });
        const task = { id: added.id ?? '' };
        expect((await store().moveTask(task.id, 'done')).success).toBe(true);
        registerUndoableAction(
            () => undoTaskCompletion(task.id, 'next', false).then(() => true),
            { taskIds: [task.id], redo: () => store().moveTask(task.id, 'done') },
        );
        await flushPendingSave();
        const otherDevice = structuredClone(saved);

        takeUndoableAction()?.();
        await settle();
        await flushPendingSave();
        takeRedoableAction()?.();
        await settle();
        await flushPendingSave();

        const local = structuredClone(saved);
        const liveOccurrences = local.tasks.filter((row) => row.id !== task.id && !row.deletedAt);
        expect(local.tasks.find((row) => row.id === task.id)?.status).toBe('done');
        expect(liveOccurrences).toHaveLength(1);
        const byId = (data: AppData) => [...data.tasks].sort((a, b) => a.id.localeCompare(b.id));
        const merged = mergeAppData(local, otherDevice);
        expect(byId(merged)).toEqual(byId(local));
        expect(byId(mergeAppData(otherDevice, local))).toEqual(byId(local));
        expect(byId(mergeAppData(merged, local))).toEqual(byId(merged));
    });
});
