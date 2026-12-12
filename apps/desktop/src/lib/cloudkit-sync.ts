


import {
    CLOUDKIT_ATTACHMENT_RECORD_TYPE,
    CLOUDKIT_WRITE_BASELINE_STORAGE_KEY,
    describeCloudKitWritePlan,
    fitCloudKitWriteBaseline,
    isCloudKitWritePlanEmpty,
    parseCloudKitRetryAfterMs,
    parseCloudKitWriteBaseline,
    planCloudKitWrite,
    reconcileCloudKitWriteBaselineWithFullRead,
    recordCloudKitRowsDeleted,
    recordCloudKitRowsSaved,
    serializeCloudKitWriteBaseline,
    trimCloudKitWriteBaseline,
    type AppData,
    type CloudKitWriteBaseline,
    type CloudKitWriteBaselineFit,
} from '@mindwtr/core';
import { isTauriRuntime } from './runtime';
import { logInfo, logWarn, logError } from './app-log';
import { invokeNative as invokeTauriNative } from './tauri-invoke';

const invokeNative = async <T>(command: string, args?: Record<string, unknown>): Promise<T> => {
    try {
        return await invokeTauriNative<T>(command, args);
    } catch (error) {
        const retryAfterMs = parseCloudKitRetryAfterMs(error);
        if (retryAfterMs !== null) {
            void logInfo('CloudKit retry interval received', {
                scope: 'cloudkit',
                force: true,
                extra: { releaseCheck: 'v1.3.3/cloudkit-retry-hint', operation: command, retryAfterMs },
            });
        }
        throw error;
    }
};


type ChangeResult = {
    records: Record<string, Array<Record<string, unknown>>>;
    deletedIDs: Record<string, string[]>;
    changeToken?: string;
    tokenExpired?: boolean;
};

type AccountStatus = 'available' | 'noAccount' | 'restricted' | 'temporarilyUnavailable' | 'unknown' | 'unsupported';

export const CLOUDKIT_ATTACHMENT_NOT_FOUND_CODE = 'ERR_CLOUDKIT_ATTACHMENT_NOT_FOUND';

export class CloudKitAttachmentNotFoundError extends Error {
    readonly code = CLOUDKIT_ATTACHMENT_NOT_FOUND_CODE;

    constructor(message = 'CloudKit attachment is no longer available', cause?: unknown) {
        super(message);
        this.name = 'CloudKitAttachmentNotFoundError';
        if (cause !== undefined) {
            (this as Error & { cause?: unknown }).cause = cause;
        }
    }
}

const getCloudKitErrorCode = (error: unknown): string | null => {
    if (!error || typeof error !== 'object' || !('code' in error)) return null;
    return typeof error.code === 'string' ? error.code : null;
};

const getCloudKitErrorMessage = (error: unknown): string | undefined => {
    if (error instanceof Error) return error.message;
    if (!error || typeof error !== 'object' || !('message' in error)) return undefined;
    return typeof error.message === 'string' ? error.message : undefined;
};

export const isCloudKitAttachmentNotFoundError = (
    error: unknown,
): boolean => (
    error instanceof CloudKitAttachmentNotFoundError
    || getCloudKitErrorCode(error) === CLOUDKIT_ATTACHMENT_NOT_FOUND_CODE
);

export type CloudKitAttachmentMetadata = {
    recordName?: string;
    attachmentId: string;
    ownerType: 'task' | 'project';
    ownerId: string;
    title: string;
    mimeType?: string;
    size?: number;
    fileHash?: string;
    updatedAt: string;
    deletedAt?: string;
    filePath?: string;
};


const RECORD_TYPES = {
    task: 'MindwtrTask',
    project: 'MindwtrProject',
    section: 'MindwtrSection',
    area: 'MindwtrArea',
    person: 'MindwtrPerson',
    settings: 'MindwtrSettings',
} as const;


const CLOUDKIT_CHANGE_TOKEN_KEY = '@mindwtr_cloudkit_change_token';
const CLOUDKIT_SEEDED_KEY = '@mindwtr_cloudkit_seeded';
const CLOUDKIT_ZONE_CREATED_KEY = '@mindwtr_cloudkit_zone_created';
const CLOUDKIT_TOKEN_RESET_KEY = '@mindwtr_cloudkit_token_reset_v1';


const isMacOS = (): boolean => {
    if (typeof navigator === 'undefined') return false;
    const src = `${navigator.platform || ''} ${navigator.userAgent || ''}`.toLowerCase();
    return src.includes('mac');
};

export const isCloudKitAvailable = (): boolean => {
    return isTauriRuntime() && isMacOS();
};


export const getCloudKitAccountStatus = async (): Promise<AccountStatus> => {
    if (!isCloudKitAvailable()) return 'unsupported';
    try {
        return (await invokeNative<string>('cloudkit_account_status')) as AccountStatus;
    } catch {
        return 'unknown';
    }
};


export const ensureCloudKitReady = async (): Promise<void> => {
    if (!isCloudKitAvailable()) {
        throw new Error('CloudKit is not available on this platform');
    }

    const zoneCreated = localStorage.getItem(CLOUDKIT_ZONE_CREATED_KEY);
    if (!zoneCreated) {
        await invokeNative('cloudkit_ensure_zone');
        localStorage.setItem(CLOUDKIT_ZONE_CREATED_KEY, '1');
        void logInfo('CloudKit zone created', { scope: 'cloudkit' });
    }

    try {
        await invokeNative('cloudkit_ensure_subscription');
        await invokeNative('cloudkit_register_for_notifications');
    } catch (error) {

        void logWarn('CloudKit subscription setup failed (non-fatal)', {
            scope: 'cloudkit',
            extra: { error: error instanceof Error ? error.message : String(error) },
        });
    }
};


const loadWriteBaseline = (): CloudKitWriteBaseline =>
    parseCloudKitWriteBaseline(localStorage.getItem(CLOUDKIT_WRITE_BASELINE_STORAGE_KEY));

const WRITE_BASELINE_MAX_BYTES = 2 * 1024 * 1024;

const storeWriteBaseline = ({ baseline, trimmed }: CloudKitWriteBaselineFit): number => {
    try {
        localStorage.setItem(CLOUDKIT_WRITE_BASELINE_STORAGE_KEY, serializeCloudKitWriteBaseline(baseline));
    } catch {
        localStorage.removeItem(CLOUDKIT_WRITE_BASELINE_STORAGE_KEY);
    }
    return trimmed;
};

const reportWriteBaselineTrimmed = (trimmed: number): void => {
    if (trimmed === 0) return;
    void logWarn('CloudKit upload list trimmed to fit device storage', {
        scope: 'cloudkit',
        force: true,
        extra: { releaseCheck: 'v1.4.0/cloudkit-changed-rows-write', baselineTrimmed: String(trimmed) },
    });
};

export const clearCloudKitWriteBaseline = (): void => {
    localStorage.removeItem(CLOUDKIT_WRITE_BASELINE_STORAGE_KEY);
};

let uncommittedChangeToken: string | undefined;
let uncommittedTokenReset = false;
let uncommittedReadReturnedRecords = false;

export const commitCloudKitChangeToken = (): void => {
    if (uncommittedChangeToken !== undefined) localStorage.setItem(CLOUDKIT_CHANGE_TOKEN_KEY, uncommittedChangeToken);
    if (uncommittedTokenReset) localStorage.setItem(CLOUDKIT_TOKEN_RESET_KEY, '1');
    uncommittedChangeToken = undefined;
    uncommittedTokenReset = false;
    uncommittedReadReturnedRecords = false;
};

const DOCUMENT_RECORD_TYPES: ReadonlySet<string> = new Set(Object.values(RECORD_TYPES));

const isOwnUploadEcho = (
    result: ChangeResult,
    written: Map<string, Map<string, Record<string, unknown>>>,
    purged: Map<string, Set<string>>,
): boolean => {
    for (const [recordType, records] of Object.entries(result.records ?? {})) {
        if (!DOCUMENT_RECORD_TYPES.has(recordType)) continue;
        for (const record of records) {
            const own = typeof record.id === 'string' ? written.get(recordType)?.get(record.id) : undefined;
            if (!own || own.updatedAt !== record.updatedAt || (own.rev ?? null) !== (record.rev ?? null)) return false;
        }
    }
    for (const [recordType, ids] of Object.entries(result.deletedIDs ?? {})) {
        if (!DOCUMENT_RECORD_TYPES.has(recordType)) continue;
        if (!ids.every((id) => purged.get(recordType)?.has(id))) return false;
    }
    return true;
};

export const readRemoteCloudKit = async (): Promise<AppData | null> => {
    if (!isCloudKitAvailable()) return null;
    remoteEmptyRecordTypes.clear();

    try {
        uncommittedChangeToken = undefined;
        if (uncommittedReadReturnedRecords) {
            uncommittedReadReturnedRecords = false;
            void logInfo('CloudKit re-read changes that an earlier read did not keep', {
                scope: 'cloudkit',
                force: true,
                extra: { releaseCheck: 'v1.3.10/desktop-cloudkit-token-after-merge', outcome: 'reread' },
            });
        }
        uncommittedTokenReset = !localStorage.getItem(CLOUDKIT_TOKEN_RESET_KEY);
        const savedChangeToken = localStorage.getItem(CLOUDKIT_CHANGE_TOKEN_KEY);
        if (uncommittedTokenReset && savedChangeToken) {
            void logInfo('CloudKit reads every record once to recover changes an older version skipped', {
                scope: 'cloudkit',
                force: true,
                extra: { releaseCheck: 'v1.3.10/desktop-cloudkit-token-after-merge', outcome: 'reset' },
            });
        }
        const changeToken = savedChangeToken;


        if (changeToken) {
            const result = await invokeNative<ChangeResult>('cloudkit_fetch_changes', {
                changeToken,
            });

            if (result.tokenExpired) {
                void logInfo('CloudKit change token expired; doing full fetch', {
                    scope: 'cloudkit',
                });
                localStorage.removeItem(CLOUDKIT_CHANGE_TOKEN_KEY);
                return await fullFetch(true);
            }


            if (result.changeToken) {
                uncommittedChangeToken = result.changeToken;
            }


            const hasChanges =
                Object.values(result.records).some((arr) => arr.length > 0) ||
                Object.values(result.deletedIDs).some((arr) => arr.length > 0);

            if (!hasChanges && !uncommittedTokenReset) return null;


            return await fullFetch();
        }


        return await fullFetch(true);
    } catch (error) {
        void logError(error instanceof Error ? error : new Error(String(error)), {
            scope: 'cloudkit',
            extra: { operation: 'readRemote' },
        });
        throw error;
    }
};


const remoteEmptyRecordTypes = new Set<string>();

const saveRecordsOfType = async (
    recordType: string,
    records: unknown[],
    assumeNew: boolean,
): Promise<{ conflictIDs: string[]; savedCount?: number }> =>
    await invokeNative<{ conflictIDs: string[]; savedCount?: number }>('cloudkit_save_records', {
        recordType,
        recordsJson: JSON.stringify(records),
        assumeNew,
    });

export const writeRemoteCloudKit = async (data: AppData): Promise<void> => {
    if (!isCloudKitAvailable()) return;

    try {
        const allTasks = Array.isArray(data.tasks) ? data.tasks : [];
        const allProjects = Array.isArray(data.projects) ? data.projects : [];
        const allSections = Array.isArray(data.sections) ? data.sections : [];
        const allAreas = Array.isArray(data.areas) ? data.areas : [];
        const allPeople = Array.isArray(data.people) ? data.people : [];

        let baseline = loadWriteBaseline();
        const plan = planCloudKitWrite(
            { tasks: allTasks, projects: allProjects, sections: allSections, areas: allAreas, people: allPeople, settings: data.settings },
            baseline,
            new Date().toISOString(),
        );
        void logInfo('CloudKit upload compared with the last confirmed save', {
            scope: 'cloudkit',
            force: true,
            extra: { releaseCheck: 'v1.4.0/cloudkit-changed-rows-write', ...describeCloudKitWritePlan(plan) },
        });
        if (isCloudKitWritePlanEmpty(plan)) return;

        const typesFoundEmpty = new Set(remoteEmptyRecordTypes);
        remoteEmptyRecordTypes.clear();
        const document = { tasks: allTasks, projects: allProjects, sections: allSections, areas: allAreas, people: allPeople };
        let trimmed = 0;
        const keep = (next: CloudKitWriteBaseline): CloudKitWriteBaseline => {
            const fit = fitCloudKitWriteBaseline(next, document, WRITE_BASELINE_MAX_BYTES);
            trimmed += storeWriteBaseline(fit);
            return fit.baseline;
        };
        const saveResults: { conflictIDs: string[]; savedCount?: number }[] = [];
        try {
            for (const save of plan.saves) {
                const result = await saveRecordsOfType(save.recordType, save.rows, typesFoundEmpty.has(save.recordType));
                saveResults.push(result);
                baseline = keep(recordCloudKitRowsSaved(baseline, save.recordType, save.rows, result.conflictIDs ?? []));
            }
            await Promise.all(plan.deletes.map(async (deletion) => {
                await invokeNative('cloudkit_delete_records', {
                    recordType: deletion.recordType,
                    recordIds: deletion.ids,
                });
                baseline = keep(recordCloudKitRowsDeleted(baseline, deletion.recordType, deletion.ids));
            }));
        } finally {
            reportWriteBaselineTrimmed(trimmed);
        }
        const settingsRecord = plan.saves.find((save) => save.recordType === RECORD_TYPES.settings)?.rows[0] ?? null;

        const allConflicts = saveResults.flatMap((r) => r.conflictIDs ?? []);
        const savedCount = saveResults.reduce((sum, r) => sum + (r.savedCount ?? 0), 0);
        if (savedCount > 0) {
            void logInfo('CloudKit records saved in small batches', {
                scope: 'cloudkit',
                force: true,
                extra: { releaseCheck: 'v1.3.4/cloudkit-small-save-batches', savedCount },
            });
        }

        if (allConflicts.length > 0) {
            void logWarn(`CloudKit save had ${allConflicts.length} conflicts (will resolve on next sync)`, {
                scope: 'cloudkit',
                extra: { conflictIDs: allConflicts.slice(0, 10).join(',') },
            });
        }


        if (allConflicts.length === 0) {
            const changeResult = await invokeNative<ChangeResult>('cloudkit_fetch_changes', {
                changeToken: uncommittedChangeToken ?? localStorage.getItem(CLOUDKIT_CHANGE_TOKEN_KEY) ?? null,
            });
            if (changeResult.changeToken && !changeResult.tokenExpired) {
                const written = new Map<string, Map<string, Record<string, unknown>>>([
                    [RECORD_TYPES.task, new Map(allTasks.map((row) => [row.id, row as unknown as Record<string, unknown>]))],
                    [RECORD_TYPES.project, new Map(allProjects.map((row) => [row.id, row as unknown as Record<string, unknown>]))],
                    [RECORD_TYPES.section, new Map(allSections.map((row) => [row.id, row as unknown as Record<string, unknown>]))],
                    [RECORD_TYPES.area, new Map(allAreas.map((row) => [row.id, row as unknown as Record<string, unknown>]))],
                    [RECORD_TYPES.person, new Map(allPeople.map((row) => [row.id, row as unknown as Record<string, unknown>]))],
                    [RECORD_TYPES.settings, new Map(settingsRecord ? [['settings', settingsRecord]] : [])],
                ]);
                const purged = new Map<string, Set<string>>([
                    [RECORD_TYPES.task, new Set(allTasks.filter((row) => row.purgedAt).map((row) => row.id))],
                    [RECORD_TYPES.project, new Set(allProjects.filter((row) => row.purgedAt).map((row) => row.id))],
                ]);
                if (isOwnUploadEcho(changeResult, written, purged)) {
                    uncommittedChangeToken = changeResult.changeToken;
                } else {
                    void logInfo('CloudKit kept unread changes from another device for the next sync', {
                        scope: 'cloudkit',
                        force: true,
                        extra: { releaseCheck: 'v1.3.10/desktop-cloudkit-token-after-merge', outcome: 'kept-unread' },
                    });
                }
            }
        }

        void logInfo('CloudKit write complete', {
            scope: 'cloudkit',
            extra: { conflicts: String(allConflicts.length), releaseCheck: 'v1.3.3/cloudkit-large-library-write' },
        });
    } catch (error) {
        void logError(error instanceof Error ? error : new Error(String(error)), {
            scope: 'cloudkit',
            extra: { operation: 'writeRemote' },
        });
        throw error;
    }
};


export const saveCloudKitAttachmentAsset = async (
    recordName: string,
    filePath: string,
    metadata: CloudKitAttachmentMetadata,
): Promise<CloudKitAttachmentMetadata> => {
    if (!isCloudKitAvailable()) throw new Error('CloudKit is not available on this platform');
    return await invokeNative<CloudKitAttachmentMetadata>('cloudkit_save_attachment_asset', {
        recordName,
        filePath,
        metadataJson: JSON.stringify(metadata),
    });
};

export const fetchCloudKitAttachmentAsset = async (
    recordName: string,
    targetPath: string,
): Promise<CloudKitAttachmentMetadata> => {
    if (!isCloudKitAvailable()) throw new Error('CloudKit is not available on this platform');
    try {
        return await invokeNative<CloudKitAttachmentMetadata>('cloudkit_fetch_attachment_asset', {
            recordName,
            targetPath,
        });
    } catch (error) {
        if (!isCloudKitAttachmentNotFoundError(error)) throw error;
        if (error instanceof CloudKitAttachmentNotFoundError) throw error;
        throw new CloudKitAttachmentNotFoundError(getCloudKitErrorMessage(error), error);
    }
};

export const deleteCloudKitAttachmentAssets = async (recordNames: string[]): Promise<void> => {
    if (!isCloudKitAvailable()) return;
    if (recordNames.length === 0) return;
    await invokeNative<boolean>('cloudkit_delete_records', {
        recordType: CLOUDKIT_ATTACHMENT_RECORD_TYPE,
        recordIds: recordNames,
    });
};

let seedingInFlight: Promise<void> | null = null;

export const seedCloudKitFromLocal = async (data: AppData): Promise<void> => {
    const seeded = localStorage.getItem(CLOUDKIT_SEEDED_KEY);
    if (seeded) return;

    if (seedingInFlight) {
        await seedingInFlight;
        return;
    }

    seedingInFlight = (async () => {
        void logInfo('Seeding CloudKit from local data', { scope: 'cloudkit' });
        localStorage.setItem(CLOUDKIT_SEEDED_KEY, '1');
        await writeRemoteCloudKit(data);
        void logInfo('CloudKit seed complete', { scope: 'cloudkit' });
    })();

    try {
        await seedingInFlight;
    } finally {
        seedingInFlight = null;
    }
};


export const consumePendingRemoteChange = async (): Promise<boolean> => {
    if (!isCloudKitAvailable()) return false;
    try {
        return await invokeNative<boolean>('cloudkit_consume_pending_remote_change');
    } catch {
        return false;
    }
};


async function fullFetch(needsBaselineToken = false): Promise<AppData> {
    if (needsBaselineToken) {
        uncommittedChangeToken = await invokeNative<ChangeResult>('cloudkit_fetch_changes', { changeToken: null })
            .then((result) => result.changeToken || undefined, () => undefined);
    }
    const [tasks, projects, sections, areas, people, settingsRecords] = await Promise.all([
        invokeNative<Array<Record<string, unknown>>>('cloudkit_fetch_all_records', { recordType: RECORD_TYPES.task }),
        invokeNative<Array<Record<string, unknown>>>('cloudkit_fetch_all_records', { recordType: RECORD_TYPES.project }),
        invokeNative<Array<Record<string, unknown>>>('cloudkit_fetch_all_records', { recordType: RECORD_TYPES.section }),
        invokeNative<Array<Record<string, unknown>>>('cloudkit_fetch_all_records', { recordType: RECORD_TYPES.area }),
        invokeNative<Array<Record<string, unknown>>>('cloudkit_fetch_all_records', { recordType: RECORD_TYPES.person }),
        invokeNative<Array<Record<string, unknown>>>('cloudkit_fetch_all_records', {
            recordType: RECORD_TYPES.settings,
        }),
    ]);

    const fetchedByType: Array<[string, unknown]> = [
        [RECORD_TYPES.task, tasks], [RECORD_TYPES.project, projects], [RECORD_TYPES.section, sections],
        [RECORD_TYPES.area, areas], [RECORD_TYPES.person, people], [RECORD_TYPES.settings, settingsRecords],
    ];
    for (const [recordType, records] of fetchedByType) {
        if (Array.isArray(records) && records.length === 0) remoteEmptyRecordTypes.add(recordType);
    }


    const asRows = (records: unknown): unknown[] => (Array.isArray(records) ? records : []);
    const remoteRows = {
        [RECORD_TYPES.task]: asRows(tasks),
        [RECORD_TYPES.project]: asRows(projects),
        [RECORD_TYPES.section]: asRows(sections),
        [RECORD_TYPES.area]: asRows(areas),
        [RECORD_TYPES.person]: asRows(people),
        [RECORD_TYPES.settings]: asRows(settingsRecords),
    };
    reportWriteBaselineTrimmed(storeWriteBaseline(trimCloudKitWriteBaseline(
        reconcileCloudKitWriteBaselineWithFullRead(loadWriteBaseline(), remoteRows),
        remoteRows,
        WRITE_BASELINE_MAX_BYTES,
    )));

    let settings: Record<string, unknown> = {};
    if (Array.isArray(settingsRecords) && settingsRecords.length > 0) {
        const settingsRecord = settingsRecords[0];
        if (settingsRecord?.payload && typeof settingsRecord.payload === 'object') {
            settings = settingsRecord.payload as Record<string, unknown>;
        }
    }


    uncommittedReadReturnedRecords = true;
    return {
        tasks: Array.isArray(tasks) ? tasks : [],
        projects: Array.isArray(projects) ? projects : [],
        sections: Array.isArray(sections) ? sections : [],
        areas: Array.isArray(areas) ? areas : [],
        people: Array.isArray(people) ? people : [],
        settings,
    } as unknown as AppData;
}
