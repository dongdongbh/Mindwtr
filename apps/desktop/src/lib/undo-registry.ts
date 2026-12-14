import { getTranslator, resolveI18nText, taskRevisionOf, translateWithFallback, useTaskStore, type TranslateFn } from '@mindwtr/core';

import { getCurrentUiLanguage } from '../contexts/language-context';
import { useUiStore } from '../store/ui-store';
import { logInfo } from './app-log';
import { reportError } from './report-error';

export type RedoPlan = {
    taskIds: readonly string[];
    redo: () => unknown;
    undoAfterRedo?: () => unknown;
    message?: string;
};

type ArmedRedo = {
    undo: () => unknown;
    plan: RedoPlan;
    revisions: string;
    dataChangeAt: number;
};

let lastUndoableAction: (() => void) | null = null;
let armedRedo: ArmedRedo | null = null;
let actionGeneration = 0;

const isFailedOutcome = (outcome: unknown): boolean => outcome === false || (
    typeof outcome === 'object'
    && outcome !== null
    && (outcome as { success?: unknown }).success === false
);

const outcomeError = (outcome: unknown): string => (
    typeof outcome === 'object' && outcome !== null && typeof (outcome as { error?: unknown }).error === 'string'
        ? (outcome as { error: string }).error
        : 'The change could not be saved'
);

const taskRevisions = (taskIds: readonly string[]): string => {
    const tasksById = useTaskStore.getState()._tasksById;
    return taskIds.map((id) => {
        const task = tasksById.get(id);
        return task ? taskRevisionOf(task) : '-';
    }).join('|');
};

export function registerUndoableAction(action: () => unknown, redo?: RedoPlan): () => void {
    actionGeneration += 1;
    armedRedo = null;
    const run = () => {
        if (lastUndoableAction === run) lastUndoableAction = null;
        armedRedo = null;
        actionGeneration += 1;
        const generation = actionGeneration;
        const outcome = action();
        if (!redo) return;
        void Promise.resolve(outcome).then((result) => {
            if (isFailedOutcome(result) || generation !== actionGeneration) return;
            armedRedo = {
                undo: action,
                plan: redo,
                revisions: taskRevisions(redo.taskIds),
                dataChangeAt: useTaskStore.getState().lastDataChangeAt,
            };
        }, () => undefined);
    };
    lastUndoableAction = run;
    return run;
}

export function isLatestUndoableAction(action: () => void): boolean {
    return lastUndoableAction === action;
}

export function settleUndo(undo: Promise<unknown>, failureLabel: string): Promise<unknown> {
    return undo.then((outcome) => outcome ?? true, (error) => {
        reportError(failureLabel, error);
        return false;
    });
}

export function takeUndoableAction(): (() => void) | null {
    const action = lastUndoableAction;
    lastUndoableAction = null;
    return action;
}

export function takeRedoableAction(): (() => void) | null {
    const armed = armedRedo;
    armedRedo = null;
    if (!armed || armed.dataChangeAt !== useTaskStore.getState().lastDataChangeAt) return null;
    return () => { void runRedo(armed); };
}

export function clearUndoableAction(): void {
    lastUndoableAction = null;
    armedRedo = null;
}


const resolveUndoText = (key: string, fallback: string): string => resolveI18nText(
    getTranslator(useTaskStore.getState().settings?.language || getCurrentUiLanguage()),
    key,
    { fallback },
);

const logRedo = (outcome: 'applied' | 'refused', count: number) => {
    void logInfo('Redo ran', {
        scope: 'undo',
        force: true,
        extra: { releaseCheck: 'v1.4.1/redo', outcome, count },
    });
};

async function runRedo({ undo, plan, revisions }: ArmedRedo): Promise<void> {
    if (taskRevisions(plan.taskIds) !== revisions) {
        logRedo('refused', plan.taskIds.length);
        useUiStore.getState().showToast(
            resolveUndoText('common.redoConflict', 'The task changed since the undo. Redo was skipped.'),
            'error',
        );
        return;
    }
    actionGeneration += 1;
    const generation = actionGeneration;
    try {
        const outcome = await plan.redo();
        if (isFailedOutcome(outcome)) throw new Error(outcomeError(outcome));
    } catch (error) {
        reportError('Failed to redo', error);
        return;
    }
    logRedo('applied', plan.taskIds.length);
    if (generation !== actionGeneration) return;
    const nextUndo = plan.undoAfterRedo ?? undo;
    if (plan.message) {
        showUndoToast(plan.message, nextUndo, undefined, plan);
        return;
    }
    registerUndoableAction(nextUndo, plan);
}


export function showUndoToast(message: string, undo: () => unknown, t?: TranslateFn, redo?: Omit<RedoPlan, 'message'>): void {
    const action = registerUndoableAction(undo, redo && { ...redo, message });
    if (useTaskStore.getState().settings?.undoNotificationsEnabled === false) return;
    const label = t ? translateWithFallback(t, 'common.undo', 'Undo') : resolveUndoText('common.undo', 'Undo');
    useUiStore.getState().showToast(message, 'info', 5000, {
        label,
        onClick: action,
    });
}
