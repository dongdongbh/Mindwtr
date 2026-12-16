import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import type { Task } from '@mindwtr/core';
import { TaskQuickActionMenu } from './TaskQuickActionMenu';

vi.mock('../../lib/report-error', () => ({ reportError: vi.fn() }));
vi.mock('../../lib/app-log', () => ({
    logInfo: vi.fn().mockResolvedValue(undefined),
    logWarn: vi.fn().mockResolvedValue(undefined),
}));

const now = '2026-02-01T00:00:00.000Z';
const task: Task = {
    id: 'task-1',
    title: 'Task',
    status: 'next',
    contexts: [],
    tags: [],
    reviewAt: '2026-01-01',
    createdAt: now,
    updatedAt: now,
};

const labels: Record<string, string> = {
    'common.delete': 'Delete',
    'projects.duplicate': 'Duplicate',
    'task.copyMenu': 'Copy…',
    'task.moveTo': 'Move to…',
    'taskEdit.contextsLabel': 'Contexts',
    'taskEdit.dueDateLabel': 'Due Date',
    'taskEdit.priorityLabel': 'Priority',
    'taskEdit.reviewDateLabel': 'Review Date',
    'taskEdit.startDateLabel': 'Start Date',
    'taskEdit.moreOptions': 'More options',
    'waiting.moveToNext': 'Move to Next',
    'taskEdit.tagsLabel': 'Tags',
    'taskEdit.timeEstimateLabel': 'Time Estimate',
    'taskEdit.recurrenceLabel': 'Recurrence',
    'taskEdit.remindersLabel': 'Reminders',
    'taskEdit.descriptionLabel': 'Description',
    'task.addChecklistItem': 'Add checklist item…',
    'task.createProjectFromTask': 'Create project from task',
    'task.completedAtPromptTitle': 'Completion time',
};
const t = (key: string) => labels[key] ?? key;

const renderMenu = (overrides: Partial<ComponentProps<typeof TaskQuickActionMenu>> = {}) => render(
    <TaskQuickActionMenu
        task={task}
        x={16}
        y={16}
        t={t}
        openedByKeyboard
        nativeDateInputLocale="en-US"
        contextOptions={[]}
        areas={[]}
        projects={[]}
        readOnly={false}
        prioritiesEnabled
        onRename={vi.fn()}
        focusAction={{ isFocused: false, canToggle: true, label: 'Add to Focus', title: 'Add to Focus', onToggle: vi.fn() }}
        checklistMove={{ tasks: [{ ...task, id: 'target-1', title: 'Checklist host' }], onSelect: vi.fn() }}
        extraActions={[{ id: 'cancel-task', label: 'Cancel task', onSelect: vi.fn() }]}
        onClose={vi.fn()}
        onDuplicate={vi.fn()}
        onDelete={vi.fn()}
        onStatusChange={vi.fn()}
        onCreateArea={vi.fn(async () => null)}
        onCreateProject={vi.fn(async () => null)}
        onUpdateTask={vi.fn(async () => ({ success: true }))}
        {...overrides}
    />,
);

const editorActions = () => ({
    timeEstimatesEnabled: true,
    onEditField: vi.fn(),
    onPromoteToProject: vi.fn(),
    onSetCompletedAt: vi.fn(),
});

const hotkeys = () => Object.fromEntries(
    within(screen.getByRole('menu', { name: 'More options' }))
        .getAllByRole('menuitem')
        .map((item) => [item.getAttribute('aria-label'), item.getAttribute('data-hotkey')]),
);

describe('task menu letters (#1660, #1683)', () => {
    it('keeps the English letters of the existing items', () => {
        renderMenu();

        expect(hotkeys()).toMatchObject({
            'Add to Focus': 'f',
            'Rename task': 'r',
            'Start Date…': 's',
            'Due Date…': 'd',
            'Review Date…': 'v',
            'Mark reviewed': 'k',
            'Review in 1 week': 'w',
            'Move to…': 'm',
            'Contexts…': 'x',
            'Priority…': 'p',
            'Add to checklist…': 'a',
            'Copy…': 'c',
            'Duplicate': 'u',
            'Delete': 'e',
        });
    });

    it('keeps the letters of the fullest menu: a recurring task with every extra action', () => {
        renderMenu({
            task: { ...task, recurrence: { rule: 'daily' } },
            extraActions: [
                { id: 'skip-recurring-occurrence', label: 'Skip this occurrence', onSelect: vi.fn() },
                { id: 'cancel-task', label: 'Cancel recurring series', onSelect: vi.fn() },
                { id: 'move-to-someday-section', label: 'Move to section…', onSelect: vi.fn() },
            ],
            ...editorActions(),
        });

        const keys = hotkeys();
        expect(keys).toMatchObject({
            'Add to Focus': 'f',
            'Rename task': 'r',
            'Start Date…': 's',
            'Due Date…': 'd',
            'Review Date…': 'v',
            'Mark reviewed': 'k',
            'Review in 1 week': 'w',
            'Move to…': 'm',
            'Contexts…': 'x',
            'Priority…': 'p',
            'Add to checklist…': 'a',
            'Copy…': 'c',
            'Duplicate': 'u',
            'Skip this occurrence': 't',
            'Cancel recurring series': 'n',
            'Move to section…': 'o',
            'Delete': 'e',
        });
        const letters = Object.values(keys);
        expect(new Set(letters).size).toBe(letters.length);
    });

    it('gives the new task menu items their own letters', () => {
        renderMenu({ task: { ...task, dueDate: '2026-03-01' }, ...editorActions() });

        expect(hotkeys()).toMatchObject({
            'Tags…': 'g',
            'Time Estimate…': 'i',
            'Recurrence…': 'y',
            'Reminders…': 'b',
            'Description…': 'h',
            'Add checklist item…': 'q',
            'Create project from task': 'j',
            'Completion time…': 'l',
            'Cancel task': 't',
        });
    });

    it.each([
        ['a plain task', {}],
        ['a recurring task with every extra action', {
            task: { ...task, dueDate: '2026-03-01', recurrence: { rule: 'daily' as const } },
            extraActions: [
                { id: 'skip-recurring-occurrence', label: 'Skip this occurrence', onSelect: vi.fn() },
                { id: 'cancel-task', label: 'Cancel recurring series', onSelect: vi.fn() },
                { id: 'move-to-someday-section', label: 'Move to section…', onSelect: vi.fn() },
            ],
        }],
        ['a menu with priorities off', { prioritiesEnabled: false, checklistMove: undefined }],
    ])('keeps each new item on the same letter in %s', (_name, overrides) => {
        renderMenu({ task: { ...task, dueDate: '2026-03-01' }, ...editorActions(), ...overrides });

        expect(hotkeys()).toMatchObject({
            'Tags…': 'g',
            'Time Estimate…': 'i',
            'Recurrence…': 'y',
            'Reminders…': 'b',
            'Description…': 'h',
            'Add checklist item…': 'q',
            'Create project from task': 'j',
            'Completion time…': 'l',
        });
        const letters = Object.values(hotkeys());
        expect(new Set(letters).size).toBe(letters.length);
    });

    it('shows a letter after the label when the label has no free letter', async () => {
        renderMenu({ task: { ...task, dueDate: '2026-03-01' }, ...editorActions() });

        const reminders = screen.getByRole('menuitem', { name: 'Reminders…' });
        expect(reminders.querySelector('kbd')).toHaveTextContent('B');
    });

    it('opens the editor field for each new item', () => {
        const actions = editorActions();
        renderMenu({ task: { ...task, dueDate: '2026-03-01' }, ...actions });

        for (const [name, field] of [
            ['Tags…', 'tags'],
            ['Time Estimate…', 'timeEstimate'],
            ['Recurrence…', 'recurrence'],
            ['Reminders…', 'reminders'],
            ['Description…', 'description'],
            ['Add checklist item…', 'checklist'],
        ] as const) {
            fireEvent.click(screen.getByRole('menuitem', { name }));
            expect(actions.onEditField).toHaveBeenLastCalledWith(field);
        }
        fireEvent.click(screen.getByRole('menuitem', { name: 'Create project from task' }));
        expect(actions.onPromoteToProject).toHaveBeenCalledTimes(1);
        fireEvent.click(screen.getByRole('menuitem', { name: 'Completion time…' }));
        expect(actions.onSetCompletedAt).toHaveBeenCalledTimes(1);
    });

    it('hides Time Estimate when time estimates are off and Reminders when the task has no date', () => {
        renderMenu({ ...editorActions(), timeEstimatesEnabled: false });

        expect(screen.queryByRole('menuitem', { name: 'Time Estimate…' })).toBeNull();
        expect(screen.queryByRole('menuitem', { name: 'Reminders…' })).toBeNull();
        expect(screen.getByRole('menuitem', { name: 'Tags…' })).toBeInTheDocument();
    });

    it('shows Reminders for a timed start but not for a start date alone', () => {
        const view = renderMenu({ task: { ...task, startTime: '2026-03-01' }, ...editorActions() });
        expect(screen.queryByRole('menuitem', { name: 'Reminders…' })).toBeNull();
        view.unmount();

        renderMenu({ task: { ...task, startTime: '2026-03-01T09:00' }, ...editorActions() });
        expect(screen.getByRole('menuitem', { name: 'Reminders…' })).toBeInTheDocument();
    });

    it('hides the schedule items for reference tasks, as the editor does', () => {
        renderMenu({ task: { ...task, status: 'reference', dueDate: '2026-03-01' }, ...editorActions() });

        expect(screen.queryByRole('menuitem', { name: 'Time Estimate…' })).toBeNull();
        expect(screen.queryByRole('menuitem', { name: 'Recurrence…' })).toBeNull();
        expect(screen.queryByRole('menuitem', { name: 'Reminders…' })).toBeNull();
        expect(screen.getByRole('menuitem', { name: 'Tags…' })).toBeInTheDocument();
        expect(screen.getByRole('menuitem', { name: 'Description…' })).toBeInTheDocument();
        expect(screen.getByRole('menuitem', { name: 'Add checklist item…' })).toHaveAttribute('data-hotkey', 'q');
    });

    it('keeps only Completion time on a read-only done task', () => {
        renderMenu({ task: { ...task, status: 'done', completedAt: now }, readOnly: true, ...editorActions() });

        for (const name of ['Tags…', 'Time Estimate…', 'Recurrence…', 'Description…', 'Add checklist item…', 'Create project from task']) {
            expect(screen.queryByRole('menuitem', { name })).toBeNull();
        }
        expect(screen.getByRole('menuitem', { name: 'Completion time…' })).toBeInTheDocument();
    });

    it('leaves the new items out when the host has no editor, as in Calendar', () => {
        renderMenu();

        for (const name of ['Tags…', 'Description…', 'Add checklist item…', 'Create project from task', 'Completion time…']) {
            expect(screen.queryByRole('menuitem', { name })).toBeNull();
        }
    });
});
