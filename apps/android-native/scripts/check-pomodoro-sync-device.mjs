import { execFileSync } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { cleanupOnExit } from './check-net-device.mjs';
import { check, connect, evidenced, fail, inEditor, linesAfter, logStamp, Stopped, switchOn, tab, tabSelected, tagged, withDescription } from './device.mjs';
import { serveWebdav, webdavDocument } from './sync-harness.mjs';

const [serial, apkArg] = process.argv.slice(2);
if (!serial) {
    console.error('usage: node check-pomodoro-sync-device.mjs <adb-serial> [apk]');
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
const { en } = await import(resolve(app, '../../packages/core/src/i18n/locales/en.ts'));

const run = `${String(Date.now()).slice(-6)}${String(randomInt(1_000_000)).padStart(6, '0')}`;
const PORT = Number(process.env.MINDWTR_POMODORO_WEBDAV_PORT ?? 18775);
const FOLDER = `/dav/mindwtr-pomodoro-${run}`;
const USER = `native${run}`;
const PASSWORD = `pw${run}secret`;

const device = connect({ serial, pkg: PKG, uiFile: '/data/local/tmp/mindwtr-native-dev-ui.xml', adb: adbBin });
const { sh, home, front, requireAppFront, pid, screen, waitFor, tap, tapExpecting } = device;
const logs = () => device.logs(pid(), 'MindwtrNativeDev');
const withPrefix = (nodes, prefix) => nodes.find((node) => (node['content-desc'] ?? '').startsWith(prefix));

const hideKeyboard = async () => {
    if (!/mInputShown=true/.test(sh('dumpsys input_method'))) return;
    requireAppFront();
    sh('input keyevent KEYCODE_BACK');
    await sleep(600);
};
const toTabs = async () => {
    for (let step = 0; step < 8; step += 1) {
        const nodes = await screen();
        if (tab(nodes, en['tab.menu']) && !tagged(nodes, 'menu-screen') && !tagged(nodes, 'more-sheet') && !inEditor(nodes)) return nodes;
        await hideKeyboard();
        requireAppFront();
        sh('input keyevent KEYCODE_BACK');
        await sleep(1000);
    }
    return fail('the tabs did not come back');
};
const openSettings = async (row, shown, description) => {
    let nodes = await tapExpecting(tab(await toTabs(), en['tab.menu']), (current) => Boolean(tagged(current, 'more-sheet')), 'the More sheet');
    nodes = await device.settle(nodes);
    await tapExpecting(withDescription(nodes, en['nav.settings']) ?? fail('no Settings tile'), (current) => Boolean(tagged(current, 'settings-main')), 'Settings');
    return tapExpecting(await device.revealNode((current) => withPrefix(current, `${row}. `), `the ${row} row`), shown, description, 30_000);
};
const tapTag = async (tag, shown, description, timeoutMs = 30_000) => {
    await hideKeyboard();
    return tapExpecting(await device.revealNode((current) => tagged(current, tag), tag), shown, description, timeoutMs);
};
const fill = async (tag, text) => {
    await tap(await device.revealNode((current) => tagged(current, tag), tag));
    await sleep(300);
    requireAppFront();
    sh('input keycombination KEYCODE_CTRL_LEFT KEYCODE_A');
    sh('input keyevent KEYCODE_DEL');
    sh(`input text '${text}'`);
    await waitFor(`the full text in ${tag}`, (current) => tagged(current, tag)?.text?.length === text.length, 15_000);
};
const syncCommand = async (tag, operation) => {
    const since = logStamp(logs());
    const saved = () => linesAfter(logs().replace(/\\/g, ''), since).some((line) => line.includes(`"operation":"${operation}"`) && line.includes('"outcome":"saved"'));
    await tapTag(tag, saved, operation, 240_000);
};
const openSpeechCard = async () => {
    await openSettings(en['settings.advanced'], (current) => Boolean(tagged(current, 'settings-advanced')), 'Settings › Advanced');
    const nodes = await tapExpecting(await device.revealNode((current) => withPrefix(current, `${en['settings.ai']}. `), 'the AI row'),
        (current) => Boolean(tagged(current, 'settings-ai')), 'Settings › AI', 30_000);
    if (!tagged(nodes, 'ai-speech-enabled')) await tapTag('ai-speech-card', (current) => Boolean(tagged(current, 'ai-speech-enabled')), 'the Speech card');
    await device.revealNode((current) => tagged(current, 'ai-speech-enabled'), 'the speech switch');
    return screen();
};
const openSync = () => openSettings(en['settings.sync'], (current) => Boolean(tagged(current, 'settings-sync')), 'Settings › Sync');

const primary = (nodes) => tagged(nodes, 'pomodoro-primary')?.['content-desc'];
const clock = (nodes) => tagged(nodes, 'pomodoro-clock')?.text;
const press = async (tag, shown, description) => {
    const ready = await waitFor(`${tag} enabled`, (current) => tagged(current, tag)?.enabled === 'true', 30_000);
    return tapExpecting(tagged(ready, tag), shown, description, 20_000);
};
const pressEveryButton = async (after) => {
    let nodes = await toTabs();
    if (!tabSelected(nodes, en['tab.next'])) await tap(tab(nodes, en['tab.next']));
    const running = (current) => primary(current) === en['common.pause'];
    const stopped = (current) => primary(current) === en['common.start'];
    nodes = await waitFor('the idle Pomodoro card', stopped, 30_000);
    const full = clock(nodes);
    const since = logStamp(logs());
    await press('pomodoro-primary', running, `Start after ${after}`);
    await waitFor('the clock to run', (current) => clock(current) !== full, 15_000);
    await press('pomodoro-primary', stopped, `Pause after ${after}`);
    await press('pomodoro-primary', running, `Resume after ${after}`);
    await press('pomodoro-reset', (current) => stopped(current) && clock(current) === full, `Reset after ${after}`);
    const refused = linesAfter(logs(), since).filter((line) => /STALE_REVISION|pomodoro-stale-retry .*outcome=report/.test(line));
    check(refused.length === 0, `after ${after}: Start, Pause, Resume and Reset work, and core refuses nothing (${refused.length} refused)`);
};

let dav = null;
const cleanup = cleanupOnExit([
    () => execFileSync(adbBin, ['-s', serial, 'reverse', '--remove', `tcp:${PORT}`], { stdio: 'ignore' }),
    () => { void dav?.close(); },
]);

try {
    const before = front();
    if (!before.includes(`${PKG}/`) && !before.includes(`${home}/`)) throw new Stopped(`another app is in front: ${before.trim()}`);
    dav = await serveWebdav({ port: PORT, username: USER, password: PASSWORD });
    execFileSync(adbBin, ['-s', serial, 'reverse', `tcp:${PORT}`, `tcp:${PORT}`], { stdio: 'inherit' });
    execFileSync(adbBin, ['-s', serial, 'install', '-r', apk], { stdio: 'inherit' });
    await device.stopApp();
    await waitFor('home screen', () => front().includes(`${home}/`), 10_000);
    device.launch(ACTIVITY);
    await waitFor('the tabs', (current) => Boolean(tab(current, en['tab.menu'])), 60_000);

    const feature = en['settings.featurePomodoro'];
    const nodes = await openSettings(en['settings.gtd'], (current) => Boolean(withDescription(current, feature)), 'Settings › GTD');
    if (!switchOn(nodes, feature)) await tapExpecting(withDescription(nodes, feature), (current) => switchOn(current, feature), 'the Pomodoro feature');

    await openSync();
    await tapTag('sync-backend-webdav', (current) => Boolean(tagged(current, 'sync-url')), 'the WebDAV form');
    await fill('sync-url', `http://127.0.0.1:${PORT}${FOLDER}`);
    await hideKeyboard();
    const insecure = en['settings.allowInsecureHttp'];
    const insecureRow = await device.revealNode((current) => withDescription(current, insecure), insecure);
    if (!switchOn(await screen(), insecure)) await tapExpecting(insecureRow, (current) => switchOn(current, insecure), insecure);
    await fill('sync-username', USER);
    await fill('sync-password', PASSWORD);
    await syncCommand('sync-save', 'saveSyncBackend');
    check(webdavDocument(dav, FOLDER) !== null, 'the first sync wrote the library to the local WebDAV folder');
    await pressEveryButton('the first sync');

    for (const round of ['a second sync', 'a sync without changes']) {
        await openSync();
        await syncCommand('sync-now', 'syncNow');
        await pressEveryButton(round);
    }

    await openSync();
    await syncCommand('sync-now', 'syncNow');
    const speech = await openSpeechCard();
    const speechLabel = en['settings.speechEnable'];
    check(!switchOn(speech, speechLabel), 'speech to text starts off');
    const since = logStamp(logs());
    await tap(tagged(speech, 'ai-speech-enabled'));
    await sleep(1_000);
    const agree = tagged(await screen(), 'ai-consent-agree');
    if (agree) await tapExpecting(agree, (current) => !tagged(current, 'ai-consent-agree'), 'the consent question answered');
    await waitFor('speech to text on', (current) => switchOn(current, speechLabel), 20_000);
    await device.stopApp();
    device.launch(ACTIVITY);
    await waitFor('the tabs after a restart', (current) => Boolean(tab(current, en['tab.menu'])), 60_000);
    check(switchOn(await openSpeechCard(), speechLabel) && !linesAfter(logs(), since).some((line) => line.includes('STALE_REVISION')),
        'after a sync, speech to text turns on, and it is still on after a restart');
    console.log('Pomodoro after sync device check passed');
} catch (error) {
    evidenced(error);
    console.error(error instanceof Stopped ? `STOPPED: ${error.message}` : `FAIL: ${error.message}`);
    console.error(`evidence - ${logs().split('\n').filter((line) => /STALE_REVISION|omodoro/.test(line)).slice(-8).join('\n')}`);
    process.exitCode = error instanceof Stopped ? 3 : 1;
} finally {
    cleanup();
}
