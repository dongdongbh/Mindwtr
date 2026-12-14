import { convertHtmlPasteToMarkdown, fillHtmlPasteImages } from '../../../packages/core/src/html-paste';


type Reply = { ok: true; value: { markdown: string | null } } | { ok: false; error: { code: string; message: string } };

export const HTML_PASTE_INPUT_LIMIT = 8_000_000;

export const readHtmlPaste = (input: { html?: unknown } | null | undefined): Reply => {
    if (!input || typeof input.html !== 'string' || input.html.length > HTML_PASTE_INPUT_LIMIT) {
        return { ok: false, error: { code: 'INVALID_INPUT', message: 'Pasted HTML up to 8 MB is required' } };
    }
    const result = convertHtmlPasteToMarkdown(input.html);
    if (!result?.isRich) return { ok: true, value: { markdown: null } };
    const markdown = fillHtmlPasteImages(result.markdown, result.images, new Map());
    return { ok: true, value: { markdown: markdown.trim() ? markdown : null } };
};
