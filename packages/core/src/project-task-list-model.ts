import { tFallback } from './i18n';
import { getProjectSectionsForView } from './project-utils';
import { createReferenceSearchPredicate } from './reference';
import { taskMatchesFilterSelections } from './task-filter-selections';
import { resolveNonDoneTaskSortBy } from './task-list-sort-options';
import { isTaskActionable, isTaskCancelled } from './task-status';
import { compareTasksByProjectOrder, getProjectFlowMode, sortDoneTasksForListView, sortTasksBy, splitCompletedTasks } from './task-utils';
import type { AppSettings, FilterCriteria, Project, Section, Task, TaskSortBy, TaskStatus } from './types';


export const PROJECT_NO_SECTION_ID = 'no-section';

export const PROJECT_COMPLETED_SECTION_ID = 'project-completed-tasks';

export const PROJECT_REFERENCE_SECTION_ID = 'project-reference-tasks';

export type ProjectSyntheticSection = 'none' | 'completed' | 'reference';


export function getProjectSyntheticSectionIds(sections: readonly Pick<Section, 'id'>[]): Record<ProjectSyntheticSection, string> {
    const used = new Set(sections.map(({ id }) => id));
    const allocate = (base: string) => {
        let id = base;
        for (let suffix = 1; used.has(id); suffix++) id = `${base}:${suffix}`;
        used.add(id);
        return id;
    };
    return {
        none: allocate(PROJECT_NO_SECTION_ID),
        completed: allocate(PROJECT_COMPLETED_SECTION_ID),
        reference: allocate(PROJECT_REFERENCE_SECTION_ID),
    };
}

export type ProjectTaskListItem =
    | { type: 'section'; id: string; title: string; count: number; muted?: boolean; collapsible?: boolean; collapsed?: boolean; synthetic?: ProjectSyntheticSection;

        flowLabel?: string }

    | { type: 'task'; task: Task; reorderSectionId?: string | null };

export type ProjectTaskListModel = {
    items: ProjectTaskListItem[];

    orderedTasks: Task[];

    sections: Section[];
};

export type ProjectTaskListModelInput = {

    project: Pick<Project, 'id' | 'status'> & { tagIds?: readonly string[] }
        & Partial<Pick<Project, 'isSequential' | 'perSectionFlow'>>;

    tasks: readonly Task[];

    visibleTasks: readonly Task[];
    sections: readonly Section[];
    allSections: readonly Section[];
    statusFilter: TaskStatus | 'all';
    criteria: FilterCriteria;
    searchQuery: string;
    sortBy: TaskSortBy;

    projectOrder: boolean;

    reorderMode: boolean;

    groupCompletedTasksLast: boolean;
    completedCollapsed: boolean;
    collapsedSectionIds?: ReadonlySet<string>;
    showEmptySections?: boolean;
    t: (key: string) => string;
};


export function getProjectCompletedGroupTitle(tasks: readonly Pick<Task, 'status' | 'cancelledAt'>[], t: (key: string) => string): string {
    const completed = tFallback(t, 'list.done', tFallback(t, 'status.done', 'Completed'));
    return tasks.some((task) => isTaskCancelled(task)) ? `${completed} / ${tFallback(t, 'task.cancelled', 'Cancelled')}` : completed;
}

export function sortProjectTasksByOrder<T extends { createdAt: string; id: string; order?: number; orderNum?: number }>(tasks: readonly T[]): T[] {
    return [...tasks].sort(compareTasksByProjectOrder);
}


export function getProjectDetailTaskListOptions(
    selectedProject: Pick<Project, 'status' | 'isSequential' | 'perSectionFlow'> | null,
    showCompletedTasks = false,
) {
    const isArchived = selectedProject?.status === 'archived';
    return {
        allowAdd: !isArchived,
        enableProjectReorder: !isArchived,
        includeArchived: isArchived || showCompletedTasks,
        includeDone: isArchived || showCompletedTasks,

        groupCompletedTasksLast: !isArchived && showCompletedTasks
            && (!selectedProject || getProjectFlowMode(selectedProject) === 'parallel'),
        readOnly: isArchived,
    };
}


export function selectProjectTaskListTasks(
    tasks: readonly Task[],
    options: {
        projectId: string;
        statusFilter: TaskStatus | 'all';
        includeArchived: boolean;
        includeDone: boolean;

        isVisible?: (task: Task) => boolean;
    },
): Task[] {
    const { projectId, statusFilter, includeArchived, includeDone, isVisible } = options;
    return tasks.filter((task) => {
        if (task.deletedAt || task.projectId !== projectId) return false;
        if (!includeArchived && task.status === 'archived') return false;
        if (statusFilter === 'all') {
            if (task.status === 'reference') return false;
            if (!includeDone && task.status === 'done') return false;
        } else if (task.status !== statusFilter) {
            return false;
        }
        return isVisible ? isVisible(task) : true;
    });
}

export function buildProjectTaskListModel(input: ProjectTaskListModelInput): ProjectTaskListModel {
    const { project, statusFilter, criteria, searchQuery, sortBy, reorderMode, completedCollapsed, collapsedSectionIds, showEmptySections, t } = input;
    const referenceSearchPredicate = createReferenceSearchPredicate(statusFilter === 'reference' ? searchQuery : '');
    const listSelections = { criteria, searchQuery: statusFilter === 'reference' ? '' : searchQuery };
    const filteredTasks = input.tasks.filter((task) => (
        referenceSearchPredicate(task) && taskMatchesFilterSelections(task, listSelections)
    ));

    let orderedTasks: Task[];
    if (input.projectOrder && sortBy === 'default') {
        orderedTasks = sortProjectTasksByOrder(filteredTasks);
    } else if (statusFilter === 'done' && sortBy === 'default') {

        orderedTasks = sortDoneTasksForListView(filteredTasks);
    } else {
        orderedTasks = sortTasksBy(filteredTasks, sortBy);
    }

    const sections = getProjectSectionsForView(project, input.sections, input.allSections);
    const syntheticIds = getProjectSyntheticSectionIds(sections);
    const groupCompleted = input.groupCompletedTasksLast && statusFilter === 'all';
    const inlineCompletedInSections = groupCompleted && sections.length > 0 && !reorderMode;
    const extractCompletedPile = groupCompleted && !inlineCompletedInSections;
    let activeTasks = orderedTasks;
    let completedTasks: Task[] = [];
    if (groupCompleted) {
        const split = splitCompletedTasks(orderedTasks);
        activeTasks = split.activeTasks;
        completedTasks = sortBy === 'default' ? sortDoneTasksForListView(split.completedTasks) : split.completedTasks;
    }


    let referenceTasks: Task[] = [];
    if (statusFilter === 'all') {
        const projectTagSet = new Set((project.tagIds || []).map((tag) => String(tag).toLowerCase()));
        const referenceSelections = { criteria, searchQuery };
        const matchingReferences = input.visibleTasks.filter((task) => {
            if (task.deletedAt || task.status !== 'reference') return false;
            const inProject = task.projectId === project.id
                || (projectTagSet.size > 0 && (task.tags || []).some((tag) => projectTagSet.has(String(tag).toLowerCase())));
            return inProject && taskMatchesFilterSelections(task, referenceSelections);
        });
        referenceTasks = sortBy === 'default'
            ? sortProjectTasksByOrder(matchingReferences)
            : sortTasksBy(matchingReferences, sortBy);
    }

    const appendPiles = (items: ProjectTaskListItem[]): ProjectTaskListItem[] => {
        if (extractCompletedPile && completedTasks.length > 0) {
            items.push({
                type: 'section',
                id: syntheticIds.completed,
                synthetic: 'completed',
                title: getProjectCompletedGroupTitle(completedTasks, t),
                count: completedTasks.length,
                muted: true,
                collapsible: true,
                collapsed: completedCollapsed,
            });
            if (!completedCollapsed) {
                completedTasks.forEach((task) => items.push({ type: 'task', task }));
            }
        }
        if (!reorderMode && referenceTasks.length > 0) {
            items.push({
                type: 'section',
                id: syntheticIds.reference,
                synthetic: 'reference',
                title: tFallback(t, 'status.reference', 'Reference'),
                count: referenceTasks.length,
                muted: true,
            });
            referenceTasks.forEach((task) => items.push({ type: 'task', task }));
        }
        return items;
    };

    if (sections.length === 0 && !activeTasks.some((task) => task.sectionId)) {
        return {
            items: appendPiles(activeTasks.map((task): ProjectTaskListItem => ({ type: 'task', task, reorderSectionId: undefined }))),
            orderedTasks,
            sections,
        };
    }

    const sectionIds = new Set(sections.map((section) => section.id));
    const tasksBySection = new Map<string, Task[]>();
    const unsectioned: Task[] = [];
    const appendTaskToSectionBucket = (task: Task) => {
        const sectionId = task.sectionId && sectionIds.has(task.sectionId) ? task.sectionId : null;
        if (sectionId) {
            const list = tasksBySection.get(sectionId) ?? [];
            list.push(task);
            tasksBySection.set(sectionId, list);
        } else {
            unsectioned.push(task);
        }
    };
    activeTasks.forEach(appendTaskToSectionBucket);
    if (inlineCompletedInSections) {
        completedTasks.forEach(appendTaskToSectionBucket);
    }
    const items: ProjectTaskListItem[] = [];
    const perSection = getProjectFlowMode(project) === 'perSection';
    sections.forEach((section) => {
        const tasksForSection = tasksBySection.get(section.id) ?? [];
        if (tasksForSection.length === 0 && !reorderMode && !showEmptySections) return;
        const collapsible = !reorderMode && collapsedSectionIds !== undefined;
        const collapsed = collapsible && collapsedSectionIds.has(section.id);
        items.push({ type: 'section', id: section.id, title: section.title, count: tasksForSection.length,
            ...(collapsible ? { collapsible, collapsed } : {}),
            ...(perSection ? { flowLabel: section.isSequential === true
                ? tFallback(t, 'projects.sequential', 'Sequential')
                : tFallback(t, 'projects.parallel', 'Parallel') } : {}) });
        if (!collapsed) tasksForSection.forEach((task) => items.push({ type: 'task', task, reorderSectionId: section.id }));
    });
    if (unsectioned.length > 0) {
        const reorderSectionId = sections.length > 0 ? null : undefined;
        items.push({
            type: 'section',
            id: syntheticIds.none,
            synthetic: 'none',
            title: t('projects.noSection'),
            count: unsectioned.length,
            muted: true,
        });
        unsectioned.forEach((task) => items.push({ type: 'task', task, reorderSectionId }));
    }
    return { items: appendPiles(items), orderedTasks, sections };
}

export function getOpenTasksInProjectPageOrder(input: {
    project: Pick<Project, 'id' | 'status' | 'taskSortBy'>;
    projectTasks: readonly Task[];
    sectionsById: ReadonlyMap<string, Section>;
    settings: AppSettings;
}): Task[] {
    const { project, projectTasks, sectionsById, settings } = input;
    const openTasks = projectTasks.filter(isTaskActionable);
    const sortBy = resolveNonDoneTaskSortBy(project.taskSortBy, settings);
    const sortedTasks = sortBy === 'default' ? sortProjectTasksByOrder(openTasks) : sortTasksBy(openTasks, sortBy);
    const usedSectionIds = new Set(openTasks.map((task) => task.sectionId));
    const usedSections = [...usedSectionIds].flatMap((id) => (id && sectionsById.get(id)) || []);
    const sectionRankById = new Map<string | undefined, number>(
        getProjectSectionsForView(project, usedSections).map((section, index) => [section.id, index]),
    );
    if (sectionRankById.size === 0) return sortedTasks;
    const sectionRank = (task: Task) => sectionRankById.get(task.sectionId) ?? sectionRankById.size;
    return sortedTasks.sort((a, b) => sectionRank(a) - sectionRank(b));
}
