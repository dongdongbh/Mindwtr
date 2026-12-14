import { getTranslator, moveTaskWithUndo, translateWithFallback, undoTaskStatusMove, useTaskStore, type TaskStatus, type TaskStatusMoveSnapshot } from '@mindwtr/core';

import { getCurrentUiLanguage } from '../contexts/language-context';
import { reportError } from './report-error';
import type { RedoPlan } from './undo-registry';

const LABEL = 'Failed to undo task status change';

const staleUndoMessage = (): string => translateWithFallback(
    getTranslator(useTaskStore.getState().settings?.language || getCurrentUiLanguage()),
    'task.statusMoveUndoConflict',
    'The task changed after the move. Undo was skipped.',
);

export function undoTaskStatusMoveOrReport(taskId: string, snapshot: TaskStatusMoveSnapshot | undefined): Promise<boolean> {
    if (!snapshot) return Promise.resolve(false);
    return undoTaskStatusMove(taskId, snapshot)
        .then((result) => {
            if (result.success) return true;
            const error = new Error(result.error || LABEL);
            reportError(LABEL, error, error.message.startsWith('STALE_REVISION') ? { userMessage: staleUndoMessage() } : undefined);
            return false;
        })
        .catch((error) => {
            reportError(LABEL, error);
            return false;
        });
}

export function statusMoveRedoPlan(taskId: string, status: TaskStatus): Omit<RedoPlan, 'message'> {
    let redoneMove: TaskStatusMoveSnapshot | undefined;
    return {
        taskIds: [taskId],
        redo: async () => {
            const result = await moveTaskWithUndo(taskId, status);
            redoneMove = result.undo;
            return result;
        },
        undoAfterRedo: () => undoTaskStatusMoveOrReport(taskId, redoneMove),
    };
}
