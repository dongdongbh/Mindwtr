import { describe, expect, it } from 'vitest';

import emptyWrite from './fixtures/empty-write.json';
import { areSameStoredRows, isSameStoredContent } from './json-value-equality';

const row = { id: 'a', title: 'Garden', order: 1, createdAt: '2026-12-01', updatedAt: '2026-12-01', rev: 1, revBy: 'phone' };

describe('stored content comparison', () => {
    it('ignores revision stamps and treats null, undefined and a missing field as the same', () => {
        expect(isSameStoredContent(row, { ...row, rev: 9, revBy: 'mcp', updatedAt: '2026-12-02', createdAt: '2026-12-02', dueDate: null, areaId: undefined })).toBe(true);
    });

    it.each([{ order: 2 }, { title: 'Garden ' }, { title: '' }, { dueDate: '2026-12-24' }, { isFocused: false }, { deletedAt: '2026-12-02' }])('sees %j as a change', (edit) => {
        expect(isSameStoredContent(row, { ...row, ...edit })).toBe(false);
        expect(areSameStoredRows([row], [{ ...row, ...edit }])).toBe(false);
    });

    it('sees added, removed and reordered rows as a change', () => {
        const other = { ...row, id: 'b' };
        expect(areSameStoredRows([row, other], [{ ...row, rev: 2 }, other])).toBe(true);
        expect(areSameStoredRows([row], [row, other])).toBe(false);
        expect(areSameStoredRows([row, other], [other, row])).toBe(false);
        expect(areSameStoredRows(undefined, [])).toBe(true);
    });

    it.each(emptyWrite.cases)('agrees with the desktop Local API on $collection $patch', ({ collection, id, patch, changes }) => {
        const stored = emptyWrite.before[collection as 'tasks' | 'projects' | 'sections' | 'areas'].find((candidate) => candidate.id === id)!;
        const written = { ...stored, ...patch, rev: stored.rev + 1, revBy: 'desktop', updatedAt: '2026-12-02T09:00:00.000Z' };
        expect(isSameStoredContent(stored, written)).toBe(!changes);
    });
});
