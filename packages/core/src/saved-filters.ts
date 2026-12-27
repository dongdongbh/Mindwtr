import {
    addDays,
    endOfDay,
    endOfMonth,
    endOfWeek,
    isAfter,
    isBefore,
    isEqual,
    startOfDay,
    startOfMonth,
    startOfWeek,
    subDays,
    subMonths,
} from 'date-fns';

import { TIME_ESTIMATE_FILTER_OPTIONS, timeEstimateToFilterBucket, timeEstimateToMinutes } from './calendar-scheduling';
import type { BulkTaskTokenField } from './bulk-task-tokens';
import { normalizeBulkTaskTokenInput } from './bulk-task-tokens';
import { safeParseDate, safeParseDueDate } from './date';
import { matchesHierarchicalToken, normalizePrefixedToken } from './hierarchy-utils';
import { logInfo } from './logger';
import { deleteTaskOrdersOfDeletedFilters, isSavedFilterTaskOrderId } from './saved-filter-task-order';
import type {
    CompletedDatePreset,
    CompletedDateRange,
    DateRange,
    FilterCriteria,
    FilterPriority,
    FocusGroupBy,
    MultiValueFilterMatchMode,
    Project,
    SavedFilter,
    SavedFilterView,
    SortField,
    Task,
    TaskEnergyLevel,
    TaskPriority,
    TaskStatus,
    TimeEstimate,
    TimeEstimateFilterValue,
} from './types';

export const SAVED_FILTER_NO_PROJECT_ID = '__no_project__';

type ApplyFilterOptions = {
    now?: Date;
    projects?: Project[];
    tokenMatchMode?: 'any' | 'all';
    weekStartsOn?: 0 | 1 | 2 | 3 | 4 | 5 | 6;
};

const TASK_STATUS_VALUES = new Set<TaskStatus>(['inbox', 'next', 'waiting', 'someday', 'reference', 'done', 'archived']);
const FILTER_PRIORITY_VALUES = new Set<FilterPriority>(['none', 'low', 'medium', 'high', 'urgent']);
const TASK_ENERGY_VALUES = new Set<TaskEnergyLevel>(['low', 'medium', 'high']);
const TIME_ESTIMATE_VALUES = new Set<TimeEstimateFilterValue>(TIME_ESTIMATE_FILTER_OPTIONS);
const MULTI_VALUE_FILTER_MATCH_MODE_VALUES = new Set<MultiValueFilterMatchMode>(['any', 'all']);
const SAVED_FILTER_VIEW_VALUES = new Set<SavedFilterView>(['focus', 'next', 'waiting', 'someday', 'contexts', 'all']);
const FOCUS_GROUP_BY_VALUES = new Set<FocusGroupBy>(['none', 'context', 'project', 'area', 'energy', 'priority', 'person', 'tag', 'matrix']);
const SORT_FIELD_VALUES = new Set<SortField>([
    'default',
    'due',
    'start',
    'review',
    'title',
    'created',
    'created-desc',
    'priority',
    'energy',
    'timeEstimate',
    'project',
    'updated',
]);


export const isSavedFilterSortField = (value: unknown): value is SortField =>
    typeof value === 'string' && SORT_FIELD_VALUES.has(value as SortField);

const DATE_PRESET_VALUES = new Set(['today', 'this_week', 'this_month', 'overdue', 'no_date', 'next_7_days', 'overdue_next_7_days', 'next_14_days', 'next_30_days', 'upcoming']);
export const COMPLETED_DATE_PRESETS = ['today', 'yesterday', 'last_7_days', 'last_30_days', 'this_month', 'last_month'] as const satisfies readonly CompletedDatePreset[];
const COMPLETED_DATE_PRESET_VALUES = new Set<CompletedDatePreset>(COMPLETED_DATE_PRESETS);
const ISO_DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

const parseLocalIsoDateOnly = (value: string): Date | null => {
    const match = ISO_DATE_ONLY_PATTERN.exec(value);
    if (!match) return null;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const parsed = new Date(year, month - 1, day);
    if (parsed.getFullYear() !== year || parsed.getMonth() !== month - 1 || parsed.getDate() !== day) {
        return null;
    }
    return parsed;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

const normalizeStringArray = (value: unknown, options?: { lowercase?: boolean; prefix?: '@' | '#' }): string[] | undefined => {
    if (!Array.isArray(value)) return undefined;
    const seen = new Set<string>();
    const next: string[] = [];
    for (const item of value) {
        if (typeof item !== 'string') continue;
        const trimmed = item.trim();
        if (!trimmed) continue;
        const normalized = options?.prefix
            ? normalizePrefixedToken(trimmed, options.prefix)
            : options?.lowercase
                ? trimmed.toLowerCase()
                : trimmed;
        const key = normalized.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        next.push(normalized);
    }
    return next.length > 0 ? next : undefined;
};


const subtractTokens = (tokens: string[] | undefined, remove: string[] | undefined): string[] | undefined => {
    if (!tokens) return undefined;
    if (!remove || remove.length === 0) return tokens;
    const removeKeys = new Set(remove.map((token) => token.toLowerCase()));
    const next = tokens.filter((token) => !removeKeys.has(token.toLowerCase()));
    return next.length > 0 ? next : undefined;
};

const normalizeEnumArray = <T extends string>(value: unknown, allowed: Set<T>): T[] | undefined => {
    if (!Array.isArray(value)) return undefined;
    const seen = new Set<T>();
    const next: T[] = [];
    for (const item of value) {
        if (typeof item !== 'string') continue;
        if (!allowed.has(item as T)) continue;
        const normalized = item as T;
        if (seen.has(normalized)) continue;
        seen.add(normalized);
        next.push(normalized);
    }
    return next.length > 0 ? next : undefined;
};

const normalizeMultiValueFilterMatchMode = (value: unknown): MultiValueFilterMatchMode | undefined => (
    typeof value === 'string' && MULTI_VALUE_FILTER_MATCH_MODE_VALUES.has(value as MultiValueFilterMatchMode)
        ? value as MultiValueFilterMatchMode
        : undefined
);

export function normalizeDateRange(value: unknown): DateRange | undefined {
    if (!isRecord(value)) return undefined;
    if (typeof value.preset === 'string' && DATE_PRESET_VALUES.has(value.preset)) {
        return { preset: value.preset as Extract<DateRange, { preset: string }>['preset'] };
    }
    const from = typeof value.from === 'string' && value.from.trim() ? value.from.trim() : undefined;
    const to = typeof value.to === 'string' && value.to.trim() ? value.to.trim() : undefined;
    return from || to ? { from, to } : undefined;
}

export function normalizeCompletedDateRange(value: unknown): CompletedDateRange | undefined {
    if (!isRecord(value)) return undefined;
    if (typeof value.preset === 'string' && COMPLETED_DATE_PRESET_VALUES.has(value.preset as CompletedDatePreset)) {
        return { preset: value.preset as CompletedDatePreset };
    }
    const rawFrom = typeof value.from === 'string' ? value.from.trim() : undefined;
    const rawTo = typeof value.to === 'string' ? value.to.trim() : undefined;
    const from = rawFrom && parseLocalIsoDateOnly(rawFrom) ? rawFrom : undefined;
    const to = rawTo && parseLocalIsoDateOnly(rawTo) ? rawTo : undefined;
    if (!from && !to) return undefined;
    if (from && to && from > to) return undefined;
    return { ...(from ? { from } : {}), ...(to ? { to } : {}) };
}

export function taskCompletedInRange(
    task: Pick<Task, 'completedAt'>,
    range: CompletedDateRange,
    now: Date = new Date(),
): boolean {
    if (!task.completedAt) return false;
    const completedAt = safeParseDate(task.completedAt);
    if (!completedAt) return false;

    if ('preset' in range) {
        if (!COMPLETED_DATE_PRESET_VALUES.has(range.preset)) return false;
        const todayStart = startOfDay(now);
        const todayEnd = endOfDay(now);
        switch (range.preset) {
            case 'today':
                return completedAt >= todayStart && completedAt <= todayEnd;
            case 'yesterday': {
                const yesterday = subDays(now, 1);
                return completedAt >= startOfDay(yesterday) && completedAt <= endOfDay(yesterday);
            }
            case 'last_7_days':
                return completedAt >= startOfDay(subDays(now, 6)) && completedAt <= todayEnd;
            case 'last_30_days':
                return completedAt >= startOfDay(subDays(now, 29)) && completedAt <= todayEnd;
            case 'this_month':
                return completedAt >= startOfMonth(now) && completedAt <= endOfMonth(now);
            case 'last_month': {
                const previousMonth = subMonths(startOfMonth(now), 1);
                return completedAt >= startOfMonth(previousMonth) && completedAt <= endOfMonth(previousMonth);
            }
        }
    }

    const from = range.from !== undefined ? parseLocalIsoDateOnly(range.from.trim()) : null;
    const to = range.to !== undefined ? parseLocalIsoDateOnly(range.to.trim()) : null;
    if (range.from !== undefined && !from) return false;
    if (range.to !== undefined && !to) return false;
    if (!from && !to) return false;
    if (from && to && from > to) return false;
    if (from && completedAt < startOfDay(from)) return false;
    if (to && completedAt > endOfDay(to)) return false;
    return true;
}

export function normalizeFilterCriteria(value: unknown): FilterCriteria {
    if (!isRecord(value)) return {};
    const criteria: FilterCriteria = {};

    const contexts = normalizeStringArray(value.contexts, { prefix: '@' });
    const areas = normalizeStringArray(value.areas);
    const projects = normalizeStringArray(value.projects);
    const excludedProjects = normalizeStringArray(value.excludedProjects);
    const tags = normalizeStringArray(value.tags, { prefix: '#' });


    const excludedContexts = subtractTokens(normalizeStringArray(value.excludedContexts, { prefix: '@' }), contexts);
    const excludedTags = subtractTokens(normalizeStringArray(value.excludedTags, { prefix: '#' }), tags);
    const energy = normalizeEnumArray(value.energy, TASK_ENERGY_VALUES);
    const priority = normalizeEnumArray(value.priority, FILTER_PRIORITY_VALUES);
    const statuses = normalizeEnumArray(value.statuses, TASK_STATUS_VALUES);
    const assignedTo = normalizeStringArray(value.assignedTo);
    const locations = normalizeStringArray(value.locations);
    const timeEstimates = normalizeEnumArray(value.timeEstimates, TIME_ESTIMATE_VALUES);

    if (contexts) criteria.contexts = contexts;
    const contextMatchMode = normalizeMultiValueFilterMatchMode(value.contextMatchMode);
    if (contexts && contextMatchMode) criteria.contextMatchMode = contextMatchMode;
    if (excludedContexts) criteria.excludedContexts = excludedContexts;
    if (areas) criteria.areas = areas;
    if (projects) criteria.projects = projects;
    if (excludedProjects) criteria.excludedProjects = excludedProjects;
    if (tags) criteria.tags = tags;
    const tagMatchMode = normalizeMultiValueFilterMatchMode(value.tagMatchMode);
    if (tags && tagMatchMode) criteria.tagMatchMode = tagMatchMode;
    if (excludedTags) criteria.excludedTags = excludedTags;
    if (energy) criteria.energy = energy;
    if (priority) criteria.priority = priority;
    if (statuses) criteria.statuses = statuses;
    if (assignedTo) criteria.assignedTo = assignedTo;
    if (locations) criteria.locations = locations;
    if (timeEstimates) criteria.timeEstimates = timeEstimates;

    const dueDateRange = normalizeDateRange(value.dueDateRange);
    const startDateRange = normalizeDateRange(value.startDateRange);
    const anyDateRange = normalizeDateRange(value.anyDateRange);
    const completedDateRange = normalizeCompletedDateRange(value.completedDateRange);
    if (dueDateRange) criteria.dueDateRange = dueDateRange;
    if (startDateRange) criteria.startDateRange = startDateRange;
    if (anyDateRange) criteria.anyDateRange = anyDateRange;
    if (completedDateRange) criteria.completedDateRange = completedDateRange;

    if (isRecord(value.timeEstimateRange)) {
        const min = typeof value.timeEstimateRange.min === 'number' && Number.isFinite(value.timeEstimateRange.min)
            ? Math.max(0, Math.floor(value.timeEstimateRange.min))
            : undefined;
        const max = typeof value.timeEstimateRange.max === 'number' && Number.isFinite(value.timeEstimateRange.max)
            ? Math.max(0, Math.floor(value.timeEstimateRange.max))
            : undefined;
        if (min !== undefined || max !== undefined) {
            criteria.timeEstimateRange = { min, max };
        }
    }

    if (typeof value.hasDescription === 'boolean') criteria.hasDescription = value.hasDescription;
    if (typeof value.isStarred === 'boolean') criteria.isStarred = value.isStarred;
    if (value.hideLaterSteps === true) criteria.hideLaterSteps = true;

    return criteria;
}

export function hasActiveFilterCriteria(criteria: FilterCriteria | undefined): boolean {
    if (!criteria) return false;
    const normalized = normalizeFilterCriteria(criteria);
    return Boolean(
        normalized.contexts?.length
        || normalized.excludedContexts?.length
        || normalized.areas?.length
        || normalized.projects?.length
        || normalized.excludedProjects?.length
        || normalized.tags?.length
        || normalized.excludedTags?.length
        || normalized.energy?.length
        || normalized.priority?.length
        || normalized.dueDateRange
        || normalized.startDateRange
        || normalized.anyDateRange
        || normalized.completedDateRange
        || normalized.statuses?.length
        || normalized.assignedTo?.length
        || normalized.locations?.length
        || normalized.timeEstimateRange
        || normalized.timeEstimates?.length
        || normalized.hasDescription !== undefined
        || normalized.isStarred !== undefined
        || normalized.hideLaterSteps
    );
}


const matchesAnyToken = (
    selected: readonly string[] | undefined,
    actual: readonly string[] | undefined,
    field: BulkTaskTokenField
): boolean => {
    if (!selected || selected.length === 0) return true;
    const actualValues = (actual ?? []).map((token) => normalizeBulkTaskTokenInput(token, field));
    return selected.some((selectedToken) =>
        actualValues.some((actualToken) => matchesHierarchicalToken(selectedToken, actualToken))
    );
};

const matchesAllTokens = (
    selected: readonly string[] | undefined,
    actual: readonly string[] | undefined,
    field: BulkTaskTokenField
): boolean => {
    if (!selected || selected.length === 0) return true;
    const actualValues = (actual ?? []).map((token) => normalizeBulkTaskTokenInput(token, field));
    return selected.every((selectedToken) =>
        actualValues.some((actualToken) => matchesHierarchicalToken(selectedToken, actualToken))
    );
};

const matchesTokens = (
    selected: readonly string[] | undefined,
    actual: readonly string[] | undefined,
    field: BulkTaskTokenField,
    mode: ApplyFilterOptions['tokenMatchMode'] = 'any'
): boolean => (
    mode === 'all'
        ? matchesAllTokens(selected, actual, field)
        : matchesAnyToken(selected, actual, field)
);


const matchesDateRange = (
    value: string | undefined,
    range: DateRange | undefined,
    parser: (input: string | undefined) => Date | null,
    options: Required<Pick<ApplyFilterOptions, 'now' | 'weekStartsOn'>> & { includeOverdueDue?: boolean }
): boolean => {
    if (!range) return true;
    if ('preset' in range && range.preset === 'no_date') {
        return !value;
    }
    if (!value) return false;
    const date = parser(value);
    if (!date) return false;

    if ('preset' in range) {
        const todayStart = startOfDay(options.now);
        switch (range.preset) {
            case 'today': {
                const todayEnd = endOfDay(options.now);
                return (isAfter(date, todayStart) || isEqual(date, todayStart))
                    && (isBefore(date, todayEnd) || isEqual(date, todayEnd));
            }
            case 'overdue_next_7_days': {
                const end = endOfDay(addDays(options.now, 6));
                return date <= end && (date >= todayStart || (options.includeOverdueDue === true && date < options.now));
            }
            case 'next_7_days':
            case 'next_14_days':
            case 'next_30_days': {
                const days = range.preset === 'next_7_days' ? 7 : range.preset === 'next_14_days' ? 14 : 30;
                const end = endOfDay(addDays(options.now, days - 1));
                return date >= todayStart && date <= end;
            }
            case 'upcoming':
                return date >= todayStart;
            case 'this_week': {
                const start = startOfWeek(options.now, { weekStartsOn: options.weekStartsOn });
                const end = endOfWeek(options.now, { weekStartsOn: options.weekStartsOn });
                return (isAfter(date, start) || isEqual(date, start))
                    && (isBefore(date, end) || isEqual(date, end));
            }
            case 'this_month': {
                const start = startOfMonth(options.now);
                const end = endOfMonth(options.now);
                return (isAfter(date, start) || isEqual(date, start))
                    && (isBefore(date, end) || isEqual(date, end));
            }
            case 'overdue':
                return options.includeOverdueDue === true ? date < options.now : isBefore(date, todayStart);
            case 'no_date':
                return false;
            default:
                return true;
        }
    }

    const from = range.from ? safeParseDate(range.from) : null;
    const to = range.to ? safeParseDate(range.to) : null;
    if (from) {
        const fromStart = startOfDay(from);
        if (isBefore(date, fromStart) && !isEqual(date, fromStart)) return false;
    }
    if (to) {
        const toEnd = endOfDay(to);
        if (isAfter(date, toEnd) && !isEqual(date, toEnd)) return false;
    }
    return true;
};

const matchesAssignedTo = (selected: readonly string[] | undefined, assignedTo: string | undefined): boolean => {
    if (!selected || selected.length === 0) return true;
    const normalized = assignedTo?.trim().toLowerCase();
    if (!normalized) return false;
    return selected.some((item) => item.trim().toLowerCase() === normalized);
};

const matchesLocation = (selected: readonly string[] | undefined, location: string | undefined): boolean => {
    if (!selected || selected.length === 0) return true;
    const normalized = location?.trim().toLowerCase();
    if (!normalized) return false;
    return selected.some((item) => normalized.includes(item.trim().toLowerCase()));
};

const matchesPriority = (selected: readonly FilterPriority[] | undefined, priority: TaskPriority | undefined): boolean => {
    if (!selected || selected.length === 0) return true;
    return selected.some((item) => item === 'none' ? !priority : priority === item);
};

const matchesTimeEstimateRange = (
    range: FilterCriteria['timeEstimateRange'],
    estimate: TimeEstimate | undefined
): boolean => {
    if (!range) return true;
    if (!estimate) return false;
    const minutes = timeEstimateToMinutes(estimate);
    if (range.min !== undefined && minutes < range.min) return false;
    if (range.max !== undefined && minutes > range.max) return false;
    return true;
};

type PreparedFilterContext = {
    normalized: FilterCriteria;
    projectById?: Map<string, Project>;
    now: Date;
    tokenMatchMode: 'any' | 'all';
    contextMatchMode: 'any' | 'all';
    tagMatchMode: 'any' | 'all';
    weekStartsOn: 0 | 1 | 2 | 3 | 4 | 5 | 6;
};

const prepareFilterContext = (
    criteria: FilterCriteria | undefined,
    options: ApplyFilterOptions = {}
): PreparedFilterContext => {
    const normalized = normalizeFilterCriteria(criteria);
    const tokenMatchMode = options.tokenMatchMode ?? 'any';
    return {
        normalized,
        projectById: options.projects ? new Map(options.projects.map((project) => [project.id, project])) : undefined,
        now: options.now ?? new Date(),
        tokenMatchMode,
        contextMatchMode: normalized.contextMatchMode ?? tokenMatchMode,
        tagMatchMode: normalized.tagMatchMode ?? tokenMatchMode,
        weekStartsOn: options.weekStartsOn ?? 1,
    };
};

const taskMatchesPreparedFilterCriteria = (
    task: Task,
    context: PreparedFilterContext
): boolean => {
    if (task.deletedAt) return false;
    const { normalized, projectById, now, contextMatchMode, tagMatchMode, weekStartsOn } = context;

    if (normalized.statuses?.length && !normalized.statuses.includes(task.status)) return false;
    if (!matchesTokens(normalized.contexts, task.contexts, 'contexts', contextMatchMode)) return false;
    if (!matchesTokens(normalized.tags, task.tags, 'tags', tagMatchMode)) return false;


    if (normalized.excludedContexts?.length && matchesAnyToken(normalized.excludedContexts, task.contexts, 'contexts')) return false;
    if (normalized.excludedTags?.length && matchesAnyToken(normalized.excludedTags, task.tags, 'tags')) return false;

    if (normalized.areas?.length) {
        const projectAreaId = task.projectId ? projectById?.get(task.projectId)?.areaId : undefined;
        const taskAreaId = task.areaId ?? projectAreaId;
        if (!taskAreaId || !normalized.areas.includes(taskAreaId)) return false;
    }

    if (normalized.excludedProjects?.some((projectId) => (
        projectId === SAVED_FILTER_NO_PROJECT_ID ? !task.projectId : task.projectId === projectId
    ))) return false;
    if (normalized.projects?.length) {
        const matchesProject = normalized.projects.some((projectId) => (
            projectId === SAVED_FILTER_NO_PROJECT_ID ? !task.projectId : task.projectId === projectId
        ));
        if (!matchesProject) return false;
    }

    if (normalized.energy?.length && (!task.energyLevel || !normalized.energy.includes(task.energyLevel))) return false;
    if (!matchesPriority(normalized.priority, task.priority)) return false;
    if (!matchesDateRange(task.dueDate, normalized.dueDateRange, safeParseDueDate, { now, weekStartsOn, includeOverdueDue: true })) return false;
    if (!matchesDateRange(task.startTime, normalized.startDateRange, safeParseDate, { now, weekStartsOn })) return false;
    if (normalized.anyDateRange) {
        const options = { now, weekStartsOn };
        const range = normalized.anyDateRange;

        const matches = 'preset' in range && range.preset === 'no_date'
            ? !task.startTime && !task.dueDate && !task.reviewAt
            : 'preset' in range && range.preset === 'overdue'
                ? matchesDateRange(task.dueDate, range, safeParseDueDate, { ...options, includeOverdueDue: true })
                : matchesDateRange(task.startTime, range, safeParseDate, options)
                    || matchesDateRange(task.dueDate, range, safeParseDueDate, { ...options, includeOverdueDue: true })
                    || matchesDateRange(task.reviewAt, range, safeParseDate, options);
        if (!matches) return false;
    }
    if (normalized.completedDateRange && !taskCompletedInRange(task, normalized.completedDateRange, now)) {
        return false;
    }
    if (!matchesAssignedTo(normalized.assignedTo, task.assignedTo)) return false;
    if (!matchesLocation(normalized.locations, task.location)) return false;
    if (normalized.timeEstimates?.length) {
        const bucket = timeEstimateToFilterBucket(task.timeEstimate) ?? 'none';
        if (!normalized.timeEstimates.includes(bucket)) return false;
    }
    if (!matchesTimeEstimateRange(normalized.timeEstimateRange, task.timeEstimate)) return false;
    if (normalized.hasDescription !== undefined) {
        const hasDescription = Boolean(task.description?.trim());
        if (hasDescription !== normalized.hasDescription) return false;
    }
    if (normalized.isStarred !== undefined && Boolean(task.isFocusedToday) !== normalized.isStarred) return false;

    return true;
};

export function taskMatchesFilterCriteria(
    task: Task,
    criteria: FilterCriteria | undefined,
    options: ApplyFilterOptions = {}
): boolean {
    return taskMatchesPreparedFilterCriteria(task, prepareFilterContext(criteria, options));
}

export function createTaskFilterPredicate(
    criteria: FilterCriteria | undefined,
    options: ApplyFilterOptions = {}
): (task: Task) => boolean {
    const context = prepareFilterContext(criteria, options);
    return (task: Task) => taskMatchesPreparedFilterCriteria(task, context);
}


const hasNoCriteria = (context: PreparedFilterContext): boolean => (
    Object.keys(context.normalized).length === 0
);

export function applyFilter<T extends Task>(
    tasks: readonly T[],
    criteria: FilterCriteria | undefined,
    options: ApplyFilterOptions = {}
): T[] {
    const context = prepareFilterContext(criteria, options);


    if (hasNoCriteria(context)) return tasks.filter((task) => !task.deletedAt);
    return tasks.filter((task) => taskMatchesPreparedFilterCriteria(task, context));
}


export function keepSavedFilters(value: unknown): SavedFilter[] {
    if (!Array.isArray(value)) return [];
    const byId = new Map<string, SavedFilter>();
    for (const item of value) {
        if (!isRecord(item) || typeof item.id !== 'string' || !item.id.trim()) continue;
        byId.set(item.id, item as unknown as SavedFilter);
    }
    return Array.from(byId.values());
}


export function normalizeSavedFilter(value: unknown): SavedFilter | null {
    if (!isRecord(value)) return null;
    if (typeof value.id !== 'string' || !value.id.trim()) return null;
    if (typeof value.name !== 'string' || !value.name.trim()) return null;
    if (typeof value.view !== 'string' || !SAVED_FILTER_VIEW_VALUES.has(value.view as SavedFilterView)) return null;
    const view = value.view as SavedFilterView;

    const createdAt = typeof value.createdAt === 'string' ? value.createdAt : '';
    const updatedAt = typeof value.updatedAt === 'string' && value.updatedAt.trim() ? value.updatedAt : createdAt;
    const sortBy = isSavedFilterSortField(value.sortBy)
        ? value.sortBy
        : undefined;
    const sortOrder = value.sortOrder === 'asc' || value.sortOrder === 'desc' ? value.sortOrder : undefined;
    const groupBy = typeof value.groupBy === 'string' && FOCUS_GROUP_BY_VALUES.has(value.groupBy as FocusGroupBy)
        ? value.groupBy as FocusGroupBy
        : undefined;
    const icon = typeof value.icon === 'string' && value.icon.trim() ? value.icon.trim() : undefined;
    const deletedAt = typeof value.deletedAt === 'string' && value.deletedAt.trim() ? value.deletedAt.trim() : undefined;

    return {
        id: value.id,
        name: value.name.trim(),
        ...(icon ? { icon } : {}),
        view,
        criteria: normalizeFilterCriteria(value.criteria),
        ...(sortBy ? { sortBy } : {}),
        ...(sortOrder ? { sortOrder } : {}),
        ...(groupBy ? { groupBy } : {}),
        createdAt,
        updatedAt,
        ...(deletedAt ? { deletedAt } : {}),
    };
}


export function normalizeSavedFilters(value: unknown): SavedFilter[] {
    return keepSavedFilters(value).flatMap((filter) => {
        if (isSavedFilterTaskOrderId(filter.id)) return [];
        const normalized = normalizeSavedFilter(filter);
        return normalized ? [normalized] : [];
    });
}


export function markSavedFilterDeleted(
    filters: readonly SavedFilter[] | undefined,
    filterId: string,
    deletedAt: string = new Date().toISOString(),
): SavedFilter[] {
    const next = deleteTaskOrdersOfDeletedFilters((filters ?? []).map((filter) => (
        filter.id === filterId
            ? { ...filter, updatedAt: deletedAt, deletedAt }
            : filter
    )));
    logInfo('Saved filter deleted; other saved filters kept as stored', {
        scope: 'saved-filters',
        category: 'storage',
        context: { releaseCheck: 'v1.3.3/saved-filter-delete-keeps-others', count: next.length - 1 },
    });
    return next;
}
