import { getWeekStartsOnIndex, safeParseDueDate } from './date';
import { matchesHierarchicalToken } from './hierarchy-utils';
import { normalizeSearchText, parseSearchQuery, searchAll, splitSearchQueryClauses } from './search';
import { SEARCH_RESULT_LIMIT, type SearchProjectResult, type SearchResults, type SearchTaskResult } from './storage';
import { shouldShowTaskForStart } from './task-utils';
import { isTaskCompleted } from './task-status';
import { isProjectCancelled } from './project-status';
import type { Project, Task, TaskStatus } from './types';

export type GlobalSearchScope = 'all' | 'projects' | 'tasks' | 'project_tasks';
export type DuePreset = 'any' | 'none' | 'overdue' | 'today' | 'tomorrow' | 'this_week' | 'next_week';

export type GlobalSearchFilterPresentation = {
    sections: {
        status: string;
        scope: string;
        area: string;
        due: string;
        tokens: string;
    };
    scope: Record<GlobalSearchScope, string>;
    due: Record<DuePreset, string>;
    clear: string;
};


export function getGlobalSearchFilterPresentation(
    t: (key: string) => string,
): GlobalSearchFilterPresentation {
    const translated = (key: string, fallback: string) => {
        const value = t(key);
        return value && value !== key ? value : fallback;
    };
    const scope = {
        all: translated('search.scope.all', 'All'),
        projects: translated('search.scope.projects', 'Projects only'),
        tasks: translated('search.scope.tasks', 'Tasks only'),
        project_tasks: translated('search.scope.projectTasks', 'Tasks in projects'),
    } satisfies Record<GlobalSearchScope, string>;
    const due = {
        any: translated('search.due.any', 'Any'),
        overdue: translated('search.due.overdue', 'Overdue'),
        today: translated('search.due.today', 'Today'),
        tomorrow: translated('search.due.tomorrow', 'Tomorrow'),
        this_week: translated('search.due.thisWeek', 'This week'),
        next_week: translated('search.due.nextWeek', 'Next week'),
        none: translated('search.due.none', 'No due date'),
    } satisfies Record<DuePreset, string>;

    return {
        sections: {
            status: translated('taskEdit.statusLabel', 'Status'),
            scope: translated('search.scope.label', 'Scope'),
            area: translated('taskEdit.areaLabel', 'Area'),
            due: translated('search.due.label', 'Due date'),
            tokens: translated('filters.contexts', 'Contexts & tags'),
        },
        scope,
        due,
        clear: translated('filters.clear', 'Clear'),
    };
}

export type ComputeGlobalSearchResultsInput = {
    query: string;
    tasks: Task[];
    projects: Project[];
    areas: Array<{ id: string }>;
    includeCompleted: boolean;
    includeReference: boolean;
    hideFutureTasks: boolean;
    selectedStatuses: TaskStatus[];
    selectedArea: string;
    selectedTokens: string[];
    locationQuery?: string;
    duePreset: DuePreset;
    scope: GlobalSearchScope;

    weekStart?: string | null;
    ftsResults?: SearchResults | null;


    ftsQuery?: string | null;

    limit?: number;
};

const buildDueMatcher = (duePreset: DuePreset, weekStart: number) => {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const startOfTomorrow = new Date(startOfToday);
    startOfTomorrow.setDate(startOfToday.getDate() + 1);
    const endOfTomorrow = new Date(startOfToday);
    endOfTomorrow.setDate(startOfToday.getDate() + 2);
    const startOfWeek = new Date(startOfToday);
    const weekday = startOfWeek.getDay();
    const diffToWeekStart = (weekday - weekStart + 7) % 7;
    startOfWeek.setDate(startOfWeek.getDate() - diffToWeekStart);
    const endOfWeek = new Date(startOfWeek);
    endOfWeek.setDate(endOfWeek.getDate() + 7);
    const nextWeekStart = new Date(endOfWeek);
    const nextWeekEnd = new Date(nextWeekStart);
    nextWeekEnd.setDate(nextWeekStart.getDate() + 7);

    return (task: SearchTaskResult) => {
        if (duePreset === 'any') return true;
        if (duePreset === 'none') return !task.dueDate;
        if (!task.dueDate) return false;
        const due = safeParseDueDate(task.dueDate);
        if (!due) return false;
        if (duePreset === 'overdue') return due < startOfToday;
        if (duePreset === 'today') return due >= startOfToday && due < startOfTomorrow;
        if (duePreset === 'tomorrow') return due >= startOfTomorrow && due < endOfTomorrow;
        if (duePreset === 'this_week') return due >= startOfWeek && due < endOfWeek;
        if (duePreset === 'next_week') return due >= nextWeekStart && due < nextWeekEnd;
        return true;
    };
};

const hasPositiveTaskIdLookup = (query: string) => {
    const ast = parseSearchQuery(query);
    return ast.clauses.some((clause) =>
        clause.terms.some((term) => term.field === 'id' && !term.negated && term.value.trim().length > 0)
    );
};


const mergeSearchResults = (ftsResults: SearchResults, fallbackResults: SearchResults): SearchResults => {
    const seenTaskIds = new Set(ftsResults.tasks.map((task) => task.id));
    const seenProjectIds = new Set(ftsResults.projects.map((project) => project.id));
    const limited = ftsResults.limited === true || fallbackResults.limited === true;
    const limit = ftsResults.limit ?? fallbackResults.limit;
    return {
        tasks: [...ftsResults.tasks, ...fallbackResults.tasks.filter((task) => !seenTaskIds.has(task.id))],
        projects: [
            ...ftsResults.projects,
            ...fallbackResults.projects.filter((project) => !seenProjectIds.has(project.id)),
        ],
        limited: limited || undefined,
        limit: limited ? limit : undefined,
    };
};


const rehydrateSearchResults = (
    ftsResults: SearchResults,
    tasks: Task[],
    projectById: ReadonlyMap<string, Project>,
): SearchResults => {
    const taskById = new Map(tasks.map((task) => [task.id, task]));
    const currentTasks: SearchTaskResult[] = [];
    for (const cachedTask of ftsResults.tasks) {
        const currentTask = taskById.get(cachedTask.id);
        if (!currentTask) {
            currentTasks.push(cachedTask);
        } else if (!currentTask.deletedAt) {
            currentTasks.push(currentTask);
        }
    }

    const currentProjects: SearchProjectResult[] = [];
    for (const cachedProject of ftsResults.projects) {
        const currentProject = projectById.get(cachedProject.id);
        if (!currentProject) {
            currentProjects.push(cachedProject);
        } else if (!currentProject.deletedAt) {
            currentProjects.push(currentProject);
        }
    }

    return {
        tasks: currentTasks,
        projects: currentProjects,
        limited: ftsResults.limited,
        limit: ftsResults.limit,
    };
};


export const computeGlobalSearchResults = ({
    query,
    tasks,
    projects,
    areas,
    includeCompleted,
    includeReference,
    hideFutureTasks,
    selectedStatuses,
    selectedArea,
    selectedTokens,
    locationQuery = '',
    duePreset,
    scope,
    weekStart,
    ftsResults,
    ftsQuery,
    limit = 50,
}: ComputeGlobalSearchResultsInput) => {
    const trimmedQuery = query.trim();
    const hasTaskOnlyFilters = (
        selectedStatuses.length > 0
        || selectedTokens.length > 0
        || locationQuery.trim().length > 0
        || duePreset !== 'any'
        || !includeReference
        || hideFutureTasks
    );
    const hasActiveFilters = (
        hasTaskOnlyFilters
        || selectedArea !== 'all'
        || scope !== 'all'
        || includeCompleted
    );
    const hasActiveSearch = trimmedQuery !== '' || hasActiveFilters;
    const filterOnlyResults: SearchResults = hasActiveFilters
        ? {
            tasks: tasks.filter((task) => !task.deletedAt),
            projects: hasTaskOnlyFilters
                ? []
                : projects.filter((project) => !project.deletedAt),
        }
        : { tasks: [], projects: [] };
    const fallbackResults = trimmedQuery === ''
        ? filterOnlyResults
        : searchAll(tasks, projects, trimmedQuery);
    const ftsResultsAreCurrent = ftsQuery === undefined || ftsQuery === null || ftsQuery.trim() === trimmedQuery;
    const projectById = new Map(projects.map((project) => [project.id, project]));
    const effectiveResults = trimmedQuery !== ''
        && ftsResults
        && ftsResultsAreCurrent
        && (ftsResults.tasks.length + ftsResults.projects.length) > 0
        ? mergeSearchResults(rehydrateSearchResults(ftsResults, tasks, projectById), fallbackResults)
        : fallbackResults;

    const hasStatusFilter = selectedStatuses.length > 0;
    const shouldBypassDefaultStatusHiding = hasPositiveTaskIdLookup(trimmedQuery);
    const normalizedLocationQuery = normalizeSearchText(locationQuery.trim());
    const areaById = new Map(areas.map((area) => [area.id, area]));

    const matchesArea = (areaId?: string | null) => {

        const normalized = areaId && areaById.has(areaId) ? areaId : null;
        if (selectedArea === 'all') return true;
        if (selectedArea === 'none') return !normalized;
        return normalized === selectedArea;
    };

    const matchesTaskArea = (task: SearchTaskResult) => {
        const areaId = task.projectId
            ? projectById.get(task.projectId)?.areaId ?? null
            : task.areaId ?? null;
        return matchesArea(areaId);
    };

    const matchesTokens = (task: SearchTaskResult) => {
        if (selectedTokens.length === 0) return true;
        const taskTokens = [...(task.contexts || []), ...(task.tags || [])];
        return selectedTokens.every((token) =>
            taskTokens.some((taskToken) => matchesHierarchicalToken(token, taskToken))
        );
    };
    const matchesLocation = (task: SearchTaskResult) => {
        if (!normalizedLocationQuery) return true;
        return normalizeSearchText(String(task.location ?? '')).includes(normalizedLocationQuery);
    };

    const matchesDue = buildDueMatcher(duePreset, getWeekStartsOnIndex(weekStart));

    const passesNonStatusTaskFilters = (task: SearchTaskResult) => {
        if (!shouldShowTaskForStart(task, { showFutureStarts: !hideFutureTasks, granularity: 'time' })) return false;
        if (scope === 'project_tasks' && !task.projectId) return false;
        if (!matchesTaskArea(task)) return false;
        if (!matchesTokens(task)) return false;
        if (!matchesLocation(task)) return false;
        if (!matchesDue(task)) return false;
        return true;
    };

    const filteredTasks = effectiveResults.tasks.filter((task) => {
        if (hasStatusFilter) {
            if (!selectedStatuses.includes(task.status)) return false;
        } else {


            if (!shouldBypassDefaultStatusHiding && !includeCompleted && isTaskCompleted(task)) return false;
            if (!shouldBypassDefaultStatusHiding && !includeReference && task.status === 'reference') return false;
        }
        return passesNonStatusTaskFilters(task);
    });

    const filteredProjects = effectiveResults.projects.filter((project: SearchProjectResult) => {
        if (normalizedLocationQuery) return false;
        if (!includeCompleted && project.status === 'archived' && !isProjectCancelled(project)) return false;
        if (!matchesArea(project.areaId ?? null)) return false;
        return true;
    });


    const hiddenCompletedTaskCount = !hasStatusFilter
        && !includeCompleted
        && !shouldBypassDefaultStatusHiding
        && scope !== 'projects'
        ? effectiveResults.tasks.filter((task) =>
            isTaskCompleted(task) && passesNonStatusTaskFilters(task)
        ).length
        : 0;
    const hiddenArchivedProjectCount = !includeCompleted
        && scope !== 'tasks'
        && scope !== 'project_tasks'
        && !normalizedLocationQuery
        ? effectiveResults.projects.filter(
            (project) => project.status === 'archived'
                && !isProjectCancelled(project)
                && matchesArea(project.areaId ?? null)
        ).length
        : 0;

    const scopedProjects = scope === 'tasks' || scope === 'project_tasks' ? [] : filteredProjects;
    const scopedTasks = scope === 'projects' ? [] : filteredTasks;
    const totalResults = scopedProjects.length + scopedTasks.length;
    const sourceLimited = effectiveResults.limited === true;
    const sourceLimit = effectiveResults.limit ?? SEARCH_RESULT_LIMIT;
    const results = !hasActiveSearch ? [] : [
        ...scopedProjects.map((project) => ({ type: 'project' as const, item: project })),
        ...scopedTasks.map((task) => ({ type: 'task' as const, item: task })),
    ].slice(0, limit);
    const isTruncated = totalResults > results.length || sourceLimited;

    return {
        totalResults,
        totalTasks: scopedTasks.length,
        totalResultsLabel: sourceLimited ? `${sourceLimit}+` : String(totalResults),
        results,
        isTruncated,
        hasActiveSearch,
        hasActiveFilters,
        hiddenCompletedCount: hiddenCompletedTaskCount + hiddenArchivedProjectCount,
    };
};

export type SavedSearchUnsavedFilter = 'area' | 'due' | 'hideFutureTasks' | 'scope';

export type SavedSearchFilterInput = Pick<
    ComputeGlobalSearchResultsInput,
    'query' | 'includeReference' | 'hideFutureTasks' | 'selectedStatuses' | 'selectedArea'
    | 'selectedTokens' | 'locationQuery' | 'duePreset' | 'scope'
>;

const SAVED_DUE_TERMS: Partial<Record<DuePreset, string>> = {
    none: 'due:none',
    overdue: 'due:<today',
    today: 'due:today',
    tomorrow: 'due:tomorrow',
};

const quotedSearchValue = (value: string): string => `"${value.replace(/["\\]/g, '\\$&')}"`;

const quoteSearchValue = (value: string): string =>
    /[\s":\\]/.test(value) ? quotedSearchValue(value) : value;

const tokenSearchTerm = (token: string): string => {
    const prefix = token[0];
    return prefix === '@' || prefix === '#' ? `${prefix}${quoteSearchValue(token.slice(1))}` : `@${quoteSearchValue(token)}`;
};

export function buildSavedSearchQuery(input: SavedSearchFilterInput): {
    query: string;
    unsavedFilters: SavedSearchUnsavedFilter[];
} {
    const typedQuery = input.query.trim();
    const location = (input.locationQuery ?? '').trim();
    const dueTerm = SAVED_DUE_TERMS[input.duePreset];
    const sharedTerms = [
        ...input.selectedTokens.map(tokenSearchTerm),
        ...(location ? [`location:${quotedSearchValue(location)}`] : []),
        ...(dueTerm ? [dueTerm] : []),
        ...(input.scope === 'project_tasks' ? ['-project:none'] : []),
        ...(!input.includeReference && input.selectedStatuses.length === 0 ? ['-status:reference'] : []),
    ];
    const unsavedFilters: SavedSearchUnsavedFilter[] = [
        ...(input.selectedArea !== 'all' ? ['area' as const] : []),
        ...(input.duePreset !== 'any' && !dueTerm ? ['due' as const] : []),
        ...(input.hideFutureTasks ? ['hideFutureTasks' as const] : []),
        ...(input.scope === 'projects' ? ['scope' as const] : []),
    ];
    if (sharedTerms.length === 0 && input.selectedStatuses.length === 0) {
        return { query: typedQuery, unsavedFilters };
    }
    const splitClauses = splitSearchQueryClauses(typedQuery);
    const typedClauses = splitClauses.length > 0 ? splitClauses : [''];
    const statusTerms = input.selectedStatuses.length > 0
        ? input.selectedStatuses.map((status) => `status:${status}`)
        : [''];
    const clauses = typedClauses.flatMap((typedClause) => statusTerms.map((statusTerm) =>
        [typedClause, statusTerm, ...sharedTerms].filter(Boolean).join(' ')));
    return { query: clauses.join(' OR '), unsavedFilters };
}
