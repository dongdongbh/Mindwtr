import { fireEvent, render, waitFor } from '@testing-library/react';
import { useTaskStore, type Project, type Task } from '@mindwtr/core';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it } from 'vitest';
import { LanguageProvider } from '../../contexts/language-context';
import { useUiStore } from '../../store/ui-store';
import { ContextsView } from './ContextsView';
import { ProjectsView } from './ProjectsView';
import { SearchView } from './SearchView';

const initialTaskState = useTaskStore.getState();
const initialUiState = useUiStore.getState();
const now = '2026-12-13T09:00:00.000Z';

const project: Project = {
    id: 'project-1', title: 'Garden', status: 'active', color: '#16a34a', order: 0, tagIds: [], createdAt: now, updatedAt: now,
};

const makeTask = (id: string, overrides: Partial<Task> = {}): Task => ({
    id,
    title: `Launch ${id}`,
    status: 'next',
    tags: [],
    contexts: ['@home'],
    projectId: project.id,
    order: Number(id.replace(/\D/g, '')),
    createdAt: now,
    updatedAt: now,
    ...overrides,
});

const withLanguage = (node: ReactNode) => <LanguageProvider>{node}</LanguageProvider>;
const rowIds = (container: HTMLElement) => Array.from(container.querySelectorAll<HTMLElement>('[data-task-id]'))
    .map((row) => row.dataset.taskId);
const row = (container: HTMLElement, id: string) => container.querySelector<HTMLElement>(`[data-task-id="${id}"]`);

const completeAndExpectKept = async (container: HTMLElement) => {
    fireEvent.click(row(container, 'task-2')!.querySelector('[data-task-complete]')!);
    await waitFor(() => expect(useTaskStore.getState()._tasksById.get('task-2')?.status).toBe('done'));
    await waitFor(() => expect(row(container, 'task-2')?.dataset.recentlyCompleted).toBe('true'));
    expect(rowIds(container)).toEqual(['task-1', 'task-2', 'task-3']);
};

describe('views keep tasks completed in this visit (#1302)', () => {
    beforeEach(() => {
        window.localStorage.clear();
        useTaskStore.setState(initialTaskState, true);
        useUiStore.setState(initialUiState, true);
        const tasks = [makeTask('task-1'), makeTask('task-2'), makeTask('task-3')];
        useTaskStore.setState({
            tasks,
            _allTasks: tasks,
            projects: [project],
            _allProjects: [project],
            areas: [],
            _allAreas: [],
            settings: {
                deviceId: 'device-local',
                savedSearches: [{ id: 'saved-1', name: 'Launch', query: 'status:next' }],
            },
            lastDataChangeAt: 1,
        });
        useUiStore.setState({ projectView: { selectedProjectId: project.id } });
    });

    it('keeps a completed row in a project until another project opens', async () => {
        const view = render(withLanguage(<ProjectsView />));
        await completeAndExpectKept(view.container);

        view.unmount();
        const back = render(withLanguage(<ProjectsView />));
        expect(rowIds(back.container)).toEqual(['task-1', 'task-3']);
    });

    it('keeps a completed row in a context list', async () => {
        const view = render(withLanguage(<ContextsView />));
        await completeAndExpectKept(view.container);

        view.unmount();
        const back = render(withLanguage(<ContextsView />));
        expect(rowIds(back.container)).toEqual(['task-1', 'task-3']);
    });

    it('keeps a completed row in a saved search until another search opens', async () => {
        const view = render(withLanguage(<SearchView savedSearchId="saved-1" />));
        await completeAndExpectKept(view.container);

        view.rerender(withLanguage(<SearchView savedSearchId="saved-2" />));
        view.rerender(withLanguage(<SearchView savedSearchId="saved-1" />));
        await waitFor(() => expect(rowIds(view.container)).toEqual(['task-1', 'task-3']));
    });
});
