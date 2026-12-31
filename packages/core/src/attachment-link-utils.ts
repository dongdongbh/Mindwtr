import type { Attachment, AttachmentKind } from './types';
import { isIncompleteExternalLink } from './external-link-policy';
import { MARKDOWN_LINK_TARGET } from './markdown';
import { generateUUID } from './uuid';

const FILE_URI_PREFIX = /^file:\/\//i;
const WINDOWS_DRIVE = /^[A-Za-z]:[\\/]/;
const UNC_PATH = /^\\\\/;
const MARKDOWN_LINK_RE = new RegExp(String.raw`^\[([^\]]+)\]\((${MARKDOWN_LINK_TARGET})\)$`);
const MAX_COMPACT_LABEL = 72;

export type NormalizedAttachmentInput = {
    kind: AttachmentKind;
    title: string;
    uri: string;
};

function isLikelyFilePath(value: string): boolean {
    if (FILE_URI_PREFIX.test(value)) return true;
    if (value.startsWith('~/')) return true;
    if (value.startsWith('/')) return true;
    if (WINDOWS_DRIVE.test(value)) return true;
    if (UNC_PATH.test(value)) return true;
    return false;
}

function startsWithTwoSeparators(path: string): boolean {
    return path.replace(/\\|%2f|%5c/gi, '/').startsWith('//');
}

export function isNetworkShareUri(value: string): boolean {
    const uri = value.replace(/[\t\r\n]/g, '').replace(/^[\s\p{Cc}]+/u, '');
    if (startsWithTwoSeparators(uri)) return true;
    if (!/^file:/i.test(uri)) return false;

    let path = uri.slice('file:'.length).replace(/\\/g, '/');
    const authority = /^\/\/([^/]*)/.exec(path);
    if (authority) {
        if (!['', 'localhost'].includes(authority[1].toLowerCase())) return true;
        path = path.slice(authority[0].length);
    }
    if (startsWithTwoSeparators(path)) return true;
    try {
        return startsWithTwoSeparators(new URL(uri).pathname);
    } catch {
        return false;
    }
}

export const NETWORK_SHARE_ATTACHMENT_ERROR = 'Attachment uri must not point at a network share';

export function findAddedNetworkShareAttachment(
    next: readonly Attachment[] | null | undefined,
    existing: readonly Attachment[] | null | undefined = [],
): Attachment | undefined {
    if (!Array.isArray(next)) return undefined;
    return next.find((attachment: Attachment) => (
        typeof attachment?.uri === 'string'
        && !attachment.deletedAt
        && isNetworkShareUri(attachment.uri)
        && !existing?.some((current) => (
            current.id === attachment.id && current.uri === attachment.uri && !current.deletedAt
        ))
    ));
}

function getFileTitle(value: string): string {
    const raw = value.replace(FILE_URI_PREFIX, '');
    const parts = raw.split(/[\\/]/).filter(Boolean);
    return parts[parts.length - 1] ?? value;
}

function collapseWhitespace(value: string): string {
    return value.trim().replace(/\s+/g, ' ');
}

function truncateMiddle(value: string, maxLength = MAX_COMPACT_LABEL): string {
    if (value.length <= maxLength) return value;
    const separator = '...';
    if (maxLength <= separator.length) return value.slice(0, maxLength);
    const front = Math.max(16, Math.floor((maxLength - separator.length) * 0.7));
    const back = Math.max(8, maxLength - front - separator.length);
    if (front + back + separator.length > maxLength) {
        return value.slice(0, maxLength);
    }
    return `${value.slice(0, front)}${separator}${value.slice(-back)}`;
}

function decodePathSegment(segment: string): string {
    try {
        return decodeURIComponent(segment);
    } catch {
        return segment;
    }
}

function normalizeUrlCandidate(value: string): string {
    const trimmed = value.trim();
    if (/^www\./i.test(trimmed)) return `https://${trimmed}`;
    return trimmed;
}

function isLikelyLinkUri(value: string): boolean {
    const candidate = normalizeUrlCandidate(value);
    if (!candidate) return false;
    try {
        const url = new URL(candidate);
        return url.protocol.length > 0;
    } catch {
        return false;
    }
}

function parseLabeledLinkInput(input: string): { title: string; uri: string } | null {
    const markdownMatch = MARKDOWN_LINK_RE.exec(input);
    if (markdownMatch) {
        const title = collapseWhitespace(markdownMatch[1] || '');
        const uri = collapseWhitespace(markdownMatch[2] || '');
        if (title && uri && isLikelyLinkUri(uri)) return { title, uri: normalizeUrlCandidate(uri) };
    }

    const separatorIndex = input.lastIndexOf('|');
    if (separatorIndex <= 0) return null;

    const title = collapseWhitespace(input.slice(0, separatorIndex));
    const uri = collapseWhitespace(input.slice(separatorIndex + 1));
    if (!title || !uri || !isLikelyLinkUri(uri)) return null;
    return { title, uri: normalizeUrlCandidate(uri) };
}

export function createCompactLinkTitle(uri: string): string {
    const candidate = normalizeUrlCandidate(uri);
    try {
        const url = new URL(candidate);
        if (url.protocol === 'mailto:') {
            return truncateMiddle(url.pathname || candidate);
        }

        const host = url.hostname.replace(/^www\./i, '');
        const segments = url.pathname
            .split('/')
            .filter(Boolean)
            .map((segment) => decodePathSegment(segment));

        let compact = host;
        if (segments.length === 1) {
            compact = `${host}/${segments[0]}`;
        } else if (segments.length === 2) {
            compact = `${host}/${segments[0]}/${segments[1]}`;
        } else if (segments.length > 2) {
            compact = `${host}/${segments[0]}/.../${segments[segments.length - 1]}`;
        }

        return truncateMiddle(compact);
    } catch {
        return truncateMiddle(candidate);
    }
}

export function getBareHttpUrl(input: string): string | null {
    const value = input.trim();
    if (!/^https?:\/\/[^/?#]/i.test(value) || /[\s\\|<>\p{Cc}]/u.test(value)) return null;
    try {
        return new URL(value).hostname ? value : null;
    } catch {
        return null;
    }
}

export function createCapturedWebLinkAttachment(uri: string, now = new Date()): Attachment {
    const createdAt = now.toISOString();
    return { id: generateUUID(), kind: 'link', title: createCompactLinkTitle(uri), uri, createdAt, updatedAt: createdAt };
}

export function normalizeLinkAttachmentInput(input: string): NormalizedAttachmentInput {
    const trimmed = collapseWhitespace(input);
    if (!trimmed) {
        return { kind: 'link', title: '', uri: '' };
    }

    const labeled = parseLabeledLinkInput(trimmed);
    if (labeled) {
        return {
            kind: 'link',
            title: labeled.title,
            uri: labeled.uri,
        };
    }

    const uri = normalizeUrlCandidate(trimmed);
    return {
        kind: 'link',
        title: createCompactLinkTitle(uri),
        uri,
    };
}

export function normalizeAttachmentInput(input: string): NormalizedAttachmentInput {
    const trimmed = input.trim();
    if (!trimmed) {
        return { kind: 'link', title: '', uri: '' };
    }

    if (isLikelyFilePath(trimmed)) {


        return {
            kind: 'link',
            title: getFileTitle(trimmed),
            uri: trimmed,
        };
    }

    return normalizeLinkAttachmentInput(trimmed);
}

type AttachmentLinkBatch =
    | { entries: NormalizedAttachmentInput[]; invalidLine: null }
    | { entries: []; invalidLine: number };

export function parseAttachmentLinkBatch(input: string, allowFilePaths = false): AttachmentLinkBatch {
    return readAttachmentLinkBatch(input, { allowFilePaths, allowIncompleteLinks: false });
}

export function parseSavedAttachmentLinkBatch(input: string): AttachmentLinkBatch {
    return readAttachmentLinkBatch(input, { allowFilePaths: false, allowIncompleteLinks: true });
}

function readAttachmentLinkBatch(
    input: string,
    { allowFilePaths, allowIncompleteLinks }: { allowFilePaths: boolean; allowIncompleteLinks: boolean },
): AttachmentLinkBatch {
    const entries: NormalizedAttachmentInput[] = [];
    for (const [index, raw] of input.split(/\r\n|\n|\r/).entries()) {
        const line = raw.trim();
        if (!line) continue;
        const entry = allowFilePaths ? normalizeAttachmentInput(line) : normalizeLinkAttachmentInput(line);
        const isFilePath = allowFilePaths && isLikelyFilePath(entry.uri);
        const isLink = isLikelyLinkUri(entry.uri) && (allowIncompleteLinks || !isIncompleteExternalLink(entry.uri));
        if (!entry.uri || (!isFilePath && !isLink)) {
            return { entries: [], invalidLine: index + 1 };
        }
        entries.push(entry);
    }
    return { entries, invalidLine: null };
}

export function getAttachmentDisplayTitle(attachment: Pick<Attachment, 'kind' | 'title' | 'uri'>): string {
    const rawTitle = collapseWhitespace(attachment.title || '');
    const rawUri = collapseWhitespace(attachment.uri || '');

    if (attachment.kind !== 'link') return rawTitle || rawUri;
    if (!rawTitle && !rawUri) return '';

    if (rawTitle && rawTitle !== rawUri) return rawTitle;
    return createCompactLinkTitle(rawUri || rawTitle);
}
