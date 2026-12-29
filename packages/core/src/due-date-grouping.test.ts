import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDateFormatter } from './date';
import { buildDueDateSections } from './due-date-grouping';
import { loadTranslations } from './i18n/i18n-loader';
import { formatTaskScheduleDisplay } from './task-schedule-display';
import { buildTaskGroupSections } from './task-group-sections';
import { sortTasksBy } from './task-utils';
import type { Task } from './types';

const originalTimezone = process.env.TZ;
let now: Date;
beforeEach(() => {
    process.env.TZ = 'UTC';
    now = new Date(2026, 11, 29, 14, 0);
});
afterEach(() => {
    if (originalTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = originalTimezone;
});

const strings = await loadTranslations('en');
const t = (key: string) => strings[key] ?? key;
const formatDate = createDateFormatter({ language: 'en', dateFormat: 'ymd', timeFormat: '24h' });

const task = (id: string, dueDate?: string, extra: Partial<Task> = {}): Task => ({
    id, title: id, status: 'next', tags: [], contexts: [], dueDate,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', ...extra,
});
const shown = (tasks: Task[], extra: Partial<Parameters<typeof buildDueDateSections>[0]> = {}) =>
    buildDueDateSections({ tasks, t, now, formatDate, ...extra }).map((section) => [section.title, section.tasks.map(({ id }) => id)]);

describe('due date groups (#1621)', () => {
    it('goes from overdue over one heading per day to earlier and no due date', () => {
        const sections = buildDueDateSections({ t, now, formatDate, tasks: [
            task('none'), task('far', '2027-01-20'), task('past meeting', '2026-12-01', { status: 'reference' }),
            task('weekday', '2027-01-04'), task('week later', '2027-01-05'), task('tomorrow', '2026-12-30'),
            task('late', '2026-12-28'), task('today', '2026-12-29'), task('meeting', '2026-12-30', { status: 'reference' }),
        ] });
        expect(sections.map(({ id, title, tasks, muted }) => [id, title, tasks.map((item) => item.id), muted])).toEqual([
            ['dueDate:overdue', 'Overdue', ['late'], false],
            ['dueDate:today', 'Today', ['today'], false],
            ['dueDate:tomorrow', 'Tomorrow', ['tomorrow', 'meeting'], false],
            ['dueDate:2027-01-04', 'Monday', ['weekday'], false],
            ['dueDate:2027-01-05', '2027-01-05', ['week later'], false],
            ['dueDate:2027-01-20', '2027-01-20', ['far'], false],
            ['dueDate:earlier', 'Earlier', ['past meeting'], false],
            ['dueDate:none', 'No due date', ['none'], true],
        ]);
    });

    it('calls only open tasks overdue', () => {
        const past = '2026-12-20';
        expect(shown([
            ...(['inbox', 'next', 'waiting', 'someday'] as const).map((status) => task(status, past, { status })),
            ...(['reference', 'done', 'archived'] as const).map((status) => task(status, past, { status })),
        ])).toEqual([
            ['Overdue', ['inbox', 'next', 'waiting', 'someday']],
            ['Earlier', ['reference', 'done', 'archived']],
        ]);
    });

    it('keeps a task whose time has passed today under Today', () => {
        expect(shown([task('morning', '2026-12-29T09:00')])).toEqual([['Today', ['morning']]]);
    });

    it('puts timed tasks of one day first, by time, and keeps the list order otherwise', () => {
        const byTitle = sortTasksBy([
            task('d', '2026-12-30T08:30'), task('a', '2026-12-30'), task('c', '2026-12-30T15:00'), task('b', '2026-12-30T09:15'),
            task('z', '2026-12-10T08:00'), task('y', '2026-12-20T07:00'), task('x', '2026-12-01'),
        ], 'title');
        expect(shown(byTitle)).toEqual([
            ['Overdue', ['x', 'y', 'z']],
            ['Tomorrow', ['d', 'b', 'c', 'a']],
        ]);
    });

    it('keeps the order it receives inside a day when asked', () => {
        const tasks = [task('untimed', '2026-12-30'), task('ten', '2026-12-30T10:00'), task('nine', '2026-12-30T09:00')];
        expect(shown(tasks, { keepOrder: true })).toEqual([['Tomorrow', ['untimed', 'ten', 'nine']]]);
        expect(shown(tasks)).toEqual([['Tomorrow', ['nine', 'ten', 'untimed']]]);
    });

    it('treats an unreadable date as no due date', () => {
        expect(shown([task('odd', 'someday maybe')])).toEqual([['No due date', ['odd']]]);
    });

    it('moves the headings on with the day', () => {
        const tasks = [task('today', '2026-12-29'), task('tomorrow', '2026-12-30')];
        expect(shown(tasks, { now: new Date(2026, 11, 30, 0, 0, 1) })).toEqual([['Overdue', ['today']], ['Today', ['tomorrow']]]);
    });

    it('writes each day as a Focus row writes it', () => {
        now = new Date(2026, 2, 2, 9, 0);
        for (const dateFormatting of [{ language: 'en', dateFormat: 'ymd' }, { language: 'de', dateFormat: 'dmy' }, { language: 'en', calendarSystem: 'jalali' }]) {
            for (const value of ['2026-03-02', '2026-03-03', '2026-03-08', '2026-03-09', '2026-11-20', '2027-01-20']) {
                const heading = buildDueDateSections({ tasks: [task('a', value)], t, now, formatDate: createDateFormatter(dateFormatting) })[0].title;
                expect(heading).toBe(formatTaskScheduleDisplay({ value, kind: 'due', relative: true, dateFormatting, now, t })!.label);
            }
        }
    });

    it('leaves a task that was just completed under its heading', () => {
        const open = task('late', '2026-12-28');
        const completed: Task = { ...open, status: 'done', dueDate: undefined };
        expect(shown([completed], { recentlyCompleted: new Map([[open.id, open]]) })).toEqual([['Overdue', ['late']]]);
    });

    it('uses the local day of a stored instant', () => {
        process.env.TZ = 'Pacific/Kiritimati';
        now = new Date(2026, 11, 29, 14, 0);
        expect(shown([task('instant', '2026-12-29T11:00:00.000Z')])).toEqual([['Tomorrow', ['instant']]]);
    });

    it('is one of the shared list groups', () => {
        const items = buildTaskGroupSections({
            groupBy: 'dueDate', tasks: [task('today', '2026-12-29'), task('none')], areas: [], projectById: new Map(), t, now, formatDate,
            collapsedGroupIds: new Set(['dueDate:none']),
        });
        expect(items).toEqual([
            { type: 'section', id: 'dueDate:today', title: 'Today', count: 1, muted: false, collapsible: true, collapsed: false },
            { type: 'task', task: expect.objectContaining({ id: 'today' }), groupId: 'dueDate:today' },
            { type: 'section', id: 'dueDate:none', title: 'No due date', count: 1, muted: true, collapsible: true, collapsed: true },
        ]);
    });
});
