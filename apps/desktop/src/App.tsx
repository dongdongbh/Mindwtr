import { useTaskDeepLink } from './hooks/use-task-deep-link';
import { CalendarOpenTaskModal } from './components/views/calendar/CalendarModals';
import { useEffect, useLayoutEffect, useState, useRef, useTransition, useCallback, useMemo, Suspense, lazy } from 'react';
import { StartupReadyProbe } from './components/StartupReadyProbe';
import { RendererNavigationProbe } from './components/RendererNavigationProbe';
import { beginRendererNavigation, type RendererNavigationTrace } from './lib/renderer-navigation-diagnostics';
import { markDesktopStartup } from './lib/startup-profiler';
import { Layout } from './components/Layout';
import { ListView } from './components/views/ListView';
import { CalendarView } from './components/views/CalendarView';
const BoardView = lazy(() => import('./components/views/BoardView').then((m) => ({ default: m.BoardView })));
const TimelineView = lazy(() => import('./components/views/TimelineView').then((m) => ({ default: m.TimelineView })));
const ObsidianView = lazy(() => import('./components/views/ObsidianView').then((m) => ({ default: m.ObsidianView })));
import { ContextsView } from './components/views/ContextsView';
import { ProjectsView as ProjectsViewEager } from './components/views/ProjectsView';
const ReviewView = lazy(() => import('./components/views/ReviewView').then((m) => ({ default: m.ReviewView })));
import { HistoryView } from './components/views/HistoryView';
import { TrashView } from './components/views/TrashView';
import { AgendaView } from './components/views/AgendaView';
import { SearchView } from './components/views/SearchView';
import { PersonView } from './components/views/PersonView';
import {
    ACTIVE_APP_ANNOUNCEMENT,
    APP_ANNOUNCEMENT_DISMISSED_VALUE,
    DONATION_PROMPT_ANNOUNCEMENT,
    addBreadcrumb,
    createAutoSyncController,
    flushPendingSave,
    getAnnouncementDismissalStorageKey,
    isSupportedLanguage,
    isSandboxMode,
    isTaskFinished,
    isTaskFocusedNow,
    recordDonationPromptShown,
    recordUpdateReminderChecked,
    recordUpdateReminderDismissed,
    recordUpdateReminderShown,
    shouldShowAppAnnouncement,
    shouldShowDonationPrompt,
    withSupportPromptShown,
    shouldCheckUpdateReminder,
    shouldShowUpdateReminder,
    sortTasksByFocusOrder,
    summarizeMergeStats,
    translateWithFallback,
    useTaskStore,
    resolveFeatureFlags,
    resolveI18nText,
    type AppAnnouncement,
    type AppAnnouncementAction,
    type RecordCounts,
} from '@mindwtr/core';
import { buildTrayTooltip } from './lib/tray-tooltip';
import { useLocalDayKey } from './hooks/useLocalDayKey';
import { GlobalSearch } from './components/GlobalSearch';
import { ErrorBoundary } from './components/ErrorBoundary';
import { StartupPromptModal, type StartupPromptPresentation } from './components/StartupPromptModal';
import { DesktopOnboardingFlow } from './components/DesktopOnboardingFlow';
import { Dialog, DialogBody, DialogFooter } from './components/ui/Dialog';
import { useLanguage } from './contexts/language-context';
import { KeybindingProvider } from './contexts/keybinding-context';
import { QuickAddModal } from './components/QuickAddModal';
import { runAfterTaskEditExit } from './components/Task/task-edit-session';
import { isRowTaskEditorOpen } from './components/Task/task-editor-pane-context';
import { CloseBehaviorModal } from './components/CloseBehaviorModal';
import { PersistenceFailureBanner } from './components/PersistenceFailureBanner';
import { showRemindersMissedWhileClosed, startDesktopNotifications, stopDesktopNotifications } from './lib/notification-service';
import {
    runFullDesktopCalendarPushSync,
    startDesktopCalendarPushSync,
    stopDesktopCalendarPushSync,
} from './lib/desktop-calendar-push-sync';
import { startDesktopWidgetSync, stopDesktopWidgetSync } from './lib/desktop-widget-sync';
import { SyncService } from './lib/sync-service';
import { resolveDesktopAnalyticsVersion } from './lib/analytics-heartbeat';
import { showSyncErrorToast } from './lib/sync-error-toast';
import type { ExternalSyncChange, ExternalSyncChangeResolution } from './lib/sync-service';
import { migratePortableAttachments } from './lib/portable-migration';
import { startOpenAICompatibleDeviceStep } from './lib/ai-openai-compatible-startup';
import { logDesktopStartupContext } from './lib/startup-context';
import * as LocalDataWatcher from './lib/local-data-watcher';
import { invokeNative } from './lib/tauri-invoke';
import { syncDesktopDateFormatting } from './lib/system-locale';
import { getInstallSourceOrFallback, isFlatpakRuntime, isLinuxRuntime, isMacRuntime, isTauriRuntime } from './lib/runtime';
import { useDesktopShellSync } from './lib/desktop-shell-sync';
import { useAppLockStore } from './lib/app-lock';
import { reportError as reportAppError } from './lib/report-error';
import { isSyncFolderMissingError } from './lib/sync-refusal-text';
import { syncNativeProxyUrl } from './lib/tauri-http';
import { resolveDesktopStartupView } from './lib/sidebar-views';
import { persistLastView, readRestorableLastView } from './lib/session-restore';
import { readViewFromUrl, writeViewToUrl } from './lib/view-url-params';
import { logError, logInfo } from './lib/app-log';
import {
    createEmailCaptureController,
    registerEmailCaptureController,
    type EmailCaptureController,
} from './lib/email-capture';
import {
    createGmailCaptureController,
    registerGmailCaptureController,
} from './lib/gmail-capture';
import { canDesktopAutoSync } from './lib/desktop-auto-sync-eligibility';
import { beginSettingsOpenTrace, markSettingsOpenTrace, wrapSettingsOpenImport } from './lib/settings-open-diagnostics';
import {
    THEME_STORAGE_KEY,
    applyNativeTheme,
    applySystemThemeChange,
    applyThemeMode,
    resolveDesktopThemeMode,
    resolveNativeTheme,
    resolveSystemThemeCommandPreference,
    watchSystemThemePortalPreference,
    watchNativeSystemThemePreference,
    watchSystemThemePreference,
    watchThemeBackgroundColor,
} from './lib/theme';
import {
    DEFAULT_DESKTOP_TEXT_SIZE_MODE,
    TEXT_SIZE_STORAGE_KEY,
    applyDesktopTextSize,
    coerceDesktopTextSize,
} from './lib/text-size';
import { applyDesktopDensity, coerceDensityMode } from './lib/density';
import { FONT_FAMILY_STORAGE_KEY, applyDesktopFontFamily, coerceDesktopFontFamily } from './lib/font-family';
import { saveStoredFullscreen } from './lib/window-state';
import { installWebviewZoomShortcuts } from './lib/webview-zoom';
import { isEditableManualSyncShortcutTarget, isManualSyncShortcut } from './lib/manual-sync-shortcut';
import {
    isDesktopSyncRuntimeActive,
    logDesktopAutoSyncTrace,
    resolveVisibilitySyncAction,
    shouldHandleDesktopManualSyncShortcut,
    syncTriedToMerge,
    waitForFirstSync,
} from './lib/desktop-sync-runtime';
import { resolveCloseBehavior } from './lib/window-behavior';
import { handleDesktopCloseRequest } from './lib/close-request-handler';
import { requestQuit } from './lib/quit-request';
import { hideMainWindowToTray } from './lib/hide-to-tray';
import { useConfirmDialog } from './hooks/useConfirmDialog';
import { useArchiveRetentionRunner } from './hooks/useArchiveRetentionRunner';
import { subscribeNavigateEvent } from './lib/navigation-events';
import { DesktopNavigationHistory, readDestination, type NavigationDirection, type NavigationInput } from './lib/navigation-history';
import { dispatchContextsViewSelection, type ContextsViewSelection } from './lib/contexts-view-state';
import { shouldOpenDesktopFirstRunOnboarding, subscribeDesktopOnboardingEvent } from './lib/desktop-onboarding-events';
import { QUICK_ADD_SAVED_EVENT, type QuickAddSavedEvent } from './lib/quick-add-saved-event';
import { enrichDesktopCapturedLinkTitle } from './lib/link-title';
import {
    readLocalUserPromptState,
    recordLocalPromptActivity,
    updateLocalUserPromptState,
} from './lib/user-prompt-state';
import {
    checkForUpdates,
    normalizeInstallSource,
    type InstallSource,
} from './lib/update-service';
import { getDesktopUpdateTarget, isDesktopUpdateReminderAllowed, isUpdateReminderVersionTrusted } from './lib/desktop-update-targets';
import { usePomodoroStore } from './store/pomodoro-store';
import { usePomodoroAlerts } from './hooks/usePomodoroAlerts';
import {
    PROMPT_TEST_CONTROLS_ENABLED,
    subscribePromptTest,
} from './lib/prompt-test-controls';
import { useStartupPromptQueue, type StartupPromptDescriptor } from '@mindwtr/core';
import { useUiStore } from './store/ui-store';
import { useObsidianStore } from './store/obsidian-store';
import type { SettingsOnboardingHintPage, SettingsPage } from './components/views/SettingsView';
import { SandboxSettingsView } from './components/views/SandboxSettingsView';
import { installKeyringFallbackWarningListener } from './lib/keyring-fallback-warning';

const ProjectsView = import.meta.env.DEV
    ? ProjectsViewEager
    : lazy(() => import('./components/views/ProjectsView').then((m) => ({ default: m.ProjectsView })));
const SettingsView = lazy(wrapSettingsOpenImport(
    'settings-view-chunk',
    () => import('./components/views/SettingsView').then((m) => ({ default: m.SettingsView }))
));


const DESKTOP_ONBOARDING_STORAGE_KEY = 'mindwtr:desktop:first-run-onboarding:v1';
const DONATION_PROMPT_ENABLED = (
    import.meta.env.VITE_DONATION_PROMPT_ENABLED === '1'
    || import.meta.env.VITE_DONATION_PROMPT_ENABLED === 'true'
);
const DONATION_PROMPT_STARTUP_DELAY_MS = 2000;
const MS_STORE_REVIEW_URL = 'ms-windows-store://review/?ProductId=9N0V5B0B6FRX';
const MAC_APP_STORE_REVIEW_URL = 'macappstore://itunes.apple.com/app/id6758597144?action=write-review';

type DesktopUpdateReminderInfo = {
    currentVersion: string;
    latestVersion: string;
    latestReleasedAt: string | null;
    releaseUrl: string;
    actionLabel?: string;
    testOnly?: boolean;
};

const isDesktopDonationPromptAllowed = (installSource: string | null | undefined): boolean => (
    DONATION_PROMPT_ENABLED && normalizeInstallSource(installSource) !== 'unknown'
);

const readDesktopOnboardingDismissed = () => {
    if (typeof window === 'undefined') return true;
    try {
        return window.localStorage.getItem(DESKTOP_ONBOARDING_STORAGE_KEY) === 'dismissed';
    } catch {
        return false;
    }
};

const writeDesktopOnboardingDismissed = () => {
    if (typeof window === 'undefined') return;
    try {
        window.localStorage.setItem(DESKTOP_ONBOARDING_STORAGE_KEY, 'dismissed');
    } catch {

    }
};

const buildUpdateReminderAnnouncement = (info: DesktopUpdateReminderInfo): AppAnnouncement => ({
    id: `update-reminder-${info.latestVersion}`,
    title: 'Update available',
    body: `Mindwtr ${info.latestVersion} is available. You are using ${info.currentVersion}.`,
    action: {
        type: 'url',
        label: info.actionLabel ?? 'View release',
        url: info.releaseUrl,
    },
});

const PROMPT_TEST_ANNOUNCEMENT: AppAnnouncement = {
    id: 'prompt-test-announcement',
    title: 'Test announcement',
    body: 'This is the temporary announcement template test. It uses the same popup surface as a real maintainer announcement.',
};

const getDesktopPlatform = (): 'windows' | 'macos' | 'linux' | 'other' => {
    const userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent.toLowerCase();
    if (userAgent.includes('win')) return 'windows';
    if (userAgent.includes('mac')) return 'macos';
    if (userAgent.includes('linux')) return 'linux';
    return 'other';
};

const getDesktopReviewTarget = (installSource: InstallSource | null): { label: string; url: string } | null => {
    const platform = getDesktopPlatform();
    if (platform === 'linux') return null;
    if (installSource === 'microsoft-store' || platform === 'windows') {
        return { label: 'Rate Mindwtr', url: MS_STORE_REVIEW_URL };
    }
    if (installSource === 'mac-app-store' || platform === 'macos') {
        return { label: 'Rate Mindwtr', url: MAC_APP_STORE_REVIEW_URL };
    }
    return {
        label: 'Open GitHub',
        url: 'https://github.com/dongdongbh/Mindwtr',
    };
};

const buildPromptTestReviewAnnouncement = (installSource: InstallSource | null): AppAnnouncement | null => {
    const target = getDesktopReviewTarget(installSource);
    if (!target) return null;
    return {
        id: 'prompt-test-review',
        title: 'Enjoying Mindwtr?',
        body: 'A quick rating helps others discover it. It only takes a moment.',
        action: {
            type: 'url',
            label: target.label,
            url: target.url,
        },
    };
};


const FOCUS_TITLE_SEPARATOR = '\u0000';

function App() {
    const sandboxMode = isSandboxMode();


    const [restoredLastView] = useState(() => {
        if (sandboxMode || import.meta.env.MODE === 'test' || import.meta.env.VITEST || process.env.NODE_ENV === 'test') return null;
        return readRestorableLastView();
    });


    const hiddenSidebarViews = useUiStore((state) => state.hiddenSidebarViews);
    const [startupView] = useState(() => resolveDesktopStartupView(
        readViewFromUrl(), restoredLastView?.view, hiddenSidebarViews,
    ));
    const [currentView, setCurrentView] = useState(startupView);
    const [activeView, setActiveView] = useState(startupView);
    const [navigationHistory] = useState(() => {
        const destination = readDestination(currentView);
        if (destination.kind === 'project' && restoredLastView?.view === 'projects' && restoredLastView.projectId) {
            destination.projectId = restoredLastView.projectId;
        }
        return new DesktopNavigationHistory(destination);
    });
    const [navigationTrace, setNavigationTrace] = useState<RendererNavigationTrace | null>(null);


    useEffect(() => {
        writeViewToUrl(currentView);
    }, []);
    const [settingsInitialPage, setSettingsInitialPage] = useState<SettingsPage | undefined>();
    const [settingsOnboardingHintPage, setSettingsOnboardingHintPage] = useState<
        SettingsOnboardingHintPage | undefined
    >();
    const [desktopOnboardingDismissed, setDesktopOnboardingDismissed] = useState(() => (
        sandboxMode ? true : readDesktopOnboardingDismissed()
    ));
    const [desktopOnboardingOpen, setDesktopOnboardingOpen] = useState(false);
    const [desktopOnboardingBusy, setDesktopOnboardingBusy] = useState(false);
    const [desktopOnboardingError, setDesktopOnboardingError] = useState<string | null>(null);
    const [desktopOnboardingGateSettled, setDesktopOnboardingGateSettled] = useState(false);
    const [desktopInstallSource, setDesktopInstallSource] = useState<InstallSource | null>(null);
    const [updateReminderInfo, setUpdateReminderInfo] = useState<DesktopUpdateReminderInfo | null>(null);
    const [testAnnouncement, setTestAnnouncement] = useState<AppAnnouncement | null>(null);
    const [, startTransition] = useTransition();
    const fetchData = useTaskStore((state) => state.fetchData);
    const seedGettingStarted = useTaskStore((state) => state.seedGettingStarted);
    const isLoading = useTaskStore((state) => state.isLoading);
    const timelineEnabled = useTaskStore((state) => resolveFeatureFlags(state.settings).timeline);
    const visibleDataCount = useTaskStore((state) => (
        state.tasks.length + state.projects.length + state.sections.length + state.areas.length
    ));
    const setError = useTaskStore((state) => state.setError);
    const isFlatpak = isFlatpakRuntime();
    const windowDecorations = useTaskStore((state) => state.settings?.window?.decorations);
    const closeBehavior = useTaskStore((state) => (
        resolveCloseBehavior(state.settings?.window?.closeBehavior, isFlatpak)
    ));
    const showTray = useTaskStore((state) => state.settings?.window?.showTray);
    const settingsTheme = useTaskStore((state) => state.settings?.theme);
    const settingsProxyUrl = useTaskStore((state) => state.settings?.network?.proxyUrl);
    const settingsTextSize = useTaskStore((state) => state.settings?.appearance?.textSize);
    const settingsDensity = useTaskStore((state) => state.settings?.appearance?.density);
    const settingsFontFamily = useTaskStore((state) => state.settings?.appearance?.fontFamily);
    const settingsLanguage = useTaskStore((state) => state.settings?.language);
    const settingsDateFormat = useTaskStore((state) => state.settings?.dateFormat);
    const settingsCalendarSystem = useTaskStore((state) => state.settings?.calendarSystem);
    const settingsTimeFormat = useTaskStore((state) => state.settings?.timeFormat);
    const updateSettings = useTaskStore((state) => state.updateSettings);

    const showToast = useUiStore((state) => state.showToast);
    const { requestConfirmation, confirmModal } = useConfirmDialog();
    const { t, language, setLanguage, refreshRegionalFormats } = useLanguage();


    usePomodoroAlerts();


    const focusTasks = useTaskStore((state) => state.tasks);
    const localDayKey = useLocalDayKey();
    const focusTaskTitles = useMemo(() => {
        const now = new Date();
        return sortTasksByFocusOrder(
            focusTasks.filter((task) => isTaskFocusedNow(task, now) && !isTaskFinished(task))
        ).map((task) => task.title).join(FOCUS_TITLE_SEPARATOR);
    }, [focusTasks, localDayKey]);
    const appLocked = useAppLockStore((state) => state.locked);
    const appLockEnabled = useAppLockStore((state) => state.enabled);

    const trayTooltip = useMemo(() => buildTrayTooltip({
        appName: translateWithFallback(t, 'app.name', 'Mindwtr'),
        focusLabel: translateWithFallback(t, 'agenda.todaysFocus', "Today's Focus"),
        titles: focusTaskTitles && !appLocked ? focusTaskTitles.split(FOCUS_TITLE_SEPARATOR) : [],
    }), [appLocked, focusTaskTitles, t]);
    const isActiveRef = useRef(true);
    const lastSyncErrorRef = useRef<string | null>(null);
    const lastSyncErrorAtRef = useRef(0);
    const [closePromptOpen, setClosePromptOpen] = useState(false);
    const [closePromptRemember, setClosePromptRemember] = useState(false);
    const [externalSyncChange, setExternalSyncChange] = useState<ExternalSyncChange | null>(null);
    const [resolvingExternalSync, setResolvingExternalSync] = useState(false);
    const [hasHydratedSettings, setHasHydratedSettings] = useState(false);
    const [startupDataReady, setStartupDataReady] = useState(false);
    const taskLinkController = useTaskDeepLink(startupDataReady && !isLoading, isTauriRuntime() && !sandboxMode, t);
    useArchiveRetentionRunner(hasHydratedSettings && !isLoading, sandboxMode);


    const viewSettingsHydrated = hasHydratedSettings
        || import.meta.env.MODE === 'test'
        || import.meta.env.VITEST
        || process.env.NODE_ENV === 'test';
    const closePromptRememberRef = useRef(false);
    const closePromptOpenRef = useRef(false);
    const localPromptActivityRecordedRef = useRef(false);
    const lastViewBreadcrumbRef = useRef<string | null>(null);
    const isObsidianEnabled = useObsidianStore((state) => state.config.enabled);
    const obsidianVaultPath = useObsidianStore((state) => state.config.vaultPath);
    const startObsidianWatcher = useObsidianStore((state) => state.startWatcher);
    const stopObsidianWatcher = useObsidianStore((state) => state.stopWatcher);
    const activeAnnouncement = testAnnouncement ?? ACTIVE_APP_ANNOUNCEMENT;


    const startupPromptsEnabled = !sandboxMode && !(
        import.meta.env.MODE === 'test' || import.meta.env.VITEST || process.env.NODE_ENV === 'test'
    );
    const startupPromptGateOpen = (
        hasHydratedSettings
        && !isLoading
        && desktopOnboardingGateSettled
        && !desktopOnboardingOpen
        && !closePromptOpen
        && !externalSyncChange
    );
    const startupPromptDescriptors = useMemo<StartupPromptDescriptor[]>(() => [
        {


            id: 'announcement',
            priority: 30,
            delayMs: 250,
            isEligible: () => {
                const announcement = ACTIVE_APP_ANNOUNCEMENT;
                if (!shouldShowAppAnnouncement(announcement, null)) return false;
                let dismissedValue: string | null = null;
                try {
                    dismissedValue = window.localStorage.getItem(getAnnouncementDismissalStorageKey(announcement.id));
                } catch {
                    dismissedValue = null;
                }
                return shouldShowAppAnnouncement(announcement, dismissedValue);
            },
            present: () => true,
        },
        {


            id: 'update-reminder',
            priority: 20,
            delayMs: 1750,


            presentTimeoutMs: 15000,
            isEligible: () => {
                if (!desktopInstallSource) return false;
                if (!isDesktopUpdateReminderAllowed(desktopInstallSource)) return false;
                if (ACTIVE_APP_ANNOUNCEMENT) return false;
                const promptState = readLocalUserPromptState();
                return shouldCheckUpdateReminder({ nowMs: Date.now(), promptState, updateReminderAllowed: true });
            },
            onSelect: () => {
                updateLocalUserPromptState((state) => recordUpdateReminderChecked(state, Date.now()));
            },
            present: async (signal) => {
                if (!desktopInstallSource) return false;
                const { getVersion } = await import('@tauri-apps/api/app');
                const currentVersion = resolveDesktopAnalyticsVersion(await getVersion());
                const info = await checkForUpdates(currentVersion, { installSource: desktopInstallSource });
                if (signal.aborted) return false;
                if (!info.hasUpdate) return false;
                if (!isUpdateReminderVersionTrusted(desktopInstallSource, info.source)) return false;
                const latestPromptState = readLocalUserPromptState();
                if (!shouldShowUpdateReminder({
                    nowMs: Date.now(),
                    promptState: latestPromptState,
                    updateReminderAllowed: true,
                    currentVersion: info.currentVersion,
                    latestVersion: info.latestVersion,
                    latestReleasedAt: info.latestReleasedAt,
                })) {
                    return false;
                }
                if (signal.aborted) return false;
                updateLocalUserPromptState((state) => recordUpdateReminderShown(state, Date.now()));
                const updateTarget = getDesktopUpdateTarget(desktopInstallSource);
                setUpdateReminderInfo({
                    currentVersion: info.currentVersion,
                    latestVersion: info.latestVersion,
                    latestReleasedAt: info.latestReleasedAt,
                    releaseUrl: updateTarget.url,
                    actionLabel: updateTarget.label,
                });
                return true;
            },
            onError: (error, phase) => {
                const step = phase === 'select'
                    ? 'recordUpdateReminderChecked'
                    : phase === 'present'
                        ? 'checkUpdateReminder'
                        : 'readUpdateReminderState';
                void logError(error, { scope: 'prompt-state', step });
            },
        },
        {


            id: 'donation',
            priority: 10,
            delayMs: DONATION_PROMPT_STARTUP_DELAY_MS,
            isEligible: () => {
                if (ACTIVE_APP_ANNOUNCEMENT) return false;
                if (!isDesktopDonationPromptAllowed(desktopInstallSource)) return false;
                const promptState = readLocalUserPromptState();
                return shouldShowDonationPrompt({
                    nowMs: Date.now(),
                    promptState,
                    supportPrompt: useTaskStore.getState().settings.supportPrompt,
                    donationAllowed: true,
                });
            },
            present: () => true,
            onError: (error) => {
                void logError(error, { scope: 'prompt-state', step: 'readDonationPromptState' });
            },
        },
    ], [desktopInstallSource]);
    const startupPromptQueue = useStartupPromptQueue({
        enabled: startupPromptsEnabled,
        gateOpen: startupPromptGateOpen,
        descriptors: startupPromptDescriptors,
        signals: [desktopInstallSource],
    });
    const startupPromptOpenId = startupPromptQueue.openId;

    const setClosePromptRememberValue = useCallback((next: boolean) => {
        closePromptRememberRef.current = next;
        setClosePromptRemember(next);
    }, []);

    const setClosePromptOpenValue = useCallback((next: boolean) => {
        closePromptOpenRef.current = next;
        setClosePromptOpen(next);
    }, []);

    const resolveExternalSync = useCallback(async (resolution: ExternalSyncChangeResolution) => {
        setResolvingExternalSync(true);
        try {
            const result = await SyncService.resolveExternalSyncChange(resolution);
            if (result.success) {
                if (resolution === 'keep-local') {
                    showToast(t('settings.externalSyncKeptLocal'), 'success');
                } else if (resolution === 'use-external') {
                    showToast(t('settings.externalSyncUsedExternal'), 'success');
                } else {
                    const conflicts = summarizeMergeStats(result.stats).conflicts;
                    showToast(
                        conflicts > 0
                            ? resolveI18nText(t, 'settings.externalSyncMergedConflicts', { values: { count: conflicts } })
                            : t('settings.externalSyncMerged'),
                        'success'
                    );
                }
                setExternalSyncChange(null);
                return;
            }
            showToast(
                result.localDataUnsafe
                    ? t('settings.externalSyncKeepLocalRefused')
                    : result.error || t('settings.externalSyncResolveFailed'),
                'error',
            );
        } finally {
            setResolvingExternalSync(false);
        }
    }, [showToast, t]);

    const persistCloseBehavior = useCallback(async (behavior: 'tray' | 'quit') => {
        await updateSettings({
            window: {
                ...(useTaskStore.getState().settings?.window ?? {}),
                closeBehavior: behavior,
            },
        });
        await flushPendingSave();
    }, [updateSettings]);

    const getActiveThemeMode = useCallback(() => (
        resolveDesktopThemeMode(settingsTheme, sandboxMode ? null : localStorage.getItem(THEME_STORAGE_KEY))
    ), [sandboxMode, settingsTheme]);

    const applyActiveNativeTheme = useCallback((stepPrefix = 'apply') => {
        if (!isTauriRuntime()) return;
        const mode = getActiveThemeMode();
        const nativeTheme = resolveNativeTheme(mode);
        void applyNativeTheme(
            nativeTheme,
            () => import('@tauri-apps/api/app'),
            () => import('@tauri-apps/api/window'),
            (step, error) => void logError(error, { scope: 'theme', step: `${stepPrefix}:${step}` }),
        ).then((applied) => {
            if (applied && isLinuxRuntime() && (mode === 'system' || mode === 'system-oled')) {
                void logInfo('Linux native system theme applied', {
                    scope: 'theme',
                    extra: { theme: nativeTheme ?? 'unknown' },
                });
            }
        });
    }, [getActiveThemeMode]);

    useEffect(() => {
        if (!hasHydratedSettings) return;
        let cancelled = false;
        const normalizedTheme = getActiveThemeMode();
        if (!sandboxMode) localStorage.setItem(THEME_STORAGE_KEY, normalizedTheme);
        applyThemeMode(normalizedTheme);
        if ((normalizedTheme === 'system' || normalizedTheme === 'system-oled') && isTauriRuntime()) {
            void resolveSystemThemeCommandPreference(
                (step, error) => void logError(error, { scope: 'theme', step: `initial-command:${step}` }),
            ).then((theme) => {
                if (!cancelled && theme) {
                    applySystemThemeChange(normalizedTheme, theme, () => applyActiveNativeTheme('system-command'));
                }
            });
        }
        applyActiveNativeTheme();
        return () => {
            cancelled = true;
        };
    }, [applyActiveNativeTheme, getActiveThemeMode, hasHydratedSettings, sandboxMode]);

    useEffect(() => {


        if (sandboxMode || !hasHydratedSettings || isLoading) return;
        const { settings: currentSettings } = useTaskStore.getState();
        if (!resolveFeatureFlags(currentSettings).pomodoro) return;
        const pomodoroState = usePomodoroStore.getState();
        if (pomodoroState.hasHydrated) return;
        pomodoroState.hydratePomodoro({
            autoStartBreaks: currentSettings.gtd?.pomodoro?.autoStartBreaks === true,
            autoStartFocus: currentSettings.gtd?.pomodoro?.autoStartFocus === true,
        });
    }, [hasHydratedSettings, isLoading, sandboxMode]);

    useEffect(() => {
        if (!hasHydratedSettings || !isTauriRuntime()) return;
        const reapplyTheme = () => applyActiveNativeTheme('reapply');
        const reapplyThemeWhenVisible = () => {
            if (document.visibilityState === 'visible') {
                reapplyTheme();
            }
        };

        window.addEventListener('focus', reapplyTheme);
        document.addEventListener('visibilitychange', reapplyThemeWhenVisible);
        return () => {
            window.removeEventListener('focus', reapplyTheme);
            document.removeEventListener('visibilitychange', reapplyThemeWhenVisible);
        };
    }, [applyActiveNativeTheme, hasHydratedSettings]);

    useEffect(() => {
        if (sandboxMode || !hasHydratedSettings) return;


        syncNativeProxyUrl(settingsProxyUrl).catch((error) => {
            reportAppError('Failed to apply proxy to native sync', error);
        });
    }, [hasHydratedSettings, sandboxMode, settingsProxyUrl]);

    useEffect(() => {
        if (!hasHydratedSettings) return;
        const normalizedTextSize = coerceDesktopTextSize(settingsTextSize);
        if (!sandboxMode) {
            if (normalizedTextSize === DEFAULT_DESKTOP_TEXT_SIZE_MODE) {
                localStorage.removeItem(TEXT_SIZE_STORAGE_KEY);
            } else {
                localStorage.setItem(TEXT_SIZE_STORAGE_KEY, normalizedTextSize);
            }
        }
        applyDesktopTextSize(normalizedTextSize);
    }, [hasHydratedSettings, sandboxMode, settingsTextSize]);

    useLayoutEffect(() => {
        applyDesktopDensity(coerceDensityMode(settingsDensity));
    }, [settingsDensity]);

    useEffect(() => {
        if (!hasHydratedSettings) return;
        const fontFamily = coerceDesktopFontFamily(settingsFontFamily);
        if (!sandboxMode) {

            if (fontFamily) localStorage.setItem(FONT_FAMILY_STORAGE_KEY, fontFamily);
            else localStorage.removeItem(FONT_FAMILY_STORAGE_KEY);
        }
        applyDesktopFontFamily(fontFamily);
    }, [hasHydratedSettings, sandboxMode, settingsFontFamily]);

    useEffect(() => {
        if (!hasHydratedSettings) return;
        const normalizedTheme = getActiveThemeMode();
        if (normalizedTheme !== 'system' && normalizedTheme !== 'system-oled') return;

        const stopWatchingSystemTheme = watchSystemThemePreference((theme) => {
            applySystemThemeChange(normalizedTheme, theme, () => applyActiveNativeTheme('media'));
        });

        if (!isTauriRuntime()) {
            return () => {
                stopWatchingSystemTheme();
            };
        }

        const stopWatchingNativeTheme = watchNativeSystemThemePreference(
            () => import('@tauri-apps/api/window'),
            (theme) => {
                applyThemeMode(normalizedTheme, theme);
            },
            (step, error) => {
                void logError(error, { scope: 'theme', step });
            }
        );
        const stopWatchingPortalTheme = watchSystemThemePortalPreference(
            () => import('@tauri-apps/api/event'),
            (theme) => {
                applySystemThemeChange(normalizedTheme, theme, () => applyActiveNativeTheme('portal'));
            },
            (step, error) => {
                void logError(error, { scope: 'theme', step: `portal:${step}` });
            }
        );

        return () => {
            stopWatchingSystemTheme();
            stopWatchingNativeTheme();
            stopWatchingPortalTheme();
        };
    }, [applyActiveNativeTheme, getActiveThemeMode, hasHydratedSettings]);

    useEffect(() => {
        if (!settingsLanguage || !isSupportedLanguage(settingsLanguage)) return;
        if (settingsLanguage === language) return;
        setLanguage(settingsLanguage);
    }, [settingsLanguage, language, setLanguage]);

    useEffect(() => {
        const next = `view:${currentView}`;
        if (lastViewBreadcrumbRef.current === next) return;
        lastViewBreadcrumbRef.current = next;
        addBreadcrumb(next);
    }, [currentView]);

    useLayoutEffect(() => {
        if (syncDesktopDateFormatting({
            language: settingsLanguage || language,
            dateFormat: settingsDateFormat,
            calendarSystem: settingsCalendarSystem,
            timeFormat: settingsTimeFormat,
        })) {
            refreshRegionalFormats?.();
        }
    }, [language, refreshRegionalFormats, settingsCalendarSystem, settingsDateFormat, settingsLanguage, settingsTimeFormat]);

    const translateOrFallback = useCallback((key: string, fallback: string) => {
        return translateWithFallback(t, key, fallback);
    }, [t]);


    const describeExternalSyncRemoval = (key: string, { tasks, projects }: RecordCounts): string => (
        tasks + projects > 0 ? ` ${resolveI18nText(t, key, { values: { taskCount: tasks, projectCount: projects } })}` : ''
    );

    const translateOrFallbackRef = useRef(translateOrFallback);
    translateOrFallbackRef.current = translateOrFallback;

    const donationPromptAnnouncement = useMemo<AppAnnouncement>(() => ({
        ...DONATION_PROMPT_ANNOUNCEMENT,
        title: translateOrFallback('donationPrompt.title', DONATION_PROMPT_ANNOUNCEMENT.title),
        body: translateOrFallback('donationPrompt.body', DONATION_PROMPT_ANNOUNCEMENT.body),
        dismissLabel: translateOrFallback(
            'donationPrompt.dismiss',
            DONATION_PROMPT_ANNOUNCEMENT.dismissLabel ?? DONATION_PROMPT_ANNOUNCEMENT.title,
        ),
        action: DONATION_PROMPT_ANNOUNCEMENT.action
            ? {
                ...DONATION_PROMPT_ANNOUNCEMENT.action,
                label: translateOrFallback('donationPrompt.action', DONATION_PROMPT_ANNOUNCEMENT.action.label),
            }
            : undefined,
    }), [translateOrFallback]);

    const quitApp = useCallback(() => requestQuit({
        confirmUnsavedQuit: () => requestConfirmation({
            title: translateOrFallbackRef.current('app.closeStillSavingTitle', 'Mindwtr is still saving'),
            description: translateOrFallbackRef.current(
                'app.closeStillSavingBody',
                'Mindwtr has not finished saving your recent changes. '
                + 'Close anyway? Unsaved changes will be lost.'
            ),
            confirmLabel: translateOrFallbackRef.current('common.close', 'Close'),
            destructive: true,
            cancelLabel: translateOrFallbackRef.current('common.cancel', 'Cancel'),
        }),
        flush: flushPendingSave,
        hasUnsavedChanges: () => useTaskStore.getState().persistenceFailure !== null,
        logStep: (step) => {
            void logInfo(`Close trace: ${step}`, { scope: 'app', force: true });
        },
        quit: async () => {
            void logInfo('Close trace: invoking quit_app', { scope: 'app', force: true });
            await invokeNative('quit_app');
            void logInfo('Close trace: quit_app invoke returned without exit', { scope: 'app', force: true });
        },
        reportError: (label, error) => {
            void logError(error, { scope: 'app', step: label });
        },
        showMainWindow: () => invokeNative<void>('show_main_window').catch((error) => {
            void logError(error, { scope: 'app', step: 'showMainWindow' });
        }),
    }), [requestConfirmation]);

    useEffect(() => {
        if (import.meta.env.MODE === 'test' || import.meta.env.VITEST || process.env.NODE_ENV === 'test') return;
        let cancelled = false;
        let disposed = false;
        let stopCalendarPush: (() => void) | null = null;
        let endFirstSync = () => {};
        const firstSyncEnded = new Promise<void>((resolve) => {
            endFirstSync = resolve;
        });

        const reportError = (label: string, error: unknown) => {
            const message = error instanceof Error ? error.message : String(error);
            setError(`${label}: ${message}`);
            void logError(error, { scope: 'app', step: label });
        };

        fetchData()
            .finally(() => {
                if (!cancelled) {
                    setHasHydratedSettings(true);
                }
                if (!sandboxMode) {
                    void logDesktopStartupContext(
                        useTaskStore.getState().settings?.diagnostics?.loggingEnabled === true,
                    ).catch(() => undefined);
                }
            })
            .then(() => {
                if (!cancelled && !useTaskStore.getState().error) {
                    markDesktopStartup('local_data_ready');
                    setStartupDataReady(true);
                }
                if (!sandboxMode && !disposed && isTauriRuntime()) {
                    if (!useTaskStore.getState().error) void startOpenAICompatibleDeviceStep();
                    void migratePortableAttachments();
                    stopCalendarPush = startDesktopCalendarPushSync();
                    runFullDesktopCalendarPushSync()
                        .catch((error) => reportError('Calendar push failed', error));
                    startDesktopWidgetSync();
                }
                if (!sandboxMode && !disposed && !useTaskStore.getState().error) {
                    waitForFirstSync(() => canDesktopAutoSync(SyncService), firstSyncEnded)
                        .then(() => (disposed ? undefined : showRemindersMissedWhileClosed()))
                        .catch((error) => reportError('Notifications failed', error));
                }
            })
            .catch((error) => reportError('Data load failed', error));


        if (sandboxMode) {
            return () => {
                cancelled = true;
                disposed = true;
            };
        }
        useObsidianStore.getState().loadConfig().catch((error) => reportError('Obsidian init failed', error));
        const unsubscribeExternalSync = SyncService.subscribeExternalSyncChange(setExternalSyncChange);

        const handleUnload = () => {
            flushPendingSave().catch((error) => reportError('Save failed', error));
        };
        window.addEventListener('beforeunload', handleUnload);
        let unlistenClose: (() => void) | null = null;
        if (isTauriRuntime()) {
            import('@tauri-apps/api/window')
                .then(async ({ getCurrentWindow }) => {
                    const unlisten = await getCurrentWindow().onCloseRequested((event) => event.preventDefault());
                    if (disposed) {
                        unlisten();
                    } else {
                        unlistenClose = unlisten;
                    }
                })
                .catch((error) => reportError('Window listener failed', error));
        }


        startDesktopNotifications().catch((error) => reportError('Notifications failed', error));

        if (isTauriRuntime()) {
            SyncService.startFileWatcher().catch((error) => reportError('File watcher failed', error));


            Promise.all([
                invokeNative<string>('get_data_path_cmd'),
                invokeNative<string>('get_db_path_cmd'),
            ])
                .then(([dataPath, dbPath]) => LocalDataWatcher.start(dataPath, dbPath))
                .catch((error) => reportError('Local data watcher failed', error));
        }

        isActiveRef.current = true;

        const performSync = async () => {
            try {
                const result = await SyncService.performSync();
                if (syncTriedToMerge(result)) endFirstSync();
                if (result.success && isSyncFolderMissingError(lastSyncErrorRef.current)) lastSyncErrorRef.current = null;
                return result;
            } catch (error) {
                endFirstSync();
                throw error;
            }
        };

        const handleSyncFailure = (message: string) => {
            const nowMs = Date.now();
            const isSameError = message === lastSyncErrorRef.current;


            const shouldAlert = !isSameError
                || (!isSyncFolderMissingError(message) && nowMs - lastSyncErrorAtRef.current > 2 * 60 * 1000);
            if (shouldAlert) {
                lastSyncErrorRef.current = message;
                lastSyncErrorAtRef.current = nowMs;
                showSyncErrorToast(message, 6000);
            }
        };

        const traceAutoSync = (message: string, extra?: Record<string, string>, force?: boolean) => {
            logDesktopAutoSyncTrace(message, extra, document.visibilityState, logInfo, force);
        };
        traceAutoSync('Desktop auto sync lifecycle', { phase: 'start', runtimeActive: 'true' });
        const autoSyncController = createAutoSyncController({
            canSync: () => canDesktopAutoSync(SyncService),
            syncEncryptionSuspension: async () => {


                const { state } = await SyncService.getSyncEncryptionStatus();
                return state === 'remote-encrypted-no-key' || state === 'remote-plaintext' ? state : null;
            },
            performSync,
            flushPendingSave,
            reportError,
            onSyncFailure: handleSyncFailure,
            isRuntimeActive: () => isDesktopSyncRuntimeActive(isActiveRef.current),
            shouldPauseWindowSync: () => (
                useTaskStore.getState().editLockCount > 0
                || isRowTaskEditorOpen(useUiStore.getState())
            ),
            hasPendingLocalChanges: () => SyncService.hasPendingLocalChangesForAutoSync(),
            getPendingRemoteWriteRetryAt: () => useTaskStore.getState().settings.pendingRemoteWriteRetryAt,
            logInfo: traceAutoSync,
        });

        let emailCaptureController: EmailCaptureController | null = null;
        if (isTauriRuntime()) {
            emailCaptureController = createEmailCaptureController({
                addTasks: (items) => useTaskStore.getState().addTasks(items),
                flushPendingSave,
                reportError,
                logInfo: (message, extra) => {
                    void logInfo(message, { scope: 'email-capture', extra });
                },
                onTerminalError: (error) => {
                    showToast(`${t('settings.emailCaptureFailed')}: ${error.message}`, 'error', 6000);
                },
            });
            registerEmailCaptureController(emailCaptureController);
            emailCaptureController.start();
        }

        const focusListener = () => {
            LocalDataWatcher.rearmExhaustedWatchers();
            autoSyncController.handleFocus();
        };

        const blurListener = () => {
            autoSyncController.handleBlur();
        };

        const manualSyncShortcutListener = (event: KeyboardEvent) => {
            if (!shouldHandleDesktopManualSyncShortcut({
                isEditableTarget: isEditableManualSyncShortcutTarget(event.target),
                isShortcut: isManualSyncShortcut(event),
            })) return;
            event.preventDefault();
            void autoSyncController.requestSync(0).catch((error) => reportError('Sync failed', error));
        };

        const visibilityListener = () => {
            traceAutoSync('Desktop auto sync lifecycle', {
                phase: 'visibility',
                runtimeActive: String(isActiveRef.current),
            });
            const action = resolveVisibilitySyncAction(document.visibilityState);
            if (action === 'focus') {
                autoSyncController.handleFocus();
            } else if (action === 'blur') {
                autoSyncController.handleBlur();
            }
        };

        const storeUnsubscribe = useTaskStore.subscribe((state, prevState) => {
            if (state.settings.pendingRemoteWriteRetryAt !== prevState.settings.pendingRemoteWriteRetryAt
                || state.settings.lastSyncAt !== prevState.settings.lastSyncAt) {
                autoSyncController.refreshRemoteWriteRetry();
            }
            if (state.lastDataChangeAt === prevState.lastDataChangeAt) return;
            autoSyncController.handleDataChange();
        });

        window.addEventListener('focus', focusListener);
        window.addEventListener('blur', blurListener);
        window.addEventListener('keydown', manualSyncShortcutListener);
        document.addEventListener('visibilitychange', visibilityListener);
        autoSyncController.scheduleInitialSync();

        return () => {
            cancelled = true;
            disposed = true;
            isActiveRef.current = false;
            window.removeEventListener('beforeunload', handleUnload);
            window.removeEventListener('focus', focusListener);
            window.removeEventListener('blur', blurListener);
            window.removeEventListener('keydown', manualSyncShortcutListener);
            document.removeEventListener('visibilitychange', visibilityListener);
            if (unlistenClose) {
                unlistenClose();
            }
            storeUnsubscribe();
            autoSyncController.dispose();
            traceAutoSync('Desktop auto sync lifecycle', { phase: 'dispose', runtimeActive: 'false' });
            registerEmailCaptureController(null);
            emailCaptureController?.dispose();
            stopCalendarPush?.();
            stopDesktopCalendarPushSync();
            stopDesktopWidgetSync();
            stopDesktopNotifications();
            LocalDataWatcher.stop();
            SyncService.stopFileWatcher().catch((error) => reportError('File watcher failed', error));
            unsubscribeExternalSync();
        };
    }, [fetchData, sandboxMode, setError, showToast]);

    useEffect(() => {
        if (!startupDataReady || sandboxMode || !isTauriRuntime()) return;
        const controller = createGmailCaptureController({
            addTasks: (items) => useTaskStore.getState().addTasks(items),
            flushPendingSave,
            translate: (key) => translateOrFallbackRef.current(key, key),
            logInfo: (message, extra, force) => {
                void logInfo(message, { scope: 'gmail-capture', extra, force });
            },
        });
        registerGmailCaptureController(controller);
        controller.start();
        return () => {
            registerGmailCaptureController(null);
            controller.dispose();
        };
    }, [sandboxMode, startupDataReady]);

    useEffect(() => {
        if (sandboxMode || !isTauriRuntime()) return;
        let disposed = false;
        let unlisten: (() => void) | undefined;
        const reportQuickAddRefreshError = (error: unknown) => {
            const message = error instanceof Error ? error.message : String(error);
            setError(`Quick add refresh failed: ${message}`);
            void logError(error, { scope: 'quick-add', step: 'refreshAfterStandaloneSave' });
        };

        const setup = async () => {
            const { listen } = await import('@tauri-apps/api/event');
            const nextUnlisten = await listen<QuickAddSavedEvent>(QUICK_ADD_SAVED_EVENT, async ({ payload }) => {
                try {
                    await LocalDataWatcher.refreshFromDiskNow();
                    if (!disposed && payload?.linkCapture) enrichDesktopCapturedLinkTitle(payload.linkCapture);
                } catch (error) {
                    reportQuickAddRefreshError(error);
                }
            });
            if (disposed) {
                nextUnlisten();
                return;
            }
            unlisten = nextUnlisten;
        };

        setup().catch(reportQuickAddRefreshError);

        return () => {
            disposed = true;
            if (unlisten) unlisten();
        };
    }, [sandboxMode, setError]);

    useEffect(() => {
        if (sandboxMode || !isTauriRuntime()) return;
        return installKeyringFallbackWarningListener({
            onWarning: (message) => showToast(message, 'error', 8000),
            onError: (error) => {
                void logError(error, { scope: 'app', step: 'keyringFallbackWarningListener' });
            },
        });
    }, [sandboxMode, showToast]);

    useEffect(() => {
        if (!isTauriRuntime()) return;
        let disposed = false;
        let unlisten: (() => void) | undefined;
        const reportCloseError = (label: string, error: unknown) => {
            const message = error instanceof Error ? error.message : String(error);
            setError(`${label}: ${message}`);
            void logError(error, { scope: 'app', step: label });
        };

        const setup = async () => {
            const { listen } = await import('@tauri-apps/api/event');
            const nextUnlisten = await listen('close-requested', async () => {
                void logInfo('Close trace: close-requested event received', { scope: 'app', force: true });
                await invokeNative('acknowledge_close_request').catch((error) => {
                    void logError(error, { scope: 'app', step: 'acknowledgeCloseRequest' });
                });
                void logInfo('Close trace: close request acknowledged', { scope: 'app', force: true });
                if (sandboxMode) {
                    await quitApp();
                    return;
                }
                await handleDesktopCloseRequest({
                    logStep: (step) => {
                        void logInfo(`Close trace: ${step}`, { scope: 'app', force: true });
                    },
                    getWindowSettings: () => useTaskStore.getState().settings?.window,
                    hideToTray: hideMainWindowToTray,
                    isFlatpak,
                    promptOpenRef: closePromptOpenRef,
                    quitApp,
                    reportCloseError,
                    setPromptOpen: setClosePromptOpenValue,
                    setPromptRemember: setClosePromptRememberValue,
                });
            });
            if (disposed) {
                nextUnlisten();
                return;
            }
            unlisten = nextUnlisten;
        };

        setup().catch((error) => reportCloseError('Close listener failed', error));

        return () => {
            disposed = true;
            if (unlisten) unlisten();
        };
    }, [isFlatpak, quitApp, sandboxMode, setClosePromptOpenValue, setClosePromptRememberValue, setError]);

    useEffect(() => {
        if (!isTauriRuntime()) return;
        const reportQuitError = (error: unknown) => {
            void logError(error, { scope: 'app', step: 'quitRequest' });
        };
        const listening = import('@tauri-apps/api/event').then(({ listen }) => (
            listen<number>('quit-requested', ({ payload: id }) => {
                invokeNative('acknowledge_quit_request', { id })
                    .then(() => {
                        void logInfo('Quit request answered', {
                            scope: 'app',
                            force: true,
                            extra: { releaseCheck: 'v1.4.1/desktop-quit-asks-page' },
                        });
                        return quitApp();
                    })
                    .catch(reportQuitError);
            })
        ));
        listening.catch(reportQuitError);
        return () => {
            listening.then((unlisten) => unlisten(), () => undefined);
        };
    }, [quitApp]);

    useEffect(() => {
        if (!isTauriRuntime() || !isMacRuntime()) return;
        return watchThemeBackgroundColor((color) => {
            invokeNative('plugin:window|set_background_color', { value: color })
                .catch((error) => void logError(error, { scope: 'window', step: 'setBackgroundColor' }));
        });
    }, []);

    useEffect(() => {
        if (!isTauriRuntime()) return;
        if (windowDecorations === undefined) return;
        if (!/linux/i.test(navigator.userAgent || '') && !isMacRuntime()) return;
        invokeNative('set_window_decorations', { enabled: windowDecorations })
            .catch((error) => void logError(error, { scope: 'window', step: 'setDecorations' }));
    }, [windowDecorations]);

    useEffect(() => {
        if (sandboxMode || !isTauriRuntime()) return;
        let cancelled = false;
        let unlistenResize: (() => void) | undefined;

        const syncFullscreenState = async () => {
            const { getCurrentWindow } = await import('@tauri-apps/api/window');
            const isFullscreen = await getCurrentWindow().isFullscreen();
            if (!cancelled) {
                saveStoredFullscreen(isFullscreen, localStorage);
            }
        };

        const setup = async () => {
            const { getCurrentWindow } = await import('@tauri-apps/api/window');
            const current = getCurrentWindow();
            await syncFullscreenState();
            const nextUnlisten = await current.onResized(() => {
                void syncFullscreenState().catch((error) => {
                    void logError(error, { scope: 'window', step: 'syncFullscreenState' });
                });
            });
            if (cancelled) {
                nextUnlisten();
                return;
            }
            unlistenResize = nextUnlisten;
        };

        setup().catch((error) => void logError(error, { scope: 'window', step: 'setupFullscreenSync' }));

        return () => {
            cancelled = true;
            if (unlistenResize) unlistenResize();
        };
    }, [sandboxMode]);

    useEffect(() => {
        if (sandboxMode || !isTauriRuntime()) return;
        return installWebviewZoomShortcuts({
            storage: localStorage,
            onError: (error) => void logError(error, { scope: 'window', step: 'setWebviewZoom' }),
        });
    }, [sandboxMode]);

    useEffect(() => {
        if (sandboxMode || !isTauriRuntime()) return;
        if (!isObsidianEnabled || !obsidianVaultPath) {
            void stopObsidianWatcher().catch((error) => void logError(error, { scope: 'obsidian', step: 'stopWatcher' }));
            return;
        }

        void startObsidianWatcher().catch((error) => void logError(error, { scope: 'obsidian', step: 'startWatcher' }));

        return () => {
            void stopObsidianWatcher().catch((error) => void logError(error, { scope: 'obsidian', step: 'stopWatcher' }));
        };
    }, [isObsidianEnabled, obsidianVaultPath, sandboxMode, startObsidianWatcher, stopObsidianWatcher]);

    useDesktopShellSync({
        enabled: !sandboxMode, showTray, trayTooltip, closeBehavior,
        trayLabels: {
            quickAdd: t('tray.quickAdd'), show: t('tray.show'), quit: t('tray.quit'),
            lock: appLockEnabled ? t('appLock.lockNow') : null,
        },
    });

    useEffect(() => {
        if (sandboxMode || import.meta.env.MODE === 'test' || import.meta.env.VITEST || process.env.NODE_ENV === 'test') return;

        void import('./components/views/SettingsView');
        const idleCallback =
            (window as Window & { requestIdleCallback?: (cb: () => void) => number }).requestIdleCallback
            ?? ((cb: () => void) => window.setTimeout(cb, 200));
        const idleCancel =
            (window as Window & { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback
            ?? ((id: number) => window.clearTimeout(id));
        const id = idleCallback(() => {
            void import('./components/views/BoardView');
            void import('./components/views/TimelineView');
            void import('./components/views/ObsidianView');
            if (!import.meta.env.DEV) {
                void import('./components/views/ProjectsView');
            }
            void import('./components/views/ReviewView');
        });
        return () => idleCancel(id);
    }, [sandboxMode]);


    const fallbackView = resolveDesktopStartupView(null, undefined, hiddenSidebarViews);
    const renderedView = activeView === 'timeline' && !timelineEnabled ? fallbackView : activeView;

    const renderView = () => {
        if (renderedView.startsWith('savedSearch:')) {
            const savedSearchId = renderedView.replace('savedSearch:', '');
            return <SearchView savedSearchId={savedSearchId} />;
        }
        if (renderedView.startsWith('person:')) {
            return <PersonView personName={renderedView.slice('person:'.length)} />;
        }


        switch (renderedView) {
            case 'inbox':
                return <ListView title={t('list.inbox')} statusFilter="inbox" />;
            case 'agenda':
                return <AgendaView />;
            case 'next':
                return <ListView title={t('list.next')} statusFilter="next" />;
            case 'someday':
                return <ListView title={t('list.someday')} statusFilter="someday" />;
            case 'reference':
                return <ListView title={t('list.reference')} statusFilter="reference" />;
            case 'waiting':
                return <ListView title={t('list.waiting')} statusFilter="waiting" />;
            case 'history':
            case 'done':
            case 'archived':
                return (
                    <HistoryView
                        selectedTab={renderedView === 'archived' ? 'archived' : 'done'}
                        onSelectTab={handleViewChange}
                    />
                );
            case 'calendar':
                return <CalendarView />;
            case 'board':
                return <BoardView />;
            case 'timeline':
                return <TimelineView />;
            case 'obsidian':
                return <ObsidianView />;
            case 'projects':
                return <ProjectsView />;
            case 'contexts':
                return <ContextsView onSelectionChange={recordContextSelection} />;
            case 'review':
                return <ReviewView />;
            case 'settings':
                return sandboxMode ? <SandboxSettingsView /> : (
                    <SettingsView
                        initialPage={settingsInitialPage}
                        onboardingHintPage={settingsOnboardingHintPage}
                        onResumeOnboarding={resumeDesktopOnboarding}
                    />
                );
            case 'trash':
                return <TrashView />;
            default:
                return <ListView title={t('list.inbox')} statusFilter="inbox" />;
        }
    };

    const applyViewChange = useCallback((nextView: string) => {
        const trace = beginRendererNavigation(nextView);
        if (nextView !== 'settings') {
            setSettingsInitialPage(undefined);
            setSettingsOnboardingHintPage(undefined);
        }
        if (!sandboxMode) {
            persistLastView(nextView, useUiStore.getState().projectView.selectedProjectId);
        }
        const { weeklyReviewReturn, setWeeklyReviewReturn } = useUiStore.getState();
        if (nextView !== 'projects' && weeklyReviewReturn.projectId) {
            setWeeklyReviewReturn({ ...weeklyReviewReturn, projectId: null });
        }
        writeViewToUrl(nextView);
        setCurrentView(nextView);
        if (nextView === 'settings') {
            beginSettingsOpenTrace('handleViewChange');
        }

        startTransition(() => {
            setActiveView(nextView);
            setNavigationTrace(trace);
        });
    }, [sandboxMode, startTransition]);

    const handleViewChange = useCallback((view: string) => {
        const nextView = view === 'obsidian' && !useObsidianStore.getState().config.enabled ? 'settings' : view;
        const changeView = () => {
            if (nextView !== 'contexts' || navigationHistory.current.view !== 'contexts') {
                navigationHistory.record(readDestination(nextView));
            }
            applyViewChange(nextView);
        };
        if (nextView === navigationHistory.current.view) changeView();
        else runAfterTaskEditExit(changeView);
    }, [applyViewChange, navigationHistory]);

    const recordContextSelection = useCallback((selection: ContextsViewSelection) => {
        if (navigationHistory.current.view === 'contexts') {
            navigationHistory.record({ kind: 'contexts', view: 'contexts', selection });
        }
    }, [navigationHistory]);

    const handleNavigateHistory = useCallback((direction: NavigationDirection, input: NavigationInput) => {
        runAfterTaskEditExit(() => {
            const destination = navigationHistory.move(direction);
            if (!destination) return;
            if (destination.kind === 'project') {
                useUiStore.getState().setProjectView({ selectedProjectId: destination.projectId });
            } else if (destination.kind === 'contexts') {
                dispatchContextsViewSelection(destination.selection);
            }
            applyViewChange(destination.view);
            void logInfo('Desktop navigation history replayed', {
                scope: 'navigation',
                force: true,
                extra: {
                    releaseCheck: 'v1.3.10/desktop-navigation-history',
                    direction: direction === -1 ? 'back' : 'forward',
                    source: input,
                },
            });
        });
    }, [applyViewChange, navigationHistory]);


    useEffect(() => {
        if (sandboxMode || !isTauriRuntime()) return;
        let disposed = false;
        let unlisten: (() => void) | undefined;

        const setup = async () => {
            const { listen } = await import('@tauri-apps/api/event');
            const stop = await listen('open-settings', () => {
                if (!disposed) handleViewChange('settings');
            }, { target: 'main' });
            if (disposed) stop();
            else unlisten = stop;
        };

        setup().catch((error) => {
            void logError(error, { scope: 'navigation', step: 'listenForOpenSettings' });
        });

        return () => {
            disposed = true;
            unlisten?.();
        };
    }, [handleViewChange, sandboxMode]);

    const pendingSearchHighlightRef = useRef<{ view: string; taskId: string } | null>(null);
    const handleSearchNavigate = useCallback((view: string, _id?: string, options?: { highlightTaskId?: string }) => {
        const taskId = options?.highlightTaskId;
        if (taskId && view === activeView) {
            pendingSearchHighlightRef.current = null;
            useTaskStore.getState().setHighlightTask(taskId);
        } else {
            pendingSearchHighlightRef.current = taskId ? { view, taskId } : null;
        }
        handleViewChange(view);
    }, [activeView, handleViewChange]);
    useEffect(() => {
        const pending = pendingSearchHighlightRef.current;
        if (!pending || pending.view !== activeView) return;
        pendingSearchHighlightRef.current = null;
        useTaskStore.getState().setHighlightTask(pending.taskId);
    }, [activeView]);

    useEffect(() => {
        if (!viewSettingsHydrated || isLoading || timelineEnabled) return;
        if (currentView !== 'timeline' && activeView !== 'timeline') return;


        handleViewChange(fallbackView);
    }, [activeView, currentView, fallbackView, handleViewChange, isLoading, timelineEnabled, viewSettingsHydrated]);

    useEffect(() => {
        if (isObsidianEnabled || currentView !== 'obsidian') return;
        handleViewChange('settings');
    }, [currentView, handleViewChange, isObsidianEnabled]);


    useEffect(() => {
        if (restoredLastView?.view !== 'projects' || !restoredLastView.projectId) return;
        useUiStore.getState().setProjectView({ selectedProjectId: restoredLastView.projectId });
    }, []);

    useEffect(() => useUiStore.subscribe((state, previous) => {
        if (navigationHistory.current.view !== 'projects') return;
        const { selectedProjectId } = state.projectView;
        if (selectedProjectId !== previous.projectView.selectedProjectId) {
            navigationHistory.record({ kind: 'project', view: 'projects', projectId: selectedProjectId });
        }
    }), [navigationHistory]);

    useEffect(() => {
        if (sandboxMode) return;
        const refreshLastView = () => {
            persistLastView(currentView, useUiStore.getState().projectView.selectedProjectId);
        };
        const onVisibilityChange = () => {
            if (document.visibilityState === 'hidden') refreshLastView();
        };
        document.addEventListener('visibilitychange', onVisibilityChange);
        window.addEventListener('beforeunload', refreshLastView);
        return () => {
            document.removeEventListener('visibilitychange', onVisibilityChange);
            window.removeEventListener('beforeunload', refreshLastView);
        };
    }, [currentView, sandboxMode]);

    useEffect(() => {
        if (!hasHydratedSettings || isLoading) return;
        if (sandboxMode) {
            setDesktopOnboardingGateSettled(true);
            return;
        }
        if (!startupDataReady || desktopOnboardingDismissed || visibleDataCount > 0) {
            setDesktopOnboardingGateSettled(true);
            return;
        }

        let cancelled = false;
        setDesktopOnboardingGateSettled(false);
        Promise.all([
            SyncService.getSyncBackend(),
            isTauriRuntime() ? invokeNative<boolean>('is_database_damaged').catch(() => false) : false,
        ])
            .then(([backend, databaseDamaged]) => {
                if (cancelled) return;
                if (databaseDamaged !== true && shouldOpenDesktopFirstRunOnboarding({
                    hasHydratedSettings,
                    isLoading,
                    dismissed: desktopOnboardingDismissed,
                    visibleDataCount,
                    syncBackend: backend,
                })) {
                    setDesktopOnboardingOpen(true);
                }
                setDesktopOnboardingGateSettled(true);
            })
            .catch((error) => {
                void logError(error, { scope: 'onboarding', step: 'readSyncBackend' });
                if (!cancelled && shouldOpenDesktopFirstRunOnboarding({
                    hasHydratedSettings,
                    isLoading,
                    dismissed: desktopOnboardingDismissed,
                    visibleDataCount,
                    syncBackend: 'off',
                })) {
                    setDesktopOnboardingOpen(true);
                }
                if (!cancelled) {
                    setDesktopOnboardingGateSettled(true);
                }
            });
        return () => {
            cancelled = true;
        };
    }, [desktopOnboardingDismissed, hasHydratedSettings, isLoading, sandboxMode, startupDataReady, visibleDataCount]);

    const dismissDesktopOnboarding = useCallback(() => {
        writeDesktopOnboardingDismissed();
        setDesktopOnboardingDismissed(true);
        setDesktopOnboardingOpen(false);
    }, []);

    const resumeDesktopOnboarding = useCallback(() => {
        setDesktopOnboardingBusy(false);
        setDesktopOnboardingError(null);
        setDesktopOnboardingDismissed(false);
        setDesktopOnboardingOpen(true);
    }, []);

    const openSettingsPage = useCallback((page: SettingsOnboardingHintPage) => {
        setDesktopOnboardingOpen(false);
        setSettingsInitialPage(page);
        setSettingsOnboardingHintPage(page);
        handleViewChange('settings');
    }, [handleViewChange]);

    const openSyncSettings = useCallback(() => {
        setSettingsInitialPage('sync');
        handleViewChange('settings');
    }, [handleViewChange]);

    const handleStartFreshOnboarding = useCallback(() => {
        if (desktopOnboardingBusy) return;
        setDesktopOnboardingBusy(true);
        setDesktopOnboardingError(null);
        seedGettingStarted({ language })
            .then((result) => {
                if (!result.id) {
                    setDesktopOnboardingError(t('onboarding.errorNotCreated'));
                    showToast(t('onboarding.toastNotCreated'), 'info');
                    return;
                }
                dismissDesktopOnboarding();
                useUiStore.getState().setProjectView({ selectedProjectId: result.id });
                handleViewChange('projects');
                showToast(t('onboarding.toastReady'), 'success');
            })
            .catch((error) => {
                setDesktopOnboardingError(t('onboarding.errorFailed'));
                showToast(t('onboarding.toastFailed'), 'error');
                void logError(error, { scope: 'onboarding', step: 'seedGettingStarted' });
            })
            .finally(() => setDesktopOnboardingBusy(false));
    }, [desktopOnboardingBusy, dismissDesktopOnboarding, handleViewChange, language, seedGettingStarted, showToast, t]);

    const dismissAppAnnouncement = useCallback(() => {
        if (testAnnouncement) {
            setTestAnnouncement(null);
            startupPromptQueue.closeAll();
            return;
        }
        const announcement = ACTIVE_APP_ANNOUNCEMENT;
        if (announcement && typeof window !== 'undefined') {
            try {
                window.localStorage.setItem(
                    getAnnouncementDismissalStorageKey(announcement.id),
                    APP_ANNOUNCEMENT_DISMISSED_VALUE,
                );
            } catch {

            }
        }
        startupPromptQueue.dismiss('announcement');
    }, [startupPromptQueue, testAnnouncement]);

    const openAnnouncementUrl = useCallback(async (url: string) => {
        const nextUrl = url.trim();
        if (!nextUrl) return;
        let openError: unknown = null;
        if (isTauriRuntime()) {
            try {
                const { open } = await import('@tauri-apps/plugin-shell');
                await open(nextUrl);
                return;
            } catch (error) {
                openError = error;
            }
        }

        const opened = window.open(nextUrl, '_blank', 'noopener,noreferrer');
        if (!opened) {
            void logError(openError ?? new Error('Failed to open announcement link'), {
                scope: 'announcement',
                step: 'openUrl',
            });
        }
    }, []);


    const performAnnouncementNavigation = useCallback((action: AppAnnouncementAction) => {
        if (action.type === 'feedback') {
            setSettingsInitialPage('about');
            setSettingsOnboardingHintPage(undefined);
            handleViewChange('settings');
            return;
        }
        void openAnnouncementUrl(action.url);
    }, [handleViewChange, openAnnouncementUrl]);

    const handleAppAnnouncementAction = useCallback((action: AppAnnouncementAction) => {
        dismissAppAnnouncement();
        performAnnouncementNavigation(action);
    }, [dismissAppAnnouncement, performAnnouncementNavigation]);

    const dismissDonationPrompt = useCallback(() => {
        startupPromptQueue.dismiss('donation');
    }, [startupPromptQueue]);

    const handleDonationPromptAction = useCallback((action: AppAnnouncementAction) => {
        dismissDonationPrompt();
        performAnnouncementNavigation(action);
    }, [dismissDonationPrompt, performAnnouncementNavigation]);

    const recordDonationPromptVisible = useCallback(() => {
        const nowMs = Date.now();
        try {
            updateLocalUserPromptState((state) => recordDonationPromptShown(state, nowMs));
        } catch (error) {
            void logError(error, { scope: 'prompt-state', step: 'recordDonationShown' });
        }

        void updateSettings({
            supportPrompt: withSupportPromptShown(useTaskStore.getState().settings.supportPrompt, nowMs),
        });
    }, [updateSettings]);

    const dismissUpdateReminder = useCallback(() => {
        const latestVersion = updateReminderInfo?.latestVersion;
        if (latestVersion && updateReminderInfo?.testOnly !== true) {
            try {
                updateLocalUserPromptState((state) => recordUpdateReminderDismissed(state, latestVersion));
            } catch (error) {
                void logError(error, { scope: 'prompt-state', step: 'dismissUpdateReminder' });
            }
        }
        startupPromptQueue.dismiss('update-reminder');
    }, [startupPromptQueue, updateReminderInfo?.latestVersion, updateReminderInfo?.testOnly]);

    const handleUpdateReminderAction = useCallback((action: AppAnnouncementAction) => {
        dismissUpdateReminder();
        performAnnouncementNavigation(action);
    }, [dismissUpdateReminder, performAnnouncementNavigation]);


    const startupPromptsBlocked = desktopOnboardingOpen || closePromptOpen || Boolean(externalSyncChange);

    const startupPrompts = useMemo<StartupPromptPresentation[]>(() => [
        {
            id: 'announcement',
            announcement: activeAnnouncement,
            onAction: handleAppAnnouncementAction,
            onDismiss: dismissAppAnnouncement,
        },
        {
            id: 'donation',
            announcement: donationPromptAnnouncement,
            onAction: handleDonationPromptAction,
            onDismiss: dismissDonationPrompt,
            onShown: recordDonationPromptVisible,
        },
        {
            id: 'update-reminder',
            announcement: updateReminderInfo ? buildUpdateReminderAnnouncement(updateReminderInfo) : null,
            onAction: handleUpdateReminderAction,
            onDismiss: dismissUpdateReminder,
        },
    ], [
        activeAnnouncement,
        dismissAppAnnouncement,
        dismissDonationPrompt,
        dismissUpdateReminder,
        donationPromptAnnouncement,
        handleAppAnnouncementAction,
        handleDonationPromptAction,
        handleUpdateReminderAction,
        recordDonationPromptVisible,
        updateReminderInfo,
    ]);

    useEffect(() => {
        if (!PROMPT_TEST_CONTROLS_ENABLED) return;
        let disposed = false;
        const closePromptSurfaces = () => {
            startupPromptQueue.closeAll();
            setTestAnnouncement(null);
        };

        const unsubscribe = subscribePromptTest((kind) => {
            closePromptSurfaces();
            if (kind === 'announcement') {
                setTestAnnouncement(PROMPT_TEST_ANNOUNCEMENT);
                startupPromptQueue.forceOpen('announcement');
                return;
            }
            if (kind === 'donation') {
                startupPromptQueue.forceOpen('donation');
                return;
            }
            if (kind === 'review') {
                const reviewAnnouncement = buildPromptTestReviewAnnouncement(desktopInstallSource);
                if (!reviewAnnouncement) return;
                setTestAnnouncement(reviewAnnouncement);
                startupPromptQueue.forceOpen('announcement');
                return;
            }
            const openUpdateTest = async () => {
                let currentVersion = 'this build';
                try {
                    const { getVersion } = await import('@tauri-apps/api/app');
                    currentVersion = await getVersion();
                } catch {
                    currentVersion = 'this build';
                }
                if (disposed) return;
                const updateTarget = getDesktopUpdateTarget(desktopInstallSource);
                setUpdateReminderInfo({
                    currentVersion,
                    latestVersion: '99.99.99',
                    latestReleasedAt: new Date().toISOString(),
                    releaseUrl: updateTarget.url,
                    actionLabel: updateTarget.label,
                    testOnly: true,
                });
                startupPromptQueue.forceOpen('update-reminder');
            };
            void openUpdateTest();
        });
        return () => {
            disposed = true;
            unsubscribe();
        };
    }, [desktopInstallSource, startupPromptQueue]);

    useEffect(() => {
        if (sandboxMode || import.meta.env.MODE === 'test' || import.meta.env.VITEST || process.env.NODE_ENV === 'test') return;
        if (localPromptActivityRecordedRef.current || !hasHydratedSettings || isLoading) return;
        localPromptActivityRecordedRef.current = true;
        try {
            recordLocalPromptActivity();
        } catch (error) {
            void logError(error, { scope: 'prompt-state', step: 'recordActivity' });
        }
    }, [hasHydratedSettings, isLoading]);

    useEffect(() => {
        if (sandboxMode || import.meta.env.MODE === 'test' || import.meta.env.VITEST || process.env.NODE_ENV === 'test') return;
        let cancelled = false;
        getInstallSourceOrFallback('unknown')
            .then((installSource) => {
                if (cancelled) return;
                const normalized = normalizeInstallSource(installSource);
                setDesktopInstallSource(normalized);
            })
            .catch((error) => {
                if (!cancelled) {
                    setDesktopInstallSource('unknown');
                }
                void logError(error, { scope: 'prompt-state', step: 'resolveDonationInstallSource' });
            });
        return () => {
            cancelled = true;
        };
    }, [sandboxMode]);

    const LoadingFallback = ({ view }: { view: string }) => {
        useEffect(() => {
            if (view !== 'settings') return;
            markSettingsOpenTrace('app-suspense-fallback-mounted');
        }, [view]);

        return (
            <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
                <div className="w-full max-w-md space-y-3">
                    <div className="h-4 w-2/3 rounded bg-muted/60 animate-pulse" />
                    <div className="h-4 w-5/6 rounded bg-muted/50 animate-pulse" />
                    <div className="h-4 w-1/2 rounded bg-muted/40 animate-pulse" />
                </div>
            </div>
        );
    };

    useEffect(() => {
        return subscribeNavigateEvent(({ view }) => {
            handleViewChange(view);
        });
    }, [handleViewChange]);

    useEffect(() => {
        if (sandboxMode) return;
        return subscribeDesktopOnboardingEvent(() => {
            resumeDesktopOnboarding();
        });
    }, [resumeDesktopOnboarding, sandboxMode]);

    return (
        <ErrorBoundary>
            <KeybindingProvider currentView={currentView} onNavigate={handleViewChange} onNavigateHistory={handleNavigateHistory}>
                <Layout
                    currentView={currentView}
                    contentView={renderedView}
                    onViewChange={handleViewChange}
                    onOpenSyncSettings={openSyncSettings}
                >
                    <PersistenceFailureBanner loadFinished={hasHydratedSettings} />
                    <Suspense
                        fallback={(
                            <LoadingFallback view={activeView} />
                        )}
                    >
                        {isLoading ? (
                            <LoadingFallback view={activeView} />
                        ) : (
                            <>
                                {renderView()}
                                <RendererNavigationProbe view={renderedView} trace={navigationTrace} />
                                <StartupReadyProbe ready={startupDataReady} />
                            </>
                        )}
                    </Suspense>
                    <GlobalSearch
                        onNavigate={handleSearchNavigate}
                    defaultIncludeCompleted={currentView === 'history' || currentView === 'done' || currentView === 'archived'}
                    />
                    <QuickAddModal />
                    {confirmModal}
                    <CloseBehaviorModal
                        isOpen={closePromptOpen}
                        title={translateOrFallback('settings.closeBehaviorPromptTitle', 'Close Mindwtr?')}
                        description={translateOrFallback(
                            'settings.closeBehaviorPromptBody',
                            'Do you want Mindwtr to stay running in the tray or quit completely?'
                        )}
                        rememberLabel={translateOrFallback('settings.closeBehaviorRemember', "Don't ask again")}
                        stayLabel={translateOrFallback('settings.closeBehaviorTray', 'Keep running in tray')}
                        quitLabel={translateOrFallback('settings.closeBehaviorQuit', 'Quit the app')}
                        cancelLabel={translateOrFallback('common.cancel', 'Cancel')}
                        remember={closePromptRemember}
                        onRememberChange={setClosePromptRememberValue}
                        onCancel={() => {
                            setClosePromptOpenValue(false);
                        }}
                        onStay={() => {
                            const apply = async () => {
                                if (closePromptRememberRef.current) {
                                    await persistCloseBehavior('tray');
                                }
                                setClosePromptOpenValue(false);


                                await hideMainWindowToTray();
                            };
                            apply().catch((error) => {
                                setClosePromptOpenValue(false);
                                void logError(error, { scope: 'app', step: 'close-tray' });
                            });
                        }}
                        onQuit={() => {
                            const apply = async () => {
                                if (closePromptRememberRef.current) {
                                    await persistCloseBehavior('quit');
                                }
                                setClosePromptOpenValue(false);
                                await quitApp();
                            };
                            apply().catch((error) => {
                                setClosePromptOpenValue(false);
                                void logError(error, { scope: 'app', step: 'close-quit' });
                            });
                        }}
                    />
                    <DesktopOnboardingFlow
                        isOpen={desktopOnboardingOpen}
                        busy={desktopOnboardingBusy}
                        error={desktopOnboardingError}
                        onOpenSync={() => openSettingsPage('sync')}
                        onOpenImport={() => openSettingsPage('data')}
                        onStartFresh={handleStartFreshOnboarding}
                        onSkip={dismissDesktopOnboarding}
                    />
                    <StartupPromptModal
                        openId={startupPromptOpenId}
                        blocked={startupPromptsBlocked}
                        prompts={startupPrompts}
                    />
                    <CalendarOpenTaskModal controller={taskLinkController} readOnly={taskLinkController.openTask?.status === 'archived'} />
                    {externalSyncChange && (
                        <Dialog
                            onClose={() => !resolvingExternalSync && setExternalSyncChange(null)}
                            labelledBy="external-sync-change-title"
                            placement="top"
                            overlayClassName="pt-[20vh]"
                            panelClassName="max-w-lg max-h-[70vh]"
                        >
                            <DialogBody className="px-4 py-3 border-b">
                                <h3 id="external-sync-change-title" className="font-semibold">
                                    {translateOrFallback('settings.externalSyncChangeTitle', 'External sync change detected')}
                                </h3>
                                <p className="text-xs text-muted-foreground mt-1">
                                    {translateOrFallback(
                                        'settings.externalSyncChangeBody',
                                        'The sync file changed while local edits were pending. Choose how to continue.'
                                    )}
                                </p>
                                <p className="text-xs text-muted-foreground mt-2">
                                    {translateOrFallback('settings.lastSync', 'Last sync')}: {externalSyncChange.lastSyncAt || translateOrFallback('settings.lastSyncNever', 'Never')}
                                </p>
                                <dl className="text-sm mt-3 space-y-2">
                                    <div>
                                        <dt className="font-medium">{t('settings.useExternal')}</dt>
                                        <dd id="external-sync-use-external-effect" className="text-muted-foreground">
                                            {t('settings.externalSyncUseExternalEffect')}
                                            {describeExternalSyncRemoval('settings.externalSyncUseExternalDeletes', externalSyncChange.onlyHere)}
                                        </dd>
                                    </div>
                                    <div>
                                        <dt className="font-medium">{t('settings.mergeChanges')}</dt>
                                        <dd id="external-sync-merge-effect" className="text-muted-foreground">
                                            {t('settings.externalSyncMergeEffect')}
                                        </dd>
                                    </div>
                                    <div>
                                        <dt className="font-medium">{t('settings.keepLocal')}</dt>
                                        <dd id="external-sync-keep-local-effect" className="text-muted-foreground">
                                            {t('settings.externalSyncKeepLocalEffect')}
                                            {describeExternalSyncRemoval('settings.externalSyncKeepLocalRemoves', externalSyncChange.onlyInFile)}
                                        </dd>
                                    </div>
                                    <div>
                                        <dt className="font-medium">{t('common.reviewLater')}</dt>
                                        <dd id="external-sync-review-later-effect" className="text-muted-foreground">
                                            {t('settings.externalSyncReviewLaterEffect')}
                                        </dd>
                                    </div>
                                </dl>
                            </DialogBody>
                            <DialogFooter className="p-4 flex flex-wrap justify-end gap-2">
                                <button
                                    type="button"
                                    onClick={() => setExternalSyncChange(null)}
                                    aria-describedby="external-sync-review-later-effect"
                                    disabled={resolvingExternalSync}
                                    className="px-3 py-1.5 rounded-md text-sm bg-muted hover:bg-muted/80 disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                    {translateOrFallback('common.reviewLater', 'Review later')}
                                </button>
                                <button
                                    type="button"
                                    onClick={() => resolveExternalSync('use-external')}
                                    aria-describedby="external-sync-use-external-effect"
                                    disabled={resolvingExternalSync}
                                    className="px-3 py-1.5 rounded-md text-sm bg-muted hover:bg-muted/80 disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                    {translateOrFallback('settings.useExternal', 'Use the sync file')}
                                </button>
                                <button
                                    type="button"
                                    onClick={() => resolveExternalSync('keep-local')}
                                    aria-describedby="external-sync-keep-local-effect"
                                    disabled={resolvingExternalSync}
                                    className="px-3 py-1.5 rounded-md text-sm bg-secondary text-secondary-foreground hover:bg-secondary/90 disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                    {translateOrFallback('settings.keepLocal', "Keep this computer's data")}
                                </button>
                                <button
                                    type="button"
                                    onClick={() => resolveExternalSync('merge')}
                                    aria-describedby="external-sync-merge-effect"
                                    disabled={resolvingExternalSync}
                                    className="px-3 py-1.5 rounded-md text-sm bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                    {translateOrFallback('settings.mergeChanges', 'Merge')}
                                </button>
                            </DialogFooter>
                        </Dialog>
                    )}
                </Layout>
            </KeybindingProvider>
        </ErrorBoundary>
    );
}

export default App;
