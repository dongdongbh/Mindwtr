import { flushPendingSave, logInfo, logWarn, useTaskStore, type NativeAIHost } from '@mindwtr/core';
import type { AIKeyStore } from '../../../packages/core/src/ai-config';
import { runOpenAICompatibleDeviceStep } from '../../../packages/core/src/ai-openai-compatible-migration';


type KeyValue = {
    get(key: string): Promise<string | null>;
    set(key: string, value: string): Promise<void>;
    remove(key: string): Promise<void>;
};


type Secrets = {
    getSecret(key: string): Promise<string | null>;
    setSecret(key: string, value: string): Promise<void>;
    deleteSecret(key: string): Promise<void>;
};


export const createNativeAI = (keyValue: KeyValue, secrets: () => Secrets, isFossBuild: boolean, whisper?: NativeAIHost['whisper']): NativeAIHost => ({

    platform: { isFossBuild },
    storage: {
        getItem: (key) => keyValue.get(key),
        setItem: (key, value) => keyValue.set(key, value),
        removeItem: (key) => keyValue.remove(key),
    },
    secrets: {
        get: (key) => secrets().getSecret(key),
        set: (key, value) => secrets().setSecret(key, value),
        delete: (key) => secrets().deleteSecret(key),
    },
    ...(whisper ? { whisper } : {}),
    log: {
        warn: (message) => { try { logWarn(message, { scope: 'ai' }); } catch {                                                    } },
        info: (message, context) => { try { logInfo(message, { scope: context.scope, context: context.extra }); } catch {                } },
    },
});


export const runNativeAIProviderSplit = async (ai: NativeAIHost, keys: AIKeyStore): Promise<void> => {
    try {
        await runOpenAICompatibleDeviceStep({
            settings: () => useTaskStore.getState().settings,
            updateSettings: (updates) => useTaskStore.getState().updateSettings(updates),
            isFossBuild: ai.platform.isFossBuild,
            keys: { read: (slot) => keys.load(slot), write: (slot, value) => keys.save(slot, value) },
            consent: ai.storage,
        });
        await flushPendingSave();
    } catch {
        try { logWarn('Native Android AI provider split step failed', { scope: 'ai' }); } catch { }
    }
};
