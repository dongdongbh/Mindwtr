import { describeCloudKitWritePlan, emptyCloudKitWriteBaseline, fitCloudKitWriteBaseline, forgetCloudKitVanishedRecords, isCloudKitChangeSetOwnUpload, isObjectRecord, isValidTimestamp, parseCloudKitWriteBaseline, parseSyncDocument,
    planCloudKitWrite, reconcileCloudKitWriteBaselineWithFullRead, recordCloudKitRowsDeleted, recordCloudKitRowsSaved,
    serializeCloudKitWriteBaseline, toRemoteSyncDocument, trimCloudKitWriteBaseline, type AppData, type CloudKitWriteBaseline,
    type CloudKitWriteBaselineFit, type CloudKitWriteComparedFields } from '@mindwtr/core';

export type NativeCloudKitRecordType = 'MindwtrTask' | 'MindwtrProject' | 'MindwtrSection'
    | 'MindwtrArea' | 'MindwtrPerson' | 'MindwtrSettings';
export type NativeCloudKitRequest =
    | { op: 'accountStatus' | 'ensureZone' | 'ensureSubscription' }
    | { op: 'fetchAllRecords'; recordType: NativeCloudKitRecordType }
    | { op: 'fetchChanges' | 'fetchChangedIDs'; changeToken: string | null }
    | { op: 'saveRecords'; recordType: NativeCloudKitRecordType; recordsJSON: string }
    | { op: 'deleteRecords'; recordType: NativeCloudKitRecordType; recordIDs: string[] };
export type NativeCloudKitCall = (request: NativeCloudKitRequest, signal: AbortSignal) => Promise<string>;
export type NativeCloudKitAccountStatus = 'available' | 'noAccount' | 'restricted' | 'temporarilyUnavailable' | 'unknown';
type Options = { signal?: AbortSignal; activationProbe?: boolean };
export type NativeCloudKitBaselineStore = { load(): Promise<string | null>; save(value: string): Promise<void> };
export type NativeCloudKitReadPositionStore = NativeCloudKitBaselineStore & { clear(): Promise<void> };
export type NativeCloudKitReadOutcome = 'first-read' | 'unchanged' | 'changed' | 'token-expired' | 'zone-gone' | 'probe-kept';
export type NativeCloudKitRecordsOptions = {
    baselineStore?: NativeCloudKitBaselineStore;
    readPositionStore?: NativeCloudKitReadPositionStore;
    onWriteCompared?: (fields: CloudKitWriteComparedFields) => void;
    onBaselineTrimmed?: (fields: { baselineTrimmed: string }) => void;
    onReadChecked?: (fields: { outcome: NativeCloudKitReadOutcome; readPosition?: 'unavailable' }) => void;
};
const memoryStore = (): NativeCloudKitReadPositionStore => {
    let stored: string | null = null;
    return { load: async () => stored, save: async (value) => { stored = value; }, clear: async () => { stored = null; } };
};
type ChangeSet = {
    tokenExpired: boolean;
    changeToken: string | null;
    records: Record<string, Record<string, unknown>[]>;
    deletedIDs: Record<string, string[]>;
};
const changeSet = (value: unknown): ChangeSet => {
    if (!isObjectRecord(value) || typeof value.tokenExpired !== 'boolean'
        || (value.changeToken !== null && (typeof value.changeToken !== 'string' || !value.changeToken))
        || !isObjectRecord(value.records) || !isObjectRecord(value.deletedIDs)) return invalid();
    const changed: Record<string, Record<string, unknown>[]> = {};
    for (const [recordType, rows] of Object.entries(value.records)) changed[recordType] = records(rows);
    const deletedIDs: Record<string, string[]> = {};
    for (const [recordType, ids] of Object.entries(value.deletedIDs)) {
        if (!Array.isArray(ids) || ids.length > maximumRecords || !ids.every(validID)) return invalid();
        deletedIDs[recordType] = ids;
    }
    return { tokenExpired: value.tokenExpired, changeToken: value.changeToken, records: changed, deletedIDs };
};
const hasChanges = (changes: ChangeSet): boolean =>
    Object.values(changes.records).some((rows) => rows.length > 0)
    || Object.values(changes.deletedIDs).some((ids) => ids.length > 0);
const maximumBytes = 16 * 1024 * 1024;
const maximumRecords = 100_000;
const types = {
    tasks: 'MindwtrTask', projects: 'MindwtrProject', sections: 'MindwtrSection',
    areas: 'MindwtrArea', people: 'MindwtrPerson',
} satisfies Record<string, NativeCloudKitRecordType>;
const invalid = (): never => { throw new Error('Native CloudKit response is invalid or incomplete'); };
const boundedJSON = (value: string): string => {
    if (new TextEncoder().encode(value).byteLength > maximumBytes) return invalid();
    return value;
};
const validID = (id: unknown): id is string => typeof id === 'string' && id.trim().length > 0
    && new TextEncoder().encode(id).byteLength <= 4_096;
const abort = (signal: AbortSignal): void => {
    if (!signal.aborted) return;
    if (signal.reason instanceof Error) throw signal.reason;
    throw Object.assign(new Error('Native CloudKit operation cancelled'), { name: 'AbortError' });
};
const records = (value: unknown): Record<string, unknown>[] => {
    if (!Array.isArray(value) || value.length > maximumRecords) return invalid();
    const ids = new Set<string>();
    return value.map((row: unknown) => {
        if (!isObjectRecord(row) || !validID(row.id) || ids.has(row.id)) return invalid();
        ids.add(row.id); return row;
    });
};
const document = (value: unknown, source: 'local' | 'remote'): AppData => {
    if (!isObjectRecord(value) || !Array.isArray(value.tasks) || !Array.isArray(value.projects)
        || !Array.isArray(value.sections) || !Array.isArray(value.areas) || !isObjectRecord(value.settings)
        || (value.people !== undefined && !Array.isArray(value.people))) return invalid();
    for (const surface of ['tasks', 'projects', 'sections', 'areas', 'people']) {
        if (value[surface] !== undefined) records(value[surface]);
    }
    const parsed = parseSyncDocument(value, source);
    if (!parsed.ok) return invalid();
    return parsed.data;
};

const withRetryAfterInMessage = (error: unknown): unknown => {
    if (!(error instanceof Error)) return error;
    const seconds = (error as Error & { retryAfterSeconds?: unknown }).retryAfterSeconds;
    if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0 || /\[retryAfter=/.test(error.message)) return error;
    error.message = `${error.message} [retryAfter=${seconds}]`;
    return error;
};

export const createNativeCloudKitRecords = (call: NativeCloudKitCall, onSubscriptionFailure?: (error: unknown) => void,
    recordsOptions: NativeCloudKitRecordsOptions = {}) => {
    let subscribed = false;
    let uncommittedPosition: string | undefined;
    let probeRead: { position: string; remote: AppData } | undefined;
    const baselineStore = recordsOptions.baselineStore ?? memoryStore();
    const positionStore = recordsOptions.readPositionStore ?? memoryStore();
    const loadBaseline = async () => parseCloudKitWriteBaseline(await baselineStore.load().catch(() => null));
    const storeBaseline = async ({ baseline, trimmed }: CloudKitWriteBaselineFit): Promise<number> => {
        try { await baselineStore.save(serializeCloudKitWriteBaseline(baseline)); }
        catch { await baselineStore.save(serializeCloudKitWriteBaseline(emptyCloudKitWriteBaseline())); }
        return trimmed;
    };
    const reportTrimmed = (trimmed: number): void => {
        if (trimmed > 0) recordsOptions.onBaselineTrimmed?.({ baselineTrimmed: String(trimmed) });
    };
    const request = async (input: NativeCloudKitRequest, signal: AbortSignal): Promise<unknown> => {
        abort(signal);
        let raw: string;
        try { raw = await call(input, signal); }
        catch (error) { abort(signal); throw withRetryAfterInMessage(error); }
        abort(signal);
        if (typeof raw !== 'string') return invalid();
        return JSON.parse(boundedJSON(raw));
    };
    const done = async (input: NativeCloudKitRequest, signal: AbortSignal): Promise<void> => {
        if (await request(input, signal) !== null) return invalid();
    };
    const accountStatus = async (options: Options = {}): Promise<NativeCloudKitAccountStatus> => {
        const value = await request({ op: 'accountStatus' }, options.signal ?? new AbortController().signal);
        switch (value) {
        case 'available': case 'noAccount': case 'restricted': case 'temporarilyUnavailable': case 'unknown': return value;
        default: return invalid();
        }
    };
    const fullRead = async (signal: AbortSignal): Promise<AppData> => {
        const tasks = records(await request({ op: 'fetchAllRecords', recordType: types.tasks }, signal));
        const projects = records(await request({ op: 'fetchAllRecords', recordType: types.projects }, signal));
        const sections = records(await request({ op: 'fetchAllRecords', recordType: types.sections }, signal));
        const areas = records(await request({ op: 'fetchAllRecords', recordType: types.areas }, signal));
        const people = records(await request({ op: 'fetchAllRecords', recordType: types.people }, signal));
        const settingsRecords = records(await request({ op: 'fetchAllRecords', recordType: 'MindwtrSettings' }, signal));
        if (settingsRecords.length > 1) return invalid();
        const settings = settingsRecords[0];
        if (settings && (settings.id !== 'settings' || !isObjectRecord(settings.payload)
            || !isValidTimestamp(settings.updatedAt)
            || Object.keys(settings).some((field) => !['id', 'payload', 'updatedAt'].includes(field)))) return invalid();
        const remote = document({ tasks, projects, sections, areas, people, settings: settings ? settings.payload : {} }, 'remote');
        const remoteRows = {
            MindwtrTask: tasks, MindwtrProject: projects, MindwtrSection: sections, MindwtrArea: areas, MindwtrPerson: people,
            MindwtrSettings: settingsRecords,
        };
        reportTrimmed(await storeBaseline(trimCloudKitWriteBaseline(reconcileCloudKitWriteBaselineWithFullRead(await loadBaseline(), remoteRows), remoteRows)));
        return remote;
    };
    const forgetReadPosition = async (): Promise<void> => {
        uncommittedPosition = undefined;
        await positionStore.clear();
    };
    const startingPosition = async (signal: AbortSignal): Promise<string | undefined> => {
        try {
            return changeSet(await request({ op: 'fetchChangedIDs', changeToken: null }, signal)).changeToken ?? undefined;
        } catch {
            abort(signal);
            return undefined;
        }
    };
    const readEverything = async (signal: AbortSignal, outcome: NativeCloudKitReadOutcome): Promise<AppData> => {
        const position = await startingPosition(signal);
        recordsOptions.onReadChecked?.(position ? { outcome } : { outcome, readPosition: 'unavailable' });
        const remote = await fullRead(signal);
        uncommittedPosition = position;
        return remote;
    };
    const adoptOwnUploadPosition = async (baseline: CloudKitWriteBaseline, signal: AbortSignal): Promise<void> => {
        const position = uncommittedPosition ?? await positionStore.load().catch(() => null);
        if (!position) return;
        let changes: ChangeSet;
        try { changes = changeSet(await request({ op: 'fetchChanges', changeToken: position }, signal)); }
        catch { abort(signal); return; }
        if (!changes.tokenExpired && changes.changeToken && isCloudKitChangeSetOwnUpload(baseline, changes)) {
            uncommittedPosition = changes.changeToken;
        }
    };
    const changedRead = async (signal: AbortSignal): Promise<AppData | null> => {
        const saved = await positionStore.load().catch(() => null);
        if (!saved) return readEverything(signal, 'first-read');
        let changes: ChangeSet;
        try {
            changes = changeSet(await request({ op: 'fetchChangedIDs', changeToken: saved }, signal));
        } catch (error) {
            if ((error as { code?: unknown } | null)?.code !== 'ERR_CLOUDKIT_ZONE_GONE') throw error;
            await forgetReadPosition();
            await baselineStore.save(serializeCloudKitWriteBaseline(emptyCloudKitWriteBaseline()));
            await done({ op: 'ensureZone' }, signal);
            return readEverything(signal, 'zone-gone');
        }
        if (changes.tokenExpired) {
            await forgetReadPosition();
            const remote = await readEverything(signal, 'token-expired');
            await baselineStore.save(serializeCloudKitWriteBaseline(forgetCloudKitVanishedRecords(await loadBaseline())));
            return remote;
        }
        if (changes.changeToken) uncommittedPosition = changes.changeToken;
        if (changes.changeToken && !hasChanges(changes)) {
            recordsOptions.onReadChecked?.({ outcome: 'unchanged' });
            return null;
        }
        recordsOptions.onReadChecked?.({ outcome: 'changed' });
        return fullRead(signal);
    };
    const keptProbeRead = async (kept: { position: string; remote: AppData }, signal: AbortSignal): Promise<AppData | null> => {
        let changes: ChangeSet;
        try { changes = changeSet(await request({ op: 'fetchChangedIDs', changeToken: kept.position }, signal)); }
        catch { abort(signal); return null; }
        if (changes.tokenExpired || !changes.changeToken || hasChanges(changes)) return null;
        uncommittedPosition = changes.changeToken;
        recordsOptions.onReadChecked?.({ outcome: 'probe-kept' });
        return kept.remote;
    };
    return {
        accountStatus,
        ensureReady: async (options: Options = {}): Promise<void> => {
            const signal = options.signal ?? new AbortController().signal;
            if (await accountStatus({ signal }) !== 'available') throw new Error('Native CloudKit account is unavailable');
            await done({ op: 'ensureZone' }, signal);
            if (subscribed) return;
            try {
                await done({ op: 'ensureSubscription' }, signal);
                subscribed = true;
            } catch (error) {
                abort(signal);
                onSubscriptionFailure?.(error);
            }
        },
        read: async (options: Options = {}): Promise<AppData | null> => {
            const signal = options.signal ?? new AbortController().signal;
            uncommittedPosition = undefined;
            const kept = probeRead;
            probeRead = undefined;
            if (!options.activationProbe) return (kept && await keptProbeRead(kept, signal)) || changedRead(signal);
            const remote = await changedRead(signal);
            if (remote && uncommittedPosition) probeRead = { position: uncommittedPosition, remote: JSON.parse(JSON.stringify(remote)) as AppData };
            uncommittedPosition = undefined;
            return remote;
        },
        commitReadPosition: async (): Promise<void> => {
            const position = uncommittedPosition;
            uncommittedPosition = undefined;
            if (position) await positionStore.save(position);
        },
        write: async (data: AppData, options: Options = {}): Promise<void> => {
            const signal = options.signal ?? new AbortController().signal;
            const probe = options.activationProbe ? probeRead : undefined;
            probeRead = undefined;
            if (probe) uncommittedPosition = probe.position;
            abort(signal);
            const snapshot = toRemoteSyncDocument(document(JSON.parse(boundedJSON(JSON.stringify(data))), 'local'));
            let baseline = await loadBaseline();
            const plan = planCloudKitWrite(snapshot, baseline, new Date().toISOString());
            recordsOptions.onWriteCompared?.(describeCloudKitWritePlan(plan));
            let trimmed = 0;
            const keep = async (next: CloudKitWriteBaseline): Promise<CloudKitWriteBaseline> => {
                const fit = fitCloudKitWriteBaseline(next, snapshot);
                trimmed += await storeBaseline(fit);
                return fit.baseline;
            };
            try {
                for (const save of plan.saves) {
                    const ids = new Set(save.rows.map((row) => row.id));
                    const conflicts = await request({ op: 'saveRecords', recordType: save.recordType, recordsJSON: boundedJSON(JSON.stringify(save.rows)) }, signal);
                    if (!Array.isArray(conflicts) || conflicts.length > ids.size
                        || !conflicts.every((id: unknown) => validID(id) && ids.has(id))
                        || new Set(conflicts).size !== conflicts.length) return invalid();
                    if (conflicts.length) throw new Error('Native CloudKit records conflicted; sync must retry');
                    baseline = await keep(recordCloudKitRowsSaved(baseline, save.recordType, save.rows));
                }
                for (const deletion of plan.deletes) {
                    await done({ op: 'deleteRecords', recordType: deletion.recordType, recordIDs: deletion.ids }, signal);
                    baseline = await keep(recordCloudKitRowsDeleted(baseline, deletion.recordType, deletion.ids));
                }
                if (plan.saves.length > 0 || plan.deletes.length > 0) await adoptOwnUploadPosition(baseline, signal);
                abort(signal);
                if (!probe) return;
                if (plan.saves.length === 0 && plan.deletes.length === 0) probeRead = probe;
                else if (uncommittedPosition && uncommittedPosition !== probe.position) probeRead = { position: uncommittedPosition, remote: snapshot };
            } finally {
                if (probe) uncommittedPosition = undefined;
                reportTrimmed(trimmed);
            }
        },
    };
};
