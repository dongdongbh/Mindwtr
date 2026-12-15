import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { getTranslator, type Task } from '@mindwtr/core';

import { TaskEditorConflictNotice } from './TaskEditorConflictNotice';

const base: Task = {
    id: 'task-1',
    title: 'Plan trip',
    status: 'next',
    tags: [],
    contexts: [],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
};

const renderConflict = (field: keyof Task, theirs: unknown) => {
    const view = render(
        <TaskEditorConflictNotice
            conflicts={[{ field, theirs }]}
            onResolve={() => {}}
            base={base}
            projects={[]}
            sections={[]}
            areas={[]}
            t={getTranslator('en')}
        />,
    );
    const label = view.container.querySelector('li .font-semibold')?.textContent;
    const now = view.container.querySelector('li .text-muted-foreground')?.textContent;
    view.unmount();
    return { label, now };
};

describe('TaskEditorConflictNotice', () => {
    it.each([
        ['isFocusedToday', true, "Today's Focus", "Now: Today's Focus"],
        ['timeSpentMinutes', 30, 'Time Spent', 'Now: 30 min'],
        ['reminderPolicy', 'skip', 'Reminders', 'Now: Mindwtr reminders off'],
        ['repeatReminderMinutes', 15, 'Repeat reminder', 'Now: 15 min'],
        ['viewSectionIds', { someday: 'section-1' }, 'Someday section', undefined],
        ['completedAt', '2026-12-02T00:00:00.000Z', 'Completion time', undefined],
        ['textDirection', 'rtl', 'Text direction', 'Now: rtl'],
    ] as const)('names the %s field and its new value', (field, theirs, label, now) => {
        const shown = renderConflict(field, theirs);
        expect(shown.label).toBe(label);
        if (now) expect(shown.now).toBe(now);
    });
});
