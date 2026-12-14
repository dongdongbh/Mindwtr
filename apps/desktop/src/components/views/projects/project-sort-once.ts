import { compareTasksByProjectOrder, sortTasksBy, type Project, type Task, type TaskSortBy, type TaskStore } from '@mindwtr/core';

type SortOnceActions = Pick<TaskStore, 'reorderProjectTasks' | 'updateProject'>;

const groupBySection = (tasks: Task[]) => {
    const groups = new Map<string | null, Task[]>();
    for (const task of tasks) {
        const sectionId = task.sectionId ?? null;
        groups.set(sectionId, [...(groups.get(sectionId) ?? []), task]);
    }
    return groups;
};

const writeOrder = async (
    actions: SortOnceActions,
    projectId: string,
    groups: Map<string | null, string[]>,
    taskSortBy: TaskSortBy,
) => {
    for (const [sectionId, ids] of groups) {
        await actions.reorderProjectTasks(projectId, ids, sectionId);
    }
    const result = await actions.updateProject(projectId, { taskSortBy });
    if (!result.success) throw new Error(result.error ?? 'Failed to update project');
};

export async function saveSortAsManualOrder(
    actions: SortOnceActions,
    project: Pick<Project, 'id' | 'taskSortBy'>,
    allTasks: Task[],
    sortBy: TaskSortBy,
): Promise<() => Promise<void>> {
    const projectTasks = allTasks.filter((task) => task.projectId === project.id && !task.deletedAt);
    const sections = groupBySection(projectTasks);
    const previous = new Map([...sections].map(([sectionId, tasks]) => [
        sectionId,
        [...tasks].sort(compareTasksByProjectOrder).map((task) => task.id),
    ]));
    const sorted = new Map([...sections].map(([sectionId, tasks]) => [
        sectionId,
        sortTasksBy(tasks, sortBy).map((task) => task.id),
    ]));
    const previousSortBy = project.taskSortBy ?? 'default';
    await writeOrder(actions, project.id, sorted, 'default');
    return () => writeOrder(actions, project.id, previous, previousSortBy);
}
