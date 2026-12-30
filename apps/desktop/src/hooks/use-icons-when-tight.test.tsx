import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useIconsWhenTight } from './use-icons-when-tight';

let width = 0;
let notifyResize = () => {};

function Row() {
    const ref = useIconsWhenTight<HTMLDivElement>();
    return <div ref={ref} data-testid="row" />;
}

describe('useIconsWhenTight', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('first drops the names of the selects, then all words, and brings them back when they fit', () => {
        vi.stubGlobal('ResizeObserver', class {
            constructor(callback: () => void) { notifyResize = callback; }
            observe() {}
            disconnect() {}
        });
        const needed = (row: Element) => ({ names: 600, icons: 400 })[row.getAttribute('data-tight') ?? ''] ?? 700;
        vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(() => width);
        vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockImplementation(function (this: Element) { return needed(this); });
        width = 500;
        render(<Row />);
        const row = screen.getByTestId('row');
        expect(row).toHaveAttribute('data-tight', 'icons');
        for (const [available, tight] of [[650, 'names'], [700, null], [599, 'names'], [500, 'icons']] as const) {
            width = available;
            act(() => notifyResize());
            expect(row.getAttribute('data-tight')).toBe(tight);
        }
    });
});
