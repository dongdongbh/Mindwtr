import { execFileSync } from 'node:child_process';
import { createHash, randomInt } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { cleanupOnExit } from './check-net-device.mjs';
import { box, button, check, connect, evidenced, fail, field, inEditor, linesAfter, logStamp, owedRetry, projectTitled, Stopped, tab, tagged, taskRow, withDescription } from './device.mjs';

const [serial, apkArg] = process.argv.slice(2);
if (!serial) {
    console.error('usage: node check-waiting-steps-device.mjs <adb-serial> [apk]');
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
const WIDE_DENSITY = 220;
const { en } = await import(resolve(app, '../../packages/core/src/i18n/locales/en.ts'));
const run = `${String(Date.now()).slice(-6)}${String(randomInt(10_000)).padStart(4, '0')}`;
const work = resolve(app, 'android/build/waiting-steps-check');

const device = connect({ serial, pkg: PKG, uiFile: '/data/local/tmp/mindwtr-native-dev-ui.xml', adb: adbBin });
const { sh, home, front, requireAppFront, pid, screen, waitFor, tap, tapExpecting } = device;
const densityBefore = /Override density: (\d+)/.exec(sh('wm density'))?.[1];
const restoreDensity = () => sh(densityBefore ? `wm density ${densityBefore}` : 'wm density reset');
const failCommits = (on) => sh(`setprop debug.mindwtr.native.fail_commit '${on ? '1' : ''}'`);
const TOAST_TIMEOUT = 'secure accessibility_interactive_ui_timeout_ms';
const toastTimeoutBefore = sh(`settings get ${TOAST_TIMEOUT}`);
const restoreToastTimeout = () => sh(/^\d+$/.test(toastTimeoutBefore) ? `settings put ${TOAST_TIMEOUT} ${toastTimeoutBefore}` : `settings delete ${TOAST_TIMEOUT}`);
const cleanup = cleanupOnExit([() => failCommits(false), restoreDensity, restoreToastTimeout, () => sh(`am force-stop ${PKG}`)]);

const tasks = (title, where = 'deletedAt IS NULL') => {
    rmSync(work, { recursive: true, force: true });
    mkdirSync(work, { recursive: true });
    const present = sh(`run-as ${PKG} ls files`).split(/\s+/);
    for (const suffix of ['', '-wal', '-shm']) {
        const name = `mindwtr-native-dev.db${suffix}`;
        if (present.includes(name)) device.pull(`files/${name}`, resolve(work, name));
    }
    const rows = execFileSync('sqlite3', ['-json', resolve(work, 'mindwtr-native-dev.db'),
        `SELECT id, title, status, projectId, checklist FROM tasks WHERE title = '${title}' AND ${where}`], { encoding: 'utf8' });
    return rows.trim() ? JSON.parse(rows) : [];
};
const stored = async (what, title, holds, count = 1) => {
    for (let wait = 0; wait < 30; wait += 1) {
        const rows = tasks(title);
        if (rows.length === count && rows.every(holds)) return check(true, what);
        await sleep(700);
    }
    return fail(`${what}: stored ${JSON.stringify(tasks(title))}`);
};

const logs = () => device.logs(pid(), 'MindwtrNativeDev');
let stamp = '';
const mark = () => { stamp = logStamp(logs()); };
const logged = (...parts) => linesAfter(logs().replace(/\\/g, ''), stamp).some((line) => parts.every((part) => line.includes(part)));
const AFTER_SAVE = 'releaseCheck=v1.4.1/android-after-save-action';

const hasError = (nodes) => nodes.some((node) => node.text?.includes('Injected commit failure'));
const menuOpen = (nodes) => Boolean(tagged(nodes, 'editor-menu'));
const onList = (nodes) => !inEditor(nodes) && !menuOpen(nodes) && Boolean(tab(nodes, 'Inbox'));
const titleField = (nodes) => tagged(nodes, 'task-editor-title') ?? field(nodes);
const shows = (title) => (nodes) => inEditor(nodes) && !menuOpen(nodes) && titleField(nodes)?.text === title;

const toInbox = async () => {
    for (let step = 0; step < 6; step += 1) {
        const nodes = await screen();
        if (onList(nodes) && tab(nodes, 'Inbox')?.selected === 'true' && !tagged(nodes, 'project-actions-menu-button')) return nodes;
        requireAppFront();
        if (tab(nodes, 'Inbox') && !inEditor(nodes)) await tap(tab(nodes, 'Inbox'));
        else sh('input keyevent KEYCODE_BACK');
        await sleep(1200);
    }
    return fail('the Inbox did not come back');
};
const hideKeyboard = async () => {
    if (!/mInputShown=true/.test(sh('dumpsys input_method'))) return;
    requireAppFront();
    sh('input keyevent KEYCODE_BACK');
    await sleep(600);
};
const openRow = async (title) => {
    const row = taskRow(await device.reveal(title), title) ?? fail(`no row ${title}`);
    return tapExpecting(row, shows(title), `the task ${title}`);
};
const typeOne = async (title, letter) => {
    await device.focusAtEnd(titleField(await screen()) ?? fail('no title field'));
    requireAppFront();
    sh(`input text ${letter}`);
    await waitFor(`the title ${title}${letter}`, (nodes) => titleField(nodes)?.text === `${title}${letter}`, 15_000);
    await hideKeyboard();
    return `${title}${letter}`;
};
const pickMenu = async (label, expected, what) => {
    const nodes = await tapExpecting(tagged(await screen(), 'editor-more') ?? fail('no More button'), menuOpen, 'the task menu');
    return tapExpecting(withDescription(nodes, label) ?? fail(`no ${label} in the menu`), expected, what);
};
const promptSave = (nodes) => {
    const heading = nodes.find((node) => node.text === en['taskEdit.discardChanges']);
    return heading && nodes.filter((node) => (node.text === en['common.save'] || node['content-desc'] === en['common.save']) && box(node)[1] > box(heading)[3]).at(-1);
};
const pickLink = async (project, expected, what) => {
    const row = await device.revealNode((nodes) => tagged(nodes, 'editor-row-destination'), 'Destination row');
    const [x1, y1, x2, y2] = box(row);
    const at = `${Math.round((x1 + x2) / 2)} ${Math.round((y1 + y2) / 2)}`;
    requireAppFront();
    sh(`input swipe ${at} ${at} 900`);
    const label = en['task.aria.openProject'].replace('{{name}}', project);
    const item = (nodes) => nodes.find((node) => node.text === label);
    const prompt = await tapExpecting(item(await waitFor('the Open project item', (nodes) => Boolean(item(nodes)), 10_000)), (nodes) => Boolean(promptSave(nodes)), 'the prompt with Save');
    return tapExpecting(promptSave(prompt), expected, what);
};
const back = async (expected, what) => {
    requireAppFront();
    sh('input keyevent KEYCODE_BACK');
    return tapExpecting(promptSave(await waitFor('the prompt with Save', (nodes) => Boolean(promptSave(nodes)), 10_000)), expected, what);
};
const inProject = (title) => (nodes) => projectTitled(nodes, title) && !menuOpen(nodes);
const retry = async (expected, what) => {
    failCommits(false);
    return tapExpecting(owedRetry(await waitFor('Try again', (nodes) => Boolean(owedRetry(nodes)), 10_000)), expected, what);
};
const newTask = async (digit) => {
    await toInbox();
    const title = `9${run}${digit}`;
    await device.capture(title);
    await toInbox();
    return title;
};

const steps = async (wide, digit) => {
    const where = wide ? 'wide' : 'narrow';
    const other = wide ? await newTask(`${digit}0`) : null;

    for (const refused of [false, true]) {
        const label = (what) => `${where}, ${refused ? 'refused save then Try again' : 'save'}: ${what}`;
        const kept = (title) => (nodes) => shows(title)(nodes) && hasError(nodes);
        const step = async (title, act, done) => {
            mark();
            if (!refused) return act(done, label('the step'));
            failCommits(true);
            await act(kept(title), label('the refused save keeps the task open with its text'));
            check(!logged(AFTER_SAVE), label('no step ran before its save worked'));
            return retry(done, label('Try again'));
        };
        const base = refused ? 6 : 1;

        const original = await newTask(`${digit}${base + 4}`);
        await openRow(original);
        const copied = await typeOne(original, 'g');
        await step(copied, (done, what) => pickMenu(en['taskEdit.duplicateTask'], done, what), (nodes) => shows(copied)(nodes) && !hasError(nodes));
        await stored(label('Duplicate saved the title first, so the task and its copy both have it'), copied, () => true, 2);
        check(logged(AFTER_SAVE, 'action=duplicate'), label('the log shows action=duplicate'));

        const project = await newTask(`${digit}${base}`);
        await openRow(project);
        const promoted = await typeOne(project, 'a');
        await step(promoted, (done, what) => pickMenu(en['task.createProjectFromTask'], done, what), inProject(promoted));
        await stored(label('Create project saved the title and moved the task'), promoted, (row) => Boolean(row.projectId));
        check(logged(AFTER_SAVE, 'action=promote'), label('the log shows action=promote'));

        await tapExpecting(taskRow(await device.reveal(promoted), promoted) ?? fail('no task in the project'), shows(promoted), 'the task in its project');
        const linked = await typeOne(promoted, 'b');
        await step(linked, (done, what) => pickLink(promoted, done, what), (nodes) => inProject(promoted)(nodes) && !shows(linked)(nodes));
        await stored(label('the link saved the title first'), linked, () => true);
        check(logged(AFTER_SAVE, 'action=link'), label('the log shows action=link'));

        const doneTask = await newTask(`${digit}${base + 1}`);
        await openRow(doneTask);
        const finished = await typeOne(doneTask, 'c');
        await step(finished, async (done, what) => tapExpecting(await waitFor('the circle', (nodes) => Boolean(tagged(nodes, 'task-preview-mark-done')), 10_000)
            .then((nodes) => tagged(nodes, 'task-preview-mark-done')), done, what), (nodes) => !shows(finished)(nodes));
        await stored(label('Done saved the title and completed the task'), finished, (row) => row.status === 'done');
        check(logged(AFTER_SAVE, 'action=complete'), label('the log shows action=complete'));

        const dropped = await newTask(`${digit}${base + 14}`);
        await openRow(dropped);
        const deleted = await typeOne(dropped, 'h');
        const undo = (nodes) => button(nodes, en['common.undo']);
        sh(`settings put ${TOAST_TIMEOUT} 30000`);
        const gone = await step(deleted, (done, what) => pickMenu(en['common.delete'], done, what), (nodes) => !shows(deleted)(nodes) && Boolean(undo(nodes)));
        await tap(undo(gone));
        restoreToastTimeout();
        check(tasks(deleted, 'TRUE').length === 1, label('Delete saved the typed title first'));
        await stored(label('Undo brings the deleted task back with the typed title'), deleted, () => true);
        check(logged(AFTER_SAVE, 'action=delete'), label('the log shows action=delete'));

        const left = await newTask(`${digit}${base + 2}`);
        await openRow(left);
        const saved = await typeOne(left, 'd');
        await step(saved, back, (nodes) => (wide && refused ? shows(saved)(nodes) && !hasError(nodes) : !shows(saved)(nodes)));
        await stored(label('Back and Save kept the title'), saved, () => true);

        if (!wide) continue;
        const starred = await newTask(`${digit}${base + 3}`);
        await openRow(starred);
        const changed = await typeOne(starred, 'e');
        const row = async (title) => taskRow(await device.reveal(title), title) ?? fail(`no row ${title}`);
        mark();
        failCommits(refused);
        await tapExpecting(await row(other), refused ? kept(changed) : shows(other), label('a tap on another row'));
        if (refused) await retry((nodes) => !hasError(nodes), label('Try again after another row'));
        await stored(label('another row saved the title first'), changed, () => true);
        check(logged('v1.4.1/android-pane-settle', '"goal":"keep"', `"outcome":"${refused ? 'refused' : 'saved'}"`), label('the log shows the settle of the open task'));
    }

    const cancelled = await newTask(`${digit}12`);
    await openRow(cancelled);
    const add = await device.revealNode((nodes) => tagged(nodes, 'view-checklist-add'), 'the Add Item line');
    await device.focusAtEnd(add);
    requireAppFront();
    sh('input text half');
    await waitFor('the typed item', (nodes) => tagged(nodes, 'view-checklist-add')?.text === 'half', 15_000);
    await hideKeyboard();
    await pickMenu(en['task.cancel'], (nodes) => !shows(cancelled)(nodes), `${where}: Cancel task`);
    await stored(`${where}: Cancel task kept the checklist item that was still in the Add Item line`, cancelled,
        (row) => row.status === 'archived' && JSON.parse(row.checklist ?? '[]').some((item) => item.title === 'half'));

    const title = await newTask(`${digit}11`);
    await openRow(title);
    const typed = await typeOne(title, 'f');
    mark();
    failCommits(true);
    await pickMenu(en['task.createProjectFromTask'], (nodes) => shows(typed)(nodes) && hasError(nodes), 'the refused save');
    const failedPid = pid();
    sh('input keyevent KEYCODE_HOME');
    await waitFor('the home screen', () => front().includes(`${home}/`), 10_000);
    await sleep(2000);
    sh(`run-as ${PKG} kill -9 ${failedPid}`);
    for (let wait = 0; wait < 20 && pid() === failedPid; wait += 1) await sleep(500);
    device.launch(ACTIVITY);
    const waiting = await waitFor('a start that still owes the save', (nodes) => Boolean(owedRetry(nodes)), 60_000);
    check(pid() !== failedPid && !logged(AFTER_SAVE), `${where}: after a restart the save is still owed and no step ran`);
    failCommits(false);
    await tapExpecting(owedRetry(waiting), inProject(typed), `${where}: after a restart Try again saves the task and then creates its project`, 60_000);
    await stored(`${where}: the project was created once, after the save`, typed, (row) => Boolean(row.projectId));
};

try {
    console.log(`device: ${sh('getprop ro.product.model')} / Android ${sh('getprop ro.build.version.release')} (API ${sh('getprop ro.build.version.sdk')})`);
    console.log(`apk: ${apk}\napk sha256: ${createHash('sha256').update(readFileSync(apk)).digest('hex')}`);
    failCommits(false);
    const before = front();
    if (!before.includes(`${PKG}/`) && !before.includes(`${home}/`)) throw new Stopped(`another app is in front: ${before.trim()}`);
    execFileSync(adbBin, ['-s', serial, 'install', '-r', apk], { stdio: 'inherit' });
    for (const wide of [false, true]) {
        sh(`am force-stop ${PKG}`);
        if (wide) sh(`wm density ${WIDE_DENSITY}`);
        await sleep(1500);
        device.launch(ACTIVITY);
        await waitFor('the app', (nodes) => Boolean(tab(nodes, 'Inbox')), 60_000);
        await steps(wide, wide ? 2 : 1);
    }
    console.log('Waiting steps device check passed');
} catch (error) {
    evidenced(error);
    console.error(error instanceof Stopped ? `STOPPED: ${error.message}` : `FAIL: ${error.message}`);
    process.exitCode = error instanceof Stopped ? 3 : 1;
} finally {
    cleanup();
}
