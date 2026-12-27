import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { useTaskStore, type Task } from '@mindwtr/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PersistenceFailureBanner, PersistenceFailureBannerView } from './PersistenceFailureBanner';
import { LanguageProvider } from '../contexts/language-context';

const mocks = vi.hoisted(() => ({
    exportDesktopBackup: vi.fn(async () => true),
    invokeNative: vi.fn(),
    logWarn: vi.fn(async () => undefined),
}));

vi.mock('../lib/data-transfer', () => ({ exportDesktopBackup: mocks.exportDesktopBackup }));
vi.mock('../lib/runtime', async (importOriginal) => ({
    ...await importOriginal<typeof import('../lib/runtime')>(),
    isTauriRuntime: () => true,
}));
vi.mock('../lib/tauri-invoke', async (importOriginal) => ({
    ...await importOriginal<typeof import('../lib/tauri-invoke')>(),
    invokeNative: mocks.invokeNative,
}));
vi.mock('../lib/app-log', async (importOriginal) => ({
    ...await importOriginal<typeof import('../lib/app-log')>(),
    logWarn: mocks.logWarn,
}));

const failure = {
    message: 'Failed to save data: secret native detail',
    failedAt: '2026-08-09T12:00:00.000Z',
    retrying: false,
};

describe('PersistenceFailureBannerView', () => {
    it('keeps the diagnostic detail private and offers recovery', () => {
        const onRetry = vi.fn();
        const { getByRole, queryByText } = render(
            <LanguageProvider>
                <PersistenceFailureBannerView failure={failure} onRetry={onRetry} />
            </LanguageProvider>
        );

        expect(getByRole('alert')).toHaveTextContent('Your latest changes could not be saved');
        expect(queryByText(/secret native detail/i)).not.toBeInTheDocument();
        fireEvent.click(getByRole('button', { name: 'Try again' }));
        expect(onRetry).toHaveBeenCalledTimes(1);
    });

    it('disables repeated retries while one is running', () => {
        const { getByRole } = render(
            <LanguageProvider>
                <PersistenceFailureBannerView failure={{ ...failure, retrying: true }} onRetry={vi.fn()} />
            </LanguageProvider>
        );

        expect(getByRole('button', { name: 'Saving…' })).toBeDisabled();
    });
});

describe('PersistenceFailureBanner with a damaged database', () => {
    const task: Task = {
        id: 'old',
        title: 'Old',
        status: 'inbox',
        tags: [],
        contexts: [],
        createdAt: '2026-08-09T12:00:00.000Z',
        updatedAt: '2026-08-09T12:00:00.000Z',
    };
    const showTasks = (tasks: Task[]) => useTaskStore.setState({ tasks, _allTasks: tasks });
    const renderBanner = (loadFinished: boolean) => render(
        <LanguageProvider>
            <PersistenceFailureBanner loadFinished={loadFinished} />
        </LanguageProvider>
    );
    const failWith = (message: string) => useTaskStore.setState({ persistenceFailure: { ...failure, message } });

    beforeEach(() => {
        vi.clearAllMocks();
        mocks.invokeNative.mockResolvedValue(false);
        useTaskStore.setState({ persistenceFailure: null });
        showTasks([task]);
    });
    afterEach(() => {
        showTasks([]);
        useTaskStore.setState({ persistenceFailure: null });
    });

    it('says so right after the start, before any save fails, and exports what the app shows', async () => {
        mocks.invokeNative.mockResolvedValue(true);
        const { findByRole, getByRole } = renderBanner(true);

        expect(await findByRole('alert')).toHaveTextContent(/database file on this computer is damaged/i);
        expect(mocks.invokeNative).toHaveBeenCalledWith('is_database_damaged');
        fireEvent.click(getByRole('button', { name: 'Export Backup' }));
        await waitFor(() => expect(mocks.exportDesktopBackup).toHaveBeenCalledTimes(1));
        expect(mocks.logWarn).toHaveBeenCalledTimes(1);
        expect(mocks.logWarn).toHaveBeenCalledWith('Damaged database notice shown', {
            scope: 'storage',
            extra: { releaseCheck: 'v1.4.1/desktop-damaged-database', source: 'load' },
            force: false,
        });
    });

    it('names the way back instead of an export when nothing could be read, also after a later save fails', async () => {
        mocks.invokeNative.mockResolvedValue(true);
        showTasks([]);
        const { findByRole, getByRole, queryByRole } = renderBanner(true);

        expect(await findByRole('alert')).toHaveTextContent(/could not read your tasks.*Quit Mindwtr.*If you use sync, wait until it ends.*Only if they do not, restore a snapshot \(Settings › Sync\) or a backup \(Settings › Data\)/i);
        act(() => {
            showTasks([task]);
            failWith('Failed to save data: file is not a database');
        });
        expect(getByRole('alert')).toHaveTextContent(/could not read your tasks/i);
        expect(getByRole('alert')).not.toHaveTextContent(/last copy/i);
        expect(queryByRole('button')).toBeNull();
        expect(mocks.logWarn).toHaveBeenCalledTimes(1);
        expect(mocks.logWarn).toHaveBeenCalledWith('Damaged database notice shown', {
            scope: 'storage',
            extra: { releaseCheck: 'v1.4.1/desktop-damaged-database', source: 'load-empty' },
            force: true,
        });
    });

    it.each([
        'Failed to save data: file is not a database',
        'Failed to save data: database disk image is malformed',
        'Failed to save data: malformed database schema (tasks) - near "x": syntax error',
    ])('says so when a save fails with: %s', (message) => {
        failWith(message);
        const { getByRole, queryByRole } = renderBanner(false);
        expect(getByRole('alert')).toHaveTextContent(/database file on this computer is damaged/i);
        expect(queryByRole('button', { name: 'Try again' })).toBeNull();
    });

    it.each([
        'Failed to save data: database is locked',
        'Failed to save data: unable to open database file',
        'Failed to save data: attempt to write a readonly database',
        'Failed to save data: database or disk is full',
        'Failed to save data: disk I/O error',
    ])('keeps the usual retry when a save fails with: %s', async (message) => {
        failWith(message);
        const { getByRole } = renderBanner(true);
        await waitFor(() => expect(mocks.invokeNative).toHaveBeenCalled());
        expect(getByRole('alert')).toHaveTextContent('Your latest changes could not be saved');
        expect(getByRole('button', { name: 'Try again' })).toBeEnabled();
    });
});
