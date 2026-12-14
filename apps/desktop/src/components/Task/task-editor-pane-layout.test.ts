import { describe, expect, it } from 'vitest';

import {
    clampTaskEditorPaneWidth,
    loadTaskEditorPaneWidth,
    maxTaskEditorPaneWidth,
    saveTaskEditorPaneWidth,
    taskEditorPaneFits,
    TASK_EDITOR_PANE_DEFAULT_WIDTH,
    TASK_EDITOR_PANE_MIN_WIDTH,
} from './task-editor-pane-layout';

const memoryStorage = () => {
    const values = new Map<string, string>();
    return {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => { values.set(key, value); },
    };
};

describe('task editor pane layout', () => {
    it('fits beside a list once the content area is about 960 px wide', () => {
        expect(taskEditorPaneFits(959, 'next')).toBe(false);
        expect(taskEditorPaneFits(960, 'next')).toBe(true);
        expect(taskEditorPaneFits(1024, 'inbox')).toBe(true);
    });

    it('needs room for the inner sidebar in Projects and Contexts', () => {
        expect(taskEditorPaneFits(1024, 'projects')).toBe(false);
        expect(taskEditorPaneFits(1344, 'projects')).toBe(true);
        expect(taskEditorPaneFits(1344, 'contexts')).toBe(true);
    });

    it('never opens beside Board, Calendar, Timeline, Settings, Obsidian or Trash', () => {
        for (const view of ['board', 'calendar', 'timeline', 'settings', 'obsidian', 'trash']) {
            expect(taskEditorPaneFits(3000, view)).toBe(false);
        }
    });

    it('keeps the list at least 560 px wide when the pane grows', () => {
        expect(maxTaskEditorPaneWidth(1024, 'next')).toBe(464);
        expect(maxTaskEditorPaneWidth(1664, 'next')).toBe(760);
        expect(clampTaskEditorPaneWidth(900, maxTaskEditorPaneWidth(1024, 'next'))).toBe(464);
        expect(clampTaskEditorPaneWidth(100)).toBe(TASK_EDITOR_PANE_MIN_WIDTH);
    });

    it('remembers the width on this device and falls back to the default', () => {
        const storage = memoryStorage();
        expect(loadTaskEditorPaneWidth(storage)).toBe(TASK_EDITOR_PANE_DEFAULT_WIDTH);
        saveTaskEditorPaneWidth(612.4, storage);
        expect(loadTaskEditorPaneWidth(storage)).toBe(612);
        storage.setItem('mindwtr:task-editor-pane:width', 'junk');
        expect(loadTaskEditorPaneWidth(storage)).toBe(TASK_EDITOR_PANE_DEFAULT_WIDTH);
    });
});
