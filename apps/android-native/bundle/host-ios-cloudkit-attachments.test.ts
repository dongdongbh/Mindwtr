import { afterEach, beforeEach, describe, expect, it, setSystemTime } from 'bun:test';
import { createHash } from 'node:crypto';
import type { AppData, Attachment } from '@mindwtr/core';
import { setSha256HexProvider } from '@mindwtr/core';
import { CACHE, DOCUMENTS, MANAGED, createMemoryFileSystem } from '../../../packages/core/src/__fixtures__/mobile-attachment-fakes';
import { createNativeAttachments, createNativeLocalAttachmentConfiguration, type NativeFileChannels } from './host-attachments';

const MIB = 1024 * 1024;
const SWIFT = {
    'NativeAttachmentFiles.maximumBytes: one call that carries, reads or checks bytes': 16 * MIB,
    'NativeAttachmentFileJobs.submit: text of one file request': 24 * MIB,
    'NativeAttachmentFileJobs.maximumReservedBytes: all waiting file requests': 48 * MIB,
    'NativeAttachmentFiles.maximumProviderBytes: file taken over from iCloud': 50 * MIB,
} as const;
const [ONE_CALL, REQUEST_TEXT, RESERVED, FROM_ICLOUD] = Object.values(SWIFT);
const REPLY_ENVELOPE = 64 * 1024;
const NOW = '2026-10-30T12:00:00.000Z';
const TARGET = `${MANAGED}file-1.bin`;
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const fileOf = (mebibytes: number) => {
    const bytes = new Uint8Array(Math.floor(mebibytes * MIB));
    bytes[bytes.length - 1] = 7;
    return bytes;
};
const missingRow = (wanted: Uint8Array): Attachment => ({
    id: 'file-1', kind: 'file', title: 'file-1.bin', uri: '', localStatus: 'missing', cloudKey: 'cloudkit:file-1',
    size: wanted.byteLength, fileHash: digest(wanted), createdAt: NOW, updatedAt: NOW,
});

const iphone = (sent: Uint8Array, wanted = sent, checksumOfFile: (bytes: Uint8Array) => string = digest) => {
    const memory = createMemoryFileSystem();
    const refusals: string[] = [];
    const counts = { downloads: 0, installs: 0 };
    let reserved = 0;
    const refuse = (message: string): never => { refusals.push(message); throw new Error(message); };
    const sizeOf = (uri: string) => memory.read(uri)?.byteLength ?? 0;
    const files: NativeFileChannels['files'] = async (request, bytes) => {
        const op = String(request.op), uri = String(request.uri ?? '');
        const text = JSON.stringify(request).length + (bytes ? Math.ceil(bytes.byteLength / 3) * 4 : 0);
        const reservation = text + (['readBytes', 'readBytesRange', 'readDirectory'].includes(op) ? ONE_CALL : REPLY_ENVELOPE);
        if (text > REQUEST_TEXT || reserved + reservation > RESERVED) refuse(`${op}: bridge capacity`);
        reserved += reservation;
        try {
            await Promise.resolve();
            if (bytes && bytes.byteLength > ONE_CALL) refuse(`${op}: too many bytes in one call`);
            switch (op) {
                case 'barrier': case 'syncParent': return null;
                case 'getInfo': return await memory.fs.getInfo(uri);
                case 'makeDirectory': return await memory.fs.makeDirectory(uri);
                case 'readDirectory': return await memory.fs.readDirectory(uri);
                case 'readBytes':
                    if (sizeOf(uri) > ONE_CALL) refuse('readBytes: file too large');
                    return await memory.fs.readBytes(uri);
                case 'readBytesRange':
                    if (Number(request.length) > ONE_CALL) refuse('readBytesRange: piece too large');
                    return await memory.fs.readBytesRange(uri, Number(request.position), Number(request.length));
                case 'writeBytes': return await memory.fs.writeBytes(uri, bytes!);
                case 'copy': return await memory.fs.copy(uri, String(request.to));
                case 'move': return await memory.fs.move(uri, String(request.to));
                case 'delete': return await memory.fs.delete(uri);
                case 'sha256': return digest(bytes!);
                case 'sha256File': return checksumOfFile(memory.read(uri)!);
                default: throw new Error(`Unexpected file request ${op}`);
            }
        } finally {
            reserved -= reservation;
        }
    };
    const installer: NativeFileChannels['installer'] = async (request) => {
        if (request.op !== 'install') throw new Error(`Unexpected installer request ${request.op}`);
        const staged = String(request.staged), target = String(request.target);
        if (digest(memory.read(staged)!) !== request.expectedDownloadSha256) refuse('install: other content');
        if (memory.read(target)) return { status: 'conflict', preservedPath: staged };
        await memory.fs.move(staged, target);
        counts.installs += 1;
        return { status: 'installed' };
    };
    const cloudKit = {
        fetchAttachmentAsset: async (_record: string, stage: string) => {
            counts.downloads += 1;
            if (sent.byteLength > FROM_ICLOUD) refuse('iCloud: file too large');
            await memory.fs.writeBytes(stage, sent);
            return { attachmentId: 'file-1', ownerType: 'task', ownerId: 'task-1', title: 'file-1.bin', updatedAt: NOW, size: sent.byteLength };
        },
        saveAttachmentAsset: async () => { throw new Error('Unexpected upload'); },
        deleteAttachmentAssets: async () => undefined,
        isAttachmentNotFoundError: () => false,
    };
    const native = createNativeAttachments(
        { ...createNativeLocalAttachmentConfiguration(), cloudKit } as unknown as Parameters<typeof createNativeAttachments>[0],
        { directories: { document: DOCUMENTS, cache: CACHE }, files, installer, deleteNow: (uri) => { memory.files.delete(uri); } },
    );
    let data: AppData = {
        tasks: [{ id: 'task-1', title: 'Synthetic', status: 'next', tags: [], contexts: [], createdAt: NOW, updatedAt: NOW, attachments: [missingRow(wanted)] }],
        projects: [], sections: [], areas: [], settings: {},
    };
    const sync = async () => {
        setSystemTime(new Date(Date.now() + 5 * 60_000));
        for (const phase of ['prepare', 'post-merge'] as const) {
            const result = await native.syncCloudKitAttachments!(data, undefined, { phase });
            if (result) data = result;
        }
    };
    return { memory, refusals, counts, sync, library: () => data, row: () => data.tasks[0].attachments![0] };
};

beforeEach(() => { setSystemTime(new Date(NOW)); });
afterEach(() => { setSha256HexProvider(null); setSystemTime(); });

describe(`iCloud files on the iPhone, with the limits of ${Object.keys(SWIFT).join('; ')}`, () => {
    it.each([10, 15.9, 17, 20, 49])('brings a file of %p MB with one download, and stays quiet after that', async (mebibytes) => {
        const sent = fileOf(mebibytes), phone = iphone(sent);
        await phone.sync();
        expect({ ...phone.counts, refusals: phone.refusals }).toEqual({ downloads: 1, installs: 1, refusals: [] });
        expect(phone.row()).toMatchObject({ uri: TARGET, localStatus: 'available', fileHash: digest(sent), size: sent.byteLength });
        expect(digest(phone.memory.read(TARGET)!)).toBe(digest(sent));
        const settled = phone.library();

        for (let run = 0; run < 12; run += 1) await phone.sync();

        expect({ ...phone.counts, refusals: phone.refusals }).toEqual({ downloads: 1, installs: 1, refusals: [] });
        expect(phone.library()).toEqual(settled);
        expect([...phone.memory.files.keys()]).toEqual([TARGET]);
    }, 60_000);

    it.each([10, 20])('refuses a file of %p MB with other content than the wanted one', async (mebibytes) => {
        const wanted = fileOf(mebibytes), other = wanted.slice();
        other[0] = 1;
        const phone = iphone(other, wanted);
        await phone.sync();
        expect(phone.counts).toEqual({ downloads: 1, installs: 0 });
        expect(phone.row()).toEqual(missingRow(wanted));
        expect([...phone.memory.files.keys()]).toEqual([]);
    }, 60_000);

    it.each([
        ['fails', () => { throw new Error('Synthetic checksum failure'); }],
        ['is empty', () => ''],
        ['is not a checksum', () => 'unknown'],
    ] as [string, () => string][])('still checks the content when the checksum of the file %s', async (_case, checksumOfFile) => {
        const wanted = fileOf(1), other = wanted.slice();
        other[0] = 1;
        const wrong = iphone(other, wanted, checksumOfFile);
        await wrong.sync();
        expect(wrong.counts.installs).toBe(0);
        expect(wrong.row()).toEqual(missingRow(wanted));

        const right = iphone(wanted, wanted, checksumOfFile);
        await right.sync();
        expect(right.row()).toMatchObject({ uri: TARGET, localStatus: 'available' });
    });

    it('puts nothing in place when the checksum of the file does not match the file', async () => {
        const wanted = fileOf(1), other = wanted.slice();
        other[0] = 1;
        const phone = iphone(other, wanted, () => digest(wanted));
        await phone.sync();
        expect(phone.refusals).toEqual(['install: other content']);
        expect(phone.counts.installs).toBe(0);
        expect(phone.row()).toEqual(missingRow(wanted));
    });
});
