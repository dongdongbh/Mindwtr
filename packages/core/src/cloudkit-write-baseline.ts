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
        if (record[key] !== undefined) sorted[key] = canonical(record[key]);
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

const entryFor = (recordType: string, row: Record<string, unknown>): string => {
    if (recordType === CLOUDKIT_SETTINGS_RECORD_TYPE) {
        const payloadHash = hashOf(row.payload ?? null);
        return `${payloadHash}|${payloadHash}`;
    }
    return `${hashOf(row)}|${versionOf(row)}`;
};

const remoteVersionOf = (recordType: string, row: Record<string, unknown>): string => (
    recordType === CLOUDKIT_SETTINGS_RECORD_TYPE ? hashOf(row.payload ?? null) : versionOf(row)
);

const storedVersion = (entry: string): string => entry.slice(entry.indexOf('|') + 1);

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
            if (entry !== entryFor(recordType, row)) changed.push(row);
            if (row.purgedAt && PURGE_DELETED_RECORD_TYPES.has(recordType)) purged.push(row.id);
        }
        if (changed.length) saves.push({ recordType, rows: changed });
        if (purged.length) deletes.push({ recordType, ids: purged });
    }
    const settings = document.settings;
    if (settings && Object.keys(settings).length > 0) {
        totalRows += 1;
        const settingsRow: CloudKitRow = { id: CLOUDKIT_SETTINGS_RECORD_ID, payload: settings, updatedAt: nowIso };
        const known = baseline.entries[CLOUDKIT_SETTINGS_RECORD_TYPE]?.[CLOUDKIT_SETTINGS_RECORD_ID];
        if (known !== entryFor(CLOUDKIT_SETTINGS_RECORD_TYPE, settingsRow)) {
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
            else entries[row.id] = entryFor(recordType, row);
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
            const entry = known[row.id];
            next[row.id] = entry && entry !== CONFIRMED_DELETED && storedVersion(entry) === remoteVersionOf(recordType, row)
                ? entry
                : entryFor(recordType, row);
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
            const entry = known[row.id];
            if (!entry || entry === CONFIRMED_DELETED || storedVersion(entry) !== remoteVersionOf(recordType, row)) return false;
        }
    }
    for (const [recordType, ids] of Object.entries(changes.deletedIDs)) {
        const known = baseline.entries[recordType] ?? {};
        if (!ids.every((id) => known[id] === CONFIRMED_DELETED)) return false;
    }
    return true;
};
