import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { HTML_PASTE_INPUT_LIMIT, readHtmlPaste } from './host-html-paste';


describe('HTML paste through core\'s converter', () => {
    it('keeps links as Markdown, turns a remote picture into a link and drops an embedded one', () => {
        const html = '<p>Read <a href="https://example.com/docs">the docs</a> today</p>'
            + '<p><img src="https://example.com/pic.png" alt="Chart" width="200"></p>'
            + '<p><img src="data:image/png;base64,iVBORw0KGgo=" alt="Inline"></p>';
        expect(readHtmlPaste({ html })).toEqual({ ok: true, value: {
            markdown: 'Read [the docs](https://example.com/docs) today\n\n[Chart](https://example.com/pic.png)',
        } });
    });

    it('leaves plain HTML to the normal text paste', () => {
        expect(readHtmlPaste({ html: '<span>just words</span>' })).toEqual({ ok: true, value: { markdown: null } });
        expect(readHtmlPaste({ html: '' })).toEqual({ ok: true, value: { markdown: null } });
    });

    it('refuses a missing or oversized input', () => {
        expect(readHtmlPaste({})).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
        expect(readHtmlPaste({ html: 'x'.repeat(HTML_PASTE_INPUT_LIMIT + 1) })).toMatchObject({ ok: false });
    });

    it('is a menu read in host-entry', () => {
        expect(readFileSync(new URL('./host-entry.ts', import.meta.url), 'utf8')).toContain('htmlPaste: (input) => readHtmlPaste(input),');
    });
});
