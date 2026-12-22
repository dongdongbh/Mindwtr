import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomInt } from 'node:crypto';
import { box, button, check, connect, fail, field, inEditor, inList, Stopped, tagged } from './device.mjs';

const [serial, apkArg] = process.argv.slice(2);
if (!serial) {
    console.error('usage: node check-date-chips-device.mjs <adb-serial> [apk]');
    process.exit(2);
}
const app = resolve(import.meta.dirname, '..');
const apk = apkArg ?? resolve(app, 'android/app/build/outputs/apk/play/debug/app-play-debug.apk');
const adbBin = process.env.ADB ?? '/home/dd/Android/Sdk/platform-tools/adb';
const PKG = 'tech.dongdongbh.mindwtr.nativeclient.dev';
const ACTIVITY = `${PKG}/${PKG}.MainActivity`;
const work = resolve(app, 'android/build/date-chips-check');
const { en } = await import(new URL('../../../packages/core/src/i18n/locales/en.ts', import.meta.url));

const device = connect({ serial, pkg: PKG, uiFile: '/data/local/tmp/mindwtr-native-dev-ui.xml', adb: adbBin });
const { sh, home, front, screen, waitFor, tap, tapExpecting, type, reveal } = device;
const title = `94${String(Date.now()).slice(-6)}${String(randomInt(1000)).padStart(3, '0')}`;
const dp = Number(/(\d+)\s*$/.exec(sh('wm density'))[1]) / 160;
const idOf = (node) => (node['resource-id'] ?? '').split('/').pop();
const reachable = (node) => box(node)[3] - box(node)[1] >= Math.floor(48 * dp) && box(node)[2] - box(node)[0] >= Math.floor(48 * dp);
const shot = (name) => {
    sh(`screencap -p /sdcard/${name}.png`);
    execFileSync(adbBin, ['-s', serial, 'pull', `/sdcard/${name}.png`, resolve(work, `${name}.png`)], { stdio: 'ignore' });
    sh(`rm -f /sdcard/${name}.png`);
};
const DATES = [
    ['startTime', en['taskEdit.startDateLabel']],
    ['dueDate', en['taskEdit.dueDateLabel']],
    ['reviewAt', en['taskEdit.reviewDateLabel']],
];
const chip = (nodes, id) => tagged(nodes, `task-chip-${id}`);
const sheetDate = (nodes, label) => nodes.find((node) => (node['content-desc'] ?? '').startsWith(`${label}: `));
const done = (nodes) => nodes.find((node) => node.text === en['common.done']);
const closeSheet = async () => tapExpecting(done(await screen()), (current) => !done(current), 'the sheet to close');
const row = (nodes, id) => tagged(nodes, `editor-row-${id}`);

const find = async (wanted) => {
    for (const start of [screen, device.toTop]) {
        let nodes = await start();
        for (let step = 0; step < 10 && !wanted(nodes); step += 1) {
            const next = await device.swipe(nodes, 'down');
            if (JSON.stringify(next) === JSON.stringify(nodes)) break;
            nodes = next;
        }
        if (wanted(nodes)) return nodes;
    }
    return undefined;
};

try {
    mkdirSync(work, { recursive: true });
    console.log(`device: ${sh('getprop ro.product.model')} / Android ${sh('getprop ro.build.version.release')}`);
    const before = front();
    if (!before.includes(`${PKG}/`) && !before.includes(`${home}/`)) throw new Stopped(`another app is in front: ${before.trim()}`);
    execFileSync(adbBin, ['-s', serial, 'install', '-r', apk], { stdio: 'inherit' });
    for (let wait = 0; wait < 30 && !front().includes(`${PKG}/`) && !front().includes(`${home}/`); wait += 1) await new Promise((done) => setTimeout(done, 500));
    device.launch(ACTIVITY);
    await waitFor('the Inbox', (nodes) => !inEditor(nodes) && Boolean(button(nodes, 'Add Task')), 60_000);
    await type(title);
    await tapExpecting(button(await screen(), en['common.save']), (current) => !tagged(current, 'quick-capture'), 'the capture to close');
    await tap(inList(await reveal(title, 400), title) ?? fail(`row ${title} is not in the Inbox`));
    await waitFor('the task screen', (current) => inEditor(current) && field(current)?.text === title && Boolean(tagged(current, 'task-screen')));

    let nodes = await screen();
    check(!tagged(nodes, 'task-chips-dates') && DATES.every(([id]) => !chip(nodes, id)), '(a) a task with no dates has no date chip');
    shot('dates-empty');

    const more = (current) => tagged(current, 'task-more-fields');
    if (!(await find((current) => Boolean(row(current, 'dueDate'))))) {
        nodes = (await find((current) => Boolean(more(current)))) ?? fail('no date rows and no More fields');
        await tap(more(nodes));
    }
    for (const [id, label] of DATES) {
        nodes = (await find((current) => Boolean(row(current, id)))) ?? fail(`no ${label} row`);
        nodes = await tapExpecting(row(nodes, id), (current) => Boolean(sheetDate(current, label)), `the ${label} sheet`);
        const today = nodes.find((node) => node['content-desc'] === `${label}: ${en['quickDate.today']}`) ?? fail(`no Today for ${label}`);
        await tapExpecting(today, (current) => !(sheetDate(current, label)?.['content-desc'] ?? '').endsWith(en['common.notSet']), `${label} set to today`);
        await closeSheet();
    }
    nodes = await device.toTop();
    const dates = tagged(nodes, 'task-chips-dates') ?? fail('no date chip row');
    const chips = DATES.map(([id]) => chip(nodes, id) ?? fail(`no ${id} chip`));
    check(chips.every((node) => reachable(node) && box(node)[1] >= box(dates)[1] && box(node)[3] <= box(dates)[3]),
        `(b) start, due and review show as chips in one wrapping row, each at least 48 dp: ${chips.map((node) => node['content-desc']).join(' / ')}`);
    check(chips.every((node, index) => node['content-desc'].startsWith(`${DATES[index][1]}, `)), '(b) TalkBack reads each date chip as its field and date');
    check(chips.every((node, index) => index === 0 || box(node)[1] > box(chips[index - 1])[1] || box(node)[0] > box(chips[index - 1])[0]), '(b) the order is start, due, review');
    shot('dates-set');

    nodes = await tapExpecting(chip(nodes, 'dueDate'), (current) => Boolean(sheetDate(current, en['taskEdit.dueDateLabel'])), 'the due date sheet from its chip');
    shot('dates-sheet');
    const clear = nodes.find((node) => node['content-desc'] === `${en['common.clear']} ${en['taskEdit.dueDateLabel']}`) ?? fail('no Clear in the due date sheet');
    await tapExpecting(clear, (current) => (sheetDate(current, en['taskEdit.dueDateLabel'])?.['content-desc'] ?? '').endsWith(en['common.notSet']), 'the due date cleared');
    await closeSheet();
    nodes = await device.toTop();
    check(!chip(nodes, 'dueDate') && Boolean(chip(nodes, 'startTime')) && Boolean(chip(nodes, 'reviewAt')), '(c) the due chip opens the due date sheet, and clearing the date there takes only that chip away');
    const rows = new Set();
    for (let step = 0; step < 10; step += 1) {
        for (const [id] of DATES) if (row(nodes, id)) rows.add(id);
        const next = await device.swipe(nodes, 'down');
        if (JSON.stringify(next) === JSON.stringify(nodes)) break;
        nodes = next;
    }
    check([...rows].join() === 'dueDate', `(c) the cleared due date is a row again, and a date with a chip has no row: ${[...rows].join()}`);
    console.log(`PASS: date chips on ${serial}; screenshots in ${work}`);
} catch (error) {
    console.error(error instanceof Stopped ? `STOPPED: ${error.message}` : error);
    process.exitCode = 1;
}
