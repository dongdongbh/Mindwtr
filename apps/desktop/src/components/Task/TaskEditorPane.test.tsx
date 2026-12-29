import { StrictMode, useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { act, fireEvent, render, waitFor, within } from '@testing-library/react';
import { planAppDataTaskUpdate, useTaskStore, type StoreActionResult, type Task } from '@mindwtr/core';

import { TaskItem } from '../TaskItem';
import { LanguageProvider } from '../../contexts/language-context';
import { useUiStore } from '../../store/ui-store';
import { TaskEditorPane } from './TaskEditorPane';
import { TaskEditorPaneContext } from './task-editor-pane-context';

const task: Task = {
    id: 'pane-task',
    title: 'Plan trip',
    status: 'next',
    description: 'Book flights',
    tags: [],
    contexts: [],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
};

const initialTaskState = useTaskStore.getState();
const initialUiState = useUiStore.getState();

const writeOutside = (changes: Partial<Task>) => act(() => {
    useTaskStore.setState((state) => ({
        _allTasks: state._allTasks.map((candidate) => candidate.id === task.id
            ? { ...candidate, ...changes, updatedAt: '2026-12-02T00:00:00.000Z' }
            : candidate),
    }));
});

function Screen({ paneAvailable = true }: { paneAvailable?: boolean }) {
    const contentRef = useRef<HTMLDivElement | null>(null);
    const rows = useTaskStore((state) => state._allTasks);
    return (
        <LanguageProvider>
            <div ref={contentRef}>
                <TaskEditorPaneContext.Provider value={paneAvailable}>
                    {rows.map((row) => <TaskItem key={row.id} task={row} enableDoubleClickEdit />)}
                </TaskEditorPaneContext.Provider>
                <TaskEditorPane contentRef={contentRef} contentView="next" available={paneAvailable} />
            </div>
        </LanguageProvider>
    );
}

const pane = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-task-editor-pane]');

describe('TaskEditorPane', () => {
    let updateTask: Mock<(id: string, updates: Partial<Task>) => Promise<StoreActionResult>>;
    beforeEach(() => {
        updateTask = vi.fn(async (id: string, updates: Partial<Task>): Promise<StoreActionResult> => {
            useTaskStore.setState((state) => ({
                _allTasks: state._allTasks.map((candidate) => candidate.id === id ? { ...candidate, ...updates } : candidate),
            }));
            return { success: true, id };
        });
        act(() => {
            useTaskStore.setState(initialTaskState, true);
            useUiStore.setState(initialUiState, true);
            useTaskStore.setState({ _allTasks: [task], updateTask });
        });
    });
    afterEach(() => vi.restoreAllMocks());

    const openPane = () => {
        const view = render(<Screen />);
        fireEvent.doubleClick(view.getByText(task.title));
        const editor = pane(view.container);
        expect(editor).not.toBeNull();
        return { view, editor: editor! };
    };

    it('opens the editor in the pane, not in the row, and does not hold the edit lock', () => {
        const { view, editor } = openPane();
        expect(within(editor).getByRole('combobox', { name: 'Title' })).toHaveValue('Plan trip');
        expect(view.container.querySelector('[data-task-id="pane-task"] [aria-label="Title"]')).toBeNull();
        expect(view.container.querySelector('[data-task-id="pane-task"][data-open-in-editor-pane]')).not.toBeNull();
        expect(useUiStore.getState().editingTaskId).toBe('pane-task');
        expect(useTaskStore.getState().editLockCount).toBe(0);
    });

    it('keeps the row editor when the pane is not available', () => {
        const view = render(<Screen paneAvailable={false} />);
        fireEvent.doubleClick(view.getByText(task.title));
        expect(pane(view.container)).toBeNull();
        expect(view.container.querySelector('[data-task-id="pane-task"] [aria-label="Title"]')).not.toBeNull();
    });

    it('shows an outside change to an untouched field while the user edits another', async () => {
        const { editor } = openPane();
        fireEvent.change(within(editor).getByRole('combobox', { name: 'Title' }), { target: { value: 'Plan the trip' } });
        writeOutside({ description: 'Book flights and a hotel' });

        await waitFor(() => expect(within(editor).getByText('Book flights and a hotel')).toBeInTheDocument());
        expect(within(editor).getByRole('combobox', { name: 'Title' })).toHaveValue('Plan the trip');
        expect(within(editor).queryByTestId('task-editor-conflicts')).toBeNull();

        fireEvent.click(within(editor).getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(updateTask).toHaveBeenCalledWith('pane-task', { title: 'Plan the trip' }));
        expect(pane(document.body)).not.toBeNull();
        await waitFor(() => expect(within(editor).getByRole('button', { name: 'Save' })).toBeDisabled());
    });

    it('marks a field changed on both sides and blocks Save until the user picks a value', async () => {
        const { editor } = openPane();
        fireEvent.change(within(editor).getByRole('combobox', { name: 'Title' }), { target: { value: 'My title' } });
        writeOutside({ title: 'Their title' });

        const notice = await within(editor).findByTestId('task-editor-conflicts');
        expect(notice).toHaveTextContent('Now: Their title');
        expect(within(editor).getByRole('button', { name: 'Save' })).toBeDisabled();

        fireEvent.click(within(notice).getByRole('button', { name: 'Keep mine: Title' }));
        await waitFor(() => expect(within(editor).queryByTestId('task-editor-conflicts')).toBeNull());
        const save = within(editor).getByRole('button', { name: 'Save' });
        expect(save).toBeEnabled();
        fireEvent.click(save);
        await waitFor(() => expect(updateTask).toHaveBeenCalledWith('pane-task', { title: 'My title' }));
    });

    it('Mark done does not write past an unresolved conflict', async () => {
        const { editor } = openPane();
        fireEvent.change(within(editor).getByRole('combobox', { name: 'Title' }), { target: { value: 'My title' } });
        writeOutside({ title: 'Their title' });
        await within(editor).findByTestId('task-editor-conflicts');

        fireEvent.click(within(editor).getByRole('button', { name: 'Done' }));
        await act(async () => { await Promise.resolve(); });

        expect(updateTask).not.toHaveBeenCalled();
        expect(useTaskStore.getState()._allTasks[0]).toMatchObject({ title: 'Their title', status: 'next' });
        expect(pane(document.body)).not.toBeNull();
    });

    it('Close asks while a conflict is unresolved, even after the field is typed back to its opening value', async () => {
        const { view, editor } = openPane();
        const title = within(editor).getByRole('combobox', { name: 'Title' });
        fireEvent.change(title, { target: { value: 'My title' } });
        writeOutside({ title: 'Their title' });
        await within(editor).findByTestId('task-editor-conflicts');
        fireEvent.change(title, { target: { value: 'Plan trip' } });

        fireEvent.click(within(editor).getByRole('button', { name: 'Close' }));
        expect(await view.findByRole('dialog', { name: 'Unsaved changes' })).toBeInTheDocument();
        expect(pane(view.container)).not.toBeNull();
    });

    it('take the new value puts it in the field and leaves nothing to save', async () => {
        const { editor } = openPane();
        fireEvent.change(within(editor).getByRole('combobox', { name: 'Title' }), { target: { value: 'My title' } });
        writeOutside({ title: 'Their title' });

        const notice = await within(editor).findByTestId('task-editor-conflicts');
        fireEvent.click(within(notice).getByRole('button', { name: 'Use new value: Title' }));
        await waitFor(() => expect(within(editor).getByRole('combobox', { name: 'Title' })).toHaveValue('Their title'));
        expect(within(editor).getByRole('button', { name: 'Save' })).toBeDisabled();
    });

    it('saving a recurrence change does not report it as changed outside the editor', async () => {
        updateTask.mockImplementation(async (id: string, updates: Partial<Task>): Promise<StoreActionResult> => {
            const state = useTaskStore.getState();
            const planned = planAppDataTaskUpdate({
                data: { tasks: state._allTasks, projects: [], sections: [], areas: [], settings: {} },
                taskId: id,
                updates,
                nowIso: '2026-12-03T00:00:00.000Z',
                deviceId: 'device-1',
            });
            if (!planned.ok) return { success: false, error: planned.error };
            useTaskStore.setState((current) => ({
                _allTasks: current._allTasks.map((candidate) => candidate.id === id ? planned.updatedTask : candidate),
            }));
            return { success: true, id };
        });
        act(() => {
            useTaskStore.setState({ _allTasks: [{ ...task, recurrence: { rule: 'daily', strategy: 'strict' } }] });
        });
        const { editor } = openPane();
        fireEvent.click(within(editor).getByRole('button', { name: /^Recurrence/ }));
        const popover = within(document.querySelector<HTMLElement>('[data-task-editor-popover="recurrence"]')!);
        fireEvent.click(popover.getByRole('button', { name: /daily/i }));
        fireEvent.change(popover.getByRole('combobox', { name: 'Recurrence' }), { target: { value: 'weekly' } });
        fireEvent.click(within(editor).getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(updateTask).toHaveBeenCalled());
        await waitFor(() => expect(within(editor).getByRole('button', { name: 'Save' })).toBeDisabled());
        expect(within(editor).queryByTestId('task-editor-conflicts')).toBeNull();
        expect(useTaskStore.getState()._allTasks[0].recurrence).toMatchObject({ rule: 'weekly' });
    });

    it('keeps a dirty draft when the task is marked done elsewhere and asks whether to save it', async () => {
        const { view, editor } = openPane();
        fireEvent.change(within(editor).getByRole('combobox', { name: 'Title' }), { target: { value: 'Plan the trip' } });
        writeOutside({ status: 'done', completedAt: '2026-12-02T00:00:00.000Z' });

        const prompt = await view.findByRole('dialog', { name: 'Unsaved changes' });
        expect(prompt).toHaveTextContent('This task was marked done');
        expect(within(editor).getByRole('combobox', { name: 'Title' })).toHaveValue('Plan the trip');
        fireEvent.click(within(prompt).getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(updateTask).toHaveBeenCalledWith('pane-task', { title: 'Plan the trip' }));
        await waitFor(() => expect(pane(view.container)).toBeNull());
        expect(useTaskStore.getState()._allTasks[0]).toMatchObject({ title: 'Plan the trip', status: 'done' });
    });

    it('Mark done in the pane saves the edits and closes without asking', async () => {
        let finishWrite: () => void = () => {};
        updateTask.mockImplementation(async (id: string, updates: Partial<Task>): Promise<StoreActionResult> => {
            useTaskStore.setState((state) => ({
                _allTasks: state._allTasks.map((candidate) => candidate.id === id ? { ...candidate, ...updates } : candidate),
            }));
            await new Promise<void>((resolve) => { finishWrite = resolve; });
            return { success: true, id };
        });
        const { view, editor } = openPane();
        fireEvent.change(within(editor).getByRole('combobox', { name: 'Title' }), { target: { value: 'Plan the trip' } });
        fireEvent.click(within(editor).getByRole('button', { name: 'Done' }));
        await waitFor(() => expect(useTaskStore.getState()._allTasks[0].status).toBe('done'));
        expect(view.queryByRole('dialog', { name: 'Unsaved changes' })).toBeNull();

        await act(async () => { finishWrite(); });
        await waitFor(() => expect(pane(view.container)).toBeNull());
        expect(view.queryByRole('dialog', { name: 'Unsaved changes' })).toBeNull();
        expect(useTaskStore.getState()._allTasks[0]).toMatchObject({ title: 'Plan the trip', status: 'done' });
    });

    it('after Stay on a task marked done elsewhere, Save in the pane saves and closes it', async () => {
        const { view, editor } = openPane();
        fireEvent.change(within(editor).getByRole('combobox', { name: 'Title' }), { target: { value: 'Plan the trip' } });
        writeOutside({ status: 'done', completedAt: '2026-12-02T00:00:00.000Z' });
        const prompt = await view.findByRole('dialog', { name: 'Unsaved changes' });
        fireEvent.click(within(prompt).getByRole('button', { name: 'Stay' }));
        await waitFor(() => expect(view.queryByRole('dialog', { name: 'Unsaved changes' })).toBeNull());

        fireEvent.click(within(editor).getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(updateTask).toHaveBeenCalledWith('pane-task', { title: 'Plan the trip' }));
        await waitFor(() => expect(pane(view.container)).toBeNull());
        expect(view.queryByRole('dialog', { name: 'Unsaved changes' })).toBeNull();
    });

    it('closes without asking when a clean draft task is marked done elsewhere', async () => {
        const { view } = openPane();
        writeOutside({ status: 'done', completedAt: '2026-12-02T00:00:00.000Z' });

        await waitFor(() => expect(pane(view.container)).toBeNull());
        expect(view.queryByRole('dialog', { name: 'Unsaved changes' })).toBeNull();
    });

    it('keeps a dirty draft when the task is deleted elsewhere until the user chooses', async () => {
        const { view, editor } = openPane();
        fireEvent.change(within(editor).getByRole('combobox', { name: 'Title' }), { target: { value: 'Plan the trip' } });
        writeOutside({ deletedAt: '2026-12-02T00:00:00.000Z' });

        const prompt = await view.findByRole('dialog', { name: 'Unsaved changes' });
        expect(prompt).toHaveTextContent('This task was deleted');
        expect(within(pane(view.container)!).getByRole('combobox', { name: 'Title' })).toHaveValue('Plan the trip');
        fireEvent.click(within(prompt).getByRole('button', { name: 'Discard' }));

        await waitFor(() => expect(pane(view.container)).toBeNull());
        expect(useUiStore.getState().editorPane).toBeNull();
        expect(updateTask).not.toHaveBeenCalled();
    });

    describe('one click on a task while the pane is open (#1407)', () => {
        const second: Task = { ...task, id: 'second-task', title: 'Call Bob', description: 'About the invoice' };
        const rowOf = (view: ReturnType<typeof render>, id: string) => view.container.querySelector<HTMLElement>(`[data-task-id="${id}"]`)!;
        const titleOf = (view: ReturnType<typeof render>, id: string) => rowOf(view, id).querySelector<HTMLElement>('[data-task-view-toggle]')!;
        const click = (element: Element, detail = 1) => {
            fireEvent.click(element, { detail });
            act(() => { vi.advanceTimersByTime(200); });
        };
        const paneTitle = (view: ReturnType<typeof render>) => (
            within(pane(view.container)!).getByRole('combobox', { name: 'Title' })
        );
        const detailsOpen = (view: ReturnType<typeof render>, id: string) => titleOf(view, id).getAttribute('aria-expanded');

        beforeEach(() => {
            vi.useFakeTimers();
            act(() => useTaskStore.setState({ _allTasks: [task, second] }));
        });
        afterEach(() => vi.useRealTimers());

        it.each([
            ['title', '[data-task-view-toggle]'],
            ['rest of the row', ''],
        ])('on the %s shows that task in the pane and leaves the focus in the list', (_, selector) => {
            const { view } = openPane();
            act(() => { vi.advanceTimersByTime(200); });
            const row = rowOf(view, 'second-task');
            titleOf(view, 'second-task').focus();
            click(selector ? row.querySelector(selector)! : row);

            expect(paneTitle(view)).toHaveValue('Call Bob');
            act(() => { vi.advanceTimersByTime(200); });
            expect(titleOf(view, 'second-task')).toHaveFocus();
            expect(detailsOpen(view, 'second-task')).toBe('false');
        });

        it('leaves the open task alone when its own row is clicked', () => {
            const { view, editor } = openPane();
            fireEvent.change(within(editor).getByRole('combobox', { name: 'Title' }), { target: { value: 'Plan the trip' } });
            click(titleOf(view, 'pane-task'));

            expect(paneTitle(view)).toHaveValue('Plan the trip');
            expect(view.queryByRole('dialog', { name: 'Unsaved changes' })).toBeNull();
            expect(detailsOpen(view, 'pane-task')).toBe('false');
        });

        it('asks about unsaved changes first, and Stay keeps them', () => {
            const { view, editor } = openPane();
            fireEvent.change(within(editor).getByRole('combobox', { name: 'Title' }), { target: { value: 'Plan the trip' } });
            click(titleOf(view, 'second-task'));

            const prompt = view.getByRole('dialog', { name: 'Unsaved changes' });
            expect(paneTitle(view)).toHaveValue('Plan the trip');
            fireEvent.click(within(prompt).getByRole('button', { name: 'Stay' }));
            expect(paneTitle(view)).toHaveValue('Plan the trip');
        });

        it('a second click puts the cursor in the title', () => {
            const { view } = openPane();
            click(titleOf(view, 'second-task'));
            fireEvent.click(titleOf(view, 'second-task'), { detail: 2 });
            act(() => { vi.advanceTimersByTime(200); });

            expect(paneTitle(view)).toHaveValue('Call Bob');
            expect(paneTitle(view)).toHaveFocus();
        });

        it('Enter on a task still toggles its details in the list', () => {
            const { view } = openPane();
            click(titleOf(view, 'second-task'), 0);

            expect(paneTitle(view)).toHaveValue('Plan trip');
            expect(detailsOpen(view, 'second-task')).toBe('true');
        });

        it('still toggles the details of a done task, which has no editor', () => {
            act(() => useTaskStore.setState({ _allTasks: [task, { ...second, status: 'done' }] }));
            const { view } = openPane();
            click(titleOf(view, 'second-task'));

            expect(paneTitle(view)).toHaveValue('Plan trip');
            expect(detailsOpen(view, 'second-task')).toBe('true');
        });

        it.each([
            ['the pane is closed', true],
            ['the window is narrow', false],
        ])('still toggles the details when %s', (_, paneAvailable) => {
            const view = render(<Screen paneAvailable={paneAvailable} />);
            click(titleOf(view, 'second-task'));

            expect(pane(view.container)).toBeNull();
            expect(detailsOpen(view, 'second-task')).toBe('true');
        });

        it('does nothing on the rest of the row when the pane is closed', () => {
            const view = render(<Screen />);
            click(rowOf(view, 'second-task'));

            expect(pane(view.container)).toBeNull();
            expect(detailsOpen(view, 'second-task')).toBe('false');
        });

        it('shows the click hint only while a click toggles the details', () => {
            const { view, editor } = openPane();
            expect(titleOf(view, 'second-task')).not.toHaveAttribute('title');
            fireEvent.click(within(editor).getByRole('button', { name: 'Close' }));
            expect(titleOf(view, 'second-task')).toHaveAttribute('title');
        });
    });

    it('opens the pane at the field picked from the task menu', async () => {
        const view = render(<Screen />);
        fireEvent.contextMenu(view.container.querySelector('[data-task-id="pane-task"]')!);
        fireEvent.click(view.getByRole('menuitem', { name: 'Tags…' }));

        const editor = await waitFor(() => {
            const opened = pane(view.container);
            expect(opened).not.toBeNull();
            return opened!;
        });
        await waitFor(() => expect(document.activeElement).toBe(within(editor).getByRole('textbox', { name: 'Tags' })));
    });

    it('opens the pane at a field picked from the task menu, also under StrictMode', async () => {
        const view = render(<StrictMode><Screen /></StrictMode>);
        fireEvent.contextMenu(view.container.querySelector('[data-task-id="pane-task"]')!);
        fireEvent.click(view.getByRole('menuitem', { name: 'Tags…' }));

        await waitFor(() => expect(document.activeElement).toBe(within(pane(view.container)!).getByRole('textbox', { name: 'Tags' })));
    });

    it('Add checklist item… with the pane on expands the row with the cursor in its add field, not the pane (#1692)', async () => {
        const view = render(<Screen />);
        fireEvent.contextMenu(view.container.querySelector('[data-task-id="pane-task"]')!);
        fireEvent.click(view.getByRole('menuitem', { name: 'Add checklist item…' }));

        await waitFor(() => expect(document.activeElement).toBe(view.getByRole('textbox', { name: 'Add Item' })));
        expect(pane(view.container)).toBeNull();
    });

    it('reveals a field picked from the task menu in the open pane and keeps the draft', async () => {
        const { view, editor } = openPane();
        fireEvent.change(within(editor).getByRole('combobox', { name: 'Title' }), { target: { value: 'Plan the trip' } });
        fireEvent.contextMenu(view.container.querySelector('[data-task-id="pane-task"]')!);
        fireEvent.click(view.getByRole('menuitem', { name: 'Tags…' }));

        await waitFor(() => expect(document.activeElement).toBe(within(pane(view.container)!).getByRole('textbox', { name: 'Tags' })));
        expect(within(pane(view.container)!).getByRole('combobox', { name: 'Title' })).toHaveValue('Plan the trip');
    });

    it('closes a clean pane when it no longer fits beside the list', async () => {
        const { view } = openPane();
        view.rerender(<Screen paneAvailable={false} />);

        await waitFor(() => expect(pane(view.container)).toBeNull());
        expect(useUiStore.getState().editorPane).toBeNull();
    });

    it('keeps a dirty pane over the list when it no longer fits, until the user saves', async () => {
        const { view, editor } = openPane();
        fireEvent.change(within(editor).getByRole('combobox', { name: 'Title' }), { target: { value: 'Plan the trip' } });
        view.rerender(<Screen paneAvailable={false} />);

        const overlay = pane(view.container);
        expect(overlay).toHaveAttribute('data-task-editor-pane', 'overlay');
        expect(within(overlay!).getByRole('combobox', { name: 'Title' })).toHaveValue('Plan the trip');
        fireEvent.click(within(overlay!).getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(updateTask).toHaveBeenCalledWith('pane-task', { title: 'Plan the trip' }));
        await waitFor(() => expect(pane(view.container)).toBeNull());
    });

    it('keeps an attachment added in the pane listed after Save', async () => {
        act(() => {
            useTaskStore.setState({ _allTasks: [{ ...task, attachments: [{
                id: 'link-a', kind: 'link', title: 'Itinerary', uri: 'https://example.com/a',
                createdAt: task.createdAt, updatedAt: task.createdAt,
            }] }] });
        });
        const { view, editor } = openPane();
        fireEvent.click(within(editor).getByRole('button', { name: 'Add link' }));
        const prompt = await view.findByRole('dialog', { name: 'Add link' });
        fireEvent.change(within(prompt).getByRole('textbox'), { target: { value: 'https://example.com/b' } });
        fireEvent.click(within(prompt).getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(view.queryByRole('dialog', { name: 'Add link' })).toBeNull());

        fireEvent.click(within(editor).getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(updateTask).toHaveBeenCalled());
        await waitFor(() => expect(within(editor).getByRole('button', { name: 'Save' })).toBeDisabled());
        expect(useTaskStore.getState()._allTasks[0].attachments?.filter((attachment) => !attachment.deletedAt)).toHaveLength(2);
        expect(within(editor).getByText('Itinerary')).toBeInTheDocument();
        expect(within(editor).getByText(/example\.com\/b/)).toBeInTheDocument();
    });

    it.each(['Delete', 'Create project from task'])('keeps the dirty draft and asks when the row menu runs %s', async (item) => {
        const { view, editor } = openPane();
        fireEvent.change(within(editor).getByRole('combobox', { name: 'Title' }), { target: { value: 'Plan the trip' } });
        fireEvent.contextMenu(view.container.querySelector('[data-task-id="pane-task"]')!);
        fireEvent.click(view.getByRole('menuitem', { name: item }));

        expect(await view.findByRole('dialog', { name: 'Unsaved changes' })).toBeInTheDocument();
        expect(within(pane(view.container)!).getByRole('combobox', { name: 'Title' })).toHaveValue('Plan the trip');
        expect(useUiStore.getState().editingTaskId).toBe('pane-task');
    });

    it('after Stay on a task deleted elsewhere, the pane offers no Done or convert actions', async () => {
        const { view, editor } = openPane();
        expect(within(editor).getByRole('button', { name: 'Done' })).toBeInTheDocument();
        fireEvent.change(within(editor).getByRole('combobox', { name: 'Title' }), { target: { value: 'Plan the trip' } });
        writeOutside({ deletedAt: '2026-12-02T00:00:00.000Z' });
        const prompt = await view.findByRole('dialog', { name: 'Unsaved changes' });
        fireEvent.click(within(prompt).getByRole('button', { name: 'Stay' }));
        await waitFor(() => expect(view.queryByRole('dialog', { name: 'Unsaved changes' })).toBeNull());

        expect(within(editor).queryByRole('button', { name: 'Done' })).toBeNull();
        expect(within(editor).queryByRole('button', { name: 'Create project from task' })).toBeNull();
        expect(within(editor).getByRole('button', { name: 'Save' })).toBeEnabled();
    });

    it('a task purged elsewhere offers only Discard and Stay for a dirty draft', async () => {
        const { view, editor } = openPane();
        fireEvent.change(within(editor).getByRole('combobox', { name: 'Title' }), { target: { value: 'Plan the trip' } });
        writeOutside({ deletedAt: '2026-12-02T00:00:00.000Z', purgedAt: '2026-12-02T00:00:00.000Z' });

        const prompt = await view.findByRole('dialog', { name: 'Unsaved changes' });
        expect(prompt).toHaveTextContent('deleted permanently');
        expect(within(prompt).queryByRole('button', { name: 'Save' })).toBeNull();
        fireEvent.click(within(prompt).getByRole('button', { name: 'Stay' }));
        await waitFor(() => expect(view.queryByRole('dialog', { name: 'Unsaved changes' })).toBeNull());
        expect(within(editor).getByRole('button', { name: 'Save' })).toBeDisabled();
        expect(updateTask).not.toHaveBeenCalled();

        fireEvent.click(within(editor).getByRole('button', { name: 'Close' }));
        fireEvent.click(within(await view.findByRole('dialog', { name: 'Unsaved changes' })).getByRole('button', { name: 'Discard' }));
        await waitFor(() => expect(pane(view.container)).toBeNull());
        expect(updateTask).not.toHaveBeenCalled();
    });

    it('after Stay on a deleted recurring task, Save refuses to mark it done and creates no new task', async () => {
        act(() => {
            useTaskStore.setState({ _allTasks: [{ ...task, recurrence: { rule: 'daily', strategy: 'strict' } }] });
        });
        const { view, editor } = openPane();
        fireEvent.change(within(editor).getByRole('combobox', { name: 'Title' }), { target: { value: 'Plan the trip' } });
        writeOutside({ deletedAt: '2026-12-02T00:00:00.000Z' });
        const prompt = await view.findByRole('dialog', { name: 'Unsaved changes' });
        fireEvent.click(within(prompt).getByRole('button', { name: 'Stay' }));
        await waitFor(() => expect(view.queryByRole('dialog', { name: 'Unsaved changes' })).toBeNull());

        fireEvent.click(within(editor).getByRole('button', { name: /^Status/ }));
        const popover = within(document.querySelector<HTMLElement>('[data-task-editor-popover="status"]')!);
        fireEvent.click(popover.getByRole('button', { name: 'Done' }));
        fireEvent.click(within(editor).getByRole('button', { name: 'Save' }));
        await act(async () => { await Promise.resolve(); });

        expect(updateTask).not.toHaveBeenCalled();
        expect(useTaskStore.getState()._allTasks).toHaveLength(1);
        expect(useTaskStore.getState()._allTasks[0]).toMatchObject({ status: 'next', title: 'Plan trip' });
        expect(useUiStore.getState().toasts.map((toast) => toast.message)).toContain(
            'This task was deleted. Restore it from Trash before you mark it done.',
        );
    });

    it('closes when the task is deleted elsewhere', async () => {
        const { view } = openPane();
        writeOutside({ deletedAt: '2026-12-02T00:00:00.000Z' });
        await waitFor(() => expect(pane(view.container)).toBeNull());
        expect(useUiStore.getState().editorPane).toBeNull();
    });
});
