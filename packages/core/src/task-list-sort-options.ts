


import type { AppSettings, SortField, TaskSortBy } from './types';
import { tFallback } from './i18n';
import { resolveTaskSortByForFeatures } from './task-utils';

export const TASK_LIST_SORT_OPTIONS: readonly TaskSortBy[] = [
    'default',
    'due',
    'start',
    'review',
    'priority',
    'energy',
    'timeEstimate',
    'title',
    'created',
    'created-desc',
];

const withoutEnergy = (options: readonly TaskSortBy[]): TaskSortBy[] => options.filter((option) => option !== 'energy');


export const PROJECT_TASK_SORT_OPTIONS: readonly TaskSortBy[] = withoutEnergy(TASK_LIST_SORT_OPTIONS);


export const FOCUS_SORT_OPTIONS: readonly SortField[] = [
    'default',
    'due',
    'start',
    'priority',
    'energy',
    'created',
    'created-desc',
];


export function withManualSortOption<Sort extends SortField>(options: readonly Sort[], hasSavedFilter: boolean): readonly (Sort | 'manual')[] {
    return hasSavedFilter ? options.flatMap((option) => option === 'default' ? [option, 'manual' as const] : [option]) : options;
}


export const DONE_TASK_LIST_SORT_OPTIONS: readonly TaskSortBy[] = [
    ...withoutEnergy(TASK_LIST_SORT_OPTIONS),
    'completed',
];


export function resolveNonDoneTaskSortBy(
    stored: TaskSortBy | undefined,
    settings: AppSettings | undefined,
    energyInUse = true,
): TaskSortBy {
    return resolveTaskSortByForFeatures(!stored || stored === 'completed' ? 'default' : stored, settings, energyInUse);
}

export function resolveDoneTaskSortBy(
    stored: TaskSortBy | undefined,
    viewSortBy: TaskSortBy | undefined,
    settings: AppSettings | undefined,
): TaskSortBy {
    return resolveTaskSortByForFeatures(
        viewSortBy ?? (stored === 'completed' ? 'completed' : 'default'),
        settings,
    );
}


export function getVisibleTaskSortOptions<Sort extends SortField>(
    options: readonly Sort[],
    settings: { features?: AppSettings['features'] } | null | undefined,
    energyInUse = true,
): Sort[] {
    return options.filter((option) => resolveTaskSortByForFeatures(option, settings, energyInUse) === option);
}


export function getTaskSortByLabel(sortBy: SortField, t: (key: string) => string): string {
    if (sortBy === 'priority') return t('filters.priority');
    if (sortBy === 'energy') return tFallback(t, 'focus.group.energy', 'Energy');
    return t(`sort.${sortBy}`);
}
