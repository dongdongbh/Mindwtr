import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTaskStore, type NotificationSettings, type Task } from '@mindwtr/core';

const runtime = vi.hoisted(() => ({ flatpak: false }));
const log = vi.hoisted(() => ({ logInfo: vi.fn<(message: string) => Promise<null>>(async () => null), logWarn: vi.fn(async () => null) }));

vi.mock('./runtime', async (importOriginal) => ({
    ...(await importOriginal<typeof import('./runtime')>()),
    isTauriRuntime: () => true,
    isFlatpakRuntime: () => runtime.flatpak,
    isLinuxRuntime: () => !runtime.flatpak,
    isWindowsRuntime: () => false,
    isMacRuntime: () => false,
}));
vi.mock('@tauri-apps/plugin-notification', () => ({ sendNotification: vi.fn(), isPermissionGranted: async () => true, requestPermission: vi.fn() }));
vi.mock('./app-log', () => log);

import { setNativeInvokeTransport } from './tauri-invoke';
import { showRemindersMissedWhileClosed, startDesktopNotifications, stopDesktopNotifications } from './notification-service';

const initial = useTaskStore.getState();
const openedAt = new Date('2026-06-17T09:00:00Z');
const taskDue = (id: string, minutes: number, extra: Partial<Task> = {}): Task => ({
    id, title: id, status: 'next', tags: [], contexts: [], createdAt: '2026-05-23T00:00:00.000Z', updatedAt: '2026-05-23T00:00:00.000Z',
    dueDate: new Date(openedAt.getTime() + minutes * 60_000).toISOString(), ...extra,
});
const setTasks = (tasks: Task[], settings: NotificationSettings = {}) =>
    useTaskStore.setState({ _allTasks: tasks, _allProjects: [], settings: { notificationsEnabled: true, ...settings } });
const openApp = async () => {
    await startDesktopNotifications();
    await showRemindersMissedWhileClosed();
    await vi.advanceTimersByTimeAsync(0);
};
const reopenAfter = async (minutes: number) => {
    stopDesktopNotifications();
    vi.setSystemTime(new Date(openedAt.getTime() + minutes * 60_000));
    await openApp();
};
const answerWith = (error: string) => {
    const tries: unknown[] = [];
    setNativeInvokeTransport(async (command: string, args?: Record<string, unknown>) => {
        if (command === (runtime.flatpak ? 'send_flatpak_notification' : 'send_linux_notification')) {
            tries.push(args?.title);
            throw error;
        }
        return undefined as never;
    });
    return tries;
};
const linesAboutTheResult = () => log.logInfo.mock.calls.map(([message]) => message).filter((message) => /delivered|submitted|sent|refused by/.test(message));

describe.each([['D-Bus', false], ['the portal', true]] as const)('reminders that Linux did not confirm through %s', (_name, flatpak) => {
    beforeEach(() => {
        localStorage.clear();
        runtime.flatpak = flatpak;
        vi.useFakeTimers();
        vi.setSystemTime(openedAt);
    });
    afterEach(() => {
        stopDesktopNotifications();
        setNativeInvokeTransport(null);
        useTaskStore.setState(initial, true);
        vi.clearAllMocks();
        vi.useRealTimers();
    });

    it.each(['delivery_timeout', 'protocol_error', 'something else'])('tries once after %s, because the reminder can be on the screen', async (error) => {
        const tries = answerWith(error);
        setTasks([taskDue('Call Ana', 1), taskDue('Advance', 120, { dueReminderLeadMinutes: 119 })]);
        await openApp();
        await vi.advanceTimersByTimeAsync(30 * 60_000);
        expect([...tries].sort()).toEqual(['Advance', 'Call Ana']);
        expect(linesAboutTheResult()).toEqual([]);
        await reopenAfter(60);
        expect(tries).toHaveLength(2);
    });

    it.each(['service_unavailable', flatpak ? 'portal_rejected' : 'daemon_rejected'])('tries 4 times after %s, and again at the next start', async (error) => {
        const tries = answerWith(error);
        setTasks([taskDue('Call Ana', 1)]);
        await openApp();
        await vi.advanceTimersByTimeAsync(30 * 60_000);
        expect(tries).toEqual(Array(4).fill('Call Ana'));
        await reopenAfter(60);
        expect(tries).toHaveLength(5);
    });

    it('stops after a timeout that follows a refusal, and does not say that the reminder was shown', async () => {
        const refusals = answerWith('service_unavailable');
        setTasks([taskDue('Call Ana', 1)]);
        await openApp();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(refusals.length).toBeGreaterThan(0);
        const tries = answerWith('delivery_timeout');
        await vi.advanceTimersByTimeAsync(30 * 60_000);
        expect(tries).toEqual(['Call Ana']);
        expect(linesAboutTheResult()).toEqual(['Reminders refused by the system']);
        await reopenAfter(60);
        expect(tries).toHaveLength(1);
    });

    it('sends the Weekly Review reminder once after a timeout', async () => {
        const tries = answerWith('delivery_timeout');
        setTasks([], { weeklyReviewEnabled: true, weeklyReviewDay: openedAt.getDay(), weeklyReviewTime: '00:01' });
        await openApp();
        await reopenAfter(20);
        expect(tries).toEqual(['Weekly review']);
    });
});
