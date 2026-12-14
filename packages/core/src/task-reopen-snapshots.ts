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

export type TaskReopen = { before: Task; snapshot: TaskReopenSnapshot | null; starred: boolean };

let snapshots = new Map<string, TaskReopenSnapshot>();
let storage: TaskReopenSnapshotStorage | null = null;
let tracking = false;
let untrackedWrites = 0;
const claimedReopens = new Set<string>();
let finishReopens: ((reopens: TaskReopen[]) => void) | null = null;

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
    tracking = true;
    storage = next;
    let raw: string | null = null;
    try {
        raw = next?.read() ?? null;
    } catch {
        raw = null;
    }
    snapshots = readStored(raw);
}

export function disableTaskReopenTracking(): void {
    tracking = false;
    storage = null;
    snapshots = new Map();
    claimedReopens.clear();
}

export function withUntrackedTaskWrites<T>(write: () => T): T {
    untrackedWrites += 1;
    let result: T;
    try {
        result = write();
    } catch (error) {
        untrackedWrites -= 1;
        throw error;
    }
    if (result instanceof Promise) return result.finally(() => { untrackedWrites -= 1; }) as T;
    untrackedWrites -= 1;
    return result;
}

export function claimTaskReopen(taskId: string): void {
    claimedReopens.add(taskId);
}

export function releaseTaskReopenClaim(taskId: string): void {
    claimedReopens.delete(taskId);
}

export function setTaskReopenFinisher(finish: (reopens: TaskReopen[]) => void): void {
    finishReopens = finish;
}

export function trackTaskTransitions(before: ReadonlyMap<string, Task>, after: readonly Task[]): void {
    if (!tracking || untrackedWrites > 0) return;
    recordTaskCompletions(before, after);
    const reopened: TaskReopen[] = [];
    for (const task of after) {
        const previous = before.get(task.id);
        if (!previous || previous === task || previous.status !== 'done' || !OPEN_STATUSES.includes(task.status)) continue;
        if (claimedReopens.delete(task.id)) continue;
        reopened.push({ before: previous, snapshot: takeTaskReopenSnapshot(previous), starred: task.isFocusedToday === true });
    }
    if (reopened.length > 0) finishReopens?.(reopened);
}

function recordTaskCompletions(before: ReadonlyMap<string, Task>, after: readonly Task[]): void {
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
