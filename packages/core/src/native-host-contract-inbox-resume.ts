import { isObjectRecord, isTimeEstimate } from './native-host-contract-menu-views';
import {
    createProcessInboxDraft,
    PROCESS_INBOX_ENERGY_LEVEL_OPTIONS,
    PROCESS_INBOX_PRIORITY_OPTIONS,
    type ProcessInboxAnswers,
    type ProcessInboxDraft,
    type ProcessInboxMode,
} from './process-inbox-model';
import { hasTimeComponent, safeFormatDate } from './date';
import { mergeTokenList } from './store-latest-updates';
import type { Task } from './types';

export type NativeInboxSessionState = { opened: Task; answers: ProcessInboxAnswers };

export type NativeInboxWaitingInput = { edit?: unknown; mode?: ProcessInboxMode; reload?: boolean };

export type NativeInboxResume = NativeInboxSessionState & {
    taskId: string;
    mode: ProcessInboxMode;
    draft: ProcessInboxDraft;
    suggestionRevision: number;
    waiting: NativeInboxWaitingInput[];
};

type Check = (value: unknown) => boolean;

const isString: Check = (value) => typeof value === 'string';
const isRecord: Check = (value) => isObjectRecord(value);
const isBoolean: Check = (value) => typeof value === 'boolean';
const listOf = (check: Check): Check => (value) => Array.isArray(value) && value.every(check);
const orNull = (check: Check): Check => (value) => value === null || check(value);
const orAbsent = (check: Check): Check => (value) => value === undefined || check(value);
const isDateValue: Check = (value) => isObjectRecord(value) && isString(value.date) && isBoolean(value.dateOnly)
    && orAbsent(isBoolean)(value.useDefaultTime) && orAbsent(isString)(value.time);
const isBrowseScope: Check = (value) => isObjectRecord(value)
    && (value.kind === 'all' || value.kind === 'none' || (value.kind === 'area' && isString(value.areaId)));

const DRAFT_CHECKS: Record<keyof ProcessInboxDraft, Check> = {
    title: isString,
    description: isString,
    projectId: orNull(isString),
    sectionId: orAbsent(orNull(isString)),
    areaId: orNull(isString),
    projectSearch: isString,
    projectBrowseScope: orAbsent(isBrowseScope),
    contexts: listOf(isString),
    tags: listOf(isString),
    tokenInput: isString,
    priority: orNull((value) => PROCESS_INBOX_PRIORITY_OPTIONS.some((option) => option === value)),
    energyLevel: orNull((value) => PROCESS_INBOX_ENERGY_LEVEL_OPTIONS.some((option) => option === value)),
    assignedTo: isString,
    timeEstimate: orNull((value) => isTimeEstimate(value)),
    startTime: orNull(isDateValue),
    dueDate: orNull(isDateValue),
    reviewAt: orNull(isDateValue),
    delegateWho: isString,
    followUp: orNull(isDateValue),
    convertToProject: isBoolean,
    titleBeforeConversion: orAbsent(isString),
    nextAction: isString,
    extraActions: listOf(isString),
    somedaySectionId: orNull(isString),
    showAdvancedOptions: isBoolean,
    dirtyScheduleFields: listOf((value) => value === 'startTime' || value === 'dueDate' || value === 'reviewAt'),
};
const DRAFT_FIELDS = Object.keys(DRAFT_CHECKS) as Array<keyof ProcessInboxDraft>;

const isDraft = (value: unknown): value is ProcessInboxDraft => isObjectRecord(value)
    && Object.keys(value).every((field) => DRAFT_FIELDS.some((known) => known === field))
    && DRAFT_FIELDS.every((field) => DRAFT_CHECKS[field](value[field]));

const isMode: Check = (value) => value === 'guided' || value === 'quick';
const oneOf = (...options: string[]): Check => (value) => options.some((option) => option === value);

const TASK_CHECKS: Partial<Record<keyof Task, Check>> = {
    title: isString,
    status: isString,
    createdAt: isString,
    updatedAt: isString,
    contexts: orAbsent(listOf(isString)),
    tags: orAbsent(listOf(isString)),
    checklist: orAbsent(orNull(listOf(isRecord))),
    attachments: orAbsent(orNull(listOf(isRecord))),
    viewSectionIds: orAbsent(orNull(isRecord)),
    ...Object.fromEntries((['description', 'projectId', 'sectionId', 'areaId', 'assignedTo', 'startTime', 'dueDate', 'reviewAt'] as const)
        .map((field) => [field, orAbsent(orNull(isString))])),
};

const isOpenedTask = (value: unknown, taskId: unknown): value is Task => isObjectRecord(value) && value.id === taskId
    && Object.entries(TASK_CHECKS).every(([field, check]) => check(value[field]));

const ANSWER_CHECKS: Record<keyof ProcessInboxAnswers, Check> = {
    actionability: orNull(oneOf('actionable', 'later', 'incubate', 'trash', 'someday', 'reference')),
    twoMinute: orNull(oneOf('yes', 'no')),
    execution: orNull(oneOf('defer', 'delegate')),
    oneActionAnswered: isBoolean,
};
const isAnswers: Check = (value) => isObjectRecord(value) && Object.keys(value).length === Object.keys(ANSWER_CHECKS).length
    && Object.entries(ANSWER_CHECKS).every(([field, check]) => check(value[field]));

const isWaitingInput: Check = (value) => isObjectRecord(value) && Object.keys(value).length === 1
    && (isObjectRecord(value.edit) || isMode(value.mode) || value.reload === true || value.refresh === true);

export const isNativeInboxResume = (value: unknown): value is NativeInboxResume => isObjectRecord(value)
    && Object.keys(value).length === 7 && isString(value.taskId) && isOpenedTask(value.opened, value.taskId) && isDraft(value.draft)
    && isAnswers(value.answers) && isMode(value.mode) && Number.isSafeInteger(value.suggestionRevision)
    && listOf(isWaitingInput)(value.waiting);

const DESTINATION_FIELDS = ['projectId', 'sectionId', 'areaId'] as const;
const DATE_FIELDS = ['startTime', 'dueDate', 'reviewAt'] as const;

const pick = <T extends object, K extends keyof T>(source: T, fields: readonly K[]) => (
    Object.fromEntries(fields.map((field) => [field, source[field]])) as Pick<T, K>
);

export function ontoLatestInboxTask(
    { base, draft }: { base: Task; draft: ProcessInboxDraft },
    latest: Task,
    defaultAreaId: string | null,
): { task: Task; base: Task; draft: ProcessInboxDraft } {
    const opened = createProcessInboxDraft(base, defaultAreaId);
    const changed = (field: keyof ProcessInboxDraft) => (draft[field] ?? null) !== (opened[field] ?? null);
    const choseDestination = draft.convertToProject || DESTINATION_FIELDS.some(changed);
    const changedDate = (field: typeof DATE_FIELDS[number]) => draft.dirtyScheduleFields.includes(field);
    const untouched = [
        ...(choseDestination ? [] : DESTINATION_FIELDS),
        ...(changed('somedaySectionId') ? [] : ['somedaySectionId'] as const),
        ...DATE_FIELDS.filter((field) => !changedDate(field)),
    ];
    return {
        task: changedDate('startTime') ? { ...latest, startTime: base.startTime } : latest,
        base: { ...base, ...pick(latest, [...DESTINATION_FIELDS, ...DATE_FIELDS, 'viewSectionIds']) },
        draft: { ...draft, ...pick(createProcessInboxDraft(latest, defaultAreaId), untouched) },
    };
}

export const withInboxDestinationOf = (
    { base, draft }: { base: Task; draft: ProcessInboxDraft },
    latest: Task,
    defaultAreaId: string | null,
): { base: Task; draft: ProcessInboxDraft } => ({
    base: { ...base, ...pick(latest, DESTINATION_FIELDS) },
    draft: { ...draft, ...pick(createProcessInboxDraft(latest, defaultAreaId), DESTINATION_FIELDS) },
});

const SINGLE_FIELDS = ['title', 'description', 'assignedTo', 'priority', 'energyLevel', 'timeEstimate'] as const;

export function rebaseInboxDraft(
    { base, draft }: { base: Task; draft: ProcessInboxDraft },
    latest: Task,
    defaultAreaId: string | null,
): ProcessInboxDraft {
    const opened = createProcessInboxDraft(base, defaultAreaId);
    const fresh = createProcessInboxDraft(latest, defaultAreaId);
    const merged = ontoLatestInboxTask({ base, draft }, latest, defaultAreaId).draft;
    const { startTime } = merged;
    const pickedStart = startTime && draft.dirtyScheduleFields.includes('startTime') && !startTime.dateOnly && !startTime.time;
    const openedTime = base.startTime && hasTimeComponent(base.startTime) ? safeFormatDate(base.startTime, 'HH:mm') : '';
    return {
        ...merged,
        ...pick(fresh, SINGLE_FIELDS.filter((field) => draft[field] === opened[field])),
        ...(draft.titleBeforeConversion === opened.title ? { titleBeforeConversion: fresh.title } : {}),
        contexts: mergeTokenList(opened.contexts, draft.contexts, fresh.contexts),
        tags: mergeTokenList(opened.tags, draft.tags, fresh.tags),
        ...(pickedStart ? { startTime: { ...startTime, ...(openedTime ? { time: openedTime } : { useDefaultTime: true }) } } : {}),
    };
}
