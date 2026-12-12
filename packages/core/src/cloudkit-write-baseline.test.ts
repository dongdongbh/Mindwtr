import { describe, expect, it } from 'vitest';
import { toRemoteSyncDocument } from './sync-document';
import { mergeAppData } from './sync';
import type { AppData } from './types';
import {
    emptyCloudKitWriteBaseline,
    fitCloudKitWriteBaseline,
    isCloudKitChangeSetOwnUpload,
    describeCloudKitWritePlan,
    forgetCloudKitVanishedRecords,
    isCloudKitWritePlanEmpty,
    parseCloudKitWriteBaseline,
    planCloudKitWrite,
    reconcileCloudKitWriteBaselineWithFullRead,
    recordCloudKitRowsDeleted,
    recordCloudKitRowsSaved,
    serializeCloudKitWriteBaseline,
    trimCloudKitWriteBaseline,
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
        const reread = reconcileCloudKitWriteBaselineWithFullRead(deleted, { ...noRemote, MindwtrTask: [row('a', 2)] });
        expect(planCloudKitWrite({ tasks: [row('a', 2)] }, reread, at).saves).toEqual([]);
        expect(planCloudKitWrite({ tasks: [row('a', 3)] }, reread, at).saves).toHaveLength(1);
    });

    it('does not save and delete a purged record again after another device saved and deleted it', () => {
        const purged = row('a', 2, { deletedAt: at, purgedAt: at });
        for (const before of [emptyCloudKitWriteBaseline(), recordCloudKitRowsDeleted(emptyCloudKitWriteBaseline(), 'MindwtrTask', ['a'])]) {
            const peerSaved = reconcileCloudKitWriteBaselineWithFullRead(before, { ...noRemote, MindwtrTask: [purged] });
            const peerDeleted = reconcileCloudKitWriteBaselineWithFullRead(peerSaved, { ...noRemote, MindwtrTask: [row('b')] });
            expect(isCloudKitWritePlanEmpty(planCloudKitWrite({ tasks: [purged] }, peerDeleted, at))).toBe(true);
            expect(planCloudKitWrite({ tasks: [row('a', 3)] }, peerDeleted, at).saves).toHaveLength(1);
        }
    });

    it('saves a purged task and keeps its record on iCloud until the tombstone expires', () => {
        const purged = row('a', 2, { deletedAt: at, purgedAt: at });
        const saved = recordCloudKitRowsSaved(emptyCloudKitWriteBaseline(), 'MindwtrTask', [row('a')]);
        expect(planCloudKitWrite({ tasks: [purged] }, saved, at)).toMatchObject({ saves: [{ recordType: 'MindwtrTask', rows: [purged] }], deletes: [] });
        const tombstoneSaved = recordCloudKitRowsSaved(saved, 'MindwtrTask', [purged]);
        expect(isCloudKitWritePlanEmpty(planCloudKitWrite({ tasks: [purged] }, tombstoneSaved, '2027-03-10T00:00:00.000Z'))).toBe(true);
        expect(planCloudKitWrite({ tasks: [purged] }, tombstoneSaved, '2027-03-12T00:00:00.000Z')).toMatchObject({ saves: [], deletes: [{ recordType: 'MindwtrTask', ids: ['a'] }] });
    });

    it('deletes an expired tombstone record once after this device dropped the tombstone, and keeps it for a retry until then', () => {
        const purged = row('a', 2, { deletedAt: at, purgedAt: at });
        const expired = '2027-03-12T00:00:00.000Z';
        const fromRead = reconcileCloudKitWriteBaselineWithFullRead(emptyCloudKitWriteBaseline(), { ...noRemote, MindwtrTask: [purged] });
        for (const tombstoneSaved of [recordCloudKitRowsSaved(emptyCloudKitWriteBaseline(), 'MindwtrTask', [purged]), fromRead]) {
            const dropped = fitCloudKitWriteBaseline(tombstoneSaved, { tasks: [row('b')] }).baseline;
            expect(isCloudKitWritePlanEmpty(planCloudKitWrite({ tasks: [] }, dropped, '2027-03-10T00:00:00.000Z'))).toBe(true);
            expect(planCloudKitWrite({ tasks: [] }, dropped, expired).deletes).toEqual([{ recordType: 'MindwtrTask', ids: ['a'] }]);
            const deleted = fitCloudKitWriteBaseline(recordCloudKitRowsDeleted(dropped, 'MindwtrTask', ['a']), { tasks: [] }).baseline;
            expect(isCloudKitWritePlanEmpty(planCloudKitWrite({ tasks: [] }, deleted, expired))).toBe(true);
        }
        const live = recordCloudKitRowsSaved(emptyCloudKitWriteBaseline(), 'MindwtrTask', [row('c')]);
        expect(isCloudKitWritePlanEmpty(planCloudKitWrite({ tasks: [] }, live, expired))).toBe(true);
    });

    it('deletes a tombstone record exactly 90 days after the purge, not a millisecond earlier', () => {
        const purged = row('a', 2, { deletedAt: at, purgedAt: at });
        const tombstoneSaved = recordCloudKitRowsSaved(emptyCloudKitWriteBaseline(), 'MindwtrTask', [purged]);
        expect(planCloudKitWrite({ tasks: [purged] }, tombstoneSaved, '2027-03-10T23:59:59.999Z').deletes).toEqual([]);
        expect(planCloudKitWrite({ tasks: [purged] }, tombstoneSaved, '2027-03-11T00:00:00.000Z').deletes).toEqual([{ recordType: 'MindwtrTask', ids: ['a'] }]);
        expect(planCloudKitWrite({ tasks: [] }, tombstoneSaved, '2027-03-10T23:59:59.999Z').deletes).toEqual([]);
        expect(planCloudKitWrite({ tasks: [] }, tombstoneSaved, '2027-03-11T00:00:00.000Z').deletes).toEqual([{ recordType: 'MindwtrTask', ids: ['a'] }]);
    });

    it('keeps an unchanged live row here and sends nothing when another device removed its record, and sends it once edited', () => {
        const sent = recordCloudKitRowsSaved(emptyCloudKitWriteBaseline(), 'MindwtrTask', [row('a'), row('b')]);
        const learned = reconcileCloudKitWriteBaselineWithFullRead(emptyCloudKitWriteBaseline(), { ...noRemote, MindwtrTask: [row('a'), row('b')] });
        for (const before of [sent, learned]) {
            const gone = reconcileCloudKitWriteBaselineWithFullRead(before, { ...noRemote, MindwtrTask: [row('b')] });
            const quiet = planCloudKitWrite({ tasks: [row('a'), row('b')] }, gone, at);
            expect(isCloudKitWritePlanEmpty(quiet)).toBe(true);
            expect(describeCloudKitWritePlan(quiet).vanishedLiveRows).toBe('1');
            const fitted = fitCloudKitWriteBaseline(gone, { tasks: [row('a'), row('b')] }).baseline;
            expect(isCloudKitWritePlanEmpty(planCloudKitWrite({ tasks: [row('a'), row('b')] }, fitted, at))).toBe(true);
            expect(planCloudKitWrite({ tasks: [row('a', 2), row('b')] }, fitted, at).saves).toEqual([{ recordType: 'MindwtrTask', rows: [row('a', 2)] }]);
            expect(isCloudKitChangeSetOwnUpload(gone, { records: { MindwtrTask: [row('a')] }, deletedIDs: {} })).toBe(false);
        }
    });

    it('sends an unchanged row again once its read position expired, and keeps its own confirmed deletes', () => {
        const sent = recordCloudKitRowsSaved(emptyCloudKitWriteBaseline(), 'MindwtrTask', [row('a'), row('b')]);
        const gone = reconcileCloudKitWriteBaselineWithFullRead(sent, { ...noRemote, MindwtrTask: [row('b')] });
        const forgotten = forgetCloudKitVanishedRecords(recordCloudKitRowsDeleted(gone, 'MindwtrTask', ['c']));
        expect(planCloudKitWrite({ tasks: [row('a'), row('b')] }, forgotten, at).saves).toEqual([{ recordType: 'MindwtrTask', rows: [row('a')] }]);
        expect(forgotten.entries.MindwtrTask?.c).toBe('deleted');
    });

    it('sends every row again after a full read finds iCloud empty', () => {
        const sent = recordCloudKitRowsSaved(emptyCloudKitWriteBaseline(), 'MindwtrTask', [row('a'), row('b')]);
        const wiped = reconcileCloudKitWriteBaselineWithFullRead(sent, noRemote);
        expect(planCloudKitWrite({ tasks: [row('a'), row('b')] }, wiped, at).saves).toEqual([{ recordType: 'MindwtrTask', rows: [row('a'), row('b')] }]);
    });

    it('learns what a full read shows, so a record another device wrote is not sent back', () => {
        const learned = reconcileCloudKitWriteBaselineWithFullRead(emptyCloudKitWriteBaseline(), {
            ...noRemote,
            MindwtrTask: [row('peer', 4)],
            MindwtrSettings: [{ id: 'settings', payload: { language: 'en' }, updatedAt: at }],
        });
        expect(isCloudKitWritePlanEmpty(planCloudKitWrite({ tasks: [row('peer', 4)], settings: { language: 'en' } }, learned, at))).toBe(true);
        expect(planCloudKitWrite({ tasks: [row('peer', 4, { title: 'local edit' })] }, learned, at).saves).toHaveLength(1);
    });

    it('treats a change set as its own upload only when every record matches what it sent', () => {
        const sent = recordCloudKitRowsDeleted(recordCloudKitRowsSaved(emptyCloudKitWriteBaseline(), 'MindwtrTask', [row('a', 2)]), 'MindwtrTask', ['gone']);
        expect(isCloudKitChangeSetOwnUpload(sent, { records: { MindwtrTask: [row('a', 2)] }, deletedIDs: { MindwtrTask: ['gone'] } })).toBe(true);
        expect(isCloudKitChangeSetOwnUpload(sent, { records: { MindwtrTask: [row('a', 3)] }, deletedIDs: {} })).toBe(false);
        expect(isCloudKitChangeSetOwnUpload(sent, { records: { MindwtrTask: [row('b', 1)] }, deletedIDs: {} })).toBe(false);
        expect(isCloudKitChangeSetOwnUpload(sent, { records: {}, deletedIDs: { MindwtrTask: ['a'] } })).toBe(false);
        expect(isCloudKitChangeSetOwnUpload(sent, { records: { MindwtrAttachment: [{ id: 'asset' }] }, deletedIDs: {} })).toBe(false);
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

    describe('trusts a sent row only while the server holds the same content (#1667 review A)', () => {
        const sentA = (extra: Record<string, unknown> = {}) => recordCloudKitRowsSaved(emptyCloudKitWriteBaseline(), 'MindwtrTask', [row('a', 2, extra)]);
        const reread = (baseline: ReturnType<typeof emptyCloudKitWriteBaseline>, remoteRow: Record<string, unknown>) =>
            reconcileCloudKitWriteBaselineWithFullRead(baseline, { ...noRemote, MindwtrTask: [remoteRow] });
        const resent = (baseline: ReturnType<typeof emptyCloudKitWriteBaseline>, extra: Record<string, unknown> = {}) =>
            planCloudKitWrite({ tasks: [row('a', 2, extra)] }, baseline, at).saves.length > 0;

        it('sends the row again when the server has the same version but other content', () => {
            expect(resent(reread(sentA({ description: 'mine' }), row('a', 2, { description: 'theirs' })), { description: 'mine' })).toBe(true);
        });

        it('sends the row again when only the version differs', () => {
            expect(resent(reread(sentA(), row('a', 3)))).toBe(true);
        });

        it('keeps the row when the server holds exactly what was sent, treating null as missing', () => {
            expect(resent(reread(sentA({ description: null }), row('a', 2)), { description: null })).toBe(false);
        });

        it('sends a row the server stores differently once, then accepts the server form', () => {
            const first = reread(sentA({ fieldTheServerDoesNotStore: 4 }), row('a', 2));
            expect(resent(first, { fieldTheServerDoesNotStore: 4 })).toBe(true);
            const again = recordCloudKitRowsSaved(first, 'MindwtrTask', [row('a', 2, { fieldTheServerDoesNotStore: 4 })]);
            expect(resent(reread(again, row('a', 2)), { fieldTheServerDoesNotStore: 4 })).toBe(false);
        });

        it('sends the row again when a later read shows the server content changed without a new version', () => {
            const observed = reread(sentA({ description: 'mine' }), row('a', 2, { description: 'mine' }));
            expect(resent(observed, { description: 'mine' })).toBe(false);
            expect(resent(reread(observed, row('a', 2, { description: 'edited elsewhere' })), { description: 'mine' })).toBe(true);
        });

        it('does not treat a change with the same version but other content as its own upload', () => {
            expect(isCloudKitChangeSetOwnUpload(sentA({ description: 'mine' }), {
                records: { MindwtrTask: [row('a', 2, { description: 'theirs' })] }, deletedIDs: {},
            })).toBe(false);
            expect(isCloudKitChangeSetOwnUpload(sentA({ description: 'mine' }), {
                records: { MindwtrTask: [row('a', 2, { description: 'mine' })] }, deletedIDs: {},
            })).toBe(true);
        });
    });

    it('plans saves in chunks of at most 200 records so each confirmed chunk can be recorded (#1667 review B)', () => {
        const tasks = Array.from({ length: 2_401 }, (_, index) => row(`t-${index}`));
        const plan = planCloudKitWrite({ tasks }, emptyCloudKitWriteBaseline(), at);
        expect(plan.saves.map((save) => save.rows.length)).toEqual([...Array(12).fill(200), 1]);
        expect(plan.saves.flatMap((save) => save.rows.map((saved) => saved.id))).toEqual(tasks.map((task) => task.id));
        expect(plan.sentRows).toBe(2_401);
    });

    it('stops sending after two devices with the same version but other content sync in turn (#1667 review A)', () => {
        const task = (description: string) => ({
            id: 'a', title: 'Synthetic', status: 'inbox', createdAt: at, updatedAt: at, rev: 2, revBy: 'phone', description,
        });
        const libraryOf = (tasks: unknown[]) => ({ tasks, projects: [], sections: [], areas: [], people: [], settings: {} }) as unknown as AppData;
        const server: Record<string, Record<string, unknown>> = { a: task('theirs') };
        const devices = [
            { data: libraryOf([task('mine')]), baseline: recordCloudKitRowsSaved(emptyCloudKitWriteBaseline(), 'MindwtrTask', [task('mine')]) },
            { data: libraryOf([task('theirs')]), baseline: recordCloudKitRowsSaved(emptyCloudKitWriteBaseline(), 'MindwtrTask', [task('theirs')]) },
        ];
        const sends: number[] = [];
        for (let turn = 0; turn < 8; turn += 1) {
            const device = devices[turn % 2]!;
            const remoteRows = Object.values(server);
            device.baseline = reconcileCloudKitWriteBaselineWithFullRead(device.baseline, { ...noRemote, MindwtrTask: remoteRows });
            device.data = mergeAppData(device.data, libraryOf(remoteRows));
            const plan = planCloudKitWrite({ tasks: device.data.tasks as never }, device.baseline, at);
            sends.push(plan.sentRows);
            for (const save of plan.saves) {
                for (const saved of save.rows) server[saved.id] = saved;
                device.baseline = recordCloudKitRowsSaved(device.baseline, save.recordType, save.rows);
            }
        }
        expect(sends.slice(-4)).toEqual([0, 0, 0, 0]);
        expect(devices[0]!.data.tasks[0]!.description).toBe(devices[1]!.data.tasks[0]!.description);
        expect(server.a!.description).toBe(devices[0]!.data.tasks[0]!.description);
    });

    it('sends a row again when a read after a resend shows another version (#1667 review A)', () => {
        const sent = recordCloudKitRowsSaved(emptyCloudKitWriteBaseline(), 'MindwtrTask', [row('a', 2, { description: 'mine' })]);
        const differs = reconcileCloudKitWriteBaselineWithFullRead(sent, { ...noRemote, MindwtrTask: [row('a', 2, { description: 'theirs' })] });
        const resent = recordCloudKitRowsSaved(differs, 'MindwtrTask', [row('a', 2, { description: 'mine' })]);
        const storedOtherwise = reconcileCloudKitWriteBaselineWithFullRead(resent, { ...noRemote, MindwtrTask: [row('a', 2, { description: 'mine', fieldTheServerDoesNotStore: 1 })] });
        expect(planCloudKitWrite({ tasks: [row('a', 2, { description: 'mine' })] }, storedOtherwise, at).saves).toEqual([]);
        const newerElsewhere = reconcileCloudKitWriteBaselineWithFullRead(resent, { ...noRemote, MindwtrTask: [row('a', 3, { description: 'mine', fieldTheServerDoesNotStore: 1 })] });
        expect(planCloudKitWrite({ tasks: [row('a', 2, { description: 'mine' })] }, newerElsewhere, at).sentRows).toBe(1);
    });

    it('accepts a server row that leaves out an empty list it was sent (#1667 review A)', () => {
        const sent = recordCloudKitRowsSaved(emptyCloudKitWriteBaseline(), 'MindwtrTask', [row('a', 2, { tags: [], contexts: [] })]);
        const reread = reconcileCloudKitWriteBaselineWithFullRead(sent, { ...noRemote, MindwtrTask: [row('a', 2)] });
        expect(planCloudKitWrite({ tasks: [row('a', 2, { tags: [], contexts: [] })] }, reread, at).saves).toEqual([]);
        expect(planCloudKitWrite({ tasks: [row('a', 2, { tags: ['x'], contexts: [] })] }, reread, at).sentRows).toBe(1);
    });

    describe('stays within the device storage limit (#1667 review C)', () => {
        const ONE_MIB = 1024 * 1024;
        const bytes = (value: string) => new TextEncoder().encode(value).length;
        const uuid = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
        const dated = (index: number) => ({
            ...row(uuid(index), 3, { revBy: uuid(index + 1) }),
            updatedAt: new Date(Date.UTC(2026, 0, 1) + index * 60_000).toISOString(),
        });

        it('keeps removed-record marks and tombstone marks ahead of plain entries when it trims', () => {
            const tasks = Array.from({ length: 20 }, (_, index) => dated(index + 10));
            const vanished = dated(1), tombstone = { ...dated(2), deletedAt: at, purgedAt: at };
            let baseline = recordCloudKitRowsSaved(emptyCloudKitWriteBaseline(), 'MindwtrTask', [vanished, tombstone, ...tasks]);
            baseline = reconcileCloudKitWriteBaselineWithFullRead(baseline, { ...noRemote, MindwtrTask: [tombstone, ...tasks] });
            const local = [vanished, tombstone, ...tasks];
            const full = bytes(serializeCloudKitWriteBaseline(baseline));
            const fitted = fitCloudKitWriteBaseline(baseline, { tasks: local }, Math.floor(full / 2));
            expect(fitted.trimmed).toBeGreaterThan(0);
            expect(Object.keys(fitted.baseline.entries.MindwtrTask ?? {})).toEqual(expect.arrayContaining([vanished.id, tombstone.id]));
            expect(planCloudKitWrite({ tasks: local }, fitted.baseline, at).saves.flatMap((save) => save.rows.map((saved) => saved.id))).not.toContain(vanished.id);
        });

        it('forgets a confirmed delete once the record is no longer purged here, and records that are gone', () => {
            const purged = row('purged', 2, { purgedAt: at });
            let baseline = recordCloudKitRowsSaved(emptyCloudKitWriteBaseline(), 'MindwtrTask', [row('kept'), row('removed'), purged, row('expired', 2, { purgedAt: at })]);
            baseline = recordCloudKitRowsDeleted(baseline, 'MindwtrTask', ['purged', 'expired']);
            const fitted = fitCloudKitWriteBaseline(baseline, { tasks: [row('kept'), purged] });
            expect(Object.keys(fitted.baseline.entries.MindwtrTask ?? {}).sort()).toEqual(['kept', 'purged']);
            expect(fitted.baseline.entries.MindwtrTask?.purged).toBe('deleted');
            expect(fitted.trimmed).toBe(0);
            expect(planCloudKitWrite({ tasks: [row('kept'), purged] }, fitted.baseline, at)).toMatchObject({ saves: [], deletes: [] });
        });

        it('keeps the newest records of a 13,000-record library under 1 MiB instead of forgetting them all', () => {
            const tasks = Array.from({ length: 13_000 }, (_, index) => dated(index));
            const saved = recordCloudKitRowsSaved(emptyCloudKitWriteBaseline(), 'MindwtrTask', tasks);
            expect(bytes(serializeCloudKitWriteBaseline(saved))).toBeGreaterThan(ONE_MIB);

            const fitted = fitCloudKitWriteBaseline(saved, { tasks });
            const stored = serializeCloudKitWriteBaseline(fitted.baseline);
            expect(bytes(stored)).toBeLessThan(ONE_MIB);
            expect(fitted.trimmed).toBeGreaterThan(0);
            const kept = Object.keys(fitted.baseline.entries.MindwtrTask ?? {}).length;
            expect(kept + fitted.trimmed).toBe(13_000);
            expect(kept).toBeGreaterThan(10_000);
            const resent = planCloudKitWrite({ tasks }, fitted.baseline, at).saves.flatMap((save) => save.rows.map((sent) => sent.id));
            expect(resent).toEqual(tasks.slice(0, fitted.trimmed).map((task) => task.id));
        });

        it('keeps a full read of 13,000 records under 1 MiB and keeps confirmed deletes', () => {
            const tasks = Array.from({ length: 13_000 }, (_, index) => dated(index));
            const deleted = recordCloudKitRowsDeleted(emptyCloudKitWriteBaseline(), 'MindwtrTask', ['gone']);
            const remote = { ...noRemote, MindwtrTask: tasks };
            const fitted = trimCloudKitWriteBaseline(reconcileCloudKitWriteBaselineWithFullRead(deleted, remote), remote);
            expect(bytes(serializeCloudKitWriteBaseline(fitted.baseline))).toBeLessThan(ONE_MIB);
            expect(fitted.baseline.entries.MindwtrTask?.gone).toBe('deleted');
            expect(fitted.baseline.entries.MindwtrTask?.[uuid(12_999)]).toBeDefined();
            expect(fitted.baseline.entries.MindwtrTask?.[uuid(0)]).toBeUndefined();
        });
    });
});
