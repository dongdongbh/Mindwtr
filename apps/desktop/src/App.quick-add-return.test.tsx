import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useTaskStore, type Project, type Task } from '@mindwtr/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { LanguageProvider } from './contexts/language-context';
import { dispatchNavigateEvent } from './lib/navigation-events';
import { useUiStore } from './store/ui-store';

const timestamp = '2026-11-25T17:00:00Z';
const project = (id: string, title: string): Project => ({
    id, title, status: 'active', color: '#6644aa', order: 0, tagIds: [], createdAt: timestamp, updatedAt: timestamp,
});
const projects = [project('alpha', 'Alpha Project'), project('bravo', 'Bravo Project')];
const initialTaskState = useTaskStore.getState();
const setTasks = (tasks: Task[]) => useTaskStore.setState((state) => ({
    tasks,
    _allTasks: tasks,
    _tasksById: new Map(tasks.map((task) => [task.id, task])),
    lastDataChangeAt: state.lastDataChangeAt + 1,
}));
const currentView = () => new URLSearchParams(location.search).get('view');
const toasts = () => useUiStore.getState().toasts.map((toast) => toast.message);
const settle = (ms = 80) => act(() => new Promise((resolve) => window.setTimeout(resolve, ms)));

const openIn = (view: string) => {
    window.history.replaceState(null, '', `?view=${view}`);
    render(<LanguageProvider><App /></LanguageProvider>);
};

const saveAndEdit = async (title: string, initialProps?: Partial<Task>) => {
    act(() => { window.dispatchEvent(new CustomEvent('mindwtr:quick-add', { detail: { initialValue: title, initialProps } })); });
    fireEvent.click(await screen.findByRole('button', { name: 'Save & edit' }));
    await waitFor(() => expect(useUiStore.getState().editingTaskId).toBe('created'));
    expect(await screen.findByRole('combobox', { name: 'Title' }, { timeout: 5000 })).toHaveValue('Buy milk');
};

const closeEditor = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(useUiStore.getState().editingTaskId).toBeNull());
    await settle();
};

describe('Save & edit in Quick Add comes back to where the person was (#1738)', () => {
    beforeEach(() => {
        HTMLElement.prototype.scrollIntoView = vi.fn();
        window.localStorage.clear();
        const addTask = vi.fn(async (title: string, props?: Partial<Task>) => {
            setTasks([{ id: 'created', title, status: 'inbox', tags: [], contexts: [], createdAt: timestamp, updatedAt: timestamp, ...props }]);
            return { success: true, id: 'created' };
        });
        useTaskStore.setState({
            ...initialTaskState, addTask, projects, _allProjects: projects,
            _projectsById: new Map(projects.map((item) => [item.id, item])),
            settings: {}, highlightTaskId: null, isLoading: false, error: null,
        }, true);
        setTasks([]);
        useUiStore.setState({ projectView: { selectedProjectId: null }, editingTaskId: null, toasts: [] });
    });

    it('returns to Focus and offers the list that holds the task', async () => {
        openIn('agenda');
        await saveAndEdit('Buy milk');
        expect(currentView()).toBe('inbox');
        await closeEditor();
        expect(currentView()).toBe('agenda');
        expect(toasts()).toEqual(['Saved to Inbox']);

        act(() => useUiStore.getState().toasts[0]!.action!.onClick());
        expect(useUiStore.getState().toasts[0]!.action!.label).toBe('Open');
        expect(currentView()).toBe('inbox');
        expect(useTaskStore.getState().highlightTaskId).toBe('created');
    });

    it('returns to the project that was open and names the project of the task', async () => {
        useUiStore.setState({ projectView: { selectedProjectId: 'bravo' } });
        openIn('projects');
        await saveAndEdit('Buy milk', { projectId: 'alpha', status: 'next' });
        expect(useUiStore.getState().projectView.selectedProjectId).toBe('alpha');
        await closeEditor();
        expect(currentView()).toBe('projects');
        expect(useUiStore.getState().projectView.selectedProjectId).toBe('bravo');
        expect(toasts()).toEqual(['Saved to Alpha Project']);
    });

    it('changes nothing when Quick Add was opened in the list of the task', async () => {
        openIn('inbox');
        await saveAndEdit('Buy milk');
        await closeEditor();
        expect(currentView()).toBe('inbox');
        expect(toasts()).toEqual([]);
    });

    it('stays in the first list when the edit moved the task to another one', async () => {
        openIn('inbox');
        await saveAndEdit('Buy milk');
        act(() => setTasks([{ ...useTaskStore.getState()._allTasks[0]!, status: 'waiting' }]));
        act(() => useUiStore.getState().setEditingTaskId(null));
        await settle();
        expect(currentView()).toBe('inbox');
        expect(toasts()).toEqual(['Saved to Waiting For']);
    });

    it('stays where the person went while the editor was open', async () => {
        openIn('agenda');
        await saveAndEdit('Buy milk');
        act(() => dispatchNavigateEvent('calendar'));
        await settle();
        expect(useUiStore.getState().editingTaskId).toBeNull();
        expect(currentView()).toBe('calendar');
        expect(toasts()).toEqual([]);
    });

    it('returns without a message when the task was deleted meanwhile', async () => {
        openIn('agenda');
        await saveAndEdit('Buy milk');
        act(() => setTasks([{ ...useTaskStore.getState()._allTasks[0]!, deletedAt: timestamp }]));
        act(() => useUiStore.getState().setEditingTaskId(null));
        await settle();
        expect(currentView()).toBe('agenda');
        expect(toasts()).toEqual([]);
    });

    it('opens the editor in the new list when a row for the task shows first where the person was', async () => {
        openIn('contexts');
        await settle();
        const { addTask } = useTaskStore.getState();
        useTaskStore.setState({ addTask: async (...task) => {
            const result = await addTask(...task);
            await waitFor(() => expect(document.querySelector('[data-task-id="created"]')).not.toBeNull());
            return result;
        } });
        await saveAndEdit('Buy milk', { contexts: ['@home'] });
        expect(currentView()).toBe('inbox');
        expect(screen.getByRole('main')).toHaveAttribute('data-content-view', 'inbox');
        await closeEditor();
        expect(currentView()).toBe('contexts');
    });

    it('shows a list with its own scroll area again at its scroll place', async () => {
        openIn('waiting');
        const list = () => document.querySelector<HTMLElement>('[data-view-scroll]')!;
        await waitFor(() => expect(list()).not.toBeNull());
        Object.defineProperty(list(), 'scrollTop', { value: 240, writable: true });
        await saveAndEdit('Buy milk');
        await closeEditor();
        await waitFor(() => expect(screen.getByRole('main')).toHaveAttribute('data-content-view', 'waiting'));
        await waitFor(() => expect(list().scrollTop).toBe(240));
    });

    it('shows Focus again at its scroll place', async () => {
        openIn('agenda');
        await settle();
        const main = screen.getByRole('main');
        Object.defineProperty(main, 'scrollTop', { value: 240, writable: true });
        await saveAndEdit('Buy milk');
        main.scrollTop = 0;
        await closeEditor();
        await waitFor(() => expect(main).toHaveAttribute('data-content-view', 'agenda'));
await waitFor(() => expect(main.scrollTop).toBe(240));
    });
});
