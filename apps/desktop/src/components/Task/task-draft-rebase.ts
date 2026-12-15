import {
    createTaskDraft,
    taskDraftToChangedUpdatePatch,
    taskEditValuesEqual,
    TASK_DRAFT_FIELD_KEYS,
    type Attachment,
    type Task,
    type TaskDraft,
} from '@mindwtr/core';

export type TaskDraftConflict = { field: keyof Task; theirs: unknown };

export type RebasedTaskDraft = {
    base: Task;
    draft: TaskDraft;
    conflicts: TaskDraftConflict[];
    latest: Task;
};

const FIELDS_MERGED_AT_SAVE = new Set<keyof Task>(['tags', 'contexts', 'checklist', 'attachments']);

const withField = (task: Task, field: keyof Task, value: unknown): Task => {
    const next: Record<string, unknown> = { ...task };
    if (value === undefined) delete next[field];
    else next[field] = value;
    return next as unknown as Task;
};

const moveDraftToBase = (draft: TaskDraft, oldBase: Task, newBase: Task, overwriteEdits: boolean): TaskDraft => {
    const before = createTaskDraft(oldBase);
    const after = createTaskDraft(newBase);
    const next: TaskDraft = { ...draft, dateInputBaseline: after.dateInputBaseline };
    for (const key of TASK_DRAFT_FIELD_KEYS) {
        if (taskEditValuesEqual(before[key], after[key])) continue;
        if (overwriteEdits || taskEditValuesEqual(draft[key], before[key])) {
            (next as Record<string, unknown>)[key] = after[key];
        }
    }
    return next;
};

export function rebaseTaskDraft({
    base,
    draft,
    latest,
    attachments,
    submitted,
    holdAttachments = false,
}: {
    base: Task;
    draft: TaskDraft;
    latest: Task;
    attachments?: Attachment[];
    submitted?: Partial<Task> | null;
    holdAttachments?: boolean;
}): RebasedTaskDraft {
    const mine = taskDraftToChangedUpdatePatch(draft, base, attachments ? { attachments } : {}) ?? {};
    let nextBase = latest;
    const conflicts: TaskDraftConflict[] = [];
    const editedFields = new Set(Object.keys(mine) as (keyof Task)[]);
    if (holdAttachments) editedFields.add('attachments');
    for (const field of editedFields) {
        const theirs = latest[field];
        if (taskEditValuesEqual(theirs, base[field])) continue;
        if (taskEditValuesEqual(theirs, mine[field])) continue;
        if (submitted && field in submitted && taskEditValuesEqual(theirs, submitted[field])) continue;
        nextBase = withField(nextBase, field, base[field]);
        if (!FIELDS_MERGED_AT_SAVE.has(field)) conflicts.push({ field, theirs });
    }
    return { base: nextBase, draft: moveDraftToBase(draft, base, nextBase, false), conflicts, latest };
}

export function resolveTaskDraftConflict(
    rebased: RebasedTaskDraft,
    field: keyof Task,
    keep: 'mine' | 'theirs',
): RebasedTaskDraft {
    const conflict = rebased.conflicts.find((candidate) => candidate.field === field);
    if (!conflict) return rebased;
    const base = withField(rebased.base, field, conflict.theirs);
    const draft = keep === 'theirs'
        ? moveDraftToBase(rebased.draft, rebased.base, base, true)
        : { ...rebased.draft, dateInputBaseline: createTaskDraft(base).dateInputBaseline };
    return {
        ...rebased,
        base,
        draft,
        conflicts: rebased.conflicts.filter((candidate) => candidate !== conflict),
    };
}
