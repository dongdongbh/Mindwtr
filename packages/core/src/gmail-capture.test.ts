import { DOMParser } from '@xmldom/xmldom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPendingSave, resetForTests, setStorageAdapter, useTaskStore } from './store';
import { runSyncStoreSave } from './store-write-gate';
import {
    createGmailCaptureRuntime, gmailCaptureIdFor,
    type GmailCaptureConfig, type GmailCaptureTransport, type GmailCaptureController,
} from './gmail-capture';
import { createGmailCaptureTransport } from './gmail-capture-transport';
import type { GmailReceiptConfig } from './gmail-receipt-store';
import { getTranslationsSync, loadTranslations } from './i18n/i18n-loader';
import sharedMessages from './__fixtures__/gmail-capture/messages.json';

const config = (): GmailCaptureConfig => ({
    available: true, connected: true, account: 'designated@example.test', accountId: 'mailbox', labelId: 'label', enabled: true,
});
const deferred = <T>() => {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => { resolve = done; });
    return { promise, resolve };
};
const transport = (): GmailCaptureTransport => ({
    status: vi.fn(async () => config()),
    connect: vi.fn(async () => ({ ...config(), enabled: false })),
    cancel: vi.fn(async () => undefined),
    labels: vi.fn(async () => [{ id: 'label', name: 'Mindwtr' }]),
    configure: vi.fn(async (labelId, enabled) => ({ ...config(), labelId, enabled })),
    disconnect: vi.fn(async () => ({ revoked: true })),
    poll: vi.fn(async () => ({ batchId: 'batch', accountId: 'mailbox', messages: [{ id: 'message', subject: 'Subject', from: 'Sender', bodyText: 'Body' }], hasMore: false })),
    validate: vi.fn(async () => true),
    commit: vi.fn(async () => undefined),
});
const controllers: GmailCaptureController[] = [];
const UNREADABLE = 'Text not read.';
const translate = (key: string) => (key === 'settings.gmailCaptureUnreadable' ? UNREADABLE : key);
const setup = (native = transport()) => {
    const runtime = createGmailCaptureRuntime(native);
    const addTasks = vi.fn(async () => ({ success: true }));
    const flushPendingSave = vi.fn(async () => undefined);
    const logInfo = vi.fn();
    const controller = runtime.createGmailCaptureController({ addTasks, flushPendingSave, translate, logInfo });
    controllers.push(controller);
    runtime.registerGmailCaptureController(controller);
    return { runtime, native, controller, addTasks, flushPendingSave, logInfo };
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
    controllers.splice(0).forEach((controller) => controller.dispose());
    vi.useRealTimers();
});

describe('shared Gmail capture runtime', () => {
    it('keeps configuration generations and status subscriptions local to each runtime', async () => {
        const first = setup();
        const second = setup();
        const validation = deferred<boolean>();
        vi.mocked(first.native.validate).mockReturnValue(validation.promise);
        const firstCycle = first.controller.pollNow();
        await vi.waitFor(() => expect(first.native.validate).toHaveBeenCalledOnce());
        await first.runtime.disconnectGmailCapture();
        await second.controller.pollNow();
        validation.resolve(true);
        await firstCycle;
        expect(first.addTasks).not.toHaveBeenCalled();
        expect(first.native.commit).not.toHaveBeenCalled();
        expect(second.addTasks).toHaveBeenCalledWith([{
            title: 'Subject', initialProps: { status: 'inbox', description: 'From: Sender\n\nBody' },
            captureId: gmailCaptureIdFor('mailbox', 'message'),
        }]);
        expect(second.native.commit).toHaveBeenCalledWith('batch');
        expect(second.runtime.getGmailCaptureStatus().lastImportCount).toBe(1);
        expect(first.runtime.getGmailCaptureStatus().lastImportCount).toBe(0);
    });

    it('pauses an async cycle without rearming a timer or cancelling browser authorization', async () => {
        const { native, controller, addTasks } = setup();
        const validation = deferred<boolean>();
        vi.mocked(native.validate).mockReturnValueOnce(validation.promise).mockResolvedValue(true);
        const cycle = controller.pollNow();
        await vi.waitFor(() => expect(native.validate).toHaveBeenCalledOnce());
        controller.pause();
        validation.resolve(true);
        await cycle;
        expect(addTasks).not.toHaveBeenCalled();
        expect(native.commit).not.toHaveBeenCalled();
        expect(native.cancel).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
        await controller.pollNow();
        expect(native.poll).toHaveBeenCalledOnce();
        controller.resume();
        await vi.advanceTimersByTimeAsync(1_000);
        expect(addTasks).toHaveBeenCalledOnce();
        expect(native.commit).toHaveBeenCalledOnce();
    });

    it('checks pause again after waiting behind the real sync writer gate', async () => {
        const held = deferred<void>();
        const entered = deferred<void>();
        const save = runSyncStoreSave(async () => { entered.resolve(); await held.promise; });
        await entered.promise;
        const { native, controller, addTasks } = setup();
        const cycle = controller.pollNow();
        try {
            await vi.waitFor(() => expect(native.poll).toHaveBeenCalledOnce());
            controller.pause();
        } finally {
            held.resolve();
            await save;
            await cycle;
        }
        expect(native.validate).not.toHaveBeenCalled();
        expect(addTasks).not.toHaveBeenCalled();
        expect(native.commit).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
    });

    it('invalidates a batch synchronously even when configuration fails', async () => {
        const { runtime, native, controller, addTasks } = setup();
        const validation = deferred<boolean>();
        vi.mocked(native.validate).mockReturnValueOnce(validation.promise);
        vi.mocked(native.configure).mockRejectedValue({ kind: 'network' });
        const cycle = controller.pollNow();
        await vi.waitFor(() => expect(native.validate).toHaveBeenCalledOnce());
        await expect(runtime.configureGmailCapture('another-label', true)).rejects.toMatchObject({ kind: 'network' });
        validation.resolve(true);
        await cycle;
        expect(addTasks).not.toHaveBeenCalled();
        expect(native.commit).not.toHaveBeenCalled();
    });
});

describe('an email whose text cannot be read', () => {
    const unreadableMail = (subject: string, from: string) => {
        const native = transport();
        vi.mocked(native.poll).mockResolvedValue({ batchId: 'batch', accountId: 'mailbox', hasMore: false,
            messages: [{ id: 'message', subject, from, bodyText: '', unreadable: true }] });
        return setup(native);
    };
    it.each([
        ['a subject and a sender', 'Subject', 'Sender', 'Subject', `From: Sender\n\n${UNREADABLE}`],
        ['only a sender', '', 'Sender', 'Sender', `From: Sender\n\n${UNREADABLE}`],
        ['only a subject', 'Subject', '', 'Subject', UNREADABLE],
        ['neither', '', '', UNREADABLE, UNREADABLE],
    ])('becomes a task that says so, with %s', async (_name, subject, from, title, description) => {
        const { controller, addTasks, native, logInfo } = unreadableMail(subject, from);
        await controller.pollNow();
        expect(addTasks).toHaveBeenCalledWith([{ title, initialProps: { status: 'inbox', description }, captureId: gmailCaptureIdFor('mailbox', 'message') }]);
        expect(native.commit).toHaveBeenCalledWith('batch');
        expect(logInfo).toHaveBeenCalledWith('Gmail capture imported emails it could not read', {
            releaseCheck: 'v1.4.2/gmail-unreadable-email', count: '1',
        }, true);
    });
    it('is not acknowledged and not logged when the task cannot be saved', async () => {
        const { controller, native, flushPendingSave, logInfo } = unreadableMail('Subject', 'Sender');
        flushPendingSave.mockRejectedValue(new Error('disk full'));
        await controller.pollNow();
        expect(native.commit).not.toHaveBeenCalled();
        expect(logInfo.mock.calls).toEqual([['Gmail capture check failed', { errorKind: 'storage' }, true]]);
    });
    it('has its sentence in every language', async () => {
        for (const language of ['ar', 'cs', 'da', 'de', 'es', 'fa', 'fr', 'hi', 'hu', 'id', 'it', 'ja', 'ko', 'nl', 'pl', 'pt', 'ru', 'sv', 'tr', 'uk', 'vi', 'zh', 'zh-Hant', 'en'] as const) {
            await loadTranslations(language);
            expect(getTranslationsSync(language)['settings.gmailCaptureUnreadable'], language).toMatch(/Gmail/);
        }
    });
});

describe('a failed check', () => {
    it('logs its error kind once until the kind changes or a check succeeds', async () => {
        const { controller, native, logInfo } = setup();
        const failures = () => logInfo.mock.calls.filter(([line]) => line === 'Gmail capture check failed');
        vi.mocked(native.poll).mockRejectedValueOnce({ kind: 'network', message: 'private address' })
            .mockRejectedValueOnce({ kind: 'network' }).mockRejectedValueOnce(new Error('private subject'));
        await controller.pollNow();
        await controller.pollNow();
        expect(failures()).toEqual([['Gmail capture check failed', { errorKind: 'network' }, true]]);
        await controller.pollNow();
        await controller.pollNow();
        vi.mocked(native.poll).mockRejectedValueOnce({ kind: 'other' });
        await controller.pollNow();
        expect(failures().map(([, extra]) => extra)).toEqual([{ errorKind: 'network' }, { errorKind: 'other' }, { errorKind: 'other' }]);
        expect(JSON.stringify(logInfo.mock.calls)).not.toMatch(/private/);
    });
});

describe('an account that an unreadable email blocked before the update', () => {
    afterEach(async () => {
        await flushPendingSave();
        resetForTests();
        useTaskStore.setState({ tasks: [], _allTasks: [] });
    });
    const blockedPage = (faulty: unknown) => {
        const receiptConfig: GmailReceiptConfig = { account: 'mailbox', label: 'label', enabled: true, blocked: false };
        const receipts = new Set(Array.from({ length: 24 }, (_, index) => `read-${index}`));
        const configure = vi.fn();
        const native = createGmailCaptureTransport({
            status: async () => ({ available: true, connected: true, account: 'designated@example.test', accountId: 'mailbox' }),
            connect: vi.fn(), cancel: vi.fn(), disconnect: vi.fn(),
            get: async (path) => {
                if (path.includes('pageToken=older')) return { messages: [{ id: 'older' }] };
                if (path.startsWith('messages?')) return { messages: [...receipts].filter((id) => id.startsWith('read-')).map((id) => ({ id })).concat({ id: 'faulty' }), nextPageToken: 'older' };
                const id = path.slice('messages/'.length, path.indexOf('?'));
                return id === 'faulty' ? { ...(faulty as object), id }
                    : { id, labelIds: ['label'], payload: { mimeType: 'text/plain', headers: [{ name: 'Subject', value: 'Older email' }], body: { size: 5, data: 'SGVsbG8' } } };
            },
        }, () => ({ config: () => receiptConfig, configure, seen: (_account, id) => receipts.has(id), acknowledge: (_account, ids) => ids.forEach((id) => receipts.add(id)) }), () => 'batch', DOMParser);
        return { native, receipts, configure };
    };

    it.each(sharedMessages.filter(({ outcome }) => outcome === 'unreadable'))('gets every waiting email with the first check: $name', async ({ message, subject }) => {
        vi.useRealTimers();
        resetForTests();
        setStorageAdapter({ getData: async () => ({ tasks: [], projects: [], sections: [], areas: [], settings: {} }), saveData: async () => undefined });
        await useTaskStore.getState().fetchData();
        const { native, receipts, configure } = blockedPage(message);
        const runtime = createGmailCaptureRuntime(native);
        const controller = runtime.createGmailCaptureController({
            addTasks: (items) => useTaskStore.getState().addTasks(items), flushPendingSave, translate,
        });
        controllers.push(controller);
        await controller.pollNow();
        const captured = () => useTaskStore.getState()._allTasks.map((task) => [task.title, task.description]);
        const expected = [[subject || UNREADABLE, subject ? `From: Sender <sender@example.invalid>\n\n${UNREADABLE}` : UNREADABLE], ['Older email', 'Hello']];
        expect(captured()).toEqual(expect.arrayContaining(expected));
        expect(captured()).toHaveLength(2);
        expect(runtime.getGmailCaptureStatus()).toMatchObject({ lastError: null, lastImportCount: 2 });
        expect([receipts.has('faulty'), receipts.has('older')]).toEqual([true, true]);
        expect(configure).not.toHaveBeenCalled();
        await controller.pollNow();
        expect(captured()).toHaveLength(2);
    });
});


describe('a message captured again after its receipt was lost', () => {
    afterEach(async () => {
        await flushPendingSave();
        resetForTests();
    });

    it('never adds a second task, live, done or in Trash', async () => {
        vi.useRealTimers();
        resetForTests();
        setStorageAdapter({ getData: async () => ({ tasks: [], projects: [], sections: [], areas: [], settings: {} }), saveData: async () => undefined });
        await useTaskStore.getState().fetchData();
        const runtime = createGmailCaptureRuntime(transport());
        const controller = runtime.createGmailCaptureController({
            addTasks: (items) => useTaskStore.getState().addTasks(items), flushPendingSave, translate,
        });
        controllers.push(controller);
        const id = gmailCaptureIdFor('mailbox', 'message');
        const copies = () => useTaskStore.getState()._allTasks.filter((task) => task.title === 'Subject');

        await controller.pollNow();
        expect(copies().map((task) => task.id)).toEqual([id]);
        await useTaskStore.getState().updateTask(id, { status: 'done' });
        await controller.pollNow();
        expect(copies()).toHaveLength(1);
        expect(copies()[0].status).toBe('done');
        await useTaskStore.getState().deleteTask(id);
        await controller.pollNow();
        expect(copies()).toHaveLength(1);
        expect(copies()[0].deletedAt).toBeTruthy();
    });
});
