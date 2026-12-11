import { isOfficialOpenAIBaseUrl } from './ai/catalog';
import type { AiSettings } from './types';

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
