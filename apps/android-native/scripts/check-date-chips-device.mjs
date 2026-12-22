import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomInt } from 'node:crypto';
import { box, button, check, connect, fail, field, inEditor, inList, Stopped, tagged, withDescription } from './device.mjs';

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
const FIELDS = [
    ['startTime', en['taskEdit.startDateLabel']],
    ['dueDate', en['taskEdit.dueDateLabel']],
    ['reviewAt', en['taskEdit.reviewDateLabel']],
    ['recurrence', en['taskEdit.recurrenceLabel']],
];
const done = (nodes) => nodes.find((node) => node.text === en['common.done']);
const row = (nodes, id) => tagged(nodes, `schedule-row-${id}`);
const chip = (nodes, id) => tagged(nodes, `task-chip-${id}`);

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
    const plus = tagged(nodes, 'task-chip-add-schedule') ?? fail('no scheduling + chip');
    check(FIELDS.every(([id]) => !chip(nodes, id)) && plus['content-desc'] === en['taskEdit.scheduling'] && reachable(plus),
        `(a) with nothing scheduled there is only the + chip, announced "${plus['content-desc']}" and at least 48 dp`);
    shot('schedule-empty');

    nodes = await tapExpecting(plus, (current) => Boolean(tagged(current, 'editor-sheet-schedule')), 'the scheduling sheet');
    check(FIELDS.every(([id]) => row(nodes, id) && reachable(row(nodes, id))), '(b) + opens one sheet with a row for each field, each at least 48 dp');
    shot('sheet-closed');
    for (const [id, label] of FIELDS) {
        const choice = `${label}: ${en[id === 'recurrence' ? 'recurrence.weekly' : 'quickDate.today']}`;
        const before = row(nodes, id)['content-desc'];
        nodes = await tapExpecting(row(nodes, id), (current) => Boolean(withDescription(current, choice)), `the ${label} row open`);
        check(FIELDS.filter(([, name]) => nodes.some((node) => (node['content-desc'] ?? '').startsWith(`${name}: `))).length === 1, `(b) only ${label} is open`);
        nodes = await tapExpecting(withDescription(nodes, choice), (current) => row(current, id)?.['content-desc'] !== before, `${label} set`);
        if (id === 'dueDate') shot('sheet-open');
    }
    nodes = await tapExpecting(done(nodes) ?? fail('no Done on screen'), (current) => !tagged(current, 'editor-sheet-schedule') && Boolean(tagged(current, 'task-chips-schedule')), 'the sheet to close');
    const group = tagged(nodes, 'task-chips-schedule') ?? fail('no scheduling chip row');
    const chips = FIELDS.map(([id]) => chip(nodes, id));
    check(chips.every((node) => reachable(node) && box(node)[1] >= box(group)[1] && box(node)[3] <= box(group)[3]),
        `(c) all four show as chips in one wrapping row, each at least 48 dp: ${chips.map((node) => node['content-desc']).join(' / ')}`);
    check(chips.every((node, index) => node['content-desc'] === `${FIELDS[index][1]}, ${en[FIELDS[index][0] === 'recurrence' ? 'recurrence.weekly' : 'quickDate.today']}`),
        '(c) TalkBack reads each chip as its field and value, with the short date');
    const add = tagged(nodes, 'task-chip-add-schedule') ?? fail('no + beside the chips');
    check(reachable(add) && box(add)[2] - box(add)[0] <= Math.ceil(60 * dp), '(c) + stays, icon only');
    shot('schedule-set');

    const due = en['taskEdit.dueDateLabel'];
    const clear = (current) => withDescription(current, `${en['common.clear']} ${due}`);
    nodes = await tapExpecting(chip(nodes, 'dueDate'), (current) => Boolean(clear(current)), 'the sheet from the due chip');
    check(FIELDS.every(([id]) => row(nodes, id)) && !withDescription(nodes, `${en['taskEdit.startDateLabel']}: ${en['quickDate.today']}`), '(d) the due chip opens the same sheet with only Due Date open');
    check(/\d/.test(row(nodes, 'dueDate')['content-desc']), `(d) its sheet row keeps the full date: ${row(nodes, 'dueDate')['content-desc']}`);
    shot('sheet-from-chip');
    await tapExpecting(clear(nodes), (current) => !clear(current), 'the due date cleared');
    nodes = await tapExpecting(done(await screen()), (current) => !done(current) && Boolean(tagged(current, 'task-chips-schedule')), 'the sheet to close');
    check(!chip(nodes, 'dueDate') && ['startTime', 'reviewAt', 'recurrence'].every((id) => Boolean(chip(nodes, id))), '(d) clearing the due date in its sheet takes only that chip away');

    nodes = await device.swipe(nodes, 'down');
    check(FIELDS.every(([id]) => !tagged(nodes, `editor-row-${id}`)), '(d) the form has no date or recurrence rows');
    console.log(`PASS: date chips on ${serial}; screenshots in ${work}`);
} catch (error) {
    console.error(error instanceof Stopped ? `STOPPED: ${error.message}` : error);
    process.exitCode = 1;
}
