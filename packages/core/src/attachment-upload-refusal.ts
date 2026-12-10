import type { Attachment } from './types';
import { getErrorStatus } from './sync-runtime-utils';
import { markAttachmentUnrecoverable, preserveRefusedAttachmentContentUpload } from './attachment-validation';
import { logInfo } from './logger';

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

type RefusalSubject = Pick<Attachment, 'id' | 'uri' | 'updatedAt' | 'cloudKey' | 'contentRev'>;

const neverUploadedIdentity = (attachment: RefusalSubject): string | null => (
    attachment.cloudKey
        ? null
        : `${attachment.uri}\n${attachment.updatedAt}\n${attachment.contentRev ?? 0}`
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
    liveUploadFailures = 0;
    giveUpGeneration += 1;
    if (!resetsLiveCounts) return;
    logInfo('Attachment upload retries reset after a sync settings change', {
        scope: 'sync',
        force: true,
        context: { releaseCheck: 'v1.4.0/attachment-give-ups-cleared' },
    });
};
