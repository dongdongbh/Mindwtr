import { describe, expect, it } from 'vitest';
import { planAppDataTaskUpdate } from './app-data-task-mutations';
import type { AppData, Area, Project, Section, Task } from './types';

const nowIso = '2026-06-15T12:00:00.000Z';

const makeTask = (overrides: Partial<Task> = {}): Task => ({
    id: 'task-1',
    title: 'Write release summary',
    status: 'next',
    tags: [],
    contexts: [],
    createdAt: '2026-06-01T08:00:00.000Z',
    updatedAt: '2026-06-01T08:00:00.000Z',
    rev: 1,
    revBy: 'dev-1',
    ...overrides,
});

const makeProject = (overrides: Partial<Project> = {}): Project => ({
    id: 'proj-1',
    title: 'Launch',
    status: 'active',
    color: '#3b82f6',
    order: 0,
    tagIds: [],
    createdAt: '2026-06-01T08:00:00.000Z',
    updatedAt: '2026-06-01T08:00:00.000Z',
    ...overrides,
});

const makeSection = (overrides: Partial<Section> = {}): Section => ({
    id: 'sec-1',
    projectId: 'proj-1',
    title: 'Prep',
    order: 0,
    createdAt: '2026-06-01T08:00:00.000Z',
    updatedAt: '2026-06-01T08:00:00.000Z',
    ...overrides,
});

const makeArea = (overrides: Partial<Area> = {}): Area => ({
    id: 'area-1',
    name: 'Work',
    order: 0,
    createdAt: '2026-06-01T08:00:00.000Z',
    updatedAt: '2026-06-01T08:00:00.000Z',
    ...overrides,
});

const makeData = (overrides: Partial<AppData> = {}): AppData => ({
    tasks: [makeTask()],
    projects: [],
    sections: [],
    areas: [],
    settings: {},
    ...overrides,
});

describe('planAppDataTaskUpdate', () => {
    it('returns not_found for missing or soft-deleted tasks by default', () => {
        const missing = planAppDataTaskUpdate({
            data: makeData(),
            taskId: 'missing',
            updates: { title: 'Updated' },
            nowIso,
            deviceId: 'dev-a',
        });
        expect(missing).toMatchObject({ ok: false, code: 'not_found' });

        const deleted = planAppDataTaskUpdate({
            data: makeData({ tasks: [makeTask({ deletedAt: nowIso })] }),
            taskId: 'task-1',
            updates: { title: 'Updated' },
            nowIso,
            deviceId: 'dev-a',
        });
        expect(deleted).toMatchObject({ ok: false, code: 'not_found' });
    });

    it('rejects invalid cancelledAt timestamps and task recurrence inside repeatAfterCount projects', () => {
        const badCancel = planAppDataTaskUpdate({
            data: makeData(),
            taskId: 'task-1',
            updates: { cancelledAt: '2026-06-15' },
            nowIso,
            deviceId: 'dev-a',
        });
        expect(badCancel).toMatchObject({ ok: false, code: 'invalid_update' });

        const repeatingProject = makeProject({ id: 'proj-rep', repeatAfterCount: 1, repeatAfterUnit: 'week' });
        const badRecurrence = planAppDataTaskUpdate({
            data: makeData({ projects: [repeatingProject] }),
            taskId: 'task-1',
            updates: { projectId: 'proj-rep', recurrence: 'daily' },
            nowIso,
            deviceId: 'dev-a',
        });
        expect(badRecurrence).toMatchObject({ ok: false, code: 'invalid_update' });
    });

    it('enforces container move hierarchy by clearing direct areaId and stale sectionId when moving into a project', () => {
        const area = makeArea();
        const project = makeProject();
        const otherSection = makeSection({ id: 'sec-other', projectId: 'proj-other' });
        const task = makeTask({ areaId: area.id, sectionId: otherSection.id });
        const result = planAppDataTaskUpdate({
            data: makeData({
                tasks: [task],
                projects: [project],
                sections: [otherSection],
                areas: [area],
            }),
            taskId: task.id,
            updates: { projectId: project.id },
            nowIso,
            deviceId: 'dev-a',
        });
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.updatedTask.projectId).toBe(project.id);
        expect(result.updatedTask.areaId).toBeUndefined();
        expect(result.updatedTask.sectionId).toBeUndefined();
    });

    it('enforces focusTaskLimit and refuses focus updates when the cap is reached', () => {
        const focused = makeTask({ id: 'focused-1', isFocusedToday: true });
        const target = makeTask({ id: 'task-2', isFocusedToday: false });
        const result = planAppDataTaskUpdate({
            data: makeData({
                tasks: [focused, target],
                settings: { gtd: { focusTaskLimit: 1 } },
            }),
            taskId: target.id,
            updates: { isFocusedToday: true },
            nowIso,
            deviceId: 'dev-a',
        });
        expect(result).toMatchObject({
            ok: false,
            code: 'focus_limit_refused',
            focusOutcome: 'refused-limit',
            focusedCount: 1,
        });
    });

    it('creates a stamped recurring follow-up once and deduplicates repeat completions', () => {
        const recurring = makeTask({
            id: 'rec-1',
            title: 'Weekly review',
            recurrence: 'weekly',
            dueDate: '2026-06-15',
        });
        const first = planAppDataTaskUpdate({
            data: makeData({ tasks: [recurring] }),
            taskId: recurring.id,
            updates: { status: 'done' },
            nowIso,
            deviceId: 'cloud-api',
            createId: () => 'rec-follow-1',
        });
        expect(first.ok).toBe(true);
        if (!first.ok) return;
        expect(first.recurringFollowUpTask).toMatchObject({
            id: 'rec-follow-1',
            rev: 1,
            revBy: 'cloud-api',
            status: 'next',
        });
        expect(first.data.tasks).toHaveLength(2);

        const second = planAppDataTaskUpdate({
            data: {
                ...first.data,
                tasks: first.data.tasks.map((task) => task.id === recurring.id ? recurring : task),
            },
            taskId: recurring.id,
            updates: { status: 'done' },
            nowIso,
            deviceId: 'cloud-api',
            createId: () => 'rec-follow-2',
        });
        expect(second.ok).toBe(true);
        if (!second.ok) return;
        expect(second.recurringFollowUpTask).toBeNull();
        expect(second.data.tasks).toHaveLength(2);
    });

    it('reactivates archived projects, retains taxonomy, and detects unchanged updates', () => {
        const archivedProject = makeProject({
            id: 'proj-arch',
            status: 'archived',
            archivedAt: '2026-06-10T00:00:00.000Z',
        });
        const archivedTask = makeTask({
            id: 'task-arch',
            status: 'archived',
            projectId: archivedProject.id,
            projectArchivedAt: '2026-06-10T00:00:00.000Z',
            archivedAt: '2026-06-10T00:00:00.000Z',
        });
        const reopened = planAppDataTaskUpdate({
            data: makeData({
                tasks: [archivedTask],
                projects: [archivedProject],
            }),
            taskId: archivedTask.id,
            updates: { status: 'next', contexts: ['@office'] },
            nowIso,
            deviceId: 'dev-a',
        });
        expect(reopened.ok).toBe(true);
        if (!reopened.ok) return;
        expect(reopened.unchanged).toBe(false);
        expect(reopened.reactivatedProjectIds).toEqual(['proj-arch']);
        expect(reopened.data.projects[0]?.status).toBe('active');
        expect(reopened.data.settings.taxonomy?.contexts?.map((entry) => entry.token)).toContain('@office');

        const noop = planAppDataTaskUpdate({
            data: reopened.data,
            taskId: archivedTask.id,
            updates: { title: reopened.updatedTask.title },
            nowIso: '2026-06-15T12:05:00.000Z',
            deviceId: 'dev-a',
        });
        expect(noop.ok).toBe(true);
        if (!noop.ok) return;
        expect(noop.unchanged).toBe(true);
    });

    it('rejects non-actionable edits on archive-owned sections by default and allows them only when preserveArchiveSectionReference is set', () => {
        const archivedAt = '2026-06-10T00:00:00.000Z';
        const archivedProject = makeProject({
            id: 'proj-arch',
            status: 'archived',
            archivedAt,
            updatedAt: archivedAt,
        });
        const archivedSection = makeSection({
            id: 'sec-arch',
            projectId: archivedProject.id,
            deletedAt: archivedAt,
            projectArchivedAt: archivedAt,
            updatedAt: archivedAt,
        });
        const archivedTask = makeTask({
            id: 'task-arch',
            status: 'done',
            completedAt: archivedAt,
            projectId: archivedProject.id,
            sectionId: archivedSection.id,
            projectArchivedAt: archivedAt,
            updatedAt: archivedAt,
        });
        const data = makeData({
            tasks: [archivedTask],
            projects: [archivedProject],
            sections: [archivedSection],
        });

        const rejected = planAppDataTaskUpdate({
            data,
            taskId: archivedTask.id,
            updates: { description: 'Keep archived note' },
            nowIso,
            deviceId: 'dev-a',
        });
        expect(rejected).toEqual({ ok: false, code: 'invalid_update', error: 'Section not found' });

        const preserved = planAppDataTaskUpdate({
            data,
            taskId: archivedTask.id,
            updates: { description: 'Keep archived note' },
            nowIso,
            deviceId: 'dev-a',
            preserveArchiveSectionReference: true,
        });
        expect(preserved.ok).toBe(true);
        if (!preserved.ok) return;
        expect(preserved.updatedTask.description).toBe('Keep archived note');
        expect(preserved.updatedTask.sectionId).toBe(archivedSection.id);
        expect(preserved.data.projects[0]?.status).toBe('archived');
    });
});
