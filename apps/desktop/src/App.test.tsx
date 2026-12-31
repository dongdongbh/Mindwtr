import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { configureDateFormatting, getDateFormattingConfig, useTaskStore } from '@mindwtr/core';
import App from './App';
import { resetAppLockStoreForTests } from './lib/app-lock';
import { registerTaskEditExitRequest } from './components/Task/task-edit-session';
import { LanguageProvider } from './contexts/language-context';
import { dispatchDesktopOnboardingEvent } from './lib/desktop-onboarding-events';
import { SyncService, __syncServiceTestUtils } from './lib/sync-service';
import { loadWindowsRegionalDate } from './lib/system-locale';
import * as tauriInvoke from './lib/tauri-invoke';
import { useUiStore } from './store/ui-store';
import * as runtime from './lib/runtime';
import * as tauriEvent from '@tauri-apps/api/event';

vi.mock('@tauri-apps/api/event', { spy: true });

const renderWithProviders = (ui: React.ReactElement) => {
    return render(
        <LanguageProvider>
            {ui}
        </LanguageProvider>
    );
};


Object.defineProperty(window, 'electronAPI', {
    value: {
        saveData: vi.fn(),
        getData: vi.fn().mockResolvedValue({ tasks: [], projects: [], sections: [], areas: [], settings: {} }),
    },
    writable: true,
});

describe('App', () => {
    beforeEach(() => {
        window.localStorage.clear();
        window.history.replaceState(null, '', '/');
        useTaskStore.setState((state) => ({
            ...state,
            tasks: [],
            projects: [],
            sections: [],
            areas: [],
            _allTasks: [],
            _allProjects: [],
            _allSections: [],
            _allAreas: [],
            _tasksById: new Map(),
            _projectsById: new Map(),
            _sectionsById: new Map(),
            _areasById: new Map(),
            settings: {},
            isLoading: false,
            error: null,
        }));
        useUiStore.setState((state) => ({
            ...state,
            projectView: { selectedProjectId: null },
            hiddenSidebarViews: [],
            toasts: [],
        }));
    });

    it('renders Focus by default', () => {
        const { getByRole } = renderWithProviders(<App />);
        expect(getByRole('heading', { name: 'Focus' })).toBeInTheDocument();
    });

    it('opens Inbox on the first render when Focus is hidden', () => {
        useUiStore.setState({ hiddenSidebarViews: ['agenda'] });
        const { queryByRole } = renderWithProviders(<App />);
        expect(queryByRole('heading', { name: 'Focus' })).toBeNull();
        expect(window.location.search).toBe('?view=inbox');
    });

    it('renders Sidebar navigation', () => {
        const { getByRole } = renderWithProviders(<App />);
        expect(getByRole('button', { name: 'Projects' })).toBeInTheDocument();
    });

    it('opens Settings when the native application menu requests it', async () => {
        const runtimeSpy = vi.spyOn(runtime, 'isTauriRuntime').mockReturnValue(true);
        let openSettings: (() => void) | undefined;
        const eventSpy = vi.spyOn(tauriEvent, 'listen').mockImplementation(async (name, handler) => {
            if (name === 'open-settings') {
                openSettings = () => handler({ event: name, id: 1, payload: undefined as never });
            }
            return () => {};
        });
        tauriInvoke.setNativeInvokeTransport(async (command) => {
            if (command === 'list_system_fonts') return [] as never;
            throw new Error(`Unexpected native command: ${command}`);
        });
        const { getByRole, unmount } = renderWithProviders(<App />);
        try {
            await waitFor(() => expect(openSettings).toBeDefined());
            act(() => openSettings?.());
            await waitFor(() => expect(getByRole('button', { name: 'Settings' })).toHaveAttribute('aria-current', 'page'));
        } finally {
            unmount();
            tauriInvoke.setNativeInvokeTransport(null);
            eventSpy.mockRestore();
            runtimeSpy.mockRestore();
        }
    });

    it('asks an open task editor to save or discard before the window close quits the app', async () => {
        const runtimeSpy = vi.spyOn(runtime, 'isTauriRuntime').mockReturnValue(true);
        let requestClose: (() => unknown) | undefined;
        const eventSpy = vi.spyOn(tauriEvent, 'listen').mockImplementation(async (name, handler) => {
            if (name === 'close-requested') {
                requestClose = () => handler({ event: name, id: 1, payload: undefined as never });
            }
            return () => {};
        });
        const commands: string[] = [];
        tauriInvoke.setNativeInvokeTransport(async (command) => {
            commands.push(command);
            if (command === 'list_system_fonts') return [] as never;
            return undefined as never;
        });
        useTaskStore.setState({ settings: { window: { closeBehavior: 'quit' } } });
        let pendingExit: (() => void) | null = null;
        const release = registerTaskEditExitRequest((action) => {
            pendingExit = action;
        });
        const { unmount } = renderWithProviders(<App />);
        try {
            await waitFor(() => expect(requestClose).toBeDefined());
            act(() => {
                void requestClose?.();
            });
            await waitFor(() => expect(pendingExit).not.toBeNull());
            expect(commands).not.toContain('quit_app');

            act(() => pendingExit?.());
            await waitFor(() => expect(commands).toContain('quit_app'));
        } finally {
            release();
            unmount();
            tauriInvoke.setNativeInvokeTransport(null);
            eventSpy.mockRestore();
            runtimeSpy.mockRestore();
        }
    });

    it.each([false, true])('answers a tray or menu Quit and keeps unsaved edits, app locked: %s', async (locked) => {
        const runtimeSpy = vi.spyOn(runtime, 'isTauriRuntime').mockReturnValue(true);
        let requestQuit: ((id: number) => unknown) | undefined;
        const eventSpy = vi.spyOn(tauriEvent, 'listen').mockImplementation(async (name, handler) => {
            if (name === 'quit-requested') {
                requestQuit = (id) => handler({ event: name, id: 1, payload: id as never });
            }
            return () => {};
        });
        const commands: Array<[string, unknown]> = [];
        const names = () => commands.map(([command]) => command);
        tauriInvoke.setNativeInvokeTransport(async (command, args) => {
            commands.push([command, args]);
            if (command === 'list_system_fonts') return [] as never;
            return undefined as never;
        });
        resetAppLockStoreForTests({ enabled: locked, locked });
        let pendingExit: (() => void) | null = null;
        const release = registerTaskEditExitRequest((action) => {
            pendingExit = action;
        });
        const { unmount } = renderWithProviders(<App />);
        try {
            await waitFor(() => expect(requestQuit).toBeDefined());
            act(() => {
                void requestQuit?.(7);
            });
            await waitFor(() => expect(names()).toContain('show_main_window'));
            expect(commands).toContainEqual(['acknowledge_quit_request', { id: 7 }]);
            expect(names()).not.toContain('quit_app');

            act(() => pendingExit?.());
            await waitFor(() => expect(names()).toContain('quit_app'));
        } finally {
            release();
            unmount();
            resetAppLockStoreForTests();
            tauriInvoke.setNativeInvokeTransport(null);
            eventSpy.mockRestore();
            runtimeSpy.mockRestore();
        }
    });

    it('prefers the view in the URL over the restored last view (#931)', async () => {
        window.localStorage.setItem('mindwtr-last-view', JSON.stringify({ view: 'projects', at: Date.now() }));
        window.history.replaceState(null, '', '?view=settings');

        const { getByRole } = renderWithProviders(<App />);


        await waitFor(() => {
            expect(getByRole('heading', { name: 'General' })).toBeInTheDocument();
        }, { timeout: 5000 });
    });

    it('opens Settings from the URL even though it is excluded from the restore snapshot (#931)', async () => {
        window.history.replaceState(null, '', '?view=settings');

        const { getByRole } = renderWithProviders(<App />);

        await waitFor(() => {
            expect(getByRole('heading', { name: 'General' })).toBeInTheDocument();
        }, { timeout: 5000 });
    });

    it('falls back past an unknown URL view instead of rendering blank (#931)', () => {
        window.history.replaceState(null, '', '?view=not-a-real-view');

        const { getByRole } = renderWithProviders(<App />);

        expect(getByRole('heading', { name: 'Focus' })).toBeInTheDocument();
    });

    it('falls back to the default view for ?view=timeline while Timeline is off (#1111)', async () => {
        window.history.replaceState(null, '', '?view=timeline');

        const { container, getByRole } = renderWithProviders(<App />);


        await waitFor(() => {
            expect(getByRole('heading', { name: 'Focus' })).toBeInTheDocument();
            expect(window.location.search).toBe('?view=agenda');
            expect(container.querySelector('[data-sidebar-item][data-view="agenda"]')).toHaveClass('bg-primary/5');
            expect(getByRole('main')).not.toHaveClass('max-w-screen-2xl');
        });
    });

    it('opens ?view=timeline once the Timeline feature is switched on (#1111)', async () => {
        useTaskStore.setState((state) => ({ ...state, settings: { features: { timeline: true } } }));
        window.history.replaceState(null, '', '?view=timeline');

        const { getByRole } = renderWithProviders(<App />);

        await waitFor(() => {
            expect(getByRole('heading', { name: 'Timeline' })).toBeInTheDocument();
        }, { timeout: 5000 });
    });

    it('writes the resolved initial view back into the URL on a fresh load with no ?view= param (#931 follow-up)', async () => {
        window.history.replaceState(null, '', '/');
        expect(window.location.search).toBe('');

        renderWithProviders(<App />);


        await waitFor(() => {
            expect(window.location.search).toBe('?view=agenda');
        });
    });

    it('opens the manual onboarding flow and seeds data from Start using Mindwtr', async () => {
        const { getByRole, queryByRole } = renderWithProviders(<App />);

        act(() => {
            dispatchDesktopOnboardingEvent();
        });

        expect(getByRole('dialog', { name: /welcome to mindwtr/i })).toBeInTheDocument();
        fireEvent.click(getByRole('button', { name: /^start using mindwtr/i }));

        await waitFor(() => {
            expect(queryByRole('dialog', { name: /welcome to mindwtr/i })).not.toBeInTheDocument();
        });
        expect(useTaskStore.getState().projects.some((project) => project.title === 'Getting Started')).toBe(true);
        expect(useTaskStore.getState().tasks).toHaveLength(9);
        expect(useUiStore.getState().projectView.selectedProjectId).toBe(
            useTaskStore.getState().projects.find((project) => project.title === 'Getting Started')?.id
        );
    });

    describe('at the start of the desktop app', () => {
        const { fetchData } = useTaskStore.getState();
        const startWith = (load: () => Promise<void>, databaseDamaged: boolean, syncBackend = 'off') => {
            vi.stubEnv('MODE', 'production');
            vi.stubEnv('VITEST', '');
            vi.stubEnv('NODE_ENV', 'production');
            vi.spyOn(runtime, 'isTauriRuntime').mockReturnValue(true);
            const invoke = vi.spyOn(tauriInvoke, 'invokeNative').mockImplementation(async (command: string) => {
                if (command === 'get_sync_backend') return syncBackend as never;
                if (command === 'acquire_file_sync_lease') return 'lease-token' as never;
                if (command === 'get_data') return { tasks: [], projects: [], sections: [], areas: [], settings: {} } as never;
                return (command === 'is_database_damaged' ? databaseDamaged : undefined) as never;
            });
            __syncServiceTestUtils.setDependenciesForTests({ invoke: tauriInvoke.invokeNative, isTauriRuntime: () => true });
            useTaskStore.setState({ fetchData: load });
            return { ...renderWithProviders(<App />), invoke };
        };

        afterEach(async () => {
            __syncServiceTestUtils.resetDependenciesForTests();
            await SyncService.resetForTests();
            vi.unstubAllEnvs();
            vi.restoreAllMocks();
            useTaskStore.setState({ fetchData });
        });

        it('welcomes a new user', async () => {
            const { findByRole } = startWith(async () => undefined, false);
            expect(await findByRole('dialog', { name: /welcome to mindwtr/i })).toBeInTheDocument();
        });

        it('shows the damaged database message without the Welcome window over it', async () => {
            const { findByText, queryByRole } = startWith(async () => undefined, true);
            expect(await findByText(/could not read your tasks/i)).toBeInTheDocument();
            await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
            expect(queryByRole('dialog', { name: /welcome to mindwtr/i })).toBeNull();
        });

        it('says in the language of the app that Keep local did not change the sync file', async () => {
            window.localStorage.setItem('mindwtr-language', 'de');
            vi.spyOn(SyncService, 'performSync').mockResolvedValue({ success: true });
            const { findByRole, findByText, invoke } = startWith(async () => undefined, true, 'file');
            await findByText(/konnte deine Aufgaben nicht lesen/, {}, { timeout: 10_000 });
            act(() => {
                (SyncService as any).setPendingExternalSyncChange({
                    path: '/tmp/data.json', localHash: 'local', incomingHash: 'incoming',
                    onlyHere: { tasks: 0, projects: 0 }, onlyInFile: { tasks: 0, projects: 0 },
                });
            });

            fireEvent.click(await findByRole('button', { name: 'Daten dieses Computers behalten' }));

            expect(await findByText(/Die Sync-Datei wurde nicht geändert/)).toBeInTheDocument();
            expect(invoke).not.toHaveBeenCalledWith('write_sync_file', expect.anything());
            expect(await findByRole('button', { name: 'Daten dieses Computers behalten' })).toBeEnabled();
        }, 20_000);

        it('reports a missing sync folder once, not at each automatic sync, and again after it came back', async () => {
            const missing = 'The sync folder cannot be found. Connect its drive, make the folder again, or choose another one in Settings > Sync.';
            const sync = vi.spyOn(SyncService, 'performSync').mockResolvedValue({ success: false, error: missing });
            vi.spyOn(SyncService, 'getPersistedSyncConfigurationSnapshot').mockResolvedValue({
                backend: 'file', syncPath: '/gone', webdav: { url: '' }, cloud: { url: '' }, cloudProvider: 'selfhosted',
            } as never);
            vi.spyOn(SyncService, 'getSyncEncryptionStatus').mockResolvedValue({ state: 'off' } as never);
            const showToast = vi.spyOn(useUiStore.getState(), 'showToast');
            const alerts = () => showToast.mock.calls.filter(([message]) => /sync folder cannot be found/i.test(message)).length;
            const realNow = Date.now.bind(Date);
            let later = 0;
            vi.spyOn(Date, 'now').mockImplementation(() => realNow() + later);
            const { findByRole } = startWith(async () => undefined, false, 'file');
            await findByRole('main', {}, { timeout: 10_000 });
            const syncLater = async () => {
                const calls = sync.mock.calls.length;
                later += 60 * 60 * 1000;
                act(() => { window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus')); });
                await waitFor(() => expect(sync.mock.calls.length).toBeGreaterThan(calls), { timeout: 5_000 });
                await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
            };

            await syncLater();
            expect(alerts()).toBe(1);
            useUiStore.setState({ toasts: [] });
            await syncLater();
            await syncLater();
            expect(alerts()).toBe(1);

            sync.mockResolvedValue({ success: true });
            await syncLater();
            sync.mockResolvedValue({ success: false, error: missing });
            await syncLater();
            expect(alerts()).toBe(2);
        }, 30_000);

        it('says what each answer to a changed sync file does, with the number of items it removes', async () => {
            const { findByRole, findByText, getByRole } = startWith(async () => undefined, true, 'file');
            await findByText(/could not read your tasks/i);
            const ask = (onlyHere: number, onlyInFile: number) => act(() => {
                (SyncService as any).setPendingExternalSyncChange({
                    incomingHash: `${onlyHere}-${onlyInFile}`,
                    onlyHere: { tasks: onlyHere, projects: 0 },
                    onlyInFile: { tasks: onlyInFile, projects: 1 },
                });
            });
            const useExternal = 'This computer gets the data from the sync file. You lose the changes you made here since the last sync.';
            const keepLocal = 'The sync file gets the data from this computer. It loses the changes from your other devices until those devices sync again.';

            ask(0, 2);
            expect(await findByRole('button', { name: "Keep this computer's data" })).toHaveAccessibleDescription(
                `${keepLocal} 2 task(s) and 1 project(s) that are only in the file are removed from it. They come back only if another device still has them.`,
            );
            expect(getByRole('button', { name: 'Use the sync file' })).toHaveAccessibleDescription(useExternal);
            expect(getByRole('button', { name: 'Merge' })).toHaveAccessibleDescription(
                'Both sides are combined. If an item changed on both sides, the newer change is kept.',
            );
            expect(getByRole('button', { name: 'Review later' })).toHaveAccessibleDescription(
                'Nothing changes now. The next sync combines both sides.',
            );
            expect(getByRole('button', { name: 'Merge' })).toHaveClass('bg-primary');
            expect(getByRole('button', { name: "Keep this computer's data" })).not.toHaveClass('bg-primary');

            ask(3, 2);
            expect(getByRole('button', { name: 'Use the sync file' })).toHaveAccessibleDescription(
                `${useExternal} 3 task(s) and 0 project(s) that are only on this computer are deleted.`,
            );
        }, 20_000);

        it('does not welcome the user when the tasks could not be loaded', async () => {
            const { invoke, queryByRole } = startWith(async () => {
                useTaskStore.setState({ error: 'Failed to load data: database is locked' });
            }, false);
            await waitFor(() => expect(invoke).toHaveBeenCalledWith('is_database_damaged'));
            await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
            expect(queryByRole('dialog', { name: /welcome to mindwtr/i })).toBeNull();
        });
    });

    it('does not mark onboarding dismissed when routing to sync setup', async () => {
        const { getByRole, queryByRole } = renderWithProviders(<App />);

        act(() => {
            dispatchDesktopOnboardingEvent();
        });

        fireEvent.click(getByRole('button', { name: /set up sync/i }));

        await waitFor(() => {
            expect(queryByRole('dialog', { name: /welcome to mindwtr/i })).not.toBeInTheDocument();
        });
        expect(window.localStorage.getItem('mindwtr:desktop:first-run-onboarding:v1')).not.toBe('dismissed');
    });

    it('applies system regional date formatting to rendered tasks on mount and when dateFormat changes', async () => {
        const previousFormatting = getDateFormattingConfig();
        const previousShowDetails = useUiStore.getState().listOptions.showDetails;
        const invokeSpy = vi.spyOn(tauriInvoke, 'invokeNative').mockResolvedValueOnce(['en-US', 'dd-MM-yyyy']);
        await loadWindowsRegionalDate();
        configureDateFormatting({ language: 'en', dateFormat: 'mdy', systemLocale: 'en-US' });
        window.history.replaceState(null, '', '?view=agenda');
        const task = {
            id: 'regional-date-task',
            title: 'Regional format task',
            status: 'next' as const,
            isFocusedToday: true,
            tags: [],
            contexts: [],
            dueDate: '2027-11-23',
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
        };
        useTaskStore.setState((state) => ({
            ...state,
            tasks: [task],
            _allTasks: [task],
            _tasksById: new Map([[task.id, task]]),
            settings: { dateFormat: 'system' },
        }));
        useUiStore.setState((state) => ({
            ...state,
            listOptions: { ...state.listOptions, showDetails: true },
        }));

        try {
            const { getByText } = renderWithProviders(<App />);
            await waitFor(() => {
                expect(getByText('23-11-2027')).toBeInTheDocument();
            });

            act(() => {
                useTaskStore.setState((state) => ({
                    ...state,
                    settings: { ...state.settings, dateFormat: 'mdy' },
                }));
            });
            await waitFor(() => {
                expect(getByText('11/23/2027')).toBeInTheDocument();
            });

            act(() => {
                useTaskStore.setState((state) => ({
                    ...state,
                    settings: { ...state.settings, dateFormat: 'system' },
                }));
            });
            await waitFor(() => {
                expect(getByText('23-11-2027')).toBeInTheDocument();
            });
        } finally {
            invokeSpy.mockResolvedValueOnce(null);
            await loadWindowsRegionalDate();
            invokeSpy.mockRestore();
            useUiStore.setState((state) => ({
                ...state,
                listOptions: { ...state.listOptions, showDetails: previousShowDetails },
            }));
            configureDateFormatting(previousFormatting);
        }
    });
});
