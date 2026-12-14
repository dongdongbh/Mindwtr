// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { isPlainPasteShortcut, pasteRichNote } from './rich-paste';
import type { ClipboardEvent as ReactClipboardEvent } from 'react';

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

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR4nGOQq7hDEmIY1TCqYfhqAAD2K3IQoc2C5QAAAABJRU5ErkJggg==';

const pasteEvent = (textarea: HTMLTextAreaElement, html: string, preventDefault = vi.fn()) => ({
    clipboardData: { getData: (type: string) => (type === 'text/html' ? html : 'text'), files: [], items: [], types: ['text/html'] },
    currentTarget: textarea,
    preventDefault,
}) as unknown as ReactClipboardEvent<HTMLTextAreaElement>;

describe('pasteRichNote (#1684)', () => {
    afterEach(() => {
        document.body.innerHTML = '';
    });

    it('inserts Markdown into an uncontrolled note field at the caret', async () => {
        const textarea = document.body.appendChild(document.createElement('textarea'));
        textarea.value = 'Section: ';
        textarea.setSelectionRange(9, 9);
        const preventDefault = vi.fn();
        pasteRichNote(pasteEvent(textarea, '<p>See <a href="https://example.com">site</a></p><ol><li>One</li></ol>', preventDefault));
        expect(preventDefault).toHaveBeenCalledOnce();
        await vi.waitFor(() => expect(textarea.value).toBe('Section: See [site](https://example.com)\n\n1. One'));
    });

    it('saves pasted pictures through the importer and shows them in place', async () => {
        const textarea = document.body.appendChild(document.createElement('textarea'));
        const importImage = vi.fn(async (file: File) => [{ id: 'note-image', kind: 'file' as const, title: file.name, uri: '/a/note-image.png', createdAt: '', updatedAt: '' }]);
        pasteRichNote(pasteEvent(textarea, `<p><b>Plan</b></p><p><img src="${PNG}" alt="chart"></p>`), importImage);
        await vi.waitFor(() => expect(textarea.value).toBe('**Plan**\n\n![chart](mindwtr://attachment/note-image)'));
        expect(importImage.mock.calls[0][0]).toMatchObject({ type: 'image/png', name: 'pasted-image-1.png' });
    });

    it('leaves pictures out when the field cannot save them', async () => {
        const textarea = document.body.appendChild(document.createElement('textarea'));
        pasteRichNote(pasteEvent(textarea, `<p><b>Plan</b></p><p><img src="${PNG}" alt="chart"></p>`));
        await vi.waitFor(() => expect(textarea.value).toBe('**Plan**'));
    });

    it('appends the text at the end when the note changed while pictures were saving', async () => {
        const textarea = document.body.appendChild(document.createElement('textarea'));
        textarea.value = 'Start';
        textarea.setSelectionRange(0, 0);
        let finish!: (value: { id: string; kind: 'file'; title: string; uri: string; createdAt: string; updatedAt: string }[]) => void;
        const importImage = vi.fn(() => new Promise<{ id: string; kind: 'file'; title: string; uri: string; createdAt: string; updatedAt: string }[]>((resolve) => { finish = resolve; }));
        pasteRichNote(pasteEvent(textarea, `<p><b>Plan</b><img src="${PNG}" alt="c"></p>`), importImage);
        await vi.waitFor(() => expect(importImage).toHaveBeenCalled());
        textarea.value = 'Start typed';
        finish([{ id: 'late', kind: 'file', title: 'x', uri: '/x.png', createdAt: '', updatedAt: '' }]);
        await vi.waitFor(() => expect(textarea.value).toBe('Start typed**Plan**![c](mindwtr://attachment/late)'));
    });
});
