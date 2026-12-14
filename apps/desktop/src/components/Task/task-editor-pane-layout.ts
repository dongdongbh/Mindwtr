import { getWorkspaceCache } from '../../lib/workspace-cache';

export const TASK_EDITOR_PANE_DEFAULT_WIDTH = 480;
export const TASK_EDITOR_PANE_MIN_WIDTH = 400;
export const TASK_EDITOR_PANE_MAX_WIDTH = 760;
export const TASK_EDITOR_PANE_KEYBOARD_STEP = 24;
const TASK_LIST_MIN_WIDTH = 560;
const VIEW_SIDEBAR_WIDTH = 304;
const TASK_EDITOR_PANE_WIDTH_STORAGE_KEY = 'mindwtr:task-editor-pane:width';

const VIEWS_WITHOUT_PANE = new Set(['board', 'calendar', 'timeline', 'obsidian', 'settings', 'trash']);
const VIEWS_WITH_SIDEBAR = new Set(['projects', 'contexts']);

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

export function minTaskListWidthForView(view: string): number | null {
    if (VIEWS_WITHOUT_PANE.has(view)) return null;
    return TASK_LIST_MIN_WIDTH + (VIEWS_WITH_SIDEBAR.has(view) ? VIEW_SIDEBAR_WIDTH : 0);
}

export function taskEditorPaneFits(contentWidth: number, view: string): boolean {
    const minListWidth = minTaskListWidthForView(view);
    return minListWidth !== null && contentWidth - TASK_EDITOR_PANE_MIN_WIDTH >= minListWidth;
}

export function maxTaskEditorPaneWidth(contentWidth: number, view: string): number {
    const roomBesideList = contentWidth - (minTaskListWidthForView(view) ?? TASK_LIST_MIN_WIDTH);
    return Math.max(TASK_EDITOR_PANE_MIN_WIDTH, Math.min(TASK_EDITOR_PANE_MAX_WIDTH, roomBesideList));
}

export function clampTaskEditorPaneWidth(width: number, maxWidth = TASK_EDITOR_PANE_MAX_WIDTH): number {
    if (!Number.isFinite(width)) return Math.min(TASK_EDITOR_PANE_DEFAULT_WIDTH, maxWidth);
    return Math.min(Math.max(Math.round(width), TASK_EDITOR_PANE_MIN_WIDTH), maxWidth);
}

export function loadTaskEditorPaneWidth(storage: StorageLike | null = getWorkspaceCache()): number {
    try {
        const raw = storage?.getItem(TASK_EDITOR_PANE_WIDTH_STORAGE_KEY);
        return raw ? clampTaskEditorPaneWidth(Number.parseFloat(raw)) : TASK_EDITOR_PANE_DEFAULT_WIDTH;
    } catch {
        return TASK_EDITOR_PANE_DEFAULT_WIDTH;
    }
}

export function saveTaskEditorPaneWidth(width: number, storage: StorageLike | null = getWorkspaceCache()): void {
    try {
        storage?.setItem(TASK_EDITOR_PANE_WIDTH_STORAGE_KEY, String(clampTaskEditorPaneWidth(width)));
    } catch {
        return;
    }
}
