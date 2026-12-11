import { isOfficialOpenAIBaseUrl } from './ai/catalog';
import { readAIProviderConsent, recordAIProviderConsent } from './ai-settings-model';
import { logInfo } from './logger';
import type { AppSettings } from './types';

type OpenAIKeySlot = 'openai' | 'openai-compatible';

export type OpenAICompatibleCredentialCopy = 'copied' | 'skipped' | 'failed' | 'kept-for-speech';

export const OPENAI_COMPATIBLE_RELEASE_CHECK = 'v1.4.0/ai-openai-compatible-split';

export function migrateOpenAICompatibleSettings(settings: AppSettings): AppSettings | null {
    if (settings.migrations?.aiProviderSplit) return null;
    const ai = settings.ai;
    const migrate = ai !== undefined && (ai.provider ?? 'openai') === 'openai' && !isOfficialOpenAIBaseUrl(ai.baseUrl);
    return {
        ...settings,
        ...(migrate ? { ai: { ...ai, provider: 'openai-compatible' } } : {}),
        migrations: { ...settings.migrations, aiProviderSplit: migrate ? 'compatible' : 'unchanged' },
    };
}

export type OpenAICompatibleDeviceStepPorts = {
    settings: () => AppSettings;
    updateSettings: (updates: Partial<AppSettings>) => Promise<unknown>;
    isFossBuild: boolean;
    keys: {
        read: (slot: OpenAIKeySlot) => Promise<string>;
        write: (slot: OpenAIKeySlot, value: string) => Promise<void>;
    };
    consent?: {
        getItem(key: string): Promise<string | null>;
        setItem(key: string, value: string): Promise<void>;
    };
};

async function copyOpenAIKeyToCompatible(
    keys: OpenAICompatibleDeviceStepPorts['keys'],
    speechUsesOpenAI: boolean,
): Promise<OpenAICompatibleCredentialCopy> {
    try {
        const official = await keys.read('openai');
        if (!official) return 'skipped';
        const compatible = await keys.read('openai-compatible');
        if (!compatible) {
            await keys.write('openai-compatible', official);
            if (await keys.read('openai-compatible') !== official) return 'failed';
        } else if (compatible !== official) {
            return 'skipped';
        }
        if (speechUsesOpenAI) return 'kept-for-speech';
        await keys.write('openai', '');
        return await keys.read('openai').catch(() => '') === official ? 'failed' : 'copied';
    } catch {
        return 'failed';
    }
}

async function carryOpenAIConsent(consent: NonNullable<OpenAICompatibleDeviceStepPorts['consent']>): Promise<void> {
    const ignore = () => {};
    const recorded = await readAIProviderConsent(consent, ignore);
    if (recorded.openai && !recorded['openai-compatible']) await recordAIProviderConsent(consent, 'openai-compatible', ignore);
}

export async function runOpenAICompatibleDeviceStep(ports: OpenAICompatibleDeviceStepPorts): Promise<OpenAICompatibleCredentialCopy | null> {
    let settings = ports.settings();
    const fossCorrection = ports.isFossBuild && settings.ai !== undefined && (settings.ai.provider ?? 'openai') === 'openai';
    if (fossCorrection) {
        await ports.updateSettings({
            ai: { ...settings.ai, provider: 'openai-compatible' },
            migrations: { ...settings.migrations, aiProviderSplit: 'compatible' },
        });
        settings = ports.settings();
    }
    const migrations = settings.migrations;
    if (migrations?.aiProviderSplit !== 'compatible' || migrations.aiCompatibleCredentialCopied) return null;
    const credentialCopy = await copyOpenAIKeyToCompatible(ports.keys, settings.ai?.speechToText?.provider === 'openai');
    if (credentialCopy !== 'failed') {
        if (ports.consent) await carryOpenAIConsent(ports.consent);
        const current = ports.settings();
        await ports.updateSettings({ migrations: { ...current.migrations, aiCompatibleCredentialCopied: true } });
    }
    logInfo('AI provider moved to OpenAI-compatible on this device', {
        scope: 'ai',
        context: {
            releaseCheck: OPENAI_COMPATIBLE_RELEASE_CHECK,
            migrated: true,
            fossBuild: ports.isFossBuild,
            credentialCopy,
        },
    });
    return credentialCopy;
}
