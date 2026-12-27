import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getArchivedProjectRow } from './archive-view-model';
import { journalHasPlainChangeTimes } from './journal-change-time';
import { planProjectToSection } from './project-to-section';
import { flushPendingSave, resetForTests, setStorageAdapter, useTaskStore } from './store';
import { changeTimeAfter, withPlainChangeTimes } from './sync-revision';
import type { AppData, Area, Person, Project, Section, Task } from './types';

const CLOCK = '2026-12-26T12:00:00.000Z';
const CREATED = '2026-12-01T08:00:00.000Z';
const SEEN = '2026-12-27T12:00:00.000Z';
const NEXT = '2026-12-27T12:00:00.001Z';

describe('changeTimeAfter', () => {
    it('keeps the clock when the clock is later than every change the device has seen', () => {
        expect(changeTimeAfter(CLOCK)).toBe(CLOCK);
        expect(changeTimeAfter(CLOCK, undefined, { updatedAt: CREATED })).toBe(CLOCK);
    });

    it('gives two changes of one save the same time, as v1.4.1 did, so an unfinished save stays valid', () => {
        expect(changeTimeAfter(CLOCK, { updatedAt: CLOCK })).toBe(CLOCK);
    });

    it('is one millisecond after the newest edit, delete or purge that is later than the clock', () => {
        expect(changeTimeAfter(CLOCK, { updatedAt: CREATED, deletedAt: SEEN })).toBe(NEXT);
        expect(changeTimeAfter(CLOCK, { updatedAt: CREATED }, [{ updatedAt: CREATED, purgedAt: SEEN }])).toBe(NEXT);
    });

    it('ignores times it cannot read and never passes the last year that the format holds', () => {
        expect(changeTimeAfter(CLOCK, { updatedAt: 'not a time' })).toBe(CLOCK);
        expect(changeTimeAfter(CLOCK, { updatedAt: '9999-12-31T23:59:59.999Z' })).toBe(CLOCK);
    });

    it('keeps the clock while a journal of an older version is finished', async () => {
        await withPlainChangeTimes(async () => {
            await Promise.resolve();
            expect(changeTimeAfter(CLOCK, { updatedAt: SEEN })).toBe(CLOCK);
        });
        expect(changeTimeAfter(CLOCK, { updatedAt: SEEN })).toBe(NEXT);
    });
});

describe('journalHasPlainChangeTimes', () => {
    const journal = (updatedAt: string) => [JSON.stringify({ prepared: { effect: {
        before: { id: 'task', rev: 4, updatedAt: SEEN }, after: { id: 'task', rev: 5, updatedAt } } } })];

    it('finds a saved change that is older than the row it changes', () => {
        expect(journalHasPlainChangeTimes(journal(CLOCK))).toBe(true);
        expect(journalHasPlainChangeTimes(journal(NEXT))).toBe(false);
        expect(journalHasPlainChangeTimes(['{"updatedAt":'])).toBe(false);
    });
});

const stamp = { rev: 3, revBy: 'other-device', createdAt: CREATED, updatedAt: SEEN };
const task = (id: string, extra: Partial<Task> = {}): Task => ({
    id, title: id, status: 'next', tags: [], contexts: [], ...stamp, ...extra });
const seed = (): AppData => ({
    tasks: [task('task'), task('child', { projectId: 'project', sectionId: 'section' }), task('trashed', { deletedAt: CREATED })],
    projects: [{ id: 'project', title: 'project', status: 'active', color: '#111111', order: 0, tagIds: [], areaId: 'area', ...stamp } as Project],
    sections: [{ id: 'section', projectId: 'project', title: 'section', order: 0, ...stamp } as Section],
    areas: [{ id: 'area', name: 'area', color: '#111111', order: 0, ...stamp } as Area],
    people: [{ id: 'person', name: 'Person', ...stamp } as Person],
    settings: { deviceId: 'this-device' },
});

type RowKind = 'Tasks' | 'Projects' | 'Sections' | 'Areas' | 'People';
const row = (kind: RowKind, id: string) => (useTaskStore.getState()[`_all${kind}`] as Array<Task & Project & Section>)
    .find((entry) => entry.id === id)!;

describe('an action on rows whose last change is a day ahead of this clock', () => {
    beforeEach(async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(CLOCK));
        resetForTests();
        useTaskStore.setState({ _allTasks: [], _allProjects: [], _allSections: [], _allAreas: [], _allPeople: [], settings: {},
            lastDataChangeAt: 0 });
        let data = seed();
        setStorageAdapter({ getData: async () => data, saveData: async (next) => { data = structuredClone(next); } });
        await useTaskStore.getState().fetchData({ throwOnError: true });
    });
    afterEach(async () => {
        await flushPendingSave();
        vi.useRealTimers();
        resetForTests();
    });

    const store = () => useTaskStore.getState();
    const actions: Array<[string, () => Promise<unknown>, RowKind, string]> = [
        ['edit a task', () => store().updateTask('task', { title: 'New' }), 'Tasks', 'task'],
        ['complete a task', () => store().updateTask('task', { status: 'done' }), 'Tasks', 'task'],
        ['edit many tasks', () => store().batchUpdateTasks([{ id: 'task', updates: { title: 'New' } }]), 'Tasks', 'task'],
        ['delete a task', () => store().deleteTask('task'), 'Tasks', 'task'],
        ['restore a task', () => store().restoreTask('trashed'), 'Tasks', 'trashed'],
        ['purge a task', () => store().purgeTask('trashed'), 'Tasks', 'trashed'],
        ['edit a project', () => store().updateProject('project', { title: 'New' }), 'Projects', 'project'],
        ['delete a project', () => store().deleteProject('project'), 'Projects', 'project'],
        ['delete a project (section)', () => store().deleteProject('project'), 'Sections', 'section'],
        ['delete a project (task)', () => store().deleteProject('project'), 'Tasks', 'child'],
        ['edit a section', () => store().updateSection('section', { title: 'New' }), 'Sections', 'section'],
        ['delete a section', () => store().deleteSection('section'), 'Sections', 'section'],
        ['edit an area', () => store().updateArea('area', { color: '#222222' }), 'Areas', 'area'],
        ['delete an area', () => store().deleteArea('area'), 'Areas', 'area'],
        ['edit a person', () => store().updatePerson('person', { note: 'New' }), 'People', 'person'],
        ['delete a person', () => store().deletePerson('person'), 'People', 'person'],
    ];

    it.each(actions)('%s: the row gets the next change time', async (_name, act, kind, id) => {
        await act();
        expect(row(kind, id)).toMatchObject({ rev: 4, revBy: 'this-device', updatedAt: NEXT });
    });

    it('shows the real time of a completion, a cancellation, a wait and a delete', async () => {
        await store().updateTask('task', { status: 'waiting' });
        expect(row('Tasks', 'task').waitingSince).toBe(CLOCK);
        await store().updateTask('task', { status: 'done' });
        expect(row('Tasks', 'task').completedAt).toBe(CLOCK);
        await store().updateTask('task', { status: 'archived', cancelledAt: CLOCK });
        expect(row('Tasks', 'task')).toMatchObject({ archivedAt: CLOCK, cancelledAt: CLOCK });
        await store().deleteTask('task');
        expect(row('Tasks', 'task').deletedAt).toBe(CLOCK);
        await store().deleteProject('project');
        expect(row('Projects', 'project').deletedAt).toBe(CLOCK);
    });

    it('computes the next occurrence of a repeating task from the real time', async () => {
        await store().updateTask('task', { recurrence: { rule: 'daily', strategy: 'fluid' }, dueDate: '2026-12-26' });
        await store().updateTask('task', { status: 'done' });
        const next = store()._allTasks.find((entry) => !['task', 'child', 'trashed'].includes(entry.id))!;
        expect(next).toMatchObject({ dueDate: '2026-12-27', createdAt: CLOCK, updatedAt: CLOCK });
    });

    it('restores the tasks and sections of an archived project', async () => {
        await store().updateProject('project', { status: 'archived' });
        expect(row('Tasks', 'child')).toMatchObject({ status: 'done', completedAt: CLOCK, archivedAt: CLOCK, updatedAt: NEXT });
        expect(row('Sections', 'section').deletedAt).toBeTruthy();
        await store().updateProject('project', { status: 'active' });
        expect(row('Tasks', 'child')).toMatchObject({ status: 'next' });
        expect(row('Tasks', 'child').completedAt).toBeUndefined();
        expect(row('Sections', 'section').deletedAt).toBeUndefined();
    });

    it('restores the sections of a deleted project', async () => {
        await store().deleteProject('project');
        await store().restoreProject('project');
        expect(row('Projects', 'project').deletedAt).toBeUndefined();
        expect(row('Sections', 'section').deletedAt).toBeUndefined();
    });

    it('purges a project and its sections with one time that later cleanups keep', async () => {
        await store().deleteProject('project');
        await store().purgeProject('project');
        const project = row('Projects', 'project');
        expect(project.purgedAt).toBe(project.updatedAt);
        expect(row('Sections', 'section')).toMatchObject({ deletedAt: project.purgedAt, updatedAt: project.purgedAt });
        expect(Date.parse(project.purgedAt!)).toBeGreaterThan(Date.parse(NEXT));
    });

    it('shows the real date of an archived project, also after a later edit', async () => {
        await store().updateProject('project', { status: 'archived' });
        await store().updateProject('project', { title: 'New' });
        const { dateLabel } = getArchivedProjectRow(row('Projects', 'project'), (value) => String(value), new Map(), 'none');
        expect(dateLabel).toBe(CLOCK);
    });

    it('undoes a project that became a section', async () => {
        await store().deleteSection('section');
        const target = await store().addProject('Target', '#333333');
        const planned = planProjectToSection(store(), 'project', target!.id, 'project', 'new-section', CLOCK, 'this-device', null);
        if (!planned.ok) throw new Error(planned.reason);
        const converted = await store().convertProjectToSection(planned.command);
        if (!converted.success) throw new Error(converted.reason);
        expect(await store().undoProjectToSection(converted.receipt)).toMatchObject({ success: true });
    });
});
