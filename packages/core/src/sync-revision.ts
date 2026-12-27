import { logWarn } from './logger';

export const MAX_SYNC_REVISION = 2_147_483_647;
export const SYNC_REVISION_WARNING_THRESHOLD = Math.floor(MAX_SYNC_REVISION * 0.9);
export const SYNC_BACKUP_RESTORE_REV_BY = 'backup-restore';

type RevisionCoercion = {
    revision: number;
    clamped: boolean;
    raw: unknown;
};

const coerceRevision = (value: unknown): RevisionCoercion => {
    if (
        typeof value !== 'number'
        || !Number.isFinite(value)
        || !Number.isInteger(value)
        || value < 0
    ) {
        return { revision: 0, clamped: false, raw: value };
    }
    if (value > MAX_SYNC_REVISION) {
        return { revision: MAX_SYNC_REVISION, clamped: true, raw: value };
    }
    return { revision: value, clamped: false, raw: value };
};

export const isValidRevision = (value: unknown): value is number => (
    typeof value === 'number'
    && Number.isFinite(value)
    && Number.isInteger(value)
    && value >= 0
);

export const normalizeRevision = (value?: unknown): number => {
    const coerced = coerceRevision(value);
    if (coerced.clamped) {
        logWarn('Clamped sync revision above safe maximum', {
            scope: 'sync',
            category: 'sync',
            context: { rev: coerced.raw, maxRev: MAX_SYNC_REVISION },
        });
    }
    return coerced.revision;
};

export const nextRevision = (value?: unknown, options?: { warn?: boolean }): number => {
    const coerced = coerceRevision(value);
    if (coerced.clamped || coerced.revision >= MAX_SYNC_REVISION) {
        if (options?.warn !== false) logWarn('Sync revision reached safe maximum; preserving capped revision', {
            scope: 'sync',
            category: 'sync',
            context: { rev: coerced.raw, maxRev: MAX_SYNC_REVISION },
        });
        return MAX_SYNC_REVISION;
    }
    const next = coerced.revision + 1;
    if (next >= SYNC_REVISION_WARNING_THRESHOLD && options?.warn !== false) {
        logWarn('Sync revision approaching safe maximum', {
            scope: 'sync',
            category: 'sync',
            context: {
                rev: coerced.raw,
                nextRev: next,
                warningThresholdRev: SYNC_REVISION_WARNING_THRESHOLD,
                maxRev: MAX_SYNC_REVISION,
            },
        });
    }
    return next;
};

const CARRIED_REVISION_MARK = /^!(\d+):/;

type RevisionStamp = { rev?: number; revBy?: string };

export const revisionWriter = (revBy: string | undefined): string | undefined => (
    revBy?.replace(CARRIED_REVISION_MARK, '')
);

export const textRevisionOf = ({ rev, revBy }: RevisionStamp): number => {
    const carried = CARRIED_REVISION_MARK.exec(revBy ?? '');
    return carried ? Number(carried[1]) : rev ?? 0;
};

export const withCarriedRevision = <T extends RevisionStamp>(row: T, other: RevisionStamp): T => {
    if ((other.rev ?? 0) <= (row.rev ?? 0)) return row;
    if (row.revBy === SYNC_BACKUP_RESTORE_REV_BY) return { ...row, rev: other.rev };
    const textRevision = String(textRevisionOf(row)).padStart(16, '0');
    return { ...row, rev: other.rev, revBy: `!${textRevision}:${revisionWriter(row.revBy) ?? ''}` };
};

type ChangeTimes = { updatedAt?: string | null; deletedAt?: string | null; purgedAt?: string | null };
type SeenRows = ChangeTimes | null | undefined | ReadonlyArray<ChangeTimes | null | undefined>;

const LATEST_CHANGE_TIME_MS = Date.parse('9999-12-31T23:59:59.999Z');

export const latestChangeTimeOf = (row: ChangeTimes | null | undefined): number => (
    [row?.updatedAt, row?.deletedAt, row?.purgedAt].reduce((latest, time) => {
        const parsed = Date.parse(time ?? '');
        return parsed > latest ? parsed : latest;
    }, Number.NEGATIVE_INFINITY)
);

let plainChangeTimeCommands = 0;

export const withPlainChangeTimes = <T>(work: () => T): T => {
    const finish = () => { plainChangeTimeCommands -= 1; };
    plainChangeTimeCommands += 1;
    let result: T;
    try { result = work(); } catch (error) { finish(); throw error; }
    if (result instanceof Promise) return result.finally(finish) as T;
    finish();
    return result;
};

export const changeTimeAfter = (clock: string, ...seen: readonly SeenRows[]): string => {
    if (plainChangeTimeCommands > 0) return clock;
    const latest = (seen.flat() as ReadonlyArray<ChangeTimes | null | undefined>)
        .reduce((time, row) => Math.max(time, latestChangeTimeOf(row)), Number.NEGATIVE_INFINITY);
    if (latest === Number.NEGATIVE_INFINITY || latest <= Date.parse(clock) || latest >= LATEST_CHANGE_TIME_MS) return clock;
    return new Date(latest + 1).toISOString();
};
