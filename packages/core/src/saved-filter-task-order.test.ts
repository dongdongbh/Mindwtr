import { describe, expect, it } from 'vitest';
import {
    SAVED_FILTER_TASK_ORDER_LIMIT,
    getActiveSavedFilterTaskOrder,
    sortTasksBySavedFilterOrder,
} from './saved-filter-task-order';
import { planSavedFilterTaskOrder, type SavedFilterTaskOrderChange } from './saved-filter-task-order-plan';
import { keepSavedFilters, markSavedFilterDeleted, normalizeSavedFilters } from './saved-filters';
import { buildNextRecurringTask, projectNextRecurringTask } from './recurrence';
import type { SavedFilter, Task } from './types';

const at = (seconds: number) => new Date(Date.UTC(2026, 11, 1, 0, 0, seconds)).toISOString();
const task = (id: string, created = 0, fields: Partial<Task> = {}): Task => ({
    id, title: id, status: 'next', tags: [], contexts: ['@groceries'], createdAt: at(created), updatedAt: at(created), ...fields,
});
const groceries: SavedFilter = {
    id: 'f1', name: 'Groceries', view: 'focus', criteria: { contexts: ['@groceries'] }, createdAt: at(0), updatedAt: at(0),
};
const ids = (tasks: readonly { id: string }[]) => tasks.map(({ id }) => id);
const recordOf = (filters: readonly SavedFilter[] | undefined) => (
    filters?.find((filter) => filter.id === 'task-order:f1') as unknown as Record<string, unknown> | undefined
);
const orderRecord = (fields: Record<string, unknown>) => ({
    id: 'task-order:f1', name: 'Groceries (order)', view: 'taskOrder', criteria: {}, createdAt: at(1), updatedAt: at(1), ...fields,
}) as unknown as SavedFilter;

const shown = (filters: SavedFilter[], tasks: Task[]) => {
    const order = getActiveSavedFilterTaskOrder(filters, 'f1');
    return order ? sortTasksBySavedFilterOrder(tasks, order) : tasks;
};
const change = (filters: SavedFilter[], tasks: Task[], next: SavedFilterTaskOrderChange, allTasks = tasks, seconds = 60) => (
    planSavedFilterTaskOrder({ savedFilters: filters, filterId: 'f1', change: next, shownTasks: shown(filters, tasks), allTasks, nowIso: at(seconds) })
);
const activated = (tasks: Task[], filters: SavedFilter[] = [groceries]) => change(filters, tasks, { type: 'activate' })!.savedFilters;

describe('My order of a saved filter', () => {
    it('starts with the order on screen the first time', () => {
        const tasks = [task('milk', 3), task('bread', 1), task('eggs', 2)];
        const filters = activated(tasks);
        expect(ids(shown(filters, [...tasks].reverse()))).toEqual(['milk', 'bread', 'eggs']);
        expect(filters[0]).toBe(groceries);
        expect(recordOf(filters)).toMatchObject({ name: 'Groceries (order)', view: 'taskOrder', active: true, criteria: {}, updatedAt: at(60) });
    });

    it('brings the stored positions back, not the order on screen, when it is chosen again', () => {
        const tasks = [task('a', 1), task('b', 2), task('c', 3)];
        const moved = change(activated(tasks), tasks, { type: 'move', orderedIds: ['c', 'a', 'b'] })!.savedFilters;
        const off = change(moved, tasks, { type: 'deactivate' })!.savedFilters;
        expect(getActiveSavedFilterTaskOrder(off, 'f1')).toBeNull();
        const again = planSavedFilterTaskOrder({
            savedFilters: off, filterId: 'f1', change: { type: 'activate' }, shownTasks: tasks, allTasks: tasks, nowIso: at(90),
        })!.savedFilters;
        expect(ids(shown(again, tasks))).toEqual(['c', 'a', 'b']);
    });

    it('puts a new matching task at the end and keeps the place of a reopened task', () => {
        const tasks = [task('a', 1), task('b', 2), task('c', 3)];
        const filters = change(activated(tasks), tasks, { type: 'move', orderedIds: ['c', 'b', 'a'] })!.savedFilters;
        const withoutB = [tasks[0], tasks[2], task('new', 0)];
        expect(ids(shown(filters, withoutB))).toEqual(['c', 'a', 'new']);
        const done = { ...tasks[1], status: 'done' as const };
        const movedWithoutB = change(filters, withoutB, { type: 'move', orderedIds: ['new', 'c', 'a'] }, [...withoutB, done])!.savedFilters;
        expect(ids(shown(movedWithoutB, [...withoutB, tasks[1]]))).toEqual(['new', 'b', 'c', 'a']);
    });

    it('moves only the tasks of one group and leaves every other place alone', () => {
        const tasks = ['a1', 'b1', 'a2', 'b2', 'a3'].map((id, index) => task(id, index));
        const filters = change(activated(tasks), tasks, { type: 'move', orderedIds: ['a3', 'a1', 'a2'] })!.savedFilters;
        expect(ids(shown(filters, tasks))).toEqual(['a3', 'b1', 'a1', 'b2', 'a2']);
    });

    it('ignores task ids that the filter does not show', () => {
        const tasks = [task('a', 1), task('b', 2)];
        const filters = change(activated(tasks), tasks, { type: 'move', orderedIds: ['ghost', 'b', 'b', 'a'] })!.savedFilters;
        expect(recordOf(filters)?.taskKeys).toEqual(['b', 'a']);
    });

    it('counts a task once when the screen shows it in two groups', () => {
        const [a, b, c] = [task('a', 1), task('b', 2), task('c', 3)];
        const plan = (filters: SavedFilter[], next: SavedFilterTaskOrderChange) => planSavedFilterTaskOrder({
            savedFilters: filters, filterId: 'f1', change: next, shownTasks: [a, b, a, c], allTasks: [a, b, c], nowIso: at(60),
        })!.savedFilters;
        const filters = plan([groceries], { type: 'activate' });
        expect(recordOf(filters)?.taskKeys).toEqual(['a', 'b', 'c']);
        expect(recordOf(plan(filters, { type: 'move', orderedIds: ['c', 'b', 'a'] }))?.taskKeys).toEqual(['c', 'b', 'a']);
    });

    it('writes nothing when nothing changes', () => {
        const tasks = [task('a', 1), task('b', 2)];
        const filters = activated(tasks);
        expect(change([groceries], tasks, { type: 'deactivate' })).toBeNull();
        expect(change([groceries], tasks, { type: 'move', orderedIds: ['b', 'a'] })).toBeNull();
        expect(change(filters, tasks, { type: 'activate' })).toBeNull();
        expect(change(filters, tasks, { type: 'move', orderedIds: ['a', 'b'] })).toBeNull();
        const renamed = filters.map((filter) => filter.id === 'f1' ? { ...filter, name: 'Shop' } : filter);
        expect(change(renamed, tasks, { type: 'move', orderedIds: ['a', 'b'] })).toBeNull();
        expect(recordOf(change(renamed, tasks, { type: 'move', orderedIds: ['b', 'a'] })!.savedFilters)?.name).toBe('Shop (order)');
    });

    it('refuses a filter that is missing or deleted', () => {
        expect(change([], [task('a')], { type: 'activate' })).toBeNull();
        expect(change(markSavedFilterDeleted([groceries], 'f1', at(5)), [task('a')], { type: 'activate' })).toBeNull();
    });

    it('keeps two filters apart', () => {
        const tasks = [task('a', 1), task('b', 2)];
        const other: SavedFilter = { ...groceries, id: 'f2', name: 'Other' };
        const first = activated(tasks, [groceries, other]);
        const both = planSavedFilterTaskOrder({
            savedFilters: first, filterId: 'f2', change: { type: 'activate' }, shownTasks: [tasks[1], tasks[0]], allTasks: tasks, nowIso: at(60),
        })!.savedFilters;
        const movedFirst = change(both, tasks, { type: 'move', orderedIds: ['b', 'a'] })!.savedFilters;
        const movedBack = change(movedFirst, tasks, { type: 'move', orderedIds: ['a', 'b'] })!.savedFilters;
        expect(getActiveSavedFilterTaskOrder(movedBack, 'f1')).toEqual(['a', 'b']);
        expect(getActiveSavedFilterTaskOrder(movedBack, 'f2')).toEqual(['b', 'a']);
    });
});

describe('My order and repeating tasks', () => {
    const complete = (source: Task, id: string, seconds: number): Task => (
        buildNextRecurringTask(source, at(seconds), 'next', projectNextRecurringTask(source, at(seconds)), () => id)!
    );

    it('gives the next repeats the place of the first one without a write', () => {
        const milk = task('milk', 1, { recurrence: 'weekly', dueDate: '2026-12-01' });
        const tasks = [task('bread', 2), milk, task('eggs', 3)];
        const filters = activated(tasks);
        const second = complete(milk, 'milk-2', 100);
        const third = complete(second, 'milk-3', 200);
        expect(ids(shown(filters, [third, task('new', 4), tasks[2], tasks[0]]))).toEqual(['bread', 'milk-3', 'eggs', 'new']);

        const moved = change(filters, [tasks[0], third, tasks[2]], { type: 'move', orderedIds: ['milk-3', 'bread', 'eggs'] })!.savedFilters;
        const fourth = complete(third, 'milk-4', 300);
        expect(ids(shown(moved, [tasks[0], fourth, tasks[2]]))).toEqual(['milk-4', 'bread', 'eggs']);
        expect(recordOf(moved)?.taskKeys).toEqual(['milk', 'bread', 'eggs']);
    });

    it('keeps a reopened repeat beside its next task and lets the user separate them', () => {
        const milk = task('milk', 1, { recurrence: 'weekly', dueDate: '2026-12-01' });
        const eggs = task('eggs', 3);
        const filters = activated([milk, eggs]);
        const next = complete(milk, 'milk-2', 100);
        const both = [eggs, next, milk];
        expect(ids(shown(filters, both))).toEqual(['milk', 'milk-2', 'eggs']);
        const once = change(filters, both, { type: 'move', orderedIds: ['milk-2', 'milk', 'eggs'] })!.savedFilters;
        expect(ids(shown(once, both))).toEqual(['milk-2', 'milk', 'eggs']);
        const twice = change(once, both, { type: 'move', orderedIds: ['milk-2', 'eggs', 'milk'] })!.savedFilters;
        expect(ids(shown(twice, both))).toEqual(['milk-2', 'eggs', 'milk']);
    });
});

describe('cleanup and limit of the stored order', () => {
    it('drops only tasks that are known to be deleted', () => {
        const tasks = [task('a', 1), task('b', 2), task('c', 3)];
        const filters = [groceries, orderRecord({ active: true, taskKeys: ['a', 'not-synced-yet', 'b', 'c'] })];
        const live = [tasks[0], tasks[2]];
        const deleted = { ...tasks[1], deletedAt: at(9) };
        const moved = change(filters, live, { type: 'move', orderedIds: ['c', 'a'] }, [...live, deleted])!.savedFilters;
        expect(recordOf(moved)?.taskKeys).toEqual(['c', 'not-synced-yet', 'a']);
    });

    it('drops unknown tasks first, then the oldest completed ones, above the limit', () => {
        const live = Array.from({ length: SAVED_FILTER_TASK_ORDER_LIMIT - 2 }, (_, index) => task(`live-${index}`, index));
        const done = [10, 30, 20].map((completed) => task(`done-${completed}`, 0, { status: 'done', completedAt: at(completed) }));
        const filters = [groceries, orderRecord({ active: true, taskKeys: ['unknown', ...ids(done), ...ids(live).slice(0, -4)] })];
        const moved = change(filters, live, { type: 'move', orderedIds: ['live-1', 'live-0'] }, [...live, ...done])!.savedFilters;
        const keys = recordOf(moved)?.taskKeys as string[];
        expect(keys).toHaveLength(SAVED_FILTER_TASK_ORDER_LIMIT);
        expect(keys.slice(0, 4)).toEqual(['done-30', 'done-20', 'live-1', 'live-0']);
        expect(ids(shown(moved, live))).toHaveLength(live.length);
    });

    it('shows every task when more tasks match than the limit', () => {
        const tasks = Array.from({ length: SAVED_FILTER_TASK_ORDER_LIMIT + 5 }, (_, index) => task(`t-${index}`, index));
        const filters = activated(tasks);
        expect(recordOf(filters)?.taskKeys).toHaveLength(SAVED_FILTER_TASK_ORDER_LIMIT);
        expect(ids(shown(filters, tasks))).toEqual(ids(tasks));
    });
});

describe('an order record that sync delivers broken', () => {
    const tasks = [task('a', 1), task('b', 2), task('c', 3)];

    it.each([
        ['no fields', {}],
        ['wrong types', { active: 'yes', taskKeys: { a: 1 }, name: 5, criteria: null }],
        ['a truthy flag that is not true', { active: 1, taskKeys: ['c'] }],
        ['a deleted record', { active: true, taskKeys: ['c'], deletedAt: at(2) }],
    ])('keeps the filter sort with %s', (_label, fields) => {
        const filters = [groceries, orderRecord(fields)];
        expect(getActiveSavedFilterTaskOrder(filters, 'f1')).toBeNull();
        expect(ids(normalizeSavedFilters(filters))).toEqual(['f1']);
    });

    it('uses only the readable keys, once each', () => {
        const filters = [groceries, orderRecord({ active: true, taskKeys: [null, 'c', 7, '', 'c', { id: 'b' }, 'x'.repeat(501), 'a'] })];
        expect(getActiveSavedFilterTaskOrder(filters, 'f1')).toEqual(['c', 'a']);
        expect(ids(shown(filters, tasks))).toEqual(['c', 'a', 'b']);
    });

    it('reads at most the limit from 100,000 keys and writes a small list at the next move', () => {
        const huge = Array.from({ length: 100_000 }, (_, index) => `key-${index}`);
        const filters = [groceries, orderRecord({ active: true, taskKeys: huge })];
        expect(getActiveSavedFilterTaskOrder(filters, 'f1')).toHaveLength(SAVED_FILTER_TASK_ORDER_LIMIT);
        expect(ids(shown(filters, tasks))).toEqual(['a', 'b', 'c']);
        const moved = change(filters, tasks, { type: 'move', orderedIds: ['c', 'a', 'b'] })!.savedFilters;
        expect(recordOf(moved)?.taskKeys).toHaveLength(SAVED_FILTER_TASK_ORDER_LIMIT);
        expect(ids(shown(moved, tasks))).toEqual(['c', 'a', 'b']);
    });

    it('survives a saved filter list that is not a list', () => {
        for (const value of [undefined, null, 'x', {}, [null, 3, 'task-order:f1']]) {
            expect(getActiveSavedFilterTaskOrder(value, 'f1')).toBeNull();
        }
    });

    it('stays hidden after version 1.3.2 rewrote it as a Focus filter', () => {
        const rewritten = orderRecord({ view: 'focus' });
        expect(ids(normalizeSavedFilters([groceries, rewritten]))).toEqual(['f1']);
        expect(keepSavedFilters([groceries, rewritten])).toEqual([groceries, rewritten]);
    });

    it('repairs a broken record at the next choice of My order', () => {
        const filters = [groceries, orderRecord({ active: 1, taskKeys: 'x', view: 'focus', criteria: null, deletedAt: at(2) })];
        const repaired = change(filters, tasks, { type: 'activate' })!.savedFilters;
        expect(recordOf(repaired)).toEqual({
            id: 'task-order:f1', name: 'Groceries (order)', view: 'taskOrder', criteria: {}, active: true, taskKeys: ['a', 'b', 'c'],
            createdAt: at(1), updatedAt: at(60),
        });
    });
});

describe('deleting a saved filter that has an order', () => {
    it('marks the order as deleted and never removes it from the list', () => {
        const filters = activated([task('a', 1)]);
        const deleted = markSavedFilterDeleted(filters, 'f1', at(70));
        expect(ids(deleted)).toEqual(['f1', 'task-order:f1']);
        expect(recordOf(deleted)).toMatchObject({ deletedAt: at(70), updatedAt: at(70), taskKeys: ['a'] });
        expect(normalizeSavedFilters(deleted).filter((filter) => !filter.deletedAt)).toEqual([]);
    });

    it('leaves the order of the other filters alone', () => {
        const filters = activated([task('a', 1)], [groceries, { ...groceries, id: 'f2' }]);
        expect(recordOf(markSavedFilterDeleted(filters, 'f2', at(70)))).toBe(recordOf(filters));
    });
});
