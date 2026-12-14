import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { useTaskStore } from '@mindwtr/core';
import type { KeybindingStyle } from './keybinding-context';
import { KeybindingProvider } from './keybinding-context';
import { LanguageProvider } from './language-context';
import { useUiStore } from '../store/ui-store';

const renderWithStyle = (style: KeybindingStyle, children: ReactNode, onNavigate = vi.fn(), currentView = 'inbox') => {
    useTaskStore.setState((state) => ({ settings: { ...state.settings, keybindingStyle: style } }));
    return render(
        <LanguageProvider>
            <KeybindingProvider currentView={currentView} onNavigate={onNavigate}>
                {children}
            </KeybindingProvider>
        </LanguageProvider>,
    );
};

const styles: KeybindingStyle[] = ['vim', 'standard', 'emacs'];

beforeEach(() => {
    useUiStore.setState({ editingTaskId: null });
});

afterEach(() => {
    cleanup();
});

describe('Ctrl+F focuses the view filter box (#1683)', () => {
    it.each(styles)('focuses the visible filter input in %s style', (style) => {
        const { getByLabelText } = renderWithStyle(style, (
            <div data-main-content tabIndex={-1}>
                <input aria-label="Filter" data-view-filter-input />
            </div>
        ));

        fireEvent.keyDown(window, { key: 'f', code: 'KeyF', ctrlKey: true });

        expect(document.activeElement).toBe(getByLabelText('Filter'));
    });

    it('accepts Cmd+F', () => {
        const { getByLabelText } = renderWithStyle('vim', (
            <div data-main-content tabIndex={-1}>
                <input aria-label="Filter" data-view-filter-input />
            </div>
        ));

        fireEvent.keyDown(window, { key: 'f', code: 'KeyF', metaKey: true });

        expect(document.activeElement).toBe(getByLabelText('Filter'));
    });

    it('opens a closed filter panel so its input can take focus', () => {
        const FilterPanel = () => {
            const [open, setOpen] = useState(false);
            return (
                <div data-main-content tabIndex={-1}>
                    <button type="button" data-view-filter-toggle onClick={() => setOpen(true)}>Filters</button>
                    {open && <input aria-label="Filter" data-view-filter-input autoFocus />}
                </div>
            );
        };
        const { getByLabelText } = renderWithStyle('standard', <FilterPanel />);

        fireEvent.keyDown(window, { key: 'f', code: 'KeyF', ctrlKey: true });

        expect(document.activeElement).toBe(getByLabelText('Filter'));
    });

    it('leaves Ctrl+F alone while typing in another field', () => {
        const { getByLabelText } = renderWithStyle('emacs', (
            <div data-main-content tabIndex={-1}>
                <input aria-label="Title" />
                <input aria-label="Filter" data-view-filter-input />
            </div>
        ));
        const title = getByLabelText('Title');
        title.focus();

        const event = new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true, bubbles: true, cancelable: true });
        title.dispatchEvent(event);

        expect(document.activeElement).toBe(title);
        expect(event.defaultPrevented).toBe(false);
    });
});
