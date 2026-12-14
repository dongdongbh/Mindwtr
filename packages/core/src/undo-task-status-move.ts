import { normalizeFocusTaskLimit } from './focus-utils';
import { revisionOf } from './native-request-receipts';
import { useTaskStore } from './store';
import { getReferenceTaskFieldClears } from './store-helpers';
import type { StoreActionResult } from './store-types';
import { getTaskReminderPolicy } from './task-reminder-policy';
import { runStoreCommand } from './store-write-gate';
import { isTaskFinished } from './task-status';
import type { Task, TaskStatus } from './types';
import { restoreTaskSnapshot, settleTaskReopenFollowUps } from './undo-task-completion';

export type TaskStatusMoveSnapshot = { restoreUpdates: Partial<Task>; movedRevision: string };

const undoProgress = new WeakMap<TaskStatusMoveSnapshot, { running?: Promise<StoreActionResult>; undoneRevision?: string }>();

const STALE_MOVE = 'STALE_REVISION: The task changed after it was moved; it was not undone';

const statusMoveFields = (): (keyof Task)[] => (
    ['status', 'waitingSince', ...Object.keys(getReferenceTaskFieldClears(0, 0))] as (keyof Task)[]
);

const captureStatusMoveFields = (task: Task): Partial<Task> => ({
    ...Object.fromEntries(statusMoveFields().map((field) => [field, structuredClone(task[field])])),
    reminderPolicy: getTaskReminderPolicy(task),
});

export function moveTaskWithUndo(
    taskId: string,
    status: TaskStatus,
): Promise<StoreActionResult & { undo?: TaskStatusMoveSnapshot }> {
    return runStoreCommand(async () => {
        const state = useTaskStore.getState();
        const before = state._tasksById.get(taskId);
        const write = state.moveTask(taskId, status);
        const immediate = useTaskStore.getState()._tasksById.get(taskId);
        const result = await write;
        const reopened = before?.status === 'done' && status !== 'done';
        if (reopened) await settleTaskReopenFollowUps();
        const moved = immediate !== before && !reopened ? immediate : useTaskStore.getState()._tasksById.get(taskId);
        if (!result.success || !before || !moved) return result;
        return { ...result, undo: { restoreUpdates: captureStatusMoveFields(before), movedRevision: revisionOf(moved) } };
    });
}

export function undoTaskStatusMove(taskId: string, snapshot: TaskStatusMoveSnapshot): Promise<StoreActionResult> {
    const progress = undoProgress.get(snapshot) ?? {};
    undoProgress.set(snapshot, progress);
    progress.running ??= runStoreCommand(async () => {
        const task = useTaskStore.getState()._tasksById.get(taskId);
        const currentRevision = task && !task.deletedAt ? revisionOf(task) : undefined;
        if (currentRevision && currentRevision === progress.undoneRevision) return { success: true };
        if (!currentRevision || currentRevision !== snapshot.movedRevision) return { success: false, error: STALE_MOVE };
        const result = await restoreStatusMove(taskId, snapshot.restoreUpdates);
        const undone = useTaskStore.getState()._tasksById.get(taskId);
        if (result.success && undone) progress.undoneRevision = revisionOf(undone);
        return result;
    }).finally(() => { progress.running = undefined; });
    return progress.running;
}

async function restoreStatusMove(taskId: string, restoreUpdates: Partial<Task>): Promise<StoreActionResult> {
    const state = useTaskStore.getState();
    if (restoreUpdates.status && isTaskFinished(restoreUpdates.status)) return state.moveTask(taskId, restoreUpdates.status);
    const { isFocusedToday, focusOrder, ...fields } = restoreUpdates;
    const restored = await restoreTaskSnapshot(taskId, { ...fields, isFocusedToday: false, focusOrder: undefined });
    if (!restored.success || isFocusedToday !== true) return restored;
    const current = useTaskStore.getState();
    if (current.getFocusedCount() >= normalizeFocusTaskLimit(current.settings.gtd?.focusTaskLimit)) return restored;
    return current.updateTask(taskId, { isFocusedToday: true, focusOrder });
}
