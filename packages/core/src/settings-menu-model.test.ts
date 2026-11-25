import { describe, expect, it } from 'vitest';
import { getEnglishI18nValue } from './i18n';
import { buildSettingsMenuSearchText, findSettingsMenuMatch, SETTINGS_MENU_KEYWORD_KEYS, settingsMenuMatchesQuery, type SettingsMenuRowId } from './settings-menu-model';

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
