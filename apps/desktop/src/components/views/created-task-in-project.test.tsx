import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useTaskStore, type Project, type Section, type Task } from '@mindwtr/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { KeybindingProvider } from '../../contexts/keybinding-context';
import { LanguageProvider } from '../../contexts/language-context';
import { openCreatedTaskForEditing } from '../../lib/created-task-follow';
import { useUiStore } from '../../store/ui-store';
import { ProjectsView } from './ProjectsView';

vi.mock('../../lib/report-error', () => ({ reportError: vi.fn() }));

const initialTaskState = useTaskStore.getState();
const initialUiState = useUiStore.getState();
const now = new Date().toISOString();
const area = (id: string, order: number) => ({ id, name: id, order, createdAt: now, updatedAt: now });
const project: Project = {
    id: 'trip', title: 'Trip', status: 'active', color: '#2563eb', order: 0, tagIds: [], areaId: 'work', createdAt: now, updatedAt: now,
};
const section: Section = { id: 'packing', projectId: project.id, title: 'Packing', order: 0, isCollapsed: true, createdAt: now, updatedAt: now };
const task = (id: string, title: string, overrides: Partial<Task> = {}): Task => ({
    id, title, status: 'next', projectId: project.id, tags: [], contexts: [], createdAt: now, updatedAt: now, ...overrides,
});
const created = task('created', 'Rent a car');

const renderProject = () => render(
    <LanguageProvider>
        <KeybindingProvider currentView="projects" onNavigate={() => {}}>
            <ProjectsView />
        </KeybindingProvider>
    </LanguageProvider>,
);

const createAndEdit = async (newTask: Task) => {
    await act(async () => {
        useTaskStore.setState((state) => ({ _allTasks: [...state._allTasks, newTask], lastDataChangeAt: state.lastDataChangeAt + 1 }));
        openCreatedTaskForEditing(newTask.id, newTask, (key) => key);
    });
};

describe('opening a new project task for editing', () => {
    beforeEach(() => {
        HTMLElement.prototype.scrollIntoView = vi.fn();
        useUiStore.setState(initialUiState, true);
        useUiStore.getState().setProjectView({ selectedProjectId: project.id });
        useTaskStore.setState({
            ...initialTaskState,
            _allTasks: [task('old', 'Book flights')],
            _allProjects: [project],
            _allSections: [section],
            _allAreas: [area('home', 0), area('work', 1)],
            settings: {},
            lastDataChangeAt: 1,
        }, true);
    });

    const expectEditor = async () => (
        expect(await screen.findByRole('combobox', { name: 'Title' })).toHaveValue('Rent a car')
    );

    it.each(['next', 'reference'] as const)('clears a project search that hides a new %s task', async (status) => {
        renderProject();
        const search = screen.getByRole('textbox', { name: /^search/i });
        fireEvent.change(search, { target: { value: 'flights' } });
        await createAndEdit({ ...created, status });
        await expectEditor();
        expect(search).toHaveValue('');
    });

    it('keeps a project search that shows it', async () => {
        renderProject();
        const search = screen.getByRole('textbox', { name: /^search/i });
        fireEvent.change(search, { target: { value: 'rent' } });
        await createAndEdit(created);
        await expectEditor();
        expect(search).toHaveValue('rent');
    });

    it('keeps a project search that is typed while the editor is open', async () => {
        renderProject();
        await createAndEdit(created);
        await expectEditor();
        const search = screen.getByRole('textbox', { name: /^search/i });
        await act(async () => { fireEvent.change(search, { target: { value: 'flights' } }); });
        expect(search).toHaveValue('flights');
    });

    it('unfolds the section that holds it', async () => {
        renderProject();
        await createAndEdit({ ...created, sectionId: section.id });
        await expectEditor();
        expect(useTaskStore.getState()._allSections).toEqual([section]);
    });

    it('switches to all areas when the area filter hides its project', async () => {
        useUiStore.getState().setProjectView({ selectedProjectId: null });
        useTaskStore.setState({ settings: { filters: { areaId: 'home' } } });
        renderProject();
        await createAndEdit(created);
        await expectEditor();
        expect(useUiStore.getState().projectView.selectedProjectId).toBe(project.id);
    });

    it('leads a finished task to the Done list, without an edit', async () => {
        const navigated: unknown[] = [];
        const onNavigate = (event: Event) => navigated.push((event as CustomEvent).detail.view);
        window.addEventListener('mindwtr:navigate', onNavigate);
        renderProject();
        await createAndEdit({ ...created, status: 'done' });
        window.removeEventListener('mindwtr:navigate', onNavigate);
        expect(navigated).toEqual(['done']);
        expect(useUiStore.getState().editingTaskId).toBeNull();
    });
});

describe('jumping to a task in a folded section', () => {
    const packed = task('packed', 'Pack the tent', { sectionId: section.id });
    const garden: Project = { ...project, id: 'garden', title: 'Garden', order: 1 };
    const updateSection = vi.fn(initialTaskState.updateSection);

    beforeEach(() => {
        HTMLElement.prototype.scrollIntoView = vi.fn();
        updateSection.mockClear();
        useUiStore.setState(initialUiState, true);
        useUiStore.getState().setProjectView({ selectedProjectId: project.id });
        useTaskStore.setState({
            ...initialTaskState,
            updateSection,
            _allTasks: [task('old', 'Book flights'), packed],
            _allProjects: [project, garden],
            _allSections: [section],
            _allAreas: [area('home', 0), area('work', 1)],
            settings: {},
            lastDataChangeAt: 1,
        }, true);
    });

    const jump = () => act(async () => useTaskStore.getState().setHighlightTask(packed.id));
    const header = () => screen.getByRole('button', { name: /^Packing/ });
    const row = () => document.querySelector(`[data-task-id="${packed.id}"]`);
    const expectNothingStored = () => {
        expect(updateSection).not.toHaveBeenCalled();
        expect(useTaskStore.getState()._allSections).toEqual([section]);
    };

    it.each(['active', 'archived'] as const)('opens the section of an %s project, scrolls to the task and stores nothing', async (status) => {
        useTaskStore.setState({
            _allProjects: [{ ...project, status }, garden],
            _allTasks: [status === 'archived' ? { ...packed, status } : packed],
        });
        renderProject();
        expect(row()).toBeNull();
        await jump();
        expect(header()).toHaveAttribute('aria-expanded', 'true');
        await waitFor(() => expect(vi.mocked(HTMLElement.prototype.scrollIntoView).mock.contexts).toContain(row()));
        expectNothingStored();
    });

    it('clears a project search that hides the task', async () => {
        renderProject();
        const search = screen.getByRole('textbox', { name: /^search/i });
        fireEvent.change(search, { target: { value: 'flights' } });
        await jump();
        expect(search).toHaveValue('');
        expect(row()).not.toBeNull();
    });

    it('lets the user close the section again at once, still without a write', async () => {
        renderProject();
        await jump();
        fireEvent.click(header());
        expect(header()).toHaveAttribute('aria-expanded', 'false');
        await act(async () => useTaskStore.setState((state) => ({ _allTasks: [...state._allTasks, created], lastDataChangeAt: 2 })));
        expect(header()).toHaveAttribute('aria-expanded', 'false');
        expectNothingStored();
        fireEvent.click(header());
        expect(updateSection).toHaveBeenCalledExactlyOnceWith(section.id, { isCollapsed: false });
    });

    it('closes the section when another device opened it meanwhile and the user closes it', async () => {
        renderProject();
        await jump();
        await act(async () => useTaskStore.setState({ _allSections: [{ ...section, isCollapsed: false }], lastDataChangeAt: 2 }));
        fireEvent.click(header());
        expect(updateSection).toHaveBeenCalledExactlyOnceWith(section.id, { isCollapsed: true });
    });

    it('shows the stored folded section again on the next visit', async () => {
        renderProject();
        await jump();
        await act(async () => useTaskStore.getState().setHighlightTask(null));
        await act(async () => useUiStore.getState().setProjectView({ selectedProjectId: garden.id }));
        await act(async () => useUiStore.getState().setProjectView({ selectedProjectId: project.id }));
        expect(header()).toHaveAttribute('aria-expanded', 'false');
    });

    it('opens the section when the jump also changes the project', async () => {
        useUiStore.getState().setProjectView({ selectedProjectId: garden.id });
        renderProject();
        await act(async () => {
            useUiStore.getState().setProjectView({ selectedProjectId: project.id });
            useTaskStore.getState().setHighlightTask(packed.id);
        });
        expect(header()).toHaveAttribute('aria-expanded', 'true');
        expect(row()).not.toBeNull();
    });
});
