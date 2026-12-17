import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
    buildFocusControlsModel,
    buildFocusNextItems,
    DEFAULT_FOCUS_CONTROL_STATE,
    getFocusGroupByOptions,
    resolveFocusPerspective,
} from './focus-controls';
import { buildFocusMatrixGroups, buildFocusTaskGroups, getFocusMatrixQuadrant } from './focus-grouping';
import { buildFocusTaskSections, mergeFocusMatrixLists } from './focus-sections';
import { normalizeSavedFilter } from './saved-filters';
import type { AppSettings, Task } from './types';

const NOW = new Date('2026-03-10T09:00:00');
const iso = (value: string) => new Date(value).toISOString();
const t = (key: string) => key;
const clock = { now: NOW, includeStartDates: true };

const makeTask = (overrides: Partial<Task> & Pick<Task, 'id'>): Task => ({
    title: overrides.id,
    status: 'next',
    tags: [],
    contexts: [],
    createdAt: iso('2026-01-01T08:00:00'),
    updatedAt: iso('2026-01-01T08:00:00'),
    ...overrides,
});

const matrixView = (tasks: Task[], gtd: AppSettings['gtd'] = {}) => {
    const settings: AppSettings = { gtd: { focusGroupBy: 'matrix', ...gtd } };
    const model = buildFocusControlsModel({
        state: DEFAULT_FOCUS_CONTROL_STATE, tasks, projects: [], areas: [], sections: [], settings, now: NOW, t,
    });
    const lists = mergeFocusMatrixLists(model.lists, {
        projects: [], sortBy: model.perspective.effectiveSortBy, prioritiesEnabled: model.prioritiesEnabled,
    });
    const items = buildFocusNextItems({
        groupBy: model.perspective.effectiveGroupBy, tasks: lists.nextActions, projects: [], areas: [], t,
        matrix: { now: NOW, includeStartDates: gtd?.focusIncludeStartDates !== false },
    });
    const groups: Record<string, string[]> = {};
    let current = '';
    for (const item of items) {
        if (item.type === 'groupHeader') groups[current = item.id] = [];
        else groups[current]?.push(item.task.id);
    }
    return { model, lists, groups };
};

describe('Focus importance and urgency grouping', () => {
    const originalTz = process.env.TZ;
    beforeAll(() => { process.env.TZ = 'UTC'; });
    afterAll(() => {
        if (originalTz === undefined) delete process.env.TZ;
        else process.env.TZ = originalTz;
    });

    it.each([
        ['urgent priority with no date', { priority: 'urgent' }, 'importantUrgent'],
        ['high priority due today', { priority: 'high', dueDate: '2026-03-10' }, 'importantUrgent'],
        ['high priority overdue', { priority: 'high', dueDate: '2026-03-08' }, 'importantUrgent'],
        ['high priority starting today', { priority: 'high', startTime: iso('2026-03-10T07:00:00') }, 'importantUrgent'],
        ['high priority with no date', { priority: 'high' }, 'importantNotUrgent'],
        ['high priority due later', { priority: 'high', dueDate: '2026-03-20' }, 'importantNotUrgent'],
        ['medium priority due today', { priority: 'medium', dueDate: '2026-03-10' }, 'urgentNotImportant'],
        ['low priority starting today', { priority: 'low', startTime: iso('2026-03-10T07:00:00') }, 'urgentNotImportant'],
        ['no priority overdue', { dueDate: '2026-03-01' }, 'urgentNotImportant'],
        ['no priority and no date', {}, 'other'],
        ['medium priority due later', { priority: 'medium', dueDate: '2026-03-20' }, 'other'],
        ['low priority starting tomorrow', { priority: 'low', startTime: iso('2026-03-11T07:00:00') }, 'other'],
    ] as const)('places a task with %s in %s', (_label, fields, quadrant) => {
        expect(getFocusMatrixQuadrant(makeTask({ id: 'x', ...fields }), clock)).toBe(quadrant);
    });

    it('counts a start today as urgent only while Focus includes start dates', () => {
        const startsToday = makeTask({ id: 'x', priority: 'low', startTime: iso('2026-03-10T07:00:00') });
        expect(getFocusMatrixQuadrant(startsToday, { now: NOW, includeStartDates: false })).toBe('other');
        expect(matrixView([startsToday], { focusIncludeStartDates: false }).groups).toEqual({ 'matrix:other': ['x'] });
    });

    it('groups Today and Next Actions together, keeps the starred shortlist on top and leaves Review Due below', () => {
        const tasks = [
            makeTask({ id: 'urgent-next', priority: 'urgent' }),
            makeTask({ id: 'high-today', priority: 'high', dueDate: '2026-03-10' }),
            makeTask({ id: 'high-later', priority: 'high', dueDate: '2026-03-20' }),
            makeTask({ id: 'plain-overdue', dueDate: '2026-03-01' }),
            makeTask({ id: 'starts-later-today', startTime: iso('2026-03-10T15:00:00') }),
            makeTask({ id: 'plain' }),
            makeTask({ id: 'starred', priority: 'urgent', isFocusedToday: true }),
            makeTask({ id: 'done', status: 'done', priority: 'urgent', dueDate: '2026-03-10' }),
            makeTask({ id: 'someday', status: 'someday', priority: 'urgent', dueDate: '2026-03-10' }),
            makeTask({ id: 'waiting-due', status: 'waiting', priority: 'high', dueDate: '2026-03-10' }),
            makeTask({ id: 'inbox', status: 'inbox', priority: 'urgent' }),
        ];
        const { model, lists, groups } = matrixView(tasks);
        expect(groups).toEqual({
            'matrix:importantUrgent': ['high-today', 'urgent-next'],
            'matrix:importantNotUrgent': ['high-later'],
            'matrix:urgentNotImportant': ['plain-overdue', 'starts-later-today'],
            'matrix:other': ['plain'],
        });
        expect(lists.schedule).toEqual([]);
        expect(lists.focusedTasks.map((task) => task.id)).toEqual(['starred']);
        expect(lists.reviewDue.map((task) => task.id)).toEqual(['waiting-due']);
        const sections = buildFocusTaskSections(lists, () => undefined, model.selection.globalCount, true);
        expect(sections.map((section) => section.key)).toEqual(['focus', 'next', 'reviewDue']);
    });

    it('keeps every quadrant for the grid and hides empty ones in stacked groups', () => {
        const tasks = [makeTask({ id: 'plain' })];
        expect(buildFocusMatrixGroups(tasks, clock, (_key, fallback) => fallback).map((group) => [group.key, group.label, group.tasks.length, group.muted === true]))
            .toEqual([
                ['matrix:importantUrgent', 'Important and urgent', 0, false],
                ['matrix:importantNotUrgent', 'Important, not urgent', 0, false],
                ['matrix:urgentNotImportant', 'Urgent, not important', 0, false],
                ['matrix:other', 'Everything else', 1, true],
            ]);
        expect(buildFocusTaskGroups({ groupBy: 'matrix', tasks, projects: [], areas: [], resolveText: (_key, fallback) => fallback, matrix: clock })
            .map((group) => group.key)).toEqual(['matrix:other']);
    });

    it('leaves tasks ungrouped when a caller has no clock for the matrix', () => {
        const items = buildFocusNextItems({ groupBy: 'matrix', tasks: [makeTask({ id: 'a' })], projects: [], areas: [], t });
        expect(items.map((item) => item.type)).toEqual(['task']);
    });

    it('re-sorts the merged list with a chosen sort', () => {
        const tasks = [
            makeTask({ id: 'b-today', title: 'b', dueDate: '2026-03-10' }),
            makeTask({ id: 'a-next', title: 'a' }),
        ];
        const model = buildFocusControlsModel({
            state: { ...DEFAULT_FOCUS_CONTROL_STATE, sortBy: 'title' }, tasks, projects: [], areas: [], sections: [],
            settings: { gtd: { focusGroupBy: 'matrix', focusSortBy: 'title' } }, now: NOW, t,
        });
        const lists = mergeFocusMatrixLists(model.lists, { projects: [], sortBy: 'title', prioritiesEnabled: true });
        expect(lists.nextActions.map((task) => task.id)).toEqual(['a-next', 'b-today']);
    });

    it('is offered and active only while Priorities is on', () => {
        expect(getFocusGroupByOptions(true)).toContain('matrix');
        expect(getFocusGroupByOptions(false)).not.toContain('matrix');
        const perspective = (priorities: boolean) => resolveFocusPerspective({
            activeSavedFilter: null, settings: { gtd: { focusGroupBy: 'matrix' }, features: { priorities } },
            hasActiveFilters: false, hasCurrentCriteria: false, activeSavedFilterId: null,
        }).effectiveGroupBy;
        expect(perspective(true)).toBe('matrix');
        expect(perspective(false)).toBe('none');
    });

    it('keeps matrix on a saved Focus filter', () => {
        expect(normalizeSavedFilter({ id: 'f', name: 'Due today', view: 'focus', criteria: {}, groupBy: 'matrix', createdAt: iso('2026-03-01T00:00:00') })?.groupBy)
            .toBe('matrix');
    });
});
