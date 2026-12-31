import { describe, expect, it } from 'vitest';
import { getEnglishI18nValue } from './i18n';
import { SUPPORTED_LANGUAGES } from './i18n/i18n-constants';
import { loadTranslations } from './i18n/i18n-loader';
import { buildSettingsMenu, buildSettingsMenuSearchText, findSettingsMenuMatch, SETTINGS_MENU_KEYWORD_KEYS, settingsMenuMatchesQuery, type SettingsMenuRowId } from './settings-menu-model';

const t = (key: string): string => getEnglishI18nValue(key) ?? key;
const rows: Record<SettingsMenuRowId, string> = {
    general: 'General', gtd: 'GTD', manage: 'Manage', notifications: 'Notifications',
    sync: 'Sync', data: 'Data', advanced: 'Advanced', about: 'About',
};

describe('mobile settings menu search', () => {
    it('finds the page title switch under General › Privacy, where the mobile apps show it', () => {
        const visible = (Object.keys(rows) as SettingsMenuRowId[]).filter((id) =>
            settingsMenuMatchesQuery(buildSettingsMenuSearchText(id, rows[id], undefined, t), 'page titles'));
        expect(visible).toEqual(['general']);
        expect(SETTINGS_MENU_KEYWORD_KEYS.general).toContain('settings.fetchLinkTitles');
        expect(SETTINGS_MENU_KEYWORD_KEYS.gtd).not.toContain('settings.fetchLinkTitles');
        expect(findSettingsMenuMatch('general', 'General', t, 'page titles')).toEqual({ title: 'Look up page titles', path: 'General → Privacy' });
        expect(findSettingsMenuMatch('gtd', 'GTD', t, 'page titles')).toBeNull();
    });
});

describe('always-open links in the phone settings search', () => {
    it('finds the row under General › Privacy, where both phones show it', () => {
        const visible = (Object.keys(rows) as SettingsMenuRowId[]).filter((id) =>
            settingsMenuMatchesQuery(buildSettingsMenuSearchText(id, rows[id], undefined, t), 'without a question'));
        expect(visible).toEqual(['general']);
        expect(findSettingsMenuMatch('general', 'General', t, 'without a question')).toEqual({ title: 'Links that open without a question', path: 'General → Privacy' });
    });
});

describe('sync methods named in the Settings menu', () => {
    const syncRow = (translate: (key: string) => string, syncPlatform?: { os: 'android' | 'ios'; isFossBuild: boolean }, query = '') =>
        buildSettingsMenu({ t: translate, query, updateAvailable: false, syncPlatform }).groups.flat().find((row) => row.id === 'sync');

    it.each(SUPPORTED_LANGUAGES)('names only the methods a build offers in %s', async (language) => {
        const strings = await loadTranslations(language);
        const translate = (key: string) => strings[key] ?? key;
        const full = syncRow(translate)?.description ?? '';
        const play = syncRow(translate, { os: 'android', isFossBuild: false })?.description ?? '';
        const foss = syncRow(translate, { os: 'android', isFossBuild: true })?.description ?? '';
        expect(syncRow(translate, { os: 'ios', isFossBuild: false })?.description).toBe(full);
        expect(full).toMatch(/WebDAV.*Dropbox.*iCloud$/);
        expect(play).toMatch(/WebDAV.*Dropbox$/);
        expect(foss).toMatch(/WebDAV$/);
        expect(full.startsWith(play)).toBe(true);
        expect(play.startsWith(foss)).toBe(true);
    });

    it('speaks the same methods it shows', () => {
        expect(syncRow(t, { os: 'android', isFossBuild: false })?.accessibilityLabel).toBe('Sync. WebDAV, Dropbox');
    });

    it('does not find Sync by a method the build does not offer', () => {
        expect(syncRow(t, { os: 'android', isFossBuild: false }, 'icloud')).toBeUndefined();
        expect(syncRow(t, { os: 'android', isFossBuild: true }, 'dropbox')).toBeUndefined();
        expect(syncRow(t, { os: 'android', isFossBuild: false }, 'dropbox')).toBeDefined();
        expect(syncRow(t, { os: 'ios', isFossBuild: false }, 'icloud')).toBeDefined();
    });
});
