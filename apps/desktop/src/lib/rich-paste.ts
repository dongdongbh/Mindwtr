import type { ClipboardEvent } from 'react';
import {
    convertHtmlPasteToMarkdown,
    decodeDataImageUri,
    fillHtmlPasteImages,
    isMarkdownCodePosition,
    type Attachment,
    type HtmlPasteImage,
} from '@mindwtr/core';
import { getClipboardImageFiles, getImageExtension } from './clipboard-images';
import { logInfo } from './app-log';

export type RichNotePaste = {
    markdown: string;
    images: HtmlPasteImage[];
    files: Map<string, File>;
};

export type NotePastePlan =
    | { kind: 'plain' }
    | { kind: 'default' }
    | { kind: 'rich'; paste: RichNotePaste };

const PLAIN_PASTE_FALLBACK_MS = 100;
let plainPasteRequest: { pasted: boolean } | null = null;

export function isPlainPasteShortcut(event: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>): boolean {
    return (event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey
        && (event.code === 'KeyV' || event.key.toLowerCase() === 'v');
}

function pastePlainTextFromClipboard(target: HTMLTextAreaElement): void {
    if (document.activeElement !== target || typeof navigator === 'undefined' || !navigator.clipboard?.readText) return;
    void navigator.clipboard.readText()
        .then((text) => {
            if (text && document.activeElement === target) insertTextAtSelection(target, text);
        })
        .catch(() => undefined);
}

if (typeof window !== 'undefined') {
    window.addEventListener('keydown', (event) => {
        if (!isPlainPasteShortcut(event)) return;
        const request = { pasted: false };
        plainPasteRequest = request;
        const target = event.target;
        window.setTimeout(() => {
            if (plainPasteRequest !== request) return;
            plainPasteRequest = null;
            if (!request.pasted && target instanceof HTMLTextAreaElement) pastePlainTextFromClipboard(target);
        }, PLAIN_PASTE_FALLBACK_MS);
    }, true);
    window.addEventListener('paste', () => {
        if (plainPasteRequest) plainPasteRequest.pasted = true;
    }, true);
}

function consumePlainPasteRequest(): boolean {
    const requested = plainPasteRequest !== null;
    plainPasteRequest = null;
    return requested;
}

function dataImageToFile(src: string, index: number): File | null {
    const decoded = decodeDataImageUri(src);
    if (!decoded) return null;
    try {
        const binary = atob(decoded.base64);
        const bytes = new Uint8Array(binary.length);
        for (let offset = 0; offset < binary.length; offset += 1) bytes[offset] = binary.charCodeAt(offset);
        const file = new File([bytes], 'pasted-image', { type: decoded.mimeType });
        return new File([file], `pasted-image-${index + 1}.${getImageExtension(file)}`, { type: decoded.mimeType });
    } catch {
        return null;
    }
}

export function planNotePaste(data: DataTransfer | null, textarea: HTMLTextAreaElement): NotePastePlan {
    if (consumePlainPasteRequest()) return { kind: 'plain' };
    const html = data?.getData('text/html');
    if (!data || !html) return { kind: 'default' };
    if (isMarkdownCodePosition(textarea.value, textarea.selectionStart ?? textarea.value.length)) return { kind: 'default' };
    const result = convertHtmlPasteToMarkdown(html);
    if (!result || !result.isRich) return { kind: 'default' };
    const clipboardImages = getClipboardImageFiles(data);
    if (clipboardImages.length > 0 && !result.hasText) return { kind: 'default' };

    const files = new Map<string, File>();
    const localImageCount = result.images.filter((image) => image.source === 'local').length;
    const clipboardFillsLocalImages = localImageCount === clipboardImages.length;
    let nextClipboardImage = 0;
    result.images.forEach((image, index) => {
        if (image.source === 'data') {
            const file = dataImageToFile(image.src, index);
            if (file) files.set(image.token, file);
            return;
        }
        if (!clipboardFillsLocalImages) return;
        const clipboardImage = clipboardImages[nextClipboardImage];
        nextClipboardImage += 1;
        files.set(image.token, new File([clipboardImage], `pasted-image-${index + 1}.${getImageExtension(clipboardImage)}`, { type: clipboardImage.type }));
    });
    return { kind: 'rich', paste: { markdown: result.markdown, images: result.images, files } };
}

function logRichPasteImages(paste: RichNotePaste, saved: number): void {
    if (paste.images.length === 0) return;
    void logInfo('Rich paste images saved as attachments', {
        scope: 'attachment',
        extra: {
            releaseCheck: 'v1.4.1/rich-html-paste-images',
            images: paste.images.length,
            withData: paste.files.size,
            saved,
        },
    });
}

export async function resolveRichPasteMarkdown(
    paste: RichNotePaste,
    importImage: (file: File) => Promise<Attachment[] | null>,
): Promise<string | null> {
    const attachmentIds = new Map<string, string>();
    for (const [token, file] of paste.files) {
        let imported: Attachment[] | null;
        try {
            imported = await importImage(file);
        } catch {
            imported = [];
        }
        if (imported === null) return null;
        if (imported[0]) attachmentIds.set(token, imported[0].id);
    }
    logRichPasteImages(paste, attachmentIds.size);
    return fillHtmlPasteImages(paste.markdown, paste.images, attachmentIds);
}

export function insertTextAtSelection(textarea: HTMLTextAreaElement, text: string): void {
    textarea.focus();
    if (typeof document.execCommand === 'function' && document.execCommand('insertText', false, text)) return;
    textarea.setRangeText(text, textarea.selectionStart, textarea.selectionEnd, 'end');
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
}

export type PastedImageImporter = (file: File) => Promise<Attachment[] | null>;

const importNothing: PastedImageImporter = async () => [];

export function pasteRichNote(event: ClipboardEvent<HTMLTextAreaElement>, importImage: PastedImageImporter = importNothing): void {
    const textarea = event.currentTarget;
    const plan = planNotePaste(event.clipboardData, textarea);
    if (plan.kind !== 'rich') return;
    event.preventDefault();
    const pastedValue = textarea.value;
    const pastedStart = textarea.selectionStart;
    const pastedEnd = textarea.selectionEnd;
    void resolveRichPasteMarkdown(plan.paste, importImage).then((markdown) => {
        if (!markdown || !textarea.isConnected) return;
        if (textarea.value === pastedValue) textarea.setSelectionRange(pastedStart, pastedEnd);
        else textarea.setSelectionRange(textarea.value.length, textarea.value.length);
        insertTextAtSelection(textarea, markdown);
    });
}
