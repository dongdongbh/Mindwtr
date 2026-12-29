import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { resolveMindwtrDataPath, resolveMindwtrDbPath, resolveMindwtrStoragePaths } from './mindwtr-paths';

const originalPlatform = process.platform;
const originalEnv = {


    HOME: process.env.HOME,
    APPDATA: process.env.APPDATA,
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
    XDG_DATA_HOME: process.env.XDG_DATA_HOME,
    MINDWTR_DATA: process.env.MINDWTR_DATA,
    MINDWTR_DB_PATH: process.env.MINDWTR_DB_PATH,
    MINDWTR_DB: process.env.MINDWTR_DB,
};
const tempDirs: string[] = [];

const setPlatform = (platform: string) => {
    Object.defineProperty(process, 'platform', { value: platform, configurable: true });
};

const makeTempDir = () => {
    const dir = mkdtempSync(join(tmpdir(), 'mindwtr-paths-'));
    tempDirs.push(dir);
    return dir;
};

const touch = (path: string) => {
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, '');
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

const clearOverrides = () => {
    delete process.env.MINDWTR_DATA;
    delete process.env.MINDWTR_DB_PATH;
    delete process.env.MINDWTR_DB;
};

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
    for (const name of ['MINDWTR_DATA', 'MINDWTR_DB_PATH', 'MINDWTR_DB']) delete process.env[name];
    return { standard, chosen, record, otherLibrary };
};

describe('automation script database discovery', () => {

    test.skipIf(process.platform !== 'linux')('refuses while the chosen data folder is missing, wrong, or being moved, and never takes another library', () => {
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
    test.skipIf(process.platform !== 'linux')('refuses a path straight into the chosen data folder while it is missing or being moved', () => {
        const { chosen, record } = makeMovedLibrary();
        const linkToChosen = `${chosen}-link`;
        symlinkSync(chosen, linkToChosen);
        const straightPaths = [chosen, linkToChosen].flatMap((folder) => [
            { dataPath: join(folder, 'data.json') },
            { dbPath: join(folder, 'mindwtr.db') },
            { dbPath: join(folder, 'workspaces', 'w1', 'mindwtr.db') },
        ]);
        const id = 'a'.repeat(16);
        const target = `${chosen}-new`;
        const current = { id, folder: chosen };
        const targetPath = { dataPath: join(target, 'data.json'), dbPath: join(target, 'mindwtr.db') };
        for (const path of straightPaths) expect(() => resolveMindwtrStoragePaths(path)).not.toThrow();

        renameSync(chosen, `${chosen}-away`);
        for (const path of straightPaths.slice(0, 3)) expect(() => resolveMindwtrStoragePaths(path)).toThrow('data folder');
        expect(existsSync(chosen)).toBe(false);
        renameSync(`${chosen}-away`, chosen);

        writeFileSync(record, JSON.stringify({ current, pending: { id, target, phase: 'switching' } }));
        for (const path of [...straightPaths, targetPath]) expect(() => resolveMindwtrStoragePaths(path)).toThrow('data folder');
        for (const phase of ['requested', 'copying']) {
            writeFileSync(record, JSON.stringify({ current, pending: { id, target, phase } }));
            expect(() => resolveMindwtrStoragePaths(targetPath)).toThrow('data folder');
            for (const path of straightPaths) expect(() => resolveMindwtrStoragePaths(path)).not.toThrow();
        }
    });
    test('prefers the data/ subfolder on Windows over a flat root an older version left behind', () => {
        process.env.HOME = makeTempDir();
        const appData = makeTempDir();
        const flatDb = join(appData, 'mindwtr', 'mindwtr.db');
        const splitDb = join(appData, 'mindwtr', 'data', 'mindwtr.db');
        touch(flatDb);
        touch(splitDb);

        setPlatform('win32');
        process.env.APPDATA = appData;
        clearOverrides();

        expect(resolveMindwtrDbPath()).toBe(splitDb);
    });

    test('still finds a flat Windows root written by 1.3.1 and earlier', () => {
        process.env.HOME = makeTempDir();
        const appData = makeTempDir();
        const flatDb = join(appData, 'mindwtr', 'mindwtr.db');
        touch(flatDb);

        setPlatform('win32');
        process.env.APPDATA = appData;
        clearOverrides();

        expect(resolveMindwtrDbPath()).toBe(flatDb);
    });

    test('keeps the flat root on Linux, where the app never uses a data/ subfolder', () => {
        process.env.HOME = makeTempDir();
        const dataHome = makeTempDir();
        const flatDb = join(dataHome, 'mindwtr', 'mindwtr.db');
        const splitDb = join(dataHome, 'mindwtr', 'data', 'mindwtr.db');
        touch(flatDb);
        touch(splitDb);

        setPlatform('linux');
        process.env.XDG_DATA_HOME = dataHome;
        process.env.XDG_CONFIG_HOME = join(dataHome, 'config');
        clearOverrides();

        expect(resolveMindwtrDbPath()).toBe(flatDb);
    });


    test('finds a Flatpak profile on Linux when the XDG roots are empty', () => {
        const home = makeTempDir();
        const xdgHome = makeTempDir();
        const flatpakDb = join(
            home, '.var', 'app', 'tech.dongdongbh.mindwtr', 'data', 'mindwtr', 'mindwtr.db'
        );
        touch(flatpakDb);

        setPlatform('linux');
        process.env.HOME = home;
        process.env.XDG_DATA_HOME = join(xdgHome, 'share');
        process.env.XDG_CONFIG_HOME = join(xdgHome, 'config');
        clearOverrides();

        expect(resolveMindwtrDbPath()).toBe(flatpakDb);
    });
});

describe('automation script explicit paths', () => {
    test('follows a pinned flat path into the installed data/ layout', () => {
        const root = makeTempDir();
        const pinnedDb = join(root, 'mindwtr.db');
        const movedDb = join(root, 'data', 'mindwtr.db');
        const pinnedData = join(root, 'data.json');
        const movedData = join(root, 'data', 'data.json');
        touch(movedDb);
        touch(movedData);
        clearOverrides();
        const errorSpy = spyOn(console, 'error').mockImplementation(() => undefined);

        try {
            expect(resolveMindwtrDbPath(pinnedDb)).toBe(movedDb);
            expect(resolveMindwtrDataPath(pinnedData)).toBe(movedData);
            expect(errorSpy).toHaveBeenCalledWith(
                `[mindwtr] Using ${movedDb} (nothing at the configured path: ${pinnedDb})`
            );
        } finally {
            errorSpy.mockRestore();
        }
    });

    test('follows a pinned data/ path back to a flat profile an older version still uses', () => {
        const root = makeTempDir();
        const flatDb = join(root, 'mindwtr.db');
        touch(flatDb);
        clearOverrides();
        const errorSpy = spyOn(console, 'error').mockImplementation(() => undefined);

        try {
            expect(resolveMindwtrDbPath(join(root, 'data', 'mindwtr.db'))).toBe(flatDb);
        } finally {
            errorSpy.mockRestore();
        }
    });

    test('still creates the profile at an explicit path when neither layout exists', () => {
        const root = makeTempDir();
        const pinnedDb = join(root, 'scratch', 'mindwtr.db');
        const pinnedData = join(root, 'scratch', 'data.json');
        clearOverrides();


        expect(resolveMindwtrDbPath(pinnedDb)).toBe(pinnedDb);
        expect(resolveMindwtrDataPath(pinnedData)).toBe(pinnedData);
        expect(existsSync(join(root, 'scratch'))).toBe(false);
    });


    test('ignores a sibling folder that is not a Mindwtr profile', () => {
        const root = makeTempDir();
        const unrelated = join(root, 'data.json');
        const contents = '{"someOtherTool":true}';
        writeFileSync(unrelated, contents);
        const pinned = join(root, 'data', 'data.json');
        clearOverrides();

        expect(resolveMindwtrDataPath(pinned)).toBe(pinned);
        expect(readFileSync(unrelated, 'utf8')).toBe(contents);
    });

    test('ignores an unrelated data/data.json when no database sits beside it', () => {
        const root = makeTempDir();
        const unrelated = join(root, 'data', 'data.json');
        const contents = '{"someOtherTool":true}';
        touch(unrelated);
        writeFileSync(unrelated, contents);
        const pinned = join(root, 'data.json');
        clearOverrides();

        expect(resolveMindwtrDataPath(pinned)).toBe(pinned);
        expect(readFileSync(unrelated, 'utf8')).toBe(contents);
    });

    test('takes the data.json beside the named database, and a named option outranks the environment', () => {
        const root = makeTempDir();
        const pathsIn = (name: string) => ({ dataPath: join(root, name, 'data.json'), dbPath: join(root, name, 'mindwtr.db') });
        clearOverrides();
        process.env.HOME = root;
        process.env.XDG_DATA_HOME = join(root, 'share');
        process.env.XDG_CONFIG_HOME = join(root, 'config');
        const other = pathsIn('other');
        expect(resolveMindwtrStoragePaths({ dbPath: other.dbPath })).toEqual(other);
        expect(resolveMindwtrStoragePaths({ dataPath: other.dataPath })).toEqual(other);
        expect(resolveMindwtrStoragePaths({ dataPath: other.dataPath, dbPath: join(root, 'split.db') }))
            .toEqual({ dataPath: other.dataPath, dbPath: join(root, 'split.db') });
        for (const name of ['MINDWTR_DB_PATH', 'MINDWTR_DB']) {
            process.env[name] = pathsIn(name).dbPath;
            expect(resolveMindwtrStoragePaths()).toEqual(pathsIn(name));
            expect(resolveMindwtrStoragePaths({ dataPath: other.dataPath })).toEqual(other);
            delete process.env[name];
        }
        process.env.MINDWTR_DATA = pathsIn('environment').dataPath;
        expect(resolveMindwtrStoragePaths()).toEqual(pathsIn('environment'));
        expect(resolveMindwtrStoragePaths({ dbPath: other.dbPath })).toEqual(other);
        process.env.MINDWTR_DB_PATH = join(root, 'split.db');
        expect(resolveMindwtrStoragePaths()).toEqual({ dataPath: pathsIn('environment').dataPath, dbPath: join(root, 'split.db') });
    });

    test('honours MINDWTR_DB_PATH and MINDWTR_DATA the same way', () => {
        const root = makeTempDir();
        const movedDb = join(root, 'data', 'mindwtr.db');
        const movedData = join(root, 'data', 'data.json');
        touch(movedDb);
        touch(movedData);
        clearOverrides();
        process.env.MINDWTR_DB_PATH = join(root, 'mindwtr.db');
        process.env.MINDWTR_DATA = join(root, 'data.json');
        const errorSpy = spyOn(console, 'error').mockImplementation(() => undefined);

        try {
            expect(resolveMindwtrDbPath()).toBe(movedDb);
            expect(resolveMindwtrDataPath()).toBe(movedData);
        } finally {
            errorSpy.mockRestore();
        }
    });
});
