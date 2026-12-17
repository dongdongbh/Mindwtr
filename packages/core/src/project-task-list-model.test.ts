import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
    buildProjectTaskListModel,
    getProjectDetailTaskListOptions,
    getProjectSyntheticSectionIds,
    selectProjectTaskListTasks,
    type ProjectTaskListItem,
    type ProjectTaskListModelInput,
} from './project-task-list-model';
import { getProjectSectionsForView, getSequentialProjectTaskCues } from './project-utils';
import { selectVisibleTasks } from './store-helpers';
import type { Project, Section, Task, TaskSortBy } from './types';

type Scenario = { name: string; projectId: string; showCompletedTasks: boolean; sortBy: TaskSortBy; expandCompleted?: boolean };
const fixture = JSON.parse(
    readFileSync(new URL('./project-task-list-parity.fixtures.json', import.meta.url), 'utf8'),
) as {
    projects: Project[];
    sections: Section[];
    tasks: Task[];
    translations: Record<string, string>;
    scenarios: Scenario[];
    mobileSnapshot: Record<string, unknown[]>;
};
const t = (key: string) => fixture.translations[key] ?? key;
const visibleSections = fixture.sections.filter((section) => !section.deletedAt);


const buildLikeMobile = (scenario: Scenario, overrides: Partial<ProjectTaskListModelInput> = {}) => {
    const project = fixture.projects.find(({ id }) => id === scenario.projectId)!;
    const options = getProjectDetailTaskListOptions(project, scenario.showCompletedTasks);
    const projectTasks = fixture.tasks.filter((task) => task.projectId === project.id && !task.deletedAt);
    const model = buildProjectTaskListModel({
        project: { id: project.id, status: options.readOnly ? 'archived' : 'active', tagIds: project.tagIds },
        tasks: selectProjectTaskListTasks(projectTasks, {
            projectId: project.id,
            statusFilter: 'all',
            includeArchived: options.includeArchived,
            includeDone: options.includeDone,
        }),
        visibleTasks: selectVisibleTasks(fixture.tasks),
        sections: visibleSections,
        allSections: fixture.sections,
        statusFilter: 'all',
        criteria: {},
        searchQuery: '',
        sortBy: scenario.sortBy,
        projectOrder: options.enableProjectReorder,
        reorderMode: false,
        groupCompletedTasksLast: options.groupCompletedTasksLast,
        completedCollapsed: !scenario.expandCompleted,
        t,
        ...overrides,
    });
    const cues = scenario.sortBy === 'default'
        ? getSequentialProjectTaskCues(project, projectTasks, getProjectSectionsForView(project, visibleSections, fixture.sections))
        : new Map();
    return { model, cues };
};

const shape = (items: ProjectTaskListItem[], cues: Map<string, string>) => items.map((item) => (item.type === 'section'
    ? {
        type: 'section', id: item.id, title: item.title, count: item.count,
        muted: item.muted ?? null, collapsible: item.collapsible ?? null, collapsed: item.collapsed ?? null,
    }
    : {
        type: 'task', id: item.task.id,
        reorderSectionId: item.reorderSectionId === undefined ? 'undefined' : item.reorderSectionId,
        sequenceCue: cues.get(item.task.id) ?? null,
    }));

const scenario = (name: string) => fixture.scenarios.find((candidate) => candidate.name === name)!;

describe('project task list model', () => {
    it.each(fixture.scenarios.map((item) => [item.name, item] as const))(
        'matches the frozen list with the #1401 reference-sort and #1631 sectioned-completed updates: %s',
        (name, item) => {
            const { model, cues } = buildLikeMobile(item);

            let expected = fixture.mobileSnapshot[name];
            if (name === 'live-sorted-title') {
                expected = expected.map((row) => {
                    const entry = row as { id?: string };
                    if (entry.id === 'live-ref') return { ...entry, id: 'loose-ref-tag' };
                    if (entry.id === 'loose-ref-tag') return { ...entry, id: 'live-ref' };
                    return row;
                });
            } else if (name === 'live-show-completed' || name === 'live-show-completed-expanded') {
                const base = fixture.mobileSnapshot['live-default'].map((row) => {
                    const entry = row as { type?: string; id?: string; count?: number };
                    if (entry.type === 'section' && entry.id === 'sec-a') return { ...entry, count: 3 };
                    if (entry.type === 'section' && entry.id === 'no-section') return { ...entry, count: 8 };
                    return row;
                });
                const withSectionDone: unknown[] = [];
                for (const row of base) {
                    withSectionDone.push(row);
                    const entry = row as { type?: string; id?: string };
                    if (entry.type === 'task' && entry.id === 'live-a2') {
                        withSectionDone.push({ type: 'task', id: 'live-done1', reorderSectionId: 'sec-a', sequenceCue: null });
                    } else if (entry.type === 'task' && entry.id === 'live-tie-y') {
                        withSectionDone.push(
                            { type: 'task', id: 'live-done2', reorderSectionId: null, sequenceCue: null },
                            { type: 'task', id: 'live-archived', reorderSectionId: null, sequenceCue: null },
                        );
                    }
                }
                expected = withSectionDone;
            }
            expect(shape(model.items, cues)).toEqual(expected);
        },
    );

    it('keeps empty sections as drop targets and hides the Reference pile in reorder mode', () => {
        const { model } = buildLikeMobile(scenario('live-default'), { reorderMode: true });
        const sectionIds = model.items.flatMap((item) => (item.type === 'section' ? [item.id] : []));
        expect(sectionIds).toEqual(['sec-a', 'sec-empty', 'sec-b', 'no-section']);
        expect(model.sections.map(({ id }) => id)).toEqual(['sec-a', 'sec-empty', 'sec-b']);
    });

    it('allocates synthetic IDs around real stored section IDs without changing those IDs', () => {
        const base = buildLikeMobile(scenario('live-default'));
        const project = fixture.projects.find(({ id }) => id === 'p-live')!;
        const collisions = ['no-section', 'project-completed-tasks', 'project-reference-tasks'];
        const sections = collisions.map((id, order): Section => ({ ...visibleSections[0], id, projectId: project.id, order }));
        const real = fixture.tasks.find((row) => row.projectId === project.id && !row.deletedAt)!;
        const loose = { ...real, id: 'collision-loose', sectionId: undefined, status: 'next' as const };
        const done = { ...real, id: 'collision-done', sectionId: undefined, status: 'done' as const };
        const ref = { ...real, id: 'collision-ref', sectionId: undefined, status: 'reference' as const };
        const model = buildLikeMobile(scenario('live-default'), {
            sections, allSections: sections,
            tasks: [{ ...real, id: 'collision-real', sectionId: 'no-section', status: 'next' }, loose, done],
            visibleTasks: [ref], groupCompletedTasksLast: true, completedCollapsed: false,
        }).model;
        expect(base.model.items.length).toBeGreaterThan(0);
        expect(model.sections.map((row) => row.id)).toEqual(collisions);
        expect(getProjectSyntheticSectionIds(sections).completed).toBe('project-completed-tasks:1');
        expect(model.items.flatMap((item) => item.type === 'section' ? [[item.id, item.synthetic ?? 'real']] : []))
            .toEqual([['no-section', 'real'], ['no-section:1', 'none'], ['project-reference-tasks:1', 'reference']]);
    });

    it('places completed items at the bottom of their corresponding section in sectioned parallel projects (#1631)', () => {
        const base = fixture.tasks.find((task) => task.projectId === 'p-live' && task.status === 'next')!;
        const secDoneOnly: Section = { ...visibleSections[0], id: 'sec-done-only', projectId: 'p-live', title: 'Mom', order: 0 };
        const secMixed: Section = { ...visibleSections[0], id: 'sec-mixed', projectId: 'p-live', title: 'Dad', order: 1 };
        const tasks: Task[] = [
            { ...base, id: 'mom-done-old', title: 'Book', status: 'done', sectionId: secDoneOnly.id, order: 0, completedAt: '2026-10-20' },
            { ...base, id: 'mom-done-new', title: 'Scarf', status: 'done', sectionId: secDoneOnly.id, order: 1, completedAt: '2026-10-22' },
            { ...base, id: 'dad-done', title: 'Mug', status: 'done', sectionId: secMixed.id, order: 0, completedAt: '2026-10-21' },
            { ...base, id: 'dad-active', title: 'Watch', status: 'next', sectionId: secMixed.id, order: 1 },
            { ...base, id: 'loose-done', title: 'Tape', status: 'done', sectionId: undefined, order: 0, completedAt: '2026-10-23' },
        ];
        const { model: defaultModel } = buildLikeMobile(scenario('live-show-completed'), {
            sections: [secDoneOnly, secMixed], allSections: [secDoneOnly, secMixed], tasks, visibleTasks: [],
        });
        expect(defaultModel.items.map((item) => (item.type === 'section' ? `#${item.id}:${item.count}` : item.task.id))).toEqual([
            '#sec-done-only:2', 'mom-done-new', 'mom-done-old',
            '#sec-mixed:2', 'dad-active', 'dad-done',
            '#no-section:1', 'loose-done',
        ]);
        const { model: titleModel } = buildLikeMobile(scenario('live-show-completed'), {
            sections: [secDoneOnly, secMixed], allSections: [secDoneOnly, secMixed], tasks, visibleTasks: [], sortBy: 'title',
        });
        expect(titleModel.items.map((item) => (item.type === 'section' ? `#${item.id}:${item.count}` : item.task.id))).toEqual([
            '#sec-done-only:2', 'mom-done-old', 'mom-done-new',
            '#sec-mixed:2', 'dad-active', 'dad-done',
            '#no-section:1', 'loose-done',
        ]);
    });

    it('names the Completed group Completed / Cancelled while it holds a cancelled task (#1691)', () => {
        const base = fixture.tasks.find((task) => task.projectId === 'p-live' && task.status === 'next')!;
        const words: Record<string, string> = { 'list.done': 'Completed', 'task.cancelled': 'Cancelled' };
        const completedTitle = (tasks: Task[]) => buildLikeMobile(scenario('live-show-completed'), {
            sections: [], allSections: [], tasks, visibleTasks: [], t: (key) => words[key] ?? key,
        }).model.items.find((item) => item.type === 'section' && item.synthetic === 'completed');
        const open = { ...base, id: 'open', sectionId: undefined };
        const done = { ...base, id: 'done', status: 'done' as const, sectionId: undefined, completedAt: '2026-10-20' };
        const cancelled = { ...base, id: 'cancelled', status: 'archived' as const, sectionId: undefined, cancelledAt: '2026-10-21T00:00:00.000Z' };
        const archived = { ...base, id: 'archived', status: 'archived' as const, sectionId: undefined };
        expect(completedTitle([open, done, cancelled])).toMatchObject({ title: 'Completed / Cancelled', count: 2 });
        expect(completedTitle([open, cancelled])).toMatchObject({ title: 'Completed / Cancelled', count: 1 });
        expect(completedTitle([open, done, archived])).toMatchObject({ title: 'Completed', count: 2 });
    });

    it.each([
        ['default', ['ref-z', 'ref-a', 'ref-m']],
        ['title', ['ref-a', 'ref-m', 'ref-z']],
        ['due', ['ref-m', 'ref-z', 'ref-a']],
    ] as const)('applies %s sort to direct and tag-matched references without changing stored order', (sortBy, expected) => {
        const base = fixture.tasks.find((task) => task.status === 'reference')!;
        const references: Task[] = [
            { ...base, id: 'ref-z', title: 'Zulu', status: 'reference', projectId: 'p-live', tags: [], order: 1, dueDate: '2026-10-20' },
            { ...base, id: 'ref-a', title: 'Alpha', status: 'reference', projectId: 'p-live', tags: [], order: 2, dueDate: '2026-10-21' },
            { ...base, id: 'ref-m', title: 'Mike', status: 'reference', projectId: 'other', tags: ['shared'], order: 3, dueDate: '2026-10-19' },
        ];
        const visibleTasks = [
            ...references,
            { ...references[0], id: 'excluded', projectId: 'other' },
            { ...references[1], id: 'deleted', deletedAt: '2026-10-18T00:00:00Z' },
        ];
        const before = JSON.stringify(visibleTasks);
        const { model } = buildLikeMobile(scenario('live-default'), {
            project: { id: 'p-live', status: 'active', tagIds: ['shared'] },
            visibleTasks, sortBy,
        });
        const referenceRows = model.items.flatMap((item) => item.type === 'task' && item.task.status === 'reference' ? [item.task.id] : []);
        expect(referenceRows).toEqual(expected);
        expect(JSON.stringify(visibleTasks)).toBe(before);
    });

    it('applies the search box to the list and the Reference pile alike', () => {
        const { model } = buildLikeMobile(scenario('live-default'), { searchQuery: 'guide' });
        expect(model.items.map((item) => (item.type === 'section' ? `#${item.id}` : item.task.id)))
            .toEqual(['#project-reference-tasks', 'live-ref']);
        expect(model.orderedTasks).toEqual([]);
    });

    it.each([
        ['default', ['archived-m', 'done-z', 'done-a-new', 'done-a-old']],
        ['title', ['done-a-old', 'done-a-new', 'archived-m', 'done-z']],
        ['due', ['done-a-new', 'archived-m', 'done-z', 'done-a-old']],
    ] as const)('applies %s sort and its tie order to the expanded Completed pile', (sortBy, expected) => {
        const base = fixture.tasks.find((task) => task.status === 'done')!;
        const tasks: Task[] = [
            { ...base, id: 'done-z', title: 'Zulu', completedAt: '2026-10-23', createdAt: '2026-10-02', dueDate: '2026-10-20' },
            { ...base, id: 'done-a-new', title: 'Alpha', completedAt: '2026-10-22', createdAt: '2026-10-03', dueDate: '2026-10-19' },
            { ...base, id: 'done-a-old', title: 'Alpha', completedAt: '2026-10-21', createdAt: '2026-10-01', dueDate: '2026-10-21' },
            { ...base, id: 'archived-m', title: 'Mike', status: 'archived', completedAt: '2026-10-23', createdAt: '2026-10-01', dueDate: '2026-10-20' },
        ];
        const before = JSON.stringify(tasks);
        const { model } = buildLikeMobile(scenario('live-default'), {
            tasks, visibleTasks: [], sections: [], allSections: [], sortBy,
            groupCompletedTasksLast: true, completedCollapsed: false,
        });
        expect(model.items.flatMap((item) => item.type === 'task' ? [item.task.id] : [])).toEqual(expected);
        expect(JSON.stringify(tasks)).toBe(before);
    });

    it('keeps only the requested status and the caller visibility rule', () => {
        const projectTasks = fixture.tasks.filter((task) => task.projectId === 'p-live');
        const ids = (tasks: Task[]) => tasks.map(({ id }) => id).sort();
        expect(ids(selectProjectTaskListTasks(projectTasks, {
            projectId: 'p-live', statusFilter: 'waiting', includeArchived: true, includeDone: true,
        }))).toEqual(['live-a2']);
        expect(ids(selectProjectTaskListTasks(projectTasks, {
            projectId: 'p-live', statusFilter: 'all', includeArchived: false, includeDone: false,
            isVisible: (task) => task.sectionId !== 'sec-a',
        }))).toEqual(['live-b1', 'live-deleted-sec', 'live-missing', 'live-someday', 'live-tie-x', 'live-tie-y', 'live-u1']);
    });
});
