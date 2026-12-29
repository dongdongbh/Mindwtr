import { fireEvent, render as rtlRender, type RenderOptions } from '@testing-library/react';
import { act, type ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { clearAttachmentUploadGiveUps, globalProgressTracker, recordHeldUploads, recordNeverUploadedAttachmentRefusal, useTaskStore } from '@mindwtr/core';

import { AttachmentsField } from './AttachmentsField';
import { LanguageProvider } from '../../../contexts/language-context';


const render = (ui: ReactElement, options?: RenderOptions) => rtlRender(ui, { wrapper: LanguageProvider, ...options });

const renderField = (attachments: Parameters<typeof AttachmentsField>[0]['visibleEditAttachments']) => render(fieldElement(attachments));

const fieldElement = (attachments: Parameters<typeof AttachmentsField>[0]['visibleEditAttachments']) => (
    <AttachmentsField
        t={(key) => key}
        attachmentError={null}
        visibleEditAttachments={attachments}
        addFileAttachment={vi.fn()}
        addLinkAttachment={vi.fn()}
        addObsidianNoteAttachment={vi.fn()}
        showObsidianNoteAttachment={false}
        editLinkAttachment={vi.fn()}
        openAttachment={vi.fn()}
        removeAttachment={vi.fn()}
    />
);

describe('AttachmentsField', () => {
    it('does not label an in-memory browser draft file as missing', () => {
        delete (window as typeof window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
        const { getByText, queryByText } = renderField([{
            id: 'staged', kind: 'file', title: 'report.pdf', uri: '', localStatus: 'available',
            createdAt: '2026-10-20T00:00:00.000Z', updatedAt: '2026-10-20T00:00:00.000Z',
        }]);
        expect(getByText('report.pdf')).toBeVisible();
        expect(queryByText('attachments.missing')).not.toBeInTheDocument();
    });

    it('labels a file and a photo the sync server refused as not synced until the give-ups clear', () => {
        const stamp = '2026-10-20T00:00:00.000Z';
        const refused = [
            { id: 'big', kind: 'file' as const, title: 'big.zip', uri: '/data/big.zip', createdAt: stamp, updatedAt: stamp },
            { id: 'pic', kind: 'file' as const, title: 'pic.png', uri: '/data/pic.png', mimeType: 'image/png', createdAt: stamp, updatedAt: stamp },
        ];
        try {
            for (const attachment of refused) {
                for (let attempt = 0; attempt < 3; attempt += 1) recordNeverUploadedAttachmentRefusal(attachment);
            }
            const view = renderField(refused);
            expect(view.getAllByText('attachments.serverRefused')).toHaveLength(2);
            clearAttachmentUploadGiveUps();
            view.rerender(fieldElement(refused));
            expect(view.queryByText('attachments.serverRefused')).not.toBeInTheDocument();
        } finally {
            clearAttachmentUploadGiveUps();
        }
    });

    it('says that a file is not uploaded yet as soon as a finished sync left it here, and not before', () => {
        const stamp = '2026-10-20T00:00:00.000Z';
        const added = [{ id: 'new', kind: 'file' as const, title: 'new.zip', uri: '/data/new.zip', createdAt: stamp, updatedAt: stamp }];
        try {
            const view = renderField(added);
            expect(view.queryByText('attachments.notUploadedYet')).not.toBeInTheDocument();
            act(() => {
                recordHeldUploads(added, Date.now());
                useTaskStore.setState((state) => ({ settings: { ...state.settings, lastSyncAt: '2026-10-20T00:01:00.000Z' } }));
            });
            expect(view.getByText('attachments.notUploadedYet')).toBeVisible();
        } finally {
            clearAttachmentUploadGiveUps();
        }
    });

    it('lets the user remove a missing file the sync location could not find', () => {

        const removeAttachment = vi.fn();
        const { getByText, getByRole } = render(
            <AttachmentsField
                t={(key) => key}
                attachmentError={null}
                visibleEditAttachments={[{
                    id: 'gone', kind: 'file', title: 'scan.pdf', uri: '', cloudKey: 'attachments/gone.pdf', localStatus: 'missing',
                    createdAt: '2026-10-20T00:00:00.000Z', updatedAt: '2026-10-20T00:00:00.000Z',
                }]}
                addFileAttachment={vi.fn()}
                addLinkAttachment={vi.fn()}
                addObsidianNoteAttachment={vi.fn()}
                showObsidianNoteAttachment={false}
                editLinkAttachment={vi.fn()}
                openAttachment={vi.fn()}
                removeAttachment={removeAttachment}
            />
        );
        expect(getByText('scan.pdf')).toBeVisible();
        fireEvent.click(getByRole('button', { name: 'attachments.remove' }));
        expect(removeAttachment).toHaveBeenCalledWith('gone');
    });

    it('renders image attachments as inline previews and opens them on click', () => {
        const openAttachment = vi.fn();
        const attachment = {
            id: 'attachment-1',
            kind: 'file' as const,
            title: 'github-share.png',
            uri: 'file:///tmp/github-share.png',
            mimeType: 'image/png',
            createdAt: '2026-04-17T00:00:00.000Z',
            updatedAt: '2026-04-17T00:00:00.000Z',
        };

        const { getByRole } = render(
            <AttachmentsField
                t={(key) => key}
                attachmentError={null}
                visibleEditAttachments={[attachment]}
                addFileAttachment={vi.fn()}
                addLinkAttachment={vi.fn()}
                addObsidianNoteAttachment={vi.fn()}
                showObsidianNoteAttachment={false}
                editLinkAttachment={vi.fn()}
                openAttachment={openAttachment}
                removeAttachment={vi.fn()}
            />
        );

        expect(getByRole('img', { name: 'github-share.png' })).toBeInTheDocument();

        fireEvent.click(getByRole('button', { name: 'Open: github-share.png' }));

        expect(openAttachment).toHaveBeenCalledWith(attachment);
    });

    it('labels a missing file and offers a download when the sync copy exists', () => {
        const base = {
            kind: 'file' as const,
            createdAt: '2026-04-17T00:00:00.000Z',
            updatedAt: '2026-04-17T00:00:00.000Z',
        };

        const missing = renderField([
            { ...base, id: 'attachment-missing', title: 'report.pdf', uri: '', localStatus: 'missing' },
        ]);
        expect(missing.getByText('attachments.missing')).toBeInTheDocument();
        missing.unmount();

        const downloadable = renderField([
            {
                ...base,
                id: 'attachment-remote',
                title: 'report.pdf',
                uri: '',
                localStatus: 'missing',
                cloudKey: 'attachments/report.pdf',
            },
        ]);
        expect(downloadable.getByText('attachments.download')).toBeInTheDocument();
    });

    it('shows the loading label and transfer progress while a file downloads', () => {
        const { getByText, getByRole } = renderField([
            {
                id: 'attachment-downloading',
                kind: 'file' as const,
                title: 'report.pdf',
                uri: 'file:///tmp/report.pdf',
                localStatus: 'downloading',
                createdAt: '2026-04-17T00:00:00.000Z',
                updatedAt: '2026-04-17T00:00:00.000Z',
            },
        ]);

        expect(getByText('common.loading')).toBeInTheDocument();

        act(() => {
            globalProgressTracker.updateProgress('attachment-downloading', {
                operation: 'download',
                status: 'active',
                bytesTransferred: 50,
                totalBytes: 100,
            });
        });

        expect(getByRole('progressbar')).toBeInTheDocument();
    });

    it('shows an edit action for link attachments', () => {
        const editLinkAttachment = vi.fn();
        const attachment = {
            id: 'attachment-1',
            kind: 'link' as const,
            title: 'Project brief',
            uri: 'https://example.com/brief',
            createdAt: '2026-04-17T00:00:00.000Z',
            updatedAt: '2026-04-17T00:00:00.000Z',
        };

        const { getByRole } = render(
            <AttachmentsField
                t={(key) => key}
                attachmentError={null}
                visibleEditAttachments={[attachment]}
                addFileAttachment={vi.fn()}
                addLinkAttachment={vi.fn()}
                addObsidianNoteAttachment={vi.fn()}
                showObsidianNoteAttachment={false}
                editLinkAttachment={editLinkAttachment}
                openAttachment={vi.fn()}
                removeAttachment={vi.fn()}
            />
        );

        fireEvent.click(getByRole('button', { name: 'common.edit' }));

        expect(editLinkAttachment).toHaveBeenCalledWith(attachment);
    });

    it('surfaces an Obsidian note attachment action', () => {
        const addObsidianNoteAttachment = vi.fn();

        const { getByRole } = render(
            <AttachmentsField
                t={(key) => key}
                attachmentError={null}
                visibleEditAttachments={[]}
                addFileAttachment={vi.fn()}
                addLinkAttachment={vi.fn()}
                addObsidianNoteAttachment={addObsidianNoteAttachment}
                showObsidianNoteAttachment
                editLinkAttachment={vi.fn()}
                openAttachment={vi.fn()}
                removeAttachment={vi.fn()}
            />
        );

        fireEvent.click(getByRole('button', { name: 'attachments.attachObsidianNote' }));

        expect(addObsidianNoteAttachment).toHaveBeenCalledTimes(1);
    });

    it('hides the Obsidian note attachment action when the integration is disabled', () => {
        const { queryByRole } = render(
            <AttachmentsField
                t={(key) => key}
                attachmentError={null}
                visibleEditAttachments={[]}
                addFileAttachment={vi.fn()}
                addLinkAttachment={vi.fn()}
                addObsidianNoteAttachment={vi.fn()}
                showObsidianNoteAttachment={false}
                editLinkAttachment={vi.fn()}
                openAttachment={vi.fn()}
                removeAttachment={vi.fn()}
            />
        );

        expect(queryByRole('button', { name: 'attachments.attachObsidianNote' })).not.toBeInTheDocument();
    });


    it('offers Link folder only in the desktop shell and marks folder links with a folder icon', () => {
        const addFolderLinkAttachment = vi.fn();
        const folderLink = {
            id: 'folder-1',
            kind: 'link' as const,
            title: 'Alpha',
            uri: '/Users/dd/Projects/Alpha',
            mimeType: 'inode/directory',
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
        };
        const field = (
            <AttachmentsField
                t={(key) => key}
                attachmentError={null}
                visibleEditAttachments={[folderLink]}
                addFileAttachment={vi.fn()}
                addLinkAttachment={vi.fn()}
                addFolderLinkAttachment={addFolderLinkAttachment}
                addObsidianNoteAttachment={vi.fn()}
                showObsidianNoteAttachment={false}
                editLinkAttachment={vi.fn()}
                openAttachment={vi.fn()}
                removeAttachment={vi.fn()}
            />
        );

        const web = render(field);
        expect(web.queryByText('attachments.linkFolder')).toBeNull();
        expect(web.container.querySelector('.lucide-folder')).not.toBeNull();
        web.unmount();

        (window as any).__TAURI_INTERNALS__ = {};
        try {
            const desktop = render(field);
            fireEvent.click(desktop.getByText('attachments.linkFolder'));
            expect(addFolderLinkAttachment).toHaveBeenCalledTimes(1);
        } finally {
            delete (window as any).__TAURI_INTERNALS__;
        }
    });
});
