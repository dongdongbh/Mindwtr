import type { AppData } from './types';
import { decodeUriSafe } from './async-utils';

export const STRANDED_ATTACHMENT_SCRATCH_MIN_AGE_MS = 24 * 60 * 60 * 1000;

const LEGACY_SAFE_WRITE_TEMP_NAME = /^.+\.tmp-(\d{13})-[0-9a-f]{1,6}$/;
const DOWNLOAD_STAGE_NAME = /^(?:\.|mindwtr-)download-(\d{13})-[0-9a-f]{1,12}$/;

const isOlderThanScratchMinAge = (timestampMs: number, nowMs: number): boolean => (
    nowMs - timestampMs >= STRANDED_ATTACHMENT_SCRATCH_MIN_AGE_MS
);

export const isStaleStrandedAttachmentScratchName = (name: string, nowMs: number): boolean => {
    const match = LEGACY_SAFE_WRITE_TEMP_NAME.exec(name) ?? DOWNLOAD_STAGE_NAME.exec(name);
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
