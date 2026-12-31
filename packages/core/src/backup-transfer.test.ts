import { describe, expect, it, vi } from 'vitest';

import {
    applyAttachmentPatches,
    runAttachmentTransferLifecycle,
    type AttachmentUploadSnapshot,
} from './attachment-transfer';
import {
    assertBackupSourceFileSize,
    countActiveRecords,
    createBackupFileName,
    getBackupSourceFileDiagnostic,
    MAX_BACKUP_SOURCE_BYTES,
    prepareRestoredBackupDataForSync,
    serializeBackupData,
    validateBackupJson,
} from './backup-transfer';
import { mergeAppData } from './sync';
import { toRemoteSyncDocument } from './sync-document';
import { assertNoPendingAttachmentUploads, sanitizeAppDataForRemote } from './sync-helpers';
import { SYNC_BACKUP_RESTORE_REV_BY } from './sync-revision';
import { purgeExpiredTombstones } from './sync-tombstones';
import type { AppData, Attachment, Project, Section, Task } from './types';
import { withQuickJsArgumentLimit } from './quickjs-test-utils';

const RESTORED_CONTENT_HASH = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const PRE_RESTORE_CONTENT_HASH = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

const buildAppData = (): AppData => {
    const now = '2026-03-30T12:00:00.000Z';
    return {
        tasks: [
            {
                id: 'task-1',
                title: 'Task',
                status: 'inbox',
                tags: [],
                contexts: [],
                createdAt: now,
                updatedAt: now,
            },
        ],
        projects: [
            {
                id: 'project-1',
                title: 'Project',
                status: 'active',
                color: '#94a3b8',
                order: 0,
                tagIds: [],
                createdAt: now,
                updatedAt: now,
            },
        ],
        sections: [],
        areas: [],
        people: [],
        settings: {},
    };
};

describe('backup transfer', () => {
    it('returns exact structured warning codes without removing legacy warning text', () => {
        const result = validateBackupJson(JSON.stringify({
            backupMetadata: { version: '2.0.0' },
            data: { tasks: [], projects: [], sections: [], areas: [], people: [], settings: {} },
        }), { appVersion: '1.0.0' });

        expect(result.valid).toBe(true);
        expect(result.warnings).toHaveLength(2);
        expect(result.diagnostics).toEqual([
            { code: 'backup-empty-active-records', params: {}, severity: 'warning' },
            { code: 'backup-newer-version', params: { version: '2.0.0' }, severity: 'warning' },
        ]);
    });

    it('exposes structured size diagnostics for unknown and oversized backup files', () => {
        for (const [size, code] of [
            [null, 'backup-source-size-unknown'],
            [MAX_BACKUP_SOURCE_BYTES + 1, 'backup-source-too-large'],
        ] as const) {
            let failure: unknown;
            try {
                assertBackupSourceFileSize(size);
            } catch (error) {
                failure = error;
            }
            expect(getBackupSourceFileDiagnostic(failure)).toMatchObject({ code, severity: 'error' });
        }
    });

    it('validates a serialized backup and derives metadata from the file name', () => {
        const data = buildAppData();
        const fileName = createBackupFileName(new Date('2026-03-30T12:34:56.789Z'));
        const result = validateBackupJson(serializeBackupData(data), { fileName });

        expect(result.valid).toBe(true);
        expect(result.data).toEqual(data);
        expect(result.metadata?.taskCount).toBe(1);
        expect(result.metadata?.projectCount).toBe(1);
        expect(result.metadata?.backupAt).toBe('2026-03-30T12:34:56.789Z');
        expect(result.warnings).toEqual([]);
    });

    it('round-trips task and project cancellation through data JSON', () => {
        const cancelledAt = '2026-03-30T13:00:00.000Z';
        const data = buildAppData();
        data.tasks[0] = {
            ...data.tasks[0],
            status: 'archived',
            completedAt: undefined,
            cancelledAt,
            updatedAt: cancelledAt,
        };
        data.projects[0] = {
            ...data.projects[0],
            status: 'archived',
            cancelledAt,
            updatedAt: cancelledAt,
        };

        const result = validateBackupJson(serializeBackupData(data));

        expect(result.valid).toBe(true);
        expect(result.data?.tasks[0].cancelledAt).toBe(cancelledAt);
        expect(result.data?.tasks[0]).not.toHaveProperty('completedAt');
        expect(result.data?.projects[0].cancelledAt).toBe(cancelledAt);
    });

    it('removes permanently deleted content from backup tombstones', () => {
        const purgedAt = '2026-03-31T12:00:00.000Z';
        const data = buildAppData();
        data.tasks.push({
            ...data.tasks[0],
            id: 'purged-task',
            title: 'Private task',
            description: 'Private task notes',
            tags: ['private-tag'],
            contexts: ['@private'],
            checklist: [{ id: 'private-item', title: 'Private checklist item', isCompleted: false }],
            location: 'Private location',
            attachments: [{
                id: 'private-task-file',
                kind: 'file',
                title: 'Private task file',
                uri: '/managed/private-task.pdf',
                createdAt: purgedAt,
                updatedAt: purgedAt,
            }],
            deletedAt: '2026-03-31T11:00:00.000Z',
            purgedAt,
            updatedAt: purgedAt,
            rev: 7,
            revBy: 'delete-device',
        });
        data.tasks.push({
            ...data.tasks[0],
            id: 'trashed-task',
            title: 'Recoverable task',
            deletedAt: '2026-03-31T11:00:00.000Z',
            updatedAt: '2026-03-31T11:00:00.000Z',
        });
        data.projects.push({
            ...data.projects[0],
            id: 'purged-project',
            title: 'Private project',
            supportNotes: 'Private project notes',
            areaTitle: 'Private area',
            attachments: [{
                id: 'private-project-file',
                kind: 'file',
                title: 'Private project file',
                uri: '/managed/private-project.pdf',
                createdAt: purgedAt,
                updatedAt: purgedAt,
            }],
            deletedAt: '2026-03-31T11:00:00.000Z',
            purgedAt,
            updatedAt: purgedAt,
            rev: 8,
            revBy: 'delete-device',
        });
        data.sections.push({
            id: 'purged-section',
            projectId: 'purged-project',
            title: 'Private section',
            description: 'Private section notes',
            order: 3,
            createdAt: '2026-03-30T12:00:00.000Z',
            updatedAt: purgedAt,
            deletedAt: '2026-03-31T11:00:00.000Z',
            rev: 9,
            revBy: 'delete-device',
        });
        data.settings.attachments = {
            pendingRemoteDeletes: [{
                cloudKey: 'attachments/private.pdf',
                title: 'Private attachment',
                attempts: 2,
                lastErrorAt: purgedAt,
            }],
        };

        const restoredAt = '2026-04-01T00:00:00.000Z';
        const serialized = serializeBackupData(data);
        const parsed = JSON.parse(serialized) as AppData;

        expect(parsed.tasks.find((task) => task.id === 'purged-task')).toEqual({
            id: 'purged-task',
            title: '(deleted)',
            status: 'inbox',
            tags: [],
            contexts: [],
            rev: 7,
            revBy: 'delete-device',
            createdAt: purgedAt,
            updatedAt: purgedAt,
            deletedAt: purgedAt,
            purgedAt,
        });
        expect(parsed.projects.find((project) => project.id === 'purged-project')).toEqual({
            id: 'purged-project',
            title: '(deleted)',
            status: 'active',
            color: '#6B7280',
            order: 0,
            tagIds: [],
            rev: 8,
            revBy: 'delete-device',
            createdAt: purgedAt,
            updatedAt: purgedAt,
            deletedAt: purgedAt,
            purgedAt,
        });
        expect(parsed.sections.find((section) => section.id === 'purged-section')).toEqual({
            id: 'purged-section',
            projectId: 'purged-project',
            title: '',
            order: 0,
            rev: 9,
            revBy: 'delete-device',
            createdAt: purgedAt,
            updatedAt: purgedAt,
            deletedAt: purgedAt,
        });
        expect(parsed.settings.attachments?.pendingRemoteDeletes).toEqual([{
            cloudKey: 'attachments/private.pdf',
            attempts: 2,
            lastErrorAt: purgedAt,
        }]);
        expect(parsed.tasks.find((task) => task.id === 'trashed-task')?.title).toBe('Recoverable task');
        expect(serialized).not.toContain('Private');
        const validation = validateBackupJson(serialized);
        expect(validation.valid).toBe(true);
        const restoredLegacy = prepareRestoredBackupDataForSync(data, { previousData: data, restoredAt });
        expect(restoredLegacy.sections.find((section) => section.id === 'purged-section')).toMatchObject({
            title: '',
            deletedAt: restoredAt,
        });
        expect(restoredLegacy.sections.find((section) => section.id === 'purged-section')?.description).toBeUndefined();

        const staleRemote: AppData = {
            ...buildAppData(),
            tasks: [{
                ...data.tasks.find((task) => task.id === 'purged-task')!,
                deletedAt: undefined,
                purgedAt: undefined,
                rev: 20,
                revBy: 'stale-device',
            }],
            projects: [{
                ...data.projects.find((project) => project.id === 'purged-project')!,
                deletedAt: undefined,
                purgedAt: undefined,
                rev: 20,
                revBy: 'stale-device',
            }],
            sections: [{
                ...data.sections[0],
                deletedAt: undefined,
                rev: 20,
                revBy: 'stale-device',
            }],
        };
        const restored = prepareRestoredBackupDataForSync(validation.data!, {
            previousData: staleRemote,
            restoredAt,
        });
        expect(restored.tasks.find((task) => task.id === 'purged-task')?.attachments).toEqual([{
            id: 'private-task-file',
            kind: 'file',
            title: '',
            uri: '/managed/private-task.pdf',
            createdAt: purgedAt,
            updatedAt: purgedAt,
        }]);
        expect(restored.projects.find((project) => project.id === 'purged-project')?.attachments).toEqual([{
            id: 'private-project-file',
            kind: 'file',
            title: '',
            uri: '/managed/private-project.pdf',
            createdAt: purgedAt,
            updatedAt: purgedAt,
        }]);

        for (const merged of [
            mergeAppData(restored, staleRemote, { nowIso: restoredAt }),
            mergeAppData(staleRemote, restored, { nowIso: restoredAt }),
        ]) {
            expect(merged.tasks.find((task) => task.id === 'purged-task')).toMatchObject({
                title: '(deleted)',
                deletedAt: restoredAt,
                purgedAt: restoredAt,
            });
            expect(merged.projects.find((project) => project.id === 'purged-project')).toMatchObject({
                title: '(deleted)',
                deletedAt: restoredAt,
                purgedAt: restoredAt,
            });
            expect(merged.sections.find((section) => section.id === 'purged-section')).toMatchObject({
                title: '',
                deletedAt: restoredAt,
            });
        }
    });

    it('rejects non-Mindwtr JSON payloads', () => {
        const result = validateBackupJson(JSON.stringify({
            tasks: {},
            projects: [],
            sections: [],
            areas: [],
            settings: {},
        }), {
            fileName: 'package.json',
        });

        expect(result.valid).toBe(false);
        expect(result.errors[0]).toContain('tasks');
    });

    it('marks restored live backup records as fresh local sync operations', () => {
        const data = buildAppData();
        const restoredAt = '2026-04-01T00:00:10.000Z';
        data.areas = [{
            id: 'area-1',
            name: 'Area',
            order: 0,
            createdAt: '2026-03-30T12:00:00.000Z',
            updatedAt: '2026-03-30T12:00:00.000Z',
            rev: 4,
            revBy: 'old-device',
        }];
        data.people = [{
            id: 'person-1',
            name: 'Alex',
            note: 'Design lead',
            referenceLink: 'https://example.com/alex',
            createdAt: '2026-03-30T12:00:00.000Z',
            updatedAt: '2026-03-30T12:00:00.000Z',
            rev: 4,
            revBy: 'old-device',
        }];
        data.projects[0] = {
            ...data.projects[0],
            areaId: 'area-1',
            rev: 4,
            revBy: 'old-device',
        };
        data.sections = [{
            id: 'section-1',
            projectId: 'project-1',
            title: 'Section',
            description: '',
            order: 0,
            isCollapsed: false,
            createdAt: '2026-03-30T12:00:00.000Z',
            updatedAt: '2026-03-30T12:00:00.000Z',
            rev: 4,
            revBy: 'old-device',
        }];
        data.tasks[0] = {
            ...data.tasks[0],
            areaId: 'area-1',
            projectId: 'project-1',
            sectionId: 'section-1',
            rev: 4,
            revBy: 'old-device',
        };
        data.tasks.push({
            ...data.tasks[0],
            id: 'deleted-task',
            title: 'Deleted task',
            deletedAt: '2026-03-31T00:00:00.000Z',
            updatedAt: '2026-03-31T00:00:00.000Z',
            rev: 8,
            revBy: 'delete-device',
        });

        const restored = prepareRestoredBackupDataForSync(data, { restoredAt });

        expect(restored.tasks.find((task) => task.id === 'task-1')).toMatchObject({
            updatedAt: restoredAt,
            rev: 5,
            revBy: SYNC_BACKUP_RESTORE_REV_BY,
        });
        expect(restored.projects[0]).toMatchObject({
            updatedAt: restoredAt,
            rev: 5,
            revBy: SYNC_BACKUP_RESTORE_REV_BY,
        });
        expect(restored.sections[0]).toMatchObject({
            updatedAt: restoredAt,
            rev: 5,
            revBy: SYNC_BACKUP_RESTORE_REV_BY,
        });
        expect(restored.areas[0]).toMatchObject({
            updatedAt: restoredAt,
            rev: 5,
            revBy: SYNC_BACKUP_RESTORE_REV_BY,
        });
        expect(restored.people?.[0]).toMatchObject({
            updatedAt: restoredAt,
            rev: 5,
            revBy: SYNC_BACKUP_RESTORE_REV_BY,
        });
        expect(restored.tasks.find((task) => task.id === 'deleted-task')).toMatchObject({
            updatedAt: restoredAt,
            rev: 9,
            revBy: SYNC_BACKUP_RESTORE_REV_BY,
            deletedAt: restoredAt,
        });
        expect(restored.settings).toMatchObject({
            pendingRemoteWriteAt: restoredAt,
            pendingRemoteWriteRetryAt: undefined,
            pendingRemoteWriteAttempts: undefined,
        });
    });

    it('does not restore device-local mobile app lock state', () => {
        const data = buildAppData();
        const restoredAt = '2026-04-01T00:00:10.000Z';
        data.settings = {
            diagnostics: { loggingEnabled: true },
            security: { mobileAppLockEnabled: true },
        };

        const restored = prepareRestoredBackupDataForSync(data, { restoredAt });

        expect(restored.settings.security).toBeUndefined();
        expect(restored.settings.diagnostics).toEqual({ loggingEnabled: true });
        expect(restored.settings.pendingRemoteWriteAt).toBe(restoredAt);
    });

    it('keeps this device\'s App Lock through a restore, whatever the file says (D1a review 2)', () => {
        const data = buildAppData();
        data.settings = { security: { mobileAppLockEnabled: false } };
        const previousData = buildAppData();
        previousData.settings = { security: { mobileAppLockEnabled: true } };

        const restored = prepareRestoredBackupDataForSync(data, { restoredAt: '2026-04-01T00:00:10.000Z', previousData });

        expect(restored.settings.security).toEqual({ mobileAppLockEnabled: true });
    });

    it('keeps this device\'s App Lock relock delay through a restore, and never takes the file\'s (#1423)', () => {
        const data = buildAppData();
        data.settings = { security: { mobileAppLockEnabled: true, mobileAppLockRelockDelayMinutes: 15 } };
        const previousData = buildAppData();
        previousData.settings = { security: { mobileAppLockEnabled: true, mobileAppLockRelockDelayMinutes: 1 } };
        const restoredAt = '2026-04-01T00:00:10.000Z';

        expect(prepareRestoredBackupDataForSync(data, { restoredAt, previousData }).settings.security)
            .toEqual({ mobileAppLockEnabled: true, mobileAppLockRelockDelayMinutes: 1 });
        expect(prepareRestoredBackupDataForSync(data, { restoredAt }).settings.security).toBeUndefined();
    });

    it('keeps the identity, sync history and window settings of this device when it restores a backup of another device', () => {
        const ofDevice = (name: string, hour: number): AppData['settings'] => ({
            deviceId: name,
            lastSyncAt: `2026-12-01T0${hour}:00:00.000Z`,
            lastSyncStatus: 'error',
            lastSyncError: `error of ${name}`,
            lastSyncHistory: [{ at: `2026-12-01T0${hour}:00:00.000Z`, status: 'error', conflicts: 0, conflictIds: [], maxClockSkewMs: 0, timestampAdjustments: 0 }],
            window: { launchAtStartup: name === 'this-device', closeBehavior: name === 'this-device' ? 'tray' : 'quit' },
        });
        const own = ofDevice('this-device', 1);
        const restore = (previous: AppData['settings']) => prepareRestoredBackupDataForSync(
            { ...buildAppData(), settings: { ...ofDevice('other-device', 2), theme: 'dark' } },
            { restoredAt: '2026-12-02T12:00:00.000Z', previousData: { ...buildAppData(), settings: previous } },
        ).settings;

        expect(restore(own)).toMatchObject({ ...own, theme: 'dark' });
        for (const field of Object.keys(own).filter((name) => name !== 'window')) expect(restore({})).not.toHaveProperty(field);
    });

    it('takes the window settings of the backup when this device has none yet', () => {
        const window = { launchAtStartup: true, closeBehavior: 'tray' as const };
        const restore = (previous: AppData['settings']) => prepareRestoredBackupDataForSync(
            { ...buildAppData(), settings: { deviceId: 'other-device', window } },
            { restoredAt: '2026-12-02T12:00:00.000Z', previousData: { ...buildAppData(), settings: previous } },
        ).settings;

        expect(restore({ deviceId: 'this-device' })).toMatchObject({ deviceId: 'this-device', window });
        expect(restore({ window: { closeBehavior: 'quit' } }).window).toEqual({ closeBehavior: 'quit' });
    });

    it('restores 32768 saved-filter tombstones, more times than a QuickJS call takes arguments', () => {
        const backup = buildAppData();
        const at = '2026-09-01T00:00:00.000Z';
        backup.settings = { savedFilters: Array.from({ length: 32_768 }, (_, index) => ({ id: `filter-${index}`, name: `Filter ${index}`,
            view: 'focus' as const, criteria: {}, createdAt: at, updatedAt: at, deletedAt: at })) };
        const restored = withQuickJsArgumentLimit(() => prepareRestoredBackupDataForSync(backup, { restoredAt: '2026-09-28T12:00:00.000Z' }));
        expect(restored.settings.savedFilters).toHaveLength(32_768);
    });

    it('keeps restored synced settings authoritative across repeated merges', () => {
        const restoredAt = '2026-09-28T12:00:00.000Z';
        const backup = buildAppData();
        const previousData = buildAppData();
        const unknownFilter = {
            id: 'unknown-filter',
            name: 'Newer client filter',
            view: 'calendar-lane',
            criteria: { futureRule: { mode: 'strict' } },
            createdAt: '2026-09-01T00:00:00.000Z',
            updatedAt: '2026-09-01T00:00:00.000Z',
            accent: { color: '#ff0000' },
        };
        const restoredFilter = {
            id: 'restored-filter',
            name: 'From backup',
            view: 'focus' as const,
            criteria: {},
            createdAt: '2026-09-01T00:00:00.000Z',
            updatedAt: '2026-09-01T00:00:00.000Z',
        };
        backup.settings = {
            theme: 'dark',
            savedFilters: [unknownFilter, restoredFilter] as NonNullable<AppData['settings']['savedFilters']>,
            syncPreferences: { appearance: true, savedFilters: true },
            syncPreferencesUpdatedAt: {
                preferences: '2026-09-01T00:00:00.000Z',
                appearance: '2026-09-01T00:00:00.000Z',
                savedFilters: '2026-09-01T00:00:00.000Z',
            },
        };
        previousData.settings = {
            theme: 'light',
            savedFilters: [
                {
                    ...restoredFilter,
                    name: 'Deleted after backup',
                    updatedAt: '2030-01-01T00:00:00.000Z',
                    deletedAt: '2030-01-01T00:00:00.000Z',
                },
                {
                    ...restoredFilter,
                    id: 'later-filter',
                    name: 'Created after backup',
                    updatedAt: '2030-01-02T00:00:00.000Z',
                },
            ],
            syncPreferences: { appearance: true, savedFilters: true },
            syncPreferencesUpdatedAt: {
                preferences: '2030-01-03T00:00:00.000Z',
                appearance: '2030-01-03T00:00:00.000Z',
                savedFilters: '2030-01-03T00:00:00.000Z',
            },
        };

        const restored = prepareRestoredBackupDataForSync(backup, { previousData, restoredAt });
        const restoredFilters = restored.settings.savedFilters as unknown as Array<Record<string, unknown>>;

        expect(restored.settings.syncPreferencesUpdatedAt).toMatchObject({
            preferences: '2030-01-03T00:00:00.002Z',
            appearance: '2030-01-03T00:00:00.001Z',
            savedFilters: '2030-01-03T00:00:00.001Z',
        });
        expect(restoredFilters.map((filter) => filter.id)).toEqual([
            'unknown-filter',
            'restored-filter',
            'later-filter',
        ]);
        expect(restoredFilters[0]).toMatchObject({
            view: 'calendar-lane',
            criteria: { futureRule: { mode: 'strict' } },
            accent: { color: '#ff0000' },
            updatedAt: '2030-01-02T00:00:30.001Z',
        });
        expect(restoredFilters[1]).toMatchObject({
            name: 'From backup',
            updatedAt: '2030-01-02T00:00:30.001Z',
        });
        expect(restoredFilters[1].deletedAt).toBeUndefined();
        expect(restoredFilters[2]).toMatchObject({
            name: 'Created after backup',
            updatedAt: '2030-01-02T00:00:30.001Z',
            deletedAt: '2030-01-02T00:00:30.001Z',
        });

        const remoteBeforeRestore = toRemoteSyncDocument(previousData);
        const firstMerge = mergeAppData(restored, remoteBeforeRestore, { nowIso: restoredAt });
        const firstRemote = toRemoteSyncDocument(firstMerge);
        const secondMerge = mergeAppData(firstMerge, remoteBeforeRestore, { nowIso: restoredAt });

        expect(firstMerge.settings.theme).toBe('dark');
        expect(firstMerge.settings.savedFilters?.map((filter) => filter.id)).toEqual([
            'unknown-filter',
            'restored-filter',
            'later-filter',
        ]);
        expect(firstMerge.settings.savedFilters?.find((filter) => filter.id === 'restored-filter')?.deletedAt)
            .toBeUndefined();
        expect(firstMerge.settings.savedFilters?.find((filter) => filter.id === 'later-filter')?.deletedAt)
            .toBe('2030-01-02T00:00:30.001Z');
        expect(toRemoteSyncDocument(secondMerge)).toEqual(firstRemote);
    });

    it('advances restored filters beyond the delete ambiguity window', () => {
        const restoredAt = '2026-09-28T12:00:10.000Z';
        const backup = buildAppData();
        const previousData = buildAppData();
        const filter = {
            id: 'restored-filter',
            name: 'From backup',
            view: 'focus' as const,
            criteria: {},
            createdAt: '2026-09-01T00:00:00.000Z',
            updatedAt: '2026-09-01T00:00:00.000Z',
        };
        backup.settings = {
            savedFilters: [filter],
            syncPreferences: { savedFilters: true },
        };
        previousData.settings = {
            savedFilters: [{
                ...filter,
                updatedAt: '2026-09-28T12:00:00.000Z',
                deletedAt: '2026-09-28T12:00:00.000Z',
            }],
            syncPreferences: { savedFilters: true },
        };

        const restored = prepareRestoredBackupDataForSync(backup, { previousData, restoredAt });
        const merged = mergeAppData(restored, toRemoteSyncDocument(previousData), { nowIso: restoredAt });

        expect(restored.settings.savedFilters?.[0]?.updatedAt).toBe('2026-09-28T12:00:30.001Z');
        expect(restored.settings.savedFilters?.[0]?.deletedAt).toBeUndefined();
        expect(merged.settings.savedFilters?.[0]?.deletedAt).toBeUndefined();
    });

    it.each([
        ['a later GTD clock', '2026-09-01T00:00:00.000Z', '2026-09-28T12:00:00.000Z'],
        ['equal preference and GTD clocks', '2026-09-28T12:00:00.000Z', '2026-09-28T12:00:00.000Z'],
        ['a future GTD clock', '2026-09-01T00:00:00.000Z', '2030-01-01T00:00:00.000Z'],
    ])('keeps a restored GTD opt-out authoritative over %s after two merges', (
        _label,
        previousPreferencesAt,
        previousGtdAt,
    ) => {
        const restoredAt = '2026-09-28T12:00:00.000Z';
        const old = '2026-09-01T00:00:00.000Z';
        const backup: AppData = {
            tasks: [], projects: [], sections: [], areas: [], people: [],
            settings: {
                gtd: { focusTaskLimit: 1 },
                syncPreferences: { gtd: false },
                syncPreferencesUpdatedAt: { preferences: old, gtd: old },
            },
        };
        const previousData: AppData = {
            tasks: [], projects: [], sections: [], areas: [], people: [],
            settings: {
                gtd: { focusTaskLimit: 5 },
                syncPreferences: {},
                syncPreferencesUpdatedAt: {
                    preferences: previousPreferencesAt,
                    gtd: previousGtdAt,
                },
            },
        };

        const restored = prepareRestoredBackupDataForSync(backup, { previousData, restoredAt });
        const remoteBeforeRestore = toRemoteSyncDocument(previousData);
        const firstMerge = mergeAppData(restored, remoteBeforeRestore, { nowIso: restoredAt });
        const secondMerge = mergeAppData(firstMerge, remoteBeforeRestore, { nowIso: restoredAt });

        for (const merged of [firstMerge, secondMerge]) {
            expect(merged.settings.syncPreferences?.gtd).toBe(false);
            expect(merged.settings.gtd?.focusTaskLimit).toBe(1);
        }
        expect(toRemoteSyncDocument(secondMerge)).toEqual(toRemoteSyncDocument(firstMerge));
    });

    it('keeps opted-out restored groups and device-local fields off the wire', () => {
        const restoredAt = '2026-09-28T12:00:00.000Z';
        const backup = buildAppData();
        const previousData = buildAppData();
        const localFilter = {
            id: 'local-filter',
            name: 'Local only',
            view: 'focus' as const,
            criteria: {},
            createdAt: '2026-09-01T00:00:00.000Z',
            updatedAt: '2026-09-01T00:00:00.000Z',
        };
        backup.settings = {
            theme: 'dark',
            savedFilters: [localFilter],
            globalQuickAddShortcut: 'Ctrl+Shift+Space',
            security: { mobileAppLockEnabled: true },
            syncPreferences: { appearance: false, savedFilters: false },
            syncPreferencesUpdatedAt: {
                preferences: '2026-09-01T00:00:00.000Z',
                appearance: '2026-09-01T00:00:00.000Z',
                savedFilters: '2026-09-01T00:00:00.000Z',
            },
        };
        previousData.settings = {
            theme: 'light',
            savedFilters: [{ ...localFilter, id: 'remote-filter', name: 'Remote' }],
            syncPreferences: { appearance: true, savedFilters: true },
            syncPreferencesUpdatedAt: {
                preferences: '2026-09-20T00:00:00.000Z',
                appearance: '2026-09-20T00:00:00.000Z',
                savedFilters: '2026-09-20T00:00:00.000Z',
            },
        };

        const restored = prepareRestoredBackupDataForSync(backup, { previousData, restoredAt });
        const remote = toRemoteSyncDocument(restored);

        expect(restored.settings.syncPreferences).toEqual({ appearance: false, savedFilters: false });
        expect(restored.settings.syncPreferencesUpdatedAt).toMatchObject({
            preferences: '2026-09-28T12:00:00.000Z',
            appearance: '2026-09-01T00:00:00.000Z',
            savedFilters: '2026-09-01T00:00:00.000Z',
        });
        expect(restored.settings.theme).toBe('dark');
        expect(restored.settings.security).toBeUndefined();
        expect(remote.settings.theme).toBeUndefined();
        expect(remote.settings.savedFilters).toBeUndefined();
        expect(remote.settings.globalQuickAddShortcut).toBeUndefined();
        expect(remote.settings.security).toBeUndefined();
    });

    it('stamps backup rows above current same-id revisions, including deletions', () => {
        const restoredAt = '2026-04-01T00:00:10.000Z';
        const backup = buildAppData();
        backup.tasks = [
            { ...backup.tasks[0], title: 'Backup wins', rev: 2, revBy: 'backup-device' },
            {
                ...backup.tasks[0],
                id: 'deleted-task',
                title: 'Deleted in backup',
                deletedAt: '2026-03-30T13:00:00.000Z',
                rev: 3,
                revBy: 'backup-device',
            },
        ];
        const previousData = buildAppData();
        previousData.tasks = [
            { ...previousData.tasks[0], title: 'Newer current row', rev: 10, revBy: 'current-device' },
            {
                ...previousData.tasks[0],
                id: 'deleted-task',
                title: 'Current live row',
                rev: 12,
                revBy: 'current-device',
            },
        ];

        const restored = prepareRestoredBackupDataForSync(backup, { previousData, restoredAt });

        expect(restored.tasks.find((task) => task.id === 'task-1')).toMatchObject({
            title: 'Backup wins',
            rev: 11,
            revBy: SYNC_BACKUP_RESTORE_REV_BY,
            updatedAt: restoredAt,
        });
        expect(restored.tasks.find((task) => task.id === 'deleted-task')).toMatchObject({
            title: 'Deleted in backup',
            deletedAt: restoredAt,
            rev: 13,
            revBy: SYNC_BACKUP_RESTORE_REV_BY,
            updatedAt: restoredAt,
        });

        const forward = mergeAppData(restored, previousData);
        const reverse = mergeAppData(previousData, restored);
        const forwardLive = forward.tasks.find((task) => task.id === 'task-1');
        const reverseLive = reverse.tasks.find((task) => task.id === 'task-1');
        const forwardDeleted = forward.tasks.find((task) => task.id === 'deleted-task');
        const reverseDeleted = reverse.tasks.find((task) => task.id === 'deleted-task');
        expect(forwardLive).toEqual(reverseLive);
        expect(forwardLive).toMatchObject({
            title: 'Backup wins',
            rev: 11,
            revBy: SYNC_BACKUP_RESTORE_REV_BY,
            updatedAt: restoredAt,
        });
        expect(forwardDeleted).toEqual(reverseDeleted);
        expect(forwardDeleted).toMatchObject({
            title: 'Deleted in backup',
            deletedAt: restoredAt,
            rev: 13,
            revBy: SYNC_BACKUP_RESTORE_REV_BY,
            updatedAt: restoredAt,
        });
    });

    it.each(['tasks', 'projects'] as const)(
        'makes restored %s attachment children authoritative and convergent',
        (collection) => {
            const restoredAt = '2026-04-01T00:00:10.000Z';
            const backup = buildAppData();
            const previousData = buildAppData();
            const backupParent = backup[collection][0];
            const previousParent = previousData[collection][0];
            const restoredAttachment = {
                id: 'attachment-restored',
                kind: 'file' as const,
                title: 'Restored file',
                uri: 'attachments/restored.txt',
                fileHash: RESTORED_CONTENT_HASH,
                contentRev: 3,
                createdAt: '2026-03-01T00:00:00.000Z',
                updatedAt: '2026-03-01T00:00:00.000Z',
            };
            const absentFromBackupAttachment = {
                id: 'attachment-absent',
                kind: 'file' as const,
                title: 'Created after backup',
                uri: 'attachments/absent.txt',
                createdAt: '2026-03-20T00:00:00.000Z',
                updatedAt: '2026-03-31T00:00:00.000Z',
            };
            backupParent.attachments = [restoredAttachment];
            previousParent.attachments = [
                {
                    ...restoredAttachment,
                    uri: '',
                    fileHash: PRE_RESTORE_CONTENT_HASH,
                    contentRev: 9,
                    updatedAt: '2026-03-31T00:00:00.000Z',
                    deletedAt: '2026-03-31T00:00:00.000Z',
                },
                absentFromBackupAttachment,
            ];

            const restored = prepareRestoredBackupDataForSync(backup, { previousData, restoredAt });
            const restoredParent = restored[collection][0];
            expect(restoredParent.attachments).toEqual([
                expect.objectContaining({
                    id: 'attachment-restored',
                    contentRev: 10,
                    fileHash: RESTORED_CONTENT_HASH,
                    pendingContentUpload: true,
                    updatedAt: restoredAt,
                }),
                expect.objectContaining({
                    id: 'attachment-absent',
                    updatedAt: restoredAt,
                    deletedAt: restoredAt,
                }),
            ]);
            expect(restoredParent.attachments?.[0].deletedAt).toBeUndefined();
            expect(restoredParent.attachments?.[1].pendingContentUpload).toBeUndefined();

            const forward = mergeAppData(restored, previousData);
            const reverse = mergeAppData(previousData, restored);
            expect(sanitizeAppDataForRemote(forward)[collection][0]).toEqual(
                sanitizeAppDataForRemote(reverse)[collection][0],
            );
            expect(forward[collection][0].attachments).toEqual([
                expect.objectContaining({
                    id: 'attachment-restored',
                    contentRev: 10,
                    fileHash: RESTORED_CONTENT_HASH,
                    pendingContentUpload: true,
                    updatedAt: restoredAt,
                }),
                expect.objectContaining({
                    id: 'attachment-absent',
                    updatedAt: restoredAt,
                    deletedAt: restoredAt,
                }),
            ]);
            expect(forward[collection][0].attachments?.[0].deletedAt).toBeUndefined();
            expect(reverse[collection][0].attachments?.[0]).toMatchObject({
                id: 'attachment-restored',
                contentRev: 10,
                fileHash: RESTORED_CONTENT_HASH,
                pendingContentUpload: undefined,
            });
            expect(mergeAppData(forward, previousData)[collection][0]).toEqual(forward[collection][0]);
            expect(mergeAppData(previousData, reverse)[collection][0]).toEqual(reverse[collection][0]);
        },
    );

    it('publishes restored attachment bytes after merge before clearing their local upload marker', async () => {
        const restoredAt = '2026-04-01T00:00:10.000Z';
        const backupCloudKey = 'attachments/attachment-restored-rev3.txt';
        const currentCloudKey = 'attachments/attachment-restored-rev9.txt';
        const publishedCloudKey = 'attachments/attachment-restored-rev10.txt';
        const backup = buildAppData();
        backup.tasks[0].attachments = [{
            id: 'attachment-restored',
            kind: 'file',
            title: 'Restored file',
            uri: '/managed/restored.txt',
            cloudKey: backupCloudKey,
            fileHash: RESTORED_CONTENT_HASH,
            contentRev: 3,
            contentMtimeMs: 1000,
            contentSize: 3,
            localStatus: 'available',
            createdAt: '2026-03-01T00:00:00.000Z',
            updatedAt: '2026-03-01T00:00:00.000Z',
        }];
        const previousData = buildAppData();
        previousData.tasks[0].attachments = [{
            ...backup.tasks[0].attachments[0],
            uri: '/managed/current.txt',
            cloudKey: currentCloudKey,
            fileHash: PRE_RESTORE_CONTENT_HASH,
            contentRev: 9,
            contentMtimeMs: 2000,
            contentSize: 4,
            updatedAt: '2026-03-31T00:00:00.000Z',
        }];

        const restored = prepareRestoredBackupDataForSync(backup, { previousData, restoredAt });
        const merged = mergeAppData(restored, previousData, { nowIso: restoredAt });
        const mergedAttachment = merged.tasks[0].attachments?.[0];
        expect(mergedAttachment).toMatchObject({
            cloudKey: backupCloudKey,
            fileHash: RESTORED_CONTENT_HASH,
            contentRev: 10,
            pendingContentUpload: true,
        });

        const restoredBytes = new Uint8Array([97, 98, 99]);
        const remoteBlobs = new Map<string, { bytes: number[]; fileHash: string }>();
        const dispose = vi.fn(async () => undefined);
        const onUpload = vi.fn(async (
            attachment: Attachment,
            sourcePath: string,
            snapshot?: AttachmentUploadSnapshot,
        ) => {
            expect(sourcePath).toBe('/staged/restored.txt');
            expect(snapshot?.fileHash).toBe(RESTORED_CONTENT_HASH);
            expect(snapshot?.bytes).toEqual(restoredBytes);
            remoteBlobs.set(publishedCloudKey, {
                bytes: [...snapshot!.bytes!],
                fileHash: snapshot!.fileHash,
            });
            attachment.cloudKey = publishedCloudKey;
            return true;
        });
        const lifecycleOptions = {
            getLocalFilePresence: vi.fn(async () => 'present' as const),
            getLocalFileStat: vi.fn(async () => ({ mtimeMs: 1000, size: 3 })),
            computeLocalFileHash: vi.fn(async () => RESTORED_CONTENT_HASH),
            createUploadSnapshot: vi.fn(async () => ({
                sourcePath: '/staged/restored.txt',
                bytes: restoredBytes,
                fileHash: RESTORED_CONTENT_HASH,
                stat: { mtimeMs: 1000, size: 3 },
                dispose,
            })),
            requireUploadSnapshot: true,
            contentChangePhase: 'post-merge' as const,
            onUpload,
            onUploadError: vi.fn(),
            onDownload: vi.fn(async () => false),
            onDownloadError: vi.fn(),
        };
        for (const localPresence of ['confirmed-not-found', 'unreadable'] as const) {
            const guardedUpload = vi.fn(async () => true);
            const guardedDownload = vi.fn(async () => true);
            const guardedSnapshot = vi.fn(async () => null);
            const guarded = await runAttachmentTransferLifecycle({
                ...lifecycleOptions,
                attachmentsById: new Map([[mergedAttachment!.id, mergedAttachment!]]),
                getLocalFilePresence: vi.fn(async () => localPresence),
                createUploadSnapshot: guardedSnapshot,
                allowPendingRemoteRecovery: false,
                onUpload: guardedUpload,
                onDownload: guardedDownload,
            });
            const after = guarded.patches.get(mergedAttachment!.id) ?? mergedAttachment!;
            expect(guarded.changed).toBe(false);
            expect(guardedUpload).not.toHaveBeenCalled();
            expect(guardedDownload).not.toHaveBeenCalled();
            expect(guardedSnapshot).not.toHaveBeenCalled();
            expect(after.pendingContentUpload).toBe(true);
        }
        const transferred = await runAttachmentTransferLifecycle({
            ...lifecycleOptions,
            attachmentsById: new Map([[mergedAttachment!.id, mergedAttachment!]]),
        });
        const published = transferred.patches.get(mergedAttachment!.id);

        expect(transferred.changed).toBe(true);
        expect(published).toMatchObject({
            cloudKey: publishedCloudKey,
            fileHash: RESTORED_CONTENT_HASH,
            contentRev: 10,
            pendingContentUpload: undefined,
        });
        expect(remoteBlobs).toEqual(new Map([[
            publishedCloudKey,
            { bytes: [97, 98, 99], fileHash: RESTORED_CONTENT_HASH },
        ]]));
        expect(remoteBlobs.has(backupCloudKey)).toBe(false);
        expect(remoteBlobs.has(currentCloudKey)).toBe(false);
        expect(dispose).toHaveBeenCalledOnce();

        const nextCycle = await runAttachmentTransferLifecycle({
            ...lifecycleOptions,
            attachmentsById: new Map([[published!.id, published!]]),
        });
        expect(nextCycle.changed).toBe(false);
        expect(onUpload).toHaveBeenCalledOnce();
    });

    it('proves and uploads a hashless legacy restored attachment before publishing its generation', async () => {
        const restoredAt = '2026-04-01T00:00:10.000Z';
        const backupCloudKey = 'attachments/attachment-restored-rev3.txt';
        const currentCloudKey = 'attachments/attachment-restored-rev9.txt';
        const publishedCloudKey = 'attachments/attachment-restored-rev10.txt';
        const backup = buildAppData();
        backup.tasks[0].attachments = [{
            id: 'attachment-restored',
            kind: 'file',
            title: 'Legacy restored file',
            uri: '/managed/restored.txt',
            cloudKey: backupCloudKey,
            contentRev: 3,
            contentMtimeMs: 1000,
            contentSize: 3,
            localStatus: 'available',
            createdAt: '2026-03-01T00:00:00.000Z',
            updatedAt: '2026-03-01T00:00:00.000Z',
        }];
        const previousData = buildAppData();
        previousData.tasks[0].attachments = [{
            ...backup.tasks[0].attachments[0],
            uri: '/managed/current.txt',
            cloudKey: currentCloudKey,
            fileHash: PRE_RESTORE_CONTENT_HASH,
            contentRev: 9,
            contentMtimeMs: 2000,
            contentSize: 4,
            updatedAt: '2026-03-31T00:00:00.000Z',
        }];

        const restored = prepareRestoredBackupDataForSync(backup, { previousData, restoredAt });
        const restoredAttachment = restored.tasks[0].attachments?.[0];
        expect(restoredAttachment).toMatchObject({
            cloudKey: backupCloudKey,
            contentRev: 10,
            pendingContentUpload: true,
        });
        expect(restoredAttachment?.fileHash).toBeUndefined();

        const restoredBytes = new Uint8Array([97, 98, 99]);
        const snapshotDispose = vi.fn(async () => undefined);
        const createUploadSnapshot = vi.fn(async () => ({
            sourcePath: '/staged/restored.txt',
            bytes: restoredBytes,
            fileHash: RESTORED_CONTENT_HASH,
            stat: { mtimeMs: 1000, size: 3 },
            dispose: snapshotDispose,
        }));
        const onUpload = vi.fn(async () => false);
        const baseLifecycleOptions = {
            getLocalFilePresence: vi.fn(async () => 'present' as const),
            getLocalFileStat: vi.fn(async () => ({ mtimeMs: 1000, size: 3 })),
            computeLocalFileHash: vi.fn(async () => RESTORED_CONTENT_HASH),
            createUploadSnapshot,
            requireUploadSnapshot: true,
            onUpload,
            onUploadError: vi.fn(),
            onDownload: vi.fn(async () => false),
            onDownloadError: vi.fn(),
        };
        const preparedTransfer = await runAttachmentTransferLifecycle({
            ...baseLifecycleOptions,
            attachmentsById: new Map([[restoredAttachment!.id, restoredAttachment!]]),
            contentChangePhase: 'prepare',
            deferUploads: true,
        });
        const prepared = applyAttachmentPatches(restored, preparedTransfer.patches);
        const preparedAttachment = prepared.tasks[0].attachments?.[0];

        expect(preparedTransfer.changed).toBe(true);
        expect(preparedAttachment).toMatchObject({
            cloudKey: backupCloudKey,
            fileHash: RESTORED_CONTENT_HASH,
            contentRev: 10,
            contentMtimeMs: 1000,
            contentSize: 3,
            pendingContentUpload: true,
        });
        expect(onUpload).not.toHaveBeenCalled();
        expect(createUploadSnapshot).toHaveBeenCalledOnce();
        expect(snapshotDispose).toHaveBeenCalledOnce();

        const merged = mergeAppData(
            prepared,
            sanitizeAppDataForRemote(previousData),
            { nowIso: restoredAt },
        );
        const mergedAttachment = merged.tasks[0].attachments?.[0];
        expect(mergedAttachment).toMatchObject({
            cloudKey: backupCloudKey,
            fileHash: RESTORED_CONTENT_HASH,
            contentRev: 10,
            pendingContentUpload: true,
        });
        expect(mergedAttachment?.fileHash).not.toBe(PRE_RESTORE_CONTENT_HASH);

        const remoteBlobs = new Map<string, { bytes: number[]; fileHash: string }>([[
            currentCloudKey,
            { bytes: [98, 98, 98, 98], fileHash: PRE_RESTORE_CONTENT_HASH },
        ]]);
        onUpload.mockImplementation(async (
            attachment: Attachment,
            sourcePath: string,
            snapshot?: AttachmentUploadSnapshot,
        ) => {
            expect(sourcePath).toBe('/staged/restored.txt');
            expect(snapshot?.bytes).toEqual(restoredBytes);
            expect(snapshot?.fileHash).toBe(RESTORED_CONTENT_HASH);
            remoteBlobs.set(publishedCloudKey, {
                bytes: [...snapshot!.bytes!],
                fileHash: snapshot!.fileHash,
            });
            attachment.cloudKey = publishedCloudKey;
            return true;
        });
        const transferred = await runAttachmentTransferLifecycle({
            ...baseLifecycleOptions,
            attachmentsById: new Map([[mergedAttachment!.id, mergedAttachment!]]),
            contentChangePhase: 'post-merge',
        });
        const published = transferred.patches.get(mergedAttachment!.id);

        expect(published).toMatchObject({
            cloudKey: publishedCloudKey,
            fileHash: RESTORED_CONTENT_HASH,
            contentRev: 10,
            pendingContentUpload: undefined,
        });
        expect(remoteBlobs.get(publishedCloudKey)).toEqual({
            bytes: [97, 98, 99],
            fileHash: RESTORED_CONTENT_HASH,
        });
        expect(remoteBlobs.get(currentCloudKey)?.fileHash).toBe(PRE_RESTORE_CONTENT_HASH);
        expect(remoteBlobs.has(backupCloudKey)).toBe(false);
        expect(onUpload).toHaveBeenCalledOnce();
        expect(createUploadSnapshot).toHaveBeenCalledTimes(2);
        expect(snapshotDispose).toHaveBeenCalledTimes(2);

        const nextCycle = await runAttachmentTransferLifecycle({
            ...baseLifecycleOptions,
            attachmentsById: new Map([[published!.id, published!]]),
            contentChangePhase: 'post-merge',
        });
        expect(nextCycle.changed).toBe(false);
        expect(onUpload).toHaveBeenCalledOnce();
        expect(createUploadSnapshot).toHaveBeenCalledTimes(2);
    });

    it.each([
        ['an empty restored URI', '', 'confirmed-not-found'],
        ['confirmed missing restored bytes', '/managed/missing.txt', 'confirmed-not-found'],
    ] as const)(
        'uses the uploaded copy for %s and does not stop the upload of other changes',
        async (_label, uri, localPresence) => {
            const restoredAt = '2026-04-01T00:00:10.000Z';
            const backup = buildAppData();
            backup.tasks[0].attachments = [{
                id: 'attachment-restored',
                kind: 'file',
                title: 'Unavailable restored file',
                uri,
                contentRev: 3,
                contentMtimeMs: 1000,
                contentSize: 3,
                createdAt: '2026-03-01T00:00:00.000Z',
                updatedAt: '2026-03-01T00:00:00.000Z',
            }];
            const previousData = buildAppData();
            previousData.tasks[0].attachments = [{
                ...backup.tasks[0].attachments[0],
                uri: '/managed/current.txt',
                cloudKey: 'attachments/attachment-restored-rev9.txt',
                fileHash: PRE_RESTORE_CONTENT_HASH,
                contentRev: 9,
                contentMtimeMs: 2000,
                contentSize: 4,
                localStatus: 'available',
                updatedAt: '2026-03-31T00:00:00.000Z',
            }];

            const restored = prepareRestoredBackupDataForSync(backup, { previousData, restoredAt });
            const restoredAttachment = restored.tasks[0].attachments?.[0];
            const createUploadSnapshot = vi.fn(async () => null);
            const preparedTransfer = await runAttachmentTransferLifecycle({
                attachmentsById: new Map([[restoredAttachment!.id, restoredAttachment!]]),
                getLocalFilePresence: vi.fn(async () => localPresence),
                getLocalFileStat: vi.fn(async () => null),
                computeLocalFileHash: vi.fn(async () => null),
                createUploadSnapshot,
                requireUploadSnapshot: true,
                contentChangePhase: 'prepare',
                deferUploads: true,
                onUpload: vi.fn(async () => false),
                onUploadError: vi.fn(),
                onDownload: vi.fn(async () => false),
                onDownloadError: vi.fn(),
            });
            const prepared = applyAttachmentPatches(restored, preparedTransfer.patches);
            const merged = mergeAppData(
                prepared,
                sanitizeAppDataForRemote(previousData),
                { nowIso: restoredAt },
            );
            const mergedAttachment = merged.tasks[0].attachments?.[0];

            expect(createUploadSnapshot).not.toHaveBeenCalled();
            expect(mergedAttachment).toMatchObject({
                cloudKey: 'attachments/attachment-restored-rev9.txt',
                fileHash: PRE_RESTORE_CONTENT_HASH,
                contentRev: 9,
                localStatus: 'missing',
            });
            expect(mergedAttachment?.pendingContentUpload).toBeUndefined();
            expect(() => assertNoPendingAttachmentUploads(merged)).not.toThrow();
        },
    );

    it('refreshes expired backup and carried tombstones so restore cleanup retains them', () => {
        const restoredAt = '2026-04-01T00:00:10.000Z';
        const backup = buildAppData();
        backup.tasks.push({
            ...backup.tasks[0],
            id: 'backup-deleted-task',
            title: 'Deleted in old backup',
            deletedAt: '2025-01-01T00:00:00.000Z',
            rev: 3,
            revBy: 'backup-device',
        });
        const previousData = buildAppData();
        previousData.tasks.push({
            ...previousData.tasks[0],
            id: 'purged-task',
            title: 'Purged after backup',
            deletedAt: '2025-01-01T00:00:00.000Z',
            purgedAt: '2025-01-02T00:00:00.000Z',
            rev: 7,
            revBy: 'current-device',
        });

        const restored = prepareRestoredBackupDataForSync(backup, { previousData, restoredAt });
        const refreshed = purgeExpiredTombstones(restored, restoredAt, 90);

        expect(restored.tasks.find((task) => task.id === 'purged-task')).toMatchObject({
            deletedAt: restoredAt,
            purgedAt: restoredAt,
            rev: 8,
            revBy: SYNC_BACKUP_RESTORE_REV_BY,
            updatedAt: restoredAt,
        });
        expect(restored.tasks.find((task) => task.id === 'backup-deleted-task')).toMatchObject({
            deletedAt: restoredAt,
            rev: 4,
            revBy: SYNC_BACKUP_RESTORE_REV_BY,
            updatedAt: restoredAt,
        });
        expect(refreshed.removedTaskTombstones).toBe(0);
        expect(refreshed.data.tasks.find((task) => task.id === 'purged-task')).toMatchObject({
            deletedAt: restoredAt,
            purgedAt: restoredAt,
        });
        expect(refreshed.data.tasks.find((task) => task.id === 'backup-deleted-task')).toMatchObject({
            deletedAt: restoredAt,
        });
    });

    it('keeps recovered backup data live when remote sync still has stale cascade tombstones', () => {
        const deletedAt = '2026-04-01T00:00:05.000Z';
        const restoredAt = '2026-04-01T00:00:10.000Z';
        const backup = buildAppData();
        backup.areas = [{
            id: 'area-1',
            name: 'Area',
            order: 0,
            createdAt: '2026-03-30T12:00:00.000Z',
            updatedAt: '2026-03-30T12:00:00.000Z',
            rev: 4,
            revBy: 'old-device',
        }];
        backup.people = [{
            id: 'person-1',
            name: 'Alex',
            note: 'Design lead',
            referenceLink: 'https://example.com/alex',
            createdAt: '2026-03-30T12:00:00.000Z',
            updatedAt: '2026-03-30T12:00:00.000Z',
            rev: 4,
            revBy: 'old-device',
        }];
        backup.projects[0] = {
            ...backup.projects[0],
            areaId: 'area-1',
            areaTitle: 'Area',
            rev: 4,
            revBy: 'old-device',
        };
        backup.sections = [{
            id: 'section-1',
            projectId: 'project-1',
            title: 'Section',
            description: '',
            order: 0,
            isCollapsed: false,
            createdAt: '2026-03-30T12:00:00.000Z',
            updatedAt: '2026-03-30T12:00:00.000Z',
            rev: 4,
            revBy: 'old-device',
        }];
        backup.tasks[0] = {
            ...backup.tasks[0],
            areaId: 'area-1',
            projectId: 'project-1',
            sectionId: 'section-1',
            rev: 4,
            revBy: 'old-device',
        };
        const restored = prepareRestoredBackupDataForSync(backup, { restoredAt });
        const remote: AppData = {
            tasks: [{
                ...backup.tasks[0],
                updatedAt: deletedAt,
                deletedAt,
                rev: 99,
                revBy: 'remote-delete',
            }],
            projects: [{
                ...backup.projects[0],
                updatedAt: deletedAt,
                deletedAt,
                rev: 99,
                revBy: 'remote-delete',
            }],
            sections: [{
                ...backup.sections[0],
                updatedAt: deletedAt,
                deletedAt,
                rev: 99,
                revBy: 'remote-delete',
            }],
            areas: [{
                ...backup.areas[0],
                updatedAt: deletedAt,
                deletedAt,
                rev: 99,
                revBy: 'remote-delete',
            }],
            people: [{
                ...backup.people![0],
                updatedAt: deletedAt,
                deletedAt,
                rev: 99,
                revBy: 'remote-delete',
            }],
            settings: {},
        };

        const forward = mergeAppData(restored, remote, { nowIso: restoredAt });
        const reverse = mergeAppData(remote, restored, { nowIso: restoredAt });

        for (const merged of [forward, reverse]) {
            expect(merged.tasks[0]).toMatchObject({
                updatedAt: restoredAt,
                revBy: SYNC_BACKUP_RESTORE_REV_BY,
            });
            expect(merged.tasks[0].deletedAt).toBeUndefined();
            expect(merged.projects[0]).toMatchObject({
                updatedAt: restoredAt,
                revBy: SYNC_BACKUP_RESTORE_REV_BY,
            });
            expect(merged.projects[0].deletedAt).toBeUndefined();
            expect(merged.sections[0]).toMatchObject({
                updatedAt: restoredAt,
                revBy: SYNC_BACKUP_RESTORE_REV_BY,
            });
            expect(merged.sections[0].deletedAt).toBeUndefined();
            expect(merged.areas[0]).toMatchObject({
                updatedAt: restoredAt,
                revBy: SYNC_BACKUP_RESTORE_REV_BY,
            });
            expect(merged.areas[0].deletedAt).toBeUndefined();
            expect(merged.people?.[0]).toMatchObject({
                updatedAt: restoredAt,
                revBy: SYNC_BACKUP_RESTORE_REV_BY,
            });
            expect(merged.people?.[0].deletedAt).toBeUndefined();
        }
    });

    it('does not let the remote hand back records the restored backup dropped (#939)', () => {


        const restoredAt = '2026-04-01T00:00:10.000Z';
        const backup = buildAppData();
        const previousData: AppData = {
            ...backup,
            tasks: [
                ...backup.tasks,
                {
                    ...backup.tasks[0],
                    id: 'imported-task',
                    title: 'Imported then deleted',
                    rev: 3,
                    revBy: 'other-device',
                },
            ],
        };
        const remote: AppData = {
            ...previousData,
            tasks: previousData.tasks.map((task) => ({ ...task, rev: 12, revBy: 'other-device' })),
            settings: {},
        };

        const restored = prepareRestoredBackupDataForSync(backup, { previousData, restoredAt });

        for (const merged of [
            mergeAppData(restored, remote, { nowIso: restoredAt }),
            mergeAppData(remote, restored, { nowIso: restoredAt }),
        ]) {
            const imported = merged.tasks.find((task) => task.id === 'imported-task');
            expect(imported?.deletedAt).toBe(restoredAt);
            expect(merged.tasks.filter((task) => !task.deletedAt).map((task) => task.id)).toEqual(['task-1']);
        }
    });

    describe('start with a new empty library after the database was unreadable', () => {
        const restoredAt = '2026-04-01T00:00:10.000Z';
        const base = buildAppData();
        const snapshot: AppData = { ...base, settings: {} };
        const empty: AppData = { ...base, tasks: [], settings: {} };
        const server: AppData = {
            ...snapshot,
            tasks: [
                { ...base.tasks[0], title: 'Newer title', updatedAt: '2026-03-31T00:00:00.000Z', rev: 9, revBy: 'other-device' },
                { ...base.tasks[0], id: 'newer-task', title: 'Added after the snapshot', updatedAt: '2026-03-31T00:00:00.000Z', rev: 1, revBy: 'other-device' },
            ],
        };
        const liveTitles = (data: AppData) => data.tasks.filter((task) => !task.deletedAt).map((task) => task.title).sort();

        it('gets everything back from sync alone', () => {
            expect(liveTitles(mergeAppData(empty, server, { nowIso: restoredAt }))).toEqual(['Added after the snapshot', 'Newer title']);
        });

        it('deletes newer tasks on every device when an old snapshot is restored after that sync', () => {
            const afterSync = mergeAppData(empty, server, { nowIso: restoredAt });
            const restored = prepareRestoredBackupDataForSync(snapshot, { previousData: afterSync, restoredAt });
            const nextSync = mergeAppData(restored, server, { nowIso: restoredAt });

            expect(liveTitles(nextSync)).toEqual([base.tasks[0].title]);
            expect(nextSync.tasks.find((task) => task.id === 'newer-task')?.deletedAt).toBe(restoredAt);
        });
    });

    describe('a value that the older backup does not have', () => {
        const restoredAt = '2026-12-23T12:00:00.000Z';
        const reference = {
            sourceId: 'calendar', uid: 'event', sourceName: 'Work', title: 'Trip',
            start: '2026-12-24T09:00:00.000Z', end: '2026-12-24T10:00:00.000Z', allDay: false,
        };
        const at = '2026-12-01T00:00:00.000Z';
        const library = (patch: { task?: Partial<Task>; project?: Partial<Project>; section?: Partial<Section> }): AppData => {
            const base = buildAppData();
            return {
                ...base,
                tasks: [{ ...base.tasks[0], ...patch.task }],
                projects: [{ id: 'project', title: 'Trip', status: 'active', color: '#94a3b8', order: 0, tagIds: [], createdAt: at, updatedAt: at, ...patch.project }],
                sections: [{ id: 'section', projectId: 'project', title: 'Packing', order: 0, createdAt: at, updatedAt: at, ...patch.section }],
                settings: {},
            };
        };

        it.each([
            ['task', 'viewSectionIds', { someday: 'books' }, {}],
            ['task', 'dueReminderLeadMinutes', 30, 0],
            ['task', 'startReminderLeadMinutes', 30, 0],
            ['project', 'viewSectionIds', { someday: 'books' }, {}],
            ['project', 'calendarReference', reference, null],
            ['project', 'perSectionFlow', true, false],
            ['section', 'isSequential', true, false],
        ] as const)('stays removed on every device after the restore (%s %s)', (entity, field, value, removed) => {
            const rows = (data: AppData) => ({ task: data.tasks, project: data.projects, section: data.sections })[entity];
            const valueIn = (data: AppData) => (rows(data)[0] as unknown as Record<string, unknown>)[field];
            const previousData = library({ [entity]: { [field]: value, rev: 4, revBy: 'this-device' } });
            const remote = JSON.parse(JSON.stringify(previousData)) as AppData;

            const restored = prepareRestoredBackupDataForSync(library({}), { previousData, restoredAt });
            const uploaded = JSON.parse(JSON.stringify(restored)) as AppData;

            expect(valueIn(restored)).toEqual(removed);
            expect(valueIn(mergeAppData(restored, remote, { nowIso: restoredAt }))).toEqual(removed);
            expect(valueIn(mergeAppData(remote, uploaded, { nowIso: restoredAt }))).toEqual(removed);
        });

        it('is not added when this device did not have it either', () => {
            const restored = prepareRestoredBackupDataForSync(library({}), { previousData: library({}), restoredAt });
            expect(restored.tasks[0]).not.toHaveProperty('viewSectionIds');
            expect(restored.projects[0]).not.toHaveProperty('calendarReference');
            expect(restored.sections[0]).not.toHaveProperty('isSequential');
        });

        it('does not replace a value that the backup has', () => {
            const backup = library({ task: { viewSectionIds: { waiting: 'calls' }, dueReminderLeadMinutes: 5 } });
            const previousData = library({ task: { viewSectionIds: { someday: 'books' }, dueReminderLeadMinutes: 30 } });
            const restored = prepareRestoredBackupDataForSync(backup, { previousData, restoredAt });
            expect(restored.tasks[0]).toMatchObject({ viewSectionIds: { waiting: 'calls' }, dueReminderLeadMinutes: 5 });
        });
    });

    it('leaves records the restoring device never saw alone (#939)', () => {


        const restoredAt = '2026-04-01T00:00:10.000Z';
        const backup = buildAppData();
        const restored = prepareRestoredBackupDataForSync(backup, { previousData: backup, restoredAt });
        const remote: AppData = {
            ...backup,
            tasks: [
                ...backup.tasks,
                {
                    ...backup.tasks[0],
                    id: 'other-device-task',
                    title: 'Made elsewhere',
                    rev: 2,
                    revBy: 'other-device',
                },
            ],
            settings: {},
        };

        const merged = mergeAppData(restored, remote, { nowIso: restoredAt });

        expect(merged.tasks.find((task) => task.id === 'other-device-task')?.deletedAt).toBeUndefined();
    });

    it('sanitizes hostile attachment paths out of a restored backup (SEC-08)', () => {


        const restoredAt = '2026-04-01T00:00:10.000Z';
        const backup = buildAppData();
        const hostile = {
            id: 'attachment-1',
            kind: 'file' as const,
            title: 'Report',
            uri: 'file:///safe/%252e%252e/secret.txt',
            cloudKey: '../attachments/secret.txt',
            fileHash: 'not-a-digest',
            createdAt: '2026-03-30T12:00:00.000Z',
            updatedAt: '2026-03-30T12:00:00.000Z',
        };
        backup.tasks[0].attachments = [hostile];
        backup.projects[0].attachments = [hostile];

        const restored = prepareRestoredBackupDataForSync(backup, { restoredAt });

        for (const attachments of [restored.tasks[0].attachments, restored.projects[0].attachments]) {

            expect(attachments).toHaveLength(1);
            expect(attachments?.[0].id).toBe('attachment-1');
            expect(attachments?.[0].uri).toBe('');
            expect(attachments?.[0].cloudKey).toBeUndefined();
            expect(attachments?.[0].fileHash).toBeUndefined();
        }
    });

    describe('countActiveRecords', () => {


        const oldFourFieldPredicate = (data: AppData) => ({
            tasks: data.tasks.filter((task) => !task.deletedAt).length,
            projects: data.projects.filter((project) => !project.deletedAt).length,
            sections: data.sections.filter((section) => !section.deletedAt).length,
            areas: data.areas.filter((area) => !area.deletedAt).length,
        });

        it('matches the old hand-written predicate on every field it had, plus counts people', () => {
            const now = '2026-03-30T12:00:00.000Z';
            const data: AppData = {
                ...buildAppData(),
                sections: [
                    { id: 'section-1', projectId: 'project-1', title: 'Live', order: 0, createdAt: now, updatedAt: now },
                    { id: 'section-2', projectId: 'project-1', title: 'Gone', order: 1, createdAt: now, updatedAt: now, deletedAt: now },
                ],
                areas: [
                    { id: 'area-1', name: 'Live area', color: '#000', order: 0, createdAt: now, updatedAt: now },
                    { id: 'area-2', name: 'Gone area', color: '#000', order: 1, createdAt: now, updatedAt: now, deletedAt: now },
                ],
                people: [
                    { id: 'person-1', name: 'Alex', createdAt: now, updatedAt: now },
                    { id: 'person-2', name: 'Departed', createdAt: now, updatedAt: now, deletedAt: now },
                ],
            };

            const result = countActiveRecords(data);

            expect(result).toMatchObject(oldFourFieldPredicate(data));
            expect(result.people).toBe(1);
        });

        it('treats a missing people array as zero, not a crash', () => {
            const data: AppData = { ...buildAppData(), people: undefined as unknown as AppData['people'] };
            expect(countActiveRecords(data).people).toBe(0);
        });
    });
});
