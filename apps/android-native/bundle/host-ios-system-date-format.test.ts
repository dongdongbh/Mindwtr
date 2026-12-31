import { afterEach, beforeAll, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { build } from 'esbuild';
import vm from 'node:vm';

let source: string;
const databases: Database[] = [];

beforeAll(async () => {
    const built = await build({ entryPoints: [`${import.meta.dir}/host-entry.ts`], bundle: true, write: false, format: 'iife',
        target: 'es2022', logLevel: 'silent' });
    source = built.outputFiles[0].text;
});
afterEach(() => { for (const database of databases.splice(0)) database.close(); });

const openIosHost = async (kv: Map<string, string>) => {
    const database = new Database(':memory:'); databases.push(database);
    let logText = '';
    const nativeLines: string[] = [];
    const state: Record<string, any> = {
        AbortController, URL, TextEncoder, TextDecoder, setTimeout, clearTimeout, WeakRef,
        __mindwtrHostPlatform: 'ios', console: { info() {}, warn() {}, error() {}, log() {} },
        __mindwtrSyncSecrets: { getSecret: async () => null, setSecret: async () => {}, deleteSecret: async () => {} },
        __mindwtrFileSyncCall: () => { throw new Error('Unexpected File Sync call'); },
        __mindwtrFileCall: () => { throw new Error('Unexpected file call'); },
        __mindwtrInstallerCall: () => { throw new Error('Unexpected installer call'); },
        __mindwtrNative: {
            sqlExec: (sql: string) => { database.exec(sql); return null; },
            sqlRun: (sql: string, params: string) => { database.query(sql).run(...JSON.parse(params)); return null; },
            sqlAll: (sql: string, params: string) => JSON.stringify(database.query(sql).all(...JSON.parse(params))),
            nowMs: () => Date.now(), randomBytes: (count: number) => JSON.stringify(Array(count).fill(7)),
            log: (line: string) => { nativeLines.push(line); return null; },
            rnStateCommit: () => null,
            kvGet: (name: string) => JSON.stringify([kv.get(name) ?? null]),
            kvMultiGet: (names: string) => JSON.stringify(JSON.parse(names).map((name: string) => [name, kv.get(name) ?? null])),
            kvSet: (name: string, value: string) => { kv.set(name, value); return null; },
            kvRemove: (name: string) => { kv.delete(name); return null; },
            fileRead: () => '', fileDelete: () => null,
            fileCall: () => null, installerCall: () => null, fileAbort: () => null, ioNext: () => null, ioBody: () => null,
            fileDirectories: () => JSON.stringify({ document: 'file:///app/Documents/', cache: 'file:///app/Caches/' }),
            fileDeleteNow: () => null,
            logFile: (operation: string, text: string) => {
                if (operation === 'path' || operation === 'ensure') return 'files/logs/mindwtr.log';
                if (operation === 'size') return String(logText.length);
                if (operation === 'read') return logText;
                if (operation === 'exists') return logText ? '1' : '';
                if (operation === 'isAbsent') return logText ? '' : '1';
                if (operation === 'append') { logText += text; return ''; }
                if (operation === 'write') { logText = text; return ''; }
                if (operation === 'delete') { logText = ''; return '1'; }
                return '';
            },
        },
    };
    vm.runInNewContext(source, state);
    const settle = async (ticket: string) => {
        const giveUpAt = Date.now() + 4000;
        while (Date.now() < giveUpAt) {
            const answer = state.MindwtrHost.poll(ticket);
            if (answer !== null) return JSON.parse(answer);
            await new Promise((done) => setTimeout(done, 0));
        }
        throw new Error('Host operation did not settle');
    };
    expect(await settle(state.MindwtrHost.boot('', ''))).toMatchObject({ ok: true });
    return { host: state.MindwtrHost, settle, log: () => logText + nativeLines.join('\n') };
};

test('logs the system date format once per value, and again when the user changes it', async () => {
    const { host, settle, log } = await openIosHost(new Map());
    for (const format of ['dd/MM/y', 'dd/MM/y', 'dd/MM/y', 'y-MM-dd']) {
        expect(await settle(host.iosSystemDateFormat(format))).toMatchObject({ ok: true });
    }
    for (let step = 0; step < 20; step++) await new Promise((done) => setTimeout(done, 0));
    const lines = log().split('\n').filter((line) => line.includes('"message":"System date format configured"'));
    expect(lines).toHaveLength(2);
});

test('logs the phone hour cycle once per value, and again when the 24-hour switch changes', async () => {
    const { host, settle, log } = await openIosHost(new Map());
    for (const system of ['en_US@hours=h23', 'en_US@hours=h23', 'en_US@hours=h12', 'en-US-u-hc-h23']) {
        expect(await settle(host.language('en', system))).toMatchObject({ ok: true });
    }
    for (let step = 0; step < 20; step++) await new Promise((done) => setTimeout(done, 0));
    const lines = log().split('\n').filter((line) => line.includes('"message":"System hour cycle configured"'));
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain('"releaseCheck":"v1.4.1/native-system-hour-cycle"');
    expect(lines[0]).toContain('"platform":"ios"');
    expect(lines[0]).toContain('"format":"24h"');
    expect(lines[1]).toContain('"format":"12h"');
    expect(lines[2]).toContain('"format":"24h"');
});
