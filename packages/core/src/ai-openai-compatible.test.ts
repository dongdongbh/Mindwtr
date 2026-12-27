import { describe, expect, it } from 'vitest';

import { migrateOpenAICompatibleSettings } from './ai-openai-compatible-migration';
import { prepareRestoredBackupDataForSync, serializeBackupData } from './backup-transfer';
import { normalizeAiSettingsForSync } from './store-helpers';
import { mergeAppData } from './sync';
import { sanitizeAppDataForRemote } from './sync-helpers';
import { restoreDeviceLocalAiSettings } from './sync-merge-settings';
import type { AiSettings, AppData, AppSettings } from './types';

const LOCAL_URL = 'http://localhost:11434/v1';
const OLD = '2026-12-01T00:00:00.000Z';
const NEW = '2026-12-02T00:00:00.000Z';

const appData = (settings: AppSettings): AppData => ({ tasks: [], projects: [], sections: [], areas: [], people: [], settings });
const device = (ai: AiSettings, aiAt = OLD): AppData => appData({ ai, syncPreferences: { ai: true }, syncPreferencesUpdatedAt: { ai: aiAt } });
const peerChoosesOpenAI = (model = 'peer-model'): AppData => appData({ ai: { enabled: true, provider: 'openai', model }, syncPreferences: { ai: true }, syncPreferencesUpdatedAt: { ai: NEW } });
const mergedProvider = (local: AppData, incoming: AppData) => mergeAppData(local, incoming).settings.ai?.provider;

describe('synced OpenAI resolves by what this device holds', () => {
    it('rule 1: a device on OpenAI-compatible stays compatible and keeps its endpoint', () => {
        const merged = mergeAppData(device({ provider: 'openai-compatible', baseUrl: LOCAL_URL, model: 'llama3.2' }), peerChoosesOpenAI());
        expect(merged.settings.ai).toMatchObject({ provider: 'openai-compatible', baseUrl: LOCAL_URL, model: 'peer-model' });
    });

    it('rule 2: a device on official OpenAI stays official even with a leftover custom endpoint', () => {
        expect(mergedProvider(device({ provider: 'openai', baseUrl: LOCAL_URL }), peerChoosesOpenAI())).toBe('openai');
        expect(mergedProvider(device({ provider: 'openai' }), peerChoosesOpenAI())).toBe('openai');
    });

    it('rule 3: another provider becomes compatible only when this device holds a non-official endpoint', () => {
        expect(mergedProvider(device({ provider: 'gemini', baseUrl: LOCAL_URL }), peerChoosesOpenAI())).toBe('openai-compatible');
        expect(mergedProvider(device({ provider: 'anthropic', baseUrl: 'https://api.openai.com/v1/' }), peerChoosesOpenAI())).toBe('openai');
        expect(mergedProvider(device({ provider: 'gemini' }), peerChoosesOpenAI())).toBe('openai');
        expect(mergedProvider(device({ model: 'x', baseUrl: LOCAL_URL }), peerChoosesOpenAI())).toBe('openai-compatible');
    });

    it('an incoming ai with no provider means OpenAI and resolves by this device', () => {
        const providerless = (): AppData => appData({ ai: { enabled: true, model: 'llama3.3' }, syncPreferences: { ai: true }, syncPreferencesUpdatedAt: { ai: NEW } });
        const compatible = device({ enabled: true, provider: 'openai-compatible', baseUrl: LOCAL_URL, model: 'llama3.2' });
        const merged = mergeAppData(compatible, providerless());
        expect(merged.settings.ai).toMatchObject({ provider: 'openai-compatible', baseUrl: LOCAL_URL, model: 'llama3.3' });
        expect(restoreDeviceLocalAiSettings(merged, compatible).settings.ai?.provider).toBe('openai-compatible');
        expect(restoreDeviceLocalAiSettings(providerless(), compatible).settings.ai?.provider).toBe('openai-compatible');
        expect(mergedProvider(device({ provider: 'openai' }), providerless())).toBe('openai');
        expect(mergedProvider(device({ provider: 'gemini', baseUrl: LOCAL_URL }), providerless())).toBe('openai-compatible');
        expect(mergedProvider(device({ provider: 'gemini' }), providerless())).toBeUndefined();

        const remote = sanitizeAppDataForRemote(merged);
        expect(remote.settings.ai?.provider).toBe('openai');
        const peerAfter = mergeAppData(providerless(), remote);
        const second = mergeAppData(merged, sanitizeAppDataForRemote(peerAfter));
        expect(second.settings.ai).toEqual(merged.settings.ai);
        expect(JSON.stringify(sanitizeAppDataForRemote(second).settings.ai)).toBe(JSON.stringify(remote.settings.ai));
        const secondRemote = JSON.stringify(sanitizeAppDataForRemote(second));
        const third = mergeAppData(second, JSON.parse(secondRemote) as AppData);
        expect(third.settings).toEqual(second.settings);
        expect(JSON.stringify(sanitizeAppDataForRemote(third))).toBe(secondRemote);
    });

    it('keeps a newer choice of another provider from a peer', () => {
        const peer = appData({ ai: { provider: 'gemini' }, syncPreferencesUpdatedAt: { ai: NEW } });
        expect(mergedProvider(device({ provider: 'openai-compatible', baseUrl: LOCAL_URL }), peer)).toBe('gemini');
    });

    it('the live store decides between official and compatible when local snapshots reconcile', () => {
        const disk = device({ provider: 'openai-compatible', baseUrl: LOCAL_URL });
        const live = device({ provider: 'openai', baseUrl: LOCAL_URL });
        expect(restoreDeviceLocalAiSettings(mergeAppData(disk, live), live).settings.ai?.provider).toBe('openai');
        expect(restoreDeviceLocalAiSettings(mergeAppData(live, disk), disk).settings.ai?.provider).toBe('openai-compatible');
        expect(restoreDeviceLocalAiSettings(disk, live).settings.ai?.provider).toBe('openai');
    });
});

describe('OpenAI-compatible never leaves the device', () => {
    const compatible = device({ enabled: true, provider: 'openai-compatible', baseUrl: LOCAL_URL, model: 'llama3.2' });

    it('the synced payload and a backup carry openai', () => {
        const remote = JSON.stringify(sanitizeAppDataForRemote(compatible));
        expect(remote).not.toContain('openai-compatible');
        expect(sanitizeAppDataForRemote(compatible).settings.ai?.provider).toBe('openai');
        const backup = serializeBackupData(compatible);
        expect(backup).not.toContain('openai-compatible');
        expect(JSON.parse(backup).settings.ai).toMatchObject({ provider: 'openai', baseUrl: LOCAL_URL, model: 'llama3.2' });
    });

    it('switching between official and compatible is no synced change', () => {
        expect(normalizeAiSettingsForSync({ provider: 'openai-compatible', baseUrl: LOCAL_URL }))
            .toEqual(normalizeAiSettingsForSync({ provider: 'openai' }));
        expect(normalizeAiSettingsForSync({ model: 'm' })).toEqual(normalizeAiSettingsForSync({ provider: 'openai-compatible', model: 'm' }));
        expect(normalizeAiSettingsForSync({ provider: 'gemini' })).not.toEqual(normalizeAiSettingsForSync({ provider: 'openai' }));
    });

    it('a round trip with a v1.3.9 peer converges: the second merge changes nothing and writes the same bytes', () => {
        const first = mergeAppData(compatible, peerChoosesOpenAI());
        const firstRemote = sanitizeAppDataForRemote(first);
        const peerAfter = mergeAppData(peerChoosesOpenAI(), firstRemote);
        expect(peerAfter.settings.ai?.provider).toBe('openai');
        expect(JSON.stringify(peerAfter.settings.ai)).not.toContain('localhost');

        const second = mergeAppData(first, sanitizeAppDataForRemote(peerAfter));
        expect(second.settings.ai).toEqual(first.settings.ai);
        expect(restoreDeviceLocalAiSettings(second, first)).toBe(second);
        const secondRemote = JSON.stringify(sanitizeAppDataForRemote(second));
        expect(JSON.stringify(sanitizeAppDataForRemote(second).settings.ai)).toBe(JSON.stringify(firstRemote.settings.ai));
        expect(JSON.stringify(sanitizeAppDataForRemote(peerAfter).settings.ai)).toBe(JSON.stringify(firstRemote.settings.ai));

        const third = mergeAppData(second, JSON.parse(secondRemote) as AppData);
        expect(third.settings).toEqual(second.settings);
        expect(JSON.stringify(sanitizeAppDataForRemote(third))).toBe(secondRemote);
    });

    it('a backup carries no split markers, so a device that restores it on an old version still migrates after the upgrade', () => {
        const backupText = serializeBackupData(appData({
            ai: { provider: 'openai', baseUrl: LOCAL_URL },
            migrations: { aiProviderSplit: 'unchanged', aiCompatibleCredentialCopied: true, version: 1 },
        }));
        const restoredByOldVersion = JSON.parse(backupText) as AppData;
        expect(restoredByOldVersion.settings.migrations).toEqual({ version: 1 });
        expect(migrateOpenAICompatibleSettings(restoredByOldVersion.settings)).toMatchObject({
            ai: { provider: 'openai-compatible', baseUrl: LOCAL_URL },
            migrations: { version: 1, aiProviderSplit: 'compatible' },
        });
    });

    it('a restored backup resolves its provider on this device and keeps this device\'s split markers', () => {
        const backup = JSON.parse(serializeBackupData(appData({
            ai: { provider: 'openai-compatible', baseUrl: LOCAL_URL },
            migrations: { aiProviderSplit: 'compatible', aiCompatibleCredentialCopied: true, version: 1 },
        }))) as AppData;
        const onCompatibleDevice = prepareRestoredBackupDataForSync(backup, { previousData: appData({
            ai: { provider: 'openai-compatible' }, migrations: { aiProviderSplit: 'compatible' },
        }) });
        expect(onCompatibleDevice.settings.ai?.provider).toBe('openai-compatible');
        expect(onCompatibleDevice.settings.migrations).toEqual({ version: 1, aiProviderSplit: 'compatible' });

        const onOfficialDevice = prepareRestoredBackupDataForSync(backup, { previousData: appData({ ai: { provider: 'openai' } }) });
        expect(onOfficialDevice.settings.ai?.provider).toBe('openai');
        expect(onOfficialDevice.settings.migrations).toEqual({ version: 1 });

        expect(prepareRestoredBackupDataForSync(backup).settings.ai).toMatchObject({ provider: 'openai', baseUrl: undefined });
    });
});
