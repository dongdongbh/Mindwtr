import {
  buildTaskFocusEligibilityContext,
  filterTasksBySearch,
  getTaskFocusEligibility,
  PRIORITY_RANK,
  safeParseDate,
  taskMatchesQuery,
  type Project as CoreProject,
  type RelativeStartOffset,
  type Section as CoreSection,
  type Task as CoreTask,
} from '@mindwtr/core';

import { ValidationError } from './errors.js';
import { filterUndefined } from './filter-undefined.js';
import {
  MAX_TASK_LIST_LIMIT,
  MAX_TASK_QUICK_ADD_LENGTH,
  MAX_TASK_TITLE_LENGTH,
  normalizeNullableTaskDueReminderLeadMinutes,
  normalizeNullableTaskRecurrence,
  normalizeNullableTaskRelativeStartOffset,
  normalizeNullableTaskRepeatReminderMinutes,
  normalizeNullableTaskStartReminderLeadMinutes,
  normalizeNullableTaskTimeSpentMinutes,
  normalizeNullableTaskTokens,
  normalizeOptionalTaskDueReminderLeadMinutes,
  normalizeOptionalTaskRecurrence,
  normalizeOptionalTaskRelativeStartOffset,
  normalizeOptionalTaskRepeatReminderMinutes,
  normalizeOptionalTaskStartReminderLeadMinutes,
  normalizeOptionalTaskTimeSpentMinutes,
  normalizeOptionalTaskTokens,
} from './input-validation.js';
import { buildLinkAttachments, linkAttachmentsCreateSchema, normalizeLinkAttachmentInputs } from './link-attachments.js';
import type {
  AddTaskInput,
  Area,
  ListTasksInput,
  Project,
  Task,
  TaskRow,
  TaskStatus,
  UpdateTaskInput,
} from './queries.js';
import { pickDefinedTaskFields, TASK_CREATE_FIELD_NAMES, TASK_PATCH_FIELD_NAMES } from './task-write-fields.js';
import { normalizeViewSectionIds } from './view-sections.js';

export type McpTaskQuerySnapshot = {
  tasks: readonly Task[];
  projects: readonly CoreProject[];
  sections?: readonly CoreSection[];
  allTasksForEligibility?: readonly Task[];
};

export const clampMcpTaskListLimit = (value: number | undefined): number => (
  Number.isFinite(value) ? Math.max(1, Math.min(MAX_TASK_LIST_LIMIT, value as number)) : 200
);

export const clampMcpTaskListOffset = (value: number | undefined): number => (
  Number.isFinite(value) ? Math.max(0, value as number) : 0
);

export type McpDueDateCalendar = 'utc' | 'local';

const ISO_EXPLICIT_OFFSET_PATTERN = /(?:[Zz]|[+-]\d{2}:?\d{2})$/;
const ISO_LOCAL_DATETIME_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/;

export const calendarDayKey = (
  value: string | undefined | null,
  calendar: McpDueDateCalendar = 'utc',
): string => {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (trimmed.length < 10) return '';
  const localMatch = ISO_LOCAL_DATETIME_PATTERN.exec(trimmed);
  if (localMatch) {
    const [, yearText, monthText, dayText, hourText, minuteText, secondText] = localMatch;
    const hour = Number(hourText);
    const minute = Number(minuteText);
    const second = secondText ? Number(secondText) : 0;
    if (hour > 23 || minute > 59 || second > 59) return '';
    const parsed = safeParseDate(trimmed);
    if (!parsed) return '';
    return `${yearText}-${monthText}-${dayText}`;
  }
  const parsed = safeParseDate(trimmed);
  if (!parsed) return '';
  if (calendar === 'local') {
    const year = String(parsed.getFullYear()).padStart(4, '0');
    const month = String(parsed.getMonth() + 1).padStart(2, '0');
    const day = String(parsed.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }
  return ISO_EXPLICIT_OFFSET_PATTERN.test(trimmed)
    ? parsed.toISOString().slice(0, 10)
    : trimmed.slice(0, 10);
};

const compareCodePoints = (left: string, right: string): number => (
  left < right ? -1 : left > right ? 1 : 0
);

const taskSortValue = (task: Task, sortBy: NonNullable<ListTasksInput['sortBy']>): string | number => {
  if (sortBy === 'priority') return task.priority ? PRIORITY_RANK[task.priority] ?? 0 : 0;
  const value = task[sortBy];
  return typeof value === 'string' ? value : '';
};

const sortMcpTasks = (tasks: readonly Task[], input: ListTasksInput): Task[] => {
  const sortBy = input.sortBy ?? 'updatedAt';
  const direction = input.sortOrder === 'asc' ? 1 : -1;
  return [...tasks].sort((left, right) => {
    const leftValue = taskSortValue(left, sortBy);
    const rightValue = taskSortValue(right, sortBy);
    if (leftValue < rightValue) return -1 * direction;
    if (leftValue > rightValue) return direction;
    return compareCodePoints(left.id, right.id);
  });
};

export const applyMcpTaskSearchAndView = (
  tasks: readonly Task[],
  snapshot: Pick<McpTaskQuerySnapshot, 'projects' | 'sections' | 'allTasksForEligibility'>,
  input: Pick<ListTasksInput, 'search' | 'view'>,
): Task[] => {
  const searched = input.search
    ? filterTasksBySearch([...tasks] as CoreTask[], [...snapshot.projects], input.search)
    : [...tasks];
  if (!input.view) return searched;
  const eligibilityTasks = [...(snapshot.allTasksForEligibility ?? tasks)] as CoreTask[];
  const context = buildTaskFocusEligibilityContext({
    tasks: eligibilityTasks,
    projects: [...snapshot.projects],
    sections: [...(snapshot.sections ?? [])],
  });
  const wanted = input.view === 'blocked' ? 'sequential' : input.view === 'deferred' ? 'deferred' : 'eligible';
  return searched.filter((task) => getTaskFocusEligibility(task, { tasks: eligibilityTasks, ...context }).reason === wanted);
};

export function evaluateMcpTaskListQuery(
  snapshot: McpTaskQuerySnapshot,
  input: ListTasksInput,
  options: { dueDateCalendar?: McpDueDateCalendar } = {},
): TaskRow[] {
  const calendar = options.dueDateCalendar ?? 'utc';
  const dueDateFrom = calendarDayKey(input.dueDateFrom, calendar);
  const dueDateTo = calendarDayKey(input.dueDateTo, calendar);
  const filtered = snapshot.tasks.filter((task) => {
    if (!taskMatchesQuery(task, {
      status: input.status,
      projectId: input.projectId,
      includeDeleted: input.includeDeleted,
      includeArchived: true,
      isFocusedToday: input.isFocusedToday,
    })) return false;
    const due = calendarDayKey(task.dueDate, calendar);
    if (dueDateFrom && (!due || due < dueDateFrom)) return false;
    if (dueDateTo && (!due || due > dueDateTo)) return false;
    return true;
  });
  const viewed = applyMcpTaskSearchAndView(filtered, {
    projects: snapshot.projects,
    sections: snapshot.sections,
    allTasksForEligibility: snapshot.allTasksForEligibility ?? snapshot.tasks,
  }, input);
  const offset = clampMcpTaskListOffset(input.offset);
  const limit = clampMcpTaskListLimit(input.limit);
  return sortMcpTasks(viewed, input).slice(offset, offset + limit);
}

export function sortMcpAreas(areas: readonly Area[]): Area[] {
  return areas
    .filter((area) => !area.deletedAt)
    .sort((left, right) => ((left.order ?? 0) - (right.order ?? 0)) || compareCodePoints(right.updatedAt, left.updatedAt));
}

export function normalizeMcpProjectRow(project: CoreProject): Project {
  return {
    ...project,
    orderNum: (project as Project).orderNum ?? project.order,
  };
}

export type NormalizeMcpAddTaskOptions = {
  attachmentsMode?: 'build' | 'inputs' | 'none';
  parseStatus?: (value: string | undefined) => TaskStatus | undefined;
  preserveZeroLeadMinutes?: boolean;
};

export function normalizeMcpAddTaskInput(
  input: AddTaskInput,
  options: NormalizeMcpAddTaskOptions = {},
): { title?: string; quickAdd?: string; props: Record<string, unknown> } {
  const hasTitle = typeof input.title === 'string' && input.title.trim().length > 0;
  const hasQuickAdd = typeof input.quickAdd === 'string' && input.quickAdd.trim().length > 0;
  if (!hasTitle && !hasQuickAdd) throw new ValidationError('Either title or quickAdd is required');
  if (hasTitle && hasQuickAdd) throw new ValidationError('Provide either title or quickAdd, not both');
  if (hasTitle && input.title!.trim().length > MAX_TASK_TITLE_LENGTH) {
    throw new ValidationError(`Task title too long (max ${MAX_TASK_TITLE_LENGTH} characters)`);
  }
  if (hasQuickAdd && input.quickAdd!.trim().length > MAX_TASK_QUICK_ADD_LENGTH) {
    throw new ValidationError(`Quick-add input too long (max ${MAX_TASK_QUICK_ADD_LENGTH} characters)`);
  }
  const attachmentsMode = options.attachmentsMode ?? 'build';
  let attachments: unknown = undefined;
  if (attachmentsMode !== 'none' && input.attachments !== undefined) {
    if (attachmentsMode === 'inputs') {
      const parsed = linkAttachmentsCreateSchema.parse(input.attachments);
      attachments = normalizeLinkAttachmentInputs(parsed);
    } else {
      attachments = buildLinkAttachments(input.attachments);
    }
  }
  const dueLead = normalizeOptionalTaskDueReminderLeadMinutes(input.dueReminderLeadMinutes);
  const startLead = normalizeOptionalTaskStartReminderLeadMinutes(input.startReminderLeadMinutes);
  const props = filterUndefined({
    ...pickDefinedTaskFields(TASK_CREATE_FIELD_NAMES, input),
    viewSectionIds: normalizeViewSectionIds(input.viewSectionIds),
    status: options.parseStatus ? options.parseStatus(input.status) : input.status,
    projectId: input.projectId,
    sectionId: input.sectionId,
    dueDate: input.dueDate,
    startTime: input.startTime,
    recurrence: normalizeOptionalTaskRecurrence(input.recurrence),
    contexts: normalizeOptionalTaskTokens('contexts', input.contexts),
    tags: normalizeOptionalTaskTokens('tags', input.tags),
    description: input.description,
    priority: input.priority,
    energyLevel: input.energyLevel,
    assignedTo: input.assignedTo,
    timeEstimate: input.timeEstimate,
    relativeStartOffset: normalizeOptionalTaskRelativeStartOffset(input.relativeStartOffset),
    timeSpentMinutes: normalizeOptionalTaskTimeSpentMinutes(input.timeSpentMinutes),
    repeatReminderMinutes: normalizeOptionalTaskRepeatReminderMinutes(input.repeatReminderMinutes),
    dueReminderLeadMinutes: dueLead,
    startReminderLeadMinutes: startLead,
    attachments,
  });
  return {
    ...(hasTitle ? { title: input.title } : {}),
    ...(hasQuickAdd ? { quickAdd: input.quickAdd } : {}),
    props,
  };
}

export type NormalizeMcpUpdateTaskOptions = {
  nullMode: 'undefined' | 'preserve-null';
  parseStatus?: (value: string | undefined) => TaskStatus | undefined;
};

export function normalizeMcpUpdateTaskPatch(
  input: UpdateTaskInput,
  options: NormalizeMcpUpdateTaskOptions,
): Record<string, unknown> {
  const preserveNull = options.nullMode === 'preserve-null';
  const nullableValue = <T>(value: T | null): T | null | undefined => (
    preserveNull ? value : (value ?? undefined)
  );
  const patch: Record<string, unknown> = {};
  if (input.title !== undefined) patch.title = input.title;
  if (input.status !== undefined) {
    patch.status = options.parseStatus ? options.parseStatus(input.status) : input.status;
  }
  if (input.projectId !== undefined) patch.projectId = nullableValue(input.projectId);
  if (input.sectionId !== undefined) patch.sectionId = nullableValue(input.sectionId);
  if (input.dueDate !== undefined) patch.dueDate = nullableValue(input.dueDate);
  if (input.startTime !== undefined) patch.startTime = nullableValue(input.startTime);
  if (input.recurrence !== undefined) {
    const normalizedRecurrence = normalizeNullableTaskRecurrence(input.recurrence);
    patch.recurrence = preserveNull ? normalizedRecurrence : (normalizedRecurrence ?? undefined);
  }
  if (input.contexts !== undefined) patch.contexts = normalizeNullableTaskTokens('contexts', input.contexts) ?? [];
  if (input.tags !== undefined) patch.tags = normalizeNullableTaskTokens('tags', input.tags) ?? [];
  if (input.description !== undefined) patch.description = nullableValue(input.description);
  if (input.priority !== undefined) patch.priority = nullableValue(input.priority);
  if (input.energyLevel !== undefined) patch.energyLevel = nullableValue(input.energyLevel);
  if (input.assignedTo !== undefined) patch.assignedTo = nullableValue(input.assignedTo);
  if (input.timeEstimate !== undefined) patch.timeEstimate = nullableValue(input.timeEstimate);

  for (const name of TASK_PATCH_FIELD_NAMES) {
    const value = (input as Record<string, unknown>)[name];
    if (value === undefined) continue;
    if (name === 'viewSectionIds') {
      patch.viewSectionIds = normalizeViewSectionIds(value, true);
    } else if (name === 'relativeStartOffset') {
      const normalized = normalizeNullableTaskRelativeStartOffset(value as RelativeStartOffset | null);
      patch.relativeStartOffset = preserveNull ? normalized : (normalized ?? undefined);
    } else if (name === 'timeSpentMinutes') {
      const normalized = normalizeNullableTaskTimeSpentMinutes(value as number | null);
      patch.timeSpentMinutes = preserveNull ? normalized : (normalized ?? undefined);
    } else if (name === 'dueReminderLeadMinutes') {
      patch.dueReminderLeadMinutes = normalizeNullableTaskDueReminderLeadMinutes(value as number | null) ?? 0;
    } else if (name === 'startReminderLeadMinutes') {
      patch.startReminderLeadMinutes = normalizeNullableTaskStartReminderLeadMinutes(value as number | null) ?? 0;
    } else if (name === 'repeatReminderMinutes') {
      const normalized = normalizeNullableTaskRepeatReminderMinutes(value as number | null);
      patch.repeatReminderMinutes = preserveNull ? normalized : (normalized ?? undefined);
    } else if (typeof value === 'boolean') {
      patch[name] = value;
    } else {
      patch[name] = preserveNull ? value : (value ?? undefined);
    }
  }
  return patch;
}
