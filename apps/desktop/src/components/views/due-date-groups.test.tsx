import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { useTaskStore, type Task, type TaskStatus } from '@mindwtr/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { KeybindingProvider } from '../../contexts/keybinding-context';
import { LanguageProvider } from '../../contexts/language-context';
import { CONTEXTS_VIEW_STATE_STORAGE_KEY } from '../../lib/contexts-view-state';
import { useUiStore } from '../../store/ui-store';
import { selectToolbarOption } from '../../test/toolbar-select';
import { ContextsView } from './ContextsView';
import { ListView } from './ListView';
import { ReviewView } from './ReviewView';
import { SearchView } from './SearchView';

const initialTaskState = useTaskStore.getState();
const initialUiState = useUiStore.getState();
const evening = new Date(2026, 11, 29, 23, 58);

const makeTask = (id: string, dueDate?: string, overrides: Partial<Task> = {}): Task => ({
    id, title: `Launch ${id}`, status: 'next', tags: [], contexts: ['@desk'], dueDate,
    createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', ...overrides,
});
const tasks = [
    makeTask('undated'),
    makeTask('tomorrow', '2026-12-30'),
    makeTask('today-late', '2026-12-29T23:30'),
    makeTask('late', '2026-12-20'),
    makeTask('today-early', '2026-12-29T08:00'),
];

const renderScreen = (screen: ReactNode) => render(
    <LanguageProvider><KeybindingProvider currentView="inbox" onNavigate={() => {}}>{screen}</KeybindingProvider></LanguageProvider>,
);
const headings = (container: HTMLElement) => Array.from(container.querySelectorAll<HTMLElement>('button, div'))
    .filter((element) => element.childElementCount === 2)
    .map((element) => element.textContent)
    .filter((text) => /^(Overdue|Today|Tomorrow|Earlier|No due date)\d+$/.test(text ?? ''));
const rowIds = (container: HTMLElement) => Array.from(container.querySelectorAll<HTMLElement>('[data-task-id]')).map((row) => row.dataset.taskId);
const focusedRow = () => document.activeElement?.closest<HTMLElement>('[data-task-id]')?.dataset.taskId;
const savedSearch = () => useTaskStore.getState().settings.savedSearches![0];

const setLibrary = (library: Task[]) => useTaskStore.setState({
    tasks: library, _allTasks: library, projects: [], _allProjects: [], areas: [], _allAreas: [], lastDataChangeAt: 1,
    settings: { deviceId: 'device-local', savedSearches: [{ id: 'saved-1', name: 'Launch', query: 'Launch', groupBy: 'dueDate' }] },
});

beforeEach(() => {
    vi.useFakeTimers({ now: evening, toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'], shouldAdvanceTime: true });
    window.localStorage.clear();
    useTaskStore.setState(initialTaskState, true);
    useUiStore.setState(initialUiState, true);
    setLibrary(tasks);
});
afterEach(() => { vi.useRealTimers(); });

describe('saved search grouped by due date (#1621)', () => {
    it('is chosen in the Group menu and kept on the saved search only', async () => {
        setLibrary(tasks);
        useTaskStore.setState((state) => ({ settings: { ...state.settings, savedSearches: [{ id: 'saved-1', name: 'Launch', query: 'Launch' }] } }));
        const view = renderScreen(<SearchView savedSearchId="saved-1" />);
        expect(headings(view.container)).toEqual([]);

        selectToolbarOption('Group', 'Due date');
        await waitFor(() => expect(savedSearch()).toEqual({ id: 'saved-1', name: 'Launch', query: 'Launch', groupBy: 'dueDate' }));
        expect(headings(view.container)).toEqual(['Overdue1', 'Today2', 'Tomorrow1', 'No due date1']);
        expect(rowIds(view.container)).toEqual(['late', 'today-early', 'today-late', 'tomorrow', 'undated']);

        selectToolbarOption('Group', 'No grouping');
        await waitFor(() => expect(savedSearch()).toEqual({ id: 'saved-1', name: 'Launch', query: 'Launch' }));
        expect(headings(view.container)).toEqual([]);
    });

    it('moves by keyboard in the order on screen, over headings and past a folded group', () => {
        const view = renderScreen(<SearchView savedSearchId="saved-1" />);
        const press = (key: string) => {
            fireEvent.keyDown(document.activeElement ?? window, { key, code: `Key${key.toUpperCase()}` });
            return focusedRow();
        };
        view.container.querySelector<HTMLElement>('[data-task-id="late"] [data-task-view-toggle]')!.focus();
        expect([press('j'), press('j'), press('j'), press('j')]).toEqual(['today-early', 'today-late', 'tomorrow', 'undated']);
        expect([press('k'), press('k')]).toEqual(['tomorrow', 'today-late']);

        fireEvent.click(view.getByRole('button', { name: /^Tomorrow/ }));
        view.container.querySelector<HTMLElement>('[data-task-id="today-late"] [data-task-view-toggle]')!.focus();
        expect(press('j')).toBe('undated');
    });

    it('leaves a folded group out of Select All and its count', () => {
        const view = renderScreen(<SearchView savedSearchId="saved-1" />);
        fireEvent.click(view.getByRole('button', { name: /^Today/ }));
        expect(rowIds(view.container)).toEqual(['late', 'tomorrow', 'undated']);
        fireEvent.click(view.getByRole('button', { name: 'Select' }));
        fireEvent.click(view.getByRole('button', { name: 'Select All' }));
        expect(view.getByText('3 selected - 3 tasks')).toBeInTheDocument();
    });

    it('renders only part of a long grouped search', () => {
        setLibrary(Array.from({ length: 200 }, (_, index) => makeTask(`bulk-${index}`, index % 2 ? '2026-12-29' : '2026-12-30')));
        const view = renderScreen(<SearchView savedSearchId="saved-1" />);
        expect(view.getByTestId('virtualized-task-list')).toHaveAttribute('data-grouped', 'true');
        expect(rowIds(view.container).length).toBeLessThan(100);
    });
});

const list = (status: TaskStatus) => <ListView title={status} statusFilter={status} />;
const groupList = (key: 'nextGroupBy' | 'waitingGroupBy' | 'referenceGroupBy') => useUiStore.setState((state) => ({ listOptions: { ...state.listOptions, [key]: 'dueDate' } }));

describe('due date groups follow the day', () => {
    const screens: Array<[string, () => ReactNode]> = [
        ['saved search', () => <SearchView savedSearchId="saved-1" />],
        ['Waiting', () => {
            setLibrary(tasks.map((task) => ({ ...task, status: 'waiting' })));
            groupList('waitingGroupBy');
            return list('waiting');
        }],
        ['Contexts', () => {
            window.localStorage.setItem(CONTEXTS_VIEW_STATE_STORAGE_KEY, JSON.stringify({ groupBy: 'dueDate' }));
            return <ContextsView />;
        }],
        ['Review', () => {
            window.localStorage.setItem('mindwtr:view:review:v1', JSON.stringify({ groupBy: 'dueDate' }));
            return <ReviewView />;
        }],
    ];
    it.each(screens)('%s: Tomorrow becomes Today at midnight while the list is open', async (name, screen) => {
        const view = renderScreen(screen());
        if (name === 'Review') fireEvent.click(view.getByRole('button', { name: /^All/ }));
        expect(headings(view.container)).toEqual(['Overdue1', 'Today2', 'Tomorrow1', 'No due date1']);
        await act(async () => { await vi.advanceTimersByTimeAsync(3 * 60_000); });
        expect(headings(view.container)).toEqual(['Overdue3', 'Today1', 'No due date1']);
    });
});

describe('due date groups in other lists', () => {
    it('Reference shows a past date as Earlier, never as Overdue', () => {
        setLibrary([makeTask('minutes', '2026-12-01', { status: 'reference' }), makeTask('agenda', '2026-12-30', { status: 'reference' })]);
        groupList('referenceGroupBy');
        expect(headings(renderScreen(list('reference')).container)).toEqual(['Tomorrow1', 'Earlier1']);
    });

    it('a task completed in this visit stays under Overdue', async () => {
        groupList('nextGroupBy');
        const view = renderScreen(list('next'));
        fireEvent.click(view.container.querySelector('[data-task-id="late"] [data-task-complete]')!);
        await waitFor(() => expect(view.container.querySelector<HTMLElement>('[data-task-id="late"]')?.dataset.recentlyCompleted).toBe('true'));
        expect(headings(view.container)).toEqual(['Overdue1', 'Today2', 'Tomorrow1', 'No due date1']);
    });
});
