import { describe, expect, it } from 'vitest';
import { mergeAppData } from './sync';
import { mockAppData } from './sync-test-utils';
import type { AppData, FocusGroupBy } from './types';

const OLD_CLIENT_VALUES: (FocusGroupBy | undefined)[] = ['none', 'context', 'project', 'area', 'energy', 'priority', 'person', 'tag', undefined];
const MATRIX_STAMP = '2026-12-17T10:00:00.000Z';

const NEWER_STAMP = '2026-12-17T11:00:00.000Z';

const withGtd = (focusGroupBy: FocusGroupBy | undefined, stamp: string, matrix?: boolean): AppData => ({
    ...mockAppData(),
    settings: {
        gtd: { focusTaskLimit: 3, ...(focusGroupBy === undefined ? {} : { focusGroupBy }) },
        features: { priorities: true, ...(matrix === undefined ? {} : { matrix }) },
        syncPreferences: { gtd: true },
        syncPreferencesUpdatedAt: { gtd: stamp },
    },
});


const V140_MERGE_OUTPUT: Record<string, AppData['settings']> = {
    'grouping none': { gtd: { focusTaskLimit: 3, focusGroupBy: 'none' }, features: { priorities: true }, syncPreferences: { gtd: true }, syncPreferencesUpdatedAt: { gtd: MATRIX_STAMP }, savedFilters: [] },
    'grouping context': { gtd: { focusTaskLimit: 3, focusGroupBy: 'context' }, features: { priorities: true }, syncPreferences: { gtd: true }, syncPreferencesUpdatedAt: { gtd: MATRIX_STAMP }, savedFilters: [] },
    'no sync preference': { gtd: { focusTaskLimit: 3, focusGroupBy: 'context' }, features: { priorities: true }, syncPreferencesUpdatedAt: { gtd: MATRIX_STAMP }, savedFilters: [] },
    'no features object': { gtd: { focusTaskLimit: 3, focusGroupBy: 'context' }, syncPreferences: { gtd: true }, syncPreferencesUpdatedAt: { gtd: MATRIX_STAMP }, savedFilters: [] },
};

const laterOldClientSave = (settings: AppData['settings']): AppData => ({
    ...mockAppData(),
    settings: { ...settings, gtd: { ...settings.gtd, focusTaskLimit: 5 }, syncPreferencesUpdatedAt: { gtd: NEWER_STAMP } },
});

describe('Focus matrix grouping against a 1.4.0 client', () => {
    it.each(OLD_CLIENT_VALUES.map((value) => [value ?? 'absent', value]))('keeps matrix when the old client echoes %s with the matrix stamp', (_label, oldValue) => {
        const newDevice = withGtd('matrix', MATRIX_STAMP, true);
        const oldClientEcho = withGtd(oldValue, MATRIX_STAMP);
        const merged = mergeAppData(newDevice, oldClientEcho);
        expect(merged.settings.gtd?.focusGroupBy).toBe('matrix');
        expect(mergeAppData(merged, oldClientEcho).settings.gtd?.focusGroupBy).toBe('matrix');
        expect(mergeAppData(oldClientEcho, newDevice).settings.gtd?.focusGroupBy).toBe('matrix');
    });

    it.each(OLD_CLIENT_VALUES.map((value) => [value ?? 'absent', value]))('keeps the switch and matrix when the old client saves %s with a newer stamp', (_label, oldValue) => {
        const newDevice = withGtd('matrix', MATRIX_STAMP, true);
        const oldClientSave = withGtd(oldValue, NEWER_STAMP);
        for (const merged of [mergeAppData(newDevice, oldClientSave), mergeAppData(oldClientSave, newDevice)]) {
            expect(merged.settings.features?.matrix).toBe(true);
            expect(merged.settings.gtd?.focusGroupBy).toBe('matrix');
            expect(merged.settings.gtd?.focusTaskLimit).toBe(3);
            const again = mergeAppData(merged, oldClientSave);
            expect(again.settings.features?.matrix).toBe(true);
            expect(again.settings.gtd?.focusGroupBy).toBe('matrix');
        }
    });

    it.each(Object.keys(V140_MERGE_OUTPUT))('keeps the switch and matrix after a real 1.4.0 merge (%s) and a later save there', (name) => {
        const output = V140_MERGE_OUTPUT[name]!;
        const newDevice = withGtd('matrix', MATRIX_STAMP, true);
        if (!('syncPreferences' in output)) delete newDevice.settings.syncPreferences;
        for (const oldClient of [{ ...mockAppData(), settings: output }, laterOldClientSave(output)]) {
            for (const merged of [mergeAppData(newDevice, oldClient), mergeAppData(oldClient, newDevice)]) {
                expect(merged.settings.features?.matrix).toBe(true);
                expect(merged.settings.gtd?.focusGroupBy).toBe('matrix');
            }
        }
        expect(mergeAppData(newDevice, laterOldClientSave(output)).settings.gtd?.focusTaskLimit).toBe(5);
    });

    it('keeps the switch and matrix on a device that does not sync GTD settings', () => {
        const newDevice = withGtd('matrix', MATRIX_STAMP, true);
        newDevice.settings.syncPreferences = { gtd: false };
        const merged = mergeAppData(newDevice, laterOldClientSave(V140_MERGE_OUTPUT['grouping context']!));
        expect(merged.settings.features?.matrix).toBe(true);
        expect(merged.settings.gtd?.focusGroupBy).toBe('matrix');
        expect(merged.settings.gtd?.focusTaskLimit).toBe(3);
    });

    it('keeps the switch off when the old client saves with a newer stamp', () => {
        const newDevice = withGtd('none', MATRIX_STAMP, false);
        const merged = mergeAppData(newDevice, withGtd('none', NEWER_STAMP));
        expect(merged.settings.features?.matrix).toBe(false);
    });

    it('lets a newer explicit grouping on an aware device replace matrix', () => {
        const newDevice = withGtd('matrix', MATRIX_STAMP, true);
        const laterChoice = withGtd('context', NEWER_STAMP, true);
        expect(mergeAppData(newDevice, laterChoice).settings.gtd?.focusGroupBy).toBe('context');
        expect(mergeAppData(laterChoice, newDevice).settings.gtd?.focusGroupBy).toBe('context');
    });

    it('keeps the stored matrix value on a saved filter the old client rewrites unchanged', () => {
        const filter = { id: 'f1', name: 'Today', view: 'focus' as const, criteria: {}, groupBy: 'matrix' as const, createdAt: MATRIX_STAMP, updatedAt: MATRIX_STAMP };
        const newDevice: AppData = { ...withGtd('matrix', MATRIX_STAMP), settings: { ...withGtd('matrix', MATRIX_STAMP).settings, savedFilters: [filter], syncPreferencesUpdatedAt: { gtd: MATRIX_STAMP, savedFilters: MATRIX_STAMP } } };
        const oldClient: AppData = { ...newDevice, settings: { ...newDevice.settings, savedFilters: [{ ...filter }] } };
        expect(mergeAppData(newDevice, oldClient).settings.savedFilters?.[0]?.groupBy).toBe('matrix');
    });
});
