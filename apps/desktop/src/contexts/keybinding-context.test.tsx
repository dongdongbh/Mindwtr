import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import { act, render, fireEvent, screen, waitFor } from '@testing-library/react';
import { useCallback, useEffect, useState } from 'react';
import { useTaskStore } from '@mindwtr/core';
import type { Task, TaskStatus } from '@mindwtr/core';
import { LanguageProvider } from './language-context';
import { releaseTaskEditSession, tryClaimTaskEditSession } from '../components/Task/task-edit-session';
import { useTaskListScope } from '../components/views/list/task-list-scope';
import { KeybindingProvider, TOGGLE_PROJECTS_PANEL_EVENT } from './keybinding-context';
import { useKeybindings, type SelectionTarget } from './keybinding-context';
import { useUiStore } from '../store/ui-store';
import { clearUndoableAction, registerUndoableAction, takeUndoableAction } from '../lib/undo-registry';
import { AREA_FILTER_ALL } from '@mindwtr/core';
import {
    GLOBAL_QUICK_ADD_SHORTCUT_ALTERNATE_N,
    GLOBAL_QUICK_ADD_SHORTCUT_ALTERNATE_Q,
    GLOBAL_QUICK_ADD_SHORTCUT_DEFAULT,
    GLOBAL_QUICK_ADD_SHORTCUT_LEGACY,
    type GlobalQuickAddShortcutSetting,
} from '../lib/global-quick-add-shortcut';

type ShortcutRuntimeWindow = Window & {
    __MINDWTR_FLATPAK__?: boolean;
    __TAURI_INTERNALS__?: object;
};

const shortcutCases: Array<{
    label: string;
    shortcut: GlobalQuickAddShortcutSetting;
    event: {
        key: string;
        code: string;
        ctrlKey?: boolean;
        metaKey?: boolean;
        altKey?: boolean;
        shiftKey?: boolean;
    };
}> = [
    {
        label: 'Ctrl+Alt+M',
        shortcut: GLOBAL_QUICK_ADD_SHORTCUT_DEFAULT,
        event: { key: 'm', code: 'KeyM', ctrlKey: true, altKey: true },
    },
    {
        label: 'Ctrl+Alt+N',
        shortcut: GLOBAL_QUICK_ADD_SHORTCUT_ALTERNATE_N,
        event: { key: 'n', code: 'KeyN', ctrlKey: true, altKey: true },
    },
    {
        label: 'Ctrl+Alt+Q',
        shortcut: GLOBAL_QUICK_ADD_SHORTCUT_ALTERNATE_Q,
        event: { key: 'q', code: 'KeyQ', ctrlKey: true, altKey: true },
    },
    {
        label: 'Ctrl+Shift+A',
        shortcut: GLOBAL_QUICK_ADD_SHORTCUT_LEGACY,
        event: { key: 'a', code: 'KeyA', ctrlKey: true, shiftKey: true },
    },
    {
        label: 'Cmd+Shift+A',
        shortcut: GLOBAL_QUICK_ADD_SHORTCUT_LEGACY,
        event: { key: 'a', code: 'KeyA', metaKey: true, shiftKey: true },
    },
];

const shortcutRuntimeCases = [
    { runtimeLabel: 'native Tauri', isTauri: true, isFlatpak: false, expectedInAppOpens: 0 },
    { runtimeLabel: 'Flatpak Tauri', isTauri: true, isFlatpak: true, expectedInAppOpens: 0 },
    { runtimeLabel: 'browser/PWA', isTauri: false, isFlatpak: false, expectedInAppOpens: 1 },
].flatMap((runtime) => shortcutCases.map((shortcutCase) => ({
    ...runtime,
    ...shortcutCase,
    shortcutLabel: shortcutCase.label,
})));

const DummyList = ({ focusAddInput, openSelected, setStatusSelected, editSelected, toggleDoneSelected }: { focusAddInput?: () => boolean; openSelected?: () => void; setStatusSelected?: (status: string) => void; editSelected?: () => void; toggleDoneSelected?: () => void } = {}) => {
    const { registerTaskListScope } = useKeybindings();
    const [selectedIndex, setSelectedIndex] = useState(0);
    const ids = ['1', '2'];

    const selectNext = useCallback(() => {
        setSelectedIndex((i) => Math.min(i + 1, ids.length - 1));
    }, [ids.length]);

    const selectPrev = useCallback(() => {
        setSelectedIndex((i) => Math.max(i - 1, 0));
    }, []);

    const selectFirst = useCallback(() => setSelectedIndex(0), []);
    const selectLast = useCallback(() => setSelectedIndex(ids.length - 1), [ids.length]);

    useEffect(() => {
        registerTaskListScope({
            kind: 'taskList',
            selectNext,
            selectPrev,
            selectFirst,
            selectLast,
            editSelected: editSelected ?? vi.fn(),
            openSelected,
            toggleDoneSelected: toggleDoneSelected ?? vi.fn(),
            deleteSelected: vi.fn(),
            setStatusSelected,
            focusAddInput,
        });
        return () => registerTaskListScope(null);
    }, [editSelected, focusAddInput, openSelected, registerTaskListScope, selectNext, selectPrev, selectFirst, selectLast, setStatusSelected, toggleDoneSelected]);

    return (
        <div>
            {ids.map((id, index) => (
                <div key={id} data-task-id={id} className={index === selectedIndex ? 'ring-2' : ''}>
                    Task {id}
                </div>
            ))}
        </div>
    );
};

const realTaskStore = useTaskStore.getState();

const scopedTask = (id: string): Task => ({
    id,
    title: `Task ${id}`,
    status: 'next',
    tags: [],
    contexts: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
} as Task);


const ScopedTaskList = ({
    tasks,
    onEdit,
    toggleSelect,
}: {
    tasks: Task[];
    onEdit?: (taskId: string) => void;
    toggleSelect?: (task: Task) => void;
}) => {
    const [selectedIndex, setSelectedIndex] = useState(0);
    useTaskListScope({
        getTasks: () => tasks,
        getSelectedIndex: () => selectedIndex,
        setSelectedIndex,
        t: (key: string) => key,
        toggleSelect,
    });

    return (
        <div data-main-content tabIndex={-1}>
            <input
                type="text"
                data-view-filter-input
                placeholder="Search..."
                defaultValue=""
            />
            {tasks.map((task) => (
                <div key={task.id} data-task-id={task.id}>
                    <button type="button" aria-label="Done">Done circle</button>
                    <button type="button" data-task-view-toggle aria-expanded={false}>
                        {task.title}
                    </button>
                    <button type="button" data-other-task-control>Other task control {task.id}</button>
                    <button type="button" data-task-edit-trigger onClick={() => onEdit?.(task.id)}>
                        Edit {task.id}
                    </button>
                </div>
            ))}
        </div>
    );
};


const ListWithFocusSelected = () => {
    const { registerTaskListScope } = useKeybindings();
    const [selectedIndex, setSelectedIndex] = useState(0);
    const ids = ['1', '2'];

    const selectNext = useCallback(() => {
        setSelectedIndex((i) => Math.min(i + 1, ids.length - 1));
    }, [ids.length]);
    const selectPrev = useCallback(() => {
        setSelectedIndex((i) => Math.max(i - 1, 0));
    }, []);
    const focusSelected = useCallback(() => {
        const id = ids[selectedIndex];
        const toggle = document.querySelector(
            `[data-task-id="${id}"] [data-task-view-toggle]`,
        ) as HTMLElement | null;
        toggle?.focus();
        return true;
    }, [ids, selectedIndex]);

    useEffect(() => {
        registerTaskListScope({
            kind: 'taskList',
            selectNext,
            selectPrev,
            selectFirst: vi.fn(),
            selectLast: vi.fn(),
            editSelected: vi.fn(),
            toggleDoneSelected: vi.fn(),
            deleteSelected: vi.fn(),
            focusSelected,
        });
        return () => registerTaskListScope(null);
    }, [registerTaskListScope, selectNext, selectPrev, focusSelected]);

    return (
        <div data-main-content tabIndex={-1}>
            {ids.map((id, index) => (
                <div key={id} data-task-id={id} className={index === selectedIndex ? 'ring-2' : ''}>
                    <button type="button" data-task-view-toggle aria-expanded={false}>
                        Task {id}
                    </button>
                </div>
            ))}
        </div>
    );
};

type ProjectScopeSpies = {
    selectNext: () => void;
    selectPrev: () => void;
    selectFirst: () => void;
    selectLast: () => void;
};

type TaskActionSpies = {
    editSelected: () => void;
    openQuickActions: () => void;
    toggleDoneSelected: () => void;
    toggleSelectSelected: () => void;
    toggleFocusSelected: () => void;
    renameSelected: () => void;
    deleteSelected: () => void;
    setStatusSelected: (status: TaskStatus) => void;
};

const ProjectAndTaskScopes = ({
    projectSpies,
    taskSpies,
}: {
    projectSpies: ProjectScopeSpies;
    taskSpies: TaskActionSpies;
}) => {
    const { registerProjectListScope, registerTaskListScope } = useKeybindings();

    useEffect(() => {
        registerProjectListScope({
            kind: 'projectList',
            ...projectSpies,
            focusSelected: () => {
                document.querySelector<HTMLElement>('[data-project-id="project-1"]')?.focus();
                return true;
            },
            ownsFocus: () => {
                const active = document.activeElement;
                return active instanceof HTMLElement
                    && active.closest('[data-project-navigation-item]') !== null
                    && active.closest('[data-project-selection-ignore="true"]') === null;
            },
        });
        registerTaskListScope({
            kind: 'taskList',
            selectNext: vi.fn(),
            selectPrev: vi.fn(),
            selectFirst: vi.fn(),
            selectLast: vi.fn(),
            editSelected: taskSpies.editSelected,
            openQuickActions: taskSpies.openQuickActions,
            toggleDoneSelected: taskSpies.toggleDoneSelected,
            toggleSelectSelected: taskSpies.toggleSelectSelected,
            toggleFocusSelected: taskSpies.toggleFocusSelected,
            renameSelected: taskSpies.renameSelected,
            deleteSelected: taskSpies.deleteSelected,
            setStatusSelected: taskSpies.setStatusSelected,
            focusSelected: () => {
                document.querySelector<HTMLElement>('[data-task-view-toggle]')?.focus();
                return true;
            },
        });
        return () => {
            registerProjectListScope(null);
            registerTaskListScope(null);
        };
    }, [projectSpies, registerProjectListScope, registerTaskListScope, taskSpies]);

    return (
        <div>
            <button type="button" data-sidebar-item data-view="projects">Projects</button>
            <div data-main-content tabIndex={-1}>Main content</div>
            <nav data-sidebar-nav>
            <div data-project-navigation-root>
                <div role="button" tabIndex={0} data-project-navigation-item data-project-id="project-1">
                    Project 1
                    <button type="button" data-project-selection-ignore="true">Drag</button>
                </div>
                <ul>
                    <li><button type="button" data-project-selection-ignore="true">Listed task</button></li>
                </ul>
            </div>
            <button type="button" data-sidebar-section-toggle>More</button>
            </nav>
            <div data-project-workspace tabIndex={-1}>
                <div data-task-id="task-1">
                    <button type="button" data-task-view-toggle>Task 1</button>
                </div>
            </div>
        </div>
    );
};

const createProjectScopeSpies = (): ProjectScopeSpies => ({
    selectNext: vi.fn(),
    selectPrev: vi.fn(),
    selectFirst: vi.fn(),
    selectLast: vi.fn(),
});

const createTaskActionSpies = (): TaskActionSpies => ({
    editSelected: vi.fn(),
    openQuickActions: vi.fn(),
    toggleDoneSelected: vi.fn(),
    toggleSelectSelected: vi.fn(),
    toggleFocusSelected: vi.fn(),
    renameSelected: vi.fn(),
    deleteSelected: vi.fn(),
    setStatusSelected: vi.fn(),
});

const SidebarTraversalHarness = ({ historyHidden = true }: { historyHidden?: boolean }) => (
    <>
        <nav data-sidebar-nav>
            <button type="button" data-sidebar-item data-view="inbox">Inbox</button>
            <section data-sidebar-section>
                <button type="button" data-sidebar-section-toggle>More</button>
                <div hidden={historyHidden}>
                    <button type="button" data-sidebar-item data-view="history" data-active-views="done archived">History</button>
                </div>
            </section>
        </nav>
        <main data-main-content tabIndex={-1}>Main content</main>
    </>
);

describe('KeybindingProvider (vim)', () => {
    beforeEach(() => {
        useUiStore.setState({ editingTaskId: null });
        useTaskStore.setState((state) => ({
            settings: {
                ...state.settings,
                keybindingStyle: 'vim',
            },
        }));
    });

    afterEach(() => {
        const runtimeWindow = window as ShortcutRuntimeWindow;
        delete runtimeWindow.__TAURI_INTERNALS__;
        delete runtimeWindow.__MINDWTR_FLATPAK__;
    });

    it('toggles keyboard shortcut help closed with a second question mark', async () => {
        const { queryByRole } = render(
            <LanguageProvider>
                <KeybindingProvider currentView="inbox" onNavigate={vi.fn()}>
                    <DummyList />
                </KeybindingProvider>
            </LanguageProvider>
        );

        fireEvent.keyDown(window, { key: '?' });
        expect(queryByRole('dialog')).not.toBeNull();
        expect(queryByRole('combobox')).toHaveFocus();
        expect(queryByRole('combobox')).toHaveValue('');

        fireEvent.keyDown(window, { key: '?' });
        await waitFor(() => expect(queryByRole('dialog')).toBeNull());
    });

    it.each([
        { style: 'standard' as const, next: { key: 'ArrowDown' }, previous: { key: 'ArrowUp' } },
        { style: 'vim' as const, next: { key: 'j' }, previous: { key: 'k' } },
        { style: 'emacs' as const, next: { key: 'n', ctrlKey: true }, previous: { key: 'p', ctrlKey: true } },
    ])('moves $style sidebar focus through the collapsed section toggle without entering hidden items', ({ style, next, previous }) => {
        useTaskStore.setState((state) => ({
            settings: { ...state.settings, keybindingStyle: style },
        }));
        render(
            <LanguageProvider>
                <KeybindingProvider currentView="inbox" onNavigate={vi.fn()}>
                    <SidebarTraversalHarness />
                </KeybindingProvider>
            </LanguageProvider>
        );

        const inbox = document.querySelector<HTMLElement>('[data-view="inbox"]')!;
        const more = document.querySelector<HTMLElement>('[data-sidebar-section-toggle]')!;
        const history = document.querySelector<HTMLElement>('[data-view="history"]')!;
        inbox.focus();

        fireEvent.keyDown(window, next);
        expect(more).toHaveFocus();
        expect(history).not.toHaveFocus();

        fireEvent.keyDown(window, next);
        expect(more).toHaveFocus();

        fireEvent.keyDown(window, previous);
        expect(inbox).toHaveFocus();
    });

    it.each([
        { style: 'standard' as const, key: 'ArrowLeft' },
        { style: 'vim' as const, key: 'h' },
    ])('returns $style focus from a hidden current view to its collapsed section toggle', ({ style, key }) => {
        useTaskStore.setState((state) => ({
            settings: { ...state.settings, keybindingStyle: style },
        }));
        render(
            <LanguageProvider>
                <KeybindingProvider currentView="history" onNavigate={vi.fn()}>
                    <SidebarTraversalHarness />
                </KeybindingProvider>
            </LanguageProvider>
        );

        document.querySelector<HTMLElement>('[data-main-content]')!.focus();
        fireEvent.keyDown(window, { key });

        expect(document.querySelector('[data-sidebar-section-toggle]')).toHaveFocus();
        expect(document.querySelector('[data-view="history"]')).not.toHaveFocus();
    });

    it.each(['done', 'archived'])('returns focus to the visible History alias from the %s view', (currentView) => {
        useTaskStore.setState((state) => ({
            settings: { ...state.settings, keybindingStyle: 'standard' },
        }));
        render(
            <LanguageProvider>
                <KeybindingProvider currentView={currentView} onNavigate={vi.fn()}>
                    <SidebarTraversalHarness historyHidden={false} />
                </KeybindingProvider>
            </LanguageProvider>
        );

        document.querySelector<HTMLElement>('[data-main-content]')!.focus();
        fireEvent.keyDown(window, { key: 'ArrowLeft' });

        expect(document.querySelector('[data-view="history"]')).toHaveFocus();
    });

    it('moves selection with j/k', async () => {
        render(
            <LanguageProvider>
                <KeybindingProvider currentView="inbox" onNavigate={vi.fn()}>
                    <DummyList />
                </KeybindingProvider>
            </LanguageProvider>
        );

        const first = document.querySelector('[data-task-id="1"]');
        const second = document.querySelector('[data-task-id="2"]');

        expect(first?.className).toMatch(/ring-2/);
        expect(second?.className).not.toMatch(/ring-2/);

        await waitFor(() => {
            expect(document.querySelector('[data-task-id="1"]')?.className).toMatch(/ring-2/);
        });

        fireEvent.keyDown(window, { key: 'j' });

        await waitFor(() => {
            expect(document.querySelector('[data-task-id="2"]')?.className).toMatch(/ring-2/);
        });
    });

    it('triggers quick add with Ctrl+Alt+M', () => {
        useTaskStore.setState((state) => ({
            settings: { ...state.settings, globalQuickAddShortcut: GLOBAL_QUICK_ADD_SHORTCUT_DEFAULT },
        }));
        const quickAddListener = vi.fn();
        window.addEventListener('mindwtr:quick-add', quickAddListener);

        render(
            <LanguageProvider>
                <KeybindingProvider currentView="inbox" onNavigate={vi.fn()}>
                    <DummyList />
                </KeybindingProvider>
            </LanguageProvider>
        );

        fireEvent.keyDown(window, { key: 'm', code: 'KeyM', ctrlKey: true, altKey: true });

        expect(quickAddListener).toHaveBeenCalledTimes(1);
        window.removeEventListener('mindwtr:quick-add', quickAddListener);
    });

    it.each(shortcutRuntimeCases)(
        'routes $shortcutLabel through the correct owner in $runtimeLabel',
        ({ shortcut, event, isTauri, isFlatpak, expectedInAppOpens }) => {
            const runtimeWindow = window as ShortcutRuntimeWindow;
            if (isTauri) runtimeWindow.__TAURI_INTERNALS__ = {};
            if (isFlatpak) runtimeWindow.__MINDWTR_FLATPAK__ = true;
            useTaskStore.setState((state) => ({
                settings: {
                    ...state.settings,
                    globalQuickAddShortcut: shortcut,
                },
            }));

            const quickAddListener = vi.fn();
            window.addEventListener('mindwtr:quick-add', quickAddListener);

            render(
                <LanguageProvider>
                    <KeybindingProvider currentView="inbox" onNavigate={vi.fn()}>
                        <DummyList />
                    </KeybindingProvider>
                </LanguageProvider>
            );

            fireEvent.keyDown(window, event);

            expect(quickAddListener).toHaveBeenCalledTimes(expectedInAppOpens);
            window.removeEventListener('mindwtr:quick-add', quickAddListener);
        }
    );

    it.each(['vim', 'emacs'] as const)('a focuses the scope add input instead of the global quick add in %s style (#978)', (style) => {
        const focusAddInput = vi.fn(() => true);
        const quickAddListener = vi.fn();
        window.addEventListener('mindwtr:quick-add', quickAddListener);
        useTaskStore.setState((state) => ({
            settings: {
                ...state.settings,
                keybindingStyle: style,
            },
        }));

        render(
            <LanguageProvider>
                <KeybindingProvider currentView="inbox" onNavigate={vi.fn()}>
                    <DummyList focusAddInput={focusAddInput} />
                </KeybindingProvider>
            </LanguageProvider>
        );

        fireEvent.keyDown(window, { key: 'a' });

        expect(focusAddInput).toHaveBeenCalledTimes(1);
        expect(quickAddListener).not.toHaveBeenCalled();
        window.removeEventListener('mindwtr:quick-add', quickAddListener);
    });

    it('a clicks the view add-task trigger when the scope has no add input (#978)', () => {
        const quickAddListener = vi.fn();
        const triggerClick = vi.fn();
        window.addEventListener('mindwtr:quick-add', quickAddListener);
        useTaskStore.setState((state) => ({
            settings: {
                ...state.settings,
                keybindingStyle: 'vim',
            },
        }));

        render(
            <LanguageProvider>
                <KeybindingProvider currentView="projects" onNavigate={vi.fn()}>
                    <div data-main-content>
                        <button type="button" data-add-task-trigger onClick={triggerClick}>Add task</button>
                        <DummyList />
                    </div>
                </KeybindingProvider>
            </LanguageProvider>
        );

        fireEvent.keyDown(window, { key: 'a' });

        expect(triggerClick).toHaveBeenCalledTimes(1);
        expect(quickAddListener).not.toHaveBeenCalled();
        window.removeEventListener('mindwtr:quick-add', quickAddListener);
    });

    it('a falls back to the global quick add when the view has no add affordance', () => {
        const quickAddListener = vi.fn();
        window.addEventListener('mindwtr:quick-add', quickAddListener);
        useTaskStore.setState((state) => ({
            settings: {
                ...state.settings,
                keybindingStyle: 'vim',
            },
        }));

        render(
            <LanguageProvider>
                <KeybindingProvider currentView="inbox" onNavigate={vi.fn()}>
                    <DummyList />
                </KeybindingProvider>
            </LanguageProvider>
        );

        fireEvent.keyDown(window, { key: 'a' });

        expect(quickAddListener).toHaveBeenCalledTimes(1);
        window.removeEventListener('mindwtr:quick-add', quickAddListener);
    });

    it('does not use o as an add-task shortcut', () => {
        const quickAddListener = vi.fn();
        window.addEventListener('mindwtr:quick-add', quickAddListener);

        render(
            <LanguageProvider>
                <KeybindingProvider currentView="inbox" onNavigate={vi.fn()}>
                    <DummyList />
                </KeybindingProvider>
            </LanguageProvider>
        );

        fireEvent.keyDown(window, { key: 'o' });

        expect(quickAddListener).not.toHaveBeenCalled();
        window.removeEventListener('mindwtr:quick-add', quickAddListener);
    });

    it('toggles the projects panel with Ctrl+Shift+B only in Projects', () => {
        const onToggle = vi.fn();
        window.addEventListener(TOGGLE_PROJECTS_PANEL_EVENT, onToggle);
        const originalUpdateSettings = useTaskStore.getState().updateSettings;
        const updateSettings = vi.fn().mockResolvedValue(undefined);
        useTaskStore.setState({ updateSettings });
        const { rerender } = render(
            <LanguageProvider>
                <KeybindingProvider currentView="projects" onNavigate={vi.fn()}>
                    <DummyList />
                </KeybindingProvider>
            </LanguageProvider>
        );

        fireEvent.keyDown(window, { key: 'B', code: 'KeyB', ctrlKey: true, shiftKey: true });
        expect(onToggle).toHaveBeenCalledTimes(1);
        expect(updateSettings).not.toHaveBeenCalled();

        rerender(
            <LanguageProvider>
                <KeybindingProvider currentView="inbox" onNavigate={vi.fn()}>
                    <DummyList />
                </KeybindingProvider>
            </LanguageProvider>
        );
        fireEvent.keyDown(window, { key: 'B', code: 'KeyB', ctrlKey: true, shiftKey: true });
        expect(onToggle).toHaveBeenCalledTimes(1);
        window.removeEventListener(TOGGLE_PROJECTS_PANEL_EVENT, onToggle);
        useTaskStore.setState({ updateSettings: originalUpdateSettings });
    });

    it('opens settings with Cmd+,', () => {
        const onNavigate = vi.fn();
        render(
            <LanguageProvider>
                <KeybindingProvider currentView="inbox" onNavigate={onNavigate}>
                    <DummyList />
                </KeybindingProvider>
            </LanguageProvider>
        );

        fireEvent.keyDown(window, { key: ',', code: 'Comma', metaKey: true });

        expect(onNavigate).toHaveBeenCalledWith('settings');
    });


    it.each([
        {
            style: 'vim' as const,
            press: () => {
                fireEvent.keyDown(window, { key: 'g' });
                fireEvent.keyDown(window, { key: 'T', shiftKey: true });
            },
        },
        {
            style: 'emacs' as const,
            press: () => {
                fireEvent.keyDown(window, { key: 'T', altKey: true, shiftKey: true });
            },
        },
    ])('navigates to Trash with the capital T go-to chord in $style style', ({ style, press }) => {
        const onNavigate = vi.fn();
        useTaskStore.setState((state) => ({
            settings: { ...state.settings, keybindingStyle: style },
        }));

        render(
            <LanguageProvider>
                <KeybindingProvider currentView="inbox" onNavigate={onNavigate}>
                    <DummyList />
                </KeybindingProvider>
            </LanguageProvider>
        );

        (document.activeElement as HTMLElement | null)?.blur?.();
        press();

        expect(onNavigate).toHaveBeenCalledWith('trash');
    });

    it('goes back with Alt+Left while the task editor pane is open beside the list', () => {
        useUiStore.setState({ editingTaskId: 'task-123', editorPane: { taskId: 'task-123', inboxSession: false } });
        const onNavigateHistory = vi.fn();
        render(
            <LanguageProvider>
                <KeybindingProvider currentView="inbox" onNavigate={vi.fn()} onNavigateHistory={onNavigateHistory}>
                    <DummyList />
                </KeybindingProvider>
            </LanguageProvider>
        );

        fireEvent.keyDown(document.body, { key: 'ArrowLeft', altKey: true });

        expect(onNavigateHistory).toHaveBeenCalledWith(-1, 'keyboard');
        useUiStore.setState({ editingTaskId: null, editorPane: null });
    });

    describe('an edit that no editor has opened', () => {
        const waitingTask = 'task-without-row';
        const renderList = () => render(
            <LanguageProvider>
                <KeybindingProvider currentView="inbox" onNavigate={vi.fn()}>
                    <DummyList />
                </KeybindingProvider>
            </LanguageProvider>
        );
        afterEach(() => {
            vi.useRealTimers();
            useUiStore.setState({ editingTaskId: null });
        });

        it('ends with Escape', () => {
            useUiStore.setState({ editingTaskId: waitingTask });
            renderList();
            fireEvent.keyDown(window, { key: 'Escape' });
            expect(useUiStore.getState().editingTaskId).toBeNull();
        });

        it('ends by itself, so the list keys work again', () => {
            vi.useFakeTimers();
            useUiStore.setState({ editingTaskId: waitingTask });
            renderList();
            act(() => { vi.advanceTimersByTime(4_000); });
            expect(useUiStore.getState().editingTaskId).toBeNull();
        });

        it('stays while an editor holds it', () => {
            vi.useFakeTimers();
            const owner = {};
            expect(tryClaimTaskEditSession(waitingTask, owner)).toBe(true);
            useUiStore.setState({ editingTaskId: waitingTask });
            renderList();
            act(() => { vi.advanceTimersByTime(60_000); });
            fireEvent.keyDown(window, { key: 'Escape' });
            expect(useUiStore.getState().editingTaskId).toBe(waitingTask);
            releaseTaskEditSession(waitingTask, owner);
        });
    });

    it('dispatches global edit cancel on Escape while editing', () => {
        const cancelListener = vi.fn();
        window.addEventListener('mindwtr:cancel-task-edit', cancelListener);
        useUiStore.setState({ editingTaskId: 'task-123' });

        render(
            <LanguageProvider>
                <KeybindingProvider currentView="inbox" onNavigate={vi.fn()}>
                    <DummyList />
                </KeybindingProvider>
            </LanguageProvider>
        );

        fireEvent.keyDown(window, { key: 'Escape' });

        expect(cancelListener).toHaveBeenCalledTimes(1);
        const event = cancelListener.mock.calls[0]?.[0] as CustomEvent<{ taskId: string }>;
        expect(event.detail.taskId).toBe('task-123');
        window.removeEventListener('mindwtr:cancel-task-edit', cancelListener);
    });

    it('switches the global area filter with a number chord in sidebar order', async () => {
        useTaskStore.setState((state) => ({
            ...state,
            _allAreas: [
                { id: 'area-work', name: 'Work', order: 2, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
                { id: 'area-home', name: 'Home', order: 0, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
                { id: 'area-errands', name: 'Errands', order: 1, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
            ],
            settings: {
                ...state.settings,
                filters: {
                    ...(state.settings?.filters ?? {}),
                    areaId: 'area-work',
                },
            },
        }));

        render(
            <LanguageProvider>
                <KeybindingProvider currentView="inbox" onNavigate={vi.fn()}>
                    <DummyList />
                </KeybindingProvider>
            </LanguageProvider>
        );

        fireEvent.keyDown(window, { key: 'A', shiftKey: true });
        fireEvent.keyDown(window, { key: '2' });

        await waitFor(() => {
            expect(useTaskStore.getState().settings?.filters?.areaId).toBe('area-errands');
        });
    });

    it('clears the global area filter with A0', async () => {
        useTaskStore.setState((state) => ({
            ...state,
            _allAreas: [
                { id: 'area-home', name: 'Home', order: 0, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
            ],
            settings: {
                ...state.settings,
                filters: {
                    ...(state.settings?.filters ?? {}),
                    areaId: 'area-home',
                },
            },
        }));

        render(
            <LanguageProvider>
                <KeybindingProvider currentView="inbox" onNavigate={vi.fn()}>
                    <DummyList />
                </KeybindingProvider>
            </LanguageProvider>
        );

        fireEvent.keyDown(window, { key: 'A', shiftKey: true });
        fireEvent.keyDown(window, { key: '0' });

        await waitFor(() => {
            expect(useTaskStore.getState().settings?.filters?.areaId).toBe(AREA_FILTER_ALL);
        });
    });

    it('switches the area filter with a bare digit, no chord prefix', async () => {
        useTaskStore.setState((state) => ({
            ...state,
            _allAreas: [
                { id: 'area-home', name: 'Home', order: 0, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
                { id: 'area-errands', name: 'Errands', order: 1, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
            ],
            settings: {
                ...state.settings,
                filters: {
                    ...(state.settings?.filters ?? {}),
                    areaId: 'area-home',
                },
            },
        }));

        render(
            <LanguageProvider>
                <KeybindingProvider currentView="inbox" onNavigate={vi.fn()}>
                    <DummyList />
                </KeybindingProvider>
            </LanguageProvider>
        );

        fireEvent.keyDown(window, { key: '2', code: 'Digit2' });

        await waitFor(() => {
            expect(useTaskStore.getState().settings?.filters?.areaId).toBe('area-errands');
        });
    });

    it('clears the area filter with a bare 0 and ignores digits with no matching area', async () => {
        useTaskStore.setState((state) => ({
            ...state,
            _allAreas: [
                { id: 'area-home', name: 'Home', order: 0, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
            ],
            settings: {
                ...state.settings,
                filters: {
                    ...(state.settings?.filters ?? {}),
                    areaId: 'area-home',
                },
            },
        }));

        render(
            <LanguageProvider>
                <KeybindingProvider currentView="inbox" onNavigate={vi.fn()}>
                    <DummyList />
                </KeybindingProvider>
            </LanguageProvider>
        );

        fireEvent.keyDown(window, { key: '9', code: 'Digit9' });
        expect(useTaskStore.getState().settings?.filters?.areaId).toBe('area-home');

        fireEvent.keyDown(window, { key: '0', code: 'Digit0' });
        await waitFor(() => {
            expect(useTaskStore.getState().settings?.filters?.areaId).toBe(AREA_FILTER_ALL);
        });
    });

    it('starts the area filter chord when Shift+a reports lowercase a', async () => {
        useTaskStore.setState((state) => ({
            ...state,
            _allAreas: [
                { id: 'area-home', name: 'Home', order: 0, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
                { id: 'area-work', name: 'Work', order: 1, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
            ],
            settings: {
                ...state.settings,
                filters: {
                    ...(state.settings?.filters ?? {}),
                    areaId: AREA_FILTER_ALL,
                },
            },
        }));

        render(
            <LanguageProvider>
                <KeybindingProvider currentView="inbox" onNavigate={vi.fn()}>
                    <DummyList />
                </KeybindingProvider>
            </LanguageProvider>
        );

        fireEvent.keyDown(window, { key: 'a', shiftKey: true });
        fireEvent.keyDown(window, { key: '2' });

        await waitFor(() => {
            expect(useTaskStore.getState().settings?.filters?.areaId).toBe('area-work');
        });
    });

    it('applies the area chord when Shift stays held through the digit', async () => {
        useTaskStore.setState((state) => ({
            ...state,
            _allAreas: [
                { id: 'area-home', name: 'Home', order: 0, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
                { id: 'area-work', name: 'Work', order: 1, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
            ],
            settings: {
                ...state.settings,
                filters: {
                    ...(state.settings?.filters ?? {}),
                    areaId: AREA_FILTER_ALL,
                },
            },
        }));

        render(
            <LanguageProvider>
                <KeybindingProvider currentView="inbox" onNavigate={vi.fn()}>
                    <DummyList />
                </KeybindingProvider>
            </LanguageProvider>
        );

        fireEvent.keyDown(window, { key: 'A', shiftKey: true });
        fireEvent.keyDown(window, { key: '!', code: 'Digit2', shiftKey: true });

        await waitFor(() => {
            expect(useTaskStore.getState().settings?.filters?.areaId).toBe('area-work');
        });
    });

    it('keeps the area chord pending when Shift is pressed before the digit', async () => {
        useTaskStore.setState((state) => ({
            ...state,
            _allAreas: [
                { id: 'area-home', name: 'Home', order: 0, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
            ],
            settings: {
                ...state.settings,
                filters: {
                    ...(state.settings?.filters ?? {}),
                    areaId: AREA_FILTER_ALL,
                },
            },
        }));

        render(
            <LanguageProvider>
                <KeybindingProvider currentView="inbox" onNavigate={vi.fn()}>
                    <DummyList />
                </KeybindingProvider>
            </LanguageProvider>
        );

        fireEvent.keyDown(window, { key: 'A', shiftKey: true });
        fireEvent.keyDown(window, { key: 'Shift', shiftKey: true });
        fireEvent.keyDown(window, { key: '1', code: 'Digit1' });

        await waitFor(() => {
            expect(useTaskStore.getState().settings?.filters?.areaId).toBe('area-home');
        });
    });

    it('opens quick add for Caps Lock A without Shift instead of arming the chord', async () => {
        useTaskStore.setState((state) => ({
            ...state,
            _allAreas: [
                { id: 'area-home', name: 'Home', order: 0, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
            ],
            settings: {
                ...state.settings,
                filters: {
                    ...(state.settings?.filters ?? {}),
                    areaId: AREA_FILTER_ALL,
                },
            },
        }));
        const quickAddListener = vi.fn();
        window.addEventListener('mindwtr:quick-add', quickAddListener);

        render(
            <LanguageProvider>
                <KeybindingProvider currentView="inbox" onNavigate={vi.fn()}>
                    <DummyList />
                </KeybindingProvider>
            </LanguageProvider>
        );

        fireEvent.keyDown(window, { key: 'A', shiftKey: false });

        expect(quickAddListener).toHaveBeenCalledTimes(1);


        fireEvent.keyDown(window, { key: '1', code: 'Digit1' });
        await waitFor(() => {
            expect(useTaskStore.getState().settings?.filters?.areaId).toBe('area-home');
        });
        window.removeEventListener('mindwtr:quick-add', quickAddListener);
    });

    it('can switch area filters repeatedly with A number chords', async () => {
        useTaskStore.setState((state) => ({
            ...state,
            _allAreas: [
                { id: 'area-home', name: 'Home', order: 0, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
                { id: 'area-work', name: 'Work', order: 1, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
            ],
            settings: {
                ...state.settings,
                filters: {
                    ...(state.settings?.filters ?? {}),
                    areaId: AREA_FILTER_ALL,
                },
            },
        }));

        render(
            <LanguageProvider>
                <KeybindingProvider currentView="inbox" onNavigate={vi.fn()}>
                    <DummyList />
                </KeybindingProvider>
            </LanguageProvider>
        );

        fireEvent.keyDown(window, { key: 'A', shiftKey: true });
        fireEvent.keyDown(window, { key: '1' });

        await waitFor(() => {
            expect(useTaskStore.getState().settings?.filters?.areaId).toBe('area-home');
        });

        fireEvent.keyDown(window, { key: 'A', shiftKey: true });
        fireEvent.keyDown(window, { key: '2' });

        await waitFor(() => {
            expect(useTaskStore.getState().settings?.filters?.areaId).toBe('area-work');
        });

        fireEvent.keyDown(window, { key: 'A', shiftKey: true });
        fireEvent.keyDown(window, { key: '0' });

        await waitFor(() => {
            expect(useTaskStore.getState().settings?.filters?.areaId).toBe(AREA_FILTER_ALL);
        });
    });

    it('ignores list shortcuts while focus is inside an open menu', () => {
        const editSelected = vi.fn();
        const toggleDoneSelected = vi.fn();

        const MenuHarness = () => {
            const { registerTaskListScope } = useKeybindings();
            useEffect(() => {
                registerTaskListScope({
                    kind: 'taskList',
                    selectNext: vi.fn(),
                    selectPrev: vi.fn(),
                    selectFirst: vi.fn(),
                    selectLast: vi.fn(),
                    editSelected,
                    toggleDoneSelected,
                    deleteSelected: vi.fn(),
                });
                return () => registerTaskListScope(null);
            }, [registerTaskListScope]);
            return (
                <div role="menu">
                    <button type="button" role="menuitem">Duplicate</button>
                </div>
            );
        };

        render(
            <LanguageProvider>
                <KeybindingProvider currentView="inbox" onNavigate={vi.fn()}>
                    <MenuHarness />
                </KeybindingProvider>
            </LanguageProvider>
        );

        const item = document.querySelector('[role="menuitem"]') as HTMLButtonElement;
        item.focus();
        fireEvent.keyDown(item, { key: 'e' });
        fireEvent.keyDown(item, { key: 'x' });

        expect(editSelected).not.toHaveBeenCalled();
        expect(toggleDoneSelected).not.toHaveBeenCalled();
    });

    it('ignores list shortcuts while a modal dialog is open, even with focus outside it', () => {
        const editSelected = vi.fn();
        const toggleDoneSelected = vi.fn();
        const openSelected = vi.fn();
        const selectNext = vi.fn();

        const DialogHarness = () => {
            const { registerTaskListScope } = useKeybindings();
            useEffect(() => {
                registerTaskListScope({
                    kind: 'taskList',
                    selectNext,
                    selectPrev: vi.fn(),
                    selectFirst: vi.fn(),
                    selectLast: vi.fn(),
                    editSelected,
                    openSelected,
                    toggleDoneSelected,
                    deleteSelected: vi.fn(),
                });
                return () => registerTaskListScope(null);
            }, [registerTaskListScope]);

            return <div role="dialog" aria-modal="true" />;
        };

        render(
            <LanguageProvider>
                <KeybindingProvider currentView="inbox" onNavigate={vi.fn()}>
                    <DialogHarness />
                </KeybindingProvider>
            </LanguageProvider>
        );


        (document.activeElement as HTMLElement | null)?.blur?.();
        fireEvent.keyDown(window, { key: 'ArrowDown' });
        fireEvent.keyDown(window, { key: 'Enter' });
        fireEvent.keyDown(window, { key: 'e' });
        fireEvent.keyDown(window, { key: 'x' });

        expect(selectNext).not.toHaveBeenCalled();
        expect(openSelected).not.toHaveBeenCalled();
        expect(editSelected).not.toHaveBeenCalled();
        expect(toggleDoneSelected).not.toHaveBeenCalled();
    });

    it('opens the selected task with Enter when nothing interactive is focused', () => {
        const openSelected = vi.fn();

        render(
            <LanguageProvider>
                <KeybindingProvider currentView="inbox" onNavigate={vi.fn()}>
                    <DummyList openSelected={openSelected} />
                </KeybindingProvider>
            </LanguageProvider>
        );

        (document.activeElement as HTMLElement | null)?.blur?.();
        fireEvent.keyDown(window, { key: 'Enter' });

        expect(openSelected).toHaveBeenCalledTimes(1);
    });

    it('leaves Enter alone while a button has focus', () => {
        const openSelected = vi.fn();

        render(
            <LanguageProvider>
                <KeybindingProvider currentView="inbox" onNavigate={vi.fn()}>
                    <DummyList openSelected={openSelected} />
                    <button type="button">Focused control</button>
                </KeybindingProvider>
            </LanguageProvider>
        );

        (document.querySelector('button') as HTMLButtonElement).focus();
        fireEvent.keyDown(window, { key: 'Enter' });

        expect(openSelected).not.toHaveBeenCalled();
    });

    it('focuses the title toggle, not the done button, when navigation reveals a row', () => {
        render(
            <LanguageProvider>
                <KeybindingProvider currentView="projects" onNavigate={vi.fn()}>
                    <ScopedTaskList tasks={[scopedTask('1')]} />
                </KeybindingProvider>
            </LanguageProvider>
        );

        fireEvent.keyDown(window, { key: 'j' });

        expect(document.activeElement).toBe(document.querySelector('[data-task-view-toggle]'));
    });

    it('navigates and edits through a view-registered task scope', () => {
        const onEdit = vi.fn();

        render(
            <LanguageProvider>
                <KeybindingProvider currentView="projects" onNavigate={vi.fn()}>
                    <ScopedTaskList tasks={[scopedTask('1'), scopedTask('2')]} onEdit={onEdit} />
                </KeybindingProvider>
            </LanguageProvider>
        );

        fireEvent.keyDown(window, { key: 'j' });
        fireEvent.keyDown(window, { key: 'e' });
        expect(onEdit).toHaveBeenLastCalledWith('2');

        fireEvent.keyDown(window, { key: 'g' });
        fireEvent.keyDown(window, { key: 'g' });
        fireEvent.keyDown(window, { key: 'e' });
        expect(onEdit).toHaveBeenLastCalledWith('1');
    });

    it.each(['ArrowRight', 'l'])('enters the selected project after gp with %s', (entryKey) => {
        const onNavigate = vi.fn();
        const projectSpies = createProjectScopeSpies();
        const taskSpies = createTaskActionSpies();
        render(
            <LanguageProvider>
                <KeybindingProvider currentView="projects" onNavigate={onNavigate}>
                    <ProjectAndTaskScopes projectSpies={projectSpies} taskSpies={taskSpies} />
                </KeybindingProvider>
            </LanguageProvider>
        );

        fireEvent.keyDown(window, { key: 'g' });
        fireEvent.keyDown(window, { key: 'p' });
        expect(onNavigate).toHaveBeenCalledWith('projects');

        (document.querySelector('[data-sidebar-item]') as HTMLElement).focus();
        fireEvent.keyDown(window, { key: entryKey });

        expect(document.activeElement).toBe(document.querySelector('[data-project-id="project-1"]'));
    });

    it('routes arrows, j/k, gg, and G to projects inside the shared sidebar, then Right enters its task workspace', () => {
        const projectSpies = createProjectScopeSpies();
        const taskSpies = createTaskActionSpies();
        render(
            <LanguageProvider>
                <KeybindingProvider currentView="projects" onNavigate={vi.fn()}>
                    <ProjectAndTaskScopes projectSpies={projectSpies} taskSpies={taskSpies} />
                </KeybindingProvider>
            </LanguageProvider>
        );

        const projectRow = document.querySelector('[data-project-id="project-1"]') as HTMLElement;
        projectRow.focus();
        fireEvent.keyDown(window, { key: 'ArrowDown' });
        fireEvent.keyDown(window, { key: 'j' });
        fireEvent.keyDown(window, { key: 'ArrowUp' });
        fireEvent.keyDown(window, { key: 'k' });
        fireEvent.keyDown(window, { key: 'g' });
        fireEvent.keyDown(window, { key: 'g' });
        fireEvent.keyDown(window, { key: 'G', shiftKey: true });

        expect(projectSpies.selectNext).toHaveBeenCalledTimes(2);
        expect(projectSpies.selectPrev).toHaveBeenCalledTimes(2);
        expect(projectSpies.selectFirst).toHaveBeenCalledTimes(1);
        expect(projectSpies.selectLast).toHaveBeenCalledTimes(1);

        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(document.activeElement).toBe(document.querySelector('[data-task-view-toggle]'));

        const workspace = document.querySelector('[data-project-workspace]') as HTMLElement;
        workspace.focus();
        fireEvent.keyDown(window, { key: 'l' });
        expect(document.activeElement).toBe(document.querySelector('[data-task-view-toggle]'));
    });

    it('does not leak Vim task mutations through a focused project row', () => {
        const projectSpies = createProjectScopeSpies();
        const taskSpies = createTaskActionSpies();
        render(
            <LanguageProvider>
                <KeybindingProvider currentView="projects" onNavigate={vi.fn()}>
                    <ProjectAndTaskScopes projectSpies={projectSpies} taskSpies={taskSpies} />
                </KeybindingProvider>
            </LanguageProvider>
        );

        (document.querySelector('[data-project-id="project-1"]') as HTMLElement).focus();
        ['e', 'x', '.', 'd', 'd', 's', 'n'].forEach((key) => fireEvent.keyDown(window, { key }));

        expect(taskSpies.editSelected).not.toHaveBeenCalled();
        expect(taskSpies.openQuickActions).not.toHaveBeenCalled();
        expect(taskSpies.toggleDoneSelected).not.toHaveBeenCalled();
        expect(taskSpies.deleteSelected).not.toHaveBeenCalled();
        expect(taskSpies.setStatusSelected).not.toHaveBeenCalled();
    });

    it('leaves project drag-handle keys to the nested control', () => {
        const projectSpies = createProjectScopeSpies();
        const taskSpies = createTaskActionSpies();
        render(
            <LanguageProvider>
                <KeybindingProvider currentView="projects" onNavigate={vi.fn()}>
                    <ProjectAndTaskScopes projectSpies={projectSpies} taskSpies={taskSpies} />
                </KeybindingProvider>
            </LanguageProvider>
        );

        const controls = document.querySelectorAll<HTMLElement>('[data-project-selection-ignore="true"]');
        expect(controls).toHaveLength(2);
        for (const control of controls) {
            control.focus();
            ['ArrowDown', 'j', ' ', 'e'].forEach((key) => fireEvent.keyDown(control, { key }));

            expect(projectSpies.selectNext).not.toHaveBeenCalled();
            expect(taskSpies.editSelected).not.toHaveBeenCalled();
            expect(document.activeElement).toBe(control);
        }
    });

    it('ArrowRight focuses the selected task title, not the list container (#890)', () => {
        render(
            <LanguageProvider>
                <KeybindingProvider currentView="inbox" onNavigate={vi.fn()}>
                    <ListWithFocusSelected />
                </KeybindingProvider>
            </LanguageProvider>
        );

        fireEvent.keyDown(window, { key: 'ArrowRight' });

        const toggles = document.querySelectorAll('[data-task-view-toggle]');
        expect(document.activeElement).toBe(toggles[0]);
        expect(document.activeElement).not.toBe(document.querySelector('[data-main-content]'));
    });

    it('leaves Left and Right to a focused Markdown table so it scrolls sideways (#1680)', () => {
        render(
            <LanguageProvider>
                <KeybindingProvider currentView="inbox" onNavigate={vi.fn()}>
                    <ListWithFocusSelected />
                    <div data-markdown-table tabIndex={0}><table><tbody><tr><td>wide</td></tr></tbody></table></div>
                </KeybindingProvider>
            </LanguageProvider>
        );
        const frame = document.querySelector('[data-markdown-table]') as HTMLElement;
        frame.focus();

        const results = ['ArrowRight', 'ArrowLeft'].map((key) => fireEvent.keyDown(frame, { key }));

        expect(results).toEqual([true, true]);
        expect(document.activeElement).toBe(frame);
    });

    it('registered view: ArrowRight selects the first task and the next ArrowDown moves exactly one row (#890)', () => {
        render(
            <LanguageProvider>
                <KeybindingProvider currentView="agenda" onNavigate={vi.fn()}>
                    <ScopedTaskList tasks={[scopedTask('1'), scopedTask('2')]} />
                </KeybindingProvider>
            </LanguageProvider>
        );

        const toggles = document.querySelectorAll('[data-task-view-toggle]');


        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(document.activeElement).toBe(toggles[0]);


        fireEvent.keyDown(window, { key: 'ArrowDown' });
        expect(document.activeElement).toBe(toggles[1]);
    });

    it('shows an undo toast when keyboard delete soft-deletes the selected task', async () => {
        const deleteTask = vi.fn(async () => ({ success: true }));
        const restoreTask = vi.fn(async () => ({ success: true }));
        const showToast = vi.fn();
        useUiStore.setState({ showToast });
        useTaskStore.setState((state) => ({
            ...state,
            settings: {
                ...state.settings,
                keybindingStyle: 'vim',
                undoNotificationsEnabled: true,
            },
            deleteTask,
            restoreTask,
        }));

        render(
            <LanguageProvider>
                <KeybindingProvider currentView="projects" onNavigate={vi.fn()}>
                    <ScopedTaskList tasks={[scopedTask('1'), scopedTask('2')]} />
                </KeybindingProvider>
            </LanguageProvider>
        );

        fireEvent.keyDown(window, { key: 'd' });
        fireEvent.keyDown(window, { key: 'd' });

        await waitFor(() => {
            expect(deleteTask).toHaveBeenCalledWith('1');
            expect(showToast).toHaveBeenCalledWith(
                expect.any(String),
                'info',
                5000,
                expect.objectContaining({ label: expect.any(String) })
            );
        });

        const undoAction = showToast.mock.calls[0]?.[3];
        undoAction.onClick();
        expect(restoreTask).toHaveBeenCalledWith('1');
    });

    it('undoes the last keyboard delete with Ctrl+Z even when toasts are disabled', async () => {
        const deleteTask = vi.fn(async () => ({ success: true }));
        const restoreTask = vi.fn(async () => ({ success: true }));
        const showToast = vi.fn();
        useUiStore.setState({ showToast });
        useTaskStore.setState((state) => ({
            ...state,
            settings: {
                ...state.settings,
                keybindingStyle: 'vim',
                undoNotificationsEnabled: false,
            },
            deleteTask,
            restoreTask,
        }));

        render(
            <LanguageProvider>
                <KeybindingProvider currentView="projects" onNavigate={vi.fn()}>
                    <ScopedTaskList tasks={[scopedTask('1'), scopedTask('2')]} />
                </KeybindingProvider>
            </LanguageProvider>
        );

        fireEvent.keyDown(window, { key: 'd' });
        fireEvent.keyDown(window, { key: 'd' });

        await waitFor(() => {
            expect(deleteTask).toHaveBeenCalledWith('1');
        });
        expect(showToast).not.toHaveBeenCalled();

        (document.activeElement as HTMLElement | null)?.blur?.();
        fireEvent.keyDown(window, { key: 'z', ctrlKey: true });

        expect(restoreTask).toHaveBeenCalledWith('1');
    });

    it.each(['vim', 'emacs', 'standard'] as const)('sets status with the s chord in %s style', (style) => {
        const setStatusSelected = vi.fn();
        useTaskStore.setState((state) => ({
            settings: {
                ...state.settings,
                keybindingStyle: style,
            },
        }));

        render(
            <LanguageProvider>
                <KeybindingProvider currentView="inbox" onNavigate={vi.fn()}>
                    <DummyList setStatusSelected={setStatusSelected} />
                </KeybindingProvider>
            </LanguageProvider>
        );

        (document.activeElement as HTMLElement | null)?.blur?.();
        fireEvent.keyDown(window, { key: 's' });
        fireEvent.keyDown(window, { key: 'n' });

        expect(setStatusSelected).toHaveBeenCalledTimes(1);
        expect(setStatusSelected).toHaveBeenCalledWith('next');
    });

    it.each(['vim', 'emacs', 'standard'] as const)('sends the task to Reference with s then e in %s style, without editing or completing it (#1302)', (style) => {
        const setStatusSelected = vi.fn();
        const editSelected = vi.fn();
        const toggleDoneSelected = vi.fn();
        useTaskStore.setState((state) => ({
            settings: {
                ...state.settings,
                keybindingStyle: style,
            },
        }));

        render(
            <LanguageProvider>
                <KeybindingProvider currentView="inbox" onNavigate={vi.fn()}>
                    <DummyList setStatusSelected={setStatusSelected} editSelected={editSelected} toggleDoneSelected={toggleDoneSelected} />
                </KeybindingProvider>
            </LanguageProvider>
        );

        (document.activeElement as HTMLElement | null)?.blur?.();
        fireEvent.keyDown(window, { key: 's' });
        fireEvent.keyDown(window, { key: 'e' });

        expect(setStatusSelected).toHaveBeenCalledTimes(1);
        expect(setStatusSelected).toHaveBeenCalledWith('reference');
        expect(editSelected).not.toHaveBeenCalled();
        expect(toggleDoneSelected).not.toHaveBeenCalled();
    });

    it('finishes the status chord with a as archived instead of opening quick add', () => {
        const setStatusSelected = vi.fn();
        const quickAddListener = vi.fn();
        window.addEventListener('mindwtr:quick-add', quickAddListener);

        render(
            <LanguageProvider>
                <KeybindingProvider currentView="inbox" onNavigate={vi.fn()}>
                    <DummyList setStatusSelected={setStatusSelected} />
                </KeybindingProvider>
            </LanguageProvider>
        );

        (document.activeElement as HTMLElement | null)?.blur?.();
        fireEvent.keyDown(window, { key: 's' });
        fireEvent.keyDown(window, { key: 'a' });

        expect(setStatusSelected).toHaveBeenCalledWith('archived');
        expect(quickAddListener).not.toHaveBeenCalled();
        window.removeEventListener('mindwtr:quick-add', quickAddListener);
    });

    it('does not navigate when s starts the status chord after g navigation chords', () => {
        const onNavigate = vi.fn();
        const setStatusSelected = vi.fn();

        render(
            <LanguageProvider>
                <KeybindingProvider currentView="inbox" onNavigate={onNavigate}>
                    <DummyList setStatusSelected={setStatusSelected} />
                </KeybindingProvider>
            </LanguageProvider>
        );

        (document.activeElement as HTMLElement | null)?.blur?.();
        fireEvent.keyDown(window, { key: 'g' });
        fireEvent.keyDown(window, { key: 's' });

        expect(onNavigate).toHaveBeenCalledWith('someday');
        expect(setStatusSelected).not.toHaveBeenCalled();
    });

    it('focuses the add-task input with Insert', () => {
        const focusAddInput = vi.fn(() => true);
        const quickAddListener = vi.fn();
        window.addEventListener('mindwtr:quick-add', quickAddListener);

        render(
            <LanguageProvider>
                <KeybindingProvider currentView="inbox" onNavigate={vi.fn()}>
                    <DummyList focusAddInput={focusAddInput} />
                </KeybindingProvider>
            </LanguageProvider>
        );

        (document.activeElement as HTMLElement | null)?.blur?.();
        fireEvent.keyDown(window, { key: 'Insert' });

        expect(focusAddInput).toHaveBeenCalledTimes(1);
        expect(quickAddListener).not.toHaveBeenCalled();
        window.removeEventListener('mindwtr:quick-add', quickAddListener);
    });

    it('falls back to quick add on Insert when the registered list has no add input', () => {
        const focusAddInput = vi.fn(() => false);
        const quickAddListener = vi.fn();
        window.addEventListener('mindwtr:quick-add', quickAddListener);

        render(
            <LanguageProvider>
                <KeybindingProvider currentView="someday" onNavigate={vi.fn()}>
                    <DummyList focusAddInput={focusAddInput} />
                </KeybindingProvider>
            </LanguageProvider>
        );

        (document.activeElement as HTMLElement | null)?.blur?.();
        fireEvent.keyDown(window, { key: 'Insert' });

        expect(focusAddInput).toHaveBeenCalledTimes(1);
        expect(quickAddListener).toHaveBeenCalledTimes(1);
        window.removeEventListener('mindwtr:quick-add', quickAddListener);
    });

    it('falls back to quick add on Insert when the scope has no add input', () => {
        const quickAddListener = vi.fn();
        window.addEventListener('mindwtr:quick-add', quickAddListener);

        render(
            <LanguageProvider>
                <KeybindingProvider currentView="projects" onNavigate={vi.fn()}>
                    <div data-main-content tabIndex={-1} />
                </KeybindingProvider>
            </LanguageProvider>
        );

        (document.activeElement as HTMLElement | null)?.blur?.();
        fireEvent.keyDown(window, { key: 'Insert' });

        expect(quickAddListener).toHaveBeenCalledTimes(1);
        window.removeEventListener('mindwtr:quick-add', quickAddListener);
    });

    it('moves the selected task with the status chord and offers undo', async () => {
        const showToast = vi.fn();
        const tasks = [{ ...scopedTask('1'), boardOrder: 2 }, scopedTask('2')];
        useUiStore.setState({ showToast });
        useTaskStore.setState((state) => ({
            ...state,
            settings: {
                ...state.settings,
                keybindingStyle: 'vim',
                undoNotificationsEnabled: true,
            },
            moveTask: realTaskStore.moveTask,
            updateTask: realTaskStore.updateTask,
            _allTasks: tasks,
        }));

        render(
            <LanguageProvider>
                <KeybindingProvider currentView="projects" onNavigate={vi.fn()}>
                    <ScopedTaskList tasks={tasks} />
                </KeybindingProvider>
            </LanguageProvider>
        );

        fireEvent.keyDown(window, { key: 's' });
        fireEvent.keyDown(window, { key: 's' });

        await waitFor(() => {
            expect(useTaskStore.getState()._tasksById.get('1')?.status).toBe('someday');
            expect(showToast).toHaveBeenCalledWith(
                expect.any(String),
                'info',
                5000,
                expect.objectContaining({ label: expect.any(String) })
            );
        });

        const undoAction = showToast.mock.calls[0]?.[3];
        undoAction.onClick();
        await waitFor(() => expect(useTaskStore.getState()._tasksById.get('1')).toMatchObject({ status: 'next', boardOrder: 2 }));
    });
});

describe('KeybindingProvider (standard)', () => {
    const StandardScopeList = ({
        toggleDoneSelected,
        toggleSelectSelected,
        toggleFocusSelected,
        renameSelected,
        deleteSelected,
        openSelected,
        editSelected,
    }: {
        toggleDoneSelected: () => void;
        toggleSelectSelected: () => void;
        toggleFocusSelected?: () => void;
        renameSelected?: () => void;
        deleteSelected: () => void;
        openSelected: () => void;
        editSelected: () => void;
    }) => {
        const { registerTaskListScope } = useKeybindings();
        useEffect(() => {
            registerTaskListScope({
                kind: 'taskList',
                selectNext: vi.fn(),
                selectPrev: vi.fn(),
                selectFirst: vi.fn(),
                selectLast: vi.fn(),
                editSelected,
                openSelected,
                toggleDoneSelected,
                toggleSelectSelected,
                toggleFocusSelected,
                renameSelected,
                deleteSelected,
            });
            return () => registerTaskListScope(null);
        }, [deleteSelected, editSelected, openSelected, registerTaskListScope, renameSelected, toggleDoneSelected, toggleFocusSelected, toggleSelectSelected]);
        return (
            <div data-task-id="1">
                <button type="button" data-task-view-toggle>Task 1</button>
                <button type="button" data-other-task-control>Other task control</button>
            </div>
        );
    };

    beforeEach(() => {
        useUiStore.setState({ editingTaskId: null });
        useTaskStore.setState((state) => ({
            settings: {
                ...state.settings,
                keybindingStyle: 'standard',
            },
        }));
    });

    it('maps e/x/S/F2/#/Enter/Shift+Enter to done/select/focus/rename/delete/open/edit', () => {
        const toggleDoneSelected = vi.fn();
        const toggleSelectSelected = vi.fn();
        const toggleFocusSelected = vi.fn();
        const renameSelected = vi.fn();
        const deleteSelected = vi.fn();
        const openSelected = vi.fn();
        const editSelected = vi.fn();

        render(
            <LanguageProvider>
                <KeybindingProvider currentView="inbox" onNavigate={vi.fn()}>
                    <StandardScopeList
                        toggleDoneSelected={toggleDoneSelected}
                        toggleSelectSelected={toggleSelectSelected}
                        toggleFocusSelected={toggleFocusSelected}
                        renameSelected={renameSelected}
                        deleteSelected={deleteSelected}
                        openSelected={openSelected}
                        editSelected={editSelected}
                    />
                </KeybindingProvider>
            </LanguageProvider>
        );

        (document.activeElement as HTMLElement | null)?.blur?.();
        fireEvent.keyDown(window, { key: 'e' });
        fireEvent.keyDown(window, { key: 'x' });
        fireEvent.keyDown(window, { key: 'S', code: 'KeyS', shiftKey: true });
        fireEvent.keyDown(window, { key: 'F2', code: 'F2' });
        fireEvent.keyDown(window, { key: '#', shiftKey: true });
        fireEvent.keyDown(window, { key: 'Enter' });
        fireEvent.keyDown(window, { key: 'Enter', shiftKey: true });

        expect(toggleDoneSelected).toHaveBeenCalledTimes(1);
        expect(toggleSelectSelected).toHaveBeenCalledTimes(1);
        expect(toggleFocusSelected).toHaveBeenCalledTimes(1);
        expect(renameSelected).toHaveBeenCalledTimes(1);
        expect(deleteSelected).toHaveBeenCalledTimes(1);
        expect(openSelected).toHaveBeenCalledTimes(1);
        expect(editSelected).toHaveBeenCalledTimes(1);
    });

    it('edits with Shift+Enter while the selected task title has focus', () => {
        const openSelected = vi.fn();
        const editSelected = vi.fn();

        render(
            <LanguageProvider>
                <KeybindingProvider currentView="inbox" onNavigate={vi.fn()}>
                    <StandardScopeList
                        toggleDoneSelected={vi.fn()}
                        toggleSelectSelected={vi.fn()}
                        deleteSelected={vi.fn()}
                        openSelected={openSelected}
                        editSelected={editSelected}
                    />
                </KeybindingProvider>
            </LanguageProvider>
        );

        const title = document.querySelector('[data-task-view-toggle]') as HTMLButtonElement;
        title.focus();
        fireEvent.keyDown(title, { key: 'Enter', shiftKey: true });

        expect(editSelected).toHaveBeenCalledTimes(1);
        expect(openSelected).not.toHaveBeenCalled();
    });

    it('edits with Shift+Enter while another control in the selected task has focus', () => {
        const openSelected = vi.fn();
        const editSelected = vi.fn();

        render(
            <LanguageProvider>
                <KeybindingProvider currentView="inbox" onNavigate={vi.fn()}>
                    <StandardScopeList
                        toggleDoneSelected={vi.fn()}
                        toggleSelectSelected={vi.fn()}
                        deleteSelected={vi.fn()}
                        openSelected={openSelected}
                        editSelected={editSelected}
                    />
                </KeybindingProvider>
            </LanguageProvider>
        );

        const control = document.querySelector('[data-other-task-control]') as HTMLButtonElement;
        control.focus();
        const propagated = fireEvent.keyDown(control, { key: 'Enter', shiftKey: true });

        expect(propagated).toBe(false);
        expect(editSelected).toHaveBeenCalledTimes(1);
        expect(openSelected).not.toHaveBeenCalled();
    });

    describe.each(['standard', 'vim', 'emacs'] as const)('Ctrl+Enter with %s keys', (style) => {
        const renderList = () => {
            useTaskStore.setState((state) => ({ settings: { ...state.settings, keybindingStyle: style } }));
            const openSelected = vi.fn();
            const editSelected = vi.fn();
            render(
                <LanguageProvider>
                    <KeybindingProvider currentView="inbox" onNavigate={vi.fn()}>
                        <StandardScopeList
                            toggleDoneSelected={vi.fn()}
                            toggleSelectSelected={vi.fn()}
                            deleteSelected={vi.fn()}
                            openSelected={openSelected}
                            editSelected={editSelected}
                        />
                        <input data-testid="add-field" />
                        <button data-testid="outside-control" type="button">Outside</button>
                    </KeybindingProvider>
                </LanguageProvider>
            );
            (document.activeElement as HTMLElement | null)?.blur?.();
            return { openSelected, editSelected };
        };

        it('opens the selected task for editing, also while a control of its row has focus', () => {
            const { openSelected, editSelected } = renderList();
            fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true });
            expect(editSelected).toHaveBeenCalledTimes(1);

            const control = document.querySelector('[data-other-task-control]') as HTMLButtonElement;
            control.focus();
            expect(fireEvent.keyDown(control, { key: 'Enter', ctrlKey: true })).toBe(false);
            expect(editSelected).toHaveBeenCalledTimes(2);
            expect(openSelected).not.toHaveBeenCalled();
        });

        it('does nothing for a held key, in a text field, on another control, in a dialog or when a surface already used it', () => {
            const { editSelected } = renderList();
            fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true, repeat: true });

            screen.getByTestId('add-field').focus();
            fireEvent.keyDown(screen.getByTestId('add-field'), { key: 'Enter', ctrlKey: true });

            screen.getByTestId('outside-control').focus();
            fireEvent.keyDown(screen.getByTestId('outside-control'), { key: 'Enter', ctrlKey: true });
            screen.getByTestId('outside-control').blur();

            const useKey = (event: KeyboardEvent) => event.preventDefault();
            document.addEventListener('keydown', useKey);
            fireEvent.keyDown(document.body, { key: 'Enter', ctrlKey: true });
            document.removeEventListener('keydown', useKey);

            const dialog = document.createElement('div');
            dialog.setAttribute('role', 'dialog');
            dialog.setAttribute('aria-modal', 'true');
            document.body.append(dialog);
            fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true });
            dialog.remove();

            expect(editSelected).not.toHaveBeenCalled();
        });
    });

    it('uses x to multi-select the task the focus sits in', async () => {
        const toggleSelect = vi.fn();
        const { container } = render(
            <LanguageProvider>
                <KeybindingProvider currentView="projects" onNavigate={vi.fn()}>
                    <ScopedTaskList
                        tasks={[scopedTask('1'), scopedTask('2')]}
                        toggleSelect={toggleSelect}
                    />
                </KeybindingProvider>
            </LanguageProvider>
        );

        const firstControl = container.querySelector('[data-task-id="1"] [data-other-task-control]') as HTMLButtonElement;
        firstControl.focus();
        fireEvent.keyDown(firstControl, { key: 'x' });
        await waitFor(() => expect(toggleSelect).toHaveBeenCalledWith(expect.objectContaining({ id: '1' })));

        const secondControl = container.querySelector('[data-task-id="2"] [data-other-task-control]') as HTMLButtonElement;
        secondControl.focus();
        fireEvent.keyDown(secondControl, { key: 'x' });

        await waitFor(() => expect(toggleSelect).toHaveBeenLastCalledWith(expect.objectContaining({ id: '2' })));
        expect(toggleSelect).toHaveBeenCalledTimes(2);
    });

    it('navigates views with g chords in standard style', () => {
        const onNavigate = vi.fn();

        render(
            <LanguageProvider>
                <KeybindingProvider currentView="inbox" onNavigate={onNavigate}>
                    <div data-main-content tabIndex={-1} />
                </KeybindingProvider>
            </LanguageProvider>
        );

        fireEvent.keyDown(window, { key: 'g' });
        fireEvent.keyDown(window, { key: 'n' });

        expect(onNavigate).toHaveBeenCalledWith('next');
    });

    describe.each(['vim', 'standard', 'emacs'] as const)('Today\'s Focus key in %s mode', (style) => {
        const renderScopes = (currentView: string) => {
            const taskSpies = createTaskActionSpies();
            useTaskStore.setState((state) => ({ ...state, settings: { ...state.settings, keybindingStyle: style } }));
            render(
                <LanguageProvider>
                    <KeybindingProvider currentView={currentView} onNavigate={vi.fn()}>
                        <ProjectAndTaskScopes projectSpies={createProjectScopeSpies()} taskSpies={taskSpies} />
                        <input aria-label="notes" />
                    </KeybindingProvider>
                </LanguageProvider>
            );
            (document.activeElement as HTMLElement | null)?.blur?.();
            return taskSpies;
        };

        it('toggles the selected task with S', () => {
            const taskSpies = renderScopes('inbox');

            fireEvent.keyDown(window, { key: 'S', code: 'KeyS', shiftKey: true });

            expect(taskSpies.toggleFocusSelected).toHaveBeenCalledTimes(1);
            expect(taskSpies.setStatusSelected).not.toHaveBeenCalled();
        });

        it('keeps S for typing and for a started key sequence', () => {
            const taskSpies = renderScopes('inbox');

            fireEvent.keyDown(document.querySelector('input[aria-label="notes"]') as HTMLElement, { key: 'S', code: 'KeyS', shiftKey: true });
            fireEvent.keyDown(window, { key: 's', code: 'KeyS' });
            fireEvent.keyDown(window, { key: 'S', code: 'KeyS', shiftKey: true });
            fireEvent.keyDown(window, { key: 's', code: 'KeyS' });
            fireEvent.keyDown(window, { key: 'n', code: 'KeyN' });

            expect(taskSpies.toggleFocusSelected).not.toHaveBeenCalled();
            expect(taskSpies.setStatusSelected).toHaveBeenCalledTimes(1);
            expect(taskSpies.setStatusSelected).toHaveBeenCalledWith('next');
        });

        it('works again after an abandoned key sequence', () => {
            const taskSpies = renderScopes('inbox');
            const now = vi.spyOn(Date, 'now').mockReturnValue(1_000);

            fireEvent.keyDown(window, { key: 'g', code: 'KeyG' });
            now.mockReturnValue(1_701);
            fireEvent.keyDown(window, { key: 'S', code: 'KeyS', shiftKey: true });
            now.mockRestore();

            expect(taskSpies.toggleFocusSelected).toHaveBeenCalledTimes(1);
        });

        it('leaves the task alone while a project is focused', () => {
            const taskSpies = renderScopes('projects');

            (document.querySelector('[data-project-id="project-1"]') as HTMLElement).focus();
            fireEvent.keyDown(window, { key: 'S', code: 'KeyS', shiftKey: true });

            expect(taskSpies.toggleFocusSelected).not.toHaveBeenCalled();
        });
    });

    it('moves a focused project with standard keys without invoking task actions', () => {
        const projectSpies = createProjectScopeSpies();
        const taskSpies = createTaskActionSpies();
        render(
            <LanguageProvider>
                <KeybindingProvider currentView="projects" onNavigate={vi.fn()}>
                    <ProjectAndTaskScopes projectSpies={projectSpies} taskSpies={taskSpies} />
                </KeybindingProvider>
            </LanguageProvider>
        );

        (document.querySelector('[data-project-id="project-1"]') as HTMLElement).focus();
        fireEvent.keyDown(window, { key: 'ArrowDown' });
        fireEvent.keyDown(window, { key: 'j' });
        fireEvent.keyDown(window, { key: 'ArrowUp' });
        fireEvent.keyDown(window, { key: 'k' });
        fireEvent.keyDown(window, { key: 'e' });
        fireEvent.keyDown(window, { key: 'x' });
        fireEvent.keyDown(window, { key: 'S', shiftKey: true });
        fireEvent.keyDown(window, { key: 'F2' });
        fireEvent.keyDown(window, { key: '#', shiftKey: true });
        fireEvent.keyDown(window, { key: '.' });
        fireEvent.keyDown(window, { key: 'Enter', shiftKey: true });

        expect(projectSpies.selectNext).toHaveBeenCalledTimes(2);
        expect(projectSpies.selectPrev).toHaveBeenCalledTimes(2);
        expect(taskSpies.toggleDoneSelected).not.toHaveBeenCalled();
        expect(taskSpies.toggleSelectSelected).not.toHaveBeenCalled();
        expect(taskSpies.toggleFocusSelected).not.toHaveBeenCalled();
        expect(taskSpies.renameSelected).not.toHaveBeenCalled();
        expect(taskSpies.deleteSelected).not.toHaveBeenCalled();
        expect(taskSpies.openQuickActions).not.toHaveBeenCalled();
        expect(taskSpies.editSelected).not.toHaveBeenCalled();
    });

    it('undoes the last complete/delete with plain z', async () => {
        const deleteTask = vi.fn(async () => ({ success: true }));
        const restoreTask = vi.fn(async () => ({ success: true }));
        useUiStore.setState({ showToast: vi.fn() });
        useTaskStore.setState((state) => ({
            ...state,
            settings: {
                ...state.settings,
                keybindingStyle: 'standard',
                undoNotificationsEnabled: false,
            },
            deleteTask,
            restoreTask,
        }));

        render(
            <LanguageProvider>
                <KeybindingProvider currentView="projects" onNavigate={vi.fn()}>
                    <ScopedTaskList tasks={[scopedTask('1'), scopedTask('2')]} />
                </KeybindingProvider>
            </LanguageProvider>
        );

        fireEvent.keyDown(window, { key: '#', shiftKey: true });

        await waitFor(() => {
            expect(deleteTask).toHaveBeenCalledWith('1');
        });

        (document.activeElement as HTMLElement | null)?.blur?.();
        fireEvent.keyDown(window, { key: 'z' });

        expect(restoreTask).toHaveBeenCalledWith('1');
    });
});

describe('KeybindingProvider redo', () => {
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
    const armRedo = async () => {
        const redo = vi.fn(async () => ({ success: true }));
        registerUndoableAction(async () => ({ success: true }), { taskIds: [], redo });
        takeUndoableAction()?.();
        await settle();
        return redo;
    };
    const renderStyle = (style: 'vim' | 'emacs' | 'standard') => {
        useTaskStore.setState((state) => ({ settings: { ...state.settings, keybindingStyle: style } }));
        return render(
            <LanguageProvider>
                <KeybindingProvider currentView="inbox" onNavigate={vi.fn()}>
                    <DummyList />
                    <input aria-label="Field" />
                </KeybindingProvider>
            </LanguageProvider>
        );
    };

    beforeEach(() => clearUndoableAction());

    it.each([
        ['vim', { ctrlKey: true }],
        ['emacs', { ctrlKey: true }],
        ['standard', { ctrlKey: true }],
        ['standard', { metaKey: true }],
    ] as const)('redoes with Shift+Z and the primary modifier in %s style', async (style, modifier) => {
        renderStyle(style);
        const redo = await armRedo();

        const handled = !fireEvent.keyDown(window, { key: 'Z', code: 'KeyZ', shiftKey: true, ...modifier });
        await settle();

        expect(handled).toBe(true);
        expect(redo).toHaveBeenCalledTimes(1);
    });

    it('leaves Ctrl+Shift+Z to a text field', async () => {
        const { getByLabelText } = renderStyle('standard');
        const redo = await armRedo();
        const field = getByLabelText('Field');
        field.focus();

        fireEvent.keyDown(field, { key: 'Z', code: 'KeyZ', shiftKey: true, ctrlKey: true });
        await settle();

        expect(redo).not.toHaveBeenCalled();
    });

    it('undoes with u in Vim style only', () => {
        renderStyle('vim');
        const undo = vi.fn();
        registerUndoableAction(undo);

        fireEvent.keyDown(window, { key: 'u' });

        expect(undo).toHaveBeenCalledTimes(1);
    });

    it('does not undo with u in Standard style', () => {
        renderStyle('standard');
        const undo = vi.fn();
        registerUndoableAction(undo);

        fireEvent.keyDown(window, { key: 'u' });

        expect(undo).not.toHaveBeenCalled();
    });

    it('redoes with Ctrl+R in Vim style and never lets it reload the window', async () => {
        renderStyle('vim');
        expect(fireEvent.keyDown(window, { key: 'r', code: 'KeyR', ctrlKey: true })).toBe(false);
        const redo = await armRedo();

        expect(fireEvent.keyDown(window, { key: 'r', code: 'KeyR', ctrlKey: true })).toBe(false);
        await settle();

        expect(redo).toHaveBeenCalledTimes(1);
    });

    it('keeps Vim Ctrl+R from reloading inside a text field without redoing there', async () => {
        const { getByLabelText } = renderStyle('vim');
        const redo = await armRedo();
        const field = getByLabelText('Field');
        field.focus();

        expect(fireEvent.keyDown(field, { key: 'r', code: 'KeyR', ctrlKey: true })).toBe(false);
        await settle();

        expect(redo).not.toHaveBeenCalled();
    });

    it('leaves Ctrl+R alone in Standard style', () => {
        renderStyle('standard');

        expect(fireEvent.keyDown(window, { key: 'r', code: 'KeyR', ctrlKey: true })).toBe(true);
    });
});

describe('KeybindingProvider keyboard multi-select', () => {
    type SelectionSpies = {
        selectNext: Mock<() => void>;
        selectPrev: Mock<() => void>;
        selectFirst: Mock<() => void>;
        selectLast: Mock<() => void>;
        extendSelection: Mock<(target: SelectionTarget) => void>;
        startRangeSelection: Mock<() => void>;
        selectAll: Mock<() => boolean>;
        clearSelection: Mock<() => boolean>;
    };
    let hasSelection = false;
    const spies = (): SelectionSpies => ({
        selectNext: vi.fn(),
        selectPrev: vi.fn(),
        selectFirst: vi.fn(),
        selectLast: vi.fn(),
        extendSelection: vi.fn((_target: SelectionTarget) => { hasSelection = true; }),
        startRangeSelection: vi.fn(() => { hasSelection = true; }),
        selectAll: vi.fn(() => { hasSelection = true; return true; }),
        clearSelection: vi.fn(() => { const had = hasSelection; hasSelection = false; return had; }),
    });
    const SelectionList = ({ scope }: { scope: SelectionSpies }) => {
        const { registerTaskListScope } = useKeybindings();
        useEffect(() => {
            registerTaskListScope({
                kind: 'taskList',
                ...scope,
                hasSelection: () => hasSelection,
                editSelected: vi.fn(),
                toggleDoneSelected: vi.fn(),
                deleteSelected: vi.fn(),
            });
            return () => registerTaskListScope(null);
        }, [registerTaskListScope, scope]);
        return <input aria-label="Field" />;
    };
    const renderStyle = (style: 'vim' | 'emacs' | 'standard', scope: SelectionSpies) => {
        useTaskStore.setState((state) => ({ settings: { ...state.settings, keybindingStyle: style } }));
        return render(
            <LanguageProvider>
                <KeybindingProvider currentView="inbox" onNavigate={vi.fn()}>
                    <SelectionList scope={scope} />
                </KeybindingProvider>
            </LanguageProvider>
        );
    };

    beforeEach(() => { hasSelection = false; });

    it.each(['vim', 'emacs', 'standard'] as const)('extends the selection with Shift+Up and Shift+Down in %s style', (style) => {
        const scope = spies();
        renderStyle(style, scope);

        fireEvent.keyDown(window, { key: 'ArrowDown', shiftKey: true });
        fireEvent.keyDown(window, { key: 'ArrowUp', shiftKey: true });

        expect(scope.extendSelection.mock.calls).toEqual([['next'], ['prev']]);
        expect(scope.selectNext).not.toHaveBeenCalled();
    });

    it.each([
        ['vim', { ctrlKey: true }],
        ['emacs', { ctrlKey: true }],
        ['standard', { metaKey: true }],
    ] as const)('selects all tasks with the primary modifier and A in %s style', (style, modifier) => {
        const scope = spies();
        renderStyle(style, scope);

        expect(fireEvent.keyDown(window, { key: 'a', code: 'KeyA', ...modifier })).toBe(false);

        expect(scope.selectAll).toHaveBeenCalledTimes(1);
    });

    it('leaves Ctrl+A, Shift+Down and V to a text field', () => {
        const scope = spies();
        const { getByLabelText } = renderStyle('vim', scope);
        const field = getByLabelText('Field');
        field.focus();

        fireEvent.keyDown(field, { key: 'a', code: 'KeyA', ctrlKey: true });
        fireEvent.keyDown(field, { key: 'ArrowDown', shiftKey: true });
        fireEvent.keyDown(field, { key: 'V', shiftKey: true });

        expect(scope.selectAll).not.toHaveBeenCalled();
        expect(scope.extendSelection).not.toHaveBeenCalled();
        expect(scope.startRangeSelection).not.toHaveBeenCalled();
    });

    it('runs a Vim line-wise visual selection with V, j, k, gg, G and Esc', () => {
        const scope = spies();
        renderStyle('vim', scope);

        fireEvent.keyDown(window, { key: 'V', shiftKey: true });
        fireEvent.keyDown(window, { key: 'j' });
        fireEvent.keyDown(window, { key: 'k' });
        fireEvent.keyDown(window, { key: 'G', shiftKey: true });
        fireEvent.keyDown(window, { key: 'g' });
        fireEvent.keyDown(window, { key: 'g' });

        expect(scope.startRangeSelection).toHaveBeenCalledTimes(1);
        expect(scope.extendSelection.mock.calls).toEqual([['next'], ['prev'], ['last'], ['first']]);
        expect(scope.selectNext).not.toHaveBeenCalled();

        fireEvent.keyDown(window, { key: 'Escape' });
        fireEvent.keyDown(window, { key: 'j' });

        expect(scope.clearSelection).toHaveBeenCalledTimes(1);
        expect(scope.selectNext).toHaveBeenCalledTimes(1);
    });

    it('ends Vim visual mode when the selection is gone', () => {
        const scope = spies();
        renderStyle('vim', scope);

        fireEvent.keyDown(window, { key: 'V', shiftKey: true });
        hasSelection = false;
        fireEvent.keyDown(window, { key: 'j' });

        expect(scope.selectNext).toHaveBeenCalledTimes(1);
        expect(scope.extendSelection).not.toHaveBeenCalled();
    });

    it('keeps Shift+J free for moving tasks', () => {
        const scope = spies();
        renderStyle('vim', scope);

        fireEvent.keyDown(window, { key: 'V', shiftKey: true });
        fireEvent.keyDown(window, { key: 'J', shiftKey: true });

        expect(scope.extendSelection).not.toHaveBeenCalled();
        expect(scope.selectNext).not.toHaveBeenCalled();
    });

    it('Esc in the list clears the selection before it closes the editor pane', () => {
        const cancel = vi.fn();
        window.addEventListener('mindwtr:cancel-task-edit', cancel);
        useUiStore.setState({ editingTaskId: 'pane-task', editorPane: { taskId: 'pane-task', inboxSession: false } });
        const paneEditor = {};
        tryClaimTaskEditSession('pane-task', paneEditor);
        const scope = spies();
        renderStyle('standard', scope);
        const paneField = document.createElement('input');
        const paneElement = document.createElement('aside');
        paneElement.setAttribute('data-task-editor-pane', '');
        paneElement.appendChild(paneField);
        document.body.appendChild(paneElement);

        fireEvent.keyDown(window, { key: 'ArrowDown', shiftKey: true });
        fireEvent.keyDown(window, { key: 'Escape' });
        expect(scope.clearSelection).toHaveBeenCalledTimes(1);
        expect(cancel).not.toHaveBeenCalled();

        fireEvent.keyDown(window, { key: 'Escape' });
        expect(cancel).toHaveBeenCalledTimes(1);

        hasSelection = true;
        fireEvent.keyDown(paneField, { key: 'Escape' });
        expect(cancel).toHaveBeenCalledTimes(2);
        expect(hasSelection).toBe(true);

        paneElement.remove();
        window.removeEventListener('mindwtr:cancel-task-edit', cancel);
        releaseTaskEditSession('pane-task', paneEditor);
        useUiStore.setState({ editingTaskId: null, editorPane: null });
    });

    it.each(['emacs', 'standard'] as const)('clears the selection with Esc in %s style', (style) => {
        const scope = spies();
        renderStyle(style, scope);

        fireEvent.keyDown(window, { key: 'ArrowDown', shiftKey: true });
        expect(fireEvent.keyDown(window, { key: 'Escape' })).toBe(false);

        expect(scope.clearSelection).toHaveBeenCalledTimes(1);
    });
});
