import { afterEach, beforeEach, describe, expect, it, setSystemTime } from 'bun:test';
import { areRemoteSyncDocumentsEqual, mergeAppData, parseCloudKitRetryAfterMs, parseSyncDocument, purgeExpiredTombstones, toRemoteSyncDocument, type AppData, type CloudKitWriteComparedFields } from '@mindwtr/core';
import { createNativeCloudKitRecords, type NativeCloudKitCall, type NativeCloudKitRequest } from './host-cloudkit';

const at = '2026-10-30T12:00:00.000Z';
const task = (id: string) => ({ id, title: 'Synthetic task', status: 'next', tags: [], contexts: [], createdAt: at, updatedAt: at } satisfies AppData['tasks'][number]);
const data = (): AppData => ({
    tasks: [task('legacy/é😀')],
    projects: [{ id: 'project', title: 'Synthetic project', status: 'active', color: '#123456', order: 0, tagIds: [], createdAt: at, updatedAt: at }],
    sections: [{ id: 'section', projectId: 'project', title: 'Synthetic section', order: 0, createdAt: at, updatedAt: at }],
    areas: [{ id: 'area', name: 'Synthetic area', order: 0, createdAt: at, updatedAt: at }],
    people: [{ id: 'person', name: 'Synthetic person', createdAt: at, updatedAt: at }],
    settings: { language: 'zh', gtd: { autoArchiveDays: 7 } },
});
const snapshot = (value = data()): Record<string, unknown> => ({
    MindwtrTask: value.tasks, MindwtrProject: value.projects, MindwtrSection: value.sections,
    MindwtrArea: value.areas, MindwtrPerson: value.people ?? [],
    MindwtrSettings: [{ id: 'settings', payload: value.settings, updatedAt: at }],
});
const fixture = (remote: Record<string, unknown> = snapshot(),
    reply?: (request: NativeCloudKitRequest, signal: AbortSignal) => unknown | Promise<unknown>,
    onSubscriptionFailure?: (error: unknown) => void) => {
    const calls: NativeCloudKitRequest[] = [], signals: AbortSignal[] = [];
    const call: NativeCloudKitCall = async (request, signal) => {
        calls.push(request); signals.push(signal);
        if (reply) return JSON.stringify(await reply(request, signal));
        switch (request.op) {
        case 'accountStatus': return JSON.stringify('available');
        case 'ensureZone': case 'ensureSubscription': case 'deleteRecords': return 'null';
        case 'fetchAllRecords': return JSON.stringify(remote[request.recordType]);
        case 'saveRecords': return '[]';
        }
    };
    return { port: createNativeCloudKitRecords(call, onSubscriptionFailure), calls, signals };
};
const recordTypes = ['MindwtrTask', 'MindwtrProject', 'MindwtrSection', 'MindwtrArea', 'MindwtrPerson', 'MindwtrSettings'];

describe('foreground native CloudKit records adapter', () => {
    it('reads all six types until a read position is committed and retains imported record identities and settings', async () => {
        const { port, calls, signals } = fixture(), controller = new AbortController();
        expect(await port.read({ signal: controller.signal })).toEqual(data());
        expect(await port.read({ signal: controller.signal })).toEqual(data());
        const fullRead = [{ op: 'fetchChangedIDs', changeToken: null }, ...recordTypes.map((recordType) => ({ op: 'fetchAllRecords', recordType }))];
        expect(calls).toEqual([...fullRead, ...fullRead]);
        expect(signals.every((signal) => signal === controller.signal)).toBe(true);
    });

    it('checks an explicit account and zone, and saves RN\'s zone change subscription once per runtime', async () => {
        const { port, calls } = fixture();
        await port.ensureReady();
        expect(calls).toEqual([{ op: 'accountStatus' }, { op: 'ensureZone' }, { op: 'ensureSubscription' }]);
        await port.ensureReady();
        expect(calls.slice(3)).toEqual([{ op: 'accountStatus' }, { op: 'ensureZone' }]);
        expect(await port.accountStatus()).toBe('available');
        for (const status of ['noAccount', 'restricted', 'temporarilyUnavailable', 'unknown', 'not-a-status', null]) {
            const blocked = fixture({}, async (request) => request.op === 'accountStatus' ? status : null);
            await expect(blocked.port.ensureReady()).rejects.toThrow();
            expect(blocked.calls).toEqual([{ op: 'accountStatus' }]);
        }
        const failedZone = fixture({}, async (request) => request.op === 'accountStatus' ? 'available' : true);
        await expect(failedZone.port.ensureReady()).rejects.toThrow('invalid');
    });

    it('keeps a failed subscription non-fatal, reports it, and retries it on the next cycle as RN does', async () => {
        const failures: unknown[] = [];
        let refuse = true;
        const { port, calls } = fixture({}, async (request) => {
            if (request.op === 'accountStatus') return 'available';
            if (request.op === 'ensureSubscription' && refuse) throw new Error('Synthetic subscription refusal');
            return null;
        }, (error) => failures.push(error));
        await port.ensureReady();
        expect(failures).toHaveLength(1);
        refuse = false;
        await port.ensureReady();
        await port.ensureReady();
        expect(calls.filter((request) => request.op === 'ensureSubscription')).toHaveLength(2);
        expect(failures).toHaveLength(1);
    });

    it('rethrows a cancellation that lands during the subscription instead of reporting it', async () => {
        const controller = new AbortController(), reason = new Error('Retired during subscription'), failures: unknown[] = [];
        const { port } = fixture({}, async (request) => {
            if (request.op === 'accountStatus') return 'available';
            if (request.op === 'ensureSubscription') { controller.abort(reason); throw new Error('cancelled'); }
            return null;
        }, (error) => failures.push(error));
        await expect(port.ensureReady({ signal: controller.signal })).rejects.toBe(reason);
        expect(failures).toEqual([]);
    });

    it('rejects malformed or incomplete entity arrays rather than publishing an empty or partial snapshot', async () => {
        for (const bad of [null, {}, '[]', [null], [{ title: 'No identity' }], [task('duplicate'), task('duplicate')],
            [task('')], [task('x'.repeat(4_097))], [{ ...task('attachment'), attachments: 7 }]]) {
            const { port, calls } = fixture({ ...snapshot(), MindwtrTask: bad });
            await expect(port.read()).rejects.toThrow();
            expect(calls.some((request) => request.op === 'saveRecords' || request.op === 'deleteRecords')).toBe(false);
        }
        for (const recordType of recordTypes) {
            const { port } = fixture({ ...snapshot(), [recordType]: { records: [], partial: true } });
            await expect(port.read()).rejects.toThrow('invalid');
        }
    });

    it('rejects malformed settings and accepts only verified absence as an empty settings object', async () => {
        const valid = { id: 'settings', payload: {}, updatedAt: at };
        for (const bad of [[{}], [{ ...valid, id: 'other' }], [{ ...valid, payload: null }], [{ ...valid, payload: [] }],
            [{ ...valid, payload: 'corrupt JSON' }], [{ ...valid, updatedAt: 'invalid' }], [{ ...valid, extra: true }],
            [valid, { ...valid, id: 'another' }], [{ ...valid, payload: { taxonomy: [] } }]]) {
            await expect(fixture({ ...snapshot(), MindwtrSettings: bad }).port.read()).rejects.toThrow();
        }
        const empty = await fixture({ ...snapshot(), MindwtrSettings: [] }).port.read();
        expect(empty.settings).toEqual({}); expect(empty.tasks).toEqual(data().tasks);
    });

    it('fails the whole read when a later record type fails and does not start subsequent reads', async () => {
        const failure = new Error('Synthetic partial query failure'), calls: NativeCloudKitRequest[] = [];
        const port = createNativeCloudKitRecords(async (request) => {
            calls.push(request);
            if (request.op === 'fetchChangedIDs') return JSON.stringify({ tokenExpired: false, changeToken: null, records: {}, deletedIDs: {} });
            if (request.op !== 'fetchAllRecords') throw new Error('Unexpected write');
            if (request.recordType === 'MindwtrSection') throw failure;
            return JSON.stringify(snapshot()[request.recordType]);
        });
        await expect(port.read()).rejects.toBe(failure);
        expect(calls).toEqual([{ op: 'fetchChangedIDs', changeToken: null },
            ...recordTypes.slice(0, 3).map((recordType) => ({ op: 'fetchAllRecords', recordType }))]);
        await expect(createNativeCloudKitRecords(async () => '{').read()).rejects.toThrow();
        await expect(createNativeCloudKitRecords(async () => ' '.repeat(16 * 1024 * 1024 + 1)).read()).rejects.toThrow('invalid');
    });

    it('runs the shared inbound attachment validation and strips remote device paths', async () => {
        const input = data();
        input.tasks[0].attachments = [{ id: 'attachment', title: 'Synthetic file', kind: 'file', uri: 'file:///foreign/private',
            cloudKey: 'cloudkit:asset', localStatus: 'available', createdAt: at, updatedAt: at }];
        const remote = await fixture(snapshot(input)).port.read();
        expect(remote.tasks[0].attachments?.[0]).toMatchObject({ cloudKey: 'cloudkit:asset', uri: '' });
        expect(remote.tasks[0].attachments?.[0]).not.toHaveProperty('localStatus');
        expect(input.tasks[0].attachments[0].uri).toBe('file:///foreign/private');
    });

    it('writes RN record types/settings format, saves recent purges, and deletes only expired purged tasks/projects after saves', async () => {
        const input = data(), expiredAt = '2026-08-01T00:00:00.000Z', recent = new Date().toISOString();
        input.tasks.push({ ...task('soft-deleted'), deletedAt: at }, { ...task('purged-task'), deletedAt: recent, purgedAt: recent },
            { ...task('expired-task'), deletedAt: expiredAt, purgedAt: expiredAt });
        input.projects.push({ ...input.projects[0], id: 'purged-project', deletedAt: expiredAt, purgedAt: expiredAt });
        input.sections.push({ ...input.sections[0], id: 'deleted-section', deletedAt: at });
        const { port, calls } = fixture(); await port.write(input);
        const saves = calls.filter((request) => request.op === 'saveRecords');
        expect(saves.map((request) => request.recordType)).toEqual(recordTypes);
        expect(JSON.parse(saves[0].recordsJSON).map((row: { id: string }) => row.id)).toEqual(['legacy/é😀', 'soft-deleted', 'purged-task']);
        expect(JSON.parse(saves[5].recordsJSON)).toEqual([{ id: 'settings', payload: expect.objectContaining({ gtd: { autoArchiveDays: 7 } }), updatedAt: expect.any(String) }]);
        expect(JSON.parse(saves[5].recordsJSON)[0].payload).not.toHaveProperty('language');
        expect(calls.slice(6)).toEqual([
            { op: 'deleteRecords', recordType: 'MindwtrTask', recordIDs: ['expired-task'] },
            { op: 'deleteRecords', recordType: 'MindwtrProject', recordIDs: ['purged-project'] },
        ]);
    });

    it('reports save conflicts or malformed replies as failures and never follows them with later writes/deletes', async () => {
        for (const conflicts of [['legacy/é😀'], ['unrelated'], ['legacy/é😀', 'legacy/é😀'], null, false, [1]]) {
            const { port, calls } = fixture({}, async () => conflicts);
            await expect(port.write(data())).rejects.toThrow();
            expect(calls).toHaveLength(1); expect(calls[0].op).toBe('saveRecords');
        }
        const missingDelete = fixture({}, async (request) => request.op === 'saveRecords' ? [] : false), input = data();
        input.tasks[0].purgedAt = '2026-08-01T00:00:00.000Z';
        await expect(missingDelete.port.write(input)).rejects.toThrow('invalid');
    });

    it('validates and detaches the entire write before native mutations', async () => {
        const input = data(), { port, calls } = fixture({}, async () => { input.projects[0].title = 'Mutated while awaiting'; return []; });
        await port.write(input);
        const project = calls.find((request) => request.op === 'saveRecords' && request.recordType === 'MindwtrProject');
        if (project?.op !== 'saveRecords') throw new Error('Missing project write');
        expect(JSON.parse(project.recordsJSON)[0].title).toBe('Synthetic project');
        const bad = fixture();
        await expect(bad.port.write(JSON.parse(JSON.stringify({ ...data(), areas: 'corrupt' })))).rejects.toThrow('invalid');
        expect(bad.calls).toEqual([]);
    });

    it('checks cancellation before any call and forwards the same signal through every operation', async () => {
        const controller = new AbortController(), reason = new Error('Retired foreground job'); controller.abort(reason);
        const { port, calls } = fixture();
        await expect(port.accountStatus({ signal: controller.signal })).rejects.toBe(reason);
        await expect(port.ensureReady({ signal: controller.signal })).rejects.toBe(reason);
        await expect(port.read({ signal: controller.signal })).rejects.toBe(reason);
        await expect(port.write(data(), { signal: controller.signal })).rejects.toBe(reason);
        expect(calls).toEqual([]);
    });

    describe('uploads only records that changed since the last confirmed save (#1667)', () => {
        const versioned = (id: string, rev = 1) => ({ ...task(id), rev, revBy: 'phone', updatedAt: `2026-11-${String(rev).padStart(2, '0')}T12:00:00.000Z` });
        const server = () => {
            const remote: Record<string, Record<string, unknown>[]> = {};
            const state = { failSaveFor: null as string | null, conflicts: [] as string[], stored: null as string | null };
            const lines: Record<string, string>[] = [];
            const calls: NativeCloudKitRequest[] = [];
            const call: NativeCloudKitCall = async (request) => {
                calls.push(request);
                switch (request.op) {
                case 'fetchAllRecords': return JSON.stringify(remote[request.recordType] ?? []);
                case 'saveRecords': {
                    if (state.failSaveFor === request.recordType) {
                        throw Object.assign(new Error('CloudKit operation failed'), { code: 'ERR_CLOUDKIT_TRANSIENT', retryAfterSeconds: 78 });
                    }
                    const saved = JSON.parse(request.recordsJSON) as Record<string, unknown>[];
                    const accepted = saved.filter((row) => !state.conflicts.includes(String(row.id)));
                    remote[request.recordType] = [...(remote[request.recordType] ?? []).filter((row) => !saved.some((next) => next.id === row.id)), ...accepted];
                    return JSON.stringify(saved.filter((row) => state.conflicts.includes(String(row.id))).map((row) => row.id));
                }
                case 'deleteRecords':
                    remote[request.recordType] = (remote[request.recordType] ?? []).filter((row) => !request.recordIDs.includes(String(row.id)));
                    return 'null';
                default: return 'null';
                }
            };
            const port = createNativeCloudKitRecords(call, undefined, {
                baselineStore: { load: async () => state.stored, save: async (value) => { state.stored = value; } },
                onWriteCompared: (fields) => { lines.push(fields); },
                onBaselineTrimmed: (fields) => { lines.push(fields); },
            });
            const cycle = async (value: AppData) => { await port.read(); await port.write(value); };
            const saves = () => calls.flatMap((request) => request.op === 'saveRecords'
                ? [{ recordType: request.recordType, ids: (JSON.parse(request.recordsJSON) as { id: string }[]).map((row) => row.id) }] : []);
            return { remote, state, lines, calls, port, cycle, saves, call };
        };
        const library = (tasks: AppData['tasks'], settings: AppData['settings'] = { gtd: { autoArchiveDays: 7 } }): AppData => ({
            ...data(), tasks, sections: [], areas: [], people: [], settings,
        });

        it('makes no save or delete call on a second cycle of aligned data', async () => {
            const fake = server(), value = library([versioned('a'), { ...versioned('purged', 2), deletedAt: at, purgedAt: at }]);
            await fake.cycle(value);
            fake.calls.length = 0; fake.lines.length = 0;
            await fake.cycle(value);
            expect(fake.calls.every((request) => request.op === 'fetchAllRecords' || request.op === 'fetchChangedIDs' || request.op === 'fetchChanges')).toBe(true);
            expect(fake.lines).toEqual([expect.objectContaining({ outcome: 'skipped-unchanged', sentRows: '0', totalRows: '4' })]);
        });

        it('keeps the upload list of 13,000 records under 1 MiB and sends only the records it had to drop', async () => {
            const fake = server();
            const tasks = Array.from({ length: 13_000 }, (_, index) => ({
                ...versioned(`00000000-0000-4000-8000-${String(index).padStart(12, '0')}`),
                updatedAt: new Date(Date.UTC(2026, 0, 1) + index * 60_000).toISOString(),
            }));
            await fake.cycle(library(tasks));
            const stored = fake.state.stored ?? '';
            expect(new TextEncoder().encode(stored).length).toBeLessThan(1024 * 1024);
            const kept = Object.keys(JSON.parse(stored).entries.MindwtrTask).length;
            expect(kept).toBeGreaterThan(10_000);
            const trimmed = fake.lines.find((line) => 'baselineTrimmed' in line);
            expect(Number(trimmed?.baselineTrimmed)).toBe(13_000 - kept);
            fake.calls.length = 0; fake.lines.length = 0;
            await fake.cycle(library(tasks));
            const droppedByRead = Number(fake.lines.find((line) => 'baselineTrimmed' in line)?.baselineTrimmed);
            const resent = fake.saves().flatMap((save) => save.ids);
            expect(resent).toEqual(tasks.slice(0, droppedByRead).map((row) => row.id));
            expect(resent.length).toBeLessThan(1_500);
        });

        it('saves one row when one task of 2,400 changed', async () => {
            const fake = server(), tasks = Array.from({ length: 2_400 }, (_, index) => versioned(`task-${index}`));
            await fake.cycle(library(tasks));
            fake.calls.length = 0; fake.lines.length = 0;
            await fake.cycle(library(tasks.map((row, index) => (index === 7 ? versioned('task-7', 2) : row))));
            expect(fake.saves()).toEqual([{ recordType: 'MindwtrTask', ids: ['task-7'] }]);
            expect(fake.lines).toEqual([expect.objectContaining({ outcome: 'written', sentRows: '1', totalRows: '2402' })]);
        });

        it('uploads a first sync of 2,400 records in calls of at most 200 records, and resumes a throttled upload where it stopped', async () => {
            const fake = server(), tasks = Array.from({ length: 2_400 }, (_, index) => versioned(`task-${index}`));
            const clean = server();
            await clean.cycle(library(tasks));
            const firstSync = clean.saves().filter((save) => save.recordType === 'MindwtrTask');
            expect(firstSync).toHaveLength(12);
            expect(firstSync.every((save) => save.ids.length <= 200)).toBe(true);
            let taskCalls = 0;
            const original = fake.state;
            const failing = createNativeCloudKitRecords(async (request, signal) => {
                if (request.op === 'saveRecords' && request.recordType === 'MindwtrTask' && ++taskCalls === 3) {
                    throw Object.assign(new Error('CloudKit operation failed'), { retryAfterSeconds: 30 });
                }
                return fake.call(request, signal);
            }, undefined, { baselineStore: { load: async () => original.stored, save: async (value) => { original.stored = value; } } });
            await failing.read();
            await expect(failing.write(library(tasks))).rejects.toThrow('retryAfter=30');
            fake.calls.length = 0;
            await fake.cycle(library(tasks));
            const taskSaves = fake.saves().filter((save) => save.recordType === 'MindwtrTask');
            expect(taskSaves.every((save) => save.ids.length <= 200)).toBe(true);
            expect(taskSaves.flatMap((save) => save.ids)).toEqual(tasks.slice(400).map((row) => row.id));
            expect(taskSaves).toHaveLength(10);
        });

        it('sends the records of a conflicted type again on the next write', async () => {
            const fake = server(), value = library([versioned('a'), versioned('b')]);
            fake.state.conflicts = ['a'];
            await expect(fake.cycle(value)).rejects.toThrow('conflicted');
            fake.state.conflicts = [];
            fake.calls.length = 0;
            await fake.cycle(value);
            expect(fake.saves()).toEqual([{ recordType: 'MindwtrTask', ids: ['a'] },
                { recordType: 'MindwtrProject', ids: ['project'] }, { recordType: 'MindwtrSettings', ids: ['settings'] }]);
        });

        it('carries the iCloud retry interval into the error message the sync cooldown reads', async () => {
            const fake = server();
            fake.state.failSaveFor = 'MindwtrTask';
            const failure = await fake.port.write(library([versioned('a')])).then(() => null, (error: unknown) => error);
            expect(failure).toBeInstanceOf(Error);
            expect((failure as Error).message).toBe('CloudKit operation failed [retryAfter=78]');
            expect(parseCloudKitRetryAfterMs(failure)).toBe(78_000);
        });

        it('keeps a failed type and the types after it for the next write', async () => {
            const fake = server(), value = library([versioned('a')]);
            fake.state.failSaveFor = 'MindwtrProject';
            await expect(fake.cycle(value)).rejects.toThrow('CloudKit operation failed');
            fake.state.failSaveFor = null;
            fake.calls.length = 0;
            await fake.cycle(value);
            expect(fake.saves()).toEqual([{ recordType: 'MindwtrProject', ids: ['project'] }, { recordType: 'MindwtrSettings', ids: ['settings'] }]);
        });

        it('sends a record again when the read shows another version on the server, and keeps identical rewrites', async () => {
            const fake = server(), value = library([versioned('a', 3), versioned('b', 3)]);
            await fake.cycle(value);
            fake.remote.MindwtrTask = fake.remote.MindwtrTask.map((row) => (row.id === 'a' ? { ...row, rev: 2, revBy: 'desktop' } : row));
            fake.remote.MindwtrSettings = fake.remote.MindwtrSettings.map((row) => ({ ...row, updatedAt: '2026-12-31T00:00:00.000Z' }));
            fake.calls.length = 0;
            await fake.cycle(value);
            expect(fake.saves()).toEqual([{ recordType: 'MindwtrTask', ids: ['a'] }]);
        });

        it('saves the settings record only when its payload changed', async () => {
            const fake = server();
            await fake.cycle(library([versioned('a')]));
            fake.calls.length = 0;
            await fake.cycle(library([versioned('a')]));
            expect(fake.saves()).toEqual([]);
            await fake.cycle(library([versioned('a')], { gtd: { autoArchiveDays: 3 } }));
            expect(fake.saves()).toEqual([{ recordType: 'MindwtrSettings', ids: ['settings'] }]);
        });

        it('deletes an expired purged record once', async () => {
            const expiredAt = '2026-08-01T00:00:00.000Z';
            const fake = server(), value = library([versioned('a'), { ...versioned('purged', 2), deletedAt: expiredAt, purgedAt: expiredAt }]);
            await fake.cycle(value);
            expect(fake.calls).toContainEqual({ op: 'deleteRecords', recordType: 'MindwtrTask', recordIDs: ['purged'] });
            fake.calls.length = 0;
            await fake.cycle(value);
            expect(fake.calls.some((request) => request.op === 'deleteRecords' || request.op === 'saveRecords')).toBe(false);
        });

        it('forgets the baseline instead of keeping an older one when the device store refuses a save', async () => {
            const stored: { value: string | null } = { value: null };
            let refuse = false;
            const calls: NativeCloudKitRequest[] = [];
            const port = createNativeCloudKitRecords(async (request) => {
                calls.push(request);
                return request.op === 'saveRecords' ? '[]' : request.op === 'fetchAllRecords' ? '[]' : 'null';
            }, undefined, { baselineStore: {
                load: async () => stored.value,
                save: async (value) => { if (refuse && value.length > 40) throw new Error('Device settings input is invalid'); stored.value = value; },
            } });
            await port.write(library([versioned('a')]));
            refuse = true;
            await port.write(library([versioned('a', 2)]));
            refuse = false;
            calls.length = 0;
            await port.write(library([versioned('a', 2)]));
            expect(calls.filter((request) => request.op === 'saveRecords').map((request) => request.op === 'saveRecords' && request.recordType))
                .toEqual(['MindwtrTask', 'MindwtrProject', 'MindwtrSettings']);
        });

        it('sends every record after a read finds the zone empty', async () => {
            const fake = server(), value = library([versioned('a')]);
            await fake.cycle(value);
            for (const recordType of Object.keys(fake.remote)) fake.remote[recordType] = [];
            fake.calls.length = 0;
            await fake.cycle(value);
            expect(fake.saves().map((save) => save.recordType)).toEqual(['MindwtrTask', 'MindwtrProject', 'MindwtrSettings']);
        });
    });

    describe('reads only what changed since the last committed read position (#1667)', () => {
        const versioned = (id: string, rev = 1) => ({ ...task(id), rev, revBy: 'phone', updatedAt: `2026-11-${String(rev).padStart(2, '0')}T12:00:00.000Z` });
        const library = (tasks: AppData['tasks']): AppData => ({
            ...data(), tasks, sections: [], areas: [], people: [], settings: { gtd: { autoArchiveDays: 7 } },
        });
        const server = () => {
            const remote: Record<string, Record<string, unknown>[]> = {};
            const log: { serial: number; recordType: string; id: string; deleted: boolean }[] = [];
            const state = { serial: 0, expired: false, zoneGone: false, failDeletes: false, failStartingPosition: false, baseline: null as string | null, position: null as string | null };
            const calls: NativeCloudKitRequest[] = [];
            const reads: Record<string, string>[] = [];
            const change = (recordType: string, id: string, deleted: boolean) => { state.serial += 1; log.push({ serial: state.serial, recordType, id, deleted }); };
            const peerSave = (recordType: string, row: Record<string, unknown>) => {
                remote[recordType] = [...(remote[recordType] ?? []).filter((item) => item.id !== row.id), row];
                change(recordType, String(row.id), false);
            };
            const call: NativeCloudKitCall = async (request) => {
                calls.push(request);
                switch (request.op) {
                case 'fetchAllRecords': return JSON.stringify(remote[request.recordType] ?? []);
                case 'fetchChanges': case 'fetchChangedIDs': {
                    if (state.zoneGone) throw Object.assign(new Error('The CloudKit zone is unavailable.'), { code: 'ERR_CLOUDKIT_ZONE_GONE' });
                    if (request.changeToken !== null && state.expired) {
                        return JSON.stringify({ tokenExpired: true, changeToken: null, records: {}, deletedIDs: {} });
                    }
                    const since = request.changeToken === null ? 0 : Number(atob(request.changeToken));
                    const records: Record<string, Record<string, unknown>[]> = {};
                    const deletedIDs: Record<string, string[]> = {};
                    const latest = new Map(log.filter((entry) => entry.serial > since).map((entry) => [`${entry.recordType}/${entry.id}`, entry]));
                    for (const entry of latest.values()) {
                        const row = (remote[entry.recordType] ?? []).find((item) => item.id === entry.id);
                        if (entry.deleted || !row) (deletedIDs[entry.recordType] ??= []).push(entry.id);
                        else (records[entry.recordType] ??= []).push(request.op === 'fetchChangedIDs' ? { id: row.id } : row);
                    }
                    if (request.changeToken === null && state.failStartingPosition) throw new Error('CloudKit operation failed');
                    return JSON.stringify({ tokenExpired: false, changeToken: btoa(String(state.serial)), records, deletedIDs });
                }
                case 'saveRecords': {
                    if (state.zoneGone) throw Object.assign(new Error('The CloudKit zone is unavailable.'), { code: 'ERR_CLOUDKIT_ZONE_GONE' });
                    for (const row of JSON.parse(request.recordsJSON) as Record<string, unknown>[]) peerSave(request.recordType, row);
                    return '[]';
                }
                case 'deleteRecords':
                    if (state.failDeletes) throw Object.assign(new Error('CloudKit operation failed'), { code: 'ERR_CLOUDKIT_TRANSIENT', retryAfterSeconds: 78 });
                    remote[request.recordType] = (remote[request.recordType] ?? []).filter((row) => !request.recordIDs.includes(String(row.id)));
                    for (const id of request.recordIDs) change(request.recordType, id, true);
                    return 'null';
                case 'ensureZone':
                    state.zoneGone = false;
                    return 'null';
                default: return 'null';
                }
            };
            const port = createNativeCloudKitRecords(call, undefined, {
                baselineStore: { load: async () => state.baseline, save: async (value) => { state.baseline = value; } },
                readPositionStore: {
                    load: async () => state.position,
                    save: async (value) => { state.position = value; },
                    clear: async () => { state.position = null; },
                },
                onReadChecked: (fields) => { reads.push(fields); },
            });
            const cycle = async (value: AppData, commit = true) => {
                const read = await port.read();
                await port.write(value);
                if (commit) await port.commitReadPosition();
                return read;
            };
            const ops = () => calls.map((request) => request.op);
            const saves = () => calls.flatMap((request) => request.op === 'saveRecords' ? [request.recordType] : []);
            const reset = () => { calls.length = 0; reads.length = 0; };
            return { remote, state, calls, reads, port, cycle, ops, saves, reset, peerSave };
        };

        it('finishes a sync and moves its read position when the changed records are larger than one reply can carry', async () => {
            const fake = server(), filler = 'x'.repeat(3_000);
            await fake.cycle(library([versioned('a')]));
            for (let index = 0; index < 3_000; index += 1) {
                fake.peerSave('MindwtrTask', { ...versioned(`peer-task-${index}`, 2), description: filler });
                fake.peerSave('MindwtrProject', { ...versioned(`peer-project-${index}`, 2), status: 'active', color: '#94a3b8', order: index, tagIds: [], supportNotes: filler });
            }
            fake.reset();
            const read = await fake.port.read();
            expect(read?.tasks).toHaveLength(3_001);
            await fake.port.commitReadPosition();
            expect(fake.state.position).toBe(btoa(String(fake.state.serial)));
            expect(fake.reads).toEqual([{ outcome: 'changed' }]);
        });

        it('logs that it has no read position when the first position check fails', async () => {
            const fake = server();
            fake.state.failStartingPosition = true;
            await fake.cycle(library([versioned('a')]));
            expect(fake.reads).toEqual([{ outcome: 'first-read', readPosition: 'unavailable' }]);
            expect(fake.state.position).toBeNull();
        });

        it('makes one change check and no full read on an idle cycle', async () => {
            const fake = server(), value = library([versioned('a')]);
            await fake.cycle(value);
            fake.reset();
            expect(await fake.cycle(value)).toBeNull();
            expect(fake.ops()).toEqual(['fetchChangedIDs']);
            expect(fake.reads).toEqual([{ outcome: 'unchanged' }]);
        });

        it('does not read its own upload back in full on the next cycle', async () => {
            const fake = server();
            await fake.cycle(library([versioned('a')]));
            await fake.cycle(library([versioned('a', 2)]));
            fake.reset();
            expect(await fake.cycle(library([versioned('a', 2)]))).toBeNull();
            expect(fake.ops()).toEqual(['fetchChangedIDs']);
        });

        it('reads everything once when another device changed a record, and sends nothing back', async () => {
            const fake = server();
            await fake.cycle(library([versioned('a')]));
            fake.peerSave('MindwtrTask', versioned('b', 3));
            fake.reset();
            const read = await fake.cycle(library([versioned('a'), versioned('b', 3)]));
            expect(read?.tasks.map((row) => row.id).sort()).toEqual(['a', 'b']);
            expect(fake.ops().filter((op) => op === 'fetchAllRecords')).toHaveLength(6);
            expect(fake.saves()).toEqual([]);
            expect(fake.reads).toEqual([{ outcome: 'changed' }]);
        });

        it('keeps the read position until the cycle commits it', async () => {
            const fake = server();
            await fake.cycle(library([versioned('a')]));
            fake.peerSave('MindwtrTask', versioned('b', 3));
            await fake.cycle(library([versioned('a'), versioned('b', 3)]), false);
            fake.reset();
            await fake.port.read();
            expect(fake.ops().filter((op) => op === 'fetchAllRecords')).toHaveLength(6);
        });

        it('deletes an expired purged record again on the next write when the delete failed', async () => {
            const fake = server(), value = library([versioned('a'), { ...versioned('gone'), purgedAt: '2026-08-01T00:00:00.000Z' }]);
            await fake.cycle(library([versioned('a'), versioned('gone')]));
            fake.state.failDeletes = true;
            await expect(fake.cycle(value)).rejects.toThrow('retryAfter=78');
            expect(JSON.parse(fake.state.baseline ?? '{}').entries.MindwtrTask.gone).not.toBe('deleted');
            fake.state.failDeletes = false;
            fake.reset();
            await fake.cycle(value);
            expect(fake.calls.flatMap((request) => request.op === 'deleteRecords' ? [request.recordIDs] : [])).toEqual([['gone']]);
        });

        it('keeps what it sent and learns the server again from a full read after the read position expires', async () => {
            const fake = server(), value = library([versioned('a'), { ...versioned('gone'), purgedAt: '2026-12-01T00:00:00.000Z' }]);
            await fake.cycle(value);
            const position = fake.state.position;
            fake.state.expired = true;
            fake.reset();
            await fake.port.read();
            fake.state.expired = false;
            await fake.port.write(value);
            expect(fake.calls[0]).toEqual({ op: 'fetchChangedIDs', changeToken: position });
            expect(fake.calls[1]).toEqual({ op: 'fetchChangedIDs', changeToken: null });
            expect(fake.ops().filter((op) => op === 'fetchAllRecords')).toHaveLength(6);
            expect(fake.saves()).toEqual([]);
            expect(fake.ops()).not.toContain('deleteRecords');
            expect(fake.reads).toEqual([{ outcome: 'token-expired' }]);
        });

        it('recreates a deleted zone and sends every record again', async () => {
            const fake = server(), value = library([versioned('a')]);
            await fake.cycle(value);
            for (const recordType of Object.keys(fake.remote)) fake.remote[recordType] = [];
            fake.state.zoneGone = true;
            fake.reset();
            expect((await fake.port.read())?.tasks).toEqual([]);
            fake.state.zoneGone = false;
            await fake.port.write(value);
            expect(fake.ops()).toContain('ensureZone');
            expect(fake.saves()).toEqual(['MindwtrTask', 'MindwtrProject', 'MindwtrSettings']);
            expect(fake.reads).toEqual([{ outcome: 'zone-gone' }]);
        });

        it('sends an unchanged task again when its read position expired after another device removed the record', async () => {
            const fake = server(), value = library([versioned('a'), versioned('b')]);
            await fake.cycle(value);
            fake.remote.MindwtrTask = (fake.remote.MindwtrTask ?? []).filter((row) => row.id !== 'b');
            fake.state.serial += 1;
            await fake.cycle(value);
            expect(fake.remote.MindwtrTask?.map((row) => row.id)).toEqual(['a']);
            fake.state.expired = true;
            fake.reset();
            await fake.port.read();
            fake.state.expired = false;
            await fake.port.write(value);
            expect(fake.reads).toEqual([{ outcome: 'token-expired' }]);
            expect(fake.remote.MindwtrTask?.map((row) => row.id).sort()).toEqual(['a', 'b']);
        });

        it('fails a save that finds its zone deleted, then recreates the zone and sends every record on the next sync', async () => {
            const fake = server(), value = library([versioned('a')]);
            await fake.cycle(value);
            expect(await fake.port.read()).toBeNull();
            for (const recordType of Object.keys(fake.remote)) fake.remote[recordType] = [];
            fake.state.zoneGone = true;
            await expect(fake.port.write(library([versioned('a', 2)]))).rejects.toMatchObject({ code: 'ERR_CLOUDKIT_ZONE_GONE' });
            fake.peerSave('MindwtrSettings', { id: 'settings', payload: { gtd: { autoArchiveDays: 7 } }, updatedAt: '2026-10-30T12:00:00.000Z' });
            fake.reset();
            await fake.cycle(library([versioned('a', 2)]));
            expect(fake.reads).toEqual([{ outcome: 'zone-gone' }]);
            expect(fake.saves()).toEqual(expect.arrayContaining(['MindwtrTask', 'MindwtrProject']));
        });

        it('sends every record again after its zone was deleted, even when another device already wrote into the new zone', async () => {
            const fake = server(), value = library([versioned('a'), versioned('b')]);
            await fake.cycle(value);
            for (const recordType of Object.keys(fake.remote)) fake.remote[recordType] = [];
            fake.state.zoneGone = true;
            fake.peerSave('MindwtrSettings', { id: 'settings', payload: { gtd: { autoArchiveDays: 7 } }, updatedAt: '2026-10-30T12:00:00.000Z' });
            fake.peerSave('MindwtrTask', versioned('b'));
            fake.reset();
            await fake.cycle(value);
            expect(fake.reads).toEqual([{ outcome: 'zone-gone' }]);
            expect(fake.calls.flatMap((request) => request.op === 'saveRecords' ? (JSON.parse(request.recordsJSON) as { id: string }[]).map((row) => `${request.recordType}/${row.id}`) : []))
                .toEqual(expect.arrayContaining(['MindwtrTask/a', 'MindwtrProject/project']));
            expect(fake.remote.MindwtrTask?.map((row) => row.id).sort()).toEqual(['a', 'b']);
        });

        it('checks for changes before its first full read so nothing between them is missed', async () => {
            const fake = server();
            await fake.cycle(library([versioned('a')]));
            expect(fake.calls.slice(0, 2).map((request) => request.op)).toEqual(['fetchChangedIDs', 'fetchAllRecords']);
            expect(fake.calls[0]).toEqual({ op: 'fetchChangedIDs', changeToken: null });
        });

        describe('turning iCloud on', () => {
            const probe = { activationProbe: true };
            const probeCycle = async (fake: ReturnType<typeof server>, value: AppData) => {
                const read = await fake.port.read(probe);
                await fake.port.write(value, probe);
                return read;
            };
            const fullReads = (fake: ReturnType<typeof server>) => fake.ops().filter((op) => op === 'fetchAllRecords').length;

            it('downloads everything once: the sync after a kept probe uses the probe read and saves its position', async () => {
                const fake = server();
                fake.peerSave('MindwtrTask', versioned('peer'));
                const merged = library([versioned('a'), versioned('peer')]);
                expect((await probeCycle(fake, merged))?.tasks.map((row) => row.id)).toEqual(['peer']);
                expect(fake.state.position).toBeNull();
                fake.reset();

                const read = await fake.cycle(merged, false);

                expect(read?.tasks.map((row) => row.id).sort()).toEqual(['a', 'peer']);
                expect(fullReads(fake)).toBe(0);
                expect(fake.saves()).toEqual([]);
                expect(fake.reads).toEqual([{ outcome: 'probe-kept' }]);
                expect(fake.state.position).toBeNull();
                await fake.port.commitReadPosition();
                expect(fake.state.position).toBe(btoa(String(fake.state.serial)));
            });

            it('uses the probe read when the probe had nothing to send', async () => {
                const fake = server();
                const value = library([versioned('peer')]);
                await fake.cycle(value, false);
                fake.state.position = null;
                fake.reset();
                await probeCycle(fake, value);
                expect(fake.saves()).toEqual([]);
                fake.reset();

                expect((await fake.cycle(value))?.tasks.map((row) => row.id)).toEqual(['peer']);
                expect(fullReads(fake)).toBe(0);
                expect(fake.reads).toEqual([{ outcome: 'probe-kept' }]);
            });

            it('reads everything again when another device changed iCloud after the probe', async () => {
                const fake = server();
                fake.peerSave('MindwtrTask', versioned('peer'));
                await probeCycle(fake, library([versioned('a'), versioned('peer')]));
                fake.peerSave('MindwtrTask', versioned('b', 2));
                fake.reset();

                const read = await fake.cycle(library([versioned('a'), versioned('peer'), versioned('b', 2)]));

                expect(read?.tasks.map((row) => row.id).sort()).toEqual(['a', 'b', 'peer']);
                expect(fullReads(fake)).toBe(6);
                expect(fake.reads).toEqual([{ outcome: 'first-read' }]);
            });

            it('reads everything again after a probe whose upload failed', async () => {
                const fake = server();
                fake.peerSave('MindwtrTask', versioned('peer'));
                await fake.port.read(probe);
                fake.state.zoneGone = true;
                await expect(fake.port.write(library([versioned('a'), versioned('peer')]), probe)).rejects.toThrow();
                fake.state.zoneGone = false;
                fake.reset();

                await fake.cycle(library([versioned('a'), versioned('peer')]));

                expect(fullReads(fake)).toBe(6);
                expect(fake.reads).toEqual([{ outcome: 'first-read' }]);
            });

            it('never saves the read position of a dropped probe', async () => {
                const fake = server();
                fake.peerSave('MindwtrTask', versioned('peer'));
                await probeCycle(fake, library([versioned('a'), versioned('peer')]));
                await fake.port.commitReadPosition();

                expect(fake.state.position).toBeNull();
            });

            it('uses a probe read once', async () => {
                const fake = server();
                fake.peerSave('MindwtrTask', versioned('peer'));
                const merged = library([versioned('a'), versioned('peer')]);
                await probeCycle(fake, merged);
                await fake.port.read();
                fake.reset();

                await fake.port.read();

                expect(fullReads(fake)).toBe(6);
            });
        });
    });

    describe('a task purged by RN 1.3.8 on the same iCloud zone', () => {
        type Row = Record<string, unknown> & { id: string };
        const nowIso = '2026-12-12T12:17:00.000Z';
        const purgedAt = '2026-12-12T12:17:20.000Z';
        const row = (id: string, rev = 1) => ({ ...task(id), rev, revBy: 'phone', updatedAt: `2026-11-${String(rev).padStart(2, '0')}T12:00:00.000Z` });
        const library = (tasks: AppData['tasks']): AppData => ({
            ...data(), tasks, sections: [], areas: [], people: [], settings: { gtd: { autoArchiveDays: 7 } },
        });
        const stable = (value: unknown): string => JSON.stringify(value, (_, item) => (
            item && typeof item === 'object' && !Array.isArray(item)
                ? Object.fromEntries(Object.keys(item).sort()
                    .filter((field) => ![null, undefined, false, 0].includes(item[field]) && !(Array.isArray(item[field]) && item[field].length === 0))
                    .map((field) => [field, item[field]]))
                : item
        ));
        const parse = (value: unknown, source: 'local' | 'remote'): AppData => {
            const parsed = parseSyncDocument(value, source);
            if (!parsed.ok) throw new Error('fixture document did not parse');
            return parsed.data;
        };
        const pruned = (value: AppData) => purgeExpiredTombstones(value, new Date().toISOString()).data;
        const merged = (local: AppData, remote: AppData) => parse(pruned(mergeAppData(local, remote, { nowIso: new Date().toISOString() })), 'local');
        const differs = (remote: AppData, local: AppData) => !areRemoteSyncDocumentsEqual(toRemoteSyncDocument(pruned(remote)), toRemoteSyncDocument(local));
        const hooks = { insideNativeWrite: async () => {} };
        beforeEach(() => { setSystemTime(new Date(nowIso)); });
        afterEach(() => { setSystemTime(); hooks.insideNativeWrite = async () => {}; });
        const zone = () => {
            const remote: Record<string, Map<string, Row>> = {};
            const log: { serial: number; recordType: string; id: string; deleted: boolean }[] = [];
            const pending = { native: false, rn: false };
            const ops: string[] = [];
            const changed = (by: 'native' | 'rn', recordType: string, id: string, deleted: boolean) => {
                log.push({ serial: log.length + 1, recordType, id, deleted });
                ops.push(`${by} ${deleted ? 'delete' : 'save'} ${id}`);
                pending[by === 'native' ? 'rn' : 'native'] = true;
            };
            const table = (recordType: string) => (remote[recordType] ??= new Map());
            const changesSince = (token: string | null, idsOnly: boolean) => {
                const since = token === null ? 0 : Number(token);
                const records: Record<string, Row[]> = {}, deletedIDs: Record<string, string[]> = {};
                const latest = new Map(log.filter((entry) => entry.serial > since).map((entry) => [`${entry.recordType}/${entry.id}`, entry]));
                for (const entry of latest.values()) {
                    const stored = table(entry.recordType).get(entry.id);
                    if (entry.deleted || !stored) (deletedIDs[entry.recordType] ??= []).push(entry.id);
                    else (records[entry.recordType] ??= []).push(idsOnly ? { id: stored.id } : stored);
                }
                return { tokenExpired: false, changeToken: String(log.length), records, deletedIDs };
            };
            const save = (by: 'native' | 'rn', recordType: string, rows: Row[]) => {
                for (const item of rows) {
                    const stored = table(recordType).get(item.id);
                    if (stored && stable(stored) === stable(item)) continue;
                    table(recordType).set(item.id, item);
                    changed(by, recordType, item.id, false);
                }
            };
            const remove = (by: 'native' | 'rn', recordType: string, ids: string[]) => {
                for (const id of ids) if (table(recordType).delete(id)) changed(by, recordType, id, true);
            };
            const fullDocument = (): Record<string, unknown> => {
                const rows = (recordType: string) => [...table(recordType).values()];
                const settings = rows('MindwtrSettings')[0];
                return {
                    tasks: rows('MindwtrTask'), projects: rows('MindwtrProject'), sections: rows('MindwtrSection'),
                    areas: rows('MindwtrArea'), people: rows('MindwtrPerson'), settings: settings ? settings.payload : {},
                };
            };
            return { table, pending, ops, changesSince, save, remove, fullDocument };
        };
        const nativeClient = (server: ReturnType<typeof zone>, initial: AppData) => {
            const stores = { baseline: null as string | null, position: null as string | null };
            const call: NativeCloudKitCall = async (request) => {
                switch (request.op) {
                case 'fetchAllRecords': return JSON.stringify([...server.table(request.recordType).values()]);
                case 'fetchChanges': case 'fetchChangedIDs': return JSON.stringify(server.changesSince(request.changeToken, request.op === 'fetchChangedIDs'));
                case 'saveRecords': server.save('native', request.recordType, JSON.parse(request.recordsJSON)); await hooks.insideNativeWrite(); return '[]';
                case 'deleteRecords': server.remove('native', request.recordType, request.recordIDs); return 'null';
                default: return 'null';
                }
            };
            const compared: CloudKitWriteComparedFields[] = [];
            const port = createNativeCloudKitRecords(call, undefined, {
                baselineStore: { load: async () => stores.baseline, save: async (value) => { stores.baseline = value; } },
                readPositionStore: {
                    load: async () => stores.position,
                    save: async (value) => { stores.position = value; },
                    clear: async () => { stores.position = null; },
                },
                onWriteCompared: (fields) => { compared.push(fields); },
            });
            const state = { local: initial, remote: library([]) };
            const cycle = async () => {
                state.local = pruned(state.local);
                const remote = await port.read();
                if (remote) {
                    state.remote = remote;
                    state.local = merged(state.local, remote);
                }
                if (differs(state.remote, state.local)) {
                    await port.write(state.local);
                    state.remote = state.local;
                }
                await port.commitReadPosition();
            };
            return { state, cycle: async (_localEdit?: boolean) => cycle(), compared };
        };
        const rn138Client = (server: ReturnType<typeof zone>, initial: AppData, betweenSaveAndDelete: () => Promise<void>, by: 'native' | 'rn' = 'rn') => {
            const state = { local: initial, token: null as string | null };
            const fullFetch = () => parse(server.fullDocument(), 'remote');
            const write = async (value: AppData) => {
                const sent = toRemoteSyncDocument(value);
                for (const [surface, recordType] of [['tasks', 'MindwtrTask'], ['projects', 'MindwtrProject'], ['sections', 'MindwtrSection'], ['areas', 'MindwtrArea'], ['people', 'MindwtrPerson']] as const) {
                    const rows = (sent[surface] ?? []) as unknown as Row[];
                    if (rows.length > 0) server.save(by, recordType, rows);
                }
                if (Object.keys(sent.settings).length > 0) server.save(by, 'MindwtrSettings', [{ id: 'settings', payload: sent.settings, updatedAt: nowIso }]);
                await betweenSaveAndDelete();
                server.remove(by, 'MindwtrTask', sent.tasks.filter((item) => item.purgedAt).map((item) => item.id));
                server.remove(by, 'MindwtrProject', sent.projects.filter((item) => item.purgedAt).map((item) => item.id));
                state.token = server.changesSince(state.token, true).changeToken;
            };
            const cycle = async (localEdit = false) => {
                let remote: AppData | null = null;
                if (state.token === null) {
                    remote = fullFetch();
                    state.token = server.changesSince(null, true).changeToken;
                } else {
                    const changes = server.changesSince(state.token, false);
                    state.token = changes.changeToken;
                    const hasChanges = Object.values(changes.records).some((rows) => rows.length > 0)
                        || Object.values(changes.deletedIDs).some((ids) => ids.length > 0);
                    if (hasChanges || localEdit) remote = fullFetch();
                }
                if (!remote) return;
                state.local = merged(state.local, remote);
                if (differs(remote, state.local)) await write(state.local);
            };
            return { state, cycle };
        };
        const pair = async (nativeRules: 'current' | 'rn-1.3.8' = 'current', nativeReadsInsideRnWrite = true) => {
            const server = zone();
            const start = merged(library([row('a'), row('doomed')]), library([]));
            const native = nativeRules === 'current'
                ? nativeClient(server, start)
                : { ...rn138Client(server, start, async () => {}, 'native'), compared: [] as CloudKitWriteComparedFields[] };
            const rn = rn138Client(server, start, async () => {
                if (!server.pending.native || !nativeReadsInsideRnWrite) return;
                server.pending.native = false;
                await native.cycle();
            });
            await native.cycle(true);
            server.pending.rn = false;
            await rn.cycle();
            server.pending.native = false;
            server.ops.length = 0;
            native.compared.length = 0;
            const settle = async (maxRounds: number) => {
                let rounds = 0;
                while ((server.pending.native || server.pending.rn) && rounds < maxRounds) {
                    rounds += 1;
                    if (server.pending.native) { server.pending.native = false; await native.cycle(); }
                    if (server.pending.rn) { server.pending.rn = false; await rn.cycle(); }
                }
                return rounds;
            };
            return { server, native, rn, settle };
        };

        const purgeDoomed = (value: AppData): AppData => ({ ...value, tasks: value.tasks.map((item) => (
            item.id === 'doomed' ? { ...item, rev: 2, deletedAt: purgedAt, purgedAt, updatedAt: purgedAt } : item
        )) });

        it('keeps saving and deleting the record when native follows the 1.3.8 write rules, as it did before #1667', async () => {
            const { server, rn, settle } = await pair('rn-1.3.8');
            rn.state.local = purgeDoomed(rn.state.local);
            await rn.cycle(true);
            expect(await settle(6)).toBe(6);
            expect(server.ops.filter((op) => op === 'native save doomed').length).toBeGreaterThanOrEqual(5);
            expect(server.pending.native || server.pending.rn).toBe(true);
        });

        it.each([
            ['after native write', 'inside RN write', false, true],
            ['after native write', 'after RN write', false, false],
            ['inside native write', 'inside RN write', true, true],
            ['inside native write', 'after RN write', true, false],
        ] as const)('removes a task native purged from RN 1.3.8 too and goes quiet (RN reads %s, native reads %s)', async (_rnOrder, _nativeOrder, rnReadsInsideNativeWrite, nativeReadsInsideRnWrite) => {
            const { server, native, rn, settle } = await pair('current', nativeReadsInsideRnWrite);
            if (rnReadsInsideNativeWrite) {
                hooks.insideNativeWrite = async () => {
                    if (!server.pending.rn) return;
                    server.pending.rn = false;
                    await rn.cycle();
                };
            }
            native.state.local = purgeDoomed(native.state.local);
            await native.cycle();
            hooks.insideNativeWrite = async () => {};
            const rounds = await settle(10);
            expect(rounds).toBeLessThanOrEqual(3);
            expect(server.pending).toEqual({ native: false, rn: false });
            expect(server.ops.filter((op) => op === 'native save doomed')).toHaveLength(1);
            expect(server.ops).not.toContain('native delete doomed');
            expect(rn.state.local.tasks.find((item) => item.id === 'doomed')?.purgedAt).toBe(purgedAt);
            expect(native.state.local.tasks.find((item) => item.id === 'doomed')?.purgedAt).toBe(purgedAt);
            rn.state.local = { ...rn.state.local, tasks: rn.state.local.tasks.map((item) => (item.id === 'a' ? { ...item, rev: 5, updatedAt: nowIso } : item)) };
            await rn.cycle(true);
            expect(await settle(10)).toBeLessThanOrEqual(3);
            expect(server.pending).toEqual({ native: false, rn: false });
            expect(server.ops).not.toContain('native delete doomed');
            expect(server.ops.filter((op) => op === 'native save doomed').length).toBeLessThanOrEqual(2);
            expect(server.ops).toContain('rn delete doomed');
            expect(server.table('MindwtrTask').has('doomed')).toBe(false);
            expect(rn.state.local.tasks.filter((item) => !item.deletedAt).map((item) => item.id)).toEqual(['a']);
            expect(native.state.local.tasks.filter((item) => !item.deletedAt).map((item) => item.id)).toEqual(['a']);
        });

        it('deletes a purged record from iCloud once, on the first upload after its tombstone expires here', async () => {
            const server = zone();
            const native = nativeClient(server, merged(library([row('a'), row('doomed')]), library([])));
            await native.cycle();
            native.state.local = purgeDoomed(native.state.local);
            await native.cycle();
            expect(server.ops.filter((op) => op.endsWith('doomed'))).toEqual(['native save doomed', 'native save doomed']);
            expect(server.table('MindwtrTask').get('doomed')?.purgedAt).toBe(purgedAt);
            const edit = (rev: number) => {
                native.state.local = { ...native.state.local, tasks: native.state.local.tasks.map((item) => (
                    item.id === 'a' ? { ...item, rev, updatedAt: new Date().toISOString() } : item
                )) };
            };
            setSystemTime(new Date(Date.parse(purgedAt) + 89 * 86_400_000));
            edit(2);
            await native.cycle();
            expect(server.ops).not.toContain('native delete doomed');
            setSystemTime(new Date(Date.parse(purgedAt) + 91 * 86_400_000));
            edit(3);
            await native.cycle();
            edit(4);
            await native.cycle();
            expect(server.ops.filter((op) => op === 'native delete doomed')).toHaveLength(1);
            expect(server.table('MindwtrTask').has('doomed')).toBe(false);
            expect(native.state.local.tasks.map((item) => item.id)).toEqual(['a']);
        });

        it('lets native read the purge without saving or deleting the record again, so both apps go quiet', async () => {
            const { server, native, rn, settle } = await pair();
            rn.state.local = purgeDoomed(rn.state.local);
            await rn.cycle(true);
            const rounds = await settle(10);
            expect(server.ops.filter((op) => op.endsWith('doomed'))).toEqual(['rn save doomed', 'rn delete doomed']);
            expect(server.ops.filter((op) => op.startsWith('native'))).toEqual([]);
            expect(native.compared.map((fields) => fields.outcome)).not.toContain('written');
            expect(native.compared.at(-1)).toMatchObject({ outcome: 'skipped-unchanged', sentRows: '0', deletedRows: '0', purgedGoneRows: '1' });
            expect(rounds).toBeLessThanOrEqual(1);
            expect(server.pending).toEqual({ native: false, rn: false });
            expect(native.state.local.tasks.find((item) => item.id === 'doomed')?.purgedAt).toBe(purgedAt);
            expect(server.table('MindwtrTask').has('doomed')).toBe(false);
        });

        it('keeps the task here and sends nothing when native reads only after RN 1.3.8 saved and deleted its purge', async () => {
            const { server, native, rn, settle } = await pair('current', false);
            rn.state.local = purgeDoomed(rn.state.local);
            await rn.cycle(true);
            const rounds = await settle(10);
            expect(server.ops.filter((op) => op.startsWith('native'))).toEqual([]);
            expect(native.compared.map((fields) => fields.outcome)).not.toContain('written');
            expect(native.compared.at(-1)).toMatchObject({ outcome: 'skipped-unchanged', sentRows: '0', vanishedLiveRows: '1' });
            expect(rounds).toBeLessThanOrEqual(1);
            expect(server.pending).toEqual({ native: false, rn: false });
            expect(native.state.local.tasks.find((item) => item.id === 'doomed')?.deletedAt).toBeUndefined();
            expect(server.table('MindwtrTask').has('doomed')).toBe(false);
            native.state.local = { ...native.state.local, tasks: native.state.local.tasks.map((item) => (
                item.id === 'a' ? { ...item, rev: 5, updatedAt: nowIso } : item
            )) };
            await native.cycle();
            expect(await settle(10)).toBeLessThanOrEqual(2);
            expect(server.ops.filter((op) => op.startsWith('native'))).toEqual(['native save a']);
            expect(server.pending).toEqual({ native: false, rn: false });
            native.state.local = { ...native.state.local, tasks: native.state.local.tasks.map((item) => (
                item.id === 'doomed' ? { ...item, title: 'Edited here', rev: 6, updatedAt: '2026-12-12T12:16:00.000Z' } : item
            )) };
            await native.cycle();
            expect(await settle(10)).toBeLessThanOrEqual(3);
            expect(server.ops.filter((op) => op === 'native save doomed')).toHaveLength(1);
            expect(native.state.local.tasks.find((item) => item.id === 'doomed')?.title).toBe('Edited here');
            expect(server.pending).toEqual({ native: false, rn: false });
        });
    });

    it('rejects an aborted result before any later read, save, delete, or setup call', async () => {
        for (const operation of ['read', 'write', 'ensureReady'] as const) {
            const controller = new AbortController(), reason = new Error('Retired during native call');
            const { port, calls, signals } = fixture({}, async (request, signal) => {
                expect(signal).toBe(controller.signal); controller.abort(reason);
                return request.op === 'accountStatus' ? 'available' : [];
            });
            const promise = operation === 'write' ? port.write(data(), { signal: controller.signal }) : port[operation]({ signal: controller.signal });
            await expect(promise).rejects.toBe(reason); expect(calls).toHaveLength(1);
            expect(signals).toEqual([controller.signal]);
        }
    });
});
