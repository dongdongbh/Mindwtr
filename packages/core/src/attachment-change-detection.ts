import type { Attachment, Project, Task } from './types';
import { logInfo } from './logger';
import { SYNC_BACKUP_RESTORE_REV_BY } from './sync-revision';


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


const AWAY_EDIT_START = '0'.repeat(16);
const REPLACED_EDIT_START = 'f'.repeat(16);


const isContentOfStaleHash = (staleContentHash: string | undefined, diskHash: string | undefined): boolean => {
    const stale = staleContentHash?.trim().toLowerCase() ?? '';
    const disk = diskHash?.trim().toLowerCase() ?? '';
    return stale.startsWith(REPLACED_EDIT_START)
        ? disk.slice(REPLACED_EDIT_START.length) === stale.slice(REPLACED_EDIT_START.length)
        : disk === stale;
};


export const isStaleCopyOfRemoteWinner = (
    attachment: Pick<Attachment, 'staleContentHash' | 'pendingContentUpload'>,
    diskHash: string | undefined,
): boolean => (
    attachment.pendingContentUpload !== true
    && /^[0-9a-f]{64}$/i.test(attachment.staleContentHash ?? '')
    && isContentOfStaleHash(attachment.staleContentHash, diskHash)
);


export const isWaitingForNewerFile = (attachment: Attachment): boolean => (
    attachment.kind === 'file'
    && !attachment.deletedAt
    && attachment.localStatus === 'available'
    && attachment.pendingContentUpload !== true
    && Boolean(attachment.cloudKey && attachment.fileHash && attachment.staleContentHash)
    && attachment.staleContentHash?.toLowerCase() !== attachment.fileHash?.toLowerCase()
);


export const awaitsReturnOfUnsentEdit = (attachment: Pick<Attachment, 'staleContentHash'>): boolean => (
    attachment.staleContentHash?.startsWith(AWAY_EDIT_START) === true
);


const awayEditOf = (fileHash: string | undefined): string => (
    AWAY_EDIT_START + (fileHash?.trim().toLowerCase() ?? '').slice(AWAY_EDIT_START.length).padEnd(64 - AWAY_EDIT_START.length, '0')
);


export const replacedByNewerVersion = (staleContentHash: string | undefined): string | undefined => (
    awaitsReturnOfUnsentEdit({ staleContentHash })
        ? REPLACED_EDIT_START + staleContentHash!.slice(AWAY_EDIT_START.length)
        : staleContentHash
);


export const staleContentHashOfUnsentEdit = (
    attachment: Pick<Attachment, 'contentMtimeMs' | 'contentSize' | 'fileHash' | 'staleContentHash' | 'updatedAt'>,
    owner: Pick<Task | Project, 'revBy' | 'updatedAt'>,
): string | undefined => {
    if (awaitsReturnOfUnsentEdit(attachment)) return attachment.staleContentHash;
    const { contentMtimeMs, contentSize } = attachment;
    if (contentMtimeMs === undefined || !Number.isFinite(contentMtimeMs) || !Number.isFinite(contentSize)) return undefined;
    const isUnchangedSinceRestore = owner.revBy === SYNC_BACKUP_RESTORE_REV_BY
        && attachment.updatedAt === owner.updatedAt
        && contentMtimeMs <= Date.parse(owner.updatedAt);
    return isUnchangedSinceRestore ? undefined : awayEditOf(attachment.fileHash);
};


export const downloadPathOfAwayEdit = (
    attachment: Pick<Attachment, 'staleContentHash'>,
    editPath: string,
    downloadPath: string,
): string => {
    const folderOf = (path: string) => path.replace(/[^\\/]*$/, '');
    return awaitsReturnOfUnsentEdit(attachment) && folderOf(editPath) === folderOf(downloadPath) ? editPath : downloadPath;
};


export const claimsNoLocalFile = (
    attachment: Pick<Attachment, 'pendingContentUpload' | 'staleContentHash' | 'uri'>,
): boolean => (
    !attachment.uri?.trim()
    && attachment.pendingContentUpload !== true
    && !awaitsReturnOfUnsentEdit(attachment)
);


export const isUnsentLocalEdit = (
    attachment: Pick<Attachment, 'contentMtimeMs' | 'contentSize' | 'staleContentHash'>,
    diskHash: string,
): boolean => (
    (Number.isFinite(attachment.contentMtimeMs) && Number.isFinite(attachment.contentSize))
    || (/^[0-9a-f]{64}$/i.test(attachment.staleContentHash ?? '')
        && !isContentOfStaleHash(attachment.staleContentHash, diskHash))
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


export const recordWaitingContentIdentity = (attachment: Attachment, stat: LocalFileStat, hash: string): void => {
    const isNewContent = attachment.fileHash?.trim().toLowerCase() !== hash;
    applyAttachmentContentStat(attachment, stat, hash);
    if (isNewContent) attachment.staleContentHash = hash;
};


export const isWaitingContentNeverSent = (attachment: Pick<Attachment, 'fileHash' | 'pendingContentUpload' | 'staleContentHash'>): boolean => (
    attachment.pendingContentUpload === true
    && Boolean(attachment.fileHash)
    && attachment.staleContentHash?.trim().toLowerCase() === attachment.fileHash?.trim().toLowerCase()
);
