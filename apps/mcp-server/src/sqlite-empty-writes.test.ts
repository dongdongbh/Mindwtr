import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { mergeAppData, type AppData } from '@mindwtr/core';

import { createService, type MindwtrService } from './service.js';

const REAL_SQLITE_TEST_TIMEOUT_MS = 30_000;
const TABLES = ['tasks', 'projects', 'sections', 'areas', 'people', 'settings'] as const;
const at = '2026-12-01T09:00:00.000Z';
const today = new Date().toISOString();
const base = { createdAt: at, updatedAt: at, rev: 1, revBy: 'phone' };
const link = { id: 'link', kind: 'link', title: 'Map', uri: 'https://example.com/map', createdAt: at, updatedAt: at };
const library = {
  tasks: [
    { id: 'call', title: 'Call', status: 'next', tags: ['#a'], contexts: ['@phone'], description: 'Ask', attachments: [link], ...base },
    { id: 'finished', title: 'Finished', status: 'done', completedAt: today, tags: [], contexts: [], ...base },
    { id: 'weekly', title: 'Weekly', status: 'done', completedAt: today, recurrence: { rule: 'weekly', strategy: 'strict' }, dueDate: today.slice(0, 10), tags: [], contexts: [], ...base },
    { id: 'inside', title: 'Inside', status: 'next', projectId: 'garden', sectionId: 'spring', tags: [], contexts: [], ...base },
  ],
  projects: [
    { id: 'garden', title: 'Garden', status: 'active', color: '#111111', order: 0, tagIds: [], areaId: 'home', areaTitle: 'Home', attachments: [link], ...base },
    { id: 'old', title: 'Old', status: 'archived', archivedAt: at, color: '#111111', order: 1, tagIds: [], ...base },
  ],
  sections: [{ id: 'spring', title: 'Spring', projectId: 'garden', order: 0, ...base }],
  areas: [{ id: 'home', name: 'Home', color: '#111111', order: 0, ...base }],
  people: [{ id: 'ann', name: 'Ann', ...base }],
  settings: { deviceId: 'desktop' },
};

describe('SQLite writes that change nothing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mindwtr-mcp-empty-writes-'));
  const dbPath = join(dir, 'mindwtr.db');
  let service: MindwtrService;
  let outside: Database;
  const snapshot = (): string => JSON.stringify(TABLES.map((table) => outside.prepare(`SELECT * FROM ${table} ORDER BY id`).all()));
  const revision = (table: string, id: string) => outside.prepare(`SELECT rev, updatedAt FROM ${table} WHERE id = ?`).get(id) as { rev: number; updatedAt: string };

  beforeAll(async () => {
    writeFileSync(join(dir, 'data.json'), JSON.stringify(library));
    service = createService({ dbPath, readonly: false });
    await service.updateArea({ id: 'home', icon: 'house' });
    outside = new Database(dbPath);
  }, REAL_SQLITE_TEST_TIMEOUT_MS);

  afterAll(async () => {
    await service.close();
    outside.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const emptyWrites: [string, string, string, () => Promise<{ rev?: number; updatedAt: string }>][] = [
    ['a task title with extra spaces', 'tasks', 'call', () => service.updateTask({ id: 'call', title: ' Call ' })],
    ['several unchanged task fields', 'tasks', 'call', () => service.updateTask({ id: 'call', status: 'next', tags: ['#a'], contexts: ['@phone'], description: 'Ask' })],
    ['clearing an empty task date', 'tasks', 'call', () => service.updateTask({ id: 'call', dueDate: null })],
    ['the same task links', 'tasks', 'call', () => service.updateTask({ id: 'call', attachments: [{ title: 'Map', uri: 'https://example.com/map' }] })],
    ['completing a done task', 'tasks', 'finished', () => service.completeTask('finished')],
    ['completing a done repeating task', 'tasks', 'weekly', () => service.completeTask('weekly')],
    ['a project title', 'projects', 'garden', () => service.updateProject({ id: 'garden', title: 'Garden', areaId: 'home' })],
    ['the same project links', 'projects', 'garden', () => service.updateProject({ id: 'garden', attachments: [{ title: 'Map', uri: 'https://example.com/map' }] })],
    ['archiving an archived project', 'projects', 'old', () => service.updateProject({ id: 'old', status: 'archived' })],
    ['a section title', 'sections', 'spring', () => service.updateSection({ id: 'spring', title: 'Spring' })],
    ['an area name and color', 'areas', 'home', () => service.updateArea({ id: 'home', name: 'Home', color: '#111111' })],
    ['a person name', 'people', 'ann', () => service.updatePerson({ id: 'ann', name: 'Ann' })],
    ['renaming a person to the same name', 'people', 'ann', () => service.renamePerson({ id: 'ann', name: 'Ann' })],
  ];

  for (const [name, table, id, write] of emptyWrites) {
    test(`${name}: the stored library stays exactly as it was`, async () => {
      const before = snapshot();
      const reply = await write();
      expect(snapshot()).toBe(before);
      expect({ rev: reply.rev, updatedAt: reply.updatedAt }).toEqual(revision(table, id));
    }, REAL_SQLITE_TEST_TIMEOUT_MS);
  }

  test('an empty write no longer beats an edit made offline on the phone', async () => {
    const reply = await service.updateTask({ id: 'call', title: 'Call' });
    const other = { projects: [], sections: [], areas: [], people: [], settings: {} };
    const phone = { ...library.tasks[0]!, title: 'Call Ann', rev: 2, updatedAt: '2026-12-02T09:00:00.000Z' };
    const merged = mergeAppData({ tasks: [reply], ...other } as unknown as AppData, { tasks: [phone], ...other } as unknown as AppData);
    expect(merged.tasks.map((task) => task.title)).toEqual(['Call Ann']);
  }, REAL_SQLITE_TEST_TIMEOUT_MS);

  test('a real change right after an empty write is stored with one new revision', async () => {
    await service.updateTask({ id: 'call', title: 'Call' });
    const before = revision('tasks', 'call').rev;
    expect(await service.updateTask({ id: 'call', title: 'Call back' })).toMatchObject({ title: 'Call back', rev: before + 1 });
    expect(revision('tasks', 'call').rev).toBe(before + 1);
    await service.updateSection({ id: 'spring', title: 'Spring' });
    expect(await service.updateSection({ id: 'spring', title: 'Summer' })).toMatchObject({ title: 'Summer', rev: 2 });
    expect(outside.prepare("SELECT title, rev FROM sections WHERE id = 'spring'").get()).toEqual({ title: 'Summer', rev: 2 });
  }, REAL_SQLITE_TEST_TIMEOUT_MS);

  test('a write that changes only other rows is still stored', async () => {
    await service.updateTask({ id: 'call', assignedTo: 'Ann' });
    await service.renamePerson({ id: 'ann', name: 'Ann B', updateTasks: true });
    expect(outside.prepare("SELECT assignedTo FROM tasks WHERE id = 'call'").get()).toEqual({ assignedTo: 'Ann B' });
    await service.updateProject({ id: 'garden', status: 'archived' });
    expect(outside.prepare("SELECT status FROM tasks WHERE id = 'inside'").get()).toEqual({ status: 'done' });
  }, REAL_SQLITE_TEST_TIMEOUT_MS);
});
