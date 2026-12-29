import type { Attachment } from './types';
import { logInfo } from './logger';


export type LocalFileStat = {
    mtimeMs: number;
    size: number;
};

export type AttachmentContentCheckResult = {


    changed: boolean;


    stat: LocalFileStat;

    hash?: string;
};


export async function checkAttachmentContentChange(
    attachment: Pick<Attachment, 'contentMtimeMs' | 'contentSize' | 'fileHash'>,
    stat: LocalFileStat,
    computeHash: () => Promise<string | null>,
): Promise<AttachmentContentCheckResult> {
    const statMatches = attachment.contentMtimeMs === stat.mtimeMs && attachment.contentSize === stat.size;
    if (statMatches) {
        return { changed: false, stat };
    }
    const hash = await computeHash();
    if (!hash) {


        return { changed: true, stat };
    }
    if (attachment.fileHash && hash.toLowerCase() === attachment.fileHash.toLowerCase()) {
        return { changed: false, stat, hash };
    }
    return { changed: true, stat, hash };
}


export const isStaleCopyOfRemoteWinner = (
    attachment: Pick<Attachment, 'staleContentHash' | 'pendingContentUpload'>,
    diskHash: string | undefined,
): boolean => (
    attachment.pendingContentUpload !== true
    && /^[0-9a-f]{64}$/i.test(attachment.staleContentHash ?? '')
    && diskHash?.trim().toLowerCase() === attachment.staleContentHash?.toLowerCase()
);


const CONTENT_OF_NO_FILE = '0'.repeat(64);


export const staleContentHashOfLostUpload = (
    attachment: Pick<Attachment, 'contentMtimeMs' | 'contentSize' | 'fileHash' | 'staleContentHash'>,
): string | undefined => {
    const wasSeenOnThisDevice = Number.isFinite(attachment.contentMtimeMs) && Number.isFinite(attachment.contentSize);
    return wasSeenOnThisDevice ? CONTENT_OF_NO_FILE : attachment.fileHash ?? attachment.staleContentHash;
};


const awaitsReturnOfUnsentEdit = (attachment: Pick<Attachment, 'staleContentHash'>): boolean => (
    attachment.staleContentHash === CONTENT_OF_NO_FILE
);


export const downloadPathOfAwayEdit = (
    attachment: Pick<Attachment, 'staleContentHash'>,
    editPath: string,
    downloadPath: string,
): string => {
    const folderOf = (path: string) => path.replace(/[^\\/]*$/, '');
    return awaitsReturnOfUnsentEdit(attachment) && folderOf(editPath) === folderOf(downloadPath) ? editPath : downloadPath;
};


export const isUnsentLocalEdit = (
    attachment: Pick<Attachment, 'contentMtimeMs' | 'contentSize' | 'staleContentHash'>,
    diskHash: string,
): boolean => (
    (Number.isFinite(attachment.contentMtimeMs) && Number.isFinite(attachment.contentSize))
    || (/^[0-9a-f]{64}$/i.test(attachment.staleContentHash ?? '')
        && diskHash.trim().toLowerCase() !== attachment.staleContentHash?.toLowerCase())
);


export const keepUnsentLocalEdit = (
    attachment: Pick<Attachment, 'id' | 'contentMtimeMs' | 'contentSize' | 'fileHash' | 'staleContentHash'>,
): boolean => {
    logInfo('Edited attachment kept, not replaced by the server copy', {
        scope: 'attachment',
        context: { attachmentId: attachment.id, releaseCheck: 'v1.4.2/attachment-edit-kept' },
    });
    if (attachment.contentMtimeMs === undefined && attachment.contentSize === undefined) return false;
    attachment.contentMtimeMs = undefined;
    attachment.contentSize = undefined;
    attachment.staleContentHash = attachment.staleContentHash ?? attachment.fileHash;
    return true;
};


const uninstalledWinnersLogged = new Set<string>();


export const logUninstalledRemoteWinner = (attachment: Pick<Attachment, 'id' | 'fileHash'>): void => {
    const key = `${attachment.id}|${attachment.fileHash ?? ''}`;
    if (uninstalledWinnersLogged.has(key)) return;
    uninstalledWinnersLogged.add(key);
    logInfo('Attachment kept for its newer remote version, not uploaded as a local edit', {
        scope: 'attachment',
        context: { attachmentId: attachment.id, releaseCheck: 'v1.3.7/attachment-remote-winner-pending' },
    });
};


export const bumpAttachmentContentRevision = (attachment: Pick<Attachment, 'contentRev'>): number =>
    (attachment.contentRev ?? 0) + 1;


export function applyAttachmentContentStat(
    attachment: Pick<Attachment, 'contentMtimeMs' | 'contentSize' | 'fileHash' | 'staleContentHash'>,
    stat: LocalFileStat,
    hash?: string,
): void {
    if (awaitsReturnOfUnsentEdit(attachment) && hash && hash.toLowerCase() !== attachment.fileHash?.toLowerCase()) {
        logInfo('Edited attachment is back on this device and will be uploaded', {
            scope: 'attachment',
            context: { releaseCheck: 'v1.4.2/away-edit-returned' },
        });
    }
    attachment.contentMtimeMs = stat.mtimeMs;
    attachment.contentSize = stat.size;
    if (hash) attachment.fileHash = hash;

    attachment.staleContentHash = undefined;
}
