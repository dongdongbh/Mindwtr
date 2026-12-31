import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseQuickAdd } from './quick-add';
import { openSqliteHost, requestId, value } from './screen-parity.replay';
import { flushPendingSave, resetForTests, setStorageAdapter, useTaskStore } from './store';
import type { AppData, Task } from './types';

const emptyData = (): AppData => ({
    tasks: [], projects: [], sections: [], areas: [], people: [], settings: { deviceId: 'device-a' },
});

describe('a new name on a task', () => {
    let saves: AppData[];
    let saveTask: ReturnType<typeof vi.fn>;
    let failSaves: boolean;
    let stored: AppData;

    const store = () => useTaskStore.getState();
    const visibleNames = () => store().people.map((person) => person.name);
    const start = async (data: Partial<AppData> = {}) => {
        stored = { ...emptyData(), ...data };
        await store().fetchData();
        await flushPendingSave();
        saves = [];
        saveTask.mockClear();
    };

    beforeEach(() => {
        resetForTests();
        useTaskStore.setState({
            _allTasks: [], _allProjects: [], _allSections: [], _allAreas: [], _allPeople: [], settings: {}, lastDataChangeAt: 0,
        });
        saves = [];
        failSaves = false;
        stored = emptyData();
        saveTask = vi.fn(async (task: Task) => {
            stored = { ...stored, tasks: stored.tasks.map((item) => (item.id === task.id ? structuredClone(task) : item)) };
        });
        setStorageAdapter({
            getData: async () => structuredClone(stored),
            saveData: async (data) => {
                if (failSaves) throw new Error('disk full');
                stored = structuredClone(data);
                saves.push(stored);
            },
            saveTask,
        });
    });

    afterEach(async () => {
        await flushPendingSave();
    });

    it('from Quick Add is in the people list at once and in the same save', async () => {
        await start();
        const parsed = parseQuickAdd('Call %"John Smith"', []);
        const result = await store().addTask(parsed.title, parsed.props);

        expect(visibleNames()).toEqual(['John Smith']);
        await flushPendingSave();
        expect(saves).toHaveLength(1);
        expect(saves[0].tasks.map((task) => [task.id, task.assignedTo])).toEqual([[result.id, 'John Smith']]);
        expect(saves[0].people).toEqual([expect.objectContaining({ name: 'John Smith', rev: 1, revBy: 'device-a' })]);

        await store().fetchData();
        await flushPendingSave();
        expect(saves).toHaveLength(1);
    });

    it('from several new tasks makes one person for each name', async () => {
        await start();
        await store().addTasks([
            { title: 'One', initialProps: { assignedTo: 'Ada' } },
            { title: 'Two', initialProps: { assignedTo: ' ada ' } },
            { title: 'Three', initialProps: { assignedTo: 'Bo' } },
            { title: 'Four' },
        ]);
        expect(visibleNames()).toEqual(['Ada', 'Bo']);
    });

    it('waits for the next load when the caller may only write the task', async () => {
        await start();
        await store().addTask('Call', { assignedTo: 'Ada' }, { personAtNextLoad: true });
        await flushPendingSave();
        expect(stored.tasks.map((task) => task.assignedTo)).toEqual(['Ada']);
        expect([visibleNames(), stored.people]).toEqual([[], []]);

        await store().fetchData();
        await flushPendingSave();
        expect(visibleNames()).toEqual(['Ada']);
        expect(stored.people!.map((person) => person.name)).toEqual(['Ada']);
    });

    it('from an edit is saved together with the task', async () => {
        await start();
        const { id } = await store().addTask('Call');
        await flushPendingSave();
        saves = [];

        await store().updateTask(id!, { assignedTo: 'Ada' });
        expect(visibleNames()).toEqual(['Ada']);
        await flushPendingSave();
        expect(saveTask).not.toHaveBeenCalled();
        expect(saves).toHaveLength(1);
        expect(saves[0].tasks[0].assignedTo).toBe('Ada');
        expect(saves[0].people!.map((person) => person.name)).toEqual(['Ada']);
    });

    it('from a bulk edit makes one person', async () => {
        await start();
        const { ids } = await store().addTasks([{ title: 'One' }, { title: 'Two' }]);
        await store().batchUpdateTasks(ids!.map((id) => ({ id, updates: { assignedTo: 'Ada' } })));
        expect(visibleNames()).toEqual(['Ada']);
        await flushPendingSave();
        expect(stored.people!.map((person) => person.name)).toEqual(['Ada']);
        expect(stored.tasks.map((task) => task.assignedTo)).toEqual(['Ada', 'Ada']);
    });

    it('keeps the small save and the same people list when the name is known', async () => {
        await start();
        await store().addPerson('Ada');
        const { id } = await store().addTask('Call');
        await flushPendingSave();
        saves = [];
        const people = store().people;

        await store().updateTask(id!, { assignedTo: 'ADA' });
        await store().updateTask(id!, { title: 'Call again' });
        await flushPendingSave();
        expect(store().people).toBe(people);
        expect(saveTask).toHaveBeenCalledTimes(2);
        expect(saves).toHaveLength(0);
    });

    it('does not bring back a deleted person', async () => {
        await start();
        const added = await store().addPerson('Ada');
        await store().deletePerson(added!.id);
        const { id } = await store().addTask('Call', { assignedTo: 'ada' });
        await store().updateTask(id!, { assignedTo: 'Ada' });
        expect(visibleNames()).toEqual([]);
        expect(store()._allPeople).toHaveLength(1);
    });

    it('stays in the people list when the new task is deleted', async () => {
        await start();
        const { id } = await store().addTask('Call', { assignedTo: 'Ada' });
        await store().deleteTask(id!);
        expect(visibleNames()).toEqual(['Ada']);
    });

    it('leaves neither the task nor the person on disk when the save fails, and a retry saves both', async () => {
        await start();
        failSaves = true;
        await store().addTask('Call', { assignedTo: 'Ada' });
        await expect(flushPendingSave()).rejects.toThrow('disk full');
        expect([stored.tasks, stored.people]).toEqual([[], []]);

        failSaves = false;
        await store().retryPersistence();
        expect(stored.tasks.map((task) => task.assignedTo)).toEqual(['Ada']);
        expect(stored.people!.map((person) => person.name)).toEqual(['Ada']);
    });
});

describe('a new name through the shared phone host, as the Android app calls it', () => {
    const at = '2026-09-01T00:00:00.000Z';
    const seededTask: Task = { id: 'call', title: 'Call', status: 'inbox', tags: [], contexts: [], createdAt: at, updatedAt: at, rev: 1, revBy: 'device-a' };
    const names = () => useTaskStore.getState().people.map((person) => person.name);
    const expectSavedPerson = async (sqlite: Awaited<ReturnType<typeof openSqliteHost>>, name: string) => {
        expect(names()).toEqual([name]);
        await flushPendingSave();
        expect(await sqlite.sql('SELECT name, rev FROM people')).toEqual([{ name, rev: 1 }]);
        expect(await sqlite.sql('SELECT assignedTo FROM tasks WHERE assignedTo IS NOT NULL')).toEqual([{ assignedTo: name }]);
    };

    it('Quick Add', async () => {
        const sqlite = await openSqliteHost({});
        try {
            const { options } = value(sqlite.host.openQuickCapture());
            value(await sqlite.host.submitQuickCapture({ text: 'Call %John', options, captureId: requestId() }));
            await expectSavedPerson(sqlite, 'John');
        } finally { await sqlite.close(); }
    });

    it.each([false, true])('the task editor with mergeSyncedChanges=%s', async (mergeSyncedChanges) => {
        const sqlite = await openSqliteHost({ tasks: [seededTask] });
        try {
            value(await sqlite.host.saveTaskDraft({
                id: 'call', base: { assignedTo: '' }, patch: { assignedTo: 'John' }, mergeSyncedChanges, requestId: requestId(),
            }));
            await expectSavedPerson(sqlite, 'John');
        } finally { await sqlite.close(); }
    });

    it.each([false, true])('Delegate in Process Inbox with mergeSyncedChanges=%s', async (mergeSyncedChanges) => {
        const sqlite = await openSqliteHost({ tasks: [seededTask] });
        try {
            const started = value(sqlite.host.startInboxProcessing({ mode: 'quick', mergeSyncedChanges }));
            const target = { sessionId: started.sessionId!, taskId: started.view!.taskId };
            const choose = async (step: string, choice: string) => value(await sqlite.host.commitInboxProcessingStep({
                ...target, step, decision: { choice }, requestId: requestId(),
            }));
            const delegate = await choose(started.view!.step, 'delegate');
            const step = delegate.view!.step;
            value(sqlite.host.getInboxProcessingStep({ ...target, step, edit: { type: 'set', field: 'delegateWho', value: 'John' } }));
            await choose(step, 'fileIt');
            await expectSavedPerson(sqlite, 'John');
        } finally { await sqlite.close(); }
    });
});
