import { strToU8 } from 'fflate';
import { createPomodoroState, resetPomodoroState, type PomodoroDurations, type PomodoroSessionHistory, type PomodoroState } from './pomodoro';
import {
    pausePomodoroSession,
    reconcilePomodoroSessionWithTask,
    resolvePomodoroSession,
    serializePomodoroSession,
    startPomodoroSession,
    type ResolvedPomodoroSession,
    type StoredPomodoroSession,
} from './pomodoro-session';
import type { TaskStatus } from './types';
import { TASK_SQLITE_COLUMNS } from './task-sync-schema';
import { addTimeSpentMinutes, normalizeTimeSpentMinutes, TIME_SPENT_MAX_MINUTES } from './time-spent';
import { acceptOlderSavedJournal } from './saved-journal-match';
import { changeTimeAfter, nextRevision, withPlainChangeTimes } from './sync-revision';
import { taskEditValuesEqual } from './json-value-equality';
import { settlePomodoroWork } from './pomodoro-work';

export const MAX_NATIVE_POMODORO_SESSION_BYTES = 1_000_000;
export const MAX_NATIVE_POMODORO_PLAN_BYTES = 2_000_000;
export const MAX_NATIVE_POMODORO_RESULT_BYTES = 8192;

export const NATIVE_POMODORO_SCHEMA4_TASK_COLUMNS = [
    'id', 'title', 'status', 'priority', 'energyLevel', 'assignedTo', 'taskMode', 'startTime',
    'relativeStartOffset', 'dueDate', 'recurrence', 'showFutureRecurrence', 'pushCount', 'repeatReminderMinutes', 'tags',
    'contexts', 'checklist', 'description', 'textDirection', 'attachments', 'location', 'projectId', 'sectionId', 'areaId',
    'orderNum', 'boardOrder', 'focusOrder', 'isFocusedToday', 'timeEstimate', 'timeSpentMinutes', 'suppressMindwtrReminders',
    'reviewAt', 'completedAt', 'statusBeforeProjectArchive', 'completedAtBeforeProjectArchive', 'isFocusedTodayBeforeProjectArchive',
    'projectArchivedAt', 'rev', 'revBy', 'createdAt', 'updatedAt', 'deletedAt', 'purgedAt', 'viewSectionIds', 'cancelledAt', 'archivedAt',
] as const;
const MAX_LEGACY_REQUEST_BYTES = 2_000_000;
type NativeSession = StoredPomodoroSession & { durations: PomodoroDurations; timerState: PomodoroState;
    sessionHistory: PomodoroSessionHistory; updatedAtMs: number };
export type NativePomodoroSession = { version: 1; sessionID: string; generation: number; session: NativeSession };
export type NativePomodoroSessionRead = { raw: null; state: null } | { raw: string; state: NativePomodoroSession };
export type NativePomodoroRequest =
    | { action: 'initialize'; requestId: string; observedAtMs: number; localDayKey: string; durations: PomodoroDurations }
    | { action: 'adoptLegacy'; requestId: string; observedAtMs: number; localDayKey: string;
        autoStart: { autoStartFocus: boolean; autoStartBreaks: boolean };
        legacy: { version: 1; namespace: string; sessionRaw: string | null; collapsedRaw: string | null } }
    | { action: 'reconcile'; requestId: string; observedAtMs: number; localDayKey: string;
        autoStart: { autoStartFocus: boolean; autoStartBreaks: boolean } }
    | { action: 'setDurations'; requestId: string; observedAtMs: number; localDayKey: string;
        autoStart: { autoStartFocus: boolean; autoStartBreaks: boolean }; durations: PomodoroDurations }
    | { action: 'watch'; requestId: string; observedAtMs: number; localDayKey: string;
        autoStart: { autoStartFocus: boolean; autoStartBreaks: boolean }; durations: PomodoroDurations;
        sourceJSON: string; selectedTaskId: string | null }
    | { action: 'toggle' | 'reset' | 'switchPhase'; requestId: string; observedAtMs: number; localDayKey: string;
        autoStart: { autoStartFocus: boolean; autoStartBreaks: boolean } }
    | { action: 'selectTask'; requestId: string; observedAtMs: number; localDayKey: string;
        autoStart: { autoStartFocus: boolean; autoStartBreaks: boolean }; taskId: string | null };
export type NativePomodoroTaskBefore = { id: string; row: readonly (string | number | null)[] | null };
export type NativePomodoroTaskPatch = { timeSpentMinutes: number; rev: number; revBy: string; updatedAt: string };

export type NativePomodoroOwedTask = { target: NativePomodoroTaskBefore; taskPatch: NativePomodoroTaskPatch | null };
export type NativePomodoroResult = { sessionID: string; generation: number; completedFocusSessions: number;
    creditedMinutes: number; creditDisposition: 'credited' | 'unlinked' | 'unavailable' | 'capped' | 'none' };
export type PreparedNativePomodoroTransition = { version: 1; request: NativePomodoroRequest; sessionBefore: string | null;
    sessionAfter: string; target: NativePomodoroTaskBefore | null; taskPatch: NativePomodoroTaskPatch | null;
    deviceId: string | null; result: NativePomodoroResult;

    owed?: NativePomodoroOwedTask[] };
type OwedCredit = { taskId: string; from?: number | null; to: number };
type PendingCredit = { id: string; taskId: string; minutes: number };

function invalid(): never { throw new Error('Invalid native Pomodoro transition'); }
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object'
    && !Array.isArray(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
const exact = (value: unknown, required: string[], optional: string[] = []): value is Record<string, unknown> => record(value)
    && required.every((name) => Object.prototype.hasOwnProperty.call(value, name)) && Object.keys(value).every((name) => required.includes(name) || optional.includes(name));
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(value);
const identity = (value: unknown, limit: number): value is string => typeof value === 'string' && value.length > 0
    && value.length <= limit && value.trim() === value && !['__proto__', 'constructor', 'prototype'].includes(value);
const time = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value)
    && Math.abs(value) <= 8_640_000_000_000_000;
const day = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(value)
    && Number.isFinite(Date.parse(`${value}T00:00:00.000Z`)) && new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) === value;
const date = (value: unknown): value is string => typeof value === 'string' && value.length <= 32
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const bounded = (value: string, bytes: number): boolean => value.length <= bytes && strToU8(value).length <= bytes;
const durations = (value: unknown): value is PomodoroDurations => exact(value, ['focusMinutes', 'breakMinutes'])
    && [value.focusMinutes, value.breakMinutes].every((n) => count(n) && n >= 1 && n <= 180);
const work = (value: unknown): value is Record<string, number> => record(value)
    && Object.keys(value).length <= 10_000 && Object.entries(value).every(([id, seconds]) => identity(id, 500) && count(seconds));


const parseSession = (raw: string): unknown => {
    if (typeof raw !== 'string' || !bounded(raw, MAX_NATIVE_POMODORO_SESSION_BYTES)) invalid();
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch { return invalid(); }
    let offset = 0;
    const space = () => { while (/\s/u.test(raw[offset] ?? '') && offset < raw.length) offset += 1; };
    const string = (): string => {
        const start = offset++;
        while (offset < raw.length) {
            const char = raw[offset++];
            if (char === '\\') offset += 1;
            else if (char === '"') return JSON.parse(raw.slice(start, offset)) as string;
        }
        return invalid();
    };
    const walk = (depth: number): void => {
        if (depth > 32) invalid();
        space();
        if (raw[offset] === '{') {
            offset += 1; space(); const names = new Set<string>();
            if (raw[offset] === '}') { offset += 1; return; }
            while (offset < raw.length) {
                space(); const name = string(); if (names.has(name)) invalid(); names.add(name);
                space(); offset += 1; walk(depth + 1); space();
                if (raw[offset++] === '}') return;
            }
        } else if (raw[offset] === '[') {
            offset += 1; space(); if (raw[offset] === ']') { offset += 1; return; }
            while (offset < raw.length) { walk(depth + 1); space(); if (raw[offset++] === ']') return; }
        } else if (raw[offset] === '"') string();
        else { while (offset < raw.length && !/[\s,\]}]/u.test(raw[offset])) offset += 1; }
    };
    walk(0);
    return parsed;
};

export function parseNativeWatchPomodoroSource(sourceJSON: string): {
    id: string; action: 'start' | 'pause' | 'reset'; createdAtMs: number; taskId?: string;
} {
    if (typeof sourceJSON !== 'string' || !bounded(sourceJSON, 32 * 1024)) invalid();
    const value = parseSession(sourceJSON);
    if (!exact(value, ['protocolVersion', 'id', 'source', 'kind', 'createdAt', 'action'], ['taskId'])
        || value.protocolVersion !== 1 || value.source !== 'apple-watch' || value.kind !== 'pomodoro'
        || !uuid(value.id)
        || (value.action !== 'start' && value.action !== 'pause' && value.action !== 'reset')
        || typeof value.createdAt !== 'string' || value.createdAt.length > 35
        || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/u.test(value.createdAt)
        || !day(value.createdAt.slice(0, 10))) invalid();
    const createdAtMs = Date.parse(value.createdAt);
    if (!time(createdAtMs) || createdAtMs < Date.parse('2000-01-01T00:00:00.000Z')
        || createdAtMs > Date.parse('2100-01-01T00:00:00.000Z')) invalid();
    if (Object.prototype.hasOwnProperty.call(value, 'taskId') && (!identity(value.taskId, 512)
        // eslint-disable-next-line no-control-regex
        || !bounded(value.taskId, 512) || /[\u0000-\u001f\u007f-\u009f]/u.test(value.taskId))) invalid();
    return { id: value.id, action: value.action, createdAtMs,
        ...(typeof value.taskId === 'string' ? { taskId: value.taskId } : {}) };
}


const legacySessionOf = (raw: string | null): StoredPomodoroSession & { pendingCredits?: (OwedCredit | PendingCredit)[] } => {
    if (raw === null) return {};
    const value = parseSession(raw);
    if (!exact(value, [], ['durations', 'timerState', 'sessionHistory', 'selectedTaskId', 'phaseEndsAt', 'updatedAtMs', 'pendingCredits', 'workSecondsByTaskId'])) invalid();
    if (Object.prototype.hasOwnProperty.call(value, 'workSecondsByTaskId') && !work(value.workSecondsByTaskId)) invalid();

    if (Object.prototype.hasOwnProperty.call(value, 'pendingCredits') && (!Array.isArray(value.pendingCredits)
        || value.pendingCredits.length > 10_000 || !value.pendingCredits.every((credit: unknown) => (exact(credit, ['id', 'taskId', 'minutes'])
            && uuid(credit.id) && identity(credit.taskId, 500) && count(credit.minutes) && credit.minutes > 0 && credit.minutes <= TIME_SPENT_MAX_MINUTES)
            || (exact(credit, ['taskId', 'to'], ['from'])
            && identity(credit.taskId, 500) && count(credit.to) && credit.to <= TIME_SPENT_MAX_MINUTES
            && (!Object.prototype.hasOwnProperty.call(credit, 'from') || credit.from === null
                || (typeof credit.from === 'number' && Number.isFinite(credit.from))))))) invalid();
    const present = (name: string, object = value) => Object.prototype.hasOwnProperty.call(object, name);
    if ((present('selectedTaskId') && !identity(value.selectedTaskId, 500))
        || (present('phaseEndsAt') && !date(value.phaseEndsAt)) || (present('updatedAtMs') && !time(value.updatedAtMs))) invalid();
    if (present('durations') && (!exact(value.durations, [], ['focusMinutes', 'breakMinutes'])
        || !Object.values(value.durations).every((n) => count(n) && n >= 1 && n <= 180))) invalid();
    if (present('timerState')) {
        const timer = value.timerState;
        if (!exact(timer, [], ['phase', 'remainingSeconds', 'isRunning', 'completedFocusSessions'])
            || (present('phase', timer) && timer.phase !== 'focus' && timer.phase !== 'break')
            || (present('remainingSeconds', timer) && (typeof timer.remainingSeconds !== 'number'
                || !Number.isFinite(timer.remainingSeconds) || timer.remainingSeconds < 0 || timer.remainingSeconds > 180 * 60))
            || (present('isRunning', timer) && typeof timer.isRunning !== 'boolean')
            || (present('completedFocusSessions', timer) && !count(timer.completedFocusSessions))) invalid();
    }
    if (present('sessionHistory')) {
        const history = value.sessionHistory;
        if (!exact(history, [], ['totalCompletedFocusSessions', 'completedFocusSessionsByTaskId', 'todayDayKey', 'completedTodayFocusSessions'])
            || (present('totalCompletedFocusSessions', history) && !count(history.totalCompletedFocusSessions))
            || (present('completedTodayFocusSessions', history) && !count(history.completedTodayFocusSessions))
            || (present('todayDayKey', history) && !day(history.todayDayKey))) invalid();
        if (present('completedFocusSessionsByTaskId', history)) {
            if (!record(history.completedFocusSessionsByTaskId)) invalid();
            const entries = Object.entries(history.completedFocusSessionsByTaskId);
            if (entries.length > 10_000) invalid();
            let sum = 0;
            for (const [id, n] of entries) {
                if (!identity(id, 500) || !count(n)) invalid();
                sum += n; if (!count(sum)) invalid();
            }
        }
    }
    return value as StoredPomodoroSession & { pendingCredits?: (OwedCredit | PendingCredit)[] };
};

export function decodeNativePomodoroSession(raw: string): NativePomodoroSession {
    const value = parseSession(raw);
    if (!exact(value, ['version', 'sessionID', 'generation', 'session']) || value.version !== 1
        || !uuid(value.sessionID) || !count(value.generation)) invalid();
    const session = value.session;
    if (!exact(session, ['durations', 'timerState', 'sessionHistory', 'updatedAtMs'], ['selectedTaskId', 'phaseEndsAt', 'workSecondsByTaskId'])
        || !durations(session.durations) || !time(session.updatedAtMs)
        || (Object.prototype.hasOwnProperty.call(session, 'workSecondsByTaskId') && !work(session.workSecondsByTaskId))
        || (Object.prototype.hasOwnProperty.call(session, 'selectedTaskId') && !identity(session.selectedTaskId, 500))) invalid();
    const timer = session.timerState; const history = session.sessionHistory;
    if (!exact(timer, ['phase', 'remainingSeconds', 'isRunning', 'completedFocusSessions'])
        || (timer.phase !== 'focus' && timer.phase !== 'break') || !count(timer.remainingSeconds)
        || timer.remainingSeconds > (timer.phase === 'focus' ? session.durations.focusMinutes : session.durations.breakMinutes) * 60
        || typeof timer.isRunning !== 'boolean' || !count(timer.completedFocusSessions)
        || (timer.isRunning ? !date(session.phaseEndsAt) : Object.prototype.hasOwnProperty.call(session, 'phaseEndsAt'))) invalid();
    if (!exact(history, ['totalCompletedFocusSessions', 'completedFocusSessionsByTaskId', 'todayDayKey', 'completedTodayFocusSessions'])
        || !count(history.totalCompletedFocusSessions) || history.totalCompletedFocusSessions !== timer.completedFocusSessions
        || !count(history.completedTodayFocusSessions) || history.completedTodayFocusSessions > history.totalCompletedFocusSessions
        || !day(history.todayDayKey) || !record(history.completedFocusSessionsByTaskId)) invalid();
    const entries = Object.entries(history.completedFocusSessionsByTaskId);
    if (entries.length > 10_000) invalid();
    let sum = 0;
    for (const [id, n] of entries) {
        if (!identity(id, 500) || !count(n) || n === 0 || n > history.totalCompletedFocusSessions) invalid();
        sum += n; if (!count(sum) || sum > history.totalCompletedFocusSessions) invalid();
    }
    return value as NativePomodoroSession;
}

const requestOf = (value: unknown): NativePomodoroRequest => {
    if (!record(value) || !uuid(value.requestId) || !time(value.observedAtMs) || !day(value.localDayKey)) invalid();
    if (value.action === 'initialize') {
        if (!exact(value, ['action', 'requestId', 'observedAtMs', 'localDayKey', 'durations']) || !durations(value.durations)) invalid();
        return { action: 'initialize', requestId: value.requestId, observedAtMs: value.observedAtMs, localDayKey: value.localDayKey,
            durations: { focusMinutes: value.durations.focusMinutes, breakMinutes: value.durations.breakMinutes } };
    }
    if (!exact(value.autoStart, ['autoStartFocus', 'autoStartBreaks'])
        || typeof value.autoStart.autoStartFocus !== 'boolean' || typeof value.autoStart.autoStartBreaks !== 'boolean') invalid();
    if (value.action === 'watch') {
        if (!exact(value, ['action', 'requestId', 'observedAtMs', 'localDayKey', 'autoStart', 'durations', 'sourceJSON', 'selectedTaskId'])
            || !durations(value.durations) || typeof value.sourceJSON !== 'string'
            || (value.selectedTaskId !== null && !identity(value.selectedTaskId, 500))
            || parseNativeWatchPomodoroSource(value.sourceJSON).id !== value.requestId) invalid();
        return { action: 'watch', requestId: value.requestId, observedAtMs: value.observedAtMs, localDayKey: value.localDayKey,
            autoStart: { autoStartFocus: value.autoStart.autoStartFocus, autoStartBreaks: value.autoStart.autoStartBreaks },
            durations: { focusMinutes: value.durations.focusMinutes, breakMinutes: value.durations.breakMinutes },
            sourceJSON: value.sourceJSON, selectedTaskId: value.selectedTaskId };
    }
    if (value.action === 'adoptLegacy') {
        const legacy = value.legacy;
        if (!exact(value, ['action', 'requestId', 'observedAtMs', 'localDayKey', 'autoStart', 'legacy'])
            || !exact(legacy, ['version', 'namespace', 'sessionRaw', 'collapsedRaw']) || legacy.version !== 1
            || typeof legacy.namespace !== 'string' || !/^[A-Za-z0-9._-]{1,255}$/u.test(legacy.namespace)
            || ![legacy.sessionRaw, legacy.collapsedRaw].every((raw) => raw === null
                || (typeof raw === 'string' && bounded(raw, MAX_NATIVE_POMODORO_SESSION_BYTES)))) invalid();
        const request: NativePomodoroRequest = { action: 'adoptLegacy', requestId: value.requestId,
            observedAtMs: value.observedAtMs, localDayKey: value.localDayKey,
            autoStart: { autoStartFocus: value.autoStart.autoStartFocus, autoStartBreaks: value.autoStart.autoStartBreaks },
            legacy: { version: 1, namespace: legacy.namespace, sessionRaw: legacy.sessionRaw as string | null,
                collapsedRaw: legacy.collapsedRaw as string | null } };
        if (!bounded(JSON.stringify(request), MAX_LEGACY_REQUEST_BYTES)) invalid();
        return request;
    }
    if (value.action === 'setDurations') {
        if (!exact(value, ['action', 'requestId', 'observedAtMs', 'localDayKey', 'autoStart', 'durations']) || !durations(value.durations)) invalid();
        return { action: 'setDurations', requestId: value.requestId, observedAtMs: value.observedAtMs, localDayKey: value.localDayKey,
            autoStart: { autoStartFocus: value.autoStart.autoStartFocus, autoStartBreaks: value.autoStart.autoStartBreaks },
            durations: { focusMinutes: value.durations.focusMinutes, breakMinutes: value.durations.breakMinutes } };
    }
    if (value.action === 'selectTask') {
        if (!exact(value, ['action', 'requestId', 'observedAtMs', 'localDayKey', 'autoStart', 'taskId'])
            || (value.taskId !== null && !identity(value.taskId, 500))) invalid();
        return { action: 'selectTask', requestId: value.requestId, observedAtMs: value.observedAtMs, localDayKey: value.localDayKey,
            autoStart: { autoStartFocus: value.autoStart.autoStartFocus, autoStartBreaks: value.autoStart.autoStartBreaks }, taskId: value.taskId };
    }
    if ((value.action !== 'reconcile' && value.action !== 'toggle' && value.action !== 'reset' && value.action !== 'switchPhase')
        || !exact(value, ['action', 'requestId', 'observedAtMs', 'localDayKey', 'autoStart'])) invalid();
    return { action: value.action, requestId: value.requestId, observedAtMs: value.observedAtMs, localDayKey: value.localDayKey,
        autoStart: { autoStartFocus: value.autoStart.autoStartFocus, autoStartBreaks: value.autoStart.autoStartBreaks } };
};
const targetOf = (value: unknown, id: string | undefined): NativePomodoroTaskBefore | null => {
    if (!id) { if (value !== null) invalid(); return null; }
    if (!exact(value, ['id', 'row']) || value.id !== id) invalid();
    if (value.row === null) return { id, row: null };
    const legacyLayout = Array.isArray(value.row) && (value.row.length === NATIVE_POMODORO_SCHEMA4_TASK_COLUMNS.length
            || (value.row.length === NATIVE_POMODORO_SCHEMA4_TASK_COLUMNS.length + 1
                && TASK_SQLITE_COLUMNS[NATIVE_POMODORO_SCHEMA4_TASK_COLUMNS.length] === 'reminderPolicy')
            || (value.row.length === NATIVE_POMODORO_SCHEMA4_TASK_COLUMNS.length + 2
                && TASK_SQLITE_COLUMNS[NATIVE_POMODORO_SCHEMA4_TASK_COLUMNS.length] === 'reminderPolicy'
                && TASK_SQLITE_COLUMNS[NATIVE_POMODORO_SCHEMA4_TASK_COLUMNS.length + 1] === 'dueReminderLeadMinutes')
            || (value.row.length === NATIVE_POMODORO_SCHEMA4_TASK_COLUMNS.length + 3
                && TASK_SQLITE_COLUMNS[NATIVE_POMODORO_SCHEMA4_TASK_COLUMNS.length] === 'reminderPolicy'
                && TASK_SQLITE_COLUMNS[NATIVE_POMODORO_SCHEMA4_TASK_COLUMNS.length + 1] === 'dueReminderLeadMinutes'
                && TASK_SQLITE_COLUMNS[NATIVE_POMODORO_SCHEMA4_TASK_COLUMNS.length + 2] === 'startReminderLeadMinutes'))
        && NATIVE_POMODORO_SCHEMA4_TASK_COLUMNS.every((name, index) => TASK_SQLITE_COLUMNS[index] === name);
    if (!Array.isArray(value.row) || (value.row.length !== TASK_SQLITE_COLUMNS.length && !legacyLayout) || value.row[0] !== id
        || !value.row.every((cell) => cell === null || typeof cell === 'string' || (typeof cell === 'number' && Number.isFinite(cell)))) invalid();
    return { id, row: [...value.row] as (string | number | null)[] };
};
const cell = (row: readonly (string | number | null)[], name: string) => row[TASK_SQLITE_COLUMNS.indexOf(name)];
const textCell = (row: readonly (string | number | null)[], name: string): string | null => {
    const value = cell(row, name);
    return typeof value === 'string' ? value : null;
};
const changeTimesOf = (row: readonly (string | number | null)[]) => ({
    updatedAt: textCell(row, 'updatedAt'), deletedAt: textCell(row, 'deletedAt'), purgedAt: textCell(row, 'purgedAt') });
const legacyOf = (request: NativePomodoroRequest) => request.action === 'adoptLegacy' ? legacySessionOf(request.legacy.sessionRaw) : null;
const owedIdsOf = (session: (StoredPomodoroSession & { pendingCredits?: (OwedCredit | PendingCredit)[] }) | null): string[] =>
    [...new Set([...(session?.pendingCredits ?? []).map((credit) => credit.taskId),
        ...Object.entries(session?.workSecondsByTaskId ?? {}).filter(([, seconds]) => seconds >= 60).map(([id]) => id)])]
        .filter((id) => id !== session?.selectedTaskId);

export function nativePomodoroOwedTaskIds(request: NativePomodoroRequest, session?: NativePomodoroSessionRead): string[] {
    return owedIdsOf(legacyOf(requestOf(request)) ?? session?.state?.session ?? null);
}

export function nativePomodoroOwedCreditCount(request: NativePomodoroRequest): number {
    return legacyOf(requestOf(request))?.pendingCredits?.length ?? 0;
}

export async function drainNativePomodoroLegacyCredits(request: NativePomodoroRequest,
    apply: (credit: PendingCredit) => Promise<void>): Promise<NativePomodoroRequest> {
    const parsed = requestOf(request);
    if (parsed.action !== 'adoptLegacy') return parsed;
    const legacy = legacyOf(parsed)!;
    const pending = legacy.pendingCredits?.filter((credit): credit is PendingCredit => 'id' in credit) ?? [];
    if (pending.length === 0) return parsed;
    for (const credit of pending) await apply(credit);
    return parsed;
}

export function nativePomodoroPendingCredits(request: NativePomodoroRequest): PendingCredit[] {
    return legacyOf(requestOf(request))?.pendingCredits?.filter((credit): credit is PendingCredit => 'id' in credit) ?? [];
}

const applyWatchCommand = (current: ResolvedPomodoroSession, request: Extract<NativePomodoroRequest, { action: 'watch' }>) => {
    const source = parseNativeWatchPomodoroSource(request.sourceJSON);
    let resolved = current;
    if (source.action === 'start' && !current.timerState.isRunning)
        resolved = startPomodoroSession(current, request.observedAtMs, request.autoStart, request.localDayKey);
    else if (source.action === 'pause')
        resolved = pausePomodoroSession(current, request.observedAtMs, request.autoStart, request.localDayKey);
    else if (source.action === 'reset') resolved = { ...current,
        timerState: resetPomodoroState(current.timerState, current.durations), phaseEndsAt: undefined, lastEvent: null };
    return { ...resolved, selectedTaskId: request.selectedTaskId ?? undefined };
};

type NativePomodoroTransitionInput = { request: NativePomodoroRequest; session: NativePomodoroSessionRead;
    target: NativePomodoroTaskBefore | null; owed?: readonly NativePomodoroTaskBefore[]; deviceId: string | null };

export function prepareNativePomodoroTransition(input: NativePomodoroTransitionInput): PreparedNativePomodoroTransition | null {
    return prepareTransition(input, false);
}

function prepareTransition(input: NativePomodoroTransitionInput, legacyAccounting: boolean): PreparedNativePomodoroTransition | null {
    const request = requestOf(input.request);
    const legacySource = legacyOf(request);
    const owedIds = owedIdsOf(legacySource ?? input.session.state?.session ?? null);
    const owedInput = input.owed ?? [];
    if (!Array.isArray(owedInput) || owedInput.length !== owedIds.length) invalid();
    const owedTargets = owedIds.map((id, index) => targetOf(owedInput[index], id)!);
    if (!exact(input.session, ['raw', 'state'])) invalid();
    let after: NativePomodoroSession; let target: NativePomodoroTaskBefore | null = null;
    let taskPatch: NativePomodoroTaskPatch | null = null; let delta = 0; let creditedMinutes = 0;
    let creditDisposition: NativePomodoroResult['creditDisposition'] = 'none';
    let deviceId: string | null = null;
    let creditFocusMinutes = 0;
    let credits: { taskId: string; minutes: number }[] = [];
    let unchangedSessionRaw: string | null = null;
    const serialize = (session: ResolvedPomodoroSession) => {
        const stored = serializePomodoroSession(session);
        if (legacyAccounting) delete stored.workSecondsByTaskId;
        return stored;
    };
    const settle = (session: ResolvedPomodoroSession): ResolvedPomodoroSession => {
        if (legacyAccounting) return session;
        const settled = settlePomodoroWork(session.workSecondsByTaskId ?? {});
        credits = settled.credits;
        return { ...session, workSecondsByTaskId: settled.workSecondsByTaskId };
    };
    const resolve = (session: StoredPomodoroSession, before: NativePomodoroTaskBefore | null): ResolvedPomodoroSession => {
        const autoStart = request.action === 'initialize' ? {} : request.autoStart;
        if (legacyAccounting) {
            return resolvePomodoroSession(session, request.observedAtMs, autoStart, request.localDayKey);
        }
        const row = before?.row ?? null;
        const rawStatus = row ? cell(row, 'status') : null;
        const linkedTask = before
            ? (row
                ? {
                    exists: true,
                    status: typeof rawStatus === 'string' ? rawStatus as TaskStatus : undefined,
                    deletedAt: typeof cell(row, 'deletedAt') === 'string' ? cell(row, 'deletedAt') as string : null,
                    completedAt: typeof cell(row, 'completedAt') === 'string' ? cell(row, 'completedAt') as string : null,
                    cancelledAt: typeof cell(row, 'cancelledAt') === 'string' ? cell(row, 'cancelledAt') as string : null,
                }
                : { exists: false })
            : null;
        return reconcilePomodoroSessionWithTask({
            session,
            nowMs: request.observedAtMs,
            autoStartOptions: autoStart,
            historyDayKey: request.localDayKey,
            linkedTask,
            detachPolicy: 'finished-or-deleted',
        });
    };
    if (request.action === 'initialize') {
        if (input.session.raw !== null || input.session.state !== null || input.target !== null || input.deviceId !== null) invalid();
        after = { version: 1, sessionID: request.requestId, generation: 0, session: { durations: request.durations,
            timerState: createPomodoroState(request.durations), sessionHistory: { totalCompletedFocusSessions: 0,
                completedFocusSessionsByTaskId: {}, todayDayKey: request.localDayKey, completedTodayFocusSessions: 0 }, updatedAtMs: request.observedAtMs } };
        if (!legacyAccounting) after.session.workSecondsByTaskId = {};
    } else if (request.action === 'adoptLegacy') {
        if (input.session.raw !== null || input.session.state !== null) invalid();
        const { pendingCredits: _owed, ...legacy } = legacySource!;
        target = targetOf(input.target, legacy.selectedTaskId);
        if (input.deviceId !== null && !identity(input.deviceId, 200)) invalid();

        const saved = resolvePomodoroSession({ ...legacy, timerState: { ...legacy.timerState, isRunning: false } },
            request.observedAtMs, request.autoStart, request.localDayKey);
        const resolved = settle(resolve(legacy, target));
        delta = resolved.sessionHistory.totalCompletedFocusSessions - saved.sessionHistory.totalCompletedFocusSessions;
        if (!count(delta)) invalid();
        creditFocusMinutes = saved.durations.focusMinutes;
        after = { version: 1, sessionID: request.requestId, generation: 0,
            session: { ...serialize(resolved), durations: resolved.durations, timerState: resolved.timerState,
                sessionHistory: resolved.sessionHistory, updatedAtMs: Math.max(0, legacy.updatedAtMs ?? 0) } };
    } else if (request.action === 'watch' && input.session.raw === null) {
        if (input.session.state !== null || input.target !== null || (input.deviceId !== null && !identity(input.deviceId, 200))) invalid();
        const current = resolvePomodoroSession({ durations: request.durations }, request.observedAtMs, request.autoStart, request.localDayKey);
        const resolved = applyWatchCommand(current, request);
        after = { version: 1, sessionID: request.requestId, generation: 0,
            session: { ...serialize(resolved), durations: resolved.durations, timerState: resolved.timerState,
                sessionHistory: resolved.sessionHistory, updatedAtMs: parseNativeWatchPomodoroSource(request.sourceJSON).createdAtMs } };
    } else {
        if (typeof input.session.raw !== 'string') invalid();
        const before = decodeNativePomodoroSession(input.session.raw);
        if (!taskEditValuesEqual(before, input.session.state)) invalid();
        const watchSource = request.action === 'watch' ? parseNativeWatchPomodoroSource(request.sourceJSON) : null;
        const staleWatch = watchSource !== null && watchSource.createdAtMs <= before.session.updatedAtMs;
        if (!staleWatch) target = targetOf(input.target, before.session.selectedTaskId);
        if (input.deviceId !== null && !identity(input.deviceId, 200)) invalid();
        if (staleWatch) {
            after = before;
            unchangedSessionRaw = input.session.raw;
        } else {
            if (request.action === 'reconcile' && request.observedAtMs < before.session.updatedAtMs) return null;
            const current = resolve(before.session, target);
            delta = current.sessionHistory.totalCompletedFocusSessions - before.session.sessionHistory.totalCompletedFocusSessions;
            if (!count(delta)) invalid();
            creditFocusMinutes = before.session.durations.focusMinutes;
            let resolved = current;
            if (request.action === 'watch') resolved = applyWatchCommand(current, request);
            else if (request.action === 'setDurations') resolved = { ...current, durations: request.durations,
                timerState: resetPomodoroState(current.timerState, request.durations), phaseEndsAt: undefined, lastEvent: null };
            else if (request.action === 'reset' || request.action === 'switchPhase') resolved = { ...current,
                timerState: resetPomodoroState(current.timerState, current.durations, request.action === 'reset' ? current.timerState.phase
                    : current.timerState.phase === 'focus' ? 'break' : 'focus'), phaseEndsAt: undefined, lastEvent: null };
            else if (request.action === 'selectTask') resolved = { ...current, selectedTaskId: request.taskId ?? undefined };
            else if (request.action === 'toggle' && !current.lastEvent
                && (legacyAccounting || !before.session.selectedTaskId || current.selectedTaskId !== undefined)) {
                if (current.timerState.isRunning) resolved = { ...current, timerState: { ...current.timerState, isRunning: false },
                    phaseEndsAt: undefined, lastEvent: null };
                else {
                    const remainingSeconds = Math.max(1, current.timerState.remainingSeconds);
                    const endMs = request.observedAtMs + remainingSeconds * 1000;
                    if (!time(endMs)) invalid();
                    resolved = { ...current, timerState: { ...current.timerState, isRunning: true, remainingSeconds },
                        phaseEndsAt: new Date(endMs).toISOString(), lastEvent: null };
                }
            }
            if (request.action === 'reconcile') {
                const structural = { ...serialize(resolved), timerState: { ...resolved.timerState,
                    remainingSeconds: before.session.timerState.remainingSeconds } };
                if (!legacyAccounting) {
                    if (before.session.workSecondsByTaskId === undefined) delete structural.workSecondsByTaskId;
                    else structural.workSecondsByTaskId = before.session.workSecondsByTaskId;
                }
                const { updatedAtMs: _mutationClock, ...previous } = before.session;
                if (taskEditValuesEqual(structural, previous)
                    && (legacyAccounting || !Object.values(before.session.workSecondsByTaskId ?? {}).some(seconds => seconds >= 60))) return null;
            }
            resolved = settle(resolved);
            if (before.generation === Number.MAX_SAFE_INTEGER) invalid();
            const updatedAtMs = watchSource ? watchSource.createdAtMs
                : request.action === 'reconcile' ? request.observedAtMs : Math.max(request.observedAtMs, before.session.updatedAtMs + 1);
            if (!time(updatedAtMs)) invalid();
            after = { version: 1, sessionID: before.sessionID, generation: before.generation + 1,
                session: { ...serialize(resolved), durations: resolved.durations, timerState: resolved.timerState,
                    sessionHistory: resolved.sessionHistory, updatedAtMs } };
        }
    }

    const available = (before: NativePomodoroTaskBefore | null): before is { id: string; row: readonly (string | number | null)[] } =>
        Boolean(before?.row && !cell(before.row, 'deletedAt') && cell(before.row, 'status') !== 'archived');
    const creditable = (before: NativePomodoroTaskBefore | null): before is { id: string; row: readonly (string | number | null)[] } =>
        legacyAccounting ? available(before) : Boolean(before?.row && !cell(before.row, 'purgedAt'));
    const minutesOf = new Map<string, number | null>();
    const minutesFor = (before: { id: string; row: readonly (string | number | null)[] }): number | null => {
        if (!minutesOf.has(before.id)) {
            const rawMinutes = cell(before.row, 'timeSpentMinutes'); const rawRev = cell(before.row, 'rev');
            if ((rawMinutes !== null && typeof rawMinutes !== 'number') || (rawRev !== null && !count(rawRev))) invalid();
            minutesOf.set(before.id, rawMinutes);
        }
        return minutesOf.get(before.id)!;
    };
    for (const credit of legacySource?.pendingCredits ?? []) {
        if ('id' in credit) continue;
        const before = credit.taskId === target?.id ? target : owedTargets.find((owed) => owed.id === credit.taskId)!;


        if (!available(before)) continue;
        const minutes = minutesFor(before); const from = credit.from ?? undefined;
        if ((minutes ?? undefined) === from || normalizeTimeSpentMinutes(minutes) === from) minutesOf.set(before.id, credit.to);
    }


    if (legacyAccounting && delta > 0) {
        if (!target) creditDisposition = 'unlinked';
        else if (!available(target)) creditDisposition = 'unavailable';
        else {
            const rawMinutes = minutesFor(target);
            const increment = delta * creditFocusMinutes;
            if (!count(increment)) invalid();
            const oldMinutes = normalizeTimeSpentMinutes(rawMinutes) ?? 0;
            const minutes = addTimeSpentMinutes(rawMinutes, increment) ?? 0;
            creditedMinutes = minutes - oldMinutes;
            if (creditedMinutes === 0) creditDisposition = 'capped';
            else { minutesOf.set(target.id, minutes); creditDisposition = 'credited'; }
        }
    }
    if (!legacyAccounting) {
        if (delta > 0 && !target) creditDisposition = 'unlinked';
        for (const credit of credits) {
            const before = credit.taskId === target?.id ? target : owedTargets.find((owed) => owed.id === credit.taskId);
            if (!before) invalid();
            if (!creditable(before)) { creditDisposition = 'unavailable'; continue; }
            const rawMinutes = minutesFor(before);
            const oldMinutes = normalizeTimeSpentMinutes(rawMinutes) ?? 0;
            const minutes = addTimeSpentMinutes(rawMinutes, credit.minutes) ?? 0;
            const increment = minutes - oldMinutes;
            creditedMinutes += increment;
            if (increment === 0) creditDisposition = creditedMinutes > 0 ? 'credited' : 'capped';
            else { minutesOf.set(before.id, minutes); creditDisposition = 'credited'; }
        }
    }
    const patchOf = (before: NativePomodoroTaskBefore | null): NativePomodoroTaskPatch | null => {
        if (!creditable(before) || !minutesOf.has(before.id) || minutesOf.get(before.id) === cell(before.row, 'timeSpentMinutes')) return null;
        if (!identity(input.deviceId, 200)) invalid();
        deviceId = input.deviceId;
        return { timeSpentMinutes: minutesOf.get(before.id)!, rev: nextRevision(cell(before.row, 'rev'), { warn: false }), revBy: deviceId,
            updatedAt: changeTimeAfter(new Date(request.observedAtMs).toISOString(), changeTimesOf(before.row)) };
    };
    taskPatch = patchOf(target);
    const owed = owedTargets.map((before) => ({ target: before, taskPatch: patchOf(before) }));
    const sessionAfter = unchangedSessionRaw ?? JSON.stringify(after);
    decodeNativePomodoroSession(sessionAfter);
    const result: NativePomodoroResult = { sessionID: after.sessionID, generation: after.generation,
        completedFocusSessions: after.session.sessionHistory.totalCompletedFocusSessions, creditedMinutes, creditDisposition };
    const plan: PreparedNativePomodoroTransition = { version: 1, request, sessionBefore: input.session.raw, sessionAfter,
        target, taskPatch, deviceId, result, ...(owed.length > 0 ? { owed } : {}) };
    if (!bounded(JSON.stringify(result), MAX_NATIVE_POMODORO_RESULT_BYTES)
        || !bounded(JSON.stringify(plan), MAX_NATIVE_POMODORO_PLAN_BYTES)
        || !bounded(JSON.stringify(['pomodoroTransition', plan]), MAX_NATIVE_POMODORO_PLAN_BYTES)) invalid();
    return plan;
}

export function validatePreparedNativePomodoroTransition(value: unknown): PreparedNativePomodoroTransition {
    try {
        return validateTransitionPlan(value);
    } catch (error) {
        try {
            const plan = withPlainChangeTimes(() => validateTransitionPlan(value));
            acceptOlderSavedJournal();
            return plan;
        } catch { throw error; }
    }
}
function validateTransitionPlan(value: unknown): PreparedNativePomodoroTransition {
    if (!exact(value, ['version', 'request', 'sessionBefore', 'sessionAfter', 'target', 'taskPatch', 'deviceId', 'result'], ['owed'])
        || (Object.prototype.hasOwnProperty.call(value, 'owed') && (!Array.isArray(value.owed)
            || !value.owed.every((entry: unknown) => exact(entry, ['target', 'taskPatch']))))
        || value.version !== 1 || (value.sessionBefore !== null && typeof value.sessionBefore !== 'string')
        || !exact(value.result, ['sessionID', 'generation', 'completedFocusSessions', 'creditedMinutes', 'creditDisposition'])
        || (value.taskPatch !== null && !exact(value.taskPatch, ['timeSpentMinutes', 'rev', 'revBy', 'updatedAt']))) invalid();
    const input = { request: value.request as NativePomodoroRequest,
        session: value.sessionBefore === null ? { raw: null, state: null } : { raw: value.sessionBefore, state: decodeNativePomodoroSession(value.sessionBefore) },
        target: value.target as NativePomodoroTaskBefore | null,
        owed: ((value.owed ?? []) as NativePomodoroOwedTask[]).map((entry) => entry.target), deviceId: value.deviceId as string | null } satisfies NativePomodoroTransitionInput;
    const after = typeof value.sessionAfter === 'string' ? decodeNativePomodoroSession(value.sessionAfter) : invalid();
    const historical = input.session.state?.session.workSecondsByTaskId === undefined && after.session.workSecondsByTaskId === undefined
        && legacyOf(input.request)?.workSecondsByTaskId === undefined && nativePomodoroPendingCredits(input.request).length === 0;
    try {
        const prepared = prepareNativePomodoroTransition(input);
        if (prepared && taskEditValuesEqual(value, prepared)) return prepared;
    } catch (error) { if (!historical) throw error; }
    if (!historical) invalid();
    const legacy = prepareTransition(input, true);
    if (!legacy || !taskEditValuesEqual(value, legacy)) invalid();
    return legacy;
}
export function nativePomodoroReceiptPayload(plan: PreparedNativePomodoroTransition): string {
    return JSON.stringify(['pomodoroTransition', validatePreparedNativePomodoroTransition(plan)]);
}
