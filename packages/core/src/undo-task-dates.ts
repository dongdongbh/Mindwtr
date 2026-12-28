import { resolveTaskFocusUpdate } from './focus-star';
import { normalizeFocusTaskLimit } from './focus-utils';
import { taskEditValuesEqual } from './json-value-equality';
import { useTaskStore } from './store';
import type { StoreActionResult } from './store-types';
import { runStoreCommand } from './store-write-gate';
import { computeRelativeStartTime } from './task-relative-start';
import type { Task } from './types';

const DATE_FIELDS = ['startTime', 'dueDate', 'reviewAt'] as const;
const STAMP_FIELDS = new Set(['rev', 'revBy', 'updatedAt']);
const LINKED_FIELDS = ['status', 'pushCount', 'relativeStartOffset'] as const;

type TaskDateField = typeof DATE_FIELDS[number];
export type TaskDatesUndo = { dateFields: TaskDateField[]; before: Partial<Task>; after: Partial<Task> };

const STALE_DATES = 'STALE_REVISION: The dates changed after this edit; it was not undone';

const same = (left: unknown, right: unknown): boolean => taskEditValuesEqual(left ?? null, right ?? null);

function captureTaskDatesUndo(before: Task, after: Task, requested: readonly TaskDateField[]): TaskDatesUndo | undefined {
    const dateFields = requested.filter((field) => !same(before[field], after[field]));
    if (dateFields.length === 0) return undefined;
    const changed = (Object.keys({ ...before, ...after }) as (keyof Task)[])
        .filter((field) => !STAMP_FIELDS.has(field) && !same(before[field], after[field]));
    const fields = [...new Set([...changed, ...LINKED_FIELDS])];
    const pick = (task: Task): Partial<Task> => structuredClone(Object.fromEntries(fields.map((field) => [field, task[field]])));
    return { dateFields, before: pick(before), after: pick(after) };
}

function planTaskDatesUndo(current: Task, undo: TaskDatesUndo, focus: Parameters<typeof resolveTaskFocusUpdate>[2]): Partial<Task> | null {
    const { dateFields, before, after } = undo;
    if (dateFields.every((field) => same(current[field], before[field]))) return {};
    if (!dateFields.every((field) => same(current[field], after[field]))) return null;

    const untouched = (field: keyof Task) => same(current[field], after[field]);
    const restore: Partial<Task> = Object.fromEntries((Object.keys(before) as (keyof Task)[])
        .filter((field) => untouched(field) || (LINKED_FIELDS as readonly string[]).includes(field))
        .map((field) => [field, untouched(field) ? before[field] : current[field]]));

    const { startTime, dueDate, relativeStartOffset } = { ...current, ...restore };
    if (relativeStartOffset && computeRelativeStartTime(dueDate, relativeStartOffset) !== startTime) delete restore.relativeStartOffset;
    const focusIsFull = resolveTaskFocusUpdate(current, { ...current, ...restore }, focus).outcome === 'refused-limit';
    return focusIsFull ? { ...restore, isFocusedToday: false, focusOrder: undefined } : restore;
}

export function updateTaskDatesWithUndo(
    taskId: string,
    updates: Partial<Task>,
): Promise<StoreActionResult & { undo?: TaskDatesUndo }> {
    return runStoreCommand(async () => {
        const state = useTaskStore.getState();
        const before = state._tasksById.get(taskId);
        if (before && (Object.keys(updates) as (keyof Task)[]).every((field) => same(before[field], updates[field]))) return { success: true };
        const write = state.updateTask(taskId, updates);
        const immediate = useTaskStore.getState()._tasksById.get(taskId);
        const result = await write;
        const after = immediate !== before ? immediate : useTaskStore.getState()._tasksById.get(taskId);
        const undo = before && after && captureTaskDatesUndo(before, after, DATE_FIELDS.filter((field) => field in updates));
        return undo ? { ...result, undo } : result;
    });
}

export function undoTaskDates(taskId: string, undo: TaskDatesUndo): Promise<StoreActionResult> {
    return runStoreCommand(async () => {
        const state = useTaskStore.getState();
        const current = state._tasksById.get(taskId);
        const focus = {
            focusedCount: state.getFocusedCount(),
            focusTaskLimit: normalizeFocusTaskLimit(state.settings.gtd?.focusTaskLimit),
            now: new Date(),
        };
        const restore = current && !current.deletedAt ? planTaskDatesUndo(current, undo, focus) : null;
        if (!restore) return { success: false, error: STALE_DATES };
        return Object.keys(restore).length ? state.updateTask(taskId, restore) : { success: true };
    });
}
