import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OpenAICompatibleDeviceStepPorts } from '@mindwtr/core';

const stepMock = vi.hoisted(() => vi.fn());
const logWarnMock = vi.hoisted(() => vi.fn().mockResolvedValue(null));
const keyMocks = vi.hoisted(() => ({
    readAIKeyStrict: vi.fn(),
    writeAIKeyStrict: vi.fn(),
}));

vi.mock('@mindwtr/core', () => ({
    runOpenAICompatibleDeviceStep: stepMock,
    useTaskStore: { getState: () => ({ settings: {}, updateSettings: vi.fn() }) },
}));
vi.mock('./app-log', () => ({ logWarn: logWarnMock }));
vi.mock('./ai-config', () => keyMocks);

const loadStartup = async () => {
    vi.resetModules();
    return await import('./ai-openai-compatible-startup');
};

describe('startOpenAICompatibleDeviceStep', () => {
    beforeEach(() => {
        stepMock.mockReset().mockResolvedValue(null);
        logWarnMock.mockClear();
    });

    it('runs the core device step once per start with the strict key ports', async () => {
        const { startOpenAICompatibleDeviceStep } = await loadStartup();

        await startOpenAICompatibleDeviceStep();
        await startOpenAICompatibleDeviceStep();

        expect(stepMock).toHaveBeenCalledTimes(1);
        const ports = stepMock.mock.calls[0][0] as OpenAICompatibleDeviceStepPorts;
        expect(ports.isFossBuild).toBe(false);
        expect(ports.consent).toBeUndefined();
        expect(ports.keys.write).toBe(keyMocks.writeAIKeyStrict);
        keyMocks.readAIKeyStrict.mockResolvedValue('sk-plain');
        await expect(ports.keys.read('openai')).resolves.toBe('sk-plain');
        expect(keyMocks.readAIKeyStrict).toHaveBeenLastCalledWith('openai');
    });

    it('passes a keyring read error through for both slots, so the step retries instead of overwriting', async () => {
        const { startOpenAICompatibleDeviceStep } = await loadStartup();
        await startOpenAICompatibleDeviceStep();
        const ports = stepMock.mock.calls[0][0] as OpenAICompatibleDeviceStepPorts;
        keyMocks.readAIKeyStrict.mockRejectedValue(new Error('keyring locked'));

        await expect(ports.keys.read('openai-compatible')).rejects.toThrow('keyring locked');
        await expect(ports.keys.read('openai')).rejects.toThrow('keyring locked');
    });

    it('never rejects when the step fails, and logs no error message', async () => {
        stepMock.mockRejectedValue(new Error('sk-secret-value'));
        const { startOpenAICompatibleDeviceStep } = await loadStartup();

        await expect(startOpenAICompatibleDeviceStep()).resolves.toBeUndefined();

        expect(logWarnMock).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(logWarnMock.mock.calls)).not.toContain('sk-secret-value');
    });
});
