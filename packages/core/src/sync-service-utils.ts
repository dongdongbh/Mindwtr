import { sanitizeLogMessage } from './log-sanitize';
import { isWebdavRateLimitedError } from './sync-runtime-utils';

export type SyncBackend = 'off' | 'file' | 'webdav' | 'cloud' | 'cloudkit';
export type SyncCloudProvider = 'dropbox' | 'selfhosted';
export const SYNC_FILE_LOCK_BUSY_CODE = 'SYNC_FILE_LOCK_BUSY';
export const SYNC_FILE_LOCK_UNAVAILABLE_CODE = 'SYNC_FILE_LOCK_UNAVAILABLE';
export const SYNC_FILE_GENERATION_CORRUPT_CODE = 'SYNC_FILE_GENERATION_CORRUPT';
export const DEFAULT_FILE_SYNC_LOCK_RETRY_AFTER_MS = 5_000;
const FILE_SYNC_LOCK_UNAVAILABLE_PATTERN = /SYNC_FILE_LOCK_UNAVAILABLE|Safe File Sync locking is unavailable|cannot safely lock this File Sync location/i;
const FILE_SYNC_GENERATION_CORRUPT_PATTERN = /SYNC_FILE_GENERATION_CORRUPT|File Sync attachment generation remains corrupt after bounded retries/i;

export class WebdavOriginRejectedError extends Error {
    readonly status = 401;

    constructor() {
        super('The WebDAV server rejected the request origin (401).');
        this.name = 'WebdavOriginRejectedError';
    }
}

export class SyncFileLockBusyError extends Error {
    constructor(public readonly retryAfterMs = DEFAULT_FILE_SYNC_LOCK_RETRY_AFTER_MS) {
        super('File Sync is temporarily busy because another Mindwtr operation holds the folder lock.');
        this.name = 'SyncFileLockBusyError';
    }
}

export class SyncFileLockUnavailableError extends Error {
    constructor(message = 'Safe File Sync locking is unavailable for this location. Re-select the sync folder, restart Mindwtr, or use WebDAV.') {
        super(message);
        this.name = 'SyncFileLockUnavailableError';
    }
}


export class SyncFileGenerationCorruptError extends Error {
    readonly code = SYNC_FILE_GENERATION_CORRUPT_CODE;

    constructor() {
        super('File Sync attachment generation remains corrupt after bounded retries');
        this.name = 'SyncFileGenerationCorruptError';
    }
}


export const normalizeSyncFileLockError = (error: unknown): unknown => {
    if (error instanceof SyncFileLockBusyError || error instanceof SyncFileLockUnavailableError) return error;
    const message = String(error ?? '');
    if (message.includes(SYNC_FILE_LOCK_BUSY_CODE) || /sync lock held by another process/i.test(message)) {
        return new SyncFileLockBusyError();
    }
    if (
        message.includes(SYNC_FILE_LOCK_UNAVAILABLE_CODE)
        || /failed to acquire an exclusive sync lock/i.test(message)
        || /failed to open sync lock/i.test(message)
        || /File Sync lease state is unavailable/i.test(message)
    ) {
        const normalized = new SyncFileLockUnavailableError();
        (normalized as Error & { cause?: unknown }).cause = error;
        return normalized;
    }
    return error;
};

export const isSyncFileLockUnavailableError = (errorOrMessage: unknown): boolean => (
    errorOrMessage instanceof SyncFileLockUnavailableError
    || FILE_SYNC_LOCK_UNAVAILABLE_PATTERN.test(String(errorOrMessage ?? ''))
);

export const isSyncFileGenerationCorruptError = (errorOrMessage: unknown): boolean => (
    errorOrMessage instanceof SyncFileGenerationCorruptError
    || FILE_SYNC_GENERATION_CORRUPT_PATTERN.test(String(errorOrMessage ?? ''))
);
export type AutoSyncConfig = {
    backend: SyncBackend;
    filePath?: string;
    webdavUrl?: string;
    cloudProvider?: SyncCloudProvider;
    cloudUrl?: string;
    dropboxAppKey?: string;
    isDropboxConnected?: boolean;
};

export const SYNC_FILE_NAME = 'data.json';
export const LEGACY_SYNC_FILE_NAME = 'mindwtr-sync.json';
const READONLY_ERROR_PATTERN = /isn't writable|not writable|read-only|read only|permission denied|EACCES/i;
const OFFLINE_ERROR_PATTERNS = [
    /offline state detected/i,
    /interrupted while the app was suspended/i,
    /network request failed/i,
    /internet connection appears to be offline/i,
    /airplane mode/i,
    /unable to resolve host/i,
    /failed host lookup/i,
    /name or service not known/i,
    /nodename nor servname provided/i,
    /unknownhostexception/i,
    /eai_again/i,
    /enotfound/i,
    /network is unreachable/i,
    /no route to host/i,
    /software caused connection abort/i,
    /econnreset/i,
    /econnaborted/i,
    /etimedout/i,
    /failed to connect to/i,
];

export const normalizePath = (input: string): string => input.replace(/\\/g, '/').toLowerCase();

export const isSyncFilePath = (
    path: string,
    syncFileName = SYNC_FILE_NAME,
    legacySyncFileName = LEGACY_SYNC_FILE_NAME
): boolean => {
    const normalized = normalizePath(path);
    return normalized.endsWith(`/${syncFileName}`) || normalized.endsWith(`/${legacySyncFileName}`);
};

export const normalizeSyncBackend = (raw: string | null): SyncBackend => {
    if (raw === 'off' || raw === 'file' || raw === 'webdav' || raw === 'cloud' || raw === 'cloudkit') return raw;
    return 'off';
};

export const resolveSyncBackend = (value: string | null): SyncBackend => normalizeSyncBackend(value);

export const coerceSupportedSyncBackend = (backend: SyncBackend, options?: { allowCloudKit?: boolean }): SyncBackend => (
    backend === 'cloudkit' && options?.allowCloudKit === false ? 'off' : backend
);

export const isRemoteSyncBackend = (backend: SyncBackend): boolean => (
    backend === 'webdav' || backend === 'cloud' || backend === 'cloudkit'
);

export const canAutoSync = (config: AutoSyncConfig): boolean => {
    if (config.backend === 'off') return false;
    if (config.backend === 'cloudkit') return true;
    if (config.backend === 'file') return Boolean(config.filePath?.trim());
    if (config.backend === 'webdav') return Boolean(config.webdavUrl?.trim());
    if (config.backend === 'cloud') {
        if (config.cloudProvider === 'dropbox') {
            return Boolean(config.dropboxAppKey?.trim()) && config.isDropboxConnected === true;
        }
        return Boolean(config.cloudUrl?.trim());
    }
    return false;
};

export const getFileSyncDir = (
    syncPath: string,
    syncFileName = SYNC_FILE_NAME,
    legacySyncFileName = LEGACY_SYNC_FILE_NAME
): string => {
    if (!syncPath) return '';
    const trimmed = syncPath.replace(/[\\/]+$/, '');
    if (isSyncFilePath(trimmed, syncFileName, legacySyncFileName)) {
        const lastSlash = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
        return lastSlash > -1 ? trimmed.slice(0, lastSlash) : '';
    }
    return trimmed;
};

export const sanitizeSyncErrorMessage = (value: string): string => (

    sanitizeLogMessage(value)
);

export const formatSyncErrorMessage = (error: unknown, backend: SyncBackend): string => {
    if (error instanceof SyncFileLockUnavailableError) return error.message;
    const raw = sanitizeSyncErrorMessage(String(error));
    if (backend === 'file') {

        if (READONLY_ERROR_PATTERN.test(String(error))) {
            return 'Sync file is not writable. Re-select the sync folder in Settings -> Sync, then sync again.';
        }
        return raw;
    }
    if (backend !== 'webdav') return raw;
    if (error instanceof WebdavOriginRejectedError) return error.message;

    const status = typeof error === 'object' && error !== null && 'status' in error
        ? Number((error as { status?: unknown }).status)
        : undefined;
    const unauthorized = status === 401 || /\(401\)/.test(raw) || /\b401\b/.test(raw);
    if (unauthorized) {
        return 'WebDAV unauthorized (401). Check folder URL, username, and app password.';
    }
    if (isWebdavRateLimitedError(error)) {
        return 'WebDAV rate limited. Sync paused briefly; try again in about a minute.';
    }
    if (raw.includes('WebDAV URL not configured')) {
        return 'WebDAV folder URL is not configured. Save WebDAV settings first.';
    }
    return raw;
};

const DEVICE_OFFLINE_ERROR_PATTERNS = [
    /internet connection appears to be offline/i,
    /not connected to the internet/i,
    /airplane mode/i,
];

export const isDeviceOfflineSyncError = (errorOrMessage: unknown): boolean => {
    const message = String(errorOrMessage || '');
    return DEVICE_OFFLINE_ERROR_PATTERNS.some((pattern) => pattern.test(message));
};

export const isLikelyOfflineSyncError = (errorOrMessage: unknown): boolean => {
    const message = String(errorOrMessage || '');
    return OFFLINE_ERROR_PATTERNS.some((pattern) => pattern.test(message));
};
