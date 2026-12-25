import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const appRoot = join(import.meta.dir, '../../apps/ios-native/App');

const testOnlyNamesUsedInReleaseBuilds = (source: string): string[] => {
    const conditions: string[] = [];
    const lines = source.split('\n').map((text) => {
        const directive = text.trim();
        if (directive.startsWith('#if ')) conditions.push(directive);
        else if (/^#else(if)?\b/.test(directive)) conditions[conditions.length - 1] = directive;
        else if (directive.startsWith('#endif')) conditions.pop();
        return { text, testOnly: conditions.some((condition) => /(?<!!)\b(?:DEBUG|targetEnvironment\(simulator\))/.test(condition)) };
    });
    const declared = (testOnly: boolean) => new Set(lines.filter((line) => line.testOnly === testOnly)
        .flatMap(({ text }) => [...text.matchAll(/\b(?:var|let|func)\s+(\w+)/g)].map((match) => match[1])));
    const elsewhere = declared(false);
    const missingInRelease = [...declared(true)].filter((name) => /Test[A-Z]/.test(name) && !elsewhere.has(name));
    const releaseCode = lines.filter((line) => !line.testOnly && !line.text.trim().startsWith('#')).map((line) => line.text).join('\n');
    return missingInRelease.filter((name) => new RegExp(`\\b${name}\\b`).test(releaseCode));
};

describe('iOS names that exist only in test builds', () => {
    it('finds a test-only name in code that the released app compiles', () => {
        const block = '#if DEBUG && targetEnvironment(simulator)\nvar saveTestHold = false\n#endif\n';
        expect(testOnlyNamesUsedInReleaseBuilds(`${block}let delay = saveTestHold ? 5 : 1`)).toEqual(['saveTestHold']);
        expect(testOnlyNamesUsedInReleaseBuilds(`${block}#if DEBUG && targetEnvironment(simulator)\nprint(saveTestHold)\n#endif`)).toEqual([]);
    });

    it.each(readdirSync(appRoot).filter((name) => name.endsWith('.swift')))('%s compiles without them', (name) => {
        expect(testOnlyNamesUsedInReleaseBuilds(readFileSync(join(appRoot, name), 'utf8'))).toEqual([]);
    });
});
