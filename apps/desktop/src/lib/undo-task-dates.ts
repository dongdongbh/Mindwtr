import { undoTaskDates, updateTaskDatesWithUndo, type StoreActionResult, type Task, type TaskDatesUndo } from '@mindwtr/core';

import { reportError } from './report-error';
import { showUndoToast } from './undo-registry';

const LABEL = 'Failed to undo task date change';

export async function updateTaskDatesOfferingUndo(
    taskId: string,
    updates: Partial<Task>,
    t: (key: string) => string,
): Promise<StoreActionResult> {
    let undoData: TaskDatesUndo | undefined;
    const save = async () => {
        const { undo, ...result } = await updateTaskDatesWithUndo(taskId, updates);
        if (result.success) undoData = undo;
        return result;
    };
    const undo = async (): Promise<boolean> => {
        if (!undoData) return false;
        const { success, error } = await undoTaskDates(taskId, undoData)
            .catch((cause: unknown) => ({ success: false, error: String(cause) }));
        if (success) return true;
        const stale = error?.startsWith('STALE_REVISION');
        reportError(LABEL, new Error(error || LABEL), stale ? { userMessage: t('timeline.dateUndoConflict') } : { toast: false });
        if (!stale) showUndoToast(t('timeline.dateUndoFailed'), undo, t);
        return false;
    };

    const result = await save();
    if (result.success && undoData) showUndoToast(t('timeline.datesUpdated'), undo, t, { taskIds: [taskId], redo: save });
    return result;
}
