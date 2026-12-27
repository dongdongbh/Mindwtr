import { afterEach, describe, expect, it } from 'vitest';
import {
    applyFocusSavedFilter, buildFocusControlsModel, buildFocusNextItems, DEFAULT_FOCUS_CONTROL_STATE, getFocusSortByLabel, getFocusSortOptions,
    planFocusFilterMove, selectFocusSavedFilters,
} from './focus-controls';
import { mergeFocusMatrixLists } from './focus-sections';
import { resetFocusWidgetFilter, setFocusWidgetFilter } from './focus-widget-filter';
import { en } from './i18n/locales/en';
import { createFocusSavedFilterMethods } from './native-host-contract-focus-saved-filter';
import { flushPendingSave, resetForTests, setStorageAdapter, useTaskStore } from './store';
import { TASK_LIST_SORT_OPTIONS, withManualSortOption } from './task-list-sort-options';
import { buildWidgetPayload } from './widget-payload';
import type { AppData, AppSettings, FocusGroupBy, SavedFilter, Task } from './types';

const NOW = new Date('2026-12-10T09:00:00');
const stamp = '2026-12-01T00:00:00.000Z';
const t = (key: string) => key;
const task = (id: string, fields: Partial<Task> = {}): Task => ({
    id, title: id, status: 'next', tags: [], contexts: ['@groceries'], createdAt: stamp, updatedAt: stamp, ...fields,
});
const filter = (fields: Partial<SavedFilter> = {}): SavedFilter => ({
    id: 'f1', name: 'Groceries', view: 'focus', criteria: { contexts: ['@groceries'] }, sortBy: 'due', createdAt: stamp, updatedAt: stamp, ...fields,
});
const order = (taskKeys: string[], active = true) => ({
    id: 'task-order:f1', name: 'Groceries (order)', view: 'taskOrder', criteria: {}, active, taskKeys, createdAt: stamp, updatedAt: stamp,
}) as unknown as SavedFilter;
const tasks = [
    task('star-1', { isFocusedToday: true, focusOrder: 0 }),
    task('star-2', { isFocusedToday: true, focusOrder: 1 }),
    task('due-1', { dueDate: '2026-12-09' }),
    task('due-2', { dueDate: '2026-12-10' }),
    task('next-1', { contexts: ['@groceries', '@home'] }),
    task('next-2', { contexts: ['@groceries', '@work'] }),
    task('next-3', { contexts: ['@groceries', '@home'] }),
    task('other', { contexts: ['@elsewhere'] }),
];
const keys = ['next-3', 'due-2', 'star-2', 'next-2', 'due-1', 'next-1', 'star-1'];
const ids = (items: readonly { id: string }[]) => items.map(({ id }) => id);
const model = (settings: AppSettings, savedFilter: SavedFilter | null = filter()) => buildFocusControlsModel({
    state: savedFilter ? applyFocusSavedFilter(DEFAULT_FOCUS_CONTROL_STATE, savedFilter) : DEFAULT_FOCUS_CONTROL_STATE,
    tasks, projects: [], areas: [], sections: [], settings, now: NOW, t,
});
const groups = (groupBy: FocusGroupBy, nextActions: Task[]) => {
    const result: Record<string, string[]> = {};
    let current = '';
    for (const item of buildFocusNextItems({ groupBy, tasks: nextActions, projects: [], areas: [], t, matrix: { now: NOW, includeStartDates: true } })) {
        if (item.type === 'groupHeader') result[current = item.title] = [];
        else result[current].push(item.task.id);
    }
    return result;
};

describe('My order in Focus', () => {
    it('sorts inside every section and reports itself as the sort', () => {
        const { lists, perspective } = model({ savedFilters: [filter(), order(keys)] });
        expect(perspective.effectiveSortBy).toBe('manual');
        expect(ids(lists.focusedTasks)).toEqual(['star-2', 'star-1']);
        expect(ids(lists.schedule)).toEqual(['due-2', 'due-1']);
        expect(ids(lists.nextActions)).toEqual(['next-3', 'next-2', 'next-1']);
    });

    it('leaves Upcoming in date order', () => {
        const later = ['2026-12-14', '2026-12-12', '2026-12-13'].map((startTime, index) => task(`later-${index}`, { startTime }));
        const savedFilters = [filter(), order(['later-0', 'later-1', 'later-2'])];
        const { lists } = buildFocusControlsModel({
            state: applyFocusSavedFilter(DEFAULT_FOCUS_CONTROL_STATE, filter()),
            tasks: later, projects: [], areas: [], sections: [], settings: { savedFilters }, now: NOW, t,
        });
        expect(ids(lists.upcoming)).toEqual(['later-1', 'later-2', 'later-0']);
    });

    it('moves a saved filter past the hidden order of its neighbour', () => {
        const savedFilters = [filter(), order(keys), filter({ id: 'f2' })];
        const moved = planFocusFilterMove(savedFilters, 'f2', 'earlier')!.savedFilters;
        expect(ids(selectFocusSavedFilters(moved))).toEqual(['f2', 'f1']);
        expect(moved).toHaveLength(3);
        expect(planFocusFilterMove(savedFilters, 'f2', 'later')).toBeNull();
    });

    it('changes nothing without the filter, for an inactive order, and for the global order of Focus', () => {
        const plain = model({ savedFilters: [filter()] });
        expect(plain.perspective.effectiveSortBy).toBe('due');
        expect(model({ savedFilters: [filter(), order(keys, false)] }).lists).toEqual(plain.lists);
        const unfiltered = model({ savedFilters: [filter(), order(keys)] }, null);
        expect(unfiltered.perspective.effectiveSortBy).toBe('default');
        expect(ids(unfiltered.lists.focusedTasks)).toEqual(['star-1', 'star-2']);
    });

    it('keeps the order inside groups, also for a task in two groups, and inside the matrix', () => {
        const settings: AppSettings = { savedFilters: [filter(), order(keys)] };
        const { lists } = model(settings);
        expect(groups('context', lists.nextActions)).toEqual({
            '@groceries': ['next-3', 'next-2', 'next-1'], '@home': ['next-3', 'next-1'], '@work': ['next-2'],
        });
        const matrix = mergeFocusMatrixLists(lists, { projects: [], sortBy: 'manual', prioritiesEnabled: true, taskOrder: keys });
        expect(ids(matrix.nextActions)).toEqual(['next-3', 'due-2', 'next-2', 'due-1', 'next-1']);
    });

    it('offers the choice only for a saved filter, directly after Default', () => {
        expect(getFocusSortOptions(true)).not.toContain('manual');
        expect(getFocusSortOptions(true, true, true).slice(0, 2)).toEqual(['default', 'manual']);
        expect(withManualSortOption(TASK_LIST_SORT_OPTIONS, false)).toEqual(TASK_LIST_SORT_OPTIONS);
        expect(getFocusSortByLabel('manual', (key) => en[key as keyof typeof en] ?? key)).toBe('My order');
    });
});

describe('My order in widgets', () => {
    const data = (savedFilters: SavedFilter[]): AppData => ({
        tasks, projects: [], sections: [], areas: [], people: [], settings: { savedFilters },
    });
    const list = (savedFilters: SavedFilter[]) => buildWidgetPayload(data(savedFilters), 'en', {
        maxItems: 50, listIds: ['filter:f1'], now: NOW,
    } as Parameters<typeof buildWidgetPayload>[2]);

    it('shows a Focus filter and a Contexts filter in My order', () => {
        const focus = list([filter(), order(keys)]).lists['filter:f1'].items.map(({ id }) => id);
        expect(focus.filter((id) => id.startsWith('next'))).toEqual(['next-3', 'next-2', 'next-1']);
        const contexts = list([filter({ view: 'contexts' }), order(keys)]).lists['filter:f1'].items.map(({ id }) => id);
        expect(contexts).toEqual(keys);
    });

    it('never offers the order record as a list', () => {
        const payload = list([filter(), order(keys), { ...order(keys), id: 'task-order:gone' }]);
        expect(ids(payload.savedFilters)).toEqual(['f1']);
    });

    it('updates the Focus widget when the next filter differs only in its order', () => {
        const mirrored = { criteria: filter().criteria, sortBy: 'due' as const };
        expect(setFocusWidgetFilter({ ...mirrored, savedFilterId: 'f1' })).toBe(true);
        expect(setFocusWidgetFilter({ ...mirrored, savedFilterId: 'f1' })).toBe(false);
        expect(setFocusWidgetFilter({ ...mirrored, savedFilterId: 'f2' })).toBe(true);
        resetFocusWidgetFilter();
    });

    it('follows the filter that the Focus widget mirrors', () => {
        const focusFilter = { criteria: filter().criteria, sortBy: 'due' as const, savedFilterId: 'f1' };
        const starred = (savedFilters: SavedFilter[]) => buildWidgetPayload(data(savedFilters), 'en', { maxItems: 50, focusFilter })
            .lists.focus.items.map(({ id }) => id).filter((id) => id.startsWith('star'));
        expect(starred([filter(), order(keys)])).toEqual(['star-2', 'star-1']);
        expect(starred([filter(), order(keys, false)])).toEqual(['star-1', 'star-2']);
    });
});

describe('writing My order through the store', () => {
    afterEach(async () => { await flushPendingSave().catch(() => undefined); resetForTests(); });

    const open = async () => {
        resetForTests();
        let stored: AppData = { tasks, projects: [], sections: [], areas: [], people: [], settings: { deviceId: 'device', savedFilters: [filter()] } };
        let saves = 0;
        setStorageAdapter({ getData: async () => structuredClone(stored), saveData: async (next) => { stored = structuredClone(next); saves += 1; } });
        await useTaskStore.getState().fetchData({ throwOnError: true });
        return { stored: () => stored, saves: () => saves };
    };
    const change = (input: Parameters<ReturnType<typeof useTaskStore.getState>['changeSavedFilterTaskOrder']>[0]) => (
        useTaskStore.getState().changeSavedFilterTaskOrder(input)
    );

    it('saves the order, keeps it after a restart, and does not touch tasks or the filter', async () => {
        const host = await open();
        const versions = () => host.stored().tasks.map(({ id, updatedAt, rev, focusOrder }) => [id, updatedAt, rev ?? 0, focusOrder]);
        const versionsBefore = versions();
        const shownIds = ['next-1', 'next-2', 'next-3'];
        expect(await change({ filterId: 'f1', change: { type: 'activate' }, shownIds })).toEqual({ changed: true });
        expect(await change({ filterId: 'f1', change: { type: 'move', orderedIds: ['next-3', 'next-1', 'next-2'] }, shownIds })).toEqual({ changed: true });
        await flushPendingSave();
        await useTaskStore.getState().fetchData({ throwOnError: true });
        const [savedFilter, record] = useTaskStore.getState().settings.savedFilters as unknown as Record<string, unknown>[];
        expect(savedFilter).toEqual(filter());
        expect(record.taskKeys).toEqual(['next-3', 'next-1', 'next-2']);
        expect(versions()).toEqual(versionsBefore);

        const saves = host.saves();
        expect(await change({ filterId: 'f1', change: { type: 'move', orderedIds: ['next-3', 'next-1', 'next-2'] }, shownIds })).toEqual({ changed: false });
        await flushPendingSave();
        expect(host.saves()).toBe(saves);
    });

    it('deletes the order together with the filter in the phone command, also when it is replayed', async () => {
        const host = await open();
        await change({ filterId: 'f1', change: { type: 'activate' }, shownIds: ['next-1'] });
        const methods = createFocusSavedFilterMethods({
            readiness: () => ({ ok: true, value: null }), save: async () => { await flushPendingSave(); return { ok: true, value: null }; },
            revision: () => 'revision', t: () => t, formatDate: (value) => value,
        });
        const operation = { type: 'delete' as const, id: 'f1' };
        const offered = methods.getFocusSavedFilterOptions({ controls: DEFAULT_FOCUS_CONTROL_STATE, operation });
        if (!offered.ok) throw new Error(offered.error.message);
        const request = { requestId: 'e2f841a9-fbee-4d80-84d0-c4de923a12bc', controls: offered.value.controls, operation, name: null, expected: offered.value.expected };
        const planned = methods.prepareFocusSavedFilter(request);
        if (!planned.ok || planned.value.kind !== 'prepared') throw new Error('not prepared');
        const { prepared } = planned.value;
        for (let run = 0; run < 2; run += 1) {
            expect(await methods.commitPreparedFocusSavedFilter({ request, prepared })).toMatchObject({ ok: true });
            expect(host.stored().settings.savedFilters?.map(({ id, deletedAt }) => [id, Boolean(deletedAt)])).toEqual([['f1', true], ['task-order:f1', true]]);
        }
    });
});
