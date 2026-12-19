import { repairMergedSyncReferences, type AppData } from '@mindwtr/core';
import { errorResponse } from './server-config';
import { loadAppDataOrError, writeCloudData } from './server-data-cache';
import { throwIfRequestAborted } from './server-storage';
import { validateAppData } from './server-validation';

export type CloudDocumentChange =
    | { kind: 'refuse'; response: Response }
    | { kind: 'unchanged'; response: Response }
    | {
        kind: 'write';
        beforeWrite?: (finalized: AppData) => Response | null;
        onWriteFailed?: () => void;
        afterDurableWrite?: () => void;
        respond: (finalized: AppData) => Response;
    };

export type CloudDocumentContext = {
    key: string;
    filePath: string;
    signal: AbortSignal;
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
        const change = plan(loaded, nowIso);
        if (change.kind !== 'write') return change.response;
        const finalized = finalize(loaded, nowIso);
        if ('error' in finalized) return finalized.error;
        const refusal = change.beforeWrite?.(finalized);
        if (refusal) return refusal;
        try {
            throwIfRequestAborted(context.signal);
            writeCloudData(context.filePath, finalized, { assertStorageRoot: context.assertStorageRoot });
        } catch (error) {
            change.onWriteFailed?.();
            throw error;
        }
        change.afterDurableWrite?.();
        return change.respond(finalized);
    });
}
