import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    applyPendingChecklist,
    parsePendingCapture,
    drainPendingCaptureQueue,
    type PendingCaptureDrainDeps,
    type PendingCaptureQueuePort,
    type PendingCaptureRecordPort,
    type PendingChecklist,
} from './pending-captures';
import { flushPendingSave, resetForTests, setStorageAdapter, useTaskStore } from './store';
import { runSyncStoreSave } from './store-write-gate';
import type { AppData, Task } from './types';


const CAPTURE_ID = '0b6f1c4e-7a3d-4c55-9e21-4f7a8a1d2c01';
const INTENT_ID = '5c2e9d10-3b4a-4f6e-8d7c-1a2b3c4d5e6f';
const AUDIO_ID = '22222222-2222-4abc-8def-222222222222';

const task = (id: string, props: Partial<Task> = {}): Task => ({
    id,
    title: `Task ${id}`,
    status: 'next',
    tags: [],
    contexts: [],
    createdAt: '2026-09-01T12:00:00.000Z',
    updatedAt: '2026-09-01T12:00:00.000Z',
    ...props,
} as Task);


function fakeQueue(files: Record<string, unknown>) {
    const stored = new Map(Object.entries(files).map(([name, body]) => [name, typeof body === 'string' ? body : JSON.stringify(body)]));
    const failDelete = new Set<string>();
    const port: PendingCaptureQueuePort = {
        list: vi.fn(async () => [...stored.keys()]),
        read: vi.fn(async (name: string) => {
            const body = stored.get(name);
            if (body === undefined) throw new Error('missing file');
            return body;
        }),
        delete: vi.fn(async (name: string) => {
            if (failDelete.delete(name)) throw new Error('killed before the delete');
            stored.delete(name);
        }),
    };
    return { port, stored, failDelete };
}


let saved: () => AppData;

let lastApplied: PendingCaptureRecordPort;

async function openStore(tasks: Task[]) {
    await flushPendingSave();
    resetForTests();
    let persisted: AppData = { tasks, projects: [], sections: [], areas: [], people: [], settings: { deviceId: 'queue-test' } };
    saved = () => persisted;
    let record: string | null = null;
    lastApplied = { read: async () => record, write: async (value) => { record = value; } };
    setStorageAdapter({
        getData: async () => structuredClone(persisted),
        saveData: async (data) => { persisted = structuredClone(data); },
    });
    useTaskStore.setState({
        _allTasks: [], _allProjects: [], _allSections: [], _allAreas: [], _allPeople: [],
        settings: {}, error: null, persistenceFailure: null, isLoading: false, editLockCount: 0, lastDataChangeAt: 0,
    } as never);
    await useTaskStore.getState().fetchData({ silent: true });
}


async function restartStore() {
    await flushPendingSave();
    useTaskStore.setState({ _allTasks: [], _allProjects: [], _allSections: [], _allAreas: [], _allPeople: [], settings: {} });
    await useTaskStore.getState().fetchData({ silent: true });
}

function storeDeps(queue: PendingCaptureQueuePort, extra: Partial<PendingCaptureDrainDeps> = {}): PendingCaptureDrainDeps {
    const { addTask, updateTask, addProject, projects, areas, tasks, people, settings } = useTaskStore.getState();
    return {
        addTask, updateTask, addProject, projects, areas, tasks, people, settings,
        getTasks: () => useTaskStore.getState()._allTasks,
        flushPendingSave,
        queue,
        lastApplied,
        log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        ...extra,
    };
}

const storeData = () => {
    const state = useTaskStore.getState();
    return [state._allTasks, state._allProjects, state._allAreas, state._allPeople, state.settings];
};

afterEach(async () => {
    await flushPendingSave();
    resetForTests();
});

describe('Watch checklist delivery', () => {
    const milk = { id: 'same', title: 'Milk', isCompleted: false };
    const eggs = { id: 'same', title: 'Eggs', isCompleted: false };
    const command = (overrides: Partial<PendingChecklist> = {}): PendingChecklist => ({
        kind: 'checklist', id: CAPTURE_ID, source: 'apple-watch', taskId: 'shopping',
        taskCreatedAt: '2026-09-01T12:00:00.000Z', createdAt: '2026-10-07T12:00:00.000Z',
        itemId: milk.id, itemTitle: milk.title, isCompleted: true, ...overrides,
    });

    it('preserves reordered/phone-added rows, survives restart and does not replay over a phone edit', async () => {
        await openStore([task('shopping', { checklist: [eggs, milk, { id: 'rice', title: 'Rice', isCompleted: false }] })]);
        const queue = fakeQueue({ 'a.json': command() });
        queue.failDelete.add('a.json');
        const settle = vi.fn(async () => {
            expect(saved().tasks[0].checklist?.[1].isCompleted).toBe(true);
        });
        await drainPendingCaptureQueue(storeDeps(queue.port, { settleWatchChecklist: settle }));
        expect(saved().tasks[0].checklist?.map((item) => item.title)).toEqual(['Eggs', 'Milk', 'Rice']);
        await restartStore();
        await useTaskStore.getState().updateTask('shopping', { checklist: [eggs, milk] });
        await flushPendingSave();
        await drainPendingCaptureQueue(storeDeps(queue.port, { settleWatchChecklist: async () => undefined }));
        expect(useTaskStore.getState().tasks[0].checklist?.[1].isCompleted).toBe(false);
        expect(queue.stored.size).toBe(0);
    });

    it('orders rapid check/uncheck per item without discarding another item', async () => {
        await openStore([task('shopping', { checklist: [milk, eggs] })]);
        const settle = vi.fn(async () => undefined);
        const queue = fakeQueue({
            'first.json': command(),
            'later.json': command({ id: INTENT_ID, createdAt: '2026-10-07T12:00:02.000Z', isCompleted: false }),
        });
        await drainPendingCaptureQueue(storeDeps(queue.port, { settleWatchChecklist: settle }));
        queue.stored.set('delayed.json', JSON.stringify(command({ id: AUDIO_ID, itemTitle: 'Eggs', createdAt: '2026-10-07T12:00:01.000Z' })));
        queue.stored.set('old.json', JSON.stringify(command()));
        await drainPendingCaptureQueue(storeDeps(queue.port, { settleWatchChecklist: settle }));
        expect(saved().tasks[0].checklist?.map((item) => item.isCompleted)).toEqual([false, true]);
        expect(settle).toHaveBeenCalledWith(CAPTURE_ID, 'stale');
    });

    it('ticks the item on the list a sync save published while the delivery waited, keeping its new item', async () => {
        await openStore([task('shopping', { checklist: [milk] })]);
        let release!: () => void;
        const held = new Promise<void>((resolve) => { release = resolve; });
        const rice = { id: 'rice', title: 'Rice', isCompleted: false };
        const save = runSyncStoreSave(async () => {
            await held;
            useTaskStore.setState((state) => ({ _allTasks: state._allTasks.map((row) => ({ ...row, rev: 3, checklist: [milk, rice] })) }));
        });
        const applied = applyPendingChecklist(command(), storeDeps(fakeQueue({}).port));
        release();
        await save;
        expect(await applied).toBe('applied');
        expect(useTaskStore.getState()._tasksById.get('shopping')?.checklist).toEqual([{ ...milk, isCompleted: true }, rice]);
    });

    it('rejects ambiguous, renamed, removed and terminal items', async () => {
        for (const props of [
            { checklist: [milk, milk] }, { checklist: [eggs] }, { checklist: [] },
            { checklist: [milk], deletedAt: '2026-10-07' },
            { checklist: [milk], status: 'archived' as const },
            { checklist: [milk], createdAt: '2026-09-02T12:00:00.000Z' },
        ]) {
            await openStore([task('shopping', props)]);
            const updateTask = vi.fn(async () => undefined);
            expect(await applyPendingChecklist(command(), { ...storeDeps(fakeQueue({}).port), updateTask })).not.toBe('applied');
            expect(updateTask).not.toHaveBeenCalled();
        }
        expect(parsePendingCapture(JSON.stringify(command({ isCompleted: 'true' as never })))).toBeNull();
    });

    it('follows list completion/reopening while ordinary tasks retain status', async () => {
        for (const taskMode of ['list', 'task'] as const) {
            await openStore([task('shopping', { checklist: [milk], taskMode })]);
            await applyPendingChecklist(command(), storeDeps(fakeQueue({}).port));
            expect(useTaskStore.getState().tasks[0].status).toBe(taskMode === 'list' ? 'done' : 'next');
            await applyPendingChecklist(command({ isCompleted: false }), storeDeps(fakeQueue({}).port));
            expect(useTaskStore.getState().tasks[0].status).toBe('next');
        }
    });

    it('does not acknowledge before save and ordering persistence; retries the same command', async () => {
        await openStore([task('shopping', { checklist: [milk] })]);
        const queue = fakeQueue({ 'a.json': command() });
        const settle = vi.fn(async () => undefined);
        await drainPendingCaptureQueue(storeDeps(queue.port, {
            settleWatchChecklist: settle, flushPendingSave: async () => { throw new Error('disk full'); },
        }));
        expect(settle).not.toHaveBeenCalled();
        expect(queue.stored.size).toBe(1);
        await drainPendingCaptureQueue(storeDeps(queue.port, { settleWatchChecklist: settle }));
        expect(settle).toHaveBeenCalledWith(CAPTURE_ID, 'applied');
        expect(queue.stored.size).toBe(0);
    });

    it('advances a recurring list once and never applies its delayed uncheck to the next occurrence', async () => {
        await openStore([task('shopping', { checklist: [milk], taskMode: 'list', recurrence: { rule: 'daily' }, dueDate: '2026-10-07' })]);
        const deps = storeDeps(fakeQueue({}).port);
        expect(await applyPendingChecklist(command(), deps)).toBe('applied');
        await flushPendingSave();
        const count = useTaskStore.getState()._allTasks.length;
        expect(count).toBe(2);
        expect(await applyPendingChecklist(command(), deps)).toBe('applied');
        expect(await applyPendingChecklist(command({ isCompleted: false }), deps)).toBe('terminal');
        expect(useTaskStore.getState()._allTasks).toHaveLength(count);
        expect(useTaskStore.getState()._allTasks.find((item) => item.id !== 'shopping')?.checklist?.[0].isCompleted).toBe(false);
    });

    it('retains commands on ordering-record failure and stops later commands from overtaking', async () => {
        await openStore([task('shopping', { checklist: [milk, eggs] })]);
        const queue = fakeQueue({ 'a.json': command(), 'b.json': command({ id: INTENT_ID, itemTitle: 'Eggs', createdAt: '2026-10-07T12:00:01.000Z' }) });
        const settle = vi.fn(async () => undefined);
        await drainPendingCaptureQueue(storeDeps(queue.port, {
            settleWatchChecklist: settle,
            lastApplied: { read: lastApplied.read, write: async () => { throw new Error('record unavailable'); } },
        }));
        expect(settle).not.toHaveBeenCalled();
        expect(queue.stored.size).toBe(2);
        expect(saved().tasks[0].checklist?.[1].isCompleted).toBe(false);
        await drainPendingCaptureQueue(storeDeps(queue.port, { settleWatchChecklist: settle }));
        expect(saved().tasks[0].checklist?.every((item) => item.isCompleted)).toBe(true);
        expect(queue.stored.size).toBe(0);
    });
});

describe('drainPendingCaptureQueue', () => {
    const items = {
        [`${CAPTURE_ID}.json`]: { id: CAPTURE_ID, title: 'From the dialog', source: 'android-quick-capture' },
        [`${INTENT_ID}.json`]: { kind: 'text', id: INTENT_ID, title: 'Dictated #errands', source: 'android-capture-intent' },
        'c.json': { kind: 'complete', id: 'c1', taskId: 'open', completedAt: '2026-09-02T08:00:00.000Z', source: 'android-widget' },
        'd.json': { kind: 'defer', id: 'd1', taskId: 'later', startDate: '2026-09-20', source: 'apple-watch' },
    };

    it('stores each capture, text, check-off and defer once, and a replay of the same files writes nothing', async () => {
        await openStore([task('open'), task('later')]);
        const queue = fakeQueue(items);

        expect(await drainPendingCaptureQueue(storeDeps(queue.port))).toBe(4);

        const tasks = useTaskStore.getState()._allTasks;
        expect(tasks.filter((entry) => entry.id === CAPTURE_ID)).toMatchObject([{ title: 'From the dialog', status: 'inbox' }]);
        expect(tasks.filter((entry) => entry.id === INTENT_ID)).toMatchObject([{ title: 'Dictated', tags: ['#errands'], status: 'inbox' }]);
        expect(tasks.find((entry) => entry.id === 'open')).toMatchObject({ status: 'done', completedAt: '2026-09-02T08:00:00.000Z' });
        expect(tasks.find((entry) => entry.id === 'later')?.startTime).toBe('2026-09-20');
        expect(tasks).toHaveLength(4);
        expect(queue.stored.size).toBe(0);
        expect(saved().tasks).toHaveLength(4);


        const replay = fakeQueue(items);
        const before = storeData();
        expect(await drainPendingCaptureQueue(storeDeps(replay.port))).toBe(4);
        expect(storeData()).toEqual(before);
        storeData().forEach((entry, index) => expect(entry).toBe(before[index]));
        expect(replay.stored.size).toBe(0);
    });

    it('does not duplicate a capture or repeat a check-off when the app died between the save and the delete', async () => {
        await openStore([task('open'), task('later')]);
        const queue = fakeQueue(items);
        for (const name of Object.keys(items)) queue.failDelete.add(name);

        expect(await drainPendingCaptureQueue(storeDeps(queue.port))).toBe(0);
        expect(queue.stored.size).toBe(4);
        expect(saved().tasks).toHaveLength(4);

        await restartStore();
        const before = storeData();
        expect(await drainPendingCaptureQueue(storeDeps(queue.port))).toBe(4);

        storeData().forEach((entry, index) => expect(entry).toBe(before[index]));
        const tasks = useTaskStore.getState()._allTasks;
        expect(tasks.filter((entry) => entry.id === CAPTURE_ID)).toHaveLength(1);
        expect(tasks.filter((entry) => entry.id === INTENT_ID)).toHaveLength(1);
        expect(tasks).toHaveLength(4);
        expect(queue.stored.size).toBe(0);
    });

    it('keeps a file whose save did not become durable, and drains it once the save recovers', async () => {
        await openStore([]);
        const queue = fakeQueue({ [`${CAPTURE_ID}.json`]: items[`${CAPTURE_ID}.json`] });
        const failingFlush = vi.fn(async () => { throw new Error('disk full'); });

        expect(await drainPendingCaptureQueue(storeDeps(queue.port, { flushPendingSave: failingFlush }))).toBe(0);
        expect(queue.stored.size).toBe(1);
        expect(queue.port.delete).not.toHaveBeenCalled();

        expect(await drainPendingCaptureQueue(storeDeps(queue.port))).toBe(1);
        expect(useTaskStore.getState()._allTasks.filter((entry) => entry.id === CAPTURE_ID)).toHaveLength(1);
        expect(queue.stored.size).toBe(0);
    });

    describe('a capture that makes a +Project', () => {
        const liveProjects = () => useTaskStore.getState()._allProjects.filter((project) => !project.deletedAt);
        const renameTrip = async () => {
            const trip = liveProjects().find((project) => project.title === 'Trip')!;
            await useTaskStore.getState().updateProject(trip.id, { title: 'Journey' });
        };

        it('replayed after its task was stored, writes nothing, even after the project was renamed', async () => {
            await openStore([]);
            const queue = fakeQueue({ [`${CAPTURE_ID}.json`]: { id: CAPTURE_ID, title: 'Buy milk +Trip', source: 'android-quick-capture' } });
            queue.failDelete.add(`${CAPTURE_ID}.json`);

            expect(await drainPendingCaptureQueue(storeDeps(queue.port))).toBe(0);
            await renameTrip();
            await restartStore();
            const before = storeData();

            expect(await drainPendingCaptureQueue(storeDeps(queue.port))).toBe(1);
            storeData().forEach((entry, index) => expect(entry).toBe(before[index]));
            expect(liveProjects().map((project) => project.title)).toEqual(['Journey']);
            expect(queue.stored.size).toBe(0);
        });

        it('replayed after its task save failed, takes the project it made, renamed since, and makes no second one', async () => {
            await openStore([]);
            const queue = fakeQueue({ [`${CAPTURE_ID}.json`]: { id: CAPTURE_ID, title: 'Buy milk +Trip', source: 'android-quick-capture' } });
            const refuseTask = vi.fn(async () => ({ success: false, error: 'store unavailable' }));

            expect(await drainPendingCaptureQueue(storeDeps(queue.port, { addTask: refuseTask }))).toBe(0);
            expect(liveProjects().map((project) => project.title)).toEqual(['Trip']);
            await renameTrip();

            expect(await drainPendingCaptureQueue(storeDeps(queue.port))).toBe(1);
            const [journey] = liveProjects();
            expect(liveProjects().map((project) => project.title)).toEqual(['Journey']);
            expect(useTaskStore.getState()._allTasks.find((entry) => entry.id === CAPTURE_ID)).toMatchObject({ title: 'Buy milk', projectId: journey.id });
        });

        it('replayed after the project it made was deleted, makes no project and keeps its verbatim title', async () => {
            await openStore([]);
            const queue = fakeQueue({ [`${CAPTURE_ID}.json`]: { id: CAPTURE_ID, title: 'Buy milk +Trip', source: 'android-quick-capture' } });
            const refuseTask = vi.fn(async () => ({ success: false, error: 'store unavailable' }));
            const allProjects = () => useTaskStore.getState()._allProjects;

            expect(await drainPendingCaptureQueue(storeDeps(queue.port, { addTask: refuseTask, getProjects: allProjects }))).toBe(0);
            await useTaskStore.getState().deleteProject(liveProjects()[0].id);

            expect(await drainPendingCaptureQueue(storeDeps(queue.port, { getProjects: allProjects }))).toBe(1);
            expect(liveProjects()).toEqual([]);
            expect(new Set(allProjects().map((project) => project.id)).size).toBe(allProjects().length);
            expect(useTaskStore.getState()._allTasks.find((entry) => entry.id === CAPTURE_ID)).toMatchObject({ title: 'Buy milk +Trip' });
            expect(useTaskStore.getState()._allTasks.find((entry) => entry.id === CAPTURE_ID)?.projectId).toBeUndefined();
        });
    });

    it('files captures in the order they were made, not in the order of their random file names', async () => {
        await openStore([]);
        const line = (id: string, title: string, createdAt?: string) => ({
            [`${id}.json`]: { id, title, source: 'android-quick-capture', ...(createdAt ? { createdAt } : {}) },
        });
        const queue = fakeQueue({
            ...line('b7c1', 'Bread', '2026-12-27T13:00:00.001Z'),
            ...line('1f02', 'Eggs', '2026-12-27T13:00:00.002Z'),
            ...line('0a00', 'No time'),
            ...line('e9d4', 'Milk', '2026-12-27T13:00:00.000Z'),
        });

        expect(await drainPendingCaptureQueue(storeDeps(queue.port))).toBe(4);

        expect(useTaskStore.getState()._allTasks.map((entry) => entry.title)).toEqual(['Milk', 'Bread', 'Eggs', 'No time']);
        expect(queue.stored.size).toBe(0);
    });

    it('leaves audio and Pomodoro items in the queue untouched without their host ports', async () => {
        await openStore([task('open')]);
        const queue = fakeQueue({
            [`${AUDIO_ID}.json`]: {
                kind: 'audio', id: AUDIO_ID, source: 'android-quick-capture',
                audioPath: `file:///data/files/quick-capture-audio/${AUDIO_ID}.wav`,
            },

            'bad-audio.json': { kind: 'audio', id: 'not-a-uuid', audioPath: 'file:///etc/passwd', source: 'android-quick-capture' },
            'timer.json': { kind: 'pomodoro', id: 'p1', action: 'start', taskId: 'open', source: 'apple-watch' },
            'z.json': { id: 'shortcut-1', title: 'Still drained' },
        });
        const before = useTaskStore.getState()._allTasks;

        expect(await drainPendingCaptureQueue(storeDeps(queue.port))).toBe(1);

        expect([...queue.stored.keys()].sort()).toEqual([`${AUDIO_ID}.json`, 'bad-audio.json', 'timer.json']);
        expect(queue.port.delete).toHaveBeenCalledTimes(1);
        expect(queue.port.delete).toHaveBeenCalledWith('z.json');
        const added = useTaskStore.getState()._allTasks.filter((entry) => !before.includes(entry));
        expect(added.map((entry) => entry.title)).toEqual(['Still drained']);
    });

    it('reads nothing when the queue directory does not exist, and logs a list failure without throwing', async () => {
        await openStore([]);
        const missing: PendingCaptureQueuePort = { list: vi.fn(async () => null), read: vi.fn(), delete: vi.fn() };
        expect(await drainPendingCaptureQueue(storeDeps(missing))).toBe(0);
        expect(missing.read).not.toHaveBeenCalled();

        const broken: PendingCaptureQueuePort = { list: vi.fn(async () => { throw new Error('io'); }), read: vi.fn(), delete: vi.fn() };
        const deps = storeDeps(broken);
        expect(await drainPendingCaptureQueue(deps)).toBe(0);
        expect(deps.log.error).toHaveBeenCalledWith(expect.any(Error), { scope: 'shortcuts', extra: { message: 'Failed to read pending captures' } });
    });
});


describe('Android automation capture links', () => {
    const text = 'Review doc /link:file://host/share/doc.txt';

    it('keeps a network-share link from another app as plain text', async () => {
        await openStore([]);
        const queue = fakeQueue({ [`${CAPTURE_ID}.json`]: { id: CAPTURE_ID, title: text, source: 'android-capture-intent' } });
        await drainPendingCaptureQueue(storeDeps(queue.port));
        expect(saved().tasks).toHaveLength(1);
        expect(saved().tasks[0].title).toBe(text);
        expect(saved().tasks[0].attachments ?? []).toEqual([]);
        expect(queue.stored.size).toBe(0);
    });

    it('still attaches the link when a person types it in quick capture', async () => {
        await openStore([]);
        const queue = fakeQueue({ [`${CAPTURE_ID}.json`]: { id: CAPTURE_ID, title: text, source: 'android-quick-capture' } });
        await drainPendingCaptureQueue(storeDeps(queue.port));
        expect(saved().tasks[0]).toMatchObject({ title: 'Review doc', attachments: [{ kind: 'link', uri: 'file://host/share/doc.txt' }] });
    });
});

describe('Android capture description persistence', () => {
    it('emits a content-free receipt after a new noted text capture is durable', async () => {
        await openStore([]);
        const queue = fakeQueue({ [`${CAPTURE_ID}.json`]: {
            id: CAPTURE_ID, title: 'Private title', note: 'Private note', source: 'android-quick-capture',
        } });
        const deps = storeDeps(queue.port);
        await drainPendingCaptureQueue(deps);
        expect(saved().tasks[0].description).toBe('Private note');
        expect(queue.stored.size).toBe(0);
        expect(deps.log.info).toHaveBeenCalledWith('Quick capture dialog item ingested', {
            scope: 'capture', force: true,
            extra: { releaseCheck: 'v1.3.7/quick-capture-description', kind: 'text', outcome: 'created' },
        });
    });

    it('keeps the typed description after the note command of the title', async () => {
        await openStore([]);
        const queue = fakeQueue({ [`${CAPTURE_ID}.json`]: {
            id: CAPTURE_ID, title: 'Buy milk /note:the blue one', note: 'From the shop in town', source: 'android-quick-capture',
        } });
        await drainPendingCaptureQueue(storeDeps(queue.port));
        expect(saved().tasks[0]).toMatchObject({ title: 'Buy milk', description: 'the blue one\nFrom the shop in town' });
    });

    it('starts title lookup once when a saved URL survives a queue cleanup retry', async () => {
        await openStore([]);
        const title = 'https://example.org/article';
        const file = CAPTURE_ID + '.json';
        const queue = fakeQueue({ [file]: { kind: 'text', id: CAPTURE_ID, title, source: 'android-quick-capture' } });
        const onTextCaptureSaved = vi.fn();
        queue.failDelete.add(file);
        await drainPendingCaptureQueue(storeDeps(queue.port, { onTextCaptureSaved }));
        expect(onTextCaptureSaved).not.toHaveBeenCalled();
        await restartStore();
        await drainPendingCaptureQueue(storeDeps(queue.port, { onTextCaptureSaved }));
        expect(saved().tasks).toHaveLength(1);
        expect(onTextCaptureSaved).toHaveBeenCalledExactlyOnceWith(CAPTURE_ID, title);
    });

    it.each(['text', 'audio'] as const)('persists literal notes once across %s queue cleanup retry', async (kind) => {
        await openStore([]);
        const note = '- Tell @Todd\n- /due:tomorrow is supporting text';
        const queue = fakeQueue({ [`${AUDIO_ID}.json`]: {
            kind, id: AUDIO_ID, title: 'Tell Todd', note, source: 'android-quick-capture',
            ...(kind === 'audio' ? { audioPath: `file:///data/files/quick-capture-audio/${AUDIO_ID}.wav` } : {}),
        } });
        queue.failDelete.add(`${AUDIO_ID}.json`);
        const deps = storeDeps(queue.port, {
            audio: { resolvePath: (capture) => capture.audioPath, transcribe: async () => 'about the event', delete: async () => undefined },
        });
        await drainPendingCaptureQueue(deps);
        expect(saved().tasks).toHaveLength(1);
        expect(saved().tasks[0]).toMatchObject({ description: note, contexts: [] });
        expect(saved().tasks[0].dueDate).toBeUndefined();
        expect(queue.stored.size).toBe(1);
        expect(JSON.stringify(vi.mocked(deps.log.info).mock.calls)).not.toContain('v1.3.7/quick-capture-description');
        await restartStore();
        await drainPendingCaptureQueue(storeDeps(queue.port, { audio: deps.audio }));
        expect(saved().tasks).toHaveLength(1);
        expect(saved().tasks[0].description).toBe(note);
        expect(queue.stored.size).toBe(0);
    });
});


describe('Android widget capture destination', () => {
    it.each(['text', 'audio'] as const)('applies the fixed default area to queued %s captures without overriding explicit destinations', async (kind) => {
        for (const explicit of ['default', 'area', 'project'] as const) {
            await openStore([]);
            const personal = await useTaskStore.getState().addArea('Personal');
            const work = await useTaskStore.getState().addArea('Work');
            expect(personal).not.toBeNull();
            expect(work).not.toBeNull();
            const project = await useTaskStore.getState().addProject('Launch', undefined, { areaId: work!.id });
            await useTaskStore.getState().updateSettings({ gtd: { defaultAreaMode: 'fixed', defaultAreaId: personal!.id } });
            const queue = fakeQueue({ [`${AUDIO_ID}.json`]: {
                kind, id: AUDIO_ID, title: explicit === 'area' ? 'Capture /area:Work' : explicit === 'project' && kind === 'audio' ? 'Capture +Launch' : 'Capture',
                ...(explicit === 'project' ? { project: 'Launch' } : {}),
                source: 'android-quick-capture',
                ...(kind === 'audio' ? { audioPath: `file:///owned/${AUDIO_ID}.wav` } : {}),
            } });
            const deps = storeDeps(queue.port, { audio: {
                resolvePath: (capture) => capture.audioPath,
                transcribe: async () => 'Transcript', delete: async () => undefined,
            } });
            expect(await drainPendingCaptureQueue(deps)).toBe(1);
            expect(saved().tasks[0].areaId).toBe(explicit === 'project' ? undefined : explicit === 'area' ? work!.id : personal!.id);
            expect(deps.log.info).toHaveBeenCalledWith('Android quick capture area ingested', {
                scope: 'capture', force: true, extra: {
                    releaseCheck: 'v1.3.9/android-widget-capture-area', kind,
                    destination: explicit === 'project' ? 'project' : 'area', outcome: 'created',
                },
            });
            if (explicit === 'project') expect(saved().tasks[0].projectId).toBe(project!.id);
            await restartStore();
            expect(useTaskStore.getState()._allTasks[0].areaId).toBe(saved().tasks[0].areaId);
        }
    });

    it.each(['active', 'none', 'missing'] as const)('resolves %s area preferences for a queued task', async (mode) => {
        await openStore([]);
        const area = await useTaskStore.getState().addArea('Personal');
        expect(area).not.toBeNull();
        await useTaskStore.getState().updateSettings({
            gtd: { defaultAreaMode: mode === 'missing' ? 'fixed' : mode, defaultAreaId: 'missing-area' },
            filters: { areaId: area!.id },
        });
        const queue = fakeQueue({ [`${CAPTURE_ID}.json`]: {
            kind: 'text', id: CAPTURE_ID, title: 'Capture', source: 'android-quick-capture',
        } });
        const deps = storeDeps(queue.port);
        expect(await drainPendingCaptureQueue(deps)).toBe(1);
        expect(saved().tasks[0].areaId).toBe(mode === 'active' ? area!.id : undefined);
    });

    it.each(['text', 'audio'] as const)('validates optional %s metadata without losing old or invalid captures', (kind) => {
        const body = { kind, id: CAPTURE_ID, title: 'Keep title', audioPath: 'file:///owned.wav', note: 'Keep note' };
        for (const status of ['inbox', 'next', 'waiting', 'someday']) {
            expect(parsePendingCapture(JSON.stringify({ ...body, defaultStatus: status, status })))
                .toMatchObject({ defaultStatus: status, status });
        }
        for (const invalid of ['done', 'archived', 'reference', 'NEXT', '', null, 42, {}, ['next']]) {
            const parsed = parsePendingCapture(JSON.stringify({ ...body, defaultStatus: invalid, status: invalid }));
            expect(parsed).toMatchObject({ title: 'Keep title', note: 'Keep note' });
            expect(parsed).not.toHaveProperty('defaultStatus');
            expect(parsed).not.toHaveProperty('status');
        }
        expect(parsePendingCapture(JSON.stringify(body))).not.toHaveProperty('status');
    });

    it.each(['text', 'audio'] as const)('applies fallback < default < quick syntax < explicit status to %s captures', async (kind) => {
        for (const [defaultStatus, status, syntax, expected] of [
            [undefined, undefined, '', 'inbox'],
            ['next', undefined, '', 'next'],
            ['waiting', undefined, '', 'waiting'],
            ['someday', undefined, '', 'someday'],
            ['waiting', undefined, '/next', 'next'],
            ['someday', 'inbox', '/next', 'inbox'],
            ['inbox', 'inbox', '/next', 'inbox'],
            ['next', 'waiting', '/next', 'waiting'],
            ['next', undefined, '/due:INVALID_DATE', 'next'],
            ['next', 'someday', '/due:INVALID_DATE', 'someday'],
        ] as const) {
            await openStore([]);
            const title = `Capture ${syntax}`.trim();
            const queue = fakeQueue({ [`${AUDIO_ID}.json`]: {
                kind, id: AUDIO_ID, title, defaultStatus, status, source: 'android-quick-capture',
                ...(kind === 'audio' ? { audioPath: `file:///owned/${AUDIO_ID}.wav` } : {}),
            } });
            const deps = storeDeps(queue.port, { audio: {
                resolvePath: (capture) => capture.audioPath,
                transcribe: async () => 'Transcript', delete: async () => undefined,
            } });
            expect(await drainPendingCaptureQueue(deps)).toBe(1);
            expect(saved().tasks).toHaveLength(1);
            expect(saved().tasks[0].status).toBe(expected);
            expect(deps.log.info).toHaveBeenCalledWith('Android quick capture destination ingested', {
                scope: 'capture', force: true, extra: {
                    releaseCheck: 'v1.3.7/android-widget-capture-status', kind, destination: expected,
                    selection: status ? 'explicit' : 'default', outcome: 'created',
                },
            });
        }
    });

    it.each(['text', 'audio'] as const)('keeps the %s destination through failed ingestion and cleanup replay', async (kind) => {
        await openStore([]);
        const queue = fakeQueue({ [`${AUDIO_ID}.json`]: {
            kind, id: AUDIO_ID, title: 'Capture /next', source: 'android-quick-capture',
            defaultStatus: 'someday', status: 'waiting', audioPath: `file:///owned/${AUDIO_ID}.wav`,
        } });
        const audio = { resolvePath: (capture: { audioPath: string }) => capture.audioPath, transcribe: vi.fn(async () => 'Transcript'), delete: vi.fn(async () => undefined) };
        expect(await drainPendingCaptureQueue(storeDeps(queue.port, { audio, addTask: async () => ({ success: false }) }))).toBe(0);
        expect(queue.stored.size).toBe(1);
        queue.failDelete.add(`${AUDIO_ID}.json`);
        expect(await drainPendingCaptureQueue(storeDeps(queue.port, { audio }))).toBe(0);
        expect(saved().tasks[0].status).toBe('waiting');
        await restartStore();
        await useTaskStore.getState().updateTask(AUDIO_ID, { status: 'someday' });
        await flushPendingSave();
        const replay = storeDeps(queue.port, { audio });
        expect(await drainPendingCaptureQueue(replay)).toBe(1);
        expect(saved().tasks).toHaveLength(1);
        expect(saved().tasks[0].status).toBe('someday');
        expect(replay.log.info).toHaveBeenCalledWith('Android quick capture destination ingested', expect.objectContaining({
            extra: expect.objectContaining({ destination: 'someday', outcome: 'already-created' }),
        }));
    });
});


describe('admitted capture destinations', () => {
    it.each(['text', 'audio'] as const)('keeps the admitted %s destination despite defaults and conflicting syntax', async kind => {
        await openStore([]);
        const area = await useTaskStore.getState().addArea('Original');
        const other = await useTaskStore.getState().addArea('Later');
        const project = await useTaskStore.getState().addProject('Conflicting');
        await useTaskStore.getState().updateSettings({ gtd: { defaultAreaMode: 'fixed', defaultAreaId: other!.id } });
        const queue = fakeQueue({ [`${AUDIO_ID}.json`]: { kind, id: AUDIO_ID, source: 'android-quick-capture',
            title: 'Capture +Conflicting', destination: { kind: 'area', id: area!.id },
            ...(kind === 'audio' ? { audioPath: `file:///owned/${AUDIO_ID}.wav` } : {}) } });
        const audio = { resolvePath: (capture: { audioPath: string }) => capture.audioPath,
            transcribe: vi.fn(async () => 'Transcript +Brand new'), delete: vi.fn(async () => undefined) };
        expect(await drainPendingCaptureQueue(storeDeps(queue.port, { audio }))).toBe(1);
        expect(saved().tasks[0]).toMatchObject({ areaId: area!.id, status: 'inbox' });
        expect(saved().tasks[0].projectId).toBeUndefined();
        expect(saved().projects.map(row => row.id)).toEqual([project!.id]);
    });

    it.each(['text', 'audio'] as const)('files a %s capture with a deleted target without it, once', async kind => {
        await openStore([]);
        const queue = fakeQueue({ [`${AUDIO_ID}.json`]: { kind, id: AUDIO_ID, source: 'android-quick-capture', title: 'Capture',
            destination: { kind: 'project', id: 'deleted' }, ...(kind === 'audio' ? { audioPath: `file:///owned/${AUDIO_ID}.wav` } : {}) } });
        const audio = { resolvePath: (capture: { audioPath: string }) => capture.audioPath,
            transcribe: vi.fn(async () => 'Transcript'), delete: vi.fn(async () => undefined) };
        const deps = storeDeps(queue.port, { audio });
        expect(await drainPendingCaptureQueue(deps)).toBe(1);
        expect(queue.stored.size).toBe(0);
        expect(saved().tasks).toHaveLength(1);
        expect(saved().tasks[0]).toMatchObject({ id: AUDIO_ID, status: 'inbox' });
        expect(saved().tasks[0].projectId).toBeUndefined();
        expect(deps.log.warn).toHaveBeenCalledWith('Capture filed without its destination', expect.objectContaining({
            extra: { releaseCheck: 'v1.4.1/widget-capture-unfiled', kind, outcome: 'destination-unavailable' } }));
        expect(await drainPendingCaptureQueue(storeDeps(queue.port, { audio }))).toBe(0);
        expect(saved().tasks).toHaveLength(1);
    });

    it.each([['text', 'area'], ['audio', 'area'], ['text', 'section'], ['audio', 'section']] as const)(
        'files a %s capture whose date command is rejected into its %s, keeping the typed text, status and note', async (kind, target) => {
            await openStore([]);
            const area = await useTaskStore.getState().addArea('Home');
            const project = await useTaskStore.getState().addProject('Launch', '#123456');
            const section = await useTaskStore.getState().addSection(project!.id, 'Planning');
            const destination = target === 'area' ? { kind: 'area', id: area!.id } : { kind: 'project', id: project!.id, sectionId: section!.id };
            const typed = 'Call the bank /due: tomorrow 22h';
            const queue = fakeQueue({ [`${AUDIO_ID}.json`]: { kind, id: AUDIO_ID, source: 'android-quick-capture', destination,
                status: 'next', note: 'Ask about fees', ...(kind === 'audio' ? { audioPath: `file:///owned/${AUDIO_ID}.wav` } : { title: typed }) } });
            const audio = { resolvePath: (capture: { audioPath: string }) => capture.audioPath,
                transcribe: vi.fn(async () => typed), delete: vi.fn(async () => undefined) };
            const deps = storeDeps(queue.port, { audio, getSections: () => useTaskStore.getState().sections });
            expect(await drainPendingCaptureQueue(deps)).toBe(1);
            expect(queue.stored.size).toBe(0);
            const filed = saved().tasks.find(row => row.id === AUDIO_ID)!;
            expect(filed).toMatchObject({ title: typed, status: 'next', description: 'Ask about fees',
                ...(target === 'area' ? { areaId: area!.id } : { projectId: project!.id, sectionId: section!.id }) });
            expect(filed.dueDate).toBeUndefined();
            expect(deps.log.warn).toHaveBeenCalledWith('Capture filed in its destination with a rejected date', expect.objectContaining({
                extra: { releaseCheck: 'v1.4.1/widget-capture-unfiled', kind, outcome: 'date-rejected', destination: destination.kind } }));
        });

    it('files a malformed snapshot without it and freezes the area for an explicit new-project intent', async () => {
        await openStore([]);
        const area = await useTaskStore.getState().addArea('Original');
        const queue = fakeQueue({ [`${CAPTURE_ID}.json`]: { kind: 'text', id: CAPTURE_ID, title: 'Capture',
            destination: { kind: 'none', id: 'invalid' } }, [`${AUDIO_ID}.json`]: { kind: 'text', id: AUDIO_ID, title: 'Capture +Ignored',
            destination: { kind: 'area', id: area!.id }, projectToCreate: { title: 'Intended' } } });
        expect(await drainPendingCaptureQueue(storeDeps(queue.port))).toBe(2);
        expect(queue.stored.size).toBe(0);
        expect(saved().projects).toHaveLength(1);
        expect(saved().projects[0]).toMatchObject({ title: 'Intended', areaId: area!.id });
        expect(saved().tasks.find(row => row.id === AUDIO_ID)?.projectId).toBe(saved().projects[0].id);
        expect(saved().tasks.find(row => row.id === CAPTURE_ID)).toMatchObject({ title: 'Capture', status: 'inbox' });
    });
});
