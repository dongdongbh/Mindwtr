import { describe, expect, it } from 'vitest';
import type { AppData, Attachment, Project, Task } from './types';
import { mergeAppData, mergeAppDataWithStats, performSyncCycle } from './sync';
import { normalizeAppData } from './sync-normalization';
import { areSyncPayloadsEqual, keepRemoteRowsOfHeldFiles, sanitizeAppDataForRemote } from './sync-helpers';

const T0 = '2026-07-01T00:00:00.000Z';
const T1 = '2026-07-02T00:00:00.000Z';
const localOnly: Attachment = { id: 'x', kind: 'file', title: 'p.jpg', uri: 'file:///a/p.jpg', localStatus: 'available', createdAt: T0, updatedAt: T0 };
const task = (patch: Partial<Task> = {}): Task => ({
    id: 't1', title: 'T', status: 'inbox', tags: [], contexts: [], createdAt: T0, updatedAt: T0, rev: 1, revBy: 'a', ...patch,
} as Task);
const doc = (owner: Task): AppData => normalizeAppData({ tasks: [owner], projects: [], sections: [], areas: [], people: [], settings: {} } as AppData);

describe('a file attachment not yet uploaded from this device', () => {
    it('stays out of the remote document, also while its task is in Trash', () => {
        expect(sanitizeAppDataForRemote(doc(task({ attachments: [localOnly] }))).tasks[0]!.attachments).toEqual([]);
        expect(sanitizeAppDataForRemote(doc(task({ attachments: [{ ...localOnly, cloudKey: 'cloudkit:x' }] }))).tasks[0]!.attachments)
            .toEqual([expect.objectContaining({ id: 'x', cloudKey: 'cloudkit:x', uri: '' })]);
        expect(sanitizeAppDataForRemote(doc(task({ deletedAt: T1, attachments: [localOnly] }))).tasks[0]!.attachments).toEqual([]);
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

describe('a file that waits for its upload is not a sync conflict', () => {
    const project = (patch: Partial<Project> = {}): Project => ({
        id: 'p1', title: 'P', status: 'active', color: '#fff', order: 0, tagIds: [], createdAt: T0, updatedAt: T0, rev: 1, revBy: 'a', ...patch,
    } as Project);
    const library = (attachments: Attachment[], patch: { title?: string } = {}): AppData => ({
        ...doc(task({ attachments, ...patch })), projects: [project({ attachments, ...patch })],
    });
    const conflicts = (local: AppData, remote: AppData) => {
        const { stats } = mergeAppDataWithStats(local, remote);
        return { tasks: stats.tasks.conflicts, projects: stats.projects.conflicts };
    };
    const uploaded: Attachment = { ...localOnly, id: 'y', cloudKey: 'attachments/y.jpg' };

    it('ends the sync with success and keeps the file, on a task and on a project', async () => {
        const local = library([localOnly]);
        const result = await performSyncCycle({
            readLocal: async () => local,
            readRemote: async () => sanitizeAppDataForRemote(local),
            writeLocal: async () => undefined,
            writeRemote: async () => undefined,
        });

        expect(result.status).toBe('success');
        expect(result.stats.tasks).toMatchObject({ conflicts: 0, conflictIds: [], conflictSamples: [] });
        expect(result.stats.projects).toMatchObject({ conflicts: 0, conflictIds: [], conflictSamples: [] });
        expect(result.data.tasks[0]!.attachments).toEqual([expect.objectContaining({ id: 'x', uri: 'file:///a/p.jpg' })]);
        expect(result.data.projects[0]!.attachments).toEqual([expect.objectContaining({ id: 'x', uri: 'file:///a/p.jpg' })]);
    });

    it('still counts a real conflict beside the waiting file', () => {
        const remote = sanitizeAppDataForRemote(library([localOnly], { title: 'Edited elsewhere' }));
        expect(conflicts(library([localOnly]), remote)).toEqual({ tasks: 1, projects: 1 });
    });

    it.each([
        ['an uploaded file', uploaded],
        ['a deleted file', { ...localOnly, id: 'y', deletedAt: T1 }],
        ['a link', { ...localOnly, id: 'y', kind: 'link' as const, uri: 'https://example.com' }],
    ])('still counts %s that only one side has', (_case, other) => {
        expect(conflicts(library([localOnly, other]), sanitizeAppDataForRemote(library([])))).toEqual({ tasks: 1, projects: 1 });
        expect(conflicts(library([localOnly]), sanitizeAppDataForRemote(library([other])))).toEqual({ tasks: 1, projects: 1 });
    });

    it('leaves a changed file out of the sent task and project only when the server has no row of it', () => {
        const changed: Attachment = { ...uploaded, pendingContentUpload: true, contentRev: 2, fileHash: 'ab'.repeat(32) };
        const synced: Attachment = { ...uploaded, id: 'synced', cloudKey: 'attachments/synced.jpg' };
        const local = library([synced, changed]);
        const older = { id: 'y', cloudKey: 'attachments/y.jpg', fileHash: 'cd'.repeat(32) };
        const sentFiles = (remote: AppData | null) => {
            const sent = sanitizeAppDataForRemote(keepRemoteRowsOfHeldFiles(local, remote, true));
            return [sent.tasks[0]!.attachments, sent.projects[0]!.attachments];
        };

        for (const files of [...sentFiles(library([synced])), ...sentFiles(null)]) expect(files).toEqual([expect.objectContaining({ id: 'synced' })]);
        for (const files of sentFiles(library([synced, { ...uploaded, ...older }]))) {
            expect(files).toEqual([expect.objectContaining({ id: 'synced' }), expect.objectContaining(older)]);
        }
        expect(conflicts(local, sanitizeAppDataForRemote(library([synced])))).toEqual({ tasks: 0, projects: 0 });
    });

    it('counts nothing when the server already has one of two waiting files', () => {
        expect(conflicts(library([localOnly, { ...localOnly, id: 'z' }]), sanitizeAppDataForRemote(library([{ ...localOnly, cloudKey: 'attachments/x.jpg' }]))))
            .toEqual({ tasks: 0, projects: 0 });
    });
});
