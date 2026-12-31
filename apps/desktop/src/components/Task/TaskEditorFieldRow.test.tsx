import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useTaskStore, type Task } from '@mindwtr/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LanguageProvider } from '../../contexts/language-context';
import { useUiStore } from '../../store/ui-store';
import { TaskItem } from '../TaskItem';

const now = '2026-02-01T00:00:00.000Z';
const task: Task = {
    id: 'dated', title: 'Plan the trip', status: 'next', contexts: [], tags: [], createdAt: now, updatedAt: now,
    startTime: '2027-03-10', dueDate: '2027-03-10', reviewAt: '2027-03-10',
};
const initialTaskState = useTaskStore.getState();
const initialUiState = useUiStore.getState();

const openPanel = async (fieldId: string) => {
    render(<LanguageProvider><TaskItem task={task} /></LanguageProvider>);
    act(() => useUiStore.getState().setEditingTaskId(task.id));
    const row = await waitFor(() => {
        const found = document.querySelector<HTMLButtonElement>(`button[data-field-row="${fieldId}"]`);
        if (!found) throw new Error(`The row ${fieldId} is missing`);
        return found;
    });
    fireEvent.click(row);
    const panel = () => document.querySelector<HTMLElement>(`[data-task-editor-popover="${fieldId}"]`);
    await waitFor(() => expect(panel()).not.toBeNull());
    return { row, panel };
};

describe('date panel of the task editor (#1738)', () => {
    const updateTask = vi.fn(async () => ({ success: true }));

    beforeEach(() => {
        updateTask.mockClear();
        useUiStore.setState(initialUiState, true);
        useTaskStore.setState({
            ...initialTaskState, updateTask, tasks: [task], _allTasks: [task], _tasksById: new Map([[task.id, task]]),
            settings: { dateFormat: 'mdy', timeFormat: '24h', gtd: { taskEditor: { hidden: [] } } },
        }, true);
    });
    afterEach(() => act(() => useUiStore.setState({ editingTaskId: null })));

    it.each(['startTime', 'dueDate', 'reviewAt'])('a double click on a day of %s takes it and closes, a single click stays open', async (fieldId) => {
        const user = userEvent.setup();
        const { row, panel } = await openPanel(fieldId);
        await user.click(panel()!.querySelector('[data-calendar-day="2027-03-18"]')!);
        expect(panel()).not.toBeNull();
        await user.dblClick(panel()!.querySelector('[data-calendar-day="2027-03-17"]')!);
        expect(panel()).toBeNull();
        expect(row).toHaveFocus();
        expect(row).toHaveTextContent(/17/);
        expect(useUiStore.getState().editingTaskId).toBe(task.id);
        expect(updateTask).not.toHaveBeenCalled();
    });

    it('a double click on a grey day takes that day, not the one that comes under the pointer', async () => {
        const { row, panel } = await openPanel('dueDate');
        fireEvent.click(panel()!.querySelector('[data-calendar-day="2027-04-02"]')!, { detail: 1 });
        const underPointer = panel()!.querySelector('[data-calendar-day="2027-05-07"]')!;
        fireEvent.click(underPointer, { detail: 2 });
        fireEvent.doubleClick(underPointer, { detail: 2 });
        expect(panel()).toBeNull();
        expect(row).toHaveTextContent(/02/);
        expect(row).not.toHaveTextContent(/07/);
    });

    it.each(['startTime', 'dueDate', 'reviewAt'])('Enter takes a typed date of %s, closes the panel and does not save the task', async (fieldId) => {
        const user = userEvent.setup();
        const { row, panel } = await openPanel(fieldId);
        const input = panel()!.querySelector<HTMLInputElement>('[data-date-input]')!;
        await user.clear(input);
        await user.type(input, '12/25/27{Enter}');
        expect(panel()).toBeNull();
        expect(row).toHaveFocus();
        expect(row).toHaveTextContent(/25/);
        expect(useUiStore.getState().editingTaskId).toBe(task.id);
        expect(updateTask).not.toHaveBeenCalled();
    });

    it('Enter takes a typed time and closes the panel', async () => {
        const user = userEvent.setup();
        const { row, panel } = await openPanel('dueDate');
        await user.type(panel()!.querySelector<HTMLInputElement>('[data-time-input]')!, '14:30{Enter}');
        expect(panel()).toBeNull();
        expect(row).toHaveTextContent('2:30 PM');
    });

    it.each([
        ['date', '[data-date-input]', '13/45/27'],
        ['time', '[data-time-input]', '25:70'],
    ])('Enter keeps the panel open with the message when the %s is wrong', async (_name, selector, typed) => {
        const user = userEvent.setup();
        const { panel } = await openPanel('dueDate');
        const input = panel()!.querySelector<HTMLInputElement>(selector)!;
        await user.clear(input);
        await user.type(input, `${typed}{Enter}`);
        expect(panel()).not.toBeNull();
        expect(within(panel()!).getByRole('alert')).toBeInTheDocument();
    });

    it('Enter that ends text composition keeps the panel open', async () => {
        const { panel } = await openPanel('dueDate');
        fireEvent.keyDown(panel()!.querySelector('[data-date-input]')!, { key: 'Enter', isComposing: true });
        expect(panel()).not.toBeNull();
    });

    it('Ctrl+Enter in the panel still saves the task', async () => {
        const { panel } = await openPanel('dueDate');
        fireEvent.click(panel()!.querySelector('[data-calendar-day="2027-03-18"]')!, { detail: 1 });
        fireEvent.keyDown(panel()!.querySelector('[data-date-input]')!, { key: 'Enter', ctrlKey: true });
        await waitFor(() => expect(updateTask).toHaveBeenCalled());
        expect(screen.queryByRole('combobox', { name: 'Title' })).toBeNull();
    });
});
