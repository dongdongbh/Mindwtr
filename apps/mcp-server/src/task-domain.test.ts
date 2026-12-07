import { describe, expect, test } from 'bun:test';

import type { Area, Project, Task } from './queries.js';
import {
  calendarDayKey,
  evaluateMcpTaskListQuery,
  normalizeMcpAddTaskInput,
  normalizeMcpProjectRow,
  normalizeMcpUpdateTaskPatch,
  sortMcpAreas,
} from './task-domain.js';

const iso = '2026-05-01T10:00:00.000Z';

const makeTask = (overrides: Partial<Task> = {}): Task => ({
  id: 't-1',
  title: 'Task',
  status: 'next',
  tags: [],
  contexts: [],
  createdAt: iso,
  updatedAt: iso,
  ...overrides,
});

describe('task-domain', () => {
  test('buckets dueDates in UTC or local calendar mode while rejecting invalid timestamps', () => {
    expect(calendarDayKey('2026-05-10T23:30:00-04:00', 'utc')).toBe('2026-05-11');
    expect(calendarDayKey('2026-03-10T02:00:00+05:00', 'utc')).toBe('2026-03-09');
    expect(calendarDayKey('2026-05-10T23:30', 'utc')).toBe('2026-05-10');
    expect(calendarDayKey('2026-05-10', 'utc')).toBe('2026-05-10');
    expect(calendarDayKey('2026-10-11T25:30', 'utc')).toBe('');
    expect(calendarDayKey('2026-10-11T25:30', 'local')).toBe('');
    expect(calendarDayKey(undefined, 'utc')).toBe('');

    const localLate = new Date(2026, 9, 11, 23, 30).toISOString();
    expect(calendarDayKey(localLate, 'local')).toBe('2026-10-11');

    const tasks = [
      makeTask({ id: 'utc-rollover', title: 'Rollover', dueDate: '2026-05-10T23:30:00-04:00' }),
      makeTask({ id: 'utc-same', title: 'Same', dueDate: '2026-05-10T12:00:00Z' }),
      makeTask({ id: 'invalid-time', title: 'Invalid', dueDate: '2026-05-11T25:30' }),
    ];
    expect(
      evaluateMcpTaskListQuery({ tasks, projects: [] }, { dueDateFrom: '2026-05-11', dueDateTo: '2026-05-11' })
        .map((task) => task.id),
    ).toEqual(['utc-rollover']);
  });

  test('breaks sort ties in deterministic ASCII code-point order independent of sortOrder', () => {
    const tasks = [
      makeTask({ id: 't-b', title: 'Same', priority: 'high' }),
      makeTask({ id: 't-A', title: 'Same', priority: 'high' }),
      makeTask({ id: 't-a', title: 'Same', priority: 'high' }),
    ];
    expect(
      evaluateMcpTaskListQuery({ tasks, projects: [] }, { sortBy: 'priority', sortOrder: 'desc' }).map((task) => task.id),
    ).toEqual(['t-A', 't-a', 't-b']);
    expect(
      evaluateMcpTaskListQuery({ tasks, projects: [] }, { sortBy: 'priority', sortOrder: 'asc' }).map((task) => task.id),
    ).toEqual(['t-A', 't-a', 't-b']);
  });

  test('sorts live areas by order asc then updatedAt desc and normalizes project orderNum', () => {
    const areas: Area[] = [
      { id: 'a-deleted', name: 'Deleted', order: 0, createdAt: iso, updatedAt: '2026-05-03T00:00:00.000Z', deletedAt: iso },
      { id: 'a-old', name: 'Old', order: 1, createdAt: iso, updatedAt: '2026-05-01T00:00:00.000Z' },
      { id: 'a-new', name: 'New', order: 1, createdAt: iso, updatedAt: '2026-05-02T00:00:00.000Z' },
      { id: 'a-first', name: 'First', order: 0, createdAt: iso, updatedAt: '2026-05-01T00:00:00.000Z' },
    ];
    expect(sortMcpAreas(areas).map((area) => area.id)).toEqual(['a-first', 'a-new', 'a-old']);

    const project: Project = {
      id: 'p-1',
      title: 'Project',
      status: 'active',
      color: '#123456',
      order: 3,
      tagIds: [],
      createdAt: iso,
      updatedAt: iso,
    };
    expect(normalizeMcpProjectRow(project).orderNum).toBe(3);
  });

  test('normalizes add and update task payloads for both preserve-null and undefined modes', () => {
    const created = normalizeMcpAddTaskInput({
      title: 'Plan trip',
      contexts: ['@home'],
      tags: ['#travel'],
      dueReminderLeadMinutes: 30,
      viewSectionIds: { someday: 'trips' },
    });
    expect(created.title).toBe('Plan trip');
    expect(created.props).toMatchObject({
      contexts: ['@home'],
      tags: ['#travel'],
      dueReminderLeadMinutes: 30,
      viewSectionIds: { someday: 'trips' },
    });

    const patchPreserveNull = normalizeMcpUpdateTaskPatch({
      id: 't-1',
      projectId: null,
      contexts: null,
      dueReminderLeadMinutes: null,
      recurrence: null,
    }, { nullMode: 'preserve-null' });
    expect(patchPreserveNull).toEqual({
      projectId: null,
      contexts: [],
      dueReminderLeadMinutes: 0,
      recurrence: null,
    });

    const patchUndefined = normalizeMcpUpdateTaskPatch({
      id: 't-1',
      projectId: null,
      contexts: null,
      dueReminderLeadMinutes: null,
      recurrence: null,
    }, { nullMode: 'undefined' });
    expect(patchUndefined).toEqual({
      projectId: undefined,
      contexts: [],
      dueReminderLeadMinutes: 0,
      recurrence: undefined,
    });

    expect(() => normalizeMcpAddTaskInput({
      title: 'Bad links',
      attachments: [{ title: 'Bad', uri: '' }],
    }, { attachmentsMode: 'inputs' })).toThrow('Invalid task link attachments.');
  });
});
