import { beforeEach, describe, expect, it, vi } from 'vitest';

import { migrateOpenAICompatibleSettings, runOpenAICompatibleDeviceStep, type OpenAICompatibleDeviceStepPorts } from './ai-openai-compatible-migration';
import { createAIKeyStore } from './ai-config';
import { AI_PROVIDER_CONSENT_KEY } from './ai-settings-model';
import { setLogger } from './logger';
import { buildLoadContext, runLoadMigrations } from './store-load-migrations';
import type { AiSettings, AppData, AppSettings } from './types';

const LOCAL_URL = 'http://localhost:11434/v1';
const OLD = '2026-12-01T00:00:00.000Z';
const NEW = '2026-12-02T00:00:00.000Z';

const appData = (settings: AppSettings): AppData => ({ tasks: [], projects: [], sections: [], areas: [], people: [], settings });

describe('the one-time provider split on this device', () => {
    const migrate = (ai: AiSettings | undefined) => migrateOpenAICompatibleSettings(ai ? { ai } : {});

    it.each([
        ['openai with a custom endpoint', { provider: 'openai', baseUrl: LOCAL_URL }, 'openai-compatible', 'compatible'],
        ['no provider with a custom endpoint', { baseUrl: LOCAL_URL }, 'openai-compatible', 'compatible'],
        ['openai with the official endpoint', { provider: 'openai', baseUrl: 'https://api.openai.com/v1' }, 'openai', 'unchanged'],
        ['openai with no endpoint', { provider: 'openai' }, 'openai', 'unchanged'],
        ['gemini with a leftover endpoint', { provider: 'gemini', baseUrl: LOCAL_URL }, 'gemini', 'unchanged'],
        ['anthropic', { provider: 'anthropic' }, 'anthropic', 'unchanged'],
    ] as const)('%s', (_name, ai, provider, marker) => {
        const migrated = migrate({ ...ai, model: 'kept-model', openAIExtraBodyParams: { keep: true } })!;
        expect(migrated.ai).toEqual({ ...ai, provider, model: 'kept-model', openAIExtraBodyParams: { keep: true } });
        expect(migrated.migrations).toEqual({ aiProviderSplit: marker });
        expect(migrated.syncPreferencesUpdatedAt).toBeUndefined();
    });

    it('marks a device with no AI settings so a later choice is never revisited', () => {
        expect(migrate(undefined)).toEqual({ migrations: { aiProviderSplit: 'unchanged' } });
    });

    it('runs once, and a later choice of official OpenAI is never undone', () => {
        const first = migrateOpenAICompatibleSettings({ ai: { provider: 'openai', baseUrl: LOCAL_URL } })!;
        expect(migrateOpenAICompatibleSettings(first)).toBeNull();
        const chosen: AppSettings = { ...first, ai: { ...first.ai, provider: 'openai' } };
        expect(migrateOpenAICompatibleSettings(chosen)).toBeNull();
    });

    it('runs as a load migration without touching revision stamps', () => {
        const settings: AppSettings = { ai: { provider: 'openai', baseUrl: LOCAL_URL }, syncPreferencesUpdatedAt: { ai: OLD } };
        const ctx = buildLoadContext(settings, false, NEW, Date.parse(NEW));
        const { data, applied } = runLoadMigrations(appData(settings), ctx);
        expect(applied).toContain('ai-openai-compatible-split');
        expect(data.settings.ai?.provider).toBe('openai-compatible');
        expect(data.settings.syncPreferencesUpdatedAt).toEqual({ ai: OLD });
        expect(runLoadMigrations(data, buildLoadContext(data.settings, false, NEW, Date.parse(NEW))).applied).not.toContain('ai-openai-compatible-split');
    });
});

describe('moving the OpenAI key to the OpenAI-compatible slot', () => {
    const logged: unknown[] = [];
    beforeEach(() => {
        logged.length = 0;
        setLogger((entry) => { logged.push(entry); });
    });

    const setup = (settings: AppSettings, slots: Partial<Record<'openai' | 'openai-compatible', string>>, options: { isFossBuild?: boolean; readBack?: string | Error; consent?: Record<string, boolean> } = {}) => {
        let current = settings;
        const stored = { ...slots };
        const consent = new Map<string, string>(options.consent ? [[AI_PROVIDER_CONSENT_KEY, JSON.stringify(options.consent)]] : []);
        let reads = 0;
        const ports: OpenAICompatibleDeviceStepPorts = {
            settings: () => current,
            updateSettings: vi.fn(async (updates: Partial<AppSettings>) => { current = { ...current, ...updates }; }),
            isFossBuild: options.isFossBuild ?? false,
            keys: {
                read: vi.fn(async (slot) => {
                    reads += 1;
                    if (slot === 'openai-compatible' && options.readBack !== undefined && reads > 2) {
                        if (options.readBack instanceof Error) throw options.readBack;
                        return options.readBack;
                    }
                    return stored[slot] ?? '';
                }),
                write: vi.fn(async (slot, value) => { if (value) stored[slot] = value; else delete stored[slot]; }),
            },
            consent: { getItem: async (key) => consent.get(key) ?? null, setItem: async (key, value) => { consent.set(key, value); } },
        };
        return { ports, stored, consent, settings: () => current };
    };
    const migrated: AppSettings = { ai: { provider: 'openai-compatible', baseUrl: LOCAL_URL }, migrations: { aiProviderSplit: 'compatible' } };

    it('copies into an empty compatible slot, clears the openai slot and carries consent', async () => {
        const { ports, stored, consent, settings } = setup(migrated, { openai: 'sk-local' }, { consent: { openai: true } });
        expect(await runOpenAICompatibleDeviceStep(ports)).toBe('copied');
        expect(stored).toEqual({ 'openai-compatible': 'sk-local' });
        expect(settings().migrations?.aiCompatibleCredentialCopied).toBe(true);
        expect(JSON.parse(consent.get(AI_PROVIDER_CONSENT_KEY)!)).toEqual({ openai: true, 'openai-compatible': true });
        expect(JSON.stringify(logged)).toContain('v1.4.0/ai-openai-compatible-split');
        expect(JSON.stringify(logged)).not.toContain('sk-local');
        expect(logged).toEqual([expect.objectContaining({ context: expect.objectContaining({ migrated: true, fossBuild: false, credentialCopy: 'copied' }) })]);
    });

    it('keeps the openai slot while speech-to-text uses OpenAI', async () => {
        const { ports, stored } = setup({ ...migrated, ai: { ...migrated.ai, speechToText: { provider: 'openai' } } }, { openai: 'sk-local' });
        expect(await runOpenAICompatibleDeviceStep(ports)).toBe('kept-for-speech');
        expect(stored).toEqual({ openai: 'sk-local', 'openai-compatible': 'sk-local' });
    });

    it('never overwrites a non-empty compatible slot', async () => {
        const { ports, stored, settings } = setup(migrated, { openai: 'sk-old', 'openai-compatible': 'sk-new' });
        expect(await runOpenAICompatibleDeviceStep(ports)).toBe('skipped');
        expect(stored).toEqual({ openai: 'sk-old', 'openai-compatible': 'sk-new' });
        expect(settings().migrations?.aiCompatibleCredentialCopied).toBe(true);
    });

    it('skips with nothing to move, and does nothing on a device that was not migrated or already moved', async () => {
        expect(await runOpenAICompatibleDeviceStep(setup(migrated, {}).ports)).toBe('skipped');
        const official = setup({ ai: { provider: 'openai' }, migrations: { aiProviderSplit: 'unchanged' } }, { openai: 'sk' });
        expect(await runOpenAICompatibleDeviceStep(official.ports)).toBeNull();
        expect(official.ports.keys.read).not.toHaveBeenCalled();
        const done = setup({ ...migrated, migrations: { aiProviderSplit: 'compatible', aiCompatibleCredentialCopied: true } }, { openai: 'sk' });
        expect(await runOpenAICompatibleDeviceStep(done.ports)).toBeNull();
    });

    it.each([['a read-back mismatch', 'other'], ['a locked keychain', new Error('locked')]] as const)(
        'leaves the marker unset after %s and finishes the move on the next start',
        async (_name, readBack) => {
            const first = setup(migrated, { openai: 'sk-local' }, { readBack });
            expect(await runOpenAICompatibleDeviceStep(first.ports)).toBe('failed');
            expect(first.settings().migrations?.aiCompatibleCredentialCopied).toBeUndefined();
            expect(first.stored.openai).toBe('sk-local');

            const retry = setup(first.settings(), first.stored);
            expect(await runOpenAICompatibleDeviceStep(retry.ports)).toBe('copied');
            expect(retry.stored).toEqual({ 'openai-compatible': 'sk-local' });
        },
    );

    it('reports failed and leaves the marker unset when the OpenAI key is still readable after it was cleared', async () => {
        const { ports, settings } = setup(migrated, { openai: 'sk-local' });
        ports.keys.write = vi.fn(async () => undefined);
        ports.keys.read = vi.fn(async (slot) => (slot === 'openai' ? 'sk-local' : slot === 'openai-compatible' ? 'sk-local' : ''));
        expect(await runOpenAICompatibleDeviceStep(ports)).toBe('failed');
        expect(settings().migrations?.aiCompatibleCredentialCopied).toBeUndefined();
    });

    it('never writes an OpenAI-compatible slot it could not read, and retries on the next start', async () => {
        const { ports, stored, settings } = setup(migrated, { openai: 'sk-local', 'openai-compatible': 'sk-kept' });
        const read = ports.keys.read;
        ports.keys.read = vi.fn(async (slot) => { if (slot === 'openai-compatible') throw new Error('keyring locked'); return read(slot); });
        expect(await runOpenAICompatibleDeviceStep(ports)).toBe('failed');
        expect(stored).toEqual({ openai: 'sk-local', 'openai-compatible': 'sk-kept' });
        expect(ports.keys.write).not.toHaveBeenCalled();
        expect(settings().migrations?.aiCompatibleCredentialCopied).toBeUndefined();
    });

    it.each([[false, 'copied', {}], [true, 'kept-for-speech', { openai: 'sk-plain' }]] as const)(
        'moves the key on a device that keeps AI keys in plain text because its keyring always fails (speech on OpenAI: %s)',
        async (speechOnOpenAI, outcome, openaiLeft) => {
            const settingsFor: AppSettings = speechOnOpenAI
                ? { ...migrated, ai: { ...migrated.ai, speechToText: { provider: 'openai' } } }
                : migrated;
            const { ports, settings } = setup(settingsFor, {});
            const plaintext = new Map<string, string>([['openai', 'sk-plain']]);
            ports.keys = {
                read: async (slot) => plaintext.get(slot) ?? '',
                write: async (slot, value) => { if (value) plaintext.set(slot, value); else plaintext.delete(slot); },
            };
            expect(await runOpenAICompatibleDeviceStep(ports)).toBe(outcome);
            expect(Object.fromEntries(plaintext)).toEqual({ ...openaiLeft, 'openai-compatible': 'sk-plain' });
            expect(settings().migrations?.aiCompatibleCredentialCopied).toBe(true);
        },
    );

    it('reports failed when the cleared OpenAI slot can no longer be read back', async () => {
        const { ports, settings } = setup(migrated, {});
        const plaintext = new Map<string, string>([['openai', 'sk-plain']]);
        ports.keys = {
            read: async (slot) => {
                const value = plaintext.get(slot);
                if (value) return value;
                if (slot === 'openai-compatible') return '';
                throw new Error('keyring unavailable');
            },
            write: async (slot, value) => { if (value) plaintext.set(slot, value); else plaintext.delete(slot); },
        };
        expect(await runOpenAICompatibleDeviceStep(ports)).toBe('failed');
        expect(settings().migrations?.aiCompatibleCredentialCopied).toBeUndefined();
    });

    it('reports failed when clearing the OpenAI slot fails', async () => {
        const { ports, stored, settings } = setup(migrated, { openai: 'sk-local' });
        const write = ports.keys.write;
        ports.keys.write = vi.fn(async (slot, value) => { if (!value) throw new Error('keyring locked'); return write(slot, value); });
        expect(await runOpenAICompatibleDeviceStep(ports)).toBe('failed');
        expect(stored).toEqual({ openai: 'sk-local', 'openai-compatible': 'sk-local' });
        expect(settings().migrations?.aiCompatibleCredentialCopied).toBeUndefined();
    });

    it('leaves no legacy plain OpenAI copy behind with the shared key store', async () => {
        const storage = new Map<string, string>([['mindwtr-ai-key:openai', 'sk-legacy']]);
        const secrets = new Map<string, string>();
        const keyStore = createAIKeyStore({
            storage: {
                getItem: async (key) => storage.get(key) ?? null,
                setItem: async (key, value) => { storage.set(key, value); },
                removeItem: async (key) => { storage.delete(key); },
            },
            secrets: {
                getItem: async (key) => secrets.get(key) ?? null,
                setItem: async (key, value) => { secrets.set(key, value); },
                deleteItem: async (key) => { secrets.delete(key); },
            },
            vault: {
                isSecureStoreAvailable: async () => true,
                getSessionSecret: () => null,
                setSessionSecret: () => undefined,
                deleteSessionSecret: () => undefined,
                evacuateLegacySecretToSession: async () => undefined,
            },
        });
        const { ports } = setup(migrated, {});
        ports.keys = { read: (slot) => keyStore.load(slot), write: (slot, value) => keyStore.save(slot, value) };
        expect(await runOpenAICompatibleDeviceStep(ports)).toBe('copied');
        expect(storage.has('mindwtr-ai-key:openai')).toBe(false);
        expect(Object.fromEntries(secrets)).toEqual({ 'mindwtr-ai-key_openai-compatible': 'sk-legacy' });
    });

    it('moves a FOSS build on OpenAI to OpenAI-compatible, keeping its model, and then moves the key', async () => {
        const { ports, stored, settings } = setup({ ai: { provider: 'openai', model: 'qwen2.5' }, migrations: { aiProviderSplit: 'unchanged' } }, { openai: 'sk' }, { isFossBuild: true });
        expect(await runOpenAICompatibleDeviceStep(ports)).toBe('copied');
        expect(settings().ai).toEqual({ provider: 'openai-compatible', model: 'qwen2.5' });
        expect(settings().syncPreferencesUpdatedAt).toBeUndefined();
        expect(stored).toEqual({ 'openai-compatible': 'sk' });
        expect(logged).toEqual([expect.objectContaining({ context: expect.objectContaining({ fossBuild: true }) })]);
    });
});
