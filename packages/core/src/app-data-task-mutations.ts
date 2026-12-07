import { safeParseDate } from './date';
import { resolveTaskFocusUpdate, type TaskFocusUpdateDecision } from './focus-star';
import { normalizeFocusTaskLimit } from './focus-utils';
import { taskEditValuesEqual } from './json-value-equality';
import { hasRecurrenceRule, type RecurrenceProjection } from './recurrence';
import {
    applyTaskProjectReactivationTransition,
    applyTaskUpdates,
    findExistingRecurringFollowUp,
    findTaskProjectReactivationTarget,
    getNextProjectOrder,
    getTaskOrder,
    isRestorableProjectArchiveSection,
    isTaskCountedAsFocused,
    isTaskSectionProjectArchiveReference,
    nextRevision,
    normalizeTaskUpdate,
    replaceEntityInArray,
    stampNewRecurringFollowUp,
    type ProjectOrderReserver,
    type TaskCompletionSource,
} from './store-helpers';
import { buildTaskContainerMovePatch } from './task-container-rules';
import { normalizeCancellationTimestamp } from './task-status';
import type { FocusDateLookup } from './task-utils';
import { retainTaskTaxonomy } from './taxonomy-catalog';
import type { AppData, Section, Task } from './types';

const hasOwnField = (value: object, field: PropertyKey): boolean => Object.prototype.hasOwnProperty.call(value, field);

const stripTaskRevisionMeta = ({ rev: _rev, revBy: _revBy, updatedAt: _updatedAt, ...rest }: Task) => rest;

const countFocusedTasksAt = (tasks: readonly Task[], now: Date): number => {
    let count = 0;
    for (const task of tasks) {
        if (isTaskCountedAsFocused(task, now)) count += 1;
    }
    return count;
};

export const prepareTaskUpdatesForStore = ({
    task,
    updates,
    allProjects,
    allSections,
    allAreas,
    settings,
    futureBoundary,
    futureDates,
    nowMs,
    reserveProjectOrder,
    projectOrderReserver,
    preserveArchiveSectionReference,
}: {
    task: Task;
    updates: Partial<Task>;
    allProjects: AppData['projects'];
    allSections: AppData['sections'];
    allAreas: AppData['areas'];
    settings?: AppData['settings'];
    futureBoundary?: string;
    futureDates?: FocusDateLookup;
    nowMs?: number;
    reserveProjectOrder?: boolean;
    projectOrderReserver?: ProjectOrderReserver;
    preserveArchiveSectionReference?: boolean;
}): { ok: true; updates: Partial<Task> } | { ok: false; error: string } => {
    const projectReactivationTarget = findTaskProjectReactivationTarget(task, updates, allProjects);
    const archivedProject = preserveArchiveSectionReference
        && !projectReactivationTarget
        && !hasOwnField(updates, 'projectId')
        && !hasOwnField(updates, 'sectionId')
        ? allProjects.find((project) => project.id === task.projectId)
        : undefined;
    const isReactivatingProjectSection = projectReactivationTarget
        ? (section: Section) => section.projectId === projectReactivationTarget.id
            && isRestorableProjectArchiveSection(section)
        : archivedProject
            ? (section: Section) => isTaskSectionProjectArchiveReference(task, section, archivedProject)
            : undefined;
    const containerPatch = buildTaskContainerMovePatch({
        task,
        updates,
        allProjects,
        allSections,
        allAreas,
        isReactivatingProjectSection,
        reserveProjectOrder,
        projectOrderReserver,
    });
    if (!containerPatch.ok) return containerPatch;
    const destination = { ...task, ...updates, ...containerPatch.updates };
    if ((hasOwnField(updates, 'recurrence') || destination.projectId !== task.projectId)
        && hasRecurrenceRule(destination.recurrence)
        && allProjects.some((project) => project.id === destination.projectId && project.repeatAfterCount)) {
        return { ok: false, error: 'This project repeats as a whole. Turn off individual task recurrence first.' };
    }
    const adjustedUpdates = normalizeTaskUpdate(task, {
        ...updates,
        ...containerPatch.updates,
    }, { settings, futureBoundary, futureDates, nowMs });

    return {
        ok: true,
        updates: {
            ...adjustedUpdates,
            ...containerPatch.updates,
        },
    };
};

export const planTaskUpdateEffects = ({
    task,
    preparedUpdates,
    allTasks,
    allProjects,
    allSections,
    now,
    deviceId,
    createId,
    recurrenceProjection,
    completionSource,
}: {
    task: Task;
    preparedUpdates: Partial<Task>;
    allTasks: Task[];
    allProjects: AppData['projects'];
    allSections: Section[];
    now: string;
    deviceId: string;
    createId?: () => string;
    recurrenceProjection?: RecurrenceProjection | null;
    completionSource?: TaskCompletionSource;
}): {
    updatedTask: Task;
    recurringFollowUpTask: Task | null;
    recurringCandidateTask: Task | null;
    recurringDuplicateTask: Task | null;
    tasks: Task[];
    projects: AppData['projects'];
    sections: Section[];
    reactivatedProjectIds: string[];
} => {
    const { updatedTask, nextRecurringTask } = applyTaskUpdates(
        task,
        { ...preparedUpdates, rev: nextRevision(task.rev), revBy: deviceId },
        now,
        createId,
        recurrenceProjection,
        completionSource,
    );
    const stampedNextRecurringTask = stampNewRecurringFollowUp(
        nextRecurringTask && allProjects.some((project) => project.id === updatedTask.projectId && project.repeatAfterCount) ? null : nextRecurringTask,
        deviceId,
        getTaskOrder(task),
        (projectId) => getNextProjectOrder(projectId, allTasks),
    );
    const recurringDuplicateTask = findExistingRecurringFollowUp(allTasks, stampedNextRecurringTask, task.id);
    const recurringFollowUpTask = recurringDuplicateTask
        ? null
        : stampedNextRecurringTask;
    const updatedAllTasksBase = replaceEntityInArray(allTasks, task.id, updatedTask);
    const updatedAllTasks = recurringFollowUpTask
        ? [...updatedAllTasksBase, recurringFollowUpTask]
        : updatedAllTasksBase;
    const projectReactivation = applyTaskProjectReactivationTransition(
        [{ task, updates: preparedUpdates }],
        updatedAllTasks,
        allProjects,
        allSections,
        now,
        deviceId,
    );
    return {
        updatedTask,
        recurringFollowUpTask,
        recurringCandidateTask: stampedNextRecurringTask,
        recurringDuplicateTask,
        ...projectReactivation,
    };
};

export type PlanAppDataTaskUpdateInput = {
    data: AppData;
    taskId: string;
    updates: Partial<Task>;
    nowIso: string;
    deviceId: string;
    completionSource?: TaskCompletionSource;
    createId?: () => string;
    now?: Date;
    includeDeleted?: boolean;
    preserveArchiveSectionReference?: boolean;
};

export type PlanAppDataTaskUpdateResult =
    | {
        ok: true;
        unchanged: boolean;
        updatedTask: Task;
        preparedUpdates: Partial<Task>;
        recurringFollowUpTask: Task | null;
        reactivatedProjectIds: string[];
        focusOutcome: Exclude<TaskFocusUpdateDecision['outcome'], 'refused-limit'>;
        focusedCount: number;
        data: AppData;
    }
    | {
        ok: false;
        code: 'not_found' | 'invalid_update' | 'focus_limit_refused';
        error: string;
        focusOutcome?: 'refused-limit';
        focusedCount?: number;
    };

export function planAppDataTaskUpdate(input: PlanAppDataTaskUpdateInput): PlanAppDataTaskUpdateResult {
    const existingTask = input.data.tasks.find(
        (task) => task.id === input.taskId && (input.includeDeleted === true || !task.deletedAt),
    );
    if (!existingTask) {
        return { ok: false, code: 'not_found', error: 'Task not found' };
    }
    if (
        hasOwnField(input.updates, 'cancelledAt')
        && input.updates.cancelledAt != null
        && normalizeCancellationTimestamp(input.updates.cancelledAt) === undefined
    ) {
        return {
            ok: false,
            code: 'invalid_update',
            error: 'Cancellation timestamp must be an ISO datetime with timezone',
        };
    }
    const focusNow = input.now ?? safeParseDate(input.nowIso) ?? new Date();
    const prepared = prepareTaskUpdatesForStore({
        task: existingTask,
        updates: input.updates,
        allProjects: input.data.projects,
        allSections: input.data.sections,
        allAreas: input.data.areas,
        settings: input.data.settings,
        nowMs: focusNow.getTime(),
        preserveArchiveSectionReference: input.preserveArchiveSectionReference,
    });
    if (!prepared.ok) {
        return { ok: false, code: 'invalid_update', error: prepared.error };
    }
    const focusedCount = countFocusedTasksAt(input.data.tasks, focusNow);
    const focusDecision = resolveTaskFocusUpdate(existingTask, { ...existingTask, ...prepared.updates }, {
        focusedCount,
        focusTaskLimit: normalizeFocusTaskLimit(input.data.settings.gtd?.focusTaskLimit),
        now: focusNow,
    });
    if (focusDecision.outcome === 'refused-limit') {
        return {
            ok: false,
            code: 'focus_limit_refused',
            error: focusDecision.message,
            focusOutcome: 'refused-limit',
            focusedCount,
        };
    }
    const effects = planTaskUpdateEffects({
        task: existingTask,
        preparedUpdates: prepared.updates,
        allTasks: input.data.tasks,
        allProjects: input.data.projects,
        allSections: input.data.sections,
        now: input.nowIso,
        deviceId: input.deviceId,
        createId: input.createId,
        completionSource: input.completionSource,
    });
    const settings = retainTaskTaxonomy(input.data.settings, existingTask, effects.updatedTask);
    const unchanged = !effects.recurringFollowUpTask
        && effects.reactivatedProjectIds.length === 0
        && taskEditValuesEqual(stripTaskRevisionMeta(existingTask), stripTaskRevisionMeta(effects.updatedTask));
    return {
        ok: true,
        unchanged,
        updatedTask: effects.updatedTask,
        preparedUpdates: prepared.updates,
        recurringFollowUpTask: effects.recurringFollowUpTask,
        reactivatedProjectIds: effects.reactivatedProjectIds,
        focusOutcome: focusDecision.outcome,
        focusedCount,
        data: {
            ...input.data,
            tasks: effects.tasks,
            projects: effects.projects,
            sections: effects.sections,
            settings,
        },
    };
}
