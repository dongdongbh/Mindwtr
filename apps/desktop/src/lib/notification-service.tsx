import {
    areDueDateRemindersEnabled,
    areTaskRemindersEnabled,
    buildReminderNotificationBody,
    type DigestSchedule,
    getDailyDigestSummary,
    getDigestSchedule,
    getDueReminderRepeatTimes,
    getReminderNotificationTag,
    getTaskReminderNotificationTag,
    getTaskReminderPlan,
    resolveDueReminders,
    resolveTaskReminderDate,
    type ReminderDeliveryWindow,
    type ReminderScheduleInput,
    type ReminderScheduleRequest,
    type TaskReminderIntent,
    shouldRescheduleReminderAlarms,
    type Language,
    type NotificationSettings,
    type Task,
    getTranslationsSync,
    getTranslator,
    resolveI18nText,
    loadTranslations,
    loadStoredLanguageSync,
    getSystemDefaultLanguage,
} from '@mindwtr/core';
import { useTaskStore } from '@mindwtr/core';
import { isFlatpakRuntime, isLinuxRuntime, isMacRuntime, isTauriRuntime, isWindowsRuntime } from './runtime';
import { invokeNative } from './tauri-invoke';
import { logInfo, logWarn } from './app-log';
import { isAppLocked } from './app-lock';

type NotificationResult = 'sent' | 'refused' | 'maybe-shown';

const deliveredReminders = new Map<string, number>();
const refusedReminders = new Map<string, { fireAt: number; tries: number }>();
const advanceObservedByTask = new Set<string>();
const stayingReminders = new Map<string, number>();
const stayingWebNotifications = new Map<string, Notification>();
const digestSentOnByKind = new Map<'morning' | 'evening', string>();
let weeklyReviewSentOnDate: string | null = null;
let weeklyReviewShownOnDate: string | null = null;
let intervalId: number | null = null;
let storeSubscription: (() => void) | null = null;
let started = false;
let startPromise: Promise<void> | null = null;
let checkDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let lastCheckAt = 0;

type TauriNotificationApi = {
    sendNotification: (payload: { title: string; body?: string }) => void;
    isPermissionGranted?: () => Promise<boolean>;
    requestPermission?: () => Promise<unknown>;
};

let tauriNotificationApi: TauriNotificationApi | null = null;

const CHECK_INTERVAL_MS = 15_000;
const REPEAT_CATCH_UP_MS = CHECK_INTERVAL_MS;
const LINUX_NOTIFICATION_ERROR_TYPES = [
    'invalid_title',
    'session_bus_unavailable',
    'service_unavailable',
    'daemon_rejected',
    'protocol_error',
    'delivery_timeout',
    'portal_unavailable',
    'portal_rejected',
    'unsupported_install',
    'unsupported_platform',
] as const;
const ERRORS_AFTER_POSSIBLE_DELIVERY = new Set(['delivery_timeout', 'protocol_error', 'unknown']);


const LONG_PAUSE_MS = 5 * 60_000;
const MAX_CATCH_UP_MS = 24 * 60 * 60_000;
const MAX_REMINDERS_AFTER_PAUSE = 3;
const MAX_TRIES_FOR_REFUSED_REMINDER = 4;
const LAST_CHECK_STORAGE_KEY = 'mindwtr:reminders:last-check:v1';
const REMEMBER_CHECK_INTERVAL_MS = 60_000;
type DateOnlyPreference = { signature: string; sinceMs: number };
type RememberedCheck = {
    at: number;
    dateOnly: Partial<Record<'start' | 'due', DateOnlyPreference>>;
    shown: [string, number][];
    weeklyReview: string | null;
};
let previousCheck: RememberedCheck | null = null;
let lastPollAt: number | null = null;
let remembersChecks = false;
let lastRememberedAt = 0;
const dateOnlyPreferences = new Map<'start' | 'due', DateOnlyPreference>();

function readRememberedCheck(): RememberedCheck | null {
    try {
        const stored = JSON.parse(localStorage.getItem(LAST_CHECK_STORAGE_KEY) ?? 'null') as Partial<RememberedCheck> | null;
        if (!stored || !Number.isFinite(stored.at)) return null;
        return {
            at: Number(stored.at),
            dateOnly: stored.dateOnly ?? {},
            shown: Array.isArray(stored.shown) ? stored.shown.filter((entry) => Array.isArray(entry)) : [],
            weeklyReview: stored.weeklyReview ?? null,
        };
    } catch {
        return null;
    }
}

function rememberCheck(nowMs: number, showedSomething: boolean): void {
    if (!showedSomething && (!remembersChecks || Math.abs(nowMs - lastRememberedAt) < REMEMBER_CHECK_INTERVAL_MS)) return;
    lastRememberedAt = nowMs;
    const missedRemindersArePending = !remembersChecks && previousCheck !== null;
    const refusedTimes = [...refusedReminders.values()].map(({ fireAt }) => fireAt - 1).filter((at) => nowMs - at <= MAX_CATCH_UP_MS);
    const check: RememberedCheck = {
        at: Math.min(missedRemindersArePending ? previousCheck!.at : nowMs, ...refusedTimes),
        dateOnly: missedRemindersArePending ? previousCheck!.dateOnly : Object.fromEntries(dateOnlyPreferences),
        shown: [...deliveredReminders].filter(([reminder, fireAt]) => !refusedReminders.has(reminder) && Math.abs(nowMs - fireAt) <= 2 * MAX_CATCH_UP_MS),
        weeklyReview: weeklyReviewShownOnDate,
    };
    try {
        localStorage.setItem(LAST_CHECK_STORAGE_KEY, JSON.stringify(check));
    } catch {
        return;
    }
}

function observeDateOnlyPreferences(settings: NotificationSettings, nowMs: number): void {
    for (const kind of ['start', 'due'] as const) {
        const signature = JSON.stringify([
            settings.notificationsEnabled,
            settings.taskReminderDefault,
            kind === 'start' ? settings.startDateNotificationsEnabled : settings.dueDateNotificationsEnabled,
            kind === 'start' ? settings.dateOnlyStartReminderTime : settings.dateOnlyDueReminderTime,
        ]);
        if (dateOnlyPreferences.get(kind)?.signature !== signature) dateOnlyPreferences.set(kind, { signature, sinceMs: nowMs });
    }
}


export function resolvePollCatchUpMs(nowMs: number, lastPollAtMs: number | null): number {
    if (lastPollAtMs === null) return CHECK_INTERVAL_MS;
    return Math.min(Math.max(nowMs - lastPollAtMs, CHECK_INTERVAL_MS), MAX_CATCH_UP_MS);
}


export function resolveDueRepeatToFire(
    task: Task,
    now: Date,
    options: Pick<NotificationSettings, 'taskReminderDefault' | 'dateOnlyDueReminderTime'> & { includeDueDate: boolean; catchUpMs?: number; dateOnlyNotBeforeMs?: number },
): TaskReminderIntent | null {
    const catchUpMs = options.catchUpMs ?? REPEAT_CATCH_UP_MS;
    const repeats = getTaskReminderPlan(task, now, {
        includeDueDate: options.includeDueDate,
        taskReminderDefault: options.taskReminderDefault,
        dateOnlyDueReminderTime: options.dateOnlyDueReminderTime,
    }).repeats;
    if (repeats.length === 0) return null;
    const nowMs = now.getTime();
    let chosen = null as TaskReminderIntent | null;
    for (const repeat of repeats) {
        const t = repeat.scheduledAt.getTime();
        if (t <= nowMs && nowMs - t <= catchUpMs) {
            chosen = repeat;
        }
    }
    if (!chosen) return null;
    if (chosen.dateOnly && chosen.scheduledAt.getTime() < (options.dateOnlyNotBeforeMs ?? -Infinity)) return null;
    return chosen;
}

type PendingReminder = { reminder: string; entityId: string; fireAt: Date; advanceKey?: string; deliver: () => Promise<NotificationResult> };

function markReminderDelivered(entityId: string, fireAt: Date, followsLocalTime: boolean | undefined): string | null {
    const time = followsLocalTime
        ? `${localDateKey(fireAt)} ${fireAt.getHours()}:${fireAt.getMinutes()}`
        : fireAt.toISOString();
    const reminder = `${entityId} ${time}`;
    if (deliveredReminders.has(reminder)) return null;
    deliveredReminders.set(reminder, fireAt.getTime());
    return reminder;
}

function logRefusedReminders(outcome: 'refused' | 'shown-later', count: number): void {
    void logInfo('Reminders refused by the system', { scope: 'notification', force: true, extra: {
        releaseCheck: 'v1.4.2/refused-reminder',
        outcome,
        count: String(count),
    } });
}

function rememberOutcome(reminders: PendingReminder[], result: NotificationResult): void {
    if (!started) return;
    const refusedBefore = reminders.filter(({ reminder }) => refusedReminders.has(reminder)).length;
    if (result !== 'refused') {
        if (refusedBefore === 0) return;
        for (const { reminder } of reminders) refusedReminders.delete(reminder);
        if (result === 'sent') logRefusedReminders('shown-later', refusedBefore);
    } else {
        for (const { reminder, fireAt, advanceKey } of reminders) {
            const tries = (refusedReminders.get(reminder)?.tries ?? 0) + 1;
            refusedReminders.set(reminder, { fireAt: fireAt.getTime(), tries });
            if (tries >= MAX_TRIES_FOR_REFUSED_REMINDER) continue;
            deliveredReminders.delete(reminder);
            if (advanceKey) advanceObservedByTask.add(advanceKey);
            lastPollAt = Math.min(lastPollAt ?? Infinity, fireAt.getTime() - 1);
        }
        if (refusedBefore < reminders.length) logRefusedReminders('refused', reminders.length - refusedBefore);
    }
    rememberCheck(Date.now(), true);
}

function resolveEveryDueReminder(
    input: Omit<ReminderScheduleInput, 'now'>,
    window: ReminderDeliveryWindow,
): ReminderScheduleRequest[] {
    const found = resolveDueReminders(input, window);
    const tasksById = new Map(input.tasks.map((task) => [task.id, task]));
    const isBaseReminder = (request: ReminderScheduleRequest) => request.key === `task:${request.data.taskId}`;
    let latest = found.filter(isBaseReminder);
    while (latest.length > 0) {
        latest = latest.flatMap((request) => {
            const task = tasksById.get(request.data.taskId);
            return task
                ? resolveDueReminders({ ...input, tasks: [task], projects: [] }, { from: request.fireAt, to: window.to }).filter(isBaseReminder)
                : [];
        });
        found.push(...latest);
    }
    return found;
}

function selectRemindersAfterPause(pending: PendingReminder[]): { shown: PendingReminder[]; combined: PendingReminder[] } {
    const newestByEntity = new Map<string, PendingReminder>();
    for (const reminder of pending) {
        const known = newestByEntity.get(reminder.entityId);
        if (!known || known.fireAt < reminder.fireAt) newestByEntity.set(reminder.entityId, reminder);
    }
    const oldestFirst = [...newestByEntity.values()].sort((left, right) => left.fireAt.getTime() - right.fireAt.getTime());
    const shown = oldestFirst.slice(-MAX_REMINDERS_AFTER_PAUSE);
    return { shown, combined: oldestFirst.slice(0, -MAX_REMINDERS_AFTER_PAUSE) };
}

function getCurrentLanguage(): Language {
    if (typeof localStorage === 'undefined') return 'en';
    return loadStoredLanguageSync(localStorage, getSystemDefaultLanguage());
}

function localDateKey(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}


export const buildDesktopTaskNotificationBody = buildReminderNotificationBody;

async function loadTauriNotificationApi(): Promise<TauriNotificationApi | null> {
    if (!isTauriRuntime()) return null;
    if (tauriNotificationApi) return tauriNotificationApi;
    try {

        const mod = await import('@tauri-apps/plugin-notification');
        tauriNotificationApi = mod as unknown as TauriNotificationApi;
        return tauriNotificationApi;
    } catch {
        return null;
    }
}

async function ensurePermission() {
    const tauriApi = await loadTauriNotificationApi();
    if (tauriApi?.isPermissionGranted && tauriApi?.requestPermission) {
        try {
            const granted = await tauriApi.isPermissionGranted();
            if (!granted) {
                await tauriApi.requestPermission();
            }
            return;
        } catch {

        }
    }

    if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
        const canPrompt =
            typeof navigator !== 'undefined'
            && 'userActivation' in navigator
            && (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation?.isActive;
        if (!canPrompt) return;
        try {
            await Notification.requestPermission();
        } catch {

        }
    }
}

export async function requestDesktopNotificationPermission() {
    await ensurePermission();
    await loadTauriNotificationApi();
}

export async function sendDesktopImmediateNotification(title: string, body?: string) {
    const { settings } = useTaskStore.getState();
    if (settings.notificationsEnabled === false) return;
    await ensurePermission();
    await loadTauriNotificationApi();
    await sendNotification(title, body);
}


function logNotificationSent(path: string): void {
    void logInfo('Desktop notification sent', {
        scope: 'notification',
        extra: { path },
    });
}

function logNotificationFailed(path: string, error: unknown): void {
    void logWarn('Desktop notification send failed', {
        scope: 'notification',
        extra: {
            path,
            error: error instanceof Error ? error.message : String(error),
        },
    });
}

function classifyLinuxNotificationError(error: unknown): string {
    const detail = error instanceof Error
        ? error.message
        : typeof error === 'string'
            ? error
            : error && typeof error === 'object' && 'kind' in error
                ? String((error as { kind?: unknown }).kind ?? '')
                : '';
    return LINUX_NOTIFICATION_ERROR_TYPES.find((candidate) => detail.includes(candidate)) ?? 'unknown';
}


async function handleLinuxNotification(title: string, body: string | undefined, tag: string | undefined, stays: boolean): Promise<NotificationResult | null> {
    if (!isTauriRuntime() || (!isLinuxRuntime() && !isFlatpakRuntime())) return null;

    const flatpak = isFlatpakRuntime();
    const backend = flatpak ? 'linux-portal' : 'linux-dbus';
    const command = flatpak ? 'send_flatpak_notification' : 'send_linux_notification';

    try {
        await invokeNative(command, {
            title,
            body: body?.trim() ? body : undefined,
            tag,
            stays,
        });
        void logInfo('Linux desktop notification submitted', {
            scope: 'notification',
            extra: {
                backend,
                outcome: 'submitted',
            },
        });
        return 'sent';
    } catch (error) {
        const errorType = classifyLinuxNotificationError(error);
        void logWarn('Linux desktop notification delivery failed', {
            scope: 'notification',
            extra: {
                backend,
                outcome: 'failed',
                errorType,
            },
        });
        return ERRORS_AFTER_POSSIBLE_DELIVERY.has(errorType) ? 'maybe-shown' : 'refused';
    }
}


async function sendWindowsPackagedNotification(title: string, body: string | undefined, tag: string | undefined, stays: boolean): Promise<boolean> {
    if (!isTauriRuntime() || !isWindowsRuntime()) return false;

    try {
        await invokeNative('send_windows_packaged_notification', {
            title,
            body: body?.trim() ? body : undefined,
            tag,
            stays,
        });
        return true;
    } catch (error) {
        logNotificationFailed('windows-packaged', error);
        return false;
    }
}


async function sendReplacingNotification(title: string, body: string | undefined, tag: string, stays: boolean): Promise<boolean> {
    if (!isTauriRuntime() || (!isMacRuntime() && !isWindowsRuntime())) return false;

    try {
        await invokeNative('send_replacing_notification', {
            title,
            body: body?.trim() ? body : undefined,
            tag,
            stays,
        });
        return true;
    } catch (error) {
        logNotificationFailed('replacing', error);
        return false;
    }
}


async function sendNotification(title: string, body?: string, tag?: string, stays = false): Promise<NotificationResult> {


    if (isAppLocked()) {
        title = resolveI18nText(getTranslator(getCurrentLanguage()), 'appLock.lockedReminder', { fallback: 'Mindwtr reminder' });
        body = undefined;
    }
    const linuxSent = await handleLinuxNotification(title, body, tag, stays);
    if (linuxSent !== null) return linuxSent;

    if (await sendWindowsPackagedNotification(title, body, tag, stays)) {
        logNotificationSent('windows-packaged');
        return 'sent';
    }

    if (tag && await sendReplacingNotification(title, body, tag, stays)) {
        logNotificationSent('replacing');
        return 'sent';
    }

    if (tauriNotificationApi?.sendNotification) {
        try {
            tauriNotificationApi.sendNotification({ title, body });
            logNotificationSent('plugin');
            return 'sent';
        } catch (error) {
            logNotificationFailed('plugin', error);

        }
    }

    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        try {

            const options = { ...(body ? { body } : {}), ...(tag ? { tag, renotify: true } : {}), ...(stays ? { requireInteraction: true } : {}) } as NotificationOptions;
            const shown = new Notification(title, Object.keys(options).length > 0 ? options : undefined);
            if (tag && stays) stayingWebNotifications.set(tag, shown);
            logNotificationSent('web');
            return 'sent';
        } catch (error) {
            logNotificationFailed('web', error);
        }
    }
    return 'refused';
}


function repeatingDueTime(task: Task | undefined, settings: NotificationSettings): number | null {
    if (!task) return null;
    const repeats = getDueReminderRepeatTimes(task, {
        includeDueDate: areDueDateRemindersEnabled(settings),
        taskReminderDefault: settings.taskReminderDefault,
        dateOnlyDueReminderTime: settings.dateOnlyDueReminderTime,
    }).length > 0;
    return repeats ? resolveTaskReminderDate(task.dueDate, settings.dateOnlyDueReminderTime)?.getTime() ?? null : null;
}

async function closeStayingReminder(taskId: string): Promise<void> {
    const tag = getTaskReminderNotificationTag(taskId);
    const webNotification = stayingWebNotifications.get(tag);
    const closesNatively = isTauriRuntime() && (isWindowsRuntime() || (isLinuxRuntime() && !isFlatpakRuntime()));
    if (!webNotification && !closesNatively) return;
    try {
        stayingWebNotifications.delete(tag);
        if (webNotification) webNotification.close();
        else await invokeNative('close_reminder_notification', { tag });
        void logInfo('Reminder closed because its task changed', { scope: 'notification', force: true, extra: {
            releaseCheck: 'v1.4.2/staying-reminder',
            outcome: 'closed',
        } });
    } catch (error) {
        logNotificationFailed('close-reminder', error);
    }
}

function closeFinishedReminders(): void {
    if (stayingReminders.size === 0) return;
    const { tasks, settings } = useTaskStore.getState();
    for (const [taskId, dueAt] of stayingReminders) {
        if (repeatingDueTime(tasks.find((task) => task.id === taskId), settings) === dueAt) continue;
        stayingReminders.delete(taskId);
        void closeStayingReminder(taskId);
    }
}

async function sendStayingReminder(title: string, body: string, taskId: string, dueAt: number): Promise<NotificationResult> {
    const result = await sendNotification(title, body, getTaskReminderNotificationTag(taskId), true);
    if (result !== 'refused' && started) stayingReminders.set(taskId, dueAt);
    void logInfo('Reminder asked to stay until closed', { scope: 'notification', force: true, extra: {
        releaseCheck: 'v1.4.2/staying-reminder',
        outcome: result,
    } });
    return result;
}

function logReminderFired(kind: 'due-repeat' | 'task' | 'project', fireAt: string): void {
    void logInfo('Desktop reminder fired', {
        scope: 'notification',
        force: true,
        extra: {
            releaseCheck: 'v1.4.2/hidden-window-timers',
            latenessMs: String(Math.max(0, Date.now() - Date.parse(fireAt))),
            kind,
            entity: kind === 'project' ? 'project' : 'task',
            fireAt,
            appState:
                typeof document !== 'undefined' && document.visibilityState === 'visible'
                    ? 'focused'
                    : 'hidden',
        },
    });
}

export type DesktopReminderGates = {
    taskRemindersEnabled: boolean;
    weeklyReviewEnabled: boolean;
    morningDigestEnabled: boolean;
    eveningDigestEnabled: boolean;
};


export function resolveDesktopReminderGates(
    settings: NotificationSettings,
    digest: DigestSchedule = getDigestSchedule(settings),
): DesktopReminderGates {
    const taskRemindersEnabled = areTaskRemindersEnabled(settings);
    return {
        taskRemindersEnabled,
        weeklyReviewEnabled: digest.weekly.enabled,
        morningDigestEnabled: digest.morning.enabled,
        eveningDigestEnabled: digest.evening.enabled,
    };
}

function observeAdvanceReminders(tasks: Task[], settings: NotificationSettings, at: Date): void {
    for (const task of tasks) {
        const plan = getTaskReminderPlan(task, at, { includeStartTime: settings.startDateNotificationsEnabled !== false, includeDueDate: areDueDateRemindersEnabled(settings), taskReminderDefault: settings.taskReminderDefault,
            dateOnlyStartReminderTime: settings.dateOnlyStartReminderTime, dateOnlyDueReminderTime: settings.dateOnlyDueReminderTime });
        for (const advance of [plan.advance, plan.startAdvance]) {
            if (advance) advanceObservedByTask.add(advance.key);
        }
    }
}

function checkDueAndNotify(afterStart = false) {
    const now = new Date();
    const { tasks, projects, settings } = useTaskStore.getState();
    observeDateOnlyPreferences(settings, now.getTime());
    closeFinishedReminders();

    const dateKey = localDateKey(now);
    const lang = getCurrentLanguage();
    void loadTranslations(lang);
    const tr = getTranslationsSync(lang);


    const translator = getTranslator(lang);
    const text = (key: string, fallback: string) => resolveI18nText(translator, key, { fallback });


    const pauseMs = lastPollAt === null ? 0 : now.getTime() - lastPollAt;
    const afterLongPause = pauseMs > LONG_PAUSE_MS;
    const catchUpMs = resolvePollCatchUpMs(now.getTime(), lastPollAt);
    lastPollAt = now.getTime();
    const lookbackFrom = new Date(now.getTime() - catchUpMs);
    const lookaheadTo = afterLongPause ? now : new Date(now.getTime() + CHECK_INTERVAL_MS);
    const pending: PendingReminder[] = [];

    const digest = getDigestSchedule(settings);
    const gates = resolveDesktopReminderGates(settings, digest);
    const includeDueDate = areDueDateRemindersEnabled(settings);


    const tasksById = new Map(tasks.map((task) => [task.id, task]));
    tasks.forEach((task: Task) => {
        const repeat = resolveDueRepeatToFire(task, now, { includeDueDate, catchUpMs, taskReminderDefault: settings.taskReminderDefault,
            dateOnlyDueReminderTime: settings.dateOnlyDueReminderTime, dateOnlyNotBeforeMs: dateOnlyPreferences.get('due')?.sinceMs });
        const reminder = repeat && markReminderDelivered(task.id, repeat.scheduledAt, repeat.followsLocalTime);
        if (!reminder) return;
        pending.push({ reminder, entityId: task.id, fireAt: repeat.scheduledAt, deliver: async () => {
            logReminderFired('due-repeat', repeat.scheduledAt.toISOString());
            const result = await sendStayingReminder(task.title, buildDesktopTaskNotificationBody(task, 'due-repeat', tr), task.id, repeatingDueTime(task, settings) ?? 0);
            if (result === 'sent' && repeat.dateOnly) void logInfo('Date-only reminder delivered', { scope: 'notifications', force: true,
                extra: { releaseCheck: 'v1.3.9/date-only-reminders', outcome: 'delivered' } });
            return result;
        } });
    });


    const dueReminders = (afterLongPause ? resolveEveryDueReminder : resolveDueReminders)(
        { settings, tasks, projects, translations: tr },
        { from: lookbackFrom, to: lookaheadTo },
    );
    for (const request of dueReminders) {
        if (request.data.dateOnly === 'true') {
            const kind = request.data.dateOnlyKind === 'start' ? 'start' : 'due';
            if (request.fireAt.getTime() < (dateOnlyPreferences.get(kind)?.sinceMs ?? now.getTime())
                || request.fireAt.getTime() > now.getTime()) continue;
        }
        const fireIso = request.fireAt.toISOString();
        const taskId = request.data.taskId;
        const projectId = request.data.projectId;
        if (taskId) {
            if (request.data.kind === 'task-due-advance' || request.data.kind === 'task-start-advance') {

                if (request.fireAt.getTime() > now.getTime() || !advanceObservedByTask.has(request.key)) continue;
                const reminder = markReminderDelivered(taskId, request.fireAt, request.followsLocalTime);
                if (!reminder) continue;
                const kind = request.data.kind === 'task-start-advance' ? 'start' : 'due';
                const task = tasksById.get(taskId);
                const announcedAt = kind === 'start'
                    ? resolveTaskReminderDate(task?.startTime, settings.dateOnlyStartReminderTime)
                    : resolveTaskReminderDate(task?.dueDate, settings.dateOnlyDueReminderTime);
                const announcedTimePassed = announcedAt !== null && announcedAt.getTime() <= now.getTime();
                if (announcedTimePassed && !request.data.reminderSelection) continue;
                const message = task && announcedTimePassed ? buildDesktopTaskNotificationBody(task, kind, tr) : request.message;
                pending.push({ reminder, entityId: taskId, fireAt: request.fireAt, advanceKey: request.key, deliver: async () => {
                    const result = await sendNotification(request.title, message, getReminderNotificationTag(request.key));
                    if (result === 'sent' && request.data.dateOnly === 'true') void logInfo('Date-only reminder delivered', { scope: 'notifications', force: true,
                        extra: { releaseCheck: 'v1.3.9/date-only-reminders', outcome: 'delivered' } });
                    if (result === 'sent' && request.data.reminderSelection) void logInfo('Selective task reminder delivered', { scope: 'notifications', force: true,
                        extra: { releaseCheck: 'v1.3.9/selective-task-reminder', outcome: 'delivered' } });
                    if (result === 'sent') void logInfo('Advance reminder delivered', { scope: 'notifications', force: true,
                        extra: { releaseCheck: request.data.kind === 'task-start-advance' ? 'v1.3.8/start-advance-reminder' : 'v1.3.8/due-advance-reminder', outcome: 'delivered' } });
                    return result;
                } });
                continue;
            }
            const reminder = markReminderDelivered(taskId, request.fireAt, request.followsLocalTime);
            if (!reminder) continue;
            pending.push({ reminder, entityId: taskId, fireAt: request.fireAt, deliver: async () => {
                logReminderFired('task', fireIso);
                const result = repeatingDueTime(tasksById.get(taskId), settings) === request.fireAt.getTime()
                    ? await sendStayingReminder(request.title, request.message, taskId, request.fireAt.getTime())
                    : await sendNotification(request.title, request.message, getReminderNotificationTag(request.key));
                if (result === 'sent' && request.data.dateOnly === 'true') void logInfo('Date-only reminder delivered', { scope: 'notifications', force: true,
                    extra: { releaseCheck: 'v1.3.9/date-only-reminders', outcome: 'delivered' } });
                if (result === 'sent' && request.data.reminderSelection) void logInfo('Selective task reminder delivered', { scope: 'notifications', force: true,
                    extra: { releaseCheck: 'v1.3.9/selective-task-reminder', outcome: 'delivered' } });
                return result;
            } });
        } else if (projectId) {
            const reminder = markReminderDelivered(projectId, request.fireAt, request.followsLocalTime);
            if (!reminder) continue;
            pending.push({ reminder, entityId: projectId, fireAt: request.fireAt, deliver: () => {
                logReminderFired('project', fireIso);
                return sendNotification(request.title, request.message, getReminderNotificationTag(request.key));
            } });
        } else {
            console.warn('resolveDueReminders returned a request with neither taskId nor projectId', request);
        }
    }

    const deliver = (reminder: PendingReminder) => {
        void reminder.deliver().then((result) => rememberOutcome([reminder], result));
    };
    if (afterLongPause) {
        const { shown, combined } = selectRemindersAfterPause(pending);
        if (combined.length > 0) {
            void sendNotification(resolveI18nText(
                translator,
                combined.length === 1 ? 'notifications.moreCameDueSingular' : 'notifications.moreCameDue',
                { values: { count: combined.length } },
            ), undefined, getReminderNotificationTag('combined')).then((result) => rememberOutcome(combined, result));
        }
        shown.forEach(deliver);
        void logInfo('Reminders checked after a pause', { scope: 'notification', force: true, extra: {
            releaseCheck: 'v1.4.2/late-reminders',
            shown: String(shown.length),
            combined: String(combined.length),
            pauseMinutes: String(Math.round(pauseMs / 60_000)),
            afterStart: String(afterStart),
        } });
    } else {
        pending.forEach(deliver);
    }

    advanceObservedByTask.clear();
    if (gates.taskRemindersEnabled) observeAdvanceReminders(tasks, settings, now);

    const nowMinutes = now.getHours() * 60 + now.getMinutes();

    if (gates.morningDigestEnabled) {
        const target = digest.morning.hour * 60 + digest.morning.minute;
        if (nowMinutes >= target && digestSentOnByKind.get('morning') !== dateKey) {
            const summary = getDailyDigestSummary(tasks, projects, now);
            const reviewDue = summary.reviewDueTasks + summary.reviewDueProjects;
            const hasAny =
                summary.dueToday > 0 || summary.overdue > 0 || summary.focusToday > 0 || reviewDue > 0;

            const body = hasAny
                ? [
                    `${text('digest.dueToday', 'Due today')}: ${summary.dueToday}`,
                    `${text('digest.overdue', 'Overdue')}: ${summary.overdue}`,
                    `${text('digest.focus', 'Focus')}: ${summary.focusToday}`,
                    `${text('digest.reviewDue', 'Review due')}: ${reviewDue}`,
                ].join(' • ')
                : text('digest.noItems', 'No urgent items today.');

            void sendNotification(text('digest.morningTitle', 'Morning briefing'), body);
            digestSentOnByKind.set('morning', dateKey);
        }
    }

    if (gates.eveningDigestEnabled) {
        const target = digest.evening.hour * 60 + digest.evening.minute;
        if (nowMinutes >= target && digestSentOnByKind.get('evening') !== dateKey) {
            void sendNotification(text('digest.eveningTitle', 'Evening review'), text('digest.eveningBody', 'Open Mindwtr to review and wrap up.'));
            digestSentOnByKind.set('evening', dateKey);
        }
    }

    if (gates.weeklyReviewEnabled) {
        const daysSinceReviewDay = (now.getDay() - digest.weekly.day + 7) % 7;
        const reviewAt = new Date(now);
        reviewAt.setDate(now.getDate() - daysSinceReviewDay);
        reviewAt.setHours(digest.weekly.hour, digest.weekly.minute, 0, 0);
        const reviewDateKey = localDateKey(reviewAt);
        const isDue = daysSinceReviewDay === 0 ? reviewAt <= now : reviewAt > lookbackFrom;
        if (isDue && weeklyReviewSentOnDate !== reviewDateKey) {
            weeklyReviewSentOnDate = reviewDateKey;
            void sendNotification(text('digest.weeklyReviewTitle', 'Weekly review'), text('digest.weeklyReviewBody', 'Open Mindwtr to review and reset your week.')).then((result) => {
                if (result === 'refused' || !started) return;
                weeklyReviewShownOnDate = reviewDateKey;
                rememberCheck(Date.now(), true);
            });
        }
    }

    rememberCheck(now.getTime(), pending.length > 0);
}

export async function startDesktopNotifications() {
    while (startPromise) await startPromise;
    if (started) return;
    startPromise = (async () => {
        started = true;
        try {
            await loadTranslations(getCurrentLanguage());
            await ensurePermission();
            await loadTauriNotificationApi();
        } catch (error) {
            started = false;
            throw error;
        }
        if (!started) return;

        previousCheck = readRememberedCheck();
        const latestShownTime = Date.now() + CHECK_INTERVAL_MS;
        for (const [reminder, fireAt] of previousCheck?.shown ?? []) {
            if (fireAt <= latestShownTime) deliveredReminders.set(reminder, fireAt);
        }
        weeklyReviewShownOnDate = previousCheck?.weeklyReview ?? null;
        weeklyReviewSentOnDate = weeklyReviewShownOnDate;

        if (intervalId) clearInterval(intervalId);
        intervalId = window.setInterval(() => checkDueAndNotify(), CHECK_INTERVAL_MS);
        checkDueAndNotify();


        storeSubscription?.();
        storeSubscription = useTaskStore.subscribe((state, prevState) => {
            if (state.lastDataChangeAt === prevState.lastDataChangeAt
                && !shouldRescheduleReminderAlarms(state, prevState)) return;
            observeDateOnlyPreferences(state.settings, Date.now());
            closeFinishedReminders();
            if (checkDebounceTimer) {
                clearTimeout(checkDebounceTimer);
            }
            checkDebounceTimer = setTimeout(() => {
                const now = Date.now();
                if (now - lastCheckAt < 2_000) return;
                lastCheckAt = now;
                checkDueAndNotify();
                void logInfo('Task reminder policy reevaluated', { scope: 'notifications',
                    extra: { releaseCheck: 'v1.3.7/task-reminder-policy', outcome: 'planned' } });
            }, 750);
        });
    })();
    try {
        await startPromise;
    } finally {
        startPromise = null;
    }
}

export async function showRemindersMissedWhileClosed(): Promise<void> {
    while (startPromise) await startPromise;
    if (!started || remembersChecks) return;
    remembersChecks = true;
    if (previousCheck) {
        const { tasks, settings } = useTaskStore.getState();
        lastPollAt = previousCheck.at;
        for (const kind of ['start', 'due'] as const) {
            const preference = previousCheck.dateOnly[kind];
            if (preference && preference.sinceMs <= Date.now()) dateOnlyPreferences.set(kind, preference);
        }
        for (const task of areTaskRemindersEnabled(settings) ? tasks : []) {
            observeAdvanceReminders([task], settings, new Date(Math.max(previousCheck.at, Date.parse(task.createdAt) || 0)));
        }
    }
    checkDueAndNotify(true);
}

export function stopDesktopNotifications() {
    if (intervalId) {
        clearInterval(intervalId);
        intervalId = null;
    }

    if (checkDebounceTimer) {
        clearTimeout(checkDebounceTimer);
        checkDebounceTimer = null;
    }

    storeSubscription?.();
    storeSubscription = null;

    deliveredReminders.clear();
    refusedReminders.clear();
    advanceObservedByTask.clear();
    stayingReminders.clear();
    stayingWebNotifications.clear();
    lastPollAt = null;
    remembersChecks = false;
    previousCheck = null;
    lastRememberedAt = 0;
    dateOnlyPreferences.clear();
    digestSentOnByKind.clear();
    weeklyReviewSentOnDate = null;
    started = false;
}
