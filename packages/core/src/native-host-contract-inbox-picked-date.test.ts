import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import savedBy141 from './saved-inbox-journals-v1.4.1.fixtures.json';
import { consoleLogger, setLogger, type LogPayload } from './logger';
import { createNativeHostContract } from './native-host-contract';
import type { ProcessInboxDraftEdit } from './process-inbox-model';
import { flushPendingSave, resetForTests, setStorageAdapter, useTaskStore } from './store';
import type { AppData } from './types';
import { generateUUID } from './uuid';

const CREATED = '2026-09-01T00:00:00.000Z';
const originalTz = process.env.TZ;

const reply = <T,>(result: { ok: true; value: T } | { ok: false; error: { message: string } }): T => {
    if (!result.ok) throw new Error(result.error.message);
    return result.value;
};

type App = 'iPhone' | 'Android';
type Setup = { app?: App; scheduleEnabled?: boolean; defaultScheduleTime?: string };

const emptyStore = async () => {
    await flushPendingSave();
    resetForTests();
    useTaskStore.setState({ _allTasks: [], _allProjects: [], _allSections: [], _allAreas: [] });
};

const openInbox = async ({ app = 'iPhone', scheduleEnabled = false, defaultScheduleTime }: Setup = {}) => {
    await emptyStore();
    const gtd = { ...(defaultScheduleTime ? { defaultScheduleTime } : {}), ...(scheduleEnabled ? { inboxProcessing: { scheduleEnabled } } : {}) };
    let durable: AppData = {
        tasks: [{ id: 'item', title: 'Item', status: 'inbox', reviewAt: '2026-12-01', contexts: [], tags: [],
            createdAt: CREATED, updatedAt: CREATED, rev: 1, revBy: 'phone' }],
        projects: [], sections: [], areas: [], people: [], settings: { deviceId: 'phone', gtd },
    };
    setStorageAdapter({ getData: async () => structuredClone(durable), saveData: async (data) => { durable = structuredClone(data); } });
    const host = createNativeHostContract();
    reply(await host.activate({ writeSafetyReady: true }));
    const started = reply(host.startInboxProcessing({ mode: 'quick' }));
    const sessionId = started.sessionId!;
    let view = started.view!;
    return {
        host,
        view: () => view,
        edit: (edit: ProcessInboxDraftEdit) => {
            view = reply(host.getInboxProcessingStep({ sessionId, taskId: view.taskId, step: view.step, edit }));
        },
        choose: async (choice: string) => {
            const request = { sessionId, taskId: view.taskId, step: view.step, decision: { choice }, requestId: generateUUID() };
            if (app === 'Android') {
                view = reply(await host.commitInboxProcessingStep(request)).view ?? view;
                return;
            }
            const prepared = reply(host.inboxCommitPrepare(request));
            if (prepared.kind === 'flow') view = prepared.result.view!;
            else reply(await host.inboxPreparedCommit({ request, prepared: prepared.prepared }));
        },
        prepareChoice: (choice: string) => {
            const request = { sessionId, taskId: view.taskId, step: view.step, decision: { choice }, requestId: generateUUID() };
            const prepared = reply(host.inboxCommitPrepare(request));
            if (prepared.kind !== 'prepared') throw new Error('Expected a prepared save');
            return { request, prepared: prepared.prepared };
        },
        skip: async () => {
            const request = { sessionId, taskId: view.taskId, requestId: generateUUID() };
            if (app === 'Android') reply(await host.skipInboxProcessingTask(request));
            else reply(await host.inboxPreparedCommit({ request, prepared: reply(host.inboxSkipPrepare(request)).prepared }));
        },
        saved: () => useTaskStore.getState()._tasksById.get('item'),
    };
};

type Inbox = Awaited<ReturnType<typeof openInbox>>;
const DATE_STEPS = { later: 'startTime', incubate: 'reviewAt' } as const;
const DATE_FORMS = ['preset', 'date only', 'timed'] as const;

const pickTomorrow = async (inbox: Inbox, step: keyof typeof DATE_STEPS, form: typeof DATE_FORMS[number] = 'preset') => {
    const field = DATE_STEPS[step];
    inbox.edit({ type: 'set', field: 'title', value: 'Typed title' });
    await inbox.choose(step);
    inbox.edit(inbox.view().dateRow!.quickDates.find((preset) => preset.label === 'Tomorrow')!.edit);
    if (form === 'date only') inbox.edit({ type: 'setDateOnly', field, value: true });
    if (form === 'timed') inbox.edit({ type: 'setTime', field, value: '14:30' });
};

const leaveWith: Record<string, { status: string; keepsOldReviewDate: boolean; leave: (inbox: Inbox) => Promise<void> }> = {
    'Skip or Close': { status: 'inbox', keepsOldReviewDate: true, leave: (inbox) => inbox.skip() },
    'Back, then Skip or Close': { status: 'inbox', keepsOldReviewDate: true, leave: async (inbox) => { await inbox.choose('back'); await inbox.skip(); } },
    Next: { status: 'next', keepsOldReviewDate: true, leave: async (inbox) => { for (const choice of ['back', 'next', 'fileIt']) await inbox.choose(choice); } },
    Delegate: { status: 'waiting', keepsOldReviewDate: true, leave: async (inbox) => { for (const choice of ['back', 'delegate', 'fileIt']) await inbox.choose(choice); } },
    Someday: { status: 'someday', keepsOldReviewDate: false, leave: async (inbox) => { for (const choice of ['back', 'someday', 'fileIt']) await inbox.choose(choice); } },
    Reference: { status: 'reference', keepsOldReviewDate: false, leave: async (inbox) => { for (const choice of ['back', 'reference']) await inbox.choose(choice); } },
    Done: { status: 'done', keepsOldReviewDate: true, leave: async (inbox) => { for (const choice of ['back', 'done']) await inbox.choose(choice); } },
    Project: { status: 'next', keepsOldReviewDate: true, leave: async (inbox) => {
        for (const choice of ['back', 'project']) await inbox.choose(choice);
        inbox.edit({ type: 'set', field: 'nextAction', value: 'First step' });
        await inbox.choose('createProject');
    } },
};

describe('Process Inbox after a date was picked and the person chose something else', () => {
    afterEach(() => {
        vi.useRealTimers();
        setLogger(consoleLogger);
    });
    afterAll(() => {
        if (originalTz === undefined) delete process.env.TZ;
        else process.env.TZ = originalTz;
    });

    const cases = (['iPhone', 'Android'] as const).flatMap((app) => [false, true].flatMap((scheduleEnabled) =>
        Object.keys(leaveWith).map((ending) => ({ app, scheduleEnabled, ending }))));

    it.each(cases)('$app, date fields $scheduleEnabled: $ending saves the item without the date', async ({ app, scheduleEnabled, ending }) => {
        const { status, keepsOldReviewDate, leave } = leaveWith[ending];
        for (const step of ['later', 'incubate'] as const) for (const form of DATE_FORMS) {
            const inbox = await openInbox({ app, scheduleEnabled });
            await pickTomorrow(inbox, step, form);
            await leave(inbox);
            const saved = inbox.saved();
            const picked = `${step}, ${form}`;
            expect(saved?.status, picked).toBe(status);
            expect(saved?.title, picked).toBe(ending === 'Project' ? 'First step' : 'Typed title');
            expect(saved?.startTime, picked).toBeUndefined();
            expect(saved?.dueDate, picked).toBeUndefined();
            expect(saved?.reviewAt, picked).toBe(keepsOldReviewDate ? '2026-12-01' : undefined);
        }
    });

    it.each(['iPhone', 'Android'] as const)('%s: the picked date is gone when the person comes back to the item', async (app) => {
        for (const scheduleEnabled of [false, true]) {
            const inbox = await openInbox({ app, scheduleEnabled });
            await pickTomorrow(inbox, 'later');
            await inbox.choose('back');
            await inbox.choose('later');
            expect(inbox.view().dateRow?.date ?? null).toBeNull();
            await pickTomorrow({ ...inbox, choose: async () => undefined }, 'later');
            await inbox.skip();
            const reopened = reply(inbox.host.startInboxProcessing({ mode: 'quick' })).view!;
            expect(reopened.taskId).toBe('item');
            const again = reply(await inbox.host.commitInboxProcessingStep({ sessionId: reopened.sessionId, taskId: 'item',
                step: reopened.step, decision: { choice: 'later' }, requestId: generateUUID() }));
            expect(again.view?.dateRow?.date ?? null).toBeNull();
        }
    });

    it('keeps a start date that was set in the date fields of the filing step', async () => {
        for (const app of ['iPhone', 'Android'] as const) {
            const inbox = await openInbox({ app, scheduleEnabled: true });
            await inbox.choose('next');
            inbox.edit({ type: 'setDate', field: 'startTime', value: '2026-12-28' });
            await inbox.choose('fileIt');
            expect(inbox.saved()?.startTime).toBe('2026-12-28');
        }
    });

    it('files the item without its due date when another device turned the date fields off meanwhile', async () => {
        for (const time of [undefined, '14:30']) {
            const inbox = await openInbox({ scheduleEnabled: true });
            await inbox.choose('next');
            inbox.edit({ type: 'setDate', field: 'dueDate', value: '2026-12-28' });
            if (time) inbox.edit({ type: 'setTime', field: 'dueDate', value: time });
            const { settings } = useTaskStore.getState();
            useTaskStore.setState({ settings: { ...settings, gtd: { ...settings.gtd, inboxProcessing: { scheduleEnabled: false } } } });
            await inbox.choose('fileIt');
            expect(inbox.saved()).toMatchObject({ status: 'next', reviewAt: '2026-12-01' });
            expect(inbox.saved()?.dueDate).toBeUndefined();
        }
    });

    const moments = ['America/New_York', 'UTC', 'Asia/Tokyo', 'Asia/Kolkata']
        .flatMap((zone) => [[12, 0], [19, 30], [23, 30]].flatMap(([hour, minute]) => [undefined, '09:00']
            .map((defaultScheduleTime) => ({ zone, hour, minute, defaultScheduleTime }))));

    it.each(moments)('does so in $zone at $hour:$minute with default time $defaultScheduleTime', async ({ zone, hour, minute, defaultScheduleTime }) => {
        process.env.TZ = zone;
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date(2026, 11, 27, hour, minute));
        const skipped = await openInbox({ defaultScheduleTime });
        await pickTomorrow(skipped, 'later');
        await skipped.skip();
        expect(skipped.saved()).toMatchObject({ title: 'Typed title', status: 'inbox' });
        expect(skipped.saved()?.startTime).toBeUndefined();
        const filed = await openInbox({ defaultScheduleTime });
        await pickTomorrow(filed, 'later');
        await filed.choose('fileIt');
        expect(filed.saved()?.startTime).toBe(defaultScheduleTime ? '2026-12-28T09:00' : '2026-12-28');
    });

    it.each(DATE_FORMS.flatMap((form) => (['later', 'incubate'] as const).map((step) => ({ form, step }))))(
        'still refuses a $form date for $step that is missing or changed in the save', async ({ form, step }) => {
            const field = DATE_STEPS[step];
            const inbox = await openInbox();
            await pickTomorrow(inbox, step, form);
            const envelope = inbox.prepareChoice('fileIt');
            expect(inbox.host.inboxPreparedValidate(envelope)).toMatchObject({ ok: true });
            const right = envelope.prepared.effect.tasks[0].after[field]!;
            const changed = form === 'timed' ? [right.replace('14:30', '15:30'), right.slice(0, 10)] : [];
            for (const value of [undefined, `2030-01-01${right.slice(10)}`, ...changed]) {
                const forged = structuredClone(envelope);
                const event = forged.prepared.witness.preparedDecision!.event as { fields: Record<string, unknown> };
                const after = forged.prepared.effect.tasks[0].after;
                if (value === undefined) { delete event.fields[field]; delete after[field]; }
                else { event.fields[field] = value; after[field] = value; }
                expect(inbox.host.inboxPreparedValidate(forged), String(value)).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
            }
        });

    it.each(['iPhone', 'Android'] as const)('%s: logs once that the date was left out, without the date or the title', async (app) => {
        const lines: LogPayload[] = [];
        const inbox = await openInbox({ app });
        await pickTomorrow(inbox, 'later');
        setLogger((payload) => lines.push(payload));
        await inbox.skip();
        const left = lines.filter((line) => line.context?.releaseCheck === 'v1.4.2/picked-date');
        expect(left).toHaveLength(1);
        expect(left[0]).toMatchObject({ message: 'Process Inbox left a picked date out', context: { step: 'later', action: 'skip' } });
        expect(JSON.stringify(left)).not.toMatch(/Typed|2026-12-28/);
    });

    describe.each(['startTime', 'reviewAt'] as const)('an unfinished 1.4.1 save after %s was picked and cleared', (field) => {
        const openLibrary = async () => {
            await emptyStore();
            let durable = structuredClone(savedBy141.library) as unknown as AppData;
            setStorageAdapter({ getData: async () => structuredClone(durable), saveData: async (data) => { durable = structuredClone(data); } });
            const host = createNativeHostContract();
            reply(await host.activate({ writeSafetyReady: true }));
            return { host, saved: () => durable.tasks.find((task) => task.id === `cleared-${field}`) };
        };
        const journal = () => structuredClone(savedBy141.journals[field]) as unknown as Parameters<
            ReturnType<typeof createNativeHostContract>['inboxPreparedCommit']>[0];

        it('is accepted at start and finished as 1.4.1 prepared it', async () => {
            const lines: LogPayload[] = [];
            const { host, saved } = await openLibrary();
            setLogger((payload) => lines.push(payload));
            expect(host.inboxPreparedValidate(journal())).toMatchObject({ ok: true });
            expect(lines.filter((line) => line.context?.releaseCheck === 'v1.4.1/ios-save-journal-older-version')).toHaveLength(1);
            reply(await host.inboxPreparedCommit(journal()));
            await flushPendingSave();
            expect(saved()).toMatchObject({ title: 'Typed title', rev: 2 });
            expect(saved()?.startTime).toBeUndefined();
            expect(saved()?.reviewAt).toBe(field === 'reviewAt' ? undefined : '2026-12-01');
        });

        it('is still refused when the request holds a date or never cleared one', async () => {
            const { host } = await openLibrary();
            const withDate = journal();
            const event = withDate.prepared.witness.preparedDecision!;
            if (!event.ok || !('fields' in event.event)) throw new Error('Expected fields');
            event.event.fields = { ...event.event.fields, [field]: '2030-01-01' };
            withDate.prepared.effect.tasks[0].after[field] = '2030-01-01';
            const neverCleared = journal();
            neverCleared.prepared.witness.draft.dirtyScheduleFields = [];
            for (const forged of [withDate, neverCleared]) {
                expect(host.inboxPreparedValidate(forged)).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
            }
        });
    });
});
