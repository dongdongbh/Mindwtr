import { Profiler } from 'react';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import * as core from '@mindwtr/core';
import { act, render, fireEvent, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TaskItem } from '../components/TaskItem';
import { ProjectNextActionPromptHost } from '../components/Task/ProjectNextActionPromptHost';
import { Area, Project, QUICK_ADD_STATUS_COMMANDS, Section, Task, configureDateFormatting, safeFormatDate, useTaskStore } from '@mindwtr/core';
import { LanguageProvider } from '../contexts/language-context';
import { useUiStore } from '../store/ui-store';
import { updateTaskDatesOfferingUndo } from '../lib/undo-task-dates';
import { takeUndoableAction } from '../lib/undo-registry';
import { holdSyncSave } from '../test/hold-sync-save';

const mockTask: Task = {
    id: '1',
    title: 'Test Task',
    status: 'inbox',
    tags: [],
    contexts: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
};
const initialTaskState = useTaskStore.getState();
const initialUiState = useUiStore.getState();

const createDeferred = <T,>() => {
    let resolve!: (value: T | PromiseLike<T>) => void;
    const promise = new Promise<T>((resolvePromise) => {
        resolve = resolvePromise;
    });
    return { promise, resolve };
};


const setCompletionDateTime = (dialog: HTMLElement, localIso: string) => {
    const [date, time] = localIso.split('T');
    const [year, month, day] = date.split('-');
    fireEvent.change(within(dialog).getByLabelText('Date'), {
        target: { value: `${month}/${day}/${year}` },
    });
    fireEvent.change(within(dialog).getByLabelText('Time'), { target: { value: time } });
};

describe('TaskItem', () => {
    afterEach(() => vi.restoreAllMocks());
    beforeEach(() => {
        act(() => {
            useTaskStore.setState(initialTaskState, true);
            useUiStore.setState(initialUiState, true);
        });
        useUiStore.setState({
            ...useUiStore.getState(),
            editingTaskId: null,
            expandedTaskIds: {},
        });
    });

    it.each([['%John', 'John'], ['%"John Smith"', 'John Smith']])('creates and assigns the person typed as %s in the title of an existing task (#849)', async (typed, name) => {
        const task: Task = { ...mockTask, id: 'person-in-title', title: 'Task name' };
        const updateTask = vi.fn(async () => ({ success: true }));
        useTaskStore.setState({ _allTasks: [task], _allPeople: [], updateTask });
        const view = render(<LanguageProvider><TaskItem task={task} enableDoubleClickEdit /></LanguageProvider>);
        fireEvent.doubleClick(view.getByText(task.title));
        const title = view.getByRole('combobox', { name: 'Title' }) as HTMLInputElement;
        const text = `Task name ${typed}`;
        fireEvent.change(title, { target: { value: text, selectionStart: text.length } });
        fireEvent.click(view.getByRole('option', { name: `New Person "${name}"` }));
        await waitFor(() => expect(title).toHaveValue('Task name'));
        expect(useTaskStore.getState()._allPeople.map((person) => person.name)).toEqual([name]);
        fireEvent.click(view.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(updateTask).toHaveBeenCalledWith(task.id, expect.objectContaining({ assignedTo: name })));
    });

    it('releases editor ownership when a saved task leaves the list before its write returns', async () => {
        const first: Task = { ...mockTask, id: 'deferred-editor', title: 'Defer this task', status: 'next' };
        const second: Task = { ...mockTask, id: 'other-editor', title: 'Edit another task', status: 'next' };
        const write = createDeferred<void>();
        const updateTask = vi.fn(async (id: string, updates: Partial<Task>) => {
            useTaskStore.setState((state) => ({ _allTasks: state._allTasks.map((task) => task.id === id ? { ...task, ...updates } : task) }));
            await write.promise;
            return { success: true };
        });
        useTaskStore.setState({ _allTasks: [first, second], updateTask });
        function VisibleTasks() {
            const tasks = useTaskStore((state) => state._allTasks);
            return <>{tasks.filter((task) => !task.startTime).map((task) => <TaskItem key={task.id} task={task} enableDoubleClickEdit />)}</>;
        }
        const view = render(<LanguageProvider><VisibleTasks /></LanguageProvider>);
        fireEvent.doubleClick(view.getByText(first.title));
        fireEvent.change(view.getByRole('combobox', { name: 'Title' }), { target: { value: `${first.title} /start:tomorrow` } });
        const titleInput = view.getByRole('combobox', { name: 'Title' }) as HTMLInputElement;
        titleInput.setSelectionRange(titleInput.value.length, titleInput.value.length);
        fireEvent.click(titleInput);
        fireEvent.click(await view.findByRole('option', { name: '/start:tomorrow' }));
        await waitFor(() => expect(titleInput).toHaveValue(first.title));
        fireEvent.click(view.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(updateTask).toHaveBeenCalledOnce());
        await waitFor(() => expect(view.queryByRole('combobox', { name: 'Title' })).not.toBeInTheDocument());
        expect(useUiStore.getState().editingTaskId).toBeNull();
        fireEvent.doubleClick(view.getByText(second.title));
        expect(view.getByRole('combobox', { name: 'Title' })).toHaveValue(second.title);
        await act(async () => { write.resolve(); });
        expect(useUiStore.getState().editingTaskId).toBe(second.id);
        expect(view.getByRole('combobox', { name: 'Title' })).toHaveValue(second.title);
    });

    describe('Undo of a quick date change while the task is open (#1728)', () => {
        const dated: Task = { ...mockTask, id: 'open-while-undone', title: 'Call Bob', status: 'next', dueDate: '2026-11-10T09:30' };

        const changeDateWithTaskOpen = async (typedTitle?: string) => {
            useTaskStore.setState({ _allTasks: [dated], _tasksById: new Map([[dated.id, dated]]) });
            function StoredTask() {
                const task = useTaskStore((state) => state._tasksById.get(dated.id));
                return task ? <TaskItem task={task} enableDoubleClickEdit /> : null;
            }
            const view = render(<LanguageProvider><StoredTask /></LanguageProvider>);
            await act(() => updateTaskDatesOfferingUndo(dated.id, { dueDate: '2026-11-20' }, (key) => key));
            fireEvent.doubleClick(view.getByText('Call Bob'));
            const title = view.getByRole('combobox', { name: 'Title' });
            expect(dueRow(view)).toHaveTextContent(safeFormatDate('2026-11-20', 'P'));
            if (typedTitle) fireEvent.change(title, { target: { value: typedTitle } });
            await act(async () => { takeUndoableAction()?.(); });
            await waitFor(() => expect(storedTask()?.dueDate).toBe(dated.dueDate));
            return view;
        };
        const storedTask = () => useTaskStore.getState()._tasksById.get(dated.id);
        const dueRow = (view: ReturnType<typeof render>) => view.getByRole('button', { name: /^Due Date/ });

        it('the editor shows the old date again, and closing it keeps the old date', async () => {
            const view = await changeDateWithTaskOpen();
            expect(dueRow(view)).toHaveTextContent(safeFormatDate(dated.dueDate, 'P'));
            fireEvent.click(view.getByRole('button', { name: 'Cancel' }));
            await waitFor(() => expect(view.queryByRole('combobox', { name: 'Title' })).not.toBeInTheDocument());
            expect(storedTask()?.dueDate).toBe(dated.dueDate);
        });

        it('saving a title typed before Undo keeps the old date', async () => {
            const view = await changeDateWithTaskOpen('Call Bob and Eve');
            expect(view.getByRole('combobox', { name: 'Title' })).toHaveValue('Call Bob and Eve');
            fireEvent.click(view.getByRole('button', { name: 'Save' }));
            await waitFor(() => expect(storedTask()?.title).toBe('Call Bob and Eve'));
            expect(storedTask()?.dueDate).toBe(dated.dueDate);
        });

        it('saving a title typed after Undo keeps the old date', async () => {
            const view = await changeDateWithTaskOpen();
            fireEvent.change(view.getByRole('combobox', { name: 'Title' }), { target: { value: 'Call Eve' } });
            fireEvent.click(view.getByRole('button', { name: 'Save' }));
            await waitFor(() => expect(storedTask()?.title).toBe('Call Eve'));
            expect(storedTask()?.dueDate).toBe(dated.dueDate);
        });
    });

    describe('a wrong time in the editor (#1717)', () => {
        const openStartDate = async (task: Task) => {
            const user = userEvent.setup();
            const updateTask = vi.fn(async () => ({ success: true }));
            useTaskStore.setState({ _allTasks: [task], updateTask, settings: { timeFormat: '24h' } });
            const view = render(<LanguageProvider><TaskItem task={task} enableDoubleClickEdit /></LanguageProvider>);
            fireEvent.doubleClick(view.getByText(task.title));
            await user.type(view.getByRole('combobox', { name: 'Title' }), ' again');
            await user.click(view.getByRole('button', { name: /^Start Date/ }));
            const time = within(view.getByRole('dialog', { name: 'Start Date' })).getByLabelText('Start time');
            return { user, updateTask, view, time };
        };
        const task: Task = { ...mockTask, id: 'wrong-time', status: 'next', startTime: '2026-11-10' };

        it.each(['25:00', '13:'])('Save with %s keeps the editor open and puts the cursor into the time field', async (typed) => {
            const { user, updateTask, view, time } = await openStartDate(task);
            await user.type(time, typed);
            await user.click(view.getByRole('button', { name: 'Save' }));
            expect(updateTask).not.toHaveBeenCalled();
            expect(time).toBeInTheDocument();
            expect(time).toHaveFocus();
            expect(time).toHaveValue(typed);
            expect(await view.findByText(`“${typed}” is not a valid time, so it was not saved.`)).toBeInTheDocument();

            await user.clear(time);
            await user.type(time, '15:00');
            await user.click(view.getByRole('button', { name: 'Save' }));
            await waitFor(() => expect(updateTask).toHaveBeenCalledWith(task.id, expect.objectContaining({
                title: 'Test Task again', startTime: '2026-11-10T15:00',
            })));
        });

        it('Escape goes back to the old time, and Save works again', async () => {
            const { user, updateTask, view, time } = await openStartDate({ ...task, startTime: '2026-11-10T09:15' });
            await user.clear(time);
            await user.type(time, '25:00');
            await user.click(view.getByRole('button', { name: 'Save' }));
            await user.keyboard('{Escape}');
            expect(time).toHaveValue('09:15');
            await user.click(view.getByRole('button', { name: 'Save' }));
            await waitFor(() => expect(updateTask).toHaveBeenCalledWith(task.id, expect.objectContaining({ title: 'Test Task again' })));
        });

        it('Save in the question about unsaved changes goes back to the time field', async () => {
            const { user, updateTask, view, time } = await openStartDate(task);
            await user.type(time, '25:00');
            await user.click(view.getByRole('button', { name: 'Cancel' }));
            const question = view.getByRole('dialog', { name: 'Unsaved changes' });
            await user.click(within(question).getByRole('button', { name: 'Save' }));
            await waitFor(() => expect(view.queryByRole('dialog', { name: 'Unsaved changes' })).not.toBeInTheDocument());
            expect(updateTask).not.toHaveBeenCalled();
            await waitFor(() => expect(time).toHaveFocus());
        });

        it('a click beside the editor does not close it while a wrong time is the only change', async () => {
            const user = userEvent.setup();
            useTaskStore.setState({ _allTasks: [task], settings: { timeFormat: '24h' } });
            const view = render(<LanguageProvider><TaskItem task={task} enableDoubleClickEdit /><p>Beside</p></LanguageProvider>);
            fireEvent.doubleClick(view.getByText(task.title));
            await user.click(view.getByRole('button', { name: /^Start Date/ }));
            await user.type(view.getByLabelText('Start time'), '13:');
            await user.click(view.getByText('Beside'));
            expect(await view.findByText('“13:” is not a valid time, so it was not saved.')).toBeInTheDocument();
        });
    });

    describe('a typed date that the editor has not taken over yet', () => {
        const task: Task = { ...mockTask, id: 'typed-date', title: 'Book the plumber', status: 'next' };
        const typeDueDate = async (typed: string, presentation: 'inline' | 'modal', label = 'Due date') => {
            const user = userEvent.setup();
            const updateTask = vi.fn(async () => ({ success: true }));
            useTaskStore.setState({ _allTasks: [task], updateTask, settings: { dateFormat: 'mdy', gtd: { taskEditor: { presentation } } } });
            const view = render(<LanguageProvider><TaskItem task={task} enableDoubleClickEdit /><p>Beside</p></LanguageProvider>);
            fireEvent.doubleClick(view.getByText(task.title));
            await user.click(view.getByRole('button', { name: /^Due Date/ }));
            await user.type(within(view.getByRole('dialog', { name: 'Due Date' })).getByLabelText(label), typed);
            return { user, updateTask, view };
        };

        it.each(['', '{Tab}', '{Enter}'])('a click beside the editor keeps a short date after "%s", and Save stores it', async (key) => {
            const { user, updateTask, view } = await typeDueDate(`12/25/27${key}`, 'inline');
            await user.click(view.getByText('Beside'));
            await waitFor(() => expect(view.getByRole('button', { name: /^Due Date/ })).toHaveTextContent('12/25/2027'));
            await user.click(view.getByRole('button', { name: 'Save' }));
            await waitFor(() => expect(updateTask).toHaveBeenCalledWith(task.id, expect.objectContaining({ dueDate: '2027-12-25' })));
        });

        it.each(['', '{Tab}', '{Enter}'])('leaving the pop-up editor asks about a short date after "%s", and Save stores it', async (key) => {
            const { user, updateTask, view } = await typeDueDate(`12/25/27${key}`, 'modal');
            await user.click(view.getByRole('button', { name: 'Cancel' }));
            await user.click(within(view.getByRole('dialog', { name: 'Unsaved changes' })).getByRole('button', { name: 'Save' }));
            await waitFor(() => expect(updateTask).toHaveBeenCalledWith(task.id, expect.objectContaining({ dueDate: '2027-12-25' })));
        });

        it.each(['inline', 'modal'] as const)('Ctrl+Enter saves a short date with the cursor still in the field of the %s editor', async (presentation) => {
            const { user, updateTask } = await typeDueDate('12/25/27', presentation);
            await user.keyboard('{Control>}{Enter}{/Control}');
            await waitFor(() => expect(updateTask).toHaveBeenCalledWith(task.id, expect.objectContaining({ dueDate: '2027-12-25' })));
        });

        it('a click beside the editor keeps a date that does not exist in the field and marks it', async () => {
            const { user, updateTask, view } = await typeDueDate('13/45/27', 'inline');
            await user.click(view.getByText('Beside'));
            const field = within(view.getByRole('dialog', { name: 'Due Date' })).getByLabelText('Due date');
            await act(() => new Promise((resolve) => window.setTimeout(resolve, 0)));
            expect(field).toHaveValue('13/45/27');
            expect(field).toHaveAttribute('aria-invalid', 'true');
            expect(updateTask).not.toHaveBeenCalled();
        });

        it.each([['Due date', '13/45/27'], ['Due time', '25:00']])('leaving the pop-up editor asks first when %s holds %s', async (label, typed) => {
            const { user, view } = await typeDueDate(typed, 'modal', label);
            await user.click(view.getByRole('button', { name: 'Cancel' }));
            expect(view.getByRole('dialog', { name: 'Unsaved changes' })).toBeInTheDocument();
        });
    });

    it('renders task title', () => {
        const { getByText } = render(
            <LanguageProvider>
                <TaskItem task={mockTask} />
            </LanguageProvider>
        );
        expect(getByText('Test Task')).toBeInTheDocument();
    });

    it('shows Focus-relative schedule dates with exact field labels and decorative icons', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 10, 10, 8));
        const formatting = core.getDateFormattingConfig();
        configureDateFormatting({ language: 'en', dateFormat: 'ymd', timeFormat: '24h' });
        const task: Task = { ...mockTask, status: 'next', startTime: '2026-11-10T09:15', dueDate: '2026-11-12T14:30' };
        const view = render(<LanguageProvider><TaskItem task={task} relativeScheduleDates /></LanguageProvider>);
        try {
            const start = view.getByLabelText(`Start Date: ${safeFormatDate(task.startTime, 'Pp')}`);
            const due = view.getByLabelText(`Due Date: ${safeFormatDate(task.dueDate, 'Pp')}`);
            expect(start).toHaveTextContent('Today · 09:15');
            expect(due).toHaveTextContent('Thursday · 14:30');
            expect(start).toHaveAttribute('title', start.getAttribute('aria-label'));
            expect(due).toHaveAttribute('title', due.getAttribute('aria-label'));
            expect(start.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
            expect(due.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
            view.rerender(<LanguageProvider><TaskItem task={task} relativeScheduleDates compactMetaEnabled={false} /></LanguageProvider>);
            expect(view.getByText('Today · 09:15')).toBeInTheDocument();
            expect(view.getByLabelText(`Start Date: ${safeFormatDate(task.startTime, 'Pp')}`)).toHaveAttribute('title', `Start Date: ${safeFormatDate(task.startTime, 'Pp')}`);
            view.rerender(<LanguageProvider><TaskItem task={task} /></LanguageProvider>);
            expect(view.queryByText('Today · 09:15')).not.toBeInTheDocument();
            expect(view.getByText(safeFormatDate(task.dueDate, 'Pp'))).toBeInTheDocument();
        } finally {
            view.unmount();
            configureDateFormatting(formatting);
            vi.useRealTimers();
        }
    });

    it('refreshes a Start-only Focus row at midnight and on foreground resume', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 10, 10, 23, 59, 30));
        const task: Task = { ...mockTask, status: 'next', startTime: '2026-11-11' };
        const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
        const view = render(<LanguageProvider><TaskItem task={task} relativeScheduleDates /></LanguageProvider>);
        try {
            expect(view.getByText('Tomorrow')).toBeInTheDocument();
            act(() => { vi.advanceTimersByTime(30_001); });
            expect(view.getByText('Today')).toBeInTheDocument();
            hidden.mockReturnValue(true);
            act(() => { document.dispatchEvent(new Event('visibilitychange')); });
            vi.setSystemTime(new Date(2026, 10, 12));
            expect(view.getByText('Today')).toBeInTheDocument();
            hidden.mockReturnValue(false);
            act(() => { document.dispatchEvent(new Event('visibilitychange')); });
            expect(view.queryByText('Today')).not.toBeInTheDocument();
            expect(view.getByText(safeFormatDate(task.startTime, 'P'))).toBeInTheDocument();
        } finally {
            view.unmount();
            hidden.mockRestore();
            vi.useRealTimers();
        }
    });

    it('copies a task link by pointer or keyboard without selecting or opening the row', async () => {
        const user = userEvent.setup();
        const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
        const onSelect = vi.fn();
        const onToggleSelect = vi.fn();
        const { getByRole } = render(<LanguageProvider>
            <TaskItem task={mockTask} onSelect={onSelect} onToggleSelect={onToggleSelect} />
        </LanguageProvider>);
        const copy = getByRole('button', { name: 'Copy Mindwtr link' });
        await user.click(copy);
        copy.focus();
        await user.keyboard('{Enter}');
        await user.keyboard(' ');
        expect(write).toHaveBeenCalledTimes(3);
        expect(write).toHaveBeenLastCalledWith('mindwtr://open?task=1');
        expect(onSelect).not.toHaveBeenCalled();
        expect(onToggleSelect).not.toHaveBeenCalled();
        expect(useUiStore.getState().editingTaskId).toBeNull();
        expect(useUiStore.getState().expandedTaskIds[mockTask.id]).not.toBe(true);
    });

    it('shows the task section alongside its project metadata', () => {
        const project: Project = {
            id: 'project-launch',
            title: 'Launch plan',
            status: 'active',
            color: '#3b82f6',
            order: 0,
            tagIds: [],
            createdAt: mockTask.createdAt,
            updatedAt: mockTask.updatedAt,
        };
        const section: Section = {
            id: 'section-backups',
            projectId: project.id,
            title: 'Regular Backups implemented',
            order: 0,
            createdAt: mockTask.createdAt,
            updatedAt: mockTask.updatedAt,
        };
        const task: Task = {
            ...mockTask,
            id: 'task-hosting-options',
            title: 'Check out options at hosting provider',
            projectId: project.id,
            sectionId: section.id,
        };

        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [task],
                _allTasks: [task],
                _tasksById: new Map([[task.id, task]]),
                projects: [project],
                _allProjects: [project],
                _projectsById: new Map([[project.id, project]]),
                sections: [section],
                _allSections: [section],
                _sectionsById: new Map([[section.id, section]]),
            }));
        });

        const { getAllByRole, getAllByText } = render(
            <LanguageProvider>
                <TaskItem task={task} />
            </LanguageProvider>
        );

        expect(getAllByText('Launch plan · Regular Backups implemented')).toHaveLength(1);
        expect(getAllByRole('button', { name: /Launch plan · Regular Backups implemented/ })).toHaveLength(1);
    });

    it('opens the quick action menu after the task details are expanded', async () => {
        const user = userEvent.setup();
        const taskWithDescription: Task = {
            ...mockTask,
            description: 'Expanded task note',
        };
        const { findByRole, getByRole } = render(
            <LanguageProvider>
                <TaskItem task={taskWithDescription} />
            </LanguageProvider>
        );

        await user.click(getByRole('button', { name: /toggle task details/i }));
        expect(await findByRole('button', { name: /more options/i })).toBeInTheDocument();
        await waitFor(() => expect(document.body).toHaveTextContent('Expanded task note'));

        await user.click(getByRole('button', { name: /more options/i }));

        expect(await findByRole('menu', { name: /more options/i })).toBeInTheDocument();
    });

    it('stops being a calendar drag source while details are expanded so text stays selectable', async () => {
        const user = userEvent.setup();
        const taskWithDescription: Task = {
            ...mockTask,
            description: 'Copy me',
        };
        const { container, getByRole } = render(
            <LanguageProvider>
                <TaskItem task={taskWithDescription} />
            </LanguageProvider>
        );

        const root = container.querySelector('[data-task-id="1"]') as HTMLElement;
        expect(root.getAttribute('draggable')).toBe('true');

        await user.click(getByRole('button', { name: /toggle task details/i }));
        await waitFor(() => expect(root.getAttribute('draggable')).toBe('false'));

        await user.click(getByRole('button', { name: /toggle task details/i }));
        await waitFor(() => expect(root.getAttribute('draggable')).toBe('true'));
    });

    it('hides the default status selector when the task editor layout hides status', () => {
        act(() => {
            useTaskStore.setState({
                settings: {
                    gtd: {
                        taskEditor: {
                            hidden: ['status'],
                        },
                    },
                },
            });
        });

        const { queryByRole } = render(
            <LanguageProvider>
                <TaskItem task={mockTask} />
            </LanguageProvider>
        );

        expect(queryByRole('combobox', { name: /task status|task\.aria\.status/i })).toBeNull();
    });

    it('enters edit mode when Edit is clicked', () => {
        const { getAllByRole, getByDisplayValue } = render(
            <LanguageProvider>
                <TaskItem task={mockTask} />
            </LanguageProvider>
        );
        const editButtons = getAllByRole('button', { name: /edit/i });
        fireEvent.click(editButtons[0]);
        expect(getByDisplayValue('Test Task')).toBeInTheDocument();
    });

    it('saves an edited title before making the task a project with a typed next action (#1675)', async () => {
        const editableTask: Task = { ...mockTask, id: 'promote-edited-task', status: 'next', description: 'Brainstorm' };
        const updateTask = vi.fn(async () => ({ success: true as const }));
        const promoteTaskToProject = vi.fn();
        const convertChecklistToProject = vi.fn(async (_command: unknown) => ({ success: true as const, id: 'project' }));
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [editableTask],
                _allTasks: [editableTask],
                _tasksById: new Map([[editableTask.id, editableTask]]),
                _allProjects: [], _allAreas: [], _allSections: [],
                updateTask,
                promoteTaskToProject,
                convertChecklistToProject,
            }));
        });
        const view = render(
            <LanguageProvider>
                <TaskItem task={editableTask} />
            </LanguageProvider>
        );

        fireEvent.click(view.getAllByRole('button', { name: /edit/i })[0]);
        fireEvent.change(view.getByDisplayValue('Test Task'), {
            target: { value: 'Edited before promotion' },
        });
        fireEvent.click(view.getByRole('button', { name: /create project from task/i }));
        const dialog = view.getByRole('dialog', { name: /create project from task/i });
        const confirm = within(dialog).getByRole('button', { name: /create project from task/i });
        expect(confirm).toBeDisabled();
        fireEvent.change(within(dialog).getByLabelText('Next action'), { target: { value: 'Call the dealer' } });
        fireEvent.click(confirm);

        await waitFor(() => expect(convertChecklistToProject).toHaveBeenCalledTimes(1));
        expect(updateTask).toHaveBeenCalledWith(editableTask.id, expect.objectContaining({
            title: 'Edited before promotion',
        }));
        expect(updateTask.mock.invocationCallOrder[0]).toBeLessThan(convertChecklistToProject.mock.invocationCallOrder[0]);
        expect(promoteTaskToProject).not.toHaveBeenCalled();
        expect(convertChecklistToProject.mock.calls[0][0]).toMatchObject({
            project: { title: 'Edited before promotion', supportNotes: 'Brainstorm' },
            retired: { id: editableTask.id },
            tasks: [{ title: 'Call the dealer', status: 'next' }],
        });
    });

    it('puts the typed next action before the checklist items and keeps no duplicate of the task (#1675)', async () => {
        const task: Task = { ...mockTask, status: 'next', checklist: [{ id: 'step', title: 'Step', isCompleted: true }] };
        const promote = vi.fn(async (_id: string, _options?: unknown) => ({ success: true, id: 'project' }));
        const convert = vi.fn(async (_command: unknown) => ({ success: true, id: 'project' }));
        act(() => useTaskStore.setState({ _allTasks: [task], _allProjects: [], _allAreas: [], _allSections: [],
            promoteTaskToProject: promote, convertChecklistToProject: convert }));
        const view = render(<LanguageProvider><TaskItem task={task} /></LanguageProvider>);
        fireEvent.click(view.getAllByRole('button', { name: /edit/i })[0]);
        fireEvent.click(view.getByRole('button', { name: /create project from task/i }));
        const dialog = view.getByRole('dialog', { name: /create project from task/i });
        expect(within(dialog).queryByRole('checkbox')).toBeNull();
        expect(within(dialog).getByRole('button', { name: /create project from task/i })).toBeEnabled();
        fireEvent.change(within(dialog).getByLabelText('Next action'), { target: { value: 'Plan' } });
        fireEvent.click(within(dialog).getByRole('button', { name: /create project from task/i }));
        await waitFor(() => expect(convert).toHaveBeenCalledTimes(1));
        expect(promote).not.toHaveBeenCalled();
        expect((convert.mock.calls[0][0] as { tasks: Task[] }).tasks.map((row) => [row.title, row.status]))
            .toEqual([['Plan', 'next'], ['Step', 'done']]);
    });

    it('moves a recurring task into a new project without the dialog, since its schedule cannot move to a project', async () => {
        const task: Task = { ...mockTask, status: 'next', recurrence: { rule: 'daily' } };
        const promote = vi.fn(async (_id: string, _options?: unknown) => ({ success: true, id: 'project' }));
        const convert = vi.fn();
        act(() => useTaskStore.setState({ _allTasks: [task], _allProjects: [], _allAreas: [], _allSections: [],
            promoteTaskToProject: promote, convertChecklistToProject: convert }));
        const view = render(<LanguageProvider><TaskItem task={task} /></LanguageProvider>);
        fireEvent.click(view.getAllByRole('button', { name: /edit/i })[0]);
        fireEvent.click(view.getByRole('button', { name: /create project from task/i }));
        await waitFor(() => expect(promote).toHaveBeenCalledWith(task.id));
        expect(view.queryByRole('dialog', { name: /create project from task/i })).toBeNull();
        expect(convert).not.toHaveBeenCalled();
    });

    it('aborts project promotion when the dirty editor draft cannot be saved', async () => {
        const editableTask: Task = { ...mockTask, id: 'promote-save-failure-task', status: 'next' };
        const updateTask = vi.fn(async () => ({ success: false as const, error: 'Save failed' }));
        const promoteTaskToProject = vi.fn();
        const convertChecklistToProject = vi.fn();
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [editableTask],
                _allTasks: [editableTask],
                _tasksById: new Map([[editableTask.id, editableTask]]),
                updateTask,
                promoteTaskToProject,
                convertChecklistToProject,
            }));
        });
        const view = render(
            <LanguageProvider>
                <TaskItem task={editableTask} />
            </LanguageProvider>
        );

        fireEvent.click(view.getAllByRole('button', { name: /edit/i })[0]);
        const titleInput = view.getByDisplayValue('Test Task');
        fireEvent.change(titleInput, { target: { value: 'Unsaved promotion title' } });
        fireEvent.click(view.getByRole('button', { name: /create project from task/i }));
        const dialog = view.getByRole('dialog', { name: /create project from task/i });
        fireEvent.change(within(dialog).getByLabelText('Next action'), { target: { value: 'Call' } });
        fireEvent.click(within(dialog).getByRole('button', { name: /create project from task/i }));

        await waitFor(() => expect(updateTask).toHaveBeenCalled());
        expect(promoteTaskToProject).not.toHaveBeenCalled();
        expect(convertChecklistToProject).not.toHaveBeenCalled();
        expect(view.getAllByDisplayValue('Unsaved promotion title').length).toBeGreaterThan(0);
    });

    it('keeps Reference status bidirectional and allows its first checklist item (#1416)', async () => {
        const referenceTask: Task = { ...mockTask, id: 'reference-empty-list', status: 'reference' };
        act(() => useTaskStore.setState({
            tasks: [referenceTask], _allTasks: [referenceTask],
            _tasksById: new Map([[referenceTask.id, referenceTask]]),
        }));
        const view = render(<LanguageProvider><TaskItem task={referenceTask} /></LanguageProvider>);
        fireEvent.click(view.getAllByRole('button', { name: /edit/i })[0]);
        expect(view.queryByRole('button', { name: /add to.*focus/i })).toBeNull();
        fireEvent.click(view.getByRole('button', { name: 'Details' }));
        fireEvent.click(view.getByRole('button', { name: /add item/i }));
        fireEvent.change(view.getByPlaceholderText(/item name/i), { target: { value: 'Reusable step' } });
        fireEvent.click(view.getByRole('button', { name: /^Status/ }));
        fireEvent.click(view.getByRole('button', { name: 'Next' }));
        expect(view.queryByRole('dialog', { name: 'Status' })).toBeNull();
        expect(view.getByDisplayValue('Reusable step')).toBeInTheDocument();
        expect(view.getByRole('button', { name: /add to.*focus/i })).toBeInTheDocument();
        fireEvent.click(view.getByRole('button', { name: /^Status/ }));
        fireEvent.click(view.getByRole('button', { name: 'Reference' }));
        expect(view.queryByRole('button', { name: /add to.*focus/i })).toBeNull();
        expect(view.getByDisplayValue('Reusable step')).toBeInTheDocument();
        fireEvent.click(view.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(useTaskStore.getState()._allTasks.find((task) => task.id === referenceTask.id))
            .toMatchObject({ status: 'reference', checklist: [{ title: 'Reusable step', isCompleted: false }] }));
    });

    it('saves an edited Reference without erasing fields hidden by its editor', async () => {
        const referenceTask: Task = {
            ...mockTask,
            id: 'reference-preserved-fields',
            title: 'Vendor notes',
            status: 'reference',
            assignedTo: 'Ada',
            tags: ['#vendor'],
            contexts: ['@phone'],
            location: 'Office',
            priority: 'high',
        };
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [referenceTask],
                _allTasks: [referenceTask],
                _tasksById: new Map([[referenceTask.id, referenceTask]]),
            }));
        });
        const view = render(
            <LanguageProvider>
                <TaskItem task={referenceTask} />
            </LanguageProvider>
        );

        fireEvent.click(view.getAllByRole('button', { name: /edit/i })[0]);
        fireEvent.change(view.getByDisplayValue('Vendor notes'), {
            target: { value: 'Updated vendor notes' },
        });
        fireEvent.click(view.getByRole('button', { name: 'Save' }));

        await waitFor(() => {
            const saved = useTaskStore.getState()._allTasks.find((task) => task.id === referenceTask.id);
            expect(saved).toMatchObject({
                title: 'Updated vendor notes',
                status: 'reference',
                assignedTo: 'Ada',
                tags: ['#vendor'],
                contexts: ['@phone'],
                location: 'Office',
            });
        });
    });

    it('opens the editor in a modal when the setting uses pop-up presentation', async () => {
        act(() => {
            useTaskStore.setState({
                settings: {
                    gtd: {
                        taskEditor: {
                            presentation: 'modal',
                        },
                    },
                },
            });
        });

        const { container, getAllByRole, getByRole, getByDisplayValue } = render(
            <div style={{ transform: 'translateY(120px)' }}>
                <LanguageProvider>
                    <TaskItem task={mockTask} />
                </LanguageProvider>
            </div>
        );

        await act(async () => {
            fireEvent.click(getAllByRole('button', { name: /edit/i })[0]);
        });

        expect(container.querySelector('[role="dialog"]')).toBeNull();
        expect(getByRole('dialog', { name: /edit task/i })).toBeInTheDocument();
        expect(getByDisplayValue('Test Task')).toBeInTheDocument();
    });

    it('focuses the title input when the pop-up editor opens from an external edit request', async () => {
        act(() => {
            useTaskStore.setState({
                settings: {
                    gtd: {
                        taskEditor: {
                            presentation: 'modal',
                        },
                    },
                },
            });
        });

        const { getByDisplayValue, getByRole } = render(
            <LanguageProvider>
                <TaskItem task={mockTask} />
            </LanguageProvider>
        );

        await act(async () => {
            useUiStore.getState().setEditingTaskId(mockTask.id);
            await new Promise((resolve) => window.setTimeout(resolve, 0));
        });

        const dialog = getByRole('dialog', { name: /edit task/i });
        expect(dialog).toBeInTheDocument();
        expect(getByDisplayValue('Test Task')).toHaveFocus();
    });

    it('shows a delete action while editing inbox tasks', async () => {
        act(() => {
            useTaskStore.setState({
                tasks: [mockTask],
                _allTasks: [mockTask],
            } as never);
        });
        const { getAllByRole, queryByRole, findByRole } = render(
            <LanguageProvider>
                <TaskItem task={mockTask} />
            </LanguageProvider>
        );
        await act(async () => {
            fireEvent.click(getAllByRole('button', { name: /edit/i })[0]);
        });
        const deleteButton = await findByRole('button', { name: /^delete$/i });

        await act(async () => {
            fireEvent.click(deleteButton);
        });


        expect(queryByRole('dialog', { name: /^delete$/i })).not.toBeInTheDocument();
        await waitFor(() => {
            const stored = useTaskStore.getState()._allTasks.find((candidate) => candidate.id === mockTask.id);
            expect(stored?.deletedAt).toBeTruthy();
        });


        expect(useUiStore.getState().editingTaskId).toBeNull();
    });

    it('does not show the edit-mode delete action for non-inbox tasks', async () => {
        const nextTask: Task = {
            ...mockTask,
            id: 'next-edit-task',
            status: 'next',
        };
        const { getAllByRole, getByDisplayValue, queryByRole } = render(
            <LanguageProvider>
                <TaskItem task={nextTask} />
            </LanguageProvider>
        );
        await act(async () => {
            fireEvent.click(getAllByRole('button', { name: /edit/i })[0]);
        });
        await waitFor(() => expect(getByDisplayValue('Test Task')).toBeInTheDocument());

        expect(queryByRole('button', { name: /^delete$/i })).not.toBeInTheDocument();
    });

    it('marks the task done from the edit title action', async () => {
        const editableTask: Task = {
            ...mockTask,
            id: 'editor-done-task',
            status: 'next',
        };
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [editableTask],
                _allTasks: [editableTask],
                _tasksById: new Map([[editableTask.id, editableTask]]),
                projects: [],
                _allProjects: [],
                _projectsById: new Map(),
                sections: [],
                _allSections: [],
                _sectionsById: new Map(),
                areas: [],
                _allAreas: [],
                _areasById: new Map(),
            }));
        });
        const { getAllByRole, getByDisplayValue } = render(
            <LanguageProvider>
                <TaskItem task={editableTask} />
            </LanguageProvider>
        );

        await act(async () => {
            fireEvent.click(getAllByRole('button', { name: /edit/i })[0]);
        });
        await waitFor(() => expect(getByDisplayValue('Test Task')).toBeInTheDocument());

        await act(async () => {
            fireEvent.click(getAllByRole('button', { name: 'Done' })[0]);
        });

        await waitFor(() => {
            const updatedTask = useTaskStore.getState()._tasksById.get('editor-done-task');
            expect(updatedTask?.status).toBe('done');
            expect(updatedTask?.completedAt).toBeTruthy();
        });
    });

    it('marks the task done at a chosen time when the edit title action is right-clicked', async () => {
        const editableTask: Task = {
            ...mockTask,
            id: 'editor-backdated-done-task',
            status: 'next',
        };
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [editableTask],
                _allTasks: [editableTask],
                _tasksById: new Map([[editableTask.id, editableTask]]),
                projects: [],
                _allProjects: [],
                _projectsById: new Map(),
                sections: [],
                _allSections: [],
                _sectionsById: new Map(),
                areas: [],
                _allAreas: [],
                _areasById: new Map(),
            }));
        });
        const { getAllByRole, getByDisplayValue, getByRole } = render(
            <LanguageProvider>
                <TaskItem task={editableTask} />
            </LanguageProvider>
        );

        await act(async () => {
            fireEvent.click(getAllByRole('button', { name: /edit/i })[0]);
        });
        await waitFor(() => expect(getByDisplayValue('Test Task')).toBeInTheDocument());
        fireEvent.change(getByDisplayValue('Test Task'), { target: { value: 'Edited before completion' } });

        fireEvent.contextMenu(getAllByRole('button', { name: 'Done' })[0]);

        const dialog = getByRole('dialog', { name: 'Completion time' });
        const completedAtInput = '2026-07-20T09:30';
        setCompletionDateTime(dialog, completedAtInput);
        await act(async () => {
            fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
        });

        await waitFor(() => {
            const updatedTask = useTaskStore.getState()._tasksById.get('editor-backdated-done-task');
            expect(updatedTask?.status).toBe('done');
            expect(updatedTask?.completedAt).toBe(new Date(completedAtInput).toISOString());
            expect(updatedTask?.title).toBe('Edited before completion');
        });
    });

    it('logs time spent when completing through the backdated-complete prompt with the gate on', async () => {
        const editableTask: Task = {
            ...mockTask,
            id: 'time-spent-complete-task',
            status: 'next',
        };
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [editableTask],
                _allTasks: [editableTask],
                _tasksById: new Map([[editableTask.id, editableTask]]),
                projects: [],
                _allProjects: [],
                _projectsById: new Map(),
                sections: [],
                _allSections: [],
                _sectionsById: new Map(),
                areas: [],
                _allAreas: [],
                _areasById: new Map(),
                settings: {
                    features: { pomodoro: true },
                    gtd: { pomodoro: { linkTask: true } },
                },
            }));
        });
        const { getAllByRole, getByRole } = render(
            <LanguageProvider>
                <TaskItem task={editableTask} />
            </LanguageProvider>
        );

        fireEvent.contextMenu(getAllByRole('button', { name: 'Mark Done' })[0]);
        const dialog = getByRole('dialog', { name: 'Completion time' });
        setCompletionDateTime(dialog, '2026-07-20T09:30');
        fireEvent.change(within(dialog).getByLabelText('Time Spent'), { target: { value: '45' } });
        await act(async () => {
            fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
        });

        await waitFor(() => {
            const updatedTask = useTaskStore.getState()._tasksById.get('time-spent-complete-task');
            expect(updatedTask?.status).toBe('done');
            expect(updatedTask?.completedAt).toBe(new Date('2026-07-20T09:30').toISOString());
            expect(updatedTask?.timeSpentMinutes).toBe(45);
        });
    });

    it('does not show the time-spent field or touch timeSpentMinutes when the gate is off', async () => {
        const editableTask: Task = {
            ...mockTask,
            id: 'time-spent-gate-off-task',
            status: 'next',
        };
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [editableTask],
                _allTasks: [editableTask],
                _tasksById: new Map([[editableTask.id, editableTask]]),
                projects: [],
                _allProjects: [],
                _projectsById: new Map(),
                sections: [],
                _allSections: [],
                _sectionsById: new Map(),
                areas: [],
                _allAreas: [],
                _areasById: new Map(),
                settings: {},
            }));
        });
        const { getAllByRole, getByRole } = render(
            <LanguageProvider>
                <TaskItem task={editableTask} />
            </LanguageProvider>
        );

        fireEvent.contextMenu(getAllByRole('button', { name: 'Mark Done' })[0]);
        const dialog = getByRole('dialog', { name: 'Completion time' });
        expect(within(dialog).queryByLabelText('Time Spent')).toBeNull();
        setCompletionDateTime(dialog, '2026-07-20T09:30');
        await act(async () => {
            fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
        });

        await waitFor(() => {
            const updatedTask = useTaskStore.getState()._tasksById.get('time-spent-gate-off-task');
            expect(updatedTask?.status).toBe('done');
            expect(updatedTask?.timeSpentMinutes).toBeUndefined();
        });
    });

    it('clears timeSpentMinutes when the time-spent field is left blank', async () => {
        const editableTask: Task = {
            ...mockTask,
            id: 'time-spent-blank-task',
            status: 'next',
            timeSpentMinutes: 30,
        };
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [editableTask],
                _allTasks: [editableTask],
                _tasksById: new Map([[editableTask.id, editableTask]]),
                projects: [],
                _allProjects: [],
                _projectsById: new Map(),
                sections: [],
                _allSections: [],
                _sectionsById: new Map(),
                areas: [],
                _allAreas: [],
                _areasById: new Map(),
                settings: {
                    features: { pomodoro: true },
                    gtd: { pomodoro: { linkTask: true } },
                },
            }));
        });
        const { getAllByRole, getByRole } = render(
            <LanguageProvider>
                <TaskItem task={editableTask} />
            </LanguageProvider>
        );

        fireEvent.contextMenu(getAllByRole('button', { name: 'Mark Done' })[0]);
        const dialog = getByRole('dialog', { name: 'Completion time' });
        const timeSpentInput = within(dialog).getByLabelText('Time Spent') as HTMLInputElement;
        expect(timeSpentInput.value).toBe('30');
        fireEvent.change(timeSpentInput, { target: { value: '' } });
        setCompletionDateTime(dialog, '2026-07-20T09:30');
        await act(async () => {
            fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
        });

        await waitFor(() => {
            const updatedTask = useTaskStore.getState()._tasksById.get('time-spent-blank-task');
            expect(updatedTask?.status).toBe('done');
            expect(updatedTask?.timeSpentMinutes).toBeUndefined();
        });
    });

    it('never shows the time-spent field when only editing the completion time of an already-done task', async () => {
        const doneTask: Task = {
            ...mockTask,
            id: 'time-spent-edit-mode-task',
            status: 'done',
            completedAt: new Date('2026-07-01T10:00:00.000Z').toISOString(),
            timeSpentMinutes: 20,
        };
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [doneTask],
                _allTasks: [doneTask],
                _tasksById: new Map([[doneTask.id, doneTask]]),
                projects: [],
                _allProjects: [],
                _projectsById: new Map(),
                sections: [],
                _allSections: [],
                _sectionsById: new Map(),
                areas: [],
                _allAreas: [],
                _areasById: new Map(),
                settings: {
                    features: { pomodoro: true },
                    gtd: { pomodoro: { linkTask: true } },
                },
            }));
        });
        const { getByRole } = render(
            <LanguageProvider>
                <TaskItem task={doneTask} />
            </LanguageProvider>
        );

        fireEvent.click(getByRole('button', { name: 'Edit completion time' }));
        const dialog = getByRole('dialog', { name: 'Completion time' });
        expect(within(dialog).queryByLabelText('Time Spent')).toBeNull();
    });

    it('saves an edited completion time on a read-only done row (the Done list), not just opens the prompt', async () => {
        const doneTask: Task = {
            ...mockTask,
            id: 'read-only-completed-at-edit-task',
            status: 'done',
            completedAt: new Date('2026-07-01T10:00:00.000Z').toISOString(),
        };
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [doneTask],
                _allTasks: [doneTask],
                _tasksById: new Map([[doneTask.id, doneTask]]),
                projects: [],
                _allProjects: [],
                _projectsById: new Map(),
                sections: [],
                _allSections: [],
                _sectionsById: new Map(),
                areas: [],
                _allAreas: [],
                _areasById: new Map(),
            }));
        });
        const { getByRole } = render(
            <LanguageProvider>
                <TaskItem task={doneTask} readOnly />
            </LanguageProvider>
        );

        fireEvent.click(getByRole('button', { name: 'Edit completion time' }));
        const dialog = getByRole('dialog', { name: 'Completion time' });
        fireEvent.change(within(dialog).getByLabelText('Time'), { target: { value: '09:15' } });
        await act(async () => {
            fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
        });

        await waitFor(() => {
            const updatedTask = useTaskStore.getState()._tasksById.get(doneTask.id);
            const completedAt = new Date(updatedTask?.completedAt ?? '');
            expect(completedAt.getHours()).toBe(9);
            expect(completedAt.getMinutes()).toBe(15);
        });
    });

    it("stars even an unclarified inbox task for Today's Focus from the editor header", async () => {
        const editableTask: Task = {
            ...mockTask,
            id: 'editor-star-task',
            status: 'inbox',
        };
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [editableTask],
                _allTasks: [editableTask],
                _tasksById: new Map([[editableTask.id, editableTask]]),
                projects: [],
                _allProjects: [],
                _projectsById: new Map(),
                sections: [],
                _allSections: [],
                _sectionsById: new Map(),
                areas: [],
                _allAreas: [],
                _areasById: new Map(),
            }));
        });
        const { getAllByRole, getByDisplayValue, getByRole } = render(
            <LanguageProvider>
                <TaskItem task={editableTask} />
            </LanguageProvider>
        );

        await act(async () => {
            fireEvent.click(getAllByRole('button', { name: /edit/i })[0]);
        });
        await waitFor(() => expect(getByDisplayValue('Test Task')).toBeInTheDocument());

        await act(async () => {
            fireEvent.click(getByRole('button', { name: "Add to today's focus" }));
        });


        expect(useTaskStore.getState()._tasksById.get('editor-star-task')?.isFocusedToday).not.toBe(true);

        await act(async () => {
            fireEvent.click(getAllByRole('button', { name: 'Save' })[0]);
        });

        await waitFor(() => {
            const updatedTask = useTaskStore.getState()._tasksById.get('editor-star-task');
            expect(updatedTask?.isFocusedToday).toBe(true);
            expect(updatedTask?.status).toBe('next');
        });
    });

    it('applies accepted title suggestions as metadata without keeping the token in the title', async () => {
        const editableTask: Task = {
            ...mockTask,
            id: 'editor-title-token-task',
            title: 'Email',
            status: 'next',
        };
        const contextSourceTask: Task = {
            ...mockTask,
            id: 'editor-title-context-source',
            title: 'Context source',
            contexts: ['@work'],
        };
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [editableTask, contextSourceTask],
                _allTasks: [editableTask, contextSourceTask],
                _tasksById: new Map([
                    [editableTask.id, editableTask],
                    [contextSourceTask.id, contextSourceTask],
                ]),
                projects: [],
                _allProjects: [],
                _projectsById: new Map(),
                sections: [],
                _allSections: [],
                _sectionsById: new Map(),
                areas: [],
                _allAreas: [],
                _areasById: new Map(),
            }));
        });

        const { findByRole, getAllByRole, getByDisplayValue, getByRole } = render(
            <LanguageProvider>
                <TaskItem task={editableTask} />
            </LanguageProvider>
        );

        await act(async () => {
            fireEvent.click(getAllByRole('button', { name: /edit/i })[0]);
        });
        const titleInput = getByDisplayValue('Email') as HTMLInputElement;
        fireEvent.change(titleInput, { target: { value: 'Email @wo today' } });
        titleInput.setSelectionRange('Email @wo'.length, 'Email @wo'.length);
        fireEvent.click(titleInput);

        expect(await findByRole('option', { name: '@work' })).toBeInTheDocument();
        await act(async () => {
            fireEvent.keyDown(titleInput, { key: 'Enter' });
        });

        await waitFor(() => expect(titleInput.value).toBe('Email today'));

        await act(async () => {
            fireEvent.click(getByRole('button', { name: 'Save' }));
        });

        await waitFor(() => {
            const updatedTask = useTaskStore.getState()._allTasks.find((task) => task.id === 'editor-title-token-task');
            expect(updatedTask?.title).toBe('Email today');
            expect(updatedTask?.contexts).toEqual(['@work']);
        });
    });


    it('applies an accepted %person suggestion to Assigned To without keeping the token in the title', async () => {
        const editableTask: Task = {
            ...mockTask,
            id: 'editor-title-person-task',
            title: 'Call',
            status: 'next',
        };
        const personSourceTask: Task = {
            ...mockTask,
            id: 'editor-title-person-source',
            title: 'Person source',
            assignedTo: 'Stefan',
        };
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [editableTask, personSourceTask],
                _allTasks: [editableTask, personSourceTask],
                _tasksById: new Map([
                    [editableTask.id, editableTask],
                    [personSourceTask.id, personSourceTask],
                ]),
                projects: [],
                _allProjects: [],
                _projectsById: new Map(),
                sections: [],
                _allSections: [],
                _sectionsById: new Map(),
                areas: [],
                _allAreas: [],
                _areasById: new Map(),
            }));
        });

        const { findByRole, getAllByRole, getByDisplayValue, getByRole } = render(
            <LanguageProvider>
                <TaskItem task={editableTask} />
            </LanguageProvider>
        );

        await act(async () => {
            fireEvent.click(getAllByRole('button', { name: /edit/i })[0]);
        });
        const titleInput = getByDisplayValue('Call') as HTMLInputElement;
        fireEvent.change(titleInput, { target: { value: 'Call %St today' } });
        titleInput.setSelectionRange('Call %St'.length, 'Call %St'.length);
        fireEvent.click(titleInput);

        expect(await findByRole('option', { name: /Stefan/ })).toBeInTheDocument();
        await act(async () => {
            fireEvent.keyDown(titleInput, { key: 'Enter' });
        });

        await waitFor(() => expect(titleInput.value).toBe('Call today'));

        await act(async () => {
            fireEvent.click(getByRole('button', { name: 'Save' }));
        });

        await waitFor(() => {
            const updatedTask = useTaskStore.getState()._allTasks.find((task) => task.id === 'editor-title-person-task');
            expect(updatedTask?.title).toBe('Call today');
            expect(updatedTask?.assignedTo).toBe('Stefan');
        });
    });

    it('applies accepted slash date commands as metadata without keeping the command in the title', async () => {
        const editableTask: Task = {
            ...mockTask,
            id: 'editor-title-slash-date-task',
            title: 'Email',
            status: 'next',
        };
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [editableTask],
                _allTasks: [editableTask],
                _tasksById: new Map([[editableTask.id, editableTask]]),
                projects: [],
                _allProjects: [],
                _projectsById: new Map(),
                sections: [],
                _allSections: [],
                _sectionsById: new Map(),
                areas: [],
                _allAreas: [],
                _areasById: new Map(),
            }));
        });

        const { findByRole, getAllByRole, getByDisplayValue, getByRole } = render(
            <LanguageProvider>
                <TaskItem task={editableTask} />
            </LanguageProvider>
        );

        await act(async () => {
            fireEvent.click(getAllByRole('button', { name: /edit/i })[0]);
        });
        const titleInput = getByDisplayValue('Email') as HTMLInputElement;
        fireEvent.change(titleInput, { target: { value: 'Email /due:2026-05-01 today' } });
        titleInput.setSelectionRange('Email /due:2026-05-01'.length, 'Email /due:2026-05-01'.length);
        fireEvent.click(titleInput);

        expect(await findByRole('option', { name: '/due:2026-05-01' })).toBeInTheDocument();
        await act(async () => {
            fireEvent.keyDown(titleInput, { key: 'Enter' });
        });

        await waitFor(() => expect(titleInput.value).toBe('Email today'));

        await act(async () => {
            fireEvent.click(getByRole('button', { name: 'Save' }));
        });

        await waitFor(() => {
            const updatedTask = useTaskStore.getState()._allTasks.find((task) => task.id === 'editor-title-slash-date-task');
            expect(updatedTask?.title).toBe('Email today');
            expect(updatedTask?.dueDate).toBe('2026-05-01');
        });
    });

    it.each(QUICK_ADD_STATUS_COMMANDS)('applies an accepted /%s status command from the editor title', async (status) => {
        const initialStatus = status === 'next' ? 'inbox' : 'next';
        const editableTask: Task = { ...mockTask, id: `editor-title-status-${status}`, title: 'Email', status: initialStatus };
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [editableTask],
                _allTasks: [editableTask],
                _tasksById: new Map([[editableTask.id, editableTask]]),
            }));
        });

        const { findByRole, getAllByRole, getByDisplayValue, getByRole } = render(
            <LanguageProvider>
                <TaskItem task={editableTask} />
            </LanguageProvider>
        );

        await act(async () => {
            fireEvent.click(getAllByRole('button', { name: /edit/i })[0]);
        });
        const titleInput = getByDisplayValue('Email') as HTMLInputElement;
        fireEvent.change(titleInput, { target: { value: `Email /${status}` } });
        titleInput.setSelectionRange(titleInput.value.length, titleInput.value.length);
        fireEvent.click(titleInput);

        expect(await findByRole('option', { name: `/${status}` })).toBeInTheDocument();
        await act(async () => {
            fireEvent.keyDown(titleInput, { key: 'Enter' });
        });
        await waitFor(() => expect(titleInput.value).toBe('Email'));

        await act(async () => {
            fireEvent.click(getByRole('button', { name: 'Save' }));
        });

        await waitFor(() => {
            expect(useTaskStore.getState()._allTasks.find((task) => task.id === editableTask.id)?.status).toBe(status);
        });
    });

    it('restores the Board order of a Someday task when its move to Next is undone', async () => {
        const someday: Task = { ...mockTask, id: 'promote-undo', title: 'Someday idea', status: 'someday', rev: 1, boardOrder: 5 };
        act(() => {
            useTaskStore.setState((state) => ({ ...state, _allTasks: [someday] }));
        });
        const { getByTitle } = render(
            <LanguageProvider>
                <TaskItem task={someday} />
            </LanguageProvider>
        );
        const latestToast = () => {
            const toasts = useUiStore.getState().toasts;
            return toasts[toasts.length - 1];
        };

        fireEvent.click(getByTitle('Move to Next'));
        await waitFor(() => expect(latestToast()?.action?.label).toBe('Undo'));
        expect(useTaskStore.getState()._tasksById.get(someday.id)).toMatchObject({ status: 'next', boardOrder: undefined });

        act(() => latestToast()!.action!.onClick());

        await waitFor(() => expect(useTaskStore.getState()._tasksById.get(someday.id)).toMatchObject({ status: 'someday', boardOrder: 5 }));
    });

    it.each([
        { command: 'estimate', value: '45m', enabled: true, expected: 'custom:45' },
        { command: 'duration', value: '1h30m', enabled: true, expected: 'custom:90' },
        { command: 'estimate', value: 'invalid', enabled: true, expected: '15min' },
        { command: 'duration', value: 'invalid', enabled: true, expected: '15min' },
        { command: 'estimate', value: '45m', enabled: false, expected: '15min' },
        { command: 'duration', value: '1h30m', enabled: false, expected: '15min' },
    ])('handles editor /$command:$value with time estimates enabled=$enabled', async ({ command, value, enabled, expected }) => {
        const editableTask: Task = { ...mockTask, title: 'Email', status: 'next', timeEstimate: '15min' };
        act(() => {
            useTaskStore.setState({
                tasks: [editableTask],
                _allTasks: [editableTask],
                _tasksById: new Map([[editableTask.id, editableTask]]),
                settings: { features: { timeEstimates: enabled } },
            });
        });
        const view = render(<LanguageProvider><TaskItem task={editableTask} /></LanguageProvider>);
        fireEvent.click(view.getAllByRole('button', { name: /edit/i })[0]);
        const titleInput = view.getByDisplayValue('Email');
        if (!(titleInput instanceof HTMLInputElement)) throw new Error('Expected title input');
        const commandText = `/${command}:${value}`;
        const typedTitle = `Email ${commandText} today`;
        fireEvent.change(titleInput, { target: { value: typedTitle } });
        const caret = `Email ${commandText}`.length;
        titleInput.setSelectionRange(caret, caret);
        fireEvent.click(titleInput);

        if (enabled) {
            expect(await view.findByRole('option', { name: commandText })).toBeInTheDocument();
            await act(async () => {
                fireEvent.keyDown(titleInput, { key: 'Enter' });
            });
        } else {
            expect(view.queryByRole('option', { name: commandText })).not.toBeInTheDocument();
        }
        const expectedTitle = expected === '15min' ? typedTitle : 'Email today';
        await waitFor(() => expect(titleInput.value).toBe(expectedTitle));
        expect(useTaskStore.getState()._tasksById.get(editableTask.id)?.timeEstimate).toBe('15min');

        await act(async () => {
            fireEvent.click(view.getByRole('button', { name: 'Save' }));
        });
        await waitFor(() => {
            expect(useTaskStore.getState()._tasksById.get(editableTask.id)).toMatchObject({
                title: expectedTitle,
                timeEstimate: expected,
            });
        });
    });

    it.each([
        { command: 'remind-due', token: '1d', date: '2030-11-12T17:00', expected: 1440, field: 'dueReminderLeadMinutes' },
        { command: 'remind-start', token: '30m', date: '2030-11-12T09:00', expected: 30, field: 'startReminderLeadMinutes' },
        { command: 'remind-due', token: '1d', date: '2030-11-12', expected: 0, field: 'dueReminderLeadMinutes' },
        { command: 'remind-start', token: '1d', date: '2030-11-12T09:00', expected: 0, field: 'startReminderLeadMinutes' },
        { command: 'remind-start', token: '0m', date: undefined, expected: 0, field: 'startReminderLeadMinutes' },
    ] as const)('applies accepted $command:$token only with supported existing dates', async ({ command, token, date, expected, field }) => {
        const editableTask: Task = { ...mockTask, title: 'Email', status: 'next', dueReminderLeadMinutes: 0, startReminderLeadMinutes: 0,
            ...(command === 'remind-due' ? { dueDate: date } : { startTime: date }) };
        act(() => {
            useTaskStore.setState({ tasks: [editableTask], _allTasks: [editableTask], _tasksById: new Map([[editableTask.id, editableTask]]) });
        });
        const view = render(<LanguageProvider><TaskItem task={editableTask} /></LanguageProvider>);
        fireEvent.click(view.getAllByRole('button', { name: /edit/i })[0]);
        const titleInput = view.getByDisplayValue('Email');
        if (!(titleInput instanceof HTMLInputElement)) throw new Error('Expected title input');
        const commandText = `/${command}:${token}`;
        const typedTitle = `Email ${commandText}`;
        fireEvent.change(titleInput, { target: { value: typedTitle } });
        titleInput.setSelectionRange(typedTitle.length, typedTitle.length);
        fireEvent.click(titleInput);
        expect(await view.findByRole('option', { name: commandText })).toBeInTheDocument();
        await act(async () => { fireEvent.keyDown(titleInput, { key: 'Enter' }); });
        const accepted = expected > 0 || token === '0m';
        await waitFor(() => expect(titleInput.value).toBe(accepted ? 'Email' : typedTitle));
        await act(async () => { fireEvent.click(view.getByRole('button', { name: 'Save' })); });
        await waitFor(() => expect(useTaskStore.getState()._tasksById.get(editableTask.id)?.[field]).toBe(expected));
    });

    it('appends accepted slash notes instead of overwriting an existing description', async () => {
        const editableTask: Task = {
            ...mockTask,
            id: 'editor-title-slash-note-task',
            title: 'Email',
            status: 'next',
            description: 'Existing note',
        };
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [editableTask],
                _allTasks: [editableTask],
                _tasksById: new Map([[editableTask.id, editableTask]]),
                projects: [],
                _allProjects: [],
                _projectsById: new Map(),
                sections: [],
                _allSections: [],
                _sectionsById: new Map(),
                areas: [],
                _allAreas: [],
                _areasById: new Map(),
            }));
        });

        const { findByRole, getAllByRole, getByDisplayValue, getByRole } = render(
            <LanguageProvider>
                <TaskItem task={editableTask} />
            </LanguageProvider>
        );

        await act(async () => {
            fireEvent.click(getAllByRole('button', { name: /edit/i })[0]);
        });
        const titleInput = getByDisplayValue('Email') as HTMLInputElement;
        fireEvent.change(titleInput, { target: { value: 'Email /note:Follow up today' } });
        titleInput.setSelectionRange('Email /note:Follow up'.length, 'Email /note:Follow up'.length);
        fireEvent.click(titleInput);

        expect(await findByRole('option', { name: '/note:Follow up' })).toBeInTheDocument();
        await act(async () => {
            fireEvent.keyDown(titleInput, { key: 'Enter' });
        });

        await waitFor(() => expect(titleInput.value).toBe('Email today'));

        await act(async () => {
            fireEvent.click(getByRole('button', { name: 'Save' }));
        });

        await waitFor(() => {
            const updatedTask = useTaskStore.getState()._allTasks.find((task) => task.id === 'editor-title-slash-note-task');
            expect(updatedTask?.title).toBe('Email today');
            expect(updatedTask?.description).toBe('Existing note\n\nFollow up');
        });
    });

    it('applies an accepted /energy: level as metadata without keeping the command in the title', async () => {
        const editableTask: Task = {
            ...mockTask,
            id: 'editor-title-slash-energy-task',
            title: 'Email',
            status: 'next',
        };
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [editableTask],
                _allTasks: [editableTask],
                _tasksById: new Map([[editableTask.id, editableTask]]),
                projects: [],
                _allProjects: [],
                _projectsById: new Map(),
                sections: [],
                _allSections: [],
                _sectionsById: new Map(),
                areas: [],
                _allAreas: [],
                _areasById: new Map(),
            }));
        });

        const { findByRole, getAllByRole, getByDisplayValue, getByRole } = render(
            <LanguageProvider>
                <TaskItem task={editableTask} />
            </LanguageProvider>
        );

        await act(async () => {
            fireEvent.click(getAllByRole('button', { name: /edit/i })[0]);
        });
        const titleInput = getByDisplayValue('Email') as HTMLInputElement;
        fireEvent.change(titleInput, { target: { value: 'Email /energy:hi today' } });
        titleInput.setSelectionRange('Email /energy:hi'.length, 'Email /energy:hi'.length);
        fireEvent.click(titleInput);

        expect(await findByRole('option', { name: '/energy:high' })).toBeInTheDocument();
        await act(async () => {
            fireEvent.keyDown(titleInput, { key: 'Enter' });
        });

        await waitFor(() => expect(titleInput.value).toBe('Email today'));

        await act(async () => {
            fireEvent.click(getByRole('button', { name: 'Save' }));
        });

        await waitFor(() => {
            const updatedTask = useTaskStore.getState()._allTasks.find((task) => task.id === 'editor-title-slash-energy-task');
            expect(updatedTask?.title).toBe('Email today');
            expect(updatedTask?.energyLevel).toBe('high');
        });
    });

    it('resolves an accepted /area: name against the area list without keeping the command in the title', async () => {
        const editableTask: Task = {
            ...mockTask,
            id: 'editor-title-slash-area-task',
            title: 'Email',
            status: 'next',
        };
        const area = {
            id: 'area-deep-work',
            name: 'Deep Work',
            order: 0,
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
        };
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [editableTask],
                _allTasks: [editableTask],
                _tasksById: new Map([[editableTask.id, editableTask]]),
                projects: [],
                _allProjects: [],
                _projectsById: new Map(),
                sections: [],
                _allSections: [],
                _sectionsById: new Map(),
                areas: [area],
                _allAreas: [area],
                _areasById: new Map([[area.id, area]]),
            }));
        });

        const { findByRole, getAllByRole, getByDisplayValue, getByRole } = render(
            <LanguageProvider>
                <TaskItem task={editableTask} />
            </LanguageProvider>
        );

        await act(async () => {
            fireEvent.click(getAllByRole('button', { name: /edit/i })[0]);
        });
        const titleInput = getByDisplayValue('Email') as HTMLInputElement;
        fireEvent.change(titleInput, { target: { value: 'Email /area:Deep Work today' } });
        titleInput.setSelectionRange('Email /area:Deep Work'.length, 'Email /area:Deep Work'.length);
        fireEvent.click(titleInput);

        expect(await findByRole('option', { name: '/area:Deep Work' })).toBeInTheDocument();
        await act(async () => {
            fireEvent.keyDown(titleInput, { key: 'Enter' });
        });

        await waitFor(() => expect(titleInput.value).toBe('Email today'));

        await act(async () => {
            fireEvent.click(getByRole('button', { name: 'Save' }));
        });

        await waitFor(() => {
            const updatedTask = useTaskStore.getState()._allTasks.find((task) => task.id === 'editor-title-slash-area-task');
            expect(updatedTask?.title).toBe('Email today');
            expect(updatedTask?.areaId).toBe('area-deep-work');
        });
    });

    it('keeps unaccepted quick-add-looking text literal in existing title edits', async () => {
        const editableTask: Task = {
            ...mockTask,
            id: 'editor-title-literal-task',
            title: 'Email',
            status: 'next',
            contexts: [],
            tags: [],
        };
        const project: Project = {
            id: 'project-home',
            title: 'Home',
            status: 'active',
            color: '#000000',
            order: 0,
            tagIds: [],
            createdAt: editableTask.createdAt,
            updatedAt: editableTask.updatedAt,
        };
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [editableTask],
                _allTasks: [editableTask],
                _tasksById: new Map([[editableTask.id, editableTask]]),
                projects: [project],
                _allProjects: [project],
                _projectsById: new Map([[project.id, project]]),
                sections: [],
                _allSections: [],
                _sectionsById: new Map(),
                areas: [],
                _allAreas: [],
                _areasById: new Map(),
            }));
        });

        const { getAllByRole, getByDisplayValue, getByRole } = render(
            <LanguageProvider>
                <TaskItem task={editableTask} />
            </LanguageProvider>
        );

        await act(async () => {
            fireEvent.click(getAllByRole('button', { name: /edit/i })[0]);
        });
        const titleInput = getByDisplayValue('Email') as HTMLInputElement;
        const literalTitle = 'Email @home #note +Home /due:tomorrow';
        fireEvent.change(titleInput, { target: { value: literalTitle } });

        await act(async () => {
            fireEvent.click(getByRole('button', { name: 'Save' }));
        });

        await waitFor(() => {
            const updatedTask = useTaskStore.getState()._allTasks.find((task) => task.id === 'editor-title-literal-task');
            expect(updatedTask?.title).toBe(literalTitle);
            expect(updatedTask?.contexts).toEqual([]);
            expect(updatedTask?.tags).toEqual([]);
            expect(updatedTask?.projectId).toBeUndefined();
            expect(updatedTask?.dueDate).toBeUndefined();
        });
    });

    it('enters edit mode when task title is double-clicked', () => {
        const { getByRole, getByDisplayValue } = render(
            <LanguageProvider>
                <TaskItem task={mockTask} />
            </LanguageProvider>
        );
        fireEvent.doubleClick(getByRole('button', { name: /toggle task details/i }));
        expect(getByDisplayValue('Test Task')).toBeInTheDocument();
    });

    it('does not edit when double-clicking a nested row action', () => {
        const { getByRole, queryByDisplayValue } = render(
            <LanguageProvider>
                <TaskItem task={mockTask} enableDoubleClickEdit />
            </LanguageProvider>
        );
        fireEvent.doubleClick(getByRole('button', { name: /more options/i }));
        expect(queryByDisplayValue('Test Task')).not.toBeInTheDocument();
    });

    it('opens a single editor when the same task renders in multiple rows (Focus grouped by tags)', async () => {
        const multiTagTask: Task = { ...mockTask, tags: ['home', 'errand'] };
        const { getAllByRole, getAllByDisplayValue } = render(
            <LanguageProvider>
                <div>
                    <TaskItem task={multiTagTask} />
                    <TaskItem task={multiTagTask} />
                </div>
            </LanguageProvider>
        );

        const toggles = getAllByRole('button', { name: /toggle task details/i });
        await act(async () => {
            fireEvent.doubleClick(toggles[0]);
        });


        expect(getAllByDisplayValue('Test Task')).toHaveLength(1);

        const titleInput = getAllByDisplayValue('Test Task')[0];
        await act(async () => {
            fireEvent.pointerDown(titleInput);
        });
        expect(getAllByDisplayValue('Test Task')).toHaveLength(1);
    });

    it('does not render checkbox when not in selection mode', () => {
        const { queryByRole } = render(
            <LanguageProvider>
                <TaskItem task={mockTask} />
            </LanguageProvider>
        );
        expect(queryByRole('checkbox')).toBeNull();
    });

    it('toggles selection when checkbox is clicked in selection mode', () => {
        const onToggleSelect = vi.fn();
        const { getByRole } = render(
            <LanguageProvider>
                <TaskItem
                    task={mockTask}
                    selectionMode
                    isMultiSelected={false}
                    onToggleSelect={onToggleSelect}
                />
            </LanguageProvider>
        );
        const checkbox = getByRole('checkbox', { name: /select task/i });
        fireEvent.click(checkbox);
        expect(onToggleSelect).toHaveBeenCalledTimes(1);
    });

    it('shows due date metadata when compact details are enabled', () => {
        const formatting = core.getDateFormattingConfig();
        configureDateFormatting({ language: 'en', dateFormat: 'mdy', systemLocale: 'en-US' });
        const taskWithDueDate: Task = {
            ...mockTask,
            id: 'task-with-due-date',
            dueDate: '2026-03-20',
        };
        const { getByText } = render(
            <LanguageProvider>
                <TaskItem task={taskWithDueDate} compactMetaEnabled />
            </LanguageProvider>
        );
        try {
            expect(getByText(safeFormatDate('2026-03-20', 'P'))).toBeInTheDocument();
        } finally {
            configureDateFormatting(formatting);
        }
    });

    it('formats task dates using the active system short-date pattern', () => {
        const formatting = core.getDateFormattingConfig();
        configureDateFormatting({
            language: 'en',
            dateFormat: 'system',
            systemLocale: 'en-US',
            systemDateFormat: 'dd-MM-yyyy',
        });
        const taskWithDueDate: Task = {
            ...mockTask,
            id: 'task-with-system-due-date',
            dueDate: '2026-11-23',
        };
        const { getByText } = render(
            <LanguageProvider>
                <TaskItem task={taskWithDueDate} compactMetaEnabled />
            </LanguageProvider>
        );
        try {
            expect(getByText('23-11-2026')).toBeInTheDocument();
        } finally {
            configureDateFormatting(formatting);
        }
    });

    it('opens the task quick actions menu on right-click', async () => {
        const menuTask: Task = {
            ...mockTask,
            id: 'quick-actions-task',
        };
        const { container, getByRole, queryByRole } = render(
            <LanguageProvider>
                <TaskItem task={menuTask} />
            </LanguageProvider>
        );

        const row = container.querySelector('[data-task-id="quick-actions-task"]');
        expect(row).toBeTruthy();
        act(() => {
            fireEvent.contextMenu(row!);
        });

        expect(getByRole('menu', { name: /more options/i })).toBeInTheDocument();
        expect(getByRole('menuitem', { name: /start date/i })).toBeInTheDocument();
        expect(getByRole('menuitem', { name: /due date/i })).toBeInTheDocument();
        expect(getByRole('menuitem', { name: /review date/i })).toBeInTheDocument();
        expect(getByRole('menuitem', { name: /copy…/i })).toBeInTheDocument();
        expect(getByRole('menuitem', { name: /move to/i })).toBeInTheDocument();
        expect(getByRole('menuitem', { name: /contexts/i })).toBeInTheDocument();
        expect(getByRole('menuitem', { name: /duplicate/i })).toBeInTheDocument();
        expect(getByRole('menuitem', { name: 'Delete' })).toBeInTheDocument();

        act(() => {


            fireEvent.mouseDown(document.body);
            fireEvent.mouseUp(document.body);
        });
        await waitFor(() => {
            expect(queryByRole('menuitem', { name: /duplicate/i })).toBeNull();
        });
    });

    it('opens the task quick actions menu from the visible affordance button', () => {
        const menuTask: Task = {
            ...mockTask,
            id: 'quick-actions-button-task',
        };
        const { getByRole } = render(
            <LanguageProvider>
                <TaskItem task={menuTask} />
            </LanguageProvider>
        );

        fireEvent.click(getByRole('button', { name: /more options/i }));

        expect(getByRole('menu', { name: /more options/i })).toBeInTheDocument();
        expect(getByRole('menuitem', { name: /duplicate/i })).toBeInTheDocument();
    });

    it('opens duplicated tasks from the quick actions menu', async () => {
        const menuTask: Task = {
            ...mockTask,
            id: 'quick-actions-duplicate-task',
            status: 'waiting',
        };
        act(() => {
            useTaskStore.setState({
                tasks: [menuTask],
                _allTasks: [menuTask],
                _tasksById: new Map([[menuTask.id, menuTask]]),
            });
        });
        const { findByRole, getByRole } = render(
            <LanguageProvider>
                <TaskItem task={menuTask} />
            </LanguageProvider>
        );

        fireEvent.click(getByRole('button', { name: /more options/i }));
        const duplicateItem = await findByRole('menuitem', { name: /duplicate/i });
        await act(async () => {
            fireEvent.click(duplicateItem);
        });

        const duplicatedTask = useTaskStore.getState()._allTasks.find((task) => task.id !== menuTask.id);
        expect(duplicatedTask).toMatchObject({
            title: 'Test Task',
            status: 'waiting',
        });
        expect(useUiStore.getState().editingTaskId).toBe(duplicatedTask?.id);
        expect(useTaskStore.getState().highlightTaskId).toBe(duplicatedTask?.id);
    });

    it('duplicates a completed task from the row button and reveals the copy in the Inbox', async () => {
        const doneTask: Task = {
            ...mockTask,
            id: 'done-duplicate-task',
            status: 'done',
            completedAt: new Date().toISOString(),
        };
        act(() => {
            useTaskStore.setState({
                tasks: [doneTask],
                _allTasks: [doneTask],
                _tasksById: new Map([[doneTask.id, doneTask]]),
            });
        });
        const onNavigate = vi.fn();
        window.addEventListener('mindwtr:navigate', onNavigate as EventListener);

        try {
            const { getByRole } = render(
                <LanguageProvider>
                    <TaskItem task={doneTask} />
                </LanguageProvider>
            );

            await act(async () => {
                fireEvent.click(getByRole('button', { name: /duplicate task/i }));
            });

            const duplicatedTask = useTaskStore.getState()._allTasks.find((task) => task.id !== doneTask.id);
            expect(duplicatedTask).toMatchObject({
                title: 'Test Task',
                status: 'inbox',
            });
            expect(duplicatedTask?.completedAt).toBeUndefined();
            expect(onNavigate).toHaveBeenCalledWith(
                expect.objectContaining({ detail: { view: 'inbox' } }),
            );
        } finally {
            window.removeEventListener('mindwtr:navigate', onNavigate as EventListener);
        }
    });

    it('keeps the age badge off completed rows, archived as well as done', () => {
        const createdAt = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString();
        act(() => {
            useTaskStore.setState({
                settings: { appearance: { showTaskAge: true } },
            });
        });

        const renderWithStatus = (status: Task['status'], id: string) => {
            const task: Task = { ...mockTask, id, status, createdAt, completedAt: new Date().toISOString() };
            act(() => {
                useTaskStore.setState({
                    tasks: [task],
                    _allTasks: [task],
                    _tasksById: new Map([[task.id, task]]),
                });
            });


            const { container } = render(
                <LanguageProvider>
                    <TaskItem task={task} />
                </LanguageProvider>
            );
            return container.textContent ?? '';
        };


        expect(renderWithStatus('next', 'age-next-task')).toContain('5 days old');
        expect(renderWithStatus('done', 'age-done-task')).not.toContain('5 days old');
        expect(renderWithStatus('archived', 'age-archived-task')).not.toContain('5 days old');
    });

    it('duplicates a completed task from the quick actions menu too', async () => {
        const doneTask: Task = {
            ...mockTask,
            id: 'done-menu-duplicate-task',
            status: 'done',
            completedAt: new Date().toISOString(),
        };
        act(() => {
            useTaskStore.setState({
                tasks: [doneTask],
                _allTasks: [doneTask],
                _tasksById: new Map([[doneTask.id, doneTask]]),
            });
        });

        const { container, findByRole, queryByRole } = render(
            <LanguageProvider>
                <TaskItem task={doneTask} />
            </LanguageProvider>
        );


        expect(queryByRole('button', { name: /more options/i })).toBeNull();
        fireEvent.contextMenu(container.querySelector('[data-task-id="done-menu-duplicate-task"]')!);
        const duplicateItem = await findByRole('menuitem', { name: /duplicate/i });
        await act(async () => {
            fireEvent.click(duplicateItem);
        });

        expect(useTaskStore.getState()._allTasks.find((task) => task.id !== doneTask.id)).toMatchObject({
            status: 'inbox',
        });
    });

    it('marks the row while its context menu is open so the menu target is visible (#999)', async () => {
        const nextTask: Task = {
            ...mockTask,
            id: 'context-menu-ring-task',
            status: 'next',
        };
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [nextTask],
                _allTasks: [nextTask],
                projects: [],
                _allProjects: [],
            }));
        });

        const { container, getByRole } = render(
            <LanguageProvider>
                <TaskItem task={nextTask} />
            </LanguageProvider>
        );

        const row = container.querySelector('[data-task-id="context-menu-ring-task"]');
        expect(row).toBeTruthy();


        const rowClassTokens = () => (row as HTMLElement).className.split(/\s+/);
        expect(rowClassTokens()).not.toContain('ring-primary/40');

        fireEvent.contextMenu(row!);
        expect(getByRole('menu')).toBeTruthy();
        expect(rowClassTokens()).toContain('ring-primary/40');
    });

    it('does not offer cancellation for a reference item', () => {
        const referenceTask: Task = {
            ...mockTask,
            id: 'reference-menu-task',
            status: 'reference',
        };
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [referenceTask],
                _allTasks: [referenceTask],
                _tasksById: new Map([[referenceTask.id, referenceTask]]),
            }));
        });

        const { container, queryByRole } = render(
            <LanguageProvider>
                <TaskItem task={referenceTask} />
            </LanguageProvider>
        );
        fireEvent.contextMenu(container.querySelector('[data-task-id="reference-menu-task"]')!);

        expect(queryByRole('menuitem', { name: /cancel task/i })).toBeNull();
    });

    it('adds an eligible next action to today focus from the task quick actions menu', async () => {
        const nextTask: Task = {
            ...mockTask,
            id: 'quick-focus-next-task',
            status: 'next',
        };
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [nextTask],
                _allTasks: [nextTask],
                projects: [],
                _allProjects: [],
            }));
        });

        const { container, getByRole } = render(
            <LanguageProvider>
                <TaskItem task={nextTask} />
            </LanguageProvider>
        );

        const row = container.querySelector('[data-task-id="quick-focus-next-task"]');
        expect(row).toBeTruthy();
        fireEvent.contextMenu(row!);
        fireEvent.click(getByRole('menuitem', { name: /add to today's focus/i }));

        await waitFor(() => {
            const updatedTask = useTaskStore.getState()._allTasks.find((task) => task.id === 'quick-focus-next-task');
            expect(updatedTask?.isFocusedToday).toBe(true);
            expect(updatedTask?.status).toBe('next');
        });
    });

    it('toggles today focus through the selected-row shortcut action', async () => {
        const nextTask: Task = {
            ...mockTask,
            id: 'shortcut-focus-next-task',
            status: 'next',
        };
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [nextTask],
                _allTasks: [nextTask],
                projects: [],
                _allProjects: [],
            }));
        });

        const { container } = render(
            <LanguageProvider>
                <TaskItem task={nextTask} />
            </LanguageProvider>
        );

        const row = container.querySelector('[data-task-id="shortcut-focus-next-task"]');
        fireEvent(row!, new CustomEvent('mindwtr:task-row-action', { detail: 'toggle-focus' }));

        await waitFor(() => {
            const updatedTask = useTaskStore.getState()._allTasks.find((task) => task.id === nextTask.id);
            expect(updatedTask?.isFocusedToday).toBe(true);
        });
    });

    it('starts inline title rename through the selected-row shortcut action', () => {
        const { container, getByRole } = render(
            <LanguageProvider>
                <TaskItem task={mockTask} />
            </LanguageProvider>
        );

        const row = container.querySelector('[data-task-id="1"]');
        fireEvent(row!, new CustomEvent('mindwtr:task-row-action', { detail: 'rename-title' }));

        expect(getByRole('textbox', { name: /rename task/i })).toHaveValue('Test Task');
    });

    describe('in a sequential section', () => {
        const at = '2026-10-01T09:00:00.000Z';
        const project: Project = { id: 'flow', title: 'Flow', status: 'active', color: '#123456', order: 0, tagIds: [], perSectionFlow: true, createdAt: at, updatedAt: at };
        const section: Section = { id: 'steps', projectId: 'flow', title: 'Steps', order: 0, isSequential: true, createdAt: at, updatedAt: at };
        const step = (id: string, order: number, extra: Partial<Task> = {}): Task => ({
            ...mockTask, id, title: id, status: 'next', projectId: 'flow', sectionId: 'steps', order, createdAt: at, updatedAt: at, ...extra,
        });
        const seed = (tasks: Task[]) => act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks, _allTasks: tasks, _tasksById: new Map(tasks.map((task) => [task.id, task])),
                projects: [project], _allProjects: [project], _projectsById: new Map([[project.id, project]]),
                sections: [section], _allSections: [section], _sectionsById: new Map([[section.id, section]]),
            }));
        });
        const focusedIn = (id: string) => useTaskStore.getState()._tasksById.get(id)?.isFocusedToday === true;

        it('blocks the second step from the editor star like the row menu does', async () => {
            const tasks = [step('first-step', 0), step('second-step', 1)];
            seed(tasks);
            const { getAllByRole, getByRole } = render(<LanguageProvider><TaskItem task={tasks[1]} /></LanguageProvider>);
            await act(async () => {
                fireEvent.click(getAllByRole('button', { name: /edit/i })[0]);
            });
            const star = getByRole('button', { name: 'Complete the earlier sequential action before focusing this task.' });
            await act(async () => {
                fireEvent.click(star);
                fireEvent.click(getAllByRole('button', { name: 'Save' })[0]);
            });
            expect(focusedIn('second-step')).toBe(false);
        });

        it('blocks the second step from the toggle-focus shortcut', async () => {
            const tasks = [step('first-step', 0), step('second-step', 1)];
            seed(tasks);
            const { container } = render(<LanguageProvider><TaskItem task={tasks[1]} /></LanguageProvider>);
            fireEvent(container.querySelector('[data-task-id="second-step"]')!, new CustomEvent('mindwtr:task-row-action', { detail: 'toggle-focus' }));
            await act(async () => {});
            expect(focusedIn('second-step')).toBe(false);
        });

        it('stars an inbox first step from the editor', async () => {
            const tasks = [step('first-step', 0, { status: 'inbox' }), step('second-step', 1)];
            seed(tasks);
            const { getAllByRole, getByRole } = render(<LanguageProvider><TaskItem task={tasks[0]} /></LanguageProvider>);
            await act(async () => {
                fireEvent.click(getAllByRole('button', { name: /edit/i })[0]);
            });
            await act(async () => {
                fireEvent.click(getByRole('button', { name: "Add to today's focus" }));
                fireEvent.click(getAllByRole('button', { name: 'Save' })[0]);
            });
            await waitFor(() => expect(focusedIn('first-step')).toBe(true));
        });

        it.each([
            ['a later step is already starred', { isFocusedToday: true }],
            ['a later step is due today', { dueDate: new Date().toISOString() }],
        ])('lets the row menu star the first step when %s', async (_name, later) => {
            const tasks = [step('first-step', 0), step('second-step', 1, later)];
            seed(tasks);
            const { container, getByRole } = render(<LanguageProvider><TaskItem task={tasks[0]} /></LanguageProvider>);
            fireEvent.contextMenu(container.querySelector('[data-task-id="first-step"]')!);
            fireEvent.click(getByRole('menuitem', { name: /add to today's focus/i }));
            await waitFor(() => expect(focusedIn('first-step')).toBe(true));
        });

        it('names Clarify, not the sequence, for an inbox first step in the row menu', () => {
            const tasks = [step('first-step', 0, { status: 'inbox' }), step('second-step', 1)];
            seed(tasks);
            const { container, getByRole } = render(<LanguageProvider><TaskItem task={tasks[0]} /></LanguageProvider>);
            fireEvent.contextMenu(container.querySelector('[data-task-id="first-step"]')!);
            expect(getByRole('menuitem', { name: /add to today's focus/i }))
                .toHaveAttribute('title', 'Clarify this task before adding it to Focus.');
        });
    });

    it('does not add unclarified inbox tasks to today focus from the quick actions menu', () => {
        const inboxTask: Task = {
            ...mockTask,
            id: 'quick-focus-inbox-task',
            status: 'inbox',
        };
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [inboxTask],
                _allTasks: [inboxTask],
                projects: [],
                _allProjects: [],
            }));
        });

        const { container, getByRole } = render(
            <LanguageProvider>
                <TaskItem task={inboxTask} />
            </LanguageProvider>
        );

        const row = container.querySelector('[data-task-id="quick-focus-inbox-task"]');
        expect(row).toBeTruthy();
        fireEvent.contextMenu(row!);
        const focusAction = getByRole('menuitem', { name: /add to today's focus/i });

        expect(focusAction).toBeDisabled();
        expect(focusAction).toHaveAttribute('title', 'Clarify this task before adding it to Focus.');
        expect(useTaskStore.getState()._allTasks.find((task) => task.id === 'quick-focus-inbox-task')?.isFocusedToday)
            .not.toBe(true);
    });

    it('focuses review-due tasks from the quick actions menu without changing their status', async () => {
        const reviewDueTask: Task = {
            ...mockTask,
            id: 'quick-focus-review-task',
            status: 'waiting',
            reviewAt: '2026-01-01T00:00:00.000Z',
        };
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [reviewDueTask],
                _allTasks: [reviewDueTask],
                projects: [],
                _allProjects: [],
            }));
        });

        const { container, getByRole } = render(
            <LanguageProvider>
                <TaskItem task={reviewDueTask} />
            </LanguageProvider>
        );

        const row = container.querySelector('[data-task-id="quick-focus-review-task"]');
        expect(row).toBeTruthy();
        fireEvent.contextMenu(row!);
        fireEvent.click(getByRole('menuitem', { name: /add to today's focus/i }));

        await waitFor(() => {
            const updatedTask = useTaskStore.getState()._allTasks.find((task) => task.id === 'quick-focus-review-task');
            expect(updatedTask?.isFocusedToday).toBe(true);
            expect(updatedTask?.status).toBe('waiting');
        });
    });

    it('updates due date from the task quick actions menu', async () => {
        const quickDueTask: Task = {
            ...mockTask,
            id: 'quick-due-task',
        };
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [quickDueTask],
                _allTasks: [quickDueTask],
                projects: [],
                _allProjects: [],
            }));
        });

        const { container, getByLabelText, getByRole } = render(
            <LanguageProvider>
                <TaskItem task={quickDueTask} />
            </LanguageProvider>
        );

        const row = container.querySelector('[data-task-id="quick-due-task"]');
        expect(row).toBeTruthy();
        fireEvent.contextMenu(row!);
        fireEvent.click(getByRole('menuitem', { name: /due date/i }));
        fireEvent.change(getByLabelText('Due Date', { selector: 'input' }), { target: { value: '2026-05-01' } });
        fireEvent.click(getByRole('button', { name: 'Save' }));

        await waitFor(() => {
            const updatedTask = useTaskStore.getState()._allTasks.find((task) => task.id === 'quick-due-task');
            expect(updatedTask?.dueDate).toBe('2026-05-01');
        });
    });

    it('updates review date from the task quick actions menu', async () => {
        const quickReviewTask: Task = {
            ...mockTask,
            id: 'quick-review-task',
        };
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [quickReviewTask],
                _allTasks: [quickReviewTask],
                projects: [],
                _allProjects: [],
            }));
        });

        const { container, getByLabelText, getByRole } = render(
            <LanguageProvider>
                <TaskItem task={quickReviewTask} />
            </LanguageProvider>
        );

        const row = container.querySelector('[data-task-id="quick-review-task"]');
        expect(row).toBeTruthy();
        fireEvent.contextMenu(row!);
        fireEvent.click(getByRole('menuitem', { name: /review date/i }));
        fireEvent.change(getByLabelText('Review Date', { selector: 'input' }), { target: { value: '2026-05-03' } });
        fireEvent.click(getByRole('button', { name: 'Save' }));

        await waitFor(() => {
            const updatedTask = useTaskStore.getState()._allTasks.find((task) => task.id === 'quick-review-task');
            expect(updatedTask?.reviewAt).toBe('2026-05-03');
        });
    });

    it('updates area from the task quick actions menu', async () => {
        const quickAreaTask: Task = {
            ...mockTask,
            id: 'quick-area-task',
        };
        const workArea: Area = {
            id: 'area-work',
            name: 'Work',
            color: '#3b82f6',
            order: 0,
            createdAt: '2026-05-01T00:00:00.000Z',
            updatedAt: '2026-05-01T00:00:00.000Z',
        };
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [quickAreaTask],
                _allTasks: [quickAreaTask],
                projects: [],
                _allProjects: [],
                areas: [workArea],
                _allAreas: [workArea],
            }));
        });

        const { container, getByRole } = render(
            <LanguageProvider>
                <TaskItem task={quickAreaTask} />
            </LanguageProvider>
        );

        const row = container.querySelector('[data-task-id="quick-area-task"]');
        expect(row).toBeTruthy();
        fireEvent.contextMenu(row!);
        fireEvent.click(getByRole('menuitem', { name: /move to/i }));
        const destinationDialog = getByRole('dialog', { name: 'Destination' });
        fireEvent.click(within(destinationDialog).getByRole('button', { name: 'Destination' }));
        fireEvent.click(getByRole('option', { name: 'Work' }));
        fireEvent.click(within(destinationDialog).getByRole('button', { name: 'Save' }));

        await waitFor(() => {
            const updatedTask = useTaskStore.getState()._allTasks.find((task) => task.id === 'quick-area-task');
            expect(updatedTask?.areaId).toBe('area-work');
        });
    });

    it('updates contexts from the task quick actions menu', async () => {
        const quickContextTask: Task = {
            ...mockTask,
            id: 'quick-context-task',
        };
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [quickContextTask],
                _allTasks: [quickContextTask],
                projects: [],
                _allProjects: [],
            }));
        });

        const { container, getByLabelText, getByRole } = render(
            <LanguageProvider>
                <TaskItem task={quickContextTask} />
            </LanguageProvider>
        );

        const row = container.querySelector('[data-task-id="quick-context-task"]');
        expect(row).toBeTruthy();
        fireEvent.contextMenu(row!);
        fireEvent.click(getByRole('menuitem', { name: /contexts/i }));
        fireEvent.change(getByLabelText('Contexts', { selector: 'input' }), { target: { value: '@office, @errands' } });
        fireEvent.click(getByRole('button', { name: 'Save' }));

        await waitFor(() => {
            const updatedTask = useTaskStore.getState()._allTasks.find((task) => task.id === 'quick-context-task');
            expect(updatedTask?.contexts).toEqual(['@office', '@errands']);
        });
    });

    it('offers full context autocomplete from the task quick actions menu', async () => {
        const quickContextTask: Task = {
            ...mockTask,
            id: 'quick-context-autocomplete-task',
        };
        const contextSourceTasks: Task[] = [
            ['context-alpha', '@alpha', '2026-02-08T00:00:00.000Z'],
            ['context-beta', '@beta', '2026-02-07T00:00:00.000Z'],
            ['context-delta', '@delta', '2026-02-06T00:00:00.000Z'],
            ['context-gamma', '@gamma', '2026-02-05T00:00:00.000Z'],
            ['context-office', '@office', '2026-02-04T00:00:00.000Z'],
            ['context-home', '@home', '2026-02-03T00:00:00.000Z'],
        ].map(([id, context, updatedAt]) => ({
            ...mockTask,
            id,
            contexts: [context],
            updatedAt,
        }));
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [quickContextTask, ...contextSourceTasks],
                _allTasks: [quickContextTask, ...contextSourceTasks],
                projects: [],
                _allProjects: [],
            }));
        });

        const { container, findByRole, getByLabelText, getByRole } = render(
            <LanguageProvider>
                <TaskItem task={quickContextTask} />
            </LanguageProvider>
        );

        const row = container.querySelector('[data-task-id="quick-context-autocomplete-task"]');
        expect(row).toBeTruthy();
        fireEvent.contextMenu(row!);
        fireEvent.click(getByRole('menuitem', { name: /contexts/i }));
        const input = getByLabelText('Contexts', { selector: 'input' }) as HTMLInputElement;
        fireEvent.focus(input);
        fireEvent.change(input, { target: { value: '@ho' } });

        expect(await findByRole('option', { name: '@home' })).toBeInTheDocument();

        fireEvent.keyDown(input, { key: 'Enter' });

        expect(input).toHaveValue('@home');
    });

    it('applies inset ring style when selected to avoid clipped borders', () => {
        const { container } = render(
            <LanguageProvider>
                <TaskItem task={mockTask} isSelected />
            </LanguageProvider>
        );
        const root = container.querySelector('[data-task-id="1"]');
        expect(root).toBeTruthy();
        expect(root?.className).toContain('ring-inset');
    });

    it('shows the selected row treatment while keyboard focus is inside the task card', () => {
        const { container } = render(
            <LanguageProvider>
                <TaskItem task={mockTask} />
            </LanguageProvider>
        );
        const root = container.querySelector('[data-task-id="1"]');
        expect(root).toBeTruthy();
        expect(root?.className).toContain('focus-within:ring-2');
        expect(root?.className).toContain('focus-within:bg-primary/5');
    });

    it('includes archived in the task status selector', () => {
        const { getByLabelText, getByRole } = render(
            <LanguageProvider>
                <TaskItem task={mockTask} />
            </LanguageProvider>
        );
        fireEvent.click(getByLabelText(/task status/i));
        expect(getByRole('option', { name: 'Archived' })).toBeInTheDocument();
    });

    it('prompts for assigned to when changing status to waiting', async () => {
        const nextTask: Task = {
            ...mockTask,
            id: 'waiting-select-task',
            status: 'next',
        };
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [nextTask],
                _allTasks: [nextTask],
                projects: [],
                _allProjects: [],
            }));
        });

        const { getByLabelText, getByPlaceholderText, getByRole, getByText } = render(
            <LanguageProvider>
                <TaskItem task={nextTask} />
            </LanguageProvider>
        );

        const statusSelect = getByLabelText(/task status/i) as HTMLButtonElement;
        statusSelect.focus();
        expect(statusSelect).toHaveFocus();

        fireEvent.click(statusSelect);
        fireEvent.click(getByRole('option', { name: 'Waiting' }));

        expect(getByText('Who/what are you waiting for?')).toBeInTheDocument();
        expect(statusSelect).not.toHaveFocus();
        fireEvent.change(getByPlaceholderText('Who is this waiting for?'), { target: { value: 'Alex' } });
        fireEvent.click(getByRole('button', { name: 'Save' }));

        await waitFor(() => {
            const updatedTask = useTaskStore.getState()._allTasks.find((task) => task.id === 'waiting-select-task');
            expect(updatedTask?.status).toBe('waiting');
            expect(updatedTask?.assignedTo).toBe('Alex');
        });
    });

    it('closes a waiting prompt and rejects its stale confirmation after the project archives', async () => {
        const activeProject: Project = {
            id: 'project-waiting-guard',
            title: 'Waiting guard',
            status: 'active',
            color: '#3b82f6',
            order: 0,
            tagIds: [],
            createdAt: mockTask.createdAt,
            updatedAt: mockTask.updatedAt,
        };
        const guardedTask: Task = {
            ...mockTask,
            id: 'waiting-guard-task',
            status: 'next',
            projectId: activeProject.id,
        };
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [guardedTask],
                _allTasks: [guardedTask],
                _tasksById: new Map([[guardedTask.id, guardedTask]]),
                projects: [activeProject],
                _allProjects: [activeProject],
                _projectsById: new Map([[activeProject.id, activeProject]]),
            }));
        });

        const view = render(
            <LanguageProvider>
                <TaskItem task={guardedTask} project={activeProject} />
            </LanguageProvider>
        );
        fireEvent.click(view.getByLabelText(/task status/i));
        fireEvent.click(view.getByRole('option', { name: 'Waiting' }));
        fireEvent.change(view.getByPlaceholderText('Who is this waiting for?'), { target: { value: 'Alex' } });
        const staleSave = view.getByRole('button', { name: 'Save' });
        const archivedProject = { ...activeProject, status: 'archived' as const };

        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                projects: [archivedProject],
                _allProjects: [archivedProject],
                _projectsById: new Map([[archivedProject.id, archivedProject]]),
            }));
        });
        view.rerender(
            <LanguageProvider>
                <TaskItem task={guardedTask} project={archivedProject} interactionDisabled />
            </LanguageProvider>
        );
        fireEvent.click(staleSave);
        await act(async () => { await Promise.resolve(); });

        expect(view.queryByText('Who/what are you waiting for?')).not.toBeInTheDocument();
        const storedTask = useTaskStore.getState()._tasksById.get(guardedTask.id);
        expect(storedTask?.status).toBe('next');
        expect(storedTask?.assignedTo).toBeUndefined();
    });

    it('rechecks project ownership after the waiting status move resolves', async () => {
        const activeProject: Project = {
            id: 'project-waiting-continuation',
            title: 'Waiting continuation',
            status: 'active',
            color: '#3b82f6',
            order: 0,
            tagIds: [],
            createdAt: mockTask.createdAt,
            updatedAt: mockTask.updatedAt,
        };
        const guardedTask: Task = {
            ...mockTask,
            id: 'waiting-continuation-task',
            status: 'next',
            projectId: activeProject.id,
        };
        const moved = createDeferred<{ success: boolean }>();
        const moveTask = vi.fn(() => moved.promise);
        const updateTask = vi.fn().mockResolvedValue({ success: true });
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [guardedTask],
                _allTasks: [guardedTask],
                _tasksById: new Map([[guardedTask.id, guardedTask]]),
                projects: [activeProject],
                _allProjects: [activeProject],
                _projectsById: new Map([[activeProject.id, activeProject]]),
                moveTask,
                updateTask,
            }));
        });

        const view = render(
            <LanguageProvider>
                <TaskItem task={guardedTask} project={activeProject} />
            </LanguageProvider>
        );
        fireEvent.click(view.getByLabelText(/task status/i));
        fireEvent.click(view.getByRole('option', { name: 'Waiting' }));
        fireEvent.change(view.getByPlaceholderText('Who is this waiting for?'), { target: { value: 'Alex' } });
        fireEvent.click(view.getByRole('button', { name: 'Save' }));
        expect(moveTask).toHaveBeenCalledWith(guardedTask.id, 'waiting');

        const archivedProject = { ...activeProject, status: 'archived' as const };
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                projects: [archivedProject],
                _allProjects: [archivedProject],
                _projectsById: new Map([[archivedProject.id, archivedProject]]),
            }));
        });
        view.rerender(
            <LanguageProvider>
                <TaskItem task={guardedTask} project={archivedProject} interactionDisabled />
            </LanguageProvider>
        );
        await act(async () => {
            moved.resolve({ success: true });
            await moved.promise;
        });

        expect(updateTask).not.toHaveBeenCalled();
    });

    it('closes a completion-time prompt and rejects its stale confirmation after archive', async () => {
        const activeProject: Project = {
            id: 'project-completion-guard',
            title: 'Completion guard',
            status: 'active',
            color: '#3b82f6',
            order: 0,
            tagIds: [],
            createdAt: mockTask.createdAt,
            updatedAt: mockTask.updatedAt,
        };
        const guardedTask: Task = {
            ...mockTask,
            id: 'completion-guard-task',
            status: 'next',
            projectId: activeProject.id,
        };
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [guardedTask],
                _allTasks: [guardedTask],
                _tasksById: new Map([[guardedTask.id, guardedTask]]),
                projects: [activeProject],
                _allProjects: [activeProject],
                _projectsById: new Map([[activeProject.id, activeProject]]),
            }));
        });
        const view = render(
            <LanguageProvider>
                <TaskItem task={guardedTask} project={activeProject} />
            </LanguageProvider>
        );
        fireEvent.contextMenu(view.getAllByRole('button', { name: 'Mark Done' })[0]);
        const dialog = view.getByRole('dialog', { name: 'Completion time' });
        setCompletionDateTime(dialog, '2026-08-31T09:30');
        const staleSave = within(dialog).getByRole('button', { name: 'Save' });
        const archivedProject = { ...activeProject, status: 'archived' as const };

        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                projects: [archivedProject],
                _allProjects: [archivedProject],
                _projectsById: new Map([[archivedProject.id, archivedProject]]),
            }));
        });
        view.rerender(
            <LanguageProvider>
                <TaskItem task={guardedTask} project={archivedProject} interactionDisabled />
            </LanguageProvider>
        );
        fireEvent.click(staleSave);
        await act(async () => { await Promise.resolve(); });

        expect(view.queryByRole('dialog', { name: 'Completion time' })).not.toBeInTheDocument();
        const storedTask = useTaskStore.getState()._tasksById.get(guardedTask.id);
        expect(storedTask?.status).toBe('next');
        expect(storedTask?.completedAt).toBeUndefined();
    });

    it('prompts for a new next action after completing the last next project task', async () => {
        const projectTask: Task = {
            ...mockTask,
            id: 'project-last-next',
            title: 'Finish current step',
            status: 'next',
            projectId: 'project-1',
        };
        const project: Project = {
            id: 'project-1',
            title: 'Launch plan',
            status: 'active',
            color: '#3b82f6',
            order: 0,
            tagIds: [],
            createdAt: projectTask.createdAt,
            updatedAt: projectTask.updatedAt,
        };
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [projectTask],
                _allTasks: [projectTask],
                projects: [project],
                _allProjects: [project],
                sections: [],
                _allSections: [],
                areas: [],
                _allAreas: [],
            }));
        });

        const { getByPlaceholderText, getByRole } = render(
            <LanguageProvider>
                <TaskItem task={projectTask} />
                <ProjectNextActionPromptHost />
            </LanguageProvider>
        );

        fireEvent.click(getByRole('button', { name: 'Mark Done' }));

        await waitFor(() => {
            expect(getByRole('dialog', { name: /what's the next action/i })).toBeInTheDocument();
        });
        fireEvent.change(getByPlaceholderText('New next action...'), { target: { value: 'Call Alex' } });
        fireEvent.click(getByRole('button', { name: 'Add next action' }));

        await waitFor(() => {
            const createdTask = useTaskStore.getState()._allTasks.find((task) => task.title === 'Call Alex');
            expect(createdTask).toMatchObject({
                status: 'next',
                projectId: 'project-1',
            });
        });
    });

    it.each([
        { retarget: false, failFlush: false },
        { retarget: true, failFlush: false },
        { retarget: false, failFlush: true },
    ])('opens the saved Inbox task with retarget=$retarget and persistence retry=$failFlush', async ({ retarget, failFlush }) => {
        const flush = createDeferred<void>();
        const flushSave = vi.spyOn(core, 'flushPendingSave').mockResolvedValue(undefined);
        if (failFlush) flushSave.mockImplementationOnce(() => flush.promise.then(() => { throw new Error('Disk unavailable'); }));
        const persistSnapshot = vi.fn().mockResolvedValue(undefined);
        const project: Project = {
            id: 'project-save-edit',
            title: 'Launch plan',
            status: 'active',
            color: '#3b82f6',
            order: 0,
            tagIds: [],
            createdAt: mockTask.createdAt,
            updatedAt: mockTask.updatedAt,
        };
        const section: Section = {
            id: 'section-save-edit',
            projectId: project.id,
            title: 'Release',
            order: 0,
            createdAt: mockTask.createdAt,
            updatedAt: mockTask.updatedAt,
        };
        const projectTask: Task = {
            ...mockTask,
            id: 'project-save-edit-owner',
            title: 'Finish current step',
            status: 'next',
            projectId: project.id,
            sectionId: section.id,
        };
        const otherProject: Project = { ...project, id: 'other-project', title: 'OtherProject' };
        const targetProject = retarget ? otherProject : project;
        const addTask = vi.fn().mockResolvedValue({ success: true, id: 'fresh-next-action' });
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [projectTask],
                _allTasks: [projectTask],
                _tasksById: new Map([[projectTask.id, projectTask]]),
                projects: [project, otherProject],
                _allProjects: [project, otherProject],
                _projectsById: new Map([[project.id, project], [otherProject.id, otherProject]]),
                sections: [section],
                _allSections: [section],
                _sectionsById: new Map([[section.id, section]]),
                areas: [],
                _allAreas: [],
                addTask,
                persistSnapshot,
            }));
        });

        const view = render(
            <LanguageProvider>
                <TaskItem task={projectTask} project={project} />
                <ProjectNextActionPromptHost />
            </LanguageProvider>
        );
        fireEvent.click(view.getByRole('button', { name: 'Mark Done' }));
        await waitFor(() => {
            expect(view.getByRole('dialog', { name: /what's the next action/i })).toBeInTheDocument();
        });
        fireEvent.change(view.getByPlaceholderText('New next action...'), {
            target: { value: `Clarify launch /inbox${retarget ? ' +OtherProject' : ''}` },
        });
        fireEvent.click(view.getByRole('button', { name: /save & edit/i }));

        if (failFlush) {
            await waitFor(() => expect(flushSave).toHaveBeenCalledOnce());
            expect(useUiStore.getState().editingTaskId).toBeNull();
            await act(async () => { flush.resolve(); });
            await waitFor(() => expect(view.getByRole('button', { name: /save & edit/i })).toBeEnabled());
            expect(view.getByPlaceholderText('New next action...')).toBeDisabled();
            expect(useUiStore.getState().editingTaskId).toBeNull();
            fireEvent.click(view.getByRole('button', { name: /save & edit/i }));
        }

        await waitFor(() => {
            expect(addTask).toHaveBeenCalledWith('Clarify launch', {
                projectId: targetProject.id,
                ...(retarget ? {} : { sectionId: section.id }),
                status: 'inbox',
            });
            expect(useUiStore.getState().editingTaskId).toBe('fresh-next-action');
        });
        expect(useTaskStore.getState().highlightTaskId).toBe('fresh-next-action');
        expect(useUiStore.getState().projectView.selectedProjectId).toBe(targetProject.id);
        expect(view.queryByRole('dialog', { name: /what's the next action/i })).not.toBeInTheDocument();
        expect(addTask).toHaveBeenCalledOnce();
        if (failFlush) expect(persistSnapshot).toHaveBeenCalledOnce();
    });

    it('keeps the next-action draft and editor closed when Save & edit fails', async () => {
        const projectTask: Task = {
            ...mockTask,
            id: 'project-save-edit-failure-owner',
            title: 'Finish current step',
            status: 'next',
            projectId: 'project-save-edit-failure',
        };
        const project: Project = {
            id: 'project-save-edit-failure',
            title: 'Launch plan',
            status: 'active',
            color: '#3b82f6',
            order: 0,
            tagIds: [],
            createdAt: mockTask.createdAt,
            updatedAt: mockTask.updatedAt,
        };
        const addTask = vi.fn().mockResolvedValue({ success: false, error: 'Disk unavailable' });
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [projectTask],
                _allTasks: [projectTask],
                _tasksById: new Map([[projectTask.id, projectTask]]),
                projects: [project],
                _allProjects: [project],
                _projectsById: new Map([[project.id, project]]),
                sections: [],
                _allSections: [],
                areas: [],
                _allAreas: [],
                addTask,
            }));
        });

        const view = render(
            <LanguageProvider>
                <TaskItem task={projectTask} project={project} />
                <ProjectNextActionPromptHost />
            </LanguageProvider>
        );
        fireEvent.click(view.getByRole('button', { name: 'Mark Done' }));
        await waitFor(() => {
            expect(view.getByRole('dialog', { name: /what's the next action/i })).toBeInTheDocument();
        });
        const input = view.getByPlaceholderText('New next action...');
        fireEvent.change(input, { target: { value: 'Keep this draft' } });
        fireEvent.click(view.getByRole('button', { name: /save & edit/i }));

        await waitFor(() => expect(addTask).toHaveBeenCalledTimes(1));
        expect(input).toHaveValue('Keep this draft');
        expect(view.getByRole('dialog', { name: /what's the next action/i })).toBeInTheDocument();
        expect(useUiStore.getState().editingTaskId).toBeNull();
    });

    it('prevents duplicate next-action saves while the first request is pending', async () => {
        const projectTask: Task = {
            ...mockTask,
            id: 'project-save-edit-pending-owner',
            status: 'next',
            projectId: 'project-save-edit-pending',
        };
        const project: Project = {
            id: 'project-save-edit-pending',
            title: 'Launch plan',
            status: 'active',
            color: '#3b82f6',
            order: 0,
            tagIds: [],
            createdAt: mockTask.createdAt,
            updatedAt: mockTask.updatedAt,
        };
        const pending = createDeferred<{ success: boolean; id: string }>();
        const addTask = vi.fn().mockReturnValue(pending.promise);
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [projectTask],
                _allTasks: [projectTask],
                _tasksById: new Map([[projectTask.id, projectTask]]),
                projects: [project],
                _allProjects: [project],
                _projectsById: new Map([[project.id, project]]),
                sections: [],
                _allSections: [],
                areas: [],
                _allAreas: [],
                addTask,
            }));
        });

        const view = render(
            <LanguageProvider>
                <TaskItem task={projectTask} project={project} />
                <ProjectNextActionPromptHost />
            </LanguageProvider>
        );
        fireEvent.click(view.getByRole('button', { name: 'Mark Done' }));
        await waitFor(() => {
            expect(view.getByRole('dialog', { name: /what's the next action/i })).toBeInTheDocument();
        });
        fireEvent.change(view.getByPlaceholderText('New next action...'), {
            target: { value: 'Create once' },
        });
        const saveAndEdit = view.getByRole('button', { name: /save & edit/i });
        fireEvent.click(saveAndEdit);
        fireEvent.click(saveAndEdit);
        fireEvent.click(view.getByRole('button', { name: /add next action/i }));

        expect(addTask).toHaveBeenCalledTimes(1);
        expect(saveAndEdit).toBeDisabled();
        await act(async () => {
            pending.resolve({ success: true, id: 'created-once' });
            await pending.promise;
        });
    });

    it('does not open a saved task after its Save & edit prompt becomes stale', async () => {
        const projectTask: Task = {
            ...mockTask,
            id: 'project-save-edit-stale-owner',
            status: 'next',
            projectId: 'project-save-edit-stale',
        };
        const project: Project = {
            id: 'project-save-edit-stale',
            title: 'Launch plan',
            status: 'active',
            color: '#3b82f6',
            order: 0,
            tagIds: [],
            createdAt: mockTask.createdAt,
            updatedAt: mockTask.updatedAt,
        };
        const pending = createDeferred<{ success: boolean; id: string }>();
        const addTask = vi.fn().mockReturnValue(pending.promise);
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [projectTask],
                _allTasks: [projectTask],
                _tasksById: new Map([[projectTask.id, projectTask]]),
                projects: [project],
                _allProjects: [project],
                _projectsById: new Map([[project.id, project]]),
                sections: [],
                _allSections: [],
                areas: [],
                _allAreas: [],
                addTask,
            }));
        });

        const view = render(
            <LanguageProvider>
                <TaskItem task={projectTask} project={project} />
                <ProjectNextActionPromptHost />
            </LanguageProvider>
        );
        fireEvent.click(view.getByRole('button', { name: 'Mark Done' }));
        await waitFor(() => {
            expect(view.getByRole('dialog', { name: /what's the next action/i })).toBeInTheDocument();
        });
        fireEvent.change(view.getByPlaceholderText('New next action...'), {
            target: { value: 'Do not reopen' },
        });
        fireEvent.click(view.getByRole('button', { name: /save & edit/i }));

        const archivedProject = { ...project, status: 'archived' as const };
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                projects: [],
                _allProjects: [archivedProject],
                _projectsById: new Map([[archivedProject.id, archivedProject]]),
            }));
        });
        expect(view.queryByRole('dialog', { name: /what's the next action/i })).not.toBeInTheDocument();

        await act(async () => {
            pending.resolve({ success: true, id: 'stale-created-task' });
            await pending.promise;
        });

        expect(useUiStore.getState().editingTaskId).toBeNull();
        expect(useTaskStore.getState().highlightTaskId).not.toBe('stale-created-task');
    });

    it('closes the project next-action prompt and rejects a stale add after archive', async () => {
        const projectTask: Task = {
            ...mockTask,
            id: 'project-next-action-guard-task',
            title: 'Finish guarded step',
            status: 'next',
            projectId: 'project-next-action-guard',
        };
        const activeProject: Project = {
            id: 'project-next-action-guard',
            title: 'Guarded launch',
            status: 'active',
            color: '#3b82f6',
            order: 0,
            tagIds: [],
            createdAt: projectTask.createdAt,
            updatedAt: projectTask.updatedAt,
        };
        const addTask = vi.fn().mockResolvedValue({ success: true, id: 'should-not-exist' });
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [projectTask],
                _allTasks: [projectTask],
                _tasksById: new Map([[projectTask.id, projectTask]]),
                projects: [activeProject],
                _allProjects: [activeProject],
                _projectsById: new Map([[activeProject.id, activeProject]]),
                sections: [],
                _allSections: [],
                areas: [],
                _allAreas: [],
                addTask,
            }));
        });

        const view = render(
            <LanguageProvider>
                <TaskItem task={projectTask} project={activeProject} />
                <ProjectNextActionPromptHost />
            </LanguageProvider>
        );
        fireEvent.click(view.getByRole('button', { name: 'Mark Done' }));
        await waitFor(() => {
            expect(view.getByRole('dialog', { name: /what's the next action/i })).toBeInTheDocument();
        });
        fireEvent.change(view.getByPlaceholderText('New next action...'), {
            target: { value: 'Must not be created' },
        });
        const staleAdd = view.getByRole('button', { name: 'Add next action' });

        const archivedProject = { ...activeProject, status: 'archived' as const };
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                projects: [],
                _allProjects: [archivedProject],
                _projectsById: new Map([[archivedProject.id, archivedProject]]),
            }));
        });
        expect(view.queryByRole('dialog', { name: /what's the next action/i })).not.toBeInTheDocument();
        fireEvent.click(staleAdd);
        await act(async () => { await Promise.resolve(); });

        expect(addTask).not.toHaveBeenCalled();
        expect(useTaskStore.getState()._allTasks).toHaveLength(1);
    });

    it('can promote an existing project task from the next-action prompt', async () => {
        const projectTask: Task = {
            ...mockTask,
            id: 'project-complete-next',
            title: 'Finish current step',
            status: 'next',
            projectId: 'project-1',
        };
        const candidateTask: Task = {
            ...mockTask,
            id: 'project-candidate',
            title: 'Draft follow-up',
            status: 'someday',
            projectId: 'project-1',
            order: 2,
        };
        const project: Project = {
            id: 'project-1',
            title: 'Launch plan',
            status: 'active',
            color: '#3b82f6',
            order: 0,
            tagIds: [],
            createdAt: projectTask.createdAt,
            updatedAt: projectTask.updatedAt,
        };
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [projectTask, candidateTask],
                _allTasks: [projectTask, candidateTask],
                projects: [project],
                _allProjects: [project],
                sections: [],
                _allSections: [],
                areas: [],
                _allAreas: [],
            }));
        });

        const { getByRole } = render(
            <LanguageProvider>
                <TaskItem task={projectTask} />
                <ProjectNextActionPromptHost />
            </LanguageProvider>
        );

        fireEvent.click(getByRole('button', { name: 'Mark Done' }));

        await waitFor(() => {
            expect(getByRole('button', { name: /draft follow-up/i })).toBeInTheDocument();
        });
        fireEvent.click(getByRole('button', { name: /draft follow-up/i }));

        await waitFor(() => {
            const promotedTask = useTaskStore.getState()._allTasks.find((task) => task.id === 'project-candidate');
            expect(promotedTask?.status).toBe('next');
        });
    });

    it('promotes a someday task from the row arrow with a tooltip and an undo toast', async () => {
        const somedayTask: Task = {
            ...mockTask,
            id: 'someday-1',
            title: 'Sharpen the saw',
            status: 'someday',
        };
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [somedayTask],
                _allTasks: [somedayTask],
                projects: [],
                _allProjects: [],
                sections: [],
                _allSections: [],
                areas: [],
                _allAreas: [],
            }));
        });

        const { getByRole } = render(
            <LanguageProvider>
                <TaskItem task={somedayTask} />
            </LanguageProvider>
        );

        const promoteButton = getByRole('button', { name: 'Next' });

        expect(promoteButton).toHaveAttribute('title', 'Move to Next');

        fireEvent.click(promoteButton);

        await waitFor(() => {
            expect(useTaskStore.getState()._allTasks.find((task) => task.id === 'someday-1')?.status).toBe('next');
        });
        const toasts = useUiStore.getState().toasts;
        const toast = toasts[toasts.length - 1];
        expect(toast?.message).toBe('Sharpen the saw moved to Next');
        expect(toast?.action?.label).toBe('Undo');

        act(() => {
            toast?.action?.onClick();
        });
        await waitFor(() => {
            expect(useTaskStore.getState()._allTasks.find((task) => task.id === 'someday-1')?.status).toBe('someday');
        });
    });

    it('opens the project at the new section after Convert to Section and undoes it from the toast', async () => {
        const project: Project = { id: 'convert-project', title: 'Home', status: 'active', color: '#3b82f6', order: 0, tagIds: [],
            createdAt: mockTask.createdAt, updatedAt: mockTask.updatedAt };
        const source: Task = { ...mockTask, id: 'convert-source', title: 'Plan the move', status: 'next', projectId: project.id,
            checklist: [{ id: 'step', title: 'Book the van', isCompleted: false }] };
        act(() => useTaskStore.setState({ _allTasks: [source], _allProjects: [project], _allSections: [], _allAreas: [] }));
        const views: string[] = [];
        const onNavigate = (event: Event) => views.push((event as CustomEvent<{ view: string }>).detail.view);
        window.addEventListener('mindwtr:navigate', onNavigate);
        try {
            const view = render(<LanguageProvider><TaskItem task={source} /></LanguageProvider>);
            fireEvent.click(view.getAllByRole('button', { name: /edit/i })[0]);
            fireEvent.click(view.getByRole('button', { name: 'Convert to Section' }));

            await waitFor(() => expect(useUiStore.getState().projectView.revealSectionId).toBeTruthy());
            const sectionId = useUiStore.getState().projectView.revealSectionId;
            const section = useTaskStore.getState()._allSections.find((item) => item.id === sectionId);
            expect(section).toMatchObject({ title: 'Plan the move', projectId: project.id, isCollapsed: false });
            expect(useUiStore.getState().projectView.selectedProjectId).toBe(project.id);
            expect(views).toContain('projects');
            const toasts = useUiStore.getState().toasts;
            const toast = toasts[toasts.length - 1];
            expect(toast?.message).toBe('Created section "Plan the move" in Home');
            expect(toast?.action?.label).toBe('Undo');
            const created = useTaskStore.getState()._allTasks.find((task) => task.sectionId === sectionId);
            expect(created?.title).toBe('Book the van');

            await act(async () => { toast?.action?.onClick(); });
            await waitFor(() => expect(useTaskStore.getState()._allTasks.find((task) => task.id === source.id)?.deletedAt).toBeUndefined());
            await waitFor(() => expect(useTaskStore.getState()._allSections.find((item) => item.id === sectionId)?.deletedAt).toBeTruthy());
            expect(useTaskStore.getState()._allTasks.find((task) => task.id === created?.id)?.purgedAt).toBeTruthy();
            expect(useTaskStore.getState().highlightTaskId).toBe(source.id);
        } finally {
            window.removeEventListener('mindwtr:navigate', onNavigate);
        }
    });

    it('keeps the converted section when one of its tasks changed before Undo', async () => {
        const project: Project = { id: 'convert-project', title: 'Home', status: 'active', color: '#3b82f6', order: 0, tagIds: [],
            createdAt: mockTask.createdAt, updatedAt: mockTask.updatedAt };
        const source: Task = { ...mockTask, id: 'convert-source', title: 'Plan the move', status: 'next', projectId: project.id,
            checklist: [{ id: 'step', title: 'Book the van', isCompleted: false }] };
        act(() => useTaskStore.setState({ _allTasks: [source], _allProjects: [project], _allSections: [], _allAreas: [] }));
        const view = render(<LanguageProvider><TaskItem task={source} /></LanguageProvider>);
        fireEvent.click(view.getAllByRole('button', { name: /edit/i })[0]);
        fireEvent.click(view.getByRole('button', { name: 'Convert to Section' }));
        await waitFor(() => expect(useUiStore.getState().projectView.revealSectionId).toBeTruthy());
        const sectionId = useUiStore.getState().projectView.revealSectionId;
        const toasts = useUiStore.getState().toasts;
        const toast = toasts[toasts.length - 1];
        const created = useTaskStore.getState()._allTasks.find((task) => task.sectionId === sectionId);
        await act(async () => { await useTaskStore.getState().updateTask(created!.id, { title: 'Book the big van' }); });

        await act(async () => { toast?.action?.onClick(); });
        await waitFor(() => expect(useUiStore.getState().toasts.some((item) => item.message === 'Could not undo converting the task to a section.')).toBe(true));
        const state = useTaskStore.getState();
        expect(state._allTasks.find((task) => task.id === source.id)?.deletedAt).toBeTruthy();
        expect(state._allTasks.find((task) => task.id === created!.id)).toMatchObject({ title: 'Book the big van', sectionId });
        expect(state._allTasks.find((task) => task.id === created!.id)?.purgedAt).toBeUndefined();
        expect(state._allSections.find((item) => item.id === sectionId)?.deletedAt).toBeUndefined();
    });

    it('does not show today focus toggle unless a view provides it', () => {
        const { queryByRole } = render(
            <LanguageProvider>
                <TaskItem task={mockTask} />
            </LanguageProvider>
        );
        expect(queryByRole('button', { name: /add.*focus/i })).not.toBeInTheDocument();
    });

    it('keeps focus toggle visible when a view requests always-visible mode', () => {
        const { getByRole } = render(
            <LanguageProvider>
                <TaskItem
                    task={mockTask}
                    focusToggle={{
                        isFocused: false,
                        canToggle: true,
                        onToggle: vi.fn(),
                        title: 'Add to focus',
                        ariaLabel: 'Add to focus',
                        alwaysVisible: true,
                    }}
                />
            </LanguageProvider>
        );
        const button = getByRole('button', { name: /add.*focus/i });
        expect(button.className).not.toContain('opacity-0');
    });

    it('does not navigate away when adding today focus', () => {
        const onNavigate = vi.fn();
        window.addEventListener('mindwtr:navigate', onNavigate as EventListener);
        try {
            const { getByRole } = render(
                <LanguageProvider>
                    <TaskItem
                        task={mockTask}
                        focusToggle={{
                            isFocused: false,
                            canToggle: true,
                            onToggle: vi.fn(),
                            title: 'Add to focus',
                            ariaLabel: 'Add to focus',
                        }}
                    />
                </LanguageProvider>
            );
            fireEvent.click(getByRole('button', { name: /add.*focus/i }));
            expect(onNavigate).not.toHaveBeenCalled();
        } finally {
            window.removeEventListener('mindwtr:navigate', onNavigate as EventListener);
        }
    });

    it('does not show today focus toggle for done tasks', () => {
        const doneTask: Task = {
            ...mockTask,
            id: 'done-task',
            status: 'done',
        };
        const { queryByRole } = render(
            <LanguageProvider>
                <TaskItem task={doneTask} />
            </LanguageProvider>
        );
        expect(queryByRole('button', { name: /focus/i })).toBeNull();
    });

    it('keeps details expanded after remount for the same task id', () => {
        const checklistTask: Task = {
            ...mockTask,
            id: 'checklist-task',
            checklist: [{ id: 'item-1', title: 'Checklist item', isCompleted: false }],
        };
        const firstRender = render(
            <LanguageProvider>
                <TaskItem task={checklistTask} />
            </LanguageProvider>
        );

        fireEvent.click(firstRender.getByRole('button', { name: /toggle task details/i }));
        expect(firstRender.getByText('Checklist item')).toBeInTheDocument();
        firstRender.unmount();

        const updatedTask: Task = {
            ...checklistTask,
            checklist: [{ id: 'item-1', title: 'Checklist item', isCompleted: true }],
            updatedAt: new Date(Date.now() + 1_000).toISOString(),
        };
        const secondRender = render(
            <LanguageProvider>
                <TaskItem task={updatedTask} />
            </LanguageProvider>
        );

        expect(secondRender.getByText('Checklist item')).toBeInTheDocument();
    });

    it('ticks a checklist item on the row a sync save published while the tick waited', async () => {
        const task: Task = {
            ...mockTask,
            id: 'checklist-sync-task',
            rev: 1,
            checklist: [{ id: 'c1', title: 'One', isCompleted: false }],
        };
        act(() => useTaskStore.setState({ _allTasks: [task], tasks: [task] }));
        const view = render(<LanguageProvider><TaskItem task={task} /></LanguageProvider>);
        fireEvent.click(view.getByRole('button', { name: /toggle task details/i }));

        const finish = holdSyncSave(() => useTaskStore.setState({ _allTasks: [{
            ...task,
            rev: 3,
            checklist: [{ id: 'c1', title: 'One', isCompleted: false }, { id: 'c2', title: 'Two', isCompleted: false }],
        }] }));
        fireEvent.click(view.getByRole('button', { name: 'One' }));
        await act(finish);

        await waitFor(() => expect(useTaskStore.getState()._tasksById.get(task.id)?.checklist?.map((item) => [item.id, item.isCompleted]))
            .toEqual([['c1', true], ['c2', false]]));
    });

    it('sets the value the row showed, so a tick another device made while the tap waited is not undone', async () => {
        const task: Task = {
            ...mockTask,
            id: 'checklist-set-task',
            rev: 1,
            checklist: [{ id: 'c1', title: 'One', isCompleted: false }],
        };
        act(() => useTaskStore.setState({ _allTasks: [task], tasks: [task] }));
        const view = render(<LanguageProvider><TaskItem task={task} /></LanguageProvider>);
        fireEvent.click(view.getByRole('button', { name: /toggle task details/i }));

        const finish = holdSyncSave(() => useTaskStore.setState({ _allTasks: [{
            ...task, rev: 3, checklist: [{ id: 'c1', title: 'One', isCompleted: true }],
        }] }));
        fireEvent.click(view.getByRole('button', { name: 'One' }));
        await act(finish);

        await waitFor(() => expect(useTaskStore.getState()._tasksById.get(task.id)?.checklist?.[0]?.isCompleted).toBe(true));
    });

    it('ticks every entry of a Reference list on the row and the item stays a reference (#1416)', async () => {
        const task: Task = {
            ...mockTask,
            id: 'reference-list-task',
            status: 'reference',
            taskMode: 'list',
            rev: 1,
            checklist: [{ id: 'c1', title: 'Alien', isCompleted: true }, { id: 'c2', title: 'Brazil', isCompleted: false }],
        };
        act(() => useTaskStore.setState({ _allTasks: [task], tasks: [task] }));
        const view = render(<LanguageProvider><TaskItem task={task} /></LanguageProvider>);
        fireEvent.click(view.getByRole('button', { name: /toggle task details/i }));
        fireEvent.click(view.getByRole('button', { name: 'Brazil' }));

        await waitFor(() => expect(useTaskStore.getState()._tasksById.get(task.id)?.checklist?.map((item) => item.isCompleted))
            .toEqual([true, true]));
        const stored = useTaskStore.getState()._tasksById.get(task.id)!;
        expect(stored.status).toBe('reference');
        expect(stored.completedAt).toBeUndefined();
        expect(stored.isFocusedToday).toBeFalsy();
    });

    it('does not rerender for unrelated project updates while not editing', () => {
        const task: Task = {
            ...mockTask,
            id: 'task-with-project',
            projectId: 'project-1',
        };
        const project: Project = {
            id: 'project-1',
            title: 'Primary project',
            status: 'active',
            color: '#000000',
            order: 0,
            tagIds: [],
            createdAt: task.createdAt,
            updatedAt: task.updatedAt,
        };
        const otherProject: Project = {
            id: 'project-2',
            title: 'Other project',
            status: 'active',
            color: '#000000',
            order: 1,
            tagIds: [],
            createdAt: task.createdAt,
            updatedAt: task.updatedAt,
        };
        const commits: number[] = [];

        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                _allTasks: [task],
                _allProjects: [project, otherProject],
                _allSections: [],
                _allAreas: [],
            }));
        });

        render(
            <LanguageProvider>
                <Profiler id="task-item" onRender={() => commits.push(1)}>
                    <TaskItem task={task} />
                </Profiler>
            </LanguageProvider>
        );

        expect(commits).toHaveLength(1);

        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                _allProjects: [
                    project,
                    {
                        ...otherProject,
                        title: 'Renamed unrelated project',
                        updatedAt: new Date(Date.parse(otherProject.updatedAt) + 1_000).toISOString(),
                    },
                ],
            }));
        });

        expect(commits).toHaveLength(1);
    });

    it('rerenders when its own project changes', () => {
        const task: Task = {
            ...mockTask,
            id: 'task-project-refresh',
            projectId: 'project-1',
        };
        const project: Project = {
            id: 'project-1',
            title: 'Primary project',
            status: 'active',
            color: '#000000',
            order: 0,
            tagIds: [],
            createdAt: task.createdAt,
            updatedAt: task.updatedAt,
        };
        const commits: number[] = [];

        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                _allTasks: [task],
                _allProjects: [project],
                _allSections: [],
                _allAreas: [],
            }));
        });

        render(
            <LanguageProvider>
                <Profiler id="task-item" onRender={() => commits.push(1)}>
                    <TaskItem task={task} />
                </Profiler>
            </LanguageProvider>
        );

        expect(commits).toHaveLength(1);

        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                _allProjects: [{
                    ...project,
                    title: 'Renamed primary project',
                    updatedAt: new Date(Date.parse(project.updatedAt) + 1_000).toISOString(),
                }],
            }));
        });

        expect(commits.length).toBeGreaterThan(1);
    });

    it('adds and deletes checklist items inline in an expanded task row via core checklist edits (#1302)', async () => {
        const task: Task = {
            ...mockTask,
            id: 'inline-checklist-task',
            title: 'Weekly groceries',
            status: 'next',
            checklist: [
                { id: 'c-1', title: 'Apples', isCompleted: false },
                { id: 'c-2', title: 'Bread', isCompleted: false },
            ],
        };
        act(() => {
            useTaskStore.setState({
                tasks: [task],
                _allTasks: [task],
                _tasksById: new Map([[task.id, task]]),
            });
            useUiStore.setState({ expandedTaskIds: { [task.id]: true } });
        });

        const view = render(<LanguageProvider><TaskItem task={task} /></LanguageProvider>);

        const addInput = view.getByRole('textbox', { name: 'Add Item' }) as HTMLInputElement;
        addInput.focus();
        fireEvent.change(addInput, { target: { value: '  Coffee  ' } });
        fireEvent.keyDown(addInput, { key: 'Enter' });

        await waitFor(() => {
            const latest = useTaskStore.getState()._allTasks.find((item) => item.id === task.id);
            expect(latest?.checklist?.map((item) => item.title)).toEqual(['Apples', 'Bread', 'Coffee']);
        });
        expect(document.activeElement).toBe(addInput);

        const afterAdd = useTaskStore.getState()._allTasks.find((item) => item.id === task.id)!;
        view.rerender(<LanguageProvider><TaskItem task={afterAdd} /></LanguageProvider>);

        fireEvent.click(view.getByRole('button', { name: 'Delete: Bread' }));
        await waitFor(() => {
            const latest = useTaskStore.getState()._allTasks.find((item) => item.id === task.id);
            expect(latest?.checklist?.map((item) => item.title)).toEqual(['Apples', 'Coffee']);
        });
    });
    it.each([
        {
            name: 'at its original position',
            editBeforeUndo: undefined,
            expected: [['c-1', 'Apples', false], ['c-2', 'Bread', true], ['c-3', 'Coffee', false]],
        },
        {
            name: 'clamped into a checklist that changed after the delete',
            editBeforeUndo: [],
            expected: [['c-2', 'Bread', true]],
        },
    ])('shows Undo after a row checklist delete and restores the item $name (#1302)', async ({ editBeforeUndo, expected }) => {
        const task: Task = {
            ...mockTask,
            id: 'undo-checklist-task',
            title: 'Weekly groceries',
            status: 'next',
            checklist: [
                { id: 'c-1', title: 'Apples', isCompleted: false },
                { id: 'c-2', title: 'Bread', isCompleted: true },
                { id: 'c-3', title: 'Coffee', isCompleted: false },
            ],
        };
        act(() => {
            useTaskStore.setState({
                tasks: [task],
                _allTasks: [task],
                _tasksById: new Map([[task.id, task]]),
            });
            useUiStore.setState({ expandedTaskIds: { [task.id]: true } });
        });
        const latestChecklist = () => useTaskStore.getState()._tasksById.get(task.id)?.checklist
            ?.map((item) => [item.id, item.title, item.isCompleted]);
        const latestToast = () => {
            const toasts = useUiStore.getState().toasts;
            return toasts[toasts.length - 1];
        };

        const view = render(<LanguageProvider><TaskItem task={task} /></LanguageProvider>);
        fireEvent.click(view.getByRole('button', { name: 'Delete: Bread' }));

        await waitFor(() => expect(latestToast()?.action?.label).toBe('Undo'));
        expect(latestToast()?.message).toBe('Checklist item deleted');
        expect(latestChecklist()).toEqual([['c-1', 'Apples', false], ['c-3', 'Coffee', false]]);

        if (editBeforeUndo) {
            await act(async () => {
                await useTaskStore.getState().updateTask(task.id, { checklist: editBeforeUndo });
            });
        }
        act(() => latestToast()!.action!.onClick());

        await waitFor(() => expect(latestChecklist()).toEqual(expected));
    });
    it('ticks and deletes the right checklist items while done items are hidden above them (#1690)', async () => {
        const task: Task = {
            ...mockTask,
            id: 'hide-done-checklist-task',
            title: 'Packing',
            status: 'next',
            checklist: [
                { id: 'h-1', title: 'Passport', isCompleted: true },
                { id: 'h-2', title: 'Charger', isCompleted: false },
                { id: 'h-3', title: 'Socks', isCompleted: false },
                { id: 'h-4', title: 'Shoes', isCompleted: false },
            ],
        };
        act(() => {
            useTaskStore.setState({
                tasks: [task],
                _allTasks: [task],
                _tasksById: new Map([[task.id, task]]),
            });
            useUiStore.setState({ expandedTaskIds: { [task.id]: true } });
        });
        const latestTask = () => useTaskStore.getState()._allTasks.find((item) => item.id === task.id)!;

        const view = render(<LanguageProvider><TaskItem task={task} /></LanguageProvider>);
        fireEvent.click(view.getByRole('button', { name: 'Hide done (1)' }));

        expect(view.queryByRole('button', { name: 'Passport' })).toBeNull();
        expect(view.getByText('1/4')).toBeInTheDocument();
        expect(window.localStorage.getItem('mindwtr:view:checklist:hide-done:v1')).toBe('1');

        fireEvent.click(view.getByRole('button', { name: 'Socks' }));
        await waitFor(() => {
            expect(latestTask().checklist?.map((item) => item.isCompleted)).toEqual([true, false, true, false]);
        });

        view.rerender(<LanguageProvider><TaskItem task={latestTask()} /></LanguageProvider>);
        expect(view.getByRole('button', { name: 'Show done (2)' })).toBeInTheDocument();
        fireEvent.click(view.getByRole('button', { name: 'Delete: Shoes' }));
        await waitFor(() => {
            expect(latestTask().checklist?.map((item) => item.title)).toEqual(['Passport', 'Charger', 'Socks']);
        });

        view.rerender(<LanguageProvider><TaskItem task={latestTask()} /></LanguageProvider>);
        fireEvent.click(view.getByRole('button', { name: 'Show done (2)' }));
        expect(view.getByRole('button', { name: 'Passport' })).toBeInTheDocument();
        expect(window.localStorage.getItem('mindwtr:view:checklist:hide-done:v1')).toBeNull();
    });
});
