import type { AppData, Attachment, PendingRemoteAttachmentDelete, Project, Task } from './types';
import { applyAttachmentPatches, normalizePendingRemoteDeletes, type LocalAttachmentPresence } from './attachment-transfer';
import { logInfo } from './logger';
import { awaitsReturnOfUnsentEdit, isWaitingContentNeverSent, staleContentHashOfUnsentEdit } from './attachment-change-detection';
import { isSha256Hex } from './attachment-hash';
import { isFileSyncGenerationCloudKey } from './attachment-paths';
import { getErrorStatus } from './sync-runtime-utils';
import { sanitizeAttachmentCloudKeyForSyncMerge } from './sync-normalization';

export const PENDING_REMOTE_ATTACHMENT_DELETE_MAX_ATTEMPTS = 12;
export const PENDING_REMOTE_ATTACHMENT_DELETE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;


export function settingsWithPurgedParentAttachmentDeletes(
    settings: AppData['settings'],
    tasks: readonly Task[],
    projects: readonly Project[],
    purgedTaskIds: ReadonlySet<string>,
    purgedProjectIds: ReadonlySet<string>,
): AppData['settings'] {
    const retained = new Set<string>();
    const deleted = new Set<string>();
    for (const task of tasks) {
        if (task.purgedAt) continue;
        for (const attachment of task.attachments ?? []) {
            if (attachment.kind !== 'file' || !attachment.cloudKey) continue;
            (purgedTaskIds.has(task.id) ? deleted : retained).add(attachment.cloudKey);
        }
    }
    for (const project of projects) {
        if (project.purgedAt) continue;
        for (const attachment of project.attachments ?? []) {
            if (attachment.kind !== 'file' || !attachment.cloudKey) continue;
            (purgedProjectIds.has(project.id) ? deleted : retained).add(attachment.cloudKey);
        }
    }
    const pending = new Map((settings.attachments?.pendingRemoteDeletes ?? []).map((entry) => [entry.cloudKey, entry]));
    let added = false;
    for (const cloudKey of deleted) {
        if (retained.has(cloudKey) || pending.has(cloudKey)) continue;
        pending.set(cloudKey, { cloudKey });
        added = true;
    }
    return added ? { ...settings, attachments: { ...settings.attachments,
        pendingRemoteDeletes: [...pending.values()] } } : settings;
}

export interface CleanupResult {
    orphanedCount: number;
    cleanedIds: string[];
    errors: Array<{ id: string; error: string }>;
}

export type AttachmentCleanupPolicyAttachment = Pick<Attachment, 'id' | 'uri'> & {
    deletedAt?: string | null;
    cloudKey?: string | null;
    localStatus?: Attachment['localStatus'] | null;
};
export type AttachmentCleanupPolicyData<T extends AttachmentCleanupPolicyAttachment> = {
    tasks: readonly { attachments?: readonly T[]; purgedAt?: string | null }[];
    projects: readonly { attachments?: readonly T[]; purgedAt?: string | null }[];
};

export function findOrphanedAttachments<T extends AttachmentCleanupPolicyAttachment>(appData: AttachmentCleanupPolicyData<T>): T[] {
    const allAttachments = new Map<string, T>();
    const activeReferenceIds = new Set<string>();

    for (const task of appData.tasks) {
        const taskPurged = Boolean(task.purgedAt);
        for (const attachment of task.attachments || []) {
            allAttachments.set(attachment.id, attachment);
            if (!taskPurged && !attachment.deletedAt) {
                activeReferenceIds.add(attachment.id);
            }
        }
    }

    for (const project of appData.projects) {
        const projectPurged = Boolean(project.purgedAt);
        for (const attachment of project.attachments || []) {
            allAttachments.set(attachment.id, attachment);
            if (!projectPurged && !attachment.deletedAt) {
                activeReferenceIds.add(attachment.id);
            }
        }
    }

    return Array.from(allAttachments.values()).filter((attachment) => !activeReferenceIds.has(attachment.id));
}


function findPurgedParentAttachmentIds(appData: AppData): Set<string> {
    const ids = new Set<string>();
    for (const task of appData.tasks) {
        if (!task.purgedAt) continue;
        for (const attachment of task.attachments || []) ids.add(attachment.id);
    }
    for (const project of appData.projects) {
        if (!project.purgedAt) continue;
        for (const attachment of project.attachments || []) ids.add(attachment.id);
    }
    return ids;
}


const attachmentHasFreshCleanupWork = (
    attachment: Attachment,
    parentPurged: boolean,
    pendingCloudKeys: ReadonlySet<string>,
    held: LiveAttachmentResourceReferences | null,
): boolean => {
    if (isRestoreUndoAttachmentHeld(attachment, held)) return false;
    if (parentPurged) return true;
    if (!attachment.deletedAt) return false;
    if (attachment.kind === 'file' && attachment.localStatus !== 'missing') return true;
    const cloudKey = sanitizeAttachmentCloudKeyForSyncMerge(attachment.cloudKey);
    return Boolean(cloudKey && !pendingCloudKeys.has(cloudKey));
};

export function hasFreshAttachmentCleanupWork(appData: AppData): boolean {
    const pendingRemoteDeletes = normalizePendingRemoteDeletes(appData.settings.attachments?.pendingRemoteDeletes);
    const held = heldRestoreUndoAttachments();


    if (
        pendingRemoteDeletes.some(
            (entry) => isFileSyncGenerationCloudKey(entry.cloudKey) && (entry.attempts ?? 0) === 0
                && !(held && isAttachmentCloudResourceReferenced(entry, held)),
        )
    ) {
        return true;
    }
    const pendingCloudKeys = new Set(pendingRemoteDeletes.map((entry) => entry.cloudKey));
    const hasWork = (attachments: readonly Attachment[] | undefined, parentPurged: boolean): boolean => (
        Boolean(attachments?.some((attachment) => attachmentHasFreshCleanupWork(attachment, parentPurged, pendingCloudKeys, held)))
    );
    return appData.tasks.some((task) => hasWork(task.attachments, Boolean(task.purgedAt)))
        || appData.projects.some((project) => hasWork(project.attachments, Boolean(project.purgedAt)));
}

export function findDeletedAttachmentsForFileCleanup<T extends AttachmentCleanupPolicyAttachment>(appData: AttachmentCleanupPolicyData<T>): T[] {
    const deleted = new Map<string, T>();

    for (const task of appData.tasks) {
        for (const attachment of task.attachments || []) {
            if (!attachment.deletedAt) continue;
            deleted.set(attachment.id, attachment);
        }
    }

    for (const project of appData.projects) {
        for (const attachment of project.attachments || []) {
            if (!attachment.deletedAt) continue;
            deleted.set(attachment.id, attachment);
        }
    }

    return Array.from(deleted.values());
}

export type LiveAttachmentResourceReferences = {
    localUris: ReadonlySet<string>;
    cloudKeys: ReadonlySet<string>;
};

export type AttachmentCleanupRemoteTarget = {
    cloudKey: string;
    title: string;
};

export type AttachmentCleanupRemoteDelete = (
    target: AttachmentCleanupRemoteTarget,
) => Promise<void>;

export type AttachmentCleanupLifecycleOptions = {
    appData: AppData;
    deleteLocalAttachment: (attachment: Attachment) => Promise<void | boolean>;
    deleteRemoteAttachment?: AttachmentCleanupRemoteDelete;
    resolveRemoteDeleteAttachment?: () => Promise<AttachmentCleanupRemoteDelete | undefined>;


    shouldRetainRemoteAttachment?: (target: AttachmentCleanupRemoteTarget) => boolean;
    canDeleteRemoteAttachment?: (target: AttachmentCleanupRemoteTarget) => boolean;
    now?: () => string;
    maxAttachmentTargets?: number;
    failedRemoteDeletesUseATry?: boolean;
    beforeEachAttachment?: () => void | Promise<void>;
    beforeEachRemoteDelete?: () => void | Promise<void>;
    isRemoteMissingError?: (error: unknown) => boolean;
    onRemoteAttachmentMissing?: (target: AttachmentCleanupRemoteTarget) => void;
    onRemoteDeleteError?: (target: AttachmentCleanupRemoteTarget, error: unknown) => void;
    onBatchLimitReached?: (info: { limit: number; total: number; fresh: number }) => void;
};

export type AttachmentCleanupLifecycleResult = {
    appData: AppData;
    orphanedAttachments: readonly Attachment[];
    processedOrphanedIds: ReadonlySet<string>;
    reachedBatchLimit: boolean;
    shouldInvalidateFastSyncState: boolean;
};

const isLocalSyncAbortError = (error: unknown): boolean => (
    error instanceof Error && error.name === 'LocalSyncAbort'
);


export function normalizeAttachmentCleanupUri(uri?: string): string | undefined {
    if (!uri) return undefined;
    if (/^https?:\/\//i.test(uri) || uri.startsWith('content://')) return undefined;
    let path = uri.replace(/^file:\/\//i, '').replace(/\\/g, '/');


    if (/^\/[a-z]:\//i.test(path)) path = path.slice(1);
    try {
        path = decodeURIComponent(path);
    } catch {

    }


    path = path.replace(
        /^\/private(?=\/var\/mobile\/Containers\/Data\/Application\/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\/)/,
        '',
    );
    return /^[a-z]:\//i.test(path) ? path.toLowerCase() : path;
}

export function findLiveAttachmentResourceReferences(appData: AttachmentCleanupPolicyData<AttachmentCleanupPolicyAttachment>): LiveAttachmentResourceReferences {
    const localUris = new Set<string>();
    const cloudKeys = new Set<string>();

    const collect = (attachments: readonly AttachmentCleanupPolicyAttachment[] | undefined, parentDeleted: boolean) => {
        if (parentDeleted) return;
        for (const attachment of attachments || []) {
            if (attachment.deletedAt) continue;
            const localUri = normalizeAttachmentCleanupUri(attachment.uri);
            if (localUri) localUris.add(localUri);

            const cloudKey = sanitizeAttachmentCloudKeyForSyncMerge(attachment.cloudKey);
            if (cloudKey) cloudKeys.add(cloudKey);
        }
    };

    for (const task of appData.tasks) {
        collect(task.attachments, Boolean(task.purgedAt));
    }

    for (const project of appData.projects) {
        collect(project.attachments, Boolean(project.purgedAt));
    }

    return { localUris, cloudKeys };
}

export function isAttachmentLocalResourceReferenced(
    attachment: Pick<Attachment, 'uri'>,
    references: LiveAttachmentResourceReferences,
): boolean {
    const localUri = normalizeAttachmentCleanupUri(attachment.uri);
    return Boolean(localUri && references.localUris.has(localUri));
}


export function shouldDeleteAttachmentLocalResource(
    attachment: Pick<AttachmentCleanupPolicyAttachment, 'uri' | 'deletedAt' | 'localStatus'>,
    references: LiveAttachmentResourceReferences,
): boolean {
    const alreadyStampedTombstone = Boolean(attachment.deletedAt) && attachment.localStatus === 'missing';
    return !alreadyStampedTombstone && !isAttachmentLocalResourceReferenced(attachment, references);
}

export function isAttachmentCloudResourceReferenced(
    attachment: Pick<Attachment, 'cloudKey'>,
    references: LiveAttachmentResourceReferences,
): boolean {
    return Boolean(attachment.cloudKey && references.cloudKeys.has(attachment.cloudKey));
}


let restoreUndoHold: LiveAttachmentResourceReferences | null = null;


export function holdRestoreUndoAttachments(references: LiveAttachmentResourceReferences): void {
    restoreUndoHold = references;
}

export function resetRestoreUndoAttachmentHold(): void {
    restoreUndoHold = null;
}

const heldRestoreUndoAttachments = (): LiveAttachmentResourceReferences | null => restoreUndoHold;

const isRestoreUndoAttachmentHeld = (
    attachment: Pick<Attachment, 'uri' | 'cloudKey'>,
    held: LiveAttachmentResourceReferences | null,
): boolean => Boolean(held) && (
    isAttachmentLocalResourceReferenced(attachment, held!)
    || isAttachmentCloudResourceReferenced({ cloudKey: sanitizeAttachmentCloudKeyForSyncMerge(attachment.cloudKey) }, held!)
);


export async function markMissingLocalAttachmentFiles(
    data: AppData,
    getLocalAttachmentPresence: (uri: string, attachment: Pick<Attachment, 'id'>) => Promise<LocalAttachmentPresence>,
): Promise<AppData> {
    const patches = new Map<string, Attachment>();
    for (const owner of [...data.tasks, ...data.projects]) {
        if (owner.deletedAt || owner.purgedAt) continue;
        for (const attachment of owner.attachments ?? []) {
            if (attachment.kind !== 'file' || attachment.deletedAt || attachment.localStatus === 'missing') continue;
            const uri = attachment.uri || '';
            if (!uri || /^https?:\/\//i.test(uri)) continue;
            const presence = await getLocalAttachmentPresence(uri, attachment).catch(() => 'unreadable' as const);
            if (presence === 'confirmed-not-found') patches.set(attachment.id, { ...attachment, localStatus: 'missing' });
        }
    }
    if (patches.size === 0) return data;
    try {
        logInfo('Restore marked attachments without a local file as missing', {
            scope: 'transfer',
            category: 'storage',
            context: { releaseCheck: 'v1.3.7/restore-attachment-presence', count: patches.size },
        });
    } catch {

    }
    return applyAttachmentPatches(data, patches);
}


const attachmentWithoutLostUpload = (attachment: Attachment, owner: Task | Project): Attachment => ({
    ...attachment,
    localStatus: 'missing',
    pendingContentUpload: undefined,
    staleContentHash: staleContentHashOfUnsentEdit(attachment, owner) ?? attachment.fileHash ?? attachment.staleContentHash,
    fileHash: undefined,
    contentRev: undefined,
    contentMtimeMs: undefined,
    contentSize: undefined,
});

export async function dropLostAttachmentUploads(
    data: AppData,
    isUploadSourceGone: (attachment: Attachment) => Promise<boolean>,
): Promise<{ data: AppData; dropped: Attachment[] }> {
    const patches = new Map<string, Attachment>();
    const dropped: Attachment[] = [];
    for (const owner of [...data.tasks, ...data.projects]) {
        for (const attachment of owner.attachments ?? []) {
            if (attachment.kind !== 'file' || attachment.deletedAt) continue;
            if (!attachment.cloudKey || attachment.pendingContentUpload !== true) continue;
            if (!await isUploadSourceGone(attachment)) continue;
            patches.set(attachment.id, attachmentWithoutLostUpload(attachment, owner));
            dropped.push(attachment);
        }
    }
    return { data: applyAttachmentPatches(data, patches), dropped };
}

const isChangedByAnotherDevice = (serverRow: Attachment, droppedUpload: Attachment): boolean => {
    const serverRev = serverRow.contentRev ?? 0;
    const droppedRev = droppedUpload.contentRev ?? 0;
    if (normalizedFileHash(serverRow) === normalizedFileHash(droppedUpload)) return false;
    return serverRev > droppedRev || (serverRev === droppedRev && !isWaitingContentNeverSent(droppedUpload));
};

export function preferServerVersionsToDroppedUploads(
    merged: AppData,
    serverData: AppData,
    droppedUploads: ReadonlyMap<string, Attachment>,
): { data: AppData; preferred: number } {
    const onServer = new Map([...serverData.tasks, ...serverData.projects]
        .flatMap((owner) => owner.attachments ?? [])
        .filter((attachment) => !attachment.deletedAt)
        .map((attachment) => [attachment.id, attachment]));
    let preferred = 0;
    const preferServerVersion = (attachment: Attachment): Attachment => {
        const droppedUpload = droppedUploads.get(attachment.id);
        const serverRow = onServer.get(attachment.id);
        if (!droppedUpload || !serverRow || !awaitsReturnOfUnsentEdit(attachment)) return attachment;
        if (!isChangedByAnotherDevice(serverRow, droppedUpload)) return attachment;
        preferred += 1;
        return { ...attachment, staleContentHash: droppedUpload.fileHash };
    };
    const inOwner = <T extends Task | Project>(owner: T): T => (
        owner.attachments ? { ...owner, attachments: owner.attachments.map(preferServerVersion) } : owner
    );
    const data = { ...merged, tasks: merged.tasks.map(inOwner), projects: merged.projects.map(inOwner) };
    return { data, preferred };
}

const collectLiveFileAttachments = (data: AppData): Attachment[] => [...data.tasks, ...data.projects]
    .filter((owner) => !owner.deletedAt)
    .flatMap((owner) => owner.attachments ?? [])
    .filter((attachment) => attachment.kind === 'file' && !attachment.deletedAt);

const normalizedFileHash = (attachment: Attachment): string => attachment.fileHash?.trim().toLowerCase() ?? '';

export async function leaveOutUploadsOnServer(
    data: AppData,
    serverData: AppData,
    canUpload: (attachment: Attachment) => Promise<boolean>,
): Promise<{ data: AppData; leftOut: number }> {
    const onServer = new Map(collectLiveFileAttachments(serverData).map((attachment) => [attachment.id, attachment]));
    const patches = new Map<string, Attachment>();
    for (const attachment of collectLiveFileAttachments(data)) {
        const serverCopy = onServer.get(attachment.id);
        if (!attachment.cloudKey || attachment.pendingContentUpload !== true) continue;
        if (serverCopy?.cloudKey !== attachment.cloudKey || !isSha256Hex(normalizedFileHash(attachment))) continue;
        if (normalizedFileHash(serverCopy) !== normalizedFileHash(attachment) || await canUpload(attachment)) continue;
        patches.set(attachment.id, { ...attachment, contentRev: serverCopy.contentRev, pendingContentUpload: undefined });
    }
    return { data: applyAttachmentPatches(data, patches), leftOut: patches.size };
}


export type AttachmentCleanupApplyResult = {
    lastCleanupAt: string;
    pendingRemoteDeletes?: readonly PendingRemoteAttachmentDelete[];
    orphanedAttachments?: readonly Attachment[];
    processedOrphanedIds?: Iterable<string>;
    reachedBatchLimit?: boolean;


    removableAttachmentIds?: Iterable<string>;


    processedFileTombstoneIds?: Iterable<string>;


    clearedCloudKeys?: Iterable<string>;
};

const parseTimestampMs = (value: unknown): number | null => {
    if (typeof value !== 'string' || value.trim().length === 0) return null;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
};

export function shouldRetainPendingRemoteAttachmentDelete(
    entry: PendingRemoteAttachmentDelete,
    nowIso: string,
): boolean {
    const attempts = typeof entry.attempts === 'number' && Number.isFinite(entry.attempts)
        ? Math.max(0, Math.floor(entry.attempts))
        : 0;
    if (attempts >= PENDING_REMOTE_ATTACHMENT_DELETE_MAX_ATTEMPTS) return false;

    const lastErrorMs = parseTimestampMs(entry.lastErrorAt);
    if (lastErrorMs === null) return true;
    const nowMs = parseTimestampMs(nowIso);
    if (nowMs === null) return true;
    return nowMs - lastErrorMs <= PENDING_REMOTE_ATTACHMENT_DELETE_MAX_AGE_MS;
}

export function prunePendingRemoteAttachmentDeletes(
    pendingRemoteDeletes: readonly PendingRemoteAttachmentDelete[] | undefined,
    nowIso: string,
): PendingRemoteAttachmentDelete[] {
    if (!pendingRemoteDeletes?.length) return [];
    return pendingRemoteDeletes.filter((entry) =>
        shouldRetainPendingRemoteAttachmentDelete(entry, nowIso)
    );
}

export function applyAttachmentCleanupResult(appData: AppData, result: AttachmentCleanupApplyResult): AppData {
    const removableIds = new Set(result.removableAttachmentIds ?? []);
    const processedFileTombstoneIds = new Set(result.processedFileTombstoneIds ?? []);
    const clearedCloudKeys = new Set(result.clearedCloudKeys ?? []);
    const markProcessed = (attachment: Attachment): Attachment => {
        let next = attachment;
        if (attachment.deletedAt && processedFileTombstoneIds.has(attachment.id) && attachment.localStatus !== 'missing') {
            next = { ...next, localStatus: 'missing' };
        }
        const cloudKey = sanitizeAttachmentCloudKeyForSyncMerge(next.cloudKey);
        if (next.deletedAt && cloudKey && clearedCloudKeys.has(cloudKey)) {
            next = { ...next, cloudKey: undefined, updatedAt: result.lastCleanupAt };
        }
        return next;
    };
    const parents = [...appData.tasks, ...appData.projects];
    const newlyMissingIds = new Set(parents.flatMap((parent) => (parent.attachments ?? [])
        .filter((attachment) => attachment.deletedAt && processedFileTombstoneIds.has(attachment.id) && attachment.localStatus !== 'missing')
        .map((attachment) => attachment.id)));
    const keptRows = parents.reduce((count, parent) => count
        + (parent.attachments ?? []).filter((attachment) => (!parent.purgedAt && removableIds.has(attachment.id))
            || (!attachment.deletedAt && newlyMissingIds.has(attachment.id))).length, 0);
    if (keptRows > 0) {
        try {
            logInfo('Attachment cleanup kept a row that shares a cleaned id', {
                scope: 'attachments', force: true, context: { releaseCheck: 'v1.4.1/attachment-cleanup-shared-id', keptRows },
            });
        } catch { }
    }
    const cleaned = removableIds.size > 0 || processedFileTombstoneIds.size > 0 || clearedCloudKeys.size > 0
        ? {
            ...appData,
            tasks: appData.tasks.map((task) => ({
                ...task,
                attachments: task.attachments
                    ?.filter((attachment) => !(task.purgedAt && removableIds.has(attachment.id)))
                    .map(markProcessed),
            })),
            projects: appData.projects.map((project) => ({
                ...project,
                attachments: project.attachments
                    ?.filter((attachment) => !(project.purgedAt && removableIds.has(attachment.id)))
                    .map(markProcessed),
            })),
        }
        : appData;
    const pendingRemoteDeletes = prunePendingRemoteAttachmentDeletes(
        result.pendingRemoteDeletes,
        result.lastCleanupAt,
    );
    const nextPendingRemoteDeletes = pendingRemoteDeletes.length
        ? pendingRemoteDeletes
        : undefined;

    return {
        ...cleaned,
        settings: {
            ...cleaned.settings,
            attachments: {
                ...cleaned.settings.attachments,
                lastCleanupAt: result.lastCleanupAt,
                pendingRemoteDeletes: nextPendingRemoteDeletes,
            },
        },
    };
}

export async function runAttachmentCleanupLifecycle(
    options: AttachmentCleanupLifecycleOptions,
): Promise<AttachmentCleanupLifecycleResult> {
    const held = heldRestoreUndoAttachments();
    const orphanedAttachments = findOrphanedAttachments(options.appData);
    const deletedAttachments = findDeletedAttachmentsForFileCleanup(options.appData);
    const cleanupTargets = new Map<string, Attachment>();

    for (const attachment of orphanedAttachments) if (!isRestoreUndoAttachmentHeld(attachment, held)) cleanupTargets.set(attachment.id, attachment);
    for (const attachment of deletedAttachments) if (!isRestoreUndoAttachmentHeld(attachment, held)) cleanupTargets.set(attachment.id, attachment);

    const previousPendingRemoteDeletes = normalizePendingRemoteDeletes(
        options.appData.settings.attachments?.pendingRemoteDeletes,
    );
    const previousPendingByCloudKey = new Map<string, PendingRemoteAttachmentDelete>();
    for (const pending of previousPendingRemoteDeletes) {
        const cloudKey = sanitizeAttachmentCloudKeyForSyncMerge(pending.cloudKey);
        if (!cloudKey) continue;
        previousPendingByCloudKey.set(cloudKey, { ...pending, cloudKey });
    }

    const liveResourceReferences = findLiveAttachmentResourceReferences(options.appData);
    const remoteCleanupTargets = new Map<string, AttachmentCleanupRemoteTarget>();
    const heldPendingRemoteDeletes: PendingRemoteAttachmentDelete[] = [];
    let liveRemoteFilesKept = 0;
    let remoteFilesDeleted = 0;
    for (const pending of previousPendingByCloudKey.values()) {
        if (isAttachmentCloudResourceReferenced(pending, liveResourceReferences)) {
            liveRemoteFilesKept += 1;
            continue;
        }
        if (held && isAttachmentCloudResourceReferenced(pending, held)) {
            heldPendingRemoteDeletes.push(pending);
            continue;
        }
        remoteCleanupTargets.set(pending.cloudKey, {
            cloudKey: pending.cloudKey,
            title: pending.title || pending.cloudKey,
        });
    }

    const requestedLimit = options.maxAttachmentTargets;
    const maxAttachmentTargets = typeof requestedLimit === 'number' && Number.isFinite(requestedLimit)
        ? Math.max(0, Math.floor(requestedLimit))
        : Number.POSITIVE_INFINITY;
    let reachedBatchLimit = cleanupTargets.size > maxAttachmentTargets;
    const orphanedIds = new Set(orphanedAttachments.map((attachment) => attachment.id));
    const purgedParentAttachmentIds = findPurgedParentAttachmentIds(options.appData);


    const shouldDeleteLocalResource = (attachment: Attachment) => shouldDeleteAttachmentLocalResource(
        purgedParentAttachmentIds.has(attachment.id) ? { ...attachment, localStatus: undefined } : attachment,
        liveResourceReferences,
    );
    const pendingCloudKeys = new Set(previousPendingByCloudKey.keys());
    const hasFreshWork = (attachment: Attachment) => (
        attachmentHasFreshCleanupWork(attachment, purgedParentAttachmentIds.has(attachment.id), pendingCloudKeys, null)
    );
    const orderedTargets = Array.from(cleanupTargets.values())
        .sort((left, right) => Number(hasFreshWork(right)) - Number(hasFreshWork(left)));
    const processedOrphanedIds = new Set<string>();
    const processedFileTombstoneIds = new Set<string>();
    const clearedCloudKeys = new Set<string>();
    const deferredRemoteCloudKeys = new Set<string>();
    let processedCount = 0;

    for (const attachment of orderedTargets) {
        if (processedCount >= maxAttachmentTargets) break;
        processedCount += 1;
        await options.beforeEachAttachment?.();
        const cloudKey = sanitizeAttachmentCloudKeyForSyncMerge(attachment.cloudKey);
        const deferredLocalCleanup = shouldDeleteLocalResource(attachment)
            && await options.deleteLocalAttachment(attachment) === false;
        if (deferredLocalCleanup) {
            if (cloudKey) deferredRemoteCloudKeys.add(cloudKey);
            continue;
        }
        if (orphanedIds.has(attachment.id)) processedOrphanedIds.add(attachment.id);
        if (attachment.kind === 'file' && !purgedParentAttachmentIds.has(attachment.id)) {
            processedFileTombstoneIds.add(attachment.id);
        }
        if (!cloudKey) continue;
        if (isAttachmentCloudResourceReferenced({ cloudKey }, liveResourceReferences)) {


            clearedCloudKeys.add(cloudKey);
            continue;
        }
        remoteCleanupTargets.set(cloudKey, {
            cloudKey,
            title: attachment.title || cloudKey,
        });
    }

    const lastCleanupAt = (options.now ?? (() => new Date().toISOString()))();
    const nextPendingRemoteDeletesByCloudKey = new Map<string, PendingRemoteAttachmentDelete>(
        heldPendingRemoteDeletes.map((pending) => [pending.cloudKey, pending]),
    );
    for (const attachment of orderedTargets.slice(processedCount)) {
        const cloudKey = sanitizeAttachmentCloudKeyForSyncMerge(attachment.cloudKey);
        if (cloudKey && remoteCleanupTargets.has(cloudKey) && attachment.kind === 'file'
            && normalizeAttachmentCleanupUri(attachment.uri) && shouldDeleteLocalResource(attachment)) {
            deferredRemoteCloudKeys.add(cloudKey);
        }
    }
    for (const cloudKey of deferredRemoteCloudKeys) {
        remoteCleanupTargets.delete(cloudKey);
        clearedCloudKeys.delete(cloudKey);
        const previous = previousPendingByCloudKey.get(cloudKey);
        if (previous) nextPendingRemoteDeletesByCloudKey.set(cloudKey, previous);
    }
    if (deferredRemoteCloudKeys.size > 0) {
        try {
            logInfo('Remote attachment cleanup deferred pending local ownership check', {
                scope: 'attachments', force: true,
                context: { releaseCheck: 'v1.3.10/attachment-remote-owner-deferred', count: deferredRemoteCloudKeys.size },
            });
        } catch { }
    }
    const remoteTargetsInBatch = Array.from(remoteCleanupTargets.values()).slice(0, maxAttachmentTargets);
    const remoteDeleteTargetCount = remoteTargetsInBatch
        .filter((target) => !options.shouldRetainRemoteAttachment?.(target))
        .length;
    if (remoteCleanupTargets.size > maxAttachmentTargets) reachedBatchLimit = true;
    const deleteRemoteAttachment = options.deleteRemoteAttachment
        ?? (
            remoteDeleteTargetCount > 0 && maxAttachmentTargets > 0
                ? await options.resolveRemoteDeleteAttachment?.()
                : undefined
        );
    let processedRemoteTargetCount = 0;
    for (const target of remoteCleanupTargets.values()) {
        const previous = previousPendingByCloudKey.get(target.cloudKey);
        const keepPending = () => nextPendingRemoteDeletesByCloudKey.set(target.cloudKey, {
            cloudKey: target.cloudKey,
            title: target.title,
            attempts: previous?.attempts ?? 0,
            lastErrorAt: previous?.lastErrorAt,
        });
        if (options.canDeleteRemoteAttachment?.(target) === false) {
            keepPending();
            continue;
        }
        if (processedRemoteTargetCount >= maxAttachmentTargets) {
            keepPending();
            continue;
        }
        processedRemoteTargetCount += 1;
        if (options.shouldRetainRemoteAttachment?.(target)) {


            clearedCloudKeys.add(target.cloudKey);
            continue;
        }
        if (!deleteRemoteAttachment) {
            keepPending();
            continue;
        }

        await options.beforeEachRemoteDelete?.();
        try {
            await deleteRemoteAttachment(target);
            remoteFilesDeleted += 1;
            clearedCloudKeys.add(target.cloudKey);
        } catch (error) {


            if (isLocalSyncAbortError(error)) throw error;
            if (getErrorStatus(error) === 404 || options.isRemoteMissingError?.(error)) {
                options.onRemoteAttachmentMissing?.(target);
                clearedCloudKeys.add(target.cloudKey);
                continue;
            }
            options.onRemoteDeleteError?.(target, error);
            nextPendingRemoteDeletesByCloudKey.set(target.cloudKey, {
                cloudKey: target.cloudKey,
                title: target.title,
                attempts: (previous?.attempts ?? 0) + (options.failedRemoteDeletesUseATry === false ? 0 : 1),
                lastErrorAt: lastCleanupAt,
            });
        }
    }

    if (liveRemoteFilesKept > 0 || remoteFilesDeleted > 0) {
        try {
            logInfo('Attachment cleanup settled remote files after the merge', {
                scope: 'attachments', force: true,
                context: { releaseCheck: 'v1.4.1/attachment-remote-delete-after-merge', deleted: remoteFilesDeleted, keptLive: liveRemoteFilesKept },
            });
        } catch { }
    }

    if (reachedBatchLimit && Number.isFinite(maxAttachmentTargets)) {
        options.onBatchLimitReached?.({
            limit: maxAttachmentTargets,
            total: Math.max(cleanupTargets.size, remoteCleanupTargets.size),
            fresh: orderedTargets.filter(hasFreshWork).length,
        });
    }

    const removableAttachmentIds = Array.from(processedOrphanedIds)
        .filter((id) => purgedParentAttachmentIds.has(id));
    const appData = applyAttachmentCleanupResult(options.appData, {
        lastCleanupAt,
        orphanedAttachments,
        pendingRemoteDeletes: Array.from(nextPendingRemoteDeletesByCloudKey.values()),
        processedOrphanedIds,
        reachedBatchLimit,
        removableAttachmentIds,
        processedFileTombstoneIds,
        clearedCloudKeys,
    });

    return {
        appData,
        orphanedAttachments,
        processedOrphanedIds,
        reachedBatchLimit,


        shouldInvalidateFastSyncState: removableAttachmentIds.length > 0 || clearedCloudKeys.size > 0,
    };
}
