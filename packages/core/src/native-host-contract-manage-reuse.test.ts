import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const built = vi.hoisted(() => ({ manage: 0 }));
vi.mock('./people', async (original) => {
    const actual = await original<typeof import('./people')>();
    const getPersonTaskCounts: typeof actual.getPersonTaskCounts = (...input) => { built.manage += 1; return actual.getPersonTaskCounts(...input); };
    return { ...actual, getPersonTaskCounts };
});

import { loadTranslations } from './i18n/i18n-loader';
import { openSqliteHost, value } from './screen-parity.replay';
import { flushPendingSave, resetForTests, useTaskStore } from './store';
import type { AppData, Task } from './types';

const NOW = '2026-12-24T09:00:00.000Z';
const stamped = { createdAt: NOW, updatedAt: NOW, rev: 1, revBy: 'device-a' };
const data: Partial<AppData> = {
    tasks: [{ id: 'task', title: 'Call Ana', status: 'next', tags: ['#home'], contexts: ['@phone'], assignedTo: 'Ana', ...stamped } as Task],
    projects: [], sections: [],
    areas: [{ id: 'area', name: 'Work', color: '#112233', order: 0, ...stamped }],
    people: [{ id: 'person', name: 'Ana', ...stamped }],
    settings: { deviceId: 'device-a', gtd: { autoArchiveDays: 0 } },
};

beforeAll(async () => { await loadTranslations('en'); await loadTranslations('de'); });
afterEach(async () => { await flushPendingSave(); resetForTests(); vi.restoreAllMocks(); });

describe('Manage settings reads', () => {
    it('reuse the built rows until the store, the settings or the language changes', async () => {
        const sqlite = await openSqliteHost(data);
        const { host } = sqlite;
        const read = (openSections: string | null = null) => value(host.getManageSettings({ openSections }));
        const list = (name: 'contexts' | 'tags' | 'areas' | 'people') => value(host.getManageSettingsList({ list: name, offset: 0, limit: 10, revision: read().revision })).items;
        const expectBuiltOnce = (change: string, check: () => void) => {
            built.manage = 0;
            check();
            read();
            expect(built.manage, change).toBe(1);
        };
        try {
            expectBuiltOnce('first read', () => {
                expect(read().contexts.rows.items.map((row) => row.value)).toEqual(['@phone']);
                const opened = read('{"tags":true}');
                expect(opened.sections.filter((section) => section.open).map((section) => section.key)).toContain('tags');
                expect(opened.openSectionsRestore).not.toBeNull();
                expect(read().openSectionsRestore).toBeNull();
                expect(list('tags').map((row) => 'value' in row && row.value)).toEqual(['#home']);
                expect(list('areas')).toHaveLength(1);
            });

            await useTaskStore.getState().updateTask('task', { contexts: ['@desk'] });
            expectBuiltOnce('task edit', () => expect(read().contexts.rows.items.map((row) => row.value)).toContain('@desk'));

            await useTaskStore.getState().updateArea('area', { name: 'Home' });
            expectBuiltOnce('area edit', () => expect(read().areas.rows.items[0].name).toBe('Home'));

            await useTaskStore.getState().updateSettings({ appearance: { unassignedAreaColor: '#445566' } });
            expectBuiltOnce('settings edit', () => expect(read().areas.unassigned.color).toBe('#445566'));

            const english = read();
            value(await host.setLanguage({ storedLanguage: 'de', systemLocale: null }));
            expectBuiltOnce('language change', () => {
                const german = read();
                expect(german.title).not.toBe(english.title);
                expect(german.areas.rows.items[0].deleteConfirm).not.toEqual(english.areas.rows.items[0].deleteConfirm);
            });
        } finally { await sqlite.close(); }
    });
});
