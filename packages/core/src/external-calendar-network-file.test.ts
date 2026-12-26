import { describe, expect, it, vi } from 'vitest';
import { serializeBackupData, validateBackupJson } from './backup-transfer';
import { applyImportSource } from './import-runner';
import { mergeAppData } from './sync';
import { parseSyncDocument } from './sync-document';
import { injectExternalCalendars, persistExternalCalendars } from './sync-helpers';
import type { AppData } from './types';

const EARLIER = '2026-12-01T12:00:00.000Z';
const LATER = '2026-12-02T12:00:00.000Z';
const NETWORK_FILES = ['file://\\\\host\\share\\x.ics', 'FILE:////host/share/x.ics', ' file://%5C%5Chost%5Cshare%5Cx.ics',
    'file:///\\host/share/x.ics', '\u0085file:////host/share/x.ics'];

const withCalendar = (at: string, url?: string): AppData => ({ tasks: [], projects: [], sections: [], areas: [], people: [], settings: {
    syncPreferences: { externalCalendars: true },
    syncPreferencesUpdatedAt: { preferences: at, externalCalendars: at },
    ...(url ? { externalCalendars: [{ id: 'calendar', name: 'Calendar', url, enabled: true }] } : {}),
} });

const receive = (remote: AppData): AppData => {
    const parsed = parseSyncDocument(JSON.parse(JSON.stringify(remote)), 'remote');
    if (!parsed.ok) throw new Error(parsed.errors.join(' '));
    return parsed.data;
};

const savedAfterSync = async (local: AppData, remote: AppData) => {
    const save = vi.fn(async () => undefined);
    const provider = { load: async () => [], save };
    await persistExternalCalendars(mergeAppData(await injectExternalCalendars(local, provider), receive(remote)), provider);
    return save.mock.calls.flat(2).map((calendar) => (calendar as { url: string }).url);
};

describe('calendar files in synced and imported settings', () => {
    it.each(NETWORK_FILES)('a sync never saves a calendar file that another device names (%s)', async (url) => {
        for (const local of [withCalendar(EARLIER), { ...withCalendar(EARLIER), settings: { syncPreferences: { externalCalendars: true } } }]) {
            expect(await savedAfterSync(local, withCalendar(LATER, url))).toEqual([]);
        }
        expect(await savedAfterSync(withCalendar(EARLIER), withCalendar(LATER, 'https://example.com/b.ics'))).toEqual(['https://example.com/b.ics']);
    });

    it.each(NETWORK_FILES)('merging a backup never saves a calendar file that the backup names (%s)', async (url) => {
        const backup = validateBackupJson(serializeBackupData(withCalendar(LATER, url))).data!;
        expect(await savedAfterSync(applyImportSource('backup-merge', withCalendar(EARLIER), backup).data, withCalendar(EARLIER))).toEqual([]);
    });

    it.each(NETWORK_FILES)('restoring a backup never adds a calendar file on a network share (%s)', async (url) => {
        const backup = validateBackupJson(serializeBackupData(withCalendar(LATER, url))).data!;
        const restored = applyImportSource('backup', withCalendar(EARLIER), backup).data;
        expect(restored.settings.externalCalendars).toEqual([]);
        expect(await savedAfterSync(restored, withCalendar(EARLIER))).toEqual([]);
    });

    it.each(['file:///home/user/calendar.ics', 'file:///C:/Users/user/calendar.ics', 'https://example.com/a.ics'])(
        'restoring a backup keeps its other calendars (%s)', async (url) => {
            const backup = validateBackupJson(serializeBackupData(withCalendar(LATER, url))).data!;
            expect(await savedAfterSync(applyImportSource('backup', withCalendar(EARLIER), backup).data, withCalendar(EARLIER))).toEqual([url]);
        });

    it('restoring a backup keeps a calendar file on a network share that this device already uses', async () => {
        const url = 'file:////nas/share/calendar.ics';
        const backup = validateBackupJson(serializeBackupData(withCalendar(EARLIER, url))).data!;
        expect(await savedAfterSync(applyImportSource('backup', withCalendar(LATER, url), backup).data, withCalendar(EARLIER))).toEqual([url]);
    });
});
