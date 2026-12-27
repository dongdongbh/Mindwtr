import { describe, expect, it } from 'vitest';
import { mergeAppData } from './sync';
import { mergeSettingsForSync } from './sync-merge-settings';
import { sanitizeAppDataForRemote } from './sync-helpers';
import { purgeExpiredTombstones } from './sync-tombstones';
import { prepareRestoredBackupDataForSync } from './backup-transfer';
import { getActiveSavedFilterTaskOrder } from './saved-filter-task-order';
import { planSavedFilterTaskOrder, type SavedFilterTaskOrderChange } from './saved-filter-task-order-plan';
import { markSavedFilterDeleted, normalizeFilterCriteria, normalizeSavedFilters } from './saved-filters';
import type { AppData, SavedFilter, Task } from './types';

type Settings = AppData['settings'];

const at = (seconds: number) => new Date(Date.UTC(2026, 11, 1, 0, 0, seconds)).toISOString();
const task = (id: string): Task => ({ id, title: id, status: 'next', tags: [], contexts: [], createdAt: at(0), updatedAt: at(0) });
const tasks = ['a', 'b', 'c'].map(task);
const groceries: SavedFilter = { id: 'f1', name: 'Groceries', view: 'focus', criteria: { contexts: ['@groceries'] }, createdAt: at(0), updatedAt: at(0) };
const settings = (savedFilters: SavedFilter[], seconds: number): Settings => ({
    savedFilters, syncPreferences: { savedFilters: true }, syncPreferencesUpdatedAt: { savedFilters: at(seconds) },
});
const write = (filters: SavedFilter[], change: SavedFilterTaskOrderChange, seconds: number) => (
    planSavedFilterTaskOrder({ savedFilters: filters, filterId: 'f1', change, shownTasks: tasks, allTasks: tasks, nowIso: at(seconds) })!.savedFilters
);
const order = (merged: Settings) => getActiveSavedFilterTaskOrder(merged.savedFilters, 'f1');
const recordOf = (filters: SavedFilter[] | undefined) => filters?.find(({ id }) => id === 'task-order:f1');
const visible = (filters: SavedFilter[] | undefined) => normalizeSavedFilters(filters).filter(({ deletedAt }) => !deletedAt).map(({ id }) => id);

const mergeBothWays = (left: Settings, right: Settings): Settings => {
    const onLeft = mergeSettingsForSync(left, right);
    const onRight = mergeSettingsForSync(right, left);
    expect(onRight.savedFilters).toEqual(onLeft.savedFilters);
    expect(mergeSettingsForSync(onLeft, onRight).savedFilters).toEqual(onLeft.savedFilters);
    expect(mergeSettingsForSync(onLeft, left).savedFilters).toEqual(onLeft.savedFilters);
    expect(mergeSettingsForSync(onRight, right).savedFilters).toEqual(onLeft.savedFilters);
    return onLeft;
};

const ordered = write([groceries], { type: 'activate' }, 10);

describe('sync of My order', () => {
    it('keeps one record when two devices turn it on at the same time', () => {
        const left = write([groceries], { type: 'activate' }, 10);
        const right = write(write([groceries], { type: 'activate' }, 11), { type: 'move', orderedIds: ['c', 'a', 'b'] }, 12);
        const merged = mergeBothWays(settings(left, 10), settings(right, 12));
        expect(merged.savedFilters?.map(({ id }) => id)).toEqual(['f1', 'task-order:f1']);
        expect(order(merged)).toEqual(['c', 'a', 'b']);
    });

    it('chooses the same list on both devices when both writes have the same time', () => {
        const left = write(ordered, { type: 'move', orderedIds: ['b', 'a', 'c'] }, 20);
        const right = write(ordered, { type: 'move', orderedIds: ['c', 'a', 'b'] }, 20);
        const merged = mergeBothWays(settings(left, 20), settings(right, 20));
        expect([['b', 'a', 'c'], ['c', 'a', 'b']]).toContainEqual(order(merged));
    });

    it('keeps the newest whole list when both devices reorder', () => {
        const left = write(ordered, { type: 'move', orderedIds: ['b', 'a', 'c'] }, 20);
        const right = write(ordered, { type: 'move', orderedIds: ['c', 'a', 'b'] }, 21);
        expect(order(mergeBothWays(settings(left, 20), settings(right, 21)))).toEqual(['c', 'a', 'b']);
    });

    it('keeps a changed filter and a reorder from two devices', () => {
        const changed = ordered.map((filter) => (
            filter.id === 'f1' ? { ...filter, name: 'Shop', criteria: { contexts: ['@shop'] }, updatedAt: at(30) } : filter
        ));
        const reordered = write(ordered, { type: 'move', orderedIds: ['c', 'b', 'a'] }, 20);
        const merged = mergeBothWays(settings(changed, 30), settings(reordered, 20));
        expect(merged.savedFilters?.[0]).toMatchObject({ name: 'Shop', criteria: { contexts: ['@shop'] } });
        expect(order(merged)).toEqual(['c', 'b', 'a']);
    });

    it.each([['before', 20, 90], ['after', 90, 20], ['at the same time as', 20, 20]])(
        'does not bring the order back alone when one device reorders %s the delete on the other', (_label, reorderedAt, deletedAt) => {
            const deleted = markSavedFilterDeleted(ordered, 'f1', at(deletedAt));
            const reordered = write(ordered, { type: 'move', orderedIds: ['c', 'b', 'a'] }, reorderedAt);
            const merged = mergeBothWays(settings(deleted, deletedAt), settings(reordered, reorderedAt));
            expect(visible(merged.savedFilters)).toEqual([]);
            expect(recordOf(merged.savedFilters)?.deletedAt).toBeTruthy();
            expect(order(merged)).toBeNull();
        });

    it('marks the order as deleted when version 1.4 deleted only the filter, with a time that wins on version 1.4', () => {
        const deletedByOldVersion = ordered.map((filter) => (
            filter.id === 'f1' ? { ...filter, updatedAt: at(500), deletedAt: at(500) } : filter
        ));
        const merged = mergeBothWays(settings(deletedByOldVersion, 500), settings(ordered, 10));
        expect(recordOf(merged.savedFilters)).toMatchObject({ updatedAt: at(500), deletedAt: at(500) });
    });

    it('forgets the filter and its order in the same cleanup', () => {
        const deleted = markSavedFilterDeleted(ordered, 'f1', at(90));
        const data = { tasks: [], projects: [], sections: [], areas: [], people: [], settings: settings(deleted, 90) } as AppData;
        const purged = purgeExpiredTombstones(data, '2027-06-01T00:00:00.000Z');
        expect(purged.data.settings.savedFilters).toEqual([]);
    });

    it('sends the record to the other devices exactly as written', () => {
        const data = { tasks: [], projects: [], sections: [], areas: [], people: [], settings: settings(ordered, 10) } as AppData;
        expect(sanitizeAppDataForRemote(data).settings.savedFilters).toEqual(ordered);
        expect(mergeAppData(data, data).settings.savedFilters).toEqual(ordered);
    });

    it('keeps the full record over the shorter copy that version 1.3.2 writes', () => {
        const rewritten = ordered.map((filter) => ({
            id: filter.id, name: filter.name, view: 'focus' as const, criteria: normalizeFilterCriteria(filter.criteria),
            createdAt: filter.createdAt, updatedAt: filter.updatedAt,
        }));
        const merged = mergeBothWays(settings(ordered, 10), settings(rewritten, 10));
        expect(order(merged)).toEqual(['a', 'b', 'c']);
        expect(visible(merged.savedFilters)).toEqual(['f1']);
    });

    it('merges a broken record without an error and without showing it', () => {
        const broken = [groceries, { id: 'task-order:f1', view: 7, taskKeys: 'x', active: {}, deletedAt: 5 } as unknown as SavedFilter];
        const merged = mergeSettingsForSync(settings([groceries], 10), settings(broken, 20));
        expect(visible(merged.savedFilters)).toEqual(['f1']);
        expect(order(merged)).toBeNull();
        expect(order(mergeSettingsForSync(settings(broken, 20), settings(ordered, 30)))).toEqual(['a', 'b', 'c']);
    });
});

describe('My order after a restored backup', () => {
    const data = (savedFilters: SavedFilter[]): AppData => ({
        tasks: [...tasks], projects: [], sections: [], areas: [], people: [], settings: settings(savedFilters, 10),
    }) as AppData;
    const restore = (backup: SavedFilter[], current: SavedFilter[]) => (
        prepareRestoredBackupDataForSync(data(backup), { previousData: data(current), restoredAt: at(1_000) }).settings
    );

    it('brings back a deleted filter together with its order, and an older device cannot undo it', () => {
        const deleted = markSavedFilterDeleted(ordered, 'f1', at(90));
        const restored = restore(ordered, deleted);
        expect(visible(restored.savedFilters)).toEqual(['f1']);
        expect(order(restored)).toEqual(['a', 'b', 'c']);
        expect(order(mergeBothWays(restored, settings(deleted, 90)))).toEqual(['a', 'b', 'c']);
    });

    it('returns to the filter sort when the backup is older than My order, and keeps the positions for the next time', () => {
        const moved = write(ordered, { type: 'move', orderedIds: ['c', 'b', 'a'] }, 20);
        const restored = restore([groceries], moved);
        expect(visible(restored.savedFilters)).toEqual(['f1']);
        expect(order(restored)).toBeNull();
        const again = write(restored.savedFilters!, { type: 'activate' }, 2_000);
        expect(getActiveSavedFilterTaskOrder(again, 'f1')).toEqual(['c', 'b', 'a']);
    });
});
