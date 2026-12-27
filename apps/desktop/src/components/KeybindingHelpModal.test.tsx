import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import { KeybindingHelpModal } from './KeybindingHelpModal';
import { GLOBAL_QUICK_ADD_SHORTCUT_DEFAULT } from '../lib/global-quick-add-shortcut';

describe('KeybindingHelpModal', () => {
    const renderModal = (style: 'vim' | 'emacs' | 'standard') => {
        return render(
            <KeybindingHelpModal
                style={style}
                onClose={vi.fn()}
                currentView="inbox"
                quickAddShortcut={GLOBAL_QUICK_ADD_SHORTCUT_DEFAULT}
                t={(key) => key}
            />
        );
    };

    it('shows complete vim keybinding help entries', () => {
        const { getByText, queryByText } = renderModal('vim');
        const primary = /mac/i.test(navigator.platform) ? 'Cmd' : 'Ctrl';

        expect(getByText(`${primary}+,`)).toBeInTheDocument();
        expect(getByText(primary === 'Cmd' ? 'Cmd+Option+S' : 'Ctrl+Alt+S')).toBeInTheDocument();
        expect(getByText(`${primary}+B / ${primary}+\\`)).toBeInTheDocument();
        expect(getByText(`${primary}+Shift+D`)).toBeInTheDocument();
        expect(getByText(`${primary}+Shift+C`)).toBeInTheDocument();
        expect(getByText('F11')).toBeInTheDocument();
        expect(getByText('a')).toBeInTheDocument();
        expect(getByText('Global quick add')).toBeInTheDocument();
        expect(getByText('In-app quick add')).toBeInTheDocument();
        expect(getByText('gi')).toBeInTheDocument();
        expect(getByText('1-9 / Shift+A 1-9')).toBeInTheDocument();
        expect(getByText('0 / Shift+A 0')).toBeInTheDocument();
        expect(getByText('dd')).toBeInTheDocument();
        expect(getByText('gT')).toBeInTheDocument();
        expect(queryByText('Alt-i')).not.toBeInTheDocument();
    });

    it('shows complete emacs keybinding help entries', () => {
        const { getByText, queryByText } = renderModal('emacs');
        const primary = /mac/i.test(navigator.platform) ? 'Cmd' : 'Ctrl';

        expect(getByText(`${primary}+,`)).toBeInTheDocument();
        expect(getByText(primary === 'Cmd' ? 'Cmd+Option+S' : 'Ctrl+Alt+S')).toBeInTheDocument();
        expect(getByText('Ctrl+H / Ctrl+?')).toBeInTheDocument();
        expect(getByText('a')).toBeInTheDocument();
        expect(getByText('Global quick add')).toBeInTheDocument();
        expect(getByText('In-app quick add')).toBeInTheDocument();
        expect(getByText('Alt+I')).toBeInTheDocument();
        expect(getByText('Alt+Shift+A')).toBeInTheDocument();
        expect(getByText('Alt+Shift+T')).toBeInTheDocument();
        expect(getByText('Ctrl+N / Ctrl+P / ↑ / ↓')).toBeInTheDocument();
        expect(getByText('F11')).toBeInTheDocument();
        expect(queryByText('gi')).not.toBeInTheDocument();
    });

    it.each(['vim', 'standard', 'emacs'] as const)('shows native copy in %s help', (style) => {
        const { getByText } = renderModal(style);
        const primary = /mac/i.test(navigator.platform) ? 'Cmd' : 'Ctrl';
        expect(getByText(`${primary}+C`).parentElement).toHaveTextContent('keybindings.list.copyTitle');
    });

    it.each(['vim', 'standard'] as const)('shows the move and insert keys in %s help (#1683)', (style) => {
        const { getByText } = renderModal(style);
        const alt = /mac/i.test(navigator.platform) ? 'Option' : 'Alt';
        expect(getByText(new RegExp(`^Shift\\+J / ${alt}\\+↓`)).parentElement).toHaveTextContent('Move task down');
        expect(getByText('o').parentElement).toHaveTextContent('New task below');
        expect(getByText('O').parentElement).toHaveTextContent('New task above');
    });

    it('shows Alt arrows and Ctrl+O in emacs help (#1683)', () => {
        const { getByText, queryByText } = renderModal('emacs');
        const alt = /mac/i.test(navigator.platform) ? 'Option' : 'Alt';
        expect(getByText(new RegExp(`^${alt}\\+↑`)).parentElement).toHaveTextContent('Move task up');
        expect(getByText('Ctrl+O').parentElement).toHaveTextContent('New task below');
        expect(queryByText(/Shift\+J/)).not.toBeInTheDocument();
    });

    it.each(['vim', 'standard', 'emacs'] as const)('lists redo in %s help', (style) => {
        const { getByText, queryByText } = renderModal(style);
        const primary = /mac/i.test(navigator.platform) ? 'Cmd' : 'Ctrl';
        expect(getByText(`${primary}+Shift+Z`).parentElement).toHaveTextContent('Redo');
        if (style === 'vim') {
            expect(getByText('u').parentElement).toHaveTextContent('Undo last complete/delete');
            expect(getByText('Ctrl+R').parentElement).toHaveTextContent('Redo');
        } else {
            expect(queryByText('Ctrl+R')).not.toBeInTheDocument();
        }
    });

    it.each(['vim', 'standard', 'emacs'] as const)('lists the selection keys in %s help', (style) => {
        const { getByText, queryByText } = renderModal(style);
        const primary = /mac/i.test(navigator.platform) ? 'Cmd' : 'Ctrl';
        expect(getByText('Shift+↑ / Shift+↓').parentElement).toHaveTextContent('Extend selection');
        expect(getByText(`${primary}+A`).parentElement).toHaveTextContent('Select all tasks');
        expect(getByText(/ \/ Clear selection$/).parentElement).toHaveTextContent(/^Esc/);
        if (style === 'vim') expect(getByText('V').parentElement).toHaveTextContent('Line selection');
        else expect(queryByText('V')).not.toBeInTheDocument();
    });

    it.each(['vim', 'standard', 'emacs'] as const)('shows the Today\'s Focus shortcut in %s help', (style) => {
        const { getByText } = renderModal(style);

        expect(getByText('S').parentElement).toHaveTextContent("Add to today's focus");
    });

    it('shows the Standard rename shortcut', () => {
        const { getByText } = renderModal('standard');

        expect(getByText('F2').parentElement).toHaveTextContent('Rename task');
    });

    it('focuses an empty search field when it opens', () => {
        const { getByRole } = renderModal('vim');
        const search = getByRole('combobox', { name: 'common.search' });

        expect(search).toHaveFocus();
        expect(search).toHaveValue('');
    });

    it('filters shortcuts by label or keys, ignoring case and word order', () => {
        const { getByRole, queryByText, getByText } = renderModal('vim');
        const search = getByRole('combobox', { name: 'common.search' });

        fireEvent.change(search, { target: { value: 'QUICK global' } });
        expect(getByText('Global quick add')).toBeInTheDocument();
        expect(queryByText('In-app quick add')).not.toBeInTheDocument();
        expect(queryByText('keybindings.section.taskList')).not.toBeInTheDocument();

        fireEvent.change(search, { target: { value: 'gT' } });
        expect(getByText('Go to Trash')).toBeInTheDocument();
        expect(queryByText('keybindings.goInbox')).not.toBeInTheDocument();
    });

    it('shows no matches when nothing fits the search', () => {
        const { getByRole, getByText, queryAllByRole } = renderModal('vim');

        fireEvent.change(getByRole('combobox', { name: 'common.search' }), { target: { value: 'zzzz-nothing' } });

        expect(queryAllByRole('option')).toHaveLength(0);
        expect(getByText('common.noMatches')).toBeInTheDocument();
    });

    it('moves the highlight through the filtered list with the arrow keys', () => {
        const { getByRole, getAllByRole } = renderModal('vim');
        const search = getByRole('combobox', { name: 'common.search' });
        fireEvent.change(search, { target: { value: 'quick add' } });
        const options = getAllByRole('option');
        expect(options.length).toBeGreaterThan(1);
        expect(options[0]).toHaveAttribute('aria-selected', 'true');

        fireEvent.keyDown(search, { key: 'ArrowDown' });
        expect(getAllByRole('option')[1]).toHaveAttribute('aria-selected', 'true');
        expect(search).toHaveAttribute('aria-activedescendant', getAllByRole('option')[1].id);

        fireEvent.keyDown(search, { key: 'ArrowUp' });
        fireEvent.keyDown(search, { key: 'ArrowUp' });
        expect(getAllByRole('option')[0]).toHaveAttribute('aria-selected', 'true');
    });
});
