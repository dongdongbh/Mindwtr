import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { createService } from './service.js';

const REAL_SQLITE_TEST_TIMEOUT_MS = 30_000;
const at = '2026-12-01T09:00:00.000Z';
const WORK = '0123456789abcdef';
const ENVIRONMENT = ['HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'MINDWTR_DB_PATH', 'MINDWTR_DB'] as const;

const seed = (dir: string, prefix: string) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'data.json'), JSON.stringify({
    tasks: [{ id: `${prefix}-task`, title: `${prefix} task`, status: 'next', tags: [], contexts: [], createdAt: at, updatedAt: at }],
    projects: [], sections: [], areas: [], people: [], settings: {},
  }));
};

describe('the library a server works on', () => {
  const platform = process.platform;
  const environment = ENVIRONMENT.map((name) => [name, process.env[name]] as const);
  let home = '';
  let quiet: { mockRestore: () => void };

  const defaultDir = () => join(home, 'data', 'mindwtr');
  const workDir = () => join(defaultDir(), 'workspaces', WORK);
  const openWorkspace = (id: string) => {
    mkdirSync(join(home, 'config', 'mindwtr'), { recursive: true });
    writeFileSync(join(home, 'config', 'mindwtr', 'workspaces.toml'), `active = "${id}"\n\n[[workspace]]\nid = "${WORK}"\nname = "Work"\n`);
  };
  const titlesIn = async (dir: string): Promise<string[]> => {
    const reader = createService({ dbPath: join(dir, 'mindwtr.db'), readonly: true });
    try {
      return (await reader.listTasks({ status: 'all' })).map((task) => task.title).sort();
    } finally {
      await reader.close();
    }
  };

  beforeEach(async () => {
    home = mkdtempSync(join(tmpdir(), 'mindwtr-mcp-library-path-'));
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
    process.env.HOME = home;
    process.env.XDG_CONFIG_HOME = join(home, 'config');
    process.env.XDG_DATA_HOME = join(home, 'data');
    delete process.env.MINDWTR_DB_PATH;
    delete process.env.MINDWTR_DB;
    quiet = spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    quiet.mockRestore();
    Object.defineProperty(process, 'platform', { value: platform, configurable: true });
    for (const [name, value] of environment) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(home, { recursive: true, force: true });
  });

  for (const firstCall of ['read', 'write'] as const) {
    test(`stays the same after a workspace switch when the first call is a ${firstCall}`, async () => {
      seed(defaultDir(), 'default');
      seed(workDir(), 'work');
      expect(await titlesIn(defaultDir())).toEqual(['default task']);
      expect(await titlesIn(workDir())).toEqual(['work task']);
      openWorkspace('');
      const service = createService({ readonly: false });
      try {
        if (firstCall === 'read') await service.listTasks({ status: 'all' });
        else await service.updateTask({ id: 'default-task', title: 'default task, edited' });
        openWorkspace(WORK);
        const added = await service.addTask({ title: 'added after the switch' });
        expect((await service.getTask({ id: added.id })).title).toBe('added after the switch');
        expect((await service.updateTask({ id: 'default-task', status: 'waiting' })).status).toBe('waiting');
      } finally {
        await service.close();
      }
      expect(await titlesIn(defaultDir())).toEqual(['added after the switch', firstCall === 'read' ? 'default task' : 'default task, edited']);
      expect(await titlesIn(workDir())).toEqual(['work task']);
      const restarted = createService({ readonly: false });
      try {
        expect((await restarted.listTasks({ status: 'all' })).map((task) => task.title)).toEqual(['work task']);
      } finally {
        await restarted.close();
      }
    }, REAL_SQLITE_TEST_TIMEOUT_MS);
  }

  test('is looked up again at the next call when the first open failed', async () => {
    const service = createService({ readonly: false });
    try {
      await expect(service.listTasks({})).rejects.toThrow('Mindwtr database not found');
      await expect(service.addTask({ title: 'too early' })).rejects.toThrow('Mindwtr database not found');
      seed(defaultDir(), 'default');
      expect((await service.listTasks({ status: 'all' })).map((task) => task.title)).toEqual(['default task']);
      expect((await service.addTask({ title: 'in time' })).title).toBe('in time');
    } finally {
      await service.close();
    }
    expect(await titlesIn(defaultDir())).toEqual(['default task', 'in time']);
  }, REAL_SQLITE_TEST_TIMEOUT_MS);
});
