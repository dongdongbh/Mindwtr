import { describe, expect, it, vi } from 'vitest';
import { createSyncBackendIO, type SyncBackendContext, type SyncTransport } from './sync-backend-io';
import { DropboxConflictError, DropboxUnauthorizedError } from './dropbox';
import { SyncRemoteWriteConflict } from './sync-run-ports';
import type { AppData } from './types';
import { WebDavRemoteWriteConflictError } from './webdav';
import type { SyncRemoteMutationFenceLease } from './sync-remote-fence';
import type { SyncEncryptionPosture } from './sync-run-ports';
import type { SyncCryptoKdfParams, SyncKeyMaterial } from './sync-crypto';
import type { SyncEncryptionRemoteReadLogInput } from './sync-encryption-diagnostics';
import {
    SyncEncryptionRemotePlaintextError,
    SyncEncryptionRemoteVersionUnavailableError,
} from './sync-encryption';

const APP_DATA: AppData = {
    tasks: [], projects: [], sections: [], areas: [], people: [], settings: {},
};

const makeTransport = (overrides: Partial<SyncTransport> = {}): SyncTransport => ({
    webdavGet: vi.fn().mockResolvedValue({
        data: APP_DATA,
        exists: true,
        strongEtag: '"webdav-read-v1"',
    }),
    webdavPut: vi.fn().mockResolvedValue({ fingerprint: 'webdav-fp' }),
    webdavPutLegacyPlaintext: vi.fn().mockResolvedValue({ fingerprint: 'webdav-legacy-fp' }),
    webdavHead: vi.fn().mockResolvedValue({ exists: true, fingerprint: 'webdav-head-fp' }),
    cloudGet: vi.fn().mockResolvedValue(APP_DATA),
    cloudPut: vi.fn().mockResolvedValue({ fingerprint: 'cloud-fp' }),
    cloudHead: vi.fn().mockResolvedValue({ exists: true, fingerprint: 'cloud-head-fp' }),
    fileRead: vi.fn().mockResolvedValue(APP_DATA),
    fileWrite: vi.fn().mockResolvedValue(undefined),
    cloudKitRead: vi.fn().mockResolvedValue(APP_DATA),
    cloudKitWrite: vi.fn().mockResolvedValue(undefined),
    resolveDropboxToken: vi.fn().mockResolvedValue('token'),
    dropboxDownload: vi.fn().mockResolvedValue({ data: APP_DATA, rev: 'rev-1' }),
    dropboxUpload: vi.fn().mockResolvedValue({ rev: 'rev-2' }),
    dropboxMetadata: vi.fn().mockResolvedValue({ rev: 'rev-3' }),
    syncWebdavAttachments: vi.fn().mockResolvedValue(null),
    syncCloudAttachments: vi.fn().mockResolvedValue(null),
    syncDropboxAttachments: vi.fn().mockResolvedValue(null),
    syncFileAttachments: vi.fn().mockResolvedValue(null),
    syncCloudKitAttachments: vi.fn().mockResolvedValue(null),
    ...overrides,
});

const helpers = { ensureLocalSnapshotFresh: () => {} };
const fenceLease = (): SyncRemoteMutationFenceLease => ({
    assertHeld: vi.fn().mockResolvedValue(undefined),
    renew: vi.fn().mockResolvedValue(undefined),
    release: vi.fn().mockResolvedValue(undefined),
});

describe('createSyncBackendIO', () => {
    describe('cloudkit', () => {
        const ctx: SyncBackendContext = { backend: 'cloudkit', cloudProvider: 'selfhosted', dropboxRev: null };

        it('reads, writes, and syncs attachments through the cloudkit transport', async () => {
            const transport = makeTransport();
            const io = createSyncBackendIO(ctx, transport);
            await expect(io.readRemote()).resolves.toBe(APP_DATA);
            expect(transport.cloudKitRead).toHaveBeenCalledTimes(1);

            await io.writeRemote(APP_DATA);
            expect(transport.cloudKitWrite).toHaveBeenCalledWith(APP_DATA);

            await expect(io.readRemoteFingerprint!()).resolves.toBeNull();

            await io.syncAttachments!(APP_DATA, helpers);
            expect(transport.syncCloudKitAttachments).toHaveBeenCalledWith(APP_DATA, helpers);
        });
    });

    describe('webdav', () => {
        it('acquires the WebDAV mutation fence through the platform transport', async () => {
            const lease = fenceLease();
            const acquireWebdavRemoteMutationFence = vi.fn().mockResolvedValue(lease);
            const io = createSyncBackendIO({
                backend: 'webdav', cloudProvider: 'selfhosted',
                webdav: { url: 'https://dav.example.com/data.json' }, dropboxRev: null,
            }, makeTransport({ acquireWebdavRemoteMutationFence }));

            await expect(io.acquireRemoteMutationFence!()).resolves.toBe(lease);
            expect(acquireWebdavRemoteMutationFence).toHaveBeenCalledTimes(1);
        });

        it('bypasses the strong-ETag mutation fence in explicit legacy plaintext mode', async () => {
            const acquireWebdavRemoteMutationFence = vi.fn();
            const io = createSyncBackendIO({
                backend: 'webdav', cloudProvider: 'selfhosted',
                webdav: { url: 'https://dav.example.com/data.json' }, dropboxRev: null,
                allowLegacyWebdavPlaintext: true,
            }, makeTransport({ acquireWebdavRemoteMutationFence }));

            await expect(io.acquireRemoteMutationFence!()).resolves.toBeNull();
            expect(acquireWebdavRemoteMutationFence).not.toHaveBeenCalled();
        });

        it('throws when unconfigured and never touches the transport', async () => {
            const ctx: SyncBackendContext = { backend: 'webdav', cloudProvider: 'selfhosted', webdav: null, dropboxRev: null };
            const transport = makeTransport();
            const io = createSyncBackendIO(ctx, transport);
            await expect(io.readRemote()).rejects.toThrow('WebDAV URL not configured');
            expect(transport.webdavGet).not.toHaveBeenCalled();
        });

        it('normalizes the url into syncUrl before reading, writing, and heading', async () => {
            const ctx: SyncBackendContext = {
                backend: 'webdav', cloudProvider: 'selfhosted',
                webdav: { url: 'https://dav.example.com/mindwtr/data.json/' }, dropboxRev: null,
            };
            const transport = makeTransport();
            const io = createSyncBackendIO(ctx, transport);

            await io.readRemote();
            expect(ctx.syncUrl).toBe('https://dav.example.com/mindwtr/data.json');
            expect(transport.webdavGet).toHaveBeenCalledTimes(1);

            const outcome = await io.writeRemote(APP_DATA);
            expect(transport.webdavPut).toHaveBeenCalledWith(APP_DATA, '"webdav-read-v1"');
            expect(outcome).toEqual({ fingerprint: 'webdav-fp', serverMergedRemoteData: false });

            await expect(io.readRemoteFingerprint!()).resolves.toBe('webdav-head-fp');

            await io.syncAttachments!(APP_DATA, helpers);
            expect(transport.syncWebdavAttachments).toHaveBeenCalledWith(APP_DATA, helpers);
        });

        it('threads the mutation guard into the actual WebDAV write attempt', async () => {
            const ctx: SyncBackendContext = {
                backend: 'webdav', cloudProvider: 'selfhosted',
                webdav: { url: 'https://dav.example.com/data.json' }, dropboxRev: null,
            };
            const transport = makeTransport();
            const io = createSyncBackendIO(ctx, transport);
            const guard = vi.fn().mockResolvedValue(undefined);
            await io.readRemote();

            await io.writeRemote(APP_DATA, guard);

            expect(transport.webdavPut).toHaveBeenCalledWith(APP_DATA, '"webdav-read-v1"', guard);
        });

        it('skips attachment sync when webdav is unconfigured', async () => {
            const ctx: SyncBackendContext = { backend: 'webdav', cloudProvider: 'selfhosted', webdav: null, dropboxRev: null };
            const transport = makeTransport();
            const io = createSyncBackendIO(ctx, transport);
            await expect(io.syncAttachments!(APP_DATA, helpers)).resolves.toBeNull();
            expect(transport.syncWebdavAttachments).not.toHaveBeenCalled();
        });

        it('uses create-only semantics after a confirmed missing read', async () => {
            const ctx: SyncBackendContext = {
                backend: 'webdav', cloudProvider: 'selfhosted',
                webdav: { url: 'https://dav.example.com/data.json' }, dropboxRev: null,
            };
            const transport = makeTransport({
                webdavGet: vi.fn().mockResolvedValue({ data: null, exists: false, strongEtag: null }),
            });
            const io = createSyncBackendIO(ctx, transport);

            await io.readRemote();
            await io.writeRemote(APP_DATA);

            expect(transport.webdavPut).toHaveBeenCalledWith(APP_DATA, null);
        });

        it('refuses to replace an existing document without a strong ETag', async () => {
            const ctx: SyncBackendContext = {
                backend: 'webdav', cloudProvider: 'selfhosted',
                webdav: { url: 'https://dav.example.com/data.json' }, dropboxRev: null,
            };
            const transport = makeTransport({
                webdavGet: vi.fn().mockResolvedValue({ data: APP_DATA, exists: true, strongEtag: null }),
            });
            const io = createSyncBackendIO(ctx, transport);

            await io.readRemote();
            await expect(io.writeRemote(APP_DATA)).rejects.toThrow('safe strong ETag');
            expect(transport.webdavPut).not.toHaveBeenCalled();
        });

        it('degrades an encryption-off cycle to the plaintext write when the read has no strong ETag', async () => {


            const ctx: SyncBackendContext = {
                backend: 'webdav', cloudProvider: 'selfhosted',
                webdav: { url: 'https://dav.example.com/data.json' }, dropboxRev: null,
                syncEncryptionOff: true,
            };
            const webdavGet = vi.fn()
                .mockResolvedValue({ data: APP_DATA, exists: true, strongEtag: null });
            const transport = makeTransport({ webdavGet });
            const io = createSyncBackendIO(ctx, transport);

            await io.readRemote();
            expect(ctx.allowLegacyWebdavPlaintext).toBe(true);
            await expect(io.writeRemote(APP_DATA)).resolves.toEqual({
                fingerprint: 'webdav-legacy-fp',
                serverMergedRemoteData: false,
            });
            expect(transport.webdavPut).not.toHaveBeenCalled();
        });

        it('prefers strong-ETag CAS when the degraded cycle rereads a validator back', async () => {
            const ctx: SyncBackendContext = {
                backend: 'webdav', cloudProvider: 'selfhosted',
                webdav: { url: 'https://dav.example.com/data.json' }, dropboxRev: null,
                syncEncryptionOff: true,
            };
            const webdavGet = vi.fn()
                .mockResolvedValueOnce({ data: APP_DATA, exists: true, strongEtag: null })
                .mockResolvedValueOnce({ data: APP_DATA, exists: true, strongEtag: '"back-v2"' });
            const transport = makeTransport({ webdavGet });
            const io = createSyncBackendIO(ctx, transport);

            await io.readRemote();
            await io.writeRemote(APP_DATA);

            expect(transport.webdavPut).toHaveBeenCalledWith(APP_DATA, '"back-v2"');
            expect(transport.webdavPutLegacyPlaintext).not.toHaveBeenCalled();
        });

        it('leaves an encryption-off cycle on strong-ETag CAS while the read carries a validator', async () => {
            const ctx: SyncBackendContext = {
                backend: 'webdav', cloudProvider: 'selfhosted',
                webdav: { url: 'https://dav.example.com/data.json' }, dropboxRev: null,
                syncEncryptionOff: true,
            };
            const transport = makeTransport();
            const io = createSyncBackendIO(ctx, transport);

            await io.readRemote();
            expect(ctx.allowLegacyWebdavPlaintext).toBeFalsy();
            await io.writeRemote(APP_DATA);

            expect(transport.webdavPut).toHaveBeenCalledWith(APP_DATA, '"webdav-read-v1"');
            expect(transport.webdavPutLegacyPlaintext).not.toHaveBeenCalled();
        });

        it('uses one explicit legacy plaintext write after a matching bounded reread', async () => {
            const ctx: SyncBackendContext = {
                backend: 'webdav', cloudProvider: 'selfhosted',
                webdav: { url: 'https://dav.example.com/data.json' }, dropboxRev: null,
                allowLegacyWebdavPlaintext: true,
            };
            const webdavGet = vi.fn()
                .mockResolvedValue({ data: APP_DATA, exists: true, strongEtag: null });
            const transport = makeTransport({ webdavGet });
            const io = createSyncBackendIO(ctx, transport);
            const guard = vi.fn().mockResolvedValue(undefined);

            await io.readRemote();
            await expect(io.writeRemote(APP_DATA, guard)).resolves.toEqual({
                fingerprint: 'webdav-legacy-fp',
                serverMergedRemoteData: false,
            });

            expect(webdavGet).toHaveBeenCalledTimes(2);
            expect(guard).toHaveBeenCalled();
            expect(transport.webdavPutLegacyPlaintext).toHaveBeenCalledWith(APP_DATA, guard);
            expect(transport.webdavPut).not.toHaveBeenCalled();
        });

        it('uses the bounded one-shot legacy transport when the weak-ETag document became absent', async () => {
            const ctx: SyncBackendContext = {
                backend: 'webdav', cloudProvider: 'selfhosted',
                webdav: { url: 'https://dav.example.com/data.json' }, dropboxRev: null,
                allowLegacyWebdavPlaintext: true,
            };
            const webdavGet = vi.fn()
                .mockResolvedValue({ data: null, exists: false, strongEtag: null });
            const transport = makeTransport({ webdavGet });
            const io = createSyncBackendIO(ctx, transport);

            await io.readRemote();
            await expect(io.writeRemote(APP_DATA)).resolves.toEqual({
                fingerprint: 'webdav-legacy-fp',
                serverMergedRemoteData: false,
            });

            expect(webdavGet).toHaveBeenCalledTimes(2);
            expect(transport.webdavPutLegacyPlaintext).toHaveBeenCalledOnce();
            expect(transport.webdavPutLegacyPlaintext).toHaveBeenCalledWith(APP_DATA);
            expect(transport.webdavPut).not.toHaveBeenCalled();
        });

        it('requeues instead of overwriting when a weak-ETag remote changes before legacy plaintext write', async () => {
            const ctx: SyncBackendContext = {
                backend: 'webdav', cloudProvider: 'selfhosted',
                webdav: { url: 'https://dav.example.com/data.json' }, dropboxRev: null,
                allowLegacyWebdavPlaintext: true,
            };
            const changed = { ...APP_DATA, tasks: [{ id: 'peer' }] } as AppData;
            const webdavGet = vi.fn()
                .mockResolvedValueOnce({ data: APP_DATA, exists: true, strongEtag: null })
                .mockResolvedValueOnce({ data: changed, exists: true, strongEtag: null });
            const transport = makeTransport({ webdavGet });
            const io = createSyncBackendIO(ctx, transport);

            await io.readRemote();
            await expect(io.writeRemote(APP_DATA)).rejects.toBeInstanceOf(SyncRemoteWriteConflict);

            expect(transport.webdavPutLegacyPlaintext).not.toHaveBeenCalled();
            expect(transport.webdavPut).not.toHaveBeenCalled();
        });

        it('upgrades a matching legacy reread to strong-ETag CAS when support appears', async () => {
            const ctx: SyncBackendContext = {
                backend: 'webdav', cloudProvider: 'selfhosted',
                webdav: { url: 'https://dav.example.com/data.json' }, dropboxRev: null,
                allowLegacyWebdavPlaintext: true,
            };
            const webdavGet = vi.fn()
                .mockResolvedValueOnce({ data: APP_DATA, exists: true, strongEtag: null })
                .mockResolvedValueOnce({ data: APP_DATA, exists: true, strongEtag: '"upgraded-v2"' });
            const transport = makeTransport({ webdavGet });
            const io = createSyncBackendIO(ctx, transport);

            await io.readRemote();
            await io.writeRemote(APP_DATA);

            expect(transport.webdavPut).toHaveBeenCalledWith(APP_DATA, '"upgraded-v2"');
            expect(transport.webdavPutLegacyPlaintext).not.toHaveBeenCalled();
        });

        it('maps a conditional WebDAV conflict into SyncRemoteWriteConflict', async () => {
            const ctx: SyncBackendContext = {
                backend: 'webdav', cloudProvider: 'selfhosted',
                webdav: { url: 'https://dav.example.com/data.json' }, dropboxRev: null,
            };
            const transport = makeTransport({
                webdavPut: vi.fn().mockRejectedValue(new WebDavRemoteWriteConflictError(412)),
            });
            const io = createSyncBackendIO(ctx, transport);

            await io.readRemote();
            await expect(io.writeRemote(APP_DATA)).rejects.toBeInstanceOf(SyncRemoteWriteConflict);
        });

        it('preserves a native invalid-JSON read validator for a conditional repair', async () => {
            const ctx: SyncBackendContext = {
                backend: 'webdav', cloudProvider: 'selfhosted',
                webdav: { url: 'https://dav.example.com/data.json' }, dropboxRev: null,
            };
            const invalid = new Error('Invalid WebDAV response: error decoding response body [mindwtr-webdav-version:existing:"broken-v1"]');
            const transport = makeTransport({ webdavGet: vi.fn().mockRejectedValue(invalid) });
            const io = createSyncBackendIO(ctx, transport);

            await expect(io.readRemote()).rejects.toBe(invalid);
            await io.writeRemote(APP_DATA);

            expect(transport.webdavPut).toHaveBeenCalledWith(APP_DATA, '"broken-v1"');
        });
    });

    describe('cloud + selfhosted', () => {
        it('throws when unconfigured', async () => {
            const ctx: SyncBackendContext = { backend: 'cloud', cloudProvider: 'selfhosted', cloud: null, dropboxRev: null };
            const transport = makeTransport();
            const io = createSyncBackendIO(ctx, transport);
            await expect(io.readRemote()).rejects.toThrow('Self-hosted URL not configured');
            expect(transport.cloudGet).not.toHaveBeenCalled();
        });

        it('normalizes the url and reads/writes/heads through the cloud transport', async () => {
            const ctx: SyncBackendContext = {
                backend: 'cloud', cloudProvider: 'selfhosted',
                cloud: { url: 'https://cloud.example.com/v1/data/' }, dropboxRev: null,
            };
            const transport = makeTransport();
            const io = createSyncBackendIO(ctx, transport);

            await io.readRemote();
            expect(ctx.syncUrl).toBe('https://cloud.example.com/v1/data');

            await io.writeRemote(APP_DATA);
            expect(transport.cloudPut).toHaveBeenCalledWith(APP_DATA);

            await io.syncAttachments!(APP_DATA, helpers);
            expect(transport.syncCloudAttachments).toHaveBeenCalledWith(APP_DATA, helpers);
        });

        describe('the server version of the data that this device read', () => {
            const openIO = (overrides: Partial<SyncTransport> = {}) => {
                const calls: string[] = [];
                const transport = makeTransport({
                    cloudHead: vi.fn(async () => {
                        calls.push('head');
                        return { exists: true, fingerprint: `version-${calls.length}` };
                    }),
                    cloudGet: vi.fn(async () => { calls.push('get'); return APP_DATA; }),
                    cloudPut: vi.fn(async () => { calls.push('put'); return {}; }),
                    ...overrides,
                });
                const io = createSyncBackendIO({
                    backend: 'cloud', cloudProvider: 'selfhosted',
                    cloud: { url: 'https://cloud.example.com/v1/data' }, dropboxRev: null,
                }, transport);
                return { calls, io };
            };

            it('is asked before the read and never after it', async () => {
                const { calls, io } = openIO();

                await io.readRemote();

                expect(io.getCachedRemoteFingerprint!()).toBe('version-1');
                await expect(io.readRemoteFingerprint!()).resolves.toBe('version-1');
                expect(calls).toEqual(['head', 'get']);
            });

            it('is asked once when the fast check already asked', async () => {
                const { calls, io } = openIO();

                await expect(io.readRemoteFingerprint!()).resolves.toBe('version-1');
                await io.readRemote();

                expect(io.getCachedRemoteFingerprint!()).toBe('version-1');
                expect(calls).toEqual(['head', 'get']);
            });

            it('is unknown after an upload whose answer has no version', async () => {
                const { calls, io } = openIO();
                await io.readRemote();

                await expect(io.writeRemote(APP_DATA)).resolves.toMatchObject({ fingerprint: null });

                expect(io.getCachedRemoteFingerprint!()).toBeNull();
                await expect(io.readRemoteFingerprint!()).resolves.toBeNull();
                expect(calls).toEqual(['head', 'get', 'put']);
            });

            it('stays unknown, and the read still works, when the server refuses the question', async () => {
                const { io } = openIO({ cloudHead: vi.fn().mockRejectedValue(new Error('Cloud HEAD failed (405)')) });

                await expect(io.readRemote()).resolves.toBe(APP_DATA);

                expect(io.getCachedRemoteFingerprint!()).toBeNull();
                await expect(io.readRemoteFingerprint!()).resolves.toBeNull();
            });
        });
    });

    describe('cloud + dropbox', () => {
        const baseCtx = (): SyncBackendContext => ({
            backend: 'cloud', cloudProvider: 'dropbox', dropboxAppKey: 'app-key', dropboxRev: null,
        });

        it('throws when no app key is configured', async () => {
            const ctx: SyncBackendContext = { backend: 'cloud', cloudProvider: 'dropbox', dropboxAppKey: '', dropboxRev: null };
            const transport = makeTransport();
            const io = createSyncBackendIO(ctx, transport);
            await expect(io.readRemote()).rejects.toThrow('Dropbox app key is not configured');
        });

        it('acquires the Dropbox mutation fence with the auth-retry contract', async () => {
            const lease = fenceLease();
            const resolveDropboxToken = vi.fn()
                .mockResolvedValueOnce('stale-token')
                .mockResolvedValueOnce('fresh-token');
            const acquireDropboxRemoteMutationFence = vi.fn()
                .mockRejectedValueOnce(new DropboxUnauthorizedError())
                .mockResolvedValueOnce(lease);
            const io = createSyncBackendIO(baseCtx(), makeTransport({
                resolveDropboxToken,
                acquireDropboxRemoteMutationFence,
            }));

            await expect(io.acquireRemoteMutationFence!()).resolves.toBe(lease);
            expect(acquireDropboxRemoteMutationFence).toHaveBeenNthCalledWith(1, 'stale-token');
            expect(acquireDropboxRemoteMutationFence).toHaveBeenNthCalledWith(2, 'fresh-token');
        });

        it('reads, caches the rev, writes, and refreshes the fingerprint using the dropbox:v1:rev= format', async () => {
            const ctx = baseCtx();
            const transport = makeTransport();
            const io = createSyncBackendIO(ctx, transport);

            await io.readRemote();
            expect(ctx.dropboxRev).toBe('rev-1');
            expect(io.getCachedRemoteFingerprint!()).toBe('dropbox:v1:rev=rev-1');

            await io.writeRemote(APP_DATA);
            expect(transport.dropboxUpload).toHaveBeenCalledWith('token', APP_DATA, 'rev-1');
            expect(ctx.dropboxRev).toBe('rev-2');

            const fp = await io.readRemoteFingerprint!();
            expect(fp).toBe('dropbox:v1:rev=rev-3');
            expect(ctx.dropboxRev).toBe('rev-3');

            await io.syncAttachments!(APP_DATA, helpers);
            expect(transport.syncDropboxAttachments).toHaveBeenCalledWith(APP_DATA, helpers);
        });

        it('threads the mutation guard through a Dropbox auth refresh retry', async () => {
            const ctx = baseCtx();
            ctx.dropboxRev = 'rev-1';
            const guard = vi.fn().mockResolvedValue(undefined);
            const resolveDropboxToken = vi.fn()
                .mockResolvedValueOnce('stale-token')
                .mockResolvedValueOnce('fresh-token');
            const dropboxUpload = vi.fn()
                .mockRejectedValueOnce(new DropboxUnauthorizedError())
                .mockResolvedValueOnce({ rev: 'rev-2' });
            const io = createSyncBackendIO(ctx, makeTransport({ resolveDropboxToken, dropboxUpload }));

            await io.writeRemote(APP_DATA, guard);

            expect(dropboxUpload).toHaveBeenNthCalledWith(1, 'stale-token', APP_DATA, 'rev-1', guard);
            expect(dropboxUpload).toHaveBeenNthCalledWith(2, 'fresh-token', APP_DATA, 'rev-1', guard);
        });

        it('has no cached fingerprint when no rev is known yet', () => {
            const ctx = baseCtx();
            const io = createSyncBackendIO(ctx, makeTransport());
            expect(io.getCachedRemoteFingerprint!()).toBeNull();
        });

        it('maps a DropboxConflictError from writeRemote into SyncRemoteWriteConflict', async () => {
            const ctx = baseCtx();
            const transport = makeTransport({
                dropboxUpload: vi.fn().mockRejectedValue(new DropboxConflictError()),
            });
            const io = createSyncBackendIO(ctx, transport);
            await expect(io.writeRemote(APP_DATA)).rejects.toBeInstanceOf(SyncRemoteWriteConflict);
        });

        it('retries exactly once on an unauthorized token, then succeeds', async () => {
            const ctx = baseCtx();
            const resolveDropboxToken = vi.fn()
                .mockResolvedValueOnce('stale-token')
                .mockResolvedValueOnce('fresh-token');
            const dropboxDownload = vi.fn()
                .mockRejectedValueOnce(new DropboxUnauthorizedError())
                .mockResolvedValueOnce({ data: APP_DATA, rev: 'rev-1' });
            const transport = makeTransport({ resolveDropboxToken, dropboxDownload });
            const io = createSyncBackendIO(ctx, transport);

            await expect(io.readRemote()).resolves.toBe(APP_DATA);
            expect(resolveDropboxToken).toHaveBeenNthCalledWith(1, false);
            expect(resolveDropboxToken).toHaveBeenNthCalledWith(2, true);
            expect(dropboxDownload).toHaveBeenCalledTimes(2);
        });

        it('gives up after exactly one retry when the token stays unauthorized', async () => {
            const ctx = baseCtx();
            const resolveDropboxToken = vi.fn().mockResolvedValue('token');
            const dropboxDownload = vi.fn().mockRejectedValue(new DropboxUnauthorizedError());
            const transport = makeTransport({ resolveDropboxToken, dropboxDownload });
            const io = createSyncBackendIO(ctx, transport);

            await expect(io.readRemote()).rejects.toBeInstanceOf(DropboxUnauthorizedError);
            expect(resolveDropboxToken).toHaveBeenCalledTimes(2);
            expect(dropboxDownload).toHaveBeenCalledTimes(2);
        });

        it('does not retry a non-auth error', async () => {
            const ctx = baseCtx();
            const resolveDropboxToken = vi.fn().mockResolvedValue('token');
            const dropboxDownload = vi.fn().mockRejectedValue(new Error('HTTP 500'));
            const transport = makeTransport({ resolveDropboxToken, dropboxDownload });
            const io = createSyncBackendIO(ctx, transport);

            await expect(io.readRemote()).rejects.toThrow('HTTP 500');
            expect(resolveDropboxToken).toHaveBeenCalledTimes(1);
            expect(dropboxDownload).toHaveBeenCalledTimes(1);
        });
    });

    describe('file', () => {
        it('does not acquire a provider fence for File Sync', async () => {
            const transport = makeTransport({
                acquireWebdavRemoteMutationFence: vi.fn().mockResolvedValue(fenceLease()),
                acquireDropboxRemoteMutationFence: vi.fn().mockResolvedValue(fenceLease()),
            });
            const io = createSyncBackendIO({
                backend: 'file', cloudProvider: 'selfhosted', filePath: '/tmp/sync', dropboxRev: null,
            }, transport);

            await expect(io.acquireRemoteMutationFence!()).resolves.toBeNull();
            expect(transport.acquireWebdavRemoteMutationFence).not.toHaveBeenCalled();
            expect(transport.acquireDropboxRemoteMutationFence).not.toHaveBeenCalled();
        });

        it('reads, writes, and syncs attachments through the file transport', async () => {
            const ctx: SyncBackendContext = { backend: 'file', cloudProvider: 'selfhosted', filePath: '/tmp/sync', dropboxRev: null };
            const transport = makeTransport();
            const io = createSyncBackendIO(ctx, transport);

            await expect(io.readRemote()).resolves.toBe(APP_DATA);
            expect(transport.fileRead).toHaveBeenCalledTimes(1);

            await io.writeRemote(APP_DATA);
            expect(transport.fileWrite).toHaveBeenCalledWith(APP_DATA);

            await expect(io.readRemoteFingerprint!()).resolves.toBeNull();

            await io.syncAttachments!(APP_DATA, helpers);
            expect(transport.syncFileAttachments).toHaveBeenCalledWith(APP_DATA, helpers);
        });

        it('threads the version from a file read into the matching write', async () => {
            const ctx: SyncBackendContext = {
                backend: 'file', cloudProvider: 'selfhosted', filePath: '/tmp/sync', dropboxRev: null,
            };
            const transport = makeTransport({
                fileRead: vi.fn().mockResolvedValue({
                    data: APP_DATA,
                    fingerprint: 'file-v1',
                    source: 'backup',
                    needsRepair: true,
                }),
            });
            const io = createSyncBackendIO(ctx, transport);

            await expect(io.readRemote()).resolves.toBe(APP_DATA);
            expect(io.requiresRemoteRepair?.()).toBe(true);
            await io.writeRemote(APP_DATA);

            expect(transport.fileWrite).toHaveBeenCalledWith(APP_DATA, 'file-v1');
            expect(io.requiresRemoteRepair?.()).toBe(false);
        });

        it('skips attachment sync when no file path is configured', async () => {
            const ctx: SyncBackendContext = { backend: 'file', cloudProvider: 'selfhosted', filePath: '', dropboxRev: null };
            const transport = makeTransport();
            const io = createSyncBackendIO(ctx, transport);
            await expect(io.syncAttachments!(APP_DATA, helpers)).resolves.toBeNull();
            expect(transport.syncFileAttachments).not.toHaveBeenCalled();
        });
    });

    it('reports the last request url via getSyncUrl', async () => {
        const ctx: SyncBackendContext = {
            backend: 'webdav', cloudProvider: 'selfhosted',
            webdav: { url: 'https://dav.example.com/data.json' }, dropboxRev: null,
        };
        const io = createSyncBackendIO(ctx, makeTransport());
        expect(io.getSyncUrl!()).toBeUndefined();
        await io.readRemote();
        expect(io.getSyncUrl!()).toBe('https://dav.example.com/data.json');
    });
});

describe('WebDAV cached remote fingerprint from a read', () => {
    const ctx = (extra: Partial<SyncBackendContext> = {}): SyncBackendContext => ({
        backend: 'webdav', cloudProvider: 'selfhosted', webdav: { url: 'https://dav.example.com/mindwtr/data.json' }, dropboxRev: null, ...extra,
    });
    const readWith = (strongEtag: string | null, exists = true) => makeTransport({
        webdavGet: vi.fn().mockResolvedValue({ data: exists ? APP_DATA : null, exists, strongEtag }),
    });

    it('keeps the strong ETag of the last read and drops it when a write starts', async () => {
        const io = createSyncBackendIO(ctx(), readWith('"doc-v1"'));
        expect(io.getCachedRemoteFingerprint!()).toBeNull();
        await io.readRemote();
        expect(io.getCachedRemoteFingerprint!()).toBe('webdav:v1:etag="doc-v1"');
        await io.writeRemote(APP_DATA);
        expect(io.getCachedRemoteFingerprint!()).toBeNull();
    });

    it.each([
        ['a weak ETag', 'W/"doc-v1"', true],
        ['an unquoted ETag', 'doc-v1', true],
        ['no ETag', null, true],
        ['a missing document', null, false],
    ])('keeps nothing after a read with %s', async (_name, etag, exists) => {
        const io = createSyncBackendIO(ctx(), readWith(etag, exists));
        await io.readRemote();
        expect(io.getCachedRemoteFingerprint!()).toBeNull();
    });

    it('keeps a strong ETag in the legacy plaintext mode and keeps nothing for a weak ETag', async () => {
        const legacyStrong = createSyncBackendIO(ctx({ allowLegacyWebdavPlaintext: true }), readWith('"doc-v1"'));
        await legacyStrong.readRemote();
        expect(legacyStrong.getCachedRemoteFingerprint!()).toBe('webdav:v1:etag="doc-v1"');

        const legacyWeak = createSyncBackendIO(ctx({ allowLegacyWebdavPlaintext: true }), readWith('W/"doc-v1"'));
        await legacyWeak.readRemote();
        expect(legacyWeak.getCachedRemoteFingerprint!()).toBeNull();
    });

    it('keeps nothing after adopting a fingerprint for a write', async () => {
        const io = createSyncBackendIO(ctx(), readWith('"doc-v1"'));
        await io.readRemote();
        io.adoptRemoteFingerprintForWrite!('webdav:v1:etag="doc-v2"');
        expect(io.getCachedRemoteFingerprint!()).toBeNull();
    });

    it('drops the cached ETag when a later read fails', async () => {
        const webdavGet = vi.fn()
            .mockResolvedValueOnce({ data: APP_DATA, exists: true, strongEtag: '"doc-v1"' })
            .mockRejectedValueOnce(new Error('offline'));
        const io = createSyncBackendIO(ctx(), makeTransport({ webdavGet }));
        await io.readRemote();
        await expect(io.readRemote()).rejects.toThrow('offline');
        expect(io.getCachedRemoteFingerprint!()).toBeNull();
    });
});

describe('adoptRemoteFingerprintForWrite', () => {
    const webdavCtx = (extra: Partial<SyncBackendContext> = {}): SyncBackendContext => ({
        backend: 'webdav',
        cloudProvider: 'selfhosted',
        webdav: { url: 'https://dav.example.com/mindwtr/data.json' },
        dropboxRev: null,
        ...extra,
    });

    it('adopts a strong ETag fingerprint and writes conditionally on it', async () => {
        const transport = makeTransport();
        const io = createSyncBackendIO(webdavCtx(), transport);

        expect(io.adoptRemoteFingerprintForWrite!('webdav:v1:etag="abc123"')).toBe(true);
        await io.writeRemote(APP_DATA);

        expect(transport.webdavGet).not.toHaveBeenCalled();
        expect(transport.webdavPut).toHaveBeenCalledWith(APP_DATA, '"abc123"');
    });

    it('refuses a weak ETag, a mtime/length fingerprint, and an unrecognized one', () => {
        const io = createSyncBackendIO(webdavCtx(), makeTransport());

        expect(io.adoptRemoteFingerprintForWrite!('webdav:v1:etag=W/"abc123"')).toBe(false);
        expect(io.adoptRemoteFingerprintForWrite!('webdav:v1:etag=abc123')).toBe(false);
        expect(io.adoptRemoteFingerprintForWrite!('webdav:v1:mtime=Mon, 01 Jun 2026 00:00:00 GMT:len=42')).toBe(false);
        expect(io.adoptRemoteFingerprintForWrite!('cloud:v1:etag="abc123"')).toBe(false);
        expect(io.adoptRemoteFingerprintForWrite!('')).toBe(false);
    });

    it('refuses in the WebDAV legacy plaintext compatibility mode', () => {
        const io = createSyncBackendIO(webdavCtx({ allowLegacyWebdavPlaintext: true }), makeTransport());

        expect(io.adoptRemoteFingerprintForWrite!('webdav:v1:etag="abc123"')).toBe(false);
    });

    it('refuses after adopting nothing, leaving the unconditional-write refusal intact', async () => {
        const io = createSyncBackendIO(webdavCtx(), makeTransport());

        expect(io.adoptRemoteFingerprintForWrite!('webdav:v1:etag=W/"abc123"')).toBe(false);
        await expect(io.writeRemote(APP_DATA)).rejects.toThrow(/document version is unavailable/);
    });

    it('adopts a Dropbox rev and uploads against it', async () => {
        const transport = makeTransport();
        const ctx: SyncBackendContext = {
            backend: 'cloud',
            cloudProvider: 'dropbox',
            dropboxAppKey: 'app-key',
            dropboxRev: null,
        };
        const io = createSyncBackendIO(ctx, transport);

        expect(io.adoptRemoteFingerprintForWrite!('dropbox:v1:rev=rev-7')).toBe(true);
        await io.writeRemote(APP_DATA);

        expect(transport.dropboxDownload).not.toHaveBeenCalled();
        expect(transport.dropboxUpload).toHaveBeenCalledWith('token', APP_DATA, 'rev-7');
    });

    it('refuses a malformed Dropbox fingerprint', () => {
        const io = createSyncBackendIO(
            { backend: 'cloud', cloudProvider: 'dropbox', dropboxAppKey: 'app-key', dropboxRev: null },
            makeTransport(),
        );

        expect(io.adoptRemoteFingerprintForWrite!('dropbox:v1:rev=')).toBe(false);
        expect(io.adoptRemoteFingerprintForWrite!('webdav:v1:etag="abc"')).toBe(false);
    });

    it('refuses on backends without a conditional-write primitive', () => {
        const selfhosted = createSyncBackendIO(
            { backend: 'cloud', cloudProvider: 'selfhosted', cloud: { url: 'https://cloud.example.com' }, dropboxRev: null },
            makeTransport(),
        );
        const file = createSyncBackendIO(
            { backend: 'file', cloudProvider: 'selfhosted', filePath: '/tmp/data.json', dropboxRev: null },
            makeTransport(),
        );
        const cloudkit = createSyncBackendIO(
            { backend: 'cloudkit', cloudProvider: 'selfhosted', dropboxRev: null },
            makeTransport(),
        );

        expect(selfhosted.adoptRemoteFingerprintForWrite!('cloud:v1:etag="abc"')).toBe(false);
        expect(file.adoptRemoteFingerprintForWrite!('file:v1:gen=7')).toBe(false);
        expect(cloudkit.adoptRemoteFingerprintForWrite!('anything')).toBe(false);
    });
});


describe('createSyncBackendIO webdav encryption posture', () => {
    class DesktopNoKeyError extends Error {
        constructor() {
            super('SYNC_ENCRYPTION_REMOTE_ENCRYPTED: the WebDAV remote is encrypted and this device has no key');
            this.name = 'SyncEncryptionTerminalError';
        }
    }
    class MobileNoKeyError extends Error {
        constructor() {
            super('sync passphrase required');
            this.name = 'SyncEncryptionNoKeyError';
        }
    }

    const MATERIAL: SyncKeyMaterial = {
        key: new Uint8Array(32),
        salt: Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]),
        params: { algorithm: 'argon2id', memoryKiB: 65536, iterations: 3, parallelism: 1 },
    };
    const DISCOVERED_SALT = Uint8Array.from([9, 9, 9, 9, 9, 9, 9, 9]);

    const makePosture = (
        platform: 'desktop-native' | 'desktop-web' | 'mobile',
        material: SyncKeyMaterial | null,
    ) => {


        const calls = {
            events: [] as string[],
            reads: [] as SyncEncryptionRemoteReadLogInput[],
            encryptionDiscovered: [] as { salt: Uint8Array; params: SyncCryptoKdfParams }[],
            weakEtag: [] as (string | null)[],
        };
        const posture: SyncEncryptionPosture = {
            material,
            logRemoteRead: (input) => { calls.events.push('log'); calls.reads.push(input); },
            onRemotePlaintextDiscovered: async () => { calls.events.push('mark-plaintext'); },
            onRemoteEncryptionDiscovered: async (discovered) => {
                calls.events.push('mark-encrypted');
                calls.encryptionDiscovered.push(discovered);
            },
            noKeyError: () => {
                calls.events.push('build-no-key-error');
                return platform === 'mobile' ? new MobileNoKeyError() : new DesktopNoKeyError();
            },
            onWeakEtagPlaintextRead: (etag) => { calls.events.push('weak-etag'); calls.weakEtag.push(etag); },
        };
        return { posture, calls };
    };

    const webdavCtx = (overrides: Partial<SyncBackendContext> = {}): SyncBackendContext => ({
        backend: 'webdav',
        cloudProvider: 'selfhosted',
        webdav: { url: 'https://dav.example.com/data.json' },
        dropboxRev: null,
        ...overrides,
    });

    const platforms = ['desktop-native', 'desktop-web', 'mobile'] as const;

    it('verifies recovery only after an existing encrypted read with a strong version', async () => {
        for (const mode of ['encrypted', 'absent', 'plaintext', 'weak', 'failed'] as const) {
            const { posture } = makePosture('desktop-native', mode === 'plaintext' ? null : MATERIAL);
            const verified = vi.fn();
            posture.onRemoteEncryptionVerified = verified;
            const read = mode === 'failed'
                ? vi.fn().mockRejectedValue(new Error('authentication failed'))
                : vi.fn().mockResolvedValue({
                    state: 'data', data: mode === 'absent' ? null : APP_DATA,
                    exists: mode !== 'absent', strongEtag: mode === 'weak' ? null : '"v1"',
                });
            const io = createSyncBackendIO(webdavCtx(), makeTransport({ webdavGet: read }), posture);
            if (mode === 'weak' || mode === 'failed') {
                await expect(io.readRemote()).rejects.toThrow();
            } else {
                await io.readRemote();
            }
            expect(verified).toHaveBeenCalledTimes(mode === 'encrypted' ? 1 : 0);
        }
    });

    describe.each(platforms)('%s', (platform) => {
        it('fails the cycle when the remote went back to plaintext', async () => {
            const { posture, calls } = makePosture(platform, MATERIAL);
            const io = createSyncBackendIO(
                webdavCtx(),
                makeTransport({
                    webdavGet: vi.fn().mockResolvedValue({
                        state: 'remote-plaintext', exists: true, strongEtag: '"plain-v1"',
                    }),
                }),
                posture,
            );

            await expect(io.readRemote()).rejects.toBeInstanceOf(SyncEncryptionRemotePlaintextError);

            expect(calls.events).toEqual(['log', 'mark-plaintext']);
            expect(calls.reads).toEqual([{
                artifact: 'data.json', exists: true, kind: 'plaintext',
                version: 'strong', decision: 'plaintext-discovered',
            }]);
        });

        it('persists the discovery then raises the platform no-key error on a strong ETag', async () => {
            const { posture, calls } = makePosture(platform, null);
            const io = createSyncBackendIO(
                webdavCtx({ syncEncryptionOff: false }),
                makeTransport({
                    webdavGet: vi.fn().mockResolvedValue({
                        state: 'encrypted-no-key', salt: DISCOVERED_SALT, params: MATERIAL.params,
                        exists: true, strongEtag: '"enc-v1"',
                    }),
                }),
                posture,
            );

            const error = await io.readRemote().catch((err: unknown) => err);
            expect((error as Error).name).toBe(
                platform === 'mobile' ? 'SyncEncryptionNoKeyError' : 'SyncEncryptionTerminalError',
            );
            expect(calls.events).toEqual(['log', 'mark-encrypted', 'build-no-key-error']);
            expect(calls.encryptionDiscovered).toEqual([{ salt: DISCOVERED_SALT, params: MATERIAL.params }]);
            expect(calls.reads[0]).toMatchObject({
                artifact: 'data.json.enc', kind: 'encrypted', version: 'strong',
                headerSalt: DISCOVERED_SALT, headerKdf: MATERIAL.params, decision: 'no-key',
            });
        });

        it('refuses without persisting a discovery when the encrypted remote has no strong ETag', async () => {
            const { posture, calls } = makePosture(platform, null);
            const io = createSyncBackendIO(
                webdavCtx({ syncEncryptionOff: false }),
                makeTransport({
                    webdavGet: vi.fn().mockResolvedValue({
                        state: 'encrypted-no-key', salt: DISCOVERED_SALT, params: MATERIAL.params,
                        exists: true, strongEtag: 'W/"weak-v1"',
                    }),
                }),
                posture,
            );

            await expect(io.readRemote()).rejects.toBeInstanceOf(SyncEncryptionRemoteVersionUnavailableError);


            expect(calls.events).toEqual(['log']);
            expect(calls.encryptionDiscovered).toEqual([]);
            expect(calls.reads[0]).toMatchObject({ version: 'weak', decision: 'version-unavailable' });
        });

        it('reports an absent remote without refusing', async () => {
            const { posture, calls } = makePosture(platform, null);
            const io = createSyncBackendIO(
                webdavCtx({ syncEncryptionOff: true }),
                makeTransport({
                    webdavGet: vi.fn().mockResolvedValue({ data: null, exists: false, strongEtag: null }),
                }),
                posture,
            );

            await expect(io.readRemote()).resolves.toBeNull();
            expect(calls.reads[0]).toMatchObject({
                artifact: 'data.json', exists: false, kind: 'absent', version: 'none', decision: 'absent',
            });
            expect(calls.weakEtag).toEqual([]);
        });

        it('degrades an existing plaintext remote without a strong ETag to the legacy posture', async () => {
            const { posture, calls } = makePosture(platform, null);
            const ctx = webdavCtx({ syncEncryptionOff: true });
            const io = createSyncBackendIO(
                ctx,
                makeTransport({
                    webdavGet: vi.fn().mockResolvedValue({ data: APP_DATA, exists: true, strongEtag: null }),
                }),
                posture,
            );

            await expect(io.readRemote()).resolves.toBe(APP_DATA);
            expect(calls.reads[0]).toMatchObject({
                artifact: 'data.json', kind: 'plaintext', version: 'none', decision: 'legacy-plaintext',
            });
            expect(calls.events).toEqual(['log', 'weak-etag']);
            expect(calls.weakEtag).toEqual([null]);
            expect(ctx.allowLegacyWebdavPlaintext).toBe(true);
        });

        it('decrypts an encrypted remote that carries a strong ETag', async () => {
            const { posture, calls } = makePosture(platform, MATERIAL);
            const io = createSyncBackendIO(
                webdavCtx({ syncEncryptionOff: false }),
                makeTransport({
                    webdavGet: vi.fn().mockResolvedValue({
                        state: 'data', data: APP_DATA, exists: true, strongEtag: '"enc-v2"',
                    }),
                }),
                posture,
            );

            await expect(io.readRemote()).resolves.toBe(APP_DATA);
            expect(calls.reads[0]).toMatchObject({
                artifact: 'data.json.enc', kind: 'encrypted', version: 'strong',
                headerSalt: MATERIAL.salt, headerKdf: MATERIAL.params, foreignSalt: false, decision: 'decrypt',
            });
            expect(calls.weakEtag).toEqual([]);
        });

        it('refuses a keyed cycle that resolved no material (difference 5: fail closed)', async () => {


            const { posture, calls } = makePosture(platform, null);
            const ctx = webdavCtx({ syncEncryptionOff: false });
            const io = createSyncBackendIO(
                ctx,
                makeTransport({
                    webdavGet: vi.fn().mockResolvedValue({ data: APP_DATA, exists: true, strongEtag: null }),
                }),
                posture,
            );

            await expect(io.readRemote()).rejects.toBeInstanceOf(SyncEncryptionRemoteVersionUnavailableError);
            expect(calls.reads[0]).toMatchObject({
                artifact: 'data.json.enc', kind: 'encrypted', version: 'none',
                decision: 'version-unavailable',
            });

            expect(calls.events).toEqual(['log']);
            expect(ctx.allowLegacyWebdavPlaintext).toBeUndefined();
        });

        it('refuses an encrypted cycle whose existing remote lost its strong ETag', async () => {
            const { posture } = makePosture(platform, MATERIAL);
            const io = createSyncBackendIO(
                webdavCtx({ syncEncryptionOff: false }),
                makeTransport({
                    webdavGet: vi.fn().mockResolvedValue({
                        state: 'data', data: APP_DATA, exists: true, strongEtag: 'W/"weak-v2"',
                    }),
                }),
                posture,
            );

            await expect(io.readRemote()).rejects.toBeInstanceOf(SyncEncryptionRemoteVersionUnavailableError);
        });
    });

    it('works with a port that omits the optional compatibility-line member', async () => {

        const reads: SyncEncryptionRemoteReadLogInput[] = [];
        const ctx = webdavCtx({ syncEncryptionOff: true });
        const io = createSyncBackendIO(
            ctx,
            makeTransport({
                webdavGet: vi.fn().mockResolvedValue({ data: APP_DATA, exists: true, strongEtag: null }),
            }),
            {
                material: null,
                logRemoteRead: (input) => { reads.push(input); },
                onRemotePlaintextDiscovered: () => {},
                onRemoteEncryptionDiscovered: () => {},
                noKeyError: () => new Error('no key'),
            },
        );

        await expect(io.readRemote()).resolves.toBe(APP_DATA);
        expect(reads[0]).toMatchObject({ decision: 'legacy-plaintext' });
        expect(ctx.allowLegacyWebdavPlaintext).toBe(true);
    });

    it('applies the same decision to the legacy write path reread', async () => {
        const { posture, calls } = makePosture('mobile', null);
        const webdavGet = vi.fn()
            .mockResolvedValueOnce({ data: APP_DATA, exists: true, strongEtag: null })
            .mockResolvedValueOnce({ state: 'remote-plaintext', exists: true, strongEtag: null });
        const io = createSyncBackendIO(
            webdavCtx({ syncEncryptionOff: true }),
            makeTransport({ webdavGet }),
            posture,
        );

        await expect(io.readRemote()).resolves.toBe(APP_DATA);
        await expect(io.writeRemote(APP_DATA)).rejects.toBeInstanceOf(SyncEncryptionRemotePlaintextError);

        expect(calls.events).toEqual(['log', 'weak-etag', 'log', 'mark-plaintext']);
        expect(calls.reads).toHaveLength(2);
    });
});
