


import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { englishResourcesXml, localizedResources, translatableEnglish } from './os-strings.mjs';

const require = createRequire(import.meta.url);
const { __testables: rn } = require('../../mobile/plugins/android-app-shortcuts.js');
const { Builder } = require('xml2js');

export function buildShortcuts(scheme, applicationId) {
    if (!/^[a-z][a-z0-9+.-]*$/.test(scheme)) throw new Error(`invalid scheme ${scheme}`);
    if (!/^[a-zA-Z][\w]*(\.[a-zA-Z][\w]*)+$/.test(applicationId)) throw new Error(`invalid applicationId ${applicationId}`);
    const source = rn.buildShortcutsXml(applicationId);
    const links = source.match(/mindwtr:\/\/\//g)?.length ?? 0;
    const xml = source.replaceAll('mindwtr:///', `${scheme}:///`);
    if ((xml.match(new RegExp(`${scheme.replace(/[.+]/g, '\\$&')}:///`, 'g'))?.length ?? 0) !== links) {
        throw new Error('shortcut links were not all moved to the build\'s scheme');
    }
    return { xml, strings: rn.SHORTCUTS_STRINGS_XML };
}


export const SHORTCUT_LABELS = ['add_task', 'add_task_details', 'open_focus', 'open_search', 'open_calendar']
    .flatMap((id) => [`shortcut_${id}_long`, `shortcut_${id}_short`]);
const APP_OS_STRINGS = ['export_backup_chooser_title', ...['title', 'message', 'allow', 'turn_off', 'home_first', 'expose_first', 'app_lock_on', 'task', 'project'].map((id) => `kvaesitso_${id}`)];
const SHORTCUT_OS_STRINGS = [...SHORTCUT_LABELS, ...APP_OS_STRINGS];


export const buildShortcutStrings = (strings) => ({
    values: { 'mindwtr_shortcuts_strings.xml': translatableEnglish(strings, SHORTCUT_LABELS), 'mindwtr_os_strings.xml': englishResourcesXml(APP_OS_STRINGS) },
    localized: localizedResources(SHORTCUT_OS_STRINGS),
});


export function buildShortcutsManifest() {
    const main = { $: { 'android:name': '.MainActivity' } };
    const manifest = { manifest: { $: { 'xmlns:android': 'http://schemas.android.com/apk/res/android' }, application: [{ activity: [main] }] } };
    rn.ensureManifestAppActions(manifest);
    const application = manifest.manifest.application[0];
    application.activity = application.activity.filter((activity) => activity !== main);
    if (application.activity.length === 0) throw new Error('RN\'s shortcuts plugin no longer adds a target activity');
    return new Builder({ renderOpts: { pretty: true, indent: '    ' }, xmldec: { version: '1.0', encoding: 'utf-8' } }).buildObject(manifest);
}


export const buildLinkSchemeXml = (scheme) => `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="mindwtr_link_scheme" translatable="false">${scheme}</string>
</resources>
`;

const [out, ...variants] = process.argv.slice(2);
if (import.meta.url === pathToFileURL(process.argv[1]).href && (!out || variants.length === 0)) {
    throw new Error('usage: build-shortcuts.mjs <out dir> <build type>=<scheme>@<applicationId> ...');
}
const fail = (variant) => { throw new Error(`invalid variant ${variant}`); };
for (const variant of import.meta.url === pathToFileURL(process.argv[1]).href ? variants : []) {
    const [, type, scheme, applicationId] = /^([^=]+)=([^@]+)@(.+)$/.exec(variant) ?? fail(variant);
    const { xml, strings } = buildShortcuts(scheme, applicationId);
    const res = resolve(out, type, 'res');
    mkdirSync(resolve(res, 'xml'), { recursive: true });
    mkdirSync(resolve(res, 'values'), { recursive: true });
    writeFileSync(resolve(res, 'xml', 'mindwtr_shortcuts.xml'), xml);
    const { values, localized } = buildShortcutStrings(strings);
    for (const [name, text] of Object.entries(values)) writeFileSync(resolve(res, 'values', name), text);
    for (const [directory, text] of localized) {
        mkdirSync(resolve(res, directory), { recursive: true });
        writeFileSync(resolve(res, directory, 'mindwtr_os_strings.xml'), text);
    }
    writeFileSync(resolve(out, type, 'AndroidManifest.xml'), buildShortcutsManifest());
    writeFileSync(resolve(res, 'values', 'mindwtr_link_scheme.xml'), buildLinkSchemeXml(scheme));
}
