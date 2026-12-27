import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { holdRestoreUndoAttachments, resetRestoreUndoAttachmentHold, type AppData } from '@mindwtr/core';

import {
    cleanupAttachmentTempFiles,
    cleanupOrphanedAttachments,
    deleteAttachmentFile,
    type AttachmentCleanupDeps,
} from './sync-attachment-cleanup';

const fsMocks = vi.hoisted(() => ({
    exists: vi.fn(),
    readDir: vi.fn(),
    remove: vi.fn(),
    stat: vi.fn(),
}));
const invokeNative = vi.hoisted(() => vi.fn());
const appLog = vi.hoisted(() => ({ logInfo: vi.fn(), logWarn: vi.fn() }));

const cloudKitMocks = vi.hoisted(() => ({
    deleteCloudKitAttachmentAssets: vi.fn(),
    isCloudKitAvailable: vi.fn(() => true),
}));

const coreMocks = vi.hoisted(() => ({
    webdavDeleteFile: vi.fn(),
    webdavDeleteFileVersioned: vi.fn(),
    webdavHeadFile: vi.fn(),
}));

vi.mock('@mindwtr/core', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@mindwtr/core')>()),
    webdavDeleteFile: coreMocks.webdavDeleteFile,
    webdavDeleteFileVersioned: coreMocks.webdavDeleteFileVersioned,
    webdavHeadFile: coreMocks.webdavHeadFile,
}));

vi.mock('@tauri-apps/plugin-fs', () => fsMocks);
vi.mock('./tauri-invoke', () => ({ invokeNative }));
vi.mock('./app-log', () => appLog);
vi.mock('./cloudkit-sync', () => cloudKitMocks);
vi.mock('./managed-paths', () => ({
    getManagedDataDir: async () => '/new-profile',
    getManagedPath: async (...segments: string[]) => ['/new-profile', ...segments].join('/'),
}));

const buildData = (): AppData => ({
    tasks: [],
    projects: [],
    sections: [],
    areas: [],
    people: [],
    settings: {
        attachments: {
            pendingRemoteDeletes: [{
                cloudKey: 'attachments/orphan.pdf',
                title: 'orphan.pdf',
            }],
        },
    },
});

const buildDeps = (): AttachmentCleanupDeps => ({
    getCloudConfig: vi.fn(async () => ({ url: '', token: '' })),
    getCloudProvider: vi.fn(async () => 'selfhosted' as const),
    getDropboxAccessToken: vi.fn(async () => ''),
    getDropboxAppKey: vi.fn(async () => ''),
    getTauriFetch: vi.fn(async () => undefined),
    getWebDavConfig: vi.fn(async () => ({ url: '', username: '' })),
    isTauriRuntimeEnv: vi.fn(() => true),
    logSyncInfo: vi.fn(),
    logSyncWarning: vi.fn(),
    resolveWebdavPassword: vi.fn(async () => ''),
});

describe('desktop attachment cleanup freshness', () => {
    afterEach(() => vi.useRealTimers());

    beforeEach(() => {
        vi.clearAllMocks();
        fsMocks.exists.mockResolvedValue(true);
        fsMocks.readDir.mockResolvedValue([]);
    });

    it('treats a missing attachments folder as empty without a warning', async () => {
        const deps = buildDeps();
        fsMocks.exists.mockResolvedValue(false);
        fsMocks.readDir.mockRejectedValue(new Error('No such file or directory (os error 2)'));

        await cleanupAttachmentTempFiles(deps);

        expect(fsMocks.readDir).not.toHaveBeenCalled();
        expect(deps.logSyncWarning).not.toHaveBeenCalled();
    });

    it('removes only app-owned scratch files and preserves live temp-extension attachments', async () => {
        const deps = buildDeps();
        fsMocks.readDir.mockResolvedValue([
            { isFile: true, name: '4b28a96e-1220-45ce-8a28-641a5b18d936.tmp' },
            { isFile: true, name: '5488a0f7-0c25-41a9-85db-85d33ef23c81.partial' },
            { isFile: true, name: '.mindwtr-attachment-write-m7v0x9k2-012345abcdef.tmp' },
            { isFile: true, name: '.mindwtr-attachment-write-invalid.tmp' },
        ]);

        await cleanupAttachmentTempFiles(deps);

        expect(fsMocks.remove).toHaveBeenCalledTimes(1);
        expect(fsMocks.remove).toHaveBeenCalledWith(
            '/new-profile/attachments/.mindwtr-attachment-write-m7v0x9k2-012345abcdef.tmp',
        );
    });

    it('keeps fresh in-flight attachment write temp files under one hour old', async () => {
        const deps = buildDeps();
        const freshStamp = (Date.now() - 5 * 60 * 1000).toString(36);
        const freshName = `.mindwtr-attachment-write-${freshStamp}-012345abcdef.tmp`;
        const touchedStaleName = '.mindwtr-attachment-write-m7v0x9k2-abcdef012345.tmp';
        const staleName = '.mindwtr-attachment-write-m7v0x9k2-012345abcdef.tmp';
        fsMocks.readDir.mockResolvedValue([
            { isFile: true, name: freshName },
            { isFile: true, name: touchedStaleName },
            { isFile: true, name: staleName },
        ]);
        fsMocks.stat.mockImplementation(async (path: string) => ({
            size: 128,
            mtime: new Date(path.endsWith(staleName) ? Date.now() - 2 * 60 * 60 * 1000 : Date.now() - 5 * 60 * 1000),
        }));

        await cleanupAttachmentTempFiles(deps);

        expect(fsMocks.remove).toHaveBeenCalledTimes(1);
        expect(fsMocks.remove).toHaveBeenCalledWith(`/new-profile/attachments/${staleName}`);
    });

    it('removes stale stranded scratch files by exact name, age and ownership only', async () => {
        const deps = buildDeps();
        const old = Date.now() - 3 * 24 * 60 * 60 * 1000;
        const fresh = Date.now() - 60 * 1000;
        const staleNames = [
            `4b28a96e-1220-45ce-8a28-641a5b18d936.png.tmp-${old}-a1b2c3`,
            `.download-${old}-0123456789ab`,
            `mindwtr-download-${old}-0123456789ab`,
        ];
        const keptNames = [
            `.download-${fresh}-0123456789ab`,
            `.download-${old}-fedcba987654`,
            `referenced.png.tmp-${old}-a1b2c3`,
            'report.tmp-notes.pdf',
            '.download-notes.txt',
            `holiday.tmp-${old}-a1b2c3.pdf`,
            `.download-${old}-0123456789abc`,
            `download-${old}-0123456789ab`,
        ];
        fsMocks.readDir.mockResolvedValue([...staleNames, ...keptNames].map((name) => ({ isFile: true, name })));
        fsMocks.stat.mockImplementation(async (path: string) => ({
            size: 1000,
            mtime: new Date(path.includes('fedcba987654') ? fresh : old),
        }));
        const data: AppData = {
            ...buildData(),
            tasks: [{
                id: 'task-1',
                title: 'Task',
                status: 'inbox',
                tags: [],
                contexts: [],
                createdAt: '2026-01-01T00:00:00.000Z',
                updatedAt: '2026-01-01T00:00:00.000Z',
                attachments: [{
                    id: 'att-1',
                    kind: 'file',
                    title: 'referenced.png',
                    uri: `/new-profile/attachments/referenced.png.tmp-${old}-a1b2c3`,
                    createdAt: '2026-01-01T00:00:00.000Z',
                    updatedAt: '2026-01-01T00:00:00.000Z',
                }],
            }],
        };

        await cleanupAttachmentTempFiles(deps, data);

        expect(fsMocks.remove.mock.calls.map(([path]) => path).sort()).toEqual(
            staleNames.map((name) => `/new-profile/attachments/${name}`).sort(),
        );
        expect(appLog.logInfo).toHaveBeenCalledTimes(1);
        const [message, context] = appLog.logInfo.mock.calls[0]!;
        expect(context).toEqual({
            scope: 'attachment',
            force: true,
            extra: { releaseCheck: 'v1.4.0/attachment-temp-sweep', removed: '3', bytes: '3000' },
        });
        expect(JSON.stringify([message, context])).not.toMatch(/download-|\.tmp-|4b28a96e/);
    });

    it('keeps stranded scratch files when the sweep has no library to check ownership against', async () => {
        const deps = buildDeps();
        fsMocks.readDir.mockResolvedValue([
            { isFile: true, name: `.download-${Date.now() - 3 * 24 * 60 * 60 * 1000}-0123456789ab` },
        ]);
        fsMocks.stat.mockResolvedValue({ size: 10, mtime: new Date(0) });

        await cleanupAttachmentTempFiles(deps);

        expect(fsMocks.remove).not.toHaveBeenCalled();
        expect(appLog.logInfo).not.toHaveBeenCalled();
    });

    it('clears File Sync cleanup bookkeeping without deleting shared-folder bytes', async () => {
        const deps = buildDeps();
        const cleaned = await cleanupOrphanedAttachments(
            buildData(),
            'file',
            deps,
            { ensureLocalSnapshotFresh: vi.fn() },
        );

        expect(fsMocks.remove).not.toHaveBeenCalled();
        expect(cleaned.appData.settings.attachments?.pendingRemoteDeletes).toBeUndefined();
    });

    it('deletes a remote orphan without a version on a server that provides no strong ETag', async () => {


        const appData: AppData = {
            ...buildData(),
            settings: { attachments: { pendingRemoteDeletes: [{
                cloudKey: 'attachments/orphan-1.png',
                title: 'orphan-1.png',
                attempts: 3,
                lastErrorAt: '2026-09-02T00:00:00.000Z',
            }] } },
        };
        const deps = buildDeps();
        vi.mocked(deps.getWebDavConfig).mockResolvedValue({
            url: 'https://dav.example.com/mindwtr/',
            username: 'alice',
        });
        fsMocks.readDir.mockResolvedValue([]);
        coreMocks.webdavHeadFile.mockResolvedValue({ exists: true, etag: undefined });
        coreMocks.webdavDeleteFile.mockResolvedValue(undefined);

        const result = await cleanupOrphanedAttachments(
            appData,
            'webdav',
            deps,
            { ensureLocalSnapshotFresh: vi.fn() },
        );

        expect(coreMocks.webdavDeleteFileVersioned).not.toHaveBeenCalled();
        expect(coreMocks.webdavDeleteFile).toHaveBeenCalledTimes(1);
        expect(coreMocks.webdavDeleteFile.mock.calls[0]?.[0]).toBe('https://dav.example.com/mindwtr/attachments/orphan-1.png');
        expect(result.appData.settings.attachments?.pendingRemoteDeletes).toBeUndefined();
        expect(deps.logSyncWarning).not.toHaveBeenCalled();
    });

    it('reports a cleared cloud key on a deleted attachment, so the sync does not record that copy as matching the remote', async () => {
        const deletedAt = '2026-09-01T00:00:00.000Z';
        const appData: AppData = {
            ...buildData(),
            tasks: [{
                id: 'task-1', title: 'Task', status: 'inbox', tags: [], contexts: [],
                createdAt: deletedAt, updatedAt: deletedAt,
                attachments: [{
                    id: 'attachment-1', kind: 'file', title: 'gone.pdf', uri: '/new-profile/attachments/attachment-1.pdf',
                    cloudKey: 'attachments/attachment-1.pdf', createdAt: deletedAt, updatedAt: deletedAt, deletedAt,
                }],
            }],
            settings: {},
        };
        const deps = buildDeps();
        vi.mocked(deps.getWebDavConfig).mockResolvedValue({ url: 'https://dav.example.com/mindwtr/', username: 'alice' });
        coreMocks.webdavHeadFile.mockResolvedValue({ exists: true, etag: '"v1"' });
        coreMocks.webdavDeleteFileVersioned.mockResolvedValue(undefined);
        invokeNative.mockResolvedValue(true);

        const result = await cleanupOrphanedAttachments(appData, 'webdav', deps, { ensureLocalSnapshotFresh: vi.fn() });

        expect(coreMocks.webdavDeleteFileVersioned).toHaveBeenCalledTimes(1);
        expect(result.appData.tasks[0]?.attachments?.[0]?.cloudKey).toBeUndefined();
        expect(result.shouldInvalidateFastSyncState).toBe(true);
    });

    describe('iCloud files', () => {
        const at = '2026-10-30T12:00:00.000Z';
        const file = () => ({
            id: 'attachment-1', kind: 'file' as const, title: 'kept.pdf', uri: '', cloudKey: 'cloudkit:attachment-1', createdAt: at, updatedAt: at,
        });
        const task = (patch: Partial<AppData['tasks'][number]> = {}): AppData['tasks'][number] => ({
            id: 'task-1', title: 'Task', status: 'next', tags: [], contexts: [], createdAt: at, updatedAt: at, attachments: [file()], ...patch,
        });
        const pendingDelete = (patch: Partial<AppData> = {}): AppData => ({
            ...buildData(),
            settings: { attachments: { pendingRemoteDeletes: [{ cloudKey: 'cloudkit:attachment-1' }] } },
            ...patch,
        });
        const cleanup = (data: AppData, deps = buildDeps()) => (
            cleanupOrphanedAttachments(data, 'cloudkit', deps, { ensureLocalSnapshotFresh: vi.fn() })
        );

        beforeEach(() => {
            fsMocks.readDir.mockResolvedValue([]);
            cloudKitMocks.isCloudKitAvailable.mockReturnValue(true);
            cloudKitMocks.deleteCloudKitAttachmentAssets.mockReset().mockResolvedValue(undefined);
        });
        afterEach(() => resetRestoreUndoAttachmentHold());

        it.each([
            ['a task that another device edited', pendingDelete({ tasks: [task()] })],
            ['a project that another device made from the task', pendingDelete({
                tasks: [task({ deletedAt: at, purgedAt: at, attachments: undefined })],
                projects: [{ id: 'project-1', title: 'Project', status: 'active', color: '#fff', order: 0, tagIds: [], createdAt: at, updatedAt: at, attachments: [file()] }],
            })],
        ])('keeps the file that %s still uses', async (_name, data) => {
            const result = await cleanup(data);

            expect(cloudKitMocks.deleteCloudKitAttachmentAssets).not.toHaveBeenCalled();
            expect(result.appData.settings.attachments?.pendingRemoteDeletes).toBeUndefined();
        });

        it('deletes an unused file once and leaves the pending delete of another backend alone', async () => {
            const data = pendingDelete({ settings: { attachments: { pendingRemoteDeletes: [
                { cloudKey: 'attachments/other-backend.pdf' }, { cloudKey: 'cloudkit:attachment-1' },
            ] } } });

            const first = await cleanup(data);
            await cleanup(first.appData);

            expect(cloudKitMocks.deleteCloudKitAttachmentAssets.mock.calls).toEqual([[['attachment-1']]]);
            expect(first.appData.settings.attachments?.pendingRemoteDeletes).toMatchObject([
                { cloudKey: 'attachments/other-backend.pdf', attempts: 0 },
            ]);
        });

        it('waits while an Undo still holds the file', async () => {
            holdRestoreUndoAttachments({ localUris: new Set(), cloudKeys: new Set(['cloudkit:attachment-1']) });
            const held = await cleanup(pendingDelete());
            expect(cloudKitMocks.deleteCloudKitAttachmentAssets).not.toHaveBeenCalled();

            resetRestoreUndoAttachmentHold();
            await cleanup(held.appData);
            expect(cloudKitMocks.deleteCloudKitAttachmentAssets).toHaveBeenCalledTimes(1);
        });

        it('keeps a failed delete, counts the attempt and tries it again', async () => {
            cloudKitMocks.deleteCloudKitAttachmentAssets.mockRejectedValueOnce(new Error('Synthetic delete failure'));
            const failed = await cleanup(pendingDelete());
            expect(failed.appData.settings.attachments?.pendingRemoteDeletes).toMatchObject([
                { cloudKey: 'cloudkit:attachment-1', attempts: 1 },
            ]);

            const retried = await cleanup(failed.appData);
            expect(cloudKitMocks.deleteCloudKitAttachmentAssets).toHaveBeenCalledTimes(2);
            expect(retried.appData.settings.attachments?.pendingRemoteDeletes).toBeUndefined();
        });

        it('keeps the pending delete when iCloud is unavailable', async () => {
            cloudKitMocks.isCloudKitAvailable.mockReturnValue(false);
            const result = await cleanup(pendingDelete());
            expect(cloudKitMocks.deleteCloudKitAttachmentAssets).not.toHaveBeenCalled();
            expect(result.appData.settings.attachments?.pendingRemoteDeletes).toMatchObject([{ cloudKey: 'cloudkit:attachment-1', attempts: 0 }]);
        });
    });

    it('names the error class and sanitized message when a remote delete fails', async () => {


        const appData: AppData = {
            ...buildData(),
            settings: { attachments: { pendingRemoteDeletes: [{
                cloudKey: 'attachments/orphan-2.png',
                title: 'orphan-2.png',
            }] } },
        };
        const deps = buildDeps();
        vi.mocked(deps.getWebDavConfig).mockResolvedValue({
            url: 'https://dav.example.com/mindwtr/',
            username: 'alice',
        });
        fsMocks.readDir.mockResolvedValue([]);
        coreMocks.webdavHeadFile.mockResolvedValue({ exists: true, etag: '"v1"' });
        const remoteError = new Error(
            'https://dav.example.com/mindwtr/attachments/orphan-2.png PRECONDITION FAILED',
        );
        remoteError.name = 'WebDavError';
        (remoteError as Error & { status?: number }).status = 409;
        coreMocks.webdavDeleteFileVersioned.mockRejectedValue(remoteError);

        await cleanupOrphanedAttachments(
            appData,
            'webdav',
            deps,
            { ensureLocalSnapshotFresh: vi.fn() },
        );

        expect(deps.logSyncWarning).toHaveBeenCalledTimes(1);
        const [message, loggedError] = vi.mocked(deps.logSyncWarning).mock.calls[0]!;
        expect(message).toBe('Failed to delete remote attachment');
        expect(loggedError).toBeInstanceOf(Error);
        const loggedMessage = (loggedError as Error).message;
        expect(loggedMessage).toContain('(409)');
        expect(loggedMessage).toContain('WebDavError');
        expect(loggedMessage).toContain('PRECONDITION FAILED');
        expect(loggedMessage).not.toContain('https://');
    });

    it('bounds remote cleanup and resumes the retained queue on the next pass', async () => {

        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-08-27T00:00:00.000Z'));
        const pendingRemoteDeletes = Array.from({ length: 26 }, (_, index) => ({
            cloudKey: `attachments/orphan-${index + 1}.pdf`,
            title: `orphan-${index + 1}.pdf`,
            attempts: 2,
            lastErrorAt: `2026-08-${String(index + 1).padStart(2, '0')}T00:00:00.000Z`,
        }));
        const appData: AppData = {
            ...buildData(),
            settings: { attachments: { pendingRemoteDeletes } },
        };
        const deps = buildDeps();
        vi.mocked(deps.getWebDavConfig).mockResolvedValue({
            url: 'https://dav.example.com/mindwtr/',
            username: 'alice',
        });
        fsMocks.readDir.mockResolvedValue([]);
        coreMocks.webdavHeadFile.mockResolvedValue({ exists: true, etag: '"v1"' });
        coreMocks.webdavDeleteFileVersioned.mockResolvedValue(undefined);

        const firstPass = await cleanupOrphanedAttachments(
            appData,
            'webdav',
            deps,
            { ensureLocalSnapshotFresh: vi.fn() },
        );

        expect(coreMocks.webdavHeadFile).toHaveBeenCalledTimes(25);
        expect(coreMocks.webdavDeleteFileVersioned).toHaveBeenCalledTimes(25);
        expect(firstPass.appData.settings.attachments?.pendingRemoteDeletes).toEqual([
            pendingRemoteDeletes[25],
        ]);
        expect(deps.logSyncInfo).toHaveBeenCalledWith(
            'Attachment cleanup batch limit reached',
            { limit: '25', total: '26' },
        );

        const secondPass = await cleanupOrphanedAttachments(
            firstPass.appData,
            'webdav',
            deps,
            { ensureLocalSnapshotFresh: vi.fn() },
        );

        expect(coreMocks.webdavHeadFile).toHaveBeenCalledTimes(26);
        expect(coreMocks.webdavDeleteFileVersioned).toHaveBeenCalledTimes(26);
        expect(secondPass.appData.settings.attachments?.pendingRemoteDeletes).toBeUndefined();
    });
});

describe('deleteAttachmentFile', () => {
    it.each([
        '\\\\host\\share\\x.pdf',
        '//host/share/x.pdf',
        'file://host/share/x.pdf',
        'file:////host/share/x.pdf',
        'file:\\\\host\\share\\x.pdf',
        '\\\\?\\UNC\\host\\share\\x.pdf',
    ])('never deletes %s, and only a removed link counts as done', async (uri) => {
        const logSyncWarning = vi.fn();
        const attachment = { id: 'x', title: 'x', uri, createdAt: '2026-01-01', updatedAt: '2026-01-01' };
        for (const mock of Object.values(fsMocks)) mock.mockClear();
        invokeNative.mockClear();

        expect(await deleteAttachmentFile({ ...attachment, kind: 'link' }, { logSyncWarning }, { ensureLocalSnapshotFresh: vi.fn() })).toBe(true);
        expect(await deleteAttachmentFile({ ...attachment, kind: 'file' }, { logSyncWarning }, { ensureLocalSnapshotFresh: vi.fn() })).toBe(false);
        for (const mock of Object.values(fsMocks)) expect(mock).not.toHaveBeenCalled();
        expect(invokeNative).not.toHaveBeenCalled();
        expect(logSyncWarning).not.toHaveBeenCalled();
    });

    beforeEach(() => {
        fsMocks.remove.mockReset();
        invokeNative.mockReset().mockResolvedValue(true);
    });

    const attachment = (uri: string) => ({
        id: 'a1',
        kind: 'file' as const,
        title: 'a1.pdf',
        uri,
        createdAt: '2026-08-16T00:00:00.000Z',
        updatedAt: '2026-08-16T00:00:00.000Z',
    });

    it('retains the tombstone and its file when the native writer detects a new durable owner', async () => {
        const deleted = { ...attachment('/new-profile/attachments/a1.pdf'), deletedAt: '2026-08-16T00:01:00.000Z', localStatus: 'available' as const };
        const appData = buildData();
        appData.tasks = [{ id: 'task', title: 'Task', status: 'next', tags: [], contexts: [],
            createdAt: deleted.createdAt, updatedAt: deleted.updatedAt, attachments: [deleted] }];
        fsMocks.remove.mockReset();
        fsMocks.exists.mockResolvedValue(true);
        fsMocks.readDir.mockResolvedValue([]);
        invokeNative.mockResolvedValueOnce(false);

        const cleaned = await cleanupOrphanedAttachments(appData, 'off', buildDeps(), { ensureLocalSnapshotFresh: vi.fn() });

        expect(fsMocks.remove).not.toHaveBeenCalled();
        expect(invokeNative).toHaveBeenCalledWith('remove_unreferenced_managed_attachment', { path: deleted.uri, attachmentId: deleted.id });
        expect(cleaned.appData.tasks[0].attachments).toEqual([deleted]);
    });

    it('removes the profile copy a relocated portable install left under a stale path', async () => {


        fsMocks.remove.mockReset();
        fsMocks.exists.mockImplementation(async (path: string) => path === '/new-profile/attachments/a1.pdf');

        await deleteAttachmentFile(
            attachment('/old-profile/attachments/a1.pdf'),
            buildDeps(),
            { ensureLocalSnapshotFresh: vi.fn() },
        );

        expect(fsMocks.remove).not.toHaveBeenCalled();
        expect(invokeNative).toHaveBeenCalledWith('remove_unreferenced_managed_attachment', {
            path: '/new-profile/attachments/a1.pdf', attachmentId: 'a1',
        });
    });

    it('never removes a pointer target outside the managed dir', async () => {
        fsMocks.remove.mockReset();
        fsMocks.exists.mockResolvedValue(true);

        await deleteAttachmentFile(
            attachment('/home/demo/Documents/spec.pdf'),
            buildDeps(),
            { ensureLocalSnapshotFresh: vi.fn() },
        );

        expect(fsMocks.remove).not.toHaveBeenCalled();
        expect(invokeNative).not.toHaveBeenCalled();
    });

    it('logs an attachment id instead of a private title or path when deletion fails', async () => {
        const privateTitle = 'Divorce settlement draft.pdf';
        const privatePath = `/new-profile/attachments/${privateTitle}`;
        const logSyncWarning = vi.fn();
        fsMocks.exists.mockResolvedValue(true);
        invokeNative.mockRejectedValueOnce(new Error(`Failed to remove ${privatePath}`));

        await deleteAttachmentFile(
            { ...attachment(privatePath), title: privateTitle },
            { logSyncWarning },
            { ensureLocalSnapshotFresh: vi.fn() },
        );

        const serialized = JSON.stringify(logSyncWarning.mock.calls);
        expect(serialized).not.toContain(privateTitle);
        expect(serialized).not.toContain(privatePath);
        expect(logSyncWarning).toHaveBeenCalledWith(
            'Failed to delete attachment file a1',
            expect.any(Error),
        );
    });

    it('treats a native absence proof as cleaned', async () => {


        fsMocks.remove.mockReset();
        fsMocks.exists.mockResolvedValue(true);
        const logSyncWarning = vi.fn();

        await expect(deleteAttachmentFile(
            attachment('/new-profile/attachments/a1.pdf'),
            { logSyncWarning },
            { ensureLocalSnapshotFresh: vi.fn() },
        )).resolves.toBe(true);

        expect(logSyncWarning).not.toHaveBeenCalled();
    });


    it('does not claim cleanup after a refused native read', async () => {
        fsMocks.exists.mockResolvedValue(true);
        const logSyncWarning = vi.fn();
        invokeNative.mockRejectedValueOnce('database is locked');

        await expect(deleteAttachmentFile(
            attachment('/new-profile/attachments/a1.pdf'),
            { logSyncWarning },
            { ensureLocalSnapshotFresh: vi.fn() },
        )).resolves.toBe(false);

        expect(logSyncWarning).toHaveBeenCalledTimes(1);
    });


    it('redacts the attachment path from a string rejection before it is logged', async () => {
        fsMocks.remove.mockReset();
        fsMocks.exists.mockResolvedValue(true);
        const logSyncWarning = vi.fn();
        invokeNative.mockRejectedValueOnce(
            'failed to remove path: /new-profile/attachments/a1.pdf with error: Access is denied. (os error 5)',
        );

        await deleteAttachmentFile(
            attachment('/new-profile/attachments/a1.pdf'),
            { logSyncWarning },
            { ensureLocalSnapshotFresh: vi.fn() },
        );

        expect(logSyncWarning).toHaveBeenCalledTimes(1);
        const logged = JSON.stringify(logSyncWarning.mock.calls.map(([message, error]) => [message, String((error as Error)?.message ?? error)]));
        expect(logged).toContain('[attachment-path]');
        expect(logged).toContain('os error 5');
        expect(logged).not.toContain('/new-profile/attachments/a1.pdf');
    });
});
