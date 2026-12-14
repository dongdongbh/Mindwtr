import { describe, expect, it } from 'vitest';
import { createMarkdownLinkLookup, parseMarkdownBlocks, resolveMarkdownBlocks } from './markdown-blocks';
import type { Attachment } from './types';

const image = (overrides: Partial<Attachment> = {}): Attachment => ({
    id: 'img-1',
    kind: 'file',
    title: 'clipboard.png',
    uri: '/attachments/img-1.png',
    mimeType: 'image/png',
    createdAt: '2026-12-14T00:00:00.000Z',
    updatedAt: '2026-12-14T00:00:00.000Z',
    ...overrides,
});

describe('attachment image blocks', () => {
    it('gives a whole-line attachment image its own block, even inside a paragraph', () => {
        const blocks = parseMarkdownBlocks('Before\n![Image](mindwtr://attachment/img-1)\nAfter');
        expect(blocks.map((block) => block.type === 'paragraph' ? block.text : block.type)).toEqual([
            'Before',
            '![Image](mindwtr://attachment/img-1)',
            'After',
        ]);
    });

    it('resolves a live image attachment of the task to an image block', () => {
        const lookup = createMarkdownLinkLookup([], [], [image()]);
        expect(resolveMarkdownBlocks('![Screenshot](mindwtr://attachment/img-1)', lookup)).toEqual([
            { type: 'image', start: 0, end: 1, alt: 'Screenshot', attachmentId: 'img-1' },
        ]);
    });

    it.each([
        ['an unknown attachment', []],
        ['a deleted attachment', [image({ deletedAt: '2026-12-14T01:00:00.000Z' })]],
        ['a link attachment', [image({ kind: 'link', uri: 'https://example.com/a.png' })]],
        ['a non-image file', [image({ uri: '/attachments/img-1.pdf', mimeType: 'application/pdf' })]],
    ])('keeps %s as text', (_label, attachments) => {
        const lookup = createMarkdownLinkLookup([], [], attachments as Attachment[]);
        const [block] = resolveMarkdownBlocks('![Image](mindwtr://attachment/img-1)', lookup);
        expect(block.type).toBe('paragraph');
    });

    it('keeps the image line as text when the caller passes no attachments', () => {
        const [block] = resolveMarkdownBlocks('![Image](mindwtr://attachment/img-1)', createMarkdownLinkLookup([], []));
        expect(block.type).toBe('paragraph');
    });
});
