import type { TaskPriority } from './types';

export type FocusMatrixQuadrant = 'importantUrgent' | 'importantNotUrgent' | 'urgentNotImportant' | 'neither';

export const FOCUS_MATRIX_QUADRANTS: readonly FocusMatrixQuadrant[] = ['importantUrgent', 'importantNotUrgent', 'urgentNotImportant', 'neither'];

export const FOCUS_MATRIX_QUADRANT_BY_PRIORITY: Readonly<Record<TaskPriority, FocusMatrixQuadrant>> = {
    urgent: 'importantUrgent',
    high: 'importantNotUrgent',
    medium: 'urgentNotImportant',
    low: 'neither',
};

export const FOCUS_MATRIX_PRIORITY_BY_QUADRANT: Readonly<Record<FocusMatrixQuadrant, TaskPriority>> = {
    importantUrgent: 'urgent',
    importantNotUrgent: 'high',
    urgentNotImportant: 'medium',
    neither: 'low',
};

export const FOCUS_MATRIX_LABEL_FALLBACK: Readonly<Record<FocusMatrixQuadrant, string>> = {
    importantUrgent: 'Important and urgent',
    importantNotUrgent: 'Important, not urgent',
    urgentNotImportant: 'Urgent, not important',
    neither: 'Neither',
};

export const FOCUS_MATRIX_HINT_FALLBACK: Readonly<Record<FocusMatrixQuadrant, string>> = {
    importantUrgent: 'Do these first.',
    importantNotUrgent: 'Plan a time for these.',
    urgentNotImportant: 'Keep these short, or hand them off.',
    neither: 'Drop these, or leave them for later.',
};

export const focusMatrixLabelKey = (quadrant: FocusMatrixQuadrant): string => `focus.matrix.${quadrant}`;
export const focusMatrixHintKey = (quadrant: FocusMatrixQuadrant): string => `focus.matrix.${quadrant}Hint`;

const MATRIX_KEY_BY_PRIORITY_KEY: ReadonlyMap<string, string> = new Map(
    (Object.keys(FOCUS_MATRIX_QUADRANT_BY_PRIORITY) as TaskPriority[])
        .map((priority) => [`priority.${priority}`, focusMatrixLabelKey(FOCUS_MATRIX_QUADRANT_BY_PRIORITY[priority])]),
);

export function resolvePriorityLabelKey(key: string, matrix: boolean): string {
    return matrix ? MATRIX_KEY_BY_PRIORITY_KEY.get(key) ?? key : key;
}

export type PriorityChoice = { value: TaskPriority; label: string; hint: string | null };

export function getPriorityChoices(values: readonly TaskPriority[], t: (key: string) => string, matrix: boolean): PriorityChoice[] {
    return values.map((value) => {
        const quadrant = FOCUS_MATRIX_QUADRANT_BY_PRIORITY[value];
        return {
            value,
            label: t(resolvePriorityLabelKey(`priority.${value}`, matrix)),
            hint: matrix ? t(focusMatrixHintKey(quadrant)) : null,
        };
    });
}
