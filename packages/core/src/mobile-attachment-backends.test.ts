import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppData, Attachment } from './types';
import { computeSha256Hex } from './attachment-hash';
import { mergeAppData } from './sync';
import { findPendingAttachmentUploads, sanitizeAppDataForRemote } from './sync-helpers';
import { clearAttachmentUploadGiveUps, getAttachmentUploadNoteKey, recordNeverUploadedAttachmentRefusal } from './attachment-upload-refusal';
import { createMobileAttachmentAvailability } from './mobile-attachment-availability';
import { SYNC_BACKEND_KEY, WEBDAV_URL_KEY, WEBDAV_USERNAME_KEY } from './sync-storage-keys';
import { buildFileSyncGenerationCloudKey } from './attachment-paths';
import { DropboxConflictError, DropboxFileNotFoundError } from './dropbox';
import { WebDavRemoteWriteConflictError } from './webdav';
import { createAttachmentTransferAdmission } from './attachment-transfer';
import { ResponseTooLargeError } from './http-utils';
import { createMobileAttachmentFiles, type MobileAttachmentSafPort } from './mobile-attachment-files';
import { createMobileAttachmentCommon, type MobileAttachmentUploadTask } from './mobile-attachment-common';
import { createMobileAttachmentBackends, type MobileAttachmentBackendsCoreFunctions } from './mobile-attachment-backends';
import { createMemoryFileSystem, createMemoryStorage, createRecordingLog, MANAGED } from './__fixtures__/mobile-attachment-fakes';
import { consoleLogger, setLogger, type LogPayload } from './logger';
import { withRetry } from './retry-utils';
import { SyncEncryptionPartlyEncryptedError } from './sync-encryption';
import {
  decryptSyncArtifact,
  defaultSyncCryptoPrimitives,
  encryptSyncArtifact,
  encryptedSyncArtifactByteLength,
  inspectSyncArtifact,
  SYNC_CRYPTO_DEFAULT_KDF_PARAMS,
  type SyncCryptoPrimitives,
  type SyncKeyMaterial,
} from './sync-crypto';

const now = '2026-09-28T00:00:00.000Z';
const LOCAL = new Uint8Array([1, 2, 3, 4]);
const REMOTE = new Uint8Array([9, 8, 7, 6]);
const TOO_LARGE = new Uint8Array([3, 3, 3, 3, 3]);
const LOCAL_URI = `${MANAGED}att-1.txt`;
const BASE_URL = 'https://dav.example.com/Mindwtr';
const toArrayBuffer = (bytes: Uint8Array) => bytes.slice().buffer as ArrayBuffer;
const httpError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });
const material: SyncKeyMaterial = {
  key: new Uint8Array(32).fill(7), salt: new Uint8Array(16).fill(1), params: SYNC_CRYPTO_DEFAULT_KDF_PARAMS,
};

const fileAttachment = (overrides: Partial<Attachment> = {}): Attachment => ({
  id: 'att-1',
  kind: 'file',
  title: 'att-1.txt',
  uri: LOCAL_URI,
  localStatus: 'available',
  createdAt: now,
  updatedAt: now,
  ...overrides,
});

const withAttachment = (attachment: Attachment): AppData => ({
  tasks: [{
    id: 'task-1',
    title: 'Task',
    status: 'inbox',
    tags: [],
    contexts: [],
    attachments: [attachment],
    createdAt: now,
    updatedAt: now,
  }],
  projects: [],
  sections: [],
  areas: [],
  settings: {},
});

const attachmentOf = (result: AppData | false) => (result === false ? undefined : result.tasks[0].attachments?.[0]);

const setup = (options: {
  saf?: MobileAttachmentSafPort;
  core?: Partial<MobileAttachmentBackendsCoreFunctions>;
  createUploadTask?: () => MobileAttachmentUploadTask | null;
  maxWebdavBufferedUploadBytes?: number;
  maxCloudBufferedUploadBytes?: number;
  maxDropboxBufferedUploadBytes?: number;
  boundedWebdavResponses?: boolean;
  eagerFileSyncDownloads?: boolean;
  crypto?: SyncCryptoPrimitives;
  encryptionEnabled?: boolean;
} = {}) => {
  const memory = createMemoryFileSystem({ saf: options.saf });
  const { storage } = createMemoryStorage();
  const { log, lines } = createRecordingLog();
  const files = createMobileAttachmentFiles({
    fs: memory.fs,
    storage,
    getSecureConfigValue: async () => null,
    log,
    fetch: vi.fn() as unknown as typeof fetch,
    dropboxAuth: { getValidAccessToken: async () => 'token', forceRefreshAccessToken: async () => 'token' },
    core: { isSandboxMode: () => false },
  });
  const order: string[] = [];
  const installer = {
    installAttachmentFileGeneration: vi.fn(async (stagedPath: string, targetPath: string) => {
      await memory.fs.move(stagedPath, targetPath);
      return { status: 'installed' as const };
    }),
    recoverFileSyncAttachmentPublications: vi.fn(async () => undefined),
    reserveFileSyncAttachmentPublication: vi.fn(async (targetPath: string) => {
      order.push('reserve');
      return { operationId: 'op-1', stagedPath: `${targetPath}.stage`, targetPath };
    }),
    claimFileSyncAttachmentPublication: vi.fn(async () => { order.push('claim'); }),
    publishImmutableAttachmentFileGeneration: vi.fn(async (stagedPath: string, targetPath: string) => {
      order.push('publish');
      await memory.fs.move(stagedPath, targetPath);
      return { status: 'published' as const };
    }),
    completeFileSyncAttachmentPublication: vi.fn(async () => { order.push('complete'); }),
    abandonFileSyncAttachmentPublication: vi.fn(async () => undefined),
    retainFileSyncAttachmentPublicationForInvalidTarget: vi.fn(async () => undefined),
    clearFileSyncAttachmentPublicationRecovery: vi.fn(async () => undefined),
    hashAttachmentFileGeneration: vi.fn(async () => {
      throw new Error('native hash not configured');
    }),
  };
  const common = createMobileAttachmentCommon({
    fs: memory.fs,
    files,
    crypto: options.crypto ?? {} as never,
    encryption: { logSyncEncryptionEvent: async () => undefined, getSyncEncryptionStatus: async () => ({ state: options.encryptionEnabled ? 'enabled' : 'off' }) },
    installer,
    installerMayBeMissing: () => false,

    timersPaused: () => true,
    uploads: { createUploadTask: options.createUploadTask ?? (() => null) },
  });
  const backends = createMobileAttachmentBackends({
    fs: memory.fs,
    files,
    common,
    installer,
    log,
    maxWebdavBufferedUploadBytes: options.maxWebdavBufferedUploadBytes,
    maxCloudBufferedUploadBytes: options.maxCloudBufferedUploadBytes,
    maxDropboxBufferedUploadBytes: options.maxDropboxBufferedUploadBytes,
    boundedWebdavResponses: options.boundedWebdavResponses,
    eagerFileSyncDownloads: options.eagerFileSyncDownloads,
    core: { withRetry: (operation) => operation(), ...options.core },
  });
  return { backends, memory, lines, installer, order, files, common, storage };
};

const webdavConfig = { url: `${BASE_URL}/data.json`, username: 'user', password: 'pw' };


const nativeHash = (env: ReturnType<typeof setup>) => env.installer.hashAttachmentFileGeneration.mockImplementation(
  async (path: string) => ({ sha256: (await computeSha256Hex(env.memory.read(path)!))!, size: env.memory.read(path)!.byteLength, modificationTimeMs: 1 }),
);


afterEach(() => clearAttachmentUploadGiveUps());

describe('WebDAV attachment pass', () => {
  it('refuses a keyless plaintext streaming pass when the current encryption posture is enabled', async () => {
    const requests = stubWebdavServer(() => new Response(null, { status: 201 }));
    const createUploadTask = vi.fn(() => ({ uploadAsync: vi.fn().mockResolvedValue({ status: 201 }) }));
    const { backends, memory } = setup({ encryptionEnabled: true, createUploadTask });
    memory.put(LOCAL_URI, LOCAL);
    await expect(backends.syncWebdavAttachments(withAttachment(fileAttachment()), webdavConfig, BASE_URL))
      .rejects.toThrow('ATTACHMENT_POSTURE');
    expect(createUploadTask).not.toHaveBeenCalled();
    expect(requests).toEqual([]);
    expect(memory.read(LOCAL_URI)).toEqual(LOCAL);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const stubWebdavServer = (putResponse: (body: Uint8Array) => Response) => {
    const requests: { method: string; url: string; headers: Record<string, string> }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = (init.method ?? 'GET').toUpperCase();
      requests.push({ method, url, headers: { ...(init.headers as Record<string, string>) } });
      if (method === 'HEAD') return new Response(null, { status: 404 });
      if (method === 'MKCOL') return new Response(null, { status: 201 });
      if (method === 'PUT') return putResponse(new Uint8Array(init.body as ArrayBuffer));
      return new Response(null, { status: 500 });
    }));
    return requests;
  };

  it.each(['Invoice #123.pdf', 'Invoice 123.pdf', 'Bill.docx'])('sends and fetches nothing for a file that 1.4.1 stored without the ending when its title is %s', async (title) => {
    const { backends, memory } = setup();
    const requests: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
      requests.push(`${init.method ?? 'GET'} ${url}`);
      return new Response(null, { status: 200, headers: { etag: '"1"', 'content-length': String(LOCAL.length) } });
    }));
    const uri = `${MANAGED}att-1`;
    memory.put(uri, LOCAL);
    const row = fileAttachment({ title, uri, cloudKey: 'attachments/att-1', fileHash: await computeSha256Hex(LOCAL) ?? undefined, size: LOCAL.length });
    const result = await backends.syncWebdavAttachments(withAttachment(row), webdavConfig, BASE_URL);
    expect(result ? attachmentOf(result) : row).toMatchObject({ uri, cloudKey: 'attachments/att-1' });
    expect(requests.every((request) => request === `HEAD ${BASE_URL}/attachments/att-1` || request.startsWith('MKCOL '))).toBe(true);
    expect([...memory.files.keys()]).toEqual([uri]);
  });

  it.each([413, 415, 403])('stops retrying an upload the server refuses with %s after three syncs and no longer holds back the data write', async (status) => {
    const webdavPutFileVersioned = vi.fn(async () => { throw httpError(status); });
    const { backends, memory } = setup({ core: {
      webdavMakeDirectory: vi.fn(async () => undefined),
      webdavHeadFile: vi.fn(async () => ({ exists: false, fingerprint: null, etag: null, lastModified: null, contentLength: null })),
      webdavPutFileVersioned,
    } });
    memory.put(LOCAL_URI, LOCAL);
    let latest = withAttachment(fileAttachment());
    const syncOnce = async () => {
      const result = await backends.syncWebdavAttachments(latest, webdavConfig, BASE_URL);
      if (result) latest = result;
    };

    for (let sync = 0; sync < 2; sync += 1) await syncOnce();
    expect(findPendingAttachmentUploads(latest)).toHaveLength(1);
    for (let sync = 0; sync < 3; sync += 1) await syncOnce();

    expect(webdavPutFileVersioned).toHaveBeenCalledTimes(3);
    expect(findPendingAttachmentUploads(latest)).toEqual([]);
    expect(attachmentOf(latest)).toMatchObject({ uri: LOCAL_URI, localStatus: 'available' });
    expect(attachmentOf(latest)?.deletedAt).toBeUndefined();
    expect(sanitizeAppDataForRemote(latest).tasks[0].attachments).toEqual([]);
    expect(memory.read(LOCAL_URI)).toEqual(LOCAL);

    webdavPutFileVersioned.mockResolvedValue(undefined as never);
    const replaced = { ...attachmentOf(latest)!, updatedAt: '2026-09-29T00:00:00.000Z' };
    expect(findPendingAttachmentUploads(withAttachment(replaced))).toHaveLength(1);
    const uploaded = attachmentOf(await backends.syncWebdavAttachments(withAttachment(replaced), webdavConfig, BASE_URL));
    expect(webdavPutFileVersioned).toHaveBeenCalledTimes(4);
    expect(uploaded?.cloudKey).toBe('attachments/att-1.txt');
  });

  it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    'rejects an invalid optional host upload capability (%s) at construction', (limit) => {
      expect(() => setup({ maxWebdavBufferedUploadBytes: limit }))
        .toThrow('WebDAV buffered upload capability is invalid');
    },
  );

  it('accepts the exact plaintext cap using actual stat rather than stale attachment size', async () => {
    const requests = stubWebdavServer(() => new Response(null, { status: 201 }));
    const { backends, memory, lines } = setup({ maxWebdavBufferedUploadBytes: LOCAL.byteLength });
    memory.put(LOCAL_URI, LOCAL);

    const result = await backends.syncWebdavAttachments(
      withAttachment(fileAttachment({ size: 1 })), webdavConfig, BASE_URL,
    );

    expect(attachmentOf(result)?.cloudKey).toBe('attachments/att-1.txt');
    expect(attachmentOf(result)?.contentSize).toBe(LOCAL.byteLength);
    expect(requests.filter((request) => request.method === 'PUT')).toHaveLength(1);
    expect(lines.some((line) => line.extra?.releaseCheck === 'v1.3.5/webdav-host-upload-limit')).toBe(false);
  });

  it.each([0, LOCAL.byteLength])('accepts an encrypted upload at the exact host wire cap for %s plaintext bytes', async (size) => {
    const source = LOCAL.slice(0, size);
    const uploaded: Uint8Array[] = [];
    const requests = stubWebdavServer((body) => {
      uploaded.push(body);
      return new Response(null, { status: 201 });
    });
    const cap = encryptedSyncArtifactByteLength(source.byteLength);
    const { backends, memory, lines } = setup({ maxWebdavBufferedUploadBytes: cap, crypto: defaultSyncCryptoPrimitives, encryptionEnabled: true });
    memory.put(LOCAL_URI, source);
    const input = withAttachment(fileAttachment({ size: 1 }));
    const before = structuredClone(input);

    const result = await backends.syncWebdavAttachments(input, webdavConfig, BASE_URL, undefined, { material });

    expect(uploaded).toHaveLength(1);
    expect(uploaded[0].byteLength).toBe(cap);
    expect(inspectSyncArtifact(uploaded[0]).kind).toBe('encrypted');
    expect(await decryptSyncArtifact(uploaded[0], material.key, undefined, { kind: 'attachment', cloudKey: 'attachments/att-1.txt' })).toEqual(source);
    expect(requests.find((request) => request.method === 'PUT')?.headers['If-None-Match']).toBe('*');
    expect(attachmentOf(result)).toMatchObject({ cloudKey: 'attachments/att-1.txt', contentSize: source.byteLength });
    expect(input).toEqual(before);
    expect(memory.read(LOCAL_URI)).toEqual(source);
    expect([...memory.files.keys()]).toEqual([LOCAL_URI]);
    expect(lines.some((line) => line.extra?.releaseCheck === 'v1.3.5/webdav-host-upload-limit')).toBe(false);
  });

  it.each([
    ['first upload', {}, undefined],
    ['pending post-merge upload', { cloudKey: 'attachments/att-1.txt', fileHash: 'a'.repeat(64), pendingContentUpload: true }, 'post-merge'],
    ['pending prepare identity', { cloudKey: 'attachments/att-1.txt', pendingContentUpload: true }, 'prepare'],
    ['prepare content hash', { cloudKey: 'attachments/att-1.txt', fileHash: 'a'.repeat(64), contentSize: 1, contentMtimeMs: 0 }, 'prepare'],
    ['foreign source migration', { uri: 'file:///data/files/provider-copy.txt' }, undefined],
  ] as const)('keeps a file of the encrypted host wire cap +1 here without copying, hashing or sealing it for %s', async (_name, overrides, phase) => {
    const requests = stubWebdavServer(() => new Response(null, { status: 201 }));
    const seal = vi.fn(defaultSyncCryptoPrimitives.aesGcmSeal);
    const { backends, memory, files, lines } = setup({
      maxWebdavBufferedUploadBytes: encryptedSyncArtifactByteLength(LOCAL.byteLength),
      crypto: { ...defaultSyncCryptoPrimitives, aesGcmSeal: seal },
      encryptionEnabled: true,
      core: { webdavFileExists: async () => true },
    });
    const input = withAttachment(fileAttachment({ ...overrides, size: 1 }));
    const uri = input.tasks[0].attachments![0].uri!;
    const source = new Uint8Array(LOCAL.byteLength + 1).fill(3);
    memory.put(uri, source);
    const before = structuredClone(input);
    const hash = vi.spyOn(files, 'computeAttachmentFileHash');

    await expect(backends.syncWebdavAttachments(input, webdavConfig, BASE_URL, undefined, { material, phase }))
      .resolves.toBe(false);
    expect(getAttachmentUploadNoteKey(input.tasks[0].attachments![0])).toBe('attachments.fileTooLarge');


    expect(input).toEqual(before);
    expect(memory.read(uri)).toEqual(source);
    expect([...memory.files.keys()]).toEqual([uri]);
    expect(hash).not.toHaveBeenCalled();
    expect(seal).not.toHaveBeenCalled();
    expect(memory.calls.filter((call) => /^(readBytes|readBytesRange|copy|sha256|writeBytes|move|delete) /.test(call))).toEqual([]);
    expect(requests.filter((request) => ['MKCOL', 'PUT', 'DELETE'].includes(request.method))).toEqual([]);
    expect(lines.some((line) => line.extra?.releaseCheck === 'v1.3.5/webdav-host-upload-limit')).toBe(false);
  });

  it.each([
    ['first upload', {}, undefined],
    ['pending prepare identity', { cloudKey: 'attachments/att-1.txt', pendingContentUpload: true }, 'prepare'],
    ['pending post-merge upload', { cloudKey: 'attachments/att-1.txt', fileHash: 'a'.repeat(64), pendingContentUpload: true }, 'post-merge'],
    ['foreign source migration', { uri: 'file:///data/files/provider-copy.txt' }, undefined],
  ] as const)('keeps an empty file here without local IO when its encrypted form is over the cap for %s', async (_name, overrides, phase) => {
    const requests = stubWebdavServer(() => new Response(null, { status: 201 }));
    const seal = vi.fn(defaultSyncCryptoPrimitives.aesGcmSeal);
    const { backends, memory, lines } = setup({
      maxWebdavBufferedUploadBytes: encryptedSyncArtifactByteLength(0) - 1,
      crypto: { ...defaultSyncCryptoPrimitives, aesGcmSeal: seal },
      encryptionEnabled: true,
      core: { webdavFileExists: async () => true },
    });
    const input = withAttachment(fileAttachment(overrides));
    const uri = input.tasks[0].attachments![0].uri!;
    memory.put(uri, new Uint8Array(0));
    const before = structuredClone(input);

    await expect(backends.syncWebdavAttachments(input, webdavConfig, BASE_URL, undefined, { material, phase }))
      .resolves.toBe(false);
    expect(getAttachmentUploadNoteKey(input.tasks[0].attachments![0])).toBe('attachments.fileTooLarge');


    expect(input).toEqual(before);
    expect(memory.read(uri)).toEqual(new Uint8Array(0));
    expect([...memory.files.keys()]).toEqual([uri]);
    expect(seal).not.toHaveBeenCalled();
    expect(memory.calls.filter((call) => /^(readBytes|readBytesRange|copy|sha256|writeBytes|move|delete) /.test(call))).toEqual([]);
    expect(requests.filter((request) => ['MKCOL', 'PUT', 'DELETE'].includes(request.method))).toEqual([]);
    expect(lines.some((line) => line.extra?.releaseCheck === 'v1.3.5/webdav-host-upload-limit')).toBe(false);
  });

  it.each(['copy', 'read'] as const)('keeps a file here that grows at %s, before sealing or remote mutation', async (growth) => {
    const requests = stubWebdavServer(() => new Response(null, { status: 201 }));
    const seal = vi.fn(defaultSyncCryptoPrimitives.aesGcmSeal);
    const { backends, memory, files } = setup({
      maxWebdavBufferedUploadBytes: encryptedSyncArtifactByteLength(LOCAL.byteLength),
      crypto: { ...defaultSyncCryptoPrimitives, aesGcmSeal: seal },
      encryptionEnabled: true,
    });
    memory.put(LOCAL_URI, LOCAL);
    if (growth === 'copy') {
      const copy = memory.fs.copy;
      vi.spyOn(memory.fs, 'copy').mockImplementation(async (from, to) => {
        await copy(from, to);
        memory.put(to, new Uint8Array(LOCAL.byteLength + 1));
      });
    } else {
      const read = memory.fs.readBytes;
      vi.spyOn(memory.fs, 'readBytes').mockImplementation(async (uri) => (
        uri.includes('mindwtr-upload-') ? new Uint8Array(LOCAL.byteLength + 1) : read(uri)
      ));
    }
    const hash = vi.spyOn(files, 'computeAttachmentFileHash');
    const input = withAttachment(fileAttachment());
    const before = structuredClone(input);

    await expect(backends.syncWebdavAttachments(input, webdavConfig, BASE_URL, undefined, { material }))
      .resolves.toBe(false);
    expect(getAttachmentUploadNoteKey(input.tasks[0].attachments![0])).toBeNull();


    expect(input).toEqual(before);
    expect(memory.read(LOCAL_URI)).toEqual(LOCAL);
    expect([...memory.files.keys()]).toEqual([LOCAL_URI]);
    expect(hash).not.toHaveBeenCalled();
    expect(seal).not.toHaveBeenCalled();
    expect(requests).toEqual([]);
    if (growth === 'copy') expect(memory.calls.filter((call) => /^(readBytes|readBytesRange|sha256) /.test(call))).toEqual([]);
  });

  it.each(['idle', 'unchanged cloud copy'] as const)('does not refuse %s with an encrypted cap below envelope overhead', async (kind) => {
    const requests = stubWebdavServer(() => new Response(null, { status: 201 }));
    const { backends, memory, files, lines } = setup({
      maxWebdavBufferedUploadBytes: encryptedSyncArtifactByteLength(0) - 1,
      crypto: defaultSyncCryptoPrimitives, encryptionEnabled: true,
      core: { webdavFileExists: async () => true },
    });
    memory.put(LOCAL_URI, LOCAL);
    const stat = (await files.statAttachmentFile(LOCAL_URI))!;
    const input = withAttachment(fileAttachment({
      cloudKey: 'attachments/att-1.txt', fileHash: 'a'.repeat(64), contentSize: stat.size, contentMtimeMs: stat.mtimeMs,
    }));
    if (kind === 'idle') input.tasks[0].attachments = [];
    const before = structuredClone(input);

    await expect(backends.syncWebdavAttachments(input, webdavConfig, BASE_URL, undefined, { material, phase: 'prepare' }))
      .resolves.toBe(false);

    expect(input).toEqual(before);
    expect(memory.calls.filter((call) => /^(readBytes|readBytesRange|copy|sha256|writeBytes|move|delete) /.test(call))).toEqual([]);
    expect(requests).toEqual([]);
    expect(lines.some((line) => line.extra?.releaseCheck === 'v1.3.5/webdav-host-upload-limit')).toBe(false);
  });

  it('retains uncapped encrypted upload behavior without a host capability', async () => {
    const uploaded: Uint8Array[] = [];
    stubWebdavServer((body) => {
      uploaded.push(body);
      return new Response(null, { status: 201 });
    });
    const { backends, memory, lines } = setup({ crypto: defaultSyncCryptoPrimitives, encryptionEnabled: true });
    memory.put(LOCAL_URI, LOCAL);

    const result = await backends.syncWebdavAttachments(withAttachment(fileAttachment()), webdavConfig, BASE_URL, undefined, { material });

    expect(uploaded).toHaveLength(1);
    expect(uploaded[0].byteLength).toBe(encryptedSyncArtifactByteLength(LOCAL.byteLength));
    expect(await decryptSyncArtifact(uploaded[0], material.key, undefined, { kind: 'attachment', cloudKey: 'attachments/att-1.txt' })).toEqual(LOCAL);
    expect(attachmentOf(result)?.cloudKey).toBe('attachments/att-1.txt');
    expect(lines.some((line) => line.extra?.releaseCheck === 'v1.3.5/webdav-host-upload-limit')).toBe(false);
  });

  it.each([
    ['first upload', {}, undefined],
    ['pending post-merge upload', { cloudKey: 'attachments/att-1.txt', fileHash: 'a'.repeat(64), pendingContentUpload: true }, 'post-merge'],
    ['pending prepare identity', { cloudKey: 'attachments/att-1.txt', pendingContentUpload: true }, 'prepare'],
    ['prepare content hash', { cloudKey: 'attachments/att-1.txt', fileHash: 'a'.repeat(64), contentSize: 1, contentMtimeMs: 0 }, 'prepare'],
  ] as const)('keeps a >16MiB source here without reads/copies/writes for %s', async (_name, overrides, phase) => {
    const requests = stubWebdavServer(() => new Response(null, { status: 201 }));
    const { backends, memory, lines, files } = setup({
      maxWebdavBufferedUploadBytes: 8 * 1024 * 1024,

      core: { webdavFileExists: async () => true },
    });
    memory.put(LOCAL_URI, LOCAL);
    const getInfo = memory.fs.getInfo;
    vi.spyOn(memory.fs, 'getInfo').mockImplementation(async (uri) => {
      const info = await getInfo(uri);
      return uri === LOCAL_URI ? { ...info, size: 16 * 1024 * 1024 + 1 } : info;
    });
    const hash = vi.spyOn(files, 'computeAttachmentFileHash');
    const input = withAttachment(fileAttachment({ ...overrides, size: 1 }));
    const before = structuredClone(input);

    await expect(backends.syncWebdavAttachments(input, webdavConfig, BASE_URL, undefined, { phase }))
      .resolves.toBe(false);
    expect(getAttachmentUploadNoteKey(input.tasks[0].attachments![0])).toBe('attachments.fileTooLarge');


    expect(input).toEqual(before);
    expect(memory.read(LOCAL_URI)).toEqual(LOCAL);
    expect(hash).not.toHaveBeenCalled();
    expect(memory.calls.filter((call) => /^(readBytes|readBytesRange|copy|sha256|writeBytes|move|delete) /.test(call))).toEqual([]);
    expect(requests.filter((request) => ['MKCOL', 'PUT', 'DELETE'].includes(request.method))).toEqual([]);
    expect(lines.some((line) => line.extra?.releaseCheck === 'v1.3.5/webdav-host-upload-limit')).toBe(false);
  });

  it.each([undefined, 'prepare'] as const)('keeps a file with an unavailable size here without reads in phase %s', async (phase) => {
    const requests = stubWebdavServer(() => new Response(null, { status: 201 }));
    const { backends, memory, files } = setup({ maxWebdavBufferedUploadBytes: LOCAL.byteLength });
    memory.put(LOCAL_URI, LOCAL);
    vi.spyOn(files, 'statAttachmentFile').mockResolvedValue(null);
    const input = withAttachment(fileAttachment(phase ? { cloudKey: 'attachments/att-1.txt', pendingContentUpload: true } : {}));
    const before = structuredClone(input);

    await expect(backends.syncWebdavAttachments(input, webdavConfig, BASE_URL, undefined, { phase }))
      .resolves.toBe(false);
    expect(getAttachmentUploadNoteKey(input.tasks[0].attachments![0])).toBeNull();


    expect(input).toEqual(before);
    expect(memory.calls.filter((call) => /^(readBytes|copy|sha256) /.test(call))).toEqual([]);
    expect(requests.filter((request) => ['MKCOL', 'PUT'].includes(request.method))).toEqual([]);
  });

  it('keeps an oversized local migration where it is without copying the source', async () => {
    const requests = stubWebdavServer(() => new Response(null, { status: 201 }));
    const { backends, memory } = setup({ maxWebdavBufferedUploadBytes: 3 });
    const foreignUri = 'file:///data/files/provider-copy.txt';
    memory.put(foreignUri, LOCAL);
    const input = withAttachment(fileAttachment({ uri: foreignUri, size: 1 }));
    const before = structuredClone(input);

    await expect(backends.syncWebdavAttachments(input, webdavConfig, BASE_URL))
      .resolves.toBe(false);
    expect(getAttachmentUploadNoteKey(input.tasks[0].attachments![0])).toBe('attachments.fileTooLarge');


    expect(input).toEqual(before);
    expect(memory.calls.filter((call) => /^(readBytes|copy|sha256) /.test(call))).toEqual([]);
    expect(requests).toEqual([]);
  });

  it('keeps a local migration with unavailable size where it is without copying or reading', async () => {
    const requests = stubWebdavServer(() => new Response(null, { status: 201 }));
    const { backends, memory, files } = setup({ maxWebdavBufferedUploadBytes: LOCAL.byteLength });
    const foreignUri = 'file:///data/files/provider-copy.txt';
    memory.put(foreignUri, LOCAL);
    vi.spyOn(files, 'statAttachmentFile').mockResolvedValue(null);
    const input = withAttachment(fileAttachment({ uri: foreignUri }));
    const before = structuredClone(input);

    await expect(backends.syncWebdavAttachments(input, webdavConfig, BASE_URL))
      .resolves.toBe(false);
    expect(getAttachmentUploadNoteKey(input.tasks[0].attachments![0])).toBeNull();


    expect(input).toEqual(before);
    expect(memory.calls.filter((call) => /^(readBytes|copy|sha256) /.test(call))).toEqual([]);
    expect(requests).toEqual([]);
  });

  it('keeps a file here that grows during its copy, before hashing or remote mutation, and removes only its scratch copy', async () => {
    const requests = stubWebdavServer(() => new Response(null, { status: 201 }));
    const { backends, memory, files } = setup({ maxWebdavBufferedUploadBytes: LOCAL.byteLength });
    memory.put(LOCAL_URI, LOCAL);
    const copy = memory.fs.copy;
    vi.spyOn(memory.fs, 'copy').mockImplementation(async (from, to) => {
      await copy(from, to);
      memory.put(to, new Uint8Array(LOCAL.byteLength + 1));
    });
    const hash = vi.spyOn(files, 'computeAttachmentFileHash');
    const input = withAttachment(fileAttachment());
    const before = structuredClone(input);

    await expect(backends.syncWebdavAttachments(input, webdavConfig, BASE_URL))
      .resolves.toBe(false);
    expect(getAttachmentUploadNoteKey(input.tasks[0].attachments![0])).toBeNull();


    expect(input).toEqual(before);
    expect(memory.read(LOCAL_URI)).toEqual(LOCAL);
    expect([...memory.files.keys()]).toEqual([LOCAL_URI]);
    expect(hash).not.toHaveBeenCalled();
    expect(memory.calls.filter((call) => /^(readBytes|readBytesRange|sha256) /.test(call))).toEqual([]);
    expect(requests).toEqual([]);
  });

  it('uploads the other files of a task when one is oversized', async () => {
    const requests = stubWebdavServer(() => new Response(null, { status: 201 }));
    const { backends, memory } = setup({ maxWebdavBufferedUploadBytes: LOCAL.byteLength });
    const secondUri = `${MANAGED}att-2.txt`;
    memory.put(LOCAL_URI, LOCAL);
    memory.put(secondUri, new Uint8Array(LOCAL.byteLength + 1));
    const input = withAttachment(fileAttachment());
    input.tasks[0].attachments!.push(fileAttachment({ id: 'att-2', uri: secondUri, title: 'second.txt' }));
    const before = structuredClone(input);

    const result = await backends.syncWebdavAttachments(input, webdavConfig, BASE_URL);

    expect(result && result.tasks[0].attachments!.map((attachment) => attachment.cloudKey)).toEqual(['attachments/att-1.txt', undefined]);
    expect(getAttachmentUploadNoteKey(input.tasks[0].attachments![1])).toBe('attachments.fileTooLarge');

    expect(requests.filter((request) => request.method === 'PUT')).toHaveLength(1);
    expect(input).toEqual(before);
    expect([...memory.files.keys()].sort()).toEqual([LOCAL_URI, secondUri].sort());
  });

  it('checks the bytes of a snapshot that grows after its stat before hashing/uploading, and keeps the file here', async () => {
    const requests = stubWebdavServer(() => new Response(null, { status: 201 }));
    const { backends, memory } = setup({ maxWebdavBufferedUploadBytes: LOCAL.byteLength });
    memory.put(LOCAL_URI, LOCAL);
    const read = memory.fs.readBytes;
    vi.spyOn(memory.fs, 'readBytes').mockImplementation(async (uri) => {
      if (uri.includes('mindwtr-upload-')) return new Uint8Array(LOCAL.byteLength + 1);
      return read(uri);
    });
    const input = withAttachment(fileAttachment());
    const before = structuredClone(input);

    await expect(backends.syncWebdavAttachments(input, webdavConfig, BASE_URL))
      .resolves.toBe(false);
    expect(getAttachmentUploadNoteKey(input.tasks[0].attachments![0])).toBeNull();


    expect(input).toEqual(before);
    expect(memory.read(LOCAL_URI)).toEqual(LOCAL);
    expect([...memory.files.keys()]).toEqual([LOCAL_URI]);
    expect(requests).toEqual([]);
  });

  it('retains the existing uncapped RN upload behavior when capability is absent', async () => {
    const requests = stubWebdavServer(() => new Response(null, { status: 201 }));
    const { backends, memory, lines } = setup();
    memory.put(LOCAL_URI, LOCAL);

    const result = await backends.syncWebdavAttachments(withAttachment(fileAttachment()), webdavConfig, BASE_URL);

    expect(attachmentOf(result)?.cloudKey).toBe('attachments/att-1.txt');
    expect(requests.filter((request) => request.method === 'PUT')).toHaveLength(1);
    expect(lines.some((line) => line.extra?.releaseCheck === 'v1.3.5/webdav-host-upload-limit')).toBe(false);
  });

  it('keeps an unchanged cloud attachment above the host cap without hashing or uploading', async () => {
    const requests = stubWebdavServer(() => new Response(null, { status: 201 }));
    const { backends, memory, files, lines } = setup({
      maxWebdavBufferedUploadBytes: 4,
      core: { webdavFileExists: async () => true },
    });
    memory.put(LOCAL_URI, LOCAL);
    const current = { mtimeMs: 1234, size: 16 * 1024 * 1024 + 1 };
    vi.spyOn(files, 'statAttachmentFile').mockResolvedValue(current);
    const hash = vi.spyOn(files, 'computeAttachmentFileHash');
    const input = withAttachment(fileAttachment({
      cloudKey: 'attachments/att-1.txt', fileHash: 'a'.repeat(64),
      contentMtimeMs: current.mtimeMs, contentSize: current.size,
    }));
    const before = structuredClone(input);

    await expect(backends.syncWebdavAttachments(input, webdavConfig, BASE_URL, undefined, { phase: 'prepare' }))
      .resolves.toBe(false);

    expect(input).toEqual(before);
    expect(hash).not.toHaveBeenCalled();
    expect(memory.calls.filter((call) => /^(readBytes|copy|sha256) /.test(call))).toEqual([]);
    expect(requests).toEqual([]);
    expect(lines.some((line) => line.extra?.releaseCheck === 'v1.3.5/webdav-host-upload-limit')).toBe(false);
  });

  it('sends a new upload with If-None-Match: * and records the cloud key only after the PUT', async () => {
    const requests = stubWebdavServer(() => new Response(null, { status: 201 }));
    const { backends, memory } = setup();
    memory.put(LOCAL_URI, LOCAL);

    const result = await backends.syncWebdavAttachments(withAttachment(fileAttachment()), webdavConfig, BASE_URL);

    const put = requests.find((request) => request.method === 'PUT');
    expect(put?.url).toBe(`${BASE_URL}/attachments/att-1.txt`);
    expect(put?.headers['If-None-Match']).toBe('*');
    expect(put?.headers['If-Match']).toBeUndefined();
    expect(attachmentOf(result)?.cloudKey).toBe('attachments/att-1.txt');
  });

  it('refuses a redirected PUT and records no cloud key', async () => {
    stubWebdavServer(() => new Response(null, { status: 302, headers: { Location: 'https://elsewhere.example/' } }));
    const { backends, memory, lines } = setup();
    memory.put(LOCAL_URI, LOCAL);

    const result = await backends.syncWebdavAttachments(withAttachment(fileAttachment()), webdavConfig, BASE_URL);

    expect(attachmentOf(result)?.cloudKey).toBeUndefined();
    expect(lines).toContainEqual(expect.objectContaining({
      level: 'warn',
      message: 'Failed to upload attachment att-1',
      extra: { error: 'fetch failed: unexpected redirect' },
    }));
  });

  describe('a remote copy that has no strong ETag (a PUT landed, then the save recording it was refused)', () => {
    const REFUSAL = 'WebDAV attachment version is unavailable; refusing an unconditional overwrite';
    const unversionedServer = (etag: string | null, remote: Uint8Array | null, contentLength?: string | null) => {
      const webdavPutFileVersioned = vi.fn(async () => undefined);
      const webdavGetFile = vi.fn(async () => {
        if (!remote) throw httpError(404);
        return toArrayBuffer(remote);
      });
      const core = {
        webdavMakeDirectory: vi.fn(async () => undefined),
        webdavHeadFile: vi.fn(async () => ({
          exists: true, fingerprint: null, etag, lastModified: null,
          contentLength: contentLength === undefined ? (remote ? String(remote.byteLength) : null) : contentLength,
        })),
        webdavPutFileVersioned,
        webdavGetFile,
      };
      return { core, webdavPutFileVersioned, webdavGetFile };
    };

    const setupBounded = (options: Parameters<typeof setup>[0] = {}) => setup({ boundedWebdavResponses: true, ...options });
    const adoptionLine = (lines: ReturnType<typeof setup>['lines']) => (
      lines.find((line) => line.extra?.releaseCheck === 'v1.3.7/webdav-weak-etag-adopt')
    );

    it.each([['weak', 'W/"weak"'], ['missing', null]])(
      'with a %s ETag, records the cloud key without a PUT when the remote holds the local bytes',
      async (_kind, etag) => {
        const server = unversionedServer(etag, LOCAL);
        const { backends, memory, lines } = setupBounded({ core: server.core });
        memory.put(LOCAL_URI, LOCAL);

        const result = await backends.syncWebdavAttachments(withAttachment(fileAttachment()), webdavConfig, BASE_URL);

        expect(server.webdavGetFile).toHaveBeenCalledTimes(1);
        expect(server.webdavGetFile).toHaveBeenCalledWith(
          `${BASE_URL}/attachments/att-1.txt`, expect.objectContaining({ maxBytes: LOCAL.byteLength }),
        );
        expect(server.webdavPutFileVersioned).not.toHaveBeenCalled();
        expect(attachmentOf(result)?.cloudKey).toBe('attachments/att-1.txt');
        expect(adoptionLine(lines)?.extra).toEqual({ releaseCheck: 'v1.3.7/webdav-weak-etag-adopt', adopted: '1', refused: '0' });
      },
    );

    it('records an encrypted remote copy whose plaintext equals the local bytes', async () => {
      const { common } = setupBounded({ crypto: defaultSyncCryptoPrimitives, encryptionEnabled: true });
      const sealed = await common.sealAttachmentBytesForUpload(LOCAL, material, 'attachments/att-1.txt');
      const server = unversionedServer('W/"weak"', sealed);
      const { backends, memory } = setupBounded({ core: server.core, crypto: defaultSyncCryptoPrimitives, encryptionEnabled: true });
      memory.put(LOCAL_URI, LOCAL);

      const result = await backends.syncWebdavAttachments(withAttachment(fileAttachment()), webdavConfig, BASE_URL, undefined, { material });

      expect(server.webdavPutFileVersioned).not.toHaveBeenCalled();
      expect(attachmentOf(result)?.cloudKey).toBe('attachments/att-1.txt');
    });

    it.each([
      ['other bytes', REMOTE, undefined],
      ['the local bytes, unencrypted, while encryption is on', LOCAL, null],
      ['nothing any more (404)', null, '4'],
    ] as const)('keeps refusing, with the same error, when the remote holds %s', async (name, remote, contentLength) => {
      const encrypted = name.includes('encryption');
      const server = unversionedServer('W/"weak"', remote, contentLength);
      const { backends, memory, lines } = setupBounded({ core: server.core, crypto: defaultSyncCryptoPrimitives, encryptionEnabled: encrypted });
      memory.put(LOCAL_URI, LOCAL);

      const result = await backends.syncWebdavAttachments(
        withAttachment(fileAttachment()), webdavConfig, BASE_URL, undefined, encrypted ? { material } : {},
      );

      expect(server.webdavGetFile).toHaveBeenCalledTimes(1);
      expect(server.webdavPutFileVersioned).not.toHaveBeenCalled();
      expect(attachmentOf(result)?.cloudKey).toBeUndefined();
      expect(lines).toContainEqual(expect.objectContaining({
        level: 'warn', message: 'Failed to upload attachment att-1', extra: { error: REFUSAL },
      }));
      expect(adoptionLine(lines)?.extra).toMatchObject({ adopted: '0', refused: '1' });
    });

    it('stops retrying a never-uploaded attachment after three weak-ETag refusals, but keeps refusing a content replacement', async () => {
      const server = unversionedServer('W/"weak"', REMOTE);
      const { backends, memory } = setupBounded({ core: server.core });
      memory.put(LOCAL_URI, LOCAL);
      const fresh = withAttachment(fileAttachment());
      for (let sync = 0; sync < 4; sync += 1) await backends.syncWebdavAttachments(fresh, webdavConfig, BASE_URL);
      expect(server.core.webdavHeadFile).toHaveBeenCalledTimes(3);
      expect(findPendingAttachmentUploads(fresh)).toEqual([]);

      const replacement = withAttachment(fileAttachment({ id: 'att-2', cloudKey: 'attachments/att-2.txt', pendingContentUpload: true }));
      for (let sync = 0; sync < 4; sync += 1) await backends.syncWebdavAttachments(replacement, webdavConfig, BASE_URL);
      expect(findPendingAttachmentUploads(replacement)).toHaveLength(1);
    });

    it('does not download a remote copy whose stated size differs from the local file', async () => {
      const server = unversionedServer(null, LOCAL, String(LOCAL.byteLength + 1));
      const { backends, memory } = setupBounded({ core: server.core });
      memory.put(LOCAL_URI, LOCAL);

      const result = await backends.syncWebdavAttachments(withAttachment(fileAttachment()), webdavConfig, BASE_URL);

      expect(server.webdavGetFile).not.toHaveBeenCalled();
      expect(server.webdavPutFileVersioned).not.toHaveBeenCalled();
      expect(attachmentOf(result)?.cloudKey).toBeUndefined();
    });
    it('keeps refusing, without a GET, on a host whose transport cannot bound a response while receiving it (React Native)', async () => {
      const server = unversionedServer('W/"weak"', LOCAL);
      const { backends, memory, lines } = setup({ core: server.core });
      memory.put(LOCAL_URI, LOCAL);

      const result = await backends.syncWebdavAttachments(withAttachment(fileAttachment()), webdavConfig, BASE_URL);

      expect(server.webdavGetFile).not.toHaveBeenCalled();
      expect(server.webdavPutFileVersioned).not.toHaveBeenCalled();
      expect(attachmentOf(result)?.cloudKey).toBeUndefined();
      expect(lines).toContainEqual(expect.objectContaining({
        level: 'warn', message: 'Failed to upload attachment att-1', extra: { error: REFUSAL },
      }));
    });

    it('with encryption on and a stale recorded size, never records a plaintext remote copy', async () => {


      const plaintext = new Uint8Array(encryptedSyncArtifactByteLength(LOCAL.byteLength)).fill(5);
      const server = unversionedServer('W/"weak"', plaintext);
      const { backends, memory, lines } = setupBounded({ core: server.core, crypto: defaultSyncCryptoPrimitives, encryptionEnabled: true });
      memory.put(LOCAL_URI, plaintext);

      const result = await backends.syncWebdavAttachments(
        withAttachment(fileAttachment({ size: LOCAL.byteLength })), webdavConfig, BASE_URL, undefined, { material },
      );

      expect(server.webdavPutFileVersioned).not.toHaveBeenCalled();
      expect(attachmentOf(result)?.cloudKey).toBeUndefined();
      expect(adoptionLine(lines)?.extra).toMatchObject({ adopted: '0', refused: '1' });
    });

    it('measures the local file, not its recorded size: an encrypted copy of it is recorded', async () => {
      const { common } = setup({ crypto: defaultSyncCryptoPrimitives, encryptionEnabled: true });
      const sealed = await common.sealAttachmentBytesForUpload(LOCAL, material, 'attachments/att-1.txt');
      const server = unversionedServer('W/"weak"', sealed);
      const { backends, memory } = setupBounded({ core: server.core, crypto: defaultSyncCryptoPrimitives, encryptionEnabled: true });
      memory.put(LOCAL_URI, LOCAL);

      const result = await backends.syncWebdavAttachments(
        withAttachment(fileAttachment({ size: 1 })), webdavConfig, BASE_URL, undefined, { material },
      );

      expect(server.webdavGetFile).toHaveBeenCalledWith(
        `${BASE_URL}/attachments/att-1.txt`, expect.objectContaining({ maxBytes: sealed.byteLength }),
      );
      expect(server.webdavPutFileVersioned).not.toHaveBeenCalled();
      expect(attachmentOf(result)?.cloudKey).toBe('attachments/att-1.txt');
    });
  });

  it('streams a new upload but sends an overwrite through the checked byte PUT', async () => {
    const task = { uploadAsync: vi.fn(async () => ({ status: 201 })), cancelAsync: vi.fn(async () => undefined) };
    const createUploadTask = vi.fn(() => task);
    const webdavPutFileVersioned = vi.fn(async () => undefined);
    const remote = { exists: false, fingerprint: null, etag: null as string | null, lastModified: null, contentLength: null };
    const webdavConfirmUploadedFile = vi.fn(async () => ({ confirmed: true, redirected: false, status: 200 }));
    const { backends, memory } = setup({
      createUploadTask,
      core: {
        webdavMakeDirectory: vi.fn(async () => undefined),
        webdavHeadFile: vi.fn(async () => remote),
        webdavPutFileVersioned,
        webdavConfirmUploadedFile,
      },
    });
    memory.put(LOCAL_URI, LOCAL);

    const created = await backends.syncWebdavAttachments(withAttachment(fileAttachment()), webdavConfig, BASE_URL);
    expect(createUploadTask).toHaveBeenCalledTimes(1);
    expect(webdavConfirmUploadedFile).toHaveBeenCalledWith(
      `${BASE_URL}/attachments/att-1.txt`,
      LOCAL.byteLength,
      expect.objectContaining({ username: 'user', password: 'pw' }),
    );
    expect(webdavPutFileVersioned).not.toHaveBeenCalled();
    expect(attachmentOf(created)?.cloudKey).toBe('attachments/att-1.txt');

    Object.assign(remote, { exists: true, etag: '"v1"' });
    const replaced = await backends.syncWebdavAttachments(withAttachment(fileAttachment()), webdavConfig, BASE_URL);
    expect(createUploadTask).toHaveBeenCalledTimes(1);
    expect(webdavPutFileVersioned).toHaveBeenCalledWith(
      `${BASE_URL}/attachments/att-1.txt`,
      expect.any(ArrayBuffer),
      expect.any(String),
      '"v1"',
      expect.objectContaining({ username: 'user' }),
    );
    expect(attachmentOf(replaced)?.cloudKey).toBe('attachments/att-1.txt');
  });

  it('records a streamed upload only once a HEAD at the same URL finds its size', async () => {


    const task = { uploadAsync: vi.fn(async () => ({ status: 201 })), cancelAsync: vi.fn(async () => undefined) };
    const { backends, memory, lines } = setup({
      createUploadTask: () => task,
      core: {
        webdavMakeDirectory: vi.fn(async () => undefined),
        webdavHeadFile: vi.fn(async () => ({ exists: false, fingerprint: null, etag: null, lastModified: null, contentLength: null })),
        webdavPutFileVersioned: vi.fn(async () => undefined),
        webdavConfirmUploadedFile: vi.fn(async () => ({ confirmed: false, redirected: false, status: 404 })),
      },
    });
    memory.put(LOCAL_URI, LOCAL);
    const logs: LogPayload[] = [];
    setLogger((payload) => { logs.push(payload); });
    let result: AppData | false;
    try {
      result = await backends.syncWebdavAttachments(withAttachment(fileAttachment()), webdavConfig, BASE_URL);
    } finally {
      setLogger(consoleLogger);
    }

    expect(attachmentOf(result)?.cloudKey).toBeUndefined();
    expect(lines).toContainEqual(expect.objectContaining({
      level: 'warn',
      message: 'Failed to upload attachment att-1',
      extra: { error: 'fetch failed: unexpected redirect' },
    }));
    expect(logs).toEqual([expect.objectContaining({
      level: 'warn',
      context: { releaseCheck: 'v1.3.4/fetch-redirect-refused-upload', method: 'PUT', status: 404 },
    })]);
  });

  describe('after a redirected HEAD (a CDN for downloads, or a write redirect)', () => {
    const redirectedHead = { confirmed: false, redirected: true, status: 200 };
    const run = async (
      putResult: () => Promise<undefined>,
      proofAfterConflict = redirectedHead,
    ) => {
      const task = { uploadAsync: vi.fn(async () => ({ status: 201 })), cancelAsync: vi.fn(async () => undefined) };
      const webdavPutFileVersioned = vi.fn(putResult);
      const webdavConfirmUploadedFile = vi.fn()
        .mockResolvedValueOnce(redirectedHead)
        .mockResolvedValue(proofAfterConflict);
      const { backends, memory, lines } = setup({
        createUploadTask: () => task,
        core: {
          webdavMakeDirectory: vi.fn(async () => undefined),
          webdavHeadFile: vi.fn(async () => ({ exists: false, fingerprint: null, etag: null, lastModified: null, contentLength: null })),
          webdavPutFileVersioned,
          webdavConfirmUploadedFile,
        },
      });
      memory.put(LOCAL_URI, LOCAL);
      const logs: LogPayload[] = [];
      setLogger((payload) => { logs.push(payload); });
      let result: AppData | false;
      try {
        result = await backends.syncWebdavAttachments(withAttachment(fileAttachment()), webdavConfig, BASE_URL);
      } finally {
        setLogger(consoleLogger);
      }
      return { result, lines, logs, task, webdavPutFileVersioned, webdavConfirmUploadedFile };
    };
    const conflict = async (): Promise<undefined> => {
      throw new WebDavRemoteWriteConflictError(412);
    };

    it('falls back once to the checked byte PUT and records it', async () => {
      const { result, lines, task, webdavPutFileVersioned } = await run(async () => undefined);

      expect(task.uploadAsync).toHaveBeenCalledTimes(1);
      expect(webdavPutFileVersioned).toHaveBeenCalledTimes(1);
      expect(webdavPutFileVersioned).toHaveBeenCalledWith(
        `${BASE_URL}/attachments/att-1.txt`,
        expect.any(ArrayBuffer),
        expect.any(String),
        null,
        expect.objectContaining({ username: 'user' }),
      );
      expect(attachmentOf(result)?.cloudKey).toBe('attachments/att-1.txt');
      expect(lines).toContainEqual(expect.objectContaining({
        message: 'WebDAV streamed upload unproven after a redirected HEAD; sending it through the checked PUT',
        extra: { id: 'att-1', releaseCheck: 'v1.3.4/streamed-upload-head-fallback' },
      }));
    });

    it('records a 412 from that create-only PUT once a HEAD at the same URL finds the file', async () => {
      const { result, webdavPutFileVersioned, webdavConfirmUploadedFile } = await run(
        conflict,
        { confirmed: true, redirected: false, status: 200 },
      );

      expect(webdavPutFileVersioned).toHaveBeenCalledTimes(1);
      expect(webdavConfirmUploadedFile).toHaveBeenCalledTimes(2);
      expect(webdavConfirmUploadedFile).toHaveBeenLastCalledWith(
        `${BASE_URL}/attachments/att-1.txt`,
        LOCAL.byteLength,
        expect.objectContaining({ username: 'user' }),
      );
      expect(attachmentOf(result)?.cloudKey).toBe('attachments/att-1.txt');
    });

    it.each([
      ['the HEAD is redirected again', redirectedHead],
      ['the HEAD finds another size (another writer created it)', { confirmed: false, redirected: false, status: 200 }],
      ['the HEAD finds no file', { confirmed: false, redirected: false, status: 404 }],
    ])('keeps a 412 unsynced for a retry when %s', async (_case, proof) => {

      const { result, lines, logs } = await run(conflict, proof);

      expect(attachmentOf(result)?.cloudKey).toBeUndefined();
      expect(lines).toContainEqual(expect.objectContaining({
        message: 'Failed to upload attachment att-1',
        extra: { error: 'fetch failed: unexpected redirect' },
      }));
      expect(logs).toContainEqual(expect.objectContaining({
        level: 'warn',
        context: { releaseCheck: 'v1.3.4/fetch-redirect-refused-upload', method: 'PUT', status: proof.status },
      }));
    });

    it('fails the upload only when the byte PUT is refused', async () => {
      const { result, lines } = await run(async () => {
        throw new TypeError('fetch failed: unexpected redirect');
      });

      expect(attachmentOf(result)?.cloudKey).toBeUndefined();
      expect(lines).toContainEqual(expect.objectContaining({
        message: 'Failed to upload attachment att-1',
        extra: { error: 'fetch failed: unexpected redirect' },
      }));
    });
  });

  it.each([
    ['missing local', undefined], ['missing local', 404], ['missing local', 429],
    ['remote winner', undefined], ['remote winner', 404], ['remote winner', 429],
  ] as const)('skips a %s download over the host cap on this device and keeps the row, even with status %s', async (target, status) => {
    const error = Object.assign(new TypeError('Response exceeds the 8 byte download limit'), {
      code: 'response-too-large', limitBytes: 8, status,
    });
    const webdavGetFile = vi.fn(async (): Promise<ArrayBuffer> => { throw error; });
    const { backends, memory, files, common, installer, lines } = setup({
      core: { webdavFileExists: async () => true, webdavGetFile },
    });
    if (target === 'remote winner') memory.put(LOCAL_URI, LOCAL);
    const input = withAttachment(fileAttachment({
      cloudKey: 'attachments/att-1.txt', fileHash: (await computeSha256Hex(REMOTE))!,
    }));
    const before = structuredClone(input);
    const open = vi.spyOn(common, 'openAttachmentBytesFromDownload');
    const install = vi.spyOn(common, 'installAttachmentDownloadBytes');
    const backoff = vi.spyOn(files, 'setWebdavDownloadBackoff');
    const onDownloadBlocked = vi.fn();
    const options = { phase: 'post-merge' as const, onDownloadBlocked };

    const first = await backends.syncWebdavAttachments(input, webdavConfig, BASE_URL, undefined, options);
    const second = await backends.syncWebdavAttachments(input, webdavConfig, BASE_URL, undefined, options);

    expect(webdavGetFile).toHaveBeenCalledTimes(1);
    expect(getAttachmentUploadNoteKey(input.tasks[0].attachments![0])).toBe('attachments.tooLargeToDownload');
    expect(onDownloadBlocked).toHaveBeenCalledTimes(1);
    expect(backoff).toHaveBeenCalledExactlyOnceWith('att-1', error);
    expect(files.getWebdavDownloadBackoff('att-1')).toBeGreaterThan(Date.now() + 10 * 60_000);
    expect(input).toEqual(before);
    for (const result of [first, second]) {
      const row = attachmentOf(result) ?? before.tasks[0].attachments![0]!;
      expect(row).toMatchObject({ cloudKey: 'attachments/att-1.txt', fileHash: before.tasks[0].attachments![0]!.fileHash });
      expect(row.deletedAt).toBeUndefined();
    }
    if (target === 'remote winner') expect(memory.read(LOCAL_URI)).toEqual(LOCAL);
    else expect(memory.files.has(LOCAL_URI)).toBe(false);
    expect(open).not.toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();
    expect(installer.installAttachmentFileGeneration).not.toHaveBeenCalled();
    expect(memory.calls.filter((call) => /^(writeBytes|copy|move|delete) /.test(call))).toEqual([]);
    expect(lines.filter((line) => line.extra?.releaseCheck === 'v1.3.5/webdav-host-download-limit')).toEqual([{
      level: 'warn', message: 'Attachment download skipped on this device: the file is over the host size limit',
      extra: { releaseCheck: 'v1.3.5/webdav-host-download-limit', operation: 'download', outcome: 'blocked', id: 'att-1' },
    }]);
  });

  it('keeps ordinary RN reader oversize on the existing recoverable download path', async () => {
    const error = new ResponseTooLargeError(8);
    const { backends, files, lines } = setup({
      core: { webdavGetFile: async () => { throw error; } },
    });
    const backoff = vi.spyOn(files, 'setWebdavDownloadBackoff');
    const input = withAttachment(fileAttachment({ cloudKey: 'attachments/att-1.txt', localStatus: 'missing' }));
    const before = structuredClone(input);

    await expect(backends.syncWebdavAttachments(input, webdavConfig, BASE_URL)).resolves.toBe(false);

    expect(input).toEqual(before);
    expect(backoff).toHaveBeenCalledWith('att-1', error);
    expect(lines.some((line) => line.extra?.releaseCheck === 'v1.3.5/webdav-host-download-limit')).toBe(false);
  });

  it.each(['MKCOL', 'upload HEAD', 'PUT'] as const)('does not swallow a capped %s reply inside upload handling', async (method) => {
    const error = Object.assign(new TypeError('network timeout'), { code: 'response-too-large', limitBytes: 8, status: 429 });
    const webdavMakeDirectory = vi.fn(async () => { if (method === 'MKCOL') throw error; });
    const webdavHeadFile = vi.fn(async () => {
      if (method === 'upload HEAD') throw error;
      return { exists: false, fingerprint: null, etag: null, lastModified: null, contentLength: null };
    });
    const webdavPutFileVersioned = vi.fn(async () => { throw error; });
    const { backends, memory } = setup({ core: { webdavMakeDirectory, webdavHeadFile, webdavPutFileVersioned } });
    memory.put(LOCAL_URI, LOCAL);
    const input = withAttachment(fileAttachment());
    const before = structuredClone(input);

    await expect(backends.syncWebdavAttachments(input, webdavConfig, BASE_URL)).rejects.toBe(error);

    expect(input).toEqual(before);
    expect(memory.read(LOCAL_URI)).toEqual(LOCAL);
    expect(webdavPutFileVersioned).toHaveBeenCalledTimes(method === 'PUT' ? 1 : 0);
  });

  it('drops accumulated presence patches when a later probe hits the host cap', async () => {
    const error = Object.assign(new TypeError('refused'), { code: 'response-too-large', limitBytes: 8 });
    const probe = vi.fn().mockResolvedValueOnce(false).mockRejectedValueOnce(error);
    const { backends, memory } = setup({ core: { webdavFileExists: probe } });
    memory.put(LOCAL_URI, LOCAL);
    memory.put(`${MANAGED}att-2.txt`, LOCAL);
    const input = withAttachment(fileAttachment({ cloudKey: 'attachments/att-1.txt' }));
    input.tasks[0].attachments!.push(fileAttachment({ id: 'att-2', uri: `${MANAGED}att-2.txt`, cloudKey: 'attachments/att-2.txt' }));
    const before = structuredClone(input);

    await expect(backends.syncWebdavAttachments(input, webdavConfig, BASE_URL)).rejects.toBe(error);

    expect(probe).toHaveBeenCalledTimes(2);
    expect(input).toEqual(before);
    expect(memory.read(LOCAL_URI)).toEqual(LOCAL);
    expect(memory.read(`${MANAGED}att-2.txt`)).toEqual(LOCAL);
  });

  it('does not use the streamed 412 fallback after a coded PUT response cap', async () => {
    const error = Object.assign(new TypeError('refused'), { code: 'response-too-large', limitBytes: 8, status: 412 });
    const confirm = vi.fn(async () => ({ confirmed: false, redirected: true, status: 200 }));
    const { backends, memory } = setup({
      createUploadTask: () => ({ uploadAsync: async () => ({ status: 201 }), cancelAsync: async () => undefined }),
      core: {
        webdavMakeDirectory: async () => undefined,
        webdavHeadFile: async () => ({ exists: false, fingerprint: null, etag: null, lastModified: null, contentLength: null }),
        webdavConfirmUploadedFile: confirm,
        webdavPutFileVersioned: async () => { throw error; },
      },
    });
    memory.put(LOCAL_URI, LOCAL);
    const input = withAttachment(fileAttachment());
    const before = structuredClone(input);

    await expect(backends.syncWebdavAttachments(input, webdavConfig, BASE_URL)).rejects.toBe(error);

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(input).toEqual(before);
    expect(memory.read(LOCAL_URI)).toEqual(LOCAL);
  });

  describe('design D9b W7: hash-checked download reuse and one transfer per cycle', () => {
    const remoteOnly = async (bytes: Uint8Array | null) => fileAttachment({
      uri: undefined, localStatus: 'missing', cloudKey: 'attachments/att-1.txt',
      ...(bytes ? { fileHash: (await computeSha256Hex(bytes))! } : {}),
    });

    it('adopts a file at the download target whose native hash matches, with zero GETs', async () => {
      const webdavGetFile = vi.fn(async () => toArrayBuffer(REMOTE));
      const env = setup({ core: { webdavGetFile } });
      nativeHash(env);
      env.memory.put(LOCAL_URI, REMOTE);
      const attachment = attachmentOf(await env.backends.syncWebdavAttachments(withAttachment(await remoteOnly(REMOTE)), webdavConfig, BASE_URL));
      expect(webdavGetFile).not.toHaveBeenCalled();
      expect(attachment).toMatchObject({ uri: LOCAL_URI, localStatus: 'available' });
      expect(env.lines.some((line) => line.message === 'Attachment download reused a verified local file'
        && line.extra?.releaseCheck === 'v1.3.7/attachment-download-reuse' && line.extra?.attachmentId === 'att-1')).toBe(true);
    });

    it('never adopts a file whose hash differs, and never adopts for a hashless attachment', async () => {
      for (const [bytes, local] of [[REMOTE, LOCAL], [null, REMOTE]] as const) {
        const webdavGetFile = vi.fn(async () => toArrayBuffer(REMOTE));
        const env = setup({ core: { webdavGetFile } });
        nativeHash(env);
        env.memory.put(LOCAL_URI, local);
        await env.backends.syncWebdavAttachments(withAttachment(await remoteOnly(bytes)), webdavConfig, BASE_URL);

        expect(webdavGetFile).toHaveBeenCalledTimes(1);

        if (bytes === null) expect(env.installer.hashAttachmentFileGeneration).not.toHaveBeenCalled();
      }
    });

    it('makes one PUT per attachment across the phases of one cycle, one more the next cycle, and one for new content', async () => {
      let stored = 0;
      const requests = stubWebdavServer(() => { stored += 1; return new Response(null, { status: 500 }); });
      const env = setup();
      env.memory.put(LOCAL_URI, LOCAL);
      const data = withAttachment(fileAttachment({ fileHash: (await computeSha256Hex(LOCAL))! }));
      const puts = () => requests.filter((request) => request.method === 'PUT').length;


      const cycle = createAttachmentTransferAdmission();
      await env.backends.syncWebdavAttachments(data, webdavConfig, BASE_URL, undefined, { phase: 'post-merge', transferAdmission: cycle });
      await env.backends.syncWebdavAttachments(data, webdavConfig, BASE_URL, undefined, { phase: 'post-merge', transferAdmission: cycle });
      expect(puts()).toBe(1);

      const next = createAttachmentTransferAdmission();
      await env.backends.syncWebdavAttachments(data, webdavConfig, BASE_URL, undefined, { phase: 'post-merge', transferAdmission: next });
      await env.backends.syncWebdavAttachments(data, webdavConfig, BASE_URL, undefined, { phase: 'post-merge', transferAdmission: next });
      expect(puts()).toBe(2);

      env.memory.put(LOCAL_URI, REMOTE);
      const edited = withAttachment(fileAttachment({ fileHash: (await computeSha256Hex(REMOTE))! }));
      await env.backends.syncWebdavAttachments(edited, webdavConfig, BASE_URL, undefined, { phase: 'post-merge', transferAdmission: next });
      expect(puts()).toBe(3);
      expect(stored).toBe(3);
    });
  });

  describe('a WebDAV upload that failed before', () => {
    beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); clearAttachmentUploadGiveUps(); });
    afterEach(() => { vi.useRealTimers(); clearAttachmentUploadGiveUps(); });

    const createUploads = (stream: boolean, onPut?: () => void) => {
      let status = 500;
      let tries = 0;
      const requests = stubWebdavServer(() => {
        onPut?.();
        return new Response(null, { status });
      });
      const uploadAsync = async () => { tries += 1; return { status }; };
      const env = setup({ core: { withRetry }, ...(stream ? { createUploadTask: () => ({ uploadAsync }) } : {}) });
      env.memory.put(LOCAL_URI, LOCAL);
      const sync = async (fields: Partial<Attachment> = {}, signal?: AbortSignal) => {
        const count = () => tries + requests.filter((request) => request.method === 'PUT').length;
        const before = count();
        const run = env.backends.syncWebdavAttachments(withAttachment(fileAttachment(fields)), webdavConfig, BASE_URL, signal).catch((error) => error);
        let ended = false;
        void run.then(() => { ended = true; });
        while (!ended) {
          await vi.advanceTimersByTimeAsync(1000);
          await new Promise((resolve) => { setImmediate(resolve); });
        }
        await run;
        return count() - before;
      };
      const retryLines = () => env.lines.filter((line) => line.message === 'Retrying WebDAV attachment upload').length;
      return { sync, retryLines, setStatus: (next: number) => { status = next; } };
    };

    it.each([['streamed', true], ['buffered', false]] as const)('gets one try in the next sync, and five again after an edit (%s)', async (_name, stream) => {
      const { sync, retryLines, setStatus } = createUploads(stream);

      expect(await sync()).toBe(5);
      expect(retryLines()).toBe(4);
      expect(await sync()).toBe(1);
      expect(await sync()).toBe(1);
      expect(retryLines()).toBe(4);
      expect(await sync({ contentRev: 1 })).toBe(5);
      clearAttachmentUploadGiveUps();
      expect(await sync({ contentRev: 1 })).toBe(5);
      setStatus(201);
      expect(await sync({ contentRev: 1 })).toBeGreaterThan(0);
    });

    it('gets one try after a sync that a new change ended during the first pause', async () => {
      const controller = new AbortController();
      const { sync } = createUploads(false, () => { setTimeout(() => controller.abort(), 500); });

      expect(await sync({}, controller.signal)).toBeLessThan(5);
      expect(await sync()).toBe(1);
    });
  });

  it('keeps a missing WebDAV row and remote identity, backs off, then recovers after expiry', async () => {
    const webdavGetFile = vi.fn<MobileAttachmentBackendsCoreFunctions['webdavGetFile']>()
      .mockRejectedValueOnce(httpError(404)).mockResolvedValue(toArrayBuffer(REMOTE));
    const { backends, files, memory, lines } = setup({ core: { webdavGetFile } });
    const original = fileAttachment({ cloudKey: 'attachments/att-1.txt', fileHash: (await computeSha256Hex(REMOTE))! });
    const data = withAttachment(original);
    const before = structuredClone(data);

    const result = await backends.syncWebdavAttachments(data, webdavConfig, BASE_URL);
    const missing = attachmentOf(result)!;
    expect(missing).toEqual({ ...original, localStatus: 'missing' });
    expect(data).toEqual(before);
    const peer = mergeAppData(withAttachment(original), withAttachment(missing));
    expect(peer.tasks[0].attachments?.[0]).toMatchObject({ cloudKey: original.cloudKey, fileHash: original.fileHash });
    expect(peer.tasks[0].attachments?.[0].deletedAt).toBeUndefined();
    expect(files.getWebdavDownloadBackoff(original.id)).toBeGreaterThan(Date.now());
    expect(lines).toContainEqual(expect.objectContaining({
      message: 'WebDAV attachment not found (404); row kept',
      extra: { id: original.id, releaseCheck: 'v1.3.8/attachment-not-found-kept' },
    }));
    expect(await backends.syncWebdavAttachments(withAttachment(missing), webdavConfig, BASE_URL)).toBe(false);
    expect(webdavGetFile).toHaveBeenCalledTimes(1);
    expect(await files.hasPendingAttachmentSyncWork(withAttachment(missing))).toBe(false);

    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 16 * 60_000);
    try {
      const recovered = attachmentOf(await backends.syncWebdavAttachments(withAttachment(missing), webdavConfig, BASE_URL));
      expect(recovered).toMatchObject({ cloudKey: original.cloudKey, fileHash: original.fileHash, localStatus: 'available' });
      expect(recovered?.deletedAt).toBeUndefined();
      expect(memory.read(LOCAL_URI)).toEqual(REMOTE);
      expect(files.getWebdavDownloadBackoff(original.id)).toBeNull();
    } finally {
      clock.mockRestore();
    }
  });

  it.each(['webdav', 'dropbox'] as const)('backed-off %s rows leave download slots for the next live file', async (backend) => {
    const download = vi.fn(async () => toArrayBuffer(REMOTE));
    const { backends, files } = setup({ core: { webdavGetFile: download, downloadDropboxFile: download } });
    const attachments = Array.from({ length: 11 }, (_, index) => fileAttachment({
      id: `att-${index}`, uri: '', localStatus: 'missing', cloudKey: `attachments/att-${index}.txt`,
    }));
    for (const attachment of attachments.slice(0, 10)) files.setWebdavDownloadBackoff(attachment.id, { status: 404 });
    const data = withAttachment(attachments[0]);
    data.tasks[0].attachments = attachments;
    const result = backend === 'webdav'
      ? await backends.syncWebdavAttachments(data, webdavConfig, BASE_URL)
      : await backends.syncDropboxAttachments(data, 'app-key', fetch, { resolveAccessToken: async () => 'token' });
    expect(download).toHaveBeenCalledTimes(1);
    expect(result && result.tasks[0].attachments?.[10]).toMatchObject({ localStatus: 'available', cloudKey: 'attachments/att-10.txt' });
  });

  it('selected WebDAV recovery clears stale backoff before a newer generation arrives while daily reconciliation is idle', async () => {
    const webdavGetFile = vi.fn<MobileAttachmentBackendsCoreFunctions['webdavGetFile']>()
      .mockRejectedValueOnce(httpError(404)).mockResolvedValue(toArrayBuffer(LOCAL));
    const env = setup({ core: { webdavFileExists: async () => true, webdavGetFile } });
    await env.storage.setItem(SYNC_BACKEND_KEY, 'webdav');
    await env.storage.setItem(WEBDAV_URL_KEY, webdavConfig.url);
    await env.storage.setItem(WEBDAV_USERNAME_KEY, webdavConfig.username);
    const availability = createMobileAttachmentAvailability({ files: env.files, common: env.common, storage: env.storage,
      encryption: { getSyncEncryptionMaterial: async () => null }, getDropboxClientId: async () => '',
      core: { isSandboxMode: () => false, withRetry: operation => operation(), webdavGetFile } });
    const original = fileAttachment({ uri: '', localStatus: 'missing', cloudKey: 'attachments/att-1.txt', fileHash: (await computeSha256Hex(LOCAL))! });
    expect(await env.backends.syncWebdavAttachments(withAttachment(original), webdavConfig, BASE_URL)).toBe(false);
    expect(await env.files.isAttachmentPresenceReconciliationDue()).toBe(false);
    const selected = await availability.ensureAttachmentAvailableDetailed(original);
    if (selected.status !== 'available') throw new Error('Expected selected WebDAV recovery');
    expect(env.files.getWebdavDownloadBackoff(original.id)).toBeNull();
    await env.backends.syncWebdavAttachments(withAttachment(selected.attachment), webdavConfig, BASE_URL, undefined, { phase: 'post-merge' });
    webdavGetFile.mockResolvedValue(toArrayBuffer(REMOTE));
    const winner = { ...selected.attachment, fileHash: (await computeSha256Hex(REMOTE))!, contentRev: 2, contentMtimeMs: undefined, contentSize: undefined };
    await env.backends.syncWebdavAttachments(withAttachment(winner), webdavConfig, BASE_URL, undefined, { phase: 'post-merge' });
    expect(webdavGetFile).toHaveBeenCalledTimes(3);
    expect(env.memory.read(LOCAL_URI)).toEqual(REMOTE);
  });

  it.each([false, true])('verified current WebDAV bytes release old backoff only outside activation even when reconciliation is idle (%s)', async activationProbe => {
    const webdavGetFile = vi.fn(async () => toArrayBuffer(REMOTE));
    const env = setup({ core: { webdavFileExists: async () => true, webdavGetFile } });
    env.memory.put(LOCAL_URI, LOCAL);
    await env.files.markAttachmentPresenceReconciled();
    env.files.setWebdavDownloadBackoff('att-1', { status: 404 });
    const blockedUntil = env.files.getWebdavDownloadBackoff('att-1');
    const current = fileAttachment({ cloudKey: 'attachments/att-1.txt', fileHash: (await computeSha256Hex(LOCAL))!, contentRev: 1 });
    await env.backends.syncWebdavAttachments(withAttachment(current), webdavConfig, BASE_URL, undefined, { phase: 'post-merge', activationProbe });
    expect(webdavGetFile).not.toHaveBeenCalled();
    expect(env.files.getWebdavDownloadBackoff(current.id)).toBe(activationProbe ? blockedUntil : null);
    if (!activationProbe) {
      const winner = { ...current, fileHash: (await computeSha256Hex(REMOTE))!, contentRev: 2 };
      await env.backends.syncWebdavAttachments(withAttachment(winner), webdavConfig, BASE_URL, undefined, { phase: 'post-merge' });
      expect(webdavGetFile).toHaveBeenCalledTimes(1);
      expect(env.memory.read(LOCAL_URI)).toEqual(REMOTE);
    }
  });

  it('a missing WebDAV remote winner keeps backoff even when stale local bytes remain', async () => {
    const webdavGetFile = vi.fn(async (): Promise<ArrayBuffer> => { throw httpError(404); });
    const env = setup({ core: { webdavFileExists: async () => true, webdavGetFile } });
    env.memory.put(LOCAL_URI, LOCAL);
    await env.files.markAttachmentPresenceReconciled();
    const winner = fileAttachment({ cloudKey: 'attachments/att-1.txt', fileHash: (await computeSha256Hex(REMOTE))!, contentRev: 2 });
    await env.backends.syncWebdavAttachments(withAttachment(winner), webdavConfig, BASE_URL, undefined, { phase: 'post-merge' });
    const blockedUntil = env.files.getWebdavDownloadBackoff(winner.id);
    expect(blockedUntil).toBeGreaterThan(Date.now());
    await env.backends.syncWebdavAttachments(withAttachment(winner), webdavConfig, BASE_URL, undefined, { phase: 'post-merge' });
    expect(webdavGetFile).toHaveBeenCalledTimes(1);
    expect(env.files.getWebdavDownloadBackoff(winner.id)).toBe(blockedUntil);
    expect(env.memory.read(LOCAL_URI)).toEqual(LOCAL);
  });

  it.each([404, 500])('a WebDAV activation probe bypasses existing backoff and never changes it on %s', async (status) => {
    const webdavGetFile = vi.fn(async (): Promise<ArrayBuffer> => { throw httpError(status); });
    const { backends, files } = setup({ core: { webdavGetFile } });
    files.setWebdavDownloadBackoff('att-1', { status: 404 });
    const blockedUntil = files.getWebdavDownloadBackoff('att-1');
    const original = fileAttachment({ cloudKey: 'attachments/att-1.txt', localStatus: 'missing' });
    const result = await backends.syncWebdavAttachments(withAttachment(original), webdavConfig, BASE_URL, undefined, { activationProbe: true });
    expect(webdavGetFile).toHaveBeenCalledTimes(1);
    expect(files.getWebdavDownloadBackoff('att-1')).toBe(blockedUntil);
    if (status === 404) expect(attachmentOf(result)?.deletedAt).toBeTruthy();
    else expect(result).toBe(false);
    expect(original.deletedAt).toBeUndefined();
  });

  it('a deliberate deletion remains deleted and never requests remote bytes', async () => {
    const webdavGetFile = vi.fn(async () => toArrayBuffer(REMOTE));
    const { backends } = setup({ core: { webdavGetFile } });
    const data = withAttachment(fileAttachment({ cloudKey: 'attachments/att-1.txt', deletedAt: now }));
    expect(await backends.syncWebdavAttachments(data, webdavConfig, BASE_URL)).toBe(false);
    expect(data.tasks[0].attachments?.[0].deletedAt).toBe(now);
    expect(webdavGetFile).not.toHaveBeenCalled();
  });

  it('keeps the local bytes when a remote-winner download fails', async () => {
    const webdavGetFile = vi.fn(async (): Promise<ArrayBuffer> => { throw httpError(500); });
    const { backends, memory } = setup({
      core: { webdavFileExists: vi.fn(async () => true), webdavGetFile },
    });
    memory.put(LOCAL_URI, LOCAL);
    const attachment = fileAttachment({
      cloudKey: 'attachments/att-1.txt',
      fileHash: (await computeSha256Hex(REMOTE))!,
    });

    await backends.syncWebdavAttachments(withAttachment(attachment), webdavConfig, BASE_URL, undefined, {
      phase: 'post-merge',
    });

    expect(webdavGetFile).toHaveBeenCalledTimes(1);
    expect(memory.read(LOCAL_URI)).toEqual(LOCAL);
    expect(memory.calls.filter((call) => call.startsWith('delete') && call.includes('att-1.txt'))).toEqual([]);
  });
});

describe('self-hosted cloud attachment pass', () => {
  const cloudConfig = { url: 'https://cloud.example.com/v1/data', token: 'secret' };

  afterEach(() => vi.unstubAllGlobals());

  it('uploads a row the previous backend refused three times during the activation probe', async () => {
    const cloudPutFile = vi.fn(async () => undefined);
    const { backends, memory } = setup({ core: { cloudAttachmentExists: async () => false, cloudPutFile } });
    memory.put(LOCAL_URI, LOCAL);
    const input = withAttachment(fileAttachment());
    const held = input.tasks[0]!.attachments![0]!;
    for (let attempt = 0; attempt < 3; attempt += 1) recordNeverUploadedAttachmentRefusal(held);

    const result = await backends.syncCloudAttachments(input, cloudConfig, BASE_URL, { activationProbe: true, phase: 'post-merge' });

    expect(cloudPutFile).toHaveBeenCalledTimes(1);
    expect(attachmentOf(result)?.cloudKey).toBe('attachments/att-1.txt');
  });

  it.each([true, false])('moves every outside file during the activation probe (%s) and at most three in a normal pass', async (activationProbe) => {
    const cloudPutFile = vi.fn(async () => undefined);
    const { backends, memory } = setup({ core: { cloudAttachmentExists: async () => false, cloudPutFile } });
    const ids = ['att-1', 'att-2', 'att-3', 'att-4', 'att-5'];
    const outside = (id: string) => `file:///var/mobile/Containers/Data/Application/old-container/Documents/attachments/${id}.txt`;
    for (const id of ids) memory.put(outside(id), LOCAL);
    const input = withAttachment(fileAttachment());
    input.tasks[0]!.attachments = ids.map((id) => fileAttachment({ id, title: `${id}.txt`, uri: outside(id) }));

    const result = await backends.syncCloudAttachments(input, cloudConfig, BASE_URL, { activationProbe, phase: 'post-merge' });

    const attachments = result === false ? [] : result.tasks[0]!.attachments ?? [];
    const moved = attachments.filter((attachment) => attachment.uri === `${MANAGED}${attachment.id}.txt`);
    expect(moved.map((attachment) => attachment.id)).toEqual(activationProbe ? ids : ids.slice(0, 3));
    expect(moved.every((attachment) => attachment.cloudKey === `attachments/${attachment.id}.txt` && attachment.localStatus === 'available')).toBe(true);
    expect(cloudPutFile).toHaveBeenCalledTimes(moved.length);
  });

  it.each([
    ['candidate', undefined], ['candidate', 404], ['candidate', 429],
    ['winner', undefined], ['winner', 404], ['winner', 429],
  ] as const)('skips a Cloud %s GET over the host cap on this device and keeps the row, even with status %s', async (target, status) => {
    const failure = Object.assign(new TypeError('network failed at private URL with token and filename'), {
      code: 'response-too-large', limitBytes: 8, status,
    });
    const cloudGetFile = vi.fn(async (): Promise<ArrayBuffer> => { throw failure; });
    const cloudPutFile = vi.fn(async () => undefined);
    const { backends, memory, files, common, installer, lines } = setup({
      core: { cloudAttachmentExists: async () => true, cloudGetFile, cloudPutFile },
    });
    if (target === 'winner') memory.put(LOCAL_URI, LOCAL);
    const input = withAttachment(fileAttachment({
      cloudKey: 'attachments/att-1.txt', fileHash: (await computeSha256Hex(REMOTE))!,
      ...(target === 'candidate' ? { uri: '', localStatus: 'missing' } : {}),
    }));
    const before = structuredClone(input);
    const install = vi.spyOn(common, 'installAttachmentDownloadBytes');
    const onDownloadBlocked = vi.fn();
    const options = { phase: 'post-merge' as const, activationProbe: target === 'candidate', onDownloadBlocked };

    const first = await backends.syncCloudAttachments(input, cloudConfig, BASE_URL, options);
    const second = await backends.syncCloudAttachments(input, cloudConfig, BASE_URL, options);

    expect(cloudGetFile).toHaveBeenCalledTimes(target === 'winner' ? 1 : 2);
    expect(onDownloadBlocked).toHaveBeenCalledTimes(target === 'winner' ? 1 : 2);
    expect(files.getWebdavDownloadBackoff('att-1') !== null).toBe(target === 'winner');
    expect(cloudPutFile).not.toHaveBeenCalled();
    expect(input).toEqual(before);
    for (const result of [first, second]) {
      const row = attachmentOf(result) ?? before.tasks[0].attachments![0]!;
      expect(row).toMatchObject({ cloudKey: 'attachments/att-1.txt', fileHash: before.tasks[0].attachments![0]!.fileHash });
      expect(row.deletedAt).toBeUndefined();
    }
    expect([...memory.files.keys()]).toEqual(target === 'winner' ? [LOCAL_URI] : []);
    if (target === 'winner') expect(memory.read(LOCAL_URI)).toEqual(LOCAL);
    expect(install).not.toHaveBeenCalled();
    expect(installer.installAttachmentFileGeneration).not.toHaveBeenCalled();
    expect(lines.filter((line) => line.extra?.releaseCheck === 'v1.3.5/cloud-host-response-limit')[0]).toEqual({
      level: 'warn', message: 'Attachment download skipped on this device: the file is over the host size limit',
      extra: { releaseCheck: 'v1.3.5/cloud-host-response-limit', operation: 'download', outcome: 'blocked', id: 'att-1' },
    });
  });

  it('skips a capped Cloud download when the diagnostic sink throws', async () => {
    const failure = Object.assign(new Error('private transport text'), { code: 'response-too-large', limitBytes: 8 });
    const { backends, files } = setup({ core: {
      cloudAttachmentExists: async () => true,
      cloudGetFile: async () => { throw failure; },
    } });
    const diagnostic = vi.spyOn(files, 'logAttachmentWarn').mockImplementation(() => { throw new Error('sink unavailable'); });
    const onDownloadBlocked = vi.fn();

    await expect(backends.syncCloudAttachments(withAttachment(fileAttachment({
      uri: '', localStatus: 'missing', cloudKey: 'attachments/att-1.txt',
    })), cloudConfig, BASE_URL, { activationProbe: true, phase: 'post-merge', onDownloadBlocked })).resolves.toBe(false);

    expect(onDownloadBlocked).toHaveBeenCalledTimes(1);
    expect(diagnostic).toHaveBeenCalledWith('Attachment download skipped on this device: the file is over the host size limit', undefined, {
      releaseCheck: 'v1.3.5/cloud-host-response-limit', operation: 'download', outcome: 'blocked', id: 'att-1',
    });
  });

  it('keeps an uncoded RN reader limit on the ordinary candidate warning path', async () => {
    const { backends, lines } = setup({ core: {
      cloudAttachmentExists: async () => true,
      cloudGetFile: async () => { throw new ResponseTooLargeError(8); },
    } });
    const input = withAttachment(fileAttachment({ uri: '', localStatus: 'missing', cloudKey: 'attachments/att-1.txt' }));

    await expect(backends.syncCloudAttachments(input, cloudConfig, BASE_URL, {
      activationProbe: true, phase: 'post-merge',
    })).resolves.toBe(false);

    expect(lines).toContainEqual(expect.objectContaining({ message: 'Failed to prove candidate attachment att-1' }));
    expect(lines.some((line) => line.extra?.releaseCheck === 'v1.3.5/cloud-host-response-limit')).toBe(false);
  });

  it.each([false, true])('does not acknowledge a capped Cloud PUT reply or classify it as a source 413 (pending=%s)', async (pending) => {
    const failure = Object.assign(new Error('HTTP 413 private response text'), {
      code: 'response-too-large', limitBytes: 8, status: 413,
    });
    const cloudPutFile = vi.fn<MobileAttachmentBackendsCoreFunctions['cloudPutFile']>(async () => { throw failure; });
    const { backends, memory, files, lines } = setup({ core: { cloudPutFile, cloudAttachmentExists: async () => true } });
    memory.put(LOCAL_URI, LOCAL);
    const input = withAttachment(fileAttachment(pending ? {
      cloudKey: 'attachments/att-1.txt', pendingContentUpload: true, fileHash: (await computeSha256Hex(LOCAL))!,
    } : {}));
    const before = structuredClone(input);
    const refuseSource = vi.spyOn(files.uploadFailures, 'recordFailure');
    const acknowledge = vi.spyOn(files.uploadFailures, 'succeeded');

    await expect(backends.syncCloudAttachments(input, cloudConfig, BASE_URL, { phase: 'post-merge' })).rejects.toBe(failure);

    expect(cloudPutFile).toHaveBeenCalledTimes(1);
    expect(input).toEqual(before);
    expect(refuseSource).not.toHaveBeenCalled();
    expect(acknowledge).not.toHaveBeenCalled();
    expect(memory.read(LOCAL_URI)).toEqual(LOCAL);
    expect([...memory.files.keys()]).toEqual([LOCAL_URI]);
    expect(memory.calls.filter((call) => call.startsWith('delete '))).toEqual([expect.stringContaining('mindwtr-upload-')]);
    expect(lines.filter((line) => line.level === 'warn')).toEqual([{
      level: 'warn', message: 'Cloud host response limit refused',
      extra: { releaseCheck: 'v1.3.5/cloud-host-response-limit', operation: 'response', outcome: 'refused' },
    }]);

    cloudPutFile.mockResolvedValueOnce(undefined);
    const retried = await backends.syncCloudAttachments(input, cloudConfig, BASE_URL, { phase: 'post-merge' });
    expect(cloudPutFile).toHaveBeenCalledTimes(2);
    expect(attachmentOf(retried)).toMatchObject({ cloudKey: 'attachments/att-1.txt', fileHash: await computeSha256Hex(LOCAL) });
    expect(attachmentOf(retried)?.pendingContentUpload).toBeUndefined();
    expect(input).toEqual(before);
    expect(refuseSource).not.toHaveBeenCalled();
    expect(acknowledge).toHaveBeenCalledTimes(1);
  });

  it('retains an earlier successful Cloud PUT without folding either upload when the next reply is capped', async () => {
    const failure = Object.assign(new Error('private response text'), { code: 'response-too-large', limitBytes: 8 });
    const accepted: string[] = [];
    const cloudPutFile = vi.fn(async (url: string) => {
      accepted.push(url);
      if (accepted.length === 2) throw failure;
    });
    const { backends, memory, files } = setup({ core: { cloudPutFile } });
    const secondUri = `${MANAGED}att-2.txt`;
    memory.put(LOCAL_URI, LOCAL);
    memory.put(secondUri, REMOTE);
    const input = withAttachment(fileAttachment());
    input.tasks[0].attachments!.push(fileAttachment({ id: 'att-2', title: 'att-2.txt', uri: secondUri }));
    const before = structuredClone(input);
    const acknowledge = vi.spyOn(files.uploadFailures, 'succeeded');

    await expect(backends.syncCloudAttachments(input, cloudConfig, BASE_URL, { phase: 'post-merge' })).rejects.toBe(failure);

    expect(accepted).toEqual([`${BASE_URL}/attachments/att-1.txt`, `${BASE_URL}/attachments/att-2.txt`]);
    expect(input).toEqual(before);
    expect(acknowledge).not.toHaveBeenCalled();
    expect(memory.read(LOCAL_URI)).toEqual(LOCAL);
    expect(memory.read(secondUri)).toEqual(REMOTE);
    expect([...memory.files.keys()].sort()).toEqual([LOCAL_URI, secondUri].sort());
    expect(memory.calls.filter((call) => call.startsWith('delete '))).toEqual([
      expect.stringContaining('mindwtr-upload-'), expect.stringContaining('mindwtr-upload-'),
    ]);
  });

  it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    'rejects an invalid optional cloud upload capability (%s) at construction', (limit) => {
      expect(() => setup({ maxCloudBufferedUploadBytes: limit })).toThrow('Cloud buffered upload capability is invalid');
    },
  );

  it('publishes exact-cap plaintext through the real cloud PUT before returning metadata', async () => {
    const requests: { method: string; body: Uint8Array }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit = {}) => {
      requests.push({ method: init.method ?? 'GET', body: new Uint8Array(init.body as ArrayBuffer) });
      return new Response(null, { status: 201 });
    }));
    const { backends, memory, lines } = setup({ maxCloudBufferedUploadBytes: LOCAL.byteLength });
    memory.put(LOCAL_URI, LOCAL);
    const input = withAttachment(fileAttachment({ size: 1 }));
    const before = structuredClone(input);

    const result = await backends.syncCloudAttachments(input, cloudConfig, BASE_URL, { phase: 'post-merge' });

    expect(requests).toEqual([{ method: 'PUT', body: LOCAL }]);
    expect(attachmentOf(result)).toMatchObject({ cloudKey: 'attachments/att-1.txt', contentSize: LOCAL.byteLength });
    expect(input).toEqual(before);
    expect(memory.read(LOCAL_URI)).toEqual(LOCAL);
    expect([...memory.files.keys()]).toEqual([LOCAL_URI]);
    expect(lines.some((line) => line.extra?.releaseCheck === 'v1.3.5/cloud-host-upload-limit')).toBe(false);
  });

  it('retains an uncapped Cloud upload when the host capability is absent', async () => {
    const cloudPutFile = vi.fn<MobileAttachmentBackendsCoreFunctions['cloudPutFile']>(async () => undefined);
    const { backends, memory, lines } = setup({ core: { cloudPutFile } });
    const source = new Uint8Array(LOCAL.byteLength + 1).fill(3);
    memory.put(LOCAL_URI, source);

    const result = await backends.syncCloudAttachments(withAttachment(fileAttachment()), cloudConfig, BASE_URL, { phase: 'post-merge' });

    expect(cloudPutFile).toHaveBeenCalledTimes(1);
    expect(new Uint8Array(cloudPutFile.mock.calls[0][1] as ArrayBuffer)).toEqual(source);
    expect(attachmentOf(result)?.cloudKey).toBe('attachments/att-1.txt');
    expect(memory.read(LOCAL_URI)).toEqual(source);
    expect(lines.some((line) => line.extra?.releaseCheck === 'v1.3.5/cloud-host-upload-limit')).toBe(false);
  });

  const cloudAdmissionCases = [
    ['first upload', {}, 'post-merge'],
    ['pending post-merge', { cloudKey: 'attachments/att-1.txt', fileHash: 'a'.repeat(64), pendingContentUpload: true }, 'post-merge'],
    ['pending prepare identity', { cloudKey: 'attachments/att-1.txt', pendingContentUpload: true }, 'prepare'],
    ['prepare content hash', { cloudKey: 'attachments/att-1.txt', fileHash: 'a'.repeat(64), contentSize: 1, contentMtimeMs: 0 }, 'prepare'],
    ['post-merge winner hash', { cloudKey: 'attachments/att-1.txt', fileHash: 'a'.repeat(64), contentSize: 1, contentMtimeMs: 0 }, 'post-merge'],
    ['foreign source migration', { uri: 'file:///data/files/provider-copy.txt' }, 'post-merge'],
  ] as const;
  for (const admission of ['oversize', 'unknown size'] as const) {
    it.each(cloudAdmissionCases)(`keeps an ${admission} cloud source here without copy/hash/read or remote mutation for %s`, async (_name, overrides, phase) => {
      const cloudPutFile = vi.fn(async () => undefined);
      const cloudGetFile = vi.fn(async () => toArrayBuffer(REMOTE));
      const { backends, memory, files, lines } = setup({
        maxCloudBufferedUploadBytes: LOCAL.byteLength,
        core: { cloudPutFile, cloudGetFile, cloudAttachmentExists: async () => true },
      });
      const input = withAttachment(fileAttachment({ ...overrides, size: 1 }));
      const uri = input.tasks[0].attachments![0].uri!;
      const source = new Uint8Array(LOCAL.byteLength + 1).fill(3);
      memory.put(uri, source);
      if (admission === 'unknown size') vi.spyOn(files, 'statAttachmentFile').mockResolvedValue(null);
      const hash = vi.spyOn(files, 'computeAttachmentFileHash');
      const handleRefusal = vi.spyOn(files.uploadFailures, 'recordFailure');
      const before = structuredClone(input);

      await expect(backends.syncCloudAttachments(input, cloudConfig, BASE_URL, { phase }))
        .resolves.toBe(false);
      expect(getAttachmentUploadNoteKey(input.tasks[0].attachments![0])).toBe(admission === 'oversize' ? 'attachments.fileTooLarge' : null);

      expect(input).toEqual(before);
      expect(memory.read(uri)).toEqual(source);
      expect([...memory.files.keys()]).toEqual([uri]);
      expect(hash).not.toHaveBeenCalled();
      expect(handleRefusal).not.toHaveBeenCalled();
      expect(memory.calls.filter((call) => /^(readBytes|readBytesRange|copy|sha256|writeBytes|move|delete) /.test(call))).toEqual([]);
      expect(cloudPutFile).not.toHaveBeenCalled();
      expect(cloudGetFile).not.toHaveBeenCalled();
      expect(lines.some((line) => line.extra?.releaseCheck === 'v1.3.5/cloud-host-upload-limit')).toBe(false);
    });
  }

  it.each(['copy', 'snapshot read', 'upload read'] as const)('keeps a file here that grows at the cloud %s, and retires only its own scratch file', async (growth) => {
    const cloudPutFile = vi.fn(async () => undefined);
    const { backends, memory } = setup({ maxCloudBufferedUploadBytes: LOCAL.byteLength, core: { cloudPutFile } });
    memory.put(LOCAL_URI, LOCAL);
    const unrelated = 'file:///data/cache/unrelated.txt';
    memory.put(unrelated, REMOTE);
    if (growth === 'copy') {
      const copy = memory.fs.copy;
      vi.spyOn(memory.fs, 'copy').mockImplementation(async (from, to) => {
        await copy(from, to);
        memory.put(to, new Uint8Array(LOCAL.byteLength + 1));
      });
    } else {
      const read = memory.fs.readBytes;
      let snapshotReads = 0;
      vi.spyOn(memory.fs, 'readBytes').mockImplementation(async (uri) => {
        if (uri.includes('mindwtr-upload-')) {
          snapshotReads += 1;
          if (growth === 'snapshot read' || snapshotReads === 2) return new Uint8Array(LOCAL.byteLength + 1);
        }
        return read(uri);
      });
    }
    const input = withAttachment(fileAttachment());
    const before = structuredClone(input);

    await expect(backends.syncCloudAttachments(input, cloudConfig, BASE_URL, { phase: 'post-merge' }))
      .resolves.toBe(false);
    expect(getAttachmentUploadNoteKey(input.tasks[0].attachments![0])).toBeNull();


    expect(input).toEqual(before);
    expect(memory.read(LOCAL_URI)).toEqual(LOCAL);
    expect(memory.read(unrelated)).toEqual(REMOTE);
    expect([...memory.files.keys()].sort()).toEqual([LOCAL_URI, unrelated].sort());
    expect(memory.calls.filter((call) => call.startsWith('delete '))).toHaveLength(1);
    expect(memory.calls.find((call) => call.startsWith('delete '))).toContain('mindwtr-upload-');
    expect(cloudPutFile).not.toHaveBeenCalled();
    if (growth === 'copy') expect(memory.calls.filter((call) => /^(readBytes|readBytesRange|sha256) /.test(call))).toEqual([]);
  });

  it.each(['prepare', 'post-merge'] as const)('preserves an unchanged cloud generation above the cap without hashing in phase %s', async (phase) => {
    const cloudPutFile = vi.fn(async () => undefined);
    const cloudGetFile = vi.fn(async () => toArrayBuffer(REMOTE));
    const { backends, memory, files, lines } = setup({
      maxCloudBufferedUploadBytes: 1,
      core: { cloudPutFile, cloudGetFile, cloudAttachmentExists: async () => true },
    });
    memory.put(LOCAL_URI, LOCAL);
    const stat = (await files.statAttachmentFile(LOCAL_URI))!;
    const hash = vi.spyOn(files, 'computeAttachmentFileHash');
    const input = withAttachment(fileAttachment({
      cloudKey: 'attachments/att-1.txt', fileHash: 'a'.repeat(64), contentSize: stat.size, contentMtimeMs: stat.mtimeMs,
    }));
    const before = structuredClone(input);

    await expect(backends.syncCloudAttachments(input, cloudConfig, BASE_URL, { phase })).resolves.toBe(false);

    expect(input).toEqual(before);
    expect(hash).not.toHaveBeenCalled();
    expect(cloudPutFile).not.toHaveBeenCalled();
    expect(cloudGetFile).not.toHaveBeenCalled();
    expect(memory.calls.filter((call) => /^(readBytes|copy|sha256) /.test(call))).toEqual([]);
    expect(lines.some((line) => line.extra?.releaseCheck === 'v1.3.5/cloud-host-upload-limit')).toBe(false);
  });

  it('uploads the other files of a task to the cloud when one is oversized', async () => {
    const cloudPutFile = vi.fn(async () => undefined);
    const { backends, memory } = setup({ maxCloudBufferedUploadBytes: LOCAL.byteLength, core: { cloudPutFile } });
    memory.put(LOCAL_URI, LOCAL);
    const secondUri = `${MANAGED}att-2.txt`;
    memory.put(secondUri, new Uint8Array(LOCAL.byteLength + 1));
    const input = withAttachment(fileAttachment());
    input.tasks[0].attachments!.unshift(fileAttachment({ id: 'att-2', uri: secondUri }));

    const result = await backends.syncCloudAttachments(input, cloudConfig, BASE_URL, { phase: 'post-merge' });

    expect(result && result.tasks[0].attachments!.map((attachment) => attachment.cloudKey)).toEqual([undefined, 'attachments/att-1.txt']);
    expect(cloudPutFile).toHaveBeenCalledTimes(1);
    expect([...memory.files.keys()].sort()).toEqual([LOCAL_URI, secondUri].sort());
    expect(memory.read(secondUri)).toEqual(new Uint8Array(LOCAL.byteLength + 1));
  });

  it.each(['WebDAV', 'Cloud'] as const)('still refuses a move to %s with an oversized file, also when the log is unavailable', async (label) => {
    const upload = vi.fn(async () => undefined);
    const { backends, memory, files, lines } = setup({
      maxWebdavBufferedUploadBytes: 3, maxCloudBufferedUploadBytes: 3, core: { cloudPutFile: upload, webdavPutFileVersioned: upload },
    });
    memory.put(LOCAL_URI, LOCAL);
    const input = withAttachment(fileAttachment());
    const move = () => (label === 'WebDAV'
      ? backends.syncWebdavAttachments(input, webdavConfig, BASE_URL, undefined, { activationProbe: true, phase: 'post-merge' })
      : backends.syncCloudAttachments(input, cloudConfig, BASE_URL, { activationProbe: true, phase: 'post-merge' }));
    const refusal = { name: `${label === 'WebDAV' ? 'Webdav' : 'Cloud'}HostUploadLimitError` };

    await expect(move()).rejects.toMatchObject(refusal);
    expect(lines.filter((line) => line.message === `${label} host upload admission refused`)).toHaveLength(1);
    vi.spyOn(files, 'logAttachmentWarn').mockImplementation(() => { throw new Error('synthetic logger failure'); });
    await expect(move()).rejects.toMatchObject(refusal);
    expect(upload).not.toHaveBeenCalled();
    expect(memory.read(LOCAL_URI)).toEqual(LOCAL);
  });

  it('sends every upload through the checked byte PUT, never the native uploader', async () => {


    const task = { uploadAsync: vi.fn(async () => ({ status: 200, body: '{"ok":true}' })), cancelAsync: vi.fn(async () => undefined) };
    const createUploadTask = vi.fn(() => task);
    const cloudPutFile = vi.fn(async () => undefined);
    const { backends, memory } = setup({ createUploadTask, core: { cloudPutFile } });
    memory.put(LOCAL_URI, LOCAL);

    const result = await backends.syncCloudAttachments(withAttachment(fileAttachment()), cloudConfig, BASE_URL, { phase: 'post-merge' });

    expect(createUploadTask).not.toHaveBeenCalled();
    expect(cloudPutFile).toHaveBeenCalledWith(
      `${BASE_URL}/attachments/att-1.txt`,
      expect.any(ArrayBuffer),
      'application/octet-stream',
      expect.objectContaining({ token: 'secret' }),
    );
    expect(attachmentOf(result)?.cloudKey).toBe('attachments/att-1.txt');
  });

  it('clears pendingContentUpload only after the edited bytes are on the server', async () => {
    const cloudPutFile = vi.fn(async () => { throw httpError(500); });
    const { backends, memory } = setup({ core: { cloudPutFile, cloudAttachmentExists: vi.fn(async () => true) } });
    memory.put(LOCAL_URI, LOCAL);
    const data = withAttachment(fileAttachment({
      cloudKey: 'attachments/att-1.txt',
      fileHash: (await computeSha256Hex(LOCAL))!,
      pendingContentUpload: true,
    }));

    const failed = await backends.syncCloudAttachments(data, cloudConfig, BASE_URL, { phase: 'post-merge' });
    expect(cloudPutFile).toHaveBeenCalledTimes(1);
    expect(attachmentOf(failed === false ? data : failed)?.pendingContentUpload).toBe(true);

    cloudPutFile.mockImplementation(async () => undefined);
    const uploaded = await backends.syncCloudAttachments(data, cloudConfig, BASE_URL, { phase: 'post-merge' });

    expect(cloudPutFile).toHaveBeenLastCalledWith(
      `${BASE_URL}/attachments/att-1.txt`,
      expect.any(ArrayBuffer),
      'application/octet-stream',
      expect.objectContaining({ token: 'secret' }),
    );
    expect(attachmentOf(uploaded)).toMatchObject({ cloudKey: 'attachments/att-1.txt', pendingContentUpload: undefined });
  });

  it('keeps a pending replacement untouched while its local bytes are missing', async () => {
    const cloudGetFile = vi.fn(async () => toArrayBuffer(REMOTE));
    const cloudPutFile = vi.fn(async () => undefined);
    const { backends } = setup({ core: { cloudGetFile, cloudPutFile } });
    const data = withAttachment(fileAttachment({ cloudKey: 'attachments/att-1.txt', pendingContentUpload: true }));

    const result = await backends.syncCloudAttachments(data, cloudConfig, BASE_URL, { phase: 'post-merge' });

    expect(result).toBe(false);
    expect(cloudGetFile).not.toHaveBeenCalled();
    expect(cloudPutFile).not.toHaveBeenCalled();
  });
});

describe('Dropbox attachment pass', () => {
  const resolveAccessToken = async () => 'token';

  it('keeps an oversized Dropbox file here without copy/read/hash or provider writes, and still refuses a move', async () => {
    const upload = vi.fn(async () => ({ rev: 'new' }));
    const env = setup({ maxDropboxBufferedUploadBytes: LOCAL.byteLength, core: { getDropboxFileMetadata: async () => ({ rev: 'old' }), uploadDropboxFileVersioned: upload } });
    const bytes = new Uint8Array(LOCAL.byteLength + 1).fill(5); env.memory.put(LOCAL_URI, bytes);
    const input = withAttachment(fileAttachment({ size: 1 })), before = structuredClone(input);
    await expect(env.backends.syncDropboxAttachments(input, 'app-key', vi.fn() as never, { resolveAccessToken })).resolves.toBe(false);
    expect(getAttachmentUploadNoteKey(input.tasks[0].attachments![0])).toBe('attachments.fileTooLarge');
    await expect(env.backends.syncDropboxAttachments(input, 'app-key', vi.fn() as never, { resolveAccessToken, activationProbe: true }))
      .rejects.toThrow('Dropbox attachment upload cannot be admitted by this host transport');
    expect(input).toEqual(before); expect(env.memory.read(LOCAL_URI)).toEqual(bytes); expect(upload).not.toHaveBeenCalled();
    expect(env.memory.calls.filter(call => /^(readBytes|readBytesRange|copy|sha256|writeBytes|move|delete) /.test(call))).toEqual([]);
  });

  it('uploads against the current revision before recording the cloud key', async () => {
    const uploadDropboxFileVersioned = vi.fn(async () => ({ rev: 'rev-2' }));
    const { backends, memory } = setup({
      core: {
        getDropboxFileMetadata: vi.fn(async () => ({ rev: 'rev-1' })),
        uploadDropboxFileVersioned,
      },
    });
    memory.put(LOCAL_URI, LOCAL);

    const result = await backends.syncDropboxAttachments(
      withAttachment(fileAttachment()),
      'app-key',
      vi.fn() as unknown as typeof fetch,
      { resolveAccessToken },
    );

    expect(uploadDropboxFileVersioned).toHaveBeenCalledWith(
      'token',
      'attachments/att-1.txt',
      expect.any(ArrayBuffer),
      'rev-1',
      expect.any(Function),
      expect.anything(),
    );
    expect(attachmentOf(result)?.cloudKey).toBe('attachments/att-1.txt');
  });

  it('stops retrying a Dropbox upload refused as too large after three syncs and keeps the row on this device', async () => {
    const uploadDropboxFileVersioned = vi.fn(async () => { throw Object.assign(new Error('Dropbox file upload failed: HTTP 413'), { status: 413 }); });
    const { backends, memory } = setup({ core: { getDropboxFileMetadata: vi.fn(async () => ({ rev: null })), uploadDropboxFileVersioned } });
    memory.put(LOCAL_URI, LOCAL);
    let latest = withAttachment(fileAttachment());

    for (let sync = 0; sync < 5; sync += 1) {
      const result = await backends.syncDropboxAttachments(latest, 'app-key', vi.fn() as unknown as typeof fetch, { resolveAccessToken });
      if (result) latest = result;
    }

    expect(uploadDropboxFileVersioned).toHaveBeenCalledTimes(3);
    expect(findPendingAttachmentUploads(latest)).toEqual([]);
    expect(attachmentOf(latest)?.deletedAt).toBeUndefined();
  });

  it('rethrows a revision conflict and records nothing', async () => {
    const { backends, memory } = setup({
      core: {
        getDropboxFileMetadata: vi.fn(async () => ({ rev: 'rev-1' })),
        uploadDropboxFileVersioned: vi.fn(async () => { throw new DropboxConflictError(); }),
      },
    });
    memory.put(LOCAL_URI, LOCAL);

    await expect(backends.syncDropboxAttachments(
      withAttachment(fileAttachment()),
      'app-key',
      vi.fn() as unknown as typeof fetch,
      { resolveAccessToken },
    )).rejects.toBeInstanceOf(DropboxConflictError);
  });

  it('keeps a Dropbox not-found row and remote identity, backs off, then recovers', async () => {
    const downloadDropboxFile = vi.fn<MobileAttachmentBackendsCoreFunctions['downloadDropboxFile']>()
      .mockRejectedValueOnce(new DropboxFileNotFoundError()).mockResolvedValue(toArrayBuffer(REMOTE));
    const { backends, files, memory } = setup({ core: { downloadDropboxFile } });
    const original = fileAttachment({ cloudKey: 'attachments/att-1.txt', fileHash: (await computeSha256Hex(REMOTE))! });
    const data = withAttachment(original);
    const fetcher = vi.fn() as unknown as typeof fetch;

    const missing = attachmentOf(await backends.syncDropboxAttachments(data, 'app-key', fetcher, { resolveAccessToken }))!;
    expect(missing).toEqual({ ...original, localStatus: 'missing' });
    expect(files.getWebdavDownloadBackoff(original.id)).toBeGreaterThan(Date.now());
    expect(await backends.syncDropboxAttachments(withAttachment(missing), 'app-key', fetcher, { resolveAccessToken })).toBe(false);
    expect(downloadDropboxFile).toHaveBeenCalledTimes(1);
    const recovered = attachmentOf(await backends.syncDropboxAttachments(withAttachment(missing), 'app-key', fetcher, { resolveAccessToken, activationProbe: true }));
    expect(recovered).toMatchObject({ cloudKey: original.cloudKey, fileHash: original.fileHash, localStatus: 'available' });
    expect(recovered?.deletedAt).toBeUndefined();
    expect(memory.read(LOCAL_URI)).toEqual(REMOTE);
    expect(files.getWebdavDownloadBackoff(original.id)).not.toBeNull();
  });

  it('skips a Dropbox download over the host cap on this device, keeps the row, and does not ask again inside the backoff', async () => {
    const failure = Object.assign(new TypeError('Response exceeds the 8 byte download limit'), { code: 'response-too-large', limitBytes: 8 });
    const downloadDropboxFile = vi.fn<MobileAttachmentBackendsCoreFunctions['downloadDropboxFile']>().mockRejectedValue(failure);
    const { backends, files, lines } = setup({ core: { downloadDropboxFile } });
    const original = fileAttachment({ cloudKey: 'attachments/att-1.txt', fileHash: (await computeSha256Hex(REMOTE))! });
    const fetcher = vi.fn() as unknown as typeof fetch;
    const onDownloadBlocked = vi.fn();
    const options = { resolveAccessToken, onDownloadBlocked };

    const first = attachmentOf(await backends.syncDropboxAttachments(withAttachment(original), 'app-key', fetcher, options));
    const second = await backends.syncDropboxAttachments(withAttachment(first ?? original), 'app-key', fetcher, options);

    expect(downloadDropboxFile).toHaveBeenCalledTimes(1);
    expect(onDownloadBlocked).toHaveBeenCalledTimes(1);
    expect(files.getWebdavDownloadBackoff(original.id)).toBeGreaterThan(Date.now() + 10 * 60_000);
    expect(second).toBe(false);
    expect(first).toMatchObject({ cloudKey: original.cloudKey, fileHash: original.fileHash });
    expect(first?.deletedAt).toBeUndefined();
    expect(lines.filter((line) => line.extra?.releaseCheck === 'v1.4.1/dropbox-host-download-limit')).toEqual([{
      level: 'warn', message: 'Attachment download skipped on this device: the file is over the host size limit',
      extra: { releaseCheck: 'v1.4.1/dropbox-host-download-limit', operation: 'download', outcome: 'blocked', id: 'att-1' },
    }]);
  });

  it('pending Dropbox recovery backs off not-found while retaining its pending remote identity', async () => {
    const downloadDropboxFile = vi.fn<MobileAttachmentBackendsCoreFunctions['downloadDropboxFile']>()
      .mockRejectedValue(new DropboxFileNotFoundError());
    const { backends, files, memory } = setup({ core: { downloadDropboxFile } });
    const original = fileAttachment({ uri: '', localStatus: 'missing', cloudKey: 'attachments/att-1.txt',
      fileHash: (await computeSha256Hex(REMOTE))!, pendingContentUpload: true });
    const data = withAttachment(original), before = structuredClone(data);
    const options = { phase: 'post-merge' as const, resolveAccessToken };
    expect(await backends.syncDropboxAttachments(data, 'app-key', fetch, options)).toBe(false);
    expect(data).toEqual(before);
    const blockedUntil = files.getWebdavDownloadBackoff(original.id);
    expect(blockedUntil).toBeGreaterThan(Date.now());
    expect(await backends.syncDropboxAttachments(data, 'app-key', fetch, options)).toBe(false);
    expect(downloadDropboxFile).toHaveBeenCalledTimes(1);
    expect(await files.hasPendingAttachmentSyncWork(data)).toBe(false);
    expect(await backends.syncDropboxAttachments(data, 'app-key', fetch, { ...options, activationProbe: true })).toBe(false);
    expect(files.getWebdavDownloadBackoff(original.id)).toBe(blockedUntil);
    expect(data).toEqual(before);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 16 * 60_000);
    downloadDropboxFile.mockResolvedValue(toArrayBuffer(REMOTE));
    try {
      const result = await backends.syncDropboxAttachments(data, 'app-key', fetch, options);
      expect(attachmentOf(result)).toMatchObject({ cloudKey: original.cloudKey, fileHash: original.fileHash, localStatus: 'available' });
      expect(attachmentOf(result)?.pendingContentUpload).toBeUndefined();
      expect(attachmentOf(result)?.deletedAt).toBeUndefined();
      expect(memory.read(LOCAL_URI)).toEqual(REMOTE);
    } finally {
      clock.mockRestore();
    }
  });

  it('backs off a Dropbox download whose bytes fail the hash check instead of fetching it again next sync', async () => {
    const downloadDropboxFile = vi.fn(async (): Promise<ArrayBuffer> => toArrayBuffer(REMOTE));
    const { backends, files } = setup({ core: { downloadDropboxFile } });
    const remote = fileAttachment({ uri: undefined, localStatus: 'missing', cloudKey: 'attachments/att-1.txt', fileHash: 'f'.repeat(64) });
    const fetcher = vi.fn() as unknown as typeof fetch;

    await backends.syncDropboxAttachments(withAttachment(remote), 'app-key', fetcher, { resolveAccessToken });
    await backends.syncDropboxAttachments(withAttachment(remote), 'app-key', fetcher, { resolveAccessToken });

    expect(downloadDropboxFile).toHaveBeenCalledTimes(1);
    expect(files.getWebdavDownloadBackoff(remote.id)).toBeGreaterThan(Date.now());
  });

  it('a Dropbox not-found activation probe leaves no ordinary backoff', async () => {
    const downloadDropboxFile = vi.fn(async (): Promise<ArrayBuffer> => { throw new DropboxFileNotFoundError(); });
    const { backends, files } = setup({ core: { downloadDropboxFile } });
    const original = fileAttachment({ cloudKey: 'attachments/att-1.txt', localStatus: 'missing' });
    const result = await backends.syncDropboxAttachments(withAttachment(original), 'app-key', fetch, { resolveAccessToken, activationProbe: true });
    expect(attachmentOf(result)?.deletedAt).toBeTruthy();
    expect(original.deletedAt).toBeUndefined();
    expect(files.getWebdavDownloadBackoff(original.id)).toBeNull();
  });

});

describe('design D9b W7 on the bespoke backends', () => {
  const resolveAccessToken = async () => 'token';

  it('Dropbox adopts a matching file at the download target with zero downloads, and downloads once per cycle', async () => {
    const downloadDropboxFile = vi.fn(async (): Promise<ArrayBuffer> => { throw httpError(500); });
    const env = setup({ core: { downloadDropboxFile } });
    nativeHash(env);
    const fetcher = vi.fn() as unknown as typeof fetch;
    const remote = fileAttachment({ uri: undefined, localStatus: 'missing', cloudKey: 'attachments/att-1.txt', fileHash: (await computeSha256Hex(REMOTE))! });
    const cycle = createAttachmentTransferAdmission();
    await env.backends.syncDropboxAttachments(withAttachment(remote), 'app-key', fetcher, { resolveAccessToken, transferAdmission: cycle });
    await env.backends.syncDropboxAttachments(withAttachment(remote), 'app-key', fetcher, { resolveAccessToken, transferAdmission: cycle });
    expect(downloadDropboxFile).toHaveBeenCalledTimes(1);
    env.memory.put(LOCAL_URI, REMOTE);
    const adopted = attachmentOf(await env.backends.syncDropboxAttachments(withAttachment(remote), 'app-key', fetcher, { resolveAccessToken }));
    expect(downloadDropboxFile).toHaveBeenCalledTimes(1);
    expect(adopted).toMatchObject({ uri: LOCAL_URI, localStatus: 'available' });
  });

  it.each([
    ['webdav', false], ['webdav', true], ['dropbox', false], ['dropbox', true],
  ] as const)('%s replaces a leftover file that no attachment uses, but not in a setup check (%s)', async (backend, activationProbe) => {
    const env = setup({ core: { webdavGetFile: async () => toArrayBuffer(REMOTE), downloadDropboxFile: async () => toArrayBuffer(REMOTE) } });
    nativeHash(env);
    env.memory.put(LOCAL_URI, LOCAL);
    env.installer.installAttachmentFileGeneration.mockImplementation((async (stagedPath: string, targetPath: string, expected: { kind: string }) => {
      if (expected.kind === 'absent') return { status: 'conflict', preservedPath: stagedPath };
      await env.memory.fs.move(stagedPath, targetPath);
      return { status: 'installed' };
    }) as never);
    const input = withAttachment(fileAttachment({
      uri: '', localStatus: 'missing', cloudKey: 'attachments/att-1.txt', fileHash: (await computeSha256Hex(REMOTE))!,
    }));
    const options = { phase: 'post-merge' as const, activationProbe };

    const result = backend === 'webdav'
      ? await env.backends.syncWebdavAttachments(input, webdavConfig, BASE_URL, undefined, options)
      : await env.backends.syncDropboxAttachments(input, 'app-key', vi.fn() as unknown as typeof fetch, { resolveAccessToken, ...options });

    expect(env.memory.read(LOCAL_URI)).toEqual(activationProbe ? LOCAL : REMOTE);
    expect(attachmentOf(result)?.uri || '').toBe(activationProbe ? '' : LOCAL_URI);
  });

  it.each([
    ['links a verified file of the setup check without a download', REMOTE, {}, 0, REMOTE, LOCAL_URI],
    ['replaces an older file of the setup check', LOCAL, {}, 1, REMOTE, LOCAL_URI],
    ['downloads nothing for a file that was never on this device', null, {}, 0, undefined, ''],
    ['keeps an edit that may come back', LOCAL, { staleContentHash: `${'0'.repeat(16)}${'a'.repeat(48)}` }, 0, LOCAL, ''],
    ['leaves an old file alone that is too large to upload', TOO_LARGE, {}, 0, TOO_LARGE, ''],
  ] as const)('Self-Hosted on a phone %s', async (_label, onDisk, overrides, downloads, expectedBytes, expectedUri) => {
    const cloudGetFile = vi.fn(async () => toArrayBuffer(REMOTE));
    const env = setup({ core: { cloudGetFile }, maxCloudBufferedUploadBytes: REMOTE.byteLength });
    nativeHash(env);
    if (onDisk) env.memory.put(LOCAL_URI, onDisk);
    const input = withAttachment(fileAttachment({
      uri: '', localStatus: 'missing', cloudKey: 'attachments/att-1.txt', fileHash: (await computeSha256Hex(REMOTE))!, ...overrides,
    }));

    const result = await env.backends.syncCloudAttachments(input, { url: BASE_URL, token: 'token' }, BASE_URL, { phase: 'post-merge' });

    expect(cloudGetFile).toHaveBeenCalledTimes(downloads);
    if (downloads > 0) {
      expect(env.installer.installAttachmentFileGeneration).toHaveBeenCalledWith(
        expect.any(String), LOCAL_URI, { kind: 'present', sha256: await computeSha256Hex(LOCAL) }, await computeSha256Hex(REMOTE),
      );
    }
    expect(env.memory.read(LOCAL_URI)).toEqual(expectedBytes);
    expect(attachmentOf(result)?.uri ?? '').toBe(expectedUri);
    if (expectedUri) expect(attachmentOf(result)).toMatchObject({ contentSize: REMOTE.length, contentMtimeMs: expect.any(Number) });
  });

  it('Cloud makes one PUT per attachment across the phases of one cycle', async () => {
    const cloudPutFile = vi.fn(async () => { throw httpError(500); });
    const env = setup({ core: { cloudPutFile } });
    env.memory.put(LOCAL_URI, LOCAL);
    const data = withAttachment(fileAttachment({ fileHash: (await computeSha256Hex(LOCAL))! }));
    const cycle = createAttachmentTransferAdmission();
    const config = { url: 'https://cloud.example.com/v1/data', token: 'token' };
    await env.backends.syncCloudAttachments(data, config, 'https://cloud.example.com/v1', { phase: 'post-merge', transferAdmission: cycle });
    await env.backends.syncCloudAttachments(data, config, 'https://cloud.example.com/v1', { phase: 'post-merge', transferAdmission: cycle });
    expect(cloudPutFile).toHaveBeenCalledTimes(1);
    await env.backends.syncCloudAttachments(data, config, 'https://cloud.example.com/v1', { phase: 'post-merge', transferAdmission: createAttachmentTransferAdmission() });
    expect(cloudPutFile).toHaveBeenCalledTimes(2);
  });
});

describe('File Sync attachment pass', () => {
  const SYNC_DIR = 'file:///sdcard/Mindwtr/attachments/';

  it('publishes an immutable generation through the journaled installer, then records its key', async () => {
    const { backends, memory, installer, order } = setup();
    memory.put(LOCAL_URI, LOCAL);
    const cloudKey = buildFileSyncGenerationCloudKey(fileAttachment(), (await computeSha256Hex(LOCAL))!);
    const target = `${SYNC_DIR}${cloudKey.split('/').pop()}`;

    const result = await backends.syncFileAttachments(withAttachment(fileAttachment()), 'file:///sdcard/Mindwtr/data.json');

    expect(installer.recoverFileSyncAttachmentPublications).toHaveBeenCalledWith(SYNC_DIR);
    expect(order).toEqual(['reserve', 'claim', 'publish', 'complete']);
    expect(memory.read(target)).toEqual(LOCAL);
    expect(memory.read(`${target}.stage`)).toBeUndefined();
    expect(attachmentOf(result)?.cloudKey).toBe(cloudKey);
  });

  it.each(['File Sync', 'Dropbox'] as const)('keeps a file here that grows over the %s limit while it is copied, and still refuses a move', async (method) => {
    const uploadDropboxFileVersioned = vi.fn(async () => ({ rev: 'new' }));
    const { backends, memory, installer } = setup({
      maxDropboxBufferedUploadBytes: LOCAL.byteLength,
      core: { maxFileSyncBufferedPlaintextBytes: () => LOCAL.byteLength, getDropboxFileMetadata: async () => ({ rev: null }), uploadDropboxFileVersioned },
    });
    memory.put(LOCAL_URI, LOCAL);
    const copy = memory.fs.copy;
    vi.spyOn(memory.fs, 'copy').mockImplementation(async (from, to) => {
      await copy(from, to);
      memory.put(to, new Uint8Array(LOCAL.byteLength + 1));
    });
    const run = (activationProbe: boolean) => (method === 'Dropbox'
      ? backends.syncDropboxAttachments(withAttachment(fileAttachment()), 'app-key', vi.fn() as never, { resolveAccessToken: async () => 'token', activationProbe })
      : backends.syncFileAttachments(withAttachment(fileAttachment()), 'file:///sdcard/Mindwtr/data.json', undefined, { activationProbe }));

    await expect(run(false)).resolves.toBe(false);
    await expect(run(true)).rejects.toThrow();
    expect(uploadDropboxFileVersioned).not.toHaveBeenCalled();
    expect(installer.reserveFileSyncAttachmentPublication).not.toHaveBeenCalled();
    expect([...memory.files.keys()]).toEqual([LOCAL_URI]);
    expect(memory.read(LOCAL_URI)).toEqual(LOCAL);
  });

  it('keeps a key the folder does not hold yet during activation and logs the proof line', async () => {
    const { backends, lines } = setup();
    const data = withAttachment(fileAttachment({ cloudKey: 'attachments/att-1.txt', localStatus: 'missing' }));

    const result = await backends.syncFileAttachments(data, 'file:///sdcard/Mindwtr/data.json', undefined, {
      activationProbe: true,
    });

    expect(attachmentOf(result === false ? data : result)?.cloudKey).toBe('attachments/att-1.txt');
    expect(lines).toContainEqual({
      level: 'warn',
      message: 'File Sync activation left an attachment the folder does not hold yet',
      extra: { releaseCheck: 'v1.3.0/mobile-file-activation-absent-blob' },
    });
  });

  describe('a generation only the folder holds', () => {
    const REMOTE = new TextEncoder().encode('peer attachment bytes');
    const remoteAttachment = async () => {
      const cloudKey = buildFileSyncGenerationCloudKey(fileAttachment(), (await computeSha256Hex(REMOTE))!);
      return { cloudKey, attachment: fileAttachment({ uri: '', cloudKey, fileHash: (await computeSha256Hex(REMOTE))!, localStatus: 'missing' }) };
    };

    it('stays remote for an on-demand open by default', async () => {
      const { backends, memory } = setup();
      const { cloudKey, attachment } = await remoteAttachment();
      memory.put(`${SYNC_DIR}${cloudKey.split('/').pop()}`, REMOTE);

      const result = await backends.syncFileAttachments(withAttachment(attachment), 'file:///sdcard/Mindwtr/data.json');

      expect(result).toBe(false);
      expect([...memory.files.keys()].filter((uri) => uri.startsWith(MANAGED))).toEqual([]);
    });

    it('is installed during the pass on a host that cannot open the folder on demand', async () => {
      const { backends, memory } = setup({ eagerFileSyncDownloads: true });
      const { cloudKey, attachment } = await remoteAttachment();
      memory.put(`${SYNC_DIR}${cloudKey.split('/').pop()}`, REMOTE);

      const result = await backends.syncFileAttachments(withAttachment(attachment), 'file:///sdcard/Mindwtr/data.json');

      expect(attachmentOf(result)?.localStatus).toBe('available');
      expect(memory.read(attachmentOf(result)!.uri)).toEqual(REMOTE);
    });

    it('is never installed by an activation probe', async () => {
      const { backends, memory, installer } = setup({ eagerFileSyncDownloads: true });
      const { cloudKey, attachment } = await remoteAttachment();
      memory.put(`${SYNC_DIR}${cloudKey.split('/').pop()}`, REMOTE);

      await backends.syncFileAttachments(withAttachment(attachment), 'file:///sdcard/Mindwtr/data.json', undefined, { activationProbe: true });

      expect(installer.installAttachmentFileGeneration).not.toHaveBeenCalled();
      expect([...memory.files.keys()].filter((uri) => uri.startsWith(MANAGED))).toEqual([]);
    });
  });

  describe('in a folder an interrupted encryption enable left partly encrypted', () => {
    const sealedPeer = () => encryptSyncArtifact(new TextEncoder().encode('peer attachment'), material, defaultSyncCryptoPrimitives, { kind: 'document' });

    it('a device with encryption off uploads nothing into a path folder and stops the pass', async () => {
      const { backends, memory, installer, lines } = setup();
      memory.put(LOCAL_URI, LOCAL);
      memory.put(`${SYNC_DIR}peer.txt`, await sealedPeer());

      await expect(backends.syncFileAttachments(withAttachment(fileAttachment()), 'file:///sdcard/Mindwtr/data.json'))
        .rejects.toBeInstanceOf(SyncEncryptionPartlyEncryptedError);

      expect(installer.reserveFileSyncAttachmentPublication).not.toHaveBeenCalled();
      expect([...memory.files.keys()].filter((uri) => uri.startsWith(SYNC_DIR))).toEqual([`${SYNC_DIR}peer.txt`]);
      expect(lines).toContainEqual(expect.objectContaining({
        level: 'warn',
        extra: expect.objectContaining({ releaseCheck: 'v1.3.8/file-partly-encrypted-upload' }),
      }));
    });

    it('a device with the key still uploads its sealed generation there', async () => {
      const { backends, memory } = setup({ crypto: defaultSyncCryptoPrimitives, encryptionEnabled: true });
      memory.put(LOCAL_URI, LOCAL);
      memory.put(`${SYNC_DIR}peer.txt`, await sealedPeer());

      const result = await backends.syncFileAttachments(withAttachment(fileAttachment()), 'file:///sdcard/Mindwtr/data.json', undefined, { material });

      expect(attachmentOf(result)?.cloudKey).toBeDefined();
    });

    const plain = (index: number) => new TextEncoder().encode(`referenced attachment ${index}`);
    const referenced = (index: number, fields: Partial<Attachment> = {}): Attachment => fileAttachment({
      id: `r${index}`, title: `r${index}.txt`, uri: '', localStatus: 'missing', cloudKey: `attachments/r${index}.txt`, size: plain(index).length, ...fields,
    });
    const withRecords = (...records: Attachment[]): AppData => {
      const data = withAttachment(fileAttachment());
      data.tasks[0].attachments!.push(...records);
      return data;
    };
    const headReads = (memory: ReturnType<typeof setup>['memory']) => memory.calls.filter((call) => call.startsWith(`readBytesRange ${SYNC_DIR}`));

    it('judges a plaintext folder of referenced entries by size alone, with no header read', async () => {
      const { backends, memory } = setup();
      memory.put(LOCAL_URI, LOCAL);
      for (let index = 0; index < 5; index += 1) memory.put(`${SYNC_DIR}r${index}.txt`, plain(index));

      const result = await backends.syncFileAttachments(withRecords(...[0, 1, 2, 3, 4].map((index) => referenced(index))), 'file:///sdcard/Mindwtr/data.json');

      expect(attachmentOf(result)?.cloudKey).toBeDefined();
      expect(headReads(memory)).toEqual([]);
    });

    it('refuses an entry an interrupted enable sealed under its known name', async () => {
      const { backends, memory } = setup();
      memory.put(LOCAL_URI, LOCAL);
      memory.put(`${SYNC_DIR}r0.txt`, await encryptSyncArtifact(plain(0), material, defaultSyncCryptoPrimitives, { kind: 'document' }));
      memory.put(`${SYNC_DIR}r1.txt`, plain(1));

      await expect(backends.syncFileAttachments(withRecords(referenced(0), referenced(1)), 'file:///sdcard/Mindwtr/data.json'))
        .rejects.toBeInstanceOf(SyncEncryptionPartlyEncryptedError);
    });

    it('reads and judges a referenced entry whose record has no size', async () => {
      const { backends, memory } = setup();
      memory.put(LOCAL_URI, LOCAL);
      memory.put(`${SYNC_DIR}r0.txt`, plain(0));
      memory.put(`${SYNC_DIR}r1.txt`, await encryptSyncArtifact(plain(1), material, defaultSyncCryptoPrimitives, { kind: 'document' }));
      memory.put(`${SYNC_DIR}r2.txt`, plain(2));

      await expect(backends.syncFileAttachments(withRecords(referenced(0), referenced(1, { size: undefined }), referenced(2)), 'file:///sdcard/Mindwtr/data.json'))
        .rejects.toBeInstanceOf(SyncEncryptionPartlyEncryptedError);
      expect(headReads(memory)).toEqual([`readBytesRange ${SYNC_DIR}r1.txt`]);
    });

    it('picks the first entry in code-unit order, the order Enable seals in, not localeCompare', async () => {
      const { backends, memory } = setup();
      memory.put(LOCAL_URI, LOCAL);
      memory.put(`${SYNC_DIR}a.txt`, plain(0));
      memory.put(`${SYNC_DIR}B.txt`, await encryptSyncArtifact(plain(1), material, defaultSyncCryptoPrimitives, { kind: 'document' }));
      memory.put(`${SYNC_DIR}c.txt`, plain(2));
      const records = [referenced(0, { id: 'a', title: 'a.txt', cloudKey: 'attachments/a.txt' }), referenced(2, { id: 'c', title: 'c.txt', cloudKey: 'attachments/c.txt' })];

      await expect(backends.syncFileAttachments(withRecords(...records), 'file:///sdcard/Mindwtr/data.json'))
        .rejects.toBeInstanceOf(SyncEncryptionPartlyEncryptedError);
    });

    it('judges the first real entry, not the installer lock file that sorts before it', async () => {
      const { backends, memory } = setup();
      memory.put(LOCAL_URI, LOCAL);
      memory.put(`${SYNC_DIR}.mindwtr-attachment-installer.lock`, new Uint8Array(0));
      memory.put(`${SYNC_DIR}a.txt`, await encryptSyncArtifact(plain(0), material, defaultSyncCryptoPrimitives, { kind: 'document' }));
      memory.put(`${SYNC_DIR}c.txt`, plain(2));

      await expect(backends.syncFileAttachments(withRecords(referenced(2, { id: 'c', title: 'c.txt', cloudKey: 'attachments/c.txt' })), 'file:///sdcard/Mindwtr/data.json'))
        .rejects.toBeInstanceOf(SyncEncryptionPartlyEncryptedError);
    });

    it('does not refuse a plaintext folder for a sealed transition scratch copy left in attachments/', async () => {
      const { backends, memory } = setup();
      memory.put(LOCAL_URI, LOCAL);
      memory.put(`${SYNC_DIR}.mindwtr-et-q-0001-r0.txt`, await encryptSyncArtifact(plain(0), material, defaultSyncCryptoPrimitives, { kind: 'document' }));
      memory.put(`${SYNC_DIR}r0.txt`, plain(0));
      memory.put(`${SYNC_DIR}r1.txt`, plain(1));

      const result = await backends.syncFileAttachments(withRecords(referenced(0), referenced(1)), 'file:///sdcard/Mindwtr/data.json');

      expect(attachmentOf(result)?.cloudKey).toBeDefined();
    });

    it('fails closed when a present entry cannot be read, and passes an entry gone since the listing', async () => {
      const unreadable = setup();
      unreadable.memory.put(LOCAL_URI, LOCAL);
      unreadable.memory.put(`${SYNC_DIR}a.txt`, plain(0));
      unreadable.memory.put(`${SYNC_DIR}c.txt`, plain(2));
      unreadable.memory.fail('readBytesRange', new Error('The provider could not open the document'), `${SYNC_DIR}a.txt`);
      const waited = await unreadable.backends.syncFileAttachments(withRecords(), 'file:///sdcard/Mindwtr/data.json');
      expect(waited === false || !attachmentOf(waited)?.cloudKey).toBe(true);
      expect(unreadable.memory.calls.some((call) => call.startsWith(`writeBytes ${SYNC_DIR}`) || call.startsWith(`copy `) && call.includes(`-> ${SYNC_DIR}`))).toBe(false);

      const gone = setup();
      gone.memory.put(LOCAL_URI, LOCAL);
      gone.memory.put(`${SYNC_DIR}c.txt`, plain(2));
      gone.memory.fail('readBytesRange', Object.assign(new Error(`ENOENT: no such file or directory ${SYNC_DIR}a.txt`), { code: 'ENOENT' }), `${SYNC_DIR}c.txt`);
      const result = await gone.backends.syncFileAttachments(withRecords(), 'file:///sdcard/Mindwtr/data.json');
      expect(attachmentOf(result)?.cloudKey).toBeDefined();
    });

    it('judges the first file of a subfolder that sorts before every other entry', async () => {
      const { backends, memory } = setup();
      memory.put(LOCAL_URI, LOCAL);
      memory.put(`${SYNC_DIR}r0.txt`, plain(0));
      memory.put(`${SYNC_DIR}r1.txt`, plain(1));
      await memory.fs.makeDirectory(`${SYNC_DIR}Archive`);
      memory.put(`${SYNC_DIR}Archive/x.txt`, await encryptSyncArtifact(plain(9), material, defaultSyncCryptoPrimitives, { kind: 'document' }));

      await expect(backends.syncFileAttachments(withRecords(referenced(0), referenced(1)), 'file:///sdcard/Mindwtr/data.json'))
        .rejects.toBeInstanceOf(SyncEncryptionPartlyEncryptedError);
      expect(headReads(memory)).toEqual([`readBytesRange ${SYNC_DIR}Archive/x.txt`]);
    });

    it('does not refuse an unreferenced sealed entry between plaintext first and last entries', async () => {
      const { backends, memory } = setup();
      memory.put(LOCAL_URI, LOCAL);
      memory.put(`${SYNC_DIR}r0.txt`, plain(0));
      memory.put(`${SYNC_DIR}r1.txt`, await encryptSyncArtifact(plain(1), material, defaultSyncCryptoPrimitives, { kind: 'document' }));
      memory.put(`${SYNC_DIR}r2.txt`, plain(2));

      const result = await backends.syncFileAttachments(withRecords(referenced(0), referenced(2)), 'file:///sdcard/Mindwtr/data.json');

      expect(attachmentOf(result)?.cloudKey).toBeDefined();
      expect(headReads(memory)).toEqual([]);
    });
  });

  describe('in a Storage Access Framework folder', () => {
    const TREE = 'content://com.example.docs/tree/primary%3AMindwtr';
    const FOLDER = `${TREE}/document/primary%3AMindwtr`;
    const ATTACHMENTS = `${FOLDER}%2Fattachments`;

    const createSaf = (put: (uri: string, bytes: Uint8Array) => void, writable: boolean) => {
      const entries: string[] = [];
      const saf: MobileAttachmentSafPort = {
        readDirectory: async (uri) => (uri === FOLDER ? [ATTACHMENTS] : uri === ATTACHMENTS ? [...entries] : []),
        makeDirectory: async () => ATTACHMENTS,
      };
      if (writable) {
        saf.createFile = vi.fn(async (parentUri: string, name: string) => {
          const uri = `${parentUri}%2F${name}`;
          entries.push(uri);
          return uri;
        });
        saf.writeBytes = vi.fn(async (uri: string, bytes: Uint8Array) => put(uri, bytes));
      }
      return saf;
    };

    it('creates and writes the generation through the SAF port', async () => {
      let put: (uri: string, bytes: Uint8Array) => void = () => undefined;
      const saf = createSaf((uri, bytes) => put(uri, bytes), true);
      const { backends, memory } = setup({ saf });
      put = memory.put;
      memory.put(LOCAL_URI, LOCAL);
      const cloudKey = buildFileSyncGenerationCloudKey(fileAttachment(), (await computeSha256Hex(LOCAL))!);
      const filename = cloudKey.split('/').pop()!;

      const result = await backends.syncFileAttachments(withAttachment(fileAttachment()), TREE);

      expect(saf.createFile).toHaveBeenCalledWith(ATTACHMENTS, filename, 'application/octet-stream');
      expect(memory.read(`${ATTACHMENTS}%2F${filename}`)).toEqual(LOCAL);
      expect(attachmentOf(result)?.cloudKey).toBe(cloudKey);
    });

    it('downloads from the address of the checksum when the row has the address of the old file', async () => {
      let put: (uri: string, bytes: Uint8Array) => void = () => undefined;
      const saf = createSaf((uri, bytes) => put(uri, bytes), true);
      const { backends, memory } = setup({ saf, eagerFileSyncDownloads: true });
      put = memory.put;
      const old = new Uint8Array([1, 1, 1]);
      const [oldKey, rightKey] = await Promise.all([old, LOCAL].map(async (bytes) => buildFileSyncGenerationCloudKey(fileAttachment(), (await computeSha256Hex(bytes))!)));
      for (const [key, bytes] of [[oldKey, old], [rightKey, LOCAL]] as const) {
        memory.put(await saf.createFile!(ATTACHMENTS, key.split('/').pop()!, 'application/octet-stream'), bytes);
      }
      const row = fileAttachment({ uri: '', localStatus: 'missing', cloudKey: oldKey, fileHash: (await computeSha256Hex(LOCAL))!, contentRev: 1 });

      const result = await backends.syncFileAttachments(withAttachment(row), TREE);

      expect(memory.read(attachmentOf(result)!.uri)).toEqual(LOCAL);
      expect(attachmentOf(result)).toMatchObject({ cloudKey: oldKey, fileHash: row.fileHash });
    });

    it('checks the address of the row when the folder does not have the file of the checksum', async () => {
      let put: (uri: string, bytes: Uint8Array) => void = () => undefined;
      const saf = createSaf((uri, bytes) => put(uri, bytes), true);
      const { backends, memory } = setup({ saf });
      put = memory.put;
      const oldKey = `attachments/att-1.${'a'.repeat(64)}.txt`;
      memory.put(await saf.createFile!(ATTACHMENTS, oldKey.split('/').pop()!, 'application/octet-stream'), new Uint8Array([1, 1, 1]));
      const row = fileAttachment({ uri: '', localStatus: 'missing', cloudKey: oldKey, fileHash: 'b'.repeat(64), contentRev: 1 });

      const result = await backends.syncFileAttachments(withAttachment(row), TREE, undefined, { activationProbe: true });

      expect(attachmentOf(result)).toMatchObject({ cloudKey: oldKey, localStatus: 'available' });
    });

    it('refuses the upload and records no key when the host cannot write SAF folders', async () => {
      const { backends, memory, lines } = setup({ saf: createSaf(() => undefined, false) });
      memory.put(LOCAL_URI, LOCAL);

      const result = await backends.syncFileAttachments(withAttachment(fileAttachment()), TREE);

      expect(attachmentOf(result)?.cloudKey).toBeUndefined();
      expect(lines).toContainEqual(expect.objectContaining({
        message: 'Failed to copy attachment att-1 to sync folder',
        extra: { error: 'SAF attachment writes are unavailable' },
      }));
    });

    it('takes sizes from the one listing: a plaintext folder is judged with no header read, an entry with no listed size is read', async () => {
      const plain = (name: string) => new TextEncoder().encode(`referenced ${name}`);
      const unsized = new Set<string>();
      let put: (uri: string, bytes: Uint8Array) => void = () => undefined;
      const saf = createSaf((uri, bytes) => put(uri, bytes), true);
      const { backends, memory } = setup({ saf });
      put = memory.put;
      saf.listChildren = vi.fn(async (uri: string) => (await saf.readDirectory(uri)).map((child) => {
        const name = decodeURIComponent(child.slice(child.lastIndexOf('%2F') + 3));
        return { uri: child, name, size: unsized.has(name) ? null : memory.read(child)?.length ?? null };
      }));
      memory.put(LOCAL_URI, LOCAL);
      const records: Attachment[] = [];
      for (const name of ['r0.txt', 'r1.txt', 'r2.txt']) {
        memory.put(await saf.createFile!(ATTACHMENTS, name, 'application/octet-stream'), plain(name));
        records.push(fileAttachment({ id: name, title: name, uri: '', localStatus: 'missing', cloudKey: `attachments/${name}`, size: plain(name).length }));
      }
      const data = withAttachment(fileAttachment({ size: LOCAL.length }));
      data.tasks[0].attachments!.push(...records);
      const reads = () => memory.calls.filter((call) => call.startsWith(`readBytesRange ${ATTACHMENTS}`));

      const synced = await backends.syncFileAttachments(data, TREE);
      expect(attachmentOf(synced)?.cloudKey).toBeDefined();
      expect(reads()).toEqual([]);

      memory.put(`${ATTACHMENTS}%2Fr1.txt`, await encryptSyncArtifact(plain('r1.txt'), material, defaultSyncCryptoPrimitives, { kind: 'document' }));
      unsized.add('r1.txt');

      const next = synced as AppData;
      memory.put(`${MANAGED}att-2.txt`, LOCAL);
      next.tasks[0].attachments!.push(fileAttachment({ id: 'att-2', title: 'att-2.txt', uri: `${MANAGED}att-2.txt` }));
      await expect(backends.syncFileAttachments(next, TREE)).rejects.toBeInstanceOf(SyncEncryptionPartlyEncryptedError);
      expect(reads()).toEqual([`readBytesRange ${ATTACHMENTS}%2Fr1.txt`]);
    });

    it('enters a first-sorting subfolder the listing marks as a folder, as desktop\'s Enable does', async () => {
      const ARCHIVE = `${ATTACHMENTS}%2FArchive`;
      const SEALED = `${ARCHIVE}%2Fx.txt`;
      const R0 = `${ATTACHMENTS}%2Fr0.txt`;
      const rows: Record<string, { uri: string; name: string; size: number | null; mime: string | null }[]> = {
        [FOLDER]: [{ uri: ATTACHMENTS, name: 'attachments', size: null, mime: 'vnd.android.document/directory' }],
        [ATTACHMENTS]: [
          { uri: ARCHIVE, name: 'Archive', size: null, mime: 'vnd.android.document/directory' },
          { uri: R0, name: 'r0.txt', size: 3, mime: 'text/plain' },
        ],
        [ARCHIVE]: [{ uri: SEALED, name: 'x.txt', size: null, mime: 'text/plain' }],
      };
      const saf: MobileAttachmentSafPort = {
        readDirectory: async (uri) => (rows[uri] ?? []).map((row) => row.uri),
        listChildren: async (uri) => rows[uri] ?? [],
        makeDirectory: async () => ATTACHMENTS,
        createFile: vi.fn(async () => { throw new Error('no create expected'); }),
        writeBytes: vi.fn(async () => undefined),
      };
      const { backends, memory } = setup({ saf });
      memory.put(LOCAL_URI, LOCAL);
      memory.put(R0, new Uint8Array([1, 2, 3]));
      memory.put(SEALED, await encryptSyncArtifact(new TextEncoder().encode('desktop sealed this'), material, defaultSyncCryptoPrimitives, { kind: 'document' }));
      const data = withAttachment(fileAttachment());
      data.tasks[0].attachments!.push(fileAttachment({ id: 'r0', title: 'r0.txt', uri: '', localStatus: 'missing', cloudKey: 'attachments/r0.txt', size: 3 }));

      await expect(backends.syncFileAttachments(data, TREE)).rejects.toBeInstanceOf(SyncEncryptionPartlyEncryptedError);
      expect(saf.createFile).not.toHaveBeenCalled();
      expect(memory.calls.filter((call) => call.startsWith('readBytesRange'))).toEqual([`readBytesRange ${SEALED}`]);
    });

    it('a device with encryption off uploads nothing beside an attachment an interrupted enable sealed', async () => {
      let put: (uri: string, bytes: Uint8Array) => void = () => undefined;
      const saf = createSaf((uri, bytes) => put(uri, bytes), true);
      const { backends, memory } = setup({ saf });
      put = memory.put;
      memory.put(LOCAL_URI, LOCAL);
      const peer = await saf.createFile!(ATTACHMENTS, 'peer.txt', 'application/octet-stream');
      memory.put(peer, await encryptSyncArtifact(new TextEncoder().encode('peer attachment'), material, defaultSyncCryptoPrimitives, { kind: 'document' }));
      vi.mocked(saf.createFile!).mockClear();

      await expect(backends.syncFileAttachments(withAttachment(fileAttachment()), TREE))
        .rejects.toBeInstanceOf(SyncEncryptionPartlyEncryptedError);

      expect(saf.createFile).not.toHaveBeenCalled();
      expect(saf.writeBytes).not.toHaveBeenCalled();
    });
  });
});
