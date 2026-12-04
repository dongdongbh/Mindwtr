import { useEffect, type RefObject } from 'react';

const MENU_ITEM_SELECTOR = '[role^="menuitem"]:not(:disabled)';

const menuItems = (menu: HTMLElement | null): HTMLElement[] => (
    Array.from(menu?.querySelectorAll<HTMLElement>(MENU_ITEM_SELECTOR) ?? [])
);

function targetMenuItemIndex(key: string, current: number, count: number): number | null {
    switch (key) {
        case 'Home': return 0;
        case 'End': return count - 1;
        case 'ArrowDown': return current < 0 ? 0 : (current + 1) % count;
        case 'ArrowUp': return current < 0 ? count - 1 : (current - 1 + count) % count;
        default: return null;
    }
}

export function useMenuKeyboard(open: boolean, menuRef: RefObject<HTMLElement | null>, onEscape: () => void): void {
    useEffect(() => {
        if (!open) return;
        menuItems(menuRef.current)[0]?.focus();
        const handleKey = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                event.preventDefault();
                onEscape();
                return;
            }
            const menu = menuRef.current;
            if (!menu || !(event.target instanceof HTMLElement) || !menu.contains(event.target)) return;
            const items = menuItems(menu);
            if (items.length === 0) return;
            const index = targetMenuItemIndex(event.key, items.indexOf(event.target), items.length);
            if (index === null) return;
            event.preventDefault();
            items[index].focus();
        };
        window.addEventListener('keydown', handleKey);
        return () => window.removeEventListener('keydown', handleKey);
    }, [open]);
}
