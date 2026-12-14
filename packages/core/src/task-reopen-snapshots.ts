import { isObjectRecord } from './sync-normalization';
import { isTaskFinished } from './task-status';
import type { Task, TaskStatus } from './types';

export type TaskReopenSnapshot = {
    completedAt: string;
    status: TaskStatus;
    isFocusedToday: boolean;
    focusOrder?: number;
};

export type TaskReopenSnapshotStorage = {
    read: () => string | null;
    write: (value: string) => void;
};

export const TASK_REOPEN_SNAPSHOT_LIMIT = 200;
export const TASK_REOPEN_FALLBACK_STATUS: TaskStatus = 'next';
const OPEN_STATUSES: readonly TaskStatus[] = ['inbox', 'next', 'waiting', 'someday'];

let snapshots = new Map<string, TaskReopenSnapshot>();
let storage: TaskReopenSnapshotStorage | null = null;

const readSnapshot = (value: unknown): TaskReopenSnapshot | null => {
    if (!isObjectRecord(value) || typeof value.completedAt !== 'string'
        || !OPEN_STATUSES.includes(value.status as TaskStatus) || typeof value.isFocusedToday !== 'boolean'
        || (value.focusOrder !== undefined && !Number.isFinite(value.focusOrder))) return null;
    return {
        completedAt: value.completedAt,
        status: value.status as TaskStatus,
        isFocusedToday: value.isFocusedToday,
        ...(value.focusOrder !== undefined ? { focusOrder: value.focusOrder as number } : {}),
    };
};

const readStored = (raw: string | null): Map<string, TaskReopenSnapshot> => {
    const restored = new Map<string, TaskReopenSnapshot>();
    try {
        const parsed: unknown = raw ? JSON.parse(raw) : [];
        if (!Array.isArray(parsed)) return restored;
        for (const entry of parsed.slice(-TASK_REOPEN_SNAPSHOT_LIMIT)) {
            const snapshot = Array.isArray(entry) && typeof entry[0] === 'string' ? readSnapshot(entry[1]) : null;
            if (snapshot) restored.set(entry[0], snapshot);
        }
    } catch {
        return restored;
    }
    return restored;
};

const persist = () => {
    try {
        storage?.write(JSON.stringify([...snapshots]));
    } catch {
        return;
    }
};

export function configureTaskReopenSnapshotStorage(next: TaskReopenSnapshotStorage | null): void {
    storage = next;
    let raw: string | null = null;
    try {
        raw = next?.read() ?? null;
    } catch {
        raw = null;
    }
    snapshots = readStored(raw);
}

export function recordTaskCompletions(before: ReadonlyMap<string, Task>, after: readonly Task[]): void {
    let changed = false;
    for (const task of after) {
        const previous = before.get(task.id);
        if (!previous || previous === task || task.status !== 'done' || !task.completedAt
            || isTaskFinished(previous.status) || !OPEN_STATUSES.includes(previous.status)) continue;
        snapshots.delete(task.id);
        snapshots.set(task.id, {
            completedAt: task.completedAt,
            status: previous.status,
            isFocusedToday: previous.isFocusedToday === true,
            ...(previous.focusOrder !== undefined ? { focusOrder: previous.focusOrder } : {}),
        });
        changed = true;
    }
    if (!changed) return;
    for (const id of snapshots.keys()) {
        if (snapshots.size <= TASK_REOPEN_SNAPSHOT_LIMIT) break;
        snapshots.delete(id);
    }
    persist();
}

export function takeTaskReopenSnapshot(task: Task): TaskReopenSnapshot | null {
    const snapshot = snapshots.get(task.id);
    if (!snapshot) return null;
    snapshots.delete(task.id);
    persist();
    return task.status === 'done' && snapshot.completedAt === task.completedAt ? snapshot : null;
}

export function peekTaskReopenSnapshot(task: Task): TaskReopenSnapshot | null {
    const snapshot = snapshots.get(task.id);
    return snapshot && task.status === 'done' && snapshot.completedAt === task.completedAt ? snapshot : null;
}
