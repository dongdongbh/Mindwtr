import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const repoRoot = join(import.meta.dir, '../..');
const sourceRoots = ['packages/core/src', 'apps/android-native/bundle'];
const savedSettings = /\b(?:after|baseline|data|durable|persisted|saved|stored)\??\.settings\b(?!\s*[.?]|\s*\[)/;
const loadedSettings = /\b(?:state|memory|loaded|getState\(\))\.settings\b(?!\s*[.?]|\s*\[)|(?:^|,)\s*settings\s*(?:,|$)/;
const savedSettingsInAList = /\?\? \[\],\s*(?:stripSensitiveSettings\(\s*)?(?:baseline|data|durable|persisted|saved|stored)\??\.settings\b/;

const comparisons = (source: string): string[] =>
    [...source.matchAll(/\b(\w*(?:[eE]qual|[sS]ame)\w*)\(/g)].map((match) => {
        const start = match.index + match[0].length;
        let end = start;
        for (let depth = 1; depth > 0 && end < source.length; end += 1) {
            if (source[end] === '(') depth += 1;
            if (source[end] === ')') depth -= 1;
        }
        return source.slice(start, end - 1);
    });

const directSettingsComparisons = (source: string): string[] => [
    ...comparisons(source).filter((parts) => savedSettings.test(parts) && loadedSettings.test(parts)),
    ...(savedSettingsInAList.exec(source) ?? []),
];

const sourceFiles = sourceRoots.flatMap((root) => readdirSync(join(repoRoot, root), { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts') && !name.includes('node_modules'))
    .map((name) => join(root, name)));

describe('saved settings against loaded settings', () => {
    it.each([
        'taskEditValuesEqual(baseline.settings, state.settings)',
        'taskEditValuesEqual(\n    stripSensitiveSettings(saved.settings),\n    settings,\n)',
        'same(useTaskStore.getState().settings, durable.settings)',
        'const canonical = [data.tasks, data.people ?? [], stripSensitiveSettings(data.settings)];',
    ])('finds the direct comparison %s', (source) => {
        expect(directSettingsComparisons(source)).toHaveLength(1);
    });

    it.each([
        'savedSettingsMatch(baseline.settings, state.settings)',
        'taskEditValuesEqual(snapshot.settings, baseline.settings)',
        'taskEditValuesEqual(state.settings, session.frozen)',
        'same(data.settings.deviceId, state.settings.deviceId)',
    ])('accepts %s', (source) => {
        expect(directSettingsComparisons(source)).toEqual([]);
    });

    it('goes through savedSettingsMatch, because the last sync status is only in memory', () => {
        const found = sourceFiles.flatMap((file) => directSettingsComparisons(readFileSync(join(repoRoot, file), 'utf8')).map((parts) => `${file}: ${parts}`));
        expect(sourceFiles.length).toBeGreaterThan(300);
        expect(found).toEqual([]);
    });
});
