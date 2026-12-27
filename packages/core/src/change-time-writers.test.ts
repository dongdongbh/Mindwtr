import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const REPOSITORY = join(__dirname, '../../..');
const SCANNED = ['packages/core/src', 'apps/cloud/src', 'apps/mcp-server/src', 'apps/android-native/bundle',
    'apps/desktop/src', 'apps/mobile/app', 'apps/mobile/components', 'apps/mobile/hooks', 'apps/mobile/lib'];

const KEEPS_TIME_OF_EVERY_COPY = 'a sync repair: each device computes the same row from the same copies, so it keeps their times';
const EXEMPT: Record<string, { count: number; reason: string }> = {
    'packages/core/src/sync-normalization.ts': { count: 3, reason: KEEPS_TIME_OF_EVERY_COPY },
    'packages/core/src/sync.ts': { count: 2, reason: KEEPS_TIME_OF_EVERY_COPY },
    'packages/core/src/tombstone-compaction.ts': { count: 1, reason: KEEPS_TIME_OF_EVERY_COPY },
    'packages/core/src/import-apply.ts': { count: 4, reason: 'creates new rows' },
    'packages/core/src/store-helpers.ts': { count: 1, reason: 'creates the next task of a repeating task' },
    'packages/core/src/store-archive-retention.ts': { count: 1, reason: 'the purged section takes the change time of the whole purge' },
    'packages/core/src/store-projects/project-actions.ts': { count: 2, reason: 'the purged section takes the change time of the whole purge' },
    'packages/core/src/native-voice-prepared.ts': { count: 1, reason: 'applyTaskUpdates already set the change time' },
    'packages/core/src/taxonomy-catalog.ts': { count: 2, reason: 'saved contexts and tags are settings and merge by their own rule' },
    'apps/cloud/src/server.ts': { count: 1, reason: 'the purged section takes the time of its project' },
};

const sourceFiles = (folder: string): string[] => readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return ['node_modules', 'dist', 'test-fixtures'].includes(entry.name) ? [] : sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !/\.(test|d|replay)\.tsx?$/.test(entry.name) ? [path] : [];
});

const raisesRevision = (text: string): boolean => /nextRevision\(|\+ 1\b/.test(text);
const usesChangeTime = (text: string): boolean => /\bchangeTimeAfter\(/.test(text);

const findWritersWithoutChangeTime = (fileName: string, text: string): number[] => {
    const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
    const declared = (name: string, matches: (value: string) => boolean): boolean => (
        [...text.matchAll(new RegExp(`\\b(?:const|let) ${name} = ([^;]*);`, 'g'))].some(([, value]) => matches(value))
    );
    const lines: number[] = [];
    const visit = (node: ts.Node): void => {
        if (ts.isObjectLiteralExpression(node)) {
            const valueOf = (name: string): string | undefined => {
                const property = node.properties.find((entry) => entry.name?.getText() === name);
                if (!property) return undefined;
                return ts.isPropertyAssignment(property) ? property.initializer.getText() : name;
            };
            const holds = (name: string, matches: (value: string) => boolean): boolean => {
                const value = valueOf(name);
                return value !== undefined && (matches(value) || (/^\w+$/.test(value) && declared(value, matches)));
            };
            const passedToTaskUpdates = ts.isCallExpression(node.parent) && node.parent.expression.getText() === 'applyTaskUpdates';
            if (holds('rev', raisesRevision) && !holds('updatedAt', usesChangeTime) && !passedToTaskUpdates) {
                lines.push(source.getLineAndCharacterOfPosition(node.getStart()).line + 1);
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    return lines;
};

describe('every write that raises a revision', () => {
    it('takes its change time from changeTimeAfter, or is listed here with a reason', () => {
        const found = Object.fromEntries(SCANNED.flatMap((folder) => sourceFiles(join(REPOSITORY, folder)))
            .map((path) => ({ path, text: readFileSync(path, 'utf8') }))
            .filter(({ text }) => raisesRevision(text) && /\brev\b/.test(text))
            .map(({ path, text }) => [relative(REPOSITORY, path), findWritersWithoutChangeTime(path, text)] as const)
            .filter(([, lines]) => lines.length > 0));
        const summary = Object.fromEntries(Object.entries(found).map(([file, lines]) => [file, lines.length]));
        expect(summary, JSON.stringify(found, null, 1)).toEqual(
            Object.fromEntries(Object.entries(EXEMPT).map(([file, { count }]) => [file, count])));
    });

    it('is found when it uses the clock', () => {
        const write = (updatedAt: string) => `const now = '';\nconst later = changeTimeAfter(now, row);\n`
            + `save({ ...row, updatedAt${updatedAt}, rev: nextRevision(row.rev) });`;
        expect(findWritersWithoutChangeTime('write.ts', write(': now'))).toEqual([3]);
        expect(findWritersWithoutChangeTime('write.ts', write(': changeTimeAfter(now, row)'))).toEqual([]);
        expect(findWritersWithoutChangeTime('write.ts', write(': later'))).toEqual([]);
        expect(findWritersWithoutChangeTime('write.ts', 'save({ ...row, rev: (row.rev ?? 0) + 1 });')).toEqual([1]);
    });
});
