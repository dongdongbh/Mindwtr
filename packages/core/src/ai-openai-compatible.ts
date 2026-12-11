import { isOfficialOpenAIBaseUrl } from './ai/catalog';
import type { AiSettings, AppData } from './types';

type AIProvider = AiSettings['provider'];

export const toSyncedAIProvider = (provider: AIProvider): AIProvider => (
    provider === 'openai-compatible' ? 'openai' : provider
);

export function resolveSyncedAIProvider(provider: AIProvider, device: AiSettings | undefined): AIProvider {
    if (provider !== undefined && provider !== 'openai' && provider !== 'openai-compatible') return provider;
    if (device?.provider === 'openai' || device?.provider === 'openai-compatible') return device.provider;
    if (!isOfficialOpenAIBaseUrl(device?.baseUrl)) return 'openai-compatible';
    return provider === undefined ? undefined : 'openai';
}

const isOpenAIForm = (ai: AiSettings | undefined): ai is AiSettings => (
    ai !== undefined && (ai.provider === undefined || toSyncedAIProvider(ai.provider) === 'openai')
);

export function keepRemoteAIProviderForm<T extends AppData>(document: T, remote: AppData | null | undefined): T {
    const ai = document.settings.ai;
    const remoteAi = remote?.settings?.ai;
    if (!isOpenAIForm(ai) || !isOpenAIForm(remoteAi) || toSyncedAIProvider(ai.provider) === remoteAi.provider) return document;
    const withoutProvider: AiSettings = { ...ai };
    delete withoutProvider.provider;
    const keptAi = remoteAi.provider === undefined ? withoutProvider : { ...withoutProvider, provider: remoteAi.provider };
    return { ...document, settings: { ...document.settings, ai: keptAi } };
}
