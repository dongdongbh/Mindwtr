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
