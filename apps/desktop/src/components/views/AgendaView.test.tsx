import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { act, fireEvent, render, waitFor, within } from '@testing-library/react';
import { safeFormatDate, useTaskStore, type Project, type SavedFilter, type Task } from '@mindwtr/core';
import { LanguageProvider } from '../../contexts/language-context';
import { KeybindingProvider } from '../../contexts/keybinding-context';
import { AgendaView } from './AgendaView';
import { useUiStore } from '../../store/ui-store';
import { MINDWTR_NAVIGATE_EVENT } from '../../lib/navigation-events';
import { selectToolbarOption } from '../../test/toolbar-select';
import { expectScrolledEndGap } from '../../test/list-end-gap';
import { holdSyncSave } from '../../test/hold-sync-save';
import { expectMenuArrowKeys } from '../../test/menu-keyboard';


let capturedFocusDndProps: { onDragEnd?: (event: unknown) => void } = {};
vi.mock('@dnd-kit/core', () => ({
    DndContext: ({ children, onDragEnd }: { children: React.ReactNode; onDragEnd?: (event: unknown) => void }) => {
        capturedFocusDndProps = { onDragEnd };
        return <div>{children}</div>;
    },
    DragOverlay: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    PointerSensor: class {},
    KeyboardSensor: class {},
    closestCenter: () => null,
    pointerWithin: () => null,
    useDroppable: () => ({ setNodeRef: () => {}, isOver: false }),
    useDraggable: () => ({ attributes: {}, listeners: {}, setNodeRef: () => {}, setActivatorNodeRef: () => {}, isDragging: false }),
    useSensor: () => ({}),
    useSensors: () => [],
}));
vi.mock('@dnd-kit/sortable', () => ({
    SortableContext: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    verticalListSortingStrategy: {},
    sortableKeyboardCoordinates: () => ({}),
    arrayMove: <T,>(items: T[], from: number, to: number) => {
        const next = items.slice();
        const [moved] = next.splice(from, 1);
        next.splice(to, 0, moved);
        return next;
    },
    useSortable: () => ({
        attributes: {},
        listeners: {},
        setNodeRef: () => {},
        transform: null,
        transition: undefined,
        isDragging: false,
    }),
}));

const nowIso = '2026-02-28T12:00:00.000Z';
const focusViewStateStorageKey = 'mindwtr:view:focus:v1';

const focusedTask: Task = {
    id: 'focused-task',
    title: 'Focused task',
    status: 'next',
    isFocusedToday: true,
    checklist: [
        { id: 'item-1', title: 'Checklist item', isCompleted: false },
    ],
    tags: [],
    contexts: [],
    createdAt: nowIso,
    updatedAt: nowIso,
};

const renderAgenda = () => render(
    <LanguageProvider>
        <AgendaView />
    </LanguageProvider>
);

const renderAgendaWithKeyboard = () => render(
    <LanguageProvider>
        <KeybindingProvider currentView="agenda" onNavigate={() => undefined}>
            <AgendaView />
        </KeybindingProvider>
    </LanguageProvider>
);

const makeAgendaTask = (id: string, title: string, overrides: Partial<Task> = {}): Task => ({
    id,
    title,
    status: 'next',
    tags: [],
    contexts: [],
    createdAt: nowIso,
    updatedAt: nowIso,
    ...overrides,
});

const setAgendaTasks = (tasks: Task[]) => useTaskStore.setState({
    tasks,
    _allTasks: tasks,
    projects: [],
    _allProjects: [],
    areas: [],
    _allAreas: [],
    settings: {},
    highlightTaskId: null,
});

describe('AgendaView', () => {
    it('keeps contextual guidance and help controls off the main Focus page', () => {
        const { queryByRole, getByText } = renderAgenda();
        expect(getByText('Focused task')).toBeInTheDocument();
        expect(queryByRole('complementary', { name: 'Help: Focus' })).not.toBeInTheDocument();
        expect(queryByRole('button', { name: 'Help: Focus' })).not.toBeInTheDocument();
    });

    beforeEach(() => {
        window.localStorage.removeItem(focusViewStateStorageKey);
        useTaskStore.setState({
            tasks: [focusedTask],
            _allTasks: [focusedTask],
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: {},
            error: null,
            highlightTaskId: null,
        });
        useUiStore.setState({
            listOptions: {
                showDetails: false,
                focusGroupBy: 'none', inboxGroupBy: 'none', nextGroupBy: 'none',
                waitingGroupBy: 'none', somedayGroupBy: 'none',
                referenceGroupBy: 'area', doneGroupBy: 'none', archivedGroupBy: 'none',
            },
            expandedTaskIds: {},
            projectView: { selectedProjectId: null },
        });
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('shows a starred task even when its project is not active (counted slot must be visible)', () => {


        const somedayProject = {
            id: 'proj-someday',
            title: 'Parked project',
            status: 'someday',
            order: 0,
            tagIds: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        } as unknown as Project;
        const parkedStarred: Task = {
            ...focusedTask,
            id: 'parked-starred',
            title: 'Starred inside parked project',
            checklist: undefined,
            projectId: 'proj-someday',
        };
        useTaskStore.setState({
            tasks: [focusedTask, parkedStarred],
            _allTasks: [focusedTask, parkedStarred],
            projects: [somedayProject],
            _allProjects: [somedayProject],
        });

        const { getByText } = renderAgenda();

        expect(getByText('Starred inside parked project')).toBeInTheDocument();
    });

    it('shows a starred task whose start time is later today', () => {
        vi.useFakeTimers({ now: new Date(nowIso), toFake: ['Date'] });
        const laterToday: Task = {
            ...focusedTask,
            id: 'later-today-starred',
            title: 'Starred starting tonight',
            checklist: undefined,
            startTime: '2026-02-28T22:00:00.000Z',
        };
        useTaskStore.setState({
            tasks: [focusedTask, laterToday],
            _allTasks: [focusedTask, laterToday],
        });

        const { getByText } = renderAgenda();

        expect(getByText('Starred starting tonight')).toBeInTheDocument();
    });

    it('groups Today and Next Actions into Eisenhower matrix quadrants by priority above Review Due (#1179)', () => {
        vi.useFakeTimers({ now: new Date(nowIso), toFake: ['Date'] });
        const make = (id: string, fields: Partial<Task>): Task => ({
            id, title: id, status: 'next', contexts: [], tags: [], createdAt: nowIso, updatedAt: nowIso, ...fields,
        });
        const tasks = [
            make('urgent-next', { priority: 'urgent' }),
            make('plain-overdue', { dueDate: '2026-02-20' }),
            make('low-today', { priority: 'low', dueDate: '2026-02-28' }),
            make('waiting-due', { status: 'waiting', dueDate: '2026-02-28' }),
        ];
        useTaskStore.setState({ tasks, _allTasks: tasks, settings: { gtd: { focusGroupBy: 'matrix' }, features: { matrix: true } } });

        const { container, getByRole, getByTestId, queryByText } = renderAgenda();

        expect(getByRole('combobox', { name: 'Group' })).toHaveTextContent('Eisenhower matrix');
        expect(container.querySelector('#agenda-section-schedule')).toBeNull();
        const grid = getByTestId('focus-matrix-grid');
        const idsIn = (quadrant: string) => Array.from(getByTestId(`focus-matrix-quadrant-${quadrant}`).querySelectorAll<HTMLElement>('[data-task-id]'))
            .map((element) => element.dataset.taskId);
        expect(idsIn('importantUrgent')).toEqual(['urgent-next']);
        expect(idsIn('urgentNotImportant')).toEqual(['plain-overdue']);
        expect(idsIn('neither')).toEqual(['low-today']);
        expect(within(getByTestId('focus-matrix-quadrant-importantUrgent')).getByText('Do these first.')).toBeInTheDocument();
        expect(within(getByTestId('focus-matrix-quadrant-neither')).getAllByText('Neither').length).toBeGreaterThan(0);
        expect(getByTestId('focus-matrix-empty-importantNotUrgent')).toHaveTextContent('Plan a time for these.');
        expect(getByTestId('focus-matrix-empty-importantNotUrgent')).toHaveTextContent('Drag a task here, or set its priority to this quadrant.');
        const rowLabels = (quadrant: string) => Array.from(getByTestId(`focus-matrix-quadrant-${quadrant}`).querySelectorAll<HTMLElement>('[aria-expanded][aria-label]'))
            .map((element) => element.getAttribute('aria-label') ?? '');
        expect(rowLabels('importantUrgent').join()).toContain('Priority: Important and urgent');
        expect(rowLabels('neither').join()).toContain('Priority: Neither');
        expect([...rowLabels('importantUrgent'), ...rowLabels('neither')].join()).not.toMatch(/Priority: (Urgent|Low)\b/);
        expect(within(grid).getAllByRole('button', { name: 'Move to another quadrant' }).length).toBe(3);
        const reviewDue = queryByText('Review Due');
        expect(reviewDue).not.toBeNull();
        expect(grid.compareDocumentPosition(reviewDue as Node) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(within(grid).queryByText('waiting-due')).toBeNull();
    });

    it('writes only the priority when a task is dropped on another quadrant (#1179)', async () => {
        vi.useFakeTimers({ now: new Date(nowIso), toFake: ['Date'] });
        const overdue: Task = { id: 'plain-overdue', title: 'plain-overdue', status: 'next', contexts: [], tags: [], dueDate: '2026-02-20',
            startTime: '2026-02-19T09:00:00.000Z', createdAt: nowIso, updatedAt: nowIso };
        useTaskStore.setState({ tasks: [overdue], _allTasks: [overdue], settings: { gtd: { focusGroupBy: 'matrix' }, features: { matrix: true } } });
        const updateTask = vi.fn().mockResolvedValue({ success: true });
        const originalUpdateTask = useTaskStore.getState().updateTask;
        useTaskStore.setState({ updateTask } as never);
        onTestFinished(() => useTaskStore.setState({ updateTask: originalUpdateTask }));
        renderAgenda();
        const drop = (over: string | null) => act(() => {
            capturedFocusDndProps.onDragEnd?.({ active: { id: 'plain-overdue' }, over: over ? { id: over } : null });
        });
        drop('matrix:urgentNotImportant');
        drop(null);
        expect(updateTask).not.toHaveBeenCalled();
        drop('matrix:importantNotUrgent');
        expect(updateTask).toHaveBeenLastCalledWith('plain-overdue', { priority: 'high' });
        drop('matrix:neither');
        expect(updateTask).toHaveBeenLastCalledWith('plain-overdue', { priority: 'low' });
        expect(updateTask).toHaveBeenCalledTimes(2);
    });

    it.each([
        ['the Eisenhower matrix switch is off', {}],
        ['Priorities is off', { priorities: false, matrix: true }],
    ])('drops the matrix grouping while %s', (_label, features) => {
        const plain: Task = { ...focusedTask, id: 'plain', title: 'Plain task', isFocusedToday: false, checklist: undefined, priority: 'urgent' };
        useTaskStore.setState({
            tasks: [plain], _allTasks: [plain],
            settings: { gtd: { focusGroupBy: 'matrix' }, features },
        });

        const { getByRole, queryByTestId, getByText, queryByText } = renderAgenda();

        expect(queryByTestId('focus-matrix-grid')).toBeNull();
        expect(getByText('Plain task')).toBeInTheDocument();
        expect(getByRole('combobox', { name: 'Group' })).not.toHaveTextContent('Eisenhower matrix');
        expect(queryByText('Important and urgent')).toBeNull();
    });

    it('keeps the focus cap disabled when search hides every starred task', () => {
        const hiddenFocused = Array.from({ length: 5 }, (_, index): Task => ({
            ...focusedTask,
            id: `hidden-focused-${index}`,
            title: `Hidden focus ${index}`,
            checklist: undefined,
        }));
        const visibleCandidate: Task = {
            ...focusedTask,
            id: 'visible-candidate',
            title: 'Visible candidate',
            checklist: undefined,
            isFocusedToday: false,
        };
        const tasks = [...hiddenFocused, visibleCandidate];
        useTaskStore.setState({
            tasks,
            _allTasks: tasks,
            settings: { gtd: { focusTaskLimit: 5 } },
        });

        const { getByPlaceholderText, getByRole } = renderAgenda();
        fireEvent.click(getByRole('button', { name: /^Filters$/i }));
        fireEvent.change(getByPlaceholderText('Search task titles'), { target: { value: 'Visible candidate' } });

        expect(getByRole('button', { name: 'Max 5 focus item(s)' })).toBeDisabled();
    });

    it('ends the page with the shared end gap on its scrolled content (#977)', () => {
        const { container } = renderAgenda();
        expectScrolledEndGap(container);
    });

    it('keeps focus task details open when checklist items are toggled', async () => {
        const { getByRole, getByText } = renderAgenda();

        fireEvent.click(getByRole('button', { name: /toggle task details/i }));
        const checklistItem = getByText('Checklist item');
        expect(checklistItem).toBeInTheDocument();

        fireEvent.click(checklistItem);

        expect(getByText('Checklist item')).toBeInTheDocument();
    });

    it('drops the starred tint inside Todays Focus while keeping each row star and the tint in other Focus sections (#1689)', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(nowIso));
        setAgendaTasks([
            makeAgendaTask('star-1', 'First starred', { isFocusedToday: true }),
            makeAgendaTask('star-2', 'Second starred', { isFocusedToday: true }),
            makeAgendaTask('starred-later', 'Starred for later', { isFocusedToday: true, startTime: '2026-03-03' }),
            makeAgendaTask('plain-next', 'Plain next action'),
        ]);
        const { getByRole, getByTestId, getByText } = renderAgenda();

        const focusSection = getByTestId('todays-focus-section');
        expect(focusSection.querySelectorAll('[data-focus-row]')).toHaveLength(0);
        expect(focusSection.querySelectorAll('[data-task-id]')).toHaveLength(2);
        expect(getByText('First starred').closest('[data-focus-row]')).toBeNull();
        expect(getByText('Second starred').closest('[data-focus-row]')).toBeNull();
        expect(getByText('First starred').closest('[data-task-id]')?.querySelector('button[aria-label="Remove from focus"]')).not.toBeNull();
        expect(getByText('Starred for later').closest('[data-focus-row]')).not.toBeNull();
        expect(getByText('Plain next action').closest('[data-focus-row]')).toBeNull();

        fireEvent.click(getByRole('button', { name: 'Select' }));
        expect(getByTestId('todays-focus-section').querySelectorAll('[data-focus-row]')).toHaveLength(0);
    });

    it('keeps tasks completed in Focus in their sections, checked and dimmed, until Focus is left (#1302)', async () => {
        setAgendaTasks([
            makeAgendaTask('star-1', 'First starred', { isFocusedToday: true }),
            makeAgendaTask('star-2', 'Second starred', { isFocusedToday: true }),
            makeAgendaTask('plain-next', 'Plain next action'),
        ]);
        const view = renderAgenda();
        const rowOf = (title: string) => view.getByText(title).closest<HTMLElement>('[data-task-id]')!;

        fireEvent.click(rowOf('First starred').querySelector('[data-task-complete]')!);
        fireEvent.click(rowOf('Plain next action').querySelector('[data-task-complete]')!);
        await waitFor(() => expect(rowOf('First starred').dataset.recentlyCompleted).toBe('true'));
        await waitFor(() => expect(rowOf('Plain next action').dataset.recentlyCompleted).toBe('true'));
        expect(useTaskStore.getState()._tasksById.get('star-1')?.status).toBe('done');

        const focusRows = [...view.getByTestId('todays-focus-section').querySelectorAll<HTMLElement>('[data-task-id]')];
        expect(focusRows.map((row) => row.dataset.taskId)).toEqual(['star-1', 'star-2']);

        view.unmount();
        const back = renderAgenda();
        expect(back.queryByText('First starred')).toBeNull();
        expect(back.queryByText('Plain next action')).toBeNull();
        expect(back.getByText('Second starred')).toBeInTheDocument();
    });

    it('completes down Focus with repeated x presses and keeps each row (#1302)', async () => {
        setAgendaTasks([
            makeAgendaTask('star-1', 'First starred', { isFocusedToday: true }),
            makeAgendaTask('star-2', 'Second starred', { isFocusedToday: true }),
            makeAgendaTask('plain-next', 'Plain next action'),
        ]);
        const view = renderAgendaWithKeyboard();
        const status = (id: string) => useTaskStore.getState()._tasksById.get(id)?.status;
        fireEvent.keyDown(window, { key: 'x' });
        await waitFor(() => expect(status('star-1')).toBe('done'));
        await waitFor(() => expect(view.getByText('First starred').closest('[data-task-id]')).toHaveAttribute('data-recently-completed', 'true'));
        fireEvent.keyDown(window, { key: 'x' });
        await waitFor(() => expect(status('star-2')).toBe('done'));
        expect(status('star-1')).toBe('done');
        expect(status('plain-next')).toBe('next');
    });

    it('keeps the starred highlight on a starred task that shows in another Focus section (#1302)', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(nowIso));
        setAgendaTasks([
            makeAgendaTask('starred-later', 'Starred for later', { isFocusedToday: true, startTime: '2026-03-03' }),
            makeAgendaTask('plain-later', 'Plain for later', { startTime: '2026-03-03' }),
        ]);
        const { getByText } = renderAgenda();

        expect(getByText('Starred for later').closest('[data-focus-row]')).not.toBeNull();
        expect(getByText('Plain for later').closest('[data-focus-row]')).toBeNull();
    });

    it('uses a neutral surface for today focus in dark mode', () => {
        const { getByTestId } = renderAgenda();

        const sectionClassName = getByTestId('todays-focus-section').className;
        expect(sectionClassName).toContain('bg-card/70');
        expect(sectionClassName).toContain('border-l-[hsl(var(--focus-star))]');
        expect(sectionClassName).not.toContain('dark:from-yellow');
        expect(sectionClassName).not.toContain('dark:to-amber');
    });

    it('folds overdue tasks without hiding tasks due today', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(nowIso));
        setAgendaTasks([
            makeAgendaTask('past', 'Past task', { dueDate: '2026-02-20' }),
            makeAgendaTask('due', 'Due today task', { dueDate: '2026-02-28' }),
        ]);
        const { getByRole, getByText, queryByText } = renderAgenda();
        const toggle = getByRole('button', { name: /Overdue.*1/ });
        expect(getByText('Past task')).toBeInTheDocument();
        fireEvent.click(toggle);
        expect(toggle).toHaveAttribute('aria-expanded', 'false');
        expect(queryByText('Past task')).not.toBeInTheDocument();
        expect(getByText('Due today task')).toBeInTheDocument();
        fireEvent.click(toggle);
        expect(getByText('Past task')).toBeInTheDocument();
    });

    it('keeps Today and Review Due open on Focus only while they hold overdue or due-today work (#1302)', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(nowIso));
        setAgendaTasks([
            makeAgendaTask('starred', 'Starred task', { isFocusedToday: true }),
            makeAgendaTask('overdue-task', 'Overdue task', { dueDate: '2026-02-20' }),
            makeAgendaTask('review-due-today', 'Review due today', { status: 'waiting', reviewAt: '2026-02-27T09:00:00.000Z', dueDate: '2026-02-28' }),
            makeAgendaTask('next-task', 'Next task'),
        ]);
        const { getByRole, getByText, queryByText } = renderAgenda();

        fireEvent.click(getByRole('button', { name: 'Focus only' }));

        expect(getByRole('button', { name: /Today\s*\(1\)/ })).toHaveAttribute('aria-expanded', 'true');
        expect(getByRole('button', { name: /Review Due\s*\(1\)/ })).toHaveAttribute('aria-expanded', 'true');
        expect(getByRole('button', { name: /Next Actions\s*\(1\)/ })).toHaveAttribute('aria-expanded', 'false');
        expect(getByText('Overdue task')).toBeInTheDocument();
        expect(getByText('Review due today')).toBeInTheDocument();
        expect(queryByText('Next task')).not.toBeInTheDocument();

        fireEvent.click(getByRole('button', { name: 'Expand sections' }));
        expect(getByText('Next task')).toBeInTheDocument();
    });

    it('shows overdue work that came due after Focus only was saved, and lets the Today header still fold it (#1302)', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(nowIso));
        window.localStorage.setItem(focusViewStateStorageKey, JSON.stringify({
            expandedSections: { focus: true, schedule: false, reviewDue: false, nextActions: false, upcoming: false, reviewProjects: false },
            focusOnly: true,
        }));
        setAgendaTasks([
            makeAgendaTask('starred', 'Starred task', { isFocusedToday: true }),
            makeAgendaTask('overdue-task', 'Overdue task', { dueDate: '2026-02-20' }),
            makeAgendaTask('next-task', 'Next task'),
        ]);
        const { getByRole, getByText, queryByText } = renderAgenda();

        expect(getByRole('button', { name: /Today\s*\(1\)/ })).toHaveAttribute('aria-expanded', 'true');
        expect(getByText('Overdue task')).toBeInTheDocument();
        expect(queryByText('Next task')).not.toBeInTheDocument();

        fireEvent.click(getByRole('button', { name: /Today\s*\(1\)/ }));
        expect(getByRole('button', { name: /Today\s*\(1\)/ })).toHaveAttribute('aria-expanded', 'false');
        expect(getByRole('button', { name: /Next Actions\s*\(1\)/ })).toHaveAttribute('aria-expanded', 'false');
        expect(JSON.parse(window.localStorage.getItem(focusViewStateStorageKey) ?? '{}').focusOnly).toBe(false);
    });

    it('collapses populated non-focus sections while keeping Focus and every heading available', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(nowIso));
        const focusTasks = Array.from({ length: 4 }, (_, index) => makeAgendaTask(
            `focused-${index}`,
            `Focused task ${index + 1}`,
            { isFocusedToday: true },
        ));
        const tasks = [
            ...focusTasks,
            makeAgendaTask('today-task', 'Today task', { startTime: '2026-02-28' }),
            makeAgendaTask('review-task', 'Review task', {
                status: 'waiting',
                reviewAt: '2026-02-27T09:00:00.000Z',
            }),
            makeAgendaTask('next-task', 'Next task'),
            makeAgendaTask('upcoming-task', 'Upcoming task', { startTime: '2026-03-03' }),
        ];
        const reviewProject: Project = {
            id: 'review-project',
            title: 'Review project',
            status: 'active',
            color: '#3b82f6',
            order: 0,
            tagIds: [],
            reviewAt: '2026-02-27T09:00:00.000Z',
            createdAt: nowIso,
            updatedAt: nowIso,
        };
        useTaskStore.setState({
            tasks,
            _allTasks: tasks,
            projects: [reviewProject],
            _allProjects: [reviewProject],
            areas: [],
            _allAreas: [],
            settings: {},
            error: null,
            highlightTaskId: null,
        });
        const { getByRole, getByTestId, getByText, queryByText } = renderAgenda();

        fireEvent.click(getByRole('button', { name: 'Focus only' }));

        expect(getByTestId('todays-focus-section')).toBeInTheDocument();
        focusTasks.forEach((task) => expect(getByText(task.title)).toBeInTheDocument());
        expect(getByRole('button', { name: /Today\s*\(1\)/ })).toHaveAttribute('aria-expanded', 'false');
        expect(getByRole('button', { name: /Review Due\s*\(1\)/ })).toHaveAttribute('aria-expanded', 'false');
        expect(getByRole('button', { name: /Next Actions\s*\(1\)/ })).toHaveAttribute('aria-expanded', 'false');
        expect(getByRole('button', { name: /Upcoming · Next 7 Days\s*\(1\)/ })).toHaveAttribute('aria-expanded', 'false');
        expect(getByRole('button', { name: /Projects to review\s*\(1\)/ })).toHaveAttribute('aria-expanded', 'false');
        expect(queryByText('Today task')).not.toBeInTheDocument();
        expect(queryByText('Review task')).not.toBeInTheDocument();
        expect(queryByText('Next task')).not.toBeInTheDocument();
        expect(queryByText('Upcoming task')).not.toBeInTheDocument();
        expect(queryByText('Review project')).not.toBeInTheDocument();
        expect(getByRole('button', { name: 'Expand sections' })).toBeInTheDocument();
        expect(JSON.parse(window.localStorage.getItem(focusViewStateStorageKey) ?? '{}').expandedSections)
            .toEqual({ focus: true, schedule: false, reviewDue: false, nextActions: false, upcoming: false, reviewProjects: false });

        fireEvent.click(getByRole('button', { name: /Next Actions\s*\(1\)/ }));
        expect(getByText('Next task')).toBeInTheDocument();
        expect(getByRole('button', { name: 'Focus only' })).toBeInTheDocument();

        fireEvent.click(getByRole('button', { name: 'Focus only' }));
        expect(queryByText('Next task')).not.toBeInTheDocument();
    });

    it('persists folded sections and keeps no-focus content recoverable after remount', () => {
        const nextTask = makeAgendaTask('next-task', 'Next task');
        setAgendaTasks([nextTask]);

        const first = renderAgenda();
        fireEvent.click(first.getByRole('button', { name: 'Focus only' }));

        expect(first.getByRole('button', { name: /Next Actions\s*\(1\)/ })).toBeInTheDocument();
        expect(first.queryByText('Next task')).not.toBeInTheDocument();
        expect(first.queryByText('All clear')).not.toBeInTheDocument();
        first.unmount();

        const second = renderAgenda();
        expect(second.getByRole('button', { name: 'Expand sections' })).toBeInTheDocument();
        expect(second.queryByText('Next task')).not.toBeInTheDocument();

        fireEvent.click(second.getByRole('button', { name: 'Expand sections' }));
        expect(second.getByText('Next task')).toBeInTheDocument();
    });

    it('collapses expanded task details when page details are turned off', () => {
        const nextTask: Task = {
            id: 'next-action-task',
            title: 'Next action task',
            status: 'next',
            description: 'Expanded task note',
            tags: [],
            contexts: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };

        useTaskStore.setState({
            tasks: [nextTask],
            _allTasks: [nextTask],
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: {},
            highlightTaskId: null,
        });
        useUiStore.setState((state) => ({
            ...state,
            listOptions: {
                ...state.listOptions,
                showDetails: true,
            },
            expandedTaskIds: { 'next-action-task': true },
        }));

        const { getByRole, queryByText } = renderAgenda();

        expect(queryByText('Expanded task note')).toBeInTheDocument();

        fireEvent.click(getByRole('button', { name: /^hide details$/i }));

        expect(queryByText('Expanded task note')).not.toBeInTheDocument();
        expect(useUiStore.getState().listOptions.showDetails).toBe(false);
        expect(useUiStore.getState().expandedTaskIds).toEqual({});
    });

    it('keeps non-next tasks with start time today out of Today', () => {
        const now = new Date();
        const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9, 0, 0, 0).toISOString();
        const startTodayTask: Task = {
            id: 'start-today-task',
            title: 'Start today inbox task',
            status: 'inbox',
            startTime: startToday,
            tags: [],
            contexts: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };

        useTaskStore.setState({
            tasks: [startTodayTask],
            _allTasks: [startTodayTask],
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: {},
            highlightTaskId: null,
        });

        const { queryByRole, queryByText } = renderAgenda();

        expect(queryByRole('heading', { name: /today/i })).not.toBeInTheDocument();
        expect(queryByText('Start today inbox task')).not.toBeInTheDocument();
    });

    it('previews deferred and recurring tasks surfacing within a week under Upcoming (#1061)', () => {
        const now = new Date();
        const inThreeDays = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 3, 9, 0, 0, 0);
        const inTwelveDays = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 12, 9, 0, 0, 0);
        const deferredTask: Task = {
            id: 'deferred-task',
            title: 'Deferred prep task',
            status: 'next',
            startTime: inThreeDays.toISOString(),
            tags: [],
            contexts: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };
        const recurringTask: Task = {
            id: 'recurring-task',
            title: 'Weekly meeting task',
            status: 'next',
            dueDate: inThreeDays.toISOString(),
            recurrence: { rule: 'weekly' },
            tags: [],
            contexts: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };
        const farTask: Task = {
            id: 'far-task',
            title: 'Far away task',
            status: 'next',
            startTime: inTwelveDays.toISOString(),
            tags: [],
            contexts: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };

        useTaskStore.setState({
            tasks: [deferredTask, recurringTask, farTask],
            _allTasks: [deferredTask, recurringTask, farTask],
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: {},
            highlightTaskId: null,
        });

        const { getByText, queryByText } = renderAgenda();

        expect(getByText('Upcoming · Next 7 Days')).toBeInTheDocument();
        expect(getByText('Deferred prep task')).toBeInTheDocument();
        expect(getByText('Weekly meeting task')).toBeInTheDocument();
        expect(queryByText('Far away task')).not.toBeInTheDocument();
    });

    it('allows starring a future-start Upcoming task and shows when it appears', () => {
        const now = new Date();
        const inThreeDays = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 3, 9, 0, 0, 0);
        const deferredTask: Task = {
            id: 'deferred-task',
            title: 'Deferred prep task',
            status: 'next',
            startTime: inThreeDays.toISOString(),
            tags: [],
            contexts: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };
        const recurringTask: Task = {
            ...deferredTask, id: 'recurring-task', title: 'Recurring task',
            startTime: undefined,
            dueDate: new Date(now.getFullYear(), now.getMonth(), now.getDate() + 4, 9).toISOString(),
            recurrence: { rule: 'daily' },
        };

        useTaskStore.setState({
            tasks: [deferredTask, recurringTask],
            _allTasks: [deferredTask, recurringTask],
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: {},
            highlightTaskId: null,
        });

        const { getByText, getByLabelText } = renderAgenda();

        const upcomingSection = document.getElementById('agenda-section-upcoming');
        expect(upcomingSection).not.toBeNull();
        const star = getByLabelText('Add to today\'s focus');
        expect(upcomingSection).toContainElement(star);
        expect(star).not.toBeDisabled();
        expect(getByLabelText('This task is deferred; change its start date before focusing it.')).toBeDisabled();

        expect(upcomingSection).toContainElement(getByText(safeFormatDate(inThreeDays, 'P')));
    });

    it('shows a start-deferred upcoming date once, not as a duplicate appears-on chip', () => {
        const now = new Date();

        const inThreeDays = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 3);
        const dateOnlyStart = `${inThreeDays.getFullYear()}-${String(inThreeDays.getMonth() + 1).padStart(2, '0')}-${String(inThreeDays.getDate()).padStart(2, '0')}`;
        const deferredTask: Task = {
            id: 'deferred-task',
            title: 'Deferred prep task',
            status: 'next',
            startTime: dateOnlyStart,
            tags: [],
            contexts: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };

        useTaskStore.setState({
            tasks: [deferredTask],
            _allTasks: [deferredTask],
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: {},
            highlightTaskId: null,
        });

        useUiStore.setState((state) => ({
            listOptions: { ...state.listOptions, showDetails: true },
        }));

        const { getAllByText } = renderAgenda();

        const upcomingSection = document.getElementById('agenda-section-upcoming');
        expect(upcomingSection).not.toBeNull();


        expect(getAllByText(safeFormatDate(inThreeDays, 'EEEE'))).toHaveLength(1);
    });

    it('shows an empty state when active tasks do not produce agenda sections', () => {
        const inboxTask: Task = {
            id: 'inbox-task',
            title: 'Inbox only task',
            status: 'inbox',
            tags: [],
            contexts: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };

        useTaskStore.setState({
            tasks: [inboxTask],
            _allTasks: [inboxTask],
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: {},
            error: null,
            highlightTaskId: null,
        });

        const { getByText, queryByText } = renderAgenda();

        expect(getByText('All Clear!')).toBeInTheDocument();
        expect(getByText('Nothing to focus on right now. Star a task or give it a due date and it will show up here.')).toBeInTheDocument();
        expect(queryByText('Inbox only task')).not.toBeInTheDocument();
    });

    it('shows capture guidance in the empty state when there are no tasks at all', () => {
        useTaskStore.setState({
            tasks: [],
            _allTasks: [],
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: {},
            error: null,
            highlightTaskId: null,
        });

        const { getByText } = renderAgenda();

        expect(getByText('All Clear!')).toBeInTheDocument();
        expect(getByText('No tasks yet. Add whatever is on your mind to the Inbox and sort it out later.')).toBeInTheDocument();
    });

    it('does not show the saved-filter chip row when no Focus filters exist', () => {
        const { queryByRole } = renderAgenda();

        expect(queryByRole('button', { name: 'All' })).not.toBeInTheDocument();
        expect(queryByRole('button', { name: 'New saved filter' })).not.toBeInTheDocument();
    });

    it('keeps Focus filters collapsed until opened from the header', () => {
        const { getByRole, getByPlaceholderText, queryByPlaceholderText } = renderAgenda();

        expect(queryByPlaceholderText('Search task titles')).not.toBeInTheDocument();

        fireEvent.click(getByRole('button', { name: /^Filters$/i }));

        expect(getByPlaceholderText('Search task titles')).toBeInTheDocument();
    });

    it('does not let earlier non-Focus tasks hide the next task in a sequential project', () => {
        const project = {
            id: 'project-1',
            title: 'Sequential project',
            status: 'active' as const,
            isSequential: true,
            color: '#123456',
            order: 0,
            tagIds: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };
        const inboxBefore: Task = {
            id: 'inbox-before',
            title: 'Inbox before',
            status: 'inbox',
            projectId: project.id,
            order: 0,
            orderNum: 0,
            tags: [],
            contexts: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };
        const availableNext: Task = {
            id: 'available-next',
            title: 'Available next',
            status: 'next',
            projectId: project.id,
            order: 1,
            orderNum: 1,
            tags: [],
            contexts: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };

        useTaskStore.setState({
            tasks: [inboxBefore, availableNext],
            _allTasks: [inboxBefore, availableNext],
            projects: [project],
            _allProjects: [project],
            areas: [],
            _allAreas: [],
            settings: {},
            highlightTaskId: null,
        });

        const { getByRole, getByText, queryByText } = renderAgenda();

        expect(getByRole('heading', { name: /next actions/i })).toBeInTheDocument();
        expect(getByText('Available next')).toBeInTheDocument();
        expect(queryByText('Inbox before')).not.toBeInTheDocument();
    });

    it('shows next tasks with start time today in Today section (not Next Actions)', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 1, 28, 12, 0, 0, 0));
        const now = new Date();
        const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9, 0, 0, 0).toISOString();
        const startTodayNextTask: Task = {
            id: 'start-today-next-task',
            title: 'Start today next task',
            status: 'next',
            startTime: startToday,
            tags: [],
            contexts: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };

        useTaskStore.setState({
            tasks: [startTodayNextTask],
            _allTasks: [startTodayNextTask],
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: {},
            highlightTaskId: null,
        });

        const { getByRole, getByText, queryByRole } = renderAgenda();

        expect(getByRole('heading', { name: /today/i })).toBeInTheDocument();
        expect(getByText('Start today next task')).toBeInTheDocument();
        expect(queryByRole('heading', { name: /next actions/i })).not.toBeInTheDocument();
    });

    it('shows a next task with a timed start later today in Today, not Next Actions or Upcoming', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 1, 28, 12, 0, 0, 0));
        const laterToday: Task = {
            id: 'later-today-next',
            title: 'Later today next task',
            status: 'next',
            startTime: new Date(2026, 1, 28, 17, 0, 0, 0).toISOString(),
            tags: [],
            contexts: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };

        useTaskStore.setState({
            tasks: [laterToday],
            _allTasks: [laterToday],
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: {},
            highlightTaskId: null,
        });

        const { getByRole, getByText, queryByRole } = renderAgenda();

        expect(getByRole('heading', { name: /^today\s*\(1\)$/i })).toBeInTheDocument();
        expect(getByRole('heading', { name: /^later today$/i })).toBeInTheDocument();
        expect(document.getElementById('agenda-section-schedule')).toContainElement(getByText('Later today next task'));
        expect(queryByRole('heading', { name: /next actions/i })).not.toBeInTheDocument();
        expect(document.getElementById('agenda-section-upcoming')).toBeNull();
    });

    it('renders ready Today rows before the nested Later today group', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 1, 28, 12, 0, 0, 0));
        const readyToday = makeAgendaTask('ready-today', 'Ready today task', {
            dueDate: '2026-02-28',
        });
        const laterToday = makeAgendaTask('later-today', 'Later today task', {
            dueDate: '2026-02-27',
            startTime: new Date(2026, 1, 28, 17, 0, 0, 0).toISOString(),
        });
        setAgendaTasks([laterToday, readyToday]);

        const { getByRole, getByText } = renderAgenda();

        const readyRow = getByText('Ready today task');
        const laterHeading = getByRole('heading', { name: /^later today$/i });
        const laterRow = getByText('Later today task');
        expect(readyRow.compareDocumentPosition(laterHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(laterHeading.compareDocumentPosition(laterRow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(getByRole('heading', { name: /^today\s*\(2\)$/i })).toBeInTheDocument();
    });

    it('walks Today rows in displayed order before and after a later start arrives', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 1, 28, 12, 0, 0, 0));
        setAgendaTasks([
            makeAgendaTask('later-today', 'Later today task', {
                dueDate: new Date(2026, 1, 28, 18).toISOString(),
                startTime: new Date(2026, 1, 28, 17).toISOString(),
            }),
            makeAgendaTask('ready-today', 'Ready today task', {
                dueDate: new Date(2026, 1, 28, 20).toISOString(),
            }),
        ]);
        const { queryByRole } = renderAgendaWithKeyboard();
        const focusedTaskId = () => document.activeElement
            ?.closest<HTMLElement>('[data-task-id]')?.dataset.taskId;

        fireEvent.keyDown(window, { key: 'j' });
        expect(focusedTaskId()).toBe('later-today');
        fireEvent.keyDown(window, { key: 'k' });
        expect(focusedTaskId()).toBe('ready-today');

        act(() => { vi.advanceTimersByTime(5 * 60 * 60 * 1000 + 50); });
        expect(queryByRole('heading', { name: /^later today$/i })).not.toBeInTheDocument();
        fireEvent.keyDown(window, { key: 'j' });
        expect(focusedTaskId()).toBe('ready-today');
        fireEvent.keyDown(window, { key: 'k' });
        expect(focusedTaskId()).toBe('later-today');
    });

    it('does not render Later today when Today contains only ready and date-only rows', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 1, 28, 12, 0, 0, 0));
        const tasks = [
            makeAgendaTask('due-today', 'Due today task', { dueDate: '2026-02-28' }),
            makeAgendaTask('date-only-start', 'Date-only start task', { startTime: '2026-02-28' }),
        ];
        setAgendaTasks(tasks);

        const { getByRole, queryByRole } = renderAgenda();

        expect(getByRole('heading', { name: /^today\s*\(2\)$/i })).toBeInTheDocument();
        expect(queryByRole('heading', { name: /^later today$/i })).not.toBeInTheDocument();
    });

    it('shows the appears-at time on a pending Today row until its start time arrives, star enabled', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 1, 28, 12, 0, 0, 0));
        const laterToday: Task = {
            id: 'later-today-next',
            title: 'Later today next task',
            status: 'next',
            startTime: new Date(2026, 1, 28, 17, 0, 0, 0).toISOString(),
            tags: [],
            contexts: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };

        useTaskStore.setState({
            tasks: [laterToday],
            _allTasks: [laterToday],
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: {},
            highlightTaskId: null,
        });

        const { getAllByText, getByRole, getByText, getByLabelText, queryByRole, queryByText } = renderAgenda();

        const scheduleSection = document.getElementById('agenda-section-schedule');
        expect(scheduleSection).not.toBeNull();
        expect(getByRole('heading', { name: /^later today$/i })).toBeInTheDocument();
        const appearsAtLabel = safeFormatDate(new Date(2026, 1, 28, 17, 0, 0, 0), 'p');
        expect(scheduleSection).toContainElement(getByText(appearsAtLabel));


        const star = getByLabelText("Add to today's focus");
        expect(scheduleSection).toContainElement(star);
        expect(star).toBeEnabled();

        act(() => {
            vi.advanceTimersByTime(5 * 60 * 60 * 1000 + 50);
        });

        expect(queryByText(appearsAtLabel)).not.toBeInTheDocument();
        expect(queryByRole('heading', { name: /^later today$/i })).not.toBeInTheDocument();
        expect(getAllByText('Later today next task')).toHaveLength(1);
    });

    it('keeps a task due today with a start on another day in Upcoming only, not Today', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 1, 28, 12, 0, 0, 0));
        const now = new Date();
        const dueToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 18, 0, 0, 0).toISOString();
        const startTomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0, 0, 0).toISOString();
        const deferredDueTodayTask: Task = {
            id: 'due-today-start-tomorrow',
            title: 'Due today but starts tomorrow',
            status: 'next',
            dueDate: dueToday,
            startTime: startTomorrow,
            tags: [],
            contexts: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };

        useTaskStore.setState({
            tasks: [deferredDueTodayTask],
            _allTasks: [deferredDueTodayTask],
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: {},
            highlightTaskId: null,
        });

        const { getByText, queryByRole } = renderAgenda();

        const upcomingSection = document.getElementById('agenda-section-upcoming');
        expect(upcomingSection).not.toBeNull();
        expect(upcomingSection).toContainElement(getByText('Due today but starts tomorrow'));
        expect(document.getElementById('agenda-section-schedule')).toBeNull();
        expect(queryByRole('heading', { name: /^today$/i })).not.toBeInTheDocument();
    });

    it('always hides future-start next actions without a visibility control', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-02-28T12:00:00.000Z'));

        const futureStartTask: Task = {
            id: 'future-start-next-task',
            title: 'Future start next task',
            status: 'next',
            startTime: '2026-03-03T09:00:00.000Z',
            tags: [],
            contexts: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };

        useTaskStore.setState({
            tasks: [futureStartTask],
            _allTasks: [futureStartTask],
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: { appearance: { showFutureStarts: true } },
            highlightTaskId: null,
        });

        const { getByText, queryByRole, queryByText } = renderAgenda();


        const upcomingSection = document.getElementById('agenda-section-upcoming');
        expect(upcomingSection).not.toBeNull();
        expect(upcomingSection).toContainElement(getByText('Future start next task'));
        expect(queryByText(/hidden \(future start\)/)).not.toBeInTheDocument();
        expect(queryByRole('button', { name: /^(show|hide)$/i })).not.toBeInTheDocument();
    });

    it('refreshes date-sensitive sections at local midnight', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 2, 2, 23, 59, 59, 900));
        const futureStartTask: Task = {
            id: 'starts-tomorrow',
            title: 'Starts tomorrow',
            status: 'next',
            startTime: '2026-03-03',
            tags: [],
            contexts: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };
        useTaskStore.setState({
            tasks: [futureStartTask],
            _allTasks: [futureStartTask],
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: {},
            highlightTaskId: null,
        });

        const { getByText } = renderAgenda();

        expect(document.getElementById('agenda-section-upcoming')).toContainElement(getByText('Starts tomorrow'));

        act(() => {
            vi.advanceTimersByTime(200);
        });


        expect(getByText('Starts tomorrow')).toBeInTheDocument();
        expect(document.getElementById('agenda-section-upcoming')).toBeNull();
    });

    it('refreshes date-sensitive sections when the desktop becomes visible on a new day', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 2, 2, 10, 0, 0));
        const futureStartTask: Task = {
            id: 'starts-tomorrow',
            title: 'Starts tomorrow',
            status: 'next',
            startTime: '2026-03-03',
            tags: [],
            contexts: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };
        useTaskStore.setState({
            tasks: [futureStartTask],
            _allTasks: [futureStartTask],
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: {},
            highlightTaskId: null,
        });

        const { getByText } = renderAgenda();

        expect(document.getElementById('agenda-section-upcoming')).toContainElement(getByText('Starts tomorrow'));

        vi.setSystemTime(new Date(2026, 2, 3, 10, 0, 0));
        act(() => {
            document.dispatchEvent(new Event('visibilitychange'));
        });

        expect(getByText('Starts tomorrow')).toBeInTheDocument();
        expect(document.getElementById('agenda-section-upcoming')).toBeNull();
    });

    it('removes focused tasks immediately when a local edit makes them ineligible', async () => {
        useTaskStore.setState({
            tasks: [focusedTask],
            _allTasks: [focusedTask],
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: { deviceId: 'test-device' },
            error: null,
            highlightTaskId: null,
            lastDataChangeAt: 0,
        });

        const { getByText, queryByText } = renderAgenda();
        expect(getByText('Focused task')).toBeInTheDocument();

        await act(async () => {
            await useTaskStore.getState().updateTask('focused-task', {
                startTime: '2099-03-03T09:00:00.000Z',
            });
        });

        await waitFor(() => {
            expect(queryByText('Focused task')).not.toBeInTheDocument();
        });
    });

    it('does not show later sequential actions when the first action has a hidden future start', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-02-28T12:00:00.000Z'));

        const project = {
            id: 'project-1',
            title: 'Sequential project',
            status: 'active' as const,
            isSequential: true,
            color: '#123456',
            order: 0,
            tagIds: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };
        const futureFirst: Task = {
            id: 'future-first',
            title: 'Future first',
            status: 'next',
            projectId: project.id,
            order: 0,
            orderNum: 0,
            startTime: '2026-03-03T09:00:00.000Z',
            tags: [],
            contexts: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };
        const followingNext: Task = {
            id: 'following-next',
            title: 'Following next',
            status: 'next',
            projectId: project.id,
            order: 1,
            orderNum: 1,
            tags: [],
            contexts: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };

        useTaskStore.setState({
            tasks: [futureFirst, followingNext],
            _allTasks: [futureFirst, followingNext],
            projects: [project],
            _allProjects: [project],
            areas: [],
            _allAreas: [],
            settings: { appearance: { showFutureStarts: true } },
            highlightTaskId: null,
        });

        const { getByText, queryByText } = renderAgenda();


        expect(document.getElementById('agenda-section-upcoming')).toContainElement(getByText('Future first'));
        expect(queryByText('Following next')).not.toBeInTheDocument();
    });

    it('shows due-soon next actions before undated tasks and sinks far-future due tasks', () => {
        vi.useFakeTimers();
        const now = new Date('2026-02-28T12:00:00.000Z');
        vi.setSystemTime(now);

        const soonTask: Task = {
            id: 'soon-task',
            title: 'Soon task',
            status: 'next',
            dueDate: '2026-03-05T09:00:00.000Z',
            tags: [],
            contexts: [],
            createdAt: '2026-02-20T00:00:00.000Z',
            updatedAt: '2026-02-20T00:00:00.000Z',
        };
        const undatedTask: Task = {
            id: 'undated-task',
            title: 'Undated task',
            status: 'next',
            tags: [],
            contexts: [],
            createdAt: '2026-02-21T00:00:00.000Z',
            updatedAt: '2026-02-21T00:00:00.000Z',
        };
        const futureTask: Task = {
            id: 'future-task',
            title: 'Future task',
            status: 'next',
            dueDate: '2027-04-01T09:00:00.000Z',
            tags: [],
            contexts: [],
            createdAt: '2026-02-22T00:00:00.000Z',
            updatedAt: '2026-02-22T00:00:00.000Z',
        };

        useTaskStore.setState({
            tasks: [futureTask, undatedTask, soonTask],
            _allTasks: [futureTask, undatedTask, soonTask],
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: {},
            highlightTaskId: null,
        });

        const { container, getByRole } = renderAgenda();
        expect(getByRole('heading', { name: /next actions/i })).toBeInTheDocument();

        const soonRow = container.querySelector('[data-task-id="soon-task"]');
        const undatedRow = container.querySelector('[data-task-id="undated-task"]');
        const futureRow = container.querySelector('[data-task-id="future-task"]');

        expect(soonRow).toBeTruthy();
        expect(undatedRow).toBeTruthy();
        expect(futureRow).toBeTruthy();
        expect(soonRow!.compareDocumentPosition(undatedRow!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(undatedRow!.compareDocumentPosition(futureRow!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('surfaces one next action from a project due today before unrelated undated tasks', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-02-28T12:00:00.000Z'));

        const project: Project = {
            id: 'due-project',
            title: 'Due project',
            status: 'active',
            dueDate: '2026-02-28T17:00:00.000Z',
            color: '#123456',
            order: 0,
            tagIds: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };
        const unrelatedTask: Task = {
            id: 'unrelated-next',
            title: 'Unrelated next',
            status: 'next',
            tags: [],
            contexts: [],
            createdAt: '2026-02-20T00:00:00.000Z',
            updatedAt: '2026-02-20T00:00:00.000Z',
        };
        const projectSecond: Task = {
            id: 'project-second',
            title: 'Project second',
            status: 'next',
            projectId: project.id,
            order: 1,
            orderNum: 1,
            tags: [],
            contexts: [],
            createdAt: '2026-02-21T00:00:00.000Z',
            updatedAt: '2026-02-21T00:00:00.000Z',
        };
        const projectFirst: Task = {
            id: 'project-first',
            title: 'Project first',
            status: 'next',
            projectId: project.id,
            order: 0,
            orderNum: 0,
            tags: [],
            contexts: [],
            createdAt: '2026-02-22T00:00:00.000Z',
            updatedAt: '2026-02-22T00:00:00.000Z',
        };

        useTaskStore.setState({
            tasks: [unrelatedTask, projectSecond, projectFirst],
            _allTasks: [unrelatedTask, projectSecond, projectFirst],
            projects: [project],
            _allProjects: [project],
            areas: [],
            _allAreas: [],
            settings: {},
            highlightTaskId: null,
        });

        const { container, getByText } = renderAgenda();
        const firstRow = container.querySelector('[data-task-id="project-first"]');
        const unrelatedRow = container.querySelector('[data-task-id="unrelated-next"]');
        const secondRow = container.querySelector('[data-task-id="project-second"]');

        expect(firstRow).toBeTruthy();
        expect(unrelatedRow).toBeTruthy();
        expect(secondRow).toBeTruthy();
        expect(firstRow!.compareDocumentPosition(unrelatedRow!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(unrelatedRow!.compareDocumentPosition(secondRow!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(getByText('Project due today')).toBeInTheDocument();
        expect(projectFirst.dueDate).toBeUndefined();
    });

    it('keeps waiting tasks with review dates out of Today', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 1, 28, 12, 0, 0, 0));
        const now = new Date();
        const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9, 0, 0, 0).toISOString();
        const reviewDue = new Date(now.getTime() - 60_000).toISOString();
        const waitingTask: Task = {
            id: 'waiting-review-task',
            title: 'Waiting review task',
            status: 'waiting',
            startTime: startToday,
            reviewAt: reviewDue,
            tags: [],
            contexts: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };

        useTaskStore.setState({
            tasks: [waitingTask],
            _allTasks: [waitingTask],
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: {},
            highlightTaskId: null,
        });

        const { getAllByText, getByRole, queryByRole } = renderAgenda();

        expect(queryByRole('heading', { name: /today/i })).not.toBeInTheDocument();
        expect(getByRole('heading', { name: /review due/i })).toBeInTheDocument();
        expect(getAllByText('Waiting review task')).toHaveLength(1);
    });

    it('keeps Today’s Focus first and renders Review Due between Schedule and Next Actions', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(nowIso));
        const tasks = [
            focusedTask,
            makeAgendaTask('schedule-task', 'Schedule task', { dueDate: '2026-02-28' }),
            makeAgendaTask('review-task', 'Review task', {
                status: 'waiting',
                reviewAt: '2026-02-27T09:00:00.000Z',
            }),
            makeAgendaTask('next-task', 'Next task'),
        ];
        setAgendaTasks(tasks);

        renderAgenda();

        const focusSection = document.getElementById('agenda-section-focus');
        const scheduleSection = document.getElementById('agenda-section-schedule');
        const reviewSection = document.getElementById('agenda-section-reviewDue');
        const nextSection = document.getElementById('agenda-section-nextActions');
        expect(focusSection).not.toBeNull();
        expect(scheduleSection).not.toBeNull();
        expect(reviewSection).not.toBeNull();
        expect(nextSection).not.toBeNull();
        expect(focusSection!.compareDocumentPosition(scheduleSection!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(scheduleSection!.compareDocumentPosition(reviewSection!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(reviewSection!.compareDocumentPosition(nextSection!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('walks visible Focus tasks in rendered section order', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(nowIso));
        const tasks = [
            makeAgendaTask('schedule-task', 'Schedule task', { dueDate: '2026-02-28' }),
            makeAgendaTask('review-task', 'Review task', {
                status: 'waiting',
                reviewAt: '2026-02-27T09:00:00.000Z',
            }),
            makeAgendaTask('next-task', 'Next task'),
            makeAgendaTask('upcoming-task', 'Upcoming task', { startTime: '2026-03-03T09:00:00.000Z' }),
        ];
        setAgendaTasks(tasks);

        renderAgendaWithKeyboard();
        const focusedTaskId = () => document.activeElement
            ?.closest<HTMLElement>('[data-task-id]')
            ?.dataset.taskId;

        fireEvent.keyDown(window, { key: 'j' });
        expect(focusedTaskId()).toBe('review-task');
        fireEvent.keyDown(window, { key: 'j' });
        expect(focusedTaskId()).toBe('next-task');
        fireEvent.keyDown(window, { key: 'j' });
        expect(focusedTaskId()).toBe('upcoming-task');
    });

    it('keeps folded section rows out of the keyboard task scope', () => {
        const nextTask = makeAgendaTask('next-task', 'Next task');
        setAgendaTasks([focusedTask, nextTask]);

        const { getByRole } = renderAgendaWithKeyboard();
        fireEvent.click(getByRole('button', { name: 'Focus only' }));

        fireEvent.keyDown(window, { key: 'j' });
        expect(document.activeElement?.closest<HTMLElement>('[data-task-id]')?.dataset.taskId)
            .toBe('focused-task');
        fireEvent.keyDown(window, { key: 'j' });
        expect(document.activeElement?.closest<HTMLElement>('[data-task-id]')?.dataset.taskId)
            .toBe('focused-task');
    });

    it('shows a review-due Next task only in Review Due and walks it once', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(nowIso));
        const reviewNext = makeAgendaTask('review-next', 'Review next task', {
            reviewAt: '2026-02-27T09:00:00.000Z',
        });
        const plainNext = makeAgendaTask('plain-next', 'Plain next task');
        const tasks = [reviewNext, plainNext];
        setAgendaTasks(tasks);

        const { container } = renderAgendaWithKeyboard();
        const reviewRow = container.querySelector<HTMLElement>('[data-task-id="review-next"]');

        expect(container.querySelectorAll('[data-task-id="review-next"]')).toHaveLength(1);
        expect(document.getElementById('agenda-section-reviewDue')).toContainElement(reviewRow);
        expect(document.getElementById('agenda-section-nextActions')).not.toContainElement(reviewRow);

        fireEvent.keyDown(window, { key: 'j' });
        expect(document.activeElement?.closest<HTMLElement>('[data-task-id]')?.dataset.taskId)
            .toBe('plain-next');
        fireEvent.keyDown(window, { key: 'k' });
        expect(document.activeElement?.closest<HTMLElement>('[data-task-id]')?.dataset.taskId)
            .toBe('review-next');
    });

    it('keeps a review-due Next task due today only in Schedule', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(nowIso));
        const task = makeAgendaTask('scheduled-review-next', 'Scheduled review next task', {
            dueDate: '2026-02-28',
            reviewAt: '2026-02-27T09:00:00.000Z',
        });
        setAgendaTasks([task]);

        const { container } = renderAgenda();
        const row = container.querySelector<HTMLElement>('[data-task-id="scheduled-review-next"]');

        expect(container.querySelectorAll('[data-task-id="scheduled-review-next"]')).toHaveLength(1);
        expect(document.getElementById('agenda-section-schedule')).toContainElement(row);
        expect(document.getElementById('agenda-section-reviewDue')).toBeNull();
        expect(document.getElementById('agenda-section-nextActions')).toBeNull();
    });

    it('opens a project due for review from Focus', () => {
        const now = new Date();
        const reviewProject: Project = {
            id: 'review-project',
            title: 'Project to revisit',
            status: 'active',
            color: '#3b82f6',
            order: 0,
            tagIds: [],
            reviewAt: new Date(now.getTime() - 60_000).toISOString(),
            createdAt: nowIso,
            updatedAt: nowIso,
        };
        const onNavigate = vi.fn((event: Event) => (event as CustomEvent).detail);
        window.addEventListener(MINDWTR_NAVIGATE_EVENT, onNavigate as EventListener);

        useTaskStore.setState({
            tasks: [],
            _allTasks: [],
            projects: [reviewProject],
            _allProjects: [reviewProject],
            areas: [],
            _allAreas: [],
            settings: {},
            highlightTaskId: null,
        });

        try {
            const { getByRole } = renderAgenda();

            fireEvent.click(getByRole('button', { name: /open project to revisit/i }));

            expect(useUiStore.getState().projectView.selectedProjectId).toBe('review-project');
            expect(onNavigate).toHaveReturnedWith({ view: 'projects' });
        } finally {
            window.removeEventListener(MINDWTR_NAVIGATE_EVENT, onNavigate as EventListener);
        }
    });

    it('opens editor when double-clicking a non-focused task row in Focus', () => {
        const nextTask: Task = {
            id: 'next-action-task',
            title: 'Next action task',
            status: 'next',
            tags: [],
            contexts: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };

        useTaskStore.setState({
            tasks: [nextTask],
            _allTasks: [nextTask],
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: {},
            highlightTaskId: null,
        });

        const { container, getByDisplayValue } = renderAgenda();
        const row = container.querySelector('[data-task-id="next-action-task"]');
        expect(row).toBeTruthy();

        fireEvent.doubleClick(row!);
        expect(getByDisplayValue('Next action task')).toBeInTheDocument();
    });

    it('groups next actions by context in Focus view', () => {
        const workTask: Task = {
            id: 'next-work-task',
            title: 'Work next task',
            status: 'next',
            contexts: ['@work'],
            tags: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };
        const homeTask: Task = {
            id: 'next-home-task',
            title: 'Home next task',
            status: 'next',
            contexts: ['@home'],
            tags: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };

        useTaskStore.setState({
            tasks: [workTask, homeTask],
            _allTasks: [workTask, homeTask],
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: {},
            highlightTaskId: null,
        });

        const { getByText } = renderAgenda();
        selectToolbarOption('Group', 'Context');

        expect(getByText('@work')).toBeInTheDocument();
        expect(getByText('@home')).toBeInTheDocument();
        expect(getByText('Work next task')).toBeInTheDocument();
        expect(getByText('Home next task')).toBeInTheDocument();
    });

    it('groups next actions by project in Focus view', () => {
        const projectTask: Task = {
            id: 'project-task',
            title: 'Project task',
            status: 'next',
            projectId: 'project-alpha',
            contexts: [],
            tags: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };
        const noProjectTask: Task = {
            id: 'no-project-task',
            title: 'Standalone task',
            status: 'next',
            contexts: [],
            tags: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };
        const projects = [{
            id: 'project-alpha',
            title: 'Alpha project',
            status: 'active' as const,
            color: '#123456',
            order: 0,
            tagIds: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        }];

        useTaskStore.setState({
            tasks: [projectTask, noProjectTask],
            _allTasks: [projectTask, noProjectTask],
            projects,
            _allProjects: projects,
            areas: [],
            _allAreas: [],
            settings: {},
            highlightTaskId: null,
        });

        const { getByText } = renderAgenda();
        selectToolbarOption('Group', 'Project');

        expect(getByText('Alpha project')).toBeInTheDocument();
        expect(getByText('No Project')).toBeInTheDocument();
        expect(getByText('Project task')).toBeInTheDocument();
        expect(getByText('Standalone task')).toBeInTheDocument();
    });

    it('groups next actions by priority in Focus view', () => {
        const urgentTask: Task = {
            id: 'urgent-task',
            title: 'Urgent task',
            status: 'next',
            priority: 'urgent',
            contexts: [],
            tags: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };
        const lowTask: Task = {
            id: 'low-task',
            title: 'Low task',
            status: 'next',
            priority: 'low',
            contexts: [],
            tags: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };
        const noPriorityTask: Task = {
            id: 'no-priority-task',
            title: 'No priority task',
            status: 'next',
            contexts: [],
            tags: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };

        useTaskStore.setState({
            tasks: [lowTask, noPriorityTask, urgentTask],
            _allTasks: [lowTask, noPriorityTask, urgentTask],
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: {},
            highlightTaskId: null,
        });

        const { getByText } = renderAgenda();
        selectToolbarOption('Group', 'Priority');

        expect(getByText('Urgent')).toBeInTheDocument();
        expect(getByText('Low')).toBeInTheDocument();
        expect(getByText('No priority')).toBeInTheDocument();
        expect(getByText('Urgent task')).toBeInTheDocument();
        expect(getByText('Low task')).toBeInTheDocument();
        expect(getByText('No priority task')).toBeInTheDocument();
    });

    it('filters focus tasks by project', () => {
        const projectTask: Task = {
            id: 'project-task',
            title: 'Project task',
            status: 'next',
            projectId: 'project-alpha',
            contexts: [],
            tags: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };
        const otherTask: Task = {
            id: 'other-task',
            title: 'Other task',
            status: 'next',
            projectId: 'project-beta',
            contexts: [],
            tags: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };
        const projects = [
            {
                id: 'project-alpha',
                title: 'Alpha project',
                status: 'active' as const,
                color: '#123456',
                order: 0,
                tagIds: [],
                createdAt: nowIso,
                updatedAt: nowIso,
            },
            {
                id: 'project-beta',
                title: 'Beta project',
                status: 'active' as const,
                color: '#654321',
                order: 1,
                tagIds: [],
                createdAt: nowIso,
                updatedAt: nowIso,
            },
        ];

        useTaskStore.setState({
            tasks: [projectTask, otherTask],
            _allTasks: [projectTask, otherTask],
            projects,
            _allProjects: projects,
            areas: [],
            _allAreas: [],
            settings: {},
            highlightTaskId: null,
        });

        const { getByRole, getByText, queryByText } = renderAgenda();

        fireEvent.click(getByRole('button', { name: /^Filters$/i }));
        fireEvent.click(getByRole('button', { name: 'Projects' }));
        fireEvent.click(getByRole('button', { name: 'Alpha project' }));

        expect(getByText('Project task')).toBeInTheDocument();
        expect(queryByText('Other task')).not.toBeInTheDocument();
    });

    it('filters focus tasks with the no-project option', () => {
        const projectTask: Task = {
            id: 'project-task',
            title: 'Project task',
            status: 'next',
            projectId: 'project-alpha',
            contexts: [],
            tags: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };
        const noProjectTask: Task = {
            id: 'no-project-task',
            title: 'Standalone task',
            status: 'next',
            contexts: [],
            tags: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };
        const projects = [{
            id: 'project-alpha',
            title: 'Alpha project',
            status: 'active' as const,
            color: '#123456',
            order: 0,
            tagIds: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        }];

        useTaskStore.setState({
            tasks: [projectTask, noProjectTask],
            _allTasks: [projectTask, noProjectTask],
            projects,
            _allProjects: projects,
            areas: [],
            _allAreas: [],
            settings: {},
            highlightTaskId: null,
        });

        const { getByRole, getByText, queryByText } = renderAgenda();

        fireEvent.click(getByRole('button', { name: /^Filters$/i }));
        fireEvent.click(getByRole('button', { name: 'Projects' }));
        fireEvent.click(getByRole('button', { name: 'No Project' }));

        expect(getByText('Standalone task')).toBeInTheDocument();
        expect(queryByText('Project task')).not.toBeInTheDocument();
    });

    it('filters focus tasks by energy level', () => {
        const lowEnergyTask: Task = {
            id: 'low-energy-task',
            title: 'Low energy task',
            status: 'next',
            energyLevel: 'low',
            contexts: [],
            tags: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };
        const highEnergyTask: Task = {
            id: 'high-energy-task',
            title: 'High energy task',
            status: 'next',
            energyLevel: 'high',
            contexts: [],
            tags: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };

        useTaskStore.setState({
            tasks: [lowEnergyTask, highEnergyTask],
            _allTasks: [lowEnergyTask, highEnergyTask],
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: {},
            highlightTaskId: null,
        });

        const { getByRole, getByText, queryByText } = renderAgenda();

        fireEvent.click(getByRole('button', { name: /^Filters$/i }));
        fireEvent.click(getByRole('button', { name: 'Energy Level' }));
        fireEvent.click(getByRole('button', { name: 'High energy' }));

        expect(getByText('High energy task')).toBeInTheDocument();
        expect(queryByText('Low energy task')).not.toBeInTheDocument();
    });

    it('shows an empty state when filters match no visible focus tasks', () => {
        const lowEnergyTask: Task = {
            id: 'low-energy-task',
            title: 'Low energy task',
            status: 'next',
            energyLevel: 'low',
            contexts: [],
            tags: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };

        useTaskStore.setState({
            tasks: [lowEnergyTask],
            _allTasks: [lowEnergyTask],
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: {},
            error: null,
            highlightTaskId: null,
        });

        const { getByRole, getByText, queryByText } = renderAgenda();

        fireEvent.click(getByRole('button', { name: /^Filters$/i }));
        fireEvent.click(getByRole('button', { name: 'Energy Level' }));
        fireEvent.click(getByRole('button', { name: 'High energy' }));

        expect(queryByText('Low energy task')).not.toBeInTheDocument();
        expect(getByText('No tasks match these filters.')).toBeInTheDocument();
    });

    it('can switch multiple context filters from all to any matching', () => {
        const deskTask: Task = {
            id: 'desk-task',
            title: 'Desk task',
            status: 'next',
            contexts: ['@desk'],
            tags: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };
        const phoneTask: Task = {
            id: 'phone-task',
            title: 'Phone task',
            status: 'next',
            contexts: ['@phone'],
            tags: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };
        const deskPhoneTask: Task = {
            id: 'desk-phone-task',
            title: 'Desk and phone task',
            status: 'next',
            contexts: ['@desk', '@phone'],
            tags: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };

        useTaskStore.setState({
            tasks: [deskTask, phoneTask, deskPhoneTask],
            _allTasks: [deskTask, phoneTask, deskPhoneTask],
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: {},
            error: null,
            highlightTaskId: null,
        });

        const { getByRole, getByText, queryByText } = renderAgenda();

        fireEvent.click(getByRole('button', { name: /^Filters$/i }));
        fireEvent.click(getByRole('button', { name: 'Contexts & tags' }));
        fireEvent.click(getByRole('button', { name: '@desk' }));
        fireEvent.click(getByRole('button', { name: '@phone' }));

        expect(queryByText('Desk task')).not.toBeInTheDocument();
        expect(queryByText('Phone task')).not.toBeInTheDocument();
        expect(getByText('Desk and phone task')).toBeInTheDocument();

        fireEvent.click(getByRole('button', { name: 'Any' }));

        expect(getByText('Desk task')).toBeInTheDocument();
        expect(getByText('Phone task')).toBeInTheDocument();
        expect(getByText('Desk and phone task')).toBeInTheDocument();
    });

    it('cycles a token chip to excluded and subtracts matching tasks from the list', () => {
        const deskTask: Task = {
            id: 'desk-task',
            title: 'Desk task',
            status: 'next',
            contexts: ['@desk'],
            tags: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };
        const waitingTask: Task = {
            id: 'waiting-task',
            title: 'Waiting task',
            status: 'next',
            contexts: ['@desk'],
            tags: ['#waiting'],
            createdAt: nowIso,
            updatedAt: nowIso,
        };

        useTaskStore.setState({
            tasks: [deskTask, waitingTask],
            _allTasks: [deskTask, waitingTask],
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: {},
            error: null,
            highlightTaskId: null,
        });

        const { getByRole, getByText, queryByText } = renderAgenda();

        fireEvent.click(getByRole('button', { name: /^Filters$/i }));
        fireEvent.click(getByRole('button', { name: 'Contexts & tags' }));

        fireEvent.click(getByRole('button', { name: '#waiting' }));
        expect(getByText('Waiting task')).toBeInTheDocument();
        expect(queryByText('Desk task')).not.toBeInTheDocument();


        fireEvent.click(getByRole('button', { name: '#waiting' }));
        expect(queryByText('Waiting task')).not.toBeInTheDocument();
        expect(getByText('Desk task')).toBeInTheDocument();


        fireEvent.click(getByRole('button', { name: '#waiting (Excluded)' }));
        expect(getByText('Waiting task')).toBeInTheDocument();
        expect(getByText('Desk task')).toBeInTheDocument();
    });

    it('shows store errors inside the Agenda surface', () => {
        useTaskStore.setState({
            error: 'Storage request timed out. Try again.',
        });

        const { getByRole, getByText } = renderAgenda();

        expect(getByRole('alert')).toBeInTheDocument();
        expect(getByText('Something went wrong')).toBeInTheDocument();
        expect(getByText('Storage request timed out. Try again.')).toBeInTheDocument();
    });

    it('clears an active saved Focus filter when its chip is clicked again without mutating it', () => {
        const deskTask: Task = {
            id: 'desk-task',
            title: 'Desk task',
            status: 'next',
            contexts: ['@desk'],
            tags: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };
        const phoneTask: Task = {
            id: 'phone-task',
            title: 'Phone task',
            status: 'next',
            contexts: ['@phone'],
            tags: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };

        useTaskStore.setState({
            tasks: [deskTask, phoneTask],
            _allTasks: [deskTask, phoneTask],
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: {
                savedFilters: [{
                    id: 'filter-desk',
                    name: 'Desk',
                    view: 'focus',
                    criteria: { contexts: ['@desk'] },
                    createdAt: nowIso,
                    updatedAt: nowIso,
                }],
            },
            highlightTaskId: null,
        });

        const savedFiltersBefore = useTaskStore.getState().settings.savedFilters;
        const { getByRole, getByText, queryByText } = renderAgenda();

        fireEvent.click(getByRole('button', { name: 'Desk' }));

        expect(getByText('Desk task')).toBeInTheDocument();
        expect(queryByText('Phone task')).not.toBeInTheDocument();
        expect(getByRole('button', { name: 'Desk' })).toHaveAttribute('aria-pressed', 'true');

        fireEvent.click(getByRole('button', { name: 'Desk' }));

        expect(getByText('Desk task')).toBeInTheDocument();
        expect(getByText('Phone task')).toBeInTheDocument();
        expect(getByRole('button', { name: 'Desk' })).toHaveAttribute('aria-pressed', 'false');
        expect(queryByText('Delete saved filter?')).not.toBeInTheDocument();
        expect(useTaskStore.getState().settings.savedFilters).toEqual(savedFiltersBefore);
    });

    it('switches directly between saved Focus filters', () => {
        const deskTask = makeAgendaTask('desk-task', 'Desk task', { contexts: ['@desk'] });
        const phoneTask = makeAgendaTask('phone-task', 'Phone task', { contexts: ['@phone'] });
        useTaskStore.setState({
            tasks: [deskTask, phoneTask],
            _allTasks: [deskTask, phoneTask],
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: {
                savedFilters: [
                    {
                        id: 'filter-desk',
                        name: 'Desk',
                        view: 'focus',
                        criteria: { contexts: ['@desk'] },
                        createdAt: nowIso,
                        updatedAt: nowIso,
                    },
                    {
                        id: 'filter-phone',
                        name: 'Phone',
                        view: 'focus',
                        criteria: { contexts: ['@phone'] },
                        createdAt: nowIso,
                        updatedAt: nowIso,
                    },
                ],
            },
            highlightTaskId: null,
        });

        const { getByRole, getByText, queryByText } = renderAgenda();

        fireEvent.click(getByRole('button', { name: 'Desk' }));
        expect(getByText('Desk task')).toBeInTheDocument();
        expect(queryByText('Phone task')).not.toBeInTheDocument();

        fireEvent.click(getByRole('button', { name: 'Phone' }));
        expect(queryByText('Desk task')).not.toBeInTheDocument();
        expect(getByText('Phone task')).toBeInTheDocument();
        expect(getByRole('button', { name: 'Desk' })).toHaveAttribute('aria-pressed', 'false');
        expect(getByRole('button', { name: 'Phone' })).toHaveAttribute('aria-pressed', 'true');
    });

    it('keeps a saved filter summary removable while its controls are collapsed', () => {
        const deskTask = makeAgendaTask('desk-task', 'Desk task', { contexts: ['@desk'] });
        useTaskStore.setState({
            tasks: [deskTask],
            _allTasks: [deskTask],
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: {
                savedFilters: [{
                    id: 'filter-desk',
                    name: 'Desk',
                    view: 'focus',
                    criteria: { contexts: ['@desk'] },
                    createdAt: nowIso,
                    updatedAt: nowIso,
                }],
            },
            highlightTaskId: null,
        });

        const { getByPlaceholderText, getByRole, queryByText } = renderAgenda();

        fireEvent.click(getByRole('button', { name: 'Desk' }));
        expect(getByPlaceholderText('Search task titles')).toBeInTheDocument();
        expect(queryByText('@desk')).toBeInTheDocument();

        fireEvent.click(getByRole('button', { name: /^Filters/i }));
        expect(getByPlaceholderText('Search task titles')).toBeInTheDocument();
        fireEvent.click(getByRole('button', { name: 'Contexts & tags' }));
        expect(getByRole('button', { name: '@desk' })).toBeInTheDocument();

        fireEvent.click(getByRole('button', { name: /^Filters/i }));
        expect(getByPlaceholderText('Search task titles')).toBeInTheDocument();
        expect(queryByText('@desk')).toBeInTheDocument();
    });

    it('keeps an ad hoc Focus filter summary visible when the controls collapse', () => {
        const deskTask = makeAgendaTask('desk-task', 'Desk task', { contexts: ['@desk'] });
        useTaskStore.setState({
            tasks: [deskTask],
            _allTasks: [deskTask],
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: {},
            highlightTaskId: null,
        });

        const { getByRole, getByText, queryByRole } = renderAgenda();

        fireEvent.click(getByRole('button', { name: /^Filters/i }));
        fireEvent.click(getByRole('button', { name: 'Contexts & tags' }));
        fireEvent.click(getByRole('button', { name: '@desk' }));
        fireEvent.click(getByRole('button', { name: /^Filters/i }));

        expect(getByText('@desk')).toBeInTheDocument();
        expect(queryByRole('button', { name: '@desk' })).not.toBeInTheDocument();
    });

    it('restores the prior Focus sort and group when toggling a saved filter clear', () => {
        const highLaterTask: Task = {
            id: 'high-later-task',
            title: 'High later task',
            status: 'next',
            priority: 'urgent',
            startTime: '2026-02-03T09:00:00.000Z',
            contexts: [],
            tags: [],
            createdAt: '2026-02-01T08:00:00.000Z',
            updatedAt: '2026-02-01T08:00:00.000Z',
        };
        const lowEarlierTask: Task = {
            id: 'low-earlier-task',
            title: 'Low earlier task',
            status: 'next',
            priority: 'low',
            startTime: '2026-02-02T09:00:00.000Z',
            contexts: [],
            tags: [],
            createdAt: '2026-02-01T07:00:00.000Z',
            updatedAt: '2026-02-01T07:00:00.000Z',
        };

        useTaskStore.setState({
            tasks: [highLaterTask, lowEarlierTask],
            _allTasks: [highLaterTask, lowEarlierTask],
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: {
                savedFilters: [{
                    id: 'filter-start',
                    name: 'Start first',
                    view: 'focus',
                    criteria: {},
                    sortBy: 'start',
                    groupBy: 'project',
                    createdAt: nowIso,
                    updatedAt: nowIso,
                }],
            },
            highlightTaskId: null,
        });
        useUiStore.setState((state) => ({
            listOptions: { ...state.listOptions, focusGroupBy: 'context' },
        }));

        const { container, getByRole } = renderAgenda();

        fireEvent.click(getByRole('button', { name: 'Start first' }));

        let taskIds = Array.from(container.querySelectorAll<HTMLElement>('[data-task-id]'))
            .map((element) => element.dataset.taskId);
        expect(taskIds).toEqual(['low-earlier-task', 'high-later-task']);
        expect(getByRole('combobox', { name: 'Group' })).toHaveTextContent('Project');

        fireEvent.click(getByRole('button', { name: 'Start first' }));

        taskIds = Array.from(container.querySelectorAll<HTMLElement>('[data-task-id]'))
            .map((element) => element.dataset.taskId);
        expect(taskIds).toEqual(['high-later-task', 'low-earlier-task']);
        expect(getByRole('combobox', { name: 'Group' })).toHaveTextContent('Context');
    });

    it('hides only the context a Focus group already shows, and shows it again without grouping (#1703)', () => {
        const errand: Task = {
            id: 'errand-task', title: 'Errand', status: 'next', contexts: ['@home', '@phone'], tags: [],
            createdAt: nowIso, updatedAt: nowIso,
        };
        useTaskStore.setState({ tasks: [errand], _allTasks: [errand], projects: [], _allProjects: [], areas: [], _allAreas: [], settings: {}, highlightTaskId: null });
        useUiStore.setState((state) => ({ listOptions: { ...state.listOptions, showDetails: true, focusGroupBy: 'context' } }));
        const contextsByRow = (container: HTMLElement) => Array.from(container.querySelectorAll<HTMLElement>('[data-task-id="errand-task"]'),
            (row) => Array.from(row.querySelectorAll('.metadata-badge--context'), (badge) => badge.textContent?.trim()));

        const grouped = renderAgenda();
        expect(contextsByRow(grouped.container)).toEqual([['@phone'], ['@home']]);
        grouped.unmount();

        useUiStore.setState((state) => ({ listOptions: { ...state.listOptions, focusGroupBy: 'none' } }));
        const flat = renderAgenda();
        expect(contextsByRow(flat.container)).toEqual([['@home', '@phone']]);
    });

    it('cancels and confirms saved Focus filter deletion from its menu', async () => {
        const deskTask: Task = {
            id: 'desk-task',
            title: 'Desk task',
            status: 'next',
            contexts: ['@desk'],
            tags: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };

        useTaskStore.setState({
            tasks: [deskTask],
            _allTasks: [deskTask],
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: {
                savedFilters: [{
                    id: 'filter-desk',
                    name: 'Desk',
                    view: 'focus',
                    criteria: { contexts: ['@desk'] },
                    createdAt: nowIso,
                    updatedAt: nowIso,
                }],
            },
            highlightTaskId: null,
        });

        const { getByRole, queryByRole } = renderAgenda();

        fireEvent.click(getByRole('button', { name: 'Desk' }));
        expect(queryByRole('button', { name: 'Delete saved filter Desk' })).not.toBeInTheDocument();

        const menuTrigger = getByRole('button', { name: 'More options: Desk' });
        fireEvent.click(menuTrigger);
        const keyboardMenuItem = getByRole('menuitem', { name: 'Delete saved filter Desk' });
        expect(keyboardMenuItem).toHaveFocus();
        expectMenuArrowKeys(getByRole('menu'));
        fireEvent.keyDown(keyboardMenuItem, { key: 'Escape' });
        expect(queryByRole('menuitem', { name: 'Delete saved filter Desk' })).not.toBeInTheDocument();
        expect(menuTrigger).toHaveFocus();

        fireEvent.click(menuTrigger);
        fireEvent.click(getByRole('menuitem', { name: 'Delete saved filter Desk' }));
        fireEvent.click(getByRole('button', { name: /^Cancel$/i }));

        expect(useTaskStore.getState().settings.savedFilters).toEqual([
            expect.objectContaining({ id: 'filter-desk' }),
        ]);
        expect(useTaskStore.getState().settings.savedFilters?.[0]?.deletedAt).toBeUndefined();
        expect(getByRole('button', { name: 'Desk' })).toBeInTheDocument();

        fireEvent.click(getByRole('button', { name: 'More options: Desk' }));
        fireEvent.click(getByRole('menuitem', { name: 'Delete saved filter Desk' }));
        fireEvent.click(getByRole('button', { name: /^Delete$/i }));

        await waitFor(() => {
            expect(useTaskStore.getState().settings.savedFilters).toEqual([
                expect.objectContaining({
                    id: 'filter-desk',
                    deletedAt: expect.any(String),
                }),
            ]);
        });
        expect(queryByRole('button', { name: 'Desk' })).not.toBeInTheDocument();
    });

    it('moves saved Focus filters left and right from their menus', async () => {
        const make = (id: string, name: string): SavedFilter => ({ id, name, view: 'focus', criteria: { contexts: [`@${id}`] }, createdAt: nowIso, updatedAt: nowIso });
        useTaskStore.setState({ settings: { savedFilters: [make('desk', 'Desk'), make('phone', 'Phone'), make('home', 'Home')] } });
        const { getByRole, queryByRole } = renderAgenda();
        const storedIds = () => useTaskStore.getState().settings.savedFilters?.map((filter) => filter.id);

        fireEvent.click(getByRole('button', { name: 'More options: Desk' }));
        expect(queryByRole('menuitem', { name: 'Move left' })).not.toBeInTheDocument();
        expect(getByRole('menuitem', { name: 'Move right' })).toHaveFocus();
        fireEvent.click(getByRole('menuitem', { name: 'Move right' }));
        await waitFor(() => expect(storedIds()).toEqual(['phone', 'desk', 'home']));
        expect(getByRole('button', { name: 'More options: Desk' })).toHaveFocus();

        fireEvent.click(getByRole('button', { name: 'More options: Home' }));
        expect(queryByRole('menuitem', { name: 'Move right' })).not.toBeInTheDocument();
        fireEvent.click(getByRole('menuitem', { name: 'Move left' }));
        await waitFor(() => expect(storedIds()).toEqual(['phone', 'home', 'desk']));

        const chips = Array.from(getByRole('button', { name: 'All' }).parentElement?.querySelectorAll('button[aria-pressed]') ?? []).map((node) => node.textContent);
        expect(chips).toEqual(['All', 'Phone', 'Home', 'Desk']);
    });

    it('deletes a saved Focus filter on the stored list, keeping a filter another device deleted meanwhile', async () => {
        const desk: SavedFilter = { id: 'filter-desk', name: 'Desk', view: 'focus', criteria: { contexts: ['@desk'] }, createdAt: nowIso, updatedAt: nowIso };
        const phone: SavedFilter = { id: 'filter-phone', name: 'Phone', view: 'focus', criteria: { contexts: ['@phone'] }, createdAt: nowIso, updatedAt: nowIso };
        useTaskStore.setState({ settings: { savedFilters: [desk, phone] } });
        const { getByRole } = renderAgenda();

        fireEvent.click(getByRole('button', { name: 'More options: Desk' }));
        fireEvent.click(getByRole('menuitem', { name: 'Delete saved filter Desk' }));

        const deletedAt = '2026-02-28T13:00:00.000Z';
        const finish = holdSyncSave(() => useTaskStore.setState({
            settings: { savedFilters: [desk, { ...phone, updatedAt: deletedAt, deletedAt }] },
        }));
        fireEvent.click(getByRole('button', { name: /^Delete$/i }));
        await finish();

        await waitFor(() => {
            expect(useTaskStore.getState().settings.savedFilters).toEqual([
                expect.objectContaining({ id: 'filter-desk', deletedAt: expect.any(String) }),
                expect.objectContaining({ id: 'filter-phone', deletedAt }),
            ]);
        });
    });

    it('removes advanced synced criteria from the active saved Focus filter', async () => {
        const deskTask: Task = {
            id: 'desk-task',
            title: 'Desk task',
            status: 'next',
            contexts: ['@desk'],
            tags: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };

        useTaskStore.setState({
            tasks: [deskTask],
            _allTasks: [deskTask],
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: {
                savedFilters: [{
                    id: 'filter-desk',
                    name: 'Desk',
                    view: 'focus',
                    criteria: {
                        contexts: ['@desk'],
                        dueDateRange: { preset: 'this_week' },
                        hasDescription: true,
                    },
                    createdAt: nowIso,
                    updatedAt: nowIso,
                }],
            },
            highlightTaskId: null,
        });

        const { getByRole } = renderAgenda();

        fireEvent.click(getByRole('button', { name: 'Desk' }));
        fireEvent.click(getByRole('button', { name: /^Filters/i }));
        fireEvent.click(getByRole('button', { name: 'Remove filter: Due Date: This week' }));

        await waitFor(() => {
            expect(useTaskStore.getState().settings.savedFilters?.[0]).toMatchObject({
                id: 'filter-desk',
                criteria: {
                    contexts: ['@desk'],
                    hasDescription: true,
                },
                updatedAt: expect.any(String),
            });
        });
    });

    it('removes one advanced criterion from the stored filter and keeps what this build does not know', async () => {
        const deskTask: Task = {
            id: 'desk-task',
            title: 'Desk task',
            status: 'next',
            contexts: ['@desk'],
            tags: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };

        const stored = {
            id: 'filter-desk',
            name: 'Desk',
            view: 'focus',
            color: 'red',
            criteria: { contexts: ['@desk'], dueDateRange: { preset: 'this_week' }, futureCriterion: 'keep' },
            createdAt: nowIso,
            updatedAt: nowIso,
        };

        useTaskStore.setState({
            tasks: [deskTask],
            _allTasks: [deskTask],
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: { savedFilters: [stored as unknown as SavedFilter] },
            highlightTaskId: null,
        });

        const { getByRole } = renderAgenda();

        fireEvent.click(getByRole('button', { name: 'Desk' }));
        fireEvent.click(getByRole('button', { name: /^Filters/i }));
        fireEvent.click(getByRole('button', { name: 'Remove filter: Due Date: This week' }));

        await waitFor(() => {
            expect(useTaskStore.getState().settings.savedFilters).toEqual([{
                ...stored,
                criteria: { contexts: ['@desk'], futureCriterion: 'keep' },
                updatedAt: expect.any(String),
            }]);
        });
    });

    it('saves the current Focus filter from existing controls', async () => {
        const lowEnergyTask: Task = {
            id: 'low-energy-task',
            title: 'Low energy task',
            status: 'next',
            energyLevel: 'low',
            contexts: [],
            tags: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };
        const highEnergyTask: Task = {
            id: 'high-energy-task',
            title: 'High energy task',
            status: 'next',
            energyLevel: 'high',
            contexts: [],
            tags: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };

        useTaskStore.setState({
            tasks: [lowEnergyTask, highEnergyTask],
            _allTasks: [lowEnergyTask, highEnergyTask],
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: {},
            highlightTaskId: null,
        });

        const { getAllByRole, getByDisplayValue, getByRole, getByText } = renderAgenda();

        fireEvent.click(getByRole('button', { name: /^Filters$/i }));
        fireEvent.click(getByRole('button', { name: 'Energy Level' }));
        fireEvent.click(getByRole('button', { name: 'High energy' }));
        fireEvent.click(getByRole('button', { name: /^Save$/i }));
        fireEvent.change(getByDisplayValue('High energy'), { target: { value: 'High energy preset' } });
        const saveButtons = getAllByRole('button', { name: /^Save$/i });
        fireEvent.click(saveButtons[saveButtons.length - 1]);

        await waitFor(() => {
            expect(useTaskStore.getState().settings.savedFilters?.[0]).toMatchObject({
                name: 'High energy preset',
                view: 'focus',
                criteria: { energy: ['high'] },
            });
        });
        expect(getByText('High energy preset')).toBeInTheDocument();
    });

    it('persists context any matching when saving a Focus filter', async () => {
        const tasks: Task[] = [
            {
                id: 'desk-task',
                title: 'Desk task',
                status: 'next',
                contexts: ['@desk'],
                tags: [],
                createdAt: nowIso,
                updatedAt: nowIso,
            },
            {
                id: 'phone-task',
                title: 'Phone task',
                status: 'next',
                contexts: ['@phone'],
                tags: [],
                createdAt: nowIso,
                updatedAt: nowIso,
            },
        ];

        useTaskStore.setState({
            tasks,
            _allTasks: tasks,
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: {},
            highlightTaskId: null,
        });

        const { getAllByRole, getByDisplayValue, getByRole } = renderAgenda();

        fireEvent.click(getByRole('button', { name: /^Filters$/i }));
        fireEvent.click(getByRole('button', { name: 'Contexts & tags' }));
        fireEvent.click(getByRole('button', { name: '@desk' }));
        fireEvent.click(getByRole('button', { name: '@phone' }));
        fireEvent.click(getByRole('button', { name: 'Any' }));
        fireEvent.click(getByRole('button', { name: /^Save$/i }));
        fireEvent.change(getByDisplayValue('@desk + @phone'), { target: { value: 'Desk or phone' } });
        const saveButtons = getAllByRole('button', { name: /^Save$/i });
        fireEvent.click(saveButtons[saveButtons.length - 1]);

        await waitFor(() => {
            expect(useTaskStore.getState().settings.savedFilters?.[0]).toMatchObject({
                name: 'Desk or phone',
                view: 'focus',
                criteria: {
                    contexts: ['@desk', '@phone'],
                    contextMatchMode: 'any',
                },
            });
        });
    });

    it('persists tag any matching when saving a Focus filter', async () => {
        const tasks: Task[] = [
            {
                id: 'quick-task',
                title: 'Quick task',
                status: 'next',
                contexts: [],
                tags: ['#quick'],
                createdAt: nowIso,
                updatedAt: nowIso,
            },
            {
                id: 'calls-task',
                title: 'Calls task',
                status: 'next',
                contexts: [],
                tags: ['#calls'],
                createdAt: nowIso,
                updatedAt: nowIso,
            },
        ];

        useTaskStore.setState({
            tasks,
            _allTasks: tasks,
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: {},
            highlightTaskId: null,
        });

        const { getAllByRole, getByDisplayValue, getByRole } = renderAgenda();

        fireEvent.click(getByRole('button', { name: /^Filters$/i }));
        fireEvent.click(getByRole('button', { name: 'Contexts & tags' }));
        fireEvent.click(getByRole('button', { name: '#quick' }));
        fireEvent.click(getByRole('button', { name: '#calls' }));
        fireEvent.click(getByRole('button', { name: 'Any' }));
        fireEvent.click(getByRole('button', { name: /^Save$/i }));
        fireEvent.change(getByDisplayValue('#quick + #calls'), { target: { value: 'Quick or calls' } });
        const saveButtons = getAllByRole('button', { name: /^Save$/i });
        fireEvent.click(saveButtons[saveButtons.length - 1]);

        await waitFor(() => {
            expect(useTaskStore.getState().settings.savedFilters?.[0]).toMatchObject({
                name: 'Quick or calls',
                view: 'focus',
                criteria: {
                    tags: ['#quick', '#calls'],
                    tagMatchMode: 'any',
                },
            });
        });
    });

    it('saves Focus sort and group preferences without requiring criteria', async () => {
        useTaskStore.setState({
            tasks: [],
            _allTasks: [],
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: {},
            highlightTaskId: null,
        });

        const { getAllByRole, getByDisplayValue, getByRole } = renderAgenda();

        fireEvent.click(getByRole('button', { name: /^Filters$/i }));
        selectToolbarOption('Sort', 'Start date', { getByRole });
        selectToolbarOption('Group', 'Project', { getByRole });
        fireEvent.click(getByRole('button', { name: /^Save$/i }));
        fireEvent.change(getByDisplayValue('Focus filter'), { target: { value: 'Start by project' } });
        const saveButtons = getAllByRole('button', { name: /^Save$/i });
        fireEvent.click(saveButtons[saveButtons.length - 1]);

        await waitFor(() => {
            expect(useTaskStore.getState().settings.savedFilters?.[0]).toMatchObject({
                name: 'Start by project',
                view: 'focus',
                criteria: {},
                sortBy: 'start',
                groupBy: 'project',
            });
        });
    });

    it('keeps the chosen Focus sort and group in synced settings across a remount and a saved filter toggle (#1302)', async () => {
        useTaskStore.setState({
            tasks: [],
            _allTasks: [],
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: {
                savedFilters: [{
                    id: 'filter-due',
                    name: 'Due first',
                    view: 'focus',
                    criteria: {},
                    sortBy: 'due',
                    createdAt: nowIso,
                    updatedAt: nowIso,
                }],
            },
            highlightTaskId: null,
        });

        const first = renderAgenda();
        selectToolbarOption('Sort', 'Start date', { getByRole: first.getByRole });
        selectToolbarOption('Group', 'Project', { getByRole: first.getByRole });
        await waitFor(() => {
            expect(useTaskStore.getState().settings.gtd).toMatchObject({ focusSortBy: 'start', focusGroupBy: 'project' });
        });
        expect(useUiStore.getState().listOptions.focusGroupBy).toBe('none');
        first.unmount();

        const { getByRole } = renderAgenda();
        expect(getByRole('combobox', { name: 'Sort' })).toHaveTextContent('Start date');
        expect(getByRole('combobox', { name: 'Group' })).toHaveTextContent('Project');
        fireEvent.click(getByRole('button', { name: 'Due first' }));
        expect(getByRole('combobox', { name: 'Sort' })).toHaveTextContent('Due date');
        fireEvent.click(getByRole('button', { name: 'Due first' }));
        expect(getByRole('combobox', { name: 'Sort' })).toHaveTextContent('Start date');
        expect(useTaskStore.getState().settings.gtd?.focusSortBy).toBe('start');
    });

    it('treats a hidden Priority sort as Default after Priorities is disabled', async () => {
        useTaskStore.setState({
            tasks: [],
            _allTasks: [],
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: {
                features: { priorities: true },
                savedFilters: [{
                    id: 'saved-desk',
                    name: 'Desk',
                    view: 'focus',
                    criteria: { contexts: ['@desk'] },
                    createdAt: nowIso,
                    updatedAt: nowIso,
                }],
            },
            highlightTaskId: null,
        });

        const { getByRole, queryByRole } = renderAgenda();
        fireEvent.click(getByRole('button', { name: /^Filters$/i }));
        selectToolbarOption('Sort', 'Priority', { getByRole });
        expect(getByRole('button', { name: /^Save$/i })).toBeInTheDocument();
        expect(getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'false');

        act(() => {
            useTaskStore.setState((state) => ({
                settings: {
                    ...state.settings,
                    features: { ...state.settings.features, priorities: false },
                },
            }));
        });

        await waitFor(() => {
            expect(queryByRole('button', { name: /^Save$/i })).not.toBeInTheDocument();
            expect(getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true');
        });
    });

    it('collapses next actions when the section header is toggled', () => {
        const nextTask: Task = {
            id: 'next-action-task',
            title: 'Next action task',
            status: 'next',
            tags: [],
            contexts: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };
        const reviewTask: Task = {
            id: 'waiting-review-task',
            title: 'Waiting review task',
            status: 'waiting',
            reviewAt: '2026-02-27T09:00:00.000Z',
            tags: [],
            contexts: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };

        useTaskStore.setState({
            tasks: [nextTask, reviewTask],
            _allTasks: [nextTask, reviewTask],
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: {},
            highlightTaskId: null,
        });

        const { container, getByRole } = renderAgenda();
        const nextSectionButton = getByRole('button', { name: /next actions/i });

        expect(nextSectionButton).toHaveAttribute('aria-expanded', 'true');
        expect(container.querySelector('[data-task-id="next-action-task"]')).toBeTruthy();
        expect(container.querySelector('[data-task-id="waiting-review-task"]')).toBeTruthy();

        fireEvent.click(nextSectionButton);

        expect(getByRole('button', { name: /next actions/i })).toHaveAttribute('aria-expanded', 'false');
        expect(container.querySelector('[data-task-id="next-action-task"]')).toBeNull();
        expect(container.querySelector('[data-task-id="waiting-review-task"]')).toBeTruthy();
    });

    it('persists collapsed Focus sections after leaving and returning to the view', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 1, 28, 12, 0, 0, 0));
        const now = new Date();
        const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9, 0, 0, 0).toISOString();
        const todayTask: Task = {
            id: 'today-task',
            title: 'Today task',
            status: 'next',
            startTime: startToday,
            tags: [],
            contexts: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };
        const nextTask: Task = {
            id: 'next-task',
            title: 'Next task',
            status: 'next',
            tags: [],
            contexts: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };

        useTaskStore.setState({
            tasks: [todayTask, nextTask],
            _allTasks: [todayTask, nextTask],
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: {},
            highlightTaskId: null,
        });

        const firstRender = renderAgenda();
        const todayButton = firstRender.getByRole('button', { name: /^Today\s*\(1\)$/i });
        const nextActionsButton = firstRender.getByRole('button', { name: /^Next Actions\s*\(1\)$/i });

        fireEvent.click(todayButton);
        fireEvent.click(nextActionsButton);
        expect(todayButton).toHaveAttribute('aria-expanded', 'false');
        expect(nextActionsButton).toHaveAttribute('aria-expanded', 'false');

        firstRender.unmount();

        const secondRender = renderAgenda();
        expect(secondRender.getByRole('button', { name: /^Today\s*\(1\)$/i })).toHaveAttribute('aria-expanded', 'false');
        expect(secondRender.getByRole('button', { name: /^Next Actions\s*\(1\)$/i })).toHaveAttribute('aria-expanded', 'false');
    });

    it('exposes the filter panel state with aria-expanded', () => {
        const { getByRole } = renderAgenda();

        const filtersButton = getByRole('button', { name: /^Filters$/i });
        expect(filtersButton).toHaveAttribute('aria-expanded', 'false');

        fireEvent.click(filtersButton);
        expect(filtersButton).toHaveAttribute('aria-expanded', 'true');
        expect(getByRole('button', { name: /hide/i })).toHaveAttribute('aria-expanded', 'true');
    });

    it('allows hiding the filter panel after selecting a filter', () => {
        const filteredTask: Task = {
            id: 'filtered-task',
            title: 'Filtered task',
            status: 'next',
            energyLevel: 'high',
            contexts: [],
            tags: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };

        useTaskStore.setState({
            tasks: [filteredTask],
            _allTasks: [filteredTask],
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: {},
            highlightTaskId: null,
        });

        const { getByRole, queryByRole } = renderAgenda();

        fireEvent.click(getByRole('button', { name: /^Filters$/i }));
        fireEvent.click(getByRole('button', { name: 'Energy Level' }));
        fireEvent.click(getByRole('button', { name: 'High energy' }));
        fireEvent.click(getByRole('button', { name: /^hide$/i }));

        expect(getByRole('button', { name: /^Filters/i })).toHaveAttribute('aria-expanded', 'false');
        expect(queryByRole('button', { name: 'Low energy' })).not.toBeInTheDocument();
        expect(getByRole('searchbox', { name: 'Search task titles' })).toBeInTheDocument();
        expect(queryByRole('button', { name: 'High energy' })).not.toBeInTheDocument();
        expect(document.body).toHaveTextContent('High energy');
    });

    it('renders every grouped no-context task when the list is large', () => {
        const tasks = Array.from({ length: 30 }, (_, index) => ({
            id: `next-task-${index + 1}`,
            title: `Next task ${index + 1}`,
            status: 'next',
            tags: [],
            contexts: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        } satisfies Task));

        useTaskStore.setState({
            tasks,
            _allTasks: tasks,
            projects: [],
            _allProjects: [],
            areas: [],
            _allAreas: [],
            settings: {},
            highlightTaskId: null,
        });

        const { getByText } = renderAgenda();
        selectToolbarOption('Group', 'Context');

        expect(getByText(/no context/i)).toBeInTheDocument();
        expect(getByText('Next task 30')).toBeInTheDocument();
    });

    it('persists collapsed grouped next-action state by grouping mode', () => {
        const workProject: Project = {
            id: 'work-project',
            title: '@work',
            status: 'active',
            color: '#2563eb',
            order: 0,
            tagIds: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };
        const workTask: Task = {
            id: 'work-task',
            title: 'Work task',
            status: 'next',
            projectId: workProject.id,
            tags: [],
            contexts: ['@work'],
            createdAt: nowIso,
            updatedAt: nowIso,
        };
        const homeTask: Task = {
            id: 'home-task',
            title: 'Home task',
            status: 'next',
            tags: [],
            contexts: ['@home'],
            createdAt: nowIso,
            updatedAt: nowIso,
        };

        useTaskStore.setState({
            tasks: [workTask, homeTask],
            _allTasks: [workTask, homeTask],
            projects: [workProject],
            _allProjects: [workProject],
            areas: [],
            _allAreas: [],
            settings: {},
            highlightTaskId: null,
        });

        const firstRender = renderAgenda();
        selectToolbarOption('Group', 'Context', firstRender);

        const workContextGroup = firstRender.getByRole('button', { name: /@work\s*1/i });
        fireEvent.click(workContextGroup);

        expect(firstRender.getByRole('button', { name: /@work\s*1/i })).toHaveAttribute('aria-expanded', 'false');
        expect(firstRender.queryByText('Work task')).not.toBeInTheDocument();
        expect(firstRender.getByText('Home task')).toBeInTheDocument();

        const persisted = JSON.parse(window.localStorage.getItem(focusViewStateStorageKey) ?? '{}') as {
            collapsedGroups?: Record<string, string[]>;
        };
        expect(persisted.collapsedGroups?.context).toEqual(['context:@work']);
        expect(persisted.collapsedGroups?.project ?? []).toEqual([]);

        selectToolbarOption('Group', 'Project', firstRender);

        expect(firstRender.getByRole('button', { name: /@work\s*1/i })).toHaveAttribute('aria-expanded', 'true');
        expect(firstRender.getByText('Work task')).toBeInTheDocument();

        selectToolbarOption('Group', 'Context', firstRender);
        firstRender.unmount();

        const secondRender = renderAgenda();
        expect(secondRender.getByRole('button', { name: /@work\s*1/i })).toHaveAttribute('aria-expanded', 'false');
        expect(secondRender.queryByText('Work task')).not.toBeInTheDocument();
        expect(secondRender.getByText('Home task')).toBeInTheDocument();
    });

    describe('Today\'s Focus drag reorder', () => {
        const focusTask = (id: string, title: string, focusOrder?: number): Task => ({
            id,
            title,
            status: 'next',
            isFocusedToday: true,
            focusOrder,
            tags: [],
            contexts: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        });

        beforeEach(() => {
            capturedFocusDndProps = {};
        });

        it('orders focused rows by focusOrder in the default sort', () => {

            const taskA = focusTask('task-a', 'Focus A', 1);
            const taskB = focusTask('task-b', 'Focus B', 0);
            const tasks = [taskA, taskB];
            useTaskStore.setState({
                tasks,
                _allTasks: tasks,
                projects: [],
                _allProjects: [],
                areas: [],
                _allAreas: [],
                settings: {},
                highlightTaskId: null,
            });

            const { getByTestId, getAllByRole } = renderAgenda();

            const section = getByTestId('todays-focus-section');
            const titleA = section.querySelector('[data-task-id="task-a"]')!;
            const titleB = section.querySelector('[data-task-id="task-b"]')!;
            expect(titleB.compareDocumentPosition(titleA) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();


            const handles = getAllByRole('button', { name: 'Reorder' });
            expect(handles).toHaveLength(2);
        });

        it('preserves hidden slots across statuses before any manual Focus order exists', async () => {
            const tasks = [
                { ...focusTask('hidden', 'Home waiting'), status: 'waiting' as const, areaId: 'home' },
                { ...focusTask('task-a', 'Focus A'), areaId: 'work' },
                { ...focusTask('task-b', 'Focus B'), areaId: 'work' },
            ];
            const areas = ['work', 'home'].map((id, order) => ({
                id, name: id, order, createdAt: nowIso, updatedAt: nowIso,
            }));
            setAgendaTasks(tasks);
            useTaskStore.setState({ areas, _allAreas: areas, settings: { deviceId: 'test-device' } });
            const { getByTestId } = renderAgenda();
            const rowIds = () => Array.from(getByTestId('todays-focus-section').querySelectorAll('[data-task-id]'))
                .map((row) => row.getAttribute('data-task-id'));
            expect(rowIds()).toEqual(['hidden', 'task-a', 'task-b']);

            act(() => {
                useTaskStore.setState({ settings: { deviceId: 'test-device', filters: { areaIds: ['work'] } } });
            });
            expect(rowIds()).toEqual(['task-a', 'task-b']);
            await act(async () => {
                capturedFocusDndProps.onDragEnd?.({ active: { id: 'task-a' }, over: { id: 'task-b' } });
            });
            expect(rowIds()).toEqual(['task-b', 'task-a']);
            act(() => {
                useTaskStore.setState({ settings: { deviceId: 'test-device', filters: {} } });
            });
            expect(rowIds()).toEqual(['hidden', 'task-b', 'task-a']);
            expect(useTaskStore.getState().tasks.map(({ id, status, isFocusedToday }) => ({ id, status, isFocusedToday })))
                .toEqual(tasks.map(({ id, status, isFocusedToday }) => ({ id, status, isFocusedToday })));
        });

        it('commits a drop through reorderFocusedTasks with the new id order', () => {
            const taskA = focusTask('task-a', 'Focus A', 0);
            const taskB = focusTask('task-b', 'Focus B', 1);
            const tasks = [taskA, taskB];
            useTaskStore.setState({
                tasks,
                _allTasks: tasks,
                projects: [],
                _allProjects: [],
                areas: [],
                _allAreas: [],
                settings: {},
                highlightTaskId: null,
            });
            const reorderSpy = vi
                .spyOn(useTaskStore.getState(), 'reorderFocusedTasks')
                .mockResolvedValue({ success: true });

            renderAgenda();

            expect(capturedFocusDndProps.onDragEnd).toBeTypeOf('function');
            act(() => {
                capturedFocusDndProps.onDragEnd?.({ active: { id: 'task-a' }, over: { id: 'task-b' } });
            });

            expect(reorderSpy).toHaveBeenCalledWith(['task-b', 'task-a']);
        });

        it('renders no drag affordance under a non-default sort', () => {
            const tasks = [focusTask('task-a', 'Focus A', 0), focusTask('task-b', 'Focus B', 1)];
            useTaskStore.setState({
                tasks,
                _allTasks: tasks,
                projects: [],
                _allProjects: [],
                areas: [],
                _allAreas: [],
                settings: {},
                highlightTaskId: null,
            });

            const { getByRole, queryByRole, queryAllByRole } = renderAgenda();
            expect(queryAllByRole('button', { name: 'Reorder' }).length).toBeGreaterThan(0);

            fireEvent.click(getByRole('button', { name: /^Filters$/i }));
            selectToolbarOption('Sort', 'Start date', { getByRole });

            expect(queryByRole('button', { name: 'Reorder' })).toBeNull();
        });

        it('renders no drag affordance while a search query narrows the focus list', () => {


            const tasks = [focusTask('task-a', 'Focus A', 0), focusTask('task-b', 'Focus B', 1)];
            useTaskStore.setState({
                tasks,
                _allTasks: tasks,
                projects: [],
                _allProjects: [],
                areas: [],
                _allAreas: [],
                settings: {},
                highlightTaskId: null,
            });

            const { getByRole, getByPlaceholderText, getByText, queryByRole, queryAllByRole } = renderAgenda();
            expect(queryAllByRole('button', { name: 'Reorder' }).length).toBeGreaterThan(0);

            fireEvent.click(getByRole('button', { name: /^Filters$/i }));
            fireEvent.change(getByPlaceholderText('Search task titles'), { target: { value: 'Focus A' } });


            expect(getByText('Focus A')).toBeInTheDocument();
            expect(queryByRole('button', { name: 'Reorder' })).toBeNull();
        });

        it('renders no drag affordance while filter criteria narrow the focus list', () => {
            const highEnergy: Task = { ...focusTask('task-a', 'Focus A', 0), energyLevel: 'high' };
            const lowEnergy: Task = { ...focusTask('task-b', 'Focus B', 1), energyLevel: 'low' };
            const tasks = [highEnergy, lowEnergy];
            useTaskStore.setState({
                tasks,
                _allTasks: tasks,
                projects: [],
                _allProjects: [],
                areas: [],
                _allAreas: [],
                settings: {},
                highlightTaskId: null,
            });

            const { getByRole, getByText, queryByRole, queryAllByRole } = renderAgenda();
            expect(queryAllByRole('button', { name: 'Reorder' }).length).toBeGreaterThan(0);

            fireEvent.click(getByRole('button', { name: /^Filters$/i }));
            fireEvent.click(getByRole('button', { name: 'Energy Level' }));
            fireEvent.click(getByRole('button', { name: 'High energy' }));

            expect(getByText('Focus A')).toBeInTheDocument();
            expect(queryByRole('button', { name: 'Reorder' })).toBeNull();
        });
    });


    it('reports a failed focus-star write', async () => {
        const updateTask = vi.fn().mockResolvedValue({ success: false, error: 'Disk full' });
        useTaskStore.setState({ updateTask } as never);
        useUiStore.setState({ toasts: [] });

        const { getByLabelText } = renderAgenda();

        await act(async () => {
            fireEvent.click(getByLabelText('Remove from focus'));
        });

        await waitFor(() => {
            expect(useUiStore.getState().toasts.map((toast) => toast.message)).toContain('Disk full');
        });
    });
});

describe('AgendaView in Focus mode', () => {
    const otherTask = makeAgendaTask('other-task', 'Other task');
    const initialUiState = useUiStore.getState();

    beforeEach(() => {
        window.localStorage.removeItem(focusViewStateStorageKey);
        setAgendaTasks([focusedTask, otherTask]);
    });

    afterEach(() => {
        useUiStore.setState(initialUiState, true);
    });

    const setFocusMode = (value: boolean) => act(() => useUiStore.getState().setFocusMode(value));

    it('shows only the Focus title, count and sections, then restores the toolbar on exit (#1302)', () => {
        const view = renderAgenda();
        setFocusMode(true);

        expect(view.getByRole('heading', { name: 'Focus' })).toBeInTheDocument();
        expect(view.getByText('Focused task')).toBeInTheDocument();
        expect(view.queryByRole('button', { name: /^Filters/ })).not.toBeInTheDocument();
        expect(view.queryByRole('button', { name: 'Select' })).not.toBeInTheDocument();
        expect(view.queryByRole('combobox', { name: 'Sort' })).not.toBeInTheDocument();
        expect(view.queryByRole('combobox', { name: 'Group' })).not.toBeInTheDocument();
        expect(view.queryByRole('button', { name: /^(Show|Hide) details$/ })).not.toBeInTheDocument();

        setFocusMode(false);

        expect(view.getByRole('button', { name: /^Filters/ })).toBeInTheDocument();
        expect(view.getByRole('button', { name: 'Select' })).toBeInTheDocument();
        expect(view.getByRole('combobox', { name: 'Sort' })).toBeInTheDocument();
    });

    it('hides the filter panel but keeps a Clear chip while a search narrows Focus (#1302)', () => {
        const view = renderAgenda();
        fireEvent.click(view.getByRole('button', { name: /^Filters$/i }));
        fireEvent.change(view.getByPlaceholderText('Search task titles'), { target: { value: 'Focused' } });
        expect(view.queryByText('Other task')).not.toBeInTheDocument();

        setFocusMode(true);

        expect(view.queryByPlaceholderText('Search task titles')).not.toBeInTheDocument();
        const chip = view.getByTestId('focus-mode-filter-chip');
        fireEvent.click(within(chip).getByRole('button', { name: /^Clear: / }));
        expect(view.getByText('Other task')).toBeInTheDocument();
        expect(view.queryByTestId('focus-mode-filter-chip')).not.toBeInTheDocument();
    });
});
