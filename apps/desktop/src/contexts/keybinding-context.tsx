import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { isSandboxMode, resolveFeatureFlags, shallow, useTaskStore } from '@mindwtr/core';
import { useLanguage } from './language-context';
import { KeybindingHelpModal } from '../components/KeybindingHelpModal';
import { isFlatpakRuntime, isLinuxRuntime, isTauriRuntime } from '../lib/runtime';
import { reportError } from '../lib/report-error';
import { isImeComposing } from '../lib/ime';
import { nextDensityMode } from '../lib/density';
import { takeRedoableAction, takeUndoableAction } from '../lib/undo-registry';
import { logInfo, logWarn } from '../lib/app-log';
import { useUiStore } from '../store/ui-store';
import { saveStoredFullscreen } from '../lib/window-state';
import {
    applyGlobalQuickAddShortcut,
    globalQuickAddShortcutForDiagnostics,
    type GlobalQuickAddShortcutSetting,
    matchesGlobalQuickAddShortcut,
    normalizeGlobalQuickAddShortcut,
    resolveGlobalQuickAddApplyOutcome,
} from '../lib/global-quick-add-shortcut';
import { areaFilterSelectionToFilters } from '@mindwtr/core';
import type { Task, TaskStatus } from '@mindwtr/core';
import { getWorkspaceCache } from '../lib/workspace-cache';
import { foldAllSections, foldSection, focusViewFilter, type FoldAction } from '../lib/keyboard-view-commands';
import { navigateToTaskView } from '../lib/created-task-follow';
import type { NavigationDirection, NavigationInput } from '../lib/navigation-history';
import type { ReorderDirection } from '../lib/keyboard-reorder';
import { isTaskEditWithoutEditor } from '../components/Task/task-edit-session';
import { isRowTaskEditorOpen } from '../components/Task/task-editor-pane-context';

export type KeybindingStyle = 'vim' | 'emacs' | 'standard';

export const TOGGLE_PROJECTS_PANEL_EVENT = 'mindwtr:toggle-projects-panel';

export function projectsPanelShortcutLabel(): string {
    const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform);
    return `${isMac ? 'Cmd' : 'Ctrl'}+Shift+B`;
}

function isKeybindingStyle(value: unknown): value is KeybindingStyle {
    return value === 'vim' || value === 'emacs' || value === 'standard';
}

export type SelectionTarget = 'next' | 'prev' | 'first' | 'last';

export interface TaskListScope {
    kind: 'taskList';
    selectNext: () => void;
    selectPrev: () => void;
    selectFirst: () => void;
    selectLast: () => void;
    editSelected: () => void;
    openSelected?: () => void;
    openQuickActions?: () => void;
    toggleDoneSelected: () => void;
    toggleSelectSelected?: () => void;
    toggleFocusSelected?: () => void;
    renameSelected?: () => void;
    deleteSelected: () => void;
    setStatusSelected?: (status: TaskStatus) => void;
    copySelected?: (includeDescription: boolean, requireHighlight?: boolean) => boolean;
    focusAddInput?: () => boolean;
    moveSelected?: (direction: ReorderDirection) => TaskMoveOutcome;
    insertTask?: (position: TaskInsertPosition) => TaskInsertOutcome;
    extendSelection?: (target: SelectionTarget) => void;
    startRangeSelection?: () => void;
    selectAll?: () => boolean;
    clearSelection?: () => boolean;
    hasSelection?: () => boolean;


    focusSelected?: () => boolean;
    getSelectedTask?: () => Task | null;
    foldSelectedGroup?: (action: FoldAction) => boolean;
    foldAllGroups?: (action: 'open' | 'close') => boolean;
}

export interface ProjectListScope {
    kind: 'projectList';
    selectNext: () => void;
    selectPrev: () => void;
    selectFirst: () => void;
    selectLast: () => void;
    focusSelected: () => boolean;
    activateSelected?: () => void;
    moveSelected?: (direction: ReorderDirection) => void;
    ownsFocus: () => boolean;
}

export type TaskMoveOutcome = 'handled' | 'sorted';
export type TaskInsertPosition = 'below' | 'above';
export type TaskInsertOutcome = 'inserted' | 'add' | 'none';


const STATUS_CHORD_MAP: Record<string, TaskStatus> = {
    i: 'inbox',
    n: 'next',
    w: 'waiting',
    s: 'someday',
    d: 'done',
    a: 'archived',
    e: 'reference',
};

interface KeybindingContextType {
    style: KeybindingStyle;
    setStyle: (style: KeybindingStyle) => void;
    quickAddShortcut: GlobalQuickAddShortcutSetting;
    setQuickAddShortcut: (shortcut: GlobalQuickAddShortcutSetting) => void;
    registerTaskListScope: (scope: TaskListScope | null) => void;
    registerProjectListScope: (scope: ProjectListScope | null) => void;
    openHelp: () => void;
}

const KeybindingContext = createContext<KeybindingContextType | undefined>(undefined);

function isEditableTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName.toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select' || target.isContentEditable
        || target.closest('[contenteditable]:not([contenteditable="false"]), [role="textbox"]') !== null;
}


function hasModalDialogOpen(): boolean {
    return document.querySelector('[role="dialog"][aria-modal="true"]') !== null;
}


function hasOpenPopup(): boolean {
    return document.querySelector('[role="menu"], [role="listbox"]') !== null;
}


function hasInteractiveFocus(): boolean {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) return false;
    return Boolean(active.closest(
        'button, a[href], input, select, textarea, [role="button"], [role="menuitem"], [role="menuitemcheckbox"], [role="option"], [role="link"], [contenteditable="true"]'
    ));
}

function hasTaskRowFocus(): boolean {
    const active = document.activeElement;
    return active instanceof HTMLElement && active.closest('[data-task-id]') !== null;
}

function hasProjectNestedControlFocus(target: EventTarget | null): boolean {
    const candidate = target instanceof Element
        ? target
        : document.activeElement instanceof Element
            ? document.activeElement
            : null;
    return candidate?.closest('[data-project-navigation-root] [data-project-selection-ignore="true"]') !== null;
}

const SIDEBAR_FOCUS_TARGET_SELECTOR = '[data-sidebar-section-toggle], [data-sidebar-item], [data-sidebar-area]';

function isAvailableSidebarFocusTarget(item: HTMLElement): boolean {
    if (item.matches(':disabled, [aria-disabled="true"]')) return false;
    return item.closest('[hidden], [aria-hidden="true"], [inert]') === null;
}

function getSidebarFocusTargets(root: ParentNode): HTMLElement[] {
    return Array.from(root.querySelectorAll<HTMLElement>(SIDEBAR_FOCUS_TARGET_SELECTOR))
        .filter(isAvailableSidebarFocusTarget);
}

function moveSidebarFocus(target: EventTarget | null, direction: 'next' | 'prev'): boolean {
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const origin = active ?? (target instanceof HTMLElement ? target : null);
    if (!origin) return false;
    const sidebar = origin.closest('[data-sidebar-nav]');
    if (!sidebar || origin.closest('[data-project-navigation-root], [data-context-navigation-root]')) return false;
    const items = getSidebarFocusTargets(sidebar);
    if (items.length === 0) return false;
    const currentIndex = active ? items.findIndex((item) => item === active) : -1;
    const nextIndex = currentIndex >= 0
        ? direction === 'next'
            ? Math.min(items.length - 1, currentIndex + 1)
            : Math.max(0, currentIndex - 1)
        : direction === 'next'
            ? 0
            : items.length - 1;
    items[nextIndex]?.focus();
    return true;
}

function focusSidebarCurrentView(view: string): boolean {
    const currentItem = Array.from(document.querySelectorAll<HTMLElement>('[data-sidebar-item]'))
        .find((item) => (
            item.dataset.view === view
            || item.dataset.activeViews?.split(/\s+/).includes(view) === true
        ));
    const visibleItems = getSidebarFocusTargets(document);
    if (visibleItems.length === 0) return false;
    const owningSectionToggle = currentItem
        ?.closest('[data-sidebar-section]')
        ?.querySelector<HTMLElement>('[data-sidebar-section-toggle]');
    const match = currentItem && isAvailableSidebarFocusTarget(currentItem)
        ? currentItem
        : owningSectionToggle && isAvailableSidebarFocusTarget(owningSectionToggle)
            ? owningSectionToggle
            : visibleItems[0];
    match?.focus();
    return Boolean(match);
}

function focusMainContent(): boolean {
    const main = document.querySelector<HTMLElement>('[data-main-content]');
    if (!main) return false;
    main.focus();
    return true;
}

function refocusMainContentWhenFocusDropped(): void {
    window.setTimeout(() => {
        if (document.activeElement && document.activeElement !== document.body) return;
        focusMainContent();
    }, 0);
}

function triggerGlobalSearch() {
    const isMacPlatform = typeof navigator !== 'undefined' && /mac/i.test(navigator.userAgent);
    const event = new KeyboardEvent('keydown', {
        key: 'k',
        metaKey: isMacPlatform,
        ctrlKey: !isMacPlatform,
        bubbles: true,
    });
    window.dispatchEvent(event);
}

function triggerQuickAdd() {
    window.dispatchEvent(new Event('mindwtr:quick-add'));
}


function clickVisibleAddTaskTrigger(): boolean {
    const root = document.querySelector<HTMLElement>('[data-main-content]') ?? document.body;
    const target = Array.from(root.querySelectorAll<HTMLElement>('[data-add-task-trigger]'))
        .find((element) => {
            if ('disabled' in element && Boolean((element as HTMLButtonElement).disabled)) return false;
            const style = window.getComputedStyle(element);
            return style.display !== 'none' && style.visibility !== 'hidden';
        });
    if (!target) return false;
    target.focus();
    target.click();
    return true;
}

function getAppScopedShortcutKey(event: KeyboardEvent): string {
    if (event.key.length !== 1) return event.key;


    if (event.key.toLowerCase() === 'a') return event.shiftKey ? 'A' : 'a';
    return event.key;
}


const CHORD_MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'AltGraph']);

function getAreaChordKey(event: KeyboardEvent): string {


    const digit = /^(?:Digit|Numpad)(\d)$/.exec(event.code)?.[1];
    return digit ?? event.key;
}

function reorderShortcutDirection(event: KeyboardEvent, style: KeybindingStyle, isMac: boolean): ReorderDirection | null {
    const arrow = event.key === 'ArrowUp' ? 'up' : event.key === 'ArrowDown' ? 'down' : null;
    if (arrow && event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) return arrow;
    if (arrow && isMac && event.ctrlKey && event.metaKey && !event.altKey && !event.shiftKey) return arrow;
    if (style === 'emacs' || event.ctrlKey || event.metaKey || event.altKey || !event.shiftKey) return null;
    if (event.key === 'K') return 'up';
    if (event.key === 'J') return 'down';
    return null;
}

function insertShortcutPosition(event: KeyboardEvent, style: KeybindingStyle): TaskInsertPosition | null {
    if (event.altKey || event.metaKey) return null;
    if (style === 'emacs') return event.ctrlKey && !event.shiftKey && event.key === 'o' ? 'below' : null;
    if (event.ctrlKey) return null;
    if (event.key === 'o' && !event.shiftKey) return 'below';
    if (event.key === 'O' && event.shiftKey) return 'above';
    return null;
}

function hasSidebarNavFocus(): boolean {
    const active = document.activeElement;
    return active instanceof HTMLElement && active.closest('[data-sidebar-nav]') !== null;
}

function editorBlocksListKeys(target: EventTarget | null): boolean {
    const ui = useUiStore.getState();
    if (!ui.editingTaskId) return false;
    if (isRowTaskEditorOpen(ui)) return true;
    return target instanceof Element && Boolean(target.closest('[data-task-editor-pane]'));
}

function triggerTaskEditCancel(taskId: string) {
    const CancelEvent = typeof window.CustomEvent === 'function' ? window.CustomEvent : CustomEvent;
    window.dispatchEvent(new CancelEvent('mindwtr:cancel-task-edit', { detail: { taskId } }));
}

const EDITOR_OPEN_TIMEOUT_MS = 4_000;

function endEditWithoutEditor(taskId: string): void {
    if (isTaskEditWithoutEditor(taskId)) useUiStore.getState().setEditingTaskId(null);
}

export function KeybindingProvider({
    children,
    currentView,
    onNavigate,
    onNavigateHistory,
}: {
    children: React.ReactNode;
    currentView: string;
    onNavigate: (view: string) => void;
    onNavigateHistory?: (direction: NavigationDirection, input: NavigationInput) => void;
}) {
    const sandboxMode = isSandboxMode();
    const isTest = import.meta.env.MODE === 'test' || import.meta.env.VITEST || process.env.NODE_ENV === 'test';
    const isWindows = typeof navigator !== 'undefined' && /win/i.test(navigator.userAgent);
    const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.userAgent);
    const { areas, settings, updateSettings } = useTaskStore(
        (state) => ({
            areas: state.areas,
            settings: state.settings,
            updateSettings: state.updateSettings,
        }),
        shallow
    );
    const { t } = useLanguage();
    const translateRef = useRef(t);
    useEffect(() => {
        translateRef.current = t;
    }, [t]);
    const toggleFocusMode = useUiStore((state) => state.toggleFocusMode);
    const showToast = useUiStore((state) => state.showToast);
    const listOptions = useUiStore((state) => state.listOptions);
    const setListOptions = useUiStore((state) => state.setListOptions);
    const collapseAllTaskDetails = useUiStore((state) => state.collapseAllTaskDetails);
    const editingTaskId = useUiStore((state) => state.editingTaskId);
    const editingTaskIdRef = useRef<string | null>(editingTaskId);

    const initialStyle: KeybindingStyle = isKeybindingStyle(settings.keybindingStyle)
        ? settings.keybindingStyle
        : 'vim';
    const [style, setStyleState] = useState<KeybindingStyle>(initialStyle);
    const [isHelpOpen, setIsHelpOpen] = useState(false);
    const quickAddShortcut = useMemo(
        () => normalizeGlobalQuickAddShortcut(settings.globalQuickAddShortcut, {
            isFlatpak: isFlatpakRuntime(),
            isMac,
            isWindows,
        }),
        [isMac, isWindows, settings.globalQuickAddShortcut]
    );
    const sortedAreas = useMemo(
        () => [...areas].sort((a, b) => a.order - b.order),
        [areas],
    );

    const isSidebarCollapsed = settings.sidebarCollapsed ?? false;
    const toggleSidebar = useCallback(() => {
        updateSettings({ sidebarCollapsed: !isSidebarCollapsed }).catch((error) => reportError('Failed to update settings', error));
    }, [updateSettings, isSidebarCollapsed]);
    const toggleListDetails = useCallback(() => {
        if (listOptions.showDetails) {
            collapseAllTaskDetails();
            setListOptions({ showDetails: false });
            return;
        }
        setListOptions({ showDetails: true });
    }, [collapseAllTaskDetails, listOptions.showDetails, setListOptions]);
    const toggleDensity = useCallback(() => {
        updateSettings({ appearance: { density: nextDensityMode(settings.appearance?.density) } })
            .catch((error) => reportError('Failed to update density', error));
    }, [settings.appearance?.density, updateSettings]);
    const applyAreaFilterShortcut = useCallback((key: string): boolean => {
        const applySelection = (included: string[]) => {
            updateSettings({
                filters: {
                    ...(useTaskStore.getState().settings?.filters ?? {}),
                    ...areaFilterSelectionToFilters({ included, excluded: [] }),
                },
            }).catch((error) => reportError('Failed to update area filter', error));
        };

        if (key === '0') {
            applySelection([]);
            return true;
        }

        if (!/^[1-9]$/.test(key)) return false;

        const areaIndex = Number(key) - 1;
        const targetArea = sortedAreas[areaIndex];
        if (!targetArea) return false;

        applySelection([targetArea.id]);
        return true;
    }, [sortedAreas, updateSettings]);

    const scopeRef = useRef<TaskListScope | null>(null);
    const projectScopeRef = useRef<ProjectListScope | null>(null);
    const pendingRef = useRef<{ key: string | null; timestamp: number }>({ key: null, timestamp: 0 });
    const visualSelectionRef = useRef(false);

    useEffect(() => {
        if (isTest) return;
        const nextStyle = settings.keybindingStyle;
        if (isKeybindingStyle(nextStyle)) {
            setStyleState((prev) => (prev === nextStyle ? prev : nextStyle));
        }
    }, [isTest, settings.keybindingStyle]);

    useEffect(() => {
        editingTaskIdRef.current = editingTaskId;
        if (!editingTaskId) return;
        const timer = window.setTimeout(() => endEditWithoutEditor(editingTaskId), EDITOR_OPEN_TIMEOUT_MS);
        return () => window.clearTimeout(timer);
    }, [editingTaskId]);

    const setStyle = useCallback((next: KeybindingStyle) => {
        setStyleState(next);
        updateSettings({ keybindingStyle: next }).catch((error) => reportError('Failed to update settings', error));
    }, [updateSettings]);
    const setQuickAddShortcut = useCallback((shortcut: GlobalQuickAddShortcutSetting) => {
        updateSettings({ globalQuickAddShortcut: shortcut }).catch((error) => reportError('Failed to update settings', error));
    }, [updateSettings]);

    const registerTaskListScope = useCallback((scope: TaskListScope | null) => {
        if (pendingRef.current.key === 'y') pendingRef.current.key = null;
        visualSelectionRef.current = false;
        scopeRef.current = scope;
    }, []);

    const registerProjectListScope = useCallback((scope: ProjectListScope | null) => {
        if (pendingRef.current.key === 'y') pendingRef.current.key = null;
        projectScopeRef.current = scope;
    }, []);

    useEffect(() => {
        const clearCopyChord = () => {
            if (pendingRef.current.key === 'y') pendingRef.current.key = null;
        };
        window.addEventListener('pointerdown', clearCopyChord);
        window.addEventListener('focusin', clearCopyChord);
        window.addEventListener('blur', clearCopyChord);
        return () => {
            window.removeEventListener('pointerdown', clearCopyChord);
            window.removeEventListener('focusin', clearCopyChord);
            window.removeEventListener('blur', clearCopyChord);
        };
    }, []);

    useEffect(() => {
        if (pendingRef.current.key === 'y') pendingRef.current.key = null;
        visualSelectionRef.current = false;
    }, [currentView, style]);


    const focusFirstTaskRow = useCallback((): boolean => {
        const root = document.querySelector<HTMLElement>('[data-main-content]') ?? document.body;
        const row = root.querySelector<HTMLElement>('[data-task-id]');
        if (!row) return false;
        row.scrollIntoView?.({ block: 'nearest' });


        const focusTarget = row.querySelector<HTMLElement>('[data-task-view-toggle]')
            ?? row.querySelector<HTMLElement>('button, [tabindex]:not([tabindex="-1"])');
        if (!focusTarget) return false;
        focusTarget.focus();
        return true;
    }, []);


    const focusTaskSelection = useCallback((): boolean => {
        if (scopeRef.current?.focusSelected?.()) return true;
        if (focusFirstTaskRow()) return true;
        return focusMainContent();
    }, [focusFirstTaskRow]);

    const focusActiveSelection = useCallback((): boolean => {
        if (currentView === 'projects' && projectScopeRef.current) {
            if (projectScopeRef.current.ownsFocus()) {
                projectScopeRef.current.activateSelected?.();
                return focusTaskSelection();
            }
            const active = document.activeElement;
            const focusIsInProjectWorkspace = active instanceof HTMLElement
                && (
                    active.closest('[data-project-workspace]') !== null
                    || active.closest('[data-task-id]') !== null
                );
            if (!focusIsInProjectWorkspace) {
                return projectScopeRef.current.focusSelected();
            }
        }
        return focusTaskSelection();
    }, [currentView, focusTaskSelection]);

    const focusPreviousPane = useCallback((): boolean => {
        const active = document.activeElement;
        const projectScope = projectScopeRef.current;
        if (
            currentView === 'projects'
            && projectScope
            && !projectScope.ownsFocus()
            && active instanceof HTMLElement
            && (
                active.closest('[data-project-workspace], [data-task-id]') !== null

                || active.matches('[data-main-content]')
            )
            && projectScope.focusSelected()
        ) {
            return true;
        }
        return focusSidebarCurrentView(currentView);
    }, [currentView]);

    const openHelp = useCallback(() => setIsHelpOpen(true), []);
    const toggleFullscreen = useCallback(async () => {
        if (!isTauriRuntime()) return;
        try {
            const { getCurrentWindow } = await import('@tauri-apps/api/window');
            const current = getCurrentWindow();
            const isFullscreen = await current.isFullscreen();
            const nextFullscreen = !isFullscreen;
            await current.setFullscreen(nextFullscreen);
            const storage = getWorkspaceCache();
            if (storage) saveStoredFullscreen(nextFullscreen, storage);
        } catch (error) {
            void logWarn('Failed to toggle fullscreen', {
                scope: 'keybinding',
                extra: { error: error instanceof Error ? error.message : String(error) },
            });
        }
    }, []);


    const timelineEnabled = resolveFeatureFlags(settings).timeline;

    const vimGoMap = useMemo<Record<string, string>>(() => ({
        i: 'inbox',
        n: 'next',
        f: 'agenda',
        p: 'projects',
        c: 'contexts',
        r: 'review',
        e: 'reference',
        w: 'waiting',
        s: 'someday',
        l: 'calendar',
        b: 'board',
        ...(timelineEnabled ? { t: 'timeline' } : {}),
        d: 'done',
        a: 'archived',


        T: 'trash',
    }), [timelineEnabled]);

    const emacsAltMap = useMemo<Record<string, string>>(() => ({
        i: 'inbox',
        n: 'next',
        a: 'agenda',
        p: 'projects',
        c: 'contexts',
        r: 'review',
        e: 'reference',
        w: 'waiting',
        s: 'someday',
        l: 'calendar',
        b: 'board',
        ...(timelineEnabled ? { t: 'timeline' } : {}),
        d: 'done',
        A: 'archived',
        T: 'trash',
    }), [timelineEnabled]);

    useEffect(() => {
        const goToSelectedTaskProject = () => {
            if (projectScopeRef.current?.ownsFocus()) return;
            const task = scopeRef.current?.getSelectedTask?.();
            if (task?.projectId) navigateToTaskView(task, 'projects');
        };

        const foldOrigin = (): Element | null => {
            const active = document.activeElement;
            if (active instanceof HTMLElement && active.closest('[data-fold-toggle]')) return active;
            const task = scopeRef.current?.getSelectedTask?.();
            return (task && document.querySelector(`[data-task-id="${task.id}"]`)) || active;
        };
        const foldSelected = (action: FoldAction) => {
            if (projectScopeRef.current?.ownsFocus()) return;
            const active = document.activeElement;
            const headerHasFocus = active instanceof HTMLElement && active.closest('[data-fold-toggle]') !== null;
            if (!headerHasFocus && scopeRef.current?.foldSelectedGroup?.(action)) return;
            foldSection(foldOrigin(), action);
        };
        const foldAll = (action: 'open' | 'close') => {
            if (projectScopeRef.current?.ownsFocus()) return;
            if (!scopeRef.current?.foldAllGroups?.(action)) foldAllSections(action);
        };
        const VIM_FOLD_CHORDS: Record<string, () => void> = {
            a: () => foldSelected('toggle'),
            o: () => foldSelected('open'),
            c: () => foldSelected('close'),
            R: () => foldAll('open'),
            M: () => foldAll('close'),
        };
        const BRACKET_FOLD_KEYS: Record<string, () => void> = {
            '[': () => foldSelected('close'),
            ']': () => foldSelected('open'),
            '{': () => foldAll('close'),
            '}': () => foldAll('open'),
        };

        const openSavedSearchByNumber = (key: string): boolean => {
            if (!/^[1-9]$/.test(key)) return false;
            const search = (useTaskStore.getState().settings?.savedSearches ?? [])[Number(key) - 1];
            if (!search) return false;
            onNavigate(`savedSearch:${search.id}`);
            return true;
        };

        const runUndo = (e: KeyboardEvent) => {
            const undo = takeUndoableAction();
            if (!undo) return;
            e.preventDefault();
            undo();
        };
        const runRedo = (e: KeyboardEvent) => {
            const redo = takeRedoableAction();
            if (!redo) return;
            e.preventDefault();
            redo();
        };
        const visualSelectionActive = (scope: TaskListScope | null): boolean => {
            if (!visualSelectionRef.current) return false;
            if (scope?.hasSelection?.()) return true;
            visualSelectionRef.current = false;
            return false;
        };
        const selectOrExtend = (
            scope: TaskListScope | null,
            navigationScope: TaskListScope | ProjectListScope | null,
            target: SelectionTarget,
        ) => {
            if (scope && navigationScope === scope && visualSelectionActive(scope) && scope.extendSelection) {
                scope.extendSelection(target);
                return;
            }
            if (target === 'next') navigationScope?.selectNext();
            else if (target === 'prev') navigationScope?.selectPrev();
            else if (target === 'first') navigationScope?.selectFirst();
            else navigationScope?.selectLast();
        };
        const handleVim = (e: KeyboardEvent) => {
            if (e.metaKey || e.ctrlKey || e.altKey) return;
            if (e.key === 'F11') {
                if (isTauriRuntime()) {
                    e.preventDefault();
                    void toggleFullscreen();
                }
                return;
            }
            if (editorBlocksListKeys(e.target)) return;
            if (isEditableTarget(e.target)) return;
            if (hasModalDialogOpen()) return;

            const scope = scopeRef.current;
            const projectScope = projectScopeRef.current;
            const projectListOwnsFocus = projectScope?.ownsFocus() ?? false;
            const navigationScope = projectListOwnsFocus ? projectScope : scope;
            const now = Date.now();
            if (pendingRef.current.key && now - pendingRef.current.timestamp > 700) {
                pendingRef.current.key = null;
            }

            const pending = pendingRef.current.key;
            if (pending) {
                if (CHORD_MODIFIER_KEYS.has(e.key)) return;
                e.preventDefault();
                if (pending === 'g') {
                    if (e.key === 'g') {
                        selectOrExtend(scope, navigationScope, 'first');
                    } else if (e.key === 'P') {
                        goToSelectedTaskProject();
                    } else if (!openSavedSearchByNumber(getAreaChordKey(e)) && vimGoMap[e.key]) {
                        onNavigate(vimGoMap[e.key]);
                    }
                } else if (pending === 'A') {
                    applyAreaFilterShortcut(getAreaChordKey(e));
                } else if (pending === 'z') {
                    VIM_FOLD_CHORDS[e.key]?.();
                } else if (pending === 'd') {
                    if (!projectListOwnsFocus && e.key === 'd') {
                        scope?.deleteSelected();
                    }
                } else if (pending === 'y') {
                    if (!projectListOwnsFocus && !e.repeat && (e.key === 'y' || e.key === 'i')) {
                        scope?.copySelected?.(e.key === 'i');
                    }
                }
                pendingRef.current.key = null;
                return;
            }

            switch (e.key) {
                case 'j':
                    if (moveSidebarFocus(e.target, 'next')) {
                        e.preventDefault();
                        break;
                    }
                    e.preventDefault();
                    selectOrExtend(scope, navigationScope, 'next');
                    break;
                case 'k':
                    if (moveSidebarFocus(e.target, 'prev')) {
                        e.preventDefault();
                        break;
                    }
                    e.preventDefault();
                    selectOrExtend(scope, navigationScope, 'prev');
                    break;
                case 'h':
                    if (focusPreviousPane()) {
                        e.preventDefault();
                    }
                    break;
                case 'l':
                    if (focusActiveSelection()) {
                        e.preventDefault();
                    }
                    break;
                case 'G':
                    e.preventDefault();
                    selectOrExtend(scope, navigationScope, 'last');
                    break;
                case 'V':
                    if (projectListOwnsFocus || !scope?.startRangeSelection) break;
                    e.preventDefault();
                    if (visualSelectionActive(scope)) {
                        visualSelectionRef.current = false;
                        scope.clearSelection?.();
                    } else {
                        scope.startRangeSelection();
                        visualSelectionRef.current = true;
                    }
                    break;
                case 'u':
                    runUndo(e);
                    break;
                case 'e':
                    e.preventDefault();
                    if (!projectListOwnsFocus) scope?.editSelected();
                    break;
                case '.':
                    e.preventDefault();
                    if (!projectListOwnsFocus) scope?.openQuickActions?.();
                    break;
                case 'x':
                    e.preventDefault();
                    if (!projectListOwnsFocus) scope?.toggleDoneSelected();
                    break;
                case 'Enter':
                    if (hasInteractiveFocus()) break;
                    e.preventDefault();
                    scope?.openSelected?.();
                    break;
                case '/':
                    e.preventDefault();
                    triggerGlobalSearch();
                    break;
                case '?':
                    e.preventDefault();
                    setIsHelpOpen(true);
                    break;
                case 'g':
                case 'd':
                case 'z':
                    e.preventDefault();
                    if (e.key !== 'd' || !projectListOwnsFocus) {
                        pendingRef.current = { key: e.key, timestamp: now };
                    }
                    break;
                case 'y':
                    if (!projectListOwnsFocus && scope && !hasOpenPopup()) {
                        e.preventDefault();
                        if (!e.repeat) pendingRef.current = { key: 'y', timestamp: now };
                    }
                    break;
                default:
                    break;
            }
        };


        const handleStandard = (e: KeyboardEvent) => {
            if (e.metaKey || e.ctrlKey || e.altKey) return;
            if (e.key === 'F11') {
                if (isTauriRuntime()) {
                    e.preventDefault();
                    void toggleFullscreen();
                }
                return;
            }
            if (editorBlocksListKeys(e.target)) return;
            if (isEditableTarget(e.target)) return;
            if (hasModalDialogOpen()) return;

            const scope = scopeRef.current;
            const projectScope = projectScopeRef.current;
            const projectListOwnsFocus = projectScope?.ownsFocus() ?? false;
            const navigationScope = projectListOwnsFocus ? projectScope : scope;
            const now = Date.now();
            if (pendingRef.current.key && now - pendingRef.current.timestamp > 700) {
                pendingRef.current.key = null;
            }

            const pending = pendingRef.current.key;
            if (pending) {
                if (CHORD_MODIFIER_KEYS.has(e.key)) return;
                e.preventDefault();
                if (pending === 'g') {
                    if (e.key === 'g') {
                        navigationScope?.selectFirst();
                    } else if (e.key === 'P') {
                        goToSelectedTaskProject();
                    } else if (!openSavedSearchByNumber(getAreaChordKey(e)) && vimGoMap[e.key]) {
                        onNavigate(vimGoMap[e.key]);
                    }
                } else if (pending === 'A') {
                    applyAreaFilterShortcut(getAreaChordKey(e));
                }
                pendingRef.current.key = null;
                return;
            }

            switch (e.key) {
                case 'j':
                    if (moveSidebarFocus(e.target, 'next')) {
                        e.preventDefault();
                        break;
                    }
                    e.preventDefault();
                    navigationScope?.selectNext();
                    break;
                case 'k':
                    if (moveSidebarFocus(e.target, 'prev')) {
                        e.preventDefault();
                        break;
                    }
                    e.preventDefault();
                    navigationScope?.selectPrev();
                    break;
                case 'h':
                    if (focusPreviousPane()) {
                        e.preventDefault();
                    }
                    break;
                case 'l':
                    if (focusActiveSelection()) {
                        e.preventDefault();
                    }
                    break;
                case 'G':
                    e.preventDefault();
                    navigationScope?.selectLast();
                    break;
                case 'e':
                    e.preventDefault();
                    if (!projectListOwnsFocus) scope?.toggleDoneSelected();
                    break;
                case 'x':
                    e.preventDefault();
                    if (!projectListOwnsFocus) scope?.toggleSelectSelected?.();
                    break;
                case 'F2':
                    e.preventDefault();
                    if (!projectListOwnsFocus) scope?.renameSelected?.();
                    break;
                case '#':
                    e.preventDefault();
                    if (!projectListOwnsFocus) scope?.deleteSelected();
                    break;
                case 'z':
                    runUndo(e);
                    break;
                case 'Enter':
                    if (e.shiftKey && (!hasInteractiveFocus() || hasTaskRowFocus())) {
                        e.preventDefault();
                        scope?.editSelected();
                        break;
                    }
                    if (hasInteractiveFocus()) break;
                    e.preventDefault();
                    scope?.openSelected?.();
                    break;
                case '.':
                    e.preventDefault();
                    if (!projectListOwnsFocus) scope?.openQuickActions?.();
                    break;
                case '/':
                    e.preventDefault();
                    triggerGlobalSearch();
                    break;
                case '?':
                    e.preventDefault();
                    setIsHelpOpen(true);
                    break;
                case 'g':
                    e.preventDefault();
                    pendingRef.current = { key: e.key, timestamp: now };
                    break;
                default:
                    break;
            }
        };

        const handleEmacs = (e: KeyboardEvent) => {
            if (e.key === 'F11') {
                if (isTauriRuntime()) {
                    e.preventDefault();
                    void toggleFullscreen();
                }
                return;
            }
            if (editorBlocksListKeys(e.target)) return;
            if (isEditableTarget(e.target)) return;
            if (hasModalDialogOpen()) return;
            const scope = scopeRef.current;
            const projectScope = projectScopeRef.current;
            const projectListOwnsFocus = projectScope?.ownsFocus() ?? false;
            const navigationScope = projectListOwnsFocus ? projectScope : scope;

            if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && e.key === 'Enter') {
                if (hasInteractiveFocus()) return;
                e.preventDefault();
                scope?.openSelected?.();
                return;
            }

            if (e.altKey && !e.ctrlKey && !e.metaKey) {
                if (e.shiftKey && e.code === 'KeyP') {
                    e.preventDefault();
                    goToSelectedTaskProject();
                    return;
                }
                if (!e.shiftKey && openSavedSearchByNumber(/^(?:Digit|Numpad)(\d)$/.exec(e.code)?.[1] ?? '')) {
                    e.preventDefault();
                    return;
                }
                const view = emacsAltMap[e.key];
                if (view) {
                    e.preventDefault();
                    onNavigate(view);
                }
                return;
            }

            if (e.ctrlKey && !e.metaKey && !e.altKey) {
                switch (e.key) {
                    case 'n':
                        if (moveSidebarFocus(e.target, 'next')) {
                            e.preventDefault();
                            break;
                        }
                        e.preventDefault();
                        navigationScope?.selectNext();
                        break;
                    case 'p':
                        if (moveSidebarFocus(e.target, 'prev')) {
                            e.preventDefault();
                            break;
                        }
                        e.preventDefault();
                        navigationScope?.selectPrev();
                        break;
                    case 'e':
                        e.preventDefault();
                        if (!projectListOwnsFocus) scope?.editSelected();
                        break;
                    case '.':
                        e.preventDefault();
                        if (!projectListOwnsFocus) scope?.openQuickActions?.();
                        break;
                    case 't':
                        e.preventDefault();
                        if (!projectListOwnsFocus) scope?.toggleDoneSelected();
                        break;
                    case 'd':
                        e.preventDefault();
                        if (!projectListOwnsFocus) scope?.deleteSelected();
                        break;
                    case 's':
                        e.preventDefault();
                        triggerGlobalSearch();
                        break;
                    case 'h':
                    case '?':
                        e.preventDefault();
                        setIsHelpOpen(true);
                        break;
                    default:
                        break;
                }
            }
        };

        const isHistoryNavigationBlocked = (target: EventTarget | null) => (
            isRowTaskEditorOpen(useUiStore.getState())
            || isEditableTarget(target)
            || isEditableTarget(document.activeElement)
            || hasModalDialogOpen()
            || hasOpenPopup()
        );
        const navigateHistory = (direction: NavigationDirection, input: NavigationInput) => {
            pendingRef.current.key = null;
            onNavigateHistory?.(direction, input);
        };
        const handleHistoryMouseEvent = (e: MouseEvent) => {
            if (!onNavigateHistory || (e.button !== 3 && e.button !== 4)) return;
            e.preventDefault();
            e.stopPropagation();
            const isWryGtkMouseRelease = e.type === 'mouseup' && !e.isTrusted && isTauriRuntime() && isLinuxRuntime();
            if ((e.type === 'auxclick' || isWryGtkMouseRelease) && !isHistoryNavigationBlocked(e.target)) {
                navigateHistory(e.button === 3 ? -1 : 1, isWryGtkMouseRelease ? 'gtk-mouse' : 'mouse');
            }
        };
        const isVimReloadKey = (e: KeyboardEvent) => (
            style === 'vim' && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'r'
        );
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.defaultPrevented || isImeComposing(e)) return;
            if (isVimReloadKey(e)) e.preventDefault();
            if (onNavigateHistory && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
                const back = e.altKey ? e.key === 'ArrowLeft' : e.key === 'BrowserBack';
                const forward = e.altKey ? e.key === 'ArrowRight' : e.key === 'BrowserForward';
                if (back || forward) {
                    if (isHistoryNavigationBlocked(e.target)) return;
                    e.preventDefault();
                    if (!e.repeat) navigateHistory(back ? -1 : 1, 'keyboard');
                    return;
                }
            }
            if (pendingRef.current.key === 'y' && (style !== 'vim' || e.key === 'F11' || e.metaKey || e.ctrlKey || e.altKey
                || CHORD_MODIFIER_KEYS.has(e.key) || editorBlocksListKeys(e.target) || isEditableTarget(e.target)
                || hasModalDialogOpen()
                || hasOpenPopup()
                || hasProjectNestedControlFocus(e.target)
            )) pendingRef.current.key = null;
            const isHelpToggleShortcut = style === 'emacs'
                ? e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'h' || e.key === '?')
                : !e.metaKey && !e.ctrlKey && !e.altKey && e.key === '?';
            if (isHelpOpen && (e.key === 'Escape' || isHelpToggleShortcut)) {
                e.preventDefault();
                setIsHelpOpen(false);
                return;
            }
            if (!e.metaKey && !e.ctrlKey && !e.altKey && e.key === 'Escape') {
                const active = document.activeElement;
                if (
                    active instanceof HTMLElement
                    && active.matches('[data-view-filter-input]')
                ) {
                    e.preventDefault();
                    active.blur();
                    focusMainContent();
                    return;
                }
            }
            if (editingTaskIdRef.current) {
                if (!e.metaKey && !e.ctrlKey && !e.altKey && e.key === 'Escape') {
                    e.preventDefault();
                    if (!editorBlocksListKeys(e.target) && scopeRef.current?.clearSelection?.()) {
                        visualSelectionRef.current = false;
                        return;
                    }
                    triggerTaskEditCancel(editingTaskIdRef.current);
                    endEditWithoutEditor(editingTaskIdRef.current);
                    return;
                }
                if (editorBlocksListKeys(e.target)) return;
            }


            if (
                e.target instanceof HTMLElement
                && e.target.closest('[role="menu"], [role="listbox"]')
            ) return;


            if (hasModalDialogOpen()) return;


            if (hasProjectNestedControlFocus(e.target)) return;
            if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'c') {
                if (
                    !e.repeat
                    && !isEditableTarget(e.target)
                    && !isEditableTarget(document.activeElement)
                    && !window.getSelection()?.toString()
                    && !hasOpenPopup()
                    && !(projectScopeRef.current?.ownsFocus() ?? false)
                    && scopeRef.current?.copySelected?.(false, true)
                ) e.preventDefault();
                return;
            }
            if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f') {
                if (!isEditableTarget(e.target) && !isEditableTarget(document.activeElement) && focusViewFilter()) {
                    e.preventDefault();
                }
                return;
            }
            if (
                (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'a'
                && !isEditableTarget(e.target)
                && !isEditableTarget(document.activeElement)
                && !hasOpenPopup()
                && !(projectScopeRef.current?.ownsFocus() ?? false)
            ) {
                if (scopeRef.current?.selectAll?.()) {
                    e.preventDefault();
                    visualSelectionRef.current = false;
                }
                return;
            }
            if (pendingRef.current.key === 'y') {
                handleVim(e);
                return;
            }
            if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.code === 'Comma') {
                e.preventDefault();
                onNavigate('settings');
                return;
            }
            if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'z' && !isEditableTarget(e.target)) {
                if (e.shiftKey) runRedo(e);
                else runUndo(e);
                return;
            }
            if (isVimReloadKey(e) && !isEditableTarget(e.target)) {
                const redo = takeRedoableAction();
                redo?.();
                return;
            }
            const reorderDirection = reorderShortcutDirection(e, style, isMac);
            const insertPosition = reorderDirection ? null : insertShortcutPosition(e, style);
            if (
                (reorderDirection || insertPosition)
                && !pendingRef.current.key
                && !isEditableTarget(e.target)
                && !isEditableTarget(document.activeElement)
                && !hasOpenPopup()
            ) {
                const projectScope = projectScopeRef.current;
                if (projectScope?.ownsFocus()) {
                    e.preventDefault();
                    if (reorderDirection) projectScope.moveSelected?.(reorderDirection);
                    return;
                }
                if (hasSidebarNavFocus()) return;
                e.preventDefault();
                const scope = scopeRef.current;
                if (reorderDirection) {
                    if (!scope) return;
                    const outcome = scope.moveSelected?.(reorderDirection) ?? 'sorted';
                    if (outcome === 'sorted' && !e.repeat) {
                        const sortedHint = translateRef.current('keybindings.list.moveSorted');
                        showToast(sortedHint, 'info');
                    }
                    return;
                }
                if (insertPosition && !e.repeat && scope?.insertTask?.(insertPosition) === 'add'
                    && !scope.focusAddInput?.() && !clickVisibleAddTaskTrigger()) {
                    triggerQuickAdd();
                }
                return;
            }
            if (
                style !== 'vim'
                && BRACKET_FOLD_KEYS[e.key]
                && !e.metaKey
                && (!e.ctrlKey || e.altKey)
                && !pendingRef.current.key
                && !isEditableTarget(e.target)
            ) {
                e.preventDefault();
                BRACKET_FOLD_KEYS[e.key]();
                return;
            }
            if (!e.metaKey && !e.ctrlKey && !e.altKey && !isEditableTarget(e.target)) {
                const appShortcutKey = getAppScopedShortcutKey(e);
                const now = Date.now();
                if (pendingRef.current.key && now - pendingRef.current.timestamp > 700) {
                    pendingRef.current.key = null;
                }
                if (pendingRef.current.key && CHORD_MODIFIER_KEYS.has(e.key)) return;
                if (e.key === 'Escape' && !pendingRef.current.key) {
                    visualSelectionRef.current = false;
                    if (!(projectScopeRef.current?.ownsFocus() ?? false) && scopeRef.current?.clearSelection?.()) {
                        e.preventDefault();
                        return;
                    }
                }
                if (pendingRef.current.key === 'A') {
                    e.preventDefault();
                    applyAreaFilterShortcut(getAreaChordKey(e));
                    pendingRef.current.key = null;
                    return;
                }
                if (pendingRef.current.key === 's') {
                    e.preventDefault();
                    const status = STATUS_CHORD_MAP[e.key];
                    if (!(projectScopeRef.current?.ownsFocus() ?? false) && status) {
                        scopeRef.current?.setStatusSelected?.(status);
                    }
                    pendingRef.current.key = null;
                    return;
                }
                if (!pendingRef.current.key && appShortcutKey === 'A') {
                    e.preventDefault();
                    pendingRef.current = { key: 'A', timestamp: now };
                    return;
                }
                if (!pendingRef.current.key && appShortcutKey === 'a') {
                    e.preventDefault();
                    if (!scopeRef.current?.focusAddInput?.() && !clickVisibleAddTaskTrigger()) {
                        triggerQuickAdd();
                    }
                    return;
                }
                if (!pendingRef.current.key && appShortcutKey === 's') {
                    e.preventDefault();
                    if (!(projectScopeRef.current?.ownsFocus() ?? false)) {
                        pendingRef.current = { key: 's', timestamp: now };
                    }
                    return;
                }
                if (!pendingRef.current.key && appShortcutKey === 'S') {
                    e.preventDefault();
                    if (!(projectScopeRef.current?.ownsFocus() ?? false)) scopeRef.current?.toggleFocusSelected?.();
                    return;
                }


                if (!pendingRef.current.key && !e.shiftKey) {
                    const bareDigit = /^(?:Digit|Numpad)(\d)$/.exec(e.code)?.[1];
                    if (bareDigit && applyAreaFilterShortcut(bareDigit)) {
                        e.preventDefault();
                        return;
                    }
                }
                if (e.key === 'Insert') {
                    e.preventDefault();
                    if (!scopeRef.current?.focusAddInput?.() && !clickVisibleAddTaskTrigger()) {
                        triggerQuickAdd();
                    }
                    return;
                }
                if (e.key === 'ArrowDown') {
                    if (moveSidebarFocus(e.target, 'next')) {
                        e.preventDefault();
                        return;
                    }
                    e.preventDefault();
                    const scope = scopeRef.current;
                    if (projectScopeRef.current?.ownsFocus()) {
                        projectScopeRef.current.selectNext();
                    } else if (scope?.extendSelection && (e.shiftKey || (style === 'vim' && visualSelectionActive(scope)))) {
                        scope.extendSelection('next');
                    } else {
                        scope?.selectNext();
                    }
                    return;
                }
                if (e.key === 'ArrowUp') {
                    if (moveSidebarFocus(e.target, 'prev')) {
                        e.preventDefault();
                        return;
                    }
                    e.preventDefault();
                    const scope = scopeRef.current;
                    if (projectScopeRef.current?.ownsFocus()) {
                        projectScopeRef.current.selectPrev();
                    } else if (scope?.extendSelection && (e.shiftKey || (style === 'vim' && visualSelectionActive(scope)))) {
                        scope.extendSelection('prev');
                    } else {
                        scope?.selectPrev();
                    }
                    return;
                }
                if (
                    (e.key === 'ArrowLeft' || e.key === 'ArrowRight')
                    && e.target instanceof HTMLElement
                    && e.target.closest('[data-markdown-table]')
                ) {
                    return;
                }
                if (style !== 'emacs' && e.key === 'ArrowLeft') {
                    if (focusPreviousPane()) {
                        e.preventDefault();
                        return;
                    }
                }
                if (style !== 'emacs' && e.key === 'ArrowRight') {
                    if (focusActiveSelection()) {
                        e.preventDefault();
                        return;
                    }
                }
            }


            if (
                !isTauriRuntime()
                && !isEditableTarget(e.target)
                && matchesGlobalQuickAddShortcut(e, quickAddShortcut)
            ) {
                e.preventDefault();
                triggerQuickAdd();
                return;
            }
            if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && !isEditableTarget(e.target)) {
                if (e.code === 'Backslash') {
                    e.preventDefault();
                    toggleFocusMode();
                    refocusMainContentWhenFocusDropped();
                    return;
                }
                if (e.code === 'KeyD') {
                    e.preventDefault();
                    toggleListDetails();
                    return;
                }
                if (e.code === 'KeyC') {
                    e.preventDefault();
                    toggleDensity();
                    return;
                }
                if (e.code === 'KeyN') {
                    e.preventDefault();
                    useUiStore.getState().setProjectView({ createProjectRequested: true });
                    onNavigate('projects');
                    return;
                }
                if (e.code === 'KeyB' && currentView === 'projects') {
                    e.preventDefault();
                    window.dispatchEvent(new Event(TOGGLE_PROJECTS_PANEL_EVENT));
                    return;
                }
            }
            if ((e.ctrlKey || e.metaKey) && !e.altKey && e.code === 'Backslash' && !isEditableTarget(e.target)) {
                e.preventDefault();
                toggleSidebar();
                return;
            }
            if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'b' && !isEditableTarget(e.target)) {
                e.preventDefault();
                toggleSidebar();
                return;
            }
            if (
                e.key === 'Enter'
                && (isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey)
                && !e.altKey
                && !e.shiftKey
                && !editorBlocksListKeys(e.target)
                && !isEditableTarget(e.target)
                && !projectScopeRef.current?.ownsFocus()
                && (!hasInteractiveFocus() || hasTaskRowFocus())
            ) {
                e.preventDefault();
                if (!e.repeat) scopeRef.current?.editSelected();
                return;
            }
            if (style === 'emacs') {
                handleEmacs(e);
            } else if (style === 'standard') {
                handleStandard(e);
            } else {
                handleVim(e);
            }
        };

        window.addEventListener('keydown', handleKeyDown);
        const historyMouseEvents = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'auxclick'] as const;
        if (onNavigateHistory) {
            for (const type of historyMouseEvents) window.addEventListener(type, handleHistoryMouseEvent, true);
        }
        return () => {
            window.removeEventListener('keydown', handleKeyDown);
            for (const type of historyMouseEvents) window.removeEventListener(type, handleHistoryMouseEvent, true);
        };
    }, [
        style,
        quickAddShortcut,
        vimGoMap,
        emacsAltMap,
        onNavigate,
        onNavigateHistory,
        isHelpOpen,
        toggleSidebar,
        toggleFocusMode,
        toggleListDetails,
        toggleDensity,
        currentView,
        focusActiveSelection,
        focusPreviousPane,
        applyAreaFilterShortcut,
        isMac,
        showToast,
    ]);


    const isStoreHydrated = Boolean(settings.deviceId);
    const startupShortcutAppliedRef = useRef(false);
    useEffect(() => {
        if (sandboxMode || isTest || !isTauriRuntime() || !isStoreHydrated) return;
        let cancelled = false;
        applyGlobalQuickAddShortcut(quickAddShortcut)
            .then((result) => {
                if (cancelled) return;
                const appliedShortcut = normalizeGlobalQuickAddShortcut(result?.shortcut, {
                    isFlatpak: isFlatpakRuntime(),
                    isMac,
                    isWindows,
                });
                void logInfo('Hydrated global quick add shortcut applied', {
                    scope: 'shortcuts',
                    force: true,
                    extra: {
                        releaseCheck: 'v1.3.4/global-shortcut-startup',
                        requestedShortcut: globalQuickAddShortcutForDiagnostics(quickAddShortcut),
                        appliedShortcut: globalQuickAddShortcutForDiagnostics(appliedShortcut),
                        outcome: appliedShortcut === quickAddShortcut ? 'applied' : 'fallback',
                    },
                });
                const isStartup = !startupShortcutAppliedRef.current;
                startupShortcutAppliedRef.current = true;
                const outcome = resolveGlobalQuickAddApplyOutcome({
                    requested: quickAddShortcut,
                    applied: appliedShortcut,
                    isStartup,
                    isFlatpak: isFlatpakRuntime(),
                    isMac,
                    translate: translateRef.current,
                });
                if (outcome.takenNotice) {
                    showToast(outcome.takenNotice, 'info', 6000);
                } else if (result?.warning) {
                    showToast(result.warning, 'info', 6000);
                }
                if (outcome.persist) {
                    updateSettings({ globalQuickAddShortcut: outcome.persist })
                        .catch((error) => reportError('Failed to persist quick add shortcut fallback', error));
                }
            })
            .catch((error) => {
                if (cancelled) return;
                reportError('Failed to apply global quick add shortcut', error);
            });
        return () => {
            cancelled = true;
        };
    }, [isTest, isMac, isWindows, isStoreHydrated, quickAddShortcut, showToast, updateSettings]);

    const contextValue = useMemo<KeybindingContextType>(() => ({
        style,
        setStyle,
        quickAddShortcut,
        setQuickAddShortcut,
        registerTaskListScope,
        registerProjectListScope,
        openHelp,
    }), [style, setStyle, quickAddShortcut, setQuickAddShortcut, registerTaskListScope, registerProjectListScope, openHelp]);

    return (
        <KeybindingContext.Provider value={contextValue}>
            {children}
            {isHelpOpen && (
                <KeybindingHelpModal
                    style={style}
                    onClose={() => setIsHelpOpen(false)}
                    currentView={currentView}
                    quickAddShortcut={quickAddShortcut}
                    t={t}
                />
            )}
        </KeybindingContext.Provider>
    );
}


export function useOptionalKeybindings(): KeybindingContextType | null {
    return useContext(KeybindingContext) ?? null;
}

export function useKeybindings(): KeybindingContextType {
    const context = useContext(KeybindingContext);
    if (!context) {
        throw new Error('useKeybindings must be used within a KeybindingProvider');
    }
    return context;
}
