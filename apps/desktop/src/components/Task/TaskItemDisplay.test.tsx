import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import type { Area, Project, Task, TaskGroupShows } from '@mindwtr/core';
import { configureDateFormatting, formatTimeEstimateLabel, getDateFormattingConfig, getTaskAgeLabel, hasTimeComponent, safeFormatDate, useTaskStore } from '@mindwtr/core';

import { LanguageProvider } from '../../contexts/language-context';
import { TaskItemDisplay } from './TaskItemDisplay';
import { TaskGroupShowsContext } from './task-group-shows-context';

const initialTaskState = useTaskStore.getState();

const baseTask: Task = {
    id: 'task-1',
    title: 'Localized age',
    status: 'inbox',
    tags: [],
    contexts: [],
    createdAt: new Date(Date.now() - (15 * 24 * 60 * 60 * 1000)).toISOString(),
    updatedAt: new Date('2026-01-01T00:00:00.000Z').toISOString(),
};

const baseProject: Project = {
    id: 'project-1',
    title: 'Project Alpha',
    color: '#3b82f6',
    order: 0,
    status: 'active',
    tagIds: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
};

const baseArea: Area = {
    id: 'area-1',
    name: 'Client work',
    color: '#14b8a6',
    order: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
};

describe('TaskItemDisplay', () => {
    beforeEach(() => {
        act(() => {
            useTaskStore.setState(initialTaskState, true);
        });
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    const clockRow = (task: Task, showTaskAge = false) => <LanguageProvider><TaskItemDisplay
        task={task} language="en" selectionMode={false} isViewOpen={showTaskAge}
        actions={{ onToggleView: vi.fn(), onEdit: vi.fn(), onDelete: vi.fn(),
            onDuplicate: vi.fn(), onStatusChange: vi.fn(), openAttachment: vi.fn() }}
        visibleAttachments={[]} recurrenceRule="" recurrenceStrategy="strict"
        prioritiesEnabled={false} timeEstimatesEnabled={false} isStagnant={false}
        showQuickDone={false} readOnly={false} showTaskAge={showTaskAge} t={(key) => key}
    /></LanguageProvider>;

    it('shows how long a waiting task has waited on a collapsed row, without the Show task age setting', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-13T12:00:00.000Z'));
        const waitingSince = '2026-12-01T12:00:00.000Z';
        const waiting: Task = { ...baseTask, status: 'waiting', assignedTo: 'Ana', createdAt: '2026-10-01T12:00:00.000Z', waitingSince };
        const view = render(clockRow(waiting));
        const badge = view.getByText(`Waiting since ${safeFormatDate(waitingSince, 'P')} · 12 days`);
        expect(badge.closest('.metadata-badge')).toHaveAttribute('title', `Waiting since ${safeFormatDate(waitingSince, 'Pp')}`);

        view.rerender(clockRow(waiting, true));
        expect(view.queryByText(getTaskAgeLabel(waiting.createdAt, 'en')!)).not.toBeInTheDocument();

        view.rerender(clockRow({ ...waiting, waitingSince: undefined }));
        expect(view.getByText(`Waiting since ${safeFormatDate(waiting.createdAt, 'P')} · 73 days`)).toBeInTheDocument();

        view.rerender(clockRow({ ...waiting, status: 'next' }));
        expect(view.queryByText(/Waiting since/)).not.toBeInTheDocument();
    });

    it.each(['light', 'eink'])('renders project and area dots safely on %s', (theme) => {
        const props: ComponentProps<typeof TaskItemDisplay> = {
            task: baseTask, language: 'en', selectionMode: false, isViewOpen: true,
            theme, project: baseProject, projectColor: baseProject.color,
            actions: { onToggleView: vi.fn(), onEdit: vi.fn(), onDelete: vi.fn(),
                onDuplicate: vi.fn(), onStatusChange: vi.fn(), openAttachment: vi.fn() },
            visibleAttachments: [], recurrenceRule: '', recurrenceStrategy: 'strict',
            prioritiesEnabled: false, timeEstimatesEnabled: false, isStagnant: false,
            showQuickDone: false, readOnly: false, t: (key) => key,
        };
        const view = render(<LanguageProvider><TaskItemDisplay {...props} /></LanguageProvider>);
        expect(view.container.querySelector('.metadata-badge__dot')).toHaveStyle({
            backgroundColor: theme === 'eink' ? '#000000' : baseProject.color,
        });
        view.rerender(<LanguageProvider><TaskItemDisplay {...props} actions={{ ...props.actions, onOpenProject: vi.fn() }} /></LanguageProvider>);
        expect(view.container.querySelector('.metadata-badge__dot')).toHaveStyle({
            backgroundColor: theme === 'eink' ? '#000000' : baseProject.color,
        });
        view.rerender(<LanguageProvider><TaskItemDisplay {...props} project={undefined} area={baseArea} /></LanguageProvider>);
        expect(view.container.querySelector('.metadata-badge__dot')).toHaveStyle({
            backgroundColor: theme === 'eink' ? '#000000' : baseArea.color,
        });
    });

    it.each([false, true])('hides only the chip its group already shows, and shows every chip outside a group (open: %s) (#1703)', (isViewOpen) => {
        const task: Task = { ...baseTask, status: 'next', projectId: baseProject.id,
            contexts: ['@home', '@phone', '@desk'], tags: ['#fun', '#quick'] };
        const props: ComponentProps<typeof TaskItemDisplay> = {
            task, language: 'en', selectionMode: false, isViewOpen, project: baseProject, projectColor: baseProject.color,
            actions: { onToggleView: vi.fn(), onEdit: vi.fn(), onDelete: vi.fn(),
                onDuplicate: vi.fn(), onStatusChange: vi.fn(), openAttachment: vi.fn() },
            visibleAttachments: [], recurrenceRule: '', recurrenceStrategy: 'strict',
            prioritiesEnabled: false, timeEstimatesEnabled: false, isStagnant: false,
            showQuickDone: false, readOnly: false, t: (key) => key,
        };
        const row = (shows?: TaskGroupShows, extra: Partial<ComponentProps<typeof TaskItemDisplay>> = {}) => (
            <LanguageProvider><TaskGroupShowsContext.Provider value={shows}><TaskItemDisplay {...props} {...extra} /></TaskGroupShowsContext.Provider></LanguageProvider>
        );
        const labels = (variant: string) => Array.from(view.container.querySelectorAll(`.metadata-badge--${variant}`), (badge) => badge.textContent?.trim());
        const view = render(row());
        const plainProjects = labels('project');
        const plainContexts = labels('context');
        const plainTags = labels('tag');
        expect(plainProjects).toContain('Project Alpha');
        expect(plainContexts).toEqual(['@home', '@phone', '@desk']);
        expect(plainTags.join(' ')).toContain('fun');

        view.rerender(row({ kind: 'project', value: baseProject.id }));
        expect(labels('project')).toEqual([]);
        expect(labels('context')).toEqual(plainContexts);
        view.rerender(row({ kind: 'project', value: 'other' }));
        expect(labels('project')).toEqual(plainProjects);

        const section = { id: 'section-1', projectId: baseProject.id, title: 'Phase 1', order: 0, createdAt: '', updatedAt: '' };
        view.rerender(row(undefined, { section }));
        expect(labels('project')).toContain('Project Alpha · Phase 1');
        view.rerender(row({ kind: 'project', value: baseProject.id }, { section }));
        expect(labels('project')).toEqual(plainProjects.map(() => 'Phase 1'));
        view.rerender(row({ kind: 'context', value: '@phone' }, { section }));
        expect(labels('project')).toEqual(plainProjects.map(() => 'Project Alpha · Phase 1'));

        view.rerender(row({ kind: 'context', value: '@phone' }));
        expect(labels('context')).toEqual(['@home', '@desk']);
        expect(labels('project')).toEqual(plainProjects);

        view.rerender(row({ kind: 'tag', value: '#fun' }));
        expect(labels('tag').join(' ')).not.toContain('fun');
        expect(labels('tag').join(' ')).toContain('quick');

        view.rerender(row({ kind: 'area', value: baseArea.id }, { project: undefined, task: { ...task, projectId: undefined, areaId: baseArea.id }, area: baseArea }));
        expect(labels('project')).toEqual([]);
        view.rerender(row(undefined, { project: undefined, task: { ...task, projectId: undefined, areaId: baseArea.id }, area: baseArea }));
        expect(labels('project')).toEqual([baseArea.name]);
    });

    it.each([
        { recurrence: undefined, timeFormat: '12h' as const },
        { recurrence: undefined, timeFormat: '24h' as const },
        { recurrence: 'daily' as const, timeFormat: '12h' as const },
        { recurrence: 'daily' as const, timeFormat: '24h' as const },
    ])('refreshes a memoized due row without prop changes ($timeFormat, $recurrence)', ({ recurrence, timeFormat }) => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 9, 9, 12, 59, 30));
        const formatting = getDateFormattingConfig();
        configureDateFormatting({ ...formatting, timeFormat });
        const dueDate = new Date(2026, 9, 9, 13, 0, 0).toISOString();
        const view = render(clockRow({ ...baseTask, status: 'next', recurrence, dueDate }));
        try {
            const label = safeFormatDate(dueDate, 'Pp');
            expect(view.getByText(label).closest('.metadata-badge')).toHaveClass('text-warning');
            act(() => { vi.advanceTimersByTime(30_001); });
            expect(view.getByText(label).closest('.metadata-badge')).toHaveClass('text-destructive');
        } finally {
            view.unmount();
            configureDateFormatting(formatting);
        }
    });

    it('refreshes the memoized row on same-minute visibility resume', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 9, 9, 13, 0, 10));
        let hidden = false;
        const hiddenSpy = vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
        const dueDate = new Date(2026, 9, 9, 13, 0, 20).toISOString();
        const view = render(clockRow({ ...baseTask, status: 'next', dueDate }));
        try {
            const label = safeFormatDate(dueDate, 'Pp');
            act(() => { hidden = true; document.dispatchEvent(new Event('visibilitychange')); vi.advanceTimersByTime(20_000); });
            expect(view.getByText(label).closest('.metadata-badge')).toHaveClass('text-warning');
            act(() => { hidden = false; document.dispatchEvent(new Event('visibilitychange')); });
            expect(view.getByText(label).closest('.metadata-badge')).toHaveClass('text-destructive');
        } finally {
            view.unmount();
            hiddenSpy.mockRestore();
        }
    });

    it('preserves date-only deadlines and finished/reference status while the display clock ticks', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 9, 9, 12, 59, 30));
        const dateOnly = render(clockRow({ ...baseTask, status: 'next', dueDate: '2026-10-09' }));
        const done = render(clockRow({ ...baseTask, status: 'done', dueDate: '2026-10-08', completedAt: '2026-10-09T10:00:00.000Z' }));
        const reference = render(clockRow({ ...baseTask, status: 'reference', dueDate: '2026-10-08' }));
        try {
            act(() => { vi.advanceTimersByTime(30_001); });
            expect(dateOnly.getByText(safeFormatDate('2026-10-09', 'P')).closest('.metadata-badge')).toHaveClass('text-warning');
            expect(done.container.querySelector('.text-destructive')).toBeNull();
            expect(reference.container.querySelector('.text-destructive')).toBeNull();
            vi.setSystemTime(new Date(2026, 9, 10, 0, 0, 0, 1));
            act(() => { document.dispatchEvent(new Event('visibilitychange')); });
            expect(dateOnly.getByText(safeFormatDate('2026-10-09', 'P')).closest('.metadata-badge')).toHaveClass('text-destructive');
        } finally {
            dateOnly.unmount();
            done.unmount();
            reference.unmount();
        }
    });

    it('refreshes enabled task age without a due date or prop change', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 9, 9, 12, 59, 30));
        const createdAt = new Date(2026, 9, 7, 13, 0, 0).toISOString();
        const before = getTaskAgeLabel(createdAt)!;
        const view = render(clockRow({ ...baseTask, createdAt }, true));
        try {
            expect(view.getByText(before)).toBeInTheDocument();
            act(() => { vi.advanceTimersByTime(30_001); });
            const after = getTaskAgeLabel(createdAt)!;
            expect(after).not.toBe(before);
            expect(view.getByText(after)).toBeInTheDocument();
            expect(view.queryByText(before)).not.toBeInTheDocument();
        } finally {
            view.unmount();
        }
    });

    it('shows task age with its exact creation time on collapsed rows that show details', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 9, 20, 12, 0, 0));
        const createdAt = new Date(2026, 9, 7, 13, 0, 0).toISOString();
        const view = render(<LanguageProvider><TaskItemDisplay
            task={{ ...baseTask, createdAt }} language="en" selectionMode={false} isViewOpen={false}
            compactMetaEnabled
            actions={{ onToggleView: vi.fn(), onEdit: vi.fn(), onDelete: vi.fn(),
                onDuplicate: vi.fn(), onStatusChange: vi.fn(), openAttachment: vi.fn() }}
            visibleAttachments={[]} recurrenceRule="" recurrenceStrategy="strict"
            prioritiesEnabled={false} timeEstimatesEnabled={false} isStagnant={false}
            showQuickDone={false} readOnly={false} showTaskAge t={(key) => key}
        /></LanguageProvider>);
        try {
            const badge = view.getByText(getTaskAgeLabel(createdAt)!);
            expect(badge.closest('[title]')?.getAttribute('title')).toContain(safeFormatDate(createdAt, 'Pp'));
        } finally {
            view.unmount();
        }
    });

    it('renders task age in Chinese when language is zh', () => {
        const { getByText } = render(
            <LanguageProvider>
                <TaskItemDisplay
                    task={baseTask}
                    language="zh"
                    selectionMode={false}
                    isViewOpen
                    actions={{
                        onToggleView: vi.fn(),
                        onEdit: vi.fn(),
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange: vi.fn(),
                        openAttachment: vi.fn(),
                    }}
                    visibleAttachments={[]}
                    recurrenceRule=""
                    recurrenceStrategy="strict"
                    prioritiesEnabled={false}
                    timeEstimatesEnabled={false}
                    isStagnant={false}
                    showQuickDone={false}
                    showTaskAge
                    readOnly={false}
                    t={(key: string) => key}
                />
            </LanguageProvider>
        );

        expect(getByText('2周前')).toBeInTheDocument();
    });

    it('isolates the row stacking context so hover actions cannot paint over open toolbar menus (#1040)', () => {
        const { container } = render(
            <LanguageProvider>
                <TaskItemDisplay
                    task={baseTask}
                    language="en"
                    selectionMode={false}
                    isViewOpen={false}
                    actions={{
                        onToggleView: vi.fn(),
                        onEdit: vi.fn(),
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange: vi.fn(),
                        openAttachment: vi.fn(),
                    }}
                    visibleAttachments={[]}
                    recurrenceRule=""
                    recurrenceStrategy="strict"
                    prioritiesEnabled={false}
                    timeEstimatesEnabled={false}
                    isStagnant={false}
                    showQuickDone={false}
                    readOnly={false}
                    t={(key: string) => key}
                />
            </LanguageProvider>
        );

        const root = container.querySelector('.task-item-display');
        expect(root).not.toBeNull();
        expect(root!.classList.contains('isolate')).toBe(true);
    });

    it('opens a URL in a checklist item instead of toggling it, while row clicks still toggle (#1048)', () => {
        const onToggleChecklistItem = vi.fn();
        const openSpy = vi.spyOn(window, 'open').mockReturnValue({} as Window);
        const { getByRole, getByText } = render(
            <LanguageProvider>
                <TaskItemDisplay
                    task={{
                        ...baseTask,
                        checklist: [
                            { id: 'c1', title: 'Read https://example.com/docs before standup', isCompleted: false },
                        ],
                    }}
                    language="en"
                    selectionMode={false}
                    isViewOpen
                    actions={{
                        onToggleView: vi.fn(),
                        onEdit: vi.fn(),
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange: vi.fn(),
                        openAttachment: vi.fn(),
                        onToggleChecklistItem,
                    }}
                    visibleAttachments={[]}
                    recurrenceRule=""
                    recurrenceStrategy="strict"
                    prioritiesEnabled={false}
                    timeEstimatesEnabled={false}
                    isStagnant={false}
                    showQuickDone={false}
                    readOnly={false}
                    t={(key: string) => key}
                />
            </LanguageProvider>
        );

        const link = getByRole('link', { name: 'https://example.com/docs' });
        fireEvent.click(link);
        expect(openSpy).toHaveBeenCalledWith('https://example.com/docs', '_blank', 'noopener,noreferrer');
        expect(onToggleChecklistItem).not.toHaveBeenCalled();

        fireEvent.click(getByText(/before standup/));
        expect(onToggleChecklistItem).toHaveBeenCalledWith(0);

        openSpy.mockRestore();
    });

    type TaskItemDisplayActions = ComponentProps<typeof TaskItemDisplay>['actions'];

    const renderWithRename = (props: {
        onRenameTitle: NonNullable<TaskItemDisplayActions['onRenameTitle']>;
        onEdit?: TaskItemDisplayActions['onEdit'];
        renameRequestToken?: number;
    }) => (
        <LanguageProvider>
            <TaskItemDisplay
                task={baseTask}
                language="en"
                selectionMode={false}
                isViewOpen={false}
                actions={{
                    onToggleView: vi.fn(),
                    onEdit: props.onEdit ?? vi.fn(),
                    onRenameTitle: props.onRenameTitle,
                    onDelete: vi.fn(),
                    onDuplicate: vi.fn(),
                    onStatusChange: vi.fn(),
                    openAttachment: vi.fn(),
                }}
                visibleAttachments={[]}
                recurrenceRule=""
                recurrenceStrategy="strict"
                prioritiesEnabled={false}
                timeEstimatesEnabled={false}
                isStagnant={false}
                showQuickDone={false}
                readOnly={false}
                renameRequestToken={props.renameRequestToken ?? 0}
                t={(key: string) => key}
            />
        </LanguageProvider>
    );

    it('opens the full editor on double-click even when inline rename is available', () => {
        const onRenameTitle = vi.fn();
        const onEdit = vi.fn();
        const { getByText, queryByLabelText } = render(renderWithRename({ onRenameTitle, onEdit }));

        fireEvent.doubleClick(getByText('Localized age'));

        expect(onEdit).toHaveBeenCalled();
        expect(queryByLabelText('Rename task')).not.toBeInTheDocument();
        expect(onRenameTitle).not.toHaveBeenCalled();
    });

    it('renames the title in place on rename request and saves with Enter', () => {
        const onRenameTitle = vi.fn();
        const onEdit = vi.fn();
        const { rerender, getByLabelText, queryByLabelText } = render(
            renderWithRename({ onRenameTitle, onEdit, renameRequestToken: 0 })
        );

        rerender(renderWithRename({ onRenameTitle, onEdit, renameRequestToken: 1 }));

        const input = getByLabelText('Rename task') as HTMLInputElement;
        expect(input.value).toBe('Localized age');
        expect(onEdit).not.toHaveBeenCalled();

        fireEvent.change(input, { target: { value: 'Renamed task' } });
        fireEvent.keyDown(input, { key: 'Enter' });

        expect(onRenameTitle).toHaveBeenCalledWith('Renamed task');
        expect(queryByLabelText('Rename task')).not.toBeInTheDocument();
    });

    it('cancels the inline rename with Escape without saving', () => {
        const onRenameTitle = vi.fn();
        const { rerender, getByLabelText, queryByLabelText } = render(
            renderWithRename({ onRenameTitle, renameRequestToken: 0 })
        );

        rerender(renderWithRename({ onRenameTitle, renameRequestToken: 1 }));
        const input = getByLabelText('Rename task') as HTMLInputElement;
        fireEvent.change(input, { target: { value: 'Discarded' } });
        fireEvent.keyDown(input, { key: 'Escape' });

        expect(onRenameTitle).not.toHaveBeenCalled();
        expect(queryByLabelText('Rename task')).not.toBeInTheDocument();
    });

    it('opens the full editor on double-click when inline rename is unavailable', () => {
        const onEdit = vi.fn();
        const { getByText } = render(
            <LanguageProvider>
                <TaskItemDisplay
                    task={baseTask}
                    language="en"
                    selectionMode={false}
                    isViewOpen={false}
                    actions={{
                        onToggleView: vi.fn(),
                        onEdit,
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange: vi.fn(),
                        openAttachment: vi.fn(),
                    }}
                    visibleAttachments={[]}
                    recurrenceRule=""
                    recurrenceStrategy="strict"
                    prioritiesEnabled={false}
                    timeEstimatesEnabled={false}
                    isStagnant={false}
                    showQuickDone={false}
                    readOnly={false}
                    t={(key: string) => key}
                />
            </LanguageProvider>
        );

        fireEvent.doubleClick(getByText('Localized age'));

        expect(onEdit).toHaveBeenCalled();
    });

    it('hides task age by default', () => {
        const { queryByText } = render(
            <LanguageProvider>
                <TaskItemDisplay
                    task={baseTask}
                    language="zh"
                    selectionMode={false}
                    isViewOpen
                    actions={{
                        onToggleView: vi.fn(),
                        onEdit: vi.fn(),
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange: vi.fn(),
                        openAttachment: vi.fn(),
                    }}
                    visibleAttachments={[]}
                    recurrenceRule=""
                    recurrenceStrategy="strict"
                    prioritiesEnabled={false}
                    timeEstimatesEnabled={false}
                    isStagnant={false}
                    showQuickDone={false}
                    readOnly={false}
                    t={(key: string) => key}
                />
            </LanguageProvider>
        );

        expect(queryByText('2周前')).not.toBeInTheDocument();
    });

    it('shows a calm date-coherence indicator when a task starts after its due date', () => {
        const { getByText } = render(
            <LanguageProvider>
                <TaskItemDisplay
                    task={{
                        ...baseTask,
                        startTime: '2026-04-25',
                        dueDate: '2026-04-24',
                    }}
                    language="en"
                    selectionMode={false}
                    isViewOpen={false}
                    actions={{
                        onToggleView: vi.fn(),
                        onEdit: vi.fn(),
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange: vi.fn(),
                        openAttachment: vi.fn(),
                    }}
                    visibleAttachments={[]}
                    recurrenceRule=""
                    recurrenceStrategy="strict"
                    prioritiesEnabled={false}
                    timeEstimatesEnabled={false}
                    isStagnant={false}
                    showQuickDone={false}
                    readOnly={false}
                    t={(key: string) => key}
                />
            </LanguageProvider>
        );

        expect(getByText('Starts after due date')).toBeInTheDocument();
    });

    it.each([
        { compactMetaEnabled: true, isViewOpen: false, timeEstimatesEnabled: true, shown: true },
        { compactMetaEnabled: false, isViewOpen: false, timeEstimatesEnabled: true, shown: false },
        { compactMetaEnabled: false, isViewOpen: true, timeEstimatesEnabled: true, shown: true },
        { compactMetaEnabled: true, isViewOpen: true, timeEstimatesEnabled: true, shown: true },
        { compactMetaEnabled: true, isViewOpen: false, timeEstimatesEnabled: false, shown: false },
    ])('shows an estimate-only task\'s estimate once with Show details on (#1476): %o', ({ compactMetaEnabled, isViewOpen, timeEstimatesEnabled, shown }) => {
        const label = formatTimeEstimateLabel('30min');
        const { queryAllByText } = render(<LanguageProvider><TaskItemDisplay
            task={{ ...baseTask, status: 'next', timeEstimate: '30min' }} language="en" selectionMode={false}
            isViewOpen={isViewOpen} compactMetaEnabled={compactMetaEnabled}
            actions={{ onToggleView: vi.fn(), onEdit: vi.fn(), onDelete: vi.fn(),
                onDuplicate: vi.fn(), onStatusChange: vi.fn(), openAttachment: vi.fn() }}
            visibleAttachments={[]} recurrenceRule="" recurrenceStrategy="strict"
            prioritiesEnabled={false} timeEstimatesEnabled={timeEstimatesEnabled} isStagnant={false}
            showQuickDone={false} readOnly={false} t={(key) => key}
        /></LanguageProvider>);
        expect(queryAllByText(label)).toHaveLength(shown ? 1 : 0);
    });

    it('shows the daily recurrence interval in task metadata', () => {
        const { getByText } = render(
            <LanguageProvider>
                <TaskItemDisplay
                    task={{
                        ...baseTask,
                        recurrence: { rule: 'daily', rrule: 'FREQ=DAILY;INTERVAL=3' },
                    }}
                    language="en"
                    selectionMode={false}
                    isViewOpen
                    actions={{
                        onToggleView: vi.fn(),
                        onEdit: vi.fn(),
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange: vi.fn(),
                        openAttachment: vi.fn(),
                    }}
                    visibleAttachments={[]}
                    recurrenceRule="daily"
                    recurrenceStrategy="strict"
                    prioritiesEnabled={false}
                    timeEstimatesEnabled={false}
                    isStagnant={false}
                    showQuickDone={false}
                    readOnly={false}
                    t={(key: string) => ({
                        'recurrence.daily': 'Daily',
                        'recurrence.repeatEvery': 'Repeat every',
                        'recurrence.dayUnit': 'day(s)',
                    }[key] ?? key)}
                />
            </LanguageProvider>
        );

        expect(getByText(/^Daily · Repeat every 3 day\(s\) · Next calendar preview: /)).toBeInTheDocument();
    });


    it.each([
        ['waiting', 'Mark Done', 'done', 'Next'],
        ['someday', 'Next', 'next', 'Mark Done'],
    ] as const)('quick action on a %s task offers %s', (status, buttonName, expectedStatus, absentButton) => {
        const onStatusChange = vi.fn();
        const { getByRole, queryByRole, unmount } = render(
            <LanguageProvider>
                <TaskItemDisplay
                    task={{ ...baseTask, status }}
                    language="en"
                    selectionMode={false}
                    isViewOpen={false}
                    actions={{
                        onToggleView: vi.fn(),
                        onEdit: vi.fn(),
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange,
                        openAttachment: vi.fn(),
                    }}
                    visibleAttachments={[]}
                    recurrenceRule=""
                    recurrenceStrategy="strict"
                    prioritiesEnabled={false}
                    timeEstimatesEnabled={false}
                    isStagnant={false}
                    showQuickDone
                    readOnly={false}
                    t={(key: string) => ({
                        'status.next': 'Next',
                        'status.done': 'Done',
                        'review.markDone': 'Mark Done',
                    }[key] ?? key)}
                />
            </LanguageProvider>
        );

        const quickAction = getByRole('button', { name: buttonName });
        expect(quickAction.hasAttribute('data-task-complete')).toBe(expectedStatus === 'done');
        fireEvent.click(quickAction);
        expect(onStatusChange).toHaveBeenCalledWith(expectedStatus);
        expect(queryByRole('button', { name: absentButton })).not.toBeInTheDocument();
        unmount();
    });

    it('copies the canonical task link without opening or selecting the row', async () => {
        const writeText = vi.fn().mockResolvedValue(undefined);
        vi.stubGlobal('navigator', { clipboard: { writeText } });
        const onRowClick = vi.fn();
        const onToggleView = vi.fn();
        const onToggleSelect = vi.fn();
        const onEdit = vi.fn();
        const { getByRole } = render(<div onClick={onRowClick}>
            <LanguageProvider><TaskItemDisplay
                task={{ ...baseTask, id: 'task /?&' }} language="en" selectionMode={false} isViewOpen={false}
                actions={{ onToggleView, onToggleSelect, onEdit, onDelete: vi.fn(),
                    onDuplicate: vi.fn(), onStatusChange: vi.fn(), openAttachment: vi.fn() }}
                visibleAttachments={[]} recurrenceRule="" recurrenceStrategy="strict"
                prioritiesEnabled={false} timeEstimatesEnabled={false} isStagnant={false}
                showQuickDone readOnly={false} t={(key) => key}
            /></LanguageProvider>
        </div>);
        const copyLink = getByRole('button', { name: 'Copy Mindwtr link' });
        copyLink.focus();
        expect(copyLink).toHaveFocus();
        fireEvent.pointerDown(copyLink);
        fireEvent.click(copyLink, { detail: 0 });
        await waitFor(() => expect(writeText).toHaveBeenCalledExactlyOnceWith('mindwtr://open?task=task%20%2F%3F%26'));
        expect(onRowClick).not.toHaveBeenCalled();
        expect(onToggleSelect).not.toHaveBeenCalled();
        expect(onToggleView).not.toHaveBeenCalled();
        expect(onEdit).not.toHaveBeenCalled();
    });

    it('keeps a completed quick-control slot visibly checked without completing again', () => {
        const onStatusChange = vi.fn();
        const { getByRole, queryByRole } = render(<LanguageProvider><TaskItemDisplay
            task={{ ...baseTask, status: 'done' }} language="en" selectionMode={false} isViewOpen={false}
            actions={{ onToggleView: vi.fn(), onEdit: vi.fn(), onDelete: vi.fn(),
                onDuplicate: vi.fn(), onStatusChange, openAttachment: vi.fn() }}
            visibleAttachments={[]} recurrenceRule="" recurrenceStrategy="strict"
            prioritiesEnabled={false} timeEstimatesEnabled={false} isStagnant={false}
            showQuickDone readOnly t={(key) => key}
        /></LanguageProvider>);
        expect(getByRole('img', { name: 'status.done' })).toBeInTheDocument();
        expect(queryByRole('button', { name: 'Mark Done' })).not.toBeInTheDocument();
        expect(onStatusChange).not.toHaveBeenCalled();
    });


    it('lets the row status menu send a task to Reference', () => {
        const onStatusChange = vi.fn();
        const { getByRole } = render(
            <LanguageProvider>
                <TaskItemDisplay
                    task={{ ...baseTask, status: 'next' }}
                    language="en"
                    selectionMode={false}
                    isViewOpen={false}
                    actions={{
                        onToggleView: vi.fn(),
                        onEdit: vi.fn(),
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange,
                        openAttachment: vi.fn(),
                    }}
                    visibleAttachments={[]}
                    recurrenceRule=""
                    recurrenceStrategy="strict"
                    prioritiesEnabled={false}
                    timeEstimatesEnabled={false}
                    isStagnant={false}
                    showQuickDone={false}
                    readOnly={false}
                    t={(key: string) => key}
                />
            </LanguageProvider>
        );

        fireEvent.click(getByRole('combobox', { name: 'task.aria.status' }));
        const referenceOption = getByRole('option', { name: 'status.reference' });
        expect(referenceOption).toBeInTheDocument();
        fireEvent.click(referenceOption);
        expect(onStatusChange).toHaveBeenCalledWith('reference');
    });

    it('shows the upcoming occurrence for an unscheduled recurring task without the calendar toggle', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 6, 3, 12, 0, 0));
        try {
            const { getByText } = render(
                <LanguageProvider>
                    <TaskItemDisplay
                        task={{
                            ...baseTask,
                            recurrence: {
                                rule: 'monthly',
                                strategy: 'strict',
                                byMonthDay: [9],
                                rrule: 'FREQ=MONTHLY;BYMONTHDAY=9',
                            },
                        }}
                        language="en"
                        selectionMode={false}
                        isViewOpen
                        actions={{
                            onToggleView: vi.fn(),
                            onEdit: vi.fn(),
                            onDelete: vi.fn(),
                            onDuplicate: vi.fn(),
                            onStatusChange: vi.fn(),
                            openAttachment: vi.fn(),
                        }}
                        visibleAttachments={[]}
                        recurrenceRule="monthly"
                        recurrenceStrategy="strict"
                        prioritiesEnabled={false}
                        timeEstimatesEnabled={false}
                        isStagnant={false}
                        showQuickDone={false}
                        readOnly={false}
                        t={(key: string) => ({
                            'recurrence.monthly': 'Monthly',
                            'recurrence.nextCalendarPreview': 'Next calendar preview',
                        }[key] ?? key)}
                    />
                </LanguageProvider>
            );

            expect(getByText('Monthly · Next calendar preview: Jul 9, 2026')).toBeInTheDocument();
        } finally {
            vi.useRealTimers();
        }
    });

    it('says that the next date of an after-completion repeat counts from today', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 6, 3, 12, 0, 0));
        try {
            const { getByText } = render(
                <LanguageProvider>
                    <TaskItemDisplay
                        task={{
                            ...baseTask,
                            startTime: '2026-05-25',
                            recurrence: { rule: 'daily', strategy: 'fluid', rrule: 'FREQ=DAILY;INTERVAL=60' },
                        }}
                        language="en"
                        selectionMode={false}
                        isViewOpen
                        actions={{
                            onToggleView: vi.fn(),
                            onEdit: vi.fn(),
                            onDelete: vi.fn(),
                            onDuplicate: vi.fn(),
                            onStatusChange: vi.fn(),
                            openAttachment: vi.fn(),
                        }}
                        visibleAttachments={[]}
                        recurrenceRule="daily"
                        recurrenceStrategy="fluid"
                        prioritiesEnabled={false}
                        timeEstimatesEnabled={false}
                        isStagnant={false}
                        showQuickDone={false}
                        readOnly={false}
                        t={(key: string) => ({
                            'recurrence.daily': 'Daily',
                            'recurrence.afterCompletionShort': 'after completion',
                            'recurrence.repeatEvery': 'Repeat every',
                            'recurrence.dayUnit': 'day(s)',
                        }[key] ?? key)}
                    />
                </LanguageProvider>
            );

            expect(getByText('Daily · after completion · Repeat every 60 day(s) · Next if done today: Sep 1, 2026')).toBeInTheDocument();
        } finally {
            vi.useRealTimers();
        }
    });

    it('shows the projected recurrence date in task preview metadata', () => {


        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 6, 3, 12, 0, 0));
        const { getByText } = render(
            <LanguageProvider>
                <TaskItemDisplay
                    task={{
                        ...baseTask,
                        dueDate: '2026-06-09',
                        recurrence: {
                            rule: 'monthly',
                            strategy: 'strict',
                            byMonthDay: [9],
                            rrule: 'FREQ=MONTHLY;BYMONTHDAY=9',
                        },
                        showFutureRecurrence: true,
                    }}
                    language="en"
                    selectionMode={false}
                    isViewOpen
                    actions={{
                        onToggleView: vi.fn(),
                        onEdit: vi.fn(),
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange: vi.fn(),
                        openAttachment: vi.fn(),
                    }}
                    visibleAttachments={[]}
                    recurrenceRule="monthly"
                    recurrenceStrategy="strict"
                    prioritiesEnabled={false}
                    timeEstimatesEnabled={false}
                    isStagnant={false}
                    showQuickDone={false}
                    readOnly={false}
                    t={(key: string) => ({
                        'recurrence.monthly': 'Monthly',
                        'recurrence.nextCalendarPreview': 'Next calendar preview',
                    }[key] ?? key)}
                />
            </LanguageProvider>
        );

        expect(getByText('Monthly · Next calendar preview: Jul 9, 2026')).toBeInTheDocument();
    });

    it('wraps long task titles instead of truncating them', () => {
        const longTitle = 'This is a task for a project in a narrow split-screen workspace';

        const { getByText } = render(
            <LanguageProvider>
                <TaskItemDisplay
                    task={{ ...baseTask, title: longTitle }}
                    language="en"
                    selectionMode={false}
                    isViewOpen={false}
                    actions={{
                        onToggleView: vi.fn(),
                        onEdit: vi.fn(),
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange: vi.fn(),
                        openAttachment: vi.fn(),
                    }}
                    visibleAttachments={[]}
                    recurrenceRule=""
                    recurrenceStrategy="strict"
                    prioritiesEnabled={false}
                    timeEstimatesEnabled={false}
                    isStagnant={false}
                    showQuickDone={false}
                    readOnly={false}
                    t={(key: string) => key}
                />
            </LanguageProvider>
        );

        expect(getByText(longTitle)).toHaveClass('task-item-display__title');
        expect(getByText(longTitle)).toHaveClass('break-words');
        expect(getByText(longTitle)).not.toHaveClass('truncate');
    });

    it('renders a one-line markdown description preview in collapsed rows', () => {
        const { getByText, queryByText, container } = render(
            <LanguageProvider>
                <TaskItemDisplay
                    task={{ ...baseTask, description: '- [ ] **Call** the vendor\nSecond line' }}
                    language="en"
                    selectionMode={false}
                    isViewOpen={false}
                    actions={{
                        onToggleView: vi.fn(),
                        onEdit: vi.fn(),
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange: vi.fn(),
                        openAttachment: vi.fn(),
                    }}
                    visibleAttachments={[]}
                    recurrenceRule=""
                    recurrenceStrategy="strict"
                    prioritiesEnabled={false}
                    timeEstimatesEnabled={false}
                    isStagnant={false}
                    showQuickDone={false}
                    readOnly={false}
                    t={(key: string) => key}
                />
            </LanguageProvider>
        );

        const preview = container.querySelector('.task-item-display__description-preview');
        expect(preview).not.toBeNull();
        expect(preview).toHaveClass('truncate');
        expect(getByText('Call').tagName).toBe('STRONG');
        expect(queryByText(/\*\*Call\*\*/)).toBeNull();
        expect(queryByText(/\[ \]/)).toBeNull();
        expect(queryByText('Second line')).toBeNull();
    });

    it('opens a URL in the collapsed description preview without toggling the row (#1425)', () => {
        const onToggleView = vi.fn();
        const openSpy = vi.spyOn(window, 'open').mockReturnValue({} as Window);
        const { getByRole, getByText, container } = render(
            <LanguageProvider>
                <TaskItemDisplay
                    task={{ ...baseTask, description: 'See https://example.com/spec before the call' }}
                    language="en"
                    selectionMode={false}
                    isViewOpen={false}
                    actions={{
                        onToggleView,
                        onEdit: vi.fn(),
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange: vi.fn(),
                        openAttachment: vi.fn(),
                    }}
                    visibleAttachments={[]}
                    recurrenceRule=""
                    recurrenceStrategy="strict"
                    prioritiesEnabled={false}
                    timeEstimatesEnabled={false}
                    isStagnant={false}
                    showQuickDone={false}
                    readOnly={false}
                    t={(key: string) => key}
                />
            </LanguageProvider>
        );

        fireEvent.click(getByRole('link', { name: 'https://example.com/spec' }));
        expect(openSpy).toHaveBeenCalledWith('https://example.com/spec', '_blank', 'noopener,noreferrer');
        expect(onToggleView).not.toHaveBeenCalled();


        fireEvent.click(getByText(/before the call/));
        expect(onToggleView).not.toHaveBeenCalled();
        fireEvent.click(container.querySelector('[data-task-view-toggle]')!);
        expect(onToggleView).toHaveBeenCalledTimes(1);

        openSpy.mockRestore();
    });

    it('opens a bare www. address in the collapsed description preview, as the opened description does (#1425)', () => {
        const onToggleView = vi.fn();
        const openSpy = vi.spyOn(window, 'open').mockReturnValue({} as Window);
        const { getByRole, getByText, container } = render(
            <LanguageProvider>
                <TaskItemDisplay
                    task={{ ...baseTask, description: 'www.google.com before the call' }}
                    language="en"
                    selectionMode={false}
                    isViewOpen={false}
                    actions={{
                        onToggleView,
                        onEdit: vi.fn(),
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange: vi.fn(),
                        openAttachment: vi.fn(),
                    }}
                    visibleAttachments={[]}
                    recurrenceRule=""
                    recurrenceStrategy="strict"
                    prioritiesEnabled={false}
                    timeEstimatesEnabled={false}
                    isStagnant={false}
                    showQuickDone={false}
                    readOnly={false}
                    t={(key: string) => key}
                />
            </LanguageProvider>
        );

        fireEvent.click(getByRole('link', { name: 'www.google.com' }));
        expect(openSpy).toHaveBeenCalledWith('http://www.google.com', '_blank', 'noopener,noreferrer');
        expect(onToggleView).not.toHaveBeenCalled();


        fireEvent.click(getByText(/before the call/));
        expect(onToggleView).not.toHaveBeenCalled();
        fireEvent.click(container.querySelector('[data-task-view-toggle]')!);
        expect(onToggleView).toHaveBeenCalledTimes(1);

        openSpy.mockRestore();
    });

    it('shows the completion date and time for completed tasks when compact details are off', () => {
        const completedTask: Task = {
            ...baseTask,
            title: 'Completed task',
            status: 'done',
            completedAt: '2026-05-12T08:30:00.000Z',
            updatedAt: '2026-05-12T08:30:00.000Z',
        };
        const completionLabel = safeFormatDate(completedTask.completedAt, 'Pp');

        const { getByText } = render(
            <LanguageProvider>
                <TaskItemDisplay
                    task={completedTask}
                    language="en"
                    selectionMode={false}
                    isViewOpen={false}
                    actions={{
                        onToggleView: vi.fn(),
                        onEdit: vi.fn(),
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange: vi.fn(),
                        openAttachment: vi.fn(),
                    }}
                    visibleAttachments={[]}
                    recurrenceRule=""
                    recurrenceStrategy="strict"
                    prioritiesEnabled={false}
                    timeEstimatesEnabled={false}
                    isStagnant={false}
                    showQuickDone={false}
                    compactMetaEnabled={false}
                    readOnly={false}
                    t={(key: string) => key}
                />
            </LanguageProvider>
        );

        expect(getByText(`Completed: ${completionLabel}`)).toBeInTheDocument();
    });

    it('shows the start chip in the compact-details-off fallback row for a timed start, not a date-only start', () => {
        const timedStartTask: Task = {
            ...baseTask,
            title: 'Timed start task',
            status: 'next',
            startTime: '2026-05-12T17:00:00.000Z',
        };
        const startLabel = safeFormatDate(timedStartTask.startTime, 'Pp');

        const renderTask = (task: Task) => render(
            <LanguageProvider>
                <TaskItemDisplay
                    task={task}
                    language="en"
                    selectionMode={false}
                    isViewOpen={false}
                    actions={{
                        onToggleView: vi.fn(),
                        onEdit: vi.fn(),
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange: vi.fn(),
                        openAttachment: vi.fn(),
                    }}
                    visibleAttachments={[]}
                    recurrenceRule=""
                    recurrenceStrategy="strict"
                    prioritiesEnabled={false}
                    timeEstimatesEnabled={false}
                    isStagnant={false}
                    showQuickDone={false}
                    compactMetaEnabled={false}
                    readOnly={false}
                    t={(key: string) => key}
                />
            </LanguageProvider>
        );

        const timed = renderTask(timedStartTask);
        expect(timed.getByText(startLabel)).toBeInTheDocument();
        timed.unmount();

        const dateOnlyStartTask: Task = { ...timedStartTask, id: 'task-2', startTime: '2026-05-12' };
        expect(hasTimeComponent(dateOnlyStartTask.startTime)).toBe(false);
        const dateOnly = renderTask(dateOnlyStartTask);
        expect(dateOnly.queryByText(safeFormatDate(dateOnlyStartTask.startTime, 'P'))).not.toBeInTheDocument();
    });

    it('marks a task with a description when details are hidden (#1287)', () => {
        const renderTask = (compactMetaEnabled: boolean) => render(
            <LanguageProvider>
                <TaskItemDisplay
                    task={{ ...baseTask, description: 'Call before noon' }}
                    language="en"
                    selectionMode={false}
                    isViewOpen={false}
                    actions={{
                        onToggleView: vi.fn(),
                        onEdit: vi.fn(),
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange: vi.fn(),
                        openAttachment: vi.fn(),
                    }}
                    visibleAttachments={[]}
                    recurrenceRule=""
                    recurrenceStrategy="strict"
                    prioritiesEnabled={false}
                    timeEstimatesEnabled={false}
                    isStagnant={false}
                    showQuickDone={false}
                    compactMetaEnabled={compactMetaEnabled}
                    readOnly={false}
                    t={(key: string) => key}
                />
            </LanguageProvider>
        );

        const hidden = renderTask(false);
        expect(hidden.container.querySelector('[title="Description"]')).not.toBeNull();
        expect(hidden.queryByText('Call before noon')).not.toBeInTheDocument();
        hidden.unmount();

        const shown = renderTask(true);
        expect(shown.container.querySelector('[title="Description"]')).toBeNull();
        expect(shown.getByText('Call before noon')).toBeInTheDocument();
    });

    it('keeps board overlay tags in the metadata row instead of the absolute action controls', () => {
        const taggedTask: Task = {
            ...baseTask,
            tags: ['#board-tag'],
        };

        const { getByText, queryByText } = render(
            <LanguageProvider>
                <TaskItemDisplay
                    task={taggedTask}
                    language="en"
                    selectionMode={false}
                    isViewOpen
                    actions={{
                        onToggleView: vi.fn(),
                        onEdit: vi.fn(),
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange: vi.fn(),
                        openAttachment: vi.fn(),
                    }}
                    visibleAttachments={[]}
                    recurrenceRule=""
                    recurrenceStrategy="strict"
                    prioritiesEnabled={false}
                    timeEstimatesEnabled={false}
                    isStagnant={false}
                    showQuickDone={false}
                    showStatusSelect={false}
                    readOnly={false}
                    actionsOverlay
                    t={(key: string) => key}
                />
            </LanguageProvider>
        );

        expect(getByText('#board-tag')).toBeInTheDocument();
        expect(queryByText('board-tag')).not.toBeInTheDocument();
    });

    it('keeps the condensed tag summary for non-overlay task rows', () => {
        const taggedTask: Task = {
            ...baseTask,
            tags: ['#list-tag'],
        };

        const { getByText, queryByText } = render(
            <LanguageProvider>
                <TaskItemDisplay
                    task={taggedTask}
                    language="en"
                    selectionMode={false}
                    isViewOpen={false}
                    actions={{
                        onToggleView: vi.fn(),
                        onEdit: vi.fn(),
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange: vi.fn(),
                        openAttachment: vi.fn(),
                    }}
                    visibleAttachments={[]}
                    recurrenceRule=""
                    recurrenceStrategy="strict"
                    prioritiesEnabled={false}
                    timeEstimatesEnabled={false}
                    isStagnant={false}
                    showQuickDone={false}
                    showStatusSelect={false}
                    readOnly={false}
                    compactMetaEnabled={false}
                    t={(key: string) => key}
                />
            </LanguageProvider>
        );

        expect(getByText('list-tag')).toBeInTheDocument();
        expect(queryByText('#list-tag')).not.toBeInTheDocument();
    });

    it('can suppress the expanded details project badge independently of action badges', () => {
        const { getByText, queryByText, rerender } = render(
            <LanguageProvider>
                <TaskItemDisplay
                    task={baseTask}
                    project={baseProject}
                    language="en"
                    selectionMode={false}
                    isViewOpen
                    actions={{
                        onToggleView: vi.fn(),
                        onEdit: vi.fn(),
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange: vi.fn(),
                        openAttachment: vi.fn(),
                    }}
                    visibleAttachments={[]}
                    recurrenceRule=""
                    recurrenceStrategy="strict"
                    prioritiesEnabled={false}
                    timeEstimatesEnabled={false}
                    isStagnant={false}
                    showQuickDone={false}
                    showProjectBadgeInActions={false}
                    readOnly={false}
                    t={(key: string) => key}
                />
            </LanguageProvider>
        );

        expect(getByText('Project Alpha')).toBeInTheDocument();

        rerender(
            <LanguageProvider>
                <TaskItemDisplay
                    task={baseTask}
                    project={baseProject}
                    language="en"
                    selectionMode={false}
                    isViewOpen
                    actions={{
                        onToggleView: vi.fn(),
                        onEdit: vi.fn(),
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange: vi.fn(),
                        openAttachment: vi.fn(),
                    }}
                    visibleAttachments={[]}
                    recurrenceRule=""
                    recurrenceStrategy="strict"
                    prioritiesEnabled={false}
                    timeEstimatesEnabled={false}
                    isStagnant={false}
                    showQuickDone={false}
                    showProjectBadgeInActions={false}
                    showProjectBadgeInMetadata={false}
                    readOnly={false}
                    t={(key: string) => key}
                />
            </LanguageProvider>
        );

        expect(queryByText('Project Alpha')).not.toBeInTheDocument();
    });

    it('renders inline markdown inside expanded checklist item titles', () => {
        const markdownChecklistTask: Task = {
            ...baseTask,
            status: 'next',
            checklist: [
                { id: 'item-1', title: '**Draft** [spec](https://example.com)', isCompleted: false },
            ],
        };

        const { container, queryByRole } = render(
            <LanguageProvider>
                <TaskItemDisplay
                    task={markdownChecklistTask}
                    language="en"
                    selectionMode={false}
                    isViewOpen
                    actions={{
                        onToggleView: vi.fn(),
                        onEdit: vi.fn(),
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange: vi.fn(),
                        openAttachment: vi.fn(),
                        onToggleChecklistItem: vi.fn(),
                    }}
                    visibleAttachments={[]}
                    recurrenceRule=""
                    recurrenceStrategy="strict"
                    prioritiesEnabled={false}
                    timeEstimatesEnabled={false}
                    isStagnant={false}
                    showQuickDone={false}
                    readOnly={false}
                    t={(key: string) => key}
                />
            </LanguageProvider>
        );


        expect(queryByRole('link', { name: 'spec' })).toBeInTheDocument();
        expect(container.textContent).toContain('Draft spec');
        expect(container.textContent).not.toContain('**');
        expect(container.textContent).not.toContain('](');
        const checklistTitle = queryByRole('link', { name: 'spec' })?.closest('span');
        expect(checklistTitle).toHaveClass('min-w-0', '[overflow-wrap:anywhere]');
    });

    it('keeps row actions on the title line so expanded details span the full row width (#1665)', () => {
        const { container, getByRole } = render(
            <LanguageProvider>
                <TaskItemDisplay
                    task={{
                        ...baseTask,
                        status: 'next',
                        checklist: [{ id: 'item-1', title: 'Ask the neighbours about the compost bin', isCompleted: false }],
                    }}
                    language="en"
                    selectionMode={false}
                    isViewOpen
                    actions={{
                        onToggleView: vi.fn(),
                        onEdit: vi.fn(),
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange: vi.fn(),
                        openAttachment: vi.fn(),
                        onToggleChecklistItem: vi.fn(),
                        onOpenQuickActions: vi.fn(),
                    }}
                    visibleAttachments={[]}
                    recurrenceRule=""
                    recurrenceStrategy="strict"
                    prioritiesEnabled={false}
                    timeEstimatesEnabled={false}
                    isStagnant={false}
                    showQuickDone={false}
                    readOnly={false}
                    t={(key: string) => key}
                />
            </LanguageProvider>
        );

        const actions = container.querySelector('.task-item-display__actions');
        const titleLine = actions?.parentElement;
        const checklistItem = getByRole('button', { name: 'Ask the neighbours about the compost bin' });
        expect(titleLine).toContainElement(container.querySelector('.task-item-display__title') as HTMLElement);
        expect(titleLine).not.toContainElement(checklistItem);
        expect(titleLine?.parentElement).toContainElement(checklistItem);
        expect(container.querySelector('.task-item-display__main')).toContainElement(actions as HTMLElement);
    });

    it('wraps expanded context and tag metadata groups', () => {
        const metadataHeavyTask: Task = {
            ...baseTask,
            contexts: ['@desk', '@phone', '@errands', '@deep-work'],
            tags: ['#home', '#finance', '#writing', '#admin'],
        };

        const { getByText } = render(
            <LanguageProvider>
                <TaskItemDisplay
                    task={metadataHeavyTask}
                    language="en"
                    selectionMode={false}
                    isViewOpen
                    actions={{
                        onToggleView: vi.fn(),
                        onEdit: vi.fn(),
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange: vi.fn(),
                        openAttachment: vi.fn(),
                    }}
                    visibleAttachments={[]}
                    recurrenceRule=""
                    recurrenceStrategy="strict"
                    prioritiesEnabled={false}
                    timeEstimatesEnabled={false}
                    isStagnant={false}
                    showQuickDone={false}
                    readOnly={false}
                    t={(key: string) => key}
                />
            </LanguageProvider>
        );

        expect(getByText('@deep-work').closest('.metadata-badge')?.parentElement).toHaveClass('flex-wrap', 'min-w-0', 'max-w-full');
        expect(getByText('#admin').closest('.metadata-badge')?.parentElement).toHaveClass('flex-wrap', 'min-w-0', 'max-w-full');
    });

    it('opens context and tag metadata tokens from task badges', () => {
        const onOpenContextToken = vi.fn();
        const taggedTask: Task = {
            ...baseTask,
            contexts: ['@desk'],
            tags: ['#admin'],
        };

        const { getByRole } = render(
            <LanguageProvider>
                <TaskItemDisplay
                    task={taggedTask}
                    language="en"
                    selectionMode={false}
                    isViewOpen
                    actions={{
                        onToggleView: vi.fn(),
                        onEdit: vi.fn(),
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange: vi.fn(),
                        onOpenContextToken,
                        openAttachment: vi.fn(),
                    }}
                    visibleAttachments={[]}
                    recurrenceRule=""
                    recurrenceStrategy="strict"
                    prioritiesEnabled={false}
                    timeEstimatesEnabled={false}
                    isStagnant={false}
                    showQuickDone={false}
                    readOnly={false}
                    t={(key: string) => key}
                />
            </LanguageProvider>
        );

        fireEvent.click(getByRole('button', { name: 'Filter tasks: @desk' }));
        fireEvent.keyDown(getByRole('button', { name: 'Filter tasks: #admin' }), { key: 'Enter' });

        expect(onOpenContextToken).toHaveBeenNthCalledWith(1, '@desk');
        expect(onOpenContextToken).toHaveBeenNthCalledWith(2, '#admin');
    });

    it('keeps the hover hint out of the row text layout', () => {
        const { getByRole, queryByText } = render(
            <LanguageProvider>
                <TaskItemDisplay
                    task={baseTask}
                    language="en"
                    selectionMode={false}
                    isViewOpen={false}
                    actions={{
                        onToggleView: vi.fn(),
                        onEdit: vi.fn(),
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange: vi.fn(),
                        openAttachment: vi.fn(),
                    }}
                    visibleAttachments={[]}
                    recurrenceRule=""
                    recurrenceStrategy="strict"
                    prioritiesEnabled={false}
                    timeEstimatesEnabled={false}
                    isStagnant={false}
                    showQuickDone={false}
                    readOnly={false}
                    t={(key: string) => key}
                />
            </LanguageProvider>
        );

        expect(queryByText('Click to toggle details / Double-click to edit')).not.toBeInTheDocument();
        expect(getByRole('button', { name: 'Toggle task details: Localized age' })).toHaveAttribute(
            'title',
            'Click to toggle details / Double-click to edit',
        );
    });

    it('shows a truncated description preview collapsed and the full description expanded', () => {
        const taskWithDescription: Task = {
            ...baseTask,
            description: 'Expanded task note\nSecond note line',
        };

        const { container, queryByText, rerender } = render(
            <LanguageProvider>
                <TaskItemDisplay
                    task={taskWithDescription}
                    language="en"
                    selectionMode={false}
                    isViewOpen={false}
                    actions={{
                        onToggleView: vi.fn(),
                        onEdit: vi.fn(),
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange: vi.fn(),
                        openAttachment: vi.fn(),
                    }}
                    visibleAttachments={[]}
                    recurrenceRule=""
                    recurrenceStrategy="strict"
                    prioritiesEnabled={false}
                    timeEstimatesEnabled={false}
                    isStagnant={false}
                    showQuickDone={false}
                    readOnly={false}
                    t={(key: string) => key}
                />
            </LanguageProvider>
        );

        expect(queryByText(/Expanded task note/)).toBeInTheDocument();
        expect(container.querySelector('.task-item-display__description-preview')).toHaveClass('truncate');
        expect(queryByText(/Second note line/)).not.toBeInTheDocument();

        rerender(
            <LanguageProvider>
                <TaskItemDisplay
                    task={taskWithDescription}
                    language="en"
                    selectionMode={false}
                    isViewOpen
                    actions={{
                        onToggleView: vi.fn(),
                        onEdit: vi.fn(),
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange: vi.fn(),
                        openAttachment: vi.fn(),
                    }}
                    visibleAttachments={[]}
                    recurrenceRule=""
                    recurrenceStrategy="strict"
                    prioritiesEnabled={false}
                    timeEstimatesEnabled={false}
                    isStagnant={false}
                    showQuickDone={false}
                    readOnly={false}
                    t={(key: string) => key}
                />
            </LanguageProvider>
        );

        expect(queryByText(/Expanded task note/)).toBeInTheDocument();
        expect(queryByText(/Second note line/)).toBeInTheDocument();
    });

    it('renders internal markdown task links in expanded details', () => {
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [baseTask, {
                    ...baseTask,
                    id: 'task-2',
                    title: 'Referenced task',
                }],
                _allTasks: [baseTask, {
                    ...baseTask,
                    id: 'task-2',
                    title: 'Referenced task',
                }],
                projects: [],
                _allProjects: [],
            }));
        });

        const { getByRole } = render(
            <LanguageProvider>
                <TaskItemDisplay
                    task={{
                        ...baseTask,
                        description: 'See [[task:task-2|Referenced task]]',
                    }}
                    language="en"
                    selectionMode={false}
                    isViewOpen
                    actions={{
                        onToggleView: vi.fn(),
                        onEdit: vi.fn(),
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange: vi.fn(),
                        openAttachment: vi.fn(),
                    }}
                    visibleAttachments={[]}
                    recurrenceRule=""
                    recurrenceStrategy="strict"
                    prioritiesEnabled={false}
                    timeEstimatesEnabled={false}
                    isStagnant={false}
                    showQuickDone={false}
                    readOnly={false}
                    t={(key: string) => key}
                />
            </LanguageProvider>
        );

        expect(getByRole('button', { name: 'Referenced task' })).toBeInTheDocument();
    });

    it('exposes the quick actions trigger as a menu popup', () => {
        const { getByRole } = render(
            <LanguageProvider>
                <TaskItemDisplay
                    task={baseTask}
                    language="en"
                    selectionMode={false}
                    isViewOpen={false}
                    quickActionsOpen={false}
                    actions={{
                        onToggleView: vi.fn(),
                        onEdit: vi.fn(),
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange: vi.fn(),
                        onOpenQuickActions: vi.fn(),
                        openAttachment: vi.fn(),
                    }}
                    visibleAttachments={[]}
                    recurrenceRule=""
                    recurrenceStrategy="strict"
                    prioritiesEnabled={false}
                    timeEstimatesEnabled={false}
                    isStagnant={false}
                    showQuickDone={false}
                    readOnly={false}
                    t={(key: string) => key}
                />
            </LanguageProvider>
        );

        const trigger = getByRole('button', { name: 'More options' });
        expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
        expect(trigger).toHaveAttribute('aria-expanded', 'false');
        expect(trigger).toHaveClass('focus-visible:ring-2');
    });

    it('keeps quick actions above expanded task details', () => {
        const { getByRole } = render(
            <LanguageProvider>
                <TaskItemDisplay
                    task={{
                        ...baseTask,
                        description: 'Expanded task note',
                    }}
                    language="en"
                    selectionMode={false}
                    isViewOpen
                    quickActionsOpen={false}
                    actions={{
                        onToggleView: vi.fn(),
                        onEdit: vi.fn(),
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange: vi.fn(),
                        onOpenQuickActions: vi.fn(),
                        openAttachment: vi.fn(),
                    }}
                    visibleAttachments={[]}
                    recurrenceRule=""
                    recurrenceStrategy="strict"
                    prioritiesEnabled={false}
                    timeEstimatesEnabled={false}
                    isStagnant={false}
                    showQuickDone={false}
                    readOnly={false}
                    t={(key: string) => key}
                />
            </LanguageProvider>
        );

        const actions = getByRole('button', { name: 'More options' }).closest('.task-item-display__actions');

        expect(actions).toHaveClass('z-20');
    });

    it('keeps secondary active task actions off the row', () => {
        const { getByRole, queryByRole } = render(
            <LanguageProvider>
                <TaskItemDisplay
                    task={baseTask}
                    language="en"
                    selectionMode={false}
                    isViewOpen={false}
                    actions={{
                        onToggleView: vi.fn(),
                        onEdit: vi.fn(),
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange: vi.fn(),
                        onOpenQuickActions: vi.fn(),
                        openAttachment: vi.fn(),
                    }}
                    visibleAttachments={[]}
                    recurrenceRule=""
                    recurrenceStrategy="strict"
                    prioritiesEnabled={false}
                    timeEstimatesEnabled={false}
                    isStagnant={false}
                    showQuickDone={false}
                    readOnly={false}
                    t={(key: string) => key}
                />
            </LanguageProvider>
        );

        expect(getByRole('button', { name: 'More options' })).toBeInTheDocument();
        const statusSelect = getByRole('combobox', { name: 'task.aria.status' });
        expect(statusSelect).toBeInTheDocument();

        expect(statusSelect).toHaveClass('bg-[hsl(var(--status-inbox)/0.14)]', 'text-[hsl(var(--status-inbox))]');
        expect(queryByRole('button', { name: 'task.convertToReference' })).not.toBeInTheDocument();
        expect(queryByRole('button', { name: 'task.aria.delete' })).not.toBeInTheDocument();
    });

    it('opens external URL notes from expanded task details', () => {
        const open = vi.fn(() => ({}));
        vi.stubGlobal('open', open);

        const { getByRole } = render(
            <LanguageProvider>
                <TaskItemDisplay
                    task={{
                        ...baseTask,
                        description: 'https://example.com',
                    }}
                    language="en"
                    selectionMode={false}
                    isViewOpen
                    actions={{
                        onToggleView: vi.fn(),
                        onEdit: vi.fn(),
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange: vi.fn(),
                        openAttachment: vi.fn(),
                    }}
                    visibleAttachments={[]}
                    recurrenceRule=""
                    recurrenceStrategy="strict"
                    prioritiesEnabled={false}
                    timeEstimatesEnabled={false}
                    isStagnant={false}
                    showQuickDone={false}
                    readOnly={false}
                    t={(key: string) => key}
                />
            </LanguageProvider>
        );

        fireEvent.click(getByRole('link', { name: 'https://example.com' }));

        expect(open).toHaveBeenCalledWith('https://example.com', '_blank', 'noopener,noreferrer');
    });

    it('renders inline image attachment previews in expanded details', () => {
        const openAttachment = vi.fn();
        const imageAttachment = {
            id: 'attachment-1',
            kind: 'file' as const,
            title: 'Sunset',
            uri: 'file:///tmp/sunset.png',
            mimeType: 'image/png',
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
        };

        const { getByRole } = render(
            <LanguageProvider>
                <TaskItemDisplay
                    task={baseTask}
                    language="en"
                    selectionMode={false}
                    isViewOpen
                    actions={{
                        onToggleView: vi.fn(),
                        onEdit: vi.fn(),
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange: vi.fn(),
                        openAttachment,
                    }}
                    visibleAttachments={[imageAttachment]}
                    recurrenceRule=""
                    recurrenceStrategy="strict"
                    prioritiesEnabled={false}
                    timeEstimatesEnabled={false}
                    isStagnant={false}
                    showQuickDone={false}
                    readOnly={false}
                    t={(key: string) => key}
                />
            </LanguageProvider>
        );

        expect(getByRole('img', { name: 'Sunset' })).toBeInTheDocument();

        fireEvent.click(getByRole('button', { name: 'Open: Sunset' }));

        expect(openAttachment).toHaveBeenCalledWith(imageAttachment);
    });

    it('renders a reference list with checkboxes that tick its entries, without a progress count (#1416)', () => {
        const onToggleChecklistItem = vi.fn();
        const openSpy = vi.spyOn(window, 'open').mockReturnValue({} as Window);
        const referenceTask: Task = {
            ...baseTask,
            title: 'Reference checklist',
            status: 'reference',
            description: 'Existing description',
            checklist: [
                { id: 'item-1', title: '**Finished** [source](https://example.com)', isCompleted: true },
                { id: 'item-2', title: 'First line\nsecond line', isCompleted: false },
            ],
        };

        const { container, getByRole, getByText, queryByText } = render(
            <LanguageProvider>
                <TaskItemDisplay
                    task={referenceTask}
                    language="en"
                    selectionMode={false}
                    isViewOpen
                    actions={{
                        onToggleView: vi.fn(),
                        onEdit: vi.fn(),
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange: vi.fn(),
                        openAttachment: vi.fn(),
                        onToggleChecklistItem,
                    }}
                    visibleAttachments={[]}
                    recurrenceRule=""
                    recurrenceStrategy="strict"
                    prioritiesEnabled={false}
                    timeEstimatesEnabled={false}
                    isStagnant={false}
                    showQuickDone={false}
                    readOnly={false}
                    t={(key: string) => key}
                />
            </LanguageProvider>
        );

        expect(queryByText('1/2')).not.toBeInTheDocument();
        expect(getByText('Existing description')).toBeInTheDocument();
        const boxes = Array.from(container.querySelectorAll('[aria-pressed]'));
        expect(boxes.map((box) => box.getAttribute('aria-pressed'))).toEqual(['true', 'false']);
        expect(container.querySelector('.line-through')?.textContent).toBe('Finished source');
        const sourceLink = getByRole('link', { name: 'source' });

        fireEvent.click(sourceLink);
        expect(openSpy).toHaveBeenCalledWith('https://example.com', '_blank', 'noopener,noreferrer');
        expect(onToggleChecklistItem).not.toHaveBeenCalled();
        fireEvent.click(boxes[1]);
        expect(onToggleChecklistItem).toHaveBeenCalledWith(1);
    });

    it('renders Reference as a memo summary without task-only metadata or controls', () => {
        const referenceTask: Task = {
            ...baseTask,
            title: 'Vendor notes',
            status: 'reference',
            description: '**Support hours**\nCall before visiting',
            projectId: baseProject.id,
            assignedTo: 'Ada',
            tags: ['#vendor'],
            contexts: ['@phone'],
            startTime: '2026-05-10T09:00:00.000Z',
            dueDate: '2026-05-11T09:00:00.000Z',
            reviewAt: '2026-05-12T09:00:00.000Z',
            recurrence: 'daily',
            priority: 'urgent',
            energyLevel: 'high',
            timeEstimate: '30min',
            timeSpentMinutes: 45,
            location: 'Office',
        };

        const { container, getByText, queryByRole, queryByText } = render(
            <LanguageProvider>
                <TaskItemDisplay
                    task={referenceTask}
                    project={baseProject}
                    area={baseArea}
                    language="en"
                    selectionMode={false}
                    isViewOpen={false}
                    actions={{
                        onToggleView: vi.fn(),
                        onEdit: vi.fn(),
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange: vi.fn(),
                        openAttachment: vi.fn(),
                    }}
                    visibleAttachments={[]}
                    recurrenceRule="daily"
                    recurrenceStrategy="strict"
                    prioritiesEnabled
                    timeEstimatesEnabled
                    timeSpentEnabled
                    isStagnant={false}
                    showQuickDone
                    showStatusSelect
                    compactMetaEnabled={false}
                    readOnly={false}
                    t={(key: string) => ({
                        'taskEdit.assignedTo': 'Assigned to',
                        'priority.urgent': 'Urgent',
                        'energyLevel.high': 'High energy',
                    }[key] ?? key)}
                />
            </LanguageProvider>
        );

        expect(getByText('Support hours').tagName).toBe('STRONG');
        expect(getByText('Project Alpha')).toBeInTheDocument();
        expect(getByText('Client work')).toBeInTheDocument();
        expect(queryByText('Assigned to: Ada')).not.toBeInTheDocument();
        expect(queryByText('#vendor')).not.toBeInTheDocument();
        expect(container.querySelector('[data-priority-strip]')).toBeNull();
        expect(queryByRole('combobox', { name: 'task.aria.status' })).not.toBeInTheDocument();
        expect(getByText('@phone')).toBeInTheDocument();
        expect(queryByText('Office')).not.toBeInTheDocument();
        expect(queryByText('Urgent')).not.toBeInTheDocument();
        expect(queryByText('High energy')).not.toBeInTheDocument();
        expect(queryByText('30m')).not.toBeInTheDocument();
        expect(queryByText('45m')).not.toBeInTheDocument();
        expect(queryByText(safeFormatDate(referenceTask.startTime, 'Pp'))).not.toBeInTheDocument();
        expect(queryByText(safeFormatDate(referenceTask.dueDate, 'Pp'))).not.toBeInTheDocument();
    });

    it('keeps the completion timestamp clickable on read-only done rows', () => {
        const onEditCompletedAt = vi.fn();
        const doneTask: Task = {
            ...baseTask,
            title: 'Finished task',
            status: 'done',
            completedAt: '2026-01-02T10:00:00.000Z',
        };

        const { getByLabelText } = render(
            <LanguageProvider>
                <TaskItemDisplay
                    task={doneTask}
                    language="en"
                    selectionMode={false}
                    isViewOpen={false}
                    actions={{
                        onToggleView: vi.fn(),
                        onEdit: vi.fn(),
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange: vi.fn(),
                        openAttachment: vi.fn(),
                        onEditCompletedAt,
                    }}
                    visibleAttachments={[]}
                    recurrenceRule=""
                    recurrenceStrategy="strict"
                    prioritiesEnabled={false}
                    timeEstimatesEnabled={false}
                    isStagnant={false}
                    showQuickDone={false}
                    readOnly
                    t={(key: string) => key}
                />
            </LanguageProvider>
        );

        fireEvent.click(getByLabelText('Edit completion time'));

        expect(onEditCompletedAt).toHaveBeenCalled();
    });

    it('labels a cancelled archive row without completion styling or time editing', () => {
        const cancelledAt = '2026-01-02T10:00:00.000Z';
        const { container, getByText, queryByLabelText } = render(
            <LanguageProvider>
                <TaskItemDisplay
                    task={{ ...baseTask, status: 'archived', cancelledAt }}
                    language="en"
                    selectionMode={false}
                    isViewOpen={false}
                    actions={{
                        onToggleView: vi.fn(),
                        onEdit: vi.fn(),
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange: vi.fn(),
                        openAttachment: vi.fn(),
                        onEditCompletedAt: vi.fn(),
                    }}
                    visibleAttachments={[]}
                    recurrenceRule=""
                    recurrenceStrategy="strict"
                    prioritiesEnabled={false}
                    timeEstimatesEnabled={false}
                    isStagnant={false}
                    showQuickDone={false}
                    readOnly
                    t={(key: string) => ({ 'task.cancelled': 'Cancelled' }[key] ?? key)}
                />
            </LanguageProvider>
        );

        expect(getByText(`Cancelled: ${safeFormatDate(cancelledAt, 'Pp', cancelledAt)}`)).toBeInTheDocument();
        expect(queryByLabelText('Edit completion time')).not.toBeInTheDocument();
        expect(container.querySelector('.task-item-display__title')).not.toHaveClass('line-through');
    });

    it('offers no mutating actions when the surrounding project is strictly read-only', () => {
        const archivedTask: Task = {
            ...baseTask,
            title: 'Archived project task',
            status: 'archived',
            completedAt: '2026-01-02T10:00:00.000Z',
        };

        const { queryByLabelText } = render(
            <LanguageProvider>
                <TaskItemDisplay
                    task={archivedTask}
                    language="en"
                    selectionMode={false}
                    isViewOpen={false}
                    actions={{
                        onToggleView: vi.fn(),
                        onEdit: vi.fn(),
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange: vi.fn(),
                        openAttachment: vi.fn(),
                        onEditCompletedAt: vi.fn(),
                    }}
                    visibleAttachments={[]}
                    recurrenceRule=""
                    recurrenceStrategy="strict"
                    prioritiesEnabled={false}
                    timeEstimatesEnabled={false}
                    isStagnant={false}
                    showQuickDone={false}
                    readOnly
                    interactionDisabled
                    t={(key: string) => key}
                />
            </LanguageProvider>
        );

        expect(queryByLabelText('Edit completion time')).not.toBeInTheDocument();
        expect(queryByLabelText('Restore to Inbox')).not.toBeInTheDocument();
        expect(queryByLabelText('taskEdit.duplicateTask')).not.toBeInTheDocument();
        expect(queryByLabelText('task.aria.delete')).not.toBeInTheDocument();
    });

    it('paints a due date red only once it has passed (#640)', () => {
        const dueColorFor = (dueDate: string) => {
            const { getByText, unmount } = render(
                <LanguageProvider>
                    <TaskItemDisplay
                        task={{ ...baseTask, status: 'next', dueDate }}
                        language="en"
                        selectionMode={false}
                        isViewOpen={false}
                        actions={{
                            onToggleView: vi.fn(),
                            onEdit: vi.fn(),
                            onDelete: vi.fn(),
                            onDuplicate: vi.fn(),
                            onStatusChange: vi.fn(),
                            openAttachment: vi.fn(),
                        }}
                        visibleAttachments={[]}
                        recurrenceRule=""
                        recurrenceStrategy="strict"
                        prioritiesEnabled={false}
                        timeEstimatesEnabled={false}
                        isStagnant={false}
                        showQuickDone={false}
                        readOnly={false}
                        t={(key: string) => key}
                    />
                </LanguageProvider>
            );
            const label = safeFormatDate(dueDate, hasTimeComponent(dueDate) ? 'Pp' : 'P');

            const className = getByText(label).closest('.metadata-badge')?.className ?? '';
            unmount();
            return className;
        };

        const hour = 60 * 60 * 1000;
        const overdue = dueColorFor(new Date(Date.now() - hour).toISOString());

        const urgent = dueColorFor(new Date(Date.now() + (6 * hour)).toISOString());
        const upcoming = dueColorFor(new Date(Date.now() + (48 * hour)).toISOString());
        const later = dueColorFor(new Date(Date.now() + (30 * 24 * hour)).toISOString());

        expect(overdue).toContain('text-destructive');
        expect(urgent).toContain('text-warning');
        expect(urgent).not.toContain('text-destructive');
        expect(upcoming).toContain('text-warning');
        expect(later).toContain('text-muted-foreground');
    });

    describe('priority strip', () => {
        const renderRow = (
            task: Task,
            prioritiesEnabled: boolean,
            compactMetaEnabled = true,
        ) => {
            const { container, unmount } = render(
                <LanguageProvider>
                    <TaskItemDisplay
                        task={task}
                        language="en"
                        selectionMode={false}
                        isViewOpen={false}
                        actions={{
                            onToggleView: vi.fn(),
                            onEdit: vi.fn(),
                            onDelete: vi.fn(),
                            onDuplicate: vi.fn(),
                            onStatusChange: vi.fn(),
                            openAttachment: vi.fn(),
                        }}
                        visibleAttachments={[]}
                        recurrenceRule=""
                        recurrenceStrategy="strict"
                        prioritiesEnabled={prioritiesEnabled}
                        compactMetaEnabled={compactMetaEnabled}
                        timeEstimatesEnabled={false}
                        isStagnant={false}
                        showQuickDone={false}
                        readOnly={false}
                        t={(key: string) => key}
                    />
                </LanguageProvider>
            );
            const strip = container.querySelector<HTMLElement>('[data-priority-strip]');
            const titleToggle = container.querySelector<HTMLElement>('[data-task-view-toggle]');
            const result = {
                strip: strip && {
                    priority: strip.dataset.priorityStrip,
                    background: strip.style.backgroundColor,
                    className: strip.className,
                    ariaHidden: strip.getAttribute('aria-hidden'),
                    role: strip.getAttribute('role'),
                },
                titleToggleLabel: titleToggle?.getAttribute('aria-label'),
            };
            unmount();
            return result;
        };
        const renderStrip = (task: Task, prioritiesEnabled: boolean) => (
            renderRow(task, prioritiesEnabled).strip
        );

        it('paints one strip per priority', () => {
            expect(renderStrip({ ...baseTask, priority: 'urgent' }, true)).toMatchObject({
                priority: 'urgent',
                background: 'rgb(220, 38, 38)',
            });
            expect(renderStrip({ ...baseTask, priority: 'high' }, true)?.background).toBe('rgb(249, 115, 22)');
            expect(renderStrip({ ...baseTask, priority: 'medium' }, true)?.background).toBe('rgb(202, 138, 4)');
            expect(renderStrip({ ...baseTask, priority: 'low' }, true)?.background).toBe('rgb(59, 130, 246)');
        });

        it('sits out of flow on the leading edge so priority-less rows do not shift', () => {
            const strip = renderStrip({ ...baseTask, priority: 'high' }, true);
            expect(strip?.className).toContain('absolute');
            expect(strip?.className).toContain('-start-1.5');
        });


        it('is decorative: aria-hidden with no role', () => {
            const strip = renderStrip({ ...baseTask, priority: 'urgent' }, true);
            expect(strip?.ariaHidden).toBe('true');
            expect(strip?.role).toBeNull();
        });

        it('includes localized priority text in the collapsed row name when compact metadata is hidden', () => {
            expect(renderRow({ ...baseTask, priority: 'urgent' }, true, false).titleToggleLabel)
                .toContain('Priority: priority.urgent');
        });

        it('omits priority from the collapsed row name when the feature is disabled', () => {
            expect(renderRow({ ...baseTask, priority: 'urgent' }, false, false).titleToggleLabel)
                .not.toContain('priority.urgent');
        });

        it('renders no strip when the priorities feature is off or the task has none', () => {
            expect(renderStrip({ ...baseTask, priority: 'urgent' }, false)).toBeNull();
            expect(renderStrip(baseTask, true)).toBeNull();
        });


        it('keeps the priority color on a completed task', () => {
            expect(renderStrip({ ...baseTask, status: 'done', priority: 'low' }, true)?.background)
                .toBe('rgb(59, 130, 246)');
        });
    });

    it('keeps task age grey at every age on Inbox, Next and Someday, like the phones (#1302)', () => {
        const dayMs = 24 * 60 * 60 * 1000;
        for (const status of ['inbox', 'next', 'someday'] as const) {
            for (const ageDays of [2, 10, 20, 40]) {
                const createdAt = new Date(Date.now() - (ageDays * dayMs)).toISOString();
                const label = getTaskAgeLabel(createdAt)!;
                const view = render(clockRow({ ...baseTask, status, createdAt }, true));
                const badge = view.getByText(label).closest('.metadata-badge');
                expect(badge).toHaveClass('metadata-badge--info', 'text-muted-foreground');
                expect(badge).not.toHaveClass(
                    'metadata-badge--age',
                    'metadata-badge--age-fresh',
                    'metadata-badge--age-aging',
                    'metadata-badge--age-stale',
                    'metadata-badge--age-very-stale',
                );
                view.unmount();
            }
        }

        const activeAgeLabel = getTaskAgeLabel(baseTask.createdAt)!;
        const waiting = render(clockRow({ ...baseTask, status: 'waiting' }, true));
        expect(waiting.queryByText(activeAgeLabel)).not.toBeInTheDocument();
        expect(waiting.getByText(/^Waiting since /)).toBeInTheDocument();
        waiting.unmount();

        for (const status of ['reference', 'done', 'archived'] as const) {
            const view = render(clockRow({
                ...baseTask,
                status,
                completedAt: status === 'reference' ? undefined : '2026-01-02T10:00:00.000Z',
            }, true));
            expect(view.queryByText(activeAgeLabel)).not.toBeInTheDocument();
            view.unmount();
        }
    });

    it.each([false, true])('shows checklist progress count once on closed rows when compact metadata is %s', (compactMetaEnabled) => {
        const checklistTask: Task = {
            ...baseTask,
            status: 'next',
            checklist: [
                { id: 'item-1', title: 'First item', isCompleted: true },
                { id: 'item-2', title: 'Second item', isCompleted: false },
            ],
        };
        const renderClosedRow = (task: Task) => render(
            <LanguageProvider>
                <TaskItemDisplay
                    task={task}
                    language="en"
                    selectionMode={false}
                    isViewOpen={false}
                    actions={{
                        onToggleView: vi.fn(),
                        onEdit: vi.fn(),
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange: vi.fn(),
                        openAttachment: vi.fn(),
                    }}
                    visibleAttachments={[]}
                    recurrenceRule=""
                    recurrenceStrategy="strict"
                    prioritiesEnabled={false}
                    compactMetaEnabled={compactMetaEnabled}
                    timeEstimatesEnabled={false}
                    isStagnant={false}
                    showQuickDone={false}
                    readOnly={false}
                    t={(key: string) => key}
                />
            </LanguageProvider>
        );

        const withChecklist = renderClosedRow(checklistTask);
        const badges = withChecklist.getAllByLabelText('checklist.progress: 1/2');
        expect(badges).toHaveLength(1);
        expect(badges[0]).toHaveClass('metadata-badge', 'metadata-badge--info');
        expect(withChecklist.getAllByText('1/2')).toHaveLength(1);
        withChecklist.unmount();

        const emptyChecklist = renderClosedRow({ ...checklistTask, checklist: [] });
        expect(emptyChecklist.queryByLabelText(/checklist\.progress/)).not.toBeInTheDocument();
        emptyChecklist.unmount();

        const referenceChecklist = renderClosedRow({ ...checklistTask, status: 'reference' });
        expect(referenceChecklist.queryByText('1/2')).not.toBeInTheDocument();
        referenceChecklist.unmount();
    });

    it('adds trimmed inline checklist items on Enter, keeps focus, ignores IME composing, and blurs on Escape (#1302)', () => {
        const onAddChecklistItem = vi.fn();
        const onToggleView = vi.fn();
        const onToggleSelect = vi.fn();
        const checklistTask: Task = {
            ...baseTask,
            status: 'next',
            checklist: [{ id: 'item-1', title: 'Pack charger', isCompleted: false }],
        };
        const { getByRole } = render(
            <LanguageProvider>
                <TaskItemDisplay
                    task={checklistTask}
                    language="en"
                    selectionMode={false}
                    isViewOpen
                    actions={{
                        onToggleSelect,
                        onToggleView,
                        onEdit: vi.fn(),
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange: vi.fn(),
                        openAttachment: vi.fn(),
                        onToggleChecklistItem: vi.fn(),
                        onAddChecklistItem,
                        onDeleteChecklistItem: vi.fn(),
                    }}
                    visibleAttachments={[]}
                    recurrenceRule=""
                    recurrenceStrategy="strict"
                    prioritiesEnabled={false}
                    timeEstimatesEnabled={false}
                    isStagnant={false}
                    showQuickDone={false}
                    readOnly={false}
                    t={(key: string) => key}
                />
            </LanguageProvider>
        );

        const input = getByRole('textbox', { name: 'Add Item' }) as HTMLInputElement;
        fireEvent.pointerDown(input);
        fireEvent.click(input);
        input.focus();
        expect(onToggleView).not.toHaveBeenCalled();
        expect(onToggleSelect).not.toHaveBeenCalled();

        fireEvent.change(input, { target: { value: '   ' } });
        fireEvent.keyDown(input, { key: 'Enter' });
        expect(onAddChecklistItem).not.toHaveBeenCalled();

        fireEvent.change(input, { target: { value: '  Buy milk  ' } });
        fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
        expect(onAddChecklistItem).not.toHaveBeenCalled();

        fireEvent.keyDown(input, { key: 'Enter' });
        expect(onAddChecklistItem).toHaveBeenCalledTimes(1);
        expect(onAddChecklistItem).toHaveBeenCalledWith('Buy milk');
        expect(input.value).toBe('');
        expect(document.activeElement).toBe(input);

        fireEvent.keyDown(input, { key: 'Escape' });
        expect(document.activeElement).not.toBe(input);
    });

    it('deletes the clicked checklist item by id and keeps the add field after clearing the last item (#1302, #1692)', () => {
        const onDeleteChecklistItem = vi.fn();
        const onToggleChecklistItem = vi.fn();
        const onToggleView = vi.fn();
        const taskWithTwo: Task = {
            ...baseTask,
            status: 'next',
            checklist: [
                { id: 'item-1', title: 'First step', isCompleted: false },
                { id: 'item-2', title: 'Second step', isCompleted: false },
            ],
        };
        const renderRow = (task: Task, isViewOpen = true, offersChecklistAdd = true) => (
            <LanguageProvider>
                <TaskItemDisplay
                    task={task}
                    language="en"
                    selectionMode={false}
                    isViewOpen={isViewOpen}
                    offersChecklistAdd={offersChecklistAdd}
                    actions={{
                        onToggleView,
                        onEdit: vi.fn(),
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange: vi.fn(),
                        openAttachment: vi.fn(),
                        onToggleChecklistItem,
                        onAddChecklistItem: vi.fn(),
                        onDeleteChecklistItem,
                    }}
                    visibleAttachments={[]}
                    recurrenceRule=""
                    recurrenceStrategy="strict"
                    prioritiesEnabled={false}
                    timeEstimatesEnabled={false}
                    isStagnant={false}
                    showQuickDone={false}
                    readOnly={false}
                    t={(key: string) => key}
                />
            </LanguageProvider>
        );

        const view = render(renderRow(taskWithTwo, true));
        fireEvent.click(view.getByRole('button', { name: 'Delete: Second step' }));
        expect(onDeleteChecklistItem).toHaveBeenCalledWith('item-2');
        expect(onToggleChecklistItem).not.toHaveBeenCalled();
        expect(onToggleView).not.toHaveBeenCalled();

        const taskWithOne: Task = { ...baseTask, status: 'next', checklist: [taskWithTwo.checklist![0]] };
        view.rerender(renderRow(taskWithOne, true));
        fireEvent.click(view.getByRole('button', { name: 'Delete: First step' }));
        expect(onDeleteChecklistItem).toHaveBeenCalledWith('item-1');

        const taskWithNone: Task = { ...baseTask, status: 'next', checklist: [] };
        view.rerender(renderRow(taskWithNone, true));
        expect(view.getByRole('textbox', { name: 'Add Item' })).toBeInTheDocument();

        view.rerender(renderRow(taskWithNone, false));
        expect(view.queryByRole('textbox', { name: 'Add Item' })).not.toBeInTheDocument();
        view.rerender(renderRow(taskWithNone, true));
        expect(view.getByRole('textbox', { name: 'Add Item' })).toBeInTheDocument();

        view.rerender(renderRow(taskWithNone, true, false));
        expect(view.queryByRole('textbox', { name: 'Add Item' })).not.toBeInTheDocument();
        view.rerender(renderRow(taskWithOne, true, false));
        expect(view.getByRole('textbox', { name: 'Add Item' })).toBeInTheDocument();
    });

    it('hides inline checklist add and delete controls when readOnly is true (#1302)', () => {
        const checklistTask: Task = {
            ...baseTask,
            status: 'next',
            checklist: [{ id: 'item-1', title: 'Read-only step', isCompleted: false }],
        };
        const { queryByRole } = render(
            <LanguageProvider>
                <TaskItemDisplay
                    task={checklistTask}
                    language="en"
                    selectionMode={false}
                    isViewOpen
                    actions={{
                        onToggleView: vi.fn(),
                        onEdit: vi.fn(),
                        onDelete: vi.fn(),
                        onDuplicate: vi.fn(),
                        onStatusChange: vi.fn(),
                        openAttachment: vi.fn(),
                        onToggleChecklistItem: vi.fn(),
                        onAddChecklistItem: vi.fn(),
                        onDeleteChecklistItem: vi.fn(),
                    }}
                    visibleAttachments={[]}
                    recurrenceRule=""
                    recurrenceStrategy="strict"
                    prioritiesEnabled={false}
                    timeEstimatesEnabled={false}
                    isStagnant={false}
                    showQuickDone={false}
                    readOnly
                    t={(key: string) => key}
                />
            </LanguageProvider>
        );

        expect(queryByRole('button', { name: /Delete/ })).not.toBeInTheDocument();
        expect(queryByRole('textbox', { name: 'Add Item' })).not.toBeInTheDocument();
    });
});
