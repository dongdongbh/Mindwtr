import { useEffect, useMemo, useRef, type RefObject } from 'react';
import { formatI18nTemplate, formatTaskMarkedDoneMessage, formatTaskMovedMessage, moveTaskWithUndo, translateWithFallback, useTaskStore } from '@mindwtr/core';
import type { StoreActionResult, Task, TaskStatus, TaskStatusMoveSnapshot } from '@mindwtr/core';

import { useOptionalKeybindings, type SelectionTarget, type TaskInsertPosition, type TaskListScope } from '../../../contexts/keybinding-context';
import { queueKeyboardMove, type KeyboardMove, type ReorderDirection } from '../../../lib/keyboard-reorder';
import type { FoldAction } from '../../../lib/keyboard-view-commands';
import { reportError } from '../../../lib/report-error';
import { settleUndo, showUndoToast } from '../../../lib/undo-registry';
import { reopenTask, undoTaskCompletion } from '../../../lib/undo-task-completion';
import { statusMoveRedoPlan, undoTaskStatusMoveOrReport } from '../../../lib/undo-task-status-move';
import { openProjectNextActionPrompt } from '../../Task/ProjectNextActionPromptHost';
import { requestTaskRowAction, type TaskRowAction } from '../../../lib/task-row-actions';
import { copyTaskTitles } from '../../../lib/task-clipboard';
import { useInboxCompletion, type InboxCompletionTracker } from '../../../contexts/inbox-session-context';

type TranslateFn = (key: string) => string;

export type TaskListScopeDeps = {
    trackCompletion?: InboxCompletionTracker;

    getTasks: () => Task[];
    getSelectedIndex: () => number;
    getSelectedIds?: () => ReadonlySet<string> | undefined;
    setSelectedIds?: (ids: string[]) => void;
    getHighlightedTaskId?: () => string | undefined;
    setSelectedIndex: (index: number) => void;
    t: TranslateFn;
    addInputRef?: RefObject<HTMLElement | null>;
    openAddTask?: () => boolean;


    revealSelected?: (task: Task) => void;

    focusSelected?: () => boolean;

    toggleSelect?: (task: Task) => void;

    getRecentlyCompletedFrom?: (taskId: string) => Task | undefined;

    moveTasks?: (taskIds: string[], direction: ReorderDirection) => KeyboardMove | 'sorted' | null;

    insertTask?: (anchor: Task, position: TaskInsertPosition) => boolean;

    foldGroup?: (task: Task, action: FoldAction) => boolean;
    foldAllGroups?: (action: 'open' | 'close') => boolean;
};

function findTaskRow(taskId: string): HTMLElement | null {
    if (typeof document === 'undefined') return null;
    return document.querySelector<HTMLElement>(`[data-task-id="${taskId}"]`);
}


function getFocusedTaskId(): string | null {
    if (typeof document === 'undefined') return null;
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) return null;
    return active.closest<HTMLElement>('[data-task-id]')?.dataset.taskId ?? null;
}

const FOCUSABLE_ROW_SELECTOR = 'button, [tabindex]:not([tabindex="-1"])';

function focusTaskRowControl(row: HTMLElement): void {


    const focusTarget = row.querySelector<HTMLElement>('[data-task-view-toggle]')
        ?? row.querySelector<HTMLElement>(FOCUSABLE_ROW_SELECTOR)
        ?? (row.matches(FOCUSABLE_ROW_SELECTOR) ? row : null);
    focusTarget?.focus();
}

function openQuickAddBeside(task: Task): boolean {
    if (!task.projectId) return false;
    window.dispatchEvent(new CustomEvent('mindwtr:quick-add', {
        detail: { initialProps: { projectId: task.projectId, ...(task.sectionId ? { sectionId: task.sectionId } : {}) } },
    }));
    return true;
}

const waitForRender = () => new Promise<void>((resolve) => window.setTimeout(resolve, 0));

function revealTaskRow(taskId: string): void {
    const row = findTaskRow(taskId);
    if (!row) return;
    row.scrollIntoView?.({ block: 'nearest' });
    focusTaskRowControl(row);
}


export function focusTaskRowWhenMounted(taskId: string, signal?: AbortSignal): void {
    if (typeof document === 'undefined' || signal?.aborted) return;
    let attempts = 0;
    const tryFocus = () => {
        if (signal?.aborted) return;
        const active = document.activeElement;
        if (
            active instanceof HTMLElement
            && active.closest('input, textarea, select, [contenteditable="true"]')
        ) return;
        const row = findTaskRow(taskId);
        if (row) {
            focusTaskRowControl(row);
            return;
        }
        if (attempts >= 8) return;
        attempts += 1;
        window.setTimeout(tryFocus, 50);
    };
    tryFocus();
}


const NO_SELECTION: ReadonlySet<string> = new Set();

const SELECTION_TARGETS: Record<SelectionTarget, (index: number, count: number) => number> = {
    next: (index, count) => Math.min(index + 1, count - 1),
    prev: (index) => index - 1,
    first: () => 0,
    last: (_index, count) => count - 1,
};

type StatusSnapshot = { id: string; status: TaskStatus; wasFocusedToday: boolean };

function focusBulkActions(): boolean {
    if (typeof document === 'undefined') return false;
    const control = document.querySelector<HTMLElement>(
        '[data-bulk-actions] button:not(:disabled), [data-bulk-actions] select:not(:disabled), [data-bulk-actions] [tabindex]:not([tabindex="-1"])',
    );
    control?.focus();
    return Boolean(control);
}

function assertStoreActionSucceeded(result: unknown, fallbackMessage: string): void {
    const outcome = result as StoreActionResult | undefined;
    if (outcome && outcome.success === false) {
        throw new Error(outcome.error || fallbackMessage);
    }
}

export function createTaskListScope(deps: TaskListScopeDeps): TaskListScope {
    const translate = (key: string, fallback: string) => translateWithFallback(deps.t, key, fallback);
    const moveTask = (taskId: string, status: TaskStatus): ReturnType<typeof moveTaskWithUndo> => {
        if (status !== 'done') return moveTaskWithUndo(taskId, status);
        const write = () => useTaskStore.getState().moveTask(taskId, status);
        return deps.trackCompletion ? deps.trackCompletion([taskId], write) : write();
    };


    const resolveIndex = (tasks: Task[]): number => {
        if (tasks.length === 0) return -1;
        const focusedId = getFocusedTaskId();
        const focusedIndex = focusedId ? tasks.findIndex((task) => task.id === focusedId) : -1;
        const index = focusedIndex >= 0
            ? focusedIndex
            : Math.min(Math.max(deps.getSelectedIndex(), 0), tasks.length - 1);
        if (index !== deps.getSelectedIndex()) deps.setSelectedIndex(index);
        return index;
    };

    const selectedTask = (): Task | null => {
        const tasks = deps.getTasks();
        const index = resolveIndex(tasks);
        return index < 0 ? null : tasks[index] ?? null;
    };

    const selectedRow = (): HTMLElement | null => {
        const task = selectedTask();
        return task ? findTaskRow(task.id) : null;
    };

    const reveal = (task: Task) => {
        if (deps.revealSelected) {
            deps.revealSelected(task);
            return;
        }
        revealTaskRow(task.id);
    };

    const move = (resolveNext: (index: number, count: number) => number) => {
        const tasks = deps.getTasks();
        const index = resolveIndex(tasks);
        if (index < 0) return;
        const nextIndex = Math.min(Math.max(resolveNext(index, tasks.length), 0), tasks.length - 1);
        deps.setSelectedIndex(nextIndex);
        const task = tasks[nextIndex];
        if (task) reveal(task);
    };

    let anchorId: string | null = null;
    const replaceSelection = deps.setSelectedIds;
    const currentSelection = () => deps.getSelectedIds?.() ?? NO_SELECTION;
    const selectedTasks = (): Task[] => {
        const ids = currentSelection();
        if (!replaceSelection || ids.size === 0) return [];
        return deps.getTasks().filter((task) => ids.has(task.id));
    };
    const endSelection = () => {
        anchorId = null;
        replaceSelection?.([]);
    };
    const countMessage = (key: string, fallback: string, count: number, status?: TaskStatus) => formatI18nTemplate(
        translate(key, fallback),
        { count, status: status ? translate(`status.${status}`, status) : '' },
    );

    const extendSelection = (target: SelectionTarget) => {
        if (!replaceSelection) {
            move(SELECTION_TARGETS[target]);
            return;
        }
        const tasks = deps.getTasks();
        const index = resolveIndex(tasks);
        if (index < 0) return;
        const anchorIndex = anchorId && currentSelection().size > 0
            ? tasks.findIndex((task) => task.id === anchorId)
            : -1;
        const from = anchorIndex >= 0 ? anchorIndex : index;
        anchorId = tasks[from].id;
        const nextIndex = Math.min(Math.max(SELECTION_TARGETS[target](index, tasks.length), 0), tasks.length - 1);
        deps.setSelectedIndex(nextIndex);
        replaceSelection(tasks.slice(Math.min(from, nextIndex), Math.max(from, nextIndex) + 1).map((task) => task.id));
        reveal(tasks[nextIndex]);
    };

    const restoreCompletions = async (previous: StatusSnapshot[]) => {
        for (const task of previous) {
            await undoTaskCompletion(task.id, task.status, task.wasFocusedToday);
        }
    };

    const undoEachMove = async (moves: Map<string, TaskStatusMoveSnapshot | undefined>) => {
        let undone = true;
        for (const [taskId, move] of moves) {
            undone = (await undoTaskStatusMoveOrReport(taskId, move)) && undone;
        }
        return undone;
    };

    const moveSelection = (tasks: Task[], status: TaskStatus) => {
        const moved = tasks.filter((task) => task.status !== status);
        if (moved.length === 0) return;
        const ids = moved.map((task) => task.id);
        const message = status === 'done'
            ? countMessage('bulk.markedDone', '{{count}} tasks marked Done', ids.length)
            : countMessage('bulk.movedToStatus', '{{count}} tasks moved to {{status}}', ids.length, status);
        const finish = (undo: () => unknown, redo: () => unknown) => {
            endSelection();
            showUndoToast(message, undo, deps.t, { taskIds: ids, redo });
        };
        if (status === 'done') {
            const previous: StatusSnapshot[] = moved.map((task) => ({
                id: task.id,
                status: task.status,
                wasFocusedToday: task.isFocusedToday === true,
            }));
            const write = () => useTaskStore.getState().batchMoveTasks(ids, status);
            const run = () => (deps.trackCompletion ? deps.trackCompletion(ids, write) : write());
            void Promise.resolve(run())
                .then((result) => {
                    assertStoreActionSucceeded(result, 'Failed to move selected tasks');
                    finish(() => settleUndo(restoreCompletions(previous), 'Failed to undo task status change'), run);
                })
                .catch((error) => reportError('Failed to move selected tasks', error));
            return;
        }
        let moves = new Map<string, TaskStatusMoveSnapshot | undefined>();
        const run = async () => {
            const next = new Map<string, TaskStatusMoveSnapshot | undefined>();
            for (const id of ids) {
                const result = await moveTaskWithUndo(id, status);
                next.set(id, result.undo);
                assertStoreActionSucceeded(result, 'Failed to move selected tasks');
            }
            moves = next;
            return true;
        };
        void run()
            .then(() => finish(() => undoEachMove(moves), run))
            .catch((error) => reportError('Failed to move selected tasks', error));
    };

    const deleteSelection = (tasks: Task[]) => {
        const ids = tasks.map((task) => task.id);
        const run = () => useTaskStore.getState().batchDeleteTasks(ids);
        const restore = () => Promise.all(ids.map((id) => useTaskStore.getState().restoreTask(id)))
            .then((results) => {
                results.forEach((result) => assertStoreActionSucceeded(result, 'Failed to restore deleted tasks'));
                return true;
            });
        void Promise.resolve(run())
            .then((result) => {
                assertStoreActionSucceeded(result, 'Failed to delete selected tasks');
                endSelection();
                showUndoToast(
                    ids.length === 1
                        ? translate('list.taskDeleted', 'Task deleted')
                        : countMessage('list.tasksDeleted', '{{count}} tasks deleted', ids.length),
                    () => settleUndo(restore(), 'Failed to restore deleted tasks'),
                    deps.t,
                    { taskIds: ids, redo: run },
                );
            })
            .catch((error) => reportError('Failed to delete selected tasks', error));
    };

    const selectNextAfterCompletion = () => {
        const getRecentlyCompletedFrom = deps.getRecentlyCompletedFrom;
        if (!getRecentlyCompletedFrom) return;
        move((index, count) => {
            const tasks = deps.getTasks();
            for (let next = index + 1; next < count; next += 1) {
                if (!getRecentlyCompletedFrom(tasks[next].id)) return next;
            }
            return index;
        });
    };

    const reselectMovedTask = async (taskId: string) => {
        for (let attempt = 0; attempt < 8; attempt += 1) {
            await waitForRender();
            const tasks = deps.getTasks();
            const index = tasks.findIndex((task) => task.id === taskId);
            if (index >= 0 && (deps.revealSelected || findTaskRow(taskId))) {
                deps.setSelectedIndex(index);
                reveal(tasks[index]);
                return;
            }
        }
    };

    const toggleDone = (task: Task) => {
        const completedFrom = task.status === 'done' ? deps.getRecentlyCompletedFrom?.(task.id) : undefined;
        if (completedFrom) {
            void undoTaskCompletion(task.id, completedFrom.status, completedFrom.isFocusedToday === true)
                .catch((error) => reportError('Failed to restore completed task', error));
            return;
        }
        if (task.status === 'done') {
            void reopenTask(task.id).catch((error) => reportError('Failed to reopen completed task', error));
            return;
        }
        const previousStatus = task.status;
        const wasFocusedToday = task.isFocusedToday === true;
        void Promise.resolve(moveTask(task.id, 'done'))
            .then((result) => {
                assertStoreActionSucceeded(result, 'Failed to change task status');
                openProjectNextActionPrompt(task.id);
                showUndoToast(
                    formatTaskMarkedDoneMessage(deps.t, task.title),
                    () => settleUndo(undoTaskCompletion(task.id, previousStatus, wasFocusedToday), 'Failed to undo task completion'),
                    deps.t,
                    { taskIds: [task.id], redo: () => moveTask(task.id, 'done') },
                );
            })
            .catch((error) => reportError('Failed to change task status', error));
        selectNextAfterCompletion();
    };

    const requestRowAction = (action: TaskRowAction) => {
        requestTaskRowAction(selectedRow(), action);
    };

    return {
        kind: 'taskList',
        selectNext: () => move(SELECTION_TARGETS.next),
        selectPrev: () => move(SELECTION_TARGETS.prev),
        selectFirst: () => move(SELECTION_TARGETS.first),
        selectLast: () => move(SELECTION_TARGETS.last),
        extendSelection,
        startRangeSelection: () => {
            if (!replaceSelection) return;
            const task = selectedTask();
            if (!task) return;
            anchorId = task.id;
            replaceSelection([task.id]);
        },
        selectAll: () => {
            const tasks = deps.getTasks();
            if (!replaceSelection || tasks.length === 0) return false;
            anchorId = tasks[0].id;
            replaceSelection(tasks.map((task) => task.id));
            return true;
        },
        clearSelection: () => {
            if (!replaceSelection || currentSelection().size === 0) return false;
            endSelection();
            return true;
        },
        hasSelection: () => selectedTasks().length > 0,
        editSelected: () => {
            const row = selectedRow();
            if (!row) return;
            const trigger = row.matches('[data-task-edit-trigger]')
                ? row
                : row.querySelector<HTMLElement>('[data-task-edit-trigger]')
                    ?? row.querySelector<HTMLElement>('button, [role="button"], [tabindex]:not([tabindex="-1"])');
            if (!trigger) {
                row.click();
                return;
            }
            trigger.focus();
            trigger.click();
        },
        openSelected: () => {
            selectedRow()?.querySelector<HTMLElement>('[data-task-view-toggle]')?.click();
        },
        openQuickActions: () => {
            if (selectedTasks().length > 0 && focusBulkActions()) return;
            const trigger = selectedRow()?.querySelector<HTMLElement>('[data-task-quick-actions-trigger]');
            if (!trigger) return;
            trigger.focus();
            trigger.click();
        },
        toggleDoneSelected: () => {
            const selection = selectedTasks();
            if (selection.length > 0 && selection.some((task) => task.status !== 'done')) {
                moveSelection(selection, 'done');
                return;
            }
            if (selection.length > 0) {
                selection.forEach(toggleDone);
                endSelection();
                return;
            }
            const task = selectedTask();
            if (task) toggleDone(task);
        },
        toggleSelectSelected: () => {
            const task = selectedTask();
            if (!task) return;
            deps.toggleSelect?.(task);
        },
        copySelected: (includeDescription, requireHighlight = false) => {
            const selectedIds = includeDescription ? undefined : deps.getSelectedIds?.();
            const seenIds = new Set<string>();
            const highlightedId = requireHighlight ? getFocusedTaskId() ?? deps.getHighlightedTaskId?.() : undefined;
            const selected = selectedIds?.size ? undefined : requireHighlight
                ? deps.getTasks().find((task) => task.id === highlightedId)
                : selectedTask();
            const tasks = selectedIds?.size
                ? deps.getTasks().filter((task) => {
                    if (!selectedIds.has(task.id) || seenIds.has(task.id)) return false;
                    seenIds.add(task.id);
                    return true;
                })
                : selected ? [selected] : [];
            if (tasks.length === 0) return false;
            void copyTaskTitles(tasks, deps.t, includeDescription);
            return true;
        },
        toggleFocusSelected: () => requestRowAction('toggle-focus'),
        renameSelected: () => requestRowAction('rename-title'),
        deleteSelected: () => {
            const selection = selectedTasks();
            if (selection.length > 0) {
                deleteSelection(selection);
                return;
            }
            const task = selectedTask();
            if (!task) return;
            void Promise.resolve(useTaskStore.getState().deleteTask(task.id))
                .then((result) => {
                    assertStoreActionSucceeded(result, 'Failed to delete task');
                    showUndoToast(
                        translate('list.taskDeleted', 'Task deleted'),
                        () => useTaskStore.getState().restoreTask(task.id),
                        deps.t,
                        { taskIds: [task.id], redo: () => useTaskStore.getState().deleteTask(task.id) },
                    );
                })
                .catch((error) => reportError('Failed to delete task', error));
        },


        setStatusSelected: (status: TaskStatus) => {
            const selection = selectedTasks();
            if (selection.length > 0) {
                moveSelection(selection, status);
                return;
            }
            const task = selectedTask();
            if (!task || task.status === status) return;
            const previousStatus = task.status;
            const wasFocusedToday = task.isFocusedToday === true;
            void Promise.resolve(moveTask(task.id, status))
                .then((result) => {
                    assertStoreActionSucceeded(result, 'Failed to change task status');
                    if (status === 'done') openProjectNextActionPrompt(task.id);
                    showUndoToast(
                        status === 'done'
                            ? formatTaskMarkedDoneMessage(deps.t, task.title)
                            : formatTaskMovedMessage(deps.t, task.title, status),
                        () => (status === 'done'
                            ? settleUndo(undoTaskCompletion(task.id, previousStatus, wasFocusedToday), 'Failed to undo task status change')
                            : undoTaskStatusMoveOrReport(task.id, result.undo)),
                        deps.t,
                        status === 'done'
                            ? { taskIds: [task.id], redo: () => moveTask(task.id, status) }
                            : statusMoveRedoPlan(task.id, status),
                    );
                })
                .catch((error) => reportError('Failed to change task status', error));
            if (status === 'done') selectNextAfterCompletion();
        },
        moveSelected: (direction) => {
            const task = selectedTask();
            if (!task) return 'handled';
            const blockIds = (cursor: Task) => {
                const block = selectedTasks().map((selected) => selected.id);
                return block.includes(cursor.id) ? block : [cursor.id];
            };
            if (!deps.moveTasks || deps.moveTasks(blockIds(task), direction) === 'sorted') return 'sorted';
            let moved = task;
            queueKeyboardMove({
                plan: () => {
                    moved = selectedTask() ?? task;
                    const move = deps.moveTasks ? deps.moveTasks(blockIds(moved), direction) : null;
                    return move === 'sorted' ? null : move;
                },
                announcement: (move) => formatI18nTemplate(
                    translate('keybindings.list.movedAnnouncement', '{{title}}: {{position}} of {{count}}'),
                    { title: moved.title, position: move.position, count: move.count },
                ),
                failMessage: translate('projects.taskMoveFailed', 'Failed to move task'),
                afterCommit: () => reselectMovedTask(moved.id),
            });
            return 'handled';
        },
        insertTask: (position) => {
            const task = selectedTask();
            if (!task) return 'none';
            const inserted = deps.insertTask ? deps.insertTask(task, position) : openQuickAddBeside(task);
            return inserted ? 'inserted' : 'add';
        },
        focusAddInput: () => {
            const input = deps.addInputRef?.current;
            if (!input) return deps.openAddTask?.() ?? false;
            input.focus();
            return true;
        },
        getSelectedTask: selectedTask,
        foldSelectedGroup: (action) => {
            const task = selectedTask();
            return task ? deps.foldGroup?.(task, action) ?? false : false;
        },
        foldAllGroups: (action) => deps.foldAllGroups?.(action) ?? false,
        focusSelected: () => {
            if (deps.focusSelected) return deps.focusSelected();
            const task = selectedTask();
            if (!task) return false;
            reveal(task);
            return true;
        },
    };
}


export function useRegisteredTaskListScope(
    register: (scope: TaskListScope | null) => void,
    deps: TaskListScopeDeps & { enabled?: boolean },
): void {
    const trackCompletion = useInboxCompletion();
    const depsRef = useRef(deps);
    depsRef.current = deps;
    const enabled = deps.enabled !== false;

    const scope = useMemo(() => createTaskListScope({
        trackCompletion,
        getTasks: () => depsRef.current.getTasks(),
        getSelectedIndex: () => depsRef.current.getSelectedIndex(),
        getSelectedIds: () => depsRef.current.getSelectedIds?.(),
        setSelectedIds: depsRef.current.setSelectedIds && ((ids) => depsRef.current.setSelectedIds?.(ids)),
        getHighlightedTaskId: () => depsRef.current.getHighlightedTaskId?.(),
        setSelectedIndex: (index) => depsRef.current.setSelectedIndex(index),
        t: (key) => depsRef.current.t(key),
        addInputRef: depsRef.current.addInputRef,
        openAddTask: () => depsRef.current.openAddTask?.() ?? false,
        revealSelected: depsRef.current.revealSelected && ((task) => depsRef.current.revealSelected?.(task)),
        focusSelected: depsRef.current.focusSelected && (() => depsRef.current.focusSelected?.() ?? false),
        toggleSelect: depsRef.current.toggleSelect && ((task) => depsRef.current.toggleSelect?.(task)),
        getRecentlyCompletedFrom: depsRef.current.getRecentlyCompletedFrom
            && ((taskId) => depsRef.current.getRecentlyCompletedFrom?.(taskId)),
        moveTasks: (taskIds, direction) => {
            const moveTasks = depsRef.current.moveTasks;
            return moveTasks ? moveTasks(taskIds, direction) : 'sorted';
        },
        insertTask: (anchor, position) => depsRef.current.insertTask?.(anchor, position) ?? openQuickAddBeside(anchor),
        foldGroup: (task, action) => depsRef.current.foldGroup?.(task, action) ?? false,
        foldAllGroups: (action) => depsRef.current.foldAllGroups?.(action) ?? false,
    }), [trackCompletion]);

    useEffect(() => {
        if (!enabled) return;
        register(scope);
        return () => register(null);
    }, [enabled, register, scope]);
}

const NO_KEYBINDING_REGISTRAR = () => {};


export function useTaskListScope(deps: TaskListScopeDeps & { enabled?: boolean }): void {
    const keybindings = useOptionalKeybindings();
    useRegisteredTaskListScope(keybindings?.registerTaskListScope ?? NO_KEYBINDING_REGISTRAR, deps);
}
