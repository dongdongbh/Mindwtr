import { normalizeFocusTaskLimit } from './focus-utils';
import { formatI18nTemplate, translateWithFallback } from './i18n';
import { logInfo, logWarn } from './logger';
import { useTaskStore } from './store';
import { logStaleWriteRefused } from './store-latest-updates';
import { runStoreCommand } from './store-write-gate';
import { revisionWriter } from './sync-revision';
import {
    claimTaskReopen, peekTaskReopenSnapshot, releaseTaskReopenClaim, setTaskReopenFinisher, takeTaskReopenSnapshot,
    TASK_REOPEN_FALLBACK_STATUS, type TaskReopen,
} from './task-reopen-snapshots';
import type { Task, TaskStatus } from './types';

type TranslateFn = (key: string) => string;


export function formatTaskMarkedDoneMessage(t: TranslateFn, title: string): string {
    return formatI18nTemplate(translateWithFallback(t, 'task.markedDone', '{title} marked Done'), { title });
}

export function formatTaskMovedMessage(t: TranslateFn, title: string, status: TaskStatus): string {
    return formatI18nTemplate(translateWithFallback(t, 'task.movedToStatus', '{{title}} moved to {{status}}'), {
        title,
        status: translateWithFallback(t, `status.${status}`, status),
    });
}

const STALE_RESTORE = 'STALE_REVISION: The task changed on another device after this action; it was not undone';


const changedElsewhere = (taskId: string): boolean => {
    const state = useTaskStore.getState();
    const task = state._tasksById.get(taskId);
    const deviceId = state.settings.deviceId;
    const changed = Boolean(task?.revBy && deviceId && revisionWriter(task.revBy) !== deviceId);
    if (changed) logStaleWriteRefused('undo-restore');
    return changed;
};


export function restoreTaskSnapshot(taskId: string, restoreUpdates: Partial<Task>) {
    return runStoreCommand(async () => (changedElsewhere(taskId)
        ? { success: false, error: STALE_RESTORE }
        : useTaskStore.getState().updateTask(taskId, restoreUpdates)));
}


export function undoTaskCompletion(
    taskId: string,
    previousStatus: TaskStatus,
    wasFocusedToday: boolean,
    options: { restoreUpdates?: Partial<Task> } = {},
): Promise<void> {
    return runStoreCommand(() => undoTaskCompletionNow(taskId, previousStatus, wasFocusedToday, options));
}

async function undoTaskCompletionNow(
    taskId: string,
    previousStatus: TaskStatus,
    wasFocusedToday: boolean,
    options: { restoreUpdates?: Partial<Task> },
): Promise<void> {
    if (options.restoreUpdates && changedElsewhere(taskId)) throw new Error(STALE_RESTORE);
    const state = useTaskStore.getState();
    const completedTask = state._allTasks.find((task) => task.id === taskId);
    const snapshot = completedTask ? takeTaskReopenSnapshot(completedTask) : null;
    const generatedOccurrence = completedTask ? await removeUntouchedOccurrence(completedTask) : undefined;

    const {
        isFocusedToday: _restoreFocusedToday,
        focusOrder: restoredFocusOrder,
        ...restoreUpdates
    } = options.restoreUpdates ?? {};
    const previousFocusOrder = restoredFocusOrder ?? snapshot?.focusOrder;
    claimTaskReopen(taskId);
    const moveResult = options.restoreUpdates
        ? await Promise.resolve(state.updateTask(taskId, {
            ...restoreUpdates,
            status: previousStatus,
            isFocusedToday: false,
            focusOrder: undefined,
        }))
        : await Promise.resolve(state.moveTask(taskId, previousStatus));
    if (!moveResult.success) {
        releaseTaskReopenClaim(taskId);
        if (generatedOccurrence) {
            await Promise.resolve(useTaskStore.getState().restoreTask(generatedOccurrence.id));
        }
        throw new Error(moveResult.error || 'Failed to restore task status');
    }
    if (wasFocusedToday) await restoreReopenedFocus(taskId, previousFocusOrder);
}

async function removeUntouchedOccurrence(completedTask: Task): Promise<Task | undefined> {
    const state = useTaskStore.getState();
    const recurrence = completedTask.recurrence;
    const seriesId = recurrence && typeof recurrence === 'object'
        ? recurrence.seriesId?.trim() || completedTask.id
        : typeof recurrence === 'string'
            ? completedTask.id
            : undefined;
    const generatedOccurrence = seriesId && completedTask.completedAt
        ? state._allTasks.find((task) => (
            task.id !== completedTask.id
            && !task.deletedAt
            && task.createdAt === completedTask.completedAt
            && task.recurrence
            && typeof task.recurrence === 'object'
            && task.recurrence.seriesId === seriesId
        ))
        : undefined;
    if (!generatedOccurrence) return undefined;
    if (generatedOccurrence.updatedAt !== generatedOccurrence.createdAt) {
        logInfo('Completion Undo kept an edited next occurrence', {
            scope: 'undo', force: true, context: { releaseCheck: 'v1.3.8/undo-keeps-edited-occurrence' },
        });
        return undefined;
    }
    const deleteResult = await Promise.resolve(state.deleteTask(generatedOccurrence.id));
    if (!deleteResult.success) {
        throw new Error(deleteResult.error || 'Failed to remove recurring follow-up');
    }
    return generatedOccurrence;
}

async function restoreReopenedFocus(taskId: string, focusOrder: number | undefined): Promise<void> {
    const current = useTaskStore.getState();
    const focusTaskLimit = normalizeFocusTaskLimit(current.settings.gtd?.focusTaskLimit);
    if (current.getFocusedCount() >= focusTaskLimit) return;
    const focusResult = await Promise.resolve(current.updateTask(taskId, {
        isFocusedToday: true,
        ...(focusOrder !== undefined ? { focusOrder } : {}),
    }));
    if (!focusResult.success) {
        throw new Error(focusResult.error || 'Failed to restore task focus');
    }
}

const finishingReopens = new Set<Promise<void>>();

async function finishReopen({ before, snapshot, starred }: TaskReopen): Promise<void> {
    await removeUntouchedOccurrence(before);
    logInfo('Reopened a completed task', {
        scope: 'task', category: 'storage', force: true,
        context: { releaseCheck: 'v1.4.1/reopen-restores-focus', remembered: snapshot !== null,
            starred: snapshot?.isFocusedToday === true, explicitStatus: true },
    });
    const current = useTaskStore.getState()._tasksById.get(before.id);
    if (starred || !snapshot?.isFocusedToday || !current || current.status === 'done' || current.isFocusedToday) return;
    await restoreReopenedFocus(before.id, snapshot.focusOrder);
}

setTaskReopenFinisher((reopens) => {
    const finished: Promise<void> = Promise.resolve()
        .then(() => runStoreCommand(async () => {
            for (const reopen of reopens) await finishReopen(reopen);
        }))
        .catch((error: unknown) => {
            logWarn('Could not finish reopening a completed task', {
                scope: 'task', category: 'storage', context: { error: error instanceof Error ? error.name : 'unknown' },
            });
        })
        .finally(() => finishingReopens.delete(finished));
    finishingReopens.add(finished);
});

export async function settleTaskReopenFollowUps(): Promise<void> {
    while (finishingReopens.size > 0) await Promise.all([...finishingReopens]);
}


export function reopenTask(taskId: string): Promise<void> {
    return runStoreCommand(async () => {
        const task = useTaskStore.getState()._tasksById.get(taskId);
        if (!task || task.status !== 'done') return;
        const snapshot = peekTaskReopenSnapshot(task);
        logInfo('Reopened a completed task', {
            scope: 'task', category: 'storage', force: true,
            context: {
                releaseCheck: 'v1.4.1/reopen-restores-focus',
                remembered: snapshot !== null,
                starred: snapshot?.isFocusedToday === true,
                explicitStatus: false,
            },
        });
        await undoTaskCompletionNow(taskId, snapshot?.status ?? TASK_REOPEN_FALLBACK_STATUS,
            snapshot?.isFocusedToday === true, {});
    });
}
