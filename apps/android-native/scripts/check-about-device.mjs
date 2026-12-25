


import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { check, connect, evidenced, fail, inboxCount, Stopped, switchOn, tab, tabSelected, tagged, withDescription } from './device.mjs';
import { DISPOSABLE_PACKAGES } from './run-device-batch.mjs';

const [serial, apkArg] = process.argv.slice(2);
if (!serial) {
    console.error('usage: node check-about-device.mjs <adb-serial> [apk]');
    process.exit(2);
}
const app = resolve(import.meta.dirname, '..');
const apk = apkArg ?? resolve(app, 'android/app/build/outputs/apk/play/debug/app-play-debug.apk');
const adbBin = process.env.ADB ?? '/home/dd/Android/Sdk/platform-tools/adb';
const aapt2 = process.env.AAPT2 ?? '/home/dd/Android/Sdk/build-tools/36.1.0/aapt2';
const PKG = execFileSync(aapt2, ['dump', 'packagename', apk], { encoding: 'utf8' }).trim();
if (!DISPOSABLE_PACKAGES.includes(PKG)) {
    console.error(`REFUSED: ${apk} is package "${PKG}", not one of ${DISPOSABLE_PACKAGES.join(', ')}`);
    process.exit(2);
}
const ACTIVITY = `${PKG}/${PKG}.MainActivity`;
const UI_FILE = '/data/local/tmp/mindwtr-native-dev-ui.xml';
const work = resolve(app, 'android/build/about-check');
const coreSrc = resolve(app, '../../packages/core/src');
const { en } = await import(resolve(coreSrc, 'i18n/locales/en.ts'));
const rnApp = JSON.parse(readFileSync(resolve(app, '../mobile/app.json'), 'utf8')).expo;
const versionProperties = readFileSync(resolve(app, 'version.properties'), 'utf8');
const VERSION = /^versionName=(.+)$/m.exec(versionProperties)[1].trim();
const BUILD = /^versionCode=(.+)$/m.exec(versionProperties)[1].trim();
const CANDIDATE = VERSION.includes('-rc.');
const NEWER = CANDIDATE ? '9.9.9-rc.1' : '9.9.9';
const UPDATE_PATH = CANDIDATE ? '/github/releases?per_page=30' : '/github/releases/latest';


let latest = VERSION;
let feedbackStatus = 200;
let optedOut = false;


const requests = [];
const stub = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
        requests.push({ method: request.method, url: request.url, headers: request.headers, body });
        if (request.url === '/github/releases/latest' || request.url === UPDATE_PATH) {
            const release = { tag_name: `v${latest}`, html_url: `https://github.com/dongdongbh/Mindwtr/releases/tag/v${latest}`, body: 'Stub notes', prerelease: CANDIDATE, draft: false };
            response.writeHead(200, { 'content-type': 'application/json' });
            response.end(JSON.stringify(request.url === '/github/releases/latest' ? release : [release]));
            return;
        }
        response.writeHead(request.url === '/feedback' ? feedbackStatus : request.url === '/heartbeat' ? 200 : 404, { 'content-type': 'application/json' });
        response.end('{}');
    });
});
await new Promise((done) => stub.listen(0, '127.0.0.1', done));
const PORT = stub.address().port;
const seen = (path, method = 'POST') => requests.filter((entry) => entry.url === path && entry.method === method);

const words = {
    menu: en['tab.menu'], settings: en['nav.settings'], about: en['settings.about'], check: en['settings.checkForUpdates'],
    later: en['settings.later'], update: en['settings.updateAvailable'], feedbackRow: en['settings.feedback'], sync: en['settings.feedbackWhereSync'],
    sent: en['settings.feedbackSent'], close: en['common.close'],
};

const device = connect({ serial, pkg: PKG, uiFile: UI_FILE, adb: adbBin });
const { adbRaw, sh, home, front, requireAppFront, screen, waitFor, tap, tapExpecting } = device;
const setProp = (name, value) => sh(`setprop debug.mindwtr.native.${name} '${value}'`);
const shot = (name) => writeFileSync(resolve(work, `${name}.png`), adbRaw('exec-out', 'screencap', '-p'));
const texts = (nodes) => nodes.map((node) => node.text).filter(Boolean);
const onInbox = (nodes) => !tagged(nodes, 'menu-screen') && Number.isFinite(inboxCount(nodes));
const sheetOpen = (nodes) => Boolean(tagged(nodes, 'more-sheet'));
const aboutRow = (nodes) => nodes.find((node) => node['content-desc']?.startsWith(`${words.about}.`) || node['content-desc'] === words.about);
const backToTabs = async () => {
    let nodes = await screen();
    for (let step = 0; step < 8 && !(tab(nodes, words.menu) && !tagged(nodes, 'menu-screen') && !sheetOpen(nodes)); step += 1) {
        requireAppFront();
        sh('input keyevent KEYCODE_BACK');
        await sleep(900);
        nodes = await screen();
    }
    return nodes;
};
const openSettings = async () => {
    let nodes = await backToTabs();
    nodes = await tapExpecting(tab(nodes, words.menu) ?? fail('no Menu tab'), sheetOpen, 'the More sheet');
    nodes = await device.settle(nodes);
    nodes = await tapExpecting(withDescription(nodes, words.settings) ?? fail('no Settings in the More sheet'), (current) => Boolean(tagged(current, 'settings-main')), 'Settings');
    for (let step = 0; step < 6 && !aboutRow(nodes); step += 1) nodes = await device.swipe(nodes, 'down');
    return nodes;
};

const optOut = en['settings.analyticsHeartbeat'];
const openData = async () => {
    await openSettings();
    const dataRow = `${en['settings.data']}. ${en['settings.menuDesc.data']}`;
    await tapExpecting(await device.revealNode((current) => withDescription(current, dataRow), 'the Data row'), (current) => Boolean(tagged(current, 'settings-data')), 'Settings › Data');
    return device.revealNode((current) => withDescription(current, optOut), 'the diagnostics opt-out switch', false);
};
const optIn = async () => {
    await tapExpecting(await openData(), (current) => switchOn(current, optOut) === false, 'the opt-out switch off');
    optedOut = false;
};

const typeInto = async (tag, text) => {
    await tap(tagged(await screen(), tag) ?? fail(`no ${tag} field`));
    await sleep(400);
    sh(`input text '${text}'`);
    await waitFor(`${text} in ${tag}`, (nodes) => tagged(nodes, tag)?.text === text, 10_000);
};

const originalAccelerometer = sh('settings get system accelerometer_rotation');
const originalRotation = sh('settings get system user_rotation');
const originalLanguage = sh('getprop debug.mindwtr.native.language');
const restore = async () => {
    try {
        if (front().includes(`${PKG}/`) && tagged(await screen(), 'sandbox-workspace-banner')) {
            await tap(tagged(await screen(), 'sandbox-exit-button'));
            await sleep(8000);
        }
        if (optedOut) await optIn();
    } catch (error) { console.error(`RESTORE FAILED: the sandbox exit or the diagnostics opt-in: ${error.message}; put it back by hand`); }
    for (const name of ['about_stub', 'about_reset']) { try { setProp(name, ''); } catch {                   } }
    try { setProp('language', originalLanguage); } catch {                   }
    try { adbRaw('reverse', '--remove', `tcp:${PORT}`); } catch {                    }
    try {
        if (front().includes(`${PKG}/`)) {
            const nodes = await backToTabs();
            if (tab(nodes, en['tab.inbox']) && !tabSelected(nodes, en['tab.inbox'])) await tap(tab(nodes, en['tab.inbox']));
        }
    } catch {                       }
    for (const [name, value] of [['user_rotation', originalRotation], ['accelerometer_rotation', originalAccelerometer]]) {
        try { sh(value === 'null' ? `settings delete system ${name}` : `settings put system ${name} ${value}`); } catch {                   }
    }
    try { sh(`rm -f ${UI_FILE}`); } catch {                   }
    try { writeFileSync(resolve(work, 'heartbeats.json'), `${JSON.stringify(seen('/heartbeat').map((entry) => JSON.parse(entry.body)), null, 1)}\n`); } catch {                   }
    stub.close();
};

try {
    mkdirSync(work, { recursive: true });
    const release = sh('getprop ro.build.version.release');
    console.log(`device: ${sh('getprop ro.product.model')} / Android ${release} (API ${sh('getprop ro.build.version.sdk')})`);
    console.log(`apk: ${apk}\napk sha256: ${createHash('sha256').update(readFileSync(apk)).digest('hex')}`);
    const beforeInstall = front();
    if (!beforeInstall.includes(`${PKG}/`) && !beforeInstall.includes(`${home}/`)) throw new Stopped(`another app is in front: ${beforeInstall.trim()}`);
    adbRaw('reverse', `tcp:${PORT}`, `tcp:${PORT}`);
    setProp('about_stub', String(PORT));
    setProp('about_reset', '1');
    setProp('language', 'en');
    execFileSync(adbBin, ['-s', serial, 'install', '-r', apk], { stdio: 'inherit' });
    await device.stopApp();
    device.launch(ACTIVITY);
    requireAppFront();
    sh('settings put system accelerometer_rotation 0');
    sh('settings put system user_rotation 0');
    await waitFor('the Inbox', onInbox, 60_000);

    setProp('about_reset', '');


    const heartbeatDeadline = Date.now() + 40_000;
    while (Date.now() < heartbeatDeadline && seen('/heartbeat').length === 0) await sleep(500);
    const beats = seen('/heartbeat');
    check(beats.length === 1, `(a) the boot sent one heartbeat to the stub (${beats.length})`);
    const beat = JSON.parse(beats[0].body);
    writeFileSync(resolve(work, 'heartbeat.json'), `${JSON.stringify(beat, null, 1)}\n`);
    const keys = Object.keys(beat);
    check(keys.join() === ['distinct_id', 'profile_id', 'platform', 'channel', 'app_version', 'version', 'device_class', 'device_model', 'os_major', 'locale'].join(),
        `(a) core's keys in core's order, with the device model: ${keys.join(', ')}`);
    const model = `${sh('getprop ro.product.manufacturer').trim()} ${sh('getprop ro.product.model').trim()}`.trim();
    check(beat.device_model === model, `(a) device_model is the phone's manufacturer and model "${model}" (${beat.device_model})`);
    check(/^[0-9a-f-]{36}$/.test(beat.distinct_id) && /^[0-9a-f-]{36}$/.test(beat.profile_id), `(a) a UUID distinct id and the synced profile id`);
    check(beat.platform === 'android' && beat.channel === 'play-store' && beat.app_version === VERSION && beat.version === VERSION
        && beat.device_class === 'phone' && beat.os_major === `android-${release.match(/\d+/)[0]}` && /^[a-z]{2}(-[A-Z]{2})?/.test(beat.locale),
        `(a) the values, with the native app's version ${VERSION}: ${JSON.stringify({ ...beat, distinct_id: '…', profile_id: '…' })}`);
    check(beats[0].headers['content-type'] === 'application/json', '(a) sent as JSON');


    await sleep(5000);
    const launchCard = texts(await screen()).includes(en['updateReminder.title']);
    check(!launchCard, `(a) no launch update reminder while GitHub reports this version (startup asked GitHub ${seen('/github/releases/latest', 'GET').length} time(s))`);


    let nodes = await openSettings();
    nodes = await tapExpecting(aboutRow(nodes) ?? fail('no About row'), (current) => Boolean(tagged(current, 'settings-about')), 'Settings › About');
    await sleep(2500);
    nodes = await screen();


    const shown = [...texts(nodes), ...nodes.map((node) => node['content-desc']).filter(Boolean)];
    check(shown.includes(rnApp.name) && shown.includes(`v${VERSION}`), `(b) the header: ${rnApp.name}, v${VERSION}`);
    for (let step = 0; step < 3 && !shown.includes(en['settings.license']); step += 1) {
        nodes = await device.swipe(nodes, 'down');
        shown.push(...texts(nodes), ...nodes.map((node) => node['content-desc']).filter(Boolean));
    }
    const rows = [[words.check, en['settings.aboutMobile.tapToCheck']], [en['settings.aboutMobile.rateOurApp'], 'Google Play'],
        [words.feedbackRow, en['settings.feedbackSubmit']], [en['settings.officialWebsite'], 'Mindwtr'], [en['settings.videoTutorials'], 'YouTube'],
        [en['settings.privacy'], en['settings.privacy']], [en['settings.terms'], en['settings.terms']], [en['settings.sponsorProject'], en['settings.donateLinkValue']]]
        .map(([label, value]) => `${label}, ${value}`);
    const missing = [...rows, en['settings.license'], 'AGPL-3.0'].filter((text) => !shown.includes(text));
    check(missing.length === 0, `(b) RN's rows and values in core's English (missing: ${missing.join(', ') || 'none'})`);
    for (let step = 0; step < 3; step += 1) nodes = await device.swipe(nodes, 'up');
    shot('about');
    const silentGithub = seen(UPDATE_PATH, 'GET').length;
    console.log(`info - the silent check asked GitHub ${silentGithub} time(s) (a sideloaded install asks GitHub; a Play install asks Play first)`);


    latest = NEWER;
    nodes = await screen();
    nodes = await tapExpecting(tagged(nodes, 'about-checkForUpdates') ?? fail('no Check for updates row'),
        (current) => texts(current).includes(words.update), 'the update alert', 20_000);
    const alertText = texts(nodes).join('\n');
    check(alertText.includes(`v${VERSION}`) || alertText.includes(VERSION), `(c) the alert names this version: ${alertText.replace(/\n/g, ' | ').slice(0, 300)}`);
    check(alertText.includes(NEWER), `(c) the alert names the stub's ${NEWER}`);
    check(seen(UPDATE_PATH, 'GET').length > silentGithub, '(c) the check asked the stub\'s GitHub');
    const asked = seen(UPDATE_PATH, 'GET').at(-1);
    check(asked.headers.accept === 'application/vnd.github.v3+json' && asked.headers['user-agent'] === 'Mindwtr-App', '(c) with RN\'s Accept and User-Agent');
    shot('about-alert');

    const later = tagged(nodes, 'about-alert-cancel') ?? nodes.find((node) => node.text?.toLowerCase() === words.later.toLowerCase());
    nodes = await tapExpecting(later ?? fail('no Later button'), (current) => !texts(current).includes(words.update), 'the alert to close');
    nodes = await backToTabs();
    nodes = await openSettings();
    const row = aboutRow(nodes);
    check(row?.['content-desc'].includes(words.update), `(c) the Settings menu's About row has RN's update dot: ${row?.['content-desc']}`);
    shot('settings-dot');


    nodes = await tapExpecting(row, (current) => Boolean(tagged(current, 'settings-about')), 'Settings › About');
    const openFeedback = async () => {
        await tapExpecting(tagged(await screen(), 'about-feedback') ?? fail('no Send feedback row'), (current) => Boolean(tagged(current, 'feedback-modal')), 'the feedback modal');
    };
    const hideKeyboard = async () => {
        sh('input keyevent KEYCODE_BACK');
        await sleep(800);
        if (!tagged(await screen(), 'feedback-modal')) fail('Back closed the modal instead of the keyboard');
    };
    const fillFeedback = async (diagnostics) => {
        await tap(tagged(await screen(), 'feedback-place-sync') ?? fail('no Sync place'));
        await typeInto('feedback-message', 'Stub-only-report');
        await hideKeyboard();
        let current = await screen();
        for (let step = 0; step < 4 && !tagged(current, 'feedback-email'); step += 1) current = await device.swipe(current, 'down');
        await typeInto('feedback-email', 'tester@example.com');
        await hideKeyboard();
        current = await screen();
        for (let step = 0; step < 4 && !withDescription(current, en['settings.feedbackIncludeDiagnostics']); step += 1) current = await device.swipe(current, 'down');
        if (diagnostics) {
            await tap(withDescription(current, en['settings.feedbackIncludeDiagnostics']) ?? fail('no diagnostics switch'));
            await sleep(800);
        }
    };
    const sendFeedback = async () => tap(tagged(await screen(), 'feedback-send') ?? fail('no Send'));
    const closeFeedback = async () => {
        const current = await screen();
        await tap(current.filter((node) => node['content-desc'] === words.close || node.text === words.close).at(-1) ?? fail('no Close'));
        await waitFor('the modal to close', (next) => !tagged(next, 'feedback-modal'), 10_000);
    };
    const checkMetadata = (meta, step) => check(Object.keys(meta).join() === 'appVersion,platform,os,installChannel,locale,build' && meta.appVersion === VERSION
        && meta.platform === 'android' && meta.os === `android ${sh('getprop ro.build.version.sdk')}` && ['play-store', 'sideload', 'unknown'].includes(meta.installChannel)
        && meta.build === BUILD && meta.locale === beat.locale, `(${step}) RN's metadata: ${JSON.stringify(meta)}`);
    const placeMessage = `${en['settings.feedbackWhereMessagePrefix']}: ${words.sync}\n\nStub-only-report`;

    await openFeedback();
    shot('feedback-modal');
    await fillFeedback(false);
    feedbackStatus = 500;
    await sendFeedback();
    const failedBy = Date.now() + 30_000;
    for (nodes = await screen(); !texts(nodes).includes(en['settings.feedbackFailed']); nodes = await device.swipe(await screen(), 'down')) {
        if (Date.now() > failedBy) fail('timed out waiting for RN\'s failure message below the diagnostics switch');
        await sleep(1000);
    }
    shot('feedback-failed');
    check(seen('/feedback').length === 1, '(d) the first send reached the stub, which answered 500');
    check(tagged(nodes, 'feedback-message')?.text === 'Stub-only-report' || tagged(await device.revealNode((current) => tagged(current, 'feedback-message'), 'the message field'), 'feedback-message')?.text === 'Stub-only-report',
        `(d) after the failure the modal shows "${en['settings.feedbackFailed']}" and keeps the draft`);
    feedbackStatus = 200;
    nodes = await screen();
    for (let step = 0; step < 4 && !tagged(nodes, 'feedback-send'); step += 1) nodes = await device.swipe(nodes, 'down');
    await sendFeedback();
    await waitFor('the thanks', (current) => texts(current).includes(words.sent), 30_000);
    const plain = JSON.parse(seen('/feedback')[1]?.body ?? fail('the retry did not reach the stub'));
    writeFileSync(resolve(work, 'feedback-plain.json'), `${JSON.stringify(plain, null, 1)}\n`);
    check(Object.keys(plain).join() === 'category,message,email,metadata,submittedAt' && plain.message === placeMessage && plain.email === 'tester@example.com',
        `(d) the retry sends the kept draft with no diagnostics: ${Object.keys(plain).join(', ')}`);
    checkMetadata(plain.metadata, 'd');
    await closeFeedback();

    await openFeedback();
    await fillFeedback(true);
    shot('feedback-filled');
    await sendFeedback();
    nodes = await waitFor('the thanks', (current) => texts(current).includes(words.sent), 30_000);
    shot('feedback-sent');
    const sent = seen('/feedback');
    check(sent.length === 3, `(d) three feedback requests reached the stub (${sent.length})`);
    const body = JSON.parse(sent[2].body);
    writeFileSync(resolve(work, 'feedback.json'), `${JSON.stringify(body, null, 1)}\n`);
    check(Object.keys(body).join() === 'category,message,email,metadata,diagnostics,submittedAt', `(d) RN's keys in RN's order: ${Object.keys(body).join(', ')}`);
    check(body.category === 'bug' && body.message === placeMessage && body.email === 'tester@example.com',
        `(d) the place leads the message: ${JSON.stringify(body.message)}`);
    checkMetadata(body.metadata, 'd');
    const logs = body.diagnostics?.logs ?? '';
    const last = JSON.parse(logs.split('\n').at(-1));
    check(last.message === 'Feedback diagnostics snapshot' && last.context.releaseCheck === 'v1.3.0/feedback-diagnostics' && logs.length <= 20_000,
        `(d) the diagnostics end with RN's snapshot (${logs.split('\n').length} lines, ${logs.length} characters)`);
    check(!logs.includes('Stub-only-report') && !logs.includes('tester@example.com'), '(d) the diagnostics hold neither the message nor the email');
    await closeFeedback();
    check(seen('/heartbeat').length === 1, 'no second heartbeat the same day');
    latest = VERSION;


    const attempt = async () => {
        const deadline = Date.now() + 40_000;
        while (Date.now() < deadline) {
            const found = /Native Android heartbeat sent=(true|false)/.exec(device.logs(device.pid(), 'MindwtrNativeDev'));
            if (found) return found[1] === 'true';
            await sleep(500);
        }
        return fail('no heartbeat attempt in logcat');
    };
    const relaunch = async (reset) => {
        await device.stopApp();
        setProp('about_reset', reset ? '1' : '');
        device.launch(ACTIVITY);
        requireAppFront();
        await waitFor('the Inbox', onInbox, 60_000);
        const sent = await attempt();
        setProp('about_reset', '');
        return sent;
    };
    check(await relaunch(false) === false && seen('/heartbeat').length === 1, '(e) a restart the same day sends no second heartbeat');
    check(await relaunch(true) === true && seen('/heartbeat').length === 2, '(e) a restart after the day marker is cleared sends one heartbeat');
    const again = JSON.parse(seen('/heartbeat')[1].body);
    check(again.distinct_id === beat.distinct_id && again.profile_id === beat.profile_id, '(e) with the same distinct id and profile id after a restart');


    nodes = await openSettings();
    nodes = await tapExpecting(await device.revealNode((current) => current.find((node) => (node['content-desc'] ?? '').startsWith(`${en['settings.sync']}. `)), 'the Sync row'),
        (current) => Boolean(tagged(current, 'settings-sync')), 'Settings › Sync', 30_000);
    nodes = await tapExpecting(await device.revealNode((current) => tagged(current, 'sandbox-open'), 'Open sandbox'),
        (current) => current.some((node) => node.text === en['sandbox.confirmTitle']), 'the Enter sandbox question');
    const realPid = device.pid();
    await tap(withDescription(nodes, en['sandbox.enter']) ?? nodes.find((node) => node.text === en['sandbox.enter']) ?? fail('no Enter sandbox button'));
    await waitFor('a new process', () => { const now = device.pid(); return now && now !== realPid; }, 60_000, 500);
    nodes = await waitFor('the sandbox banner', (current) => Boolean(tagged(current, 'sandbox-workspace-banner')) && Boolean(tab(current, words.menu)), 90_000);
    await sleep(20_000);
    shot('sandbox');
    check(seen('/heartbeat').length === 2, `(f) the sandbox sends no heartbeat, as RN skips it in sandbox mode (${seen('/heartbeat').length - 2} sent)`);
    const sandboxPid = device.pid();
    await tap(tagged(await screen(), 'sandbox-exit-button') ?? fail('no Exit in the sandbox banner'));
    await waitFor('a new process after Exit', () => { const now = device.pid(); return now && now !== sandboxPid; }, 60_000, 500);
    await waitFor('the real workspace', (current) => !tagged(current, 'sandbox-workspace-banner') && onInbox(current), 90_000);


    nodes = await openData();
    check(switchOn(await screen(), optOut) === false, '(g) the opt-out switch starts off');
    nodes = await tapExpecting(nodes, (current) => Boolean(tagged(current, 'analytics-disable')), 'RN\'s opt-out question');
    shot('opt-out-question');
    optedOut = true;
    await tapExpecting(tagged(nodes, 'analytics-disable'), (current) => switchOn(current, optOut) === true, 'the opt-out switch on');
    const optOutDeadline = Date.now() + 20_000;
    while (Date.now() < optOutDeadline && seen('/heartbeat').length < 3) await sleep(500);
    const farewell = JSON.parse(seen('/heartbeat')[2]?.body ?? fail('no opt-out request reached the stub'));
    writeFileSync(resolve(work, 'opt-out.json'), `${JSON.stringify(farewell, null, 1)}\n`);
    check(Object.keys(farewell).join() === 'distinct_id,platform,channel,app_version,version,event,analytics_enabled,device_class,device_model,os_major,locale'
        && farewell.event === 'opt_out' && farewell.analytics_enabled === 'false' && farewell.distinct_id === beat.distinct_id,
        `(g) opting out sends RN's one opt_out event: ${Object.keys(farewell).join(', ')}`);
    check(await relaunch(true) === false && seen('/heartbeat').length === 3, '(g) after opting out a new day sends nothing');
    await optIn();
    await sleep(3000);
    check(seen('/heartbeat').length === 3, '(g) opting back in sends nothing at once');
    console.log('About device check passed');
} catch (error) {
    evidenced(error);
    console.error(error instanceof Stopped ? `STOPPED: ${error.message}` : `FAIL: ${error.message}`);
    process.exitCode = error instanceof Stopped ? 3 : 1;
} finally {
    await restore();
    console.log(`EXIT=${process.exitCode ?? 0}`);
}
