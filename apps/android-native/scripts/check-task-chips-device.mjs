import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomInt } from 'node:crypto';
import { box, button, check, connect, fail, field, inEditor, inList, Stopped, tagged, withDescription } from './device.mjs';

const [serial, apkArg] = process.argv.slice(2);
if (!serial) {
    console.error('usage: node check-task-chips-device.mjs <adb-serial> [apk]');
    process.exit(2);
}
const app = resolve(import.meta.dirname, '..');
const apk = apkArg ?? resolve(app, 'android/app/build/outputs/apk/play/debug/app-play-debug.apk');
const adbBin = process.env.ADB ?? '/home/dd/Android/Sdk/platform-tools/adb';
const PKG = 'tech.dongdongbh.mindwtr.nativeclient.dev';
const ACTIVITY = `${PKG}/${PKG}.MainActivity`;
const work = resolve(app, 'android/build/task-chips-check');
const { en } = await import(new URL('../../../packages/core/src/i18n/locales/en.ts', import.meta.url));

const device = connect({ serial, pkg: PKG, uiFile: '/data/local/tmp/mindwtr-native-dev-ui.xml', adb: adbBin });
const { sh, home, front, requireAppFront, screen, waitFor, tap, tapExpecting, type, reveal } = device;
const run = `${String(Date.now()).slice(-6)}${String(randomInt(1000)).padStart(3, '0')}`;
const title = `93${run}`;
const context = `@c${run}`;
const tag = `#t${run}`;

const idOf = (node) => (node['resource-id'] ?? '').split('/').pop();
const allTagged = (nodes, name) => nodes.filter((node) => idOf(node) === name);
const dp = Number(/(\d+)\s*$/.exec(sh('wm density'))[1]) / 160;
const wide = (node) => box(node)[2] - box(node)[0];
const reachable = (node) => box(node)[3] - box(node)[1] >= Math.floor(48 * dp) && box(node)[2] - box(node)[0] >= Math.floor(48 * dp);
const topChips = (nodes) => nodes.filter((node) => idOf(node).startsWith('task-chip-'));
const said = (nodes) => topChips(nodes).filter((node) => ['task-chip-token', 'task-chip-add'].includes(idOf(node))).map((node) => node['content-desc']);
const shot = (name) => {
    sh(`screencap -p /sdcard/${name}.png`);
    execFileSync(adbBin, ['-s', serial, 'pull', `/sdcard/${name}.png`, resolve(work, `${name}.png`)], { stdio: 'ignore' });
    sh(`rm -f /sdcard/${name}.png`);
};
const menuItem = (nodes, pattern) => nodes.find((node) => pattern.test(node.text ?? '') && !idOf(node).startsWith('task-chip-')
    && !(node['content-desc'] ?? '').includes(', '));

const hideKeyboard = async () => {
    if (!/mInputShown=true/.test(sh('dumpsys input_method'))) return;
    requireAppFront();
    sh('input keyevent KEYCODE_BACK');
    await new Promise((done) => setTimeout(done, 600));
};

const openEditor = async () => {
    const nodes = await reveal(title, 400);
    await tap(inList(nodes, title) ?? fail(`row ${title} is not in the Inbox`));
    return waitFor('the task screen', (current) => inEditor(current) && field(current)?.text === title && Boolean(tagged(current, 'task-screen')));
};

const removeChip = (fieldTag, text) => (current) => withDescription(current, `${en[fieldTag === 'editor-contexts' ? 'bulk.removeContext' : 'bulk.removeTag']}: ${text}`);

const typeToken = async (fieldTag, text) => {
    const nodes = await screen();
    await device.focusAtEnd(tagged(nodes, fieldTag) ?? fail(`no ${fieldTag} in the sheet`));
    requireAppFront();
    sh(`input text '${text}'`);
    const typed = await waitFor(`${text} typed`, (current) => tagged(current, fieldTag)?.text === text, 10_000);
    check(!removeChip(fieldTag, text)(typed),
        `(b) while ${text} is still being typed it stays in the input only, with no chip`);
    return typed;
};

const commitToken = async (fieldTag, text) => {
    requireAppFront();
    sh(`input text ','`);
    const nodes = await waitFor(`${text} as a chip`, (current) => Boolean(removeChip(fieldTag, text)(current)) && tagged(current, fieldTag)?.text !== `${text},`, 10_000);
    check(!(tagged(nodes, fieldTag)?.text ?? '').includes(text), `(b) a comma makes ${text} a chip and clears the input, so it shows once`);
    await hideKeyboard();
    return screen();
};

const pickFromRow = async (label, pattern) => {
    let nodes = await device.toTop();
    const row = (current) => current.find((node) => node['content-desc'] === `${label}, ${en['common.none']}`);
    for (let step = 0; step < 10 && !row(nodes); step += 1) nodes = await device.swipe(nodes, 'down');
    if (!row(nodes)) return false;
    nodes = await tapExpecting(row(nodes), (current) => Boolean(menuItem(current, pattern)), `the ${label} menu`);
    await tapExpecting(menuItem(nodes, pattern), (current) => !menuItem(current, pattern) || Boolean(tagged(current, 'task-chips-values')), `a ${label} value`);
    return true;
};

try {
    mkdirSync(work, { recursive: true });
    console.log(`device: ${sh('getprop ro.product.model')} / Android ${sh('getprop ro.build.version.release')}`);
    const beforeInstall = front();
    if (!beforeInstall.includes(`${PKG}/`) && !beforeInstall.includes(`${home}/`)) throw new Stopped(`another app is in front: ${beforeInstall.trim()}`);
    execFileSync(adbBin, ['-s', serial, 'install', '-r', apk], { stdio: 'inherit' });
    for (let wait = 0; wait < 30 && !front().includes(`${PKG}/`) && !front().includes(`${home}/`); wait += 1) await new Promise((done) => setTimeout(done, 500));
    device.launch(ACTIVITY);
    await waitFor('the Inbox', (nodes) => !inEditor(nodes) && Boolean(button(nodes, 'Add Task')), 60_000);
    await type(title);
    await tapExpecting(button(await screen(), en['common.save']), (current) => !tagged(current, 'quick-capture'), 'the capture to close');


    let nodes = await openEditor();
    nodes = await device.toTop();
    const plus = tagged(nodes, 'task-chip-add') ?? fail('no + chip in the top block');
    check(said(nodes).join('|') === en['taskEdit.addContextsOrTags'] && reachable(plus) && !tagged(nodes, 'editor-contexts') && !tagged(nodes, 'editor-tags'),
        `(a) a task with no values shows only the + chip, announced "${plus['content-desc']}" and ${plus.bounds} (at least 48 dp), and no inline Contexts or Tags field`);
    check(wide(plus) >= Math.floor(100 * dp), `(a) the lone + chip also shows its name, so it is ${Math.round(wide(plus) / dp)} dp wide`);
    check(!tagged(nodes, 'task-chips-values'), '(a) no time, energy or priority chip without a value');
    shot('chips-empty');


    nodes = await tapExpecting(plus, (current) => Boolean(tagged(current, 'editor-sheet-tokens')) && Boolean(tagged(current, 'editor-contexts')), 'the contexts and tags sheet');
    check(Boolean(tagged(nodes, 'editor-tags')) && Boolean(withDescription(nodes, en['taskEdit.contextsAndTags']) ?? nodes.find((node) => node.text === en['taskEdit.contextsAndTags'])),
        '(b) + opens one bottom sheet titled Contexts and tags with both search fields');
    await typeToken('editor-contexts', context);
    await commitToken('editor-contexts', context);
    await typeToken('editor-tags', tag);
    await hideKeyboard();
    nodes = await screen();
    shot('chips-sheet');
    nodes = await tapExpecting(tagged(nodes, 'editor-sheet-done'), (current) => !tagged(current, 'editor-sheet-tokens'), 'the sheet to close');
    nodes = await waitFor('Done to make the half-typed tag a chip, and both chips in the top block', (current) => said(current).join('|')
        === `${en['taskEdit.contextsLabel']}: ${context}|${en['taskEdit.tagsLabel']}: ${tag}|${en['taskEdit.addContextsOrTags']}`, 10_000);
    check(topChips(nodes).every(reachable), `(b) the context and tag chips sit before +, each announced with its field and at least 48 dp: ${said(nodes).join(' / ')}`);
    check(wide(tagged(nodes, 'task-chip-add')) <= Math.ceil(60 * dp), `(b) once a chip is selected, + is icon only: ${Math.round(wide(tagged(nodes, 'task-chip-add')) / dp)} dp wide`);


    const picks = [
        ['timeEstimate', en['taskEdit.timeEstimateLabel'], /^15\s?m/, null],
        ['energyLevel', en['taskEdit.energyLevel'], new RegExp(`^${en['energyLevel.low']}$`), en['energyLevel.low']],
        ['priority', en['taskEdit.priorityLabel'], new RegExp(`^${en['priority.high']}$`), en['priority.high']],
    ];
    const picked = [];
    for (const [id, label, pattern, spoken] of picks) if (await pickFromRow(label, pattern)) picked.push([id, label, spoken]);
    check(picked.some(([id]) => id === 'priority'), `(c) set ${picked.map(([, label]) => label).join(', ')}; the layout shows the others only when they are turned on in settings`);
    nodes = await device.toTop();
    const values = allTagged(nodes, 'task-chips-values')[0] ?? fail('no value chip row in the top block');
    const valueChips = picked.map(([id]) => tagged(nodes, `task-chip-${id}`) ?? fail(`no ${id} chip`));
    check(valueChips.every((chip) => reachable(chip) && box(chip)[1] >= box(values)[1] && box(chip)[3] <= box(values)[3]),
        `(c) each set field shows as a chip in one row in time, energy, priority order, each at least 48 dp: ${valueChips.map((chip) => chip['content-desc']).join(' / ')}`);
    check(picked.every(([, label, spoken], index) => valueChips[index]['content-desc'] === `${label}, ${spoken ?? valueChips[index]['content-desc'].slice(label.length + 2)}`),
        '(c) TalkBack reads each value chip as its field and value');
    let below = nodes;
    for (let step = 0; step < 6; step += 1) below = await device.swipe(below, 'down');
    check(![en['taskEdit.priorityLabel'], en['taskEdit.energyLevel'], en['taskEdit.timeEstimateLabel']].some((label) => below.some((node) => (node['content-desc'] ?? '').startsWith(`${label}, `) && !idOf(node).startsWith('task-chip-'))),
        '(c) a field with a chip has no row in the form');
    nodes = await device.toTop();
    shot('chips-values');


    nodes = await tapExpecting(tagged(nodes, 'task-chip-priority'), (current) => Boolean(menuItem(current, new RegExp(`^${en['priority.urgent']}$`))), 'the priority chip\'s menu');
    nodes = await tapExpecting(menuItem(nodes, new RegExp(`^${en['common.none']}$`)), (current) => !tagged(current, 'task-chip-priority'), 'None from the chip\'s menu');
    check(picked.filter(([id]) => id !== 'priority').every(([id]) => Boolean(tagged(nodes, `task-chip-${id}`))), '(d) the priority chip opens the priority menu, and None takes only that chip away');


    const contextChip = withDescription(nodes, `${en['taskEdit.contextsLabel']}: ${context}`) ?? fail('no context chip');
    requireAppFront();
    const [x1, y1, x2, y2] = box(contextChip);
    sh(`input swipe ${(x1 + x2) >> 1} ${(y1 + y2) >> 1} ${(x1 + x2) >> 1} ${(y1 + y2) >> 1} 900`);
    const opener = (current) => current.find((node) => (node.text ?? '').includes(context) && !idOf(node).startsWith('task-chip-'));
    nodes = await waitFor('the long-press menu', (current) => Boolean(opener(current)), 10_000);
    check(true, `(e) a long-press on a selected chip still opens its one-item menu: "${opener(nodes).text}"`);
    requireAppFront();
    sh('input keyevent KEYCODE_BACK');
    nodes = await waitFor('the menu closed', (current) => !opener(current) && !tagged(current, 'editor-sheet-tokens'), 10_000);


    nodes = await tapExpecting(withDescription(nodes, `${en['taskEdit.tagsLabel']}: ${tag}`), (current) => Boolean(tagged(current, 'editor-sheet-tokens')), 'a chip tap opening the sheet');
    const remove = withDescription(nodes, `${en['bulk.removeTag']}: ${tag}`) ?? fail('no x for the tag');
    check(reachable(remove), `(f) the tag's x in the sheet is announced "${remove['content-desc']}" and at least 48 dp`);
    nodes = await tapExpecting(remove, (current) => tagged(current, 'editor-tags')?.text === '', 'the x clearing the tag');
    nodes = await tapExpecting(tagged(nodes, 'editor-sheet-done'), (current) => !tagged(current, 'editor-sheet-tokens'), 'the sheet to close');
    nodes = await waitFor('the tag chip gone', (current) => said(current).join('|') === `${en['taskEdit.contextsLabel']}: ${context}|${en['taskEdit.addContextsOrTags']}`, 10_000);
    check(true, '(f) removing the tag in the sheet takes its chip away and keeps the context');
    console.log(`PASS: task chips on ${serial}; screenshots in ${work}`);
} catch (error) {
    console.error(error instanceof Stopped ? `STOPPED: ${error.message}` : error);
    process.exitCode = 1;
}
