import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPendingSave, getStorageAdapter, resetForTests, setStorageAdapter, useTaskStore, type AppData, type Task } from '@mindwtr/core';

import { LanguageProvider } from '../../contexts/language-context';
import { createLocalDataWatcherController, type LocalDataWatcherController } from '../../lib/local-data-watcher';
import { CalendarView } from './CalendarView';

vi.mock('../../lib/external-calendar-events', () => ({
    fetchExternalCalendarEvents: vi.fn(async () => ({ calendars: [], events: [], warnings: [] })),
    summarizeExternalCalendarWarnings: () => null,
}));

const initialState = useTaskStore.getState();
const initialStorage = getStorageAdapter();

const today = new Date();
today.setHours(12, 0, 0, 0);
const originalTask: Task = {
    id: 'task-mcp',
    title: 'Old calendar title',
    status: 'next',
    tags: [],
    contexts: [],
    dueDate: today.toISOString(),
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    rev: 1,
    revBy: 'desktop',
};
const renamedByMcp: Task = { ...originalTask, title: 'New calendar title', updatedAt: '2026-01-02T00:00:00.000Z', rev: 2, revBy: 'mcp' };

let stored: AppData;
let nowMs: number;
let dataVersion: number;
let windowVisible: boolean;
let scheduled: Array<() => void>;
let pollTicks: Array<() => void>;
let watchCallbacks: Array<(event: { paths: string[]; type?: unknown }) => void>;
let controller: LocalDataWatcherController;
const readDataVersion = vi.fn(async () => dataVersion);
const refreshStorageData = vi.fn(async (isResultStillRelevant?: () => boolean) => {
    await useTaskStore.getState().fetchData({ silent: true, throwOnError: true, isResultStillRelevant });
});
const logReleaseCheck = vi.fn();

const runScheduled = async () => {
    while (scheduled.length > 0) scheduled.shift()!();
    await controller.testUtils.waitForPendingSqliteRefreshForTests();
};

const tickPoll = async () => {
    await act(async () => {
        for (const tick of pollTicks) tick();
        await new Promise((resolve) => setTimeout(resolve, 0));
        await runScheduled();
    });
};

beforeEach(async () => {
    stored = { tasks: [originalTask], projects: [], sections: [], areas: [], people: [], settings: {} };
    nowMs = 10_000;
    dataVersion = 1;
    windowVisible = true;
    scheduled = [];
    pollTicks = [];
    watchCallbacks = [];
    vi.clearAllMocks();
    setStorageAdapter({
        getData: async () => structuredClone(stored),
        saveData: async (data: AppData) => { stored = structuredClone(data); },
    });
    await act(async () => { await useTaskStore.getState().fetchData({ silent: true, throwOnError: true }); });
    await flushPendingSave();
    (window as typeof window & { __TAURI__?: unknown }).__TAURI__ = {};
    controller = createLocalDataWatcherController({
        readStorageSnapshot: async () => structuredClone(stored),
        readDataJson: async () => structuredClone(stored),
        refreshStorageData,
        readDataVersion,
        isWindowVisible: () => windowVisible,
        startDataVersionPoll: (onTick) => {
            pollTicks.push(onTick);
            return () => { pollTicks = pollTicks.filter((tick) => tick !== onTick); };
        },
        watchFile: async (_path, callback) => { watchCallbacks.push(callback); return () => undefined; },
        schedule: ((callback: () => void) => { scheduled.push(callback); return scheduled.length; }) as unknown as typeof setTimeout,
        cancelSchedule: (() => undefined) as unknown as typeof clearTimeout,
        now: () => nowMs,
        logInfo: () => undefined,
        logWarn: () => undefined,
        logReleaseCheck,
    });
    await controller.start('/synthetic/data.json', '/synthetic/mindwtr.db');
    await tickPoll();
});

afterEach(async () => {
    controller.stop();
    cleanup();
    delete (window as typeof window & { __TAURI__?: unknown }).__TAURI__;
    await flushPendingSave().catch(() => undefined);
    setStorageAdapter(initialStorage);
    resetForTests();
    useTaskStore.setState(initialState);
});

describe('external database change refresh (#1670)', () => {
    it('shows a title another process renamed when only SQLite data_version reports the commit', async () => {
        const view = render(<LanguageProvider><CalendarView /></LanguageProvider>);
        await screen.findByText(/Old calendar title/);

        stored = { ...stored, tasks: [renamedByMcp] };
        dataVersion = 2;
        await tickPoll();

        expect(view.container.textContent).not.toContain('Old calendar title');
        expect(view.container.textContent).toContain('New calendar title');
        expect(logReleaseCheck).toHaveBeenCalledOnce();
        expect(logReleaseCheck).toHaveBeenCalledWith(
            expect.any(String),
            expect.objectContaining({ releaseCheck: 'v1.4.0/external-db-change-poll', detectedBy: 'data_version' }),
        );
    });

    it('does not reload the store for our own save', async () => {
        await act(async () => { await useTaskStore.getState().updateTask(originalTask.id, { title: 'Renamed here' }); });
        await act(async () => { await flushPendingSave(); });
        controller.markLocalSqliteWrite();
        dataVersion = 2;
        await tickPoll();
        nowMs += 3_000;
        await tickPoll();
        nowMs += 15_000;
        await tickPoll();

        expect(refreshStorageData).not.toHaveBeenCalled();
        expect(logReleaseCheck).not.toHaveBeenCalled();
        expect(useTaskStore.getState()._tasksById.get(originalTask.id)?.title).toBe('Renamed here');
    });

    it('does not read data_version while the window is hidden', async () => {
        readDataVersion.mockClear();
        windowVisible = false;
        stored = { ...stored, tasks: [renamedByMcp] };
        dataVersion = 2;
        await tickPoll();

        expect(readDataVersion).not.toHaveBeenCalled();
        expect(refreshStorageData).not.toHaveBeenCalled();

        windowVisible = true;
        await tickPoll();
        expect(useTaskStore.getState()._tasksById.get(originalTask.id)?.title).toBe('New calendar title');
    });

    it('refreshes once when a WAL event and the poll see the same commit', async () => {
        stored = { ...stored, tasks: [renamedByMcp] };
        dataVersion = 2;
        await act(async () => {
            watchCallbacks[1]!({ paths: ['/synthetic/mindwtr.db-wal'], type: { modify: { kind: 'any' } } });
            await runScheduled();
        });
        await tickPoll();

        expect(refreshStorageData).toHaveBeenCalledOnce();
        expect(logReleaseCheck).not.toHaveBeenCalled();
        expect(useTaskStore.getState()._tasksById.get(originalTask.id)?.title).toBe('New calendar title');
    });
});
