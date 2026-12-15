import { AlertTriangle } from 'lucide-react';
import {
    createTaskDraft,
    formatI18nTemplate,
    getTaskEditorDisplayValues,
    tFallback,
    type Area,
    type Project,
    type Section,
    type Task,
    type TaskEditorDisplayField,
    type TaskEditorFieldId,
} from '@mindwtr/core';

import type { TaskDraftConflict } from './task-draft-rebase';

const CONFLICT_FIELD_IDS: Partial<Record<keyof Task, TaskEditorFieldId>> = {
    status: 'status',
    projectId: 'project',
    sectionId: 'section',
    areaId: 'area',
    priority: 'priority',
    energyLevel: 'energyLevel',
    assignedTo: 'assignedTo',
    location: 'location',
    timeEstimate: 'timeEstimate',
    recurrence: 'recurrence',
    showFutureRecurrence: 'recurrence',
    startTime: 'startTime',
    relativeStartOffset: 'startTime',
    startReminderLeadMinutes: 'startTime',
    dueDate: 'dueDate',
    dueReminderLeadMinutes: 'dueDate',
    reviewAt: 'reviewAt',
    description: 'description',
    textDirection: 'textDirection',
};

const CONFLICT_LABEL_KEYS: Partial<Record<TaskEditorFieldId, string>> = {
    status: 'taskEdit.statusLabel',
    project: 'taskEdit.projectLabel',
    section: 'taskEdit.sectionLabel',
    area: 'taskEdit.areaLabel',
    priority: 'taskEdit.priorityLabel',
    energyLevel: 'taskEdit.energyLevel',
    assignedTo: 'taskEdit.assignedTo',
    location: 'taskEdit.locationLabel',
    timeEstimate: 'taskEdit.timeEstimateLabel',
    recurrence: 'taskEdit.recurrenceLabel',
    startTime: 'taskEdit.startDateLabel',
    dueDate: 'taskEdit.dueDateLabel',
    reviewAt: 'taskEdit.reviewDateLabel',
    description: 'taskEdit.descriptionLabel',
    textDirection: 'taskEdit.textDirectionLabel',
};

const TASK_FIELD_LABEL_KEYS: Partial<Record<keyof Task, string>> = {
    title: 'taskEdit.titleLabel',
    isFocusedToday: 'agenda.todaysFocus',
    timeSpentMinutes: 'taskEdit.timeSpentLabel',
    reminderPolicy: 'taskEdit.remindersLabel',
    suppressMindwtrReminders: 'taskEdit.remindersLabel',
    repeatReminderMinutes: 'taskEdit.repeatReminderLabel',
    viewSectionIds: 'viewSections.somedaySection',
    completedAt: 'task.completedAtPromptTitle',
};

const MINUTE_FIELDS = new Set<keyof Task>(['timeSpentMinutes', 'repeatReminderMinutes']);

const DISPLAY_FIELDS: Partial<Record<TaskEditorFieldId, TaskEditorDisplayField>> = {
    status: 'status',
    project: 'destination',
    area: 'destination',
    section: 'section',
    priority: 'priority',
    energyLevel: 'energyLevel',
    assignedTo: 'assignedTo',
    timeEstimate: 'timeEstimate',
    recurrence: 'recurrence',
    startTime: 'startTime',
    dueDate: 'dueDate',
    reviewAt: 'reviewAt',
};

const PREVIEW_LENGTH = 80;

export const taskEditorFieldIdsWithConflicts = (conflicts: TaskDraftConflict[]): Set<TaskEditorFieldId> => new Set(
    conflicts.flatMap((conflict) => {
        const fieldId = CONFLICT_FIELD_IDS[conflict.field];
        return fieldId ? [fieldId] : [];
    }),
);

type ConflictContext = {
    base: Task;
    projects: readonly Project[];
    sections: readonly Section[];
    areas: readonly Area[];
    t: (key: string) => string;
};

const describeConflict = (conflict: TaskDraftConflict, { base, projects, sections, areas, t }: ConflictContext) => {
    const fieldId = CONFLICT_FIELD_IDS[conflict.field];
    const label = t(TASK_FIELD_LABEL_KEYS[conflict.field] || (fieldId && CONFLICT_LABEL_KEYS[fieldId]) || 'taskEdit.editTask');
    const displayField = fieldId ? DISPLAY_FIELDS[fieldId] : undefined;
    if (displayField) {
        const theirsDraft = createTaskDraft({ ...base, [conflict.field]: conflict.theirs } as Task);
        return { label, theirs: getTaskEditorDisplayValues({ draft: theirsDraft, projects, sections, areas, t })[displayField].text };
    }
    if (MINUTE_FIELDS.has(conflict.field) && typeof conflict.theirs === 'number' && conflict.theirs > 0) {
        return { label, theirs: t('taskEdit.repeatReminderMinutesShort').replace('{count}', String(conflict.theirs)) };
    }
    if (conflict.field === 'reminderPolicy' || conflict.field === 'suppressMindwtrReminders') {
        const skipped = conflict.theirs === 'skip' || conflict.theirs === true;
        return { label, theirs: t(skipped ? 'taskEdit.suppressMindwtrRemindersViewValue' : 'taskEdit.remindersSummaryOn') };
    }
    if (conflict.field === 'isFocusedToday' && conflict.theirs === true) return { label, theirs: label };
    const text = typeof conflict.theirs === 'string' ? conflict.theirs.trim() : '';
    if (!text) return { label, theirs: t('common.notSet') };
    return { label, theirs: text.length > PREVIEW_LENGTH ? `${text.slice(0, PREVIEW_LENGTH)}…` : text };
};

export function TaskEditorConflictNotice({
    conflicts,
    onResolve,
    ...context
}: ConflictContext & {
    conflicts: TaskDraftConflict[];
    onResolve: (field: keyof Task, keep: 'mine' | 'theirs') => void;
}) {
    if (conflicts.length === 0) return null;
    const { t } = context;
    const useTheirs = tFallback(t, 'taskEdit.conflictUseTheirs', 'Use new value');
    const keepMine = tFallback(t, 'taskEdit.conflictKeepMine', 'Keep mine');
    return (
        <div
            role="status"
            data-testid="task-editor-conflicts"
            className="rounded-md border border-warning/50 bg-warning/10 px-3 py-2 text-sm text-foreground"
        >
            <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                    <p className="font-medium">{tFallback(t, 'taskEdit.conflictTitle', 'Changed outside this editor')}</p>
                    <p className="text-xs text-muted-foreground">
                        {tFallback(t, 'taskEdit.conflictHint', 'Choose a value for each field, then save.')}
                    </p>
                </div>
            </div>
            <ul className="mt-2 space-y-2">
                {conflicts.map((conflict) => {
                    const { label, theirs } = describeConflict(conflict, context);
                    return (
                        <li key={conflict.field} className="flex flex-wrap items-center gap-x-3 gap-y-1 pl-6">
                            <span className="min-w-0 flex-1 text-xs">
                                <span className="font-semibold">{label}</span>
                                {' · '}
                                <span className="break-words text-muted-foreground">
                                    {formatI18nTemplate(tFallback(t, 'taskEdit.conflictNow', 'Now: {{value}}'), { value: theirs })}
                                </span>
                            </span>
                            <span className="flex gap-2">
                                <button
                                    type="button"
                                    aria-label={`${useTheirs}: ${label}`}
                                    onClick={() => onResolve(conflict.field, 'theirs')}
                                    className="rounded border border-border bg-background px-2 py-1 text-xs hover:bg-muted/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                                >
                                    {useTheirs}
                                </button>
                                <button
                                    type="button"
                                    aria-label={`${keepMine}: ${label}`}
                                    onClick={() => onResolve(conflict.field, 'mine')}
                                    className="rounded border border-border bg-background px-2 py-1 text-xs hover:bg-muted/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                                >
                                    {keepMine}
                                </button>
                            </span>
                        </li>
                    );
                })}
            </ul>
        </div>
    );
}
