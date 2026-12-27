import { textRevisionOf, withCarriedRevision } from './sync-revision';

type MergeableRow = {
    updatedAt: string;
    deletedAt?: string;
    purgedAt?: string;
    rev?: number;
    revBy?: string;
};

type ProjectArchiveMarks = { deletedAtBeforeProjectArchive?: string; projectArchivedAt?: string };

export type MergedRowContext<T> = {
    operationTime: (row: T) => number;
    compareUpdatedTimes: (current: T, candidate: T) => number;
    carriesProjectArchiveMarks: boolean;
    mergeTimeMs: number;
};

export type MergedRow<T> = { row: T; other: T };

const laterTime = (left: string, right: string): string => (Date.parse(right) > Date.parse(left) ? right : left);

const deleteTimeOf = (row: MergeableRow): string => laterTime(row.updatedAt, row.deletedAt ?? row.updatedAt);

const atMost = (time: string, limitMs: number): string => (
    Date.parse(time) > limitMs ? new Date(limitMs).toISOString() : time
);

const mergeOntoLiveRow = <T extends MergeableRow>(live: T, loser: T, context: MergedRowContext<T>): MergedRow<T> => {
    const row = withCarriedRevision(live, loser);
    const loserIsLaterEdit = !loser.deletedAt && context.operationTime(loser) > context.operationTime(live);
    return {
        row: loserIsLaterEdit
            ? { ...row, updatedAt: laterTime(live.updatedAt, atMost(loser.updatedAt, context.mergeTimeMs)) }
            : row,
        other: loser,
    };
};

const holdsTrashText = <T extends MergeableRow>(
    candidate: T,
    latestDelete: T,
    candidateWon: boolean,
    context: MergedRowContext<T>,
): boolean => {
    if (candidate.purgedAt) return false;
    const revisionOrder = textRevisionOf(candidate) - textRevisionOf(latestDelete);
    if (revisionOrder !== 0 || !candidate.deletedAt) return revisionOrder > 0;
    const timeOrder = context.compareUpdatedTimes(latestDelete, candidate);
    return timeOrder === 0 ? candidateWon : timeOrder > 0;
};

const mergeOntoDeletedRow = <T extends MergeableRow>(winner: T, loser: T, context: MergedRowContext<T>): MergedRow<T> => {
    const loserIsLatestDelete = Boolean(loser.deletedAt) && context.operationTime(loser) > context.operationTime(winner);
    const latestDelete = loserIsLatestDelete ? loser : winner;
    const candidate = loserIsLatestDelete ? winner : loser;
    if (latestDelete.purgedAt || !holdsTrashText(candidate, latestDelete, loserIsLatestDelete, context)) {
        return { row: withCarriedRevision(latestDelete, candidate), other: candidate };
    }
    const latestDeleteTime = deleteTimeOf(latestDelete);
    const deleteTime = loserIsLatestDelete
        ? laterTime(deleteTimeOf(winner), atMost(latestDeleteTime, context.mergeTimeMs))
        : latestDeleteTime;
    const archiveMarks = latestDelete as T & ProjectArchiveMarks;
    return {
        row: {
            ...withCarriedRevision(candidate, latestDelete),
            updatedAt: deleteTime,
            deletedAt: deleteTime === latestDeleteTime ? latestDelete.deletedAt : deleteTime,
            ...(context.carriesProjectArchiveMarks ? {
                deletedAtBeforeProjectArchive: archiveMarks.deletedAtBeforeProjectArchive,
                projectArchivedAt: archiveMarks.projectArchivedAt,
            } : {}),
        },
        other: latestDelete,
    };
};

export const settleMergedRow = <T extends MergeableRow>(winner: T, loser: T, context: MergedRowContext<T>): MergedRow<T> => (
    winner.deletedAt ? mergeOntoDeletedRow(winner, loser, context) : mergeOntoLiveRow(winner, loser, context)
);
