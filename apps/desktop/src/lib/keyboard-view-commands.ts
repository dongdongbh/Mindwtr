import { flushSync } from 'react-dom';

function mainContentRoot(): ParentNode {
    return document.querySelector<HTMLElement>('[data-main-content]') ?? document.body;
}

function isAvailable(element: HTMLElement): boolean {
    if (element.matches(':disabled, [aria-disabled="true"]')) return false;
    if (element.closest('[hidden], [inert], [aria-hidden="true"]') !== null) return false;
    const style = window.getComputedStyle(element);
    return style.display !== 'none' && style.visibility !== 'hidden';
}

function firstAvailable(selector: string): HTMLElement | undefined {
    return Array.from(mainContentRoot().querySelectorAll<HTMLElement>(selector)).find(isAvailable);
}

export function focusViewFilter(): boolean {
    const input = firstAvailable('[data-view-filter-input]');
    if (input) {
        input.focus();
        if (input instanceof HTMLInputElement) input.select();
        return true;
    }
    const toggle = firstAvailable('[data-view-filter-toggle]');
    if (!toggle) return false;
    toggle.click();
    return true;
}

export type FoldAction = 'toggle' | 'open' | 'close';

function foldToggles(): HTMLElement[] {
    return Array.from(mainContentRoot().querySelectorAll<HTMLElement>('[data-fold-toggle]')).filter(isAvailable);
}

function isExpanded(toggle: HTMLElement): boolean {
    return toggle.getAttribute('aria-expanded') === 'true';
}

function foldKeyFor(origin: Element | null): string | undefined {
    const toggle = origin?.closest<HTMLElement>('[data-fold-toggle]');
    if (toggle) return toggle.dataset.foldToggle;
    return origin?.closest<HTMLElement>('[data-fold-member]')?.dataset.foldMember;
}

export function foldSection(origin: Element | null, action: FoldAction): boolean {
    const key = foldKeyFor(origin);
    const toggle = key ? foldToggles().find((candidate) => candidate.dataset.foldToggle === key) : undefined;
    if (!toggle) return false;
    const expanded = isExpanded(toggle);
    if ((action === 'open' && expanded) || (action === 'close' && !expanded)) return true;
    toggle.click();
    if (expanded) toggle.focus();
    return true;
}

export function foldAllSections(action: 'open' | 'close'): boolean {
    const clickedKeys = new Set<string>();
    for (;;) {
        const targets = foldToggles().filter((toggle) => (
            isExpanded(toggle) === (action === 'close')
            && !clickedKeys.has(toggle.dataset.foldToggle ?? '')
        ));
        if (targets.length === 0) return clickedKeys.size > 0;
        flushSync(() => {
            targets.forEach((toggle) => {
                clickedKeys.add(toggle.dataset.foldToggle ?? '');
                toggle.click();
            });
        });
        if (action === 'close') return true;
    }
}

export function focusFoldToggleWhenMounted(key: string, attempts = 8): void {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    const toggle = foldToggles().find((candidate) => candidate.dataset.foldToggle === key);
    if (toggle) {
        toggle.focus();
        return;
    }
    if (attempts > 0) window.setTimeout(() => focusFoldToggleWhenMounted(key, attempts - 1), 50);
}
