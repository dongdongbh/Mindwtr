import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addDays, format } from 'date-fns';
import { countActiveFilterCriteria, criteriaFromSelections, selectionsFromCriteria } from './filter-criteria';
import { applyListFilterEdit, EMPTY_LIST_FILTER_STATE, resolveListFilterState } from './list-filter-state';
import { buildAdvancedFilterCriteriaChips, removeAdvancedFilterCriteriaChip } from './saved-filter-labels';
import {
    applyFilter,
    hasActiveFilterCriteria,
    normalizeCompletedDateRange,
    normalizeFilterCriteria,
    taskCompletedInRange,
} from './saved-filters';
import { createNativeHostContract } from './native-host-contract';
import { mergeSettingsForSync } from './sync-merge-settings';
import { flushPendingSave, resetForTests, setStorageAdapter, useTaskStore } from './store';
import { loadTranslations } from './i18n/i18n-loader';
import type { AppData, CompletedDatePreset, CompletedDateRange, SavedFilter, Task } from './types';

const originalTz = process.env.TZ;

const doneTask = (id: string, fields: Partial<Task> = {}): Task => ({
    id,
    title: id,
    status: 'done',
    tags: [],
    contexts: [],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...fields,
});

beforeEach(async () => {
    process.env.TZ = 'America/New_York';
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-17T16:00:00Z'));
    await loadTranslations('en');
});

afterEach(async () => {
    vi.useRealTimers();
    await flushPendingSave();
    resetForTests();
    vi.restoreAllMocks();
    if (originalTz === undefined) delete process.env.TZ;
    else process.env.TZ = originalTz;
});

describe('taskCompletedInRange and completedDateRange normalization', () => {
    const presets: readonly CompletedDatePreset[] = [
        'today',
        'yesterday',
        'last_7_days',
        'last_30_days',
        'this_month',
        'last_month',
    ];

    it.each(presets)('normalizes and retains %s preset idempotently', (preset) => {
        const criteria = { completedDateRange: { preset } };
        expect(normalizeCompletedDateRange({ preset })).toEqual({ preset });
        expect(normalizeFilterCriteria(criteria)).toEqual(criteria);
        expect(normalizeFilterCriteria(normalizeFilterCriteria(criteria))).toEqual(criteria);
        expect(hasActiveFilterCriteria(criteria)).toBe(true);
        expect(countActiveFilterCriteria(criteria)).toBe(1);
    });

    it('drops invalid presets, malformed dates, empty ranges, and inverted ranges', () => {
        expect(normalizeCompletedDateRange({ preset: 'next_7_days' })).toBeUndefined();
        expect(normalizeCompletedDateRange({ preset: 'overdue' })).toBeUndefined();
        expect(normalizeCompletedDateRange({ preset: 'unknown' })).toBeUndefined();
        expect(normalizeCompletedDateRange({})).toBeUndefined();
        expect(normalizeCompletedDateRange({ from: '', to: '   ' })).toBeUndefined();
        expect(normalizeCompletedDateRange({ from: '2026-10-1' })).toBeUndefined();
        expect(normalizeCompletedDateRange({ from: '2026-02-30' })).toBeUndefined();
        expect(normalizeCompletedDateRange({ from: '2026-10-17T10:00:00Z' })).toBeUndefined();
        expect(normalizeCompletedDateRange({ from: '2026-10-20', to: '2026-10-10' })).toBeUndefined();
        expect(normalizeFilterCriteria({ completedDateRange: { preset: 'next_7_days' } as unknown as CompletedDateRange })).toEqual({});
        expect(normalizeFilterCriteria({ completedDateRange: { from: '2026-10-20', to: '2026-10-10' } })).toEqual({});
        expect(hasActiveFilterCriteria({ completedDateRange: {} })).toBe(false);
    });

    it('never matches tasks without a valid completedAt', () => {
        const now = new Date('2026-10-17T16:00:00Z');
        const missing = doneTask('missing');
        const empty = doneTask('empty', { completedAt: '' });
        const invalid = doneTask('invalid', { completedAt: 'not-a-date' });
        for (const range of [
            ...presets.map((preset) => ({ preset })),
            { from: '2020-01-01', to: '2030-01-01' },
            { from: '2020-01-01' },
            { to: '2030-01-01' },
        ] satisfies CompletedDateRange[]) {
            expect(taskCompletedInRange(missing, range, now)).toBe(false);
            expect(taskCompletedInRange(empty, range, now)).toBe(false);
            expect(taskCompletedInRange(invalid, range, now)).toBe(false);
        }
    });

    it('matches today, yesterday, last_7_days, last_30_days, this_month, and last_month in local time', () => {
        const now = new Date('2026-10-17T16:00:00Z');
        const tasks = [
            doneTask('future', { completedAt: '2026-10-18T04:00:00Z' }),
            doneTask('today-start', { completedAt: '2026-10-17T04:00:00Z' }),
            doneTask('today-end', { completedAt: '2026-10-18T03:59:59.999Z' }),
            doneTask('yesterday-late', { completedAt: '2026-10-17T03:59:59.999Z' }),
            doneTask('yesterday-start', { completedAt: '2026-10-16T04:00:00Z' }),
            doneTask('day-minus-6', { completedAt: '2026-10-11T04:00:00Z' }),
            doneTask('day-minus-7', { completedAt: '2026-10-11T03:59:59.999Z' }),
            doneTask('month-start', { completedAt: '2026-10-01T04:00:00Z' }),
            doneTask('last-month-end', { completedAt: '2026-10-01T03:59:59.999Z' }),
            doneTask('day-minus-29', { completedAt: '2026-09-18T04:00:00Z' }),
            doneTask('day-minus-30', { completedAt: '2026-09-18T03:59:59.999Z' }),
            doneTask('last-month-start', { completedAt: '2026-09-01T04:00:00Z' }),
            doneTask('two-months-ago', { completedAt: '2026-09-01T03:59:59.999Z' }),
        ];

        const ids = (preset: CompletedDatePreset) =>
            applyFilter(tasks, { completedDateRange: { preset } }, { now }).map(({ id }) => id);

        expect(ids('today')).toEqual(['today-start', 'today-end']);
        expect(ids('yesterday')).toEqual(['yesterday-late', 'yesterday-start']);
        expect(ids('last_7_days')).toEqual(['today-start', 'today-end', 'yesterday-late', 'yesterday-start', 'day-minus-6']);
        expect(ids('last_30_days')).toEqual([
            'today-start',
            'today-end',
            'yesterday-late',
            'yesterday-start',
            'day-minus-6',
            'day-minus-7',
            'month-start',
            'last-month-end',
            'day-minus-29',
        ]);
        expect(ids('this_month')).toEqual([
            'future',
            'today-start',
            'today-end',
            'yesterday-late',
            'yesterday-start',
            'day-minus-6',
            'day-minus-7',
            'month-start',
        ]);
        expect(ids('last_month')).toEqual(['last-month-end', 'day-minus-29', 'day-minus-30', 'last-month-start']);
    });

    it('handles month-length and year boundaries for last_month', () => {
        const marchEnd = new Date('2026-03-31T16:00:00Z');
        expect(taskCompletedInRange(doneTask('feb-1', { completedAt: '2026-02-01T05:00:00Z' }), { preset: 'last_month' }, marchEnd)).toBe(true);
        expect(taskCompletedInRange(doneTask('feb-28', { completedAt: '2026-03-01T04:59:59.999Z' }), { preset: 'last_month' }, marchEnd)).toBe(true);
        expect(taskCompletedInRange(doneTask('jan-31', { completedAt: '2026-02-01T04:59:59.999Z' }), { preset: 'last_month' }, marchEnd)).toBe(false);

        const january = new Date('2026-01-15T16:00:00Z');
        expect(taskCompletedInRange(doneTask('dec-1', { completedAt: '2025-12-01T05:00:00Z' }), { preset: 'last_month' }, january)).toBe(true);
        expect(taskCompletedInRange(doneTask('dec-31', { completedAt: '2026-01-01T04:59:59.999Z' }), { preset: 'last_month' }, january)).toBe(true);
        expect(taskCompletedInRange(doneTask('nov-30', { completedAt: '2025-12-01T04:59:59.999Z' }), { preset: 'last_month' }, january)).toBe(false);
    });

    it.each([
        ['2026-03-10T12:00:00-04:00', 7],
        ['2026-03-10T12:00:00-04:00', 30],
        ['2026-11-03T12:00:00-05:00', 7],
        ['2026-11-03T12:00:00-05:00', 30],
    ])('keeps past local calendar boundaries across DST from %s for %i days', (instant, days) => {
        const now = new Date(instant);
        const earliest = format(addDays(now, -(days - 1)), 'yyyy-MM-dd');
        const before = format(addDays(now, -days), 'yyyy-MM-dd');
        const today = format(now, 'yyyy-MM-dd');
        const tomorrow = format(addDays(now, 1), 'yyyy-MM-dd');
        const tasks = [
            doneTask('before', { completedAt: `${before}T23:59:59.999` }),
            doneTask('earliest', { completedAt: `${earliest}T00:00:00.000` }),
            doneTask('today', { completedAt: `${today}T23:59:59.999` }),
            doneTask('tomorrow', { completedAt: `${tomorrow}T00:00:00.000` }),
        ];
        const preset = days === 7 ? 'last_7_days' : 'last_30_days';
        expect(applyFilter(tasks, { completedDateRange: { preset } }, { now }).map(({ id }) => id))
            .toEqual(['earliest', 'today']);
    });

    it('supports inclusive custom ranges and open-ended from/to bounds', () => {
        const now = new Date('2026-10-17T16:00:00Z');
        const tasks = [
            doneTask('oct-09-end', { completedAt: '2026-10-10T03:59:59.999Z' }),
            doneTask('oct-10-start', { completedAt: '2026-10-10T04:00:00Z' }),
            doneTask('oct-12-mid', { completedAt: '2026-10-12T15:00:00Z' }),
            doneTask('oct-15-end', { completedAt: '2026-10-16T03:59:59.999Z' }),
            doneTask('oct-16-start', { completedAt: '2026-10-16T04:00:00Z' }),
        ];

        expect(applyFilter(tasks, { completedDateRange: { from: '2026-10-10', to: '2026-10-15' } }, { now }).map(({ id }) => id))
            .toEqual(['oct-10-start', 'oct-12-mid', 'oct-15-end']);
        expect(applyFilter(tasks, { completedDateRange: { from: '2026-10-12' } }, { now }).map(({ id }) => id))
            .toEqual(['oct-12-mid', 'oct-15-end', 'oct-16-start']);
        expect(applyFilter(tasks, { completedDateRange: { to: '2026-10-12' } }, { now }).map(({ id }) => id))
            .toEqual(['oct-09-end', 'oct-10-start', 'oct-12-mid']);
        expect(taskCompletedInRange(tasks[2], { from: '2026-10-15', to: '2026-10-10' }, now)).toBe(false);
        expect(taskCompletedInRange(tasks[2], {}, now)).toBe(false);
    });

    it('round-trips through filter-criteria, list-filter-state, and chips', () => {
        const range: CompletedDateRange = { preset: 'last_7_days' };
        const criteria = criteriaFromSelections({ completedDateRange: range });
        expect(criteria).toEqual({ completedDateRange: range });
        expect(selectionsFromCriteria(criteria).completedDateRange).toEqual(range);

        const edited = applyListFilterEdit(EMPTY_LIST_FILTER_STATE, { type: 'setCompletedDateRange', value: range });
        expect(edited.completedDateRange).toEqual(range);

        const resolved = resolveListFilterState(edited, {
            visibility: { energyLevel: false, location: false, priority: false, timeEstimate: false },
            t: (key) => ({
                'filters.completedDate': 'Completed',
                'filters.datePreset.last_7_days': 'Last 7 days',
            }[key] ?? key),
        });
        expect(resolved.activeCount).toBe(1);
        expect(resolved.hasActive).toBe(true);
        expect(resolved.chips).toEqual([
            {
                id: 'completedDateRange',
                label: 'Completed: Last 7 days',
                excluded: false,
                edit: { type: 'setCompletedDateRange', value: null },
            },
        ]);

        const cleared = applyListFilterEdit(edited, { type: 'setCompletedDateRange', value: null });
        expect(cleared.completedDateRange).toBeUndefined();

        expect(buildAdvancedFilterCriteriaChips({ completedDateRange: { from: '2026-10-10', to: '2026-10-15' } })).toEqual([
            { id: 'completedDateRange', label: 'Completed: 10/10/2026 - 10/15/2026' },
        ]);
        expect(buildAdvancedFilterCriteriaChips({ completedDateRange: { from: '2026-10-10' } })).toEqual([
            { id: 'completedDateRange', label: 'Completed: After 10/10/2026' },
        ]);
        expect(buildAdvancedFilterCriteriaChips({ completedDateRange: { to: '2026-10-15' } })).toEqual([
            { id: 'completedDateRange', label: 'Completed: Before 10/15/2026' },
        ]);
        expect(removeAdvancedFilterCriteriaChip({ completedDateRange: range, contexts: ['@work'] }, 'completedDateRange'))
            .toEqual({ contexts: ['@work'] });
    });

    it('preserves completedDateRange on synced saved filters against a legacy rewrite and converges', () => {
        const older = '2026-01-01T00:00:00.000Z';
        const full: SavedFilter = {
            id: 'done-filter',
            name: 'Done recently',
            view: 'all',
            criteria: { contexts: ['@work'], completedDateRange: { preset: 'last_7_days' } },
            createdAt: older,
            updatedAt: older,
        };
        const legacy: SavedFilter = {
            ...full,
            criteria: { contexts: ['@work'] },
        };
        const local = { savedFilters: [full], syncPreferences: { savedFilters: true }, syncPreferencesUpdatedAt: { savedFilters: older } };
        const remote = { savedFilters: [legacy], syncPreferences: { savedFilters: true }, syncPreferencesUpdatedAt: { savedFilters: older } };
        const merged = mergeSettingsForSync(local, remote);
        expect(merged.savedFilters).toEqual([full]);
        expect(mergeSettingsForSync(remote, local).savedFilters).toEqual([full]);
        expect(mergeSettingsForSync(merged, merged).savedFilters).toEqual([full]);
    });
});

describe('native done status-list filter view', () => {
    it('exposes completed-date presets for done and archive, and filters tasks by completedAt', async () => {
        const data: AppData = {
            tasks: [
                doneTask('done-today', { completedAt: '2026-10-17T14:00:00Z' }),
                doneTask('done-week', { completedAt: '2026-10-12T14:00:00Z' }),
                doneTask('done-old', { completedAt: '2026-08-01T14:00:00Z' }),
                doneTask('done-no-date'),
                doneTask('arch-today', { status: 'archived', completedAt: '2026-10-17T14:00:00Z' }),
                doneTask('arch-old', { status: 'archived', completedAt: '2026-08-01T14:00:00Z' }),
                doneTask('ref-1', { status: 'reference' }),
            ],
            projects: [],
            sections: [],
            areas: [],
            settings: { language: 'en', gtd: { autoArchiveDays: 0 } },
        };
        setStorageAdapter({
            getData: async () => data,
            saveData: async () => {},
        });
        const host = createNativeHostContract();
        expect(await host.setLanguage({ storedLanguage: 'en', systemLocale: null })).toMatchObject({ ok: true });
        expect(await host.activate({ writeSafetyReady: true })).toEqual({ ok: true, value: null });
        await flushPendingSave();

        const initial = host.getDoneView({ offset: 0, limit: 50 });
        expect(initial.ok).toBe(true);
        if (!initial.ok) return;

        expect(initial.value.filters.taskDates.label).toBe('Completed');
        expect(initial.value.filters.taskDates.options.map((option) => option.value)).toEqual([
            '',
            'today',
            'yesterday',
            'last_7_days',
            'last_30_days',
            'this_month',
            'last_month',
        ]);
        expect(initial.value.filters.taskDates.options[1]?.edit).toEqual({
            type: 'setCompletedDateRange',
            value: { preset: 'today' },
        });

        const filtered = host.getDoneView({
            offset: 0,
            limit: 50,
            filters: initial.value.filters.state,
            filterEdit: { type: 'setCompletedDateRange', value: { preset: 'last_7_days' } },
        });
        expect(filtered.ok).toBe(true);
        if (!filtered.ok) return;

        expect(filtered.value.items.filter((item) => item.type === 'task').map((item) => item.row.id))
            .toEqual(['done-today', 'done-week']);
        expect(filtered.value.filterActiveCount).toBe(1);
        expect(filtered.value.chips).toContainEqual({
            id: 'completedDateRange',
            label: 'Completed: Last 7 days',
            excluded: false,
            action: { filterEdit: { type: 'setCompletedDateRange', value: null } },
        });

        const cleared = host.getDoneView({
            offset: 0,
            limit: 50,
            filters: filtered.value.filters.state,
            filterEdit: { type: 'setCompletedDateRange', value: null },
        });
        expect(cleared.ok).toBe(true);
        if (!cleared.ok) return;
        expect(cleared.value.items.filter((item) => item.type === 'task')).toHaveLength(4);

        const invalid = host.getDoneView({
            offset: 0,
            limit: 50,
            filterEdit: { type: 'setCompletedDateRange', value: { preset: 'next_7_days' } } as never,
        });
        expect(invalid.ok).toBe(false);

        const archive = host.getArchiveView({ offset: 0, limit: 50 });
        expect(archive.ok).toBe(true);
        if (!archive.ok) return;
        expect(archive.value.filters.taskDates.label).toBe('Completed');
        expect(archive.value.filters.taskDates.options.map((option) => option.value)).toEqual([
            '',
            'today',
            'yesterday',
            'last_7_days',
            'last_30_days',
            'this_month',
            'last_month',
        ]);

        const archiveFiltered = host.getArchiveView({
            offset: 0,
            limit: 50,
            filters: archive.value.filters.state,
            filterEdit: { type: 'setCompletedDateRange', value: { preset: 'today' } },
        });
        expect(archiveFiltered.ok).toBe(true);
        if (!archiveFiltered.ok) return;
        expect(archiveFiltered.value.items.filter((item) => item.type === 'task').map((item) => item.row.id))
            .toEqual(['arch-today']);

        const reference = host.getReferenceView({ offset: 0, limit: 50 });
        expect(reference.ok).toBe(true);
        if (!reference.ok) return;
        expect(reference.value.filters.taskDates.label).toBe('Task dates');
        expect(reference.value.filters.taskDates.options.map((option) => option.value)).toContain('next_7_days');
    });
});
