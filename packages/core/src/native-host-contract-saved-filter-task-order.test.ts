import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_FOCUS_CONTROL_STATE, type FocusControlState } from './focus-controls';
import { createNativeHostContract } from './native-host-contract';
import { getActiveSavedFilterTaskOrder, getSavedFilterTaskOrderId } from './saved-filter-task-order';
import { flushPendingSave, resetForTests, setStorageAdapter, useTaskStore } from './store';
import type { AppData, SavedFilter, Task, TaskStatus } from './types';
import { generateUUID } from './uuid';

const stamp = '2026-09-01T12:00:00.000Z';
const task = (id: string, extra: Partial<Task> = {}): Task => ({
    id, title: id, status: 'next' as TaskStatus, tags: [], contexts: ['@shop'], createdAt: stamp, updatedAt: stamp, rev: 1, revBy: 'seed', ...extra,
});
const filter = (id: string, view: string, extra: Record<string, unknown> = {}): SavedFilter => ({
    id, name: id, view, criteria: { contexts: ['@shop'] }, createdAt: stamp, updatedAt: stamp, ...extra,
} as SavedFilter);
const focusState = (savedFilterId: string | null): FocusControlState => ({ ...DEFAULT_FOCUS_CONTROL_STATE, savedFilterId });
const contexts = (extra: Record<string, unknown> = {}) => ({ savedFilterId: 'shop-contexts', sortOverride: null, ...extra });

const value = <T,>(result: { ok: true; value: T } | { ok: false; error: { code: string; message: string } }): T => {
    if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
    return result.value;
};

async function open(options: { savedFilterTaskOrder?: boolean } = { savedFilterTaskOrder: true }, tasks = [task('bread'), task('milk'), task('soap')]) {
    let stored: AppData = { tasks, projects: [], sections: [], areas: [], people: [],
        settings: { deviceId: 'device', savedFilters: [filter('shop', 'focus'), filter('shop-contexts', 'contexts'), filter('due', 'focus', { sortBy: 'due' })] } } as AppData;
    let saves = 0;
    setStorageAdapter({ getData: async () => stored, saveData: async (next) => { stored = structuredClone(next); saves += 1; } });
    useTaskStore.setState({ _allTasks: [], _allProjects: [], _allSections: [], _allAreas: [], _allPeople: [], settings: {},
        error: null, persistenceFailure: null, isLoading: false, editLockCount: 0, lastDataChangeAt: 0 } as never);
    await useTaskStore.getState().fetchData({ throwOnError: true });
    const restart = async () => {
        await flushPendingSave();
        const host = createNativeHostContract(options);
        value(await host.setLanguage({ storedLanguage: 'en', systemLocale: 'en-US' }));
        value(await host.activate({ writeSafetyReady: true }));
        return host;
    };
    return { host: await restart(), restart, saves: () => saves, stored: () => stored };
}
type Host = ReturnType<typeof createNativeHostContract>;

const focusSort = (host: Host, savedFilterId: string | null) => (
    value(host.getFocus({ limit: 50, controls: focusState(savedFilterId) })).controls.view.sort.options
);
const focusRows = (host: Host, savedFilterId: string) => value(host.getFocus({ limit: 50, controls: focusState(savedFilterId) }))
    .sections.filter((section) => section.key !== 'upcoming').flatMap((section) => section.rows.map((row) => row.id));
const contextsView = (host: Host, extra: Record<string, unknown> = {}) => value(host.getContextsView({ ...contexts(extra), offset: 0, limit: 50 }));
const shownSort = (host: Host, extra: Record<string, unknown> = {}) => contextsView(host, extra).sort.options.filter((option) => option.selected).map((option) => option.value);
const order = (filterId: string) => getActiveSavedFilterTaskOrder(useTaskStore.getState().settings.savedFilters, filterId);
const focusSource = { view: 'focus' as const, controls: focusState('shop') };
const contextsSource = { view: 'contexts' as const, params: contexts() };
const reorderView = (host: Host, source: typeof focusSource | typeof contextsSource) => value(host.getSavedFilterTaskOrder({ source })).order;
const shownIds = (host: Host, source: typeof focusSource | typeof contextsSource) => reorderView(host, source)!.items.map((item) => item.row.id);
const turnOnFocus = (host: Host) => host.setFocusSortBy({ requestId: generateUUID(), controls: focusState('shop'), sortBy: 'manual' });
const changeContexts = (host: Host, type: 'activate' | 'deactivate') => (
    host.changeSavedFilterTaskOrder({ requestId: generateUUID(), source: contextsSource, change: { type } })
);
const move = (host: Host, source: typeof focusSource | typeof contextsSource, taskId: string, after: string | null) => host.changeSavedFilterTaskOrder({
    requestId: generateUUID(), source, change: { type: 'move', taskId, after, expected: reorderView(host, source)!.orderToken },
});

afterEach(async () => { await flushPendingSave().catch(() => undefined); resetForTests(); });

describe('native host contract: My order of a saved filter', () => {
    it('offers My order in Focus only while a saved filter is on', async () => {
        const { host } = await open();
        expect(focusSort(host, null).map((option) => option.value)).not.toContain('manual');
        expect(focusSort(host, 'shop').find((option) => option.value === 'manual')).toMatchObject({ label: 'My order', selected: false });
        expect(await host.setFocusSortBy({ requestId: generateUUID(), controls: focusState(null), sortBy: 'manual' })).toMatchObject({ ok: false });
        expect(useTaskStore.getState().settings.gtd?.focusSortBy).toBeUndefined();
    });

    it('turns My order on in Focus with the order on screen, keeps the filter, and leaves the shared Focus sort alone', async () => {
        const { host } = await open();
        const before = focusRows(host, 'shop');
        const answer = value(await turnOnFocus(host));
        expect(answer).toMatchObject({ changed: true, controls: { savedFilterId: 'shop' } });
        expect(order('shop')).toEqual(before);
        expect(focusRows(host, 'shop')).toEqual(before);
        const controls = value(host.getFocus({ limit: 50, controls: focusState('shop') })).controls;
        expect('taskOrder' in controls).toBe(true);
        expect(controls.reorder).toBeNull();
        expect(focusSort(host, 'shop').filter((option) => option.selected).map((option) => option.value)).toEqual(['manual']);
        expect(useTaskStore.getState().settings.gtd?.focusSortBy).toBeUndefined();
        expect(value(host.getFocus({ limit: 50, controls: focusState('shop') })).controls.taskOrder)
            .toMatchObject({ label: 'Reorder', screenHint: expect.any(String) });
        expect(value(host.getFocus({ limit: 50, controls: focusState('due') })).controls.taskOrder).toBeUndefined();
    });

    it('turns My order off for another Focus sort, keeps the places, and brings them back', async () => {
        const { host } = await open();
        value(await turnOnFocus(host));
        value(await move(host, focusSource, 'soap', null));
        const other = value(await host.setFocusSortBy({ requestId: generateUUID(), controls: focusState('shop'), sortBy: 'due' }));
        expect(other).toMatchObject({ changed: true, controls: { savedFilterId: null, sortBy: 'due' } });
        expect(order('shop')).toBeNull();
        expect(useTaskStore.getState().settings.gtd?.focusSortBy).toBe('due');
        value(await turnOnFocus(host));
        expect(focusRows(host, 'shop')).toEqual(['soap', 'bread', 'milk']);
    });

    it('keeps the filter when the Focus choice is the sort that the filter already has', async () => {
        const { host } = await open();
        value(await host.setFocusSortBy({ requestId: generateUUID(), controls: focusState('due'), sortBy: 'manual' }));
        const own = value(await host.setFocusSortBy({ requestId: generateUUID(), controls: focusState('due'), sortBy: 'due' }));
        expect(own).toMatchObject({ changed: true, controls: { savedFilterId: 'due' } });
        expect(order('due')).toBeNull();
        expect(useTaskStore.getState().settings.gtd?.focusSortBy).toBeUndefined();
        expect(focusSort(host, 'due').filter((option) => option.selected).map((option) => option.value)).toEqual(['due']);
    });

    it('lists every Focus task of the filter except Upcoming, in My order, for the reorder screen', async () => {
        const later = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
        const { host } = await open(undefined, [task('bread'), task('milk'), task('soap', { isFocusedToday: true }), task('later', { startTime: later })]);
        expect(reorderView(host, focusSource)).toBeNull();
        value(await turnOnFocus(host));
        const view = reorderView(host, focusSource)!;
        expect(view.title).toBe('shop');
        expect(view.items.map((item) => item.row.id).sort()).toEqual(['bread', 'milk', 'soap']);
        expect(view.items[0]).toEqual({ type: 'task', row: { id: view.items[0].row.id, title: view.items[0].row.id, status: 'next' } });
    });

    it('moves a task after another one, or to the top, and stores nothing when the place is the same', async () => {
        const { host, saves } = await open();
        value(await turnOnFocus(host));
        expect(shownIds(host, focusSource)).toEqual(['bread', 'milk', 'soap']);
        expect(value(await move(host, focusSource, 'bread', 'soap'))).toEqual({ changed: true });
        expect(shownIds(host, focusSource)).toEqual(['milk', 'soap', 'bread']);
        expect(value(await move(host, focusSource, 'soap', null))).toEqual({ changed: true });
        expect(focusRows(host, 'shop')).toEqual(['soap', 'milk', 'bread']);
        const written = saves();
        expect(value(await move(host, focusSource, 'milk', 'soap'))).toEqual({ changed: false });
        expect(saves()).toBe(written);
        expect(useTaskStore.getState()._allTasks.map(({ rev }) => rev)).toEqual([1, 1, 1]);
    });

    it('works in Contexts: the check mark names the order of the rows in every combination', async () => {
        const { host } = await open(undefined, [task('milk'), task('bread'), task('soap')]);
        expect(value(host.getContextsView({ offset: 0, limit: 50, sortOverride: null })).sort.options.map((option) => option.value)).not.toContain('manual');
        expect(contextsView(host).sort.options.find((option) => option.value === 'manual')).toMatchObject({ label: 'My order', selected: false });
        expect(contextsView(host).taskOrder).toBeUndefined();

        value(await changeContexts(host, 'activate'));
        value(await move(host, contextsSource, 'soap', null));
        const arranged = shownIds(host, contextsSource);
        expect(arranged[0]).toBe('soap');
        for (const sortOverride of [null, 'title']) {
            expect(contextsView(host, { sortOverride }).rows.map((row) => row.id)).toEqual(arranged);
            expect(shownSort(host, { sortOverride })).toEqual(['manual']);
            expect(contextsView(host, { sortOverride }).sort.accessibilityLabel).toContain('My order');
        }
        expect(contextsView(host).taskOrder).toMatchObject({ label: 'Reorder' });

        value(await changeContexts(host, 'deactivate'));
        expect(contextsView(host, { sortOverride: 'title' }).rows.map((row) => row.id)).toEqual(['bread', 'milk', 'soap']);
        expect(shownSort(host, { sortOverride: 'title' })).toEqual(['title']);
        value(await changeContexts(host, 'activate'));
        expect(shownIds(host, contextsSource)).toEqual(arranged);
        expect(order('shop')).toBeNull();
    });

    it('keeps tasks with a due time in My order, on the list and on the reorder screen', async () => {
        const { host } = await open(undefined, [
            task('nine', { dueDate: '2099-11-11T09:00' }), task('ten', { dueDate: '2099-11-11T10:00' }), task('day', { dueDate: '2099-11-11' }),
        ]);
        value(await changeContexts(host, 'activate'));
        value(await move(host, contextsSource, 'day', null));
        value(await move(host, contextsSource, 'nine', 'ten'));
        expect(order('shop-contexts')).toEqual(['day', 'ten', 'nine']);
        expect(contextsView(host).rows.map((row) => row.id)).toEqual(['day', 'ten', 'nine']);
        expect(shownIds(host, contextsSource)).toEqual(['day', 'ten', 'nine']);

        value(await turnOnFocus(host));
        value(await move(host, focusSource, 'day', null));
        value(await move(host, focusSource, 'nine', 'ten'));
        expect(order('shop')).toEqual(['day', 'ten', 'nine']);
        expect(focusRows(host, 'shop')).toEqual(['day', 'ten', 'nine']);
        expect(shownIds(host, focusSource)).toEqual(['day', 'ten', 'nine']);
    });

    it('refuses a move on an order that changed since the screen read it, also after a restart', async () => {
        const { host, restart } = await open();
        value(await changeContexts(host, 'activate'));
        const orderToken = reorderView(host, contextsSource)!.orderToken;
        const first = { requestId: generateUUID(), source: contextsSource, change: { type: 'move' as const, taskId: 'soap', after: null, expected: orderToken } };
        expect(value(await host.changeSavedFilterTaskOrder(first))).toEqual({ changed: true });
        expect(value(await host.changeSavedFilterTaskOrder(first))).toEqual({ changed: true });
        await new Promise((resolve) => { setTimeout(resolve, 5); });
        value(await move(host, contextsSource, 'milk', null));
        const kept = shownIds(host, contextsSource);
        const restarted = await restart();
        expect(await restarted.changeSavedFilterTaskOrder(first)).toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } });
        expect(shownIds(restarted, contextsSource)).toEqual(kept);
    });

    it('refuses a move of or after a task that the filter no longer shows, and unknown input', async () => {
        const { host } = await open();
        expect(value(await host.changeSavedFilterTaskOrder({ requestId: generateUUID(), source: contextsSource, change: { type: 'deactivate' } }))).toEqual({ changed: false });
        value(await changeContexts(host, 'activate'));
        for (const [taskId, after] of [['gone', null], ['soap', 'gone']] as const) {
            expect(await move(host, contextsSource, taskId, after)).toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } });
        }
        for (const input of [
            { source: contextsSource, change: { type: 'move', taskId: 'soap', after: 'soap', expected: '' } },
            { source: contextsSource, change: { type: 'other' } },
            { source: { view: 'other' }, change: { type: 'activate' } },
            { source: { view: 'contexts', params: contexts({ savedFilterId: null }) }, change: { type: 'activate' } },
        ]) {
            expect(await host.changeSavedFilterTaskOrder({ requestId: generateUUID(), ...input } as never)).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
        }
        expect(order('shop-contexts')).toHaveLength(3);
    });

    it('offers no Reorder in Focus while the filter shows only Upcoming tasks', async () => {
        const start = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
        const { host } = await open({ savedFilterTaskOrder: true }, [task('later', { startTime: start })]);
        await useTaskStore.getState().changeSavedFilterTaskOrder({ filterId: 'shop', change: { type: 'activate' }, shownIds: [] });
        const focus = value(host.getFocus({ limit: 50, controls: focusState('shop') }));
        expect(focus.sections.filter((section) => section.total > 0).map((section) => section.key)).toEqual(['upcoming']);
        expect('taskOrder' in focus.controls).toBe(false);
        expect(focusSort(host, 'shop').filter((option) => option.selected).map((option) => option.value)).toEqual(['manual']);
    });

    it('gives the Focus widget the filter whose order it follows', async () => {
        const { host } = await open();
        const widget = (id: string | null) => value(host.getFocus({ limit: 1, controls: focusState(id) })).controls.widgetFilter;
        expect(widget('shop').savedFilterId).toBe('shop');
        expect('savedFilterId' in widget(null)).toBe(false);
        expect('savedFilterId' in widget('gone')).toBe(false);
    });

    it('adds no key, choice or order to the replies of a host that did not ask for My order', async () => {
        const { host } = await open({});
        await useTaskStore.getState().changeSavedFilterTaskOrder({ filterId: 'shop-contexts', change: { type: 'activate' }, shownIds: ['soap', 'milk', 'bread'] });
        const focus = value(host.getFocus({ limit: 50, controls: focusState('shop') })).controls;
        expect('taskOrder' in focus).toBe(false);
        expect('savedFilterId' in focus.widgetFilter).toBe(false);
        expect(focus.view.sort.options.map((option) => option.value)).not.toContain('manual');
        const list = contextsView(host);
        expect('taskOrder' in list).toBe(false);
        expect(list.sort.options.map((option) => option.value)).not.toContain('manual');
        expect(list.sort.options.filter((option) => option.selected)).toHaveLength(1);
        expect(await turnOnFocus(host)).toMatchObject({ ok: false });
        expect(value(host.getSavedFilterTaskOrder({ source: contextsSource }))).toEqual({ order: null });
        expect(await changeContexts(host, 'deactivate')).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
        expect(getSavedFilterTaskOrderId('shop-contexts')).toBe('task-order:shop-contexts');
        expect(order('shop-contexts')).toEqual(['soap', 'milk', 'bread']);
    });

    describe('checked writes for a host with a journal', () => {
        const checked = (source: typeof focusSource | typeof contextsSource, change: Record<string, unknown>) => (
            { requestId: generateUUID(), source, change } as never
        );

        it('answers every write with what validate says before it, for both lists', async () => {
            const { host } = await open();
            for (const [source, view, savedFilterId] of [[focusSource, 'focus', 'shop'], [contextsSource, 'contexts', 'shop-contexts']] as const) {
                for (const change of [{ type: 'activate' }, { type: 'move', taskId: 'soap', after: null, expected: '' }, { type: 'deactivate' }]) {
                    const request = checked(source, change.type === 'move' ? { ...change, expected: reorderView(host, source)!.orderToken } : change);
                    const promised = value(host.validateSavedFilterTaskOrderWrite(request));
                    expect(promised).toEqual({ type: change.type, view, savedFilterId });
                    expect(host.probeSavedFilterTaskOrderOutcome(request)).toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } });
                    expect(value(await host.writeSavedFilterTaskOrder(request))).toEqual(promised);
                    expect(value(host.probeSavedFilterTaskOrderOutcome(request))).toEqual(promised);
                    if (change.type === 'move') expect(shownIds(host, source)).toEqual(['soap', 'bread', 'milk']);
                }
                expect(order(savedFilterId)).toBeNull();
            }
        });

        it('accepts a stored move again after a restart, and refuses it when the order changed since', async () => {
            const { host, restart, saves } = await open();
            value(await changeContexts(host, 'activate'));
            const move1 = checked(contextsSource, { type: 'move', taskId: 'bread', after: 'soap', expected: reorderView(host, contextsSource)!.orderToken });
            value(await host.writeSavedFilterTaskOrder(move1));
            expect(shownIds(host, contextsSource)).toEqual(['milk', 'soap', 'bread']);
            const restarted = await restart();
            const written = saves();
            value(await restarted.writeSavedFilterTaskOrder(move1));
            expect(saves()).toBe(written);
            await new Promise((resolve) => { setTimeout(resolve, 5); });
            value(await move(restarted, contextsSource, 'bread', null));
            const again = await restart();
            expect(await again.writeSavedFilterTaskOrder(move1)).toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } });
            expect(shownIds(again, contextsSource)).toEqual(['bread', 'milk', 'soap']);
        });

        it('refuses a request with other keys, no saved filter or no UUID', async () => {
            const { host } = await open();
            const good = { requestId: generateUUID(), source: contextsSource, change: { type: 'activate' } };
            expect(host.validateSavedFilterTaskOrderWrite(good)).toMatchObject({ ok: true });
            for (const bad of [
                { ...good, extra: 1 },
                { ...good, requestId: 'one' },
                { ...good, change: { type: 'activate', taskId: 'soap' } },
                { ...good, source: { ...contextsSource, controls: {} } },
                { ...good, source: { view: 'contexts', params: contexts({ savedFilterId: null }) } },
                { ...good, source: { view: 'other', params: contexts() } },
            ]) {
                expect(host.validateSavedFilterTaskOrderWrite(bad)).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
                expect(await host.writeSavedFilterTaskOrder(bad as never)).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
            }
            expect((await open({})).host.validateSavedFilterTaskOrderWrite(good)).toMatchObject({ ok: false });
        });
    });
});
