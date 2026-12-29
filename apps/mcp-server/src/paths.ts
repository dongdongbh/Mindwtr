import { existsSync, lstatSync, readFileSync, realpathSync } from 'fs';
import { homedir } from 'os';
import { basename, dirname, join, resolve, sep } from 'path';

const APP_ID = 'tech.dongdongbh.mindwtr';
const APP_DIR = 'mindwtr';
const DB_FILE_NAME = 'mindwtr.db';
const DATA_FILE_NAME = 'data.json';
const DATA_FOLDER_RECORD_FILE_NAME = 'data-folder.json';
const DATA_FOLDER_MARKER_FILE_NAME = 'mindwtr-data-folder.json';
const WORKSPACE_REGISTRY_FILE_NAME = 'workspaces.toml';
const WORKSPACE_ID_PATTERN = /^[0-9a-f]{16}$/;

function getHomeDir() {
  return process.env.HOME || homedir();
}

function getLinuxConfigHome() {
  return process.env.XDG_CONFIG_HOME || join(getHomeDir(), '.config');
}

function getLinuxDataHome() {
  return process.env.XDG_DATA_HOME || join(getHomeDir(), '.local', 'share');
}

function getWindowsAppDataHome() {
  return process.env.APPDATA || join(homedir(), 'AppData', 'Roaming');
}

function getMacAppSupportHome() {
  return join(homedir(), 'Library', 'Application Support');
}

function getMacSandboxAppSupportHome() {
  return join(homedir(), 'Library', 'Containers', APP_ID, 'Data', 'Library', 'Application Support');
}

function getConfigHome(): string {
  const platform = process.platform;
  if (platform === 'win32') return getWindowsAppDataHome();
  if (platform === 'darwin') return getMacAppSupportHome();
  return getLinuxConfigHome();
}

function getDataHome(): string {
  const platform = process.platform;
  if (platform === 'win32') return getWindowsAppDataHome();
  if (platform === 'darwin') return getMacAppSupportHome();
  return getLinuxDataHome();
}


function expandHome(value: string): string {
  if (value === '~') return getHomeDir();
  if (value.startsWith('~/') || value.startsWith('~\\')) return join(getHomeDir(), value.slice(2));
  return value;
}

function getExplicitDbPath(overridePath?: string): string | null {
  const explicit = overridePath || process.env.MINDWTR_DB_PATH || process.env.MINDWTR_DB;
  return explicit ? resolve(expandHome(explicit)) : null;
}

function dedupe(paths: Array<string | null | undefined>): string[] {
  return Array.from(new Set(paths.filter((value): value is string => typeof value === 'string' && value.length > 0)));
}


export function getDesktopProfileDirs(): string[] {
  const configHome = getConfigHome();
  const dataHome = getDataHome();
  const dirs = [


    ...(process.platform === 'win32' || process.platform === 'darwin'
      ? [join(dataHome, APP_DIR, 'data')]
      : []),
    join(dataHome, APP_DIR),
    join(configHome, APP_DIR),
    join(dataHome, APP_ID),
    join(configHome, APP_ID),
  ];

  if (process.platform === 'linux') {
    const flatpakHome = join(getHomeDir(), '.var', 'app', APP_ID);
    dirs.push(join(flatpakHome, 'data', APP_DIR));
    dirs.push(join(flatpakHome, 'config', APP_DIR));

    dirs.push(join(getHomeDir(), 'snap', 'mindwtr', 'current', '.local', 'share', APP_DIR));
  }

  if (process.platform === 'darwin') {
    const sandboxHome = getMacSandboxAppSupportHome();
    dirs.push(join(sandboxHome, APP_DIR, 'data'));
    dirs.push(join(sandboxHome, APP_DIR));
    dirs.push(join(sandboxHome, APP_ID));
  }

  return dedupe(dirs);
}

function appConfigDirFor(dataDir: string): string | null {
  if (basename(dataDir) === 'data') return join(dirname(dataDir), 'config');
  if (process.platform !== 'linux') return null;
  const flatpakHome = join(getHomeDir(), '.var', 'app', APP_ID);
  const snapHome = join(getHomeDir(), 'snap', 'mindwtr', 'current');
  const configDirs = new Map([
    [join(getLinuxDataHome(), APP_DIR), join(getLinuxConfigHome(), APP_DIR)],
    [join(flatpakHome, 'data', APP_DIR), join(flatpakHome, 'config', APP_DIR)],
    [join(snapHome, '.local', 'share', APP_DIR), join(snapHome, '.config', APP_DIR)],
  ]);
  return configDirs.get(dataDir) ?? null;
}

type DataFolderRecord = {
  current?: { id?: string; folder?: string } | null;
  pending?: { phase?: string; target?: string | null } | null;
  placement?: object | null;
};

function readJson<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T | null;
  } catch {
    return null;
  }
}

function isLinkToMissingFolder(path: string): boolean {
  return !existsSync(path) && lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true;
}

function isNormalLibrary(dataDir: string): boolean {
  return lstatSync(dataDir, { throwIfNoEntry: false })?.isDirectory() === true && existsSync(join(dataDir, DB_FILE_NAME));
}

function dataFolderRecordPath(dataDir: string): string | null {
  const configDir = appConfigDirFor(dataDir);
  return configDir && join(configDir, DATA_FOLDER_RECORD_FILE_NAME);
}

function isDataFolderReady(dataDir: string): boolean {
  if (process.platform === 'linux' && isLinkToMissingFolder(dataDir)) return false;
  const recordPath = dataFolderRecordPath(dataDir);
  if (!recordPath || !existsSync(recordPath)) return true;
  const record = readJson<DataFolderRecord>(recordPath);
  if (!record) return isNormalLibrary(dataDir);
  if (record.placement || record.pending?.phase === 'switching') return false;
  if (!record.current) return true;
  const marker = readJson<{ id?: string }>(join(dataDir, DATA_FOLDER_MARKER_FILE_NAME));
  return marker?.id === record.current.id && existsSync(join(dataDir, DB_FILE_NAME));
}

function dataFolderUnavailableError(): Error {
  return new Error(
    'The Mindwtr data folder is not available. ' +
    'Connect the drive that holds it, or open the Mindwtr app and answer its question. Then try again.'
  );
}

function requireDataFolder(dataDir: string): void {
  if (!isDataFolderReady(dataDir)) throw dataFolderUnavailableError();
}

function realPathOf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(realPathOf(parent), basename(path));
  }
}

function isInFolder(path: string, folder: string | null | undefined): boolean {
  return folder ? realPathOf(path).startsWith(`${realPathOf(folder)}${sep}`) : false;
}

export function requireDataFolderOf(path: string): void {
  for (const dir of getDesktopProfileDirs()) {
    const recordPath = dataFolderRecordPath(dir);
    const record = recordPath && readJson<DataFolderRecord>(recordPath);
    if (record && isInFolder(path, record.pending?.target)) throw dataFolderUnavailableError();
    if (path.startsWith(`${dir}${sep}`) || (record && isInFolder(path, record.current?.folder))) requireDataFolder(dir);
  }
}

export function findDesktopFile(fileName: string): string | null {
  for (const dir of getDesktopProfileDirs()) {
    requireDataFolder(dir);
    const path = join(dir, fileName);
    if (existsSync(path)) return path;
  }
  return null;
}

function readActiveWorkspaceId(registryDir: string): string | null {
  let raw: string;
  try {
    raw = readFileSync(join(registryDir, WORKSPACE_REGISTRY_FILE_NAME), 'utf8');
  } catch {
    return null;
  }
  const [head, ...workspaces] = raw.split(/^\s*\[\[workspace\]\]\s*$/m);
  const active = head.match(/^\s*active\s*=\s*"([^"]*)"\s*$/m)?.[1] ?? '';
  if (!WORKSPACE_ID_PATTERN.test(active)) return null;
  const listed = workspaces.some((entry) => entry.match(/^\s*id\s*=\s*"([^"]*)"\s*$/m)?.[1] === active);
  return listed ? active : null;
}

function activeWorkspaceDbPath(defaultDbPath: string): string | null {
  const dataDir = dirname(defaultDbPath);
  const registryDir = appConfigDirFor(dataDir);
  const workspaceId = registryDir ? readActiveWorkspaceId(registryDir) : null;
  if (!workspaceId) return null;
  const workspaceDbPath = join(dataDir, 'workspaces', workspaceId, DB_FILE_NAME);
  if (!existsSync(workspaceDbPath)) return null;
  process.stderr.write(`${JSON.stringify({
    ts: new Date().toISOString(),
    level: 'info',
    scope: 'mcp',
    message: 'MCP opened the desktop app\'s active workspace database',
    context: { releaseCheck: 'v1.4.0/mcp-active-workspace', workspace: 'active' },
  })}\n`);
  console.warn(`[mindwtr-mcp] Using the active desktop workspace database at: ${workspaceDbPath}`);
  return workspaceDbPath;
}

export function resolveMindwtrDataJsonPath(overridePath?: string): string {
  const explicitDbPath = getExplicitDbPath(overridePath);
  if (explicitDbPath) {
    return join(dirname(explicitDbPath), DATA_FILE_NAME);
  }
  return findDesktopFile(DATA_FILE_NAME) ?? join(getDesktopProfileDirs()[0], DATA_FILE_NAME);
}

export function resolveMindwtrDbPath(overridePath?: string): string {
  const explicitDbPath = getExplicitDbPath(overridePath);
  if (explicitDbPath) {
    requireDataFolderOf(explicitDbPath);
    return explicitDbPath;
  }
  const defaultDbPath = findDesktopFile(DB_FILE_NAME);
  if (!defaultDbPath) return join(getDesktopProfileDirs()[0], DB_FILE_NAME);
  return activeWorkspaceDbPath(defaultDbPath) ?? defaultDbPath;
}
