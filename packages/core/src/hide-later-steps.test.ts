import { describe, expect, it } from 'vitest';
import { buildContextsFilterModel, getContextsSaveCriteria, selectContextsFilterTasks } from './contexts-filter';
import { countActiveFilterCriteria, criteriaFromSelections, selectionsFromCriteria } from './filter-criteria';
import { applyFocusControlEdit, applyFocusSavedFilter, buildFocusAdvancedFilterChips, DEFAULT_FOCUS_CONTROL_STATE } from './focus-controls';
import { buildFocusPools, deriveFocusTaskLists, getLaterStepIds } from './focus-sections';
import { applyListFilterEdit, EMPTY_LIST_FILTER_STATE } from './list-filter-state';
import { buildAdvancedFilterCriteriaChips, removeAdvancedFilterCriteriaChip } from './saved-filter-labels';
import { hasActiveFilterCriteria, normalizeFilterCriteria } from './saved-filters';
import { openScreenHost, value } from './screen-parity.replay';
import { buildWidgetPayload } from './widget-payload';
import type { AppData, FilterCriteria, Project, SavedFilter, Section, Task } from './types';

const stamp = '2026-10-31T12:00:00.000Z';
const now = new Date(2026, 11, 29, 14, 0);
let order = 0;
const task = (id: string, patch: Partial<Task> = {}): Task => ({
    id, title: id, status: 'next', contexts: ['@desk'], tags: [], order: order++, createdAt: stamp, updatedAt: stamp, ...patch,
});
const project = (id: string, patch: Partial<Project> = {}): Project => ({
    id, title: id, status: 'active', color: '#111111', order: 0, tagIds: [], isSequential: true, createdAt: stamp, updatedAt: stamp, ...patch,
});
const section = (id: string, projectId: string, patch: Partial<Section> = {}): Section => ({
    id, projectId, title: id, order: 0, createdAt: stamp, updatedAt: stamp, ...patch,
});
const ids = (tasks: readonly { id: string }[]) => tasks.map(({ id }) => id);

const projects = [project('move'), project('garden', { isSequential: false, perSectionFlow: true }), project('house', { sequentialScope: 'section' })];
const sections = [section('beds', 'garden', { isSequential: true }), section('paths', 'garden'), section('attic', 'house'), section('cellar', 'house', { order: 1 })];
const tasks = [
    task('call movers', { projectId: 'move', contexts: ['@phone'] }),
    task('pack boxes', { projectId: 'move' }),
    task('label boxes', { projectId: 'move' }),
    task('also starred', { projectId: 'garden', sectionId: 'beds', isFocusedToday: true }),
    task('starred step', { projectId: 'garden', sectionId: 'beds', isFocusedToday: true }),
    task('review step', { projectId: 'garden', sectionId: 'beds', reviewAt: '2026-12-01' }),
    task('plain step', { projectId: 'garden', sectionId: 'beds' }),
    task('free one', { projectId: 'garden', sectionId: 'paths' }),
    task('free two', { projectId: 'garden', sectionId: 'paths' }),
    task('clear attic', { projectId: 'house', sectionId: 'attic' }),
    task('paint attic', { projectId: 'house', sectionId: 'attic' }),
    task('clear cellar', { projectId: 'house', sectionId: 'cellar' }),
    task('idea', { projectId: 'move', status: 'someday' }),
    task('manual', { projectId: 'move', status: 'reference' }),
    task('answer', { projectId: 'move', status: 'waiting' }),
    task('loose'),
];
const later = ['pack boxes', 'label boxes', 'plain step', 'paint attic'];
const scope = { now, projects, sections };
const select = (criteria: FilterCriteria, list = tasks) => ids(selectContextsFilterTasks(list, criteria, projects, sections, now));

describe('hide later steps (#1539)', () => {
    it('finds only the open Next steps that wait for an earlier step', () => {
        expect([...getLaterStepIds(tasks, scope)]).toEqual(later);
        expect(getLaterStepIds(tasks, { ...scope, projects: projects.map((entry) => ({ ...entry, isSequential: false })), sections: [] }).size).toBe(0);
    });

    it('hides exactly the steps that Focus leaves out', () => {
        const pools = buildFocusPools({ tasks, visibleTasks: tasks.filter(({ status }) => status !== 'reference'), projects, criteria: {}, now });
        const lists = deriveFocusTaskLists(pools, { ...scope, sortBy: 'default', prioritiesEnabled: true });
        const inFocus = new Set(ids([...lists.focusedTasks, ...lists.schedule, ...lists.reviewDue, ...lists.nextActions]));
        const nextSteps = tasks.filter(({ status }) => status === 'next');
        expect(ids(nextSteps.filter(({ id }) => !inFocus.has(id)))).toEqual(later);
    });

    it('is off unless chosen, and looks for the first step in the whole area', () => {
        expect(select({ contexts: ['@desk'] })).toEqual(ids(tasks.slice(1)));
        expect(select({ contexts: ['@desk'], hideLaterSteps: true })).toEqual(ids(tasks.slice(1)).filter((id) => !later.includes(id)));
        const moversDone = tasks.map((entry) => (entry.id === 'call movers' ? { ...entry, status: 'done' as const } : entry));
        expect(select({ contexts: ['@desk'], hideLaterSteps: true }, moversDone)).toContain('pack boxes');
        expect(select({ contexts: ['@desk'], hideLaterSteps: true }, moversDone)).not.toContain('label boxes');
    });

    it('never takes a finished task for the first step', () => {
        const list = [task('done step', { projectId: 'move', status: 'done', reviewAt: '2026-12-01' }), task('open step', { projectId: 'move' })];
        expect(select({ statuses: ['next', 'done'], hideLaterSteps: true }, list)).toEqual(['done step', 'open step']);
    });

    it('travels through criteria, counts and chips', () => {
        const criteria: FilterCriteria = { statuses: ['next'], hideLaterSteps: true };
        expect(normalizeFilterCriteria(criteria)).toEqual(criteria);
        for (const hideLaterSteps of [false, 'yes', 1, null]) expect(normalizeFilterCriteria({ hideLaterSteps })).toEqual({});
        expect(criteriaFromSelections(selectionsFromCriteria(criteria))).toEqual(criteria);
        expect(selectionsFromCriteria({})).not.toHaveProperty('hideLaterSteps');
        expect(countActiveFilterCriteria(criteria)).toBe(2);
        expect(hasActiveFilterCriteria({ hideLaterSteps: true })).toBe(true);
        expect(buildAdvancedFilterCriteriaChips({ hideLaterSteps: true })).toEqual([{ id: 'hideLaterSteps', label: 'Hide later steps' }]);
        expect(removeAdvancedFilterCriteriaChip(criteria, 'hideLaterSteps')).toEqual({ statuses: ['next'] });
        expect(getContextsSaveCriteria(criteria, ['@desk'], 'all')).toMatchObject({ hideLaterSteps: true, contexts: ['@desk'] });
    });

    const saved: SavedFilter = { id: 'desk', name: 'Desk', view: 'contexts', createdAt: stamp, updatedAt: stamp,
        criteria: { contexts: ['@desk'], statuses: ['next', 'waiting', 'someday', 'reference'], hideLaterSteps: true } };
    const model = (input: Partial<Parameters<typeof buildContextsFilterModel>[0]>) => buildContextsFilterModel({
        tasks, projects, sections, settings: { savedFilters: [saved] }, filters: EMPTY_LIST_FILTER_STATE, t: (key) => key, ...input,
    });

    it('is switched on and off in the shared Contexts filter, also from its chip and on a saved filter', () => {
        const edit = { type: 'toggleHideLaterSteps' } as const;
        const on = model({ edit });
        expect(on.resolved.state.hideLaterSteps).toBe(true);
        expect(on.resolved.chips).toEqual([{ id: 'hideLaterSteps', label: 'Hide later steps', excluded: false, edit }]);
        expect(ids(on.tasks)).not.toContain('plain step');
        const off = model({ filters: applyListFilterEdit(on.resolved.state, on.resolved.chips[0].edit) });
        expect(off.resolved.state).not.toHaveProperty('hideLaterSteps');
        expect(ids(off.tasks)).toContain('plain step');

        const applied = model({ savedFilterId: 'desk' });
        expect(applied.resolved.state.hideLaterSteps).toBe(true);
        expect(ids(applied.tasks)).not.toContain('plain step');
        const switchedOff = model({ savedFilterId: 'desk', edit });
        expect(switchedOff.criteria).not.toHaveProperty('hideLaterSteps');
        expect(ids(switchedOff.tasks)).toContain('plain step');
        expect(model({ savedFilterId: 'desk', edit: { type: 'toggleStatus', value: 'waiting' } }).criteria.hideLaterSteps).toBe(true);
    });

    it('follows a saved filter through the shared phone controls and can be switched off there', () => {
        const applied = applyFocusSavedFilter(DEFAULT_FOCUS_CONTROL_STATE, saved);
        expect(applied.filters.hideLaterSteps).toBe(true);
        expect(applyFocusSavedFilter(applied, { ...saved, criteria: {} }).filters).not.toHaveProperty('hideLaterSteps');
        const edited = applyFocusControlEdit({ state: applied, activeSavedFilter: saved, effectiveSortBy: 'default' },
            { type: 'filter', edit: { type: 'toggleHideLaterSteps' } }, [saved])!;
        expect(edited.filters).not.toHaveProperty('hideLaterSteps');
        expect(edited.preservedCriteria).not.toHaveProperty('hideLaterSteps');
        expect(buildFocusAdvancedFilterChips({ activeSavedFilter: saved, criteria: saved.criteria, areaById: new Map(), t: (key) => key })
            .map(({ criterionId }) => criterionId)).not.toContain('hideLaterSteps');
    });

    it('gives the phone apps one ready control, only when it can change something or is on', async () => {
        const open = (list: Task[]) => openScreenHost({ data: { tasks: list, projects, areas: [], settings: { savedFilters: [saved] } }, record: {}, log: [] });
        const read = (host: Awaited<ReturnType<typeof open>>, input: object) => value(host.getContextsView({ offset: 0, limit: 100, filters: {}, ...input }));
        const edit = { type: 'toggleHideLaterSteps' } as const;
        const waiting = await open(tasks);
        expect(read(waiting, { filterSheetOpen: false }).filters.hideLaterSteps).toBeNull();
        expect(read(waiting, { filterSheetOpen: true }).filters.hideLaterSteps).toEqual({ label: 'Hide later steps', selected: false, edit });
        const on = read(waiting, { filterSheetOpen: true, filterEdit: edit });
        expect(on.filters.hideLaterSteps).toEqual({ label: 'Hide later steps', selected: true, edit });
        expect(ids(on.rows)).not.toContain('pack boxes');
        expect(on.criteria.hideLaterSteps).toBe(true);
        const again = read(waiting, { filters: on.filters.state, preservedCriteria: on.preservedCriteria });
        expect(ids(again.rows)).toEqual(ids(on.rows));
        expect(ids(read(waiting, { savedFilterId: 'desk' }).rows)).not.toContain('pack boxes');

        const nothingWaits = await open([task('loose')]);
        expect(read(nothingWaits, { filterSheetOpen: true }).filters.hideLaterSteps).toBeNull();
        expect(read(nothingWaits, { filterSheetOpen: true, filters: { hideLaterSteps: true } }).filters.hideLaterSteps).toMatchObject({ selected: true });
        expect(nothingWaits.getContextsView({ offset: 0, limit: 100, filters: { hideLaterSteps: false } } as never)).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
    });

    it('shows the same tasks in the widget of the saved filter', () => {
        const data: AppData = { tasks, projects, sections, areas: [], settings: { savedFilters: [saved] } };
        const widget = buildWidgetPayload(data, 'en', { listIds: ['filter:desk'], maxItems: 200 }).lists!['filter:desk'];
        expect(ids(widget.items).sort()).toEqual(ids(model({ savedFilterId: 'desk' }).tasks).sort());
        expect(ids(widget.items)).not.toContain('plain step');
    });
});
