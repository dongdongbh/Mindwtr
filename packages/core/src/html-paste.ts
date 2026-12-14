import { isSafeMarkdownExternalHref } from './markdown-links';

export type HtmlPasteImageSource = 'data' | 'local';

export type HtmlPasteImage = {
    token: string;
    src: string;
    alt: string;
    source: HtmlPasteImageSource;
};

export type HtmlPasteResult = {
    markdown: string;
    images: HtmlPasteImage[];
    isRich: boolean;
    hasText: boolean;
};

export const HTML_PASTE_MAX_LENGTH = 64 * 1024 * 1024;

const MAX_TREE_DEPTH = 100;
const TOKEN_START = '';
const TOKEN_END = '';
const TOKEN_PATTERN = /(\d+)/g;
const DATA_IMAGE_PATTERN = /^data:(image\/(?:png|jpeg|jpg|gif|webp|bmp));base64,([a-z0-9+/=\s]+)$/i;
const LOCAL_IMAGE_PATTERN = /^(?:cid|file|blob|webkit-fake-url):/i;
const REMOTE_IMAGE_PATTERN = /^https?:\/\//i;

type HtmlElement = { tag: string; attrs: Record<string, string>; children: HtmlNode[] };
type HtmlNode = HtmlElement | string;

const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const RAW_TEXT_TAGS = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript', 'template']);
const DROPPED_TAGS = new Set([
    ...RAW_TEXT_TAGS, 'head', 'meta', 'link', 'object', 'embed', 'svg', 'math', 'canvas', 'video', 'audio',
    'select', 'input', 'xml', 'base', 'area', 'map', 'col', 'colgroup', 'source', 'track', 'param',
]);
const BLOCK_TAGS = new Set([
    'address', 'article', 'aside', 'blockquote', 'body', 'caption', 'center', 'dd', 'details', 'dialog', 'div', 'dl', 'dt',
    'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'hr',
    'html', 'li', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'summary', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead',
    'tr', 'ul',
]);
const P_SCOPE_BOUNDARIES = new Set(['table', 'td', 'th', 'caption', 'button', 'template', '#root']);
const P_TAGS = new Set(['p']);
const LI_TAGS = new Set(['li']);
const LI_BOUNDARIES = new Set(['ul', 'ol', 'table', '#root']);
const DEFINITION_TAGS = new Set(['dt', 'dd']);
const DEFINITION_BOUNDARIES = new Set(['dl', 'table', '#root']);
const ROW_TAGS = new Set(['tr']);
const ROW_BOUNDARIES = new Set(['table', '#root']);
const CELL_TAGS = new Set(['td', 'th']);
const CELL_BOUNDARIES = new Set(['tr', 'table', '#root']);
const NAMED_ENTITIES: Record<string, string> = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', reg: '®', trade: '™',
    hellip: '…', mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', sbquo: '‚', bdquo: '„',
    bull: '•', middot: '·', euro: '€', pound: '£', yen: '¥', cent: '¢', sect: '§', para: '¶', deg: '°',
    plusmn: '±', times: '×', divide: '÷', laquo: '«', raquo: '»', iexcl: '¡', iquest: '¿', shy: '', zwnj: '‌',
    zwj: '‍', ensp: ' ', emsp: ' ', thinsp: ' ', larr: '←', rarr: '→', uarr: '↑', darr: '↓',
    hearts: '♥', eacute: 'é', egrave: 'è', ecirc: 'ê', aacute: 'á', agrave: 'à', acirc: 'â', iacute: 'í', oacute: 'ó', ocirc: 'ô', uacute: 'ú', ccedil: 'ç', ntilde: 'ñ', auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', Eacute: 'É', szlig: 'ß', aring: 'å', oslash: 'ø', aelig: 'æ', check: '✓', prime: '′', Prime: '″', frac12: '½', frac14: '¼', frac34: '¾', micro: 'µ',
};
const LEGACY_ENTITIES = new Set(['amp', 'lt', 'gt', 'quot', 'nbsp']);

function decodeEntities(text: string): string {
    if (text.indexOf('&') === -1) return text;
    return text.replace(/&(#\d{1,8}|#x[0-9a-f]{1,8}|[a-z][a-z0-9]{1,31})(;?)/gi, (match, name: string, semicolon: string) => {
        if (name[0] === '#') {
            const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
            if (!code || code > 0x10FFFF || (code >= 0xD800 && code <= 0xDFFF)) return '�';
            return String.fromCodePoint(code);
        }
        const decoded = NAMED_ENTITIES[name];
        if (decoded === undefined) return match;
        if (!semicolon && !LEGACY_ENTITIES.has(name)) return match;
        return decoded;
    });
}

function extractFragment(html: string): string {
    const start = html.indexOf('<!--StartFragment-->');
    const end = html.indexOf('<!--EndFragment-->');
    if (start === -1 || end === -1 || end < start) return html;
    return html.slice(start + '<!--StartFragment-->'.length, end);
}

const START_TAG_PATTERN = /<([a-zA-Z][^\s/>]*)/y;
const ATTRIBUTE_PATTERN = /[\s/]*([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/y;
const TAG_CLOSE_PATTERN = /[\s/]*(\/?)>/y;
const END_TAG_PATTERN = /<\/([a-zA-Z][^\s/>]*)[^>]*>/y;
const SUPPORT_LISTS_PATTERN = /<!\[if\s+!supportLists\]>/iy;
const ENDIF_PATTERN = /<!\[endif\]>/gi;

function parseHtml(html: string): HtmlElement {
    const root: HtmlElement = { tag: '#root', attrs: {}, children: [] };
    const stack: HtmlElement[] = [root];
    const top = () => stack[stack.length - 1];
    const appendText = (text: string) => {
        if (!text) return;
        top().children.push(decodeEntities(text).replace(/[]/g, ''));
    };
    const popTo = (index: number) => {
        stack.length = Math.max(1, index);
    };
    const findOpen = (tags: Set<string>, boundaries: Set<string>): number => {
        for (let index = stack.length - 1; index > 0; index -= 1) {
            const tag = stack[index].tag;
            if (tags.has(tag)) return index;
            if (boundaries.has(tag)) return -1;
        }
        return -1;
    };
    const closeImplied = (tag: string) => {
        if (BLOCK_TAGS.has(tag)) {
            const openP = findOpen(P_TAGS, P_SCOPE_BOUNDARIES);
            if (openP > 0) popTo(openP);
        }
        if (tag === 'li') {
            const index = findOpen(LI_TAGS, LI_BOUNDARIES);
            if (index > 0) popTo(index);
        } else if (tag === 'dt' || tag === 'dd') {
            const index = findOpen(DEFINITION_TAGS, DEFINITION_BOUNDARIES);
            if (index > 0) popTo(index);
        } else if (tag === 'tr') {
            const index = findOpen(ROW_TAGS, ROW_BOUNDARIES);
            if (index > 0) popTo(index);
        } else if (tag === 'td' || tag === 'th') {
            const index = findOpen(CELL_TAGS, CELL_BOUNDARIES);
            if (index > 0) popTo(index);
        }
    };

    let index = 0;
    const length = html.length;
    while (index < length) {
        const lt = html.indexOf('<', index);
        if (lt === -1) {
            appendText(html.slice(index));
            break;
        }
        if (lt > index) appendText(html.slice(index, lt));
        index = lt;

        if (html.startsWith('<!--', index)) {
            const end = html.indexOf('-->', index + 4);
            index = end === -1 ? length : end + 3;
            continue;
        }
        const next = html[index + 1];
        if (next === '!' || next === '?') {
            SUPPORT_LISTS_PATTERN.lastIndex = index;
            if (SUPPORT_LISTS_PATTERN.test(html)) {
                ENDIF_PATTERN.lastIndex = SUPPORT_LISTS_PATTERN.lastIndex;
                const endif = ENDIF_PATTERN.exec(html);
                const markerEnd = endif ? endif.index : length;
                const marker = decodeEntities(html.slice(SUPPORT_LISTS_PATTERN.lastIndex, markerEnd).replace(/<[^>]*>/g, ''))
                    .replace(/\s+/g, ' ')
                    .trim();
                top().attrs['x-mso-marker'] = marker;
                index = endif ? ENDIF_PATTERN.lastIndex : length;
                continue;
            }
            const end = html.indexOf('>', index);
            index = end === -1 ? length : end + 1;
            continue;
        }
        if (next === '/') {
            END_TAG_PATTERN.lastIndex = index;
            const endMatch = END_TAG_PATTERN.exec(html);
            if (!endMatch) {
                appendText('<');
                index += 1;
                continue;
            }
            index = END_TAG_PATTERN.lastIndex;
            const tag = endMatch[1].toLowerCase();
            if (tag === 'br') {
                top().children.push({ tag: 'br', attrs: {}, children: [] });
                continue;
            }
            for (let open = stack.length - 1; open > 0; open -= 1) {
                if (stack[open].tag === tag) {
                    popTo(open);
                    break;
                }
            }
            continue;
        }

        START_TAG_PATTERN.lastIndex = index;
        const startMatch = START_TAG_PATTERN.exec(html);
        if (!startMatch) {
            appendText('<');
            index += 1;
            continue;
        }
        const tag = startMatch[1].toLowerCase();
        const attrs: Record<string, string> = {};
        let cursor = START_TAG_PATTERN.lastIndex;
        let selfClosing = false;
        let closed = false;
        while (cursor < length) {
            TAG_CLOSE_PATTERN.lastIndex = cursor;
            const close = TAG_CLOSE_PATTERN.exec(html);
            if (close) {
                selfClosing = close[1] === '/';
                cursor = TAG_CLOSE_PATTERN.lastIndex;
                closed = true;
                break;
            }
            ATTRIBUTE_PATTERN.lastIndex = cursor;
            const attribute = ATTRIBUTE_PATTERN.exec(html);
            if (!attribute || ATTRIBUTE_PATTERN.lastIndex === cursor) {
                cursor += 1;
                continue;
            }
            const name = attribute[1].toLowerCase();
            if (!(name in attrs)) attrs[name] = decodeEntities(attribute[2] ?? attribute[3] ?? attribute[4] ?? '');
            cursor = ATTRIBUTE_PATTERN.lastIndex;
        }
        index = cursor;
        if (!closed) break;

        if (RAW_TEXT_TAGS.has(tag)) {
            const endPattern = new RegExp(`</${tag}[\\s/>]`, 'gi');
            endPattern.lastIndex = index;
            const end = endPattern.exec(html);
            if (!end) break;
            const close = html.indexOf('>', end.index);
            index = close === -1 ? length : close + 1;
            continue;
        }

        closeImplied(tag);
        const element: HtmlElement = { tag, attrs, children: [] };
        top().children.push(element);
        if (!VOID_TAGS.has(tag) && !selfClosing && stack.length < MAX_TREE_DEPTH) stack.push(element);
    }
    return root;
}

type RenderState = { images: HtmlPasteImage[]; isRich: boolean; hasText: boolean };
type InlineContext = { bold: boolean; italic: boolean; strike: boolean; inLink: boolean };
type Part = { text: string; gap: 1 | 2 };

const INLINE_ROOT: InlineContext = { bold: false, italic: false, strike: false, inLink: false };

function styleOf(node: HtmlElement): string {
    return (node.attrs.style || '').toLowerCase().replace(/\s+/g, '');
}

function isHidden(node: HtmlElement): boolean {
    if ('hidden' in node.attrs) return true;
    const style = styleOf(node);
    if (!style) return false;
    return style.includes('display:none')
        || style.includes('visibility:hidden')
        || style.includes('mso-hide:all')
        || (/max-height:0(?:px)?(?:;|$|!)/.test(style) && style.includes('overflow:hidden'));
}

function hasBlockChild(node: HtmlElement): boolean {
    return node.children.some((child) => typeof child !== 'string' && !DROPPED_TAGS.has(child.tag) && BLOCK_TAGS.has(child.tag));
}

function isWordChar(char: string | undefined): boolean {
    return !!char && /[\p{L}\p{N}]/u.test(char);
}

function escapeText(text: string): string {
    const escaped = text
        .replace(/[\\`*[\]~]/g, '\\$&')
        .replace(/<(?=[a-zA-Z/!?])/g, '\\<')
        .replace(/&(?=#?[a-zA-Z0-9]+;)/g, '\\&');
    return escaped.replace(/_/g, (_match, offset: number) => (
        isWordChar(escaped[offset - 1]) && isWordChar(escaped[offset + 1]) ? '_' : '\\_'
    ));
}

function escapeLineStart(line: string): string {
    if (/^#{1,6}(?:\s|$)/.test(line)) return `\\${line}`;
    if (/^[-+](?:\s|$)/.test(line)) return `\\${line}`;
    if (line.startsWith('>')) return `\\${line}`;
    if (/^[-=]{2,}\s*$/.test(line)) return `\\${line}`;
    const ordered = /^(\d{1,9})([.)])(\s|$)/.exec(line);
    if (ordered) return `${ordered[1]}\\${line.slice(ordered[1].length)}`;
    return line;
}

function escapeUrl(url: string): string {
    return url.trim().replace(/[\s()<>]/g, (char) => {
        if (char === ' ') return '%20';
        return `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`;
    });
}

function trimNewlines(text: string): string {
    let start = 0;
    let end = text.length;
    while (start < end && text[start] === '\n') start += 1;
    while (end > start && text[end - 1] === '\n') end -= 1;
    return text.slice(start, end);
}

function splitOuterWhitespace(text: string): [string, string, string] {
    let start = 0;
    let end = text.length;
    while (start < end && /\s/.test(text[start])) start += 1;
    while (end > start && /\s/.test(text[end - 1])) end -= 1;
    return [text.slice(0, start), text.slice(start, end), text.slice(end)];
}

function wrapEmphasis(inner: string, marker: string, state: RenderState): string {
    return inner.split('\n').map((line) => {
        const [lead, core, trail] = splitOuterWhitespace(line);
        if (!core) return line;
        state.isRich = true;
        return `${lead}${marker}${core}${marker}${trail}`;
    }).join('\n');
}

function finishInline(text: string): string {
    const lines = text.split('\n').map((line) => escapeLineStart(line.replace(/ {2,}/g, ' ').trim()));
    return trimNewlines(lines.join('\n'));
}

function singleLine(text: string): string {
    return text.replace(/\s*\n\s*/g, ' ').trim();
}

function textContent(node: HtmlNode): string {
    if (typeof node === 'string') return node;
    if (node.tag === 'br') return '\n';
    if (DROPPED_TAGS.has(node.tag)) return '';
    return node.children.map(textContent).join('');
}

function pixelSize(value: string | undefined): number | null {
    if (!value) return null;
    const match = /^(\d+(?:\.\d+)?)(px)?$/.exec(value.trim());
    return match ? Number(match[1]) : null;
}

function isTrackingPixel(node: HtmlElement): boolean {
    if (isHidden(node)) return true;
    const style = styleOf(node);
    const width = pixelSize(node.attrs.width) ?? pixelSize(/(?:^|;)width:([\d.]+px)/.exec(style)?.[1]);
    const height = pixelSize(node.attrs.height) ?? pixelSize(/(?:^|;)height:([\d.]+px)/.exec(style)?.[1]);
    return (width !== null && width <= 2) || (height !== null && height <= 2);
}

function renderImage(node: HtmlElement, state: RenderState, context: InlineContext): string {
    if (isTrackingPixel(node)) return '';
    const src = (node.attrs.src || '').trim();
    const alt = singleLine(node.attrs.alt || node.attrs.title || '');
    if (REMOTE_IMAGE_PATTERN.test(src)) {
        state.isRich = true;
        if (context.inLink) return escapeText(alt);
        return `[${escapeText(alt) || 'Image'}](${escapeUrl(src)})`;
    }
    const source: HtmlPasteImageSource | null = decodeDataImageUri(src)
        ? 'data'
        : LOCAL_IMAGE_PATTERN.test(src) ? 'local' : null;
    if (!source) return '';
    state.isRich = true;
    const token = `${TOKEN_START}${state.images.length}${TOKEN_END}`;
    state.images.push({ token, src, alt, source });
    return token;
}

function renderInlineCode(node: HtmlElement, state: RenderState): string {
    const text = textContent(node).replace(/\s+/g, ' ');
    if (!text.trim()) return text ? ' ' : '';
    let longest = 0;
    for (const run of text.match(/`+/g) || []) longest = Math.max(longest, run.length);
    const fence = '`'.repeat(longest + 1);
    const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
    state.isRich = true;
    state.hasText = true;
    return `${fence}${pad}${text}${pad}${fence}`;
}

function renderLink(node: HtmlElement, state: RenderState, context: InlineContext): string {
    const label = singleLine(finishInline(renderInlineNodes(node.children, state, { ...context, inLink: true })));
    if (!label) return '';
    const href = (node.attrs.href || '').trim();
    if (context.inLink || !isSafeMarkdownExternalHref(href)) return label;
    state.isRich = true;
    return `[${label}](${escapeUrl(href)})`;
}

function renderInline(node: HtmlNode, state: RenderState, context: InlineContext): string {
    if (typeof node === 'string') {
        const collapsed = node.replace(/[\s ]+/g, ' ');
        if (collapsed.trim()) state.hasText = true;
        return escapeText(collapsed);
    }
    const tag = node.tag;
    if (DROPPED_TAGS.has(tag) || isHidden(node)) return '';
    if (tag === 'br') return '\n';
    if (tag === 'img') return renderImage(node, state, context);
    if (tag === 'a') return renderLink(node, state, context);
    if (tag === 'code' || tag === 'kbd' || tag === 'samp' || tag === 'tt') return renderInlineCode(node, state);
    if (BLOCK_TAGS.has(tag)) return `\n${renderInlineNodes(node.children, state, context)}\n`;

    const style = styleOf(node);
    const weight = /font-weight:([a-z0-9]+)/.exec(style)?.[1];
    const explicitNormal = weight === 'normal' || weight === '400' || weight === 'lighter';
    const bold = !explicitNormal && (tag === 'b' || tag === 'strong' || weight === 'bold' || weight === 'bolder' || (!!weight && /^[6-9]00$/.test(weight)));
    const italic = tag === 'i' || tag === 'em' || style.includes('font-style:italic');
    const strike = tag === 's' || tag === 'strike' || tag === 'del' || /text-decoration(?:-line)?:[^;]*line-through/.test(style);

    const nextContext: InlineContext = {
        ...context,
        bold: context.bold || bold,
        italic: context.italic || italic,
        strike: context.strike || strike,
    };
    let inner = renderInlineNodes(node.children, state, nextContext);
    if (strike && !context.strike) inner = wrapEmphasis(inner, '~~', state);
    if (italic && !context.italic) inner = wrapEmphasis(inner, '*', state);
    if (bold && !context.bold) inner = wrapEmphasis(inner, '**', state);
    return inner;
}

function renderInlineNodes(nodes: HtmlNode[], state: RenderState, context: InlineContext): string {
    let output = '';
    for (const node of nodes) output += renderInline(node, state, context);
    return output;
}

function joinParts(parts: Part[], maxGap: 1 | 2): string {
    let output = '';
    let previousGap = 0;
    parts.forEach((part, index) => {
        if (index > 0) output += '\n'.repeat(Math.min(maxGap, Math.max(previousGap, part.gap)));
        output += part.text;
        previousGap = part.gap;
    });
    return trimNewlines(output);
}

function hasSpacerContent(node: HtmlNode): boolean {
    if (typeof node === 'string') return node.includes(' ');
    if (node.tag === 'br') return true;
    if (DROPPED_TAGS.has(node.tag) || node.tag === 'img') return false;
    return node.children.some(hasSpacerContent);
}

function isMsoNormal(node: HtmlElement): boolean {
    return /\bmso/i.test(node.attrs.class || '');
}

function renderBlocks(nodes: HtmlNode[], state: RenderState, inListItem: boolean): string {
    const parts: Part[] = [];
    let run: HtmlNode[] = [];
    const flush = () => {
        if (run.length === 0) return;
        const text = finishInline(renderInlineNodes(run, state, INLINE_ROOT));
        run = [];
        if (text) parts.push({ text, gap: 1 });
    };
    for (const node of nodes) {
        if (typeof node !== 'string' && !DROPPED_TAGS.has(node.tag) && !isHidden(node)
            && (BLOCK_TAGS.has(node.tag) || (node.tag !== 'a' && hasBlockChild(node)))) {
            flush();
            const part = renderBlock(node, state, inListItem);
            if (part) parts.push(part);
        } else {
            run.push(node);
        }
    }
    flush();
    return joinParts(parts, inListItem ? 1 : 2);
}

function renderPre(node: HtmlElement, state: RenderState): Part | null {
    const text = trimNewlines(textContent(node).replace(/\r\n?/g, '\n').replace(/ /g, ' '));
    if (!text.trim()) return null;
    let longest = 2;
    for (const run of text.match(/`{3,}/g) || []) longest = Math.max(longest, run.length);
    const fence = '`'.repeat(longest + 1);
    const codeChild = node.children.find((child): child is HtmlElement => typeof child !== 'string' && child.tag === 'code');
    const language = /(?:^|\s)(?:language|lang)-([\w+#-]+)/.exec(codeChild?.attrs.class || node.attrs.class || '')?.[1] || '';
    state.isRich = true;
    state.hasText = true;
    return { text: `${fence}${language}\n${text}\n${fence}`, gap: 2 };
}

function prefixLines(text: string, first: string, rest: string): string {
    return text.split('\n').map((line, index) => {
        if (index === 0) return `${first}${line}`;
        return line ? `${rest}${line}` : '';
    }).join('\n');
}

function renderList(node: HtmlElement, state: RenderState): string {
    const ordered = node.tag === 'ol';
    let number = ordered ? Math.max(0, parseInt(node.attrs.start || '1', 10) || 1) : 0;
    const items: string[] = [];
    let loose: HtmlNode[] = [];
    const pushItem = (children: HtmlNode[]) => {
        const body = renderBlocks(children, state, true);
        if (!body) return;
        const marker = ordered ? `${number}.` : '-';
        if (ordered) number += 1;
        items.push(prefixLines(body, `${marker} `, ' '.repeat(marker.length + 1)));
    };
    const flushLoose = () => {
        if (loose.length > 0) pushItem(loose);
        loose = [];
    };
    for (const child of node.children) {
        if (typeof child === 'string') {
            if (child.trim()) loose.push(child);
            continue;
        }
        if (DROPPED_TAGS.has(child.tag) || isHidden(child)) continue;
        if ((child.tag === 'ul' || child.tag === 'ol') && items.length > 0 && loose.length === 0) {
            const nested = renderList(child, state);
            if (nested) items[items.length - 1] += `\n${prefixLines(nested, '    ', '    ')}`;
            continue;
        }
        if (child.tag === 'li') {
            flushLoose();
            pushItem(child.children);
            continue;
        }
        loose.push(child);
    }
    flushLoose();
    if (items.length > 0) state.isRich = true;
    return items.join('\n');
}

function collectRows(table: HtmlElement): HtmlElement[] {
    const rows: HtmlElement[] = [];
    for (const child of table.children) {
        if (typeof child === 'string') continue;
        if (child.tag === 'tr') rows.push(child);
        else if (child.tag === 'thead' || child.tag === 'tbody' || child.tag === 'tfoot') {
            for (const row of child.children) {
                if (typeof row !== 'string' && row.tag === 'tr') rows.push(row);
            }
        }
    }
    return rows;
}

function rowCells(row: HtmlElement): HtmlElement[] {
    return row.children.filter((cell): cell is HtmlElement => typeof cell !== 'string' && (cell.tag === 'td' || cell.tag === 'th') && !isHidden(cell));
}

function containsTag(node: HtmlElement, tag: string): boolean {
    return node.children.some((child) => typeof child !== 'string' && (child.tag === tag || containsTag(child, tag)));
}

function renderTable(table: HtmlElement, state: RenderState): Part | null {
    const rows = collectRows(table);
    const isDataTable = (table.attrs.role || '').toLowerCase() !== 'presentation'
        && rows.some((row) => rowCells(row).some((cell) => cell.tag === 'th'))
        && !rows.some((row) => rowCells(row).some((cell) => containsTag(cell, 'table')));

    if (isDataTable) {
        const matrix = rows
            .map((row) => rowCells(row).map((cell) => singleLine(renderBlocks(cell.children, state, true)).replace(/\|/g, '\\|')))
            .filter((cells) => cells.length > 0);
        const columns = Math.max(0, ...matrix.map((cells) => cells.length));
        if (columns > 0) {
            state.isRich = true;
            const line = (cells: string[]) => `| ${Array.from({ length: columns }, (_, index) => cells[index] ?? '').join(' | ')} |`;
            const [header, ...body] = matrix;
            const lines = [line(header), `| ${Array.from({ length: columns }, () => '---').join(' | ')} |`, ...body.map(line)];
            return { text: lines.join('\n'), gap: 2 };
        }
    }

    const parts: Part[] = [];
    const caption = table.children.find((child): child is HtmlElement => typeof child !== 'string' && child.tag === 'caption');
    if (caption) {
        const text = renderBlocks(caption.children, state, false);
        if (text) parts.push({ text, gap: 1 });
    }
    for (const row of rows) {
        const cells = rowCells(row).map((cell) => renderBlocks(cell.children, state, false)).filter(Boolean);
        if (cells.length === 0) continue;
        const multiline = cells.some((cell) => cell.includes('\n'));
        parts.push({ text: cells.join(multiline ? '\n' : ' '), gap: multiline ? 2 : 1 });
    }
    const text = joinParts(parts, 2);
    return text ? { text, gap: 1 } : null;
}

function renderMsoListItem(node: HtmlElement, state: RenderState): Part | null {
    const level = Math.max(1, parseInt(/level(\d+)/.exec(styleOf(node))?.[1] || '1', 10));
    const markerText = node.attrs['x-mso-marker'] || '';
    const number = /^(\d{1,9})[.)]/.exec(markerText)?.[1];
    const body = renderBlocks(node.children, state, true);
    if (!body) return null;
    state.isRich = true;
    const marker = number ? `${number}.` : '-';
    const indent = '    '.repeat(Math.min(level, 8) - 1);
    return { text: prefixLines(body, `${indent}${marker} `, `${indent}${' '.repeat(marker.length + 1)}`), gap: 1 };
}

function renderBlock(node: HtmlElement, state: RenderState, inListItem: boolean): Part | null {
    const tag = node.tag;
    if (/^h[1-6]$/.test(tag)) {
        const text = singleLine(renderBlocks(node.children, state, true));
        if (!text) return null;
        state.isRich = true;
        return { text: `${'#'.repeat(Number(tag[1]))} ${text}`, gap: 2 };
    }
    if (tag === 'p' && (/mso-list:l\d/.test(styleOf(node)) || 'x-mso-marker' in node.attrs)) return renderMsoListItem(node, state);
    if (tag === 'ul' || tag === 'ol') {
        const text = renderList(node, state);
        return text ? { text, gap: inListItem ? 1 : 2 } : null;
    }
    if (tag === 'li') {
        const text = renderList({ tag: 'ul', attrs: {}, children: [node] }, state);
        return text ? { text, gap: 1 } : null;
    }
    if (tag === 'pre') return renderPre(node, state);
    if (tag === 'hr') {
        state.isRich = true;
        return { text: '---', gap: 2 };
    }
    if (tag === 'table') return renderTable(node, state);
    if (tag === 'blockquote') {
        const text = renderBlocks(node.children, state, false);
        if (!text) return null;
        state.isRich = true;
        return { text: text.split('\n').map((line) => (line ? `> ${line}` : '>')).join('\n'), gap: 2 };
    }
    const gap: 1 | 2 = tag === 'p' && !isMsoNormal(node) ? 2 : 1;
    const text = renderBlocks(node.children, state, inListItem);
    if (text) return { text, gap };
    if (gap === 1 && hasSpacerContent(node)) return { text: '', gap: 1 };
    return null;
}

export function decodeDataImageUri(src: string): { mimeType: string; base64: string } | null {
    const match = DATA_IMAGE_PATTERN.exec(src.trim());
    if (!match) return null;
    const base64 = match[2].replace(/\s+/g, '');
    if (!base64) return null;
    const mimeType = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase();
    return { mimeType, base64 };
}

export function convertHtmlPasteToMarkdown(html: string): HtmlPasteResult | null {
    if (!html || html.length > HTML_PASTE_MAX_LENGTH) return null;
    const state: RenderState = { images: [], isRich: false, hasText: false };
    const root = parseHtml(extractFragment(html));
    const markdown = renderBlocks(root.children, state, false);
    return { markdown, images: state.images, isRich: state.isRich, hasText: state.hasText };
}

export function fillHtmlPasteImages(
    markdown: string,
    images: readonly HtmlPasteImage[],
    attachmentIdsByToken: ReadonlyMap<string, string>,
): string {
    if (images.length === 0) return markdown;
    const kept: string[] = [];
    let previousRemoved = false;
    for (const line of markdown.split('\n')) {
        if (!line.includes(TOKEN_START)) {
            if (previousRemoved && !line.trim() && kept.length > 0 && !kept[kept.length - 1].trim()) continue;
            kept.push(line);
            previousRemoved = false;
            continue;
        }
        const filled = line
            .replace(TOKEN_PATTERN, (_match, index: string) => {
                const image = images[Number(index)];
                const id = image ? attachmentIdsByToken.get(image.token) : undefined;
                if (!image || !id) return '';
                return `![${escapeText(image.alt) || 'Image'}](mindwtr://attachment/${id})`;
            })
            .replace(/\[\]\([^)\s]*\)/g, '');
        if (/^[\s>]*(?:[-*+]|\d{1,9}[.)])?\s*$/.test(filled)) {
            previousRemoved = true;
            continue;
        }
        kept.push(filled);
        previousRemoved = false;
    }
    return trimNewlines(kept.join('\n'));
}

export function isMarkdownCodePosition(value: string, offset: number): boolean {
    let fence: string | null = null;
    let lineStart = 0;
    const target = Math.max(0, Math.min(offset, value.length));
    while (lineStart <= value.length) {
        const newline = value.indexOf('\n', lineStart);
        const lineEnd = newline === -1 ? value.length : newline;
        const line = value.slice(lineStart, lineEnd);
        if (target <= lineEnd) {
            if (fence) return true;
            const before = line.slice(0, target - lineStart);
            return (before.split('`').length - 1) % 2 === 1;
        }
        const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
        if (marker) {
            if (!fence) fence = marker;
            else if (marker[0] === fence[0] && marker.length >= fence.length) fence = null;
        }
        if (newline === -1) break;
        lineStart = newline + 1;
    }
    return fence !== null;
}
