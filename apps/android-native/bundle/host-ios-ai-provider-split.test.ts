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

const OPENAI_KEY = 'mindwtr-ai-key_openai';
const COMPATIBLE_KEY = 'mindwtr-ai-key_openai-compatible';
const LEGACY_OPENAI_KEY = 'mindwtr-ai-key:openai';
const LOCAL_URL = 'http://192.168.1.20:11434/v1';

type Device = { database: Database; kv: Map<string, string>; secrets: Map<string, string>; failSecrets: boolean; secretCalls: string[] };

const device = (): Device => {
    const database = new Database(':memory:');
    databases.push(database);
    return { database, kv: new Map(), secrets: new Map(), failSecrets: false, secretCalls: [] };
};

const start = async (dev: Device, platform: 'ios' | 'android' = 'ios') => {
    const read = (key: string) => dev.kv.get(key) ?? null;
    const secret = <T,>(call: string, run: () => T) => {
        dev.secretCalls.push(call);
        return dev.failSecrets ? Promise.reject(new Error('Keychain locked')) : Promise.resolve(run());
    };
    const state: Record<string, any> = {
        AbortController, URL, TextEncoder, TextDecoder, setTimeout, clearTimeout,
        __mindwtrHostPlatform: platform, console: { info() {}, warn() {}, error() {}, log() {} },
        __mindwtrSecrets: {
            getSecret: (key: string) => secret('get', () => dev.secrets.get(key) ?? null),
            setSecret: (key: string, value: string) => secret('set', () => { dev.secrets.set(key, value); }),
            deleteSecret: (key: string) => secret('delete', () => { dev.secrets.delete(key); }),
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
    expect((await poll(state.MindwtrHost.boot('', ''))).ok).toBe(true);
    return {
        settings: () => JSON.parse(state.fixture.settings()),
        seed: (ai: unknown) => state.fixture.seed(ai) as Promise<void>,
        step: () => poll(state.MindwtrHost.iosAIProviderSplitDeviceStep()),
    };
};

const upgraded = async (ai: unknown, prepare: (dev: Device) => void) => {
    const dev = device();
    await (await start(dev)).seed(ai);
    prepare(dev);
    const booted = await start(dev);
    dev.secretCalls.length = 0;
    return { dev, booted };
};

describe('the iOS OpenAI-compatible device step', () => {
    it('marks a fresh device unchanged so the step never touches the keychain', async () => {
        const dev = device(), booted = await start(dev);
        expect(booted.settings().migrations).toMatchObject({ aiProviderSplit: 'unchanged' });
        expect(await booted.step()).toEqual({ ok: true, value: { credentialCopy: null } });
        expect(dev.secretCalls).toEqual([]);
    });

    it('moves the OpenAI key of a custom base URL device to its own keychain item once', async () => {
        const { dev, booted } = await upgraded({ enabled: true, provider: 'openai', baseUrl: LOCAL_URL }, (prepared) => {
            prepared.secrets.set(OPENAI_KEY, 'home-key-1');
        });
        expect(booted.settings()).toMatchObject({ ai: { provider: 'openai-compatible', baseUrl: LOCAL_URL }, migrations: { aiProviderSplit: 'compatible' } });
        expect(await booted.step()).toEqual({ ok: true, value: { credentialCopy: 'copied' } });
        expect(Object.fromEntries(dev.secrets)).toEqual({ [COMPATIBLE_KEY]: 'home-key-1' });
        expect(booted.settings().migrations).toMatchObject({ aiProviderSplit: 'compatible', aiCompatibleCredentialCopied: true });
        dev.secretCalls.length = 0;
        expect(await booted.step()).toEqual({ ok: true, value: { credentialCopy: null } });
        expect((await start(dev)).settings().migrations).toMatchObject({ aiProviderSplit: 'compatible', aiCompatibleCredentialCopied: true });
        expect(dev.secretCalls).toEqual([]);
    });

    it('moves a key that only the legacy device storage holds and removes that plain copy', async () => {
        const { dev, booted } = await upgraded({ provider: 'openai', baseUrl: LOCAL_URL }, (prepared) => {
            prepared.kv.set(LEGACY_OPENAI_KEY, 'legacy-key-2');
        });
        expect(await booted.step()).toEqual({ ok: true, value: { credentialCopy: 'copied' } });
        expect(Object.fromEntries(dev.secrets)).toEqual({ [COMPATIBLE_KEY]: 'legacy-key-2' });
        expect(dev.kv.has(LEGACY_OPENAI_KEY)).toBe(false);
    });

    it('removes a legacy plain copy of the moved key that the keychain also holds', async () => {
        const { dev, booted } = await upgraded({ provider: 'openai', baseUrl: LOCAL_URL }, (prepared) => {
            prepared.secrets.set(OPENAI_KEY, 'home-key-6');
            prepared.kv.set(LEGACY_OPENAI_KEY, 'home-key-6');
        });
        expect(await booted.step()).toEqual({ ok: true, value: { credentialCopy: 'copied' } });
        expect(Object.fromEntries(dev.secrets)).toEqual({ [COMPATIBLE_KEY]: 'home-key-6' });
        expect(dev.kv.has(LEGACY_OPENAI_KEY)).toBe(false);
    });

    it('keeps a legacy plain value that differs from the moved key', async () => {
        const { dev, booted } = await upgraded({ provider: 'openai', baseUrl: LOCAL_URL }, (prepared) => {
            prepared.secrets.set(OPENAI_KEY, 'home-key-7');
            prepared.kv.set(LEGACY_OPENAI_KEY, 'older-key-7');
        });
        expect(await booted.step()).toEqual({ ok: true, value: { credentialCopy: 'copied' } });
        expect(Object.fromEntries(dev.secrets)).toEqual({ [COMPATIBLE_KEY]: 'home-key-7' });
        expect(dev.kv.get(LEGACY_OPENAI_KEY)).toBe('older-key-7');
    });

    it('keeps the legacy plain copy while speech-to-text uses OpenAI', async () => {
        const { dev, booted } = await upgraded({ provider: 'openai', baseUrl: LOCAL_URL, speechToText: { provider: 'openai' } }, (prepared) => {
            prepared.kv.set(LEGACY_OPENAI_KEY, 'speech-key-8');
        });
        expect(await booted.step()).toEqual({ ok: true, value: { credentialCopy: 'kept-for-speech' } });
        expect(dev.kv.get(LEGACY_OPENAI_KEY)).toBe('speech-key-8');
    });

    it('keeps the OpenAI key while speech-to-text uses OpenAI', async () => {
        const { dev, booted } = await upgraded({ provider: 'openai', baseUrl: LOCAL_URL, speechToText: { provider: 'openai' } }, (prepared) => {
            prepared.secrets.set(OPENAI_KEY, 'speech-key-3');
        });
        expect(await booted.step()).toEqual({ ok: true, value: { credentialCopy: 'kept-for-speech' } });
        expect(Object.fromEntries(dev.secrets)).toEqual({ [OPENAI_KEY]: 'speech-key-3', [COMPATIBLE_KEY]: 'speech-key-3' });
    });

    it('reports a locked keychain as failed, marks nothing copied, and copies on the next start', async () => {
        const { dev, booted } = await upgraded({ provider: 'openai', baseUrl: LOCAL_URL }, (prepared) => {
            prepared.secrets.set(OPENAI_KEY, 'home-key-4');
            prepared.failSecrets = true;
        });
        expect(await booted.step()).toEqual({ ok: true, value: { credentialCopy: 'failed' } });
        expect(booted.settings().migrations).toMatchObject({ aiProviderSplit: 'compatible' });
        expect(booted.settings().migrations.aiCompatibleCredentialCopied).toBeUndefined();
        dev.failSecrets = false;
        expect(await (await start(dev)).step()).toEqual({ ok: true, value: { credentialCopy: 'copied' } });
        expect(Object.fromEntries(dev.secrets)).toEqual({ [COMPATIBLE_KEY]: 'home-key-4' });
    });

    it('keeps official OpenAI and its key untouched', async () => {
        const { dev, booted } = await upgraded({ provider: 'openai' }, (prepared) => {
            prepared.secrets.set(OPENAI_KEY, 'official-key-5');
        });
        expect(await booted.step()).toEqual({ ok: true, value: { credentialCopy: null } });
        expect(booted.settings()).toMatchObject({ ai: { provider: 'openai' }, migrations: { aiProviderSplit: 'unchanged' } });
        expect(Object.fromEntries(dev.secrets)).toEqual({ [OPENAI_KEY]: 'official-key-5' });
        expect(dev.secretCalls).toEqual([]);
    });

    it('is unavailable outside iOS', async () => {
        const dev = device(), booted = await start(dev, 'android');
        expect((await booted.step()).ok).toBe(false);
    });
});
