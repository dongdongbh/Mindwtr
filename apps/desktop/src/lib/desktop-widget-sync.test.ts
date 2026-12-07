import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTaskStore, type Task } from '@mindwtr/core';

const invokeNativeOr = vi.fn(async (fallback: unknown, _command: string, _args?: Record<string, unknown>) => fallback);
vi.mock('./tauri-invoke', () => ({ invokeNativeOr: (...args: Parameters<typeof invokeNativeOr>) => invokeNativeOr(...args) }));
vi.mock('./app-log', () => ({ logInfo: vi.fn(), logWarn: vi.fn(), logError: vi.fn() }));

let tauriRuntimeAvailable = false;
vi.mock('./runtime', async (importOriginal) => ({
    ...await importOriginal<typeof import('./runtime')>(),
    isTauriRuntime: () => tauriRuntimeAvailable,
}));

import {
    desktopWidgetPayloadCommand,
    startDesktopWidgetSync,
    stopDesktopWidgetSync,
    triggerDesktopWidgetPayloadWrite,
} from './desktop-widget-sync';
import { resetAppLockStoreForTests, useAppLockStore } from './app-lock';

const makeTask = (overrides: Partial<Task> = {}): Task => ({
    id: 'task-1',
    title: 'Plan review',
    status: 'next',
    tags: [],
    contexts: [],
    createdAt: '2026-01-01T08:00:00.000Z',
    updatedAt: '2026-01-01T08:00:00.000Z',
    ...overrides,
});

const USER_AGENTS = {
    mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15)',
    windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
    linux: 'Mozilla/5.0 (X11; Linux x86_64)',
};

const setUserAgent = (platform: keyof typeof USER_AGENTS) => {
    Object.defineProperty(navigator, 'userAgent', { value: USER_AGENTS[platform], configurable: true });
};

describe('desktop-widget-sync', () => {
    beforeEach(() => {
        invokeNativeOr.mockClear();
        tauriRuntimeAvailable = false;
        setUserAgent('linux');
        stopDesktopWidgetSync();
        resetAppLockStoreForTests();
        useTaskStore.setState((state) => ({ ...state, tasks: [], _allTasks: [], lastDataChangeAt: 0 }));
    });

    afterEach(() => {
        stopDesktopWidgetSync();
        resetAppLockStoreForTests();
    });

    it('writes through the macOS widget command on macOS inside Tauri', () => {
        tauriRuntimeAvailable = true;
        setUserAgent('mac');
        expect(desktopWidgetPayloadCommand()).toBe('write_macos_widget_payload');
    });

    it('writes through the Windows Widgets Board command on Windows inside Tauri', () => {
        tauriRuntimeAvailable = true;
        setUserAgent('windows');
        expect(desktopWidgetPayloadCommand()).toBe('write_windows_widget_payload');
    });

    it('has no widget to feed on Linux or outside Tauri', () => {
        tauriRuntimeAvailable = true;
        setUserAgent('linux');
        expect(desktopWidgetPayloadCommand()).toBeNull();
        tauriRuntimeAvailable = false;
        setUserAgent('windows');
        expect(desktopWidgetPayloadCommand()).toBeNull();
    });

    it('does not invoke the write command when unavailable', async () => {
        await triggerDesktopWidgetPayloadWrite({ tasks: [], projects: [], sections: [], areas: [], settings: {} });
        expect(invokeNativeOr).not.toHaveBeenCalled();
    });

    it('writes a JSON payload through invokeNativeOr when available', async () => {
        tauriRuntimeAvailable = true;
        setUserAgent('mac');
        await triggerDesktopWidgetPayloadWrite({ tasks: [makeTask()], projects: [], sections: [], areas: [], settings: {} });
        expect(invokeNativeOr).toHaveBeenCalledTimes(1);
        const [, command, args] = invokeNativeOr.mock.calls[0] as [unknown, string, { payloadJson: string }];
        expect(command).toBe('write_macos_widget_payload');
        expect(() => JSON.parse(args.payloadJson)).not.toThrow();
    });

    it('debounces store-driven writes and stops on unsubscribe', async () => {
        vi.useFakeTimers();
        tauriRuntimeAvailable = true;
        setUserAgent('mac');

        startDesktopWidgetSync();
        invokeNativeOr.mockClear();

        useTaskStore.setState((state) => ({ ...state, lastDataChangeAt: 1 }));
        useTaskStore.setState((state) => ({ ...state, lastDataChangeAt: 2 }));
        await vi.advanceTimersByTimeAsync(1999);
        expect(invokeNativeOr).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(invokeNativeOr).toHaveBeenCalledTimes(1);

        stopDesktopWidgetSync();
        useTaskStore.setState((state) => ({ ...state, lastDataChangeAt: 3 }));
        await vi.advanceTimersByTimeAsync(5000);
        expect(invokeNativeOr).toHaveBeenCalledTimes(1);

        vi.useRealTimers();
    });

    it('stops feeding the Windows widget when this install cannot host it', async () => {
        vi.useFakeTimers();
        tauriRuntimeAvailable = true;
        setUserAgent('windows');
        invokeNativeOr.mockImplementation(async (_fallback: unknown, command: string) =>
            command === 'write_windows_widget_payload' ? false : undefined);

        startDesktopWidgetSync();
        await vi.advanceTimersByTimeAsync(0);
        expect(invokeNativeOr).toHaveBeenCalledTimes(1);
        expect(invokeNativeOr.mock.calls[0][1]).toBe('write_windows_widget_payload');

        useTaskStore.setState((state) => ({ ...state, lastDataChangeAt: 1 }));
        await vi.advanceTimersByTimeAsync(5000);
        expect(invokeNativeOr).toHaveBeenCalledTimes(1);

        invokeNativeOr.mockImplementation(async (fallback: unknown) => fallback);
        vi.useRealTimers();
    });

    it('redacts widget payload whenever App Lock is enabled or locked and reacts immediately to lock changes', async () => {
        tauriRuntimeAvailable = true;
        setUserAgent('windows');
        const secretTask = makeTask({ title: 'Confidential merger brief', isFocusedToday: true });
        useTaskStore.setState((state) => ({
            ...state,
            tasks: [secretTask],
            _allTasks: [secretTask],
            lastDataChangeAt: 1,
        }));

        startDesktopWidgetSync();
        await Promise.resolve();
        expect(invokeNativeOr).toHaveBeenCalledTimes(1);
        const initialPayload = JSON.parse((invokeNativeOr.mock.calls[0] as [unknown, string, { payloadJson: string }])[2].payloadJson);
        expect(initialPayload.items.map((item: { title: string }) => item.title)).toContain('Confidential merger brief');

        invokeNativeOr.mockClear();
        useAppLockStore.setState({ enabled: true, locked: false });
        await Promise.resolve();
        expect(invokeNativeOr).toHaveBeenCalledTimes(1);
        const lockedPayload = JSON.parse((invokeNativeOr.mock.calls[0] as [unknown, string, { payloadJson: string }])[2].payloadJson);
        expect(lockedPayload.items).toEqual([]);
        expect(lockedPayload.focusedCount).toBe(0);
        expect(lockedPayload.subtitle).toBe('');
        expect(JSON.stringify(lockedPayload)).not.toContain('Confidential merger brief');
    });
});
