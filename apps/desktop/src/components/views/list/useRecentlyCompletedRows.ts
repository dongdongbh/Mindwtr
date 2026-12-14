import { useState } from 'react';
import {
    advanceRecentlyCompletedRows,
    createRecentlyCompletedRows,
    useTaskStore,
    type RecentlyCompletedRows,
    type Task,
} from '@mindwtr/core';

export type RecentlyCompletedTasks = RecentlyCompletedRows<Task>;

export function useRecentlyCompletedRows(scopeKey: string, tasks: Task[]): RecentlyCompletedTasks {
    const [state, setState] = useState(() => createRecentlyCompletedRows(scopeKey, tasks));
    if (state.scopeKey === scopeKey && state.source === tasks) return state;
    const { _tasksById, settings } = useTaskStore.getState();
    const next = advanceRecentlyCompletedRows(state, {
        scopeKey,
        tasks,
        getLiveTask: (id) => _tasksById.get(id),
        deviceId: settings.deviceId,
    });
    setState(next);
    return next;
}
