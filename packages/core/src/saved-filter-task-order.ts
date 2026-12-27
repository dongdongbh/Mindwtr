import type { SavedFilter, Task } from './types';

export const SAVED_FILTER_TASK_ORDER_LIMIT = 500;
export const SAVED_FILTER_TASK_ORDER_VIEW = 'taskOrder';

const ORDER_ID_PREFIX = 'task-order:';
const TASK_KEY_LENGTH_LIMIT = 500;

export type SavedFilterTaskOrderRecord = Omit<SavedFilter, 'view'> & {
    view: typeof SAVED_FILTER_TASK_ORDER_VIEW;
    active: boolean;
    taskKeys: string[];
};

const isRecord = (value: unknown): value is Record<string, unknown> => (
    typeof value === 'object' && value !== null && !Array.isArray(value)
);

export const getSavedFilterTaskOrderId = (filterId: string): string => `${ORDER_ID_PREFIX}${filterId}`;

export const isSavedFilterTaskOrderId = (id: string): boolean => id.startsWith(ORDER_ID_PREFIX);

export const findSavedFilterTaskOrder = (savedFilters: unknown, filterId: string): Record<string, unknown> | null => {
    if (!Array.isArray(savedFilters)) return null;
    const orderId = getSavedFilterTaskOrderId(filterId);
    return savedFilters.find((entry) => isRecord(entry) && entry.id === orderId) ?? null;
};

export const readStoredTaskKeys = (record: Record<string, unknown> | null): string[] => {
    if (!record || !Array.isArray(record.taskKeys)) return [];
    const keys = new Set<string>();
    for (const key of record.taskKeys) {
        if (typeof key === 'string' && key && key.length <= TASK_KEY_LENGTH_LIMIT) keys.add(key);
        if (keys.size === SAVED_FILTER_TASK_ORDER_LIMIT) break;
    }
    return [...keys];
};

export const isActiveTaskOrder = (record: Record<string, unknown> | null): boolean => (
    record !== null && record.active === true && !record.deletedAt
);

export const getActiveSavedFilterTaskOrder = (savedFilters: unknown, filterId: string | null | undefined): string[] | null => {
    if (!filterId) return null;
    const record = findSavedFilterTaskOrder(savedFilters, filterId);
    return isActiveTaskOrder(record) ? readStoredTaskKeys(record) : null;
};

export const getTaskSeriesKey = (task: Pick<Task, 'id' | 'recurrence'>): string => {
    const seriesId = isRecord(task.recurrence) ? task.recurrence.seriesId : undefined;
    return typeof seriesId === 'string' && seriesId.trim() ? seriesId.trim() : task.id;
};

export const resolveStoredTaskKey = (task: Pick<Task, 'id' | 'recurrence'>, stored: { has: (key: string) => boolean }): string | null => {
    if (stored.has(task.id)) return task.id;
    const seriesKey = getTaskSeriesKey(task);
    return stored.has(seriesKey) ? seriesKey : null;
};

export const sortTasksBySavedFilterOrder = <T extends Task>(tasks: readonly T[], taskKeys: readonly string[]): T[] => {
    const places = new Map(taskKeys.map((key, index) => [key, index]));
    return tasks
        .map((task) => {
            const key = resolveStoredTaskKey(task, places);
            return {
                task,
                place: key === null ? taskKeys.length : places.get(key)!,
                created: Date.parse(task.createdAt) || 0,
            };
        })
        .sort((left, right) => (
            left.place - right.place
            || left.created - right.created
            || (left.task.id < right.task.id ? -1 : left.task.id > right.task.id ? 1 : 0)
        ))
        .map(({ task }) => task);
};

const latestTime = (...values: unknown[]): string => {
    const times = values.filter((value): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value)));
    return times.reduce((latest, value) => (Date.parse(value) > Date.parse(latest) ? value : latest), times[0] ?? '');
};

export const deleteTaskOrdersOfDeletedFilters = (savedFilters: SavedFilter[]): SavedFilter[] => {
    const deletedAtByOrderId = new Map<string, string>();
    for (const filter of savedFilters) {
        if (typeof filter.deletedAt === 'string' && filter.deletedAt && !isSavedFilterTaskOrderId(filter.id)) {
            deletedAtByOrderId.set(getSavedFilterTaskOrderId(filter.id), filter.deletedAt);
        }
    }
    if (!savedFilters.some((filter) => !filter.deletedAt && deletedAtByOrderId.has(filter.id))) return savedFilters;
    return savedFilters.map((filter) => {
        const filterDeletedAt = deletedAtByOrderId.get(filter.id);
        if (filter.deletedAt || !filterDeletedAt) return filter;
        const deletedAt = latestTime(filterDeletedAt, filter.updatedAt) || filterDeletedAt;
        return { ...filter, updatedAt: deletedAt, deletedAt };
    });
};
