import { useLayoutEffect, useRef } from 'react';

export function useIconsWhenTight<T extends HTMLElement>() {
    const rowRef = useRef<T | null>(null);

    useLayoutEffect(() => {
        const row = rowRef.current;
        if (!row) return;
        const fit = () => {
            delete row.dataset.tight;
            for (const step of ['names', 'icons']) {
                if (row.scrollWidth <= row.clientWidth + 1) return;
                row.dataset.tight = step;
            }
        };
        fit();
        if (typeof ResizeObserver !== 'function') return;
        const observer = new ResizeObserver(fit);
        observer.observe(row);
        return () => observer.disconnect();
    });

    return rowRef;
}
