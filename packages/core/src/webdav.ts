import {
    ResponseTooLargeError,
    DEFAULT_TIMEOUT_MS,
    assertConnectionAllowed,
    cancelUnlockedResponseBody,
    createProgressStream,
    discardResponseBody,
    fetchWithTimeout,
    fetchWithTimeoutAndConsume,
    isAnsweredFromAnotherUrl,
    MAX_ERROR_BODY_BYTES,
    MAX_DOWNLOAD_BYTES,
    MAX_SYNC_DOCUMENT_BYTES,
    readDecodedResponseText,
    fileStartRange,
    isConnectionAllowed,
    readProvenFileStart,
    readResponseBody,
    readResponseText,
    SYNC_LOCAL_INSECURE_URL_OPTIONS,
    toUint8Array,
} from './http-utils';
import { WebdavOriginRejectedError } from './sync-service-utils';
import { isSyncLocationEmpty } from './sync-location-data';
import { logInfo, logWarn } from './logger';
import { traceSection } from './perf-trace';
import {
    decryptRemoteArtifactOrThrow,
    detectForeignSaltArtifact,
    isPlaintextSyncArtifact,
    SyncEncryptionTerminalError,
    SyncEncryptionRemoteVersionUnavailableError,
    syncEncryptedArtifactName,
} from './sync-encryption';
import { encryptSyncArtifact, inspectSyncArtifact, SYNC_ARTIFACT_MAGIC_TEXT, SyncCryptoUnsupportedError, type SyncCryptoPrimitives, type SyncKeyMaterial } from './sync-crypto';

export interface WebDavOptions {


    maxBytes?: number;
    startBytes?: number;
    username?: string;
    password?: string;
    headers?: Record<string, string>;
    timeoutMs?: number;
    fetcher?: typeof fetch;
    signal?: AbortSignal;
    onProgress?: (loaded: number, total: number) => void;
    allowInsecureHttp?: boolean;
    allowWeakFingerprint?: boolean;


    disableParentCollectionRetry?: boolean;


    treatOversizeAsAbsent?: boolean;
}

export type RemoteFileMetadata = {
    exists: boolean;
    fingerprint: string | null;
    etag: string | null;
    lastModified: string | null;
    contentLength: string | null;
};

export type RemoteJsonWriteResult = RemoteFileMetadata;

export type WebDavDocumentVersion = {
    exists: boolean;

    strongEtag: string | null;
};

export const WEBDAV_REMOTE_WRITE_CONFLICT = 'WEBDAV_REMOTE_WRITE_CONFLICT';

export class WebDavRemoteWriteConflictError extends Error {
    readonly status: number;

    constructor(status: number) {
        super(`${WEBDAV_REMOTE_WRITE_CONFLICT}: WebDAV document changed before replacement (${status})`);
        this.name = 'WebDavRemoteWriteConflictError';
        this.status = status;
    }
}

export const isWebdavRemoteWriteConflictError = (error: unknown): boolean => (
    error instanceof WebDavRemoteWriteConflictError
    || (error instanceof Error ? error.message : String(error ?? '')).includes(WEBDAV_REMOTE_WRITE_CONFLICT)
);

const WEBDAV_VERSION_MARKER = 'mindwtr-webdav-version';

class WebDavSyncDocumentReadError extends Error {
    constructor(message: string, readonly documentVersion: WebDavDocumentVersion) {
        super(message);
        this.name = 'WebDavSyncDocumentReadError';
    }
}


export const normalizeStrongWebdavEtag = (raw: string | null | undefined): string | null => {
    const value = raw?.trim() ?? '';
    if (value.length < 2 || /^W\//i.test(value) || value[0] !== '"' || value[value.length - 1] !== '"') {
        return null;
    }
    const opaque = value.slice(1, -1);
    for (const char of opaque) {
        const code = char.charCodeAt(0);
        if (char === '"' || code < 0x21 || code === 0x7f) return null;
    }
    return value;
};


export const getWebdavDocumentVersionFromError = (error: unknown): WebDavDocumentVersion | null => {
    if (error instanceof WebDavSyncDocumentReadError) return error.documentVersion;
    const message = error instanceof Error ? error.message : String(error ?? '');
    const match = new RegExp(`\\[${WEBDAV_VERSION_MARKER}:(missing|existing)(?::(none|"[^"]*"))?\\]`).exec(message);
    if (!match) return null;
    if (match[1] === 'missing') return { exists: false, strongEtag: null };
    return { exists: true, strongEtag: normalizeStrongWebdavEtag(match[2] === 'none' ? null : match[2]) };
};

const MAX_WEBDAV_MKCOL_DEPTH = 32;

function bytesToBase64(bytes: Uint8Array): string {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    let out = '';
    for (let i = 0; i < bytes.length; i += 3) {
        const b0 = bytes[i] ?? 0;
        const b1 = bytes[i + 1];
        const b2 = bytes[i + 2];

        const hasB1 = typeof b1 === 'number';
        const hasB2 = typeof b2 === 'number';

        const triplet = (b0 << 16) | ((b1 ?? 0) << 8) | (b2 ?? 0);

        out += alphabet[(triplet >> 18) & 0x3f];
        out += alphabet[(triplet >> 12) & 0x3f];
        out += hasB1 ? alphabet[(triplet >> 6) & 0x3f] : '=';
        out += hasB2 ? alphabet[triplet & 0x3f] : '=';
    }
    return out;
}

function encodeBase64Utf8(value: string): string {
    const Encoder = typeof TextEncoder === 'function' ? TextEncoder : undefined;
    if (Encoder) {
        return bytesToBase64(new Encoder().encode(value));
    }

    try {
        const encoded = encodeURIComponent(value);
        const bytes: number[] = [];
        for (let i = 0; i < encoded.length; i++) {
            const ch = encoded[i];
            if (ch === '%') {
                const hex = encoded.slice(i + 1, i + 3);
                bytes.push(Number.parseInt(hex, 16));
                i += 2;
            } else {
                bytes.push(ch.charCodeAt(0));
            }
        }
        return bytesToBase64(new Uint8Array(bytes));
    } catch {
        const bytes = new Uint8Array(value.split('').map((c) => c.charCodeAt(0) & 0xff));
        return bytesToBase64(bytes);
    }
}

export const WEBDAV_USER_AGENT = 'Mindwtr';

let loggedWebdavUserAgent = false;

export const applyDefaultWebdavUserAgent = (headers: Record<string, string>): Record<string, string> => {
    const hasCustomUserAgent = Object.keys(headers).some((name) => name.toLowerCase() === 'user-agent');
    if (!hasCustomUserAgent) {
        headers['User-Agent'] = WEBDAV_USER_AGENT;
    }
    if (!loggedWebdavUserAgent) {
        loggedWebdavUserAgent = true;
        logInfo('WebDAV default User-Agent applied', {
            scope: 'sync',
            force: true,
            context: {
                releaseCheck: 'v1.4.0/webdav-user-agent',
                outcome: hasCustomUserAgent ? 'custom' : 'applied',
                source: 'core',
            },
        });
    }
    return headers;
};

function buildHeaders(options: WebDavOptions): Record<string, string> {


    const headers: Record<string, string> = applyDefaultWebdavUserAgent({
        'Accept-Encoding': 'identity',
        ...(options.headers || {}),
    });
    if (options.username && typeof options.password === 'string') {
        headers.Authorization = `Basic ${encodeBase64Utf8(`${options.username}:${options.password}`)}`;
    }
    return headers;
}

function buildReadHeaders(options: WebDavOptions): Record<string, string> {
    const headers = buildHeaders(options);
    headers['Cache-Control'] = 'no-cache';
    headers.Pragma = 'no-cache';
    return headers;
}

function buildReadRequestInit(options: WebDavOptions, method: 'GET' | 'HEAD'): RequestInit {
    const init: RequestInit = {
        method,
        headers: buildReadHeaders(options),
    };
    if (options.signal) {
        init.signal = options.signal;
    }
    return init;
}

const WEBDAV_HTTPS_ERROR = 'WebDAV requires HTTPS for public URLs (HTTP allowed for localhost, private IPs, and local hostnames).';
const WEBDAV_TIMEOUT_ERROR = 'WebDAV request timed out';
const WEBDAV_REDIRECT_ERROR = 'WebDAV refused a redirect: the server sent the request to a public address without HTTPS.';
const WEBDAV_AUTOMKCOL_HEADER = 'X-NC-WebDAV-AutoMkcol';
const UTF8_BOM = '\uFEFF';
const warnedWeakFingerprintSources = new Set<string>();

type HttpRemoteFileFingerprintOptions = {
    allowWeakFingerprint?: boolean;
    warnOnWeakFingerprint?: boolean;
    warnOnceKey?: string;
};


const WEBDAV_WEB_UI_URL_ERROR = 'This looks like the Nextcloud/ownCloud web page address, not a WebDAV address. Copy the WebDAV URL from Files → File settings (like https://server/remote.php/dav/files/USERNAME/).';

const looksLikeWebUiUrl = (url: string): boolean => {
    try {
        const parsed = new URL(url);
        if (parsed.pathname.includes('/remote.php/')) return false;
        return parsed.pathname.includes('/apps/files') || parsed.searchParams.has('dir');
    } catch {
        return false;
    }
};

const webdavConnectionRule = (options: WebDavOptions) => ({
    ...SYNC_LOCAL_INSECURE_URL_OPTIONS,
    allowInsecureHttp: options.allowInsecureHttp,
});

export const webdavReadFetcher = (options: WebDavOptions) => async (url: string, init: RequestInit): Promise<Response> => {
    const response = await (options.fetcher ?? fetch)(url, init);
    if (response.url && !isConnectionAllowed(response.url, webdavConnectionRule(options))) {
        cancelUnlockedResponseBody(response);
        throw new Error(WEBDAV_REDIRECT_ERROR);
    }
    return response;
};

const assertWebdavUrl = (url: string, options: WebDavOptions): void => {
    assertConnectionAllowed(url, WEBDAV_HTTPS_ERROR, webdavConnectionRule(options));
    if (looksLikeWebUiUrl(url)) {
        throw new Error(WEBDAV_WEB_UI_URL_ERROR);
    }
};

export const buildHttpRemoteFileFingerprint = (
    source: string,
    metadata: Pick<RemoteFileMetadata, 'etag' | 'lastModified' | 'contentLength'>,
    options: HttpRemoteFileFingerprintOptions = {},
): string | null => {
    const etag = metadata.etag?.trim() || '';
    const lastModified = metadata.lastModified?.trim() || '';
    const contentLength = metadata.contentLength?.trim() || '';
    if (etag) {
        return `${source}:v1:etag=${etag}`;
    }
    if (lastModified && contentLength) {
        if (options.allowWeakFingerprint === false) {
            return null;
        }
        const shouldWarn = options.warnOnWeakFingerprint ?? source === 'webdav';
        const warnOnceKey = options.warnOnceKey ?? source;
        if (shouldWarn && !warnedWeakFingerprintSources.has(warnOnceKey)) {
            warnedWeakFingerprintSources.add(warnOnceKey);
            logWarn('WebDAV server did not provide ETag; using Last-Modified and Content-Length for fast sync fingerprint', {
                scope: 'sync',
                category: 'network',
                context: { source, warnOnceKey },
            });
        }
        return `${source}:v1:mtime=${lastModified}:len=${contentLength}`;
    }
    return null;
};

const metadataFromHeaders = (source: string, headers: Headers, options: HttpRemoteFileFingerprintOptions = {}): RemoteFileMetadata => {
    const etag = headers.get('etag');
    const lastModified = headers.get('last-modified');
    const contentLength = headers.get('content-length');
    return {
        exists: true,
        fingerprint: buildHttpRemoteFileFingerprint(source, { etag, lastModified, contentLength }, options),
        etag,
        lastModified,
        contentLength,
    };
};

const getWebdavWeakFingerprintWarningKey = (url: string): string => {
    try {
        const parsed = new URL(url);
        parsed.username = '';
        parsed.password = '';
        parsed.hash = '';
        parsed.protocol = parsed.protocol.toLowerCase();
        parsed.hostname = parsed.hostname.toLowerCase();
        parsed.pathname = parsed.pathname.replace(/\/+$/, '') || '/';
        return `webdav:${parsed.origin}${parsed.pathname}${parsed.search}`;
    } catch {
        return `webdav:${url.trim().replace(/\/+$/, '').toLowerCase()}`;
    }
};

export const __webdavTestUtils = {
    resetWeakFingerprintWarnings: () => warnedWeakFingerprintSources.clear(),
    resetWebdavUserAgentLog: () => { loggedWebdavUserAgent = false; },
};


const getWebdavParentCollectionUrl = (url: string): string | null => {
    try {
        const suffixStart = url.search(/[?#]/);
        const withoutSuffix = (suffixStart === -1 ? url : url.slice(0, suffixStart)).replace(/\/+$/, '');
        const schemeEnd = withoutSuffix.indexOf('://');
        if (schemeEnd === -1) return null;
        const pathStart = withoutSuffix.indexOf('/', schemeEnd + 3);
        if (pathStart === -1) return null;
        const lastSlash = withoutSuffix.lastIndexOf('/');
        if (lastSlash <= pathStart) return null;
        return withoutSuffix.slice(0, lastSlash);
    } catch {
        return null;
    }
};

const normalizeWebdavCollectionUrl = (url: string): string => {
    try {
        const parsed = new URL(url);
        parsed.pathname = `${parsed.pathname.replace(/\/+$/, '')}/`;
        return parsed.toString();
    } catch {
        return `${url.replace(/\/+$/, '')}/`;
    }
};

const createWebdavCollection = async (
    url: string,
    options: WebDavOptions,
): Promise<Response> => {
    const fetcher = options.fetcher ?? fetch;
    return fetchWithTimeoutAndConsume(
        normalizeWebdavCollectionUrl(url),
        { method: 'MKCOL', headers: buildHeaders(options) },
        options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        fetcher,
        WEBDAV_TIMEOUT_ERROR,
        async (response, signal) => {
            await discardResponseBody(response, signal);
            return response;
        },
    );
};

const webdavCollectionExists = async (
    url: string,
    options: WebDavOptions,
): Promise<boolean> => {
    const fetcher = webdavReadFetcher(options);
    return await fetchWithTimeoutAndConsume(
        normalizeWebdavCollectionUrl(url),
        {
            method: 'PROPFIND',
            headers: {
                Depth: '0',
                ...buildHeaders(options),
            },
        },
        options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        fetcher,
        WEBDAV_TIMEOUT_ERROR,
        async (res, signal) => {
            if (res.status === 404) {
                await discardResponseBody(res, signal);
                return false;
            }
            if (res.ok || res.status === 405) {
                await discardResponseBody(res, signal);
                return true;
            }
            const error = new Error(`WebDAV PROPFIND failed (${res.status})`);
            (error as { status?: number }).status = res.status;
            throw error;
        },
    );
};

const probeWebdavCollectionExists = async (
    url: string,
    options: WebDavOptions,
): Promise<boolean> => {
    try {
        return await webdavCollectionExists(url, options);
    } catch {
        return false;
    }
};

const isWebdavMkcolConflictError = (error: unknown): boolean => (
    error instanceof Error && error.message === 'WebDAV MKCOL failed (409)'
);

const ensureWebdavParentCollectionsBeforePut = async (
    url: string,
    options: WebDavOptions = {},
): Promise<void> => {
    try {
        await ensureWebdavParentCollections(url, options);
    } catch (error) {


        if (!isWebdavMkcolConflictError(error)) {
            throw error;
        }
    }
};

const ensureWebdavCollectionExists = async (
    url: string,
    options: WebDavOptions = {},
): Promise<void> => {
    const pendingChildren: string[] = [];
    let currentUrl = url;

    while (true) {
        const res = await createWebdavCollection(currentUrl, options);
        if (res.ok || res.status === 405) {
            break;
        }
        if (res.status === 409 && await probeWebdavCollectionExists(currentUrl, options)) {
            break;
        }
        if (res.status !== 409) {
            throw new Error(`WebDAV MKCOL failed (${res.status})`);
        }
        if (pendingChildren.length >= MAX_WEBDAV_MKCOL_DEPTH) {
            throw new Error('WebDAV MKCOL failed (max depth exceeded)');
        }
        const parentUrl = getWebdavParentCollectionUrl(currentUrl);
        if (!parentUrl || parentUrl === currentUrl) {
            throw new Error(`WebDAV MKCOL failed (${res.status})`);
        }
        pendingChildren.push(currentUrl);
        currentUrl = parentUrl;
    }

    while (pendingChildren.length > 0) {
        const childUrl = pendingChildren.pop()!;
        const res = await createWebdavCollection(childUrl, options);
        if (res.ok || res.status === 405) {
            continue;
        }
        if (res.status === 409 && await probeWebdavCollectionExists(childUrl, options)) {
            continue;
        }
        throw new Error(`WebDAV MKCOL failed (${res.status})`);
    }
};

const ensureWebdavParentCollections = async (
    url: string,
    options: WebDavOptions = {},
): Promise<void> => {
    const parentUrl = getWebdavParentCollectionUrl(url);
    if (!parentUrl) return;
    await ensureWebdavCollectionExists(parentUrl, options);
};

const parseOptionalWebdavJson = <T>(text: string): T | null => {
    const normalizedBody = text.startsWith(UTF8_BOM) ? text.slice(1).trim() : text.trim();
    if (!normalizedBody) return null;
    try {
        return JSON.parse(normalizedBody) as T;
    } catch (error) {
        throw new Error(`WebDAV GET failed: invalid JSON (${(error as Error).message})`);
    }
};

export async function webdavGetJson<T>(
    url: string,
    options: WebDavOptions = {}
): Promise<T | null> {
    assertWebdavUrl(url, options);
    const fetcher = webdavReadFetcher(options);
    return await fetchWithTimeoutAndConsume(
        url,
        buildReadRequestInit(options, 'GET'),
        options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        fetcher,
        WEBDAV_TIMEOUT_ERROR,
        async (res, signal) => {
            if (res.status === 404) return null;
            if (!res.ok) {
                const text = await readResponseText(res, MAX_ERROR_BODY_BYTES, signal).catch(() => '');
                const error = new Error(`WebDAV GET failed (${res.status}): ${text || res.statusText}`);
                (error as { status?: number }).status = res.status;
                throw error;
            }

            const text = await readResponseText(res, options.maxBytes ?? MAX_SYNC_DOCUMENT_BYTES, signal);
            return parseOptionalWebdavJson<T>(text);
        },
    );
}

export async function webdavPutJson(
    url: string,
    data: unknown,
    options: WebDavOptions = {}
): Promise<RemoteJsonWriteResult> {
    assertWebdavUrl(url, options);
    const fetcher = options.fetcher ?? fetch;
    const headers = buildHeaders(options);
    headers['Content-Type'] = headers['Content-Type'] || 'application/json';
    headers[WEBDAV_AUTOMKCOL_HEADER] = headers[WEBDAV_AUTOMKCOL_HEADER] || '1';

    const payload = traceSection('sync:serialize', () => JSON.stringify(data, null, 2));
    const sendPut = async (): Promise<WebDavPutResponse> => fetchWebdavPutAndConsumeError(
        url,
        {
            method: 'PUT',
            headers,
            body: payload,
            signal: options.signal,
        },
        fetcher,
        options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    );

    let res = await sendPut();
    if (
        !options.disableParentCollectionRetry
        && !res.ok
        && (res.status === 404 || res.status === 409)
    ) {
        await ensureWebdavParentCollectionsBeforePut(url, options);
        res = await sendPut();
    }

    if (!res.ok) {
        const isConditionalWrite = Object.keys(headers).some((name) => {
            const normalized = name.toLowerCase();
            return normalized === 'if-match' || normalized === 'if-none-match';
        });
        if (isConditionalWrite && (res.status === 409 || res.status === 412)) {
            throw new WebDavRemoteWriteConflictError(res.status);
        }
        const error = new Error(`WebDAV PUT failed (${res.status}): ${res.errorText || res.statusText}`);
        (error as { status?: number }).status = res.status;
        throw error;
    }
    return metadataFromHeaders('webdav', res.headers, {
        allowWeakFingerprint: options.allowWeakFingerprint,
        warnOnceKey: getWebdavWeakFingerprintWarningKey(url),
    });
}

type WebDavVersionedBytes = WebDavDocumentVersion & { bytes: Uint8Array | null };

type WebDavPutResponse = {
    ok: boolean;
    status: number;
    statusText: string;
    headers: Headers;
    errorText: string;
};

const fetchWebdavPutAndConsumeError = async (
    url: string,
    init: RequestInit,
    fetcher: typeof fetch,
    timeoutMs: number,
): Promise<WebDavPutResponse> => fetchWithTimeoutAndConsume(
    url,
    init,
    timeoutMs,
    fetcher,
    WEBDAV_TIMEOUT_ERROR,
    async (response, signal) => {
        const errorText = response.ok
            ? (await discardResponseBody(response, signal), '')
            : await readResponseText(response, MAX_ERROR_BODY_BYTES, signal).catch((error) => {
                if (signal?.aborted) throw error;
                return '';
            });
        return {
            ok: response.ok,
            status: response.status,
            statusText: response.statusText,
            headers: response.headers,
            errorText,
        };
    },
);


type WebDavConditionalBytesResult = WebDavVersionedBytes & {
    text?: string;
    notModified?: boolean;
};

async function webdavGetVersionedBytesOrNull(
    url: string,
    options: WebDavOptions,
    preferText = false,
    ifNoneMatch?: string | null,
): Promise<WebDavConditionalBytesResult> {
    assertWebdavUrl(url, options);
    const fetcher = webdavReadFetcher(options);
    const normalizedIfNoneMatch = ifNoneMatch ? normalizeStrongWebdavEtag(ifNoneMatch) : null;
    const requestOptions = normalizedIfNoneMatch
        ? {
            ...options,
            headers: {
                ...Object.fromEntries(
                    Object.entries(options.headers ?? {}).filter(([name]) => name.toLowerCase() !== 'if-none-match'),
                ),
                'If-None-Match': normalizedIfNoneMatch,
            },
        }
        : options;
    let mismatched304 = false;
    const result = await fetchWithTimeoutAndConsume(
        url,
        buildReadRequestInit(requestOptions, 'GET'),
        options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        fetcher,
        WEBDAV_TIMEOUT_ERROR,
        async (res, signal): Promise<WebDavConditionalBytesResult> => {
            if (res.status === 404) return { bytes: null, exists: false, strongEtag: null };
            if (res.status === 304 && normalizedIfNoneMatch) {
                const responseEtagHeader = res.headers.get('etag');
                const responseStrongEtag = responseEtagHeader ? normalizeStrongWebdavEtag(responseEtagHeader) : null;
                await discardResponseBody(res, signal);
                if (!responseEtagHeader || responseStrongEtag === normalizedIfNoneMatch) {
                    return { bytes: null, exists: true, strongEtag: normalizedIfNoneMatch, notModified: true };
                }
                mismatched304 = true;
                return { bytes: null, exists: true, strongEtag: null };
            }
            if (!res.ok) {
                const text = await readResponseText(res, MAX_ERROR_BODY_BYTES, signal).catch(() => '');
                const error = new Error(`WebDAV GET failed (${res.status}): ${text || res.statusText}`);
                (error as { status?: number }).status = res.status;
                throw error;
            }
            const strongEtag = normalizeStrongWebdavEtag(res.headers.get('etag'));


            const text = preferText ? await readDecodedResponseText(res, MAX_SYNC_DOCUMENT_BYTES, signal) : null;
            if (text !== null && !text.startsWith(SYNC_ARTIFACT_MAGIC_TEXT)) return { bytes: null, text, exists: true, strongEtag };
            return {
                bytes: new Uint8Array(await readResponseBody(res, undefined, MAX_SYNC_DOCUMENT_BYTES, signal)),
                exists: true,
                strongEtag,
            };
        },
    );
    if (mismatched304) {
        return webdavGetVersionedBytesOrNull(url, options, preferText);
    }
    return result;
}

const withWebdavDocumentWriteCondition = (
    options: WebDavOptions,
    expectedEtag: string | null,
): WebDavOptions => {
    const headers = Object.fromEntries(
        Object.entries(options.headers ?? {}).filter(([name]) => {
            const normalized = name.toLowerCase();
            return normalized !== 'if-match' && normalized !== 'if-none-match';
        }),
    );
    if (expectedEtag === null) {
        headers['If-None-Match'] = '*';
    } else {
        const strongEtag = normalizeStrongWebdavEtag(expectedEtag);
        if (!strongEtag) throw new Error('WebDAV replacement requires a valid strong ETag');
        headers['If-Match'] = strongEtag;
    }
    return { ...options, headers };
};

async function putWebdavBytes(
    url: string,
    bytes: Uint8Array,
    options: WebDavOptions,
): Promise<RemoteJsonWriteResult> {
    assertWebdavUrl(url, options);
    const fetcher = options.fetcher ?? fetch;
    const headers = buildHeaders(options);
    headers['Content-Type'] = 'application/octet-stream';
    headers[WEBDAV_AUTOMKCOL_HEADER] = headers[WEBDAV_AUTOMKCOL_HEADER] || '1';
    const body = new Uint8Array(bytes);
    const sendPut = async (): Promise<WebDavPutResponse> => fetchWebdavPutAndConsumeError(
        url,
        { method: 'PUT', headers, body, signal: options.signal },
        fetcher,
        options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    );
    let res = await sendPut();
    if (
        !options.disableParentCollectionRetry
        && !res.ok
        && (res.status === 404 || res.status === 409)
    ) {
        await ensureWebdavParentCollectionsBeforePut(url, options);
        res = await sendPut();
    }
    if (!res.ok) {
        if (res.status === 409 || res.status === 412) {
            throw new WebDavRemoteWriteConflictError(res.status);
        }
        const error = new Error(`WebDAV PUT failed (${res.status}): ${res.errorText || res.statusText}`);
        (error as { status?: number }).status = res.status;
        throw error;
    }
    return metadataFromHeaders('webdav', res.headers, {
        allowWeakFingerprint: options.allowWeakFingerprint,
        warnOnceKey: getWebdavWeakFingerprintWarningKey(url),
    });
}

export type WebDavSyncDataOptions = WebDavOptions & {


    material?: SyncKeyMaterial;
    cryptoPrims?: SyncCryptoPrimitives;


    expectedEtag?: string | null;


    ifNoneMatch?: string | null;


    legacyUnconditionalPlaintext?: boolean;
};

export type WebDavSyncDataResult<T> = WebDavDocumentVersion & (
    | { state: 'data'; data: T | null }
    | { state: 'not-modified' }


    | { state: 'encrypted-no-key'; salt: Uint8Array; params: import('./sync-crypto').SyncCryptoKdfParams }


    | { state: 'remote-plaintext' }
);

const unexpectedWebdavArtifact = (message: string): never => {
    throw new SyncEncryptionTerminalError(new SyncCryptoUnsupportedError(message));
};


export async function webdavGetSyncDocument<T>(
    url: string,
    options: WebDavSyncDataOptions = {},
): Promise<WebDavSyncDataResult<T>> {
    const { material, cryptoPrims, expectedEtag: _expectedEtag, ifNoneMatch, ...webdavOptions } = options;
    if (material) {
        const remote = await webdavGetVersionedBytesOrNull(syncEncryptedArtifactName(url), webdavOptions, false, ifNoneMatch);
        if (remote.notModified) {
            return { state: 'not-modified', exists: true, strongEtag: remote.strongEtag };
        }
        if (!remote.bytes) {


            const plain = await webdavGetVersionedBytesOrNull(url, webdavOptions);
            if (isPlaintextSyncArtifact(plain.bytes)) {
                return { state: 'remote-plaintext', exists: true, strongEtag: plain.strongEtag };
            }
            if (plain.bytes?.some((byte) => byte > 0x20)) {
                return unexpectedWebdavArtifact(
                    'Ciphertext or an unsupported artifact was found at the plaintext WebDAV artifact name',
                );
            }
            return { state: 'data', data: null, exists: false, strongEtag: null };
        }


        const foreign = detectForeignSaltArtifact(remote.bytes, material);
        if (foreign) return { state: 'encrypted-no-key', salt: foreign.salt, params: foreign.params, exists: true, strongEtag: remote.strongEtag };
        const plaintext = await decryptRemoteArtifactOrThrow(remote.bytes, material.key, cryptoPrims, { kind: 'document' });
        try {
            return {
                state: 'data',
                data: traceSection('sync:jsonParse', () => JSON.parse(traceSection('sync:utf8Decode', () => new TextDecoder().decode(plaintext)))) as T,
                exists: true,
                strongEtag: remote.strongEtag,
            };
        } catch (error) {
            throw new WebDavSyncDocumentReadError(
                `WebDAV GET failed: invalid JSON (${(error as Error).message})`,
                { exists: true, strongEtag: remote.strongEtag },
            );
        }
    }

    const remote = await webdavGetVersionedBytesOrNull(url, webdavOptions, true, ifNoneMatch);
    if (remote.notModified) {
        return { state: 'not-modified', exists: true, strongEtag: remote.strongEtag };
    }
    if (remote.bytes || remote.text !== undefined) {
        const inspected = remote.bytes ? inspectSyncArtifact(remote.bytes) : { kind: 'plaintext' as const };
        if (inspected.kind === 'encrypted') {
            return {
                state: 'encrypted-no-key',
                salt: inspected.salt,
                params: inspected.params,
                exists: true,
                strongEtag: remote.strongEtag,
            };
        }
        if (inspected.kind === 'unsupported') {
            return unexpectedWebdavArtifact(inspected.reason);
        }
        const text = remote.text ?? traceSection('sync:utf8Decode', () => new TextDecoder().decode(remote.bytes!));
        const normalizedBody = text.startsWith(UTF8_BOM) ? text.slice(1).trim() : text.trim();
        if (normalizedBody) {
            try {
                return {
                    state: 'data',
                    data: traceSection('sync:jsonParse', () => JSON.parse(normalizedBody)) as T,
                    exists: true,
                    strongEtag: remote.strongEtag,
                };
            } catch (error) {
                throw new WebDavSyncDocumentReadError(
                    `WebDAV GET failed: invalid JSON (${(error as Error).message})`,
                    { exists: true, strongEtag: remote.strongEtag },
                );
            }
        }
    }

    const encrypted = await webdavGetVersionedBytesOrNull(syncEncryptedArtifactName(url), webdavOptions);
    if (encrypted.bytes) {
        const inspected = inspectSyncArtifact(encrypted.bytes);
        if (inspected.kind === 'encrypted') {
            return {
                state: 'encrypted-no-key',
                salt: inspected.salt,
                params: inspected.params,
                exists: true,
                strongEtag: encrypted.strongEtag,
            };
        }
        if (inspected.kind === 'unsupported') {
            return unexpectedWebdavArtifact(inspected.reason);
        }
        if (encrypted.bytes.some((byte) => byte > 0x20)) {
            return unexpectedWebdavArtifact(
                'Plaintext was found at the encrypted WebDAV artifact name',
            );
        }
    }
    return { state: 'data', data: null, exists: remote.exists, strongEtag: remote.strongEtag };
}

export async function webdavPutSyncDocument(
    url: string,
    data: unknown,
    options: WebDavSyncDataOptions = {},
): Promise<RemoteJsonWriteResult> {
    const legacyPlaintext = options.legacyUnconditionalPlaintext === true;
    if (!legacyPlaintext && !Object.prototype.hasOwnProperty.call(options, 'expectedEtag')) {
        throw new Error('WebDAV sync-document write requires an expected ETag or an explicit create condition');
    }
    const {
        material,
        cryptoPrims,
        expectedEtag = null,
        legacyUnconditionalPlaintext: _legacyUnconditionalPlaintext,
        ...webdavOptions
    } = options;
    if (legacyPlaintext) {
        if (material) {
            throw new SyncEncryptionRemoteVersionUnavailableError('Encrypted WebDAV sync document');
        }
        if (Object.prototype.hasOwnProperty.call(options, 'expectedEtag')) {
            throw new Error('Legacy WebDAV plaintext write cannot also carry a conditional generation');
        }
        return webdavPutJson(url, data, {
            ...webdavOptions,
            disableParentCollectionRetry: true,
        });
    }
    const conditionalOptions = withWebdavDocumentWriteCondition(webdavOptions, expectedEtag);
    if (!material) {
        return webdavPutJson(url, data, conditionalOptions);
    }
    const plaintext = new TextEncoder().encode(JSON.stringify(data, null, 2));
    const sealed = await encryptSyncArtifact(plaintext, material, cryptoPrims, { kind: 'document' });
    return putWebdavBytes(syncEncryptedArtifactName(url), sealed, conditionalOptions);
}

export async function webdavMakeDirectory(
    url: string,
    options: WebDavOptions = {}
): Promise<void> {
    assertWebdavUrl(url, options);
    await ensureWebdavCollectionExists(url, options);
}

export async function webdavPutFile(
    url: string,
    data: ArrayBuffer | Uint8Array | Blob,
    contentType: string,
    options: WebDavOptions = {}
): Promise<void> {
    assertWebdavUrl(url, options);
    const fetcher = options.fetcher ?? fetch;
    const payloadBytes = await toUint8Array(data);
    const buildRequest = (): { headers: Record<string, string>; body: BodyInit } => {
        const headers = buildHeaders(options);
        headers['Content-Type'] = contentType || 'application/octet-stream';
        headers[WEBDAV_AUTOMKCOL_HEADER] = headers[WEBDAV_AUTOMKCOL_HEADER] || '1';

        const bodyBytes = new Uint8Array(payloadBytes);
        let body: BodyInit = bodyBytes;
        if (options.onProgress) {
            const stream = createProgressStream(bodyBytes, options.onProgress);
            body = stream ?? bodyBytes;
            if (!headers['Content-Length']) {
                headers['Content-Length'] = String(bodyBytes.length);
            }
        }

        return { body, headers };
    };
    const sendPut = async (): Promise<Response> => {
        const { headers, body } = buildRequest();
        return fetchWithTimeoutAndConsume(
            url,
            { method: 'PUT', headers, body, signal: options.signal },
            options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
            fetcher,
            WEBDAV_TIMEOUT_ERROR,
            async (response, signal) => {
                await discardResponseBody(response, signal);
                return response;
            },
        );
    };

    let res = await sendPut();
    if (!res.ok && (res.status === 404 || res.status === 409)) {
        await ensureWebdavParentCollectionsBeforePut(url, options);
        res = await sendPut();
    }

    if (!res.ok) {
        const error = new Error(`WebDAV File PUT failed (${res.status})`);
        (error as { status?: number }).status = res.status;
        throw error;
    }
}


export async function webdavGetFileVersionedWithServerTime(
    url: string,
    options: WebDavOptions = {},
): Promise<{ bytes: Uint8Array | null; version: string | null; serverNowMs: number | null }> {
    assertWebdavUrl(url, options);
    const fetcher = webdavReadFetcher(options);
    const { startBytes } = options;
    return await fetchWithTimeoutAndConsume(
        url,
        buildReadRequestInit(startBytes === undefined ? options : {
            ...options, headers: { ...options.headers, ...fileStartRange(startBytes) },
        }, 'GET'),
        options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        fetcher,
        WEBDAV_TIMEOUT_ERROR,
        async (res, signal) => {
            const parsedServerNow = Date.parse(res.headers.get('date') ?? '');
            const serverNowMs = Number.isFinite(parsedServerNow) ? parsedServerNow : null;
            if (res.status === 404) return { bytes: null, version: null, serverNowMs };
            if (startBytes !== undefined && (res.ok || res.status === 416)) {
                return { bytes: await readProvenFileStart(res, startBytes, signal), version: null, serverNowMs };
            }
            if (!res.ok) {
                if (res.status === 401) {
                    const failure = await readResponseText(res, MAX_ERROR_BODY_BYTES, signal)
                        .then(text => JSON.parse(text)).catch(() => null);
                    if (failure?.msg === 'Auth failed: invalid request origin') throw new WebdavOriginRejectedError();
                }
                const error = new Error(`WebDAV File GET failed (${res.status})`);
                (error as { status?: number }).status = res.status;
                throw error;
            }
            let body: ArrayBuffer;
            try {
                body = await readResponseBody(
                    res,
                    options.onProgress,
                    options.maxBytes ?? MAX_DOWNLOAD_BYTES,
                    signal,
                );
            } catch (error) {
                if (options.treatOversizeAsAbsent && error instanceof ResponseTooLargeError) {
                    return { bytes: null, version: null, serverNowMs };
                }
                throw error;
            }
            return {
                bytes: new Uint8Array(body),
                version: normalizeStrongWebdavEtag(res.headers.get('etag')),
                serverNowMs,
            };
        },
    );
}


export async function webdavGetFileVersioned(
    url: string,
    options: WebDavOptions = {},
): Promise<{ bytes: Uint8Array | null; version: string | null }> {
    const { bytes, version } = await webdavGetFileVersionedWithServerTime(url, options);
    return { bytes, version };
}

const webdavStrongEtagProbeUrl = (documentUrl: string): string => {
    const probeId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    const suffixStart = documentUrl.search(/[?#]/);
    const documentPath = suffixStart === -1 ? documentUrl : documentUrl.slice(0, suffixStart);
    const suffix = suffixStart === -1 ? '' : documentUrl.slice(suffixStart);
    return `${documentPath}.mindwtr-etag-probe-${probeId}${suffix}`;
};

const WEBDAV_CONDITIONAL_PROBE_PAYLOADS = {
    initial: 'mindwtr strong-etag capability probe v1',
    replacement: 'mindwtr strong-etag capability probe v2',
    stale: 'mindwtr stale conditional-write probe',
} as const;
const WEBDAV_CONDITIONAL_PROBE_PAYLOAD_SET = new Set<string>(
    Object.values(WEBDAV_CONDITIONAL_PROBE_PAYLOADS),
);

const requireWebdavConditionalConflict = async (
    operation: () => Promise<void>,
    capability: string,
): Promise<void> => {
    try {
        await operation();
    } catch (error) {
        if (isWebdavRemoteWriteConflictError(error)) return;
        throw error;
    }
    throw new SyncEncryptionRemoteVersionUnavailableError(capability);
};

const webdavProbeBytesEqual = (left: Uint8Array | null, right: Uint8Array): boolean => {
    if (!left || left.length !== right.length) return false;
    for (let index = 0; index < left.length; index += 1) {
        if (left[index] !== right[index]) return false;
    }
    return true;
};

const removeAccidentalWebdavProbeResidue = async (
    documentUrl: string,
    current: { bytes: Uint8Array | null; version: string | null },
    options: WebDavOptions,
): Promise<boolean> => {
    if (
        !current.bytes
        || !WEBDAV_CONDITIONAL_PROBE_PAYLOAD_SET.has(new TextDecoder().decode(current.bytes))
    ) {
        return false;
    }
    if (!current.version) {
        throw new SyncEncryptionRemoteVersionUnavailableError('WebDAV capability-probe residue');
    }


    await webdavDeleteFileVersioned(documentUrl, current.version, options);
    return true;
};

const assertWebdavConditionalWriteSupport = async (
    documentUrl: string,
    options: WebDavOptions,
): Promise<void> => {
    const probeUrl = webdavStrongEtagProbeUrl(documentUrl);
    const initialBytes = new TextEncoder().encode(WEBDAV_CONDITIONAL_PROBE_PAYLOADS.initial);
    const replacementBytes = new TextEncoder().encode(WEBDAV_CONDITIONAL_PROBE_PAYLOADS.replacement);
    const staleBytes = new TextEncoder().encode(WEBDAV_CONDITIONAL_PROBE_PAYLOADS.stale);
    let created = false;
    let hasSafeProbeVersion = false;

    try {
        await webdavPutFileVersioned(
            probeUrl,
            initialBytes,
            'application/octet-stream',
            null,
            options,
        );
        created = true;
        const initial = await webdavGetFileVersioned(probeUrl, options);
        if (!webdavProbeBytesEqual(initial.bytes, initialBytes) || !initial.version) {
            throw new SyncEncryptionRemoteVersionUnavailableError('WebDAV capability probe');
        }
        const initialVersion = initial.version;
        hasSafeProbeVersion = true;

        await requireWebdavConditionalConflict(
            () => webdavPutFileVersioned(
                probeUrl,
                replacementBytes,
                'application/octet-stream',
                null,
                options,
            ),
            'WebDAV If-None-Match enforcement',
        );

        await webdavPutFileVersioned(
            probeUrl,
            replacementBytes,
            'application/octet-stream',
            initialVersion,
            options,
        );
        const replacement = await webdavGetFileVersioned(probeUrl, options);
        if (
            !webdavProbeBytesEqual(replacement.bytes, replacementBytes)
            || !replacement.version
            || replacement.version === initialVersion
        ) {
            throw new SyncEncryptionRemoteVersionUnavailableError('WebDAV If-Match replacement');
        }

        await requireWebdavConditionalConflict(
            () => webdavPutFileVersioned(
                probeUrl,
                staleBytes,
                'application/octet-stream',
                initialVersion,
                options,
            ),
            'WebDAV stale If-Match enforcement',
        );

        await requireWebdavConditionalConflict(
            () => webdavDeleteFileVersioned(probeUrl, initialVersion, options),
            'WebDAV stale If-Match delete enforcement',
        );
        const retained = await webdavGetFileVersioned(probeUrl, options);
        if (
            !webdavProbeBytesEqual(retained.bytes, replacementBytes)
            || retained.version !== replacement.version
        ) {
            throw new SyncEncryptionRemoteVersionUnavailableError('WebDAV conditional delete retention');
        }
        await webdavDeleteFileVersioned(probeUrl, retained.version, options);
        created = false;
    } finally {
        if (created && hasSafeProbeVersion) {


            const latest = await webdavGetFileVersioned(probeUrl, options).catch(() => null);
            if (latest?.bytes && latest.version) {
                await webdavDeleteFileVersioned(probeUrl, latest.version, options).catch(() => undefined);
            }
        }
    }
};

export type WebdavSyncCompatibility = 'strong-etag' | 'legacy-plaintext';

export type WebdavSyncCompatibilityPolicy = {
    requireStrongEtag?: boolean;
};


export async function probeWebdavSyncCompatibility(
    documentUrl: string,
    { onEmptyLocation, ...options }: WebDavOptions & { onEmptyLocation?: () => void } = {},
    policy: WebdavSyncCompatibilityPolicy = {},
): Promise<WebdavSyncCompatibility> {
    const documentOptions = {
        ...options,
        maxBytes: options.maxBytes ?? MAX_SYNC_DOCUMENT_BYTES,
    };
    const reportEmptyLocation = async (): Promise<void> => {
        if (!onEmptyLocation) return;
        const mayHoldEncryptedLibrary = await webdavFileExists(syncEncryptedArtifactName(documentUrl), options).catch(() => true);
        if (!mayHoldEncryptedLibrary) onEmptyLocation();
    };
    const current = await webdavGetFileVersioned(documentUrl, documentOptions);
    if (current.bytes === null) {
        await reportEmptyLocation();
        if (!policy.requireStrongEtag) return 'legacy-plaintext';
        await assertWebdavConditionalWriteSupport(documentUrl, documentOptions);
        return 'strong-etag';
    }
    if (await removeAccidentalWebdavProbeResidue(documentUrl, current, documentOptions)) {
        await reportEmptyLocation();
        if (!policy.requireStrongEtag) return 'legacy-plaintext';
        await assertWebdavConditionalWriteSupport(documentUrl, documentOptions);
        return 'strong-etag';
    }
    const document = parseOptionalWebdavJson(new TextDecoder().decode(current.bytes));
    if (isSyncLocationEmpty(document)) await reportEmptyLocation();
    if (!current.version) {
        if (policy.requireStrongEtag) {
            throw new SyncEncryptionRemoteVersionUnavailableError('WebDAV data.json');
        }
        return 'legacy-plaintext';
    }
    try {
        await assertWebdavConditionalWriteSupport(documentUrl, documentOptions);
    } catch (error) {


        if (!policy.requireStrongEtag && error instanceof SyncEncryptionRemoteVersionUnavailableError) {
            return 'legacy-plaintext';
        }
        throw error;
    }
    return 'strong-etag';
}


export async function assertWebdavStrongEtagSupport(
    documentUrl: string,
    options: WebDavOptions = {},
): Promise<void> {
    const documentOptions = {
        ...options,
        maxBytes: options.maxBytes ?? MAX_SYNC_DOCUMENT_BYTES,
    };
    const current = await webdavGetFileVersioned(documentUrl, documentOptions);
    if (await removeAccidentalWebdavProbeResidue(documentUrl, current, documentOptions)) {
        await assertWebdavConditionalWriteSupport(documentUrl, documentOptions);
        return;
    }
    if (current.bytes !== null) {
        if (!current.version) throw new SyncEncryptionRemoteVersionUnavailableError('WebDAV data.json');


        parseOptionalWebdavJson(new TextDecoder().decode(current.bytes));
    }
    await assertWebdavConditionalWriteSupport(documentUrl, documentOptions);
}


export async function webdavPutFileVersioned(
    url: string,
    data: ArrayBuffer | Uint8Array | Blob,
    contentType: string,
    expectedEtag: string | null,
    options: WebDavOptions = {},
): Promise<void> {
    try {
        await webdavPutFile(
            url,
            data,
            contentType,
            withWebdavDocumentWriteCondition(options, expectedEtag),
        );
    } catch (error) {
        const status = (error as { status?: number } | null)?.status;
        if (status === 409 || status === 412) throw new WebDavRemoteWriteConflictError(status);
        throw error;
    }
}

export async function webdavFileExists(
    url: string,
    options: WebDavOptions = {}
): Promise<boolean> {
    assertWebdavUrl(url, options);
    const fetcher = webdavReadFetcher(options);
    const res = await fetchWithTimeout(
        url,
        buildReadRequestInit(options, 'HEAD'),
        options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        fetcher,
        WEBDAV_TIMEOUT_ERROR,
    );

    if (res.status === 404) return false;
    if (res.status === 405) return true;
    if (!res.ok) {
        const error = new Error(`WebDAV HEAD failed (${res.status})`);
        (error as { status?: number }).status = res.status;
        throw error;
    }
    return true;
}

export async function webdavHeadFile(
    url: string,
    options: WebDavOptions = {}
): Promise<RemoteFileMetadata> {
    assertWebdavUrl(url, options);
    const fetcher = webdavReadFetcher(options);
    const res = await fetchWithTimeout(
        url,
        buildReadRequestInit(options, 'HEAD'),
        options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        fetcher,
        WEBDAV_TIMEOUT_ERROR,
    );

    if (res.status === 404) {
        return {
            exists: false,
            fingerprint: null,
            etag: null,
            lastModified: null,
            contentLength: null,
        };
    }
    if (!res.ok) {
        const error = new Error(`WebDAV HEAD failed (${res.status})`);
        (error as { status?: number }).status = res.status;
        throw error;
    }
    return metadataFromHeaders('webdav', res.headers, {
        allowWeakFingerprint: options.allowWeakFingerprint,
        warnOnceKey: getWebdavWeakFingerprintWarningKey(url),
        warnOnWeakFingerprint: true,
    });
}


export async function webdavConfirmUploadedFile(
    url: string,
    expectedBytes: number,
    options: WebDavOptions = {}
): Promise<{ confirmed: boolean; redirected: boolean; status: number }> {
    assertWebdavUrl(url, options);
    const res = await fetchWithTimeout(
        url,
        buildReadRequestInit(options, 'HEAD'),
        options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        webdavReadFetcher(options),
        WEBDAV_TIMEOUT_ERROR,
    );
    const length = res.headers.get('content-length');
    const redirected = isAnsweredFromAnotherUrl(url, res.url);
    return {
        confirmed: res.ok && !redirected && (length === null || Number(length) === expectedBytes),
        redirected,
        status: res.status,
    };
}

export async function webdavGetFile(
    url: string,
    options: WebDavOptions = {}
): Promise<ArrayBuffer> {
    assertWebdavUrl(url, options);
    const fetcher = webdavReadFetcher(options);
    return await fetchWithTimeoutAndConsume(
        url,
        buildReadRequestInit(options, 'GET'),
        options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        fetcher,
        WEBDAV_TIMEOUT_ERROR,
        async (res, signal) => {
            if (!res.ok) {
                const error = new Error(`WebDAV File GET failed (${res.status})`);
                (error as { status?: number }).status = res.status;
                throw error;
            }

            return await readResponseBody(res, options.onProgress, options.maxBytes ?? MAX_DOWNLOAD_BYTES, signal);
        },
    );
}

export async function webdavDeleteFile(
    url: string,
    options: WebDavOptions = {}
): Promise<void> {
    assertWebdavUrl(url, options);
    const fetcher = options.fetcher ?? fetch;
    await fetchWithTimeoutAndConsume(
        url,
        { method: 'DELETE', headers: buildHeaders(options) },
        options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        fetcher,
        WEBDAV_TIMEOUT_ERROR,
        async (res, signal) => {
            if (!res.ok && res.status !== 404) throw new Error(`WebDAV DELETE failed (${res.status})`);
            await discardResponseBody(res, signal);
        },
    );
}


export async function webdavDeleteFileVersioned(
    url: string,
    expectedEtag: string,
    options: WebDavOptions = {},
): Promise<void> {
    assertWebdavUrl(url, options);
    const strongEtag = normalizeStrongWebdavEtag(expectedEtag);
    if (!strongEtag) throw new Error('WebDAV conditional delete requires a valid strong ETag');
    const fetcher = options.fetcher ?? fetch;
    const headers = buildHeaders(options);
    headers['If-Match'] = strongEtag;
    await fetchWithTimeoutAndConsume(
        url,
        { method: 'DELETE', headers },
        options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        fetcher,
        WEBDAV_TIMEOUT_ERROR,
        async (res, signal) => {
            if (res.status === 404 || res.status === 409 || res.status === 412) {
                throw new WebDavRemoteWriteConflictError(res.status);
            }
            if (!res.ok) throw new Error(`WebDAV DELETE failed (${res.status})`);
            await discardResponseBody(res, signal);
        },
    );
}
