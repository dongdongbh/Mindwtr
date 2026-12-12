import { shouldShowTaskForStart, type Task, type TaskStatus } from '@mindwtr/core';
import { useUiStore } from '../store/ui-store';
import type { DesktopViewId } from './navigation-events';
import { isSidebarRowHidden } from './sidebar-views';

export type TaskNavigationInput = Pick<Task, 'status' | 'startTime'> & Partial<Pick<Task, 'dueDate' | 'recurrence' | 'reviewAt'>>;

export type SidebarRowVisibility = {
    hiddenSidebarViews: readonly string[];
    shownOptInSidebarViews: readonly string[];
};

function readSidebarRowVisibility(): SidebarRowVisibility {
    const { hiddenSidebarViews, shownOptInSidebarViews } = useUiStore.getState();
    return { hiddenSidebarViews, shownOptInSidebarViews };
}

function resolveAvailableNextActionView({ hiddenSidebarViews, shownOptInSidebarViews }: SidebarRowVisibility): DesktopViewId {
    const nextListHidden = isSidebarRowHidden('next', hiddenSidebarViews, shownOptInSidebarViews);
    const focusHidden = isSidebarRowHidden('agenda', hiddenSidebarViews, shownOptInSidebarViews);
    return nextListHidden && !focusHidden ? 'agenda' : 'next';
}

export function resolveTaskNavigationView(
    task: TaskNavigationInput,
    now: Date = new Date(),
    sidebar: SidebarRowVisibility = readSidebarRowVisibility(),
): DesktopViewId {
    const statusViewMap: Record<TaskStatus, DesktopViewId> = {
        inbox: 'inbox',
        next: 'next',
        waiting: 'waiting',
        someday: 'someday',
        reference: 'reference',
        done: 'done',
        archived: 'archived',
    };
    const primaryView = statusViewMap[task.status] || 'next';
    if (primaryView !== 'next') return primaryView;
    if (!shouldShowTaskForStart(task, { now, granularity: 'time' })) return 'review';
    return resolveAvailableNextActionView(sidebar);
}
