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
import { getPriorityChoices, resolvePriorityLabelKey } from './priority-labels';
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
    const settings: AppSettings = { gtd: { focusGroupBy: 'matrix', ...gtd }, features: { matrix: true } };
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

describe('Focus Eisenhower matrix grouping', () => {
    const originalTz = process.env.TZ;
    beforeAll(() => { process.env.TZ = 'UTC'; });
    afterAll(() => {
        if (originalTz === undefined) delete process.env.TZ;
        else process.env.TZ = originalTz;
    });

    it.each([
        ['urgent priority with no date', { priority: 'urgent' }, 'importantUrgent'],
        ['urgent priority due later', { priority: 'urgent', dueDate: '2026-03-20' }, 'importantUrgent'],
        ['high priority with no date', { priority: 'high' }, 'importantNotUrgent'],
        ['high priority due today', { priority: 'high', dueDate: '2026-03-10' }, 'importantNotUrgent'],
        ['medium priority due later', { priority: 'medium', dueDate: '2026-03-20' }, 'urgentNotImportant'],
        ['low priority overdue', { priority: 'low', dueDate: '2026-03-01' }, 'neither'],
        ['low priority starting today', { priority: 'low', startTime: iso('2026-03-10T07:00:00') }, 'neither'],
        ['no priority overdue', { dueDate: '2026-03-01' }, 'urgentNotImportant'],
        ['no priority due today', { dueDate: '2026-03-10' }, 'urgentNotImportant'],
        ['no priority starting today', { startTime: iso('2026-03-10T07:00:00') }, 'urgentNotImportant'],
        ['no priority and no date', {}, 'neither'],
        ['no priority due later', { dueDate: '2026-03-20' }, 'neither'],
    ] as const)('places a task with %s in %s', (_label, fields, quadrant) => {
        expect(getFocusMatrixQuadrant(makeTask({ id: 'x', ...fields }), clock)).toBe(quadrant);
    });

    it('places a task with an unknown stored priority by its dates', () => {
        const unknown = (fields: Partial<Task>) => makeTask({ id: 'x', ...fields, priority: 'critical' as Task['priority'] });
        expect(getFocusMatrixQuadrant(unknown({ dueDate: '2026-03-10' }), clock)).toBe('urgentNotImportant');
        expect(getFocusMatrixQuadrant(unknown({}), clock)).toBe('neither');
    });

    it('counts a start today without a priority as urgent only while Focus includes start dates', () => {
        const startsToday = makeTask({ id: 'x', startTime: iso('2026-03-10T07:00:00') });
        expect(getFocusMatrixQuadrant(startsToday, { now: NOW, includeStartDates: false })).toBe('neither');
        expect(matrixView([startsToday], { focusIncludeStartDates: false }).groups).toEqual({ 'matrix:neither': ['x'] });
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
            'matrix:importantUrgent': ['urgent-next'],
            'matrix:importantNotUrgent': ['high-today', 'high-later'],
            'matrix:urgentNotImportant': ['plain-overdue', 'starts-later-today'],
            'matrix:neither': ['plain'],
        });
        expect(lists.schedule).toEqual([]);
        expect(lists.focusedTasks.map((task) => task.id)).toEqual(['starred']);
        expect(lists.reviewDue.map((task) => task.id)).toEqual(['waiting-due']);
        const sections = buildFocusTaskSections(lists, () => undefined, model.selection.globalCount, true);
        expect(sections.map((section) => section.key)).toEqual(['focus', 'next', 'reviewDue']);
    });

    it('keeps every quadrant for the grid and hides empty ones in stacked groups', () => {
        const tasks = [makeTask({ id: 'plain' })];
        expect(buildFocusMatrixGroups(tasks, clock, (_key, fallback) => fallback).map((group) => [group.key, group.label, group.description, group.tasks.length, group.muted === true]))
            .toEqual([
                ['matrix:importantUrgent', 'Important and urgent', 'Do these first.', 0, false],
                ['matrix:importantNotUrgent', 'Important, not urgent', 'Plan a time for these.', 0, false],
                ['matrix:urgentNotImportant', 'Urgent, not important', 'Keep these short, or hand them off.', 0, false],
                ['matrix:neither', 'Neither', 'Drop these, or leave them for later.', 1, true],
            ]);
        expect(buildFocusTaskGroups({ groupBy: 'matrix', tasks, projects: [], areas: [], resolveText: (_key, fallback) => fallback, matrix: clock })
            .map((group) => group.key)).toEqual(['matrix:neither']);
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
            settings: { gtd: { focusGroupBy: 'matrix', focusSortBy: 'title' }, features: { matrix: true } }, now: NOW, t,
        });
        const lists = mergeFocusMatrixLists(model.lists, { projects: [], sortBy: 'title', prioritiesEnabled: true });
        expect(lists.nextActions.map((task) => task.id)).toEqual(['a-next', 'b-today']);
    });

    it('is offered and active only while the matrix switch and Priorities are on', () => {
        expect(getFocusGroupByOptions(true, true)).toContain('matrix');
        expect(getFocusGroupByOptions(true, false)).not.toContain('matrix');
        expect(getFocusGroupByOptions(false, true)).not.toContain('matrix');
        const perspective = (features: AppSettings['features']) => resolveFocusPerspective({
            activeSavedFilter: null, settings: { gtd: { focusGroupBy: 'matrix' }, features },
            hasActiveFilters: false, hasCurrentCriteria: false, activeSavedFilterId: null,
        }).effectiveGroupBy;
        expect(perspective({ matrix: true })).toBe('matrix');
        expect(perspective({})).toBe('none');
        expect(perspective({ matrix: false })).toBe('none');
        expect(perspective({ priorities: false, matrix: true })).toBe('none');
    });

    it('shows quadrant names in place of priority names only while the switch is on', () => {
        const t = (key: string) => key;
        expect(resolvePriorityLabelKey('priority.urgent', true)).toBe('focus.matrix.importantUrgent');
        expect(resolvePriorityLabelKey('priority.high', true)).toBe('focus.matrix.importantNotUrgent');
        expect(resolvePriorityLabelKey('priority.medium', true)).toBe('focus.matrix.urgentNotImportant');
        expect(resolvePriorityLabelKey('priority.low', true)).toBe('focus.matrix.neither');
        expect(resolvePriorityLabelKey('priority.low', false)).toBe('priority.low');
        expect(resolvePriorityLabelKey('settings.featurePriorities', true)).toBe('settings.featurePriorities');
        expect(getPriorityChoices(['low', 'urgent'], t, true)).toEqual([
            { value: 'low', label: 'focus.matrix.neither', hint: 'focus.matrix.neitherHint' },
            { value: 'urgent', label: 'focus.matrix.importantUrgent', hint: 'focus.matrix.importantUrgentHint' },
        ]);
        expect(getPriorityChoices(['low'], t, false)).toEqual([{ value: 'low', label: 'priority.low', hint: null }]);
    });

    it('keeps matrix on a saved Focus filter', () => {
        expect(normalizeSavedFilter({ id: 'f', name: 'Due today', view: 'focus', criteria: {}, groupBy: 'matrix', createdAt: iso('2026-03-01T00:00:00') })?.groupBy)
            .toBe('matrix');
    });
});
