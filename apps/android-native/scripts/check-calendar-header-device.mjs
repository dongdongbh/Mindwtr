import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { box, check, chipOn, connect, evidenced, fail, inEditor, isOn, Stopped, tab, tagged, withDescription } from './device.mjs';

const [serial, apkArg] = process.argv.slice(2);
if (!serial) {
    console.error('usage: node check-calendar-header-device.mjs <adb-serial> [apk]');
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
const { en } = await import(resolve(app, '../../packages/core/src/i18n/locales/en.ts'));

const MODES = { month: en['calendar.mobile.month'], day: en['calendar.mobile.day'], week: en['calendar.mobile.week'], schedule: en['calendar.scheduleResults'] };
const ARROWS = { month: ['calendar.prevMonth', 'calendar.nextMonth'], day: ['calendar.prevDay', 'calendar.nextDay'],
    week: ['calendar.prevWeek', 'calendar.nextWeek'], schedule: [] };
const TODAY = en['filters.datePreset.today'];
const COMPLETED = en['calendar.showCompletedHint'];

const device = connect({ serial, pkg: PKG, uiFile: UI_FILE, adb: adbBin });
const { sh, home, front, requireAppFront, screen, waitFor, tap, tapExpecting } = device;

const sheetOpen = (nodes) => Boolean(tagged(nodes, 'more-sheet'));
const onCalendar = (nodes) => Boolean(tagged(nodes, 'calendar'));
const title = (nodes) => tagged(nodes, 'calendar-title')?.text;
const completed = (nodes) => withDescription(nodes, COMPLETED);
const pxPerDp = () => {
    const out = sh('wm density');
    const dpi = Number(/Override density: (\d+)/.exec(out)?.[1] ?? /Physical density: (\d+)/.exec(out)?.[1]);
    if (!dpi) fail(`no display density: ${out}`);
    return dpi / 160;
};
const dp = (px) => Math.round((px / pxPerDp()) * 10) / 10;
const middle = (node) => (box(node)[1] + box(node)[3]) / 2;
const height = (node) => box(node)[3] - box(node)[1];

const toTabs = async () => {
    for (let step = 0; step < 10; step += 1) {
        const nodes = await screen();
        if (tab(nodes, en['tab.menu']) && !tagged(nodes, 'menu-screen') && !sheetOpen(nodes) && !inEditor(nodes)) return nodes;
        requireAppFront();
        sh('input keyevent KEYCODE_BACK');
        await sleep(1000);
    }
    return fail('the tabs did not come back');
};
const openCalendar = async () => {
    const nodes = await toTabs();
    if (tab(nodes, en['nav.calendar'])) return tapExpecting(tab(nodes, en['nav.calendar']), onCalendar, 'the Calendar tab');
    const sheet = await tapExpecting(tab(nodes, en['tab.menu']) ?? fail('no Menu tab'), sheetOpen, 'the More sheet');
    return tapExpecting(withDescription(await device.settle(sheet), en['nav.calendar']) ?? fail('no Calendar tile'), onCalendar, 'the Calendar');
};
const pickMode = async (mode) => {
    const nodes = await waitFor(`the ${MODES[mode]} segment`, (current) => Boolean(withDescription(current, MODES[mode])), 20_000);
    if (chipOn(nodes, MODES[mode])) return nodes;
    return tapExpecting(withDescription(nodes, MODES[mode]), (current) => chipOn(current, MODES[mode]) && ARROWS[mode].every((key) => Boolean(withDescription(current, en[key]))),
        `the ${MODES[mode]} view`);
};

const measure = (nodes, mode, wide = false, scaled = false) => {
    const arrows = ARROWS[mode].map((key) => withDescription(nodes, en[key]) ?? fail(`no ${en[key]} arrow`));
    const heading = tagged(nodes, 'calendar-title') ?? fail('no calendar title');
    const today = withDescription(nodes, TODAY) ?? fail('no Today');
    const segments = Object.values(MODES).map((label) => withDescription(nodes, label) ?? fail(`no ${label} segment`));
    const toggle = completed(nodes) ?? fail('no Completed toggle');
    const tags = [...ARROWS[mode].map((key, index) => [index ? 'calendar-next' : 'calendar-previous', arrows[index]]), ['calendar-today', today],
        ...Object.keys(MODES).map((name, index) => [`calendar-mode-${name}`, segments[index]]), ['calendar-show-completed', toggle]];
    check(tags.every(([tag, node]) => tagged(nodes, tag)?.bounds === node.bounds), `(${mode}${wide ? ', landscape' : ''}${scaled ? ', 200% font' : ''}) each header control carries its test tag (${tags.map(([tag]) => tag).join(', ')})`);
    const parts = [...arrows, heading, today, ...segments, toggle];
    const top = Math.min(...parts.map((node) => box(node)[1]));
    const bottom = Math.max(...parts.map((node) => box(node)[3]));
    const tolerance = 2 * pxPerDp();
    const label = `${mode}${wide ? ', landscape' : ''}${scaled ? ', 200% font' : ''}`;
    console.log(`note - ${label}: header ${dp(bottom - top)} dp; title row ${dp(box(today)[1] - top)} dp to Today's top; Today ${dp(height(today))} dp, `
        + `segments ${segments.map((node) => dp(height(node))).join('/')} dp, Completed ${dp(box(toggle)[2] - box(toggle)[0])}x${dp(height(toggle))} dp, `
        + `segment row ${dp(box(segments.at(-1))[2] - box(segments[0])[0])} dp wide`);
    check(bottom - top <= 96 * pxPerDp() + tolerance, `(${label}) the header from the title row to the Completed row is at most 96 dp (${dp(bottom - top)} dp)`);
    check(Math.abs(middle(today) - middle(heading)) <= tolerance, `(${label}) Today shares the title's row`);
    check(segments.every((node) => Math.abs(middle(node) - middle(toggle)) <= tolerance) && box(toggle)[0] >= box(segments.at(-1))[2],
        `(${label}) the four segments and the Completed toggle share one row, the toggle last`);
    check([...arrows, today, ...segments, toggle].every((node) => height(node) >= 44 * pxPerDp() - tolerance),
        `(${label}) the arrows, Today, the segments and Completed each have a touch target at least 44 dp high`);
    if (wide) check(box(segments.at(-1))[2] - box(segments[0])[0] <= 420 * pxPerDp() + tolerance, `(${label}) the segmented control is at most 420 dp wide`);
};

const originalAccelerometer = sh('settings get system accelerometer_rotation');
const originalRotation = sh('settings get system user_rotation');
const originalFont = sh('settings get system font_scale');
let restoreMode = null;
let restoreCompleted = null;
const restore = async () => {
    for (const [name, value] of [['font_scale', originalFont], ['user_rotation', originalRotation], ['accelerometer_rotation', originalAccelerometer]]) {
        try { sh(value === 'null' ? `settings delete system ${name}` : `settings put system ${name} ${value}`); } catch {                   }
    }
    try {
        if (front().includes(`${PKG}/`)) {
            let nodes = await screen();
            if (restoreCompleted !== null && completed(nodes) && isOn(completed(nodes)) !== restoreCompleted) { await tap(completed(nodes)); await sleep(1500); nodes = await screen(); }
            if (restoreMode && withDescription(nodes, MODES[restoreMode]) && !chipOn(nodes, MODES[restoreMode])) { await tap(withDescription(nodes, MODES[restoreMode])); await sleep(1500); }
        }
    } catch {                       }
    try { sh(`rm -f ${UI_FILE}`); } catch {                   }
};

try {
    console.log(`device: ${sh('getprop ro.product.model')} / Android ${sh('getprop ro.build.version.release')} (API ${sh('getprop ro.build.version.sdk')})`);
    console.log(`apk: ${apk}\napk sha256: ${createHash('sha256').update(readFileSync(apk)).digest('hex')}`);
    const beforeInstall = front();
    if (!beforeInstall.includes(`${PKG}/`) && !beforeInstall.includes(`${home}/`)) throw new Stopped(`another app is in front: ${beforeInstall.trim()}`);
    execFileSync(adbBin, ['-s', serial, 'install', '-r', apk], { stdio: 'inherit' });
    device.launch(ACTIVITY);
    requireAppFront();
    sh('settings put system accelerometer_rotation 0');
    sh('settings put system user_rotation 0');
    await waitFor('the tabs', (nodes) => Boolean(tab(nodes, en['tab.menu'])), 60_000);

    let nodes = await openCalendar();
    nodes = await waitFor('the Calendar header', (current) => Boolean(completed(current)) && Boolean(title(current)), 20_000);
    restoreMode = Object.keys(MODES).find((mode) => chipOn(nodes, MODES[mode])) ?? null;
    restoreCompleted = isOn(completed(nodes));

    for (const mode of ['schedule', 'week', 'day', 'month']) {
        nodes = await pickMode(mode);
        check(chipOn(nodes, MODES[mode]) && Object.entries(MODES).every(([other, label]) => other === mode || !chipOn(nodes, label)), `(${mode}) tapping ${MODES[mode]} selects it alone`);
        measure(await device.settle(nodes), mode);
    }

    const thisMonth = title(nodes);
    nodes = await tapExpecting(withDescription(nodes, en['calendar.nextMonth']), (current) => Boolean(title(current)) && title(current) !== thisMonth, 'next month');
    nodes = await tapExpecting(withDescription(nodes, TODAY), (current) => title(current) === thisMonth, 'Today');
    check(title(nodes) === thisMonth, `Today brings the Calendar back to ${thisMonth}`);

    const wasOn = isOn(completed(nodes));
    nodes = await tapExpecting(completed(nodes), (current) => isOn(completed(current)) !== wasOn, 'Completed to switch');
    check(isOn(completed(nodes)) !== wasOn, `Completed switches ${wasOn ? 'off' : 'on'} and reports its selected state`);
    const [x1, , x2, y2] = box(completed(nodes));
    requireAppFront();
    sh(`input tap ${Math.round((x1 + x2) / 2)} ${Math.round(y2 - 2 * pxPerDp())}`);
    nodes = await waitFor('Completed to switch back', (current) => isOn(completed(current)) === wasOn, 15_000);
    check(isOn(completed(nodes)) === wasOn, `a tap 2 dp inside the bottom of Completed's touch target, below the drawn button, switches it back ${wasOn ? 'on' : 'off'}`);

    sh('settings put system user_rotation 1');
    nodes = await waitFor('the Calendar in landscape', (current) => Boolean(completed(current)) && box(tagged(current, 'calendar'))[2] > box(tagged(current, 'calendar'))[3], 20_000);
    measure(await device.settle(nodes), 'month', true);
    sh('settings put system user_rotation 0');
    await waitFor('the Calendar in portrait', (current) => Boolean(completed(current)) && box(tagged(current, 'calendar'))[2] < box(tagged(current, 'calendar'))[3], 20_000);

    const before = box(tagged(await screen(), 'calendar-title'));
    sh('settings put system font_scale 2.0');
    nodes = await waitFor('the Calendar at 200% font', (current) => Boolean(completed(current)) && box(tagged(current, 'calendar-title') ?? { bounds: '[0,0][0,0]' })[3] - box(tagged(current, 'calendar-title') ?? { bounds: '[0,0][0,0]' })[1] > before[3] - before[1], 20_000);
    measure(await device.settle(nodes), 'month', false, true);
    sh(`settings put system font_scale ${originalFont}`);
    await waitFor('the Calendar at the original font', (current) => Boolean(completed(current)) && box(tagged(current, 'calendar-title'))[3] - box(tagged(current, 'calendar-title'))[1] === before[3] - before[1], 20_000);

    console.log('PASS');
} catch (error) {
    evidenced(error);
    console.error(error instanceof Stopped ? `STOPPED: ${error.message}` : `FAIL: ${error.message}`);
    process.exitCode = error instanceof Stopped ? 3 : 1;
} finally {
    await restore();
    process.exit(process.exitCode ?? 0);
}
