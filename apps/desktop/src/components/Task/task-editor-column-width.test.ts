import { afterEach, describe, expect, it } from 'vitest';
import {
    clampTaskEditorRightColumnWidth,
    DEFAULT_TASK_EDITOR_RIGHT_COLUMN_WIDTH,
    getMaxTaskEditorRightColumnWidth,
    MAX_TASK_EDITOR_RIGHT_COLUMN_WIDTH,
    MIN_TASK_EDITOR_RIGHT_COLUMN_WIDTH,
    readStoredTaskEditorRightColumnWidth,
    TASK_EDITOR_RIGHT_COLUMN_WIDTH_STORAGE_KEY,
    writeStoredTaskEditorRightColumnWidth,
} from './task-editor-column-width';

describe('task-editor-column-width', () => {
    afterEach(() => {
        window.localStorage.clear();
    });

    it('clamps widths between min and container-aware max bounds', () => {
        expect(clampTaskEditorRightColumnWidth(100)).toBe(MIN_TASK_EDITOR_RIGHT_COLUMN_WIDTH);
        expect(clampTaskEditorRightColumnWidth(900)).toBe(MAX_TASK_EDITOR_RIGHT_COLUMN_WIDTH);
        expect(clampTaskEditorRightColumnWidth(500, 720)).toBe(400);
        expect(getMaxTaskEditorRightColumnWidth(500)).toBe(MIN_TASK_EDITOR_RIGHT_COLUMN_WIDTH);
        expect(clampTaskEditorRightColumnWidth(Number.NaN)).toBe(DEFAULT_TASK_EDITOR_RIGHT_COLUMN_WIDTH);
    });

    it('reads, persists, and resets stored widths in localStorage', () => {
        expect(readStoredTaskEditorRightColumnWidth()).toBe(DEFAULT_TASK_EDITOR_RIGHT_COLUMN_WIDTH);

        writeStoredTaskEditorRightColumnWidth(420);
        expect(window.localStorage.getItem(TASK_EDITOR_RIGHT_COLUMN_WIDTH_STORAGE_KEY)).toBe('420');
        expect(readStoredTaskEditorRightColumnWidth()).toBe(420);

        window.localStorage.setItem(TASK_EDITOR_RIGHT_COLUMN_WIDTH_STORAGE_KEY, 'not-a-number');
        expect(readStoredTaskEditorRightColumnWidth()).toBe(DEFAULT_TASK_EDITOR_RIGHT_COLUMN_WIDTH);

        writeStoredTaskEditorRightColumnWidth(null);
        expect(window.localStorage.getItem(TASK_EDITOR_RIGHT_COLUMN_WIDTH_STORAGE_KEY)).toBeNull();
    });
});
