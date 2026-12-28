import { act, render, screen as page, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { StartWindow } from './StartWindow';
import type { StartScreen, StartView } from './start-screen';

const native = vi.hoisted(() => ({
    invoke: vi.fn(async () => undefined as unknown),
    show: (_: unknown) => {},
}));
vi.mock('../lib/tauri-invoke', () => ({ invokeNative: native.invoke }));
vi.mock('@tauri-apps/api/event', () => ({
    listen: async (_: string, handler: (event: { payload: unknown }) => void) => {
        native.show = (payload) => handler({ payload });
        return () => {};
    },
}));

const toScreen = (view: StartView) => ({ oldLibrary: null, sync: 'off', problemWithChoice: null, ...view }) as StartScreen;
const show = (view: StartView) => act(() => native.show(toScreen(view)));

beforeEach(() => vi.clearAllMocks());

it('shows the result after Cancel, also when the move could not be stopped cleanly', async () => {
    render(<StartWindow first={toScreen({ state: 'copying', path: '/new', done: 1, total: 9 })} language="en" />);
    await userEvent.click(page.getByRole('button', { name: 'Cancel' }));
    expect(native.invoke).toHaveBeenCalledWith('data_folder_cancel');
    show({ state: 'copying', path: '/new', done: 2, total: 9 });
    expect(page.getByRole('heading')).toHaveTextContent('Stopping…');
    show({ state: 'notMoved', path: '/old', problem: { reason: 'sourceChanged', detail: null } });
    expect(page.getByRole('heading')).toHaveTextContent('Your data folder was not moved');
});

it('sends one choice at a time', async () => {
    let finish = () => {};
    native.invoke.mockImplementationOnce(() => new Promise<unknown>((resolve) => { finish = () => resolve(undefined); }));
    render(<StartWindow first={toScreen({ state: 'finishOrGoBack', path: '/new' })} language="en" />);
    await userEvent.click(page.getByRole('button', { name: 'Finish the move' }));
    expect(page.getByRole('button', { name: 'Keep the old folder' })).toBeDisabled();
    expect(native.invoke).toHaveBeenCalledExactlyOnceWith('data_folder_choose', { choice: { action: 'finishMove' } });
    finish();
    await waitFor(() => expect(page.getByRole('button', { name: 'Keep the old folder' })).toBeEnabled());
});
