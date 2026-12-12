import { fingerprintStableSyncJson } from './sync-helpers';

export const CLOUDKIT_WRITE_BASELINE_STORAGE_KEY = '@mindwtr_cloudkit_write_baseline_v1';
export const CLOUDKIT_READ_POSITION_STORAGE_KEY = '@mindwtr_cloudkit_read_position_v1';
export const CLOUDKIT_SETTINGS_RECORD_TYPE = 'MindwtrSettings';
export const CLOUDKIT_SETTINGS_RECORD_ID = 'settings';

const ENTITY_RECORD_TYPES = [
    ['tasks', 'MindwtrTask'],
    ['projects', 'MindwtrProject'],
    ['sections', 'MindwtrSection'],
    ['areas', 'MindwtrArea'],
    ['people', 'MindwtrPerson'],
] as const;
const PURGE_DELETED_RECORD_TYPES = new Set<string>(['MindwtrTask', 'MindwtrProject']);
const CONFIRMED_DELETED = 'deleted';
export const CLOUDKIT_SAVE_CHUNK_ROWS = 200;
const BASELINE_FORMAT_VERSION = 1;

export type CloudKitEntityRecordType = typeof ENTITY_RECORD_TYPES[number][1];
export type CloudKitDocumentRecordType = CloudKitEntityRecordType | typeof CLOUDKIT_SETTINGS_RECORD_TYPE;

type BaselineEntries = Record<string, Record<string, string>>;

export type CloudKitWriteBaseline = {
    readonly entries: BaselineEntries;
};

type CloudKitRow = Record<string, unknown> & { id: string };

export type CloudKitWriteDocument = {
    tasks?: readonly object[];
    projects?: readonly object[];
    sections?: readonly object[];
    areas?: readonly object[];
    people?: readonly object[];
    settings?: object | null;
};

export type CloudKitWritePlan = {
    saves: { recordType: CloudKitDocumentRecordType; rows: CloudKitRow[] }[];
    deletes: { recordType: CloudKitEntityRecordType; ids: string[] }[];
    sentRows: number;
    totalRows: number;
};

export type CloudKitWriteComparedFields = {
    outcome: 'skipped-unchanged' | 'written';
    sentRows: string;
    totalRows: string;
    deletedRows: string;
};

const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical);
    if (!value || typeof value !== 'object') return value;
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
        const field = record[key];
        if (field === undefined || field === null || (Array.isArray(field) && field.length === 0)) continue;
        sorted[key] = canonical(field);
    }
    return sorted;
};

const hashOf = (value: unknown): string =>
    fingerprintStableSyncJson(JSON.stringify(canonical(value))).replace('stable-v2:', '');

const versionOf = (row: Record<string, unknown>): string => hashOf({
    rev: row.rev ?? null,
    revBy: row.revBy ?? null,
    updatedAt: row.updatedAt ?? null,
    deletedAt: row.deletedAt ?? null,
    purgedAt: row.purgedAt ?? null,
});

const contentOf = (recordType: string, row: Record<string, unknown>): string => (
    recordType === CLOUDKIT_SETTINGS_RECORD_TYPE ? hashOf(row.payload ?? null) : hashOf(row)
);

const versionFor = (recordType: string, row: Record<string, unknown>): string => (
    recordType === CLOUDKIT_SETTINGS_RECORD_TYPE ? contentOf(recordType, row) : versionOf(row)
);

const SERVER_MATCHES_SENT = '=';
const RESEND_ONCE = '!';
const ACCEPT_SERVER_FORM = '~';

type ParsedEntry = { sent: string; version: string; server: string | undefined };

const parseEntry = (entry: string): ParsedEntry => {
    const [sent = '', version = '', server] = entry.split('|');
    return { sent, version, server };
};

const formatEntry = ({ sent, version, server }: ParsedEntry): string =>
    server === undefined ? `${sent}|${version}` : `${sent}|${version}|${server}`;

const entryFor = (recordType: string, row: Record<string, unknown>, server?: string): string =>
    formatEntry({ sent: contentOf(recordType, row), version: versionFor(recordType, row), server });

const serverEntryFor = (recordType: string, row: Record<string, unknown>): string =>
    entryFor(recordType, row, SERVER_MATCHES_SENT);

const reconcileEntry = (recordType: string, entry: string | undefined, row: CloudKitRow): string => {
    if (!entry || entry === CONFIRMED_DELETED) return serverEntryFor(recordType, row);
    const parsed = parseEntry(entry);
    const content = contentOf(recordType, row);
    const sameVersion = parsed.version === versionFor(recordType, row);
    if (parsed.sent === RESEND_ONCE) return entry;
    if (parsed.server === SERVER_MATCHES_SENT) return content === parsed.sent ? entry : serverEntryFor(recordType, row);
    if (parsed.server === ACCEPT_SERVER_FORM) {
        return sameVersion ? formatEntry({ ...parsed, server: content === parsed.sent ? SERVER_MATCHES_SENT : content }) : serverEntryFor(recordType, row);
    }
    if (parsed.server !== undefined) return content === parsed.server ? entry : serverEntryFor(recordType, row);
    if (content === parsed.sent) return formatEntry({ ...parsed, server: SERVER_MATCHES_SENT });
    return sameVersion ? formatEntry({ sent: RESEND_ONCE, version: parsed.version, server: RESEND_ONCE }) : serverEntryFor(recordType, row);
};

const matchesSent = (recordType: string, entry: string | undefined, row: CloudKitRow): boolean => {
    if (!entry || entry === CONFIRMED_DELETED) return false;
    const parsed = parseEntry(entry);
    const content = contentOf(recordType, row);
    if (content === parsed.sent || content === parsed.server) return true;
    return parsed.server === ACCEPT_SERVER_FORM && parsed.version === versionFor(recordType, row);
};

const isRow = (value: unknown): value is CloudKitRow => (
    !!value && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'string'
);

export const emptyCloudKitWriteBaseline = (): CloudKitWriteBaseline => ({ entries: {} });

export const parseCloudKitWriteBaseline = (raw: string | null | undefined): CloudKitWriteBaseline => {
    if (!raw) return emptyCloudKitWriteBaseline();
    try {
        const parsed = JSON.parse(raw) as { v?: unknown; entries?: unknown };
        if (parsed.v !== BASELINE_FORMAT_VERSION || !parsed.entries || typeof parsed.entries !== 'object') {
            return emptyCloudKitWriteBaseline();
        }
        const entries: BaselineEntries = {};
        for (const [recordType, ids] of Object.entries(parsed.entries as Record<string, unknown>)) {
            if (!ids || typeof ids !== 'object' || Array.isArray(ids)) return emptyCloudKitWriteBaseline();
            const typed: Record<string, string> = {};
            for (const [id, entry] of Object.entries(ids as Record<string, unknown>)) {
                if (typeof entry !== 'string') return emptyCloudKitWriteBaseline();
                typed[id] = entry;
            }
            entries[recordType] = typed;
        }
        return { entries };
    } catch {
        return emptyCloudKitWriteBaseline();
    }
};

export const serializeCloudKitWriteBaseline = (baseline: CloudKitWriteBaseline): string =>
    JSON.stringify({ v: BASELINE_FORMAT_VERSION, entries: baseline.entries });

export const planCloudKitWrite = (
    document: CloudKitWriteDocument,
    baseline: CloudKitWriteBaseline,
    nowIso: string,
): CloudKitWritePlan => {
    const saves: CloudKitWritePlan['saves'] = [];
    const deletes: CloudKitWritePlan['deletes'] = [];
    let totalRows = 0;
    for (const [surface, recordType] of ENTITY_RECORD_TYPES) {
        const known = baseline.entries[recordType] ?? {};
        const rows = (document[surface] ?? []).filter(isRow);
        totalRows += rows.length;
        const changed: CloudKitRow[] = [];
        const purged: string[] = [];
        for (const row of rows) {
            const entry = known[row.id];
            if (entry === CONFIRMED_DELETED && row.purgedAt) continue;
            if (!entry || parseEntry(entry).sent !== contentOf(recordType, row)) changed.push(row);
            if (row.purgedAt && PURGE_DELETED_RECORD_TYPES.has(recordType)) purged.push(row.id);
        }
        for (let start = 0; start < changed.length; start += CLOUDKIT_SAVE_CHUNK_ROWS) {
            saves.push({ recordType, rows: changed.slice(start, start + CLOUDKIT_SAVE_CHUNK_ROWS) });
        }
        if (purged.length) deletes.push({ recordType, ids: purged });
    }
    const settings = document.settings;
    if (settings && Object.keys(settings).length > 0) {
        totalRows += 1;
        const settingsRow: CloudKitRow = { id: CLOUDKIT_SETTINGS_RECORD_ID, payload: settings, updatedAt: nowIso };
        const known = baseline.entries[CLOUDKIT_SETTINGS_RECORD_TYPE]?.[CLOUDKIT_SETTINGS_RECORD_ID];
        if (!known || parseEntry(known).sent !== contentOf(CLOUDKIT_SETTINGS_RECORD_TYPE, settingsRow)) {
            saves.push({ recordType: CLOUDKIT_SETTINGS_RECORD_TYPE, rows: [settingsRow] });
        }
    }
    return {
        saves,
        deletes,
        sentRows: saves.reduce((sum, save) => sum + save.rows.length, 0),
        totalRows,
    };
};

export const isCloudKitWritePlanEmpty = (plan: CloudKitWritePlan): boolean =>
    plan.saves.length === 0 && plan.deletes.length === 0;

export const describeCloudKitWritePlan = (plan: CloudKitWritePlan): CloudKitWriteComparedFields => ({
    outcome: isCloudKitWritePlanEmpty(plan) ? 'skipped-unchanged' : 'written',
    sentRows: String(plan.sentRows),
    totalRows: String(plan.totalRows),
    deletedRows: String(plan.deletes.reduce((sum, deletion) => sum + deletion.ids.length, 0)),
});

const withEntries = (
    baseline: CloudKitWriteBaseline,
    recordType: string,
    update: (entries: Record<string, string>) => void,
): CloudKitWriteBaseline => {
    const entries = { ...(baseline.entries[recordType] ?? {}) };
    update(entries);
    return { entries: { ...baseline.entries, [recordType]: entries } };
};

export const recordCloudKitRowsSaved = (
    baseline: CloudKitWriteBaseline,
    recordType: CloudKitDocumentRecordType,
    rows: readonly CloudKitRow[],
    conflictIds: readonly string[] = [],
): CloudKitWriteBaseline => {
    const conflicted = new Set(conflictIds);
    return withEntries(baseline, recordType, (entries) => {
        for (const row of rows) {
            if (conflicted.has(row.id)) delete entries[row.id];
            else entries[row.id] = entryFor(recordType, row, entries[row.id]?.endsWith(`|${RESEND_ONCE}`) ? ACCEPT_SERVER_FORM : undefined);
        }
    });
};

export const recordCloudKitRowsDeleted = (
    baseline: CloudKitWriteBaseline,
    recordType: CloudKitEntityRecordType,
    ids: readonly string[],
): CloudKitWriteBaseline => withEntries(baseline, recordType, (entries) => {
    for (const id of ids) entries[id] = CONFIRMED_DELETED;
});

export const reconcileCloudKitWriteBaselineWithFullRead = (
    baseline: CloudKitWriteBaseline,
    remote: Readonly<Record<CloudKitDocumentRecordType, readonly unknown[]>>,
): CloudKitWriteBaseline => {
    const entries: BaselineEntries = {};
    for (const recordType of Object.keys(remote) as CloudKitDocumentRecordType[]) {
        const known = baseline.entries[recordType] ?? {};
        const next: Record<string, string> = {};
        const present = new Set<string>();
        for (const row of remote[recordType].filter(isRow)) {
            present.add(row.id);
            next[row.id] = reconcileEntry(recordType, known[row.id], row);
        }
        for (const [id, entry] of Object.entries(known)) {
            if (entry === CONFIRMED_DELETED && !present.has(id)) next[id] = entry;
        }
        entries[recordType] = next;
    }
    return { entries };
};

export const isCloudKitChangeSetOwnUpload = (
    baseline: CloudKitWriteBaseline,
    changes: {
        records: Readonly<Record<string, readonly unknown[]>>;
        deletedIDs: Readonly<Record<string, readonly string[]>>;
    },
): boolean => {
    for (const [recordType, rows] of Object.entries(changes.records)) {
        const known = baseline.entries[recordType] ?? {};
        for (const row of rows) {
            if (!isRow(row)) return false;
            if (!matchesSent(recordType, known[row.id], row)) return false;
        }
    }
    for (const [recordType, ids] of Object.entries(changes.deletedIDs)) {
        const known = baseline.entries[recordType] ?? {};
        if (!ids.every((id) => known[id] === CONFIRMED_DELETED)) return false;
    }
    return true;
};
