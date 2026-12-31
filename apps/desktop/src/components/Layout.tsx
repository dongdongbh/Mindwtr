import { isSidebarRowHidden } from '../lib/sidebar-views';
import { getSyncRefusalText } from '../lib/sync-refusal-text';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import {
    Calendar,
    GanttChartSquare,
    Kanban,
    Tag,
    CheckCircle2,
    ChevronDown,
    Folder,
    Settings,
    Target,
    Search,
    ChevronsLeft,
    ChevronsRight,
    Trash2,
    History as HistoryIcon,
    BookOpen,
    AlertCircle,
    AlertTriangle,
    Plus,
    RefreshCw,
    type LucideIcon,
} from 'lucide-react';
import { cn } from '../lib/utils';
import { isSandboxMode, shallow, useTaskStore, resolveFeatureFlags, safeFormatDate, tFallback, formatTaskMovedMessage, isSyncFileLockUnavailableError, moveTaskWithUndo } from '@mindwtr/core';
import type { StoreActionResult, TaskStatus, TaskStatusMoveSnapshot } from '@mindwtr/core';
import { settleUndo, showUndoToast } from '../lib/undo-registry';
import { undoTaskCompletion } from '../lib/undo-task-completion';
import { statusMoveRedoPlan, undoTaskStatusMoveOrReport } from '../lib/undo-task-status-move';
import { useLanguage } from '../contexts/language-context';
import { useUiStore } from '../store/ui-store';
import { useObsidianStore } from '../store/obsidian-store';
import { reportError } from '../lib/report-error';
import { showSyncErrorToast } from '../lib/sync-error-toast';
import { ToastHost } from './ToastHost';
import { openProjectNextActionPrompt, ProjectNextActionPromptHost } from './Task/ProjectNextActionPromptHost';
import { areaFilterSelectionToFilters, isAreaFilterSelectionActive, isTaskVisibleInInbox, resolveAreaFilterSelection, type AreaFilterSelection } from '@mindwtr/core';
import { SyncService } from '../lib/sync-service';
import { SidebarAreaFilter } from './ui/SidebarAreaFilter';
import { SidebarAreaSection } from './ui/SidebarAreaSection';
import {
    buildAreaOptions,
    describeAreaSelection,
    isAreasSectionFolded,
    storeAreasSectionFold,
    type AreaFilterLabels,
} from '../lib/area-selection';
import { SidebarWorkspaceSwitcher } from './workspaces/SidebarWorkspaceSwitcher';
import { getCalendarTaskDragTaskId, hasCalendarTaskDragData } from '../lib/calendar-task-drag';
import { stageCalendarDropLanding } from '../lib/calendar-view-params';
import { SandboxBanner } from './sandbox/SandboxBanner';
import { TaskEditorPane } from './Task/TaskEditorPane';
import { TaskEditorPaneContext } from './Task/task-editor-pane-context';
import { taskEditorPaneFits } from './Task/task-editor-pane-layout';
import { getWorkspaceCache } from '../lib/workspace-cache';
import { TASK_STATUS_ICONS } from '../lib/task-status-icons';
import { dismissCleartextSyncWarning, getCleartextSyncDestination, isCleartextSyncDismissed } from '../lib/cleartext-sync-warning';

interface LayoutProps {
    children: React.ReactNode;
    currentView: string;
    contentView?: string;
    onViewChange: (view: string) => void;
    onOpenSyncSettings?: () => void;
}

type SidebarSyncIndicatorState = 'syncing' | 'offline' | 'error' | 'conflict' | 'never' | 'old' | 'stale' | 'fresh';

function SidebarSyncIndicator({
    state,
    collapsed,
}: {
    state: SidebarSyncIndicatorState;
    collapsed: boolean;
}) {
    const dataAttrs = collapsed
        ? { 'data-sidebar-collapsed-sync-indicator': '', 'data-sidebar-sync-state': state }
        : { 'data-sidebar-sync-dot': '', 'data-sidebar-sync-state': state };

    if (state === 'error' || state === 'old') {
        return (
            <AlertCircle
                className={cn(
                    'shrink-0 text-destructive',
                    collapsed
                        ? 'pointer-events-none absolute right-1 top-1 h-3 w-3 rounded-full bg-card'
                        : 'h-3 w-3',
                )}
                aria-hidden="true"
                {...dataAttrs}
            />
        );
    }

    if (state === 'conflict' || state === 'stale') {
        return (
            <AlertTriangle
                className={cn(
                    'shrink-0 text-warning',
                    collapsed
                        ? 'pointer-events-none absolute right-1 top-1 h-3 w-3 rounded-sm bg-card'
                        : 'h-3 w-3',
                )}
                aria-hidden="true"
                {...dataAttrs}
            />
        );
    }

    if (state === 'offline' || state === 'never') {
        return (
            <span
                className={cn(
                    'h-2 w-2 shrink-0 rounded-full border-2 bg-card',
                    state === 'offline' ? 'border-muted-foreground' : 'border-muted-foreground/60',
                    collapsed && 'pointer-events-none absolute right-1.5 top-1.5 ring-2 ring-card',
                )}
                aria-hidden="true"
                {...dataAttrs}
            />
        );
    }

    return (
        <span
            className={cn(
                'h-2 w-2 shrink-0 rounded-full',
                state === 'syncing' ? 'bg-info animate-pulse' : 'bg-success',
                collapsed && 'pointer-events-none absolute right-1.5 top-1.5 ring-2 ring-card',
            )}
            aria-hidden="true"
            {...dataAttrs}
        />
    );
}

type NavItem = {
    id: string;
    labelKey?: string;
    fallbackLabel?: string;
    icon: LucideIcon;
    count?: number;
    tone?: 'primary' | 'normal' | 'recessed';
    activeIds?: string[];
};

type NavSection = {
    key: string;
    label: string;
    items: NavItem[];
};


const TASK_DRAG_IDLE_MS = 1_000;


const NAV_DROP_STATUSES: Record<string, TaskStatus> = {
    inbox: 'inbox',
    next: 'next',
    someday: 'someday',
    waiting: 'waiting',
    reference: 'reference',

    history: 'done',
};
const SECTION_COLLAPSE_STORAGE_KEY = 'mindwtr:sidebar:collapsedSections';
const DEFAULT_COLLAPSED_SECTION_KEYS = ['secondary'];

function createDefaultCollapsedSections(): Set<string> {
    return new Set(DEFAULT_COLLAPSED_SECTION_KEYS);
}

function loadCollapsedSections(): Set<string> {
    if (typeof window === 'undefined') return new Set();
    try {
        const raw = getWorkspaceCache()?.getItem(SECTION_COLLAPSE_STORAGE_KEY);
        if (!raw) return createDefaultCollapsedSections();
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return createDefaultCollapsedSections();
        const stored = new Set(parsed.filter((v): v is string => typeof v === 'string'));


        if (stored.has('archive')) stored.add('secondary');
        return stored;
    } catch {
        return createDefaultCollapsedSections();
    }
}

function saveCollapsedSections(keys: Set<string>) {
    if (typeof window === 'undefined') return;
    try {
        getWorkspaceCache()?.setItem(SECTION_COLLAPSE_STORAGE_KEY, JSON.stringify(Array.from(keys)));
    } catch {

    }
}

export function Layout({
    children,
    currentView,
    contentView = currentView,
    onViewChange,
    onOpenSyncSettings,
}: LayoutProps) {
    const sandboxMode = isSandboxMode();
    const { tasks, projects, areas, settings, updateSettings, error, setError } = useTaskStore((state) => ({
        tasks: state.tasks,
        projects: state.projects,
        areas: state.areas,
        settings: state.settings,
        updateSettings: state.updateSettings,
        error: state.error,
        setError: state.setError,
    }), shallow);
    const { t } = useLanguage();
    const userSidebarCollapsed = settings?.sidebarCollapsed ?? false;
    const [compactViewport, setCompactViewport] = useState(() => (
        typeof window !== 'undefined'
        && typeof window.matchMedia === 'function'
        && window.matchMedia('(max-width: 1023px)').matches
    ));
    const isCollapsed = userSidebarCollapsed || compactViewport;
    const calendarDragNavTimeoutRef = useRef<number | null>(null);
    const isFocusMode = useUiStore((state) => state.isFocusMode);
    const editorContentRef = useRef<HTMLDivElement | null>(null);
    const [editorPaneFits, setEditorPaneFits] = useState(false);
    useEffect(() => {
        const element = editorContentRef.current;
        if (!element) return;
        const update = () => setEditorPaneFits(taskEditorPaneFits(element.clientWidth, contentView));
        update();
        if (typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(update);
        observer.observe(element);
        return () => observer.disconnect();
    }, [contentView]);
    const editorPaneAvailable = editorPaneFits && settings?.gtd?.taskEditor?.presentation !== 'modal';
    const hiddenSidebarViews = useUiStore((state) => state.hiddenSidebarViews);
    const shownOptInSidebarViews = useUiStore((state) => state.shownOptInSidebarViews);
    const showToast = useUiStore((state) => state.showToast);
    const isObsidianEnabled = useObsidianStore((state) => state.config.enabled);

    const isTimelineEnabled = resolveFeatureFlags(settings).timeline;
    const [syncStatus, setSyncStatus] = useState(() => SyncService.getSyncStatus());
    const [isManualSyncing, setIsManualSyncing] = useState(false);
    const [isOnline, setIsOnline] = useState(() => (typeof navigator !== 'undefined' ? navigator.onLine : true));
    const [cleartextSyncWarning, setCleartextSyncWarning] = useState<{ destination: string; message: string } | null>(null);
    const dismissedCleartextDestinations = useRef(new Set<string>());
    const searchShortcutHint = useMemo(() => (
        typeof navigator !== 'undefined' && /mac/i.test(navigator.platform) ? '⌘K' : 'Ctrl+K'
    ), []);
    const lastSyncAt = settings?.lastSyncAt;
    const lastSyncStatus = settings?.lastSyncStatus;
    const persistedLastSyncError = settings?.lastSyncError?.trim();
    const lastSyncError = persistedLastSyncError && isSyncFileLockUnavailableError(persistedLastSyncError)
        ? tFallback(
            t,
            'settings.syncFileLockUnavailable',
            'Mindwtr cannot safely lock this File Sync location. Re-select the folder, restart or update Mindwtr, or use WebDAV.',
        )
        : getSyncRefusalText(persistedLastSyncError, t) ?? persistedLastSyncError;
    const lastSyncStats = settings?.lastSyncStats;


    const getSyncFreshnessBucket = useCallback((syncAt: string | undefined): 'fresh' | 'stale' | 'old' | 'none' => {
        if (!syncAt) return 'none';
        const ageMs = Math.max(0, Date.now() - Date.parse(syncAt));
        if (ageMs > 2 * 60 * 60 * 1000) return 'old';
        if (ageMs > 30 * 60 * 1000) return 'stale';
        return 'fresh';
    }, []);
    const [syncFreshness, setSyncFreshness] = useState(() => getSyncFreshnessBucket(lastSyncAt));
    const lastSyncAtRef = useRef(lastSyncAt);
    const shownConflictToastKeyRef = useRef<string | null>(null);
    const initialSyncResultAtRef = useRef(syncStatus.lastResultAt);
    lastSyncAtRef.current = lastSyncAt;
    useEffect(() => {
        setSyncFreshness(getSyncFreshnessBucket(lastSyncAt));
        const timer = setInterval(() => {
            setSyncFreshness(getSyncFreshnessBucket(lastSyncAtRef.current));
        }, 60_000);
        return () => clearInterval(timer);
    }, [lastSyncAt, getSyncFreshnessBucket]);

    const syncConflictNotice = tFallback(t,
        'settings.syncConflictNotice',
        'Sync conflict resolved with last-write-wins. Open sync settings to review the details.'
    );
    const syncConflictToastKey = useMemo(() => {
        if (lastSyncStatus !== 'conflict') return null;
        if (!lastSyncStats) return `${lastSyncAt ?? 'unknown'}:${lastSyncStatus}`;
        const conflictEntities = [
            ['tasks', lastSyncStats.tasks],
            ['projects', lastSyncStats.projects],
            ['sections', lastSyncStats.sections],
            ['areas', lastSyncStats.areas],
        ] as const;
        const countParts = conflictEntities.map(([name, stats]) => `${name}:${stats.conflicts || 0}`);
        const conflictIds = conflictEntities
            .flatMap(([, stats]) => stats.conflictIds || [])
            .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
            .sort();
        const conflictSamples = conflictEntities
            .flatMap(([name, stats]) => (stats.conflictSamples || []).map((sample) => [
                name,
                sample.id,
                sample.winner,
                (sample.reasons || []).join('+'),
                sample.localComparableHash,
                sample.incomingComparableHash,
            ].join(':')))
            .sort();
        return `${countParts.join('|')}:ids:${conflictIds.join(',')}:samples:${conflictSamples.join(',')}`;
    }, [lastSyncAt, lastSyncStats, lastSyncStatus]);
    useEffect(() => {


        if (syncStatus.backend === null || syncStatus.backend === 'off') return;

        if (syncStatus.inFlight || syncStatus.lastResult !== 'success'
            || syncStatus.lastResultAt === initialSyncResultAtRef.current) return;
        if (lastSyncStatus !== 'conflict' || !syncConflictToastKey) return;
        if (shownConflictToastKeyRef.current === syncConflictToastKey) return;
        shownConflictToastKeyRef.current = syncConflictToastKey;
        showToast(syncConflictNotice, 'info', 6000);
    }, [lastSyncStatus, showToast, syncConflictNotice, syncConflictToastKey,
        syncStatus.backend, syncStatus.inFlight, syncStatus.lastResult, syncStatus.lastResultAt]);


    const syncBusy = syncStatus.inFlight || syncStatus.queued;


    const syncOff = sandboxMode || syncStatus.backend === 'off';
    const syncIndicatorState: SidebarSyncIndicatorState = syncBusy
        ? 'syncing'
        : !isOnline
            ? 'offline'
            : lastSyncStatus === 'error'
                ? 'error'
                : lastSyncStatus === 'conflict'
                    ? 'conflict'
                    : syncFreshness === 'none'
                        ? 'never'
                        : syncFreshness;
    const canHideSyncTime = isOnline && syncFreshness !== 'none' && lastSyncStatus !== 'error' && lastSyncStatus !== 'conflict';
    const fullSyncTimestamp = lastSyncAt ? safeFormatDate(lastSyncAt, 'PPpp', lastSyncAt) : t('settings.lastSyncNever');
    const syncTooltip = !isOnline
        ? (tFallback(t, 'common.offline', 'Offline'))
        : lastSyncStatus === 'error' && lastSyncError
            ? `${tFallback(t, 'settings.lastSyncError', 'Sync failed')}: ${lastSyncError}\n${tFallback(t, 'settings.lastSync', 'Last sync')}: ${fullSyncTimestamp}`
            : lastSyncStatus === 'conflict'
                ? `${tFallback(t, 'settings.lastSyncConflict', 'Conflicts resolved')}\n${syncConflictNotice}\n${tFallback(t, 'settings.lastSync', 'Last sync')}: ${fullSyncTimestamp}`
            : `${tFallback(t, 'settings.lastSync', 'Last sync')}: ${fullSyncTimestamp}`;
    const syncStatusLabel = syncBusy
        ? tFallback(t, 'settings.syncing', 'Syncing...')
        : !isOnline
            ? tFallback(t, 'common.offline', 'Offline')
            : lastSyncStatus === 'error'
                ? tFallback(t, 'settings.lastSyncError', 'Sync failed')
                : lastSyncStatus === 'conflict'
                    ? tFallback(t, 'settings.lastSyncConflict', 'Conflicts resolved')
                    : syncFreshness === 'old'
                        ? tFallback(t, 'settings.syncStatusOld', 'Old')
                        : syncFreshness === 'stale'
                            ? tFallback(t, 'settings.syncStatusStale', 'Stale')
                            : syncFreshness === 'fresh'
                                ? tFallback(t, 'settings.syncStatusFresh', 'Fresh')
                                : tFallback(t, 'settings.syncStatusNever', 'Not synced');
    const syncStatusDescription = syncTooltip === syncStatusLabel
        || syncTooltip.startsWith(`${syncStatusLabel}:`)
        || syncTooltip.startsWith(`${syncStatusLabel}\n`)
        ? syncTooltip
        : `${syncStatusLabel}. ${syncTooltip}`;
    const syncNowLabel = tFallback(t, 'settings.syncNow', 'Sync now');
    const manualSyncBusy = syncBusy || isManualSyncing;
    const compactSyncTimeLabel = lastSyncAt
        ? safeFormatDate(lastSyncAt, 'p', lastSyncAt)
        : tFallback(t, 'settings.lastSyncNever', 'Never');
    const dismissLabel = t('common.dismiss');
    const dismissText = dismissLabel && dismissLabel !== 'common.dismiss' ? dismissLabel : 'Dismiss';
    const projectMap = useMemo(() => new Map(projects.map((project) => [project.id, project])), [projects]);
    const resolvedAreaFilter = useMemo(
        () => resolveAreaFilterSelection(settings?.filters, areas),
        [settings?.filters, areas],
    );
    const areaLabels = useMemo<AreaFilterLabels>(() => ({
        areas: t('areas.manage'),
        areaFilter: t('projects.areaFilter'),
        allAreas: t('projects.allAreas'),
        noArea: t('projects.noArea'),
        excluded: t('filters.excluded'),
        addToFilter: t('projects.areaFilterAdd'),
        exclude: t('projects.areaFilterExclude'),
        more: t('common.more'),
    }), [t]);
    const areaOptions = useMemo(
        () => buildAreaOptions([...areas].sort((a, b) => a.order - b.order), areaLabels.noArea),
        [areas, areaLabels.noArea],
    );
    const isAreaFilterActive = isAreaFilterSelectionActive(resolvedAreaFilter);
    const showsAreaSection = !isCollapsed && (areas.length > 0 || isAreaFilterActive);
    const inboxCount = useMemo(() => {
        let count = 0;
        for (const task of tasks) {
            if (task.status !== 'inbox') continue;
            if (!isTaskVisibleInInbox(task, { projectById: projectMap })) continue;
            count += 1;
        }
        return count;
    }, [tasks, projectMap]);
    const fullWidthViews = new Set([
        'board',
        'projects',
        'contexts',
        'obsidian',
        'settings',
    ]);
    const isFullWidthView = fullWidthViews.has(contentView);

    const navSections = useMemo<NavSection[]>(() => ([
        {
            key: 'focus',
            label: tFallback(t, 'nav.sectionFocus', 'Focus'),
            items: [
                { id: 'agenda', labelKey: 'nav.agenda', icon: Target, tone: 'primary' },
                { id: 'inbox', labelKey: 'nav.inbox', icon: TASK_STATUS_ICONS.inbox, count: inboxCount, tone: 'primary' },
                { id: 'review', labelKey: 'nav.review', icon: CheckCircle2 },
            ],
        },
        {
            key: 'lists',
            label: tFallback(t, 'nav.sectionLists', 'Lists'),
            items: [
                { id: 'projects', labelKey: 'nav.projects', icon: Folder, tone: 'primary' },
                { id: 'next', labelKey: 'nav.next', icon: TASK_STATUS_ICONS.next },
                { id: 'waiting', labelKey: 'nav.waiting', icon: TASK_STATUS_ICONS.waiting },
                { id: 'someday', labelKey: 'nav.someday', icon: TASK_STATUS_ICONS.someday },
            ],
        },
        {
            key: 'organize',
            label: tFallback(t, 'nav.sectionOrganize', 'Organize'),
            items: [
                { id: 'calendar', labelKey: 'nav.calendar', icon: Calendar },
                { id: 'contexts', labelKey: 'nav.contexts', icon: Tag },
                { id: 'reference', labelKey: 'nav.reference', icon: TASK_STATUS_ICONS.reference },
            ],
        },
        {
            key: 'secondary',
            label: tFallback(t, 'common.more', 'More'),
            items: [
                ...(isObsidianEnabled
                    ? [{ id: 'obsidian', labelKey: 'nav.obsidian', fallbackLabel: 'Obsidian', icon: BookOpen }]
                    : []),
                { id: 'board', labelKey: 'nav.board', icon: Kanban },
                ...(isTimelineEnabled
                    ? [{ id: 'timeline', labelKey: 'nav.timeline', fallbackLabel: 'Timeline', icon: GanttChartSquare }]
                    : []),
                {
                    id: 'history',
                    labelKey: 'nav.history',
                    fallbackLabel: 'History',
                    icon: HistoryIcon,
                    tone: 'recessed',
                    activeIds: ['done', 'archived'],
                },
                { id: 'trash', labelKey: 'nav.trash', icon: Trash2, tone: 'recessed' },
            ],
        },
    ] satisfies NavSection[])
        .map((section) => ({
            ...section,
            items: section.items.filter((item) => !isSidebarRowHidden(item.id, hiddenSidebarViews, shownOptInSidebarViews)),
        }))
        .filter((section) => section.items.length > 0), [hiddenSidebarViews, inboxCount, isObsidianEnabled, isTimelineEnabled, shownOptInSidebarViews, t]);

    const [collapsedSections, setCollapsedSections] = useState<Set<string>>(() => loadCollapsedSections());

    useEffect(() => {
        saveCollapsedSections(collapsedSections);
    }, [collapsedSections]);


    useEffect(() => {
        const activeSection = navSections.find((section) => section.items.some(
            (item) => item.id === currentView || item.activeIds?.includes(currentView),
        ));
        if (!activeSection) return;
        setCollapsedSections((prev) => {
            if (!prev.has(activeSection.key)) return prev;
            const next = new Set(prev);
            next.delete(activeSection.key);
            return next;
        });
    }, [currentView, navSections]);

    const toggleSection = useCallback((key: string) => {
        setCollapsedSections((prev) => {
            const next = new Set(prev);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
        });
    }, []);
    const areasFolded = isAreasSectionFolded(collapsedSections, areas.length);
    const toggleAreasSection = () => setCollapsedSections((previous) => storeAreasSectionFold(previous, !areasFolded));
    const clearCalendarDragNavTimeout = useCallback(() => {
        if (calendarDragNavTimeoutRef.current === null) return;
        window.clearTimeout(calendarDragNavTimeoutRef.current);
        calendarDragNavTimeoutRef.current = null;
    }, []);

    useEffect(() => clearCalendarDragNavTimeout, [clearCalendarDragNavTimeout]);


    const [taskDragActive, setTaskDragActive] = useState(false);
    const [dragOverNavId, setDragOverNavId] = useState<string | null>(null);


    const [dragOpenedSectionKey, setDragOpenedSectionKey] = useState<string | null>(null);

    useEffect(() => {


        let idleTimer: number | null = null;
        const endDrag = () => {
            if (idleTimer !== null) {
                window.clearTimeout(idleTimer);
                idleTimer = null;
            }
            setTaskDragActive(false);
            setDragOverNavId(null);
            setDragOpenedSectionKey(null);
        };
        const keepAlive = () => {
            if (idleTimer !== null) window.clearTimeout(idleTimer);
            idleTimer = window.setTimeout(endDrag, TASK_DRAG_IDLE_MS);
        };
        const handleDragStart = (event: globalThis.DragEvent) => {
            if (!hasCalendarTaskDragData(event.dataTransfer)) return;
            setTaskDragActive(true);
            keepAlive();
        };
        const handleDragOver = (event: globalThis.DragEvent) => {
            if (!hasCalendarTaskDragData(event.dataTransfer)) return;
            keepAlive();
        };


        document.addEventListener('dragstart', handleDragStart);
        document.addEventListener('dragover', handleDragOver, true);
        document.addEventListener('dragend', endDrag, true);
        document.addEventListener('drop', endDrag, true);
        return () => {
            if (idleTimer !== null) window.clearTimeout(idleTimer);
            document.removeEventListener('dragstart', handleDragStart);
            document.removeEventListener('dragover', handleDragOver, true);
            document.removeEventListener('dragend', endDrag, true);
            document.removeEventListener('drop', endDrag, true);
        };
    }, []);

    const handleNavDragEnter = useCallback((event: DragEvent<HTMLButtonElement>, navId: string) => {
        if (!hasCalendarTaskDragData(event.dataTransfer)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        setDragOverNavId(navId);


        if (navId !== 'calendar') return;
        if (currentView === 'calendar' || calendarDragNavTimeoutRef.current !== null) return;
        calendarDragNavTimeoutRef.current = window.setTimeout(() => {
            stageCalendarDropLanding();
            onViewChange('calendar');
            calendarDragNavTimeoutRef.current = null;
        }, 350);
    }, [currentView, onViewChange]);
    const handleNavDragOver = useCallback((event: DragEvent<HTMLButtonElement>) => {
        if (!hasCalendarTaskDragData(event.dataTransfer)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
    }, []);
    const handleNavDragLeave = useCallback((event: DragEvent<HTMLButtonElement>) => {
        const relatedTarget = event.relatedTarget;
        if (relatedTarget instanceof Node && event.currentTarget.contains(relatedTarget)) return;
        setDragOverNavId(null);
        clearCalendarDragNavTimeout();
    }, [clearCalendarDragNavTimeout]);
    const handleNavDrop = useCallback((event: DragEvent<HTMLButtonElement>, navId: string) => {
        if (!hasCalendarTaskDragData(event.dataTransfer)) return;
        event.preventDefault();
        setDragOverNavId(null);
        clearCalendarDragNavTimeout();

        if (navId === 'calendar') {
            if (currentView !== 'calendar') {
                stageCalendarDropLanding();
                onViewChange('calendar');
            }
            return;
        }

        const nextStatus = NAV_DROP_STATUSES[navId];
        const taskId = getCalendarTaskDragTaskId(event.dataTransfer);
        if (!nextStatus || !taskId) return;
        const task = useTaskStore.getState()._tasksById.get(taskId);
        if (!task || task.status === nextStatus) return;

        const previousStatus = task.status;
        const wasFocusedToday = task.isFocusedToday === true;
        const title = task.title;
        void Promise.resolve(nextStatus === 'done' ? useTaskStore.getState().moveTask(taskId, nextStatus) : moveTaskWithUndo(taskId, nextStatus))
            .then((result) => {
                const outcome = result as (StoreActionResult & { undo?: TaskStatusMoveSnapshot }) | undefined;
                if (outcome && outcome.success === false) {
                    throw new Error(outcome.error || 'Failed to change task status');
                }
                if (nextStatus === 'done') openProjectNextActionPrompt(taskId);
                showUndoToast(
                    formatTaskMovedMessage(t, title, nextStatus),
                    () => (nextStatus === 'done'
                        ? settleUndo(undoTaskCompletion(taskId, previousStatus, wasFocusedToday), 'Failed to undo task status change')
                        : undoTaskStatusMoveOrReport(taskId, outcome?.undo)),
                    t,
                    nextStatus === 'done'
                        ? { taskIds: [taskId], redo: () => useTaskStore.getState().moveTask(taskId, nextStatus) }
                        : statusMoveRedoPlan(taskId, nextStatus),
                );
            })
            .catch((error) => reportError('Failed to change task status', error));
    }, [clearCalendarDragNavTimeout, currentView, onViewChange, t]);

    const triggerSearch = () => {
        window.dispatchEvent(new CustomEvent('mindwtr:open-search'));
    };

    const triggerInboxCapture = () => {
        window.dispatchEvent(new CustomEvent('mindwtr:quick-add', {
            detail: { initialProps: { status: 'inbox' } },
        }));
    };
    const addTaskLabel = tFallback(t, 'nav.addTask', 'Add Task');
    const inboxLabel = tFallback(t, 'nav.inbox', 'Inbox');
    const inboxCaptureLabel = `${addTaskLabel} (${inboxLabel})`;
    const searchTitleLabel = tFallback(t, 'search.title', 'Search');
    const searchScopeLabel = tFallback(t, 'search.scopeHint', 'Tasks, projects, people');

    const savedSearches = settings?.savedSearches || [];

    const toggleSidebar = () => {
        updateSettings({ sidebarCollapsed: !userSidebarCollapsed }).catch((error) => reportError('Failed to update settings', error));
    };

    const handleManualSyncNow = useCallback(async () => {
        if (manualSyncBusy) return;
        setIsManualSyncing(true);
        try {
            const result = await SyncService.performSync({ manual: true });
            if (result.skipped === 'disabled') {
                showToast(tFallback(t, 'settings.syncTurnedOff', 'Sync is turned off'), 'info');
                return;
            }
            if (result.skipped === 'requeued') {
                showToast(tFallback(t, 'settings.syncRetryQueued', 'Local changes arrived during sync. Retry queued.'), 'info');
            } else if (
                result.success
                && !result.remoteWriteDeferred
                && result.fileAttachmentUploadBlocked === 'too-large'
            ) {
                showToast(tFallback(
                    t,
                    'settings.syncFileAttachmentTooLarge',
                    'Mindwtr kept the local attachment. File Sync can only sync attachments under 100 MB. Replace it with a smaller file or remove the attachment, then sync again.',
                ), 'info', 6000);
            } else if (result.success && result.remoteWriteDeferred) {
                showSyncErrorToast(result.error || settings?.lastSyncError || tFallback(t, 'settings.lastSyncError', 'Sync failed'));
            } else if (result.success && result.attachmentWriteDeferred) {
                showToast(tFallback(
                    t,
                    'settings.syncAttachmentWriteDeferred',
                    'Some attachment changes could not finish. Restore any missing local files or remove the affected attachments, then sync again.',
                ), 'info', 6000);
            } else if (result.success && result.fileSyncLockDeferred === 'busy') {
                showToast(tFallback(
                    t,
                    'settings.syncFileLockBusy',
                    'Another Mindwtr operation is using File Sync. Wait for it to finish; Mindwtr will retry automatically.',
                ), 'info', 6000);
            } else if (result.success && result.fileSyncLockDeferred === 'cleanup') {
                showToast(tFallback(
                    t,
                    'settings.syncFileLockCleanupDeferred',
                    'Sync completed, but Mindwtr could not release the File Sync lock. Restart Mindwtr before syncing again. No retry is needed.',
                ), 'info', 6000);
            } else if (result.fileSyncLockUnavailable) {
                showToast(tFallback(
                    t,
                    'settings.syncFileLockUnavailable',
                    'Mindwtr cannot safely lock this File Sync location. Re-select the folder, restart or update Mindwtr, or use WebDAV.',
                ), 'error', 6000);
            } else if (result.success && result.remoteFenceDeferred === 'busy') {
                showToast(tFallback(
                    t,
                    'settings.syncRemoteBusy',
                    'Another compatible Mindwtr device is updating this sync location. Wait for it to finish, then sync again.',
                ), 'info', 6000);
            } else if (result.success && result.remoteFenceDeferred === 'cleanup') {
                showToast(tFallback(
                    t,
                    'settings.syncRemoteCleanupDeferred',
                    'The sync operation completed. Mindwtr could not remove the temporary sync lock, but it expires automatically. No retry is needed.',
                ), 'info', 6000);
            } else if (result.success) {
                showToast(tFallback(t, 'settings.lastSyncSuccess', 'Sync completed'), 'success');
            } else {
                showSyncErrorToast(result.error || tFallback(t, 'settings.lastSyncError', 'Sync failed'));
            }
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            reportError('Sync failed', error, { toast: false });
            showSyncErrorToast(message);
        } finally {
            setIsManualSyncing(false);
        }
    }, [manualSyncBusy, showToast, t, settings?.lastSyncError]);

    useEffect(() => {
        if (areas.length === 0) return;


        const stored = settings?.filters;
        const next = areaFilterSelectionToFilters(resolvedAreaFilter);
        if (stored?.areaId === next.areaId
            && (stored?.areaIds ?? []).join('\0') === next.areaIds.join('\0')
            && (stored?.excludedAreaIds ?? []).join('\0') === next.excludedAreaIds.join('\0')) return;
        updateSettings({ filters: { ...(stored ?? {}), ...next } })
            .catch((error) => reportError('Failed to update area filter', error));
    }, [areas.length, resolvedAreaFilter, settings?.filters, updateSettings]);

    useEffect(() => {
        const handleOnline = () => setIsOnline(true);
        const handleOffline = () => setIsOnline(false);
        window.addEventListener('online', handleOnline);
        window.addEventListener('offline', handleOffline);
        return () => {
            window.removeEventListener('online', handleOnline);
            window.removeEventListener('offline', handleOffline);
        };
    }, []);


    const applyCleartextWarningFromConfiguration = useCallback((
        configuration: ReturnType<typeof SyncService.getLastKnownSyncSelection>['configuration'],
    ) => {
        if (!configuration) return;
        const destination = configuration.backend === 'webdav'
            ? getCleartextSyncDestination('webdav', configuration.webdav.url)
            : configuration.backend === 'cloud' && configuration.cloudProvider === 'selfhosted'
                ? getCleartextSyncDestination('cloud', configuration.cloud.url)
                : null;
        if (!destination || dismissedCleartextDestinations.current.has(destination) || isCleartextSyncDismissed(destination)) {
            setCleartextSyncWarning(null);
            return;
        }
        if (configuration.backend === 'webdav') {
            setCleartextSyncWarning({ destination, message: tFallback(t,
                'settings.cleartextSyncWarningWebdav',
                'WebDAV sync is using HTTP. Data is unencrypted; use it only on a trusted network.'
            ) });
            return;
        }
        if (configuration.backend === 'cloud') {
            setCleartextSyncWarning({ destination, message: tFallback(t,
                'settings.cleartextSyncWarningCloud',
                'Self-hosted sync is using HTTP. Data is unencrypted; use it only on a trusted network.'
            ) });
            return;
        }
        setCleartextSyncWarning(null);
    }, [t]);

    useEffect(() => {
        if (sandboxMode) return;
        void SyncService.refreshSyncBackendStatus();


        return SyncService.subscribeSyncStatus((status) => {
            setSyncStatus(status);
            applyCleartextWarningFromConfiguration(SyncService.getLastKnownSyncSelection().configuration);
        });
    }, [applyCleartextWarningFromConfiguration, sandboxMode]);

    useEffect(() => {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
        const mediaQuery = window.matchMedia('(max-width: 1023px)');
        const updateCompactViewport = () => setCompactViewport(mediaQuery.matches);
        updateCompactViewport();
        mediaQuery.addEventListener?.('change', updateCompactViewport);
        return () => mediaQuery.removeEventListener?.('change', updateCompactViewport);
    }, []);


    const refreshCleartextSyncWarning = useCallback(async () => {
        try {
            const configuration = await SyncService.getPersistedSyncConfigurationSnapshot();
            applyCleartextWarningFromConfiguration(configuration);
        } catch {
            setCleartextSyncWarning(null);
        }
    }, [applyCleartextWarningFromConfiguration]);

    useEffect(() => {
        if (sandboxMode) return;


        applyCleartextWarningFromConfiguration(SyncService.getLastKnownSyncSelection().configuration);
        void refreshCleartextSyncWarning();
        const handleStorage = () => void refreshCleartextSyncWarning();
        const handleFocus = () => void refreshCleartextSyncWarning();
        window.addEventListener('storage', handleStorage);
        window.addEventListener('focus', handleFocus);
        return () => {
            window.removeEventListener('storage', handleStorage);
            window.removeEventListener('focus', handleFocus);
        };
    }, [applyCleartextWarningFromConfiguration, refreshCleartextSyncWarning, sandboxMode]);

    const handleAreaFilterChange = (selection: AreaFilterSelection) => {
        updateSettings({ filters: { ...(settings?.filters ?? {}), ...areaFilterSelectionToFilters(selection) } })
            .catch((error) => reportError('Failed to update area filter', error));
    };


    const areaRows = {
        options: areaOptions,
        selection: resolvedAreaFilter,
        onChange: handleAreaFilterChange,
        labels: areaLabels,
        theme: settings?.theme,
    };

    return (
        <div className={cn(
            "flex h-screen overflow-hidden bg-background text-foreground",
            sandboxMode && "pt-10",
        )}>
            <SandboxBanner />
            <a
                href="#main-content"
                className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:px-3 focus:py-2 focus:rounded-md focus:bg-primary focus:text-primary-foreground"
            >
                {tFallback(t, 'accessibility.skipToContent', 'Skip to content')}
            </a>
            {             }
            {!isFocusMode && (
                <aside className={cn(
                    "border-r border-border bg-card flex flex-col",
                    isCollapsed ? "w-16 shrink-0 p-2" : "w-64 shrink-0 px-3 pt-5 pb-3"
                )}>
                <div className={cn(
                    "flex items-center gap-2 px-1.5 mb-6",
                    isCollapsed && "flex-col justify-center"
                )}>
                    {!isCollapsed && (
                        <img
                            src="/logo.png"
                            alt=""
                            className="w-7 h-7 rounded-md"
                        />
                    )}
                    {!isCollapsed && <h1 className="text-base font-semibold tracking-tight">{t('app.name')}</h1>}
                    <div className={cn("ml-auto flex items-center gap-1", isCollapsed && "ml-0 flex-col")}>
                        <button
                            onClick={toggleSidebar}
                            className={cn(
                                "inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
                                compactViewport && "hidden"
                            )}
                            title={t('keybindings.toggleSidebar')}
                            aria-label={t('keybindings.toggleSidebar')}
                        >
                            {isCollapsed ? <ChevronsRight className="w-4 h-4" /> : <ChevronsLeft className="w-4 h-4" />}
                        </button>
                    </div>
                </div>

                {                   }
                <button
                    onClick={triggerSearch}
                    className={cn(
                        "w-full flex items-center gap-2.5 px-2.5 py-2 mb-4 rounded-md border border-border bg-background/60 text-[13px] font-medium text-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-primary/40",
                        isCollapsed && "justify-center px-2"
                    )}
                    title={`${searchTitleLabel} (${searchShortcutHint})`}
                    aria-label={searchTitleLabel}
                >
                    <Search className="w-3.5 h-3.5 text-primary" />
                    {!isCollapsed && (
                        <>
                            <span className="flex min-w-0 flex-1 flex-col text-left leading-tight">
                                <span>{searchTitleLabel}</span>
                                <span className="truncate text-[11px] font-normal text-muted-foreground">{searchScopeLabel}</span>
                            </span>
                            <span className="rounded border border-border bg-muted/35 px-1.5 py-0.5 text-[10px] text-muted-foreground">{searchShortcutHint}</span>
                        </>
                    )}
                </button>

                <button
                    onClick={triggerInboxCapture}
                    className={cn(
                        "w-full flex h-9 items-center gap-2.5 px-2.5 mb-3 rounded-md border border-primary/40 bg-primary/5 text-sm font-semibold text-primary transition-colors hover:bg-primary/10 hover:border-primary/60 focus-visible:ring-2 focus-visible:ring-primary/40",
                        isCollapsed && "h-10 justify-center px-2"
                    )}
                    title={inboxCaptureLabel}
                    aria-label={inboxCaptureLabel}
                >
                    <Plus className="w-4 h-4" />
                    {!isCollapsed && (
                        <span className="flex-1 text-left">{addTaskLabel}</span>
                    )}
                </button>

                {isCollapsed && (
                    <div className="mb-5 flex flex-col items-center" data-sidebar-area-filter>
                        <SidebarAreaFilter {...areaRows} />
                    </div>
                )}
                {(isCollapsed || showsAreaSection) && (
                    <span className="sr-only" role="status" data-sidebar-area-status>
                        {`${areaLabels.areaFilter}: ${describeAreaSelection(resolvedAreaFilter, areaOptions, areaLabels)}`}
                    </span>
                )}

                <div
                    className={cn(
                        "scroll-edge-shadows flex-1 min-h-0 overflow-y-auto pb-2",
                        isCollapsed ? "-mx-2 px-2" : "-mx-3 px-3",
                        showsAreaSection && isAreaFilterActive && "scroll-py-9"
                    )}
                    data-sidebar-scroll
                >
                    {savedSearches.length > 0 && (
                        <div className="mb-2">
                            {!isCollapsed && (
                                <div className="px-2 text-sm font-semibold text-foreground">
                                    {t('search.savedSearches')}
                                </div>
                            )}
                            {savedSearches.map((search) => (
                                <button
                                    key={search.id}
                                    onClick={() => onViewChange(`savedSearch:${search.id}`)}
                                    className={cn(
                                        "w-full flex h-nav-row items-center gap-2.5 rounded-md px-2.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-inset",
                                        currentView === `savedSearch:${search.id}`
                                            ? "bg-primary/5 text-primary"
                                            : "hover:bg-accent text-muted-foreground",
                                        isCollapsed && "justify-center px-2"
                                    )}
                                    title={search.name}
                                >
                                    <Search className="w-4 h-4" />
                                    {!isCollapsed && <span className="truncate">{search.name}</span>}
                                </button>
                            ))}
                        </div>
                    )}

                    <nav className="contents space-y-[calc(var(--section-gap)/2)]" data-sidebar-nav>
                        {navSections.map((section) => {
                            const isSectionCollapsed = !isCollapsed && collapsedSections.has(section.key) && dragOpenedSectionKey !== section.key;
                            const sectionId = `sidebar-section-${section.key}`;
                            return (
                            <Fragment key={section.key}>
                            <div data-sidebar-section>
                                {!isCollapsed && (
                                    <button
                                        type="button"
                                        onClick={() => toggleSection(section.key)}
                                        onDragEnter={(event) => {
                                            if (!hasCalendarTaskDragData(event.dataTransfer)) return;
                                            if (section.items.some((item) => item.id === 'calendar' || NAV_DROP_STATUSES[item.id] !== undefined)) {
                                                setDragOpenedSectionKey(section.key);
                                            }
                                        }}
                                        aria-expanded={!isSectionCollapsed}
                                        aria-controls={sectionId}
                                        data-sidebar-section-toggle
                                        className="group w-full flex h-7 items-center gap-1 rounded-md px-2.5 text-sm font-semibold text-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 cursor-pointer"
                                    >
                                        <ChevronDown
                                            className={cn(
                                                "w-3 h-3 transition-transform duration-150 opacity-70",
                                                isSectionCollapsed && "-rotate-90"
                                            )}
                                        />
                                        <span>{section.label}</span>
                                    </button>
                                )}
                                <div
                                    id={sectionId}
                                    hidden={isSectionCollapsed}
                                    className={isSectionCollapsed ? "hidden" : undefined}
                                >
                                {section.items.map((item) => {
                                    const itemLabel = item.labelKey ? tFallback(t, item.labelKey, item.fallbackLabel ?? item.id) : (item.fallbackLabel ?? item.id);
                                    const isActiveItem = currentView === item.id || item.activeIds?.includes(currentView) === true;
                                    const isDropTarget = item.id === 'calendar' || NAV_DROP_STATUSES[item.id] !== undefined;
                                    const tone = item.tone ?? 'normal';
                                    const inactiveItemClass = tone === 'primary'
                                        ? 'text-foreground hover:bg-accent/80 hover:text-foreground'
                                        : tone === 'recessed'
                                            ? 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'
                                            : 'text-muted-foreground hover:bg-accent/70 hover:text-foreground';
                                    const inactiveIconClass = tone === 'primary'
                                        ? 'text-primary/80'
                                        : tone === 'recessed'
                                            ? 'text-muted-foreground'
                                            : 'text-muted-foreground';
                                    const itemWeightClass = isActiveItem
                                        ? 'font-medium'
                                        : tone === 'primary'
                                            ? 'font-semibold'
                                            : tone === 'recessed'
                                                ? 'font-normal'
                                                : 'font-medium';
                                    return (
                                    <button
                                        key={item.id}
                                        onClick={() => onViewChange(item.id)}
                                        onDragEnter={isDropTarget ? (event) => handleNavDragEnter(event, item.id) : undefined}
                                        onDragOver={isDropTarget ? handleNavDragOver : undefined}
                                        onDragLeave={isDropTarget ? handleNavDragLeave : undefined}
                                        onDrop={isDropTarget ? (event) => handleNavDrop(event, item.id) : undefined}
                                        data-sidebar-item
                                        data-view={item.id}
                                        data-active-views={item.activeIds?.join(' ')}
                                        className={cn(
                                            "w-full flex items-center rounded-md text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-inset",
                                            itemWeightClass,
                                            isActiveItem ? "bg-primary/5 text-primary" : inactiveItemClass,
                                            isCollapsed ? "h-10 justify-center px-2" : "h-nav-row justify-between px-2.5",


                                            isDropTarget && taskDragActive && "outline-dashed outline-2 -outline-offset-2 outline-primary/50 bg-primary/10 text-primary",
                                            isDropTarget && dragOverNavId === item.id && "outline outline-2 -outline-offset-2 outline-primary bg-primary/25 text-primary"
                                        )}
                                        aria-current={isActiveItem ? 'page' : undefined}
                                        title={itemLabel}
                                    >
                                        <div className={cn("flex min-w-0 items-center gap-2.5", isCollapsed && "gap-0")}>
                                            <item.icon className={cn("w-4 h-4 shrink-0", isActiveItem ? "text-primary" : inactiveIconClass)} />
                                            {!isCollapsed && <span className="truncate">{itemLabel}</span>}
                                        </div>
                                        {!isCollapsed && item.count !== undefined && item.count > 0 && (
                                            <span className={cn(
                                                "tabular-nums inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-[11px] font-semibold",
                                                isActiveItem
                                                    ? "bg-primary text-primary-foreground"
                                                    : "bg-muted text-muted-foreground"
                                            )}>
                                                {item.count}
                                            </span>
                                        )}
                                    </button>
                                    );
                                })}
                                </div>
                            </div>
                            {section.key === 'lists' && showsAreaSection && (
                                <SidebarAreaSection {...areaRows} folded={areasFolded} onToggleFold={toggleAreasSection} />
                            )}
                            </Fragment>
                            );
                        })}
                    </nav>
                </div>

                <div className="mt-auto border-t border-divider py-1.5" data-sidebar-footer>
                    <div className={cn(isCollapsed && "flex flex-col items-center")}>
                        <SidebarWorkspaceSwitcher collapsed={isCollapsed} />
                    </div>
                    <div>
                        <div className={cn("flex", isCollapsed ? "flex-col items-center gap-1.5" : "items-center")}>
                            <button
                                type="button"
                                onClick={() => onViewChange('settings')}
                                className={cn(
                                    "group relative rounded-md text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-inset",
                                    isCollapsed ? "flex h-10 w-full items-center justify-center px-0" : "h-nav-row min-w-0 flex-auto pl-2.5 pr-0.5",
                                    currentView === 'settings'
                                        ? "bg-primary/5 text-primary"
                                        : "text-muted-foreground hover:bg-accent/70 hover:text-accent-foreground"
                                )}
                                aria-current={currentView === 'settings' ? 'page' : undefined}
                                title={isCollapsed && !syncOff ? `${t('nav.settings')}\n${syncStatusDescription}` : t('nav.settings')}
                                aria-label={isCollapsed && !syncOff ? `${t('nav.settings')}. ${syncStatusDescription}` : t('nav.settings')}
                            >
                                <span className="flex min-w-0 items-center gap-2.5 text-sm font-medium">
                                    <Settings className="h-4 w-4 shrink-0" />
                                    {!isCollapsed && <span className="truncate">{t('nav.settings')}</span>}
                                </span>
                                {isCollapsed && !syncOff && (
                                    <SidebarSyncIndicator state={syncIndicatorState} collapsed />
                                )}
                            </button>
                            {!isCollapsed && !syncOff && (
                                <button
                                    type="button"
                                    onClick={onOpenSyncSettings ?? (() => onViewChange('settings'))}
                                    className={cn(
                                        "inline-flex h-nav-row items-center gap-x-1 rounded-md px-0.5 text-left text-[11px] text-muted-foreground transition-colors hover:bg-accent/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-inset",
                                        canHideSyncTime ? "min-w-5 shrink-[9999] flex-wrap content-start justify-end overflow-hidden" : "shrink-0"
                                    )}
                                    title={syncStatusDescription}
                                    aria-label={syncStatusDescription}
                                    data-sidebar-sync-status
                                >
                                    <span className="inline-flex h-nav-row shrink-0 items-center">
                                        <SidebarSyncIndicator state={syncIndicatorState} collapsed={false} />
                                    </span>
                                    <span className="sr-only" role="status" aria-live="polite">
                                        {syncStatusLabel}
                                    </span>
                                    <span className="inline-flex h-nav-row shrink-0 items-center tabular-nums text-muted-foreground">{compactSyncTimeLabel}</span>
                                </button>
                            )}
                            {!syncOff && (
                                <button
                                    type="button"
                                    onClick={handleManualSyncNow}
                                    disabled={manualSyncBusy}


                                    className={cn(
                                        "inline-flex shrink-0 items-center justify-center overflow-hidden rounded-md text-muted-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:cursor-not-allowed disabled:opacity-60",
                                        "hover:bg-accent/70 hover:text-accent-foreground",
                                        isCollapsed ? "h-10 w-10" : "h-nav-row w-7"
                                    )}
                                    title={`${syncNowLabel}. ${syncStatusDescription}`}
                                    aria-label={`${syncNowLabel}. ${syncStatusDescription}`}
                                >
                                    <RefreshCw className={cn("h-4 w-4", manualSyncBusy && "animate-spin")} aria-hidden="true" />
                                </button>
                            )}
                        </div>
                    </div>
                </div>
                </aside>
            )}

            <div ref={editorContentRef} className="relative flex min-w-0 flex-1 overflow-hidden">
            <main
                id="main-content"


                className="flex-1 overflow-auto focus:outline-none"
                data-main-content
                data-content-view={contentView}
                tabIndex={-1}
                role="main"
                aria-label={tFallback(t, 'accessibility.mainContent', 'Main content')}
            >
                <div className={cn(
                    "h-full px-4 pt-4 lg:px-6 lg:pt-6 2xl:px-8 2xl:pt-8",
                    isFocusMode
                        ? "mx-auto max-w-[848px]"
                        : isFullWidthView
                            ? "w-full max-w-none"


                            : contentView === 'calendar' || contentView === 'timeline'
                            ? "w-full max-w-screen-2xl"
                            : "w-full max-w-6xl"
                )}>
                    {error && (
                        <div
                            role="alert"
                            aria-live="assertive"
                            className="mb-4 flex items-center justify-between gap-3 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
                        >
                            <span>{error}</span>
                            <button
                                type="button"
                                className="text-destructive/80 hover:text-destructive underline underline-offset-2"
                                onClick={() => setError(null)}
                            >
                                {dismissText}
                            </button>
                        </div>
                    )}
                    {cleartextSyncWarning && (
                        <div
                            role="status"
                            aria-live="polite"
                            className="mb-4 flex items-start gap-3 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-foreground"
                        >
                            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
                            <span className="flex-1">{cleartextSyncWarning.message}</span>
                            <button
                                type="button"
                                className="shrink-0 underline underline-offset-2 hover:text-muted-foreground"
                                onClick={() => {
                                    dismissedCleartextDestinations.current.add(cleartextSyncWarning.destination);
                                    dismissCleartextSyncWarning(cleartextSyncWarning.destination);
                                    setCleartextSyncWarning(null);
                                }}
                            >
                                {tFallback(t, 'settings.cleartextSyncDismiss', 'Dismiss for this sync destination')}
                            </button>
                        </div>
                    )}
                    <TaskEditorPaneContext.Provider value={editorPaneAvailable}>
                        {children}
                    </TaskEditorPaneContext.Provider>
                </div>
            </main>
            <TaskEditorPane contentRef={editorContentRef} contentView={contentView} available={editorPaneAvailable} />
            </div>
            <ProjectNextActionPromptHost />
            <ToastHost />
        </div>
    );
}
