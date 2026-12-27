import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { planAttachmentOpen } from './attachment-editor-model';
import { convertHtmlPasteToMarkdown } from './html-paste';
import { SUPPORTED_LANGUAGES } from './i18n/i18n-constants';
import { loadTranslations } from './i18n/i18n-loader';
import { buildManagePersonRow } from './manage-settings-model';
import { resolveMarkdownInline } from './markdown-blocks';
import type { Attachment, Person } from './types';

const AT = '2026-09-01T00:00:00.000Z';
const t = (key: string) => key;
const lookup = { task: () => null, project: () => null };
const inline = (markdown: string) => resolveMarkdownInline(markdown, lookup);
const linkAttachment = (uri: string): Attachment => ({ id: 'link', kind: 'link', title: 'Link', uri, createdAt: AT, updatedAt: AT });

describe('links that ask before they open', () => {
    it('keeps an unknown link type apart from links that open directly', () => {
        expect(inline('[Plan](things:///show?id=1)')).toEqual([
            { type: 'link', text: 'Plan', target: { kind: 'askExternal', href: 'things:///show?id=1', linkType: 'things' } },
        ]);
        expect(inline('[Site](https://example.com)')).toEqual([
            { type: 'link', text: 'Site', target: { kind: 'external', href: 'https://example.com' } },
        ]);
    });

    it.each(['[Plan](javascript:alert)', '[Plan](intent://x)', '[Plan](content://x)', 'things:///show?id=1', 'localhost:3000'])('keeps %s as text', (markdown) => {
        expect(inline(markdown).some((run) => run.type === 'link')).toBe(false);
    });

    it('keeps a pasted link of an unknown type and drops a dangerous one', () => {
        const paste = (href: string) => convertHtmlPasteToMarkdown(`<p>See <a href="${href}">Plan</a> <b>now</b></p>`)?.markdown;
        expect(paste('things:///show?id=1')).toContain('[Plan](things:///show?id=1)');
        expect(paste('intent://x')).not.toContain('intent');
    });

    it('plans a question for an added link', () => {
        expect(planAttachmentOpen(linkAttachment('things:///show?id=a b'), { audio: true, t }))
            .toEqual({ kind: 'askLink', uri: 'things:///show?id=a%20b', linkType: 'things' });
        expect(planAttachmentOpen(linkAttachment('intent://x'), { audio: true, t }).kind).toBe('alert');
    });

    it('gives a person link that asks its own field', () => {
        const person = (referenceLink: string): Person => ({ id: 'p', name: 'P', referenceLink, createdAt: AT, updatedAt: AT });
        const row = (link: string) => buildManagePersonRow(person(link), new Map(), t);
        expect(row('things:///a')).toMatchObject({ referenceLink: null, askReferenceLink: { href: 'things:///a', linkType: 'things' } });
        expect(row('https://example.com')).toMatchObject({ referenceLink: 'https://example.com', askReferenceLink: null });
        expect(row('javascript:a')).toMatchObject({ referenceLink: null, askReferenceLink: null });
    });

    it('keeps the texts of the system window equal to the app texts', async () => {
        const texts: Record<string, Record<'title' | 'open' | 'always' | 'cancel', string>> = JSON.parse(
            readFileSync(new URL('./external-link-question-texts.json', import.meta.url), 'utf8'),
        );
        for (const language of SUPPORTED_LANGUAGES) {
            const app = await loadTranslations(language);
            const shown = texts[language] ?? texts.en;
            expect([language, shown.title, shown.always]).toEqual([language, app['links.askTitle'], app['links.alwaysOpen']]);
            if (texts[language]) expect([shown.open, shown.cancel]).toEqual([app['common.open'], app['common.cancel']]);
        }
    });
});
