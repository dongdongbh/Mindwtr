import { describe, expect, it } from 'vitest';
import {
    ATTACHMENTS_DIR_NAME,
    buildCloudKey,
    buildFileSyncGenerationCloudKey,
    correctedFileSyncDownloadKey,
    extractExtension,
    getAttachmentExtension,
    isManagedAttachmentFileName,
    getBaseSyncUrl,
    getCloudBaseUrl,
    isFileSyncGenerationCloudKey,
} from './attachment-paths';
import type { Attachment } from './types';

const makeAttachment = (overrides: Partial<Attachment> = {}): Attachment => ({
    id: 'att-1',
    kind: 'file',
    title: 'photo.png',
    uri: 'file:///tmp/photo.png',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
} as Attachment);

describe('attachment-paths', () => {
    it('pins the cloud-key wire format desktop and mobile must agree on', () => {
        expect(buildCloudKey(makeAttachment())).toBe(`${ATTACHMENTS_DIR_NAME}/att-1.png`);
    });

    it('names the address of the checksum only for a File Sync address of other content', () => {
        const [old, edited] = ['a'.repeat(64), 'b'.repeat(64)];
        const keyFor = (cloudKey: string | undefined, fileHash: string | undefined) => correctedFileSyncDownloadKey({ cloudKey, fileHash });

        expect(keyFor(`attachments/att-1.${old}.png`, edited)).toBe(`attachments/att-1.${edited}.png`);
        expect(keyFor(`attachments/att-1.${old}`, ` ${edited.toUpperCase()} `)).toBe(`attachments/att-1.${edited}`);
        expect(keyFor(`attachments/a.${old}.b.${old}.png`, edited)).toBe(`attachments/a.${old}.b.${edited}.png`);
        for (const cloudKey of [`attachments/att-1.${edited}.png`, 'attachments/att-1.png', 'cloudkit:att-1', undefined]) {
            expect(keyFor(cloudKey, edited)).toBeUndefined();
        }
        for (const fileHash of [undefined, '', '../../data', 'b'.repeat(63)]) {
            expect(keyFor(`attachments/att-1.${old}.png`, fileHash)).toBeUndefined();
        }
    });

    it('falls back to the uri extension when the title has none', () => {
        expect(buildCloudKey(makeAttachment({ title: 'photo', uri: 'https://example.com/x/photo.jpg?x=1' })))
            .toBe(`${ATTACHMENTS_DIR_NAME}/att-1.jpg`);
    });

    it('produces no extension when neither title nor uri has one', () => {
        expect(buildCloudKey(makeAttachment({ title: 'photo', uri: 'file:///tmp/photo' })))
            .toBe(`${ATTACHMENTS_DIR_NAME}/att-1`);
    });

    it('binds File Sync keys to an immutable lowercase content generation', () => {
        const hash = 'A'.repeat(64);
        const key = `${ATTACHMENTS_DIR_NAME}/att-1.${hash.toLowerCase()}.png`;
        expect(buildFileSyncGenerationCloudKey(makeAttachment(), hash)).toBe(key);
        expect(isFileSyncGenerationCloudKey(key)).toBe(true);
        expect(isFileSyncGenerationCloudKey(`${ATTACHMENTS_DIR_NAME}/att-1.${hash.toLowerCase()}`)).toBe(true);
        expect(isFileSyncGenerationCloudKey(`${ATTACHMENTS_DIR_NAME}/att-1.${hash}.png`)).toBe(false);
        expect(isFileSyncGenerationCloudKey(`${ATTACHMENTS_DIR_NAME}/att-1.png`)).toBe(false);
        expect(() => buildFileSyncGenerationCloudKey(makeAttachment(), 'not-a-hash'))
            .toThrow('requires a SHA-256 digest');
    });

    it('extractExtension ignores query strings and fragments', () => {
        expect(extractExtension('https://example.com/a/b.PDF?x=1#y')).toBe('.pdf');
        expect(extractExtension(undefined)).toBe('');
    });

    it.each([
        ['Invoice #123.pdf', '.pdf'],
        ['What now?.docx', '.docx'],
        ['C:\\Bills\\Invoice #123.PDF', '.pdf'],
        ['photo.jpg?width=100', '.jpg'],
        ['https://example.com/page?file=other.pdf', ''],
        ['Invoice #123', ''],
    ])('reads the ending of the file name %s', (name, ending) => {
        expect(extractExtension(name)).toBe(ending);
    });

    it('gives a new file with # in its name the ending in its sync address', () => {
        const added = makeAttachment({ title: 'Invoice #123.pdf', uri: 'file:///data/attachments/att-1.pdf' });
        expect(buildCloudKey(added)).toBe('attachments/att-1.pdf');
        expect(buildFileSyncGenerationCloudKey(added, 'a'.repeat(64))).toBe(`attachments/att-1.${'a'.repeat(64)}.pdf`);
    });

    it.each([
        ['on this device', { title: 'Invoice #123.pdf', uri: 'file:///data/attachments/att-1' }, ''],
        ['on Windows', { title: 'Invoice #123.pdf', uri: 'C:\\data\\attachments\\att-1' }, ''],
        ['on the sync server', { title: 'Invoice #123.pdf', uri: '', cloudKey: 'attachments/att-1' }, ''],
        ['under another ending', { title: 'v1.b#2.pdf', uri: 'file:///data/attachments/att-1.b' }, '.b'],
    ])('keeps the earlier name of a file that is already stored %s', (_place, stored, ending) => {
        const attachment = makeAttachment(stored);
        expect(getAttachmentExtension(attachment)).toBe(ending);
        expect(buildCloudKey(attachment)).toBe(`attachments/att-1${ending}`);
    });

    it('gives an iCloud file the ending on a device that does not have it yet', () => {
        expect(getAttachmentExtension(makeAttachment({ title: 'Invoice #123.pdf', uri: '', cloudKey: 'cloudkit:att-1' }))).toBe('.pdf');
    });

    it('accepts the earlier name in an addition that was frozen before the update', () => {
        const picked = makeAttachment({ title: 'Invoice #123.pdf', uri: 'content://provider/123' });
        expect(['att-1.pdf', 'att-1', 'att-1.exe', 'att-2.pdf', ''].filter((name) => isManagedAttachmentFileName(picked, name)))
            .toEqual(['att-1.pdf', 'att-1']);
    });

    it('getBaseSyncUrl strips a trailing data.json filename', () => {
        expect(getBaseSyncUrl('https://dav.example.com/mindwtr/data.json')).toBe('https://dav.example.com/mindwtr');
        expect(getBaseSyncUrl('https://dav.example.com/mindwtr/')).toBe('https://dav.example.com/mindwtr');
    });

    it('getCloudBaseUrl strips a trailing /data endpoint', () => {
        expect(getCloudBaseUrl('https://cloud.example.com/v1/data')).toBe('https://cloud.example.com/v1');
        expect(getCloudBaseUrl('https://cloud.example.com/v1/data/')).toBe('https://cloud.example.com/v1');
    });


    it('getCloudBaseUrl keeps the API version the data endpoint uses', () => {
        expect(getCloudBaseUrl('https://cloud.example.com')).toBe('https://cloud.example.com/v1');
        expect(getCloudBaseUrl('https://cloud.example.com/')).toBe('https://cloud.example.com/v1');
        expect(getCloudBaseUrl('https://cloud.example.com/v1')).toBe('https://cloud.example.com/v1');
        expect(getCloudBaseUrl('https://cloud.example.com/v2')).toBe('https://cloud.example.com/v2');
        expect(getCloudBaseUrl('https://cloud.example.com/mindwtr/')).toBe('https://cloud.example.com/mindwtr/v1');
    });
});
