import {
    formatI18nTemplate,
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
import { readViewFromUrl } from './view-url-params';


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

type Place = { view: DesktopViewId; projectId: string | null };

const placeOf = (view: DesktopViewId, projectId: string | null | undefined): Place => (
    { view, projectId: view === 'projects' ? projectId ?? null : null }
);

const currentPlace = (): Place => (
    placeOf((readViewFromUrl() ?? 'inbox') as DesktopViewId, useUiStore.getState().projectView.selectedProjectId)
);

const isSamePlace = (a: Place, b: Place): boolean => a.view === b.view && a.projectId === b.projectId;

const SCROLL_RESTORE_LIMIT_MS = 2000;

function restoreScrollOnceShown(place: Place, scrollTop: number): void {
    const deadline = Date.now() + SCROLL_RESTORE_LIMIT_MS;
    const restore = () => {
        if (!isSamePlace(currentPlace(), place)) return;
        const main = document.querySelector<HTMLElement>('[data-main-content]');
        if (main?.dataset.contentView === place.view) {
            main.scrollTop = scrollTop;
            if (Math.abs(main.scrollTop - scrollTop) < 1) return;
        }
        if (Date.now() < deadline) window.setTimeout(restore, 30);
    };
    window.setTimeout(restore, 0);
}

function offerTaskList(task: Task, view: DesktopViewId, t: (key: string) => string): void {
    const project = view === 'projects'
        ? useTaskStore.getState()._allProjects.find((candidate) => candidate.id === task.projectId)
        : undefined;
    useUiStore.getState().showToast(
        formatI18nTemplate(t('quickAdd.savedTo'), { name: project?.title ?? t(`nav.${view}`) }),
        'success',
        6000,
        { label: t('common.open'), onClick: () => navigateToTaskView(task, view) },
    );
}

export function returnAfterCreatedTaskEdit(
    taskId: string,
    openedIn: Place,
    origin: Place & { scrollTop: number },
    t: (key: string) => string,
): void {
    const unsubscribe = useUiStore.subscribe((state, previous) => {
        if (previous.editingTaskId !== taskId || state.editingTaskId === taskId) return;
        unsubscribe();
        window.setTimeout(() => {
            if (useUiStore.getState().editingTaskId !== null || !isSamePlace(currentPlace(), openedIn)) return;
            if (!isSamePlace(origin, openedIn)) {
                useTaskStore.getState().setHighlightTask(null);
                if (origin.view === 'projects') useUiStore.getState().setProjectView({ selectedProjectId: origin.projectId });
                dispatchNavigateEvent(origin.view);
                restoreScrollOnceShown(origin, origin.scrollTop);
            }
            const task = useTaskStore.getState()._allTasks.find((candidate) => candidate.id === taskId);
            if (!task || task.deletedAt || task.status === 'done') return;
            const view = resolveViewForTask(task);
            if (!isSamePlace(placeOf(view, task.projectId), origin)) offerTaskList(task, view, t);
        }, 0);
    });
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

export function openCreatedTaskForEditing(
    taskId: string,
    props: Partial<Task>,
    t: (key: string) => string,
    { returnAfterEdit = false }: { returnAfterEdit?: boolean } = {},
): void {
    const origin = { ...currentPlace(), scrollTop: document.querySelector('[data-main-content]')?.scrollTop ?? 0 };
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
        if (returnAfterEdit) returnAfterCreatedTaskEdit(taskId, placeOf(view, props.projectId), origin, t);
        else followCreatedTaskAfterEdit(taskId, view);
    });
}
