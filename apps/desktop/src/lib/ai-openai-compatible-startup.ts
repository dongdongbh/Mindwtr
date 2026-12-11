import { runOpenAICompatibleDeviceStep, useTaskStore } from '@mindwtr/core';
import { readAIKeyStrict, writeAIKeyStrict } from './ai-config';
import { logWarn } from './app-log';

let started = false;

export async function startOpenAICompatibleDeviceStep(): Promise<void> {
    if (started) return;
    started = true;
    try {
        await runOpenAICompatibleDeviceStep({
            settings: () => useTaskStore.getState().settings,
            updateSettings: (updates) => useTaskStore.getState().updateSettings(updates),
            isFossBuild: false,
            keys: {
                read: (slot) => (slot === 'openai-compatible' ? readAIKeyStrict(slot).catch(() => '') : readAIKeyStrict(slot)),
                write: writeAIKeyStrict,
            },
        });
    } catch {
        await logWarn('OpenAI-compatible device step failed', { scope: 'ai' }).catch(() => undefined);
    }
}
