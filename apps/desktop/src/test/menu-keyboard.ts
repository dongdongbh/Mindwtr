import { fireEvent } from '@testing-library/react';
import { expect } from 'vitest';

export function expectMenuArrowKeys(menu: HTMLElement): void {
    const items = Array.from(menu.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)'));
    const press = (key: string) => expect(fireEvent.keyDown(document.activeElement ?? document.body, { key })).toBe(false);
    expect(items[0]).toHaveFocus();
    items.forEach((_, index) => {
        press('ArrowDown');
        expect(items[(index + 1) % items.length]).toHaveFocus();
    });
    press('ArrowUp');
    expect(items[items.length - 1]).toHaveFocus();
    press('Home');
    expect(items[0]).toHaveFocus();
    press('End');
    expect(items[items.length - 1]).toHaveFocus();
}
