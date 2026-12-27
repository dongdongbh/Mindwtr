import { latestChangeTimeOf } from './sync-revision';

type JournalRow = { id: string; rev?: number; updatedAt: string; deletedAt?: string; purgedAt?: string };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const isJournalRow = (value: Record<string, unknown>): value is JournalRow => (
    typeof value.id === 'string' && typeof value.updatedAt === 'string'
);

const collectRows = (value: unknown, rowsById: Map<string, JournalRow[]>): void => {
    if (!isRecord(value)) return;
    if (isJournalRow(value)) rowsById.set(value.id, [...(rowsById.get(value.id) ?? []), value]);
    for (const entry of Object.values(value)) collectRows(entry, rowsById);
};

const holdsChangeOlderThanItsRow = (journal: unknown): boolean => {
    const rowsById = new Map<string, JournalRow[]>();
    collectRows(journal, rowsById);
    return [...rowsById.values()].some((rows) => rows.some((before) => rows.some((after) => (
        (after.rev ?? 0) > (before.rev ?? 0)
        && latestChangeTimeOf(after) < latestChangeTimeOf(before)
    ))));
};

export const isSavedJournalMethod = (method: string): boolean => /Validate|(Commit(V2)?|Recover|Outcome)$|^validate/.test(method);

export const journalHasPlainChangeTimes = (args: readonly unknown[]): boolean => (
    args.some((argument) => {
        if (typeof argument !== 'string' || !argument.includes('"updatedAt"')) return false;
        try { return holdsChangeOlderThanItsRow(JSON.parse(argument)); } catch { return false; }
    })
);
