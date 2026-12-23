import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { SqliteAdapter } from '@mindwtr/core';

import { createService, type MindwtrService } from './service.js';

const REAL_SQLITE_TEST_TIMEOUT_MS = 30_000;
const LONGEST_SAVE_RETRY_DELAY_MS = 6_400;
const LOCKED = 'SQLITE_BUSY: database is locked';
const at = '2026-12-01T09:00:00.000Z';
const seed = {
  tasks: [
    { id: 'seen-by-app', title: 'App task', status: 'next', tags: [], contexts: [], createdAt: at, updatedAt: at, rev: 1, revBy: 'desktop' },
    { id: 'plain', title: 'Plain', status: 'next', tags: [], contexts: [], createdAt: at, updatedAt: at, rev: 1, revBy: 'desktop' },
    { id: 'weekly', title: 'Weekly', status: 'next', dueDate: '2026-12-02', recurrence: { rule: 'weekly', strategy: 'strict' }, tags: [], contexts: [], createdAt: at, updatedAt: at, rev: 1, revBy: 'desktop' },
  ],
  projects: [{ id: 'home', title: 'Home', status: 'active', color: '#6B7280', order: 0, tagIds: [], createdAt: at, updatedAt: at, rev: 1, revBy: 'desktop' }],
  sections: [], areas: [], people: [], settings: { deviceId: 'desktop' },
};

describe('SQLite writes that collide with the app', () => {
  const realSetTimeout = globalThis.setTimeout;
  let dir = '';
  let service: MindwtrService;
  let outside: Database;
  let restore: (() => void)[] = [];

  const count = (table: string, column: string, value: string): number => (
    outside.prepare(`SELECT count(*) AS total FROM ${table} WHERE ${column} = ?`).get(value) as { total: number }
  ).total;
  const appEditsAnotherTask = () => outside.prepare("UPDATE tasks SET rev = rev + 1 WHERE id = 'seen-by-app'").run();

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'mindwtr-mcp-write-retries-'));
    writeFileSync(join(dir, 'data.json'), JSON.stringify(seed));
    const dbPath = join(dir, 'mindwtr.db');
    const importer = createService({ dbPath, readonly: false });
    await importer.addArea({ name: 'Imported' });
    await importer.close();
    outside = new Database(dbPath);
    outside.exec('PRAGMA busy_timeout = 5000');
    service = createService({ dbPath, readonly: false });
    await service.updateArea({ id: (await service.listAreas())[0]!.id, icon: 'home' });
    const timers = spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, delay = 0) => (
      realSetTimeout(run, delay <= LONGEST_SAVE_RETRY_DELAY_MS ? 0 : delay)
    )) as never);
    restore = [() => timers.mockRestore()];
  });

  afterEach(async () => {
    for (const undo of restore) undo();
    await service.close();
    outside.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const loseOneSaveThenFailOneReload = () => {
    const realSave = SqliteAdapter.prototype.saveData;
    const realRead = SqliteAdapter.prototype.getData;
    const seen = { conflicts: 0, failedReloads: 0 };
    const save = spyOn(SqliteAdapter.prototype, 'saveData').mockImplementation(async function (this: SqliteAdapter, ...args: Parameters<typeof realSave>) {
      if (seen.conflicts === 0) {
        seen.conflicts += 1;
        appEditsAnotherTask();
      }
      return realSave.apply(this, args);
    });
    const read = spyOn(SqliteAdapter.prototype, 'getData').mockImplementation(async function (this: SqliteAdapter, ...args: Parameters<typeof realRead>) {
      if (seen.conflicts === 1 && seen.failedReloads === 0) {
        seen.failedReloads += 1;
        throw new Error(LOCKED);
      }
      return realRead.apply(this, args);
    });
    restore.push(() => save.mockRestore(), () => read.mockRestore());
    return seen;
  };

  const creations: { kind: string; table: string; column: string; create: (name: string) => Promise<{ id: string }> }[] = [
    { kind: 'task', table: 'tasks', column: 'title', create: (title) => service.addTask({ title }) },
    { kind: 'project', table: 'projects', column: 'title', create: (title) => service.addProject({ title }) },
    { kind: 'section', table: 'sections', column: 'title', create: (title) => service.addSection({ projectId: 'home', title }) },
    { kind: 'area', table: 'areas', column: 'name', create: (name) => service.addArea({ name }) },
    { kind: 'person', table: 'people', column: 'name', create: (name) => service.addPerson({ name }) },
  ];

  for (const { kind, table, column, create } of creations) {
    test(`a new ${kind} reported as saved is on disk once, after a lost save and a failed reload`, async () => {
      const seen = loseOneSaveThenFailOneReload();
      const created = await create(`New ${kind}`);
      expect(seen).toEqual({ conflicts: 1, failedReloads: 1 });
      expect(count(table, column, `New ${kind}`)).toBe(1);
      expect(count(table, 'id', created.id)).toBe(1);
      expect(outside.prepare("SELECT rev FROM tasks WHERE id = 'seen-by-app'").get()).toEqual({ rev: 2 });
    }, REAL_SQLITE_TEST_TIMEOUT_MS);
  }

  test('a write whose reload never succeeds fails instead of reporting success', async () => {
    const read = spyOn(SqliteAdapter.prototype, 'getData').mockImplementation(async () => { throw new Error(LOCKED); });
    restore.push(() => read.mockRestore());
    for (const { create, table, column, kind } of creations) {
      await expect(create(`Never ${kind}`)).rejects.toThrow('database is locked');
      expect(count(table, column, `Never ${kind}`)).toBe(0);
    }
  }, REAL_SQLITE_TEST_TIMEOUT_MS);

  test('an edited and a completed task are stored once when the first save meets a short lock', async () => {
    const realSaveTask = SqliteAdapter.prototype.saveTask;
    let locks = 0;
    const save = spyOn(SqliteAdapter.prototype, 'saveTask').mockImplementation(async function (this: SqliteAdapter, ...args: Parameters<typeof realSaveTask>) {
      if (locks === 0) {
        locks += 1;
        throw new Error(LOCKED);
      }
      return realSaveTask.apply(this, args);
    });
    restore.push(() => save.mockRestore());
    await service.updateTask({ id: 'plain', title: 'Edited once' });
    expect(locks).toBe(1);
    locks = 0;
    await service.completeTask('seen-by-app');
    expect(locks).toBe(1);
    expect(outside.prepare("SELECT id, title, status, rev FROM tasks WHERE id IN ('plain', 'seen-by-app') ORDER BY id").all()).toEqual([
      { id: 'plain', title: 'Edited once', status: 'next', rev: 2 },
      { id: 'seen-by-app', title: 'App task', status: 'done', rev: 2 },
    ]);
  }, REAL_SQLITE_TEST_TIMEOUT_MS);

  test('completing a repeating task creates one follow-up when the save meets a short lock', async () => {
    const realSave = SqliteAdapter.prototype.saveData;
    let locks = 0;
    const save = spyOn(SqliteAdapter.prototype, 'saveData').mockImplementation(async function (this: SqliteAdapter, ...args: Parameters<typeof realSave>) {
      if (locks < 6) {
        locks += 1;
        throw new Error(LOCKED);
      }
      return realSave.apply(this, args);
    });
    restore.push(() => save.mockRestore());
    await service.completeTask('weekly');
    expect(locks).toBe(6);
    expect(outside.prepare("SELECT status, count(*) AS total FROM tasks WHERE title = 'Weekly' GROUP BY status ORDER BY status").all())
      .toEqual([{ status: 'done', total: 1 }, { status: 'next', total: 1 }]);
  }, REAL_SQLITE_TEST_TIMEOUT_MS);
});
