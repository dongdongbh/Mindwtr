import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useTaskStore, type Task } from '@mindwtr/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { KeybindingProvider } from '../../contexts/keybinding-context';
import { LanguageProvider } from '../../contexts/language-context';
import { useUiStore } from '../../store/ui-store';
import { ListView } from './ListView';

const initialTaskState = useTaskStore.getState();
const initialUiState = useUiStore.getState();
const now = '2026-12-27T10:00:00.000Z';

const makeTask = (id: string, title: string, props: Partial<Task> = {}): Task => ({
    id, title, status: 'inbox', tags: [], contexts: [], createdAt: now, updatedAt: now, ...props,
});

const renderInbox = () => render(
    <LanguageProvider>
        <KeybindingProvider currentView="inbox" onNavigate={() => {}}>
            <ListView title="Inbox" statusFilter="inbox" />
        </KeybindingProvider>
    </LanguageProvider>,
);

const addField = () => screen.getByRole('combobox', { name: 'Add Task' });

const typeAndPress = async (text: string, key: Partial<KeyboardEvent>) => {
    fireEvent.change(addField(), { target: { value: text } });
    await act(async () => { fireEvent.keyDown(addField(), { key: 'Enter', ...key }); });
};

describe('Inbox add field keys (#1723)', () => {
    const addTask = vi.fn();

    beforeEach(() => {
        HTMLElement.prototype.scrollIntoView = vi.fn();
        addTask.mockReset().mockImplementation(async (title: string, props?: Partial<Task>) => {
            useTaskStore.setState((state) => ({
                _allTasks: [...state._allTasks, makeTask('created', title, props)],
                lastDataChangeAt: (state.lastDataChangeAt ?? 0) + 1,
            }));
            return { success: true, id: 'created' };
        });
        useUiStore.setState(initialUiState, true);
        useTaskStore.setState({ ...initialTaskState, _allTasks: [], addTask, settings: {}, lastDataChangeAt: 1 }, true);
    });

    it.each([['Ctrl', { ctrlKey: true }], ['Cmd', { metaKey: true }]])('%s+Enter saves the task and opens it for editing', async (_name, modifier) => {
        renderInbox();
        await typeAndPress('Draft launch brief', modifier);
        expect(addTask).toHaveBeenCalledExactlyOnceWith('Draft launch brief', expect.anything());
        expect(useUiStore.getState().editingTaskId).toBe('created');
        expect(await screen.findByRole('combobox', { name: 'Title' })).toHaveValue('Draft launch brief');
        await waitFor(() => expect(screen.getByRole('combobox', { name: 'Title' })).toHaveFocus());
        expect(addField()).toHaveValue('');
    });

    it('ignores the repeats of a held Ctrl+Enter', async () => {
        renderInbox();
        await typeAndPress('Held key', { ctrlKey: true, repeat: true });
        expect(addTask).not.toHaveBeenCalled();
        expect(addField()).toHaveValue('Held key');
    });

    it.each([
        ['a filter', 'Plan the trip @work', () => useUiStore.getState().setListFilters({ criteria: { contexts: ['@work'] } }), ''],
        ['a search', 'Plan the trip', () => undefined, 'trip'],
    ])('keeps %s that the new task passes', async (_name, text, setFilter, search) => {
        setFilter();
        renderInbox();
        const searchField = screen.getByRole('textbox', { name: /filter|search/i });
        if (search) fireEvent.change(searchField, { target: { value: search } });
        const criteria = useUiStore.getState().listFilters.criteria;
        await typeAndPress(text, { ctrlKey: true });
        expect(await screen.findByRole('combobox', { name: 'Title' })).toHaveValue('Plan the trip');
        expect(searchField).toHaveValue(search);
        expect(useUiStore.getState().listFilters.criteria).toEqual(criteria);
    });

    it('clears a search that would hide the new task', async () => {
        renderInbox();
        const searchField = screen.getByRole('textbox', { name: /filter|search/i });
        fireEvent.change(searchField, { target: { value: 'something else' } });
        await typeAndPress('Plan the trip', { ctrlKey: true });
        expect(await screen.findByRole('combobox', { name: 'Title' })).toHaveValue('Plan the trip');
        expect(searchField).toHaveValue('');
    });

    it('shows the new task when a filter would hide it', async () => {
        useTaskStore.setState({ _allTasks: [makeTask('old', 'Old task', { contexts: ['@work'] })], lastDataChangeAt: 2 });
        useUiStore.getState().setListFilters({ criteria: { contexts: ['@work'] } });
        renderInbox();
        await typeAndPress('No context', { ctrlKey: true });
        expect(await screen.findByRole('combobox', { name: 'Title' })).toHaveValue('No context');
    });

    it('Shift+Enter adds the task and stays in the field', async () => {
        renderInbox();
        act(() => addField().focus());
        await typeAndPress('First of two', { shiftKey: true });
        expect(addTask).toHaveBeenCalledExactlyOnceWith('First of two', expect.anything());
        expect(useUiStore.getState().editingTaskId).toBeNull();
        expect(addField()).toHaveValue('');
        expect(addField()).toHaveFocus();
    });

    it.each(['mouse', 'keyboard'])('keeps the words of a detected date as text, by %s (#1727)', async (input) => {
        const user = userEvent.setup();
        renderInbox();
        await user.type(addField(), 'Call Sam on Friday');
        const button = screen.getByRole('button', { name: 'Keep “on Friday” as text' });
        if (input === 'mouse') {
            await user.click(button);
        } else {
            act(() => button.focus());
            await user.keyboard('{Enter}');
        }
        expect(addField()).toHaveFocus();
        expect(addField()).toHaveValue('Call Sam on Friday');
        expect(addTask).not.toHaveBeenCalled();
        await user.keyboard('{Enter}');
        await waitFor(() => expect(addTask).toHaveBeenCalledOnce());
        expect(addTask.mock.calls[0][0]).toBe('Call Sam on Friday');
        expect(addTask.mock.calls[0][1].dueDate).toBeUndefined();
        await user.type(addField(), 'Call Kim on Friday');
        expect(screen.getByRole('button', { name: 'Keep “on Friday” as text' })).toBeInTheDocument();
    });

    it('does nothing in an empty field', async () => {
        renderInbox();
        await typeAndPress('   ', { ctrlKey: true });
        expect(addTask).not.toHaveBeenCalled();
        expect(useUiStore.getState().editingTaskId).toBeNull();
    });

    it('keeps the text and opens nothing when the save fails', async () => {
        addTask.mockResolvedValue({ success: false, error: 'Archived project' });
        renderInbox();
        await typeAndPress('Rejected capture', { ctrlKey: true });
        expect(addTask).toHaveBeenCalledOnce();
        expect(addField()).toHaveValue('Rejected capture');
        expect(useUiStore.getState().editingTaskId).toBeNull();
    });

    it('names its keys while it has the focus, and describes them to screen readers', async () => {
        renderInbox();
        const line = screen.getByTestId('add-field-shortcuts');
        expect(line).toHaveTextContent('Enter Add · Ctrl+Enter Save & edit');
        expect(line).toHaveClass('invisible');
        act(() => addField().focus());
        await waitFor(() => expect(line).not.toHaveClass('invisible'));
        expect(addField()).toHaveAttribute('aria-describedby', line.id);
        act(() => addField().blur());
        await waitFor(() => expect(line).toHaveClass('invisible'));
    });

    it('shows no line on a phone or a touch screen in the browser', () => {
        vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
        try {
            renderInbox();
            expect(screen.queryByTestId('add-field-shortcuts')).not.toBeInTheDocument();
        } finally {
            vi.unstubAllGlobals();
        }
    });
});
