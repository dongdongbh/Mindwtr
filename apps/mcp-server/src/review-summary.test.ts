import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import type { AppData } from '@mindwtr/core';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import { createCloudService } from './cloud-service.js';
import { registerMindwtrTools } from './index.js';
import { createLocalApiService } from './local-api-service.js';
import type { Project, Task } from './queries.js';
import { buildReviewSummary } from './review-summary.js';
import { createService, type MindwtrService } from './service.js';

const at = (month: number, day: number, hour = 0, minute = 0): string => new Date(2026, month - 1, day, hour, minute).toISOString();
const now = new Date(2026, 2, 18, 12, 0);
const daysBeforeNow = (days: number): string => new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString();
const fresh = now.toISOString();

const task = (id: string, fields: Partial<Task>): Task => ({ id, title: id, status: 'next', tags: [], contexts: [], createdAt: fresh, updatedAt: fresh, ...fields });
const project = (id: string, fields: Partial<Project> = {}): Project => ({ id, title: id, status: 'active', color: '#000000', order: 0, tagIds: [], createdAt: fresh, updatedAt: fresh, ...fields });

const boundaryTasks: Task[] = [
  task('done-week-start', { status: 'done', completedAt: at(3, 16), updatedAt: at(3, 16) }),
  task('done-before-week', { status: 'done', completedAt: at(3, 15, 23, 59), updatedAt: at(3, 15, 23, 59) }),
  task('done-deleted', { status: 'done', completedAt: at(3, 17), deletedAt: at(3, 17) }),
  task('due-yesterday', { dueDate: '2026-03-17' }),
  task('due-today', { dueDate: '2026-03-18' }),
  task('done-overdue', { status: 'done', dueDate: '2026-03-01', completedAt: at(3, 1) }),
  task('reference-overdue', { status: 'reference', dueDate: '2026-03-01' }),
  task('archived-overdue', { status: 'archived', dueDate: '2026-03-01', completedAt: at(3, 1) }),
  task('done-due-soon', { status: 'done', dueDate: '2026-03-20', completedAt: at(3, 1) }),
  task('reference-due-soon', { status: 'reference', dueDate: '2026-03-20', startTime: '2026-03-19' }),
  task('waiting-15-days', { status: 'waiting', updatedAt: daysBeforeNow(15) }),
  task('waiting-14-days', { status: 'waiting', updatedAt: daysBeforeNow(14) }),
  task('next-20-days', { updatedAt: daysBeforeNow(20) }),
  task('due-in-6-days', { dueDate: '2026-03-24' }),
  task('due-in-7-days', { dueDate: '2026-03-25' }),
  task('starts-this-morning', { startTime: at(3, 18, 9) }),
  task('project-next-step', { projectId: 'project-with-next' }),
  task('project-waiting-step', { status: 'waiting', projectId: 'project-waiting-only' }),
];

const boundaryProjects: Project[] = [
  project('project-empty', { updatedAt: daysBeforeNow(20) }),
  project('project-with-next'),
  project('project-waiting-only'),
  project('project-someday', { status: 'someday' }),
];

const ids = (list: { items: Array<{ id: string }> }) => list.items.map((item) => item.id);

describe('review summary lists', () => {
  const summary = buildReviewSummary({ tasks: boundaryTasks, projects: boundaryProjects, sections: [], settings: { weekStart: 'monday' } }, { now });

  test('completed this week starts at the Weekly Review week start and keeps the completion date', () => {
    expect(summary.completedThisWeek.since).toBe(at(3, 16));
    expect(summary.completedThisWeek.items).toEqual([{ id: 'done-week-start', title: 'done-week-start', completedAt: at(3, 16) }]);
    expect(summary.completedThisWeek.count).toBe(1);
  });

  test('overdue holds open tasks due before today, not tasks due today', () => {
    expect(summary.overdue.items).toEqual([{ id: 'due-yesterday', title: 'due-yesterday', dueDate: '2026-03-17' }]);
  });

  test('stale Waiting For holds waiting tasks unchanged for more than 14 days, not stale next steps or projects', () => {
    expect(summary.staleWaiting.items).toEqual([{ id: 'waiting-15-days', title: 'waiting-15-days', daysStale: 15, updatedAt: daysBeforeNow(15) }]);
  });

  test('projects without a next action hold active projects with no next or waiting step', () => {
    expect(ids(summary.projectsWithoutNextAction)).toEqual(['project-empty']);
  });

  test('upcoming holds due and start dates from today through the next 6 days', () => {
    expect(summary.upcoming.items).toEqual([
      { id: 'starts-this-morning', title: 'starts-this-morning', kind: 'start', date: at(3, 18, 9) },
      { id: 'due-today', title: 'due-today', kind: 'due', date: '2026-03-18' },
      { id: 'due-in-6-days', title: 'due-in-6-days', kind: 'due', date: '2026-03-24' },
    ]);
  });

  test('a limit caps each list and the count still reports every match', () => {
    const capped = buildReviewSummary({ tasks: boundaryTasks, projects: boundaryProjects, sections: [], settings: { weekStart: 'monday' } }, { now, limit: 1 });
    expect(capped.upcoming.count).toBe(3);
    expect(ids(capped.upcoming)).toEqual(['starts-this-morning']);
  });

  test('without settings the summary says it used the default week start', () => {
    const noSettings = buildReviewSummary({ tasks: boundaryTasks, projects: boundaryProjects, sections: [], settings: null }, { now });
    const systemWeekStart = buildReviewSummary({ tasks: boundaryTasks, projects: boundaryProjects, sections: [], settings: {} }, { now });
    expect(noSettings.completedThisWeek.since).toBe(systemWeekStart.completedThisWeek.since);
    expect(noSettings.notes?.length).toBe(1);
    expect(summary.notes).toBeUndefined();
  });
});

describe('review summary tool in every backend', () => {
  const live = new Date();
  const liveIso = live.toISOString();
  const data: AppData = {
    tasks: [
      { id: 'overdue', title: 'Overdue', status: 'next', dueDate: '2000-01-01', tags: [], contexts: [], createdAt: liveIso, updatedAt: liveIso },
      { id: 'done-now', title: 'Done now', status: 'done', completedAt: new Date(live.getTime() - 1000).toISOString(), tags: [], contexts: [], createdAt: liveIso, updatedAt: liveIso },
      { id: 'deleted-overdue', title: 'Deleted', status: 'next', dueDate: '2000-01-01', deletedAt: liveIso, tags: [], contexts: [], createdAt: liveIso, updatedAt: liveIso },
    ],
    projects: [
      { id: 'empty', title: 'Empty', status: 'active', color: '#000000', order: 0, tagIds: [], createdAt: liveIso, updatedAt: liveIso },
      { id: 'deleted-empty', title: 'Deleted empty', status: 'active', color: '#000000', order: 0, tagIds: [], createdAt: liveIso, updatedAt: liveIso, deletedAt: liveIso },
    ],
    sections: [],
    areas: [],
    people: [],
    settings: { weekStart: 'monday' },
  };
  let tempDir = '';
  let local: MindwtrService;
  const cloud = createCloudService({ url: 'https://mindwtr.example.com', token: 'token', fetcher: async () => new Response(JSON.stringify(data)) });
  const localApi = createLocalApiService({
    url: 'http://127.0.0.1:43123',
    token: 'token',
    fetcher: async (input) => {
      const url = new URL(String(input));
      const live = <T extends { deletedAt?: string }>(items: T[]) => items.filter((item) => !item.deletedAt);
      if (url.pathname === '/tasks') return new Response(JSON.stringify({ tasks: url.searchParams.get('deleted') === '1' ? data.tasks : live(data.tasks) }));
      if (url.pathname === '/projects') return new Response(JSON.stringify({ projects: data.projects }));
      if (url.pathname === '/sections') return new Response(JSON.stringify({ sections: [] }));
      return new Response(JSON.stringify({ error: 'Not found' }), { status: 404 });
    },
  });

  beforeAll(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'mindwtr-mcp-review-summary-'));
    writeFileSync(join(tempDir, 'data.json'), JSON.stringify(data));
    local = createService({ dbPath: join(tempDir, 'mindwtr.db'), readonly: true });
  });

  afterAll(async () => {
    await local.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  const callSummary = async (service: MindwtrService, localApiMode: boolean) => {
    let handler: ((input: Record<string, unknown>) => Promise<{ isError?: boolean; content: Array<{ text: string }> }>) | undefined;
    const server = {
      registerTool: (name: string, _meta: unknown, registered: typeof handler) => { if (name === 'mindwtr_get_review_summary') handler = registered; },
    } as unknown as McpServer;
    registerMindwtrTools(server, service, true, { localApi: localApiMode });
    expect(handler === undefined).toBe(false);
    const result = await handler!({});
    expect(result.isError).toBeUndefined();
    return JSON.parse(result.content[0]!.text) as ReturnType<typeof buildReviewSummary>;
  };

  test('direct database, Cloud and Local API serve the same lists without write access', async () => {
    for (const [service, localApiMode] of [[local, false], [cloud, false], [localApi as MindwtrService, true]] as const) {
      const summary = await callSummary(service, localApiMode);
      expect(ids(summary.overdue)).toEqual(['overdue']);
      expect(ids(summary.completedThisWeek)).toEqual(['done-now']);
      expect(ids(summary.projectsWithoutNextAction)).toEqual(['empty']);
      expect(summary.staleWaiting.count).toBe(0);
      expect(summary.upcoming.count).toBe(0);
      expect(summary.notes === undefined).toBe(!localApiMode);
    }
  });
});
