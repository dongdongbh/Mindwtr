import { canCarryWaitingSince } from './task-status';
import type { AppData, Project, Section, Task } from './types';

export type OlderPeerEffect = 'keep' | 'not-a-conflict' | 'no-upload';
export type OlderPeerAbsence = 'undefined-or-null' | 'undefined';

export type OlderPeerField<T> = {
    field: keyof T & string;
    keepWhen: (winner: T, other: T) => boolean;
    absence?: OlderPeerAbsence;
    effects?: readonly OlderPeerEffect[];
    keepOnPurged?: true;
    removedValue?: unknown;
};

const always = (): boolean => true;

const wasStillWaiting = (winner: Task, other: Task): boolean => (
    winner.status === 'waiting'
    || winner.statusBeforeProjectArchive === 'waiting'
    || hasSamePersistedOperationIdentity(winner, other)
    || (canCarryWaitingSince(other.status, other) && (winner.rev ?? 0) === (other.rev ?? 0) + 1)
);

export const TASK_OLDER_PEER_FIELDS: readonly OlderPeerField<Task>[] = [
    { field: 'waitingSince', keepWhen: (winner, other) => canCarryWaitingSince(winner.status, winner) && wasStillWaiting(winner, other) },
    { field: 'dueReminderLeadMinutes', keepWhen: always, absence: 'undefined', effects: ['keep'], removedValue: 0 },
    { field: 'startReminderLeadMinutes', keepWhen: always, absence: 'undefined', effects: ['keep'], removedValue: 0 },
    { field: 'viewSectionIds', keepWhen: always, absence: 'undefined', effects: ['keep'], keepOnPurged: true, removedValue: {} },
];

export const hasSamePersistedOperationIdentity = (
    left: { rev?: number; revBy?: string; updatedAt: string },
    right: { rev?: number; revBy?: string; updatedAt: string },
): boolean => (
    (left.rev ?? 0) === (right.rev ?? 0)
    && (left.revBy ?? '') === (right.revBy ?? '')
    && left.updatedAt === right.updatedAt
);

export const PROJECT_OLDER_PEER_FIELDS: readonly OlderPeerField<Project>[] = [
    { field: 'repeatAfterCount', keepWhen: hasSamePersistedOperationIdentity },
    { field: 'repeatAfterUnit', keepWhen: hasSamePersistedOperationIdentity },
    { field: 'viewSectionIds', keepWhen: always, absence: 'undefined', effects: ['keep'], keepOnPurged: true, removedValue: {} },
    { field: 'calendarReference', keepWhen: always, absence: 'undefined', effects: ['keep'], removedValue: null },
    { field: 'perSectionFlow', keepWhen: always, absence: 'undefined', effects: ['keep'], removedValue: false },
];

export const SECTION_OLDER_PEER_FIELDS: readonly OlderPeerField<Section>[] = [
    {
        field: 'isSequential',
        keepWhen: (winner) => !(winner.deletedAt && !winner.projectArchivedAt),
        absence: 'undefined',
        effects: ['keep'],
        keepOnPurged: true,
        removedValue: false,
    },
];

const OLDER_PEER_FIELDS_BY_ENTITY: Readonly<Record<string, readonly OlderPeerField<never>[]>> = {
    task: TASK_OLDER_PEER_FIELDS,
    project: PROJECT_OLDER_PEER_FIELDS,
    section: SECTION_OLDER_PEER_FIELDS,
};

export const olderPeerFieldsFor = <T>(entityType: string): readonly OlderPeerField<T>[] => (
    (OLDER_PEER_FIELDS_BY_ENTITY[entityType] ?? []) as readonly OlderPeerField<T>[]
);

const isAbsent = (value: unknown): boolean => value === undefined || value === null;

const fieldOf = <T>(item: T, field: string): unknown => (item as Record<string, unknown>)[field];

const lacks = <T>(item: T, { field, absence = 'undefined-or-null' }: OlderPeerField<T>): boolean => {
    const value = fieldOf(item, field);
    return absence === 'undefined' ? value === undefined : isAbsent(value);
};

const hasEffect = <T>(row: OlderPeerField<T>, effect: OlderPeerEffect): boolean => (
    row.effects === undefined || row.effects.includes(effect)
);

export const keepOlderPeerFields = <T>(
    fields: readonly OlderPeerField<T>[],
    winner: T,
    other: T,
): T => {
    const purged = Boolean(fieldOf(winner, 'purgedAt'));
    let kept = winner;
    for (const row of fields) {
        if (!hasEffect(row, 'keep') || (purged && !row.keepOnPurged)) continue;
        if (!lacks(kept, row) || lacks(other, row) || !row.keepWhen(kept, other)) continue;
        kept = { ...kept, [row.field]: fieldOf(other, row.field) };
    }
    return kept;
};

export const markOlderPeerFieldsRemoved = <T>(
    fields: readonly OlderPeerField<T>[],
    item: T,
    previous: T | undefined,
): T => {
    if (!previous) return item;
    let marked = item;
    for (const row of fields) {
        if (row.removedValue === undefined || !lacks(item, row) || lacks(previous, row)) continue;
        marked = { ...marked, [row.field]: row.removedValue };
    }
    return marked;
};

export const keepsUnsetViewSections = <T>(before: T, after: T): boolean => (
    Object.prototype.hasOwnProperty.call(before, 'viewSectionIds')
    && fieldOf(before, 'viewSectionIds') === undefined
    && fieldOf(after, 'viewSectionIds') !== undefined
);

export const differsOnlyByOlderPeerFields = <T>(
    fields: readonly OlderPeerField<T>[],
    left: T,
    right: T,
    signatureOf: (item: T) => string,
): boolean => {
    let leftWithout = left;
    let rightWithout = right;
    let dropped = false;
    for (const row of fields) {
        if (!hasEffect(row, 'not-a-conflict')) continue;
        const leftAbsent = lacks(left, row);
        if (leftAbsent === lacks(right, row)) continue;
        const [lacking, having] = leftAbsent ? [left, right] : [right, left];
        if (!row.keepWhen(lacking, having)) return false;
        leftWithout = { ...leftWithout, [row.field]: undefined };
        rightWithout = { ...rightWithout, [row.field]: undefined };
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
        for (const row of fields) {
            if (!hasEffect(row, 'no-upload') || lacks(item, row) || !lacks(remoteItem, row)) continue;
            without = without ?? { ...item };
            delete (without as Record<string, unknown>)[row.field];
        }
        if (!without) return item;
        dropped += 1;
        return without;
    });
    return { items: dropped > 0 ? adjusted : items, dropped };
};

type SettingsPath = readonly ['gtd' | 'features', string];

export type OlderPeerSettingsField = {
    path: SettingsPath;
    onlyValue?: unknown;
    olderWriterLacks?: SettingsPath;
};

export const SETTINGS_OLDER_PEER_FIELDS: readonly OlderPeerSettingsField[] = [
    { path: ['gtd', 'focusSortBy'] },
    { path: ['features', 'matrix'] },
    { path: ['gtd', 'focusGroupBy'], onlyValue: 'matrix', olderWriterLacks: ['features', 'matrix'] },
];

const settingAt = (settings: AppData['settings'] | undefined, [group, field]: SettingsPath): unknown => (
    fieldOf(settings?.[group] ?? {}, field)
);

const withoutSettingsRemoteLacks = (
    settings: AppData['settings'],
    remoteSettings: AppData['settings'] | undefined,
): { settings: AppData['settings']; dropped: number } => {
    let adjusted: AppData['settings'] | undefined;
    let dropped = 0;
    for (const { path, onlyValue, olderWriterLacks } of SETTINGS_OLDER_PEER_FIELDS) {
        const value = settingAt(settings, path);
        if (isAbsent(value) || (onlyValue !== undefined && value !== onlyValue)) continue;
        if (!isAbsent(settingAt(remoteSettings, olderWriterLacks ?? path))) continue;
        const [group, field] = path;
        adjusted = adjusted ?? { ...settings };
        const groupValue: Record<string, unknown> = { ...adjusted[group] };
        const remoteValue = settingAt(remoteSettings, path);
        if (isAbsent(remoteValue)) delete groupValue[field];
        else groupValue[field] = remoteValue;
        (adjusted as Record<string, unknown>)[group] = groupValue;
        dropped += 1;
    }
    return { settings: adjusted ?? settings, dropped };
};

export type OlderPeerRemoteForm<T extends AppData> = {
    document: T;
    taskFields: number;
    projectFields: number;
    settingsFields: number;
};

export const toOlderPeerRemoteForm = <T extends AppData>(
    document: T,
    remote: AppData | null | undefined,
): OlderPeerRemoteForm<T> => {
    if (!remote) return { document, taskFields: 0, projectFields: 0, settingsFields: 0 };
    const tasks = withoutFieldsRemoteLacks(TASK_OLDER_PEER_FIELDS, document.tasks, remote.tasks);
    const projects = withoutFieldsRemoteLacks(PROJECT_OLDER_PEER_FIELDS, document.projects, remote.projects);
    const settings = withoutSettingsRemoteLacks(document.settings, remote.settings);
    if (tasks.dropped === 0 && projects.dropped === 0 && settings.dropped === 0) {
        return { document, taskFields: 0, projectFields: 0, settingsFields: 0 };
    }
    return {
        document: { ...document, tasks: tasks.items, projects: projects.items, settings: settings.settings },
        taskFields: tasks.dropped,
        projectFields: projects.dropped,
        settingsFields: settings.dropped,
    };
};
