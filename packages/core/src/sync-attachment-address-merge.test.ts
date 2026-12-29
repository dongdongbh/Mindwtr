import { afterEach, describe, expect, it } from 'vitest';
import { buildFileSyncGenerationCloudKey } from './attachment-paths';
import { computeSha256Hex } from './attachment-hash';
import { consoleLogger, setLogger, type LogPayload } from './logger';
import { mergeAppData } from './sync';
import { normalizeAppData } from './sync-normalization';
import type { AppData, Attachment, Task } from './types';

const STAMP = '2026-07-01T00:00:00.000Z';
const LATER = '2026-07-02T00:00:00.000Z';
const VERSIONS = 40;
const HERE: Partial<Attachment> = { uri: '/data/attachments/x.pdf', localStatus: 'available', contentMtimeMs: 1, contentSize: 3 };

const hashOf = async (text: string) => (await computeSha256Hex(new TextEncoder().encode(text)))!;
const row = (fields: Partial<Attachment>): Attachment => ({
    id: 'x', kind: 'file', title: 'x.pdf', uri: '', createdAt: STAMP, updatedAt: STAMP, ...fields,
});
const version = (fileHash: string, contentRev?: number, fields: Partial<Attachment> = {}): Attachment => row({
    fileHash, contentRev, cloudKey: buildFileSyncGenerationCloudKey(row({}), fileHash), ...fields,
});
const library = (attachment: Attachment): AppData => normalizeAppData({
    tasks: [{ id: 't', title: 'T', status: 'inbox', tags: [], contexts: [], createdAt: STAMP, updatedAt: STAMP, rev: 1, revBy: 'a', attachments: [attachment] } as Task],
    projects: [], sections: [], areas: [], people: [], settings: {},
});
type MergeOptions = NonNullable<Parameters<typeof mergeAppData>[2]>;
const merge = (local: Attachment, incoming: Attachment, options?: MergeOptions): Attachment => (
    mergeAppData(library(local), library(incoming), options).tasks[0].attachments![0]
);
const contentOf = ({ cloudKey, fileHash, contentRev }: Attachment) => ({ cloudKey, fileHash, contentRev });
const pairs = async () => Promise.all(Array.from({ length: VERSIONS }, async (_, index) => ({
    before: await hashOf(`before ${index}`), after: await hashOf(`after ${index}`),
})));

describe('address of an attached file after a merge in File Sync', () => {
    afterEach(() => { setLogger(consoleLogger); });

    it.each<[string, MergeOptions]>([
        ['a normal sync', {}],
        ['a sync that prefers the addresses of the sync location', { preferIncomingAttachmentCloudKeys: true }],
        ['an attachment that was kept without its file', { preferIncomingAttachmentCloudKeyIds: new Set(['x']) }],
    ])('names the edited version on both devices: %s', async (_label, options) => {
        for (const { before, after } of await pairs()) {
            const edited = version(after, 1);
            expect(contentOf(merge(version(before, undefined, HERE), edited, options))).toEqual(contentOf(edited));
            expect(contentOf(merge(version(after, 1, HERE), version(before), options))).toEqual(contentOf(edited));
        }
    });

    it('names the edited version when one device still has an address without a checksum', async () => {
        const address = 'attachments/x.pdf';
        for (const { before, after } of await pairs()) {
            const edited = version(after, 1);
            const old = version(before, undefined, { cloudKey: address });
            expect(contentOf(merge({ ...old, ...HERE }, edited))).toEqual(contentOf(edited));
            expect(contentOf(merge({ ...edited, ...HERE }, old))).toEqual(contentOf(edited));
            const editedByOldApp = version(after, 1, { cloudKey: address });
            expect(contentOf(merge(version(before, undefined, HERE), editedByOldApp))).toEqual(contentOf(editedByOldApp));
        }
    });

    it('names the edited version after a device restored a row of the old version that has no checksum any more', async () => {
        for (const { before, after } of await pairs()) {
            const edited = version(after, 1);
            const restored = version(before, undefined, { fileHash: undefined, localStatus: 'missing', updatedAt: LATER });
            expect(contentOf(merge(restored, edited))).toEqual(contentOf(edited));
            expect(contentOf(merge({ ...edited, ...HERE }, restored))).toEqual(contentOf(edited));
        }
    });

    it('gives both devices the same version after an edit on each', async () => {
        const winners = new Set<boolean>();
        for (const { before, after } of await pairs()) {
            const one = merge(version(before, 1, HERE), version(after, 1));
            const other = merge(version(after, 1, HERE), version(before, 1));
            expect(contentOf(one)).toEqual(contentOf(other));
            expect(one.cloudKey).toContain(one.fileHash);
            winners.add(one.fileHash === after);
        }
        expect(winners).toEqual(new Set([true, false]));
    });

    it('keeps the old address of an edit that still waits for its upload', async () => {
        for (const { before, after } of await pairs()) {
            const waiting = version(after, 1, { ...HERE, cloudKey: version(before).cloudKey, pendingContentUpload: true });
            expect(merge(waiting, version(before))).toMatchObject({ ...contentOf(waiting), pendingContentUpload: true });
        }
    });

    it('keeps a preferred address of the sync location that has no checksum or the right checksum', async () => {
        const [{ before, after }] = await pairs();
        const address = 'attachments/x.pdf';
        const onServer = version(before, undefined, { cloudKey: address });
        for (const options of [{ preferIncomingAttachmentCloudKeys: true }, { preferIncomingAttachmentCloudKeyIds: new Set(['x']) }]) {
            expect(merge(version(after, 1, HERE), onServer, options).cloudKey).toBe(address);
            const editedCopy = version(before, undefined, { cloudKey: version(after).cloudKey });
            expect(merge(version(after, 1, { ...HERE, cloudKey: address }), editedCopy, options).cloudKey).toBe(editedCopy.cloudKey);
        }
    });

    it('keeps the address of the newer row when both rows have the same content', async () => {
        const [{ before }] = await pairs();
        const address = 'attachments/x.pdf';
        const newerByDate = version(before, 1, { updatedAt: LATER, cloudKey: address });
        for (const fileHash of [before, before.toUpperCase()]) {
            expect(merge({ ...version(before, 2, HERE), fileHash }, newerByDate).cloudKey).toBe(address);
        }
    });

    it('writes one log line with the number of addresses that the older row would have given', async () => {
        const [{ before, after }] = await pairs();
        const lines: LogPayload[] = [];
        setLogger((payload) => { lines.push(payload); });
        const newerByDate = version(before, undefined, { updatedAt: LATER });
        const addressLines = () => lines.filter((line) => line.context?.releaseCheck === 'v1.4.2/attachment-address-follows-content');

        merge(version(after, 1, HERE), version(after, 1));
        merge(version(after, 1, { ...HERE, updatedAt: LATER }), version(before));
        expect(addressLines()).toEqual([]);

        merge(version(after, 1, HERE), newerByDate);
        expect(addressLines()).toEqual([expect.objectContaining({
            level: 'info', force: true, context: { releaseCheck: 'v1.4.2/attachment-address-follows-content', count: 1 },
        })]);
    });

    it('does not change the address of a deleted row, a row without an address, or a row without a checksum at an address of all versions', async () => {
        for (const { before, after } of await pairs()) {
            const older = version(before);
            const deleted = version(before, undefined, { deletedAt: LATER, updatedAt: LATER });
            expect(merge(version(after, 1, HERE), deleted)).toMatchObject({ cloudKey: older.cloudKey, fileHash: before, deletedAt: LATER });
            const restored = version(before, undefined, { ...HERE, updatedAt: LATER });
            const deletedBefore = version(after, 1, { deletedAt: STAMP });
            for (const options of [{}, { preferIncomingAttachmentCloudKeys: true }]) {
                expect(merge(restored, deletedBefore, options).cloudKey).toBe(older.cloudKey);
            }
            const newerByDate = version(before, undefined, { updatedAt: LATER });
            const plainAddress = { ...newerByDate, fileHash: undefined, cloudKey: 'attachments/x.pdf' };
            expect(merge(version(after, 1, HERE), plainAddress).cloudKey).toBe(plainAddress.cloudKey);
            expect(merge(plainAddress, version(after, 1)).cloudKey).toBe(plainAddress.cloudKey);
            expect(merge({ ...version(after, 1, HERE), fileHash: undefined }, newerByDate).cloudKey).toBe(older.cloudKey);
            expect(merge({ ...version(after, 1, HERE), cloudKey: undefined }, newerByDate).cloudKey).toBe(older.cloudKey);
        }
    });
});
