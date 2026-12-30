import { getProjectAccentColor } from '@mindwtr/core';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
    DndContext,
    DragOverlay,
    KeyboardSensor,
    PointerSensor,
    pointerWithin,
    useDroppable,
    useSensor,
    useSensors,
    type DragEndEvent,
    type DragStartEvent,
} from '@dnd-kit/core';
import { sortableKeyboardCoordinates } from '@dnd-kit/sortable';
import { ErrorBoundary } from '../ErrorBoundary';
import { shallow, useTaskStore, TaskPriority, TimeEstimateFilterValue, TIME_ESTIMATE_FILTER_OPTIONS, buildFocusPools, compareProjectsByOrder, planFocusFilterCriterionRemoval, formatFocusTaskLimitText,
    getFocusHiddenByAreaLabel, logInfo, getFocusStarBlockedText, formatTimeEstimateFilterLabel, generateUUID, getUsedTaskTokens, deriveFocusTaskLists, mergeFocusMatrixLists, buildFocusMatrixGroups, FOCUS_MATRIX_QUADRANTS, FOCUS_MATRIX_PRIORITY_BY_QUADRANT, getFocusMatrixQuadrant, type FocusMatrixQuadrant, getProjectDeadlineBoostLabel, getTaskMetadataFilterVisibility, isTaskFutureFocusCandidate, markSavedFilterDeleted, planFocusFilterMove, normalizeFocusTaskLimit, collectBulkTaskTokens, resolveFeatureFlags, resolveTaskPerspectiveForFeatures, resolveTaskSortByForFeatures, safeFormatDate, safeParseDate, selectFocusSavedFilters, isDueForReview, normalizeFocusSortBy, shouldShowTaskForStart, splitTodayTasksByStartTime, holdsOverdueOrDueTodayWork, translateWithFallback, tFallback, updateSettingsFromLatest } from '@mindwtr/core';
import { DEFAULT_FOCUS_SORT_BY, getFocusUpcomingSectionTitle } from '@mindwtr/core';
import type { BulkOrganizeTaskUpdateInput, FocusFilterMoveDirection, MultiValueFilterMatchMode, RangeSelectionOptions, SavedFilter, SortField, Task, TaskEnergyLevel, TaskStatus } from '@mindwtr/core';
import { useTaskFilterSelections } from '@mindwtr/core/task-filter-selections';
import { buildAdvancedChips, buildSelectionChips, type ActiveFilterChipDeps } from './list/active-filter-chips';
import { useLanguage } from '../../contexts/language-context';
import { taskRowEstimate } from '../../lib/density';
import { cn } from '../../lib/utils';
import { useUiStore } from '../../store/ui-store';
import { AlertCircle, CalendarDays, ChevronDown, ChevronRight, Clock, ArrowLeft, ArrowRight, Folder, CheckCircle2, MoreHorizontal, Trash2 } from 'lucide-react';
import { useConfirmDialog } from '../../hooks/useConfirmDialog';
import { usePerformanceMonitor } from '../../hooks/usePerformanceMonitor';
import { checkBudget } from '../../config/performanceBudgets';
import { isTaskVisibleInArea, taskMatchesAreaFilterSelection, projectMatchesAreaFilterSelection } from '@mindwtr/core';
import { useAreaVisibility } from '../../hooks/useVisibleTaskContext';
import { usePersistedViewState } from '../../hooks/usePersistedViewState';
import { reportError } from '../../lib/report-error';
import { PomodoroPanel } from './PomodoroPanel';
import { AgendaFiltersPanel, type AgendaActiveFilterChip, type AgendaProjectFilterOption } from './agenda/AgendaFiltersPanel';
import { AgendaHeader } from './agenda/AgendaHeader';
import { AgendaCollapsibleSection, AgendaProjectSection } from './agenda/AgendaSections';
import { DRAG_HANDLE_SPACER, SortableStoreTaskRow } from './list/SortableStoreTaskRow';
import { TaskReorderArea } from './list/TaskReorderArea';
import { useSavedFilterTaskOrder } from './list/useSavedFilterTaskOrder';
import { keepRowMounted } from './list/virtual-list';
import { StoreTaskItem, type StoreTaskItemProps } from './list/StoreTaskItem';
import { ImpliedStatusContext, TaskGroupShowsContext } from '../Task/task-group-shows-context';
import { DraggableStoreTaskRow } from './list/DraggableStoreTaskRow';
import { useRecentlyCompletedRows } from './list/useRecentlyCompletedRows';
import { useTaskSelection } from './list/useTaskSelection';
import { BulkSelectionToolbar } from './list/BulkSelectionToolbar';
import { TaskBulkOrganizeModal } from './list/TaskBulkOrganizeModal';
import { ReviewBulkActions } from './review/ReviewBulkActions';
import { TokenPickerModal } from '../TokenPickerModal';
import { GroupedTaskSectionHeader } from './list/GroupedTaskSections';
import { useTaskGroupCollapse } from './list/useTaskGroupCollapse';
import { LIST_END_GAP } from './list/list-toolbar';
import { focusTaskRowWhenMounted, useTaskListScope } from './list/task-list-scope';
import { planKeyboardMove } from '../../lib/keyboard-reorder';
import { ViewChrome } from './list/ViewChrome';
import {
    emptyCollapsedGroups,
    AGENDA_AXES,
    groupTasks,
    sanitizeAxis,
    sanitizeCollapsedGroups,
    type CollapsedGroups,
    type AgendaGroupBy,
    type TaskGroup,
} from './list/next-grouping';
import { PromptModal } from '../PromptModal';
import { dispatchNavigateEvent } from '../../lib/navigation-events';
import { FocusStarIcon } from '../FocusStarIcon';
import { useFutureStartRevealTick, useLocalDayKey } from '../../hooks/useLocalDayKey';
import { useMenuKeyboard } from '../../hooks/use-menu-keyboard';

const AGENDA_VIRTUALIZATION_THRESHOLD = 25;
const AGENDA_ACTIVE_STATUSES: Task['status'][] = ['inbox', 'next', 'waiting', 'someday'];
const FOCUS_VIEW_STATE_STORAGE_KEY = 'mindwtr:view:focus:v1';

type FocusSectionKey = 'focus' | 'schedule' | 'nextActions' | 'upcoming' | 'reviewDue' | 'reviewProjects';
type SetFocusCollapsedGroups = (
    updater: (current: CollapsedGroups<AgendaGroupBy>) => CollapsedGroups<AgendaGroupBy>,
) => void;

type FocusHighlightReveal = {
    section: FocusSectionKey | null;
    groupId: string | null;
};

type FocusPersistedViewState = {
    expandedSections: Record<FocusSectionKey, boolean>;
    collapsedGroups: CollapsedGroups<AgendaGroupBy>;
    focusOnly: boolean;
};

const DEFAULT_FOCUS_VIEW_STATE: FocusPersistedViewState = {
    expandedSections: {
        focus: true,
        schedule: true,
        nextActions: true,
        upcoming: true,
        reviewDue: true,
        reviewProjects: true,
    },
    collapsedGroups: emptyCollapsedGroups(AGENDA_AXES),
    focusOnly: false,
};

function sanitizeFocusViewState(value: unknown, fallback: FocusPersistedViewState): FocusPersistedViewState {
    const parsed = value && typeof value === 'object' && !Array.isArray(value)
        ? value as Partial<FocusPersistedViewState>
        : {};
    const expandedSections = parsed.expandedSections && typeof parsed.expandedSections === 'object' && !Array.isArray(parsed.expandedSections)
        ? parsed.expandedSections as Partial<Record<FocusSectionKey, boolean>>
        : {};
    return {
        expandedSections: {
            focus: typeof expandedSections.focus === 'boolean' ? expandedSections.focus : fallback.expandedSections.focus,
            schedule: typeof expandedSections.schedule === 'boolean' ? expandedSections.schedule : fallback.expandedSections.schedule,
            nextActions: typeof expandedSections.nextActions === 'boolean' ? expandedSections.nextActions : fallback.expandedSections.nextActions,
            upcoming: typeof expandedSections.upcoming === 'boolean' ? expandedSections.upcoming : fallback.expandedSections.upcoming,
            reviewDue: typeof expandedSections.reviewDue === 'boolean' ? expandedSections.reviewDue : fallback.expandedSections.reviewDue,
            reviewProjects: typeof expandedSections.reviewProjects === 'boolean' ? expandedSections.reviewProjects : fallback.expandedSections.reviewProjects,
        },
        collapsedGroups: sanitizeCollapsedGroups(AGENDA_AXES, parsed.collapsedGroups, fallback.collapsedGroups),
        focusOnly: typeof parsed.focusOnly === 'boolean' ? parsed.focusOnly : fallback.focusOnly,
    };
}

function normalizeAgendaGroupBy(value: unknown): AgendaGroupBy {
    return sanitizeAxis(AGENDA_AXES, value, 'none');
}

function getAgendaScrollElement(containerElement: HTMLDivElement | null): HTMLElement | null {
    if (containerElement) {
        const closestMainContent = containerElement.closest<HTMLElement>('[data-main-content]');
        if (closestMainContent) return closestMainContent;
    }
    if (typeof document === 'undefined') return null;
    return document.querySelector<HTMLElement>('[data-main-content]');
}

function getAgendaScrollMargin(containerElement: HTMLDivElement, scrollElement: HTMLElement) {
    const containerRect = containerElement.getBoundingClientRect();
    const scrollRect = scrollElement.getBoundingClientRect();
    return containerRect.top - scrollRect.top + scrollElement.scrollTop;
}

function getSavedFilterDefaultName(chips: AgendaActiveFilterChip[], fallback: string): string {
    const label = chips.slice(0, 3).map((chip) => chip.label).join(' + ');
    return label || fallback;
}

function SavedFocusFilterChip({
    filter,
    isActive,
    canMoveEarlier,
    canMoveLater,
    onApply,
    onDelete,
    onMove,
    resolveText,
}: {
    filter: SavedFilter;
    isActive: boolean;
    canMoveEarlier: boolean;
    canMoveLater: boolean;
    onApply: (filter: SavedFilter) => void;
    onDelete: (filter: SavedFilter) => Promise<void>;
    onMove: (filter: SavedFilter, direction: FocusFilterMoveDirection) => void;
    resolveText: (key: string, fallback: string) => string;
}) {
    const menuAnchorRef = useRef<HTMLDivElement | null>(null);
    const menuButtonRef = useRef<HTMLButtonElement | null>(null);
    const menuPanelRef = useRef<HTMLDivElement | null>(null);
    const [menuOpen, setMenuOpen] = useState(false);
    const [menuStyle, setMenuStyle] = useState<CSSProperties>({ position: 'fixed', top: 0, left: 0 });
    const moreOptionsLabel = `${resolveText('taskEdit.moreOptions', 'More options')}: ${filter.name}`;
    const deleteLabel = `${resolveText('common.delete', 'Delete')} ${resolveText('savedFilters.label', 'saved filter')} ${filter.name}`;

    useLayoutEffect(() => {
        if (!menuOpen) return;
        const place = () => {
            const rect = menuAnchorRef.current?.getBoundingClientRect();
            if (!rect) return;
            const menuWidth = 176;
            setMenuStyle({
                position: 'fixed',
                top: rect.bottom + 4,
                left: Math.max(8, Math.min(rect.right - menuWidth, window.innerWidth - menuWidth - 8)),
            });
        };
        place();
        window.addEventListener('resize', place);
        window.addEventListener('scroll', place, true);
        return () => {
            window.removeEventListener('resize', place);
            window.removeEventListener('scroll', place, true);
        };
    }, [menuOpen]);

    useMenuKeyboard(menuOpen, menuPanelRef, () => {
        setMenuOpen(false);
        menuButtonRef.current?.focus();
    });

    useEffect(() => {
        if (!menuOpen) return;
        const handlePointer = (event: Event) => {
            const target = event.target as Node;
            if (menuAnchorRef.current?.contains(target) || menuPanelRef.current?.contains(target)) return;
            setMenuOpen(false);
        };
        window.addEventListener('mousedown', handlePointer);
        return () => window.removeEventListener('mousedown', handlePointer);
    }, [menuOpen]);

    return (
        <div ref={menuAnchorRef} className="inline-flex shrink-0 items-center">
            <button
                type="button"
                onClick={() => onApply(filter)}
                aria-pressed={isActive}
                className={cn(
                    'inline-flex max-w-[220px] shrink-0 items-center gap-1.5 rounded-l-full border px-3 py-1.5 text-xs font-medium transition-colors',
                    isActive
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-border bg-muted/50 text-muted-foreground hover:bg-muted hover:text-foreground',
                )}
            >
                {filter.icon && <span aria-hidden="true">{filter.icon}</span>}
                <span className="truncate">{filter.name}</span>
            </button>
            <button
                ref={menuButtonRef}
                type="button"
                onClick={() => setMenuOpen((open) => !open)}
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                aria-label={moreOptionsLabel}
                title={moreOptionsLabel}
                className={cn(
                    'inline-flex h-[30px] w-8 shrink-0 items-center justify-center rounded-r-full border border-l-0 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40',
                    isActive
                        ? 'border-primary bg-primary text-primary-foreground hover:bg-primary/90'
                        : 'border-border bg-muted/50 text-muted-foreground hover:bg-muted hover:text-foreground',
                )}
            >
                <MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            {menuOpen && typeof document !== 'undefined' && createPortal(
                <div
                    ref={menuPanelRef}
                    role="menu"
                    aria-label={moreOptionsLabel}
                    style={menuStyle}
                    className="z-50 min-w-44 rounded-md border border-border bg-card p-1 shadow-lg"
                    onKeyDown={(event) => {
                        if (event.key !== 'Tab') return;
                        setMenuOpen(false);
                        menuButtonRef.current?.focus();
                    }}
                >
                    {canMoveEarlier && (
                        <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                                setMenuOpen(false);
                                onMove(filter, 'earlier');
                                menuButtonRef.current?.focus();
                            }}
                            className="flex w-full items-center gap-2 rounded px-3 py-2 text-left text-sm transition-colors hover:bg-muted focus:bg-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                        >
                            <ArrowLeft className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />
                            <span>{resolveText('savedFilters.moveEarlier', 'Move left')}</span>
                        </button>
                    )}
                    {canMoveLater && (
                        <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                                setMenuOpen(false);
                                onMove(filter, 'later');
                                menuButtonRef.current?.focus();
                            }}
                            className="flex w-full items-center gap-2 rounded px-3 py-2 text-left text-sm transition-colors hover:bg-muted focus:bg-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                        >
                            <ArrowRight className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />
                            <span>{resolveText('savedFilters.moveLater', 'Move right')}</span>
                        </button>
                    )}
                    <button
                        type="button"
                        role="menuitem"
                        aria-label={deleteLabel}
                        onClick={() => {
                            setMenuOpen(false);
                            void onDelete(filter);
                        }}
                        className="flex w-full items-center gap-2 rounded px-3 py-2 text-left text-sm text-destructive transition-colors hover:bg-muted focus:bg-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                    >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                        <span>{resolveText('common.delete', 'Delete')}</span>
                    </button>
                </div>,
                document.body,
            )}
        </div>
    );
}

function MatrixQuadrantDropZone({ quadrant, className, children }: { quadrant: FocusMatrixQuadrant; className: string; children: ReactNode }) {
    const { setNodeRef, isOver } = useDroppable({ id: `matrix:${quadrant}` });
    return (
        <div ref={setNodeRef} data-testid={`focus-matrix-quadrant-${quadrant}`} className={cn(className, isOver && 'ring-2 ring-primary/50')}>
            {children}
        </div>
    );
}

function AgendaTaskRow({ dragAriaLabel, reorderAriaLabel, ...props }: StoreTaskItemProps & { dragAriaLabel?: string; reorderAriaLabel?: string }) {
    if (reorderAriaLabel) {
        return props.recentlyCompletedFrom
            ? <StoreTaskItem dragHandle={DRAG_HANDLE_SPACER} {...props} />
            : <SortableStoreTaskRow dragAriaLabel={reorderAriaLabel} {...props} />;
    }
    return dragAriaLabel ? <DraggableStoreTaskRow dragAriaLabel={dragAriaLabel} {...props} /> : <StoreTaskItem dragHandle={props.selectionMode ? undefined : DRAG_HANDLE_SPACER} {...props} />;
}

function AgendaTaskList({
    tasks,
    buildFocusToggle,
    getAppearsAtLabel,
    getProjectDeadlineLabel,
    showListDetails,
    highlightTaskId,
    selectionMode,
    multiSelectedIds,
    onToggleSelect,
    recentlyCompleted,
    dragAriaLabel,
    onReorder,
}: {
    tasks: Task[];
    dragAriaLabel?: string;
    onReorder?: (orderedIds: string[]) => void;
    recentlyCompleted: ReadonlyMap<string, Task>;
    buildFocusToggle: (task: Task) => {
        isFocused: boolean;
        canToggle: boolean;
        onToggle: () => void;
        title: string;
        ariaLabel: string;
        alwaysVisible?: boolean;
    };
    getAppearsAtLabel?: (taskId: string) => string | undefined;
    getProjectDeadlineLabel?: (taskId: string) => string | undefined;
    showListDetails: boolean;
    highlightTaskId: string | null;
    selectionMode: boolean;
    multiSelectedIds: ReadonlySet<string>;
    onToggleSelect: (id: string, options?: RangeSelectionOptions) => void;
}) {
    const [containerElement, setContainerElement] = useState<HTMLDivElement | null>(null);
    const [scrollMargin, setScrollMargin] = useState(0);
    const { t } = useLanguage();
    const [draggedTaskId, setDraggedTaskId] = useState<string | null>(null);
    const draggedIndex = draggedTaskId === null ? -1 : tasks.findIndex((task) => task.id === draggedTaskId);
    const reorderGroups = useMemo(() => [{ tasks: tasks.filter((task) => !recentlyCompleted.has(task.id)) }], [recentlyCompleted, tasks]);
    const reorderAriaLabel = onReorder && !selectionMode ? translateWithFallback(t, 'projects.reorderTasks', 'Order') : undefined;
    const withReorder = (list: ReactNode) => (onReorder && !selectionMode ? (
        <TaskReorderArea groups={reorderGroups} onReorder={onReorder} onDraggedRowChange={setDraggedTaskId} dropInsideGroupOnly>
            {list}
        </TaskReorderArea>
    ) : list);

    const scrollElement = getAgendaScrollElement(containerElement);
    const shouldVirtualize = Boolean(scrollElement) && !highlightTaskId && tasks.length > AGENDA_VIRTUALIZATION_THRESHOLD;
    const rowVirtualizer = useVirtualizer({
        count: shouldVirtualize ? tasks.length : 0,
        getScrollElement: () => scrollElement,
        estimateSize: () => taskRowEstimate(showListDetails),
        overscan: 4,
        scrollMargin,
        getItemKey: (index) => tasks[index]?.id ?? index,
        rangeExtractor: draggedIndex < 0 ? undefined : keepRowMounted(draggedIndex),
    });

    const updateScrollMargin = useCallback(() => {
        if (!containerElement || !scrollElement) return;
        const nextScrollMargin = getAgendaScrollMargin(containerElement, scrollElement);
        setScrollMargin((current) => (Math.abs(current - nextScrollMargin) < 1 ? current : nextScrollMargin));
    }, [containerElement, scrollElement]);

    useLayoutEffect(() => {
        updateScrollMargin();
    });

    useEffect(() => {
        if (!containerElement || !scrollElement || typeof window === 'undefined') return;
        window.addEventListener('resize', updateScrollMargin);
        const resizeObserver = typeof ResizeObserver === 'function'
            ? new ResizeObserver(() => updateScrollMargin())
            : null;
        resizeObserver?.observe(containerElement);
        resizeObserver?.observe(scrollElement);
        return () => {
            window.removeEventListener('resize', updateScrollMargin);
            resizeObserver?.disconnect();
        };
    }, [containerElement, scrollElement, updateScrollMargin]);

    if (!shouldVirtualize) {
        return withReorder(
            <div className="divide-y divide-divider">
                {tasks.map((task) => (
                    <div key={task.id} data-focus-row={task.isFocusedToday || undefined} className="straight-divider rounded-lg">
                        <AgendaTaskRow
                            dragAriaLabel={selectionMode ? undefined : dragAriaLabel}
                            reorderAriaLabel={reorderAriaLabel}
                            taskId={task.id}
                            selectionMode={selectionMode}
                            isMultiSelected={multiSelectedIds.has(task.id)}
                            onToggleSelectId={onToggleSelect}
                            buildFocusToggle={buildFocusToggle}
                            showProjectBadgeInActions={false}
                            relativeScheduleDates
                            compactMetaEnabled={showListDetails}
                            enableDoubleClickEdit
                            appearsAtLabel={getAppearsAtLabel?.(task.id)}
                            projectDeadlineLabel={getProjectDeadlineLabel?.(task.id)}
                            recentlyCompletedFrom={recentlyCompleted.get(task.id)}
                        />
                    </div>
                ))}
            </div>,
        );
    }

    const virtualRows = rowVirtualizer.getVirtualItems();
    return withReorder(
        <div
            ref={setContainerElement}
            className="relative"
            style={{ height: `${rowVirtualizer.getTotalSize()}px` }}
        >
            {virtualRows.map((virtualRow) => {
                const task = tasks[virtualRow.index];
                if (!task) return null;
                const isLast = virtualRow.index === tasks.length - 1;
                return (
                    <div
                        key={virtualRow.key}
                        ref={rowVirtualizer.measureElement}
                        data-index={virtualRow.index}
                        data-focus-row={task.isFocusedToday || undefined}
                        className={cn('straight-divider rounded-lg', !isLast && 'border-b border-divider')}
                        style={{
                            position: 'absolute',
                            top: 0,
                            left: 0,
                            width: '100%',
                            transform: `translateY(${virtualRow.start - scrollMargin}px)`,
                        }}
                    >
                        <AgendaTaskRow
                            dragAriaLabel={selectionMode ? undefined : dragAriaLabel}
                            reorderAriaLabel={reorderAriaLabel}
                            taskId={task.id}
                            selectionMode={selectionMode}
                            isMultiSelected={multiSelectedIds.has(task.id)}
                            onToggleSelectId={onToggleSelect}
                            buildFocusToggle={buildFocusToggle}
                            showProjectBadgeInActions={false}
                            relativeScheduleDates
                            compactMetaEnabled={showListDetails}
                            enableDoubleClickEdit
                            appearsAtLabel={getAppearsAtLabel?.(task.id)}
                            projectDeadlineLabel={getProjectDeadlineLabel?.(task.id)}
                            recentlyCompletedFrom={recentlyCompleted.get(task.id)}
                        />
                    </div>
                );
            })}
        </div>,
    );
}

export function AgendaView() {
    const perf = usePerformanceMonitor('AgendaView');
    const { projects, sections: projectSections, areas, updateTask, reorderFocusedTasks, batchDeleteTasks, batchMoveTasks, batchUpdateTasks, restoreTask, settings, error, highlightTaskId, setHighlightTask, taskChangeToken, hasAnyTasks } = useTaskStore(
        (state) => ({
            projects: state.projects,
            sections: state.sections,
            areas: state.areas,
            updateTask: state.updateTask,
            reorderFocusedTasks: state.reorderFocusedTasks,
            batchDeleteTasks: state.batchDeleteTasks,
            batchMoveTasks: state.batchMoveTasks,
            batchUpdateTasks: state.batchUpdateTasks,
            restoreTask: state.restoreTask,
            settings: state.settings,
            error: state.error,
            highlightTaskId: state.highlightTaskId,
            setHighlightTask: state.setHighlightTask,
            taskChangeToken: state.lastDataChangeAt,
            hasAnyTasks: state.tasks.length > 0,
        }),
        shallow
    );
    const getDerivedState = useTaskStore((state) => state.getDerivedState);
    const {
        activeTasksByStatus,
        focusedCount,
        focusedTasks: globalFocusedTasks,
        projectMap,
        tasksById,
    } = getDerivedState();
    const { t } = useLanguage();
    const { requestConfirmation, confirmModal } = useConfirmDialog();
    const localDayKey = useLocalDayKey();
    const { showListDetails, legacyFocusGroupBy, setListOptions, collapseAllTaskDetails, setProjectView, showToast } = useUiStore((state) => ({
        showListDetails: state.listOptions.showDetails,
        legacyFocusGroupBy: state.listOptions.focusGroupBy,
        setListOptions: state.setListOptions,
        collapseAllTaskDetails: state.collapseAllTaskDetails,
        setProjectView: state.setProjectView,
        showToast: state.showToast,
    }));
    const [filtersOpen, setFiltersOpen] = useState(false);
    const focusSortBy = normalizeFocusSortBy(settings?.gtd?.focusSortBy);
    const focusGroupBy = normalizeAgendaGroupBy(settings?.gtd?.focusGroupBy ?? legacyFocusGroupBy);
    const [saveFilterPromptOpen, setSaveFilterPromptOpen] = useState(false);
    const [bulkOrganizeOpen, setBulkOrganizeOpen] = useState(false);
    const [tagPromptOpen, setTagPromptOpen] = useState(false);
    const [removeTagPickerOpen, setRemoveTagPickerOpen] = useState(false);
    const [moveToStatus, setMoveToStatus] = useState<TaskStatus | ''>('');
    const filterInputRef = useRef<HTMLInputElement | null>(null);
    const [persistedViewState, setPersistedViewState] = usePersistedViewState(
        FOCUS_VIEW_STATE_STORAGE_KEY,
        DEFAULT_FOCUS_VIEW_STATE,
        sanitizeFocusViewState
    );
    const storedExpandedSections = persistedViewState.expandedSections;
    const focusOnly = persistedViewState.focusOnly;
    const {
        priorities: prioritiesEnabled,
        timeEstimates: timeEstimatesEnabled,
        pomodoro: pomodoroEnabled,
    } = resolveFeatureFlags(settings);
    const focusTaskLimit = normalizeFocusTaskLimit(settings?.gtd?.focusTaskLimit);
    const { areaById, resolvedAreaFilter } = useAreaVisibility();


    const visibility = useMemo(
        () => ({ areaById, projectById: projectMap, resolvedAreaFilter }),
        [areaById, projectMap, resolvedAreaFilter],
    );

    useEffect(() => {
        if (!perf.enabled) return;
        const timer = window.setTimeout(() => {
            checkBudget('AgendaView', perf.metrics, 'complex');
        }, 0);
        return () => window.clearTimeout(timer);
    }, [perf.enabled]);

    const derivedActiveTasks = useMemo(() => (
        AGENDA_ACTIVE_STATUSES.flatMap((status) => activeTasksByStatus.get(status) ?? [])
    ), [activeTasksByStatus, taskChangeToken]);


    const baseActiveTasks = useMemo(() => (
        derivedActiveTasks.filter((t) => isTaskVisibleInArea(t, visibility))
    ), [derivedActiveTasks, visibility]);

    const futureStartTick = useFutureStartRevealTick(baseActiveTasks);
    const { activeTasks, allTokens } = useMemo(() => {
        void localDayKey;
        void futureStartTick;
        const now = new Date();
        const active = baseActiveTasks.filter((task) => shouldShowTaskForStart(task, { now, granularity: 'time' }));
        return {
            activeTasks: active,
            allTokens: getUsedTaskTokens(active, (task) => [...(task.contexts || []), ...(task.tags || [])], { includeAncestors: true }),
        };
    }, [baseActiveTasks, localDayKey, futureStartTick]);
    const priorityOptions: TaskPriority[] = ['low', 'medium', 'high', 'urgent'];
    const energyLevelOptions: TaskEnergyLevel[] = ['low', 'medium', 'high'];
    const timeEstimateOptions = TIME_ESTIMATE_FILTER_OPTIONS;
    const metadataFilterVisibility = useMemo(() => getTaskMetadataFilterVisibility(activeTasks, {
        prioritiesEnabled,
        timeEstimatesEnabled,
    }), [activeTasks, prioritiesEnabled, timeEstimatesEnabled]);
    const showPriorityFilters = metadataFilterVisibility.priority;
    const showEnergyLevelFilters = metadataFilterVisibility.energyLevel;
    const showTimeEstimateFilters = metadataFilterVisibility.timeEstimate;
    const showLocationFilter = metadataFilterVisibility.location;
    const projectOptions = useMemo<AgendaProjectFilterOption[]>(() => {
        const activeProjectIds = new Set(
            activeTasks
                .map((task) => task.projectId)
                .filter((projectId): projectId is string => Boolean(projectId))
        );
        return [...projects]
            .filter((project) => !project.deletedAt && project.status !== 'archived' && activeProjectIds.has(project.id))
            .sort(compareProjectsByOrder)
            .map((project) => ({
                id: project.id,
                title: project.title,
                dotColor: getProjectAccentColor(project, areaById, settings?.theme),
            }));
    }, [activeTasks, areaById, projects, settings?.theme]);
    const showNoProjectOption = activeTasks.some((task) => !task.projectId);
    const formatEstimate = (value: TimeEstimateFilterValue) => formatTimeEstimateFilterLabel(value, { t });
    const savedFocusFilters = useMemo(() => selectFocusSavedFilters(settings?.savedFilters), [settings?.savedFilters]);
    const filterSelections = useTaskFilterSelections({
        view: 'focus',
        t,
        visibility: metadataFilterVisibility,
        savedFilters: savedFocusFilters,
        rawSavedFilters: settings?.savedFilters,
    });
    const {
        anyDateRange,
        setAnyDateRange,
        activeSavedFilter,
        activeSavedFilterId,
        applySaved: applySavedSelections,
        clear: clearAllFilters,
        criteria: effectiveFilterCriteria,
        currentCriteria: currentFilterCriteria,
        energyLevels: selectedEnergyLevels,
        excludedTokens,
        hasActive: hasTaskFilters,
        hasCurrentCriteria: hasCurrentFilterCriteria,
        locationQuery: locationFilter,
        priorities: selectedPriorities,
        projects: selectedProjects,
        searchQuery,
        setLocation: updateLocationFilter,
        setMatchMode,
        setSearchQuery,
        timeEstimates: selectedTimeEstimates,
        toggleEnergyLevel: toggleEnergyFilter,
        togglePriority: togglePriorityFilter,
        cycleProject: toggleProjectFilter,
        toggleTimeEstimate: toggleTimeFilter,
        toggleToken: toggleTokenFilter,
        tokens: selectedTokens,
        unbindSaved: unbindSavedFilter,
    } = filterSelections;


    const { taskOrder, turnOn: turnOnTaskOrder, turnOff: turnOffTaskOrder, saveDrop: saveTaskOrderDrop, planMove: planTaskOrderMove } = useSavedFilterTaskOrder(activeSavedFilterId);
    const ownSortBy = resolveTaskSortByForFeatures(activeSavedFilter?.sortBy ?? focusSortBy, settings, metadataFilterVisibility.energyLevel);
    const {
        effectiveSortBy: effectiveFocusSortBy,
        effectiveGroupBy: effectiveNextGroupBy,
        isDefaultPerspective: isDefaultFocusPerspective,
        canSavePerspective: canSaveFocusPerspective,
    } = resolveTaskPerspectiveForFeatures({
        sortBy: taskOrder ? 'manual' : ownSortBy,
        groupBy: normalizeAgendaGroupBy(activeSavedFilter?.groupBy ?? focusGroupBy),
        settings,
        hasActiveFilters: hasTaskFilters,
        hasCurrentCriteria: hasCurrentFilterCriteria,
        activeSavedFilterId,
        energyInUse: metadataFilterVisibility.energyLevel,
    });
    const effectiveContextMatchMode = effectiveFilterCriteria.contextMatchMode ?? 'all';
    const effectiveTagMatchMode = effectiveFilterCriteria.tagMatchMode ?? 'all';
    const normalizedSearchQuery = searchQuery.trim().toLowerCase();
    const matchesSearchQuery = useCallback((title: string) => {
        if (!normalizedSearchQuery) return true;
        return title.toLowerCase().includes(normalizedSearchQuery);
    }, [normalizedSearchQuery]);
    const resolveText = useCallback((key: string, fallback: string) => {
        return translateWithFallback(t, key, fallback);
    }, [t]);
    const removeAdvancedSavedFilterCriterion = useCallback((chipId: string) => {


        const nowIso = new Date().toISOString();
        void updateSettingsFromLatest((latest) => planFocusFilterCriterionRemoval({
            activeSavedFilter,
            criterionId: chipId,
            savedFilters: latest.savedFilters,
            nowIso,
        })).catch(() => undefined);
    }, [activeSavedFilter]);
    const chipDeps = useMemo<ActiveFilterChipDeps>(() => ({
        t,
        resolveText,
        getProject: (projectId) => projectMap.get(projectId),
        getAreaColor: (areaId) => areaById.get(areaId)?.color,
        getAreaLabel: (areaId) => areaById.get(areaId)?.name,
        theme: settings?.theme,
    }), [areaById, projectMap, resolveText, settings?.theme, t]);
    const removeSelectionChip = useCallback((chipId: string) => {
        if (chipId.startsWith('token:')) {


            const token = chipId.slice('token:'.length);
            toggleTokenFilter(token);
            toggleTokenFilter(token);
        } else if (chipId.startsWith('excluded-token:')) {
            toggleTokenFilter(chipId.slice('excluded-token:'.length));
        } else if (chipId.startsWith('project:')) {
            toggleProjectFilter(chipId.slice('project:'.length));
        } else if (chipId.startsWith('priority:')) {
            togglePriorityFilter(chipId.slice('priority:'.length) as TaskPriority);
        } else if (chipId.startsWith('energy:')) {
            toggleEnergyFilter(chipId.slice('energy:'.length) as TaskEnergyLevel);
        } else if (chipId.startsWith('time:')) {
            toggleTimeFilter(chipId.slice('time:'.length) as TimeEstimateFilterValue);
        }
    }, [toggleEnergyFilter, togglePriorityFilter, toggleProjectFilter, toggleTimeFilter, toggleTokenFilter]);
    const activeFilterChips = useMemo<AgendaActiveFilterChip[]>(() => {
        const chips: AgendaActiveFilterChip[] = [];
        const normalizedSearch = searchQuery.trim();
        if (normalizedSearch) {
            chips.push({
                id: 'search',
                label: `${resolveText('filters.searchTasks', 'Search task titles')}: ${normalizedSearch}`,
                onRemove: () => setSearchQuery(''),
            });
        }


        buildSelectionChips(currentFilterCriteria, chipDeps).forEach((chip) => {
            if (chip.id.startsWith('priority:') && filterSelections.chips.some((item) => item.id === 'preserved:priority')) return;
            if (chip.id.startsWith('time:') && filterSelections.chips.some((item) => item.id === 'preserved:timeEstimates')) return;
            chips.push({ ...chip, onRemove: () => removeSelectionChip(chip.id) });
        });
        filterSelections.chips.filter((chip) => chip.id === 'anyDateRange' || chip.id.startsWith('advanced:') || chip.id.startsWith('preserved:')).forEach((chip) => {
            chips.push({ ...chip, onRemove: chip.onPress });
        });
        const normalizedLocationFilter = locationFilter.trim();
        if (normalizedLocationFilter && !activeSavedFilter && !filterSelections.chips.some((chip) => chip.id.startsWith('advanced:location:'))) {
            chips.push({
                id: `location:${normalizedLocationFilter}`,
                label: `${resolveText('taskEdit.locationLabel', 'Location')}: ${normalizedLocationFilter}`,
                onRemove: () => updateLocationFilter(''),
            });
        }
        if (activeSavedFilter) {


            chips.push(...buildAdvancedChips({ ...effectiveFilterCriteria, anyDateRange: undefined }, chipDeps).map((chip) => ({
                ...chip,
                onRemove: () => removeAdvancedSavedFilterCriterion(chip.id.slice('advanced:'.length)),
            })));
        }
        return chips;
    }, [
        activeSavedFilter,
        chipDeps,
        currentFilterCriteria,
        effectiveFilterCriteria,
        filterSelections.chips,
        removeSelectionChip,
        removeAdvancedSavedFilterCriterion,
        resolveText,
        searchQuery,
        locationFilter,
        setSearchQuery,
        updateLocationFilter,
    ]);
    const activeFilterCount = filterSelections.activeCount;
    const saveFilterDefaultName = getSavedFilterDefaultName(activeFilterChips, resolveText('savedFilters.defaultName', 'Focus filter'));

    const { focusPools, upcomingAppearsAtById, scheduleAppearsAtById } = useMemo(() => {
        void localDayKey;


        void futureStartTick;
        const now = new Date();
        const pools = buildFocusPools({
            tasks: globalFocusedTasks,
            visibleTasks: baseActiveTasks,
            isAreaVisible: (task) => taskMatchesAreaFilterSelection(task, resolvedAreaFilter, projectMap, areaById),
            projects,
            criteria: effectiveFilterCriteria,
            now,
            keep: (task) => matchesSearchQuery(task.title),
        });
        return {
            focusPools: pools,


            upcomingAppearsAtById: new Map(pools.upcoming.map((entry) => (
                [entry.task.id, safeFormatDate(entry.appearsAt, 'P')]
            ))),


            scheduleAppearsAtById: new Map(
                pools.schedule
                    .filter((task) => !shouldShowTaskForStart(task, { now, granularity: 'time' }))
                    .map((task) => [task.id, safeFormatDate(task.startTime, 'p')]),
            ),
        };
    }, [areaById, baseActiveTasks, effectiveFilterCriteria, futureStartTick, globalFocusedTasks, localDayKey, matchesSearchQuery, projectMap, projects, resolvedAreaFilter, t]);

    const focusHiddenByAreaLabel = getFocusHiddenByAreaLabel(focusPools.selection, t);
    useEffect(() => {
        if (!focusPools.selection.hiddenByAreaCount) return;
        void logInfo('Focus area selection projected', { scope: 'focus', force: true, context: {
            releaseCheck: 'v1.3.7/focus-area-selection',
            globalCount: focusPools.selection.globalCount, hiddenByAreaCount: focusPools.selection.hiddenByAreaCount,
        } });
    }, [focusPools.selection.globalCount, focusPools.selection.hiddenByAreaCount]);

    const getUpcomingAppearsAtLabel = useCallback(
        (taskId: string) => upcomingAppearsAtById.get(taskId),
        [upcomingAppearsAtById],
    );
    const getScheduleAppearsAtLabel = useCallback(
        (taskId: string) => scheduleAppearsAtById.get(taskId),
        [scheduleAppearsAtById],
    );

    const reviewDueProjects = useMemo(() => {
        void localDayKey;
        const now = new Date();
        return projects
            .filter((project) => {
                if (project.deletedAt) return false;
                if (project.status === 'archived') return false;
                if (!projectMatchesAreaFilterSelection(project, resolvedAreaFilter, areaById)) return false;
                if (!matchesSearchQuery(project.title)) return false;
                return isDueForReview(project.reviewAt, now);
            })
            .sort((a, b) => {
                const aReview = safeParseDate(a.reviewAt)?.getTime() ?? Number.POSITIVE_INFINITY;
                const bReview = safeParseDate(b.reviewAt)?.getTime() ?? Number.POSITIVE_INFINITY;
                if (aReview !== bReview) return aReview - bReview;
                return a.title.localeCompare(b.title);
            });
    }, [projects, localDayKey, matchesSearchQuery, resolvedAreaFilter, areaById]);
    const handleOpenReviewProject = useCallback((projectId: string) => {
        setProjectView({ selectedProjectId: projectId });
        dispatchNavigateEvent('projects');
    }, [setProjectView]);
    const showFiltersPanel = filtersOpen;
    const shouldRenderFiltersPanel = filtersOpen || activeFilterCount > 0;
    useEffect(() => {
        if (!filtersOpen) return;
        filterInputRef.current?.focus();
    }, [filtersOpen]);
    const updateContextMatchMode = useCallback((mode: MultiValueFilterMatchMode) => {
        setMatchMode('context', mode);
    }, [setMatchMode]);
    const updateTagMatchMode = useCallback((mode: MultiValueFilterMatchMode) => {
        setMatchMode('tag', mode);
    }, [setMatchMode]);
    const updateFocusGroupBy = useCallback((value: AgendaGroupBy) => {
        unbindSavedFilter();
        void updateSettingsFromLatest((latest) => ({ gtd: { ...latest.gtd, focusGroupBy: value } }))
            .catch((error) => reportError('Failed to save Focus grouping', error));
    }, [unbindSavedFilter]);
    const applySavedFocusFilter = useCallback((filter: SavedFilter) => {
        if (activeSavedFilterId === filter.id) {
            clearAllFilters();
            return;
        }
        applySavedSelections(filter);
        setFiltersOpen(false);
    }, [activeSavedFilterId, applySavedSelections, clearAllFilters]);
    const handleSaveFilterConfirm = useCallback((name: string) => {
        const trimmedName = name.trim();
        if (!trimmedName || !canSaveFocusPerspective) return;
        const nowIso = new Date().toISOString();
        const nextFilter: SavedFilter = {
            id: generateUUID(),
            name: trimmedName,
            view: 'focus',
            criteria: currentFilterCriteria,
            ...(effectiveFocusSortBy !== DEFAULT_FOCUS_SORT_BY ? { sortBy: effectiveFocusSortBy } : {}),
            ...(effectiveNextGroupBy !== 'none' ? { groupBy: effectiveNextGroupBy } : {}),
            createdAt: nowIso,
            updatedAt: nowIso,
        };
        void updateSettingsFromLatest((latest) => ({
            savedFilters: [...(latest.savedFilters ?? []), nextFilter],
        })).then(() => {
            setSaveFilterPromptOpen(false);
            applySavedSelections(nextFilter);
        }).catch(() => undefined);
    }, [applySavedSelections, canSaveFocusPerspective, currentFilterCriteria, effectiveFocusSortBy, effectiveNextGroupBy]);
    const handleDeleteSavedFilter = useCallback(async (filter: SavedFilter) => {
        const confirmed = await requestConfirmation({
            title: resolveText('savedFilters.deleteTitle', 'Delete saved filter?'),
            description: filter.name,
            confirmLabel: resolveText('common.delete', 'Delete'),
            destructive: true,
            cancelLabel: t('common.cancel'),
        });
        if (!confirmed) return;
        void updateSettingsFromLatest((latest) => ({ savedFilters: markSavedFilterDeleted(latest.savedFilters, filter.id) })).then(() => {
            if (activeSavedFilterId === filter.id) {
                unbindSavedFilter();
            }
        }).catch(() => undefined);
    }, [activeSavedFilterId, requestConfirmation, resolveText, t, unbindSavedFilter]);

    const handleMoveSavedFilter = useCallback((filter: SavedFilter, direction: FocusFilterMoveDirection) => {
        void updateSettingsFromLatest((latest) => planFocusFilterMove(latest.savedFilters, filter.id, direction)).catch(() => undefined);
    }, []);

    const focusDragEnabled = effectiveFocusSortBy === DEFAULT_FOCUS_SORT_BY && !hasTaskFilters;


    const matrixMode = effectiveNextGroupBy === 'matrix';
    const liveSections = useMemo(() => {
        void localDayKey;
        const lists = deriveFocusTaskLists(focusPools, {
            now: new Date(),
            projects,
            sections: projectSections,
            sortBy: effectiveFocusSortBy,
            prioritiesEnabled,
            sortOrder: activeSavedFilter?.sortOrder,
            taskOrder: taskOrder ?? undefined,
            focusIncludeStartDates: settings?.gtd?.focusIncludeStartDates,
        });
        return matrixMode
            ? mergeFocusMatrixLists(lists, { projects, sortBy: effectiveFocusSortBy, prioritiesEnabled, sortOrder: activeSavedFilter?.sortOrder, taskOrder: taskOrder ?? undefined })
            : lists;
    }, [
        activeSavedFilter?.sortOrder,
        matrixMode,
        effectiveFocusSortBy,
        focusPools,
        localDayKey,
        prioritiesEnabled,
        projects,
        projectSections,
        settings?.gtd?.focusIncludeStartDates,
        taskOrder,
    ]);
    const recentlyCompletedScope = useMemo(() => JSON.stringify([
        effectiveFilterCriteria,
        searchQuery,
        effectiveFocusSortBy,
        effectiveNextGroupBy,
        resolvedAreaFilter,
        activeSavedFilter?.id,
    ]), [activeSavedFilter?.id, effectiveFilterCriteria, effectiveFocusSortBy, effectiveNextGroupBy, resolvedAreaFilter, searchQuery]);
    const keptFocused = useRecentlyCompletedRows(`focus|${recentlyCompletedScope}`, liveSections.focusedTasks);
    const keptSchedule = useRecentlyCompletedRows(`schedule|${recentlyCompletedScope}`, liveSections.schedule);
    const keptReviewDue = useRecentlyCompletedRows(`reviewDue|${recentlyCompletedScope}`, liveSections.reviewDue);
    const keptNextActions = useRecentlyCompletedRows(`nextActions|${recentlyCompletedScope}`, liveSections.nextActions);
    const keptUpcoming = useRecentlyCompletedRows(`upcoming|${recentlyCompletedScope}`, liveSections.upcoming);
    const sections = useMemo(() => ({
        ...liveSections,
        focusedTasks: keptFocused.shown,
        schedule: keptSchedule.shown,
        reviewDue: keptReviewDue.shown,
        nextActions: keptNextActions.shown,
        upcoming: keptUpcoming.shown,
    }), [keptFocused.shown, keptNextActions.shown, keptReviewDue.shown, keptSchedule.shown, keptUpcoming.shown, liveSections]);
    const recentlyCompletedById = useMemo(() => new Map([
        ...keptFocused.retained,
        ...keptSchedule.retained,
        ...keptReviewDue.retained,
        ...keptNextActions.retained,
        ...keptUpcoming.retained,
    ]), [keptFocused.retained, keptNextActions.retained, keptReviewDue.retained, keptSchedule.retained, keptUpcoming.retained]);
    const focusedTasks = sections.focusedTasks;
    const focusIncludeStartDates = settings?.gtd?.focusIncludeStartDates !== false;
    const nextActionGroups = useMemo(() => {
        void localDayKey;
        return groupTasks(effectiveNextGroupBy, {
            tasks: sections.nextActions, areas, projectMap, t, theme: settings?.theme,
            ...(matrixMode ? { matrix: { now: new Date(), includeStartDates: focusIncludeStartDates } } : {}),
        });
    }, [areas, effectiveNextGroupBy, focusIncludeStartDates, localDayKey, matrixMode, projectMap, sections.nextActions, settings?.theme, t]);
    const matrixEmptyGroups = useMemo<TaskGroup[]>(() => (
        matrixMode
            ? buildFocusMatrixGroups([], { now: new Date(), includeStartDates: true }, resolveText)
                .map((group) => ({ id: group.key, title: group.label, tasks: [], description: group.description, ...(group.muted ? { muted: true } : {}) }))
            : []
    ), [matrixMode, resolveText]);
    const todayTaskGroups = useMemo(() => {
        void futureStartTick;
        void localDayKey;
        return splitTodayTasksByStartTime(sections.schedule, new Date());
    }, [futureStartTick, localDayKey, sections.schedule]);
    const orderedTodayTasks = useMemo(() => (
        [...todayTaskGroups.ready, ...todayTaskGroups.laterToday]
    ), [todayTaskGroups]);
    const getTaskOrderLists = (groups: readonly TaskGroup[]): Task[][] => {
        const nextActionLists = effectiveNextGroupBy === 'none' ? [sections.nextActions] : groups.map((group) => group.tasks);
        return [
            focusedTasks,
            todayTaskGroups.ready,
            todayTaskGroups.laterToday,
            ...(matrixMode ? [...nextActionLists, sections.reviewDue] : [sections.reviewDue, ...nextActionLists]),
        ].map((tasks) => tasks.filter((task) => !recentlyCompletedById.has(task.id)));
    };
    const taskOrderLists = getTaskOrderLists(nextActionGroups);
    const saveTaskOrder = (orderedIds: string[]) => saveTaskOrderDrop(taskOrderLists, orderedIds);
    const reorderSection = taskOrder ? saveTaskOrder : undefined;
    const updateFocusSortBy = async (value: SortField) => {
        if (value === 'manual') {
            turnOnTaskOrder(taskOrderLists);
            return;
        }
        try {
            if (taskOrder) {
                await turnOffTaskOrder();
                if (value === ownSortBy) return;
            }
            unbindSavedFilter();
            await updateSettingsFromLatest((latest) => ({ gtd: { ...latest.gtd, focusSortBy: value } }));
        } catch (error) {
            reportError('Failed to save Focus sort', error);
        }
    };
    const setCollapsedGroups = useCallback<SetFocusCollapsedGroups>((updater) => {
        setPersistedViewState((current) => ({
            ...current,
            collapsedGroups: updater(current.collapsedGroups),
        }));
    }, [setPersistedViewState]);
    const [highlightReveal, setHighlightReveal] = useState<FocusHighlightReveal | null>(null);
    const revealedHighlightTaskIdRef = useRef<string | null>(null);
    const shownCollapsedGroups = useMemo(() => {
        const revealedGroupId = highlightReveal?.groupId;
        const saved = persistedViewState.collapsedGroups;
        if (!revealedGroupId) return saved;
        return Object.fromEntries(Object.entries(saved).map(([axis, groupIds]) => [
            axis,
            groupIds.filter((groupId) => groupId !== revealedGroupId),
        ])) as CollapsedGroups<AgendaGroupBy>;
    }, [highlightReveal?.groupId, persistedViewState.collapsedGroups]);
    const {
        collapsedGroupIds: collapsedNextActionGroupIds,
        getSectionDomId: getNextActionSectionDomId,
        toggleGroup: toggleSavedNextActionGroup,
        visibleTasks: visibleNextActions,
    } = useTaskGroupCollapse({
        axis: effectiveNextGroupBy,
        groups: nextActionGroups,
        tasks: sections.nextActions,
        idPrefix: 'agenda-next-group',
        collapsedGroups: shownCollapsedGroups,
        setCollapsedGroups,
    });
    const toggleNextActionGroup = useCallback((groupId: string) => {
        if (highlightReveal?.groupId === groupId) {
            setHighlightReveal({ ...highlightReveal, groupId: null });
            return;
        }
        toggleSavedNextActionGroup(groupId);
    }, [highlightReveal, toggleSavedNextActionGroup]);
    const getProjectDeadlineLabel = useCallback((taskId: string) => (
        getProjectDeadlineBoostLabel(sections.projectDeadlineBoosts.get(taskId), resolveText)
    ), [resolveText, sections.projectDeadlineBoosts]);
    const visibleOtherSectionKeys: FocusSectionKey[] = [];
    if (sections.schedule.length > 0) visibleOtherSectionKeys.push('schedule');
    if (sections.reviewDue.length > 0) visibleOtherSectionKeys.push('reviewDue');
    if (sections.nextActions.length > 0) visibleOtherSectionKeys.push('nextActions');
    if (sections.upcoming.length > 0) visibleOtherSectionKeys.push('upcoming');
    if (reviewDueProjects.length > 0) visibleOtherSectionKeys.push('reviewProjects');
    const sectionsKeptOpen = useMemo(() => {
        void localDayKey;
        const now = new Date();
        return new Set<FocusSectionKey>((['schedule', 'reviewDue', 'nextActions', 'upcoming'] as const)
            .filter((sectionKey) => holdsOverdueOrDueTodayWork(liveSections[sectionKey], now)));
    }, [liveSections, localDayKey]);
    const savedExpandedSections = useMemo(() => (focusOnly
        ? Object.fromEntries(Object.entries(storedExpandedSections)
            .map(([sectionKey, open]) => [sectionKey, open || sectionsKeptOpen.has(sectionKey as FocusSectionKey)])) as Record<FocusSectionKey, boolean>
        : storedExpandedSections), [focusOnly, sectionsKeptOpen, storedExpandedSections]);
    const expandedSections = useMemo(() => (highlightReveal?.section
        ? { ...savedExpandedSections, [highlightReveal.section]: true }
        : savedExpandedSections), [highlightReveal?.section, savedExpandedSections]);
    const canToggleOtherSections = visibleOtherSectionKeys.length > 0;
    const collapseOtherSections = !focusOnly;


    const visibleTasks = useMemo(() => {
        const visible = expandedSections.focus ? [...focusedTasks] : [];
        if (expandedSections.schedule) visible.push(...orderedTodayTasks);
        if (expandedSections.reviewDue) visible.push(...sections.reviewDue);
        if (expandedSections.nextActions) visible.push(...visibleNextActions);
        if (expandedSections.upcoming) visible.push(...sections.upcoming);
        return Array.from(new Map(visible
            .filter((task) => tasksById.has(task.id))
            .map((task) => [task.id, task])).values());
    }, [
        expandedSections,
        focusedTasks,
        orderedTodayTasks,
        sections,
        visibleNextActions,
        tasksById,
    ]);
    const visibleTaskIds = useMemo(() => visibleTasks.map((task) => task.id), [visibleTasks]);
    const selectableTaskIds = useMemo(
        () => (recentlyCompletedById.size === 0 ? visibleTaskIds : visibleTaskIds.filter((id) => !recentlyCompletedById.has(id))),
        [recentlyCompletedById, visibleTaskIds],
    );
    const highlightedTaskVisible = highlightTaskId !== null && visibleTaskIds.includes(highlightTaskId);

    useEffect(() => {
        if (!highlightTaskId) {
            revealedHighlightTaskIdRef.current = null;
            return;
        }
        if (highlightedTaskVisible || revealedHighlightTaskIdRef.current === highlightTaskId) return;
        const holdsHighlight = (tasks: readonly Task[]) => tasks.some((task) => task.id === highlightTaskId);
        const sectionTasks: [FocusSectionKey, readonly Task[]][] = [
            ['focus', focusedTasks],
            ['schedule', sections.schedule],
            ['reviewDue', sections.reviewDue],
            ['nextActions', sections.nextActions],
            ['upcoming', sections.upcoming],
        ];
        const sectionKey = sectionTasks.find(([, tasks]) => holdsHighlight(tasks))?.[0];
        if (!sectionKey) {
            if (hasTaskFilters && holdsHighlight(activeTasks)) clearAllFilters();
            return;
        }
        revealedHighlightTaskIdRef.current = highlightTaskId;
        const holdingGroup = sectionKey === 'nextActions'
            ? nextActionGroups.find((group) => holdsHighlight(group.tasks))
            : undefined;
        setHighlightReveal({ section: sectionKey, groupId: holdingGroup?.id ?? null });
    }, [
        activeTasks,
        clearAllFilters,
        focusedTasks,
        hasTaskFilters,
        highlightTaskId,
        highlightedTaskVisible,
        nextActionGroups,
        sections,
    ]);

    useEffect(() => {
        if (!highlightTaskId) return;
        const el = document.querySelector(`[data-task-id="${highlightTaskId}"]`) as HTMLElement | null;
        if (el && typeof (el as any).scrollIntoView === 'function') {
            el.scrollIntoView({ block: 'center' });
        }
        focusTaskRowWhenMounted(highlightTaskId);
        const timer = window.setTimeout(() => setHighlightTask(null), 4000);
        return () => window.clearTimeout(timer);
    }, [highlightTaskId, highlightedTaskVisible, setHighlightTask]);
    const {
        activeAction,
        allVisibleTasksSelected,
        clearTaskSelection,
        deleteSelectedTasks,
        exportSelectedTasks,
        isExporting,
        multiSelectedIds,
        moveSelectedTasks,
        organizeSelectedTasks,
        selectedIdsArray,
        replaceSelection,
        selectionMode,
        selectAllVisibleTasks,
        toggleMultiSelect,
        toggleSelectionMode,
        updateSelectedTaskTokens,
    } = useTaskSelection(selectableTaskIds, {
        batchDeleteTasks,
        batchMoveTasks,
        batchUpdateTasks,
        restoreTask,
        showToast,
        t,
        tasksById,
        undoNotificationsEnabled: settings?.undoNotificationsEnabled !== false,
    });
    const removableTagOptions = useMemo(
        () => collectBulkTaskTokens(selectedIdsArray, tasksById, 'tags'),
        [selectedIdsArray, tasksById],
    );
    const handleApplyTaskBulkOrganize = useCallback(async (input: BulkOrganizeTaskUpdateInput) => {
        await organizeSelectedTasks(input, { afterSuccess: () => setBulkOrganizeOpen(false) });
    }, [organizeSelectedTasks]);
    const [selectedTaskIndex, setSelectedTaskIndex] = useState(0);
    useTaskListScope({
        getTasks: () => visibleTasks,
        getSelectedIds: () => multiSelectedIds,
        toggleSelect: (task) => toggleMultiSelect(task.id),
        setSelectedIds: replaceSelection,
        getSelectedIndex: () => selectedTaskIndex,
        setSelectedIndex: setSelectedTaskIndex,
        t,
        getRecentlyCompletedFrom: (taskId) => recentlyCompletedById.get(taskId),
        moveTasks: (taskIds, direction) => {
            if (taskOrder) {
                const openGroups = nextActionGroups.filter((group) => !collapsedNextActionGroupIds.has(group.id));
                return planTaskOrderMove(taskOrderLists, getTaskOrderLists(openGroups), taskIds, direction);
            }
            const focusIds = liveSections.focusedTasks.map((task) => task.id);
            if (!focusDragEnabled || !taskIds.every((id) => focusIds.includes(id))) return 'sorted';
            const plan = planKeyboardMove([focusIds], taskIds, direction);
            if (!plan) return null;
            const nextIds = plan.groups[0];
            const writeFocusOrder = async (orderedIds: string[]) => {
                const result = await reorderFocusedTasks(orderedIds);
                if (!result.success) throw new Error(result.error || 'Failed to reorder focus');
            };
            return {
                mergeKey: `focus:${taskIds.join(',')}`,
                position: nextIds.indexOf(taskIds[0]) + 1,
                count: nextIds.length,
                commit: () => writeFocusOrder(nextIds),
                restore: () => writeFocusOrder(focusIds),
            };
        },
    });

    const handleToggleFocus = useCallback((taskId: string) => {
        const task = tasksById.get(taskId);
        if (!task) return;


        const action = useTaskStore.getState().getFocusStarAction(task);
        if (!action.canToggle) {
            const blockedText = getFocusStarBlockedText(t, action, focusTaskLimit);
            if (blockedText) showToast(blockedText, 'info');
            return;
        }
        void updateTask(taskId, action.patch).then((result) => {
            if (!result.success) showToast(result.error || t('task.updateFailed'), 'error');
        });
    }, [focusTaskLimit, showToast, t, tasksById, updateTask]);

    const buildFocusToggle = useCallback((task: Task) => {
        const isFocused = Boolean(task.isFocusedToday);
        const queued = isTaskFutureFocusCandidate(task);


        const canToggle = isFocused || queued || focusedCount < focusTaskLimit;
        const title = isFocused
            ? t('agenda.removeFromFocus')
            : !queued && focusedCount >= focusTaskLimit
                ? formatFocusTaskLimitText(t('agenda.maxFocusItems'), focusTaskLimit)
                : t('agenda.addToFocus');
        return {
            isFocused,
            canToggle,
            onToggle: () => handleToggleFocus(task.id),
            title,
            ariaLabel: title,
            alwaysVisible: true,
        };
    }, [focusTaskLimit, focusedCount, handleToggleFocus, t]);

    const buildUpcomingFocusToggle = useCallback((task: Task) => {
        const toggle = buildFocusToggle(task);
        if (toggle.isFocused || isTaskFutureFocusCandidate(task)) return toggle;
        const title = getFocusStarBlockedText(t, { blockedReason: 'deferred' }, focusTaskLimit) ?? toggle.title;
        return { ...toggle, canToggle: false, title, ariaLabel: title };
    }, [buildFocusToggle, focusTaskLimit, t]);

    const toggleSection = useCallback((sectionKey: FocusSectionKey) => {
        if (highlightReveal?.section === sectionKey) setHighlightReveal({ ...highlightReveal, section: null });
        setPersistedViewState((current) => ({
            ...current,
            focusOnly: false,
            expandedSections: {
                ...savedExpandedSections,
                [sectionKey]: !expandedSections[sectionKey],
            },
        }));
    }, [expandedSections, highlightReveal, savedExpandedSections, setPersistedViewState]);
    const toggleOtherSections = useCallback(() => {
        setHighlightReveal(null);
        setPersistedViewState((current) => ({
            ...current,
            focusOnly: !current.focusOnly,
            expandedSections: {
                ...current.expandedSections,
                schedule: current.focusOnly,
                reviewDue: current.focusOnly,
                nextActions: current.focusOnly,
                upcoming: current.focusOnly,
                reviewProjects: current.focusOnly,
            },
        }));
    }, [setPersistedViewState]);
    const nextActionsCount = liveSections.nextActions.length;
    const hasAgendaContent = focusedCount > 0
        || focusedTasks.length > 0
        || sections.schedule.length > 0
        || sections.nextActions.length > 0
        || sections.upcoming.length > 0
        || sections.reviewDue.length > 0
        || reviewDueProjects.length > 0;
    const pomodoroTasks = (() => {
        const ordered = [
            ...focusedTasks,
            ...orderedTodayTasks,
            ...sections.nextActions,
            ...sections.reviewDue,
        ];
        const byId = new Map<string, Task>();
        ordered.forEach((task) => {
            if (task.deletedAt || recentlyCompletedById.has(task.id)) return;
            byId.set(task.id, task);
        });
        return Array.from(byId.values());
    })();
    const handleToggleDetails = useCallback(() => {
        if (showListDetails) {
            collapseAllTaskDetails();
            setListOptions({ showDetails: false });
            return;
        }
        setListOptions({ showDetails: true });
    }, [collapseAllTaskDetails, setListOptions, showListDetails]);
    const focusDndSensors = useSensors(
        useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
        useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
    );
    const focusDragAriaLabel = resolveText('projects.reorderTasks', 'Order');
    const matrixDragAriaLabel = resolveText('focus.matrix.dragHandle', 'Move to another quadrant');
    const [activeMatrixDragId, setActiveMatrixDragId] = useState<string | null>(null);
    const handleMatrixDragStart = useCallback((event: DragStartEvent) => setActiveMatrixDragId(String(event.active.id)), []);
    const handleMatrixDragCancel = useCallback(() => setActiveMatrixDragId(null), []);
    const handleMatrixDragEnd = useCallback((event: DragEndEvent) => {
        setActiveMatrixDragId(null);
        const taskId = String(event.active.id);
        const target = String(event.over?.id ?? '').replace(/^matrix:/, '') as FocusMatrixQuadrant;
        const task = tasksById.get(taskId);
        if (!task || !FOCUS_MATRIX_QUADRANTS.includes(target)) return;
        if (getFocusMatrixQuadrant(task, { now: new Date(), includeStartDates: focusIncludeStartDates }) === target) return;
        void updateTask(taskId, { priority: FOCUS_MATRIX_PRIORITY_BY_QUADRANT[target] }).then((result) => {
            if (!result.success) showToast(result.error || t('task.updateFailed'), 'error');
        });
    }, [focusIncludeStartDates, showToast, t, tasksById, updateTask]);
    const activeMatrixDragTask = activeMatrixDragId ? tasksById.get(activeMatrixDragId) ?? null : null;
    const focusReorderGroups = [{ tasks: liveSections.focusedTasks }];
    const focusListBody = (focusDragEnabled || taskOrder) && !selectionMode ? (
        <TaskReorderArea
            groups={focusReorderGroups}
            dropInsideGroupOnly={Boolean(taskOrder)}
            onReorder={taskOrder ? saveTaskOrder : (orderedIds) => { void Promise.resolve(reorderFocusedTasks(orderedIds)).catch(() => undefined); }}
        >
            <div className="divide-y divide-divider">
                {focusedTasks.map(task => (recentlyCompletedById.has(task.id) ? (
                    <StoreTaskItem
                        key={task.id}
                        taskId={task.id}
                        buildFocusToggle={buildFocusToggle}
                        showProjectBadgeInActions={false}
                        relativeScheduleDates
                        compactMetaEnabled={showListDetails}
                        recentlyCompletedFrom={recentlyCompletedById.get(task.id)}
                        dragHandle={DRAG_HANDLE_SPACER}
                    />
                ) : (
                    <SortableStoreTaskRow
                        key={task.id}
                        taskId={task.id}
                        dragAriaLabel={focusDragAriaLabel}
                        onToggleSelectId={toggleMultiSelect}
                        buildFocusToggle={buildFocusToggle}
                        showProjectBadgeInActions={false}
                        relativeScheduleDates
                        compactMetaEnabled={showListDetails}
                        enableDoubleClickEdit
                    />
                )))}
            </div>
        </TaskReorderArea>
    ) : (
        <div className="divide-y divide-divider">
            {focusedTasks.map(task => (
                <StoreTaskItem
                    key={task.id}
                    taskId={task.id}
                    selectionMode={selectionMode}
                    isMultiSelected={multiSelectedIds.has(task.id)}
                    onToggleSelectId={toggleMultiSelect}
                    buildFocusToggle={buildFocusToggle}
                    showProjectBadgeInActions={false}
                    relativeScheduleDates
                    compactMetaEnabled={showListDetails}
                    enableDoubleClickEdit
                    recentlyCompletedFrom={recentlyCompletedById.get(task.id)}
                    dragHandle={selectionMode ? undefined : DRAG_HANDLE_SPACER}
                />
            ))}
        </div>
    );

    const renderNextActionGroup = (group: TaskGroup, index: number, quadrant: FocusMatrixQuadrant | null) => {
        const collapsed = collapsedNextActionGroupIds.has(group.id);
        const controlsId = getNextActionSectionDomId(group, index);
        const body = (
            <>
                <GroupedTaskSectionHeader
                    group={group}
                    collapsed={collapsed}
                    controlsId={controlsId}
                    onToggleGroup={toggleNextActionGroup}
                />
                {group.description && !collapsed && (
                    <p className="px-3 pt-2 text-xs text-muted-foreground">{group.description}</p>
                )}
                {!collapsed && (
                    <div
                        id={controlsId}
                        data-fold-member={controlsId}
                        className={cn(quadrant && '[@container_(min-width:44rem)]:max-h-[26rem] [@container_(min-width:44rem)]:overflow-y-auto')}
                    >
                        <TaskGroupShowsContext.Provider value={group.shows}>
                            <AgendaTaskList
                                recentlyCompleted={recentlyCompletedById}
                                tasks={group.tasks}
                                buildFocusToggle={buildFocusToggle}
                                getProjectDeadlineLabel={getProjectDeadlineLabel}
                                getAppearsAtLabel={quadrant ? getScheduleAppearsAtLabel : undefined}
                                dragAriaLabel={quadrant ? matrixDragAriaLabel : undefined}
                                onReorder={quadrant ? undefined : reorderSection}
                                showListDetails={showListDetails}
                                highlightTaskId={highlightTaskId}
                                selectionMode={selectionMode}
                                multiSelectedIds={multiSelectedIds}
                                onToggleSelect={toggleMultiSelect}
                            />
                        </TaskGroupShowsContext.Provider>
                    </div>
                )}
            </>
        );
        const className = 'overflow-hidden rounded-lg border border-divider bg-card/40';
        return quadrant
            ? <MatrixQuadrantDropZone key={group.id} quadrant={quadrant} className={className}>{body}</MatrixQuadrantDropZone>
            : <div key={group.id} className={className}>{body}</div>;
    };

    const nextActionsSection = (
        <>
        {effectiveNextGroupBy === 'none' ? (
            sections.nextActions.length > 0 && (
                <AgendaCollapsibleSection
                    title={t('agenda.nextActions')}
                    icon={ArrowRight}
                    color="text-muted-foreground"
                    count={liveSections.nextActions.length}
                    expanded={expandedSections.nextActions}
                    onToggle={() => toggleSection('nextActions')}
                    controlsId="agenda-section-nextActions"
                >
                    <AgendaTaskList
                        recentlyCompleted={recentlyCompletedById}
                        tasks={sections.nextActions}
                        onReorder={reorderSection}
                        buildFocusToggle={buildFocusToggle}
                        getProjectDeadlineLabel={getProjectDeadlineLabel}
                        showListDetails={showListDetails}
                        highlightTaskId={highlightTaskId}
                        selectionMode={selectionMode}
                        multiSelectedIds={multiSelectedIds}
                        onToggleSelect={toggleMultiSelect}
                    />
                </AgendaCollapsibleSection>
            )
        ) : (
            sections.nextActions.length > 0 && (
                <AgendaCollapsibleSection
                    title={t('agenda.nextActions')}
                    icon={ArrowRight}
                    color="text-muted-foreground"
                    count={liveSections.nextActions.length}
                    expanded={expandedSections.nextActions}
                    onToggle={() => toggleSection('nextActions')}
                    controlsId="agenda-section-nextActions"
                >
                    {matrixMode ? (
                        <DndContext
                            sensors={focusDndSensors}
                            collisionDetection={pointerWithin}
                            onDragStart={handleMatrixDragStart}
                            onDragCancel={handleMatrixDragCancel}
                            onDragEnd={handleMatrixDragEnd}
                        >
                            <div className="[container-type:inline-size]">
                                <div data-testid="focus-matrix-grid" className="grid gap-2 [@container_(min-width:44rem)]:grid-cols-2">
                                    {FOCUS_MATRIX_QUADRANTS.map((quadrant) => {
                                        const index = nextActionGroups.findIndex((group) => group.id === `matrix:${quadrant}`);
                                        if (index >= 0) return renderNextActionGroup(nextActionGroups[index], index, quadrant);
                                        const empty = matrixEmptyGroups.find((group) => group.id === `matrix:${quadrant}`);
                                        return empty ? (
                                            <MatrixQuadrantDropZone
                                                key={empty.id}
                                                quadrant={quadrant}
                                                className="hidden overflow-hidden rounded-lg border border-dashed border-divider bg-card/20 [@container_(min-width:44rem)]:block"
                                            >
                                                <div data-testid={`focus-matrix-empty-${quadrant}`}>
                                                    <GroupedTaskSectionHeader group={empty} collapsed={false} />
                                                    {empty.description && <p className="px-3 pt-2 text-xs text-muted-foreground">{empty.description}</p>}
                                                    <p className="px-3 py-4 text-sm text-muted-foreground">
                                                        {resolveText('focus.matrix.empty', 'Drag a task here, or set its priority to this quadrant.')}
                                                    </p>
                                                </div>
                                            </MatrixQuadrantDropZone>
                                        ) : null;
                                    })}
                                </div>
                            </div>
                            <DragOverlay dropAnimation={null}>
                                {activeMatrixDragTask ? (
                                    <div className="pointer-events-none max-w-[280px] truncate rounded-lg border border-border bg-card px-3 py-2 text-sm shadow-lg">
                                        {activeMatrixDragTask.title}
                                    </div>
                                ) : null}
                            </DragOverlay>
                        </DndContext>
                    ) : (
                        <div className="space-y-2">
                            {nextActionGroups.map((group, index) => renderNextActionGroup(group, index, null))}
                        </div>
                    )}
                </AgendaCollapsibleSection>
            )
        )}
        </>
    );

    const todaysFocusSection = focusedCount > 0 || focusedTasks.length > 0 ? (
        <div
            data-testid="todays-focus-section"
            className="-mx-px space-y-card-gap rounded-lg border border-border bg-card py-card-gap"
        >
            <h3>
                <button
                    type="button"
                    onClick={() => toggleSection('focus')}
                    aria-expanded={expandedSections.focus}
                    aria-controls="agenda-section-focus"
                    data-fold-toggle="agenda-section-focus"
                    className="flex h-8 w-full items-center gap-2 rounded-md px-3 text-left font-semibold text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/40"
                >
                    {expandedSections.focus
                        ? <ChevronDown className="-me-1 h-4 w-6 text-muted-foreground" aria-hidden="true" />
                        : <ChevronRight className="-me-1 h-4 w-6 text-muted-foreground" aria-hidden="true" />}
                    <FocusStarIcon className="h-5 w-6" filled />
                    <span>{t('agenda.todaysFocus')}</span>
                    <span className="tabular-nums text-sm font-normal text-muted-foreground">
                        ({focusedCount}/{focusTaskLimit})
                    </span>
                </button>
            </h3>

            {focusHiddenByAreaLabel && <p className="px-3 pb-2 text-sm text-muted-foreground" data-testid="focus-hidden-by-area">{focusHiddenByAreaLabel}</p>}
            {expandedSections.focus && <div id="agenda-section-focus" data-fold-member="agenda-section-focus">{focusListBody}</div>}
        </div>
    ) : null;

    return (
        <ErrorBoundary>
            <ImpliedStatusContext.Provider value="next">
            <div className={cn("space-y-section w-full", LIST_END_GAP)} data-list-end>
            <AgendaHeader
                selectionMode={selectionMode}
                onToggleSelection={toggleSelectionMode}
                filterCount={activeFilterCount}
                filtersOpen={filtersOpen}
                nextActionsCount={nextActionsCount}
                nextGroupBy={effectiveNextGroupBy}
                focusSortBy={effectiveFocusSortBy}
                energyInUse={metadataFilterVisibility.energyLevel}
                hasSavedFilter={Boolean(activeSavedFilter)}
                canToggleOtherSections={canToggleOtherSections}
                collapseOtherSections={collapseOtherSections}
                onChangeGroupBy={updateFocusGroupBy}
                onChangeSortBy={(value) => { void updateFocusSortBy(value); }}
                onClearFilters={clearAllFilters}
                onToggleFilters={() => setFiltersOpen((prev) => !prev)}
                onToggleDetails={handleToggleDetails}
                onToggleOtherSections={toggleOtherSections}
                resolveText={resolveText}
                showListDetails={showListDetails}
                t={t}
            />
            {selectionMode && (
                <div className="space-y-3">
                    <BulkSelectionToolbar
                        selectionCount={selectedIdsArray.length}
                        totalCount={visibleTaskIds.length}
                        allSelected={allVisibleTasksSelected}
                        onSelectAll={selectAllVisibleTasks}
                        onClearSelection={clearTaskSelection}
                        t={t}
                    />
                    <ReviewBulkActions
                        selectionCount={selectedIdsArray.length}
                        moveToStatus={moveToStatus}
                        onMoveToStatus={async (status) => { await moveSelectedTasks(status, { afterSuccess: () => setMoveToStatus('') }); }}
                        onChangeMoveToStatus={setMoveToStatus}
                        onBulkOrganize={() => setBulkOrganizeOpen(true)}
                        onAddTag={() => setTagPromptOpen(true)}
                        onRemoveTag={() => setRemoveTagPickerOpen(true)}
                        disableRemoveTag={removableTagOptions.length === 0}
                        onExportCsv={() => { void exportSelectedTasks(); }}
                        isExporting={isExporting}
                        onDelete={() => { void deleteSelectedTasks({
                            confirm: () => requestConfirmation({
                                title: tFallback(t, 'common.delete', 'Delete'),
                                description: tFallback(t, 'list.confirmBatchDelete', 'Delete selected tasks?'),
                                confirmLabel: tFallback(t, 'common.delete', 'Delete'),
                                destructive: true,
                                cancelLabel: tFallback(t, 'common.cancel', 'Cancel'),
                            }),
                        }); }}
                        statusOptions={['inbox', 'next', 'waiting', 'someday', 'reference', 'done']}
                        t={t}
                    />
                </div>
            )}
            <ViewChrome>
                {savedFocusFilters.length > 0 && (
                    <div className="flex items-center gap-2 overflow-x-auto pb-1">
                        <button
                            type="button"
                            onClick={clearAllFilters}
                            aria-pressed={isDefaultFocusPerspective}
                            className={cn(
                                'shrink-0 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors',
                                isDefaultFocusPerspective
                                    ? 'border-primary bg-primary text-primary-foreground'
                                    : 'border-border bg-muted/50 text-muted-foreground hover:bg-muted hover:text-foreground',
                            )}
                        >
                            {resolveText('common.all', 'All')}
                        </button>
                        {savedFocusFilters.map((filter, index) => {
                            const isActive = activeSavedFilterId === filter.id;
                            return (
                                <SavedFocusFilterChip
                                    key={filter.id}
                                    filter={filter}
                                    isActive={isActive}
                                    canMoveEarlier={index > 0}
                                    canMoveLater={index < savedFocusFilters.length - 1}
                                    onApply={applySavedFocusFilter}
                                    onDelete={handleDeleteSavedFilter}
                                    onMove={handleMoveSavedFilter}
                                    resolveText={resolveText}
                                />
                            );
                        })}
                    </div>
                )}

            </ViewChrome>

            {pomodoroEnabled && <PomodoroPanel tasks={pomodoroTasks} />}

            <ViewChrome>
                {shouldRenderFiltersPanel && (
                    <AgendaFiltersPanel
                        anyDateRange={anyDateRange}
                        onAnyDateRangeChange={setAnyDateRange}
                        allTokens={allTokens}
                        activeFilterChips={activeFilterChips}
                        canSaveFilter={canSaveFocusPerspective}
                        contextMatchMode={effectiveContextMatchMode}
                        contextMatchModeLabels={{
                            title: resolveText('filters.contextMatchMode', 'Context match'),
                            any: resolveText('filters.matchAny', 'Any'),
                            all: resolveText('common.all', 'All'),
                        }}
                        tagMatchMode={effectiveTagMatchMode}
                        tagMatchModeLabels={{
                            title: resolveText('filters.tagMatchMode', 'Tag match'),
                            any: resolveText('filters.matchAny', 'Any'),
                            all: resolveText('common.all', 'All'),
                        }}
                        energyLevelOptions={energyLevelOptions}
                        formatEstimate={formatEstimate}
                        hasFilters={activeFilterCount > 0}
                        locationFilter={locationFilter}
                        showEnergyLevelFilters={showEnergyLevelFilters}
                        showLocationFilter={showLocationFilter}
                        onClearFilters={clearAllFilters}
                        onLocationChange={updateLocationFilter}
                        onSaveFilter={() => setSaveFilterPromptOpen(true)}
                        onContextMatchModeChange={updateContextMatchMode}
                        onTagMatchModeChange={updateTagMatchMode}
                        onSearchChange={setSearchQuery}
                        onToggleEnergy={toggleEnergyFilter}
                        onToggleFiltersOpen={() => setFiltersOpen((prev) => !prev)}
                        onToggleProject={toggleProjectFilter}
                        onTogglePriority={togglePriorityFilter}
                        onToggleTime={toggleTimeFilter}
                        onToggleToken={toggleTokenFilter}
                        showPriorityFilters={showPriorityFilters}
                        projectOptions={projectOptions}
                        priorityOptions={priorityOptions}
                        searchInputRef={filterInputRef}
                        searchQuery={searchQuery}
                        saveFilterLabel={resolveText('savedFilters.save', 'Save')}
                        selectedEnergyLevels={selectedEnergyLevels}
                        selectedProjects={selectedProjects}
                        excludedProjects={filterSelections.excludedProjects}
                        selectedPriorities={selectedPriorities}
                        selectedTimeEstimates={selectedTimeEstimates}
                        selectedTokens={selectedTokens}
                        excludedTokens={excludedTokens}
                        excludedStateLabel={resolveText('filters.excluded', 'Excluded')}
                        showNoProjectOption={showNoProjectOption}
                        showFiltersPanel={showFiltersPanel}
                        t={t}
                        timeEstimateOptions={timeEstimateOptions}
                        showTimeEstimateFilters={showTimeEstimateFilters}
                    />
                )}
            </ViewChrome>

            {error && (
                <div
                    role="alert"
                    className="flex items-start gap-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
                >
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                    <div className="min-w-0">
                        <p className="font-medium">{resolveText('errorBoundary.title', 'Something went wrong')}</p>
                        <p className="break-words text-destructive/90">{error}</p>
                    </div>
                </div>
            )}

            {todaysFocusSection}

            {                    }
            <div className="space-y-section">
                {sections.schedule.length > 0 && (
                    <AgendaCollapsibleSection
                        title={tFallback(t, 'focus.schedule', t('agenda.dueToday'))}
                        icon={Clock}
                        color="text-warning"
                        count={liveSections.schedule.length}
                        expanded={expandedSections.schedule}
                        onToggle={() => toggleSection('schedule')}
                        controlsId="agenda-section-schedule"
                    >
                        {todayTaskGroups.ready.length > 0 && (
                            <AgendaTaskList
                                recentlyCompleted={recentlyCompletedById}
                                tasks={todayTaskGroups.ready}
                                onReorder={reorderSection}
                                buildFocusToggle={buildFocusToggle}
                                getAppearsAtLabel={getScheduleAppearsAtLabel}
                                showListDetails={showListDetails}
                                highlightTaskId={highlightTaskId}
                                selectionMode={selectionMode}
                                multiSelectedIds={multiSelectedIds}
                                onToggleSelect={toggleMultiSelect}
                            />
                        )}
                        {todayTaskGroups.laterToday.length > 0 && (
                            <div className={cn(todayTaskGroups.ready.length > 0 && 'border-t border-divider')}>
                                <h4 className="pb-1 pe-3 ps-[4.5rem] pt-2 text-sm font-semibold text-muted-foreground">
                                    {resolveText('agenda.laterToday', 'Later today')}
                                </h4>
                                <AgendaTaskList
                                    recentlyCompleted={recentlyCompletedById}
                                    tasks={todayTaskGroups.laterToday}
                                    onReorder={reorderSection}
                                    buildFocusToggle={buildFocusToggle}
                                    getAppearsAtLabel={getScheduleAppearsAtLabel}
                                    showListDetails={showListDetails}
                                    highlightTaskId={highlightTaskId}
                                    selectionMode={selectionMode}
                                    multiSelectedIds={multiSelectedIds}
                                    onToggleSelect={toggleMultiSelect}
                                />
                            </div>
                        )}
                    </AgendaCollapsibleSection>
                )}

                {matrixMode && nextActionsSection}

                {sections.reviewDue.length > 0 && (
                    <AgendaCollapsibleSection
                        title={tFallback(t, 'agenda.reviewDue', 'Review Due')}
                        icon={Clock}
                        color="text-status-someday"
                        count={liveSections.reviewDue.length}
                        expanded={expandedSections.reviewDue}
                        onToggle={() => toggleSection('reviewDue')}
                        controlsId="agenda-section-reviewDue"
                    >
                        <AgendaTaskList
                            recentlyCompleted={recentlyCompletedById}
                            tasks={sections.reviewDue}
                            onReorder={reorderSection}
                            buildFocusToggle={buildFocusToggle}
                            showListDetails={showListDetails}
                            highlightTaskId={highlightTaskId}
                            selectionMode={selectionMode}
                            multiSelectedIds={multiSelectedIds}
                            onToggleSelect={toggleMultiSelect}
                        />
                    </AgendaCollapsibleSection>
                )}

                {!matrixMode && nextActionsSection}

                {sections.upcoming.length > 0 && (
                    <AgendaCollapsibleSection
                        title={getFocusUpcomingSectionTitle((key) => { const value = t(key); return value === key ? undefined : value; })}
                        icon={CalendarDays}
                        color="text-muted-foreground"
                        count={liveSections.upcoming.length}
                        expanded={expandedSections.upcoming}
                        onToggle={() => toggleSection('upcoming')}
                        controlsId="agenda-section-upcoming"
                    >
                        <AgendaTaskList
                            recentlyCompleted={recentlyCompletedById}
                            tasks={sections.upcoming}
                            buildFocusToggle={buildUpcomingFocusToggle}
                            getAppearsAtLabel={getUpcomingAppearsAtLabel}
                            showListDetails={showListDetails}
                            highlightTaskId={highlightTaskId}
                            selectionMode={selectionMode}
                            multiSelectedIds={multiSelectedIds}
                            onToggleSelect={toggleMultiSelect}
                        />
                    </AgendaCollapsibleSection>
                )}

                <AgendaProjectSection
                        areaById={areaById}
                    title={tFallback(t, 'agenda.reviewDueProjects', 'Projects to review')}
                    icon={Folder}
                    onProjectPress={handleOpenReviewProject}
                    projects={reviewDueProjects}
                    color="text-status-reference"
                    controlsId="agenda-section-reviewProjects"
                    expanded={expandedSections.reviewProjects}
                    onToggle={() => toggleSection('reviewProjects')}
                    t={t}
                    theme={settings?.theme}
                />
            </div>

            {!hasAgendaContent && (
                <div className="flex flex-col items-center gap-1 py-8 text-center text-muted-foreground">
                    <CheckCircle2 className="h-6 w-6 text-success/80" aria-hidden="true" strokeWidth={1.5} />
                    <p className="text-base font-medium text-foreground">{t('agenda.allClear')}</p>
                    <p className="text-sm">
                        {hasTaskFilters
                            ? t('filters.noMatch')
                            : hasAnyTasks ? t('agenda.noTasks') : t('agenda.emptyStart')}
                    </p>
                </div>
            )}
            <PromptModal
                isOpen={saveFilterPromptOpen}
                title={resolveText('savedFilters.saveTitle', 'Save filter')}
                description={resolveText('savedFilters.saveDescription', 'Name this Focus filter.')}
                placeholder={resolveText('savedFilters.namePlaceholder', 'Filter name')}
                defaultValue={saveFilterDefaultName}
                confirmLabel={resolveText('common.save', 'Save')}
                cancelLabel={t('common.cancel')}
                onConfirm={handleSaveFilterConfirm}
                onCancel={() => setSaveFilterPromptOpen(false)}
            />
            <TaskBulkOrganizeModal
                isOpen={bulkOrganizeOpen}
                selectedCount={selectedIdsArray.length}
                projects={projects}
                areas={areas}
                isApplying={activeAction === 'organize'}
                t={t}
                onCancel={() => setBulkOrganizeOpen(false)}
                onApply={handleApplyTaskBulkOrganize}
            />
            <PromptModal
                isOpen={tagPromptOpen}
                title={t('bulk.addTag')}
                description={t('bulk.addTag')}
                placeholder={t('bulk.tagPlaceholder')}
                defaultValue=""
                confirmLabel={t('common.save')}
                cancelLabel={t('common.cancel')}
                onCancel={() => setTagPromptOpen(false)}
                onConfirm={async (value) => {
                    const input = value.trim();
                    if (!input) return;
                    await updateSelectedTaskTokens('tags', input.startsWith('#') ? input : `#${input}`, 'add', {
                        afterNoop: () => setTagPromptOpen(false),
                        afterSuccess: () => setTagPromptOpen(false),
                    });
                }}
            />
            <TokenPickerModal
                isOpen={removeTagPickerOpen}
                title={t('bulk.removeTag')}
                description={t('bulk.removeTag')}
                tokens={removableTagOptions}
                placeholder={t('bulk.tagPlaceholder')}
                multiSelect
                confirmLabel={t('common.save')}
                cancelLabel={t('common.cancel')}
                onCancel={() => setRemoveTagPickerOpen(false)}
                onConfirm={async (values) => {
                    if (values.length === 0) return;
                    await updateSelectedTaskTokens('tags', values, 'remove', {
                        afterNoop: () => setRemoveTagPickerOpen(false),
                        afterSuccess: () => setRemoveTagPickerOpen(false),
                    });
                }}
            />
            {confirmModal}
            </div>
            </ImpliedStatusContext.Provider>
        </ErrorBoundary>
    );
}
