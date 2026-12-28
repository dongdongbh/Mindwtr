import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DONE_AXES, FOCUS_AXES, REFERENCE_AXES, SOMEDAY_AXES } from '../components/views/list/next-grouping';


const legacyAcceptedNextGroupBy = (value: unknown): boolean => (
    value === 'none'
    || value === 'context'
    || value === 'area'
    || value === 'project'
    || value === 'energy'
    || value === 'priority'
    || value === 'person'
    || value === 'tag'
);

const legacyAcceptedReferenceGroupBy = (value: unknown): boolean => (
    value === 'none'
    || value === 'context'
    || value === 'area'
    || value === 'project'
    || value === 'tag'
);

async function hydrate(stored: Record<string, unknown>) {
    window.localStorage.clear();
    vi.resetModules();
    window.localStorage.setItem('mindwtr:list-options:v1', JSON.stringify(stored));
    const { useUiStore } = await import('./ui-store');
    return useUiStore.getState().listOptions;
}

describe('useUiStore list options', () => {
    beforeEach(() => {
        window.localStorage.clear();
        vi.resetModules();
    });

    it('hydrates persisted Focus/list view options', async () => {
        window.localStorage.setItem('mindwtr:list-options:v1', JSON.stringify({
            showDetails: true,
            nextGroupBy: 'project',
            referenceGroupBy: 'context',
            focusTop3Only: true,
        }));

        const { useUiStore } = await import('./ui-store');

        expect(useUiStore.getState().listOptions).toEqual({
            showDetails: true,


            focusGroupBy: 'project',
            inboxGroupBy: 'project',
            nextGroupBy: 'project',
            waitingGroupBy: 'project',
            somedayGroupBy: 'project',
            referenceGroupBy: 'context',


            doneGroupBy: 'none',
            archivedGroupBy: 'none',
        });
    });

    it('persists Focus/list view options on change', async () => {
        const { LIST_OPTIONS_STORAGE_KEY, useUiStore } = await import('./ui-store');

        useUiStore.getState().setListOptions({
            showDetails: true,
            focusGroupBy: 'energy',
            inboxGroupBy: 'context',
            nextGroupBy: 'project',
            waitingGroupBy: 'person',
            somedayGroupBy: 'area',
            referenceGroupBy: 'tag',
            doneGroupBy: 'completedDate',
            doneSortBy: 'completed',
            archivedGroupBy: 'project',
            archivedSortBy: 'completed',
        });

        expect(JSON.parse(window.localStorage.getItem(LIST_OPTIONS_STORAGE_KEY) || '{}')).toEqual({
            showDetails: true,
            focusGroupBy: 'energy',
            inboxGroupBy: 'context',
            nextGroupBy: 'project',
            waitingGroupBy: 'person',
            somedayGroupBy: 'area',
            referenceGroupBy: 'tag',
            doneGroupBy: 'completedDate',
            doneSortBy: 'completed',
            archivedGroupBy: 'project',
            archivedSortBy: 'completed',
        });
    });

    it('hydrates every axis a shipped build could have persisted', async () => {
        for (const axis of FOCUS_AXES) {
            expect((await hydrate({ nextGroupBy: axis })).nextGroupBy).toBe(axis);
        }
        for (const axis of REFERENCE_AXES) {
            expect((await hydrate({ referenceGroupBy: axis })).referenceGroupBy).toBe(axis);
        }
        for (const axis of DONE_AXES) {
            expect((await hydrate({ doneGroupBy: axis })).doneGroupBy).toBe(axis);
        }
        for (const axis of SOMEDAY_AXES) {
            expect((await hydrate({ somedayGroupBy: axis })).somedayGroupBy).toBe(axis);
        }


    }, 20000);

    it('accepts exactly what the pre-roster === chains accepted', () => {
        const candidates: unknown[] = [
            'none', 'context', 'area', 'project', 'tag', 'energy', 'priority', 'person',
            'status', 'due', '', ' none', 'NONE', null, undefined, 0, 1, true, [], {}, ['none'],
        ];

        for (const candidate of candidates) {
            expect([candidate, FOCUS_AXES.includes(candidate as never)])
                .toEqual([candidate, legacyAcceptedNextGroupBy(candidate)]);
            expect([candidate, REFERENCE_AXES.includes(candidate as never)])
                .toEqual([candidate, legacyAcceptedReferenceGroupBy(candidate)]);
        }
    });

    it('falls back for a stored axis outside the roster', async () => {
        const options = await hydrate({ nextGroupBy: 'status', referenceGroupBy: 'energy' });

        expect(options.nextGroupBy).toBe('none');
        expect(options.referenceGroupBy).toBe('area');
    });

    it('falls back for a stored Due date group in Reference only', async () => {
        expect(await hydrate({ nextGroupBy: 'dueDate', referenceGroupBy: 'dueDate' })).toMatchObject({ nextGroupBy: 'dueDate', referenceGroupBy: 'area' });
    });
});

describe('useUiStore per-view grouping axes (#1063)', () => {
    beforeEach(() => {
        window.localStorage.clear();
        vi.resetModules();
    });

    it('round-trips a separate axis per list', async () => {
        const options = await hydrate({
            focusGroupBy: 'energy',
            inboxGroupBy: 'context',
            nextGroupBy: 'project',
            waitingGroupBy: 'person',
            somedayGroupBy: 'area',
        });

        expect(options).toMatchObject({
            focusGroupBy: 'energy',
            inboxGroupBy: 'context',
            nextGroupBy: 'project',
            waitingGroupBy: 'person',
            somedayGroupBy: 'area',
        });
    });

    it('round-trips the Someday section axis without replacing the project axis', async () => {
        expect(SOMEDAY_AXES).toContain('project');
        expect((await hydrate({ somedayGroupBy: 'viewSection' })).somedayGroupBy).toBe('viewSection');
    });


    it('seeds every new axis from the legacy shared key', async () => {
        const options = await hydrate({ nextGroupBy: 'project' });

        expect(options.focusGroupBy).toBe('project');
        expect(options.inboxGroupBy).toBe('project');
        expect(options.nextGroupBy).toBe('project');
        expect(options.waitingGroupBy).toBe('project');
        expect(options.somedayGroupBy).toBe('project');
    });

    it('falls back to the default for a new axis outside the roster', async () => {
        const options = await hydrate({ nextGroupBy: 'project', inboxGroupBy: 'status' });

        expect(options.inboxGroupBy).toBe('none');
        expect(options.nextGroupBy).toBe('project');
    });
});

describe('useUiStore project layouts (#1019)', () => {
    beforeEach(() => {
        window.localStorage.clear();
        vi.resetModules();
    });

    it('hydrates the per-project layout and drops entries it does not recognize', async () => {
        window.localStorage.setItem('mindwtr:project-layouts:v1', JSON.stringify({
            'project-1': 'columns',
            'project-2': 'list',
            'project-3': 'kanban',
            'project-4': 7,
        }));

        const { useUiStore } = await import('./ui-store');

        expect(useUiStore.getState().projectLayouts).toEqual({
            'project-1': 'columns',
            'project-2': 'list',
        });
    });

    it('persists a layout change without disturbing other projects', async () => {
        window.localStorage.setItem('mindwtr:project-layouts:v1', JSON.stringify({ 'project-1': 'columns' }));
        const { PROJECT_LAYOUTS_STORAGE_KEY, useUiStore } = await import('./ui-store');

        useUiStore.getState().setProjectLayout('project-2', 'columns');

        expect(JSON.parse(window.localStorage.getItem(PROJECT_LAYOUTS_STORAGE_KEY) || '{}')).toEqual({
            'project-1': 'columns',
            'project-2': 'columns',
        });
    });

    it('prunes an unknown project id once the store has real project data (#U8)', async () => {
        window.localStorage.setItem('mindwtr:project-layouts:v1', JSON.stringify({
            'known-project': 'list',
            'deleted-project': 'columns',
        }));
        const { PROJECT_LAYOUTS_STORAGE_KEY, useUiStore } = await import('./ui-store');
        const { useTaskStore } = await import('@mindwtr/core');
        useTaskStore.setState({ _allProjects: [{ id: 'known-project' }] as never });

        useUiStore.getState().setProjectLayout('known-project', 'columns');

        expect(useUiStore.getState().projectLayouts).toEqual({ 'known-project': 'columns' });
        expect(JSON.parse(window.localStorage.getItem(PROJECT_LAYOUTS_STORAGE_KEY) || '{}')).toEqual({
            'known-project': 'columns',
        });
    });

    it('does not prune anything before the store has loaded real project data', async () => {
        window.localStorage.setItem('mindwtr:project-layouts:v1', JSON.stringify({ 'orphan-project': 'columns' }));
        const { PROJECT_LAYOUTS_STORAGE_KEY, useUiStore } = await import('./ui-store');

        useUiStore.getState().setProjectLayout('another-project', 'list');

        expect(JSON.parse(window.localStorage.getItem(PROJECT_LAYOUTS_STORAGE_KEY) || '{}')).toEqual({
            'orphan-project': 'columns',
            'another-project': 'list',
        });
    });
});

describe('useUiStore open project notes (#1681)', () => {
    beforeEach(() => {
        window.localStorage.clear();
        vi.resetModules();
    });

    it('hydrates only string project ids', async () => {
        window.localStorage.setItem('mindwtr:open-project-notes:v1', JSON.stringify(['project-1', 7, null, 'project-2']));

        const { useUiStore } = await import('./ui-store');

        expect(useUiStore.getState().openProjectNotes).toEqual(['project-1', 'project-2']);
    });

    it('treats corrupt stored data as nothing remembered', async () => {
        window.localStorage.setItem('mindwtr:open-project-notes:v1', '{not json');

        const { useUiStore } = await import('./ui-store');

        expect(useUiStore.getState().openProjectNotes).toEqual([]);
    });

    it('remembers open notes per project and forgets a project when its notes collapse', async () => {
        const { OPEN_PROJECT_NOTES_STORAGE_KEY, useUiStore } = await import('./ui-store');

        useUiStore.getState().setProjectNotesOpen('project-1', true);
        useUiStore.getState().setProjectNotesOpen('project-2', true);
        useUiStore.getState().setProjectNotesOpen('project-1', false);

        expect(useUiStore.getState().openProjectNotes).toEqual(['project-2']);
        expect(JSON.parse(window.localStorage.getItem(OPEN_PROJECT_NOTES_STORAGE_KEY) || '[]')).toEqual(['project-2']);
    });

    it('prunes deleted and missing projects once the store has real project data', async () => {
        window.localStorage.setItem('mindwtr:open-project-notes:v1', JSON.stringify(['gone', 'deleted', 'kept']));
        const { OPEN_PROJECT_NOTES_STORAGE_KEY, useUiStore } = await import('./ui-store');
        const { useTaskStore } = await import('@mindwtr/core');
        useTaskStore.setState({
            _allProjects: [{ id: 'kept' }, { id: 'new' }, { id: 'deleted', deletedAt: '2026-12-14T00:00:00.000Z' }] as never,
        });

        useUiStore.getState().setProjectNotesOpen('new', true);

        expect(JSON.parse(window.localStorage.getItem(OPEN_PROJECT_NOTES_STORAGE_KEY) || '[]')).toEqual(['kept', 'new']);
    });

    it('does not prune anything before the store has loaded real project data', async () => {
        window.localStorage.setItem('mindwtr:open-project-notes:v1', JSON.stringify(['orphan-project']));
        const { OPEN_PROJECT_NOTES_STORAGE_KEY, useUiStore } = await import('./ui-store');

        useUiStore.getState().setProjectNotesOpen('another-project', true);

        expect(JSON.parse(window.localStorage.getItem(OPEN_PROJECT_NOTES_STORAGE_KEY) || '[]')).toEqual(['orphan-project', 'another-project']);
    });

    it('keeps only the most recently opened projects', async () => {
        const { MAX_OPEN_PROJECT_NOTES, useUiStore } = await import('./ui-store');
        const ids = Array.from({ length: MAX_OPEN_PROJECT_NOTES + 3 }, (_, index) => `project-${index}`);

        ids.forEach((id) => useUiStore.getState().setProjectNotesOpen(id, true));

        const remembered = useUiStore.getState().openProjectNotes;
        expect(remembered).toHaveLength(MAX_OPEN_PROJECT_NOTES);
        expect(remembered).not.toContain('project-0');
        expect(remembered[remembered.length - 1]).toBe(ids[ids.length - 1]);
    });
});

describe('useUiStore hidden sidebar views', () => {
    it('hydrates only hideable roster ids and persists changes', async () => {
        window.localStorage.clear();
        vi.resetModules();
        window.localStorage.setItem('mindwtr:sidebar:hiddenViews:v1', JSON.stringify(['someday', 'inbox', 42]));
        const { useUiStore } = await import('./ui-store');

        expect(useUiStore.getState().hiddenSidebarViews).toEqual(['someday']);

        useUiStore.getState().setSidebarViewHidden('board', true);
        expect(JSON.parse(window.localStorage.getItem('mindwtr:sidebar:hiddenViews:v1')!)).toEqual(['someday', 'board']);

        useUiStore.getState().setSidebarViewHidden('someday', false);
        expect(useUiStore.getState().hiddenSidebarViews).toEqual(['board']);
    });

    it('keeps Next Actions off until it is turned on, even with a stored hidden list (#1131)', async () => {
        window.localStorage.clear();
        vi.resetModules();
        window.localStorage.setItem('mindwtr:sidebar:hiddenViews:v1', JSON.stringify(['someday']));
        const { useUiStore } = await import('./ui-store');

        expect(useUiStore.getState().shownOptInSidebarViews).toEqual([]);

        useUiStore.getState().setOptInSidebarViewShown('next', true);
        expect(JSON.parse(window.localStorage.getItem('mindwtr:sidebar:shownOptInViews:v1')!)).toEqual(['next']);
        expect(useUiStore.getState().hiddenSidebarViews).toEqual(['someday']);

        vi.resetModules();
        const reloaded = await import('./ui-store');
        expect(reloaded.useUiStore.getState().shownOptInSidebarViews).toEqual(['next']);
    });
});
