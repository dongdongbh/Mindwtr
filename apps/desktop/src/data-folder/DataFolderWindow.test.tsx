import { act, fireEvent, render, screen as page } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getTranslator, loadTranslations } from '@mindwtr/core';
import { formatSize } from './data-folder-text';
import { DataFolderWindow } from './DataFolderWindow';
import type { StartScreen, StartView } from './start-screen';

const choose = vi.fn();
const findFolder = vi.fn();
const cancel = vi.fn();
const library = {
    folder: '/home/a/data.before-move-1', tasks: 47, projects: 6, lastChange: '2026-12-20T10:00:00.000Z', isEmpty: false,
};
const oldLibrary = { ...library, id: '0123456789abcdef' };
const PATH = 'D:\\Mindwtr';

const toScreen = (view: StartView, extra: Partial<StartScreen> = {}) => ({
    oldLibrary: null, sync: 'off', canChangeLibrary: true, problemWithChoice: null, ...view, ...extra,
}) as StartScreen;

const element = (screen: StartScreen, isStopping = false) => (
    <DataFolderWindow
        screen={screen}
        language="en"
        t={getTranslator('en')}
        isBusy={false}
        isStopping={isStopping}
        choose={choose}
        findFolder={findFolder}
        cancel={cancel}
    />
);
const show = (view: StartView, extra?: Partial<StartScreen>) => render(element(toScreen(view, extra)));
const names = () => page.queryAllByRole('button').map((button) => button.textContent);
const press = (name: string) => userEvent.click(page.getByRole('button', { name }));

beforeEach(() => vi.clearAllMocks());

describe('DataFolderWindow', () => {
    it.each<[string, StartView, string[], string]>([
        ['copying', { state: 'copying', path: PATH, done: 5e8, total: 2e9 }, ['Cancel'], 'heading'],
        ['switching', { state: 'switching', path: PATH }, [], 'heading'],
        ['finish or go back', { state: 'finishOrGoBack', path: PATH }, ['Keep the old folder', 'Finish the move'], 'Finish the move'],
        ['finish only', { state: 'finishOnly', path: PATH }, ['Finish the move'], 'Finish the move'],
        ['both folders missing', { state: 'connectForMove', old: 'C:\\a', new: PATH }, ['Start without it…', 'Find the folder…'], 'heading'],
        ['folder missing', { state: 'folderMissing', path: PATH }, ['Start without it…', 'Find the folder…'], 'heading'],
        ['hand-made link', { state: 'linkTargetMissing', link: 'C:\\a', target: PATH }, ['Try again'], 'Try again'],
        ['unreadable record', { state: 'recordUnreadable' }, ['Start without it…', 'Find the folder…'], 'Find the folder…'],
        ['database missing', { state: 'databaseMissing', path: PATH, saved: null }, ['Start without it…', 'Find the folder…'], 'heading'],
        ['saved copy', { state: 'databaseMissing', path: PATH, saved: { tasks: 5, lastChange: null } }, ['Start without it…', 'Find the folder…', 'Restore from the last saved copy'], 'Restore from the last saved copy'],
        ['two libraries', { state: 'twoLibraries', standard: library, movedPath: PATH, moved: library }, ['Use this one', 'Use this one'], 'heading'],
        ['one damaged library', { state: 'twoLibraries', standard: library, movedPath: PATH, moved: null }, ['Use this one'], 'heading'],
        ['kept copy', { state: 'keptCopy', path: PATH, summary: library, canOpen: false }, ['Open Mindwtr'], 'Open Mindwtr'],
        ['kept copy beside an empty library', { state: 'keptCopy', path: PATH, summary: library, canOpen: true }, ['Keep the empty one', 'Open this library'], 'heading'],
    ])('%s: shows its buttons and puts the focus in the right place', (_, view, buttons, focused) => {
        show(view);
        expect(names()).toEqual(buttons);
        expect(document.activeElement).toBe(
            focused === 'heading' ? page.getByRole('heading') : page.getByRole('button', { name: focused }),
        );
    });

    it('names a link made by hand, and never says that Mindwtr moved the folder', async () => {
        show({ state: 'linkTargetMissing', link: '/home/a/mindwtr', target: '/drive/library' });
        page.getByText('/home/a/mindwtr leads to /drive/library, which cannot be found.');
        expect(document.body.textContent).not.toMatch(/move/i);
        await press('Try again');
        expect(choose).toHaveBeenCalledWith({ action: 'lookAgain' });
    });

    it('offers to try again only when another program uses the data', async () => {
        const view = (reason: string): StartView => ({ state: 'notMoved', path: PATH, problem: { reason, detail: null } });
        const { unmount } = show(view('inUse'));
        expect(names()).toEqual(['Try again', 'Open Mindwtr']);
        await press('Try again');
        expect(choose).toHaveBeenCalledWith({ action: 'finishMove' });
        unmount();
        show(view('notEnoughSpace'));
        expect(names()).toEqual(['Open Mindwtr']);
        page.getByText('There is not enough free space on the new drive.');
    });

    it('asks again before it starts with the old copy', async () => {
        show({ state: 'folderMissing', path: PATH }, { oldLibrary, sync: 'on' });
        await press('Start without it…');
        expect(choose).not.toHaveBeenCalled();
        page.getByText(oldLibrary.folder);
        page.getByText('Tasks: 47');
        expect(document.activeElement).toBe(page.getByRole('button', { name: 'Back' }));
        await press('Use the old copy');
        expect(choose).toHaveBeenCalledWith({ action: 'startWithOldCopy', id: oldLibrary.id });
    });

    it('warns about returning deleted tasks only when sync is on and the copy is 85 days old', async () => {
        const daysAgo = (days: number) => ({
            ...oldLibrary, lastChange: new Date(Date.now() - days * 86_400_000 - 60_000).toISOString(),
        });
        for (const [sync, days, warns] of [['off', 200, false], ['on', 84, false], ['on', 85, true]] as const) {
            const { unmount } = show({ state: 'folderMissing', path: PATH }, { oldLibrary: daysAgo(days), sync });
            await press('Start without it…');
            expect(page.queryByText(/This copy is old/) !== null).toBe(warns);
            unmount();
        }
    });

    it('starts another library with Enter only after the person moved the focus there', async () => {
        const { unmount } = show({ state: 'folderMissing', path: PATH });
        await press('Start without it…');
        await userEvent.keyboard('{Enter}');
        expect(choose).not.toHaveBeenCalled();
        await press('Start without it…');
        page.getByRole('button', { name: 'Start empty' }).focus();
        await userEvent.keyboard('{Enter}');
        expect(choose).toHaveBeenCalledWith({ action: 'startEmpty' });
        unmount();
        choose.mockClear();
        show({ state: 'twoLibraries', standard: library, movedPath: PATH, moved: library });
        await userEvent.keyboard('{Enter}');
        expect(choose).not.toHaveBeenCalled();
        await userEvent.tab();
        await userEvent.keyboard('{Enter}');
        expect(choose).toHaveBeenCalledWith({ action: 'useMovedLibrary' });
    });

    it.each<[string, StartView]>([
        ['Finish the move', { state: 'finishOnly', path: PATH }],
        [`Use this one: ${PATH}`, { state: 'twoLibraries', standard: library, movedPath: PATH, moved: library }],
    ])('ignores a held Enter key on "%s"', (name, view) => {
        show(view);
        const event = new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true });
        act(() => void page.getByRole('button', { name }).dispatchEvent(event));
        expect(event.defaultPrevented).toBe(true);
    });

    it.each<[string, StartView]>([
        ['finish or go back', { state: 'finishOrGoBack', path: PATH }],
        ['finish only', { state: 'finishOnly', path: PATH }],
        ['wrong folder', { state: 'wrongFolder', path: PATH }],
        ['database missing', { state: 'databaseMissing', path: PATH, saved: null }],
    ])('%s: names the folder between the sentence about it and the next step', (_, view) => {
        show(view);
        const [before, path, after] = [...page.getByRole('main').querySelectorAll('div > p')].map((line) => line.textContent);
        expect(before).toMatch(/this folder:$/);
        expect(path).toBe(PATH);
        expect(after).toMatch(/\.$/);
    });

    it('says what sync does with a task that changed in both libraries', () => {
        const view: StartView = { state: 'twoLibraries', standard: library, movedPath: PATH, moved: library };
        const { unmount } = show(view, { sync: 'on' });
        page.getByText('If you changed the same task in both, sync keeps only one of the changes.');
        unmount();
        show(view);
        expect(page.queryByText(/changed the same task/)).toBeNull();
    });

    it.each<[string, StartView, string[]]>([
        ['folder missing', { state: 'folderMissing', path: PATH }, ['Find the folder…']],
        ['both folders missing', { state: 'connectForMove', old: 'C:\\a', new: PATH }, ['Find the folder…']],
        ['two libraries', { state: 'twoLibraries', standard: library, movedPath: PATH, moved: library }, ['Try again']],
    ])('%s: offers no other library when it cannot be changed', (_, view, buttons) => {
        show(view, { sync: 'icloud', canChangeLibrary: false });
        expect(names()).toEqual(buttons);
    });

    it('says which folder to move when no library can be chosen', () => {
        const other = { ...library, folder: '/standard' };
        show({ state: 'twoLibraries', standard: other, movedPath: PATH, moved: library }, { sync: 'icloud', canChangeLibrary: false });
        expect(page.getByRole('heading').textContent).toBe('Mindwtr found two libraries');
        page.getByText(/Move the second folder to another place\. Then try again\./);
        expect(page.getAllByRole('listitem').filter((item) => item.querySelector('[dir=ltr]')).map((item) => item.querySelector('[dir=ltr]')!.textContent)).toEqual([PATH, '/standard']);
        expect(page.queryByText(/The other one is kept|changed the same task/)).toBeNull();
    });

    it('moves the focus and describes the page when the state changes', () => {
        const { rerender } = show({ state: 'folderMissing', path: PATH });
        rerender(element(toScreen({ state: 'finishOnly', path: PATH })));
        const button = page.getByRole('button', { name: 'Finish the move' });
        expect(document.activeElement).toBe(button);
        expect(button).toHaveAccessibleDescription(/Your data is in the new folder.*the new one is complete/);
    });

    it('announces the phases of the move without moving the focus', () => {
        const { rerender } = show({ state: 'copying', path: PATH, done: 0, total: 10 });
        page.getByRole('button', { name: 'Cancel' }).focus();
        rerender(element(toScreen({ state: 'checking', path: PATH })));
        expect(page.getByRole('status')).toHaveTextContent('Checking the copy…');
        expect(document.activeElement).toBe(page.getByRole('button', { name: 'Cancel' }));
        fireEvent.click(page.getByRole('button', { name: 'Cancel' }));
        expect(cancel).toHaveBeenCalledOnce();
        rerender(element(toScreen({ state: 'checking', path: PATH }), true));
        expect(page.getByRole('heading')).toHaveTextContent('Stopping…');
        expect(names()).toEqual([]);
    });

    it('shows a wrong choice as an alert', () => {
        show({ state: 'folderMissing', path: PATH }, { problemWithChoice: { reason: 'notTheMissingFolder', detail: null } });
        expect(page.getByRole('alert')).toHaveTextContent('This is not the folder that Mindwtr is looking for.');
    });

    it('says which library to move when the found folder cannot be used yet', () => {
        show(
            { state: 'folderMissing', path: PATH },
            { sync: 'icloud', canChangeLibrary: false, problemWithChoice: { reason: 'standardFolderHasLibrary', detail: '/standard/data' } },
        );
        const text = page.getByRole('alert').textContent!.replace(/[\u2066\u2069]/g, '');
        expect(text).toBe('Another library is in the standard folder, so Mindwtr cannot use your folder yet. Move the other library to another place, and try again. It is here: /standard/data');
    });

    it('reads from right to left in Persian, but shows a path from left to right', async () => {
        await loadTranslations('fa');
        const persian = toScreen({ state: 'folderMissing', path: PATH });
        render(<DataFolderWindow {...element(persian).props} language="fa" t={getTranslator('fa')} />);
        expect(page.getByRole('main')).toHaveAttribute('dir', 'rtl');
        expect(page.getByText(PATH)).toHaveAttribute('dir', 'ltr');
    });

    it('writes sizes in the units of the language', () => {
        expect(formatSize(0, 'en')).toBe('0 byte');
        expect(formatSize(1_234_000_000, 'en')).toBe('1.2 GB');
        expect(formatSize(1_234_000_000, 'de')).toBe('1,2\u00a0GB');
    });
});
