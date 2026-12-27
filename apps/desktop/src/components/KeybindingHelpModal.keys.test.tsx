import { describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { KeybindingHelpModal } from './KeybindingHelpModal';
import { GLOBAL_QUICK_ADD_SHORTCUT_DEFAULT } from '../lib/global-quick-add-shortcut';

const renderModal = (style: 'vim' | 'emacs' | 'standard') => render(
    <KeybindingHelpModal
        style={style}
        onClose={vi.fn()}
        currentView="inbox"
        quickAddShortcut={GLOBAL_QUICK_ADD_SHORTCUT_DEFAULT}
        t={(key) => key}
    />,
);

const shortcutKeys = (container: HTMLElement): string[] => Array.from(
    container.ownerDocument.querySelectorAll('[role="group"]'),
)
    .filter((group) => !group.getAttribute('aria-labelledby')?.endsWith('keybindings.section.quickAddSyntax'))
    .flatMap((group) => Array.from(group.querySelectorAll('code')))
    .flatMap((code) => (code.textContent ?? '').split(' / ').map((key) => key.trim()));

describe('KeybindingHelpModal key list (#1683)', () => {
    it.each(['vim', 'standard', 'emacs'] as const)('lists every %s key once, except the key that opens and saves an edit', (style) => {
        const { container } = renderModal(style);
        const keys = shortcutKeys(container);
        const duplicates = keys.filter((key, index) => keys.indexOf(key) !== index);

        expect(duplicates).toEqual([`${/mac/i.test(navigator.platform) ? 'Cmd' : 'Ctrl'}+Enter`]);
    });

    it.each(['vim', 'standard', 'emacs'] as const)('lists the view filter key in %s help', (style) => {
        const { getByText } = renderModal(style);
        const primary = /mac/i.test(navigator.platform) ? 'Cmd' : 'Ctrl';

        expect(getByText(`${primary}+F`)).toBeInTheDocument();
    });

    it.each([['vim', 'gP'], ['standard', 'gP'], ['emacs', 'Alt+Shift+P']] as const)('lists the go-to-project key in %s help', (style, keys) => {
        const { getByText } = renderModal(style);

        expect(getByText(keys)).toBeInTheDocument();
    });

    it.each(['vim', 'standard', 'emacs'] as const)('lists the saved search keys in %s help', (style) => {
        const { getByText } = renderModal(style);
        const alt = /mac/i.test(navigator.platform) ? 'Option' : 'Alt';

        expect(getByText(style === 'emacs' ? `${alt}+1-9` : 'g1-g9')).toBeInTheDocument();
    });

    it.each(['vim', 'standard', 'emacs'] as const)('lists the new project key in %s help', (style) => {
        const { getByText } = renderModal(style);
        const primary = /mac/i.test(navigator.platform) ? 'Cmd' : 'Ctrl';

        expect(getByText(`${primary}+Shift+N`)).toBeInTheDocument();
    });

    it.each([['vim', 'za / zo / zc', 'zR / zM'], ['standard', '[ / ]', '} / {'], ['emacs', '[ / ]', '} / {']] as const)('lists the fold keys in %s help', (style, section, all) => {
        const { getByText } = renderModal(style);

        expect(getByText(section)).toBeInTheDocument();
        expect(getByText(all)).toBeInTheDocument();
    });
});
