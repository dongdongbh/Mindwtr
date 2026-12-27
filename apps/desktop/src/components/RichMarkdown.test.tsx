import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { LanguageProvider } from '../contexts/language-context';
import { RichMarkdown } from './RichMarkdown';

describe('RichMarkdown', () => {
    it.each(['upnote://x-callback-url/openNote?noteId=Note%2FCase%2520&new_window=true', 'obsidian://open?vault=Obsidian%20Vault&file=Folder%2FNote%2520&heading=Section%20One', 'message://%3C4tpDMR89@mail.example%3E', 'x-devonthink-item://7AECE09A-FCC7-4193-BE9E-2D7461715306'])('keeps explicit app links clickable with the original URI: %s', (uri) => {
        render(<LanguageProvider><RichMarkdown markdown={`[Note](${uri})`} /></LanguageProvider>);
        expect(screen.getByRole('link', { name: 'Note' })).toHaveAttribute('title', uri);
    });

    it('renders markdown headings with desktop heading styles', () => {
        render(<RichMarkdown markdown={'# Heading\n\n## Section\n\nBody'} />);

        expect(screen.getByRole('heading', { level: 1, name: 'Heading' })).toHaveClass('text-lg', 'font-semibold');
        expect(screen.getByRole('heading', { level: 2, name: 'Section' })).toHaveClass('text-base', 'font-semibold');
        expect(screen.getByText('Body')).toBeInTheDocument();
    });

    it('renders GFM tables in the shared scrollable table frame', () => {
        const { container } = render(<RichMarkdown markdown={'| Day | Calories |\n| :--- | ---: |\n| Mon | 1800 |'} />);

        expect(container.querySelector('[data-markdown-table]')).not.toBeNull();
        expect(screen.getByRole('columnheader', { name: 'Calories' })).toHaveStyle({ textAlign: 'right' });
        expect(screen.getByRole('cell', { name: 'Mon' })).toBeInTheDocument();
    });

    it('preserves soft line breaks inside paragraphs', () => {
        render(<RichMarkdown markdown={'line 1\nline 2'} />);

        expect(screen.getByText(/line 1/)).toHaveClass('whitespace-pre-line');
    });

    it('preserves intentional blank lines between blocks', () => {
        const { container } = render(<RichMarkdown markdown={'line 1\n\nline 2'} />);

        expect(container.querySelectorAll('.mindwtr-markdown-blank-line')).toHaveLength(1);
    });

    it('adds an accessible copy button to fenced code blocks', () => {
        render(
            <LanguageProvider>
                <RichMarkdown markdown={'```ts\nconst value = 1;\n```'} />
            </LanguageProvider>
        );

        expect(screen.getByRole('button', { name: 'Copy code' })).toBeInTheDocument();
        expect(screen.getByText('const value = 1;')).toBeInTheDocument();
    });

    it('autolinks bare emails without lookbehind regexes (old WebKit crashes on them)', async () => {


        render(
            <LanguageProvider>
                <RichMarkdown markdown={'Contact person@example.com please.'} />
            </LanguageProvider>
        );


        expect(screen.getByRole('link', { name: 'person@example.com' })).toHaveAttribute(
            'title',
            'mailto:person@example.com'
        );

        const { createRequire } = await import('node:module');
        const { readFileSync } = await import('node:fs');
        const { dirname, join } = await import('node:path');
        const entry = createRequire(import.meta.url).resolve('mdast-util-gfm-autolink-literal');
        const source = readFileSync(join(dirname(entry), 'lib', 'index.js'), 'utf8');
        expect(source).not.toMatch(/\(\?<[=!]/);
    });

    it('keeps RFC 2392 message-id links clickable', () => {
        render(
            <LanguageProvider>
                <RichMarkdown markdown={'Reply from [email](mid:960830.1639@example.com).'} />
            </LanguageProvider>
        );

        expect(screen.getByRole('link', { name: 'email' })).toHaveAttribute('title', 'mid:960830.1639@example.com');
    });
});


it.each(['\u0001//example.com/track.png', '\u001fhttps://example.com/track.png', 'file:///%01//example.com/track.png'])('blocks image paths with browser-stripped controls: %j', (uri) => {
    const attachment = { id: 'image-1', kind: 'file' as const, title: 'Screenshot', uri, mimeType: 'image/png', createdAt: '2026-10-13', updatedAt: '2026-10-13' };
    const { container } = render(<RichMarkdown markdown="![Screenshot](mindwtr://attachment/image-1)" attachments={[attachment]} />);
    expect(container.querySelector('img')).toBeNull();
});

it('renders only task-owned image attachments and blocks remote, deleted and unrelated images', () => {
    const attachment = { id: 'image-1', kind: 'file' as const, title: 'Screenshot', uri: '/managed/image.png', mimeType: 'image/png', createdAt: '2026-10-13', updatedAt: '2026-10-13' };
    const { container, rerender } = render(<RichMarkdown markdown="![Screenshot](mindwtr://attachment/image-1)" attachments={[attachment]} />);
    expect(container.querySelector('img')).toHaveAttribute('src', '/managed/image.png');
    rerender(<RichMarkdown markdown="![Screenshot](mindwtr://attachment/image-1)" attachments={[{ ...attachment, deletedAt: '2026-10-13' }]} />);
    expect(container.querySelector('img')).toBeNull();
    rerender(<RichMarkdown markdown="![Screenshot](mindwtr://attachment/image-1)" attachments={[]} />);
    expect(container.querySelector('img')).toBeNull();
    rerender(<RichMarkdown markdown="![Tracker](https://example.com/track.png)" attachments={[attachment]} />);
    expect(container.querySelector('img')).toBeNull();
    rerender(<RichMarkdown markdown="![Tracker](mindwtr://attachment/image-1)" attachments={[{ ...attachment, uri: 'https://example.com/track.png' }]} />);
    expect(container.querySelector('img')).toBeNull();
    for (const uri of ['/\t/example.com/track.png', '/\r/example.com/track.png', '/\n/example.com/track.png', '//example.com/track.png', ' //example.com/track.png', ' \\\\example.com\\track.png', 'file://example.com/track.png', 'file:////example.com/track.png', 'file:///%2Fexample.com/track.png', 'file:///%09/example.com/track.png']) {
        rerender(<RichMarkdown markdown="![Tracker](mindwtr://attachment/image-1)" attachments={[{ ...attachment, uri }]} />);
        expect(container.querySelector('img')).toBeNull();
    }
    rerender(<RichMarkdown markdown="![Screenshot](mindwtr://attachment/image-1)" attachments={[{ ...attachment, uri: 'file:///C:/managed/image.png' }]} />);
    expect(container.querySelector('img')).toHaveAttribute('src', 'file:///C:/managed/image.png');
});
