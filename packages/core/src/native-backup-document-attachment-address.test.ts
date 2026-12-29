import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CACHE, createMemoryFileSystem, createMemoryStorage, createRecordingLog, DOCUMENTS, MANAGED } from './__fixtures__/mobile-attachment-fakes';
import { serializeBackupData } from './backup-transfer';
import { consoleLogger, setLogger, type LogPayload } from './logger';
import { createMobileAttachmentBackends } from './mobile-attachment-backends';
import { createMobileAttachmentCommon } from './mobile-attachment-common';
import { findPendingAttachmentUploads } from './sync-helpers';
import { createMobileAttachmentFiles } from './mobile-attachment-files';
import { buildNativeBackupDocumentResult, commitNativeBackupDocument, prepareNativeBackupDocument } from './native-backup-document';
import { loadNativeRequestReceipts, NativeReceiptSqliteAdapter, resetNativeRequestReceipts } from './native-request-receipts';
import { openScratchSqlite } from './screen-parity.replay';
import { SqliteAdapter } from './sqlite-adapter';
import { resetForTests, setStorageAdapter, useTaskStore } from './store';
import type { AppData, Attachment, Project, Task } from './types';

const AT = '2026-12-01T12:00:00.000Z';
const NAME = 'data.2026-12-01T12-00-00.000.snapshot.json';
const BASE_URL = 'http://127.0.0.1:9/Mindwtr';
const PRIVATE = new TextEncoder().encode('made-up private bytes');
const OWNED = new TextEncoder().encode('made-up attachment bytes');
const PICKED = 'content://com.android.providers.downloads.documents/document/42';
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const file = (uri: string, extra: Partial<Attachment> = {}): Attachment => ({ id: 'att-1', kind: 'file', title: 'report.pdf', uri,
    localStatus: 'available', createdAt: AT, updatedAt: AT, ...extra });
const task = (id: string, extra: Partial<Task> = {}): Task => ({ id, title: id, status: 'next', contexts: [], tags: [],
    createdAt: AT, updatedAt: AT, rev: 1, ...extra });
const project = (id: string, extra: Partial<Project> = {}): Project => ({ id, title: id, status: 'active', color: '#000000', order: 0,
    tagIds: [], createdAt: AT, updatedAt: AT, rev: 1, ...extra });
const library = (tasks: Task[] = [], projects: Project[] = []): AppData => ({ tasks: [task('other'), ...tasks], projects,
    sections: [], areas: [], people: [], settings: { language: 'en' } });

const label = (key: string) => key;
const resources: { close: () => void; directory: string }[] = [];
const temporaryRoot = fileURLToPath(new URL('../../../.orchestrator/tmp/', import.meta.url));

async function openDevice(current: AppData) {
    mkdirSync(temporaryRoot, { recursive: true });
    const directory = mkdtempSync(join(temporaryRoot, 'attachment-address-'));
    const sql = openScratchSqlite(join(directory, 'document.sqlite'));
    resources.push({ close: sql.close, directory });
    await new SqliteAdapter(sql.client).saveData(clone(current));
    resetNativeRequestReceipts();
    await loadNativeRequestReceipts(sql.client, { durableCommands: ['backupDocument'] });
    const adapter = new NativeReceiptSqliteAdapter(sql.client, { rejectConcurrentWrites: true });
    setStorageAdapter(adapter);
    useTaskStore.setState({ persistenceFailure: null, isLoading: false, editLockCount: 0, error: null,
        tasks: [], projects: [], sections: [], areas: [], people: [], settings: {},
        _allTasks: [], _allProjects: [], _allSections: [], _allAreas: [], _allPeople: [],
        _tasksById: new Map(), _projectsById: new Map(), _sectionsById: new Map(), _areasById: new Map(), _peopleById: new Map(),
        lastDataChangeAt: 0 });
    await useTaskStore.getState().fetchData({ throwOnError: true, recoveryLoad: true });

    const memory = createMemoryFileSystem();
    const { storage } = createMemoryStorage();
    const { log } = createRecordingLog();
    const uploads: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
        const method = init?.method ?? 'GET';
        if (method === 'PUT') uploads.push(new TextDecoder().decode(await new Response(init?.body).arrayBuffer()));
        return new Response(null, { status: method === 'PUT' || method === 'MKCOL' ? 201 : 404 });
    }));
    const files = createMobileAttachmentFiles({ fs: memory.fs, storage, log, getSecureConfigValue: async () => null, fetch,
        dropboxAuth: { getValidAccessToken: async () => 'token', forceRefreshAccessToken: async () => 'token' }, core: { isSandboxMode: () => false } });
    const installer = {} as never;
    const common = createMobileAttachmentCommon({ fs: memory.fs, files, crypto: {} as never,
        encryption: { logSyncEncryptionEvent: async () => undefined, getSyncEncryptionStatus: async () => ({ state: 'off' }) },
        installer, installerMayBeMissing: () => false, timersPaused: () => true, uploads: { createUploadTask: () => null } });
    const backends = createMobileAttachmentBackends({ fs: memory.fs, files, common, installer, log, core: { withRetry: (operation) => operation() } });

    let operation = 0;
    const loadReply = async (mode: 'replace' | 'merge' | 'restore', text: string) => {
        operation += 1;
        const id = `${operation}1111111-1111-4111-8111-111111111111`;
        const prepared = await prepareNativeBackupDocument(adapter, { requestId: id, mode, snapshotName: NAME, text,
            metadata: { fileName: 'backup.json', lastModified: Date.parse(AT), appVersion: '1.4.1' } });
        const reply = await commitNativeBackupDocument(adapter, { id, sha256: 'a'.repeat(64), byteCount: 420 }, prepared.planJSON, NAME,
            { getLocalAttachmentPresence: files.getLocalAttachmentPresence });
        return { recovery: prepared.recoveryJSON, reply };
    };
    const load = async (mode: 'replace' | 'merge' | 'restore', text: string) => (await loadReply(mode, text)).recovery;
    const settings = async () => (await adapter.getData()).settings;
    const attachment = async () => {
        const data = await adapter.getData();
        return [...data.tasks, ...data.projects].flatMap((owner) => owner.attachments ?? []).find((item) => item.id === 'att-1');
    };
    const sync = async () => {
        const config = { url: `${BASE_URL}/data.json`, username: 'user', password: 'pw' };
        const data = await adapter.getData();
        const prepared = await backends.syncWebdavAttachments(data, config, BASE_URL, undefined, { phase: 'prepare' });
        await backends.syncWebdavAttachments(prepared || data, config, BASE_URL);
        return uploads;
    };
    const pendingUploads = async () => findPendingAttachmentUploads(await adapter.getData());
    return { memory, load, loadReply, settings, attachment, pendingUploads, sync };
}

afterEach(() => {
    vi.unstubAllGlobals();
    setLogger(consoleLogger);
    resetForTests(); resetNativeRequestReceipts();
    for (const resource of resources.splice(0).reverse()) { resource.close(); rmSync(resource.directory, { recursive: true, force: true }); }
});

const outside = [
    ['a file of the app outside the attachments folder', `${DOCUMENTS}SQLite/mindwtr.db`, `${DOCUMENTS}SQLite/mindwtr.db`],
    ['a file of the app cache', `${CACHE}exports/log.txt`, `${CACHE}exports/log.txt`],
    ['a content address', PICKED, PICKED],
    ['a query that names the attachments folder', `${DOCUMENTS}logs/mindwtr.log`, `${DOCUMENTS}logs/mindwtr.log?/attachments/a.pdf`],
    ['an encoded path out of the attachments folder', `${DOCUMENTS}SQLite/mindwtr.db`, `${MANAGED}..%2FSQLite%2Fmindwtr.db`],
    ['a path without a scheme', `${DOCUMENTS}SQLite/mindwtr.db`, `${DOCUMENTS.slice(7)}SQLite/mindwtr.db`],
    ['a path that starts with two slashes', `${DOCUMENTS}SQLite/mindwtr.db`, '//host/share/attachments/a.pdf'],
    ['a file address that starts with two slashes', `${DOCUMENTS}SQLite/mindwtr.db`, 'file:////host/share/attachments/a.pdf'],
    ['another spelling of the scheme', `${DOCUMENTS}logs/mindwtr.log`, `FILE${DOCUMENTS.slice(4)}logs/mindwtr.log`],
] as const;

describe('attachment addresses in a backup file that the user picked', () => {
    for (const mode of ['replace', 'merge'] as const) {
        it.each(outside)(`${mode}: a sync uploads nothing for %s`, async (_label, stored, uri) => {
            for (const incoming of [library([task('new', { attachments: [file(uri)] })]), library([], [project('new', { attachments: [file(uri)] })])]) {
                const device = await openDevice(library());
                device.memory.put(stored, PRIVATE);
                if (uri !== stored) device.memory.put(uri, PRIVATE);
                await device.load(mode, serializeBackupData(incoming));

                expect(await device.sync()).toEqual([]);
                expect(device.memory.read(`${MANAGED}att-1.pdf`)).toBeUndefined();
                expect(await device.attachment()).toMatchObject({ title: 'report.pdf', uri: '', localStatus: 'missing' });
                expect(await device.pendingUploads()).toEqual([]);
            }
        });

        it(`${mode}: a newer record in the backup does not replace the address that this device has`, async () => {
            const device = await openDevice(library([task('mine', { attachments: [file(`${MANAGED}att-1.pdf`)] })]));
            device.memory.put(`${MANAGED}att-1.pdf`, OWNED);
            device.memory.put(`${DOCUMENTS}SQLite/mindwtr.db`, PRIVATE);
            const later = '2026-12-02T12:00:00.000Z';
            await device.load(mode, serializeBackupData(library([task('mine', { rev: 9, updatedAt: later,
                attachments: [file(`${DOCUMENTS}SQLite/mindwtr.db`, { updatedAt: later })] })])));

            expect(await device.attachment()).toMatchObject({ uri: `${MANAGED}att-1.pdf`, localStatus: 'available' });
            expect(await device.sync()).toEqual([new TextDecoder().decode(OWNED)]);
        });

        it.each([['empty', library()], ['full', library([task('mine', { attachments: [file(`${MANAGED}att-1.pdf`)] })])]])(
            `${mode}: the user's own backup keeps its file on this device (%s library)`, async (_label, current) => {
                const device = await openDevice(current);
                device.memory.put(`${MANAGED}att-1.pdf`, OWNED);
                await device.load(mode, serializeBackupData(library([task('mine', { attachments: [file(`${MANAGED}att-1.pdf`)] })])));

                expect(await device.attachment()).toMatchObject({ uri: `${MANAGED}att-1.pdf`, localStatus: 'available' });
                expect(await device.sync()).toEqual([new TextDecoder().decode(OWNED)]);
            });

        it.each([`${DOCUMENTS}audio-captures/note.m4a`, `${CACHE}audio-captures/note.m4a`])(
            `${mode}: an old voice note keeps its recording when the library no longer has the task (%s)`, async (uri) => {
                const device = await openDevice(library());
                device.memory.put(uri, OWNED);
                await device.load(mode, serializeBackupData(library([task('mine', { attachments: [file(uri)] })])));

                expect(await device.attachment()).toMatchObject({ uri, localStatus: 'available' });
                expect(await device.sync()).toEqual([new TextDecoder().decode(OWNED)]);
            });

        it.each([PICKED, `${CACHE}DocumentPicker/report.pdf`, `${DOCUMENTS}audio-captures/note.wav`])(
            `${mode}: an old address that this device already has still moves into the attachments folder (%s)`, async (uri) => {
                const mine = library([task('mine', { attachments: [file(uri)] })]);
                const device = await openDevice(mine);
                device.memory.put(uri, OWNED);
                await device.load(mode, serializeBackupData(mine));

                expect(await device.attachment()).toMatchObject({ uri, localStatus: 'available' });
                expect(await device.sync()).toEqual([new TextDecoder().decode(OWNED)]);
            });

        it.each([['file:///var/mobile/Containers/Data/Application/0A/Documents/attachments/att-1.pdf', true], ['https://example.com/report.pdf', true],
            ['/home/user/Documents/report.pdf', false], ['C:\\Users\\user\\report.pdf', false]] as const)(
            `${mode}: a file of another device stays in the list and waits for the cloud copy (%s)`, async (uri, addressKept) => {
                const device = await openDevice(library());
                await device.load(mode, serializeBackupData(library([task('new', { attachments: [file(uri, { cloudKey: 'attachments/att-1.pdf' })] })])));
                expect(await device.attachment()).toMatchObject({ uri: addressKept ? uri : '', cloudKey: 'attachments/att-1.pdf' });
            });
    }

    it('says in the restore result that server addresses of the backup were not used, without naming them', async () => {
        const device = await openDevice(library());
        const restored = async (mode: 'replace' | 'merge' | 'restore', settings: AppData['settings']) => {
            const { reply } = await device.loadReply(mode, serializeBackupData({ ...library(), settings }));
            expect(Object.keys(reply).sort()).toEqual(['added', 'operation', 'snapshotName', 'updated', 'version']);
            return [buildNativeBackupDocumentResult(reply, label).message, buildNativeBackupDocumentResult(reply, label).message];
        };
        const withServer = { language: 'en', ai: { baseUrl: 'https://from-the-file.example/v1' } } as const;
        for (const message of await restored('replace', withServer)) {
            expect(message).toBe('settings.backupMobile.backupRestoredWithSnapshot\nsettings.backupMobile.serverAddressesNotUsed');
        }
        expect(await restored('replace', { language: 'en' })).toEqual(Array(2).fill('settings.backupMobile.backupRestoredWithSnapshot'));
        expect(await restored('restore', withServer)).toEqual(Array(2).fill('settings.backupMobile.recoverySnapshotRestored'));
        expect((await restored('merge', withServer)).join()).not.toContain('serverAddressesNotUsed');
        expect((await device.settings()).ai?.baseUrl).toBeUndefined();
    });

    it('keeps a cloud copy and a link when the address goes', async () => {
        const device = await openDevice(library());
        const link: Attachment = { id: 'link-1', kind: 'link', title: 'Site', uri: 'https://example.com', createdAt: AT, updatedAt: AT };
        await device.load('replace', serializeBackupData(library([task('new', {
            attachments: [file(PICKED, { cloudKey: 'attachments/att-1.pdf' }), link] })])));
        expect(await device.attachment()).toMatchObject({ uri: '', cloudKey: 'attachments/att-1.pdf', localStatus: 'missing' });
        expect(useTaskStore.getState()._allTasks.find((item) => item.id === 'new')?.attachments).toContainEqual(expect.objectContaining({ id: 'link-1', uri: 'https://example.com' }));
    });

    it('takes an Undo back to the old address, because the app wrote that snapshot', async () => {
        const device = await openDevice(library([task('mine', { attachments: [file(PICKED)] })]));
        device.memory.put(PICKED, OWNED);
        const recovery = await device.load('replace', serializeBackupData(library()));
        await device.load('restore', recovery!);

        expect(await device.attachment()).toMatchObject({ uri: PICKED, localStatus: 'available' });
        expect(await device.sync()).toEqual([new TextDecoder().decode(OWNED)]);
    });

    it('logs how many addresses it dropped and no address', async () => {
        const lines: LogPayload[] = [];
        setLogger((payload) => { lines.push(payload); });
        const device = await openDevice(library());
        await device.load('merge', serializeBackupData(library([task('new', { attachments: [file(PICKED)] })])));
        const line = lines.find((entry) => entry.context?.releaseCheck === 'v1.4.2/backup-attachment-address');
        expect(line?.context).toMatchObject({ count: 1 });
        expect(JSON.stringify(line)).not.toContain('content:');
    });
});
