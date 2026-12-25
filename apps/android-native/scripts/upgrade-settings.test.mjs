import { expect, test } from 'bun:test';
import { sameUpgradedSettings } from './upgrade-settings.mjs';

const before = () => ({
    quickAddAutoClean: true,
    migrations: { version: 1, lastTombstoneCleanupAt: '2026-12-25T19:11:49.419Z' },
    gtd: { taskEditor: { hidden: ['section', 'priority'], defaultsVersion: 5 }, focusGroupByDefaultsVersion: 1 },
});
const upgraded = (change = () => {}) => {
    const after = before();
    after.migrations.aiProviderSplit = 'unchanged';
    after.gtd.taskEditor.defaultsVersion = 6;
    change(after);
    return after;
};

test('the two planned load migrations of an upgrade count as unchanged settings', () => {
    expect(sameUpgradedSettings(before(), upgraded())).toBe(true);
    expect(sameUpgradedSettings(before(), before())).toBe(true);
});

const refused = {
    'a changed quickAddAutoClean': (after) => { after.quickAddAutoClean = false; },
    'a removed quickAddAutoClean': (after) => { delete after.quickAddAutoClean; },
    'a hidden field shown again': (after) => { after.gtd.taskEditor.hidden = ['section']; },
    'another provider split': (after) => { after.migrations.aiProviderSplit = 'compatible'; },
    'another editor defaults version': (after) => { after.gtd.taskEditor.defaultsVersion = 7; },
    'another migration marker': (after) => { after.migrations.version = 2; },
    'an added setting': (after) => { after.theme = 'dark'; },
};
for (const [name, change] of Object.entries(refused)) {
    test(`${name} still counts as a changed setting`, () => expect(sameUpgradedSettings(before(), upgraded(change))).toBe(false));
}

test('a provider split that was stored before the upgrade must stay', () => {
    const split = before();
    split.migrations.aiProviderSplit = 'compatible';
    expect(sameUpgradedSettings(split, upgraded())).toBe(false);
});
