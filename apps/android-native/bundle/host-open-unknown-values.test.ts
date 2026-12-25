import { afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import vm from 'node:vm';
import { build } from 'esbuild';

type Platform = 'android' | 'ios';
type Reply = { ok: boolean; value?: any; error?: { code?: string; message?: string } | string };
type Case = {
    name: string;
    column: string;
    stored: string;
    draftField: string;
    otherUnknown: unknown;
    replacement: Record<string, unknown>;
    replacedColumn: string;
    status?: string;
    androidOnlyReplacement?: true;
};

const rule = (rrule: string) => `{"rule":"daily","strategy":"strict","rrule":"${rrule}"}`;
const CASES: Case[] = [
    { name: 'estimate', column: 'timeEstimate', stored: '45min', draftField: 'timeEstimate', otherUnknown: '50min', replacement: { timeEstimate: '30min' }, replacedColumn: '30min' },
    { name: 'priority', column: 'priority', stored: 'High', draftField: 'priority', otherUnknown: 'p1', replacement: { priority: 'high' }, replacedColumn: 'high' },
    { name: 'energy', column: 'energyLevel', stored: 'max', draftField: 'energyLevel', otherUnknown: 'min', replacement: { energyLevel: 'low' }, replacedColumn: 'low' },
    { name: 'repeat rule', column: 'recurrence', stored: rule('FREQ=HOURLY'), draftField: 'recurrenceRRule', otherUnknown: 'junk', replacement: { recurrenceRRule: 'FREQ=DAILY;INTERVAL=3' }, replacedColumn: 'FREQ=DAILY;INTERVAL=3' },
    { name: 'completion time', column: 'completedAt', stored: 'yesterday', draftField: 'completedAt', otherUnknown: 'last week', replacement: { completedAt: '2026-12-01T10:00:00.000Z' }, replacedColumn: '2026-12-01T10:00:00.000Z', status: 'done' },
    { name: 'view section', column: 'viewSectionIds', stored: '{"focus":3}', draftField: 'viewSectionIds', otherUnknown: { focus: 4 }, replacement: { viewSectionIds: { someday: 'later' } }, replacedColumn: '{"someday":"later"}', androidOnlyReplacement: true },
    { name: 'start date', column: 'startTime', stored: 'soon', draftField: 'startTime', otherUnknown: 'later', replacement: { startTime: '2027-01-04' }, replacedColumn: '2027-01-04' },
    { name: 'due date', column: 'dueDate', stored: '2027-1-5', draftField: 'dueDate', otherUnknown: '2027-1-6', replacement: { dueDate: '2027-01-05' }, replacedColumn: '2027-01-05' },
    { name: 'review date', column: 'reviewAt', stored: 'soon', draftField: 'reviewAt', otherUnknown: 'later', replacement: { reviewAt: '2027-01-06' }, replacedColumn: '2027-01-06' },
];
const RECURRENCE = ['recurrence', 'recurrenceStrategy', 'recurrenceRRule', 'showFutureRecurrence', 'preserveChecklistOnRepeat'];
const SCHEDULE = ['startTime', 'dueDate', 'reviewAt', 'relativeStartOffset'];
const LIFECYCLE = ['status', 'focusedToday', 'completedAt'];
const TASK_ID = '00000000-0000-4000-8000-000000000001';

let source: string;
const closers: Array<() => Promise<void>> = [];
beforeAll(async () => {
    const built = await build({ stdin: { contents: `
        import './host-entry';
        import { flushPendingSave, resetForTests, useTaskStore } from '../../../packages/core/src/store';
        import { getNativeTaskRecurrenceBase, getNativeTaskScheduleBase } from '../../../packages/core/src/native-host-contract-task-save';
        const stored = (id) => useTaskStore.getState()._tasksById.get(id);
        globalThis.fixture = {
            add: async (id) => { await useTaskStore.getState().addTask('Opening', { status: 'next' }, { captureId: id }); await flushPendingSave(); return useTaskStore.getState()._allTasks[0].id; },
            scheduleBase: (id) => getNativeTaskScheduleBase(stored(id)), recurrenceBase: (id) => getNativeTaskRecurrenceBase(stored(id)),
            flush: flushPendingSave, reset: resetForTests,
        };
    `, resolveDir: import.meta.dir, loader: 'ts' }, bundle: true, write: false, format: 'iife', target: 'es2022', logLevel: 'silent' });
    source = built.outputFiles[0].text;
});
afterEach(async () => { for (const close of closers.splice(0)) await close(); });

const boot = async (database: Database, platform: Platform) => {
    const state: Record<string, any> = {
        AbortController, URL, TextEncoder, TextDecoder, setTimeout, clearTimeout,
        __mindwtrHostPlatform: platform, console: { info() {}, warn() {}, error() {}, log() {} },
        __mindwtrNative: {
            sqlExec: (sql: string) => { database.exec(sql); return null; },
            sqlRun: (sql: string, params: string) => { database.query(sql).run(...JSON.parse(params)); return null; },
            sqlAll: (sql: string, params: string) => JSON.stringify(database.query(sql).all(...JSON.parse(params))),
            nowMs: () => Date.now(), randomBytes: (count: number) => JSON.stringify([...crypto.getRandomValues(new Uint8Array(count))]), log() {},
            rnStateCommit: () => null, kvGet: () => '[null]', kvSet: () => null, kvRemove: () => null,
            fileList: () => 'null', fileRead: () => '', fileDelete: () => null,
            logFile: (op: string) => (op === 'path' || op === 'ensure' ? 'files/logs/mindwtr.log' : op === 'size' ? '0' : op === 'isAbsent' ? '1' : ''),
        },
    };
    vm.runInNewContext(source, state);
    const poll = async (ticket: string): Promise<Reply> => {
        for (let turn = 0; turn < 400; turn += 1) {
            const reply = state.MindwtrHost.poll(ticket);
            if (reply !== null) return JSON.parse(reply);
            await new Promise((done) => setTimeout(done, 0));
        }
        throw new Error('Host did not settle');
    };
    expect(await poll(state.MindwtrHost.boot('', ''))).toMatchObject({ ok: true });
    const call = (method: string, input: unknown) => poll(state.MindwtrHost[method](typeof input === 'string' ? input : JSON.stringify(input)));
    const value = async (method: string, input: unknown) => {
        const reply = await call(method, input);
        if (!reply.ok) throw new Error(`${method}: ${JSON.stringify(reply.error)}`);
        return reply.value;
    };
    const close = async () => { await state.fixture.flush(); state.fixture.reset(); };
    return { fixture: state.fixture, call, value, close };
};
type Host = Awaited<ReturnType<typeof boot>>;

const openLibrary = async (platform: Platform, entry: Pick<Case, 'column' | 'stored' | 'status'>) => {
    const database = new Database(':memory:');
    const first = await boot(database, platform);
    const id: string = await first.fixture.add(TASK_ID);
    await first.close();
    database.query(`UPDATE tasks SET status = ?, ${entry.column} = ? WHERE id = ?`).run(entry.status ?? 'next', entry.stored, id);
    const host = await boot(database, platform);
    closers.push(async () => { await host.close(); database.close(); });
    const column = (name: string) => (database.query(`SELECT ${name} AS value FROM tasks WHERE id = ?`).get(id) as { value: unknown }).value;
    return { host, id, column };
};
const openTask = async (host: Host, id: string) => {
    const { draft } = await host.value('editorModel', id);
    const { checklistBase: checklist } = await host.value('taskView', { id });
    await host.value('editChecklist', { id, draft, checklist });
    const editor = await host.value('editDraft', { id, draft, checklist, displayValues: true, mainFields: true });
    await host.value('taskView', { id, draft, checklist });
    return { draft, checklist, editor };
};
const save = async (platform: Platform, host: Host, id: string, draft: Record<string, unknown>, edited: Record<string, unknown>) => {
    const changed = Object.keys(edited).filter((field) => field !== 'dateInputBaseline'
        && JSON.stringify(edited[field] ?? null) !== JSON.stringify(draft[field] ?? null));
    const requestId = crypto.randomUUID();
    if (platform === 'android') {
        const pick = (from: Record<string, unknown>) => Object.fromEntries(changed.map((field) => [field, from[field] ?? null]));
        await host.value('saveDraft', { id, base: pick(draft), patch: pick(edited), requestId });
    } else {
        const recurrence = changed.some((field) => RECURRENCE.includes(field));
        const fields = recurrence ? [...new Set([...changed, ...RECURRENCE])] : changed;
        const pick = (from: Record<string, unknown>) => Object.fromEntries(fields.map((field) => [field, from[field] ?? null]));
        const lifecycle = changed.includes('completedAt');
        const input = { id, base: pick(draft), patch: pick(edited), scheduleBase: host.fixture.scheduleBase(id),
            ...(recurrence ? { recurrenceBase: host.fixture.recurrenceBase(id) } : {}),
            ...(lifecycle ? { requestId, checklist: { base: [], value: [] } } : {}) };
        const { prepared } = await host.value(lifecycle ? 'checklistSavePrepare' : 'draftPrepare', input);
        await host.value(lifecycle ? 'checklistPreparedCommit' : 'draftCommit', { request: prepared.request, prepared });
    }
    await host.fixture.flush();
};

for (const platform of ['android', 'ios'] as const) describe(`a task with an unknown stored value on ${platform}`, () => {
    for (const entry of CASES) {
        it(`opens with an unknown ${entry.name} and keeps it when the title changes`, async () => {
            const { host, id, column } = await openLibrary(platform, entry);
            const { draft } = await openTask(host, id);
            const renamed = await host.value('editDraft', { id, draft, edit: { type: 'fields', patch: { title: 'Renamed' } } });
            await save(platform, host, id, draft, renamed.draft);
            expect(column('title')).toBe('Renamed');
            expect(column(entry.column)).toBe(entry.stored);
            await openTask(host, id);
        });

        it(`refuses another unknown ${entry.name} from the app`, async () => {
            const { host, id } = await openLibrary(platform, entry);
            const { draft, checklist } = await openTask(host, id);
            const refused = { ok: false, error: expect.stringContaining('INVALID_INPUT') };
            const forged = { ...draft, [entry.draftField]: entry.otherUnknown };
            expect(await host.call('editDraft', { id, draft: forged })).toMatchObject(refused);
            expect(await host.call('editChecklist', { id, draft: forged, checklist })).toMatchObject(refused);
            expect(await host.call('taskView', { id, draft: forged, checklist })).toMatchObject(refused);
            expect(await host.call('editDraft', { id, draft, edit: { type: 'fields', patch: { [entry.draftField]: entry.otherUnknown } } })).toMatchObject(refused);
        });

        if (platform === 'ios' && !entry.androidOnlyReplacement) it(`restores an unfinished edit of an unknown ${entry.name}`, async () => {
            const { host, id } = await openLibrary(platform, entry);
            const { draft } = await openTask(host, id);
            const recurrence = RECURRENCE.includes(entry.draftField);
            const schedule = SCHEDULE.includes(entry.draftField);
            const touched = recurrence ? RECURRENCE : schedule ? SCHEDULE : LIFECYCLE.includes(entry.draftField) ? LIFECYCLE : [entry.draftField];
            const touchedBase = Object.fromEntries(touched.map((field) => [field, draft[field] ?? null]));
            const check = (base: Record<string, unknown>) => host.call('taskEditorResumeCheck', { id, touchedBase: base,
                ...(recurrence ? { recurrenceBase: host.fixture.recurrenceBase(id) } : {}),
                ...(schedule ? { scheduleBase: host.fixture.scheduleBase(id) } : {}) });
            expect(await check(touchedBase)).toMatchObject({ ok: true, value: { kind: 'ready' } });
            expect(await check({ ...touchedBase, [entry.draftField]: entry.otherUnknown })).toMatchObject({ ok: false });
        });

        if (platform === 'android' || !entry.androidOnlyReplacement) it(`replaces an unknown ${entry.name} with a valid one`, async () => {
            const { host, id, column } = await openLibrary(platform, entry);
            const { draft } = await openTask(host, id);
            const edited = await host.value('editDraft', { id, draft, edit: { type: 'fields', patch: entry.replacement } });
            await save(platform, host, id, draft, edited.draft);
            expect(column(entry.column)).toContain(entry.replacedColumn);
            await openTask(host, id);
        });
    }

    it('never shows an unknown estimate, priority or energy as None', async () => {
        for (const entry of CASES.slice(0, 3)) {
            const { host, id } = await openLibrary(platform, entry);
            const { editor } = await openTask(host, id);
            expect(editor.displayValues[entry.draftField]).toEqual({ text: entry.column === 'timeEstimate' ? '30m' : entry.stored, tone: 'value' });
            expect(editor.options.timeEstimates.map((option: { value: string }) => option.value)).toContain(entry.column === 'timeEstimate' ? entry.stored : '');
        }
    });
});
