import type { ReactNode } from 'react';
import { act, fireEvent, render, waitFor, within } from '@testing-library/react';
import { useTaskStore, type Project, type Task } from '@mindwtr/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LanguageProvider } from '../../contexts/language-context';
import { KeybindingProvider } from '../../contexts/keybinding-context';
import { useUiStore } from '../../store/ui-store';
import { ProjectNextActionPromptHost } from '../Task/ProjectNextActionPromptHost';
import { registerTaskEditExitRequest } from '../Task/task-edit-session';
import { AgendaView } from './AgendaView';
import { ListView } from './ListView';
import { ProjectsView } from './ProjectsView';

vi.mock('../../lib/report-error', () => ({ reportError: vi.fn() }));

const initialTaskState = useTaskStore.getState();
const initialUiState = useUiStore.getState();
const now = new Date().toISOString();

const project: Project = {
    id: 'project-trip',
    title: 'Trip',
    status: 'active',
    color: '#2563eb',
    order: 0,
    tagIds: [],
    createdAt: now,
    updatedAt: now,
};

const makeTask = (id: string, overrides: Partial<Task> = {}): Task => ({
    id,
    title: `Task ${id}`,
    status: 'next',
    tags: [],
    contexts: [],
    projectId: project.id,
    createdAt: now,
    updatedAt: now,
    ...overrides,
});

const app = (view: ReactNode, currentView: string) => (
    <LanguageProvider>
        <KeybindingProvider currentView={currentView} onNavigate={() => {}}>
            {view}
            <ProjectNextActionPromptHost />
        </KeybindingProvider>
    </LanguageProvider>
);

const completeRow = (container: HTMLElement, title: string) => {
    const row = within(container).getByText(title).closest('[data-task-id]') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Mark Done' }));
};

const findPrompt = (container: HTMLElement) =>
    within(container.ownerDocument.body).findByRole('dialog', { name: "What's the next action?" });

describe('project next-action prompt after completing the last next action', () => {
    beforeEach(() => {
        useTaskStore.setState(initialTaskState, true);
        useUiStore.setState(initialUiState, true);
        useTaskStore.setState({
            _allTasks: [
                makeTask('last-next', { title: 'Book flights' }),
                makeTask('later', { title: 'Pack bags', status: 'someday' }),
            ],
            _allProjects: [project],
            _allAreas: [],
            settings: {},
            lastDataChangeAt: 1,
        });
        useUiStore.setState((state) => ({
            ...state,
            projectView: { selectedProjectId: project.id },
            editingTaskId: null,
            expandedTaskIds: {},
        }));
    });

    it('opens from Next Actions while the completed row stays dimmed in the list', async () => {
        const view = render(app(<ListView title="Next" statusFilter="next" />, 'next'));
        completeRow(view.container, 'Book flights');
        await waitFor(() => expect(useTaskStore.getState()._tasksById.get('last-next')?.status).toBe('done'));
        expect(await findPrompt(view.container)).toBeInTheDocument();
        expect(view.container.querySelector('[data-task-id="last-next"]')).toHaveAttribute('data-recently-completed', 'true');
        expect(view.getByRole('button', { name: 'Complete project' })).toBeInTheDocument();
    });

    it('opens from the project view after a row is completed', async () => {
        const view = render(app(<ProjectsView />, 'projects'));
        completeRow(view.container, 'Book flights');
        await waitFor(() => expect(useTaskStore.getState()._tasksById.get('last-next')?.status).toBe('done'));
        expect(await findPrompt(view.container)).toBeInTheDocument();
    });

    it('opens from Focus after a row is completed', async () => {
        useTaskStore.setState({
            _allTasks: [
                makeTask('last-next', { title: 'Book flights', isFocusedToday: true }),
                makeTask('later', { title: 'Pack bags', status: 'someday' }),
            ],
        });
        const view = render(app(<AgendaView />, 'agenda'));
        completeRow(view.container, 'Book flights');
        expect(await findPrompt(view.container)).toBeInTheDocument();
    });

    it('opens after the x shortcut completes the selected row', async () => {
        const view = render(app(<ListView title="Next" statusFilter="next" />, 'next'));
        fireEvent.keyDown(window, { key: 'x' });
        await waitFor(() => expect(useTaskStore.getState()._tasksById.get('last-next')?.status).toBe('done'));
        expect(await findPrompt(view.container)).toBeInTheDocument();
    });

    it('opens after the editor saves the Done status', async () => {
        const view = render(app(<ListView title="Next" statusFilter="next" />, 'next'));
        const row = within(view.container).getByText('Book flights').closest('[data-task-id]') as HTMLElement;
        fireEvent.doubleClick(row);
        fireEvent.click(await view.findByRole('button', { name: /^Status/ }));
        const statusGroup = await view.findByRole('group', { name: 'Task status' });
        fireEvent.click(within(statusGroup).getByRole('button', { name: 'Done' }));
        fireEvent.click(view.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(useTaskStore.getState()._tasksById.get('last-next')?.status).toBe('done'));
        expect(await findPrompt(view.container)).toBeInTheDocument();
    });

    it('closes when the completion is undone', async () => {
        const view = render(app(<ListView title="Next" statusFilter="next" />, 'next'));
        completeRow(view.container, 'Book flights');
        await findPrompt(view.container);
        const toasts = useUiStore.getState().toasts;
        const undo = toasts[toasts.length - 1]?.action;
        expect(undo?.label).toBe('Undo');
        act(() => undo?.onClick());
        await waitFor(() => expect(useTaskStore.getState()._tasksById.get('last-next')?.status).toBe('next'));
        await waitFor(() => expect(view.queryByRole('dialog', { name: "What's the next action?" })).not.toBeInTheDocument());
        expect(useUiStore.getState().projectNextActionPrompt).toBeNull();
    });

    it('completes the project from the prompt', async () => {
        const view = render(app(<ListView title="Next" statusFilter="next" />, 'next'));
        completeRow(view.container, 'Book flights');
        await findPrompt(view.container);
        fireEvent.click(view.getByRole('button', { name: 'Complete project' }));
        await waitFor(() => expect(useTaskStore.getState()._projectsById.get(project.id)?.status).toBe('archived'));
        await waitFor(() => expect(view.queryByRole('dialog', { name: "What's the next action?" })).not.toBeInTheDocument());
    });

    it('promotes a chosen task to next and closes', async () => {
        const view = render(app(<ListView title="Next" statusFilter="next" />, 'next'));
        completeRow(view.container, 'Book flights');
        const prompt = await findPrompt(view.container);
        fireEvent.click(within(prompt).getByRole('button', { name: /Pack bags/ }));
        await waitFor(() => expect(useTaskStore.getState()._tasksById.get('later')?.status).toBe('next'));
        await waitFor(() => expect(view.queryByRole('dialog', { name: "What's the next action?" })).not.toBeInTheDocument());
    });

    it('Save & edit asks the open editor to finish before it opens the new next action', async () => {
        const view = render(app(<ListView title="Next" statusFilter="next" />, 'next'));
        completeRow(view.container, 'Book flights');
        const prompt = await findPrompt(view.container);
        const pendingExits: (() => void)[] = [];
        const release = registerTaskEditExitRequest((action) => { pendingExits.push(action); });
        act(() => useUiStore.setState({ editingTaskId: 'open-elsewhere' }));
        fireEvent.change(within(prompt).getByPlaceholderText('New next action...'), { target: { value: 'Rent a car' } });
        fireEvent.click(within(prompt).getByRole('button', { name: 'Save & edit' }));

        await waitFor(() => expect(pendingExits).toHaveLength(1));
        expect(useUiStore.getState().editingTaskId).toBe('open-elsewhere');
        release();
        act(() => pendingExits[0]());
        const created = useTaskStore.getState()._allTasks.find((task) => task.title === 'Rent a car');
        expect(useUiStore.getState().editingTaskId).toBe(created?.id);
    });

    it('adds a new next action in the project and closes', async () => {
        const view = render(app(<ListView title="Next" statusFilter="next" />, 'next'));
        completeRow(view.container, 'Book flights');
        const prompt = await findPrompt(view.container);
        fireEvent.change(within(prompt).getByPlaceholderText('New next action...'), { target: { value: 'Rent a car' } });
        fireEvent.click(within(prompt).getByRole('button', { name: 'Add next action' }));
        await waitFor(() => expect(useTaskStore.getState()._allTasks.find((task) => task.title === 'Rent a car'))
            .toMatchObject({ status: 'next', projectId: project.id }));
        await waitFor(() => expect(view.queryByRole('dialog', { name: "What's the next action?" })).not.toBeInTheDocument());
    });
});
