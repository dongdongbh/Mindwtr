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
            import { flushPendingSave, useTaskStore } from '../../../packages/core/src/store';
            globalThis.fixture = {
                settings: () => JSON.stringify(useTaskStore.getState().settings),
                seed: async (ai) => { await useTaskStore.getState().updateSettings({ ai, migrations: {} }); await flushPendingSave(); },
            };
        `, resolveDir: import.meta.dir, loader: 'ts' },
        bundle: true, write: false, format: 'iife', target: 'es2022', logLevel: 'silent',
    });
    source = built.outputFiles[0].text;
});
afterEach(() => { for (const database of databases.splice(0)) database.close(); });

const CONSENT = 'mindwtr-ai-provider-consent-v1';
const OPENAI_KEY = 'mindwtr-ai-key_openai';
const COMPATIBLE_KEY = 'mindwtr-ai-key_openai-compatible';

type Device = { database: Database; kv: Map<string, string>; secrets: Map<string, string>; failSecrets: boolean };

const device = (): Device => {
    const database = new Database(':memory:');
    databases.push(database);
    return { database, kv: new Map(), secrets: new Map(), failSecrets: false };
};

const start = async (dev: Device, foss: boolean) => {
    const read = (key: string) => dev.kv.get(key) ?? null;
    const secret = <T,>(run: () => T) => (dev.failSecrets ? Promise.reject(new Error('Keystore locked')) : Promise.resolve(run()));
    const state: Record<string, any> = {
        AbortController, URL, TextEncoder, TextDecoder, setTimeout, clearTimeout,
        __mindwtrHostPlatform: 'android', __mindwtrFossBuild: foss, console: { info() {}, warn() {}, error() {}, log() {} },
        __mindwtrSecrets: {
            getSecret: (key: string) => secret(() => dev.secrets.get(key) ?? null),
            setSecret: (key: string, value: string) => secret(() => { dev.secrets.set(key, value); }),
            deleteSecret: (key: string) => secret(() => { dev.secrets.delete(key); }),
        },
        __mindwtrNative: {
            sqlExec: (sql: string) => { dev.database.exec(sql); return null; },
            sqlRun: (sql: string, params: string) => { dev.database.query(sql).run(...JSON.parse(params)); return null; },
            sqlAll: (sql: string, params: string) => JSON.stringify(dev.database.query(sql).all(...JSON.parse(params))),
            nowMs: () => Date.now(), randomBytes: (count: number) => JSON.stringify(Array(count).fill(7)),
            log: () => null, logFile: (operation: string) => (['path', 'ensure'].includes(operation) ? 'files/logs/mindwtr.log' : ''),
            rnStateCommit: () => null, kvGet: (key: string) => JSON.stringify([read(key)]),
            kvSet: (key: string, value: string) => { dev.kv.set(key, value); return null; }, kvRemove: (key: string) => { dev.kv.delete(key); return null; },
            kvMultiGet: (keys: string) => JSON.stringify((JSON.parse(keys) as string[]).map((key) => [key, read(key)])),
            kvMultiSet: (pairs: string) => { for (const [key, value] of JSON.parse(pairs) as [string, string][]) dev.kv.set(key, value); return null; },
            kvMultiRemove: (keys: string) => { for (const key of JSON.parse(keys) as string[]) dev.kv.delete(key); return null; },
            fileList: () => 'null', fileRead: () => '', fileDelete: () => null, hostEvent: () => null, debugProp: () => '',
        },
    };
    vm.runInNewContext(source, state);
    const poll = async (ticket: string) => {
        const giveUpAt = Date.now() + 4000;
        while (Date.now() < giveUpAt) {
            const answer = state.MindwtrHost.poll(ticket);
            if (answer !== null) return JSON.parse(answer);
            await new Promise((done) => setTimeout(done, 0));
        }
        throw new Error('Host operation did not settle');
    };
    expect((await poll(state.MindwtrHost.boot('', '', 'journaled'))).ok).toBe(true);
    return { settings: () => JSON.parse(state.fixture.settings()), seed: (ai: unknown) => state.fixture.seed(ai) as Promise<void> };
};

const upgraded = async (ai: unknown, foss: boolean, prepare: (dev: Device) => void) => {
    const dev = device();
    await (await start(dev, foss)).seed(ai);
    prepare(dev);
    return { dev, booted: await start(dev, foss) };
};

describe('the Android boot runs the OpenAI-compatible device step', () => {
    it('moves a custom base URL to OpenAI-compatible with its key and consent', async () => {
        const { dev, booted } = await upgraded({ enabled: true, provider: 'openai', baseUrl: 'http://10.0.0.5:11434/v1' }, false, (prepared) => {
            prepared.secrets.set(OPENAI_KEY, 'home-key-1');
            prepared.kv.set(CONSENT, JSON.stringify({ openai: true }));
        });
        expect(booted.settings()).toMatchObject({
            ai: { provider: 'openai-compatible', baseUrl: 'http://10.0.0.5:11434/v1' },
            migrations: { aiProviderSplit: 'compatible', aiCompatibleCredentialCopied: true },
        });
        expect(Object.fromEntries(dev.secrets)).toEqual({ [COMPATIBLE_KEY]: 'home-key-1' });
        expect(JSON.parse(dev.kv.get(CONSENT)!)).toEqual({ openai: true, 'openai-compatible': true });
    });

    it('moves a FOSS build on OpenAI to OpenAI-compatible and copies its key', async () => {
        const { dev, booted } = await upgraded({ provider: 'openai', model: 'qwen3:8b' }, true, (prepared) => {
            prepared.secrets.set(OPENAI_KEY, 'foss-key-2');
        });
        expect(booted.settings()).toMatchObject({
            ai: { provider: 'openai-compatible', model: 'qwen3:8b' },
            migrations: { aiProviderSplit: 'compatible', aiCompatibleCredentialCopied: true },
        });
        expect(dev.secrets.get(COMPATIBLE_KEY)).toBe('foss-key-2');
    });

    it('keeps official OpenAI and its key on a non-FOSS build', async () => {
        const { dev, booted } = await upgraded({ provider: 'openai' }, false, (prepared) => {
            prepared.secrets.set(OPENAI_KEY, 'official-key-3');
        });
        expect(booted.settings()).toMatchObject({ ai: { provider: 'openai' }, migrations: { aiProviderSplit: 'unchanged' } });
        expect(Object.fromEntries(dev.secrets)).toEqual({ [OPENAI_KEY]: 'official-key-3' });
    });

    it('still boots when the secure store fails, marks nothing copied, and copies on the next start', async () => {
        const { dev, booted } = await upgraded({ provider: 'openai', baseUrl: 'http://10.0.0.5:11434/v1' }, false, (prepared) => {
            prepared.secrets.set(OPENAI_KEY, 'home-key-4');
            prepared.failSecrets = true;
        });
        expect(booted.settings().migrations).toMatchObject({ aiProviderSplit: 'compatible' });
        expect(booted.settings().migrations.aiCompatibleCredentialCopied).toBeUndefined();
        expect(Object.fromEntries(dev.secrets)).toEqual({ [OPENAI_KEY]: 'home-key-4' });
        dev.failSecrets = false;
        expect((await start(dev, false)).settings().migrations).toMatchObject({ aiProviderSplit: 'compatible', aiCompatibleCredentialCopied: true });
        expect(Object.fromEntries(dev.secrets)).toEqual({ [COMPATIBLE_KEY]: 'home-key-4' });
    });
});
