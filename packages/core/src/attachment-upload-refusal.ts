import type { Attachment } from './types';
import type { LocalFileStat } from './attachment-change-detection';
import { isAttachmentUploadAdmissionError, isAttachmentUploadTooLargeError } from './attachment-transfer';
import { getErrorStatus, getRetryWaitMs, resolveSyncFailureCooldownMs } from './sync-runtime-utils';
import { markAttachmentUnrecoverable, preserveRefusedAttachmentContentUpload } from './attachment-validation';
import { logInfo } from './logger';
import type { RetryOptions } from './retry-utils';

export const ATTACHMENT_UPLOAD_REFUSAL_MAX_ATTEMPTS = 3;

const PERMANENT_UPLOAD_REFUSAL_STATUSES = new Set([403, 413, 415]);

export class AttachmentUploadRefusedError extends Error {}

export const isPermanentAttachmentUploadRefusal = (error: unknown): boolean => (
    error instanceof AttachmentUploadRefusedError
    || PERMANENT_UPLOAD_REFUSAL_STATUSES.has(getErrorStatus(error) ?? 0)
);

type NeverUploadedRefusal = { identity: string; attempts: number };

const neverUploadedRefusals = new Map<string, NeverUploadedRefusal>();
let giveUpGeneration = 0;
let liveUploadFailures = 0;

type RefusalSubject = Pick<Attachment, 'id' | 'uri' | 'updatedAt' | 'cloudKey' | 'contentRev' | 'pendingContentUpload'>;

const localFileIdentity = (attachment: RefusalSubject): string => (
    `${attachment.uri}\n${attachment.updatedAt}\n${attachment.contentRev ?? 0}`
);

const neverUploadedIdentity = (attachment: RefusalSubject): string | null => (
    attachment.cloudKey ? null : localFileIdentity(attachment)
);

const waitingUploadIdentity = (attachment: RefusalSubject): string | null => (
    attachment.cloudKey && attachment.pendingContentUpload !== true ? null : localFileIdentity(attachment)
);

export const recordNeverUploadedAttachmentRefusal = (
    attachment: RefusalSubject,
): { attempts: number; reachedLimit: boolean } => {
    const identity = neverUploadedIdentity(attachment);
    if (identity === null) return { attempts: 0, reachedLimit: false };
    const previous = neverUploadedRefusals.get(attachment.id);
    const attempts = Math.min(
        (previous?.identity === identity ? previous.attempts : 0) + 1,
        ATTACHMENT_UPLOAD_REFUSAL_MAX_ATTEMPTS,
    );
    neverUploadedRefusals.set(attachment.id, { identity, attempts });
    return { attempts, reachedLimit: attempts === ATTACHMENT_UPLOAD_REFUSAL_MAX_ATTEMPTS };
};

export const countNeverUploadedRefusal = (
    attachment: RefusalSubject,
    error: unknown,
    activationProbe: boolean | undefined,
): boolean => (
    activationProbe !== true
    && isPermanentAttachmentUploadRefusal(error)
    && recordNeverUploadedAttachmentRefusal(attachment).reachedLimit
);

export const isNeverUploadedAttachmentRefusedHere = (attachment: RefusalSubject): boolean => {
    if (neverUploadedRefusals.size === 0) return false;
    const refusal = neverUploadedRefusals.get(attachment.id);
    return refusal !== undefined
        && refusal.attempts >= ATTACHMENT_UPLOAD_REFUSAL_MAX_ATTEMPTS
        && refusal.identity === neverUploadedIdentity(attachment);
};

const HELD_UPLOAD_MAX_RETRIES = 6;
const HELD_UPLOAD_RETRY_BASE_MS = 60_000;
const HELD_UPLOAD_RETRY_MAX_MS = 10 * 60_000;

type HeldUploads = { identities: Map<string, string>; attempts: number; retryAtMs: number | null };

let heldUploads: HeldUploads | null = null;

const holdsSameFiles = (held: HeldUploads, identities: Map<string, string>): boolean => (
    held.identities.size === identities.size
    && [...identities].every(([id, identity]) => held.identities.get(id) === identity)
);

export const recordHeldUploads = (attachments: readonly RefusalSubject[], nowMs: number): void => {
    const identities = new Map<string, string>();
    for (const attachment of attachments) {
        if (isUploadHeldByEncryption(attachment) || isUploadOversizedHere(attachment)) continue;
        const identity = waitingUploadIdentity(attachment);
        if (identity !== null) identities.set(attachment.id, identity);
    }
    if (identities.size === 0) {
        heldUploads = null;
        return;
    }
    const previous = heldUploads && holdsSameFiles(heldUploads, identities) ? heldUploads : null;
    if (previous && (previous.retryAtMs === null || getRetryWaitMs(previous.retryAtMs, nowMs) > 0)) return;
    const attempts = (previous?.attempts ?? 0) + 1;
    heldUploads = {
        identities,
        attempts,
        retryAtMs: attempts > HELD_UPLOAD_MAX_RETRIES ? null : nowMs + resolveSyncFailureCooldownMs({
            consecutiveFailures: attempts,
            baseMs: HELD_UPLOAD_RETRY_BASE_MS,
            maxMs: HELD_UPLOAD_RETRY_MAX_MS,
        }),
    };
};

export const getHeldUploadRetryAt = (): string | undefined => (
    heldUploads?.retryAtMs == null ? undefined : new Date(heldUploads.retryAtMs).toISOString()
);

const failedUploads = new Map<string, string>();

export const getAttachmentUploadRetryOptions = (attachment: RefusalSubject, options: RetryOptions): RetryOptions => {
    const identity = localFileIdentity(attachment);
    if (failedUploads.get(attachment.id) === identity) {
        logInfo('Attachment upload that failed before gets one try in this sync', {
            scope: 'sync', force: true, context: { releaseCheck: 'v1.4.2/failed-upload-one-try' },
        });
        return { ...options, maxAttempts: 1 };
    }
    return {
        ...options,
        onRetry: (...retry) => {
            failedUploads.set(attachment.id, identity);
            options.onRetry?.(...retry);
        },
    };
};

let uploadsHeldByEncryption = new Map<string, string | null>();

export const recordUploadsHeldByEncryption = (attachments: readonly RefusalSubject[]): void => {
    uploadsHeldByEncryption = new Map(attachments.map((attachment) => [attachment.id, waitingUploadIdentity(attachment)]));
};

export const isUploadHeldByEncryption = (attachment: RefusalSubject): boolean => {
    const held = uploadsHeldByEncryption.get(attachment.id);
    return typeof held === 'string' && held === waitingUploadIdentity(attachment);
};

let oversizedUploads = new Map<string, string>();

export const isUploadOversizedHere = (attachment: RefusalSubject): boolean => (
    oversizedUploads.get(attachment.id) === localFileIdentity(attachment)
);

export const hasOversizedUploads = (): boolean => oversizedUploads.size > 0;

export const withholdOversizedUploads = async (
    attachmentsById: Map<string, Attachment>,
    local: {
        statFile: (attachment: Attachment) => Promise<LocalFileStat | null>;
        isPresent: (attachment: Attachment) => Promise<boolean>;
        assertUploadStat: (stat: LocalFileStat | null) => void;
    },
): Promise<void> => {
    const oversized = new Map<string, string>();
    for (const attachment of [...attachmentsById.values()]) {
        if (attachment.kind !== 'file' || attachment.deletedAt) continue;
        if (!attachment.uri || /^https?:\/\//i.test(attachment.uri)) continue;
        const stat = await local.statFile(attachment).catch(() => null);
        const isSyncedCopy = Boolean(attachment.cloudKey) && attachment.pendingContentUpload !== true;
        if (isSyncedCopy && stat && stat.mtimeMs === attachment.contentMtimeMs && stat.size === attachment.contentSize) continue;
        const hasNothingKnownToSend = isSyncedCopy && attachment.contentMtimeMs === undefined && attachment.contentSize === undefined;
        try {
            local.assertUploadStat(stat);
        } catch (error) {
            if (!isAttachmentUploadAdmissionError(error)) throw error;
            if (isAttachmentUploadTooLargeError(error)) {
                if (!hasNothingKnownToSend) oversized.set(attachment.id, localFileIdentity(attachment));
            } else if (!await local.isPresent(attachment)) continue;
            attachmentsById.delete(attachment.id);
        }
    }
    const foundNew = [...oversized].some(([id, identity]) => oversizedUploads.get(id) !== identity);
    oversizedUploads = oversized;
    if (!foundNew) return;
    logInfo('Sync kept files on this device that are too large for this sync method', {
        scope: 'sync',
        force: true,
        context: { releaseCheck: 'v1.4.2/oversized-file-held', held: String(oversized.size) },
    });
};

type DownloadSubject = Pick<Attachment, 'id' | 'cloudKey' | 'fileHash' | 'contentRev'>;

const serverVersionIdentity = (attachment: DownloadSubject): string => (
    `${attachment.cloudKey}\n${attachment.fileHash}\n${attachment.contentRev ?? 0}`
);

const oversizedDownloads = new Map<string, string>();

export const recordDownloadTooLargeHere = (attachment: DownloadSubject): void => {
    const identity = serverVersionIdentity(attachment);
    if (oversizedDownloads.get(attachment.id) === identity) return;
    oversizedDownloads.set(attachment.id, identity);
    logInfo('An attachment is too large to download on this device', {
        scope: 'sync',
        force: true,
        context: { releaseCheck: 'v1.4.2/download-too-large-here', attachmentId: attachment.id },
    });
};

export const forgetDownloadTooLargeHere = (attachmentId: string): void => {
    oversizedDownloads.delete(attachmentId);
};

export const isDownloadTooLargeHere = (attachment: DownloadSubject): boolean => (
    oversizedDownloads.get(attachment.id) === serverVersionIdentity(attachment)
);

export type AttachmentUploadNoteKey = 'attachments.fileTooLarge' | 'attachments.serverRefused' | 'attachments.heldByEncryption' | 'attachments.notUploadedYet' | 'attachments.tooLargeToDownload';

export const getAttachmentUploadNoteKey = (attachment: RefusalSubject & DownloadSubject): AttachmentUploadNoteKey | null => {
    if (isUploadOversizedHere(attachment)) return 'attachments.fileTooLarge';
    if (isNeverUploadedAttachmentRefusedHere(attachment)) return 'attachments.serverRefused';
    if (isUploadHeldByEncryption(attachment)) return 'attachments.heldByEncryption';
    const held = heldUploads?.identities.get(attachment.id);
    if (held !== undefined && held === waitingUploadIdentity(attachment)) return 'attachments.notUploadedYet';
    return isDownloadTooLargeHere(attachment) ? 'attachments.tooLargeToDownload' : null;
};

export type UploadFailureOutcome = {
    attempts: number;
    reachedLimit: boolean;
    mutated: boolean;
    logMessage: string;
    logFields?: Record<string, string>;
};

type UploadFailure = { contentIdentity: string; attempts: number };

const uploadContentIdentity = (attachment: Attachment): string => (
    attachment.pendingContentUpload === true
        ? attachment.fileHash?.trim().toLowerCase() ?? ''
        : ''
);

export const createAttachmentUploadFailureLedger = () => {
    const failures = new Map<string, UploadFailure>();
    let generation = giveUpGeneration;

    const currentFailures = (): Map<string, UploadFailure> => {
        if (generation !== giveUpGeneration) {
            failures.clear();
            generation = giveUpGeneration;
        }
        return failures;
    };

    const forget = (attachmentId: string): void => {
        if (currentFailures().delete(attachmentId)) liveUploadFailures -= 1;
    };

    const matchingFailure = (attachment: Attachment): UploadFailure | undefined => {
        const failure = currentFailures().get(attachment.id);
        if (!failure || failure.contentIdentity === uploadContentIdentity(attachment)) return failure;
        forget(attachment.id);
        return undefined;
    };

    const mayUpload = (attachment: Attachment, run?: { activationProbe?: boolean }): boolean => (
        (run?.activationProbe === true || !isNeverUploadedAttachmentRefusedHere(attachment))
        && (matchingFailure(attachment)?.attempts ?? 0) < ATTACHMENT_UPLOAD_REFUSAL_MAX_ATTEMPTS
    );

    const recordFailure = (attachment: Attachment, reason: string): UploadFailureOutcome => {
        const attempts = Math.min(
            (matchingFailure(attachment)?.attempts ?? 0) + 1,
            ATTACHMENT_UPLOAD_REFUSAL_MAX_ATTEMPTS,
        );
        if (!failures.has(attachment.id)) liveUploadFailures += 1;
        failures.set(attachment.id, { contentIdentity: uploadContentIdentity(attachment), attempts });
        const message = `Attachment upload failed (${reason}) for ${attachment.id}`
            + ` [attempt ${attempts}/${ATTACHMENT_UPLOAD_REFUSAL_MAX_ATTEMPTS}]`;
        if (attempts < ATTACHMENT_UPLOAD_REFUSAL_MAX_ATTEMPTS) {
            return { attempts, reachedLimit: false, mutated: false, logMessage: message };
        }
        if (preserveRefusedAttachmentContentUpload(attachment)) {
            return {
                attempts,
                reachedLimit: true,
                mutated: false,
                logMessage: `${message}; keeping the edited content pending and the remote copy unchanged`,
            };
        }
        forget(attachment.id);
        const identity = neverUploadedIdentity(attachment);
        if (identity !== null) {
            neverUploadedRefusals.set(attachment.id, { identity, attempts: ATTACHMENT_UPLOAD_REFUSAL_MAX_ATTEMPTS });
            return {
                attempts,
                reachedLimit: true,
                mutated: false,
                logMessage: `${message}; keeping it on this device only`,
                logFields: {
                    releaseCheck: 'v1.4.0/attachment-upload-refused-terminal',
                    attempts: String(ATTACHMENT_UPLOAD_REFUSAL_MAX_ATTEMPTS),
                },
            };
        }
        return {
            attempts,
            reachedLimit: true,
            mutated: markAttachmentUnrecoverable(attachment),
            logMessage: `${message}; marking attachment unrecoverable`,
        };
    };

    const succeeded = (attachmentId: string): void => {
        forget(attachmentId);
    };

    return { mayUpload, recordFailure, succeeded };
};

export const clearAttachmentUploadGiveUps = (): void => {
    const resetsLiveCounts = neverUploadedRefusals.size > 0 || liveUploadFailures > 0;
    neverUploadedRefusals.clear();
    heldUploads = null;
    failedUploads.clear();
    uploadsHeldByEncryption = new Map();
    oversizedUploads = new Map();
    oversizedDownloads.clear();
    liveUploadFailures = 0;
    giveUpGeneration += 1;
    if (!resetsLiveCounts) return;
    logInfo('Attachment upload retries reset after a sync settings change', {
        scope: 'sync',
        force: true,
        context: { releaseCheck: 'v1.4.0/attachment-give-ups-cleared' },
    });
};
