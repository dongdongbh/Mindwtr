import {
    isTaskFinished,
    resolveAreaFilterSelection,
    taskMatchesAreaFilterSelection,
    useTaskStore,
    type Task,
} from '@mindwtr/core';

import { runAfterTaskEditExit } from '../components/Task/task-edit-session';
import { useUiStore } from '../store/ui-store';
import { dispatchNavigateEvent, type DesktopViewId } from './navigation-events';
import { showAllAreas } from './show-all-areas';
import { resolveTaskNavigationView, type TaskNavigationInput } from './task-navigation';


export function resolveViewForTask(task: TaskNavigationInput & Pick<Task, 'projectId'>): DesktopViewId {
    if (task.projectId) return 'projects';
    return resolveTaskNavigationView(task);
}

export function navigateToTaskView(task: Task, view: DesktopViewId): void {
    useTaskStore.getState().setHighlightTask(task.id);
    if (view === 'projects' && task.projectId) {
        useUiStore.getState().setProjectView({ selectedProjectId: task.projectId });
    }
    dispatchNavigateEvent(view);
}


export function followCreatedTaskAfterEdit(taskId: string, openedIn: DesktopViewId): () => void {
    const unsubscribe = useUiStore.subscribe((state, previous) => {
        if (previous.editingTaskId !== taskId || state.editingTaskId === taskId) return;
        unsubscribe();
        const task = useTaskStore.getState()._allTasks.find((candidate) => candidate.id === taskId);
        if (!task || task.deletedAt) return;
        const view = resolveViewForTask(task);
        if (view === openedIn) return;
        navigateToTaskView(task, view);
    });
    return unsubscribe;
}

function isHiddenByAreaFilter(taskId: string): boolean {
    const { _allTasks, projects, areas, settings } = useTaskStore.getState();
    const task = _allTasks.find((candidate) => candidate.id === taskId);
    return task !== undefined && !taskMatchesAreaFilterSelection(
        task,
        resolveAreaFilterSelection(settings?.filters, areas),
        new Map(projects.map((project) => [project.id, project])),
        new Map(areas.map((area) => [area.id, area])),
    );
}

export function openCreatedTaskForEditing(taskId: string, props: Partial<Task>, t: (key: string) => string): void {
    runAfterTaskEditExit(() => {
        const created = { ...props, status: props.status ?? 'inbox' };
        const opensEditor = !isTaskFinished(created);
        const view = opensEditor ? resolveViewForTask(created) : resolveTaskNavigationView(created);
        if (view !== 'inbox' && isHiddenByAreaFilter(taskId)) showAllAreas(t);
        useTaskStore.getState().setHighlightTask(taskId);
        if (!opensEditor) {
            dispatchNavigateEvent(view);
            return;
        }
        useUiStore.getState().setEditingTaskId(taskId);
        if (view === 'projects' && props.projectId) {
            useUiStore.getState().setProjectView({ selectedProjectId: props.projectId });
        }
        dispatchNavigateEvent(view);
        followCreatedTaskAfterEdit(taskId, view);
    });
}
