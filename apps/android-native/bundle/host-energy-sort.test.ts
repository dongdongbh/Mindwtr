import { afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import vm from 'node:vm';
import { build } from 'esbuild';

const databases: Database[] = [];
let source: string;
beforeAll(async () => {
    const built = await build({
        stdin: { contents: `
            import './host-entry';
            import { useTaskStore } from '../../../packages/core/src/store';
            globalThis.fixture = {
                addTask: (title, props) => useTaskStore.getState().addTask(title, props),
                settings: () => useTaskStore.getState().settings,
            };
        `, resolveDir: import.meta.dir, loader: 'ts' },
        bundle: true, write: false, format: 'iife', target: 'es2022', logLevel: 'silent',
    });
    source = built.outputFiles[0].text;
});
afterEach(() => { for (const database of databases.splice(0)) database.close(); });

const fixture = () => {
    const database = new Database(':memory:'); databases.push(database);
    const state: Record<string, any> = {
        AbortController, URL, TextEncoder, TextDecoder, setTimeout, clearTimeout,
        __mindwtrHostPlatform: 'android', console: { info() {}, warn() {}, error() {}, log() {} },
        __mindwtrNative: {
            sqlExec: (sql: string) => { database.exec(sql); return null; },
            sqlRun: (sql: string, params: string) => { database.query(sql).run(...JSON.parse(params)); return null; },
            sqlAll: (sql: string, params: string) => JSON.stringify(database.query(sql).all(...JSON.parse(params))),
            nowMs: () => Date.now(), randomBytes: (count: number) => JSON.stringify(Array(count).fill(7)),
            log: () => null, logFile: (operation: string) => (['path', 'ensure'].includes(operation) ? 'files/logs/mindwtr.log' : ''),
            rnStateCommit: () => null, kvGet: () => JSON.stringify([null]), kvSet: () => null, kvRemove: () => null,
            kvMultiGet: (keys: string) => JSON.stringify((JSON.parse(keys) as string[]).map((key) => [key, null])), kvMultiSet: () => null, kvMultiRemove: () => null,
            fileList: () => 'null', fileRead: () => '', fileDelete: () => null, hostEvent: () => null, debugProp: () => '',
        },
    };
    vm.runInNewContext(source, state);
    const poll = async (ticket: string) => {
        for (let step = 0; step < 500; step++) {
            const answer = state.MindwtrHost.poll(ticket);
            if (answer !== null) return JSON.parse(answer);
            await new Promise((done) => setTimeout(done, 0));
        }
        throw new Error('Host operation did not settle');
    };
    return { state, poll };
};

describe('Energy in the Android Focus and task-list sort (#1702)', () => {
    it('offers and saves Energy only while a Focus task has an energy level', async () => {
        const f = fixture();
        expect((await f.poll(f.state.MindwtrHost.boot('', '', 'journaled'))).ok).toBe(true);
        const viewOptions = async (controls = '') => {
            const focus = await f.poll(f.state.MindwtrHost.focus(100, controls, '', ''));
            const view = focus.value.controls.view as { sort: { options: { value: string; selected: boolean }[] }; group: { options: { value: string }[] } };
            return { sort: view.sort.options.map((option) => option.value), group: view.group.options.map((option) => option.value),
                selectedSort: view.sort.options.find((option) => option.selected)?.value };
        };
        const focusSort = (requestId: string) => f.poll(f.state.MindwtrHost.menuCommand('focusSort', JSON.stringify({ requestId, sortBy: 'energy' })));

        await f.state.fixture.addTask('Call the bank', { status: 'next' });
        const hidden = await viewOptions();
        expect(hidden.sort).not.toContain('energy');
        expect(hidden.group).not.toContain('energy');
        expect(await focusSort('00000000-0000-4000-8000-000000001701')).toMatchObject({ ok: false });

        await f.state.fixture.addTask('Errand', { status: 'next', energyLevel: 'low' });
        const offered = await viewOptions();
        expect(offered.sort.slice(offered.sort.indexOf('priority'), offered.sort.indexOf('priority') + 2)).toEqual(['priority', 'energy']);
        expect(offered.group).toContain('energy');
        const saved = await focusSort('00000000-0000-4000-8000-000000001702');
        expect(saved).toMatchObject({ ok: true, value: { controls: { sortBy: 'energy' } } });
        expect(f.state.fixture.settings().gtd.focusSortBy).toBe('energy');
        expect((await viewOptions(JSON.stringify(saved.value.controls))).selectedSort).toBe('energy');

        expect(await f.poll(f.state.MindwtrHost.menuCommand('taskListSort', JSON.stringify({ sortBy: 'energy' })))).toMatchObject({ ok: true });
        expect(f.state.fixture.settings().taskSortBy).toBe('energy');
    });
});
