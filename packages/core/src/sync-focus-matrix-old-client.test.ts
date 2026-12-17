import { describe, expect, it } from 'vitest';
import { mergeAppData } from './sync';
import { mockAppData } from './sync-test-utils';
import type { AppData, FocusGroupBy } from './types';

const OLD_CLIENT_VALUES: (FocusGroupBy | undefined)[] = ['none', 'context', 'project', 'area', 'energy', 'priority', 'person', 'tag', undefined];
const MATRIX_STAMP = '2026-12-17T10:00:00.000Z';

const withGtd = (focusGroupBy: FocusGroupBy | undefined, stamp: string): AppData => ({
    ...mockAppData(),
    settings: {
        gtd: { focusTaskLimit: 3, ...(focusGroupBy === undefined ? {} : { focusGroupBy }) },
        syncPreferences: { gtd: true },
        syncPreferencesUpdatedAt: { gtd: stamp },
    },
});

describe('Focus matrix grouping against a 1.4.0 client', () => {
    it.each(OLD_CLIENT_VALUES.map((value) => [value ?? 'absent', value]))('keeps matrix when the old client echoes %s with the matrix stamp', (_label, oldValue) => {
        const newDevice = withGtd('matrix', MATRIX_STAMP);
        const oldClientEcho = withGtd(oldValue, MATRIX_STAMP);
        const merged = mergeAppData(newDevice, oldClientEcho);
        expect(merged.settings.gtd?.focusGroupBy).toBe('matrix');
        expect(mergeAppData(merged, oldClientEcho).settings.gtd?.focusGroupBy).toBe('matrix');
        expect(mergeAppData(oldClientEcho, newDevice).settings.gtd?.focusGroupBy).toBe('matrix');
    });

    it('lets a newer explicit grouping replace matrix', () => {
        const newDevice = withGtd('matrix', MATRIX_STAMP);
        const laterChoice = withGtd('context', '2026-12-17T11:00:00.000Z');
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
