import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { createService, type MindwtrService } from './service.js';

const REAL_SQLITE_TEST_TIMEOUT_MS = 30_000;
const at = '2026-12-20T09:00:00.000Z';
const base = { createdAt: at, updatedAt: at, rev: 1, revBy: 'desktop' };
const deleted = { ...base, deletedAt: at };
const library = {
  tasks: [
    { id: 'weekly', title: 'Weekly', status: 'next', dueDate: '2026-12-21', recurrence: { rule: 'weekly', strategy: 'strict' }, tags: [], contexts: [], ...deleted },
    { id: 'restorable', title: 'Restorable', status: 'next', tags: [], contexts: [], ...deleted },
  ],
  projects: [
    { id: 'live', title: 'Live', status: 'active', color: '#111111', order: 0, tagIds: [], ...base },
    { id: 'project', title: 'Project', status: 'active', color: '#111111', order: 1, tagIds: [], ...deleted },
  ],
  sections: [{ id: 'section', title: 'Section', projectId: 'live', order: 0, ...deleted }],
  areas: [{ id: 'area', name: 'Area', color: '#111111', order: 0, ...deleted }],
  people: [{ id: 'person', name: 'Person', ...deleted }],
  settings: { deviceId: 'desktop' },
};

describe('edits of deleted rows in SQLite mode', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mindwtr-mcp-deleted-rows-'));
  let service: MindwtrService;
  let outside: Database;
  const snapshot = (): string => JSON.stringify(['tasks', 'projects', 'sections', 'areas', 'people']
    .map((table) => outside.prepare(`SELECT * FROM ${table} ORDER BY id`).all()));

  beforeAll(async () => {
    writeFileSync(join(dir, 'data.json'), JSON.stringify(library));
    service = createService({ dbPath: join(dir, 'mindwtr.db'), readonly: false });
    await service.updateProject({ id: 'live', supportNotes: 'Ready' });
    outside = new Database(join(dir, 'mindwtr.db'));
  }, REAL_SQLITE_TEST_TIMEOUT_MS);

  afterAll(async () => {
    await service.close();
    outside.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const edits: [string, string, () => Promise<unknown>][] = [
    ['completing a repeating task', 'Task not found', () => service.completeTask('weekly')],
    ['updating a task', 'Task not found', () => service.updateTask({ id: 'weekly', title: 'Changed' })],
    ['replacing the links of a task', 'Task not found', () => service.updateTask({ id: 'weekly', attachments: [{ uri: 'https://example.com' }] })],
    ['deleting a task again', 'Task not found', () => service.deleteTask('weekly')],
    ['updating a project', 'Project not found', () => service.updateProject({ id: 'project', title: 'Changed' })],
    ['updating a section', 'Section not found', () => service.updateSection({ id: 'section', title: 'Changed' })],
    ['updating an area', 'Area not found', () => service.updateArea({ id: 'area', name: 'Changed' })],
    ['updating a person', 'Person not found', () => service.updatePerson({ id: 'person', name: 'Changed' })],
    ['renaming a person', 'Person not found', () => service.renamePerson({ id: 'person', name: 'Changed' })],
  ];

  for (const [name, message, edit] of edits) {
    test(`${name} answers not_found and writes nothing`, async () => {
      const before = snapshot();
      await expect(edit()).rejects.toMatchObject({ code: 'not_found', message });
      expect(snapshot()).toBe(before);
    }, REAL_SQLITE_TEST_TIMEOUT_MS);
  }

  test('a deleted task can still be restored and then edited', async () => {
    const restored = await service.restoreTask('restorable');
    expect(restored.deletedAt).toBeUndefined();
    expect(await service.updateTask({ id: 'restorable', title: 'Back again' })).toMatchObject({ title: 'Back again' });
    expect((await service.completeTask('restorable')).status).toBe('done');
  }, REAL_SQLITE_TEST_TIMEOUT_MS);
});
