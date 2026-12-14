import { describe, expect, it, vi } from 'vitest';
import type { Task } from '@mindwtr/core';

import { saveSortAsManualOrder } from './project-sort-once';

const task = (id: string, title: string, extra: Partial<Task> = {}): Task => ({
    id, title, status: 'next', projectId: 'p', tags: [], contexts: [],
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', ...extra,
});

describe('saveSortAsManualOrder (#1683)', () => {
    const tasks = [
        task('c', 'Charlie', { sectionId: 's1', order: 0 }),
        task('a', 'Alpha', { sectionId: 's1', order: 1 }),
        task('b', 'Bravo', { sectionId: 's1', order: 2, status: 'done' }),
        task('z', 'Zulu', { order: 0 }),
        task('y', 'Yankee', { order: 1 }),
        task('gone', 'Aardvark', { sectionId: 's1', order: 3, deletedAt: '2026-01-02T00:00:00.000Z' }),
        task('other', 'Other project', { projectId: 'q' }),
    ];

    it('writes the sorted order of each section into the manual order, then switches the sort to Default', async () => {
        const calls: unknown[][] = [];
        const actions = {
            reorderProjectTasks: vi.fn(async (...args: unknown[]) => { calls.push(['reorder', ...args]); }),
            updateProject: vi.fn(async (...args: unknown[]) => { calls.push(['update', ...args]); return { success: true }; }),
        };
        await saveSortAsManualOrder(actions, { id: 'p', taskSortBy: 'title' }, tasks, 'title');
        expect(calls).toEqual([
            ['reorder', 'p', ['a', 'b', 'c'], 's1'],
            ['reorder', 'p', ['y', 'z'], null],
            ['update', 'p', { taskSortBy: 'default' }],
        ]);
    });

    it('returns an undo that restores the old manual order and the old sort', async () => {
        const actions = {
            reorderProjectTasks: vi.fn(async () => undefined),
            updateProject: vi.fn(async () => ({ success: true })),
        };
        const undo = await saveSortAsManualOrder(actions, { id: 'p', taskSortBy: 'title' }, tasks, 'title');
        actions.reorderProjectTasks.mockClear();
        actions.updateProject.mockClear();
        await undo();
        expect(actions.reorderProjectTasks.mock.calls).toEqual([
            ['p', ['c', 'a', 'b'], 's1'],
            ['p', ['z', 'y'], null],
        ]);
        expect(actions.updateProject).toHaveBeenCalledWith('p', { taskSortBy: 'title' });
    });

    it('throws when the project update fails', async () => {
        const actions = {
            reorderProjectTasks: vi.fn(async () => undefined),
            updateProject: vi.fn(async () => ({ success: false, error: 'locked' })),
        };
        await expect(saveSortAsManualOrder(actions, { id: 'p', taskSortBy: 'due' }, tasks, 'due')).rejects.toThrow('locked');
    });
});
