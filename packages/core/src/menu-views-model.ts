import { getProjectAccentColor } from './task-accent-color';


import {
    isTaskVisibleInInbox,
    projectMatchesAreaFilterSelection,
    taskMatchesAreaFilterSelection,
    type AreaFilterSelection,
} from './area-filter';
import { normalizeBulkTaskTokenInput } from './bulk-task-tokens';
import { TIME_ESTIMATE_FILTER_OPTIONS, TIME_ESTIMATE_OPTIONS } from './calendar-scheduling';
import { safeParseDueDate, type DateFormatter } from './date';
import { countActiveFilterCriteria } from './filter-criteria';
import { tFallback } from './i18n';
import { isTaskInActiveProject } from './project-utils';
import { createReferenceSearchPredicate, isReferenceInVisibleProject } from './reference';
import { resolveFeatureFlags } from './resolve-feature-flags';
import { SAVED_FILTER_NO_PROJECT_ID } from './saved-filters';
import { taskMatchesFilterSelections } from './task-filter-selections';
import { buildTaskGroupSections, getTaskGroupByLabel, type TaskGroupBy, type TaskGroupItem } from './task-group-sections';
import {
    DONE_TASK_LIST_SORT_OPTIONS,
    getTaskSortByLabel,
    getVisibleTaskSortOptions,
    resolveDoneTaskSortBy,
    resolveNonDoneTaskSortBy,
    TASK_LIST_SORT_OPTIONS,
} from './task-list-sort-options';
import { getTaskMetadataFilterVisibility, hasTaskEnergyLevel, type TaskMetadataFilterVisibility } from './task-metadata-filter-visibility';
import { getUsedTaskTokens } from './task-token-usage';
import { baseTextCollator, getWaitingPerson, sortDoneTasksForListView, sortTasksBy } from './task-utils';
import type { AppSettings, Area, FilterCriteria, Project, Task, TaskSortBy, TimeEstimateFilterValue, ViewSectionDefinition } from './types';
import {
    groupProjectsByViewSection,
    groupTasksByViewSection,
    sortViewSectionDefinitions,
    type ViewSectionTaskGroup,
} from './view-sections';

type Translate = (key: string) => string;


export function compareWaitingTasks(a: Task, b: Task): number {
    if (a.dueDate && !b.dueDate) return -1;
    if (!a.dueDate && b.dueDate) return 1;
    if (a.dueDate && b.dueDate) {
        const aDue = safeParseDueDate(a.dueDate);
        const bDue = safeParseDueDate(b.dueDate);
        if (aDue && bDue) return aDue.getTime() - bDue.getTime();
    }
    return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
}


export function compareSomedayTasks(a: Task, b: Task): number {
    return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
}

const byOrderThenTitle = (a: Project, b: Project) => {
    const aOrder = Number.isFinite(a.order) ? a.order : Number.POSITIVE_INFINITY;
    const bOrder = Number.isFinite(b.order) ? b.order : Number.POSITIVE_INFINITY;
    if (aOrder !== bOrder) return aOrder - bOrder;
    return a.title.localeCompare(b.title);
};


export function selectDeferredProjects(
    projects: readonly Project[],
    status: 'someday' | 'waiting',
    resolvedAreaFilter: AreaFilterSelection,
    areaById: Map<string, Area>,
): Project[] {
    return [...projects]
        .filter((project) => (
            !project.deletedAt
            && project.status === status
            && projectMatchesAreaFilterSelection(project, resolvedAreaFilter, areaById)
        ))
        .sort(byOrderThenTitle);
}

export type DeferredProjectsSection = {

    title: string;

    activateLabel: string;
    rows: { id: string; title: string; areaName: string | null; color: string | null }[];
};


export function buildDeferredProjectsSection(
    projects: readonly Project[],
    areaById: Map<string, Area>,
    t: Translate,
): DeferredProjectsSection | null {
    if (projects.length === 0) return null;
    return {
        title: `${tFallback(t, 'projects.title', 'Projects')} (${projects.length})`,
        activateLabel: t('projects.reactivate'),
        rows: projects.map((project) => ({
            id: project.id,
            title: project.title,
            areaName: (project.areaId ? areaById.get(project.areaId)?.name : undefined) ?? null,

            color: getProjectAccentColor(project, areaById) ?? null,
        })),
    };
}

const projectFilterOptions = (tasks: readonly Task[], projects: readonly Project[], t: Translate) => {
    const usedProjectIds = new Set(tasks.map((task) => task.projectId).filter((id): id is string => Boolean(id)));
    const noProjectOption = tasks.some((task) => !task.projectId)
        ? [{ id: SAVED_FILTER_NO_PROJECT_ID, title: tFallback(t, 'taskEdit.noProjectOption', 'No project') }]
        : [];
    const options = [...projects]
        .filter((project) => usedProjectIds.has(project.id) && !project.deletedAt && !project.purgedAt)
        .sort(byOrderThenTitle)
        .map((project) => ({ id: project.id, title: project.title }));
    return [...noProjectOption, ...options];
};

const projectFilterLabel = (projects: readonly Project[], t: Translate) => {
    const projectById = new Map(projects.map((project) => [project.id, project]));
    return (projectId: string) => (projectId === SAVED_FILTER_NO_PROJECT_ID
        ? tFallback(t, 'taskEdit.noProjectOption', 'No project')
        : projectById.get(projectId)?.title);
};

export type ListFilterOptions = {
    tokens: string[];

    projects: { id: string; title: string }[] | null;
    timeEstimates: TimeEstimateFilterValue[];
    visibility: TaskMetadataFilterVisibility;

    retainTokens?: string[];
    retainProjects?: string[];
    getProjectLabel?: (projectId: string) => string | undefined;
};


export type WaitingViewModel = {

    tasks: Task[];

    people: string[];

    personOffered: boolean;

    person: string;
    count: number;
    withDeadlineCount: number;
    deferredProjects: Project[];
    deferred: DeferredProjectsSection | null;

    showEmptyState: boolean;
    labels: {
        count: string;
        withDeadline: string;
        filter: string;
        all: string;
        clear: string;
        emptyTitle: string;
        emptyHint: string;
    };
};

export function buildWaitingViewModel(input: {

    tasks: readonly Task[];
    projects: readonly Project[];
    resolvedAreaFilter: AreaFilterSelection;
    areaById: Map<string, Area>;

    person: string;
    t: Translate;
}): WaitingViewModel {
    const { t } = input;
    const waitingTasks = input.tasks.filter((task) => task.status === 'waiting').sort(compareWaitingTasks);
    const spellings = new Map<string, string>();
    for (const task of waitingTasks) {
        const person = getWaitingPerson(task);
        if (!person) continue;
        const key = person.toLowerCase();
        if (!spellings.has(key)) spellings.set(key, person);
    }
    const people = [...spellings.values()].sort((a, b) => baseTextCollator.compare(a, b));
    const selected = input.person.toLowerCase();
    const personOffered = !input.person || people.some((person) => person.toLowerCase() === selected);
    const effectivePerson = personOffered ? input.person : '';
    const tasks = waitingTasks.filter((task) => {
        if (!effectivePerson) return true;
        const person = getWaitingPerson(task);
        return Boolean(person) && person!.toLowerCase() === selected;
    });
    const deferredProjects = selectDeferredProjects(input.projects, 'waiting', input.resolvedAreaFilter, input.areaById);
    return {
        tasks,
        people,
        personOffered,
        person: effectivePerson,
        count: tasks.length,
        withDeadlineCount: tasks.filter((task) => task.dueDate).length,
        deferredProjects,
        deferred: buildDeferredProjectsSection(deferredProjects, input.areaById, t),
        showEmptyState: tasks.length === 0 && deferredProjects.length === 0,
        labels: {
            count: t('waiting.count'),
            withDeadline: t('waiting.withDeadline'),
            filter: t('process.delegateWhoLabel'),
            all: t('common.all'),
            clear: t('common.clear'),
            emptyTitle: t('waiting.empty'),
            emptyHint: t('waiting.emptyHint'),
        },
    };
}


export const SOMEDAY_GROUP_OPTIONS = ['viewSection', 'none', 'project', 'area'] as const;
export type SomedayGroupBy = typeof SOMEDAY_GROUP_OPTIONS[number];
const SOMEDAY_SECTION_GROUP_PREFIX = 'view-section:someday:';
const SOMEDAY_NO_SECTION_GROUP_ID = SOMEDAY_SECTION_GROUP_PREFIX;

function getSomedayGroupByLabel(groupBy: SomedayGroupBy, t: Translate): string {
    switch (groupBy) {
        case 'viewSection':
            return tFallback(t, 'viewSections.somedaySection', 'Someday section');
        case 'none':
            return tFallback(t, 'list.groupByNone', 'No grouping');
        case 'project':
            return tFallback(t, 'list.groupByProject', 'Project');
        case 'area':
            return tFallback(t, 'list.groupByArea', 'Area');
    }
}


export function getSomedayGroupSectionId(groupId: string): string | undefined | null {
    if (groupId === SOMEDAY_NO_SECTION_GROUP_ID) return undefined;
    return groupId.startsWith(SOMEDAY_SECTION_GROUP_PREFIX) ? groupId.slice(SOMEDAY_SECTION_GROUP_PREFIX.length) : null;
}

export function selectSomedayTasks(visibleTasks: readonly Task[]): Task[] {
    return visibleTasks.filter((task) => task.status === 'someday');
}

export function buildSomedayFilterOptions(input: {

    tasks: readonly Task[];
    projects: readonly Project[];
    settings: AppSettings | undefined;
    t: Translate;
}): ListFilterOptions {
    const features = resolveFeatureFlags(input.settings);
    const tokens = getUsedTaskTokens([...input.tasks], (task) => [
        ...(task.contexts ?? []).map((token) => normalizeBulkTaskTokenInput(token, 'contexts')),
        ...(task.tags ?? []).map((token) => normalizeBulkTaskTokenInput(token, 'tags')),
    ], { includeAncestors: true });
    const projects = projectFilterOptions(input.tasks, input.projects, input.t);
    return {
        tokens,
        projects,
        timeEstimates: features.timeEstimates ? TIME_ESTIMATE_FILTER_OPTIONS : TIME_ESTIMATE_OPTIONS,
        visibility: getTaskMetadataFilterVisibility(input.tasks, {
            prioritiesEnabled: features.priorities,
            timeEstimatesEnabled: features.timeEstimates,
        }),
        retainTokens: tokens,
        retainProjects: projects.map((project) => project.id),
        getProjectLabel: projectFilterLabel(input.projects, input.t),
    };
}


function getSomedaySortOptions(settings: AppSettings | undefined, energyInUse: boolean): TaskSortBy[] {
    return getVisibleTaskSortOptions(TASK_LIST_SORT_OPTIONS, settings, energyInUse);
}

export const SOMEDAY_ATTRIBUTE_GROUP_PREFIX = 'attribute-group:';

const toTaskListViewGroups = (items: readonly TaskGroupItem[]): ViewSectionTaskGroup[] => {
    const groups: ViewSectionTaskGroup[] = [];
    let current: ViewSectionTaskGroup | null = null;
    items.forEach((item) => {
        if (item.type === 'section') {
            current = { id: `${SOMEDAY_ATTRIBUTE_GROUP_PREFIX}${item.id}`, title: item.title, muted: item.muted, tasks: [] };
            groups.push(current);
            return;
        }
        current?.tasks.push(item.task);
    });
    return groups;
};

export type SomedayViewModel = {

    tasks: Task[];

    groups: ViewSectionTaskGroup[] | undefined;
    effectiveSortBy: TaskSortBy;
    sortOptions: TaskSortBy[];
    sections: ViewSectionDefinition[];
    ideasCount: number;
    inProjectsCount: number;
    deferredProjects: Project[];

    deferred: DeferredProjectsSection | null;

    canAddTaskToGroup: boolean;
    showEmptyState: boolean;
    empty: { message: string; hint: string; actionLabel: string | null };
    labels: {
        ideas: string;
        inProjects: string;
        emptyTitle: string;
        emptyHint: string;
        filters: string;
        filtersClear: string;
        sort: string;
        group: string;
        details: string;
        newSection: string;
        back: string;
        close: string;
        more: string;
        moveToSection: string;
        addTask: string;
    };

    menu: {
        sortValue: string;
        sortOptions: { value: TaskSortBy; label: string; selected: boolean }[];
        groupValue: string;
        groupOptions: { value: SomedayGroupBy; label: string; selected: boolean }[];
    };
};

export function buildSomedayViewModel(input: {

    tasks: readonly Task[];
    projects: readonly Project[];

    areaById: Map<string, Area>;
    resolvedAreaFilter: AreaFilterSelection;
    settings: AppSettings | undefined;
    sortBy: TaskSortBy;
    groupBy: SomedayGroupBy;
    showDetails: boolean;
    criteria: FilterCriteria;
    searchQuery: string;
    filterChips: readonly StatusListChip[];
    t: Translate;
}): SomedayViewModel {
    const { settings, t } = input;
    const energyInUse = hasTaskEnergyLevel(input.tasks);
    const effectiveSortBy = resolveNonDoneTaskSortBy(input.sortBy, settings, energyInUse);
    const filtered = input.tasks.filter((task) => taskMatchesFilterSelections(task, {
        criteria: input.criteria,
        searchQuery: input.searchQuery,
    }));
    const tasks = effectiveSortBy === 'default'
        ? [...filtered].sort(compareSomedayTasks)
        : sortTasksBy([...filtered], effectiveSortBy);
    const hasActiveFilters = Boolean(input.searchQuery.trim()) || countActiveFilterCriteria(input.criteria) > 0;
    const filteredEmpty = tasks.length === 0 && hasActiveFilters;
    const filterSummary = buildStatusListFilterSummary({
        kind: 'someday', chips: input.filterChips, activeCount: input.filterChips.length,
        hasActive: hasActiveFilters, includeArchivedProjects: false, t,
    });
    const sections = sortViewSectionDefinitions(settings?.gtd?.viewSections?.someday ?? []);
    const projectById = new Map(input.projects.map((project) => [project.id, project]));
    let groups: ViewSectionTaskGroup[] | undefined;
    if (input.groupBy === 'project' || input.groupBy === 'area') {
        groups = toTaskListViewGroups(buildTaskGroupSections({
            groupBy: input.groupBy,
            tasks,
            areas: Array.from(input.areaById.values()),
            projectById,
            t,
        }));
    }
    const deferredProjects = selectDeferredProjects(input.projects, 'someday', input.resolvedAreaFilter, input.areaById);
    let projectsInGroups = false;
    if (input.groupBy === 'viewSection' && sections.length > 0 && !filteredEmpty) {
        const noSectionTitle = tFallback(t, 'viewSections.noSection', 'No section');
        const grouped = groupTasksByViewSection(tasks, 'someday', sections, noSectionTitle);
        const byId = new Map(grouped.map((group) => [group.id, group]));

        const projectsById = groupProjectsByViewSection(deferredProjects, 'someday', sections);
        const withProjects = (group: ViewSectionTaskGroup): ViewSectionTaskGroup => {
            const projects = projectsById.get(group.id);
            return projects ? { ...group, projects } : group;
        };
        const noSectionGroup = byId.get(SOMEDAY_NO_SECTION_GROUP_ID)
            ?? (projectsById.has(SOMEDAY_NO_SECTION_GROUP_ID)
                ? { id: SOMEDAY_NO_SECTION_GROUP_ID, title: noSectionTitle, tasks: [], muted: true }
                : undefined);

        groups = [
            ...sections.map((section) => withProjects(byId.get(`${SOMEDAY_SECTION_GROUP_PREFIX}${section.id}`)
                ?? { id: `${SOMEDAY_SECTION_GROUP_PREFIX}${section.id}`, title: section.title, tasks: [] })),
            ...(noSectionGroup ? [withProjects(noSectionGroup)] : []),
        ];
        projectsInGroups = true;
    }
    const rowCount = groups ? groups.reduce((sum, group) => sum + 1 + group.tasks.length, 0) : tasks.length;
    const sortOptions = getSomedaySortOptions(settings, energyInUse);
    return {
        tasks,
        groups,
        effectiveSortBy,
        sortOptions,
        sections,
        ideasCount: input.tasks.length,
        inProjectsCount: input.tasks.filter((task) => task.projectId).length,
        deferredProjects,
        deferred: projectsInGroups ? null : buildDeferredProjectsSection(deferredProjects, input.areaById, t),
        canAddTaskToGroup: input.groupBy === 'viewSection',
        showEmptyState: filteredEmpty || (rowCount === 0 && deferredProjects.length === 0),
        empty: filterSummary.empty,
        labels: {
            ideas: t('someday.ideas'),
            inProjects: t('someday.inProjects'),
            emptyTitle: filterSummary.empty.message,
            emptyHint: filterSummary.empty.hint,
            filters: tFallback(t, 'filters.title', 'Filters'),
            filtersClear: tFallback(t, 'filters.clear', 'Clear'),
            sort: tFallback(t, 'sort.label', 'Sort'),
            group: tFallback(t, 'list.groupBy', 'Group'),
            details: input.showDetails
                ? tFallback(t, 'list.hideDetails', 'Hide details')
                : tFallback(t, 'list.showDetails', 'Show details'),
            newSection: tFallback(t, 'viewSections.new', 'New section'),
            back: tFallback(t, 'common.back', 'Back'),
            close: tFallback(t, 'common.close', 'Close'),
            more: tFallback(t, 'taskEdit.moreOptions', 'More options'),
            moveToSection: tFallback(t, 'viewSections.moveToSection', 'Move to section…'),
            addTask: tFallback(t, 'nav.addTask', 'Add task'),
        },
        menu: {
            sortValue: getTaskSortByLabel(effectiveSortBy, t),
            sortOptions: sortOptions.map((option) => ({ value: option, label: getTaskSortByLabel(option, t), selected: effectiveSortBy === option })),
            groupValue: getSomedayGroupByLabel(input.groupBy, t),
            groupOptions: SOMEDAY_GROUP_OPTIONS.map((option) => ({
                value: option,
                label: getSomedayGroupByLabel(option, t),
                selected: input.groupBy === option,
            })),
        },
    };
}


export type StatusListKind = 'inbox' | 'reference' | 'done';
export const TASK_LIST_GROUP_OPTIONS = ['none', 'dueDate', 'context', 'area', 'project', 'tag'] as const satisfies readonly TaskGroupBy[];
export const REFERENCE_LIST_GROUP_OPTIONS = ['none', 'context', 'area', 'project', 'tag'] as const satisfies readonly TaskGroupBy[];

export const DONE_LIST_GROUP_OPTIONS = ['none', 'completedDate', 'context', 'area', 'project', 'tag'] as const satisfies readonly TaskGroupBy[];
export const REFERENCE_LIST_DEFAULT_GROUP_BY: TaskGroupBy = 'area';
export const DONE_LIST_DEFAULT_GROUP_BY: TaskGroupBy = 'none';


const inboxCapturesAudio = (settings: AppSettings | undefined) => settings?.gtd?.defaultCaptureMethod === 'audio';


export function getStatusListScreenText(kind: StatusListKind, t: Translate, settings?: AppSettings): {
    title: string;
    emptyText: string;
    emptyHint: string;
    emptyActionLabel: string | null;
} {
    if (kind === 'inbox') {
        const audio = inboxCapturesAudio(settings);
        return {
            title: t('inbox.title'),
            emptyText: t('inbox.empty'),
            emptyHint: audio ? t('inbox.emptyAddHintVoice') : t('inbox.emptyAddHint'),
            emptyActionLabel: audio ? t('quickAdd.audioCaptureLabel') : t('nav.addTask'),
        };
    }
    return kind === 'reference'
        ? {
            title: tFallback(t, 'nav.reference', 'Reference'),
            emptyText: tFallback(t, 'reference.empty', 'Nothing filed yet'),
            emptyHint: tFallback(t, 'reference.emptyHint', 'For information you want to keep but don\'t need to act on.'),
            emptyActionLabel: null,
        }
        : {
            title: tFallback(t, 'nav.done', 'Done'),
            emptyText: tFallback(t, 'list.done', 'Done'),
            emptyHint: tFallback(t, 'done.emptyHint', 'Completed tasks appear here.'),
            emptyActionLabel: null,
        };
}


export function selectStatusListTasks(input: {
    kind: StatusListKind;

    tasks: readonly Task[];

    projects: readonly Project[];

    allProjects: readonly Project[];
    resolvedAreaFilter: AreaFilterSelection;
    areaById: Map<string, Area>;

    includeArchivedProjects?: boolean;
}): Task[] {
    const projectById = new Map(input.projects.map((project) => [project.id, project]));
    if (input.kind === 'inbox') {
        return input.tasks.filter((task) => task.status === 'inbox' && isTaskVisibleInInbox(task, { projectById }));
    }
    const allProjectById = new Map(input.allProjects.map((project) => [project.id, project]));
    const areaProjectLookup = input.kind === 'reference' ? allProjectById : projectById;
    return input.tasks.filter((task) => {
        if (task.deletedAt) return false;
        if (input.kind === 'reference') {
            if (!isReferenceInVisibleProject(task, allProjectById, input.includeArchivedProjects === true)) return false;
        } else if (!isTaskInActiveProject(task, projectById)) {
            return false;
        }
        return taskMatchesAreaFilterSelection(task, input.resolvedAreaFilter, areaProjectLookup, input.areaById)
            && task.status === input.kind;
    });
}

export function buildStatusListFilterOptions(input: {
    kind: StatusListKind;

    tasks: readonly Task[];
    allProjects: readonly Project[];
    settings: AppSettings | undefined;
    t: Translate;

    timeEstimateFilters?: boolean;

    withTokens?: boolean;
}): ListFilterOptions {
    const withTokens = input.withTokens !== false;
    if (input.kind === 'reference') {
        const projects = projectFilterOptions(input.tasks, input.allProjects, input.t);
        return {

            tokens: withTokens
                ? getUsedTaskTokens([...input.tasks], (task) => (task.tags ?? []).map((tag) => normalizeBulkTaskTokenInput(tag, 'tags')), { includeAncestors: true })
                : [],
            projects,
            timeEstimates: TIME_ESTIMATE_OPTIONS,
            visibility: { energyLevel: false, location: false, priority: false, timeEstimate: false },
            retainProjects: projects.map((project) => project.id),
            getProjectLabel: projectFilterLabel(input.allProjects, input.t),
        };
    }
    const features = resolveFeatureFlags(input.settings);
    const timeEstimatesEnabled = input.kind !== 'inbox' && input.timeEstimateFilters === true && features.timeEstimates;
    return {
        tokens: withTokens ? getUsedTaskTokens([...input.tasks], (task) => [
            ...(task.contexts ?? []).map((token) => normalizeBulkTaskTokenInput(token, 'contexts')),
            ...(task.tags ?? []).map((token) => normalizeBulkTaskTokenInput(token, 'tags')),
        ], { includeAncestors: true }) : [],
        projects: null,
        timeEstimates: timeEstimatesEnabled ? TIME_ESTIMATE_FILTER_OPTIONS : TIME_ESTIMATE_OPTIONS,
        visibility: getTaskMetadataFilterVisibility(input.tasks, {
            prioritiesEnabled: features.priorities,
            timeEstimatesEnabled,
        }),
    };
}

export type StatusListItem =
    | { type: 'section'; id: string; title: string; count: number; muted: boolean; collapsible: boolean; collapsed: boolean }
    | { type: 'task'; task: Task; groupId: string | null };

export type StatusListModel = {
    orderedTasks: Task[];
    items: StatusListItem[];
    sortBy: TaskSortBy;
    sortByLabel: string;
    sortTitle: string;

    sortOptions: { value: TaskSortBy; label: string; selected: boolean }[];
    groupBy: TaskGroupBy;
    groupByLabel: string;
    groupTitle: string;
    groupOptions: { value: TaskGroupBy; label: string; selected: boolean }[];
};

export function buildStatusListModel(input: {
    kind: StatusListKind;

    tasks: readonly Task[];

    projects: readonly Project[];
    areas: readonly Area[];
    settings: AppSettings | undefined;
    groupBy: TaskGroupBy;

    viewSortBy?: TaskSortBy;
    criteria: FilterCriteria;
    searchQuery: string;
    collapsedGroupIds: ReadonlySet<string>;
    t: Translate;
    now?: Date;

    formatDate?: DateFormatter;
    energyInUse?: boolean;
}): StatusListModel {
    const { kind, settings, t } = input;
    const energyInUse = input.energyInUse ?? hasTaskEnergyLevel(input.tasks);
    const isReference = kind === 'reference';
    const matchesReferenceSearch = createReferenceSearchPredicate(isReference ? input.searchQuery : '');
    const filterSelections = { criteria: input.criteria, searchQuery: isReference ? '' : input.searchQuery };
    const filtered = input.tasks.filter((task) => matchesReferenceSearch(task) && taskMatchesFilterSelections(task, filterSelections, { now: input.now }));
    const sortBy = kind === 'done'
        ? resolveDoneTaskSortBy(settings?.taskSortBy, input.viewSortBy, settings)
        : resolveNonDoneTaskSortBy(settings?.taskSortBy, settings, energyInUse);

    const orderedTasks = kind === 'done' && sortBy === 'default'
        ? sortDoneTasksForListView(filtered)
        : sortTasksBy(filtered, sortBy);
    const projectById = new Map(input.projects.map((project) => [project.id, project]));
    const items: StatusListItem[] = input.groupBy !== 'none'
        ? buildTaskGroupSections({
            groupBy: input.groupBy,
            tasks: orderedTasks,
            areas: [...input.areas],
            projectById,
            t,
            now: input.now,
            collapsedGroupIds: input.collapsedGroupIds,
            formatDate: input.formatDate,
        }).map((item) => (item.type === 'section'
            ? { type: 'section', id: item.id, title: item.title, count: item.count, muted: item.muted === true, collapsible: item.collapsible === true, collapsed: item.collapsed === true }
            : { type: 'task', task: item.task, groupId: item.groupId ?? null }))
        : orderedTasks.map((task) => ({ type: 'task', task, groupId: null }));
    const groupOptions: readonly TaskGroupBy[] = kind === 'done' ? DONE_LIST_GROUP_OPTIONS
        : kind === 'reference' ? REFERENCE_LIST_GROUP_OPTIONS : TASK_LIST_GROUP_OPTIONS;
    return {
        orderedTasks,
        items,
        sortBy,
        sortByLabel: getTaskSortByLabel(sortBy, t),
        sortTitle: t('sort.label'),
        sortOptions: getVisibleTaskSortOptions(kind === 'done' ? DONE_TASK_LIST_SORT_OPTIONS : TASK_LIST_SORT_OPTIONS, settings, energyInUse)
            .map((option) => ({ value: option, label: getTaskSortByLabel(option, t), selected: option === sortBy })),
        groupBy: input.groupBy,
        groupByLabel: getTaskGroupByLabel(input.groupBy, t),
        groupTitle: tFallback(t, 'list.groupBy', 'Group'),
        groupOptions: groupOptions.map((option) => ({ value: option, label: getTaskGroupByLabel(option, t), selected: option === input.groupBy })),
    };
}

export type StatusListChip = { id: string; label: string; excluded: boolean };


export function buildStatusListFilterSummary(input: {
    kind: StatusListKind | 'someday';
    chips: readonly StatusListChip[];
    activeCount: number;
    hasActive: boolean;
    includeArchivedProjects: boolean;

    settings?: AppSettings;
    t: Translate;
}): {
    chips: StatusListChip[];
    activeCount: number;
    hasActive: boolean;
    empty: { message: string; hint: string; actionLabel: string | null };
} {
    const { t } = input;
    const archived = input.kind === 'reference' && input.includeArchivedProjects;
    const chips = archived
        ? [...input.chips, { id: REFERENCE_ARCHIVED_CHIP_ID, label: t('reference.includeArchivedProjects'), excluded: false }]
        : [...input.chips];
    const text = input.kind === 'someday'
        ? { emptyText: t('someday.empty'), emptyHint: t('someday.emptyHint'), emptyActionLabel: null }
        : getStatusListScreenText(input.kind, t, input.settings);
    return {
        chips,
        activeCount: input.activeCount + (archived ? 1 : 0),
        hasActive: input.hasActive || archived,
        empty: input.hasActive
            ? {
                message: tFallback(t, 'filters.noMatch', 'No tasks match these filters.'),
                hint: chips.slice(0, 3).map((chip) => chip.label).join(', '),
                actionLabel: tFallback(t, 'filters.clear', 'Clear'),
            }
            : { message: text.emptyText || t('list.noTasks'), hint: text.emptyHint, actionLabel: text.emptyActionLabel },
    };
}


export function getTaskListHeaderText(input: {
    sortByLabel: string;

    groupByLabel?: string;
    hasActiveFilters: boolean;
    filterActiveCount: number;
    t: Translate;
}) {
    const { t } = input;
    const filters = tFallback(t, 'filters.label', 'Filters');
    const group = tFallback(t, 'list.groupBy', 'Group');
    const all = tFallback(t, 'common.all', 'All');
    const sort = t('sort.label');
    const removeFilter = tFallback(t, 'filters.remove', 'Remove filter');
    const excluded = tFallback(t, 'filters.excluded', 'Excluded');
    const groupValue = input.groupByLabel ?? all;
    return {
        filters,
        group,
        sort,
        more: tFallback(t, 'taskEdit.moreOptions', 'More options'),
        back: tFallback(t, 'common.back', 'Back'),
        close: tFallback(t, 'common.close', 'Close'),

        clear: tFallback(t, 'filters.clear', t('common.clear')),

        activeFilters: `${filters} · ${input.filterActiveCount}`,
        sortAccessibilityLabel: `${sort}: ${input.sortByLabel}`,
        groupValue,
        groupAccessibilityLabel: `${group}: ${groupValue}`,
        filtersAccessibilityLabel: `${filters}: ${input.hasActiveFilters ? input.filterActiveCount : all}`,

        chipAccessibilityLabel: (chip: { label: string; excluded?: boolean }) => (chip.excluded
            ? `${removeFilter}: ${chip.label} (${excluded})`
            : `${removeFilter}: ${chip.label}`),
    };
}


export function buildInboxScreenModel(input: { count: number; settings: AppSettings | undefined; t: Translate }): {
    title: string;

    scopeLabel: string;

    process: { label: string; accessibilityLabel: string; count: number } | null;

    mindSweep: { label: string; placement: 'accessory' | 'primary' };

    autoRecord: boolean;
} {
    const { count, t } = input;
    const process = t('inbox.processButton');
    return {
        title: getStatusListScreenText('inbox', t).title,
        scopeLabel: t('projects.allAreas'),
        process: count > 0
            ? { label: `${process} (${count > 99 ? '99+' : count})`, accessibilityLabel: `${process} (${count})`, count }
            : null,
        mindSweep: { label: t('mindSweep.launchButton'), placement: count > 0 ? 'accessory' : 'primary' },
        autoRecord: inboxCapturesAudio(input.settings),
    };
}

export const REFERENCE_ARCHIVED_CHIP_ID = 'reference:include-archived-projects';


export function isStatusListTaskReadOnly(task: Task, allProjects: readonly Project[]): boolean {
    if (!task.projectId) return false;
    const project = allProjects.find((candidate) => candidate.id === task.projectId);
    return Boolean(project?.deletedAt || project?.status === 'archived');
}
