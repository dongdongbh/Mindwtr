import { repairMergedSyncReferences, type AppData } from '@mindwtr/core';
import { errorResponse, jsonResponse, logWarn } from './server-config';
import { loadAppDataOrError, readStoredDataSize, writeCloudData } from './server-data-cache';
import { LibraryTooLargeError, throwIfRequestAborted } from './server-storage';
import { validateAppData } from './server-validation';

export type CloudDocumentChange =
    | { kind: 'refuse'; response: Response }
    | { kind: 'unchanged'; response: Response }
    | {
        kind: 'write';
        allowedOverLibraryLimit?: boolean;
        beforeWrite?: (finalized: AppData) => Response | null;
        onWriteFailed?: () => void;
        afterDurableWrite?: () => void;
        respond: (finalized: AppData) => Response;
    };

export type CloudDocumentContext = {
    key: string;
    filePath: string;
    signal: AbortSignal;
    maxLibraryBytes: number;
    assertStorageRoot: () => void;
    withWriteLock: (key: string, handler: () => Promise<Response>) => Promise<Response>;
};

export type FinalizeCloudDocument = (data: AppData, nowIso: string) => AppData | { error: Response };

export type CloudDocumentPlan = (data: AppData, nowIso: string) => CloudDocumentChange;

export type FinalizeCloudDataForWriteOptions = {
    rejectInvalidBeforeRepair?: boolean;
};

export const FINALIZE_REJECT_INVALID_REST_WRITE: FinalizeCloudDataForWriteOptions = {
    rejectInvalidBeforeRepair: true,
};

export function finalizeCloudDataForWrite(
    data: AppData,
    nowIso: string,
    options: FinalizeCloudDataForWriteOptions = {},
): AppData | { error: Response } {
    if (options.rejectInvalidBeforeRepair) {
        const initialValidation = validateAppData(data);
        if (!initialValidation.ok) {
            return { error: errorResponse(initialValidation.error, 400) };
        }
    }
    const repaired = repairMergedSyncReferences(data, nowIso);
    const validated = validateAppData(repaired);
    if (!validated.ok) {
        return { error: errorResponse(validated.error, 400) };
    }
    return repaired;
}

export const finalizeWith = (options: FinalizeCloudDataForWriteOptions = {}): FinalizeCloudDocument => (
    (data, nowIso) => finalizeCloudDataForWrite(data, nowIso, options)
);

const API_PERCENT_OF_DEVICE_LIMIT = 90;

const libraryLimitForApiWrites = (deviceLimitBytes: number): number => (
    Math.floor((deviceLimitBytes * API_PERCENT_OF_DEVICE_LIMIT) / 100)
);

const refuseLibraryGrowth = (deviceLimitBytes: number): Response => {
    const limitBytes = libraryLimitForApiWrites(deviceLimitBytes);
    logWarn('Cloud refused a write over the library size limit', {
        releaseCheck: 'v1.4.2/cloud-library-size-limit',
        outcome: 'refused',
    });
    return jsonResponse({
        error: `Library too large for API writes: the limit is ${limitBytes} bytes. Devices can still sync up to ${deviceLimitBytes} bytes`,
        limitBytes,
    }, { status: 413 });
};

export async function changeCloudDocument(
    context: CloudDocumentContext,
    finalize: FinalizeCloudDocument,
    plan: CloudDocumentPlan,
): Promise<Response> {
    return await context.withWriteLock(context.key, async () => {
        throwIfRequestAborted(context.signal);
        const loaded = loadAppDataOrError(context.filePath);
        if ('error' in loaded) return loaded.error;
        const nowIso = new Date().toISOString();
        const taskCountBefore = loaded.tasks.length;
        const change = plan(loaded, nowIso);
        if (change.kind !== 'write') return change.response;
        const finalized = finalize(loaded, nowIso);
        if ('error' in finalized) return finalized.error;
        const refusal = change.beforeWrite?.(finalized);
        if (refusal) return refusal;
        const mayPassLimit = change.allowedOverLibraryLimit && finalized.tasks.length <= taskCountBefore;
        try {
            throwIfRequestAborted(context.signal);
            writeCloudData(context.filePath, finalized, {
                assertStorageRoot: context.assertStorageRoot,
                maxBytes: mayPassLimit
                    ? undefined
                    : Math.max(libraryLimitForApiWrites(context.maxLibraryBytes), readStoredDataSize(context.filePath)),
            });
        } catch (error) {
            change.onWriteFailed?.();
            if (error instanceof LibraryTooLargeError) return refuseLibraryGrowth(context.maxLibraryBytes);
            throw error;
        }
        change.afterDurableWrite?.();
        return change.respond(finalized);
    });
}
