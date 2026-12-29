import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { resolveMindwtrDbPath } from './paths.js';

const originalPlatform = process.platform;
const originalEnv = {
  HOME: process.env.HOME,
  APPDATA: process.env.APPDATA,
  XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
  XDG_DATA_HOME: process.env.XDG_DATA_HOME,
  MINDWTR_DB_PATH: process.env.MINDWTR_DB_PATH,
  MINDWTR_DB: process.env.MINDWTR_DB,
};
const tempDirs: string[] = [];

const setPlatform = (platform: string) => {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
};

afterEach(() => {
  setPlatform(originalPlatform);
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

const makeMovedLibrary = () => {
  const root = mkdtempSync(join(tmpdir(), 'mindwtr-moved-'));
  tempDirs.push(root);
  const standard = join(root, 'data', 'mindwtr');
  const chosen = join(root, 'disk');
  const record = join(root, 'config', 'mindwtr', 'data-folder.json');
  const otherLibrary = join(root, '.var', 'app', 'tech.dongdongbh.mindwtr', 'data', 'mindwtr', 'mindwtr.db');
  for (const dir of [join(standard, '..'), chosen, join(record, '..'), join(otherLibrary, '..')]) mkdirSync(dir, { recursive: true });
  const id = 'a'.repeat(16);
  writeFileSync(join(chosen, 'mindwtr.db'), '');
  writeFileSync(join(chosen, 'mindwtr-data-folder.json'), JSON.stringify({ id, role: 'library' }));
  writeFileSync(record, JSON.stringify({ current: { id, folder: chosen } }));
  writeFileSync(otherLibrary, '');
  symlinkSync(chosen, standard);
  process.env.HOME = root;
  process.env.XDG_DATA_HOME = join(root, 'data');
  process.env.XDG_CONFIG_HOME = join(root, 'config');
  for (const name of ['MINDWTR_DB_PATH', 'MINDWTR_DB']) delete process.env[name];
  return { standard, chosen, record, otherLibrary };
};

describe('mcp default database discovery', () => {
  if (process.platform !== 'linux') return;

  test('refuses while the chosen data folder is missing, wrong, or being moved, and never takes another library', () => {
    const { standard, chosen, record, otherLibrary } = makeMovedLibrary();
    expect(resolveMindwtrDbPath()).toBe(join(standard, 'mindwtr.db'));

    renameSync(chosen, `${chosen}-away`);
    expect(() => resolveMindwtrDbPath()).toThrow('data folder');
    expect(() => resolveMindwtrDbPath(join(standard, 'mindwtr.db'))).toThrow('data folder');
    expect(existsSync(chosen)).toBe(false);

    mkdirSync(chosen);
    writeFileSync(join(chosen, 'mindwtr.db'), '');
    expect(() => resolveMindwtrDbPath()).toThrow('data folder');
    rmSync(chosen, { recursive: true });
    renameSync(`${chosen}-away`, chosen);
    expect(resolveMindwtrDbPath()).toBe(join(standard, 'mindwtr.db'));

    writeFileSync(record, JSON.stringify({ current: null, pending: { id: 'b'.repeat(16), target: chosen, phase: 'switching' } }));
    expect(() => resolveMindwtrDbPath()).toThrow('data folder');
    writeFileSync(record, 'broken');
    expect(() => resolveMindwtrDbPath()).toThrow('data folder');
    rmSync(record);
    rmSync(standard);
    expect(resolveMindwtrDbPath()).toBe(otherLibrary);
  });

  test('refuses a path straight into the chosen data folder while it is missing or being moved', () => {
    const { chosen, record } = makeMovedLibrary();
    const straight = join(chosen, 'mindwtr.db');
    const current = { id: 'a'.repeat(16), folder: chosen };
    const target = `${chosen}-new`;
    expect(resolveMindwtrDbPath(straight)).toBe(straight);

    renameSync(chosen, `${chosen}-away`);
    expect(() => resolveMindwtrDbPath(straight)).toThrow('data folder');
    renameSync(`${chosen}-away`, chosen);

    writeFileSync(record, JSON.stringify({ current, pending: { id: current.id, target, phase: 'switching' } }));
    expect(() => resolveMindwtrDbPath(straight)).toThrow('data folder');
    process.env.MINDWTR_DB_PATH = join(target, 'mindwtr.db');
    expect(() => resolveMindwtrDbPath()).toThrow('data folder');
  });

  test('refuses while a change of the library is not finished, and while a link made by hand leads nowhere', () => {
    const { standard, chosen, record } = makeMovedLibrary();
    writeFileSync(record, JSON.stringify({ current: null, placement: { id: 'b'.repeat(16) } }));
    expect(() => resolveMindwtrDbPath()).toThrow('data folder');
    rmSync(record);
    expect(resolveMindwtrDbPath()).toBe(join(standard, 'mindwtr.db'));
    rmSync(chosen, { recursive: true });
    expect(() => resolveMindwtrDbPath()).toThrow('data folder');
  });

  test('a record that cannot be read never blocks a normal library', () => {
    const root = mkdtempSync(join(tmpdir(), 'mindwtr-mcp-normal-'));
    tempDirs.push(root);
    for (const name of ['MINDWTR_DB_PATH', 'MINDWTR_DB']) delete process.env[name];
    process.env.HOME = root;
    process.env.APPDATA = join(root, 'roaming');
    process.env.XDG_DATA_HOME = join(root, 'xdg-data');
    process.env.XDG_CONFIG_HOME = join(root, 'xdg-config');
    const flatpak = join(root, '.var', 'app', 'tech.dongdongbh.mindwtr');
    const snap = join(root, 'snap', 'mindwtr', 'current');
    for (const [platform, data, config] of [
      ['linux', join(root, 'xdg-data', 'mindwtr'), join(root, 'xdg-config', 'mindwtr')],
      ['linux', join(flatpak, 'data', 'mindwtr'), join(flatpak, 'config', 'mindwtr')],
      ['linux', join(snap, '.local', 'share', 'mindwtr'), join(snap, '.config', 'mindwtr')],
      ['win32', join(root, 'roaming', 'mindwtr', 'data'), join(root, 'roaming', 'mindwtr', 'config')],
    ]) {
      setPlatform(platform);
      mkdirSync(data, { recursive: true });
      mkdirSync(config, { recursive: true });
      const library = join(data, 'mindwtr.db');
      const record = join(config, 'data-folder.json');
      writeFileSync(library, '');
      expect(resolveMindwtrDbPath()).toBe(library);
      expect(existsSync(record)).toBe(false);
      for (const content of ['', '{broken', 'null', '[]', '{}']) {
        writeFileSync(record, content);
        expect(resolveMindwtrDbPath()).toBe(library);
        expect(resolveMindwtrDbPath(library)).toBe(library);
      }
      rmSync(record);
      mkdirSync(record);
      expect(resolveMindwtrDbPath()).toBe(library);
      rmSync(data, { recursive: true });
      rmSync(config, { recursive: true });
    }
  });

  test('without a record, a dead link on Windows is skipped as before', () => {
    const root = mkdtempSync(join(tmpdir(), 'mindwtr-mcp-dead-link-'));
    tempDirs.push(root);
    for (const name of ['MINDWTR_DB_PATH', 'MINDWTR_DB']) delete process.env[name];
    process.env.HOME = root;
    process.env.APPDATA = join(root, 'roaming');
    const app = join(root, 'roaming', 'mindwtr');
    setPlatform('win32');
    mkdirSync(app, { recursive: true });
    symlinkSync(join(root, 'gone'), join(app, 'data'));
    expect(resolveMindwtrDbPath()).toBe(join(app, 'data', 'mindwtr.db'));
    writeFileSync(join(app, 'mindwtr.db'), '');
    expect(resolveMindwtrDbPath()).toBe(join(app, 'mindwtr.db'));
  });

  test('finds the record beside the data folder on Windows', () => {
    const { chosen, record } = makeMovedLibrary();
    const root = join(chosen, '..');
    const app = join(root, 'mindwtr');
    mkdirSync(join(app, 'config'), { recursive: true });
    symlinkSync(chosen, join(app, 'data'));
    renameSync(record, join(app, 'config', 'data-folder.json'));
    setPlatform('win32');
    process.env.APPDATA = root;
    expect(resolveMindwtrDbPath()).toBe(join(app, 'data', 'mindwtr.db'));
    rmSync(chosen, { recursive: true });
    expect(() => resolveMindwtrDbPath()).toThrow('data folder');
  });

  test('prefers the data/ subfolder on Windows over a flat root an older version left behind', () => {
    const appData = mkdtempSync(join(tmpdir(), 'mindwtr-mcp-layout-'));
    tempDirs.push(appData);
    const flatDb = join(appData, 'mindwtr', 'mindwtr.db');
    const splitDb = join(appData, 'mindwtr', 'data', 'mindwtr.db');
    mkdirSync(join(splitDb, '..'), { recursive: true });
    writeFileSync(flatDb, '');
    writeFileSync(splitDb, '');

    setPlatform('win32');
    process.env.APPDATA = appData;
    delete process.env.MINDWTR_DB_PATH;
    delete process.env.MINDWTR_DB;

    expect(resolveMindwtrDbPath()).toBe(splitDb);
  });

  test('keeps the flat root on Linux, where the app never uses a data/ subfolder', () => {
    const dataHome = mkdtempSync(join(tmpdir(), 'mindwtr-mcp-linux-layout-'));
    tempDirs.push(dataHome);
    const flatDb = join(dataHome, 'mindwtr', 'mindwtr.db');
    const splitDb = join(dataHome, 'mindwtr', 'data', 'mindwtr.db');
    mkdirSync(join(splitDb, '..'), { recursive: true });
    writeFileSync(flatDb, '');
    writeFileSync(splitDb, '');

    process.env.XDG_DATA_HOME = dataHome;
    delete process.env.MINDWTR_DB_PATH;
    delete process.env.MINDWTR_DB;

    expect(resolveMindwtrDbPath()).toBe(flatDb);
  });

  test('expands a leading ~ in an explicit database path', () => {
    process.env.HOME = '/home/tester';
    delete process.env.MINDWTR_DB_PATH;
    delete process.env.MINDWTR_DB;


    expect(resolveMindwtrDbPath('~/.local/share/mindwtr/mindwtr.db'))
      .toBe('/home/tester/.local/share/mindwtr/mindwtr.db');
    expect(resolveMindwtrDbPath('~\\mindwtr.db')).toBe('/home/tester/mindwtr.db');
    expect(resolveMindwtrDbPath('/tmp/~tilde/mindwtr.db')).toBe('/tmp/~tilde/mindwtr.db');
  });

  test('discovers the Flatpak database when XDG locations are empty', () => {
    const home = mkdtempSync(join(tmpdir(), 'mindwtr-mcp-flatpak-'));
    tempDirs.push(home);
    const dbPath = join(
      home,
      '.var',
      'app',
      'tech.dongdongbh.mindwtr',
      'data',
      'mindwtr',
      'mindwtr.db'
    );
    mkdirSync(join(dbPath, '..'), { recursive: true });
    writeFileSync(dbPath, '');

    process.env.HOME = home;
    delete process.env.XDG_CONFIG_HOME;
    delete process.env.XDG_DATA_HOME;
    delete process.env.MINDWTR_DB_PATH;
    delete process.env.MINDWTR_DB;

    expect(resolveMindwtrDbPath()).toBe(dbPath);
  });

  test('discovers the Snap database through the current revision link', () => {
    const home = mkdtempSync(join(tmpdir(), 'mindwtr-mcp-snap-'));
    tempDirs.push(home);

    const dbPath = join(home, 'snap', 'mindwtr', 'current', '.local', 'share', 'mindwtr', 'mindwtr.db');
    mkdirSync(join(dbPath, '..'), { recursive: true });
    writeFileSync(dbPath, '');

    process.env.HOME = home;
    delete process.env.XDG_CONFIG_HOME;
    delete process.env.XDG_DATA_HOME;
    delete process.env.MINDWTR_DB_PATH;
    delete process.env.MINDWTR_DB;

    expect(resolveMindwtrDbPath()).toBe(dbPath);
  });

  const workspaceId = '0123456789abcdef';
  const registry = (active: string) => `# Mindwtr desktop workspaces
active = "${active}"

[[workspace]]
id = "${workspaceId}"
name = "Work"
color = "#3b82f6"
`;

  const linuxProfile = () => {
    const home = mkdtempSync(join(tmpdir(), 'mindwtr-mcp-workspace-'));
    tempDirs.push(home);
    const configDir = join(home, 'config', 'mindwtr');
    const dataDir = join(home, 'data', 'mindwtr');
    const defaultDb = join(dataDir, 'mindwtr.db');
    const workspaceDb = join(dataDir, 'workspaces', workspaceId, 'mindwtr.db');
    mkdirSync(configDir, { recursive: true });
    mkdirSync(join(workspaceDb, '..'), { recursive: true });
    writeFileSync(defaultDb, '');
    writeFileSync(workspaceDb, '');
    process.env.HOME = home;
    process.env.XDG_CONFIG_HOME = join(home, 'config');
    process.env.XDG_DATA_HOME = join(home, 'data');
    delete process.env.MINDWTR_DB_PATH;
    delete process.env.MINDWTR_DB;
    return { configDir, defaultDb, workspaceDb };
  };

  test('opens the workspace the desktop app has open, not the default one', () => {
    const { configDir, workspaceDb } = linuxProfile();
    writeFileSync(join(configDir, 'workspaces.toml'), registry(workspaceId));

    expect(resolveMindwtrDbPath()).toBe(workspaceDb);
  });

  test('keeps the default database when the active workspace is unknown or the registry is missing', () => {
    const { configDir, defaultDb } = linuxProfile();
    expect(resolveMindwtrDbPath()).toBe(defaultDb);

    writeFileSync(join(configDir, 'workspaces.toml'), registry('fedcba9876543210'));
    expect(resolveMindwtrDbPath()).toBe(defaultDb);

    writeFileSync(join(configDir, 'workspaces.toml'), registry('../../escape'));
    expect(resolveMindwtrDbPath()).toBe(defaultDb);
  });

  test('opens the active workspace inside the Windows data/ subfolder layout', () => {
    const appData = mkdtempSync(join(tmpdir(), 'mindwtr-mcp-workspace-win-'));
    tempDirs.push(appData);
    const root = join(appData, 'mindwtr');
    const workspaceDb = join(root, 'data', 'workspaces', workspaceId, 'mindwtr.db');
    mkdirSync(join(workspaceDb, '..'), { recursive: true });
    mkdirSync(join(root, 'config'), { recursive: true });
    writeFileSync(join(root, 'data', 'mindwtr.db'), '');
    writeFileSync(workspaceDb, '');
    writeFileSync(join(root, 'config', 'workspaces.toml'), registry(workspaceId));

    setPlatform('win32');
    process.env.APPDATA = appData;
    delete process.env.MINDWTR_DB_PATH;
    delete process.env.MINDWTR_DB;

    expect(resolveMindwtrDbPath()).toBe(workspaceDb);
  });
});
