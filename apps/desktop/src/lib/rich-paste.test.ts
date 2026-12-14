// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { isPlainPasteShortcut } from './rich-paste';

const pressPlainPaste = (target: HTMLElement) => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'V', code: 'KeyV', ctrlKey: true, shiftKey: true, bubbles: true }));
};

describe('plain paste shortcut (#1684)', () => {
    afterEach(() => {
        vi.useRealTimers();
        Reflect.deleteProperty(navigator, 'clipboard');
        document.body.innerHTML = '';
    });

    it('matches Ctrl+Shift+V and Cmd+Shift+V only', () => {
        expect(isPlainPasteShortcut({ key: 'V', code: 'KeyV', ctrlKey: true, metaKey: false, shiftKey: true, altKey: false })).toBe(true);
        expect(isPlainPasteShortcut({ key: 'v', code: 'KeyV', ctrlKey: false, metaKey: true, shiftKey: true, altKey: false })).toBe(true);
        expect(isPlainPasteShortcut({ key: 'v', code: 'KeyV', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false })).toBe(false);
        expect(isPlainPasteShortcut({ key: 'V', code: 'KeyV', ctrlKey: true, metaKey: false, shiftKey: true, altKey: true })).toBe(false);
    });

    it('reads plain text itself when the web view sends no paste event for the shortcut', async () => {
        vi.useFakeTimers();
        const readText = vi.fn(async () => 'plain words');
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText } });
        const textarea = document.body.appendChild(document.createElement('textarea'));
        textarea.value = 'Hi ';
        textarea.focus();
        textarea.setSelectionRange(3, 3);
        const onInput = vi.fn();
        textarea.addEventListener('input', onInput);

        pressPlainPaste(textarea);
        await vi.advanceTimersByTimeAsync(150);

        expect(readText).toHaveBeenCalledOnce();
        expect(textarea.value).toBe('Hi plain words');
        expect(onInput).toHaveBeenCalled();
    });

    it('leaves the paste to the web view when it sends a paste event', async () => {
        vi.useFakeTimers();
        const readText = vi.fn(async () => 'plain words');
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText } });
        const textarea = document.body.appendChild(document.createElement('textarea'));
        textarea.focus();

        pressPlainPaste(textarea);
        textarea.dispatchEvent(new Event('paste', { bubbles: true }));
        await vi.advanceTimersByTimeAsync(150);

        expect(readText).not.toHaveBeenCalled();
        expect(textarea.value).toBe('');
    });
});
