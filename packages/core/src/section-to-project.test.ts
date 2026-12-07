import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
    flushPendingSave,
    mergeAppDataWithStats,
    normalizeAppData,
    planSectionToProject,
    prepareSectionToProject,
    previewSectionToProject,
    replanSectionToProject,
    resetForTests,
    setStorageAdapter,
    useTaskStore,
    validateMergedSyncData,
} from './index';
import type { AppData, Area, Project, Section, Task } from './types';

const now = '2026-12-06T12:00:00.000Z';

const stamp = { createdAt: now, updatedAt: now, rev: 1, revBy: 'dev-a' };
const project = (id: string, title: string, extra: Partial<Project> = {}): Project => ({
    id, title, status: 'active', color: '#3b82f6', order: 0, tagIds: [], ...stamp, ...extra,
});
const section = (id: string, projectId: string, title: string, order: number, extra: Partial<Section> = {}): Section => ({
    id, projectId, title, order, isCollapsed: false, ...stamp, ...extra,
});
const task = (id: string, title: string, extra: Partial<Task> = {}): Task => ({
    id, title, status: 'next', tags: [], contexts: [], ...stamp, ...extra,
});
const area: Area = { id: 'area-1', name: 'Work', color: '#10b981', order: 0, ...stamp };

describe('section to project (#1288)', () => {
    let saved: AppData;

    beforeEach(() => {
        saved = { tasks: [], projects: [], sections: [], areas: [], settings: { deviceId: 'dev-a' } };
        setStorageAdapter({
            getData: async () => saved,
            saveData: async (data) => {
                saved = JSON.parse(JSON.stringify(data)) as AppData;
            },
        });
    });

    afterEach(async () => {
        await flushPendingSave();
        resetForTests();
    });

    const seed = (data: Partial<AppData>) => {
        saved = {
            tasks: data.tasks ?? [],
            projects: data.projects ?? [],
            sections: data.sections ?? [],
            areas: data.areas ?? [],
            settings: { deviceId: 'dev-a', ...(data.settings ?? {}) },
        };
        useTaskStore.setState({
            _allProjects: saved.projects,
            _allSections: saved.sections,
            _allTasks: saved.tasks,
            _allAreas: saved.areas,
            settings: saved.settings,
            persistenceFailure: null,
            lastDataChangeAt: 0,
        });
    };

    const fixture = (sourceExtra: Partial<Project> = {}, sectionExtra: Partial<Section> = {}) => seed({
        areas: [area],
        projects: [
            project('p-src', 'Home', { areaId: 'area-1', order: 0, ...sourceExtra }),
            project('p-other', 'Garden', { areaId: 'area-1', order: 4 }),
        ],
        sections: [
            section('s-conv', 'p-src', 'Kitchen', 0, { description: 'Measure first', ...sectionExtra }),
            section('s-stay', 'p-src', 'Bath', 1),
        ],
        tasks: [
            task('t-2', 'Order tiles', { projectId: 'p-src', sectionId: 's-conv', order: 7, orderNum: 7, status: 'waiting' }),
            task('t-1', 'Measure', { projectId: 'p-src', sectionId: 's-conv', order: 3, orderNum: 3, tags: ['#diy'], dueDate: '2026-12-20' }),
            task('t-3', 'Old idea', { projectId: 'p-src', sectionId: 's-conv', order: 9, orderNum: 9, status: 'someday' }),
            task('t-stay', 'Grout', { projectId: 'p-src', sectionId: 's-stay', order: 0, orderNum: 0 }),
            task('t-del', 'Trashed', { projectId: 'p-src', sectionId: 's-conv', deletedAt: now }),
        ],
    });

    it('creates a project from the section, moves its tasks in order, tombstones the section, and undoes it', async () => {
        fixture();
        const sourceBefore = useTaskStore.getState()._allProjects.find((row) => row.id === 'p-src');
        expect(previewSectionToProject(useTaskStore.getState(), 's-conv'))
            .toEqual({ ok: true, sectionTitle: 'Kitchen', sourceTitle: 'Home', taskCount: 3 });

        const prepared = prepareSectionToProject(useTaskStore.getState(), 's-conv');
        expect(prepared.ok).toBe(true);
        if (!prepared.ok) return;
        const converted = await useTaskStore.getState().convertSectionToProject(prepared.command);
        expect(converted.success).toBe(true);
        if (!converted.success) return;

        const after = useTaskStore.getState();
        const created = after._allProjects.find((row) => row.id === converted.projectId)!;
        expect(created).toMatchObject({
            title: 'Kitchen', supportNotes: 'Measure first', areaId: 'area-1', areaTitle: 'Work',
            status: 'active', isSequential: false, color: '#10b981', order: 5, rev: 1, revBy: 'dev-a',
        });
        expect(created.deletedAt).toBeUndefined();
        expect(after._allProjects.find((row) => row.id === 'p-src')).toEqual(sourceBefore);

        const conv = after._allSections.find((row) => row.id === 's-conv')!;
        expect(conv.deletedAt).toBeTruthy();
        expect(conv.rev).toBe(2);
        expect(conv.revBy).toBe('dev-a');

        const moved = ['t-1', 't-2', 't-3'].map((id) => after._allTasks.find((row) => row.id === id)!);
        expect(moved.map((row) => [row.projectId, row.sectionId, row.order, row.rev])).toEqual([
            [created.id, undefined, 0, 2], [created.id, undefined, 1, 2], [created.id, undefined, 2, 2],
        ]);
        expect(moved.map((row) => row.status)).toEqual(['next', 'waiting', 'someday']);
        expect(moved[0]).toMatchObject({ tags: ['#diy'], dueDate: '2026-12-20' });
        expect(after._allTasks.find((row) => row.id === 't-stay')).toMatchObject({ projectId: 'p-src', sectionId: 's-stay', rev: 1 });
        const detached = after._allTasks.find((row) => row.id === 't-del')!;
        expect([detached.projectId, detached.sectionId, detached.rev]).toEqual(['p-src', undefined, 2]);

        expect(await useTaskStore.getState().convertSectionToProject(prepared.command)).toMatchObject({ success: true });
        const normalized = normalizeAppData(saved);
        expect(validateMergedSyncData(normalized)).toEqual([]);
        expect(saved.projects.some((row) => row.id === created.id)).toBe(true);

        const undone = await useTaskStore.getState().undoSectionToProject(converted.receipt);
        expect(undone).toEqual({ success: true, sectionId: 's-conv', sourceProjectId: 'p-src' });
        const restored = useTaskStore.getState();
        expect(restored._allProjects.find((row) => row.id === created.id)).toMatchObject({ rev: 2 });
        expect(restored._allProjects.find((row) => row.id === created.id)?.deletedAt).toBeTruthy();
        const back = restored._allSections.find((row) => row.id === 's-conv')!;
        expect(back.deletedAt).toBeUndefined();
        expect(back).toMatchObject({ projectId: 'p-src', description: 'Measure first', order: 0, rev: 3 });
        expect(['t-1', 't-2', 't-3'].map((id) => {
            const row = restored._allTasks.find((item) => item.id === id)!;
            return [row.projectId, row.sectionId, row.order, row.rev];
        })).toEqual([['p-src', 's-conv', 3, 3], ['p-src', 's-conv', 7, 3], ['p-src', 's-conv', 9, 3]]);
        expect(restored._allTasks.find((row) => row.id === 't-del')).toMatchObject({ sectionId: 's-conv', rev: 3 });

        expect(await useTaskStore.getState().undoSectionToProject(converted.receipt))
            .toEqual({ success: true, sectionId: 's-conv', sourceProjectId: 'p-src' });
        expect(useTaskStore.getState()._allSections.find((row) => row.id === 's-conv')?.rev).toBe(3);
    });

    it('keeps deferred work deferred and takes the section flow before the project flow', () => {
        fixture({ status: 'someday', perSectionFlow: true }, { isSequential: true });
        const perSection = prepareSectionToProject(useTaskStore.getState(), 's-conv');
        expect(perSection.ok && perSection.command.project).toMatchObject({ status: 'someday', isSequential: true });

        fixture({ status: 'waiting', isSequential: true, sequentialScope: 'section' });
        const sequential = prepareSectionToProject(useTaskStore.getState(), 's-conv');
        expect(sequential.ok && sequential.command.project).toMatchObject({ status: 'waiting', isSequential: true });

        fixture({}, {});
        useTaskStore.setState({ settings: { deviceId: 'dev-a', gtd: { defaultProjectFlowMode: 'sequential' } } });
        const parallel = prepareSectionToProject(useTaskStore.getState(), 's-conv');
        expect(parallel.ok && parallel.command.project.isSequential).toBe(false);
    });

    it('re-plans to the same command from the rows it froze', () => {
        fixture();
        const prepared = prepareSectionToProject(useTaskStore.getState(), 's-conv');
        expect(prepared.ok).toBe(true);
        if (!prepared.ok) return;
        const replanned = replanSectionToProject(prepared.command);
        expect(replanned.ok && replanned.command).toEqual(prepared.command);
    });

    it('blocks archived sources, deleted sections, and reused project ids', () => {
        fixture({ status: 'archived', archivedAt: now });
        expect(previewSectionToProject(useTaskStore.getState(), 's-conv')).toEqual({ ok: false, reason: 'source-inactive' });
        fixture({}, { deletedAt: now });
        expect(previewSectionToProject(useTaskStore.getState(), 's-conv')).toEqual({ ok: false, reason: 'missing-section' });
        fixture();
        expect(planSectionToProject(useTaskStore.getState(), 's-conv', 'p-other', now, 'dev-a', null))
            .toEqual({ ok: false, reason: 'invalid-project-id' });
    });

    it('refuses a stale command and an Undo after the new project changed', async () => {
        fixture();
        const prepared = prepareSectionToProject(useTaskStore.getState(), 's-conv');
        if (!prepared.ok) throw new Error('not prepared');
        await useTaskStore.getState().updateSection('s-conv', { title: 'Kitchen 2' });
        expect(await useTaskStore.getState().convertSectionToProject(prepared.command)).toMatchObject({ success: false, reason: 'conflict' });

        const fresh = prepareSectionToProject(useTaskStore.getState(), 's-conv');
        if (!fresh.ok) throw new Error('not prepared');
        const converted = await useTaskStore.getState().convertSectionToProject(fresh.command);
        if (!converted.success) throw new Error('not converted');
        await useTaskStore.getState().addTask('New in project', { projectId: converted.projectId });
        expect(await useTaskStore.getState().undoSectionToProject(converted.receipt)).toMatchObject({ success: false, reason: 'conflict' });
        expect(useTaskStore.getState()._allSections.find((row) => row.id === 's-conv')?.deletedAt).toBeTruthy();
    });

    it('converges on sync with a peer that has the old data', async () => {
        fixture();
        const peer = JSON.parse(JSON.stringify(saved)) as AppData;
        const prepared = prepareSectionToProject(useTaskStore.getState(), 's-conv');
        if (!prepared.ok) throw new Error('not prepared');
        const converted = await useTaskStore.getState().convertSectionToProject(prepared.command);
        if (!converted.success) throw new Error('not converted');
        await flushPendingSave();

        const first = mergeAppDataWithStats(saved, peer);
        expect(first.stats.tasks.conflicts).toBe(0);
        expect(first.stats.sections.conflicts).toBe(0);
        expect(first.stats.projects.conflicts).toBe(0);
        expect(first.data.sections.find((row) => row.id === 's-conv')?.deletedAt).toBeTruthy();
        expect(first.data.projects.find((row) => row.id === converted.projectId)?.title).toBe('Kitchen');
        expect(first.data.tasks.find((row) => row.id === 't-1')?.projectId).toBe(converted.projectId);
        expect(validateMergedSyncData(first.data)).toEqual([]);
        const second = mergeAppDataWithStats(first.data, first.data);
        expect(second.data).toEqual(first.data);
    });

    it('drops soft-deleted source areaId and skips purged task tombstones during convert and undo', async () => {
        seed({
            areas: [{ ...area, deletedAt: now }],
            projects: [
                project('p-src', 'Home', { areaId: 'area-1', order: 0 }),
                project('p-unassigned', 'Loose', { order: 2 }),
            ],
            sections: [section('s-conv', 'p-src', 'Kitchen', 0)],
            tasks: [
                task('t-live', 'Measure', { projectId: 'p-src', sectionId: 's-conv', order: 0, orderNum: 0 }),
                task('t-del', 'Trashed', { projectId: 'p-src', sectionId: 's-conv', deletedAt: now }),
                task('t-purged', 'Purged', { projectId: 'p-src', sectionId: 's-conv', deletedAt: now, purgedAt: now, rev: 5 }),
            ],
        });

        const prepared = prepareSectionToProject(useTaskStore.getState(), 's-conv');
        expect(prepared.ok).toBe(true);
        if (!prepared.ok) return;
        expect(prepared.command.project.areaId).toBeUndefined();
        expect(prepared.command.detachedTasks.map((entry) => entry.before.id)).toEqual(['t-del']);
        expect(replanSectionToProject(prepared.command)).toEqual(prepared);

        const converted = await useTaskStore.getState().convertSectionToProject(prepared.command);
        expect(converted.success).toBe(true);
        if (!converted.success) return;

        const afterConvert = useTaskStore.getState();
        expect(afterConvert._allProjects.find((row) => row.id === converted.projectId)?.areaId).toBeUndefined();
        expect(afterConvert._allTasks.find((row) => row.id === 't-purged')).toMatchObject({
            sectionId: 's-conv',
            purgedAt: now,
            rev: 5,
        });

        const undone = await useTaskStore.getState().undoSectionToProject(converted.receipt);
        expect(undone).toEqual({ success: true, sectionId: 's-conv', sourceProjectId: 'p-src' });
        expect(useTaskStore.getState()._allTasks.find((row) => row.id === 't-purged')?.rev).toBe(5);
    });
});
