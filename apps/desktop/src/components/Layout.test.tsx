import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { configureDateFormatting, getDateFormattingConfig, useTaskStore, type MergeStats } from '@mindwtr/core';

import { LanguageProvider } from '../contexts/language-context';
import { KeybindingProvider } from '../contexts/keybinding-context';
import { useUiStore } from '../store/ui-store';
import { useObsidianStore } from '../store/obsidian-store';
import { SyncService } from '../lib/sync-service';
import { CALENDAR_TASK_DRAG_MIME } from '../lib/calendar-task-drag';
import { Layout } from './Layout';
import { openProjectNextActionPrompt } from './Task/ProjectNextActionPromptHost';

const initialTaskState = useTaskStore.getState();
const initialUiState = useUiStore.getState();
const initialObsidianState = useObsidianStore.getState();
const onNavigate = vi.fn();
const syncStatusListeners = new Set<Parameters<typeof SyncService.subscribeSyncStatus>[0]>();
const emitSyncStatus = (update: Partial<ReturnType<typeof SyncService.getSyncStatus>>) => act(() => {
    const status = { ...SyncService.getSyncStatus(), ...update };
    vi.mocked(SyncService.getSyncStatus).mockReturnValue(status);
    for (const listener of syncStatusListeners) listener(status);
});

const dispatchDrag = (type: string, withTaskData: boolean) => act(() => {
    const event = new Event(type, { bubbles: true });
    Object.defineProperty(event, 'dataTransfer', {
        value: { types: withTaskData ? [CALENDAR_TASK_DRAG_MIME] : ['text/plain'], getData: () => '' },
    });
    document.dispatchEvent(event);
});


const dispatchDragStartFromRow = (withTaskData: boolean) => act(() => {
    const source = document.createElement('div');
    document.body.appendChild(source);
    const types: string[] = [];
    source.addEventListener('dragstart', () => {
        if (withTaskData) types.push(CALENDAR_TASK_DRAG_MIME);
    });
    const event = new Event('dragstart', { bubbles: true });
    Object.defineProperty(event, 'dataTransfer', { value: { types, getData: () => '' } });
    source.dispatchEvent(event);
    source.remove();
});

const createMergeStats = (conflictIds: string[] = []): MergeStats => {
    const emptyStats = {
        localTotal: 0,
        incomingTotal: 0,
        mergedTotal: 0,
        localOnly: 0,
        incomingOnly: 0,
        conflicts: 0,
        resolvedUsingLocal: 0,
        resolvedUsingIncoming: 0,
        deletionsWon: 0,
        conflictIds: [],
        maxClockSkewMs: 0,
        invalidTimestamps: 0,
        timestampAdjustments: 0,
        timestampAdjustmentIds: [],
        futureTimestampClamps: 0,
        futureTimestampClampIds: [],
        conflictReasonCounts: {},
        conflictSamples: [],
    };
    return {
        tasks: {
            ...emptyStats,
            conflicts: conflictIds.length,
            conflictIds,
            conflictSamples: conflictIds.map((id) => ({
                id,
                winner: 'local',
                reasons: ['content'],
                hasRevision: true,
                timeDiffMs: 0,
                localUpdatedAt: '2026-04-22T12:00:00.000Z',
                incomingUpdatedAt: '2026-04-22T12:00:00.000Z',
                localRev: 1,
                incomingRev: 1,
                localComparableHash: `local-${id}`,
                incomingComparableHash: `incoming-${id}`,
                diffKeys: ['title'],
            })),
        },
        projects: { ...emptyStats },
        sections: { ...emptyStats },
        areas: { ...emptyStats },
    };
};

const renderLayout = (
    currentView = 'inbox',
    onViewChange = vi.fn(),
    contentView?: string,
) => render(
    <LanguageProvider>
        <KeybindingProvider currentView={currentView} onNavigate={onNavigate}>
            <Layout currentView={currentView} contentView={contentView} onViewChange={onViewChange}>
                <div>Main content</div>
            </Layout>
        </KeybindingProvider>
    </LanguageProvider>
);

const resetStores = () => {
    act(() => {
        useTaskStore.setState(initialTaskState, true);
        useUiStore.setState(initialUiState, true);
        useObsidianStore.setState(initialObsidianState, true);
    });
};

describe('Layout shared view actions', () => {
    it('uses More for secondary navigation without the obsolete CSV action', () => {
        renderLayout('next');

        expect(screen.getByRole('button', { name: 'More' })).toHaveAttribute('aria-expanded', 'false');
        expect(screen.queryByRole('button', { name: 'Export CSV' })).not.toBeInTheDocument();
    });

    it('groups the daily loop, GTD lists and organizing views (#1302)', () => {
        const { container } = renderLayout('inbox');
        const viewsIn = (key: string) => Array.from(
            container.querySelectorAll(`#sidebar-section-${key} [data-sidebar-item]`),
            (item) => item.getAttribute('data-view'),
        );

        expect(viewsIn('focus')).toEqual(['agenda', 'inbox', 'review']);
        expect(viewsIn('lists')).toEqual(['projects', 'waiting', 'someday']);
        expect(viewsIn('organize')).toEqual(['calendar', 'contexts', 'reference']);
        expect(viewsIn('secondary')).toEqual(['board', 'history', 'trash']);
    });

    it('hosts the project next-action prompt outside every task row', async () => {
        const now = new Date().toISOString();
        act(() => {
            useTaskStore.setState({
                _allProjects: [{ id: 'p1', title: 'Trip', status: 'active', color: '#2563eb', order: 0, tagIds: [], createdAt: now, updatedAt: now }],
                _allTasks: [{ id: 't1', title: 'Book flights', status: 'done', tags: [], contexts: [], projectId: 'p1', createdAt: now, updatedAt: now }],
                lastDataChangeAt: 1,
            });
        });
        renderLayout('next');
        act(() => openProjectNextActionPrompt('t1'));
        expect(await screen.findByRole('dialog', { name: "What's the next action?" })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Complete project' })).toBeInTheDocument();
    });
});

beforeEach(() => {
    window.localStorage.clear();
    resetStores();


    vi.spyOn(SyncService, 'refreshSyncBackendStatus').mockResolvedValue();
    syncStatusListeners.clear();
    vi.spyOn(SyncService, 'subscribeSyncStatus').mockImplementation((listener) => {
        syncStatusListeners.add(listener);
        return () => { syncStatusListeners.delete(listener); };
    });
    vi.spyOn(SyncService, 'getSyncStatus').mockReturnValue({
        inFlight: false,
        queued: false,
        step: null,
        lastResult: null,
        lastResultAt: null,
        backend: 'file',
    });
    act(() => {
        useTaskStore.setState((state) => ({
            ...state,
            _allTasks: [],
            _allProjects: [],
            _allAreas: [],
            settings: {
                ...state.settings,
                sidebarCollapsed: false,
                filters: {
                    ...(state.settings?.filters ?? {}),
                    areaId: 'all',
                },
            },
            error: null,
        }));
        useUiStore.setState((state) => ({
            ...state,
            isFocusMode: false,
        }));
        useObsidianStore.setState((state) => ({
            ...state,
            config: {
                ...state.config,
                enabled: false,
            },
            isInitialized: true,
        }));
    });
});

afterEach(() => {
    cleanup();
    resetStores();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('Layout content width', () => {
    it.each(['projects', 'contexts'])('keeps global navigation independent of the %s pane', (view) => {
        vi.stubGlobal('ResizeObserver', undefined);
        const { container, getByRole, queryByRole } = renderLayout(view);
        expect(container.querySelector('[data-view-sidebar-slot]')).toBeNull();
        expect(queryByRole('separator')).not.toBeInTheDocument();
        expect(container.querySelector('aside')).toHaveClass('w-64', 'shrink-0');
        expect(container.querySelectorAll('[data-sidebar-section-toggle]')).toHaveLength(4);
        expect(getByRole('button', { name: 'More' })).toBeInTheDocument();
        expect(getByRole('button', { name: 'Add Task (Inbox)' })).toBeInTheDocument();
    });

    it('sizes rendered content independently from the requested sidebar view', () => {
        const { container, getByRole } = renderLayout('settings', vi.fn(), 'calendar');
        const content = container.querySelector('[data-main-content] > div');

        expect(getByRole('button', { name: 'Settings' })).toHaveAttribute('aria-current', 'page');
        expect(content).toHaveClass('w-full', 'max-w-screen-2xl');
        expect(content).not.toHaveClass('max-w-none');
    });

    it.each([
        ['savedSearch:one', 'max-w-6xl'],
        ['next', 'max-w-6xl'],
        ['calendar', 'max-w-screen-2xl'],
        ['settings', 'max-w-none'],
    ])('uses the %s rendered-view width class', (contentView, expectedClass) => {
        const { container } = renderLayout('inbox', vi.fn(), contentView);
        const content = container.querySelector('[data-main-content] > div');

        expect(content).toHaveClass(expectedClass);
    });

    it('keeps focus mode narrower than the rendered view geometry', () => {
        act(() => {
            useUiStore.setState((state) => ({ ...state, isFocusMode: true }));
        });

        const { container } = renderLayout('settings', vi.fn(), 'calendar');
        const content = container.querySelector('[data-main-content] > div');

        expect(content).toHaveClass('max-w-[848px]');
        expect(content).not.toHaveClass('max-w-screen-2xl', 'max-w-none');
    });


    it('gives the calendar a wider cap than list views without going edge-to-edge', () => {
        const { container } = renderLayout('calendar');
        const content = container.querySelector('[data-main-content] > div');

        expect(content).toHaveClass('w-full', 'max-w-screen-2xl');
        expect(content).not.toHaveClass('max-w-none');
        expect(content).not.toHaveClass('max-w-6xl');
    });

    it('leaves list views on the narrower cap', () => {
        const { container } = renderLayout('next');
        const content = container.querySelector('[data-main-content] > div');

        expect(content).toHaveClass('max-w-6xl');
        expect(content).not.toHaveClass('max-w-screen-2xl');
    });


    it('keeps bottom padding off the shared content wrapper', () => {
        const { container } = renderLayout('next');
        const content = container.querySelector('[data-main-content] > div');
        const classNames = (content?.className ?? '').split(/\s+/).filter(Boolean);

        expect(classNames.filter((name) => /^(lg:|2xl:)?p-\d/.test(name))).toEqual([]);
        expect(classNames.filter((name) => /^(lg:|2xl:)?p[by]-/.test(name))).toEqual([]);
        expect(content).toHaveClass('px-4', 'pt-4', 'lg:px-6', 'lg:pt-6');
    });
});

describe('Layout secondary history navigation', () => {
    it('collapses secondary navigation by default on a fresh sidebar', () => {
        const { container, getByRole } = renderLayout();

        expect(getByRole('button', { name: 'More' })).toHaveAttribute('aria-expanded', 'false');
        expect(container.querySelector('#sidebar-section-secondary')).toHaveClass('hidden');
        fireEvent.click(getByRole('button', { name: 'More' }));
        expect(getByRole('button', { name: 'History' })).toBeInTheDocument();
    });

    it('expands secondary navigation when the active view lives there', async () => {
        const { container, getByRole } = renderLayout('trash');

        await waitFor(() => {
            expect(getByRole('button', { name: 'More' })).toHaveAttribute('aria-expanded', 'true');
            expect(container.querySelector('#sidebar-section-secondary')).not.toHaveClass('hidden');
        });
        expect(getByRole('button', { name: 'Trash' })).toHaveAttribute('aria-current', 'page');
    });

    it('respects a stored collapsed archive preference', () => {
        window.localStorage.setItem('mindwtr:sidebar:collapsedSections', JSON.stringify(['archive']));

        const { container, getByRole } = renderLayout();

        expect(getByRole('button', { name: 'More' })).toHaveAttribute('aria-expanded', 'false');
        expect(container.querySelector('#sidebar-section-secondary')).toHaveClass('hidden');
    });

    it('uses the full More header row as the expansion target', () => {
        const { container, getByRole } = renderLayout();
        const archiveHeader = getByRole('button', { name: 'More' });

        expect(archiveHeader).toHaveAttribute('aria-controls', 'sidebar-section-secondary');
        fireEvent.click(archiveHeader);

        expect(archiveHeader).toHaveAttribute('aria-expanded', 'true');
        expect(container.querySelector('#sidebar-section-secondary')).not.toHaveClass('hidden');
    });
});

describe('Layout Obsidian nav visibility', () => {
    it('opens global inbox capture from the visible Add Task button', () => {
        const quickAddListener = vi.fn();
        window.addEventListener('mindwtr:quick-add', quickAddListener);
        const { getByRole } = renderLayout();
        const addTaskButton = getByRole('button', { name: 'Add Task (Inbox)' });

        expect(addTaskButton).toHaveAttribute('title', 'Add Task (Inbox)');
        expect(addTaskButton).toHaveClass('bg-primary/5');
        expect(addTaskButton).toHaveClass('text-primary');

        fireEvent.click(addTaskButton);

        expect(quickAddListener).toHaveBeenCalledTimes(1);
        expect(quickAddListener.mock.calls[0][0]).toMatchObject({
            detail: { initialProps: { status: 'inbox' } },
        });

        window.removeEventListener('mindwtr:quick-add', quickAddListener);
    });

    it('hides Obsidian when the integration is disabled', () => {
        const { queryByRole } = renderLayout();

        expect(queryByRole('button', { name: 'Obsidian' })).not.toBeInTheDocument();
    });

    it('shows Obsidian when the integration is enabled', () => {
        act(() => {
            useObsidianStore.setState((state) => ({
                ...state,
                config: {
                    ...state.config,
                    enabled: true,
                },
            }));
        });

        const { getByRole, queryByRole } = renderLayout();

        expect(queryByRole('button', { name: 'Obsidian' })).not.toBeInTheDocument();
        fireEvent.click(getByRole('button', { name: 'More' }));
        expect(getByRole('button', { name: 'Obsidian' })).toBeInTheDocument();
    });
});

describe('Layout sync conflict surface', () => {


    it('keeps the footer busy while a follow-up sync is queued but not yet in flight', () => {
        const statusSpy = vi.spyOn(SyncService, 'getSyncStatus').mockReturnValue({
            inFlight: false,
            queued: true,
            step: null,
            lastResult: null,
            lastResultAt: null,
        } as ReturnType<typeof SyncService.getSyncStatus>);
        const subscribeSpy = vi
            .spyOn(SyncService, 'subscribeSyncStatus')
            .mockImplementation(() => () => undefined);

        const { container, getByRole } = renderLayout();

        expect(getByRole('button', { name: /Sync now/i })).toBeDisabled();
        expect(container.querySelector('[data-sidebar-sync-dot]')).toHaveClass('animate-pulse');


        expect(container.querySelector('.animate-spin')?.parentElement).toHaveClass('overflow-hidden');

        statusSpy.mockRestore();
        subscribeSpy.mockRestore();
    });

    it('keeps Settings, sync status, and manual sync on one compact footer row', () => {
        const { container, getByRole } = renderLayout();

        const footer = container.querySelector('[data-sidebar-footer]');
        const settingsButton = getByRole('button', { name: 'Settings' });
        const syncStatusButton = container.querySelector('[data-sidebar-sync-status]');
        const syncButton = getByRole('button', { name: /Sync now/i });

        expect(footer).toHaveClass('py-1.5');
        expect(settingsButton).toHaveClass('h-nav-row');
        expect(syncStatusButton).toHaveClass('h-nav-row');
        expect(syncButton).toHaveClass('h-nav-row');
        expect(settingsButton.parentElement).toBe(syncStatusButton?.parentElement);
        expect(syncButton.parentElement).toBe(syncStatusButton?.parentElement);
    });

    it('keeps the layout of the Settings row while a sync runs', () => {
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                settings: { ...state.settings, lastSyncAt: '2026-04-22T12:05:00.000Z', lastSyncStatus: 'success' },
            }));
        });
        const { container, getByRole } = renderLayout();
        const readClasses = () => [
            getByRole('button', { name: 'Settings' }).className,
            container.querySelector('[data-sidebar-sync-status]')?.className,
        ];
        const idleClasses = readClasses();
        emitSyncStatus({ inFlight: true });
        expect(container.querySelector('[data-sidebar-sync-dot]')).toHaveAttribute('data-sidebar-sync-state', 'syncing');
        expect(readClasses()).toEqual(idleClasses);
    });

    it.each([
        ['12h', /^\d{1,2}:\d{2}\s?(AM|PM)$/],
        ['24h', /^\d{2}:\d{2}$/],
    ])('shows the last sync time in the %s time format setting', (timeFormat, pattern) => {
        const previousFormatting = getDateFormattingConfig();
        configureDateFormatting({ language: 'en', systemLocale: 'en-US', timeFormat });
        try {
            act(() => {
                useTaskStore.setState((state) => ({
                    ...state,
                    settings: { ...state.settings, lastSyncAt: '2026-04-22T15:05:00.000Z', lastSyncStatus: 'success' },
                }));
            });
            const { container } = renderLayout();
            const timeLabel = container.querySelector('[data-sidebar-sync-status] > span.tabular-nums');
            expect(timeLabel?.textContent).toMatch(pattern);
        } finally {
            configureDateFormatting(previousFormatting);
        }
    });

    it('uses a colored dot for sync freshness without squeezing status text into the footer', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-04-22T12:10:00.000Z'));
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                settings: {
                    ...state.settings,
                    lastSyncAt: '2026-04-22T12:05:00.000Z',
                    lastSyncStatus: 'success',
                },
            }));
        });

        const { container, getByRole, getByText } = renderLayout();
        const syncStatusButton = getByRole('button', { name: /^Synced\..*Last sync/i });
        const syncStatusDot = container.querySelector('[data-sidebar-sync-dot]');

        expect(syncStatusButton).toBeInTheDocument();
        expect(syncStatusDot).toHaveClass('bg-success');
        expect(getByText('Synced')).toHaveClass('sr-only');
    });

    it('includes the sync status label and timestamp in collapsed Settings and Sync now tooltips', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-04-22T12:10:00.000Z'));
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                settings: {
                    ...state.settings,
                    sidebarCollapsed: true,
                    lastSyncAt: '2026-04-22T12:05:00.000Z',
                    lastSyncStatus: 'success',
                },
            }));
        });

        const { container, getByRole } = renderLayout();
        const settingsButton = getByRole('button', { name: /Settings\. Synced\..*Last sync/i });
        const syncButton = getByRole('button', { name: /Sync now\. Synced\..*Last sync/i });
        const collapsedIndicator = container.querySelector('[data-sidebar-collapsed-sync-indicator]');

        expect(settingsButton.getAttribute('title')).toMatch(/^Settings\nSynced\. Last sync:/);
        expect(syncButton.getAttribute('title')).toMatch(/^Sync now\. Synced\. Last sync:/);
        expect(collapsedIndicator).toHaveAttribute('data-sidebar-sync-state', 'fresh');
        expect(collapsedIndicator).not.toHaveAttribute('title');
    });

    it('distinguishes non-fresh sync states with non-color shapes in both expanded and collapsed sidebars', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-04-22T12:10:00.000Z'));

        const neverRender = renderLayout();
        const neverIndicator = neverRender.container.querySelector('[data-sidebar-sync-dot]');
        expect(neverIndicator?.tagName.toLowerCase()).toBe('span');
        expect(neverIndicator).toHaveAttribute('data-sidebar-sync-state', 'never');
        expect(neverIndicator).toHaveClass('border-2', 'bg-card');
        neverRender.unmount();

        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                settings: {
                    ...state.settings,
                    lastSyncAt: '2026-04-22T11:20:00.000Z',
                    lastSyncStatus: 'success',
                },
            }));
        });
        const staleRender = renderLayout();
        const staleIndicator = staleRender.container.querySelector('[data-sidebar-sync-dot]');
        expect(staleIndicator?.tagName.toLowerCase()).toBe('svg');
        expect(staleIndicator).toHaveAttribute('data-sidebar-sync-state', 'stale');
        expect(staleIndicator).toHaveClass('text-warning');
        staleRender.unmount();

        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                settings: {
                    ...state.settings,
                    sidebarCollapsed: true,
                    lastSyncAt: '2026-04-22T09:00:00.000Z',
                    lastSyncStatus: 'error',
                    lastSyncError: 'Network timeout',
                },
            }));
        });
        const errorRender = renderLayout();
        const errorIndicator = errorRender.container.querySelector('[data-sidebar-collapsed-sync-indicator]');
        const settingsButton = errorRender.getByRole('button', { name: /Settings\. Sync failed: Network timeout/i });
        expect(errorIndicator?.tagName.toLowerCase()).toBe('svg');
        expect(errorIndicator).toHaveAttribute('data-sidebar-sync-state', 'error');
        expect(errorIndicator).toHaveClass('text-destructive');
        expect(settingsButton.getAttribute('title')).toMatch(/^Settings\nSync failed: Network timeout\nLast sync:/);
        expect(settingsButton.getAttribute('title')).not.toContain('Sync failed. Sync failed');
        errorRender.unmount();

        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                settings: { ...state.settings, lastSyncError: 'Cloud GET failed (403): Forbidden — Capture-only token' },
            }));
        });
        expect(renderLayout().getAllByRole('button', { name: /This access token can only add tasks/ })).not.toHaveLength(0);
    });

    it('runs manual sync from the sidebar sync button', async () => {
        const showToast = vi.fn();
        const performSyncSpy = vi.spyOn(SyncService, 'performSync').mockResolvedValue({
            success: true,
        } as Awaited<ReturnType<typeof SyncService.performSync>>);
        act(() => {
            useUiStore.setState((state) => ({
                ...state,
                showToast,
            }));
        });

        const { getByRole } = renderLayout();

        fireEvent.click(getByRole('button', { name: /Sync now/i }));

        await waitFor(() => expect(performSyncSpy).toHaveBeenCalledTimes(1));
        expect(performSyncSpy).toHaveBeenCalledWith({ manual: true });
        expect(showToast).toHaveBeenCalledWith('Sync completed', 'success');

        performSyncSpy.mockRestore();
    });

    it('shows attachment recovery guidance instead of reporting a completed manual sync', async () => {
        const showToast = vi.fn();
        const performSyncSpy = vi.spyOn(SyncService, 'performSync').mockResolvedValue({
            success: true,
            attachmentWriteDeferred: true,
        } as Awaited<ReturnType<typeof SyncService.performSync>>);
        act(() => {
            useUiStore.setState((state) => ({ ...state, showToast }));
        });

        const { getByRole } = renderLayout();
        fireEvent.click(getByRole('button', { name: /Sync now/i }));

        await waitFor(() => expect(performSyncSpy).toHaveBeenCalledWith({ manual: true }));
        expect(showToast).toHaveBeenCalledWith(
            'Some attachments could not sync. Restore the missing files or remove those attachments, then sync again.',
            'info',
            6000,
        );
        expect(showToast).not.toHaveBeenCalledWith('Sync completed', 'success');

        performSyncSpy.mockRestore();
    });

    it.each([
        {
            outcome: 'failed',
            result: { success: false, error: 'Document sync failed.' },
        },
        {
            outcome: 'deferred',
            result: {
                success: true,
                remoteWriteDeferred: true,
                error: 'Remote write failed. Retrying in the background.',
            },
        },
    ])('prioritizes a $outcome document sync result over deferred attachment feedback', async ({ result }) => {
        const showToast = vi.fn();
        const performSyncSpy = vi.spyOn(SyncService, 'performSync').mockResolvedValue({
            ...result,
            attachmentWriteDeferred: true,
        } as Awaited<ReturnType<typeof SyncService.performSync>>);
        act(() => {
            useUiStore.setState((state) => ({ ...state, showToast }));
        });

        const { getByRole } = renderLayout();
        fireEvent.click(getByRole('button', { name: /Sync now/i }));

        await waitFor(() => expect(performSyncSpy).toHaveBeenCalledWith({ manual: true }));
        expect(showToast).toHaveBeenCalledWith(result.error, 'error');
        expect(showToast).not.toHaveBeenCalledWith(
            'Some attachments could not sync. Restore the missing files or remove those attachments, then sync again.',
            'info',
            6000,
        );

        performSyncSpy.mockRestore();
    });

    it('shows the File Sync size guidance instead of reporting a completed manual sync', async () => {
        const showToast = vi.fn();
        const performSyncSpy = vi.spyOn(SyncService, 'performSync').mockResolvedValue({
            success: true,
            fileAttachmentUploadBlocked: 'too-large',
        } as Awaited<ReturnType<typeof SyncService.performSync>>);
        act(() => {
            useUiStore.setState((state) => ({ ...state, showToast }));
        });

        const { getByRole } = renderLayout();
        fireEvent.click(getByRole('button', { name: /Sync now/i }));

        await waitFor(() => expect(performSyncSpy).toHaveBeenCalledWith({ manual: true }));
        expect(showToast).toHaveBeenCalledWith(
            'This attachment is too large for File Sync (limit: 100 MB). It stays on this device. Use a smaller file or remove it, then sync again.',
            'info',
            6000,
        );
        expect(showToast).not.toHaveBeenCalledWith('Sync completed', 'success');

        performSyncSpy.mockRestore();
    });

    it.each([
        {
            outcome: 'failed',
            result: { success: false, error: 'Document sync failed.' },
        },
        {
            outcome: 'deferred',
            result: {
                success: true,
                remoteWriteDeferred: true,
                error: 'Remote write failed. Retrying in the background.',
            },
        },
    ])('prioritizes a $outcome document sync result over File attachment size guidance', async ({ result }) => {
        const showToast = vi.fn();
        const performSyncSpy = vi.spyOn(SyncService, 'performSync').mockResolvedValue({
            ...result,
            fileAttachmentUploadBlocked: 'too-large',
        } as Awaited<ReturnType<typeof SyncService.performSync>>);
        act(() => {
            useUiStore.setState((state) => ({ ...state, showToast }));
        });

        const { getByRole } = renderLayout();
        fireEvent.click(getByRole('button', { name: /Sync now/i }));

        await waitFor(() => expect(performSyncSpy).toHaveBeenCalledWith({ manual: true }));
        expect(showToast).toHaveBeenCalledWith(result.error, 'error');
        expect(showToast).not.toHaveBeenCalledWith(
            'This attachment is too large for File Sync (limit: 100 MB). It stays on this device. Use a smaller file or remove it, then sync again.',
            'info',
            6000,
        );

        performSyncSpy.mockRestore();
    });

    it.each([
        {
            deferred: 'busy' as const,
            message: 'Another device is syncing right now. Mindwtr will try again by itself.',
        },
        {
            deferred: 'cleanup' as const,
            message: 'Sync finished. A temporary lock stays at the sync location and expires by itself. You do not need to do anything.',
        },
    ])('explains a $deferred remote fence without reporting false success or failure', async ({ deferred, message }) => {
        const showToast = vi.fn();
        const performSyncSpy = vi.spyOn(SyncService, 'performSync').mockResolvedValue({
            success: true,
            remoteFenceDeferred: deferred,
        } as Awaited<ReturnType<typeof SyncService.performSync>>);
        act(() => {
            useUiStore.setState((state) => ({ ...state, showToast }));
        });

        const { getByRole } = renderLayout();
        fireEvent.click(getByRole('button', { name: /Sync now/i }));

        await waitFor(() => expect(performSyncSpy).toHaveBeenCalledWith({ manual: true }));
        expect(showToast).toHaveBeenCalledWith(message, 'info', 6000);
        expect(showToast).not.toHaveBeenCalledWith('Sync completed', 'success');

        performSyncSpy.mockRestore();
    });

    it.each([
        {
            deferred: 'busy' as const,
            message: 'Another Mindwtr operation is still using File Sync. Mindwtr will try again by itself.',
        },
        {
            deferred: 'cleanup' as const,
            message: 'Sync finished, but the sync folder is still locked. Restart Mindwtr before you sync again.',
        },
    ])('explains a $deferred File Sync lock without reporting false success or failure', async ({ deferred, message }) => {
        const showToast = vi.fn();
        const performSyncSpy = vi.spyOn(SyncService, 'performSync').mockResolvedValue({
            success: true,
            fileSyncLockDeferred: deferred,
        } as Awaited<ReturnType<typeof SyncService.performSync>>);
        act(() => {
            useUiStore.setState((state) => ({ ...state, showToast }));
        });

        const { getByRole } = renderLayout();
        fireEvent.click(getByRole('button', { name: /Sync now/i }));

        await waitFor(() => expect(performSyncSpy).toHaveBeenCalledWith({ manual: true }));
        expect(showToast).toHaveBeenCalledWith(message, 'info', 6000);
        expect(showToast).not.toHaveBeenCalledWith('Sync completed', 'success');

        performSyncSpy.mockRestore();
    });

    it('shows localized recovery guidance when safe File Sync locking is unavailable', async () => {
        const showToast = vi.fn();
        const performSyncSpy = vi.spyOn(SyncService, 'performSync').mockResolvedValue({
            success: false,
            fileSyncLockUnavailable: true,
        } as Awaited<ReturnType<typeof SyncService.performSync>>);
        act(() => {
            useUiStore.setState((state) => ({ ...state, showToast }));
        });

        const { getByRole } = renderLayout();
        fireEvent.click(getByRole('button', { name: /Sync now/i }));

        await waitFor(() => expect(showToast).toHaveBeenCalledWith(
            'Mindwtr cannot lock this sync folder safely. Select it again, restart or update Mindwtr, or use WebDAV.',
            'error',
            6000,
        ));
        performSyncSpy.mockRestore();
    });

    it('shows an error toast when the remote write was deferred despite success:true', async () => {
        const showToast = vi.fn();
        const performSyncSpy = vi.spyOn(SyncService, 'performSync').mockResolvedValue({
            success: true,
            remoteWriteDeferred: true,
            error: 'Remote write failed. Retrying in the background.',
        } as Awaited<ReturnType<typeof SyncService.performSync>>);
        act(() => {
            useUiStore.setState((state) => ({
                ...state,
                showToast,
            }));
        });

        const { getByRole } = renderLayout();

        fireEvent.click(getByRole('button', { name: /Sync now/i }));

        await waitFor(() => expect(performSyncSpy).toHaveBeenCalledTimes(1));
        expect(showToast).toHaveBeenCalledWith('Remote write failed. Retrying in the background.', 'error');

        performSyncSpy.mockRestore();
    });

    it('does not announce a persisted conflict on mount or backend hydration', () => {
        const showToast = vi.fn();
        vi.mocked(SyncService.getSyncStatus).mockReturnValue({
            ...SyncService.getSyncStatus(), backend: null,
        });
        act(() => {
            useUiStore.setState((state) => ({
                ...state,
                showToast,
            }));
            useTaskStore.setState((state) => ({
                ...state,
                settings: {
                    ...state.settings,
                    lastSyncAt: '2026-04-22T12:00:00.000Z',
                    lastSyncStatus: 'conflict',
                },
            }));
        });

        renderLayout();

        emitSyncStatus({ backend: 'webdav' });
        expect(showToast).not.toHaveBeenCalled();
    });

    it('shows a toast when a fresh sync completes with a conflict', () => {
        const showToast = vi.fn();
        act(() => { useUiStore.setState({ showToast }); });
        renderLayout();
        act(() => {
            useTaskStore.setState((state) => ({
                settings: { ...state.settings, lastSyncAt: '2026-04-22T12:00:00.000Z', lastSyncStatus: 'conflict' },
            }));
        });
        expect(showToast).not.toHaveBeenCalled();
        emitSyncStatus({ inFlight: true });
        expect(showToast).not.toHaveBeenCalled();
        emitSyncStatus({ inFlight: false, lastResult: 'success', lastResultAt: '2026-04-22T12:00:00.000Z' });

        expect(showToast).toHaveBeenCalledWith(
            'Sync conflict solved: the last change was kept. See Settings → Sync for details.',
            'info',
            6000,
        );
    });

    it('does not reannounce a completed conflict when Layout remounts', () => {
        const showToast = vi.fn();
        act(() => { useUiStore.setState({ showToast }); });
        const first = renderLayout();
        act(() => {
            useTaskStore.setState((state) => ({
                settings: { ...state.settings, lastSyncAt: '2026-04-22T12:00:00.000Z', lastSyncStatus: 'conflict' },
            }));
        });
        emitSyncStatus({ lastResult: 'success', lastResultAt: '2026-04-22T12:00:00.000Z' });
        expect(showToast).toHaveBeenCalledTimes(1);
        first.unmount();
        showToast.mockClear();
        renderLayout();
        expect(showToast).not.toHaveBeenCalled();
    });

    it('does not repeat the same conflict toast when only the sync timestamp changes', async () => {
        const showToast = vi.fn();
        act(() => { useUiStore.setState({ showToast }); });
        renderLayout();
        act(() => {
            useUiStore.setState((state) => ({
                ...state,
                showToast,
            }));
            useTaskStore.setState((state) => ({
                ...state,
                settings: {
                    ...state.settings,
                    lastSyncAt: '2026-04-22T12:00:00.000Z',
                    lastSyncStatus: 'conflict',
                    lastSyncStats: createMergeStats(['task-1']),
                },
            }));
        });

        emitSyncStatus({ lastResult: 'success', lastResultAt: '2026-04-22T12:00:00.000Z' });

        expect(showToast).toHaveBeenCalledTimes(1);

        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                settings: {
                    ...state.settings,
                    lastSyncAt: '2026-04-22T12:01:00.000Z',
                    lastSyncStatus: 'conflict',
                    lastSyncStats: createMergeStats(['task-1']),
                },
            }));
        });
        emitSyncStatus({ lastResult: 'success', lastResultAt: '2026-04-22T12:01:00.000Z' });

        await waitFor(() => expect(showToast).toHaveBeenCalledTimes(1));

        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                settings: {
                    ...state.settings,
                    lastSyncAt: '2026-04-22T12:02:00.000Z',
                    lastSyncStatus: 'conflict',
                    lastSyncStats: createMergeStats(['task-2']),
                },
            }));
        });
        emitSyncStatus({ lastResult: 'success', lastResultAt: '2026-04-22T12:02:00.000Z' });

        await waitFor(() => expect(showToast).toHaveBeenCalledTimes(2));
    });

    it('stays quiet about a stale persisted conflict when sync is turned off', () => {
        const showToast = vi.fn();
        vi.spyOn(SyncService, 'getSyncStatus').mockReturnValue({
            inFlight: false,
            queued: false,
            step: null,
            lastResult: null,
            lastResultAt: null,
            backend: 'off',
        });
        act(() => {
            useUiStore.setState((state) => ({
                ...state,
                showToast,
            }));
            useTaskStore.setState((state) => ({
                ...state,
                settings: {
                    ...state.settings,
                    lastSyncAt: '2026-04-22T12:00:00.000Z',
                    lastSyncStatus: 'conflict',
                },
            }));
        });

        renderLayout();

        expect(showToast).not.toHaveBeenCalled();
    });

    it('hides the footer sync controls while sync is turned off', () => {
        vi.spyOn(SyncService, 'getSyncStatus').mockReturnValue({
            inFlight: false,
            queued: false,
            step: null,
            lastResult: null,
            lastResultAt: null,
            backend: 'off',
        });

        const { queryByRole, container } = renderLayout();

        expect(queryByRole('button', { name: /Sync now/i })).toBeNull();
        expect(container.querySelector('[data-sidebar-sync-status]')).toBeNull();
    });

    it('reports "sync is turned off" instead of a fake completed sync', async () => {
        const showToast = vi.fn();
        const performSpy = vi
            .spyOn(SyncService, 'performSync')
            .mockResolvedValue({ success: true, skipped: 'disabled' });
        act(() => {
            useUiStore.setState((state) => ({
                ...state,
                showToast,
            }));
        });

        const { getByRole } = renderLayout();

        await act(async () => {
            fireEvent.click(getByRole('button', { name: /Sync now/i }));
        });

        expect(performSpy).toHaveBeenCalledWith({ manual: true });
        expect(showToast).toHaveBeenCalledWith('Sync is turned off', 'info');
        expect(showToast).not.toHaveBeenCalledWith('Sync completed', 'success');
    });
});

describe('Layout collapsed sidebar area filter', () => {
    it('keeps the area filter available when the sidebar is collapsed', () => {
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                _allAreas: [
                    { id: 'area-work', name: 'Work', color: '#3b82f6', order: 0, createdAt: '', updatedAt: '' },
                ],
                settings: {
                    ...state.settings,
                    sidebarCollapsed: true,
                    filters: {
                        ...(state.settings?.filters ?? {}),
                        areaId: 'area-work',
                    },
                },
            }));
        });

        const { getByRole } = renderLayout();

        expect(getByRole('button', { name: 'Area filter: Work' })).toBeInTheDocument();
    });

    it('uses distinct collapsed icons for board navigation and area filtering', () => {
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                settings: {
                    ...state.settings,
                    sidebarCollapsed: true,
                },
            }));
        });

        const { container, getByRole } = renderLayout();
        const boardIcon = container.querySelector('[data-view="board"] svg');
        const areaFilterIcon = getByRole('button', { name: 'Area filter: All areas' }).querySelector('svg');

        expect(boardIcon).toHaveClass('lucide-kanban');
        expect(areaFilterIcon).toHaveClass('lucide-layers');
    });
});

describe('Layout Areas section', () => {
    const FOLD_KEY = 'mindwtr:sidebar:collapsedSections';
    const createArea = (index: number) => ({
        id: `area-${index}`, name: `Area ${index}`, order: 100 - index, createdAt: '', updatedAt: '',
    });
    const seedAreas = (count: number, filters: { areaIds?: string[]; excludedAreaIds?: string[] } = {}) => act(() => {
        useTaskStore.setState((state) => ({
            ...state,
            _allAreas: Array.from({ length: count }, (_, index) => createArea(index + 1)),
            settings: { ...state.settings, filters: { areaId: '__all__', areaIds: [], excludedAreaIds: [], ...filters } },
        }));
    });
    const areasHeading = () => screen.getByRole('button', { name: /^Areas/ });

    it('sits between Lists and Organize in the order of the number keys', () => {
        seedAreas(3);
        const { container } = renderLayout();
        const headings = Array.from(container.querySelectorAll('[data-sidebar-section-toggle]'), (item) => item.textContent);
        const rows = Array.from(container.querySelectorAll('[data-sidebar-area]'), (item) => item.getAttribute('title'));

        expect(headings).toEqual(['Focus', 'Lists', 'Areas', 'Organize', 'More']);
        expect(rows).toEqual(['Area 3 (1)', 'Area 2 (2)', 'Area 1 (3)', 'No area']);
    });

    it('filters without leaving the present view', async () => {
        const onViewChange = vi.fn();
        seedAreas(2);
        renderLayout('waiting', onViewChange);
        fireEvent.click(screen.getByRole('button', { name: 'Area 1' }));

        await waitFor(() => expect(useTaskStore.getState().settings.filters).toMatchObject({
            areaId: 'area-1', areaIds: ['area-1'], excludedAreaIds: [],
        }));
        expect(onViewChange).not.toHaveBeenCalled();
        expect(document.querySelector('[data-sidebar-area-status]')).toHaveTextContent('Area filter: Area 1');
    });

    it('stays away without areas, but shows a filter that is still on', () => {
        const { unmount } = renderLayout();
        expect(screen.queryByRole('button', { name: /^Areas/ })).toBeNull();
        unmount();

        seedAreas(0, { excludedAreaIds: ['__none__'] });
        renderLayout();
        expect(areasHeading()).toHaveAttribute('title', 'Area filter: Excluded: No area');
    });

    it('folds from the sixth area without storing a choice', () => {
        seedAreas(5);
        renderLayout();
        expect(areasHeading()).toHaveAttribute('aria-expanded', 'true');
        const stored = window.localStorage.getItem(FOLD_KEY);

        seedAreas(6);
        expect(areasHeading()).toHaveAttribute('aria-expanded', 'false');
        expect(window.localStorage.getItem(FOLD_KEY)).toBe(stored);
        seedAreas(5);
        expect(areasHeading()).toHaveAttribute('aria-expanded', 'true');
    });

    it.each([
        { stored: 'open', first: 12, second: 12, expanded: 'true' },
        { stored: 'folded', first: 2, second: 2, expanded: 'false' },
    ])('keeps a stored $stored choice after a restart', ({ first, second, expanded }) => {
        seedAreas(first);
        const { unmount } = renderLayout();
        fireEvent.click(areasHeading());
        unmount();

        seedAreas(second);
        renderLayout();
        expect(areasHeading()).toHaveAttribute('aria-expanded', expanded);
    });

    it('drops a deleted area from the filter and follows a new name', async () => {
        seedAreas(2, { areaIds: ['area-1', 'area-2'] });
        renderLayout();
        act(() => {
            useTaskStore.setState({
                _allAreas: [{ ...createArea(1), name: 'Renamed' }, { ...createArea(2), deletedAt: '2026-12-30T00:00:00.000Z' }],
            });
        });

        await waitFor(() => expect(useTaskStore.getState().settings.filters?.areaIds).toEqual(['area-1']));
        expect(areasHeading()).toHaveAttribute('title', 'Area filter: Renamed');
    });

    it('passes the j and k path through the area rows', () => {
        seedAreas(1);
        renderLayout();
        areasHeading().focus();
        fireEvent.keyDown(areasHeading(), { key: 'j' });
        expect(screen.getByRole('button', { name: 'Area 1' })).toHaveFocus();
        fireEvent.keyDown(document.activeElement!, { key: 'k' });
        expect(areasHeading()).toHaveFocus();
    });
});

describe('Layout sync security warning', () => {
    it('shows an app error once, above the open view', () => {
        useTaskStore.setState({ error: 'Storage request timed out. Try again.' });
        const { getAllByText } = renderLayout();
        expect(getAllByText('Storage request timed out. Try again.')).toHaveLength(1);
    });

    it('dismisses only the current destination across refresh and remount, without changing HTTP permission', async () => {
        const backend = vi.spyOn(SyncService, 'getSyncBackend').mockResolvedValue('webdav');
        const webdav = vi.spyOn(SyncService, 'getWebDavConfig').mockResolvedValue({
            url: 'http://192.168.1.50/dav', username: '', hasPassword: false, allowInsecureHttp: true,
        });
        const setWebdav = vi.spyOn(SyncService, 'setWebDavConfig');
        const setCloud = vi.spyOn(SyncService, 'setCloudConfig');
        const settings = useTaskStore.getState().settings;
        const first = renderLayout();
        expect(await first.findByText(/WebDAV sync uses HTTP/)).toBeInTheDocument();
        fireEvent.click(first.getByRole('button', { name: 'Dismiss for this sync destination' }));
        expect(first.queryByText(/WebDAV sync uses HTTP/)).not.toBeInTheDocument();
        first.unmount();


        webdav.mockResolvedValue({ url: 'http://192.168.1.50:80/dav/data.json', username: '', hasPassword: false, allowInsecureHttp: true });
        const next = renderLayout();
        await waitFor(() => expect(webdav).toHaveBeenCalledTimes(2));
        expect(next.queryByText(/WebDAV sync uses HTTP/)).not.toBeInTheDocument();

        webdav.mockResolvedValue({ url: 'http://192.168.1.50/other', username: '', hasPassword: false, allowInsecureHttp: true });
        fireEvent.focus(window);
        expect(await next.findByText(/WebDAV sync uses HTTP/)).toBeInTheDocument();
        fireEvent.click(next.getByRole('button', { name: 'Dismiss for this sync destination' }));


        backend.mockResolvedValue('cloud');
        vi.spyOn(SyncService, 'getCloudProvider').mockResolvedValue('selfhosted');
        vi.spyOn(SyncService, 'getCloudConfig').mockResolvedValue({ url: 'http://192.168.1.50/other', token: '', allowInsecureHttp: true });
        fireEvent.focus(window);
        expect(await next.findByText(/Self-hosted sync uses HTTP/)).toBeInTheDocument();
        expect(setWebdav).not.toHaveBeenCalled();
        expect(setCloud).not.toHaveBeenCalled();
        expect(useTaskStore.getState().settings).toBe(settings);
        expect((await SyncService.getCloudConfig()).allowInsecureHttp).toBe(true);
    });

    it('keeps a dismissed warning hidden for this mount if local persistence fails', async () => {
        vi.spyOn(SyncService, 'getSyncBackend').mockResolvedValue('webdav');
        vi.spyOn(SyncService, 'getWebDavConfig').mockResolvedValue({
            url: 'http://192.168.1.50/dav', username: '', hasPassword: false, allowInsecureHttp: true,
        });
        const layout = renderLayout();
        expect(await layout.findByText(/WebDAV sync uses HTTP/)).toBeInTheDocument();
        vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => { throw new Error('unavailable'); });
        fireEvent.click(layout.getByRole('button', { name: 'Dismiss for this sync destination' }));
        await act(async () => { fireEvent.focus(window); });
        expect(layout.queryByText(/WebDAV sync uses HTTP/)).not.toBeInTheDocument();
    });

    it('clears the HTTP warning when sync is switched Off without a focus event', async () => {


        vi.mocked(SyncService.refreshSyncBackendStatus).mockRestore();
        vi.mocked(SyncService.subscribeSyncStatus).mockRestore();
        vi.mocked(SyncService.getSyncStatus).mockRestore();
        window.localStorage.setItem('mindwtr-sync-backend', 'webdav');
        window.localStorage.setItem('mindwtr-webdav-url', 'http://192.168.1.50/dav');
        window.localStorage.setItem('mindwtr-webdav-allow-insecure-http', 'true');
        await SyncService.getPersistedSyncConfigurationSnapshot();

        const { findByText, queryByText } = renderLayout();
        expect(await findByText(/WebDAV sync uses HTTP/)).toBeInTheDocument();

        await act(async () => {
            await SyncService.setSyncBackend('off');
        });

        expect(window.localStorage.getItem('mindwtr-sync-backend')).toBe('off');
        expect(SyncService.getSyncStatus().backend).toBe('off');
        expect(queryByText(/WebDAV sync uses HTTP/)).not.toBeInTheDocument();
    });

    it('shows a cleartext HTTP banner for WebDAV sync', async () => {
        const backendSpy = vi.spyOn(SyncService, 'getSyncBackend').mockResolvedValue('webdav');
        const webdavSpy = vi.spyOn(SyncService, 'getWebDavConfig').mockResolvedValue({
            url: 'http://192.168.1.50/dav',
            username: '',
            hasPassword: false,
            allowInsecureHttp: true,
        });

        try {
            const { findByText } = renderLayout();

            expect(await findByText(/WebDAV sync uses HTTP/)).toBeInTheDocument();
        } finally {
            backendSpy.mockRestore();
            webdavSpy.mockRestore();
        }
    });

    it('shows a cleartext HTTP banner for active self-hosted sync', async () => {
        const backendSpy = vi.spyOn(SyncService, 'getSyncBackend').mockResolvedValue('cloud');
        const webdavSpy = vi.spyOn(SyncService, 'getWebDavConfig').mockResolvedValue({
            url: 'http://192.168.1.50/dav',
            username: '',
            hasPassword: false,
            allowInsecureHttp: true,
        });
        const providerSpy = vi.spyOn(SyncService, 'getCloudProvider').mockResolvedValue('selfhosted');
        const cloudSpy = vi.spyOn(SyncService, 'getCloudConfig').mockResolvedValue({
            url: 'http://192.168.1.50:3000',
            token: '',
            allowInsecureHttp: true,
        });

        try {
            const { findByText, queryByText } = renderLayout();

            expect(await findByText(/Self-hosted sync uses HTTP/)).toBeInTheDocument();
            expect(queryByText(/WebDAV sync uses HTTP/)).not.toBeInTheDocument();
        } finally {
            backendSpy.mockRestore();
            webdavSpy.mockRestore();
            providerSpy.mockRestore();
            cloudSpy.mockRestore();
        }
    });


    it('shows no cleartext banner for loopback HTTP WebDAV sync', async () => {
        const configurationSpy = vi.spyOn(
            SyncService,
            'getPersistedSyncConfigurationSnapshot',
        ).mockResolvedValue({
            backend: 'webdav',
            syncPath: '',
            webdav: {
                url: 'http://127.0.0.1:9328/Mindwtr',
                username: '',
                password: null,
                passwordAuthority: 'opaque',
                hasPassword: false,
                allowInsecureHttp: false,
                allowWeakFingerprint: false,
            },
            cloudProvider: 'selfhosted',
            cloud: {
                url: '',
                token: null,
                tokenAuthority: 'opaque',
                allowInsecureHttp: false,
                rememberToken: false,
            },
        });

        try {
            const { queryByText } = renderLayout();

            await waitFor(() => expect(configurationSpy).toHaveBeenCalledTimes(1));
            expect(queryByText(/WebDAV sync uses HTTP/)).not.toBeInTheDocument();
        } finally {
            configurationSpy.mockRestore();
        }
    });

    it('ignores stale cleartext WebDAV settings while file sync is active', async () => {
        const configurationSpy = vi.spyOn(
            SyncService,
            'getPersistedSyncConfigurationSnapshot',
        ).mockResolvedValue({
            backend: 'file',
            syncPath: '/tmp/sync',
            webdav: {
                url: 'http://192.168.1.50/dav',
                username: '',
                password: null,
                passwordAuthority: 'opaque',
                hasPassword: false,
                allowInsecureHttp: true,
                allowWeakFingerprint: false,
            },
            cloudProvider: 'selfhosted',
            cloud: {
                url: 'http://192.168.1.50:3000',
                token: null,
                tokenAuthority: 'opaque',
                allowInsecureHttp: true,
                rememberToken: false,
            },
        });

        try {
            const { queryByText } = renderLayout();

            await waitFor(() => expect(configurationSpy).toHaveBeenCalledTimes(1));
            expect(queryByText(/WebDAV sync uses HTTP/)).not.toBeInTheDocument();
            expect(queryByText(/Self-hosted sync uses HTTP/)).not.toBeInTheDocument();
        } finally {
            configurationSpy.mockRestore();
        }
    });


    it('does not poll the persisted sync configuration on a timer, but a focus event still refreshes it', async () => {
        const configurationSpy = vi.spyOn(
            SyncService,
            'getPersistedSyncConfigurationSnapshot',
        ).mockResolvedValue({
            backend: 'file',
            syncPath: '/tmp/sync',
            webdav: {
                url: '',
                username: '',
                password: null,
                passwordAuthority: 'opaque',
                hasPassword: false,
                allowInsecureHttp: false,
                allowWeakFingerprint: false,
            },
            cloudProvider: 'selfhosted',
            cloud: {
                url: '',
                token: null,
                tokenAuthority: 'opaque',
                allowInsecureHttp: false,
                rememberToken: false,
            },
        });

        try {


            vi.useFakeTimers();
            renderLayout();


            await act(async () => {
                await Promise.resolve();
                await Promise.resolve();
            });
            expect(configurationSpy).toHaveBeenCalledTimes(1);

            act(() => {

                vi.advanceTimersByTime(2 * 60_000);
            });
            expect(configurationSpy).toHaveBeenCalledTimes(1);

            await act(async () => {
                window.dispatchEvent(new Event('focus'));
                await Promise.resolve();
            });
            expect(configurationSpy).toHaveBeenCalledTimes(2);
        } finally {
            vi.useRealTimers();
            configurationSpy.mockRestore();
        }
    });


    it('lights up every drop target while a task drag is in flight', () => {
        const { container, getByRole } = renderLayout();
        const calendarItem = getByRole('button', { name: 'Calendar' });
        const somedayItem = container.querySelector('[data-view="someday"]')!;
        const historyItem = container.querySelector('[data-view="history"]')!;
        const projectsItem = container.querySelector('[data-view="projects"]')!;
        expect(calendarItem.className).not.toContain('outline-dashed');

        dispatchDragStartFromRow(true);


        expect(calendarItem.className).toContain('outline-dashed');
        expect(somedayItem.className).toContain('outline-dashed');
        expect(historyItem.className).toContain('outline-dashed');

        expect(projectsItem.className).not.toContain('outline-dashed');

        dispatchDrag('dragend', true);
        expect(calendarItem.className).not.toContain('outline-dashed');


        dispatchDragStartFromRow(false);
        expect(calendarItem.className).not.toContain('outline-dashed');
    });

    it('reclassifies a task dropped on a status list, and its Undo restores what the move cleared', async () => {
        const task = {
            id: 'task-1', title: 'Buy milk', status: 'waiting', tags: [], contexts: [], rev: 1,
            createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
            waitingSince: '2026-11-01T00:00:00.000Z', boardOrder: 3,
        };
        useTaskStore.setState({ _allTasks: [task] } as never);

        const { container } = renderLayout();
        const dataTransfer = {
            types: [CALENDAR_TASK_DRAG_MIME],
            getData: (type: string) => (type === CALENDAR_TASK_DRAG_MIME ? 'task-1' : ''),
            dropEffect: 'none',
        };

        fireEvent.drop(container.querySelector('[data-view="someday"]')!, { dataTransfer });

        const latestToast = () => {
            const toasts = useUiStore.getState().toasts;
            return toasts[toasts.length - 1];
        };
        await waitFor(() => expect(latestToast()?.action?.label).toBe('Undo'));
        expect(useTaskStore.getState()._tasksById.get('task-1')).toMatchObject({ status: 'someday', boardOrder: undefined });
        expect(useTaskStore.getState()._tasksById.get('task-1')?.waitingSince).toBeUndefined();


        latestToast()!.action!.onClick();
        await waitFor(() => expect(useTaskStore.getState()._tasksById.get('task-1')).toMatchObject({
            status: 'waiting', waitingSince: '2026-11-01T00:00:00.000Z', boardOrder: 3,
        }));
    });


    it('marks a task done when it is dropped on History', async () => {
        const moveTask = vi.fn().mockResolvedValue({ success: true });
        const task = { id: 'task-1', title: 'Buy milk', status: 'inbox' };
        useTaskStore.setState({
            tasks: [task],
            _allTasks: [task],
            _tasksById: new Map([[task.id, task]]),
            moveTask,
            settings: {},
        } as never);

        const { container } = renderLayout();
        fireEvent.drop(container.querySelector('[data-view="history"]')!, {
            dataTransfer: {
                types: [CALENDAR_TASK_DRAG_MIME],
                getData: (type: string) => (type === CALENDAR_TASK_DRAG_MIME ? 'task-1' : ''),
                dropEffect: 'none',
            },
        });

        await waitFor(() => expect(moveTask).toHaveBeenCalledWith('task-1', 'done'));
    });


    it('undoes a History drop the way a completion is undone', async () => {
        const stamp = '2026-01-01T00:00:00.000Z';
        const task = {
            id: 'task-1',
            title: 'Water plants',
            status: 'next',
            tags: [],
            contexts: [],
            recurrence: { rule: 'daily', strategy: 'strict' },
            isFocusedToday: true,
            createdAt: stamp,
            updatedAt: stamp,
        };
        act(() => {
            useTaskStore.setState({
                tasks: [task],
                _allTasks: [task],
                _tasksById: new Map([[task.id, task]]),
                settings: {},
            } as never);
        });

        const { container } = renderLayout();
        fireEvent.drop(container.querySelector('[data-view="history"]')!, {
            dataTransfer: {
                types: [CALENDAR_TASK_DRAG_MIME],
                getData: (type: string) => (type === CALENDAR_TASK_DRAG_MIME ? 'task-1' : ''),
                dropEffect: 'none',
            },
        });

        const liveTasks = () => useTaskStore.getState()._allTasks.filter((entry) => !entry.deletedAt);

        await waitFor(() => expect(liveTasks()).toHaveLength(2));

        const latestToast = () => {
            const toasts = useUiStore.getState().toasts;
            return toasts[toasts.length - 1];
        };
        await waitFor(() => expect(latestToast()?.action?.label).toBe('Undo'));
        act(() => latestToast()!.action!.onClick());

        await waitFor(() => {
            expect(liveTasks()).toHaveLength(1);
            expect(liveTasks()[0].status).toBe('next');
            expect(liveTasks()[0].isFocusedToday).toBe(true);
        });
    });


    it('opens a folded group while a task is dragged over its header', () => {
        const { container } = renderLayout();
        const panel = container.querySelector('#sidebar-section-secondary')!;
        const toggle = panel.previousElementSibling as HTMLElement;
        expect(panel).toHaveAttribute('hidden');

        dispatchDragStartFromRow(true);
        fireEvent.dragEnter(toggle, { dataTransfer: { types: [CALENDAR_TASK_DRAG_MIME], getData: () => '' } });
        expect(panel).not.toHaveAttribute('hidden');

        dispatchDrag('dragend', true);
        expect(panel).toHaveAttribute('hidden');

        expect(toggle).toHaveAttribute('aria-expanded', 'false');
    });


    it('ignores a task dropped on Trash', () => {
        const moveTask = vi.fn().mockResolvedValue({ success: true });
        useTaskStore.setState({
            _tasksById: new Map([['task-1', { id: 'task-1', title: 'Buy milk', status: 'inbox' }]]),
            moveTask,
            settings: {},
        } as never);

        const { container } = renderLayout();
        fireEvent.drop(container.querySelector('[data-view="trash"]')!, {
            dataTransfer: {
                types: [CALENDAR_TASK_DRAG_MIME],
                getData: () => 'task-1',
                dropEffect: 'none',
            },
        });

        expect(moveTask).not.toHaveBeenCalled();
    });


    it('clears the calendar highlight when a drag ends with no drop or dragend', () => {
        const { getByRole } = renderLayout();
        const calendarItem = getByRole('button', { name: 'Calendar' });

        dispatchDragStartFromRow(true);
        expect(calendarItem.className).toContain('outline-dashed');

        vi.useFakeTimers();
        try {

            dispatchDrag('dragover', true);
            act(() => { vi.advanceTimersByTime(5_000); });
            expect(calendarItem.className).not.toContain('outline-dashed');
        } finally {
            vi.useRealTimers();
        }
    });
});

describe('Sidebar hidden views (#1115)', () => {
    it('omits hidden entries and drops fully hidden sections, keeping structural items', () => {
        act(() => {
            useUiStore.getState().setSidebarViewHidden('someday', true);
            useUiStore.getState().setSidebarViewHidden('done', true);
            useUiStore.getState().setSidebarViewHidden('archived', true);
            useUiStore.getState().setSidebarViewHidden('trash', true);
        });
        const { container } = renderLayout();
        const ids = Array.from(container.querySelectorAll('[data-sidebar-item]'))
            .map((el) => el.getAttribute('data-view'));
        expect(ids).not.toContain('someday');
        expect(ids).not.toContain('done');
        expect(ids).toContain('inbox');
        expect(ids).toContain('waiting');

        expect(ids).not.toContain('history');
        expect(ids).not.toContain('trash');
        expect(container.querySelector('#sidebar-section-lists')).not.toBeNull();
    });

    it('shows Next Actions under Lists only after it is turned on (#1131)', () => {
        act(() => { useUiStore.getState().setSidebarViewHidden('someday', true); });
        const sidebarIds = (container: HTMLElement) => Array.from(container.querySelectorAll('[data-sidebar-item]'))
            .map((el) => el.getAttribute('data-view'));
        const hidden = renderLayout();
        expect(sidebarIds(hidden.container)).not.toContain('next');
        hidden.unmount();

        act(() => { useUiStore.getState().setOptInSidebarViewShown('next', true); });
        const { container } = renderLayout();
        const listIds = Array.from(container.querySelectorAll('#sidebar-section-lists [data-sidebar-item]'))
            .map((el) => el.getAttribute('data-view'));
        expect(listIds).toEqual(['projects', 'next', 'waiting']);
    });
});
