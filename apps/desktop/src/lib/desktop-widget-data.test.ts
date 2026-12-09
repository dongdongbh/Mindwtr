import { describe, expect, it } from 'vitest';
import type { AppData, Project, Task } from '@mindwtr/core';

import { DESKTOP_WIDGET_MAX_ITEMS, buildDesktopWidgetPayload } from './desktop-widget-data';

const makeTask = (overrides: Partial<Task> = {}): Task => ({
    id: 'task-1',
    title: 'Plan review',
    status: 'next',
    tags: [],
    contexts: [],
    createdAt: '2026-01-01T08:00:00.000Z',
    updatedAt: '2026-01-01T08:00:00.000Z',
    ...overrides,
});

const makeProject = (overrides: Partial<Project> = {}): Project => ({
    id: 'project-1',
    title: 'Project',
    status: 'active',
    color: '#2563EB',
    order: 0,
    tagIds: [],
    createdAt: '2026-01-01T08:00:00.000Z',
    updatedAt: '2026-01-01T08:00:00.000Z',
    ...overrides,
});

const makeData = (tasks: Task[], projects: Project[] = []): AppData => ({
    tasks,
    projects,
    sections: [],
    areas: [],
    settings: {},
});

describe('buildDesktopWidgetPayload', () => {
    it('filters direct and inherited area stars while preserving the global occupied count', () => {
        const data = makeData([
            makeTask({ id: 'direct', isFocusedToday: true, areaId: 'work' }),
            makeTask({ id: 'inherited', isFocusedToday: true, projectId: 'project-1' }),
            makeTask({ id: 'home', isFocusedToday: true, areaId: 'home' }),
        ], [makeProject({ areaId: 'work' })]);
        data.areas = ['work', 'home', 'empty'].map((id, order) => ({ id, name: id, order,
            createdAt: '2026-01-01T08:00:00.000Z', updatedAt: '2026-01-01T08:00:00.000Z' }));
        data.settings.filters = { areaIds: ['work'] };
        const selected = buildDesktopWidgetPayload(data, 'en', false);
        expect(selected.items.map((item) => item.id)).toEqual(['direct', 'inherited']);
        expect(selected.focusedCount).toBe(3);
        data.settings.filters = { areaIds: ['empty'] };
        expect(buildDesktopWidgetPayload(data, 'en', false)).toMatchObject({ items: [], focusedCount: 3 });
        data.settings.filters = {};
        expect(buildDesktopWidgetPayload(data, 'en', false).items.map((item) => item.id)).toEqual(['direct', 'inherited', 'home']);
    });

    it('reports the empty state with no actionable tasks', () => {
        const payload = buildDesktopWidgetPayload(makeData([]), 'en', false);
        expect(payload.items).toEqual([]);
        expect(payload.subtitle).toContain('0');
        expect(payload.emptyMessage).toBeTruthy();
        expect(payload.focusedCount).toBe(0);
    });

    it('excludes deleted, done, and archived tasks; inbox tasks count but do not appear in the list', () => {
        const data = makeData([
            makeTask({ id: 'a', status: 'next' }),
            makeTask({ id: 'b', status: 'done' }),
            makeTask({ id: 'c', status: 'archived' }),
            makeTask({ id: 'd', status: 'inbox', deletedAt: '2026-01-02T00:00:00.000Z' }),
            makeTask({ id: 'e', status: 'inbox' }),
        ]);
        const payload = buildDesktopWidgetPayload(data, 'en', false);
        expect(payload.items.map((item) => item.id)).toEqual(['a']);
        expect(payload.subtitle).toContain('1');
    });

    it('puts starred tasks first, ahead of other actionable next tasks', () => {
        const data = makeData([
            makeTask({ id: 'plain-next', status: 'next', title: 'Plain next' }),
            makeTask({ id: 'starred', status: 'next', title: 'Starred', isFocusedToday: true }),
        ]);
        const payload = buildDesktopWidgetPayload(data, 'en', false);
        expect(payload.items.map((item) => item.id)).toEqual(['starred', 'plain-next']);
        expect(payload.focusedCount).toBe(1);
    });

    it('blocks non-first steps of a sequential project', () => {
        const project = makeProject({ id: 'seq-project', isSequential: true });
        const data = makeData(
            [
                makeTask({ id: 'step-1', status: 'next', projectId: 'seq-project', order: 0 }),
                makeTask({ id: 'step-2', status: 'next', projectId: 'seq-project', order: 1 }),
            ],
            [project],
        );
        const payload = buildDesktopWidgetPayload(data, 'en', false);
        expect(payload.items.map((item) => item.id)).toEqual(['step-1']);
    });

    it('gives the sequential project slot to the later step that is due today', () => {


        const project = makeProject({ id: 'seq-project', isSequential: true });
        const dueToday = new Date();
        dueToday.setHours(17, 0, 0, 0);
        const data = makeData(
            [
                makeTask({ id: 'step-1', status: 'next', projectId: 'seq-project', order: 0 }),
                makeTask({
                    id: 'step-3',
                    status: 'next',
                    projectId: 'seq-project',
                    order: 2,
                    dueDate: dueToday.toISOString(),
                }),
            ],
            [project],
        );
        const payload = buildDesktopWidgetPayload(data, 'en', false);
        expect(payload.items.map((item) => item.id)).toEqual(['step-3']);
    });

    it('caps the item list at DESKTOP_WIDGET_MAX_ITEMS', () => {
        const tasks = Array.from({ length: DESKTOP_WIDGET_MAX_ITEMS + 5 }, (_, index) =>
            makeTask({ id: `task-${index}`, status: 'next' }));
        const payload = buildDesktopWidgetPayload(makeData(tasks), 'en', false);
        expect(payload.items).toHaveLength(DESKTOP_WIDGET_MAX_ITEMS);
        expect(payload.subtitle).toContain('+5');
    });

    it('resolves the dark palette from the system scheme when theme is "system"', () => {
        const light = buildDesktopWidgetPayload(makeData([]), 'en', false);
        const dark = buildDesktopWidgetPayload(makeData([]), 'en', true);
        expect(light.palette.background).not.toBe(dark.palette.background);
    });

    it('resolves a fixed dark palette for an explicit dark theme regardless of system scheme', () => {
        const data: AppData = { ...makeData([]), settings: { theme: 'dark' } };
        const payload = buildDesktopWidgetPayload(data, 'en', false);
        expect(payload.themeMode).toBe('dark');
        expect(payload.palette.text).toBe('#F9FAFB');
    });

    it('resolves named preset palettes such as catppuccin-macchiato', () => {
        const data: AppData = { ...makeData([]), settings: { theme: 'catppuccin-macchiato' } };
        const payload = buildDesktopWidgetPayload(data, 'en', false);
        expect(payload.palette.background).toBe('#24273A');
        expect(payload.palette.card).toBe('#363A4F');
        expect(payload.palette.accent).toBe('#C6A0F6');
        expect(payload.palette.onAccent).toBe('#24273A');
    });
});
