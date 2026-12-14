import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPendingSave, resetForTests, setStorageAdapter, useTaskStore } from './store';
import { buildEntityMap, setOutsideWriterLabel } from './store-helpers';
import type { StorageAdapter } from './storage';
import { mergeAppData } from './sync';
import { mockAppData } from './sync-test-utils';
import type { AppData, Task } from './types';

const AT = '2026-12-13T09:00:00.000Z';

const task = (fields: Partial<Task> = {}): Task => ({
    id: 'shared-task', title: 'Draft', status: 'inbox', tags: [], contexts: [],
    createdAt: AT, updatedAt: AT, rev: 3, revBy: 'desktop-device', ...fields,
});

const install = (tasks: Task[], settings: AppData['settings']) => {
    useTaskStore.setState({
        tasks, projects: [], sections: [], areas: [], people: [], settings,
        _allTasks: tasks, _allProjects: [], _allSections: [], _allAreas: [], _allPeople: [],
        _tasksById: buildEntityMap(tasks), _projectsById: new Map(), _sectionsById: new Map(),
        _areasById: new Map(), _peopleById: new Map(),
        isLoading: false, editLockCount: 0, persistenceFailure: null, error: null, lastDataChangeAt: 0,
    });
};

const stored = (id: string) => useTaskStore.getState()._allTasks.find((row) => row.id === id);

describe('outside writer identity', () => {
    let saveData: ReturnType<typeof vi.fn>;
    beforeEach(() => {
        saveData = vi.fn().mockResolvedValue(undefined);
        setStorageAdapter({
            getData: vi.fn().mockResolvedValue({ tasks: [], projects: [], sections: [], areas: [], people: [], settings: {} }),
            saveData,
        } as StorageAdapter);
        install([task()], { deviceId: 'desktop-device' });
    });
    afterEach(async () => {
        setOutsideWriterLabel(null);
        try { await flushPendingSave(); } catch {                                  }
        resetForTests();
        vi.restoreAllMocks();
    });

    it('signs an outside writer edit with its own id and a desktop edit with the device id', async () => {
        setOutsideWriterLabel('mcp');
        await useTaskStore.getState().updateTask('shared-task', { title: 'By MCP' });
        await useTaskStore.getState().addTask('Added by MCP');
        const mcpEdit = stored('shared-task');
        const mcpAdd = useTaskStore.getState()._allTasks.find((row) => row.title === 'Added by MCP');

        setOutsideWriterLabel(null);
        await useTaskStore.getState().updateTask('shared-task', { title: 'By desktop' });
        await flushPendingSave();

        expect([mcpEdit?.rev, mcpEdit?.revBy, mcpAdd?.revBy]).toEqual([4, 'mcp:desktop-device', 'mcp:desktop-device']);
        expect([stored('shared-task')?.rev, stored('shared-task')?.revBy]).toEqual([5, 'desktop-device']);
        expect(useTaskStore.getState().settings.deviceId).toBe('desktop-device');
        const saved = saveData.mock.calls.map(([data]) => (data as AppData).settings.deviceId);
        expect(new Set(saved)).toEqual(new Set(['desktop-device']));
    });

    it('converges in both merge orders when an MCP write and a desktop write share a revision', () => {
        const mcp = mockAppData([task({ title: 'By MCP', rev: 4, revBy: 'mcp:desktop-device', updatedAt: '2026-12-13T09:05:00.000Z' })]);
        const desktop = mockAppData([task({ title: 'By desktop', rev: 4, revBy: 'desktop-device', updatedAt: '2026-12-13T09:04:00.000Z' })]);

        const mcpFirst = mergeAppData(mcp, desktop);
        const desktopFirst = mergeAppData(desktop, mcp);

        expect(mcpFirst.tasks).toEqual(desktopFirst.tasks);
        expect(mcpFirst.tasks.map((row) => [row.title, row.revBy])).toEqual([['By MCP', 'mcp:desktop-device']]);
        expect(mergeAppData(mcpFirst, desktopFirst).tasks).toEqual(mcpFirst.tasks);
    });
});
