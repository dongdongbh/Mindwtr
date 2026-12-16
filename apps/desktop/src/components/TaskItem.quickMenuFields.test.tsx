import { act, fireEvent, render, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useTaskStore, type Task } from '@mindwtr/core';
import { LanguageProvider } from '../contexts/language-context';
import { useUiStore } from '../store/ui-store';
import { TaskItem } from './TaskItem';

const now = '2026-02-01T00:00:00.000Z';
const baseTask: Task = {
    id: 'menu-field-task',
    title: 'Plan the trip',
    status: 'next',
    contexts: [],
    tags: [],
    createdAt: now,
    updatedAt: now,
};

const initialTaskState = useTaskStore.getState();
const initialUiState = useUiStore.getState();

const seed = (task: Task) => {
    act(() => {
        useTaskStore.setState((state) => ({
            ...state,
            tasks: [task],
            _allTasks: [task],
            _tasksById: new Map([[task.id, task]]),
        }));
    });
};

const openMenuItem = (task: Task, name: string) => {
    seed(task);
    const view = render(
        <LanguageProvider>
            <TaskItem task={task} />
        </LanguageProvider>,
    );
    act(() => {
        fireEvent.contextMenu(view.container.querySelector(`[data-task-id="${task.id}"]`)!);
    });
    act(() => {
        fireEvent.click(view.getByRole('menuitem', { name }));
    });
    return view;
};

describe('task menu items that open the editor at a field (#1683)', () => {
    beforeEach(() => {
        act(() => {
            useTaskStore.setState(initialTaskState, true);
            useUiStore.setState(initialUiState, true);
        });
    });
    afterEach(() => {
        act(() => {
            useUiStore.setState({ editingTaskId: null });
        });
    });

    it('Tags… opens the editor with the cursor in the tags field', async () => {
        const view = openMenuItem(baseTask, 'Tags…');

        await waitFor(() => expect(document.activeElement).toBe(view.getByRole('textbox', { name: 'Tags' })));
    });

    it('Description… opens the editor with the cursor in the description', async () => {
        const view = openMenuItem(baseTask, 'Description…');

        await waitFor(() => expect(document.activeElement).toBe(view.getByLabelText('Task description')));
    });

    it('Recurrence… opens the editor with the recurrence picker open', async () => {
        openMenuItem(baseTask, 'Recurrence…');

        await waitFor(() => expect(document.querySelector('[data-task-editor-popover="recurrence"]')).not.toBeNull());
    });

    it('Time Estimate… shows the hidden field and opens its picker', async () => {
        openMenuItem(baseTask, 'Time Estimate…');

        await waitFor(() => expect(document.querySelector('[data-task-editor-popover="timeEstimate"]')).not.toBeNull());
    });

    it('Reminders… opens the due date picker with the reminder settings expanded', async () => {
        const view = openMenuItem({ ...baseTask, dueDate: '2026-03-01T09:00' }, 'Reminders…');

        await waitFor(() => expect(document.querySelector('[data-task-editor-popover="dueDate"]')).not.toBeNull());
        expect(view.getByRole('combobox', { name: 'Start/due reminders' })).toBeInTheDocument();
    });

    it('Add checklist item… expands the row with the cursor in its add field, and Enter keeps it there (#1692)', async () => {
        const view = openMenuItem(baseTask, 'Add checklist item…');

        const input = await view.findByRole('textbox', { name: 'Add Item' });
        await waitFor(() => expect(document.activeElement).toBe(input));
        expect(view.queryByRole('combobox', { name: 'Title' })).toBeNull();
        fireEvent.change(input, { target: { value: 'Passport' } });
        fireEvent.keyDown(input, { key: 'Enter' });
        await waitFor(() => expect(useTaskStore.getState()._allTasks[0]?.checklist?.map((item) => item.title)).toEqual(['Passport']));
        expect(document.activeElement).toBe(view.getByRole('textbox', { name: 'Add Item' }));
    });

    it('Add checklist item… on a task with a checklist focuses the add field below the items (#1692)', async () => {
        const view = openMenuItem({
            ...baseTask,
            checklist: [{ id: 'item-1', title: 'Passport', isCompleted: false }],
        }, 'Add checklist item…');

        await waitFor(() => expect(document.activeElement).toBe(view.getByRole('textbox', { name: 'Add Item' })));
        expect(view.getByText('Passport')).toBeInTheDocument();
    });

    it('Add checklist item… opens the editor at the checklist when the checklist field is hidden (#1692)', async () => {
        act(() => {
            useTaskStore.setState((state) => ({ settings: { ...state.settings, gtd: { taskEditor: { hidden: ['checklist'] } } } }));
        });
        const view = openMenuItem(baseTask, 'Add checklist item…');

        await waitFor(() => expect(view.getByRole('combobox', { name: 'Title' })).toBeInTheDocument());
        expect(view.queryByRole('textbox', { name: 'Add Item' })).toBeNull();
    });

    it('Create project from task makes a project from the task', async () => {
        const view = openMenuItem(baseTask, 'Create project from task');
        const dialog = within(await view.findByRole('dialog', { name: 'Create project from task' }));
        fireEvent.change(dialog.getByRole('textbox', { name: 'Next action' }), { target: { value: 'Book flights' } });
        fireEvent.click(dialog.getByRole('button', { name: 'Create project from task' }));

        await waitFor(() => expect(
            useTaskStore.getState()._allProjects.some((project) => project.title === 'Plan the trip' && !project.deletedAt),
        ).toBe(true));
    });

    it('Completion time… on an open task asks when it was done', async () => {
        const view = openMenuItem(baseTask, 'Completion time…');

        expect(await view.findByRole('dialog', { name: 'Completion time' })).toBeInTheDocument();
    });

    it('Completion time… on a done task edits the completion time', async () => {
        const view = openMenuItem({ ...baseTask, status: 'done', completedAt: now }, 'Completion time…');

        expect(await view.findByRole('dialog', { name: 'Completion time' })).toBeInTheDocument();
    });
});
