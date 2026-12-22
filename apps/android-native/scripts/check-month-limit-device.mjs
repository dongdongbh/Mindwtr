import { execFileSync } from 'node:child_process';
import { createHash, randomInt } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { box, chipOn, connect, evidenced, fail, check, hasText, inEditor, inList, Stopped, tagged, withDescription } from './device.mjs';

const [serial, apkArg] = process.argv.slice(2);
if (!serial) {
    console.error('usage: node check-month-limit-device.mjs <adb-serial> [apk]');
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
const DB = 'mindwtr-native-dev.db';
const work = resolve(app, 'android/build/month-limit-check');
const { en } = await import(resolve(app, '../../packages/core/src/i18n/locales/en.ts'));
const title = `69${String(Date.now()).slice(-6)}${String(randomInt(1_000_000)).padStart(6, '0')}`;
const label = `${en['recurrence.weekly']} · ${en['recurrence.summaryOnlyInMonths'].replace('{{months}}', 'Jul')}`;

const device = connect({ serial, pkg: PKG, uiFile: UI_FILE, adb: adbBin });
const { sh, screen, waitFor, tap, tapExpecting, front, home, requireAppFront } = device;

const stored = () => {
    const dir = resolve(work, 'db');
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const present = sh(`run-as ${PKG} ls files`).split(/\s+/);
    for (const suffix of ['', '-wal', '-shm']) if (present.includes(`${DB}${suffix}`)) device.pull(`files/${DB}${suffix}`, resolve(dir, `${DB}${suffix}`));
    return JSON.parse(execFileSync('sqlite3', ['-json', resolve(dir, DB),
        `SELECT recurrence FROM tasks WHERE title = '${title}' AND deletedAt IS NULL`], { encoding: 'utf8' }) || '[]')
        .map((row) => (row.recurrence ? JSON.parse(row.recurrence) : null));
};
const shot = (name) => {
    mkdirSync(work, { recursive: true });
    const file = resolve(work, `${name}.png`);
    execFileSync('sh', ['-c', `${adbBin} -s ${serial} exec-out screencap -p > '${file}'`]);
    console.log(`screenshot: ${file}`);
};
const seek = async (find) => {
    let nodes = await screen();
    for (let step = 0; step < 10 && !find(nodes); step += 1) {
        nodes = await device.swipe(nodes, 'down');
    }
    return [nodes, find(nodes)];
};
const reach = async (find, description) => {
    const [nodes, found] = await seek(find);
    return [nodes, found ?? fail(`no ${description} on screen`)];
};
const month = (name) => (nodes) => withDescription(nodes, name);
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const weekdayCircles = (nodes) => WEEKDAYS.map((day) => {
    const node = withDescription(nodes, day);
    if (!node) return `${day} missing`;
    const [x1, y1, x2, y2] = box(node);
    return Math.abs((x2 - x1) - (y2 - y1)) <= 2 ? null : `${day} clipped to ${node.bounds}`;
}).filter(Boolean);
const fontScale = process.env.FONT_SCALE;
const originalFontScale = fontScale ? sh('settings get system font_scale').trim() : null;

try {
    console.log(`device: ${sh('getprop ro.product.model')} / Android ${sh('getprop ro.build.version.release')}`);
    console.log(`apk sha256: ${createHash('sha256').update(readFileSync(apk)).digest('hex')}`);
    const before = front();
    if (!before.includes(`${PKG}/`) && !before.includes(`${home}/`)) throw new Stopped(`another app is in front: ${before.trim()}`);
    execFileSync(adbBin, ['-s', serial, 'install', '-r', apk], { stdio: 'inherit' });
    if (fontScale) sh(`settings put system font_scale ${fontScale}`);
    console.log(`font scale: ${sh('settings get system font_scale').trim()}`);
    device.launch(ACTIVITY);
    requireAppFront();
    await waitFor('the app', (nodes) => nodes.length > 0, 60_000);
    await device.capture(`${title} /due:2036-03-03`);
    let nodes = await device.reveal(title, 400);
    nodes = await tapExpecting(inList(nodes, title) ?? fail(`row ${title} is not in the Inbox`), inEditor, 'the editor');
    const repeatRow = (current) => tagged(current, 'task-chip-recurrence');
    let row;
    [nodes, row] = await seek(repeatRow);
    if (!row) {
        nodes = await device.toTop();
        const sheetRow = (current) => tagged(current, 'schedule-row-recurrence');
        nodes = await tapExpecting(tagged(nodes, 'task-chip-add-schedule') ?? fail('no scheduling + chip'), (current) => Boolean(sheetRow(current)), 'the scheduling sheet');
        row = sheetRow(nodes);
    }
    const weekly = `${en['taskEdit.recurrenceLabel']}: ${en['recurrence.weekly']}`;
    nodes = await tapExpecting(row, (current) => Boolean(withDescription(current, weekly)), 'the Repeat sheet');
    nodes = await tapExpecting(withDescription(nodes, weekly) ?? fail('no Weekly chip'), (current) => chipOn(current, weekly), 'Weekly on');
    check(!withDescription(nodes, 'July'), 'the month chips stay hidden until the limit is turned on');
    shot(`weekday-row-${fontScale ?? 'default'}`);
    const clipped = weekdayCircles(nodes);
    check(clipped.length === 0, `all seven weekday circles fit the sheet${clipped.length ? `: ${clipped.join(', ')}` : ''}`);
    let toggle;
    [nodes, toggle] = await reach((current) => withDescription(current, en['recurrence.onlyInMonths']), 'Only in these months chip');
    await tapExpecting(toggle, (current) => chipOn(current, en['recurrence.onlyInMonths']), 'the month limit on');
    let chip;
    [nodes, chip] = await reach(month('March'), 'March chip');
    check(chipOn(nodes, 'March'), 'turning the limit on starts with the due month, March');
    [nodes, chip] = await reach(month('July'), 'July chip');
    nodes = await tapExpecting(chip, (current) => chipOn(current, 'July'), 'July on');
    nodes = await tapExpecting(withDescription(nodes, 'March'), (current) => !chipOn(current, 'March'), 'March off');
    nodes = await tapExpecting(withDescription(nodes, 'July'), (current) => hasText(current, en['recurrence.lastMonthHint']), 'the last month hint');
    check(chipOn(nodes, 'July'), 'tapping the last chosen month keeps July and explains why');
    shot(`month-limit-sheet-${fontScale ?? 'default'}`);
    const done = (current) => tagged(current, 'editor-sheet-done') ?? current.find((node) => node.text === en['common.done']);
    for (let step = 0; step < 10 && !done(nodes); step += 1) nodes = await device.swipe(nodes, 'up');
    nodes = await tapExpecting(done(nodes) ?? fail('no Done in the sheet'), (current) => !withDescription(current, weekly), 'the sheet to close');
    nodes = await waitFor(`the Repeat chip "${label}"`, (current) => tagged(current, 'task-chip-recurrence')?.['content-desc']?.includes(label), 10_000);
    check(true, `the Repeat chip reads "${label}"`);
    shot(`month-limit-row-${fontScale ?? 'default'}`);
    nodes = await waitFor('Save', (current) => withDescription(current, en['common.save']) || current.find((node) => node.text === en['common.save']), 10_000);
    const save = withDescription(nodes, en['common.save']) ?? nodes.find((node) => node.text === en['common.save']);
    await tapExpecting(save, (current) => !inEditor(current), 'the editor to save and close');
    let rows = stored();
    for (const deadline = Date.now() + 15_000; !rows[0]?.rrule?.includes('BYMONTH=7') && Date.now() < deadline; await sleep(700)) rows = stored();
    check(rows.length === 1 && rows[0]?.rule === 'weekly' && /^FREQ=WEEKLY;BYMONTH=7(;|$)/.test(rows[0].rrule), `stored ${JSON.stringify(rows[0])}`);
    console.log('Month limit device check passed');
} catch (error) {
    evidenced(error);
    console.error(error instanceof Stopped ? `STOPPED: ${error.message}` : `FAIL: ${error.message}`);
    process.exitCode = error instanceof Stopped ? 3 : 1;
} finally {
    if (originalFontScale) sh(originalFontScale === 'null' ? 'settings delete system font_scale' : `settings put system font_scale ${originalFontScale}`);
}
