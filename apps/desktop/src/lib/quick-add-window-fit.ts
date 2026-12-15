import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { fitQuickAddWindow } from './quick-add-window';
import { reportError } from './report-error';

export const QUICK_ADD_FIT_DELTA_PX = 2;

type MeasureQuickAddElements = {
    panel: HTMLElement | null;
    header: HTMLElement | null;
    body: HTMLElement | null;
    bodyContent: HTMLElement | null;
    footer: HTMLElement | null;
};

const getBoxHeight = (element: HTMLElement): number => {
    const rectHeight = element.getBoundingClientRect().height;
    return rectHeight > 0 ? rectHeight : element.offsetHeight;
};

export function measureQuickAddNaturalHeight({
    panel,
    header,
    body,
    bodyContent,
    footer,
}: MeasureQuickAddElements): number | null {
    if (!panel || !header || !body || !footer) return null;

    const headerHeight = getBoxHeight(header);
    const footerHeight = getBoxHeight(footer);
    const bodyHeight = bodyContent
        ? Math.max(getBoxHeight(bodyContent), bodyContent.scrollHeight)
        : body.scrollHeight;

    const style = typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
        ? window.getComputedStyle(panel)
        : null;
    const borderTop = style ? parseFloat(style.borderTopWidth) || 0 : 0;
    const borderBottom = style ? parseFloat(style.borderBottomWidth) || 0 : 0;

    const total = Math.ceil(headerHeight + bodyHeight + footerHeight + borderTop + borderBottom);
    return Number.isFinite(total) && total > 0 ? total : null;
}

type UseQuickAddWindowFitOptions = {
    enabled: boolean;
    panelRef: RefObject<HTMLElement | null>;
    headerRef: RefObject<HTMLElement | null>;
    bodyRef: RefObject<HTMLElement | null>;
    bodyContentRef: RefObject<HTMLElement | null>;
    footerRef: RefObject<HTMLElement | null>;
    rebindKey: string;
};

export function useQuickAddWindowFit({
    enabled,
    panelRef,
    headerRef,
    bodyRef,
    bodyContentRef,
    footerRef,
    rebindKey,
}: UseQuickAddWindowFitOptions): { scheduleFit: () => void } {
    const lastSentHeightRef = useRef<number | null>(null);
    const rafIdRef = useRef<number | null>(null);
    const enabledRef = useRef(enabled);
    enabledRef.current = enabled;

    const measureAndFit = useCallback(() => {
        if (!enabledRef.current) return;
        const height = measureQuickAddNaturalHeight({
            panel: panelRef.current,
            header: headerRef.current,
            body: bodyRef.current,
            bodyContent: bodyContentRef.current,
            footer: footerRef.current,
        });
        if (height === null) return;
        const previous = lastSentHeightRef.current;
        if (previous !== null && Math.abs(height - previous) < QUICK_ADD_FIT_DELTA_PX) {
            return;
        }
        lastSentHeightRef.current = height;
        void fitQuickAddWindow(height).catch((error) => reportError('Failed to fit quick add window', error));
    }, [bodyContentRef, bodyRef, footerRef, headerRef, panelRef]);

    const scheduleFit = useCallback(() => {
        if (!enabledRef.current) return;
        if (rafIdRef.current !== null) return;
        rafIdRef.current = requestAnimationFrame(() => {
            rafIdRef.current = null;
            measureAndFit();
        });
    }, [measureAndFit]);

    useEffect(() => {
        if (!enabled) {
            lastSentHeightRef.current = null;
            if (rafIdRef.current !== null) {
                cancelAnimationFrame(rafIdRef.current);
                rafIdRef.current = null;
            }
            return;
        }
        lastSentHeightRef.current = null;
    }, [enabled]);

    useEffect(() => {
        if (!enabled) return;

        scheduleFit();

        if (typeof ResizeObserver === 'undefined') {
            return () => {
                if (rafIdRef.current !== null) {
                    cancelAnimationFrame(rafIdRef.current);
                    rafIdRef.current = null;
                }
            };
        }

        const observer = new ResizeObserver(() => {
            scheduleFit();
        });
        const targets = [headerRef.current, bodyContentRef.current ?? bodyRef.current, footerRef.current];
        for (const target of targets) {
            if (target) observer.observe(target);
        }

        return () => {
            observer.disconnect();
            if (rafIdRef.current !== null) {
                cancelAnimationFrame(rafIdRef.current);
                rafIdRef.current = null;
            }
        };
    }, [bodyContentRef, bodyRef, enabled, footerRef, headerRef, rebindKey, scheduleFit]);

    return { scheduleFit };
}
