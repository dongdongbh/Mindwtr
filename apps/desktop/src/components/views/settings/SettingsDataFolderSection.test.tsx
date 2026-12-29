import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { LanguageProvider } from '../../../contexts/language-context';
import type { DataFolderInfo } from '../../../lib/data-folder';
import { registerTaskEditExitRequest } from '../../Task/task-edit-session';

const { invoke, open, flush } = vi.hoisted(() => ({ invoke: vi.fn(), open: vi.fn(), flush: vi.fn() }));

vi.mock('../../../lib/tauri-invoke', () => ({ invokeNative: invoke }));
vi.mock('../../../lib/native-dialog', () => ({ open }));
vi.mock('@mindwtr/core', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@mindwtr/core')>()),
    flushPendingSave: flush,
}));

import { SettingsDataFolderSection } from './SettingsDataFolderSection';

const standard: DataFolderInfo = { folder: '/home/a/mindwtr/data', isMoved: false, copies: [] };
const oldCopy = {
    folder: '/home/a/mindwtr/data.before-move-1', size: 1_200_000, isThere: true, canDelete: true, mayDiffer: false,
};
const keptCopy = { ...oldCopy, folder: '/disk/Mindwtr', mayDiffer: true };
const preview = { folder: '/disk/Mindwtr', size: 1_200_000, free: 9_000_000_000, isPrivate: true };

let answers: Record<string, unknown>;
const calls = (command: string) => invoke.mock.calls.filter(([name]) => name === command).map(([, args]) => args);

const openSection = async (info: DataFolderInfo, offer = 'move') => {
    answers = { data_folder_offer: offer, data_folder_info: info, data_folder_preview: preview, ...answers };
    render(<LanguageProvider><SettingsDataFolderSection /></LanguageProvider>);
    fireEvent.click(await screen.findByRole('button', { name: /^Data folder/ }));
    await screen.findByText(info.folder);
    await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull());
};

beforeEach(() => {
    answers = {};
    open.mockReset();
    flush.mockReset().mockResolvedValue(undefined);
    invoke.mockReset().mockImplementation(async (command: string) => {
        const answer = answers[command];
        if (answer && typeof answer === 'object' && 'reason' in answer) throw answer;
        return answer;
    });
});

describe('SettingsDataFolderSection', () => {
    it('stays hidden where a move is not offered, and reads no folder until it is opened', async () => {
        answers = { data_folder_offer: null };
        const { container, unmount } = render(<LanguageProvider><SettingsDataFolderSection /></LanguageProvider>);
        await waitFor(() => expect(calls('data_folder_offer')).toHaveLength(1));
        expect(container.textContent).toBe('');
        unmount();
        answers = { data_folder_offer: 'move' };
        render(<LanguageProvider><SettingsDataFolderSection /></LanguageProvider>);
        await screen.findByRole('button', { name: /^Data folder/ });
        expect(calls('data_folder_info')).toHaveLength(0);
    });

    it.each([
        ['portable', 'To move your data, move the whole Mindwtr folder.'],
        ['fixed', 'This version of Mindwtr can only keep its data here.'],
    ])('explains why a %s app has no move button', async (offer, text) => {
        await openSection(standard, offer);
        expect(screen.getByText(text)).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Move…' })).toBeNull();
    });

    it('shows only the folder, one button and the help line, and keeps the rest one level deeper', async () => {
        await openSection(standard);
        expect(screen.getByText(/older version of Mindwtr/)).toBeTruthy();
        expect(document.querySelector('details')).toBeNull();
        cleanup();
        answers = {};
        await openSection({ ...standard, isMoved: true, copies: [oldCopy] });
        const more = document.querySelector('details')!;
        expect(more.open).toBe(false);
        expect(within(more).getByText('More options')).toBeTruthy();
        expect(within(more).getByText('Old copy')).toBeTruthy();
        const outside = screen.getAllByRole('button', { hidden: true }).filter((button) => !more.contains(button));
        expect(outside.map((button) => button.textContent)).toEqual([expect.stringMatching(/^Data folder/), 'Move…']);
    });

    it('asks before the move, saves first, and then sends the folder and the look', async () => {
        open.mockResolvedValue('/disk');
        await openSection(standard);
        expect(screen.queryByRole('button', { name: /standard folder/ })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Move…' }));
        const dialog = await screen.findByRole('dialog');
        for (const text of ['/disk/Mindwtr', 'Size: 1 MB. Free space there: 9 GB.', 'backup program', 'Sync does not change']) {
            expect(dialog.textContent).toContain(text);
        }
        expect(dialog.textContent).not.toContain('Other accounts');
        expect(calls('data_folder_move')).toHaveLength(0);
        answers.data_folder_move = new Promise(() => undefined);
        fireEvent.click(within(dialog).getByRole('button', { name: 'Move and restart' }));
        await waitFor(() => expect(calls('data_folder_move')).toHaveLength(1));
        expect(screen.getByRole('button', { name: 'Move…' })).toHaveProperty('disabled', true);
        expect(calls('data_folder_move')[0]).toEqual({
            chosen: '/disk',
            look: { language: 'en', theme: 'system', textSize: 'default' },
        });
        expect(flush.mock.invocationCallOrder[0]).toBeLessThan(Math.max(...invoke.mock.invocationCallOrder));
    });

    it('does not move when the changes cannot be saved or the question is cancelled', async () => {
        open.mockResolvedValue('/disk');
        flush.mockRejectedValue(new Error('disk full'));
        await openSection(standard);
        fireEvent.click(screen.getByRole('button', { name: 'Move…' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        fireEvent.click(screen.getByRole('button', { name: 'Move…' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Move and restart' }));
        expect((await screen.findByRole('alert')).textContent).toContain('the folder was not moved');
        expect(calls('data_folder_move')).toHaveLength(0);
    });

    it('waits for an open task editor before the restart', async () => {
        const askEditor = vi.fn();
        const stop = registerTaskEditExitRequest(askEditor);
        open.mockResolvedValue('/disk');
        await openSection(standard);
        fireEvent.click(screen.getByRole('button', { name: 'Move…' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Move and restart' }));
        await waitFor(() => expect(askEditor).toHaveBeenCalledTimes(1));
        expect(calls('data_folder_move')).toHaveLength(0);
        stop();
    });

    it('says why a folder is refused, and warns about a drive that is open to other accounts', async () => {
        open.mockResolvedValue('/disk');
        answers = { data_folder_preview: { reason: 'alreadyHasLibrary', detail: null } };
        await openSection(standard);
        fireEvent.click(screen.getByRole('button', { name: 'Move…' }));
        expect((await screen.findByRole('alert')).textContent).toContain('already holds a Mindwtr library');
        expect(screen.queryByRole('dialog')).toBeNull();
        answers.data_folder_preview = { reason: 'inMemory', detail: null };
        fireEvent.click(screen.getByRole('button', { name: 'Move…' }));
        await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('lost when the computer restarts'));
        answers.data_folder_preview = { ...preview, isPrivate: false };
        fireEvent.click(screen.getByRole('button', { name: 'Move…' }));
        expect((await screen.findByRole('dialog')).textContent).toContain('Other accounts');
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it('moves back to the standard folder without a folder question', async () => {
        await openSection({ ...standard, folder: '/disk/Mindwtr', isMoved: true });
        fireEvent.click(screen.getByRole('button', { name: 'Move back to the standard folder…' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Move and restart' }));
        await waitFor(() => expect(calls('data_folder_move')).toHaveLength(1));
        expect(calls('data_folder_move')[0]).toMatchObject({ chosen: null });
        expect(open).not.toHaveBeenCalled();
    });

    it('deletes a copy only after a question that shows its folder', async () => {
        await openSection({ ...standard, copies: [oldCopy, keptCopy] });
        fireEvent.click(screen.getByRole('button', { name: 'Delete: Kept copy' }));
        const dialog = await screen.findByRole('dialog');
        expect(dialog.textContent).toContain('/disk/Mindwtr');
        expect(dialog.textContent).toContain('may hold changes that your library does not have');
        expect(calls('data_folder_delete_copy')).toHaveLength(0);
        answers.data_folder_info = { ...standard, copies: [oldCopy] };
        fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
        await waitFor(() => expect(screen.queryByText('Kept copy')).toBeNull());
        expect(calls('data_folder_delete_copy')).toEqual([{ folder: '/disk/Mindwtr' }]);
        expect(screen.getByText('Old copy')).toBeTruthy();
    });

    it('offers no delete for a copy that is missing or cannot be deleted now', async () => {
        await openSection({
            ...standard,
            copies: [
                { ...oldCopy, canDelete: false },
                { ...keptCopy, isThere: false, canDelete: false, size: null },
            ],
        });
        expect(screen.queryByRole('button', { name: /^Delete/ })).toBeNull();
        expect(screen.getByText(/cannot delete this copy now/)).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Remove from list' }));
        const dialog = await screen.findByRole('dialog');
        expect(dialog.textContent).toContain('The folder itself is not deleted');
        expect(dialog.textContent).toContain('/disk/Mindwtr');
        expect(calls('data_folder_forget_copy')).toHaveLength(0);
        fireEvent.click(within(dialog).getByRole('button', { name: 'Remove from list' }));
        await waitFor(() => expect(calls('data_folder_forget_copy')).toEqual([{ folder: '/disk/Mindwtr' }]));
    });
});
