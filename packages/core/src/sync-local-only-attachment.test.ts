import { describe, expect, it } from 'vitest';
import type { AppData, Attachment, Task } from './types';
import { mergeAppData } from './sync';
import { normalizeAppData } from './sync-normalization';
import { areSyncPayloadsEqual, sanitizeAppDataForRemote } from './sync-helpers';

const T0 = '2026-07-01T00:00:00.000Z';
const T1 = '2026-07-02T00:00:00.000Z';
const localOnly: Attachment = { id: 'x', kind: 'file', title: 'p.jpg', uri: 'file:///a/p.jpg', localStatus: 'available', createdAt: T0, updatedAt: T0 };
const task = (patch: Partial<Task> = {}): Task => ({
    id: 't1', title: 'T', status: 'inbox', tags: [], contexts: [], createdAt: T0, updatedAt: T0, rev: 1, revBy: 'a', ...patch,
} as Task);
const doc = (owner: Task): AppData => normalizeAppData({ tasks: [owner], projects: [], sections: [], areas: [], people: [], settings: {} } as AppData);

describe('a file attachment not yet uploaded from this device', () => {
    it('stays out of the remote document while live, and a deleted owner still publishes its tombstone', () => {
        expect(sanitizeAppDataForRemote(doc(task({ attachments: [localOnly] }))).tasks[0]!.attachments).toEqual([]);
        expect(sanitizeAppDataForRemote(doc(task({ attachments: [{ ...localOnly, cloudKey: 'cloudkit:x' }] }))).tasks[0]!.attachments)
            .toEqual([expect.objectContaining({ id: 'x', cloudKey: 'cloudkit:x', uri: '' })]);
        expect(sanitizeAppDataForRemote(doc(task({ deletedAt: T1, attachments: [localOnly] }))).tasks[0]!.attachments)
            .toEqual([expect.objectContaining({ id: 'x', deletedAt: T0 })]);
    });

    it('survives another device editing its task, and both devices then settle without writes', () => {
        type Device = { data: AppData };
        const remote: { doc: AppData | null } = { doc: null };
        const sync = (device: Device): boolean => {
            const merged = remote.doc ? mergeAppData(device.data, remote.doc) : device.data;
            device.data = merged;
            const next = sanitizeAppDataForRemote(merged);
            const wrote = !remote.doc || !areSyncPayloadsEqual(next, remote.doc);
            if (wrote) remote.doc = next;
            return wrote;
        };
        const a: Device = { data: doc(task({ attachments: [localOnly] })) };
        const b: Device = { data: doc(task()) };

        sync(a);
        sync(b);
        b.data = { ...b.data, tasks: b.data.tasks.map((owner) => ({ ...owner, title: 'Edited on B', updatedAt: T1, rev: 2, revBy: 'b' })) };
        expect(sync(b)).toBe(true);
        sync(a);

        expect([sync(a), sync(b), sync(a), sync(b)]).toEqual([false, false, false, false]);
        expect(a.data.tasks[0]!.title).toBe('Edited on B');
        expect(a.data.tasks[0]!.attachments).toEqual([expect.objectContaining({ id: 'x', uri: 'file:///a/p.jpg', localStatus: 'available' })]);
        expect(a.data.tasks[0]!.attachments![0]!.deletedAt).toBeUndefined();
        expect(b.data.tasks[0]!.attachments ?? []).toEqual([]);
    });
});
