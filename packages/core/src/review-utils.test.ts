import { describe, expect, it } from 'vitest';
import {
    buildReviewSteps,
    getAdvancedReviewDate,
    getDailyReviewBuckets,
    getExternalCalendarDaySummaries,
    getReviewOverviewGroups,
    getReviewSequenceBlockedNextIds,
    getReviewOverviewTasks,
    getStaleItems,
    getWeeklyReviewBuckets,
    getWeeklyReviewSummary,
    partitionByReviewDate,
    isTaskDueForReview,
    parseStoredReviewStepSession,
    resolveReviewStepSession,
} from './review-utils';
import type { Area, Project, Section, Task } from './types';

const staleUpdatedAt = '2026-01-01T00:00:00.000Z';
const now = new Date('2026-03-01T00:00:00.000Z');

const createTask = (overrides: Partial<Task> = {}): Task => ({
    id: 'task-1',
    title: 'Future task',
    status: 'next',
    tags: [],
    contexts: [],
    createdAt: staleUpdatedAt,
    updatedAt: staleUpdatedAt,
    ...overrides,
});

const createProject = (overrides: Partial<Project> = {}): Project => ({
    id: 'project-1',
    title: 'Project',
    status: 'active',
    color: '#3B82F6',
    order: 0,
    tagIds: [],
    createdAt: staleUpdatedAt,
    updatedAt: staleUpdatedAt,
    ...overrides,
});

const createArea = (overrides: Partial<Area> = {}): Area => ({
    id: 'area-1',
    name: 'Area',
    color: '#3B82F6',
    order: 0,
    createdAt: staleUpdatedAt,
    updatedAt: staleUpdatedAt,
    ...overrides,
});

describe('Review due queue', () => {
    const reviewNow = new Date(2026, 8, 23, 12);

    it('requires a live actionable task with an explicit due review date', () => {
        for (const status of ['inbox', 'next', 'waiting', 'someday'] as const) {
            expect(isTaskDueForReview(createTask({ status, reviewAt: '2026-09-23' }), reviewNow)).toBe(true);
        }
        for (const status of ['done', 'archived', 'reference'] as const) {
            expect(isTaskDueForReview(createTask({ status, reviewAt: '2026-09-23' }), reviewNow)).toBe(false);
        }
        expect(isTaskDueForReview(createTask({ reviewAt: '2026-09-23', deletedAt: staleUpdatedAt }), reviewNow)).toBe(false);
        expect(isTaskDueForReview(createTask({ reviewAt: '2026-09-23', purgedAt: staleUpdatedAt }), reviewNow)).toBe(false);
        expect(isTaskDueForReview(createTask({ reviewAt: undefined }), reviewNow)).toBe(false);
        expect(isTaskDueForReview(createTask({ reviewAt: '2026-09-24' }), reviewNow)).toBe(false);
        expect(isTaskDueForReview(createTask({ reviewAt: '2026-09-23T11:59:00' }), reviewNow)).toBe(true);
        expect(isTaskDueForReview(createTask({ reviewAt: '2026-09-23T12:01:00' }), reviewNow)).toBe(false);
    });

    it('removes a marked item from due while keeping it in the overview', () => {
        const due = createTask({ id: 'due', reviewAt: '2026-09-23' });
        const future = createTask({ id: 'future', reviewAt: '2026-09-24' });
        const noDate = createTask({ id: 'no-date' });
        expect(getReviewOverviewTasks([due, future, noDate], 'due', reviewNow).map((task) => task.id)).toEqual(['due']);
        const reviewed = { ...due, reviewAt: undefined };
        expect(getReviewOverviewTasks([reviewed, future, noDate], 'due', reviewNow)).toEqual([]);
        expect(getReviewOverviewTasks([reviewed, future, noDate], 'all', reviewNow).map((task) => task.id))
            .toEqual(['due', 'future', 'no-date']);
    });
});

describe('getStaleItems', () => {
    it('includes task and project scheduling dates in stale review snapshots', () => {
        const task = createTask({
            startTime: '2026-01-05T09:00:00.000Z',
            dueDate: '2026-09-05T17:00:00.000Z',
            reviewAt: '2026-02-15T09:00:00.000Z',
        });
        const project = createProject({
            dueDate: '2026-12-01',
            reviewAt: '2026-02-01T09:00:00.000Z',
        });

        const items = getStaleItems([task], [project], 14, now);

        expect(items).toEqual(expect.arrayContaining([
            expect.objectContaining({
                id: 'task-1',
                startTime: task.startTime,
                dueDate: task.dueDate,
                reviewAt: task.reviewAt,
            }),
            expect.objectContaining({
                id: 'project:project-1',
                dueDate: project.dueDate,
                reviewAt: project.reviewAt,
            }),
        ]));
    });

    it('skips tasks explicitly deferred with a future review or start date', () => {
        const futureReview = createTask({ id: 'task-review', reviewAt: '2026-11-01' });
        const futureStart = createTask({ id: 'task-start', startTime: '2026-11-01T09:00:00.000Z' });
        const undated = createTask({ id: 'task-undated' });

        const items = getStaleItems([futureReview, futureStart, undated], [], 14, now);

        expect(items.map((item) => item.id)).toEqual(['task-undated']);
    });

    it('does not treat a future due date as a deferral', () => {
        const task = createTask({ id: 'task-due', dueDate: '2026-11-01' });

        const items = getStaleItems([task], [], 14, now);

        expect(items.map((item) => item.id)).toEqual(['task-due']);
    });

    it('skips projects explicitly deferred with a future review date', () => {
        const deferred = createProject({ id: 'project-deferred', reviewAt: '2026-11-01' });
        const undated = createProject({ id: 'project-undated' });

        const items = getStaleItems([], [deferred, undated], 14, now);

        expect(items.map((item) => item.id)).toEqual(['project:project-undated']);
    });
});

describe('getWeeklyReviewSummary', () => {
    const freshUpdatedAt = '2026-02-28T00:00:00.000Z';

    it('counts inbox items but excludes deleted and archived-project tasks', () => {
        const activeProject = createProject({ id: 'p-active', status: 'active' });
        const archivedProject = createProject({ id: 'p-archived', status: 'archived' });
        const tasks = [
            createTask({ id: 'inbox-loose', status: 'inbox', projectId: undefined }),
            createTask({ id: 'inbox-active', status: 'inbox', projectId: 'p-active' }),
            createTask({ id: 'inbox-deleted', status: 'inbox', deletedAt: staleUpdatedAt }),
            createTask({ id: 'inbox-archived', status: 'inbox', projectId: 'p-archived' }),
            createTask({ id: 'next-not-inbox', status: 'next' }),
        ];

        const summary = getWeeklyReviewSummary(tasks, [activeProject, archivedProject], now);

        expect(summary.inboxCount).toBe(2);
    });

    it('counts active projects without a live next action', () => {
        const withNext = createProject({ id: 'p-with', status: 'active' });
        const without = createProject({ id: 'p-without', status: 'active' });
        const deletedNextOnly = createProject({ id: 'p-deleted-next', status: 'active' });
        const archived = createProject({ id: 'p-archived', status: 'archived' });
        const tasks = [
            createTask({ id: 't-with', status: 'next', projectId: 'p-with' }),
            createTask({ id: 't-with-inbox', status: 'inbox', projectId: 'p-without' }),
            createTask({ id: 't-deleted-next', status: 'next', projectId: 'p-deleted-next', deletedAt: staleUpdatedAt }),
        ];

        const summary = getWeeklyReviewSummary(tasks, [withNext, without, deletedNextOnly, archived], now);

        expect(summary.activeProjectCount).toBe(3);
        expect(summary.projectsWithoutNextAction).toBe(2);
    });

    it('counts stale waiting items but exempts a future review date', () => {
        const staleWaiting = createTask({ id: 'w-stale', status: 'waiting', updatedAt: staleUpdatedAt });
        const deferredWaiting = createTask({ id: 'w-deferred', status: 'waiting', updatedAt: staleUpdatedAt, reviewAt: '2026-11-01' });
        const freshWaiting = createTask({ id: 'w-fresh', status: 'waiting', updatedAt: freshUpdatedAt });
        const staleNext = createTask({ id: 'n-stale', status: 'next', updatedAt: staleUpdatedAt });

        const summary = getWeeklyReviewSummary([staleWaiting, deferredWaiting, freshWaiting, staleNext], [], now);

        expect(summary.staleWaitingCount).toBe(1);
    });

    it('reports zeros for the no-projects case', () => {
        const summary = getWeeklyReviewSummary([createTask({ id: 'loose-inbox', status: 'inbox' })], [], now);

        expect(summary).toEqual({
            inboxCount: 1,
            activeProjectCount: 0,
            projectsWithoutNextAction: 0,
            staleWaitingCount: 0,
        });
    });
});

describe('partitionByReviewDate', () => {
    it('splits items into due, scheduled, and unscheduled groups', () => {
        const due = createTask({ id: 'task-due', reviewAt: '2026-02-01' });
        const scheduled = createTask({ id: 'task-scheduled', reviewAt: '2026-11-01' });
        const unscheduled = createTask({ id: 'task-unscheduled' });

        const groups = partitionByReviewDate([due, scheduled, unscheduled], now);

        expect(groups.due.map((task) => task.id)).toEqual(['task-due']);
        expect(groups.scheduled.map((task) => task.id)).toEqual(['task-scheduled']);
        expect(groups.unscheduled.map((task) => task.id)).toEqual(['task-unscheduled']);
    });

    it('treats an unparsable review date as unscheduled', () => {
        const broken = createTask({ id: 'task-broken', reviewAt: 'not a date' });

        const groups = partitionByReviewDate([broken], now);

        expect(groups.unscheduled.map((task) => task.id)).toEqual(['task-broken']);
        expect(groups.due).toEqual([]);
        expect(groups.scheduled).toEqual([]);
    });
});

describe('Waiting For review scheduling', () => {
    const reviewNow = new Date(2026, 10, 8, 12);
    const cases: { name: string; dates: Partial<Task>; group: 'due' | 'scheduled' | 'unscheduled' }[] = [
        { name: 'no dates', dates: {}, group: 'unscheduled' },
        { name: 'invalid dates', dates: { reviewAt: 'invalid', startTime: 'invalid' }, group: 'unscheduled' },
        { name: 'invalid review only', dates: { reviewAt: '2026-02-30' }, group: 'unscheduled' },
        { name: 'invalid start only', dates: { startTime: 'invalid' }, group: 'unscheduled' },
        { name: 'future start day', dates: { startTime: '2026-11-09' }, group: 'scheduled' },
        { name: 'today start day', dates: { startTime: '2026-11-08' }, group: 'due' },
        { name: 'past start day', dates: { startTime: '2026-11-07' }, group: 'due' },
        { name: 'future start time today', dates: { startTime: '2026-11-08T12:01' }, group: 'scheduled' },
        { name: 'start time now', dates: { startTime: '2026-11-08T12:00' }, group: 'due' },
        { name: 'past start time today', dates: { startTime: '2026-11-08T11:59' }, group: 'due' },
        { name: 'past review overrides future start', dates: { reviewAt: '2026-11-07', startTime: '2026-11-09' }, group: 'due' },
        { name: 'today review overrides future start', dates: { reviewAt: '2026-11-08', startTime: '2026-11-09' }, group: 'due' },
        { name: 'future review overrides past start', dates: { reviewAt: '2026-11-09', startTime: '2026-11-07' }, group: 'scheduled' },
        { name: 'future review time overrides past start', dates: { reviewAt: '2026-11-08T12:01', startTime: '2026-11-07' }, group: 'scheduled' },
        { name: 'review time now overrides future start', dates: { reviewAt: '2026-11-08T12:00', startTime: '2026-11-09' }, group: 'due' },
        { name: 'past review time overrides future start', dates: { reviewAt: '2026-11-08T11:59', startTime: '2026-11-09' }, group: 'due' },
        { name: 'invalid review falls back to future start', dates: { reviewAt: 'invalid', startTime: '2026-11-09' }, group: 'scheduled' },
        { name: 'invalid review falls back to due start', dates: { reviewAt: 'invalid', startTime: '2026-11-08' }, group: 'due' },
        { name: 'valid review with invalid start', dates: { reviewAt: '2026-11-09', startTime: 'invalid' }, group: 'scheduled' },
    ];

    it.each(cases)('$name controls both review flows without changing the task', ({ dates, group }) => {
        const task = createTask({ status: 'waiting', ...dates });
        const before = structuredClone(task);
        const daily = getDailyReviewBuckets([task], [], { now: reviewNow });
        const weekly = getWeeklyReviewBuckets([task], [], { now: reviewNow });

        expect(daily.waiting).toEqual(group === 'scheduled' ? [] : [task]);
        expect(weekly.waitingGroups).toEqual({
            due: group === 'due' ? [task] : [],
            scheduled: group === 'scheduled' ? [task] : [],
            unscheduled: group === 'unscheduled' ? [task] : [],
        });
        expect(buildReviewSteps(daily, { kind: 'daily' }).find((step) => step.id === 'waiting')?.hasWork)
            .toBe(group !== 'scheduled');
        expect(buildReviewSteps(weekly, { kind: 'weekly' }).find((step) => step.id === 'waiting')?.hasWork)
            .toBe(group !== 'scheduled');
        expect(task).toEqual(before);
    });

    it('preserves deleted-task and inactive-project exclusions without inheriting project dates', () => {
        const active = createProject({ id: 'active', startDate: '2026-12-01' });
        const inactive = createProject({ id: 'inactive', status: 'someday' });
        const deletedProject = createProject({ id: 'deleted-project', deletedAt: staleUpdatedAt });
        const tasks = [
            createTask({ id: 'live', status: 'waiting', projectId: active.id }),
            createTask({ id: 'inactive-task', status: 'waiting', projectId: inactive.id }),
            createTask({ id: 'deleted-project-task', status: 'waiting', projectId: deletedProject.id }),
            createTask({ id: 'deleted-task', status: 'waiting', deletedAt: staleUpdatedAt }),
            createTask({ id: 'next-task', status: 'next' }),
        ];
        const projects = [active, inactive, deletedProject];

        expect(getDailyReviewBuckets(tasks, projects, { now: reviewNow }).waiting.map((task) => task.id)).toEqual(['live']);
        expect(getWeeklyReviewBuckets(tasks, projects, { now: reviewNow }).waitingGroups).toEqual({
            due: [], scheduled: [], unscheduled: [tasks[0]],
        });
    });
});

describe('getAdvancedReviewDate', () => {
    const localNow = new Date(2026, 5, 10, 15, 30);

    it('returns a date-only value one week out for date-only review dates', () => {
        expect(getAdvancedReviewDate('2026-06-01', localNow)).toBe('2026-06-17');
    });

    it('keeps the original time of day for datetime review dates', () => {
        expect(getAdvancedReviewDate('2026-06-01T09:15', localNow)).toBe('2026-06-17T09:15');
    });

    it('falls back to date-only when the review date is missing or invalid', () => {
        expect(getAdvancedReviewDate(undefined, localNow)).toBe('2026-06-17');
        expect(getAdvancedReviewDate('not a date T00:00', localNow)).toBe('2026-06-17');
    });

    it('advances from now, not from an overdue review date', () => {
        expect(getAdvancedReviewDate('2025-01-01', localNow)).toBe('2026-06-17');
    });

    it('honors a custom day count', () => {
        expect(getAdvancedReviewDate('2026-06-01', localNow, 14)).toBe('2026-06-24');
    });
});

describe('getDailyReviewBuckets', () => {
    const dailyNow = new Date(2026, 2, 1, 9, 0, 0);

    it('keeps a next task starting later today in the focus candidates (#867)', () => {
        const laterToday = createTask({
            id: 'next-later-today',
            status: 'next',
            startTime: new Date(2026, 2, 1, 16, 0, 0).toISOString(),
        });

        const buckets = getDailyReviewBuckets([laterToday], [], { now: dailyNow });

        expect(buckets.focusCandidates.map((task) => task.id)).toEqual(['next-later-today']);
    });


    it('spans every area by default and keeps Inbox global with an area filter', () => {
        const project = createProject({ id: 'project-work', areaId: 'area-work' });
        const workTask = createTask({ id: 'inbox-work', status: 'inbox', projectId: project.id });
        const looseTask = createTask({ id: 'inbox-loose', status: 'inbox' });
        const tasks = [workTask, looseTask];

        expect(getDailyReviewBuckets(tasks, [project], { now: dailyNow }).inbox.map((task) => task.id))
            .toEqual(['inbox-work', 'inbox-loose']);

        const narrowed = getDailyReviewBuckets(tasks, [project], {
            now: dailyNow,
            areaVisibility: { resolvedAreaFilter: { included: ['area-work'], excluded: [] } },
        });
        expect(narrowed.inbox.map((task) => task.id)).toEqual(['inbox-work', 'inbox-loose']);
    });

    it('defers a next task starting tomorrow out of the focus candidates', () => {
        const tomorrow = createTask({
            id: 'next-tomorrow',
            status: 'next',
            startTime: new Date(2026, 2, 2, 8, 0, 0).toISOString(),
        });

        const buckets = getDailyReviewBuckets([tomorrow], [], { now: dailyNow });

        expect(buckets.focusCandidates).toEqual([]);
    });

    it('defers a recurring task with no start time by its next due/review date (#843)', () => {
        const recurring = createTask({
            id: 'recurring-no-start',
            status: 'next',
            recurrence: { rule: 'daily' },
            dueDate: new Date(2026, 2, 2).toISOString(),
        });

        const buckets = getDailyReviewBuckets([recurring], [], { now: dailyNow });

        expect(buckets.focusCandidates).toEqual([]);
    });

    it('excludes completed and cancelled tasks from every bucket', () => {
        const done = createTask({
            id: 'done-task',
            status: 'done',
            isFocusedToday: true,
            dueDate: new Date(2026, 2, 1).toISOString(),
        });
        const cancelled = createTask({
            id: 'cancelled-task',
            status: 'archived',
            cancelledAt: new Date(2026, 2, 1).toISOString(),
            isFocusedToday: true,
            dueDate: new Date(2026, 2, 1).toISOString(),
        });

        const buckets = getDailyReviewBuckets([done, cancelled], [], { now: dailyNow });

        expect(buckets.focused).toEqual([]);
        expect(buckets.dueToday).toEqual([]);
        expect(buckets.overdue).toEqual([]);
        expect(buckets.focusCandidates).toEqual([]);
    });

    it('keeps only the first task of a sequential project in the focus candidates', () => {
        const project = createProject({ id: 'seq-project', isSequential: true });
        const first = createTask({ id: 'seq-1', status: 'next', projectId: project.id, order: 0 });
        const second = createTask({ id: 'seq-2', status: 'next', projectId: project.id, order: 1 });

        const buckets = getDailyReviewBuckets([first, second], [project], { now: dailyNow });

        expect(buckets.focusCandidates.map((task) => task.id)).toEqual(['seq-1']);
    });

    it('lists only tasks that can be starred, even when a blocked task is overdue (#1662)', () => {
        const project = createProject({ id: 'seq-project', isSequential: true });
        const overdue = new Date(2018, 4, 1).toISOString();
        const first = createTask({ id: 'seq-1', status: 'next', projectId: project.id, order: 0 });
        const laterOverdue = createTask({ id: 'seq-2-overdue', status: 'next', projectId: project.id, order: 1, dueDate: overdue });
        const waitingOverdue = createTask({ id: 'waiting-overdue', status: 'waiting', dueDate: overdue });
        const inboxOverdue = createTask({ id: 'inbox-overdue', status: 'inbox', dueDate: overdue });
        const nextOverdue = createTask({ id: 'next-overdue', status: 'next', dueDate: overdue });
        const starredLater = createTask({ id: 'seq-3-starred', status: 'next', projectId: project.id, order: 2, isFocusedToday: true });

        const buckets = getDailyReviewBuckets(
            [first, laterOverdue, waitingOverdue, inboxOverdue, nextOverdue, starredLater], [project], { now: dailyNow },
        );

        expect(buckets.focusCandidates.map((task) => task.id).sort()).toEqual(['next-overdue', 'seq-1', 'seq-3-starred']);
        expect(buckets.overdue.map((task) => task.id).sort()).toEqual(['inbox-overdue', 'next-overdue', 'seq-2-overdue', 'waiting-overdue']);
    });

    it('uses section order for across-sections focus candidates', () => {
        const project = createProject({ id: 'seq-project', isSequential: true });
        const sections: Section[] = [
            { id: 'setup', projectId: project.id, title: 'Setup', order: 0, createdAt: staleUpdatedAt, updatedAt: staleUpdatedAt },
            { id: 'final', projectId: project.id, title: 'Final', order: 1, createdAt: staleUpdatedAt, updatedAt: staleUpdatedAt },
        ];
        const lower = createTask({ id: 'lower', status: 'next', projectId: project.id, sectionId: 'final', order: 0 });
        const upper = createTask({ id: 'upper', status: 'next', projectId: project.id, sectionId: 'setup', order: 10 });

        const buckets = getDailyReviewBuckets([lower, upper], [project], { now: dailyNow, sections });

        expect(buckets.focusCandidates.map((task) => task.id)).toEqual(['upper']);
    });

    it('sorts dueToday and overdue using the requested sort order', () => {
        const taskB = createTask({ id: 'b-task', title: 'B task', status: 'next', dueDate: new Date(2026, 2, 1).toISOString() });
        const taskA = createTask({ id: 'a-task', title: 'A task', status: 'next', dueDate: new Date(2026, 2, 1).toISOString() });

        const buckets = getDailyReviewBuckets([taskB, taskA], [], { now: dailyNow, sortBy: 'title' });

        expect(buckets.dueToday.map((task) => task.id)).toEqual(['a-task', 'b-task']);
    });
});

describe('getWeeklyReviewBuckets', () => {
    const weeklyNow = new Date(2026, 2, 1);

    it('groups live Someday tasks and projects in section order and separates future review dates', () => {
        const due = createTask({ id: 'due', status: 'someday', reviewAt: '2026-02-28', viewSectionIds: { someday: 'first' } });
        const scheduled = createTask({ id: 'scheduled', status: 'someday', reviewAt: '2026-03-02', viewSectionIds: { someday: 'first' } });
        const unsectioned = createTask({ id: 'unsectioned', status: 'someday', viewSectionIds: { someday: 'removed' } });
        const emptyProject = createProject({ id: 'empty-project', status: 'someday', viewSectionIds: { someday: 'second' } });
        const futureProject = createProject({ id: 'future-project', status: 'someday', reviewAt: '2026-03-02' });
        const deletedProject = createProject({ id: 'deleted-project', status: 'someday', deletedAt: staleUpdatedAt });
        const waitingProject = createProject({ id: 'waiting-project', status: 'waiting' });
        const buckets = getWeeklyReviewBuckets(
            [due, scheduled, unsectioned, createTask({ status: 'someday', projectId: waitingProject.id })],
            [emptyProject, futureProject, deletedProject, waitingProject],
            {
                now: weeklyNow,
                somedaySections: [
                    { id: 'second', title: 'Second', order: 1 },
                    { id: 'first', title: 'First', order: 0 },
                ],
            },
        );

        expect(buckets.somedaySections).toEqual([
            {
                id: 'view-section:someday:first',
                title: 'First',
                tasks: { due: [due], scheduled: [scheduled], unscheduled: [] },
                projects: { due: [], scheduled: [], unscheduled: [] },
            },
            {
                id: 'view-section:someday:second',
                title: 'Second',
                tasks: { due: [], scheduled: [], unscheduled: [] },
                projects: { due: [], scheduled: [], unscheduled: [emptyProject] },
            },
            {
                id: 'view-section:someday:',
                tasks: { due: [], scheduled: [], unscheduled: [unsectioned] },
                projects: { due: [], scheduled: [futureProject], unscheduled: [] },
            },
        ]);
    });

    it('shows Someday review for a project alone even when the project is scheduled for later', () => {
        const project = createProject({ status: 'someday', reviewAt: '2026-03-02' });
        const buckets = getWeeklyReviewBuckets([], [project], { now: weeklyNow });

        expect(buildReviewSteps(buckets, { kind: 'weekly' })).toContainEqual({ id: 'someday', hasWork: true });
        expect(buckets.somedaySections[0].projects.scheduled).toEqual([project]);
    });

    it('lists live Waiting projects in project order and separates future review dates', () => {
        const later = createProject({ id: 'later', status: 'waiting', order: 0, reviewAt: '2026-03-02' });
        const due = createProject({ id: 'due', status: 'waiting', order: 1, reviewAt: '2026-02-28' });
        const plain = createProject({ id: 'plain', status: 'waiting', order: 2 });
        const deleted = createProject({ id: 'deleted', status: 'waiting', deletedAt: staleUpdatedAt });
        const parked = createProject({ id: 'parked', status: 'someday' });
        const buckets = getWeeklyReviewBuckets([], [plain, deleted, later, parked, due], { now: weeklyNow });

        expect(buckets.waitingProjects).toEqual({ due: [due], scheduled: [later], unscheduled: [plain] });
        expect(buildReviewSteps(buckets, { kind: 'weekly' })).toContainEqual({ id: 'waiting', hasWork: true });
    });

    it('treats a Waiting project scheduled for later like a scheduled waiting task', () => {
        const buckets = getWeeklyReviewBuckets([], [createProject({ status: 'waiting', reviewAt: '2026-03-02' })], { now: weeklyNow });

        expect(buildReviewSteps(buckets, { kind: 'weekly' })).toContainEqual({ id: 'waiting', hasWork: false });
    });

    it('derives the completed-task look-back from the configured review-week window', () => {
        const reviewNow = new Date(2026, 2, 4, 12, 0, 0);
        const mondayStart = new Date(2026, 2, 2, 0, 0, 0).toISOString();
        const activeProject = createProject({ id: 'project-active' });
        const secondProject = createProject({ id: 'project-second' });
        const deletedProject = createProject({ id: 'project-deleted', deletedAt: mondayStart });
        const tasks = [
            createTask({
                id: 'at-window-start',
                status: 'done',
                completedAt: mondayStart,
                projectId: activeProject.id,
                timeEstimate: '1hr',
                timeSpentMinutes: 75,
            }),
            createTask({
                id: 'estimated-second-project',
                status: 'done',
                completedAt: new Date(2026, 2, 3, 9, 0, 0).toISOString(),
                projectId: secondProject.id,
                timeEstimate: '30min',
                timeSpentMinutes: 15,
            }),
            createTask({
                id: 'without-estimate',
                status: 'done',
                completedAt: new Date(2026, 2, 3, 10, 0, 0).toISOString(),
                projectId: activeProject.id,
                timeSpentMinutes: 999,
            }),
            createTask({
                id: 'deleted-project-completion',
                status: 'done',
                completedAt: new Date(2026, 2, 3, 11, 0, 0).toISOString(),
                projectId: deletedProject.id,
            }),
            createTask({
                id: 'before-window',
                status: 'done',
                completedAt: new Date(2026, 2, 1, 23, 59, 59).toISOString(),
                projectId: activeProject.id,
                timeEstimate: '4hr',
                timeSpentMinutes: 240,
            }),
            createTask({
                id: 'after-now',
                status: 'done',
                completedAt: new Date(2026, 2, 4, 12, 0, 1).toISOString(),
                projectId: activeProject.id,
                timeEstimate: '4hr',
                timeSpentMinutes: 240,
            }),
            createTask({
                id: 'deleted-task',
                status: 'done',
                completedAt: new Date(2026, 2, 3, 12, 0, 0).toISOString(),
                deletedAt: new Date(2026, 2, 3, 13, 0, 0).toISOString(),
                projectId: activeProject.id,
                timeEstimate: '4hr',
                timeSpentMinutes: 240,
            }),
            createTask({
                id: 'not-done',
                status: 'next',
                completedAt: new Date(2026, 2, 3, 12, 0, 0).toISOString(),
                projectId: activeProject.id,
            }),
        ];

        const buckets = getWeeklyReviewBuckets(tasks, [activeProject, secondProject, deletedProject], {
            now: reviewNow,
            weekStart: 'monday',
        });

        expect(buckets.lookBack).toEqual({
            completedCount: 4,
            projectsMovedCount: 2,
            estimatedTaskCount: 2,
            estimatedMinutes: 90,
            trackedMinutes: 90,
        });
    });

    it('recaps the calendar week by project or area, including completed tasks without a live assignment', () => {
        const reviewNow = new Date(2026, 2, 4, 12);
        const completedAt = new Date(2026, 2, 3, 12).toISOString();
        const project = createProject({ id: 'shared', title: 'Shared project', status: 'archived' });
        const deletedProject = createProject({ id: 'deleted', deletedAt: staleUpdatedAt });
        const area = createArea({ id: 'work', name: 'Work' });
        const deletedArea = createArea({ id: 'removed', deletedAt: staleUpdatedAt });
        const tasks = [
            createTask({ id: 'one', title: 'Task one', status: 'done', completedAt, projectId: project.id, areaId: area.id }),
            createTask({ id: 'two', title: 'Task two', status: 'archived', completedAt, projectId: project.id, areaId: deletedArea.id }),
            createTask({ id: 'three', title: 'Task three', status: 'done', completedAt, projectId: deletedProject.id }),
            createTask({ id: 'purged', status: 'done', completedAt, purgedAt: staleUpdatedAt }),
            createTask({ id: 'yesterday-last-week', status: 'done', completedAt: new Date(2026, 2, 1, 23).toISOString() }),
            createTask({ id: 'later-this-week', status: 'done', completedAt: new Date(2026, 2, 5, 9).toISOString() }),
        ];

        const { weekRecap, lookBack } = getWeeklyReviewBuckets(tasks, [project, deletedProject], {
            now: reviewNow, weekStart: 'monday', areas: [area, deletedArea],
        });

        const one = { id: 'one', title: 'Task one' };
        const two = { id: 'two', title: 'Task two' };
        const three = { id: 'three', title: 'Task three' };
        expect(lookBack.completedCount).toBe(3);
        expect(weekRecap).toEqual({
            start: new Date(2026, 2, 2),
            end: new Date(2026, 2, 4),
            projects: [
                { id: 'project:shared', title: 'Shared project', tasks: [one, two] },
                { id: 'project:', tasks: [three] },
            ],
            areas: [
                { id: 'area:work', title: 'Work', tasks: [one] },
                { id: 'area:', tasks: [two, three] },
            ],
        });
    });

    it('respects Sunday versus Monday when deriving this week\'s completions', () => {
        const reviewNow = new Date(2026, 2, 4, 12, 0, 0);
        const sundayCompletion = createTask({
            status: 'done',
            completedAt: new Date(2026, 2, 1, 12, 0, 0).toISOString(),
        });

        expect(getWeeklyReviewBuckets([sundayCompletion], [], {
            now: reviewNow,
            weekStart: 'monday',
        }).lookBack.completedCount).toBe(0);
        expect(getWeeklyReviewBuckets([sundayCompletion], [], {
            now: reviewNow,
            weekStart: 'sunday',
        }).lookBack.completedCount).toBe(1);
    });

    it('counts historical archives as completed work and excludes cancellations', () => {
        const reviewNow = new Date(2026, 2, 4, 12, 0, 0);
        const eventAt = new Date(2026, 2, 3, 12, 0, 0).toISOString();
        const historicalArchive = createTask({
            id: 'historical-archive',
            status: 'archived',
            completedAt: eventAt,
        });
        const cancelled = createTask({
            id: 'cancelled',
            status: 'archived',
            cancelledAt: eventAt,
        });

        expect(getWeeklyReviewBuckets([historicalArchive, cancelled], [], {
            now: reviewNow,
            weekStart: 'monday',
        }).lookBack.completedCount).toBe(1);
    });

    it('returns due-first project entries with live tasks and next-action health', () => {
        const activeProject = createProject({ id: 'p-active', status: 'active' });
        const dueProject = createProject({ id: 'p-due', status: 'active', reviewAt: '2026-02-01' });
        const secondDueProject = createProject({ id: 'p-due-2', status: 'active', reviewAt: '2026-02-15' });
        const deferredProject = createProject({ id: 'p-deferred', status: 'someday' });
        const archivedProject = createProject({ id: 'p-archived', status: 'archived' });
        const deletedProject = createProject({ id: 'p-deleted', status: 'active', deletedAt: staleUpdatedAt });
        const inbox = createTask({ id: 'inbox-1', status: 'inbox' });
        const waiting = createTask({ id: 'waiting-1', status: 'waiting' });
        const someday = createTask({ id: 'someday-1', status: 'someday' });
        const dueWaiting = createTask({ id: 'due-waiting', status: 'waiting', projectId: dueProject.id });
        const deletedNext = createTask({
            id: 'due-deleted-next',
            status: 'next',
            projectId: dueProject.id,
            deletedAt: staleUpdatedAt,
        });
        const activeInbox = createTask({ id: 'active-inbox', status: 'inbox', projectId: activeProject.id });
        const activeNext = createTask({ id: 'active-next', status: 'next', projectId: activeProject.id });
        const completed = createTask({ id: 'active-done', status: 'done', projectId: activeProject.id });
        const deferredTask = createTask({ id: 'deferred-task', status: 'next', projectId: deferredProject.id });
        const deletedProjectTask = createTask({ id: 'deleted-project-task', status: 'next', projectId: deletedProject.id });

        const reviewTasks = [
            inbox,
            waiting,
            someday,
            dueWaiting,
            deletedNext,
            activeInbox,
            activeNext,
            completed,
            deferredTask,
            deletedProjectTask,
        ];
        const reviewProjects = [
            activeProject,
            dueProject,
            secondDueProject,
            deferredProject,
            archivedProject,
            deletedProject,
        ];
        const buckets = getWeeklyReviewBuckets(
            reviewTasks,
            reviewProjects,
            { now: weeklyNow },
        );

        expect(buckets.inbox.map((task) => task.id)).toEqual(['inbox-1', 'active-inbox']);
        expect(buckets.waitingGroups.unscheduled.map((task) => task.id)).toEqual(['waiting-1', 'due-waiting']);
        expect(buckets.somedayGroups.unscheduled.map((task) => task.id)).toEqual(['someday-1']);
        expect(buckets.projectEntries.map((entry) => entry.project.id)).toEqual([
            'p-due',
            'p-due-2',
            'p-active',
        ]);
        expect(buckets.projectEntries.map((entry) => ({
            id: entry.project.id,
            taskIds: entry.tasks.map((task) => task.id),
            nextActionState: entry.nextActionState,
        }))).toEqual([

            { id: 'p-due', taskIds: ['due-waiting'], nextActionState: 'waiting' },
            { id: 'p-due-2', taskIds: [], nextActionState: 'none' },
            { id: 'p-active', taskIds: ['active-inbox', 'active-next'], nextActionState: 'next' },
        ]);
        expect(buckets.staleItems.map((item) => item.id)).toEqual([
            'waiting-1',
            'due-waiting',
            'active-next',
            'project:p-active',
            'project:p-due',
            'project:p-due-2',
        ]);
        expect(buckets.summary).toEqual({
            inboxCount: 2,
            activeProjectCount: 3,


            projectsWithoutNextAction: 1,
            staleWaitingCount: 2,
        });
        expect(buckets.staleItems).toEqual(getStaleItems(reviewTasks, reviewProjects, 14, weeklyNow));
        expect(buckets.summary).toEqual(getWeeklyReviewSummary(reviewTasks, reviewProjects, weeklyNow));
    });

    it('groups reviewable tasks by context, dropping done/archived/reference tasks', () => {
        const live = createTask({ id: 'live', status: 'next', contexts: ['@errands'] });
        const done = createTask({ id: 'done', status: 'done', contexts: ['@errands'] });

        const buckets = getWeeklyReviewBuckets([live, done], [], { now: weeklyNow });

        expect(buckets.contextGroups).toEqual([{ context: '@errands', tasks: [live] }]);
    });

    it('collects due/start dates within the next 7 days as calendar items', () => {
        const withinWindow = createTask({ id: 'due-soon', status: 'next', dueDate: new Date(2026, 2, 3).toISOString() });
        const outsideWindow = createTask({ id: 'due-later', status: 'next', dueDate: new Date(2026, 2, 20).toISOString() });

        const buckets = getWeeklyReviewBuckets([withinWindow, outsideWindow], [], { now: weeklyNow });

        expect(buckets.calendarItems.map((entry) => entry.task.id)).toEqual(['due-soon']);
    });
});

describe('getReviewOverviewGroups', () => {
    it('groups sorted tasks by area and project with single actions last', () => {
        const work = createArea({ id: 'area-work', name: 'Work' });
        const personal = createArea({ id: 'area-personal', name: 'Personal' });
        const alpha = createProject({ id: 'project-alpha', title: 'Alpha', areaId: work.id, order: 1 });
        const zeta = createProject({ id: 'project-zeta', title: 'Zeta', areaId: work.id, order: 1 });
        const personalProject = createProject({
            id: 'project-personal',
            title: 'Personal project',
            areaId: personal.id,
            order: 0,
        });
        const unknownAreaProject = createProject({
            id: 'project-unknown-area',
            title: 'Unknown area project',
            areaId: 'area-unknown',
            order: 0,
        });

        const groups = getReviewOverviewGroups({
            tasks: [
                createTask({ id: 'zeta-next', title: 'B next', projectId: zeta.id, areaId: personal.id }),
                createTask({ id: 'zeta-inbox', title: 'A inbox', status: 'inbox', projectId: zeta.id }),
                createTask({ id: 'alpha-waiting', title: 'Needs action', status: 'waiting', projectId: alpha.id }),
                createTask({ id: 'work-single', title: 'Work single', status: 'inbox', areaId: work.id }),
                createTask({ id: 'personal-project', title: 'Personal project task', projectId: personalProject.id }),
                createTask({ id: 'missing-project', title: 'A missing project', projectId: 'missing', areaId: personal.id }),
                createTask({ id: 'personal-single', title: 'Z personal single', areaId: personal.id }),
                createTask({ id: 'unassigned', title: 'Unassigned', status: 'inbox' }),
                createTask({ id: 'unknown-area', title: 'Unknown', projectId: unknownAreaProject.id }),
                createTask({ id: 'done', title: 'Done', status: 'done', projectId: alpha.id }),
                createTask({ id: 'reference', title: 'Reference', status: 'reference', projectId: alpha.id }),
            ],
            projects: [zeta, alpha, personalProject, unknownAreaProject],
            orderedAreas: [work, personal],
            areaFilter: { included: [], excluded: [] },
            sortBy: 'title',
        });

        expect(groups.map((group) => group.areaId)).toEqual([
            undefined,
            'area-work',
            'area-personal',
            'area-unknown',
        ]);
        expect(groups[1]).toMatchObject({
            taskCount: 4,
            projectCount: 2,

            needsActionCount: 0,
        });
        expect(groups[1].projectGroups.map((group) => ({
            projectId: group.project?.id,
            taskIds: group.tasks.map((task) => task.id),
            nextActionState: group.nextActionState,
        }))).toEqual([
            { projectId: 'project-alpha', taskIds: ['alpha-waiting'], nextActionState: 'waiting' },
            { projectId: 'project-zeta', taskIds: ['zeta-inbox', 'zeta-next'], nextActionState: 'next' },
            { projectId: undefined, taskIds: ['work-single'], nextActionState: 'none' },
        ]);
        expect(groups[2].projectGroups.map((group) => ({
            projectId: group.project?.id,
            taskIds: group.tasks.map((task) => task.id),
        }))).toEqual([
            { projectId: 'project-personal', taskIds: ['personal-project'] },
            { projectId: undefined, taskIds: ['missing-project', 'personal-single'] },
        ]);
    });

    it('honors area filtering and excludes tasks owned by deferred or archived projects', () => {
        const work = createArea({ id: 'area-work', name: 'Work' });
        const personal = createArea({ id: 'area-personal', name: 'Personal' });
        const active = createProject({ id: 'active', areaId: work.id });
        const deferred = createProject({ id: 'deferred', areaId: work.id, status: 'someday' });
        const archived = createProject({ id: 'archived', areaId: work.id, status: 'archived' });

        const groups = getReviewOverviewGroups({
            tasks: [
                createTask({ id: 'visible', projectId: active.id }),
                createTask({ id: 'personal', areaId: personal.id }),
                createTask({ id: 'personal-inbox', status: 'inbox', areaId: personal.id }),
                createTask({ id: 'unassigned-inbox', status: 'inbox' }),
                createTask({ id: 'deferred', projectId: deferred.id }),
                createTask({ id: 'deferred-inbox', status: 'inbox', projectId: deferred.id }),
                createTask({ id: 'archived', projectId: archived.id }),
                createTask({ id: 'deleted', projectId: active.id, deletedAt: staleUpdatedAt }),
            ],
            projects: [active, deferred, archived],
            orderedAreas: [work, personal],
            areaFilter: { included: [work.id], excluded: [] },
            sortBy: 'default',
        });

        const taskIds = groups.flatMap((group) => group.projectGroups.flatMap((projectGroup) => (
            projectGroup.tasks.map((task) => task.id)
        )));
        expect(taskIds).toEqual(expect.arrayContaining(['visible', 'personal-inbox', 'unassigned-inbox']));
        for (const hiddenId of ['personal', 'deferred', 'deferred-inbox', 'archived', 'deleted']) {
            expect(taskIds).not.toContain(hiddenId);
        }
    });
});

describe('getExternalCalendarDaySummaries', () => {
    const now = new Date(2026, 2, 1);

    it('groups events by day over the window, dropping empty days', () => {
        const events = [
            {
                id: 'e1', sourceId: 'cal', title: 'Standup', allDay: false,
                start: new Date(2026, 2, 2, 9, 0).toISOString(),
                end: new Date(2026, 2, 2, 9, 30).toISOString(),
            },
        ];

        const summaries = getExternalCalendarDaySummaries(events, 7, now);

        expect(summaries).toHaveLength(1);
        expect(summaries[0].totalCount).toBe(1);
        expect(summaries[0].events[0].id).toBe('e1');
    });
});

describe('buildReviewSteps', () => {
    it('holds the calendar step while external events are loading in both reviews', () => {
        const daily = getDailyReviewBuckets([], [], { now: new Date(2026, 8, 23) });
        const weekly = getWeeklyReviewBuckets([], [], { now: new Date(2026, 8, 23) });
        expect(buildReviewSteps(daily, { kind: 'daily', externalCalendarLoading: true }).find((step) => step.id === 'today')?.hasWork).toBe(true);
        expect(buildReviewSteps(weekly, { kind: 'weekly', externalCalendarLoading: true }).find((step) => step.id === 'calendar')?.hasWork).toBe(true);
        expect(buildReviewSteps(weekly, { kind: 'weekly', externalCalendarLoading: false }).find((step) => step.id === 'calendar')?.hasWork).toBe(false);
    });
    it('marks the daily today step as having work when a task is due today, and hides focus when disabled', () => {
        const buckets = getDailyReviewBuckets(
            [createTask({ id: 'due-today', status: 'next', dueDate: new Date(2026, 2, 1).toISOString() })],
            [],
            { now: new Date(2026, 2, 1, 9, 0) },
        );

        const steps = buildReviewSteps(buckets, { kind: 'daily', includeFocusStep: false });

        expect(steps.map((step) => step.id)).toEqual(['today', 'inbox', 'waiting', 'completed']);
        expect(steps.find((step) => step.id === 'today')?.hasWork).toBe(true);
    });

    it('does not count a not-yet-due waiting task as work for the weekly waiting step', () => {
        const buckets = getWeeklyReviewBuckets(
            [createTask({ id: 'waiting-later', status: 'waiting', reviewAt: '2026-11-01' })],
            [],
            { now: new Date(2026, 2, 1) },
        );

        const steps = buildReviewSteps(buckets, { kind: 'weekly', includeContextStep: false });

        expect(steps.find((step) => step.id === 'waiting')?.hasWork).toBe(false);
    });

    it('derives weekly stale and project step work from the deep bucket model', () => {
        const buckets = getWeeklyReviewBuckets(
            [createTask({ id: 'stale-next', status: 'next', updatedAt: staleUpdatedAt })],
            [createProject({ id: 'active-project', updatedAt: '2026-02-28T00:00:00.000Z' })],
            { now },
        );

        const steps = buildReviewSteps(buckets, { kind: 'weekly', includeContextStep: false });

        expect(steps).toEqual([
            { id: 'inbox', hasWork: false },
            { id: 'stale', hasWork: true },
            { id: 'calendar', hasWork: false },
            { id: 'waiting', hasWork: false },
            { id: 'projects', hasWork: true },
            { id: 'someday', hasWork: false },
            { id: 'completed', hasWork: true },
        ]);
    });
});

describe('resolveReviewStepSession', () => {
    it('skips empty steps while preserving progress and navigation order', () => {
        const steps = [
            { id: 'today' as const, hasWork: false },
            { id: 'inbox' as const, hasWork: true },
            { id: 'waiting' as const, hasWork: false },
            { id: 'completed' as const, hasWork: true },
        ];

        const first = resolveReviewStepSession(steps, 'today');

        expect(first.activeSteps.map((step) => step.id)).toEqual(['inbox', 'completed']);
        expect(first).toMatchObject({
            displayedStep: 'inbox',
            currentStepIndex: 1,
            activeStepIndex: 0,
            previousStep: null,
            nextStep: 'completed',
        });
        expect(first.progress).toBeCloseTo(100 / 3);

        const completed = resolveReviewStepSession(steps, 'completed');
        expect(completed).toMatchObject({
            currentStepIndex: 3,
            activeStepIndex: 1,
            previousStep: 'inbox',
            nextStep: null,
            progress: 100,
        });
    });
});

describe('parseStoredReviewStepSession', () => {
    const dailySteps = new Set(['today', 'inbox', 'waiting', 'focus', 'completed'] as const);
    const weeklySteps = new Set(['inbox', 'stale', 'calendar', 'waiting', 'contexts', 'projects', 'someday', 'completed'] as const);

    it('accepts a daily checkpoint only during its local calendar day', () => {
        const startedAt = new Date(2026, 2, 8, 8, 30);
        const serialized = JSON.stringify({ step: 'waiting', startedAt: startedAt.toISOString() });

        expect(parseStoredReviewStepSession(serialized, dailySteps, {
            cadence: 'daily',
            now: new Date(2026, 2, 8, 20),
        })).toEqual({ step: 'waiting', startedAt: startedAt.toISOString() });
        expect(parseStoredReviewStepSession(serialized, dailySteps, {
            cadence: 'daily',
            now: new Date(2026, 2, 9, 8, 30),
        })).toBeNull();
    });

    it('uses the configured local week start for the weekly review window', () => {
        const startedAt = new Date(2026, 2, 1, 15);
        const sundaySession = JSON.stringify({ step: 'projects', startedAt: startedAt.toISOString() });

        expect(parseStoredReviewStepSession(sundaySession, weeklySteps, {
            cadence: 'weekly',
            now: new Date(2026, 2, 1, 20),
            weekStart: 'monday',
        })).toEqual({ step: 'projects', startedAt: startedAt.toISOString() });
        expect(parseStoredReviewStepSession(sundaySession, weeklySteps, {
            cadence: 'weekly',
            now: new Date(2026, 2, 2, 8),
            weekStart: 'monday',
        })).toBeNull();
        expect(parseStoredReviewStepSession(sundaySession, weeklySteps, {
            cadence: 'weekly',
            now: new Date(2026, 2, 2, 8),
            weekStart: 'sunday',
        })).toEqual({ step: 'projects', startedAt: startedAt.toISOString() });
    });

    it('ignores malformed, unknown-step, and future checkpoints', () => {
        expect(parseStoredReviewStepSession('not json', dailySteps, { cadence: 'daily' })).toBeNull();
        expect(parseStoredReviewStepSession(
            JSON.stringify({ step: 'projects', startedAt: '2026-03-08T08:30:00.000Z' }),
            dailySteps,
            { cadence: 'daily', now: new Date('2026-03-08T09:00:00.000Z') },
        )).toBeNull();
        expect(parseStoredReviewStepSession(
            JSON.stringify({ step: 'today', startedAt: '2026-03-08T10:00:00.000Z' }),
            dailySteps,
            { cadence: 'daily', now: new Date('2026-03-08T09:00:00.000Z') },
        )).toBeNull();
    });
});


describe('Review manual sequence availability (#1495)', () => {
    const project = createProject({ isSequential: true });
    const head = createTask({ id: 'head', projectId: project.id, status: 'waiting', order: 0 });
    const tail = createTask({ id: 'tail', projectId: project.id, order: 1 });
    const derive = (tasks: Task[], projects = [project], sections: Section[] = []) => getWeeklyReviewBuckets(tasks, projects, { now, sections });

    it('uses the same later predicate for new Apply without imposing stale-age or Waiting requirements', () => {
        const fresh = { ...tail, updatedAt: now.toISOString() };
        expect([...getReviewSequenceBlockedNextIds([head, fresh], [project], [], now)]).toEqual(['tail']);
        expect([...getReviewSequenceBlockedNextIds([head, { ...fresh, reviewAt: '2026-02-28' }], [project], [], now)]).toEqual([]);
        expect([...getReviewSequenceBlockedNextIds([head, { ...fresh, status: 'waiting' }], [project], [], now)]).toEqual([]);
        expect([...getReviewSequenceBlockedNextIds([head, { ...fresh, status: 'someday' }], [project], [], now)]).toEqual([]);
    });

    it('keeps Waiting and project inactivity, excludes blocked Next from stale and keeps the plan', () => {
        const buckets = derive([tail, head]);
        expect(buckets.staleItems.map((item) => item.id)).toEqual(['head', `project:${project.id}`]);
        expect(buckets.projectEntries[0]).toMatchObject({ nextActionState: 'waiting', currentTasks: [head], laterTasks: [tail] });
        expect(buckets.projectEntries[0].tasks).toEqual([tail, head]);
        expect(buckets.summary).toEqual(getWeeklyReviewSummary([tail, head], [project], now));
        expect(buckets.summary.projectsWithoutNextAction).toBe(0);
        expect(buckets.summary.staleWaitingCount).toBe(1);
        expect(getStaleItems([tail, head], [project], 14, now)).toEqual(buckets.staleItems);
        expect(tail.updatedAt).toBe(staleUpdatedAt);
    });

    it('a future head holds its slot and reports Scheduled; independent heads can advance', () => {
        const future = { ...head, status: 'next' as const, startTime: '2026-04-01' };
        expect(derive([tail, future]).projectEntries[0].nextActionState).toBe('deferred');
        expect(derive([tail, future]).staleItems.filter((item) => item.status !== 'project')).toEqual([]);
        const parallel = createTask({ id: 'parallel', projectId: project.id, sectionId: 'parallel' });
        const sections: Section[] = [{ id: 'sequence', projectId: project.id, title: 'Sequence', order: 0, isSequential: true, createdAt: staleUpdatedAt, updatedAt: staleUpdatedAt }];
        const mixed = { ...project, isSequential: false, perSectionFlow: true };
        const tasks = [{ ...future, sectionId: 'sequence' }, { ...tail, sectionId: 'sequence' }, parallel];
        const mixedBuckets = derive(tasks, [mixed], sections);
        expect(mixedBuckets.projectEntries[0].nextActionState).toBe('next');
        expect(mixedBuckets.projectEntries[0].laterTasks.map((task) => task.id)).toEqual(['tail']);
        expect(mixedBuckets.staleItems.some((item) => item.id === parallel.id)).toBe(true);
        expect(mixedBuckets.summary).toEqual(getWeeklyReviewSummary(tasks, [mixed], now, sections));
    });

    it('completion, Undo and manual reorder rederive the current step without modifying task history', () => {
        expect(derive([{ ...head, status: 'done' }, tail]).projectEntries[0]).toMatchObject({ nextActionState: 'next', currentTasks: [tail], laterTasks: [] });
        expect(derive([head, tail]).projectEntries[0].laterTasks).toEqual([tail]);
        expect(derive([head, { ...tail, order: -1 }]).projectEntries[0]).toMatchObject({ nextActionState: 'next', laterTasks: [] });
    });

    it('section chains advance independently, while whole-project sequencing honors section order', () => {
        const sections: Section[] = [
            { id: 'b', title: 'B', projectId: project.id, order: 1, createdAt: staleUpdatedAt, updatedAt: staleUpdatedAt },
            { id: 'a', title: 'A', projectId: project.id, order: 0, createdAt: staleUpdatedAt, updatedAt: staleUpdatedAt },
        ];
        const tasks = [{ ...tail, id: 'b-tail', sectionId: 'b', order: 1 }, { ...tail, id: 'a-tail', sectionId: 'a', order: 2 },
            { ...head, sectionId: 'a' }, { ...tail, id: 'b-head', sectionId: 'b', order: 0 }];
        expect(derive(tasks, [project], sections).projectEntries[0].laterTasks.map((task) => task.id)).toEqual(['a-tail', 'b-head', 'b-tail']);
        const within = derive(tasks, [{ ...project, sequentialScope: 'section' }], sections);
        expect(within.projectEntries[0].nextActionState).toBe('next');
        expect(within.projectEntries[0].laterTasks.map((task) => task.id)).toEqual(['a-tail', 'b-tail']);
    });

    it('explicit review due remains current in Due, and dates remain in the calendar', () => {
        const dueTail = { ...tail, reviewAt: '2026-02-28', dueDate: '2026-03-02' };
        const buckets = derive([head, dueTail]);
        expect(buckets.staleItems.some((item) => item.id === tail.id)).toBe(true);
        expect(buckets.calendarItems.some((item) => item.task.id === tail.id)).toBe(true);
        const overview = (scope: 'all' | 'due') => getReviewOverviewGroups({ tasks: [head, dueTail], projects: [project], orderedAreas: [], areaFilter: { included: [], excluded: [] }, sortBy: 'title', now, scope });
        expect(overview('due')[0].projectGroups[0]).toMatchObject({ currentTasks: [dueTail], laterTasks: [], nextActionState: 'waiting' });
        expect(overview('all')[0].projectGroups[0]).toMatchObject({ currentTasks: [head], laterTasks: [dueTail] });
    });
});
