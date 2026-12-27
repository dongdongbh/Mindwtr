import { describe, expect, it } from 'vitest';
import { resolveMarkdownInline } from './markdown-blocks';
import { isSafeMarkdownExternalHref } from './markdown-links';

const upnote = 'upnote://x-callback-url/openNote?noteId=Note%2FCase%2520&new_window=true';
const obsidian = 'obsidian://open?vault=Obsidian%20Vault&file=Folder%2FNote%2520&heading=Section%20One';
const appleMail = 'message://%3C4tpDMR89@mail.example%3E';
const devonthink = 'x-devonthink-item://7AECE09A-FCC7-4193-BE9E-2D7461715306';
const joplin = 'joplin://x-callback-url/openNote?id=a';
const lookup = { task: () => null, project: () => null };

describe('Markdown external links', () => {
    it.each(['https://example.com', 'HTTP://example.com', 'mailto:person@example.com', 'tel:+1234', upnote, obsidian, appleMail, devonthink, joplin, 'mid:123', 'ms-windows-store://pdp/?productid=a'])('permits %s', (href) => {
        expect(isSafeMarkdownExternalHref(href)).toBe(true);
    });
    it.each(['javascript:alert(1)', 'data:text/html,hello', 'file:///tmp/a', '#local', 'mindwtr://task/a'])('rejects %s', (href) => {
        expect(isSafeMarkdownExternalHref(href)).toBe(false);
        expect(resolveMarkdownInline(`[Label](${href})`, lookup).every((node) => node.type !== 'link')).toBe(true);
    });
    it.each(['custom://open', 'x-devonthink:open', 'things://'])('asks before %s', (href) => {
        expect(isSafeMarkdownExternalHref(href)).toBe(false);
        expect(resolveMarkdownInline(`[Label](${href})`, lookup)).toMatchObject([{ target: { kind: 'askExternal', href } }]);
    });
    it.each(['https:', 'https://', 'http:example.com', 'mailto:', 'tel:', 'obsidian:', 'obsidian:open', 'things:', 'mindwtr:', 'javascript:'])('shows the text of the incomplete link %s without a link', (href) => {
        expect(resolveMarkdownInline(`[Label](${href})`, lookup).every((node) => node.type !== 'link')).toBe(true);
    });
    it('does not trim or otherwise normalize targets in the external predicate', () => {
        expect(isSafeMarkdownExternalHref(' https://example.com')).toBe(false);
    });
    it.each([upnote, obsidian, appleMail, devonthink, joplin, 'mid:123'])('resolves explicit app links without changing the URI: %s', (href) => {
        expect(resolveMarkdownInline(`[Note](${href})`, lookup)).toEqual([
            { type: 'link', text: 'Note', target: { kind: 'external', href } },
        ]);
    });
    it('keeps a link with a space in a note name usable', () => {
        expect(resolveMarkdownInline('[Note](obsidian://open?vault=My Vault)', lookup)).toEqual([
            { type: 'link', text: 'Note', target: { kind: 'external', href: 'obsidian://open?vault=My%20Vault' } },
        ]);
    });
});
