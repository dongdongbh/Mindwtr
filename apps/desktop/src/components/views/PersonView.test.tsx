import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, within } from '@testing-library/react';
import { useTaskStore, type Task } from '@mindwtr/core';

import { LanguageProvider } from '../../contexts/language-context';
import { PersonView } from './PersonView';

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
        const waiting = view.getByRole('region', { name: 'Waiting for Ana Silva 1' });
        expect(within(waiting).getByText('Signed contract')).toBeInTheDocument();
        expect(within(waiting).getByText(/Waiting since .* · 12 days/)).toBeInTheDocument();
        const discuss = view.getByRole('region', { name: 'To discuss with Ana Silva 2' });
        expect(within(discuss).getByText('Ask about the budget')).toBeInTheDocument();
        expect(within(discuss).getByText('Raise the venue question')).toBeInTheDocument();
        expect(view.queryByText('Someday idea')).not.toBeInTheDocument();
        expect(view.queryByText('Other person')).not.toBeInTheDocument();
    });

    it('shows an empty state for each section and opens the full search for the person', () => {
        seed([]);
        const view = renderPerson('Bo');
        expect(view.getByText('Nothing you are waiting for from Bo.')).toBeInTheDocument();
        expect(view.getByText('No next actions or Inbox items with Bo.')).toBeInTheDocument();

        const opened = vi.fn();
        window.addEventListener('mindwtr:open-search', opened);
        fireEvent.click(view.getByRole('button', { name: 'All tasks' }));
        window.removeEventListener('mindwtr:open-search', opened);
        expect((opened.mock.calls[0][0] as CustomEvent).detail).toEqual({ query: 'person:"Bo"', includeCompleted: true });
    });
});
