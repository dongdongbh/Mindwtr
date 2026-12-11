import { describe, expect, it } from 'vitest';
import { toRemoteSyncDocument } from './sync-document';
import type { AppData } from './types';
import {
    emptyCloudKitWriteBaseline,
    isCloudKitWritePlanEmpty,
    parseCloudKitWriteBaseline,
    planCloudKitWrite,
    reconcileCloudKitWriteBaselineWithFullRead,
    recordCloudKitRowsDeleted,
    recordCloudKitRowsSaved,
    serializeCloudKitWriteBaseline,
} from './cloudkit-write-baseline';

const at = '2026-12-11T00:00:00.000Z';
const row = (id: string, rev = 1, extra: Record<string, unknown> = {}) => ({ id, rev, revBy: 'desktop', updatedAt: at, title: id, ...extra });
const noRemote = { MindwtrTask: [], MindwtrProject: [], MindwtrSection: [], MindwtrArea: [], MindwtrPerson: [], MindwtrSettings: [] };

describe('CloudKit write baseline (#1667)', () => {
    it('reads a damaged or foreign stored value as an empty baseline', () => {
        for (const raw of [null, '', 'not json', '{"v":2,"entries":{}}', '{"v":1,"entries":{"MindwtrTask":[]}}', '{"v":1,"entries":{"MindwtrTask":{"a":1}}}']) {
            expect(parseCloudKitWriteBaseline(raw)).toEqual(emptyCloudKitWriteBaseline());
        }
        const saved = recordCloudKitRowsSaved(emptyCloudKitWriteBaseline(), 'MindwtrTask', [row('a')]);
        expect(parseCloudKitWriteBaseline(serializeCloudKitWriteBaseline(saved))).toEqual(saved);
    });

    it('treats an array reorder as a change even when the version is the same', () => {
        const first = row('a', 1, { checklist: [{ id: 'x' }, { id: 'y' }] });
        const baseline = recordCloudKitRowsSaved(emptyCloudKitWriteBaseline(), 'MindwtrTask', [first]);
        const reordered = row('a', 1, { checklist: [{ id: 'y' }, { id: 'x' }] });
        expect(planCloudKitWrite({ tasks: [reordered] }, baseline, at).saves).toEqual([{ recordType: 'MindwtrTask', rows: [reordered] }]);
        expect(planCloudKitWrite({ tasks: [{ ...first }] }, baseline, at).saves).toEqual([]);
    });

    it('sends a row again when a deleted record is no longer purged locally', () => {
        const purged = row('a', 2, { purgedAt: at });
        const deleted = recordCloudKitRowsDeleted(recordCloudKitRowsSaved(emptyCloudKitWriteBaseline(), 'MindwtrTask', [purged]), 'MindwtrTask', ['a']);
        expect(planCloudKitWrite({ tasks: [purged] }, deleted, at)).toMatchObject({ saves: [], deletes: [] });
        expect(planCloudKitWrite({ tasks: [row('a', 3)] }, deleted, at).saves).toHaveLength(1);
    });

    it('keeps a confirmed delete only while a full read does not show the record', () => {
        const deleted = recordCloudKitRowsDeleted(emptyCloudKitWriteBaseline(), 'MindwtrTask', ['a']);
        expect(reconcileCloudKitWriteBaselineWithFullRead(deleted, noRemote).entries.MindwtrTask).toEqual({ a: 'deleted' });
        expect(reconcileCloudKitWriteBaselineWithFullRead(deleted, { ...noRemote, MindwtrTask: [row('a')] }).entries.MindwtrTask).toEqual({});
    });

    it('drops conflicted rows so the next write sends them', () => {
        const baseline = recordCloudKitRowsSaved(emptyCloudKitWriteBaseline(), 'MindwtrTask', [row('a'), row('b')], ['a']);
        expect(planCloudKitWrite({ tasks: [row('a'), row('b')] }, baseline, at).saves).toEqual([{ recordType: 'MindwtrTask', rows: [row('a')] }]);
    });

    it('plans nothing when a sync only changed its own status stamps in the settings', () => {
        const library = (settings: Record<string, unknown>) => toRemoteSyncDocument({
            tasks: [], projects: [], sections: [], areas: [], people: [],
            settings: { language: 'en', weekStart: 'monday', ...settings },
        } as unknown as AppData);
        const first = planCloudKitWrite(library({}), emptyCloudKitWriteBaseline(), at);
        expect(first.saves.map((save) => save.recordType)).toEqual(['MindwtrSettings']);
        const baseline = first.saves.reduce((value, save) => recordCloudKitRowsSaved(value, save.recordType, save.rows), emptyCloudKitWriteBaseline());
        const afterSync = library({
            lastSyncAt: '2026-12-11T00:05:00.000Z',
            lastSyncStatus: 'success',
            lastSyncError: undefined,
            lastSyncStats: { tasks: { mergedTotal: 1 } },
            lastSyncHistory: [{ at: '2026-12-11T00:05:00.000Z', status: 'success' }],
            pendingRemoteWriteRetryAt: '2026-12-11T00:06:00.000Z',
            pendingRemoteWriteAttempts: 2,
        });
        expect(isCloudKitWritePlanEmpty(planCloudKitWrite(afterSync, baseline, '2026-12-11T00:05:00.000Z'))).toBe(true);
    });
});
