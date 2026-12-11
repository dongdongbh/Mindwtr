import { describe, expect, it } from 'vitest';
import {
    ANTHROPIC_COPILOT_DEFAULT_MODEL,
    ANTHROPIC_DEFAULT_MODEL,
    ANTHROPIC_MODEL_OPTIONS,
    GEMINI_COPILOT_DEFAULT_MODEL,
    GEMINI_DEFAULT_MODEL,
    GEMINI_MODEL_OPTIONS,
    OPENAI_COPILOT_DEFAULT_MODEL,
    OPENAI_DEFAULT_MODEL,
    OPENAI_MODEL_OPTIONS,
    getDefaultAIConfig,
    getDefaultCopilotModel,
    getModelOptions,
    isOfficialOpenAIBaseUrl,
    isOpenAIReasoningModel,
    resolveAnthropicModel,
    resolveGeminiModel,
    resolveOpenAIModel,
} from './catalog';

describe('current model lineup', () => {
    it('offers the GPT-6 tiers with terra as the default and luna as copilot', () => {
        expect(OPENAI_DEFAULT_MODEL).toBe('gpt-6.1-terra');
        expect(OPENAI_COPILOT_DEFAULT_MODEL).toBe('gpt-6-luna');
        expect(OPENAI_MODEL_OPTIONS).toEqual(['gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna']);
    });

    it('offers the Claude 5.5 tiers with Sonnet as the default and Haiku as copilot', () => {
        expect(ANTHROPIC_DEFAULT_MODEL).toBe('claude-sonnet-5-5');
        expect(ANTHROPIC_COPILOT_DEFAULT_MODEL).toBe('claude-haiku-5-5');
        expect(ANTHROPIC_MODEL_OPTIONS).toEqual(['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5']);
    });

    it('offers Gemini 3.8 Flash as the default and 3.5 Flash-Lite as copilot', () => {
        expect(GEMINI_DEFAULT_MODEL).toBe('gemini-3.8-flash');
        expect(GEMINI_COPILOT_DEFAULT_MODEL).toBe('gemini-3.5-flash-lite');
        expect(GEMINI_MODEL_OPTIONS).toEqual(['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite']);
    });
});

describe('retired model remaps', () => {
    it('remaps retired Gemini ids the way Google routes them', () => {
        expect(resolveGeminiModel('gemini-2.5-flash')).toBe('gemini-3.5-flash-lite');
        expect(resolveGeminiModel('gemini-2.5-pro')).toBe('gemini-3.8-flash');
        expect(resolveGeminiModel('gemini-3.7-flash')).toBe('gemini-3.8-flash');
        expect(resolveGeminiModel('gemini-3.5-flash')).toBe('gemini-3.6-flash');
        expect(resolveGeminiModel('gemini-3.1-flash-lite')).toBe('gemini-3.5-flash-lite');
        expect(resolveGeminiModel('gemini-2.0-flash-lite')).toBe(GEMINI_COPILOT_DEFAULT_MODEL);
        expect(resolveGeminiModel('gemini-1.5-flash')).toBe(GEMINI_DEFAULT_MODEL);
    });

    it('passes through current and custom Gemini ids untouched', () => {
        expect(resolveGeminiModel('gemini-3.6-flash')).toBe('gemini-3.6-flash');
        expect(resolveGeminiModel('my-custom-model')).toBe('my-custom-model');
        expect(resolveGeminiModel('')).toBe(GEMINI_DEFAULT_MODEL);
        expect(resolveGeminiModel(undefined)).toBe(GEMINI_DEFAULT_MODEL);
    });

    it('remaps retired Anthropic ids to the current tier', () => {
        expect(resolveAnthropicModel('claude-3-7-sonnet')).toBe(ANTHROPIC_DEFAULT_MODEL);
        expect(resolveAnthropicModel('claude-sonnet-4-5')).toBe('claude-sonnet-5-5');
        expect(resolveAnthropicModel('claude-sonnet-4-5-20250929')).toBe('claude-sonnet-5-5');
        expect(resolveAnthropicModel('claude-3-5-haiku-20241022')).toBe('claude-haiku-5-5');
        expect(resolveAnthropicModel('claude-opus-4-1')).toBe('claude-opus-5-5');
        expect(resolveAnthropicModel('claude-sonnet-4-20250514')).toBe(ANTHROPIC_DEFAULT_MODEL);
    });

    it('passes through current and legacy-but-active Anthropic ids untouched', () => {
        expect(resolveAnthropicModel('claude-sonnet-5')).toBe('claude-sonnet-5');
        expect(resolveAnthropicModel('claude-haiku-4-5')).toBe('claude-haiku-4-5');
        expect(resolveAnthropicModel('claude-opus-4-5')).toBe('claude-opus-4-5');
    });

    it('remaps retired and scheduled-for-shutdown OpenAI ids to the matching GPT-6 tier', () => {
        expect(resolveOpenAIModel('gpt-5')).toBe('gpt-6.1-terra');
        expect(resolveOpenAIModel('gpt-5-mini')).toBe('gpt-6.1-terra');
        expect(resolveOpenAIModel('gpt-5-nano')).toBe('gpt-6-luna');
        expect(resolveOpenAIModel('gpt-5-pro')).toBe('gpt-6.2-sol');
        expect(resolveOpenAIModel('o3')).toBe('gpt-6.2-sol');
        expect(resolveOpenAIModel('o3-pro')).toBe('gpt-6.2-sol');
        expect(resolveOpenAIModel('gpt-5.1')).toBe('gpt-6.1-terra');
        expect(resolveOpenAIModel('gpt-5.4-nano')).toBe('gpt-6-luna');
        expect(resolveOpenAIModel('gpt-4o-mini')).toBe('gpt-6-luna');
        expect(resolveOpenAIModel('gpt-4o-mini-2024-07-18')).toBe('gpt-6-luna');
        expect(resolveOpenAIModel('GPT-4.1')).toBe('gpt-6-luna');
        expect(resolveOpenAIModel('o1')).toBe('gpt-6.2-sol');
        expect(resolveOpenAIModel('o3-mini')).toBe('gpt-6-luna');
    });

    it('passes through current, not-deprecated and custom OpenAI ids untouched', () => {
        expect(resolveOpenAIModel('gpt-5.6-terra')).toBe('gpt-5.6-terra');
        expect(resolveOpenAIModel('gpt-6.2-sol')).toBe('gpt-6.2-sol');
        expect(resolveOpenAIModel('llama3.2')).toBe('llama3.2');
        expect(resolveOpenAIModel('')).toBe(OPENAI_DEFAULT_MODEL);
        expect(resolveOpenAIModel(undefined)).toBe(OPENAI_DEFAULT_MODEL);
    });
});

describe('OpenAI reasoning model detection', () => {
    it('treats GPT-5 and later and the o-series as reasoning models', () => {
        for (const model of ['gpt-5-mini', 'gpt-5.6-terra', 'gpt-6.1-terra', 'gpt-6-luna', 'gpt-6.2-astra', 'o3-mini', 'o4']) {
            expect(isOpenAIReasoningModel(model)).toBe(true);
        }
        for (const model of ['gpt-4o-mini', 'gpt-4.1', 'llama3.2', 'gpt-oss-20b']) {
            expect(isOpenAIReasoningModel(model)).toBe(false);
        }
    });
});

describe('isOfficialOpenAIBaseUrl', () => {
    it('accepts a blank base URL and the official host with an empty, /v1 or chat completions path', () => {
        for (const url of [undefined, null, '', '   ', 'https://api.openai.com', 'https://API.OpenAI.com/', 'https://api.openai.com/v1',
            ' https://api.openai.com/v1/ ', 'https://api.openai.com/v1//', 'https://api.openai.com/v1/chat/completions',
            'HTTPS://api.openai.com/v1/chat/completions/']) {
            expect(isOfficialOpenAIBaseUrl(url)).toBe(true);
        }
    });

    it('rejects every other host, scheme, port or path', () => {
        for (const url of ['http://api.openai.com/v1', 'https://api.openai.com:443/v1', 'https://api.openai.com.evil.test/v1',
            'https://eu.api.openai.com/v1', 'https://api.openai.com/v2', 'https://api.openai.com/v1/models',
            'https://api.openai.com/v1?x=1', 'http://localhost:11434/v1', 'https://openrouter.ai/api/v1', 'api.openai.com/v1']) {
            expect(isOfficialOpenAIBaseUrl(url)).toBe(false);
        }
    });
});

describe('OpenAI-compatible catalog', () => {
    it('suggests local model ids instead of the official OpenAI lineup', () => {
        expect(getModelOptions('openai-compatible')).toEqual(['llama3.2', 'qwen2.5', 'mistral', 'phi-4-mini']);
        expect(getDefaultAIConfig('openai-compatible')).toEqual({ provider: 'openai-compatible', apiKey: '', model: 'llama3.2', reasoningEffort: 'low' });
        expect(getDefaultCopilotModel('openai-compatible')).toBe('llama3.2');
    });
});
