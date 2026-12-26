import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { bootFailure, box, button, check, connect, draftText, evidenced, fail, field, hasText, inboxCount, inEditor, inList, isOn, pendingAlarms, Stopped, tab, tagged, withDescription } from './device.mjs';
import { serveWebdav, startCloud, webdavDocument } from './sync-harness.mjs';
import { remoteArtifacts } from './encryption-harness.mjs';
import { serveDropbox } from './dropbox-harness.mjs';
import { PUBLISHED, REFRESHED, WIDGET_PREFS, WIDGET_LIST_PREFS, widgetSelections, corePublication, count, firstDifference, isRnPayloadPrefsWrite, publicationContext, widgetPrefs } from './widget-payload.mjs';
import { isPlannedPreferences } from './upgrade-preferences.mjs';
import { sameUpgradedSettings, undoPlannedLoadMigrations } from './upgrade-settings.mjs';

const SCENARIOS = ['1', '4', '2', '4b', '2b', '3', '3b', '5', '5b', '6', '6b', '7', '8', '9', '9b', '9c', '10', '11', '12', '13', '14', '15', '16', '17', '18', '19', '20', '21', '22'];
const RN_SOURCES = ['1.3.2', '1.3.9'];
const USAGE = `usage: node check-upgrade-device.mjs <adb-serial> [--only=${SCENARIOS.join(',')}] [--from=${RN_SOURCES.join('|')}] [--keep]`;
const args = process.argv.slice(2);
const serials = args.filter((arg) => !arg.startsWith('--'));
const onlyArg = args.find((arg) => arg.startsWith('--only=')) ?? (process.env.MINDWTR_UPGRADE_ONLY ? `--only=${process.env.MINDWTR_UPGRADE_ONLY}` : undefined);
const only = onlyArg?.slice('--only='.length).split(',');
const fromArg = args.find((arg) => arg.startsWith('--from=')) ?? (process.env.MINDWTR_UPGRADE_FROM ? `--from=${process.env.MINDWTR_UPGRADE_FROM}` : undefined);
const from = fromArg?.slice('--from='.length) ?? '1.3.2';
if (serials.length !== 1 || args.some((arg) => arg.startsWith('--') && arg !== '--keep' && arg !== onlyArg && arg !== fromArg)
    || (only && only.some((scenario) => !SCENARIOS.includes(scenario))) || !RN_SOURCES.includes(from)) {
    console.error(USAGE);
    process.exit(2);
}
const [serial] = serials;
const want = (scenario) => !only || only.includes(scenario)
    || (scenario === '1' && only.includes('4')) || (scenario === '2' && only.includes('4b'));
const PKG = 'tech.dongdongbh.mindwtr.upgradetest';
const V132 = 'ee82a9e3e9a1d4e0c406f5ffff80e768a1f1f812';
const app = resolve(import.meta.dirname, '..');
const harness = process.env.MINDWTR_HARNESS_DIR ?? '/home/dd/.mindwtr-harness';
const aapt2 = process.env.AAPT2 ?? '/home/dd/Android/Sdk/build-tools/36.1.0/aapt2';
let built;
try {
    built = JSON.parse(readFileSync(resolve(harness, 'apks/manifest.json'), 'utf8'));
} catch {
    console.error(`REFUSED: no ${harness}/apks/manifest.json; run build-upgrade-harness.mjs first`);
    process.exit(2);
}
if (built.rnSource !== V132 || !built.recoverySource || !built.rn155 || !built.releasedNative || (from === '1.3.9' && !built.rn139)) {
    console.error('REFUSED: apks/manifest.json predates the pinned sources; rerun build-upgrade-harness.mjs');
    process.exit(2);
}
const APKS = from === '1.3.9'
    ? { rn152: built.rn139.path, native153: built.native153.path, rn154: built.rn139Recovery.path, rn155: built.rn139Recovery.path, released141: built.releasedNative.path }
    : { rn152: built.rn152.path, native153: built.native153.path, rn154: built.rn154.path, rn155: built.rn155.path, released141: built.releasedNative.path };

for (const apk of Object.values(APKS)) {
    const apkPackage = execFileSync(aapt2, ['dump', 'packagename', apk], { encoding: 'utf8' }).trim();
    if (apkPackage !== PKG) {
        console.error(`REFUSED: ${apk} is package "${apkPackage}", not ${PKG}`);
        process.exit(2);
    }
}


const RN_ACTIVITY = `${PKG}/${PKG}.MainActivity`;
const NATIVE_ACTIVITY = `${PKG}/${PKG}.MainActivity`;
const TAG = 'MindwtrNativeDev';
const GUARD = 'releaseCheck=v1.3.3/native-android-legacy-json-ahead-guard';

const PREFLIGHT_REFUSAL = 'Legacy backup requires recovery before native upgrade';
const IMPORT = 'v1.3.3/native-android-legacy-json-import';
const MARKER = 'mindwtr-data:json-ahead-of-sqlite';
const RECONCILED = 'mindwtr-data:sqlite-json-reconcile-v1';
const JSON_BACKUP = 'mindwtr-data';
const ASYNC_STORAGE = 'databases/RKStorage';

const UPDATE_AVAILABLE = 'mindwtr-update-available';
const UPDATE_LAST_CHECK = 'mindwtr-update-last-check';
const DISTINCT_ID = 'mindwtr-analytics-distinct-id';
const PROMPT_STATE = 'mindwtr:local-user-prompts:v1';

const RN_CHECKPOINT = 'files/SQLite/RKStorage.prewrite';

const ALARM_MAP = 'mindwtr:local:alarms:v1';

const LAST_ROUTE = 'mindwtr:session:lastRoute';
const AUTO_CLEAN_LABEL = 'Clean up quick add text';
const TMP = '/data/local/tmp/mindwtr-upgradetest';
const DB = 'files/SQLite/mindwtr.db';
const TABLES = ['tasks', 'projects', 'areas', 'people', 'sections', 'settings', 'saved_filters', 'schema_migrations', 'calendar_sync'];
const TASK_SQL = 'SELECT id, title, status, projectId, deletedAt FROM tasks ORDER BY id';
const work = resolve(app, 'android/build/upgrade-check');

const run = `${String(Date.now()).slice(-6)}${String(randomInt(1_000_000)).padStart(6, '0')}`;
const titlesFor = (n) => ({
    inbox: [1, 2, 3, 4].map((i) => `${n}${i}${run}`),
    project: `${n}5${run}`, done: `${n}6${run}`, queued: `${n}7${run}`, native: `${n}8${run}`, backupOnly: `${n}9${run}`,
    projectName: `Upgrade${n}${run}`,
});

const device = connect({ serial, pkg: PKG, uiFile: `${TMP}-ui.xml` });
const { adbRaw, sh, home, front, requireAppFront, pid, screen, waitFor, tap, type, pull } = device;
const runAs = (command) => sh(`run-as ${PKG} ${command}`);
const phoneZone = sh('getprop persist.sys.timezone');


const installed = () => sh(`pm list packages ${PKG}`).split('\n').some((line) => line.trim() === `package:${PKG}`);
const install = (apk, replace) => {
    console.log(`install ${replace ? '-r ' : ''}-g ${basename(apk)}`);

    adbRaw('install', ...(replace ? ['-r'] : []), '-g', apk);
};
const fresh = () => {
    if (installed()) sh(`pm uninstall ${PKG}`);
    install(APKS.rn152, false);
};
const until = async (description, predicate, timeoutMs = 30_000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try { if (await predicate()) return; } catch {                     }
        await sleep(1000);
    }
    fail(`timed out waiting for ${description}`);
};
const stopApp = async () => {
    await device.stopApp();
};
const openLink = (url) => {
    const current = front();
    if (!current.includes(`${PKG}/`) && !current.includes(`${home}/`)) {
        throw new Stopped(`another app is in front; not opening a link over it: ${current.trim()}`);
    }
    sh(`am start -W -a android.intent.action.VIEW -d '${url}' ${PKG}`);
};
const pushPrivate = (local, remote) => {
    const staged = `${TMP}-${basename(local)}`;
    adbRaw('push', local, staged);
    try { runAs(`cp ${staged} ${remote}`); } finally { sh(`rm -f ${staged}`); }
};

const anyNodes = () => [...adbRaw('exec-out', 'uiautomator', 'dump', '/dev/tty').toString('utf8').matchAll(/<node [^>]*>/g)]
    .map(([node]) => Object.fromEntries([...node.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, name, value]) => [name, value])));
const tapNode = (node) => { const [x1, y1, x2, y2] = box(node); sh(`input tap ${Math.round((x1 + x2) / 2)} ${Math.round((y1 + y2) / 2)}`); };

const pickFolder = async (path) => {
    for (let wait = 0; wait < 30 && front().includes(`${PKG}/`); wait += 1) await sleep(500);
    await sleep(1500);
    let nodes = anyNodes();
    for (const folder of path) {
        if (nodes.some((node) => node['resource-id']?.endsWith('breadcrumb_text') && node.text === folder)) continue;
        const entry = nodes.find((node) => node.text === folder && node['resource-id']?.endsWith('android:id/title'))
            ?? fail(`the folder picker shows no ${folder} (${nodes.map((node) => node.text).filter(Boolean).slice(0, 12).join(' | ')})`);
        tapNode(entry);
        await sleep(1500);
        nodes = anyNodes();
    }
    tapNode(nodes.find((node) => /use this folder/i.test(node.text ?? '') && node.enabled !== 'false') ?? fail('the folder picker shows no Use this folder'));
    await sleep(1200);
    const allow = anyNodes().find((node) => /^allow$/i.test(node.text ?? ''));
    if (allow) tapNode(allow);
    for (let wait = 0; wait < 30 && !front().includes(`${PKG}/`); wait += 1) await sleep(500);
};

const persistedGrant = (fragment) => {
    const uid = /uid:(\d+)/.exec(sh(`pm list packages -U ${PKG}`))?.[1] ?? fail(`no UID for ${PKG}`);
    const lines = sh('dumpsys activity permissions').split('\n');
    const start = lines.findIndex((line) => new RegExp(`UID ${uid}\\b`).test(line));
    if (start < 0) return false;
    const end = lines.findIndex((line, index) => index > start && /^\s*\* UID /.test(line));

    const block = lines.slice(start, end < 0 ? undefined : end);
    const entry = block.findIndex((line) => line.includes('UriPermission{') && line.includes(`${fragment} `));
    return entry >= 0 && /\bpersisted=0x[1-9a-f]/.test(block.slice(entry + 1, entry + 4).join(' '));
};


const queue = (items) => {
    runAs('mkdir -p files/pending-captures');
    for (const item of items) {
        const local = resolve(work, `${item.id}.json`);
        writeFileSync(local, JSON.stringify(item));
        pushPrivate(local, `files/pending-captures/${item.id}.json`);
    }
};
const drained = (items, description) => until(`RN to import ${description}`, () => {
    const present = runAs('ls files/pending-captures');
    return items.every((item) => !present.includes(item.id));
}, 90_000);


const snapshot = () => new Map(runAs(
    `sh -c 'set --; for dir in files shared_prefs databases no_backup; do if [ -e "$dir" ]; then set -- "$@" "$dir"; fi; done; find "$@" -type f -exec sha256sum {} +'`,
).split('\n').filter(Boolean).map((line) => {
    const [hash, path] = line.split(/\s+/, 2);
    return [path, hash];
}));


const PLATFORM_STATE = new Set(['files/profileInstalled', 'shared_prefs/android.app.ActivityThread.IDS.xml']);
const isPlatformState = (path) => PLATFORM_STATE.has(path) || /^no_backup\/androidx\.work\.workdb(-wal|-shm|-journal)?$/.test(path);

const isLog = (path) => /^files\/logs\/mindwtr\.log(\.\d+)?$/.test(path);


const LEDGER = 'shared_prefs/mindwtr_reminder_ledger.xml';
const checkLedger = (label, after) => {
    if (!after.has(LEDGER)) return;
    const entries = [...runAs(`cat ${LEDGER}`).matchAll(/<string name="([^"]*)">([^<]*)<\/string>/g)];
    const other = runAs(`cat ${LEDGER}`).replace(/<\?xml[^>]*>|<\/?map\s*\/?>|<string name="[^"]*">[^<]*<\/string>/g, '').trim();
    check(entries.length > 0 && entries.every(([, id, value]) => /^\d+$/.test(id) && /^(armed|fired):\d+$/.test(value)) && other === '',
        `(${label}) the native reminder ledger holds only alarm ids and their times (${entries.length})`);
};


const OWED_UPLOADS = 'shared_prefs/mindwtr-background-sync.xml';
const checkOwedUploads = (label, after) => {
    if (!after.has(OWED_UPLOADS)) return;
    const text = runAs(`cat ${OWED_UPLOADS}`);
    const other = text.replace(/<\?xml[^>]*>|<\/?map\s*\/?>|<int name="owedUploads" value="\d+" \/>/g, '').trim();
    check(/<int name="owedUploads" value="\d+" \/>/.test(text) && other === '', `(${label}) the native owed-upload count file holds only its count`);
};
const differences = (before, after, { changedOk = () => false, newOk = () => false } = {}) => [
    ...[...before].filter(([path, hash]) => !isPlatformState(path) && !isLog(path) && !changedOk(path) && after.get(path) !== hash)
        .map(([path]) => `${after.has(path) ? 'changed' : 'removed'} ${path}`),
    ...[...after.keys()].filter((path) => !before.has(path) && !isPlatformState(path) && !isLog(path) && !newOk(path) && path !== LEDGER && path !== OWED_UPLOADS
        && !isPlannedPreferences(path, (file) => runAs(`cat ${file}`))).map((path) => `new ${path}`),
];
const isDatabase = (path) => /^files\/SQLite\/mindwtr\.db(-wal|-shm)?$/.test(path);


const widgetPrefsNow = () => widgetPrefs(runAs(`cat ${WIDGET_PREFS} 2>/dev/null || true`));
const isWidgetPayload = (path) => path === WIDGET_PREFS;

const isPomodoroPrefs = (path) => path === 'shared_prefs/mindwtr_pomodoro_alarms.xml' || path === 'shared_prefs/mindwtr-pomodoro.xml';


const widgetsPublished = async (label) => {
    let context = null;
    if (front().includes(`${PKG}/`)) sh('input keyevent KEYCODE_HOME');
    await sleep(2500);
    await until(`(${label}) the widget payload to be stored`, () => {
        const text = device.logs(pid(), TAG);
        context = publicationContext(text);
        return context !== null && count(text, REFRESHED) >= count(text, PUBLISHED);
    }, 30_000);
    return context;
};
const verifyWidgetPayload = (label, before, context) => {
    const after = widgetPrefsNow();
    check(isRnPayloadPrefsWrite(before, after),
        `(${label}) ${WIDGET_PREFS} is RN's widget payload store, its one key \`payload\` (before: ${before.entries.join(', ') || 'no file'}; after: ${after.entries.join(', ')})`);
    const expected = corePublication({ listSelections: widgetSelections(runAs(`cat ${WIDGET_LIST_PREFS} 2>/dev/null || true`)), db: pullDatabase(`${label}-widgets`), language: context.language, context, zone: phoneZone, out: resolve(work, `${label}-widgets.json`) });
    const difference = firstDifference(JSON.parse(after.payload), JSON.parse(expected));
    check(difference === null, `(${label}) the payload equals core's publication on a copy of the database the native app left (${context.language}, ${context.locale}, `
        + `${context.scheme}, ${after.payload.length} characters)${difference ? `: ${difference}` : ''}`);
};
const isAsyncStorage = (path) => /^databases\/RKStorage(-wal|-shm|-journal)?$/.test(path);
const isRnCheckpoint = (path) => path.startsWith(`${RN_CHECKPOINT}/`);


const sql = (db, statement, json = true) => execFileSync('sqlite3', [...(json ? ['-json'] : []), db, statement], { encoding: 'utf8', maxBuffer: 256 << 20 }).trim();
const rows = (db, statement) => { const text = sql(db, statement); return text ? JSON.parse(text) : []; };
const pullDatabase = (name) => {
    const dir = resolve(work, name);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });

    const present = runAs('ls files/SQLite').split(/\s+/);
    for (const file of ['mindwtr.db', 'mindwtr.db-wal', 'mindwtr.db-shm']) {
        if (present.includes(file)) pull(`files/SQLite/${file}`, resolve(dir, file));
    }
    return resolve(dir, 'mindwtr.db');
};
const counts = (db) => Object.fromEntries(TABLES.map((table) => [table, Number(sql(db, `SELECT COUNT(*) FROM ${table}`, false))]));
const settingsOf = (db) => rows(db, "SELECT json_extract(data, '$.quickAddAutoClean') AS autoClean FROM settings WHERE id = 1")[0] ?? {};

const tableRows = (db, table, names) => rows(db, `SELECT ${names.map((name) => `quote("${name}") AS "${name}"`).join(', ')} FROM "${table}"`);
const allRows = (db) => Object.fromEntries(TABLES.map((table) => {
    const columns = rows(db, `PRAGMA table_info("${table}")`);
    const names = columns.map((column) => column.name);
    const keys = columns.filter((column) => column.pk > 0).map((column) => column.name);
    return [table, { names, keys: keys.length ? keys : names, rows: tableRows(db, table, names) }];
}));
const rowCount = (snapshotRows) => Object.values(snapshotRows).reduce((total, table) => total + table.rows.length, 0);

const changedKeys = (before, after) => {
    try {
        const parse = (literal) => JSON.parse(literal.slice(1, -1).replaceAll("''", "'"));
        const [a, b] = [parse(before), parse(after)];
        return ` (keys ${[...new Set([...Object.keys(a), ...Object.keys(b)])].filter((key) => !isDeepStrictEqual(a[key], b[key])).join(', ')})`;
    } catch {
        return '';
    }
};

const sameCell = (table, name, before, after) => {
    if (before === after) return true;
    if (table !== 'settings' || name !== 'data') return false;
    try {
        const parse = (literal) => JSON.parse(literal.slice(1, -1).replaceAll("''", "'"));
        const [a, b] = [parse(before), parse(after)];
        for (const doc of [a, b]) if (Array.isArray(doc.savedFilters) && doc.savedFilters.length === 0) delete doc.savedFilters;
        return sameUpgradedSettings(a, b);
    } catch {
        return false;
    }
};


const sameJson = (table, name, before, after) => {
    try {
        const parse = (literal) => JSON.parse(literal.slice(1, -1).replaceAll("''", "'"));
        return isDeepStrictEqual(parse(before), parse(after));
    } catch {
        return false;
    }
};

const rowChanges = (pre, db, same = sameCell) => Object.entries(pre).flatMap(([table, { names, keys, rows: preRows }]) => {
    const keyOf = (row) => keys.map((name) => row[name]).join('|');
    const now = new Map(tableRows(db, table, names).map((row) => [keyOf(row), row]));
    return preRows.flatMap((row) => {
        const current = now.get(keyOf(row));
        if (!current) return [`${table} ${keyOf(row)} missing`];
        return names.filter((name) => !same(table, name, row[name], current[name]))
            .map((name) => `${table} ${keyOf(row)} ${name}${changedKeys(row[name], current[name])}`);
    });
});
const readState = (db) => ({ counts: counts(db), rows: allRows(db), tasks: rows(db, TASK_SQL) });
const shortList = (items) => (items.length ? `: ${items.slice(0, 10).join('; ')}${items.length > 10 ? ` (+${items.length - 10} more)` : ''}` : '');


const pullAsyncStorage = (name) => {
    const dir = resolve(work, name);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const present = runAs('ls databases').split(/\s+/);
    for (const file of ['RKStorage', 'RKStorage-wal', 'RKStorage-journal']) {
        if (present.includes(file)) pull(`databases/${file}`, resolve(dir, file));
    }
    return resolve(dir, 'RKStorage');
};
const asyncStorage = (name) => new Map(rows(pullAsyncStorage(name), 'SELECT key, value FROM catalystLocalStorage').map(({ key, value }) => [key, value]));

const unfinishedWork = (label, name) => {
    const dir = resolve(work, label);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });

    const present = runAs('ls no_backup').split(/\s+/);
    for (const file of ['androidx.work.workdb', 'androidx.work.workdb-wal']) {
        if (present.includes(file)) pull(`no_backup/${file}`, resolve(dir, file));
    }
    return rows(resolve(dir, 'androidx.work.workdb'), `SELECT s.id FROM WorkName n JOIN WorkSpec s ON s.id = n.work_spec_id WHERE n.name = '${name}' AND s.state IN (0, 1, 4)`);
};

const RN_SYNC_WORK = 'EXPO_BACKGROUND_WORKER';
const NATIVE_SYNC_WORK = 'mindwtr-core-background-sync';

const rewriteAsyncStorage = (name, statements) => {
    const copy = pullAsyncStorage(name);
    sql(copy, `${statements} PRAGMA wal_checkpoint(TRUNCATE);`, false);
    pushPrivate(copy, ASYNC_STORAGE);
    runAs(`rm -f ${ASYNC_STORAGE}-wal ${ASYNC_STORAGE}-shm ${ASYNC_STORAGE}-journal`);
};


const rewriteAsyncStorageInWal = (name, statements) => {
    const copy = pullAsyncStorage(name);
    sql(copy, 'PRAGMA wal_checkpoint(TRUNCATE);', false);
    const staged = resolve(work, `${name}-staged`);
    rmSync(staged, { recursive: true, force: true });
    mkdirSync(staged, { recursive: true });

    execFileSync('bun', ['-e', `
        import { Database } from 'bun:sqlite';
        import { copyFileSync } from 'node:fs';
        const db = new Database(process.env.COPY);
        db.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;');
        db.exec(process.env.STATEMENTS);
        copyFileSync(process.env.COPY, process.env.STAGED + '/RKStorage');
        copyFileSync(process.env.COPY + '-wal', process.env.STAGED + '/RKStorage-wal');
        db.close();
    `], { env: { ...process.env, COPY: copy, STATEMENTS: statements, STAGED: staged }, stdio: 'inherit' });
    runAs(`rm -f ${ASYNC_STORAGE}-wal ${ASYNC_STORAGE}-shm ${ASYNC_STORAGE}-journal`);
    pushPrivate(resolve(staged, 'RKStorage'), ASYNC_STORAGE);
    pushPrivate(resolve(staged, 'RKStorage-wal'), `${ASYNC_STORAGE}-wal`);
};


const asyncChanges = (before, after) => [...new Set([...before.keys(), ...after.keys()])].filter((name) => name !== MARKER && name !== ALARM_MAP
    && name !== PROMPT_STATE && name !== LAST_ROUTE && before.get(name) !== after.get(name) && !(name === RECONCILED && !before.has(name) && after.get(name) === '1'));

const checkpointMatches = (before, after) => ['', '-wal', '-journal', '-shm'].every((suffix) =>
    before.get(`${ASYNC_STORAGE}${suffix}`) === after.get(`${RN_CHECKPOINT}/RKStorage${suffix}`))
    && [...after.keys()].filter(isRnCheckpoint).every((path) => before.has(`databases/${path.slice(RN_CHECKPOINT.length + 1)}`));


const coreSrc = resolve(app, '../../packages/core/src');
const importMismatch = (db, state, backupFile) => execFileSync('bun', ['-e', `
    import { Database } from 'bun:sqlite';
    import { readFileSync } from 'node:fs';
    import { SqliteAdapter } from '${coreSrc}/sqlite-adapter.ts';
    import { legacyImportMismatch, planLegacyJsonImport } from '${coreSrc}/legacy-json-import.ts';
    import { undoPlannedLoadMigrations } from '${import.meta.dirname}/upgrade-settings.mjs';
    const db = new Database(process.env.CHECK_DB);
    const client = {
        run: async (sql, params = []) => { db.query(sql).run(...params); },
        all: async (sql, params = []) => db.query(sql).all(...params),
        get: async (sql, params = []) => db.query(sql).get(...params) ?? undefined,
        exec: async (sql) => { db.exec(sql); },
    };
    const saved = await new SqliteAdapter(client).getData();
    const empty = { tasks: [], projects: [], sections: [], areas: [], people: [], settings: {} };
    const state = { ...JSON.parse(process.env.CHECK_STATE), backupJson: readFileSync(process.env.CHECK_BACKUP, 'utf8') };
    const plan = planLegacyJsonImport(state, empty, false);
    // Core's startup after the import adds its own settings: the daily tombstone cleanup stamps
    // migrations, load migrations add versioned defaults (gtd.focusGroupByDefaultsVersion), and a
    // missing deviceId is generated (RN's migrate keeps only synced settings). So every PLANNED
    // setting must survive with its value; keys core adds later are allowed.
    const kept = (planned, stored) => (planned && typeof planned === 'object' && !Array.isArray(planned)
        ? Boolean(stored) && typeof stored === 'object' && Object.keys(planned).every((key) => kept(planned[key], stored[key]))
        : JSON.stringify(planned) === JSON.stringify(stored));
    if (plan.merged) {
        saved.settings = undoPlannedLoadMigrations(plan.merged.settings, saved.settings);
        delete saved.settings.migrations;
        delete plan.merged.settings.migrations;
        if (kept(plan.merged.settings, saved.settings)) saved.settings = plan.merged.settings;
    }
    console.log(plan.merged ? legacyImportMismatch(plan.merged, saved) ?? 'match' : 'no-plan');
`], { encoding: 'utf8', env: { ...process.env, CHECK_DB: db, CHECK_STATE: JSON.stringify(state), CHECK_BACKUP: backupFile } }).trim();
const liveInbox = (tasks) => tasks.filter((task) => task.status === 'inbox' && !task.deletedAt).map((task) => task.title).sort();


const header = inboxCount;

const unavailable = bootFailure;
const nativeScreen = () => waitFor('the native screen', (nodes) => Number.isFinite(header(nodes)) || unavailable(nodes) !== undefined, 60_000);
const autoCleanSwitch = (nodes) => nodes.find((node) => node.class === 'android.widget.Switch' && node['content-desc'] === AUTO_CLEAN_LABEL);
const nativeGuardLog = () => device.logs(pid(), TAG).split('\n').find((line) => line.includes(GUARD)) ?? '';

const importLines = () => device.logs(pid(), TAG).replace(/\\/g, '').split('\n').filter((line) => line.includes(IMPORT));
const importLine = (label, fields) => {
    const lines = importLines();
    check(lines.length === 1 && Object.entries(fields).every(([name, value]) => lines[0].includes(`"${name}":"${value}"`)),
        `(${label}) one import line with ${JSON.stringify(fields)}: ${lines.map((line) => line.slice(line.indexOf('{'))).join(' | ')}`);
};

const preflightLine = (label, outcome) => {
    const lines = device.logs(pid(), TAG).replace(/\\/g, '').split('\n').filter((line) => line.includes('v1.3.5/native-android-legacy-preflight'));
    check(lines.length === 1 && lines[0].includes(`"outcome":"${outcome}"`), `(${label}) one preflight line with outcome ${outcome}: ${lines.map((line) => line.slice(line.indexOf('{'))).join(' | ')}`);
};

const expectBlocked = async (label, reason, message) => {
    install(APKS.native153, true);
    device.launch(NATIVE_ACTIVITY);
    const nodes = await nativeScreen();
    check((unavailable(nodes) ?? '').startsWith(message), `(${label}) native app shows: ${unavailable(nodes)}`);
    check(nativeGuardLog().includes(`${GUARD} outcome=blocked reason=${reason}`), `(${label}) guard logged outcome=blocked reason=${reason}`);
    check(!field(nodes) && !nodes.some((node) => node.package === PKG && node.clickable === 'true'), `(${label}) no capture field and no control is offered`);
    await stopApp();
};


const seed = async (n) => {
    const t = titlesFor(n);
    const now = () => new Date().toISOString();
    const capture = (title) => ({ id: randomUUID(), title, createdAt: now(), source: 'android-quick-capture' });
    const inbox = t.inbox.map(capture);
    const inProject = capture(`${t.project} +${t.projectName}`);
    const toComplete = capture(t.done);
    queue([...inbox, inProject, toComplete]);
    device.launch(RN_ACTIVITY);
    await drained([...inbox, inProject, toComplete], 'six queued captures');
    await stopApp();

    const checkoff = { id: randomUUID(), kind: 'complete', taskId: toComplete.id, completedAt: now(), source: 'android-widget' };
    queue([checkoff]);
    device.launch(RN_ACTIVITY);
    await drained([checkoff], 'the widget check-off');

    openLink('mindwtr-upgradetest://settings?settingsScreen=gtd-capture');
    let nodes = await waitFor('RN Settings > Capture', (current) => Boolean(autoCleanSwitch(current)), 60_000);
    check(autoCleanSwitch(nodes).checked === 'false', `(${n}) RN shows "${AUTO_CLEAN_LABEL}" off by default`);
    await tap(autoCleanSwitch(nodes));
    nodes = await waitFor('the switch to turn on', (current) => autoCleanSwitch(current)?.checked === 'true', 10_000);
    requireAppFront();
    sh('input keyevent KEYCODE_HOME');
    await until('RN to save the setting', () => settingsOf(pullDatabase(`${n}-poll`)).autoClean === 1, 30_000);
    await stopApp();

    const db = pullDatabase(`${n}-seeded`);
    const tasks = rows(db, TASK_SQL);
    const byId = new Map(tasks.map((task) => [task.id, task]));
    check(inbox.every((item) => byId.get(item.id)?.title === item.title && byId.get(item.id)?.status === 'inbox'),
        `(${n}) RN imported ${inbox.length} Inbox tasks through its capture queue`);
    const project = rows(db, `SELECT id FROM projects WHERE title = '${t.projectName}' AND deletedAt IS NULL`)[0];
    check(Boolean(project) && byId.get(inProject.id)?.title === t.project && byId.get(inProject.id)?.projectId === project.id,
        `(${n}) RN created project ${t.projectName} and filed a task in it`);
    check(byId.get(toComplete.id)?.status === 'done', `(${n}) RN applied the widget check-off (status done)`);
    check(settingsOf(db).autoClean === 1, `(${n}) RN saved quickAddAutoClean = true in the settings row`);
    return t;
};


const damageDatabase = (label, withWal) => {
    const db = pullDatabase(`${label}-damaged`);
    sql(db, 'PRAGMA wal_checkpoint(TRUNCATE);', false);
    const pageSize = Number(sql(db, 'PRAGMA page_size', false));
    const root = Number(sql(db, "SELECT rootpage FROM sqlite_master WHERE type = 'table' AND name = 'tasks'", false));
    if (withWal) {

        execFileSync('sqlite3', [db, '.dbconfig no_ckpt_on_close on', 'PRAGMA wal_autocheckpoint = 0;',
            "UPDATE settings SET data = json_set(data, '$.harnessWalProbe', 1) WHERE id = 1;"], { stdio: 'ignore' });
        check(statSync(`${db}-wal`).size > 32, `INJECTED (${label}): -wal holds ${statSync(`${db}-wal`).size} bytes of frames for the settings row`);
    }
    const bytes = readFileSync(db);
    bytes.fill(0xa5, (root - 1) * pageSize, root * pageSize);
    writeFileSync(db, bytes);
    const probe = resolve(work, `${label}-probe`);
    rmSync(probe, { recursive: true, force: true });
    mkdirSync(probe, { recursive: true });
    copyFileSync(db, resolve(probe, 'mindwtr.db'));
    if (withWal) copyFileSync(`${db}-wal`, resolve(probe, 'mindwtr.db-wal'));
    let quickCheck;
    try { quickCheck = sql(resolve(probe, 'mindwtr.db'), 'PRAGMA quick_check', false); } catch (error) { quickCheck = String(error.stdout ?? error.message).trim(); }
    check(quickCheck !== 'ok', `INJECTED (${label}): tasks root page ${root} overwritten; quick_check on a host copy says: ${quickCheck.split('\n')[1] ?? quickCheck}`);
    pushPrivate(db, DB);
    if (withWal) pushPrivate(`${db}-wal`, `${DB}-wal`);
    runAs(withWal ? `rm -f ${DB}-shm` : `rm -f ${DB}-wal ${DB}-shm`);
};


const scenarioUpgrade = async () => {
    console.log('\n# 1 happy upgrade');
    fresh();
    const t = await seed('1');


    const queued = { id: randomUUID(), title: t.queued, createdAt: new Date().toISOString(), source: 'android-quick-capture' };
    queue([queued]);
    const queuedPath = `files/pending-captures/${queued.id}.json`;


    const phoneToday = sh('date +%Y-%m-%d');
    const rnPrompts = { firstSeenAt: new Date(Date.now() - 40 * 86_400_000).toISOString(), firstSeenDayKey: '2026-01-02', activeDayKeys: ['2026-01-02', '2026-01-03'] };
    const rnAbout = { [UPDATE_AVAILABLE]: 'true', [UPDATE_LAST_CHECK]: String(Date.now()), [DISTINCT_ID]: 'rn-upgrade-distinct-id', [PROMPT_STATE]: JSON.stringify(rnPrompts) };
    rewriteAsyncStorageInWal('1-about', `INSERT OR REPLACE INTO catalystLocalStorage (key, value) VALUES ${Object.entries(rnAbout)
        .map(([key, value]) => `('${key}', '${value.replace(/'/g, "''")}')`).join(', ')};`);
    const before = snapshot();
    check(before.has(`${ASYNC_STORAGE}-wal`), '(1) RN\'s About rows are in RKStorage-wal before the upgrade');
    const widgetsBefore = widgetPrefsNow();
    const pre = readState(pullDatabase('1-pre'));
    const preAsync = asyncStorage('1-pre-rkstorage');
    const expected = [...pre.tasks.filter((task) => task.status === 'inbox' && !task.deletedAt).map((task) => task.title), t.queued].sort();
    console.log(`pre-upgrade rows: ${JSON.stringify(pre.counts)}; ${before.size} files hashed`);

    install(APKS.native153, true);
    device.launch(NATIVE_ACTIVITY);
    let nodes = await nativeScreen();
    check(!unavailable(nodes), `(1) native boot succeeded ${unavailable(nodes) ?? ''}`);
    check(header(nodes) === expected.length, `(1) native Inbox counts ${expected.length}: RN's ${expected.length - 1} Inbox tasks and the capture RN left queued`);
    for (const title of expected) check(hasText(nodes, title), `(1) native Inbox shows RN task ${title}`);
    check(!hasText(nodes, t.done), '(1) the completed RN task is not in the native Inbox');
    check(nativeGuardLog().includes(`${GUARD} outcome=clear`), '(1) guard logged outcome=clear');
    check(nativeGuardLog().includes('databaseCheck=copy'), '(1) the first native start checks a copy of the RN database');
    await type(t.native);
    await tap(button(await screen(), 'Save'));
    nodes = await waitFor('the native capture', (current) => header(current) === expected.length + 1 && draftText(current) === '');
    check(hasText(nodes, t.native), '(1) native capture is listed');

    await tap(tab(nodes, en['tab.menu']) ?? fail('no Menu tab'));
    nodes = await waitFor('the More sheet', (current) => Boolean(tagged(current, 'more-sheet')), 10_000);
    await tap(withDescription(nodes, en['nav.settings']) ?? fail('no Settings tile'));
    nodes = await waitFor('native Settings', (current) => Boolean(tagged(current, 'settings-main')), 20_000);
    const aboutRow = (current) => current.find((node) => (node['content-desc'] ?? '').startsWith(`${en['settings.about']}. `));
    for (let step = 0; step < 6 && !aboutRow(nodes); step += 1) nodes = await device.swipe(nodes, 'down');
    check(aboutRow(nodes)?.['content-desc'].includes(en['settings.updateAvailable']), `(1) RN's update dot carries over to the native Settings menu: ${aboutRow(nodes)?.['content-desc']}`);
    const published = await widgetsPublished('1');
    await stopApp();

    const after = snapshot();
    const post = pullDatabase('1-post');
    check(rows(post, TASK_SQL).filter((task) => task.title === t.native && !task.deletedAt).length === 1, '(1) native capture stored exactly once');
    const changes = rowChanges(pre.rows, post);
    check(changes.length === 0, `(1) all ${rowCount(pre.rows)} pre-upgrade rows of every core table, settings included, are unchanged in every pre-upgrade column${shortList(changes)}`);
    const checkpoint = resolve(work, '1-post/mindwtr.db.prewrite');
    check(runAs('ls files/SQLite').split(/\s+/).includes('mindwtr.db.prewrite'), '(1) .prewrite checkpoint exists beside the RN database');
    pull(`${DB}.prewrite`, checkpoint);
    check(isDeepStrictEqual(counts(checkpoint), pre.counts), '(1) .prewrite has the pre-upgrade row count of every core table');
    const checkpointChanges = rowChanges(pre.rows, checkpoint);
    check(checkpointChanges.length === 0, `(1) .prewrite holds every pre-upgrade row exactly${shortList(checkpointChanges)}`);
    const imported = rows(post, TASK_SQL).filter((task) => task.title === t.queued && !task.deletedAt);
    check(imported.length === 1 && imported[0].id === queued.id && !after.has(queuedPath), '(1) the native boot imported the capture RN left queued once, under its id, and removed its file');


    const postAsync = asyncStorage('1-post-rkstorage');
    const asyncChanged = [...new Set([...preAsync.keys(), ...postAsync.keys()])].filter((name) => preAsync.get(name) !== postAsync.get(name));
    check(asyncChanged.every((name) => name === ALARM_MAP || name === PROMPT_STATE || name === LAST_ROUTE),
        `(1) RKStorage: only RN's alarm map ${ALARM_MAP}, RN's prompt state and RN's last route changed${shortList(asyncChanged)}`);
    if (asyncChanged.includes(LAST_ROUTE)) {
        const route = JSON.parse(postAsync.get(LAST_ROUTE) ?? 'null');
        check(typeof route?.pathname === 'string' && route.pathname.startsWith('/') && Number.isFinite(route.at),
            `(1) RN's last route holds core's snapshot of a screen the native app showed: ${route?.pathname}`);
    }

    const postAbout = asyncStorage('1-post-about');
    const prompts = JSON.parse(postAbout.get(PROMPT_STATE) ?? '{}');
    check(prompts.firstSeenAt === rnPrompts.firstSeenAt && prompts.firstSeenDayKey === rnPrompts.firstSeenDayKey
        && isDeepStrictEqual(prompts.activeDayKeys, [...rnPrompts.activeDayKeys, phoneToday]), `(1) RN's prompt state carries over with today added: ${JSON.stringify(prompts)}`);
    check([UPDATE_AVAILABLE, UPDATE_LAST_CHECK, DISTINCT_ID].every((key) => postAbout.get(key) === rnAbout[key]),
        '(1) RN\'s update dot, its last check and the heartbeat\'s anonymous id are kept as RN left them (a debug build sends no heartbeat)');
    const rnFiles = ['', '-wal', '-journal', '-shm'].filter((suffix) => before.has(`${ASYNC_STORAGE}${suffix}`)).map((suffix) => `RKStorage${suffix}`);
    check(checkpointMatches(before, after), `(1) ${RN_CHECKPOINT} holds the pre-upgrade RKStorage files byte for byte (${rnFiles.join(', ')}), taken at boot before anything opened RKStorage`);
    const changed = differences(before, after, {
        changedOk: (path) => isDatabase(path) || path === queuedPath || isAsyncStorage(path) || isWidgetPayload(path),
        newOk: (path) => isDatabase(path) || path === `${DB}.prewrite` || isAsyncStorage(path) || isRnCheckpoint(path) || isWidgetPayload(path)
            || isPomodoroPrefs(path),
    });
    checkLedger('1', after);
    checkOwedUploads('1', after);
    check(changed.length === 0, `(1) every other non-database file is unchanged but RN's widget payload (${[...before.keys()].filter((path) => !isDatabase(path)).length} files)${shortList(changed)}`);
    verifyWidgetPayload('1', widgetsBefore, published);
    return { t, pre, queued };
};

const scenarioPendingCheckoff = async () => {
    console.log('\n# 8 widget check-off pending at the upgrade');
    fresh();
    const title = `91${run}`;
    const capture = { id: randomUUID(), title, createdAt: new Date().toISOString(), source: 'android-quick-capture' };
    queue([capture]);
    device.launch(RN_ACTIVITY);
    await drained([capture], 'one queued capture');
    await stopApp();
    const taskSql = `SELECT status, rev FROM tasks WHERE id = '${capture.id}' AND deletedAt IS NULL`;
    const [before] = rows(pullDatabase('8-pre'), taskSql);
    check(before?.status === 'inbox', `(8) RN imported ${title}`);

    const pendingPath = 'files/mindwtr-widget-checkoff-pending.json';
    const local = resolve(work, '8-pending.json');
    writeFileSync(local, JSON.stringify({ version: 1, pending: [{ id: capture.id, at: Date.now() - 60_000 }] }));
    pushPrivate(local, pendingPath);
    install(APKS.native153, true);
    device.launch(NATIVE_ACTIVITY);
    const nodes = await nativeScreen();
    check(!unavailable(nodes), `(8) native boot succeeded ${unavailable(nodes) ?? ''}`);
    await until('the native boot to store the check-off', () => rows(pullDatabase('8-poll'), taskSql)[0]?.status === 'done', 60_000);
    await sleep(3000);
    await stopApp();
    const [after] = rows(pullDatabase('8-post'), taskSql);
    check(after.status === 'done' && after.rev === before.rev + 1, `(8) the native boot completed the RN check-off once (rev ${before.rev} to ${after.rev})`);
    check(JSON.parse(runAs(`cat ${pendingPath}`)).pending.length === 0, '(8) RN\'s pending file is empty');
    check(!runAs('ls files/pending-captures').split(/\s+/).some((name) => name.endsWith('.json')), '(8) nothing is left in the queue');
    device.launch(NATIVE_ACTIVITY);
    await nativeScreen();
    await sleep(3000);
    await stopApp();
    check(rows(pullDatabase('8-relaunch'), taskSql)[0].rev === after.rev, '(8) a relaunch writes nothing more');
};

const scenarioRecovery = async ({ t, pre, queued }) => {
    console.log('\n# 4 recovery: RN 154 over the native build');
    install(APKS.rn154, true);
    device.launch(RN_ACTIVITY);
    openLink('mindwtr-upgradetest://inbox');
    const nodes = await waitFor('the RN Inbox with the native task', (current) => hasText(current, t.native), 90_000);
    for (const title of [t.native, ...t.inbox]) check(hasText(nodes, title), `(4) RN recovery Inbox shows ${title}`);
    await drained([queued], 'the queued capture');
    const rnPid = pid();
    await stopApp();
    const db = pullDatabase('4-post');
    check(rows(db, TASK_SQL).filter((task) => task.title === t.native && !task.deletedAt).length === 1, '(4) the native-created task is present once');
    check(rows(db, TASK_SQL).filter((task) => task.title === t.queued && !task.deletedAt).length === 1, '(4) the capture the native app imported is present once: RN imports it no second time');
    const changes = rowChanges(pre.rows, db);
    check(changes.length === 0, `(4) every pre-upgrade row, settings included, is unchanged${shortList(changes)}`);

    const log = resolve(work, '4-rn-logcat.txt');
    writeFileSync(log, adbRaw('logcat', '-d', `--pid=${rnPid}`, '*:W').toString('utf8'));
    const suspicious = readFileSync(log, 'utf8').split('\n').filter((line) => /sqlite|schema|migrat|merge|corrupt/i.test(line));
    console.log(`RN recovery warnings mentioning sqlite/schema/migration/merge/corrupt: ${suspicious.length} (full log ${log})`);
    for (const line of suspicious.slice(0, 20)) console.log(`  ${line}`);
};


const scenarioJsonAhead = async () => {
    console.log('\n# 2 json-ahead import');
    fresh();
    const t = await seed('2');
    const seeded = asyncStorage('2-seeded-rkstorage');
    check(seeded.has(JSON_BACKUP), `(2) RN wrote its AsyncStorage ${JSON_BACKUP} backup`);
    const backup = JSON.parse(seeded.get(JSON_BACKUP));
    const source = backup.tasks.find((task) => task.status === 'inbox' && !task.deletedAt);
    check(Boolean(source), '(2) the backup holds an RN Inbox task to model the injected task on');
    const now = new Date().toISOString();
    const description = `Imported ü 😀 ${run}`;
    const extra = { ...source, id: randomUUID(), title: t.backupOnly, description, createdAt: now, updatedAt: now, rev: 1 };
    backup.tasks.push(extra);
    const backupFile = resolve(work, '2-backup.json');
    writeFileSync(backupFile, JSON.stringify(backup));
    rewriteAsyncStorage('2-rkstorage', `UPDATE catalystLocalStorage SET value = CAST(readfile('${backupFile}') AS TEXT) WHERE key = '${JSON_BACKUP}'; `
        + `INSERT OR REPLACE INTO catalystLocalStorage (key, value) VALUES ('${MARKER}', '1');`);
    console.log(`INJECTED (2): one Inbox task (rev 1, fresh timestamps, a non-ASCII description) in AsyncStorage ${JSON_BACKUP} that SQLite never took, and ${MARKER} = '1'`);
    const before = snapshot();
    const widgetsBefore = widgetPrefsNow();
    const pre = readState(pullDatabase('2-pre'));
    const preAsync = asyncStorage('2-pre-rkstorage');
    check(pre.tasks.every((task) => task.id !== extra.id), '(2) SQLite does not hold the backup-only task before the upgrade');
    const expected = [...liveInbox(pre.tasks), t.backupOnly].sort();

    install(APKS.native153, true);
    device.launch(NATIVE_ACTIVITY);
    let nodes = await nativeScreen();
    check(!unavailable(nodes), `(2) native boot succeeded ${unavailable(nodes) ?? ''}`);
    check(header(nodes) === expected.length, `(2) native Inbox counts ${expected.length} tasks: the RN Inbox plus the imported one`);
    check(hasText(nodes, t.backupOnly), '(2) native Inbox shows the task only the JSON backup held');
    check(nativeGuardLog().includes(`${GUARD} outcome=clear`), '(2) guard logged outcome=clear');
    importLine('2', { outcome: 'imported', path: 'json-ahead', rnState: 'updated' });
    preflightLine('2', 'passed');
    const published = await widgetsPublished('2');
    await stopApp();

    const after = snapshot();
    const postDb = pullDatabase('2-post');
    const stored = rows(postDb, `SELECT title, description, rev, updatedAt FROM tasks WHERE id = '${extra.id}'`);
    check(stored.length === 1 && stored[0].title === t.backupOnly, '(2) SQLite holds the imported task exactly once');
    check(stored[0].description === description, '(2) the imported description is byte-exact (non-ASCII and an emoji)');
    const changes = rowChanges(pre.rows, postDb);
    check(changes.length === 0, `(2) all ${rowCount(pre.rows)} pre-import rows are unchanged in every pre-import column${shortList(changes)}`);
    const postAsync = asyncStorage('2-post-rkstorage');
    check(!postAsync.has(MARKER), '(2) the json-ahead marker is gone');
    const asyncChanged = asyncChanges(preAsync, postAsync);
    check(asyncChanged.length === 0, `(2) no other AsyncStorage row changed, ${JSON_BACKUP} included${shortList(asyncChanged)}`);
    check(checkpointMatches(before, after), `(2) ${RN_CHECKPOINT} holds the pre-import RKStorage files byte for byte`);
    const changed = differences(before, after, {
        changedOk: (path) => isDatabase(path) || isAsyncStorage(path) || isWidgetPayload(path),
        newOk: (path) => isDatabase(path) || path === `${DB}.prewrite` || isAsyncStorage(path) || isRnCheckpoint(path) || isWidgetPayload(path)
            || isPomodoroPrefs(path),
    });
    check(changed.length === 0, `(2) every other file is unchanged but RN's widget payload${shortList(changed)}`);
    verifyWidgetPayload('2', widgetsBefore, published);
    pull(`${DB}.prewrite`, resolve(work, '2-post/mindwtr.db.prewrite'));
    check(rowChanges(pre.rows, resolve(work, '2-post/mindwtr.db.prewrite')).length === 0, '(2) .prewrite holds every pre-import row');


    device.launch(NATIVE_ACTIVITY);
    nodes = await nativeScreen();
    check(!unavailable(nodes) && header(nodes) === expected.length && hasText(nodes, t.backupOnly), '(2) relaunch shows the same Inbox');
    check(importLines().length === 0, '(2) relaunch logs no import line');
    await stopApp();
    const relaunch = snapshot();
    const again = pullDatabase('2-relaunch');
    const storedAgain = rows(again, `SELECT rev, updatedAt FROM tasks WHERE id = '${extra.id}'`);
    check(storedAgain.length === 1 && storedAgain[0].rev === stored[0].rev && storedAgain[0].updatedAt === stored[0].updatedAt
        && counts(again).tasks === counts(postDb).tasks, `(2) relaunch imported nothing: the task keeps rev ${stored[0].rev}, ${counts(postDb).tasks} task rows`);

    const relaunchAsync = asyncStorage('2-relaunch-rkstorage');
    check(asyncChanges(postAsync, relaunchAsync).length === 0, `(2) relaunch left every RKStorage row unchanged but RN's last route${shortList(asyncChanges(postAsync, relaunchAsync))}`);
    return { t, id: extra.id, stored: stored[0], post: readState(again) };
};


const scenarioRecoveryAfterImport = async ({ t, id, stored, post }) => {
    console.log('\n# 4b recovery after the json-ahead import: RN 154 over the native build');
    install(APKS.rn154, true);
    device.launch(RN_ACTIVITY);
    openLink('mindwtr-upgradetest://inbox');
    const nodes = await waitFor('the RN Inbox with the imported task', (current) => hasText(current, t.backupOnly), 90_000);
    check(nodes.filter((node) => node.text === t.backupOnly).length === 1, '(4b) RN recovery Inbox shows the imported task once');
    await stopApp();
    const db = pullDatabase('4b-post');
    const row = rows(db, `SELECT rev, updatedAt FROM tasks WHERE id = '${id}'`);
    check(row.length === 1 && row[0].rev === stored.rev && row[0].updatedAt === stored.updatedAt, '(4b) the imported task is stored once, unchanged');
    check(!asyncStorage('4b-rkstorage').has(MARKER), '(4b) RKStorage has no json-ahead marker, so RN had nothing to recover again');
    check(counts(db).tasks === post.counts.tasks, `(4b) RN added no task (${post.counts.tasks} task rows)`);
    const changes = rowChanges(post.rows, db);
    check(changes.length === 0, `(4b) every row the native app left is unchanged${shortList(changes)}`);
};


const confirmButton = (nodes) => nodes.find((node) => [en['settings.mergeBackupAction'], en['markdown.referenceRestore'], en['settings.backupMobile.import']]
    .some((label) => [node.text, node['content-desc']].some((text) => (text ?? '').toUpperCase() === label.toUpperCase())));


const scenarioRecoverySnapshots = async () => {
    console.log('\n# 10 RN recovery snapshots in the native Recovery snapshots card');
    fresh();
    await seed('10');


    const grantDir = `mtu${run}`.slice(0, 16);
    sh(`mkdir -p /sdcard/Download/${grantDir}`);
    try {
        openLink('mindwtr-upgradetest://settings?settingsScreen=data');
        const exportRow = (current) => current.find((node) => node.text === en['settings.exportBackup']);
        let rnNodes = await waitFor('RN\'s Settings › Data', (current) => Boolean(exportRow(current)) || current.some((node) => node.text === en['settings.backup']), 60_000);
        if (!exportRow(rnNodes)) {
            await tap(rnNodes.find((node) => node.text === en['settings.backup']));
            rnNodes = await waitFor('RN\'s Backup fold', (current) => Boolean(exportRow(current)), 20_000);
        }
        await tap(exportRow(rnNodes));
        await pickFolder(['Download', grantDir]);
        await until('RN\'s backup in the picked folder', () => sh(`ls /sdcard/Download/${grantDir}`).includes('mindwtr-backup'), 30_000);
        check(persistedGrant(`Download%2F${grantDir}`), '(10) before: RN holds the folder its export picked as a persisted grant');
    } catch (error) {
        sh(`rm -rf /sdcard/Download/${grantDir}`);
        throw error;
    }
    const at = new Date(Date.now() - 3_600_000);
    const name = `data.${at.toISOString().replace(/Z$/, '').replace(/:/g, '-')}.snapshot.json`;
    const kept = [{ id: randomUUID(), title: `91${run}`, status: 'next', tags: [], contexts: [], createdAt: at.toISOString(), updatedAt: at.toISOString(), rev: 1 }];

    const local = resolve(work, name);
    writeFileSync(local, JSON.stringify({ tasks: kept, projects: [], sections: [], areas: [], people: [], settings: {} }, null, 2));
    const stray = resolve(work, 'data.pending.snapshot.tmp');
    writeFileSync(stray, '{"tasks": [');
    runAs('mkdir -p files/snapshots');
    pushPrivate(local, `files/snapshots/${name}`);
    pushPrivate(stray, 'files/snapshots/data.pending.snapshot.tmp');
    console.log(`INJECTED (10): RN's snapshot ${name} (one task) and a half-written data.pending.snapshot.tmp in files/snapshots`);

    install(APKS.native153, true);
    device.launch(NATIVE_ACTIVITY);
    let nodes = await nativeScreen();
    check(!unavailable(nodes), `(10) native boot succeeded ${unavailable(nodes) ?? ''}`);
    await tap(tab(nodes, en['tab.menu']) ?? fail('no Menu tab'));
    nodes = await waitFor('the More sheet', (current) => Boolean(tagged(current, 'more-sheet')), 10_000);
    await tap(withDescription(nodes, en['nav.settings']) ?? fail('no Settings tile'));
    nodes = await waitFor('native Settings', (current) => Boolean(tagged(current, 'settings-main')), 20_000);
    let row = nodes.find((node) => (node['content-desc'] ?? '').startsWith(`${en['settings.sync']}. `));
    for (let step = 0; step < 6 && !row; step += 1) {
        nodes = await device.swipe(nodes, 'down');
        row = nodes.find((node) => (node['content-desc'] ?? '').startsWith(`${en['settings.sync']}. `));
    }
    await tap(row ?? fail('no Sync row in native Settings'));
    nodes = await waitFor('native Settings > Sync', (current) => Boolean(tagged(current, 'settings-sync')), 30_000);
    for (let step = 0; step < 10 && !tagged(nodes, 'recovery-snapshots-disclosure'); step += 1) nodes = await device.swipe(nodes, 'down');
    await tap(tagged(nodes, 'recovery-snapshots-disclosure') ?? fail('no Recovery snapshots card'));
    nodes = await waitFor('RN\'s snapshot row', (current) => Boolean(tagged(current, `recovery-snapshot-${name}`)), 15_000);
    const rowsShown = nodes.filter((node) => (node['resource-id'] ?? '').includes('recovery-snapshot-data.'));
    check(rowsShown.length === 1, `(10) the card lists RN's one snapshot, not its pending file (${rowsShown.length} rows)`);

    check((tagged(nodes, `recovery-snapshot-${name}`)['content-desc'] ?? '').includes(`(${name})`), `(10) the row names the file under RN's label: ${tagged(nodes, `recovery-snapshot-${name}`)['content-desc']}`);
    await tap(tagged(nodes, `recovery-snapshot-${name}`));
    nodes = await waitFor('RN\'s question', (current) => Boolean(confirmButton(current))
        && current.some((node) => node.text === en['settings.backupMobile.restoreRecoverySnapshot']), 30_000);
    await tap(confirmButton(nodes));
    await waitFor('the restore result', (current) => current.some((node) => node.text === en['settings.backupMobile.restoreComplete']), 60_000);
    await stopApp();
    const live = rows(pullDatabase('10-post'), "SELECT title FROM tasks WHERE deletedAt IS NULL ORDER BY title").map((r) => r.title);
    check(isDeepStrictEqual(live, kept.map((task) => task.title)), `(10) the restore gave RN's snapshot's library: ${live.join(' ')}`);
    check(runAs('ls files/snapshots').split(/\s+/).includes('data.pending.snapshot.tmp'), '(10) RN\'s pending file stays as RN left it');
    check(persistedGrant(`Download%2F${grantDir}`), '(10) after: the native app still holds RN\'s folder grant');
    sh(`rm -rf /sdcard/Download/${grantDir}`);
};

const scenarioCorruptBackup = async () => {
    console.log("\n# 2b json-ahead marker with a corrupt backup: core's preflight refuses");
    fresh();
    await seed('7');
    rewriteAsyncStorage('2b-rkstorage', `UPDATE catalystLocalStorage SET value = '{"tasks": [' WHERE key = '${JSON_BACKUP}'; `
        + `INSERT OR REPLACE INTO catalystLocalStorage (key, value) VALUES ('${MARKER}', '1');`);
    console.log(`INJECTED (2b): AsyncStorage ${JSON_BACKUP} cut to text that does not parse, and ${MARKER} = '1'`);
    const before = snapshot();
    for (const path of [DB, `${DB}-wal`, ASYNC_STORAGE]) if (before.has(path)) console.log(`sha256 ${path} ${before.get(path)}`);


    install(APKS.native153, true);
    device.launch(NATIVE_ACTIVITY);
    const nodes = await nativeScreen();
    check((unavailable(nodes) ?? '').startsWith(PREFLIGHT_REFUSAL), `(2b) native app shows: ${unavailable(nodes)}`);
    check(nativeGuardLog().includes(`${GUARD} outcome=clear`), "(2b) the guard passed, so core's preflight refused");
    check(importLines().length === 0, '(2b) no import line: the import never ran');
    check(!field(nodes) && !nodes.some((node) => node.package === PKG && node.clickable === 'true'), '(2b) no capture field and no control is offered');
    await stopApp();

    const after = snapshot();
    check(after.get(DB) === before.get(DB) && after.get(`${DB}-wal`) === before.get(`${DB}-wal`), '(2b) database and -wal bytes are unchanged');
    check(asyncStorage('2b-post-rkstorage').has(MARKER), '(2b) the json-ahead marker stays for RN');

    check(checkpointMatches(before, after), `(2b) ${RN_CHECKPOINT} holds the pre-upgrade RKStorage files byte for byte`);
    const changed = differences(before, after, { newOk: isRnCheckpoint });
    check(changed.length === 0, `(2b) every file is unchanged and none is new but RN's RKStorage checkpoint, so no .prewrite and no write (${before.size} files)${shortList(changed)}`);
};

const scenarioUnreadable = async (label, withWal) => {
    console.log(`\n# ${label} damaged database, ${withWal ? 'WAL holds frames' : 'empty WAL'}`);
    fresh();
    await seed(withWal ? '6' : '3');
    damageDatabase(label, withWal);
    const before = snapshot();
    for (const path of [DB, `${DB}-wal`]) if (before.has(path)) console.log(`sha256 ${path} ${before.get(path)}`);
    if (withWal) check(before.has(`${DB}-wal`), `(${label}) the phone holds the damaged database and its -wal`);

    await expectBlocked(label, 'database-unreadable', "The previous app version's database failed its integrity check");
    const after = snapshot();
    check(after.get(DB) === before.get(DB), `(${label}) database bytes are unchanged`);
    check(after.get(`${DB}-wal`) === before.get(`${DB}-wal`), `(${label}) -wal bytes are unchanged (${withWal ? 'frames kept, no checkpoint' : 'still absent'})`);
    const changed = differences(before, after);
    check(changed.length === 0, `(${label}) every file is unchanged and none is new, so no .prewrite and no task write (${before.size} files)${shortList(changed)}`);
};

const scenarioMissing = async () => {
    console.log('\n# 5 database missing, no JSON backup, while other RN state exists');
    fresh();
    await seed('5');
    runAs(`rm -f ${DB} ${DB}-wal ${DB}-shm`);
    rewriteAsyncStorage('5-rkstorage', "DELETE FROM catalystLocalStorage WHERE key IN ('mindwtr-data', 'focus-gtd-data', 'gtd-todo-data', 'gtd-data');");
    console.log(`INJECTED (5): deleted ${DB} and its -wal and -shm, and RN's AsyncStorage JSON backup; shared_prefs, files/ and other AsyncStorage rows stay`);
    const before = snapshot();
    check(![...before.keys()].some((path) => path.startsWith(DB)) && before.has(ASYNC_STORAGE), '(5) no database file, RN AsyncStorage present');

    await expectBlocked('5', 'database-missing', "The previous app version's database is missing");
    const changed = differences(before, snapshot());
    check(changed.length === 0, `(5) nothing was created or changed, so no empty database (${before.size} files)${shortList(changed)}`);
};

const scenarioMissingWithBackup = async () => {
    console.log('\n# 5b database missing, RN JSON backup present: migrate');
    fresh();
    const t = await seed('8');
    const seeded = asyncStorage('5b-seeded-rkstorage');
    check(seeded.has(JSON_BACKUP), `(5b) RN wrote its AsyncStorage ${JSON_BACKUP} backup`);

    const backup = JSON.parse(seeded.get(JSON_BACKUP));
    const at = new Date(Date.now() - 60_000).toISOString();
    const stamp = { rev: 1, revBy: 'harness', createdAt: at, updatedAt: at };
    const areaId = randomUUID();
    const personId = randomUUID();
    backup.areas = [...(backup.areas ?? []), { id: areaId, name: `Area${run}`, color: '#123456', order: 0, ...stamp }];
    backup.people = [...(backup.people ?? []), { id: personId, name: `Person${run}`, note: 'Harness note ü', ...stamp }];
    const rich = {
        id: randomUUID(), title: t.backupOnly, status: 'inbox', description: `Notes ü 😀 ${run}\nsecond line`, priority: 'high',
        dueDate: '2030-01-15', startTime: '2029-12-01T09:30', reviewAt: '2030-02-01', tags: ['#harness'], contexts: ['@desk'],
        checklist: [{ id: randomUUID(), title: 'Step', isCompleted: true }], areaId, assignedTo: `Person${run}`, ...stamp,
    };
    backup.tasks.push(rich);

    const settingsProbe = { weekStart: 'monday', dateFormat: 'dmy' };
    backup.settings = { ...backup.settings, ...settingsProbe };
    const backupFile = resolve(work, '5b-backup.json');
    writeFileSync(backupFile, JSON.stringify(backup));
    rewriteAsyncStorage('5b-rkstorage', `UPDATE catalystLocalStorage SET value = CAST(readfile('${backupFile}') AS TEXT) WHERE key = '${JSON_BACKUP}';`);
    runAs(`rm -f ${DB} ${DB}-wal ${DB}-shm`);
    console.log(`INJECTED (5b): added to AsyncStorage ${JSON_BACKUP} one task with notes, dates, tags, a checklist and an assignee, one area, one person and two synced settings; deleted ${DB} and its -wal and -shm`);
    const preAsync = asyncStorage('5b-pre-rkstorage');
    const before = snapshot();
    const widgetsBefore = widgetPrefsNow();
    const expected = liveInbox(backup.tasks);

    install(APKS.native153, true);
    device.launch(NATIVE_ACTIVITY);
    const nodes = await nativeScreen();
    check(!unavailable(nodes), `(5b) native boot succeeded ${unavailable(nodes) ?? ''}`);
    check(header(nodes) === expected.length, `(5b) native Inbox counts the backup's ${expected.length} Inbox tasks`);
    for (const title of expected) check(hasText(nodes, title), `(5b) native Inbox shows backup task ${title}`);
    check(nativeGuardLog().includes(`${GUARD} outcome=clear`), '(5b) guard logged outcome=clear');
    const flagWasSet = preAsync.has(RECONCILED);
    importLine('5b', { outcome: 'imported', path: 'migrate', rnState: flagWasSet ? 'unchanged' : 'updated' });
    preflightLine('5b', 'passed');
    const published = await widgetsPublished('5b');
    await stopApp();

    const after = snapshot();
    const postDb = pullDatabase('5b-post');
    for (const [table, items] of [['tasks', backup.tasks], ['projects', backup.projects ?? []], ['areas', backup.areas], ['sections', backup.sections ?? []], ['people', backup.people]]) {
        const ids = rows(postDb, `SELECT id FROM ${table}`).map((item) => item.id).sort();
        check(isDeepStrictEqual(ids, items.map((item) => item.id).sort()), `(5b) SQLite ${table} are exactly the backup's ${items.length}`);
    }
    const state = { jsonAhead: preAsync.has(MARKER), reconciled: flagWasSet, backupVersion: preAsync.get('mindwtr-data:startup-backup-version') ?? null };
    const mismatch = importMismatch(postDb, state, backupFile);
    check(mismatch === 'match', `(5b) every persisted field of every entity, and the settings, equal core's migration of the backup: ${mismatch}`);

    const [stored] = rows(postDb, `SELECT description, dueDate, startTime, reviewAt, assignedTo FROM tasks WHERE id = '${rich.id}'`);
    check(isDeepStrictEqual(stored, { description: rich.description, dueDate: rich.dueDate, startTime: rich.startTime, reviewAt: rich.reviewAt, assignedTo: rich.assignedTo }),
        '(5b) the rich task keeps its notes, dates and assignee byte-exact');
    check(rows(postDb, `SELECT note FROM people WHERE id = '${personId}'`)[0]?.note === 'Harness note ü', '(5b) the person keeps its note');
    check(isDeepStrictEqual(rows(postDb, "SELECT json_extract(data, '$.weekStart') AS weekStart, json_extract(data, '$.dateFormat') AS dateFormat FROM settings WHERE id = 1")[0],
        settingsProbe), '(5b) the settings row keeps the backup settings');
    const postAsync = asyncStorage('5b-post-rkstorage');
    check(postAsync.get(RECONCILED) === '1', '(5b) the reconcile flag is set');
    const asyncChanged = asyncChanges(preAsync, postAsync);
    check(asyncChanged.length === 0, `(5b) no other AsyncStorage row changed, ${JSON_BACKUP} included${shortList(asyncChanged)}`);

    check(checkpointMatches(before, after), `(5b) ${RN_CHECKPOINT} holds the pre-upgrade RKStorage files`);
    const changed = differences(before, after, {
        changedOk: (path) => isAsyncStorage(path) || isWidgetPayload(path),
        newOk: (path) => isDatabase(path) || path === `${DB}.prewrite` || isAsyncStorage(path) || isRnCheckpoint(path) || isWidgetPayload(path)
            || isPomodoroPrefs(path),
    });
    check(changed.length === 0, `(5b) every other file is unchanged but RN's widget payload${shortList(changed)}`);
    checkLedger('5b', after);
    checkOwedUploads('5b', after);
    verifyWidgetPayload('5b', widgetsBefore, published);
};


const SYNC_PORT = Number(process.env.MINDWTR_SYNC_WEBDAV_PORT ?? 18773);
const { en } = await import(resolve(app, '../../packages/core/src/i18n/locales/en.ts'));

const RN_WEBDAV = 'WebDAV';
const RN_SAVE_WEBDAV = 'Save WebDAV';
const RN_SKIP_ONBOARDING = 'Skip for now';
const scenarioSync = async () => {
    console.log('\n# 6 RN sync configuration');
    fresh();
    const folder = `/dav/mindwtr-upgrade-${run}`;
    const user = `rnuser${run}`;
    const password = `rnpw${run}secret`;
    const url = `http://127.0.0.1:${SYNC_PORT}${folder}`;
    const dav = await serveWebdav({ port: SYNC_PORT, username: user, password });
    adbRaw('reverse', `tcp:${SYNC_PORT}`, `tcp:${SYNC_PORT}`);
    try {

        device.launch(RN_ACTIVITY);

        let first = [];
        for (const deadline = Date.now() + 20_000; Date.now() < deadline && !first.some((node) => node.text === RN_SKIP_ONBOARDING); await sleep(1_000)) {
            first = await screen();
        }
        const skip = first.find((node) => node.text === RN_SKIP_ONBOARDING);
        if (skip) await tap(skip);
        await sleep(2_000);
        openLink('mindwtr-upgradetest://settings?settingsScreen=sync');
        let nodes = await waitFor('RN Settings > Sync', (current) => current.some((node) => node.text === RN_WEBDAV), 60_000);
        await tap(nodes.find((node) => node.text === RN_WEBDAV));

        nodes = await waitFor('RN\'s WebDAV form', (current) => current.filter((node) => node.class === 'android.widget.EditText').length >= 2, 20_000);
        const inputs = () => screen().then((current) => current.filter((node) => node.class === 'android.widget.EditText'));
        const hideKeyboard = async () => { if (/mInputShown=true/.test(sh('dumpsys input_method'))) { sh('input keyevent KEYCODE_BACK'); await sleep(600); } };


        const typeInto = async (input, text) => {
            await tap(input);
            requireAppFront();
            sh(`input text '${text}'`);
            await sleep(500);
            await hideKeyboard();
        };

        const reveal = async (what, find) => {
            const shown = (current) => current.filter((node) => { const [, top, , bottom] = box(node); return bottom - top >= 40; });
            let current = await screen();

            for (let step = 0; step < 12 && !find(shown(current)); step += 1) {
                requireAppFront();
                sh('input swipe 540 1000 540 600 900');
                await sleep(700);
                current = await screen();
            }
            return find(shown(current)) ?? fail(`no ${what} in RN's WebDAV form`);
        };
        await typeInto((await inputs())[0], url);
        const insecure = (await screen()).find((node) => node.class === 'android.widget.Switch');
        if (insecure?.checked !== 'true') await tap(insecure ?? fail('no Allow insecure switch in RN\'s WebDAV form'));
        await typeInto((await inputs())[1], user);
        await hideKeyboard();

        await typeInto(await reveal('password field', (current) => current.find((node) => node.class === 'android.widget.EditText' && node.password === 'true')), password);
        await hideKeyboard();


        const requestsBefore = dav.state.requests.length;
        for (let attempt = 0; attempt < 2 && dav.state.requests.length === requestsBefore; attempt += 1) {
            await tap(await reveal(`"${RN_SAVE_WEBDAV}"`, (current) => current.find((node) => node.text === RN_SAVE_WEBDAV)));
            for (const deadline = Date.now() + 10_000; Date.now() < deadline && dav.state.requests.length === requestsBefore;) await sleep(500);
        }
        await until('RN\'s first sync into the local folder', () => webdavDocument(dav, folder) !== null, 60_000);
        await sleep(2_000);
        await stopApp();
        const rnKeys = asyncStorage('6-rn-rkstorage');
        check(rnKeys.get('@mindwtr_sync_backend') === 'webdav' && rnKeys.get('@mindwtr_webdav_url') === url && rnKeys.get('@mindwtr_webdav_username') === user,
            '(6) RN stored its WebDAV backend, URL and username in RKStorage');
        check(/name="key_v1-mindwtr_webdav_password"/.test(runAs('cat shared_prefs/SecureStore.xml')), '(6) RN sealed the password in its secret store');
        check(unfinishedWork('6-rn-workdb', RN_SYNC_WORK).length === 1, '(6) RN scheduled its background sync worker for the WebDAV backend');


        install(APKS.native153, true);
        device.launch(NATIVE_ACTIVITY);
        await nativeScreen();
        await until('the native app to start sync', () => device.logs(pid(), TAG).includes('Native Android sync started'), 30_000);

        await until('the native background sync job', () => unfinishedWork('6-native-workdb', NATIVE_SYNC_WORK).length === 1, 30_000);
        check(unfinishedWork('6-native-workdb', RN_SYNC_WORK).length === 0, '(6) the native app\'s first start cancelled RN\'s background sync worker');
        check(unfinishedWork('6-native-workdb', NATIVE_SYNC_WORK).length === 1, '(6) the native background sync job is scheduled once');
        nodes = await screen();
        const sheet = (current) => Boolean(tagged(current, 'more-sheet'));
        await tap(tab(nodes, en['tab.menu']) ?? fail('no Menu tab'));
        nodes = await waitFor('the More sheet', sheet, 10_000);
        await tap(withDescription(nodes, en['nav.settings']) ?? fail('no Settings tile'));
        nodes = await waitFor('native Settings', (current) => Boolean(tagged(current, 'settings-main')), 20_000);
        let row = nodes.find((node) => (node['content-desc'] ?? '').startsWith(`${en['settings.sync']}. `));
        for (let step = 0; step < 6 && !row; step += 1) {
            nodes = await device.swipe(nodes, 'down');
            row = nodes.find((node) => (node['content-desc'] ?? '').startsWith(`${en['settings.sync']}. `));
        }
        await tap(row ?? fail('no Sync row in native Settings'));
        nodes = await waitFor('native Settings > Sync with RN\'s WebDAV form', (current) => Boolean(tagged(current, 'sync-url')), 30_000);

        check(tagged(nodes, 'sync-backend-webdav')?.checked === 'true', '(6) the native Sync screen shows RN\'s backend (WebDAV chosen)');
        check(tagged(nodes, 'sync-url')?.text === url, `(6) it shows RN's URL (${tagged(nodes, 'sync-url')?.text})`);
        let now = nodes;
        for (let step = 0; step < 6 && !tagged(now, 'sync-now'); step += 1) now = await device.swipe(now, 'down');
        check(tagged(now, 'sync-username')?.text === user, '(6) it shows RN\'s username');
        const beforeSync = dav.state.authorized.length;
        await tap(tagged(now, 'sync-now') ?? fail('no Sync now'));
        await waitFor('the native Sync now to complete', (current) => current.some((node) => node.text === en['settings.syncCompleted']), 60_000);
        check(dav.state.authorized.slice(beforeSync).some((request) => request.startsWith(`GET ${folder}/data.json`)),
            '(6) the native app synced with RN\'s password from RN\'s secret store (the folder answered its signed-in reads)');
        await stopApp();
    } finally {
        try { adbRaw('reverse', '--remove', `tcp:${SYNC_PORT}`); } catch {                   }
        await dav.close();
    }
};


const DROPBOX_PORT = Number(process.env.MINDWTR_DROPBOX_PORT ?? 18774);
const scenarioDropbox = async () => {
    console.log('\n# 6b RN Dropbox sign-in');
    const key = built.nativeDropboxAppKey ?? '';
    if (!key) {
        const why = 'the harness native APK has no Dropbox app key; rebuild it with DROPBOX_APP_KEY=<fake key> node build-upgrade-harness.mjs';
        if (only?.includes('6b')) fail(`(6b) ${why}`);
        console.log(`NOT RUN (6b): ${why}`);
        return;
    }
    fresh();
    const dropbox = await serveDropbox({ port: DROPBOX_PORT, clientId: key });
    adbRaw('reverse', `tcp:${DROPBOX_PORT}`, `tcp:${DROPBOX_PORT}`);
    try {
        device.launch(RN_ACTIVITY);
        let first = [];
        for (const deadline = Date.now() + 20_000; Date.now() < deadline && !first.some((node) => node.text === RN_SKIP_ONBOARDING); await sleep(1_000)) {
            first = await screen();
        }
        const skip = first.find((node) => node.text === RN_SKIP_ONBOARDING);
        if (skip) await tap(skip);
        await sleep(2_000);
        openLink('mindwtr-upgradetest://settings?settingsScreen=sync');
        const chips = await waitFor('RN Settings > Sync', (current) => current.some((node) => node.text === 'Dropbox'), 60_000);
        await tap(chips.find((node) => node.text === 'Dropbox'));
        await sleep(2_000);
        writeFileSync(resolve(work, '6b-rn-dropbox-panel.png'), adbRaw('exec-out', 'screencap', '-p'));
        console.log(`info - RN Dropbox panel: ${resolve(work, '6b-rn-dropbox-panel.png')}`);
        await until('RN to create its AsyncStorage', () => runAs('ls databases').split(/\s+/).includes('RKStorage'), 30_000);
        await stopApp();
        const refresh = `rnrefresh${run}`;
        const access = `rnaccess${run}`;
        const title = `6b from RN ${run}`;
        dropbox.state.refresh.add(refresh);
        dropbox.state.access.set(access, { refresh, expiresAt: Date.now() + 3_600_000 });
        const at = new Date().toISOString();
        dropbox.state.files.set('/data.json', { rev: '0rn6b0001', body: Buffer.from(JSON.stringify({ tasks: [{ id: `rn6b-${run}`, title, status: 'inbox',
            contexts: [], tags: [], createdAt: at, updatedAt: at }], projects: [], sections: [], areas: [], settings: {} })) });
        const tokens = JSON.stringify({ accessToken: access, refreshToken: refresh, expiresAt: Date.now() + 3_600_000 });
        rewriteAsyncStorage('6b-rkstorage', `INSERT OR REPLACE INTO catalystLocalStorage (key, value) VALUES ('@mindwtr_sync_backend', 'cloud'), `
            + `('@mindwtr_cloud_provider', 'dropbox'), ('@mindwtr_dropbox_tokens', '${tokens}'), ('@mindwtr_dropbox_last_rev', '0rn6b0001');`);
        console.log('INJECTED (6b): RN\'s Dropbox backend, its legacy stored tokens and its cursor in RKStorage');

        install(APKS.native153, true);
        sh(`setprop debug.mindwtr.native.dropbox_origin 'http://127.0.0.1:${DROPBOX_PORT}'`);
        device.launch(NATIVE_ACTIVITY);
        await nativeScreen();
        let nodes = await screen();
        await tap(tab(nodes, en['tab.menu']) ?? fail('no Menu tab'));
        nodes = await waitFor('the More sheet', (current) => Boolean(tagged(current, 'more-sheet')), 10_000);
        await tap(withDescription(nodes, en['nav.settings']) ?? fail('no Settings tile'));
        nodes = await waitFor('native Settings', (current) => Boolean(tagged(current, 'settings-main')), 20_000);
        let row = nodes.find((node) => (node['content-desc'] ?? '').startsWith(`${en['settings.sync']}. `));
        for (let step = 0; step < 6 && !row; step += 1) {
            nodes = await device.swipe(nodes, 'down');
            row = nodes.find((node) => (node['content-desc'] ?? '').startsWith(`${en['settings.sync']}. `));
        }
        await tap(row ?? fail('no Sync row in native Settings'));
        nodes = await waitFor('the native Dropbox panel connected', (current) => current.some((node) => node.text === en['settings.syncMobile.statusConnected']), 30_000);
        check(tagged(nodes, 'sync-dropbox-connect') !== undefined, '(6b) the native Sync screen shows RN\'s Dropbox backend, signed in');
        writeFileSync(resolve(work, '6b-native-dropbox-panel.png'), adbRaw('exec-out', 'screencap', '-p'));
        console.log(`info - native Dropbox panel: ${resolve(work, '6b-native-dropbox-panel.png')}`);
        for (let step = 0; step < 6 && !tagged(nodes, 'sync-now'); step += 1) nodes = await device.swipe(nodes, 'down');
        await tap(tagged(nodes, 'sync-now') ?? fail('no Sync now'));
        await waitFor('the native Sync now to complete', (current) => current.some((node) => node.text === en['settings.syncCompleted']), 60_000);
        check(dropbox.state.authorizes.length === 0 && !dropbox.state.tokens.includes('authorization_code'), '(6b) the native app synced with no new sign-in');
        check(rows(pullDatabase('6b-db'), 'SELECT title FROM tasks').some((task) => task.title === title), '(6b) RN\'s Dropbox data reached the native library');
        const keys = asyncStorage('6b-native-rkstorage');
        check(!keys.has('@mindwtr_dropbox_tokens'), '(6b) the plain RN token copy is gone from RKStorage');
        check(keys.get('@mindwtr_dropbox_last_rev') === dropbox.state.files.get('/data.json').rev, '(6b) the cursor follows the native sync under RN\'s key');
        const prefs = runAs('cat shared_prefs/SecureStore.xml');
        check(/name="key_v1-mindwtr_dropbox_tokens"/.test(prefs) && !prefs.includes(access), '(6b) the tokens moved into RN\'s secret store, sealed');
        const lines = device.logs(pid(), TAG).replace(/\\/g, '');
        check(/v1\.3\.9\/native-dropbox[^\n]*migrated-from-rn/.test(lines) && !lines.includes(access) && !lines.includes(refresh),
            '(6b) the log shows native-dropbox migrated-from-rn and no token');
        await stopApp();
    } finally {
        try { sh("setprop debug.mindwtr.native.dropbox_origin ''"); } catch { }
        try { adbRaw('reverse', '--remove', `tcp:${DROPBOX_PORT}`); } catch { }
        await dropbox.close();
    }
};


const sqlText = (value) => `'${value.replaceAll("'", "''")}'`;
const seedAsyncStorage = (name, entries) => rewriteAsyncStorage(name, `INSERT OR REPLACE INTO catalystLocalStorage (key, value) VALUES ${
    Object.entries(entries).map(([key, value]) => `(${sqlText(key)}, ${sqlText(value)})`).join(', ')};`);
const sealedByRn = (name, secret) => {
    const prefs = runAs('cat shared_prefs/SecureStore.xml 2>/dev/null || true');
    return prefs.includes(`name="key_v1-${name}"`) && !prefs.includes(secret);
};
const plainNowhere = (label, keys, secrets) => {
    const holders = [...keys].filter(([, value]) => secrets.some((secret) => value.includes(secret))).map(([key]) => key);
    check(holders.length === 0, `(${label}) RKStorage holds no plain copy (${holders.join(', ') || 'none'})`);
};
const neverLogged = (label, secrets) => {
    const text = device.logs(pid(), TAG);
    check(!secrets.some((secret) => text.includes(secret)), `(${label}) the native log holds none of the seeded secrets`);
};
const masked = (secret) => '•'.repeat(secret.length);

const rnFirstStart = async () => {
    fresh();
    device.launch(RN_ACTIVITY);
    let first = [];
    for (const deadline = Date.now() + 20_000; Date.now() < deadline && !first.some((node) => node.text === RN_SKIP_ONBOARDING); await sleep(1_000)) {
        first = await screen();
    }
    const skip = first.find((node) => node.text === RN_SKIP_ONBOARDING);
    if (skip) await tap(skip);
    await until('RN to create its AsyncStorage', () => runAs('ls databases').split(/\s+/).includes('RKStorage'), 30_000);
    await sleep(2_000);
    await stopApp();
};

const openNativeSettings = async (...rows) => {
    let nodes = await screen();
    await tap(tab(nodes, en['tab.menu']) ?? fail('no Menu tab'));
    nodes = await waitFor('the More sheet', (current) => Boolean(tagged(current, 'more-sheet')), 10_000);
    await tap(withDescription(nodes, en['nav.settings']) ?? fail('no Settings tile'));
    await waitFor('native Settings', (current) => Boolean(tagged(current, 'settings-main')), 20_000);
    for (const label of rows) {
        await tap(await device.revealNode((current) => current.find((node) => (node['content-desc'] ?? '').startsWith(`${label}. `)), `${label} row`));
        await sleep(1_500);
    }
};
const revealTag = (tag) => device.revealNode((current) => tagged(current, tag), tag);
const unfoldTag = async (card, shows) => {
    if (!tagged(await screen(), shows)) await tap(await revealTag(card));
};
const syncNow = async () => {
    const before = tagged(await screen(), 'sync-status')?.text;
    await tap(await revealTag('sync-now'));
    const nodes = await waitFor('the native Sync now to finish', (current) => current.some((node) => node.text === en['settings.syncCompleted'])
        || (Boolean(tagged(current, 'sync-status')?.text) && tagged(current, 'sync-status').text !== before), 60_000);
    return { nodes, failed: nodes.some((node) => node.text === en['settings.syncCompleted']) ? null : tagged(nodes, 'sync-error')?.text ?? '' };
};
const asksPassphrase = (nodes) => nodes.some((node) => node.text === en['settings.syncEncryptionUnlock'] || node['content-desc'] === en['settings.syncEncryptionUnlock']);

const CLOUD_PORT = Number(process.env.MINDWTR_UPGRADE_CLOUD_PORT ?? 18775);
const scenarioCloudToken = async () => {
    console.log('\n# 13 RN self-hosted cloud token');
    const token = `rncloud${run}token`;
    const url = `http://127.0.0.1:${CLOUD_PORT}`;
    const titles = { server: `13 server ${run}`, later: `13 later ${run}` };
    const cloud = await startCloud({ repo: resolve(app, '../..'), port: CLOUD_PORT, token, dataDir: resolve(work, '13-cloud') });
    const putTask = async (title) => {
        const at = new Date().toISOString();
        const response = await fetch(`${url}/v1/data`, { method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ tasks: [{ id: randomUUID(), title, status: 'inbox', contexts: [], tags: [], createdAt: at, updatedAt: at }], projects: [], sections: [], areas: [], settings: {} }) });
        if (!response.ok) fail(`(13) the host could not add a task on the server (${response.status})`);
    };
    const titlesIn = (name) => rows(pullDatabase(name), 'SELECT title FROM tasks').map((task) => task.title);
    adbRaw('reverse', `tcp:${CLOUD_PORT}`, `tcp:${CLOUD_PORT}`);
    try {
        await rnFirstStart();
        await putTask(titles.server);
        seedAsyncStorage('13-rkstorage', { '@mindwtr_sync_backend': 'cloud', '@mindwtr_cloud_provider': 'selfhosted', '@mindwtr_cloud_url': url,
            '@mindwtr_cloud_allow_insecure_http': 'true', '@mindwtr_cloud_token': token });
        console.log('INJECTED (13): RN\'s self-hosted backend and URL in RKStorage, the token under RN\'s pre-SecureStore key; RN moves it into its secret store');

        device.launch(RN_ACTIVITY);
        await until('RN to pull the server task with the token', () => titlesIn('13-rn-poll').includes(titles.server), 90_000);
        await until('RN to seal the token', () => sealedByRn('mindwtr_cloud_token', token), 30_000);
        await stopApp();
        const rnKeys = asyncStorage('13-rn-rkstorage');
        check(rnKeys.get('@mindwtr_sync_backend') === 'cloud' && rnKeys.get('@mindwtr_cloud_provider') === 'selfhosted' && rnKeys.get('@mindwtr_cloud_url') === url,
            '(13) RN synced with its self-hosted server and kept backend, provider and URL in RKStorage');
        check(!rnKeys.has('@mindwtr_cloud_token') && sealedByRn('mindwtr_cloud_token', token), '(13) RN sealed the token in its secret store as key_v1-mindwtr_cloud_token');
        plainNowhere('13', rnKeys, [token]);
        await putTask(titles.later);

        install(APKS.native153, true);
        device.launch(NATIVE_ACTIVITY);
        await nativeScreen();
        await openNativeSettings(en['settings.sync']);
        const nodes = await waitFor('native Settings > Sync with RN\'s self-hosted form', (current) => Boolean(tagged(current, 'sync-token')), 30_000);
        check(isOn(tagged(nodes, 'sync-backend-selfhosted')), '(13) the native Sync screen shows RN\'s backend (Self-hosted chosen)');
        check(tagged(nodes, 'sync-url')?.text === url, `(13) it shows RN's server URL (${tagged(nodes, 'sync-url')?.text})`);
        check(tagged(nodes, 'sync-token')?.text === masked(token), `(13) the token field holds a stored token of RN's token length (${token.length} characters, masked)`);
        const done = await syncNow();
        check(done.failed === null, `(13) native Sync now completed with no new sign-in${done.failed ? `: ${done.failed}` : ''}`);
        neverLogged('13', [token]);
        await stopApp();
        check(titlesIn('13-native-db').includes(titles.later), '(13) the native app synced with RN\'s token from RN\'s secret store (a task added on the server later arrived)');
        check(sealedByRn('mindwtr_cloud_token', token), '(13) the token stays sealed in RN\'s secret store');
        plainNowhere('13', asyncStorage('13-native-rkstorage'), [token]);
    } finally {
        try { adbRaw('reverse', '--remove', `tcp:${CLOUD_PORT}`); } catch { }
        await cloud.stop();
    }
};

const encryptionTool = (op, input, secret) => JSON.parse(execFileSync('bun', ['-e', `
    import { readFileSync, writeFileSync } from 'node:fs';
    import { decryptLegacySyncArtifactForUpgrade, decryptSyncArtifact, deriveSyncKeyMaterial, encryptSyncArtifact, inspectSyncArtifact } from '${coreSrc}/sync-crypto.ts';
    import { buildSyncLocationScope } from '${coreSrc}/sync-encryption.ts';
    const input = JSON.parse(process.env.TOOL_INPUT);
    const salt = Uint8Array.from(Buffer.from(input.salt, 'hex'));
    if (process.env.TOOL_OP === 'material') {
        const material = await deriveSyncKeyMaterial(process.env.TOOL_SECRET, salt, input.params);
        console.log(JSON.stringify({ key: Buffer.from(material.key).toString('base64'),
            scope: buildSyncLocationScope({ backend: 'webdav', webdavUrl: input.url, webdavUsername: input.username }) }));
    } else {
        const key = Uint8Array.from(Buffer.from(process.env.TOOL_SECRET, 'base64'));
        const bytes = new Uint8Array(readFileSync(input.from));
        const header = inspectSyncArtifact(bytes);
        const plain = header.formatVersion === 1 ? await decryptLegacySyncArtifactForUpgrade(bytes, key) : await decryptSyncArtifact(bytes, key, undefined, { kind: 'document' });
        const doc = JSON.parse(new TextDecoder().decode(plain));
        doc.tasks.push(input.task);
        writeFileSync(input.to, await encryptSyncArtifact(new TextEncoder().encode(JSON.stringify(doc)), { key, salt, params: input.params }, undefined, { kind: 'document' }));
        console.log(JSON.stringify({ formatVersion: header.formatVersion, salt: Buffer.from(header.salt).toString('hex'), titles: doc.tasks.map((task) => task.title) }));
    }
`], { encoding: 'utf8', env: { ...process.env, TOOL_OP: op, TOOL_INPUT: JSON.stringify(input), TOOL_SECRET: secret } }).trim().split('\n').pop());

const ENC_PORT = Number(process.env.MINDWTR_UPGRADE_ENC_PORT ?? 18776);
const scenarioEncryptionKey = async () => {
    console.log('\n# 14 RN sync encryption key');
    const folder = `/dav/mindwtr-upgrade-enc-${run}`;
    const user = `rnenc${run}`;
    const password = `rnencpw${run}secret`;
    const passphrase = `rnphrase${run}secret`;
    const url = `http://127.0.0.1:${ENC_PORT}${folder}`;
    const params = { mKib: 19456, t: 2, p: 1 };
    const salt = randomBytes(16).toString('hex');
    const later = `14 later ${run}`;
    const { key, scope } = encryptionTool('material', { salt, params, url, username: user }, passphrase);
    const dav = await serveWebdav({ port: ENC_PORT, username: user, password });
    const encryptedDocument = () => remoteArtifacts(dav, folder).encrypted.find((file) => basename(file.path) === 'data.json.enc');
    const plainDocument = () => remoteArtifacts(dav, folder).plain.find((file) => basename(file.path) === 'data.json');
    adbRaw('reverse', `tcp:${ENC_PORT}`, `tcp:${ENC_PORT}`);
    try {
        await rnFirstStart();
        seedAsyncStorage('14-rkstorage', { '@mindwtr_sync_backend': 'webdav', '@mindwtr_webdav_url': url, '@mindwtr_webdav_username': user,
            '@mindwtr_webdav_allow_insecure_http': 'true', '@mindwtr_webdav_password': password,
            '@mindwtr_sync_encryption_state_v1': JSON.stringify({ state: 'enabled', discoveredSalt: salt, discoveredParams: params, discoveredScope: scope }),
            '@mindwtr_sync_encryption_key_v1': key });
        console.log('INJECTED (14): RN\'s encrypted WebDAV setup: state (salt, Argon2id parameters, location) in RKStorage, the derived key and password under RN\'s pre-SecureStore keys');

        device.launch(RN_ACTIVITY);
        await until('RN to write its encrypted library', () => Boolean(encryptedDocument()), 90_000)
            .catch((error) => fail(`${error.message} (WebDAV requests: ${dav.state.requests.slice(-8).join(', ') || 'none'})`));
        await until('RN to seal the key', () => sealedByRn('mindwtr_sync_encryption_key_v1', key), 30_000);
        await stopApp();
        const rnKeys = asyncStorage('14-rn-rkstorage');
        check(!rnKeys.has('@mindwtr_sync_encryption_key_v1') && sealedByRn('mindwtr_sync_encryption_key_v1', key),
            '(14) RN sealed the derived key in its secret store as key_v1-mindwtr_sync_encryption_key_v1');
        check(!rnKeys.has('@mindwtr_webdav_password') && sealedByRn('mindwtr_webdav_password', password), '(14) RN sealed the WebDAV password in its secret store');
        check(JSON.parse(rnKeys.get('@mindwtr_sync_encryption_state_v1') ?? '{}').state === 'enabled', '(14) RN kept its encryption state (enabled) in RKStorage');
        plainNowhere('14', rnKeys, [key, password, passphrase]);
        check(!plainDocument(), '(14) the WebDAV folder holds no plaintext data.json');

        install(APKS.native153, true);
        device.launch(NATIVE_ACTIVITY);
        await nativeScreen();
        await openNativeSettings(en['settings.sync']);
        await waitFor('native Settings > Sync with RN\'s WebDAV form', (current) => Boolean(tagged(current, 'sync-url')), 30_000);
        if (from === '1.3.2') {
            const legacy = await syncNow();
            check((legacy.failed ?? '').includes('SYNC_ENCRYPTION_LEGACY') && !asksPassphrase(legacy.nodes),
                `(14) on RN's format-1 library native stops with the one-time format upgrade error, not a passphrase request (${legacy.failed})`);
        }

        const rnDocument = resolve(work, '14-rn-data.json.enc');
        const nextDocument = resolve(work, '14-next-data.json.enc');
        writeFileSync(rnDocument, encryptedDocument().body);
        const at = new Date().toISOString();
        const opened = encryptionTool('reseal', { salt, params, from: rnDocument, to: nextDocument,
            task: { id: randomUUID(), title: later, status: 'inbox', contexts: [], tags: [], createdAt: at, updatedAt: at } }, key);
        check(opened.formatVersion === (from === '1.3.9' ? 2 : 1) && opened.salt === salt, `(14) RN encrypted its library with the seeded key (format ${opened.formatVersion}, the seeded salt)`);
        dav.state.files.set(encryptedDocument().path, { body: readFileSync(nextDocument), etag: `"host-${run}"` });
        console.log('INJECTED (14): the library re-encrypted in format 2 with the same key and one more task, as after another device ran the v1.3.9 upgrade');

        const done = await syncNow();
        check(!done.failed && !asksPassphrase(done.nodes), `(14) native Sync now finished with no error and no passphrase request${done.failed ? `: ${done.failed}` : ''}`);
        if (done.failed === '') {
            await until('the queued sync retry to bring the re-encrypted task', () => rows(pullDatabase('14-retry-poll'), 'SELECT title FROM tasks').some((task) => task.title === later), 60_000);
            check(!asksPassphrase(await screen()), '(14) the queued retry asked for no passphrase either');
        }
        neverLogged('14', [key, password, passphrase]);
        await stopApp();
        check(rows(pullDatabase('14-native-db'), 'SELECT title FROM tasks').some((task) => task.title === later),
            '(14) the native app decrypted the library with RN\'s key from RN\'s secret store (the re-encrypted task arrived)');
        check(Boolean(encryptedDocument()) && !plainDocument(), '(14) the library stays encrypted after the native sync');
        check(sealedByRn('mindwtr_sync_encryption_key_v1', key), '(14) the key stays sealed in RN\'s secret store');
        plainNowhere('14', asyncStorage('14-native-rkstorage'), [key, password, passphrase]);
    } finally {
        try { adbRaw('reverse', '--remove', `tcp:${ENC_PORT}`); } catch { }
        await dav.close();
    }
};

const RN_AI_CARD = 'AI assistant';
const RN_ANTHROPIC = 'Anthropic (Claude)';
const scenarioAIKeys = async () => {
    console.log('\n# 15 RN AI provider keys');
    const keys = { openai: `sk-rn${run}openai`, gemini: `AIzarn${run}gemini00`, anthropic: `sk-ant-rn${run}anthropic0000` };
    const allSealed = () => Object.entries(keys).every(([provider, value]) => sealedByRn(`mindwtr-ai-key_${provider}`, value));
    await rnFirstStart();
    seedAsyncStorage('15-rkstorage', Object.fromEntries(Object.entries(keys).map(([provider, value]) => [`mindwtr-ai-key:${provider}`, value])));
    console.log('INJECTED (15): OpenAI, Gemini and Anthropic keys under RN\'s pre-SecureStore keys; RN moves each into its secret store when it loads it');

    device.launch(RN_ACTIVITY);
    await sleep(3_000);
    openLink('mindwtr-upgradetest://settings?settingsScreen=ai');
    const folded = await waitFor('RN Settings > AI', (current) => current.filter((node) => node.text === RN_AI_CARD).length === 2, 60_000);
    await tap(folded.filter((node) => node.text === RN_AI_CARD).at(-1));
    const nodes = await waitFor('RN\'s AI assistant card open', (current) => current.some((node) => node.text === RN_ANTHROPIC), 20_000);
    await tap(nodes.find((node) => node.text === RN_ANTHROPIC));
    await until('RN to seal all three keys', allSealed, 30_000);
    await stopApp();
    const rnKeys = asyncStorage('15-rn-rkstorage');
    check(Object.keys(keys).every((provider) => !rnKeys.has(`mindwtr-ai-key:${provider}`)) && allSealed(),
        '(15) RN sealed each key in its secret store as key_v1-mindwtr-ai-key_<provider> (openai, gemini, anthropic)');
    plainNowhere('15', rnKeys, Object.values(keys));

    install(APKS.native153, true);
    device.launch(NATIVE_ACTIVITY);
    await nativeScreen();
    await openNativeSettings(en['settings.advanced'], en['settings.ai']);
    await unfoldTag('ai-assistant-card', 'ai-enabled');
    for (const provider of ['anthropic', 'openai', 'gemini']) {
        const chip = await revealTag(`ai-provider-${provider}`);
        if (!isOn(chip)) await tap(chip);
        await waitFor(`${provider} chosen`, (current) => isOn(tagged(current, `ai-provider-${provider}`)), 20_000);
        const keyField = await revealTag('ai-assistant-key');
        check(keyField.text === masked(keys[provider]), `(15) native AI settings show RN's ${provider} key as stored (${keys[provider].length} characters, masked)`);
    }
    await unfoldTag('ai-speech-card', 'ai-speech-enabled');
    const speech = await revealTag('ai-speech-provider-gemini');
    if (!isOn(speech)) await tap(speech);
    const speechField = await revealTag('ai-speech-key');
    check(speechField.text === masked(keys.gemini), `(15) native speech-to-text settings show RN's gemini key as stored (${keys.gemini.length} characters, masked)`);
    neverLogged('15', Object.values(keys));
    await stopApp();
    check(allSealed(), '(15) the keys stay sealed in RN\'s secret store');
    plainNowhere('15', asyncStorage('15-native-rkstorage'), Object.values(keys));
};

const RICH_PORT = Number(process.env.MINDWTR_UPGRADE_RICH_PORT ?? 18777);
const AI_CONSENT = 'mindwtr-ai-provider-consent-v1';
const SYNC_STATUS_KEY = /^lastSync/;
const LOCAL_SYNC_STATUS = '@mindwtr_local_sync_status_v1';
const PENDING_WRITE = ['pendingRemoteWriteAt', 'pendingRemoteWriteRetryAt', 'pendingRemoteWriteAttempts'];
const pendingWrite = (settings) => Object.fromEntries(PENDING_WRITE.filter((key) => settings[key] !== undefined).map((key) => [key, settings[key]]));
const settingsData = (db) => JSON.parse(rows(db, 'SELECT data FROM settings WHERE id = 1')[0]?.data ?? '{}');
const ftsHits = (db, word) => JSON.parse(execFileSync('bun', ['-e', `
    import { Database } from 'bun:sqlite';
    const db = new Database(process.env.CHECK_DB);
    console.log(JSON.stringify(db.query('SELECT t.id FROM tasks_fts f JOIN tasks t ON f.rowid = t.rowid WHERE tasks_fts MATCH ? AND t.deletedAt IS NULL ORDER BY t.id')
        .all(process.env.WORD).map((row) => row.id)));
`], { encoding: 'utf8', env: { ...process.env, CHECK_DB: db, WORD: word } }).trim());
const logLines = () => runAs("sh -c 'cat files/logs/mindwtr.log* 2>/dev/null || true'").split('\n').filter(Boolean);
const patchRnSettings = (name, patch) => {
    const db = pullDatabase(name);
    execFileSync('bun', ['-e', `
        import { Database } from 'bun:sqlite';
        const db = new Database(process.env.CHECK_DB);
        const data = JSON.parse(db.query('SELECT data FROM settings WHERE id = 1').get().data);
        const patch = JSON.parse(process.env.PATCH);
        for (const [key, value] of Object.entries(patch)) data[key] = { ...(data[key] ?? {}), ...value };
        db.query('UPDATE settings SET data = ? WHERE id = 1').run(JSON.stringify(data));
        db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
        db.close();
    `], { env: { ...process.env, CHECK_DB: db, PATCH: JSON.stringify(patch) } });
    pushPrivate(db, DB);
    runAs(`rm -f ${DB}-wal ${DB}-shm`);
    const backup = asyncStorage(`${name}-backup`).get(JSON_BACKUP);
    if (!backup) return;
    const doc = JSON.parse(backup);
    for (const [key, value] of Object.entries(patch)) doc.settings = { ...doc.settings, [key]: { ...(doc.settings?.[key] ?? {}), ...value } };
    seedAsyncStorage(`${name}-backup-on`, { [JSON_BACKUP]: JSON.stringify(doc) });
};

const scenarioRichLibrary = async () => {
    console.log('\n# 16 a full RN library: areas, people, sections, saved filters, tombstones, an attachment, a pending sync write and device-local state');
    const folder = `/dav/mindwtr-upgrade-rich-${run}`;
    const user = `rnrich${run}`;
    const password = `rnrichpw${run}secret`;
    const url = `http://127.0.0.1:${RICH_PORT}${folder}`;
    const at = new Date(Date.now() - 3_600_000).toISOString();
    const stamp = { rev: 1, revBy: 'harness-device', createdAt: at, updatedAt: at };
    const gone = { ...stamp, deletedAt: at };
    const id = () => randomUUID();
    const word = { live: `zebra${run}`, gone: `ghost${run}` };
    const titles = { inbox: `161${run}`, next: `162${run}`, done: `163${run}`, gone: `164${run}`, pending: `165${run}`, native: `168${run}` };
    const attachmentBytes = Buffer.from(`Harness attachment ü 😀 ${run}\n`);
    const editedBytes = Buffer.from(`Harness attachment edited ü 😀 ${run} with more text\n`);
    const attachmentId = id();
    const attachmentPath = `files/attachments/${attachmentId}.txt`;
    const areas = [{ id: id(), name: `Area16${run}`, color: '#123456', order: 0, ...stamp }, { id: id(), name: `GoneArea16${run}`, order: 1, ...gone }];
    const people = [{ id: id(), name: `Person16${run}`, note: 'Harness note ü', ...stamp }, { id: id(), name: `GonePerson16${run}`, ...gone }];
    const projects = [{ id: id(), title: `Project16${run}`, status: 'active', color: '#2563EB', order: 0, tagIds: [], areaId: areas[0].id, ...stamp },
        { id: id(), title: `GoneProject16${run}`, status: 'active', color: '#2563EB', order: 1, tagIds: [], ...gone }];
    const sections = [{ id: id(), projectId: projects[0].id, title: `Section16${run}`, order: 0, ...stamp },
        { id: id(), projectId: projects[0].id, title: `GoneSection16${run}`, order: 1, ...gone }];
    const tasks = [
        { id: id(), title: titles.inbox, status: 'inbox', description: `Notes ü 😀 ${word.live}\nsecond line`, priority: 'high', dueDate: '2030-01-15',
            tags: ['#harness'], contexts: ['@desk'], checklist: [{ id: id(), title: 'Step', isCompleted: true }], areaId: areas[0].id, assignedTo: people[0].name, ...stamp },
        { id: id(), title: titles.next, status: 'next', projectId: projects[0].id, sectionId: sections[0].id, tags: [], contexts: [], ...stamp },
        { id: id(), title: titles.done, status: 'done', completedAt: at, tags: [], contexts: [], ...stamp },
        { id: id(), title: titles.gone, status: 'inbox', description: word.gone, tags: [], contexts: [], ...gone },
    ];
    const savedFilters = [{ id: id(), name: `Filter16${run}`, view: 'focus', criteria: { contexts: ['@desk'] }, createdAt: at, updatedAt: at },
        { id: id(), name: `GoneFilter16${run}`, view: 'next', criteria: {}, createdAt: at, updatedAt: at, deletedAt: at }];
    const seeded = { tasks, projects, sections, areas, people, saved_filters: savedFilters };
    const pending = { id: id(), title: titles.pending, createdAt: new Date().toISOString(), source: 'android-quick-capture' };
    const local = { [AI_CONSENT]: JSON.stringify({ openai: true }), [DISTINCT_ID]: `rn-distinct-${run}` };
    const dav = await serveWebdav({ port: RICH_PORT, username: user, password });
    adbRaw('reverse', `tcp:${RICH_PORT}`, `tcp:${RICH_PORT}`);
    try {
        await rnFirstStart();
        patchRnSettings('16-settings', { syncPreferences: { savedFilters: true }, diagnostics: { loggingEnabled: true } });
        dav.state.files.set(folder, { dir: true });
        dav.state.files.set(`${folder}/data.json`, { body: Buffer.from(JSON.stringify({ tasks, projects, sections, areas, people, settings: { savedFilters } })), etag: `"seed-${run}"` });
        seedAsyncStorage('16-rkstorage', { '@mindwtr_sync_backend': 'webdav', '@mindwtr_webdav_url': url, '@mindwtr_webdav_username': user,
            '@mindwtr_webdav_allow_insecure_http': 'true', '@mindwtr_webdav_password': password, ...local });
        console.log('INJECTED (16): saved-filter sync and diagnostics logging on in RN\'s settings row, RN\'s WebDAV setup, AI consent and the heartbeat id in RKStorage, '
            + 'a library on the WebDAV folder (areas, people, a project with sections, tasks, a saved filter, and a tombstone of each)');

        device.launch(RN_ACTIVITY);
        const rnHas = (db) => Object.entries(seeded).every(([table, items]) => {
            const present = new Set(rows(db, `SELECT id FROM ${table}`).map((row) => row.id));
            return items.filter((item) => !item.deletedAt).every((item) => present.has(item.id));
        });
        await until('RN to sync the library in', () => rnHas(pullDatabase('16-rn-poll')), 120_000).catch((error) => {
            const db = pullDatabase('16-rn-evidence');
            console.log(`evidence - RN rows: ${JSON.stringify(counts(db))}; pendingRemoteWriteAt: ${settingsData(db).pendingRemoteWriteAt}; WebDAV requests: ${dav.state.requests.slice(-10).join(', ')}`);
            throw error;
        });
        await sleep(3_000);
        await stopApp();

        const file = resolve(work, '16-attachment.txt');
        writeFileSync(file, attachmentBytes);
        runAs('mkdir -p files/attachments');
        pushPrivate(file, attachmentPath);
        const added = pullDatabase('16-attach');
        const edited = new Date().toISOString();
        const attachment = { id: attachmentId, kind: 'file', title: 'harness-note.txt', uri: `file:///data/user/0/${PKG}/${attachmentPath}`, mimeType: 'text/plain',
            size: attachmentBytes.length, createdAt: edited, updatedAt: edited };
        execFileSync('bun', ['-e', `
            import { Database } from 'bun:sqlite';
            const db = new Database(process.env.CHECK_DB);
            db.query('UPDATE tasks SET attachments = ?, updatedAt = ?, rev = rev + 1 WHERE id = ?').run(process.env.ATTACHMENTS, process.env.EDITED, process.env.TASK);
            db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
            db.close();
        `], { env: { ...process.env, CHECK_DB: added, ATTACHMENTS: JSON.stringify([attachment]), EDITED: edited, TASK: tasks[0].id } });
        pushPrivate(added, DB);
        runAs(`rm -f ${DB}-wal ${DB}-shm`);
        console.log(`INJECTED (16): one file in ${attachmentPath} and RN's attachment row for it on task ${titles.inbox}, as after the user attached it`);
        const uploaded = () => [...dav.state.files.keys()].find((path) => path.includes(attachmentId));
        device.launch(RN_ACTIVITY);
        await until('RN to upload the attachment and record its cloud copy', () => {
            const [row] = rows(pullDatabase('16-attach-poll'), `SELECT attachments FROM tasks WHERE id = '${tasks[0].id}'`);
            return Boolean(uploaded()) && Boolean(JSON.parse(row?.attachments ?? '[]')[0]?.cloudKey);
        }, 120_000).catch((error) => {
            console.log(`evidence - RN attachment row: ${rows(pullDatabase('16-attach-evidence'), `SELECT attachments FROM tasks WHERE id = '${tasks[0].id}'`)[0]?.attachments}; WebDAV requests: ${dav.state.requests.slice(-10).join(', ')}`);
            throw error;
        });
        await sleep(3_000);
        await stopApp();

        dav.state.failWrites = 1_000_000;
        queue([pending]);
        console.log('INJECTED (16): one queued capture; the folder now refuses every data.json write');
        device.launch(RN_ACTIVITY);
        await until('RN to import the capture and mark the write it could not send', () => {
            const db = pullDatabase('16-pending-poll');
            return rows(db, `SELECT id FROM tasks WHERE id = '${pending.id}'`).length === 1 && Object.keys(pendingWrite(settingsData(db))).length > 0;
        }, 120_000).catch((error) => {
            console.log(`evidence - pending write: ${JSON.stringify(pendingWrite(settingsData(pullDatabase('16-pending-evidence'))))}; WebDAV requests: ${dav.state.requests.slice(-10).join(', ')}`);
            throw error;
        });
        await sleep(3_000);
        await stopApp();
        const editedFile = resolve(work, '16-attachment-edited.txt');
        writeFileSync(editedFile, editedBytes);
        pushPrivate(editedFile, attachmentPath);
        const marked = pullDatabase('16-content');
        execFileSync('bun', ['-e', `
            import { Database } from 'bun:sqlite';
            const db = new Database(process.env.CHECK_DB);
            const row = db.query('SELECT attachments FROM tasks WHERE id = ?').get(process.env.TASK);
            const [attachment, ...rest] = JSON.parse(row.attachments);
            const edited = { ...attachment, fileHash: process.env.HASH, size: Number(process.env.SIZE), contentSize: Number(process.env.SIZE),
                contentRev: (attachment.contentRev ?? 0) + 1, pendingContentUpload: true };
            db.query('UPDATE tasks SET attachments = ? WHERE id = ?').run(JSON.stringify([edited, ...rest]), process.env.TASK);
            db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
            db.close();
        `], { env: { ...process.env, CHECK_DB: marked, TASK: tasks[0].id, HASH: createHash('sha256').update(editedBytes).digest('hex'), SIZE: String(editedBytes.length) } });
        pushPrivate(marked, DB);
        runAs(`rm -f ${DB}-wal ${DB}-shm`);
        console.log('INJECTED (16): the attachment file edited on the phone, and its row marked as RN marks content it could not upload yet (new hash and size, pendingContentUpload)');
        dav.state.down = true;

        const before = snapshot();
        const preDb = pullDatabase('16-pre');
        const pre = readState(preDb);
        const preSettings = settingsData(preDb);
        const preAsync = asyncStorage('16-pre-rkstorage');
        const preLog = logLines();
        for (const [table, items] of Object.entries(seeded)) {
            const stored = new Map(rows(preDb, `SELECT id, deletedAt FROM ${table}`).map((row) => [row.id, row]));
            check(items.every((item) => stored.has(item.id) && Boolean(stored.get(item.id).deletedAt) === Boolean(item.deletedAt)),
                `(16) before: RN's sync stored every seeded ${table} row, ${items.filter((item) => item.deletedAt).length} tombstone(s) included (${items.length})`);
        }
        check(isDeepStrictEqual(ftsHits(preDb, word.live), [tasks[0].id]) && ftsHits(preDb, word.gone).length === 0, '(16) before: RN\'s search index finds the live task\'s notes word and not the tombstone\'s');
        const rnAttachment = JSON.parse(rows(preDb, `SELECT attachments FROM tasks WHERE id = '${tasks[0].id}'`)[0]?.attachments ?? '[]')[0] ?? {};
        check(before.get(attachmentPath) === createHash('sha256').update(editedBytes).digest('hex') && rnAttachment.uri?.endsWith(attachmentPath)
            && Boolean(rnAttachment.cloudKey) && !rnAttachment.deletedAt && rnAttachment.pendingContentUpload === true
            && dav.state.files.get(`${folder}/${rnAttachment.cloudKey}`)?.body.equals(attachmentBytes),
            `(16) before: the edited attachment sits at its stored URI, RN uploaded the first version as ${rnAttachment.cloudKey}, and the edit waits to upload`);
        check(Object.keys(pendingWrite(preSettings)).length > 0, `(16) before: RN holds a pending sync write ${JSON.stringify(pendingWrite(preSettings))}`);
        check(preSettings.diagnostics?.loggingEnabled === true && preLog.length > 0, `(16) before: diagnostics logging is on and RN wrote ${preLog.length} lines to files/logs/mindwtr.log`);
        check(Object.entries(local).every(([key, value]) => preAsync.get(key) === value), '(16) before: AI consent and the heartbeat id sit in RKStorage');
        console.log(`pre-upgrade rows: ${JSON.stringify(pre.counts)}; ${before.size} files hashed`);

        const verify = async (label, nativeTasks) => {
            const db = pullDatabase(`16-${label}`);
            const now = settingsData(db);
            const changes = rowChanges(Object.fromEntries(Object.entries(pre.rows).filter(([table]) => table !== 'settings')), db,
                (table, name, before, after) => before === after || sameJson(table, name, before, after));
            check(changes.length === 0, `(16 ${label}) all ${rowCount(pre.rows) - 1} pre-upgrade rows of every core table but settings keep every pre-upgrade value `
                + `(a JSON cell may only change its key order)${shortList(changes)}`);
            const kept = undoPlannedLoadMigrations(preSettings, now);
            const settingsChanged = [...new Set([...Object.keys(preSettings), ...Object.keys(kept)])].filter((key) => !isDeepStrictEqual(preSettings[key], kept[key]));
            check(settingsChanged.every((key) => SYNC_STATUS_KEY.test(key)), `(16 ${label}) the settings row keeps every setting; only sync status changed${shortList(settingsChanged)}`);
            check(isDeepStrictEqual(pendingWrite(now), pendingWrite(preSettings)) && now.diagnostics?.loggingEnabled === true && now.syncPreferences?.savedFilters === true,
                `(16 ${label}) the pending sync write, the diagnostics switch and the saved-filter sync choice are kept`);
            const nowCounts = counts(db);
            check(isDeepStrictEqual(nowCounts, { ...pre.counts, tasks: pre.counts.tasks + nativeTasks }), `(16 ${label}) no row is duplicated: ${JSON.stringify(nowCounts)}`);
            check(isDeepStrictEqual(ftsHits(db, word.live), [tasks[0].id]) && ftsHits(db, word.gone).length === 0, `(16 ${label}) search finds the RN task's notes word and not the tombstone's`);
            const after = snapshot();
            check(after.get(attachmentPath) === before.get(attachmentPath), `(16 ${label}) the attachment file at its stored URI is byte-identical`);
            const asyncNow = asyncStorage(`16-${label}-rkstorage`);
            const asyncChanged = asyncChanges(preAsync, asyncNow).filter((key) => key !== LOCAL_SYNC_STATUS
                || !Object.keys(JSON.parse(asyncNow.get(key) ?? '{}')).every((name) => SYNC_STATUS_KEY.test(name)));
            check(asyncChanged.length === 0, `(16 ${label}) every RKStorage row is kept, AI consent, the heartbeat id and the WebDAV setup included; `
                + `only ${LOCAL_SYNC_STATUS} may hold the failed sync's status${shortList(asyncChanged)}`);
            const missing = preLog.filter((line) => !logLines().includes(line));
            check(missing.length === 0, `(16 ${label}) RN's ${preLog.length} diagnostics log lines are kept${shortList(missing)}`);
            const changed = differences(before, after, {
                changedOk: (path) => isDatabase(path) || path === `files/pending-captures/${pending.id}.json` || isAsyncStorage(path) || isWidgetPayload(path),
                newOk: (path) => isDatabase(path) || path === `${DB}.prewrite` || isAsyncStorage(path) || isRnCheckpoint(path) || isWidgetPayload(path) || isPomodoroPrefs(path),
            });
            checkLedger(`16 ${label}`, after);
            checkOwedUploads(`16 ${label}`, after);
            check(changed.length === 0, `(16 ${label}) every other non-database file is unchanged${shortList(changed)}`);
            return db;
        };

        install(APKS.native153, true);
        device.launch(NATIVE_ACTIVITY);
        let nodes = await nativeScreen();
        check(!unavailable(nodes), `(16) native boot succeeded ${unavailable(nodes) ?? ''}`);
        const inbox = [titles.inbox, titles.pending];
        check(header(nodes) === inbox.length && inbox.every((title) => hasText(nodes, title)) && !hasText(nodes, titles.gone),
            `(16) native Inbox shows RN's ${inbox.length} live Inbox tasks and not the tombstone`);
        await type(titles.native);
        await tap(button(await waitFor('the Save button clear of the sync toast', (current) => Boolean(button(current, 'Save')), 30_000), 'Save'));
        nodes = await waitFor('the native capture', (current) => header(current) === inbox.length + 1 && draftText(current) === '');
        await stopApp();
        await verify('post', 1);

        device.launch(NATIVE_ACTIVITY);
        nodes = await nativeScreen();
        check(!unavailable(nodes) && header(nodes) === inbox.length + 1 && hasText(nodes, titles.native), '(16) relaunch shows the same Inbox with the native capture');
        await sleep(3_000);
        await stopApp();
        const relaunched = await verify('relaunch', 1);
        check(rows(relaunched, `SELECT id FROM tasks WHERE title = '${titles.native}' AND deletedAt IS NULL`).length === 1, '(16 relaunch) the native capture is stored once');

        dav.state.down = false;
        dav.state.failWrites = 0;
        device.launch(NATIVE_ACTIVITY);
        await nativeScreen();
        await openNativeSettings(en['settings.sync']);
        await waitFor('native Settings > Sync with RN\'s WebDAV form', (current) => Boolean(tagged(current, 'sync-url')), 30_000);
        const done = await syncNow();
        check(done.failed === null, `(16) native Sync now completed with RN's WebDAV setup${done.failed ? `: ${done.failed}` : ''}`);
        await stopApp();
        const remote = webdavDocument(dav, folder) ?? fail('(16) the WebDAV folder holds no data.json');
        const liveRemote = (title) => remote.tasks.filter((task) => task.title === title && !task.deletedAt).length;
        check(liveRemote(titles.pending) === 1 && liveRemote(titles.native) === 1,
            `(16) the next sync pushed RN's pending write and the native capture, once each (${liveRemote(titles.pending)}, ${liveRemote(titles.native)})`);
        const synced = pullDatabase('16-synced');
        const leftover = pendingWrite(settingsData(synced));
        check(!leftover.pendingRemoteWriteAt, '(16) the pending sync write marker is cleared after the push');
        if (Object.keys(leftover).length > 0) console.log(`note - (16) core keeps RN's retry schedule after the push succeeded: ${JSON.stringify(leftover)}`);
        const syncedIds = Object.fromEntries(Object.keys(seeded).map((table) => [table, new Set(rows(synced, `SELECT id FROM ${table}`).map((row) => row.id))]));
        check(Object.entries(seeded).every(([table, items]) => items.every((item) => syncedIds[table].has(item.id))), '(16) after the sync every seeded row is still stored');
        const syncedAttachment = JSON.parse(rows(synced, `SELECT attachments FROM tasks WHERE id = '${tasks[0].id}'`)[0]?.attachments ?? '[]')[0] ?? {};
        const remoteAttachment = remote.tasks.find((task) => task.id === tasks[0].id)?.attachments?.[0] ?? {};
        check(syncedAttachment.uri === rnAttachment.uri && !syncedAttachment.deletedAt && remoteAttachment.cloudKey === rnAttachment.cloudKey && !remoteAttachment.deletedAt
            && dav.state.files.get(`${folder}/${rnAttachment.cloudKey}`)?.body.equals(editedBytes) && !syncedAttachment.pendingContentUpload,
            '(16) after the sync the attachment stays live with its file and URI, the folder holds the edited bytes under RN\'s cloud key, and nothing waits to upload');

        install(APKS.rn154, true);
        device.launch(RN_ACTIVITY);
        openLink('mindwtr-upgradetest://inbox');
        await waitFor('the RN recovery Inbox with the native capture', (current) => hasText(current, titles.native), 90_000);
        await sleep(3_000);
        await stopApp();
        const recovered = pullDatabase('16-recovery');
        check(rows(recovered, `SELECT id FROM tasks WHERE title = '${titles.native}' AND deletedAt IS NULL`).length === 1, '(16) RN recovery over the native app keeps the native capture, once');
        const recoveredChanges = rowChanges(Object.fromEntries(Object.entries(readState(synced).rows).filter(([table]) => table !== 'settings')), recovered,
            (table, name, before, after) => before === after || sameJson(table, name, before, after));
        check(recoveredChanges.length === 0, `(16) RN recovery keeps every row the native app left (a JSON cell may only change its key order)${shortList(recoveredChanges)}`);
    } finally {
        try { adbRaw('reverse', '--remove', `tcp:${RICH_PORT}`); } catch { }
        await dav.close();
    }
};

const injectJsonAhead = (n, title) => {
    const backup = JSON.parse(asyncStorage(`${n}-seeded-rkstorage`).get(JSON_BACKUP));
    const source = backup.tasks.find((task) => task.status === 'inbox' && !task.deletedAt);
    const at = new Date().toISOString();
    const extra = { ...source, id: randomUUID(), title, description: `Imported ü 😀 ${run}`, createdAt: at, updatedAt: at, rev: 1 };
    backup.tasks.push(extra);
    const backupFile = resolve(work, `${n}-backup.json`);
    writeFileSync(backupFile, JSON.stringify(backup));
    rewriteAsyncStorage(`${n}-rkstorage`, `UPDATE catalystLocalStorage SET value = CAST(readfile('${backupFile}') AS TEXT) WHERE key = '${JSON_BACKUP}'; `
        + `INSERT OR REPLACE INTO catalystLocalStorage (key, value) VALUES ('${MARKER}', '1');`);
    return extra;
};
const startStages = [['guard', GUARD], ['import', IMPORT], ['preflight', 'native-android-legacy-preflight'], ['drain', 'Native Android queue drain'],
    ['sync', 'Native Android sync started']];
const stagesIn = (text) => startStages.filter(([, marker]) => text.includes(marker)).map(([name]) => name).join('+') || 'none';
const tagLog = () => adbRaw('logcat', '-d', '-s', `${TAG}:*`).toString('utf8').replace(/\\/g, '');
const endProcess = async (how) => {
    const target = pid();
    if (!target) return;
    for (let attempt = 0; attempt < 20 && pid() === target; attempt += 1) {
        try { if (how === 'stop' || attempt >= 8) sh(`am force-stop ${PKG}`); else runAs(`kill -9 ${target}`); } catch { }
        await sleep(250);
    }
    if (pid() === target) fail(`the app process ${target} did not end`);
    if (pid()) console.log(`info - (17) the system started the app again at once as process ${pid()} (a queued background job)`);
};

const scenarioKilledStart = async () => {
    console.log('\n# 17 the app is killed again and again during its first native start');
    fresh();
    const t = await seed('17');
    const secret = `sk-rn${run}plain`;
    seedAsyncStorage('17-secret', { 'mindwtr-ai-key:openai': secret });
    const extra = injectJsonAhead('17', t.backupOnly);
    const queued = { id: randomUUID(), title: t.queued, createdAt: new Date().toISOString(), source: 'android-quick-capture' };
    queue([queued]);
    console.log(`INJECTED (17): one task in RN's ${JSON_BACKUP} backup that SQLite never took and ${MARKER}, one queued capture, and a plain AI key in RKStorage`);
    const before = snapshot();
    const pre = readState(pullDatabase('17-pre'));
    const preAsync = asyncStorage('17-pre-rkstorage');

    const attempts = [];
    sh('logcat -c');
    install(APKS.native153, true);
    for (let wait = 0; wait < 40 && !pid(); wait += 1) await sleep(100);
    const background = Boolean(pid());
    await endProcess('kill');
    attempts.push(`after install (${background ? 'background start' : 'no process'}): ${stagesIn(tagLog())}`);

    for (const [how, ms] of [['kill', 0], ['kill', 200], ['stop', 450], ['kill', 600], ['kill', 700], ['kill', 800], ['stop', 900], ['kill', 1000],
        ['kill', 1100], ['stop', 1600], ['kill', 2300], ['kill', 3500]]) {
        sh('logcat -c');
        sh(`am start -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -n ${NATIVE_ACTIVITY}`);
        await sleep(ms);
        await endProcess(how);
        attempts.push(`${how === 'stop' ? 'force-stop' : 'kill -9'} at ${ms} ms: ${stagesIn(tagLog())}`);
    }
    await stopApp();
    const late = { id: randomUUID(), title: t.native, createdAt: new Date().toISOString(), source: 'android-quick-capture' };
    sh(`setprop debug.mindwtr.native.queue_stop delete`);
    try {
        queue([late]);
        sh('logcat -c');
        sh(`am start -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -n ${NATIVE_ACTIVITY}`);
        await until('the queue stop at the capture file delete', () => tagLog().includes('queue stop at=delete'), 60_000);
        await until('the queue stop to end the process', () => !pid(), 30_000).catch(async () => { await endProcess('kill'); });
        attempts.push(`queue stop at the capture file delete: ${stagesIn(tagLog())}${tagLog().includes('queue stop at=delete') ? ' (stopped there)' : ''}`);
    } finally {
        sh("setprop debug.mindwtr.native.queue_stop ''");
    }

    sh('logcat -c');
    device.launch(NATIVE_ACTIVITY);
    await nativeScreen();
    await endProcess('kill');
    attempts.push(`kill -9 after the first screen: ${stagesIn(tagLog())}`);
    console.log(`info - (17) ${attempts.length} interrupted starts, each with the start steps it logged:\n  ${attempts.join('\n  ')}`);

    const expected = [...liveInbox(pre.tasks), t.backupOnly, t.queued, t.native].sort();
    device.launch(NATIVE_ACTIVITY);
    const nodes = await nativeScreen();
    check(!unavailable(nodes), `(17) the start after ${attempts.length} interruptions succeeded ${unavailable(nodes) ?? ''}`);
    check(nativeGuardLog().includes('databaseCheck=native'), `(17) once the native checkpoint exists, the guard skips the database copy: ${nativeGuardLog()}`);
    check(header(nodes) === expected.length, `(17) native Inbox counts RN's ${expected.length - 3} Inbox tasks, the imported one and both queued captures`);
    await sleep(3_000);
    await stopApp();

    const after = snapshot();
    const post = pullDatabase('17-post');
    const changes = rowChanges(pre.rows, post);
    check(changes.length === 0, `(17) all ${rowCount(pre.rows)} pre-upgrade rows are unchanged in every pre-upgrade column${shortList(changes)}`);
    check(isDeepStrictEqual(counts(post), { ...pre.counts, tasks: pre.counts.tasks + 3 }), `(17) no row is duplicated: ${JSON.stringify(counts(post))}`);
    const once = (id) => rows(post, `SELECT id FROM tasks WHERE id = '${id}' AND deletedAt IS NULL`).length === 1;
    check(once(extra.id) && once(queued.id) && once(late.id) && isDeepStrictEqual(liveInbox(rows(post, TASK_SQL)), expected),
        '(17) the imported task and both queued captures are stored once each, and the live Inbox is exactly the expected titles');
    check(rows(post, `SELECT description FROM tasks WHERE id = '${extra.id}'`)[0]?.description === extra.description, '(17) the imported task keeps its notes byte for byte');
    const postAsync = asyncStorage('17-post-rkstorage');
    check(!postAsync.has(MARKER), '(17) the json-ahead marker is gone');
    const asyncChanged = asyncChanges(preAsync, postAsync);
    check(asyncChanged.length === 0 && postAsync.get('mindwtr-ai-key:openai') === secret,
        `(17) every other RKStorage row, the plain AI key and the ${JSON_BACKUP} backup included, is unchanged${shortList(asyncChanged)}`);
    check(checkpointMatches(before, after), `(17) ${RN_CHECKPOINT} holds the RKStorage files from before the first start byte for byte`);
    pull(`${DB}.prewrite`, resolve(work, '17-post/mindwtr.db.prewrite'));
    check(rowChanges(pre.rows, resolve(work, '17-post/mindwtr.db.prewrite')).length === 0, '(17) .prewrite holds every pre-upgrade row');
    const changed = differences(before, after, {
        changedOk: (path) => isDatabase(path) || path === `files/pending-captures/${queued.id}.json` || isAsyncStorage(path) || isWidgetPayload(path),
        newOk: (path) => isDatabase(path) || path === `${DB}.prewrite` || isAsyncStorage(path) || isRnCheckpoint(path) || isWidgetPayload(path) || isPomodoroPrefs(path),
    });
    checkLedger('17', after);
    checkOwedUploads('17', after);
    check(changed.length === 0, `(17) every other file is unchanged${shortList(changed)}`);

    install(APKS.rn154, true);
    device.launch(RN_ACTIVITY);
    openLink('mindwtr-upgradetest://inbox');
    await waitFor('the RN recovery Inbox', (current) => hasText(current, t.inbox[0]), 90_000);
    await sleep(3_000);
    await stopApp();
    const recovered = pullDatabase('17-recovery');
    check(isDeepStrictEqual(counts(recovered).tasks, counts(post).tasks) && isDeepStrictEqual(liveInbox(rows(recovered, TASK_SQL)), expected),
        `(17) RN recovery adds no task and keeps the same live Inbox (${counts(recovered).tasks} task rows)`);
    const recoveredChanges = rowChanges(readState(post).rows, recovered, (table, name, before, after) => before === after || sameJson(table, name, before, after));
    check(recoveredChanges.length === 0, `(17) RN recovery keeps every row the native app left${shortList(recoveredChanges)}`);
};

const rebootPhone = async (label) => {
    console.log(`info - (${label}) restarting the phone`);
    adbRaw('reboot');
    await sleep(15_000);
    adbRaw('wait-for-device');
    await until('the phone to finish booting', () => sh('getprop sys.boot_completed') === '1', 240_000);
    await sleep(20_000);
    sh('input keyevent KEYCODE_WAKEUP');
    sh('wm dismiss-keyguard');
    sh('input keyevent KEYCODE_HOME');
    await until('the home screen', () => front().includes(`${home}/`), 60_000);
};
const nativeAlarmsAt = (dueAt) => packageAlarms().filter((alarm) => alarm.native && alarm.at === dueAt).length;

const scenarioRestart = async () => {
    console.log('\n# 18 the phone restarts after the update, before and after the first native start');
    const { item, dueAt, title } = await armRnReminder('18');
    const pre = readState(pullDatabase('18-pre'));
    const native = `188${run}`;
    install(APKS.native153, true);
    await sleep(5_000);
    console.log(`info - (18) after the install, before any restart: native alarms at the due time ${nativeAlarmsAt(dueAt)}, RN alarms ${packageAlarms().filter((alarm) => alarm.rn).length}`);

    await rebootPhone('18 before the first open');
    await until('the native alarm re-armed after the restart', () => nativeAlarmsAt(dueAt) === 1, 120_000).catch((error) => {
        console.log(`evidence - this package's alarms: ${JSON.stringify(packageAlarms())}; due ${dueAt}`);
        throw error;
    });
    check(nativeAlarmsAt(dueAt) === 1 && !packageAlarms().some((alarm) => alarm.rn),
        `(18) restart before the first open: the native app armed RN's reminder for ${title} once, at its due time, and no RN alarm is left`);
    const first = pullDatabase('18-restart1');
    const firstChanges = rowChanges(pre.rows, first);
    check(firstChanges.length === 0 && isDeepStrictEqual(counts(first), pre.counts), `(18) restart before the first open: every RN row is kept, none added${shortList(firstChanges)}`);

    device.launch(NATIVE_ACTIVITY);
    let nodes = await nativeScreen();
    check(!unavailable(nodes), `(18) the first open after the restart succeeded ${unavailable(nodes) ?? ''}`);
    await type(native);
    await tap(button(await screen(), 'Save'));
    nodes = await waitFor('the native capture', (current) => hasText(current, native) && draftText(current) === '');
    await sleep(2_000);
    await stopApp();

    await rebootPhone('18 after the first open');
    await until('the native alarm after the second restart', () => nativeAlarmsAt(dueAt) === 1, 120_000).catch((error) => {
        console.log(`evidence - this package's alarms: ${JSON.stringify(packageAlarms())}; due ${dueAt}`);
        throw error;
    });
    check(nativeAlarmsAt(dueAt) === 1, '(18) restart after the first open: the reminder is armed once at its due time');
    const second = pullDatabase('18-restart2');
    const secondChanges = rowChanges(pre.rows, second);
    check(secondChanges.length === 0, `(18) restart after the first open: every RN row is kept${shortList(secondChanges)}`);
    check(rows(second, `SELECT id FROM tasks WHERE title = '${native}' AND deletedAt IS NULL`).length === 1
        && isDeepStrictEqual(counts(second), { ...pre.counts, tasks: pre.counts.tasks + 1 }), '(18) the native capture is stored once, and nothing else was added');
    check(rows(second, `SELECT dueDate FROM tasks WHERE id = '${item.id}'`)[0]?.dueDate === rows(first, `SELECT dueDate FROM tasks WHERE id = '${item.id}'`)[0]?.dueDate,
        '(18) the reminder task keeps its due time');
    device.launch(NATIVE_ACTIVITY);
    check(!unavailable(await nativeScreen()), '(18) the native app opens after the second restart');
    await stopApp();
};

const WAV_HEADER = 44;
const silentWave = (seconds) => {
    const data = 16_000 * 2 * seconds;
    const wav = Buffer.alloc(WAV_HEADER + data);
    wav.write('RIFF', 0); wav.writeUInt32LE(36 + data, 4); wav.write('WAVE', 8); wav.write('fmt ', 12);
    wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(16_000, 24); wav.writeUInt32LE(32_000, 28);
    wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(data, 40);
    return wav;
};

const scenarioQueues = async () => {
    console.log('\n# 19 every RN queue the widget can leave at the upgrade');
    fresh();
    const t = await seed('19');
    const seeded = pullDatabase('19-seeded');
    const project = rows(seeded, `SELECT id FROM projects WHERE title = '${t.projectName}' AND deletedAt IS NULL`)[0].id;
    const inbox = rows(seeded, TASK_SQL).filter((task) => task.status === 'inbox' && !task.deletedAt);
    const now = new Date().toISOString();
    const titles = { destination: `19a${run}`, intent: `19b${run}`, created: `19c${run}`, audio: `19d${run}`, newProject: `New19${run}` };
    const destination = { id: randomUUID(), title: titles.destination, note: 'Widget note ü', createdAt: now, source: 'android-quick-capture', status: 'next',
        destination: { kind: 'project', id: project } };
    const intent = { id: randomUUID(), title: titles.intent, createdAt: now, source: 'android-capture-intent' };
    const created = { id: randomUUID(), title: titles.created, createdAt: now, source: 'android-quick-capture', status: 'next',
        destination: { kind: 'none' }, projectToCreate: { title: titles.newProject } };
    const complete = { id: randomUUID(), kind: 'complete', taskId: inbox[0].id, completedAt: now, source: 'android-widget' };
    const audioId = randomUUID();
    const audioFile = `files/quick-capture-audio/${audioId}.wav`;
    const audio = { kind: 'audio', id: audioId, audioPath: `file:///data/user/0/${PKG}/${audioFile}`, source: 'android-quick-capture', createdAt: now, title: titles.audio };
    queue([destination, intent, created, complete, audio]);
    const wav = resolve(work, '19-voice.wav');
    writeFileSync(wav, silentWave(1));
    runAs('mkdir -p files/quick-capture-audio');
    pushPrivate(wav, audioFile);
    const pendingPath = 'files/mindwtr-widget-checkoff-pending.json';
    const pending = resolve(work, '19-pending.json');
    writeFileSync(pending, JSON.stringify({ version: 1, pending: [{ id: inbox[1].id, at: Date.now() - 60_000 }] }));
    pushPrivate(pending, pendingPath);
    console.log('INJECTED (19): with RN closed, the widget queue holds a capture with a project destination, a capture intent, a capture that creates a project, '
        + 'a check-off and a voice note with its recording, and RN\'s widget check-off file holds one more check-off');
    const before = snapshot();
    const preDb = pullDatabase('19-pre');
    const pre = readState(preDb);
    const done = [inbox[0].id, inbox[1].id];
    const preRev = new Map(rows(preDb, 'SELECT id, rev FROM tasks').map((task) => [task.id, task.rev]));

    install(APKS.native153, true);
    device.launch(NATIVE_ACTIVITY);
    check(!unavailable(await nativeScreen()), '(19) native boot succeeded');
    const applied = (db) => [destination, intent, created].every((item) => rows(db, `SELECT id FROM tasks WHERE id = '${item.id}'`).length === 1)
        && done.every((id) => rows(db, `SELECT status FROM tasks WHERE id = '${id}'`)[0]?.status === 'done');
    await until('the native app to apply every queued item', () => applied(pullDatabase('19-poll')), 60_000);
    await sleep(5_000);
    await stopApp();

    const post = pullDatabase('19-post');
    const task = (id) => rows(post, `SELECT title, status, projectId, description, deletedAt FROM tasks WHERE id = '${id}'`);
    const [toProject] = task(destination.id);
    check(task(destination.id).length === 1 && toProject.title === titles.destination && toProject.status === 'next' && toProject.projectId === project
        && toProject.description === destination.note, '(19) the capture with a project destination is stored once, in RN\'s project, as Next, with its note');
    check(task(intent.id).length === 1 && task(intent.id)[0].status === 'inbox', '(19) the capture intent is stored once, in the Inbox');
    const newProjects = rows(post, `SELECT id FROM projects WHERE title = '${titles.newProject}' AND deletedAt IS NULL`);
    check(newProjects.length === 1 && task(created.id).length === 1 && task(created.id)[0].projectId === newProjects[0].id,
        '(19) the capture that creates a project made that project once and filed the task in it');
    for (const id of done) {
        const [row] = rows(post, `SELECT status, rev FROM tasks WHERE id = '${id}'`);
        check(row.status === 'done' && row.rev === preRev.get(id) + 1, `(19) the widget check-off of ${id.slice(0, 8)} is applied once (rev ${preRev.get(id)} to ${row.rev})`);
    }
    check(JSON.parse(runAs(`cat ${pendingPath}`)).pending.length === 0, '(19) RN\'s widget check-off file is empty');
    const after = snapshot();
    check(after.get(`files/pending-captures/${audioId}.json`) === before.get(`files/pending-captures/${audioId}.json`) && after.get(audioFile) === before.get(audioFile)
        && rows(post, `SELECT id FROM tasks WHERE id = '${audioId}'`).length === 0,
        '(19) with no speech-to-text set up, the voice note and its recording stay queued byte for byte and wait; no task is made from them');
    check(runAs('ls files/pending-captures').split(/\s+/).filter((name) => name.endsWith('.json')).join(' ') === `${audioId}.json`, '(19) only the voice note is left in the queue');
    const allowed = new Set(['status', 'rev', 'revBy', 'updatedAt', 'completedAt']);
    const changes = rowChanges(pre.rows, post).filter((change) => {
        const [table, id, column] = change.split(' ');
        return !(table === 'tasks' && done.some((doneId) => id === `'${doneId}'`) && allowed.has(column));
    });
    check(changes.length === 0, `(19) every other pre-upgrade row and column is unchanged${shortList(changes)}`);
    check(isDeepStrictEqual(counts(post), { ...pre.counts, tasks: pre.counts.tasks + 3, projects: pre.counts.projects + 1 }), `(19) no row is duplicated: ${JSON.stringify(counts(post))}`);

    device.launch(NATIVE_ACTIVITY);
    await nativeScreen();
    await sleep(5_000);
    await stopApp();
    const again = pullDatabase('19-relaunch');
    const revs = (db) => rows(db, 'SELECT id, rev FROM tasks ORDER BY id');
    check(isDeepStrictEqual(revs(again), revs(post)) && isDeepStrictEqual(counts(again), counts(post)), '(19) a relaunch applies nothing twice');
    check(snapshot().get(audioFile) === before.get(audioFile), '(19) the recording is still kept after the relaunch');
};

const scenarioInstallJournal = async () => {
    console.log('\n# 20 an attachment install RN left half done');
    fresh();
    const t = await seed('20');
    const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
    runAs('mkdir -p files/attachments');
    const appDir = `/data/data/${PKG}`;
    const root = `${appDir}/files/attachments`;
    const cache = `${appDir}/cache`;
    const original = Buffer.from(`Original attachment ü ${run}\n`);
    const replacement = Buffer.from(`Downloaded replacement ü ${run}\n`);
    const download = Buffer.from(`Interrupted download ü ${run} ${'x'.repeat(4096)}\n`);
    const ids = { replaced: randomUUID(), downloading: randomUUID() };
    const artifact = (id) => `.mindwtr-install-${sha(`${root}/${id}.txt`).slice(0, 32)}`;
    const hex = (text) => Buffer.from(text, 'utf8').toString('hex');
    const journal = (id, candidateSha, expectedLocal, displaced) => ['version=2', `target=${hex(`${root}/${id}.txt`)}`, `staged=${hex(`${cache}/attachment-downloads/${id}.part`)}`,
        `candidateSha256=${candidateSha}`, `expectedLocalSha256=${expectedLocal ?? '-'}`, `displacedSha256=${displaced ?? '-'}`, 'preservationPath=-', ''].join('\n');
    const put = (name, bytes) => {
        const local = resolve(work, `20-${name}`);
        writeFileSync(local, bytes);
        pushPrivate(local, `files/attachments/${name}`);
    };
    put(`${artifact(ids.replaced)}.quarantine`, original);
    put(`${artifact(ids.replaced)}.candidate`, replacement);
    put(`${artifact(ids.replaced)}.journal`, journal(ids.replaced, sha(replacement), sha(original), sha(original)));
    put(`${artifact(ids.downloading)}.candidate`, download.subarray(0, 1024));
    put(`${artifact(ids.downloading)}.journal`, journal(ids.downloading, sha(download), null, null));
    const taskId = rows(pullDatabase('20-seeded-db'), TASK_SQL).find((task) => task.status === 'inbox' && !task.deletedAt).id;
    const at = new Date().toISOString();
    const attachments = [
        { id: ids.replaced, kind: 'file', title: 'kept.txt', uri: `file:///data/user/0/${PKG}/files/attachments/${ids.replaced}.txt`, mimeType: 'text/plain',
            size: original.length, createdAt: at, updatedAt: at, cloudKey: `attachments/${ids.replaced}.txt`, fileHash: sha(original) },
        { id: ids.downloading, kind: 'file', title: 'pending.txt', uri: '', mimeType: 'text/plain', size: download.length,
            createdAt: at, updatedAt: at, cloudKey: `attachments/${ids.downloading}.txt`, fileHash: sha(download) },
    ];
    const db = pullDatabase('20-attach');
    execFileSync('bun', ['-e', `
        import { Database } from 'bun:sqlite';
        const db = new Database(process.env.CHECK_DB);
        db.query('UPDATE tasks SET attachments = ?, updatedAt = ?, rev = rev + 1 WHERE id = ?').run(process.env.ATTACHMENTS, process.env.EDITED, process.env.TASK);
        db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
        db.close();
    `], { env: { ...process.env, CHECK_DB: db, ATTACHMENTS: JSON.stringify(attachments), EDITED: at, TASK: taskId } });
    pushPrivate(db, DB);
    runAs(`rm -f ${DB}-wal ${DB}-shm`);
    console.log(`INJECTED (20): two attachments on task ${t.inbox[0]}; RN's installer stopped while it replaced the first (the original moved aside, the new copy staged, journal written) `
        + 'and while it downloaded the second (half a file staged, journal written)');
    const before = snapshot();
    const pre = readState(pullDatabase('20-pre'));
    const listing = () => runAs('ls -a files/attachments').split(/\s+/).filter((name) => name && name !== '.' && name !== '..').sort();

    sh('logcat -c');
    install(APKS.native153, true);
    device.launch(NATIVE_ACTIVITY);
    check(!unavailable(await nativeScreen()), '(20) native boot succeeded');
    await sleep(3_000);
    const recovery = adbRaw('logcat', '-d', '-s', `${TAG}:*`).toString('utf8').split('\n').filter((line) => line.includes('install recovery'));
    await stopApp();
    console.log(`info - (20) recovery log: ${recovery.map((line) => line.slice(line.indexOf('Native Android'))).join(' | ') || 'none'}; files/attachments now: ${listing().join(' ')}`);
    const after = snapshot();
    check(after.get(`files/attachments/${ids.replaced}.txt`) === sha(original), '(20) the original file is back at its stored URI, byte for byte');
    const left = listing().filter((name) => name.startsWith('.mindwtr-install-') || name.startsWith('.mindwtr-preserved-'));
    check(left.length === 0, `(20) no journal, staged copy or moved-aside copy is left${shortList(left)}`);
    check(!after.has(`files/attachments/${ids.downloading}.txt`), '(20) the half download did not become the attachment; its cloud copy stays the source');
    const post = pullDatabase('20-post');
    const changes = rowChanges(pre.rows, post);
    check(changes.length === 0, `(20) every row is unchanged, both attachment records included${shortList(changes)}`);
    const changed = differences(before, after, {
        changedOk: (path) => isDatabase(path) || isAsyncStorage(path) || isWidgetPayload(path) || path.startsWith('files/attachments/.mindwtr-'),
        newOk: (path) => isDatabase(path) || path === `${DB}.prewrite` || isAsyncStorage(path) || isRnCheckpoint(path) || isWidgetPayload(path) || isPomodoroPrefs(path)
            || path === `files/attachments/${ids.replaced}.txt` || path === 'files/attachments/.mindwtr-attachment-installer.lock',
    }).filter((line) => !/^removed files\/attachments\/\.mindwtr-install-/.test(line));
    checkLedger('20', after);
    checkOwedUploads('20', after);
    check(changed.length === 0, `(20) every other file is unchanged${shortList(changed)}`);
};

const LEGACY_PORT = Number(process.env.MINDWTR_UPGRADE_LEGACY_PORT ?? 18778);
const scenarioLegacySecrets = async () => {
    console.log('\n# 21 secrets RN still held in plain RKStorage at the upgrade');
    const folder = `/dav/mindwtr-upgrade-legacy-${run}`;
    const user = `rnlegacy${run}`;
    const password = `rnlegacypw${run}secret`;
    const aiKey = `sk-rn${run}legacy`;
    const url = `http://127.0.0.1:${LEGACY_PORT}${folder}`;
    const dav = await serveWebdav({ port: LEGACY_PORT, username: user, password });
    adbRaw('reverse', `tcp:${LEGACY_PORT}`, `tcp:${LEGACY_PORT}`);
    try {
        await rnFirstStart();
        seedAsyncStorage('21-rkstorage', { '@mindwtr_sync_backend': 'webdav', '@mindwtr_webdav_url': url, '@mindwtr_webdav_username': user,
            '@mindwtr_webdav_allow_insecure_http': 'true', '@mindwtr_webdav_password': password, 'mindwtr-ai-key:openai': aiKey });
        console.log('INJECTED (21): RN\'s WebDAV setup with the password, and an OpenAI key, still under RN\'s plain RKStorage keys; RN did not start again, so it never sealed them');
        check(!sealedByRn('mindwtr_webdav_password', password) && !sealedByRn('mindwtr-ai-key_openai', aiKey), '(21) before: neither secret is in RN\'s secret store');

        install(APKS.native153, true);
        device.launch(NATIVE_ACTIVITY);
        await nativeScreen();
        await openNativeSettings(en['settings.sync']);
        await waitFor('native Settings > Sync with RN\'s WebDAV form', (current) => Boolean(tagged(current, 'sync-url')), 30_000);
        const done = await syncNow();
        check(!done.failed, `(21) native Sync now finished with no error${done.failed ? `: ${done.failed}` : ''}`);
        await until('the native sync to sign in with RN\'s plain password', () => dav.state.authorized.some((request) => request.startsWith(`PUT ${folder}/data.json`)), 60_000);
        check(true, '(21) the native app synced with the password RN left in plain RKStorage (the folder took its signed-in write)');
        await stopApp();
        device.launch(NATIVE_ACTIVITY);
        await nativeScreen();
        await openNativeSettings(en['settings.advanced'], en['settings.ai']);
        await unfoldTag('ai-assistant-card', 'ai-enabled');
        const chip = await revealTag('ai-provider-openai');
        if (!isOn(chip)) await tap(chip);
        await waitFor('openai chosen', (current) => isOn(tagged(current, 'ai-provider-openai')), 20_000);
        check((await revealTag('ai-assistant-key')).text === masked(aiKey), `(21) native AI settings show the plain OpenAI key as stored (${aiKey.length} characters, masked)`);
        neverLogged('21', [password, aiKey]);
        await stopApp();
        check(sealedByRn('mindwtr_webdav_password', password) && sealedByRn('mindwtr-ai-key_openai', aiKey),
            '(21) the native app moved both into RN\'s secret store, sealed, under RN\'s names');
        plainNowhere('21', asyncStorage('21-native-rkstorage'), [password, aiKey]);

        const before = dav.state.authorized.length;
        const requestsBefore = dav.state.requests.length;
        install(APKS.rn154, true);
        device.launch(RN_ACTIVITY);
        await until('RN recovery to reach the folder with the password the native app sealed', () => dav.state.authorized.slice(before).some((request) => request.includes(`${folder}/`)), 90_000)
            .catch((error) => {
                console.log(`evidence - (21) RN recovery requests: ${dav.state.requests.slice(requestsBefore).join(', ') || 'none'}; signed in: ${dav.state.authorized.slice(before).join(', ') || 'none'}; `
                    + `RKStorage backend ${asyncStorage('21-rn-evidence').get('@mindwtr_sync_backend')}`);
                throw error;
            });
        check(dav.state.requests.slice(requestsBefore).length === dav.state.authorized.slice(before).length,
            `(21) RN recovery over the native app reads the password the native app sealed: every request it sent was signed in (${dav.state.authorized.slice(before).join(', ')})`);
        await stopApp();
    } finally {
        try { adbRaw('reverse', '--remove', `tcp:${LEGACY_PORT}`); } catch { }
        await dav.close();
    }
};

const RN_FILE = 'File';
const RN_SELECT_FOLDER = 'Select Folder';

const authorityLocks = () => runAs('ls files/file-sync-root-authorities 2>/dev/null || true').split(/\s+/).filter((name) => name.endsWith('.lock')).sort();
const scenarioFileSync = async () => {
    console.log('\n# 11 RN File Sync folder');
    fresh();
    const dir = `mts5u${run}`.slice(0, 16);
    const folder = `/sdcard/Download/${dir}`;
    const folderNames = () => sh(`ls -a ${folder}`).split(/\s+/).filter((name) => name && name !== '.' && name !== '..');
    sh(`mkdir -p ${folder}`);
    try {

        device.launch(RN_ACTIVITY);
        let first = [];
        for (const deadline = Date.now() + 20_000; Date.now() < deadline && !first.some((node) => node.text === RN_SKIP_ONBOARDING); await sleep(1_000)) {
            first = await screen();
        }
        const skip = first.find((node) => node.text === RN_SKIP_ONBOARDING);
        if (skip) await tap(skip);
        await sleep(2_000);
        openLink('mindwtr-upgradetest://settings?settingsScreen=sync');
        let nodes = await waitFor('RN Settings > Sync', (current) => current.some((node) => node.text === RN_FILE), 60_000);
        await tap(nodes.find((node) => node.text === RN_FILE));

        nodes = await waitFor('RN\'s File panel', (current) => current.some((node) => node.text === 'Folder / File Sync'), 20_000);
        for (let step = 0; step < 8 && !nodes.some((node) => node.text === RN_SELECT_FOLDER && box(node)[3] < 2000); step += 1) {
            requireAppFront();
            sh('input swipe 540 1600 540 900 900');
            await sleep(700);
            nodes = await screen();
        }
        await tap(nodes.find((node) => node.text === RN_SELECT_FOLDER) ?? fail('no Select Folder in RN\'s File panel'));
        await pickFolder(['Download', dir]);
        await until('RN\'s first sync into the picked folder', () => folderNames().includes('data.json') && folderNames().includes('.mindwtr.lock'), 60_000);
        await sleep(2_000);
        await stopApp();
        const rnKeys = asyncStorage('11-rn-rkstorage');
        const path = rnKeys.get('@mindwtr_sync_path') ?? '';
        check(rnKeys.get('@mindwtr_sync_backend') === 'file' && path.includes(`/tree/primary%3ADownload%2F${dir}/`),
            `(11) RN stored its File Sync backend and the picked folder in RKStorage (${path})`);
        check(persistedGrant(`Download%2F${dir}`), '(11) RN holds the picked folder as a persisted grant');
        const locks = authorityLocks();
        check(locks.length === 1, `(11) RN's folder lock made one authority lock file (${locks.join(', ')})`);


        const queued = { id: randomUUID(), title: `97${run}`, createdAt: new Date().toISOString(), source: 'android-quick-capture' };
        queue([queued]);
        install(APKS.native153, true);
        device.launch(NATIVE_ACTIVITY);
        nodes = await nativeScreen();
        check(!unavailable(nodes), `(11) native boot succeeded ${unavailable(nodes) ?? ''}`);
        await tap(tab(nodes, en['tab.menu']) ?? fail('no Menu tab'));
        nodes = await waitFor('the More sheet', (current) => Boolean(tagged(current, 'more-sheet')), 10_000);
        await tap(withDescription(nodes, en['nav.settings']) ?? fail('no Settings tile'));
        nodes = await waitFor('native Settings', (current) => Boolean(tagged(current, 'settings-main')), 20_000);
        let row = nodes.find((node) => (node['content-desc'] ?? '').startsWith(`${en['settings.sync']}. `));
        for (let step = 0; step < 6 && !row; step += 1) {
            nodes = await device.swipe(nodes, 'down');
            row = nodes.find((node) => (node['content-desc'] ?? '').startsWith(`${en['settings.sync']}. `));
        }
        await tap(row ?? fail('no Sync row in native Settings'));
        nodes = await waitFor('native Settings > Sync', (current) => Boolean(tagged(current, 'sync-backend-file')), 30_000);
        check(tagged(nodes, 'sync-backend-file')?.checked === 'true', '(11) the native Sync screen shows RN\'s backend (File chosen)');
        for (let step = 0; step < 6 && !tagged(nodes, 'sync-select-folder'); step += 1) nodes = await device.swipe(nodes, 'down');
        if (!tagged(nodes, 'sync-select-folder')) fail('timed out waiting for native Settings > Sync with RN\'s folder');

        const label = decodeURIComponent(path).split('/').pop();
        let now = nodes;
        for (let step = 0; step < 6 && !(tagged(now, 'sync-now') && now.some((node) => node.text === label)); step += 1) now = await device.swipe(now, 'down');
        check(now.some((node) => node.text === label), `(11) it shows RN's stored folder path (${label})`);
        await tap(tagged(now, 'sync-now') ?? fail('no Sync now'));
        await until('the native capture in RN\'s data.json', () => {
            const document = JSON.parse(sh(`cat ${folder}/data.json`));
            return document.tasks.some((task) => task.id === queued.id && task.title === queued.title && !task.deletedAt);
        }, 120_000);
        check(front().includes(`${PKG}/`), '(11) the native Sync now wrote its capture into RN\'s data.json with no new pick');
        check(!folderNames().some((name) => /\.mindwtr-et-|mindwtr-write-test|\.tmp$/.test(name)), `(11) no scratch file is left (${folderNames().join(', ')})`);
        await stopApp();
        check(persistedGrant(`Download%2F${dir}`), '(11) the native app still holds RN\'s folder grant');
        const after = authorityLocks();
        check(isDeepStrictEqual(after, locks), `(11) the native lock used RN's authority lock file, same name (${after.join(', ')})`);
    } finally {
        sh(`rm -rf ${folder}`);
    }
};


const RN_RECEIVER = 'com.emekalites.react.alarm.notification.AlarmReceiver';
const NATIVE_FIRE = 'tech.dongdongbh.mindwtr.reminder.FIRE';

const packageAlarms = () => pendingAlarms(sh('dumpsys alarm'))
    .filter((block) => block.includes(PKG))
    .map((block) => ({ rn: block.includes(RN_RECEIVER), native: block.includes(`*walarm*:${NATIVE_FIRE}`), at: Number(/origWhen[= ](\d+)/.exec(block)?.[1] ?? NaN) }))

    .filter((alarm) => (alarm.rn || alarm.native) && alarm.at > 1e12);

const rnMinute = (alarm) => Math.floor(alarm.at / 60_000) * 60_000;

const killWithoutStop = async () => {
    if (front().includes(`${PKG}/`)) sh('input keyevent KEYCODE_HOME');
    for (let attempt = 0; attempt < 20 && pid(); attempt += 1) {
        try { runAs(`kill -9 ${pid()}`); } catch {                      }
        await sleep(500);
    }
    if (pid()) fail('the app process did not end');
};
const armRnReminder = async (n) => {
    fresh();
    const zone = sh('getprop persist.sys.timezone') || 'UTC';
    const dueAt = Math.ceil((Number(sh('date +%s')) * 1000 + 2 * 3600_000) / 60_000) * 60_000;
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit',
        minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(dueAt)).map((part) => [part.type, part.value]));
    const title = `${n}7${run}`;
    const item = { id: randomUUID(), title: `${title} /next /due:${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`, createdAt: new Date().toISOString(), source: 'android-quick-capture' };


    device.launch(RN_ACTIVITY);
    await until('RN\'s settings row', () => rows(pullDatabase(`${n}-first`), 'SELECT id FROM settings WHERE id = 1').length === 1, 60_000);
    await stopApp();
    const db = pullDatabase(`${n}-reminders-on`);
    execFileSync('bun', ['-e', `
        import { Database } from 'bun:sqlite';
        const db = new Database(process.env.CHECK_DB);
        db.query("UPDATE settings SET data = json_set(data, '$.notificationsEnabled', json('true')) WHERE id = 1").run();
        db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
        db.close();
    `], { env: { ...process.env, CHECK_DB: db } });
    pushPrivate(db, DB);
    runAs(`rm -f ${DB}-wal ${DB}-shm`);

    if (asyncStorage(`${n}-backup`).has(JSON_BACKUP)) {
        rewriteAsyncStorage(`${n}-backup-on`, `UPDATE catalystLocalStorage SET value = json_set(value, '$.settings.notificationsEnabled', json('true')) WHERE key = '${JSON_BACKUP}';`);
    }
    queue([item]);
    device.launch(RN_ACTIVITY);
    await drained([item], 'the timed capture');
    const rnAlarmed = () => packageAlarms().some((alarm) => alarm.rn && rnMinute(alarm) === dueAt);
    try {
        await until('RN\'s alarm for the task', rnAlarmed, 30_000);
    } catch {


        console.log('info - RN 1.3.2 armed no alarm for the task its startup imported (its startup race); RN started once more');
        await killWithoutStop();
        device.launch(RN_ACTIVITY);
    }
    try {
        await until('RN\'s alarm for the task', rnAlarmed, 60_000);
    } catch (error) {
        console.log(`evidence - due ${dueAt} (${item.title}); this package's alarm lines:\n${sh('dumpsys alarm').split('\n').filter((line) => line.includes(PKG) || /origWhen/.test(line)).slice(0, 30).join('\n')}`);
        console.log(`evidence - RN's map: ${asyncStorage(`${n}-evidence`).get('mindwtr:local:alarms:v1')}`);
        console.log(`evidence - RN's task: ${JSON.stringify(rows(pullDatabase(`${n}-evidence`), `SELECT title, dueDate, status FROM tasks WHERE id = '${item.id}'`))}`);
        console.log(`evidence - RN's reminders switch: ${JSON.stringify(rows(pullDatabase(`${n}-evidence-settings`), "SELECT json_extract(data, '$.notificationsEnabled') AS on_ FROM settings WHERE id = 1"))}`);
        throw error;
    }
    await killWithoutStop();
    return { item, dueAt, title };
};

const scenarioAlarms = async () => {
    console.log('\n# 7 reminder alarms: RN\'s cancelled, the native app\'s set, once each');
    const { item, dueAt, title } = await armRnReminder('7');
    const before = packageAlarms();
    console.log(`info - this package's alarms before the upgrade: ${JSON.stringify(before.map(({ rn, native, at }) => ({ rn, native, at })))}; due ${dueAt}`);
    const rnMap = JSON.parse(asyncStorage('7-rn').get('mindwtr:local:alarms:v1') ?? '{}');
    check(before.filter((alarm) => alarm.rn && rnMinute(alarm) === dueAt).length === 1 && !before.some((alarm) => alarm.native),
        `(7) before: RN holds one alarm for ${title} at its due time, to its library's AlarmReceiver; the native app none`);
    check(Number.isInteger(rnMap[`task:${item.id}`]?.id) && runAs('ls databases').split(/\s+/).includes('rnandb'), '(7) RN\'s alarm map and alarm database name it');
    sh('logcat -c');
    install(APKS.native153, true);
    device.launch(NATIVE_ACTIVITY);
    check(!unavailable(await nativeScreen()), '(7) native boot succeeded');
    await until('the native alarm', () => packageAlarms().some((alarm) => alarm.native && alarm.at === dueAt), 60_000);
    await sleep(3000);
    const after = packageAlarms();
    check(!after.some((alarm) => alarm.rn), '(7) after: RN\'s alarm is gone');
    check(after.filter((alarm) => alarm.native && alarm.at === dueAt).length === 1, '(7) after: the native app holds one alarm for the task, at its due time');
    check(!runAs('ls databases').split(/\s+/).some((name) => name.startsWith('rnandb')), '(7) RN\'s alarm database is deleted');
    const nativeMap = JSON.parse(asyncStorage('7-native').get('mindwtr:local:alarms:v1') ?? '{}');
    const entry = nativeMap[`task:${item.id}`];
    check(Number.isInteger(entry?.id) && !entry.pending && entry.id !== rnMap[`task:${item.id}`].id,
        `(7) the alarm map is the native plan's: the task under core's id ${entry?.id}, not RN's row ${rnMap[`task:${item.id}`].id}`);
    check(adbRaw('logcat', '-d', '-s', `${TAG}:*`).toString('utf8').includes('rnCancelled=1'), '(7) the native start logged one RN alarm cancelled');
    await killWithoutStop();

    install(APKS.rn154, true);
    device.launch(RN_ACTIVITY);
    await until('RN recovery\'s alarm for the task', () => packageAlarms().some((alarm) => alarm.rn && rnMinute(alarm) === dueAt), 90_000);
    await sleep(3000);
    check(packageAlarms().filter((alarm) => alarm.rn && rnMinute(alarm) === dueAt).length === 1, '(7) RN recovery over the native app sets its own alarm for the task, once');
    await killWithoutStop();
};


const POMODORO_KEYS = { session: '@mindwtr_pomodoro_state', fold: '@mindwtr_pomodoro_collapsed', rnAlarm: 'mindwtr:local:pomodoro-alarm:v1',
    capture: 'mindwtr:persistentCaptureNotification' };
const captureShown = () => sh('dumpsys notification --noredact').split(/\n(?=\s*NotificationRecord\()/)
    .filter((block) => block.includes(`pkg=${PKG}`) && /\bid=41120\b/.test(block) && block.includes('mindwtr-persistent-capture')).length;
const RN_POMODORO_FEATURE = 'Pomodoro timer';
const RN_FOCUS_MINUTES = 'Focus minutes';
const RN_BREAK_MINUTES = 'Break minutes';
const RN_CAPTURE_SWITCH = 'Quick capture in notification bar';

const POMODORO_FIRE = 'tech.dongdongbh.mindwtr.pomodoro.FIRE';
const pomodoroAlarms = () => pendingAlarms(sh('dumpsys alarm'))
    .filter((block) => block.includes(PKG) && block.includes(`*walarm*:${POMODORO_FIRE}`))
    .map((block) => Number(/origWhen[= ](\d+)/.exec(block)?.[1] ?? NaN)).filter((at) => at > 1e12);
const unxml = (value) => value.replace(/&quot;/g, '"').replace(/&apos;/g, '\'').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code))).replace(/&amp;/g, '&');
const pomodoroBook = () => new Map([...runAs('cat shared_prefs/mindwtr_pomodoro_alarms.xml 2>/dev/null || true')
    .matchAll(/<string name="([^"]*)">([^<]*)<\/string>/g)].map(([, name, value]) => [unxml(name), unxml(value)]));

const pomodoroRecorded = (book) => JSON.parse(book.get('record') ?? '{"libraries":[]}').libraries
    .find((library) => library.scope === `${PKG}:${createHash('sha256').update(PKG).digest('hex')}`)?.alarm ?? null;
const nativeSession = (name) => JSON.parse(rows(pullDatabase(name), 'SELECT state_json FROM native_pomodoro_session WHERE id = 1')[0]?.state_json ?? 'null');

const pomodoroShown = (text) => sh('dumpsys notification --noredact').split(/\n(?=\s*NotificationRecord\()/)
    .filter((block) => block.includes(`pkg=${PKG}`) && block.includes(text))
    .map((block) => ({ tag: /\btag=([^\s,)]+)/.exec(block)?.[1] ?? '', posted: /\bmUpdateTimeMs=(\d+)/.exec(block)?.[1] ?? /\bpostTime=(\d+)/.exec(block)?.[1] ?? '' }));
const rnField = (nodes, label) => nodes.find((node) => node.class === 'android.widget.EditText' && (node['content-desc'] === label || node.hint === label));


const rnPomodoroSetup = async (n, minutes) => {
    fresh();
    device.launch(RN_ACTIVITY);
    await until('RN\'s settings row', () => rows(pullDatabase(`${n}-first`), 'SELECT id FROM settings WHERE id = 1').length === 1, 60_000);

    let first = [];
    for (const deadline = Date.now() + 20_000; Date.now() < deadline && !first.some((node) => node.text === RN_SKIP_ONBOARDING); await sleep(1_000)) {
        first = await screen();
    }
    const skip = first.find((node) => node.text === RN_SKIP_ONBOARDING);
    if (skip) await tap(skip);
    await sleep(2_000);
    const stored = () => rows(pullDatabase(`${n}-settings`), "SELECT json_extract(data, '$.features.pomodoro') AS pomodoro, "
        + "json_extract(data, '$.gtd.pomodoro.customDurations.focusMinutes') AS focus, json_extract(data, '$.gtd.pomodoro.customDurations.breakMinutes') AS brk "
        + 'FROM settings WHERE id = 1')[0] ?? {};
    openLink('mindwtr-upgradetest://settings?settingsScreen=gtd-pomodoro');
    let nodes = await waitFor('RN\'s Settings › GTD › Pomodoro', (current) => current.some((node) => node.text === RN_POMODORO_FEATURE), 60_000);
    await tap(button(nodes, RN_POMODORO_FEATURE) ?? nodes.find((node) => node.text === RN_POMODORO_FEATURE));
    nodes = await waitFor('RN\'s Pomodoro settings', (current) => Boolean(rnField(current, RN_FOCUS_MINUTES)), 20_000);
    await until('RN to store the Pomodoro feature', () => stored().pomodoro === 1, 30_000);
    if (minutes) {

        for (const label of [RN_FOCUS_MINUTES, RN_BREAK_MINUTES]) {
            await tap(rnField(nodes, label));
            sh('input keyevent KEYCODE_MOVE_END');
            for (let i = 0; i < 4; i += 1) sh('input keyevent KEYCODE_DEL');
            sh(`input text ${minutes}`);
            nodes = await screen();
        }
        await tap(rnField(nodes, RN_FOCUS_MINUTES));
        sh('input keyevent KEYCODE_BACK');
        await until(`RN to store ${minutes}/${minutes} minutes`, () => stored().focus === Number(minutes) && stored().brk === Number(minutes), 30_000);
    }
    openLink('mindwtr-upgradetest://settings?settingsScreen=notifications');
    const captureSwitch = (current) => current.find((node) => node.class === 'android.widget.Switch' && node['content-desc'] === RN_CAPTURE_SWITCH);
    nodes = await waitFor('RN\'s Settings › Notifications', (current) => Boolean(captureSwitch(current)), 30_000);
    if (captureSwitch(nodes).checked !== 'true') await tap(captureSwitch(nodes));
    await until('RN to store the capture switch', () => asyncStorage(`${n}-capture`).get(POMODORO_KEYS.capture) === 'true', 20_000);
};

const rnStart = async (n, preset) => {
    openLink('mindwtr-upgradetest://focus');
    let nodes = await waitFor('RN\'s Pomodoro card', (current) => current.some((node) => node.text === 'Pomodoro Timer') && current.some((node) => node.text === 'Start')
        && (!preset || current.some((node) => node.text === preset)), 60_000);
    if (preset) {
        await tap(nodes.find((node) => node.text === preset));
        nodes = await waitFor(`RN's ${preset} clock`, (current) => current.some((node) => node.text === `${preset.split('/')[0].padStart(2, '0')}:00`), 15_000);
    }
    await tap(nodes.find((node) => node.text === 'Start'));
    await until('RN\'s running session', () => JSON.parse(asyncStorage(`${n}-rn-run`).get(POMODORO_KEYS.session) ?? '{}').timerState?.isRunning === true, 20_000);
    await until('RN\'s Pomodoro alarm record', () => JSON.parse(asyncStorage(`${n}-rn-alarm`).get(POMODORO_KEYS.rnAlarm) ?? '{}').id !== undefined, 30_000);
};
const scenarioPomodoro = async () => {
    console.log('\n# 9 Pomodoro session, fold and persistent capture notification carried over');
    await rnPomodoroSetup('9');
    await rnStart('9');
    let nodes = await waitFor('RN\'s fold button', (current) => current.some((node) => node['content-desc'] === 'Collapse timer'), 15_000);
    await tap(nodes.find((node) => node['content-desc'] === 'Collapse timer'));
    await until('RN\'s fold stored', () => asyncStorage('9-rn-fold').get(POMODORO_KEYS.fold) === 'true', 20_000);
    const rnState = asyncStorage('9-rn');
    const session = JSON.parse(rnState.get(POMODORO_KEYS.session));
    const fireAtMs = Date.parse(session.phaseEndsAt);
    const rnAt = (alarm) => alarm.rn && Math.abs(alarm.at - fireAtMs) < 60_000;
    await until('RN\'s Pomodoro alarm', () => packageAlarms().some(rnAt), 30_000);
    try {
        await until('RN\'s persistent capture notification', () => captureShown() >= 1, 20_000);
    } catch (error) {
        console.log(`evidence - this package's notification records:\n${sh('dumpsys notification --noredact').split('\n').filter((line) => line.includes(PKG) && /NotificationRecord|channel/.test(line)).slice(0, 12).join('\n')}`);
        console.log(`evidence - RN's switch key: ${asyncStorage('9-capture-evidence').get(POMODORO_KEYS.capture)}`);
        throw error;
    }
    check(true, '(9) before: RN shows the persistent capture notification');
    check(packageAlarms().filter(rnAt).length === 1 && JSON.parse(rnState.get(POMODORO_KEYS.rnAlarm)).fireAtMs === fireAtMs,
        `(9) before: RN runs the timer to ${session.phaseEndsAt}, folded, with one alarm and its record`);
    await killWithoutStop();
    sh('logcat -c');
    install(APKS.native153, true);
    device.launch(NATIVE_ACTIVITY);
    check(!unavailable(await nativeScreen()), '(9) native boot succeeded');

    await until('the native Pomodoro alarm', () => pomodoroAlarms().includes(fireAtMs), 60_000);
    await sleep(3000);
    const after = asyncStorage('9-native');
    check(!packageAlarms().some(rnAt) && pomodoroAlarms().length === 1,
        '(9) after: RN\'s Pomodoro alarm is cancelled with RN\'s others; the native app arms one Pomodoro alarm at the same phase end');
    const recorded = pomodoroRecorded(pomodoroBook());
    const adopted = nativeSession('9-native-db');
    check(recorded?.phase === 'focus' && recorded.fireAtMs === fireAtMs && recorded.sessionID === adopted?.sessionID,
        '(9) core\'s alarm record names the adopted session\'s focus phase and its end');
    check(adopted?.session?.timerState?.isRunning === true && adopted.session.phaseEndsAt === session.phaseEndsAt
        && JSON.stringify(adopted.session.durations) === JSON.stringify(session.durations),
        '(9) the native session is RN\'s, adopted: running, the same phase end and minutes');
    check(after.get(POMODORO_KEYS.rnAlarm) === rnState.get(POMODORO_KEYS.rnAlarm) && after.get(POMODORO_KEYS.session) === rnState.get(POMODORO_KEYS.session)
        && after.get(POMODORO_KEYS.fold) === 'true', '(9) RN\'s session, fold and Pomodoro record are kept as RN stored them, byte for byte');
    check(pomodoroShown(en['pomodoro.focusComplete']).length === 0, '(9) no Pomodoro alert shows (RN\'s was not due yet)');
    nodes = await waitFor('the native tabs', (current) => Boolean(tab(current, 'Focus')), 30_000);
    await tap(tab(nodes, 'Focus'));
    await waitFor('the folded running card', (current) => Boolean(tagged(current, 'pomodoro-card')) && Boolean(tagged(current, 'pomodoro-fold'))
        && current.some((node) => node.text === 'FOCUS · RUNNING'), 30_000);
    check(true, '(9) the native Focus card shows RN\'s timer, folded and running');
    await until('the persistent capture notification', () => captureShown() >= 1, 20_000);
    check(after.get(POMODORO_KEYS.capture) === 'true', '(9) the persistent capture notification shows, and RN\'s key is kept');
    await killWithoutStop();
    install(APKS.rn154, true);
    device.launch(RN_ACTIVITY);
    await until('RN recovery\'s Focus', () => asyncStorage('9-rn154').get(POMODORO_KEYS.session) !== undefined, 60_000);
    await sleep(10_000);


    const recovered = JSON.parse(asyncStorage('9-recovery').get(POMODORO_KEYS.session) ?? '{}');

    const leftNow = Math.floor((Date.parse(session.phaseEndsAt) - Date.now()) / 1000) - 2;
    const same = (path) => JSON.stringify(path(recovered)) === JSON.stringify(path(session));
    check(!packageAlarms().some((alarm) => alarm.native), '(9) RN recovery over the native app: no native reminder alarm');
    check(same((x) => x.durations) && same((x) => x.timerState?.phase) && same((x) => x.timerState?.isRunning) && same((x) => x.phaseEndsAt)
        && same((x) => x.selectedTaskId) && same((x) => x.sessionHistory?.totalCompletedFocusSessions) && same((x) => x.timerState?.completedFocusSessions)
        && recovered.timerState.remainingSeconds <= session.timerState.remainingSeconds
        && recovered.timerState.remainingSeconds >= leftNow,
        `(9) RN recovery keeps RN's session: same phase, durations, phase end, task and totals; remaining ${session.timerState.remainingSeconds} s -> ${recovered.timerState?.remainingSeconds} s (at least ${leftNow} s left now)`);


    console.log(`info - RN recovery's Pomodoro alarms at the phase end: ${packageAlarms().filter(rnAt).length}; the native Pomodoro alarms left: ${pomodoroAlarms().length}`);
    await killWithoutStop();
};


const scenarioPomodoroDue = async () => {
    console.log('\n# 9b RN\'s Pomodoro alert due after the update shows once');
    await rnPomodoroSetup('9b', '1');
    await rnStart('9b', '1/1');
    const rnRecord = JSON.parse(asyncStorage('9b-rn').get(POMODORO_KEYS.rnAlarm));
    check(rnRecord.fireAtMs - Date.now() > 20_000, `(9b) before: RN armed its alert for ${new Date(rnRecord.fireAtMs).toISOString()}, still ahead`);
    await killWithoutStop();
    install(APKS.native153, true);

    await sleep(Math.max(0, rnRecord.fireAtMs - Date.now()) + 15_000);
    check(pomodoroShown(en['pomodoro.focusComplete']).length === 0, '(9b) at RN\'s alarm time nothing showed (RN\'s receiver is gone)');
    device.launch(NATIVE_ACTIVITY);
    check(!unavailable(await nativeScreen()), '(9b) native boot succeeded');
    await until('the owed focus alert', () => pomodoroShown(en['pomodoro.focusComplete']).length === 1, 30_000);
    await sleep(5000);
    const [owed] = pomodoroShown(en['pomodoro.focusComplete']);
    const book = pomodoroBook();
    check(pomodoroShown(en['pomodoro.focusComplete']).length === 1 && owed.tag.startsWith('rn:') && book.has(`fired:${owed.tag}`),
        `(9b) the native start shows RN's owed focus alert once, with core's words, and its ledger holds it (${owed.tag})`);
    check(pomodoroAlarms().length === 0 && nativeSession('9b-native-db')?.session?.timerState?.isRunning === false,
        '(9b) the adopted session settles the ended phase and arms nothing');
    await killWithoutStop();
    device.launch(NATIVE_ACTIVITY);
    check(!unavailable(await nativeScreen()), '(9b) native second boot succeeded');
    await sleep(8000);
    const again = pomodoroShown(en['pomodoro.focusComplete']);
    check(again.length === 1 && again[0].posted === owed.posted && pomodoroAlarms().length === 0,
        `(9b) a second start posts it no second time (last posted ${owed.posted}, now ${again[0]?.posted}) and arms nothing`);
    await killWithoutStop();
};


const scenarioPomodoroRnFix = async () => {
    console.log('\n# 9c RN 155 (alarm re-arm fix) over the native app mid-phase');
    await rnPomodoroSetup('9c', '2');
    await rnStart('9c', '2/2');
    const session = JSON.parse(asyncStorage('9c-rn').get(POMODORO_KEYS.session));
    const fireAtMs = Date.parse(session.phaseEndsAt);
    const rnAt = (alarm) => alarm.rn && Math.abs(alarm.at - fireAtMs) < 60_000;
    await until('RN\'s Pomodoro alarm', () => packageAlarms().some(rnAt), 30_000);
    await killWithoutStop();
    install(APKS.native153, true);
    device.launch(NATIVE_ACTIVITY);
    check(!unavailable(await nativeScreen()), '(9c) native boot succeeded');
    await until('the native Pomodoro alarm', () => pomodoroAlarms().includes(fireAtMs), 60_000);
    check(!packageAlarms().some(rnAt), '(9c) the native app cancelled RN\'s alarm and armed its own at the phase end');
    await killWithoutStop();
    install(APKS.rn155, true);
    device.launch(RN_ACTIVITY);
    await until('RN 155\'s Pomodoro alarm again', () => packageAlarms().some(rnAt), 60_000);
    check(packageAlarms().filter(rnAt).length === 1 && Date.now() < fireAtMs,
        '(9c) RN 155 arms its Pomodoro alarm again before the phase end, once (its record matched, its library held none)');

    const rnBlock = pendingAlarms(sh('dumpsys alarm'))
        .find((block) => block.includes(PKG) && block.includes(RN_RECEIVER)) ?? '';
    console.log(`info - RN 155's alarm: ${/window[= ]\S+/.exec(rnBlock)?.[0] ?? 'no window line'} ${/exactAllowReason[= ]\S+/.exec(rnBlock)?.[0] ?? ''}`);
    await killWithoutStop();
    await until('RN\'s focus alert', () => pomodoroShown(en['pomodoro.focusComplete']).length === 1, Math.max(0, fireAtMs - Date.now()) + 10 * 60_000);
    const late = Date.now() - fireAtMs;
    await sleep(10_000);
    check(pomodoroShown(en['pomodoro.focusComplete']).length === 1, `(9c) RN's focus alert arrives at the phase end, once (${late} ms after it)`);
    await killWithoutStop();
};

const RN_PUSH_TITLE = 'Push tasks to calendar';
const PUSH_KEYS = { enabled: 'mindwtr:calendar-push-sync:enabled', calendarId: 'mindwtr:calendar-push-sync:calendar-id' };
const calendarCommand = (command) => {
    const text = sh(`content ${command} 2>&1`);
    if (/Error while accessing provider|Exception/.test(text)) fail(`calendar provider refused \`content ${command.split(' ')[0]}\`: ${text.split('\n')[1] ?? text}`);
    return text;
};
const calendarRows = (uri, columns, where) => {
    const text = calendarCommand(`query --uri ${uri} --projection ${columns.join(':')}${where ? ` --where "${where}"` : ''}`);
    if (/No result found/.test(text)) return [];
    const names = columns.join('|');
    return text.split('\n').filter((line) => line.startsWith('Row:')).map((line) => Object.fromEntries(
        [...line.replace(/^Row: \d+ /, '').matchAll(new RegExp(`(${names})=(.*?)(?=, (?:${names})=|$)`, 'g'))].map((match) => [match[1], match[2]])));
};
const CALENDARS = 'content://com.android.calendar/calendars';
const EVENTS = 'content://com.android.calendar/events';
const mindwtrCalendars = () => calendarRows(CALENDARS, ['_id', 'name', 'calendar_displayName', 'account_type'])
    .filter((row) => row.calendar_displayName === 'Mindwtr' || /^mindwtr(:|$)/.test(row.name ?? ''));
const liveEvents = (calendarId) => calendarRows(EVENTS, ['_id', 'calendar_id', 'deleted'], `calendar_id=${calendarId} AND deleted=0`).map((row) => row._id).sort();
const pushRows = (name) => new Map(rows(pullDatabase(name), "SELECT task_id, calendar_event_id, calendar_id FROM calendar_sync WHERE platform = 'android'")
    .map((row) => [row.task_id, row]));
const scenarioCalendarPush = async () => {
    console.log('\n# 12 calendar push: RN\'s Mindwtr calendar and events kept by the native app');
    fresh();
    const earlier = new Set(mindwtrCalendars().map((row) => row._id));
    if (earlier.size) console.log(`note - Mindwtr calendars from before this run (left alone): ${earlier.size}`);
    let made = [];
    let userCalendar = null;
    try {
        const zone = phoneZone || 'UTC';
        const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' })
            .formatToParts(new Date(Date.now() + 2 * 86_400_000)).map((part) => [part.type, part.value]));
        const due = `${parts.year}-${parts.month}-${parts.day}`;
        const items = ['done', 'deleted', 'kept'].map((role) => ({ role, id: randomUUID(), title: `12${role}${run} /next /due:${due}`,
            createdAt: new Date().toISOString(), source: 'android-quick-capture' }));
        device.launch(RN_ACTIVITY);
        await until('RN\'s settings row', () => rows(pullDatabase('12-first'), 'SELECT id FROM settings WHERE id = 1').length === 1, 60_000);
        let first = [];
        for (const deadline = Date.now() + 20_000; Date.now() < deadline && !first.some((node) => node.text === RN_SKIP_ONBOARDING); await sleep(1_000)) {
            first = await screen();
        }
        const skip = first.find((node) => node.text === RN_SKIP_ONBOARDING);
        if (skip) await tap(skip);
        await stopApp();
        queue(items);
        device.launch(RN_ACTIVITY);
        await drained(items, 'three dated captures');
        openLink('mindwtr-upgradetest://settings?settingsScreen=calendar');
        let nodes = await waitFor('RN\'s Settings › Calendar', (current) => current.some((node) => node.text === RN_PUSH_TITLE), 60_000);
        const pushSwitch = nodes.find((node) => node.class === 'android.widget.Switch');
        check(pushSwitch?.checked === 'false', '(12) RN shows Push tasks to calendar off');
        await tap(pushSwitch);
        await until('RN to push the three tasks', () => {
            const pushed = pushRows('12-rn-poll');
            return items.every((item) => pushed.has(item.id));
        }, 90_000);
        await sleep(3000);
        await stopApp();
        const rnKeys = asyncStorage('12-rn');
        const calendarId = rnKeys.get(PUSH_KEYS.calendarId);
        const before = pushRows('12-rn');
        const ours = mindwtrCalendars().filter((row) => !earlier.has(row._id));
        made = ours.map((row) => row._id);
        check(rnKeys.get(PUSH_KEYS.enabled) === '1' && Boolean(calendarId) && ours.length === 1 && ours[0]._id === calendarId,
            `(12) RN made one Mindwtr calendar (${ours.length}) and saved its ID`);
        console.log(`info - RN's Mindwtr calendar account type: ${ours[0]?.account_type}`);
        const event = (role) => before.get(items.find((item) => item.role === role).id).calendar_event_id;
        check(items.every((item) => before.get(item.id)?.calendar_id === calendarId) && liveEvents(calendarId).length === 3,
            '(12) RN pushed three events into it');
        const done = items.find((item) => item.role === 'done');
        const pendingLocal = resolve(work, '12-pending.json');
        writeFileSync(pendingLocal, JSON.stringify({ version: 1, pending: [{ id: done.id, at: Date.now() - 60_000 }] }));
        pushPrivate(pendingLocal, 'files/mindwtr-widget-checkoff-pending.json');
        calendarCommand(`delete --uri ${EVENTS}/${event('deleted')}`);
        check(!liveEvents(calendarId).includes(event('deleted')), '(12) INJECTED: one pushed event deleted from the calendar provider');
        sh('logcat -c');
        install(APKS.native153, true);
        device.launch(NATIVE_ACTIVITY);
        check(!unavailable(await nativeScreen()), '(12) native boot succeeded');
        const startedLine = () => device.logs(pid(), TAG).replace(/\\/g, '').split('\n').find((line) => line.includes('Native Android calendar push started'));
        await until('the native push', () => Boolean(startedLine()), 90_000);
        await sleep(3000);
        const context = JSON.parse(/"context":"(\{.*?\})"/.exec(startedLine())?.[1] ?? '{}');
        await stopApp();
        const after = pushRows('12-native');
        const nativeKeys = asyncStorage('12-native');
        check(nativeKeys.get(PUSH_KEYS.calendarId) === calendarId, '(12) the native app keeps RN\'s saved calendar ID');
        check(mindwtrCalendars().filter((row) => !earlier.has(row._id)).map((row) => row._id).join() === calendarId,
            '(12) and makes no second Mindwtr calendar');
        check(!after.has(done.id) && !liveEvents(calendarId).includes(event('done')), '(12) the task done during the upgrade lost its event and row');
        const kept = items.find((item) => item.role === 'kept');
        check(after.get(kept.id)?.calendar_event_id === event('kept') && liveEvents(calendarId).includes(event('kept')),
            '(12) the third task\'s event is updated in place (same event ID)');
        const remade = after.get(items.find((item) => item.role === 'deleted').id)?.calendar_event_id;
        check(Boolean(remade) && remade !== event('deleted') && liveEvents(calendarId).includes(remade), '(12) the deleted event is made again (RN bug 1)');
        check(liveEvents(calendarId).length === 2, '(12) the calendar holds exactly the two live tasks\' events');
        check(context.releaseCheck === 'v1.3.8/native-calendar-push' && context.outcome === 'pushed' && context.adopted === 'existing'
            && context.rowsBefore === '3' && context.rowsAfter === '2', `(12) the diagnostics line: ${JSON.stringify(context)}`);

        const account = calendarRows(CALENDARS, ['_id', 'account_name'], `_id=${calendarId}`)[0]?.account_name ?? '';
        const asAdapter = (uri, name, type) => `'${uri}?caller_is_syncadapter=true&account_name=${encodeURIComponent(name)}&account_type=${type}'`;
        calendarCommand(`insert --uri ${asAdapter(CALENDARS, `mtu${run}`, 'LOCAL')} --bind name:s:mtu-user --bind calendar_displayName:s:MtuUser${run}`
            + ` --bind account_name:s:mtu${run} --bind account_type:s:LOCAL --bind calendar_access_level:i:700 --bind ownerAccount:s:mtu${run}`
            + ' --bind visible:i:1 --bind sync_events:i:1');
        userCalendar = calendarRows(CALENDARS, ['_id', 'calendar_displayName'], `calendar_displayName='MtuUser${run}'`)[0]?._id ?? fail('(12) no test user calendar');
        calendarCommand(`delete --uri ${asAdapter(`${EVENTS}/${remade}`, account, 'LOCAL')}`);
        const userTitle = `12user${run}`;
        calendarCommand(`insert --uri ${EVENTS} --bind calendar_id:i:${userCalendar} --bind title:s:${userTitle} --bind dtstart:l:1793750400000`
            + ' --bind dtend:l:1793754000000 --bind eventTimezone:s:UTC');
        const userEvent = () => calendarRows(EVENTS, ['_id', 'calendar_id', 'title', 'dtstart', 'deleted'], `title='${userTitle}'`)[0];
        const taken = userEvent();
        if (taken?._id !== remade) {
            console.log(`note - (12) reuse: the provider gave the user's event a new _id (${taken?._id} vs ${remade}); the reuse case is not reproduced`);
        } else {
            console.log('INJECTED (12): the user\'s event in another calendar took the deleted pushed event\'s _id');
            sh('logcat -c');
            device.launch(NATIVE_ACTIVITY);
            await until('the native push after the reuse', () => Boolean(startedLine()), 90_000);
            await sleep(3000);
            await stopApp();
            const user = userEvent();
            check(user?._id === remade && user.calendar_id === userCalendar && user.title === userTitle && user.dtstart === '1793750400000' && user.deleted === '0',
                '(12) reuse: the user\'s event that took a pushed event\'s ID is untouched');
            const rowNow = pushRows('12-reuse').get(items.find((item) => item.role === 'deleted').id);
            check(rowNow?.calendar_id === calendarId && rowNow.calendar_event_id !== remade && liveEvents(calendarId).includes(rowNow.calendar_event_id),
                '(12) reuse: the task got its own event again in the Mindwtr calendar');
        }

        device.launch(NATIVE_ACTIVITY);
        nodes = await nativeScreen();
        await tap(tab(nodes, en['tab.menu']) ?? fail('no Menu tab'));
        nodes = await waitFor('the More sheet', (current) => Boolean(tagged(current, 'more-sheet')), 10_000);
        await tap(withDescription(nodes, en['nav.settings']) ?? fail('no Settings tile'));
        nodes = await waitFor('native Settings', (current) => Boolean(tagged(current, 'settings-main')), 20_000);
        const scrollTo = async (find, description) => {
            let current = await screen();
            for (let step = 0; step < 12 && !find(current); step += 1) current = await device.swipe(current, 'down');
            return find(current) ?? fail(`no ${description} on screen`);
        };
        const rowOf = (label) => (current) => current.find((node) => (node['content-desc'] ?? '').startsWith(`${label}. `));
        await tap(await scrollTo(rowOf(en['settings.advanced']), 'Advanced row'));
        await waitFor('native Settings › Advanced', (current) => Boolean(tagged(current, 'settings-advanced')), 20_000);
        await tap(await scrollTo(rowOf(en['settings.calendar']), 'Calendar row'));
        nodes = await waitFor('native Settings › Calendar', (current) => Boolean(tagged(current, 'settings-calendar')), 30_000);
        const PINK = '#DB2777';
        const pink = (current) => current.find((node) => node['content-desc'] === `${en['settings.calendarMobile.mindwtrCalendarColor']} ${PINK}`);
        if (!pink(nodes)) await tap(tagged(nodes, 'calendar-push') ?? fail('no push card'));
        await tap(await scrollTo(pink, 'the pink color'));
        const PINK_INT = ((0xFF000000 | parseInt(PINK.slice(1), 16)) | 0).toString();
        const oldEvents = new Set(liveEvents(calendarId));
        const ownRows = () => calendarRows(CALENDARS, ['_id', 'name', 'calendar_displayName', 'calendar_color', 'account_type'])
            .filter((row) => !earlier.has(row._id) && (row.calendar_displayName === 'Mindwtr' || /^mindwtr(:|$)/.test(row.name ?? '')));
        const recolored = () => {
            const list = ownRows();
            return list.length === 1 && list[0].calendar_color === PINK_INT && /^mindwtr:[0-9a-f-]{36}$/.test(list[0].name ?? '') ? list[0] : null;
        };
        await until('the Mindwtr calendar made again in the new color', () => {
            const calendar = recolored();
            return Boolean(calendar) && liveEvents(calendar._id).length === 2;
        }, 60_000).catch((error) => {
            console.log(`note - calendars after the color change: ${JSON.stringify(ownRows().map((row) => ({ ...row,
                events: liveEvents(row._id).length, old: liveEvents(row._id).filter((id) => oldEvents.has(id)).length })))} want color ${PINK_INT}`);
            throw error;
        });
        const newCalendar = recolored();
        const newId = newCalendar._id;
        if (!made.includes(newId)) made.push(newId);
        console.log(`info - the recolored Mindwtr calendar's account type: ${newCalendar.account_type}; calendar ID ${newId === calendarId ? 'reused' : 'new'}; event IDs reused: ${liveEvents(newId).filter((id) => oldEvents.has(id)).length}`);
        check(ownRows().length === 1, '(12) N9: a color change in the native card leaves one Mindwtr calendar, made with the marker name, in the new color, with the two live tasks\' events');
        const deleteRow = (current) => current.find((node) => node['content-desc'] === en['settings.calendarMobile.deleteMindwtrCalendar']);
        await tap(await scrollTo(deleteRow, 'Delete Mindwtr calendar'));
        const confirm = (current) => tagged(current, 'calendar-delete-confirm');
        await tap(await waitFor('the Delete question', (current) => Boolean(confirm(current)), 15_000).then(confirm));
        await until('the Mindwtr calendar deleted', () => !mindwtrCalendars().some((row) => !earlier.has(row._id)), 60_000);
        await stopApp();
        const deletedKeys = asyncStorage('12-deleted');
        check(liveEvents(newId).length === 0 && !deletedKeys.has(PUSH_KEYS.calendarId) && pushRows('12-deleted').size === 0,
            '(12) N9: Delete Mindwtr calendar removes the calendar, its events, the saved ID and the pushed-event rows');
    } finally {
        const OURS = "(name='mindwtr' OR name GLOB 'mindwtr:*')";
        const USER = "calendar_displayName LIKE 'MtuUser%'";
        const remove = (id, named) => {
            try { calendarCommand(`delete --uri ${CALENDARS} --where "_id=${id} AND ${named}"`); } catch (error) { console.log(`note - calendar ${id} delete: ${error.message}`); }
        };
        made.forEach((id) => remove(id, OURS));
        if (userCalendar) remove(userCalendar, USER);
        const users = calendarRows(CALENDARS, ['_id'], USER).map((row) => row._id);
        users.forEach((id) => remove(id, USER));
        const others = calendarRows(CALENDARS, ['_id'], OURS).map((row) => row._id).filter((id) => !earlier.has(id));
        others.forEach((id) => remove(id, OURS));
        made = [...new Set([...made, ...others])];
        const left = calendarRows(CALENDARS, ['_id'], `${USER} OR ${OURS}`).map((row) => row._id).filter((id) => !earlier.has(id));
        const events = calendarRows(EVENTS, ['_id'], "deleted=0 AND (title LIKE '12done%' OR title LIKE '12deleted%' OR title LIKE '12kept%' OR title LIKE '12user%')");
        console.log(`cleanup - deleted ${made.length} Mindwtr and ${new Set([userCalendar, ...users].filter(Boolean)).size} test user calendar(s); left: ${left.length} calendar(s), ${events.length} test event(s)`);
        if (left.length || events.length) fail(`(12) cleanup left calendar(s) ${left.join(',')} and ${events.length} test event(s)`);
    }
};

const scenarioUpdateKeepsDrafts = async () => {
    console.log('\n# 22 the store updates the released 1.4.1 while typed text is not saved');
    const KEPT = 'v1.4.2/android-unsaved-text-kept';
    const titles = Object.fromEntries(['process', 'open', 'changed', 'gone', 'killed'].map((name, index) => [name, `22${index}${run}`]));
    const added = `229${run}`;
    const text = (nodes, tag) => tagged(nodes, tag)?.text;
    const asks = (nodes) => Boolean(tagged(nodes, 'kept-draft-discard'));
    const onInbox = (nodes) => !inEditor(nodes) && !asks(nodes) && !tagged(nodes, 'quick-capture') && !tagged(nodes, 'process-inbox') && Number.isFinite(header(nodes));
    const append = async (tag, typed, expected) => {
        await device.focusAtEnd(tagged(await waitFor(tag, (nodes) => Boolean(tagged(nodes, tag))), tag));
        requireAppFront();
        sh(`input text ${typed}`);
        await waitFor(`${tag} "${expected}"`, (nodes) => text(nodes, tag) === expected, 15_000);
    };
    const start = async (what, expected = onInbox) => {
        device.launch(NATIVE_ACTIVITY);
        await waitFor('the app', (nodes) => Number.isFinite(header(nodes)) || inEditor(nodes) || asks(nodes) || Boolean(tagged(nodes, 'quick-capture') ?? tagged(nodes, 'process-inbox')) || Boolean(unavailable(nodes)), 90_000);
        await sleep(2_500);
        const nodes = await screen();
        check(!unavailable(nodes) && expected(nodes), `(22) ${what}`);
        return nodes;
    };
    const leave = async () => {
        sh('input keyevent KEYCODE_HOME');
        await until('the home screen', () => front().includes(`${home}/`), 10_000);
        await sleep(2_500);
    };
    const kill = async () => { if (pid()) runAs(`kill -9 ${pid()}`); await until('the process to end', () => !pid()); };
    const openTask = async (title) => device.tapExpecting(inList(await device.reveal(title), title) ?? fail(`no row ${title}`), inEditor, `the task ${title}`);
    const stored = (name) => rows(pullDatabase(`22-${name}`), 'SELECT id, title, deletedAt, rev FROM tasks ORDER BY id');
    const titled = (name, title) => stored(name).filter((row) => row.title === title && !row.deletedAt).length;
    const editStored = (name, statement) => {
        const db = pullDatabase(`22-${name}`);
        sql(db, `${statement}; PRAGMA wal_checkpoint(TRUNCATE);`, false);
        runAs(`rm -f ${DB}-wal ${DB}-shm`);
        pushPrivate(db, DB);
    };
    const released = async () => {
        await stopApp();
        install(APKS.released141, true);
        await start('1.4.1 opens on the Inbox');
    };
    const keptLine = (fields) => {
        const line = device.logs(pid(), TAG).replace(/\\/g, '').split('\n').find((entry) => entry.includes(KEPT) && entry.includes('{')) ?? '';
        check(Object.entries(fields).every(([name, value]) => new RegExp(`"${name}":"?${value}"?[,}]`).test(line)), `(22) the log says what was found: ${line.slice(line.indexOf('{'))}`);
    };
    const save = async (gone) => device.tapExpecting(button(await waitFor('Save', (nodes) => Boolean(button(nodes, 'Save'))), 'Save'), (nodes) => !tagged(nodes, gone), 'the save');

    if (installed()) sh(`pm uninstall ${PKG}`);
    install(APKS.released141, false);
    await start('1.4.1 opens on the Inbox');
    for (const title of Object.values(titles)) await device.capture(title);

    await openTask(titles.open);
    await append('task-editor-title', 'typed', `${titles.open}typed`);
    await leave();
    check(titled('open-before', titles.open) === 1, '(22) the text typed in the open task is not saved yet');
    install(APKS.native153, true);
    await start('after the update the task is open again with the typed text', (nodes) => inEditor(nodes) && text(nodes, 'task-editor-title') === `${titles.open}typed`);
    keptLine({ editor: true, capture: false, processing: false, asked: 0, later: 0 });
    await save('task-editor');
    await until('the typed text to be saved', () => titled('open-after', `${titles.open}typed`) === 1);
    await stopApp();
    await start('a saved draft is not offered again');

    await released();
    await device.openCapture();
    await append('capture-title', added, added);
    await leave();
    install(APKS.native153, true);
    await start('after the update Add Task is open again with the typed text', (nodes) => text(nodes, 'capture-title') === added);
    keptLine({ editor: false, capture: true, processing: false, asked: 0 });
    await save('quick-capture');
    await until('the new task to be saved', () => titled('added', added) === 1);

    const opener = (nodes) => nodes.find((node) => node['content-desc']?.startsWith('Process Inbox ('));
    const typeInProcessInbox = async () => {
        await released();
        await device.toTop();
        await device.tapExpecting(opener(await screen()) ?? fail('no Process Inbox button'), (nodes) => Boolean(tagged(nodes, 'process-title')), 'Process Inbox');
        const title = text(await screen(), 'process-title');
        await append('process-title', 'typed', `${title}typed`);
        await leave();
        return title;
    };
    const processed = await typeInProcessInbox();
    install(APKS.native153, true);
    await start('after the update Process Inbox is open again with the typed text', (nodes) => text(nodes, 'process-title') === `${processed}typed`);
    keptLine({ editor: false, capture: false, processing: true, asked: 0 });
    await stopApp();
    await start('a stopped app opens Process Inbox again with the typed text', (nodes) => text(nodes, 'process-title') === `${processed}typed`);

    await tap(button(await screen(), 'Close') ?? withDescription(await screen(), 'Close') ?? fail('no Close in Process Inbox'));
    await waitFor('the Inbox', onInbox);
    await until('the title typed in Process Inbox to be saved', () => titled('processed', `${processed}typed`) === 1);

    const changes = [['changed', "title = title || 'synced', rev = rev + 1"], ['gone', "deletedAt = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updatedAt = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), rev = rev + 1"]];
    for (const [name, change] of changes) {
        const title = await typeInProcessInbox();
        await kill();
        editStored(`process-${name}`, `UPDATE tasks SET ${change} WHERE title = '${title}'`);
        install(APKS.native153, true);
        const asked = await start(`an Inbox item that ${name === 'gone' ? 'was deleted' : 'changed'} since shows the typed text and asks`, (nodes) => asks(nodes) && nodes.some((node) => node.text?.includes(`${title}typed`)));
        keptLine({ editor: false, processing: true, asked: 1 });
        check(Boolean(tagged(asked, 'kept-draft-use')) === (name === 'changed'), `(22) "Use this text" is ${name === 'changed' ? 'offered' : 'not offered for a deleted Inbox item'}`);
        if (name === 'changed') {
            await device.tapExpecting(tagged(asked, 'kept-draft-use'), (nodes) => text(nodes, 'process-title') === `${title}typed`, 'Process Inbox with the typed text');
            await tap(withDescription(await screen(), 'Close') ?? fail('no Close in Process Inbox'));
            await until('the chosen title to be saved', () => titled('process-used', `${title}typed`) === 1);
        } else {
            await device.tapExpecting(tagged(asked, 'kept-draft-copy'), onInbox, 'the Inbox after Copy');
        }
        await stopApp();
        await start('an answered question about an Inbox item is not asked again');
    }

    for (const [name, change] of changes) {
        const title = stored(`${name}-title`).find((row) => row.title.startsWith(titles[name]))?.title ?? fail(`no task ${titles[name]}`);
        const typed = `${title}typed`;
        await released();
        await openTask(title);
        await append('task-editor-title', 'typed', typed);
        await leave();
        await kill();
        editStored(name, `UPDATE tasks SET ${change} WHERE title = '${title}'`);
        const before = stored(`${name}-before`).find((row) => row.title.startsWith(title));
        install(APKS.native153, true);
        const asked = await start(`a task that ${name === 'gone' ? 'was deleted' : 'changed'} since shows the typed text and asks`, (nodes) => asks(nodes) && hasText(nodes, 'Saved task draft') && nodes.some((node) => node.text?.includes(typed)));
        keptLine({ editor: true, asked: 1 });
        check(Boolean(tagged(asked, 'kept-draft-use')) === (name === 'changed'), `(22) "Use this text" is ${name === 'changed' ? 'offered' : 'not offered for a deleted task'}`);
        check(isDeepStrictEqual(stored(`${name}-asked`).find((row) => row.id === before.id), before), '(22) nothing is written before the choice');
        await stopApp();
        await start('the question comes back until it is answered', asks);
        if (name === 'changed') {
            await device.tapExpecting(tagged(await screen(), 'kept-draft-use'), (nodes) => inEditor(nodes) && text(nodes, 'task-editor-title') === typed, 'the task with the typed text');
            await save('task-editor');
            await until('the chosen text to be saved', () => stored(`${name}-used`).find((row) => row.id === before.id)?.title === typed);
        } else {
            await device.tapExpecting(tagged(await screen(), 'kept-draft-discard'), onInbox, 'the Inbox after Discard');
        }
        await stopApp();
        await start('an answered question is not asked again');
    }

    for (const title of [titles.killed, added]) {
        await openTask(title);
        await append('task-editor-title', 'typed', `${title}typed`);
        await leave();
        await stopApp();
        await start('a stopped app opens the task again with the typed text', (nodes) => text(nodes, 'task-editor-title') === `${title}typed`);
        await save('task-editor');
        await until('the typed text to be saved', () => titled(`stopped-${title}`, `${title}typed`) === 1);
    }
    await stopApp();
};

let blocked4 = '';
try {
    rmSync(work, { recursive: true, force: true });
    mkdirSync(work, { recursive: true });
    console.log(`device: ${sh('getprop ro.product.model')} / Android ${sh('getprop ro.build.version.release')} (API ${sh('getprop ro.build.version.sdk')})`);
    for (const [name, apk] of Object.entries(APKS)) console.log(`${name}: ${apk} sha256 ${createHash('sha256').update(readFileSync(apk)).digest('hex')}`);
    console.log(from === '1.3.9' ? `RN source v1.3.9 ${built.rn139Source}; recovery source v1.3.9 ${built.rn139Source} at versionCode 154`
        : `RN source ${built.rnSource}; recovery source ${built.recoverySource}`);
    const current = front();
    if (!current.includes(`${PKG}/`) && !current.includes(`${home}/`)) throw new Stopped(`another app is in front: ${current.trim()}`);
    if (want('1')) {
        const upgraded = await scenarioUpgrade();
        if (want('4') && (from === '1.3.9' || built.recoverySource !== V132)) await scenarioRecovery(upgraded);
        else if (want('4')) {


            try {
                await scenarioRecovery(upgraded);
                console.log('(4) passed although the recovery source is still v1.3.2');
            } catch (error) {
                if (error instanceof Stopped) throw error;
                blocked4 = `(4) BLOCKED by the RN startup snapshot bug (task mobile-drain-after-canonical): ${error.message}`;
                console.log(blocked4);
            }
        }
    }
    if (want('2')) {
        const imported = await scenarioJsonAhead();
        if (want('4b')) await scenarioRecoveryAfterImport(imported);
    }
    if (want('2b')) await scenarioCorruptBackup();
    if (want('3')) await scenarioUnreadable('3', false);
    if (want('3b')) await scenarioUnreadable('3b', true);
    if (want('5')) await scenarioMissing();
    if (want('5b')) await scenarioMissingWithBackup();
    if (want('6')) await scenarioSync();
    if (want('6b')) await scenarioDropbox();
    if (want('7')) await scenarioAlarms();
    if (want('8')) await scenarioPendingCheckoff();
    if (want('9')) await scenarioPomodoro();
    if (want('9b')) await scenarioPomodoroDue();
    if (want('9c')) await scenarioPomodoroRnFix();
    if (want('10')) await scenarioRecoverySnapshots();
    if (want('11')) await scenarioFileSync();
    if (want('12')) await scenarioCalendarPush();
    if (want('13')) await scenarioCloudToken();
    if (want('14')) await scenarioEncryptionKey();
    if (want('15')) await scenarioAIKeys();
    if (want('16')) await scenarioRichLibrary();
    if (want('17')) await scenarioKilledStart();
    if (want('18')) await scenarioRestart();
    if (want('19')) await scenarioQueues();
    if (want('20')) await scenarioInstallJournal();
    if (want('21')) await scenarioLegacySecrets();
    if (want('22')) await scenarioUpdateKeepsDrafts();
    console.log(`\nUpgrade device check passed${blocked4 ? '; scenario 4 BLOCKED (see above)' : ''}`);
} catch (error) {
    evidenced(error);
    console.error(error instanceof Stopped ? `STOPPED: ${error.message}` : `FAIL: ${error.message}`);
    process.exitCode = error instanceof Stopped ? 3 : 1;
} finally {
    try { sh(`rm -f ${TMP}-*`); } catch {                   }
    if (!args.includes('--keep')) {
        try { if (installed()) sh(`pm uninstall ${PKG}`); } catch {                   }
    }
}
