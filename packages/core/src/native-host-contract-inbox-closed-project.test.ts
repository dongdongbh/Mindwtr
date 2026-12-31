import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createNativeHostContract, type NativeHostResult, type NativeInboxProcessingView } from './native-host-contract';
import { flushPendingSave, resetForTests, setStorageAdapter, useTaskStore } from './store';
import type { ProcessInboxDraftEdit, ProcessInboxMode } from './process-inbox-model';
import type { AppData, Project, Task } from './types';
import { generateUUID } from './uuid';

const T0 = '2026-09-01T00:00:00.000Z';
const inboxTask = (id: string, title: string, order: number): Task => ({
    id, title, status: 'inbox', contexts: [], tags: [], createdAt: `2026-09-01T00:00:0${order}.000Z`, updatedAt: T0, rev: 1, revBy: 'phone',
});
const ok = <T,>(result: NativeHostResult<T>): T => {
    if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
    return result.value;
};

type StepInput = { edit?: ProcessInboxDraftEdit; mode?: ProcessInboxMode; reload?: boolean };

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
const savedProject = () => useTaskStore.getState()._allProjects.find((project) => project.id === 'p1')!;
const syncedProjectStatus = (status: string) => useTaskStore.setState((state) => {
    const change = (project: Project): Project => (project.id === 'p1' ? { ...project, status: status as Project['status'], rev: 9, revBy: 'laptop' } : project);
    const all = state._allProjects.map(change);
    return { _allProjects: all, projects: state.projects.map(change), _projectsById: new Map(all.map((project) => [project.id, project])) };
});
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

beforeEach(() => seed());
afterEach(async () => {
    await flushPendingSave();
    resetForTests();
});

describe.each([['direct', false], ['prepared', true]] as const)('Process Inbox when the chosen project closes, %s write', (_name, prepared) => {
    const chosen = () => {
        const flow = new Flow('quick', prepared);
        flow.step({ edit: { type: 'set', field: 'title', value: 'Typed title' } });
        flow.step({ edit: { type: 'toggleContext', value: '@home' } });
        flow.step({ edit: { type: 'selectProject', value: 'p1' } });
        flow.step({ edit: { type: 'setSection', value: 's1' } });
        return flow;
    };

    it.each(['archived', 'completed'])('shows that a project that is now %s is no longer available, and keeps the other choices', async (status) => {
        const flow = chosen();
        await flow.choose('next');
        syncedProjectStatus(status);
        flow.step({});

        expect(flow.view.draft).toMatchObject({ title: 'Typed title', contexts: ['@home'], projectId: null, sectionId: null });
        expect(flow.view.project).toMatchObject({ current: null, unavailable: UNAVAILABLE });
    });

    it.each(['archived', 'completed'])('does not file into a project that became %s just before the tap', async (status) => {
        const flow = chosen();
        await flow.choose('next');
        syncedProjectStatus(status);
        const refused = await flow.choose('fileIt');

        expect(refused.notice).toMatchObject({ tone: 'warning', message: UNAVAILABLE });
        expect(refused.view).toMatchObject({ taskId: 'inbox-a', step: 'file', project: { unavailable: UNAVAILABLE } });
        expect(savedTask()).toMatchObject({ status: 'inbox', title: 'Call the plumber' });
        expect(savedProject().status).toBe(status);

        expect((await flow.choose('fileIt')).notice).toBeNull();
        expect(savedTask()).toMatchObject({ status: 'next', title: 'Typed title', contexts: ['@home'] });
        expect(savedTask().projectId).toBeUndefined();
        expect(savedProject().status).toBe(status);
    });

    it.each(['done', 'someday'])('also refuses %s once', async (choice) => {
        const flow = chosen();
        syncedProjectStatus('archived');
        const first = await flow.choose(choice);
        const refused = choice === 'done' ? first : await flow.choose('fileIt');

        expect(refused.notice?.message).toBe(UNAVAILABLE);
        expect(savedTask().status).toBe('inbox');
    });

    it.each(['next', 'someday'])('refuses %s once when the project was deleted, and then files without it', async (choice) => {
        const flow = chosen();
        await flow.choose(choice);
        expect(await useTaskStore.getState().deleteProject('p1')).toMatchObject({ success: true });
        const refused = await flow.choose('fileIt');

        expect(refused.notice).toMatchObject({ tone: 'warning', message: UNAVAILABLE });
        expect(refused.view).toMatchObject({ taskId: 'inbox-a', draft: { projectId: null, sectionId: null }, project: { current: null, unavailable: UNAVAILABLE } });
        expect(savedTask().status).toBe('inbox');

        expect((await flow.choose('fileIt')).notice).toBeNull();
        expect(savedTask()).toMatchObject({ status: choice, title: 'Typed title', contexts: ['@home'] });
        expect(savedTask().projectId).toBeUndefined();
    });

    it.each((['untold', 'told'] as const).flatMap((line) => (['Undo', 'sync'] as const).map((by) => ({ line, by }))))('chooses the project and its section again when $by brings the project back ($line)', async ({ line, by }) => {
        const flow = chosen();
        await flow.choose('next');
        if (by === 'sync') syncedProjectStatus('archived');
        else expect(await useTaskStore.getState().deleteProject('p1')).toMatchObject({ success: true });
        if (line === 'told') await flow.choose('fileIt');
        else flow.step({});
        expect(flow.view.project).toMatchObject({ current: null, unavailable: UNAVAILABLE });
        if (by === 'sync') syncedProjectStatus('active');
        else expect(await useTaskStore.getState().restoreProject('p1')).toMatchObject({ success: true });
        flow.step({});

        expect(flow.view.draft).toMatchObject({ title: 'Typed title', contexts: ['@home'], projectId: 'p1', sectionId: 's1' });
        expect(flow.view.project).toMatchObject({ current: { label: '✓ Project p1' } });
        expect(flow.view.project).not.toHaveProperty('unavailable');
        expect((await flow.choose('fileIt')).notice).toBeNull();
        expect(savedTask()).toMatchObject({ status: 'next', title: 'Typed title', projectId: 'p1', sectionId: 's1' });
    });

    it.each(['untold', 'told'])('files into a project that comes back in the same moment as the tap (%s)', async (line) => {
        const flow = chosen();
        await flow.choose('next');
        syncedProjectStatus('archived');
        if (line === 'told') await flow.choose('fileIt');
        else flow.step({});
        syncedProjectStatus('active');

        expect((await flow.choose('fileIt')).notice).toBeNull();
        expect(savedTask()).toMatchObject({ status: 'next', projectId: 'p1', sectionId: 's1' });
    });

    it('chooses the project again without a section that was deleted in the meantime', async () => {
        const flow = chosen();
        await flow.choose('next');
        syncedProjectStatus('archived');
        flow.step({});
        syncMove({}, { project: { status: 'active' }, section: 's1' });
        flow.step({});

        expect(flow.view.draft).toMatchObject({ projectId: 'p1', sectionId: null });
        expect(flow.view.project).not.toHaveProperty('unavailable');
    });

    it('shows the line again when the project closes a second time', async () => {
        const flow = chosen();
        await flow.choose('next');
        for (const status of ['archived', 'active', 'archived']) {
            syncedProjectStatus(status);
            flow.step({});
        }
        expect(flow.view.project).toMatchObject({ current: null, unavailable: UNAVAILABLE });
        expect((await flow.choose('fileIt')).notice?.message).toBe(UNAVAILABLE);
    });

    it.each([
        ['another project', { type: 'selectProject', value: 'p2' }, { projectId: 'p2', areaId: null }],
        ['no project', { type: 'selectProject', value: null }, { projectId: null, areaId: null }],
        ['an area', { type: 'setArea', value: 'ar1' }, { projectId: null, areaId: 'ar1' }],
        ['no area', { type: 'setArea', value: null }, { projectId: null, areaId: null }],
    ] as const)('keeps the choice of %s when the closed project comes back', async (_name, edit, kept) => {
        const flow = chosen();
        await flow.choose('next');
        syncedProjectStatus('archived');
        flow.step({});
        flow.step({ edit });
        syncedProjectStatus('active');
        flow.step({});

        expect(flow.view.draft).toMatchObject({ ...kept, sectionId: null });
        expect(flow.view.project).not.toHaveProperty('unavailable');
        expect((await flow.choose('fileIt')).notice).toBeNull();
        expect(savedTask()).toMatchObject({ status: 'next' });
        expect(savedTask().projectId ?? null).toBe(kept.projectId);
        expect(savedTask().areaId ?? null).toBe(kept.areaId);
    });

    it.each(['before', 'after'])('makes the new project when the closed project comes back %s the choice to make one', async (moment) => {
        const flow = chosen();
        syncedProjectStatus('archived');
        flow.step({});
        if (moment === 'before') syncedProjectStatus('active');
        await flow.choose('project');
        syncedProjectStatus('active');
        flow.step({ edit: { type: 'set', field: 'title', value: 'New project' } });
        flow.step({ edit: { type: 'set', field: 'nextAction', value: 'First action' } });
        expect(flow.view.draft).toMatchObject({ convertToProject: true, projectId: null, sectionId: null });
        await flow.choose('createProject');

        const created = useTaskStore.getState().projects.find((project) => project.title === 'New project');
        expect(created).toBeDefined();
        expect(savedTask()).toMatchObject({ title: 'First action', projectId: created!.id });
        expect(savedTask().sectionId).toBeUndefined();
    });

    it('keeps the area that the person set in the full editor when the closed project comes back', async () => {
        const flow = chosen();
        await flow.choose('next');
        syncedProjectStatus('archived');
        flow.step({});
        expect(await useTaskStore.getState().updateTask('inbox-a', { areaId: 'ar2' })).toMatchObject({ success: true });
        flow.step({ reload: true });
        syncedProjectStatus('active');
        flow.step({});

        expect(flow.view.draft).toMatchObject({ projectId: null, areaId: 'ar2' });
    });

    it.each(['filed', 'left'])('changes nothing when the project comes back after the item was %s', async (ended) => {
        const flow = chosen();
        await flow.choose('next');
        syncedProjectStatus('archived');
        await flow.choose('fileIt');
        if (ended === 'filed') await flow.choose('fileIt');
        else flow.view = ok(await host.skipInboxProcessingTask({ sessionId: flow.view.sessionId, taskId: 'inbox-a', requestId: generateUUID() })).view!;
        syncedProjectStatus('active');
        flow.step({});

        expect(flow.view).toMatchObject({ taskId: 'inbox-b', draft: { projectId: null } });
        expect(savedTask().projectId).toBeUndefined();
    });

    it('keeps the line while another project comes back', async () => {
        const flow = chosen();
        await flow.choose('next');
        await useTaskStore.getState().deleteProject('p2');
        await useTaskStore.getState().deleteProject('p1');
        flow.step({});
        await useTaskStore.getState().restoreProject('p2');
        flow.step({});
        expect(flow.view.project).toMatchObject({ current: null, unavailable: UNAVAILABLE });
    });

    it('shows the line when the deleted project is no longer stored at all', async () => {
        const flow = chosen();
        await flow.choose('next');
        useTaskStore.setState((state) => ({ _allProjects: state._allProjects.filter((project) => project.id !== 'p1'),
            projects: state.projects.filter((project) => project.id !== 'p1') }));
        flow.step({});

        expect(flow.view.draft.projectId).toBeNull();
        expect(flow.view.project).toMatchObject({ current: null, unavailable: UNAVAILABLE });
    });

    it.each(['next', 'someday'])('files %s into the chosen project without a section that was deleted', async (choice) => {
        const flow = chosen();
        await flow.choose(choice);
        expect(await useTaskStore.getState().deleteSection('s1')).toMatchObject({ success: true });
        expect((await flow.choose('fileIt')).notice).toBeNull();

        expect(savedTask()).toMatchObject({ status: choice, title: 'Typed title', projectId: 'p1' });
        expect(savedTask().sectionId).toBeUndefined();
    });

    it('shows No section and keeps the project when the section was deleted', async () => {
        const flow = chosen();
        await flow.choose('next');
        await useTaskStore.getState().deleteSection('s1');
        flow.step({});

        expect(flow.view.draft).toMatchObject({ projectId: 'p1', sectionId: null });
        expect(flow.view.project).toMatchObject({ current: { label: '✓ Project p1' } });
        expect(flow.view.project).not.toHaveProperty('unavailable');
    });

    it.each(['next', 'someday'])('files %s without an area that was deleted, and keeps the other choices', async (choice) => {
        const flow = new Flow('quick', prepared);
        flow.step({ edit: { type: 'set', field: 'title', value: 'Typed title' } });
        flow.step({ edit: { type: 'toggleContext', value: '@home' } });
        flow.step({ edit: { type: 'setArea', value: 'ar1' } });
        await flow.choose(choice);
        expect(await useTaskStore.getState().deleteArea('ar1')).toMatchObject({ success: true });
        expect((await flow.choose('fileIt')).notice).toBeNull();

        expect(savedTask()).toMatchObject({ status: choice, title: 'Typed title', contexts: ['@home'] });
        expect(savedTask().areaId).toBeUndefined();
    });

    it('shows No area when the area was deleted', async () => {
        const flow = new Flow('quick', prepared);
        flow.step({ edit: { type: 'setArea', value: 'ar1' } });
        await flow.choose('next');
        await useTaskStore.getState().deleteArea('ar1');
        flow.step({});

        expect(flow.view.draft.areaId).toBeNull();
        expect(flow.view.project!.areas.filter((area) => area.selected)).toMatchObject([{ edit: { type: 'setArea', value: null } }]);
        expect(flow.view.project).not.toHaveProperty('unavailable');
    });

    it('files into the chosen project when the area of that project was deleted', async () => {
        await useTaskStore.getState().updateProject('p1', { areaId: 'ar1' });
        const flow = chosen();
        await flow.choose('next');
        await useTaskStore.getState().deleteArea('ar1');
        expect((await flow.choose('fileIt')).notice).toBeNull();

        expect(savedTask()).toMatchObject({ status: 'next', projectId: 'p1', sectionId: 's1' });
    });

    it('keeps an area that is still there', async () => {
        const flow = new Flow('quick', prepared);
        flow.step({ edit: { type: 'setArea', value: 'ar1' } });
        await flow.choose('next');
        await useTaskStore.getState().deleteArea('ar2');
        flow.step({});
        expect(flow.view.draft.areaId).toBe('ar1');

        await flow.choose('fileIt');
        expect(savedTask()).toMatchObject({ status: 'next', areaId: 'ar1' });
    });

    it('creates a project without an area that was deleted', async () => {
        const flow = new Flow('quick', prepared);
        flow.step({ edit: { type: 'setArea', value: 'ar1' } });
        await flow.choose('project');
        flow.step({ edit: { type: 'set', field: 'title', value: 'New project' } });
        flow.step({ edit: { type: 'set', field: 'nextAction', value: 'First action' } });
        await useTaskStore.getState().deleteArea('ar1');
        await flow.choose('createProject');

        const created = useTaskStore.getState().projects.find((project) => project.title === 'New project');
        expect(created).toBeDefined();
        expect(created!.areaId).toBeUndefined();
        expect(savedTask()).toMatchObject({ title: 'First action', projectId: created!.id });
    });

    it('files into another project at the first tap', async () => {
        const flow = chosen();
        await flow.choose('next');
        syncedProjectStatus('archived');
        flow.step({});
        flow.step({ edit: { type: 'selectProject', value: 'p2' } });

        expect(flow.view.project).not.toHaveProperty('unavailable');
        expect((await flow.choose('fileIt')).notice).toBeNull();
        expect(savedTask()).toMatchObject({ status: 'next', projectId: 'p2' });
    });

    it('moves the item to Trash without a question', async () => {
        const flow = chosen();
        syncedProjectStatus('archived');

        expect((await flow.choose('trash')).notice).toBeNull();
        expect(useTaskStore.getState()._tasksById.get('inbox-a')?.deletedAt).toBeTruthy();
        expect(savedProject().status).toBe('archived');
    });

    it('starts the next item without the line', async () => {
        const flow = chosen();
        syncedProjectStatus('archived');
        await flow.choose('next');
        await flow.choose('fileIt');
        await flow.choose('fileIt');
        await flow.choose('next');

        expect(flow.view.taskId).toBe('inbox-b');
        expect(flow.view.project).not.toHaveProperty('unavailable');
    });
});

const CLOSED = { archived: { status: 'archived' as const }, deleted: { deletedAt: '2026-09-02T00:00:00.000Z' } };
const syncMove = (move: Partial<Task>, closes: { project?: Partial<Project>; section?: 's1'; area?: 'ar1' }) => useTaskStore.setState((state) => {
    const synced = { updatedAt: '2026-09-02T00:00:00.000Z', rev: 9, revBy: 'laptop' };
    const removed = { ...synced, deletedAt: synced.updatedAt };
    const tasks = state._allTasks.map((task) => (task.id === 'inbox-a' ? { ...task, ...move, ...synced } : task));
    const projects = state._allProjects.map((project) => (project.id === 'p1' ? { ...project, ...closes.project, ...synced } : project));
    const sections = state._allSections.map((section) => (section.id === closes.section ? { ...section, ...removed } : section));
    const areas = state._allAreas.map((area) => (area.id === closes.area ? { ...area, ...removed } : area));
    return {
        _allTasks: tasks, tasks, _tasksById: new Map(tasks.map((task) => [task.id, task])),
        _allProjects: projects, projects: projects.filter((project) => !project.deletedAt), _projectsById: new Map(projects.map((project) => [project.id, project])),
        _allSections: sections, sections: sections.filter((section) => !section.deletedAt),
        _allAreas: areas, areas: areas.filter((area) => !area.deletedAt),
    };
});

describe.each([['direct', false], ['prepared', true]] as const)('Process Inbox when another device moved the open item, %s write', (_name, prepared) => {
    it.each((['archived', 'deleted'] as const).flatMap((closed) => (['next', 'someday', 'skip'] as const).flatMap((choice) => (
        [false, true].map((viewed) => ({ closed, choice, viewed }))
    ))))('keeps the new project and section on $choice when the old project is $closed, view read first: $viewed', async ({ closed, choice, viewed }) => {
        await seed({ projectId: 'p1', sectionId: 's1' });
        const flow = new Flow('quick', prepared);
        flow.step({ edit: { type: 'set', field: 'title', value: 'Typed title' } });
        syncMove({ projectId: 'p2', sectionId: 's2' }, { project: CLOSED[closed] });
        if (viewed) {
            flow.step({});
            expect(flow.view.draft).toMatchObject({ title: 'Typed title', projectId: 'p2', sectionId: 's2' });
        }
        if (choice === 'skip') {
            ok(await host.skipInboxProcessingTask({ sessionId: flow.view.sessionId, taskId: 'inbox-a', requestId: generateUUID() }));
        } else {
            await flow.choose(choice);
            expect(flow.view.project).not.toHaveProperty('unavailable');
            expect((await flow.choose('fileIt')).notice).toBeNull();
        }

        expect(savedTask()).toMatchObject({ title: 'Typed title', projectId: 'p2', sectionId: 's2', status: choice === 'skip' ? 'inbox' : choice });
    });

    it('keeps the new area when the old project is archived', async () => {
        await seed({ projectId: 'p1' });
        const flow = new Flow('quick', prepared);
        syncMove({ projectId: undefined, areaId: 'ar2' }, { project: CLOSED.archived });
        await flow.choose('next');
        expect((await flow.choose('fileIt')).notice).toBeNull();

        expect(savedTask()).toMatchObject({ status: 'next', areaId: 'ar2' });
        expect(savedTask().projectId).toBeUndefined();
    });

    it('keeps the new section when the old section is deleted', async () => {
        await seed({ projectId: 'p1', sectionId: 's1' });
        const flow = new Flow('quick', prepared);
        syncMove({ projectId: 'p2', sectionId: 's2' }, { section: 's1' });
        await flow.choose('next');
        expect((await flow.choose('fileIt')).notice).toBeNull();

        expect(savedTask()).toMatchObject({ status: 'next', projectId: 'p2', sectionId: 's2' });
    });

    it('keeps the new area when the old area is deleted', async () => {
        await seed({ areaId: 'ar1' });
        const flow = new Flow('quick', prepared);
        syncMove({ areaId: 'ar2' }, { area: 'ar1' });
        await flow.choose('next');
        expect((await flow.choose('fileIt')).notice).toBeNull();

        expect(savedTask()).toMatchObject({ status: 'next', areaId: 'ar2' });
    });

    it('takes a second move after the first one', async () => {
        await seed({ projectId: 'p1' });
        const flow = new Flow('quick', prepared);
        syncMove({ projectId: 'p2' }, { project: CLOSED.archived });
        flow.step({});
        syncMove({ projectId: undefined, areaId: 'ar1' }, {});
        await flow.choose('next');
        expect((await flow.choose('fileIt')).notice).toBeNull();

        expect(savedTask()).toMatchObject({ status: 'next', areaId: 'ar1' });
        expect(savedTask().projectId).toBeUndefined();
    });

    it('drops a project that the person chose and that then closed, although the item also moved', async () => {
        const flow = new Flow('quick', prepared);
        flow.step({ edit: { type: 'selectProject', value: 'p1' } });
        await flow.choose('next');
        syncMove({ projectId: 'p2' }, { project: CLOSED.archived });

        expect((await flow.choose('fileIt')).notice?.message).toBe(UNAVAILABLE);
        expect(savedTask()).toMatchObject({ status: 'inbox', projectId: 'p2' });
        await flow.choose('fileIt');
        expect(savedTask()).toMatchObject({ status: 'next', projectId: 'p2' });
    });

    it('drops a section that the person chose in a project that then closed, and says so', async () => {
        await seed({ projectId: 'p1' });
        const flow = new Flow('quick', prepared);
        flow.step({ edit: { type: 'setSection', value: 's1' } });
        await flow.choose('next');
        syncMove({ projectId: 'p2' }, { project: CLOSED.archived });

        expect((await flow.choose('fileIt')).notice?.message).toBe(UNAVAILABLE);
        expect(savedTask()).toMatchObject({ status: 'inbox', projectId: 'p2' });
    });

    it('keeps the new project after the app closed and the item opens again', async () => {
        await seed({ projectId: 'p1' });
        const before = new Flow('quick', prepared);
        const { view } = before;
        const resume = JSON.parse(JSON.stringify({ taskId: view.taskId, opened: view.session!.opened, answers: view.session!.answers,
            mode: view.mode, draft: view.draft, suggestionRevision: view.suggestionRevision, waiting: [] }));
        syncMove({ projectId: 'p2' }, { project: CLOSED.archived });
        before.view = start('quick', { resume });
        expect(before.view.draft.projectId).toBe('p2');
        await before.choose('next');
        expect((await before.choose('fileIt')).notice).toBeNull();

        expect(savedTask()).toMatchObject({ status: 'next', projectId: 'p2' });
    });
});

it('Skip does not put the item into a project that became archived', async () => {
    const flow = new Flow('quick');
    flow.step({ edit: { type: 'selectProject', value: 'p1' } });
    syncedProjectStatus('archived');
    ok(await host.skipInboxProcessingTask({ sessionId: flow.view.sessionId, taskId: 'inbox-a', requestId: generateUUID() }));

    expect(savedTask().projectId).toBeUndefined();
});

it('does not write when another device archives the project between Prepare and the write', async () => {
    const flow = new Flow('quick', true);
    flow.step({ edit: { type: 'selectProject', value: 'p1' } });
    await flow.choose('next');
    const request = { sessionId: flow.view.sessionId, taskId: 'inbox-a', step: 'file', decision: { choice: 'fileIt' }, requestId: generateUUID() };
    const plan = ok(host.inboxCommitPrepare(request));
    if (plan.kind !== 'prepared') throw new Error('Expected a prepared write');
    syncedProjectStatus('archived');

    expect(await host.inboxPreparedCommit({ request, prepared: plan.prepared })).toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } });
    expect(savedTask().status).toBe('inbox');
    expect(savedProject().status).toBe('archived');
    flow.step({});
    expect(flow.view.project).toMatchObject({ current: null, unavailable: UNAVAILABLE });
});
