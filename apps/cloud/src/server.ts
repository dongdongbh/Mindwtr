#!/usr/bin/env bun
import { existsSync, readFileSync, realpathSync, statSync, type Stats } from 'fs';
import { basename, join } from 'path';
import {
    applyCapturedProject,
    applyProjectLifecycleTransition,
    areSameStoredRows,
    areSyncPayloadsEqual,
    buildCaptureTaskProps,
    buildHttpRemoteFileFingerprint,
    buildNewProject,
    projectAreaSelection,
    compactPurgedProjectSectionTombstone,
    compactPurgedProjectTombstone,
    filterNotDeleted,
    filterProjectsBySearch,
    findAddedNetworkShareAttachment,
    generateUUID,
    getNextProjectOrder,
    getReferenceTaskFieldClears,
    isSameStoredContent,
    isTaskFutureFocusCandidate,
    keepSyncedSettingsStamps,
    mergeAppDataWithStats,
    sanitizeAppDataForRemote,
    NETWORK_SHARE_ATTACHMENT_ERROR,
    normalizeTaskLifecycleFields,
    normalizeProjectLifecycleFields,
    normalizeProjectRepeatFields,
    normalizeFocusTaskLimit,
    buildQuickAddParseOptions,
    parseQuickAdd,
    parseSyncDocument,
    purgeExpiredTombstones,
    planAppDataTaskUpdate,
    planAreaColorChange,
    planSectionMoveToProject,
    resolveCaptureStatusForStart,
    resolveTaskFocusCreation,
    resolveWaitingSince,
    selectFocusedCount,
    suppressLegacyTaskReminders,
    type Area,
    type AppData,
    type Attachment,
    type Project,
    type Section,
    type Task,
    type TaskStatus,
} from '@mindwtr/core';
import {
    getAuthFailureRateKey,
    getAuthFailureTokenRateKey,
    AuthTokenConfigError,
    normalizeAllowedAuthTokens,
    parseBoolEnv,
    parseTrustedProxyIps,
    resolveAllowedAuthTokensFromEnv,
    tokenToKey,
    type AllowedAuthTokenInput,
} from './server-auth';
import {
    CLOUD_API_REV_BY,
    CORS_ALLOWED_REQUEST_HEADERS,
    corsOrigin,
    createInternalServerErrorResponse,
    errorResponse,
    jsonResponse,
    logError,
    logFailureWarn,
    logInfo,
    logWarn,
    LIST_MAX_LIMIT,
    MAX_AREA_NAME_LENGTH,
    MAX_TASK_QUICK_ADD_LENGTH,
    MAX_TASK_TITLE_LENGTH,
    normalizeRevision,
    parseArgs,
    parsePagination,
    preflightResponse,
    UUID_PATTERN,
} from './server-config';
import {
    buildEntityVersion,
    buildGuardedTaskId,
    findTaskMadeWithSameKey,
    isNestedTooDeeply,
    GUARDED_TASKS_ROUTE_PATH,
    IDEMPOTENCY_KEY_PATTERN,
    TASK_ETAG_PATTERN,
} from './server-guarded-tasks';
import { resolveCloudRuntimeConfig } from './server-runtime-config';
import {
    abandonPreparedFilePublication,
    createRequestAbortError,
    createWriteLockRunner,
    ensureWritableDir,
    isBodyReadError,
    isRequestAbortError,
    readData,
    readJsonBody,
    probeExistingWritableDirCached,
    prepareFilePublicationSafely,
    resolveAttachmentPath,
    throwIfRequestAborted,
    type PreparedFilePublication,
} from './server-storage';
import {
    appendPendingRemoteAttachmentDeletes,
    collectPendingRemoteDeletesForProjectPurge,
    handleAttachmentPathRequest,
    handleOrphanAttachmentGcRequest,
} from './server-attachments';
import { CAPTURE_ROUTE_PATH, handleCaptureRequest } from './server-capture';
import { CAPTURE_TOKENS_ROUTE_PATH, handleCaptureTokensRequest } from './server-capture-tokens';
import {
    asStatus,
    filterCloudTasksBySearch,
    pickTaskList,
    validateAppData,
    validateEntityProps,
} from './server-validation';
import {
    dataMetadataResponse,
    getDataFileMetadata,
    isTrustedValidatedDataFile,
    jsonFileResponse,
    loadAppDataOrError,
    rememberValidatedDataFile,
    writeCloudData,
} from './server-data-cache';
import { createRateLimiter } from './server-rate-limit';
import {
    changeCloudDocument,
    finalizeCloudDataForWrite,
    finalizeWith,
    FINALIZE_REJECT_INVALID_REST_WRITE,
    type CloudDocumentChange,
    type FinalizeCloudDataForWriteOptions,
} from './server-document-change';
import {
    canonicalCloudRoute,
    namespaceExists,
    normalizeRequestPathname,
    withNamespace,
    type ServerConfig,
} from './server-request';
import {
    CALENDAR_FEED_PATH_PREFIX,
    calendarFeedResponse,
    findCalendarFeedNamespace,
    parseCalendarFeedPathToken,
    pruneOrphanedCalendarFeeds,
    readCalendarFeed,
    revokeCalendarFeed,
    rotateCalendarFeed,
    type CalendarFeedRecord,
} from './server-calendar-feed';

const NAMESPACE_ADMISSION_LOCK_KEY = '__namespace_admission__';
const createEmptyCloudData = (): AppData => ({
    tasks: [],
    projects: [],
    sections: [],
    areas: [],
    people: [],
    settings: {},
});

const generateRequestId = (): string => {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }
    return `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
};

export type CloudRequestCompletion = {
    requestId: string;
    method: string;
    route: string;
    status: number;
    elapsedMs: number;
};

export const shouldLogCloudRequest = (
    completion: CloudRequestCompletion,
    logAllRequests: boolean,
    slowRequestMs: number,
): boolean => (
    logAllRequests
    || completion.status >= 400
    || completion.elapsedMs >= slowRequestMs
);

const attachRequestId = (response: Response, requestId: string): void => {
    response.headers.set('X-Request-Id', requestId);
    if (!response.headers.has('Access-Control-Allow-Origin')) return;
    const exposedHeaders = (response.headers.get('Access-Control-Expose-Headers') ?? '')
        .split(',')
        .map((header) => header.trim())
        .filter(Boolean);
    if (!exposedHeaders.some((header) => header.toLowerCase() === 'x-request-id')) {
        exposedHeaders.push('X-Request-Id');
        response.headers.set('Access-Control-Expose-Headers', exposedHeaders.join(', '));
    }
};

const emptyCorsResponse = (status: number): Response => {
    const headers = new Headers({
        'Access-Control-Allow-Origin': corsOrigin,
        'Access-Control-Allow-Headers': CORS_ALLOWED_REQUEST_HEADERS,
        'Access-Control-Allow-Methods': 'GET,HEAD,PUT,POST,PATCH,DELETE,OPTIONS',
    });
    return new Response(null, { status, headers });
};

const normalizeStoredAppData = (data: AppData): AppData => ({
    tasks: Array.isArray(data.tasks) ? data.tasks : [],
    projects: Array.isArray(data.projects) ? data.projects.map(normalizeProjectRepeatFields) : [],
    sections: Array.isArray(data.sections) ? data.sections : [],
    areas: Array.isArray(data.areas) ? data.areas : [],
    people: Array.isArray(data.people) ? data.people : [],
    settings: isRecord(data.settings) ? data.settings : {},
});

const validateStoredAppData = (
    filePath: string,
    rawData: unknown,
): { data: AppData; legacyAttachmentsChanged?: true } | { error: Response } => {
    if (isTrustedValidatedDataFile(filePath)) {
        return { data: normalizeStoredAppData(rawData as AppData) };
    }
    const parsed = parseSyncDocument(rawData, 'local');
    const validated = parsed.ok ? validateAppData(parsed.data) : parsed;
    if (!validated.ok) {


        const sample = 'errors' in validated ? validated.errors.slice(0, 3).join('; ') : validated.error;
        logFailureWarn('Stored cloud data failed validation', {
            failureClass: 'validation',
            failureCode: 'stored_data_invalid',
        });
        return { error: errorResponse(`Stored data failed validation: ${sample}`, 500) };
    }
    const legacyAttachmentsChanged = parsed.ok && parsed.legacyAttachmentsChanged;


    if (!legacyAttachmentsChanged) rememberValidatedDataFile(filePath);
    return {
        data: normalizeStoredAppData(validated.data),
        ...(legacyAttachmentsChanged ? { legacyAttachmentsChanged: true as const } : {}),
    };
};

const loadExistingDataForMerge = (filePath: string): AppData | { error: Response } => {
    if (!existsSync(filePath)) return { tasks: [], projects: [], sections: [], areas: [], people: [], settings: {} };
    const rawData = readData(filePath);
    if (!rawData) {
        logFailureWarn('Stored cloud data failed validation', {
            failureClass: 'validation',
            failureCode: 'stored_data_invalid_json',
        });
        return { error: errorResponse('Stored data failed validation', 500) };
    }
    const validated = validateStoredAppData(filePath, rawData);
    return 'error' in validated ? validated : validated.data;
};

type BunServer = {
    port: number;
    stop?: (closeIdleConnections?: boolean) => void | Promise<void>;
};

type BunRuntime = {
    serve: (options: {
        hostname: string;
        port: number;
        maxRequestBodySize: number;
        fetch: (req: Request) => Response | Promise<Response>;
    }) => BunServer;
};

const BUN_DEFAULT_MAX_REQUEST_BODY_BYTES = 128 * 1024 * 1024;

async function drainRejectedWindowsUpload(req: Request, byteLimit: number, signal: AbortSignal): Promise<void> {
    const length = Number(req.headers.get('content-length'));
    if (!Number.isSafeInteger(length) || length <= 0 || length > byteLimit || req.bodyUsed || !req.body || signal.aborted) return;

    const reader = req.body.getReader();
    const release = () => reader.releaseLock();
    const timer = setTimeout(release, 500);
    signal.addEventListener('abort', release, { once: true });
    try {
        let remaining = length;
        while (remaining > 0) {
            const { value, done } = await reader.read();
            if (done) break;
            remaining -= value.byteLength;
        }
    } catch {
        return;
    } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', release);
        reader.releaseLock();
    }
}

const getBunRuntime = (): BunRuntime | undefined => (
    (globalThis as typeof globalThis & { Bun?: BunRuntime }).Bun
);

const IS_MAIN_MODULE = !!getBunRuntime() && (import.meta as ImportMeta & { main?: boolean }).main === true;

function decodePathParam(rawValue: string): string | null {
    try {
        return decodeURIComponent(rawValue);
    } catch {
        return null;
    }
}

function parseTaskRouteId(rawValue: string): string | null {
    const decoded = decodePathParam(rawValue);
    if (!decoded) return null;
    return UUID_PATTERN.test(decoded) ? decoded : null;
}

function parseEntityRouteId(rawValue: string): string | null {
    const decoded = decodePathParam(rawValue);
    const trimmed = decoded?.trim() ?? '';
    if (!trimmed || trimmed.length > 200 || trimmed.includes('/')) return null;
    return trimmed;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const PROJECT_STATUSES = new Set<Project['status']>(['active', 'someday', 'waiting', 'archived']);

function asProjectStatus(value: unknown): Project['status'] | null {
    return PROJECT_STATUSES.has(value as Project['status']) ? value as Project['status'] : null;
}

function readObjectBody(body: unknown): Record<string, unknown> | null {
    return isRecord(body) ? body : null;
}

function nextOrder(items: Array<{ order?: number }>): number {
    return items.reduce((maxOrder, item) => (
        typeof item.order === 'number' && Number.isFinite(item.order)
            ? Math.max(maxOrder, item.order)
            : maxOrder
    ), -1) + 1;
}

function parseSearchPaginationValue(searchParams: URLSearchParams, name: string, fallback: number): number | { error: string } {
    const raw = searchParams.get(name);
    if (raw == null) return fallback;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0 || (name.toLowerCase().includes('limit') && parsed <= 0)) {
        return { error: `Invalid ${name}` };
    }
    const value = Math.floor(parsed);
    return name.toLowerCase().includes('limit') ? Math.min(LIST_MAX_LIMIT, value) : value;
}


function parseBooleanQueryParam(searchParams: URLSearchParams, name: string): boolean | undefined | { error: string } {
    const raw = searchParams.get(name);
    if (raw == null) return undefined;
    const normalized = raw.trim().toLowerCase();
    if (normalized === '1' || normalized === 'true') return true;
    if (normalized === '0' || normalized === 'false') return false;
    return { error: `Invalid ${name}` };
}

type CloudEntity = {
    id: string;
    deletedAt?: string;
    updatedAt: string;
    rev?: number;
    revBy?: string;
};
type EntityCollectionKey = 'tasks' | 'projects' | 'sections' | 'areas';
type EntityItemKey = 'task' | 'project' | 'section' | 'area';
type WrappedEntityPatchResult<T extends CloudEntity> = {
    kind: 'entity-patch';
    entity: T;
    unchanged?: boolean;
    afterDurableWrite?: () => void;
};
type EntityPatchResult<T extends CloudEntity> = T | WrappedEntityPatchResult<T>;

type EntityRouteDefinition<T extends CloudEntity> = {
    path: string;
    collectionKey: EntityCollectionKey;
    itemKey: EntityItemKey;
    listKey: EntityCollectionKey;
    label: string;
    invalidIdMessage: string;

    parseId?: (rawValue: string) => string | null;

    finalizeOptions?: FinalizeCloudDataForWriteOptions;
    listItems: (data: AppData, url: URL) => T[] | Response;
    createEntity: (body: Record<string, unknown>, data: AppData, nowIso: string) => T | Response;
    canPatchDeletedEntity?: (body: Record<string, unknown>) => boolean;
    patchEntity: (
        body: Record<string, unknown>,
        existing: T,
        data: AppData,
        nowIso: string,
    ) => EntityPatchResult<T> | Response;
};

type EntityRouteContext = {
    assertStorageRoot: () => void;
    key: string;
    filePath: string;
    maxBodyBytes: number;
    maxLibraryBytes: number;
    signal: AbortSignal;
    withWriteLock: ReturnType<typeof createWriteLockRunner>;
};

const buildEntityEtag = (entity: CloudEntity): string => `"mindwtr-entity-${buildEntityVersion(entity)}"`;

const entityJsonResponse = <T extends CloudEntity>(
    route: EntityRouteDefinition<T>,
    entity: T,
): Response => jsonResponse(
    route.itemKey === 'task' ? { task: entity, version: buildEntityVersion(entity) } : { [route.itemKey]: entity },
    { headers: { ETag: buildEntityEtag(entity) } },
);

const ifMatchAccepts = (headerValue: string, currentEtag: string): boolean => (
    headerValue.trim() === '*'
    || headerValue.split(',').some((candidate) => candidate.trim() === currentEtag)
);

const entityChangedResponse = (): Response => errorResponse('Entity changed; refresh and retry', 412);

const refuseStaleIfMatch = (req: Request, current: CloudEntity): CloudDocumentChange | null => {
    const ifMatch = req.headers.get('if-match');
    if (ifMatch === null || ifMatchAccepts(ifMatch, buildEntityEtag(current))) return null;
    return { kind: 'refuse', response: entityChangedResponse() };
};

type EntityBodyResult =
    | { ok: true; body: Record<string, unknown> }
    | { ok: false; response: Response };

const isResponse = (value: unknown): value is Response => value instanceof Response;
const logEmptyWriteSkipped = (operation: string): void => logInfo('Cloud skipped an empty write', {
    releaseCheck: 'v1.4.1/cloud-empty-write-skipped',
    operation,
});
const hasSameStoredRows = (before: AppData, after: AppData): boolean => (
    areSameStoredRows(before.tasks, after.tasks)
    && areSameStoredRows(before.projects, after.projects)
    && areSameStoredRows(before.sections, after.sections)
    && areSameStoredRows(before.areas, after.areas)
    && isSameStoredContent(before.settings, after.settings)
);
const isWrappedEntityPatchResult = <T extends CloudEntity>(
    value: unknown,
): value is WrappedEntityPatchResult<T> => (
    isRecord(value) && value.kind === 'entity-patch' && isRecord(value.entity)
);

const attachmentsOf = (entity: CloudEntity): Attachment[] | undefined => (
    (entity as { attachments?: Attachment[] }).attachments
);

const refuseNetworkShareAttachment = (): CloudDocumentChange => ({
    kind: 'refuse',
    response: errorResponse(NETWORK_SHARE_ATTACHMENT_ERROR, 400),
});

const readEntityObjectBody = async (
    req: Request,
    maxBodyBytes: number,
    signal: AbortSignal
): Promise<EntityBodyResult> => {
    const body = await readJsonBody(req, maxBodyBytes, signal);
    if (isBodyReadError(body)) {
        const err = body.__mindwtrError;
        return {
            ok: false,
            response: errorResponse(String(err?.message || 'Payload too large'), Number(err?.status) || 413),
        };
    }
    const bodyRecord = readObjectBody(body);
    if (!bodyRecord) return { ok: false, response: errorResponse('Invalid JSON body') };
    if (isNestedTooDeeply(bodyRecord)) return { ok: false, response: errorResponse('Request is nested too deeply', 400) };
    return { ok: true, body: bodyRecord };
};

const FIELDS_WITHOUT_USER_CONTENT = new Set(['status', 'purgedAt']);

const storedValueBytes = (value: unknown): number => (
    value === undefined || value === null ? 0 : Buffer.byteLength(JSON.stringify(value))
);

const patchedFieldsDidNotGrow = (patchBody: Record<string, unknown>, before: CloudEntity, after: CloudEntity): boolean => {
    const previous = before as unknown as Record<string, unknown>;
    const next = after as unknown as Record<string, unknown>;
    return Object.keys(patchBody)
        .filter((field) => !FIELDS_WITHOUT_USER_CONTENT.has(field))
        .reduce((growth, field) => growth + storedValueBytes(next[field]) - storedValueBytes(previous[field]), 0) <= 0;
};

const getEntityCollection = <T extends CloudEntity>(data: AppData, route: EntityRouteDefinition<T>): T[] =>
    data[route.collectionKey] as unknown as T[];

const handleEntityRoute = async <T extends CloudEntity>(
    route: EntityRouteDefinition<T>,
    req: Request,
    pathname: string,
    url: URL,
    context: EntityRouteContext
): Promise<Response | null> => {
    if (req.method === 'GET' && pathname === route.path) {
        throwIfRequestAborted(context.signal);
        const pagination = parsePagination(url.searchParams);
        if ('error' in pagination) return errorResponse(pagination.error, 400);
        const dataResult = loadAppDataOrError(context.filePath);
        if ('error' in dataResult) return dataResult.error;
        const data = dataResult;
        const items = route.listItems(data, url);
        if (isResponse(items)) return items;
        const total = items.length;
        return jsonResponse({
            [route.listKey]: items.slice(pagination.offset, pagination.offset + pagination.limit),
            total,
            limit: pagination.limit,
            offset: pagination.offset,
        });
    }

    if (req.method === 'POST' && pathname === route.path) {
        const bodyResult = await readEntityObjectBody(req, context.maxBodyBytes, context.signal);
        if (!bodyResult.ok) return bodyResult.response;

        return await changeCloudDocument(context, finalizeWith(route.finalizeOptions), (data, nowIso) => {
            const entity = route.createEntity(bodyResult.body, data, nowIso);
            if (isResponse(entity)) return { kind: 'refuse', response: entity };
            if (findAddedNetworkShareAttachment(attachmentsOf(entity))) return refuseNetworkShareAttachment();
            getEntityCollection(data, route).push(entity);
            return {
                kind: 'write',
                afterDurableWrite: route.path === '/v1/tasks'
                    ? () => logInfo('Cloud quick-add capture saved', {
                        releaseCheck: 'v1.3.2/cloud-quick-add-capture',
                    })
                    : undefined,
                respond: (finalized) => {
                    const savedEntity = getEntityCollection(finalized, route).find((item) => item.id === entity.id) ?? entity;
                    return jsonResponse({ [route.itemKey]: savedEntity }, { status: 201 });
                },
            };
        });
    }

    const entityMatch = pathname.match(new RegExp(`^${route.path}/([^/]+)$`));
    if (!entityMatch) return null;
    const parseId = route.parseId ?? parseEntityRouteId;
    const entityId = parseId(entityMatch[1]);
    if (!entityId) return errorResponse(route.invalidIdMessage, 400);

    if (req.method === 'GET') {
        const dataResult = loadAppDataOrError(context.filePath);
        if ('error' in dataResult) return dataResult.error;
        const data = dataResult;
        const entity = getEntityCollection(data, route).find((item) => item.id === entityId && !item.deletedAt);
        if (!entity) return errorResponse(`${route.label} not found`, 404);
        return entityJsonResponse(route, entity);
    }

    if (req.method === 'PATCH') {
        const bodyResult = await readEntityObjectBody(req, context.maxBodyBytes, context.signal);
        if (!bodyResult.ok) return bodyResult.response;

        return await changeCloudDocument(context, finalizeWith(route.finalizeOptions), (data, nowIso) => {
            const collection = getEntityCollection(data, route);
            const idx = collection.findIndex((item) => (
                item.id === entityId
                && (!item.deletedAt || route.canPatchDeletedEntity?.(bodyResult.body))
            ));
            if (idx < 0) return { kind: 'refuse', response: errorResponse(`${route.label} not found`, 404) };
            const staleRefusal = refuseStaleIfMatch(req, collection[idx]);
            if (staleRefusal) return staleRefusal;
            const before = { ...data };
            const patchResult = route.patchEntity(bodyResult.body, collection[idx], data, nowIso);
            if (isResponse(patchResult)) return { kind: 'refuse', response: patchResult };
            const wrappedPatchResult = isWrappedEntityPatchResult<T>(patchResult);
            const patched = wrappedPatchResult ? patchResult.entity : patchResult as T;
            if (findAddedNetworkShareAttachment(attachmentsOf(patched), attachmentsOf(collection[idx]))) {
                return refuseNetworkShareAttachment();
            }
            const unchanged = wrappedPatchResult
                ? patchResult.unchanged
                : isSameStoredContent(collection[idx], patchResult) && hasSameStoredRows(before, data);
            if (unchanged) {
                logEmptyWriteSkipped('patch');
                return { kind: 'unchanged', response: entityJsonResponse(route, collection[idx]) };
            }
            const allowedOverLibraryLimit = patchedFieldsDidNotGrow(bodyResult.body, collection[idx], patched);
            collection[idx] = patched;
            return {
                kind: 'write',
                allowedOverLibraryLimit,
                afterDurableWrite: wrappedPatchResult ? patchResult.afterDurableWrite : undefined,
                respond: (finalized) => entityJsonResponse(
                    route,
                    getEntityCollection(finalized, route).find((item) => item.id === entityId)!,
                ),
            };
        });
    }

    if (req.method === 'DELETE') {
        return await changeCloudDocument(context, finalizeWith(route.finalizeOptions), (data, nowIso) => {
            const collection = getEntityCollection(data, route);
            const idx = collection.findIndex((item) => item.id === entityId && !item.deletedAt);
            if (idx < 0) return { kind: 'refuse', response: errorResponse(`${route.label} not found`, 404) };
            const existing = collection[idx];
            const staleRefusal = refuseStaleIfMatch(req, existing);
            if (staleRefusal) return staleRefusal;
            collection[idx] = {
                ...existing,
                deletedAt: nowIso,
                updatedAt: nowIso,
                rev: normalizeRevision(existing.rev) + 1,
                revBy: CLOUD_API_REV_BY,
            };
            return { kind: 'write', allowedOverLibraryLimit: true, respond: () => jsonResponse({ ok: true }) };
        });
    }

    return null;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- The route table is heterogeneous; each route owns its entity type.
const ENTITY_ROUTES: Array<EntityRouteDefinition<any>> = [
    {
        path: '/v1/tasks',
        collectionKey: 'tasks',
        itemKey: 'task',
        listKey: 'tasks',
        label: 'Task',
        invalidIdMessage: 'Invalid task id',
        parseId: parseTaskRouteId,
        finalizeOptions: FINALIZE_REJECT_INVALID_REST_WRITE,
        listItems: (data, url): Task[] | Response => {
            const query = url.searchParams.get('query') || '';
            const includeAll = url.searchParams.get('all') === '1';
            const includeDeleted = url.searchParams.get('deleted') === '1';
            const rawStatus = url.searchParams.get('status');
            const status = asStatus(rawStatus);
            if (rawStatus !== null && status === null) {
                return errorResponse('Invalid task status');
            }
            const isFocusedToday = parseBooleanQueryParam(url.searchParams, 'isFocusedToday');
            if (isFocusedToday !== undefined && typeof isFocusedToday === 'object') {
                return errorResponse(isFocusedToday.error);
            }
            return pickTaskList(data, { includeDeleted, includeCompleted: includeAll, status, query, isFocusedToday });
        },
        createEntity: (bodyRecord, data, nowIso): Task | Response => {
            const input = typeof bodyRecord.input === 'string' ? bodyRecord.input : '';
            const rawTitle = typeof bodyRecord.title === 'string' ? bodyRecord.title : '';
            const rawInitialProps = readObjectBody(bodyRecord.props) ?? {};
            const validatedInitialProps = validateEntityProps('task', 'create', rawInitialProps);
            if (!validatedInitialProps.ok) {
                return errorResponse(validatedInitialProps.error, 400);
            }
            const initialProps = validatedInitialProps.props;
            if (input.trim().length > MAX_TASK_QUICK_ADD_LENGTH) {
                return errorResponse(`Quick-add input too long (max ${MAX_TASK_QUICK_ADD_LENGTH} characters)`, 400);
            }

            const parsed = input
                ? parseQuickAdd(
                    input,
                    data.projects,
                    new Date(nowIso),
                    data.areas,
                    buildQuickAddParseOptions(data.settings, { tasks: data.tasks, people: data.people }),
                )
                : { title: rawTitle, props: {} };
            if (parsed.invalidDateCommands?.length) {
                return errorResponse('Invalid date command', 400);
            }
            const assembly = buildCaptureTaskProps({
                parsed: { ...parsed, title: parsed.title || rawTitle },
                rawInput: input,
                fallbackTitle: rawTitle,
                projects: data.projects,
                extraProps: initialProps,
            });
            if (!assembly.ok) return errorResponse('Missing task title');
            const { title } = assembly;
            if (title.length > MAX_TASK_TITLE_LENGTH) {
                return errorResponse(`Task title too long (max ${MAX_TASK_TITLE_LENGTH} characters)`, 400);
            }

            const explicitProps: Partial<Task> = {
                ...parsed.props,
                ...initialProps,
            };
            const rawStatus = explicitProps.status;
            const parsedStatus = asStatus(rawStatus);
            if (rawStatus !== undefined && parsedStatus === null) {
                return errorResponse('Invalid task status', 400);
            }
            let props = assembly.props;
            if (assembly.projectToCreate && !props.projectId) {
                const project = buildNewProject({
                    title: assembly.projectToCreate.title,
                    color: assembly.projectToCreate.color,
                    initialProps: assembly.projectToCreate.initialProps,
                    existingProjects: data.projects,
                    existingAreas: data.areas,
                    settings: data.settings,
                    deviceId: CLOUD_API_REV_BY,
                    now: nowIso,
                    id: generateUUID(),
                });
                data.projects.push(project);
                props = applyCapturedProject(props, project.id);
            }


            const status = resolveCaptureStatusForStart(explicitProps, parsedStatus || 'inbox');
            const effectiveStatus = props.cancelledAt && rawStatus === undefined ? 'archived' : status;
            const tags = Array.isArray(props.tags) ? props.tags : [];
            const contexts = Array.isArray(props.contexts) ? props.contexts : [];
            const {
                id: _id,
                title: _title,
                createdAt: _createdAt,
                updatedAt: _updatedAt,
                status: _status,
                tags: _tags,
                contexts: _contexts,
                ...restProps
            } = props;


            const hasExplicitOrder = Object.prototype.hasOwnProperty.call(props, 'order')
                || Object.prototype.hasOwnProperty.call(props, 'orderNum');
            const reminderPolicy = restProps.reminderPolicy ?? (typeof restProps.suppressMindwtrReminders === 'boolean'
                ? (restProps.suppressMindwtrReminders ? 'skip' : 'send')
                : 'inherit');
            const task: Task = normalizeTaskLifecycleFields({
                id: generateUUID(),
                title,
                isFocusedToday: false,
                pushCount: 0,
                ...restProps,
                reminderPolicy,
                suppressMindwtrReminders: suppressLegacyTaskReminders({ reminderPolicy }, data.settings),
                status: effectiveStatus,
                archivedAt: effectiveStatus === 'archived' ? nowIso : undefined,
                tags,
                contexts,
                ...(parsedStatus === 'reference'
                    ? getReferenceTaskFieldClears(restProps.dueReminderLeadMinutes, restProps.startReminderLeadMinutes)
                    : {}),
                rev: 1,
                revBy: CLOUD_API_REV_BY,
                createdAt: nowIso,
                updatedAt: nowIso,
            } as Task);
            if (!hasExplicitOrder && task.projectId) {
                const order = getNextProjectOrder(task.projectId, data.tasks);
                task.order = order;
                task.orderNum = order;
            }
            if (task.isFocusedToday === true) {
                const focusedCount = selectFocusedCount([...data.tasks]);
                const focusTaskLimit = normalizeFocusTaskLimit(data.settings.gtd?.focusTaskLimit);
                const focusDecision = resolveTaskFocusCreation(task, {
                    tasks: data.tasks,
                    projects: data.projects,
                    sections: data.sections,
                    focusedCount,
                    focusTaskLimit,
                });
                task.status = focusDecision.status;
                task.isFocusedToday = focusDecision.isFocusedToday;
                const queued = task.isFocusedToday && isTaskFutureFocusCandidate(task);
                logInfo('Cloud task Focus write policy applied', {
                    releaseCheck: queued ? 'v1.3.3/scheduled-focus-cloud-write' : 'v1.3.0/cloud-focus-write-parity',
                    operation: 'create',
                    outcome: queued ? 'queued' : focusDecision.outcome,
                    count: focusedCount + (focusDecision.outcome === 'focused' && !queued ? 1 : 0),
                });
            }
            const waitingSince = resolveWaitingSince(task.status, undefined, undefined, nowIso);
            if (waitingSince) task.waitingSince = waitingSince;
            return task;
        },
        patchEntity: (bodyRecord, existing: Task, data, nowIso): EntityPatchResult<Task> | Response => {
            const validatedPatch = validateEntityProps('task', 'patch', bodyRecord);
            if (!validatedPatch.ok) {
                return errorResponse(validatedPatch.error, 400);
            }
            const updates = validatedPatch.props;
            if (typeof updates.title === 'string' && updates.title.length > MAX_TASK_TITLE_LENGTH) {
                return errorResponse(`Task title too long (max ${MAX_TASK_TITLE_LENGTH} characters)`, 400);
            }
            const rawStatus = updates.status;
            if (rawStatus !== undefined && asStatus(rawStatus) === null) {
                return errorResponse('Invalid task status', 400);
            }


            const planned = planAppDataTaskUpdate({
                data,
                taskId: existing.id,
                updates,
                nowIso,
                deviceId: CLOUD_API_REV_BY,
                now: new Date(),
                preserveArchiveSectionReference: true,
            });
            if (!planned.ok) {
                if (planned.code === 'focus_limit_refused') {
                    const count = planned.focusedCount ?? 0;
                    if (existing.isFocusedToday === true) {
                        logInfo('Cloud refused a queued Focus star on activation', {
                            releaseCheck: 'v1.3.5/cloud-focus-queued-activation',
                            operation: 'patch',
                            outcome: 'refused-limit',
                            count,
                        });
                    } else {
                        logInfo('Cloud task Focus write policy applied', {
                            releaseCheck: 'v1.3.0/cloud-focus-write-parity',
                            operation: 'patch',
                            outcome: 'refused-limit',
                            count,
                        });
                    }
                    return errorResponse(planned.error, 409);
                }
                return errorResponse(planned.error, planned.code === 'not_found' ? 404 : 400);
            }
            if (planned.unchanged) return { kind: 'entity-patch', entity: existing, unchanged: true };
            if (planned.focusOutcome !== 'unchanged') {
                logInfo('Cloud task Focus write policy applied', {
                    releaseCheck: planned.focusOutcome === 'queued' ? 'v1.3.3/scheduled-focus-cloud-write' : 'v1.3.0/cloud-focus-write-parity',
                    operation: 'patch',
                    outcome: planned.focusOutcome,
                    count: planned.focusedCount + (planned.focusOutcome === 'focused' ? 1 : 0),
                });
            }
            data.tasks = planned.data.tasks;
            data.projects = planned.data.projects;
            data.sections = planned.data.sections;
            data.settings = planned.data.settings;
            return {
                kind: 'entity-patch',
                entity: planned.updatedTask,
                afterDurableWrite: planned.reactivatedProjectIds.length > 0
                    ? () => logInfo('Cloud task reopened archived project', {
                        releaseCheck: 'v1.3.0/reopen-project-task',
                        outcome: 'reactivated',
                        count: planned.reactivatedProjectIds.length,
                    })
                    : undefined,
            };
        },
    },
    {
        path: '/v1/projects',
        collectionKey: 'projects',
        itemKey: 'project',
        listKey: 'projects',
        label: 'Project',
        invalidIdMessage: 'Invalid project id',
        listItems: (data, url) => (
            url.searchParams.get('deleted') === '1' ? data.projects : filterNotDeleted(data.projects)
        ),
        createEntity: (bodyRecord, data, nowIso): Project | Response => {
            const rawProps = isRecord(bodyRecord.props) ? bodyRecord.props : {};
            const validatedProps = validateEntityProps('project', 'create', rawProps);
            if (!validatedProps.ok) return errorResponse(validatedProps.error, 400);
            const title = typeof bodyRecord.title === 'string' ? bodyRecord.title.trim() : '';
            if (!title) return errorResponse('Missing project title');
            if (title.length > MAX_TASK_TITLE_LENGTH) {
                return errorResponse(`Project title too long (max ${MAX_TASK_TITLE_LENGTH} characters)`, 400);
            }
            const props = validatedProps.props as Record<string, unknown>;
            if (props.areaId !== undefined && typeof props.areaId !== 'string') return errorResponse('Invalid area id', 400);
            const areaId = typeof props.areaId === 'string' ? props.areaId.trim() : '';
            if (areaId && !data.areas.some((area) => area.id === areaId && !area.deletedAt)) {
                return errorResponse('Area not found', 404);
            }
            const rawStatus = props.status;
            const status = rawStatus === undefined ? 'active' : asProjectStatus(rawStatus);
            if (!status) return errorResponse('Invalid project status', 400);
            const rawOrder = props.order;
            const rawTagIds = props.tagIds;
            const {
                status: _status,
                color: rawColor,
                order: _order,
                tagIds: _tagIds,
                areaId: _areaId,
                ...restProps
            } = props;
            const project = buildNewProject({
                title,
                color: typeof rawColor === 'string' && rawColor.trim() ? rawColor : undefined,
                initialProps: {
                    ...restProps,
                    areaId: areaId || undefined,
                    status: props.cancelledAt && rawStatus === undefined ? 'archived' : status,
                    order: typeof rawOrder === 'number' && Number.isFinite(rawOrder)
                        ? rawOrder
                        : nextOrder(data.projects),
                    tagIds: Array.isArray(rawTagIds)
                        ? rawTagIds.filter((item): item is string => typeof item === 'string')
                        : [],
                },
                existingProjects: data.projects,
                existingAreas: data.areas,
                settings: data.settings,
                deviceId: CLOUD_API_REV_BY,
                now: nowIso,
                id: generateUUID(),
            });
            const cloudProject: Project = { ...project };
            if (!Object.prototype.hasOwnProperty.call(props, 'isFocused')) delete cloudProject.isFocused;
            if (!Object.prototype.hasOwnProperty.call(props, 'areaTitle')) delete cloudProject.areaTitle;
            return normalizeProjectLifecycleFields({
                ...cloudProject,
                rev: 1,
                revBy: CLOUD_API_REV_BY,
            });
        },
        canPatchDeletedEntity: isProjectPurgePatch,
        patchEntity: (bodyRecord, existing: Project, data, nowIso): Project | Response => {
            const validatedPatch = validateEntityProps('project', 'patch', bodyRecord);
            if (!validatedPatch.ok) return errorResponse(validatedPatch.error, 400);
            const updates = validatedPatch.props;
            const purgingProject = isProjectPurgePatch(bodyRecord);
            if (typeof updates.title === 'string' && !updates.title.trim()) return errorResponse('Missing project title');
            if (typeof updates.title === 'string' && updates.title.length > MAX_TASK_TITLE_LENGTH) {
                return errorResponse(`Project title too long (max ${MAX_TASK_TITLE_LENGTH} characters)`, 400);
            }
            if (updates.status !== undefined && !asProjectStatus(updates.status)) return errorResponse('Invalid project status', 400);
            if (updates.areaId !== undefined && updates.areaId !== null && typeof updates.areaId !== 'string') {
                return errorResponse('Invalid area id', 400);
            }
            if (typeof updates.areaId === 'string' && updates.areaId.trim() === '') return errorResponse('Invalid area id', 400);
            const areaId = updates.areaId === null
                ? null
                : typeof updates.areaId === 'string'
                    ? updates.areaId.trim()
                    : undefined;
            if (areaId && !data.areas.some((area) => area.id === areaId && !area.deletedAt)) {
                return errorResponse('Area not found', 404);
            }
            const lifecycle = applyProjectLifecycleTransition(
                existing, updates, data.tasks, data.sections ?? [], nowIso, CLOUD_API_REV_BY,
            );
            data.tasks = lifecycle.tasks;
            data.sections = lifecycle.sections;
            const areaSelection = projectAreaSelection(existing, {
                ...updates, ...(areaId !== undefined ? { areaId: areaId ?? undefined } : {}),
            } as Partial<Project>, data.projects, data.areas);
            const updatedProject = {
                ...existing,
                ...lifecycle.projectUpdates,
                ...areaSelection.fields,
                title: typeof updates.title === 'string' ? updates.title.trim() : existing.title,
                areaId: areaId !== undefined ? areaId ?? undefined : existing.areaId,
                updatedAt: nowIso,
                rev: normalizeRevision(existing.rev) + 1,
                revBy: CLOUD_API_REV_BY,
            };
            if (!purgingProject) return updatedProject;

            const pendingDeletes = collectPendingRemoteDeletesForProjectPurge(updatedProject, data);
            data.settings = appendPendingRemoteAttachmentDeletes(data.settings, pendingDeletes);
            const purgedAt = updates.purgedAt as string;
            data.sections = data.sections.map((section) => (
                section.projectId === updatedProject.id
                    ? compactPurgedProjectSectionTombstone({
                        ...section,
                        rev: normalizeRevision(section.rev) + 1,
                        revBy: CLOUD_API_REV_BY,
                    }, purgedAt)
                    : section
            ));
            return compactPurgedProjectTombstone({
                ...updatedProject,
                deletedAt: typeof updatedProject.deletedAt === 'string' ? updatedProject.deletedAt : nowIso,
                purgedAt,
            });
        },
    },
    {
        path: '/v1/sections',
        collectionKey: 'sections',
        itemKey: 'section',
        listKey: 'sections',
        label: 'Section',
        invalidIdMessage: 'Invalid section id',
        listItems: (data, url) => {
            let sections = url.searchParams.get('deleted') === '1' ? data.sections : filterNotDeleted(data.sections);
            const projectId = url.searchParams.get('projectId');
            if (projectId) sections = sections.filter((section) => section.projectId === projectId);
            return sections;
        },
        createEntity: (bodyRecord, data, nowIso): Section | Response => {
            const rawProps = isRecord(bodyRecord.props) ? bodyRecord.props : {};
            const validatedProps = validateEntityProps('section', 'create', rawProps);
            if (!validatedProps.ok) return errorResponse(validatedProps.error, 400);
            const title = typeof bodyRecord.title === 'string' ? bodyRecord.title.trim() : '';
            const projectId = typeof bodyRecord.projectId === 'string' ? bodyRecord.projectId.trim() : '';
            if (!title) return errorResponse('Missing section title');
            if (title.length > MAX_TASK_TITLE_LENGTH) {
                return errorResponse(`Section title too long (max ${MAX_TASK_TITLE_LENGTH} characters)`, 400);
            }
            if (!projectId) return errorResponse('Missing project id');
            if (!data.projects.some((project) => project.id === projectId && !project.deletedAt)) {
                return errorResponse('Project not found', 404);
            }
            const props = validatedProps.props as Record<string, unknown>;
            const rawOrder = props.order;
            const { order: _order, ...restProps } = props;
            return {
                id: generateUUID(),
                projectId,
                title,
                ...restProps,
                order: typeof rawOrder === 'number' && Number.isFinite(rawOrder)
                    ? rawOrder
                    : nextOrder(data.sections.filter((item) => item.projectId === projectId)),
                createdAt: nowIso,
                updatedAt: nowIso,
                rev: 1,
                revBy: CLOUD_API_REV_BY,
            };
        },
        patchEntity: (bodyRecord, existing: Section, data, nowIso): Section | Response => {
            const validatedPatch = validateEntityProps('section', 'patch', bodyRecord);
            if (!validatedPatch.ok) return errorResponse(validatedPatch.error, 400);
            const updates = validatedPatch.props;
            if (typeof updates.title === 'string' && !updates.title.trim()) return errorResponse('Missing section title');
            if (typeof updates.title === 'string' && updates.title.length > MAX_TASK_TITLE_LENGTH) {
                return errorResponse(`Section title too long (max ${MAX_TASK_TITLE_LENGTH} characters)`, 400);
            }
            if (updates.projectId !== undefined && typeof updates.projectId !== 'string') {
                return errorResponse('Invalid project id', 400);
            }
            const projectId = typeof updates.projectId === 'string' ? updates.projectId.trim() : existing.projectId;
            if (!projectId) return errorResponse('Missing project id');
            if (!data.projects.some((project) => project.id === projectId && !project.deletedAt)) {
                return errorResponse('Project not found', 404);
            }
            if (projectId !== existing.projectId) {
                const planned = planSectionMoveToProject(
                    {
                        _allProjects: data.projects,
                        _allSections: data.sections,
                        _allTasks: data.tasks,
                        settings: data.settings,
                    },
                    existing.id,
                    projectId,
                    nowIso,
                    CLOUD_API_REV_BY,
                    null,
                );
                if (!planned.ok) {
                    return errorResponse('Cannot move section between inactive projects', 409);
                }
                const movedById = new Map<string, Task>();
                for (const entry of planned.command.tasks) movedById.set(entry.after.id, entry.after);
                for (const entry of planned.command.detachedTasks) movedById.set(entry.after.id, entry.after);
                if (movedById.size > 0) {
                    data.tasks = data.tasks.map((task) => movedById.get(task.id) ?? task);
                }
                const movedSection = planned.command.section.after;
                return {
                    ...movedSection,
                    ...updates,
                    projectId: movedSection.projectId,
                    order: typeof updates.order === 'number' && Number.isFinite(updates.order)
                        ? updates.order
                        : movedSection.order,
                    title: typeof updates.title === 'string' ? updates.title.trim() : movedSection.title,
                    updatedAt: movedSection.updatedAt,
                    rev: movedSection.rev,
                    revBy: movedSection.revBy,
                };
            }
            return {
                ...existing,
                ...updates,
                projectId,
                title: typeof updates.title === 'string' ? updates.title.trim() : existing.title,
                updatedAt: nowIso,
                rev: normalizeRevision(existing.rev) + 1,
                revBy: CLOUD_API_REV_BY,
            };
        },
    },
    {
        path: '/v1/areas',
        collectionKey: 'areas',
        itemKey: 'area',
        listKey: 'areas',
        label: 'Area',
        invalidIdMessage: 'Invalid area id',
        listItems: (data, url) => (
            url.searchParams.get('deleted') === '1' ? data.areas : filterNotDeleted(data.areas)
        ),
        createEntity: (bodyRecord, data, nowIso): Area | Response => {
            const rawProps = isRecord(bodyRecord.props) ? bodyRecord.props : {};
            const validatedProps = validateEntityProps('area', 'create', rawProps);
            if (!validatedProps.ok) return errorResponse(validatedProps.error, 400);
            const name = typeof bodyRecord.name === 'string' ? bodyRecord.name.trim() : '';
            if (!name) return errorResponse('Missing area name');
            if (name.length > MAX_AREA_NAME_LENGTH) {
                return errorResponse(`Area name too long (max ${MAX_AREA_NAME_LENGTH} characters)`, 400);
            }
            const props = validatedProps.props as Record<string, unknown>;
            const existingLive = data.areas.find(
                (area) => !area.deletedAt && area.name.trim().toLowerCase() === name.toLowerCase(),
            );
            if (existingLive) {
                return jsonResponse({ area: existingLive }, { status: 200 });
            }
            const rawOrder = props.order;
            const { order: _order, color: rawColor, icon: rawIcon, ...restProps } = props;
            const color = typeof rawColor === 'string' && rawColor.trim() ? rawColor.trim() : undefined;
            const icon = typeof rawIcon === 'string' && rawIcon.trim() ? rawIcon.trim() : undefined;
            return {
                id: generateUUID(),
                name,
                ...restProps,
                ...(color !== undefined ? { color } : {}),
                ...(icon !== undefined ? { icon } : {}),
                order: typeof rawOrder === 'number' && Number.isFinite(rawOrder) ? rawOrder : nextOrder(data.areas),
                createdAt: nowIso,
                updatedAt: nowIso,
                rev: 1,
                revBy: CLOUD_API_REV_BY,
            };
        },
        patchEntity: (bodyRecord, existing: Area, data, nowIso): Area | Response => {
            const validatedPatch = validateEntityProps('area', 'patch', bodyRecord);
            if (!validatedPatch.ok) return errorResponse(validatedPatch.error, 400);
            const updates = validatedPatch.props as Record<string, unknown>;
            if (typeof updates.name === 'string' && !updates.name.trim()) return errorResponse('Missing area name');
            if (typeof updates.name === 'string' && updates.name.trim().length > MAX_AREA_NAME_LENGTH) {
                return errorResponse(`Area name too long (max ${MAX_AREA_NAME_LENGTH} characters)`, 400);
            }
            const nextName = typeof updates.name === 'string' ? updates.name.trim() : existing.name;
            if (typeof updates.name === 'string') {
                const collision = data.areas.find(
                    (area) => area.id !== existing.id
                        && !area.deletedAt
                        && area.name.trim().toLowerCase() === nextName.toLowerCase(),
                );
                if (collision) {
                    return errorResponse('Area name already exists', 409);
                }
            }
            const hasColor = Object.prototype.hasOwnProperty.call(updates, 'color');
            const hasIcon = Object.prototype.hasOwnProperty.call(updates, 'icon');
            const nextColor = hasColor
                ? (typeof updates.color === 'string' && updates.color.trim() ? updates.color.trim() : undefined)
                : existing.color;
            const nextIcon = hasIcon
                ? (typeof updates.icon === 'string' && updates.icon.trim() ? updates.icon.trim() : undefined)
                : existing.icon;
            const colorChanged = hasColor && nextColor !== existing.color;
            if (colorChanged) {
                const planned = planAreaColorChange(
                    { ...existing, name: nextName },
                    data.projects,
                    nextColor,
                    CLOUD_API_REV_BY,
                    nowIso,
                    2,
                );
                if (planned.projectsChanged) {
                    data.projects = planned.projects;
                }
            }
            return {
                ...existing,
                ...(updates as Partial<Area>),
                name: nextName,
                color: nextColor,
                icon: nextIcon,
                updatedAt: nowIso,
                rev: normalizeRevision(existing.rev) + 1,
                revBy: CLOUD_API_REV_BY,
            };
        },
    },
];

const TASK_ROUTE: EntityRouteDefinition<Task> = ENTITY_ROUTES.find((route) => route.path === '/v1/tasks')!;

const logGuardedCreate = (outcome: 'created' | 'replayed' | 'conflict'): void => logInfo('Cloud guarded task create answered', {
    releaseCheck: 'v1.4.2/cloud-guarded-create',
    outcome,
});

const createGuardedTask = async (req: Request, context: EntityRouteContext): Promise<Response> => {
    const idempotencyKey = req.headers.get('idempotency-key') ?? '';
    if (!IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
        return errorResponse('Idempotency-Key is required: 1 to 128 visible ASCII characters', 400);
    }
    const bodyResult = await readEntityObjectBody(req, context.maxBodyBytes, context.signal);
    if (!bodyResult.ok) return bodyResult.response;
    const guardedId = buildGuardedTaskId(context.key, idempotencyKey, bodyResult.body);

    return await changeCloudDocument(context, finalizeWith(TASK_ROUTE.finalizeOptions), (data, nowIso) => {
        const earlier = findTaskMadeWithSameKey(data.tasks, guardedId);
        if (earlier && earlier.id !== guardedId) {
            logGuardedCreate('conflict');
            return {
                kind: 'refuse',
                response: errorResponse('Idempotency-Key was already used with a different request', 409),
            };
        }
        if (earlier) {
            logGuardedCreate('replayed');
            return {
                kind: 'unchanged',
                response: jsonResponse({ task: earlier, version: buildEntityVersion(earlier), replayed: true }),
            };
        }
        const created = TASK_ROUTE.createEntity(bodyResult.body, data, nowIso);
        if (isResponse(created)) return { kind: 'refuse', response: created };
        if (findAddedNetworkShareAttachment(created.attachments)) return refuseNetworkShareAttachment();
        data.tasks.push({ ...created, id: guardedId });
        return {
            kind: 'write',
            afterDurableWrite: () => logGuardedCreate('created'),
            respond: (finalized) => {
                const saved = finalized.tasks.find((task) => task.id === guardedId)!;
                return jsonResponse(
                    { task: saved, version: buildEntityVersion(saved) },
                    { status: 201, headers: { ETag: buildEntityEtag(saved) } },
                );
            },
        };
    });
};

const editGuardedTask = async (
    req: Request,
    taskPathname: string,
    url: URL,
    context: EntityRouteContext,
): Promise<Response> => {
    if (!TASK_ETAG_PATTERN.test(req.headers.get('if-match')?.trim() ?? '')) {
        return errorResponse('If-Match is required: the ETag of one task', 400);
    }
    const answer = await handleEntityRoute(TASK_ROUTE, req, taskPathname, url, context);
    if (!answer) return errorResponse('Method not allowed', 405);
    const response = answer.status === 404 ? entityChangedResponse() : answer;
    if (response.ok || response.status === 412) {
        logInfo('Cloud guarded task edit answered', {
            releaseCheck: 'v1.4.2/cloud-guarded-edit',
            outcome: response.ok ? 'saved' : 'conflict',
        });
    }
    return response;
};

const handleGuardedTaskRequest = async (
    req: Request,
    pathname: string,
    url: URL,
    context: EntityRouteContext,
): Promise<Response> => {
    if (req.method === 'POST' && pathname === GUARDED_TASKS_ROUTE_PATH) return createGuardedTask(req, context);
    if (req.method === 'PATCH' && pathname !== GUARDED_TASKS_ROUTE_PATH) {
        return editGuardedTask(req, pathname.replace(GUARDED_TASKS_ROUTE_PATH, TASK_ROUTE.path), url, context);
    }
    return errorResponse('Method not allowed', 405);
};

const describeCalendarFeed = (record: CalendarFeedRecord | null) => (
    record
        ? { createdAt: record.createdAt, path: `${CALENDAR_FEED_PATH_PREFIX}${record.token}.ics`, token: record.token }
        : null
);

export function resolveServerMergeTimestamp(..._dataSets: AppData[]): string {
    return new Date().toISOString();
}

const countRemovedExpiredTombstones = (purge: ReturnType<typeof purgeExpiredTombstones>): number => (
    purge.removedTaskTombstones
    + purge.removedProjectTombstones
    + purge.removedSectionTombstones
    + purge.removedAreaTombstones
    + purge.removedPersonTombstones
    + purge.removedAttachmentTombstones
    + purge.removedSavedFilterTombstones
);

function isProjectPurgePatch(bodyRecord: Record<string, unknown>): boolean {
    return typeof bodyRecord.purgedAt === 'string' && bodyRecord.purgedAt.trim().length > 0;
}

type CloudServerOptions = {
    port?: number;
    host?: string;
    dataDir?: string;
    windowMs?: number;
    maxPerWindow?: number;
    maxAttachmentPerWindow?: number;
    rateMaxKeys?: number;
    maxBodyBytes?: number;
    maxDataBodyBytes?: number;
    maxAttachmentBytes?: number;
    requestTimeoutMs?: number;
    allowedAuthTokens?: AllowedAuthTokenInput;
    trustProxyHeaders?: boolean;
    trustedProxyIps?: Set<string> | null;
    maxAnyTokenNamespaces?: number;
    logAllRequests?: boolean;
    slowRequestMs?: number;
    requestCompletionSink?: (record: CloudRequestCompletion) => void;
    attachmentPathResolver?: typeof resolveAttachmentPath;
    statDataDirectory?: (path: string) => Stats;
};

type CloudServerHandle = {
    stop: () => void;
    port: number;
};

class CloudStorageUnavailableError extends Error {}

const DATA_DIR_TIMESTAMP_TICK_MS = 20;

export async function startCloudServer(options: CloudServerOptions = {}): Promise<CloudServerHandle> {
    const flags = parseArgs(process.argv.slice(2));
    const runtimeConfig = resolveCloudRuntimeConfig(process.env, {
        port: options.port ?? flags.port,
        rateWindowMs: options.windowMs,
        rateMax: options.maxPerWindow,
        attachmentRateMax: options.maxAttachmentPerWindow,
        rateMaxKeys: options.rateMaxKeys,
        maxBodyBytes: options.maxBodyBytes,
        maxDataBodyBytes: options.maxDataBodyBytes,
        maxAttachmentBytes: options.maxAttachmentBytes,
        anyTokenMaxNamespaces: options.maxAnyTokenNamespaces,
        requestTimeoutMs: options.requestTimeoutMs,
        slowRequestMs: options.slowRequestMs,
    });
    const port = runtimeConfig.port;
    const host = String(options.host ?? flags.host ?? process.env.HOST ?? '0.0.0.0');
    const dataDir = String(options.dataDir ?? process.env.MINDWTR_CLOUD_DATA_DIR ?? join(process.cwd(), 'data'));
    const attachmentPathResolver = options.attachmentPathResolver ?? resolveAttachmentPath;
    const statDataDirectory = options.statDataDirectory ?? statSync;

    const windowMs = runtimeConfig.rateWindowMs;
    const maxPerWindow = runtimeConfig.rateMax;
    const maxAttachmentPerWindow = runtimeConfig.attachmentRateMax;
    const maxBodyBytes = runtimeConfig.maxBodyBytes;
    const maxDataBodyBytes = runtimeConfig.maxDataBodyBytes;
    const maxAttachmentBytes = runtimeConfig.maxAttachmentBytes;
    const allowedAuthTokens = normalizeAllowedAuthTokens(
        options.allowedAuthTokens === undefined
            ? resolveAllowedAuthTokensFromEnv(process.env)
            : options.allowedAuthTokens
    );
    const trustProxyHeaders = options.trustProxyHeaders ?? parseBoolEnv(process.env.MINDWTR_CLOUD_TRUST_PROXY_HEADERS);
    const trustedProxyIps = options.trustedProxyIps ?? parseTrustedProxyIps(process.env.MINDWTR_CLOUD_TRUSTED_PROXY_IPS);
    const maxAnyTokenNamespaces = runtimeConfig.anyTokenMaxNamespaces;
    let assertStorageRoot: () => void = () => undefined;
    const withWriteLock = createWriteLockRunner(dataDir, () => assertStorageRoot());
    const rateLimitCleanupMs = runtimeConfig.rateCleanupMs;
    const requestTimeoutMs = runtimeConfig.requestTimeoutMs;
    const logAllRequests = options.logAllRequests
        ?? parseBoolEnv(process.env.MINDWTR_CLOUD_LOG_ALL_REQUESTS);
    const slowRequestMs = runtimeConfig.slowRequestMs;
    const requestCompletionSink = options.requestCompletionSink ?? ((record: CloudRequestCompletion) => {
        const context = { ...record };
        if (record.status >= 400 || record.elapsedMs >= slowRequestMs) {
            logWarn('request completed', context);
        } else {
            logInfo('request completed', context);
        }
    });
    const rateLimiter = createRateLimiter({ windowMs, maxKeys: runtimeConfig.rateMaxKeys });
    const unauthRateLimiter = createRateLimiter({ windowMs, maxKeys: runtimeConfig.rateMaxKeys });

    const getRequestIpAddress = (req: Request): string | null => {
        const bunServer = server as { requestIP?: (request: Request) => { address?: string | null } | null };
        if (typeof bunServer.requestIP !== 'function') return null;
        return bunServer.requestIP(req)?.address ?? null;
    };

    const unauthorizedResponse = (req: Request, token?: string | null): Response => {
        const authRateKey = getAuthFailureRateKey(req, {
            trustProxyHeaders,
            trustedProxyIps,
            requestIpAddress: getRequestIpAddress(req),
        });
        const authRateLimitKeys = [
            authRateKey,
            getAuthFailureTokenRateKey({
                token,
                authHeader: req.headers.get('authorization'),
            }),
        ].filter((key): key is string => Boolean(key));
        for (const key of authRateLimitKeys) {
            const authRateLimitResponse = unauthRateLimiter.check(key, runtimeConfig.authFailureRateMax);
            if (authRateLimitResponse) {
                return authRateLimitResponse;
            }
        }
        return errorResponse('Unauthorized', 401);
    };

    const baseServerConfig: ServerConfig = {
        allowedAuthTokens,
        dataDir,
        maxAnyTokenNamespaces,
        rateLimiter,
        maxPerWindow,
        unauthorizedResponse,
        initializeNamespace: (filePath) => {
            if (!existsSync(filePath)) {
                writeCloudData(filePath, createEmptyCloudData(), { assertStorageRoot });
            }
        },
        runWithNamespaceAdmission: (handler, signal) => (
            withWriteLock(NAMESPACE_ADMISSION_LOCK_KEY, handler, signal)
        ),
    };


    const dataServerConfig: ServerConfig = {
        ...baseServerConfig,
        guardMethods: (method) => method === 'PUT' || method === 'GET',
        readBodyBeforeAdmission: (req, signal) => (
            req.method === 'PUT' ? readJsonBody(req, maxDataBodyBytes, signal) : undefined
        ),
    };
    const calendarFeedServerConfig: ServerConfig = {
        ...baseServerConfig,


        initializeNamespace: () => undefined,
    };
    const attachmentServerConfig: ServerConfig = { ...baseServerConfig, maxPerWindow: maxAttachmentPerWindow };

    const captureServerConfig: ServerConfig = { ...baseServerConfig, acceptsCaptureTokens: true };


    const orphansServerConfig: ServerConfig = {
        ...attachmentServerConfig,
        guardMethods: (method) => method === 'POST' || method === 'DELETE',
        initializeNamespace: () => undefined,
    };


    const attachmentPathServerConfig: ServerConfig = { ...attachmentServerConfig, guardMethods: (method) => method === 'PUT' };

    const cleanupTimer = setInterval(() => {
        const now = Date.now();
        rateLimiter.prune(now);
        unauthRateLimiter.prune(now);
    }, rateLimitCleanupMs);
    if (typeof cleanupTimer.unref === 'function') {
        cleanupTimer.unref();
    }

    const usingLegacyTokenVar = options.allowedAuthTokens === undefined
        && !String(process.env.MINDWTR_CLOUD_AUTH_TOKENS || '').trim()
        && !String(process.env.MINDWTR_CLOUD_AUTH_TOKENS_FILE || '').trim()
        && (
            String(process.env.MINDWTR_CLOUD_TOKEN || '').trim().length > 0
            || String(process.env.MINDWTR_CLOUD_TOKEN_FILE || '').trim().length > 0
        );
    if (usingLegacyTokenVar) {
        logWarn('MINDWTR_CLOUD_TOKEN is deprecated; use MINDWTR_CLOUD_AUTH_TOKENS instead');
    }
    if (allowedAuthTokens) {
        logInfo('token auth allowlist enabled', {
            allowedTokens: String(allowedAuthTokens.size),
            accounts: String(allowedAuthTokens.keys.size),
            releaseCheck: 'v1.4.1/cloud-shared-account-tokens',
        });
    } else {
        logInfo('token namespace mode enabled by explicit opt-in', {
            hint: 'set MINDWTR_CLOUD_AUTH_TOKENS to enforce a strict token allowlist',
            maxNamespaces: String(maxAnyTokenNamespaces),
        });
    }
    if (trustProxyHeaders) {
        if (trustedProxyIps.size > 0) {
            logWarn('trusting proxy IP headers for auth failure rate limiting', {
                trustedProxyIps: String(trustedProxyIps.size),
                hint: 'only requests from MINDWTR_CLOUD_TRUSTED_PROXY_IPS can supply forwarded client IP headers',
            });
        } else {
            logWarn('MINDWTR_CLOUD_TRUST_PROXY_HEADERS is enabled but no trusted proxy IPs are configured; forwarded IP headers will be ignored', {
                hint: 'set MINDWTR_CLOUD_TRUSTED_PROXY_IPS to the exact reverse-proxy source IPs',
            });
        }
    }
    const writeProbeIntoDataDir = () => {
        if (!ensureWritableDir(dataDir)) {
            throw new Error('Cloud data directory is not writable');
        }
    };
    writeProbeIntoDataDir();
    const initialDataDirRealPath = realpathSync(dataDir);
    let initialDataDirStat = statDataDirectory(initialDataDirRealPath);
    if (initialDataDirStat.birthtimeMs === initialDataDirStat.ctimeMs) {
        await new Promise((resolve) => setTimeout(resolve, DATA_DIR_TIMESTAMP_TICK_MS));
        writeProbeIntoDataDir();
        initialDataDirStat = statDataDirectory(initialDataDirRealPath);
    }
    const dataDirBirthTimeUsed = initialDataDirStat.birthtimeMs > 0
        && initialDataDirStat.birthtimeMs !== initialDataDirStat.ctimeMs;
    const isOriginalDataDirectory = (): boolean => {
        try {
            const currentRealPath = realpathSync(dataDir);
            const currentStat = statDataDirectory(currentRealPath);
            return currentStat.isDirectory()
                && currentRealPath === initialDataDirRealPath
                && currentStat.dev === initialDataDirStat.dev
                && currentStat.ino === initialDataDirStat.ino
                && (!dataDirBirthTimeUsed || currentStat.birthtimeMs === initialDataDirStat.birthtimeMs);
        } catch {
            return false;
        }
    };
    assertStorageRoot = () => {
        if (!isOriginalDataDirectory()) {
            throw new CloudStorageUnavailableError('Cloud storage is unavailable');
        }
    };
    logInfo('cloud data directory ready');
    logInfo('cloud data directory identity', {
        birthTime: dataDirBirthTimeUsed ? 'used' : 'ignored',
        releaseCheck: 'v1.4.1/cloud-dir-identity',
    });
    if (allowedAuthTokens) {
        const entryWithoutAccount = allowedAuthTokens.groupedEntries.find(({ accountKey }) => !namespaceExists(dataDir, accountKey));
        if (entryWithoutAccount) {
            throw new AuthTokenConfigError(
                `Auth token entry #${entryWithoutAccount.position} names an account that does not exist in the data directory. Check the account key (sha256 of the account's first token).`
            );
        }
        const { pruned: prunedFeedCount, failed: failedFeedCount } = pruneOrphanedCalendarFeeds(
            dataDir,
            allowedAuthTokens.keys
        );
        if (prunedFeedCount > 0) {


            logInfo('pruned orphaned calendar feed sidecars', { count: String(prunedFeedCount) });
        }
        if (failedFeedCount > 0) {
            logWarn('failed to prune some orphaned calendar feed sidecars', { count: String(failedFeedCount) });
        }
    }
    logInfo('cloud server listening', { port: String(port) });

    const bunRuntime = getBunRuntime();
    if (!bunRuntime) {
        throw new Error('Mindwtr Cloud requires the Bun runtime.');
    }

    const maxRequestBodySize = Math.max(
        BUN_DEFAULT_MAX_REQUEST_BODY_BYTES,
        Math.max(maxBodyBytes, maxDataBodyBytes, maxAttachmentBytes) + 1_048_576,
    );
    const server = bunRuntime.serve({
        hostname: host,
        port,


        maxRequestBodySize,
        async fetch(req: Request) {
            const requestId = generateRequestId();
            const requestStartedAt = performance.now();
            let requestRoute = 'unmatched';
            const requestAbortController = new AbortController();
            const withRequestWriteLock = Object.assign(
                <T>(key: string, handler: () => Promise<T>) => (
                    withWriteLock(key, handler, requestAbortController.signal)
                ),
                { getPendingLockCount: withWriteLock.getPendingLockCount },
            );
            const requestTimeout = setTimeout(() => {
                requestAbortController.abort(createRequestAbortError('Request timed out', 408));
            }, requestTimeoutMs);
            try {
                const response = await (async (): Promise<Response> => {
                    try {
                        throwIfRequestAborted(requestAbortController.signal);

                        const url = new URL(req.url);
                        const pathname = normalizeRequestPathname(url);
                        requestRoute = canonicalCloudRoute(pathname);

                        if (req.method === 'OPTIONS') return preflightResponse();

                if (req.method === 'GET' && pathname === '/health') {
                    return jsonResponse({ ok: true });
                }

                if (req.method === 'GET' && pathname === '/ready') {


                    const readyRateLimitResponse = unauthRateLimiter.check(
                        `ready-client:${getAuthFailureRateKey(req, {
                            trustProxyHeaders,
                            trustedProxyIps,
                            requestIpAddress: getRequestIpAddress(req),
                        })}`,
                        maxPerWindow,
                    );
                    if (readyRateLimitResponse) return readyRateLimitResponse;
                    const ready = isOriginalDataDirectory()
                        && probeExistingWritableDirCached(dataDir)
                        && isOriginalDataDirectory();
                    return jsonResponse({ ok: ready }, ready ? {} : { status: 503 });
                }


                if (!isOriginalDataDirectory()) {
                    return errorResponse('Cloud storage unavailable', 503);
                }

                if (
                    pathname === '/v1/tasks'
                    || pathname === '/v1/projects'
                    || pathname === '/v1/sections'
                    || pathname === '/v1/areas'
                    || pathname === '/v1/search'
                    || pathname === GUARDED_TASKS_ROUTE_PATH
                    || pathname.startsWith(`${GUARDED_TASKS_ROUTE_PATH}/`)
                    || pathname.startsWith('/v1/tasks/')
                    || pathname.startsWith('/v1/projects/')
                    || pathname.startsWith('/v1/sections/')
                    || pathname.startsWith('/v1/areas/')
                ) {
                    const groupResponse = await withNamespace(req, url, baseServerConfig, async (ctx) => {
                        const actionMatch = pathname.match(/^\/v1\/tasks\/([^/]+)\/(complete|archive)$/);
                        if (actionMatch && req.method === 'POST') {
                            const taskId = parseTaskRouteId(actionMatch[1]);
                            if (!taskId) return errorResponse('Invalid task id', 400);
                            const action = actionMatch[2];
                            const status: TaskStatus = action === 'archive' ? 'archived' : 'done';

                            return await changeCloudDocument({
                                key: ctx.key,
                                filePath: ctx.filePath,
                                signal: requestAbortController.signal,
                                maxLibraryBytes: maxDataBodyBytes,
                                assertStorageRoot,
                                withWriteLock: withRequestWriteLock,
                            }, finalizeWith(FINALIZE_REJECT_INVALID_REST_WRITE), (data, nowIso) => {
                                const current = data.tasks.find((item) => item.id === taskId && !item.deletedAt);
                                const staleRefusal = current && refuseStaleIfMatch(req, current);
                                if (staleRefusal) return staleRefusal;
                                const planned = planAppDataTaskUpdate({
                                    data,
                                    taskId,
                                    updates: { status },
                                    nowIso,
                                    deviceId: CLOUD_API_REV_BY,
                                    now: new Date(),
                                });
                                if (!planned.ok) {
                                    return {
                                        kind: 'refuse',
                                        response: errorResponse(
                                            planned.error,
                                            planned.code === 'not_found'
                                                ? 404
                                                : planned.code === 'focus_limit_refused'
                                                    ? 409
                                                    : 400,
                                        ),
                                    };
                                }
                                if (planned.unchanged) {
                                    logEmptyWriteSkipped(action);
                                    return {
                                        kind: 'unchanged',
                                        response: jsonResponse({ task: data.tasks.find((item) => item.id === taskId) }),
                                    };
                                }
                                data.tasks = planned.data.tasks;
                                data.projects = planned.data.projects;
                                data.sections = planned.data.sections;
                                data.settings = planned.data.settings;
                                return {
                                    kind: 'write',
                                    allowedOverLibraryLimit: true,
                                    respond: (finalized) => jsonResponse({
                                        task: finalized.tasks.find((item) => item.id === planned.updatedTask.id) || planned.updatedTask,
                                    }),
                                };
                            });
                        }

                        const entityRouteContext: EntityRouteContext = {
                            assertStorageRoot,
                            key: ctx.key,
                            filePath: ctx.filePath,
                            maxBodyBytes,
                            maxLibraryBytes: maxDataBodyBytes,
                            signal: requestAbortController.signal,
                            withWriteLock: withRequestWriteLock,
                        };
                        if (pathname.startsWith(GUARDED_TASKS_ROUTE_PATH)) {
                            return await handleGuardedTaskRequest(req, pathname, url, entityRouteContext);
                        }

                        for (const entityRoute of ENTITY_ROUTES) {
                            const entityRouteResponse = await handleEntityRoute(entityRoute, req, pathname, url, entityRouteContext);
                            if (entityRouteResponse) return entityRouteResponse;
                        }

                        if (req.method === 'GET' && pathname === '/v1/search') {
                            throwIfRequestAborted(requestAbortController.signal);
                            const query = url.searchParams.get('query') || '';
                            const pagination = parsePagination(url.searchParams);
                            if ('error' in pagination) return errorResponse(pagination.error, 400);
                            const taskOffset = parseSearchPaginationValue(url.searchParams, 'taskOffset', pagination.offset);
                            if (typeof taskOffset !== 'number') return errorResponse(taskOffset.error, 400);
                            const projectOffset = parseSearchPaginationValue(url.searchParams, 'projectOffset', pagination.offset);
                            if (typeof projectOffset !== 'number') return errorResponse(projectOffset.error, 400);
                            const taskLimit = parseSearchPaginationValue(url.searchParams, 'taskLimit', pagination.limit);
                            if (typeof taskLimit !== 'number') return errorResponse(taskLimit.error, 400);
                            const projectLimit = parseSearchPaginationValue(url.searchParams, 'projectLimit', pagination.limit);
                            if (typeof projectLimit !== 'number') return errorResponse(projectLimit.error, 400);
                            const dataResult = loadAppDataOrError(ctx.filePath);
                            if ('error' in dataResult) return dataResult.error;
                            const data = dataResult;
                            const tasks = filterNotDeleted(data.tasks);
                            const projects = filterNotDeleted(data.projects);


                            const matchedTasks = filterCloudTasksBySearch(tasks, projects, query);
                            const matchedProjects = filterProjectsBySearch(projects, query);
                            const taskTotal = matchedTasks.length;
                            const projectTotal = matchedProjects.length;
                            return jsonResponse({
                                tasks: matchedTasks.slice(taskOffset, taskOffset + taskLimit),
                                projects: matchedProjects.slice(projectOffset, projectOffset + projectLimit),
                                taskTotal,
                                projectTotal,
                                limit: pagination.limit,
                                offset: pagination.offset,
                                taskLimit,
                                taskOffset,
                                projectLimit,
                                projectOffset,
                            });
                        }

                        return errorResponse('Method not allowed', 405);
                    }, requestAbortController.signal);
                    if (groupResponse) return groupResponse;
                }


                if (pathname === CAPTURE_ROUTE_PATH) {
                    const captureResponse = await withNamespace(req, url, captureServerConfig, async (ctx) => (
                        handleCaptureRequest(req, {
                            dataDir,
                            key: ctx.key,
                            tokenScope: ctx.scope,
                            filePath: ctx.filePath,
                            maxCaptureBytes: maxAttachmentBytes,
                            maxTextBytes: maxBodyBytes,
                            abortSignal: requestAbortController.signal,
                            assertStorageRoot,
                            changeDocument: (plan, finalizeNowIso) => changeCloudDocument({
                                key: ctx.key,
                                filePath: ctx.filePath,
                                signal: requestAbortController.signal,
                                maxLibraryBytes: maxDataBodyBytes,
                                assertStorageRoot,
                                withWriteLock: withRequestWriteLock,
                            }, (data) => finalizeCloudDataForWrite(data, finalizeNowIso, FINALIZE_REJECT_INVALID_REST_WRITE), plan),
                        })
                    ), requestAbortController.signal);
                    if (captureResponse) return captureResponse;
                }


                if (pathname === CAPTURE_TOKENS_ROUTE_PATH || pathname.startsWith(`${CAPTURE_TOKENS_ROUTE_PATH}/`)) {
                    const captureTokensResponse = await withNamespace(req, url, baseServerConfig, async (ctx) => (
                        handleCaptureTokensRequest(req, pathname, {
                            dataDir,
                            key: ctx.key,
                            filePath: ctx.filePath,
                            initializeNamespace: baseServerConfig.initializeNamespace,
                            maxBodyBytes,
                            abortSignal: requestAbortController.signal,
                            assertStorageRoot,
                            withWriteLock: withRequestWriteLock,
                        })
                    ), requestAbortController.signal);
                    if (captureTokensResponse) return captureTokensResponse;
                }

                if (pathname === '/v1/data') {
                    const dataResponse = await withNamespace(req, url, dataServerConfig, async (ctx) => {
                    const key = ctx.key;
                    const filePath = ctx.filePath;

                    if (req.method === 'HEAD') {
                        return await withRequestWriteLock(key, async () => {
                            throwIfRequestAborted(requestAbortController.signal);
                            if (!existsSync(filePath)) return emptyCorsResponse(404);
                            return dataMetadataResponse(filePath);
                        });
                    }

                    if (req.method === 'GET') {
                        return await withRequestWriteLock(key, async () => {
                            throwIfRequestAborted(requestAbortController.signal);
                            if (!existsSync(filePath)) {
                                const emptyData = createEmptyCloudData();
                                throwIfRequestAborted(requestAbortController.signal);
                                if (!existsSync(filePath)) {
                                    writeCloudData(filePath, emptyData, { assertStorageRoot });
                                }
                                return jsonResponse(emptyData);
                            }
                            let rawData: Uint8Array;
                            try {
                                assertStorageRoot();
                                rawData = readFileSync(filePath);
                                assertStorageRoot();
                            } catch {
                                return errorResponse('Failed to read data', 500);
                            }
                            if (isTrustedValidatedDataFile(filePath)) {
                                return jsonFileResponse(rawData);
                            }
                            let data: unknown;
                            try {
                                const rawText = new TextDecoder('utf-8', { fatal: true }).decode(rawData);
                                data = JSON.parse(rawText);
                            } catch {
                                return errorResponse('Failed to read data', 500);
                            }
                            const validated = validateStoredAppData(filePath, data);
                            if ('error' in validated) return validated.error;
                            if (validated.legacyAttachmentsChanged) {


                                throwIfRequestAborted(requestAbortController.signal);
                                assertStorageRoot();
                                writeCloudData(filePath, validated.data, { assertStorageRoot });
                                logInfo('Legacy Cloud attachment data repaired', {
                                    outcome: 'persisted',
                                });
                                assertStorageRoot();
                                rawData = readFileSync(filePath);
                                assertStorageRoot();
                            }
                            return jsonFileResponse(rawData);
                        });
                    }

                    if (req.method === 'PUT') {


                        const body = await ctx.body;
                        if (isBodyReadError(body)) {
                            const err = body.__mindwtrError;
                            const status = Number(err?.status) || 413;

                            return jsonResponse(
                                status === 413
                                    ? { error: String(err?.message), limitBytes: maxDataBodyBytes }
                                    : { error: String(err?.message) },
                                { status },
                            );
                        }
                        if (!body) return errorResponse('Missing body');
                        if (typeof body !== 'object') return errorResponse('Invalid JSON body');
                        const validated = validateAppData(body);
                        if (!validated.ok) return errorResponse(validated.error, 400);
                        return await withRequestWriteLock(key, async () => {
                            let publication: PreparedFilePublication | null = null;
                            try {
                                throwIfRequestAborted(requestAbortController.signal);
                                assertStorageRoot();
                                publication = prepareFilePublicationSafely(
                                    initialDataDirRealPath,
                                    join(initialDataDirRealPath, basename(filePath)),
                                    'data',
                                );
                                assertStorageRoot();
                                if (!publication) {
                                    throw new Error('Cloud data file publication is unsafe');
                                }

                                const existingDataResult = loadExistingDataForMerge(filePath);
                                if ('error' in existingDataResult) return existingDataResult.error;
                                const existingData: AppData = {
                                    ...existingDataResult,
                                    settings: { ...existingDataResult.settings, syncPreferencesUpdatedAt: keepSyncedSettingsStamps(existingDataResult.settings) },
                                };
                                const incomingData = validated.data;
                                const mergeTimestamp = resolveServerMergeTimestamp(existingData, incomingData);
                                const mergeResult = mergeAppDataWithStats(existingData, incomingData, {
                                    nowIso: mergeTimestamp,
                                });
                                const storedPurge = purgeExpiredTombstones(mergeResult.data, mergeTimestamp);
                                const removedExpiredCount = countRemovedExpiredTombstones(storedPurge);
                                if (removedExpiredCount > 0) {
                                    logInfo('Cloud dropped expired tombstones from the stored data', {
                                        releaseCheck: 'v1.4.0/cloud-expired-tombstone-purge',
                                        count: removedExpiredCount,
                                    });
                                }
                                throwIfRequestAborted(requestAbortController.signal);
                                writeCloudData(filePath, storedPurge.data, {
                                    assertStorageRoot,
                                    publication,
                                });
                                assertStorageRoot();
                                const metadata = getDataFileMetadata(filePath);
                                assertStorageRoot();
                                const contentLength = String(metadata.size);
                                const remoteFingerprint = buildHttpRemoteFileFingerprint('cloud', {
                                    etag: metadata.etag,
                                    lastModified: metadata.lastModified,
                                    contentLength,
                                });


                                const incomingOnlyMerge = mergeAppDataWithStats({
                                    tasks: [],
                                    projects: [],
                                    sections: [],
                                    areas: [],
                                    people: [],
                                    settings: {},
                                }, incomingData, { nowIso: mergeTimestamp });
                                const serverMergedRemoteData = !areSyncPayloadsEqual(
                                    sanitizeAppDataForRemote(storedPurge.data),
                                    sanitizeAppDataForRemote(purgeExpiredTombstones(incomingOnlyMerge.data, mergeTimestamp).data),
                                );
                                return jsonResponse({
                                    ok: true,
                                    stats: mergeResult.stats,
                                    clockSkewWarning: mergeResult.clockSkewWarning ?? null,
                                    remoteFingerprint,
                                    etag: metadata.etag,
                                    lastModified: metadata.lastModified,
                                    contentLength,
                                    serverMergedRemoteData,
                                }, {
                                    headers: {
                                        ETag: metadata.etag,
                                        'Last-Modified': metadata.lastModified,
                                    },
                                });
                            } catch (error) {
                                assertStorageRoot();
                                throw error;
                            } finally {
                                if (publication) {
                                    abandonPreparedFilePublication(publication);
                                }
                            }
                        });
                    }


                    return null;
                    }, requestAbortController.signal);
                    if (dataResponse) return dataResponse;
                }

                if (pathname === '/v1/calendar/feed') {
                    const feedResponse = await withNamespace(req, url, calendarFeedServerConfig, async (ctx) => {
                        if (req.method === 'GET') {
                            return jsonResponse({ feed: describeCalendarFeed(readCalendarFeed(dataDir, ctx.key)) });
                        }
                        if (req.method === 'POST') {


                            if (!existsSync(ctx.filePath)) return errorResponse('No synced data to publish', 404);
                            return await withRequestWriteLock(ctx.key, async () => {
                                throwIfRequestAborted(requestAbortController.signal);
                                return jsonResponse(
                                    { feed: describeCalendarFeed(rotateCalendarFeed(dataDir, ctx.key, assertStorageRoot)) },
                                    { status: 201 },
                                );
                            });
                        }
                        if (req.method === 'DELETE') {
                            return await withRequestWriteLock(ctx.key, async () => {
                                throwIfRequestAborted(requestAbortController.signal);
                                revokeCalendarFeed(dataDir, ctx.key);
                                return jsonResponse({ feed: null });
                            });
                        }
                        return errorResponse('Method not allowed', 405);
                    }, requestAbortController.signal);
                    if (feedResponse) return feedResponse;
                }


                const calendarFeedToken = parseCalendarFeedPathToken(pathname);
                if (calendarFeedToken) {
                    if (req.method !== 'GET') return errorResponse('Method not allowed', 405);
                    const feedNamespaceKey = findCalendarFeedNamespace(dataDir, calendarFeedToken);
                    if (!feedNamespaceKey || (allowedAuthTokens && !allowedAuthTokens.keys.has(feedNamespaceKey))) {
                        const feedClientRateKey = getAuthFailureRateKey(req, {
                            trustProxyHeaders,
                            trustedProxyIps,
                            requestIpAddress: getRequestIpAddress(req),
                        });
                        return unauthRateLimiter.check(`ics-client:${feedClientRateKey}`, maxPerWindow)
                            ?? errorResponse('Not found', 404);
                    }
                    const feedRateLimitResponse = unauthRateLimiter.check(
                        `ics:${tokenToKey(calendarFeedToken)}`,
                        maxPerWindow,
                    );
                    if (feedRateLimitResponse) return feedRateLimitResponse;
                    return calendarFeedResponse(dataDir, feedNamespaceKey);
                }

                if (pathname === '/v1/attachments/orphans') {
                    const orphansResponse = await withNamespace(req, url, orphansServerConfig, async (ctx) => {
                        if (req.method !== 'POST' && req.method !== 'DELETE') {
                            return errorResponse('Method not allowed', 405);
                        }

                        return await withRequestWriteLock(ctx.key, async () => {
                            throwIfRequestAborted(requestAbortController.signal);
                            return handleOrphanAttachmentGcRequest(dataDir, ctx.key, ctx.filePath);
                        });
                    }, requestAbortController.signal);
                    if (orphansResponse) return orphansResponse;
                }

                if (pathname.startsWith('/v1/attachments/')) {
                    const attachmentPathResponse = await withNamespace(req, url, attachmentPathServerConfig, async (ctx) => {


                        const resolvedAttachmentPath = attachmentPathResolver(dataDir, ctx.key, pathname.slice('/v1/attachments/'.length), { create: req.method === 'PUT' });
                        if (!isOriginalDataDirectory()) {
                            return errorResponse('Cloud storage unavailable', 503);
                        }
                        if (!resolvedAttachmentPath) {
                            return errorResponse('Invalid attachment path', 400);
                        }
                        return handleAttachmentPathRequest(req, pathname, resolvedAttachmentPath, {
                            maxAttachmentBytes,
                            abortSignal: requestAbortController.signal,
                            assertStorageRoot,
                            historicalDataFilePath: ctx.filePath,
                        });
                    }, requestAbortController.signal);
                    if (attachmentPathResponse) return attachmentPathResponse;
                }

                        return errorResponse('Not found', 404);
                    } catch (error) {
                        if (error instanceof CloudStorageUnavailableError) {
                            return errorResponse('Cloud storage unavailable', 503);
                        }
                        if (isRequestAbortError(error)) {
                            return errorResponse(error.message, error.status);
                        }
                        const errorCode = error && typeof error === 'object' && 'code' in error
                            ? (error as { code?: unknown }).code
                            : undefined;
                        if (errorCode === 'EACCES') {
                            logError('request failed', {
                                failureClass: 'filesystem',
                                failureCode: 'permission_denied',
                                failureErrno: errorCode,
                                requestId,
                            });
                            return createInternalServerErrorResponse(
                                'Cloud data directory is not writable. Check volume permissions.',
                                requestId,
                            );
                        }
                        const isAttachmentFailure = requestRoute === '/v1/attachments/:path';
                        logError('request failed', {
                            failureClass: isAttachmentFailure || typeof errorCode === 'string'
                                ? 'filesystem'
                                : 'runtime',
                            failureCode: isAttachmentFailure ? 'attachment_io_failed' : 'request_failed',
                            failureErrno: typeof errorCode === 'string' ? errorCode : undefined,
                            requestId,
                        });
                        return createInternalServerErrorResponse('Internal server error', requestId);
                    }
                })();
                attachRequestId(response, requestId);


                if (process.platform === 'win32' && response.status === 413) {
                    await drainRejectedWindowsUpload(req, maxRequestBodySize, requestAbortController.signal);
                }
                if (req.body && (!req.bodyUsed || response.status === 413)) response.headers.set('Connection', 'close');
                const completion: CloudRequestCompletion = {
                    requestId,
                    method: req.method,
                    route: requestRoute,
                    status: response.status,
                    elapsedMs: Math.max(0, Math.round(performance.now() - requestStartedAt)),
                };
                if (shouldLogCloudRequest(completion, logAllRequests, slowRequestMs)) {
                    requestCompletionSink(completion);
                }
                return response;
            } finally {
                clearTimeout(requestTimeout);
            }
        },
    });

    let stopped = false;
    const stopServer = async () => {
        if (stopped) return;
        stopped = true;
        clearInterval(cleanupTimer);
        try {
            await Promise.resolve((server as { stop?: (closeIdleConnections?: boolean) => void | Promise<void> }).stop?.(true));
        } catch {

        }
    };
    const signalHandlers: Array<[NodeJS.Signals, () => void]> = [];
    if (IS_MAIN_MODULE) {
        const handleSignal = (signal: NodeJS.Signals) => {
            logInfo('shutdown signal received', { signal });
            void stopServer().finally(() => process.exit(0));
        };
        for (const signal of ['SIGINT', 'SIGTERM'] as NodeJS.Signals[]) {
            const handler = () => handleSignal(signal);
            signalHandlers.push([signal, handler]);
            process.once(signal, handler);
        }
    }

    return {
        port: server.port,
        stop: () => {
            for (const [signal, handler] of signalHandlers) {
                process.off(signal, handler);
            }
            void stopServer();
        },
    };
}

if (IS_MAIN_MODULE) {
    startCloudServer().catch((error: unknown) => {
        logError('Failed to start server', error instanceof AuthTokenConfigError
            ? { failureClass: 'validation', failureCode: 'server_start_failed', reason: error.message }
            : { failureClass: 'runtime', failureCode: 'server_start_failed' });
        process.exit(1);
    });
}
