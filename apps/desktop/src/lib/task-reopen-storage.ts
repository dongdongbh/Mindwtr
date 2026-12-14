import type { TaskReopenSnapshotStorage } from '@mindwtr/core';
import { getWorkspaceCache } from './workspace-cache';

export const TASK_REOPEN_STORAGE_KEY = 'mindwtr:task-reopen:v1';

export function createTaskReopenSnapshotStorage(): TaskReopenSnapshotStorage {
    return {
        read: () => getWorkspaceCache()?.getItem(TASK_REOPEN_STORAGE_KEY) ?? null,
        write: (value) => getWorkspaceCache()?.setItem(TASK_REOPEN_STORAGE_KEY, value),
    };
}
