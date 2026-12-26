import { DOMParser } from '@xmldom/xmldom';
import { describe, expect, it, vi } from 'vitest';

import { defaultSyncCryptoPrimitives, encryptSyncArtifact } from './sync-crypto';
import { createSyncEncryptionStateStore, readSyncLocationScope } from './sync-encryption-local-state';
import { createSyncEncryptionService } from './sync-encryption-service';
import { SYNC_BACKEND_KEY } from './sync-storage-keys';

const NINE_MIB = 9 * 1024 * 1024;
const NATIVE_HOST_LIMIT_BYTES = 8 * 1024 * 1024;
const STREAM_CHUNK_BYTES = 64 * 1024;

type Backend = 'dropbox' | 'webdav';
type RangeSupport = 'honours Range' | 'ignores Range';
type ServedFile = { status: number; headers: Record<string, string>; body: Uint8Array };

const plaintextFile = (size: number): Uint8Array => new Uint8Array(size).fill(0x41);

const encryptedFile = async (size: number): Promise<Uint8Array> => encryptSyncArtifact(plaintextFile(size), {
    key: new Uint8Array(32).fill(1), salt: new Uint8Array(16).fill(2), params: { mKib: 65536, t: 3, p: 1 },
}, defaultSyncCryptoPrimitives, { kind: 'document' });

const requestedRangeEnd = (init?: RequestInit): number | null => {
    const match = /^bytes=0-(\d+)$/.exec(new Headers(init?.headers).get('Range') ?? '');
    return match ? Number(match[1]) : null;
};

const serveFile = (bytes: Uint8Array, init: RequestInit | undefined, range: RangeSupport): ServedFile => {
    const end = requestedRangeEnd(init);
    if (end === null || range === 'ignores Range') {
        return { status: 200, headers: { 'Content-Length': String(bytes.length) }, body: bytes };
    }
    const body = bytes.slice(0, end + 1);
    return {
        status: 206,
        headers: { 'Content-Length': String(body.length), 'Content-Range': `bytes 0-${body.length - 1}/${bytes.length}` },
        body,
    };
};

const nativeHostResponse = (served: ServedFile, init?: RequestInit): Response => {
    const end = requestedRangeEnd(init);
    const stopsAtRangeEnd = served.status === 200 && end !== null;
    if (!stopsAtRangeEnd && served.body.length > NATIVE_HOST_LIMIT_BYTES) {
        throw Object.assign(new TypeError(`Response exceeds the ${NATIVE_HOST_LIMIT_BYTES} byte download limit`), {
            code: 'response-too-large', limitBytes: NATIVE_HOST_LIMIT_BYTES,
        });
    }
    return bufferedResponse({ ...served, body: stopsAtRangeEnd ? served.body.slice(0, end + 1) : served.body });
};

const bufferedResponse = (served: ServedFile): Response => ({
    ok: true, status: served.status, headers: new Headers(served.headers), url: '',
    arrayBuffer: async () => served.body.slice().buffer,
}) as unknown as Response;

const createLocation = (backend: Backend, files: Record<string, Uint8Array>, range: RangeSupport,
    respond: (served: ServedFile, init?: RequestInit) => Response) => {
    const fileReads: string[] = [];
    const answerFile = (name: string, init?: RequestInit): Response => {
        fileReads.push(name);
        const served = serveFile(files[name], init, range);
        return respond({ ...served, headers: { ...served.headers, 'Dropbox-API-Result': JSON.stringify({ rev: 'rev1' }) } }, init);
    };
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/files/list_folder')) {
            return new Response(JSON.stringify({ has_more: false, entries: Object.keys(files).map((name) => (
                { '.tag': 'file', name, path_lower: `/attachments/${name}` })) }));
        }
        if (url.endsWith('/files/download')) {
            const { path } = JSON.parse(new Headers(init?.headers).get('Dropbox-API-Arg')!);
            if (!path.startsWith('/attachments/')) {
                return new Response(JSON.stringify({ error: { '.tag': 'path', path: { '.tag': 'not_found' } } }), { status: 409 });
            }
            return answerFile(path.slice('/attachments/'.length), init);
        }
        if (init?.method === 'PROPFIND') {
            const entry = (href: string, collection: boolean) => `<d:response><d:href>${href}</d:href><d:propstat><d:prop><d:resourcetype>`
                + `${collection ? '<d:collection/>' : ''}</d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
            return new Response(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">${entry('/dav/attachments/', true)}${
                Object.keys(files).map((name) => entry(`/dav/attachments/${name}`, false)).join('')}</d:multistatus>`, { status: 207 });
        }
        return answerFile(url.slice(url.lastIndexOf('/') + 1), init);
    }) as unknown as typeof fetch;

    const stored = new Map([[SYNC_BACKEND_KEY, backend === 'dropbox' ? 'cloud' : 'webdav']]);
    const storage = {
        getItem: async (name: string) => stored.get(name) ?? null,
        setItem: async (name: string, value: string) => { stored.set(name, value); },
        removeItem: async (name: string) => { stored.delete(name); },
    };
    const logs: Array<Record<string, string>> = [];
    const record = (_message: string, context: { extra: Record<string, string> }) => { logs.push(context.extra); };
    const service = createSyncEncryptionService({
        storage,
        state: createSyncEncryptionStateStore({
            storage,
            secureConfig: {
                getSecureConfigValue: async () => null, setSecureConfigValue: async () => undefined, deleteSecureConfigValue: async () => undefined,
            },
            readActiveScope: () => readSyncLocationScope(storage),
            log: { info: record, warn: record },
        }),
        crypto: defaultSyncCryptoPrimitives,
        fetch: fetcher,
        parseWebdavXml: (source) => ({ document: new DOMParser().parseFromString(source, 'application/xml') as unknown as Document, errors: [] }),
        loadWebDavConfig: async () => null,
        webDavRequestOptions: () => ({ fetcher }),
        getDropboxClientId: async () => '',
        runDropboxAuthorized: async () => { throw new Error('The stored Dropbox account is not used here'); },
    });
    const target = backend === 'dropbox'
        ? { dropbox: { clientId: 'client', fetcher, runAuthorized: <T>(operation: (token: string) => Promise<T>) => operation('token') } }
        : { webdav: { url: 'https://dav.example.com/dav/data.json', username: '', password: '' } };
    return { probe: (full = false) => service.probeSyncLocationCiphertext({ ...target, full }), fileReads, logs };
};

const small = plaintextFile(10);
const filesWithLargeOne = (position: 'first' | 'last', large: Uint8Array): Record<string, Uint8Array> => (
    position === 'first'
        ? { 'a.bin': large, 'b.bin': small, 'c.bin': small }
        : { 'a.bin': small, 'b.bin': small, 'c.bin': large }
);

describe('partly encrypted location check with a 9 MiB file', () => {
    const cases = (['dropbox', 'webdav'] as const).flatMap((backend) => (['honours Range', 'ignores Range'] as const).flatMap((range) => (
        ['first', 'last'] as const).flatMap((position) => (['plaintext', 'encrypted'] as const).map((content) => ({ backend, range, position, content })))));

    it.each(cases)('$backend that $range finds a $content file as the $position name on a host with a download limit', async ({ backend, range, position, content }) => {
        const large = content === 'plaintext' ? plaintextFile(NINE_MIB) : await encryptedFile(NINE_MIB);
        const { probe, fileReads } = createLocation(backend, filesWithLargeOne(position, large), range, nativeHostResponse);

        await expect(probe()).resolves.toBe(content === 'plaintext' ? 'plaintext' : 'mixed');
        expect(fileReads).toEqual(['a.bin', 'c.bin']);
    });

    it.each(['dropbox', 'webdav'] as const)('stops a %s download that ignores Range after the first bytes', async (backend) => {
        let sentBytes = 0;
        let cancelled = 0;
        const { probe, fileReads } = createLocation(backend, filesWithLargeOne('last', plaintextFile(NINE_MIB)), 'ignores Range', (served) => {
            let offset = 0;
            return new Response(new ReadableStream<Uint8Array>({
                pull: (controller) => {
                    const chunk = served.body.slice(offset, offset + STREAM_CHUNK_BYTES);
                    offset += chunk.length;
                    sentBytes += chunk.length;
                    controller.enqueue(chunk);
                    if (offset >= served.body.length) controller.close();
                },
                cancel: () => { cancelled += 1; },
            }), { status: served.status, headers: served.headers });
        });

        await expect(probe()).resolves.toBe('plaintext');
        expect(fileReads).toEqual(['a.bin', 'c.bin']);
        expect(sentBytes).toBeLessThanOrEqual(small.length + 2 * STREAM_CHUNK_BYTES);
        expect(cancelled).toBe(1);
    });

    it.each(['dropbox', 'webdav'] as const)('does not refuse a %s file by size when the transport hands over the whole body', async (backend) => {
        const { probe } = createLocation(backend, filesWithLargeOne('first', await encryptedFile(NINE_MIB)), 'ignores Range', bufferedResponse);

        await expect(probe()).resolves.toBe('mixed');
    });

    it('reads only the start of every Dropbox attachment in a full recheck', async () => {
        const { probe, fileReads } = createLocation('dropbox', {
            'a.bin': small, 'b.bin': await encryptedFile(NINE_MIB), 'c.bin': small,
        }, 'honours Range', nativeHostResponse);

        await expect(probe(true)).resolves.toBe('mixed');
        expect(fileReads).toEqual(['a.bin', 'b.bin', 'c.bin']);
    });

    it('logs once that the check read only the start of the files', async () => {
        const { probe, logs } = createLocation('dropbox', filesWithLargeOne('last', plaintextFile(NINE_MIB)), 'honours Range', nativeHostResponse);

        await probe();
        await probe();
        expect(logs.filter((extra) => extra.releaseCheck === 'v1.4.2/encryption-check-file-start')).toEqual([
            { releaseCheck: 'v1.4.2/encryption-check-file-start', files: '2', bytesRead: '74', found: 'plaintext' },
        ]);
    });
});

describe('partly encrypted location check when the start of a file is not proven', () => {
    const respondToRangeWith = (answer: (served: ServedFile) => Response) => (served: ServedFile, init?: RequestInit): Response => (
        requestedRangeEnd(init) === null ? bufferedResponse(served) : answer(served)
    );

    it.each(['dropbox', 'webdav'] as const)('reads a %s file whole after a 416, and an empty file stays plaintext', async (backend) => {
        const refused = respondToRangeWith(() => new Response(null, { status: 416 }));
        const empty = createLocation(backend, { 'a.bin': new Uint8Array(0) }, 'ignores Range', refused);
        await expect(empty.probe()).resolves.toBe('plaintext');

        const sealed = createLocation(backend, { 'a.bin': await encryptedFile(100) }, 'ignores Range', refused);
        await expect(sealed.probe()).resolves.toBe('mixed');
    });

    it.each([
        ['another part of the file', 'bytes 64-127/1000', 64],
        ['fewer bytes than the file has', 'bytes 0-3/1000', 4],
        ['no Content-Range', null, 64],
    ])('never takes %s as proof of plaintext', async (_label, contentRange, length) => {
        const encrypted = await encryptedFile(1000);
        const { probe } = createLocation('webdav', { 'a.bin': encrypted }, 'ignores Range', respondToRangeWith(() => (
            new Response(new Uint8Array(length).fill(0x41), { status: 206, headers: contentRange ? { 'Content-Range': contentRange } : {} }))));

        await expect(probe()).resolves.toBe('mixed');
    });

    it.each(['dropbox', 'webdav'] as const)('fails the check when a %s file cannot be read', async (backend) => {
        const { probe } = createLocation(backend, { 'a.bin': small }, 'ignores Range', () => new Response(null, { status: 403 }));

        await expect(probe()).rejects.toThrow('403');
    });
});
