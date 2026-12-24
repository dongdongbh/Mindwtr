import { afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { build } from 'esbuild';

const databases: Database[] = [];
let source: string;
beforeAll(async () => {
    const built = await build({
        entryPoints: [`${import.meta.dir}/host-entry.ts`],
        bundle: true, write: false, format: 'iife', target: 'es2022', logLevel: 'silent',
        plugins: [{ name: 'contract-access', setup(builder) {
            builder.onLoad({ filter: /bundle[\\/]host-entry\.ts$/ }, (args) => ({
                contents: `${readFileSync(args.path, 'utf8')}\nObject.assign(globalThis, { contractForTest: contract });`, loader: 'ts',
            }));
        } }],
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
    const reply = async (ticket: string): Promise<string> => {
        for (let step = 0; step < 500; step++) {
            const answer = state.MindwtrHost.poll(ticket);
            if (answer !== null) return answer;
            await new Promise((done) => setTimeout(done, 0));
        }
        throw new Error('Host operation did not settle');
    };
    return { state, reply };
};

describe('the reply of the host for a refusal', () => {
    it('holds the text for the user beside the joined error, and no key when there is none', async () => {
        const f = fixture();
        expect(JSON.parse(await f.reply(f.state.MindwtrHost.boot('', '', 'journaled'))).ok).toBe(true);
        const refuseWith = (error: object) => {
            const refused = { ok: false, error };
            Object.assign(f.state.contractForTest, { getInboxProcessingStep: () => refused, commitInboxProcessingStep: async () => refused });
        };
        const { MindwtrHost: host } = f.state;

        refuseWith({ code: 'STALE_REVISION', message: 'English words' });
        for (const method of ['inboxStep', 'inboxCommit'])
            expect(await f.reply(host[method]('{}'))).toBe('{"ok":false,"error":"STALE_REVISION: English words"}');

        refuseWith({ code: 'STALE_REVISION', message: 'English words', userText: 'Deutsche Worte' });
        for (const method of ['inboxStep', 'inboxCommit'])
            expect(await f.reply(host[method]('{}'))).toBe('{"ok":false,"error":"STALE_REVISION: English words","userText":"Deutsche Worte"}');
    });
});
