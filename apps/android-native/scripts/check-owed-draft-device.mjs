import { execFileSync } from 'node:child_process';
import { createHash, randomInt } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { cleanupOnExit } from './check-net-device.mjs';
import { button, check, connect, evidenced, fail, inboxCount, inEditor, inList, owedRetry, Stopped, tagged, taskRows } from './device.mjs';

const [serial, apkArg] = process.argv.slice(2);
if (!serial) {
    console.error('usage: node check-owed-draft-device.mjs <adb-serial> [apk]');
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
const PROPS = ['fail_commit', 'delay_before_ms', 'delay_after_ms', 'boot_delay_ms'];
const { en } = await import(resolve(app, '../../packages/core/src/i18n/locales/en.ts'));
const run = `${String(Date.now()).slice(-6)}${String(randomInt(1_000_000)).padStart(6, '0')}`;

const device = connect({ serial, pkg: PKG, uiFile: '/data/local/tmp/mindwtr-native-dev-ui.xml', adb: adbBin });
const { sh, home, front, pid, screen, waitFor } = device;
const setProp = (name, value) => sh(`setprop debug.mindwtr.native.${name} '${value}'`);
const cleanup = cleanupOnExit([...PROPS.map((name) => () => setProp(name, '')), () => sh(`am force-stop ${PKG}`)]);

const hasError = (nodes) => nodes.some((node) => node.text?.includes('Injected commit failure'));
const inPopup = (nodes) => Boolean(tagged(nodes, 'quick-capture'));
const onInbox = (nodes) => !inEditor(nodes) && !inPopup(nodes) && Number.isFinite(inboxCount(nodes));

const typeInto = async (tag, text, expected) => {
    await device.focusAtEnd(tagged(await waitFor(tag, (current) => Boolean(tagged(current, tag))), tag));
    sh(`input text ${text}`);
    await waitFor(`"${expected}" in ${tag}`, (current) => tagged(current, tag)?.text === expected, 15_000);
};

const task = `88${run}`;
const surfaces = [
    { name: 'the open task', open: inEditor, title: `${task}8`, write: async () => {
        await device.capture(task);
        await device.tap(inList(await device.reveal(task), task) ?? fail(`row ${task} is not in the Inbox`));
        await typeInto('task-editor-title', '8', `${task}8`);
    } },
    { name: 'Add Task', open: inPopup, title: `89${run}`, write: async () => {
        await device.openCapture();
        await typeInto('capture-title', `89${run}`, `89${run}`);
    } },
];

try {
    console.log(`device: ${sh('getprop ro.product.model')} / Android ${sh('getprop ro.build.version.release')} (API ${sh('getprop ro.build.version.sdk')})`);
    console.log(`apk: ${apk}\napk sha256: ${createHash('sha256').update(readFileSync(apk)).digest('hex')}`);
    for (const name of PROPS) setProp(name, '');
    const beforeInstall = front();
    if (!beforeInstall.includes(`${PKG}/`) && !beforeInstall.includes(`${home}/`)) throw new Stopped(`another app is in front: ${beforeInstall.trim()}`);
    execFileSync(adbBin, ['-s', serial, 'install', '-r', apk], { stdio: 'inherit' });
    sh(`am force-stop ${PKG}`);
    device.launch(ACTIVITY);
    await waitFor('the Inbox', onInbox, 60_000);

    for (const { name, open, title, write } of surfaces) {
        await write();
        setProp('fail_commit', '1');
        await device.tap(button(await waitFor('Save', (current) => button(current, en['common.save'])?.enabled === 'true', 10_000), en['common.save']));
        await waitFor(`the save of ${name} to fail`, (current) => open(current) && hasError(current));
        const failedPid = pid();
        sh('input keyevent KEYCODE_HOME');
        await waitFor('the home screen', () => front().includes(`${home}/`), 10_000);
        await sleep(2000);
        sh(`run-as ${PKG} kill -9 ${failedPid}`);
        for (let i = 0; i < 20 && pid() === failedPid; i += 1) await sleep(500);
        device.launch(ACTIVITY);
        const waiting = await waitFor('a start that still owes the save', (current) => !open(current) && hasError(current) && Boolean(owedRetry(current)), 60_000);
        check(pid() !== failedPid, `${name}: the next start cannot write yet, so the draft waits`);
        setProp('fail_commit', '');
        await device.tap(owedRetry(waiting));
        await waitFor(`${name} to save itself and close after Try again`, (current) => !open(current) && !hasError(current) && taskRows(current).length > 0, 30_000);
        const rows = taskRows(await device.reveal(title)).filter((node) => node.text === title).length;
        check(rows === 1, `${name}: one Try again saved the text once, and nothing stayed locked (${rows} row)`);
    }
    console.log('Owed draft device check passed');
} catch (error) {
    evidenced(error);
    console.error(error instanceof Stopped ? `STOPPED: ${error.message}` : `FAIL: ${error.message}`);
    process.exitCode = error instanceof Stopped ? 3 : 1;
} finally {
    cleanup();
}
