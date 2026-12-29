


import { buildBulkOrganizeTaskUpdates, parseBulkOrganizeTokenInput, type BulkOrganizeStatus, type BulkOrganizeTaskUpdateInput } from './bulk-organize';
import { buildBulkTaskTokenUpdates, type BulkTaskTokenMode } from './bulk-task-tokens';
import { formatTimeEstimateLabel, isCustomTimeEstimate, resolveTimeEstimateOptions } from './calendar-scheduling';
import { getQuickDate, isQuickDatePresetSelected, safeFormatDate, safeParseDate, type DateFormatter } from './date';
import { tFallback } from './i18n';
import { formatListItemCount } from './list-count';
import { isSelectableProjectForTaskAssignment } from './project-utils';
import type { StoreActionResult, TaskStore } from './store-types';
import { TASK_EDITOR_PRIORITY_OPTIONS } from './task-editor-model';
import { getQuickDateLabel, parseTaskEditorTimeEstimate } from './task-editor-schedule';
import { UNARCHIVED_TASK_STATUS_VALUES } from './task-status';
import { compareAreasByOrder } from './task-utils';
import { getTrashUndoLabel } from './trash-view-model';
import type { Area, Project, Task, TaskPriority, TaskStatus } from './types';

type Translate = (key: string) => string;


export const BULK_MOVE_STATUS_ORDER: TaskStatus[] = UNARCHIVED_TASK_STATUS_VALUES;


export function getBulkMoveStatusOptions(currentStatus?: TaskStatus | 'all'): TaskStatus[] {
    if (!currentStatus || currentStatus === 'all') return BULK_MOVE_STATUS_ORDER;
    if (currentStatus === 'done') {
        return [...BULK_MOVE_STATUS_ORDER.filter((status) => status !== currentStatus), 'archived'];
    }
    return BULK_MOVE_STATUS_ORDER.filter((status) => status !== currentStatus);
}

export type TaskListBulkScreen = 'inbox' | 'waiting' | 'someday' | 'reference' | 'done' | 'project';


export const TASK_LIST_BULK_SCREENS: Record<TaskListBulkScreen, {
    status: TaskStatus | 'all';
    organize: boolean;
    moveToSection: boolean;
    removeTags: boolean;
}> = {
    inbox: { status: 'inbox', organize: true, moveToSection: false, removeTags: true },
    waiting: { status: 'waiting', organize: false, moveToSection: false, removeTags: false },
    someday: { status: 'someday', organize: false, moveToSection: true, removeTags: false },
    reference: { status: 'reference', organize: false, moveToSection: false, removeTags: true },
    done: { status: 'done', organize: false, moveToSection: false, removeTags: true },
    project: { status: 'all', organize: true, moveToSection: false, removeTags: true },
};

type BarAction = { label: string; enabled: boolean };
export type TaskListBulkBarModel = {

    countLabel: string;

    busyLabel: string;
    exit: { accessibilityLabel: string; enabled: boolean };
    statuses: (BarAction & { status: TaskStatus; accessibilityLabel: string })[];
    moveToSection: BarAction | null;
    organize: BarAction | null;

    range: BarAction & { active: boolean };
    addTag: BarAction;

    removeTag: BarAction | null;
    delete: BarAction;
};


export function buildTaskListBulkBarModel(input: {
    selectedCount: number;
    hasSelection: boolean;
    busy: boolean;

    busyLabel?: string;
    rangeSelectMode: boolean;
    statuses: readonly TaskStatus[];
    moveToSection: boolean;
    organize: boolean;

    removeTag: { canRemove: boolean } | null;
    t: Translate;
}): TaskListBulkBarModel {
    const { t } = input;
    const enabled = input.hasSelection && !input.busy;
    const moveTo = t('bulk.moveTo');
    return {
        countLabel: `${input.selectedCount} ${t('bulk.selected')}`,
        busyLabel: input.busyLabel || t('common.loading'),
        exit: { accessibilityLabel: tFallback(t, 'bulk.exitSelect', 'Done'), enabled: !input.busy },
        statuses: input.statuses.map((status) => {
            const label = t(`status.${status}`);
            return { status, label, accessibilityLabel: `${moveTo} ${label}`, enabled };
        }),
        moveToSection: input.moveToSection ? { label: tFallback(t, 'viewSections.moveToSection', 'Move to section…'), enabled } : null,
        organize: input.organize ? { label: tFallback(t, 'bulk.organize', 'Bulk organize'), enabled } : null,
        range: {
            label: input.rangeSelectMode ? tFallback(t, 'bulk.selectRangeActive', 'Pick end') : tFallback(t, 'bulk.selectRange', 'Range'),
            active: input.rangeSelectMode,
            enabled,
        },
        addTag: { label: t('bulk.addTag'), enabled },
        removeTag: input.removeTag ? { label: tFallback(t, 'bulk.removeTag', 'Remove tag'), enabled: enabled && input.removeTag.canRemove } : null,
        delete: { label: tFallback(t, 'common.delete', 'Delete'), enabled },
    };
}


export function getTaskListAddTagDialogText(t: Translate) {
    return {
        title: t('bulk.addTag'),
        placeholder: t('taskEdit.tagsLabel'),
        cancelLabel: t('common.cancel'),
        saveLabel: t('common.save'),
    };
}
export const canSaveTaskListTag = (input: string): boolean => input.trim().length > 0;


export function getTaskListRemoveTagPickerText(t: Translate) {
    const title = tFallback(t, 'bulk.removeTag', 'Remove tag');
    return { title, description: title, placeholder: t('bulk.tagPlaceholder') };
}


export function getTaskListBulkBusyLabels(t: Translate) {
    return {
        move: t('bulk.moveTo'),
        addTag: t('bulk.addTag'),
        removeTag: tFallback(t, 'bulk.removeTag', 'Remove tag'),
        organize: tFallback(t, 'bulk.organize', 'Bulk organize'),
        delete: t('common.delete'),
        undo: getTrashUndoLabel(t),
    };
}


export const BULK_ORGANIZE_STATUS_OPTIONS: BulkOrganizeStatus[] = UNARCHIVED_TASK_STATUS_VALUES;

export const BULK_ORGANIZE_KEEP = '__KEEP__';

export const BULK_ORGANIZE_NONE = '__NONE__';
const BULK_ORGANIZE_CUSTOM_ESTIMATE = '__CUSTOM__';

type BulkPriorityChoice = TaskPriority | typeof BULK_ORGANIZE_KEEP | typeof BULK_ORGANIZE_NONE;
type BulkPersonChoice = typeof BULK_ORGANIZE_KEEP | typeof BULK_ORGANIZE_NONE;

export function isBulkOrganizePriorityChoice(value: unknown): value is BulkPriorityChoice {
    return value === BULK_ORGANIZE_KEEP || value === BULK_ORGANIZE_NONE
        || TASK_EDITOR_PRIORITY_OPTIONS.some((priority) => priority === value);
}

export type BulkOrganizeTextField = 'contexts' | 'tags' | 'startDate' | 'dueDate' | 'reviewDate' | 'delegateWho' | 'estimateText';
export type BulkOrganizeDateField = Extract<BulkOrganizeTextField, 'startDate' | 'dueDate' | 'reviewDate'>;
export const BULK_ORGANIZE_DATE_FIELDS: BulkOrganizeDateField[] = ['startDate', 'dueDate', 'reviewDate'];


export type BulkOrganizeDraft = {
    status: BulkOrganizeStatus | typeof BULK_ORGANIZE_KEEP;

    projectChoice: string;

    areaChoice: string;

    contexts: string;
    tags: string;

    startDate: string;
    dueDate: string;
    reviewDate: string;

    estimateChoice?: string;
    estimateText?: string;
    priorityChoice?: BulkPriorityChoice;
    personChoice?: BulkPersonChoice | 'set';
    delegateWho: string;
};

export const EMPTY_BULK_ORGANIZE_DRAFT: BulkOrganizeDraft = {
    status: BULK_ORGANIZE_KEEP,
    projectChoice: BULK_ORGANIZE_KEEP,
    areaChoice: BULK_ORGANIZE_KEEP,
    contexts: '',
    tags: '',
    startDate: '',
    dueDate: '',
    reviewDate: '',
    delegateWho: '',
};

export type BulkOrganizeDraftEdit =
    | { type: 'setStatus'; value: BulkOrganizeStatus | typeof BULK_ORGANIZE_KEEP }

    | { type: 'setProject'; value: string }
    | { type: 'setArea'; value: string }
    | { type: 'setEstimate'; value: string }
    | { type: 'setPriority'; value: BulkPriorityChoice }
    | { type: 'setPerson'; value: BulkPersonChoice }
    | { type: 'setText'; field: BulkOrganizeTextField; value: string };

export function applyBulkOrganizeDraftEdit(draft: BulkOrganizeDraft, edit: BulkOrganizeDraftEdit): BulkOrganizeDraft {
    switch (edit.type) {
        case 'setStatus':
            return { ...draft, status: edit.value };
        case 'setProject':
            return { ...draft, projectChoice: edit.value, areaChoice: BULK_ORGANIZE_KEEP };
        case 'setArea':
            return { ...draft, areaChoice: edit.value };
        case 'setEstimate':
            return { ...draft, estimateChoice: edit.value, estimateText: draft.estimateText ?? '' };
        case 'setPriority':
            return { ...draft, priorityChoice: edit.value };
        case 'setPerson':
            return { ...draft, personChoice: edit.value, delegateWho: '' };
        case 'setText':
            if (edit.field === 'delegateWho') return { ...draft, delegateWho: edit.value, personChoice: 'set' };
            return { ...draft, [edit.field]: edit.value };
    }
}

export function buildBulkOrganizePriorityModel(draft: Pick<BulkOrganizeDraft, 'priorityChoice'>, t: Translate) {
    const selected = draft.priorityChoice ?? BULK_ORGANIZE_KEEP;
    const option = (value: BulkPriorityChoice, label: string) => ({
        value, label, selected: value === selected, edit: { type: 'setPriority' as const, value },
    });
    return {
        label: tFallback(t, 'taskEdit.priorityLabel', 'Priority'),
        selected,
        priority: readBulkOrganizePriority(draft),
        options: [
            option(BULK_ORGANIZE_KEEP, tFallback(t, 'bulk.keepEstimate', 'Keep existing')),
            option(BULK_ORGANIZE_NONE, tFallback(t, 'focus.group.noPriority', 'No priority')),
            ...TASK_EDITOR_PRIORITY_OPTIONS.map((value) => option(value, tFallback(t, `priority.${value}`, value))),
        ],
    };
}

function readBulkOrganizePriority(draft: Pick<BulkOrganizeDraft, 'priorityChoice'>) {
    const priority = draft.priorityChoice;
    if (priority === BULK_ORGANIZE_NONE) return null;
    return priority === BULK_ORGANIZE_KEEP ? undefined : priority;
}

const readBulkOrganizePerson = (draft: Pick<BulkOrganizeDraft, 'status' | 'personChoice' | 'delegateWho'>) => {
    if (draft.personChoice === BULK_ORGANIZE_NONE) return null;
    if (draft.personChoice === 'set' || (draft.personChoice === undefined && draft.status === 'waiting')) {
        return draft.delegateWho.trim() || undefined;
    }
    return undefined;
};

export function isBulkOrganizePersonValid(draft: Pick<BulkOrganizeDraft, 'status' | 'personChoice' | 'delegateWho'>): boolean {
    return draft.status !== 'waiting' || Boolean(readBulkOrganizePerson(draft));
}

export function buildBulkOrganizePersonModel(
    draft: Pick<BulkOrganizeDraft, 'status' | 'personChoice' | 'delegateWho'>,
    names: readonly string[],
    t: Translate,
) {
    const assignedTo = readBulkOrganizePerson(draft);
    const option = (value: BulkPersonChoice, label: string, selected: boolean) => ({
        value, label, selected, edit: { type: 'setPerson' as const, value },
    });
    const query = draft.delegateWho.trim().toLocaleLowerCase();
    return {
        label: tFallback(t, 'taskEdit.assignedTo', 'Assigned To'),
        placeholder: tFallback(t, 'process.delegateWhoPlaceholder', 'Person or team'),
        value: draft.delegateWho,
        assignedTo,
        options: [
            option(BULK_ORGANIZE_KEEP, tFallback(t, 'bulk.keepEstimate', 'Keep existing'), assignedTo === undefined),
            option(BULK_ORGANIZE_NONE, tFallback(t, 'people.unassigned', 'Unassigned'), assignedTo === null),
        ],
        suggestions: names.filter((name) => {
            const normalized = name.toLocaleLowerCase();
            return name.length <= 500 && normalized !== query && normalized.includes(query);
        }).slice(0, 6).map((name) => ({ name, edit: { type: 'setText' as const, field: 'delegateWho' as const, value: name } })),
    };
}

const readBulkOrganizeEstimate = (draft: Pick<BulkOrganizeDraft, 'estimateChoice' | 'estimateText'>) => {
    if (draft.estimateChoice === BULK_ORGANIZE_NONE) return null;
    if (draft.estimateChoice === BULK_ORGANIZE_CUSTOM_ESTIMATE) {
        const parsed = parseTaskEditorTimeEstimate(draft.estimateText ?? '') ?? undefined;
        return isCustomTimeEstimate(parsed) ? parsed : undefined;
    }
    return resolveTimeEstimateOptions().find((value) => value === draft.estimateChoice);
};

export function isBulkOrganizeEstimateValid(draft: Pick<BulkOrganizeDraft, 'estimateChoice' | 'estimateText'>): boolean {
    return (draft.estimateChoice ?? BULK_ORGANIZE_KEEP) === BULK_ORGANIZE_KEEP || readBulkOrganizeEstimate(draft) !== undefined;
}

export function buildBulkOrganizeEstimateModel(draft: Pick<BulkOrganizeDraft, 'estimateChoice' | 'estimateText'>, t: Translate) {
    const selected = draft.estimateChoice ?? BULK_ORGANIZE_KEEP;
    const option = (value: string, label: string) => ({
        value, label, selected: value === selected, edit: { type: 'setEstimate' as const, value },
    });
    return {
        label: tFallback(t, 'taskEdit.timeEstimateLabel', 'Time Estimate'),
        selected,
        timeEstimate: readBulkOrganizeEstimate(draft),
        options: [
            option(BULK_ORGANIZE_KEEP, tFallback(t, 'bulk.keepEstimate', 'Keep existing')),
            option(BULK_ORGANIZE_NONE, tFallback(t, 'bulk.clearEstimate', 'Clear estimate')),
            ...resolveTimeEstimateOptions().map((value) => option(value, formatTimeEstimateLabel(value, { t }))),
            option(BULK_ORGANIZE_CUSTOM_ESTIMATE, tFallback(t, 'recurrence.custom', 'Custom…')),
        ],
        custom: selected === BULK_ORGANIZE_CUSTOM_ESTIMATE ? {
            label: tFallback(t, 'bulk.setEstimate', 'Set estimate'), value: draft.estimateText ?? '', placeholder: '1h 30m',
        } : null,
        validationMessage: !isBulkOrganizeEstimateValid(draft)
            ? tFallback(t, 'bulk.invalidEstimate', 'Enter a valid time estimate.') : null,
    };
}

const chosenId = (choice: string): string | undefined => (
    choice !== BULK_ORGANIZE_KEEP && choice !== BULK_ORGANIZE_NONE ? choice : undefined
);


export function getBulkOrganizeProjectOptions(projects: readonly Project[]): Project[] {
    return projects
        .filter(isSelectableProjectForTaskAssignment)
        .sort((a, b) => a.title.localeCompare(b.title));
}


export function getBulkOrganizeAreaOptions(areas: readonly Area[]): Area[] {
    return areas.filter((area) => !area.deletedAt).sort(compareAreasByOrder);
}

export type BulkOrganizeDialogModel = {
    title: string;

    subtitle: string;
    closeLabel: string;
    cancelLabel: string;
    applyLabel: string;
    statusLabel: string;

    statuses: { value: BulkOrganizeStatus | typeof BULK_ORGANIZE_KEEP; label: string; selected: boolean }[];
    project: { label: string; value: string; accessibilityLabel: string; keepLabel: string; selectedId: string | undefined };

    area: { label: string; value: string; accessibilityLabel: string; keepLabel: string; selectedId: string | undefined; disabled: boolean };

    person: ReturnType<typeof buildBulkOrganizePersonModel>;

    dates: { field: BulkOrganizeDateField; label: string }[];
    estimate: ReturnType<typeof buildBulkOrganizeEstimateModel> | null;
    priority: ReturnType<typeof buildBulkOrganizePriorityModel> | null;
    contexts: { label: string; placeholder: string };
    tags: { label: string; placeholder: string };

    canApply: boolean;
    validationMessage: string;

    createFailed: { project: string; area: string };
};

export function buildBulkOrganizeDialogModel(input: {
    draft: BulkOrganizeDraft;

    projects: readonly Project[];
    areas: readonly Area[];
    selectedCount: number;
    timeEstimatesEnabled?: boolean;
    prioritiesEnabled?: boolean;
    personNames?: readonly string[];
    t: Translate;
}): BulkOrganizeDialogModel {
    const { draft, t } = input;
    const selectedProjectId = chosenId(draft.projectChoice);
    const selectedAreaId = chosenId(draft.areaChoice);
    const selectedProject = selectedProjectId ? input.projects.find((project) => project.id === selectedProjectId) : undefined;
    const selectedArea = selectedAreaId ? input.areas.find((area) => area.id === selectedAreaId) : undefined;
    const projectLabel = tFallback(t, 'taskEdit.projectLabel', 'Project');
    const areaLabel = tFallback(t, 'projects.areaLabel', 'Area');
    const keepProjectLabel = tFallback(t, 'bulk.keepProject', 'Keep project');
    const keepAreaLabel = tFallback(t, 'bulk.keepArea', 'Keep area');
    const projectValue = draft.projectChoice === BULK_ORGANIZE_KEEP
        ? keepProjectLabel
        : draft.projectChoice === BULK_ORGANIZE_NONE
            ? tFallback(t, 'taskEdit.noProjectOption', 'No project')
            : selectedProject?.title ?? projectLabel;
    const areaValue = draft.areaChoice === BULK_ORGANIZE_KEEP
        ? keepAreaLabel
        : draft.areaChoice === BULK_ORGANIZE_NONE
            ? tFallback(t, 'taskEdit.noAreaOption', 'No area')
            : selectedArea?.name ?? areaLabel;
    const isWaiting = draft.status === 'waiting';
    const estimate = input.timeEstimatesEnabled ? buildBulkOrganizeEstimateModel(draft, t) : null;
    return {
        title: tFallback(t, 'bulk.organize', 'Bulk organize'),
        subtitle: `${input.selectedCount} ${tFallback(t, 'bulk.selected', 'selected')} - ${tFallback(t, 'bulk.organizeHintShort', 'Titles and descriptions stay unchanged.')}`,
        closeLabel: tFallback(t, 'common.close', 'Close'),
        cancelLabel: tFallback(t, 'common.cancel', 'Cancel'),
        applyLabel: tFallback(t, 'bulk.applyToSelected', 'Apply to selected'),
        statusLabel: tFallback(t, 'bulk.organizeStatus', 'Status'),
        statuses: [
            { value: BULK_ORGANIZE_KEEP, label: tFallback(t, 'bulk.keepStatus', 'Keep status'), selected: draft.status === BULK_ORGANIZE_KEEP },
            ...BULK_ORGANIZE_STATUS_OPTIONS.map((option) => ({ value: option, label: tFallback(t, `status.${option}`, option), selected: draft.status === option })),
        ],
        project: {
            label: projectLabel,
            value: projectValue,
            accessibilityLabel: `${projectLabel}: ${projectValue}`,
            keepLabel: keepProjectLabel,
            selectedId: selectedProjectId,
        },
        area: {
            label: areaLabel,
            value: areaValue,
            accessibilityLabel: `${areaLabel}: ${areaValue}`,
            keepLabel: keepAreaLabel,
            selectedId: selectedAreaId,
            disabled: Boolean(selectedProjectId),
        },
        person: buildBulkOrganizePersonModel(draft, input.personNames ?? [], t),
        dates: [
            { field: 'startDate', label: tFallback(t, 'taskEdit.startDateLabel', 'Start') },
            { field: 'dueDate', label: tFallback(t, 'taskEdit.dueDateLabel', 'Due') },
            {
                field: 'reviewDate',
                label: isWaiting ? tFallback(t, 'process.followUpLabel', 'Follow-up') : tFallback(t, 'taskEdit.reviewDateLabel', 'Review'),
            },
        ],
        estimate,
        priority: input.prioritiesEnabled === false ? null : buildBulkOrganizePriorityModel(draft, t),
        contexts: { label: tFallback(t, 'taskEdit.contextsLabel', 'Contexts'), placeholder: '@computer, @office' },
        tags: { label: tFallback(t, 'taskEdit.tagsLabel', 'Tags'), placeholder: '#project, #admin' },
        canApply: input.selectedCount > 0 && isBulkOrganizePersonValid(draft) && !estimate?.validationMessage,
        validationMessage: estimate?.validationMessage ?? tFallback(t, 'bulk.waitingPersonRequired', 'Choose who these items are waiting for.'),
        createFailed: {
            project: tFallback(t, 'projects.createFailed', 'Failed to create project.'),
            area: tFallback(t, 'projects.createAreaFailed', 'Failed to create area.'),
        },
    };
}


export function buildBulkOrganizeInput(
    draft: BulkOrganizeDraft,
    timeEstimatesEnabled = false,
    prioritiesEnabled = true,
): BulkOrganizeTaskUpdateInput {
    const input: BulkOrganizeTaskUpdateInput = {
        contexts: parseBulkOrganizeTokenInput(draft.contexts, '@'),
        tags: parseBulkOrganizeTokenInput(draft.tags, '#'),
    };
    if (draft.status !== BULK_ORGANIZE_KEEP) input.status = draft.status;
    if (draft.projectChoice !== BULK_ORGANIZE_KEEP) {
        input.projectId = draft.projectChoice === BULK_ORGANIZE_NONE ? null : draft.projectChoice;
    }
    if (!chosenId(draft.projectChoice) && draft.areaChoice !== BULK_ORGANIZE_KEEP) {
        input.areaId = draft.areaChoice === BULK_ORGANIZE_NONE ? null : draft.areaChoice;
    }
    if (draft.startDate.trim()) input.startTime = draft.startDate.trim();
    if (draft.dueDate.trim()) input.dueDate = draft.dueDate.trim();
    if (draft.reviewDate.trim()) input.reviewAt = draft.reviewDate.trim();
    const timeEstimate = timeEstimatesEnabled ? readBulkOrganizeEstimate(draft) : undefined;
    if (timeEstimate !== undefined) input.timeEstimate = timeEstimate;
    const priority = prioritiesEnabled ? readBulkOrganizePriority(draft) : undefined;
    if (priority !== undefined) input.priority = priority;
    const assignedTo = readBulkOrganizePerson(draft);
    if (assignedTo !== undefined) input.assignedTo = assignedTo;
    return input;
}


export const toBulkOrganizeDateValue = (date: Date | null, formatDate: DateFormatter = safeFormatDate): string => (
    date ? formatDate(date, 'yyyy-MM-dd') : ''
);

export type BulkOrganizeDateFieldModel = {
    label: string;
    value: string;

    displayValue: string;
    placeholder: string;
    calendarAccessibilityLabel: string;

    doneText: string;
    doneLabel: string;

    pickerStart: string;

    quickDates: { preset: 'today' | 'tomorrow'; label: string; accessibilityLabel: string; selected: boolean; value: string }[];
};

export function buildBulkOrganizeDateFieldModel(input: {
    label: string;
    value: string;
    now: Date;
    t: Translate;
    formatDate?: DateFormatter;
}): BulkOrganizeDateFieldModel {
    const { label, value, now, t } = input;
    const formatDate = input.formatDate ?? safeFormatDate;
    const selectedDate = safeParseDate(value);
    const doneText = tFallback(t, 'common.done', 'Done');
    return {
        label,
        value,
        displayValue: selectedDate ? formatDate(selectedDate, 'P') : value,
        placeholder: 'YYYY-MM-DD',
        calendarAccessibilityLabel: `${label}: ${tFallback(t, 'calendar.title', 'Calendar')}`,
        doneText,
        doneLabel: `${label}: ${doneText}`,
        pickerStart: toBulkOrganizeDateValue(selectedDate ?? now, formatDate),
        quickDates: (['today', 'tomorrow'] as const).map((preset, _index, shown) => {
            const chipLabel = getQuickDateLabel(preset, t);
            const selected = isQuickDatePresetSelected(preset, selectedDate, now, shown);
            return {
                preset,
                label: chipLabel,
                accessibilityLabel: `${label}: ${chipLabel}`,
                selected,
                value: selected ? '' : toBulkOrganizeDateValue(getQuickDate(preset, now), formatDate),
            };
        }),
    };
}


export type TaskListBulkWrite =
    | { kind: 'move'; taskIds: string[]; status: TaskStatus }
    | { kind: 'update'; updates: { id: string; updates: Partial<Task> }[] }
    | { kind: 'trash'; taskIds: string[] }
    | { kind: 'restore'; taskIds: string[] };

type TaskLookup = Map<string, Task> | Record<string, Task | undefined>;


export function planBulkTagEdit(
    taskIds: string[],
    tasksById: TaskLookup,
    mode: BulkTaskTokenMode,
    value: string | readonly string[],
): TaskListBulkWrite | null {
    const updates = buildBulkTaskTokenUpdates(taskIds, tasksById, 'tags', value, mode);
    return updates.length > 0 ? { kind: 'update', updates } : null;
}


export function planBulkOrganize(
    taskIds: readonly string[],
    tasksById: ReadonlyMap<string, Task> | Record<string, Task | undefined>,
    input: BulkOrganizeTaskUpdateInput,
): TaskListBulkWrite | null {
    const updates = buildBulkOrganizeTaskUpdates(taskIds, tasksById, input);
    return updates.length > 0 ? { kind: 'update', updates } : null;
}


export function runTaskListBulkWrite(
    store: Pick<TaskStore, 'batchMoveTasks' | 'batchUpdateTasks' | 'batchDeleteTasks' | 'restoreTask'>,
    write: TaskListBulkWrite,
): Promise<void | StoreActionResult | (void | StoreActionResult)[]> {
    switch (write.kind) {
        case 'move': return store.batchMoveTasks(write.taskIds, write.status);
        case 'update': return store.batchUpdateTasks(write.updates);
        case 'trash': return store.batchDeleteTasks(write.taskIds);
        case 'restore': return Promise.all(write.taskIds.map((id) => store.restoreTask(id)));
    }
}


export function getTaskListBulkToast(write: TaskListBulkWrite, t: Translate): {
    tone: 'success';
    title: string;
    message: string;
    undo: { label: string; taskIds: string[] } | null;
} | null {
    if (write.kind === 'restore') return null;
    const count = write.kind === 'update' ? write.updates.length : write.taskIds.length;
    return {
        tone: 'success',
        title: t('common.done'),
        message: formatListItemCount(count, 'task', t),
        undo: write.kind === 'trash' ? { label: getTrashUndoLabel(t), taskIds: [...write.taskIds] } : null,
    };
}
