import { afterAll, beforeAll, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { build } from 'esbuild';

const entrySource = readFileSync(`${import.meta.dir}/host-entry.ts`, 'utf8');
const LANE_NAMES = JSON.parse(/const LANE_MENU_READ_NAMES = (\[[^\]]*\])/.exec(entrySource)![1].replaceAll("'", '"')) as string[];

let host: any;
let fixture: any;
let database: Database;
let recording = false;
const sideEffects: string[] = [];
const ids: Record<string, string> = {};

beforeAll(async () => {
    const built = await build({ stdin: { contents: `
        import './host-entry';
        import { useTaskStore, flushPendingSave } from '../../../packages/core/src/store';
        const store = () => useTaskStore.getState();
        globalThis.fixture = {
            seed: async () => {
                const area = await store().addArea('Area'); await flushPendingSave();
                const project = await store().addProject('Project', '#94a3b8', { areaId: area.id }); await flushPendingSave();
                await store().addTask('Next', { projectId: project.id, status: 'next' }); await flushPendingSave();
                await store().addTask('Inbox', { status: 'inbox' }); await flushPendingSave();
                await store().addTask('Waiting', { status: 'waiting' }); await flushPendingSave();
                await store().addTask('Someday', { status: 'someday' }); await flushPendingSave();
                return { projectId: project.id, taskId: store()._allTasks[0].id };
            },
            snapshot: () => { const { tasks, _allTasks, projects, sections, areas, settings, people } = store();
                return JSON.stringify({ tasks, _allTasks, projects, sections, areas, settings, people }); },
        };
    `, resolveDir: import.meta.dir, loader: 'ts' }, alias: { '@mindwtr/core': resolve(import.meta.dir, '../../../packages/core/src/index.ts') },
        bundle: true, write: false, format: 'iife', target: 'es2022', logLevel: 'silent' });
    database = new Database(':memory:');
    let random = 0;
    const native: Record<string, (...args: any[]) => unknown> = {
        sqlExec: (sql: string) => { database.exec(sql); return null; },
        sqlRun: (sql: string, params: string) => { database.query(sql).run(...JSON.parse(params)); return null; },
        sqlAll: (sql: string, params: string) => JSON.stringify(database.query(sql).all(...JSON.parse(params))),
        nowMs: () => Date.now(), randomBytes: (count: number) => JSON.stringify(Array.from({ length: count }, () => ++random % 256)),
        log: () => null, logFile: (operation: string) => (['path', 'ensure'].includes(operation) ? 'files/logs/mindwtr.log' : ''),
        rnStateCommit: () => null, kvGet: () => '[null]', kvMultiGet: (names: string) => JSON.stringify(JSON.parse(names).map((name: string) => [name, null])),
        kvSet: () => null, kvRemove: () => null, fileList: () => 'null', fileRead: () => '', fileDelete: () => null,
    };
    const pure = new Set(['nowMs']);
    const recorded = Object.fromEntries(Object.entries(native).map(([name, method]) => [name, (...args: any[]) => {
        if (recording && !pure.has(name)) sideEffects.push(`native.${name}`);
        return method(...args);
    }]));
    const timer = (name: string, real: (...args: any[]) => unknown) => (...args: any[]) => {
        if (recording) sideEffects.push(name);
        return real(...args);
    };
    const state: Record<string, any> = {
        AbortController, URL, TextEncoder, TextDecoder, WeakRef,
        setTimeout: timer('setTimeout', setTimeout), clearTimeout, setInterval: timer('setInterval', setInterval), clearInterval,
        __mindwtrHostPlatform: 'ios', console: { info() {}, warn() {}, error() {}, log() {} },
        __mindwtrSyncSecrets: new Proxy({}, { get: (_target, name) => () => { if (recording) sideEffects.push(`secret.${String(name)}`); return Promise.resolve(null); } }),
        __mindwtrNative: recorded,
    };
    vm.runInNewContext(built.outputFiles[0].text, state);
    host = state.MindwtrHost;
    fixture = state.fixture;
    expect((await settle(host.boot('', ''))).ok).toBe(true);
    Object.assign(ids, await fixture.seed());
    const focus = await settle(host.menuRead('focus', JSON.stringify({ limit: 20, todayWidgetFilter: 'hold' })));
    focusRevision = focus.value.revision ?? focus.value.sections?.find?.((section: { key?: string; revision?: string }) => section.key === 'next')?.revision ?? '';
    inboxRevision = (await settle(host.inboxView(JSON.stringify({ offset: 0, limit: 50 })))).value.revision;
    const board = await settle(host.menuRead('board', JSON.stringify({ filters: {}, limit: 20 })));
    boardRevision = board.value.revision;
    boardFilters = board.value.filters;
});
afterAll(() => database.close());

const settle = async (ticket: string) => {
    for (let step = 0; step < 2000; step++) {
        const answer = host.poll(ticket);
        if (answer !== null) return JSON.parse(answer);
        await new Promise((done) => setTimeout(done, 0));
    }
    throw new Error('Host operation did not settle');
};

const laneInput = (name: string): Record<string, unknown> => ({
    more: {},
    settingsMenu: {},
    projects: { tagFilter: '__all__', moves: true },
    projectDetailView: { projectId: ids.projectId, offset: 0, limit: 50, showCompleted: false, completedCollapsed: true },
    waiting: { offset: 0, limit: 50 },
    someday: { offset: 0, limit: 50 },
    reference: { groupBy: 'none', offset: 0, limit: 50 },
    done: { offset: 0, limit: 50 },
    archive: { offset: 0, limit: 50 },
    contexts: { offset: 0, limit: 50 },
    trash: { offset: 0, limit: 50 },
    reviewOverview: { scope: 'all', offset: 0, limit: 50 },
    inbox: { offset: 0, limit: 50 },
    focus: { limit: 20 },
    focusSection: { key: 'next', offset: 0, limit: 10, revision: focusRevision },
    focusRowMenus: { deferIds: [ids.taskId], reviewIds: [] },
    bulk: { list: 'inbox', params: {}, taskIds: [], anchorId: null, rangeSelectMode: false, busy: false },
    inboxTokens: { params: {}, offset: 0, limit: 50, revision: inboxRevision, query: '' },
    focusControls: { list: 'tokens', offset: 0, limit: 100, revision: focusRevision },
    somedaySections: { offset: 0, limit: 25 },
    board: { filters: {}, limit: 20 },
    boardList: { filters: boardFilters, list: 'cards', status: 'next', offset: 0, limit: 10, revision: boardRevision },
} as Record<string, Record<string, unknown>>)[name] ?? {};
let focusRevision = '';
let inboxRevision = '';
let boardRevision = '';
let boardFilters: unknown = {};

const pureLaneRead = (method: string, args: unknown[]) => {
    const before = fixture.snapshot();
    sideEffects.length = 0;
    recording = true;
    let reply: { ok: boolean; value?: unknown; error?: string };
    try { reply = JSON.parse(host.laneRead(method, JSON.stringify(args))); }
    finally { recording = false; }
    expect({ method, args, sideEffects: [...sideEffects] }).toEqual({ method, args, sideEffects: [] });
    expect(fixture.snapshot()).toBe(before);
    return reply;
};

test('the lane serves only names that are present in the queue menu reads', () => {
    expect(LANE_NAMES.length).toBeGreaterThan(10);
    for (const name of LANE_NAMES) expect(entrySource).toContain(`    ${name}: (`);
});

test.each(LANE_NAMES)('lane menuRead %s touches no native call, timer, secret or store state and matches the queue reply', async (name) => {
    const json = JSON.stringify(laneInput(name));
    const lane = pureLaneRead('menuRead', [name, json]);
    const queued = await settle(host.menuRead(name, json));
    expect(lane).toEqual(queued.ok ? { ok: true, value: queued.value } : { ok: false, error: queued.error });
    expect({ name, lane }).toMatchObject({ name, lane: { ok: true } });
});

test('lane captureOpen is pure and matches the queue reply', async () => {
    const lane = pureLaneRead('captureOpen', []);
    expect(lane).toEqual({ ok: true, value: (await settle(host.captureOpen())).value });
});

test('lane captureOpenContext is pure and matches the queue reply', async () => {
    const input = JSON.stringify({ initialProps: { projectId: ids.projectId, status: 'next' } });
    const lane = pureLaneRead('captureOpenContext', [input]);
    expect(lane).toMatchObject({ ok: true, value: { options: { projectId: ids.projectId } } });
    expect(lane).toEqual({ ok: true, value: (await settle(host.captureOpenContext(input))).value });
});

test('lane captureView, captureEdit and captureAutocomplete are pure and match the queue reply', async () => {
    const opened = (await settle(host.captureOpen())).value;
    const viewInput = JSON.stringify({ text: 'Task during sync', options: opened.options });
    const viewLane = pureLaneRead('captureView', [viewInput]);
    expect(viewLane).toMatchObject({ ok: true, value: { canSave: true } });
    expect(viewLane).toEqual({ ok: true, value: (await settle(host.captureView(viewInput))).value });
    const editInput = JSON.stringify({ text: 'Task during sync', options: opened.options, edit: { type: 'setNote', value: 'Note' } });
    const editLane = pureLaneRead('captureEdit', [editInput]);
    expect(editLane).toEqual({ ok: true, value: (await settle(host.captureEdit(editInput))).value });
    const autoInput = JSON.stringify({ text: 'Task @', caret: 6, selectionEnd: 6 });
    const autoLane = pureLaneRead('captureAutocomplete', [autoInput]);
    expect(autoLane).toEqual({ ok: true, value: (await settle(host.captureAutocomplete(autoInput))).value });
});

test('lane inboxView and areaFilter are pure and match the queue reply', async () => {
    const page = JSON.stringify({ offset: 0, limit: 50 });
    const inbox = pureLaneRead('inboxView', [page]);
    expect(inbox).toEqual({ ok: true, value: (await settle(host.inboxView(page))).value });
    const area = pureLaneRead('areaFilter', []);
    expect(area).toEqual({ ok: true, value: (await settle(host.areaFilter())).value });
});

test.each([
    ['menuRead', ['generalSettings', '{}']],
    ['menuRead', ['calendar', '{}']],
    ['menuRead', ['calendarPreferences', '{}']],
    ['menuRead', ['dataSettings', '{}']],
    ['menuRead', ['calendarItem', '{}']],
    ['appLockOptions', ['{}']],
    ['generalPreferenceOptions', ['{}']],
    ['languageSaved', []],
    ['pomodoroPanelRead', ['{}']],
    ['setAreaFilter', ['{}']],
    ['menuRead', ['more']],
    ['inboxView', []],
    ['areaFilter', ['{}']],
])('the lane refuses %s %j so it runs on the queue in order', (method, args) => {
    expect(pureLaneRead(method, args)).toEqual({ ok: false, error: 'LANE_REFUSED' });
});

test('a lane read that fails returns its error for the queue to repeat, with no side effect', () => {
    const reply = pureLaneRead('menuRead', ['projectDetailView', JSON.stringify({ projectId: 'missing' })]);
    expect(reply.ok).toBe(false);
    expect(reply.error).not.toBe('LANE_REFUSED');
});
