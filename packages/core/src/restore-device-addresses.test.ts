import { afterEach, describe, expect, it } from 'vitest';
import { countServerAddressesNotRestored, prepareRestoredBackupDataForSync, serializeBackupData, validateBackupJson } from './backup-transfer';
import { applyImportSource } from './import-runner';
import { consoleLogger, setLogger, type LogPayload } from './logger';
import type { AppData } from './types';

const AT = '2026-12-01T12:00:00.000Z';
const LATER = '2026-12-02T12:00:00.000Z';
const FILE_SERVER = 'https://from-the-file.example';

const library = (settings: AppData['settings']): AppData => ({ tasks: [], projects: [], sections: [], areas: [], people: [], settings });
const fileSettings = (): AppData['settings'] => ({
    syncPreferences: { ai: true },
    syncPreferencesUpdatedAt: { preferences: LATER, ai: LATER },
    network: { proxyUrl: `${FILE_SERVER}:8080` },
    ai: { enabled: true, provider: 'openai', model: 'file-model', apiKey: 'made-up', baseUrl: `${FILE_SERVER}/v1`, openAIExtraBodyParams: { file: true },
        speechToText: { enabled: true, provider: 'whisper', model: 'tiny', baseUrl: `${FILE_SERVER}/speech`, offlineModelPath: '/file/model.bin' } },
});
const deviceSettings = (): AppData['settings'] => ({
    syncPreferences: { ai: true },
    syncPreferencesUpdatedAt: { preferences: AT, ai: AT },
    network: { proxyUrl: 'http://proxy.device.example:3128' },
    ai: { enabled: false, provider: 'openai-compatible', baseUrl: 'http://127.0.0.1:1234/v1', openAIExtraBodyParams: { device: true },
        speechToText: { provider: 'whisper', model: 'tiny', baseUrl: 'http://127.0.0.1:8000/v1', offlineModelPath: '/device/model.bin' } },
});
const file = (settings = fileSettings()) => validateBackupJson(serializeBackupData(library(settings))).data!;

const routes: [string, (current: AppData, backup: AppData) => AppData][] = [
    ['a restore', (current, backup) => applyImportSource('backup', current, backup).data],
    ['a merge', (current, backup) => applyImportSource('backup-merge', current, backup).data],
    ['a recovery snapshot', (current, backup) => prepareRestoredBackupDataForSync(backup, { previousData: current })],
];

afterEach(() => setLogger(consoleLogger));

describe.each(routes)('server addresses after %s', (route, apply) => {
    it('stay empty on a device that has none', () => {
        const { settings } = apply(library({ ai: { enabled: false, provider: 'openai' } }), file());
        expect(JSON.stringify(settings)).not.toMatch(/from-the-file|\/file\/|"file":true|made-up/u);
        expect(settings.ai?.provider).toBe('openai');
        if (route !== 'a merge') expect(settings.ai).toMatchObject({ enabled: true, model: 'file-model', speechToText: { enabled: true, model: 'tiny' } });
    });

    it('stay the ones of this device', () => {
        const device = deviceSettings();
        const { settings } = apply(library(device), file());
        expect(settings.network).toEqual(device.network);
        expect(settings.ai).toMatchObject({ provider: 'openai-compatible', baseUrl: device.ai!.baseUrl, openAIExtraBodyParams: { device: true },
            speechToText: { baseUrl: device.ai!.speechToText!.baseUrl, offlineModelPath: '/device/model.bin' } });
    });

    it('stay the ones of this device when the backup has no AI settings', () => {
        const device = deviceSettings();
        const { settings } = apply(library(device), file({ language: 'en' }));
        expect(settings.network).toEqual(device.network);
        expect(settings.ai).toMatchObject({ baseUrl: device.ai!.baseUrl, speechToText: { baseUrl: device.ai!.speechToText!.baseUrl } });
    });
});

describe('the report about server addresses that a restore did not use', () => {
    it('counts only addresses that differ from the ones of this device', () => {
        const restored = applyImportSource('backup', library({}), file()).data;
        expect(countServerAddressesNotRestored(file(), restored)).toBe(3);
        const own = applyImportSource('backup', library(deviceSettings()), file(deviceSettings())).data;
        expect(countServerAddressesNotRestored(file(deviceSettings()), own)).toBe(0);
        expect(countServerAddressesNotRestored(file({}), applyImportSource('backup', library(deviceSettings()), file({})).data)).toBe(0);
    });

    it('logs the count and no address', () => {
        const lines: LogPayload[] = [];
        setLogger((line) => { lines.push(line); });
        applyImportSource('backup', library({}), file());
        expect(lines.map((line) => line.context)).toContainEqual({ releaseCheck: 'v1.4.2/restore-keeps-ai-address', count: 3 });
        expect(JSON.stringify(lines)).not.toMatch(/from-the-file/u);
    });
});
