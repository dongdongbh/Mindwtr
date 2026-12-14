import { getTranslator, translateWithFallback, undoTaskStatusMove, useTaskStore, type TaskStatusMoveSnapshot } from '@mindwtr/core';

import { getCurrentUiLanguage } from '../contexts/language-context';
import { reportError } from './report-error';

const LABEL = 'Failed to undo task status change';

const staleUndoMessage = (): string => translateWithFallback(
    getTranslator(useTaskStore.getState().settings?.language || getCurrentUiLanguage()),
    'task.statusMoveUndoConflict',
    'The task changed after the move. Undo was skipped.',
);

export function undoTaskStatusMoveOrReport(taskId: string, snapshot: TaskStatusMoveSnapshot | undefined): void {
    if (!snapshot) return;
    void undoTaskStatusMove(taskId, snapshot)
        .then((result) => {
            if (result.success) return;
            const error = new Error(result.error || LABEL);
            reportError(LABEL, error, error.message.startsWith('STALE_REVISION') ? { userMessage: staleUndoMessage() } : undefined);
        })
        .catch((error) => reportError(LABEL, error));
}
