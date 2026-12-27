import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createNativeHostContract } from './native-host-contract';
import { flushPendingSave, resetForTests, setStorageAdapter, useTaskStore } from './store';
import type { Project, Section, Task, TaskStatus } from './types';

const date = '2026-09-01T00:00:00.000Z';
const project = (id: string): Project => ({
    id, title: id, status: 'active', color: '#123456', order: 0, tagIds: [], createdAt: date, updatedAt: date,
});
const task = (id: string, projectId: string, status: TaskStatus, order: number, extra: Partial<Task> = {}): Task => ({
    id, title: `Title ${id}`, status, projectId, order, tags: [], contexts: [], createdAt: date, updatedAt: date, ...extra,
});
const section = (id: string, projectId: string, order: number, extra: Partial<Section> = {}): Section => ({
    id, title: `Section ${id}`, projectId, order, createdAt: date, updatedAt: date, ...extra,
});

describe('native project open tasks', () => {
    beforeEach(() => {
        setStorageAdapter({ getData: vi.fn().mockResolvedValue({
            tasks: [], projects: [], sections: [], areas: [], people: [], settings: {},
        }), saveData: vi.fn().mockResolvedValue(undefined) });
        useTaskStore.setState({
            _allTasks: [], _allProjects: [], _allSections: [], _allAreas: [], _allPeople: [],
            settings: {}, error: null, persistenceFailure: null, isLoading: false, editLockCount: 0, lastDataChangeAt: 0,
        });
    });

    afterEach(async () => {
        await flushPendingSave();
        resetForTests();
        vi.restoreAllMocks();
    });

    it('lists only actionable tasks in project order, with id and title only', async () => {
        const host = createNativeHostContract();
        expect(await host.activate({ writeSafetyReady: true })).toEqual({ ok: true, value: null });
        useTaskStore.setState({
            _allProjects: [project('p1'), project('p2')],
            _allTasks: [
                task('later', 'p1', 'next', 2),
                task('first', 'p1', 'waiting', 0),
                task('done', 'p1', 'done', 1),
                task('reference', 'p1', 'reference', 1),
                task('gone', 'p1', 'next', 1, { deletedAt: date }),
                task('someday', 'p1', 'someday', 1),
                task('other', 'p2', 'next', 0),
            ],
        });

        expect(host.getProjectOpenTasks({ projectIds: ['p1', 'empty'] })).toEqual({ ok: true, value: { version: 1, projects: {
            p1: [{ id: 'first', title: 'Title first' }, { id: 'someday', title: 'Title someday' }, { id: 'later', title: 'Title later' }],
            empty: [],
        } } });
    });

    it.each([
        ['manual order', undefined, ['plan-1', 'plan-2', 'plan-3', 'pack-1', 'pack-2', 'loose', 'orphan']],
        ['the saved title sort', 'title', ['plan-3', 'plan-2', 'plan-1', 'pack-2', 'pack-1', 'orphan', 'loose']],
        ['the saved due date sort', 'due', ['plan-2', 'plan-1', 'plan-3', 'pack-2', 'pack-1', 'orphan', 'loose']],
    ] as const)('lists tasks in the order of the project page with %s', async (_name, taskSortBy, expected) => {
        const host = createNativeHostContract();
        await host.activate({ writeSafetyReady: true });
        useTaskStore.setState({
            _allProjects: [{ ...project('trip'), taskSortBy }],
            _allSections: [section('pack', 'trip', 1), section('plan', 'trip', 0), section('removed', 'trip', 2, { deletedAt: date })],
            _allTasks: [
                task('orphan', 'trip', 'next', 6, { sectionId: 'removed', title: 'A' }),
                task('loose', 'trip', 'next', 0, { title: 'Z' }),
                task('plan-1', 'trip', 'next', 1, { sectionId: 'plan', title: 'G' }),
                task('pack-1', 'trip', 'next', 2, { sectionId: 'pack', title: 'F' }),
                task('plan-2', 'trip', 'waiting', 3, { sectionId: 'plan', title: 'E', dueDate: '2026-09-02' }),
                task('pack-2', 'trip', 'next', 4, { sectionId: 'pack', title: 'D', dueDate: '2026-09-03' }),
                task('plan-3', 'trip', 'next', 5, { sectionId: 'plan', title: 'C' }),
            ],
        });
        const page = host.getProjectDetail({ projectId: 'trip', offset: 0, limit: 50 });
        const open = host.getProjectOpenTasks({ projectIds: ['trip'] });
        if (!page.ok || !open.ok) throw new Error('Project reads failed');

        expect(page.value.items.flatMap((item) => item.type === 'task' ? [item.row.id] : [])).toEqual(expected);
        expect(open.value.projects.trip.map(({ id }) => id)).toEqual(expected);
        expect(Object.keys(open.value.projects.trip[0])).toEqual(['id', 'title']);
    });

    it('refuses unbounded or malformed input', async () => {
        const host = createNativeHostContract();
        await host.activate({ writeSafetyReady: true });
        for (const input of [{}, { projectIds: 'p1' }, { projectIds: [''] }, { projectIds: [1] }, { projectIds: [], extra: true },
            { projectIds: Array.from({ length: 1_001 }, (_, index) => `p${index}`) }]) {
            expect(host.getProjectOpenTasks(input as never)).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
        }
    });
});
