import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { archiveSectionForProjectArchive, useTaskStore, type Project, type Section, type Task } from '@mindwtr/core';

import { useUiStore } from '../../../store/ui-store';
import { DndContext } from '@dnd-kit/core';
import { LanguageProvider } from '../../../contexts/language-context';
import { KeybindingProvider } from '../../../contexts/keybinding-context';
import { openToolbarSelect, selectToolbarOption } from '../../../test/toolbar-select';
import { expectScrolledEndGap } from '../../../test/list-end-gap';
import { holdSyncSave } from '../../../test/hold-sync-save';
import { ProjectWorkspace } from './ProjectWorkspace';

vi.mock('../../TaskItem', () => ({
    TaskItem: ({
        task,
        selectionMode,
        isMultiSelected,
        onToggleSelect,
        interactionDisabled,
    }: {
        task: Task;
        selectionMode?: boolean;
        isMultiSelected?: boolean;
        onToggleSelect?: (options?: { range?: boolean }) => void;
        interactionDisabled?: boolean;
    }) => (
        <div data-task-id={task.id} data-interaction-disabled={interactionDisabled ? 'true' : 'false'}>
            {selectionMode && (
                <input
                    type="checkbox"
                    aria-label="Select task"
                    checked={Boolean(isMultiSelected)}
                    onClick={(event) => onToggleSelect?.({ range: event.shiftKey })}
                    onChange={() => undefined}
                />
            )}
            <span>{task.title}</span>
        </div>
    ),
}));

vi.mock('./SortableRows', () => ({
    SortableProjectTaskRow: ({ task }: { task: Task }) => (
        <div data-sortable-task-id={task.id} data-task-id={task.id}>
            <span>{task.title}</span>
        </div>
    ),
    DraggableProjectTaskRow: ({ task }: { task: Task }) => (
        <div data-draggable-task-id={task.id} data-task-id={task.id}>
            <span>{task.title}</span>
        </div>
    ),
}));

vi.mock('../../PromptModal', () => ({
    PromptModal: () => null,
}));

vi.mock('../../TokenPickerModal', () => ({
    TokenPickerModal: () => null,
}));

vi.mock('./ProjectDetailsHeader', () => ({
    ProjectDetailsHeader: ({
        primaryAction,
        detailsExpanded,
        editTitle,
        onCommitTitle,
        onDelete,
        onEditTitleChange,
        onToggleDetails,
        readOnly,
    }: {
        primaryAction?: ReactNode;
        detailsExpanded: boolean;
        editTitle: string;
        onCommitTitle: () => void;
        onDelete: () => void;
        onEditTitleChange: (value: string) => void;
        onToggleDetails: () => void;
        readOnly?: boolean;
    }) => (
        <header>
            {primaryAction}
            <button type="button" onClick={onToggleDetails}>Details</button>
            <input
                aria-label="Project title"
                data-testid="project-title-input"
                readOnly={readOnly}
                value={editTitle}
                onChange={(event) => onEditTitleChange(event.target.value)}
                onBlur={onCommitTitle}
            />
            <button type="button" disabled={readOnly} onClick={onDelete}>Delete project</button>
            <span data-testid="details-expanded">{String(detailsExpanded)}</span>
        </header>
    ),
}));

vi.mock('./ProjectDetailsFields', () => ({
    ProjectDetailsFields: ({ onFlowModeChange, onStartDateChange, onTagDraftChange, onCommitTags, readOnly }: {
        onFlowModeChange: (mode: string) => void;
        onStartDateChange: (value: string) => void;
        onTagDraftChange: (value: string) => void;
        onCommitTags: () => void;
        readOnly?: boolean;
    }) => (
        <>
            <button type="button" data-testid="project-tags-type" onClick={() => onTagDraftChange('#a, #mine')}>
                Type tags
            </button>
            <button type="button" data-testid="project-tags-commit" onClick={onCommitTags}>
                Commit tags
            </button>
            <button
                type="button"
                data-testid="project-type-toggle"
                disabled={readOnly}
                onClick={() => onFlowModeChange('sequential')}
            >
                Project type
            </button>
            <button
                type="button"
                data-testid="project-start-date-set"
                disabled={readOnly}
                onClick={() => onStartDateChange('2026-10-05')}
            >
                Set start date
            </button>
            <button
                type="button"
                data-testid="project-start-date-clear"
                disabled={readOnly}
                onClick={() => onStartDateChange('')}
            >
                Clear start date
            </button>
        </>
    ),
}));

vi.mock('./ProjectNotesSection', () => ({
    ProjectNotesSection: ({ onUpdateNotes, readOnly }: { onUpdateNotes: (value: string) => void; readOnly?: boolean }) => (
        <textarea
            aria-label="Project notes"
            data-testid="project-notes-input"
            readOnly={readOnly}
            onBlur={(event) => onUpdateNotes(event.currentTarget.value)}
        />
    ),
}));


const storeHolder = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('./useProjectWorkspaceStore', () => ({
    useProjectWorkspaceStore: () => storeHolder.current,
}));

const translations: Record<string, string> = {
    'bulk.addContext': 'Add context',
    'bulk.addTag': 'Add tag',
    'bulk.delete': 'Delete',
    'bulk.exitSelect': 'Exit Select',
    'bulk.moveTo': 'Move to',
    'bulk.organizeStatus': 'Status',
    'task.destination': 'Destination',
    'common.none': 'None',
    'bulk.organize': 'Bulk organize',
    'bulk.removeContext': 'Remove context',
    'bulk.removeTag': 'Remove tag',
    'bulk.select': 'Select',
    'bulk.selected': 'selected',
    'common.all': 'All',
    'common.cancel': 'Cancel',
    'common.clear': 'Clear',
    'common.delete': 'Delete',
    'common.edit': 'Edit',
    'common.save': 'Save',
    'common.search': 'Search...',
    'common.tasks': 'tasks',
    'common.viewOptions': 'View options',
    'list.confirmBatchDelete': 'Delete selected tasks?',
    'projects.addSection': 'Add section',
    'projects.addTask': 'Add task',
    'projects.addTaskPlaceholder': 'Add task',
    'projects.areaLabel': 'Area',
    'projects.noActiveTasks': 'No active tasks',
    'projects.reactivate': 'Reactivate',
    'projects.sectionNotes': 'Section notes',
    'projects.parallel': 'Parallel',
    'projects.sequential': 'Sequential',
    'projects.sequenceMode': 'Flow Mode',
    'projects.sectionsLabel': 'Tasks',
    'project.notes': 'Project notes',
    'taskEdit.moreOptions': 'More options',
    'sort.default': 'Default',
    'sort.due': 'Due date',
    'sort.start': 'Start date',
    'sort.review': 'Review date',
    'sort.title': 'Title',
    'sort.created': 'Created',
    'sort.created-desc': 'Created (newest)',
    'sort.label': 'Sort',
    'status.done': 'Done',
    'status.inbox': 'Inbox',
    'status.next': 'Next',
    'status.reference': 'Reference',
    'status.someday': 'Someday',
    'status.waiting': 'Waiting',
    'taskEdit.noAreaOption': 'No area',
};

const t = (key: string) => translations[key] ?? key;

const project: Project = {
    id: 'project-1',
    title: 'Launch',
    color: '#3b82f6',
    order: 0,
    status: 'active',
    tagIds: [],
    createdAt: '2026-05-12T00:00:00.000Z',
    updatedAt: '2026-05-12T00:00:00.000Z',
};

const projectSection: Section = {
    id: 'section-1',
    projectId: project.id,
    title: 'Planning',
    order: 0,
    createdAt: '2026-05-12T00:00:00.000Z',
    updatedAt: '2026-05-12T00:00:00.000Z',
};

const task = (id: string, title: string, overrides: Partial<Task> = {}): Task => ({
    id,
    title,
    status: 'next',
    projectId: project.id,
    tags: [],
    contexts: [],
    createdAt: '2026-05-12T00:00:00.000Z',
    updatedAt: '2026-05-12T00:00:00.000Z',
    ...overrides,
});

type ProjectWorkspaceProps = ComponentProps<typeof ProjectWorkspace>;

const defaultProps: ProjectWorkspaceProps = {
    highlightTaskId: null,
    isAreaCreating: false,
    isCreatingProject: false,
    language: 'en',
    onDuplicateProject: vi.fn(),
    onRequestQuickArea: vi.fn(),
    onToggleShowCompletedTasks: vi.fn(),
    requestConfirmation: vi.fn(),
    selectedProjectId: project.id,
    showCompletedTasks: false,
    t,
    taskDragEndRef: { current: null },
};


const STORE_OVERRIDE_KEYS = new Set([
    'projects', 'sections', 'allSections', 'areas', 'allTasks', 'undoNotificationsEnabled',
    'addSection', 'updateSection', 'deleteSection', 'reorderSections', 'reorderProjectTasks',
    'updateProject', 'deleteProject', 'restoreProject', 'updateTask',
    'batchMoveTasks', 'batchDeleteTasks', 'batchUpdateTasks', 'setHighlightTask',
    'allTokens', 'selectedProjectTasks', 'sortedAreas', 'areaById', 'noAreaId',
]);

const makeStore = (overrides: Record<string, unknown> = {}) => {
    const allTasks = (overrides.allTasks as Task[] | undefined) ?? [];
    return {
        projects: [project],
        sections: [],
        allSections: [],
        areas: [],
        allTasks,
        undoNotificationsEnabled: true,
        addSection: vi.fn(),
        updateSection: vi.fn(),
        deleteSection: vi.fn(),
        reorderSections: vi.fn(),
        reorderProjectTasks: vi.fn(),
        updateProject: vi.fn(),
        deleteProject: vi.fn(),
        restoreProject: vi.fn(),
        updateTask: vi.fn(),
        batchMoveTasks: vi.fn(),
        batchDeleteTasks: vi.fn(),
        batchUpdateTasks: vi.fn(),
        setHighlightTask: vi.fn(),
        allTokens: [] as string[],

        selectedProjectTasks: allTasks,
        sortedAreas: [],
        areaById: new Map(),
        noAreaId: '__none__',
        ...overrides,
    };
};

const seedStore = (overrides: Record<string, unknown> = {}) => {
    storeHolder.current = makeStore(overrides);
};

const splitOverrides = (overrides: Record<string, unknown>) => {
    const store: Record<string, unknown> = {};
    const props: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(overrides)) {
        if (key === 'selectedProject') {

            store.projects = [value];
            continue;
        }
        if (STORE_OVERRIDE_KEYS.has(key)) store[key] = value;
        else props[key] = value;
    }
    return { store, props };
};

const renderWorkspace = (overrides: Record<string, unknown> = {}) => {
    const { store, props } = splitOverrides(overrides);
    seedStore(store);
    return render(
        <LanguageProvider>
            <DndContext>
                <ProjectWorkspace
                    {...defaultProps}
                    {...(props as Partial<ProjectWorkspaceProps>)}
                />
            </DndContext>
        </LanguageProvider>
    );
};

const renderWorkspaceWithKeybindings = (overrides: Record<string, unknown> = {}) => {
    const { store, props } = splitOverrides(overrides);
    seedStore(store);
    return render(
        <LanguageProvider>
            <KeybindingProvider currentView="projects" onNavigate={vi.fn()}>
                <DndContext>
                    <ProjectWorkspace
                        {...defaultProps}
                        {...(props as Partial<ProjectWorkspaceProps>)}
                    />
                </DndContext>
            </KeybindingProvider>
        </LanguageProvider>
    );
};

describe('ProjectWorkspace Select mode', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        seedStore();
        useUiStore.setState({ editingTaskId: null });
    });

    it('ends the project scroller with the shared end gap, not with viewport padding (#977)', () => {
        const { container } = renderWorkspace();
        expectScrolledEndGap(container);
    });

    it('keeps archived-project task rows out of edit, selection, and drag paths', () => {
        const archivedProject = { ...project, status: 'archived' as const };
        const archivedTask = task('archived-task', 'Historical task', { status: 'archived' });
        const taskDragEndRef = { current: null as ProjectWorkspaceProps['taskDragEndRef']['current'] };
        const updateTask = vi.fn();
        const reorderProjectTasks = vi.fn();

        const { container, queryByRole } = renderWorkspace({
            selectedProject: archivedProject,
            allTasks: [archivedTask],
            selectedProjectTasks: [archivedTask],
            sections: [projectSection],
            taskDragEndRef,
            updateTask,
            reorderProjectTasks,
        });

        expect(queryByRole('button', { name: 'Select' })).not.toBeInTheDocument();
        expect(queryByRole('button', { name: 'Add task' })).not.toBeInTheDocument();
        expect(container.querySelector('[data-task-id="archived-task"]'))
            .toHaveAttribute('data-interaction-disabled', 'true');
        expect(container.querySelector('[data-sortable-task-id]')).not.toBeInTheDocument();
        expect(container.querySelector('[data-draggable-task-id]')).not.toBeInTheDocument();

        act(() => {
            taskDragEndRef.current?.({
                active: { id: archivedTask.id },
                over: { id: archivedTask.id },
            } as never);
        });
        expect(updateTask).not.toHaveBeenCalled();
        expect(reorderProjectTasks).not.toHaveBeenCalled();
    });

    it('saves and clears the project start date through updateProject', () => {
        const updateProject = vi.fn();
        const { getByRole, getByTestId } = renderWorkspace({ updateProject });

        fireEvent.click(getByRole('button', { name: 'Details' }));
        fireEvent.click(getByTestId('project-start-date-set'));
        expect(updateProject).toHaveBeenCalledWith('project-1', { startDate: '2026-10-05' });


        fireEvent.click(getByTestId('project-start-date-clear'));
        expect(updateProject).toHaveBeenLastCalledWith('project-1', { startDate: undefined });
    });

    it('merges the tag draft onto the tags a sync save published since the editor filled it', async () => {
        const initialTaskState = useTaskStore.getState();
        const tagged: Project = { ...project, tagIds: ['#a'], rev: 1 };
        useTaskStore.setState({ _allProjects: [tagged] });
        try {
            const { getByRole, getByTestId } = renderWorkspace({
                projects: [tagged],
                updateProject: (id: string, updates: Partial<Project>) => useTaskStore.getState().updateProject(id, updates),
            });
            fireEvent.click(getByRole('button', { name: 'Details' }));
            fireEvent.click(getByTestId('project-tags-type'));

            const finish = holdSyncSave(() => useTaskStore.setState({ _allProjects: [{ ...tagged, rev: 3, tagIds: ['#a', '#remote'] }] }));
            fireEvent.click(getByTestId('project-tags-commit'));
            await act(finish);

            await waitFor(() => expect(useTaskStore.getState()._projectsById.get(project.id)?.tagIds).toEqual(['#a', '#remote', '#mine']));
        } finally {
            useTaskStore.setState(initialTaskState, true);
        }
    });

    it('keeps project notes behind an independent disclosure without writing on open or close', () => {
        const updateProject = vi.fn();
        const { getByRole, queryByTestId } = renderWorkspace({ updateProject });
        const disclosure = getByRole('button', { name: 'Project notes' });

        expect(disclosure).toHaveAttribute('aria-expanded', 'false');
        expect(queryByTestId('project-notes-input')).not.toBeInTheDocument();

        fireEvent.click(disclosure);
        expect(disclosure).toHaveAttribute('aria-expanded', 'true');
        expect(queryByTestId('project-notes-input')).toBeInTheDocument();

        fireEvent.click(disclosure);
        expect(queryByTestId('project-notes-input')).not.toBeInTheDocument();
        expect(updateProject).not.toHaveBeenCalled();
    });

    it('keeps archived project details and delayed section notes read-only until Reactivate', () => {
        const archivedProject = { ...project, status: 'archived' as const };
        const archivedSection = archiveSectionForProjectArchive(
            { ...projectSection, description: 'Historical section notes' },
            '2026-05-13T00:00:00.000Z',
            'desktop-device',
        );
        const updateProject = vi.fn();
        const updateSection = vi.fn();
        const deleteProject = vi.fn();

        const { getByRole, getByTestId, queryByPlaceholderText } = renderWorkspace({
            selectedProject: archivedProject,
            sections: [],
            allSections: [archivedSection],
            updateProject,
            updateSection,
            deleteProject,
        });

        fireEvent.click(getByRole('button', { name: 'Details' }));
        fireEvent.click(getByRole('button', { name: 'Project notes' }));

        const titleInput = getByTestId('project-title-input');
        const notesInput = getByTestId('project-notes-input');
        expect(titleInput).toHaveAttribute('readonly');
        expect(notesInput).toHaveAttribute('readonly');
        expect(getByTestId('project-type-toggle')).toBeDisabled();
        expect(getByRole('button', { name: 'Delete project' })).toBeDisabled();

        fireEvent.change(titleInput, { target: { value: 'Rewritten history' } });
        fireEvent.blur(titleInput);
        fireEvent.blur(notesInput, { target: { value: 'Changed notes' } });
        fireEvent.click(getByRole('button', { name: 'More options: Planning' }));
        fireEvent.click(getByRole('menuitem', { name: 'Section notes' }));
        expect(queryByPlaceholderText('projects.sectionNotesPlaceholder')).not.toBeInTheDocument();

        expect(updateProject).not.toHaveBeenCalled();
        expect(updateSection).not.toHaveBeenCalled();
        expect(deleteProject).not.toHaveBeenCalled();
    });

    it('labels each section with its flow and offers the choice only in Per section mode (#1429)', () => {
        const book = { ...projectSection, id: 'book', title: 'Book campsite', isSequential: true };
        const prep = { ...projectSection, id: 'prep', title: 'Prep', order: 1 };
        const updateSection = vi.fn();
        const perSection = renderWorkspace({
            selectedProject: { ...project, perSectionFlow: true },
            sections: [book, prep], allSections: [book, prep], updateSection,
        });
        const labels = () => Array.from(perSection.container.querySelectorAll('[data-section-flow-label]'))
            .map((node) => node.textContent);
        expect(labels()).toEqual(['Sequential', 'Parallel']);
        fireEvent.click(perSection.getByRole('button', { name: 'More options: Prep' }));
        fireEvent.click(perSection.getByRole('menuitemradio', { name: 'Sequential' }));
        expect(updateSection).toHaveBeenCalledWith('prep', { isSequential: true });
        perSection.unmount();


        const sequential = renderWorkspace({
            selectedProject: { ...project, isSequential: true, perSectionFlow: true },
            sections: [book, prep], allSections: [book, prep],
        });
        expect(sequential.container.querySelector('[data-section-flow-label]')).toBeNull();
        fireEvent.click(sequential.getByRole('button', { name: 'More options: Prep' }));
        expect(sequential.queryByRole('menuitemradio')).toBeNull();
    });

    it('groups archived history under the section tombstones created by project archive', () => {
        const archivedProject = { ...project, status: 'archived' as const };
        const archivedSection = archiveSectionForProjectArchive(
            { ...projectSection, description: 'Historical section notes' },
            '2026-05-13T00:00:00.000Z',
            'desktop-device',
        );
        const archivedTask = task('archived-section-task', 'Historical task', {
            status: 'done',
            sectionId: archivedSection.id,
        });

        const { getByText, queryByText } = renderWorkspace({
            selectedProject: archivedProject,
            sections: [],
            allSections: [archivedSection],
            allTasks: [archivedTask],
            selectedProjectTasks: [archivedTask],
        });

        expect(getByText('Planning')).toBeInTheDocument();
        expect(getByText('Historical section notes')).toBeInTheDocument();
        expect(getByText('Historical task')).toBeInTheDocument();
        expect(queryByText('projects.noSection')).not.toBeInTheDocument();
        expect(archivedSection.deletedAt).toBe('2026-05-13T00:00:00.000Z');
    });

    it('opens global quick add with the selected project defaults', () => {
        const quickAddListener = vi.fn();
        window.addEventListener('mindwtr:quick-add', quickAddListener);
        const { getByRole } = renderWorkspace();

        fireEvent.click(getByRole('button', { name: 'Add task' }));

        expect(quickAddListener).toHaveBeenCalledTimes(1);
        const event = quickAddListener.mock.calls[0]?.[0] as CustomEvent;
        expect(event.detail).toEqual({
            initialProps: {
                projectId: project.id,
                status: 'next',
            },
            statusIsProjectDefault: true,
        });
        expect(useUiStore.getState().editingTaskId).toBeNull();
        window.removeEventListener('mindwtr:quick-add', quickAddListener);
    });

    it('opens quick add with the selected project from the app-scoped add-task shortcut (#978)', () => {
        const quickAddListener = vi.fn();
        window.addEventListener('mindwtr:quick-add', quickAddListener);

        renderWorkspaceWithKeybindings();

        fireEvent.keyDown(window, { key: 'a' });

        expect(quickAddListener).toHaveBeenCalledTimes(1);
        expect((quickAddListener.mock.calls[0]?.[0] as CustomEvent).detail).toEqual({
            initialProps: {
                projectId: project.id,
                status: 'next',
            },
            statusIsProjectDefault: true,
        });
        window.removeEventListener('mindwtr:quick-add', quickAddListener);
    });

    it('opens quick add with the status chosen for new project tasks', () => {
        const quickAddListener = vi.fn();
        window.addEventListener('mindwtr:quick-add', quickAddListener);
        useTaskStore.setState((state) => ({ settings: { ...state.settings, gtd: { defaultProjectTaskStatus: 'someday' } } }));
        const { getByRole } = renderWorkspace();

        fireEvent.click(getByRole('button', { name: 'Add task' }));

        expect((quickAddListener.mock.calls[0]?.[0] as CustomEvent).detail).toEqual({
            initialProps: { projectId: project.id, status: 'someday' },
            statusIsProjectDefault: true,
        });
        window.removeEventListener('mindwtr:quick-add', quickAddListener);
        useTaskStore.setState((state) => ({ settings: { ...state.settings, gtd: {} } }));
    });

    it('opens global quick add with section defaults from section add buttons', () => {
        const quickAddListener = vi.fn();
        window.addEventListener('mindwtr:quick-add', quickAddListener);
        const { getAllByRole } = renderWorkspace({
            sections: [projectSection],
        });

        fireEvent.click(getAllByRole('button', { name: 'Add task' })[1]);

        expect(quickAddListener).toHaveBeenCalledTimes(1);
        const event = quickAddListener.mock.calls[0]?.[0] as CustomEvent;
        expect(event.detail).toEqual({
            initialProps: {
                projectId: project.id,
                sectionId: projectSection.id,
                status: 'next',
            },
            statusIsProjectDefault: true,
        });
        window.removeEventListener('mindwtr:quick-add', quickAddListener);
    });

    it.each([
        { state: 'open in the editor', isEdited: true },
        { state: 'only highlighted', isEdited: false },
    ])('renders a new task outside the initial virtualized project rows and centers it unless it is edited: $state', ({ isEdited }) => {
        const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
        const scrollIntoView = vi.fn();
        const existingTasks = Array.from({ length: 130 }, (_, index) => {
            const timestamp = new Date(Date.UTC(2026, 4, 12, 0, 0, 0) + index * 60_000).toISOString();
            return task(`task-${index}`, `Task ${index}`, {
                createdAt: timestamp,
                updatedAt: timestamp,
            });
        });
        const createdTask = task('task-created', 'New project task', {
            createdAt: '2026-05-12T03:00:00.000Z',
            updatedAt: '2026-05-12T03:00:00.000Z',
        });
        const tasks = [...existingTasks, createdTask];
        act(() => {
            useUiStore.setState({ editingTaskId: isEdited ? createdTask.id : null });
        });
        HTMLElement.prototype.scrollIntoView = scrollIntoView;

        try {
            const { container, getByText } = renderWorkspace({
                allTasks: tasks,
                highlightTaskId: createdTask.id,
            });

            expect(container.querySelector('[data-virtualized-task-list="true"]')).toBeInTheDocument();
            expect(container.querySelector('[data-index="130"]')).toBeInTheDocument();
            expect(getByText('New project task')).toBeInTheDocument();
            if (isEdited) expect(scrollIntoView).not.toHaveBeenCalled();
            else expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center', behavior: 'smooth' });
        } finally {
            HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
        }
    });

    it('jumps to the highlighted task without smooth scrolling when the system asks for reduced motion', () => {
        const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
        const scrollIntoView = vi.fn();
        HTMLElement.prototype.scrollIntoView = scrollIntoView;
        vi.stubGlobal('matchMedia', (query: string) => ({
            matches: query === '(prefers-reduced-motion: reduce)',
            media: query,
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        }));
        const highlighted = task('task-highlighted', 'Highlighted task');
        try {
            renderWorkspace({ allTasks: [highlighted], highlightTaskId: highlighted.id });
            expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center', behavior: 'auto' });
        } finally {
            HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
            vi.unstubAllGlobals();
        }
    });

    it('sorts completed project tasks by most recent completion first', () => {
        const { container, getByRole } = renderWorkspace({
            showCompletedTasks: true,
            allTasks: [
                task('done-old', 'Old finish', {
                    status: 'done',
                    completedAt: '2026-05-12T09:00:00.000Z',
                    updatedAt: '2026-05-12T09:00:00.000Z',
                }),
                task('done-newest', 'Newest finish', {
                    status: 'done',
                    completedAt: '2026-05-12T11:00:00.000Z',
                    updatedAt: '2026-05-12T11:00:00.000Z',
                }),
                task('done-middle', 'Middle finish', {
                    status: 'done',
                    completedAt: '2026-05-12T10:00:00.000Z',
                    updatedAt: '2026-05-12T10:00:00.000Z',
                }),
            ],
        });

        fireEvent.click(getByRole('button', { name: /Done/ }));

        expect(Array.from(container.querySelectorAll('[data-task-id]')).map((row) => row.getAttribute('data-task-id'))).toEqual([
            'done-newest',
            'done-middle',
            'done-old',
        ]);
    });

    it('names the Completed group with Cancelled while it holds a cancelled task (#1691)', () => {
        const cancelledAt = '2026-05-12T09:00:00.000Z';
        const withCancelled = renderWorkspace({
            showCompletedTasks: true,
            allTasks: [
                task('done-1', 'Finished', { status: 'done', completedAt: '2026-05-12T10:00:00.000Z' }),
                task('cancelled-1', 'Dropped', { status: 'archived', cancelledAt }),
            ],
        });
        const completedLabel = withCancelled.container.querySelector('[data-project-completed-toggle]')?.textContent ?? '';
        expect(completedLabel).toBe('Done / Cancelled2');
        withCancelled.unmount();

        const doneOnly = renderWorkspace({
            showCompletedTasks: true,
            allTasks: [task('done-1', 'Finished', { status: 'done', completedAt: '2026-05-12T10:00:00.000Z' })],
        });
        expect(doneOnly.container.querySelector('[data-project-completed-toggle]')?.textContent).toBe('Done1');
    });

    it('counts cancelled tasks beside Show completed (#1691)', () => {
        const { getByRole } = renderWorkspace({
            showCompletedTasks: false,
            allTasks: [
                task('open-1', 'Open'),
                task('cancelled-1', 'Dropped', { status: 'archived', cancelledAt: '2026-05-12T09:00:00.000Z' }),
                task('cancelled-2', 'Dropped too', { status: 'archived', cancelledAt: '2026-05-12T10:00:00.000Z' }),
            ],
        });
        fireEvent.click(getByRole('button', { name: 'More options: Tasks' }));
        expect(getByRole('menuitemcheckbox', { name: /Show completed/ })).toHaveTextContent(/2$/);
    });

    it.each([
        ['title', ['alpha-old', 'alpha-new', 'zulu']],
        ['due', ['alpha-new', 'alpha-old', 'zulu']],
    ] as const)('keeps the selected %s sort in the expanded Done group', (taskSortBy, expected) => {
        const { container, getByRole } = renderWorkspace({
            selectedProject: { ...project, taskSortBy },
            showCompletedTasks: true,
            allTasks: [
                task('zulu', 'Zulu', { status: 'done', completedAt: '2026-05-15', dueDate: '2026-05-20' }),
                task('alpha-new', 'Alpha', { status: 'archived', completedAt: '2026-05-14', dueDate: '2026-05-19', createdAt: '2026-05-13' }),
                task('alpha-old', 'Alpha', { status: 'done', completedAt: '2026-05-13', dueDate: '2026-05-20', createdAt: '2026-05-11' }),
            ],
        });
        fireEvent.click(getByRole('button', { name: /Done/ }));
        expect(Array.from(container.querySelectorAll('[data-task-id]')).map((row) => row.getAttribute('data-task-id'))).toEqual(expected);
    });

    it('keeps completed tasks in sequence for sequential projects', () => {
        const { container } = renderWorkspace({
            selectedProject: { ...project, isSequential: true },
            showCompletedTasks: true,
            allTasks: [
                task('first', 'First', { order: 0 }),
                task('finished', 'Finished', { status: 'done', order: 1 }),
                task('last', 'Last', { order: 2 }),
            ],
        });

        expect(container.querySelector('[data-project-completed-toggle]')).not.toBeInTheDocument();
        expect(Array.from(container.querySelectorAll('[data-task-id]')).map((row) => row.getAttribute('data-task-id'))).toEqual([
            'first',
            'finished',
            'last',
        ]);
    });

    it('restores project scroll after expanding completed tasks and entering selection mode', () => {
        const { container, getByRole } = renderWorkspace({
            showCompletedTasks: true,
            allTasks: [
                task('active-1', 'Active task'),
                task('done-1', 'Finished one', {
                    status: 'done',
                    completedAt: '2026-05-12T10:00:00.000Z',
                }),
                task('done-2', 'Finished two', {
                    status: 'done',
                    completedAt: '2026-05-12T11:00:00.000Z',
                }),
            ],
        });
        const scrollContainer = container.querySelector('.overflow-y-auto') as HTMLDivElement;
        expect(scrollContainer).toBeTruthy();

        scrollContainer.scrollTop = 420;
        fireEvent.click(getByRole('button', { name: /Done/ }));

        expect(scrollContainer.scrollTop).toBe(420);

        scrollContainer.scrollTop = 360;
        fireEvent.click(getByRole('button', { name: 'Select' }));

        expect(scrollContainer.scrollTop).toBe(360);
    });

    it('keeps the first visible project task anchored when Select expands the toolbar', () => {
        const originalGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;
        const getRect = (top: number, bottom: number) => ({
            top,
            bottom,
            left: 0,
            right: 320,
            width: 320,
            height: bottom - top,
            x: 0,
            y: top,
            toJSON: () => ({}),
        } as DOMRect);

        try {
            const { container, getByRole } = renderWorkspace({
                allTasks: [
                    task('task-1', 'Earlier task'),
                    task('task-2', 'Visible task'),
                ],
            });
            const scrollContainer = container.querySelector('[data-project-scroll-container]') as HTMLDivElement;
            expect(scrollContainer).toBeTruthy();

            vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function getMockRect(this: HTMLElement) {
                const element = this as HTMLElement;
                if (element === scrollContainer) return getRect(0, 600);
                if (element.getAttribute('data-task-id') === 'task-1') return getRect(-120, -80);
                if (element.getAttribute('data-task-id') === 'task-2') {
                    const selectModeActive = document.body.textContent?.includes('Exit Select') ?? false;
                    return getRect(selectModeActive ? 160 : 120, selectModeActive ? 200 : 160);
                }
                return originalGetBoundingClientRect.call(element);
            });

            scrollContainer.scrollTop = 360;
            fireEvent.click(getByRole('button', { name: 'Select' }));

            expect(scrollContainer.scrollTop).toBe(400);
        } finally {
            HTMLElement.prototype.getBoundingClientRect = originalGetBoundingClientRect;
        }
    });

    it('moves selected project tasks through the destination picker while keeping status separate', async () => {
        const area = {
            id: 'area-1',
            name: 'Work',
            color: '#2563eb',
            order: 0,
            createdAt: '2026-05-12T00:00:00.000Z',
            updatedAt: '2026-05-12T00:00:00.000Z',
        };
        const projectTask = task('task-1', 'Move me', { sectionId: projectSection.id });
        const destinationProject = { ...project, id: 'project-2', title: 'Destination project' };
        const batchUpdateTasks = vi.fn(async () => ({ success: true }));
        const batchMoveTasks = vi.fn();
        const { getByRole, queryByRole } = renderWorkspace({
            projects: [project, destinationProject],
            allTasks: [projectTask],
            areas: [area],
            sortedAreas: [area],
            selectedProjectTasks: [projectTask],
            batchUpdateTasks,
            batchMoveTasks,
        });

        for (const [label, expectedPatch] of [
            ['Destination project', { projectId: destinationProject.id, sectionId: undefined, areaId: undefined }],
            ['Work', { projectId: undefined, sectionId: undefined, areaId: area.id }],
            ['None', { projectId: undefined, sectionId: undefined, areaId: undefined }],
        ] as const) {
            fireEvent.click(getByRole('button', { name: 'Select' }));
            fireEvent.click(getByRole('checkbox', { name: 'Select task' }));
            expect(getByRole('button', { name: 'Bulk organize' })).toBeInTheDocument();
            expect(getByRole('combobox', { name: 'Status' })).toBeInTheDocument();
            expect(queryByRole('combobox', { name: 'Area' })).not.toBeInTheDocument();
            const trigger = getByRole('button', { name: 'Destination' });
            expect(trigger).toHaveTextContent('Destination');
            fireEvent.click(trigger);
            fireEvent.click(getByRole('option', { name: label }));
            await waitFor(() => {
                expect(batchUpdateTasks).toHaveBeenLastCalledWith([{ id: projectTask.id, updates: expectedPatch }]);
                expect(queryByRole('button', { name: 'Destination' })).not.toBeInTheDocument();
            });
        }
        expect(batchUpdateTasks).toHaveBeenCalledTimes(3);
        expect(batchMoveTasks).not.toHaveBeenCalled();
    });

    it('offers the project\'s sections in the bulk organize dialog (#1122)', () => {
        const projectTask = task('task-1', 'Move me');
        const { getByRole } = renderWorkspace({
            allTasks: [projectTask],
            selectedProjectTasks: [projectTask],
            sections: [projectSection],
        });

        fireEvent.click(getByRole('button', { name: 'Select' }));
        fireEvent.click(getByRole('checkbox', { name: 'Select task' }));
        fireEvent.click(getByRole('button', { name: 'Bulk organize' }));

        const sectionSelect = getByRole('combobox', { name: 'Project section' });
        expect(sectionSelect).toBeInTheDocument();
        expect(getByRole('option', { name: projectSection.title })).toBeInTheDocument();
    });

    it('retries scrolling to a highlighted project task after navigation', async () => {
        vi.useFakeTimers();
        const highlightedTask = task('task-1', 'Highlighted task');
        const scrollIntoView = vi.fn();


        let rowMounted = false;
        const fakeRow = {
            scrollIntoView,
            querySelector: () => null,
            matches: () => false,
        } as unknown as Element;
        const originalQuerySelector = document.querySelector.bind(document);
        const querySelectorSpy = vi.spyOn(document, 'querySelector').mockImplementation((selector) => {
            if (selector === '[data-task-id="task-1"]') {
                return rowMounted ? fakeRow : null;
            }
            return originalQuerySelector(selector);
        });

        try {
            renderWorkspace({
                allTasks: [highlightedTask],
                highlightTaskId: highlightedTask.id,
            });

            expect(scrollIntoView).not.toHaveBeenCalled();

            rowMounted = true;
            await act(async () => {
                await vi.advanceTimersByTimeAsync(50);
            });

            expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center', behavior: 'smooth' });
        } finally {
            querySelectorSpy.mockRestore();
            vi.useRealTimers();
        }
    });

    it('selects all visible project tasks and clears the selection', () => {
        const allTasks = [
            task('task-1', 'First task'),
            task('task-2', 'Second task'),
        ];
        const { getAllByRole, getByRole } = renderWorkspace({ allTasks });

        fireEvent.click(getByRole('button', { name: 'Select' }));
        expect(getByRole('button', { name: 'Select All' })).toBeEnabled();
        expect(getByRole('button', { name: 'Clear' })).toBeDisabled();

        fireEvent.click(getByRole('button', { name: 'Select All' }));

        expect(getAllByRole('checkbox', { name: 'Select task' }).map((checkbox) => (
            (checkbox as HTMLInputElement).checked
        ))).toEqual([true, true]);
        expect(getByRole('button', { name: 'Select All' })).toBeDisabled();
        expect(getByRole('button', { name: 'Clear' })).toBeEnabled();

        fireEvent.click(getByRole('button', { name: 'Clear' }));

        expect(getAllByRole('checkbox', { name: 'Select task' }).map((checkbox) => (
            (checkbox as HTMLInputElement).checked
        ))).toEqual([false, false]);
    });

    it('selects a contiguous project task range with shift-click', () => {
        const allTasks = [
            task('task-1', 'First task'),
            task('task-2', 'Second task'),
            task('task-3', 'Third task'),
        ];
        const { getAllByRole, getByRole } = renderWorkspace({ allTasks });

        fireEvent.click(getByRole('button', { name: 'Select' }));
        const checkboxes = getAllByRole('checkbox', { name: 'Select task' });

        fireEvent.click(checkboxes[0]);
        fireEvent.click(checkboxes[2], { shiftKey: true });

        expect(getAllByRole('checkbox', { name: 'Select task' }).map((checkbox) => (
            (checkbox as HTMLInputElement).checked
        ))).toEqual([true, true, true]);
    });

    it('bulk deletes selected project tasks after confirmation', async () => {
        const batchDeleteTasks = vi.fn();
        const requestConfirmation = vi.fn().mockResolvedValue(true);
        const allTasks = [
            task('task-1', 'First task'),
            task('task-2', 'Second task'),
        ];
        const { getByRole } = renderWorkspace({
            allTasks,
            batchDeleteTasks,
            requestConfirmation,
        });

        fireEvent.click(getByRole('button', { name: 'Select' }));
        fireEvent.click(getByRole('button', { name: 'Select All' }));
        fireEvent.click(getByRole('button', { name: 'Delete' }));

        await waitFor(() => {
            expect(requestConfirmation).toHaveBeenCalled();
            expect(batchDeleteTasks).toHaveBeenCalledWith(['task-1', 'task-2']);
        });
    });

    it('bounds mounted rows for large project task lists', async () => {
        const allTasks = Array.from({ length: 200 }, (_, index) => (
            task(`task-${index}`, `Task ${index}`)
        ));
        const { container } = renderWorkspace({ allTasks });

        await waitFor(() => {
            const virtualList = container.querySelector('[data-virtualized-task-list="true"]');
            expect(virtualList).not.toBeNull();

            const mountedRows = container.querySelectorAll('[data-virtualized-task-list="true"] [data-index]');
            expect(mountedRows.length).toBeGreaterThan(0);
            expect(mountedRows.length).toBeLessThan(80);
        });
    });


    it('clears project search from an inline clear button and refocuses the field', () => {
        const { getByLabelText, getByPlaceholderText, queryByLabelText } = renderWorkspace();
        const input = getByPlaceholderText('Search...') as HTMLInputElement;

        expect(queryByLabelText('Clear search')).toBeNull();

        fireEvent.change(input, { target: { value: 'first' } });
        const clearButton = getByLabelText('Clear search');
        fireEvent.click(clearButton);

        expect(input.value).toBe('');
        expect(document.activeElement).toBe(input);
        expect(queryByLabelText('Clear search')).toBeNull();
    });

    it('keeps select grouped with project task controls instead of the search row', () => {
        const { container, getByRole } = renderWorkspace();
        const selectButton = getByRole('button', { name: 'Select' });
        const searchRow = container.querySelector('[data-project-search-row]');
        const toolbar = container.querySelector('[data-project-task-toolbar]');

        expect(searchRow).not.toBeNull();
        expect(toolbar).not.toBeNull();
        expect(searchRow).not.toContainElement(selectButton);
        expect(toolbar).toContainElement(selectButton);
    });

    it('keeps one primary add-task action in the project header and search in the task toolbar', () => {
        const { container, getAllByRole } = renderWorkspace();
        const addTasks = getAllByRole('button', { name: 'Add task' });
        expect(addTasks).toHaveLength(1);
        expect(container.querySelector('header')).toContainElement(addTasks[0]);
        const toolbar = container.querySelector('[data-project-task-toolbar]');
        expect(toolbar).not.toContainElement(addTasks[0]);
        expect(toolbar).toContainElement(container.querySelector('[data-project-search-row]'));
        expect(container.querySelector('[data-project-task-secondary-controls]')).toHaveClass('min-w-0', 'max-w-full', 'flex-wrap');
    });

    it('keeps structural section creation in the task toolbar overflow', () => {
        const { getByRole, queryByRole } = renderWorkspace();

        expect(queryByRole('menuitem', { name: 'Add section' })).not.toBeInTheDocument();
        fireEvent.click(getByRole('button', { name: 'More options: Tasks' }));
        expect(getByRole('menuitem', { name: 'Add section' })).toBeInTheDocument();
    });

    it('condenses the project task toolbar while scrolled down and expands at the top', () => {
        const allTasks = Array.from({ length: 120 }, (_, index) => task(`task-${index}`, `Task ${index}`));
        const { container } = renderWorkspace({ allTasks });
        const scrollContainer = container.querySelector('[data-project-scroll-container]') as HTMLDivElement;
        const toolbar = container.querySelector('[data-project-task-toolbar]');

        expect(scrollContainer).toBeTruthy();
        expect(toolbar).toHaveAttribute('data-compact', 'false');

        scrollContainer.scrollTop = 140;
        fireEvent.scroll(scrollContainer);
        expect(toolbar).toHaveAttribute('data-compact', 'true');

        scrollContainer.scrollTop = 64;
        fireEvent.scroll(scrollContainer);
        expect(toolbar).toHaveAttribute('data-compact', 'true');

        scrollContainer.scrollTop = 0;
        fireEvent.scroll(scrollContainer);
        expect(toolbar).toHaveAttribute('data-compact', 'false');
    });

    const sortSampleTasks = () => [
        task('task-no-due', 'No due', { createdAt: '2026-05-01T00:00:00.000Z', order: 0 }),
        task('task-later', 'Later due', { createdAt: '2026-05-02T00:00:00.000Z', dueDate: '2026-07-01', order: 1 }),
        task('task-soon', 'Soon due', { createdAt: '2026-05-03T00:00:00.000Z', dueDate: '2026-06-01', order: 2 }),
    ];

    it('persists the chosen project sort via updateProject', () => {
        const updateProject = vi.fn();
        renderWorkspace({ allTasks: sortSampleTasks(), updateProject });

        selectToolbarOption('Sort', 'Due date');

        expect(updateProject).toHaveBeenCalledWith('project-1', { taskSortBy: 'due' });
    });


    it('offers Priority sort for a project only while Priorities is enabled', () => {
        const updateProject = vi.fn();
        const { unmount } = renderWorkspace({ allTasks: sortSampleTasks(), updateProject });
        openToolbarSelect('Sort');
        expect(screen.getByRole('option', { name: 'Due date' })).toBeInTheDocument();
        const priorityOption = screen.getByRole('option', { name: /priority/i });
        expect(priorityOption).toBeInTheDocument();
        fireEvent.click(priorityOption);
        expect(updateProject).toHaveBeenCalledWith('project-1', { taskSortBy: 'priority' });
        unmount();

        useTaskStore.setState({ settings: { features: { priorities: false } } });
        renderWorkspace({ allTasks: sortSampleTasks() });
        openToolbarSelect('Sort');
        expect(screen.queryByRole('option', { name: /priority/i })).not.toBeInTheDocument();
    });

    it('shows the direct sort control and falls back to manual order without a persisted sort', () => {
        const { container, getByRole, queryByRole } = renderWorkspace({ allTasks: sortSampleTasks() });
        const taskTitles = () => Array.from(container.querySelectorAll('[data-task-id] span')).map((item) => item.textContent);

        expect(taskTitles()).toEqual(['No due', 'Later due', 'Soon due']);
        expect(getByRole('combobox', { name: 'Sort' })).toHaveTextContent('Default');
        expect(getByRole('combobox', { name: 'Sort' })).toHaveClass('bg-card');
        expect(queryByRole('button', { name: 'View options' })).not.toBeInTheDocument();
    });

    it('renders the project task list in the project\'s persisted sort order', () => {
        const { container, getByRole } = renderWorkspace({
            allTasks: sortSampleTasks(),
            selectedProject: { ...project, taskSortBy: 'due' },
        });
        const taskTitles = () => Array.from(container.querySelectorAll('[data-task-id] span')).map((item) => item.textContent);

        expect(taskTitles()).toEqual(['Soon due', 'Later due', 'No due']);
        expect(getByRole('combobox', { name: 'Sort' })).toHaveTextContent('Due date');
        expect(getByRole('combobox', { name: 'Sort' })).toHaveClass('bg-primary/10');
    });
});

describe('ProjectWorkspace in Focus mode', () => {
    const setFocusMode = (value: boolean) => act(() => useUiStore.getState().setFocusMode(value));

    beforeEach(() => {
        vi.clearAllMocks();
        seedStore();
        useUiStore.setState({ editingTaskId: null, isFocusMode: false });
    });

    afterEach(() => {
        useUiStore.setState({ isFocusMode: false });
    });

    it('hides notes, search, sort and select above the project tasks, then restores them (#1302)', () => {
        const tasks = [task('task-a', 'Draft outline')];
        const view = renderWorkspace({ allTasks: tasks, selectedProjectTasks: tasks });
        setFocusMode(true);

        expect(view.getByTestId('project-title-input')).toHaveValue('Launch');
        expect(view.getByText('Draft outline')).toBeInTheDocument();
        expect(view.queryByRole('button', { name: /Project notes/ })).not.toBeInTheDocument();
        expect(view.queryByRole('textbox', { name: 'Search...' })).not.toBeInTheDocument();
        expect(view.queryByRole('combobox', { name: 'Sort' })).not.toBeInTheDocument();
        expect(view.queryByRole('button', { name: 'Select' })).not.toBeInTheDocument();

        setFocusMode(false);

        expect(view.getByRole('button', { name: /Project notes/ })).toBeInTheDocument();
        expect(view.getByRole('textbox', { name: 'Search...' })).toBeInTheDocument();
        expect(view.getByRole('combobox', { name: 'Sort' })).toBeInTheDocument();
        expect(view.getByRole('button', { name: 'Select' })).toBeInTheDocument();
    });

    it('keeps a Clear chip while a hidden project search narrows the tasks (#1302)', () => {
        const tasks = [task('task-a', 'Draft outline'), task('task-b', 'Book venue')];
        const view = renderWorkspace({ allTasks: tasks, selectedProjectTasks: tasks });
        fireEvent.change(view.getByRole('textbox', { name: 'Search...' }), { target: { value: 'venue' } });
        expect(view.queryByText('Draft outline')).not.toBeInTheDocument();

        setFocusMode(true);

        const chip = view.getByTestId('focus-mode-filter-chip');
        fireEvent.click(within(chip).getByRole('button', { name: /^filters\.clear: / }));
        expect(view.getByText('Draft outline')).toBeInTheDocument();
        expect(view.queryByTestId('focus-mode-filter-chip')).not.toBeInTheDocument();
    });

    it('adds to the open project from the a key while its Add Task button is hidden (#1302)', () => {
        const quickAddListener = vi.fn();
        window.addEventListener('mindwtr:quick-add', quickAddListener);
        try {
            renderWorkspaceWithKeybindings();
            setFocusMode(true);
            fireEvent.keyDown(window, { key: 'a' });
            expect(quickAddListener).toHaveBeenCalledTimes(1);
            expect((quickAddListener.mock.calls[0]?.[0] as CustomEvent).detail).toEqual({
                initialProps: { projectId: project.id, status: 'next' },
                statusIsProjectDefault: true,
            });
        } finally {
            window.removeEventListener('mindwtr:quick-add', quickAddListener);
        }
    });

    it('falls back to the plain quick add from the a key when no project is selected (#1302)', () => {
        const quickAddListener = vi.fn();
        window.addEventListener('mindwtr:quick-add', quickAddListener);
        try {
            renderWorkspaceWithKeybindings({ selectedProjectId: null, projects: [] });
            fireEvent.keyDown(window, { key: 'a' });
            expect(quickAddListener).toHaveBeenCalledTimes(1);
            expect((quickAddListener.mock.calls[0]?.[0] as Event & { detail?: unknown }).detail).toBeUndefined();
        } finally {
            window.removeEventListener('mindwtr:quick-add', quickAddListener);
        }
    });

    it('keeps the bulk selection bar visible in Focus mode while selecting (#1302)', () => {
        const tasks = [task('task-a', 'Draft outline')];
        const view = renderWorkspace({ allTasks: tasks, selectedProjectTasks: tasks });
        fireEvent.click(view.getByRole('button', { name: 'Select' }));
        setFocusMode(true);
        expect(view.getByRole('checkbox', { name: 'Select task' })).toBeInTheDocument();
        expect(view.getByText(/0 selected/)).toBeInTheDocument();
    });
});

describe('ProjectWorkspace keyboard reorder (#1683)', () => {
    const sectionB: Section = { ...projectSection, id: 'section-2', title: 'Build', order: 1 };
    const orderTasks = () => [
        task('a1', 'Plan A1', { sectionId: projectSection.id, order: 0, orderNum: 0 }),
        task('a2', 'Plan A2', { sectionId: projectSection.id, order: 1, orderNum: 1 }),
        task('a-done', 'Plan done', { sectionId: projectSection.id, order: 2, orderNum: 2, status: 'done', completedAt: '2026-05-12T00:00:00.000Z' }),
        task('b1', 'Build B1', { sectionId: sectionB.id, order: 0, orderNum: 0 }),
    ];
    const renderOrdered = (overrides: Record<string, unknown> = {}) => {
        const tasks = orderTasks();
        const reorderProjectTasks = vi.fn(async () => undefined);
        const updateTask = vi.fn(async () => ({ success: true }));
        const view = renderWorkspaceWithKeybindings({
            allTasks: tasks,
            selectedProjectTasks: tasks,
            sections: [projectSection, sectionB],
            reorderProjectTasks,
            updateTask,
            ...overrides,
        });
        return { ...view, reorderProjectTasks, updateTask };
    };

    beforeEach(() => {
        vi.clearAllMocks();
        useUiStore.setState({ editingTaskId: null, toasts: [] } as never);
        useTaskStore.setState((state) => ({ settings: { ...state.settings, keybindingStyle: 'vim' } }));
    });

    afterEach(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
    });

    it('moves the selected task down within its section with Shift+J, like a drag', async () => {
        const { reorderProjectTasks, updateTask } = renderOrdered();
        fireEvent.keyDown(window, { key: 'J', shiftKey: true });
        await waitFor(() => expect(reorderProjectTasks).toHaveBeenCalledWith(project.id, ['a2', 'a1'], projectSection.id, 'a1'));
        expect(updateTask).not.toHaveBeenCalled();
    });

    it('steps over done tasks and crosses into the next section at the section edge', async () => {
        const { reorderProjectTasks, updateTask } = renderOrdered();
        fireEvent.keyDown(window, { key: 'j' });
        fireEvent.keyDown(window, { key: 'ArrowDown', altKey: true });
        await waitFor(() => expect(updateTask).toHaveBeenCalledWith('a2', { sectionId: sectionB.id }));
        await waitFor(() => expect(reorderProjectTasks).toHaveBeenCalledWith(project.id, ['a2', 'b1'], sectionB.id, 'a2'));
        expect(reorderProjectTasks).toHaveBeenCalledWith(project.id, ['a1'], projectSection.id);
    });

    it('moves from the last section into the hidden empty No section group, then stops at the bottom', async () => {
        const { reorderProjectTasks, updateTask } = renderOrdered();
        fireEvent.keyDown(window, { key: 'G' });
        fireEvent.keyDown(window, { key: 'J', shiftKey: true });
        await waitFor(() => expect(updateTask).toHaveBeenCalledWith('b1', { sectionId: undefined }));
        expect(reorderProjectTasks).toHaveBeenLastCalledWith(project.id, ['b1'], null, 'b1');
    });

    it('skips a collapsed section', async () => {
        const { updateTask } = renderOrdered({
            sections: [projectSection, { ...sectionB, isCollapsed: true }, { ...sectionB, id: 'section-3', title: 'Ship', order: 2 }],
        });
        fireEvent.keyDown(window, { key: 'j' });
        fireEvent.keyDown(window, { key: 'J', shiftKey: true });
        await waitFor(() => expect(updateTask).toHaveBeenCalledWith('a2', { sectionId: 'section-3' }));
    });

    it('does nothing at the top of the list', async () => {
        const { reorderProjectTasks, updateTask } = renderOrdered();
        fireEvent.keyDown(window, { key: 'K', shiftKey: true });
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(reorderProjectTasks).not.toHaveBeenCalled();
        expect(updateTask).not.toHaveBeenCalled();
        expect(useUiStore.getState().toasts).toHaveLength(0);
    });

    it('keeps a sorted project unchanged and shows the sorted hint', async () => {
        const { reorderProjectTasks } = renderOrdered({ selectedProject: { ...project, taskSortBy: 'title' } });
        fireEvent.keyDown(window, { key: 'J', shiftKey: true });
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(reorderProjectTasks).not.toHaveBeenCalled();
        expect(useUiStore.getState().toasts[0]?.message).toMatch(/sorted/i);
    });

    it('undoes the move with Ctrl+Z by writing the previous order back', async () => {
        const { reorderProjectTasks } = renderOrdered();
        fireEvent.keyDown(window, { key: 'J', shiftKey: true });
        await waitFor(() => expect(reorderProjectTasks).toHaveBeenCalledTimes(1));
        await new Promise((resolve) => setTimeout(resolve, 20));
        fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
        await waitFor(() => expect(reorderProjectTasks).toHaveBeenLastCalledWith(project.id, ['a1', 'a2'], projectSection.id, 'a1'));
    });
});

describe('ProjectWorkspace inline insert (#1683)', () => {
    const sectionB: Section = { ...projectSection, id: 'section-2', title: 'Build', order: 1 };
    const insertTasks = () => [
        task('a1', 'Plan A1', { sectionId: projectSection.id, order: 0, orderNum: 0 }),
        task('a2', 'Plan A2', { sectionId: projectSection.id, order: 1, orderNum: 1 }),
        task('b1', 'Build B1', { sectionId: sectionB.id, order: 0, orderNum: 0 }),
    ];
    const originalAddTask = useTaskStore.getState().addTask;
    const rowOrder = (container: HTMLElement) => Array.from(
        container.querySelectorAll('[data-task-id], [data-inline-task-insert]'),
    ).map((element) => element.getAttribute('data-task-id') ?? 'insert');
    const renderInsert = (overrides: Record<string, unknown> = {}) => {
        const tasks = insertTasks();
        const reorderProjectTasks = vi.fn(async () => undefined);
        let created = 0;
        const addTask = vi.fn(async (title: string, props?: Partial<Task>) => {
            const id = `new-${++created}`;
            const store = storeHolder.current as { allTasks: Task[] };
            const next = [...store.allTasks, task(id, title, props)];
            storeHolder.current = { ...store, allTasks: next, selectedProjectTasks: next };
            return { success: true, id };
        });
        useTaskStore.setState({ addTask } as never);
        const view = renderWorkspaceWithKeybindings({
            allTasks: tasks,
            selectedProjectTasks: tasks,
            sections: [projectSection, sectionB],
            reorderProjectTasks,
            ...overrides,
        });
        return { ...view, reorderProjectTasks, addTask };
    };
    const typeAndSubmit = (text: string) => {
        const input = screen.getByRole('combobox', { name: 'New task below' }) as HTMLInputElement;
        fireEvent.change(input, { target: { value: text } });
        fireEvent.submit(input.closest('form')!);
    };

    beforeEach(() => {
        vi.clearAllMocks();
        useUiStore.setState({ editingTaskId: null, toasts: [] } as never);
        useTaskStore.setState((state) => ({ settings: { ...state.settings, keybindingStyle: 'vim' } }));
    });

    afterEach(() => {
        useTaskStore.setState((state) => ({ addTask: originalAddTask, settings: { ...state.settings, gtd: {} } }));
    });

    it('o opens a title field below the selected task; Enter saves it there and opens the next field below it', async () => {
        const { container, addTask, reorderProjectTasks } = renderInsert();
        fireEvent.keyDown(window, { key: 'o' });
        expect(rowOrder(container)).toEqual(['a1', 'insert', 'a2', 'b1']);
        expect(screen.getByRole('combobox', { name: 'New task below' })).toHaveFocus();

        typeAndSubmit('Draft outline @desk');
        await waitFor(() => expect(addTask).toHaveBeenCalledTimes(1));
        expect(addTask.mock.calls[0]?.[0]).toBe('Draft outline');
        expect(addTask.mock.calls[0]?.[1]).toMatchObject({ projectId: project.id, sectionId: projectSection.id, contexts: ['@desk'] });
        await waitFor(() => expect(reorderProjectTasks).toHaveBeenCalledWith(project.id, ['a1', 'new-1', 'a2'], projectSection.id, 'new-1'));
        await waitFor(() => expect((screen.getByRole('combobox', { name: 'New task below' }) as HTMLInputElement).value).toBe(''));
    });

    it.each([
        ['Paint fence', 'someday'],
        ['Paint fence /next', 'next'],
        ['Paint fence /waiting', 'waiting'],
        ['Paint fence /due:2027-03-01', 'next'],
    ])('saves the inline task "%s" as %s when new project tasks start as Someday', async (text, status) => {
        useTaskStore.setState((state) => ({ settings: { ...state.settings, gtd: { defaultProjectTaskStatus: 'someday' } } }));
        const { container, addTask } = renderInsert();
        fireEvent.keyDown(window, { key: 'o' });
        typeAndSubmit(text);
        await waitFor(() => expect(addTask).toHaveBeenCalledTimes(1));
        expect(addTask.mock.calls[0]?.[1]).toMatchObject({ projectId: project.id, sectionId: projectSection.id, status });
        await waitFor(() => expect(rowOrder(container)).toEqual(['a1', 'a2', 'new-1', 'insert', 'b1']));
    });

    it('Shift+O opens the field above the selected task', () => {
        const { container } = renderInsert();
        fireEvent.keyDown(window, { key: 'j' });
        fireEvent.keyDown(window, { key: 'O', shiftKey: true });
        expect(rowOrder(container)).toEqual(['a1', 'insert', 'a2', 'b1']);
        expect(screen.getByRole('combobox', { name: 'New task above' })).toBeInTheDocument();
    });

    it('Esc closes the field without adding a task', () => {
        const { container, addTask } = renderInsert();
        fireEvent.keyDown(window, { key: 'o' });
        fireEvent.keyDown(screen.getByRole('combobox', { name: 'New task below' }), { key: 'Escape' });
        expect(rowOrder(container)).toEqual(['a1', 'a2', 'b1']);
        expect(addTask).not.toHaveBeenCalled();
    });

    it('drops the field when the new task is not shown, so it does not come back later when the task appears', async () => {
        const { container, addTask } = renderInsert();
        addTask.mockImplementationOnce(async () => ({ success: true, id: 'hidden-new' }));
        fireEvent.keyDown(window, { key: 'o' });
        typeAndSubmit('Hidden step');
        await waitFor(() => expect(container.querySelector('[data-inline-task-insert]')).toBeNull());
        const store = storeHolder.current as { allTasks: Task[] };
        const shown = [...store.allTasks, task('hidden-new', 'Hidden step', { sectionId: projectSection.id, order: 5, orderNum: 5 })];
        storeHolder.current = { ...store, allTasks: shown, selectedProjectTasks: shown };
        fireEvent.keyDown(window, { key: 'j' });
        await waitFor(() => expect(rowOrder(container)).toEqual(['a1', 'a2', 'hidden-new', 'b1']));
    });

    it('in Select mode o opens Quick Add instead of a field that Select mode would not show', () => {
        const quickAdd = vi.fn();
        window.addEventListener('mindwtr:quick-add', quickAdd);
        const { container } = renderInsert();
        fireEvent.click(screen.getByRole('button', { name: 'Select' }));
        fireEvent.keyDown(window, { key: 'o' });
        window.removeEventListener('mindwtr:quick-add', quickAdd);
        expect(container.querySelector('[data-inline-task-insert]')).toBeNull();
        expect(quickAdd).toHaveBeenCalledTimes(1);
    });

    it('in a sorted project o opens Quick Add with the selected task\'s project and section', () => {
        const quickAdd = vi.fn();
        window.addEventListener('mindwtr:quick-add', quickAdd);
        const { container } = renderInsert({ selectedProject: { ...project, taskSortBy: 'title' } });
        fireEvent.keyDown(window, { key: 'o' });
        window.removeEventListener('mindwtr:quick-add', quickAdd);
        expect(container.querySelector('[data-inline-task-insert]')).toBeNull();
        expect(quickAdd).toHaveBeenCalledTimes(1);
        expect((quickAdd.mock.calls[0]?.[0] as CustomEvent).detail.initialProps).toMatchObject({
            projectId: project.id,
            sectionId: projectSection.id,
        });
    });
});

describe('ProjectWorkspace Sort once (#1683)', () => {
    const sortTasks = () => [
        task('c', 'Charlie', { sectionId: projectSection.id, order: 0, orderNum: 0 }),
        task('a', 'Alpha', { sectionId: projectSection.id, order: 1, orderNum: 1 }),
        task('b', 'Bravo', { sectionId: projectSection.id, order: 2, orderNum: 2 }),
    ];
    const visibleOrder = (container: HTMLElement) => Array.from(container.querySelectorAll('[data-task-id]'))
        .map((row) => row.getAttribute('data-task-id'));
    const openMenu = () => fireEvent.click(screen.getByRole('button', { name: 'More options: Tasks' }));

    beforeEach(() => {
        vi.clearAllMocks();
        useUiStore.setState({ editingTaskId: null, toasts: [] } as never);
    });

    it('saves the sorted order as the manual order, keeps the same visible order, and offers Undo', async () => {
        const tasks = sortTasks();
        const reorderProjectTasks = vi.fn(async () => undefined);
        const updateProject = vi.fn(async () => ({ success: true }));
        const { container, rerender } = renderWorkspace({
            selectedProject: { ...project, taskSortBy: 'title' },
            allTasks: tasks,
            selectedProjectTasks: tasks,
            sections: [projectSection],
            reorderProjectTasks,
            updateProject,
        });
        const before = visibleOrder(container);
        expect(before).toEqual(['a', 'b', 'c']);

        openMenu();
        fireEvent.click(screen.getByRole('menuitem', { name: 'Save as manual order' }));
        await waitFor(() => expect(updateProject).toHaveBeenCalledWith(project.id, { taskSortBy: 'default' }));
        expect(reorderProjectTasks).toHaveBeenCalledWith(project.id, ['a', 'b', 'c'], projectSection.id);

        const saved = tasks.map((entry) => ({ ...entry, order: ['a', 'b', 'c'].indexOf(entry.id), orderNum: ['a', 'b', 'c'].indexOf(entry.id) }));
        storeHolder.current = makeStore({
            projects: [{ ...project, taskSortBy: 'default' }],
            allTasks: saved,
            selectedProjectTasks: saved,
            sections: [projectSection],
            reorderProjectTasks,
            updateProject,
        });
        rerender(
            <LanguageProvider>
                <DndContext>
                    <ProjectWorkspace {...defaultProps} />
                </DndContext>
            </LanguageProvider>
        );
        expect(visibleOrder(container)).toEqual(before);

        const toasts = useUiStore.getState().toasts;
        const toast = toasts[toasts.length - 1];
        expect(toast?.action).toBeDefined();
        updateProject.mockClear();
        toast?.action?.onClick();
        await waitFor(() => expect(updateProject).toHaveBeenCalledWith(project.id, { taskSortBy: 'title' }));
        expect(reorderProjectTasks).toHaveBeenLastCalledWith(project.id, ['c', 'a', 'b'], projectSection.id);
    });

    it('hides the entry while the project uses the manual order', () => {
        const tasks = sortTasks();
        renderWorkspace({ allTasks: tasks, selectedProjectTasks: tasks, sections: [projectSection] });
        openMenu();
        expect(screen.queryByRole('menuitem', { name: 'Save as manual order' })).toBeNull();
    });
});
