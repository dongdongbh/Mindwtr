import { tFallback, useTaskStore, type TranslateFn } from '@mindwtr/core';

import { useUiStore } from '../store/ui-store';
import { dispatchNavigateEvent } from './navigation-events';

const conversionUntouched = (sectionId: string, createdTaskIds: readonly string[]) => {
    const state = useTaskStore.getState();
    const section = state._sectionsById.get(sectionId);
    if (!section || section.deletedAt || section.rev !== 1) return false;
    const created = new Set(createdTaskIds);
    const createdUntouched = createdTaskIds.every((id) => {
        const task = state._tasksById.get(id);
        return task !== undefined && !task.deletedAt && task.rev === 1 && task.sectionId === sectionId;
    });
    return createdUntouched && !state._allTasks.some((task) => task.sectionId === sectionId && !task.deletedAt && !created.has(task.id));
};

export async function undoTaskToSection(
    sourceId: string,
    sectionId: string,
    createdTaskIds: readonly string[],
    t: TranslateFn,
): Promise<void> {
    const store = useTaskStore.getState();
    const failed = () => useUiStore.getState().showToast(
        tFallback(t, 'task.convertToSectionUndoFailed', 'Could not undo converting the task to a section.'),
        'error',
    );
    if (!conversionUntouched(sectionId, createdTaskIds)) return failed();
    if (!(await store.restoreTask(sourceId)).success) return failed();
    if (createdTaskIds.length > 0) {
        if (!(await store.batchDeleteTasks([...createdTaskIds])).success) return failed();
        if (!(await store.purgeTasks([...createdTaskIds])).success) return failed();
    }
    if (!(await store.deleteSection(sectionId)).success) return failed();
    const source = useTaskStore.getState()._tasksById.get(sourceId);
    useUiStore.getState().setProjectView({ selectedProjectId: source?.projectId ?? null, revealSectionId: undefined });
    store.setHighlightTask(sourceId);
    dispatchNavigateEvent('projects');
}
