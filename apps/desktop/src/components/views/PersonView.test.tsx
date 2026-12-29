import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, waitFor, within } from '@testing-library/react';
import { useTaskStore, type Task } from '@mindwtr/core';

import { LanguageProvider } from '../../contexts/language-context';
import { useTaskListScope } from './list/task-list-scope';
import { PersonView } from './PersonView';

vi.mock('./list/task-list-scope', async (importOriginal) => {
    const original = await importOriginal<typeof import('./list/task-list-scope')>();
    return { ...original, useTaskListScope: vi.fn(original.useTaskListScope) };
});

const initialTaskState = useTaskStore.getState();
const nowIso = '2026-12-13T12:00:00.000Z';

const makeTask = (id: string, overrides: Partial<Task> = {}): Task => ({
    id,
    title: `Task ${id}`,
    status: 'next',
    tags: [],
    contexts: [],
    createdAt: '2026-11-01T12:00:00.000Z',
    updatedAt: nowIso,
    ...overrides,
});

const seed = (tasks: Task[]) => useTaskStore.setState({
    tasks,
    _allTasks: tasks,
    _tasksById: new Map(tasks.map((task) => [task.id, task])),
    projects: [],
    _allProjects: [],
    areas: [],
    _allAreas: [],
    settings: {},
});

const renderPerson = (name = 'Ana Silva') => render(
    <LanguageProvider>
        <PersonView personName={name} />
    </LanguageProvider>,
);

describe('PersonView', () => {
    beforeEach(() => {
        localStorage.clear();
        useTaskStore.setState(initialTaskState, true);
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date(nowIso));
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('lists what you wait for from the person and what to discuss with them, as labelled sections', () => {
        seed([
            makeTask('w1', { title: 'Signed contract', status: 'waiting', assignedTo: 'Ana Silva', waitingSince: '2026-12-01T09:00:00.000Z' }),
            makeTask('n1', { title: 'Ask about the budget', status: 'next', assignedTo: 'ana silva' }),
            makeTask('i1', { title: 'Raise the venue question', status: 'inbox', contexts: ['@Ana Silva'] }),
            makeTask('s1', { title: 'Someday idea', status: 'someday', assignedTo: 'Ana Silva' }),
            makeTask('o1', { title: 'Other person', status: 'waiting', assignedTo: 'Bo' }),
        ]);
        const view = renderPerson();

        expect(view.getByRole('heading', { level: 2, name: 'Ana Silva' })).toBeInTheDocument();
        const waiting = view.getByRole('region', { name: 'Waiting For (1)' });
        expect(within(waiting).getByText('Signed contract')).toBeInTheDocument();
        expect(within(waiting).getByText(/Waiting since .* · 12 days/)).toBeInTheDocument();
        const discuss = view.getByRole('region', { name: 'To discuss (2)' });
        expect(within(discuss).getByText('Ask about the budget')).toBeInTheDocument();
        expect(within(discuss).getByText('Raise the venue question')).toBeInTheDocument();
        expect(view.queryByText('Someday idea')).not.toBeInTheDocument();
        expect(view.queryByText('Other person')).not.toBeInTheDocument();
    });

    it('leaves the name of the person off the rows, but shows another person who has the task', () => {
        seed([
            makeTask('w1', { status: 'waiting', assignedTo: 'ana silva' }),
            makeTask('w2', { status: 'waiting', assignedTo: 'Bo', contexts: ['@Ana Silva'] }),
        ]);
        const waiting = renderPerson().getByRole('region', { name: 'Waiting For (2)' });

        expect(within(waiting).queryByText(/ana silva$/)).not.toBeInTheDocument();
        expect(within(waiting).getByText('Assigned To: Bo')).toBeInTheDocument();
    });

    it('shows an empty state for each section and opens the full search for the person', () => {
        seed([]);
        const view = renderPerson('Bo');
        expect(view.getByText('Nothing you are waiting for.')).toBeInTheDocument();
        expect(view.getByText('No next actions or Inbox items.')).toBeInTheDocument();
        expect(view.queryByRole('button', { name: /^Later/ })).not.toBeInTheDocument();

        const opened = vi.fn();
        window.addEventListener('mindwtr:open-search', opened);
        fireEvent.click(view.getByRole('button', { name: 'All tasks' }));
        window.removeEventListener('mindwtr:open-search', opened);
        expect((opened.mock.calls[0][0] as CustomEvent).detail).toEqual({ query: 'person:"Bo"', includeCompleted: true });
    });

    it('reorders the discuss list from the keyboard, announces titles and positions, and keeps the order on this device only', async () => {
        const tasks = [
            makeTask('w1', { title: 'Older wait', status: 'waiting', assignedTo: 'Ana Silva', waitingSince: '2026-12-01T09:00:00.000Z' }),
            makeTask('w2', { title: 'Newer wait', status: 'waiting', assignedTo: 'Ana Silva', waitingSince: '2026-12-10T09:00:00.000Z' }),
            makeTask('n1', { title: 'Ask about the budget', assignedTo: 'Ana Silva' }),
            makeTask('i1', { title: 'Raise the venue question', status: 'inbox', contexts: ['@Ana Silva'] }),
        ];
        seed(tasks);
        const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            const rows = [...document.querySelectorAll('[data-task-id]')];
            const row = this.matches('[data-task-id]') ? this : this.querySelector('[data-task-id]') ?? this.closest('[data-task-id]');
            const top = row ? 100 + rows.indexOf(row) * 50 : 0;
            return { top, bottom: top + 40, left: 0, right: 300, width: 300, height: 40, x: 0, y: top, toJSON: () => ({}) };
        });
        try {
            const view = renderPerson();
            const { tasks: tasksBefore, settings: settingsBefore } = useTaskStore.getState();
            const discuss = view.getByRole('region', { name: 'To discuss (2)' });
            const handle = within(discuss).getByRole('button', { name: 'Reorder task: Raise the venue question' });
            handle.focus();
            fireEvent.keyDown(handle, { code: 'Space' });
            await waitFor(() => expect(handle).toHaveAttribute('aria-pressed', 'true'));
            expect(view.container.ownerDocument.body).toHaveTextContent('Raise the venue question. Position 2 of 2');
            fireEvent.keyDown(document, { code: 'ArrowUp' });
            await waitFor(() => expect(view.container.ownerDocument.body).toHaveTextContent('Raise the venue question. Position 1 of 2'));
            fireEvent.keyDown(document, { code: 'Space' });

            await waitFor(() => expect(rowIds(discuss)).toEqual(['i1', 'n1']));
            expect(rowIds(view.getByRole('region', { name: /Waiting For/ }))).toEqual(['w1', 'w2']);
            expect(JSON.parse(localStorage.getItem('mindwtr:view:person:v1')!)).toEqual({ 'ana silva': ['i1', 'n1'] });
            expect(useTaskStore.getState().tasks).toBe(tasksBefore);
            expect(useTaskStore.getState().settings).toBe(settingsBefore);
        } finally {
            measure.mockRestore();
        }
    });

    it('reopens with the saved order, adds new items last, drops finished ones, and keeps each person separate', () => {
        localStorage.setItem('mindwtr:view:person:v1', JSON.stringify({ 'ana silva': ['i1', 'done1', 'n1'] }));
        seed([
            makeTask('n1', { title: 'Ask about the budget', assignedTo: 'Ana Silva' }),
            makeTask('x1', { title: 'Brand new topic', assignedTo: 'Ana Silva' }),
            makeTask('i1', { title: 'Raise the venue question', status: 'inbox', assignedTo: 'Ana Silva' }),
            makeTask('done1', { title: 'Settled already', status: 'done', assignedTo: 'Ana Silva' }),
            makeTask('b1', { title: 'Bo first', assignedTo: 'Bo' }),
            makeTask('b2', { title: 'Bo second', assignedTo: 'Bo' }),
        ]);
        const ana = renderPerson();
        expect(rowIds(ana.getByRole('region', { name: /To discuss/ }))).toEqual(['i1', 'n1', 'x1']);
        ana.unmount();

        const bo = renderPerson('Bo');
        expect(rowIds(bo.getByRole('region', { name: /To discuss/ }))).toEqual(['b1', 'b2']);
    });

    it('keeps later topics in a section that starts closed, stays out of keyboard navigation and is remembered open', () => {
        localStorage.setItem('mindwtr:view:person:v1', JSON.stringify({ 'ana silva': ['n2', 'january', 'n1'] }));
        const tasks = [
            makeTask('w1', { status: 'waiting', assignedTo: 'Ana Silva', startTime: '2027-02-01' }),
            makeTask('n1', { assignedTo: 'Ana Silva' }),
            makeTask('someday', { title: 'Someday idea', status: 'someday', assignedTo: 'Ana Silva' }),
            makeTask('january', { title: 'January topic', assignedTo: 'Ana Silva', startTime: '2027-01-10' }),
            makeTask('n2', { assignedTo: 'Ana Silva' }),
        ];
        seed(tasks);
        const view = renderPerson();
        const reachable = () => vi.mocked(useTaskListScope).mock.lastCall![0].getTasks().map(({ id }) => id);
        const toggle = view.getByRole('button', { name: 'Later (2)' });
        expect(toggle).toHaveAttribute('aria-expanded', 'false');
        expect(view.queryByText('Someday idea')).not.toBeInTheDocument();
        expect(reachable()).toEqual(['w1', 'n2', 'n1']);

        fireEvent.click(toggle);
        expect(toggle).toHaveAttribute('aria-expanded', 'true');
        expect(rowIds(view.getByRole('region', { name: 'Later (2)' }))).toEqual(['january', 'someday']);
        expect(reachable()).toEqual(['w1', 'n2', 'n1', 'january', 'someday']);
        view.unmount();

        const reopened = renderPerson();
        expect(reopened.getByRole('button', { name: 'Later (2)' })).toHaveAttribute('aria-expanded', 'true');

        act(() => seed(tasks.map((task) => (task.id === 'january' ? { ...task, startTime: undefined } : task))));
        expect(rowIds(reopened.getByRole('region', { name: 'To discuss (3)' }))).toEqual(['n2', 'january', 'n1']);
    });

    it('moves a topic from Later to To discuss when its start day begins', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 11, 13, 23, 59));
        seed([makeTask('n1', { assignedTo: 'Ana Silva', startTime: '2026-12-14' })]);
        const view = renderPerson();
        expect(view.getByRole('button', { name: 'Later (1)' })).toBeInTheDocument();
        act(() => { vi.advanceTimersByTime(2 * 60 * 1000); });
        expect(view.queryByRole('button', { name: /^Later/ })).not.toBeInTheDocument();
        expect(rowIds(view.getByRole('region', { name: 'To discuss (1)' }))).toEqual(['n1']);
    });

    it('shows no reorder handle when there is only one item to discuss', () => {
        seed([makeTask('n1', { title: 'Only topic', assignedTo: 'Ana Silva' })]);
        const view = renderPerson();
        expect(view.queryByRole('button', { name: /Reorder task/ })).not.toBeInTheDocument();
    });
});

function rowIds(region: HTMLElement): string[] {
    return [...region.querySelectorAll<HTMLElement>('[data-task-id]')].map((row) => row.dataset.taskId ?? '');
}
