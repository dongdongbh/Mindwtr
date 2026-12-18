import { canCarryWaitingSince } from './task-status';
import type { AppData, Task } from './types';

export type OlderPeerField<T> = {
    field: keyof T & string;
    keepWhen: (winner: T, other: T) => boolean;
};

export const TASK_OLDER_PEER_FIELDS: readonly OlderPeerField<Task>[] = [
    { field: 'waitingSince', keepWhen: (winner) => canCarryWaitingSince(winner.status, winner) },
];

const OLDER_PEER_FIELDS_BY_ENTITY: Readonly<Record<string, readonly OlderPeerField<never>[]>> = {
    task: TASK_OLDER_PEER_FIELDS,
};

export const olderPeerFieldsFor = <T>(entityType: string): readonly OlderPeerField<T>[] => (
    (OLDER_PEER_FIELDS_BY_ENTITY[entityType] ?? []) as readonly OlderPeerField<T>[]
);

const isAbsent = (value: unknown): boolean => value === undefined || value === null;

const fieldOf = <T>(item: T, field: string): unknown => (item as Record<string, unknown>)[field];

export const keepOlderPeerFields = <T>(
    fields: readonly OlderPeerField<T>[],
    winner: T,
    other: T,
): T => {
    if (fieldOf(winner, 'purgedAt')) return winner;
    let kept = winner;
    for (const { field, keepWhen } of fields) {
        if (!isAbsent(fieldOf(kept, field)) || isAbsent(fieldOf(other, field)) || !keepWhen(kept, other)) continue;
        kept = { ...kept, [field]: fieldOf(other, field) };
    }
    return kept;
};

export const differsOnlyByOlderPeerFields = <T>(
    fields: readonly OlderPeerField<T>[],
    left: T,
    right: T,
    signatureOf: (item: T) => string,
): boolean => {
    let leftWithout = left;
    let rightWithout = right;
    let dropped = false;
    for (const { field, keepWhen } of fields) {
        const leftAbsent = isAbsent(fieldOf(left, field));
        if (leftAbsent === isAbsent(fieldOf(right, field))) continue;
        const [lacking, having] = leftAbsent ? [left, right] : [right, left];
        if (!keepWhen(lacking, having)) return false;
        leftWithout = { ...leftWithout, [field]: undefined };
        rightWithout = { ...rightWithout, [field]: undefined };
        dropped = true;
    }
    return dropped && signatureOf(leftWithout) === signatureOf(rightWithout);
};

const withoutFieldsRemoteLacks = <T extends { id: string }>(
    fields: readonly OlderPeerField<T>[],
    items: T[],
    remoteItems: T[],
): { items: T[]; dropped: number } => {
    const remoteById = new Map(remoteItems.map((item) => [item.id, item]));
    let dropped = 0;
    const adjusted = items.map((item) => {
        const remoteItem = remoteById.get(item.id);
        if (!remoteItem) return item;
        let without: T | undefined;
        for (const { field } of fields) {
            if (isAbsent(fieldOf(item, field)) || !isAbsent(fieldOf(remoteItem, field))) continue;
            without = without ?? { ...item };
            delete (without as Record<string, unknown>)[field];
        }
        if (!without) return item;
        dropped += 1;
        return without;
    });
    return { items: dropped > 0 ? adjusted : items, dropped };
};

export type OlderPeerRemoteForm<T extends AppData> = {
    document: T;
    taskFields: number;
};

export const toOlderPeerRemoteForm = <T extends AppData>(
    document: T,
    remote: AppData | null | undefined,
): OlderPeerRemoteForm<T> => {
    if (!remote) return { document, taskFields: 0 };
    const tasks = withoutFieldsRemoteLacks(TASK_OLDER_PEER_FIELDS, document.tasks, remote.tasks);
    if (tasks.dropped === 0) return { document, taskFields: 0 };
    return { document: { ...document, tasks: tasks.items }, taskFields: tasks.dropped };
};
