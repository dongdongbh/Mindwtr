import { act, fireEvent, render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useTaskStore, type Task } from '@mindwtr/core';
import { LanguageProvider } from '../../contexts/language-context';
import { KeybindingProvider } from '../../contexts/keybinding-context';
import { MINDWTR_NAVIGATE_EVENT } from '../../lib/navigation-events';
import { useUiStore } from '../../store/ui-store';
import { ListView } from './ListView';

const now = '2026-12-13T12:00:00.000Z';
const task = (id: string, assignedTo?: string): Task => ({
    id, title: `Waiting ${id}`, status: 'waiting', assignedTo, tags: [], contexts: [], createdAt: now, updatedAt: now,
});
const initialTaskState = useTaskStore.getState();
const initialUiState = useUiStore.getState();

describe('Waiting For grouped by person', () => {
    beforeEach(() => {
        act(() => {
            useTaskStore.setState(initialTaskState, true);
            useUiStore.setState(initialUiState, true);
        });
        const tasks = [task('a', 'Ana Silva'), task('b')];
        useTaskStore.setState({
            tasks, _allTasks: tasks, _tasksById: new Map(tasks.map((item) => [item.id, item])),
            projects: [], _allProjects: [], areas: [], _allAreas: [], settings: {}, lastDataChangeAt: 1,
        });
        useUiStore.setState((state) => ({
            ...state,
            listFilters: { criteria: {}, open: false },
            listOptions: { ...state.listOptions, waitingGroupBy: 'person' },
        }));
    });

    it('opens the person page from the person heading and offers no page for Unassigned', () => {
        const view = render(
            <LanguageProvider>
                <KeybindingProvider currentView="waiting" onNavigate={() => {}}>
                    <ListView title="Waiting For" statusFilter="waiting" />
                </KeybindingProvider>
            </LanguageProvider>,
        );
        const navigate = vi.fn();
        window.addEventListener(MINDWTR_NAVIGATE_EVENT, navigate);
        fireEvent.click(view.getByRole('button', { name: 'Open the page for Ana Silva' }));
        window.removeEventListener(MINDWTR_NAVIGATE_EVENT, navigate);

        expect((navigate.mock.calls[0][0] as CustomEvent).detail).toEqual({ view: 'person:Ana Silva' });
        expect(view.queryByRole('button', { name: 'Open the page for Unassigned' })).not.toBeInTheDocument();
    });
});
