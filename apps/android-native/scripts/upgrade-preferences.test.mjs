import { expect, test } from 'bun:test';
import { isPlannedPreferences } from './upgrade-preferences.mjs';

const BOOT = 'shared_prefs/workspace-boot.xml';
const LAUNCHER = 'shared_prefs/kvaesitso.xml';
const STRINGS = 'shared_prefs/mindwtr_reminder_strings.xml';
const file = (body) => `<?xml version='1.0' encoding='utf-8' standalone='yes' ?>\n${body}\n`;
const strings = (extra = '') => file(`<map>\n    <string name="channelName">Mindwtr reminders</string>\n    <string name="actions">{&quot;complete&quot;:&quot;COMPLETE&quot;}</string>${extra}\n</map>`);
const planned = (path, content) => isPlannedPreferences(path, () => content);

test('the empty draft slot, the empty launcher settings and the reminder texts are planned files of an upgrade', () => {
    expect(planned(BOOT, file('<map />'))).toBe(true);
    expect(planned(LAUNCHER, file('<map />'))).toBe(true);
    expect(planned(STRINGS, strings())).toBe(true);
});

const refused = {
    'a draft slot with a string': [BOOT, file('<map>\n    <string name="waitingDrafts">x</string>\n</map>')],
    'a draft slot with a number': [BOOT, file('<map>\n    <int name="a" value="1" />\n</map>')],
    'a launcher search that an update switched on': [LAUNCHER, file('<map>\n    <boolean name="enabled" value="true" />\n</map>')],
    'an unreadable draft slot': [BOOT, ''],
    'reminder texts with one more string': [STRINGS, strings('\n    <string name="title">x</string>')],
    'reminder texts with a switch': [STRINGS, strings('\n    <boolean name="on" value="true" />')],
    'reminder texts without the actions': [STRINGS, file('<map>\n    <string name="channelName">x</string>\n</map>')],
    'empty reminder texts': [STRINGS, file('<map />')],
    'the draft slot name in another folder': ['files/workspace-boot.xml', file('<map />')],
    'any other new file': ['shared_prefs/other.xml', file('<map />')],
};
for (const [name, [path, content]] of Object.entries(refused)) {
    test(`${name} is not planned`, () => expect(planned(path, content)).toBe(false));
}
