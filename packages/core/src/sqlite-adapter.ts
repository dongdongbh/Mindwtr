import { traceSection, traceSectionAsync } from './perf-trace';
import type { AppData, Area, Person, Project, SavedFilter, Task, Section } from './types';

export type CalendarSyncEntry = {
    taskId: string;
    calendarEventId: string;
    calendarId: string;
    platform: string;
    lastSyncedAt: string;
};
import { SEARCH_RESULT_LIMIT, StorageConflictError, type SearchProjectResult, type SearchResults, type SearchTaskResult, type TaskQueryOptions } from './storage';
import { taskEditValuesEqual } from './json-value-equality';
import { readSiriReminderReceipt, type SiriReminderReceipt } from './siri-reminder-receipts';
import { buildTaskWhere } from './task-query';
import { FTS_MAINTENANCE_TRIGGERS, SQLITE_BASE_SCHEMA, SQLITE_FTS_SCHEMA, SQLITE_INDEX_SCHEMA } from './sqlite-schema';
import { normalizeTaskStatus } from './task-status';
import { normalizeRecurrenceForLoad } from './recurrence';
import { normalizeRelativeStartOffset } from './task-relative-start';
import { logInfo, logWarn } from './logger';
import { keepSavedFilters } from './saved-filters';
import { sleep } from './async-utils';
import { mapPass, runToEnd, type CooperativePass } from './cooperative';
import { hasRawReadRow, rawReadRow, rememberRawReadRow, rememberRawReadSettings, rawReadSettingsJson, savedFilterSqliteRow } from './sqlite-raw-snapshot';
export { rawReadTaskSnapshot } from './sqlite-raw-snapshot';
import { TASK_SQLITE_COLUMNS, TASK_SQLITE_MIGRATION_COLUMNS, taskFromSqliteRow, taskToSqliteRow } from './task-sync-schema';
import {
    normalizeProjectStatus,
    PROJECT_SQLITE_COLUMNS,
    PROJECT_SQLITE_MIGRATION_COLUMNS,
    projectFromSqliteRow,
    projectToSqliteRow,
} from './project-sync-schema';
import { SECTION_SQLITE_COLUMNS, SECTION_SQLITE_MIGRATION_COLUMNS, sectionFromSqliteRow, sectionToSqliteRow } from './section-sync-schema';
import { AREA_SQLITE_COLUMNS, AREA_SQLITE_MIGRATION_COLUMNS, areaFromSqliteRow, areaToSqliteRow } from './area-sync-schema';
import { PERSON_SQLITE_COLUMNS, PERSON_SQLITE_MIGRATION_COLUMNS, personFromSqliteRow, personToSqliteRow } from './person-sync-schema';
import { fromJson, toJson, toStringArray } from './entity-sync-schema';
import {
    DEFAULT_TOMBSTONE_RETENTION_DAYS,
    ENTITY_FOREIGN_KEY_CHILDREN,
    isEntityTombstoneExpired,
    type EntityTombstoneKind,
} from './sync-tombstones';

export interface SqliteClient {
    run(sql: string, params?: unknown[]): Promise<void>;
    all<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
    get<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | undefined>;
    exec?(sql: string): Promise<void>;
}

const SQL_WORD_CHAR = /[A-Za-z0-9_]/;


export const splitSqlStatements = (sql: string): string[] => {
    const statements: string[] = [];
    let current = '';
    let blockDepth = 0;
    let i = 0;
    while (i < sql.length) {
        const ch = sql[i];
        const next = sql[i + 1];
        if (ch === "'" || ch === '"') {
            let j = i + 1;
            while (j < sql.length) {
                if (sql[j] === ch) {
                    if (sql[j + 1] === ch) {
                        j += 2;
                        continue;
                    }
                    j += 1;
                    break;
                }
                j += 1;
            }
            current += sql.slice(i, j);
            i = j;
            continue;
        }
        if (ch === '-' && next === '-') {
            let j = sql.indexOf('\n', i);
            if (j === -1) j = sql.length;
            current += sql.slice(i, j);
            i = j;
            continue;
        }
        if (ch === '/' && next === '*') {
            let j = sql.indexOf('*/', i + 2);
            j = j === -1 ? sql.length : j + 2;
            current += sql.slice(i, j);
            i = j;
            continue;
        }
        if (SQL_WORD_CHAR.test(ch)) {
            let j = i + 1;
            while (j < sql.length && SQL_WORD_CHAR.test(sql[j])) j += 1;
            const word = sql.slice(i, j).toUpperCase();


            if (word === 'CASE' || (word === 'BEGIN' && current.trim() !== '')) {
                blockDepth += 1;
            } else if (word === 'END') {
                blockDepth = Math.max(0, blockDepth - 1);
            }
            current += sql.slice(i, j);
            i = j;
            continue;
        }
        if (ch === ';' && blockDepth === 0) {
            const statement = current.trim();
            if (statement) statements.push(statement);
            current = '';
            blockDepth = 0;
            i += 1;
            continue;
        }
        current += ch;
        i += 1;
    }
    const tail = current.trim();
    if (tail) statements.push(tail);
    return statements;
};

type SqliteReferenceIssue = {
    kind: string;
    id: string;
    missingId: string;
};

const optionalId = (value: unknown): string | undefined => (
    typeof value === 'string' && value.trim().length > 0 ? value : undefined
);

const collectSqliteReferenceIssues = (data: AppData): SqliteReferenceIssue[] => {
    const areaIds = new Set(data.areas.map((area) => area.id));
    const projectIds = new Set(data.projects.map((project) => project.id));
    const sectionIds = new Set(data.sections.map((section) => section.id));
    const issues: SqliteReferenceIssue[] = [];
    const addIssue = (kind: string, id: string, missingId: string) => {
        issues.push({ kind, id, missingId });
    };

    data.projects.forEach((project) => {
        const areaId = optionalId(project.areaId);
        if (areaId && !areaIds.has(areaId)) {
            addIssue('project.areaId', project.id, areaId);
        }
    });
    data.sections.forEach((section) => {
        const projectId = optionalId(section.projectId);
        if (projectId && !projectIds.has(projectId)) {
            addIssue('section.projectId', section.id, projectId);
        }
    });
    data.tasks.forEach((task) => {
        const projectId = optionalId(task.projectId);
        if (projectId && !projectIds.has(projectId)) {
            addIssue('task.projectId', task.id, projectId);
        }
        const sectionId = optionalId(task.sectionId);
        if (sectionId && !sectionIds.has(sectionId)) {
            addIssue('task.sectionId', task.id, sectionId);
        }
        const areaId = optionalId(task.areaId);
        if (areaId && !areaIds.has(areaId)) {
            addIssue('task.areaId', task.id, areaId);
        }
    });

    return issues;
};

const buildSqliteSaveFailureContext = (data: AppData, step: string): Record<string, unknown> => {
    const referenceIssues = collectSqliteReferenceIssues(data);
    return {
        step,
        tasks: data.tasks.length,
        projects: data.projects.length,
        sections: data.sections.length,
        areas: data.areas.length,
        people: Array.isArray(data.people) ? data.people.length : 0,
        taskAttachments: data.tasks.reduce((count, task) => count + (task.attachments?.length ?? 0), 0),
        projectAttachments: data.projects.reduce((count, project) => count + (project.attachments?.length ?? 0), 0),
        referenceIssues: referenceIssues.length,
        referenceIssueSamples: referenceIssues.slice(0, 8),
    };
};


export { TASK_SQLITE_COLUMNS, TASK_SQLITE_MIGRATION_COLUMNS };

export { PROJECT_SQLITE_COLUMNS, PROJECT_SQLITE_MIGRATION_COLUMNS };
export { SECTION_SQLITE_COLUMNS, SECTION_SQLITE_MIGRATION_COLUMNS };

export { AREA_SQLITE_COLUMNS, AREA_SQLITE_MIGRATION_COLUMNS };
export { PERSON_SQLITE_COLUMNS, PERSON_SQLITE_MIGRATION_COLUMNS };

const TASK_UPSERT_COLUMNS = TASK_SQLITE_COLUMNS;


export const TASK_UPSERT_UPDATE_CLAUSE = `${TASK_SQLITE_COLUMNS
    .filter((column) => column !== 'id')
    .map((column) => `${column}=excluded.${column}`)
    .join(',\n')}
WHERE tasks.rev IS NULL OR tasks.rev <= excluded.rev`;

const PROJECT_UPSERT_COLUMNS = PROJECT_SQLITE_COLUMNS;
export const PROJECT_UPSERT_UPDATE_CLAUSE = `${PROJECT_SQLITE_COLUMNS
    .filter((column) => column !== 'id')
    .map((column) => `${column}=excluded.${column}`)
    .join(',\n')}
WHERE projects.rev IS NULL OR projects.rev <= excluded.rev`;

const SECTION_UPSERT_COLUMNS = SECTION_SQLITE_COLUMNS;
export const SECTION_UPSERT_UPDATE_CLAUSE = `${SECTION_SQLITE_COLUMNS
    .filter((column) => column !== 'id')
    .map((column) => `${column}=excluded.${column}`)
    .join(',\n')}
WHERE sections.rev IS NULL OR sections.rev <= excluded.rev`;

const AREA_UPSERT_COLUMNS = AREA_SQLITE_COLUMNS;
export const AREA_UPSERT_UPDATE_CLAUSE = `${AREA_SQLITE_COLUMNS
    .filter((column) => column !== 'id')
    .map((column) => `${column}=excluded.${column}`)
    .join(',\n')}
WHERE areas.rev IS NULL OR areas.rev <= excluded.rev`;

const PERSON_UPSERT_COLUMNS = PERSON_SQLITE_COLUMNS;
export const PERSON_UPSERT_UPDATE_CLAUSE = `${PERSON_SQLITE_COLUMNS
    .filter((column) => column !== 'id')
    .map((column) => `${column}=excluded.${column}`)
    .join(',\n')}
WHERE people.rev IS NULL OR people.rev <= excluded.rev`;


export { taskToSqliteRow };


type TaskRowEntry = { row: unknown[]; fingerprint: string };
const SAVED_FILTER_UPSERT_COLUMNS = ['id', 'name', 'icon', 'view', 'criteria', 'sortBy', 'sortOrder', 'groupBy', 'createdAt', 'updatedAt', 'deletedAt'];
const taskRowEntryCache = new WeakMap<Task, TaskRowEntry>();
const getTaskRowEntry = (task: Task): TaskRowEntry => {
    if (hasRawReadRow(task)) return rawReadRow(task, taskToSqliteRow(task));
    const cached = taskRowEntryCache.get(task);
    if (cached) return cached;
    const row = taskToSqliteRow(task);
    const entry: TaskRowEntry = { row, fingerprint: JSON.stringify(row) };
    taskRowEntryCache.set(task, entry);
    return entry;
};


export const warmTaskRowEntries = (tasks: readonly Task[], from: number, count: number): number => {
    const end = Math.min(tasks.length, Math.max(0, from) + Math.max(0, count));
    for (let index = Math.max(0, from); index < end; index += 1) getTaskRowEntry(tasks[index]);
    return end;
};


type SqliteSaveRows = Record<'areas' | 'projects' | 'people' | 'sections' | 'tasks', { rows: unknown[][]; fingerprints: string[] }>;

function* saveRowsPass(data: AppData, nowIso: string): CooperativePass<SqliteSaveRows> {
    const split = (entries: TaskRowEntry[]) => ({ rows: entries.map((entry) => entry.row), fingerprints: entries.map((entry) => entry.fingerprint) });
    const people = Array.isArray(data.people) ? data.people : [];
    return {
        areas: split(yield* mapPass(data.areas, (area) => rawReadRow(area, areaToSqliteRow(area, nowIso)))),
        projects: split(yield* mapPass(data.projects, (project) => rawReadRow(project, projectToSqliteRow(project)))),
        people: split(yield* mapPass(people, (person) => rawReadRow(person, personToSqliteRow(person, nowIso)))),
        sections: split(yield* mapPass(data.sections, (section) => rawReadRow(section, sectionToSqliteRow(section)))),
        tasks: split(yield* mapPass(data.tasks, getTaskRowEntry)),
    };
}

const isFts5SyntaxError = (error: unknown): boolean => (
    error instanceof Error && /fts5: syntax error/i.test(error.message)
);

const READ_PAGE_SIZE = 1000;
const FTS_LOCK_TTL_MS = 5 * 60 * 1000;
const FTS_LOCK_REFRESH_INTERVAL_MS = Math.max(15_000, Math.floor(FTS_LOCK_TTL_MS / 3));

const FTS_TRIGGER_MIGRATION_VERSION = 3;
const SQLITE_ROW_VERSION_INSERT_BATCH_SIZE = 200;
const SEARCH_TASK_SELECT = [
    't.id AS id',
    't.title AS title',
    't.status AS status',
    't.startTime AS startTime',
    't.dueDate AS dueDate',
    't.projectId AS projectId',
    't.areaId AS areaId',
    't.tags AS tags',
    't.contexts AS contexts',
    't.location AS location',
].join(', ');
const SEARCH_PROJECT_SELECT = [
    'p.id AS id',
    'p.title AS title',
    'p.status AS status',
    'p.areaId AS areaId',
].join(', ');

let tempIdTableCounter = 0;


const READ_ROW_COLUMNS: Record<string, readonly string[]> = {
    tasks: TASK_UPSERT_COLUMNS, projects: PROJECT_UPSERT_COLUMNS, sections: SECTION_UPSERT_COLUMNS,
    areas: AREA_UPSERT_COLUMNS, people: PERSON_UPSERT_COLUMNS, saved_filters: SAVED_FILTER_UPSERT_COLUMNS,
};
const readRowFingerprint = (columns: readonly string[], row: Record<string, unknown>): string => JSON.stringify(columns.map((column) => row[column]));

type SqliteEntityTable = 'tasks' | 'projects' | 'sections' | 'areas' | 'people' | 'saved_filters';

type SqliteKnownRowVersion = {
    rowId: number | null;
    rev: number | null;
    updatedAt: string | null;
};

const SQLITE_ENTITY_TABLES = ['tasks', 'projects', 'sections', 'areas', 'people'] as const;
type SqliteTombstoneTable = typeof SQLITE_ENTITY_TABLES[number];
const TOMBSTONE_KIND_BY_TABLE: Record<SqliteTombstoneTable, EntityTombstoneKind> = {
    tasks: 'task',
    projects: 'project',
    sections: 'section',
    areas: 'area',
    people: 'person',
};


const SQLITE_FOREIGN_KEY_CHILDREN: Partial<Record<SqliteEntityTable, ReadonlyArray<readonly [string, string]>>> =
    ENTITY_FOREIGN_KEY_CHILDREN;

const EMPTY_SNAPSHOT_REFUSAL = 'Refusing to overwrite existing data with an empty snapshot; local data left untouched';

const createTempIdTableName = (table: SqliteEntityTable): string => {
    tempIdTableCounter = (tempIdTableCounter + 1) % Number.MAX_SAFE_INTEGER;
    const timestamp = Date.now().toString(36);
    const random = Math.random().toString(36).slice(2, 10) || '0';
    return `temp_${table}_ids_${timestamp}_${tempIdTableCounter.toString(36)}_${random}`;
};


export function mapSqliteTaskRow(row: Record<string, unknown>): Task {
    const task = taskFromSqliteRow(row);
    task.status = normalizeTaskStatus(row.status);
    task.recurrence = normalizeRecurrenceForLoad(task.recurrence);
    task.relativeStartOffset = normalizeRelativeStartOffset(task.relativeStartOffset);
    return task;
}


export type SqliteRewriteDiagnostic = {
    table: string;
    changedRows: number;
    tableRows: number;

    purgedChangedRows?: number;

    changedColumns: string[];
    sampleSize: number;
};

const REWRITE_DIAGNOSTIC_MIN_ROWS = 100;
const REWRITE_DIAGNOSTIC_MIN_SHARE = 0.05;
const REWRITE_DIAGNOSTIC_SAMPLE = 3;

export type SqliteSaveDataStats = {
    incremental: boolean;
    writtenRows: number;
    removedRows: number;
    totalRows: number;
    settingsWritten: boolean;

    rewriteDiagnostics?: SqliteRewriteDiagnostic[];

    beginMs: number;

    commitMs: number;

    sqlMs: number;

    sqlCount: number;
};


export type SqliteReadToken = { readonly epoch: number; readonly generation: number };

export type SqliteStaleOption = { onStale?: () => Error };

export type SqliteReadTable = typeof SQLITE_ENTITY_TABLES[number];


const LONG_LOCK_HOLD_MS = 1000;

export type SqliteAdapterOptions = {


    rejectConcurrentWrites?: boolean;
};


const restoreOmittedSavedFilters = (
    list: readonly SavedFilter[],
    storedList: readonly SavedFilter[],
    keptIds: readonly string[],
    fromTable: (id: string) => SavedFilter | null,
): SavedFilter[] => {
    const result = [...list];
    const pending = new Set(keptIds);

    storedList.forEach((filter, index) => {
        if (!pending.delete(filter.id)) return;
        let at = 0;
        for (let previous = index - 1; previous >= 0; previous -= 1) {
            const found = result.findIndex((item) => item.id === storedList[previous].id);
            if (found >= 0) {
                at = found + 1;
                break;
            }
        }
        result.splice(at, 0, filter);
    });
    for (const id of pending) {
        const filter = fromTable(id);
        if (filter) result.push(filter);
    }
    return result;
};

export class SqliteAdapter {
    private client: SqliteClient;
    private rejectConcurrentWrites: boolean;
    private schemaReadyPromise: Promise<void> | null = null;


    private lastSavedFingerprints: { tables: Map<string, Map<string, string>>; settingsJson: string | null } | null = null;


    private lastKnownRowVersions: Map<SqliteEntityTable, Map<string, SqliteKnownRowVersion>> | null = null;


    private lastObservedExternalChangeEpoch: number | undefined;
    private lastSaveDataStats: SqliteSaveDataStats | null = null;

    private writesStarted = 0;


    private lastReadRows: { tables: Map<string, Record<string, unknown>[]>; settingsJson: string | null; writesStarted: number } | null = null;

    private warmedRead: { read: NonNullable<SqliteAdapter['lastReadRows']>; tables: Map<string, Map<string, string>>; table: number; row: number; done: boolean } | null = null;


    private generation = 0;


    private rowBaseline: { epoch: number; generation: number; changes: number; rows: [Record<string, unknown>[][], Record<string, unknown> | undefined, Record<string, unknown>[]] } | null = null;
    private readonly readTokens = new WeakMap<object, SqliteReadToken>();

    private readonly preparedSaveRows = new WeakMap<AppData, { generation: number; rows: SqliteSaveRows }>();


    private lockHeld = false;
    private readonly lockWaiters: (() => void)[] = [];
    private serializedLogged = false;

    constructor(client: SqliteClient, options: SqliteAdapterOptions = {}) {
        this.client = client;
        this.rejectConcurrentWrites = options.rejectConcurrentWrites === true;
    }


    get concurrentWritesGuarded(): boolean { return this.rejectConcurrentWrites; }


    private async acquireLock(): Promise<boolean> {
        if (!this.lockHeld) {
            this.lockHeld = true;
            return false;
        }
        await new Promise<void>((resolve) => { this.lockWaiters.push(resolve); });
        return true;
    }


    private releaseLock(): void {
        const next = this.lockWaiters.shift();
        if (next) next();
        else this.lockHeld = false;
    }

    protected async exclusive<T>(operation: string, work: () => Promise<T>): Promise<T> {
        if (!this.rejectConcurrentWrites) return work();
        const askedAt = Date.now();
        if (await this.acquireLock() && !this.serializedLogged) {

            this.serializedLogged = true;

            logInfo('SQLite adapter lock serialized a caller', {
                scope: 'sqlite', category: 'storage', force: true,
                context: { releaseCheck: 'v1.3.7/sqlite-adapter-lock', operation, waitMs: Date.now() - askedAt },
            });
        }
        const startedAt = Date.now();
        try {
            return await work();
        } finally {
            const holdMs = Date.now() - startedAt;
            this.releaseLock();
            if (holdMs > LONG_LOCK_HOLD_MS) {
                logWarn('SQLite adapter lock held long', { scope: 'sqlite', category: 'storage', context: { operation, holdMs } });
            }
        }
    }


    private async outsideLock<T>(work: () => Promise<T>): Promise<T> {
        if (!this.rejectConcurrentWrites) return work();
        this.releaseLock();
        try {
            return await work();
        } finally {
            await this.acquireLock();
        }
    }


    protected noteWrite(): void {
        this.generation += 1;

        this.rowBaseline = null;
    }


    async withConnection<T>(work: () => Promise<T>, options?: { write?: boolean }): Promise<T> {
        return this.exclusive('withConnection', async () => {
            if (options?.write) this.noteWrite();
            return work();
        });
    }


    readTokenOf(data: AppData): SqliteReadToken | undefined {
        return this.readTokens.get(data);
    }


    *prepareSaveRows(data: AppData): CooperativePass<void> {
        const generation = this.generation;
        const rows = yield* saveRowsPass(data, new Date().toISOString());
        this.preparedSaveRows.set(data, { generation, rows });
    }


    protected async afterReadNow(_loaded: (table: SqliteReadTable) => number, _settings: AppData['settings']): Promise<void> {}


    protected invalidateWriteBaselineAfterDirectSQL(): void {
        this.lastSavedFingerprints = null;
        this.lastReadRows = null;
        this.warmedRead = null;
        this.rowBaseline = null;
        this.lastKnownRowVersions = null;
        this.lastObservedExternalChangeEpoch = undefined;
    }

    private async loadAllRows(table: 'tasks' | 'projects' | 'sections' | 'areas' | 'people'): Promise<Record<string, unknown>[]> {
        const rows: Record<string, unknown>[] = [];
        try {
            let lastRowId = 0;
            while (true) {
                const page = await this.client.all<Record<string, unknown> & { _rowid: number }>(
                    `SELECT rowid as _rowid, * FROM ${table} WHERE rowid > ? ORDER BY rowid LIMIT ?`,
                    [lastRowId, READ_PAGE_SIZE]
                );
                if (page.length === 0) break;
                page.forEach((row) => {
                    if (typeof row._rowid === 'number') {
                        lastRowId = row._rowid;
                    }
                    rows.push(row);
                });
                if (page.length < READ_PAGE_SIZE) break;
            }
            return rows;
        } catch (error) {
            logWarn('Failed to page with rowid, falling back to offset pagination', {
                scope: 'sqlite',
                category: 'storage',
                error,
            });
        }
        let offset = 0;
        while (true) {
            const page = await this.client.all<Record<string, unknown> & { _rowid: number }>(
                `SELECT rowid as _rowid, * FROM ${table} ORDER BY rowid LIMIT ? OFFSET ?`,
                [READ_PAGE_SIZE, offset]
            );
            rows.push(...page);
            if (page.length < READ_PAGE_SIZE) break;
            offset += READ_PAGE_SIZE;
        }
        return rows;
    }

    private knownRowVersionFromRow(row: Record<string, unknown>): SqliteKnownRowVersion {
        const rawRev = row.rev;
        const parsedRev = rawRev === null || rawRev === undefined ? null : Number(rawRev);
        return {
            rowId: typeof row._rowid === 'number' ? row._rowid : null,
            rev: parsedRev !== null && Number.isFinite(parsedRev) ? parsedRev : null,
            updatedAt: typeof row.updatedAt === 'string' ? row.updatedAt : null,
        };
    }

    private knownRowVersionsFromRows(rows: Record<string, unknown>[]): Map<string, SqliteKnownRowVersion> {
        const versions = new Map<string, SqliteKnownRowVersion>();
        for (const row of rows) {
            versions.set(String(row.id), this.knownRowVersionFromRow(row));
        }
        return versions;
    }

    private async proveEmptySnapshotCanPruneExpiredTombstones(cutoffMs: number): Promise<number> {
        let expiredTombstones = 0;
        for (const table of SQLITE_ENTITY_TABLES) {
            const purgedAtColumn = table === 'tasks' || table === 'projects' ? ', purgedAt' : '';
            const rows = await this.client.all<Record<string, unknown>>(
                `SELECT rowid AS _rowid, id, rev, updatedAt, deletedAt${purgedAtColumn} FROM ${table}`,
            );
            const observedRows = this.lastKnownRowVersions?.get(table);
            for (const row of rows) {
                const observed = observedRows?.get(String(row.id));
                const current = this.knownRowVersionFromRow(row);
                if (
                    !observed
                    || current.rowId === null
                    || (observed.rowId !== null && observed.rowId !== current.rowId)
                    || observed.rev !== current.rev
                    || observed.updatedAt !== current.updatedAt
                ) {
                    throw new Error(EMPTY_SNAPSHOT_REFUSAL);
                }
                if (!isEntityTombstoneExpired(TOMBSTONE_KIND_BY_TABLE[table], row, cutoffMs)) {
                    throw new Error(EMPTY_SNAPSHOT_REFUSAL);
                }
                expiredTombstones += 1;
            }
        }
        return expiredTombstones;
    }


    private async readTotalChanges(): Promise<number> {
        const row = await this.client.get<Record<string, unknown>>('SELECT total_changes() AS changes');
        const changes = Number(row?.changes);
        if (!Number.isFinite(changes)) throw new Error('SQLite did not return a valid total_changes() value');
        return changes;
    }

    private async readExternalChangeEpoch(): Promise<number> {
        const row = await this.client.get<Record<string, unknown>>('PRAGMA data_version');
        const rawValue = row?.data_version ?? (row ? Object.values(row)[0] : undefined);
        const epoch = Number(rawValue);
        if (!Number.isFinite(epoch)) {
            throw new Error('SQLite did not return a valid PRAGMA data_version value');
        }
        return epoch;
    }

    private concurrentWriteError(detail: string): Error {
        return new Error(`SQLITE_BUSY: database changed after the automation snapshot was loaded (${detail})`);
    }

    private async assertObservedSnapshotUnchanged(): Promise<void> {
        if (!this.rejectConcurrentWrites) return;
        if (!this.lastKnownRowVersions || this.lastObservedExternalChangeEpoch === undefined) {
            throw this.concurrentWriteError('no read baseline');
        }
        const currentEpoch = await this.readExternalChangeEpoch();
        if (currentEpoch !== this.lastObservedExternalChangeEpoch) {
            throw this.concurrentWriteError('external commit');
        }
    }

    private async acquireFtsLock(): Promise<string | null> {
        const owner = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const now = Date.now();
        const staleBefore = now - FTS_LOCK_TTL_MS;
        await this.client.run(
            'CREATE TABLE IF NOT EXISTS fts_lock (id INTEGER PRIMARY KEY, owner TEXT, acquiredAt INTEGER)'
        );
        const row = await this.client.get<{ owner?: string }>(
            `INSERT INTO fts_lock (id, owner, acquiredAt)
             VALUES (1, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
               owner = excluded.owner,
               acquiredAt = excluded.acquiredAt
             WHERE fts_lock.acquiredAt < ?
             RETURNING owner`,
            [owner, now, staleBefore]
        );
        return row?.owner === owner ? owner : null;
    }

    private async releaseFtsLock(owner: string): Promise<void> {
        await this.client.run('DELETE FROM fts_lock WHERE id = 1 AND owner = ?', [owner]);
    }

    private async refreshFtsLock(owner: string): Promise<void> {
        await this.client.run('UPDATE fts_lock SET acquiredAt = ? WHERE id = 1 AND owner = ?', [Date.now(), owner]);
    }

    private startFtsLockHeartbeat(owner: string): ReturnType<typeof setInterval> {
        const timer = setInterval(() => {
            void this.refreshFtsLock(owner).catch((error) => {
                logWarn('Failed to refresh FTS rebuild lock', {
                    scope: 'sqlite',
                    category: 'fts',
                    error,
                });
            });
        }, FTS_LOCK_REFRESH_INTERVAL_MS);
        const unref = (timer as { unref?: () => void }).unref;
        if (typeof unref === 'function') {
            unref.call(timer);
        }
        return timer;
    }

    private async ensureSchemaInternal(): Promise<void> {
        if (this.client.exec) {
            await this.client.exec(SQLITE_BASE_SCHEMA);
        } else {
            await this.client.run(SQLITE_BASE_SCHEMA);
        }
        await this.ensureTaskColumns();
        await this.ensureProjectColumns();
        await this.ensureSectionColumns();
        await this.ensureAreaColumns();
        await this.ensurePeopleTable();
        await this.ensureSavedFilterTable();
        if (this.client.exec) {
            await this.client.exec(SQLITE_FTS_SCHEMA);
            await this.client.exec(SQLITE_INDEX_SCHEMA);
        } else {
            await this.client.run(SQLITE_FTS_SCHEMA);
            await this.client.run(SQLITE_INDEX_SCHEMA);
        }

        try {
            const schemaChanged = await this.ensureFtsSchema();
            const triggersChanged = await this.ensureFtsTriggers(schemaChanged);

            await this.ensureFtsPopulated(schemaChanged || triggersChanged, sleep);
        } catch (error) {
            logWarn('FTS setup failed, search may not work', {
                scope: 'sqlite',
                category: 'fts',
                error,
            });
        }
    }

    async ensureSchema(): Promise<void> {
        return this.exclusive('ensureSchema', () => this.ensureSchemaNow());
    }

    protected async ensureSchemaNow(): Promise<void> {
        if (!this.schemaReadyPromise) {
            this.schemaReadyPromise = this.ensureSchemaInternal().catch((error) => {
                this.schemaReadyPromise = null;
                throw error;
            });
        }
        await this.schemaReadyPromise;
    }

    private async ensureFtsSchema(): Promise<boolean> {
        const columns = await this.client.all<{ name?: string }>('PRAGMA table_info(tasks_fts)');
        const hasChecklist = columns.some((column) => column.name === 'checklist');
        const hasAssignedTo = columns.some((column) => column.name === 'assignedTo');
        if (hasChecklist && hasAssignedTo) return false;


        await this.client.run('DROP TRIGGER IF EXISTS tasks_ai');
        await this.client.run('DROP TRIGGER IF EXISTS tasks_ad');
        await this.client.run('DROP TRIGGER IF EXISTS tasks_au');
        await this.client.run('DROP TABLE IF EXISTS tasks_fts');
        await this.client.run(`
            CREATE VIRTUAL TABLE IF NOT EXISTS tasks_fts USING fts5(
              id UNINDEXED,
              title,
              description,
              tags,
              contexts,
              checklist,
              location,
              assignedTo,
              content=''
            )
        `);
        return true;
    }


    private async getExistingFtsTriggerNames(): Promise<Set<string>> {
        const names = FTS_MAINTENANCE_TRIGGERS.map((trigger) => trigger.name);
        const placeholders = names.map(() => '?').join(', ');
        const rows = await this.client.all<{ name?: string }>(
            `SELECT name FROM sqlite_master WHERE type = 'trigger' AND name IN (${placeholders})`,
            names
        );
        return new Set(rows.map((row) => row.name).filter((name): name is string => Boolean(name)));
    }

    private async ensureFtsTriggers(force = false): Promise<boolean> {
        if (!force) {
            const hasCurrentTriggers = await this.client.get<{ applied?: number }>(
                'SELECT 1 as applied FROM schema_migrations WHERE version = ? LIMIT 1',
                [FTS_TRIGGER_MIGRATION_VERSION]
            );
            if (hasCurrentTriggers?.applied === 1) {


                const existingTriggers = await this.getExistingFtsTriggerNames();
                const allTriggersPresent = FTS_MAINTENANCE_TRIGGERS.every(
                    (trigger) => existingTriggers.has(trigger.name)
                );
                if (allTriggersPresent) return false;
                force = true;
            }
        }

        try {


            await this.client.run('BEGIN IMMEDIATE');
            try {
                const alreadyMigrated = await this.client.get<{ applied?: number }>(
                    'SELECT 1 as applied FROM schema_migrations WHERE version = ? LIMIT 1',
                    [FTS_TRIGGER_MIGRATION_VERSION]
                );
                if (!force && alreadyMigrated?.applied === 1) {
                    await this.client.run('COMMIT');
                    return false;
                }

                for (const trigger of FTS_MAINTENANCE_TRIGGERS) {
                    await this.client.run(`DROP TRIGGER IF EXISTS ${trigger.name}`);
                }
                for (const trigger of FTS_MAINTENANCE_TRIGGERS) {
                    await this.client.run(trigger.sql);
                }

                await this.client.run(
                    'INSERT OR IGNORE INTO schema_migrations (version) VALUES (?)',
                    [FTS_TRIGGER_MIGRATION_VERSION]
                );
                await this.client.run('COMMIT');
                return true;
            } catch (error) {
                await this.client.run('ROLLBACK');
                throw error;
            }
        } catch (error) {
            logWarn('Failed to migrate FTS triggers', {
                scope: 'sqlite',
                category: 'fts',
                error,
            });

            return false;
        }
    }

    private async ensureTaskColumns() {
        const columns = await this.client.all<{ name?: string }>('PRAGMA table_info(tasks)');
        const names = new Set(columns.map((col) => col.name));
        const definitions = TASK_SQLITE_MIGRATION_COLUMNS;
        for (const definition of definitions) {
            if (!names.has(definition.name)) {
                await this.client.run(definition.sql);
            }
        }
        const taskIndexes = [
            'CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status)',
            'CREATE INDEX IF NOT EXISTS idx_tasks_projectId ON tasks(projectId)',
            'CREATE INDEX IF NOT EXISTS idx_tasks_deletedAt ON tasks(deletedAt)',
            'CREATE INDEX IF NOT EXISTS idx_tasks_dueDate ON tasks(dueDate)',
            'CREATE INDEX IF NOT EXISTS idx_tasks_startTime ON tasks(startTime)',
            'CREATE INDEX IF NOT EXISTS idx_tasks_reviewAt ON tasks(reviewAt)',
            'CREATE INDEX IF NOT EXISTS idx_tasks_completedAt ON tasks(completedAt)',
            'CREATE INDEX IF NOT EXISTS idx_tasks_createdAt ON tasks(createdAt)',
            'CREATE INDEX IF NOT EXISTS idx_tasks_updatedAt ON tasks(updatedAt)',
            'CREATE INDEX IF NOT EXISTS idx_tasks_updatedAt_rev ON tasks(updatedAt, rev)',
            'CREATE INDEX IF NOT EXISTS idx_tasks_updatedAt_deletedAt ON tasks(updatedAt, deletedAt)',
            'CREATE INDEX IF NOT EXISTS idx_tasks_status_deletedAt ON tasks(status, deletedAt)',
            'CREATE INDEX IF NOT EXISTS idx_tasks_project_deletedAt ON tasks(projectId, deletedAt)',
            'CREATE INDEX IF NOT EXISTS idx_tasks_project_status_deletedAt ON tasks(projectId, status, deletedAt)',
            'CREATE INDEX IF NOT EXISTS idx_tasks_project_status_updatedAt ON tasks(projectId, status, updatedAt)',
            'CREATE INDEX IF NOT EXISTS idx_tasks_projectId_orderNum ON tasks(projectId, orderNum)',
            'CREATE INDEX IF NOT EXISTS idx_tasks_area_deletedAt ON tasks(areaId, deletedAt)',
            'CREATE INDEX IF NOT EXISTS idx_tasks_area_id ON tasks(areaId)',
            'CREATE INDEX IF NOT EXISTS idx_tasks_section_id ON tasks(sectionId)',
        ];
        for (const sql of taskIndexes) {
            await this.client.run(sql);
        }
    }

    private async ensureProjectColumns() {
        const projectColumnNames = async () => new Set(
            (await this.client.all<{ name?: string }>('PRAGMA table_info(projects)')).map((col) => col.name),
        );
        const names = await projectColumnNames();
        if (names.has('repeatAfterMonths') || PROJECT_SQLITE_MIGRATION_COLUMNS.some(({ name }) => !names.has(name))) {
            await this.client.run('BEGIN IMMEDIATE');
            try {
                const currentNames = await projectColumnNames();
                for (const definition of PROJECT_SQLITE_MIGRATION_COLUMNS) {
                    if (!currentNames.has(definition.name)) await this.client.run(definition.sql);
                }
                if (currentNames.has('repeatAfterMonths')) {
                    await this.client.run(`
                        UPDATE projects SET repeatAfterCount = repeatAfterMonths, repeatAfterUnit = 'month'
                        WHERE repeatAfterCount IS NULL AND repeatAfterUnit IS NULL
                            AND typeof(repeatAfterMonths) = 'integer' AND repeatAfterMonths BETWEEN 1 AND 1200
                    `);
                    await this.client.run('ALTER TABLE projects DROP COLUMN repeatAfterMonths');
                }
                await this.client.run('COMMIT');
            } catch (error) {
                await this.client.run('ROLLBACK').catch(() => undefined);
                throw error;
            }
        }
        await this.client.run(
            'CREATE INDEX IF NOT EXISTS idx_projects_area_deletedAt ON projects(areaId, deletedAt)'
        );
        await this.client.run(
            'CREATE INDEX IF NOT EXISTS idx_projects_area_order ON projects(areaId, orderNum)'
        );
        await this.client.run(
            'CREATE INDEX IF NOT EXISTS idx_projects_dueDate ON projects(dueDate)'
        );
        await this.client.run(
            'CREATE INDEX IF NOT EXISTS idx_projects_updatedAt_rev ON projects(updatedAt, rev)'
        );
    }

    private async ensureSectionColumns() {
        const columns = await this.client.all<{ name?: string }>('PRAGMA table_info(sections)');
        const names = new Set(columns.map((col) => col.name));
        const definitions = SECTION_SQLITE_MIGRATION_COLUMNS;
        for (const definition of definitions) {
            if (!names.has(definition.name)) {
                await this.client.run(definition.sql);
            }
        }
        await this.client.run(
            'CREATE INDEX IF NOT EXISTS idx_sections_project_deletedAt ON sections(projectId, deletedAt)'
        );
        await this.client.run(
            'CREATE INDEX IF NOT EXISTS idx_sections_updatedAt_rev ON sections(updatedAt, rev)'
        );
    }

    private async ensureAreaColumns() {
        const columns = await this.client.all<{ name?: string }>('PRAGMA table_info(areas)');
        const names = new Set(columns.map((col) => col.name));
        const definitions = AREA_SQLITE_MIGRATION_COLUMNS;
        for (const definition of definitions) {
            if (!names.has(definition.name)) {
                await this.client.run(definition.sql);
            }
        }
        await this.client.run(
            'CREATE INDEX IF NOT EXISTS idx_areas_updatedAt_rev ON areas(updatedAt, rev)'
        );
    }

    private async ensurePeopleTable() {
        await this.client.run(`
            CREATE TABLE IF NOT EXISTS people (
              id TEXT PRIMARY KEY,
              name TEXT NOT NULL,
              note TEXT,
              referenceLink TEXT,
              rev INTEGER,
              revBy TEXT,
              createdAt TEXT NOT NULL,
              updatedAt TEXT NOT NULL,
              deletedAt TEXT
            )
        `);
        const columns = await this.client.all<{ name?: string }>('PRAGMA table_info(people)');
        const names = new Set(columns.map((col) => col.name));
        const definitions = PERSON_SQLITE_MIGRATION_COLUMNS;
        for (const definition of definitions) {
            if (!names.has(definition.name)) {
                await this.client.run(definition.sql);
            }
        }
        await this.client.run('CREATE INDEX IF NOT EXISTS idx_people_updatedAt_rev ON people(updatedAt, rev)');
    }

    private async ensureSavedFilterTable() {
        await this.client.run(`
            CREATE TABLE IF NOT EXISTS saved_filters (
              id TEXT PRIMARY KEY,
              name TEXT NOT NULL,
              icon TEXT,
              view TEXT NOT NULL,
              criteria TEXT NOT NULL,
              sortBy TEXT,
              sortOrder TEXT,
              groupBy TEXT,
              createdAt TEXT NOT NULL,
              updatedAt TEXT NOT NULL,
              deletedAt TEXT
            )
        `);
        const columns = await this.client.all<{ name?: string }>('PRAGMA table_info(saved_filters)');
        const columnNames = new Set(columns.map((column) => column.name));
        if (!columnNames.has('groupBy')) {
            await this.client.run('ALTER TABLE saved_filters ADD COLUMN groupBy TEXT');
        }
        if (!columnNames.has('deletedAt')) {
            await this.client.run('ALTER TABLE saved_filters ADD COLUMN deletedAt TEXT');
        }
        await this.client.run('CREATE INDEX IF NOT EXISTS idx_saved_filters_view ON saved_filters(view)');
    }

    private async ensureFtsPopulated(forceRebuild: boolean, wait: (ms: number) => Promise<void>) {
        try {
            const totals = await this.client.get<{
                tasks_total?: number;
                tasks_fts_total?: number;
                projects_total?: number;
                projects_fts_total?: number;
            }>(
                `SELECT
                    (SELECT COUNT(*) FROM tasks) as tasks_total,
                    (SELECT COUNT(*) FROM tasks_fts) as tasks_fts_total,
                    (SELECT COUNT(*) FROM projects) as projects_total,
                    (SELECT COUNT(*) FROM projects_fts) as projects_fts_total
                `
            );
            const tasksTotal = Number(totals?.tasks_total ?? 0);
            const tasksFtsTotal = Number(totals?.tasks_fts_total ?? 0);
            const projectsTotal = Number(totals?.projects_total ?? 0);
            const projectsFtsTotal = Number(totals?.projects_fts_total ?? 0);

            if (!forceRebuild && tasksTotal === tasksFtsTotal && projectsTotal === projectsFtsTotal && tasksTotal > 0) {
                return;
            }

            const counts = await this.client.get<{
                task_count?: number;
                task_missing?: number;
                task_extra?: number;
                project_count?: number;
                project_missing?: number;
                project_extra?: number;
            }>(
                `SELECT
                    (SELECT COUNT(*) FROM tasks_fts) as task_count,
                    (SELECT COUNT(*) FROM (SELECT rowid FROM tasks EXCEPT SELECT rowid FROM tasks_fts)) as task_missing,
                    (SELECT COUNT(*) FROM (SELECT rowid FROM tasks_fts EXCEPT SELECT rowid FROM tasks)) as task_extra,
                    (SELECT COUNT(*) FROM projects_fts) as project_count,
                    (SELECT COUNT(*) FROM (SELECT rowid FROM projects EXCEPT SELECT rowid FROM projects_fts)) as project_missing,
                    (SELECT COUNT(*) FROM (SELECT rowid FROM projects_fts EXCEPT SELECT rowid FROM projects)) as project_extra
                `
            );
            const taskCount = Number(counts?.task_count ?? tasksFtsTotal ?? 0);
            const taskMissing = Number(counts?.task_missing ?? 0);
            const taskExtra = Number(counts?.task_extra ?? 0);
            const needsTaskRebuild = forceRebuild || taskCount === 0 || taskMissing > 0 || taskExtra > 0;

            const projectCount = Number(counts?.project_count ?? projectsFtsTotal ?? 0);
            const projectMissing = Number(counts?.project_missing ?? 0);
            const projectExtra = Number(counts?.project_extra ?? 0);
            const needsProjectRebuild = forceRebuild || projectCount === 0 || projectMissing > 0 || projectExtra > 0;

            if (!needsTaskRebuild && !needsProjectRebuild) return;

            const maxAttempts = 3;
            let lockOwner = await this.acquireFtsLock();
            for (let attempt = 1; !lockOwner && attempt < maxAttempts; attempt += 1) {
                const baseDelayMs = Math.min(2000, 200 * Math.pow(2, attempt - 1));
                const jitterMs = Math.floor(Math.random() * (baseDelayMs * 0.5));
                const delayMs = baseDelayMs + jitterMs;
                logWarn('FTS rebuild lock unavailable, retrying', {
                    scope: 'sqlite',
                    category: 'fts',
                    context: {
                        attempt: attempt + 1,
                        baseDelayMs,
                        jitterMs,
                        delayMs,
                    },
                });
                await wait(delayMs);
                lockOwner = await this.acquireFtsLock();
            }
            if (!lockOwner) {
                logWarn('FTS rebuild skipped: lock unavailable after retries', {
                    scope: 'sqlite',
                    category: 'fts',
                    context: {
                        attempts: maxAttempts,
                    },
                });
                return;
            }

            const lockHeartbeat = this.startFtsLockHeartbeat(lockOwner);
            try {
                await this.client.run('BEGIN');
                try {
                    if (needsTaskRebuild) {

                        await this.client.run("INSERT INTO tasks_fts(tasks_fts) VALUES('delete-all')");
                        await this.client.run(
                            `INSERT INTO tasks_fts (rowid, title, description, tags, contexts, checklist, location, assignedTo)
                             SELECT rowid, title, coalesce(description, ''), coalesce(tags, ''), coalesce(contexts, ''), coalesce((SELECT group_concat(json_extract(value, '$.title'), ' ') FROM json_each(tasks.checklist)), ''), coalesce(location, ''), coalesce(assignedTo, '') FROM tasks`
                        );
                    }
                    if (needsProjectRebuild) {

                        await this.client.run("INSERT INTO projects_fts(projects_fts) VALUES('delete-all')");
                        await this.client.run(
                            `INSERT INTO projects_fts (rowid, title, supportNotes, tagIds, areaTitle)
                             SELECT rowid, title, coalesce(supportNotes, ''), coalesce(tagIds, ''), coalesce(areaTitle, '') FROM projects`
                        );
                    }
                    await this.client.run('COMMIT');
                } catch (error) {
                    await this.client.run('ROLLBACK');
                    throw error;
                }
            } finally {
                clearInterval(lockHeartbeat);
                await this.releaseFtsLock(lockOwner);
            }
        } catch (error) {
            logWarn('Failed to populate FTS index', {
                scope: 'sqlite',
                category: 'fts',
                error,
            });

        }
    }

    private mapTaskRow(row: Record<string, unknown>): Task {
        return mapSqliteTaskRow(row);
    }

    private mapSearchTaskRow(row: Record<string, unknown>): SearchTaskResult {
        return {
            id: String(row.id),
            title: String(row.title ?? ''),
            status: normalizeTaskStatus(row.status),
            startTime: row.startTime as string | undefined,
            dueDate: row.dueDate as string | undefined,
            projectId: row.projectId as string | undefined,
            areaId: row.areaId as string | undefined,
            tags: toStringArray(fromJson<unknown>(row.tags, [])),
            contexts: toStringArray(fromJson<unknown>(row.contexts, [])),
            location: row.location as string | undefined,
        };
    }

    private mapSearchProjectRow(row: Record<string, unknown>): SearchProjectResult {
        return {
            id: String(row.id),
            title: String(row.title ?? ''),
            status: normalizeProjectStatus(row.status),
            areaId: row.areaId as string | undefined,
        };
    }


    private mapSavedFilterRow(row: Record<string, unknown>): SavedFilter | null {
        const filter: Record<string, unknown> = { id: row.id };
        for (const column of ['name', 'icon', 'view', 'criteria', 'sortBy', 'sortOrder', 'groupBy', 'createdAt', 'updatedAt', 'deletedAt']) {
            if (column === 'criteria') filter.criteria = fromJson<unknown>(row.criteria, {});
            else if (typeof row[column] === 'string' && row[column]) filter[column] = row[column];
        }
        return keepSavedFilters([filter])[0] ?? null;
    }

    async getData(options?: { rawTasks?: true } & SqliteStaleOption): Promise<AppData & { people: Person[] }> {
        return this.exclusive('getData', () => this.getDataNow(options));
    }


    protected async getDataNow(options?: { rawTasks?: true } & SqliteStaleOption, captureReadToken = false): Promise<AppData & { people: Person[] }> {

        this.rowBaseline = null;
        await this.ensureSchemaNow();
        const loadSnapshotRows = () => traceSectionAsync('sqlite:readRows', () => Promise.all([
            this.loadAllRows('tasks'),
            this.loadAllRows('projects'),
            this.loadAllRows('sections'),
            this.loadAllRows('areas'),
            this.loadAllRows('people'),
            this.client.get<Record<string, unknown>>('SELECT data FROM settings WHERE id = 1'),
            this.client.all<Record<string, unknown>>('SELECT rowid as _rowid, * FROM saved_filters ORDER BY createdAt, name'),
        ]));
        let snapshotRows: Awaited<ReturnType<typeof loadSnapshotRows>> | null = null;
        let epoch: number | undefined;
        const generation = this.generation;
        if (this.rejectConcurrentWrites || captureReadToken) {
            for (let attempt = 0; attempt < 2; attempt += 1) {
                const beforeEpoch = await this.readExternalChangeEpoch();
                const candidateRows = await loadSnapshotRows();
                const afterEpoch = await this.readExternalChangeEpoch();
                if (beforeEpoch === afterEpoch) {
                    snapshotRows = candidateRows;
                    epoch = afterEpoch;
                    break;
                }
            }
            if (!snapshotRows) {
                throw options?.onStale?.() ?? this.concurrentWriteError('database changed while loading');
            }
        } else {
            snapshotRows = await loadSnapshotRows();
        }
        const [tasksRows, projectsRows, sectionsRows, areasRows, peopleRows, settingsRow, savedFilterRows] = snapshotRows;
        const lastReadRows = this.rejectConcurrentWrites ? {
            tables: new Map<string, Record<string, unknown>[]>([
                ['tasks', tasksRows], ['projects', projectsRows], ['sections', sectionsRows], ['areas', areasRows],
                ['people', peopleRows], ['saved_filters', savedFilterRows],
            ]),
            settingsJson: typeof settingsRow?.data === 'string' ? settingsRow.data : null,
            writesStarted: this.writesStarted,
        } : null;

        const tasks: Task[] = traceSection('sqlite:decodeTasks', () => tasksRows.map((row) => {
            if (!options?.rawTasks) return this.mapTaskRow(row);
            const task = taskFromSqliteRow(row);


            if (row.recurrence === null) task.recurrence = undefined;
            return task;
        }));
        const projects: Project[] = projectsRows.map((row) => projectFromSqliteRow(row));
        const sections: Section[] = sectionsRows.map((row) => sectionFromSqliteRow(row));
        const nowIso = new Date().toISOString();


        const areas: Area[] = areasRows.map((row) => areaFromSqliteRow(row, nowIso));
        const people: Person[] = peopleRows.map((row) => personFromSqliteRow(row, nowIso));

        const settings = this.mapSettings(settingsRow, savedFilterRows);
        const counts: Record<SqliteReadTable, number> = {
            tasks: tasks.length, projects: projects.length, sections: sections.length, areas: areas.length, people: people.length,
        };


        const checked = this.afterReadNow !== SqliteAdapter.prototype.afterReadNow;
        if (epoch === undefined || !checked) {
            await this.afterReadNow((table) => counts[table], settings);
            if (epoch !== undefined) this.lastObservedExternalChangeEpoch = epoch;
        } else {
            let checkFailure: unknown = null;
            try { await this.afterReadNow((table) => counts[table], settings); } catch (error) { checkFailure = error ?? new Error('Read check failed'); }
            if (await this.readExternalChangeEpoch() !== epoch) {
                const moved = options?.onStale?.() ?? (checkFailure ? this.concurrentWriteError('database changed while loading') : null);
                if (moved) throw moved;
            }
            if (checkFailure) throw checkFailure;
            if (this.generation !== generation) throw new Error('SQLite write generation moved inside a read');
            this.lastObservedExternalChangeEpoch = epoch;
        }
        this.lastReadRows = lastReadRows;


        this.lastKnownRowVersions = new Map<SqliteEntityTable, Map<string, SqliteKnownRowVersion>>([
            ['tasks', this.knownRowVersionsFromRows(tasksRows)],
            ['projects', this.knownRowVersionsFromRows(projectsRows)],
            ['sections', this.knownRowVersionsFromRows(sectionsRows)],
            ['areas', this.knownRowVersionsFromRows(areasRows)],
            ['people', this.knownRowVersionsFromRows(peopleRows)],
            ['saved_filters', this.knownRowVersionsFromRows(savedFilterRows)],
        ]);

        if (options?.rawTasks) {
            tasks.forEach((task, index) => rememberRawReadRow(task, tasksRows[index], TASK_UPSERT_COLUMNS, taskToSqliteRow(task)));
            projects.forEach((project, index) => rememberRawReadRow(project, projectsRows[index], PROJECT_UPSERT_COLUMNS, projectToSqliteRow(project)));
            sections.forEach((section, index) => rememberRawReadRow(section, sectionsRows[index], SECTION_UPSERT_COLUMNS, sectionToSqliteRow(section)));
            areas.forEach((area, index) => rememberRawReadRow(area, areasRows[index], AREA_UPSERT_COLUMNS, areaToSqliteRow(area, nowIso)));
            people.forEach((person, index) => rememberRawReadRow(person, peopleRows[index], PERSON_UPSERT_COLUMNS, personToSqliteRow(person, nowIso)));
            for (const filter of settings.savedFilters ?? []) {
                const row = savedFilterRows.find((entry) => entry.id === filter.id);
                if (row) rememberRawReadRow(filter, row, SAVED_FILTER_UPSERT_COLUMNS, savedFilterSqliteRow(filter));
            }
            if (settingsRow) rememberRawReadSettings(settings, typeof settingsRow.data === 'string' ? settingsRow.data : null);
        }
        const result = { tasks, projects, sections, areas, people, settings };
        if (epoch !== undefined) this.readTokens.set(result, { epoch, generation });
        return result;
    }

    private mapSettings(settingsRow: Record<string, unknown> | undefined, savedFilterRows: Record<string, unknown>[]): AppData['settings'] {
        const settings = settingsRow?.data ? fromJson<AppData['settings']>(settingsRow.data, {}) : {};
        const savedFiltersFromTable = savedFilterRows
            .map((row) => this.mapSavedFilterRow(row))
            .filter((item): item is SavedFilter => Boolean(item));
        if (!Array.isArray(settings.savedFilters) && savedFiltersFromTable.length > 0) {
            settings.savedFilters = savedFiltersFromTable;
        } else if (Array.isArray(settings.savedFilters)) {
            settings.savedFilters = keepSavedFilters(settings.savedFilters);
        }
        return settings;
    }


    async readRowBaseline(): Promise<{ ids: Record<SqliteTombstoneTable, string[]>; settings: AppData['settings'] } | null> {
        return this.exclusive('readRowBaseline', () => this.readRowBaselineNow());
    }

    protected async readRowBaselineNow(): Promise<{ ids: Record<SqliteTombstoneTable, string[]>; settings: AppData['settings'] } | null> {
        await this.ensureSchemaNow();
        const accepted = this.lastObservedExternalChangeEpoch;
        if (!this.rejectConcurrentWrites || accepted === undefined) return null;
        if (await this.readExternalChangeEpoch() !== accepted) return null;

        const changes = await this.readTotalChanges();


        const reused = this.rowBaseline;
        const reuse = reused !== null && reused.epoch === accepted && reused.generation === this.generation && changes === reused.changes;
        const read = reuse ? reused.rows : await Promise.all([
            Promise.all(SQLITE_ENTITY_TABLES.map((table) => this.client.all<Record<string, unknown>>(
                `SELECT rowid AS _rowid, id, rev, updatedAt FROM ${table}`,
            ))),
            this.client.get<Record<string, unknown>>('SELECT data FROM settings WHERE id = 1'),
            this.client.all<Record<string, unknown>>('SELECT rowid as _rowid, * FROM saved_filters ORDER BY createdAt, name'),
        ]);
        if (!reuse && await this.readExternalChangeEpoch() !== accepted) return null;
        const [entityRows, settingsRow, savedFilterRows] = read;
        const light = {
            ids: Object.fromEntries(SQLITE_ENTITY_TABLES.map((table, index) => [table, entityRows[index].map((row) => String(row.id))])) as Record<SqliteTombstoneTable, string[]>,
            settings: this.mapSettings(settingsRow, savedFilterRows),
        };
        await this.afterReadNow((table) => light.ids[table].length, light.settings);

        if (this.afterReadNow !== SqliteAdapter.prototype.afterReadNow && await this.readExternalChangeEpoch() !== accepted) return null;
        if (reuse) return light;
        this.lastKnownRowVersions = new Map<SqliteEntityTable, Map<string, SqliteKnownRowVersion>>([
            ...SQLITE_ENTITY_TABLES.map((table, index) => [table, this.knownRowVersionsFromRows(entityRows[index])] as const),
            ['saved_filters', this.knownRowVersionsFromRows(savedFilterRows)],
        ]);
        this.rowBaseline = { epoch: accepted, generation: this.generation, changes, rows: read };
        return light;
    }

    async queryTasks(options: TaskQueryOptions): Promise<Task[]> {
        return this.exclusive('queryTasks', () => this.queryTasksNow(options));
    }

    private async queryTasksNow(options: TaskQueryOptions): Promise<Task[]> {
        await this.ensureSchemaNow();
        const { sql: where, params } = buildTaskWhere(options);
        const sql = `SELECT * FROM tasks ${where ? `WHERE ${where}` : ''}`;
        const rows = await this.client.all<Record<string, unknown>>(sql, params);
        return rows.map((row) => this.mapTaskRow(row));
    }

    async searchAll(query: string): Promise<SearchResults> {
        return this.exclusive('searchAll', () => this.searchAllNow(query));
    }

    private async searchAllNow(query: string): Promise<SearchResults> {
        await this.ensureSchemaNow();
        const safeQuery = typeof query === 'string' ? query.normalize('NFKC') : '';
        const cleaned = safeQuery
            .replace(/[^\p{L}\p{N}#@]+/gu, ' ')
            .trim();
        if (!cleaned) {
            return { tasks: [], projects: [] };
        }
        const reservedTokens = new Set(['AND', 'OR', 'NOT', 'NEAR']);
        const tokens = cleaned
            .split(/\s+/)
            .filter(Boolean)
            .filter((token) => !reservedTokens.has(token.toUpperCase()));
        if (tokens.length === 0) {
            return { tasks: [], projects: [] };
        }


        const ftsQuery = tokens.map((token) => `"${token.replace(/"/g, '""')}"*`).join(' ');
        const runSearch = async (): Promise<SearchResults> => {
            const [taskRows, projectRows] = await Promise.all([
                this.client.all<Record<string, unknown>>(
                    `SELECT ${SEARCH_TASK_SELECT} FROM tasks_fts f JOIN tasks t ON f.rowid = t.rowid WHERE tasks_fts MATCH ? AND t.deletedAt IS NULL ORDER BY bm25(tasks_fts) LIMIT ?`,
                    [ftsQuery, SEARCH_RESULT_LIMIT + 1]
                ),
                this.client.all<Record<string, unknown>>(
                    `SELECT ${SEARCH_PROJECT_SELECT} FROM projects_fts f JOIN projects p ON f.rowid = p.rowid WHERE projects_fts MATCH ? AND p.deletedAt IS NULL ORDER BY bm25(projects_fts) LIMIT ?`,
                    [ftsQuery, SEARCH_RESULT_LIMIT + 1]
                ),
            ]);
            const limited = taskRows.length > SEARCH_RESULT_LIMIT || projectRows.length > SEARCH_RESULT_LIMIT;
            return {
                tasks: taskRows.slice(0, SEARCH_RESULT_LIMIT).map((row) => this.mapSearchTaskRow(row)),
                projects: projectRows.slice(0, SEARCH_RESULT_LIMIT).map((row) => this.mapSearchProjectRow(row)),
                limited: limited || undefined,
                limit: limited ? SEARCH_RESULT_LIMIT : undefined,
            };
        };

        try {
            return await runSearch();
        } catch (error) {
            if (isFts5SyntaxError(error)) {


                logWarn('Search failed', { scope: 'sqlite', category: 'fts', error });
                return { tasks: [], projects: [] };
            }
            try {

                await this.ensureFtsPopulated(true, (ms) => this.outsideLock(() => sleep(ms)));
                return await runSearch();
            } catch (retryError) {
                logWarn('Search failed', { scope: 'sqlite', category: 'fts', error: retryError });
                return { tasks: [], projects: [] };
            }
        }
    }

    getLastSaveDataStats(): SqliteSaveDataStats | null {
        return this.lastSaveDataStats;
    }

    protected async beforeDataWrite(_data: AppData): Promise<void> {}

    protected async beforeCommit(_write: { data: AppData } | { task: Task }): Promise<void> {}


    protected buildSaveFailureContext(data: AppData, step: string): Record<string, unknown> {
        return buildSqliteSaveFailureContext(data, step);
    }


    private fingerprintsFromLastRead(): { tables: Map<string, Map<string, string>>; settingsJson: string | null } | null {
        const read = this.lastReadRows;
        this.lastReadRows = null;
        const warmed = this.warmedRead;
        this.warmedRead = null;
        if (!read || read.writesStarted !== this.writesStarted) return null;
        if (warmed?.read === read && warmed.done) return { tables: warmed.tables, settingsJson: read.settingsJson };
        const tables = new Map<string, Map<string, string>>();
        for (const [table, rows] of read.tables) {
            const columns = READ_ROW_COLUMNS[table];
            tables.set(table, new Map(rows.map((row) => [String(row.id), readRowFingerprint(columns, row)])));
        }
        return { tables, settingsJson: read.settingsJson };
    }


    warmReadFingerprints(count: number): boolean {
        const read = this.lastReadRows;


        if (!read || read.writesStarted !== this.writesStarted || this.lastSavedFingerprints) { this.warmedRead = null; return true; }
        if (this.warmedRead?.read !== read) this.warmedRead = { read, tables: new Map(), table: 0, row: 0, done: false };
        const warm = this.warmedRead;
        if (warm.done) return true;
        const entries = [...read.tables];
        let left = Math.max(1, count);
        while (left > 0 && warm.table < entries.length) {
            const [table, rows] = entries[warm.table];
            const columns = READ_ROW_COLUMNS[table];
            let fingerprints = warm.tables.get(table);
            if (!fingerprints) warm.tables.set(table, fingerprints = new Map());
            const end = Math.min(rows.length, warm.row + left);
            for (let index = warm.row; index < end; index += 1) fingerprints.set(String(rows[index].id), readRowFingerprint(columns, rows[index]));
            left -= end - warm.row;
            warm.row = end;
            if (warm.row >= rows.length) { warm.table += 1; warm.row = 0; }
        }
        warm.done = warm.table >= entries.length;
        return warm.done;
    }

    async saveTask(task: Task): Promise<void> {
        return this.exclusive('saveTask', () => this.saveTaskNow(task));
    }

    private async saveTaskNow(task: Task): Promise<void> {
        await this.ensureSchemaNow();
        this.writesStarted += 1;
        await this.client.run('BEGIN IMMEDIATE');
        this.noteWrite();
        try {
            await this.assertObservedSnapshotUnchanged();
            const columnList = TASK_UPSERT_COLUMNS.join(', ');
            const placeholders = TASK_UPSERT_COLUMNS.map(() => '?').join(', ');
            const entry = getTaskRowEntry(task);
            await this.client.run(
                `INSERT INTO tasks (${columnList}) VALUES (${placeholders}) ON CONFLICT(id) DO UPDATE SET ${TASK_UPSERT_UPDATE_CLAUSE}`,
                entry.row
            );
            const savedRow = await this.client.get<Record<string, unknown>>(
                'SELECT rowid as _rowid, * FROM tasks WHERE id = ?',
                [task.id],
            );
            await this.beforeCommit({ task });
            await this.client.run('COMMIT');
            this.lastSavedFingerprints?.tables.get('tasks')?.set(String(entry.row[0]), entry.fingerprint);
            const knownTables = new Map(this.lastKnownRowVersions ?? []);
            const knownTasks = new Map(knownTables.get('tasks') ?? []);
            if (savedRow) {
                const savedVersion = this.knownRowVersionsFromRows([savedRow]).get(task.id);
                if (savedVersion) knownTasks.set(task.id, savedVersion);
            }
            knownTables.set('tasks', knownTasks);
            this.lastKnownRowVersions = knownTables;
        } catch (error) {
            this.lastSavedFingerprints = null;
            await this.client.run('ROLLBACK').catch(() => undefined);
            throw error;
        }
    }


    async saveData(data: AppData, options?: { token?: SqliteReadToken } & SqliteStaleOption): Promise<void> {
        return this.exclusive('saveData', () => this.saveDataNow(data, options));
    }

    async saveDataIfUnchanged(data: AppData, expectedData: AppData): Promise<void> {
        return this.exclusive('saveDataIfUnchanged', () => this.saveDataIfUnchangedNow(data, expectedData));
    }

    async getSiriReminderReceipt(id: string): Promise<SiriReminderReceipt | null> {
        return this.exclusive('getSiriReminderReceipt', async () => {
            const table = await this.client.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'siri_reminder_receipts'");
            if (!table) return null;
            const row = await this.client.get<{ fingerprint: string; reply: string }>(
                'SELECT fingerprint, reply FROM siri_reminder_receipts WHERE request_id = ?', [id]);
            return row ? readSiriReminderReceipt(id, row.fingerprint, row.reply) : null;
        });
    }

    async saveSiriReminder(data: AppData, expectedData: AppData, receipt: SiriReminderReceipt, canWrite: () => boolean,
        claimedIds?: readonly string[]): Promise<void> {
        return this.exclusive('saveSiriReminder', async () => {
            if (!canWrite()) throw new StorageConflictError();
            const reply = JSON.stringify(receipt.task);
            readSiriReminderReceipt(receipt.id, receipt.fingerprint, reply);
            await this.saveDataIfUnchangedNow(data, expectedData, async () => {
                if (!canWrite()) throw new StorageConflictError();
                await this.client.run(`CREATE TABLE IF NOT EXISTS siri_reminder_receipts (
                    request_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, reply TEXT NOT NULL, saved_at INTEGER NOT NULL
                )`);
                if (await this.client.get('SELECT 1 FROM siri_reminder_receipts WHERE request_id = ?', [receipt.id])) {
                    throw new StorageConflictError();
                }
                const now = Date.now();
                if (claimedIds) {
                    const retained = [receipt.id, ...claimedIds];
                    await this.client.run(
                        `DELETE FROM siri_reminder_receipts WHERE saved_at < ? AND request_id NOT IN (${retained.map(() => '?').join(', ')})`,
                        [now - 24 * 60 * 60 * 1000, ...retained]);
                }
                await this.client.run('INSERT INTO siri_reminder_receipts (request_id, fingerprint, reply, saved_at) VALUES (?, ?, ?, ?)',
                    [receipt.id, receipt.fingerprint, reply, now]);
                if (!canWrite()) throw new StorageConflictError();
            });
        });
    }

    private async saveDataIfUnchangedNow(data: AppData, expectedData: AppData, beforeCommit?: () => Promise<void>): Promise<void> {
        const current = await this.getDataNow(undefined, true);
        if (!taskEditValuesEqual(current, expectedData)) throw new StorageConflictError();
        const token = this.readTokenOf(current);
        if (!token) throw new Error('SQLite conditional write has no read token');
        await this.saveDataNow(data, { token, onStale: () => new StorageConflictError(), beforeCommit });
    }

    protected async saveDataNow(data: AppData, options?: { token?: SqliteReadToken; beforeCommit?: () => Promise<void> } & SqliteStaleOption): Promise<void> {
        await this.ensureSchemaNow();
        const token = options?.token;
        if (options?.onStale && !token) {
            logWarn('SQLite save refused: no read token', { scope: 'sqlite', category: 'storage' });
            throw new Error('SQLite save refused: no read token');
        }


        const incomingEntityCount = (data.tasks?.length ?? 0)
            + (data.projects?.length ?? 0)
            + (data.sections?.length ?? 0)
            + (data.areas?.length ?? 0)
            + (data.people?.length ?? 0);


        let previousSave = null as { tables: Map<string, Map<string, string>>; settingsJson: string | null } | null;

        const claimBaselines = () => {
            previousSave = this.lastSavedFingerprints ?? this.fingerprintsFromLastRead();
            this.writesStarted += 1;
            this.lastSavedFingerprints = null;
        };
        const previousKnownRows = this.lastKnownRowVersions;
        const nextSave: { tables: Map<string, Map<string, string>>; settingsJson: string | null } = {
            tables: new Map(),
            settingsJson: null,
        };
        const nextKnownRows = new Map<SqliteEntityTable, Map<string, SqliteKnownRowVersion>>();
        const stats: SqliteSaveDataStats = {
            incremental: false,
            writtenRows: 0,
            removedRows: 0,
            totalRows: 0,
            settingsWritten: false,
            beginMs: 0,
            commitMs: 0,
            sqlMs: 0,
            sqlCount: 0,
        };
        let expiredTombstonesPruned = 0;
        const keptLiveRows: Array<{ table: SqliteEntityTable; count: number }> = [];
        const timed = async <T>(statement: () => Promise<T>): Promise<T> => {
            const statementStartedAt = Date.now();
            try {
                return await statement();
            } finally {
                stats.sqlMs += Date.now() - statementStartedAt;
                stats.sqlCount += 1;
            }
        };
        const runTimed = (sql: string, args?: unknown[]) => timed(() => this.client.run(sql, args));
        if (!token) claimBaselines();
        const beginStartedAt = Date.now();
        await runTimed('BEGIN IMMEDIATE');
        stats.beginMs = Date.now() - beginStartedAt;
        if (token) {
            let current: boolean;
            try {
                current = token.generation === this.generation && await this.readExternalChangeEpoch() === token.epoch;
            } catch (error) {
                await this.client.run('ROLLBACK').catch(() => undefined);
                throw error;
            }
            if (!current) {
                await this.client.run('ROLLBACK').catch(() => undefined);
                throw options?.onStale?.() ?? this.concurrentWriteError('stale read token');
            }
            claimBaselines();
        }

        const prepared = this.preparedSaveRows.get(data);
        this.preparedSaveRows.delete(data);
        const preparedRows = prepared?.generation === this.generation ? prepared.rows : undefined;
        if (options?.onStale && !preparedRows) {
            logInfo('SQLite sync save built its rows in the transaction', {
                scope: 'sqlite',
                category: 'storage',
                context: { reason: prepared ? 'write-since' : 'unprepared', tasks: data.tasks?.length ?? 0 },
            });
        }
        this.noteWrite();
        stats.incremental = previousSave !== null;
        let saveStep = 'begin';
        try {
            saveStep = 'concurrent-write-check';
            await this.assertObservedSnapshotUnchanged();
            saveStep = 'before-data-write';
            await this.beforeDataWrite(data);
            const nowIso = new Date().toISOString();
            if (incomingEntityCount === 0) {
                saveStep = 'empty-snapshot-check';
                const cutoffMs = Date.parse(nowIso) - DEFAULT_TOMBSTONE_RETENTION_DAYS * 24 * 60 * 60 * 1000;
                expiredTombstonesPruned = await this.proveEmptySnapshotCanPruneExpiredTombstones(cutoffMs);
            }
            const chunkArray = <T>(items: T[], size: number): T[][] => {
                const chunks: T[][] = [];
                for (let i = 0; i < items.length; i += size) {
                    chunks.push(items.slice(i, i + size));
                }
                return chunks;
            };

            const upsertBatch = async (
                table: SqliteEntityTable,
                columns: string[],
                rows: unknown[][],
                updateClause: string,
                chunkSize = 200,
                precomputedFingerprints?: string[],
                versionColumns?: { rev?: number; updatedAt: number },
            ) => {
                const previousRows = previousSave?.tables.get(table);
                const previousVersions = previousKnownRows?.get(table);
                const fingerprints = new Map<string, string>();
                const knownVersions = new Map<string, SqliteKnownRowVersion>();
                const changedRows: unknown[][] = [];
                const changedSamples: Array<{ row: unknown[]; previous: string }> = [];
                for (let i = 0; i < rows.length; i += 1) {
                    const row = rows[i];
                    const id = String(row[0]);
                    const fingerprint = precomputedFingerprints?.[i] ?? JSON.stringify(row);
                    fingerprints.set(id, fingerprint);
                    if (versionColumns) {
                        const rawRev = versionColumns.rev === undefined ? null : row[versionColumns.rev];
                        const parsedRev = rawRev === null || rawRev === undefined ? null : Number(rawRev);
                        const rawUpdatedAt = row[versionColumns.updatedAt];
                        knownVersions.set(id, {
                            rowId: previousVersions?.get(id)?.rowId ?? null,
                            rev: parsedRev !== null && Number.isFinite(parsedRev) ? parsedRev : null,
                            updatedAt: typeof rawUpdatedAt === 'string' ? rawUpdatedAt : null,
                        });
                    }
                    const previousFingerprint = previousRows?.get(id);
                    if (previousFingerprint !== fingerprint) {
                        changedRows.push(row);
                        if (previousFingerprint !== undefined && changedSamples.length < REWRITE_DIAGNOSTIC_SAMPLE) {
                            changedSamples.push({ row, previous: previousFingerprint });
                        }
                    }
                }
                nextSave.tables.set(table, fingerprints);
                nextKnownRows.set(table, knownVersions);
                stats.totalRows += rows.length;
                stats.writtenRows += changedRows.length;


                if (
                    changedRows.length >= REWRITE_DIAGNOSTIC_MIN_ROWS
                    && changedRows.length >= rows.length * REWRITE_DIAGNOSTIC_MIN_SHARE
                    && changedSamples.length > 0
                ) {
                    const changedColumns = new Set<string>();
                    for (const sample of changedSamples) {
                        try {
                            const previousRow = JSON.parse(sample.previous) as unknown[];
                            for (let c = 0; c < columns.length; c += 1) {
                                if (JSON.stringify(sample.row[c]) !== JSON.stringify(previousRow[c])) {
                                    changedColumns.add(columns[c]);
                                }
                            }
                        } catch {

                        }
                    }
                    const purgedIndex = columns.indexOf('purgedAt');
                    const diagnostic: SqliteRewriteDiagnostic = {
                        table,
                        changedRows: changedRows.length,
                        tableRows: rows.length,
                        changedColumns: [...changedColumns].sort(),
                        sampleSize: changedSamples.length,
                        ...(purgedIndex >= 0
                            ? {
                                purgedChangedRows: changedRows.reduce(
                                    (count, row) => count + (row[purgedIndex] ? 1 : 0),
                                    0,
                                ),
                            }
                            : {}),
                    };
                    (stats.rewriteDiagnostics ??= []).push(diagnostic);
                }
                if (changedRows.length === 0) return;
                const columnList = columns.join(', ');
                const placeholders = `(${columns.map(() => '?').join(', ')})`;
                for (const batch of chunkArray(changedRows, chunkSize)) {
                    const values: unknown[] = [];
                    const valuePlaceholders = batch
                        .map((row) => {
                            values.push(...row);
                            return placeholders;
                        })
                        .join(', ');
                    await runTimed(
                        `INSERT INTO ${table} (${columnList}) VALUES ${valuePlaceholders} ON CONFLICT(id) DO UPDATE SET ${updateClause}`,
                        values
                    );
                }
            };


            const syncIds = async (table: SqliteEntityTable, ids: string[]): Promise<Record<string, unknown>[]> => {
                const knownRows = previousKnownRows?.get(table);
                if (!knownRows) return [];
                const keptIds = new Set(ids);
                const removedRows: Array<[string, number | null, number | null, string | null]> = [];
                for (const [id, version] of knownRows) {
                    if (!keptIds.has(id)) {
                        removedRows.push([id, version.rowId, version.rev, version.updatedAt]);
                    }
                }
                if (removedRows.length === 0) return [];
                let keptLive: Record<string, unknown>[] = [];
                const tempTable = createTempIdTableName(table);
                try {
                    await runTimed(`CREATE TEMP TABLE ${tempTable} (id TEXT PRIMARY KEY, rowId INTEGER, rev INTEGER, updatedAt TEXT)`);
                    for (const batch of chunkArray(removedRows, SQLITE_ROW_VERSION_INSERT_BATCH_SIZE)) {
                        const placeholders = batch.map(() => '(?, ?, ?, ?)').join(', ');
                        await runTimed(
                            `INSERT OR IGNORE INTO ${tempTable} (id, rowId, rev, updatedAt) VALUES ${placeholders}`,
                            batch.flat()
                        );
                    }
                    const revGuard = table === 'saved_filters'
                        ? ''
                        : `AND known.rev IS ${table}.rev`;
                    const observedUnchanged = `EXISTS (
                           SELECT 1 FROM ${tempTable} known
                           WHERE known.id = ${table}.id
                             AND (known.rowId IS NULL OR known.rowId = ${table}.rowid)
                             ${revGuard}
                             AND known.updatedAt IS ${table}.updatedAt
                         )`;
                    keptLive = await timed(() => this.client.all<Record<string, unknown>>(
                        `SELECT ${table === 'saved_filters' ? 'rowid AS _rowid, *' : 'id'} FROM ${table}
                         WHERE COALESCE(${table}.deletedAt, '') = '' AND ${observedUnchanged}`
                    ));
                    if (keptLive.length > 0) keptLiveRows.push({ table, count: keptLive.length });


                    const unreferenced = (SQLITE_FOREIGN_KEY_CHILDREN[table] ?? [])
                        .map(([child, column]) => ` AND NOT EXISTS (SELECT 1 FROM ${child} WHERE ${child}.${column} = ${table}.id)`)
                        .join('');
                    await runTimed(
                        `DELETE FROM ${table} WHERE COALESCE(${table}.deletedAt, '') <> '' AND ${observedUnchanged}${unreferenced}`
                    );
                    const deleted = await timed(() => this.client.get<{ count?: unknown }>('SELECT changes() AS count'));
                    const deletedCount = Number(deleted?.count);

                    stats.removedRows += Number.isSafeInteger(deletedCount)
                        ? deletedCount
                        : removedRows.length - keptLive.length;
                } finally {
                    try {
                        await runTimed(`DROP TABLE ${tempTable}`);
                    } catch (dropError) {
                        logWarn(`Failed to drop temp table ${tempTable}`, {
                            scope: 'sqlite',
                            category: 'storage',
                            error: dropError,
                        });
                    }
                }
                return keptLive;
            };

            saveStep = 'rows';
            const saveRows = preparedRows ?? runToEnd(saveRowsPass(data, nowIso));
            saveStep = 'areas';
            await upsertBatch(
                'areas',
                [...AREA_UPSERT_COLUMNS],
                saveRows.areas.rows,
                AREA_UPSERT_UPDATE_CLAUSE,
                200,
                saveRows.areas.fingerprints,
                {
                    rev: AREA_UPSERT_COLUMNS.indexOf('rev'),
                    updatedAt: AREA_UPSERT_COLUMNS.indexOf('updatedAt'),
                },
            );

            saveStep = 'projects';
            await upsertBatch(
                'projects',
                [...PROJECT_UPSERT_COLUMNS],
                saveRows.projects.rows,
                PROJECT_UPSERT_UPDATE_CLAUSE,
                200,
                saveRows.projects.fingerprints,
                {
                    rev: PROJECT_UPSERT_COLUMNS.indexOf('rev'),
                    updatedAt: PROJECT_UPSERT_COLUMNS.indexOf('updatedAt'),
                },
            );

            const people = Array.isArray(data.people) ? data.people : [];
            saveStep = 'people';
            await upsertBatch(
                'people',
                [...PERSON_UPSERT_COLUMNS],
                saveRows.people.rows,
                PERSON_UPSERT_UPDATE_CLAUSE,
                200,
                saveRows.people.fingerprints,
                {
                    rev: PERSON_UPSERT_COLUMNS.indexOf('rev'),
                    updatedAt: PERSON_UPSERT_COLUMNS.indexOf('updatedAt'),
                },
            );

            saveStep = 'sections';
            await upsertBatch(
                'sections',
                [...SECTION_UPSERT_COLUMNS],
                saveRows.sections.rows,
                SECTION_UPSERT_UPDATE_CLAUSE,
                200,
                saveRows.sections.fingerprints,
                {
                    rev: SECTION_UPSERT_COLUMNS.indexOf('rev'),
                    updatedAt: SECTION_UPSERT_COLUMNS.indexOf('updatedAt'),
                },
            );

            saveStep = 'tasks';
            await upsertBatch(
                'tasks',
                [...TASK_UPSERT_COLUMNS],
                saveRows.tasks.rows,
                TASK_UPSERT_UPDATE_CLAUSE,
                200,
                saveRows.tasks.fingerprints,
                {
                    rev: TASK_UPSERT_COLUMNS.indexOf('rev'),
                    updatedAt: TASK_UPSERT_COLUMNS.indexOf('updatedAt'),
                },
            );

            saveStep = 'sync-task-ids';
            await syncIds('tasks', data.tasks.map((task) => task.id));
            saveStep = 'sync-section-ids';
            await syncIds('sections', data.sections.map((section) => section.id));
            saveStep = 'sync-project-ids';
            await syncIds('projects', data.projects.map((project) => project.id));
            saveStep = 'sync-area-ids';
            await syncIds('areas', data.areas.map((area) => area.id));
            saveStep = 'sync-people-ids';
            await syncIds('people', people.map((person) => person.id));

            const rawSavedFilters = data.settings?.savedFilters;


            let storedFilterList: SavedFilter[] | null | undefined;
            const readStoredFilterList = async () => {
                if (storedFilterList === undefined) {
                    const row = await timed(() => this.client.get<Record<string, unknown>>('SELECT data FROM settings WHERE id = 1'));
                    const stored = row?.data ? fromJson<AppData['settings']>(row.data, {}) : {};
                    storedFilterList = Array.isArray(stored.savedFilters) ? keepSavedFilters(stored.savedFilters) : null;
                }
                return storedFilterList;
            };

            const filterList = Array.isArray(rawSavedFilters) ? rawSavedFilters : await readStoredFilterList();
            const savedFilters = keepSavedFilters(filterList);


            const suppliedFilters = new Map((Array.isArray(filterList) ? filterList : []).map((filter) => [filter.id, filter]));
            saveStep = 'saved-filters';
            await upsertBatch(
                'saved_filters',
                SAVED_FILTER_UPSERT_COLUMNS,
                savedFilters.map((filter) => rawReadRow(suppliedFilters.get(filter.id) ?? filter, savedFilterSqliteRow(filter)).row),
                `name=excluded.name,
                 icon=excluded.icon,
                 view=excluded.view,
                 criteria=excluded.criteria,
                 sortBy=excluded.sortBy,
                 sortOrder=excluded.sortOrder,
                 groupBy=excluded.groupBy,
                 createdAt=excluded.createdAt,
                 updatedAt=excluded.updatedAt,
                 deletedAt=excluded.deletedAt`,
                200,
                undefined,
                { updatedAt: 9 },
            );
            saveStep = 'sync-saved-filter-ids';


            const keptFilterRows = await syncIds('saved_filters', savedFilters.map((filter) => filter.id));
            const knownFilterVersions = nextKnownRows.get('saved_filters');
            const keptFilterRowById = new Map(keptFilterRows.map((row) => {
                knownFilterVersions?.set(String(row.id), this.knownRowVersionFromRow(row));
                return [String(row.id), row] as const;
            }));

            const settingsForSave = { ...(data.settings ?? {}) };
            if (Array.isArray(filterList)) {
                settingsForSave.savedFilters = keptFilterRowById.size > 0
                    ? restoreOmittedSavedFilters(
                        savedFilters,
                        (await readStoredFilterList()) ?? [],
                        [...keptFilterRowById.keys()],
                        (id) => this.mapSavedFilterRow(keptFilterRowById.get(id)!),
                    )
                    : savedFilters;
            } else {
                delete settingsForSave.savedFilters;
            }

            saveStep = 'settings';
            const projectedSettingsJson = toJson(settingsForSave);
            const rawSettingsJson = rawReadSettingsJson(data.settings, projectedSettingsJson);
            const settingsJson = rawSettingsJson === undefined ? projectedSettingsJson : rawSettingsJson;
            nextSave.settingsJson = settingsJson;
            if (previousSave?.settingsJson !== settingsJson) {
                stats.settingsWritten = true;
                await runTimed(
                    'INSERT INTO settings (id, data) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET data=excluded.data',
                    [settingsJson]
                );
            }

            saveStep = 'before-commit';
            await this.beforeCommit({ data });
            if (options?.beforeCommit) await options.beforeCommit();

            saveStep = 'commit';
            const commitStartedAt = Date.now();
            await runTimed('COMMIT');
            stats.commitMs = Date.now() - commitStartedAt;
            this.lastSavedFingerprints = nextSave;
            this.lastKnownRowVersions = nextKnownRows;
            this.lastSaveDataStats = stats;
            if (token) this.readTokens.set(data, { epoch: token.epoch, generation: this.generation });
        } catch (error) {
            await this.client.run('ROLLBACK').catch((rollbackError) => {
                logWarn('SQLite saveData rollback failed', {
                    scope: 'sqlite',
                    category: 'storage',
                    error: rollbackError,
                    context: { step: saveStep },
                });
            });
            logWarn('SQLite saveData failed', {
                scope: 'sqlite',
                category: 'storage',
                error,
                context: this.buildSaveFailureContext(data, saveStep),
            });
            throw error;
        }
        for (const { table, count } of keptLiveRows) {
            logWarn('SQLite save kept live rows the snapshot omitted', {
                scope: 'sqlite',
                category: 'storage',
                context: {
                    releaseCheck: 'v1.3.3/sqlite-kept-omitted-live-rows',
                    table,
                    count,
                },
            });
        }
        if (expiredTombstonesPruned > 0) {
            logInfo('SQLite final tombstone expiry persisted', {
                scope: 'sqlite',
                category: 'storage',
                context: {
                    releaseCheck: 'v1.3.0/sqlite-final-tombstone-expiry',
                    count: expiredTombstonesPruned,
                    outcome: 'pruned',
                },
            });
        }
    }


    async getCalendarSyncEntry(taskId: string, platform: string): Promise<CalendarSyncEntry | null> {
        return this.exclusive('getCalendarSyncEntry', () => this.getCalendarSyncEntryNow(taskId, platform));
    }

    private async getCalendarSyncEntryNow(taskId: string, platform: string): Promise<CalendarSyncEntry | null> {
        await this.ensureSchemaNow();
        const row = await this.client.get<{
            task_id: string;
            calendar_event_id: string;
            calendar_id: string;
            platform: string;
            last_synced_at: string;
        }>('SELECT * FROM calendar_sync WHERE task_id = ? AND platform = ?', [taskId, platform]);
        if (!row) return null;
        return {
            taskId: row.task_id,
            calendarEventId: row.calendar_event_id,
            calendarId: row.calendar_id,
            platform: row.platform,
            lastSyncedAt: row.last_synced_at,
        };
    }

    async upsertCalendarSyncEntry(entry: CalendarSyncEntry): Promise<void> {
        return this.exclusive('upsertCalendarSyncEntry', () => this.upsertCalendarSyncEntryNow(entry));
    }

    private async upsertCalendarSyncEntryNow(entry: CalendarSyncEntry): Promise<void> {
        await this.ensureSchemaNow();
        this.noteWrite();
        await this.client.run(
            `INSERT INTO calendar_sync (task_id, calendar_event_id, calendar_id, platform, last_synced_at)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(task_id, platform) DO UPDATE SET
               calendar_event_id = excluded.calendar_event_id,
               calendar_id = excluded.calendar_id,
               last_synced_at = excluded.last_synced_at`,
            [entry.taskId, entry.calendarEventId, entry.calendarId, entry.platform, entry.lastSyncedAt]
        );
    }

    async deleteCalendarSyncEntry(taskId: string, platform: string): Promise<void> {
        return this.exclusive('deleteCalendarSyncEntry', () => this.deleteCalendarSyncEntryNow(taskId, platform));
    }

    private async deleteCalendarSyncEntryNow(taskId: string, platform: string): Promise<void> {
        await this.ensureSchemaNow();
        this.noteWrite();
        await this.client.run(
            'DELETE FROM calendar_sync WHERE task_id = ? AND platform = ?',
            [taskId, platform]
        );
    }

    async getAllCalendarSyncEntries(platform: string): Promise<CalendarSyncEntry[]> {
        return this.exclusive('getAllCalendarSyncEntries', () => this.getAllCalendarSyncEntriesNow(platform));
    }

    private async getAllCalendarSyncEntriesNow(platform: string): Promise<CalendarSyncEntry[]> {
        await this.ensureSchemaNow();
        const rows = await this.client.all<{
            task_id: string;
            calendar_event_id: string;
            calendar_id: string;
            platform: string;
            last_synced_at: string;
        }>('SELECT * FROM calendar_sync WHERE platform = ?', [platform]);
        return rows.map((row) => ({
            taskId: row.task_id,
            calendarEventId: row.calendar_event_id,
            calendarId: row.calendar_id,
            platform: row.platform,
            lastSyncedAt: row.last_synced_at,
        }));
    }
}
