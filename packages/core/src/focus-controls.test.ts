import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
    applyFocusControlEdit,
    buildFocusNextItems,
    buildFocusScheduleItems,
    canReorderFocusTasks,
    DEFAULT_FOCUS_CONTROL_STATE,
    getFocusEmptyState,
    getFocusFilterTokens,
    getFocusGroupByOptions,
    getFocusReorderPositionLabel,
    getFocusSortOptions,
    moveFocusReorderTask,
    planFocusFilterCriterionRemoval,
    planFocusFilterDelete,
    planFocusFilterMove,
    planFocusGroupChange,
    planFocusSortChange,
    reconcileFocusReorderOrder,
    resolveFocusPerspective,
    resolveFocusFilterState,
    selectFocusSavedFilters,
} from './focus-controls';
import {
    createCoreFocusDriver,
    loadFocusControlsFixture,
    seedFocusControlsStore,
} from './focus-controls.replay';
import { loadTranslations } from './i18n/i18n-loader';
import { EMPTY_LIST_FILTER_STATE } from './list-filter-state';
import { flushPendingSave, resetForTests } from './store';
import type { SavedFilter, Task } from './types';

const fixture = loadFocusControlsFixture();


describe('Focus controls', () => {
    const originalTz = process.env.TZ;
    let t: (key: string) => string = (key) => key;
    beforeAll(async () => {
        process.env.TZ = fixture.timeZone;
        const english = await loadTranslations('en');
        t = (key) => english[key] ?? key;
    });
    afterAll(() => {
        if (originalTz === undefined) delete process.env.TZ;
        else process.env.TZ = originalTz;
    });
    afterEach(async () => {
        vi.useRealTimers();
        await flushPendingSave();
        resetForTests();
    });

    it.each(fixture.scenarios.map((scenario) => [scenario.name, scenario] as const))(
        'replays the frozen React Native scenario through core: %s',
        async (_name, scenario) => {
            vi.useFakeTimers({ toFake: ['Date'] });
            vi.setSystemTime(new Date(fixture.now));
            await seedFocusControlsStore(fixture, scenario);
            const driver = createCoreFocusDriver(t, () => new Date());
            const observed = [driver.observe()];
            for (const action of scenario.actions) {
                await driver.perform(action);
                observed.push(driver.observe());
            }
            expect(observed).toEqual(fixture.observations[scenario.name]);
        },
    );

    it('offers the context and tag chips of the tasks Focus can show, sorted and unique', () => {
        expect(getFocusFilterTokens([
            { contexts: ['@home', ''], tags: ['#deep'] },
            { contexts: ['@work/calls', '@home'], tags: ['#deep', '#ops/night'] },
            { contexts: [], tags: [] },
        ] as never)).toEqual(['@home', '@work', '@work/calls', '#deep', '#ops', '#ops/night']);
    });

    it('keeps folded Focus headings and counts while removing only their task occurrences', () => {
        const both: Task = { id: 'both', title: 'Both', status: 'next', contexts: ['@home', '@work'], tags: [], createdAt: 'x', updatedAt: 'x' };
        const input = { groupBy: 'context' as const, tasks: [both], projects: [], areas: [], t };
        const folded = buildFocusNextItems({ ...input, collapsedGroupIds: new Set(['context:@home']) });
        expect(folded).toMatchObject([
            { type: 'groupHeader', id: 'context:@home', count: 1, collapsed: true },
            { type: 'groupHeader', id: 'context:@work', count: 1, collapsed: false },
            { type: 'task', task: { id: 'both' }, groupId: 'context:@work' },
        ]);
        expect(buildFocusNextItems({ ...input, collapsedGroupIds: new Set() }).filter((item) => item.type === 'task')).toHaveLength(2);
        expect(buildFocusNextItems(input).filter((item) => item.type === 'groupHeader').every((item) => !('collapsed' in item))).toBe(true);

        expect(buildFocusScheduleItems({ ready: [both], laterToday: [both] }, t, new Set(['focus:schedule:later-today']))).toMatchObject([
            { type: 'task', task: { id: 'both' } },
            { type: 'groupHeader', id: 'focus:schedule:later-today', count: 1, collapsed: true },
        ]);
    });

    it('offers and honours priority sort and grouping only while Priorities is on', () => {
        expect(getFocusSortOptions(true)).toContain('priority');
        expect(getFocusSortOptions(false)).not.toContain('priority');
        expect(getFocusGroupByOptions(true)).toContain('priority');
        expect(getFocusGroupByOptions(false)).not.toContain('priority');
    });

    it('offers and honours energy sort and grouping only while some Focus task has an energy level (#1702)', () => {
        expect(getFocusSortOptions(true, true)).toContain('energy');
        expect(getFocusSortOptions(true, false)).not.toContain('energy');
        expect(getFocusGroupByOptions(true, false, true)).toContain('energy');
        expect(getFocusGroupByOptions(true, false, false)).not.toContain('energy');
        const perspective = (energyInUse: boolean) => resolveFocusPerspective({
            activeSavedFilter: null, settings: { gtd: { focusSortBy: 'energy', focusGroupBy: 'energy' } },
            hasActiveFilters: false, hasCurrentCriteria: false, activeSavedFilterId: null, energyInUse,
        });
        expect(perspective(true)).toMatchObject({ effectiveSortBy: 'energy', effectiveGroupBy: 'energy' });
        expect(perspective(false)).toMatchObject({ effectiveSortBy: 'default', effectiveGroupBy: 'none', isDefaultPerspective: true });
    });

    it('detaches a saved filter on any picker change, a sort or a grouping, and keeps the own sort through a saved filter and Clear (#1302)', () => {
        const saved: SavedFilter = { id: 's', name: 'S', view: 'focus', criteria: { contexts: ['@a'] }, sortBy: 'due', createdAt: 'x', updatedAt: 'x' };
        const own = { ...DEFAULT_FOCUS_CONTROL_STATE, sortBy: 'start' as const };
        const applied = applyFocusControlEdit({ state: own, activeSavedFilter: null, effectiveSortBy: 'start' }, { type: 'applySavedFilter', id: 's' }, [saved])!;
        expect(applied).toEqual({ filters: { ...EMPTY_LIST_FILTER_STATE, tokens: ['@a'] }, savedFilterId: 's', sortBy: 'start' });
        const resolved = { state: applied, activeSavedFilter: saved, effectiveSortBy: 'due' as const };
        expect(applyFocusControlEdit(resolved, { type: 'filter', edit: { type: 'toggleToken', value: '@b' } }, [saved])?.savedFilterId).toBeNull();

        expect(applyFocusControlEdit(resolved, { type: 'sort', sortBy: 'due' }, [saved])).toEqual({ ...applied, savedFilterId: null, sortBy: 'due' });
        expect(applyFocusControlEdit({ ...resolved, effectiveSortBy: 'start', activeSavedFilter: null, state: { ...applied, savedFilterId: null } }, { type: 'sort', sortBy: 'due' }, [saved]))
            .toEqual({ ...applied, savedFilterId: null, sortBy: 'due' });
        expect(applyFocusControlEdit(resolved, { type: 'filter', edit: { type: 'clear' } }, [saved])).toEqual(own);
        expect(applyFocusControlEdit(resolved, { type: 'applySavedFilter', id: 'gone' }, [saved])).toBeNull();
        expect(planFocusGroupChange('context', { effectiveGroupBy: 'context', hasActiveSavedFilter: false, settings: {} })).toBeNull();
        expect(planFocusGroupChange('context', { effectiveGroupBy: 'context', hasActiveSavedFilter: true, settings: { gtd: { focusTaskLimit: 5 } } }))
            .toEqual({ settingsUpdate: { gtd: { focusTaskLimit: 5, focusGroupBy: 'context' } } });
    });

    it('keeps the Focus sort in synced GTD settings next to the grouping (#1302)', () => {
        const perspective = (settings: Parameters<typeof resolveFocusPerspective>[0]['settings'], activeSavedFilter: SavedFilter | null = null) => resolveFocusPerspective({
            activeSavedFilter, settings, hasActiveFilters: false, hasCurrentCriteria: false, activeSavedFilterId: activeSavedFilter?.id ?? null,
        }).effectiveSortBy;
        expect(perspective({ gtd: { focusSortBy: 'created-desc' } })).toBe('created-desc');
        expect(perspective({ gtd: { focusSortBy: 'completed' } })).toBe('default');
        expect(perspective({})).toBe('default');
        const saved: SavedFilter = { id: 's', name: 'S', view: 'focus', criteria: {}, sortBy: 'due', createdAt: 'x', updatedAt: 'x' };
        expect(perspective({ gtd: { focusSortBy: 'created-desc' } }, saved)).toBe('due');
        expect(planFocusSortChange('due', { effectiveSortBy: 'due', hasActiveSavedFilter: false, settings: {} })).toBeNull();
        expect(planFocusSortChange('start', { effectiveSortBy: 'due', hasActiveSavedFilter: false, settings: { gtd: { focusGroupBy: 'project' } } }))
            .toEqual({ sortBy: 'start', settingsUpdate: { gtd: { focusGroupBy: 'project', focusSortBy: 'start' } } });
    });

    it('filters from an applied saved filter\'s own criteria and hides its location chip', () => {
        const saved: SavedFilter = { id: 's', name: 'S', view: 'focus', criteria: { locations: ['Office'], areas: ['a'] }, createdAt: 'x', updatedAt: 'x' };
        const visibility = { energyLevel: true, location: true, priority: false, timeEstimate: true };
        const options = { savedFilters: [saved], visibility, retainTokens: [], retainProjects: [], getProjectLabel: () => undefined, t };
        const bound = resolveFocusFilterState({ ...DEFAULT_FOCUS_CONTROL_STATE, filters: { ...EMPTY_LIST_FILTER_STATE, location: 'Office' }, savedFilterId: 's' }, options);
        expect(bound.criteria).toMatchObject({ locations: ['Office'], areas: ['a'], priority: undefined });
        expect(bound.chips).toEqual([]);
        expect(bound.canSave).toBe(false);
        const detached = resolveFocusFilterState({ ...bound.state, savedFilterId: 'deleted' }, options);
        expect(detached.state.savedFilterId).toBeNull();
        expect(detached.chips.map((chip) => chip.id)).toEqual(['location']);
        expect(detached.canSave).toBe(true);
    });

    it('speaks a reorder row\'s title literally, even with $ replacement patterns', () => {
        expect(getFocusReorderPositionLabel((key) => key, 'Pay $& and $$ {{count}}', 0, 3))
            .toBe('Pay $& and $$ {{count}}. Position 1 of 3');
    });

    it('marks a deleted saved filter instead of dropping it', () => {
        const filters: SavedFilter[] = [{ id: 's', name: 'S', view: 'focus', criteria: {}, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }];
        expect(planFocusFilterDelete(filters, 's', '2026-02-01T00:00:00.000Z').savedFilters)
            .toEqual([{ ...filters[0], updatedAt: '2026-02-01T00:00:00.000Z', deletedAt: '2026-02-01T00:00:00.000Z' }]);
    });

    it('moves a saved Focus filter past its visible neighbor, leaving hidden filters in their slots', () => {
        const at = '2026-01-01T00:00:00.000Z';
        const make = (id: string, extra: Partial<SavedFilter> = {}): SavedFilter =>
            ({ id, name: id.toUpperCase(), view: 'focus', criteria: {}, createdAt: at, updatedAt: at, ...extra });
        const filters = [
            make('a'),
            make('ctx', { view: 'contexts' }),
            make('gone', { deletedAt: at }),
            make('b'),
            make('c'),
        ];
        const ids = (list: SavedFilter[] | undefined) => list?.map((filter) => filter.id);

        expect(ids(planFocusFilterMove(filters, 'b', 'earlier')?.savedFilters)).toEqual(['b', 'ctx', 'gone', 'a', 'c']);
        expect(ids(planFocusFilterMove(filters, 'b', 'later')?.savedFilters)).toEqual(['a', 'ctx', 'gone', 'c', 'b']);
        expect(planFocusFilterMove(filters, 'a', 'earlier')).toBeNull();
        expect(planFocusFilterMove(filters, 'c', 'later')).toBeNull();
        expect(planFocusFilterMove(filters, 'ctx', 'later')).toBeNull();
        expect(planFocusFilterMove(undefined, 'a', 'later')).toBeNull();
        expect(planFocusFilterMove(filters, 'a', 'later')?.savedFilters[3]).toBe(filters[0]);
        expect(filters.map((filter) => filter.id)).toEqual(['a', 'ctx', 'gone', 'b', 'c']);
    });

    it('removes an advanced criterion from the stored filter, keeping what this build does not know', () => {

        const stored = {
            id: 's', name: 'S', view: 'focus', color: 'red',
            criteria: { areas: [' area ', 'other'], futureCriterion: 'keep' },
            createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
        } as unknown as SavedFilter;
        const other: SavedFilter = { id: 'o', name: 'O', view: 'focus', criteria: {}, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
        const [active] = selectFocusSavedFilters([stored]);

        const plan = planFocusFilterCriterionRemoval({
            activeSavedFilter: active!,
            criterionId: 'area:area',
            savedFilters: [stored, other],
            nowIso: '2026-02-01T00:00:00.000Z',
        });

        expect(plan?.savedFilters).toEqual([
            { ...stored, criteria: { areas: ['other'], futureCriterion: 'keep' }, updatedAt: '2026-02-01T00:00:00.000Z' },
            other,
        ]);
        expect(plan?.savedFilters[1]).toBe(other);
    });

    it('allows reorder only on the default sort without a filter, and keeps a dragged order against the live list', () => {
        expect(canReorderFocusTasks({ effectiveSortBy: 'default', hasActiveFilters: false, focusedCount: 2 })).toBe(true);
        expect(canReorderFocusTasks({ effectiveSortBy: 'due', hasActiveFilters: false, focusedCount: 2 })).toBe(false);
        expect(canReorderFocusTasks({ effectiveSortBy: 'default', hasActiveFilters: true, focusedCount: 2 })).toBe(false);
        expect(canReorderFocusTasks({ effectiveSortBy: 'default', hasActiveFilters: false, focusedCount: 0 })).toBe(false);
        const [a, b, c] = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
        expect(reconcileFocusReorderOrder([c, a, { id: 'gone' }], [a, b, c]).map(({ id }) => id)).toEqual(['c', 'a', 'b']);
        expect(moveFocusReorderTask([a, b, c], 'b', -1)?.map(({ id }) => id)).toEqual(['b', 'a', 'c']);
        expect(moveFocusReorderTask([a, b, c], 'a', -1)).toBeNull();
        expect(moveFocusReorderTask([a, b, c], 'c', 1)).toBeNull();
    });
});

describe('the empty Focus screen', () => {
    const t = (key: string) => key;

    it('says how to start when the library has no tasks, and that nothing is due when it has some', () => {
        expect(getFocusEmptyState({ hasActiveFilters: false, hasAnyTasks: false, t })).toEqual({ title: 'agenda.allClear', subtitle: 'agenda.emptyStart' });
        expect(getFocusEmptyState({ hasActiveFilters: false, hasAnyTasks: true, t })).toEqual({ title: 'agenda.allClear', subtitle: 'agenda.noTasks' });
    });
});
