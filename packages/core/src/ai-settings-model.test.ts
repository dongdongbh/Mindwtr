import { describe, expect, it, vi } from 'vitest';

import { createAIKeyStore } from './ai-config';
import {
    canFetchAIChatModels,
    getAIConsentPrompt,
    getAIProviderDefaultsPatch,
    getAIProviderLabel,
    getAIProviderPolicyUrl,
    getFossAIProviderCorrection,
    getFossSpeechCorrection,
    getSpeechConsentPrompt,
    getSpeechModelListKind,
    needsFossAIProviderReset,
    readAIProviderConsent,
    recordAIProviderConsent,
    resolveAISettingsScreenState,
    speechConsentFor,
} from './ai-settings-model';
import { createSyncSecretVault } from './sync-secret-storage';

const memoryStorage = (entries: Record<string, string> = {}) => {
    const items = new Map(Object.entries(entries));
    return {
        items,
        getItem: async (key: string) => items.get(key) ?? null,
        setItem: async (key: string, value: string) => { items.set(key, value); },
        removeItem: async (key: string) => { items.delete(key); },
    };
};

describe('AI keys (createAIKeyStore)', () => {
    const keystore = (available: boolean) => {
        const items = new Map<string, string>();
        const writes: unknown[][] = [];
        return {
            items,
            writes,
            port: {
                isAvailable: async () => available,
                getItem: async (key: string) => items.get(key) ?? null,
                setItem: async (key: string, value: string, accessibility: string) => { writes.push([key, accessibility]); items.set(key, value); },
                deleteItem: async (key: string) => { items.delete(key); },
            },
        };
    };

    it('moves a legacy plaintext key into the keystore, readable when unlocked, and clears the plaintext', async () => {
        const storage = memoryStorage({ 'mindwtr-ai-key:openai': 'sk-legacy-1' });
        const secure = keystore(true);
        const store = createAIKeyStore({ storage, secrets: secure.port, vault: createSyncSecretVault(secure.port) });
        await expect(store.load('openai')).resolves.toBe('sk-legacy-1');
        expect(secure.items.get('mindwtr-ai-key_openai')).toBe('sk-legacy-1');
        expect(secure.writes).toEqual([['mindwtr-ai-key_openai', 'when-unlocked']]);
        expect(storage.items.size).toBe(0);
        await store.save('openai', '');
        expect(secure.items.size).toBe(0);
    });

    it('keeps a key in memory only when the keystore is unsupported', async () => {
        const storage = memoryStorage();
        const secure = keystore(false);
        const store = createAIKeyStore({ storage, secrets: secure.port, vault: createSyncSecretVault(secure.port) });
        await store.save('gemini', 'session-key');
        expect(storage.items.size).toBe(0);
        expect(secure.items.size).toBe(0);
        await expect(store.load('gemini')).resolves.toBe('session-key');
    });
});

describe('AI provider consent record', () => {
    it('reads only true entries, and an unreadable record as none (warned once per read)', async () => {
        const warn = vi.fn();
        expect(await readAIProviderConsent(memoryStorage({ 'mindwtr-ai-provider-consent-v1': '{"openai":true,"gemini":"yes"}' }), warn))
            .toEqual({ openai: true, gemini: false });
        expect(await readAIProviderConsent(memoryStorage({ 'mindwtr-ai-provider-consent-v1': 'not json' }), warn)).toEqual({});
        expect(warn).toHaveBeenCalledTimes(1);
    });

    it('adds a provider to the record', async () => {
        const storage = memoryStorage({ 'mindwtr-ai-provider-consent-v1': '{"openai":true}' });
        await recordAIProviderConsent(storage, 'anthropic', vi.fn());
        expect(JSON.parse(storage.items.get('mindwtr-ai-provider-consent-v1')!)).toEqual({ openai: true, anthropic: true });
    });
});

describe('AI settings screen rules', () => {
    it('shows a FOSS build its local provider and Whisper whatever is stored', () => {
        const state = resolveAISettingsScreenState({ ai: { provider: 'gemini', speechToText: { provider: 'openai' } } }, true);
        expect(state.aiProvider).toBe('openai');
        expect(state.aiModel).toBe('llama3.2');
        expect(resolveAISettingsScreenState({ ai: { provider: 'openai-compatible' } }, true).aiProvider).toBe('openai-compatible');
        expect(state.speechProvider).toBe('whisper');
        expect(getFossSpeechCorrection({ provider: 'openai' }, true)).toEqual({ provider: 'whisper', model: 'whisper-tiny' });
        expect(getFossSpeechCorrection({ provider: 'whisper', model: 'whisper-base' }, true)).toBeNull();
    });

    it('moves a FOSS build to OpenAI-compatible, keeping the model of a stored OpenAI provider', () => {
        expect(getFossAIProviderCorrection('openai', true)).toEqual({ provider: 'openai-compatible' });
        expect(getFossAIProviderCorrection(undefined, true)).toEqual({ provider: 'openai-compatible' });
        expect(getFossAIProviderCorrection('openai-compatible', true)).toBeNull();
        expect(getFossAIProviderCorrection('gemini', true)).toEqual({
            provider: 'openai-compatible', model: 'llama3.2', copilotModel: 'llama3.2', reasoningEffort: 'low', thinkingBudget: 0,
        });
        expect(getFossAIProviderCorrection('gemini', false)).toBeNull();
    });

    it('keeps a FOSS React Native device on OpenAI-compatible instead of resetting it to the local OpenAI defaults', () => {
        expect(needsFossAIProviderReset('openai-compatible', true)).toBe(false);
        expect(needsFossAIProviderReset('openai', true)).toBe(false);
        expect(needsFossAIProviderReset(undefined, true)).toBe(false);
        expect(needsFossAIProviderReset('gemini', true)).toBe(true);
        expect(needsFossAIProviderReset('gemini', false)).toBe(false);
    });

    it('names OpenAI-compatible apart from official OpenAI, with no provider policy link', () => {
        const t = (key: string) => key;
        const translators = { t, tr: t };
        expect(getAIProviderLabel('openai-compatible', false, translators)).toBe('settings.aiProviderOpenAICompatible');
        expect(getAIProviderLabel('openai', false, translators)).toBe('settings.aiProviderOpenAI');
        expect(getAIProviderLabel('openai', true, translators)).toBe('settings.aiMobile.localCustomOpenaiCompatible');
        expect(getAIProviderPolicyUrl('openai-compatible', false)).toBe('');
        expect(getAIProviderPolicyUrl('openai', false)).toBe('https://openai.com/policies/privacy-policy');
        expect(getAIConsentPrompt('openai-compatible', false, translators).message).toBe('settings.aiMobile.toUseAiAssistantYourTaskTextAndOptionalNotes');
    });

    it('fetches chat models without a key only for an OpenAI request with a base URL', () => {
        expect(canFetchAIChatModels({ isFossBuild: false, provider: 'openai-compatible', apiKey: '', baseUrl: 'http://x' })).toBe(true);
        expect(canFetchAIChatModels({ isFossBuild: false, provider: 'gemini', apiKey: '', baseUrl: 'http://x' })).toBe(false);
        expect(canFetchAIChatModels({ isFossBuild: false, provider: 'openai', apiKey: 'k', baseUrl: '' })).toBe(true);
        expect(canFetchAIChatModels({ isFossBuild: false, provider: 'openai-compatible', apiKey: 'k', baseUrl: '' })).toBe(false);
        expect(canFetchAIChatModels({ isFossBuild: false, provider: 'openai-compatible', apiKey: 'k', baseUrl: 'https://api.openai.com/v1' })).toBe(false);
    });

    it('gives a provider its defaults', () => {
        expect(getAIProviderDefaultsPatch('anthropic', false)).toEqual({
            provider: 'anthropic', model: 'claude-sonnet-5-5', copilotModel: 'claude-haiku-5-5', reasoningEffort: 'low', thinkingBudget: 0,
        });
    });

    it('asks a speech provider for its models only with a key, or an OpenAI base URL', () => {
        expect(getSpeechModelListKind({ provider: 'whisper', apiKey: 'k', baseUrl: '' })).toBeNull();
        expect(getSpeechModelListKind({ provider: 'gemini', apiKey: '', baseUrl: 'http://x' })).toBeNull();
        expect(getSpeechModelListKind({ provider: 'openai', apiKey: '', baseUrl: 'http://x' })).toBe('transcription');
        expect(getSpeechModelListKind({ provider: 'gemini', apiKey: 'k', baseUrl: '' })).toBe('chat');
    });
});

describe('speech-to-text model lineup', () => {
    it('defaults Gemini speech to Gemini 3.8 Flash and offers only current speech models', async () => {
        const model = await import('./ai-settings-model');
        expect(model.DEFAULT_GEMINI_STT_MODEL).toBe('gemini-3.8-flash');
        expect(model.GEMINI_STT_MODEL_OPTIONS).toEqual(['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite']);
        expect(model.DEFAULT_OPENAI_STT_MODEL).toBe('gpt-transcribe');
        expect(model.OPENAI_STT_MODEL_OPTIONS).toEqual(['gpt-transcribe']);
    });
});


describe('speech consent', () => {
    it('asks only when a change turns on speech to a cloud provider that was not already on', () => {
        expect(speechConsentFor({ enabled: false, provider: 'gemini' }, { enabled: true, provider: 'gemini' })).toBe('gemini');
        expect(speechConsentFor({ enabled: true, provider: 'whisper' }, { enabled: true, provider: 'openai' })).toBe('openai');
        expect(speechConsentFor({ enabled: true, provider: 'parakeet' }, { enabled: true, provider: 'gemini' })).toBe('gemini');
        expect(speechConsentFor({ enabled: true, provider: 'openai' }, { enabled: true, provider: 'openai' })).toBeNull();
        expect(speechConsentFor({ enabled: false, provider: 'whisper' }, { enabled: false, provider: 'openai' })).toBeNull();
        expect(speechConsentFor({ enabled: false, provider: 'whisper' }, { enabled: true, provider: 'whisper' })).toBeNull();
        expect(speechConsentFor({ enabled: true, provider: 'gemini' }, { enabled: true, provider: 'parakeet' })).toBeNull();
        expect(speechConsentFor({ enabled: true, provider: 'gemini' }, { enabled: false, provider: 'gemini' })).toBeNull();
    });

    it('says where the recordings go, with the assistant consent buttons', () => {
        const t = (key: string) => key;
        expect(getSpeechConsentPrompt('gemini', { t, tr: t })).toEqual({ title: 'settings.speechEnable', message: 'settings.speechGeminiDisclosure',
            cancel: 'common.cancel', agree: 'settings.aiConsentAgree' });
        expect(getSpeechConsentPrompt('openai', { t, tr: t }).message).toBe('settings.speechOpenAIDisclosure');
    });
});
