import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
    createSectionMoveToProjectPreviewer,
    flushPendingSave,
    mergeAppDataWithStats,
    normalizeAppData,
    prepareSectionMoveToProject,
    previewSectionMoveToProject,
    resetForTests,
    setStorageAdapter,
    useTaskStore,
    validateMergedSyncData,
} from './index';
import type { AppData, Project, Section, Task } from './types';

const now = '2026-12-04T12:00:00.000Z';

const baseProject = (id: string, title: string, extra: Partial<Project> = {}): Project => ({
    id,
    title,
    status: 'active',
    color: '#3b82f6',
    order: 0,
    tagIds: [],
    createdAt: now,
    updatedAt: now,
    rev: 1,
    revBy: 'dev-a',
    ...extra,
});

const baseSection = (id: string, projectId: string, title: string, order: number, extra: Partial<Section> = {}): Section => ({
    id,
    projectId,
    title,
    order,
    isCollapsed: false,
    createdAt: now,
    updatedAt: now,
    rev: 1,
    revBy: 'dev-a',
    ...extra,
});

const baseTask = (id: string, title: string, extra: Partial<Task> = {}): Task => ({
    id,
    title,
    status: 'next',
    tags: [],
    contexts: [],
    createdAt: now,
    updatedAt: now,
    rev: 1,
    revBy: 'dev-a',
    ...extra,
});

describe('section move to project (#1632)', () => {
    let saved: AppData | null = null;

    beforeEach(() => {
        saved = { tasks: [], projects: [], sections: [], areas: [], settings: { deviceId: 'dev-a' } };
        setStorageAdapter({
            getData: async () => saved!,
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

    it('moves section with notes, tasks, order, and fields to end of destination project and supports Undo', async () => {
        const src = baseProject('p-src', 'Source', { isSequential: true, sequentialScope: 'project' });
        const dst = baseProject('p-dst', 'Destination', { isSequential: false, areaId: 'area-dst' });
        const secMove = baseSection('s-move', 'p-src', 'Phase 2', 0, { description: 'Important notes', isSequential: true });
        const secStay = baseSection('s-stay', 'p-src', 'Phase 1', 1);
        const secDstExisting = baseSection('s-dst-0', 'p-dst', 'Existing', 2);

        const t1 = baseTask('t-1', 'First', {
            projectId: 'p-src',
            sectionId: 's-move',
            order: 2,
            orderNum: 2,
            priority: 'high',
            tags: ['#work'],
            contexts: ['@desk'],
            dueDate: '2026-12-20',
            description: 'Task details',
            checklist: [{ id: 'c1', title: 'Step 1', isCompleted: true }],
        });
        const t2 = baseTask('t-2', 'Second', {
            projectId: 'p-src',
            sectionId: 's-move',
            order: 5,
            orderNum: 5,
            status: 'done',
            completedAt: now,
        });
        const tStay = baseTask('t-stay', 'Stay in source', { projectId: 'p-src', sectionId: 's-stay', order: 0, orderNum: 0 });
        const tDst = baseTask('t-dst', 'Already in dest', { projectId: 'p-dst', sectionId: 's-dst-0', order: 4, orderNum: 4 });
        const tDeleted = baseTask('t-del', 'Trashed', { projectId: 'p-src', sectionId: 's-move', deletedAt: now });

        seed({
            areas: [{ id: 'area-dst', name: 'Work', order: 0, createdAt: now, updatedAt: now, rev: 1, revBy: 'dev-a' }],
            projects: [src, dst],
            sections: [secMove, secStay, secDstExisting],
            tasks: [t2, t1, tStay, tDst, tDeleted],
        });

        const state = useTaskStore.getState();
        const previewer = createSectionMoveToProjectPreviewer(state, 's-move');
        expect(previewer('p-src')).toEqual({ ok: false, reason: 'same-project' });
        expect(previewer('p-dst')).toMatchObject({
            ok: true,
            sectionTitle: 'Phase 2',
            sourceTitle: 'Source',
            destinationTitle: 'Destination',
            taskCount: 2,
            completedCount: 1,
            archivedCount: 0,
        });

        const prepared = prepareSectionMoveToProject(state, 's-move', 'p-dst');
        expect(prepared.ok).toBe(true);
        if (!prepared.ok) return;

        const moved = await useTaskStore.getState().moveSectionToProject(prepared.command);
        expect(moved.success).toBe(true);
        if (!moved.success) return;

        const after = useTaskStore.getState();
        const movedSection = after._allSections.find((s) => s.id === 's-move')!;
        expect(movedSection.projectId).toBe('p-dst');
        expect(movedSection.order).toBe(3);
        expect(movedSection.description).toBe('Important notes');
        expect(movedSection.isSequential).toBe(true);
        expect(movedSection.rev).toBe(2);

        const afterT1 = after._allTasks.find((t) => t.id === 't-1')!;
        const afterT2 = after._allTasks.find((t) => t.id === 't-2')!;
        expect(afterT1.projectId).toBe('p-dst');
        expect(afterT1.sectionId).toBe('s-move');
        expect(afterT1.areaId).toBeUndefined();
        expect(afterT1.priority).toBe('high');
        expect(afterT1.tags).toEqual(['#work']);
        expect(afterT1.contexts).toEqual(['@desk']);
        expect(afterT1.dueDate).toBe('2026-12-20');
        expect(afterT1.description).toBe('Task details');
        expect(afterT1.checklist).toEqual([{ id: 'c1', title: 'Step 1', isCompleted: true }]);
        expect(afterT2.projectId).toBe('p-dst');
        expect(afterT2.sectionId).toBe('s-move');
        expect(afterT2.status).toBe('done');
        expect(afterT1.orderNum!).toBeLessThan(afterT2.orderNum!);
        expect(afterT1.orderNum!).toBeGreaterThan(4);

        expect(after._allTasks.find((t) => t.id === 't-stay')?.projectId).toBe('p-src');
        expect(after._allTasks.find((t) => t.id === 't-del')?.sectionId).toBeUndefined();

        expect(after._allProjects.find((p) => p.id === 'p-src')?.isSequential).toBe(true);
        expect(after._allProjects.find((p) => p.id === 'p-dst')?.isSequential).toBe(false);

        const replayed = await useTaskStore.getState().moveSectionToProject(prepared.command);
        expect(replayed.success).toBe(true);

        const normalized = normalizeAppData(saved!);
        expect(validateMergedSyncData(normalized)).toEqual([]);
        expect(normalizeAppData(normalized)).toEqual(normalized);

        const undone = await useTaskStore.getState().undoMoveSectionToProject(moved.receipt);
        expect(undone).toEqual({ success: true, sectionId: 's-move', sourceProjectId: 'p-src' });

        const restored = useTaskStore.getState();
        const restoredSection = restored._allSections.find((s) => s.id === 's-move')!;
        expect(restoredSection.projectId).toBe('p-src');
        expect(restoredSection.order).toBe(0);
        expect(restoredSection.rev).toBe(3);
        const restoredT1 = restored._allTasks.find((t) => t.id === 't-1')!;
        expect(restoredT1.projectId).toBe('p-src');
        expect(restoredT1.sectionId).toBe('s-move');
        expect(restoredT1.orderNum).toBe(2);
        expect(restored._allTasks.find((t) => t.id === 't-del')?.sectionId).toBe('s-move');

        const undoReplay = await useTaskStore.getState().undoMoveSectionToProject(moved.receipt);
        expect(undoReplay).toEqual({ success: true, sectionId: 's-move', sourceProjectId: 'p-src' });
    });

    it('rejects archived source or archived destination and converges cleanly on sync', async () => {
        const src = baseProject('p-src', 'Source');
        const dst = baseProject('p-dst', 'Destination');
        const archived = baseProject('p-arch', 'Archived', { status: 'archived', archivedAt: now });
        const sec = baseSection('s-1', 'p-src', 'Build', 0);
        const task = baseTask('t-1', 'Ship', { projectId: 'p-src', sectionId: 's-1', order: 0, orderNum: 0 });
        const deletedTask = baseTask('t-del', 'Old', { projectId: 'p-src', sectionId: 's-1', deletedAt: now });

        seed({ projects: [src, dst, archived], sections: [sec], tasks: [task, deletedTask] });
        const peerBefore = JSON.parse(JSON.stringify(saved)) as AppData;

        expect(previewSectionMoveToProject(useTaskStore.getState(), 's-1', 'p-arch')).toEqual({
            ok: false,
            reason: 'destination-inactive',
        });

        const prepared = prepareSectionMoveToProject(useTaskStore.getState(), 's-1', 'p-dst');
        expect(prepared.ok).toBe(true);
        if (!prepared.ok) return;
        const moved = await useTaskStore.getState().moveSectionToProject(prepared.command);
        expect(moved.success).toBe(true);

        const firstMerge = mergeAppDataWithStats(saved!, peerBefore);
        expect(firstMerge.stats.tasks.conflicts).toBe(0);
        expect(firstMerge.stats.sections.conflicts).toBe(0);
        expect(firstMerge.data.sections.find((s) => s.id === 's-1')?.projectId).toBe('p-dst');
        expect(firstMerge.data.tasks.find((t) => t.id === 't-1')?.projectId).toBe('p-dst');
        expect(validateMergedSyncData(firstMerge.data)).toEqual([]);

        const secondMerge = mergeAppDataWithStats(firstMerge.data, firstMerge.data);
        expect(secondMerge.stats.tasks.conflicts).toBe(0);
        expect(secondMerge.stats.sections.conflicts).toBe(0);
        expect(secondMerge.data).toEqual(firstMerge.data);
    });

    it('leaves purged task tombstones untouched during section move and undo', async () => {
        const src = baseProject('p-src', 'Source');
        const dst = baseProject('p-dst', 'Destination');
        const sec = baseSection('s-1', 'p-src', 'Build', 0);
        const live = baseTask('t-live', 'Ship', { projectId: 'p-src', sectionId: 's-1', order: 0, orderNum: 0 });
        const deleted = baseTask('t-del', 'Trashed', { projectId: 'p-src', sectionId: 's-1', deletedAt: now });
        const purged = baseTask('t-purged', 'Purged', { projectId: 'p-src', sectionId: 's-1', deletedAt: now, purgedAt: now, rev: 7 });

        seed({ projects: [src, dst], sections: [sec], tasks: [live, deleted, purged] });
        const prepared = prepareSectionMoveToProject(useTaskStore.getState(), 's-1', 'p-dst');
        expect(prepared.ok).toBe(true);
        if (!prepared.ok) return;
        expect(prepared.command.detachedTasks.map((entry) => entry.before.id)).toEqual(['t-del']);

        const moved = await useTaskStore.getState().moveSectionToProject(prepared.command);
        expect(moved.success).toBe(true);
        if (!moved.success) return;
        expect(useTaskStore.getState()._allTasks.find((row) => row.id === 't-purged')).toMatchObject({
            sectionId: 's-1',
            purgedAt: now,
            rev: 7,
        });

        const undone = await useTaskStore.getState().undoMoveSectionToProject(moved.receipt);
        expect(undone).toEqual({ success: true, sectionId: 's-1', sourceProjectId: 'p-src' });
        expect(useTaskStore.getState()._allTasks.find((row) => row.id === 't-purged')?.rev).toBe(7);

        const purgedAfterDetached = await useTaskStore.getState().moveSectionToProject(
            (prepareSectionMoveToProject(useTaskStore.getState(), 's-1', 'p-dst') as { ok: true; command: ReturnType<typeof prepareSectionMoveToProject> extends { ok: true; command: infer C } ? C : never }).command,
        );
        expect(purgedAfterDetached.success).toBe(true);
        if (!purgedAfterDetached.success) return;
        useTaskStore.setState((state) => ({
            _allTasks: state._allTasks.map((row) => (row.id === 't-del' ? { ...row, purgedAt: now } : row)),
        }));
        expect(await useTaskStore.getState().undoMoveSectionToProject(purgedAfterDetached.receipt)).toMatchObject({
            success: false,
            reason: 'conflict',
        });
    });
});
