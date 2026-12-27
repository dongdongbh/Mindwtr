import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { createService, type MindwtrService } from './service.js';

const REAL_SQLITE_TEST_TIMEOUT_MS = 30_000;
const at = '2026-12-20T09:00:00.000Z';
const base = { createdAt: at, updatedAt: at, rev: 1, revBy: 'desktop' };
const library = {
  tasks: [{ id: 'task', title: 'Task', status: 'next', areaId: 'work', tags: [], contexts: [], ...base }],
  projects: [{ id: 'project', title: 'Project', status: 'active', color: '#111111', order: 0, tagIds: [], areaId: 'work', areaTitle: 'Work', ...base }],
  sections: [],
  areas: [
    { id: 'work', name: 'Work', color: '#111111', order: 0, ...base },
    { id: 'home', name: 'Home', color: '#222222', order: 1, ...base },
    { id: 'old', name: 'Old', color: '#333333', order: 2, ...base, deletedAt: at },
  ],
  people: [],
  settings: { deviceId: 'desktop' },
};

describe('renaming an area in SQLite mode', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mindwtr-mcp-area-rename-'));
  let service: MindwtrService;
  let outside: Database;
  const snapshot = (): string => JSON.stringify(['tasks', 'projects', 'areas']
    .map((table) => outside.prepare(`SELECT * FROM ${table} ORDER BY id`).all()));

  beforeAll(async () => {
    writeFileSync(join(dir, 'data.json'), JSON.stringify(library));
    service = createService({ dbPath: join(dir, 'mindwtr.db'), readonly: false });
    await service.updateProject({ id: 'project', supportNotes: 'Ready' });
    outside = new Database(join(dir, 'mindwtr.db'));
  }, REAL_SQLITE_TEST_TIMEOUT_MS);

  afterAll(async () => {
    await service.close();
    outside.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test('a name that another live area has is refused as Cloud refuses it, and nothing changes', async () => {
    const before = snapshot();
    await expect(service.updateArea({ id: 'work', name: ' hOME ', color: '#abcdef' }))
      .rejects.toMatchObject({ code: 'validation_error', message: 'Area name already exists' });
    expect(snapshot()).toBe(before);
  }, REAL_SQLITE_TEST_TIMEOUT_MS);

  test('its own name in other capitals, a new color and the name of a deleted area still work', async () => {
    expect(await service.updateArea({ id: 'work', name: 'WORK' })).toMatchObject({ id: 'work', name: 'WORK' });
    expect(await service.updateArea({ id: 'work', color: '#abcdef' })).toMatchObject({ name: 'WORK', color: '#abcdef' });
    expect(await service.updateArea({ id: 'work', name: 'Old' })).toMatchObject({ id: 'work', name: 'Old' });
    expect((await service.listAreas()).map(({ id }) => id).sort()).toEqual(['home', 'work']);
    expect((await service.getTask({ id: 'task' })).areaId).toBe('work');
  }, REAL_SQLITE_TEST_TIMEOUT_MS);
});
