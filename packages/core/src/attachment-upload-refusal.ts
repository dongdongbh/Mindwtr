import type { Attachment } from './types';
import { getErrorStatus } from './sync-runtime-utils';

export const ATTACHMENT_UPLOAD_REFUSAL_MAX_ATTEMPTS = 3;

const PERMANENT_UPLOAD_REFUSAL_STATUSES = new Set([403, 413, 415]);

export class AttachmentUploadRefusedError extends Error {}

export const isPermanentAttachmentUploadRefusal = (error: unknown): boolean => (
    error instanceof AttachmentUploadRefusedError
    || PERMANENT_UPLOAD_REFUSAL_STATUSES.has(getErrorStatus(error) ?? 0)
);

type NeverUploadedRefusal = { identity: string; attempts: number };

const neverUploadedRefusals = new Map<string, NeverUploadedRefusal>();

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

export const isNeverUploadedAttachmentRefusedHere = (attachment: RefusalSubject): boolean => {
    if (neverUploadedRefusals.size === 0) return false;
    const refusal = neverUploadedRefusals.get(attachment.id);
    return refusal !== undefined
        && refusal.attempts >= ATTACHMENT_UPLOAD_REFUSAL_MAX_ATTEMPTS
        && refusal.identity === neverUploadedIdentity(attachment);
};

export const clearNeverUploadedAttachmentRefusals = (): void => {
    neverUploadedRefusals.clear();
};
