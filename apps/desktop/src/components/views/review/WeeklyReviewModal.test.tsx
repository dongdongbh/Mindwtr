import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetForTests, safeFormatDate, useTaskStore, type Project, type Task } from '@mindwtr/core';

import { WeeklyReviewGuideModal } from './WeeklyReviewModal';
import { BackToReviewLink } from './BackToReviewLink';
import { fetchExternalCalendarEvents } from '../../../lib/external-calendar-events';
import { useCalendarExternalEvents } from '../calendar/use-calendar-external-events';
import { reportError } from '../../../lib/report-error';
import { useUiStore } from '../../../store/ui-store';

vi.mock('../../../contexts/language-context', () => ({
    useLanguage: () => ({
        language: 'en',
        t: (key: string) => ({
            'review.title': 'Weekly Review',
            'review.inboxZero': 'Inbox Zero',
            'review.inboxZeroDesc': 'tasks in your inbox',
            'review.inboxEmpty': 'Inbox empty',
            'review.inboxStep': 'Inbox',
            'review.staleStep': 'Stale Items',
            'review.calendarStep': 'Calendar',
            'review.waitingStep': 'Waiting For',
            'review.contexts': 'Contexts',
            'review.projectsStep': 'Projects',
            'review.somedayStep': 'Someday',
            'review.notDueYet': 'Not due yet',
            'viewSections.noSection': 'No section',
            'review.allDone': 'All Done',
            'review.allDoneDesc': 'Nice work.',
            'review.complete': 'Review Complete!',
            'review.completeDesc': 'Nice work this week.',
            'review.summaryInboxEmpty': 'Inbox is empty.',
            'review.weekHeading': 'This week',
            'review.noArea': 'No area',
            'list.details': 'Details',
            'list.groupByArea': 'Area',
            'taskEdit.noProjectOption': 'No Project',
            'review.weekCompletedCount': '{{count}} action(s) completed this week',
            'review.weekProjectsMovedCount': '{{count}} project(s) moved forward',
            'review.weekEstimatedTasksCount': '{{count}} completed task(s) had an estimate',
            'review.weekEstimatedTotal': 'Estimated: {{duration}}',
            'review.weekTrackedTotal': 'Tracked on those tasks: {{duration}}',
            'review.finish': 'Finish',
            'shareCard.action': 'Share my reflection',
            'review.step': 'Step',
            'review.of': 'of',
            'mindSweep.title': 'Mind Sweep',
            'mindSweep.intro': 'Capture anything on your mind.',
            'common.close': 'Close',
            'common.cancel': 'Cancel',
            'common.back': 'Back',
            'common.next': 'Next',
            'projects.addTask': 'Add task',
            'projects.nextActionPromptComplete': 'Complete project',
            'projects.completeConfirm': 'Mark this project completed and finish all its tasks?',
            'projects.archiveFailed': 'Failed to archive project',
            'projects.reactivate': 'Reactivate',
        }[key] ?? key),
    }),
}));

vi.mock('../../../lib/external-calendar-events', () => ({
    fetchExternalCalendarEvents: vi.fn(async () => ({ calendars: [], events: [], warnings: [] })),
    summarizeExternalCalendarWarnings: vi.fn(() => null),
}));

vi.mock('../../TaskItem', () => ({
    TaskItem: ({ task }: { task: Task }) => <div data-testid={`task-${task.id}`}>{task.title}</div>,
}));

vi.mock('../InboxProcessor', () => ({
    InboxProcessor: () => <div data-testid="inbox-processor" />,
}));

vi.mock('../../MindSweepModal', () => ({
    MindSweepLauncher: () => <div data-testid="mind-sweep-launcher" />,
}));

const promptText = vi.hoisted(() => ({ current: 'Pack bags' }));

vi.mock('../../PromptModal', () => ({
    PromptModal: ({ isOpen, secondaryLabel, onSecondary }: { isOpen: boolean; secondaryLabel?: string; onSecondary?: (value: string) => void }) => (
        isOpen && onSecondary ? <button type="button" onClick={() => onSecondary(promptText.current)}>{secondaryLabel}</button> : null
    ),
}));

vi.mock('../../../lib/report-error', () => ({ reportError: vi.fn() }));

vi.mock('../../ShareCardDialog', () => ({
    ShareCardDialog: ({ onClose, reviewDate }: { onClose: () => void; reviewDate: string }) => (
        <div role="dialog" aria-label="My weekly reflection" data-review-date={reviewDate}>
            <button type="button" onClick={onClose}>Close share</button>
        </div>
    ),
}));

const now = '2026-02-01T00:00:00.000Z';
const storageKey = 'mindwtr:weeklyReview:currentStep';
const initialTaskState = useTaskStore.getState();

const makeTask = (overrides: Partial<Task>): Task => ({
    id: 'task-1',
    title: 'Task',
    status: 'next',
    createdAt: now,
    updatedAt: now,
    ...overrides,
} as Task);

describe('WeeklyReviewGuideModal', () => {
    beforeEach(() => {
        vi.useRealTimers();
        resetForTests();
        window.localStorage.clear();
        vi.mocked(fetchExternalCalendarEvents).mockResolvedValue({ calendars: [], events: [], warnings: [] });
        useTaskStore.setState(initialTaskState, true);
        useTaskStore.setState({
            _allTasks: [],
            _allProjects: [],
            _allSections: [],
            _allAreas: [],
            _allPeople: [],
            settings: { gtd: { weeklyReview: { includeContextStep: true } } },
            addProject: vi.fn(),
            updateProject: vi.fn(),
            updateTask: vi.fn(),
            deleteTask: vi.fn(),
            batchUpdateTasks: vi.fn(),
        });
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('does not close the review for IME Escape', () => {
        const onClose = vi.fn();
        render(<WeeklyReviewGuideModal onClose={onClose} />);
        fireEvent.keyDown(window, { key: 'Escape', isComposing: true });
        fireEvent.keyDown(window, { key: 'Escape', keyCode: 229 });
        expect(onClose).not.toHaveBeenCalled();
        fireEvent.keyDown(window, { key: 'Escape' });
        expect(onClose).toHaveBeenCalledOnce();
    });

    it('lands on the all-clear step when nothing needs review', () => {
        render(<WeeklyReviewGuideModal onClose={vi.fn()} />);

        expect(screen.getByRole('heading', { level: 2, name: 'Review Complete!' })).toBeInTheDocument();
        expect(screen.queryByText('This week')).not.toBeInTheDocument();
    });

    it('shows empty Someday projects in section order and keeps future actions under their section disclosure', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date(2026, 2, 4, 12));
        const updateProject = vi.fn(initialTaskState.updateProject);
        useTaskStore.setState({
            _allProjects: [{
                id: 'parked', title: 'Empty Someday project', status: 'someday', color: '#3B82F6',
                order: 0, tagIds: [], createdAt: now, updatedAt: now, viewSectionIds: { someday: 'trips' },
            }],
            _allTasks: [
                makeTask({ id: 'future', title: 'Read in April', status: 'someday', reviewAt: '2026-04-01', viewSectionIds: { someday: 'books' } }),
                makeTask({ id: 'fallback', title: 'Unsectioned action', status: 'someday', viewSectionIds: { someday: 'missing' } }),
            ],
            settings: { gtd: { viewSections: { someday: [
                { id: 'books', title: 'Books', order: 2 },
                { id: 'trips', title: 'Trips', order: 1 },
            ] } } },
            updateProject,
        });
        render(<WeeklyReviewGuideModal onClose={vi.fn()} />);

        const summary = screen.getByText('Trips (1)');
        expect(Array.from(screen.getByRole('dialog').querySelectorAll('details > summary')).map((node) => node.textContent))
            .toEqual(['Trips (1)', 'Books (1)', 'Not due yet (1)', 'No section (1)']);
        expect(screen.getByText('Unsectioned action')).toBeVisible();
        expect(screen.getByText('Empty Someday project')).toBeVisible();
        expect(screen.queryByText('Read in April')).not.toBeInTheDocument();

        fireEvent.click(summary);
        expect(screen.getByText('Empty Someday project')).not.toBeVisible();
        fireEvent.click(summary);
        fireEvent.click(screen.getByText('Not due yet (1)'));
        expect(await screen.findByText('Read in April')).toBeVisible();
        expect(updateProject).not.toHaveBeenCalled();

        fireEvent.click(screen.getByRole('button', { name: 'Reactivate' }));
        await waitFor(() => expect(useTaskStore.getState()._allProjects[0].status).toBe('active'));
    });

    it('lists Waiting projects in the Waiting step and keeps future ones under Not due yet', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date(2026, 2, 4, 12));
        window.localStorage.setItem(storageKey, JSON.stringify({ step: 'waiting', startedAt: new Date(2026, 2, 4, 9).toISOString() }));
        useTaskStore.setState({
            _allProjects: [
                { id: 'blocked', title: 'Kitchen remodel', status: 'waiting', color: '#3B82F6', order: 0, tagIds: [], createdAt: now, updatedAt: now },
                { id: 'later', title: 'Visa renewal', status: 'waiting', color: '#3B82F6', order: 1, tagIds: [], reviewAt: '2026-04-01', createdAt: now, updatedAt: now },
            ],
            _allTasks: [],
            settings: { weekStart: 'monday' },
            updateProject: initialTaskState.updateProject,
        });
        render(<WeeklyReviewGuideModal onClose={vi.fn()} />);

        expect(screen.getByRole('heading', { level: 1, name: 'Waiting For' })).toBeInTheDocument();
        expect(screen.queryByText('review.waitingEmpty')).not.toBeInTheDocument();
        expect(screen.getByText('Kitchen remodel')).toBeVisible();
        expect(screen.queryByText('Visa renewal')).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Not due yet (1)' }));
        expect(screen.getByText('Visa renewal')).toBeVisible();

        fireEvent.click(screen.getAllByRole('button', { name: 'Reactivate' })[0]);
        await waitFor(() => expect(useTaskStore.getState()._allProjects.find((project) => project.id === 'blocked')?.status).toBe('active'));
    });

    const seedProjects = (tasks: Task[] = []) => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date(2026, 6, 15, 10));
        const projects: Project[] = ['Finish me', 'Keep reviewing'].map((title, index) => ({
            id: `project-${index}`, title, status: 'active', color: '#3B82F6',
            order: index, tagIds: [], createdAt: now, updatedAt: now,
        }));
        const updateProject = vi.fn(initialTaskState.updateProject);
        useTaskStore.setState({ _allTasks: tasks, _allProjects: projects, updateProject });
        window.localStorage.setItem(storageKey, JSON.stringify({ step: 'projects', startedAt: new Date().toISOString() }));
        return updateProject;
    };
    it('keeps default project review dots monochrome only in E-Ink', () => {
        seedProjects();
        useTaskStore.setState((state) => ({ settings: { ...state.settings, theme: 'eink' },
            _allProjects: state._allProjects.map((project) => ({ ...project, color: '#94a3b8' })) }));
        render(<WeeklyReviewGuideModal onClose={vi.fn()} />);
        const heading = screen.getByRole('heading', { level: 3, name: 'Finish me' });
        expect(heading.parentElement?.querySelector('.rounded-full')).toHaveStyle({ backgroundColor: '#000000' });
        expect(useTaskStore.getState()._allProjects[0].color).toBe('#94a3b8');
    });

    it('keeps the full sequential plan behind a collapsed disclosure without writing task data', () => {
        const tasks = [
            makeTask({ id: 'head', title: 'Waiting head', status: 'waiting', projectId: 'project-0', order: 0 }),
            makeTask({ id: 'tail', title: 'Later tail', projectId: 'project-0', order: 1 }),
        ];
        seedProjects(tasks);
        useTaskStore.setState((state) => ({ _allProjects: state._allProjects.map((project) => ({ ...project, isSequential: true })) }));
        render(<WeeklyReviewGuideModal onClose={vi.fn()} />);
        expect(screen.getByTestId('task-head')).toBeInTheDocument();
        expect(screen.queryByTestId('task-tail')).not.toBeInTheDocument();
        const disclosure = screen.getByRole('button', { name: 'projects.laterInSequence (1)' });
        expect(disclosure).toHaveAttribute('aria-expanded', 'false');
        fireEvent.click(disclosure);
        expect(screen.getByTestId('task-tail')).toBeInTheDocument();
        fireEvent.click(disclosure);
        expect(screen.queryByTestId('task-tail')).not.toBeInTheDocument();
        expect(useTaskStore.getState().updateTask).not.toHaveBeenCalled();
        expect(useTaskStore.getState()._allTasks).toEqual(tasks);
    });

    it('unfolds the later steps when Save & edit adds a step that waits for its turn', async () => {
        seedProjects([makeTask({ id: 'head', title: 'Book flights', projectId: 'project-0', order: 0 })]);
        useTaskStore.setState((state) => ({
            _allProjects: state._allProjects.map((project) => ({ ...project, isSequential: true })),
            addTask: vi.fn(async (title: string, props?: Partial<Task>) => {
                useTaskStore.setState((current) => ({
                    _allTasks: [...current._allTasks, makeTask({ ...props, id: 'created', title, order: 1 })],
                }));
                return { success: true, id: 'created' };
            }),
        }));
        render(<WeeklyReviewGuideModal onClose={vi.fn()} />);
        const card = screen.getByRole('heading', { level: 3, name: 'Finish me' }).parentElement!.parentElement!;
        fireEvent.click(within(card).getByRole('button', { name: 'Add task' }));
        fireEvent.click(screen.getByRole('button', { name: 'quickAdd.saveAndEdit' }));
        expect(await screen.findByTestId('task-created')).toBeInTheDocument();
        expect(useUiStore.getState().editingTaskId).toBe('created');
        act(() => useUiStore.setState({ editingTaskId: null }));
    });

    it.each([
        ['reference', 'project-0', 'projects', 'created'],
        ['done', null, 'done', null],
    ])('leaves the review to show a new %s task, which the review does not list', async (status, returnProjectId, view, editingTaskId) => {
        seedProjects();
        promptText.current = `Pack bags /${status}`;
        useTaskStore.setState({
            addTask: vi.fn(async (title: string, props?: Partial<Task>) => {
                useTaskStore.setState((current) => ({ _allTasks: [...current._allTasks, makeTask({ ...props, id: 'created', title })] }));
                return { success: true, id: 'created' };
            }),
        });
        const navigated: unknown[] = [];
        const onNavigate = (event: Event) => navigated.push((event as CustomEvent).detail.view);
        window.addEventListener('mindwtr:navigate', onNavigate);
        const onClose = vi.fn();
        render(<WeeklyReviewGuideModal onClose={onClose} />);
        const card = screen.getByRole('heading', { level: 3, name: 'Finish me' }).parentElement!.parentElement!;
        fireEvent.click(within(card).getByRole('button', { name: 'Add task' }));
        fireEvent.click(screen.getByRole('button', { name: 'quickAdd.saveAndEdit' }));
        await waitFor(() => expect(navigated).toEqual([view]));
        window.removeEventListener('mindwtr:navigate', onNavigate);
        promptText.current = 'Pack bags';
        expect(onClose).toHaveBeenCalledOnce();
        expect(useUiStore.getState().editingTaskId).toBe(editingTaskId);
        expect(useUiStore.getState().weeklyReviewReturn.projectId).toBe(returnProjectId);
        act(() => useUiStore.setState({ editingTaskId: null, weeklyReviewReturn: { projectId: null, reopenRequested: false } }));
    });

    it('removes a retained stale Next row when a reorder blocks it again', () => {
        const tasks = [
            makeTask({ id: 'first', title: 'Stale first', projectId: 'project-0', order: 0 }),
            makeTask({ id: 'waiting', title: 'Waiting blocker', status: 'waiting', projectId: 'project-0', order: 1 }),
        ];
        seedProjects(tasks);
        useTaskStore.setState((state) => ({ _allProjects: state._allProjects.map((project) => ({ ...project, isSequential: true })) }));
        window.localStorage.setItem(storageKey, JSON.stringify({ step: 'stale', startedAt: new Date().toISOString() }));
        render(<WeeklyReviewGuideModal onClose={vi.fn()} />);
        expect(screen.getByTestId('task-first')).toBeInTheDocument();
        act(() => useTaskStore.setState({ _allTasks: tasks.map((task) => ({ ...task, order: task.id === 'waiting' ? 0 : 1 })) }));
        expect(screen.queryByTestId('task-first')).not.toBeInTheDocument();
    });

    const completeFirstProject = () => {
        const card = screen.getByRole('heading', { level: 3, name: 'Finish me' }).parentElement!.parentElement!;
        fireEvent.click(within(card).getByRole('button', { name: 'Complete project' }));
    };

    it.each(['empty', 'done', 'reference', 'deleted'] as const)('completes a project with %s tasks through the existing lifecycle and keeps reviewing', async (kind) => {
        const tasks = kind === 'empty' ? [] : [makeTask({
            id: 'child', projectId: 'project-0', status: kind === 'done' ? 'done' : kind === 'reference' ? 'reference' : 'next',
            ...(kind === 'deleted' ? { deletedAt: now } : {}),
        })];
        const updateProject = seedProjects(tasks);
        const onClose = vi.fn();
        render(<WeeklyReviewGuideModal onClose={onClose} />);

        completeFirstProject();

        await waitFor(() => expect(updateProject).toHaveBeenCalledWith('project-0', { status: 'archived' }, 'complete'));
        expect(screen.queryByText('Mark this project completed and finish all its tasks?')).not.toBeInTheDocument();
        const completedProject = useTaskStore.getState()._allProjects.find((project) => project.id === 'project-0');
        expect(completedProject?.status).toBe('archived');
        expect(completedProject?.cancelledAt).toBeUndefined();
        expect(screen.queryByRole('heading', { name: 'Finish me' })).not.toBeInTheDocument();
        expect(screen.getByRole('heading', { level: 1, name: 'Projects' })).toBeInTheDocument();
        expect(JSON.parse(window.localStorage.getItem(storageKey) ?? '{}').step).toBe('projects');
        expect(onClose).not.toHaveBeenCalled();
    });

    it('confirms and completes a deferred unfinished section task absent from the review cards', async () => {
        const deferred = makeTask({ id: 'deferred', title: 'Hidden deferred task', sectionId: 'section', startTime: '2027-01-01' });
        const updateProject = seedProjects([deferred]);
        useTaskStore.setState({ _allSections: [{
            id: 'section', projectId: 'project-0', title: 'Section', order: 0, createdAt: now, updatedAt: now,
        }] });
        render(<WeeklyReviewGuideModal onClose={vi.fn()} />);
        expect(screen.queryByTestId('task-deferred')).not.toBeInTheDocument();

        completeFirstProject();

        const confirmation = screen.getByRole('dialog', { name: 'Finish me' });
        expect(within(confirmation).getByText('Mark this project completed and finish all its tasks?')).toBeInTheDocument();
        expect(updateProject).not.toHaveBeenCalled();
        fireEvent.click(within(confirmation).getByRole('button', { name: 'Complete project' }));

        await waitFor(() => expect(updateProject).toHaveBeenCalledTimes(1));
        expect(useTaskStore.getState()._allTasks.find((task) => task.id === 'deferred')).toMatchObject({
            status: 'done', projectId: 'project-0', projectArchivedAt: expect.any(String),
        });
    });

    it('opens a stale project to show its tasks, add one, or open it in Projects (#1459)', () => {
        seedProjects([makeTask({ id: 'child', title: 'Call the vendor', projectId: 'project-0', updatedAt: '2026-07-14T10:00:00.000Z' })]);
        window.localStorage.setItem(storageKey, JSON.stringify({ step: 'stale', startedAt: new Date().toISOString() }));
        const onClose = vi.fn();
        const navigated: string[] = [];
        const onNavigate = (event: Event) => navigated.push((event as CustomEvent<{ view: string }>).detail.view);
        window.addEventListener('mindwtr:navigate', onNavigate);
        render(<WeeklyReviewGuideModal onClose={onClose} />);

        const card = screen.getByRole('button', { name: /Finish me/ });
        expect(card).toHaveAttribute('aria-expanded', 'false');
        expect(screen.queryByTestId('task-child')).not.toBeInTheDocument();
        fireEvent.click(card);
        expect(card).toHaveAttribute('aria-expanded', 'true');
        expect(screen.getByTestId('task-child')).toHaveTextContent('Call the vendor');
        expect(screen.getByRole('button', { name: 'Add task' })).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'task.aria.openProject' }));
        window.removeEventListener('mindwtr:navigate', onNavigate);
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(useUiStore.getState().projectView.selectedProjectId).toBe('project-0');
        expect(navigated).toEqual(['projects']);
    });

    it('offers a way back to the review on the project it opened (#1459)', () => {
        seedProjects([]);
        window.localStorage.setItem(storageKey, JSON.stringify({ step: 'projects', startedAt: new Date().toISOString() }));
        const navigated: string[] = [];
        const onNavigate = (event: Event) => navigated.push((event as CustomEvent<{ view: string }>).detail.view);
        window.addEventListener('mindwtr:navigate', onNavigate);
        const { unmount } = render(<WeeklyReviewGuideModal onClose={vi.fn()} />);
        fireEvent.click(screen.getAllByRole('button', { name: 'task.aria.openProject' })[0]);
        unmount();

        const other = render(<BackToReviewLink projectId="another-project" label="Back to weekly review" />);
        expect(screen.queryByRole('button', { name: 'Back to weekly review' })).not.toBeInTheDocument();
        other.unmount();

        render(<BackToReviewLink projectId="project-0" label="Back to weekly review" />);
        fireEvent.click(screen.getByRole('button', { name: 'Back to weekly review' }));
        window.removeEventListener('mindwtr:navigate', onNavigate);
        expect(navigated).toEqual(['projects', 'review']);
        expect(useUiStore.getState().weeklyReviewReturn).toEqual({ projectId: null, reopenRequested: true });
        useUiStore.getState().setWeeklyReviewReturn({ projectId: null, reopenRequested: false });
    });

    it('opens the next step at its top (#1471)', () => {
        useTaskStore.setState({
            _allTasks: [makeTask({ id: 'inbox-1', title: 'Inbox task', status: 'inbox' })],
        });
        render(<WeeklyReviewGuideModal onClose={vi.fn()} />);
        const scroller = document.querySelector<HTMLElement>('.flex-1.overflow-y-auto')!;
        Object.defineProperty(scroller, 'scrollTop', { value: 480, writable: true, configurable: true });
        fireEvent.click(screen.getByRole('button', { name: 'review.nextStepBtn' }));
        expect(scroller.scrollTop).toBe(0);
    });

    it('keeps the projects step after the final project is completed until the reviewer advances', async () => {
        seedProjects();
        useTaskStore.setState({ _allProjects: [useTaskStore.getState()._allProjects[0]] });
        const onClose = vi.fn();
        render(<WeeklyReviewGuideModal onClose={onClose} />);

        completeFirstProject();

        await waitFor(() => expect(screen.queryByRole('heading', { name: 'Finish me' })).not.toBeInTheDocument());
        expect(screen.getByRole('heading', { level: 1, name: 'Projects' })).toBeInTheDocument();
        expect(JSON.parse(window.localStorage.getItem(storageKey) ?? '{}').step).toBe('projects');
        expect(onClose).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'review.nextStepBtn' }));
        expect(screen.getByRole('heading', { level: 2, name: 'Review Complete!' })).toBeInTheDocument();
    });

    it('does not complete a project removed while its confirmation was open', async () => {
        const updateProject = seedProjects([makeTask({ projectId: 'project-0' })]);
        render(<WeeklyReviewGuideModal onClose={vi.fn()} />);
        completeFirstProject();
        act(() => useTaskStore.setState({
            _allProjects: useTaskStore.getState()._allProjects.map((project) => project.id === 'project-0' ? { ...project, deletedAt: now } : project),
        }));
        fireEvent.click(within(screen.getByRole('dialog', { name: 'Finish me' })).getByRole('button', { name: 'Complete project' }));

        await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Finish me' })).not.toBeInTheDocument());
        expect(updateProject).not.toHaveBeenCalled();
    });

    it('checks the current underlying tasks at activation and leaves everything unchanged when confirmation is canceled', async () => {
        const updateProject = seedProjects();
        render(<WeeklyReviewGuideModal onClose={vi.fn()} />);
        const lateTask = makeTask({ id: 'late', title: 'Later task', projectId: 'project-0', status: 'someday', startTime: '2027-01-01' });
        act(() => useTaskStore.setState({ _allTasks: [lateTask] }));

        completeFirstProject();
        fireEvent.click(within(screen.getByRole('dialog', { name: 'Finish me' })).getByRole('button', { name: 'Cancel' }));

        await waitFor(() => expect(screen.getAllByRole('button', { name: 'Complete project' })[0]).toBeEnabled());
        expect(updateProject).not.toHaveBeenCalled();
        expect(useTaskStore.getState()._allTasks).toEqual([lateTask]);
        expect(useTaskStore.getState()._allProjects[0].status).toBe('active');
        expect(screen.getByRole('heading', { level: 1, name: 'Projects' })).toBeInTheDocument();
    });

    it.each(['result', 'rejection'] as const)('reports a failed completion %s and lets the reviewer retry', async (failure) => {
        seedProjects();
        vi.mocked(reportError).mockClear();
        const updateProject = failure === 'result'
            ? vi.fn(async () => ({ success: false as const, error: 'Save failed' }))
            : vi.fn(async () => { throw new Error('Save failed'); });
        useTaskStore.setState({ updateProject });
        const onClose = vi.fn();
        render(<WeeklyReviewGuideModal onClose={onClose} />);

        completeFirstProject();

        await waitFor(() => expect(reportError).toHaveBeenCalledWith(
            'Failed to complete project during weekly review', expect.any(Error), { userMessage: 'Failed to archive project' },
        ));
        expect(screen.getAllByRole('button', { name: 'Complete project' })[0]).toBeEnabled();
        expect(screen.getByRole('heading', { level: 3, name: 'Finish me' })).toBeInTheDocument();
        expect(useTaskStore.getState()._allProjects[0].status).toBe('active');
        expect(onClose).not.toHaveBeenCalled();
    });

    it('waits for completion and prevents duplicate writes while it is pending', async () => {
        seedProjects();
        let resolve!: (value: { success: true }) => void;
        const updateProject = vi.fn(() => new Promise<{ success: true }>((done) => { resolve = done; }));
        useTaskStore.setState({ updateProject });
        render(<WeeklyReviewGuideModal onClose={vi.fn()} />);

        completeFirstProject();
        expect(screen.getAllByRole('button', { name: 'Complete project' }).every((button) => button.hasAttribute('disabled'))).toBe(true);
        completeFirstProject();
        expect(updateProject).toHaveBeenCalledTimes(1);

        await act(async () => resolve({ success: true }));

        expect(screen.getAllByRole('button', { name: 'Complete project' })[0]).toBeEnabled();
    });

    it('honors calendar toggles and disabled sources when loading the calendar step', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date(2026, 9, 11, 23, 30));
        const visibleRange = { start: new Date(), end: new Date() };
        const calendars = ['visible', 'feed', 'feed#category', 'macos:work', 'disabled'].map((id) => ({
            id, name: id, url: '', enabled: id !== 'disabled',
        }));
        const start = new Date();

        start.setHours(12, 0, 0, 0);
        const end = new Date(start.getTime() + 60 * 60 * 1000);
        const events = calendars.map((calendar) => ({
            id: `${calendar.id}-event`, sourceId: calendar.id, title: `${calendar.id} appointment`,
            start: start.toISOString(), end: end.toISOString(), allDay: false,
        }));
        vi.mocked(fetchExternalCalendarEvents).mockResolvedValue({ calendars, events, warnings: [] });
        const mainCalendar = renderHook(() => useCalendarExternalEvents({ filterQuery: '', visibleRange }));
        await waitFor(() => expect(mainCalendar.result.current.externalCalendars).toHaveLength(5));
        act(() => {
            for (const id of ['feed', 'feed#category', 'macos:work']) mainCalendar.result.current.toggleExternalCalendar(id);
        });
        mainCalendar.unmount();

        useTaskStore.setState({ _allTasks: [makeTask({ status: 'inbox' })] });
        render(<WeeklyReviewGuideModal onClose={vi.fn()} />);
        await act(async () => {});
        fireEvent.click(screen.getByRole('button', { name: 'review.nextStepBtn' }));
        await waitFor(() => expect(screen.getByText('visible appointment')).toBeInTheDocument());
        const expand = screen.queryByRole('button', { name: '+3 common.more' });
        if (expand) fireEvent.click(expand);
        for (const id of ['feed', 'feed#category', 'macos:work', 'disabled']) {
            expect(screen.queryByText(`${id} appointment`)).not.toBeInTheDocument();
        }
        expect(window.localStorage.getItem('mindwtr.calendar.hiddenExternalCalendars')).toBe(
            JSON.stringify(['feed', 'feed#category', 'macos:work']),
        );
    });

    it('skips the calendar step when every calendar is switched off', async () => {
        useTaskStore.setState({ _allTasks: [makeTask({ status: 'inbox' })] });
        window.localStorage.setItem('mindwtr.calendar.hiddenExternalCalendars', JSON.stringify(['macos:work']));
        vi.mocked(fetchExternalCalendarEvents).mockResolvedValue({
            calendars: [{ id: 'macos:work', name: 'Work', url: '', enabled: true }],
            events: [{
                id: 'work-event', sourceId: 'macos:work', title: 'Hidden appointment',
                start: new Date().toISOString(), end: new Date(Date.now() + 60 * 60 * 1000).toISOString(), allDay: false,
            }],
            warnings: [],
        });
        render(<WeeklyReviewGuideModal onClose={vi.fn()} />);
        await act(async () => {});
        act(() => useTaskStore.setState({ _allTasks: [] }));
        expect(screen.getByRole('heading', { level: 2, name: 'Review Complete!' })).toBeInTheDocument();
        expect(screen.queryByText('Hidden appointment')).not.toBeInTheDocument();
    });

    it('offers sharing only from the final reflection without finishing the review', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 8, 12, 12, 0, 0));
        const onClose = vi.fn();
        render(<WeeklyReviewGuideModal onClose={onClose} />);

        fireEvent.click(screen.getByRole('button', { name: 'Share my reflection' }));
        expect(screen.getByRole('dialog', { name: 'My weekly reflection' })).toHaveAttribute(
            'data-review-date',
            'September 12, 2026',
        );

        fireEvent.click(screen.getByRole('button', { name: 'Close share' }));
        expect(screen.queryByRole('dialog', { name: 'My weekly reflection' })).not.toBeInTheDocument();
        expect(onClose).not.toHaveBeenCalled();

        vi.setSystemTime(new Date(2026, 8, 13, 12, 0, 0));
        fireEvent.click(screen.getByRole('button', { name: 'Share my reflection' }));
        expect(screen.getByRole('dialog', { name: 'My weekly reflection' })).toHaveAttribute(
            'data-review-date',
            'September 12, 2026',
        );
    });

    it('shows this week\'s completion, project, estimate, and tracked totals', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date(2026, 2, 4, 12, 0, 0));
        useTaskStore.setState({
            _allTasks: [
                makeTask({
                    id: 'done-with-estimate',
                    title: 'File invoices',
                    status: 'done',
                    completedAt: new Date(2026, 2, 3, 9, 0, 0).toISOString(),
                    projectId: 'archived-project',
                    timeEstimate: '1hr',
                    timeSpentMinutes: 45,
                }),
                makeTask({
                    id: 'done-without-estimate',
                    title: 'Renew membership',
                    status: 'done',
                    completedAt: new Date(2026, 2, 3, 10, 0, 0).toISOString(),
                }),
            ],
            _allProjects: [{
                id: 'archived-project',
                title: 'Archived project',
                status: 'archived',
                color: '#3B82F6',
                order: 0,
                tagIds: [],
                areaId: 'work',
                createdAt: now,
                updatedAt: now,
            }],
            _allAreas: [{ id: 'work', name: 'Work', order: 0, createdAt: now, updatedAt: now }],
            settings: {
                weekStart: 'monday',
                features: { timeEstimates: true, pomodoro: true },
                gtd: {
                    weeklyReview: { includeContextStep: true },
                    pomodoro: { linkTask: true },
                },
            },
        });

        render(<WeeklyReviewGuideModal onClose={vi.fn()} />);

        expect(screen.getByText('This week')).toBeInTheDocument();
        expect(screen.getByText('2 action(s) completed this week')).toBeInTheDocument();
        expect(screen.getByText('1 project(s) moved forward')).toBeInTheDocument();
        expect(screen.getByText('1 completed task(s) had an estimate')).toBeInTheDocument();
        expect(screen.getByText('Estimated: 1h')).toBeInTheDocument();
        expect(screen.getByText('Tracked on those tasks: 45m')).toBeInTheDocument();
        expect(screen.queryByText('File invoices')).not.toBeInTheDocument();
        fireEvent.click(screen.getByText('Details'));
        const range = [new Date(2026, 2, 2), new Date(2026, 2, 4)].map((day) => safeFormatDate(day, 'PP')).join(' – ');
        expect(await screen.findByText(range)).toBeVisible();
        expect(screen.getByRole('heading', { name: 'Archived project (1)' })).toBeVisible();
        expect(screen.getByRole('heading', { name: 'No Project (1)' })).toBeVisible();
        expect(screen.getByText('File invoices')).toBeVisible();
        fireEvent.click(screen.getByRole('button', { name: 'Area' }));
        expect(screen.getByRole('heading', { name: 'Work (1)' })).toBeVisible();
        expect(screen.getByRole('heading', { name: 'No area (1)' })).toBeVisible();
        expect(screen.getByText('Renew membership')).toBeVisible();
    });

    it('keeps completed titles reachable with bounded pages and full counts', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date(2026, 2, 4, 12));
        const completedAt = new Date(2026, 2, 3, 9).toISOString();
        useTaskStore.setState({
            _allTasks: Array.from({ length: 30 }, (_, index) => makeTask({
                id: `paged-${index}`, title: `Completed action ${String(index).padStart(2, '0')}`, status: 'done', completedAt,
            })),
        });
        render(<WeeklyReviewGuideModal onClose={vi.fn()} />);

        fireEvent.click(screen.getByText('Details'));
        expect(await screen.findByText('Completed action 00')).toBeVisible();
        expect(screen.getByRole('heading', { name: 'No Project (30)' })).toBeVisible();
        expect(screen.queryByText('Completed action 29')).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Next' }));
        expect(screen.getByText('Completed action 29')).toBeVisible();
        expect(screen.getByRole('heading', { name: 'No Project (30)' })).toBeVisible();
        expect(screen.queryByText('Completed action 00')).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Area' }));
        expect(screen.getByText('Completed action 00')).toBeVisible();
        expect(screen.getByRole('heading', { name: 'No area (30)' })).toBeVisible();
        expect(screen.queryByText('Completed action 29')).not.toBeInTheDocument();
    });

    it('keeps estimate lines hidden until time estimates are enabled', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 2, 4, 12, 0, 0));
        useTaskStore.setState({
            _allTasks: [makeTask({
                id: 'done-with-hidden-estimate',
                status: 'done',
                completedAt: new Date(2026, 2, 3, 9, 0, 0).toISOString(),
                timeEstimate: '1hr',
                timeSpentMinutes: 45,
            })],
            settings: {
                weekStart: 'monday',
                features: { timeEstimates: false, pomodoro: true },
                gtd: {
                    weeklyReview: { includeContextStep: true },
                    pomodoro: { linkTask: true },
                },
            },
        });

        render(<WeeklyReviewGuideModal onClose={vi.fn()} />);

        expect(screen.getByText('1 action(s) completed this week')).toBeInTheDocument();
        expect(screen.queryByText('1 completed task(s) had an estimate')).not.toBeInTheDocument();
        expect(screen.queryByText('Estimated: 1h')).not.toBeInTheDocument();
        expect(screen.queryByText('Tracked on those tasks: 45m')).not.toBeInTheDocument();
    });

    it('shows the estimate look-back at defaults, with no features block stored', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 2, 4, 12, 0, 0));
        useTaskStore.setState({
            _allTasks: [makeTask({
                id: 'done-with-estimate',
                status: 'done',
                completedAt: new Date(2026, 2, 3, 9, 0, 0).toISOString(),
                timeEstimate: '1hr',
                timeSpentMinutes: 45,
            })],


            settings: {
                weekStart: 'monday',
                gtd: {
                    weeklyReview: { includeContextStep: true },
                    pomodoro: { linkTask: true },
                },
            },
        });

        render(<WeeklyReviewGuideModal onClose={vi.fn()} />);

        expect(screen.getByText('1 completed task(s) had an estimate')).toBeInTheDocument();
        expect(screen.getByText('Estimated: 1h')).toBeInTheDocument();

        expect(screen.queryByText('Tracked on those tasks: 45m')).not.toBeInTheDocument();
    });

    it('keeps a stale task listed after it is edited during the review (#1262)', () => {
        const staleTask = makeTask({ id: 'stale-1', title: 'Old next action', updatedAt: '2025-10-01T00:00:00.000Z', createdAt: '2025-10-01T00:00:00.000Z' });
        useTaskStore.setState({ _allTasks: [staleTask], tasks: [staleTask] });
        render(<WeeklyReviewGuideModal onClose={vi.fn()} />);

        expect(screen.getByTestId('task-stale-1')).toBeInTheDocument();
        expect(screen.getByText(/days inactive|staleDaysInactive/)).toBeInTheDocument();


        const touched = { ...staleTask, updatedAt: new Date().toISOString() };
        act(() => {
            useTaskStore.setState({ _allTasks: [touched], tasks: [touched] });
        });

        expect(screen.getByTestId('task-stale-1')).toBeInTheDocument();
        expect(screen.queryByText(/days inactive|staleDaysInactive/)).not.toBeInTheDocument();


        const done = { ...touched, status: 'done' as const };
        act(() => {
            useTaskStore.setState({ _allTasks: [done], tasks: [done] });
        });
        expect(screen.queryByTestId('task-stale-1')).not.toBeInTheDocument();
    });

    it('opens on the inbox step when there is an inbox task to process', () => {
        useTaskStore.setState({
            _allTasks: [makeTask({ id: 'inbox-1', title: 'Inbox task', status: 'inbox' })],
        });

        render(<WeeklyReviewGuideModal onClose={vi.fn()} />);

        expect(screen.getByRole('heading', { level: 1, name: 'Inbox' })).toBeInTheDocument();
        expect(screen.getByTestId('task-inbox-1')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'review.back' })).toBeDisabled();
    });

    it('resumes within the configured local review week, preserves Close, and clears on Finish', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 2, 4, 10, 0, 0));
        useTaskStore.setState({
            _allTasks: [
                makeTask({ id: 'inbox-1', title: 'Inbox task', status: 'inbox', updatedAt: new Date(2026, 2, 4).toISOString() }),
                makeTask({ id: 'waiting-1', title: 'Waiting task', status: 'waiting', updatedAt: new Date(2026, 2, 4).toISOString() }),
            ],
            settings: { weekStart: 'monday', gtd: { weeklyReview: { includeContextStep: true } } },
        });
        const onClose = vi.fn();
        const first = render(<WeeklyReviewGuideModal onClose={onClose} />);

        fireEvent.click(screen.getByRole('button', { name: 'review.nextStepBtn' }));
        expect(screen.getByRole('heading', { level: 1, name: 'Waiting For' })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Close' }));
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(JSON.parse(window.localStorage.getItem(storageKey) ?? '{}')).toEqual({
            step: 'waiting',
            startedAt: new Date(2026, 2, 4, 10, 0, 0).toISOString(),
        });

        first.unmount();
        render(<WeeklyReviewGuideModal onClose={vi.fn()} />);
        expect(screen.getByRole('heading', { level: 1, name: 'Waiting For' })).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'review.nextStepBtn' }));
        fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
        expect(window.localStorage.getItem(storageKey)).toBeNull();
    });

    it('ignores a checkpoint from the previous configured review week', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 2, 2, 9, 0, 0));
        window.localStorage.setItem(storageKey, JSON.stringify({
            step: 'completed',
            startedAt: new Date(2026, 2, 1, 16, 0, 0).toISOString(),
        }));
        useTaskStore.setState({
            _allTasks: [makeTask({ id: 'inbox-1', title: 'Inbox task', status: 'inbox' })],
            settings: { weekStart: 'monday', gtd: { weeklyReview: { includeContextStep: true } } },
        });

        render(<WeeklyReviewGuideModal onClose={vi.fn()} />);

        expect(screen.getByRole('heading', { level: 1, name: 'Inbox' })).toBeInTheDocument();
        expect(JSON.parse(window.localStorage.getItem(storageKey) ?? '{}')).toEqual({
            step: 'inbox',
            startedAt: new Date(2026, 2, 2, 9, 0, 0).toISOString(),
        });
    });
});
