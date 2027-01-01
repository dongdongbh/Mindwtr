import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NotificationSettings, Task } from '@mindwtr/core';

import { buildReminderSchedule, getNextScheduledAt, useTaskStore } from '@mindwtr/core';

const runtimeMock = vi.hoisted(() => ({
    isTauriRuntime: vi.fn(() => false),
    isFlatpakRuntime: vi.fn(() => false),
    isLinuxRuntime: vi.fn(() => false),
    isWindowsRuntime: vi.fn(() => false),
    isMacRuntime: vi.fn(() => false),
}));
const pluginMock = vi.hoisted(() => ({
    sendNotification: vi.fn(),
    isPermissionGranted: vi.fn(async () => true),
    requestPermission: vi.fn(async () => 'granted'),
}));
type LogCall = (
    message: string,
    context?: { scope?: string; extra?: Record<string, unknown> },
) => Promise<string | null>;
const logMock = vi.hoisted(() => ({
    logInfo: vi.fn<LogCall>(async () => null),
    logWarn: vi.fn<LogCall>(async () => null),
}));

vi.mock('./runtime', async (importOriginal) => ({
    ...(await importOriginal<typeof import('./runtime')>()),
    ...runtimeMock,
}));
vi.mock('@tauri-apps/plugin-notification', () => pluginMock);
vi.mock('./app-log', () => logMock);

import { setNativeInvokeTransport } from './tauri-invoke';
import { resetAppLockStoreForTests } from './app-lock';
import {
    buildDesktopTaskNotificationBody,
    resolveDesktopReminderGates,
    resolveDueRepeatToFire,
    resolvePollCatchUpMs,
    sendDesktopImmediateNotification,
    showRemindersMissedWhileClosed,
    startDesktopNotifications,
    stopDesktopNotifications,
} from './notification-service';

beforeEach(() => localStorage.clear());

const baseTask: Task = {
    id: 'task-1',
    title: 'Prepare report',
    status: 'next',
    tags: [],
    contexts: [],
    createdAt: '2026-05-23T00:00:00.000Z',
    updatedAt: '2026-05-23T00:00:00.000Z',
};

const translations = {
    'settings.startDateNotifications': 'Start date reminders',
    'settings.dueDateNotifications': 'Due date reminders',
    'settings.reviewAtNotifications': 'Review date reminders',
    'settings.notifications': 'Notifications',
};

describe('desktop advance reminders', () => {
    const initial = useTaskStore.getState();
    const tick = new Date('2026-06-17T09:00:00Z');
    const advanceTask: Task = { ...baseTask, dueDate: '2026-06-17T10:01:00Z', dueReminderLeadMinutes: 60 };
    let delivered: ReturnType<typeof vi.fn<(...args: unknown[]) => void>>;

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(tick);
        delivered = vi.fn();
        vi.stubGlobal('Notification', Object.assign(function (...args: unknown[]) { delivered(...args); }, { permission: 'granted' }));
        useTaskStore.setState({ _allTasks: [advanceTask], _allProjects: [], settings: { notificationsEnabled: true } });
    });
    afterEach(() => {
        stopDesktopNotifications();
        useTaskStore.setState(initial, true);
        vi.clearAllMocks();
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    it('waits until the fire time, sends once, and retains the original due alert', async () => {
        await startDesktopNotifications();
        await vi.advanceTimersByTimeAsync(45_000);
        expect(delivered).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(15_000);
        expect(delivered).toHaveBeenCalledTimes(1);
        expect(delivered.mock.calls[0][1]).toMatchObject({ tag: 'mindwtr-reminder:task:task-1' });
        expect(logMock.logInfo).toHaveBeenCalledWith('Advance reminder delivered', expect.objectContaining({
            extra: { releaseCheck: 'v1.3.8/due-advance-reminder', outcome: 'delivered' },
        }));
        await vi.advanceTimersByTimeAsync(60_000);
        expect(delivered).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(60 * 60_000);
        expect(delivered).toHaveBeenCalledTimes(2);
    });

    it('does not catch up a prealert that was already past when configured', async () => {
        useTaskStore.setState({ _allTasks: [{ ...advanceTask, dueReminderLeadMinutes: 0 }] });
        await startDesktopNotifications();
        await vi.advanceTimersByTimeAsync(65_000);
        useTaskStore.setState({ _allTasks: [advanceTask], lastDataChangeAt: Date.now() });
        await vi.advanceTimersByTimeAsync(15_000);
        expect(delivered).not.toHaveBeenCalled();
    });

    it('discards a changed deadline and admits the new future occurrence independently', async () => {
        await startDesktopNotifications();
        await vi.advanceTimersByTimeAsync(30_000);
        useTaskStore.setState({ _allTasks: [{ ...advanceTask, dueDate: '2026-06-17T10:02:00Z' }], lastDataChangeAt: Date.now() });
        await vi.advanceTimersByTimeAsync(45_000);
        expect(delivered).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(45_000);
        expect(delivered).toHaveBeenCalledTimes(1);
    });
});

describe('desktop start advance reminders', () => {
    const initial = useTaskStore.getState();
    const tick = new Date('2026-06-17T09:00:00Z');
    const advanceTask: Task = { ...baseTask, startTime: '2026-06-17T10:01:00Z', startReminderLeadMinutes: 60 };
    let delivered: ReturnType<typeof vi.fn<(...args: unknown[]) => void>>;

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(tick);
        delivered = vi.fn();
        vi.stubGlobal('Notification', Object.assign(function (...args: unknown[]) { delivered(...args); }, { permission: 'granted' }));
        useTaskStore.setState({ _allTasks: [advanceTask], _allProjects: [], settings: { notificationsEnabled: true } });
    });
    afterEach(() => {
        stopDesktopNotifications();
        useTaskStore.setState(initial, true);
        vi.clearAllMocks();
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    it('waits until the fire time, sends once, and retains the original start alert', async () => {
        await startDesktopNotifications();
        await vi.advanceTimersByTimeAsync(45_000);
        expect(delivered).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(15_000);
        expect(delivered).toHaveBeenCalledTimes(1);
        expect(delivered.mock.calls[0][1]).toMatchObject({ tag: 'mindwtr-reminder:task:task-1' });
        expect(logMock.logInfo).toHaveBeenCalledWith('Advance reminder delivered', expect.objectContaining({
            extra: { releaseCheck: 'v1.3.8/start-advance-reminder', outcome: 'delivered' },
        }));
        await vi.advanceTimersByTimeAsync(60_000);
        expect(delivered).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(60 * 60_000);
        expect(delivered).toHaveBeenCalledTimes(2);
    });

    it('does not catch up a prealert that was already past when configured', async () => {
        useTaskStore.setState({ _allTasks: [{ ...advanceTask, startReminderLeadMinutes: 0 }] });
        await startDesktopNotifications();
        await vi.advanceTimersByTimeAsync(65_000);
        useTaskStore.setState({ _allTasks: [advanceTask], lastDataChangeAt: Date.now() });
        await vi.advanceTimersByTimeAsync(15_000);
        expect(delivered).not.toHaveBeenCalled();
    });

    it('discards a changed start and admits the new future occurrence independently', async () => {
        await startDesktopNotifications();
        await vi.advanceTimersByTimeAsync(30_000);
        useTaskStore.setState({ _allTasks: [{ ...advanceTask, startTime: '2026-06-17T10:02:00Z' }], lastDataChangeAt: Date.now() });
        await vi.advanceTimersByTimeAsync(45_000);
        expect(delivered).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(45_000);
        expect(delivered).toHaveBeenCalledTimes(1);
    });
});

describe('desktop date-only reminders', () => {
    const initial = useTaskStore.getState();
    const tick = new Date(2026, 5, 17, 9, 0);
    let delivered: ReturnType<typeof vi.fn<(...args: unknown[]) => void>>;

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(tick);
        delivered = vi.fn();
        vi.stubGlobal('Notification', Object.assign(function (...args: unknown[]) { delivered(...args); }, { permission: 'granted' }));
        useTaskStore.setState({ _allTasks: [{ ...baseTask, dueDate: '2026-06-17' }], _allProjects: [],
            settings: { notificationsEnabled: true, dateOnlyDueReminderTime: '09:01' } });
    });
    afterEach(() => {
        stopDesktopNotifications();
        useTaskStore.setState(initial, true);
        vi.clearAllMocks();
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    it.each(['start', 'due'] as const)('delivers %s at the configured clock once with a release receipt', async (kind) => {
        useTaskStore.setState({ _allTasks: [{ ...baseTask, [kind === 'start' ? 'startTime' : 'dueDate']: '2026-06-17' }],
            settings: { notificationsEnabled: true, dateOnlyStartReminderTime: '09:01', dateOnlyDueReminderTime: '09:01' } });
        await startDesktopNotifications();
        await vi.advanceTimersByTimeAsync(45_000);
        expect(delivered).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(15_000);
        expect(delivered).toHaveBeenCalledTimes(1);
        expect(logMock.logInfo).toHaveBeenCalledWith('Date-only reminder delivered', expect.objectContaining({
            extra: { releaseCheck: 'v1.3.9/date-only-reminders', outcome: 'delivered' },
        }));
        await vi.advanceTimersByTimeAsync(60_000);
        expect(delivered).toHaveBeenCalledTimes(1);
    });

    it.each(['start', 'due'] as const)('uses the %s clock for an advance and retains its base reminder', async (kind) => {
        useTaskStore.setState({ _allTasks: [{ ...baseTask,
            [kind === 'start' ? 'startTime' : 'dueDate']: '2026-06-17',
            [kind === 'start' ? 'startReminderLeadMinutes' : 'dueReminderLeadMinutes']: 60 }],
            settings: { notificationsEnabled: true, dateOnlyStartReminderTime: '10:01', dateOnlyDueReminderTime: '10:01' } });
        await startDesktopNotifications();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(delivered).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(60 * 60_000);
        expect(delivered).toHaveBeenCalledTimes(2);
    });

    it.each(['', '09:02'])('skips a past clock introduced from %s and still admits a later clock', async (previous) => {
        useTaskStore.setState({ settings: { notificationsEnabled: true, dateOnlyDueReminderTime: previous } });
        await startDesktopNotifications();
        await vi.advanceTimersByTimeAsync(5_000);
        useTaskStore.setState({ settings: { notificationsEnabled: true, dateOnlyDueReminderTime: '09:00' } });
        await vi.advanceTimersByTimeAsync(15_000);
        expect(delivered).not.toHaveBeenCalled();
        useTaskStore.setState({ settings: { notificationsEnabled: true, dateOnlyDueReminderTime: '09:01' } });
        await vi.advanceTimersByTimeAsync(40_000);
        expect(delivered).toHaveBeenCalledTimes(1);
    });

    it.each(['start', 'due'] as const)('keeps %s sleep catch-up when the other clock changes', async (kind) => {
        useTaskStore.setState({ _allTasks: [{ ...baseTask, [kind === 'start' ? 'startTime' : 'dueDate']: '2026-06-17' }],
            settings: { notificationsEnabled: true, dateOnlyStartReminderTime: '09:01', dateOnlyDueReminderTime: '09:01' } });
        await startDesktopNotifications();
        vi.setSystemTime(new Date(tick.getTime() + 3 * 60_000));
        useTaskStore.setState({ settings: { notificationsEnabled: true,
            dateOnlyStartReminderTime: kind === 'start' ? '09:01' : '10:00',
            dateOnlyDueReminderTime: kind === 'due' ? '09:01' : '10:00' } });
        await vi.advanceTimersByTimeAsync(15_000);
        expect(delivered).toHaveBeenCalledTimes(1);
    });

    it('catches up an already active clock after sleep', async () => {
        await startDesktopNotifications();
        vi.setSystemTime(new Date(tick.getTime() + 3 * 60_000));
        await vi.advanceTimersByTimeAsync(15_000);
        expect(delivered).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(15_000);
        expect(delivered).toHaveBeenCalledTimes(1);
    });

    it('uses the effective due clock for repeats without catching up a newly enabled past repeat', async () => {
        useTaskStore.setState({ _allTasks: [{ ...baseTask, dueDate: '2026-06-17', repeatReminderMinutes: 10 }],
            settings: { notificationsEnabled: true } });
        await startDesktopNotifications();
        vi.setSystemTime(new Date(2026, 5, 17, 9, 20, 5));
        useTaskStore.setState({ settings: { notificationsEnabled: true, dateOnlyDueReminderTime: '09:00' } });
        await vi.advanceTimersByTimeAsync(15_000);
        expect(delivered).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        expect(delivered).toHaveBeenCalledTimes(1);
    });
});

describe('desktop reminders after a long pause', () => {
    const initial = useTaskStore.getState();
    const processTimeZone = process.env.TZ;
    const pausedAt = new Date('2026-06-17T09:00:00Z');
    let delivered: ReturnType<typeof vi.fn<(...args: unknown[]) => void>>;

    const minutesLater = (minutes: number) => new Date(pausedAt.getTime() + minutes * 60_000).toISOString();
    const taskDue = (id: string, minutes: number, extra: Partial<Task> = {}): Task =>
        ({ ...baseTask, id, title: id, dueDate: minutesLater(minutes), ...extra });
    const setTasks = (tasks: Task[], settings: NotificationSettings = {}) =>
        useTaskStore.setState({ _allTasks: tasks, _allProjects: [], settings: { notificationsEnabled: true, ...settings } });
    const resumeAfter = async (minutes: number) => {
        vi.setSystemTime(new Date(pausedAt.getTime() + minutes * 60_000));
        await vi.advanceTimersByTimeAsync(15_000);
    };
    const titles = () => delivered.mock.calls.map(([title]) => title);

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(pausedAt);
        delivered = vi.fn();
        vi.stubGlobal('Notification', Object.assign(function (...args: unknown[]) { delivered(...args); }, { permission: 'granted' }));
    });
    afterEach(() => {
        stopDesktopNotifications();
        resetAppLockStoreForTests();
        useTaskStore.setState(initial, true);
        if (processTimeZone === undefined) delete process.env.TZ;
        else process.env.TZ = processTimeZone;
        vi.clearAllMocks();
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    it.each([20, 120, 23 * 60])('shows a missed reminder once after a pause of %i minutes', async (minutes) => {
        setTasks([taskDue('Call Ana', 1)]);
        await startDesktopNotifications();
        await resumeAfter(minutes);
        expect(titles()).toEqual(['Call Ana']);
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        expect(delivered).toHaveBeenCalledTimes(1);
    });

    it.each(['startTime', 'dueDate'] as const)('shows a reminder of a date without a time (%s) when its clock passed during the night', async (field) => {
        vi.setSystemTime(new Date(2026, 5, 17, 20, 0));
        setTasks([{ ...baseTask, title: 'Date only', [field]: '2026-06-18' }], { dateOnlyStartReminderTime: '09:00', dateOnlyDueReminderTime: '09:00' });
        await startDesktopNotifications();
        vi.setSystemTime(new Date(2026, 5, 18, 10, 30));
        await vi.advanceTimersByTimeAsync(15_000);
        expect(titles()).toEqual(['Date only']);
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        expect(delivered).toHaveBeenCalledTimes(1);
    });

    it('leaves out a reminder that came due more than 24 hours ago', async () => {
        setTasks([taskDue('Old', 1), taskDue('Recent', 20 * 60)]);
        await startDesktopNotifications();
        await resumeAfter(30 * 60);
        expect(titles()).toEqual(['Recent']);
    });

    it.each([
        { count: 4, combined: '1 more reminder came due' },
        { count: 6, combined: '3 more reminders came due' },
    ])('shows the 3 newest of $count reminders and counts the others in one', async ({ count, combined }) => {
        setTasks(Array.from({ length: count }, (_, index) => taskDue(`Task ${index + 1}`, (index + 1) * 10)));
        await startDesktopNotifications();
        await resumeAfter(120);
        expect(titles()).toEqual([combined, `Task ${count - 2}`, `Task ${count - 1}`, `Task ${count}`]);
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        expect(delivered).toHaveBeenCalledTimes(4);
        expect(logMock.logInfo).toHaveBeenCalledWith('Reminders checked after a pause', {
            scope: 'notification',
            force: true,
            extra: { releaseCheck: 'v1.4.2/late-reminders', shown: '3', combined: String(count - 3), pauseMinutes: '120', afterStart: 'false' },
        });
    });

    it('shows only the newest missed reminder of a task that starts, repeats and comes due', async () => {
        setTasks([taskDue('Report', 30, { startTime: minutesLater(5), repeatReminderMinutes: 10, dueReminderLeadMinutes: 15 })]);
        await startDesktopNotifications();
        await resumeAfter(55);
        expect(delivered).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(5 * 60_000);
        expect(delivered).toHaveBeenCalledTimes(2);
    });

    it('shows an advance reminder only while the task is not due yet', async () => {
        setTasks([taskDue('Not due yet', 90, { dueReminderLeadMinutes: 60 })]);
        await startDesktopNotifications();
        await resumeAfter(45);
        expect(delivered.mock.calls.map(([, options]) => (options as NotificationOptions).body)).toEqual(['Advance reminder']);
    });

    it('shows a task that has only an advance reminder as due when its due time passed', async () => {
        setTasks([taskDue('Only one', 40, { dueReminderLeadMinutes: 30, reminderPolicy: 'due' })]);
        await startDesktopNotifications();
        await resumeAfter(60);
        expect(delivered).toHaveBeenCalledTimes(1);
        expect((delivered.mock.calls[0][1] as NotificationOptions).body).toBe('Due date reminders');
    });

    it('shows nothing for a task that was completed, deleted or moved during the pause', async () => {
        setTasks([taskDue('Done', 5), taskDue('Deleted', 6), taskDue('Moved', 7)]);
        await startDesktopNotifications();
        vi.setSystemTime(new Date(minutesLater(60)));
        setTasks([
            taskDue('Done', 5, { status: 'done' }),
            taskDue('Deleted', 6, { deletedAt: minutesLater(10) }),
            taskDue('Moved', 600),
        ]);
        await vi.advanceTimersByTimeAsync(15_000);
        expect(delivered).not.toHaveBeenCalled();
    });

    it('shows no reminder again when the clock was set back during the pause', async () => {
        setTasks([taskDue('Report', 10, { startTime: minutesLater(1), repeatReminderMinutes: 5 })]);
        await startDesktopNotifications();
        await vi.advanceTimersByTimeAsync(17 * 60_000);
        expect(delivered).toHaveBeenCalledTimes(3);
        await resumeAfter(0);
        await vi.advanceTimersByTimeAsync(16 * 60_000);
        expect(delivered).toHaveBeenCalledTimes(3);
    });

    it('shows a local reminder time only once when the time zone moves west during the pause', async () => {
        process.env.TZ = 'America/New_York';
        setTasks([{ ...baseTask, dueDate: '2026-06-17T05:01', repeatReminderMinutes: 5 }]);
        await startDesktopNotifications();
        await vi.advanceTimersByTimeAsync(7 * 60_000);
        expect(delivered).toHaveBeenCalledTimes(2);
        process.env.TZ = 'America/Los_Angeles';
        await resumeAfter(3 * 60 - 1);
        await vi.advanceTimersByTimeAsync(8 * 60_000);
        expect(delivered).toHaveBeenCalledTimes(2);
    });

    describe('while the app was closed', () => {
        const openApp = async () => {
            await startDesktopNotifications();
            await showRemindersMissedWhileClosed();
            await vi.advanceTimersByTimeAsync(0);
        };
        const reopenAfter = async (minutes: number) => {
            stopDesktopNotifications();
            delivered.mockClear();
            vi.setSystemTime(new Date(pausedAt.getTime() + minutes * 60_000));
            await openApp();
        };
        it.each([3, 20, 23 * 60])('shows a missed reminder once when the app opens after %i minutes', async (minutes) => {
            setTasks([taskDue('Call Ana', 1)]);
            await openApp();
            await reopenAfter(minutes);
            expect(titles()).toEqual(['Call Ana']);
            await vi.advanceTimersByTimeAsync(10 * 60_000);
            expect(delivered).toHaveBeenCalledTimes(1);
            await reopenAfter(minutes + 30);
            expect(delivered).not.toHaveBeenCalled();
        });

        it('shows nothing at the very first start', async () => {
            setTasks([taskDue('Before', -30)]);
            await openApp();
            expect(delivered).not.toHaveBeenCalled();
        });

        it('leaves out a reminder that came due more than 24 hours ago', async () => {
            setTasks([taskDue('Old', 1), taskDue('Recent', 20 * 60)]);
            await openApp();
            await reopenAfter(30 * 60);
            expect(titles()).toEqual(['Recent']);
        });

        it('shows the 3 newest reminders and counts the others', async () => {
            setTasks(Array.from({ length: 5 }, (_, index) => taskDue(`Task ${index + 1}`, (index + 1) * 10)));
            await openApp();
            await reopenAfter(120);
            expect(titles()).toEqual(['2 more reminders came due', 'Task 3', 'Task 4', 'Task 5']);
            expect(logMock.logInfo).toHaveBeenCalledWith('Reminders checked after a pause', expect.objectContaining({
                extra: { releaseCheck: 'v1.4.2/late-reminders', shown: '3', combined: '2', pauseMinutes: '120', afterStart: 'true' },
            }));
        });

        it.each(['startTime', 'dueDate'] as const)('shows a date without a time (%s) whose clock passed before the start', async (field) => {
            const clocks = { dateOnlyStartReminderTime: '09:00', dateOnlyDueReminderTime: '09:00' };
            vi.setSystemTime(new Date(2026, 5, 17, 20, 0));
            setTasks([{ ...baseTask, title: 'Date only', [field]: '2026-06-18' }], clocks);
            await openApp();
            stopDesktopNotifications();
            vi.setSystemTime(new Date(2026, 5, 18, 10, 30));
            await openApp();
            expect(titles()).toEqual(['Date only']);
        });

        it('does not use a date-only clock that was set on another device while the app was closed', async () => {
            vi.setSystemTime(new Date(2026, 5, 17, 20, 0));
            const task = { ...baseTask, dueDate: '2026-06-18' };
            setTasks([task]);
            await openApp();
            stopDesktopNotifications();
            vi.setSystemTime(new Date(2026, 5, 18, 10, 30));
            setTasks([task], { dateOnlyDueReminderTime: '09:00' });
            await openApp();
            expect(delivered).not.toHaveBeenCalled();
        });

        it('shows an advance reminder that passed before the start', async () => {
            setTasks([taskDue('Trip', 90, { dueReminderLeadMinutes: 60 })]);
            await openApp();
            await reopenAfter(45);
            expect(titles()).toEqual(['Trip']);
        });

        it('waits for the call after the first sync, and forgets nothing when the app closes before it', async () => {
            setTasks([taskDue('Call Ana', 1), taskDue('Done on the phone', 2)]);
            await openApp();
            stopDesktopNotifications();
            vi.setSystemTime(new Date(minutesLater(30)));
            await startDesktopNotifications();
            await vi.advanceTimersByTimeAsync(2 * 60_000);
            expect(delivered).not.toHaveBeenCalled();
            stopDesktopNotifications();
            await startDesktopNotifications();
            setTasks([taskDue('Call Ana', 1), taskDue('Done on the phone', 2, { status: 'done' })]);
            await showRemindersMissedWhileClosed();
            await vi.advanceTimersByTimeAsync(0);
            expect(titles()).toEqual(['Call Ana']);
        });

        it('still shows it when the service stops and starts again during its start', async () => {
            setTasks([taskDue('Call Ana', 1)]);
            await openApp();
            stopDesktopNotifications();
            vi.setSystemTime(new Date(minutesLater(20)));
            void startDesktopNotifications();
            stopDesktopNotifications();
            await openApp();
            expect(titles()).toEqual(['Call Ana']);
        });

        it('checks nothing after a stop during the start', async () => {
            setTasks([taskDue('Call Ana', 1)]);
            const starting = startDesktopNotifications();
            stopDesktopNotifications();
            await starting;
            await vi.advanceTimersByTimeAsync(5 * 60_000);
            expect(delivered).not.toHaveBeenCalled();
        });

        it('does not repeat a reminder that showed seconds early just before the app closed', async () => {
            setTasks([{ ...taskDue('Call Ana', 1), dueDate: new Date(pausedAt.getTime() + 70_000).toISOString() }]);
            await openApp();
            await vi.advanceTimersByTimeAsync(60_000);
            expect(delivered).toHaveBeenCalledTimes(1);
            await reopenAfter(20);
            expect(delivered).not.toHaveBeenCalled();
        });

        it('does not repeat a reminder that showed during the wait for the first sync', async () => {
            setTasks([taskDue('Missed', 10), taskDue('Live', 61)]);
            await openApp();
            stopDesktopNotifications();
            vi.setSystemTime(new Date(minutesLater(60)));
            await startDesktopNotifications();
            await vi.advanceTimersByTimeAsync(90_000);
            expect(titles()).toEqual(['Live']);
            await reopenAfter(70);
            expect(titles()).toEqual(['Missed']);
        });

        it('does not repeat a reminder when the app opens again seconds later', async () => {
            setTasks([taskDue('Call Ana', 1)]);
            await openApp();
            await vi.advanceTimersByTimeAsync(62_000);
            expect(titles()).toEqual(['Call Ana']);
            await reopenAfter(67 / 60);
            expect(delivered).not.toHaveBeenCalled();
        });

        it('does not lose an advance reminder of the same minute as a reminder that showed seconds early', async () => {
            const start = { ...taskDue('Advance', 0), dueDate: new Date(pausedAt.getTime() + 70_000 + 60 * 60_000).toISOString(), dueReminderLeadMinutes: 60 };
            setTasks([{ ...taskDue('Timed', 0), dueDate: new Date(pausedAt.getTime() + 70_000).toISOString() }, start]);
            await openApp();
            await vi.advanceTimersByTimeAsync(62_000);
            expect(titles()).toEqual(['Timed']);
            await reopenAfter(10);
            expect(titles()).toEqual(['Advance']);
        });

        it('shows no advance reminder whose time had passed before the task was made on another device', async () => {
            setTasks([]);
            await openApp();
            stopDesktopNotifications();
            vi.setSystemTime(new Date(minutesLater(70)));
            setTasks([taskDue('New', 90, { dueReminderLeadMinutes: 60, createdAt: minutesLater(60) })]);
            await openApp();
            expect(delivered).not.toHaveBeenCalled();
        });

        it('shows date-only reminders again after a wrong clock is set right', async () => {
            setTasks([{ ...baseTask, title: 'Date only', dueDate: '2026-06-18' }], { dateOnlyDueReminderTime: '09:00' });
            for (const clock of [new Date(2030, 0, 1), new Date(2026, 5, 17, 20, 0), new Date(2026, 5, 18, 8, 58)]) {
                stopDesktopNotifications();
                vi.setSystemTime(clock);
                await openApp();
                await vi.advanceTimersByTimeAsync(5 * 60_000);
            }
            expect(titles()).toEqual(['Date only']);
        });

        it('does not repeat a date-only reminder after a flight to the west', async () => {
            process.env.TZ = 'Europe/Paris';
            vi.setSystemTime(new Date('2026-06-17T18:00:00Z'));
            setTasks([{ ...baseTask, title: 'Date only', dueDate: '2026-06-18' }], { dateOnlyDueReminderTime: '09:00' });
            await openApp();
            await vi.advanceTimersByTimeAsync(15 * 60 * 60_000);
            expect(titles()).toEqual(['Date only']);
            stopDesktopNotifications();
            process.env.TZ = 'America/New_York';
            vi.setSystemTime(new Date('2026-06-18T15:00:00Z'));
            await openApp();
            expect(delivered).toHaveBeenCalledTimes(1);
        });

        it('does not repeat the Weekly Review reminder the next day', async () => {
            vi.setSystemTime(new Date(2026, 5, 17, 17, 30, 40));
            setTasks([], { weeklyReviewEnabled: true, weeklyReviewDay: 3, weeklyReviewTime: '18:00' });
            await openApp();
            await vi.advanceTimersByTimeAsync(29 * 60_000 + 40_000);
            expect(titles()).toEqual(['Weekly review']);
            stopDesktopNotifications();
            vi.setSystemTime(new Date(2026, 5, 18, 10, 0));
            await openApp();
            expect(delivered).toHaveBeenCalledTimes(1);
        });

        it('shows a reminder at its real time after a clock that ran a day ahead is set right', async () => {
            const dayAndMinutes = (minutes: number) => new Date(minutesLater(24 * 60 + minutes));
            setTasks([taskDue('Call Ana', 24 * 60 + 5)]);
            vi.setSystemTime(dayAndMinutes(0));
            await openApp();
            await vi.advanceTimersByTimeAsync(10 * 60_000);
            expect(titles()).toEqual(['Call Ana']);
            await reopenAfter(11);
            expect(delivered).not.toHaveBeenCalled();
            stopDesktopNotifications();
            vi.setSystemTime(dayAndMinutes(0));
            await openApp();
            await vi.advanceTimersByTimeAsync(10 * 60_000);
            expect(titles()).toEqual(['Call Ana']);
        });

        it('shows the Weekly Review reminder after a restart when the system refused it before', async () => {
            setTasks([], { weeklyReviewEnabled: true, weeklyReviewDay: 3, weeklyReviewTime: '18:00' });
            vi.stubGlobal('Notification', Object.assign(function () {}, { permission: 'denied' }));
            vi.setSystemTime(new Date(2026, 5, 17, 18, 5));
            await openApp();
            await vi.advanceTimersByTimeAsync(60_000);
            stopDesktopNotifications();
            vi.stubGlobal('Notification', Object.assign(function (...args: unknown[]) { delivered(...args); }, { permission: 'granted' }));
            vi.setSystemTime(new Date(2026, 5, 17, 18, 30));
            await openApp();
            expect(titles()).toEqual(['Weekly review']);
        });

        const refuse = () => {
            const tries = vi.fn();
            vi.stubGlobal('Notification', Object.assign(function () { tries(); throw new Error('refused'); }, { permission: 'granted' }));
            return tries;
        };
        const allow = () => vi.stubGlobal('Notification', Object.assign(function (...args: unknown[]) { delivered(...args); }, { permission: 'granted' }));

        it('shows a missed reminder after a restart when the system refused it before', async () => {
            setTasks([taskDue('Call Ana', 1), taskDue('Shown', 30)]);
            await openApp();
            refuse();
            await reopenAfter(20);
            await vi.advanceTimersByTimeAsync(5 * 60_000);
            allow();
            await vi.advanceTimersByTimeAsync(6 * 60_000);
            expect(titles()).toEqual(['Shown']);
            await reopenAfter(40);
            expect(titles()).toEqual(['Call Ana']);
            await reopenAfter(50);
            expect(delivered).not.toHaveBeenCalled();
            expect(logMock.logInfo.mock.calls.filter(([message]) => message === 'Reminders refused by the system').map(([, context]) => context?.extra)).toEqual([
                { releaseCheck: 'v1.4.2/refused-reminder', outcome: 'refused', count: '1' },
            ]);
        });

        it('shows a reminder that the system refused as soon as it accepts one, without a restart', async () => {
            const advance = { ...taskDue('Advance', 60), dueReminderLeadMinutes: 59 };
            setTasks([taskDue('Call Ana', 1), advance, taskDue('Late', 2), taskDue('Later', 3), taskDue('Latest', 4)]);
            await openApp();
            refuse();
            await reopenAfter(20);
            await vi.advanceTimersByTimeAsync(20_000);
            allow();
            await vi.advanceTimersByTimeAsync(15_000);
            expect(titles()).toEqual(['2 more reminders came due', 'Late', 'Later', 'Latest']);
            await vi.advanceTimersByTimeAsync(10 * 60_000);
            expect(delivered).toHaveBeenCalledTimes(4);
            expect(logMock.logInfo).toHaveBeenCalledWith('Reminders refused by the system', expect.objectContaining({
                extra: { releaseCheck: 'v1.4.2/refused-reminder', outcome: 'shown-later', count: '2' },
            }));
        });

        it('tries a refused reminder 4 times and then waits for the next start', async () => {
            setTasks([taskDue('Call Ana', 1)]);
            await openApp();
            const tries = refuse();
            await vi.advanceTimersByTimeAsync(30 * 60_000);
            expect(tries).toHaveBeenCalledTimes(4);
        });

        it('tries 4 times and then waits for the next start when notifications are switched off for Mindwtr', async () => {
            setTasks([taskDue('Call Ana', 1)]);
            await openApp();
            const show = vi.fn();
            const askPermission = vi.fn(() => 'denied');
            vi.stubGlobal('Notification', Object.defineProperty(show, 'permission', { get: askPermission }));
            await vi.advanceTimersByTimeAsync(30 * 60_000);
            expect(askPermission).toHaveBeenCalledTimes(4);
            expect(show).not.toHaveBeenCalled();
            await reopenAfter(60);
            await vi.advanceTimersByTimeAsync(30 * 60_000);
            expect(logMock.logInfo.mock.calls.filter(([message]) => message === 'Desktop reminder fired')).toHaveLength(8);
        });

        it('still shows a missed reminder when the stored list of shown reminders is damaged', async () => {
            for (const shown of ['x', 5, null, [1, null, ['a'], [{}, 'b']]]) {
                delivered.mockClear();
                setTasks([taskDue('Call Ana', 1)]);
                localStorage.setItem('mindwtr:reminders:last-check:v1', JSON.stringify({ at: pausedAt.getTime(), dateOnly: {}, shown }));
                await reopenAfter(20);
                expect(titles()).toEqual(['Call Ana']);
            }
        });

        it('shows nothing from a stored time that is damaged or in the future', async () => {
            setTasks([taskDue('Call Ana', 1)]);
            for (const stored of ['{', '{"at":"soon"}', JSON.stringify({ at: pausedAt.getTime() + 24 * 60 * 60_000, dateOnly: {} })]) {
                localStorage.setItem('mindwtr:reminders:last-check:v1', stored);
                await reopenAfter(20);
                expect(delivered).not.toHaveBeenCalled();
            }
        });
    });

    it('names no task and no count while the app is locked', async () => {
        resetAppLockStoreForTests({ enabled: true, locked: true });
        setTasks(Array.from({ length: 5 }, (_, index) => taskDue(`Task ${index + 1}`, (index + 1) * 10)));
        await startDesktopNotifications();
        await resumeAfter(120);
        expect(titles()).toEqual(Array(4).fill('Mindwtr reminder'));
        expect(delivered.mock.calls.every(([, options]) => (options as NotificationOptions).body === undefined)).toBe(true);
    });

    it('sends the Weekly Review reminder when its evening passed during the pause', async () => {
        const evening = new Date(2026, 5, 21, 17, 0);
        vi.setSystemTime(evening);
        setTasks([], { weeklyReviewEnabled: true, weeklyReviewDay: 0, weeklyReviewTime: '18:00' });
        await startDesktopNotifications();
        expect(delivered).not.toHaveBeenCalled();
        vi.setSystemTime(new Date(2026, 5, 22, 8, 0));
        await vi.advanceTimersByTimeAsync(60_000);
        expect(titles()).toEqual(['Weekly review']);
    });
});

describe('desktop notification service', () => {
    it('includes the reminder type before the task description', () => {
        const task: Task = {
            ...baseTask,
            dueDate: '2026-05-23T17:00:00.000Z',
            description: '**Bring** notes',
        };

        expect(buildDesktopTaskNotificationBody(
            task,
            'due',
            translations,
        )).toBe('Due date reminders\nBring notes');
    });

    it('still shows the reminder type when the task has no description', () => {
        const task: Task = {
            ...baseTask,
            startTime: '2026-05-23T09:00:00.000Z',
        };

        expect(buildDesktopTaskNotificationBody(
            task,
            'start',
            translations,
        )).toBe('Start date reminders');
    });
});

describe('resolveDueRepeatToFire', () => {
    const repeatTask: Task = {
        ...baseTask,
        status: 'next',
        dueDate: '2026-06-17T09:00:00.000Z',
        repeatReminderMinutes: 10,
    };
    const opts = { includeDueDate: true };

    it('uses the inherited default for due repeats and keeps explicit Send authoritative', () => {
        const now = new Date('2026-06-17T09:20:05.000Z');
        const task = { ...repeatTask, reminderPolicy: 'inherit' as const };
        expect(resolveDueRepeatToFire(task, now, { ...opts, taskReminderDefault: 'skip' })).toBeNull();
        expect(resolveDueRepeatToFire(task, now, { ...opts, taskReminderDefault: 'send' })).toMatchObject({ repeatIndex: 2 });
        expect(resolveDueRepeatToFire({ ...task, reminderPolicy: 'send' }, now, { ...opts, taskReminderDefault: 'skip' })).toMatchObject({ repeatIndex: 2 });
    });

    it('fires the occurrence just reached, within one poll window', () => {

        const now = new Date('2026-06-17T09:20:05.000Z');
        expect(resolveDueRepeatToFire(repeatTask, now, opts)).toMatchObject({
            dedupeKey: '2026-06-17T09:00:00.000Z#2',
            repeatIndex: 2,
            scheduledAt: new Date('2026-06-17T09:20:00.000Z'),
        });
    });

    it('invalidates dedup when the due time changes', () => {
        const moved = { ...repeatTask, dueDate: '2026-06-17T10:00:00.000Z' };
        const now = new Date('2026-06-17T10:20:05.000Z');

        expect(resolveDueRepeatToFire(moved, now, opts)).toMatchObject({
            dedupeKey: '2026-06-17T10:00:00.000Z#2',
            repeatIndex: 2,
            scheduledAt: new Date('2026-06-17T10:20:00.000Z'),
        });
    });

    it('returns null before the first repeat occurrence', () => {
        const now = new Date('2026-06-17T09:05:00.000Z');
        expect(resolveDueRepeatToFire(repeatTask, now, opts)).toBeNull();
    });

    it('skips an occurrence missed beyond the poll window (desktop was not polling)', () => {

        const now = new Date('2026-06-17T09:10:30.000Z');
        expect(resolveDueRepeatToFire(repeatTask, now, opts)).toBeNull();
    });

    it('fires an occurrence missed inside a widened poll window (throttled tab)', () => {


        const now = new Date('2026-06-17T09:10:30.000Z');
        expect(resolveDueRepeatToFire(repeatTask, now, { ...opts, catchUpMs: 60_000 })).toMatchObject({
            dedupeKey: '2026-06-17T09:00:00.000Z#1',
            repeatIndex: 1,
            scheduledAt: new Date('2026-06-17T09:10:00.000Z'),
        });
    });

    it('returns null when due-date notifications are disabled', () => {
        const now = new Date('2026-06-17T09:20:05.000Z');
        expect(resolveDueRepeatToFire(repeatTask, now, { includeDueDate: false })).toBeNull();
    });

    it('never fires repeat reminders for a task that suppresses Mindwtr reminders (#885)', () => {
        const suppressed = { ...repeatTask, suppressMindwtrReminders: true };
        const now = new Date('2026-06-17T09:20:05.000Z');
        expect(resolveDueRepeatToFire(suppressed, now, opts)).toBeNull();
    });
});


describe('resolvePollCatchUpMs', () => {
    const nowMs = new Date('2026-06-17T09:20:00.000Z').getTime();

    it('uses one poll window on the first check, so reminders reached before the app opened stay skipped', () => {
        expect(resolvePollCatchUpMs(nowMs, null)).toBe(15_000);
    });

    it('covers the whole gap when a throttled tab polled a minute ago', () => {
        expect(resolvePollCatchUpMs(nowMs, nowMs - 60_000)).toBe(60_000);
    });

    it('covers a pause of hours, at most 24', () => {
        expect(resolvePollCatchUpMs(nowMs, nowMs - 3 * 60 * 60_000)).toBe(3 * 60 * 60_000);
        expect(resolvePollCatchUpMs(nowMs, nowMs - 30 * 60 * 60_000)).toBe(24 * 60 * 60_000);
    });

    it('never narrows the normal window when a data change triggers an early check', () => {
        expect(resolvePollCatchUpMs(nowMs, nowMs - 2_000)).toBe(15_000);
    });
});


describe('desktop next-reminder scheduling honors suppressMindwtrReminders', () => {
    const allOn = { includeStartTime: true, includeDueDate: true, includeReviewAt: true };
    const now = new Date('2026-06-17T08:00:00.000Z');

    it('schedules the next start/due reminder for a task that does not suppress reminders', () => {
        const task: Task = {
            ...baseTask,
            startTime: '2026-06-17T09:00:00.000Z',
            dueDate: '2026-06-17T17:00:00.000Z',
        };
        expect(getNextScheduledAt(task, now, allOn)).toEqual(new Date('2026-06-17T09:00:00.000Z'));
    });

    it('drops start and due reminders when the task suppresses Mindwtr reminders', () => {
        const task: Task = {
            ...baseTask,
            startTime: '2026-06-17T09:00:00.000Z',
            dueDate: '2026-06-17T17:00:00.000Z',
            suppressMindwtrReminders: true,
        };
        expect(getNextScheduledAt(task, now, allOn)).toBeNull();
    });

    it('still fires review reminders even when start/due reminders are suppressed', () => {
        const task: Task = {
            ...baseTask,
            startTime: '2026-06-17T09:00:00.000Z',
            dueDate: '2026-06-17T17:00:00.000Z',
            reviewAt: '2026-06-17T10:00:00.000Z',
            suppressMindwtrReminders: true,
        };
        expect(getNextScheduledAt(task, now, allOn)).toEqual(new Date('2026-06-17T10:00:00.000Z'));
    });
});


describe('desktop/mobile reminder-kind parity', () => {
    const now = new Date('2026-07-30T12:00:00.000Z');

    const rows: Array<{ label: string; settings: NotificationSettings }> = [
        { label: 'all off', settings: { notificationsEnabled: false } },
        { label: 'notifications off, weekly review on', settings: { notificationsEnabled: false, weeklyReviewEnabled: true } },
        {
            label: 'notifications on, everything on',
            settings: {
                notificationsEnabled: true,
                weeklyReviewEnabled: true,
                dailyDigestMorningEnabled: true,
                dailyDigestEveningEnabled: true,
            },
        },
        { label: 'notifications off, morning digest on', settings: { notificationsEnabled: false, dailyDigestMorningEnabled: true } },
        { label: 'notifications off, evening digest on', settings: { notificationsEnabled: false, dailyDigestEveningEnabled: true } },
        { label: 'notifications on, weekly review explicitly off', settings: { notificationsEnabled: true, weeklyReviewEnabled: false } },
    ];

    it.each(rows)('desktop gates match mobile\'s schedule for: $label', ({ settings }) => {
        const desktop = resolveDesktopReminderGates(settings);
        const mobile = buildReminderSchedule({ settings, tasks: [], projects: [], now, translations: {} });

        expect(desktop.taskRemindersEnabled).toBe(mobile.diagnostics.taskRemindersEnabled);
        expect(desktop.weeklyReviewEnabled).toBe(mobile.diagnostics.weeklyReviewEnabled);
        expect(desktop.morningDigestEnabled).toBe(mobile.requests.some((request) => request.key === 'digest:morning'));
        expect(desktop.eveningDigestEnabled).toBe(mobile.requests.some((request) => request.key === 'digest:evening'));
    });

    it('keeps explicitly enabled digest notifications on when task reminders are off', () => {
        const gates = resolveDesktopReminderGates({
            notificationsEnabled: false,
            weeklyReviewEnabled: true,
            dailyDigestMorningEnabled: true,
            dailyDigestEveningEnabled: true,
        });
        expect(gates.weeklyReviewEnabled).toBe(true);
        expect(gates.taskRemindersEnabled).toBe(false);
        expect(gates.morningDigestEnabled).toBe(true);
        expect(gates.eveningDigestEnabled).toBe(true);
    });
});


describe('startDesktopNotifications sends the weekly review while notificationsEnabled is off (#reminder-window)', () => {
    const initialStoreState = useTaskStore.getState();

    afterEach(async () => {
        stopDesktopNotifications();
        useTaskStore.setState(initialStoreState, true);
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    it('constructs one notification for the weekly review slot', async () => {
        const fixedNow = new Date(2026, 6, 31, 18, 0, 0, 0);
        vi.useFakeTimers();
        vi.setSystemTime(fixedNow);

        useTaskStore.setState({
            tasks: [],
            projects: [],
            settings: {
                notificationsEnabled: false,
                weeklyReviewEnabled: true,
                weeklyReviewDay: fixedNow.getDay(),
                weeklyReviewTime: '18:00',
            },
        });

        const NotificationSpy = vi.fn() as any;
        NotificationSpy.permission = 'granted';
        vi.stubGlobal('Notification', NotificationSpy);

        await startDesktopNotifications();

        expect(NotificationSpy).toHaveBeenCalledTimes(1);
    });
});


describe('Linux native notification path (#1232)', () => {
    const initialStoreState = useTaskStore.getState();

    beforeEach(() => {
        runtimeMock.isTauriRuntime.mockReturnValue(true);
        runtimeMock.isFlatpakRuntime.mockReturnValue(false);
        runtimeMock.isLinuxRuntime.mockReturnValue(true);
        runtimeMock.isWindowsRuntime.mockReturnValue(false);
        runtimeMock.isMacRuntime.mockReturnValue(false);
        useTaskStore.setState({ settings: { notificationsEnabled: true } });
    });

    afterEach(() => {
        setNativeInvokeTransport(null);
        vi.clearAllMocks();
        runtimeMock.isTauriRuntime.mockReturnValue(false);
        runtimeMock.isFlatpakRuntime.mockReturnValue(false);
        runtimeMock.isLinuxRuntime.mockReturnValue(false);
        useTaskStore.setState(initialStoreState, true);
    });

    function captureInvokes(reject?: string) {
        const commands: string[] = [];
        setNativeInvokeTransport(async (command: string) => {
            commands.push(command);
            if (reject && command === reject) {
                throw new Error(`${command}: service_unavailable; private title must stay out`);
            }
            return undefined as never;
        });
        return commands;
    }

    it('awaits the direct D-Bus command for native Linux and skips the plugin', async () => {
        const commands = captureInvokes();

        await sendDesktopImmediateNotification('Prepare report', 'Due date reminders');

        expect(commands).toContain('send_linux_notification');
        expect(commands).not.toContain('send_flatpak_notification');
        expect(pluginMock.sendNotification).not.toHaveBeenCalled();
        expect(logMock.logInfo).toHaveBeenCalledWith(
            'Linux desktop notification submitted',
            expect.objectContaining({
                extra: {
                    backend: 'linux-dbus',
                    outcome: 'submitted',
                },
            }),
        );
    });

    it('preserves the portal command in Flatpak and skips direct D-Bus', async () => {
        runtimeMock.isFlatpakRuntime.mockReturnValue(true);
        const commands = captureInvokes();

        await sendDesktopImmediateNotification('Prepare report', 'Due date reminders');

        expect(commands).toContain('send_flatpak_notification');
        expect(commands).not.toContain('send_linux_notification');
        expect(pluginMock.sendNotification).not.toHaveBeenCalled();
        expect(logMock.logInfo).toHaveBeenCalledWith(
            'Linux desktop notification submitted',
            expect.objectContaining({
                extra: expect.objectContaining({ backend: 'linux-portal' }),
            }),
        );
    });

    it('does not fall back or log private native error text after direct delivery fails', async () => {
        const commands = captureInvokes('send_linux_notification');

        await sendDesktopImmediateNotification('Prepare report', 'Due date reminders');

        expect(commands).toContain('send_linux_notification');
        expect(pluginMock.sendNotification).not.toHaveBeenCalled();
        expect(logMock.logWarn).toHaveBeenCalledWith(
            'Linux desktop notification delivery failed',
            expect.objectContaining({
                extra: {
                    backend: 'linux-dbus',
                    outcome: 'failed',
                    errorType: 'service_unavailable',
                },
            }),
        );
        expect(JSON.stringify(logMock.logWarn.mock.calls)).not.toContain('private title');
    });

    it('does not fall back to the plugin when the Flatpak portal rejects delivery', async () => {
        runtimeMock.isFlatpakRuntime.mockReturnValue(true);
        const commands = captureInvokes('send_flatpak_notification');

        await sendDesktopImmediateNotification('Prepare report', 'Due date reminders');

        expect(commands).toContain('send_flatpak_notification');
        expect(pluginMock.sendNotification).not.toHaveBeenCalled();
        expect(logMock.logWarn).toHaveBeenCalledWith(
            'Linux desktop notification delivery failed',
            expect.objectContaining({
                extra: expect.objectContaining({
                    backend: 'linux-portal',
                    outcome: 'failed',
                }),
            }),
        );
    });
});


describe('Windows packaged notification path (#1146)', () => {
    const initialStoreState = useTaskStore.getState();

    beforeEach(() => {
        runtimeMock.isTauriRuntime.mockReturnValue(true);
        runtimeMock.isFlatpakRuntime.mockReturnValue(false);
        runtimeMock.isLinuxRuntime.mockReturnValue(false);
        runtimeMock.isWindowsRuntime.mockReturnValue(false);
        runtimeMock.isMacRuntime.mockReturnValue(false);
        useTaskStore.setState({ settings: { notificationsEnabled: true } });
    });

    afterEach(() => {
        setNativeInvokeTransport(null);
        vi.clearAllMocks();
        runtimeMock.isTauriRuntime.mockReturnValue(false);
        runtimeMock.isLinuxRuntime.mockReturnValue(false);
        runtimeMock.isWindowsRuntime.mockReturnValue(false);
        runtimeMock.isMacRuntime.mockReturnValue(false);
        useTaskStore.setState(initialStoreState, true);
    });

    function captureInvokes(reject?: string) {
        const commands: string[] = [];
        setNativeInvokeTransport(async (command: string) => {
            commands.push(command);
            if (reject && command === reject) throw new Error('Windows package identity is unavailable');
            return undefined as never;
        });
        return commands;
    }

    it('sends through the packaged command and skips the plugin when it resolves', async () => {
        runtimeMock.isWindowsRuntime.mockReturnValue(true);
        const commands = captureInvokes();

        await sendDesktopImmediateNotification('Prepare report', 'Due date reminders');

        expect(commands).toContain('send_windows_packaged_notification');
        expect(pluginMock.sendNotification).not.toHaveBeenCalled();
    });

    it('falls back to the plugin when the process is not packaged', async () => {
        runtimeMock.isWindowsRuntime.mockReturnValue(true);
        const commands = captureInvokes('send_windows_packaged_notification');

        await sendDesktopImmediateNotification('Prepare report', 'Due date reminders');

        expect(commands).toContain('send_windows_packaged_notification');
        expect(pluginMock.sendNotification).toHaveBeenCalledTimes(1);
        expect(logMock.logWarn).toHaveBeenCalledWith(
            'Desktop notification send failed',
            expect.objectContaining({
                extra: expect.objectContaining({
                    path: 'windows-packaged',
                }),
            }),
        );
    });

    it('never invokes the packaged command off Windows', async () => {
        const commands = captureInvokes();

        await sendDesktopImmediateNotification('Prepare report', 'Due date reminders');

        expect(commands).not.toContain('send_windows_packaged_notification');
        expect(pluginMock.sendNotification).toHaveBeenCalledTimes(1);
    });
});


describe('fired reminders are logged (#1146)', () => {
    const initialStoreState = useTaskStore.getState();

    afterEach(() => {
        stopDesktopNotifications();
        useTaskStore.setState(initialStoreState, true);
        vi.clearAllMocks();
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    it('rechecks an inherited default change even when the data timestamp stays unchanged, without duplicate delivery', async () => {
        vi.useFakeTimers();
        const now = new Date('2026-07-29T09:00:00.000Z');
        vi.setSystemTime(now);
        useTaskStore.setState({ _allTasks: [{ ...baseTask, id: 'inherited-default-change', reminderPolicy: 'inherit', dueDate: now.toISOString(), repeatReminderMinutes: 10 }],
            _allProjects: [], settings: { notificationsEnabled: true, taskReminderDefault: 'skip' }, lastDataChangeAt: 7 });
        const NotificationSpy = vi.fn() as any;
        NotificationSpy.permission = 'granted';
        vi.stubGlobal('Notification', NotificationSpy);
        await startDesktopNotifications();
        expect(NotificationSpy).not.toHaveBeenCalled();
        useTaskStore.setState({ settings: { notificationsEnabled: true, taskReminderDefault: 'send' } });
        await vi.advanceTimersByTimeAsync(751);
        expect(logMock.logInfo.mock.calls.filter(([message]) => message === 'Desktop reminder fired')).toHaveLength(1);
        expect(logMock.logInfo).toHaveBeenCalledWith('Task reminder policy reevaluated', {
            scope: 'notifications', extra: { releaseCheck: 'v1.3.7/task-reminder-policy', outcome: 'planned' },
        });
        await vi.advanceTimersByTimeAsync(2500);
        useTaskStore.setState({ settings: { notificationsEnabled: true, taskReminderDefault: 'skip' } });
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        expect(logMock.logInfo.mock.calls.filter(([message]) => message === 'Desktop reminder fired')).toHaveLength(1);
        expect(logMock.logInfo.mock.calls.filter(([message]) => message === 'Task reminder policy reevaluated')).toHaveLength(2);
        useTaskStore.setState({ settings: { notificationsEnabled: true, taskReminderDefault: 'send' } });
        await vi.advanceTimersByTimeAsync(751);
        expect(logMock.logInfo.mock.calls.filter(([message]) => message === 'Desktop reminder fired')).toHaveLength(2);
        await vi.advanceTimersByTimeAsync(3000);
        expect(logMock.logInfo.mock.calls.filter(([message]) => message === 'Desktop reminder fired')).toHaveLength(2);
        expect(logMock.logInfo.mock.calls.filter(([message]) => message === 'Task reminder policy reevaluated')).toHaveLength(3);
    });

    it('writes one Desktop reminder fired line without the task title or body', async () => {
        const fixedNow = new Date(2026, 6, 31, 9, 0, 0, 0);
        vi.useFakeTimers();
        vi.setSystemTime(fixedNow);


        useTaskStore.setState({
            _allTasks: [{ ...baseTask, dueDate: fixedNow.toISOString() }],
            _allProjects: [],
            settings: { notificationsEnabled: true },
        });

        const NotificationSpy = vi.fn() as any;
        NotificationSpy.permission = 'granted';
        vi.stubGlobal('Notification', NotificationSpy);

        await startDesktopNotifications();

        const fired = logMock.logInfo.mock.calls.filter(([message]) => message === 'Desktop reminder fired');
        expect(fired).toHaveLength(1);
        expect(fired[0][1]).toMatchObject({ force: true });
        const extra = fired[0][1]?.extra as Record<string, unknown>;
        expect(extra).toMatchObject({
            releaseCheck: 'v1.4.2/hidden-window-timers',
            latenessMs: '0',
            kind: 'task',
            entity: 'task',
            fireAt: fixedNow.toISOString(),
        });
        expect(extra.appState).toMatch(/^(focused|hidden)$/);
        expect(JSON.stringify(extra)).not.toContain(baseTask.title);
    });
});


describe('a task\'s reminders replace its notification', () => {
    const initialStoreState = useTaskStore.getState();
    const tag = 'mindwtr-reminder:task:task-1';

    afterEach(() => {
        stopDesktopNotifications();
        setNativeInvokeTransport(null);
        useTaskStore.setState(initialStoreState, true);
        vi.clearAllMocks();
        vi.unstubAllGlobals();
        vi.useRealTimers();
        runtimeMock.isTauriRuntime.mockReturnValue(false);
        runtimeMock.isLinuxRuntime.mockReturnValue(false);
        runtimeMock.isWindowsRuntime.mockReturnValue(false);
        runtimeMock.isMacRuntime.mockReturnValue(false);
    });


    function captureInvokes(...rejected: string[]) {
        const calls: Array<{ command: string; args: Record<string, unknown> }> = [];
        setNativeInvokeTransport(async (command: string, args?: Record<string, unknown>) => {
            calls.push({ command, args: args ?? {} });
            if (rejected.includes(command)) throw new Error('not here');
            return undefined as never;
        });
        return calls;
    }

    async function fireDueThenRepeat(fixedNow: Date) {
        vi.useFakeTimers();
        vi.setSystemTime(fixedNow);
        useTaskStore.setState({
            _allTasks: [{ ...baseTask, dueDate: fixedNow.toISOString(), repeatReminderMinutes: 10 }],
            _allProjects: [],
            settings: { notificationsEnabled: true },
        });
        await startDesktopNotifications();
        await vi.advanceTimersByTimeAsync(10 * 60_000);
    }

    it('fires a reminder while the privacy lock is on with no task text, keeping its tag (#1472)', async () => {
        runtimeMock.isTauriRuntime.mockReturnValue(true);
        runtimeMock.isMacRuntime.mockReturnValue(true);
        resetAppLockStoreForTests({ enabled: true, locked: true });
        try {
            const calls = captureInvokes();
            await fireDueThenRepeat(new Date(2026, 7, 9, 9, 0, 0, 0));
            const replaced = calls.filter((call) => call.command === 'send_replacing_notification');
            expect(replaced.length).toBeGreaterThanOrEqual(1);
            expect(replaced.every((call) => call.args.tag === tag)).toBe(true);
            expect(replaced.every((call) => call.args.title === 'Mindwtr reminder' && call.args.body === undefined)).toBe(true);
            expect(JSON.stringify(calls)).not.toContain('Prepare report');
        } finally {
            resetAppLockStoreForTests();
        }
    });

    it('passes the task\'s tag with the due reminder and its repeats on Linux', async () => {
        runtimeMock.isTauriRuntime.mockReturnValue(true);
        runtimeMock.isLinuxRuntime.mockReturnValue(true);
        const calls = captureInvokes();

        await fireDueThenRepeat(new Date(2026, 6, 31, 9, 0, 0, 0));

        const sent = calls.filter((call) => call.command === 'send_linux_notification');
        expect(sent.length).toBeGreaterThanOrEqual(2);
        expect(sent.every((call) => call.args.tag === tag)).toBe(true);
    });

    it('tags the packaged Windows toast', async () => {
        runtimeMock.isTauriRuntime.mockReturnValue(true);
        runtimeMock.isWindowsRuntime.mockReturnValue(true);
        const calls = captureInvokes();

        await fireDueThenRepeat(new Date(2026, 7, 1, 9, 0, 0, 0));

        const sent = calls.filter((call) => call.command === 'send_windows_packaged_notification');
        expect(sent.length).toBeGreaterThanOrEqual(2);
        expect(sent.every((call) => call.args.tag === tag)).toBe(true);
        expect(pluginMock.sendNotification).not.toHaveBeenCalled();
    });

    it('replaces through the native command on macOS, and falls back to the plugin when it fails', async () => {
        runtimeMock.isTauriRuntime.mockReturnValue(true);
        runtimeMock.isMacRuntime.mockReturnValue(true);
        let calls = captureInvokes('send_windows_packaged_notification');
        await sendDesktopImmediateNotification('Prepare report');

        expect(calls.map((call) => call.command)).not.toContain('send_replacing_notification');
        expect(pluginMock.sendNotification).toHaveBeenCalledTimes(1);
        pluginMock.sendNotification.mockClear();

        await fireDueThenRepeat(new Date(2026, 7, 2, 9, 0, 0, 0));
        const replaced = calls.filter((call) => call.command === 'send_replacing_notification');
        expect(replaced.length).toBeGreaterThanOrEqual(2);
        expect(replaced.every((call) => call.args.tag === tag)).toBe(true);
        expect(pluginMock.sendNotification).not.toHaveBeenCalled();

        stopDesktopNotifications();
        calls = captureInvokes('send_windows_packaged_notification', 'send_replacing_notification');
        await fireDueThenRepeat(new Date(2026, 7, 3, 9, 0, 0, 0));
        expect(calls.some((call) => call.command === 'send_replacing_notification')).toBe(true);
        expect(pluginMock.sendNotification.mock.calls.length).toBeGreaterThanOrEqual(2);
    });

    it('replaces through the native command on unpackaged Windows, and falls back to the plugin when it fails', async () => {
        runtimeMock.isTauriRuntime.mockReturnValue(true);
        runtimeMock.isWindowsRuntime.mockReturnValue(true);
        let calls = captureInvokes('send_windows_packaged_notification');
        await sendDesktopImmediateNotification('Prepare report');

        expect(calls.map((call) => call.command)).not.toContain('send_replacing_notification');
        expect(pluginMock.sendNotification).toHaveBeenCalledTimes(1);
        pluginMock.sendNotification.mockClear();

        await fireDueThenRepeat(new Date(2026, 7, 6, 9, 0, 0, 0));
        const replaced = calls.filter((call) => call.command === 'send_replacing_notification');
        expect(replaced.length).toBeGreaterThanOrEqual(2);
        expect(replaced.every((call) => call.args.tag === tag)).toBe(true);
        expect(pluginMock.sendNotification).not.toHaveBeenCalled();

        stopDesktopNotifications();
        calls = captureInvokes('send_windows_packaged_notification', 'send_replacing_notification');
        await fireDueThenRepeat(new Date(2026, 7, 7, 9, 0, 0, 0));
        expect(calls.some((call) => call.command === 'send_replacing_notification')).toBe(true);
        expect(pluginMock.sendNotification.mock.calls.length).toBeGreaterThanOrEqual(2);
    });

    it.each([
        ['Linux', 'isLinuxRuntime', 'send_linux_notification', 2, []],
        ['Windows from the Store', 'isWindowsRuntime', 'send_windows_packaged_notification', 11, []],
        ['Windows from the installer', 'isWindowsRuntime', 'send_replacing_notification', 12, ['send_windows_packaged_notification']],
    ] as const)('a task with Repeat reminder keeps its due reminder and its repeats on the screen (%s, #1738)', async (_name, runtime, command, day, rejected) => {
        runtimeMock.isTauriRuntime.mockReturnValue(true);
        runtimeMock[runtime].mockReturnValue(true);
        const calls = captureInvokes(...rejected);

        await fireDueThenRepeat(new Date(2026, 8, day, 9, 0, 0, 0));

        const sent = calls.filter((call) => call.command === command);
        expect(sent.length).toBeGreaterThanOrEqual(2);
        expect(sent.map((call) => call.args.stays)).toEqual(sent.map(() => true));
    });

    it.each([
        ['without Repeat reminder', { dueDate: new Date(2026, 8, 20, 9).toISOString() }],
        ['with Repeat reminder, at its start time', { startTime: new Date(2026, 8, 20, 9).toISOString(), dueDate: new Date(2026, 8, 25, 9).toISOString(), repeatReminderMinutes: 10 }],
        ['with Repeat reminder, before it is due', { dueDate: new Date(2026, 8, 20, 9, 5).toISOString(), dueReminderLeadMinutes: 5, repeatReminderMinutes: 10 }],
    ])('other reminders close by themselves: a task %s (#1738)', async (_name, fields) => {
        runtimeMock.isTauriRuntime.mockReturnValue(true);
        runtimeMock.isLinuxRuntime.mockReturnValue(true);
        const calls = captureInvokes();
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 8, 20, 8, 59, 30));
        useTaskStore.setState({
            _allTasks: [{ ...baseTask, ...fields }],
            _allProjects: [],
            settings: { notificationsEnabled: true },
        });
        await startDesktopNotifications();
        await vi.advanceTimersByTimeAsync(60_000);

        const sent = calls.filter((call) => call.command === 'send_linux_notification');
        expect(sent.map((call) => call.args.stays)).toEqual([false]);
    });

    it.each([
        ['is completed', { status: 'done' }],
        ['is deleted', { deletedAt: '2026-09-22T09:01:00.000Z' }],
        ['gets another date', { dueDate: new Date(2026, 8, 23, 9).toISOString() }],
        ['has Repeat reminder switched off', { repeatReminderMinutes: undefined }],
    ] as const)('a staying reminder closes when its task %s (#1738)', async (_name, change) => {
        runtimeMock.isTauriRuntime.mockReturnValue(true);
        runtimeMock.isWindowsRuntime.mockReturnValue(true);
        const calls = captureInvokes();
        const closed = () => calls.filter((call) => call.command === 'close_reminder_notification').map((call) => call.args.tag);
        const now = new Date(2026, 8, 22, 9);
        vi.useFakeTimers();
        vi.setSystemTime(now);
        const task = { ...baseTask, dueDate: now.toISOString(), repeatReminderMinutes: 10 as const };
        const other = { ...task, id: 'task-2' };
        useTaskStore.setState({ _allTasks: [task, other], _allProjects: [], settings: { notificationsEnabled: true } });
        await startDesktopNotifications();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(closed()).toEqual([]);

        useTaskStore.setState({ _allTasks: [{ ...task, ...change }, other], lastDataChangeAt: Date.now() });
        await vi.advanceTimersByTimeAsync(1_000);
        expect(closed()).toEqual([tag]);

        await vi.advanceTimersByTimeAsync(60_000);
        expect(closed()).toEqual([tag]);
    });

    it('leaves closing to the system where a reminder does not stay (#1738)', async () => {
        runtimeMock.isTauriRuntime.mockReturnValue(true);
        runtimeMock.isMacRuntime.mockReturnValue(true);
        const calls = captureInvokes();
        await fireDueThenRepeat(new Date(2026, 8, 24, 9, 0, 0, 0));
        useTaskStore.setState({ _allTasks: [], lastDataChangeAt: Date.now() });
        await vi.advanceTimersByTimeAsync(30_000);
        expect(calls.map((call) => call.command)).not.toContain('close_reminder_notification');
    });

    it('tags the web notification and alerts again', async () => {

        vi.resetModules();
        const core = await import('@mindwtr/core');
        const service = await import('./notification-service');
        const NotificationSpy = vi.fn() as any;
        NotificationSpy.permission = 'granted';
        vi.stubGlobal('Notification', NotificationSpy);
        const fixedNow = new Date(2026, 7, 4, 9, 0, 0, 0);
        vi.useFakeTimers();
        vi.setSystemTime(fixedNow);
        core.useTaskStore.setState({
            _allTasks: [{ ...baseTask, dueDate: fixedNow.toISOString(), repeatReminderMinutes: 10 }],
            _allProjects: [],
            settings: { notificationsEnabled: true },
        });

        try {
            await service.startDesktopNotifications();
            await vi.advanceTimersByTimeAsync(10 * 60_000);

            expect(NotificationSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
            for (const [, options] of NotificationSpy.mock.calls) {
                expect(options).toMatchObject({ tag, renotify: true, requireInteraction: true });
            }
            const shown = NotificationSpy.mock.instances.at(-1);
            shown.close = vi.fn();
            core.useTaskStore.setState({ _allTasks: [], lastDataChangeAt: Date.now() });
            await vi.advanceTimersByTimeAsync(1_000);
            expect(shown.close).toHaveBeenCalledTimes(1);
        } finally {
            service.stopDesktopNotifications();
        }
    });
});
