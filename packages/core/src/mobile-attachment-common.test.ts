import { describe, expect, it, vi } from 'vitest';
import type { AppData, Attachment } from './types';
import { computeSha256Hex } from './attachment-hash';
import { createMobileAttachmentFiles } from './mobile-attachment-files';
import { SyncEncryptionPartlyEncryptedError } from './sync-encryption';
import { createMobileAttachmentCommon, type MobileAttachmentCommonHost, type MobileAttachmentUploadTask } from './mobile-attachment-common';
import { AttachmentFileInstallerUnavailableError, type AttachmentFileInstallResult } from './mobile-attachment-installer';
import { defaultSyncCryptoPrimitives, SYNC_CRYPTO_DEFAULT_KDF_PARAMS, type SyncKeyMaterial } from './sync-crypto';
import { WebDavRemoteWriteConflictError } from './webdav';
import { applyAttachmentPatches, AttachmentUploadTooLargeError } from './attachment-transfer';
import { sanitizeAppDataForRemote } from './sync-helpers';
import { getMergeComparableSignature } from './sync-signatures';
import { CACHE, createMemoryFileSystem, createMemoryStorage, createRecordingLog, MANAGED } from './__fixtures__/mobile-attachment-fakes';
import { createSyncEncryptionStateStore } from './sync-encryption-local-state';
import { SYNC_ENCRYPTION_STATE_KEY } from './sync-storage-keys';

const now = '2026-09-28T00:00:00.000Z';
const bytes = (...values: number[]) => new Uint8Array(values);
const material: SyncKeyMaterial = { key: new Uint8Array(32).fill(7), salt: new Uint8Array(16).fill(1), params: SYNC_CRYPTO_DEFAULT_KDF_PARAMS };

const attachment = (overrides: Partial<Attachment> = {}): Attachment => ({
  id: 'att-1',
  kind: 'file',
  title: 'notes.txt',
  uri: `${MANAGED}att-1.txt`,
  localStatus: 'available',
  createdAt: now,
  updatedAt: now,
  ...overrides,
});

const setup = (options: {
  sha256?: (bytes: Uint8Array) => Promise<string>;
  install?: (stagedPath: string, targetPath: string) => Promise<AttachmentFileInstallResult>;
  installerMayBeMissing?: boolean;
  timersPaused?: boolean;
  createUploadTask?: () => MobileAttachmentUploadTask | null;
  preparePlaintextDownload?: MobileAttachmentCommonHost['preparePlaintextDownload'];
  encryption?: Partial<MobileAttachmentCommonHost['encryption']>;
} = {}) => {
  const memory = createMemoryFileSystem({ sha256: options.sha256 });
  const { log, lines } = createRecordingLog();
  const files = createMobileAttachmentFiles({
    fs: memory.fs,
    storage: createMemoryStorage().storage,
    getSecureConfigValue: async () => null,
    log,
    fetch: vi.fn() as unknown as typeof fetch,
    dropboxAuth: { getValidAccessToken: async () => '', forceRefreshAccessToken: async () => '' },
    core: { isSandboxMode: () => false },
  });
  const installAttachmentFileGeneration = vi.fn(async (
    stagedPath: string,
    targetPath: string,
    _expected: unknown,
    _sha256: string,
  ): Promise<AttachmentFileInstallResult> => {
    if (options.install) return options.install(stagedPath, targetPath);
    await memory.fs.move(stagedPath, targetPath);
    return { status: 'installed' };
  });
  const logSyncEncryptionEvent = vi.fn(async () => undefined);
  const createUploadTask = vi.fn(options.createUploadTask ?? (() => null));
  const common = createMobileAttachmentCommon({
    fs: memory.fs,
    files,
    crypto: defaultSyncCryptoPrimitives,
    encryption: { logSyncEncryptionEvent, getSyncEncryptionStatus: async () => ({ state: 'off' }), ...options.encryption },
    installer: { installAttachmentFileGeneration },
    installerMayBeMissing: () => options.installerMayBeMissing === true,
    timersPaused: () => options.timersPaused === true,
    uploads: { createUploadTask },
    preparePlaintextDownload: options.preparePlaintextDownload,
  });
  return { common, files, memory, lines, installAttachmentFileGeneration, logSyncEncryptionEvent, createUploadTask };
};

const stagedFiles = (keys: Iterable<string>) => [...keys].filter((key) => key.includes('.mindwtr-download-'));
const SOURCE_TOKEN = '27bc6994-c737-48ea-8e69-8c2f963858c5';

describe('mobile attachment common: private plaintext preparation', () => {
  it('omits preparation when the host does not bind it', () => {
    expect(setup().common).not.toHaveProperty('prepareAttachmentDownloadBytes');
  });

  it('hands off verified plaintext without mutating metadata or touching files', async () => {
    const preparePlaintextDownload = vi.fn(async () => ({ kind: 'prepared-source' as const, sourceToken: SOURCE_TOKEN }));
    const { common, memory, installAttachmentFileGeneration } = setup({ preparePlaintextDownload });
    const payload = bytes(1, 2, 3);
    const hash = (await computeSha256Hex(payload))!;
    const target = Object.freeze(attachment({ fileHash: hash.toUpperCase() }));
    const before = { ...target };
    const controller = new AbortController();

    await expect(common.prepareAttachmentDownloadBytes!(target, target.uri!, payload, controller.signal))
      .resolves.toEqual({ kind: 'prepared-plaintext', sourceToken: SOURCE_TOKEN, sha256: hash, size: 3 });
    expect(preparePlaintextDownload).toHaveBeenCalledWith({
      attachmentId: target.id, targetURI: target.uri, expectation: { kind: 'absent' }, sha256: hash, size: 3,
    }, payload, controller.signal);
    expect(target).toEqual(before);
    expect(memory.calls).toEqual([]);
    expect(installAttachmentFileGeneration).not.toHaveBeenCalled();
  });

  it('rejects a wrong plaintext hash before the source callback', async () => {
    const preparePlaintextDownload = vi.fn(async () => ({ kind: 'prepared-source' as const, sourceToken: SOURCE_TOKEN }));
    const { common, memory, installAttachmentFileGeneration } = setup({ preparePlaintextDownload });

    await expect(common.prepareAttachmentDownloadBytes!(attachment({ fileHash: 'a'.repeat(64) }), `${MANAGED}att-1.txt`, bytes(1)))
      .rejects.toThrow('Integrity validation failed');
    expect(preparePlaintextDownload).not.toHaveBeenCalled();
    expect(memory.calls).toEqual([]);
    expect(installAttachmentFileGeneration).not.toHaveBeenCalled();
  });

  it.each([
    ['null', null],
    ['missing kind', { sourceToken: SOURCE_TOKEN }],
    ['missing token', { kind: 'prepared-source' }],
    ['extra field', { kind: 'prepared-source', sourceToken: SOURCE_TOKEN, path: '/tmp/source' }],
    ['installed', { kind: 'installed', sourceToken: SOURCE_TOKEN }],
    ['uppercase UUID', { kind: 'prepared-source', sourceToken: SOURCE_TOKEN.toUpperCase() }],
    ['UUIDv1', { kind: 'prepared-source', sourceToken: SOURCE_TOKEN.replace('-48ea-', '-18ea-') }],
    ['wrong variant', { kind: 'prepared-source', sourceToken: SOURCE_TOKEN.replace('-8e69-', '-7e69-') }],
    ['path token', { kind: 'prepared-source', sourceToken: `${MANAGED}source` }],
  ])('rejects a %s source reply without an installer fallback', async (_name, reply) => {
    const { common, memory, installAttachmentFileGeneration } = setup({ preparePlaintextDownload: async () => reply as never });

    await expect(common.prepareAttachmentDownloadBytes!(attachment(), `${MANAGED}att-1.txt`, bytes(1)))
      .rejects.toThrow('Attachment download source is invalid');
    expect(memory.calls).toEqual([]);
    expect(installAttachmentFileGeneration).not.toHaveBeenCalled();
  });

  it('propagates a source refusal without scratch writes or fallback', async () => {
    const failure = new Error('Source refused');
    const { common, memory, installAttachmentFileGeneration } = setup({ preparePlaintextDownload: async () => { throw failure; } });

    await expect(common.prepareAttachmentDownloadBytes!(attachment(), `${MANAGED}att-1.txt`, bytes(1))).rejects.toBe(failure);
    expect(memory.calls).toEqual([]);
    expect(installAttachmentFileGeneration).not.toHaveBeenCalled();
  });

  it('checks cancellation before admission and after the source callback settles', async () => {
    const controller = new AbortController();
    const reason = new Error('Canceled selected download');
    const preparePlaintextDownload = vi.fn(async () => {
      controller.abort(reason);
      return { kind: 'prepared-source' as const, sourceToken: SOURCE_TOKEN };
    });
    const { common, memory } = setup({ preparePlaintextDownload });

    await expect(common.prepareAttachmentDownloadBytes!(attachment(), `${MANAGED}att-1.txt`, bytes(1), controller.signal))
      .rejects.toBe(reason);
    expect(preparePlaintextDownload).toHaveBeenCalledTimes(1);
    await expect(common.prepareAttachmentDownloadBytes!(attachment(), `${MANAGED}att-1.txt`, bytes(1), controller.signal))
      .rejects.toBe(reason);
    expect(preparePlaintextDownload).toHaveBeenCalledTimes(1);
    expect(memory.calls).toEqual([]);
  });

  it('keeps ordinary installation on the installer when a source adapter is bound', async () => {
    const preparePlaintextDownload = vi.fn(async () => ({ kind: 'prepared-source' as const, sourceToken: SOURCE_TOKEN }));
    const { common, memory, installAttachmentFileGeneration } = setup({ preparePlaintextDownload });
    const target = attachment();

    await expect(common.installAttachmentDownloadBytes(target, MANAGED, target.uri!, bytes(1), { kind: 'absent' })).resolves.toBe(true);
    expect(installAttachmentFileGeneration).toHaveBeenCalledTimes(1);
    expect(memory.read(target.uri!)).toEqual(bytes(1));
    expect(preparePlaintextDownload).not.toHaveBeenCalled();
  });
});

describe('mobile attachment common: download installation', () => {
  it('stages the bytes in the managed folder and installs that exact generation', async () => {
    const { common, memory, installAttachmentFileGeneration } = setup();
    const target = attachment();
    const payload = bytes(1, 2, 3);
    const sha256 = await computeSha256Hex(payload);

    await expect(common.installAttachmentDownloadBytes(target, MANAGED, target.uri!, payload, { kind: 'absent' })).resolves.toBe(true);

    const [stagedPath, targetPath, expectation, digest] = installAttachmentFileGeneration.mock.calls[0];
    expect(stagedPath).toMatch(/^file:\/\/\/data\/files\/attachments\/\.mindwtr-download-\d+-\d+-[0-9a-f]+-att-1\.staged$/);
    expect([targetPath, expectation, digest]).toEqual([`${MANAGED}att-1.txt`, { kind: 'absent' }, sha256]);
    expect(target.fileHash).toBe(sha256);
    expect(memory.read(`${MANAGED}att-1.txt`)).toEqual(payload);
    expect(stagedFiles(memory.files.keys())).toEqual([]);
  });

  it('keeps the staged generation when the installer reports a local conflict', async () => {
    const { common, memory } = setup({ install: async (stagedPath) => ({ status: 'conflict', preservedPath: stagedPath }) });
    const target = attachment();

    await expect(common.installAttachmentDownloadBytes(target, MANAGED, target.uri!, bytes(1), { kind: 'absent' })).resolves.toBe(false);

    expect(stagedFiles(memory.files.keys())).toHaveLength(1);
    expect(target.fileHash).toBeUndefined();
  });

  const setupWithUnlinkedFile = () => {
    const env = setup();
    const targetPath = `${MANAGED}att-1.txt`;
    env.memory.put(targetPath, bytes(9));
    env.installAttachmentFileGeneration.mockImplementation(async (stagedPath, target, expected) => {
      if ((expected as { kind: string }).kind === 'absent') return { status: 'conflict', preservedPath: stagedPath };
      await env.memory.fs.move(target, `${target}.kept`);
      await env.memory.fs.move(stagedPath, target);
      return { status: 'installed', preservedPath: `${target}.kept` };
    });
    return { ...env, targetPath };
  };

  it('sets a file aside that no attachment uses, and installs the synced version in its place', async () => {
    const { common, memory, installAttachmentFileGeneration, lines, targetPath } = setupWithUnlinkedFile();
    const target = attachment({ uri: '', localStatus: 'missing' });

    await expect(common.installAttachmentDownloadBytes(target, MANAGED, targetPath, bytes(1), { kind: 'absent' }, undefined, true)).resolves.toBe(true);

    expect(installAttachmentFileGeneration.mock.calls.map(([, , expected]) => expected))
      .toEqual([{ kind: 'absent' }, { kind: 'present', sha256: await computeSha256Hex(bytes(9)) }]);
    expect(memory.read(targetPath)).toEqual(bytes(1));
    expect(memory.read(`${targetPath}.kept`)).toEqual(bytes(9));
    expect(stagedFiles(memory.files.keys())).toEqual([]);
    expect(lines.filter((line) => line.extra?.releaseCheck === 'v1.4.2/unlinked-attachment-replaced')).toHaveLength(1);
  });

  it.each<[string, Partial<Attachment>, boolean]>([
    ['during a setup check', { uri: '' }, false],
    ['when the attachment names a file', { uri: `${MANAGED}att-1.txt` }, true],
    ['when an upload waits', { uri: '', pendingContentUpload: true }, true],
    ['when an edit may come back', { uri: '', staleContentHash: `${'0'.repeat(16)}${'a'.repeat(48)}` }, true],
  ])('leaves the file at the download place alone %s', async (_label, overrides, replaceUnlinkedFile) => {
    const { common, memory, installAttachmentFileGeneration, targetPath } = setupWithUnlinkedFile();

    await expect(common.installAttachmentDownloadBytes(
      attachment(overrides), MANAGED, targetPath, bytes(1), { kind: 'absent' }, undefined, replaceUnlinkedFile,
    )).resolves.toBe(false);

    expect(installAttachmentFileGeneration).toHaveBeenCalledTimes(1);
    expect(memory.read(targetPath)).toEqual(bytes(9));
  });

  it('fails closed as a conflict where the native installer may be missing', async () => {
    const { common, memory } = setup({
      installerMayBeMissing: true,
      install: async () => { throw new AttachmentFileInstallerUnavailableError(); },
    });

    await expect(common.installAttachmentDownloadBytes(attachment(), MANAGED, `${MANAGED}att-1.txt`, bytes(1), { kind: 'absent' })).resolves.toBe(false);
    expect(stagedFiles(memory.files.keys())).toHaveLength(1);
    expect(memory.read(`${MANAGED}att-1.txt`)).toBeUndefined();
  });

  it('fails loudly and removes its stage when a production build has no installer', async () => {
    const { common, memory } = setup({ install: async () => { throw new AttachmentFileInstallerUnavailableError(); } });

    await expect(common.installAttachmentDownloadBytes(attachment(), MANAGED, `${MANAGED}att-1.txt`, bytes(1), { kind: 'absent' }))
      .rejects.toMatchObject({ code: 'ATTACHMENT_FILE_INSTALLER_UNAVAILABLE' });
    expect(stagedFiles(memory.files.keys())).toEqual([]);
  });

  it('rejects bytes whose hash differs from the recorded one before any install', async () => {
    const { common, memory, installAttachmentFileGeneration } = setup();
    const target = attachment({ fileHash: 'a'.repeat(64) });
    memory.put(`${MANAGED}att-1.txt`, bytes(9));

    await expect(common.installAttachmentDownloadBytes(target, MANAGED, target.uri!, bytes(1, 2), { kind: 'absent' }))
      .rejects.toThrow('Integrity validation failed');
    expect(installAttachmentFileGeneration).not.toHaveBeenCalled();
    expect(memory.read(`${MANAGED}att-1.txt`)).toEqual(bytes(9));
    expect(stagedFiles(memory.files.keys())).toEqual([]);
  });

  it('reads a staged download in 64 KiB chunks', async () => {
    const { common, memory } = setup();
    const staged = `${MANAGED}.mindwtr-download-1-1-abc-att-1.staged`;
    const payload = new Uint8Array(150_000).map((_, index) => index % 251);
    memory.put(staged, payload);

    await expect(common.readAttachmentDownloadStageBytes(staged)).resolves.toEqual(payload);
    expect(memory.calls.filter((call) => call.startsWith('readBytesRange'))).toHaveLength(3);
  });
});

describe('mobile attachment common: encryption seam (#1056)', () => {
  it('refuses plaintext upload and download with the real locked state store, while proven off remains supported', async () => {
    const values = new Map([[SYNC_ENCRYPTION_STATE_KEY, JSON.stringify({ state: 'remote-encrypted-no-key' })]]);
    const store = createSyncEncryptionStateStore({
      storage: {
        getItem: async (name) => values.get(name) ?? null,
        setItem: async (name, value) => { values.set(name, value); },
        removeItem: async (name) => { values.delete(name); },
      },
      secureConfig: { getSecureConfigValue: async () => null, setSecureConfigValue: async () => {}, deleteSecureConfigValue: async () => {} },
      readActiveScope: async () => null,
      log: { info: () => {}, warn: () => {} },
    });
    const { common } = setup({ encryption: { getSyncEncryptionStatus: store.getSyncEncryptionStatus } });
    const material = await store.getSyncEncryptionMaterial();
    expect(material).toBeNull();
    const plaintext = bytes(1, 2, 3);
    await expect(common.openAttachmentBytesFromDownload(plaintext, material, 'attachments/a.txt')).rejects.toThrow('ATTACHMENT_POSTURE');
    await expect(common.sealAttachmentBytesForUpload(plaintext, material, 'attachments/a.txt')).rejects.toThrow('ATTACHMENT_POSTURE');
    await store.syncEncryptionLocalState.write(null);
    expect(await common.openAttachmentBytesFromDownload(plaintext, null, 'attachments/a.txt')).toBe(plaintext);
    expect(await common.sealAttachmentBytesForUpload(plaintext, null, 'attachments/a.txt')).toBe(plaintext);
  });
  it('seals on upload, authenticates identity on download and refuses plaintext while enabled', async () => {
    const { common, logSyncEncryptionEvent } = setup({ encryption: { getSyncEncryptionStatus: async () => ({ state: 'enabled' }) } });
    const plaintext = bytes(1, 2, 3, 4);

    const sealed = await common.sealAttachmentBytesForUpload(plaintext, material, 'attachments/att-1.txt');
    expect(sealed).not.toEqual(plaintext);
    await expect(common.openAttachmentBytesFromDownload(sealed, material, 'attachments/att-1.txt')).resolves.toEqual(plaintext);
    await expect(common.openAttachmentBytesFromDownload(plaintext, material, 'attachments/att-1.txt')).rejects.toThrow('PLAINTEXT_ATTACHMENT');
    await expect(setup().common.sealAttachmentBytesForUpload(plaintext, null, 'attachments/att-1.txt')).resolves.toBe(plaintext);
    expect(logSyncEncryptionEvent).toHaveBeenCalledWith('remote-read', expect.objectContaining({ decision: 'seal' }));
  });
});

describe('mobile attachment common: a partly encrypted location', () => {
  it('never takes ciphertext as an attachment\'s bytes when this device has no key', async () => {
    const { common } = setup({ encryption: { getSyncEncryptionStatus: async () => ({ state: 'enabled' }) } });
    const sealed = await common.sealAttachmentBytesForUpload(bytes(1, 2, 3, 4), material, 'attachments/att-1.txt');
    await expect(common.openAttachmentBytesFromDownload(sealed, null, 'attachments/att-1.txt'))
      .rejects.toThrow('ATTACHMENT_POSTURE');
  });
});

describe('mobile attachment common: upload snapshots', () => {
  it('rejects an oversized source before copying it', async () => {
    const { common, memory } = setup();
    memory.put(`${MANAGED}att-1.txt`, new Uint8Array(16));

    await expect(common.createMobileAttachmentUploadSnapshotWithLimit(`${MANAGED}att-1.txt`, attachment(), 15))
      .rejects.toBeInstanceOf(AttachmentUploadTooLargeError);
    expect(memory.calls.some((call) => call.startsWith('copy'))).toBe(false);
  });

  it('hashes an app-private copy in the cache and deletes it on dispose', async () => {
    const { common, memory } = setup();
    memory.put(`${MANAGED}att-1.txt`, bytes(5, 6));

    const snapshot = await common.createMobileAttachmentUploadSnapshot(`${MANAGED}att-1.txt`, attachment());

    expect(snapshot?.sourcePath.startsWith(`${CACHE}mindwtr-upload-`)).toBe(true);
    expect(snapshot?.fileHash).toBe(await computeSha256Hex(bytes(5, 6)));
    await snapshot?.dispose();
    expect([...memory.files.keys()]).toEqual([`${MANAGED}att-1.txt`]);
  });
});

describe('mobile attachment common: a host that hashes files itself', () => {
  const hex = async (bytes: Uint8Array) => (await computeSha256Hex(bytes))!;

  it('hashes the snapshot through the host and never reads its bytes into memory', async () => {
    const { common, memory } = setup({ sha256: hex });
    memory.put(`${MANAGED}att-1.txt`, bytes(5, 6, 7));

    const snapshot = await common.createMobileAttachmentUploadSnapshot(`${MANAGED}att-1.txt`, attachment());

    expect(snapshot?.fileHash).toBe(await hex(bytes(5, 6, 7)));
    expect(snapshot?.stat.size).toBe(3);
    expect(memory.calls.filter((call) => call.startsWith('readBytes'))).toEqual([]);
    expect(memory.calls.some((call) => call.startsWith(`sha256 ${CACHE}mindwtr-upload-`))).toBe(true);
  });

  it('hashes a managed file through the host', async () => {
    const { files, memory } = setup({ sha256: hex });
    memory.put(`${MANAGED}att-1.txt`, bytes(1, 2));

    expect(await files.computeAttachmentFileHash(`${MANAGED}att-1.txt`)).toBe(await hex(bytes(1, 2)));
    expect(memory.calls.filter((call) => call.startsWith('readBytes'))).toEqual([]);
  });
});

describe('mobile attachment common: streamed uploads', () => {
  it('rechecks current posture before the native task publishes any plaintext', async () => {
    const task = { uploadAsync: vi.fn().mockResolvedValue({ status: 201 }) };
    let observations = 0;
    const { common } = setup({
      createUploadTask: () => task,
      encryption: { getSyncEncryptionStatus: async () => ({ state: ++observations === 1 ? 'off' : 'remote-encrypted-no-key' }) },
    });
    await expect(common.uploadWebdavFileWithFileSystem('https://dav.example.com/a.txt', `${MANAGED}a.txt`,
      'text/plain', 'fixture', 'synthetic', false, undefined, undefined, undefined, null)).rejects.toThrow('ATTACHMENT_POSTURE');
    expect(task.uploadAsync).not.toHaveBeenCalled();
  });
  const upload = (common: ReturnType<typeof setup>['common'], url: string, fileUri: string, {
    expectedEtag = null,
    signal,
  }: {
    expectedEtag?: string | null;
    signal?: AbortSignal;
  } = {}) => common.uploadWebdavFileWithFileSystem(
    url,
    fileUri,
    'text/plain',
    'me',
    'pw',
    false,
    undefined,
    undefined,
    signal,
    expectedEtag,
  );
  it('leaves a WebDAV overwrite to the buffered PUT, whose redirect core refuses', async () => {


    const task = { uploadAsync: vi.fn(async () => ({ status: 200 })), cancelAsync: vi.fn(async () => undefined) };
    const { common, createUploadTask } = setup({ createUploadTask: () => task });

    await expect(upload(common, 'https://dav.example.com/a.txt', `${MANAGED}att-1.txt`, { expectedEtag: '"v1"' }))
      .resolves.toBe(false);
    expect(createUploadTask).not.toHaveBeenCalled();
  });

  it('refuses cleartext to a public host before creating a task (SEC-10a)', async () => {
    const { common, createUploadTask } = setup();

    await expect(upload(common, 'http://dav.example.com/a.txt', `${MANAGED}att-1.txt`)).rejects.toThrow(/HTTPS/);
    expect(createUploadTask).not.toHaveBeenCalled();
  });

  it('falls back to the buffered PUT without a task or for a non-file uri', async () => {
    const { common, createUploadTask } = setup();

    await expect(upload(common, 'https://dav.example.com/a.txt', 'content://provider/x')).resolves.toBe(false);
    expect(createUploadTask).not.toHaveBeenCalled();
    await expect(upload(common, 'https://dav.example.com/a.txt', `${MANAGED}att-1.txt`)).resolves.toBe(false);
    expect(createUploadTask).toHaveBeenCalledTimes(1);
  });

  it('creates only a new file for a null ETag and maps 412 to a write conflict', async () => {
    const task = { uploadAsync: vi.fn(async () => ({ status: 412 })), cancelAsync: vi.fn(async () => undefined) };
    const { common, createUploadTask } = setup({ createUploadTask: () => task });

    await expect(upload(common, 'https://dav.example.com/a.txt', `${MANAGED}att-1.txt`, { expectedEtag: null }))
      .rejects.toBeInstanceOf(WebDavRemoteWriteConflictError);
    expect(createUploadTask).toHaveBeenCalledWith(
      'https://dav.example.com/a.txt',
      `${MANAGED}att-1.txt`,
      {
        httpMethod: 'PUT',
        headers: {
          'Content-Type': 'text/plain',
          Authorization: 'Basic bWU6cHc=',
          'If-None-Match': '*',
          'User-Agent': 'Mindwtr',
        },
      },
      expect.any(Function),
    );
  });

  it('rejects an aborted upload only after the native task confirms its cancellation', async () => {
    let finishUpload!: () => void;
    const task = {
      uploadAsync: vi.fn(() => new Promise<{ status: number }>((resolve) => { finishUpload = () => resolve({ status: 0 }); })),
      cancelAsync: vi.fn(async () => undefined),
    };
    const { common } = setup({ createUploadTask: () => task });
    const controller = new AbortController();
    let settled = false;

    const pending = upload(common, 'https://dav.example.com/a.txt', `${MANAGED}att-1.txt`, { signal: controller.signal })
      .finally(() => { settled = true; });
    await vi.waitFor(() => expect(task.uploadAsync).toHaveBeenCalledOnce());
    controller.abort(new Error('cycle aborted'));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(task.cancelAsync).toHaveBeenCalledTimes(1);
    expect(settled).toBe(false);
    finishUpload();
    await expect(pending).rejects.toThrow('cycle aborted');
  });

  it('does not wait on a timer Android has paused in the background', async () => {
    const { common } = setup({ timersPaused: true });
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');

    await common.waitForAttachmentSyncDelay(60_000);

    expect(setTimeoutSpy).not.toHaveBeenCalled();
    setTimeoutSpy.mockRestore();
  });
});

describe('mobile attachment common: pre-passes', () => {
  it.each(['prepare', 'winner'] as const)('refuses optional bespoke %s hash admission before reading oversized bytes', async (kind) => {
    const { common, memory, files } = setup();
    const item = attachment({ cloudKey: 'attachments/att-1.txt', fileHash: 'a'.repeat(64), contentSize: 1, contentMtimeMs: 0 });
    memory.put(item.uri!, bytes(1, 2, 3));
    const before = { ...item };
    const hash = vi.spyOn(files, 'computeAttachmentFileHash');
    const pending = kind === 'prepare'
      ? common.prepareBespokeAttachmentContentCandidate(item, item.uri!, 2)
      : common.checkBespokeAttachmentRemoteWinner(item, item.uri!, 2);

    await expect(pending).rejects.toBeInstanceOf(AttachmentUploadTooLargeError);
    expect(item).toEqual(before);
    expect(hash).not.toHaveBeenCalled();
    expect(memory.calls.filter((call) => /^(readBytes|copy|sha256) /.test(call))).toEqual([]);
  });

  it('never records a remote winner the merge took, but has not installed, as an own edit (bespoke prepare)', async () => {
    const { common, memory } = setup();
    const OLD = bytes(1, 2, 3);

    const item = attachment({ cloudKey: 'attachments/att-1.txt', fileHash: 'b'.repeat(64), contentRev: 2,
      staleContentHash: (await computeSha256Hex(OLD))! });
    memory.put(item.uri!, OLD);
    const before = { ...item };
    expect(await common.prepareBespokeAttachmentContentCandidate(item, item.uri!)).toBe(false);
    expect(item).toEqual(before);
  });

  it('marks the first checksum of a waiting file, so the merge knows that it was never sent', async () => {
    const { common, memory } = setup();
    const hash = (await computeSha256Hex(bytes(9, 9)))!;
    const waiting = attachment({ contentRev: 1, pendingContentUpload: true });
    memory.put(waiting.uri!, bytes(9, 9));

    expect(await common.prepareBespokeAttachmentContentCandidate(waiting, waiting.uri!)).toBe(true);
    expect(waiting).toMatchObject({ fileHash: hash, contentRev: 1, pendingContentUpload: true, staleContentHash: hash });
  });

  it('keeps an edited file in the check after the merge, and replaces exactly the old copy', async () => {
    const { common, memory } = setup();
    const OLD_HASH = (await computeSha256Hex(bytes(1, 2, 3)))!;
    const EDIT_HASH = (await computeSha256Hex(bytes(9, 9)))!;
    const settled = attachment({ cloudKey: 'attachments/att-1.txt', fileHash: OLD_HASH, contentRev: 1, contentMtimeMs: 1, contentSize: 3 });
    memory.put(settled.uri!, bytes(9, 9));

    expect(await common.checkBespokeAttachmentRemoteWinner(settled, settled.uri!)).toEqual({ kind: 'none', metadataChanged: true });
    expect(settled).toMatchObject({ fileHash: OLD_HASH, contentRev: 1, staleContentHash: OLD_HASH });
    expect(settled.contentMtimeMs).toBeUndefined();

    const winner = attachment({ cloudKey: 'attachments/att-1.txt', fileHash: 'b'.repeat(64), contentRev: 2, staleContentHash: OLD_HASH });
    expect(await common.checkBespokeAttachmentRemoteWinner(winner, winner.uri!)).toEqual({ kind: 'none', metadataChanged: false });
    winner.staleContentHash = EDIT_HASH;
    expect(await common.checkBespokeAttachmentRemoteWinner(winner, winner.uri!)).toMatchObject({ kind: 'download', expectation: { kind: 'present', sha256: EDIT_HASH } });

    expect(await common.prepareBespokeAttachmentContentCandidate(settled, settled.uri!)).toBe(true);
    expect(settled).toMatchObject({ fileHash: EDIT_HASH, contentRev: 2, pendingContentUpload: true });
  });

  it('invokes optional upload stat admission before copying an empty foreign source', async () => {
    const { common, memory } = setup();
    const uri = 'file:///data/files/provider-copy.txt';
    memory.put(uri, new Uint8Array(0));
    const original = attachment({ uri });
    const attachmentsById = new Map([[original.id, original]]);
    const refusal = new AttachmentUploadTooLargeError(1, 0);
    const assertUploadStat = vi.fn(() => { throw refusal; });

    await expect(common.migrateAttachmentsLocallyBeforeSync(attachmentsById, undefined, 0, assertUploadStat))
      .rejects.toBe(refusal);

    expect(assertUploadStat).toHaveBeenCalledTimes(1);
    expect(assertUploadStat).toHaveBeenCalledWith(expect.objectContaining({ size: 0 }));
    expect(attachmentsById.get(original.id)).toBe(original);
    expect([...memory.files.keys()]).toEqual([uri]);
    expect(memory.calls.filter((call) => /^(readBytes|readBytesRange|copy|sha256|writeBytes|move|delete) /.test(call))).toEqual([]);
  });

  it('migrates at most three outside files per pass and drops unreadable ones from the round', async () => {
    const { common, memory } = setup();
    const attachmentsById = new Map<string, Attachment>();
    for (const id of ['a', 'b', 'c', 'd']) {
      memory.put(`content://provider/${id}`, bytes(1));
      attachmentsById.set(id, attachment({ id, uri: `content://provider/${id}` }));
    }
    memory.fail('getInfo', new Error('Permission denied'), 'content://provider/a');

    const patches = await common.migrateAttachmentsLocallyBeforeSync(attachmentsById);

    expect([...patches.keys()]).toEqual(['b', 'c', 'd']);
    expect(attachmentsById.has('a')).toBe(false);
    expect(attachmentsById.get('b')?.uri).toBe(`${MANAGED}b.txt`);
  });

  it('relinks an outside path to its managed file once, with no remote change and no merge conflict', async () => {
    const { common, memory } = setup();
    const outside = 'file:///var/mobile/Containers/Data/Application/old-container/Documents/attachments/att-1.txt';
    memory.put(outside, bytes(1, 2));
    memory.put(`${MANAGED}att-1.txt`, bytes(1, 2));
    const original = attachment({ uri: outside, size: 2, cloudKey: 'attachments/att-1.txt', fileHash: 'a'.repeat(64) });
    const data: AppData = {
      tasks: [{ id: 'task-1', title: 'Task', status: 'next', tags: [], contexts: [], createdAt: now, updatedAt: now,
        rev: 2, revBy: 'device-a', attachments: [original] }],
      projects: [], sections: [], areas: [], people: [], settings: {},
    };

    const patches = await common.migrateAttachmentsLocallyBeforeSync(new Map([[original.id, original]]));
    const relinked = applyAttachmentPatches(data, patches);

    expect(relinked.tasks[0].attachments).toEqual([{ ...original, uri: `${MANAGED}att-1.txt` }]);
    expect(memory.calls.filter((call) => /^(copy|writeBytes|move) /.test(call))).toEqual([]);
    expect(relinked.tasks[0]).toMatchObject({ rev: 2, revBy: 'device-a', updatedAt: now });
    expect(getMergeComparableSignature(relinked.tasks[0])).toBe(getMergeComparableSignature(data.tasks[0]));
    expect(sanitizeAppDataForRemote(relinked)).toEqual(sanitizeAppDataForRemote(data));
    const second = new Map((relinked.tasks[0].attachments ?? []).map((item) => [item.id, item] as const));
    expect((await common.migrateAttachmentsLocallyBeforeSync(second)).size).toBe(0);
  });

  it('clears a cloud key only on a definitive not-found; an unanswered probe keeps the pass incomplete', async () => {
    const { common, memory } = setup();
    memory.put(`${MANAGED}att-1.txt`, bytes(1));
    memory.put(`${MANAGED}att-2.txt`, bytes(1));
    const recordPatch = vi.fn();
    const attachmentsById = new Map([
      ['att-1', attachment({ cloudKey: 'attachments/att-1.txt' })],
      ['att-2', attachment({ id: 'att-2', uri: `${MANAGED}att-2.txt`, cloudKey: 'attachments/att-2.txt' })],
    ]);

    await expect(common.reconcileRemoteAttachmentPresence({
      label: 'Cloud',
      attachmentsById,
      createProbe: async () => async (candidate) => (candidate.id === 'att-1' ? false : null),
      recordPatch,
    })).resolves.toBe(false);
    expect(recordPatch).toHaveBeenCalledTimes(1);
    expect(recordPatch).toHaveBeenCalledWith(expect.objectContaining({ id: 'att-1', cloudKey: undefined }));
  });

  it('asks the remote nothing when no attachment could be re-uploaded', async () => {
    const { common } = setup();
    const createProbe = vi.fn(async () => null);

    await expect(common.reconcileRemoteAttachmentPresence({
      label: 'Cloud',
      attachmentsById: new Map([['att-1', attachment({ cloudKey: 'attachments/att-1.txt' })]]),
      createProbe,
      recordPatch: vi.fn(),
    })).resolves.toBe(true);
    expect(createProbe).not.toHaveBeenCalled();
  });
});
