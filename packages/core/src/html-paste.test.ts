import { describe, expect, it } from 'vitest';
import {
    convertHtmlPasteToMarkdown,
    decodeDataImageUri,
    fillHtmlPasteImages,
    HTML_PASTE_MAX_LENGTH,
    isMarkdownCodePosition,
} from './html-paste';

const PNG_DATA = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

const convert = (html: string) => {
    const result = convertHtmlPasteToMarkdown(html);
    if (!result) throw new Error('expected a result');
    return result;
};

const fillAll = (html: string) => {
    const result = convert(html);
    const ids = new Map(result.images.map((image, index) => [image.token, `att-${index + 1}`]));
    return fillHtmlPasteImages(result.markdown, result.images, ids);
};

const GMAIL = `<meta charset="utf-8"><div dir="ltr"><div>Hi Sam,</div><div><br></div><div>The plan is in <a href="https://docs.example.com/plan?id=1&amp;view=2" target="_blank">the shared doc</a>. Please <b>review it by Friday</b>.</div><div><br></div><div>Steps:</div><ul><li>Read the <i>summary</i></li><li>Leave comments<ul><li>on the budget</li><li>on the timeline</li></ul></li></ul><div><img src="${PNG_DATA}" alt="chart.png" width="400" height="300"><br></div><div><br></div><div class="gmail_signature">Thanks,<br>Alex</div></div><img src="https://mail.example.com/track/open?u=42" width="1" height="1" alt="">`;

const OUTLOOK = `<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><meta name=Generator content="Microsoft Word 15"><style><!-- p.MsoNormal {margin:0cm;} --></style><!--[if gte mso 9]><xml><o:shapedefaults v:ext="edit" spidmax="1026" /></xml><![endif]--></head><body lang=EN-US><!--StartFragment--><p class=MsoNormal>Hello team,<o:p></o:p></p><p class=MsoNormal><o:p>&nbsp;</o:p></p><p class=MsoNormal>Agenda for <b>Monday</b>:<o:p></o:p></p><p class=MsoListParagraphCxSpFirst style='text-indent:-18.0pt;mso-list:l0 level1 lfo1'><![if !supportLists]><span style='font-family:Symbol'>·<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; </span></span><![endif]>Budget review<o:p></o:p></p><p class=MsoListParagraphCxSpLast style='text-indent:-18.0pt;mso-list:l0 level2 lfo1'><![if !supportLists]><span>o<span>&nbsp;&nbsp; </span></span><![endif]>Q3 numbers<o:p></o:p></p><p class=MsoNormal><img width=200 height=100 src="file:///C:/Users/Sam/AppData/Local/Temp/msohtmlclip1/01/clip_image001.png" alt="Logo"><o:p></o:p></p><p class=MsoNormal>See <a href="https://contoso.sharepoint.com/sites/team">SharePoint</a><o:p></o:p></p><!--EndFragment--></body></html>`;

const APPLE_MAIL = `<html><head><meta http-equiv="content-type" content="text/html; charset=utf-8"></head><body style="overflow-wrap: break-word;"><div>Hi,</div><div><br></div><div>Photos from the site visit:</div><div><img apple-inline="yes" id="ABC" src="cid:F1B2C3D4-0001@apple.com" alt="IMG_0001.jpeg"></div><blockquote type="cite"><div>On Monday, Jo wrote:</div><div>Can you send the <span style="font-weight: bold;">photos</span>?</div></blockquote><div><font color="#5856d6">Cheers</font></div></body></html>`;

describe('convertHtmlPasteToMarkdown', () => {
    it('converts a Gmail message with links, emphasis, nested lists, an inline image and a tracking pixel', () => {
        const result = convert(GMAIL);
        expect(result.isRich).toBe(true);
        expect(result.hasText).toBe(true);
        expect(result.images).toEqual([expect.objectContaining({ source: 'data', alt: 'chart.png', src: PNG_DATA })]);
        expect(result.markdown).not.toContain('track/open');
        expect(fillAll(GMAIL)).toBe([
            'Hi Sam,',
            '',
            'The plan is in [the shared doc](https://docs.example.com/plan?id=1&view=2). Please **review it by Friday**.',
            '',
            'Steps:',
            '',
            '- Read the *summary*',
            '- Leave comments',
            '  - on the budget',
            '  - on the timeline',
            '',
            '![chart.png](mindwtr://attachment/att-1)',
            '',
            'Thanks,',
            'Alex',
        ].join('\n'));
    });

    it('converts Outlook desktop HTML with mso lists, spacer paragraphs and a file image', () => {
        const result = convert(OUTLOOK);
        expect(result.images).toEqual([expect.objectContaining({ source: 'local', alt: 'Logo' })]);
        expect(fillAll(OUTLOOK)).toBe([
            'Hello team,',
            '',
            'Agenda for **Monday**:',
            '- Budget review',
            '    - Q3 numbers',
            '![Logo](mindwtr://attachment/att-1)',
            'See [SharePoint](https://contoso.sharepoint.com/sites/team)',
        ].join('\n'));
        expect(result.markdown).not.toContain('MsoNormal');
        expect(result.markdown).not.toContain('shapedefaults');
    });

    it('converts Apple Mail HTML with a cid image and a quoted reply', () => {
        const result = convert(APPLE_MAIL);
        expect(result.images).toEqual([expect.objectContaining({ source: 'local', src: 'cid:F1B2C3D4-0001@apple.com' })]);
        expect(fillHtmlPasteImages(result.markdown, result.images, new Map())).toBe([
            'Hi,',
            '',
            'Photos from the site visit:',
            '',
            '> On Monday, Jo wrote:',
            '> Can you send the **photos**?',
            '',
            'Cheers',
        ].join('\n'));
    });

    it('drops scripts, styles, event handlers and unsafe links', () => {
        const result = convert('<p onclick="alert(1)">Safe <script>alert("x")</script><style>p{color:red}</style><a href="javascript:alert(1)">click</a> <a href="data:text/html,hi">data</a> <iframe src="https://evil.example"></iframe>end</p>');
        expect(result.markdown).toBe('Safe click data end');
        expect(result.markdown).not.toMatch(/alert|script|javascript|iframe|color/);
    });

    it.each(['https:', ' https: ', 'https://', 'obsidian:', 'things:', 'mailto:'])('pastes a link that is only a type, %s, as plain text', (href) => {
        expect(convert(`<p><b>See</b> <a href="${href}">the plan</a></p>`).markdown).toBe('**See** the plan');
    });

    it('keeps remote images as links, never as embedded images, and drops hidden or tiny ones', () => {
        const result = convert('<p>Logo <img src="https://cdn.example.com/logo (1).png" alt="Company logo"> <img src="https://cdn.example.com/x.png"><img src="https://t.example.com/p.gif" style="width:1px;height:1px"><img src="https://t.example.com/q.gif" style="display:none"></p>');
        expect(result.markdown).toBe('Logo [Company logo](https://cdn.example.com/logo%20%281%29.png) [Image](https://cdn.example.com/x.png)');
        expect(result.markdown).not.toContain('![');
        expect(result.images).toEqual([]);
    });

    it('drops cid and blob images that get no data without leaving a broken reference', () => {
        const result = convert('<div>Before</div><div><img src="cid:abc@mail"></div><ul><li><img src="blob:https://x/1"></li><li>Item</li></ul><div>After</div>');
        expect(result.images.map((image) => image.source)).toEqual(['local', 'local']);
        expect(fillHtmlPasteImages(result.markdown, result.images, new Map())).toBe('Before\n\n- Item\n\nAfter');
    });

    it('keeps an image inside a link', () => {
        expect(fillAll(`<a href="https://example.com"><img src="${PNG_DATA}" alt="Banner"></a>`))
            .toBe('[![Banner](mindwtr://attachment/att-1)](https://example.com)');
        expect(convert('<a href="https://example.com"><img src="https://cdn.example.com/b.png" alt="Banner"></a>').markdown)
            .toBe('[Banner](https://example.com)');
    });

    it('rejects svg and non-image data URIs', () => {
        const result = convert('<p>a<img src="data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="><img src="data:text/html;base64,PGI+"></p>');
        expect(result.images).toEqual([]);
        expect(result.markdown).toBe('a');
    });

    it('turns layout tables into text rows and data tables into Markdown tables', () => {
        const layout = convert('<table role="presentation"><tr><td><table><tr><td>Order</td><td>#123</td></tr></table></td></tr><tr><td><p>Ships <b>today</b></p></td></tr></table>');
        expect(layout.markdown).toBe('Order #123\nShips **today**');
        const data = convert('<table><thead><tr><th>Item</th><th>Qty</th></tr></thead><tbody><tr><td>Pens | blue</td><td>2</td></tr><tr><td>Paper</td></tr></tbody></table>');
        expect(data.markdown).toBe('| Item | Qty |\n| --- | --- |\n| Pens \\| blue | 2 |\n| Paper |  |');
    });

    it('converts headings, code, quotes, rules and Google Docs styles', () => {
        const result = convert('<b style="font-weight:normal" id="docs-internal-guid-1"><h2>Plan</h2><p><span style="font-weight:700">Bold</span> and <span style="font-style:italic">italic</span> and <span style="text-decoration:line-through">gone</span></p><pre><code class="language-ts">const a = 1;\n\nif (a) {\n  go();\n}</code></pre><hr><p>Use <code>npm i</code></p></b>');
        expect(result.markdown).toBe([
            '## Plan',
            '',
            '**Bold** and *italic* and ~~gone~~',
            '',
            '```ts',
            'const a = 1;',
            '',
            'if (a) {',
            '  go();',
            '}',
            '```',
            '',
            '---',
            '',
            'Use `npm i`',
        ].join('\n'));
    });

    it('keeps source text as written, like a plain text paste, and escapes only brackets in link text', () => {
        const result = convert('<p><b>Note:</b> 2 * 3 = 6, snake_case and &lt;jo@example.com&gt;</p><p>1. first</p><p><a href="https://example.com">[draft] notes</a></p>');
        expect(result.markdown).toBe('**Note:** 2 * 3 = 6, snake_case and <jo@example.com>\n\n1. first\n\n[\\[draft\\] notes](https://example.com)');
    });

    it('caps heading levels at three', () => {
        expect(convert('<h5>Small heading</h5>').markdown).toBe('### Small heading');
    });

    it('reports plain text HTML as not rich so the caller keeps text/plain', () => {
        const result = convert('<div><span style="white-space:pre">    indented code</span></div><div>second line</div>');
        expect(result.isRich).toBe(false);
        expect(convert('<p>Just a paragraph.</p>').isRich).toBe(false);
    });

    it('reports image-only HTML as having no text', () => {
        const result = convert('<meta charset="utf-8"><img src="https://example.com/a.png" alt="">');
        expect(result.hasText).toBe(false);
        expect(result.isRich).toBe(true);
    });

    it('strips the private token characters from pasted text', () => {
        const result = convert('<p>a\uE0000\uE001b <b>c</b></p>');
        expect(result.markdown).toBe('a0b **c**');
        expect(fillHtmlPasteImages(result.markdown, result.images, new Map())).toBe('a0b **c**');
    });

    it('decodes entities and starts ordered lists at the given number', () => {
        expect(convert('<ol start="3"><li>Caf&eacute; &amp; tea &#8212; &#x1F600;</li><li>Two</li></ol>').markdown)
            .toBe('3. Café & tea — 😀\n4. Two');
    });

    it('returns null for empty or oversized input', () => {
        expect(convertHtmlPasteToMarkdown('')).toBeNull();
        expect(convertHtmlPasteToMarkdown('x'.repeat(HTML_PASTE_MAX_LENGTH + 1))).toBeNull();
    });

    it('converts a large deeply nested email quickly', () => {
        const row = '<tr><td style="padding:4px"><table><tr><td><a href="https://example.com/item">Item</a> <b>bold</b> text &amp; more</td></tr></table></td></tr>';
        const html = `${'<div>'.repeat(500)}<table>${row.repeat(8000)}</table>${'</div>'.repeat(500)}`;
        expect(html.length).toBeGreaterThan(1_000_000);
        const started = performance.now();
        const result = convert(html);
        const elapsed = performance.now() - started;
        expect(result.markdown.split('\n')).toHaveLength(8000);
        expect(elapsed).toBeLessThan(2000);
    });
});

describe('decodeDataImageUri', () => {
    it('accepts base64 raster images only', () => {
        expect(decodeDataImageUri(PNG_DATA)).toEqual({ mimeType: 'image/png', base64: PNG_DATA.split(',')[1] });
        expect(decodeDataImageUri('data:image/jpg;base64,AAAA')).toEqual({ mimeType: 'image/jpeg', base64: 'AAAA' });
        expect(decodeDataImageUri('data:image/svg+xml;base64,AAAA')).toBeNull();
        expect(decodeDataImageUri('data:image/png,raw')).toBeNull();
    });
});

describe('isMarkdownCodePosition', () => {
    it('detects fenced code blocks and inline code', () => {
        const value = 'text\n```\ncode here\n```\nafter `inline` end';
        expect(isMarkdownCodePosition(value, 2)).toBe(false);
        expect(isMarkdownCodePosition(value, value.indexOf('code here') + 2)).toBe(true);
        expect(isMarkdownCodePosition(value, value.indexOf('after'))).toBe(false);
        expect(isMarkdownCodePosition(value, value.indexOf('inline') + 2)).toBe(true);
        expect(isMarkdownCodePosition(value, value.length)).toBe(false);
        expect(isMarkdownCodePosition('```\nunclosed', 12)).toBe(true);
    });
});
