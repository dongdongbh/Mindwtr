import { createAutoSyncController } from './auto-sync-controller';
import { withRetry } from './retry-utils';
import { computeSha256Hex } from './attachment-hash';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DOMParser } from '@xmldom/xmldom';

import { createMobileSyncService, type MobileSyncServiceHost } from './mobile-sync-service';
import { createMobileSyncTriggers, syncResultCycleStartChangeAt } from './mobile-sync-triggers';
import { classifySyncFailure } from './mobile-sync-utils';
import { NativeAttachmentCleanupUnconfirmedError } from './native-attachment-cleanup';
import { LocalSyncAbort } from './sync-client-helpers';
import { SyncRemoteMutationFenceBusyError } from './sync-remote-fence';
import { SyncRemoteWriteConflict } from './sync-run-ports';
import { performSyncCycle } from './sync';
import { createSyncEncryptionStateStore, readSyncLocationScope } from './sync-encryption-local-state';
import { defaultSyncCryptoPrimitives, deriveSyncKeyMaterial, encryptSyncArtifact, inspectSyncArtifact } from './sync-crypto';
import { assertSyncAttachmentEncryptionPosture } from './sync-encryption';
import { createSyncEncryptionService } from './sync-encryption-service';
import { createMobileAttachmentBackends, type MobileAttachmentBackendsCoreFunctions } from './mobile-attachment-backends';
import { createMobileAttachmentCommon } from './mobile-attachment-common';
import { createMobileAttachmentFiles } from './mobile-attachment-files';
import { createMobileCloudKitAttachmentSync } from './mobile-cloudkit-attachment-sync';
import { createMemoryFileSystem, createRecordingLog, MANAGED } from './__fixtures__/mobile-attachment-fakes';
import { getBaseSyncUrl, getCloudBaseUrl } from './attachment-paths';
import { createNextRecurringTask } from './recurrence';
import { createWebdavCapabilityProofStore } from './webdav-capability-proof';
import { SYNC_BACKEND_KEY, SYNC_ENCRYPTION_KEY_KEY, SYNC_ENCRYPTION_STATE_KEY, WEBDAV_PASSWORD_KEY, WEBDAV_URL_KEY, WEBDAV_USERNAME_KEY, CLOUD_PROVIDER_KEY, CLOUD_URL_KEY, CLOUD_TOKEN_KEY, SYNC_PATH_KEY } from './sync-storage-keys';
import type { AppData, Attachment } from './types';
import { clearAttachmentUploadGiveUps, createAttachmentUploadFailureLedger, getAttachmentUploadNoteKey, getHeldUploadRetryAt, recordNeverUploadedAttachmentRefusal } from './attachment-upload-refusal';
import { consoleLogger, setLogger } from './logger';
import { findPendingAttachmentUploads } from './sync-helpers';
import * as payloadTrace from './sync-payload-trace';

const emptyData = (): AppData => ({
  tasks: [],
  projects: [],
  sections: [],
  areas: [],
  people: [],
  settings: {},
} as AppData);

const emptyStats = {
  tasks: { mergedTotal: 0, conflicts: 0, conflictIds: [], maxClockSkewMs: 0, timestampAdjustments: 0 },
  projects: { mergedTotal: 0, conflicts: 0, conflictIds: [], maxClockSkewMs: 0, timestampAdjustments: 0 },
  sections: { mergedTotal: 0, conflicts: 0, conflictIds: [], maxClockSkewMs: 0, timestampAdjustments: 0 },
  areas: { mergedTotal: 0, conflicts: 0, conflictIds: [], maxClockSkewMs: 0, timestampAdjustments: 0 },
};

type FakeOptions = {
  values?: Record<string, string>;
  secrets?: Record<string, string>;
  offline?: boolean;
  isFossBuild?: boolean;
  dropboxAppKey?: string;
};


const createFakeHost = (options: FakeOptions = {}) => {
  const values = new Map(Object.entries(options.values ?? {}));
  const secrets = new Map(Object.entries(options.secrets ?? {}));
  const storage = {
    getItem: vi.fn(async (key: string) => values.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => { values.set(key, value); }),
    removeItem: vi.fn(async (key: string) => { values.delete(key); }),
  };
  const logs: Array<{ level: string; message: string; extra?: Record<string, string>; force?: boolean }> = [];
  const syncErrors: string[] = [];
  const store = {
    lastDataChangeAt: 1,
    settings: {} as AppData['settings'],

    _allTasks: [], _allProjects: [], _allSections: [], _allAreas: [], _allPeople: [],
    _tasksById: new Map(), _projectsById: new Map(), _sectionsById: new Map(), _areasById: new Map(), _peopleById: new Map(),
    setError: vi.fn(),
    fetchData: vi.fn(async () => undefined),
  };
  const remote = { data: null as AppData | null, etag: 0 };
  const fenceOwners: string[] = [];
  const saved: AppData[] = [];
  const encryption = createSyncEncryptionStateStore({
    storage,
    secureConfig: {
      getSecureConfigValue: async (key) => secrets.get(key) ?? null,
      setSecureConfigValue: async (key, value) => { secrets.set(key, value); },
      deleteSecureConfigValue: async (key) => { secrets.delete(key); },
    },
    readActiveScope: async () => null,
    log: { info: () => undefined, warn: () => undefined },
  });
  const proof = createWebdavCapabilityProofStore(storage);
  const lease = { token: 'lease' };
  const host: MobileSyncServiceHost<typeof lease> = {
    storage,
    getSecureConfigValue: async (key) => secrets.get(key) ?? null,
    platform: {
      os: () => 'android',
      isFossBuild: options.isFossBuild === true,
      dropboxAppKey: () => options.dropboxAppKey ?? '',
    },
    network: {
      getState: async () => (options.offline
        ? { isConnected: false, isInternetReachable: false, isAirplaneModeEnabled: false }
        : { isConnected: true, isInternetReachable: true, isAirplaneModeEnabled: false }),
      subscribe: () => ({ remove: () => undefined }),
    },
    localData: {
      getData: async () => emptyData(),
      saveData: async (data) => { saved.push(data); },
      readTokenOf: () => ({ epoch: 0, generation: 0 }),
    },
    log: {
      info: (message, context) => { logs.push({ level: 'info', message, extra: context?.extra, force: context?.force }); },
      warn: (message, context) => { logs.push({ level: 'warn', message, extra: context?.extra }); },
      syncError: async (error, context) => {
        syncErrors.push(`${error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error)} ${context.url ?? ''}`);
        return null;
      },
      sanitize: (message) => message,
    },
    externalCalendars: { load: async () => [], save: async () => undefined },
    fetch: vi.fn(async () => { throw new Error('no network in tests'); }) as unknown as typeof fetch,
    crypto: {} as MobileSyncServiceHost<unknown>['crypto'],
    encryption,
    ensureWebdavCapabilityProof: (config, probe, proofOptions) => proof.ensureWebdavCapabilityProof(config, probe, proofOptions),
    dropboxAuth: {
      isConnected: async () => true,
      getValidAccessToken: async () => 'token',
      forceRefreshAccessToken: async () => 'token',
      getValidAccessTokenForTokens: async (_clientId, tokens) => ({ accessToken: 'token', tokens }),
      forceRefreshAccessTokenForTokens: async (_clientId, tokens) => ({ accessToken: 'token', tokens }),
    },
    fileSync: {
      readVersioned: async () => ({ data: emptyData(), fingerprint: 'file:v1:absent', needsRepair: true }),
      write: async () => undefined,
      resolveUri: async (uri) => uri,
      isBookmarksAvailable: () => false,
      resolveBookmark: async () => null,
      acquireLease: async () => lease,
      revalidateLease: async () => undefined,
      releaseLease: async () => undefined,
    },
    attachments: {
      syncWebdav: async () => false,
      syncCloud: async () => false,
      syncDropbox: async () => false,
      syncFile: async () => false,
      cleanupTempFiles: async () => undefined,
      hasCompletedPresenceReconciliation: async () => false,
      hasPendingWork: async () => false,
      runCleanup: async ({ appData }) => ({ appData, shouldInvalidateFastSyncState: false }),
    },
    core: {
      useTaskStore: {
        getState: () => store as never,
        setState: vi.fn(),
      },
      flushPendingSave: async () => undefined,
      getInMemoryAppDataSnapshot: () => emptyData(),
      isSandboxMode: () => false,
      isWorkspaceTransitionActive: () => false,
      performSyncCycle: vi.fn(async (io) => {
        const local = await io.readLocal();
        const remoteData = await io.readRemote();
        const merged = remoteData ?? local;
        const data = { ...merged, settings: { ...merged.settings, lastSyncStatus: 'success' as const, lastSyncAt: '2026-09-28T12:00:00.000Z' } };
        await io.writeLocal(data);
        await io.writeRemote(data);
        return { status: 'success', stats: emptyStats, data } as never;
      }),
      withRetry: async (operation) => operation(),
      probeWebdavSyncCompatibility: vi.fn(async () => 'strong-etag' as const),
      webdavGetSyncDocument: vi.fn(async () => ({
        state: 'data' as const,
        data: remote.data,
        exists: remote.data !== null,
        strongEtag: remote.data !== null ? `"${remote.etag}"` : null,
      })) as never,
      webdavPutSyncDocument: vi.fn(async (_url: string, data: AppData) => {
        remote.data = data;
        remote.etag += 1;
        return { etag: `"${remote.etag}"` };
      }) as never,
      webdavHeadFile: vi.fn(async () => ({ exists: remote.data !== null, fingerprint: `webdav:v1:etag="${remote.etag}"`, etag: `"${remote.etag}"` })) as never,
      acquireSyncRemoteMutationFence: vi.fn(async (_port, fenceOptions) => {
        fenceOwners.push(fenceOptions.ownerId);
        return { assertHeld: async () => undefined, renew: async () => undefined, release: async () => undefined } as never;
      }),
      createWebdavSyncRemoteMutationFencePort: vi.fn(() => ({}) as never),
      createDropboxSyncRemoteMutationFencePort: vi.fn(() => ({}) as never),
    },
  };
  return { host, values, secrets, logs, syncErrors, store, remote, fenceOwners, saved, encryption };
};

const useRealAttachmentBackends = <Lease>(host: MobileSyncServiceHost<Lease>, uri: string, onFilePublished: () => void, core: Partial<MobileAttachmentBackendsCoreFunctions> = {},
  limits: Pick<Parameters<typeof createMobileAttachmentBackends>[0], 'maxWebdavBufferedUploadBytes' | 'maxCloudBufferedUploadBytes' | 'maxDropboxBufferedUploadBytes'> = {}) => {
  const memory = createMemoryFileSystem({});
  memory.put(uri, new Uint8Array([1, 2, 3]));
  const { log } = createRecordingLog();
  const files = createMobileAttachmentFiles({ fs: memory.fs, storage: host.storage, getSecureConfigValue: host.getSecureConfigValue, log,
    fetch: host.fetch, dropboxAuth: host.dropboxAuth, core: { isSandboxMode: () => false } });
  const installer = {
    installAttachmentFileGeneration: async (stagedPath: string, targetPath: string) => {
      await memory.fs.move(stagedPath, targetPath);
      return { status: 'installed' as const };
    },
    recoverFileSyncAttachmentPublications: async () => undefined,
    reserveFileSyncAttachmentPublication: async (targetPath: string) => ({ operationId: 'op-1', stagedPath: `${targetPath}.stage`, targetPath }),
    claimFileSyncAttachmentPublication: async () => undefined,
    publishImmutableAttachmentFileGeneration: async (stagedPath: string, targetPath: string) => {
      onFilePublished();
      await memory.fs.move(stagedPath, targetPath);
      return { status: 'published' as const };
    },
    completeFileSyncAttachmentPublication: async () => undefined,
    abandonFileSyncAttachmentPublication: async () => undefined,
    retainFileSyncAttachmentPublicationForInvalidTarget: async () => undefined,
    clearFileSyncAttachmentPublicationRecovery: async () => undefined,
    hashAttachmentFileGeneration: async () => { throw new Error('native hash not configured'); },
  };
  const common = createMobileAttachmentCommon({ fs: memory.fs, files, crypto: defaultSyncCryptoPrimitives, encryption: host.encryption, installer,
    installerMayBeMissing: () => false, timersPaused: () => true, uploads: { createUploadTask: () => null } });
  const backends = createMobileAttachmentBackends({ ...limits, fs: memory.fs, files, common, installer, log, core: { withRetry: (operation) => operation(), ...core } });
  host.attachments = {
    ...host.attachments,
    syncWebdav: (data, config, signal, options) => backends.syncWebdavAttachments(data, config, getBaseSyncUrl(config.url), signal, options),
    syncCloud: (data, config, options) => backends.syncCloudAttachments(data, config, getCloudBaseUrl(config.url), options),
    syncDropbox: backends.syncDropboxAttachments,
    syncFile: backends.syncFileAttachments,
    hasPendingWork: (data, options) => files.hasPendingAttachmentSyncWork(data, options),
    isUploadSourceGone: (attachment) => files.isAttachmentUploadSourceGone(attachment),
    canUpload: (attachment) => files.canUploadAttachment(attachment),
  };
  return { memory, files, common };
};

const WEBDAV_VALUES = {
  [SYNC_BACKEND_KEY]: 'webdav',
  [WEBDAV_URL_KEY]: 'https://dav.example.com/Mindwtr',
  [WEBDAV_USERNAME_KEY]: 'alex',
};

describe('mobile sync service behind fake ports', () => {
  it('invalidating sync configuration clears attachment download backoff', () => {
    const { host } = createFakeHost();
    const clearDownloadBackoff = vi.fn();
    host.attachments.clearDownloadBackoff = clearDownloadBackoff;
    const service = createMobileSyncService(host);
    service.clearMobileSyncConfigCache();
    expect(clearDownloadBackoff).toHaveBeenCalledTimes(1);
  });

  it('a sync settings change lets an attachment the server refused 3 times upload again', () => {
    const stamp = '2026-12-10T00:00:00.000Z';
    const refused: Attachment = {
      id: 'attachment-refused', kind: 'file', title: 'photo.jpg', uri: '/local/photo.jpg',
      localStatus: 'available', createdAt: stamp, updatedAt: stamp,
    };
    const data = {
      tasks: [{ id: 't-refused', title: 'Task', status: 'inbox', createdAt: stamp, updatedAt: stamp, attachments: [refused] }],
      projects: [], sections: [], areas: [], settings: {},
    } as unknown as AppData;
    const replaced: Attachment = { ...refused, id: 'attachment-replaced', cloudKey: 'attachments/a.jpg', pendingContentUpload: true };
    const ledger = createAttachmentUploadFailureLedger();
    const service = createMobileSyncService(createFakeHost().host);
    const logged: string[] = [];
    setLogger((payload) => { logged.push(JSON.stringify(payload)); });
    try {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        recordNeverUploadedAttachmentRefusal(refused);
        ledger.recordFailure(replaced, 'server_rejected');
      }
      expect(findPendingAttachmentUploads(data)).toEqual([]);
      expect(ledger.mayUpload(replaced)).toBe(false);

      service.clearMobileSyncConfigCache();

      expect(findPendingAttachmentUploads(data).map((upload) => upload.attachmentId)).toEqual(['attachment-refused']);
      expect(ledger.mayUpload(replaced)).toBe(true);
      expect(logged.filter((line) => line.includes('v1.4.0/attachment-give-ups-cleared'))).toHaveLength(1);
      expect(logged.join('\n')).not.toContain('photo');
    } finally {
      setLogger(consoleLogger);
    }
  });

  it('bounds forced follow-up receipts and one large-store comparison without changing queue or writes', async () => {
    const fake = createFakeHost({ values: { [SYNC_BACKEND_KEY]: 'cloud', [CLOUD_PROVIDER_KEY]: 'selfhosted',
      [CLOUD_URL_KEY]: 'https://private.example.com', }, secrets: { [CLOUD_TOKEN_KEY]: 'private-credential' } });
    fake.store.settings = { diagnostics: { loggingEnabled: false } };
    const outgoing = { ...emptyData(), tasks: Array.from({ length: 5000 }, (_, i) => ({
      id: `private-id-${i}`, title: 'private task text', status: 'inbox', tags: [], contexts: [],
      createdAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-10-01T00:00:00.000Z',
    })), settings: { theme: 'dark', syncPreferences: { appearance: true },
      appearance: { fontFamily: 'private font value' } } } as AppData;
    const remote = { ...outgoing, settings: { ...outgoing.settings, theme: 'light' } } as AppData;
    fake.host.localData.getData = async () => outgoing;
    fake.host.core!.getInMemoryAppDataSnapshot = () => outgoing;
    fake.host.core!.cloudGetJson = vi.fn(async () => remote) as never;
    const put = vi.fn(async () => ({ fingerprint: 'opaque', serverMergedRemoteData: true }));
    fake.host.core!.cloudPutJson = put as never;
    fake.host.core!.performSyncCycle = vi.fn(async (io) => {
      await io.readLocal();
      await io.readRemote();
      io.onStep?.('write-remote');
      await io.writeRemote(outgoing);
      return { status: 'success', stats: emptyStats, data: outgoing } as never;
    });
    const signatures = vi.spyOn(payloadTrace, 'buildSyncPayloadSurfaceTraceExtra');
    const forced: typeof fake.logs = [];
    const originalInfo = fake.host.log.info;
    fake.host.log.info = (message, context) => {
      if (context?.force && message === 'Mobile sync follow-up decision') forced.push({ level: 'info', message, extra: context.extra, force: true });
      return originalInfo(message, context);
    };
    const service = createMobileSyncService(fake.host);
    try {
      for (let i = 0; i < 4; i += 1) {
        await expect(service.performMobileSync(undefined, { manual: true })).resolves.toMatchObject({ success: true });
        service.__mobileSyncTestUtils.clearFollowUpForTests();
      }
      expect(put).toHaveBeenCalledTimes(4);
      expect(fake.saved).toHaveLength(0);
      expect(fake.logs.filter((line) => line.message === 'Sync follow-up scheduled')).toHaveLength(4);
      expect(forced).toHaveLength(2);
      expect(forced[0].extra).toMatchObject({ reason: 'server-contribution', backend: 'cloud', step: 'write-remote',
        requestClass: 'manual', outcome: 'requested' });
      expect(forced[1].extra).toMatchObject({ comparison: 'captured' });
      expect(forced[1].extra?.outgoingSettingsSig).not.toBe(forced[1].extra?.priorRemoteSettingsSig);
      expect(forced[1].extra?.outgoingTasksSig).toBe(forced[1].extra?.priorRemoteTasksSig);
      expect(signatures).toHaveBeenCalledTimes(2);
      const receiptText = JSON.stringify(forced);
      for (const secret of ['private task text', 'private-id-', 'private font value', 'private.example.com', 'private-credential']) {
        expect(receiptText).not.toContain(secret);
      }
    } finally {
      service.__mobileSyncTestUtils.clearFollowUpForTests();
      signatures.mockRestore();
    }
  });

  it('leaves the attachment cleanup for the next sync when the self-hosted server merged another device\'s change', async () => {
    const fake = createFakeHost({ values: { [SYNC_BACKEND_KEY]: 'cloud', [CLOUD_PROVIDER_KEY]: 'selfhosted',
      [CLOUD_URL_KEY]: 'https://sync.example.com' }, secrets: { [CLOUD_TOKEN_KEY]: 'token' } });
    const data = emptyData();
    fake.host.localData.getData = async () => data;
    fake.host.core!.getInMemoryAppDataSnapshot = () => data;
    const at = '2026-10-01T00:00:00.000Z';
    const withTask = (id: string): AppData => ({
      ...data, tasks: [{ id, title: id, status: 'inbox', tags: [], contexts: [], createdAt: at, updatedAt: at }],
    });
    fake.host.core!.cloudGetJson = vi.fn(async () => withTask('there')) as never;
    const answers = [{ serverMergedRemoteData: true }, { serverMergedRemoteData: false }];
    fake.host.core!.cloudPutJson = vi.fn(async () => answers.shift()) as never;
    fake.host.core!.performSyncCycle = vi.fn(async (io) => {
      const merged = withTask('here');
      await io.readLocal();
      await io.readRemote();
      await io.writeRemote(merged);
      return { status: 'success', stats: emptyStats, data: merged } as never;
    });
    const runCleanup = vi.fn(async ({ appData }: { appData: AppData }) => ({ appData, shouldInvalidateFastSyncState: false }));
    fake.host.attachments.runCleanup = runCleanup as never;
    const service = createMobileSyncService(fake.host);
    try {
      await expect(service.performMobileSync(undefined, { manual: true })).resolves.toMatchObject({ success: true });
      expect(fake.host.core!.cloudPutJson).toHaveBeenCalledTimes(1);
      expect(runCleanup).not.toHaveBeenCalled();
      service.__mobileSyncTestUtils.clearFollowUpForTests();

      await expect(service.performMobileSync(undefined, { manual: true })).resolves.toMatchObject({ success: true });
      expect(runCleanup).toHaveBeenCalledTimes(1);
    } finally {
      service.__mobileSyncTestUtils.clearFollowUpForTests();
    }
  });

  it('gets a change that reaches the self-hosted server just after the read, and asks for the version again on every sync', async () => {
    const fake = createFakeHost({ values: { [SYNC_BACKEND_KEY]: 'cloud', [CLOUD_PROVIDER_KEY]: 'selfhosted',
      [CLOUD_URL_KEY]: 'https://sync.example.com' }, secrets: { [CLOUD_TOKEN_KEY]: 'token' } });
    const at = '2026-10-01T00:00:00.000Z';
    let local = emptyData();
    fake.host.localData.getData = async () => structuredClone(local);
    fake.host.localData.saveData = async (data) => { local = structuredClone(data); };
    fake.host.core!.getInMemoryAppDataSnapshot = () => structuredClone(local);
    fake.host.core!.performSyncCycle = performSyncCycle;
    const server = { data: null as AppData | null, version: 0 };
    const otherDeviceAdds = (id: string) => {
      server.data = { ...server.data!, tasks: [...server.data!.tasks, { ...server.data!.tasks[0], id, title: id }] };
      server.version += 1;
    };
    let afterRead: (() => void) | undefined;
    fake.host.core!.cloudHeadJson = vi.fn(async () => ({ exists: server.data !== null, fingerprint: `version-${server.version}` })) as never;
    const get = vi.fn(async () => {
      const read = structuredClone(server.data);
      afterRead?.();
      afterRead = undefined;
      return read;
    });
    fake.host.core!.cloudGetJson = get as never;
    fake.host.core!.cloudPutJson = vi.fn(async (_url: string, data: AppData) => {
      server.data = structuredClone(data);
      server.version += 1;
      return { fingerprint: `version-${server.version}`, serverMergedRemoteData: false };
    }) as never;
    const service = createMobileSyncService(fake.host);
    const syncedIds = async () => {
      await expect(service.performMobileSync()).resolves.toMatchObject({ success: true });
      return local.tasks.map((task) => task.id).sort();
    };
    try {
      local = { ...local, tasks: [{ id: 'here', title: 'here', status: 'inbox', tags: [], contexts: [], createdAt: at, updatedAt: at }] };
      expect(await syncedIds()).toEqual(['here']);

      otherDeviceAdds('there-1');
      afterRead = () => otherDeviceAdds('there-2');
      expect(await syncedIds()).toEqual(['here', 'there-1']);
      expect(await syncedIds()).toEqual(['here', 'there-1', 'there-2']);

      get.mockClear();
      expect(await syncedIds()).toEqual(['here', 'there-1', 'there-2']);
      expect(get).not.toHaveBeenCalled();

      otherDeviceAdds('there-3');
      expect(await syncedIds()).toEqual(['here', 'there-1', 'there-2', 'there-3']);
    } finally {
      service.__mobileSyncTestUtils.clearFollowUpForTests();
    }
  });

  it('reports each backend configuration from the stored keys', async () => {
    const off = createMobileSyncService(createFakeHost().host);
    await expect(off.getMobileSyncConfigurationStatus()).resolves.toEqual({ backend: 'off', configured: false });

    const webdav = createMobileSyncService(createFakeHost({ values: WEBDAV_VALUES }).host);
    await expect(webdav.getMobileSyncConfigurationStatus()).resolves.toEqual({ backend: 'webdav', configured: true });


    const foss = createMobileSyncService(createFakeHost({
      values: { [SYNC_BACKEND_KEY]: 'cloud', [CLOUD_PROVIDER_KEY]: 'dropbox' },
      isFossBuild: true,
      dropboxAppKey: 'key',
    }).host);
    await expect(foss.getMobileSyncConfigurationStatus()).resolves.toMatchObject({ backend: 'cloud', configured: false });


    const cloudkit = createMobileSyncService(createFakeHost({ values: { [SYNC_BACKEND_KEY]: 'cloudkit' } }).host);
    await expect(cloudkit.getMobileSyncConfigurationStatus()).resolves.toEqual({ backend: 'off', configured: false });

    await expect(cloudkit.getMobileSelectedSyncBackend()).resolves.toBe('cloudkit');
    await expect(off.getMobileSelectedSyncBackend()).resolves.toBe('off');

    const odd = createMobileSyncService(createFakeHost({ values: { [SYNC_BACKEND_KEY]: 'unexpected-backend' } }).host);
    await expect(odd.getMobileSelectedSyncBackend()).rejects.toThrow('Unknown sync backend selection');
  });

  it('runs a WebDAV cycle under the mindwtr-mobile fence and publishes the status', async () => {
    const fake = createFakeHost({ values: WEBDAV_VALUES, secrets: { [WEBDAV_PASSWORD_KEY]: 'secret' } });
    const service = createMobileSyncService(fake.host);
    const activity: string[] = [];
    service.subscribeMobileSyncActivityState((state) => activity.push(state));

    const result = await service.performMobileSync(undefined, { manual: true });

    expect(result).toMatchObject({ success: true });

    expect(fake.fenceOwners).toEqual(['mindwtr-mobile']);
    const putUrl = vi.mocked(fake.host.core!.webdavPutSyncDocument!).mock.calls[0]?.[0];
    expect(putUrl).toBe('https://dav.example.com/Mindwtr/data.json');
    expect(fake.remote.data).not.toBeNull();
    expect(fake.saved.length).toBeGreaterThan(0);
    expect(fake.values.get('@mindwtr_local_sync_status_v1')).toContain('"lastSyncStatus":"success"');
    expect(activity).toEqual(['idle', 'syncing', 'idle']);
  });

  it('reads the password through the keystore, not the plain key-value store', async () => {
    const fake = createFakeHost({ values: WEBDAV_VALUES, secrets: { [WEBDAV_PASSWORD_KEY]: 'secret' } });
    const service = createMobileSyncService(fake.host);

    await service.performMobileSync(undefined, { manual: true });

    expect(fake.host.storage.getItem).not.toHaveBeenCalledWith(WEBDAV_PASSWORD_KEY);
    const probeOptions = vi.mocked(fake.host.core!.probeWebdavSyncCompatibility!).mock.calls[0]?.[1];
    expect(probeOptions).toMatchObject({ username: 'alex', password: 'secret', timeoutMs: 30_000 });
  });

  it('keeps the stored password out of every log line, the result and the saved status when a server echoes it', async () => {
    const password = 'p@ss';
    const fake = createFakeHost({ values: WEBDAV_VALUES, secrets: { [WEBDAV_PASSWORD_KEY]: password } });
    vi.mocked(fake.host.core!.webdavGetSyncDocument!).mockRejectedValue(
      Object.assign(new Error(`403: Authentication rejected: ${password}`), { status: 403 }),
    );
    const service = createMobileSyncService(fake.host);

    const result = await service.performMobileSync(undefined, { manual: true });

    expect(result).toMatchObject({ success: false });
    const text = JSON.stringify({ result, logs: fake.logs, syncErrors: fake.syncErrors, status: fake.values.get('@mindwtr_local_sync_status_v1') });
    expect(fake.values.get('@mindwtr_local_sync_status_v1')).toContain('"lastSyncStatus":"error"');
    expect(text).toContain('Authentication rejected');
    expect(text).not.toContain(password);
  });

  it('stores no echoed password when the remote write fails after the local save (the library\'s lastSyncError too)', async () => {
    const password = 'p@ss';
    const fake = createFakeHost({ values: WEBDAV_VALUES, secrets: { [WEBDAV_PASSWORD_KEY]: password } });
    fake.host.core!.performSyncCycle = performSyncCycle;
    vi.mocked(fake.host.core!.webdavPutSyncDocument!).mockRejectedValue(new Error(`403: Authentication rejected: ${password}`));
    const service = createMobileSyncService(fake.host);

    const result = await service.performMobileSync(undefined, { manual: true });

    const stored = fake.saved.map((data) => data.settings);
    expect(stored.some((settings) => settings.lastSyncError?.includes('Authentication rejected'))).toBe(true);
    const storeUpdates = vi.mocked(fake.host.core!.useTaskStore!.setState).mock.calls.map(([update]) => (typeof update === 'function' ? update({ settings: {}, _allTasks: [], _allProjects: [], _allSections: [], _allAreas: [], _allPeople: [],
      _tasksById: new Map(), _projectsById: new Map(), _sectionsById: new Map(), _areasById: new Map(), _peopleById: new Map() } as never) : update));
    const text = JSON.stringify({ result, stored, storeUpdates, logs: fake.logs, syncErrors: fake.syncErrors, status: fake.values.get('@mindwtr_local_sync_status_v1') });
    expect(text).not.toContain(password);
  });

  it('keeps an echoed Dropbox access token out of the logs, the result and the status', async () => {
    const accessToken = 'sl.dropbox-access-echo';
    const fake = createFakeHost({ values: { [SYNC_BACKEND_KEY]: 'cloud', [CLOUD_PROVIDER_KEY]: 'dropbox' }, dropboxAppKey: 'key' });
    fake.host.dropboxAuth.getValidAccessToken = async () => accessToken;
    fake.host.core!.downloadDropboxAppData = vi.fn(async () => { throw new Error(`Dropbox rejected token ${accessToken}`); }) as never;
    fake.host.core!.getDropboxAppDataMetadata = vi.fn(async () => { throw new Error(`Dropbox rejected token ${accessToken}`); }) as never;
    const service = createMobileSyncService(fake.host);

    const result = await service.performMobileSync(undefined, { manual: true });

    expect(result).toMatchObject({ success: false });
    const text = JSON.stringify({ result, logs: fake.logs, syncErrors: fake.syncErrors, status: fake.values.get('@mindwtr_local_sync_status_v1') });
    expect(text).toContain('Dropbox rejected token');
    expect(text).not.toContain(accessToken);
  });

  it('classifies a failure on its raw text: a password "403" leaves a 403 an auth failure', async () => {
    const fake = createFakeHost({ values: WEBDAV_VALUES, secrets: { [WEBDAV_PASSWORD_KEY]: '403' } });
    vi.mocked(fake.host.core!.webdavGetSyncDocument!).mockRejectedValue(new Error('WebDAV GET failed (403)'));
    const service = createMobileSyncService(fake.host);

    const result = await service.performMobileSync(undefined, { manual: true });

    expect(result).toMatchObject({ success: false });
    const error = (result as { error?: string }).error ?? '';
    expect(error).not.toMatch(/\b403\b/);
    expect(classifySyncFailure(error)).toBe('auth');
    const status = JSON.parse(fake.values.get('@mindwtr_local_sync_status_v1') ?? '{}') as { lastSyncError?: string };
    expect(classifySyncFailure(status.lastSyncError)).toBe('auth');
  });

  it.each([
    ['The Internet connection appears to be offline.', 'network'],
    ['Network request failed', 'request'],
  ])('reports a request that fails with "%s" as a %s offline skip', async (message, cause) => {
    const fake = createFakeHost({ values: WEBDAV_VALUES });
    vi.mocked(fake.host.core!.performSyncCycle!).mockRejectedValue(new TypeError(message));
    const service = createMobileSyncService(fake.host);

    await expect(service.performMobileSync(undefined, { manual: true }))
      .resolves.toMatchObject({ success: true, skipped: 'offline', offlineCause: cause });
  });

  it('skips a remote backend while the device is offline, without starting a cycle', async () => {
    const fake = createFakeHost({ values: WEBDAV_VALUES, offline: true });
    const service = createMobileSyncService(fake.host);

    await expect(service.performMobileSync()).resolves.toEqual({ success: true, skipped: 'offline', offlineCause: 'network' });
    expect(fake.host.core!.performSyncCycle).not.toHaveBeenCalled();
  });

  it('never saves a candidate configuration during its activation probe', async () => {
    const fake = createFakeHost({ values: { [SYNC_BACKEND_KEY]: 'off' } });
    const service = createMobileSyncService(fake.host);

    const result = await service.performMobileSync(undefined, {
      activationProbe: true,
      configOverride: {
        backend: 'webdav',
        webdav: { url: 'https://candidate.example.com/dav', username: 'bea', password: 'pw' },
      },
    });

    expect(result).toMatchObject({ success: true });
    expect(vi.mocked(fake.host.core!.webdavPutSyncDocument!).mock.calls[0]?.[0]).toBe('https://candidate.example.com/dav/data.json');

    const writtenKeys = fake.host.storage.setItem.mock.calls.map(([key]) => key);
    expect(writtenKeys).not.toContain(SYNC_BACKEND_KEY);
    expect(writtenKeys).not.toContain(WEBDAV_URL_KEY);
    expect(fake.values.get(SYNC_BACKEND_KEY)).toBe('off');
  });

  it('asks the candidate WebDAV folder, not the stored one, whether it holds ciphertext', async () => {

    const fake = createFakeHost({ values: WEBDAV_VALUES, secrets: { [WEBDAV_PASSWORD_KEY]: 'secret' } });
    fake.host.attachments.hasPendingWork = async () => true;
    fake.host.attachments.syncWebdav = vi.fn(async () => false as const);
    const probe = vi.fn(async (target?: { webdav?: { url: string } }) => (
      target?.webdav?.url.startsWith('https://candidate.example.com') ? 'plaintext' as const : 'mixed' as const));
    fake.host.encryption = { ...fake.host.encryption, probeLocationCiphertext: probe };
    const withFile = (): AppData => ({ ...emptyData(), tasks: [{ id: 't1', title: 'T', status: 'inbox', tags: [], contexts: [],
      createdAt: '2026-09-01T00:00:00.000Z', updatedAt: '2026-09-01T00:00:00.000Z',
      attachments: [{ id: 'a1', kind: 'file', title: 'a.pdf', uri: 'file:///a.pdf', cloudKey: 'attachments/a1.pdf', localStatus: 'available',
        createdAt: '2026-09-01T00:00:00.000Z', updatedAt: '2026-09-01T00:00:00.000Z' }] }] } as AppData);
    fake.host.localData.getData = async () => withFile();
    fake.host.core!.getInMemoryAppDataSnapshot = () => withFile();
    fake.host.core!.performSyncCycle = performSyncCycle;
    const service = createMobileSyncService(fake.host);

    const result = await service.performMobileSync(undefined, {
      activationProbe: true,
      configOverride: { backend: 'webdav', webdav: { url: 'https://candidate.example.com/dav', username: 'bea', password: 'pw' } },
    });

    expect(probe).toHaveBeenCalledWith({ webdav: expect.objectContaining({ url: 'https://candidate.example.com/dav/data.json' }) });

    expect(String(result.error ?? '')).not.toContain('PARTLY_ENCRYPTED');
  });

  it.each([
    ['enabled', undefined],
    ['remote-plaintext', 'elsewhere'],
    ['remote-plaintext', '["cloud","dropbox"]'],
  ] as const)(
    'proves a plaintext Dropbox candidate while this device encrypts (%s, found at %s) so Settings can ask instead of failing', async (state, found) => {
      const fake = createFakeHost({ values: { [SYNC_BACKEND_KEY]: 'file' }, dropboxAppKey: 'candidate-client',
        secrets: { [SYNC_ENCRYPTION_KEY_KEY]: Buffer.from(new Uint8Array(32).fill(1)).toString('base64') } });
      fake.values.set(SYNC_ENCRYPTION_STATE_KEY, JSON.stringify({
        state, discoveredSalt: '02'.repeat(16), discoveredParams: { mKib: 19456, t: 2, p: 1 },
        ...(found ? { discoveredScope: found } : {}),
      }));
      const tokens = { accessToken: 'candidate-access', refreshToken: 'candidate-refresh', expiresAt: Date.now() + 3600_000 };
      fake.host.core!.performSyncCycle = performSyncCycle;
      fake.host.core!.downloadDropboxAppData = vi.fn(async () => ({ data: null, rev: null, remotePlaintext: true })) as never;
      fake.host.core!.getDropboxAppDataMetadata = vi.fn(async () => ({ rev: 'data-rev' }));
      const upload = vi.fn(async () => ({ rev: 'next-rev' }));
      fake.host.core!.uploadDropboxAppData = upload;
      const service = createMobileSyncService(fake.host);

      const result = await service.performMobileSync(undefined, {
        manual: true, activationProbe: true,
        configOverride: { backend: 'cloud', cloudProvider: 'dropbox', dropbox: { tokens } },
      });

      expect(result).toMatchObject({ success: false, activationProof: 'remote-plaintext' });
      expect(upload).not.toHaveBeenCalled();
      expect(fake.values.get(SYNC_BACKEND_KEY)).toBe('file');
    },
  );

  it('never reports a plaintext proof for a candidate when this device does not encrypt', async () => {
    const fake = createFakeHost({ values: { [SYNC_BACKEND_KEY]: 'off' }, dropboxAppKey: 'candidate-client' });
    const tokens = { accessToken: 'candidate-access', refreshToken: 'candidate-refresh', expiresAt: Date.now() + 3600_000 };
    fake.host.core!.performSyncCycle = performSyncCycle;
    fake.host.core!.downloadDropboxAppData = vi.fn(async () => { throw new Error('Dropbox unavailable'); }) as never;
    const service = createMobileSyncService(fake.host);

    const result = await service.performMobileSync(undefined, {
      manual: true, activationProbe: true,
      configOverride: { backend: 'cloud', cloudProvider: 'dropbox', dropbox: { tokens } },
    });

    expect(result.success).toBe(false);
    expect(result).not.toHaveProperty('activationProof');
  });

  it('refuses a mixed Dropbox candidate while the stored backend is off', async () => {
    const fake = createFakeHost({ values: { [SYNC_BACKEND_KEY]: 'off' }, dropboxAppKey: 'candidate-client' });
    const tokens = { accessToken: 'candidate-access', refreshToken: 'candidate-refresh', expiresAt: Date.now() + 3600_000 };
    const data = { ...emptyData(), tasks: [{ id: 't1', title: 'T', status: 'inbox', tags: [], contexts: [],
      createdAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-10-01T00:00:00.000Z',
      attachments: [{ id: 'a1', kind: 'file', title: 'a.bin', uri: 'file:///a.bin', localStatus: 'available',
        createdAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-10-01T00:00:00.000Z' }] }] } as AppData;
    const encryptedBlob = await encryptSyncArtifact(new TextEncoder().encode('remote blob'), {
      key: new Uint8Array(32).fill(1), salt: new Uint8Array(16).fill(2), params: { mKib: 65536, t: 3, p: 1 },
    }, undefined, { kind: 'document' });
    const attachmentUploads = vi.fn(async () => false as const);
    const blobReads: string[] = [];
    fake.host.localData.getData = async () => data;
    fake.host.core!.getInMemoryAppDataSnapshot = () => data;
    fake.host.core!.performSyncCycle = performSyncCycle;
    fake.host.core!.downloadDropboxAppData = vi.fn(async () => ({ data: emptyData(), rev: 'data-rev' })) as never;
    fake.host.core!.getDropboxAppDataMetadata = vi.fn(async () => ({ rev: 'data-rev' }));
    fake.host.core!.uploadDropboxAppData = vi.fn(async () => ({ rev: 'next-rev' }));
    fake.host.attachments.hasPendingWork = async () => true;
    fake.host.attachments.syncDropbox = attachmentUploads;
    fake.host.dropboxAuth.getValidAccessTokenForTokens = vi.fn(async (_clientId, candidate) => ({ accessToken: candidate.accessToken, tokens: candidate }));
    fake.host.fetch = vi.fn(async (input, init) => {
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer candidate-access');
      if (String(input).endsWith('/files/list_folder')) {
        return new Response(JSON.stringify({ entries: [{ '.tag': 'file', name: 'remote.bin', path_lower: '/attachments/remote.bin' }], has_more: false }));
      }
      if (String(input).endsWith('/files/download')) {
        const path = JSON.parse(new Headers(init?.headers).get('Dropbox-API-Arg')!).path;
        expect(path).toBe('/attachments/remote.bin');
        blobReads.push(path);
        return new Response(encryptedBlob, { headers: { 'Dropbox-API-Result': JSON.stringify({ rev: 'blob-rev' }) } });
      }
      throw new Error(`Unexpected Dropbox request: ${input}`);
    }) as typeof fetch;
    const encryptionService = createSyncEncryptionService({
      storage: fake.host.storage, state: fake.encryption, crypto: defaultSyncCryptoPrimitives, fetch: fake.host.fetch,
      parseWebdavXml: () => { throw new Error('Dropbox does not use WebDAV'); },
      loadWebDavConfig: async () => null, webDavRequestOptions: () => ({}),
      getDropboxClientId: async () => { throw new Error('Stored Dropbox client must not be read'); },
      runDropboxAuthorized: async () => { throw new Error('Stored Dropbox credentials must not be used'); },
    });
    fake.host.encryption = { ...fake.encryption, probeLocationCiphertext: encryptionService.probeSyncLocationCiphertext };
    const service = createMobileSyncService(fake.host);

    const result = await service.performMobileSync(undefined, {
      manual: true, activationProbe: true,
      configOverride: { backend: 'cloud', cloudProvider: 'dropbox', dropbox: { tokens } },
    });

    expect(String(result.error)).toContain('partly encrypted');
    expect(result.success).toBe(false);
    expect(attachmentUploads).not.toHaveBeenCalled();
    expect(fake.host.core!.uploadDropboxAppData).not.toHaveBeenCalled();
    expect(blobReads).toEqual(['/attachments/remote.bin']);
    expect(fake.host.dropboxAuth.getValidAccessTokenForTokens).toHaveBeenCalledWith('candidate-client', tokens, expect.any(Function));
    expect(fake.values.get(SYNC_BACKEND_KEY)).toBe('off');
    expect(fake.logs).toContainEqual(expect.objectContaining({ level: 'warn', extra: expect.objectContaining({
      releaseCheck: 'v1.3.5/dropbox-candidate-encryption-probe', found: 'mixed',
    }) }));
    expect(JSON.stringify(fake.logs)).not.toMatch(/candidate-access|candidate-refresh|remote\.bin/);
  });

  it('refuses a Dropbox candidate in a FOSS build', async () => {
    const fake = createFakeHost({ isFossBuild: true, dropboxAppKey: 'key' });
    const service = createMobileSyncService(fake.host);

    const result = await service.performMobileSync(undefined, {
      manual: true,
      configOverride: { backend: 'cloud', cloudProvider: 'dropbox' },
    });

    expect(result).toMatchObject({ success: false, error: expect.stringContaining('Dropbox sync is unavailable in this build') });
  });

  it('returns requeued for a settings proof that arrives while a cycle runs', async () => {
    const fake = createFakeHost({ values: WEBDAV_VALUES });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const performSyncCycle = vi.mocked(fake.host.core!.performSyncCycle!);
    const original = performSyncCycle.getMockImplementation()!;
    performSyncCycle.mockImplementation(async (io) => {
      await gate;
      return original(io);
    });
    const service = createMobileSyncService(fake.host);

    const active = service.performMobileSync();
    await vi.waitFor(() => expect(performSyncCycle).toHaveBeenCalled());
    const proof = await service.performMobileSync(undefined, {
      configOverride: { backend: 'webdav', webdav: { url: 'https://other.example.com', username: '', password: '' } },
    });

    try {
      expect(proof).toEqual({ success: true, skipped: 'requeued' });
      expect(fake.logs).toContainEqual(expect.objectContaining({ force: true,
        extra: expect.objectContaining({ releaseCheck: 'v1.3.5/mobile-sync-follow-up',
          reason: 'busy-request', backend: 'webdav', step: 'read-check', requestClass: 'auto', outcome: 'requested' }),
      }));
    } finally {
      release();
      await active;
      await service.waitForMobileSyncIdle();
    }
  });

  it('answers a request made during a failing cycle with the follow-up cycle that carries it', async () => {
    const fake = createFakeHost({ values: WEBDAV_VALUES });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const performSyncCycle = vi.mocked(fake.host.core!.performSyncCycle!);
    const original = performSyncCycle.getMockImplementation()!;
    performSyncCycle.mockImplementationOnce(async () => {
      await gate;
      throw new Error('WebDAV PUT failed (500): write failed');
    });
    performSyncCycle.mockImplementation(original);
    const service = createMobileSyncService(fake.host);

    const active = service.performMobileSync();
    await vi.waitFor(() => expect(performSyncCycle).toHaveBeenCalled());
    const changeAtActiveStart = fake.store.lastDataChangeAt;
    fake.store.lastDataChangeAt += 1;
    const coalesced = service.performMobileSync();
    release();

    await expect(active).resolves.toMatchObject({ success: false, error: expect.stringContaining('500') });
    await expect(coalesced).resolves.toMatchObject({ success: true });
    expect(syncResultCycleStartChangeAt.get(await active)).toBe(changeAtActiveStart);
    expect(syncResultCycleStartChangeAt.get(await coalesced)).toBe(changeAtActiveStart + 1);
    expect(performSyncCycle).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(fake.logs).toContainEqual(expect.objectContaining({ force: true,
      extra: { releaseCheck: 'v1.3.9/sync-queued-result', requestClass: 'auto', outcome: 'success' },
    })));
    await service.waitForMobileSyncIdle();
  });

  it('keeps an edit made while a request waited pending when the follow-up cycle that answers it skips as offline', async () => {
    const fake = createFakeHost({ values: WEBDAV_VALUES });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const performSyncCycle = vi.mocked(fake.host.core!.performSyncCycle!);
    performSyncCycle.mockImplementationOnce(async () => {
      await gate;
      throw new Error('WebDAV PUT failed (500): write failed');
    });
    performSyncCycle.mockImplementationOnce(async () => {
      throw new TypeError('Network request failed');
    });
    const service = createMobileSyncService(fake.host);
    let requests = 0;
    const answers: Array<{ success: boolean; skipped?: string }> = [];
    const triggers = createMobileSyncTriggers({
      initialAppState: 'active',
      performSync: async () => {
        requests += 1;
        const answer = await service.performMobileSync();
        answers.push(answer);
        return answer;
      },
      abortSync: () => undefined,
      flushPendingSave: async () => undefined,
      reconcileBackgroundSync: () => undefined,
      readStoredBackend: async () => 'webdav',
      resolveSupportedBackend: (raw) => raw ?? 'off',
      getSyncChangeFingerprint: () => `sync-change:${fake.store.lastDataChangeAt}`,
      isLikelyOfflineSyncError: () => false,
      classifySyncFailure: () => 'unknown',
      reportError: () => undefined,
      logWarn: () => undefined,
      showSyncIssue: () => undefined,
    });
    const edit = () => {
      const before = { lastDataChangeAt: fake.store.lastDataChangeAt };
      fake.store.lastDataChangeAt += 1;
      triggers.handleStoreChange({ lastDataChangeAt: fake.store.lastDataChangeAt }, before);
    };
    triggers.start();

    const active = service.performMobileSync();
    await vi.waitFor(() => expect(performSyncCycle).toHaveBeenCalledTimes(1));
    edit();
    triggers.requestSync(0);
    await vi.waitFor(() => expect(requests).toBe(1));
    edit();
    release();

    await expect(active).resolves.toMatchObject({ success: false });
    await vi.waitFor(() => expect(answers).toHaveLength(1), { timeout: 10_000 });
    expect(answers[0]).toMatchObject({ success: true, skipped: 'offline' });
    expect(triggers.hasPendingLocalChange()).toBe(true);
    triggers.dispose();
    await service.waitForMobileSyncIdle();
  });

  it.each([
    ['manual', { manual: true }, 'manual'],
    ['background', { background: true }, 'background'],
    ['automatic', {}, 'auto'],
  ] as const)('answers a %s request that joins a 30 s cycle on the follow-up delay its caller needs', async (_label, options, requestClass) => {
    const fake = createFakeHost({ values: WEBDAV_VALUES });
    vi.useFakeTimers();
    try {
      const performSyncCycle = vi.mocked(fake.host.core!.performSyncCycle!);
      const original = performSyncCycle.getMockImplementation()!;
      performSyncCycle.mockImplementationOnce(async (io) => {
        await new Promise((resolve) => setTimeout(resolve, 30_000));
        return original(io);
      });
      const service = createMobileSyncService(fake.host);

      const active = service.performMobileSync();
      for (let step = 0; step < 50 && performSyncCycle.mock.calls.length === 0; step += 1) {
        await vi.advanceTimersByTimeAsync(1);
      }
      expect(performSyncCycle).toHaveBeenCalledTimes(1);
      const joinedAt = Date.now();
      let answeredAfterMs: number | null = null;
      const joined = service.performMobileSync(undefined, options).then((answer) => {
        answeredAfterMs = Date.now() - joinedAt;
        return answer;
      });

      await vi.advanceTimersByTimeAsync(32_000);
      await expect(active).resolves.toMatchObject({ success: true });
      if (requestClass === 'auto') {
        expect(answeredAfterMs).toBeNull();
        await vi.advanceTimersByTimeAsync(30_000);
        expect(answeredAfterMs).toBeGreaterThanOrEqual(59_000);
      } else {
        expect(answeredAfterMs).toBeGreaterThanOrEqual(30_000);
        expect(answeredAfterMs).toBeLessThanOrEqual(32_000);
      }
      await expect(joined).resolves.toMatchObject({ success: true });
      expect(fake.logs).toContainEqual(expect.objectContaining({ force: true,
        extra: { releaseCheck: 'v1.3.9/sync-queued-result', requestClass, outcome: 'success' },
      }));
    } finally {
      vi.useRealTimers();
    }
  });

  it('a slicing host saves on the token of its own read, carried across the local status merge (D9b W3)', async () => {
    const fake = createFakeHost({ values: { ...WEBDAV_VALUES, '@mindwtr_local_sync_status_v1': JSON.stringify({ lastSyncStatus: 'success' }) } });
    fake.host.sliceYield = async () => undefined;
    const read = emptyData();
    const token = { epoch: 7, generation: 3 };
    const getData = vi.fn(async () => read);
    const saveData = vi.fn(async () => undefined);
    fake.host.localData = { getData, saveData, readTokenOf: (data) => (data === read ? token : undefined) };
    const service = createMobileSyncService(fake.host);

    await service.performMobileSync();

    expect(getData).toHaveBeenCalledWith({ onStale: expect.any(Function) });
    expect(saveData.mock.calls[0]?.[1]).toMatchObject({ token, onStale: expect.any(Function) });
  });

  it('a slicing host takes the store snapshot in one read and copies it in slices, never through the deep clone (D9b §2)', async () => {
    const deepClones = async (sliceYield?: () => Promise<void>) => {
      const fake = createFakeHost({ values: WEBDAV_VALUES });
      fake.host.sliceYield = sliceYield;
      const read = emptyData();
      fake.host.localData = { getData: async () => read, saveData: async () => undefined, readTokenOf: () => ({ epoch: 0, generation: 0 }) };
      const deep = vi.fn(() => emptyData());
      fake.host.core!.getInMemoryAppDataSnapshot = deep;
      await createMobileSyncService(fake.host).performMobileSync();
      expect(vi.mocked(fake.host.core!.performSyncCycle!)).toHaveBeenCalled();
      return deep.mock.calls.length;
    };

    expect(await deepClones(async () => undefined)).toBe(0);

    expect(await deepClones()).toBeGreaterThan(0);
  });

  it('waits for a quiet period after the last edit before a follow-up on a slicing host (D9b W5)', async () => {
    const delays = async (sliceYield?: () => Promise<void>) => {
      const fake = createFakeHost({ values: WEBDAV_VALUES });
      fake.host.sliceYield = sliceYield;
      fake.store.lastDataChangeAt = Date.now() - 500;
      const service = createMobileSyncService(fake.host);
      const performSyncCycle = vi.mocked(fake.host.core!.performSyncCycle!);
      performSyncCycle.mockImplementationOnce(async () => {
        service.abortMobileSync();
        throw new Error('aborted');
      });
      await service.performMobileSync();
      await service.waitForMobileSyncIdle();
      return fake.logs.filter((line) => line.message === 'Sync follow-up scheduled').map((line) => Number(line.extra?.delayMs));
    };


    const [sliced] = await delays(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(sliced).toBeGreaterThanOrEqual(1_400);

    expect(await delays()).toEqual([1_000]);
  });

  it('caps the quiet period at 2 s when the clock moved back behind the last edit (D9b W5)', async () => {
    const fake = createFakeHost({ values: WEBDAV_VALUES });
    fake.host.sliceYield = async () => undefined;
    const service = createMobileSyncService(fake.host);
    vi.mocked(fake.host.core!.performSyncCycle!).mockImplementationOnce(async () => {

      fake.store.lastDataChangeAt = Date.now() + 3_600_000;
      service.abortMobileSync();
      throw new Error('aborted');
    });
    await service.performMobileSync();
    await service.waitForMobileSyncIdle();
    const delays = fake.logs.filter((line) => line.message === 'Sync follow-up scheduled').map((line) => Number(line.extra?.delayMs));
    expect(delays).toEqual([2_000]);
  }, 10_000);

  it('refuses a slicing host without read tokens (D9b W3)', () => {
    const fake = createFakeHost({ values: WEBDAV_VALUES });
    fake.host.sliceYield = async () => undefined;
    fake.host.localData = { getData: async () => emptyData(), saveData: async () => undefined };
    expect(() => createMobileSyncService(fake.host)).toThrow('readTokenOf');
  });

  it('rechecks the quiet period when the follow-up timer fires: an edit during the wait pushes it back (D9b W5)', async () => {
    const fake = createFakeHost({ values: WEBDAV_VALUES });
    fake.host.sliceYield = () => new Promise((resolve) => setTimeout(resolve, 0));
    fake.store.lastDataChangeAt = Date.now() - 500;
    const service = createMobileSyncService(fake.host);
    const performSyncCycle = vi.mocked(fake.host.core!.performSyncCycle!);
    const starts: number[] = [];
    const original = performSyncCycle.getMockImplementation()!;
    performSyncCycle.mockImplementation(async (io) => { starts.push(Date.now()); return original(io); });
    performSyncCycle.mockImplementationOnce(async () => {
      starts.push(Date.now());
      service.abortMobileSync();
      throw new Error('aborted');
    });
    await service.performMobileSync();

    await new Promise((resolve) => setTimeout(resolve, 1_400));
    const editAt = Date.now();
    fake.store.lastDataChangeAt = editAt;
    await vi.waitFor(() => expect(starts).toHaveLength(2), { timeout: 5_000, interval: 50 });
    expect(starts[1] - editAt).toBeGreaterThanOrEqual(1_950);
  }, 10_000);


  it('treats a lifecycle abort as a success and queues a follow-up', async () => {
    const fake = createFakeHost({ values: WEBDAV_VALUES });
    const service = createMobileSyncService(fake.host);
    const performSyncCycle = vi.mocked(fake.host.core!.performSyncCycle!);
    performSyncCycle.mockImplementationOnce(async () => {
      expect(service.abortMobileSync()).toBe(true);
      throw new Error('aborted');
    });

    const result = await service.performMobileSync();

    expect(result).toEqual({ success: true });
    expect(fake.logs.some((line) => line.message === 'Sync aborted by app lifecycle transition')).toBe(true);
    expect(fake.logs).toContainEqual(expect.objectContaining({ force: true,
      extra: expect.objectContaining({ releaseCheck: 'v1.3.5/mobile-sync-follow-up',
        reason: 'lifecycle', backend: 'webdav', requestClass: 'auto', outcome: 'requested' }),
    }));
    await service.waitForMobileSyncIdle();
  });

  it('keeps lifecycle follow-up work when the forced diagnostic cannot be written', async () => {
    const fake = createFakeHost({ values: WEBDAV_VALUES });
    const originalInfo = fake.host.log.info;
    fake.host.log.info = (message, context) => {
      if (message === 'Mobile sync follow-up decision') return Promise.reject(new Error('log unavailable'));
      return originalInfo(message, context);
    };
    const service = createMobileSyncService(fake.host);
    const cycle = vi.mocked(fake.host.core!.performSyncCycle!);
    cycle.mockImplementationOnce(async () => {
      service.abortMobileSync();
      throw new Error('aborted');
    });
    await expect(service.performMobileSync()).resolves.toEqual({ success: true });
    await service.waitForMobileSyncIdle();
  });

  it('ends a cycle the background run abandons at its deadline as a failure, with no follow-up', async () => {
    const fake = createFakeHost({ values: WEBDAV_VALUES });
    const service = createMobileSyncService(fake.host);
    const performSyncCycle = vi.mocked(fake.host.core!.performSyncCycle!);
    performSyncCycle.mockImplementationOnce(async () => {
      expect(service.abortMobileSync('deadline')).toBe(true);
      throw new Error('aborted');
    });

    const result = await service.performMobileSync();

    expect(result.success).toBe(false);
    expect(fake.logs.some((line) => line.message === 'Sync aborted at the background run\'s deadline')).toBe(true);
    await service.waitForMobileSyncIdle();

    expect(performSyncCycle).toHaveBeenCalledTimes(1);
  });

  it('keeps a deadline stop through the app opening and closing during its cleanup: no follow-up, no second cycle (review S4a 1)', async () => {
    const fake = createFakeHost({ values: WEBDAV_VALUES });
    const service = createMobileSyncService(fake.host);
    const performSyncCycle = vi.mocked(fake.host.core!.performSyncCycle!);
    let joined: Promise<unknown> | null = null;
    performSyncCycle.mockImplementationOnce(async () => {

      expect(service.abortMobileSync('deadline')).toBe(true);

      joined = service.performMobileSync();

      service.abortMobileSync();
      throw new Error('aborted');
    });

    const result = await service.performMobileSync();
    await joined;

    expect(result.success).toBe(false);
    expect(fake.logs.some((line) => line.message === 'Sync aborted at the background run\'s deadline')).toBe(true);
    expect(fake.logs.some((line) => line.message === 'Sync aborted by app lifecycle transition')).toBe(false);
    await service.waitForMobileSyncIdle();
    expect(performSyncCycle).toHaveBeenCalledTimes(1);
  });

  it('fails a manual sync on a plaintext location waiting for the encryption choice with that reason, not a missing passphrase', async () => {
    const fake = createFakeHost({ values: WEBDAV_VALUES, secrets: { [WEBDAV_PASSWORD_KEY]: 'secret' } });
    const scope = await readSyncLocationScope({ getItem: async (key: string) => fake.values.get(key) ?? null });
    fake.values.set(SYNC_ENCRYPTION_STATE_KEY, JSON.stringify({
      state: 'remote-plaintext', discoveredSalt: '02'.repeat(16), discoveredParams: { mKib: 19456, t: 2, p: 1 }, discoveredScope: scope,
    }));
    const service = createMobileSyncService(fake.host);

    const manual = await service.performMobileSync(undefined, { manual: true });

    expect(manual.success).toBe(false);
    expect(String(manual.error)).toContain('SyncEncryptionRemotePlaintextError');
    expect(String(manual.error)).toContain('This sync location is not encrypted. Choose an option in the Encryption card.');
    expect(String(manual.error)).not.toContain('passphrase');
    expect(classifySyncFailure(manual.error)).toBe('encryption');
    expect(vi.mocked(fake.host.core!.webdavPutSyncDocument!)).not.toHaveBeenCalled();
    expect(fake.logs).toContainEqual(expect.objectContaining({ message: 'Manual sync waits for the plaintext location choice',
      extra: expect.objectContaining({ releaseCheck: 'v1.4.0/sync-plaintext-choice-pending' }), force: true }));
  });

  it('never syncs a location this device holds as partly encrypted, manual or automatic', async () => {
    const fake = createFakeHost({ values: WEBDAV_VALUES, secrets: { [WEBDAV_PASSWORD_KEY]: 'secret' } });
    const scope = await readSyncLocationScope({ getItem: async (key: string) => fake.values.get(key) ?? null });
    fake.values.set(SYNC_ENCRYPTION_STATE_KEY, JSON.stringify({ state: 'off', partlyEncryptedScope: scope }));
    const service = createMobileSyncService(fake.host);

    const manual = await service.performMobileSync(undefined, { manual: true });
    expect(manual.success).toBe(false);
    expect(String(manual.error)).toContain('partly encrypted');
    expect(classifySyncFailure(manual.error)).toBe('encryption');
    expect(fake.remote.data).toBeNull();
    expect(vi.mocked(fake.host.core!.webdavPutSyncDocument!)).not.toHaveBeenCalled();


    fake.values.set(WEBDAV_URL_KEY, 'https://elsewhere.example.com/Mindwtr');
    service.clearMobileSyncConfigCache();
    const elsewhere = await service.performMobileSync(undefined, { manual: true });
    expect(elsewhere, String(elsewhere.error)).toMatchObject({ success: true });
  });

  it('drops the attachment download backoff when the sync settings change', () => {
    const fake = createFakeHost({ values: WEBDAV_VALUES, secrets: { [WEBDAV_PASSWORD_KEY]: 'secret' } });
    const clearDownloadBackoff = vi.fn();
    fake.host.attachments.clearDownloadBackoff = clearDownloadBackoff;
    const service = createMobileSyncService(fake.host);

    service.clearMobileSyncConfigCache();

    expect(clearDownloadBackoff).toHaveBeenCalledOnce();
  });

  it('refuses a plaintext attachment pass into a location whose attachments hold ciphertext, and remembers the location', async () => {
    const fake = createFakeHost({ values: WEBDAV_VALUES, secrets: { [WEBDAV_PASSWORD_KEY]: 'secret' } });
    const attachmentPasses = vi.fn(async () => false as const);
    fake.host.attachments.hasPendingWork = async () => true;
    fake.host.attachments.hasCompletedPresenceReconciliation = async () => true;
    fake.host.attachments.syncWebdav = attachmentPasses;
    const probe = vi.fn(async () => 'mixed' as const);
    fake.host.encryption = { ...fake.host.encryption, probeLocationCiphertext: probe };
    const service = createMobileSyncService(fake.host);

    const result = await service.performMobileSync(undefined, { manual: true });

    expect(probe).toHaveBeenCalled();
    expect(attachmentPasses).not.toHaveBeenCalled();
    expect(result.success).toBe(false);
    expect(String(result.error)).toContain('partly encrypted');
    const scope = await readSyncLocationScope({ getItem: async (key: string) => fake.values.get(key) ?? null });
    expect(JSON.parse(fake.values.get(SYNC_ENCRYPTION_STATE_KEY)!)).toEqual({ state: 'off', partlyEncryptedScope: scope });
  });

  it('runs the attachment pass of an encrypting device without reading remote files for ciphertext', async () => {
    const fake = createFakeHost({ values: WEBDAV_VALUES, secrets: { [WEBDAV_PASSWORD_KEY]: 'secret',
      [SYNC_ENCRYPTION_KEY_KEY]: Buffer.from(new Uint8Array(32).fill(1)).toString('base64') } });
    fake.values.set(SYNC_ENCRYPTION_STATE_KEY, JSON.stringify({
      state: 'enabled', discoveredSalt: '02'.repeat(16), discoveredParams: { mKib: 19456, t: 2, p: 1 },
    }));
    const attachmentPasses = vi.fn(async () => false as const);
    fake.host.attachments.hasPendingWork = async () => true;
    fake.host.attachments.hasCompletedPresenceReconciliation = async () => true;
    fake.host.attachments.syncWebdav = attachmentPasses;
    const probe = vi.fn(async () => 'mixed' as const);
    fake.host.encryption = { ...fake.host.encryption, probeLocationCiphertext: probe };
    const service = createMobileSyncService(fake.host);

    const result = await service.performMobileSync(undefined, { manual: true });

    expect(result.success).toBe(true);
    expect(attachmentPasses).toHaveBeenCalled();
    expect(probe).not.toHaveBeenCalled();
  });

  describe('hands one transfer admission to every attachment pass of a cycle (D9b W7)', () => {
    const withFile = (): AppData => ({ ...emptyData(), tasks: [{ id: 't1', title: 'T', status: 'inbox', tags: [], contexts: [],
      createdAt: '2026-09-01T00:00:00.000Z', updatedAt: '2026-09-01T00:00:00.000Z',
      attachments: [{ id: 'a1', kind: 'file', title: 'a.pdf', uri: 'file:///a.pdf', cloudKey: 'attachments/a1.pdf', localStatus: 'available',
        createdAt: '2026-09-01T00:00:00.000Z', updatedAt: '2026-09-01T00:00:00.000Z' }] }] } as AppData);
    type Port = 'syncWebdav' | 'syncCloud' | 'syncDropbox' | 'syncFile';
    const cases: [Port, () => { fake: ReturnType<typeof createFakeHost>; options: Parameters<ReturnType<typeof createMobileSyncService>['performMobileSync']>[1] }][] = [
      ['syncWebdav', () => ({ fake: createFakeHost({ values: WEBDAV_VALUES, secrets: { [WEBDAV_PASSWORD_KEY]: 'secret' } }), options: { manual: true } })],
      ['syncCloud', () => ({ fake: createFakeHost({ values: { [SYNC_BACKEND_KEY]: 'cloud', [CLOUD_PROVIDER_KEY]: 'selfhosted',
        [CLOUD_URL_KEY]: 'https://cloud.example.com' }, secrets: { [CLOUD_TOKEN_KEY]: 'token' } }), options: { manual: true } })],
      ['syncFile', () => ({ fake: createFakeHost(), options: { manual: true, configOverride: { backend: 'file' as const, syncPath: 'file:///sync/data.json' } } })],
      ['syncDropbox', () => {
        const fake = createFakeHost({ values: { [SYNC_BACKEND_KEY]: 'off' }, dropboxAppKey: 'client' });
        const tokens = { accessToken: 'access', refreshToken: 'refresh', expiresAt: Date.now() + 3600_000 };
        fake.host.core!.downloadDropboxAppData = vi.fn(async () => ({ data: emptyData(), rev: 'data-rev' })) as never;
        fake.host.core!.getDropboxAppDataMetadata = vi.fn(async () => ({ rev: 'data-rev' }));
        fake.host.core!.uploadDropboxAppData = vi.fn(async () => ({ rev: 'next-rev' }));
        fake.host.dropboxAuth.getValidAccessTokenForTokens = vi.fn(async (_clientId, candidate) => ({ accessToken: candidate.accessToken, tokens: candidate }));
        fake.host.fetch = vi.fn(async (input) => (String(input).endsWith('/files/list_folder')
          ? new Response(JSON.stringify({ entries: [], has_more: false }))
          : new Response(null, { status: 409 }))) as typeof fetch;
        return { fake, options: { manual: true, configOverride: { backend: 'cloud' as const, cloudProvider: 'dropbox', dropbox: { tokens } } } };
      }],
    ];

    it.each(cases)('%s: one admission per cycle, a new one the next cycle', async (port, build) => {
      const { fake, options } = build();
      const admissions: unknown[][] = [[], []];
      let cycle = 0;
      fake.host.attachments.hasPendingWork = async () => true;
      fake.host.attachments.hasCompletedPresenceReconciliation = async () => true;
      fake.host.attachments[port] = vi.fn(async (...args: unknown[]) => {
        admissions[cycle].push((args[args.length - 1] as { transferAdmission?: unknown }).transferAdmission);
        return false as const;
      }) as never;
      fake.host.encryption = { ...fake.host.encryption, probeLocationCiphertext: async () => 'plaintext' as const };
      fake.host.localData.getData = async () => withFile();
      fake.host.core!.getInMemoryAppDataSnapshot = () => withFile();
      fake.host.core!.performSyncCycle = performSyncCycle;
      const service = createMobileSyncService(fake.host);
      for (cycle = 0; cycle < 2; cycle += 1) await service.performMobileSync(undefined, options);
      for (const passes of admissions) {
        expect(passes.length).toBeGreaterThan(0);
        expect(passes[0]).toBeDefined();
        expect(passes.every((admission) => admission === passes[0])).toBe(true);
      }
      expect(admissions[1][0]).not.toBe(admissions[0][0]);
    });

    it('gives an activation probe no admission, so its fallback passes may retry', async () => {
      const fake = createFakeHost({ values: WEBDAV_VALUES, secrets: { [WEBDAV_PASSWORD_KEY]: 'secret' } });
      const passes = vi.fn(async (..._args: unknown[]) => false as const);
      fake.host.attachments.hasPendingWork = async () => true;
      fake.host.attachments.syncWebdav = passes as never;
      fake.host.encryption = { ...fake.host.encryption, probeLocationCiphertext: async () => 'plaintext' as const };
      fake.host.localData.getData = async () => withFile();
      fake.host.core!.getInMemoryAppDataSnapshot = () => withFile();
      fake.host.core!.performSyncCycle = performSyncCycle;
      const service = createMobileSyncService(fake.host);
      await service.performMobileSync(undefined, {
        activationProbe: true,
        configOverride: { backend: 'webdav', webdav: { url: 'https://candidate.example.com/dav', username: 'bea', password: 'pw' } },
      });
      expect(passes).toHaveBeenCalled();
      for (const call of passes.mock.calls) expect((call[call.length - 1] as { transferAdmission?: unknown }).transferAdmission).toBeUndefined();
    });
  });

  it('runs the attachment pass a deferred pre-sync phase owes, even when the document is unchanged', async () => {


    const fake = createFakeHost({ values: WEBDAV_VALUES, secrets: { [WEBDAV_PASSWORD_KEY]: 'secret' } });
    const attachmentPasses = vi.fn(async () => false as const);
    fake.host.attachments.hasPendingWork = async () => true;
    fake.host.attachments.syncWebdav = attachmentPasses;
    fake.host.encryption = { ...fake.host.encryption, probeLocationCiphertext: async () => 'plaintext' as const };
    const service = createMobileSyncService(fake.host);
    await expect(service.performMobileSync(undefined, { manual: true })).resolves.toMatchObject({ success: true });

    fake.values.delete('@mindwtr_fast_sync_state_v1');
    attachmentPasses.mockClear();

    const result = await service.performMobileSync(undefined, { manual: true });

    expect(result.success).toBe(true);
    expect(fake.logs.some((line) => line.message.includes('Attachment pre-sync skipped') && line.extra?.reason === 'encryption-recheck')).toBe(true);
    expect(attachmentPasses).toHaveBeenCalled();
  });

  it.each([false, true])('quarantines queued syncs and idle waiters after cleanup refusal (unsubscribe throws: %s)', async (unsubscribeThrows) => {
    const fake = createFakeHost({ values: WEBDAV_VALUES });
    fake.host.core!.performSyncCycle = vi.fn(performSyncCycle);
    fake.remote.data = {
      ...emptyData(),
      tasks: [{ id: 'remote-task', title: 'Remote', status: 'inbox', tags: [], contexts: [],
        createdAt: '2026-09-01T00:00:00.000Z', updatedAt: '2026-09-01T00:00:00.000Z' }],
    };
    const fatal = new NativeAttachmentCleanupUnconfirmedError();
    const remove = vi.fn(() => { if (unsubscribeThrows) throw new Error('unsubscribe unavailable'); });
    fake.host.network.subscribe = vi.fn(() => ({ remove }));
    const fence = { assertHeld: vi.fn(async () => undefined), renew: vi.fn(async () => undefined), release: vi.fn(async () => undefined) };
    vi.mocked(fake.host.core!.acquireSyncRemoteMutationFence!).mockResolvedValue(fence as never);


    const ports = [
      fake.host.storage.getItem, fake.host.storage.setItem, fake.host.storage.removeItem,
      vi.spyOn(fake.host, 'getSecureConfigValue'),
      vi.spyOn(fake.host.platform, 'os'), vi.spyOn(fake.host.platform, 'dropboxAppKey'),
      vi.spyOn(fake.host.network, 'getState'), fake.host.network.subscribe,
      vi.spyOn(fake.host.localData, 'getData'), vi.spyOn(fake.host.localData, 'saveData'),
      vi.spyOn(fake.host.log, 'info'), vi.spyOn(fake.host.log, 'warn'),
      vi.spyOn(fake.host.log, 'syncError'), vi.spyOn(fake.host.log, 'sanitize'),
      vi.spyOn(fake.host.externalCalendars, 'load'), vi.spyOn(fake.host.externalCalendars, 'save'),
      vi.spyOn(fake.host.encryption, 'loadSyncEncryptionLocalState'),
      vi.spyOn(fake.host.encryption, 'logSyncEncryptionEvent'),
      vi.spyOn(fake.host.core!, 'isSandboxMode'), vi.spyOn(fake.host.core!, 'isWorkspaceTransitionActive'),
      vi.spyOn(fake.host.core!.useTaskStore!, 'getState'), fake.host.core!.useTaskStore!.setState,
      fake.store.setError, fake.store.fetchData, vi.spyOn(fake.host.core!, 'flushPendingSave'),
      vi.spyOn(fake.host.core!, 'getInMemoryAppDataSnapshot'), fake.host.core!.performSyncCycle,
      fake.host.core!.webdavGetSyncDocument, fake.host.core!.webdavPutSyncDocument, fake.host.core!.webdavHeadFile,
      fake.host.core!.probeWebdavSyncCompatibility, fake.host.core!.acquireSyncRemoteMutationFence,
      fake.host.fetch, fence.assertHeld, fence.renew, fence.release,
      vi.spyOn(fake.host.attachments, 'syncWebdav'), vi.spyOn(fake.host.attachments, 'cleanupTempFiles'),
      vi.spyOn(fake.host.attachments, 'hasPendingWork'), vi.spyOn(fake.host.attachments, 'hasCompletedPresenceReconciliation'),
      vi.spyOn(fake.host.fileSync, 'releaseLease'),
    ];
    const calls = () => ports.map((port) => vi.mocked(port!).mock.calls.length);
    const durableAndLogs = () => JSON.stringify({
      values: [...fake.values], saved: fake.saved, remote: fake.remote, settings: fake.store.settings,
      logs: fake.logs, syncErrors: fake.syncErrors,
    });
    let entered!: () => void;
    const paused = new Promise<void>((resolve) => { entered = resolve; });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let boundaryCalls: number[] = [];
    let boundaryState = '';
    fake.host.attachments.runCleanup = vi.fn(async () => {
      entered();
      await gate;
      boundaryCalls = calls();
      boundaryState = durableAndLogs();
      throw fatal;
    });
    const service = createMobileSyncService(fake.host);
    const activity: string[] = [];
    service.subscribeMobileSyncActivityState((state) => activity.push(state));
    const active = service.performMobileSync(undefined, { manual: true });
    await paused;
    expect(fake.saved.some((data) => data.tasks.some((task) => task.id === 'remote-task'))).toBe(true);
    const queued = service.performMobileSync(undefined, { manual: true });
    const waiter = service.waitForMobileSyncIdle();


    await expect(service.performMobileSync(undefined, {
      configOverride: { backend: 'webdav', webdav: { url: 'https://other.example.com', username: '', password: '' } },
    })).resolves.toEqual({ success: true, skipped: 'requeued' });
    const settled = Promise.allSettled([active, queued, waiter]);
    vi.useFakeTimers();
    try {
      release();
      const outcomes = await settled;
      for (const outcome of outcomes) {
        expect(outcome.status).toBe('rejected');
        if (outcome.status === 'rejected') expect(outcome.reason).toBe(fatal);
      }
      expect(remove).toHaveBeenCalledTimes(1);
      expect(fence.release).not.toHaveBeenCalled();
      expect(activity).toEqual(['idle', 'syncing']);
      expect(service.abortMobileSync()).toBe(false);
      service.clearMobileSyncConfigCache();
      await expect(service.performMobileSync()).rejects.toBe(fatal);
      await expect(service.getMobileSyncConfigurationStatus()).rejects.toBe(fatal);
      await expect(service.waitForMobileSyncIdle()).rejects.toBe(fatal);
      await vi.advanceTimersByTimeAsync(300_000);
      expect(calls()).toEqual(boundaryCalls);
      expect(durableAndLogs()).toBe(boundaryState);
      expect(fake.host.core!.performSyncCycle).toHaveBeenCalledTimes(1);
      expect(fake.host.attachments.runCleanup).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
    fake.host.network.subscribe = () => ({ remove: () => undefined });
    fake.host.attachments.runCleanup = async ({ appData }) => ({ appData, shouldInvalidateFastSyncState: false });


    const fresh = createMobileSyncService(fake.host);
    await expect(fresh.performMobileSync(undefined, { manual: true })).resolves.toMatchObject({ success: true });
    expect(fence.release).toHaveBeenCalledTimes(1);
  });

  it.each(['completed', 'rejected'])('holds the File Sync lease and idle waiters through an aborted %s provider write', async (outcome) => {
    const fake = createFakeHost();
    const events: string[] = [];
    let entered!: () => void;
    const reached = new Promise<void>((resolve) => { entered = resolve; });
    let complete!: () => void;
    let reject!: (reason: unknown) => void;
    const gate = new Promise<void>((resolve, fail) => { complete = resolve; reject = fail; });
    fake.host.fileSync.write = async () => {
      events.push('write-enter');
      entered();
      try { await gate; } finally { events.push('write-settled'); }
    };
    const release = vi.spyOn(fake.host.fileSync, 'releaseLease').mockImplementation(async () => { events.push('lease-release'); });
    const service = createMobileSyncService({ ...fake.host, allowQueuedFollowUp: false });
    const active = service.performMobileSync(undefined, {
      manual: true, configOverride: { backend: 'file', syncPath: 'file:///sync/data.json' },
    });
    let activeSettled = false;
    void active.then(() => { activeSettled = true; }, () => { activeSettled = true; });
    await reached;
    const idle = service.waitForMobileSyncIdle();
    let idleSettled = false;
    void idle.then(() => { idleSettled = true; }, () => { idleSettled = true; });
    try {
      expect(service.abortMobileSync()).toBe(true);
      await new Promise<void>((resolve) => { setTimeout(resolve, 0); });
      expect(activeSettled).toBe(false);
      expect(idleSettled).toBe(false);
      expect(release).not.toHaveBeenCalled();
      expect(events).toEqual(['write-enter']);
      if (outcome === 'rejected') reject(new Error('Provider write unavailable'));
      else complete();
      await Promise.allSettled([active, idle]);
      expect(activeSettled).toBe(true);
      expect(idleSettled).toBe(true);
      expect(release).toHaveBeenCalledTimes(1);
      expect(events).toEqual(['write-enter', 'write-settled', 'lease-release']);
    } finally {
      complete();
      await Promise.allSettled([active, idle]);
      service.__mobileSyncTestUtils.reset();
    }
  });

  it('withholds an acquired File Sync lease after fatal cleanup and preserves earlier merge writes', async () => {
    const fake = createFakeHost();
    const fatal = new NativeAttachmentCleanupUnconfirmedError();
    const acquire = vi.spyOn(fake.host.fileSync, 'acquireLease');
    const release = vi.spyOn(fake.host.fileSync, 'releaseLease');
    const fileWrite = vi.spyOn(fake.host.fileSync, 'write');
    let savedAtRefusal = '';
    fake.host.attachments.runCleanup = vi.fn(async () => {
      savedAtRefusal = JSON.stringify({ saved: fake.saved, values: [...fake.values], logs: fake.logs });
      throw fatal;
    });
    const service = createMobileSyncService(fake.host);
    await expect(service.performMobileSync(undefined, {
      manual: true, configOverride: { backend: 'file', syncPath: 'file:///sync/data.json' },
    })).rejects.toBe(fatal);
    await expect(service.waitForMobileSyncIdle()).rejects.toBe(fatal);
    expect(acquire).toHaveBeenCalledTimes(1);
    expect(fileWrite).toHaveBeenCalledTimes(1);
    expect(release).not.toHaveBeenCalled();
    expect(fake.saved.length).toBeGreaterThan(0);
    expect(JSON.stringify({ saved: fake.saved, values: [...fake.values], logs: fake.logs })).toBe(savedAtRefusal);
    expect(service.abortMobileSync()).toBe(false);
  });

  it('does not log or announce idle when a scheduled queued cycle refuses cleanup', async () => {
    const fake = createFakeHost({ values: WEBDAV_VALUES });
    const fatal = new NativeAttachmentCleanupUnconfirmedError();
    const remove = vi.fn();
    fake.host.network.subscribe = () => ({ remove });
    const fenceRelease = vi.fn(async () => undefined);
    vi.mocked(fake.host.core!.acquireSyncRemoteMutationFence!).mockResolvedValue({
      assertHeld: async () => undefined, renew: async () => undefined, release: fenceRelease,
    } as never);
    let entered!: () => void;
    const paused = new Promise<void>((resolve) => { entered = resolve; });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let boundaryState = '';
    const state = () => JSON.stringify({ saved: fake.saved, values: [...fake.values], logs: fake.logs, syncErrors: fake.syncErrors });
    fake.host.attachments.runCleanup = vi.fn()
      .mockImplementationOnce(async ({ appData }) => {
        entered();
        await gate;
        return { appData, shouldInvalidateFastSyncState: false };
      })
      .mockImplementationOnce(async () => {
        boundaryState = state();
        throw fatal;
      });
    const service = createMobileSyncService(fake.host);
    const activity: string[] = [];
    service.subscribeMobileSyncActivityState((value) => activity.push(value));
    const active = service.performMobileSync(undefined, { manual: true });
    await paused;
    const queued = service.performMobileSync(undefined, { manual: true }).then(() => 'answered', (error: unknown) => error);
    const idleResult = service.waitForMobileSyncIdle().then(() => 'idle', (error: unknown) => error);
    vi.useFakeTimers();
    try {
      release();
      await vi.advanceTimersByTimeAsync(20);
      await expect(active).resolves.toMatchObject({ success: true });


      fake.remote.data = { ...fake.remote.data!, tasks: [{
        id: 'queued-remote-task', title: 'Changed remotely', status: 'inbox', tags: [], contexts: [],
        createdAt: '2026-09-01T00:00:00.000Z', updatedAt: '2026-09-02T00:00:00.000Z',
      }] };
      fake.remote.etag += 1;
      await vi.advanceTimersByTimeAsync(1_100);
      expect(await idleResult).toBe(fatal);
      expect(await queued).toBe(fatal);
      expect(fake.host.attachments.runCleanup).toHaveBeenCalledTimes(2);
      expect(fake.host.core!.performSyncCycle).toHaveBeenCalledTimes(2);
      expect(remove).toHaveBeenCalledTimes(2);
      expect(fenceRelease).toHaveBeenCalledTimes(1);

      expect(activity).toEqual(['idle', 'syncing', 'idle', 'syncing']);
      expect(boundaryState).not.toBe('');
      await vi.advanceTimersByTimeAsync(300_000);
      expect(state()).toBe(boundaryState);
      expect(fake.host.core!.performSyncCycle).toHaveBeenCalledTimes(2);
      await expect(service.performMobileSync()).rejects.toBe(fatal);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([false, true])('leaves syncing while a queued follow-up waits unless an edit landed mid-cycle (edit=%s) (#1435)', async (edited) => {
    const fake = createFakeHost({ values: WEBDAV_VALUES });
    let entered!: () => void;
    const paused = new Promise<void>((resolve) => { entered = resolve; });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    fake.host.attachments.runCleanup = vi.fn()
      .mockImplementationOnce(async ({ appData }) => {
        entered();
        await gate;
        return { appData, shouldInvalidateFastSyncState: false };
      })
      .mockImplementation(async ({ appData }) => ({ appData, shouldInvalidateFastSyncState: false }));
    const service = createMobileSyncService(fake.host);
    const activity: string[] = [];
    service.subscribeMobileSyncActivityState((value) => activity.push(value));
    const active = service.performMobileSync(undefined, { manual: true });
    await paused;
    void service.performMobileSync(undefined, { manual: true });
    if (edited) fake.store.lastDataChangeAt += 1;
    vi.useFakeTimers();
    try {
      release();
      await expect(active).resolves.toMatchObject({ success: true });
      expect(activity).toEqual(edited ? ['idle', 'syncing'] : ['idle', 'syncing', 'idle']);
      expect(fake.logs.filter((line) => line.message === 'Sync activity idle while a follow-up waits')).toHaveLength(edited ? 0 : 1);
      await vi.advanceTimersByTimeAsync(300_000);
      await service.waitForMobileSyncIdle();
      expect(activity[activity.length - 1]).toBe('idle');
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['ordinary-same-name', 'local-abort'])('keeps %s cleanup failures recoverable and releases the File Sync lease', async (kind) => {
    const fake = createFakeHost();
    const error = kind === 'local-abort'
      ? new LocalSyncAbort()
      : Object.assign(new Error('ordinary cleanup error'), { name: 'NativeAttachmentCleanupUnconfirmedError' });
    const release = vi.spyOn(fake.host.fileSync, 'releaseLease');
    fake.host.attachments.runCleanup = vi.fn()
      .mockRejectedValueOnce(error)
      .mockImplementation(async ({ appData }) => ({ appData, shouldInvalidateFastSyncState: false }));
    const service = createMobileSyncService(fake.host);
    const activity: string[] = [];
    service.subscribeMobileSyncActivityState((value) => activity.push(value));
    const options = { manual: true, configOverride: { backend: 'file' as const, syncPath: 'file:///sync/data.json' } };

    const result = await service.performMobileSync(undefined, options);

    expect(result).toMatchObject(kind === 'local-abort' ? { success: true, skipped: 'requeued' } : { success: false });
    await expect(service.waitForMobileSyncIdle()).resolves.toBeUndefined();
    expect(release).toHaveBeenCalledTimes(1);
    expect(activity).toEqual(['idle', 'syncing', 'idle']);
    expect(fake.logs.some((line) => line.message === (kind === 'local-abort' ? 'Sync cycle requeued' : 'Sync failed'))).toBe(true);
    await expect(service.performMobileSync(undefined, options)).resolves.toMatchObject({ success: true });
    expect(release).toHaveBeenCalledTimes(2);
  });

  describe('iCloud activation probe read position', () => {
    const withCloudKit = (failWrite = false) => {
      const fake = createFakeHost({ values: { [SYNC_BACKEND_KEY]: 'off' } });
      const events: string[] = [];
      const readFlags: Array<boolean | undefined> = [];
      const writeFlags: Array<boolean | undefined> = [];
      fake.host.cloudKit = {
        isAvailable: () => true,
        ensureReady: async () => undefined,
        read: async (options) => { readFlags.push(options.activationProbe); events.push('read'); return emptyData(); },
        write: async (_data, options) => {
          writeFlags.push(options.activationProbe);
          events.push('write');
          if (failWrite) throw new Error('CloudKit operation failed');
        },
        commitReadPosition: async () => { events.push('commit'); },
        syncAttachments: async () => false,
      };
      fake.host.localData.saveData = async (data) => { fake.saved.push(data); events.push('save'); };
      return { fake, events, readFlags, writeFlags };
    };
    const probe = { activationProbe: true, manual: true, configOverride: { backend: 'cloudkit' as const } };

    it('tells the port which read and write belong to the probe and never commits the probe position', async () => {
      const { fake, events, readFlags, writeFlags } = withCloudKit();
      const service = createMobileSyncService(fake.host);

      await expect(service.performMobileSync(undefined, probe)).resolves.toMatchObject({ success: true });

      expect(readFlags).toEqual([true]);
      expect(writeFlags).toEqual([true]);
      expect(events).not.toContain('commit');
      expect(events).not.toContain('save');
    });

    it('commits the kept probe position once, in the sync that merges and saves its data', async () => {
      const { fake, events, readFlags } = withCloudKit();
      const service = createMobileSyncService(fake.host);
      await service.performMobileSync(undefined, probe);
      fake.values.set(SYNC_BACKEND_KEY, 'cloudkit');
      events.length = 0;

      await expect(service.performMobileSync(undefined, { manual: true })).resolves.toMatchObject({ success: true });

      expect(readFlags).toEqual([true, false]);
      expect(events.filter((event) => event === 'commit')).toHaveLength(1);
      expect(events.indexOf('commit')).toBeGreaterThan(events.indexOf('save'));
    });

    it('forgets the iCloud read position before the read when the library here became smaller', async () => {
      const { fake } = withCloudKit();
      const position = '@mindwtr_cloudkit_read_position_v1';
      const positionsAtRead: Array<string | undefined> = [];
      fake.host.cloudKit!.read = async () => {
        positionsAtRead.push(fake.values.get(position));
        return null;
      };
      fake.values.set(SYNC_BACKEND_KEY, 'cloudkit');
      const known = (count: number) => JSON.stringify({ sizes: [[count, count], [0, 0], [0, 0], [0, 0], [0, 0]], newestUpdate: 0, stillSmallerAfterFullRead: false });
      const syncWithKnown = async (count: number) => {
        positionsAtRead.length = 0;
        fake.values.set(position, 'position');
        fake.values.set('@mindwtr_cloudkit_library_size_v1', known(count));
        await expect(createMobileSyncService(fake.host).performMobileSync(undefined, { manual: true })).resolves.toMatchObject({ success: true });
      };

      await syncWithKnown(0);
      expect(positionsAtRead[0]).toBe('position');
      await syncWithKnown(50);
      expect(positionsAtRead[0]).toBeUndefined();
      expect(JSON.parse(fake.values.get('@mindwtr_cloudkit_library_size_v1')!).sizes[0][0]).toBeLessThan(50);
    });

    it('keeps the old read position when the iCloud library size cannot be saved, and moves both in the next sync', async () => {
      const { fake, events } = withCloudKit();
      fake.values.set(SYNC_BACKEND_KEY, 'cloudkit');
      const size = '@mindwtr_cloudkit_library_size_v1';
      const setItem = fake.host.storage.setItem;
      fake.host.storage.setItem = async (name, value) => {
        if (name === size) throw new Error('No space left on device');
        await setItem(name, value);
      };
      const service = createMobileSyncService(fake.host);

      await expect(service.performMobileSync(undefined, { manual: true })).resolves.toMatchObject({ success: true });
      expect(events).toContain('read');
      expect(events).not.toContain('commit');

      fake.host.storage.setItem = setItem;
      await expect(service.performMobileSync(undefined, { manual: true })).resolves.toMatchObject({ success: true });
      expect(events.filter((event) => event === 'commit')).toHaveLength(1);
      expect(fake.values.get(size)).toBeDefined();
    });

    it('never commits a probe that fails after its read', async () => {
      const { fake, events } = withCloudKit(true);
      const service = createMobileSyncService(fake.host);

      await expect(service.performMobileSync(undefined, probe)).resolves.toMatchObject({ success: false });

      expect(events).toEqual(['read', 'write']);
    });
  });

  it('does nothing in sandbox mode', async () => {
    const fake = createFakeHost({ values: WEBDAV_VALUES });
    fake.host.core!.isSandboxMode = () => true;
    const service = createMobileSyncService(fake.host);

    await expect(service.performMobileSync()).resolves.toEqual({ success: true, skipped: 'disabled' });
    await expect(service.getMobileSyncConfigurationStatus()).resolves.toEqual({ backend: 'off', configured: false });
    expect(fake.host.storage.getItem).not.toHaveBeenCalled();
  });
});


describe('caller-owned sync follow-up', () => {
  for (const reason of ['remote-fence-busy', 'remote-cas-conflict', 'fence-release'] as const) {
    it.each([false, true])(`settles ${reason} without a delayed cycle (manual: %s)`, async (manual) => {
      vi.useFakeTimers();
      const fake = createFakeHost({ values: WEBDAV_VALUES });
      if (reason === 'remote-fence-busy') {
        vi.mocked(fake.host.core!.acquireSyncRemoteMutationFence!).mockRejectedValueOnce(new SyncRemoteMutationFenceBusyError(5_000));
      } else if (reason === 'remote-cas-conflict') {
        vi.mocked(fake.host.core!.webdavPutSyncDocument!).mockRejectedValueOnce(new SyncRemoteWriteConflict());
      } else {
        vi.mocked(fake.host.core!.acquireSyncRemoteMutationFence!).mockResolvedValueOnce({
          assertHeld: async () => undefined, renew: async () => undefined, retryAfterMs: () => 5_000,
          release: async () => { throw new Error('Synthetic conditional release failed'); },
        } as never);
      }
      const service = createMobileSyncService({ ...fake.host, allowQueuedFollowUp: false });
      try {
        const result = await service.performMobileSync(undefined, { manual });
        expect(result).toMatchObject(reason === 'remote-fence-busy'
          ? { success: true, skipped: 'remoteFenceBusy', retryAfterMs: 5_000 }
          : reason === 'remote-cas-conflict'
            ? { success: true, skipped: 'requeued' }
            : { success: true, remoteFenceDeferred: 'cleanup', retryAfterMs: 5_000 });
        const at = JSON.stringify({
          reads: fake.host.storage.getItem.mock.calls,
          cycles: vi.mocked(fake.host.core!.performSyncCycle!).mock.calls.length,
          fences: vi.mocked(fake.host.core!.acquireSyncRemoteMutationFence!).mock.calls.length,
          saves: fake.saved, logs: fake.logs,
        });
        await vi.advanceTimersByTimeAsync(300_001);
        expect(JSON.stringify({
          reads: fake.host.storage.getItem.mock.calls,
          cycles: vi.mocked(fake.host.core!.performSyncCycle!).mock.calls.length,
          fences: vi.mocked(fake.host.core!.acquireSyncRemoteMutationFence!).mock.calls.length,
          saves: fake.saved, logs: fake.logs,
        })).toBe(at);
        let idle = false;
        void service.waitForMobileSyncIdle().then(() => { idle = true; });
        await Promise.resolve();
        expect(idle).toBe(true);
        expect(fake.logs.some((line) => line.message === 'Sync follow-up scheduled')).toBe(false);
      } finally {
        service.__mobileSyncTestUtils.reset();
        vi.useRealTimers();
      }
    });
  }

  it.each(['stored', 'session-config'] as const)('refuses to queue a concurrent %s request or return the active cycle as its proof', async (kind) => {
    vi.useFakeTimers();
    const fake = createFakeHost({ values: WEBDAV_VALUES });
    let entered!: () => void, release!: () => void;
    const reached = new Promise<void>((resolve) => { entered = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const cycle = vi.mocked(fake.host.core!.performSyncCycle!);
    const original = cycle.getMockImplementation()!;
    cycle.mockImplementationOnce(async (io) => { entered(); await gate; return original(io); });
    const service = createMobileSyncService({ ...fake.host, allowQueuedFollowUp: false });
    const active = service.performMobileSync(undefined, { manual: false });
    await reached;
    const options = kind === 'session-config'
      ? { manual: true, configOverride: { backend: 'webdav' as const, webdav: { url: 'https://other.example.invalid', username: '', password: '' } } }
      : { manual: true };
    const concurrent = service.performMobileSync(undefined, options);
    let returned: unknown;
    void concurrent.then((result) => { returned = result; });
    try {
      await Promise.resolve(); await Promise.resolve();
      expect(returned).toEqual({ success: true, skipped: 'requeued' });
      release();
      await expect(active).resolves.toMatchObject({ success: true });
      await expect(concurrent).resolves.toEqual({ success: true, skipped: 'requeued' });
      let idle = false;
      void service.waitForMobileSyncIdle().then(() => { idle = true; });
      await Promise.resolve();
      expect(idle).toBe(true);
      await vi.advanceTimersByTimeAsync(300_001);
      expect(cycle).toHaveBeenCalledTimes(1);
      expect(vi.mocked(fake.host.core!.probeWebdavSyncCompatibility!).mock.calls.map(([url]) => url)).not.toContain('https://other.example.invalid');
    } finally {
      release();
      await Promise.allSettled([active, concurrent]);
      service.__mobileSyncTestUtils.reset();
      vi.useRealTimers();
    }
  });

  it('does not schedule the usual lifecycle follow-up under caller-owned policy', async () => {
    vi.useFakeTimers();
    const fake = createFakeHost({ values: WEBDAV_VALUES });
    const service = createMobileSyncService({ ...fake.host, allowQueuedFollowUp: false });
    const cycle = vi.mocked(fake.host.core!.performSyncCycle!);
    cycle.mockImplementationOnce(async () => {
      expect(service.abortMobileSync()).toBe(true);
      throw new Error('Synthetic lifecycle abort');
    });
    try {
      await expect(service.performMobileSync()).resolves.toEqual({ success: true });
      await vi.advanceTimersByTimeAsync(300_001);
      expect(cycle).toHaveBeenCalledTimes(1);
      let idle = false;
      void service.waitForMobileSyncIdle().then(() => { idle = true; });
      await Promise.resolve();
      expect(idle).toBe(true);
    } finally {
      service.__mobileSyncTestUtils.reset(); vi.useRealTimers();
    }
  });

  it('retains fatal cleanup quarantine with caller-owned follow-up disabled', async () => {
    vi.useFakeTimers();
    const fake = createFakeHost({ values: WEBDAV_VALUES });
    const fatal = new NativeAttachmentCleanupUnconfirmedError();
    fake.host.attachments.runCleanup = vi.fn(async () => { throw fatal; });
    const service = createMobileSyncService({ ...fake.host, allowQueuedFollowUp: false });
    try {
      await expect(service.performMobileSync(undefined, { manual: true })).rejects.toBe(fatal);
      const at = JSON.stringify({ saved: fake.saved, logs: fake.logs, reads: fake.host.storage.getItem.mock.calls });
      await expect(service.waitForMobileSyncIdle()).rejects.toBe(fatal);
      await expect(service.performMobileSync()).rejects.toBe(fatal);
      await vi.advanceTimersByTimeAsync(300_001);
      expect(JSON.stringify({ saved: fake.saved, logs: fake.logs, reads: fake.host.storage.getItem.mock.calls })).toBe(at);
      expect(fake.host.attachments.runCleanup).toHaveBeenCalledTimes(1);
    } finally {
      service.__mobileSyncTestUtils.reset(); vi.useRealTimers();
    }
  });
});

describe('a device that encrypts keeps its choice when the encrypted library at the location is replaced or missing', () => {
  const DOCUMENT_URL = 'https://dav.example.com/Mindwtr/data.json';
  const PASSPHRASE = 'made-up passphrase';
  const OTHER_PASSPHRASE = 'another made-up passphrase';
  const FAST_KDF = { mKib: 8, t: 1, p: 1 };
  const TASK_TITLE = 'made-up private title';
  const at = '2026-09-01T00:00:00.000Z';
  const library = (title: string): AppData => ({ ...emptyData(), tasks: [{ id: title, title, status: 'inbox', tags: [], contexts: [], createdAt: at, updatedAt: at }] } as AppData);

  const createWebdavServer = () => {
    const files = new Map<string, { bytes: Uint8Array; etag: string }>();
    const uploads: { name: string; text: string; bytes: Uint8Array }[] = [];
    let generation = 0;
    const put = (name: string, bytes: Uint8Array) => { files.set(name, { bytes, etag: `"${++generation}"` }); };
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const name = String(input).slice(DOCUMENT_URL.lastIndexOf('/') + 1);
      const method = init?.method ?? 'GET';
      const headers = new Headers(init?.headers);
      const file = files.get(name);
      const date = { date: new Date().toUTCString() };
      if (method === 'MKCOL') return new Response(null, { status: 201, headers: date });
      if (method === 'PROPFIND') return new Response('<multistatus xmlns="DAV:"><response><href>/Mindwtr/attachments/</href><propstat><prop><resourcetype><collection/></resourcetype></prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>', { status: 207, headers: date });
      if (method === 'PUT') {
        if (headers.get('if-none-match') === '*' ? file : headers.has('if-match') && headers.get('if-match') !== file?.etag) {
          return new Response(null, { status: 412, headers: date });
        }
        const bytes = new Uint8Array(await new Response(init!.body).arrayBuffer());
        uploads.push({ name, text: new TextDecoder().decode(bytes), bytes });
        put(name, bytes);
        return new Response(null, { status: file ? 204 : 201, headers: { ...date, etag: files.get(name)!.etag } });
      }
      if (!file) return new Response(null, { status: 404, headers: date });
      if (method === 'DELETE') {
        if (headers.has('if-match') && headers.get('if-match') !== file.etag) return new Response(null, { status: 412, headers: date });
        files.delete(name);
        return new Response(null, { status: 204, headers: date });
      }
      if (headers.get('if-none-match') === file.etag) return new Response(null, { status: 304, headers: { ...date, etag: file.etag } });
      return new Response(method === 'HEAD' ? null : file.bytes.slice(), { status: 200, headers: { ...date, etag: file.etag } });
    }) as typeof fetch;
    return {
      fetcher, put, files,
      remove: (name: string) => { files.delete(name); },
      attachmentKinds: () => uploads.filter(({ name }) => name.startsWith('attachments/')).map(({ bytes }) => inspectSyncArtifact(bytes).kind),
      readableUploads: () => uploads.filter(({ text }) => text.includes(TASK_TITLE)).map(({ name }) => name),
    };
  };

  const sealedBy = async (passphrase: string, saltByte: number, data: AppData) => encryptSyncArtifact(
    new TextEncoder().encode(JSON.stringify(data)),
    await deriveSyncKeyMaterial(passphrase, new Uint8Array(16).fill(saltByte), FAST_KDF),
    defaultSyncCryptoPrimitives, { kind: 'document' },
  );

  beforeEach(() => { vi.stubGlobal('fetch', async () => { throw new Error('no network in tests'); }); });
  afterEach(() => { vi.unstubAllGlobals(); });

  type Stored = { values: Map<string, string>; secrets: Map<string, string> };

  const openDevice = async (server: ReturnType<typeof createWebdavServer>, stored?: Stored, attachments?: Attachment[]) => {
    const fake = createFakeHost({
      values: stored ? Object.fromEntries(stored.values) : WEBDAV_VALUES,
      secrets: stored ? Object.fromEntries(stored.secrets) : { [WEBDAV_PASSWORD_KEY]: 'made-up' },
    });
    let local = library(TASK_TITLE);
    local.tasks[0].attachments = attachments;
    const readActiveScope = () => readSyncLocationScope(fake.host.storage);
    const state = createSyncEncryptionStateStore({
      storage: fake.host.storage,
      secureConfig: {
        getSecureConfigValue: fake.host.getSecureConfigValue,
        setSecureConfigValue: async (key, value) => { fake.secrets.set(key, value); },
        deleteSecureConfigValue: async (key) => { fake.secrets.delete(key); },
      },
      readActiveScope,
      log: { info: () => undefined, warn: () => undefined },
    });
    const { useTaskStore, flushPendingSave, getInMemoryAppDataSnapshot, isSandboxMode, isWorkspaceTransitionActive } = fake.host.core!;
    fake.host.core = { useTaskStore, flushPendingSave, isSandboxMode, isWorkspaceTransitionActive,
      getInMemoryAppDataSnapshot: getInMemoryAppDataSnapshot && (() => structuredClone(local)) };
    fake.host.localData.getData = async () => structuredClone(local);
    fake.host.localData.saveData = async (data) => { local = structuredClone(data); };
    fake.host.crypto = defaultSyncCryptoPrimitives;
    fake.host.encryption = state;
    fake.host.fetch = server.fetcher;
    if (attachments) {
      vi.stubGlobal('fetch', server.fetcher);
      useRealAttachmentBackends(fake.host, attachments[0].uri, () => undefined);
    }
    const sync = createMobileSyncService(fake.host);
    const encryption = createSyncEncryptionService({
      storage: fake.host.storage, state, crypto: defaultSyncCryptoPrimitives, fetch: server.fetcher,
      parseWebdavXml: (source) => ({ document: new DOMParser().parseFromString(source, 'application/xml') as unknown as Document, errors: [] }),
      loadWebDavConfig: async () => ({ url: DOCUMENT_URL, username: 'alex', password: 'made-up' }),
      webDavRequestOptions: () => ({ fetcher: server.fetcher }),
      getDropboxClientId: async () => '',
      runDropboxAuthorized: (_clientId, operation) => operation('unused'),
    });
    const syncNow = async () => {
      const result = await sync.performMobileSync(undefined, { manual: true });
      sync.__mobileSyncTestUtils.clearFollowUpForTests();
      return result;
    };
    const encryptedAttachmentsOnly = async () => {
      const material = await state.getSyncEncryptionMaterial().catch(() => null);
      try {
        assertSyncAttachmentEncryptionPosture(await state.getSyncEncryptionStatus(), material);
      } catch {
        return true;
      }
      return material !== null;
    };
    return { syncNow, encryption, encryptedAttachmentsOnly, values: fake.values, secrets: fake.secrets, status: () => state.getSyncEncryptionStatus(), titles: () => local.tasks.map(({ title }) => title).sort() };
  };

  const openEncryptingDevice = async () => {
    const server = createWebdavServer();
    server.put('data.json.enc', await sealedBy(PASSPHRASE, 7, library('already synced')));
    const device = await openDevice(server);
    expect(await device.encryption.provideSyncEncryptionPassphrase(PASSPHRASE)).toBe('ok');
    const first = await device.syncNow();
    expect(first, String(first.error)).toMatchObject({ success: true });
    expect(device.titles()).toEqual(['already synced', TASK_TITLE]);
    return { server, device };
  };

  const lockByReplacedLibrary = async () => {
    const opened = await openEncryptingDevice();
    opened.server.put('data.json.enc', await sealedBy(OTHER_PASSPHRASE, 9, library('from the other device')));
    expect(await opened.device.syncNow()).toMatchObject({ success: false });
    expect(await opened.device.status()).toMatchObject({ state: 'remote-encrypted-no-key' });
    return opened;
  };

  const lockAsEarlierVersionDid = ({ values }: Stored) => {
    const { holdsKey: _holdsKey, ...stored } = JSON.parse(values.get(SYNC_ENCRYPTION_STATE_KEY)!);
    values.set(SYNC_ENCRYPTION_STATE_KEY, JSON.stringify({ ...stored, discoveredSalt: '09'.repeat(16) }));
  };

  const LOCKS = ['this version', 'an earlier version'] as const;

  const openWithoutLibrary = async (lockedBy: typeof LOCKS[number]) => {
    const { server, device: first } = await lockByReplacedLibrary();
    if (lockedBy === 'an earlier version') lockAsEarlierVersionDid(first);
    const device = await openDevice(server, first);
    server.remove('data.json.enc');
    expect(await device.encryption.provideSyncEncryptionPassphrase('any passphrase')).toBe('no-encrypted-remote');
    return { server, device };
  };

  it.each(['the same app run', 'a restarted app', 'a device locked by an earlier version'] as const)(
    'never uploads readable data after an unlock that finds no encrypted library, in %s', async (run) => {
      const { server, device: first } = await lockByReplacedLibrary();
      if (run === 'a device locked by an earlier version') lockAsEarlierVersionDid(first);
      const device = run === 'the same app run' ? first : await openDevice(server, first);
      server.remove('data.json.enc');

      expect(await device.encryption.provideSyncEncryptionPassphrase('any passphrase')).toBe('no-encrypted-remote');
      expect(await device.status()).toMatchObject({ state: 'remote-plaintext' });
      const waiting = await device.syncNow();

      expect(String(waiting.error)).toContain('Choose an option in the Encryption card');
      expect(server.readableUploads()).toEqual([]);
      expect(await device.encryptedAttachmentsOnly()).toBe(true);
    },
  );

  it.each(LOCKS)('lets the user encrypt the emptied location again, after a lock by %s', async (lockedBy) => {
    const { server, device } = await openWithoutLibrary(lockedBy);

    await device.encryption.enableSyncEncryption('new passphrase');
    const result = await device.syncNow();

    expect(result, String(result.error)).toMatchObject({ success: true });
    expect(server.readableUploads()).toEqual([]);
    expect([...server.files.keys()]).toContain('data.json.enc');
  });

  it.each(LOCKS)('syncs readable data after the user turns encryption off here, after a lock by %s', async (lockedBy) => {
    const { server, device } = await openWithoutLibrary(lockedBy);

    await device.encryption.disableSyncEncryption();
    const result = await device.syncNow();

    expect(result, String(result.error)).toMatchObject({ success: true });
    expect(server.readableUploads()).toEqual(['data.json']);
  });

  it.each([['encrypt this location', 'encrypted'], ['turn encryption off here', 'plaintext']] as const)(
    'after a lock by an earlier version, "%s" uploads the waiting attachment once, as %s', async (answer, kind) => {
      const { server, device: first } = await lockByReplacedLibrary();
      lockAsEarlierVersionDid(first);
      const device = await openDevice(server, first, [
        { id: 'att-1', kind: 'file', title: 'att-1.txt', uri: `${MANAGED}att-1.txt`, localStatus: 'available', createdAt: at, updatedAt: at },
      ]);
      server.remove('data.json.enc');

      expect(String((await device.syncNow()).error)).toContain('Enter the sync passphrase to continue');
      expect(await device.encryption.provideSyncEncryptionPassphrase('any passphrase')).toBe('no-encrypted-remote');
      expect(await device.status()).toMatchObject({ state: 'remote-plaintext' });
      expect(String((await device.syncNow()).error)).toContain('Choose an option in the Encryption card');
      expect(server.attachmentKinds()).toEqual([]);

      await (answer === 'encrypt this location' ? device.encryption.enableSyncEncryption('new passphrase') : device.encryption.disableSyncEncryption());
      const result = await device.syncNow();
      await device.syncNow();

      expect(result, String(result.error)).toMatchObject({ success: true });
      expect(server.attachmentKinds()).toEqual([kind]);
    },
  );

  it('continues after another device changed the passphrase', async () => {
    const { server, device } = await lockByReplacedLibrary();

    expect(await device.encryption.provideSyncEncryptionPassphrase(PASSPHRASE)).toBe('wrong-passphrase');
    expect(await device.encryption.provideSyncEncryptionPassphrase(OTHER_PASSPHRASE)).toBe('ok');
    const result = await device.syncNow();

    expect(result, String(result.error)).toMatchObject({ success: true });
    expect(device.titles()).toEqual(['already synced', 'from the other device', TASK_TITLE]);
    expect(server.readableUploads()).toEqual([]);
  });

  it('asks when another device turned encryption off, also when this device was locked before', async () => {
    for (const { server, device } of [await openEncryptingDevice(), await lockByReplacedLibrary()]) {
      server.remove('data.json.enc');
      server.put('data.json', new TextEncoder().encode(JSON.stringify(library('now readable'))));
      if ((await device.status()).state !== 'enabled') await device.encryption.provideSyncEncryptionPassphrase('any passphrase');

      expect(await device.syncNow()).toMatchObject({ success: false });

      expect(await device.status()).toMatchObject({ state: 'remote-plaintext' });
      expect(server.readableUploads()).toEqual([]);
    }
  });

  it('keeps encrypting at another location while the first one is locked', async () => {
    const { server, device } = await lockByReplacedLibrary();
    server.files.clear();
    device.values.set(WEBDAV_USERNAME_KEY, 'someone');
    const moved = await openDevice(server, device);

    const result = await moved.syncNow();

    expect(result, String(result.error)).toMatchObject({ success: true });
    expect(server.readableUploads()).toEqual([]);
    expect([...server.files.keys()]).toContain('data.json.enc');
  });

  it('uploads nothing readable at another location after a lock by an earlier version, until the user turns encryption off', async () => {
    const { server, device } = await lockByReplacedLibrary();
    lockAsEarlierVersionDid(device);
    server.files.clear();
    device.values.set(WEBDAV_USERNAME_KEY, 'someone');
    const moved = await openDevice(server, device);

    expect(await moved.syncNow()).toMatchObject({ success: false });
    expect(server.readableUploads()).toEqual([]);

    await moved.encryption.disableSyncEncryption();
    const result = await moved.syncNow();
    expect(result, String(result.error)).toMatchObject({ success: true });
    expect(server.readableUploads()).toEqual(['data.json']);
  });

  it('unlocks an emptied location for a device that never had a passphrase', async () => {
    const server = createWebdavServer();
    server.put('data.json.enc', await sealedBy(OTHER_PASSPHRASE, 9, library('other')));
    const device = await openDevice(server);
    expect(await device.syncNow()).toMatchObject({ success: false });
    expect(await device.status()).toMatchObject({ state: 'remote-encrypted-no-key' });

    server.remove('data.json.enc');
    expect(await device.encryption.provideSyncEncryptionPassphrase('any passphrase')).toBe('no-encrypted-remote');
    const result = await device.syncNow();

    expect(await device.status()).toMatchObject({ state: 'off' });
    expect(result, String(result.error)).toMatchObject({ success: true });
    expect(server.readableUploads()).toEqual(['data.json']);
  });
});

describe('a readable attachment on a phone that an earlier version locked', () => {
  const at = '2026-09-01T00:00:00.000Z';
  const BACKENDS = {
    File: { [SYNC_BACKEND_KEY]: 'file', [SYNC_PATH_KEY]: 'file:///sdcard/Mindwtr/data.json' },
    WebDAV: WEBDAV_VALUES,
    Dropbox: { [SYNC_BACKEND_KEY]: 'cloud', [CLOUD_PROVIDER_KEY]: 'dropbox' },
    'self-hosted': { [SYNC_BACKEND_KEY]: 'cloud', [CLOUD_PROVIDER_KEY]: 'selfhosted', [CLOUD_URL_KEY]: 'https://sync.example.com' },
  };

  const syncTwice = async (backend: keyof typeof BACKENDS, lock: 'none' | 'this location' | 'another location', library: 'missing' | 'readable') => {
    const fake = createFakeHost({
      values: BACKENDS[backend], dropboxAppKey: 'app-key',
      secrets: { [WEBDAV_PASSWORD_KEY]: 'made-up', [CLOUD_TOKEN_KEY]: 'made-up',
        ...(lock === 'none' ? {} : { [SYNC_ENCRYPTION_KEY_KEY]: Buffer.from(new Uint8Array(32).fill(1)).toString('base64') }) },
    });
    const { host } = fake;
    const readActiveScope = () => readSyncLocationScope(host.storage);
    if (lock !== 'none') {
      fake.values.set(SYNC_ENCRYPTION_STATE_KEY, JSON.stringify({
        state: 'remote-encrypted-no-key', discoveredSalt: '09'.repeat(16), discoveredParams: { mKib: 8, t: 1, p: 1 },
        discoveredScope: lock === 'this location' ? await readActiveScope() : '["webdav","https://elsewhere.example.com","alex"]',
      }));
    }
    const secureConfig = {
      getSecureConfigValue: host.getSecureConfigValue,
      setSecureConfigValue: async (key: string, value: string) => { fake.secrets.set(key, value); },
      deleteSecureConfigValue: async (key: string) => { fake.secrets.delete(key); },
    };
    const silent = { info: () => undefined, warn: () => undefined };
    host.encryption = createSyncEncryptionStateStore({ storage: host.storage, secureConfig, readActiveScope, log: silent });
    const uri = `${MANAGED}att-1.txt`;
    let local = { ...emptyData(), tasks: [{ id: 'task-1', title: 'made-up', status: 'inbox', tags: [], contexts: [], createdAt: at, updatedAt: at,
      attachments: [{ id: 'att-1', kind: 'file', title: 'att-1.txt', uri, localStatus: 'available', createdAt: at, updatedAt: at }] }] } as AppData;
    host.localData.getData = async () => structuredClone(local);
    host.localData.saveData = async (data) => { local = structuredClone(data); };
    const documents: string[] = [];
    const attachments: string[] = [];
    let remote: AppData | null = library === 'missing' ? null : { ...emptyData(), tasks: [{ ...local.tasks[0], id: 'other', attachments: undefined }] };
    const writeDocument = (data: AppData) => { documents.push(backend); remote = structuredClone(data); };
    Object.assign(host.core!, {
      performSyncCycle, getInMemoryAppDataSnapshot: () => structuredClone(local),
      webdavGetSyncDocument: async () => ({ state: 'data', data: remote, exists: remote !== null, strongEtag: remote && '"1"' }),
      webdavPutSyncDocument: async (_url: string, data: AppData) => { writeDocument(data); return { etag: '"1"' }; },
      cloudGetJson: async () => remote,
      cloudPutJson: async (_url: string, data: AppData) => { writeDocument(data); return {}; },
      downloadDropboxAppData: async () => ({ data: remote, rev: remote && '1' }),
      uploadDropboxAppData: async (_token: string, data: AppData) => { writeDocument(data); return { rev: '1' }; },
      getDropboxAppDataMetadata: async () => ({ rev: remote && '1' }),
    });
    host.fileSync.readVersioned = async () => ({ data: remote ?? emptyData(), fingerprint: 'file:v1:absent', needsRepair: false });
    host.fileSync.write = async (_path, data) => { writeDocument(data); };

    useRealAttachmentBackends(host, uri, () => { attachments.push('File'); }, {
      webdavMakeDirectory: async () => undefined,
      webdavHeadFile: (async () => ({ exists: false, fingerprint: null, etag: null, lastModified: null, contentLength: null })) as never,
      webdavPutFileVersioned: (async () => { attachments.push('WebDAV'); }) as never,
      cloudPutFile: (async () => { attachments.push('self-hosted'); }) as never,
      getDropboxFileMetadata: async () => ({ rev: null }),
      uploadDropboxFileVersioned: async () => { attachments.push('Dropbox'); return { rev: '1' }; },
    });
    const sync = createMobileSyncService(host);
    for (let run = 0; run < 2; run += 1) {
      await sync.performMobileSync(undefined, { manual: true });
      sync.__mobileSyncTestUtils.clearFollowUpForTests();
    }
    return { attachments, documents };
  };

  describe.each(Object.keys(BACKENDS) as (keyof typeof BACKENDS)[])('on %s', (backend) => {
    describe.each(['missing', 'readable'] as const)('when the library there is %s', (library) => {
      it.each(['this location', 'another location'] as const)('is never uploaded while the lock belongs to %s', async (lock) => {
        expect(await syncTwice(backend, lock, library)).toEqual({ attachments: [], documents: backend === 'self-hosted' ? ['self-hosted'] : [] });
      });

      it('is uploaded when the phone does not encrypt', async () => {
        expect((await syncTwice(backend, 'none', library)).attachments).toEqual([backend]);
      });
    });
  });
});

describe('an attached file that cannot upload from this phone', () => {
  const at = '2026-09-01T00:00:00.000Z';
  const LIMIT = 3;
  const BIG = `${MANAGED}big.txt`;
  const SMALL = `${MANAGED}small.txt`;
  const BACKENDS = {
    File: { [SYNC_BACKEND_KEY]: 'file', [SYNC_PATH_KEY]: 'file:///sdcard/Mindwtr/data.json' },
    WebDAV: WEBDAV_VALUES,
    Dropbox: { [SYNC_BACKEND_KEY]: 'cloud', [CLOUD_PROVIDER_KEY]: 'dropbox' },
    'self-hosted': { [SYNC_BACKEND_KEY]: 'cloud', [CLOUD_PROVIDER_KEY]: 'selfhosted', [CLOUD_URL_KEY]: 'https://sync.example.com' },
  };
  const names = Object.keys(BACKENDS) as (keyof typeof BACKENDS)[];
  const row = (id: string, uri: string, patch: Partial<Attachment> = {}): Attachment => (
    { id, kind: 'file', title: `${id}.txt`, uri, localStatus: 'available', createdAt: at, updatedAt: at, ...patch });
  const task = (id: string, attachments?: Attachment[]) => (
    { id, title: id, status: 'inbox', tags: [], contexts: [], createdAt: at, updatedAt: at, attachments }) as AppData['tasks'][number];

  const createPhone = (backend: keyof typeof BACKENDS, attachments: Attachment[], core: Partial<MobileAttachmentBackendsCoreFunctions> = {}) => {
    const { host, logs, store } = createFakeHost({
      values: BACKENDS[backend], dropboxAppKey: 'app-key', secrets: { [WEBDAV_PASSWORD_KEY]: 'made-up', [CLOUD_TOKEN_KEY]: 'made-up' },
    });
    const library = {
      local: { ...emptyData(), tasks: [task('typed-here'), task('with-files', attachments)] } as AppData,
      server: { ...emptyData(), tasks: [task('typed-there')] } as AppData,
      documents: 0, uploads: 0, triedAt: [] as number[], uploadError: null as Error | null,
    };
    const countUpload = () => {
      library.triedAt.push(Date.now());
      if (library.uploadError) throw library.uploadError;
      library.uploads += 1;
    };
    host.localData.getData = async () => structuredClone(library.local);
    host.localData.saveData = async (data) => { library.local = structuredClone(data); };
    const writeDocument = (data: AppData) => { library.documents += 1; library.server = structuredClone(data); };
    const etag = () => `"${library.documents}"`;
    Object.assign(host.core!, {
      performSyncCycle, getInMemoryAppDataSnapshot: () => structuredClone(library.local),
      webdavGetSyncDocument: async () => ({ state: 'data', data: library.server, exists: true, strongEtag: etag() }),
      webdavPutSyncDocument: async (_url: string, data: AppData) => { writeDocument(data); return { etag: etag() }; },
      cloudGetJson: async () => library.server,
      cloudPutJson: async (_url: string, data: AppData) => { writeDocument(data); return {}; },
      downloadDropboxAppData: async () => ({ data: library.server, rev: etag() }),
      uploadDropboxAppData: async (_token: string, data: AppData) => { writeDocument(data); return { rev: etag() }; },
      getDropboxAppDataMetadata: async () => ({ rev: etag() }),
      webdavHeadFile: async () => ({ exists: true, fingerprint: `webdav:v1:etag=${etag()}`, etag: etag(), lastModified: null, contentLength: null }),
      cloudHeadJson: async () => ({ exists: true, fingerprint: `cloud:v1:etag=${etag()}`, etag: etag(), lastModified: null, contentLength: null }),
    });
    host.fileSync.readVersioned = async () => ({ data: library.server, fingerprint: `file:v1:${library.documents}`, needsRepair: false });
    host.fileSync.write = async (_path, data) => { writeDocument(data); };
    const upload = async () => { countUpload(); return { rev: '1' }; };
    const download = async () => new Uint8Array(LIMIT + 1).fill(9).buffer as ArrayBuffer;
    const { memory } = useRealAttachmentBackends(host, SMALL, countUpload, {
      maxFileSyncBufferedPlaintextBytes: () => LIMIT,
      webdavMakeDirectory: async () => undefined,
      webdavFileExists: async () => true, cloudAttachmentExists: async () => true,
      listDropboxFolderFiles: async () => [],
      webdavHeadFile: (async () => ({ exists: false, fingerprint: null, etag: null, lastModified: null, contentLength: null })) as never,
      webdavPutFileVersioned: upload as never, cloudPutFile: upload as never,
      getDropboxFileMetadata: async () => ({ rev: null }), uploadDropboxFileVersioned: upload,
      webdavGetFile: download, cloudGetFile: download, downloadDropboxFile: download, ...core,
    }, { maxWebdavBufferedUploadBytes: LIMIT, maxCloudBufferedUploadBytes: LIMIT, maxDropboxBufferedUploadBytes: LIMIT });
    memory.put(BIG, new Uint8Array(LIMIT + 1).fill(9));
    const service = createMobileSyncService(host);
    const sync = async (options: Parameters<typeof service.performMobileSync>[1] = {}) => {
      const result = await service.performMobileSync(undefined, { manual: true, ...options });
      service.__mobileSyncTestUtils.clearFollowUpForTests();
      return result;
    };
    const sentRows = () => library.server.tasks.find((each) => each.id === 'with-files')?.attachments ?? [];
    const kept = (id: string) => library.local.tasks.find((each) => each.id === 'with-files')!.attachments!.find((each) => each.id === id)!;
    return { service, library, memory, sync, sentRows, kept, logs, store };
  };

  beforeEach(clearAttachmentUploadGiveUps);
  afterEach(clearAttachmentUploadGiveUps);

  it.each(names)('does not stop the other changes on %s, and says that the file is too large', async (backend) => {
    const phone = createPhone(backend, [row('big', BIG), row('small', SMALL)]);

    expect(await phone.sync()).toMatchObject({ success: true });

    expect(phone.library.server.tasks.map((each) => each.id).sort()).toEqual(['typed-here', 'typed-there', 'with-files']);
    expect(phone.library.local.tasks.map((each) => each.id).sort()).toEqual(['typed-here', 'typed-there', 'with-files']);
    expect(phone.sentRows().map((each) => each.id)).toEqual(['small']);
    expect(phone.library.uploads).toBe(1);
    expect(phone.kept('big')).toEqual(row('big', BIG));
    expect(phone.memory.read(BIG)).toEqual(new Uint8Array(LIMIT + 1).fill(9));
    expect(phone.memory.calls.filter((call) => /^(readBytes|readBytesRange|copy|sha256|writeBytes|move|delete) /.test(call) && call.includes('big'))).toEqual([]);
    expect(getAttachmentUploadNoteKey(phone.kept('big'))).toBe('attachments.fileTooLarge');
    expect(getAttachmentUploadNoteKey(phone.kept('small'))).toBeNull();
    expect(getHeldUploadRetryAt()).toBeUndefined();
  });

  it.each(names)('is not tried again on %s until the file gets smaller', async (backend) => {
    const phone = createPhone(backend, [row('big', BIG)]);
    for (let round = 0; round < 3; round += 1) expect(await phone.sync()).toMatchObject({ success: true });
    expect(phone.library.uploads).toBe(0);
    expect(getHeldUploadRetryAt()).toBeUndefined();
    expect(getAttachmentUploadNoteKey(phone.kept('big'))).toBe('attachments.fileTooLarge');

    phone.memory.put(BIG, new Uint8Array(LIMIT).fill(9));
    expect(await phone.sync()).toMatchObject({ success: true });

    expect(phone.library.uploads).toBe(1);
    expect(phone.sentRows()).toMatchObject([{ id: 'big', cloudKey: expect.any(String) }]);
    expect(getAttachmentUploadNoteKey(phone.kept('big'))).toBeNull();
  });

  it.each(names)('still refuses a move to %s without the file', async (backend) => {
    const phone = createPhone(backend, [row('big', BIG)]);
    await phone.sync();
    const written = phone.library.documents;

    const moved = await phone.sync({ activationProbe: true });

    expect(moved.success).toBe(false);
    expect(phone.library.documents).toBe(written);
  });

  it.each(names)('a synced file that grew over the limit on %s keeps its place on the server', async (backend) => {
    const synced = row('big', BIG, { cloudKey: 'attachments/big.txt', fileHash: 'a'.repeat(64), contentRev: 1, contentSize: 2, contentMtimeMs: 1, size: 2 });
    const phone = createPhone(backend, [synced]);
    phone.library.server = { ...emptyData(), tasks: [task('typed-there'), task('with-files', [structuredClone(synced)])] };
    phone.memory.put('file:///sdcard/Mindwtr/attachments/big.txt', new Uint8Array(2));

    expect(await phone.sync()).toMatchObject({ success: true });

    expect(phone.library.server.tasks.map((each) => each.id).sort()).toEqual(['typed-here', 'typed-there', 'with-files']);
    expect(phone.sentRows()).toMatchObject([{ id: 'big', cloudKey: 'attachments/big.txt', fileHash: 'a'.repeat(64) }]);
    expect(phone.sentRows()[0]!.deletedAt).toBeUndefined();
    expect(phone.library.uploads).toBe(0);
    expect(phone.memory.read(BIG)).toEqual(new Uint8Array(LIMIT + 1).fill(9));
    expect(getAttachmentUploadNoteKey(phone.kept('big'))).toBe('attachments.fileTooLarge');
  });

  it.each(['WebDAV', 'Dropbox'] as const)('is not said of a large file that another device uploaded and %s downloaded here', async (backend) => {
    const fileHash = (await computeSha256Hex(new Uint8Array(LIMIT + 1).fill(9)))!;
    const onServer = row('big', '', { cloudKey: 'attachments/big.txt', fileHash, contentRev: 1, size: LIMIT + 1, localStatus: undefined });
    const phone = createPhone(backend, []);
    phone.library.local.tasks = phone.library.local.tasks.filter((each) => each.id === 'typed-here');
    phone.library.server.tasks.push(task('with-files', [onServer]));

    for (let round = 0; round < 4; round += 1) {
      expect(await phone.sync()).toMatchObject({ success: true });
      expect(getAttachmentUploadNoteKey(phone.kept('big'))).toBeNull();
    }

    expect(phone.kept('big')).toMatchObject({ localStatus: 'available', uri: expect.stringContaining('big') });
    expect(phone.memory.read(phone.kept('big').uri)).toEqual(new Uint8Array(LIMIT + 1).fill(9));
    expect(phone.sentRows()).toMatchObject([{ id: 'big', cloudKey: onServer.cloudKey, fileHash, contentRev: 1 }]);
    expect(phone.library.uploads).toBe(0);
  });

  it.each(names)('is not said of a synced copy on %s whose size and time were never written down', async (backend) => {
    const synced = row('big', BIG, { cloudKey: 'attachments/big.txt', fileHash: 'a'.repeat(64), contentRev: 1 });
    const phone = createPhone(backend, [synced]);
    phone.library.server.tasks.push(task('with-files', [synced]));
    phone.memory.put('file:///sdcard/Mindwtr/attachments/big.txt', new Uint8Array(LIMIT + 1).fill(9));

    for (let round = 0; round < 2; round += 1) {
      const result = await phone.sync();
      expect(result).toMatchObject({ success: true });
      expect(result.fileAttachmentUploadBlocked).toBeUndefined();
      expect(getAttachmentUploadNoteKey(phone.kept('big'))).toBeNull();
    }

    expect(phone.library.server.tasks.map((each) => each.id).sort()).toEqual(['typed-here', 'typed-there', 'with-files']);
    expect(phone.sentRows()).toMatchObject([{ id: 'big', cloudKey: synced.cloudKey, fileHash: synced.fileHash }]);
  });

  it.each(names.flatMap((backend) => (['new', 'changed', 'too large'] as const).map((kind) => [backend, kind] as const)))(
    'shows no sync conflict on %s while a %s file waits, nor after its upload', async (backend, kind) => {
      const uri = kind === 'too large' ? BIG : SMALL;
      const phone = createPhone(backend, [row('waits', uri)]);
      let edits = 0;
      const syncAfterAnEdit = async () => {
        edits += 1;
        phone.library.local.tasks[0] = {
          ...phone.library.local.tasks[0]!, title: `edit ${edits}`, rev: edits, revBy: 'phone', updatedAt: new Date(Date.now() + edits).toISOString(),
        };
        const { success, stats } = await phone.sync();
        const sent = phone.library.server.tasks.find((each) => each.id === 'typed-here')?.title === `edit ${edits}`;
        return { success, sent, conflicts: stats?.tasks.conflicts, status: phone.library.local.settings.lastSyncStatus };
      };
      const clean = { success: true, sent: true, conflicts: 0, status: 'success' };
      if (kind === 'changed') {
        expect(await syncAfterAnEdit()).toEqual(clean);
        const edited = new Uint8Array([4, 4]);
        phone.memory.put(uri, edited);
        Object.assign(phone.kept('waits'), { contentRev: 1, pendingContentUpload: true, fileHash: await computeSha256Hex(edited) });
      }
      const uploadsBefore = phone.library.uploads;
      phone.library.uploadError = Object.assign(new Error('server busy'), { status: 503 });

      for (let run = 0; run < 4; run += 1) expect(await syncAfterAnEdit()).toEqual(clean);
      expect(getAttachmentUploadNoteKey(phone.kept('waits'))).toBe(kind === 'too large' ? 'attachments.fileTooLarge' : 'attachments.notUploadedYet');
      expect(phone.library.uploads).toBe(uploadsBefore);

      phone.library.uploadError = null;
      if (kind === 'too large') phone.memory.put(uri, new Uint8Array([4, 4]));
      for (let run = 0; run < 2; run += 1) expect(await syncAfterAnEdit()).toEqual(clean);
      expect(phone.library.uploads).toBeGreaterThan(uploadsBefore);
      expect(phone.sentRows()).toMatchObject([{ id: 'waits', cloudKey: expect.any(String) }]);
      expect(getAttachmentUploadNoteKey(phone.kept('waits'))).toBeNull();
    },
  );

  const waysToAnUnknownRow: Record<string, (phone: ReturnType<typeof createPhone>) => string> = {
    'the next repeat of a task with a waiting changed file': (phone) => {
      const done = phone.library.local.tasks[1]!;
      const next = createNextRecurringTask({ ...done, recurrence: 'daily', dueDate: '2026-12-01' }, '2026-12-01T12:00:00.000Z', 'next')!;
      phone.library.local.tasks.push(next);
      return next.id;
    },
    'a restored task that was deleted for good': (phone) => {
      phone.library.server.tasks = phone.library.server.tasks.filter((each) => each.id !== 'with-files');
      return 'with-files';
    },
    'a file that went up before the library was written, and changed since': (phone) => {
      phone.library.server.tasks.find((each) => each.id === 'with-files')!.attachments = [];
      return 'with-files';
    },
  };

  it.each(names.flatMap((backend) => Object.keys(waysToAnUnknownRow).map((way) => [backend, way] as const)))(
    'syncs every other change on %s while the server does not know the row of %s, and sends the file later', async (backend, way) => {
      const phone = createPhone(backend, [row('waits', SMALL)]);
      expect(await phone.sync()).toMatchObject({ success: true });
      const edited = new Uint8Array([4, 4]);
      const editedHash = await computeSha256Hex(edited);
      phone.memory.put(SMALL, edited);
      Object.assign(phone.kept('waits'), { contentRev: 1, pendingContentUpload: true, fileHash: editedHash });
      phone.library.uploadError = Object.assign(new Error('server busy'), { status: 503 });
      const ownerId = waysToAnUnknownRow[way]!(phone);
      const fileHere = () => phone.library.local.tasks.find((each) => each.id === ownerId)!.attachments![0]!;
      const fileThere = () => phone.library.server.tasks.find((each) => each.id === ownerId)?.attachments ?? [];

      for (let run = 1; run <= 4; run += 1) {
        phone.library.local.tasks[0] = {
          ...phone.library.local.tasks[0]!, title: `edit ${run}`, rev: run, revBy: 'phone', updatedAt: new Date(Date.now() + run).toISOString(),
        };
        expect(await phone.sync()).toMatchObject({ success: true, stats: { tasks: { conflicts: 0 } } });
        expect(phone.library.server.tasks.find((each) => each.id === 'typed-here')?.title).toBe(`edit ${run}`);
        expect(fileThere()).toEqual([]);
        expect(fileHere()).toMatchObject({ uri: SMALL, pendingContentUpload: true, fileHash: editedHash });
        expect(getAttachmentUploadNoteKey(fileHere())).toBe('attachments.notUploadedYet');
      }

      phone.library.uploadError = null;
      expect(await phone.sync()).toMatchObject({ success: true });
      expect(fileThere()).toMatchObject([{ id: fileHere().id, cloudKey: expect.any(String), fileHash: editedHash }]);
      expect(phone.memory.read(SMALL)).toEqual(edited);
      expect(getAttachmentUploadNoteKey(fileHere())).toBeNull();
    },
  );

  describe('a file that the server cannot take for hours', () => {
    beforeEach(() => { vi.useFakeTimers({ now: Date.parse('2026-12-01T08:00:00.000Z'), toFake: ['Date', 'setTimeout', 'clearTimeout'] }); });
    afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

    const createApp = (backend: keyof typeof BACKENDS, core?: Partial<MobileAttachmentBackendsCoreFunctions>) => {
      const phone = createPhone(backend, [row('small', SMALL)], core);
      phone.library.uploadError = Object.assign(new Error('server busy'), { status: 503 });
      let running = 0;
      const performSync = async (options?: Parameters<typeof phone.sync>[0]) => {
        running += 1;
        try { return await phone.service.performMobileSync(undefined, options); } finally { running -= 1; }
      };
      const wait = async (minutes: number) => {
        for (const until = Date.now() + minutes * 60_000; Date.now() < until;) {
          await vi.advanceTimersByTimeAsync(running > 0 ? 1 : 10_000);
          await new Promise((resolve) => { setImmediate(resolve); });
        }
      };
      const openApp = () => {
        const triggers = createMobileSyncTriggers({
          initialAppState: 'active', performSync: () => performSync(), abortSync: () => undefined, flushPendingSave: async () => undefined,
          reconcileBackgroundSync: () => undefined, readStoredBackend: async () => BACKENDS[backend][SYNC_BACKEND_KEY], resolveSupportedBackend: (raw) => raw ?? 'off',
          getSyncChangeFingerprint: () => JSON.stringify(phone.library.local.tasks.map((each) => each.title)),
          isLikelyOfflineSyncError: () => false, classifySyncFailure: () => 'unknown', reportError: (error) => { throw error; },
          logWarn: () => undefined, showSyncIssue: () => undefined,
        });
        triggers.start();
        return triggers;
      };
      return { ...phone, openApp, performSync, wait, triggers: openApp() };
    };
    const minutesBetweenTries = (triedAt: number[]) => (
      triedAt.slice(1).map((at, index) => Math.floor((at - triedAt[index]!) / 60_000)).filter((minutes) => minutes > 0));
    const failUntilTheAppStopsTrying = async (app: ReturnType<typeof createApp>) => {
      app.triggers.requestSync(0);
      await app.wait(3 * 60);
      expect(minutesBetweenTries(app.library.triedAt)).toEqual([1, 2, 4, 8, 10, 10]);
      expect(getAttachmentUploadNoteKey(app.kept('small'))).toBe('attachments.notUploadedYet');
      expect(app.sentRows()).toEqual([]);
      app.library.uploadError = null;
      await app.wait(60);
      expect(app.library.uploads).toBe(0);
    };
    const expectUploaded = (app: ReturnType<typeof createApp>) => {
      expect(app.library.uploads).toBe(1);
      expect(app.sentRows()).toMatchObject([{ id: 'small', cloudKey: expect.any(String) }]);
      expect(getAttachmentUploadNoteKey(app.kept('small'))).toBeNull();
    };
    const normalSyncs: Record<string, (app: ReturnType<typeof createApp>) => void> = {
      'a change': (app) => {
        app.library.local.tasks[0]!.title = 'edited';
        app.triggers.handleStoreChange({ lastDataChangeAt: 2 }, { lastDataChangeAt: 1 });
      },
      'an app start': (app) => {
        app.triggers.dispose();
        clearAttachmentUploadGiveUps();
        app.openApp().requestSync();
      },
      'a manual sync': (app) => { void app.performSync({ manual: true }); },
    };

    it.each(names.flatMap((backend) => Object.keys(normalSyncs).map((name) => [backend, name] as const)))(
      'is tried six times by itself on %s, and goes up at the next normal sync: %s', async (backend, name) => {
        const app = createApp(backend);
        await failUntilTheAppStopsTrying(app);

        normalSyncs[name]!(app);
        await app.wait(1);

        expectUploaded(app);
      });

    it('sends each of ten changes, one per minute, before the next one while the WebDAV server refuses the file', async () => {
      vi.spyOn(Math, 'random').mockReturnValue(0.5);
      const app = createApp('WebDAV', { withRetry });
      const delays: number[] = [];
      app.triggers.requestSync(0);
      for (let edit = 1; edit <= 10; edit += 1) {
        const title = `edit ${edit}`;
        const editedAt = Date.now();
        app.library.local.tasks[0] = { ...app.library.local.tasks[0]!, title, rev: edit, revBy: 'phone', updatedAt: new Date(editedAt).toISOString() };
        app.store.lastDataChangeAt += 1;
        app.triggers.handleStoreChange({ lastDataChangeAt: app.store.lastDataChangeAt }, { lastDataChangeAt: app.store.lastDataChangeAt - 1 });
        while (Date.now() < editedAt + 60_000) {
          await app.wait(1 / 60);
          if (delays.length < edit && app.library.server.tasks.some((each) => each.title === title)) delays.push(Math.round((Date.now() - editedAt) / 1000));
        }
      }
      expect(delays).toHaveLength(10);
      expect(app.library.triedAt.length).toBeLessThanOrEqual(20);
    });

    it.each(names)('goes up on %s when the app comes to the front', async (backend) => {
      const app = createApp(backend);
      app.triggers.requestSync(0);
      await app.wait(3 * 60);
      app.triggers.handleAppStateChange('background');
      await app.wait(60);
      app.library.uploadError = null;
      expect(app.library.uploads).toBe(0);

      app.triggers.handleAppStateChange('active');
      await app.wait(1);

      expectUploaded(app);
    });

    it.each(names)('is tried at every periodic sync on %s, and goes up at the first one that the server accepts', async (backend) => {
      const app = createApp(backend);
      const controller = createAutoSyncController({
        performSync: () => app.performSync(), flushPendingSave: async () => undefined, isRuntimeActive: () => true,
        reportError: (_label, error) => { throw error; }, periodicSyncIntervalMs: 15 * 60_000,
      });
      controller.scheduleInitialSync();
      await app.wait(3 * 60);
      expect(app.library.triedAt.filter((at) => at > Date.now() - 60 * 60_000).length).toBeGreaterThanOrEqual(3);
      app.library.uploadError = null;

      await app.wait(16);
      controller.dispose();

      expectUploaded(app);
    });
  });

  it.each(names)('new content that waits and grew over the limit on %s leaves the copy on the server alone', async (backend) => {
    const onServer = row('big', BIG, { cloudKey: 'attachments/big.txt', fileHash: 'a'.repeat(64), contentRev: 1, size: 2 });
    const phone = createPhone(backend, [{ ...onServer, fileHash: 'b'.repeat(64), contentRev: 2, contentSize: 3, contentMtimeMs: 1, pendingContentUpload: true }]);
    phone.library.server = { ...emptyData(), tasks: [task('typed-there'), task('with-files', [onServer])] };

    for (let round = 0; round < 3; round += 1) expect(await phone.sync()).toMatchObject({ success: true });

    expect(phone.library.server.tasks.map((each) => each.id).sort()).toEqual(['typed-here', 'typed-there', 'with-files']);
    expect(phone.sentRows()).toMatchObject([{ id: 'big', cloudKey: onServer.cloudKey, fileHash: onServer.fileHash, contentRev: 1 }]);
    expect(phone.sentRows()[0]!.deletedAt).toBeUndefined();
    expect(phone.kept('big')).toMatchObject({ uri: BIG, fileHash: 'b'.repeat(64), pendingContentUpload: true });
    expect(phone.library.uploads).toBe(0);
    expect(getAttachmentUploadNoteKey(phone.kept('big'))).toBe('attachments.fileTooLarge');
    expect(getHeldUploadRetryAt()).toBeUndefined();
  });
});

describe('a restored attachment whose file is not on the phone', () => {
  const at = '2026-09-01T00:00:00.000Z';
  const later = '2026-09-02T00:00:00.000Z';
  const BACKENDS = {
    File: { [SYNC_BACKEND_KEY]: 'file', [SYNC_PATH_KEY]: 'file:///sdcard/Mindwtr/data.json' },
    WebDAV: WEBDAV_VALUES,
    Dropbox: { [SYNC_BACKEND_KEY]: 'cloud', [CLOUD_PROVIDER_KEY]: 'dropbox' },
    'self-hosted': { [SYNC_BACKEND_KEY]: 'cloud', [CLOUD_PROVIDER_KEY]: 'selfhosted', [CLOUD_URL_KEY]: 'https://sync.example.com' },
    iCloud: { [SYNC_BACKEND_KEY]: 'cloudkit' },
  };

  it.each((Object.keys(BACKENDS) as (keyof typeof BACKENDS)[]).flatMap((backend) => ([
    ['managed', `${MANAGED}att-1.txt`, false], ['old installation', 'file:///old-container/attachments/att-1.txt', false],
    ['computer', 'C:\\Users\\Bob\\attachments\\att-1.txt', false], ['computer, but with a copy here,', 'C:\\Users\\Bob\\attachments\\att-1.txt', true],
  ] as const).map(([path, uri, hasCopy]) => ({ backend, path, uri, hasCopy }))))('does not stop the sync: $backend, $path path', async ({ backend, uri, hasCopy }) => {
    const { host, logs, syncErrors } = createFakeHost({
      values: { ...BACKENDS[backend] }, dropboxAppKey: 'app-key',
      secrets: { [WEBDAV_PASSWORD_KEY]: 'made-up', [CLOUD_TOKEN_KEY]: 'made-up' },
    });
    const attached: Attachment = {
      id: 'att-1', kind: 'file', title: 'att-1.txt', uri, localStatus: 'available', createdAt: at, updatedAt: at, contentRev: 1,
      cloudKey: backend === 'iCloud' ? 'cloudkit:att-1' : 'attachments/att-1.txt', fileHash: 'a'.repeat(64),
    };
    const library = (title: string, rev: number, updatedAt: string, attachment: Attachment) => ({ ...emptyData(), tasks: [{
      id: 'task-1', title, status: 'inbox', tags: [], contexts: [], createdAt: at, updatedAt, rev, revBy: `device-${rev}`, attachments: [attachment],
    }] }) as AppData;
    const serverHash = (hasCopy ? 'a' : 'b').repeat(64);
    let local = library('typed after the restore', 2, later, { ...attached, contentRev: 2, updatedAt: later, contentMtimeMs: 1, contentSize: 3, pendingContentUpload: true });
    let remote = library('before', 1, at, { ...attached, uri: '', localStatus: undefined, fileHash: serverHash });
    const writeDocument = (data: AppData) => { remote = structuredClone(data); };
    host.localData.getData = async () => structuredClone(local);
    host.localData.saveData = async (data) => { local = structuredClone(data); };
    Object.assign(host.core!, {
      performSyncCycle, getInMemoryAppDataSnapshot: () => structuredClone(local),
      webdavGetSyncDocument: async () => ({ state: 'data', data: remote, exists: true, strongEtag: '"1"' }),
      webdavPutSyncDocument: async (_url: string, data: AppData) => { writeDocument(data); return { etag: '"1"' }; },
      cloudGetJson: async () => remote,
      cloudPutJson: async (_url: string, data: AppData) => { writeDocument(data); return {}; },
      downloadDropboxAppData: async () => ({ data: remote, rev: '1' }),
      uploadDropboxAppData: async (_token: string, data: AppData) => { writeDocument(data); return { rev: '1' }; },
      getDropboxAppDataMetadata: async () => ({ rev: '1' }),
    });
    host.fileSync.readVersioned = async () => ({ data: remote, fingerprint: 'file:v1:absent', needsRepair: false });
    host.fileSync.write = async (_path, data) => { writeDocument(data); };
    const absent = async () => { throw Object.assign(new Error('HTTP 404'), { status: 404 }); };
    const { memory, files, common } = useRealAttachmentBackends(host, `${MANAGED}${hasCopy ? 'att-1' : 'other'}.txt`, () => undefined, {
      webdavGetFile: absent, cloudGetFile: absent, downloadDropboxFile: absent, getDropboxFileMetadata: async () => ({ rev: null }),
    });
    const getInfo = memory.fs.getInfo;
    memory.fs.getInfo = async (path) => {
      if (path.startsWith('file:///old-container/')) throw new Error('invalidRequest');
      return getInfo(path);
    };
    const syncCloudKitAttachments = createMobileCloudKitAttachmentSync({ files, common, cloudKit: { fetchAttachmentAsset: absent, isAttachmentNotFoundError: () => true } as never });
    host.cloudKit = {
      isAvailable: () => true, ensureReady: async () => undefined, read: async () => structuredClone(remote),
      write: async (data) => { writeDocument(data); }, commitReadPosition: async () => undefined, syncAttachments: syncCloudKitAttachments,
    };

    const result = await createMobileSyncService(host).performMobileSync(undefined, { manual: true });

    expect(result, syncErrors.join()).toMatchObject({ success: true });
    expect(remote.tasks[0]).toMatchObject({
      title: 'typed after the restore', attachments: [{ id: 'att-1', cloudKey: attached.cloudKey, contentRev: 1, fileHash: serverHash }],
    });
    expect(remote.tasks[0].attachments![0].deletedAt).toBeUndefined();
    expect(logs).toContainEqual(expect.objectContaining({
      message: hasCopy ? 'Attachment uploads that the server already has left out' : 'Attachment uploads without a file on this device dropped',
      extra: expect.objectContaining({ releaseCheck: hasCopy ? 'v1.4.2/upload-already-on-server' : 'v1.4.2/lost-upload-dropped', count: '1' }),
    }));
  });
});
