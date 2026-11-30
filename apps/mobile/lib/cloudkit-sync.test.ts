import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppData } from '@mindwtr/core';
import {
    CLOUDKIT_ATTACHMENT_NOT_FOUND_CODE,
    CloudKitAttachmentNotFoundError,
    commitCloudKitChangeToken,
    ensureCloudKitReady,
    fetchCloudKitAttachmentAsset,
    readRemoteCloudKit,
    writeRemoteCloudKit,
} from './cloudkit-sync';
import { logInfo, logWarn } from './app-log';
import { setBackgroundSafeFetchDeadline } from './background-safe-fetch';
import { CLOUDKIT_CHANGE_TOKEN_KEY, CLOUDKIT_TOKEN_RESET_KEY, CLOUDKIT_ZONE_CREATED_KEY } from './sync-constants';

const currentDir = dirname(fileURLToPath(import.meta.url));
const swiftMapperSource = readFileSync(
    resolve(currentDir, '../modules/cloudkit-sync/ios/CloudKitRecordMapper.swift'),
    'utf8',
);
const swiftModuleSource = readFileSync(
    resolve(currentDir, '../modules/cloudkit-sync/ios/CloudKitSyncModule.swift'),
    'utf8',
);
const macosBridgeSource = readFileSync(
    resolve(currentDir, '../../desktop/src-tauri/src/macos_cloudkit_bridge.m'),
    'utf8',
);

const extractSourceBlock = (source: string, pattern: RegExp, label: string): string => {
    const match = source.match(pattern);
    if (!match?.[1]) throw new Error('Missing ' + label + ' field block');
    return match[1];
};

const {
    asyncStorageGetItem,
    asyncStorageRemoveItem,
    asyncStorageSetItem,
    cloudKitSync,
} = vi.hoisted(() => ({
    asyncStorageGetItem: vi.fn(async (_key: string) => null as string | null),
    asyncStorageRemoveItem: vi.fn(async (_key: string) => undefined),
    asyncStorageSetItem: vi.fn(async (_key: string, _value: string) => undefined),
    cloudKitSync: {
        addListener: vi.fn(),
        consumePendingRemoteChange: vi.fn(async () => false),
        deleteRecords: vi.fn(),
        ensureSubscription: vi.fn(async () => undefined),
        ensureZone: vi.fn(async () => undefined),
        fetchAttachmentAsset: vi.fn(),
        fetchAllRecords: vi.fn(),
        fetchChanges: vi.fn(),
        getAccountStatus: vi.fn(async () => 'available'),
        saveRecords: vi.fn(),
    },
}));

vi.mock('expo-modules-core', () => ({
    requireNativeModule: vi.fn(() => cloudKitSync),
}));

vi.mock('@react-native-async-storage/async-storage', () => ({
    default: {
        getItem: asyncStorageGetItem,
        removeItem: asyncStorageRemoveItem,
        setItem: asyncStorageSetItem,
    },
}));

vi.mock('./app-log', () => ({
    logError: vi.fn(async () => undefined),
    logInfo: vi.fn(async () => undefined),
    logWarn: vi.fn(async () => undefined),
}));

type ChangeRecords = Record<string, Array<Record<string, unknown>>>;

const createPendingPromise = <T,>() => new Promise<T>(() => undefined);

describe('CloudKit native field specs', () => {
    it('keeps the native and TypeScript terminal attachment code aligned', () => {
        expect(swiftModuleSource).toContain(`"${CLOUDKIT_ATTACHMENT_NOT_FOUND_CODE}"`);
    });

    it('maps project purgedAt in Swift and macOS CloudKit mappers', () => {
        const swiftProjectFields = extractSourceBlock(
            swiftMapperSource,
            /private static let projectFieldSpecs: \[FieldSpec\] = \[([\s\S]*?)\n    \]/,
            'Swift project',
        );
        const macosProjectFields = extractSourceBlock(
            macosBridgeSource,
            /static const MWFieldSpec kProjectFields\[\] = \{([\s\S]*?)\n\};/,
            'macOS project',
        );

        expect(swiftProjectFields).toContain('purgedAt');
        expect(macosProjectFields).toContain('purgedAt');
    });

    it('maps task and project cancellation timestamps in both native CloudKit mappers', () => {
        const swiftTaskFields = extractSourceBlock(
            swiftMapperSource,
            /private static let taskFieldSpecs: \[FieldSpec\] = \[([\s\S]*?)\n    \]/,
            'Swift task',
        );
        const swiftProjectFields = extractSourceBlock(
            swiftMapperSource,
            /private static let projectFieldSpecs: \[FieldSpec\] = \[([\s\S]*?)\n    \]/,
            'Swift project',
        );
        const macosTaskFields = extractSourceBlock(
            macosBridgeSource,
            /static const MWFieldSpec kTaskFields\[\] = \{([\s\S]*?)\n\};/,
            'macOS task',
        );
        const macosProjectFields = extractSourceBlock(
            macosBridgeSource,
            /static const MWFieldSpec kProjectFields\[\] = \{([\s\S]*?)\n\};/,
            'macOS project',
        );

        expect(swiftTaskFields).toContain('FieldSpec(jsKey: "cancelledAt", ckKey: "cancelledAt", kind: .date)');
        expect(swiftProjectFields).toContain('FieldSpec(jsKey: "cancelledAt", ckKey: "cancelledAt", kind: .date)');
        expect(macosTaskFields).toMatch(/\{"cancelledAt",\s*"cancelledAt",\s*MWFieldKindDate\}/);
        expect(macosProjectFields).toMatch(/\{"cancelledAt",\s*"cancelledAt",\s*MWFieldKindDate\}/);
    });

    it('maps project archive restore metadata in Swift and macOS CloudKit mappers', () => {
        const swiftTaskFields = extractSourceBlock(
            swiftMapperSource,
            /private static let taskFieldSpecs: \[FieldSpec\] = \[([\s\S]*?)\n    \]/,
            'Swift task',
        );
        const swiftSectionFields = extractSourceBlock(
            swiftMapperSource,
            /private static let sectionFieldSpecs: \[FieldSpec\] = \[([\s\S]*?)\n    \]/,
            'Swift section',
        );
        const macosTaskFields = extractSourceBlock(
            macosBridgeSource,
            /static const MWFieldSpec kTaskFields\[\] = \{([\s\S]*?)\n\};/,
            'macOS task',
        );
        const macosSectionFields = extractSourceBlock(
            macosBridgeSource,
            /static const MWFieldSpec kSectionFields\[\] = \{([\s\S]*?)\n\};/,
            'macOS section',
        );

        for (const field of [
            'statusBeforeProjectArchive',
            'completedAtBeforeProjectArchive',
            'isFocusedTodayBeforeProjectArchive',
            'projectArchivedAt',
        ]) {
            expect(swiftTaskFields).toContain(field);
            expect(macosTaskFields).toContain(field);
        }

        for (const field of ['deletedAtBeforeProjectArchive', 'projectArchivedAt']) {
            expect(swiftSectionFields).toContain(field);
            expect(macosSectionFields).toContain(field);
        }
    });
});

describe('cloudkit-sync abort handling', () => {
    beforeEach(() => {
        asyncStorageGetItem.mockReset();
        asyncStorageGetItem.mockResolvedValue(null);
        asyncStorageRemoveItem.mockClear();
        asyncStorageSetItem.mockClear();
        cloudKitSync.addListener.mockClear();
        cloudKitSync.consumePendingRemoteChange.mockClear();
        cloudKitSync.deleteRecords.mockReset();
        cloudKitSync.ensureSubscription.mockReset();
        cloudKitSync.ensureSubscription.mockResolvedValue(undefined);
        cloudKitSync.ensureZone.mockReset();
        cloudKitSync.ensureZone.mockResolvedValue(undefined);
        cloudKitSync.fetchAttachmentAsset.mockReset();
        cloudKitSync.fetchAllRecords.mockReset();
        cloudKitSync.fetchAllRecords.mockResolvedValue([]);
        cloudKitSync.fetchChanges.mockReset();
        cloudKitSync.fetchChanges.mockResolvedValue({ records: {}, deletedIDs: {}, changeToken: 'token-1' });
        cloudKitSync.getAccountStatus.mockReset();
        cloudKitSync.getAccountStatus.mockResolvedValue('available');
        cloudKitSync.saveRecords.mockReset();
        cloudKitSync.saveRecords.mockResolvedValue([]);
    });

    it('rejects CloudKit reads when the sync lifecycle aborts mid-fetch', async () => {
        const controller = new AbortController();
        const abortReason = new Error('Sync lifecycle aborted');
        cloudKitSync.fetchAllRecords.mockImplementation(() => createPendingPromise());

        const promise = readRemoteCloudKit({ signal: controller.signal });
        await vi.waitFor(() => expect(cloudKitSync.fetchAllRecords).toHaveBeenCalled());
        controller.abort(abortReason);

        await expect(promise).rejects.toBe(abortReason);
        expect(cloudKitSync.fetchAllRecords).toHaveBeenCalled();
    });

    it('rejects CloudKit writes when the sync lifecycle aborts mid-save', async () => {
        const controller = new AbortController();
        const abortReason = new Error('Sync lifecycle aborted');
        cloudKitSync.saveRecords.mockImplementation(() => createPendingPromise());

        const promise = writeRemoteCloudKit({
            tasks: [{
                id: 'task-1',
                title: 'Task',
                status: 'inbox',
                tags: [],
                contexts: [],
                createdAt: '2026-05-01T00:00:00.000Z',
                updatedAt: '2026-05-01T00:00:00.000Z',
            }],
            projects: [],
            sections: [],
            areas: [],
            settings: {},
        }, { signal: controller.signal });
        await Promise.resolve();
        controller.abort(abortReason);

        await expect(promise).rejects.toBe(abortReason);
        expect(cloudKitSync.saveRecords).toHaveBeenCalled();
    });

    it('does not start CloudKit setup when the signal is already aborted', async () => {
        const controller = new AbortController();
        controller.abort(new Error('Already cancelled'));

        await expect(ensureCloudKitReady({ signal: controller.signal })).rejects.toThrow('Already cancelled');
        expect(cloudKitSync.ensureZone).not.toHaveBeenCalled();
        expect(cloudKitSync.ensureSubscription).not.toHaveBeenCalled();
    });


    describe('mobile sync wall-clock deadline', () => {
        afterEach(() => {
            setBackgroundSafeFetchDeadline(null);
        });

        it('rejects a native call started after the deadline has already passed', async () => {
            setBackgroundSafeFetchDeadline(Date.now() - 1);

            await expect(ensureCloudKitReady()).rejects.toMatchObject({ name: 'AbortError' });
            expect(cloudKitSync.ensureZone).not.toHaveBeenCalled();
        });

        it('rejects once the deadline passes while a native call is in flight, even though it succeeded', async () => {


            cloudKitSync.ensureZone.mockImplementation(async () => {
                setBackgroundSafeFetchDeadline(Date.now() - 1);
            });

            await expect(ensureCloudKitReady()).rejects.toMatchObject({ name: 'AbortError' });
            expect(cloudKitSync.ensureZone).toHaveBeenCalledTimes(1);
            expect(cloudKitSync.ensureSubscription).not.toHaveBeenCalled();
        });
    });


    it('logs a slow native failure as a timeout whatever language the phone reports it in', async () => {
        vi.useFakeTimers();
        try {
            cloudKitSync.ensureZone.mockImplementation(() => new Promise((_resolve, reject) => {
                setTimeout(() => reject(new Error('Die Verbindung zu iCloud ist fehlgeschlagen.')), 26_000);
            }));

            const promise = ensureCloudKitReady();
            const assertion = expect(promise).rejects.toThrow('fehlgeschlagen');
            await vi.advanceTimersByTimeAsync(26_000);
            await assertion;

            expect(logWarn).toHaveBeenCalledWith('CloudKit operation timed out', expect.objectContaining({
                force: true,
                extra: expect.objectContaining({ operation: 'ensureZone', releaseCheck: 'v1.3.2/cloudkit-op-timeout' }),
            }));
        } finally {
            vi.useRealTimers();
        }
    });

    it('normalizes the stable native attachment absence code without message matching', async () => {
        const nativeError = Object.assign(new Error('native localized text'), {
            code: CLOUDKIT_ATTACHMENT_NOT_FOUND_CODE,
        });
        cloudKitSync.fetchAttachmentAsset.mockRejectedValue(nativeError);

        let thrown: unknown;
        try {
            await fetchCloudKitAttachmentAsset('record-1', 'file://scratch');
        } catch (error) {
            thrown = error;
        }

        expect(thrown).toBeInstanceOf(CloudKitAttachmentNotFoundError);
        expect(thrown).toMatchObject({
            code: CLOUDKIT_ATTACHMENT_NOT_FOUND_CODE,
            message: 'native localized text',
            cause: nativeError,
        });
    });

    it('preserves transient and legacy untyped CloudKit failures', async () => {
        for (const error of [
            Object.assign(new Error('network unavailable'), { code: 'ERR_UNEXPECTED' }),
            Object.assign(new Error('legacy native error'), { code: 1002 }),
        ]) {
            cloudKitSync.fetchAttachmentAsset.mockRejectedValueOnce(error);
            await expect(fetchCloudKitAttachmentAsset('record-1', 'file://scratch')).rejects.toBe(error);
        }
    });
});

describe('cloudkit-sync change token and purge invariants', () => {


    const storage = new Map<string, string>();

    const makeTask = (id: string, overrides: Record<string, unknown> = {}) => ({
        id,
        title: `Task ${id}`,
        status: 'inbox',
        tags: [],
        contexts: [],
        createdAt: '2026-05-01T00:00:00.000Z',
        updatedAt: '2026-05-01T00:00:00.000Z',
        ...overrides,
    });

    const makeAppData = (overrides: Partial<AppData> = {}): AppData => ({
        tasks: [makeTask('task-1')],
        projects: [],
        sections: [],
        areas: [],
        settings: {},
        ...overrides,
    } as unknown as AppData);

    beforeEach(async () => {
        await commitCloudKitChangeToken();
        storage.clear();
        storage.set(CLOUDKIT_TOKEN_RESET_KEY, '1');
        asyncStorageGetItem.mockReset();
        asyncStorageGetItem.mockImplementation(async (key: string) => storage.get(key) ?? null);
        asyncStorageSetItem.mockReset();
        asyncStorageSetItem.mockImplementation(async (key: string, value: string) => {
            storage.set(key, value);
        });
        asyncStorageRemoveItem.mockReset();
        asyncStorageRemoveItem.mockImplementation(async (key: string) => {
            storage.delete(key);
        });
        cloudKitSync.deleteRecords.mockReset();
        cloudKitSync.deleteRecords.mockResolvedValue(true);
        cloudKitSync.ensureZone.mockClear();
        cloudKitSync.fetchAllRecords.mockReset();
        cloudKitSync.fetchAllRecords.mockResolvedValue([]);
        cloudKitSync.fetchChanges.mockReset();
        cloudKitSync.saveRecords.mockReset();
        cloudKitSync.saveRecords.mockResolvedValue([]);
    });

    const tokenAwareChanges = (changes: Record<string, { records?: ChangeRecords; deletedIDs?: Record<string, string[]>; changeToken: string }>) => {
        cloudKitSync.fetchChanges.mockImplementation(async (token: string | null) => {
            const change = changes[token ?? 'none'];
            if (!change) throw new Error('unexpected change token ' + String(token));
            return { records: change.records ?? {}, deletedIDs: change.deletedIDs ?? {}, changeToken: change.changeToken };
        });
    };

    const rereadLines = () => vi.mocked(logInfo).mock.calls
        .filter(([message]) => message === 'CloudKit re-read changes that an earlier read did not keep');

    it('does not report a re-read when the earlier uncommitted read found no changes', async () => {
        storage.set(CLOUDKIT_CHANGE_TOKEN_KEY, 'token-1');
        tokenAwareChanges({ 'token-1': { changeToken: 'token-1b' } });
        vi.mocked(logInfo).mockClear();

        expect(await readRemoteCloudKit()).toBeNull();
        expect(await readRemoteCloudKit()).toBeNull();

        expect(cloudKitSync.fetchChanges).toHaveBeenCalledTimes(2);
        expect(rereadLines()).toHaveLength(0);
    });

    it('reports a re-read once when an uncommitted read that returned records is read again', async () => {
        storage.set(CLOUDKIT_CHANGE_TOKEN_KEY, 'token-1');
        tokenAwareChanges({ 'token-1': { records: { MindwtrTask: [{ id: 'native-task' }] }, changeToken: 'token-2' } });
        vi.mocked(logInfo).mockClear();

        await readRemoteCloudKit();
        await readRemoteCloudKit();

        expect(rereadLines()).toHaveLength(1);
    });

    const savedSettingsRecord = () => {
        const call = cloudKitSync.saveRecords.mock.calls.find(([recordType]) => recordType === 'MindwtrSettings');
        return (JSON.parse(call?.[1] ?? '[]') as Array<Record<string, unknown>>)[0];
    };

    it('treats its own settings record in the post-upload changes as its own upload', async () => {
        storage.set(CLOUDKIT_CHANGE_TOKEN_KEY, 'token-1');
        cloudKitSync.fetchChanges
            .mockResolvedValueOnce({ records: {}, deletedIDs: {}, changeToken: 'token-2' })
            .mockImplementationOnce(async () => ({
                records: { MindwtrSettings: [{ ...savedSettingsRecord() }] },
                deletedIDs: {},
                changeToken: 'token-3',
            }));

        await readRemoteCloudKit();
        await writeRemoteCloudKit(makeAppData({ tasks: [], settings: { theme: 'dark' } } as unknown as Partial<AppData>));
        await commitCloudKitChangeToken();

        expect(savedSettingsRecord()).toMatchObject({ id: 'settings', updatedAt: expect.any(String) });
        expect(storage.get(CLOUDKIT_CHANGE_TOKEN_KEY)).toBe('token-3');
    });

    it('keeps the read token when another device saved settings between the read and the upload', async () => {
        storage.set(CLOUDKIT_CHANGE_TOKEN_KEY, 'token-1');
        cloudKitSync.fetchChanges
            .mockResolvedValueOnce({ records: {}, deletedIDs: {}, changeToken: 'token-2' })
            .mockImplementationOnce(async () => ({
                records: { MindwtrSettings: [{ ...savedSettingsRecord(), updatedAt: '2000-01-01T00:00:00.000Z' }] },
                deletedIDs: {},
                changeToken: 'token-3',
            }));

        await readRemoteCloudKit();
        await writeRemoteCloudKit(makeAppData({ tasks: [], settings: { theme: 'dark' } } as unknown as Partial<AppData>));
        await commitCloudKitChangeToken();

        expect(storage.get(CLOUDKIT_CHANGE_TOKEN_KEY)).toBe('token-2');
    });

    it('reads every record once after the upgrade even when the saved token is already past them', async () => {
        storage.delete(CLOUDKIT_TOKEN_RESET_KEY);
        storage.set(CLOUDKIT_CHANGE_TOKEN_KEY, 'token-past-missed-records');
        tokenAwareChanges({
            'token-past-missed-records': { changeToken: 'token-current' },
            'token-current': { changeToken: 'token-current' },
        });
        cloudKitSync.fetchAllRecords.mockImplementation(async (recordType: string) => (
            recordType === 'MindwtrTask' ? [makeTask('missed-native-task')] : []
        ));

        const upgradeRead = await readRemoteCloudKit();
        expect(upgradeRead?.tasks.map((task) => task.id)).toEqual(['missed-native-task']);
        expect(cloudKitSync.fetchChanges).not.toHaveBeenCalledWith(null);
        await commitCloudKitChangeToken();

        expect(storage.get(CLOUDKIT_CHANGE_TOKEN_KEY)).toBe('token-current');
        expect(storage.get(CLOUDKIT_TOKEN_RESET_KEY)).toBe('1');
        cloudKitSync.fetchAllRecords.mockClear();
        expect(await readRemoteCloudKit()).toBeNull();
        expect(cloudKitSync.fetchAllRecords).not.toHaveBeenCalled();
    });

    it('keeps the one-time full read pending until a sync cycle commits it', async () => {
        storage.delete(CLOUDKIT_TOKEN_RESET_KEY);
        storage.set(CLOUDKIT_CHANGE_TOKEN_KEY, 'token-past-missed-records');
        tokenAwareChanges({
            'token-past-missed-records': { changeToken: 'token-current' },
        });
        cloudKitSync.fetchAllRecords.mockImplementation(async (recordType: string) => (
            recordType === 'MindwtrTask' ? [makeTask('missed-native-task')] : []
        ));

        await readRemoteCloudKit();
        const retriedRead = await readRemoteCloudKit();

        expect(retriedRead?.tasks.map((task) => task.id)).toEqual(['missed-native-task']);
        expect(storage.has(CLOUDKIT_TOKEN_RESET_KEY)).toBe(false);
        expect(storage.get(CLOUDKIT_CHANGE_TOKEN_KEY)).toBe('token-past-missed-records');
    });

    it('reads again from the saved token when a read was never committed, so a discarded activation read cannot hide remote records', async () => {
        storage.set(CLOUDKIT_CHANGE_TOKEN_KEY, 'token-1');
        tokenAwareChanges({
            'token-1': { records: { MindwtrTask: [{ id: 'native-task' }] }, changeToken: 'token-2' },
            'token-2': { changeToken: 'token-2' },
        });
        cloudKitSync.fetchAllRecords.mockImplementation(async (recordType: string) => (
            recordType === 'MindwtrTask' ? [makeTask('native-task')] : []
        ));

        const discardedProbeRead = await readRemoteCloudKit();
        expect(discardedProbeRead?.tasks.map((task) => task.id)).toEqual(['native-task']);
        expect(storage.get(CLOUDKIT_CHANGE_TOKEN_KEY)).toBe('token-1');

        const cycleRead = await readRemoteCloudKit();
        expect(cycleRead?.tasks.map((task) => task.id)).toEqual(['native-task']);

        await commitCloudKitChangeToken();
        expect(storage.get(CLOUDKIT_CHANGE_TOKEN_KEY)).toBe('token-2');
        expect(await readRemoteCloudKit()).toBeNull();
    });

    it('keeps the read token when another device changed a record between the read and the upload', async () => {
        const task = makeTask('task-1', { rev: 3, updatedAt: '2026-05-02T00:00:00.000Z' });
        storage.set(CLOUDKIT_CHANGE_TOKEN_KEY, 'token-1');
        tokenAwareChanges({
            'token-1': { records: { MindwtrTask: [task] }, changeToken: 'token-2' },
            'token-2': {
                records: { MindwtrTask: [task, makeTask('foreign-task', { rev: 1 })] },
                changeToken: 'token-3',
            },
        });
        cloudKitSync.fetchAllRecords.mockImplementation(async (recordType: string) => (
            recordType === 'MindwtrTask' ? [task] : []
        ));

        await readRemoteCloudKit();
        await writeRemoteCloudKit(makeAppData({ tasks: [task] } as unknown as Partial<AppData>));
        expect(storage.get(CLOUDKIT_CHANGE_TOKEN_KEY)).not.toBe('token-3');
        await commitCloudKitChangeToken();

        expect(cloudKitSync.fetchChanges).toHaveBeenLastCalledWith('token-2');
        expect(storage.get(CLOUDKIT_CHANGE_TOKEN_KEY)).toBe('token-2');
    });

    it('keeps the read token when another device deleted a record between the read and the upload', async () => {
        storage.set(CLOUDKIT_CHANGE_TOKEN_KEY, 'token-1');
        cloudKitSync.fetchChanges.mockImplementationOnce(async () => ({ records: {}, deletedIDs: {}, changeToken: 'token-1' }))
            .mockImplementationOnce(async () => ({ records: {}, deletedIDs: { MindwtrTask: ['foreign-task'] }, changeToken: 'token-2' }));

        await readRemoteCloudKit();
        await writeRemoteCloudKit(makeAppData());
        expect(storage.get(CLOUDKIT_CHANGE_TOKEN_KEY)).not.toBe('token-2');
        await commitCloudKitChangeToken();

        expect(storage.get(CLOUDKIT_CHANGE_TOKEN_KEY)).toBe('token-1');
    });

    it('advances past its own upload when the only changes after the read are the records it wrote', async () => {
        const task = makeTask('task-1', { rev: 4, updatedAt: '2026-05-03T00:00:00.000Z' });
        storage.set(CLOUDKIT_CHANGE_TOKEN_KEY, 'token-1');
        tokenAwareChanges({
            'token-1': { changeToken: 'token-2' },
            'token-2': {
                records: {
                    MindwtrTask: [task],
                    MindwtrAttachment: [{ id: 'attachment-record' }],
                },
                deletedIDs: { MindwtrTask: ['task-purged'] },
                changeToken: 'token-3',
            },
        });

        await readRemoteCloudKit();
        await writeRemoteCloudKit(makeAppData({
            tasks: [task, makeTask('task-purged', { deletedAt: '2026-05-02T00:00:00.000Z', purgedAt: '2026-05-03T00:00:00.000Z' })],
        } as unknown as Partial<AppData>));
        await commitCloudKitChangeToken();

        expect(storage.get(CLOUDKIT_CHANGE_TOKEN_KEY)).toBe('token-3');
    });

    it('keeps the change token unchanged when a save reports conflicts', async () => {
        storage.set(CLOUDKIT_CHANGE_TOKEN_KEY, 'token-1');
        cloudKitSync.saveRecords.mockResolvedValue(['task-1']);
        cloudKitSync.fetchChanges.mockResolvedValue({ records: {}, deletedIDs: {}, changeToken: 'token-2' });

        await writeRemoteCloudKit(makeAppData());


        expect(storage.get(CLOUDKIT_CHANGE_TOKEN_KEY)).toBe('token-1');
        expect(cloudKitSync.fetchChanges).not.toHaveBeenCalled();
    });

    it('recreates a deleted zone on read and reads it in full instead of reusing the stale token', async () => {
        storage.set(CLOUDKIT_CHANGE_TOKEN_KEY, 'token-1');
        storage.set(CLOUDKIT_ZONE_CREATED_KEY, '1');
        cloudKitSync.fetchChanges
            .mockRejectedValueOnce(Object.assign(new Error('zone gone'), { code: 'ERR_CLOUDKIT_ZONE_GONE' }))
            .mockResolvedValueOnce({ records: {}, deletedIDs: {}, changeToken: 'token-fresh' });

        const remote = await readRemoteCloudKit();

        expect(cloudKitSync.ensureZone).toHaveBeenCalledTimes(1);
        expect(cloudKitSync.fetchAllRecords).toHaveBeenCalled();
        expect(remote).not.toBeNull();

        expect(cloudKitSync.fetchChanges).toHaveBeenLastCalledWith(null);
        expect(storage.has(CLOUDKIT_CHANGE_TOKEN_KEY)).toBe(false);
        await commitCloudKitChangeToken();
        expect(storage.get(CLOUDKIT_CHANGE_TOKEN_KEY)).toBe('token-fresh');
        expect(storage.get(CLOUDKIT_ZONE_CREATED_KEY)).toBe('1');
    });

    it('recreates a deleted zone on write and retries the save once', async () => {
        storage.set(CLOUDKIT_CHANGE_TOKEN_KEY, 'token-1');
        storage.set(CLOUDKIT_ZONE_CREATED_KEY, '1');
        cloudKitSync.saveRecords
            .mockRejectedValueOnce(Object.assign(new Error('zone gone'), { code: 'ERR_CLOUDKIT_ZONE_GONE' }))
            .mockResolvedValue([]);
        cloudKitSync.fetchChanges.mockResolvedValue({ records: {}, deletedIDs: {}, changeToken: 'token-2' });

        await writeRemoteCloudKit(makeAppData());

        expect(cloudKitSync.ensureZone).toHaveBeenCalledTimes(1);
        expect(cloudKitSync.saveRecords.mock.calls.length).toBeGreaterThanOrEqual(2);
        await commitCloudKitChangeToken();
        expect(storage.get(CLOUDKIT_CHANGE_TOKEN_KEY)).toBe('token-2');
    });

    it('advances the change token after a clean save', async () => {
        storage.set(CLOUDKIT_CHANGE_TOKEN_KEY, 'token-1');
        cloudKitSync.saveRecords.mockResolvedValue([]);
        cloudKitSync.fetchChanges.mockResolvedValue({ records: {}, deletedIDs: {}, changeToken: 'token-2' });

        await writeRemoteCloudKit(makeAppData());

        expect(cloudKitSync.fetchChanges).toHaveBeenCalledWith('token-1');
        expect(storage.get(CLOUDKIT_CHANGE_TOKEN_KEY)).toBe('token-1');
        await commitCloudKitChangeToken();
        expect(storage.get(CLOUDKIT_CHANGE_TOKEN_KEY)).toBe('token-2');
    });

    it('forwards task and project cancellation timestamps to the native writer', async () => {
        const cancelledAt = '2026-09-07T12:00:00.000Z';
        cloudKitSync.fetchChanges.mockResolvedValue({ records: {}, deletedIDs: {} });

        await writeRemoteCloudKit(makeAppData({
            tasks: [makeTask('task-cancelled', { status: 'archived', cancelledAt })],
            projects: [{
                id: 'project-cancelled',
                title: 'Cancelled project',
                status: 'archived',
                color: '#6B7280',
                order: 0,
                tagIds: [],
                createdAt: cancelledAt,
                updatedAt: cancelledAt,
                cancelledAt,
            }],
        } as unknown as Partial<AppData>));

        const taskPayload = cloudKitSync.saveRecords.mock.calls
            .find(([recordType]) => recordType === 'MindwtrTask')?.[1];
        const projectPayload = cloudKitSync.saveRecords.mock.calls
            .find(([recordType]) => recordType === 'MindwtrProject')?.[1];
        expect(JSON.parse(taskPayload)).toMatchObject([{ id: 'task-cancelled', cancelledAt }]);
        expect(JSON.parse(projectPayload)).toMatchObject([{ id: 'project-cancelled', cancelledAt }]);
    });

    it('deletes only purged records from CloudKit', async () => {
        cloudKitSync.saveRecords.mockResolvedValue([]);
        cloudKitSync.fetchChanges.mockResolvedValue({ records: {}, deletedIDs: {} });

        await writeRemoteCloudKit(makeAppData({
            tasks: [
                makeTask('task-live'),
                makeTask('task-deleted', { deletedAt: '2026-05-02T00:00:00.000Z' }),
                makeTask('task-purged', { deletedAt: '2026-05-02T00:00:00.000Z', purgedAt: '2026-05-03T00:00:00.000Z' }),
            ],
            projects: [
                { id: 'project-live', title: 'Live' },
                { id: 'project-purged', title: 'Purged', purgedAt: '2026-05-03T00:00:00.000Z' },
            ],
        } as unknown as Partial<AppData>));

        expect(cloudKitSync.deleteRecords).toHaveBeenCalledTimes(2);
        expect(cloudKitSync.deleteRecords).toHaveBeenCalledWith('MindwtrTask', ['task-purged']);
        expect(cloudKitSync.deleteRecords).toHaveBeenCalledWith('MindwtrProject', ['project-purged']);
    });

    it('clears an expired change token and falls back to a full fetch', async () => {
        storage.set(CLOUDKIT_CHANGE_TOKEN_KEY, 'stale-token');
        cloudKitSync.fetchChanges.mockResolvedValue({ records: {}, deletedIDs: {}, tokenExpired: true });

        const result = await readRemoteCloudKit();

        expect(cloudKitSync.fetchChanges).toHaveBeenCalledWith('stale-token');
        expect(storage.has(CLOUDKIT_CHANGE_TOKEN_KEY)).toBe(false);
        expect(cloudKitSync.fetchAllRecords).toHaveBeenCalled();
        expect(result).not.toBeNull();
    });

    it('returns null without a full fetch when the incremental fetch reports no changes', async () => {
        storage.set(CLOUDKIT_CHANGE_TOKEN_KEY, 'token-1');
        cloudKitSync.fetchChanges.mockResolvedValue({
            records: { MindwtrTask: [] },
            deletedIDs: { MindwtrTask: [] },
            changeToken: 'token-2',
        });

        const result = await readRemoteCloudKit();

        expect(result).toBeNull();
        expect(cloudKitSync.fetchAllRecords).not.toHaveBeenCalled();
        await commitCloudKitChangeToken();
        expect(storage.get(CLOUDKIT_CHANGE_TOKEN_KEY)).toBe('token-2');
    });
});
