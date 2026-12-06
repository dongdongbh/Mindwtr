import type { TaskEditorFieldId, TaskEditorSectionId, TaskEditorSettings } from './types';

export const TASK_EDITOR_DEFAULTS_VERSION = 6;

export const DEFAULT_TASK_EDITOR_ORDER: TaskEditorFieldId[] = [
    'description',
    'status',
    'project',
    'area',
    'section',
    'dueDate',
    'contexts',

    'startTime',
    'reviewAt',
    'recurrence',
    'tags',
    'attachments',
    'checklist',
    'priority',
    'energyLevel',
    'timeEstimate',
    'assignedTo',
    'location',
];

export const DEFAULT_TASK_EDITOR_VISIBLE: TaskEditorFieldId[] = [
    'status',
    'project',
    'area',
    'contexts',
    'dueDate',
    'recurrence',
    'startTime',
    'reviewAt',
    'tags',
    'priority',
    'description',
    'attachments',
    'checklist',
];

export const DEFAULT_TASK_EDITOR_HIDDEN: TaskEditorFieldId[] = DEFAULT_TASK_EDITOR_ORDER.filter(
    (fieldId) => !DEFAULT_TASK_EDITOR_VISIBLE.includes(fieldId)
);

const LEGACY_PERSISTED_TASK_EDITOR_HIDDEN: TaskEditorFieldId[] = [
    'section',
    'priority',
    'energyLevel',
    'timeEstimate',
    'assignedTo',
    'location',
];

const matchesHiddenSet = (hidden: readonly TaskEditorFieldId[] | undefined, target: readonly TaskEditorFieldId[]): boolean =>
    Boolean(hidden)
    && hidden!.length === target.length
    && target.every((field) => hidden!.includes(field));

export function isDefaultTaskEditorHiddenList(hidden: readonly TaskEditorFieldId[] | undefined): boolean {
    return matchesHiddenSet(hidden, DEFAULT_TASK_EDITOR_HIDDEN)
        || matchesHiddenSet(hidden, LEGACY_PERSISTED_TASK_EDITOR_HIDDEN);
}

export function isPersistedDefaultTaskEditorHidden(
    taskEditor: TaskEditorSettings | undefined,
): boolean {
    return Boolean(taskEditor?.defaultsVersion)
        && !taskEditor?.order?.length
        && isDefaultTaskEditorHiddenList(taskEditor?.hidden);
}

const LEGACY_DESCRIPTION_IN_DETAILS_ORDER: TaskEditorFieldId[] = [
    'status', 'project', 'area', 'contexts', 'dueDate', 'section', 'startTime', 'reviewAt', 'recurrence', 'tags',
    'description', 'attachments', 'checklist', 'priority', 'energyLevel', 'timeEstimate', 'assignedTo', 'location',
];

const completesTo = (order: readonly TaskEditorFieldId[], target: readonly TaskEditorFieldId[]): boolean => {
    const known = order.filter((id) => target.includes(id));
    const completed = [...known, ...target.filter((id) => !known.includes(id))];
    return completed.every((id, index) => id === target[index]);
};

export const isDefaultLikeTaskEditorOrder = (order: readonly TaskEditorFieldId[]): boolean =>
    completesTo(order, LEGACY_DESCRIPTION_IN_DETAILS_ORDER) || completesTo(order, DEFAULT_TASK_EDITOR_ORDER);

const savedOrderOf = (taskEditor: TaskEditorSettings | undefined): TaskEditorFieldId[] =>
    Array.isArray(taskEditor?.order) ? taskEditor!.order!.filter((id) => id !== 'textDirection') : [];

const LEGACY_BASIC_FIELDS: TaskEditorFieldId[] = ['status', 'project', 'area', 'contexts', 'dueDate'];

const placesDescriptionAfterLegacyBasic = (order: readonly TaskEditorFieldId[]): boolean => {
    const descriptionIndex = order.indexOf('description');
    return descriptionIndex >= 0 && LEGACY_BASIC_FIELDS.every((id) => !order.includes(id) || order.indexOf(id) < descriptionIndex);
};

const hasCustomOrderWithUnplacedDescription = (taskEditor: TaskEditorSettings | undefined): boolean => {
    const order = savedOrderOf(taskEditor);
    return !taskEditor?.sections?.description && order.length > 0 && !isDefaultLikeTaskEditorOrder(order)
        && placesDescriptionAfterLegacyBasic(order);
};

export type TaskEditorDescriptionPlacementOutcome = 'moved' | 'kept-placed' | 'kept-custom-order';

export function getTaskEditorDescriptionPlacementOutcome(taskEditor: TaskEditorSettings): TaskEditorDescriptionPlacementOutcome {
    if (taskEditor.sections?.description) return 'kept-placed';
    return hasCustomOrderWithUnplacedDescription(taskEditor) ? 'kept-custom-order' : 'moved';
}

export function migrateTaskEditorDescriptionPlacement(taskEditor: TaskEditorSettings): TaskEditorSettings {
    const order = savedOrderOf(taskEditor);
    if (order.length && isDefaultLikeTaskEditorOrder(order)) return { ...taskEditor, order: [...DEFAULT_TASK_EDITOR_ORDER] };
    if (!hasCustomOrderWithUnplacedDescription(taskEditor)) return taskEditor;
    return { ...taskEditor, sections: { ...(taskEditor.sections ?? {}), description: 'details' } };
}

export const TASK_EDITOR_FIXED_FIELDS: TaskEditorFieldId[] = [];

export const TASK_EDITOR_SECTION_ORDER: TaskEditorSectionId[] = ['basic', 'scheduling', 'organization', 'details'];

export const DEFAULT_TASK_EDITOR_SECTION_BY_FIELD: Record<TaskEditorFieldId, TaskEditorSectionId> = {
    status: 'basic',
    project: 'basic',
    section: 'basic',
    area: 'basic',
    priority: 'organization',
    energyLevel: 'organization',
    assignedTo: 'organization',
    contexts: 'basic',
    tags: 'organization',
    location: 'details',
    timeEstimate: 'organization',
    recurrence: 'scheduling',
    startTime: 'scheduling',
    dueDate: 'basic',
    reviewAt: 'scheduling',
    description: 'basic',
    textDirection: 'details',
    attachments: 'details',
    checklist: 'details',
};

export const TASK_EDITOR_SECTIONABLE_FIELDS: TaskEditorFieldId[] = DEFAULT_TASK_EDITOR_ORDER.filter(
    (fieldId) => !TASK_EDITOR_FIXED_FIELDS.includes(fieldId) && fieldId !== 'textDirection'
);

export const DEFAULT_TASK_EDITOR_SECTION_OPEN: Record<TaskEditorSectionId, boolean> = {
    basic: true,
    scheduling: false,
    organization: false,
    details: false,
};

const isTaskEditorSectionId = (value: unknown): value is TaskEditorSectionId =>
    value === 'basic' || value === 'scheduling' || value === 'organization' || value === 'details';

export const isTaskEditorSectionableField = (fieldId: TaskEditorFieldId): boolean =>
    TASK_EDITOR_SECTIONABLE_FIELDS.includes(fieldId);


export function isTaskEditorSectionFieldVisible(
    taskEditor: TaskEditorSettings | undefined,
    { projectId, sectionId, hasProjectSections }: {
        projectId: string | undefined;
        sectionId: string | undefined;
        hasProjectSections: boolean;
    },
): boolean {
    if (!projectId) return false;
    if (sectionId) return true;
    const hidden = taskEditor?.hidden;
    if (hidden && !isPersistedDefaultTaskEditorHidden(taskEditor)) return !hidden.includes('section');
    return hasProjectSections;
}

export function isTaskEditorPriorityFieldVisible(
    taskEditor: TaskEditorSettings | undefined,
    { prioritiesEnabled, hasValue }: {
        prioritiesEnabled: boolean;
        hasValue: boolean;
    },
): boolean {
    if (!prioritiesEnabled) return false;
    if (hasValue) return true;
    const hidden = taskEditor?.hidden;
    if (hidden && !isPersistedDefaultTaskEditorHidden(taskEditor)) return !hidden.includes('priority');
    return true;
}

export const getTaskEditorSectionAssignments = (
    taskEditor: TaskEditorSettings | undefined
): Record<TaskEditorFieldId, TaskEditorSectionId> => {
    const savedSections = taskEditor?.sections ?? {};
    const next = { ...DEFAULT_TASK_EDITOR_SECTION_BY_FIELD };
    (Object.keys(savedSections) as TaskEditorFieldId[]).forEach((fieldId) => {
        const sectionId = savedSections[fieldId];
        if (!isTaskEditorSectionableField(fieldId) || !isTaskEditorSectionId(sectionId)) return;
        next[fieldId] = sectionId;
    });
    return next;
};

export const getTaskEditorSectionOpenDefaults = (
    taskEditor: TaskEditorSettings | undefined
): Record<TaskEditorSectionId, boolean> => {
    const savedSectionOpen = taskEditor?.sectionOpen ?? {};
    return {
        basic: DEFAULT_TASK_EDITOR_SECTION_OPEN.basic,
        scheduling: typeof savedSectionOpen.scheduling === 'boolean'
            ? savedSectionOpen.scheduling
            : DEFAULT_TASK_EDITOR_SECTION_OPEN.scheduling,
        organization: typeof savedSectionOpen.organization === 'boolean'
            ? savedSectionOpen.organization
            : DEFAULT_TASK_EDITOR_SECTION_OPEN.organization,
        details: typeof savedSectionOpen.details === 'boolean'
            ? savedSectionOpen.details
            : DEFAULT_TASK_EDITOR_SECTION_OPEN.details,
    };
};


export function normalizeTaskEditorOrder(
    savedOrder: TaskEditorFieldId[],
    disabledFields: ReadonlySet<TaskEditorFieldId>
): TaskEditorFieldId[] {
    const known = new Set(DEFAULT_TASK_EDITOR_ORDER);
    const normalized = isDefaultLikeTaskEditorOrder(savedOrder) ? [] : savedOrder.filter((id) => known.has(id));
    const missing = DEFAULT_TASK_EDITOR_ORDER.filter((id) => !normalized.includes(id));
    return [...normalized, ...missing].filter((id) => !disabledFields.has(id));
}
