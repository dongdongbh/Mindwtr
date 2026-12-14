import { act, fireEvent, render, waitFor } from '@testing-library/react';
import type { Task } from '@mindwtr/core';
import { useTaskStore } from '@mindwtr/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { LanguageProvider } from '../../contexts/language-context';
import { KeybindingProvider } from '../../contexts/keybinding-context';
import { useUiStore } from '../../store/ui-store';
import { ListView } from './ListView';

const initialTaskState = useTaskStore.getState();
const initialUiState = useUiStore.getState();
const now = new Date().toISOString();

const makeTask = (id: string, overrides: Partial<Task> = {}): Task => ({
    id,
    title: `Task ${id}`,
    status: 'next',
    tags: [],
    contexts: [],
    createdAt: now,
    updatedAt: now,
    ...overrides,
});

const listView = (statusFilter: 'next' | 'inbox') => (
    <LanguageProvider>
        <KeybindingProvider currentView={statusFilter} onNavigate={() => {}}>
            <ListView title={statusFilter} statusFilter={statusFilter} />
        </KeybindingProvider>
    </LanguageProvider>
);

const rowIds = (container: HTMLElement) => Array.from(container.querySelectorAll<HTMLElement>('[data-task-id]'))
    .map((row) => row.dataset.taskId);
const row = (container: HTMLElement, id: string) => container.querySelector<HTMLElement>(`[data-task-id="${id}"]`);
const liveTask = (id: string) => useTaskStore.getState()._tasksById.get(id);

describe('ListView keeps tasks completed in this visit (#1302)', () => {
    beforeEach(() => {
        useTaskStore.setState(initialTaskState, true);
        useUiStore.setState(initialUiState, true);
        useTaskStore.setState({
            _allTasks: [makeTask('a'), makeTask('b', { isFocusedToday: true }), makeTask('c')],
            _allProjects: [],
            _allAreas: [],
            settings: { deviceId: 'device-local' },
            lastDataChangeAt: 1,
        });
    });

    it('keeps a completed row in place, checked and dimmed, until the view is left', async () => {
        const view = render(listView('next'));
        const bRow = row(view.container, 'b')!;
        fireEvent.click(bRow.querySelector('[data-task-complete]')!);

        await waitFor(() => expect(liveTask('b')?.status).toBe('done'));
        await waitFor(() => expect(row(view.container, 'b')?.dataset.recentlyCompleted).toBe('true'));
        expect(rowIds(view.container)).toEqual(['a', 'b', 'c']);
        const restore = row(view.container, 'b')!.querySelector('[data-task-restore-completed]')!;
        expect(restore.getAttribute('role')).toBe('checkbox');
        expect(restore.getAttribute('aria-checked')).toBe('true');
        expect(row(view.container, 'b')!.className).toContain('opacity-60');
        expect(row(view.container, 'a')?.dataset.recentlyCompleted).toBeUndefined();

        view.unmount();
        const back = render(listView('next'));
        expect(rowIds(back.container)).toEqual(['a', 'c']);
    });

    it('drops kept rows when the same list switches to another view', async () => {
        const view = render(listView('next'));
        fireEvent.click(row(view.container, 'b')!.querySelector('[data-task-complete]')!);
        await waitFor(() => expect(row(view.container, 'b')?.dataset.recentlyCompleted).toBe('true'));

        view.rerender(listView('inbox'));
        view.rerender(listView('next'));
        await waitFor(() => expect(rowIds(view.container)).toEqual(['a', 'c']));
    });

    it('unchecking a kept row restores its previous status and focus', async () => {
        const view = render(listView('next'));
        fireEvent.click(row(view.container, 'b')!.querySelector('[data-task-complete]')!);
        await waitFor(() => expect(row(view.container, 'b')?.dataset.recentlyCompleted).toBe('true'));

        fireEvent.click(row(view.container, 'b')!.querySelector('[data-task-restore-completed]')!);
        await waitFor(() => expect(liveTask('b')?.status).toBe('next'));
        expect(liveTask('b')?.isFocusedToday).toBe(true);
        await waitFor(() => expect(row(view.container, 'b')?.dataset.recentlyCompleted).toBeUndefined());
        expect(rowIds(view.container)).toEqual(['a', 'b', 'c']);
    });

    it('keeps rows completed in bulk', async () => {
        const view = render(listView('next'));
        await act(async () => {
            await useTaskStore.getState().batchMoveTasks(['a', 'c'], 'done');
        });
        await waitFor(() => expect(row(view.container, 'c')?.dataset.recentlyCompleted).toBe('true'));
        expect(row(view.container, 'a')?.dataset.recentlyCompleted).toBe('true');
        expect(rowIds(view.container)).toEqual(['a', 'b', 'c']);
    });

    it('lets a task completed on another device leave the list', async () => {
        const view = render(listView('next'));
        act(() => {
            const tasks = useTaskStore.getState()._allTasks.map((task) => (
                task.id === 'b' ? { ...task, status: 'done' as const, completedAt: now, revBy: 'device-remote' } : task
            ));
            useTaskStore.setState({ _allTasks: tasks, lastDataChangeAt: 2 });
        });
        await waitFor(() => expect(rowIds(view.container)).toEqual(['a', 'c']));
    });

    it('moves the selection past rows that are already kept', async () => {
        const view = render(listView('next'));
        fireEvent.click(row(view.container, 'b')!.querySelector('[data-task-complete]')!);
        await waitFor(() => expect(row(view.container, 'b')?.dataset.recentlyCompleted).toBe('true'));
        fireEvent.keyDown(window, { key: 'k' });

        fireEvent.keyDown(window, { key: 'x' });
        await waitFor(() => expect(row(view.container, 'a')?.dataset.recentlyCompleted).toBe('true'));
        fireEvent.keyDown(window, { key: 'x' });
        await waitFor(() => expect(liveTask('c')?.status).toBe('done'));
        expect(liveTask('b')?.status).toBe('done');
        expect(liveTask('a')?.status).toBe('done');
    });

    it('hides the selection box on kept rows in selection mode', async () => {
        const view = render(listView('next'));
        fireEvent.click(row(view.container, 'b')!.querySelector('[data-task-complete]')!);
        await waitFor(() => expect(row(view.container, 'b')?.dataset.recentlyCompleted).toBe('true'));
        fireEvent.click(view.getByRole('button', { name: 'Select' }));
        await waitFor(() => expect(row(view.container, 'a')?.querySelector('[data-task-selection-checkbox]')).not.toBeNull());
        expect(row(view.container, 'b')?.querySelector('[data-task-selection-checkbox]')).toBeNull();
    });

    it('completes down the list with repeated x presses', async () => {
        const view = render(listView('next'));
        fireEvent.keyDown(window, { key: 'x' });
        await waitFor(() => expect(liveTask('a')?.status).toBe('done'));
        await waitFor(() => expect(row(view.container, 'a')?.dataset.recentlyCompleted).toBe('true'));
        fireEvent.keyDown(window, { key: 'x' });
        await waitFor(() => expect(liveTask('b')?.status).toBe('done'));
        expect(liveTask('a')?.status).toBe('done');
        await waitFor(() => expect(row(view.container, 'b')?.dataset.recentlyCompleted).toBe('true'));
        expect(rowIds(view.container)).toEqual(['a', 'b', 'c']);
    });
});
