// @vitest-environment jsdom

import { fireEvent, render } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';

import type { Project } from '@mindwtr/core';

import { LanguageProvider } from '../../../contexts/language-context';
import { ProjectNotesSection } from './ProjectNotesSection';

vi.mock('../../../lib/attachment-reference', () => ({
    useBareFileReferenceCheck: () => () => false,
    isFolderLinkAttachment: () => false,
}));

const t = (key: string) => key;

function buildProject(overrides: Partial<Project> = {}): Project {
    return {
        id: 'project-1',
        title: 'Launch site',
        status: 'active',
        color: '#3b82f6',
        order: 0,
        tagIds: [],
        createdAt: '2026-03-30T09:00:00',
        updatedAt: '2026-03-30T09:00:00',
        ...overrides,
    };
}

function renderNotes(supportNotes: string, extra: Partial<ComponentProps<typeof ProjectNotesSection>> = {}) {
    const onUpdateNotes = vi.fn();
    const utils = render(
        <ProjectNotesSection
            project={buildProject({ supportNotes })}
            showNotesPreview={false}
            onTogglePreview={vi.fn()}
            onAddFile={vi.fn()}
            onAddLink={vi.fn()}
            visibleAttachments={[]}
            attachmentError={null}
            onOpenAttachment={vi.fn()}
            onRemoveAttachment={vi.fn()}
            onUpdateNotes={onUpdateNotes}
            t={t}
            language="en"
            {...extra}
        />,
        { wrapper: LanguageProvider },
    );
    const textarea = utils.container.querySelector('textarea') as HTMLTextAreaElement;
    return { ...utils, textarea, onUpdateNotes };
}

describe('ProjectNotesSection keyboard', () => {
    it('indents the current list item with Tab and outdents it with Shift+Tab', () => {
        const { textarea } = renderNotes('- item');
        textarea.setSelectionRange(6, 6);

        fireEvent.keyDown(textarea, { key: 'Tab' });
        expect(textarea.value).toBe('  - item');

        fireEvent.keyDown(textarea, { key: 'Tab', shiftKey: true });
        expect(textarea.value).toBe('- item');
    });

    it('leaves Shift+Tab to the browser when the line is not indented', () => {
        const { textarea } = renderNotes('plain text');
        textarea.setSelectionRange(10, 10);

        const event = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true });
        textarea.dispatchEvent(event);

        expect(event.defaultPrevented).toBe(false);
        expect(textarea.value).toBe('plain text');
    });
});

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR4nGOQq7hDEmIY1TCqYfhqAAD2K3IQoc2C5QAAAABJRU5ErkJggg==';
const htmlClipboard = (html: string) => ({ items: [], files: [], types: ['text/html', 'text/plain'], getData: (type: string) => (type === 'text/html' ? html : 'plain') });
const projectImage = { id: 'project-image', kind: 'file' as const, title: 'pasted-image-1.png', uri: '/managed/project-image.png', mimeType: 'image/png', createdAt: '2026-12-14', updatedAt: '2026-12-14' };

describe('ProjectNotesSection rich paste (#1684)', () => {
    it('pastes email HTML as Markdown with its links and leaves out pictures it cannot save', async () => {
        const { textarea, onUpdateNotes } = renderNotes('Notes: ');
        textarea.focus();
        textarea.setSelectionRange(7, 7);
        const html = '<div>Call <a href="https://example.com/call">the vendor</a> <b>today</b></div><div><img src="cid:logo@mail" alt="logo"></div><ul><li>Budget</li></ul>';

        const notPrevented = fireEvent.paste(textarea, { clipboardData: htmlClipboard(html) });

        expect(notPrevented).toBe(false);
        await vi.waitFor(() => expect(textarea.value).toBe('Notes: Call [the vendor](https://example.com/call) **today**\n\n- Budget'));
        fireEvent.blur(textarea);
        expect(onUpdateNotes).toHaveBeenLastCalledWith('Notes: Call [the vendor](https://example.com/call) **today**\n\n- Budget');
    });

    it('saves a pasted picture as a project attachment and shows it in the note', async () => {
        const onImportPastedImage = vi.fn(async () => [projectImage]);
        const { textarea } = renderNotes('', { onImportPastedImage });
        textarea.focus();

        fireEvent.paste(textarea, { clipboardData: htmlClipboard(`<p><b>Site plan</b></p><p><img src="${PNG}" alt="plan"></p>`) });

        await vi.waitFor(() => expect(textarea.value).toBe('**Site plan**\n\n![plan](mindwtr://attachment/project-image)'));
        expect(onImportPastedImage).toHaveBeenCalledOnce();
    });

    it('renders pasted pictures from the project attachments in the preview', () => {
        const { container } = renderNotes('![plan](mindwtr://attachment/project-image)', { showNotesPreview: true, visibleAttachments: [projectImage] });
        expect(container.querySelector('img')).toHaveAttribute('src', '/managed/project-image.png');
    });
});
