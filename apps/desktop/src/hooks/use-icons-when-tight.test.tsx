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

    it('marks the row while its labels do not fit and clears the mark when they fit again', () => {
        vi.stubGlobal('ResizeObserver', class {
            constructor(callback: () => void) { notifyResize = callback; }
            observe() {}
            disconnect() {}
        });
        vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(() => width);
        vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockImplementation(() => 600);
        width = 500;
        render(<Row />);
        expect(screen.getByTestId('row')).toHaveAttribute('data-icons');
        width = 700;
        act(() => notifyResize());
        expect(screen.getByTestId('row')).not.toHaveAttribute('data-icons');
        width = 500;
        act(() => notifyResize());
        expect(screen.getByTestId('row')).toHaveAttribute('data-icons');
    });
});
