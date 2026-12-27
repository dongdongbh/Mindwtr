import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createNativeHostContract, type NativeHostResult, type NativeInboxProcessingView } from './native-host-contract';
import { flushPendingSave, resetForTests, setStorageAdapter, useTaskStore } from './store';
import type { ProcessInboxDraftEdit, ProcessInboxMode } from './process-inbox-model';
import type { AppData, Task } from './types';
import { generateUUID } from './uuid';

const T0 = '2026-09-01T00:00:00.000Z';
const inboxTask = (id: string, title: string, order: number): Task => ({
    id, title, status: 'inbox', contexts: [], tags: [], createdAt: `2026-09-01T00:00:0${order}.000Z`, updatedAt: T0, rev: 1, revBy: 'phone',
});
const ok = <T,>(result: NativeHostResult<T>): T => {
    if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
    return result.value;
};
const wire = <T,>(value: T): T => JSON.parse(JSON.stringify(value));

type StepInput = { edit?: ProcessInboxDraftEdit; mode?: ProcessInboxMode; reload?: boolean };

let durable: AppData;
let diskFull = false;
let host: ReturnType<typeof createNativeHostContract>;

const boot = async () => {
    await flushPendingSave();
    resetForTests();
    useTaskStore.setState({ tasks: [], _allTasks: [], projects: [], _allProjects: [], sections: [], _allSections: [], areas: [], people: [], persistenceFailure: null });
    host = createNativeHostContract();
    expect(await host.activate({ writeSafetyReady: true })).toMatchObject({ ok: true });
    await flushPendingSave();
};
const seed = async (first: Partial<Task> = {}) => {
    await flushPendingSave();
    const row = { createdAt: T0, updatedAt: T0 };
    durable = {
        tasks: [{ ...inboxTask('inbox-a', 'Call the plumber', 0), ...first }, inboxTask('inbox-b', 'Plan the trip', 1), inboxTask('inbox-c', 'Read the book', 2)],
        projects: ['p1', 'p2'].map((id) => ({ id, title: `Project ${id}`, status: 'active', color: '#000000', order: 0, tagIds: [], ...row })),
        sections: [['s1', 'p1'], ['s2', 'p2']].map(([id, projectId]) => ({ id: id!, projectId: projectId!, title: id!, order: 0, ...row })),
        areas: ['ar1', 'ar2'].map((id) => ({ id, name: id, color: '#000000', order: 0, ...row })),
        people: [],
        settings: { deviceId: 'phone', gtd: { taskEditor: { hidden: [], defaultsVersion: 6 }, inboxProcessing: { scheduleEnabled: true } } },
    };
    setStorageAdapter({ getData: async () => structuredClone(durable), saveData: async (data) => {
        if (diskFull) throw new Error('disk full');
        durable = structuredClone(data);
    } });
    await boot();
};
const syncIn = async (updates: Partial<Task>) => {
    const written = await useTaskStore.getState().updateTask('inbox-a', { status: 'inbox', ...updates });
    if (!written.success) throw new Error('error' in written ? written.error : 'sync refused');
    await flushPendingSave();
};
const saved = () => useTaskStore.getState()._tasksById.get('inbox-a')!;
const start = (mode: ProcessInboxMode, extra: object = {}) => ok(host.startInboxProcessing({ mode, mergeSyncedChanges: true, ...extra })).view!;
const stored = (view: NativeInboxProcessingView, waiting: StepInput[] = []) => wire({
    taskId: view.taskId, opened: view.session!.opened, answers: view.session!.answers, mode: view.mode, draft: view.draft,
    suggestionRevision: view.suggestionRevision, waiting,
});
const resume = (record: ReturnType<typeof stored>) => host.startInboxProcessing({ mode: 'guided', mergeSyncedChanges: true, resume: record });

class Flow {
    view: NativeInboxProcessingView;
    waiting: StepInput[] = [];
    constructor(mode: ProcessInboxMode, readonly prepared = false) { this.view = start(mode); }

    step(input: StepInput) {
        this.view = ok(host.getInboxProcessingStep({ sessionId: this.view.sessionId, taskId: this.view.taskId, step: this.view.step, ...input }));
    }

    async choose(choice: string) {
        if (this.prepared) return this.choosePrepared(choice);
        const reply = ok(await host.commitInboxProcessingStep({
            sessionId: this.view.sessionId, taskId: this.view.taskId, step: this.view.step, decision: { choice }, requestId: generateUUID() }));
        if (reply.view) this.view = reply.view;
        return reply;
    }

    private async choosePrepared(choice: string) {
        const request = { sessionId: this.view.sessionId, taskId: this.view.taskId, step: this.view.step, decision: { choice }, requestId: generateUUID() };
        const plan = ok(host.inboxCommitPrepare(request));
        if (plan.kind === 'prepared') ok(await host.inboxPreparedCommit({ request, prepared: plan.prepared }));
        const reply = plan.kind === 'flow' ? plan.result : ok(host.inboxAfterCommit({ sessionId: request.sessionId, requestId: request.requestId }));
        if (reply.view) this.view = reply.view;
        return reply;
    }

    async restart(whileClosed: Partial<Task> = {}) {
        const record = stored(this.view, this.waiting);
        this.waiting = [];
        if (Object.keys(whileClosed).length > 0) await syncIn(whileClosed);
        await boot();
        this.view = ok(resume(record)).view!;
    }

    async file() {
        await this.choose('next');
        await this.choose('fileIt');
        await flushPendingSave();
        return saved();
    }
}

const shown = ({ sessionId: _session, revision: _revision, progress: _progress, suggestionRevision: _suggestions, ...view }: NativeInboxProcessingView) => wire(view);

beforeEach(() => seed());
afterEach(async () => {
    await flushPendingSave();
    resetForTests();
    vi.restoreAllMocks();
});

describe('Process Inbox opened again after a restart', () => {
    it.each([
        ['guided', []], ['guided', ['actionable']], ['guided', ['actionable', 'no', 'delegate']], ['guided', ['actionable', 'no', 'defer', 'project']],
        ['guided', ['actionable', 'no', 'back']], ['guided', ['later']], ['quick', []], ['quick', ['delegate']], ['quick', ['project']],
    ] as const)('shows the same task and step with the typed text at %s %j', async (mode, choices) => {
        const flow = new Flow(mode);
        flow.view = ok(await host.skipInboxProcessingTask({ sessionId: flow.view.sessionId, taskId: flow.view.taskId, requestId: generateUUID() })).view!;
        for (const choice of choices) await flow.choose(choice);
        for (const [field, value] of [['title', 'Typed title'], ['description', 'Typed note'], ['delegateWho', 'Alex'], ['nextAction', 'Typed action']] as const) {
            flow.step({ edit: { type: 'set', field, value } });
        }
        const before = shown(flow.view);
        await flow.restart();

        expect(shown(flow.view)).toEqual(before);
        expect(flow.view.draft).toMatchObject({ title: 'Typed title', description: 'Typed note' });
    });

    it('takes a letter and files after another device changed the task while the app was closed', async () => {
        const flow = new Flow('quick');
        flow.step({ edit: { type: 'set', field: 'title', value: 'Typed titl' } });
        await flow.restart({ description: 'Other device', priority: 'high' });
        flow.step({ edit: { type: 'set', field: 'title', value: 'Typed title' } });

        expect(await flow.file()).toMatchObject({ title: 'Typed title', description: 'Other device', priority: 'high', status: 'next' });
    });

    it('keeps a newer note and a removed context after the task editor saved and the item was read again', async () => {
        const flow = new Flow('quick');
        await syncIn({ description: 'From the editor', contexts: ['@a'] });
        flow.step({ reload: true });
        await flow.restart({ description: 'Other device', contexts: [] });

        expect(await flow.file()).toMatchObject({ description: 'Other device', contexts: [] });
    });

    it('keeps a rename from another device when Back leaves a new project', async () => {
        const flow = new Flow('quick');
        await flow.choose('project');
        await flow.restart({ title: 'Other device title' });
        await flow.choose('back');

        expect(await flow.file()).toMatchObject({ title: 'Other device title' });
    });

    it.each([['before the restart', false], ['while the app was closed', true]] as const)(
        'merges contexts and tags by what the user added and removed when another device changed them %s', async (_name, closed) => {
            await seed({ contexts: ['@home', '@errand'] });
            const synced: Partial<Task> = { title: 'Other title', description: 'Other note', contexts: ['@home', '@errand', '@phone'], tags: ['#synced'] };
            const flow = new Flow('quick');
            const edits: ProcessInboxDraftEdit[] = [{ type: 'set', field: 'title', value: 'Typed title' }, { type: 'toggleContext', value: '@errand' },
                { type: 'toggleContext', value: '@work' }, { type: 'toggleTag', value: '#typed' }];
            for (const edit of edits.slice(0, 2)) flow.step({ edit });
            flow.waiting = edits.slice(2).map((edit) => ({ edit }));
            if (!closed) await syncIn(synced);
            await flow.restart(closed ? synced : {});

            expect(await flow.file()).toMatchObject({ title: 'Typed title', description: 'Other note', contexts: ['@home', '@phone', '@work'], tags: ['#synced', '#typed'] });
        });

    it.each([['empty', ''], ['missing', undefined]] as const)('keeps the note of another device when the note was %s and untouched, and clears a note the user cleared', async (_name, description) => {
        for (const restart of [false, true]) {
            await seed({ description });
            const untouched = new Flow('quick');
            await syncIn({ description: 'Other device' });
            if (restart) await untouched.restart();
            expect((await untouched.file()).description).toBe('Other device');

            await seed({ description: 'Before' });
            const cleared = new Flow('quick');
            cleared.step({ edit: { type: 'set', field: 'description', value: '' } });
            await syncIn({ description: 'Other device' });
            if (restart) await cleared.restart();
            expect((await cleared.file()).description).toBeUndefined();
        }
    });

    it.each(['skip', 'file'] as const)('the prepared %s keeps the typed text and every other change of another device', async (way) => {
        await seed({ contexts: ['@home'], description: 'Before' });
        const flow = new Flow('quick', true);
        flow.step({ edit: { type: 'set', field: 'title', value: 'Typed title' } });
        await syncIn({ title: 'Other title', description: 'Other note', contexts: ['@home', '@phone'], priority: 'high', projectId: 'p1' });
        flow.step({ edit: { type: 'set', field: 'title', value: 'Typed title 2' } });
        if (way === 'file') await flow.file();
        else {
            const request = { sessionId: flow.view.sessionId, taskId: flow.view.taskId, requestId: generateUUID() };
            ok(await host.inboxPreparedCommit({ request, prepared: ok(host.inboxSkipPrepare(request)).prepared }));
        }

        expect(saved()).toMatchObject({ title: 'Typed title 2', description: 'Other note', contexts: ['@home', '@phone'], priority: 'high', projectId: 'p1' });
    });

    it('keeps the assigned person of another device unless the user changed it', async () => {
        await seed({ assignedTo: 'Bob' });
        const flow = new Flow('quick');
        await flow.restart({ assignedTo: 'Eve' });
        expect((await flow.file()).assignedTo).toBe('Eve');

        await seed({ assignedTo: 'Bob' });
        const typed = new Flow('quick');
        typed.step({ edit: { type: 'set', field: 'assignedTo', value: 'Ann' } });
        await typed.restart({ assignedTo: 'Eve' });
        expect((await typed.file()).assignedTo).toBe('Ann');
    });

    it('a second restart keeps what another device changed after the first', async () => {
        const flow = new Flow('quick');
        flow.step({ edit: { type: 'toggleContext', value: '@work' } });
        await flow.restart({ title: 'Synced title', contexts: ['@home'] });
        await flow.restart({ title: 'Newer title', contexts: ['@home', '@phone'] });

        expect(await flow.file()).toMatchObject({ title: 'Newer title', contexts: ['@home', '@phone', '@work'] });
    });

    it('skips only the waiting choices that no longer fit', () => {
        const waiting = [
            { edit: { type: 'setSection', value: 's1' } }, { edit: { type: 'setSection', value: 'gone' } },
            { edit: { type: 'setArea', value: 'ar1', expectedSuggestionRevision: 3 } }, { edit: { type: 'selectProject', value: 'gone' } },
            { edit: { type: 'set', field: 'title', value: 'Typed' } }] as StepInput[];
        const { draft } = ok(resume(stored(start('guided'), waiting))).view!;

        expect(draft).toMatchObject({ title: 'Typed', areaId: null, projectId: null });
        expect(draft.sectionId ?? null).toBeNull();
    });

    it('keeps a long text that was typed letter by letter while nothing answered', () => {
        const text = 'long note '.repeat(200);
        const waiting = Array.from(text, (_, index): StepInput => ({ edit: { type: 'set', field: 'description', value: text.slice(0, index + 1) } }));

        expect(ok(resume(stored(start('guided'), waiting))).view!.draft.description).toBe(text);
    });

    it('sends the values to resume from only to a client that merges synced changes', () => {
        expect(start('guided').session).toMatchObject({ opened: { id: 'inbox-a' }, answers: { actionability: null } });
        expect(ok(host.startInboxProcessing({ mode: 'guided' })).view).not.toHaveProperty('session');
    });

    it('refuses a task that has left the Inbox and a record it cannot read', async () => {
        const record = stored(start('guided'));
        const { answers, draft, opened } = record;
        for (const broken of [
            null, { ...record, taskId: 7 }, { ...record, mode: 'fast' }, { ...record, waiting: 'none' }, { ...record, waiting: undefined }, { ...record, waiting: [{}] },
            { ...record, waiting: [{ edit: 'x' }] }, { ...record, extra: true }, { ...record, suggestionRevision: '0' },
            { ...record, opened: null }, { ...record, opened: { ...opened, id: 'inbox-b' } }, { ...record, opened: { ...opened, title: 1 } }, { ...record, opened: { ...opened, contexts: [1] } },
            { ...record, answers: null }, { ...record, answers: { ...answers, actionability: 'maybe' } }, { ...record, answers: { ...answers, extra: 1 } },
            { ...record, draft: undefined }, { ...record, draft: { ...draft, title: null } }, { ...record, draft: { ...draft, contexts: [1] } },
            { ...record, draft: { ...draft, dueDate: '2026-10-05' } }, { ...record, draft: { ...draft, priority: 'huge' } },
            { ...record, draft: { title: 'Only a title' } }, { ...record, draft: { ...draft, unknown: 'x' } },
        ]) {
            expect(resume(broken as never)).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
        }
        expect(host.startInboxProcessing({ mode: 'guided', resume: record })).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
        expect(ok(resume({ ...record, opened: { ...opened, description: null, projectId: null, viewSectionIds: null } as never })).view).toMatchObject({ taskId: 'inbox-a' });
        expect(ok(resume(record)).view).toMatchObject({ taskId: 'inbox-a' });

        await syncIn({ status: 'next' });
        expect(resume(record)).toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } });
    });

    it('brings the text for the user in the language of the app when the session or the step is not the current one', async () => {
        ok(await host.setLanguage({ storedLanguage: 'de', systemLocale: 'en-US' }));
        const refused = (message: string, userText: string) => ({ ok: false, error: { code: 'STALE_REVISION', message, userText } });
        const interrupted = refused('Process Inbox was interrupted. Check whether your last change was saved.',
            'Das Verarbeiten des Eingangs wurde unterbrochen. Prüfe, ob deine letzte Änderung gespeichert wurde.');
        const stepChanged = refused('This item or its step changed in the meantime. Check it and answer again.',
            'Dieser Eintrag oder sein Schritt hat sich inzwischen geändert. Prüfe ihn und antworte noch einmal.');
        const { sessionId, taskId, step } = start('guided');
        const requestId = generateUUID();
        const decision = { choice: 'yes' };

        const ended = { sessionId: generateUUID(), taskId, step };
        expect(host.getInboxProcessingStep(ended)).toEqual(interrupted);
        expect(await host.commitInboxProcessingStep({ ...ended, decision, requestId })).toEqual(interrupted);
        expect(await host.skipInboxProcessingTask({ sessionId: ended.sessionId, taskId, requestId })).toEqual(interrupted);
        expect(host.inboxCommitPrepare({ ...ended, decision, requestId })).toEqual(interrupted);
        expect(host.inboxSkipPrepare({ sessionId: ended.sessionId, taskId, requestId })).toEqual(interrupted);
        expect(host.inboxAfterCommit({ sessionId: ended.sessionId, requestId })).toEqual(interrupted);

        expect(host.getInboxProcessingStep({ sessionId, taskId, step: 'another-step' })).toEqual(stepChanged);
        const strict = start('guided', { mergeSyncedChanges: false });
        await syncIn({ title: 'Call the other plumber' });
        expect(host.getInboxProcessingStep({ sessionId: strict.sessionId, taskId: strict.taskId, step: strict.step })).toEqual(stepChanged);
        ok(await host.setLanguage({ storedLanguage: 'en', systemLocale: 'en-US' }));
    });

    it('says in the language of the app that the item has left the Inbox, after a restart and in a running session', async () => {
        ok(await host.setLanguage({ storedLanguage: 'de', systemLocale: 'en-US' }));
        const view = start('guided');
        await syncIn({ status: 'next' });
        const gone = { ok: false, error: { code: 'STALE_REVISION', message: 'This item is no longer in the Inbox.', userText: 'Dieser Eintrag ist nicht mehr im Eingang.' } };
        expect(resume(stored(view))).toEqual(gone);
        expect(host.getInboxProcessingStep({ sessionId: view.sessionId, taskId: view.taskId, step: view.step, mode: 'quick' })).toEqual(gone);
        ok(await host.setLanguage({ storedLanguage: 'en', systemLocale: 'en-US' }));
    });
});

describe('Process Inbox files values that belong together as one value', () => {
    const place = ({ projectId, sectionId, areaId }: Task) => [projectId ?? null, sectionId ?? null, areaId ?? null];

    it.each<[string, Partial<Task>, ProcessInboxDraftEdit[], Partial<Task>, Array<string | null>]>([
        ['a chosen project, a synced project and section', {}, [{ type: 'selectProject', value: 'p2' }], { projectId: 'p1', sectionId: 's1' }, ['p2', null, null]],
        ['a chosen section, a synced project', { projectId: 'p1' }, [{ type: 'setSection', value: 's1' }], { projectId: 'p2', sectionId: 's2' }, ['p1', 's1', null]],
        ['a cleared project, a synced section', { projectId: 'p1' }, [{ type: 'selectProject', value: null }], { sectionId: 's1' }, [null, null, null]],
        ['a chosen area, a synced project', {}, [{ type: 'setArea', value: 'ar1' }], { projectId: 'p1', sectionId: 's1' }, [null, null, 'ar1']],
        ['a chosen project, a synced area', {}, [{ type: 'selectProject', value: 'p2' }], { areaId: 'ar1' }, ['p2', null, null]],
        ['nothing chosen, a synced project', { areaId: 'ar1' }, [], { projectId: 'p1', sectionId: 's1', areaId: undefined }, ['p1', 's1', null]],
        ['a project chosen and put back, a synced project', { projectId: 'p1' }, [{ type: 'selectProject', value: 'p2' }, { type: 'selectProject', value: 'p1' }], { projectId: 'p2', sectionId: 's2' }, ['p2', 's2', null]],
    ])('%s', async (_name, first, edits, synced, expected) => {
        for (const restart of [false, true]) {
            await seed(first);
            const flow = new Flow('quick');
            for (const edit of edits) flow.step({ edit });
            await syncIn(synced);
            if (restart) await flow.restart();
            expect(place(await flow.file())).toEqual(expected);
        }
    });

    it('keeps an area of another device when only the default area was filled in', async () => {
        const settings = useTaskStore.getState().settings;
        await useTaskStore.getState().updateSettings({ gtd: { ...settings.gtd, defaultAreaId: 'ar1' } });
        const flow = new Flow('quick');
        expect(flow.view.draft.areaId).toBe('ar1');
        await syncIn({ areaId: 'ar2' });

        expect(place(await flow.file())).toEqual([null, null, 'ar2']);
    });

    it.each(['startTime', 'dueDate', 'reviewAt'] as const)('a %s of another device stays unless the user changed that date', async (field) => {
        const first = '2026-08-20T07:00', synced = '2026-08-21T09:30';
        for (const restart of [false, true]) {
            await seed({ [field]: first });
            const untouched = new Flow('quick');
            await syncIn({ [field]: synced });
            if (restart) await untouched.restart();
            expect((await untouched.file())[field]).toBe(synced);

            await seed({ [field]: first });
            const cleared = new Flow('quick');
            cleared.step({ edit: { type: 'setDate', field, value: null } });
            await syncIn({ [field]: synced });
            if (restart) await cleared.restart();
            expect(cleared.view.draft).toMatchObject({ [field]: null, dirtyScheduleFields: [field] });
            expect((await cleared.file())[field]).toBeUndefined();
        }
    });

    it('a day the user picked keeps the time the user saw', async () => {
        await seed({ startTime: '2026-08-20T07:00' });
        const flow = new Flow('quick');
        flow.step({ edit: { type: 'setDate', field: 'startTime', value: '2026-08-25' } });
        await syncIn({ startTime: '2026-08-21T09:30' });

        expect((await flow.file()).startTime).toBe('2026-08-25T07:00');
    });

    it('a Someday section of another device stays unless the user chose one', async () => {
        await seed({ viewSectionIds: { someday: 'one' } });
        const flow = new Flow('quick');
        await syncIn({ viewSectionIds: { someday: 'two', next: 'other' } });
        await flow.choose('someday');
        await flow.choose('fileIt');

        expect(saved()).toMatchObject({ status: 'someday', viewSectionIds: { someday: 'two', next: 'other' } });
    });

    it('a refusal by the store is final, so the item can be changed and filed', async () => {
        const { updateTask } = useTaskStore.getState();
        const flow = new Flow('quick');
        flow.step({ edit: { type: 'set', field: 'title', value: 'Typed title' } });
        await flow.choose('next');
        const file = () => host.commitInboxProcessingStep({ sessionId: flow.view.sessionId, taskId: flow.view.taskId, step: flow.view.step,
            decision: { choice: 'fileIt' }, requestId: generateUUID() });

        useTaskStore.setState({ updateTask: async () => ({ success: false, error: 'Refused by the store' }) });
        const refused = await file();
        useTaskStore.setState({ updateTask });
        expect(refused).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT', message: 'Refused by the store' } });
        flow.step({});
        expect(flow.view.draft.title).toBe('Typed title');
        expect(await file()).toMatchObject({ ok: true });
        expect(saved()).toMatchObject({ title: 'Typed title', status: 'next' });
    });

    it('a failed save is still owed', async () => {
        const flow = new Flow('quick');
        await flow.choose('next');
        diskFull = true;
        const reply = await host.commitInboxProcessingStep({ sessionId: flow.view.sessionId, taskId: flow.view.taskId, step: flow.view.step,
            decision: { choice: 'fileIt' }, requestId: generateUUID() });

        diskFull = false;
        expect(reply).toMatchObject({ ok: false, error: { code: 'SAVE_FAILED' } });
    });

    it('says that a task the user had open is gone once it is deleted', async () => {
        await seed();
        expect(host.getTaskEditorModel({ id: 'inbox-a' })).toMatchObject({ ok: true });
        await useTaskStore.getState().deleteTask('inbox-a');
        expect(host.getTaskEditorModel({ id: 'inbox-a' })).toMatchObject({ ok: false, error: { code: 'TASK_NOT_FOUND' } });
        await boot();
        expect(host.getTaskEditorModel({ id: 'inbox-a' })).toMatchObject({ ok: false, error: { code: 'TASK_NOT_FOUND' } });
    });
});

describe('a random Process Inbox run', () => {
    type Act = { edit: ProcessInboxDraftEdit } | { mode: ProcessInboxMode } | { sync: Partial<Task> } | { editor: Partial<Task> } | { choose: number } | { restart: number };
    const seeds = (process.env.INBOX_RUN_SEEDS ?? '7').split(',').map(Number);
    const count = Number(process.env.INBOX_RUN_COUNT ?? 60);

    const RUN_START = Date.parse('2026-09-10T12:00:00.000Z');
    beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); });
    afterEach(() => { vi.useRealTimers(); });

    const outcome = () => wire({
        task: saved(),
        added: useTaskStore.getState()._allTasks.filter((task) => !task.id.startsWith('inbox-')).map(({ title, status }) => [title, status]).sort(),
        projects: useTaskStore.getState()._allProjects.map(({ title }) => title).sort(),
    });
    const run = async (first: Partial<Task>, mode: ProcessInboxMode, acts: Act[], restarts: boolean, prepared = false) => {
        vi.setSystemTime(RUN_START);
        await seed(first);
        const flow = new Flow(mode, prepared);
        const trail: unknown[] = [];
        for (const [index, act] of acts.entries()) {
            vi.setSystemTime(RUN_START + index * 60_000);
            try {
                if ('sync' in act) await syncIn(act.sync);
                else if ('editor' in act) { await syncIn(act.editor); flow.step({ reload: true }); }
                else if ('choose' in act) {
                    const offered = [...flow.view.choices.map(({ id }) => id), ...(flow.view.fileIt ? ['fileIt'] : []), ...(flow.view.back ? ['back'] : [])];
                    const choice = offered[act.choose % offered.length]!;
                    trail.push(choice);
                    const { notice, view } = await flow.choose(choice);
                    trail.push(notice);
                    if (view?.taskId !== 'inbox-a') break;
                } else if ('restart' in act) {
                    const held = acts.slice(index + 1, index + 1 + act.restart);
                    const inputs = held.filter((next): next is { edit: ProcessInboxDraftEdit } => 'edit' in next);
                    if (inputs.length !== held.length) { if (restarts) await flow.restart(); continue; }
                    if (restarts) { flow.waiting = inputs; await flow.restart(); } else for (const input of inputs) {
                        try { flow.step(input); } catch { continue; }
                    }
                    acts = acts.map((next, at) => (at > index && at <= index + act.restart ? { restart: 0 } : next));
                    trail.push(shown(flow.view));
                } else flow.step(act);
            } catch (error) {
                trail.push(String(error));
                if (String(error).includes('STALE_REVISION')) break;
            }
        }
        await flushPendingSave();
        return { trail, ...outcome() };
    };

    const comparable = ({ task, added, projects }: Awaited<ReturnType<typeof run>>) => {
        const { rev: _rev, revBy: _revBy, updatedAt: _updatedAt, order: _order, orderNum: _orderNum, ...fields } = task;
        return { fields, added, projects };
    };

    it.each(seeds)('gives the same task with a restart at any point and without one, seed %i', async (seedValue) => {
        let state = seedValue;
        const next = (limit: number) => { state = (state * 1103515245 + 12345) & 0x7fffffff; return (state >> 8) % limit; };
        const pick = <T,>(options: readonly T[]) => options[next(options.length)]!;
        const date = () => pick(['2026-08-05', '2026-08-06', '2026-12-30', null]);
        const field = () => pick(['startTime', 'dueDate', 'reviewAt', 'followUp'] as const);
        const edit = (): ProcessInboxDraftEdit => pick<() => ProcessInboxDraftEdit>([
            () => ({ type: 'set', field: 'title', value: pick(['Typed one', 'Typed two', 'Buy @shop', '']) }),
            () => ({ type: 'set', field: 'description', value: pick(['', 'Note one', 'Note two']) }),
            () => ({ type: 'set', field: 'nextAction', value: pick(['Do one', 'Do two']) }),
            () => ({ type: 'setExtraActions', value: pick([['Extra'], [], ['Extra', 'More']]) }),
            () => ({ type: 'set', field: 'assignedTo', value: pick(['Ann', '']) }),
            () => ({ type: 'set', field: 'delegateWho', value: pick(['Bob', '']) }),
            () => ({ type: 'toggleContext', value: pick(['@a', '@b']) }),
            () => ({ type: 'toggleTag', value: pick(['#a', '#b']) }),
            () => ({ type: 'setPriority', value: pick(['low', 'high', null] as const) }),
            () => ({ type: 'setTimeEstimate', value: pick(['5min', '1hr', null] as const) }),
            () => ({ type: 'selectProject', value: pick(['p1', 'p2', null]) }),
            () => ({ type: 'setSection', value: pick(['s1', 's2', null]) }),
            () => ({ type: 'setArea', value: pick(['ar1', 'ar2', null]) }),
            () => ({ type: 'setSomedaySection', value: pick(['one', 'two', null]) }),
            () => ({ type: 'setDate', field: field(), value: date() }),
            () => ({ type: 'setDateOnly', field: field(), value: pick([true, false]) }),
            () => ({ type: 'setTime', field: field(), value: '08:15' }),
        ])();
        const change = (): Partial<Task> => pick<() => Partial<Task>>([
            () => ({ title: pick(['Synced one', 'Synced two']) }),
            () => ({ description: pick([undefined, 'Synced note', 'Note one']) }),
            () => ({ contexts: pick([[], ['@a'], ['@b', '@c']]) }),
            () => ({ tags: pick([[], ['#a'], ['#c']]) }),
            () => ({ priority: pick([undefined, 'urgent'] as const) }),
            () => ({ assignedTo: pick([undefined, 'Eve']) }),
            () => ({ projectId: pick([undefined, 'p1', 'p2']), sectionId: undefined, areaId: undefined }),
            () => pick([{ projectId: 'p1', sectionId: 's1', areaId: undefined }, { projectId: 'p2', sectionId: 's2', areaId: undefined }]),
            () => ({ areaId: pick([undefined, 'ar1']), projectId: undefined, sectionId: undefined }),
            () => ({ viewSectionIds: pick([undefined, { someday: 'one' }, { next: 'x', someday: 'two' }]) }),
            () => ({ startTime: pick([undefined, '2026-08-20', '2026-08-21T07:00']) }),
            () => ({ dueDate: pick([undefined, '2026-10-22', '2026-10-23T10:00']) }),
            () => ({ reviewAt: pick([undefined, '2026-08-23', '2026-12-01']) }),
        ])();
        const act = (): Act => pick<() => Act>([
            () => ({ edit: edit() }), () => ({ edit: edit() }), () => ({ edit: edit() }), () => ({ sync: change() }), () => ({ sync: change() }),
            () => ({ editor: change() }), () => ({ mode: pick(['guided', 'quick'] as const) }), () => ({ choose: next(20) }), () => ({ choose: next(20) }), () => ({ restart: next(3) }),
        ])();
        const ended: Record<string, number> = {};
        for (let index = 0; index < count; index++) {
            const first = Object.assign({}, ...Array.from({ length: next(4) }, change)) as Partial<Task>;
            const mode = pick(['guided', 'quick'] as const);
            const acts = [...Array.from({ length: 3 + next(8) }, act), { restart: next(3) }, ...Array.from({ length: next(4) }, act), ...Array.from({ length: 6 }, () => ({ choose: next(20) }))];
            const plain = await run(first, mode, acts, false);
            const restarted = await run(first, mode, acts, true);
            expect(restarted, JSON.stringify({ first, mode, acts })).toEqual(plain);
            const written = await run(first, mode, acts, false, true);
            expect(comparable(written), JSON.stringify({ first, mode, acts })).toEqual(comparable(plain));
            const status = plain.task.deletedAt ? 'deleted' : plain.task.status;
            ended[status] = (ended[status] ?? 0) + 1;
        }
        expect(Object.keys(ended).length).toBeGreaterThan(3);
        expect(ended.inbox ?? 0).toBeLessThan(count / 2);
    }, 300_000);
});
