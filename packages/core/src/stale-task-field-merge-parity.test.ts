import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { taskEditValuesEqual } from './json-value-equality';
import { mergeTaskDraftOntoLatest } from './store-latest-updates';
import type { Task } from './types';

type StaleTaskMergeCase = {
    name: string;
    base: Task;
    latest: Task;
    draft: Task;
    expected: Task;
    fullDraft?: boolean;
};

const fixture = JSON.parse(
    readFileSync(new URL('./stale-task-field-merge-parity.fixtures.json', import.meta.url), 'utf8'),
) as { version: number; cases: StaleTaskMergeCase[] };

const REVISION_FIELDS = new Set(['id', 'rev', 'revBy', 'updatedAt']);

const editorUpdates = (base: Task, draft: Task, fullDraft: boolean): Partial<Task> => {
    const updates: Record<string, unknown> = {};
    for (const field of new Set([...Object.keys(base), ...Object.keys(draft)]) as Set<keyof Task>) {
        if (REVISION_FIELDS.has(field)) continue;
        if (!fullDraft && taskEditValuesEqual(base[field], draft[field])) continue;
        updates[field] = draft[field];
    }
    return updates as Partial<Task>;
};

describe('stale task field merge parity with the desktop SQLite save', () => {
    it('pins the shared fixture', () => {
        expect(fixture.version).toBe(1);
        expect(fixture.cases.length).toBeGreaterThanOrEqual(8);
    });

    it.each(fixture.cases.map((testCase) => [testCase.name, testCase] as const))('%s', (_name, testCase) => {
        const merged = mergeTaskDraftOntoLatest(
            testCase.base,
            editorUpdates(testCase.base, testCase.draft, testCase.fullDraft === true),
            testCase.latest,
        );
        const result: Record<string, unknown> = { ...testCase.latest };
        for (const [field, value] of Object.entries(merged)) {
            if (value === undefined) delete result[field];
            else result[field] = value;
        }
        expect(result).toEqual(testCase.expected);
    });
});
