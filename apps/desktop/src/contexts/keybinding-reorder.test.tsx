import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import { useEffect } from 'react';
import { useTaskStore } from '@mindwtr/core';
import { LanguageProvider } from './language-context';
import { KeybindingProvider, useKeybindings, type KeybindingStyle, type TaskInsertOutcome, type TaskInsertPosition, type TaskListScope, type TaskMoveOutcome } from './keybinding-context';
import type { ReorderDirection } from '../lib/keyboard-reorder';
import type { Mock } from 'vitest';
import { useUiStore } from '../store/ui-store';

type Spies = {
    moveSelected: Mock<(direction: ReorderDirection) => TaskMoveOutcome>;
    insertTask: Mock<(position: TaskInsertPosition) => TaskInsertOutcome>;
    projectMove: Mock<(direction: ReorderDirection) => void>;
};

const Harness = ({ spies, withMove = true, projectOwnsFocus = false }: { spies: Spies; withMove?: boolean; projectOwnsFocus?: boolean }) => {
    const { registerTaskListScope, registerProjectListScope } = useKeybindings();
    useEffect(() => {
        const scope: TaskListScope = {
            kind: 'taskList',
            selectNext: vi.fn(),
            selectPrev: vi.fn(),
            selectFirst: vi.fn(),
            selectLast: vi.fn(),
            editSelected: vi.fn(),
            toggleDoneSelected: vi.fn(),
            deleteSelected: vi.fn(),
            ...(withMove ? { moveSelected: spies.moveSelected } : {}),
            insertTask: spies.insertTask,
        };
        registerTaskListScope(scope);
        registerProjectListScope({
            kind: 'projectList',
            selectNext: vi.fn(),
            selectPrev: vi.fn(),
            selectFirst: vi.fn(),
            selectLast: vi.fn(),
            focusSelected: () => true,
            moveSelected: spies.projectMove,
            ownsFocus: () => projectOwnsFocus,
        });
        return () => {
            registerTaskListScope(null);
            registerProjectListScope(null);
        };
    }, [projectOwnsFocus, registerProjectListScope, registerTaskListScope, spies, withMove]);
    return (
        <main data-main-content tabIndex={-1}>
            <div data-task-id="t1"><button type="button" data-task-view-toggle>Task 1</button></div>
            <input aria-label="Filter" />
            <nav data-sidebar-nav><button type="button" data-sidebar-item data-view="inbox">Inbox</button></nav>
        </main>
    );
};

const renderWithStyle = (style: KeybindingStyle, props: { withMove?: boolean; projectOwnsFocus?: boolean } = {}) => {
    useTaskStore.setState((state) => ({ settings: { ...state.settings, keybindingStyle: style } }));
    const spies: Spies = {
        moveSelected: vi.fn((_direction: ReorderDirection): TaskMoveOutcome => 'handled'),
        insertTask: vi.fn((_position: TaskInsertPosition): TaskInsertOutcome => 'inserted'),
        projectMove: vi.fn((_direction: ReorderDirection) => undefined),
    };
    const view = render(
        <LanguageProvider>
            <KeybindingProvider currentView="projects" onNavigate={vi.fn()}>
                <Harness spies={spies} {...props} />
            </KeybindingProvider>
        </LanguageProvider>,
    );
    return { ...view, spies };
};

const press = (init: KeyboardEventInit, target: Element | Window = window) => fireEvent.keyDown(target, init);

describe('keyboard reorder and insert shortcuts (#1683)', () => {
    beforeEach(() => {
        useUiStore.setState({ editingTaskId: null, toasts: [] } as never);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it.each(['vim', 'standard'] as const)('%s: Shift+K and Shift+J move the selected task', (style) => {
        const { spies } = renderWithStyle(style);
        press({ key: 'K', shiftKey: true });
        press({ key: 'J', shiftKey: true });
        expect(spies.moveSelected.mock.calls).toEqual([['up'], ['down']]);
    });

    it('vim: CapsLock j and k without Shift do not reorder', () => {
        const { spies } = renderWithStyle('vim');
        press({ key: 'J' });
        press({ key: 'K' });
        expect(spies.moveSelected).not.toHaveBeenCalled();
    });

    it('emacs: Shift+J does nothing, Alt+arrows move', () => {
        const { spies } = renderWithStyle('emacs');
        press({ key: 'J', shiftKey: true });
        press({ key: 'ArrowUp', altKey: true });
        press({ key: 'ArrowDown', altKey: true });
        expect(spies.moveSelected.mock.calls).toEqual([['up'], ['down']]);
    });

    it.each(['vim', 'standard', 'emacs'] as const)('%s: Alt+Up and Alt+Down move the selected task', (style) => {
        const { spies } = renderWithStyle(style);
        press({ key: 'ArrowUp', altKey: true });
        press({ key: 'ArrowDown', altKey: true });
        expect(spies.moveSelected.mock.calls).toEqual([['up'], ['down']]);
    });

    it('macOS: Ctrl+Cmd+Up and Ctrl+Cmd+Down move; elsewhere they do not', () => {
        const userAgent = vi.spyOn(window.navigator, 'userAgent', 'get');
        userAgent.mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)');
        const mac = renderWithStyle('vim');
        press({ key: 'ArrowUp', ctrlKey: true, metaKey: true });
        expect(mac.spies.moveSelected).toHaveBeenCalledWith('up');
        mac.unmount();
        userAgent.mockReturnValue('Mozilla/5.0 (X11; Linux x86_64)');
        const linux = renderWithStyle('vim');
        press({ key: 'ArrowUp', ctrlKey: true, metaKey: true });
        expect(linux.spies.moveSelected).not.toHaveBeenCalled();
    });

    it('never moves while typing in a field', () => {
        const { getByLabelText, spies } = renderWithStyle('vim');
        const input = getByLabelText('Filter');
        input.focus();
        press({ key: 'J', shiftKey: true }, input);
        press({ key: 'ArrowDown', altKey: true }, input);
        press({ key: 'o' }, input);
        expect(spies.moveSelected).not.toHaveBeenCalled();
        expect(spies.insertTask).not.toHaveBeenCalled();
    });

    it('does not move in the middle of a g or d chord', () => {
        const { spies } = renderWithStyle('vim');
        press({ key: 'g' });
        press({ key: 'J', shiftKey: true });
        expect(spies.moveSelected).not.toHaveBeenCalled();
    });

    it('does not move the task list while the sidebar has focus', () => {
        const { getByText, spies } = renderWithStyle('vim');
        getByText('Inbox').focus();
        press({ key: 'J', shiftKey: true }, getByText('Inbox'));
        expect(spies.moveSelected).not.toHaveBeenCalled();
    });

    it('moves the project row when the projects panel owns focus', () => {
        const { spies } = renderWithStyle('vim', { projectOwnsFocus: true });
        press({ key: 'K', shiftKey: true });
        expect(spies.projectMove).toHaveBeenCalledWith('up');
        expect(spies.moveSelected).not.toHaveBeenCalled();
    });

    it('shows the sorted hint once for a list without manual order, not on key repeat', () => {
        const { spies } = renderWithStyle('vim', { withMove: false });
        press({ key: 'J', shiftKey: true });
        press({ key: 'J', shiftKey: true, repeat: true });
        const toasts = useUiStore.getState().toasts;
        expect(toasts).toHaveLength(1);
        expect(toasts[0]?.message).toMatch(/sorted/i);
        expect(spies.moveSelected).not.toHaveBeenCalled();
    });

    it.each(['vim', 'standard'] as const)('%s: o adds below and Shift+O adds above', (style) => {
        const { spies } = renderWithStyle(style);
        press({ key: 'o' });
        press({ key: 'O', shiftKey: true });
        expect(spies.insertTask.mock.calls).toEqual([['below'], ['above']]);
    });

    it('o falls back to adding a task only when a task is selected but cannot take an inline insert', () => {
        const quickAdd = vi.fn();
        window.addEventListener('mindwtr:quick-add', quickAdd);
        const { spies } = renderWithStyle('vim');
        spies.insertTask.mockReturnValueOnce('none').mockReturnValueOnce('add');
        press({ key: 'o' });
        expect(quickAdd).not.toHaveBeenCalled();
        press({ key: 'o' });
        expect(quickAdd).toHaveBeenCalledTimes(1);
        window.removeEventListener('mindwtr:quick-add', quickAdd);
    });

    it('emacs: Ctrl+O adds below, a bare o does nothing', () => {
        const { spies } = renderWithStyle('emacs');
        press({ key: 'o' });
        press({ key: 'o', ctrlKey: true });
        expect(spies.insertTask.mock.calls).toEqual([['below']]);
    });
});
