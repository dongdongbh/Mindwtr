import { execFileSync } from 'node:child_process';
import { createHash, randomInt } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { box, button, check, connect, evidenced, fail, field, inboxCount, Stopped, tab, tabSelected, tagged, withDescription } from './device.mjs';

const [serial, apkArg] = process.argv.slice(2);
if (!serial) {
    console.error('usage: node check-weekly-complete-device.mjs <adb-serial> [apk]');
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
const STAGED = '/data/local/tmp/mindwtr-native-dev-weekly-complete.db';
const DB = 'mindwtr-native-dev.db';
const work = resolve(app, 'android/build/weekly-complete-check');
const coreSrc = resolve(app, '../../packages/core/src');
const { en } = await import(resolve(coreSrc, 'i18n/locales/en.ts'));

const run = `${String(Date.now()).slice(-6)}${String(randomInt(1_000_000)).padStart(6, '0')}`;
const names = { busy: `77${run}1`, idle: `77${run}2`, open: `77${run}3`, done: `77${run}4`, renamed: `77${run}15`, area: `77${run}6` };

const device = connect({ serial, pkg: PKG, uiFile: UI_FILE, adb: adbBin });
const { adbRaw, sh, home, front, requireAppFront, screen, waitFor, tap, tapExpecting } = device;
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
        const busy = await store().addProject(names.busy, '#94a3b8');
        const idle = await store().addProject(names.idle, '#94a3b8');
        if (!busy || !idle) throw new Error('addProject failed');
        for (const [title, projectId, status] of [[names.open, busy.id, 'next'], [names.done, idle.id, 'done']]) {
            const result = await store().addTask(title, { status, projectId });
            if (!result.success) throw new Error('addTask failed: ' + result.error);
        }
        const area = await store().addArea(names.area, { color: '#94a3b8' });
        if (!area) throw new Error('addArea failed');
        await saved();
        out = { busy: busy.id, idle: idle.id, area: area.id };
    } else if (process.env.CHECK_MODE === 'back') {
        const parked = live(store()._allProjects).find((item) => item.title === names.renamed);
        const result = await store().updateProject(parked.id, { title: names.busy, status: 'active' });
        if (!result.success) throw new Error('updateProject failed: ' + result.error);
        await saved();
        out = {};
    } else if (process.env.CHECK_MODE === 'remove') {
        const done = (result) => { if (!result.success) throw new Error('remove failed: ' + result.error); };
        const tasks = live(store()._allTasks).filter((task) => task.title === names.open || task.title === names.done).map((task) => task.id);
        if (tasks.length > 0) { done(await store().batchDeleteTasks(tasks)); done(await store().purgeTasks(tasks)); }
        const projects = live(store()._allProjects).filter((project) => [names.busy, names.idle, names.renamed].includes(project.title)).map((project) => project.id);
        for (const id of projects) { done(await store().deleteProject(id)); done(await store().purgeProject(id)); }
        await saved();
        for (const area of live(store()._allAreas).filter((item) => item.name === names.area)) done(await store().deleteArea(area.id));
        await saved();
        out = { tasks: tasks.length, projects: projects.length };
    } else {
        const project = (title) => live(store()._allProjects).find((item) => item.title === title);
        const status = (title) => project(title)?.status ?? null;
        const weekly = value(host.getWeeklyReview({ checkpoint: JSON.stringify({ step: 'projects', startedAt: new Date().toISOString() }), offset: 0, limit: 100 }));
        const more = value(host.getMoreMenu());
        const task = live(store()._allTasks).find((item) => item.title === names.open);
        out = { renamed: status(names.renamed), idleArea: project(names.idle)?.areaId ?? null, busy: status(names.busy), idle: status(names.idle), openTask: task?.status ?? null, projectsTitle: weekly.step.title, next: weekly.labels.next,
            quickAccess: more.quickAccessView, tiles: Object.fromEntries([...more.primary, ...more.utilities].map((item) => [item.id, item.label])) };
    }
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    db.close();
    console.log(JSON.stringify(out));
`], { encoding: 'utf8', maxBuffer: 64 << 20, env: { ...process.env, CHECK_DB: db, CHECK_MODE: mode, CHECK_NAMES: JSON.stringify(names) } }).trim().split('\n').pop());

const putDatabase = (db) => {
    adbRaw('push', db, STAGED);
    try { runAs(`cp ${STAGED} files/${DB}`); } finally { sh(`rm -f ${STAGED}`); }
    runAs(`rm -f files/${DB}-wal files/${DB}-shm`);
};

const onInbox = (nodes) => !tagged(nodes, 'menu-screen') && tabSelected(nodes, en['tab.inbox']) && Number.isFinite(inboxCount(nodes));
const onReview = (nodes) => Boolean(tagged(nodes, 'review-list'));
const onWeekly = (nodes) => Boolean(tagged(nodes, 'weekly-review')) && Boolean(tagged(nodes, 'review-step-title')?.text);
const stepTitle = (nodes) => tagged(nodes, 'review-step-title')?.text;
const prompt = (nodes) => Boolean(tagged(nodes, 'review-complete-project-prompt'));

let injected = false;
const originalAccelerometer = sh('settings get system accelerometer_rotation');
const originalRotation = sh('settings get system user_rotation');
const originalFontScale = sh('settings get system font_scale');
const restore = async () => {
    for (const [name, value] of [['user_rotation', originalRotation], ['accelerometer_rotation', originalAccelerometer], ['font_scale', originalFontScale]]) {
        try { sh(value === 'null' ? `settings delete system ${name}` : `settings put system ${name} ${value}`); } catch (error) { console.error(`restore ${name}: ${error.message}`); }
    }
    if (!injected) return;
    try {
        const current = front();
        if (!current.includes(`${PKG}/`) && !current.includes(`${home}/`)) throw new Error(`another app is in front: ${current.trim()}`);
        await device.stopApp();
        const db = pullDatabase('remove');
        const removed = core('remove', db);
        putDatabase(db);
        injected = false;
        device.launch(ACTIVITY);
        await waitFor('the Inbox', onInbox, 60_000);
        console.log(`note - removed this run's fixtures: ${removed.tasks} tasks and ${removed.projects} projects deleted forever`);
    } catch (error) {
        console.error(`RESTORE FAILED: this run's fixtures (77${run}…) could not be removed (${error.message}); run check-projects-device.mjs --prune-old`);
        process.exitCode = 1;
    }
};

const openCard = async (title) => {
    const card = (nodes) => withDescription(nodes, title);
    const complete = (current) => tagged(current, `review-complete-project-${seen.ids[title]}`);
    const [x1, , , y2] = box(await device.revealNode(card, `the ${title} project card`));
    requireAppFront();
    sh(`input tap ${x1 + 60} ${y2 - 40}`);
    await sleep(1500);
    await device.revealNode(complete, `${title}'s Complete`, false);
    return waitFor(`${title} expanded`, (current) => Boolean(complete(current)), 15_000);
};
let seen = null;

const openGuide = async () => {
    if (seen.quickAccess === 'review') await tapExpecting(tab(await screen(), en['tab.review']) ?? fail('no Review tab'), onReview, 'the Review tab');
    else {
        let menu = await screen();
        if (!tagged(menu, 'more-sheet')) menu = await tapExpecting(tab(menu, en['tab.menu']) ?? fail('no Menu tab'), (current) => Boolean(tagged(current, 'more-sheet')), 'the More sheet');
        menu = await device.settle(menu);
        await tapExpecting(withDescription(menu, seen.tiles.review) ?? fail('no Review tile'), onReview, 'Review');
    }
    const choices = await tapExpecting(button(await screen(), en['review.startReview']) ?? fail('no Start Review'),
        (current) => Boolean(button(current, en['review.openGuide'])), 'the Start Review choices');
    let nodes = await tapExpecting(button(choices, en['review.openGuide']), onWeekly, 'the Weekly Review');
    for (let steps = 0; steps < 10 && stepTitle(nodes) !== seen.projectsTitle; steps += 1) {
        const shown = stepTitle(nodes);
        nodes = await tapExpecting(withDescription(nodes, seen.next) ?? fail('no Next'), (current) => onWeekly(current) && stepTitle(current) !== shown, 'the next step');
    }
    return nodes;
};

try {
    mkdirSync(work, { recursive: true });
    console.log(`device: ${sh('getprop ro.product.model')} / Android ${sh('getprop ro.build.version.release')} (API ${sh('getprop ro.build.version.sdk')})`);
    console.log(`apk: ${apk}\napk sha256: ${createHash('sha256').update(readFileSync(apk)).digest('hex')}`);
    const beforeInstall = front();
    if (!beforeInstall.includes(`${PKG}/`) && !beforeInstall.includes(`${home}/`)) throw new Stopped(`another app is in front: ${beforeInstall.trim()}`);
    execFileSync(adbBin, ['-s', serial, 'install', '-r', apk], { stdio: 'inherit' });
    device.launch(ACTIVITY);
    requireAppFront();
    await waitFor('the Inbox', onInbox, 60_000);
    await device.stopApp();
    const db = pullDatabase('inject');
    const ids = core('inject', db);
    injected = true;
    putDatabase(db);
    device.launch(ACTIVITY);
    await waitFor('the Inbox', onInbox, 60_000);
    seen = { ...core('read', pullDatabase('read')), ids: { [names.busy]: ids.busy, [names.idle]: ids.idle } };
    check(seen.busy === 'active' && seen.idle === 'active', `two active projects ${names.busy} (an open task) and ${names.idle} (done tasks only) are stored`);

    let nodes = await openGuide();
    check(stepTitle(nodes) === seen.projectsTitle, `the Weekly Review reaches its "${seen.projectsTitle}" step`);

    const openRowMenu = async (id, row) => {
        await tap(await device.revealNode((current) => tagged(current, `review-project-menu-${id}`), "the project's More"));
        const menu = await waitFor('the project menu', (current) => Boolean(tagged(current, 'review-project-menu-sheet')), 15_000);
        await tap(tagged(menu, `review-project-menu-${row}`) ?? fail(`no ${row} in the project menu`));
    };
    const stays = (current) => stepTitle(current) === seen.projectsTitle;
    await openRowMenu(ids.idle, 'area');
    nodes = await waitFor('the areas', (current) => Boolean(tagged(current, 'review-project-area-sheet')), 15_000);
    shoot('row-area');
    await tap(tagged(nodes, `review-project-area-${ids.area}`) ?? fail('no area in the list'));
    nodes = await waitFor('the areas to close', (current) => !tagged(current, 'review-project-area-sheet') && onWeekly(current), 15_000);
    await sleep(1500);
    check(core('read', pullDatabase('row-area')).idleArea === ids.area && stays(nodes), `(c) More > Area moves ${names.idle} to ${names.area} and the review stays on the step (#1459)`);

    for (const [scale, percent] of [['1.0', 100], ['2.0', 200]]) {
        sh(`settings put system font_scale ${scale}`);
        await sleep(2500);
        nodes = await device.revealNode((current) => tagged(current, `review-project-menu-${ids.busy}`), `the project's More at ${percent} % text`).then(screen);
        shoot(`row-text-${percent}`);
        const [nameLeft, nameTop, nameRight, nameBottom] = box(nodes.find((node) => node.text === names.busy) ?? fail(`no project name at ${percent} % text`));
        const [moreLeft, moreTop, , moreBottom] = box(tagged(nodes, `review-project-menu-${ids.busy}`));
        const [cardLeft, , cardRight] = box(withDescription(nodes, names.busy));
        const addTask = nodes.filter((node) => node.text === en['nav.addTask'] && box(node)[3] > nameTop).sort((a, b) => box(a)[1] - box(b)[1])[0] ?? fail(`no Add Task at ${percent} % text`);
        check(nameRight - nameLeft > (cardRight - cardLeft) * 0.7 && nameRight <= moreLeft && moreTop < nameBottom && moreBottom > nameTop && box(addTask)[1] >= nameBottom,
            `(f) at ${percent} % text the project name has the width of the card beside More, and Add Task is below it`);
    }
    sh(`settings put system font_scale ${originalFontScale === 'null' ? '1.0' : originalFontScale}`);
    await waitFor('the step at the first text size', stays, 20_000);

    await openRowMenu(ids.busy, 'rename');
    nodes = await waitFor('the current name', (current) => field(current)?.text === names.busy, 15_000);
    shoot('row-rename');
    await sleep(1000);
    requireAppFront();
    sh(`input text ${names.renamed.slice(names.busy.length)}`);
    nodes = await waitFor('the typed text after the current name', (current) => field(current)?.text === names.renamed, 10_000);
    sh('settings put system accelerometer_rotation 0');
    sh('settings put system user_rotation 1');
    await waitFor('the typed name in landscape', (current) => field(current)?.text === names.renamed, 20_000);
    sh('settings put system user_rotation 0');
    nodes = await waitFor('the typed name in portrait', (current) => field(current)?.text === names.renamed, 20_000);
    await tap(button(nodes, en['common.save']) ?? fail('no Save'));
    nodes = await waitFor('the renamed project', (current) => !field(current) && Boolean(withDescription(current, names.renamed)), 20_000);
    check(core('read', pullDatabase('row-rename')).renamed === 'active' && stays(nodes), `(d) More > Rename stores ${names.renamed}, also after a rotation, and the review stays on the step`);

    await openRowMenu(ids.busy, 'someday');
    nodes = await waitFor('the parked project to leave the step', (current) => onWeekly(current) && !withDescription(current, names.renamed), 20_000);
    check(core('read', pullDatabase('row-someday')).renamed === 'someday' && stays(nodes), `(e) More > Move to Someday parks ${names.renamed} and the review stays on the step`);
    await device.stopApp();
    const again = pullDatabase('row-back');
    core('back', again);
    putDatabase(again);
    device.launch(ACTIVITY);
    await waitFor('the Inbox', onInbox, 60_000);
    nodes = await openGuide();

    nodes = await openCard(names.busy);
    shoot('busy-expanded');
    nodes = await tapExpecting(tagged(nodes, `review-complete-project-${ids.busy}`), prompt, 'the completion prompt');
    shoot('prompt');
    check(nodes.some((node) => node.text === en['projects.completeConfirm']) && nodes.some((node) => node.text === names.busy),
        `(a) Complete on ${names.busy}, which has an open task, asks first with RN's "${en['projects.completeConfirm']}" (RN d32f16947, #1395)`);
    nodes = await tapExpecting(withDescription(nodes, en['common.cancel']) ?? fail('no Cancel'), (current) => !prompt(current), 'the prompt to close');
    check(core('read', pullDatabase('cancelled')).busy === 'active', '(a) Cancel closes the prompt and leaves the project active');
    nodes = await tapExpecting(tagged(nodes, `review-complete-project-${ids.busy}`) ?? fail('no Complete'), prompt, 'the completion prompt again');
    check(!withDescription(nodes, `${en['task.aria.openProject'].replace('{{name}}', names.busy)}`) && !tagged(nodes, `review-complete-project-${ids.busy}`),
        '(a) while the prompt is open, the Weekly Review behind it is hidden from accessibility, as RN\'s modal hides it');
    sh('settings put system accelerometer_rotation 0');
    sh('settings put system user_rotation 1');
    await waitFor('the prompt in landscape', prompt, 20_000);
    sh('settings put system user_rotation 0');
    nodes = await waitFor('the prompt in portrait', prompt, 20_000);
    check(true, '(a) the prompt stays open across a rotation');
    await tap(withDescription(nodes, en['projects.complete']) ?? fail('no Complete in the prompt'));
    nodes = await waitFor(`${names.busy} to leave the step`, (current) => !prompt(current) && !withDescription(current, names.busy), 20_000);
    const completed = core('read', pullDatabase('busy-done'));
    check(completed.busy === 'archived' && completed.openTask === 'done' && stepTitle(nodes) === seen.projectsTitle,
        `(a) the prompt's Complete stores ${names.busy} as completed and its open task ${names.open} as done, and the review stays on "${seen.projectsTitle}"`);

    nodes = await openCard(names.idle);
    await tap(tagged(nodes, `review-complete-project-${ids.idle}`));
    nodes = await waitFor(`${names.idle} to leave the step`, (current) => !withDescription(current, names.idle), 20_000);
    check(!prompt(nodes) && core('read', pullDatabase('idle-done')).idle === 'archived' && stepTitle(nodes) === seen.projectsTitle,
        `(b) Complete on ${names.idle}, which has only done tasks, completes it without asking and stays on "${seen.projectsTitle}"`);
    shoot('after');
    sh('input keyevent KEYCODE_BACK');
    await sleep(1000);
    console.log('Weekly Review Complete device check passed');
} catch (error) {
    evidenced(error);
    console.error(error instanceof Stopped ? `STOPPED: ${error.message}` : `FAIL: ${error.message}`);
    process.exitCode = error instanceof Stopped ? 3 : 1;
} finally {
    await restore();
}
