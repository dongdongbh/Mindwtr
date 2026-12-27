import { revisionWriter } from './sync-revision';
import type { Task } from './types';

type RowTask = Pick<Task, 'id' | 'status' | 'deletedAt' | 'purgedAt' | 'revBy'>;

export type RecentlyCompletedRows<T extends RowTask> = {
    scopeKey: string;
    source: T[];
    shown: T[];
    retained: ReadonlyMap<string, T>;
};

export type RecentlyCompletedRowsInput<T extends RowTask> = {
    scopeKey: string;
    tasks: T[];
    getLiveTask: (id: string) => T | undefined;
    deviceId: string | undefined;
};

const EMPTY_RETAINED: ReadonlyMap<string, never> = new Map<string, never>();

export function createRecentlyCompletedRows<T extends RowTask>(
    scopeKey: string,
    tasks: T[],
): RecentlyCompletedRows<T> {
    return { scopeKey, source: tasks, shown: tasks, retained: EMPTY_RETAINED };
}

const isCompletedOnThisDevice = (task: RowTask | undefined, deviceId: string | undefined): task is RowTask => Boolean(
    task
    && task.status === 'done'
    && !task.deletedAt
    && !task.purgedAt
    && Boolean(deviceId)
    && revisionWriter(task.revBy) === deviceId,
);

export function advanceRecentlyCompletedRows<T extends RowTask>(
    state: RecentlyCompletedRows<T>,
    { scopeKey, tasks, getLiveTask, deviceId }: RecentlyCompletedRowsInput<T>,
): RecentlyCompletedRows<T> {
    if (scopeKey !== state.scopeKey) return createRecentlyCompletedRows(scopeKey, tasks);
    if (tasks === state.source) return state;

    const listedIds = new Set(tasks.map((task) => task.id));
    const retained = new Map<string, T>();
    for (const shownTask of state.shown) {
        if (listedIds.has(shownTask.id)) continue;
        const before = state.retained.get(shownTask.id) ?? (shownTask.status === 'done' ? undefined : shownTask);
        if (before && isCompletedOnThisDevice(getLiveTask(shownTask.id), deviceId)) {
            retained.set(shownTask.id, before);
        }
    }
    if (retained.size === 0) return { scopeKey, source: tasks, shown: tasks, retained: EMPTY_RETAINED };

    const leading: T[] = [];
    const followers = new Map<string, T[]>();
    let anchorId: string | null = null;
    for (const shownTask of state.shown) {
        if (listedIds.has(shownTask.id)) {
            anchorId = shownTask.id;
            continue;
        }
        if (!retained.has(shownTask.id)) continue;
        const live = getLiveTask(shownTask.id) as T;
        if (anchorId === null) {
            leading.push(live);
        } else {
            const rows = followers.get(anchorId);
            if (rows) rows.push(live);
            else followers.set(anchorId, [live]);
        }
    }
    const shown: T[] = [...leading];
    for (const task of tasks) {
        shown.push(task);
        const rows = followers.get(task.id);
        if (rows) shown.push(...rows);
    }
    return { scopeKey, source: tasks, shown, retained };
}
