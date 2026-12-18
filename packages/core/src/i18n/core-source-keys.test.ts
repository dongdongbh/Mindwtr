import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import { join, relative, resolve } from 'path';
import * as ts from 'typescript';
import { en } from './locales/en';

const REPO_ROOT = resolve(import.meta.dirname, '../../../..');
const SCAN_ROOTS = [
    join(REPO_ROOT, 'packages/core/src'),
    join(REPO_ROOT, 'apps/android-native/bundle'),
];
const EXCLUDED_DIR_NAMES = new Set(['node_modules', 'locales']);
const KEY_SHAPE = /^[a-z][A-Za-z0-9]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;
const NON_LOOKUP_NAMES = new Set<string>();

type Reference = { key: string; site: string };

function collectSourceFiles(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        if (EXCLUDED_DIR_NAMES.has(entry.name)) return [];
        const full = join(dir, entry.name);
        if (entry.isDirectory()) return collectSourceFiles(full);
        if (!entry.name.endsWith('.ts') || entry.name.endsWith('.test.ts')) return [];
        return [full];
    });
}

function isTextLiteral(node: ts.Node | undefined): boolean {
    return node !== undefined && (
        ts.isStringLiteral(node)
        || ts.isNoSubstitutionTemplateLiteral(node)
        || ts.isTemplateExpression(node)
    );
}

function calleeName(node: ts.CallExpression): string {
    const callee = node.expression;
    if (ts.isIdentifier(callee)) return String(callee.escapedText);
    if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.name)) return String(callee.name.escapedText);
    return '';
}

function keyArgument(node: ts.CallExpression): ts.StringLiteral | null {
    if (NON_LOOKUP_NAMES.has(calleeName(node))) return null;
    const [first, second, third] = node.arguments;
    if (first && ts.isStringLiteral(first) && isTextLiteral(second)) return first;
    if (first && ts.isIdentifier(first) && second && ts.isStringLiteral(second) && isTextLiteral(third)) return second;
    return null;
}

function scanKeyReferences(path: string): Reference[] {
    const sourceFile = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const references: Reference[] = [];
    const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node)) {
            const argument = keyArgument(node);
            if (argument && KEY_SHAPE.test(argument.text)) {
                const { line } = sourceFile.getLineAndCharacterOfPosition(argument.getStart(sourceFile));
                references.push({ key: argument.text, site: `${relative(REPO_ROOT, path)}:${line + 1}` });
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(sourceFile);
    return references;
}

describe('core source i18n keys', () => {
    const references = SCAN_ROOTS.flatMap(collectSourceFiles).flatMap(scanKeyReferences);

    it('names only keys that exist in en.ts', () => {
        const missing = references
            .filter(({ key }) => !Object.prototype.hasOwnProperty.call(en, key))
            .map(({ key, site }) => `${key} (${site})`);
        expect(missing).toEqual([]);
    });

    it('still finds i18n call sites to check', () => {
        expect(references.length).toBeGreaterThanOrEqual(100);
    });
});
