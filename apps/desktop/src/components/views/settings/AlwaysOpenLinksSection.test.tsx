import { fireEvent, render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AlwaysOpenLinksSection } from './AlwaysOpenLinksSection';
import { getEnglishSettingsLabels } from './labels';

const native = vi.hoisted(() => ({ types: [] as string[], reset: vi.fn() }));
vi.mock('../../../lib/tauri-invoke', () => ({
    invokeNativeOr: async () => native.types,
    invokeNative: async (command: string) => { native.reset(command); },
}));

const section = () => render(<AlwaysOpenLinksSection t={getEnglishSettingsLabels()} showsHeader />);

describe('AlwaysOpenLinksSection', () => {
    beforeEach(() => { native.reset.mockReset(); });

    it('shows nothing while no link type is allowed', async () => {
        native.types = [];
        const { container } = section();
        await Promise.resolve();
        expect(container.innerHTML).toBe('');
    });

    it('names the allowed types and goes away after Reset', async () => {
        native.types = ['things', 'zotero'];
        const { container, findByText, getByRole } = section();
        await findByText('things, zotero');
        fireEvent.click(getByRole('button', { name: 'Reset' }));
        await waitFor(() => expect(container.innerHTML).toBe(''));
        expect(native.reset).toHaveBeenCalledWith('reset_always_open_link_types');
    });
});
