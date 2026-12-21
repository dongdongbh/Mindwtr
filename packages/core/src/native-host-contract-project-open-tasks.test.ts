import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createNativeHostContract } from './native-host-contract';
import { flushPendingSave, resetForTests, setStorageAdapter, useTaskStore } from './store';
import type { Project, Task, TaskStatus } from './types';

const date = '2026-09-01T00:00:00.000Z';
const project = (id: string): Project => ({
    id, title: id, status: 'active', color: '#123456', order: 0, tagIds: [], createdAt: date, updatedAt: date,
});
const task = (id: string, projectId: string, status: TaskStatus, order: number, extra: Partial<Task> = {}): Task => ({
    id, title: `Title ${id}`, status, projectId, order, tags: [], contexts: [], createdAt: date, updatedAt: date, ...extra,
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

    it('refuses unbounded or malformed input', async () => {
        const host = createNativeHostContract();
        await host.activate({ writeSafetyReady: true });
        for (const input of [{}, { projectIds: 'p1' }, { projectIds: [''] }, { projectIds: [1] }, { projectIds: [], extra: true },
            { projectIds: Array.from({ length: 1_001 }, (_, index) => `p${index}`) }]) {
            expect(host.getProjectOpenTasks(input as never)).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
        }
    });
});
