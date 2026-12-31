import { normalizeCloudUrl } from './sync-helpers';
import { isSha256Hex } from './attachment-hash';
import type { Attachment } from './types';


export const ATTACHMENTS_DIR_NAME = 'attachments';


const URL_SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:\/\//i;

const lastPathSegment = (value: string): string => value.split(/[\\/]/).pop() ?? '';

const extensionOfLeaf = (value: string): string =>
    lastPathSegment(value).match(/\.[A-Za-z0-9]{1,8}$/)?.[0].toLowerCase() ?? '';

const extensionBeforeUrlSuffix = (value = ''): string => extensionOfLeaf(value.split(/[?#]/, 1)[0]);

export const extractExtension = (value = ''): string =>
    (URL_SCHEME_PATTERN.test(value) ? '' : extensionOfLeaf(value)) || extensionBeforeUrlSuffix(value);

type NamedAttachment = Pick<Attachment, 'id' | 'title' | 'uri' | 'cloudKey'>;

const fileNameBeforeVersion142 = ({ id, title, uri }: NamedAttachment): string =>
    `${id}${extensionBeforeUrlSuffix(title) || extensionBeforeUrlSuffix(uri)}`;

export const getAttachmentExtension = (attachment: NamedAttachment): string => {
    const { id, title, uri, cloudKey } = attachment;
    const earlierName = fileNameBeforeVersion142(attachment);
    const keepsEarlierName = lastPathSegment(uri ?? '') === earlierName || cloudKey === `${ATTACHMENTS_DIR_NAME}/${earlierName}`;
    return keepsEarlierName ? earlierName.slice(id.length) : extractExtension(title) || extractExtension(uri);
};

export const isManagedAttachmentFileName = (attachment: NamedAttachment, fileName: string): boolean =>
    fileName === `${attachment.id}${getAttachmentExtension(attachment)}` || fileName === fileNameBeforeVersion142(attachment);


export const buildCloudKey = (attachment: Attachment): string => {
    const ext = getAttachmentExtension(attachment);
    return `${ATTACHMENTS_DIR_NAME}/${attachment.id}${ext}`;
};


export const buildFileSyncGenerationCloudKey = (
    attachment: Attachment,
    fileHash: string,
): string => {
    const normalizedHash = fileHash.trim().toLowerCase();
    if (!isSha256Hex(normalizedHash)) {
        throw new Error('File Sync attachment generation requires a SHA-256 digest');
    }
    const ext = getAttachmentExtension(attachment);
    return `${ATTACHMENTS_DIR_NAME}/${attachment.id}.${normalizedHash}${ext}`;
};

const FILE_SYNC_GENERATION_CLOUD_KEY_PATTERN = /^attachments\/[^/]+\.[a-f0-9]{64}(?:\.[a-z0-9]{1,8})?$/;


export const isFileSyncGenerationCloudKey = (value: unknown): value is string =>
    typeof value === 'string' && FILE_SYNC_GENERATION_CLOUD_KEY_PATTERN.test(value);

export const isFileSyncGenerationOfOtherContent = (cloudKey: string | undefined, fileHash: string | undefined): boolean =>
    isFileSyncGenerationCloudKey(cloudKey) && !cloudKey.includes(`.${fileHash?.trim().toLowerCase()}`);

export const correctedFileSyncDownloadKey = ({ cloudKey, fileHash }: Pick<Attachment, 'cloudKey' | 'fileHash'>): string | undefined => {
    const checksum = fileHash?.trim().toLowerCase();
    if (!isSha256Hex(checksum) || !isFileSyncGenerationOfOtherContent(cloudKey, checksum)) return undefined;
    return cloudKey?.replace(/\.[a-f0-9]{64}(?=(?:\.[a-z0-9]{1,8})?$)/, `.${checksum}`);
};


export const getBaseSyncUrl = (fullUrl: string): string => {
    const trimmed = fullUrl.replace(/\/+$/, '');
    if (trimmed.toLowerCase().endsWith('.json')) {
        const lastSlash = trimmed.lastIndexOf('/');
        return lastSlash >= 0 ? trimmed.slice(0, lastSlash) : trimmed;
    }
    return trimmed;
};


export const getCloudBaseUrl = (fullUrl: string): string =>
    normalizeCloudUrl(fullUrl).slice(0, -'/data'.length);
