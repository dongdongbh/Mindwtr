import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiSettings, AppSettings } from '@mindwtr/core';
import { buildAIConfig, buildCopilotConfig, isAIKeyRequired, loadAIKey, readAIKeyStrict, saveAIKey, writeAIKeyStrict } from './ai-config';
import { setNativeInvokeTransport } from './tauri-invoke';

const isTauriRuntimeMock = vi.hoisted(() => vi.fn(() => false));
const nativeFetchMock = vi.hoisted(() => vi.fn());
const logInfoMock = vi.hoisted(() => vi.fn().mockResolvedValue(null));

vi.mock('./app-log', () => ({ logInfo: logInfoMock, logError: vi.fn() }));

vi.mock('./runtime', () => ({
    isTauriRuntime: isTauriRuntimeMock,
}));

vi.mock('@tauri-apps/plugin-http', () => ({
    fetch: nativeFetchMock,
}));

const createSettings = (ai: AiSettings): AppSettings => ({ ai });

beforeEach(() => {
    isTauriRuntimeMock.mockReturnValue(false);
    nativeFetchMock.mockReset();
    logInfoMock.mockReset().mockResolvedValue(null);
});

describe('isAIKeyRequired', () => {
    it('requires key for default OpenAI endpoint', () => {
        expect(isAIKeyRequired(createSettings({
            provider: 'openai',
            model: 'gpt-4o-mini',
        }))).toBe(true);
    });

    it('does not require key for custom OpenAI-compatible endpoint', () => {
        expect(isAIKeyRequired(createSettings({
            provider: 'openai-compatible',
            model: 'llama3.2',
            baseUrl: 'http://localhost:11434/v1',
        }))).toBe(false);
    });

    it('requires key for official OpenAI even with a stored base URL', () => {
        expect(isAIKeyRequired(createSettings({
            provider: 'openai',
            model: 'llama3.2',
            baseUrl: 'http://localhost:11434/v1',
        }))).toBe(true);
    });

    it('requires key for non-openai providers', () => {
        expect(isAIKeyRequired(createSettings({
            provider: 'gemini',
            model: 'gemini-2.5-flash',
        }))).toBe(true);
    });
});

describe('buildAIConfig', () => {
    it('does not surface a diagnostics backend failure after cancellation', async () => {
        isTauriRuntimeMock.mockReturnValue(true);
        logInfoMock.mockRejectedValueOnce(new Error('diagnostics unavailable'));
        const config = await buildAIConfig(createSettings({ provider: 'openai' }), '');
        expect(() => config.onRequestStop?.('aborted')).not.toThrow();
        await Promise.resolve();
    });

    it.each([buildAIConfig, buildCopilotConfig])('logs only safe stop metadata for assistant and Copilot requests', async (buildConfig) => {
        isTauriRuntimeMock.mockReturnValue(true);
        const config = await buildConfig(createSettings({
            provider: 'openai',
            baseUrl: 'http://localhost:11434/v1',
            model: 'private-model',
            requestTimeoutSeconds: 120,
        }), 'private-credential');
        expect(config.timeoutMs).toBe(120_000);
        expect(logInfoMock).not.toHaveBeenCalled();
        config.onRequestStop?.('timeout');
        expect(logInfoMock).toHaveBeenCalledExactlyOnceWith('AI request stopped without retry', {
            scope: 'ai',
            extra: {
                releaseCheck: 'v1.3.0/ai-request-stop-once',
                outcome: 'timeout',
                provider: 'openai',
                timeoutMs: 120_000,
            },
        });
    });

    it('uses Tauri native HTTP fetch in the desktop runtime', async () => {
        isTauriRuntimeMock.mockReturnValue(true);

        const config = await buildAIConfig(createSettings({
            provider: 'openai',
            model: 'gpt-4o-mini',
        }), 'test-key');

        expect(config.fetcher).toBe(nativeFetchMock);
    });
});

describe('AI key ports', () => {
    const invokeMock = vi.fn();

    beforeEach(() => {
        isTauriRuntimeMock.mockReturnValue(true);
        invokeMock.mockReset();
        setNativeInvokeTransport(invokeMock as never);
    });

    afterEach(() => {
        setNativeInvokeTransport(null);
    });

    it('sends the OpenAI-compatible key to its own native slot', async () => {
        invokeMock.mockResolvedValue(undefined);

        await saveAIKey('openai-compatible', 'sk-local');
        await writeAIKeyStrict('openai-compatible', 'sk-local');

        expect(invokeMock).toHaveBeenNthCalledWith(1, 'set_ai_key', { provider: 'openai-compatible', value: 'sk-local' });
        expect(invokeMock).toHaveBeenNthCalledWith(2, 'set_ai_key_strict', { provider: 'openai-compatible', value: 'sk-local' });
    });

    it('saves keys one after another in the order they were typed', async () => {
        const answers: Array<() => void> = [];
        invokeMock.mockImplementation(() => new Promise<void>((resolve) => { answers.push(resolve); }));

        const first = saveAIKey('openai', 's');
        const second = saveAIKey('openai', 'sk');
        await vi.waitFor(() => expect(invokeMock).toHaveBeenCalledTimes(1));
        answers[0]();
        await first;
        await vi.waitFor(() => expect(invokeMock).toHaveBeenCalledTimes(2));
        expect(invokeMock).toHaveBeenLastCalledWith('set_ai_key', { provider: 'openai', value: 'sk' });
        answers[1]();
        await second;
    });

    it('a keyring failure rejects every save and every strict read, and the UI reads an empty slot', async () => {
        invokeMock.mockRejectedValue(new Error('keyring locked'));

        await expect(loadAIKey('openai')).resolves.toBe('');
        await expect(saveAIKey('openai', 'sk')).rejects.toThrow('keyring locked');
        await expect(readAIKeyStrict('openai')).rejects.toThrow('keyring locked');
        await expect(writeAIKeyStrict('openai-compatible', '')).rejects.toThrow('keyring locked');
        expect(invokeMock).toHaveBeenCalledWith('get_ai_key_strict', { provider: 'openai' });
        expect(invokeMock).toHaveBeenCalledWith('set_ai_key_strict', { provider: 'openai-compatible', value: null });
    });

    it('strict ports reject outside the native runtime instead of reading an empty slot', async () => {
        isTauriRuntimeMock.mockReturnValue(false);

        await expect(readAIKeyStrict('openai')).rejects.toThrow();
        await expect(writeAIKeyStrict('openai', 'sk')).rejects.toThrow();
        expect(invokeMock).not.toHaveBeenCalled();
    });
});
