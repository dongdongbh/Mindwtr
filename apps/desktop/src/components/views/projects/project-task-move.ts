import type { TaskStore } from '@mindwtr/core';
import { getSectionIdFromContainer } from './section-dnd';

export type ProjectTaskMoveActions = Pick<TaskStore, 'reorderProjectTasks' | 'updateTask'>;
export type ProjectTaskContainerOrder = { containerId: string; ids: string[] };

export async function writeProjectTaskMove(
    actions: ProjectTaskMoveActions,
    projectId: string,
    movedIds: string[],
    source: ProjectTaskContainerOrder,
    destination: ProjectTaskContainerOrder,
    isCurrent: () => boolean = () => true,
): Promise<void> {
    const sourceSectionId = getSectionIdFromContainer(source.containerId);
    const destinationSectionId = getSectionIdFromContainer(destination.containerId);
    const movedTaskId = movedIds.length === 1 ? movedIds[0] : undefined;
    if (source.containerId === destination.containerId) {
        await Promise.resolve(actions.reorderProjectTasks(projectId, destination.ids, destinationSectionId, movedTaskId));
        return;
    }
    for (const id of movedIds) {
        const result = await Promise.resolve(actions.updateTask(id, { sectionId: destinationSectionId ?? undefined }));
        if (result && result.success === false) throw new Error(result.error || 'Failed to move task');
    }
    if (!isCurrent()) return;
    if (source.ids.length > 0) {
        await Promise.resolve(actions.reorderProjectTasks(projectId, source.ids, sourceSectionId));
    }
    if (!isCurrent()) return;
    await Promise.resolve(actions.reorderProjectTasks(projectId, destination.ids, destinationSectionId, movedTaskId));
}
