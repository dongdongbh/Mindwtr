import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dir, '../..');
const appDirectory = join(root, 'apps/ios-native/App');
const englishKeys = new Set(
    [...readFileSync(join(root, 'packages/core/src/i18n/locales/en.ts'), 'utf8').matchAll(/^\s*["']([^"']+)["']\s*:/gm)]
        .map((match) => match[1]),
);
const rehearsalOnlyText = new Set(['Sync is unavailable in this rehearsal.']);
const visibleLiteral = /\b(?:Text|Button|alert|confirmationDialog|navigationTitle|accessibilityLabel|accessibilityHint)\("([A-Z][^"\\]*[a-z][^"\\]*)"|\b\w*(?:Error|Conflict|Status|Notice|Message)\s*=\s*"([A-Z][^"\\]*[a-z][^"\\]*)"/g;
const labelKey = /(?:\blabel(?:WithFallback)?|strings\.text)\("([A-Za-z]\w*\.[\w.]+)"[,)]/g;

type Finding = { file: string; line: number; text: string };

export function scanSwiftSource(file: string, source: string): { literals: Finding[]; keys: Finding[] } {
    const literals: Finding[] = [], keys: Finding[] = [], debugBranches: boolean[] = [];
    source.split('\n').forEach((line, index) => {
        const directive = line.trim();
        if (directive.startsWith('#if')) { debugBranches.push(/\bDEBUG\b/.test(directive) && !/!\s*DEBUG/.test(directive)); return; }
        if (directive.startsWith('#else') || directive.startsWith('#elseif')) { debugBranches[debugBranches.length - 1] = false; return; }
        if (directive.startsWith('#endif')) { debugBranches.pop(); return; }
        for (const match of line.matchAll(labelKey)) keys.push({ file, line: index + 1, text: match[1] });
        if (debugBranches.some(Boolean)) return;
        for (const match of line.matchAll(visibleLiteral)) {
            const text = match[1] ?? match[2];
            if (!rehearsalOnlyText.has(text)) literals.push({ file, line: index + 1, text });
        }
    });
    return { literals, keys };
}

const scanned = readdirSync(appDirectory).filter((name) => name.endsWith('.swift'))
    .map((name) => scanSwiftSource(name, readFileSync(join(appDirectory, name), 'utf8')));

describe('native iOS user-facing text', () => {
    it('reads every literal label key from en.ts, so no label renders empty', () => {
        const missing = scanned.flatMap((file) => file.keys).filter((entry) => !englishKeys.has(entry.text));
        expect(missing).toEqual([]);
    });

    it('shows no hard-coded English outside debug fixtures', () => {
        expect(scanned.flatMap((file) => file.literals)).toEqual([]);
    });

    it('skips debug-only fixture text and still reports release text', () => {
        const result = scanSwiftSource('Fixture.swift', [
            '#if DEBUG',
            'Button("Release fixture") {}',
            '#else',
            'Text("Shown in release")',
            '#endif',
            'Text(model.label("common.retry"))',
        ].join('\n'));
        expect(result.literals.map((entry) => entry.text)).toEqual(['Shown in release']);
        expect(result.keys.map((entry) => entry.text)).toEqual(['common.retry']);
    });
});
