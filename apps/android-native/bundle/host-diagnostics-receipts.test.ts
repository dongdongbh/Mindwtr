import { beforeAll, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import vm from 'node:vm';
import { build } from 'esbuild';

let source: string;
beforeAll(async () => {
    const built = await build({
        stdin: { contents: `
            import './host-entry';
            import { logInfo, logWarn } from '../../../packages/core/src/logger';
            globalThis.fixture = {
                info: (message, context) => logInfo(message, { scope: 'native-ios', force: true, context }),
                warn: (message, context) => logWarn(message, { scope: 'native-ios', force: true, context }),
            };
        `, resolveDir: import.meta.dir, loader: 'ts' },
        bundle: true, write: false, format: 'iife', target: 'es2022', logLevel: 'silent',
    });
    source = built.outputFiles[0].text;
});

const host = () => {
    const database = new Database(':memory:');
    const written: string[] = [];
    const clock = { now: Date.parse('2026-12-05T18:18:00.000Z') };
    class FixtureDate extends Date {
        constructor(...args: unknown[]) { if (args.length) super(...(args as [string])); else super(clock.now); }
        static now() { return clock.now; }
    }
    const state: Record<string, any> = {
        Date: FixtureDate, AbortController, URL, TextEncoder, TextDecoder, setTimeout, clearTimeout,
        __mindwtrHostPlatform: 'ios', console: { info() {}, warn() {}, error() {}, log() {} },
        __mindwtrNative: {
            sqlExec: (sql: string) => { database.exec(sql); return null; },
            sqlRun: (sql: string, params: string) => { database.query(sql).run(...JSON.parse(params)); return null; },
            sqlAll: (sql: string, params: string) => JSON.stringify(database.query(sql).all(...JSON.parse(params))),
            nowMs: () => Date.now(), randomBytes: (count: number) => JSON.stringify(Array(count).fill(7)),
            log: () => null,
            logFile: (operation: string, text: string) => {
                if (operation === 'append') written.push(text);
                if (operation === 'size') return String(written.join('').length);
                return ['path', 'ensure'].includes(operation) ? 'logs/mindwtr.log' : '';
            },
            rnStateCommit: () => null, kvGet: () => JSON.stringify([null]), kvSet: () => null, kvRemove: () => null,
            kvMultiGet: (keys: string) => JSON.stringify((JSON.parse(keys) as string[]).map((key) => [key, null])), kvMultiSet: () => null, kvMultiRemove: () => null,
            fileList: () => 'null', fileRead: () => '', fileDelete: () => null, hostEvent: () => null, debugProp: () => '',
        },
    };
    vm.runInNewContext(source, state);
    const settle = () => new Promise((done) => setTimeout(done, 20));
    const lines = (message: string) => written.filter((line) => line.includes(`"message":"${message}"`));
    return { state, settle, lines, clock };
};

describe('repeated success receipts in the Diagnostics log', () => {
    it('writes an identical receipt at most once a minute, a changed outcome at once, and every sync, reminder policy and warning line', async () => {
        const { state, settle, lines, clock } = host();
        const storage = { releaseCheck: 'v1.3.5/ios-device-storage', operation: 'device-storage', outcome: 'delivered' };
        for (let index = 0; index < 40; index += 1) state.fixture.info('Native iOS device storage result delivered', storage);
        for (let index = 0; index < 5; index += 1) state.fixture.info('Native iOS reminders reconciled', { releaseCheck: 'v1.3.5/ios-reminder-apply', outcome: 'confirmed', mode: 'revoked', scheduled: '0', cancelled: '0' });
        state.fixture.info('Native iOS reminders reconciled', { releaseCheck: 'v1.3.5/ios-reminder-apply', outcome: 'confirmed', mode: 'active', scheduled: '2', cancelled: '0' });
        for (let index = 0; index < 3; index += 1) state.fixture.warn('Native iOS device storage result delivered', storage);
        for (let index = 0; index < 2; index += 1) {
            state.fixture.info('Native iOS Sync screen left while its command ran', { releaseCheck: 'v1.4.0/ios-sync-left-running', operation: 'runSyncEncryptionAction', outcome: 'settled' });
            state.fixture.info('Task reminder policy planned', { releaseCheck: 'v1.3.7/task-reminder-policy', outcome: 'planned' });
        }
        clock.now += 59_000;
        state.fixture.info('Native iOS device storage result delivered', storage);
        clock.now += 2_000;
        state.fixture.info('Native iOS device storage result delivered', storage);
        state.fixture.info('Native iOS device storage result delivered', storage);
        await settle();

        expect(lines('Native iOS device storage result delivered').filter((line) => line.includes('"level":"info"'))).toHaveLength(2);
        expect(lines('Native iOS device storage result delivered').filter((line) => line.includes('"level":"warn"'))).toHaveLength(3);
        expect(lines('Native iOS reminders reconciled')).toHaveLength(2);
        expect(lines('Native iOS Sync screen left while its command ran')).toHaveLength(2);
        expect(lines('Task reminder policy planned')).toHaveLength(2);
    });
});
