import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createNativeHostContract, type NativeHostResult, type NativeInboxProcessingView } from './native-host-contract';
import * as logger from './logger';
import { flushPendingSave, resetForTests, setStorageAdapter, useTaskStore } from './store';
import type { ProcessInboxDraftEdit, ProcessInboxMode } from './process-inbox-model';
import type { AppData, Task } from './types';
import { generateUUID } from './uuid';

const T0 = '2026-09-01T00:00:00.000Z';
const inboxTask = (id: string, title: string, order: number): Task => ({
    id, title, status: 'inbox', contexts: [], tags: [], createdAt: `2026-09-01T00:00:0${order}.000Z`, updatedAt: T0, rev: 1, revBy: 'phone',
});
const ok = <T,>(result: NativeHostResult<T>): T => {
    if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
    return result.value;
};

type StepInput = { edit?: ProcessInboxDraftEdit; mode?: ProcessInboxMode; reload?: boolean; refresh?: boolean };

const UNAVAILABLE = 'The project you chose is no longer available. Choose another one, or continue without a project.';

let durable: AppData;
let host: ReturnType<typeof createNativeHostContract>;

const boot = async () => {
    await flushPendingSave();
    resetForTests();
    useTaskStore.setState({ tasks: [], _allTasks: [], projects: [], _allProjects: [], sections: [], _allSections: [], areas: [], people: [], persistenceFailure: null });
    host = createNativeHostContract();
    expect(await host.activate({ writeSafetyReady: true })).toMatchObject({ ok: true });
    await flushPendingSave();
};
const seed = async (first: Partial<Task> = {}) => {
    await flushPendingSave();
    const row = { createdAt: T0, updatedAt: T0 };
    durable = {
        tasks: [{ ...inboxTask('inbox-a', 'Call the plumber', 0), ...first }, inboxTask('inbox-b', 'Plan the trip', 1), inboxTask('inbox-c', 'Read the book', 2)],
        projects: ['p1', 'p2'].map((id) => ({ id, title: `Project ${id}`, status: 'active', color: '#000000', order: 0, tagIds: [], ...row })),
        sections: [['s1', 'p1'], ['s2', 'p2']].map(([id, projectId]) => ({ id: id!, projectId: projectId!, title: id!, order: 0, ...row })),
        areas: ['ar1', 'ar2'].map((id) => ({ id, name: id, color: '#000000', order: 0, ...row })),
        people: [],
        settings: { deviceId: 'phone', gtd: { taskEditor: { hidden: [], defaultsVersion: 6 }, inboxProcessing: { scheduleEnabled: true } } },
    };
    setStorageAdapter({ getData: async () => structuredClone(durable), saveData: async (data) => {
        durable = structuredClone(data);
    } });
    await boot();
};
const savedTask = () => useTaskStore.getState()._tasksById.get('inbox-a')!;
const start = (mode: ProcessInboxMode, extra: object = {}) => ok(host.startInboxProcessing({ mode, mergeSyncedChanges: true, ...extra })).view!;
class Flow {
    view: NativeInboxProcessingView;
    constructor(mode: ProcessInboxMode, readonly prepared = false) { this.view = start(mode); }

    step(input: StepInput) {
        this.view = ok(host.getInboxProcessingStep({ sessionId: this.view.sessionId, taskId: this.view.taskId, step: this.view.step, ...input }));
    }

    async choose(choice: string) {
        if (this.prepared) return this.choosePrepared(choice);
        const reply = ok(await host.commitInboxProcessingStep({
            sessionId: this.view.sessionId, taskId: this.view.taskId, step: this.view.step, decision: { choice }, requestId: generateUUID() }));
        if (reply.view) this.view = reply.view;
        return reply;
    }

    private async choosePrepared(choice: string) {
        const request = { sessionId: this.view.sessionId, taskId: this.view.taskId, step: this.view.step, decision: { choice }, requestId: generateUUID() };
        const plan = ok(host.inboxCommitPrepare(request));
        if (plan.kind === 'prepared') ok(await host.inboxPreparedCommit({ request, prepared: plan.prepared }));
        const reply = plan.kind === 'flow' ? plan.result : ok(host.inboxAfterCommit({ sessionId: request.sessionId, requestId: request.requestId }));
        if (reply.view) this.view = reply.view;
        return reply;
    }
}

const visitLines = (log: { mock: { calls: unknown[][] } }) => log.mock.calls
    .filter(([message]) => message === 'Process Inbox project visit ended').map(([, detail]) => detail);

beforeEach(() => seed());
afterEach(async () => {
    vi.restoreAllMocks();
    await flushPendingSave();
    resetForTests();
});

const chosen = (prepared = false) => {
    const flow = new Flow('quick', prepared);
    flow.step({ edit: { type: 'set', field: 'title', value: 'Typed title' } });
    flow.step({ edit: { type: 'toggleContext', value: '@home' } });
    flow.step({ edit: { type: 'selectProject', value: 'p1' } });
    flow.step({ edit: { type: 'setSection', value: 's1' } });
    return flow;
};

describe('the Open project link in Process Inbox', () => {
    it('names the chosen project, and is there only while an existing project is chosen', async () => {
        const flow = new Flow('quick');
        await flow.choose('next');
        expect(flow.view.project).not.toHaveProperty('open');

        flow.step({ edit: { type: 'selectProject', value: 'p1' } });
        expect(flow.view.project!.open).toEqual({ projectId: 'p1', label: 'Open project', accessibilityLabel: 'Open project Project p1' });

        await useTaskStore.getState().updateProject('p1', { title: 'Taxes', status: 'someday' });
        flow.step({ refresh: true });
        expect(flow.view.project!.open).toEqual({ projectId: 'p1', label: 'Open project', accessibilityLabel: 'Open project Taxes' });

        flow.step({ edit: { type: 'selectProject', value: null } });
        expect(flow.view.project).not.toHaveProperty('open');
    });

    it('is not there while the item becomes a new project', async () => {
        await seed({ projectId: 'p1' });
        const flow = new Flow('quick');
        await flow.choose('project');

        expect(flow.view.project!.conversion).not.toBeNull();
        expect(flow.view.project).not.toHaveProperty('open');
    });
});

describe.each([['direct', false], ['prepared', true]] as const)('Process Inbox after a visit to the chosen project, %s write', (_name, prepared) => {
    it('keeps the step and every choice, and shows what changed on the item meanwhile', async () => {
        const log = vi.spyOn(logger, 'logInfo');
        const flow = chosen(prepared);
        await flow.choose('next');
        await useTaskStore.getState().updateTask('inbox-a', { title: 'Other title', description: 'Other note', contexts: ['@phone'] });
        flow.step({ refresh: true });

        expect(flow.view).toMatchObject({ taskId: 'inbox-a', step: 'file' });
        expect(flow.view.draft).toMatchObject({ title: 'Typed title', description: 'Other note', projectId: 'p1', sectionId: 's1' });
        expect([...flow.view.draft.contexts].sort()).toEqual(['@home', '@phone']);
        expect(visitLines(log)).toEqual([expect.objectContaining({
            context: { releaseCheck: 'v1.4.2/inbox-project-visit', outcome: 'returned' },
        })]);

        await flow.choose('fileIt');
        expect(savedTask()).toMatchObject({ status: 'next', title: 'Typed title', description: 'Other note', projectId: 'p1', sectionId: 's1' });
    });

    it('says that the project closed during the visit', async () => {
        const log = vi.spyOn(logger, 'logInfo');
        const flow = chosen(prepared);
        await flow.choose('next');
        await useTaskStore.getState().updateProject('p1', { status: 'archived' });
        flow.step({ refresh: true });

        expect(flow.view).toMatchObject({ step: 'file', draft: { title: 'Typed title', projectId: null }, project: { unavailable: UNAVAILABLE } });
        expect(visitLines(log)).toEqual([expect.objectContaining({ context: { releaseCheck: 'v1.4.2/inbox-project-visit', outcome: 'project-closed' } })]);
    });

    it('says that the item left the Inbox during the visit', async () => {
        const log = vi.spyOn(logger, 'logInfo');
        const flow = chosen(prepared);
        await useTaskStore.getState().updateTask('inbox-a', { status: 'done' });

        expect(host.getInboxProcessingStep({ sessionId: flow.view.sessionId, taskId: 'inbox-a', step: flow.view.step, refresh: true }))
            .toMatchObject({ ok: false, error: { code: 'STALE_REVISION', message: 'This item is no longer in the Inbox.' } });
        expect(visitLines(log)).toEqual([expect.objectContaining({ context: { releaseCheck: 'v1.4.2/inbox-project-visit', outcome: 'not-shown' } })]);
    });
});

it('a refresh that still waited when the app closed does not lose the item', () => {
    const flow = chosen();
    const record = JSON.parse(JSON.stringify({ taskId: flow.view.taskId, opened: flow.view.session!.opened, answers: flow.view.session!.answers,
        mode: flow.view.mode, draft: flow.view.draft, suggestionRevision: flow.view.suggestionRevision, waiting: [{ refresh: true }] }));

    expect(ok(host.startInboxProcessing({ mode: 'quick', mergeSyncedChanges: true, resume: record })).view!.draft)
        .toMatchObject({ title: 'Typed title', projectId: 'p1' });
});

it('refuses a refresh that is not a boolean', () => {
    const flow = chosen();

    expect(host.getInboxProcessingStep({ sessionId: flow.view.sessionId, taskId: 'inbox-a', step: flow.view.step, refresh: 'yes' as unknown as boolean }))
        .toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
});
