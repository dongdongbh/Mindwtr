import type { AppData } from './types';
import { decodeUriSafe } from './async-utils';

export const STRANDED_ATTACHMENT_SCRATCH_MIN_AGE_MS = 24 * 60 * 60 * 1000;
export const ATTACHMENT_WRITE_TEMP_MIN_AGE_MS = 60 * 60 * 1000;

const LEGACY_SAFE_WRITE_TEMP_NAME = /^.+\.tmp-(\d{13})-[0-9a-f]{1,6}$/;
const DOWNLOAD_STAGE_NAME = /^(?:\.|mindwtr-)download-(\d{13})-[0-9a-f]{1,12}$/;
const STAGED_DOWNLOAD_NAME = /^\.mindwtr-download-(\d{13})-\d+-[0-9a-f]{1,8}-[A-Za-z0-9_-]{1,64}\.staged$/;
const ATTACHMENT_WRITE_TEMP_NAME = /^\.mindwtr-attachment-write-([0-9a-z]+)-[0-9a-f]{12}\.tmp$/;

const isOlderThanScratchMinAge = (timestampMs: number, nowMs: number): boolean => (
    nowMs - timestampMs >= STRANDED_ATTACHMENT_SCRATCH_MIN_AGE_MS
);

const isOlderThanWriteTempMinAge = (timestampMs: number, nowMs: number): boolean => (
    Number.isFinite(timestampMs) && nowMs - timestampMs >= ATTACHMENT_WRITE_TEMP_MIN_AGE_MS
);

export const isAttachmentWriteTempName = (name: string): boolean => ATTACHMENT_WRITE_TEMP_NAME.test(name);

export const isStaleAttachmentWriteTempFile = (
    name: string,
    modifiedAtMs: number | null | undefined,
    nowMs: number,
): boolean => {
    const match = ATTACHMENT_WRITE_TEMP_NAME.exec(name);
    if (!match) return false;
    const embeddedMs = Number.parseInt(match[1], 36);
    if (!isOlderThanWriteTempMinAge(embeddedMs, nowMs)) return false;
    if (typeof modifiedAtMs === 'number' && Number.isFinite(modifiedAtMs)) {
        return isOlderThanWriteTempMinAge(modifiedAtMs, nowMs);
    }
    return true;
};

export const isStaleStrandedAttachmentScratchName = (name: string, nowMs: number): boolean => {
    const match = LEGACY_SAFE_WRITE_TEMP_NAME.exec(name)
        ?? DOWNLOAD_STAGE_NAME.exec(name)
        ?? STAGED_DOWNLOAD_NAME.exec(name);
    return match !== null && isOlderThanScratchMinAge(Number(match[1]), nowMs);
};

export const isStaleStrandedAttachmentScratchFile = (
    name: string,
    modifiedAtMs: number | null | undefined,
    nowMs: number,
): boolean => (
    typeof modifiedAtMs === 'number'
    && Number.isFinite(modifiedAtMs)
    && isOlderThanScratchMinAge(modifiedAtMs, nowMs)
    && isStaleStrandedAttachmentScratchName(name, nowMs)
);

export const collectReferencedAttachmentFileNames = (data: AppData): Set<string> => {
    const names = new Set<string>();
    for (const owner of [...data.tasks, ...data.projects]) {
        for (const attachment of owner.attachments ?? []) {
            const uri = typeof attachment.uri === 'string' ? attachment.uri : '';
            const name = uri.split(/[\\/]/).pop()?.trim().toLowerCase();
            if (!name) continue;
            names.add(name);
            names.add(decodeUriSafe(name));
        }
    }
    return names;
};
