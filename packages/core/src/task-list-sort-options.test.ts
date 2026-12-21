import { describe, expect, it } from 'vitest';
import type { AppSettings, Task } from './types';
import { normalizeProjectTaskSortBy, TASK_SORT_BY_VALUE_SET } from './project-utils';
import {
    DONE_TASK_LIST_SORT_OPTIONS,
    FOCUS_SORT_OPTIONS,
    getTaskSortByLabel,
    getVisibleTaskSortOptions,
    PROJECT_TASK_SORT_OPTIONS,
    TASK_LIST_SORT_OPTIONS,
    resolveDoneTaskSortBy,
    resolveNonDoneTaskSortBy,
} from './task-list-sort-options';
import { sortTasksBy } from './task-utils';

const settingsWith = (timeEstimates: boolean) => ({ features: { timeEstimates } } as AppSettings);

describe('task list sort rosters', () => {
    it('keeps the ordinary roster fixed and Done appending only the legacy completed sort', () => {
        expect(TASK_LIST_SORT_OPTIONS).toEqual([
            'default',
            'due',
            'start',
            'review',
            'priority',
            'energy',
            'timeEstimate',
            'title',
            'created',
            'created-desc',
        ]);
        expect(DONE_TASK_LIST_SORT_OPTIONS).toEqual([...TASK_LIST_SORT_OPTIONS.filter((option) => option !== 'energy'), 'completed']);
    });


    it('keeps the Focus roster fixed', () => {
        expect(FOCUS_SORT_OPTIONS).toEqual(['default', 'due', 'start', 'priority', 'energy', 'created', 'created-desc']);
    });
});

describe('resolveNonDoneTaskSortBy / resolveDoneTaskSortBy', () => {
    it('keeps legacy completion sorting in Done and out of every ordinary view', () => {
        expect(resolveDoneTaskSortBy('completed', undefined, undefined)).toBe('completed');
        expect(resolveNonDoneTaskSortBy('completed', undefined)).toBe('default');
    });

    it('keeps the device-local Done preference separate from the synced ordinary preference', () => {
        expect(resolveDoneTaskSortBy('title', 'completed', undefined)).toBe('completed');
        expect(resolveDoneTaskSortBy('title', undefined, undefined)).toBe('default');
        expect(resolveNonDoneTaskSortBy('title', undefined)).toBe('title');
    });

    it('falls back to the default order while Time estimates is off (#1107)', () => {
        expect(resolveNonDoneTaskSortBy('timeEstimate', settingsWith(false))).toBe('default');
        expect(resolveDoneTaskSortBy('title', 'timeEstimate', settingsWith(false))).toBe('default');
    });

    it('keeps the time-estimate order with the feature on or unset', () => {
        expect(resolveNonDoneTaskSortBy('timeEstimate', settingsWith(true))).toBe('timeEstimate');
        expect(resolveNonDoneTaskSortBy('timeEstimate', undefined)).toBe('timeEstimate');
        expect(resolveDoneTaskSortBy('title', 'timeEstimate', settingsWith(true))).toBe('timeEstimate');
    });
});


describe('priority in the shared list sort', () => {
    const flags = (priorities: boolean) => ({ features: { priorities } } as AppSettings);

    it('offers priority while Priorities is on or unset, and hides it while off', () => {
        expect(getVisibleTaskSortOptions(TASK_LIST_SORT_OPTIONS, flags(true))).toContain('priority');
        expect(getVisibleTaskSortOptions(TASK_LIST_SORT_OPTIONS, undefined)).toContain('priority');
        expect(getVisibleTaskSortOptions(TASK_LIST_SORT_OPTIONS, flags(false))).toEqual(
            TASK_LIST_SORT_OPTIONS.filter((option) => option !== 'priority'),
        );
    });

    it('labels priority with the Focus key and the rest with sort.*', () => {
        const t = (key: string) => key;
        expect(getTaskSortByLabel('priority', t)).toBe('filters.priority');
        expect(getTaskSortByLabel('due', t)).toBe('sort.due');
    });

    it('sorts a stored priority sort as default while Priorities is off', () => {
        const task = (id: string, priority: Task['priority'], createdAt: string) =>
            ({ id, title: id, status: 'next', priority, tags: [], contexts: [], createdAt, updatedAt: createdAt } as Task);
        const tasks = [task('low-old', 'low', '2026-01-01T00:00:00.000Z'), task('high-new', 'high', '2026-01-02T00:00:00.000Z')];
        expect(resolveNonDoneTaskSortBy('priority', flags(true))).toBe('priority');
        expect(sortTasksBy(tasks, resolveNonDoneTaskSortBy('priority', flags(true))).map((entry) => entry.id))
            .toEqual(['high-new', 'low-old']);
        expect(resolveNonDoneTaskSortBy('priority', flags(false))).toBe('default');
        expect(sortTasksBy(tasks, resolveNonDoneTaskSortBy('priority', flags(false))).map((entry) => entry.id))
            .toEqual(sortTasksBy(tasks, 'default').map((entry) => entry.id));
    });


    it('offers priority in project and history sorts while Priorities is on or unset, and hides it while off', () => {
        expect(PROJECT_TASK_SORT_OPTIONS).toEqual(TASK_LIST_SORT_OPTIONS.filter((option) => option !== 'energy'));
        expect(getVisibleTaskSortOptions(PROJECT_TASK_SORT_OPTIONS, flags(true))).toContain('priority');
        expect(getVisibleTaskSortOptions(PROJECT_TASK_SORT_OPTIONS, undefined)).toContain('priority');
        expect(getVisibleTaskSortOptions(PROJECT_TASK_SORT_OPTIONS, flags(false))).not.toContain('priority');
        expect(getVisibleTaskSortOptions(DONE_TASK_LIST_SORT_OPTIONS, flags(true))).toContain('priority');
        expect(getVisibleTaskSortOptions(DONE_TASK_LIST_SORT_OPTIONS, flags(false))).not.toContain('priority');
        expect(normalizeProjectTaskSortBy('priority')).toBe('priority');
        expect(TASK_SORT_BY_VALUE_SET.has('priority')).toBe(true);
        expect(resolveDoneTaskSortBy('default', 'priority', flags(true))).toBe('priority');
        expect(resolveDoneTaskSortBy('default', 'priority', flags(false))).toBe('default');
    });
});


describe('energy in the shared list sort (#1702)', () => {
    const task = (id: string, energyLevel: Task['energyLevel'], dueDate?: string) =>
        ({ id, title: id, status: 'next', energyLevel, dueDate, tags: [], contexts: [], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' } as Task);

    it('offers energy only while some listed task has an energy level', () => {
        expect(getVisibleTaskSortOptions(TASK_LIST_SORT_OPTIONS, undefined, true)).toContain('energy');
        expect(getVisibleTaskSortOptions(TASK_LIST_SORT_OPTIONS, undefined, false)).toEqual(
            TASK_LIST_SORT_OPTIONS.filter((option) => option !== 'energy'),
        );
    });

    it('reads a stored energy sort as default while no listed task has an energy level', () => {
        expect(resolveNonDoneTaskSortBy('energy', undefined, true)).toBe('energy');
        expect(resolveNonDoneTaskSortBy('energy', undefined, false)).toBe('default');
    });

    it('labels energy with the existing Energy group key', () => {
        expect(getTaskSortByLabel('energy', (key) => (key === 'focus.group.energy' ? 'Energie' : key))).toBe('Energie');
    });

    it('keeps energy out of the synced project sort and the history sort', () => {
        expect(PROJECT_TASK_SORT_OPTIONS).not.toContain('energy');
        expect(DONE_TASK_LIST_SORT_OPTIONS).not.toContain('energy');
        expect(normalizeProjectTaskSortBy('energy')).toBeUndefined();
        expect(TASK_SORT_BY_VALUE_SET.has('energy')).toBe(false);
    });

    it('sorts high, medium, low, then tasks without energy, keeping the default order inside each level', () => {
        const tasks = [
            task('none', undefined, '2026-01-01'),
            task('high', 'high', '2026-01-01'),
            task('low-later', 'low', '2026-03-01'),
            task('medium', 'medium'),
            task('low-sooner', 'low', '2026-02-01'),
        ];
        expect(sortTasksBy(tasks, 'energy').map((entry) => entry.id))
            .toEqual(['high', 'medium', 'low-sooner', 'low-later', 'none']);
    });

    it('equals the default order when no task has an energy level', () => {
        const tasks = [task('b', undefined, '2026-03-01'), task('a', undefined, '2026-02-01'), task('c', undefined)];
        expect(sortTasksBy(tasks, 'energy').map((entry) => entry.id))
            .toEqual(sortTasksBy(tasks, 'default').map((entry) => entry.id));
    });
});
