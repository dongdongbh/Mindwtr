import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const entry = readFileSync(new URL('./host-entry.ts', import.meta.url), 'utf8');
const start = entry.indexOf('    focus: ({ todayWidgetFilter, ...input }');
const end = entry.indexOf('    focusSection: ', start);
if (start < 0 || end < 0) throw new Error('iOS Focus menu read unavailable');
const source = new Bun.Transpiler({ loader: 'ts' }).transformSync(`globalThis.reads = {${entry.slice(start, end)}};`);

const focusRead = () => {
    const contractInputs: unknown[] = [];
    const cached: unknown[] = [];
    const context = {
        contract: { getFocus: (input: unknown) => {
            contractInputs.push(input);
            return { ok: true, value: { controls: { widgetFilter: { criteria: {}, sortBy: 'default', sortOrder: null } } } };
        } },
        cacheIOSFocusWidgetFilter: (focus: unknown) => cached.push(focus),
    } as Record<string, unknown>;
    vm.runInNewContext(source, context);
    const read = (context as { reads: { focus: (input: unknown) => unknown } }).reads.focus;
    return { read, contractInputs, cached };
};

describe('native iOS Today widget filter hold', () => {
    it('keeps the Today widget filter while a widget saved list is open on Focus', () => {
        const { read, contractInputs, cached } = focusRead();
        read({ limit: 50, controls: {}, controlEdit: { type: 'applySavedFilter', id: 'errands' }, todayWidgetFilter: 'hold' });
        expect(contractInputs).toEqual([{ limit: 50, controls: {}, controlEdit: { type: 'applySavedFilter', id: 'errands' } }]);
        expect(cached).toEqual([]);
    });

    it('caches the main Focus filter for the Today widget on a read without a hold', () => {
        const { read, contractInputs, cached } = focusRead();
        read({ limit: 50, controls: { savedFilterId: null } });
        expect(contractInputs).toEqual([{ limit: 50, controls: { savedFilterId: null } }]);
        expect(cached).toHaveLength(1);
    });
});
