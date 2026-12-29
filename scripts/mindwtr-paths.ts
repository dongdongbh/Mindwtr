import { existsSync } from 'fs';
import { basename, dirname, join, resolve } from 'path';


import { findDesktopFile, getDesktopProfileDirs, requireDataFolderOf } from '../apps/mcp-server/src/paths';

const DATA_FILE_NAME = 'data.json';
const DB_FILE_NAME = 'mindwtr.db';

function withSiblingLayoutFallback(path: string): string {
    requireDataFolderOf(path);
    if (existsSync(path)) return path;
    const dir = dirname(path);
    const file = basename(path);
    const sibling = basename(dir) === 'data' ? join(dirname(dir), file) : join(dir, 'data', file);
    if (!existsSync(sibling) || !existsSync(join(dirname(sibling), DB_FILE_NAME))) return path;

    console.error(`[mindwtr] Using ${sibling} (nothing at the configured path: ${path})`);
    return sibling;
}

export function resolveMindwtrDataPath(overridePath?: string): string {
    const explicit = overridePath || process.env.MINDWTR_DATA;
    if (explicit) return withSiblingLayoutFallback(resolve(explicit));

    return findDesktopFile(DATA_FILE_NAME) ?? join(getDesktopProfileDirs()[0], DATA_FILE_NAME);
}

export function resolveMindwtrDbPath(overridePath?: string): string {
    const explicit = overridePath || process.env.MINDWTR_DB_PATH || process.env.MINDWTR_DB;
    if (explicit) return withSiblingLayoutFallback(resolve(explicit));

    return findDesktopFile(DB_FILE_NAME) ?? join(getDesktopProfileDirs()[0], DB_FILE_NAME);
}

function dataPathBesideDb(dbPath: string): string {
    const dbFileName = basename(dbPath);
    return join(dirname(dbPath), dbFileName === DB_FILE_NAME ? DATA_FILE_NAME : `${dbFileName}.json`);
}

export function resolveMindwtrStoragePaths(options?: { dataPath?: string; dbPath?: string }) {
    const named = options?.dataPath || options?.dbPath ? options : {
        dataPath: process.env.MINDWTR_DATA,
        dbPath: process.env.MINDWTR_DB_PATH || process.env.MINDWTR_DB,
    };
    if (named.dbPath && !named.dataPath) {
        const dbPath = resolveMindwtrDbPath(named.dbPath);
        return { dataPath: dataPathBesideDb(dbPath), dbPath };
    }
    const dataPath = resolveMindwtrDataPath(named.dataPath);
    const dbPath = named.dbPath ? resolveMindwtrDbPath(named.dbPath) : join(dirname(dataPath), DB_FILE_NAME);
    return { dataPath, dbPath };
}
