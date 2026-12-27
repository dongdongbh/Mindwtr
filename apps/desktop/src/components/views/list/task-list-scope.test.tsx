import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTaskStore } from '@mindwtr/core';
import type { Task } from '@mindwtr/core';

import { useUiStore } from '../../../store/ui-store';
import { takeRedoableAction, takeUndoableAction, clearUndoableAction } from '../../../lib/undo-registry';
import { createTaskListScope, focusTaskRowWhenMounted, type TaskListScopeDeps } from './task-list-scope';

type ShowToast = ReturnType<typeof useUiStore.getState>['showToast'];

const makeTask = (id: string, overrides: Partial<Task> = {}): Task => ({
    id,
    title: `Task ${id}`,
    status: 'next',
    tags: [],
    contexts: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
} as Task);


const mountRows = (tasks: Task[]) => {
    const main = document.createElement('div');
    main.setAttribute('data-main-content', '');
    for (const task of tasks) {
        const row = document.createElement('div');
        row.setAttribute('data-task-id', task.id);
        const done = document.createElement('button');
        done.setAttribute('data-done-button', '');
        const toggle = document.createElement('button');
        toggle.setAttribute('data-task-view-toggle', '');
        const edit = document.createElement('button');
        edit.setAttribute('data-task-edit-trigger', '');
        const quickActions = document.createElement('button');
        quickActions.setAttribute('data-task-quick-actions-trigger', '');
        row.append(done, toggle, edit, quickActions);
        main.appendChild(row);
    }
    document.body.appendChild(main);
};

const rowControl = (taskId: string, selector: string) =>
    document.querySelector<HTMLElement>(`[data-task-id="${taskId}"] ${selector}`);


const LOCALE: Record<string, string> = {
    'task.markedDone': '{title} ERLEDIGT',
    'task.movedToStatus': '{{title}} nach {{status}}',
    'status.next': 'NAECHSTE',
    'status.someday': 'IRGENDWANN',
    'list.taskDeleted': 'GELOESCHT',
    'common.undo': 'RUECKGAENGIG',
    'bulk.markedDone': '{{count}} tasks marked Done',
    'bulk.movedToStatus': '{{count}} tasks moved to {{status}}',
};
const translate = (key: string) => LOCALE[key] ?? key;


type ScopeCase = {
    name: string;
    extraDeps: (state: { tasks: Task[]; index: () => number }) => Partial<TaskListScopeDeps>;
};

const SCOPE_CASES: ScopeCase[] = [
    {
        name: 'view-owned selection (Focus, Board, Projects, Search, Contexts, Review)',
        extraDeps: () => ({}),
    },
    {
        name: 'list-owned scroll and focus (ListView)',
        extraDeps: ({ tasks, index }) => ({
            revealSelected: (task) => {
                rowControl(task.id, '[data-task-view-toggle]')?.focus();
            },
            focusSelected: () => {
                const task = tasks[index()];
                if (!task) return false;
                rowControl(task.id, '[data-task-view-toggle]')?.focus();
                return true;
            },
        }),
    },
];

const realStore = useTaskStore.getState();

const setStore = (overrides: Record<string, unknown>) => {
    useTaskStore.setState((state) => ({ ...state, ...overrides } as never));
};

let showToast = vi.fn<ShowToast>();
const firstToastAction = () => {
    const action = showToast.mock.calls[0]?.[3];
    if (!action) throw new Error('Expected the first toast to include an action');
    return action;
};

beforeEach(() => {
    clearUndoableAction();
    showToast = vi.fn<ShowToast>();
    useUiStore.setState({ showToast });
    useTaskStore.setState((state) => ({
        settings: { ...state.settings, undoNotificationsEnabled: true },
    }));
});

afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
});

describe.each(SCOPE_CASES)('createTaskListScope — $name', ({ extraDeps }) => {
    let tasks: Task[];
    let selectedIndex: number;

    const build = (overrides: Partial<TaskListScopeDeps> = {}) => {
        const index = () => selectedIndex;
        return createTaskListScope({
            getTasks: () => tasks,
            getSelectedIndex: index,
            setSelectedIndex: (next) => { selectedIndex = next; },
            t: translate,
            ...extraDeps({ tasks, index }),
            ...overrides,
        });
    };

    beforeEach(() => {
        tasks = [makeTask('1'), makeTask('2'), makeTask('3')];
        selectedIndex = 0;
        mountRows(tasks);
    });

    it('walks the visible task array with j/k and clamps at both ends', () => {
        const scope = build();

        scope.selectNext();
        expect(selectedIndex).toBe(1);
        scope.selectNext();
        scope.selectNext();
        expect(selectedIndex).toBe(2);

        scope.selectPrev();
        expect(selectedIndex).toBe(1);
        scope.selectFirst();
        expect(selectedIndex).toBe(0);
        scope.selectPrev();
        expect(selectedIndex).toBe(0);
        scope.selectLast();
        expect(selectedIndex).toBe(2);
    });

    it('focuses the title toggle, not the done button, when navigation reveals a row', () => {
        const scope = build();

        scope.selectNext();

        expect(document.activeElement).toBe(rowControl('2', '[data-task-view-toggle]'));
    });

    it('does nothing when the visible list is empty', () => {
        tasks = [];
        const scope = build();

        scope.selectNext();
        scope.selectLast();
        scope.toggleDoneSelected();

        expect(scope.focusSelected?.()).toBe(false);
    });

    it('opens, edits and opens quick actions on the selected task', () => {
        const scope = build();
        const edit = rowControl('1', '[data-task-edit-trigger]')!;
        const toggle = rowControl('1', '[data-task-view-toggle]')!;
        const quickActions = rowControl('1', '[data-task-quick-actions-trigger]')!;
        const editClick = vi.fn();
        const toggleClick = vi.fn();
        const quickActionsClick = vi.fn();
        edit.addEventListener('click', editClick);
        toggle.addEventListener('click', toggleClick);
        quickActions.addEventListener('click', quickActionsClick);

        scope.editSelected();
        scope.openSelected?.();
        scope.openQuickActions?.();

        expect(editClick).toHaveBeenCalledTimes(1);
        expect(toggleClick).toHaveBeenCalledTimes(1);
        expect(quickActionsClick).toHaveBeenCalledTimes(1);
    });

    it('navigates then edits the newly selected task', () => {
        const scope = build();
        const editTask2 = vi.fn();
        rowControl('2', '[data-task-edit-trigger]')!.addEventListener('click', editTask2);
        const editTask1 = vi.fn();
        rowControl('1', '[data-task-edit-trigger]')!.addEventListener('click', editTask1);

        scope.selectNext();
        scope.editSelected();
        expect(editTask2).toHaveBeenCalledTimes(1);

        scope.selectFirst();
        scope.editSelected();
        expect(editTask1).toHaveBeenCalledTimes(1);
    });

    it('falls back to the first clickable control when a row has no edit trigger', () => {
        document.body.innerHTML = '';
        const main = document.createElement('div');
        main.setAttribute('data-main-content', '');
        const row = document.createElement('div');
        row.setAttribute('data-task-id', '1');
        const open = document.createElement('button');
        row.appendChild(open);
        main.appendChild(row);
        document.body.appendChild(main);
        const openClick = vi.fn();
        open.addEventListener('click', openClick);

        build().editSelected();

        expect(openClick).toHaveBeenCalledTimes(1);
    });

    it('acts on the row DOM focus sits in, not a stale selection index', () => {
        const scope = build();
        const moveTask = vi.fn(async () => ({ success: true }));
        setStore({ moveTask });

        rowControl('3', '[data-task-view-toggle]')!.focus();
        scope.toggleDoneSelected();

        expect(moveTask).toHaveBeenCalledWith('3', 'done');
        expect(selectedIndex).toBe(2);
    });

    it('marks the selected task done with a translated toast and an undo', async () => {
        const moveTask = vi.fn(async () => ({ success: true }));
        setStore({ moveTask });
        const scope = build();

        scope.toggleDoneSelected();

        await vi.waitFor(() => expect(moveTask).toHaveBeenCalledWith('1', 'done'));
        expect(showToast).toHaveBeenCalledWith(
            'Task 1 ERLEDIGT',
            'info',
            5000,


            expect.objectContaining({ label: 'RUECKGAENGIG' }),
        );
        expect(takeUndoableAction()).toEqual(expect.any(Function));
    });

    it('reopens a done task to Next without a toast when nothing was remembered (#1302)', async () => {
        tasks = [makeTask('1', { status: 'done', completedAt: '2026-12-14T08:00:00.000Z' })];
        const moveTask = vi.fn(async () => ({ success: true }));
        setStore({ moveTask, _allTasks: tasks });
        const scope = build();

        scope.toggleDoneSelected();

        await vi.waitFor(() => expect(moveTask).toHaveBeenCalledWith('1', 'next'));
        expect(showToast).not.toHaveBeenCalled();
    });

    it('does not report success when moveTask fails', async () => {
        const moveTask = vi.fn(async () => ({ success: false, error: 'nope' }));
        setStore({ moveTask });
        const scope = build();

        scope.toggleDoneSelected();

        await vi.waitFor(() => expect(moveTask).toHaveBeenCalled());
        await Promise.resolve();
        const successToasts = showToast.mock.calls.filter(([, tone]) => tone === 'info');
        expect(successToasts).toHaveLength(0);
    });

    it('does not report success when the status chord move fails', async () => {
        const moveTask = vi.fn(async () => ({ success: false, error: 'nope' }));
        setStore({ moveTask });
        const scope = build();

        scope.setStatusSelected?.('someday');

        await vi.waitFor(() => expect(moveTask).toHaveBeenCalledWith('1', 'someday'));
        await Promise.resolve();
        const successToasts = showToast.mock.calls.filter(([, tone]) => tone === 'info');
        expect(successToasts).toHaveLength(0);
    });

    it('moves the selected task with the status chord and its Undo restores what the move cleared', async () => {
        const rich = makeTask('1', {
            dueDate: '2027-01-20', priority: 'high', timeEstimate: '30min', recurrence: { rule: 'weekly' },
            isFocusedToday: true, focusOrder: 2, boardOrder: 4, rev: 1,
        });
        tasks = [rich];
        setStore({ moveTask: realStore.moveTask, updateTask: realStore.updateTask, _allTasks: [rich] });
        const scope = build();

        scope.setStatusSelected?.('reference');

        await vi.waitFor(() => expect(showToast).toHaveBeenCalledWith(
            'Task 1 nach reference',
            'info',
            5000,
            expect.objectContaining({ label: 'RUECKGAENGIG' }),
        ));
        expect(useTaskStore.getState()._tasksById.get('1')).toMatchObject({ dueDate: undefined, priority: undefined });

        firstToastAction().onClick();

        await vi.waitFor(() => expect(useTaskStore.getState()._tasksById.get('1')).toMatchObject({
            status: 'next', dueDate: '2027-01-20', priority: 'high', timeEstimate: '30min',
            recurrence: expect.objectContaining({ rule: 'weekly' }), isFocusedToday: true, focusOrder: 2, boardOrder: 4,
        }));
    });

    it('refuses the Undo with a conflict message when the task changed after the move', async () => {
        const rich = makeTask('1', { dueDate: '2027-01-20', priority: 'high', rev: 1 });
        tasks = [rich];
        setStore({ moveTask: realStore.moveTask, updateTask: realStore.updateTask, _allTasks: [rich] });
        const scope = build();

        scope.setStatusSelected?.('reference');
        await vi.waitFor(() => expect(showToast).toHaveBeenCalledTimes(1));
        await useTaskStore.getState().updateTask('1', { title: 'Edited after the move' });

        firstToastAction().onClick();

        await vi.waitFor(() => expect(showToast).toHaveBeenLastCalledWith('The task changed after the move. Undo was skipped.', 'error'));
        expect(useTaskStore.getState()._tasksById.get('1')).toMatchObject({ title: 'Edited after the move', status: 'reference' });
    });

    it('redoes a status chord move after its undo, and the next undo restores what the redo cleared', async () => {
        const rich = makeTask('1', { dueDate: '2027-01-20', priority: 'high', rev: 1 });
        tasks = [rich];
        setStore({ moveTask: realStore.moveTask, updateTask: realStore.updateTask, _allTasks: [rich] });
        const stored = () => useTaskStore.getState()._tasksById.get('1');
        const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

        build().setStatusSelected?.('reference');
        await vi.waitFor(() => expect(showToast).toHaveBeenCalledTimes(1));
        firstToastAction().onClick();
        await vi.waitFor(() => expect(stored()).toMatchObject({ status: 'next', dueDate: '2027-01-20' }));
        await settle();
        takeRedoableAction()?.();
        await vi.waitFor(() => expect(stored()).toMatchObject({ status: 'reference', dueDate: undefined }));
        await settle();
        takeUndoableAction()?.();
        await vi.waitFor(() => expect(stored()).toMatchObject({ status: 'next', dueDate: '2027-01-20', priority: 'high' }));
    });

    it('redoes a delete after its undo', async () => {
        const deleteTask = vi.fn(async () => ({ success: true }));
        const restoreTask = vi.fn(async () => ({ success: true }));
        setStore({ deleteTask, restoreTask });
        const scope = build();

        scope.deleteSelected();
        await vi.waitFor(() => expect(deleteTask).toHaveBeenCalledTimes(1));
        await new Promise((resolve) => setTimeout(resolve, 0));
        takeUndoableAction()?.();
        await new Promise((resolve) => setTimeout(resolve, 0));
        takeRedoableAction()?.();
        await vi.waitFor(() => expect(deleteTask).toHaveBeenCalledTimes(2));
    });

    it('ignores the status chord when the task is already in that status', () => {
        const moveTask = vi.fn(async () => ({ success: true }));
        setStore({ moveTask });

        build().setStatusSelected?.('next');

        expect(moveTask).not.toHaveBeenCalled();
    });

    it('deletes the selected task and offers an undo that restores it', async () => {
        const deleteTask = vi.fn(async () => ({ success: true }));
        const restoreTask = vi.fn(async () => ({ success: true }));
        setStore({ deleteTask, restoreTask });
        const scope = build();

        scope.deleteSelected();

        await vi.waitFor(() => expect(deleteTask).toHaveBeenCalledWith('1'));
        expect(showToast).toHaveBeenCalledWith(
            'GELOESCHT',
            'info',
            5000,
            expect.objectContaining({ label: 'RUECKGAENGIG' }),
        );

        firstToastAction().onClick();
        expect(restoreTask).toHaveBeenCalledWith('1');
    });


    it('registers the undo even when undo toasts are disabled', async () => {
        const deleteTask = vi.fn(async () => ({ success: true }));
        const restoreTask = vi.fn(async () => ({ success: true }));
        setStore({ deleteTask, restoreTask });
        useTaskStore.setState((state) => ({
            settings: { ...state.settings, undoNotificationsEnabled: false },
        }));
        const scope = build();

        scope.deleteSelected();

        await vi.waitFor(() => expect(deleteTask).toHaveBeenCalledWith('1'));
        expect(showToast).not.toHaveBeenCalled();

        takeUndoableAction()?.();
        expect(restoreTask).toHaveBeenCalledWith('1');
    });

    it('does not report success when deleteTask fails', async () => {
        const deleteTask = vi.fn(async () => ({ success: false, error: 'nope' }));
        setStore({ deleteTask });
        const scope = build();

        scope.deleteSelected();

        await vi.waitFor(() => expect(deleteTask).toHaveBeenCalled());
        await Promise.resolve();
        const successToasts = showToast.mock.calls.filter(([, tone]) => tone === 'info');
        expect(successToasts).toHaveLength(0);
    });

    it('toggles multi-select on the selected task when the view wires it', () => {
        const toggleSelect = vi.fn();
        const scope = build({ toggleSelect });

        scope.selectNext();
        scope.toggleSelectSelected?.();

        expect(toggleSelect).toHaveBeenCalledWith(expect.objectContaining({ id: '2' }));
    });

    it('requests the row focus/rename actions on the selected task', () => {
        const scope = build();
        const events: string[] = [];
        document.querySelector('[data-task-id="1"]')!
            .addEventListener('mindwtr:task-row-action', (event) => {
                events.push((event as CustomEvent<string>).detail);
            });

        scope.toggleFocusSelected?.();
        scope.renameSelected?.();

        expect(events).toEqual(['toggle-focus', 'rename-title']);
    });

    it('focuses the add-task input only when the view has one', () => {
        const input = document.createElement('input');
        document.body.appendChild(input);

        expect(build().focusAddInput?.()).toBe(false);
        expect(build({ addInputRef: { current: input } }).focusAddInput?.()).toBe(true);
        expect(document.activeElement).toBe(input);
    });

    it('reveals the selected task when the list is entered from the sidebar', () => {
        const scope = build();

        expect(scope.focusSelected?.()).toBe(true);
        expect(document.activeElement).toBe(rowControl('1', '[data-task-view-toggle]'));
    });
});

describe('createTaskListScope keyboard multi-select', () => {
    let tasks: Task[];
    let selectedIndex: number;
    let selectedIds: Set<string>;

    const build = (overrides: Partial<TaskListScopeDeps> = {}) => createTaskListScope({
        getTasks: () => tasks,
        getSelectedIndex: () => selectedIndex,
        setSelectedIndex: (next) => { selectedIndex = next; },
        getSelectedIds: () => selectedIds,
        setSelectedIds: (ids) => { selectedIds = new Set(ids); },
        t: translate,
        ...overrides,
    });
    const selection = () => [...selectedIds].sort();

    beforeEach(() => {
        tasks = [makeTask('1'), makeTask('2'), makeTask('3'), makeTask('4')];
        selectedIndex = 0;
        selectedIds = new Set();
        mountRows(tasks);
    });

    it('extends from a fixed anchor and shrinks when the cursor walks back', () => {
        const scope = build();

        scope.extendSelection?.('next');
        expect(selection()).toEqual(['1', '2']);
        scope.extendSelection?.('next');
        expect(selection()).toEqual(['1', '2', '3']);
        scope.extendSelection?.('prev');
        expect(selection()).toEqual(['1', '2']);
        expect(selectedIndex).toBe(1);
        scope.extendSelection?.('last');
        expect(selection()).toEqual(['1', '2', '3', '4']);
        scope.extendSelection?.('first');
        expect(selection()).toEqual(['1']);
    });

    it('extends upward past the anchor', () => {
        selectedIndex = 2;
        const scope = build();

        scope.extendSelection?.('prev');
        scope.extendSelection?.('prev');

        expect(selection()).toEqual(['1', '2', '3']);
    });

    it('starts a line selection on the cursor, keeps it while plain j/k move, and clears it', () => {
        selectedIndex = 1;
        const scope = build();

        scope.startRangeSelection?.();
        expect(selection()).toEqual(['2']);
        scope.selectNext();
        expect(selection()).toEqual(['2']);
        expect(scope.hasSelection?.()).toBe(true);
        expect(scope.clearSelection?.()).toBe(true);
        expect(selection()).toEqual([]);
        expect(scope.clearSelection?.()).toBe(false);
    });

    it('selects every task in the list', () => {
        expect(build().selectAll?.()).toBe(true);

        expect(selection()).toEqual(['1', '2', '3', '4']);
    });

    it('offers no selection keys when the view has no bulk selection', () => {
        const scope = createTaskListScope({
            getTasks: () => tasks,
            getSelectedIndex: () => selectedIndex,
            setSelectedIndex: (next) => { selectedIndex = next; },
            t: translate,
        });

        expect(scope.selectAll?.()).toBeFalsy();
        scope.extendSelection?.('next');
        expect(selectedIndex).toBe(1);
    });

    it('completes the whole selection in one write, with undo and redo, and clears the selection', async () => {
        const batchMoveTasks = vi.fn(async () => ({ success: true }));
        const moveTask = vi.fn(async () => ({ success: true }));
        setStore({ batchMoveTasks, moveTask });
        selectedIds = new Set(['2', '3']);
        const scope = build();

        scope.toggleDoneSelected();

        await vi.waitFor(() => expect(showToast).toHaveBeenCalledWith('2 tasks marked Done', 'info', 5000, expect.objectContaining({ label: 'RUECKGAENGIG' })));
        expect(batchMoveTasks).toHaveBeenCalledWith(['2', '3'], 'done');
        expect(moveTask).not.toHaveBeenCalled();
        expect(selection()).toEqual([]);

        takeUndoableAction()?.();
        await vi.waitFor(() => expect(moveTask).toHaveBeenCalledTimes(2));
        expect(moveTask).toHaveBeenCalledWith('2', 'next');
        expect(moveTask).toHaveBeenCalledWith('3', 'next');
        await new Promise((resolve) => setTimeout(resolve, 0));
        takeRedoableAction()?.();
        await vi.waitFor(() => expect(batchMoveTasks).toHaveBeenCalledTimes(2));
    });

    it('moves the whole selection with a status chord, and undo, redo and undo restore what the move cleared', async () => {
        const first = makeTask('1', { dueDate: '2027-01-20', priority: 'high', rev: 1 });
        const second = makeTask('2', { status: 'someday', rev: 1 });
        const third = makeTask('3', { timeEstimate: '30min', rev: 1 });
        tasks = [first, second, third];
        setStore({ moveTask: realStore.moveTask, updateTask: realStore.updateTask, _allTasks: tasks });
        selectedIds = new Set(['1', '2', '3']);
        const stored = (id: string) => useTaskStore.getState()._tasksById.get(id);
        const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

        build().setStatusSelected?.('reference');

        await vi.waitFor(() => expect(showToast).toHaveBeenCalledWith('3 tasks moved to reference', 'info', 5000, expect.anything()));
        expect(stored('1')).toMatchObject({ status: 'reference', dueDate: undefined, priority: undefined });
        expect(selectedIds.size).toBe(0);

        takeUndoableAction()?.();
        await vi.waitFor(() => expect(stored('1')).toMatchObject({ status: 'next', dueDate: '2027-01-20', priority: 'high' }));
        await vi.waitFor(() => expect(stored('3')).toMatchObject({ status: 'next', timeEstimate: '30min' }));
        expect(stored('2')).toMatchObject({ status: 'someday' });
        await settle();

        takeRedoableAction()?.();
        await vi.waitFor(() => expect(stored('3')).toMatchObject({ status: 'reference', timeEstimate: undefined }));
        await settle();

        takeUndoableAction()?.();
        await vi.waitFor(() => expect(stored('1')).toMatchObject({ status: 'next', dueDate: '2027-01-20', priority: 'high' }));
        await vi.waitFor(() => expect(stored('3')).toMatchObject({ status: 'next', timeEstimate: '30min' }));
    });

    it('deletes the whole selection and restores it on undo', async () => {
        const batchDeleteTasks = vi.fn(async () => ({ success: true }));
        const restoreTask = vi.fn(async () => ({ success: true }));
        setStore({ batchDeleteTasks, restoreTask });
        selectedIds = new Set(['1', '4']);

        build().deleteSelected();

        await vi.waitFor(() => expect(showToast).toHaveBeenCalled());
        expect(batchDeleteTasks).toHaveBeenCalledWith(['1', '4']);
        takeUndoableAction()?.();
        expect(restoreTask).toHaveBeenCalledWith('1');
        expect(restoreTask).toHaveBeenCalledWith('4');
    });

    it('moves the whole selection as one block with Shift+J/K and keeps it selected', () => {
        const moveTasks = vi.fn(() => 'sorted' as const);
        selectedIds = new Set(['3', '2']);
        selectedIndex = 1;

        expect(build({ moveTasks }).moveSelected?.('down')).toBe('sorted');

        expect(moveTasks).toHaveBeenCalledWith(['2', '3'], 'down');
        expect(selection()).toEqual(['2', '3']);
    });

    it('moves only the cursor task when it sits outside the selection', () => {
        const moveTasks = vi.fn(() => 'sorted' as const);
        selectedIds = new Set(['3', '4']);
        selectedIndex = 0;

        build({ moveTasks }).moveSelected?.('up');

        expect(moveTasks).toHaveBeenCalledWith(['1'], 'up');
    });

    it('focuses the bulk toolbar instead of one task menu when a selection exists', () => {
        const toolbar = document.createElement('div');
        toolbar.setAttribute('data-bulk-actions', '');
        const first = document.createElement('button');
        first.textContent = 'Move to';
        toolbar.appendChild(first);
        document.body.appendChild(toolbar);
        const quickActions = vi.fn();
        rowControl('1', '[data-task-quick-actions-trigger]')!.addEventListener('click', quickActions);
        selectedIds = new Set(['1', '2']);

        build().openQuickActions?.();

        expect(document.activeElement).toBe(first);
        expect(quickActions).not.toHaveBeenCalled();
    });
});

describe('focusTaskRowWhenMounted', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    it('stops its retries when the page is gone', () => {
        vi.useFakeTimers();
        focusTaskRowWhenMounted('not-mounted');
        expect(vi.getTimerCount()).toBe(1);

        vi.stubGlobal('document', undefined);

        expect(() => vi.advanceTimersByTime(50)).not.toThrow();
        expect(vi.getTimerCount()).toBe(0);
    });
});
