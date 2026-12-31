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

const extensionOfStoredFile = (id: string, address = ''): string | undefined => {
    const [folder, leaf = ''] = address.split(/[\\/]/).slice(-2);
    const ending = folder === ATTACHMENTS_DIR_NAME && leaf.startsWith(id) ? leaf.slice(id.length).match(/^(?:\.[a-f0-9]{64})?(\.[A-Za-z0-9]{1,8})?$/) : null;
    return ending ? ending[1]?.toLowerCase() ?? '' : undefined;
};

export const getLocalAttachmentExtension = ({ id, title, uri }: Pick<Attachment, 'id' | 'title' | 'uri'>): string =>
    extensionOfStoredFile(id, uri) ?? extractExtension(title);

export const getAttachmentExtension = (attachment: NamedAttachment): string =>
    extensionOfStoredFile(attachment.id, attachment.uri)
    ?? extensionOfStoredFile(attachment.id, attachment.cloudKey)
    ?? (extractExtension(attachment.title) || extractExtension(attachment.uri));

const getRemoteAttachmentExtension = (attachment: NamedAttachment): string =>
    extensionOfStoredFile(attachment.id, attachment.cloudKey) ?? getAttachmentExtension(attachment);

export const isManagedAttachmentFileName = (attachment: NamedAttachment, fileName: string): boolean =>
    fileName === `${attachment.id}${getAttachmentExtension(attachment)}`
    || fileName === `${attachment.id}${extensionBeforeUrlSuffix(attachment.title) || extensionBeforeUrlSuffix(attachment.uri)}`;


export const buildCloudKey = (attachment: Attachment): string =>
    `${ATTACHMENTS_DIR_NAME}/${attachment.id}${getRemoteAttachmentExtension(attachment)}`;


export const buildFileSyncGenerationCloudKey = (
    attachment: Attachment,
    fileHash: string,
): string => {
    const normalizedHash = fileHash.trim().toLowerCase();
    if (!isSha256Hex(normalizedHash)) {
        throw new Error('File Sync attachment generation requires a SHA-256 digest');
    }
    return `${ATTACHMENTS_DIR_NAME}/${attachment.id}.${normalizedHash}${getRemoteAttachmentExtension(attachment)}`;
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
