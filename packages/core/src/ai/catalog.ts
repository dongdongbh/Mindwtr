import type { AIProviderConfig, AIProviderId, AIReasoningEffort } from './types';


export const OPENAI_DEFAULT_MODEL = 'gpt-6.1-terra';
export const OPENAI_FAST_MODEL = 'gpt-6-luna';
export const OPENAI_SMART_MODEL = 'gpt-6.2-sol';
export const OPENAI_FLAGSHIP_MODEL = 'gpt-6.2-astra';
export const GEMINI_DEFAULT_MODEL = 'gemini-3.8-flash';
export const ANTHROPIC_DEFAULT_MODEL = 'claude-sonnet-5-5';
export const ANTHROPIC_SMART_MODEL = 'claude-opus-5-5';
export const OPENAI_COPILOT_DEFAULT_MODEL = OPENAI_FAST_MODEL;
export const GEMINI_COPILOT_DEFAULT_MODEL = 'gemini-3.5-flash-lite';
export const ANTHROPIC_COPILOT_DEFAULT_MODEL = 'claude-haiku-5-5';
export const DEFAULT_GEMINI_THINKING_BUDGET = 0;
export const DEFAULT_ANTHROPIC_THINKING_BUDGET = 0;

export const OPENAI_COMPATIBLE_MODEL_OPTIONS = ['llama3.2', 'qwen2.5', 'mistral', 'phi-4-mini'];
export const OPENAI_COMPATIBLE_DEFAULT_MODEL = OPENAI_COMPATIBLE_MODEL_OPTIONS[0];

export const OPENAI_MODEL_OPTIONS = [
    OPENAI_FLAGSHIP_MODEL,
    OPENAI_SMART_MODEL,
    OPENAI_DEFAULT_MODEL,
    OPENAI_FAST_MODEL,
];
export const GEMINI_MODEL_OPTIONS = [
    GEMINI_DEFAULT_MODEL,
    'gemini-3.6-flash',
    GEMINI_COPILOT_DEFAULT_MODEL,
];


export const ANTHROPIC_MODEL_OPTIONS = [
    ANTHROPIC_DEFAULT_MODEL,
    ANTHROPIC_SMART_MODEL,
    ANTHROPIC_COPILOT_DEFAULT_MODEL,
];


const RETIRED_OPENAI_MODELS: Record<string, string> = {
    'gpt-3.5-turbo': OPENAI_FAST_MODEL,
    'gpt-4': OPENAI_DEFAULT_MODEL,
    'gpt-4-turbo': OPENAI_DEFAULT_MODEL,
    'gpt-4-32k': OPENAI_DEFAULT_MODEL,
    'gpt-4o': OPENAI_FAST_MODEL,
    'gpt-4o-2024-05-13': OPENAI_FAST_MODEL,
    'gpt-4o-2024-08-06': OPENAI_FAST_MODEL,
    'gpt-4o-2024-11-20': OPENAI_FAST_MODEL,
    'gpt-4o-mini': OPENAI_FAST_MODEL,
    'gpt-4o-mini-2024-07-18': OPENAI_FAST_MODEL,
    'gpt-4.1': OPENAI_FAST_MODEL,
    'gpt-4.1-2025-04-14': OPENAI_FAST_MODEL,
    'gpt-4.1-mini': OPENAI_FAST_MODEL,
    'gpt-4.1-mini-2025-04-14': OPENAI_FAST_MODEL,
    'gpt-4.1-nano': OPENAI_FAST_MODEL,
    'o1': OPENAI_SMART_MODEL,
    'o1-mini': OPENAI_FAST_MODEL,
    'o1-preview': OPENAI_SMART_MODEL,
    'o1-pro': OPENAI_SMART_MODEL,
    'o3': OPENAI_SMART_MODEL,
    'o3-pro': OPENAI_SMART_MODEL,
    'o3-mini': OPENAI_FAST_MODEL,
    'o4-mini': OPENAI_FAST_MODEL,
    'gpt-5': OPENAI_DEFAULT_MODEL,
    'gpt-5-mini': OPENAI_DEFAULT_MODEL,
    'gpt-5-nano': OPENAI_FAST_MODEL,
    'gpt-5-pro': OPENAI_SMART_MODEL,
    'gpt-5.1': OPENAI_DEFAULT_MODEL,
    'gpt-5.4-nano': OPENAI_FAST_MODEL,
};

export function resolveOpenAIModel(model?: string | null): string {
    const id = String(model ?? '').trim();
    if (!id) return OPENAI_DEFAULT_MODEL;
    return RETIRED_OPENAI_MODELS[id.toLowerCase()] ?? id;
}

export function isOpenAIReasoningModel(model: string): boolean {
    const id = model.trim().toLowerCase();
    const generation = /^gpt-(\d+)/.exec(id);
    return (generation !== null && Number(generation[1]) >= 5) || /^o\d+(?:-|$)/.test(id);
}

const RETIRED_GEMINI_MODELS: Record<string, string> = {
    'gemini-1.5-flash': GEMINI_DEFAULT_MODEL,
    'gemini-1.5-flash-8b': GEMINI_COPILOT_DEFAULT_MODEL,
    'gemini-1.5-pro': GEMINI_DEFAULT_MODEL,
    'gemini-2.0-flash': GEMINI_DEFAULT_MODEL,
    'gemini-2.0-flash-lite': GEMINI_COPILOT_DEFAULT_MODEL,
    'gemini-2.5-flash': GEMINI_COPILOT_DEFAULT_MODEL,
    'gemini-2.5-flash-lite': GEMINI_COPILOT_DEFAULT_MODEL,
    'gemini-2.5-pro': GEMINI_DEFAULT_MODEL,
    'gemini-3-flash-preview': GEMINI_DEFAULT_MODEL,
    'gemini-3.1-flash-lite': GEMINI_COPILOT_DEFAULT_MODEL,
    'gemini-3.5-flash': 'gemini-3.6-flash',
    'gemini-3.7-flash': GEMINI_DEFAULT_MODEL,
};

export function resolveGeminiModel(model?: string | null): string {
    const id = String(model ?? '').trim();
    if (!id) return GEMINI_DEFAULT_MODEL;
    return RETIRED_GEMINI_MODELS[id.toLowerCase()] ?? id;
}

const RETIRED_ANTHROPIC_MODELS: Record<string, string> = {
    'claude-2.0': ANTHROPIC_DEFAULT_MODEL,
    'claude-2.1': ANTHROPIC_DEFAULT_MODEL,
    'claude-3-sonnet-20240229': ANTHROPIC_DEFAULT_MODEL,
    'claude-3-5-sonnet-20240620': ANTHROPIC_DEFAULT_MODEL,
    'claude-3-5-sonnet-20241022': ANTHROPIC_DEFAULT_MODEL,
    'claude-3-7-sonnet': ANTHROPIC_DEFAULT_MODEL,
    'claude-3-7-sonnet-20250219': ANTHROPIC_DEFAULT_MODEL,
    'claude-3-haiku-20240307': ANTHROPIC_COPILOT_DEFAULT_MODEL,
    'claude-3-5-haiku': ANTHROPIC_COPILOT_DEFAULT_MODEL,
    'claude-3-5-haiku-20241022': ANTHROPIC_COPILOT_DEFAULT_MODEL,
    'claude-3-opus-20240229': ANTHROPIC_SMART_MODEL,
    'claude-opus-4': ANTHROPIC_SMART_MODEL,
    'claude-opus-4-0': ANTHROPIC_SMART_MODEL,
    'claude-opus-4-20250514': ANTHROPIC_SMART_MODEL,
    'claude-opus-4-1': ANTHROPIC_SMART_MODEL,
    'claude-opus-4-1-20250805': ANTHROPIC_SMART_MODEL,
    'claude-sonnet-4': ANTHROPIC_DEFAULT_MODEL,
    'claude-sonnet-4-0': ANTHROPIC_DEFAULT_MODEL,
    'claude-sonnet-4-20250514': ANTHROPIC_DEFAULT_MODEL,
    'claude-sonnet-4-5': ANTHROPIC_DEFAULT_MODEL,
    'claude-sonnet-4-5-20250929': ANTHROPIC_DEFAULT_MODEL,
};

export function resolveAnthropicModel(model?: string | null): string {
    const id = String(model ?? '').trim();
    if (!id) return ANTHROPIC_DEFAULT_MODEL;
    return RETIRED_ANTHROPIC_MODELS[id.toLowerCase()] ?? id;
}

const OFFICIAL_OPENAI_ORIGIN = 'https://api.openai.com';
const OFFICIAL_OPENAI_PATHS = new Set(['', '/v1', '/v1/chat/completions']);

export const OPENAI_COMPATIBLE_NEEDS_BASE_URL = 'OpenAI-compatible needs the base URL of your server. Enter it in Settings › AI assistant.';

export function isOfficialOpenAIBaseUrl(baseUrl?: string | null): boolean {
    const trimmed = String(baseUrl ?? '').trim().replace(/\/+$/, '');
    if (!trimmed) return true;
    const origin = trimmed.slice(0, OFFICIAL_OPENAI_ORIGIN.length);
    return origin.toLowerCase() === OFFICIAL_OPENAI_ORIGIN
        && OFFICIAL_OPENAI_PATHS.has(trimmed.slice(OFFICIAL_OPENAI_ORIGIN.length));
}

export const DEFAULT_REASONING_EFFORT: AIReasoningEffort = 'low';


export const COPILOT_REASONING_EFFORT: AIReasoningEffort = 'low';

export function getDefaultAIConfig(provider: AIProviderId): AIProviderConfig {
    return {
        provider,
        apiKey: '',
        model:
            provider === 'openai'
                ? OPENAI_DEFAULT_MODEL
                : provider === 'openai-compatible'
                    ? OPENAI_COMPATIBLE_DEFAULT_MODEL
                    : provider === 'anthropic'
                        ? ANTHROPIC_DEFAULT_MODEL
                        : GEMINI_DEFAULT_MODEL,
        reasoningEffort: DEFAULT_REASONING_EFFORT,
        ...(provider === 'gemini' ? { thinkingBudget: DEFAULT_GEMINI_THINKING_BUDGET } : {}),
        ...(provider === 'anthropic' ? { thinkingBudget: DEFAULT_ANTHROPIC_THINKING_BUDGET } : {}),
    };
}

export function getModelOptions(provider: AIProviderId): string[] {
    if (provider === 'openai') return OPENAI_MODEL_OPTIONS;
    if (provider === 'openai-compatible') return OPENAI_COMPATIBLE_MODEL_OPTIONS;
    if (provider === 'anthropic') return ANTHROPIC_MODEL_OPTIONS;
    return GEMINI_MODEL_OPTIONS;
}

export function getDefaultCopilotModel(provider: AIProviderId): string {
    if (provider === 'openai') return OPENAI_COPILOT_DEFAULT_MODEL;
    if (provider === 'openai-compatible') return OPENAI_COMPATIBLE_DEFAULT_MODEL;
    if (provider === 'anthropic') return ANTHROPIC_COPILOT_DEFAULT_MODEL;
    return GEMINI_COPILOT_DEFAULT_MODEL;
}

export function getCopilotModelOptions(provider: AIProviderId): string[] {
    return getModelOptions(provider);
}
