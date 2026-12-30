import { useEffect, useId, useRef } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { getActiveSavedFilterTaskOrder, useTaskStore, type SavedFilter, type Task } from '@mindwtr/core';
import type * as DndCore from '@dnd-kit/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LanguageProvider } from '../../contexts/language-context';
import { KeybindingProvider } from '../../contexts/keybinding-context';
import { clearUndoableAction } from '../../lib/undo-registry';
import { useUiStore } from '../../store/ui-store';
import { openToolbarSelect, selectToolbarOption } from '../../test/toolbar-select';
import { AgendaView } from './AgendaView';
import { ContextsView } from './ContextsView';

type DragEnd = NonNullable<DndCore.DndContextProps['onDragEnd']>;
const dragAreas = vi.hoisted(() => new Map<string, { current: unknown }>());

vi.mock('@dnd-kit/core', async (importOriginal) => {
    const actual = await importOriginal<typeof DndCore>();
    return {
        ...actual,
        DndContext: (props: DndCore.DndContextProps) => {
            const id = useId();
            const latest = useRef(props.onDragEnd);
            latest.current = props.onDragEnd;
            useEffect(() => {
                dragAreas.set(id, latest);
                return () => { dragAreas.delete(id); };
            }, [id]);
            return <actual.DndContext {...props} />;
        },
    };
});

const dropOn = async (activeId: string, overId: string | null) => {
    await act(async () => {
        for (const area of [...dragAreas.values()]) {
            const onDragEnd = area.current as DragEnd | undefined;
            onDragEnd?.({ active: { id: activeId }, over: overId === null ? null : { id: overId } } as never);
        }
    });
};

const initialTaskState = useTaskStore.getState();
const initialUiState = useUiStore.getState();
const nowIso = '2026-11-10T12:00:00.000Z';

const task = (id: string, overrides: Partial<Task> = {}): Task => ({
    id,
    title: `Task ${id}`,
    status: 'next',
    tags: [],
    contexts: ['@shop'],
    createdAt: nowIso,
    updatedAt: nowIso,
    ...overrides,
});
const filter = (id: string, view: SavedFilter['view'], overrides: Partial<SavedFilter> = {}): SavedFilter => ({
    id,
    name: `Filter ${id}`,
    view,
    criteria: { contexts: ['@shop'] },
    createdAt: nowIso,
    updatedAt: nowIso,
    ...overrides,
});
const order = (filterId: string, taskKeys: string[], active = true) => ({
    id: `task-order:${filterId}`,
    name: `Filter ${filterId} (order)`,
    view: 'taskOrder',
    criteria: {},
    active,
    taskKeys,
    createdAt: nowIso,
    updatedAt: nowIso,
}) as unknown as SavedFilter;

const seed = (tasks: Task[], savedFilters: SavedFilter[], settings: Record<string, unknown> = {}) => {
    useTaskStore.setState({
        tasks,
        _allTasks: tasks,
        projects: [], _allProjects: [], sections: [], _allSections: [], areas: [], _allAreas: [],
        settings: { language: 'en', keybindingStyle: 'standard', deviceId: 'this-computer', savedFilters, ...settings },
        error: null,
        highlightTaskId: null,
    } as never);
};
const settingsNow = () => useTaskStore.getState().settings;
const orderOf = (filterId: string) => getActiveSavedFilterTaskOrder(settingsNow().savedFilters, filterId);
const rowIds = (root: ParentNode) => [...root.querySelectorAll('[data-task-id]')].map((row) => row.getAttribute('data-task-id'));
const reorderHandles = (root: HTMLElement) => within(root).queryAllByRole('button', { name: 'Reorder' });
const sortValue = () => screen.getByRole('combobox', { name: /^Sort/ }).textContent;
const sortOptions = () => {
    openToolbarSelect('Sort');
    const names = screen.getAllByRole('option').map((option) => option.textContent);
    fireEvent.keyDown(screen.getAllByRole('option')[0], { key: 'Escape' });
    return names;
};
const openTask = (root: HTMLElement, id: string) => {
    const toggle = root.querySelector<HTMLElement>(`[data-task-id="${id}"] [data-task-view-toggle]`);
    if (!toggle) throw new Error(`Row ${id} is missing`);
    toggle.focus();
};
const press = (key: string, init: Record<string, unknown> = {}) => fireEvent.keyDown(document.activeElement ?? window, { key, ...init });
const announcement = () => document.getElementById('mindwtr-live-announcer')?.textContent ?? '';

const renderView = (view: 'agenda' | 'contexts') => render(
    <LanguageProvider>
        <KeybindingProvider currentView={view} onNavigate={() => undefined}>
            {view === 'agenda' ? <AgendaView /> : <ContextsView />}
        </KeybindingProvider>
    </LanguageProvider>,
);
const applyFilter = (id: string) => fireEvent.click(screen.getByRole('button', { name: `Filter ${id}` }));

beforeEach(() => {
    vi.useFakeTimers({ now: new Date(nowIso), toFake: ['Date'] });
    window.localStorage.clear();
    clearUndoableAction();
    useTaskStore.setState(initialTaskState, true);
    useUiStore.setState(initialUiState, true);
});
afterEach(async () => {
    vi.useRealTimers();
    await new Promise((resolve) => setTimeout(resolve, 50));
});

describe('My order in Focus (#1590)', () => {
    const three = [task('a'), task('b'), task('c')];

    it('offers My order only while a saved filter is on', () => {
        seed(three, [filter('shop', 'focus')]);
        const { container } = renderView('agenda');
        expect(sortOptions()).not.toContain('My order');
        applyFilter('shop');
        expect(sortOptions().slice(0, 2)).toEqual(['Default', 'My order']);
        expect(reorderHandles(container)).toHaveLength(0);
        expect(settingsNow().savedFilters).toHaveLength(1);
    });

    it('starts with the order on the screen, keeps the filter on, and never stores the choice as a shared sort', async () => {
        seed([
            task('b', { startTime: '2026-11-08' }), task('a', { startTime: '2026-11-09' }), task('c', { startTime: '2026-11-07' }),
        ], [filter('shop', 'focus', { sortBy: 'start' })]);
        const { container } = renderView('agenda');
        applyFilter('shop');
        const before = rowIds(container);
        selectToolbarOption('Sort', 'My order');
        await waitFor(() => expect(orderOf('shop')).toEqual(before));
        expect(rowIds(container)).toEqual(before);
        expect(sortValue()).toContain('My order');
        expect(screen.getByRole('button', { name: 'Filter shop' })).toHaveAttribute('aria-pressed', 'true');
        expect(settingsNow().gtd?.focusSortBy).toBeUndefined();
        expect(settingsNow().savedFilters?.find(({ id }) => id === 'shop')?.sortBy).toBe('start');
        expect(reorderHandles(container)).toHaveLength(3);
    });

    it('includes the tasks of closed sections in the first order', async () => {
        seed([task('a'), task('b'), task('due', { dueDate: '2026-11-10' }), task('later', { startTime: '2026-11-13' })], [filter('shop', 'focus')]);
        renderView('agenda');
        applyFilter('shop');
        fireEvent.click(screen.getByRole('button', { name: /^Next Actions/ }));
        selectToolbarOption('Sort', 'My order');
        await waitFor(() => expect(orderOf('shop')).toEqual(['due', 'a', 'b']));
    });

    it('turns My order off for another sort and brings the same places back later', async () => {
        seed(three, [filter('shop', 'focus'), order('shop', ['c', 'a', 'b'])]);
        const { container } = renderView('agenda');
        applyFilter('shop');
        expect(rowIds(container)).toEqual(['c', 'a', 'b']);
        expect(sortValue()).toContain('My order');

        selectToolbarOption('Sort', 'Start date');
        await waitFor(() => expect(settingsNow().gtd?.focusSortBy).toBe('start'));
        expect(orderOf('shop')).toBeNull();
        await waitFor(() => expect(sortValue()).toContain('Start date'));
        expect(reorderHandles(container)).toHaveLength(0);

        applyFilter('shop');
        expect(sortValue()).toContain('Start date');
        selectToolbarOption('Sort', 'My order');
        await waitFor(() => expect(rowIds(container)).toEqual(['c', 'a', 'b']));
    });

    it('keeps the filter on when the new choice is the sort the filter already has', async () => {
        seed(three, [filter('shop', 'focus', { sortBy: 'start' }), order('shop', ['c', 'a', 'b'])]);
        const { container } = renderView('agenda');
        applyFilter('shop');
        selectToolbarOption('Sort', 'Start date');
        await waitFor(() => expect(orderOf('shop')).toBeNull());
        await waitFor(() => expect(sortValue()).toContain('Start date'));
        expect(rowIds(container)).not.toEqual(['c', 'a', 'b']);
        expect(screen.getByRole('button', { name: 'Filter shop' })).toHaveAttribute('aria-pressed', 'true');
        expect(settingsNow().gtd?.focusSortBy).toBeUndefined();
    });

    it('saves a drop for this filter only', async () => {
        const reorderFocusedTasks = vi.fn(async () => ({ success: true as const }));
        const tasks = [task('star1', { isFocusedToday: true, focusOrder: 0 }), task('star2', { isFocusedToday: true, focusOrder: 1 }), ...three];
        seed(tasks, [filter('shop', 'focus'), order('shop', ['star1', 'star2', 'a', 'b', 'c']), filter('other', 'focus'), order('other', ['b', 'a'])]);
        useTaskStore.setState({ reorderFocusedTasks });
        const { container } = renderView('agenda');
        applyFilter('shop');

        await dropOn('a', 'c');
        expect(orderOf('shop')).toEqual(['star1', 'star2', 'b', 'c', 'a']);
        await dropOn('star2', 'star1');
        expect(orderOf('shop')).toEqual(['star2', 'star1', 'b', 'c', 'a']);
        expect(rowIds(container)).toEqual(['star2', 'star1', 'b', 'c', 'a']);
        expect(orderOf('other')).toEqual(['b', 'a']);
        expect(reorderFocusedTasks).not.toHaveBeenCalled();
        expect(useTaskStore.getState()._allTasks).toEqual(tasks);
    });

    it('does nothing when a task is dropped on another section, another group or outside', async () => {
        const tasks = [
            task('due', { dueDate: '2026-11-10' }),
            task('a', { contexts: ['@shop', '@one'] }),
            task('b', { contexts: ['@shop', '@one'] }),
            task('c', { contexts: ['@shop', '@two'] }),
        ];
        seed(tasks, [filter('shop', 'focus', { groupBy: 'context' }), order('shop', ['due', 'a', 'b', 'c'])]);
        const { container } = renderView('agenda');
        applyFilter('shop');
        const before = rowIds(container);
        const settingsBefore = settingsNow();
        await dropOn('a', 'due');
        await dropOn('due', 'c');
        await dropOn('a', null);
        expect(settingsNow()).toBe(settingsBefore);
        expect(rowIds(container)).toEqual(before);
    });

    it('gives no handle to Upcoming rows, to rows that were just completed, or while selecting', async () => {
        seed([...three, task('later', { startTime: '2026-11-13' })], [filter('shop', 'focus'), order('shop', ['b', 'a', 'c'])]);
        const { container } = renderView('agenda');
        applyFilter('shop');
        const row = (id: string) => container.querySelector<HTMLElement>(`[data-task-id="${id}"]`)!;
        expect(reorderHandles(container)).toHaveLength(3);
        expect(reorderHandles(row('later'))).toHaveLength(0);

        await act(async () => { await useTaskStore.getState().updateTask('a', { status: 'done' }); });
        await waitFor(() => expect(row('a')).toHaveAttribute('data-recently-completed', 'true'));
        expect(reorderHandles(row('a'))).toHaveLength(0);
        expect(orderOf('shop')).toEqual(['b', 'a', 'c']);

        fireEvent.click(screen.getByRole('button', { name: 'Select' }));
        expect(reorderHandles(container)).toHaveLength(0);
    });

    it('moves the selected task with the keyboard, says the new place, and undoes the move', async () => {
        seed(three, [filter('shop', 'focus'), order('shop', ['a', 'b', 'c'])]);
        const { container } = renderView('agenda');
        applyFilter('shop');
        openTask(container, 'a');
        press('ArrowDown', { altKey: true });
        await waitFor(() => expect(orderOf('shop')).toEqual(['b', 'a', 'c']));
        await waitFor(() => expect(announcement()).toContain('Task a: position 2 of 3'));
        openTask(container, 'a');
        press('z', { ctrlKey: true });
        await waitFor(() => expect(orderOf('shop')).toEqual(['a', 'b', 'c']));
    });

    it('stops a keyboard move at the edge of the group', async () => {
        seed([
            task('a', { contexts: ['@shop'], energyLevel: 'high' }),
            task('b', { contexts: ['@shop'], energyLevel: 'high' }),
            task('c', { contexts: ['@shop'], energyLevel: 'low' }),
        ], [filter('shop', 'focus', { groupBy: 'energy' }), order('shop', ['a', 'b', 'c'])]);
        const { container } = renderView('agenda');
        applyFilter('shop');
        openTask(container, 'b');
        press('ArrowDown', { altKey: true });
        await new Promise((resolve) => setTimeout(resolve, 30));
        expect(orderOf('shop')).toEqual(['a', 'b', 'c']);
        press('ArrowUp', { altKey: true });
        await waitFor(() => expect(orderOf('shop')).toEqual(['b', 'a', 'c']));
        await waitFor(() => expect(announcement()).toContain('Task b: position 1 of 2'));
    });

    it('moves by keyboard in the matrix, where a drag still changes the quadrant', async () => {
        const urgent = { priority: 'urgent' as const };
        seed([task('a', urgent), task('b', urgent)], [filter('shop', 'focus'), order('shop', ['a', 'b'])], { gtd: { focusGroupBy: 'matrix' }, features: { matrix: true } });
        const { container } = renderView('agenda');
        applyFilter('shop');
        expect(reorderHandles(container)).toHaveLength(0);
        expect(screen.getAllByRole('button', { name: 'Move to another quadrant' })).toHaveLength(2);
        openTask(container, 'b');
        press('ArrowUp', { altKey: true });
        await waitFor(() => expect(orderOf('shop')).toEqual(['b', 'a']));
        await waitFor(() => expect(rowIds(container)).toEqual(['b', 'a']));
    });
});

describe('My order in Contexts (#1590)', () => {
    const three = [task('a'), task('b'), task('c')];

    it('offers My order for a saved filter, starts with the order on the screen, and leaves the shared list sort alone', async () => {
        seed(three, [filter('shop', 'contexts')], { taskSortBy: 'title' });
        const { container } = renderView('contexts');
        expect(sortOptions()).not.toContain('My order');
        applyFilter('shop');
        const before = rowIds(container);
        selectToolbarOption('Sort', 'My order');
        await waitFor(() => expect(orderOf('shop')).toEqual(before));
        expect(settingsNow().taskSortBy).toBe('title');
        expect(sortValue()).toContain('My order');
        expect(reorderHandles(container)).toHaveLength(3);
        applyFilter('shop');
        expect(sortValue()).toContain('Title');
        expect(reorderHandles(container)).toHaveLength(0);
    });

    it('drops, moves by keyboard and turns off', async () => {
        seed(three, [filter('shop', 'contexts'), order('shop', ['c', 'a', 'b'])]);
        const { container } = renderView('contexts');
        applyFilter('shop');
        expect(rowIds(container)).toEqual(['c', 'a', 'b']);
        await dropOn('b', 'c');
        expect(orderOf('shop')).toEqual(['b', 'c', 'a']);
        openTask(container, 'a');
        press('ArrowUp', { altKey: true });
        await waitFor(() => expect(orderOf('shop')).toEqual(['b', 'a', 'c']));
        await waitFor(() => expect(announcement()).toContain('Task a: position 2 of 3'));

        selectToolbarOption('Sort', 'Title');
        await waitFor(() => expect(settingsNow().taskSortBy).toBe('title'));
        expect(orderOf('shop')).toBeNull();
        expect(rowIds(container)).toEqual(['a', 'b', 'c']);
        selectToolbarOption('Sort', 'My order');
        await waitFor(() => expect(rowIds(container)).toEqual(['b', 'a', 'c']));
    });

    it('keeps a drop inside its group, also when a task is shown in two groups', async () => {
        window.localStorage.setItem('mindwtr:view:contexts:v1', JSON.stringify({ groupBy: 'context' }));
        seed([
            task('a', { contexts: ['@shop', '@town'] }), task('b', { contexts: ['@shop', '@town'] }), task('c'),
        ], [filter('shop', 'contexts'), order('shop', ['a', 'b', 'c'])]);
        renderView('contexts');
        applyFilter('shop');
        selectToolbarOption('Group', 'Context');
        expect(reorderHandles(document.body)).toHaveLength(5);
        const settingsBefore = settingsNow();
        await dropOn('context:@shop:c', 'context:@town:a');
        expect(settingsNow()).toBe(settingsBefore);
        await dropOn('context:@town:a', 'context:@town:b');
        expect(orderOf('shop')).toEqual(['b', 'a', 'c']);
    });

    describe('grouped by due date', () => {
        const timed = [
            task('nine', { dueDate: '2026-11-11T09:00' }), task('ten', { dueDate: '2026-11-11T10:00' }),
            task('day', { dueDate: '2026-11-11' }), task('later', { dueDate: '2026-11-12' }),
        ];
        const showDueDateGroups = (active: boolean) => {
            seed(timed, [filter('shop', 'contexts'), order('shop', ['nine', 'ten', 'day', 'later'], active)]);
            const { container } = renderView('contexts');
            applyFilter('shop');
            selectToolbarOption('Group', 'Due date');
            return container;
        };

        it('shows, stores and says the same place after a keyboard move', async () => {
            const container = showDueDateGroups(true);
            openTask(container, 'nine');
            press('ArrowDown', { altKey: true });
            await waitFor(() => expect(orderOf('shop')).toEqual(['ten', 'nine', 'day', 'later']));
            expect(rowIds(container)).toEqual(['ten', 'nine', 'day', 'later']);
            await waitFor(() => expect(announcement()).toBe('Task nine: position 2 of 3'));
        });

        it('shows a drop where it was made and refuses a drop on another day', async () => {
            const container = showDueDateGroups(true);
            await dropOn('dueDate:tomorrow:day', 'dueDate:tomorrow:nine');
            expect(orderOf('shop')).toEqual(['day', 'nine', 'ten', 'later']);
            expect(rowIds(container)).toEqual(['day', 'nine', 'ten', 'later']);
            const settingsBefore = settingsNow();
            await dropOn('dueDate:tomorrow:day', 'dueDate:2026-11-12:later');
            expect(settingsNow()).toBe(settingsBefore);
            expect(useTaskStore.getState()._allTasks.map(({ dueDate }) => dueDate)).toEqual(timed.map(({ dueDate }) => dueDate));
        });

        it('puts the times of a day first again when My order is off', () => {
            seed([timed[2], timed[1], timed[0]], [filter('shop', 'contexts')]);
            const { container } = renderView('contexts');
            applyFilter('shop');
            selectToolbarOption('Group', 'Due date');
            expect(rowIds(container)).toEqual(['nine', 'ten', 'day']);
        });
    });

    it('says that the list is sorted while My order is off', async () => {
        seed(three, [filter('shop', 'contexts'), order('shop', ['c', 'a', 'b'], false)]);
        const { container } = renderView('contexts');
        applyFilter('shop');
        const settingsBefore = settingsNow();
        openTask(container, 'a');
        press('ArrowDown', { altKey: true });
        await new Promise((resolve) => setTimeout(resolve, 30));
        expect(settingsNow()).toBe(settingsBefore);
        expect(useUiStore.getState().toasts.map(({ message }) => message)).toContain("This list is sorted, so tasks can't be moved here.");
    });
});
