import { fireEvent, render, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { LanguageProvider } from '../../../contexts/language-context';
import { DataLocation } from './DataLocation';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

it('leaves the current folder on cancel and waits for restart after confirmation', async () => {
    const command = vi.mocked(invoke);
    command.mockResolvedValueOnce('available').mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const view = render(<LanguageProvider><DataLocation /></LanguageProvider>);
    const button = await view.findByRole('button', { name: 'Select Folder' });
    fireEvent.click(button);
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    expect(await view.findByText(/Quit and reopen/)).toBeInTheDocument();
    expect(command).toHaveBeenLastCalledWith('choose_data_location');
    expect(button).not.toBeInTheDocument();
});
