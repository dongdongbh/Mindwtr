import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useTaskStore, type Task } from '@mindwtr/core';

import { SortBySelect } from './list-toolbar';

const initialTaskState = useTaskStore.getState();
const task = (id: string, energyLevel?: Task['energyLevel']): Task => ({
    id, title: id, status: 'next', energyLevel, tags: [], contexts: [],
    createdAt: '2026-03-01T00:00:00.000Z', updatedAt: '2026-03-01T00:00:00.000Z',
});
const t = (key: string) => ({ 'sort.label': 'Sort', 'sort.default': 'Default', 'focus.group.energy': 'Energy' }[key] ?? key);
const sortChoices = () => {
    fireEvent.click(screen.getByRole('combobox', { name: 'Sort' }));
    return screen.getAllByRole('option').map((option) => option.textContent);
};

describe('SortBySelect energy choice (#1702)', () => {
    afterEach(() => useTaskStore.setState(initialTaskState, true));

    it('offers Energy while a task has an energy level', () => {
        const tasks = [task('a'), task('b', 'low')];
        useTaskStore.setState({ tasks, _allTasks: tasks });
        render(<SortBySelect value="default" onChange={vi.fn()} t={t} />);
        expect(sortChoices()).toContain('Energy');
    });

    it('hides Energy while no task has an energy level', () => {
        const tasks = [task('a'), task('b')];
        useTaskStore.setState({ tasks, _allTasks: tasks });
        render(<SortBySelect value="default" onChange={vi.fn()} t={t} />);
        expect(sortChoices()).not.toContain('Energy');
    });
});
