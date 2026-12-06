import { describe, expect, it } from 'vitest';
import { performSyncCycle } from './sync';
import { mergeSettingsForSync } from './sync-merge-settings';
import { buildLoadContext, runLoadMigrations } from './store-load-migrations';
import { DEFAULT_TASK_EDITOR_HIDDEN, DEFAULT_TASK_EDITOR_ORDER, normalizeTaskEditorOrder } from './task-editor-layout';
import { buildGtdSettingsUpdate, resolveTaskEditorPresetId } from './gtd-settings-model';
import { getTaskEditorFieldLayout } from './task-editor-model';
import { createTaskDraft } from './task-draft';
import { consoleLogger, setLogger, type LogPayload } from './logger';
import type { AppData, Task, TaskEditorFieldId, TaskEditorSettings } from './types';

const NOW = '2026-09-12T12:00:00.000Z';
const layoutA: TaskEditorSettings = { order: ['status', 'project', 'priority'], hidden: ['location'], defaultsVersion: 5 };
const layoutB: TaskEditorSettings = { order: ['status', 'project', 'location'], hidden: ['priority'], defaultsVersion: 5 };
const defaults: TaskEditorSettings = { hidden: [...DEFAULT_TASK_EDITOR_HIDDEN], defaultsVersion: 5 };
const settings = (taskEditor: TaskEditorSettings, at?: string): AppData['settings'] => ({
    gtd: { taskEditor },
    syncPreferences: { gtd: true },
    ...(at ? { syncPreferencesUpdatedAt: { gtd: at } } : {}),
});
const document = (value: AppData['settings']): AppData => ({
    tasks: [], projects: [], sections: [], areas: [], people: [], settings: value,
});

describe('Task Editor Layout upgrade sync', () => {
    it.each([undefined, NOW, 'invalid'])('converges differing layouts with tied clocks (%s) without an edit', (at) => {
        const a = settings(layoutA, at);
        const b = settings(layoutB, at);
        const ab = mergeSettingsForSync(a, b);
        const ba = mergeSettingsForSync(b, a);
        expect(ab.gtd?.taskEditor).toEqual(ba.gtd?.taskEditor);
        expect([layoutA, layoutB]).toContainEqual(ab.gtd?.taskEditor);
        expect(mergeSettingsForSync(ab, ba)).toEqual(ab);
    });

    it.each([undefined, NOW])('preserves customization against migration defaults with clock %s', (at) => {
        const configured = settings(layoutA);
        const untouched = settings(defaults, at);
        expect(mergeSettingsForSync(configured, untouched).gtd?.taskEditor).toEqual(layoutA);
        expect(mergeSettingsForSync(untouched, configured).gtd?.taskEditor).toEqual(layoutA);
    });

    it('lets a newer explicit reset to default visibility win', () => {
        const reset = { ...defaults, order: layoutB.order };
        expect(mergeSettingsForSync(settings(layoutA), settings(reset, NOW)).gtd?.taskEditor).toEqual(reset);
    });

    it('converges when only field order differs', () => {
        const a = settings(layoutA);
        const b = settings({ ...layoutA, order: layoutB.order });
        expect(mergeSettingsForSync(a, b).gtd?.taskEditor).toEqual(mergeSettingsForSync(b, a).gtd?.taskEditor);
    });

    it('lets the newer stamped shared order edit win without merging individual field positions', () => {
        const original = settings({ order: [...DEFAULT_TASK_EDITOR_ORDER],
            hidden: [...DEFAULT_TASK_EDITOR_HIDDEN], defaultsVersion: 5 }, NOW);
        const moved = [DEFAULT_TASK_EDITOR_ORDER[1], DEFAULT_TASK_EDITOR_ORDER[0],
            ...DEFAULT_TASK_EDITOR_ORDER.slice(2)];
        const update = buildGtdSettingsUpdate(original, { type: 'taskEditorOrder', value: moved });
        if (!update) throw new Error('Expected shared order update');
        const later = { ...original, ...update,
            syncPreferencesUpdatedAt: { gtd: '2026-09-13T12:00:00.000Z' } };
        for (const merged of [mergeSettingsForSync(original, later), mergeSettingsForSync(later, original)]) {
            expect(merged.gtd?.taskEditor).toEqual(later.gtd?.taskEditor);
            expect(merged.gtd?.taskEditor?.order).toEqual(moved);
            expect(merged.syncPreferencesUpdatedAt?.gtd).toBe(later.syncPreferencesUpdatedAt.gtd);
        }
    });

    it('converges to a newer stamped shared reset as one layout while honoring local GTD opt-out', () => {
        const original = { ...settings({ ...layoutA, sections: { description: 'basic' },
            sectionOpen: { details: true } }, NOW),
        features: { priorities: true, timeEstimates: true } };
        const update = buildGtdSettingsUpdate(original, { type: 'taskEditorReset' });
        if (!update) throw new Error('Expected shared reset update');
        const later = { ...original, ...update,
            syncPreferencesUpdatedAt: { gtd: '2026-09-13T12:00:00.000Z' } };
        for (const merged of [mergeSettingsForSync(original, later), mergeSettingsForSync(later, original)]) {
            expect(merged.gtd?.taskEditor).toEqual(later.gtd?.taskEditor);
            expect(merged.gtd?.taskEditor?.order).toEqual(DEFAULT_TASK_EDITOR_ORDER);
            expect(merged.gtd?.taskEditor?.hidden).toEqual(DEFAULT_TASK_EDITOR_HIDDEN);
            expect(merged.gtd?.taskEditor?.sections).toEqual({});
            expect(merged.gtd?.taskEditor?.sectionOpen).toEqual({});
            expect(merged.syncPreferencesUpdatedAt?.gtd).toBe(later.syncPreferencesUpdatedAt.gtd);
        }
        const optedOut = { ...original, syncPreferences: { gtd: false } };
        expect(mergeSettingsForSync(optedOut, later).gtd?.taskEditor).toEqual(original.gtd?.taskEditor);
    });

    it.each([
        { ...defaults, presentation: 'modal' as const },
        { ...defaults, sectionOpen: { details: true } },
        { ...defaults, sections: { priority: 'basic' as const } },
    ])('preserves a newer customization of default visibility (%j)', (layout) => {
        const incoming = settings(layout, NOW);
        expect(mergeSettingsForSync(settings(layoutA), incoming).gtd?.taskEditor).toEqual(layout);
    });

    it('logs the upgrade resolution without layout values and stops once aligned', () => {
        const logs: LogPayload[] = [];
        setLogger((payload) => logs.push(payload));
        try {
            const configured = settings(layoutA);
            const merged = mergeSettingsForSync(settings(defaults), configured);
            expect(logs).toEqual([{
                level: 'info',
                message: 'Task editor layout sync conflict resolved',
                scope: 'sync',
                context: { releaseCheck: 'v1.3.0/task-editor-upgrade-sync', reason: 'explicit-layout' },
            }]);
            expect(merged.syncPreferencesUpdatedAt?.gtd).toBeUndefined();
            logs.length = 0;
            expect(mergeSettingsForSync(merged, configured)).toEqual(merged);
            expect(logs).toEqual([]);
        } finally {
            setLogger(consoleLogger);
        }
    });

    it('preserves the local layout when GTD sync is explicitly disabled', () => {
        const local = { ...settings(defaults), syncPreferences: { gtd: false } };
        expect(mergeSettingsForSync(local, settings(layoutA, NOW)).gtd?.taskEditor).toEqual(defaults);
    });

    it('syncs upgraded clients through an existing remote and stays aligned after reload', async () => {
        const upgrade = (data: AppData) => runLoadMigrations(
            data, buildLoadContext(data.settings, false, NOW, Date.parse(NOW)),
        ).data;
        let a = upgrade(document(settings({ ...layoutA, defaultsVersion: 4 })));
        let b = upgrade(document(settings({ ...layoutB, defaultsVersion: 4 })));
        let remote = document({});
        expect(a.settings.syncPreferencesUpdatedAt?.gtd).toBeUndefined();
        expect(b.settings.syncPreferencesUpdatedAt?.gtd).toBeUndefined();
        const cycle = async (local: AppData): Promise<AppData> => {
            const result = await performSyncCycle({
                readLocal: async () => local,
                readRemote: async () => structuredClone(remote),
                writeLocal: async (data) => { local = structuredClone(data); },
                writeRemote: async (data) => { remote = JSON.parse(JSON.stringify(data)) as AppData; },
                now: () => NOW,
            });
            expect(result.status).toBe('success');
            return upgrade(local);
        };
        a = await cycle(a);
        b = await cycle(b);
        a = await cycle(a);
        b = await cycle(b);
        expect(a.settings.gtd?.taskEditor).toEqual(b.settings.gtd?.taskEditor);
        expect(remote.settings.gtd?.taskEditor).toEqual(a.settings.gtd?.taskEditor);
        const aligned = structuredClone(a.settings.gtd?.taskEditor);
        a = await cycle(a);
        b = await cycle(b);
        expect(a.settings.gtd?.taskEditor).toEqual(aligned);
        expect(b.settings.gtd?.taskEditor).toEqual(aligned);
    });

    describe('Description under the title with clients that have not updated (#1302)', () => {
        const LEGACY_ORDER: TaskEditorFieldId[] = ['status', 'project', 'area', 'contexts', 'dueDate', 'section', 'startTime', 'reviewAt',
            'recurrence', 'tags', 'description', 'attachments', 'checklist', 'priority', 'energyLevel', 'timeEstimate', 'assignedTo', 'location'];
        const CUSTOM_ORDER: TaskEditorFieldId[] = ['project', 'status', ...LEGACY_ORDER.filter((id) => id !== 'project' && id !== 'status')];
        const layout = (taskEditor: TaskEditorSettings | undefined) => {
            const task: Task = { id: 't', title: 'T', status: 'next', tags: [], contexts: [], createdAt: NOW, updatedAt: NOW };
            return getTaskEditorFieldLayout({ task, draft: createTaskDraft(task), checklist: [], taskEditor, hasProjectSections: false,
                prioritiesEnabled: true, timeEstimatesEnabled: true, contextInputDraft: '', descriptionDraft: '', tagInputDraft: '',
                visibleAttachmentsLength: 0 }).sections;
        };

        it('puts Description back in Details on the next load when an unmigrated custom layout wins a sync', () => {
            const local = settings({ order: CUSTOM_ORDER, hidden: [], sections: { description: 'details' }, defaultsVersion: 6 });
            const incoming = settings({ order: CUSTOM_ORDER, hidden: [], defaultsVersion: 5 }, NOW);
            const merged = mergeSettingsForSync(local, incoming).gtd?.taskEditor;
            expect(merged?.defaultsVersion).toBe(5);
            const reloaded = runLoadMigrations(document(settings(merged!)), buildLoadContext(settings(merged!), false, NOW, Date.parse(NOW))).data;
            expect(layout(reloaded.settings.gtd?.taskEditor).details).toContain('description');
            expect(layout(reloaded.settings.gtd?.taskEditor).basic).not.toContain('description');
        });

        const upgrade = (data: AppData) => runLoadMigrations(data, buildLoadContext(data.settings, false, NOW, Date.parse(NOW)));
        const LATER = '2026-09-13T12:00:00.000Z';

        it('does not migrate again or override a placement chosen on the updated device when a 1.3.x layout syncs in (guardrail case 1)', () => {
            const chosen = settings({ order: CUSTOM_ORDER, hidden: [], sections: { description: 'organization' }, defaultsVersion: 6 }, LATER);
            const olderDevice = settings({ order: CUSTOM_ORDER, hidden: [], defaultsVersion: 5 }, NOW);
            for (const merged of [mergeSettingsForSync(chosen, olderDevice), mergeSettingsForSync(olderDevice, chosen)]) {
                expect(merged.gtd?.taskEditor).toEqual(chosen.gtd?.taskEditor);
                const reloaded = upgrade(document(merged));
                expect(reloaded.applied).not.toContain('task-editor-defaults');
                expect(layout(reloaded.data.settings.gtd?.taskEditor).organization).toContain('description');
            }
        });

        it('lets a 1.3.x device keep and pass on a version 6 layout it edits (guardrail case 1)', () => {
            const updated = settings({ order: CUSTOM_ORDER, hidden: [], sections: { description: 'organization' }, defaultsVersion: 6 }, NOW);
            const edit = buildGtdSettingsUpdate(updated, { type: 'taskEditorFieldVisible', field: 'location', value: true });
            if (!edit) throw new Error('Expected a visibility edit');
            const olderEdit = { ...updated, ...edit, syncPreferencesUpdatedAt: { gtd: LATER } };
            expect(olderEdit.gtd?.taskEditor).toMatchObject({ defaultsVersion: 6, sections: { description: 'organization' } });
            const merged = mergeSettingsForSync(updated, olderEdit);
            expect(merged.gtd?.taskEditor?.defaultsVersion).toBe(6);
            expect(upgrade(document(merged)).applied).not.toContain('task-editor-defaults');
            expect(layout(merged.gtd?.taskEditor).organization).toContain('description');
        });

        it('converges with tied clocks between a migrated layout and its 1.3.x original (guardrail case 1)', () => {
            const original = settings({ order: CUSTOM_ORDER, hidden: [] , defaultsVersion: 5 });
            const migrated = { ...original, gtd: upgrade(document(original)).data.settings.gtd };
            expect(migrated.gtd?.taskEditor).toMatchObject({ defaultsVersion: 6, sections: { description: 'details' } });
            const ab = mergeSettingsForSync(migrated, original);
            const ba = mergeSettingsForSync(original, migrated);
            expect(ab.gtd?.taskEditor).toEqual(ba.gtd?.taskEditor);
            expect(mergeSettingsForSync(ab, ba)).toEqual(ab);
            expect(layout(upgrade(document(ab)).data.settings.gtd?.taskEditor).details).toContain('description');
        });

        it('keeps a Description placed before the update through the migration and a sync round trip (guardrail case 2)', async () => {
            const placed = { order: [...LEGACY_ORDER], hidden: [], sections: { description: 'scheduling' as const }, defaultsVersion: 5 };
            let updated = upgrade(document(settings(placed))).data;
            expect(updated.settings.gtd?.taskEditor).toMatchObject({ sections: { description: 'scheduling' }, defaultsVersion: 6 });
            let remote = document(settings(placed));
            const result = await performSyncCycle({
                readLocal: async () => updated,
                readRemote: async () => structuredClone(remote),
                writeLocal: async (data) => { updated = structuredClone(data); },
                writeRemote: async (data) => { remote = JSON.parse(JSON.stringify(data)) as AppData; },
                now: () => NOW,
            });
            expect(result.status).toBe('success');
            for (const taskEditor of [upgrade(updated).data.settings.gtd?.taskEditor, remote.settings.gtd?.taskEditor]) {
                expect(taskEditor?.sections?.description).toBe('scheduling');
                expect(layout(taskEditor).scheduling).toContain('description');
            }
        });

        it('keeps a new-format custom order where the user put Description when its layout was saved before the migration (iOS cold recovery)', () => {
            const moved = ['status', 'description', ...DEFAULT_TASK_EDITOR_ORDER.filter((id) => id !== 'status' && id !== 'description')];
            const reloaded = upgrade(document(settings({ order: moved, hidden: [] })));
            expect(reloaded.data.settings.gtd?.taskEditor).toMatchObject({ defaultsVersion: 6 });
            expect(reloaded.data.settings.gtd?.taskEditor?.sections).toBeUndefined();
            expect(layout(reloaded.data.settings.gtd?.taskEditor).basic.slice(0, 2)).toEqual(['status', 'description']);
        });

        it('keeps the Details placement of a 1.3.x custom order that is edited before it is migrated', () => {
            const olderLayout = settings({ order: CUSTOM_ORDER, hidden: [], defaultsVersion: 5 });
            const edit = buildGtdSettingsUpdate(olderLayout, { type: 'taskEditorFieldSection', field: 'location', value: 'basic' });
            if (!edit) throw new Error('Expected a section edit');
            const edited = upgrade(document({ ...olderLayout, ...edit })).data.settings.gtd?.taskEditor;
            expect(edited?.sections).toEqual({ location: 'basic', description: 'details' });
            expect(layout(edited).details).toContain('description');
            const placed = buildGtdSettingsUpdate(olderLayout, { type: 'taskEditorFieldSection', field: 'description', value: 'organization' });
            const placedLayout = upgrade(document({ ...olderLayout, ...placed })).data.settings.gtd?.taskEditor;
            expect(layout(placedLayout).organization).toContain('description');
        });

        it('reads the old default order an older client writes back as the new default order and preset', () => {
            const rewritten: TaskEditorSettings = { order: LEGACY_ORDER, hidden: [...DEFAULT_TASK_EDITOR_HIDDEN], defaultsVersion: 6 };
            expect(layout(rewritten).basic[0]).toBe('description');
            const order = normalizeTaskEditorOrder(rewritten.order!, new Set());
            expect(order).toEqual(DEFAULT_TASK_EDITOR_ORDER);
            expect(resolveTaskEditorPresetId({ order, hidden: rewritten.hidden!, sections: {}, sectionOpen: {} })).toBe('standard');
        });
    });
});
