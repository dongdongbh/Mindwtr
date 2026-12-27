


import type { DateFormatter } from './date';
import {
    applyFocusSavedFilter,
    DEFAULT_FOCUS_CONTROL_STATE,
    getFocusGroupByLabel,
    getFocusGroupByOptions,
    FOCUS_GROUP_BY_OPTIONS,
    getFocusReorderPositionLabel,
    getFocusReorderSecondaryLabel,
    getFocusSaveFilterName,
    getFocusSortByLabel,
    getFocusSortOptions,
    moveFocusReorderTask,
    planFocusFilterCriterionRemoval,
    planFocusFilterDelete,
    planFocusFilterMove,
    planFocusFilterSave,
    normalizeFocusSortBy,
    planFocusGroupChange,
    planFocusSortChange,
    type FocusControlEdit,
    type FocusControlsModel,
    type FocusControlState,
    type FocusFilterMoveDirection,
} from './focus-controls';
import { DEFAULT_FOCUS_SORT_BY } from './focus-sections';
import { tFallback } from './i18n';
import { formatTimeEstimateFilterLabel } from './calendar-scheduling';
import type { ListFilterEdit, ListFilterState } from './list-filter-state';
import { NATIVE_HOST_CONTRACT_VERSION, NATIVE_HOST_MAX_WINDOW, type NativeHostResult } from './native-host-contract';
import { buildNativeTaskDateFilter, fail, firstWindow, isFilterEdit, isPreservedFilterCriteria, isObjectRecord, isText, matchesPickerQuery, readFilterState, type NativeWindow } from './native-host-contract-menu-views';
import {
    createNativeRequestReceipts,
    isRevisions,
    refuseStaleTasks,
    runStoreWrite,
    settleWrite,
    taskRevisionOf,
    type NativeRevisions,
    type NativeUnsavedWrite,
} from './native-request-receipts';
import { isNativeJsonWithinBytes } from './native-host-contract-task-view';
import { getNativeSavedFilterReorderLabels, type NativeSavedFilterReorderLabels } from './native-host-contract-saved-filter-task-order';

import { isSavedFilterSortField, normalizeFilterCriteria } from './saved-filters';
import { buildAdvancedFilterCriteriaChips } from './saved-filter-labels';
import { useTaskStore } from './store';
import { FOCUS_SORT_OPTIONS } from './task-list-sort-options';
import { TASK_EDITOR_ENERGY_LEVEL_OPTIONS, TASK_EDITOR_PRIORITY_OPTIONS } from './task-editor-model';
import type { FilterCriteria, FocusGroupBy, SavedFilter, SortField, Task, TaskEnergyLevel, TaskPriority, TimeEstimateFilterValue } from './types';

type Translate = (key: string) => string;

const isId = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 200;
const CONTROL_KEYS = new Set(['filters', 'savedFilterId', 'sortBy', 'preservedCriteria']);


export type NativeFocusControlsInput = {
    filters?: Partial<ListFilterState>;
    savedFilterId?: string | null;
    sortBy?: SortField;
    preservedCriteria?: FilterCriteria;
};


const syncedFocusSortBy = (): SortField => normalizeFocusSortBy(useTaskStore.getState().settings.gtd?.focusSortBy);

export function readNativeFocusControls(value: unknown): FocusControlState | null {
    if (value === undefined) return { ...DEFAULT_FOCUS_CONTROL_STATE, sortBy: syncedFocusSortBy() };
    if (!isObjectRecord(value) || Object.keys(value).some((key) => !CONTROL_KEYS.has(key))) return null;
    if (value.preservedCriteria !== undefined && !isPreservedFilterCriteria(value.preservedCriteria)) return null;
    const filters = readFilterState(value.filters);

    if (!filters || filters.searchQuery !== '') return null;
    if (value.savedFilterId !== undefined && value.savedFilterId !== null && !isId(value.savedFilterId)) return null;


    if (value.sortBy !== undefined && !isSavedFilterSortField(value.sortBy)) return null;
    return {
        filters,
        savedFilterId: (value.savedFilterId as string | null | undefined) ?? null,
        sortBy: (value.sortBy as SortField | undefined) ?? syncedFocusSortBy(),
        ...(value.preservedCriteria ? { preservedCriteria: value.preservedCriteria as FilterCriteria } : {}),
    };
}


export function readNativeFocusControlEdit(value: unknown): FocusControlEdit | null {
    if (!isObjectRecord(value)) return null;
    switch (value.type) {
        case 'filter':
            return isFilterEdit(value.edit) && value.edit.type !== 'setSearch' ? { type: 'filter', edit: value.edit } : null;
        case 'sort':
            return FOCUS_SORT_OPTIONS.includes(value.sortBy as SortField) ? { type: 'sort', sortBy: value.sortBy as SortField } : null;
        case 'removePreservedCriterion':
            return isId(value.criterionId) ? { type: 'removePreservedCriterion', criterionId: value.criterionId } : null;
        case 'applySavedFilter':
            return isId(value.id) ? { type: 'applySavedFilter', id: value.id } : null;
        default:
            return null;
    }
}

const filterEdit = (edit: ListFilterEdit): FocusControlEdit => ({ type: 'filter', edit });
const CLEAR_EDIT: FocusControlEdit = filterEdit({ type: 'clear' });

export type NativeFocusChip = { id: string; label: string; excluded: boolean; edit: FocusControlEdit };
export type NativeFocusToken = { value: string; state: 'included' | 'excluded' | 'none'; edit: FocusControlEdit };
export type NativeFocusProjectOption = { id: string; title: string; selected: boolean; excluded: boolean; edit: FocusControlEdit };
export type NativeFocusSavedFilterChip = { id: string; label: string; selected: boolean; edit: FocusControlEdit; deleteLabel: string };
type Confirm = { title: string; cancelLabel: string; confirmLabel: string };

export type NativeFocusReorderRow = {
    id: string;

    taskRevision: string;
    title: string;
    secondaryLabel: string;

    positionLabel: string;

    moveUp: string[] | null;
    moveDown: string[] | null;
};


export const FOCUS_FOLDS_REVISION_PART = ':folds:';


export const focusRevisionWithoutFolds = (revision: string): string => {
    const at = revision.indexOf(FOCUS_FOLDS_REVISION_PART);
    return at < 0 ? revision : revision.slice(0, at);
};

export type NativeFocusControls = {

    state: FocusControlState;
    header: {

        viewOptions: { label: string; active: boolean };

        filters: { label: string; active: boolean; badge: string | null };
    };
    view: {
        title: string;
        doneLabel: string;
        sort: { label: string; options: { value: SortField; label: string; selected: boolean; edit: FocusControlEdit }[] };

        group: { label: string; options: { value: FocusGroupBy; label: string; selected: boolean }[] };
        details: { sectionLabel: string; showLabel: string; hideLabel: string };
    };

    savedFilters: {
        all: { label: string; selected: boolean; edit: FocusControlEdit };

        chips: NativeWindow<NativeFocusSavedFilterChip>;
        deleteConfirm: Confirm;
    } | null;

    activeChips: { chips: NativeFocusChip[]; clear: { label: string; edit: FocusControlEdit } } | null;
    filterSheet: NativeFocusFilterSheet;

    reorder: {
        label: string;
        title: string;
        doneLabel: string;
        hint: string;

        screenHint: string;
        moveUpLabel: string;
        moveDownLabel: string;
        rows: NativeWindow<NativeFocusReorderRow>;
    } | null;

    empty: { title: string; subtitle: string } | null;

    taskOrder?: NativeSavedFilterReorderLabels;

    widgetFilter: { criteria: FilterCriteria; sortBy: SortField; sortOrder: 'asc' | 'desc' | null; savedFilterId?: string };
};

export type NativeFocusFilterSheet = {
    title: string;
    doneLabel: string;

    clear: { label: string; visible: boolean; edit: FocusControlEdit };
    activeCount: number;
    hasActive: boolean;
    visibility: FocusControlsModel['options']['visibility'];

    tokens: NativeWindow<NativeFocusToken>;
    projects: NativeWindow<NativeFocusProjectOption>;
    priorities: { value: TaskPriority; label: string; selected: boolean; edit: FocusControlEdit }[];
    energyLevels: { value: TaskEnergyLevel; label: string; selected: boolean; edit: FocusControlEdit }[];
    timeEstimates: { value: TimeEstimateFilterValue; label: string; selected: boolean; edit: FocusControlEdit }[];

    location: string;
    taskDates: { label: string; options: { value: string; label: string; selected: boolean; edit: FocusControlEdit }[] };

    matchModes: {
        context: { visible: boolean; label: string; options: { value: 'any' | 'all'; label: string; selected: boolean; edit: FocusControlEdit }[] };
        tag: { visible: boolean; label: string; options: { value: 'any' | 'all'; label: string; selected: boolean; edit: FocusControlEdit }[] };
    };

    summaries: { tokens: string; projects: string; timeEstimates: string; energyLevels: string; more: string };
    chips: NativeFocusChip[];

    advancedChips: { id: string; criterionId: string; label: string }[];
    removeConfirm: Confirm;

    save: {
        label: string;
        dialog: { title: string; placeholder: string; defaultName: string; cancelLabel: string; saveLabel: string };
    } | null;
    text: {
        contexts: string; projects: string; timeEstimate: string; energyLevel: string; more: string; priority: string;
        location: string; locationPlaceholder: string; active: string; excluded: string; removeFilter: string;
        search: string; noResults: string; selected: string; back: string; all: string;
    };
};

const joinSummary = (values: string[], fallback: string): string => (values.length > 0 ? values.join(', ') : fallback);

type ListName = 'tokens' | 'projects' | 'savedFilters';

function focusLists(model: FocusControlsModel, t: Translate): { tokens: NativeFocusToken[]; projects: NativeFocusProjectOption[]; savedFilters: NativeFocusSavedFilterChip[] } {
    const { state } = model.filter;
    const { filters } = state;
    const deleteLabel = `${tFallback(t, 'common.delete', 'Delete')} ${tFallback(t, 'savedFilters.label', 'saved filter')}`;
    return {
        tokens: model.options.tokens.map((value) => ({
            value,
            state: filters.tokens.includes(value) ? 'included' : filters.excludedTokens.includes(value) ? 'excluded' : 'none',
            edit: filterEdit({ type: 'toggleToken', value }),
        })),
        projects: model.options.projects.map((project) => ({
            ...project,
            selected: filters.projects.includes(project.id),
            excluded: filters.excludedProjects?.includes(project.id) ?? false,
            edit: filterEdit({ type: 'cycleProject', value: project.id }),
        })),
        savedFilters: model.savedFilters.map((filter) => {
            const selected = state.savedFilterId === filter.id;
            return {
                id: filter.id,
                label: `${filter.icon ? `${filter.icon} ` : ''}${filter.name}`,
                selected,

                edit: selected ? CLEAR_EDIT : { type: 'applySavedFilter', id: filter.id },
                deleteLabel: `${deleteLabel} ${filter.name}`,
            };
        }),
    };
}


const offeredFocusSortOptions = (model: FocusControlsModel, savedFilterTaskOrder: boolean): readonly SortField[] => (
    getFocusSortOptions(model.prioritiesEnabled, model.options.visibility.energyLevel, savedFilterTaskOrder && model.filter.activeSavedFilter !== null)
);

export function buildNativeFocusControls(model: FocusControlsModel, ctx: { t: Translate; formatDate: DateFormatter; savedFilterTaskOrder: boolean; showsOrderedTasks: boolean }): NativeFocusControls {
    const { t } = ctx;
    const tf = (key: string, fallback: string) => tFallback(t, key, fallback);
    const { filter, perspective, lists } = model;
    const { state } = filter;
    const { filters } = state;
    const all = tf('common.all', 'All');
    const excluded = tf('filters.excluded', 'Excluded');
    const preserved = !filter.activeSavedFilter ? state.preservedCriteria : undefined;
    const preservedBasic = [
        { field: 'priority' as const, prefix: 'priority:', label: tf('filters.priority', 'Priority'),
            values: preserved?.priority?.map((value) => value === 'none' ? tf('focus.group.noPriority', 'No priority') : t(`priority.${value}`)) },
        { field: 'energy' as const, prefix: 'energy:', label: tf('taskEdit.energyLevel', 'Energy level'),
            values: preserved?.energy?.map((value) => t(`energyLevel.${value}`)) },
        { field: 'timeEstimates' as const, prefix: 'time:', label: tf('filters.timeEstimate', 'Time estimate'),
            values: preserved?.timeEstimates?.map((value) => formatTimeEstimateFilterLabel(value, { t })) },
        { field: 'projects' as const, prefix: 'project:', label: tf('filters.projects', 'Projects'),
            values: preserved?.projects?.map((id) => model.projectById.get(id)?.title ?? id) },
    ].filter((part) => part.values?.length);
    const chips: NativeFocusChip[] = [
        ...filter.chips.filter((chip) => !(chip.id === 'location' && preserved?.locations)
            && !preservedBasic.some((part) => chip.id.startsWith(part.prefix)))
            .map((chip) => ({ id: chip.id, label: chip.label, excluded: chip.excluded, edit: filterEdit(chip.edit) })),
        ...preservedBasic.map((part) => ({ id: `preserved:${part.field}`, label: `${part.label}: ${part.values!.join(', ')}`, excluded: false,
            edit: { type: 'removePreservedCriterion' as const, criterionId: part.field } })),
        ...(!filter.activeSavedFilter ? buildAdvancedFilterCriteriaChips(normalizeFilterCriteria(state.preservedCriteria), { resolveText: tf }).map((chip) => ({
            id: `preserved:${chip.id}`, label: chip.label, excluded: false,
            edit: { type: 'removePreservedCriterion' as const, criterionId: chip.id },
        })) : []),
    ];
    const lists_ = focusLists(model, t);
    const activeChipLabels = [...chips.map((chip) => chip.label), ...model.advancedChips.map((chip) => chip.label)];
    const matchMode = (kind: 'context' | 'tag', visible: boolean, label: string, value: 'any' | 'all') => ({
        visible,
        label,
        options: (['any', 'all'] as const).map((option) => ({
            value: option,
            label: option === 'any' ? tf('filters.matchAny', 'Any') : all,
            selected: value === option,
            edit: filterEdit({ type: 'setMatchMode', kind, value: option }),
        })),
    });
    const confirm = (title: string): Confirm => ({ title, cancelLabel: tf('common.cancel', 'Cancel'), confirmLabel: tf('common.delete', 'Delete') });
    const focused = lists.focusedTasks;
    const taskDates = buildNativeTaskDateFilter(filters, t);
    return {
        state,
        header: {
            viewOptions: {
                label: tf('common.viewOptions', 'View options'),
                active: perspective.effectiveGroupBy !== 'none' || perspective.effectiveSortBy !== DEFAULT_FOCUS_SORT_BY,
            },
            filters: { label: tf('filters.label', 'Filters'), active: filter.hasActive, badge: filter.hasActive ? String(filter.activeCount) : null },
        },
        view: {
            title: tf('common.viewOptions', 'View options'),
            doneLabel: tf('common.done', 'Done'),
            sort: {
                label: tf('sort.label', 'Sort'),
                options: offeredFocusSortOptions(model, ctx.savedFilterTaskOrder).map((value) => ({
                    value, label: getFocusSortByLabel(value, t), selected: perspective.effectiveSortBy === value, edit: { type: 'sort', sortBy: value },
                })),
            },
            group: {
                label: tf('focus.groupBy', 'Group next actions by'),
                options: getFocusGroupByOptions(model.prioritiesEnabled, model.matrixEnabled, model.options.visibility.energyLevel).map((value) => ({
                    value, label: getFocusGroupByLabel(value, t), selected: perspective.effectiveGroupBy === value,
                })),
            },
            details: {
                sectionLabel: tf('common.viewOptions', 'View options'),
                showLabel: tf('list.showDetails', 'Show details'),
                hideLabel: tf('list.hideDetails', 'Hide details'),
            },
        },
        savedFilters: model.savedFilters.length > 0 ? {
            all: { label: all, selected: perspective.isDefaultPerspective, edit: CLEAR_EDIT },
            chips: firstWindow(lists_.savedFilters),
            deleteConfirm: confirm(tf('savedFilters.deleteTitle', 'Delete saved filter?')),
        } : null,
        activeChips: filter.hasActive && !filter.activeSavedFilter ? {

            chips,
            clear: { label: tf('filters.clear', 'Clear'), edit: CLEAR_EDIT },
        } : null,
        filterSheet: {
            title: tf('filters.label', 'Filters'),
            doneLabel: tf('common.done', 'Done'),
            clear: { label: tf('filters.clear', 'Clear'), visible: filter.hasActive || model.advancedChips.length > 0, edit: CLEAR_EDIT },
            activeCount: filter.activeCount,
            hasActive: filter.hasActive,
            visibility: model.options.visibility,
            tokens: firstWindow(lists_.tokens),
            projects: firstWindow(lists_.projects),
            priorities: TASK_EDITOR_PRIORITY_OPTIONS.map((value) => ({
                value, label: t(`priority.${value}`), selected: filters.priorities.includes(value), edit: filterEdit({ type: 'togglePriority', value }),
            })),
            energyLevels: TASK_EDITOR_ENERGY_LEVEL_OPTIONS.map((value) => ({
                value, label: t(`energyLevel.${value}`), selected: filters.energyLevels.includes(value), edit: filterEdit({ type: 'toggleEnergyLevel', value }),
            })),
            timeEstimates: model.options.timeEstimates.map((value) => ({
                value, label: formatTimeEstimateFilterLabel(value, { t }), selected: filters.timeEstimates.includes(value), edit: filterEdit({ type: 'toggleTimeEstimate', value }),
            })),
            location: filters.location,
            taskDates: { ...taskDates, options: taskDates.options.map((option) => ({ ...option, edit: filterEdit(option.edit) })) },
            matchModes: {
                context: matchMode('context', filter.showContextMatchMode, tf('filters.contextMatchMode', 'Context match'), filters.contextMatchMode),
                tag: matchMode('tag', filter.showTagMatchMode, tf('filters.tagMatchMode', 'Tag match'), filters.tagMatchMode),
            },
            summaries: {
                tokens: joinSummary([...filters.tokens, ...filters.excludedTokens.map((token) => `${excluded}: ${token}`)], all),
                projects: joinSummary(model.options.projects.filter((project) => filters.projects.includes(project.id) || filters.excludedProjects?.includes(project.id))
                    .map((project) => filters.excludedProjects?.includes(project.id) ? `${tf('filters.excluded', 'Excluded')}: ${project.title}` : project.title), all),
                timeEstimates: joinSummary(filters.timeEstimates.map((estimate) => formatTimeEstimateFilterLabel(estimate, { t })), all),
                energyLevels: joinSummary(filters.energyLevels.map((level) => t(`energyLevel.${level}`)), all),
                more: joinSummary([
                    ...filters.priorities.map((priority) => t(`priority.${priority}`)),
                    ...(filters.location.trim() ? [`${tf('taskEdit.locationLabel', 'Location')}: ${filters.location.trim()}`] : []),
                ], all),
            },
            chips,
            advancedChips: model.advancedChips,
            removeConfirm: confirm(tf('common.delete', 'Delete')),
            save: perspective.canSavePerspective ? {
                label: tf('savedFilters.save', 'Save'),
                dialog: {
                    title: tf('savedFilters.saveTitle', 'Save filter'),
                    placeholder: tf('savedFilters.namePlaceholder', 'Filter name'),
                    defaultName: getFocusSaveFilterName(activeChipLabels, tf('savedFilters.defaultName', 'Focus filter')),
                    cancelLabel: tf('common.cancel', 'Cancel'),
                    saveLabel: tf('common.save', 'Save'),
                },
            } : null,
            text: {
                contexts: tf('filters.contexts', 'Contexts & tags'),
                projects: tf('filters.projects', 'Projects'),
                timeEstimate: tf('filters.timeEstimate', 'Time estimate'),
                energyLevel: tf('taskEdit.energyLevel', 'Energy level'),
                more: tf('filters.more', 'More filters'),
                priority: tf('filters.priority', 'Priority'),
                location: tf('taskEdit.locationLabel', 'Location'),
                locationPlaceholder: tf('taskEdit.locationPlaceholder', 'e.g. Office'),
                active: tf('filters.active', 'Active filters'),
                excluded,
                removeFilter: tf('filters.remove', 'Remove filter'),
                search: tf('common.search', 'Search'),
                noResults: tf('search.noResults', 'No results'),
                selected: tf('bulk.selected', 'Selected'),
                back: tf('common.back', 'Back'),
                all,
            },
        },
        reorder: model.canReorder ? {
            label: tf('projects.reorderTasks', 'Reorder'),
            title: t('agenda.todaysFocus') ?? "Today's Focus",
            doneLabel: tf('common.done', 'Done'),
            hint: tf('focus.reorderHint', 'Long press and drag to reorder'),
            screenHint: tf('focus.reorderScreenHint', 'Opens a focused screen for reordering these tasks'),
            moveUpLabel: tf('projects.moveUp', 'Move up'),
            moveDownLabel: tf('projects.moveDown', 'Move down'),
            rows: firstWindow(focused.map((task, index) => ({
                id: task.id,
                taskRevision: taskRevisionOf(task),
                title: task.title,
                secondaryLabel: getFocusReorderSecondaryLabel(task, model.projectById, ctx.formatDate),
                positionLabel: getFocusReorderPositionLabel(t, task.title, index, focused.length),
                moveUp: moveFocusReorderTask(focused, task.id, -1)?.map(({ id }) => id) ?? null,
                moveDown: moveFocusReorderTask(focused, task.id, 1)?.map(({ id }) => id) ?? null,
            }))),
        } : null,
        empty: model.empty,
        ...(ctx.savedFilterTaskOrder && ctx.showsOrderedTasks && model.taskOrder ? { taskOrder: getNativeSavedFilterReorderLabels(t) } : {}),
        widgetFilter: {
            criteria: filter.criteria, sortBy: perspective.effectiveSortBy, sortOrder: filter.activeSavedFilter?.sortOrder ?? null,
            ...(ctx.savedFilterTaskOrder && filter.activeSavedFilter ? { savedFilterId: filter.activeSavedFilter.id } : {}),
        },
    };
}

export type FocusControlDeps = {
    readiness: () => NativeHostResult<null>;
    save: () => Promise<NativeHostResult<null>>;
    t: () => Translate;


    focusModel: (state: FocusControlState | null, now: Date) => { model: FocusControlsModel; revision: string };
    shownFocusTasks: (state: FocusControlState, now: Date) => Task[];
    savedFilterTaskOrder: boolean;
    requestIdPattern: RegExp;
};


export type NativeFocusCommandResult = { controls: FocusControlState; changed: boolean };

export type NativeFocusGroupExpected = { groupBy: string | null; updatedAt: string | null };
export type NativeFocusGroupWriteRequest = {
    requestId: string;
    controls: NativeFocusControlsInput;
    groupBy: FocusGroupBy;
    expected: NativeFocusGroupExpected;
};
export type NativeFocusGroupResult = { groupBy: FocusGroupBy; controls: FocusControlState };
export type NativeFocusSortExpected = { sortBy: string | null; updatedAt: string | null };
export type NativeFocusSortWriteRequest = {
    requestId: string;
    controls: NativeFocusControlsInput;
    sortBy: SortField;
    expected: NativeFocusSortExpected;
};
export type NativeFocusSortResult = { sortBy: SortField; controls: FocusControlState };

const hasExactKeys = (value: Record<string, unknown>, keys: readonly string[]) => (
    Object.keys(value).length === keys.length && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key))
);
const rawGroup = (): NativeHostResult<string | null> => {
    const gtd = useTaskStore.getState().settings.gtd;
    if (!gtd || !Object.prototype.hasOwnProperty.call(gtd, 'focusGroupBy')) return { ok: true, value: null };
    return typeof gtd.focusGroupBy === 'string'
        ? { ok: true, value: gtd.focusGroupBy }
        : fail('INVALID_INPUT', 'Stored Focus grouping has an unsupported value');
};
const rawSort = (): NativeHostResult<string | null> => {
    const gtd = useTaskStore.getState().settings.gtd;
    if (!gtd || !Object.prototype.hasOwnProperty.call(gtd, 'focusSortBy')) return { ok: true, value: null };
    return typeof gtd.focusSortBy === 'string'
        ? { ok: true, value: gtd.focusSortBy }
        : fail('INVALID_INPUT', 'Stored Focus sort has an unsupported value');
};
const rawGtdStamp = (): NativeHostResult<string | null> => {
    const stamps = useTaskStore.getState().settings.syncPreferencesUpdatedAt;
    if (!stamps || !Object.prototype.hasOwnProperty.call(stamps, 'gtd')) return { ok: true, value: null };
    return typeof stamps.gtd === 'string'
        ? { ok: true, value: stamps.gtd }
        : fail('INVALID_INPUT', 'Stored GTD timestamp has an unsupported value');
};

export function createFocusControlMethods(deps: FocusControlDeps) {
    const durableSave = async (): Promise<NativeHostResult<null>> => {
        try {
            if (useTaskStore.getState().persistenceFailure) await useTaskStore.getState().retryPersistence();
        } catch (error) {
            return fail('SAVE_FAILED', error instanceof Error ? error.message : String(error));
        }
        return deps.save();
    };
    const receipts = createNativeRequestReceipts({ save: durableSave });


    const command = async (
        input: unknown,
        payload: (input: Record<string, unknown>) => unknown[] | null,
        write: (input: Record<string, unknown>, state: FocusControlState, model: FocusControlsModel) => Promise<
            NativeHostResult<NativeFocusCommandResult> | NativeUnsavedWrite<NativeFocusCommandResult>
        >,
    ): Promise<NativeHostResult<NativeFocusCommandResult>> => {
        const ready = deps.readiness();
        if (!ready.ok) return ready;
        const state = isObjectRecord(input) ? readNativeFocusControls(input.controls) : null;
        const parts = isObjectRecord(input) && state ? payload(input) : null;
        if (!isObjectRecord(input) || !state || !parts || typeof input.requestId !== 'string' || !deps.requestIdPattern.test(input.requestId)) {
            return fail('INVALID_INPUT', 'A request UUID, the Focus controls and this command\'s input are required');
        }
        return receipts.run(input.requestId, JSON.stringify([...parts, state]), () => {
            const { model } = deps.focusModel(state, new Date());
            return write(input, model.filter.state, model);
        });
    };
    const unchanged = (controls: FocusControlState): NativeHostResult<NativeFocusCommandResult> => ({ ok: true, value: { controls, changed: false } });

    const changeTaskOrderSort = async (sortBy: SortField, state: FocusControlState, model: FocusControlsModel, filter: SavedFilter) => {
        const keepsFilter = sortBy === 'manual' || sortBy === (filter.sortBy ?? model.filter.state.sortBy);
        const controls = keepsFilter ? state : { ...state, savedFilterId: null, sortBy };
        let changed = true;
        const written = await runStoreWrite(async () => {
            const store = useTaskStore.getState();
            ({ changed } = await store.changeSavedFilterTaskOrder({
                filterId: filter.id,
                change: { type: sortBy === 'manual' ? 'activate' : 'deactivate' },
                shownIds: deps.shownFocusTasks(state, new Date()).map(({ id }) => id),
            }));
            if (!keepsFilter) await store.updateSettings({ gtd: { ...(useTaskStore.getState().settings.gtd ?? {}), focusSortBy: sortBy } });
        });
        return settleWrite(written, { controls, changed });
    };

    return {
        getFocusGroupOptions(input: { controls: NativeFocusControlsInput }): NativeHostResult<{
            revision: string;
            controls: FocusControlState;
            expected: NativeFocusGroupExpected;
            choices: { value: FocusGroupBy; label: string; selected: boolean }[];
        }> {
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            const controls = isObjectRecord(input) && isObjectRecord(input.controls) ? readNativeFocusControls(input.controls) : null;
            if (!controls || !isObjectRecord(input) || !hasExactKeys(input, ['controls'])) {
                return fail('INVALID_INPUT', 'Focus controls are required');
            }
            const groupBy = rawGroup();
            if (!groupBy.ok) return groupBy;
            const updatedAt = rawGtdStamp();
            if (!updatedAt.ok) return updatedAt;
            const { model, revision } = deps.focusModel(controls, new Date());
            const t = deps.t();
            return { ok: true, value: {
                revision, controls: model.filter.state,
                expected: { groupBy: groupBy.value, updatedAt: updatedAt.value },
                choices: getFocusGroupByOptions(model.prioritiesEnabled, model.matrixEnabled, model.options.visibility.energyLevel).map((value) => ({
                    value, label: getFocusGroupByLabel(value, t), selected: model.perspective.effectiveGroupBy === value,
                })),
            } };
        },


        validateFocusGroupWrite(input: unknown): NativeHostResult<NativeFocusGroupResult> {
            if (!isObjectRecord(input) || !hasExactKeys(input, ['requestId', 'controls', 'groupBy', 'expected'])
                || typeof input.requestId !== 'string' || !deps.requestIdPattern.test(input.requestId)
                || !isObjectRecord(input.controls) || !isObjectRecord(input.expected)
                || !hasExactKeys(input.expected, ['groupBy', 'updatedAt'])
                || !FOCUS_GROUP_BY_OPTIONS.includes(input.groupBy as FocusGroupBy)
                || (input.expected.groupBy !== null && !isText(input.expected.groupBy, 500))
                || (input.expected.updatedAt !== null && !isText(input.expected.updatedAt, 500))) {
                return fail('INVALID_INPUT', 'A checked Focus grouping request is required');
            }
            const controls = readNativeFocusControls(input.controls);
            if (!controls) return fail('INVALID_INPUT', 'Valid Focus controls are required');
            if (!isNativeJsonWithinBytes(input, 32_768)) return fail('INVALID_INPUT', 'Focus grouping request is too large');
            return { ok: true, value: { groupBy: input.groupBy as FocusGroupBy, controls: { ...controls, savedFilterId: null } } };
        },


        probeFocusGroupOutcome(input: NativeFocusGroupWriteRequest): NativeHostResult<NativeFocusGroupResult> {
            const checked = this.validateFocusGroupWrite(input);
            if (!checked.ok) return checked;
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            const current = rawGroup();
            if (!current.ok) return current;
            if (current.value === checked.value.groupBy) return checked;
            const stamp = rawGtdStamp();
            if (!stamp.ok) return stamp;
            if (current.value !== input.expected.groupBy || stamp.value !== input.expected.updatedAt) {
                return fail('STALE_REVISION', 'Focus grouping changed while editing');
            }
            const { model } = deps.focusModel(readNativeFocusControls(input.controls)!, new Date());
            const plan = planFocusGroupChange(checked.value.groupBy, {
                effectiveGroupBy: model.perspective.effectiveGroupBy,
                hasActiveSavedFilter: model.filter.activeSavedFilter !== null,
                settings: useTaskStore.getState().settings,
            });
            return !plan && getFocusGroupByOptions(model.prioritiesEnabled, model.matrixEnabled, model.options.visibility.energyLevel).includes(checked.value.groupBy)
                ? checked : fail('STALE_REVISION', 'Focus grouping outcome is not present');
        },

        async setFocusGroupChecked(input: NativeFocusGroupWriteRequest): Promise<NativeHostResult<NativeFocusGroupResult>> {
            const checked = this.validateFocusGroupWrite(input);
            if (!checked.ok) return checked;
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            const { groupBy } = checked.value;
            const expected = input.expected;
            const originalControls = readNativeFocusControls(input.controls)!;
            return receipts.run(input.requestId, JSON.stringify(['checkedGroup', input]), async () => {
                const current = rawGroup();
                if (!current.ok) return current;

                if (current.value === groupBy) return { ok: true, value: checked.value };
                const stamp = rawGtdStamp();
                if (!stamp.ok) return stamp;
                if (current.value !== expected.groupBy || stamp.value !== expected.updatedAt) {
                    return fail('STALE_REVISION', 'Focus grouping changed while editing');
                }
                const { model } = deps.focusModel(originalControls, new Date());
                const plan = planFocusGroupChange(groupBy, {
                    effectiveGroupBy: model.perspective.effectiveGroupBy,
                    hasActiveSavedFilter: model.filter.activeSavedFilter !== null,
                    settings: useTaskStore.getState().settings,
                });
                if (!getFocusGroupByOptions(model.prioritiesEnabled, model.matrixEnabled, model.options.visibility.energyLevel).includes(groupBy)) {
                    return fail('INVALID_INPUT', 'That grouping is not offered');
                }
                if (!plan) return { ok: true, value: checked.value };
                const written = await runStoreWrite(() => useTaskStore.getState().updateSettings(plan.settingsUpdate));
                return settleWrite(written, checked.value);
            });
        },


        getFocusSortOptions(input: { controls: NativeFocusControlsInput }): NativeHostResult<{
            revision: string;
            controls: FocusControlState;
            expected: NativeFocusSortExpected;
            choices: { value: SortField; label: string; selected: boolean }[];
        }> {
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            const controls = isObjectRecord(input) && isObjectRecord(input.controls) ? readNativeFocusControls(input.controls) : null;
            if (!controls || !isObjectRecord(input) || !hasExactKeys(input, ['controls'])) {
                return fail('INVALID_INPUT', 'Focus controls are required');
            }
            const sortBy = rawSort();
            if (!sortBy.ok) return sortBy;
            const updatedAt = rawGtdStamp();
            if (!updatedAt.ok) return updatedAt;
            const { model, revision } = deps.focusModel(controls, new Date());
            const t = deps.t();
            return { ok: true, value: {
                revision, controls: model.filter.state,
                expected: { sortBy: sortBy.value, updatedAt: updatedAt.value },
                choices: getFocusSortOptions(model.prioritiesEnabled, model.options.visibility.energyLevel).map((value) => ({
                    value, label: getFocusSortByLabel(value, t), selected: model.perspective.effectiveSortBy === value,
                })),
            } };
        },


        validateFocusSortWrite(input: unknown): NativeHostResult<NativeFocusSortResult> {
            if (!isObjectRecord(input) || !hasExactKeys(input, ['requestId', 'controls', 'sortBy', 'expected'])
                || typeof input.requestId !== 'string' || !deps.requestIdPattern.test(input.requestId)
                || !isObjectRecord(input.controls) || !isObjectRecord(input.expected)
                || !hasExactKeys(input.expected, ['sortBy', 'updatedAt'])
                || !FOCUS_SORT_OPTIONS.includes(input.sortBy as SortField)
                || (input.expected.sortBy !== null && !isText(input.expected.sortBy, 500))
                || (input.expected.updatedAt !== null && !isText(input.expected.updatedAt, 500))) {
                return fail('INVALID_INPUT', 'A checked Focus sort request is required');
            }
            const controls = readNativeFocusControls(input.controls);
            if (!controls) return fail('INVALID_INPUT', 'Valid Focus controls are required');
            if (!isNativeJsonWithinBytes(input, 32_768)) return fail('INVALID_INPUT', 'Focus sort request is too large');
            const sortBy = input.sortBy as SortField;
            return { ok: true, value: { sortBy, controls: { ...controls, savedFilterId: null, sortBy } } };
        },


        probeFocusSortOutcome(input: NativeFocusSortWriteRequest): NativeHostResult<NativeFocusSortResult> {
            const checked = this.validateFocusSortWrite(input);
            if (!checked.ok) return checked;
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            const current = rawSort();
            if (!current.ok) return current;
            if (current.value === checked.value.sortBy) return checked;
            return fail('STALE_REVISION', 'Focus sort outcome is not present');
        },

        async setFocusSortChecked(input: NativeFocusSortWriteRequest): Promise<NativeHostResult<NativeFocusSortResult>> {
            const checked = this.validateFocusSortWrite(input);
            if (!checked.ok) return checked;
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            const { sortBy } = checked.value;
            const expected = input.expected;
            const originalControls = readNativeFocusControls(input.controls)!;
            return receipts.run(input.requestId, JSON.stringify(['checkedSort', input]), async () => {
                const current = rawSort();
                if (!current.ok) return current;
                const { model } = deps.focusModel(originalControls, new Date());
                if (!getFocusSortOptions(model.prioritiesEnabled, model.options.visibility.energyLevel).includes(sortBy)) {
                    return fail('INVALID_INPUT', 'That sort is not offered');
                }
                if (current.value === sortBy) return { ok: true, value: checked.value };
                const stamp = rawGtdStamp();
                if (!stamp.ok) return stamp;
                if (current.value !== expected.sortBy || stamp.value !== expected.updatedAt) {
                    return fail('STALE_REVISION', 'Focus sort changed while editing');
                }
                const settings = useTaskStore.getState().settings;
                const written = await runStoreWrite(() => useTaskStore.getState().updateSettings({
                    gtd: { ...(settings.gtd ?? {}), focusSortBy: sortBy },
                }));
                return settleWrite(written, checked.value);
            });
        },


        setFocusGroupBy(input: { requestId: string; controls?: NativeFocusControlsInput; groupBy: FocusGroupBy }) {
            return command(
                input,
                (value) => (typeof value.groupBy === 'string' ? ['group', value.groupBy] : null),
                async (value, state, model) => {
                    const groupBy = value.groupBy as FocusGroupBy;
                    if (!getFocusGroupByOptions(model.prioritiesEnabled, model.matrixEnabled, model.options.visibility.energyLevel).includes(groupBy)) return fail('INVALID_INPUT', 'That grouping is not offered');
                    const settings = useTaskStore.getState().settings;
                    const plan = planFocusGroupChange(groupBy, {
                        effectiveGroupBy: model.perspective.effectiveGroupBy,
                        hasActiveSavedFilter: model.filter.activeSavedFilter !== null,
                        settings,
                    });
                    if (!plan) return unchanged(state);
                    const controls = { ...state, savedFilterId: null };

                    if (settings.gtd?.focusGroupBy === groupBy) return unchanged(controls);
                    const written = await runStoreWrite(() => useTaskStore.getState().updateSettings(plan.settingsUpdate));
                    return settleWrite(written, { controls, changed: true });
                },
            );
        },


        setFocusSortBy(input: { requestId: string; controls?: NativeFocusControlsInput; sortBy: SortField }) {
            return command(
                input,
                (value) => (typeof value.sortBy === 'string' ? ['sort', value.sortBy] : null),
                async (value, state, model) => {
                    const sortBy = value.sortBy as SortField;
                    if (!offeredFocusSortOptions(model, deps.savedFilterTaskOrder).includes(sortBy)) return fail('INVALID_INPUT', 'That sort is not offered');
                    const filter = model.filter.activeSavedFilter;
                    if (deps.savedFilterTaskOrder && filter && (sortBy === 'manual' || model.taskOrder)) {
                        return changeTaskOrderSort(sortBy, state, model, filter);
                    }
                    const settings = useTaskStore.getState().settings;
                    const plan = planFocusSortChange(sortBy, {
                        effectiveSortBy: model.perspective.effectiveSortBy,
                        hasActiveSavedFilter: model.filter.activeSavedFilter !== null,
                        settings,
                    });
                    if (!plan) return unchanged(state);
                    const controls = { ...state, savedFilterId: null, sortBy };
                    if (settings.gtd?.focusSortBy === sortBy) return { ok: true, value: { controls, changed: true } };
                    const written = await runStoreWrite(() => useTaskStore.getState().updateSettings(plan.settingsUpdate));
                    return settleWrite(written, { controls, changed: true });
                },
            );
        },


        saveFocusFilter(input: { requestId: string; controls?: NativeFocusControlsInput; name: string; view?: 'contexts' }) {
            return command(
                input,
                (value) => (typeof value.name === 'string' && value.name.length <= 500 && value.name.trim()
                    && (value.view === undefined || value.view === 'contexts')
                    ? ['save', value.name, ...(value.view ? [value.view] : [])] : null),
                async (value, state, model) => {
                    const id = (value.requestId as string).toLowerCase();
                    const view: 'contexts' | 'focus' = value.view === 'contexts' ? 'contexts' : 'focus';
                    const settings = useTaskStore.getState().settings;
                    const existing = settings.savedFilters?.find((filter) => filter.id === id);
                    if (existing) {

                        if (existing.name !== (value.name as string).trim() || existing.deletedAt) return fail('INVALID_INPUT', 'Request ID already belongs to another saved filter');
                        if (value.view === 'contexts' && (existing.view !== view
                            || JSON.stringify(existing.criteria) !== JSON.stringify(model.filter.currentCriteria)))
                            return fail('INVALID_INPUT', 'Request ID already belongs to another saved filter');
                        return unchanged(applyFocusSavedFilter(state, existing));
                    }
                    const plan = planFocusFilterSave({
                        name: value.name as string,
                        canSave: model.perspective.canSavePerspective,
                        currentCriteria: model.filter.currentCriteria,
                        effectiveSortBy: model.perspective.effectiveSortBy,
                        effectiveGroupBy: model.perspective.effectiveGroupBy,
                        savedFilters: settings.savedFilters,
                        id,
                        nowIso: new Date().toISOString(),
                    });
                    if (!plan) return fail('INVALID_INPUT', 'There is nothing to save');
                    const filter = { ...plan.filter, view };
                    const written = await runStoreWrite(() => useTaskStore.getState().updateSettings({
                        savedFilters: [...(settings.savedFilters ?? []), filter],
                    }));
                    return settleWrite(written, { controls: applyFocusSavedFilter(state, filter), changed: true });
                },
            );
        },


        removeFocusFilterCriterion(input: { requestId: string; controls?: NativeFocusControlsInput; criterionId: string }) {
            return command(
                input,
                (value) => (isId(value.criterionId) ? ['removeCriterion', value.criterionId] : null),
                async (value, state, model) => {
                    if (!model.filter.activeSavedFilter) return fail('INVALID_INPUT', 'No saved filter is applied');

                    if (!model.advancedChips.some((chip) => chip.criterionId === value.criterionId)) return unchanged(state);
                    const plan = planFocusFilterCriterionRemoval({
                        activeSavedFilter: model.filter.activeSavedFilter,
                        criterionId: value.criterionId as string,
                        savedFilters: useTaskStore.getState().settings.savedFilters,
                        nowIso: new Date().toISOString(),
                    });
                    if (!plan) return unchanged(state);
                    const written = await runStoreWrite(() => useTaskStore.getState().updateSettings({ savedFilters: plan.savedFilters }));
                    return settleWrite(written, { controls: state, changed: true });
                },
            );
        },


        deleteFocusFilter(input: { requestId: string; controls?: NativeFocusControlsInput; id: string }) {
            return command(
                input,
                (value) => (isId(value.id) ? ['delete', value.id] : null),
                async (value, state, model) => {
                    const id = value.id as string;
                    const controls = state.savedFilterId === id ? { ...state, savedFilterId: null } : state;

                    if (!model.savedFilters.some((filter) => filter.id === id)) return unchanged(controls);
                    const plan = planFocusFilterDelete(useTaskStore.getState().settings.savedFilters, id);
                    const written = await runStoreWrite(() => useTaskStore.getState().updateSettings({ savedFilters: plan.savedFilters }));
                    return settleWrite(written, { controls, changed: true });
                },
            );
        },


        moveFocusFilter(input: { requestId: string; controls?: NativeFocusControlsInput; id: string; direction: FocusFilterMoveDirection }) {
            return command(
                input,
                (value) => (isId(value.id) && (value.direction === 'earlier' || value.direction === 'later')
                    ? ['move', value.id, value.direction] : null),
                async (value, state) => {
                    const id = value.id as string;
                    const direction = value.direction as FocusFilterMoveDirection;
                    const plan = planFocusFilterMove(useTaskStore.getState().settings.savedFilters, id, direction);
                    if (!plan) return unchanged(state);
                    const written = await runStoreWrite(() => useTaskStore.getState().updateSettings({ savedFilters: plan.savedFilters }));
                    return settleWrite(written, { controls: state, changed: true });
                },
            );
        },


        reorderFocus(input: { requestId: string; controls?: NativeFocusControlsInput; ids: string[]; taskRevisions: NativeRevisions }) {
            return command(
                input,
                (value) => (Array.isArray(value.ids) && value.ids.length <= NATIVE_HOST_MAX_WINDOW && value.ids.every(isId)
                    && isRevisions(value.taskRevisions, value.ids) ? ['reorder', value.ids, value.taskRevisions] : null),
                async (value, state, model) => {
                    const ids = value.ids as string[];
                    const focused = model.lists.focusedTasks;
                    if (!model.canReorder) return fail('INVALID_INPUT', 'Reorder needs the default sort and no filter');
                    if (ids.length !== focused.length || new Set(ids).size !== ids.length || !focused.every((task) => ids.includes(task.id))) {
                        return fail('INVALID_INPUT', 'Every starred task Focus shows, once, is required');
                    }
                    const byId = new Map(focused.map((task) => [task.id, task]));

                    if (ids.every((id, index) => byId.get(id)!.focusOrder === index)) return unchanged(state);
                    const stale = refuseStaleTasks(ids, value.taskRevisions as NativeRevisions);
                    if (stale) return stale;
                    const written = await runStoreWrite(() => useTaskStore.getState().reorderFocusedTasks(ids));
                    return settleWrite(written, { controls: state, changed: true });
                },
            );
        },


        getFocusControlsList(input: { controls?: NativeFocusControlsInput; list: ListName; offset: number; limit: number; revision: string; query?: string }): NativeHostResult<{
            version: typeof NATIVE_HOST_CONTRACT_VERSION;
            revision: string;
            list: ListName;
            total: number;
            items: (NativeFocusToken | NativeFocusProjectOption | NativeFocusSavedFilterChip)[];
        }> {
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            const state = isObjectRecord(input) ? readNativeFocusControls(input.controls) : null;
            if (!isObjectRecord(input) || !state || (input.list !== 'tokens' && input.list !== 'projects' && input.list !== 'savedFilters')
                || !Number.isSafeInteger(input.offset) || input.offset < 0
                || !Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > NATIVE_HOST_MAX_WINDOW
                || typeof input.revision !== 'string'
                || (input.query !== undefined && (!isText(input.query, 2000) || input.list === 'savedFilters'))) {
                return fail('INVALID_INPUT', 'The Focus controls, a list, a valid window, the Focus revision and a picker query only for tokens or projects are required');
            }
            const { model, revision } = deps.focusModel(input.controls === undefined ? null : state, new Date());
            if (revision !== focusRevisionWithoutFolds(input.revision)) return fail('STALE_REVISION', 'Focus changed; read it again');
            const all = focusLists(model, deps.t())[input.list as ListName];
            const query = input.query;
            const items = query === undefined ? all : all.filter((item) => matchesPickerQuery(
                input.list === 'tokens' ? (item as NativeFocusToken).value : (item as NativeFocusProjectOption).title,
                query,
            ));
            return {
                ok: true,
                value: {
                    version: NATIVE_HOST_CONTRACT_VERSION,
                    revision,
                    list: input.list,
                    total: items.length,
                    items: items.slice(input.offset, input.offset + input.limit),
                },
            };
        },
    };
}
