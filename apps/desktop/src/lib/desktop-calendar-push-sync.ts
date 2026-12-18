


import {
    buildCalendarPushEventFields,
    hasTimeComponent,
    isProjectedRecurringTask,
    resolveCalendarPushTaskDate,
    resolvePushTarget,
    runCalendarPushFullSync,
    runCalendarPushPartialSync,
    safeFormatDate,
    safeParseDate,
    resolveFeatureFlags,
    timeEstimateToMinutes,
    useTaskStore,
    type CalendarPushRunPorts,
    type CalendarSyncEntry,
    type Task,
} from '@mindwtr/core';

import {
    CALENDAR_PUSH_SYNC_CONCURRENCY,
    createCalendarPushScheduler,
} from '@mindwtr/core/calendar-push-scheduler';

import { logInfo, logWarn } from './app-log';
import { isTauriRuntime } from './runtime';
import { invokeNative } from './tauri-invoke';
import {
    createSystemCalendarEventResult,
    deleteSystemCalendarEventResult,
    ensureSystemMindwtrCalendar,
    getSystemCalendarPlatform,
    getSystemCalendarPermissionStatus,
    getSystemCalendarPushTargets,
    updateSystemCalendarEventResult,
    type SystemCalendarPlatform,
    type SystemCalendarEventDetails,
    type SystemCalendarEventWriteResult,
    type SystemCalendarPushTarget,
} from './system-calendar';

const DESKTOP_CALENDAR_PUSH_ENABLED_KEY = 'mindwtr:desktop-calendar-push:enabled';
const DESKTOP_CALENDAR_PUSH_TARGET_ID_KEY = 'mindwtr:desktop-calendar-push:target-calendar-id';
const DESKTOP_CALENDAR_PUSH_MANAGED_ID_KEY = 'mindwtr:desktop-calendar-push:managed-calendar-id';
const DESKTOP_CALENDAR_PUSH_INCLUDE_START_DATES_KEY = 'mindwtr:desktop-calendar-push:include-start-dates';
const ACCOUNT_TARGET_TITLE_PREFIX = 'Mindwtr: ';
const PROJECTED_RECURRENCE_EVENT_DATE_FORMAT = 'PP';

type CalendarPushTarget = {
    id: string;
    shouldPrefixTitles: boolean;
};

type DesktopCalendarPushDependencies = {
    createEvent: (details: SystemCalendarEventDetails) => Promise<SystemCalendarEventWriteResult>;
    deleteEvent: (eventId: string) => Promise<SystemCalendarEventWriteResult>;
    ensureMindwtrCalendar: (storedCalendarId?: string | null) => Promise<SystemCalendarPushTarget | null>;
    getAllSyncEntries: (platform: string) => Promise<CalendarSyncEntry[]>;
    getManagedCalendarId: () => Promise<string | null>;
    getPermissionStatus: typeof getSystemCalendarPermissionStatus;
    getPlatform: typeof getSystemCalendarPlatform;
    getPushEnabled: () => Promise<boolean>;
    getIncludeStartDates: () => Promise<boolean>;
    getStoreState: typeof useTaskStore.getState;
    getSyncEntry: (taskId: string, platform: string) => Promise<CalendarSyncEntry | null>;
    getTargetCalendarId: () => Promise<string | null>;
    getTargets: () => Promise<SystemCalendarPushTarget[]>;
    nowIso: () => string;
    removeManagedCalendarId: () => Promise<void>;
    setManagedCalendarId: (calendarId: string) => Promise<void>;
    setPushEnabled: (enabled: boolean) => Promise<void>;
    setIncludeStartDates: (includeStartDates: boolean) => Promise<void>;
    setTargetCalendarId: (calendarId: string | null) => Promise<void>;
    subscribe: typeof useTaskStore.subscribe;
    updateEvent: (eventId: string, details: SystemCalendarEventDetails) => Promise<SystemCalendarEventWriteResult>;
    upsertSyncEntry: (entry: CalendarSyncEntry) => Promise<void>;
    deleteSyncEntry: (taskId: string, platform: string) => Promise<void>;
};

const readLocalStorage = (key: string): string | null => {
    if (typeof localStorage === 'undefined') return null;
    try {
        return localStorage.getItem(key);
    } catch {
        return null;
    }
};

const writeLocalStorage = (key: string, value: string): void => {
    if (typeof localStorage === 'undefined') return;
    try {
        localStorage.setItem(key, value);
    } catch {

    }
};

const removeLocalStorage = (key: string): void => {
    if (typeof localStorage === 'undefined') return;
    try {
        localStorage.removeItem(key);
    } catch {

    }
};

export const getDesktopCalendarPushEnabled = async (): Promise<boolean> => (
    readLocalStorage(DESKTOP_CALENDAR_PUSH_ENABLED_KEY) === '1'
);

export const setDesktopCalendarPushEnabled = async (enabled: boolean): Promise<void> => {
    writeLocalStorage(DESKTOP_CALENDAR_PUSH_ENABLED_KEY, enabled ? '1' : '0');
};

export const getDesktopCalendarPushIncludeStartDates = async (): Promise<boolean> => (
    readLocalStorage(DESKTOP_CALENDAR_PUSH_INCLUDE_START_DATES_KEY) !== '0'
);

export const setDesktopCalendarPushIncludeStartDates = async (includeStartDates: boolean): Promise<void> => {
    writeLocalStorage(DESKTOP_CALENDAR_PUSH_INCLUDE_START_DATES_KEY, includeStartDates ? '1' : '0');
};

export const getDesktopCalendarPushTargetCalendarId = async (): Promise<string | null> => {
    const value = readLocalStorage(DESKTOP_CALENDAR_PUSH_TARGET_ID_KEY)?.trim() ?? '';
    return value.length > 0 ? value : null;
};

export const setDesktopCalendarPushTargetCalendarId = async (calendarId: string | null): Promise<void> => {
    const trimmed = calendarId?.trim() ?? '';
    if (!trimmed) {
        removeLocalStorage(DESKTOP_CALENDAR_PUSH_TARGET_ID_KEY);
        return;
    }
    writeLocalStorage(DESKTOP_CALENDAR_PUSH_TARGET_ID_KEY, trimmed);
};

const getDesktopCalendarPushManagedCalendarId = async (): Promise<string | null> => {
    const value = readLocalStorage(DESKTOP_CALENDAR_PUSH_MANAGED_ID_KEY)?.trim() ?? '';
    return value.length > 0 ? value : null;
};

const setDesktopCalendarPushManagedCalendarId = async (calendarId: string): Promise<void> => {
    writeLocalStorage(DESKTOP_CALENDAR_PUSH_MANAGED_ID_KEY, calendarId);
};

const removeDesktopCalendarPushManagedCalendarId = async (): Promise<void> => {
    removeLocalStorage(DESKTOP_CALENDAR_PUSH_MANAGED_ID_KEY);
};

const getCalendarSyncEntry = async (taskId: string, platform: string): Promise<CalendarSyncEntry | null> => (
    invokeNative<CalendarSyncEntry | null>('get_calendar_sync_entry', { taskId, platform })
);

const upsertCalendarSyncEntry = async (entry: CalendarSyncEntry): Promise<void> => {
    await invokeNative('upsert_calendar_sync_entry', { entry });
};

const deleteCalendarSyncEntry = async (taskId: string, platform: string): Promise<void> => {
    await invokeNative('delete_calendar_sync_entry', { taskId, platform });
};

const getAllCalendarSyncEntries = async (platform: string): Promise<CalendarSyncEntry[]> => (
    invokeNative<CalendarSyncEntry[]>('get_all_calendar_sync_entries', { platform })
);

const defaultDependencies: DesktopCalendarPushDependencies = {
    createEvent: createSystemCalendarEventResult,
    deleteEvent: deleteSystemCalendarEventResult,
    deleteSyncEntry: deleteCalendarSyncEntry,
    ensureMindwtrCalendar: ensureSystemMindwtrCalendar,
    getAllSyncEntries: getAllCalendarSyncEntries,
    getManagedCalendarId: getDesktopCalendarPushManagedCalendarId,
    getPermissionStatus: getSystemCalendarPermissionStatus,
    getPlatform: getSystemCalendarPlatform,
    getPushEnabled: getDesktopCalendarPushEnabled,
    getIncludeStartDates: getDesktopCalendarPushIncludeStartDates,
    getStoreState: useTaskStore.getState,
    getSyncEntry: getCalendarSyncEntry,
    getTargetCalendarId: getDesktopCalendarPushTargetCalendarId,
    getTargets: getSystemCalendarPushTargets,
    nowIso: () => new Date().toISOString(),
    removeManagedCalendarId: removeDesktopCalendarPushManagedCalendarId,
    setManagedCalendarId: setDesktopCalendarPushManagedCalendarId,
    setPushEnabled: setDesktopCalendarPushEnabled,
    setIncludeStartDates: setDesktopCalendarPushIncludeStartDates,
    setTargetCalendarId: setDesktopCalendarPushTargetCalendarId,
    subscribe: useTaskStore.subscribe,
    updateEvent: updateSystemCalendarEventResult,
    upsertSyncEntry: upsertCalendarSyncEntry,
};

let dependencies: DesktopCalendarPushDependencies = { ...defaultDependencies };

export const getDesktopCalendarPushTargetCalendars = async (): Promise<SystemCalendarPushTarget[]> => {
    if (!isTauriRuntime()) return [];
    const permission = await dependencies.getPermissionStatus();
    if (permission !== 'granted') return [];
    return dependencies.getTargets();
};

const isMindwtrDedicatedTarget = (target: Pick<SystemCalendarPushTarget, 'isMindwtrDedicated' | 'name'>): boolean => (
    target.isMindwtrDedicated || target.name.trim().toLowerCase() === 'mindwtr'
);

async function ensureDesktopMindwtrCalendar(): Promise<SystemCalendarPushTarget | null> {
    const storedCalendarId = await dependencies.getManagedCalendarId();
    const target = await dependencies.ensureMindwtrCalendar(storedCalendarId);
    if (!target) {
        await dependencies.removeManagedCalendarId();
        return null;
    }
    await dependencies.setManagedCalendarId(target.id);
    return target;
}

async function resolveCalendarPushTarget(): Promise<CalendarPushTarget | null> {
    const target = await resolvePushTarget({
        getSelectedId: dependencies.getTargetCalendarId,
        clearSelectedId: () => dependencies.setTargetCalendarId(null),
        listTargets: async () => (await dependencies.getTargets()).map((calendar) => ({ ...calendar, usable: true })),
        ensureManaged: async () => (await ensureDesktopMindwtrCalendar())?.id ?? null,
        onUnavailable: (selectedId) => {
            void logWarn('Selected system calendar push target is unavailable; falling back to Mindwtr calendar', {
                scope: 'calendar-push',
                extra: { calendarId: selectedId },
            });
        },
        onListUnreadable: () => {
            void logWarn('System calendar list unreadable; kept the chosen push calendar and skipped this push', {
                scope: 'calendar-push',
                extra: { releaseCheck: 'v1.4.1/calendar-push-target-kept', outcome: 'skipped' },
            });
            return 'skip-run';
        },
    });
    if (!target) return null;
    return {
        id: target.id,
        shouldPrefixTitles: target.source === 'selected' && !isMindwtrDedicatedTarget(target.candidate),
    };
}

function buildAllDayBoundary(date: Date, dayOffset = 0): Date {
    const boundary = new Date(date);
    boundary.setHours(0, 0, 0, 0);
    boundary.setDate(boundary.getDate() + dayOffset);
    return boundary;
}

function buildAllDayEndOfDay(date: Date): Date {
    const boundary = new Date(date);
    boundary.setHours(23, 59, 59, 0);
    return boundary;
}

function formatLocalDateOnly(date: Date): string {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function formatProjectedRecurrenceEventDate(task: Task, includeStartDates: boolean): string {
    return safeFormatDate(
        resolveCalendarPushTaskDate(task, { includeStartDates }),
        PROJECTED_RECURRENCE_EVENT_DATE_FORMAT,
    );
}

function formatCalendarEventTitle(title: string, shouldPrefixTitle: boolean, occurrenceDateLabel = ''): string {
    const trimmed = title.trim() || 'Task';
    const datedTitle = occurrenceDateLabel ? `${trimmed} (${occurrenceDateLabel})` : trimmed;
    if (!shouldPrefixTitle) return datedTitle;
    if (trimmed.toLowerCase().startsWith(ACCOUNT_TARGET_TITLE_PREFIX.toLowerCase())) {
        return datedTitle;
    }
    return `${ACCOUNT_TARGET_TITLE_PREFIX}${datedTitle}`;
}

function formatProjectedRecurrenceNote(task: Task, includeStartDates: boolean): string {
    const occurrenceDateLabel = formatProjectedRecurrenceEventDate(task, includeStartDates);
    return occurrenceDateLabel
        ? `Projected recurring occurrence for ${occurrenceDateLabel}. Complete the current Mindwtr task to create the real next task.`
        : 'Projected recurring occurrence. Complete the current Mindwtr task to create the real next task.';
}

function buildEventDetails(
    task: Task,
    target: CalendarPushTarget,
    includeStartDates: boolean,
): SystemCalendarEventDetails {
    const dateValue = resolveCalendarPushTaskDate(task, { includeStartDates });
    const parsed = safeParseDate(dateValue);
    const startDate = parsed ?? new Date();
    const location = typeof task.location === 'string' ? task.location.trim() : '';
    const projectedOccurrenceDateLabel = isProjectedRecurringTask(task)
        ? formatProjectedRecurrenceEventDate(task, includeStartDates)
        : '';
    const { projects, sections, settings } = dependencies.getStoreState();
    const projectName = task.projectId
        ? projects.find((project) => project.id === task.projectId)?.title
        : undefined;
    const sectionName = task.sectionId
        ? sections.find((section) => section.id === task.sectionId)?.title
        : undefined;
    const leadingNote = isProjectedRecurringTask(task)
        ? formatProjectedRecurrenceNote(task, includeStartDates)
        : undefined;


    const { notes } = buildCalendarPushEventFields(task, { projectName, sectionName, leadingNote });
    const title = formatCalendarEventTitle(task.title, target.shouldPrefixTitles, projectedOccurrenceDateLabel);

    if (hasTimeComponent(dateValue)) {


        const estimateMinutes = timeEstimateToMinutes(task.timeEstimate, {
            enabled: resolveFeatureFlags(settings).timeEstimates,
        });
        const endDate = new Date(startDate.getTime() + estimateMinutes * 60 * 1000);
        return {
            calendarId: target.id,
            title,
            start: startDate.toISOString(),
            end: endDate.toISOString(),
            allDay: false,
            notes,
            location,
        };
    }

    const allDayStart = buildAllDayBoundary(startDate);
    const allDayEnd = buildAllDayBoundary(startDate, 1);
    return {
        calendarId: target.id,
        title,
        start: allDayStart.toISOString(),


        end: buildAllDayEndOfDay(startDate).toISOString(),
        startDate: formatLocalDateOnly(allDayStart),
        endDate: formatLocalDateOnly(allDayEnd),
        allDay: true,
        notes,
        location,
    };
}

function isMissingCalendarEventResult(result: SystemCalendarEventWriteResult): boolean {
    return result.error === 'event-not-found';
}

function createCalendarPushRunPorts(
    target: CalendarPushTarget,
    includeStartDates: boolean,
): CalendarPushRunPorts {
    const platform: SystemCalendarPlatform | null = dependencies.getPlatform();
    if (!platform) {
        throw new Error('system-calendar-unsupported');
    }
    return {
        platform,
        nowIso: dependencies.nowIso,
        createEvent: async (task) => {
            const result = await dependencies.createEvent(buildEventDetails(task, target, includeStartDates));
            if (!result.ok || !result.eventId) {
                throw new Error(result.error ?? 'calendar-create-failed');
            }
            return result.eventId;
        },
        updateEvent: async (entry, task) => {
            const result = await dependencies.updateEvent(
                entry.calendarEventId,
                buildEventDetails(task, target, includeStartDates)
            );
            if (result.ok && result.eventId) {
                return { status: 'updated', eventId: result.eventId };
            }
            if (isMissingCalendarEventResult(result)) {
                return { status: 'missing' };
            }
            void logWarn('Failed to update system calendar event; keeping local sync mapping for retry', {
                scope: 'calendar-push',
                extra: {
                    taskId: entry.taskId,
                    eventId: entry.calendarEventId,
                    error: result.error ?? 'unknown',
                },
            });
            throw new Error(result.error ?? 'calendar-update-failed');
        },
        deleteEvent: async (entry) => {
            const result = await dependencies.deleteEvent(entry.calendarEventId);
            if (result.ok || isMissingCalendarEventResult(result)) return;
            void logWarn('Failed to delete system calendar event; keeping local sync mapping for retry', {
                scope: 'calendar-push',
                extra: {
                    taskId: entry.taskId,
                    eventId: entry.calendarEventId,
                    error: result.error ?? 'unknown',
                },
            });
            throw new Error(result.error ?? 'calendar-delete-failed');
        },
        getSyncEntry: (taskId) => dependencies.getSyncEntry(taskId, platform),
        getAllSyncEntries: () => dependencies.getAllSyncEntries(platform),
        upsertSyncEntry: dependencies.upsertSyncEntry,
        deleteSyncEntry: (taskId) => dependencies.deleteSyncEntry(taskId, platform),
    };
}


const calendarPushScheduler = createCalendarPushScheduler({
    runFull: () => runFullDesktopCalendarPushSyncUnsafe(),
    runPartial: (taskIds) => runPartialDesktopCalendarPushSyncUnsafe(taskIds),
});

export const runFullDesktopCalendarPushSync = (): Promise<void> => calendarPushScheduler.runFull();

const runFullDesktopCalendarPushSyncUnsafe = async (): Promise<void> => {
    if (!isTauriRuntime()) return;
    const enabled = await dependencies.getPushEnabled();
    if (!enabled) return;
    const permission = await dependencies.getPermissionStatus();
    if (permission !== 'granted') return;

    const target = await resolveCalendarPushTarget();
    if (!target) return;

    const includeStartDates = await dependencies.getIncludeStartDates();
    const { _allTasks } = dependencies.getStoreState();
    const result = await runCalendarPushFullSync({
        tasks: _allTasks as Task[],
        target,
        ports: createCalendarPushRunPorts(target, includeStartDates),
        concurrency: CALENDAR_PUSH_SYNC_CONCURRENCY,
        includeStartDates,
    });
    if (!includeStartDates) {
        void logInfo('Calendar push start-date filter applied', {
            scope: 'calendar-push',
            extra: {
                includeStartDates: 'false',
                total: String(result.total),
                stale: String(result.stale),
                releaseCheck: 'v1.3.10/calendar-push-start-date-filter',
            },
        });
    }
    void logInfo('Full system calendar push sync complete', {
        scope: 'calendar-push',
        extra: {
            total: String(result.total),
            failed: String(result.failed),
            stale: String(result.stale),
            releaseCheck: 'v1.3.0/calendar-push-inventory',
        },
    });
};

export const scheduleDesktopCalendarPushSyncDebounced = (taskIds: string[]): void => {
    calendarPushScheduler.scheduleDebounced(taskIds);
};

const runPartialDesktopCalendarPushSyncUnsafe = async (taskIds: string[]): Promise<void> => {
    if (!isTauriRuntime()) return;
    const enabled = await dependencies.getPushEnabled();
    if (!enabled) return;
    const permission = await dependencies.getPermissionStatus();
    if (permission !== 'granted') return;

    const target = await resolveCalendarPushTarget();
    if (!target) return;

    const includeStartDates = await dependencies.getIncludeStartDates();
    const { _tasksById } = dependencies.getStoreState();
    await runCalendarPushPartialSync({
        taskIds,
        tasksById: _tasksById as Map<string, Task>,
        target,
        ports: createCalendarPushRunPorts(target, includeStartDates),
        concurrency: CALENDAR_PUSH_SYNC_CONCURRENCY,
        includeStartDates,
    });
};

let unsubscribeStore: (() => void) | null = null;

const buildCalendarSyncTaskMap = (tasks: Task[]) => new Map(tasks.map((task) => [task.id, task]));

export const startDesktopCalendarPushSync = (): (() => void) => {
    if (unsubscribeStore) return unsubscribeStore;

    let previousTaskMap = buildCalendarSyncTaskMap(dependencies.getStoreState()._allTasks as Task[]);

    unsubscribeStore = dependencies.subscribe(
        (state) => state._allTasks,
        (currentTasks) => {
            const changedIds: string[] = [];
            const currentMap = buildCalendarSyncTaskMap(currentTasks as Task[]);

            for (const task of currentTasks as Task[]) {
                const prev = previousTaskMap.get(task.id);
                if (
                    !prev ||
                    prev.updatedAt !== task.updatedAt ||
                    prev.startTime !== task.startTime ||
                    prev.dueDate !== task.dueDate ||
                    prev.deletedAt !== task.deletedAt ||
                    prev.status !== task.status ||
                    prev.title !== task.title ||
                    prev.description !== task.description ||
                    prev.location !== task.location ||
                    prev.timeEstimate !== task.timeEstimate ||
                    prev.recurrence !== task.recurrence ||
                    prev.showFutureRecurrence !== task.showFutureRecurrence
                ) {
                    changedIds.push(task.id);
                }
            }

            for (const id of previousTaskMap.keys()) {
                if (!currentMap.has(id)) {
                    changedIds.push(id);
                }
            }

            previousTaskMap = currentMap;

            if (changedIds.length > 0) {
                scheduleDesktopCalendarPushSyncDebounced(changedIds);
            }
        }
    );

    return stopDesktopCalendarPushSync;
};

export const stopDesktopCalendarPushSync = (): void => {
    unsubscribeStore?.();
    unsubscribeStore = null;
    calendarPushScheduler.cancelPending();
};

export const __desktopCalendarPushSyncTestUtils = {
    resetForTests() {
        stopDesktopCalendarPushSync();
        calendarPushScheduler.reset();
        dependencies = { ...defaultDependencies };
    },
    setDependenciesForTests(overrides: Partial<DesktopCalendarPushDependencies>) {
        dependencies = {
            ...dependencies,
            ...overrides,
        };
    },
};

export const enableDesktopCalendarPush = async (): Promise<boolean> => {
    if (!isTauriRuntime()) return false;
    const permission = await dependencies.getPermissionStatus();
    if (permission !== 'granted') return false;
    const selectedTargetId = await dependencies.getTargetCalendarId();
    if (!selectedTargetId) {
        const managed = await ensureDesktopMindwtrCalendar();
        if (!managed) return false;
    }
    await dependencies.setPushEnabled(true);
    startDesktopCalendarPushSync();
    try {
        await runFullDesktopCalendarPushSync();
        return true;
    } catch (error) {
        stopDesktopCalendarPushSync();
        await dependencies.setPushEnabled(false);
        throw error;
    }
};
