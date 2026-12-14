import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { useTaskStore } from '@mindwtr/core';
import type { Task } from '@mindwtr/core';
import { useTaskListScope } from '../components/views/list/task-list-scope';
import { MINDWTR_NAVIGATE_EVENT } from '../lib/navigation-events';
import type { KeybindingStyle } from './keybinding-context';
import { KeybindingProvider } from './keybinding-context';
import { LanguageProvider } from './language-context';
import { useUiStore } from '../store/ui-store';

const renderWithStyle = (style: KeybindingStyle, children: ReactNode, onNavigate = vi.fn(), currentView = 'inbox') => {
    useTaskStore.setState((state) => ({ settings: { ...state.settings, keybindingStyle: style } }));
    return render(
        <LanguageProvider>
            <KeybindingProvider currentView={currentView} onNavigate={onNavigate}>
                {children}
            </KeybindingProvider>
        </LanguageProvider>,
    );
};

const styles: KeybindingStyle[] = ['vim', 'standard', 'emacs'];

beforeEach(() => {
    useUiStore.setState({ editingTaskId: null });
});

afterEach(() => {
    cleanup();
});

describe('Ctrl+F focuses the view filter box (#1683)', () => {
    it.each(styles)('focuses the visible filter input in %s style', (style) => {
        const { getByLabelText } = renderWithStyle(style, (
            <div data-main-content tabIndex={-1}>
                <input aria-label="Filter" data-view-filter-input />
            </div>
        ));

        fireEvent.keyDown(window, { key: 'f', code: 'KeyF', ctrlKey: true });

        expect(document.activeElement).toBe(getByLabelText('Filter'));
    });

    it('accepts Cmd+F', () => {
        const { getByLabelText } = renderWithStyle('vim', (
            <div data-main-content tabIndex={-1}>
                <input aria-label="Filter" data-view-filter-input />
            </div>
        ));

        fireEvent.keyDown(window, { key: 'f', code: 'KeyF', metaKey: true });

        expect(document.activeElement).toBe(getByLabelText('Filter'));
    });

    it('opens a closed filter panel so its input can take focus', () => {
        const FilterPanel = () => {
            const [open, setOpen] = useState(false);
            return (
                <div data-main-content tabIndex={-1}>
                    <button type="button" data-view-filter-toggle onClick={() => setOpen(true)}>Filters</button>
                    {open && <input aria-label="Filter" data-view-filter-input autoFocus />}
                </div>
            );
        };
        const { getByLabelText } = renderWithStyle('standard', <FilterPanel />);

        fireEvent.keyDown(window, { key: 'f', code: 'KeyF', ctrlKey: true });

        expect(document.activeElement).toBe(getByLabelText('Filter'));
    });

    it('leaves Ctrl+F alone while typing in another field', () => {
        const { getByLabelText } = renderWithStyle('emacs', (
            <div data-main-content tabIndex={-1}>
                <input aria-label="Title" />
                <input aria-label="Filter" data-view-filter-input />
            </div>
        ));
        const title = getByLabelText('Title');
        title.focus();

        const event = new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true, bubbles: true, cancelable: true });
        title.dispatchEvent(event);

        expect(document.activeElement).toBe(title);
        expect(event.defaultPrevented).toBe(false);
    });
});

const projectTask = (id: string, projectId?: string): Task => ({
    id,
    title: `Task ${id}`,
    status: 'next',
    projectId,
    tags: [],
    contexts: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
} as Task);

const TaskList = ({ tasks }: { tasks: Task[] }) => {
    const [selectedIndex, setSelectedIndex] = useState(0);
    useTaskListScope({
        getTasks: () => tasks,
        getSelectedIndex: () => selectedIndex,
        setSelectedIndex,
        t: (key: string) => key,
    });
    return (
        <div data-main-content tabIndex={-1}>
            {tasks.map((task) => (
                <div key={task.id} data-task-id={task.id}>
                    <button type="button" data-task-view-toggle>{task.title}</button>
                </div>
            ))}
        </div>
    );
};

describe('go to the selected task\'s project (#1683)', () => {
    const navigatedViews: string[] = [];
    const recordNavigation = (event: Event) => {
        navigatedViews.push((event as CustomEvent<{ view: string }>).detail.view);
    };

    beforeEach(() => {
        navigatedViews.length = 0;
        window.addEventListener(MINDWTR_NAVIGATE_EVENT, recordNavigation);
        useTaskStore.setState({ highlightTaskId: null });
        useUiStore.setState({ projectView: { selectedProjectId: null } });
    });

    afterEach(() => {
        window.removeEventListener(MINDWTR_NAVIGATE_EVENT, recordNavigation);
    });

    const tasks = [projectTask('1'), projectTask('2', 'project-a')];

    it.each(['vim', 'standard'] as const)('opens the project with the task highlighted on gP in %s style', (style) => {
        renderWithStyle(style, <TaskList tasks={tasks} />);

        fireEvent.keyDown(window, { key: 'j' });
        fireEvent.keyDown(window, { key: 'g' });
        fireEvent.keyDown(window, { key: 'Shift', shiftKey: true });
        fireEvent.keyDown(window, { key: 'P', shiftKey: true });

        expect(navigatedViews).toEqual(['projects']);
        expect(useUiStore.getState().projectView.selectedProjectId).toBe('project-a');
        expect(useTaskStore.getState().highlightTaskId).toBe('2');
    });

    it('opens the project on Alt+Shift+P in Emacs style, matching the physical key', () => {
        renderWithStyle('emacs', <TaskList tasks={tasks} />);

        fireEvent.keyDown(window, { key: 'n', ctrlKey: true });
        fireEvent.keyDown(window, { key: '∏', code: 'KeyP', altKey: true, shiftKey: true });

        expect(navigatedViews).toEqual(['projects']);
        expect(useTaskStore.getState().highlightTaskId).toBe('2');
    });

    it('does nothing for a task without a project', () => {
        renderWithStyle('vim', <TaskList tasks={tasks} />);

        fireEvent.keyDown(window, { key: 'g' });
        fireEvent.keyDown(window, { key: 'P', shiftKey: true });

        expect(navigatedViews).toEqual([]);
        expect(useTaskStore.getState().highlightTaskId).toBeNull();
    });
});

describe('saved search shortcuts (#1683)', () => {
    const savedSearches = [
        { id: 'first', name: 'First', query: 'status:next' },
        { id: 'second', name: 'Second', query: '@home' },
    ];

    beforeEach(() => {
        useTaskStore.setState((state) => ({ settings: { ...state.settings, savedSearches } }));
    });

    it.each(['vim', 'standard'] as const)('opens saved searches in sidebar order with g and a digit in %s style', (style) => {
        const onNavigate = vi.fn();
        renderWithStyle(style, <div data-main-content tabIndex={-1} />, onNavigate);

        fireEvent.keyDown(window, { key: 'g' });
        fireEvent.keyDown(window, { key: '2', code: 'Digit2' });

        expect(onNavigate).toHaveBeenCalledWith('savedSearch:second');
        expect(useTaskStore.getState().settings.filters?.areaId).toBeUndefined();
    });

    it('ignores a number with no saved search', () => {
        const onNavigate = vi.fn();
        renderWithStyle('vim', <div data-main-content tabIndex={-1} />, onNavigate);

        fireEvent.keyDown(window, { key: 'g' });
        fireEvent.keyDown(window, { key: '3', code: 'Digit3' });

        expect(onNavigate).not.toHaveBeenCalled();
    });

    it('opens saved searches with Alt and a digit in Emacs style, matching the physical key', () => {
        const onNavigate = vi.fn();
        renderWithStyle('emacs', <div data-main-content tabIndex={-1} />, onNavigate);

        fireEvent.keyDown(window, { key: '¡', code: 'Digit1', altKey: true });

        expect(onNavigate).toHaveBeenCalledWith('savedSearch:first');
    });
});

describe('new project shortcut (#1683)', () => {
    beforeEach(() => {
        useUiStore.setState({ projectView: { selectedProjectId: null } });
    });

    it.each(styles)('requests the new-project form and opens Projects on Ctrl+Shift+N in %s style', (style) => {
        const onNavigate = vi.fn();
        renderWithStyle(style, <div data-main-content tabIndex={-1} />, onNavigate);

        fireEvent.keyDown(window, { key: 'N', code: 'KeyN', ctrlKey: true, shiftKey: true });

        expect(onNavigate).toHaveBeenCalledWith('projects');
        expect(useUiStore.getState().projectView.createProjectRequested).toBe(true);
    });

    it('accepts Cmd+Shift+N', () => {
        const onNavigate = vi.fn();
        renderWithStyle('vim', <div data-main-content tabIndex={-1} />, onNavigate);

        fireEvent.keyDown(window, { key: 'N', code: 'KeyN', metaKey: true, shiftKey: true });

        expect(onNavigate).toHaveBeenCalledWith('projects');
    });
});
