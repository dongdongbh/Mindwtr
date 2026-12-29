import { useState, useEffect, useLayoutEffect, useMemo, useCallback, useRef, type DragEvent, type KeyboardEvent } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
    useTaskStore,
    getLaterStepIds,
    selectContextsFilterTasks,
    countActiveFilterCriteria,
    getContextsSaveCriteria,
    CONTEXTS_FILTER_STATUSES,
    getFocusProjectFilterOptions,
    getTaskMetadataFilterVisibility,
    resolveFeatureFlags,
    normalizeSavedFilters,
    generateUUID,
    updateSettingsFromLatest,
    formatTimeEstimateFilterLabel,
    SAVED_FILTER_NO_PROJECT_ID,
    TIME_ESTIMATE_FILTER_OPTIONS,
    type SavedFilter,
    taskMatchesContextOrTagSelection,
    shallow,
    sortTasksBy,
    sortTasksBySavedFilterOrder,
    TASK_LIST_SORT_OPTIONS,
    withManualSortOption,
    translateWithFallback,
    type TaskSortBy,
    TaskStatus,
    getContextsAddTokenOptions,
    buildContextsTokenIndex,
    buildContextsViewFilterSections,
    getContextsChipLabels,
    getContextsTokenCount,
    collectBulkTaskTokens,
    normalizeBulkTaskTokenInput,
    flushPendingSave,
    formatI18nTemplate,
    tFallback,
    updateTaskFromLatest,
    selectContextsToken,
    toggleContextsToken,
    type BulkOrganizeTaskUpdateInput,
    type Task,
    type ContextOrTagMatchMode,
    type ContextsChipLabel,
} from '@mindwtr/core';
import { AtSign, CheckSquare, ChevronDown, ChevronRight, Filter, Hash, List, PanelLeftClose, PanelLeftOpen, Tag, type LucideIcon } from 'lucide-react';
import { TokenPickerModal } from '../TokenPickerModal';
import { PromptModal } from '../PromptModal';
import { AgendaFiltersPanel } from './agenda/AgendaFiltersPanel';
import { useTaskFilterSelections } from '@mindwtr/core/task-filter-selections';
import { BulkSelectionToolbar } from './list/BulkSelectionToolbar';
import { ListBulkActions } from './list/ListBulkActions';
import { TaskBulkOrganizeModal } from './list/TaskBulkOrganizeModal';
import { cn } from '../../lib/utils';
import { useLanguage } from '../../contexts/language-context';
import { usePerformanceMonitor } from '../../hooks/usePerformanceMonitor';
import { checkBudget } from '../../config/performanceBudgets';
import { useConfirmDialog } from '../../hooks/useConfirmDialog';
import { useLocalDayKey } from '../../hooks/useLocalDayKey';
import { useVisibleTaskContext } from '../../hooks/useVisibleTaskContext';
import { useTaskSelection } from './list/useTaskSelection';
import {
    LIST_VIRTUALIZATION_THRESHOLD,
    LIST_VIRTUAL_HEADER_ESTIMATE,
    LIST_VIRTUAL_OVERSCAN_ROWS,
    LIST_VIRTUAL_ROW_ESTIMATE,
    keepRowMounted,
} from './list/virtual-list';
import { StoreTaskItem } from './list/StoreTaskItem';
import { DRAG_HANDLE_SPACER, SortableStoreTaskRow } from './list/SortableStoreTaskRow';
import { TaskReorderArea, getReorderRowId } from './list/TaskReorderArea';
import { useSavedFilterTaskOrder } from './list/useSavedFilterTaskOrder';
import { useRecentlyCompletedRows } from './list/useRecentlyCompletedRows';
import { useTaskListScope } from './list/task-list-scope';
import { FocusModeFilterChip, ViewChrome } from './list/ViewChrome';
import { usePersistedViewState } from '../../hooks/usePersistedViewState';
import {
    CONTEXTS_VIEW_STATE_STORAGE_KEY,
    DEFAULT_CONTEXTS_VIEW_STATE,
    NO_CONTEXT_TOKEN,
    sanitizeContextsViewState,
    subscribeContextsTokenSelection,
    type ContextsViewGroupBy,
    type ContextsViewSelection,
} from '../../lib/contexts-view-state';
import { CONTEXTS_AXES, groupTasks, type TaskGroup } from './list/next-grouping';
import { GroupedTaskList } from './list/GroupedTaskSections';
import { useCollapsedGroupsViewState, useTaskGroupCollapse } from './list/useTaskGroupCollapse';
import { LIST_END_GAP, ToolbarButton, VIEW_FILTER_INPUT } from './list/list-toolbar';
import { ViewControls } from './list/ViewControls';
import { useUiStore } from '../../store/ui-store';
import { formatListItemCount, hasTaskEnergyLevel, resolveNonDoneTaskSortBy } from '@mindwtr/core';
import { CALENDAR_TASK_DRAG_MIME, getCalendarTaskDragTaskId } from '../../lib/calendar-task-drag';
import { showUndoToast } from '../../lib/undo-registry';
import { reportError } from '../../lib/report-error';

type BulkTokenPickerState = {
    field: 'tags' | 'contexts';
    action: 'add' | 'remove';
} | null;

const hasContext = (task: Task) => (task.contexts?.length || 0) > 0 || (task.tags?.length || 0) > 0;


const CONTEXTS_GROUP_COLLAPSE_STORAGE_KEY = 'mindwtr:view:contexts:groups:v1';
const CLEAR_SELECTION_OPTION = '__clear__';

export function ContextsView({ onSelectionChange }: { onSelectionChange?: (selection: ContextsViewSelection) => void } = {}) {
    const [sidebarCollapsed, setSidebarCollapsed] = usePersistedViewState(
        'mindwtr:view:contexts:sidebar-collapsed:v1', false,
        (value) => value === true,
    );
    const contextsLayoutRef = useRef<HTMLDivElement | null>(null);
    const [availableWidth, setAvailableWidth] = useState<number | null>(null);
    const isCompactLayout = availableWidth === null ? window.innerWidth < 1024 : availableWidth < 760;
    useEffect(() => {
        const layout = contextsLayoutRef.current;
        if (!layout) return;
        const measure = () => {
            const width = layout.clientWidth;
            if (width > 0) setAvailableWidth(width);
        };
        measure();
        window.addEventListener('resize', measure);
        const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
        observer?.observe(layout);
        return () => {
            window.removeEventListener('resize', measure);
            observer?.disconnect();
        };
    }, []);
    const perf = usePerformanceMonitor('ContextsView');
    const { tasksById, projects, sections, areas, settings, theme, undoNotificationsEnabled, updateSettings } = useTaskStore(
        (state) => ({
            tasksById: state._tasksById,
            projects: state.projects,
            sections: state.sections,
            areas: state.areas,
            settings: state.settings,
            theme: state.settings?.theme,
            undoNotificationsEnabled: state.settings?.undoNotificationsEnabled !== false,
            updateSettings: state.updateSettings,
        }),
        shallow
    );
    const batchMoveTasks = useTaskStore((state) => state.batchMoveTasks);
    const batchDeleteTasks = useTaskStore((state) => state.batchDeleteTasks);
    const batchUpdateTasks = useTaskStore((state) => state.batchUpdateTasks);
    const restoreTask = useTaskStore((state) => state.restoreTask);
    const { t } = useLanguage();
    const {
        showToast,
        showListDetails,
        setListOptions,
        collapseAllTaskDetails,
    } = useUiStore((state) => ({
        showToast: state.showToast,
        showListDetails: state.listOptions.showDetails,
        setListOptions: state.setListOptions,
        collapseAllTaskDetails: state.collapseAllTaskDetails,
    }), shallow);
    const [persistedViewState, setPersistedViewState] = usePersistedViewState(
        CONTEXTS_VIEW_STATE_STORAGE_KEY,
        DEFAULT_CONTEXTS_VIEW_STATE,
        sanitizeContextsViewState
    );
    const { collapsedGroups, setCollapsedGroups } = useCollapsedGroupsViewState(
        CONTEXTS_GROUP_COLLAPSE_STORAGE_KEY,
        CONTEXTS_AXES,
    );
    const selectedContexts = persistedViewState.selectedContexts;
    const noContextSelected = selectedContexts.includes(NO_CONTEXT_TOKEN);
    const matchMode = persistedViewState.matchMode;
    useLayoutEffect(() => {
        onSelectionChange?.({ selectedContexts, matchMode });
    }, [matchMode, onSelectionChange, selectedContexts]);
    const statusFilters = persistedViewState.statusFilters;
    const selectedStatusSet = useMemo(() => new Set(statusFilters), [statusFilters]);
    const energyInUse = useTaskStore((state) => hasTaskEnergyLevel(state.tasks));
    const sharedSortBy = resolveNonDoneTaskSortBy(settings?.taskSortBy, settings, energyInUse);
    const [searchQuery, setSearchQuery] = useState('');
    const [bulkTokenPicker, setBulkTokenPicker] = useState<BulkTokenPickerState>(null);
    const [bulkOrganizeOpen, setBulkOrganizeOpen] = useState(false);
    const [contextsCollapsed, setContextsCollapsed] = useState(false);
    const [tagsCollapsed, setTagsCollapsed] = useState(false);
    const [hoveredContext, setHoveredContext] = useState<string | null>(null);
    const pendingContextDrops = useRef(new Set<string>());
    useEffect(() => {
        const clearHover = () => setHoveredContext(null);
        window.addEventListener('dragend', clearHover);
        return () => window.removeEventListener('dragend', clearHover);
    }, []);
    const listScrollRef = useRef<HTMLDivElement>(null);
    const { requestConfirmation, confirmModal } = useConfirmDialog();
    const setSelectedContext = useCallback((value: string | null) => {
        setPersistedViewState((current) => ({
            ...current,
            selectedContexts: value ? [value] : [],
            matchMode: 'all',
        }));
    }, [setPersistedViewState]);
    const toggleSelectedContext = useCallback((value: string) => {
        setPersistedViewState((current) => {
            const next = toggleContextsToken(current.selectedContexts, value);
            return { ...current, selectedContexts: next, matchMode: next.length === 0 ? 'all' : current.matchMode };
        });
    }, [setPersistedViewState]);

    const pressContextToken = useCallback((value: string, additive: boolean) => {
        if (additive) {
            toggleSelectedContext(value);
            return;
        }
        setPersistedViewState((current) => ({
            ...current,
            selectedContexts: selectContextsToken(current.selectedContexts, value),
            matchMode: 'all',
        }));
    }, [setPersistedViewState, toggleSelectedContext]);
    const onContextTokenKeyDown = (value: string) => (event: KeyboardEvent<HTMLButtonElement>) => {
        if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return;
        event.preventDefault();
        pressContextToken(value, true);
    };
    const setMatchMode = useCallback((value: ContextOrTagMatchMode) => {
        setPersistedViewState((current) => ({ ...current, matchMode: value }));
    }, [setPersistedViewState]);
    const setStatusFilters = useCallback((updater: (current: TaskStatus[]) => TaskStatus[]) => {
        setPersistedViewState((current) => ({
            ...current,
            statusFilters: updater(current.statusFilters),
        }));
    }, [setPersistedViewState]);
    const clearStatusFilters = useCallback(() => {
        setStatusFilters(() => []);
    }, [setStatusFilters]);
    useLayoutEffect(() => subscribeContextsTokenSelection((selection) => {
        setPersistedViewState((current) => ({ ...current, ...selection }));
        setSearchQuery('');
    }), [setPersistedViewState]);


    const { projectById: projectMap, visibleTasks: activeTasks } = useVisibleTaskContext();
    const [filtersOpen, setFiltersOpen] = useState(false);
    const [saveFilterOpen, setSaveFilterOpen] = useState(false);
    const features = resolveFeatureFlags(settings);
    const filterVisibility = useMemo(() => getTaskMetadataFilterVisibility(activeTasks, {
        prioritiesEnabled: features.priorities, timeEstimatesEnabled: features.timeEstimates,
    }), [activeTasks, features.priorities, features.timeEstimates]);
    const savedContextFilters = useMemo(() => normalizeSavedFilters(settings?.savedFilters).filter((filter) =>
        !filter.deletedAt && (filter.view === 'contexts' || filter.view === 'all')), [settings?.savedFilters]);
    const filterSelections = useTaskFilterSelections({ view: 'list', t, visibility: filterVisibility,
        savedFilters: savedContextFilters, rawSavedFilters: settings?.savedFilters,
        getProjectLabel: (id) => id === SAVED_FILTER_NO_PROJECT_ID ? t('taskEdit.noProjectOption') : projectMap.get(id)?.title });
    const { taskOrder, turnOn: turnOnTaskOrder, turnOff: turnOffTaskOrder, saveDrop: saveTaskOrderDrop, planMove: planTaskOrderMove } = useSavedFilterTaskOrder(filterSelections.activeSavedFilterId);
    const sortBy: TaskSortBy | 'manual' = taskOrder ? 'manual' : sharedSortBy;
    const projectFilterOptions = useMemo(() => getFocusProjectFilterOptions(activeTasks, projects, t), [activeTasks, projects, t]);
    const contextCriteria = useMemo(() => ({ ...filterSelections.criteria,
        statuses: statusFilters.length ? statusFilters : undefined }), [filterSelections.criteria, statusFilters]);
    const saveCriteria = getContextsSaveCriteria({ ...filterSelections.currentCriteria,
        statuses: statusFilters.length ? statusFilters : undefined }, selectedContexts, matchMode, [searchQuery]);
    const canSaveContextFilter = saveCriteria !== null && !filterSelections.activeSavedFilter && !searchQuery.trim()
        && Boolean(selectedContexts.length || saveCriteria.contexts?.length || saveCriteria.tags?.length || saveCriteria.timeEstimates?.length);
    const changeContextStatus = (status: TaskStatus | 'all') => {
        const next = status === 'all' ? [] : statusFilters.includes(status) ? statusFilters.filter((value) => value !== status) : [...statusFilters, status];
        filterSelections.setStatusSelection(next);
        setStatusFilters(() => next);
    };
    const applyContextSavedFilter = (filter: SavedFilter) => {
        filterSelections.applySaved(filter);
        setPersistedViewState((current) => ({ ...current, selectedContexts: [], statusFilters: filter.criteria.statuses ?? [], matchMode: 'all' }));
        setSearchQuery('');
    };
    const saveContextFilter = (name: string) => {
        if (!canSaveContextFilter || !saveCriteria || !name.trim()) return;
        const stamp = new Date().toISOString();
        const filter: SavedFilter = { id: generateUUID(), name: name.trim(), view: 'contexts', criteria: saveCriteria,
            ...(sharedSortBy !== 'default' ? { sortBy: sharedSortBy } : {}), createdAt: stamp, updatedAt: stamp };
        void updateSettingsFromLatest((latest) => ({ savedFilters: [...(latest.savedFilters ?? []), filter] })).then(() => {
            applyContextSavedFilter(filter); setSaveFilterOpen(false);
        }).catch(() => undefined);
    };


    useEffect(() => {
        if (!perf.enabled) return;
        const timer = window.setTimeout(() => {
            checkBudget('ContextsView', perf.metrics, 'simple');
        }, 0);
        return () => window.clearTimeout(timer);
    }, [perf.enabled]);


    const hidesLaterSteps = contextCriteria.hideLaterSteps === true;
    const stepsDayKey = useLocalDayKey(hidesLaterSteps || filtersOpen);
    const scopedTasks = useMemo(() => {
        return selectContextsFilterTasks(activeTasks, contextCriteria, projects, sections);
    }, [activeTasks, contextCriteria, projects, sections, stepsDayKey]);
    const offersHideLaterSteps = useMemo(
        () => hidesLaterSteps || (filtersOpen && getLaterStepIds(activeTasks, { now: new Date(), projects, sections }).size > 0),
        [activeTasks, filtersOpen, hidesLaterSteps, projects, sections, stepsDayKey],
    );

    const tokenIndex = useMemo(() => buildContextsTokenIndex(scopedTasks, { includeFinished: true }), [scopedTasks]);
    const filterSections = useMemo(() => buildContextsViewFilterSections({
        contextTokens: tokenIndex.contextTokens,
        tagTokens: tokenIndex.tagTokens,
        selectedTokens: selectedContexts,
        searchQuery: '',
    }), [tokenIndex, selectedContexts]);
    const allContextTokens = filterSections.find((section) => section.kind === 'contexts')?.tokens ?? [];
    const allTagTokens = filterSections.find((section) => section.kind === 'tags')?.tokens ?? [];
    const allTokens = useMemo(() => [...allContextTokens, ...allTagTokens], [allContextTokens, allTagTokens]);

    const contextFilteredTasks = useMemo(() => {
        if (noContextSelected) return scopedTasks.filter((t) => !hasContext(t));
        if (selectedContexts.length > 0) return scopedTasks.filter(t => taskMatchesContextOrTagSelection(t, selectedContexts, matchMode));
        return scopedTasks.filter((t) => hasContext(t));
    }, [scopedTasks, selectedContexts, noContextSelected, matchMode]);
    const normalizedSearchQuery = searchQuery.trim().toLowerCase();
    const filteredTasks = useMemo(() => (normalizedSearchQuery
        ? contextFilteredTasks.filter((task) => task.title.toLowerCase().includes(normalizedSearchQuery))
        : contextFilteredTasks
    ), [contextFilteredTasks, normalizedSearchQuery]);
    const sortedTasks = useMemo(() => (taskOrder
        ? sortTasksBySavedFilterOrder(filteredTasks, taskOrder)
        : sortTasksBy(filteredTasks, sharedSortBy)
    ), [filteredTasks, sharedSortBy, taskOrder]);
    const groupBy = persistedViewState.groupBy;
    const setGroupBy = useCallback((value: ContextsViewGroupBy) => {
        setPersistedViewState((current) => ({
            ...current,
            groupBy: value,
        }));
    }, [setPersistedViewState]);
    const recentlyCompletedScope = useMemo(() => JSON.stringify([
        selectedContexts, noContextSelected, matchMode, normalizedSearchQuery, sortBy, groupBy, contextCriteria, settings?.filters,
    ]), [contextCriteria, groupBy, matchMode, noContextSelected, normalizedSearchQuery, selectedContexts, settings?.filters, sortBy]);
    const recentlyCompleted = useRecentlyCompletedRows(recentlyCompletedScope, sortedTasks);
    const listedTasks = recentlyCompleted.shown;
    const recentlyCompletedById = recentlyCompleted.retained;
    const dueDateGroupingDayKey = useLocalDayKey(groupBy === 'dueDate');
    const groupedTasks = useMemo<TaskGroup[]>(
        () => groupTasks(groupBy, { tasks: listedTasks, areas, projectMap, t, theme, recentlyCompleted: recentlyCompletedById, keepOrder: taskOrder !== null }),
        [areas, dueDateGroupingDayKey, groupBy, listedTasks, projectMap, recentlyCompletedById, t, taskOrder, theme],
    );
    const {
        collapsedGroupIds,
        getSectionDomId,
        toggleGroup,
        foldGroupOfTask,
        foldAllGroups,
        virtualRows: groupedVirtualRows,


        visibleTasks,
    } = useTaskGroupCollapse({
        axis: groupBy,
        groups: groupedTasks,
        tasks: listedTasks,
        idPrefix: 'contexts-group',
        collapsedGroups,
        setCollapsedGroups,
    });
    const reorderGroups = useMemo(() => (groupBy === 'none' ? [{ id: undefined, tasks: listedTasks }] : groupedTasks)
        .map(({ id, tasks }) => ({ id, tasks: tasks.filter((task) => !recentlyCompletedById.has(task.id)) })),
    [groupBy, groupedTasks, listedTasks, recentlyCompletedById]);
    const taskOrderLists = reorderGroups.map((group) => group.tasks);
    const [draggedRowId, setDraggedRowId] = useState<string | null>(null);
    const changeSortBy = async (value: TaskSortBy | 'manual') => {
        if (value === 'manual') {
            turnOnTaskOrder(taskOrderLists);
            return;
        }
        try {
            if (taskOrder) {
                await turnOffTaskOrder();
                if (value === sharedSortBy) return;
            }
            await updateSettings({ taskSortBy: value });
        } catch (error) {
            reportError('Failed to save the sort', error);
        }
    };
    const filteredTaskIds = useMemo(
        () => visibleTasks.filter((task) => !recentlyCompletedById.has(task.id)).map((task) => task.id),
        [recentlyCompletedById, visibleTasks],
    );
    const {
        activeAction,
        allVisibleTasksSelected,
        moveSelectedTasksToDestination,
        assignEnergyToSelectedTasks,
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
    } = useTaskSelection(filteredTaskIds, {
        batchDeleteTasks,
        batchMoveTasks,
        batchUpdateTasks,
        organizeScope: { areas, projects, settings, savedFilterId: filterSelections.activeSavedFilter?.id },
        restoreTask,
        showToast,
        t,
        tasksById,
        undoNotificationsEnabled,
    });


    const virtualRowCount = groupedVirtualRows?.length ?? listedTasks.length;
    const shouldVirtualize = virtualRowCount > LIST_VIRTUALIZATION_THRESHOLD;
    const draggedRowIndex = draggedRowId === null ? -1 : groupedVirtualRows
        ? groupedVirtualRows.findIndex((row) => row.kind === 'task' && getReorderRowId(row.task.id, row.group.id) === draggedRowId)
        : listedTasks.findIndex((task) => task.id === draggedRowId);
    const rowVirtualizer = useVirtualizer({
        rangeExtractor: draggedRowIndex < 0 ? undefined : keepRowMounted(draggedRowIndex),
        count: shouldVirtualize ? virtualRowCount : 0,
        getScrollElement: () => listScrollRef.current,
        estimateSize: (index) => (
            groupedVirtualRows?.[index]?.kind === 'header'
                ? LIST_VIRTUAL_HEADER_ESTIMATE
                : LIST_VIRTUAL_ROW_ESTIMATE
        ),
        overscan: LIST_VIRTUAL_OVERSCAN_ROWS,
        getItemKey: (index) => {
            const row = groupedVirtualRows?.[index];
            if (!row) return listedTasks[index]?.id ?? index;
            return row.kind === 'header'
                ? `group:${row.group.id}`
                : `task:${row.group.id}:${row.task.id}`;
        },
    });
    const addTagOptions = useMemo(
        () => getContextsAddTokenOptions(activeTasks, 'tags', settings),
        [activeTasks, settings]
    );
    const addContextOptions = useMemo(
        () => getContextsAddTokenOptions(activeTasks, 'contexts', settings),
        [activeTasks, settings]
    );

    const [selectedTaskIndex, setSelectedTaskIndex] = useState(0);
    useTaskListScope({
        getTasks: () => visibleTasks,
        getSelectedIds: () => multiSelectedIds,
        getSelectedIndex: () => selectedTaskIndex,
        setSelectedIndex: setSelectedTaskIndex,
        t,
        toggleSelect: (task) => toggleMultiSelect(task.id),
        setSelectedIds: replaceSelection,
        getRecentlyCompletedFrom: (taskId) => recentlyCompletedById.get(taskId),
        moveTasks: (taskIds, direction) => planTaskOrderMove(
            taskOrderLists,
            reorderGroups.filter(({ id }) => id === undefined || !collapsedGroupIds.has(id)).map((group) => group.tasks),
            taskIds,
            direction,
        ),
        foldGroup: foldGroupOfTask,
        foldAllGroups,
    });
    const removableTagOptions = useMemo(
        () => collectBulkTaskTokens(selectedIdsArray, tasksById, 'tags'),
        [selectedIdsArray, tasksById]
    );
    const removableContextOptions = useMemo(
        () => collectBulkTaskTokens(selectedIdsArray, tasksById, 'contexts'),
        [selectedIdsArray, tasksById]
    );

    const canReorderTasks = taskOrder !== null && !selectionMode;
    const reorderLabel = translateWithFallback(t, 'projects.reorderTasks', 'Order');
    const renderContextTask = useCallback((task: Task, group?: TaskGroup) => {
        const recentlyCompletedFrom = recentlyCompletedById.get(task.id);
        const rowProps = {
            taskId: task.id,
            selectionMode,
            isMultiSelected: multiSelectedIds.has(task.id),
            onToggleSelectId: toggleMultiSelect,
            showProjectBadgeInActions: false,
            compactMetaEnabled: showListDetails,
            recentlyCompletedFrom,
        };
        return canReorderTasks && !recentlyCompletedFrom ? (
            <SortableStoreTaskRow
                key={task.id}
                {...rowProps}
                rowId={getReorderRowId(task.id, group?.id)}
                dragAriaLabel={reorderLabel}
            />
        ) : (
            <StoreTaskItem key={task.id} {...rowProps} dragHandle={canReorderTasks ? DRAG_HANDLE_SPACER : undefined} />
        );
    }, [canReorderTasks, multiSelectedIds, recentlyCompletedById, reorderLabel, selectionMode, showListDetails, toggleMultiSelect]);

    const taskList = (
        <GroupedTaskList
            groups={groupedTasks}
            tasks={listedTasks}
            virtualRows={groupedVirtualRows}
            virtualizer={shouldVirtualize ? rowVirtualizer : null}
            collapsedGroupIds={collapsedGroupIds}
            onToggleGroup={toggleGroup}
            getSectionDomId={getSectionDomId}
            renderTask={renderContextTask}
        />
    );

    const handleToggleDetails = useCallback(() => {
        if (showListDetails) {
            collapseAllTaskDetails();
            setListOptions({ showDetails: false });
            return;
        }
        setListOptions({ showDetails: true });
    }, [collapseAllTaskDetails, setListOptions, showListDetails]);

    const handleBatchMove = moveSelectedTasks;

    const handleApplyBulkOrganize = async (input: BulkOrganizeTaskUpdateInput) => {
        await organizeSelectedTasks(input, { afterSuccess: () => setBulkOrganizeOpen(false) });
    };

    const handleBatchDelete = async () => {
        await deleteSelectedTasks({
            confirm: () => requestConfirmation({
                title: tFallback(t, 'common.delete', 'Delete'),
                description: tFallback(t, 'list.confirmBatchDelete', 'Delete selected tasks?'),
                confirmLabel: tFallback(t, 'common.delete', 'Delete'),
                destructive: true,
                cancelLabel: tFallback(t, 'common.cancel', 'Cancel'),
            }),
        });
    };

    const handleBatchRemoveTag = () => {
        if (selectedIdsArray.length === 0) return;
        setBulkTokenPicker({ field: 'tags', action: 'remove' });
    };

    const handleBatchPickTag = () => {
        if (selectedIdsArray.length === 0) return;
        setBulkTokenPicker({ field: 'tags', action: 'add' });
    };

    const handleBatchPickContext = (action: 'add' | 'remove') => {
        if (selectedIdsArray.length === 0) return;
        setBulkTokenPicker({ field: 'contexts', action });
    };

    const handleBatchRemoveContext = () => {
        if (selectedIdsArray.length === 0) return;
        setBulkTokenPicker({ field: 'contexts', action: 'remove' });
    };

    const handleBatchMoveToDestination = moveSelectedTasksToDestination;

    const handleBatchAssignEnergyLevel = assignEnergyToSelectedTasks;

    const removeTagLabelRaw = t('bulk.removeTag');
    const removeTagLabel = removeTagLabelRaw === 'bulk.removeTag' ? 'Remove tag' : removeTagLabelRaw;
    const tokenPickerTitle = (() => {
        if (!bulkTokenPicker) return '';
        if (bulkTokenPicker.field === 'tags') {
            return bulkTokenPicker.action === 'add' ? t('bulk.addTag') : removeTagLabel;
        }
        return bulkTokenPicker.action === 'add' ? t('bulk.addContext') : t('bulk.removeContext');
    })();
    const tokenPickerOptions = (() => {
        if (!bulkTokenPicker) return [] as string[];
        if (bulkTokenPicker.field === 'tags') {
            return bulkTokenPicker.action === 'add' ? addTagOptions : removableTagOptions;
        }
        return bulkTokenPicker.action === 'add' ? addContextOptions : removableContextOptions;
    })();
    const tokenPickerPlaceholder = bulkTokenPicker?.field === 'tags' ? '#tag' : '@context';

    const statusOptions: Array<{ value: TaskStatus | 'all'; label: string }> = [
        { value: 'all', label: tFallback(t, 'common.all', 'All') },
        { value: 'inbox', label: t('status.inbox') },
        { value: 'next', label: t('status.next') },
        { value: 'waiting', label: t('status.waiting') },
        { value: 'someday', label: t('status.someday') },
        { value: 'reference', label: t('status.reference') },
        { value: 'done', label: t('status.done') },
    ];
    const contextsLabel = tFallback(t, 'taskEdit.contextsLabel', 'Contexts');
    const tagsLabel = tFallback(t, 'taskEdit.tagsLabel', 'Tags');
    const allTokensLabel = `${contextsLabel} & ${tagsLabel}`;

    const contextDropLabel = (key: 'contexts.dropAdd' | 'contexts.dropAdded', context: string) =>
        formatI18nTemplate(t(key), { context });
    const acceptsContextDrop = (event: DragEvent<HTMLButtonElement>, context: string) => {
        if (!Array.from(event.dataTransfer.types).includes(CALENDAR_TASK_DRAG_MIME)) return false;
        const id = getCalendarTaskDragTaskId(event.dataTransfer);

        if (!id) return true;
        const task = useTaskStore.getState()._tasksById.get(id);
        return !!task && !task.deletedAt && !pendingContextDrops.current.has(id)
            && !task.contexts.some((token) => normalizeBulkTaskTokenInput(token, 'contexts') === context);
    };
    const handleContextDrop = async (event: DragEvent<HTMLButtonElement>, context: string) => {
        setHoveredContext(null);
        if (!acceptsContextDrop(event, context)) return;
        event.preventDefault();
        const id = getCalendarTaskDragTaskId(event.dataTransfer);
        if (!id) return;
        const task = useTaskStore.getState()._tasksById.get(id);
        if (!task || task.deletedAt) return;
        pendingContextDrops.current.add(id);
        try {

            const hasContext = (contexts: string[]) => contexts.some((token) => normalizeBulkTaskTokenInput(token, 'contexts') === context);
            const result = await updateTaskFromLatest(id, (latest) => (
                hasContext(latest.contexts) ? null : { contexts: [...latest.contexts, context] }
            ));
            if (!result.success) throw new Error(result.error);
            await flushPendingSave();
            let undone = false;
            const undo = async () => {
                if (undone || pendingContextDrops.current.has(id)) return;
                const latest = useTaskStore.getState()._tasksById.get(id);
                if (!latest || latest.deletedAt) {
                    undone = true;
                    return;
                }
                if (!hasContext(latest.contexts)) {
                    undone = true;
                    return;
                }
                pendingContextDrops.current.add(id);
                try {
                    const result = await updateTaskFromLatest(id, (current) => (hasContext(current.contexts)
                        ? { contexts: current.contexts.filter((token) => normalizeBulkTaskTokenInput(token, 'contexts') !== context) }
                        : null));
                    if (!result.success) throw new Error(result.error);
                    await flushPendingSave();
                    undone = true;
                } catch {
                    showToast(t('contexts.dropUndoFailed'), 'error');
                } finally {
                    pendingContextDrops.current.delete(id);
                }
            };
            const message = contextDropLabel('contexts.dropAdded', context);
            showUndoToast(message, () => { void undo(); }, t);
            if (useTaskStore.getState().settings?.undoNotificationsEnabled === false) showToast(message, 'success');
        } catch {
            showToast(t('contexts.dropFailed'), 'error');
        } finally {
            pendingContextDrops.current.delete(id);
        }
    };

    const renderTokenRow = (token: string, marker: '@' | '#', { label, depth }: ContextsChipLabel) => {
        const taskCount = getContextsTokenCount(tokenIndex, token);
        const context = normalizeBulkTaskTokenInput(token, 'contexts');
        const isHovered = marker === '@' && hoveredContext === token;
        return (
            <button
                key={token}
                type="button"
                onClick={(event) => pressContextToken(token, event.ctrlKey || event.metaKey)}
                onKeyDown={onContextTokenKeyDown(token)}
                onDragOver={marker === '@' ? (event) => {
                    if (!acceptsContextDrop(event, context)) {
                        setHoveredContext(null);
                        return;
                    }
                    event.preventDefault();
                    event.dataTransfer.dropEffect = 'move';
                    setHoveredContext(token);
                } : undefined}
                onDragLeave={marker === '@' ? (event) => {
                    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setHoveredContext(null);
                } : undefined}
                onDrop={marker === '@' ? (event) => { void handleContextDrop(event, context); } : undefined}
                aria-label={`${token} (${taskCount})`}
                aria-pressed={selectedContexts.includes(token)}
                title={depth > 0 ? token : undefined}
                className={cn(
                    "flex w-full items-center gap-2 rounded-lg p-2 text-left text-sm transition-colors",
                    selectedContexts.includes(token) || isHovered ? "bg-primary/10 text-primary font-medium" : "hover:bg-muted/40 text-foreground",
                    isHovered && "ring-2 ring-primary"
                )}
            >
                <span className="w-4 text-center text-muted-foreground">{marker}</span>
                <span className="flex-1 truncate" style={depth > 0 ? { paddingLeft: `${depth * 0.75}rem` } : undefined}>{isHovered ? contextDropLabel('contexts.dropAdd', context) : label.replace(marker === '@' ? /^@/ : /^#/, '')}</span>
                <span className="text-xs text-muted-foreground">
                    {taskCount}
                </span>
            </button>
        );
    };

    const renderTokenSection = ({
        label,
        tokens,
        marker,
        icon: Icon,
        collapsed,
        onToggle,
    }: {
        label: string;
        tokens: string[];
        marker: '@' | '#';
        icon: LucideIcon;
        collapsed: boolean;
        onToggle: () => void;
    }) => {
        const ToggleIcon = collapsed ? ChevronRight : ChevronDown;
        return (
            <div className="mt-3 border-t border-border/60 pt-3">
                <button
                    type="button"
                    onClick={onToggle}
                    aria-expanded={!collapsed}
                    aria-label={`${label} (${tokens.length})`}
                    className="flex w-full items-center gap-2 px-1 py-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground transition-colors hover:text-foreground"
                >
                    <ToggleIcon className="h-3.5 w-3.5" aria-hidden="true" />
                    <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                    <span className="flex-1 text-left">{label}</span>
                    <span>{tokens.length}</span>
                </button>
                {!collapsed && (
                    <div className="mt-1 space-y-1">
                        {getContextsChipLabels(tokens).map((chipLabel, index) => renderTokenRow(tokens[index], marker, chipLabel))}
                    </div>
                )}
            </div>
        );
    };

    const handleBulkTokenConfirm = async (values: string[]) => {
        if (!bulkTokenPicker || selectedIdsArray.length === 0) return;
        await updateSelectedTaskTokens(
            bulkTokenPicker.field,
            values,
            bulkTokenPicker.action,
            {
                afterNoop: () => setBulkTokenPicker(null),
                afterSuccess: () => setBulkTokenPicker(null),
            },
        );
    };

    const contextNavigation = (
        <div data-context-navigation-root id="contexts-sidebar-panel" hidden={sidebarCollapsed || isCompactLayout} className={cn("min-h-0 min-w-[13.5rem] w-[clamp(13.5rem,16vw,15.5rem)] flex-shrink-0 flex-col gap-4 border-r border-border pr-5 xl:pr-6", sidebarCollapsed || isCompactLayout ? "hidden" : "flex")}>
                        <div className="flex items-center justify-between">
                            <h2 className="text-xl font-bold tracking-tight">{t('contexts.title')}</h2>
                            <button type="button" onClick={() => setSidebarCollapsed(true)}
                                aria-label={t('contexts.collapseSidebar')} title={t('contexts.collapseSidebar')}
                                aria-expanded="true" aria-controls="contexts-sidebar-panel"
                                className="rounded-md p-1.5 text-muted-foreground hover:bg-muted/40 focus:outline-none focus:ring-2 focus:ring-primary/40">
                                <PanelLeftClose className="h-4 w-4" />
                            </button>
                        </div>

                        <div className="space-y-1 overflow-y-auto flex-1">
                            <button
                                type="button"
                                onClick={() => setSelectedContext(null)}
                                aria-label={`${allTokensLabel} (${scopedTasks.filter((t) => hasContext(t)).length})`}
                                className={cn(
                                    "flex w-full items-center gap-2 rounded-lg p-2 text-left text-sm transition-colors",
                                    selectedContexts.length === 0 ? "bg-primary/10 text-primary font-medium" : "hover:bg-muted/40 text-foreground"
                                )}
                            >
                                <Tag className="w-4 h-4" />
                                <span className="flex-1">{allTokensLabel}</span>
                                <span className="text-xs text-muted-foreground">
                                    {scopedTasks.filter((t) => hasContext(t)).length}
                                </span>
                            </button>

                            <button
                                type="button"
                                onClick={() => pressContextToken(NO_CONTEXT_TOKEN, false)}
                                aria-label={`${t('contexts.none')} (${scopedTasks.filter((t) => !hasContext(t)).length})`}
                                className={cn(
                                    "flex w-full items-center gap-2 rounded-lg p-2 text-left text-sm transition-colors",
                                    noContextSelected ? "bg-primary/10 text-primary font-medium" : "hover:bg-muted/40 text-foreground"
                                )}
                            >
                                <Tag className="w-4 h-4" />
                                <span className="flex-1">{t('contexts.none')}</span>
                                <span className="text-xs text-muted-foreground">
                                    {scopedTasks.filter((t) => !hasContext(t)).length}
                                </span>
                            </button>

                            {allTokens.length === 0 ? (
                                <div className="text-sm text-muted-foreground text-center py-8">
                                    {t('contexts.noContexts')}
                                </div>
                            ) : (
                                <>
                                    {renderTokenSection({
                                        label: contextsLabel,
                                        tokens: allContextTokens,
                                        marker: '@',
                                        icon: AtSign,
                                        collapsed: contextsCollapsed,
                                        onToggle: () => setContextsCollapsed((value) => !value),
                                    })}
                                    {renderTokenSection({
                                        label: tagsLabel,
                                        tokens: allTagTokens,
                                        marker: '#',
                                        icon: Hash,
                                        collapsed: tagsCollapsed,
                                        onToggle: () => setTagsCollapsed((value) => !value),
                                    })}
                                </>
                            )}
                            <div data-list-end className={LIST_END_GAP} aria-hidden="true" />
                        </div>
                    </div>
    );

    return (
        <>
            <PromptModal isOpen={saveFilterOpen} title={t('savedFilters.saveTitle')} placeholder={t('savedFilters.namePlaceholder')}
                defaultValue={selectedContexts.join(' + ')} confirmLabel={t('common.save')} cancelLabel={t('common.cancel')}
                onConfirm={saveContextFilter} onCancel={() => setSaveFilterOpen(false)} />
            <div className="h-full px-4 pt-3">
                <div ref={contextsLayoutRef} className={cn("mx-auto flex h-full w-full max-w-[84rem] min-w-0 2xl:max-w-[88rem]", !isCompactLayout && "gap-5 xl:gap-6")}>
                    {contextNavigation}

                    {                   }
                    <div className="min-w-0 flex-1 flex flex-col h-full overflow-hidden">
                        <header className="mb-6 flex flex-wrap items-center gap-3">
                            {sidebarCollapsed && !isCompactLayout && <button type="button" onClick={() => setSidebarCollapsed(false)}
                                aria-label={t('contexts.expandSidebar')} title={t('contexts.expandSidebar')}
                                aria-expanded="false" aria-controls="contexts-sidebar-panel"
                                className="inline-flex rounded-md p-1.5 text-muted-foreground hover:bg-muted/40 focus:outline-none focus:ring-2 focus:ring-primary/40">
                                <PanelLeftOpen className="h-4 w-4" />
                            </button>}
                            <div className="p-2 bg-primary/10 rounded-lg">
                                <Tag className="w-6 h-6 text-primary" />
                            </div>
                            <div className="min-w-0 flex-1">
                                <h2 className="truncate text-3xl font-bold tracking-tight">
                                    {noContextSelected ? t('contexts.none') : (selectedContexts.length ? selectedContexts.join(matchMode === 'any' ? ' / ' : ' + ') : allTokensLabel)}
                                </h2>
                                <p className="text-muted-foreground text-sm">
                                    {formatListItemCount(filteredTasks.length, 'task', t)}
                                </p>
                                <FocusModeFilterChip
                                    active={countActiveFilterCriteria(contextCriteria) > 0 || searchQuery.trim() !== ''}
                                    onClear={() => {
                                        filterSelections.clear();
                                        clearStatusFilters();
                                        setSearchQuery('');
                                    }}
                                    t={t}
                                    className="mt-1"
                                />
                            </div>
                            <div hidden={!isCompactLayout} className={cn("order-3 w-full", !isCompactLayout && "hidden")}>
                                <label htmlFor="contexts-token-select" className="sr-only">{allTokensLabel}</label>
                                <select
                                    id="contexts-token-select"
                                    value={noContextSelected
                                        ? NO_CONTEXT_TOKEN
                                        : selectedContexts.length === 1 ? selectedContexts[0] : ''}
                                    onChange={(event) => {
                                        const value = event.target.value;
                                        if (value === CLEAR_SELECTION_OPTION) setSelectedContext(null);
                                        else if (value === NO_CONTEXT_TOKEN) setSelectedContext(NO_CONTEXT_TOKEN);
                                        else if (value) toggleSelectedContext(value);
                                        else setSelectedContext(null);
                                    }}
                                    className="h-10 w-full rounded-lg border border-border bg-card px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
                                >
                                    <option value="">{allTokensLabel}</option>
                                    {(selectedContexts.length > 0 || noContextSelected) && (
                                        <option value={CLEAR_SELECTION_OPTION}>{t('filters.clear')}</option>
                                    )}
                                    <option value={NO_CONTEXT_TOKEN}>{t('contexts.none')}</option>
                                    <optgroup label={contextsLabel}>
                                        {allContextTokens.map((token) => <option key={token} value={token}>{token}</option>)}
                                    </optgroup>
                                    <optgroup label={tagsLabel}>
                                        {allTagTokens.map((token) => <option key={token} value={token}>{token}</option>)}
                                    </optgroup>
                                </select>
                                {selectedContexts.length > 0 && !noContextSelected && (
                                    <div className="mt-2 flex flex-wrap gap-2" aria-label={allTokensLabel}>
                                        {selectedContexts.map((token) => (
                                            <button
                                                key={token}
                                                type="button"
                                                onClick={() => toggleSelectedContext(token)}
                                                aria-label={`${t('filters.remove')} ${token}`}
                                                className="rounded-full border border-primary/30 bg-primary/10 px-2 py-1 text-xs text-primary focus:outline-none focus:ring-2 focus:ring-primary/40"
                                            >{token} ×</button>
                                        ))}
                                    </div>
                                )}
                            </div>
                            {selectedContexts.length > 1 && !noContextSelected && (
                                <div className="order-3 w-full lg:order-none lg:w-auto" role="group" aria-label={`${allTokensLabel} ${tFallback(t, 'filters.matchAny', 'Any')}/${tFallback(t, 'common.all', 'All')}`}>
                                    <div className="inline-flex rounded-lg border border-border bg-card p-0.5">
                                        {(['all', 'any'] as const).map((mode) => (
                                            <button
                                                key={mode}
                                                type="button"
                                                aria-pressed={matchMode === mode}
                                                onClick={() => setMatchMode(mode)}
                                                className={cn('rounded-md px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40',
                                                    matchMode === mode ? 'bg-primary text-primary-foreground' : 'text-foreground hover:bg-muted/40')}
                                            >{mode === 'all' ? tFallback(t, 'common.all', 'All') : tFallback(t, 'filters.matchAny', 'Any')}</button>
                                        ))}
                                    </div>
                                </div>
                            )}
                            <ViewChrome>
                                <div className="order-4 w-full lg:order-none lg:ml-auto lg:w-auto">
                                    <div className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2">
                                        <ToolbarButton active={filtersOpen} icon={<Filter className="h-3.5 w-3.5" />} onClick={() => {
                                            if (!filtersOpen && statusFilters.length === 0 && !filterSelections.activeSavedFilter) {
                                                filterSelections.setStatusSelection([...CONTEXTS_FILTER_STATUSES]);
                                                setStatusFilters(() => [...CONTEXTS_FILTER_STATUSES]);
                                            }
                                            setFiltersOpen((open) => !open);
                                        }}>{t('filters.label')}</ToolbarButton>
                                        <ToolbarButton
                                            active={selectionMode}
                                            data-task-selection-toggle
                                            onClick={toggleSelectionMode}
                                            aria-pressed={selectionMode}
                                            icon={<CheckSquare className="h-3.5 w-3.5" aria-hidden="true" />}
                                        >
                                            {selectionMode ? t('bulk.exitSelect') : t('bulk.select')}
                                        </ToolbarButton>
                                        <ViewControls
                                            sortBy={sortBy}
                                            defaultSortBy="default"
                                            sortByOptions={withManualSortOption(TASK_LIST_SORT_OPTIONS, Boolean(filterSelections.activeSavedFilter))}
                                            onChangeSortBy={(value) => { void changeSortBy(value); }}
                                            groupBy={groupBy}
                                            defaultGroupBy={DEFAULT_CONTEXTS_VIEW_STATE.groupBy}
                                            groupByOptions={CONTEXTS_AXES}
                                            onChangeGroupBy={setGroupBy}
                                            t={t}
                                        />
                                        <ToolbarButton
                                            active={showListDetails}
                                            onClick={handleToggleDetails}
                                            title={showListDetails
                                                ? tFallback(t, 'list.hideDetails', 'Hide details')
                                                : tFallback(t, 'list.showDetails', 'Show details')}
                                            icon={<List className="h-3.5 w-3.5" aria-hidden="true" />}
                                        >
                                            {showListDetails
                                                ? tFallback(t, 'list.hideDetails', 'Hide details')
                                                : tFallback(t, 'list.showDetails', 'Show details')}
                                        </ToolbarButton>
                                    </div>
                                </div>
                            </ViewChrome>
                        </header>
                        <ViewChrome>
                            {savedContextFilters.length > 0 && <div className="mb-3 flex flex-wrap gap-2">
                                {savedContextFilters.map((filter) => <button key={filter.id} type="button" aria-pressed={filterSelections.activeSavedFilterId === filter.id}
                                    className={cn('rounded-full border px-3 py-1.5 text-sm', filterSelections.activeSavedFilterId === filter.id ? 'bg-primary text-primary-foreground' : 'bg-muted')}
                                    onClick={() => {
                                        if (filterSelections.activeSavedFilterId === filter.id) {
                                            filterSelections.clear(); clearStatusFilters(); setSelectedContext(null);
                                        } else applyContextSavedFilter(filter);
                                    }}>{filter.name}</button>)}
                            </div>}
                            {filtersOpen && <div className="mb-4"><AgendaFiltersPanel t={t} showFiltersPanel={filtersOpen} onToggleFiltersOpen={() => setFiltersOpen(false)}
                                activeFilterChips={[
                                    ...filterSelections.chips.filter((chip) => !chip.id.startsWith('status:')).map((chip) => ({ ...chip, onRemove: chip.onPress })),
                                    ...statusFilters.map((status) => ({ id: `status:${status}`, label: t(`status.${status}`),
                                        onRemove: () => changeContextStatus(status) })),
                                ]}
                                hasFilters={countActiveFilterCriteria(contextCriteria) > 0} onClearFilters={() => { filterSelections.clear(); clearStatusFilters(); }}
                                allTokens={[]} showTokenFilters={false} selectedTokens={[]} excludedTokens={[]} onToggleToken={filterSelections.toggleToken}
                                contextMatchMode={filterSelections.contextMatchMode} tagMatchMode={filterSelections.tagMatchMode}
                                contextMatchModeLabels={{ title: '', any: '', all: '' }} tagMatchModeLabels={{ title: '', any: '', all: '' }}
                                onContextMatchModeChange={(mode) => filterSelections.setMatchMode('context', mode)} onTagMatchModeChange={(mode) => filterSelections.setMatchMode('tag', mode)}
                                projectOptions={projectFilterOptions.filter((project) => project.id !== SAVED_FILTER_NO_PROJECT_ID)}
                                showNoProjectOption={projectFilterOptions.some((project) => project.id === SAVED_FILTER_NO_PROJECT_ID)}
                                selectedProjects={filterSelections.projects} excludedProjects={filterSelections.excludedProjects} onToggleProject={filterSelections.cycleProject}
                                showPriorityFilters={filterVisibility.priority} priorityOptions={['low', 'medium', 'high', 'urgent']}
                                selectedPriorities={filterSelections.priorities} onTogglePriority={filterSelections.togglePriority}
                                showEnergyLevelFilters={filterVisibility.energyLevel} energyLevelOptions={['low', 'medium', 'high']}
                                selectedEnergyLevels={filterSelections.energyLevels} onToggleEnergy={filterSelections.toggleEnergyLevel}
                                showTimeEstimateFilters={filterVisibility.timeEstimate} timeEstimateOptions={TIME_ESTIMATE_FILTER_OPTIONS}
                                selectedTimeEstimates={filterSelections.timeEstimates} onToggleTime={filterSelections.toggleTimeEstimate}
                                formatEstimate={(value) => formatTimeEstimateFilterLabel(value, { t })}
                                showLocationFilter={filterVisibility.location} locationFilter={filterSelections.locationQuery} onLocationChange={filterSelections.setLocation}
                                searchQuery={searchQuery} onSearchChange={setSearchQuery} excludedStateLabel={t('filters.excluded')}
                                anyDateRange={filterSelections.anyDateRange} onAnyDateRangeChange={filterSelections.setAnyDateRange}
                                hideLaterSteps={hidesLaterSteps} onToggleHideLaterSteps={offersHideLaterSteps ? filterSelections.toggleHideLaterSteps : undefined}
                                canSaveFilter={canSaveContextFilter} onSaveFilter={() => setSaveFilterOpen(true)} saveFilterLabel={t('common.save')} /></div>}
                            <div className="mb-4 flex flex-wrap gap-2">
                                {statusOptions.map((option) => {
                                    const isActive = option.value === 'all'
                                        ? statusFilters.length === 0
                                        : selectedStatusSet.has(option.value);
                                    return (
                                        <button
                                            key={option.value}
                                            onClick={() => {
                                                changeContextStatus(option.value);
                                            }}
                                            className={cn(
                                                'rounded-full border px-3 py-1.5 text-xs font-medium transition-colors',
                                                isActive
                                                    ? 'border-primary bg-primary text-primary-foreground shadow-sm'
                                                    : 'border-border bg-muted/40 text-muted-foreground hover:bg-muted hover:text-foreground'
                                            )}
                                            aria-pressed={isActive}
                                        >
                                            {option.label}
                                        </button>
                                    );
                                })}
                            </div>
                            {!filtersOpen && <div className="mb-4">
                                <input
                                    type="text"
                                    data-view-filter-input
                                    placeholder={t('common.search')}
                                    aria-label={t('common.search')}
                                    value={searchQuery}
                                    onChange={(event) => setSearchQuery(event.target.value)}
                                    className={VIEW_FILTER_INPUT}
                                />
                            </div>}
                        </ViewChrome>

                        {selectionMode && (
                            <div className="mb-4">
                                <BulkSelectionToolbar
                                    selectionCount={selectedIdsArray.length}
                                    totalCount={filteredTaskIds.length}
                                    allSelected={allVisibleTasksSelected}
                                    onSelectAll={selectAllVisibleTasks}
                                    onClearSelection={clearTaskSelection}
                                    t={t}
                                />
                            </div>
                        )}

                        {selectionMode && selectedIdsArray.length > 0 && (
                            <div className="mb-4">
                                <ListBulkActions
                                    selectionCount={selectedIdsArray.length}
                                    onMoveToStatus={handleBatchMove}
                                    onMoveToDestination={handleBatchMoveToDestination}
                                    projects={projects}
                                    areas={areas}
                                    onBulkOrganize={() => setBulkOrganizeOpen(true)}
                                    onAssignEnergyLevel={handleBatchAssignEnergyLevel}
                                    onAddTag={handleBatchPickTag}
                                    onRemoveTag={handleBatchRemoveTag}
                                    disableRemoveTag={removableTagOptions.length === 0}
                                    onAddContext={() => handleBatchPickContext('add')}
                                    onRemoveContext={handleBatchRemoveContext}
                                    disableRemoveContext={removableContextOptions.length === 0}
                                    onExportCsv={() => { void exportSelectedTasks(); }}
                                    isExporting={isExporting}
                                    onDelete={handleBatchDelete}
                                    isDeleting={activeAction === 'delete'}
                                    t={t}
                                />
                            </div>
                        )}

                        <div
                            ref={listScrollRef}
                            className="flex-1 min-h-0 overflow-y-auto pr-2"
                        >
                            <div data-list-end className={LIST_END_GAP}>
                            {listedTasks.length > 0 ? (
                                canReorderTasks ? (
                                    <TaskReorderArea
                                        groups={reorderGroups}
                                        dropInsideGroupOnly
                                        onDraggedRowChange={setDraggedRowId}
                                        onReorder={(orderedIds) => saveTaskOrderDrop(taskOrderLists, orderedIds)}
                                    >
                                        {taskList}
                                    </TaskReorderArea>
                                ) : taskList
                            ) : (
                                <div className="px-1 py-8 text-left text-sm text-muted-foreground">
                                    {normalizedSearchQuery ? t('filters.noMatch') : t('contexts.noTasks')}
                                </div>
                            )}
                            </div>
                        </div>
                    </div>
                </div>
            </div>
            <TaskBulkOrganizeModal
                isOpen={bulkOrganizeOpen}
                selectedCount={selectedIdsArray.length}
                projects={projects}
                areas={areas}
                isApplying={activeAction === 'organize'}
                t={t}
                onCancel={() => setBulkOrganizeOpen(false)}
                onApply={handleApplyBulkOrganize}
            />
            <TokenPickerModal
                isOpen={bulkTokenPicker !== null}
                title={tokenPickerTitle}
                description={tokenPickerTitle}
                tokens={tokenPickerOptions}
                placeholder={tokenPickerPlaceholder}
                allowCustomValue={bulkTokenPicker?.action === 'add'}
                multiSelect={bulkTokenPicker?.action === 'remove'}
                confirmLabel={t('common.save')}
                cancelLabel={t('common.cancel')}
                onCancel={() => setBulkTokenPicker(null)}
                onConfirm={handleBulkTokenConfirm}
            />
            {confirmModal}
        </>
    );
}
