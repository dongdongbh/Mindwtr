export const TASK_EDITOR_RIGHT_COLUMN_WIDTH_STORAGE_KEY = 'mindwtr:desktop:taskEditorRightColumnWidth:v1';
export const DEFAULT_TASK_EDITOR_RIGHT_COLUMN_WIDTH = 320;
export const MIN_TASK_EDITOR_RIGHT_COLUMN_WIDTH = 240;
export const MAX_TASK_EDITOR_RIGHT_COLUMN_WIDTH = 640;
export const MIN_TASK_EDITOR_LEFT_COLUMN_WIDTH = 320;
export const TASK_EDITOR_COLUMN_KEYBOARD_STEP = 24;

export function getMaxTaskEditorRightColumnWidth(containerWidth?: number): number {
    if (typeof containerWidth !== 'number' || !Number.isFinite(containerWidth) || containerWidth <= 0) {
        return MAX_TASK_EDITOR_RIGHT_COLUMN_WIDTH;
    }
    return Math.max(
        MIN_TASK_EDITOR_RIGHT_COLUMN_WIDTH,
        Math.min(MAX_TASK_EDITOR_RIGHT_COLUMN_WIDTH, Math.floor(containerWidth - MIN_TASK_EDITOR_LEFT_COLUMN_WIDTH)),
    );
}

export function clampTaskEditorRightColumnWidth(width: number, containerWidth?: number): number {
    if (!Number.isFinite(width)) return DEFAULT_TASK_EDITOR_RIGHT_COLUMN_WIDTH;
    const maxWidth = getMaxTaskEditorRightColumnWidth(containerWidth);
    return Math.round(Math.min(Math.max(width, MIN_TASK_EDITOR_RIGHT_COLUMN_WIDTH), maxWidth));
}

export function readStoredTaskEditorRightColumnWidth(): number {
    if (typeof window === 'undefined') return DEFAULT_TASK_EDITOR_RIGHT_COLUMN_WIDTH;
    try {
        const raw = window.localStorage.getItem(TASK_EDITOR_RIGHT_COLUMN_WIDTH_STORAGE_KEY);
        if (!raw) return DEFAULT_TASK_EDITOR_RIGHT_COLUMN_WIDTH;
        const parsed = Number.parseFloat(raw);
        if (!Number.isFinite(parsed)) return DEFAULT_TASK_EDITOR_RIGHT_COLUMN_WIDTH;
        return clampTaskEditorRightColumnWidth(parsed);
    } catch {
        return DEFAULT_TASK_EDITOR_RIGHT_COLUMN_WIDTH;
    }
}

export function writeStoredTaskEditorRightColumnWidth(width: number | null): void {
    if (typeof window === 'undefined') return;
    try {
        if (width === null) {
            window.localStorage.removeItem(TASK_EDITOR_RIGHT_COLUMN_WIDTH_STORAGE_KEY);
            return;
        }
        window.localStorage.setItem(
            TASK_EDITOR_RIGHT_COLUMN_WIDTH_STORAGE_KEY,
            String(clampTaskEditorRightColumnWidth(width)),
        );
    } catch {
    }
}
