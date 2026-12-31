import { execFileSync } from 'node:child_process';
import { createHash, randomInt } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { button, check, chipOn, connect, evidenced, fail, inboxCount, projectTitled, Stopped, tab, tabSelected, tagged, withDescription } from './device.mjs';

const [serial, apkArg] = process.argv.slice(2);
if (!serial) {
    console.error('usage: node check-inbox-project-visit-device.mjs <adb-serial> [apk]');
    process.exit(2);
}
const app = resolve(import.meta.dirname, '..');
const apk = apkArg ?? resolve(app, 'android/app/build/outputs/apk/play/debug/app-play-debug.apk');
const adbBin = process.env.ADB ?? '/home/dd/Android/Sdk/platform-tools/adb';
const aapt2 = process.env.AAPT2 ?? '/home/dd/Android/Sdk/build-tools/36.1.0/aapt2';
const PKG = 'tech.dongdongbh.mindwtr.nativeclient.dev';
const apkPackage = execFileSync(aapt2, ['dump', 'packagename', apk], { encoding: 'utf8' }).trim();
if (apkPackage !== PKG) {
    console.error(`REFUSED: ${apk} is package "${apkPackage}", not ${PKG}`);
    process.exit(2);
}
const ACTIVITY = `${PKG}/${PKG}.MainActivity`;
const UI_FILE = '/data/local/tmp/mindwtr-native-dev-ui.xml';
const STAGED = '/data/local/tmp/mindwtr-native-dev-inbox-project-visit.db';
const DB = 'mindwtr-native-dev.db';
const work = resolve(app, 'android/build/inbox-project-visit-check');
const coreSrc = resolve(app, '../../packages/core/src');
const { en } = await import(resolve(coreSrc, 'i18n/locales/en.ts'));

const run = `${String(Date.now()).slice(-6)}${String(randomInt(1_000_000)).padStart(6, '0')}`;
const names = { project: `76${run}1`, section: `76${run}2`, sibling: `76${run}3`, item: `76${run}4` };
const TYPED = '9';

const device = connect({ serial, pkg: PKG, uiFile: UI_FILE, adb: adbBin });
const { adbRaw, sh, home, front, pid, requireAppFront, screen, waitFor, tapExpecting } = device;
const TAG = 'MindwtrNativeDev';
const runAs = (command) => sh(`run-as ${PKG} ${command}`);
const shoot = (name) => writeFileSync(resolve(work, `${name}.png`), adbRaw('exec-out', 'screencap', '-p'));

const pullDatabase = (name) => {
    const dir = resolve(work, name);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const present = runAs('ls files').split(/\s+/);
    for (const suffix of ['', '-wal', '-shm']) if (present.includes(`${DB}${suffix}`)) device.pull(`files/${DB}${suffix}`, resolve(dir, `${DB}${suffix}`));
    return resolve(dir, DB);
};

const core = (mode, db) => JSON.parse(execFileSync('bun', ['-e', `
    import { Database } from 'bun:sqlite';
    import { SqliteAdapter, createNativeHostContract, flushPendingSave, setStorageAdapter, useTaskStore } from '${coreSrc}/index.ts';
    const db = new Database(process.env.CHECK_DB);
    setStorageAdapter(new SqliteAdapter({
        run: async (sql, params = []) => { db.query(sql).run(...params); },
        all: async (sql, params = []) => db.query(sql).all(...params),
        get: async (sql, params = []) => db.query(sql).get(...params) ?? undefined,
        exec: async (sql) => { db.exec(sql); },
    }));
    const host = createNativeHostContract();
    if (!(await host.setLanguage({ storedLanguage: 'en', systemLocale: null })).ok) throw new Error('language');
    const ready = await host.activate({ writeSafetyReady: true });
    if (!ready.ok) throw new Error(ready.error.message);
    const value = (result) => { if (!result.ok) throw new Error(result.error.code + ': ' + result.error.message); return result.value; };
    const names = JSON.parse(process.env.CHECK_NAMES);
    const store = () => useTaskStore.getState();
    const live = (items) => items.filter((item) => !item.deletedAt);
    const saved = async () => { await flushPendingSave(); if (store().persistenceFailure) throw new Error('save failed: ' + store().persistenceFailure.message); };
    let out;
    if (process.env.CHECK_MODE === 'inject') {
        const project = await store().addProject(names.project, '#94a3b8');
        if (!project) throw new Error('addProject failed');
        const section = await store().addSection(project.id, names.section);
        if (!section) throw new Error('addSection failed');
        for (const [title, fields] of [[names.sibling, { status: 'next', projectId: project.id }], [names.item, { status: 'inbox' }]]) {
            const result = await store().addTask(title, fields);
            if (!result.success) throw new Error('addTask failed: ' + result.error);
        }
        await saved();
        out = { project: project.id };
    } else if (process.env.CHECK_MODE === 'remove') {
        const done = (result) => { if (!result.success) throw new Error('remove failed: ' + result.error); };
        const own = [names.sibling, names.item, names.item + names.typed];
        const tasks = store()._allTasks.filter((task) => own.includes(task.title) && !task.purgedAt).map((task) => task.id);
        const alive = live(store()._allTasks).filter((task) => tasks.includes(task.id)).map((task) => task.id);
        if (alive.length > 0) done(await store().batchDeleteTasks(alive));
        if (tasks.length > 0) done(await store().purgeTasks(tasks));
        const projects = store()._allProjects.filter((project) => project.title === names.project && !project.purgedAt);
        for (const project of projects) { if (!project.deletedAt) done(await store().deleteProject(project.id)); done(await store().purgeProject(project.id)); }
        await saved();
        out = { tasks: tasks.length, projects: projects.length };
    } else {
        const project = store()._allProjects.find((item) => item.title === names.project);
        out = { projectDeleted: Boolean(project?.deletedAt), projectStatus: project?.status ?? null, inbox: value(host.getInboxWindow({ offset: 0, limit: 1 })).total };
    }
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    db.close();
    console.log(JSON.stringify(out));
`], { encoding: 'utf8', maxBuffer: 64 << 20, env: { ...process.env, CHECK_DB: db, CHECK_MODE: mode, CHECK_NAMES: JSON.stringify({ ...names, typed: TYPED }) } }).trim().split('\n').pop());

const putDatabase = (db) => {
    adbRaw('push', db, STAGED);
    try { runAs(`cp ${STAGED} files/${DB}`); } finally { sh(`rm -f ${STAGED}`); }
    runAs(`rm -f files/${DB}-wal files/${DB}-shm`);
};

const onInbox = (nodes) => !tagged(nodes, 'process-inbox') && !tagged(nodes, 'menu-screen') && tabSelected(nodes, en['tab.inbox']) && Number.isFinite(inboxCount(nodes));
const inProcess = (nodes) => Boolean(tagged(nodes, 'process-inbox'));
const itemTitle = (nodes) => tagged(nodes, 'process-title')?.text;
const onProject = (nodes) => projectTitled(nodes, names.project);
const unavailable = (nodes) => tagged(nodes, 'process-inbox-project-unavailable')?.text === en['process.projectUnavailable'];
const openLabel = en['task.aria.openProject'].replace('{{name}}', names.project);
const link = (nodes) => withDescription(nodes, openLabel);
const chosen = (nodes, label, value) => chipOn(nodes, `${label}: ${value}`) || chipOn(nodes, `${label}: ✓ ${value}`);
const PROGRESS = /^\d+\/\d+ /;
const onScreen = (nodes) => nodes.filter((node) => node.package === PKG && (node.text || node['content-desc']) && !PROGRESS.test(node.text ?? '')).map((node) => [node.bounds, node.text, node['content-desc']].join(' ')).join('\n');
const visits = (outcome) => device.logs(pid(), TAG).replace(/\\/g, '').split('\n')
    .filter((line) => line.includes('Process Inbox project visit ended') && line.includes(`"outcome":"${outcome}"`)).length;
const press = (key) => { requireAppFront(); sh(`input keyevent ${key}`); };

let injected = false;
const originalAccelerometer = sh('settings get system accelerometer_rotation');
const originalRotation = sh('settings get system user_rotation');
const restore = async () => {
    for (const [name, value] of [['user_rotation', originalRotation], ['accelerometer_rotation', originalAccelerometer]]) {
        try { sh(value === 'null' ? `settings delete system ${name}` : `settings put system ${name} ${value}`); } catch (error) { console.error(`restore ${name}: ${error.message}`); }
    }
    if (!injected) return;
    try {
        const current = front();
        if (!current.includes(`${PKG}/`) && !current.includes(`${home}/`)) throw new Error(`another app is in front: ${current.trim()}`);
        const nodes = await screen();
        if (inProcess(nodes)) {
            const after = await tapExpecting(withDescription(nodes, en['common.close']), (now) => !inProcess(now) || Boolean(button(now, en['common.discard'])), 'Process Inbox closed');
            if (button(after, en['common.discard'])) await tapExpecting(button(after, en['common.discard']), (now) => !inProcess(now), 'the typed choices discarded');
            await sleep(1500);
        }
        await device.stopApp();
        const db = pullDatabase('remove');
        const removed = core('remove', db);
        putDatabase(db);
        injected = false;
        device.launch(ACTIVITY);
        const draft = (nodes) => tagged(nodes, 'kept-draft-discard') && nodes.some((node) => node.text?.includes(`${names.item}${TYPED}`));
        const opened = await waitFor('the Inbox', (nodes) => draft(nodes) || onInbox(nodes), 60_000);
        if (draft(opened)) await tapExpecting(tagged(opened, 'kept-draft-discard'), onInbox, 'the Inbox without this run\'s draft');
        console.log(`note - removed this run's fixtures: ${removed.tasks} tasks and ${removed.projects} projects deleted forever`);
    } catch (error) {
        console.error(`RESTORE FAILED: this run's fixtures (76${run}…) could not be removed: ${error.message}`);
        process.exitCode = 1;
    }
};

const openInbox = async () => tapExpecting((await screen()).find((node) => node['content-desc']?.startsWith(`${en['inbox.processButton']} (`)) ?? fail('no Process Inbox button'), inProcess, 'Process Inbox');
const visit = async () => {
    await device.revealNode(link, 'the Open project link', false);
    await sleep(600);
    const before = onScreen(await screen());
    await tapExpecting(link(await screen()), onProject, 'the project');
    return before;
};
const same = async (before, label) => {
    let now = '';
    for (const end = Date.now() + 15_000; now !== before && Date.now() < end; await sleep(300)) now = onScreen(await screen());
    if (now !== before) fail(`${label}: the screen changed\nbefore:\n${before}\nnow:\n${now}`);
    check(true, `${label}: the same item, scroll position, title, date, project and section`);
};
const killInBackground = async () => {
    const processId = pid();
    press('KEYCODE_HOME');
    await waitFor('home screen', () => front().includes(`${home}/`), 10_000);
    await sleep(1500);
    sh(`run-as ${PKG} kill -9 ${processId}`);
    await waitFor('process death', () => pid() !== processId, 10_000);
};
const projectAction = async (label, expected, description) => {
    await tapExpecting(withDescription(await screen(), en['projects.actionsLabel']) ?? fail('no project Actions'), (nodes) => Boolean(button(nodes, label)), 'the project actions');
    return tapExpecting(button(await screen(), label), expected, description);
};

try {
    mkdirSync(work, { recursive: true });
    console.log(`device: ${sh('getprop ro.product.model')} / Android ${sh('getprop ro.build.version.release')} (API ${sh('getprop ro.build.version.sdk')})`);
    console.log(`apk: ${apk}\napk sha256: ${createHash('sha256').update(readFileSync(apk)).digest('hex')}`);
    const inFront = front();
    if (!inFront.includes(`${PKG}/`) && !inFront.includes(`${home}/`)) throw new Stopped(`another app is in front: ${inFront.trim()}`);
    execFileSync(adbBin, ['-s', serial, 'install', '-r', apk], { stdio: 'inherit' });
    device.launch(ACTIVITY);
    await waitFor('the Inbox', onInbox, 60_000);
    sh('settings put system accelerometer_rotation 0');
    sh('settings put system user_rotation 0');
    await device.stopApp();
    const db = pullDatabase('inject');
    core('inject', db);
    putDatabase(db);
    injected = true;
    device.launch(ACTIVITY);
    await waitFor('the Inbox with the fixtures', onInbox, 60_000);

    let nodes = await openInbox();
    if (withDescription(nodes, en['process.modeGuided'])) nodes = await tapExpecting(withDescription(nodes, en['process.modeGuided']), (now) => Boolean(withDescription(now, en['process.modeQuick'])), 'guided mode');
    for (let skipped = 0; itemTitle(nodes) !== names.item; skipped += 1) {
        const shown = itemTitle(nodes);
        if (skipped === 60 || !inProcess(nodes)) fail('this run\'s item is not among the first 60 Inbox items');
        nodes = await tapExpecting(withDescription(nodes, en['inbox.skip']) ?? fail('no Skip'), (now) => !inProcess(now) || itemTitle(now) !== shown, 'the next item');
    }
    await device.focusAtEnd(tagged(nodes, 'process-title'));
    requireAppFront();
    sh(`input text ${TYPED}`);
    await waitFor('the typed title', (now) => itemTitle(now) === `${names.item}${TYPED}`);
    if (/mInputShown=true/.test(sh('dumpsys input_method'))) { press('KEYCODE_BACK'); await sleep(600); }
    const tomorrow = `${en['taskEdit.startDateLabel']}: ${en['quickDate.tomorrow']}`;
    nodes = await tapExpecting(withDescription(await screen(), en['process.later']) ?? fail('no Start later'), (now) => Boolean(withDescription(now, tomorrow)), 'the start date step');
    await tapExpecting(withDescription(nodes, tomorrow), (now) => Boolean(withDescription(now, `${en['taskEdit.startDateLabel']}: ${en['common.clear']}`)), 'the start date');
    const project = `${en['taskEdit.projectLabel']}: ${names.project}`;
    const section = `${en['taskEdit.sectionLabel']}: ${names.section}`;
    const chooseProject = async () => {
        await tapExpecting(await device.revealNode((now) => withDescription(now, project), 'the project choice', false), (now) => Boolean(link(now)), 'the chosen project');
        await tapExpecting(await device.revealNode((now) => withDescription(now, section), 'the section choice', false), (now) => chosen(now, en['taskEdit.sectionLabel'], names.section), 'the chosen section');
    };
    await chooseProject();

    let before = await visit();
    await tapExpecting(withDescription(await screen(), en['common.back']) ?? fail('no Back on the project'), inProcess, 'Process Inbox');
    await same(before, '(a) the Back arrow');
    before = await visit();
    press('KEYCODE_BACK');
    await same(before, '(b) the system Back');
    check(visits('returned') === 2, '(b) the log has "Process Inbox project visit ended" with returned for both visits');

    before = await visit();
    sh('settings put system user_rotation 1');
    await waitFor('the project in landscape', (now) => onProject(now) && Number(now[0].bounds.match(/\d+/g)[2]) > Number(now[0].bounds.match(/\d+/g)[3]), 20_000);
    sh('settings put system user_rotation 0');
    await waitFor('the project in portrait', (now) => onProject(now) && Number(now[0].bounds.match(/\d+/g)[2]) < Number(now[0].bounds.match(/\d+/g)[3]), 20_000);
    press('KEYCODE_BACK');
    await same(before, '(c) a rotation there and back while the project is open');

    before = await visit();
    await killInBackground();
    device.launch(ACTIVITY);
    await waitFor('the project after process death', onProject, 60_000);
    press('KEYCODE_BACK');
    await same(before, '(d) process death while the project is open');

    before = await visit();
    sh(`am start -W -a android.intent.action.VIEW -d 'mindwtr-native-dev:///focus' ${PKG}`);
    nodes = await waitFor('Focus from a link', (now) => tabSelected(now, en['tab.next']), 20_000);
    await tapExpecting(tab(nodes, en['tab.inbox']) ?? fail('no Inbox tab'), onInbox, 'the Inbox');
    await openInbox();
    await same(before, '(e) leaving through a link, then Process Inbox');

    await visit();
    nodes = await projectAction(en['common.delete'], (now) => Boolean(button(now, en['common.cancel'])), 'the delete question');
    const confirm = nodes.filter((node) => node['content-desc'] === en['common.delete'] || node.text === en['common.delete']).pop();
    await device.tap(confirm);
    await sleep(800);
    nodes = await screen();
    const undo = button(nodes, en['common.undo']);
    if (undo) await device.tap(undo);
    check(inProcess(nodes) && unavailable(nodes) && Boolean(undo), '(f) Delete shows Process Inbox again while its notice can still be undone');
    check(itemTitle(nodes) === undefined || itemTitle(nodes) === `${names.item}${TYPED}`, '(f) Delete returns to the item with Undo and the line that the project is no longer available');
    await sleep(1500);
    check(!core('read', pullDatabase('undo')).projectDeleted, '(f) Undo restores the project');
    nodes = await screen();
    check(!unavailable(nodes) && Boolean(link(nodes)) && chosen(nodes, en['taskEdit.projectLabel'], names.project), '(f) Undo takes the line away and chooses the project again without a tap');
    await device.revealNode((now) => withDescription(now, section), 'the section after Undo', false);
    check(chosen(await screen(), en['taskEdit.sectionLabel'], names.section), '(f) the section is chosen again too');
    await device.revealNode((now) => tagged(now, 'process-title'), 'the title after Undo');
    check(itemTitle(await screen()) === `${names.item}${TYPED}`, '(f) the typed title is still there after Undo');
    check(visits('project-closed') === 1, '(f) the log has "Process Inbox project visit ended" with project-closed');

    await visit();
    await projectAction(en['projects.complete'], (now) => onProject(now) && !button(now, en['projects.complete']), 'the completed project');
    press('KEYCODE_BACK');
    nodes = await waitFor('the line about the completed project', (now) => inProcess(now) && unavailable(now), 15_000);
    check(chosen(nodes, en['taskEdit.projectLabel'], en['inbox.noProject']), '(g) a project completed during the visit is no longer chosen, and the line says so');
    nodes = await device.revealNode((now) => tagged(now, 'process-title'), 'the title');
    check(itemTitle(await screen()) === `${names.item}${TYPED}`, '(g) the typed title is still there');
    check(Boolean(withDescription(await screen(), `${en['taskEdit.startDateLabel']}: ${en['common.clear']}`)), '(g) the start date is still there');
    console.log('Inbox project visit device check passed');
} catch (error) {
    try { shoot('failure'); } catch (failure) { console.error(`failure picture: ${failure.message}`); }
    evidenced(error);
    console.error(error instanceof Stopped ? `STOPPED: ${error.message}` : `FAIL: ${error.message}`);
    process.exitCode = error instanceof Stopped ? 3 : 1;
} finally {
    await restore();
}
