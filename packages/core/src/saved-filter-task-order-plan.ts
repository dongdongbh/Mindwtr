import { mergeFocusReorderIds } from './focus-controls';
import { normalizeSavedFilters } from './saved-filters';
import {
    SAVED_FILTER_TASK_ORDER_LIMIT,
    SAVED_FILTER_TASK_ORDER_VIEW,
    findSavedFilterTaskOrder,
    getSavedFilterTaskOrderId,
    getTaskSeriesKey,
    isActiveTaskOrder,
    readStoredTaskKeys,
    resolveStoredTaskKey,
    sortTasksBySavedFilterOrder,
    type SavedFilterTaskOrderRecord,
} from './saved-filter-task-order';
import { isTaskFinished } from './task-status';
import type { SavedFilter, Task } from './types';

export type SavedFilterTaskOrderChange =
    | { type: 'activate' }
    | { type: 'deactivate' }
    | { type: 'move'; orderedIds: readonly string[] };

export type SavedFilterTaskOrderPlan = { savedFilters: SavedFilter[]; record: SavedFilterTaskOrderRecord };

const taskKeysToWrite = (tasks: readonly Task[]): Map<string, string> => {
    const holderBySeries = new Map<string, string>();
    for (const task of tasks) {
        const series = getTaskSeriesKey(task);
        if (!holderBySeries.has(series) || task.id === series) holderBySeries.set(series, task.id);
    }
    return new Map(tasks.map((task) => {
        const series = getTaskSeriesKey(task);
        return [task.id, holderBySeries.get(series) === task.id ? series : task.id];
    }));
};

const withoutDeletedTasks = (keys: readonly string[], allTasks: readonly Task[]): string[] => {
    const known = new Set<string>();
    const live = new Set<string>();
    for (const task of allTasks) {
        for (const key of [task.id, getTaskSeriesKey(task)]) {
            known.add(key);
            if (!task.deletedAt && !task.purgedAt) live.add(key);
        }
    }
    return keys.filter((key) => live.has(key) || !known.has(key));
};

const UNFINISHED = Number.POSITIVE_INFINITY;

const withinLimit = (keys: string[], shownKeys: ReadonlySet<string>, allTasks: readonly Task[]): string[] => {
    if (keys.length <= SAVED_FILTER_TASK_ORDER_LIMIT) return keys;
    const lastUse = new Map<string, number>();
    for (const task of allTasks) {
        const used = isTaskFinished(task.status) ? Date.parse(task.completedAt ?? task.cancelledAt ?? task.updatedAt) || 0 : UNFINISHED;
        for (const key of [task.id, getTaskSeriesKey(task)]) lastUse.set(key, Math.max(used, lastUse.get(key) ?? 0));
    }
    const kept = new Set(keys
        .map((key, index) => ({ key, index, shown: shownKeys.has(key) ? 1 : 0, used: lastUse.get(key) ?? -1 }))
        .sort((left, right) => (
            right.shown - left.shown
            || (left.used === right.used ? 0 : right.used > left.used ? 1 : -1)
            || left.index - right.index
        ))
        .slice(0, SAVED_FILTER_TASK_ORDER_LIMIT)
        .map(({ key }) => key));
    return keys.filter((key) => kept.has(key));
};

const moveTaskKeys = (
    storedKeys: readonly string[],
    shownTasks: readonly Task[],
    allTasks: readonly Task[],
    orderedIds: readonly string[],
): string[] => {
    const before = sortTasksBySavedFilterOrder(shownTasks, storedKeys);
    const taskById = new Map(before.map((task) => [task.id, task]));
    const after = mergeFocusReorderIds(before.map((task) => task.id), orderedIds).map((id) => taskById.get(id)!);
    const writtenKeys = taskKeysToWrite(after);
    const shownKeys = new Set(writtenKeys.values());

    const stored = new Set(storedKeys);
    const shownCountByStoredKey = new Map<string, number>();
    let newTaskCount = 0;
    for (const task of before) {
        const key = resolveStoredTaskKey(task, stored);
        if (key === null) newTaskCount += 1;
        else shownCountByStoredKey.set(key, (shownCountByStoredKey.get(key) ?? 0) + 1);
    }

    const next = after.map((task) => writtenKeys.get(task.id)!);
    let taken = 0;
    const take = (count: number) => next.slice(taken, taken += count);
    const keys = storedKeys.flatMap((key) => {
        const count = shownCountByStoredKey.get(key);
        if (count) return take(count);
        return shownKeys.has(key) ? [] : [key];
    });
    keys.push(...take(newTaskCount));
    return withinLimit(withoutDeletedTasks(keys, allTasks), shownKeys, allTasks);
};

const firstTaskKeys = (shownTasks: readonly Task[]): string[] => (
    [...new Set(taskKeysToWrite(shownTasks).values())].slice(0, SAVED_FILTER_TASK_ORDER_LIMIT)
);

export function planSavedFilterTaskOrder(input: {
    savedFilters: SavedFilter[] | undefined;
    filterId: string;
    change: SavedFilterTaskOrderChange;
    shownTasks: readonly Task[];
    allTasks: readonly Task[];
    nowIso: string;
}): SavedFilterTaskOrderPlan | null {
    const savedFilters = input.savedFilters ?? [];
    const filter = normalizeSavedFilters(savedFilters).find(({ id, deletedAt }) => id === input.filterId && !deletedAt);
    if (!filter) return null;
    const stored = findSavedFilterTaskOrder(savedFilters, filter.id);
    const wasActive = isActiveTaskOrder(stored);
    const storedKeys = readStoredTaskKeys(stored);
    const shownTasks = [...new Map(input.shownTasks.map((task) => [task.id, task])).values()];
    if (wasActive === (input.change.type === 'activate')) return null;

    let taskKeys = storedKeys;
    if (input.change.type === 'activate' && storedKeys.length === 0) taskKeys = firstTaskKeys(shownTasks);
    if (input.change.type === 'move') {
        taskKeys = moveTaskKeys(storedKeys, shownTasks, input.allTasks, input.change.orderedIds);
        if (taskKeys.length === storedKeys.length && taskKeys.every((key, index) => key === storedKeys[index])) return null;
    }

    const { deletedAt: _deletedAt, ...kept } = stored ?? {};
    const id = getSavedFilterTaskOrderId(filter.id);
    const record = {
        ...kept,
        id,
        name: `${filter.name} (order)`,
        view: SAVED_FILTER_TASK_ORDER_VIEW,
        criteria: {},
        active: input.change.type !== 'deactivate',
        taskKeys,
        createdAt: typeof stored?.createdAt === 'string' && stored.createdAt ? stored.createdAt : input.nowIso,
        updatedAt: input.nowIso,
    } satisfies SavedFilterTaskOrderRecord;
    const entry = record as unknown as SavedFilter;
    return {
        record,
        savedFilters: stored
            ? savedFilters.map((current) => (current?.id === id ? entry : current))
            : [...savedFilters, entry],
    };
}
