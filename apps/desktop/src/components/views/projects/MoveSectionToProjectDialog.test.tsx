import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useTaskStore, type Project, type Section, type Task } from '@mindwtr/core';
import { MoveSectionToProjectDialog } from './MoveSectionToProjectDialog';

const now = '2026-12-04T12:00:00.000Z';
const source: Project = { id: 'p-src', title: 'Source', status: 'active', color: '#3b82f6', order: 0, tagIds: [], createdAt: now, updatedAt: now };
const destination: Project = { id: 'p-dst', title: 'Destination', status: 'active', color: '#10b981', order: 1, tagIds: [], createdAt: now, updatedAt: now };
const archived: Project = { id: 'p-arch', title: 'Archived', status: 'archived', archivedAt: now, color: '#64748b', order: 2, tagIds: [], createdAt: now, updatedAt: now };
const section: Section = { id: 's-1', projectId: 'p-src', title: 'Phase 2', order: 0, createdAt: now, updatedAt: now };
const task: Task = { id: 't-1', title: 'Ship', status: 'next', tags: [], contexts: [], projectId: 'p-src', sectionId: 's-1', createdAt: now, updatedAt: now };
const t = (key: string) => key;

describe('MoveSectionToProjectDialog', () => {
    const moveMock = vi.fn();

    beforeEach(() => {
        moveMock.mockReset();
        useTaskStore.setState({
            moveSectionToProject: moveMock as unknown as ReturnType<typeof useTaskStore.getState>['moveSectionToProject'],
            projects: [source, destination, archived],
            sections: [section],
            tasks: [task],
            _allProjects: [source, destination, archived],
            _allSections: [section],
            _allTasks: [task],
            settings: { deviceId: 'dev-a' },
        });
    });

    it('lists only eligible destination projects, previews move, and calls moveSectionToProject', async () => {
        const onSuccess = vi.fn();
        moveMock.mockResolvedValue({ success: true, receipt: {}, sectionId: 's-1', sourceProjectId: 'p-src', destinationProjectId: 'p-dst' });

        render(
            <MoveSectionToProjectDialog
                section={section}
                projects={[source, destination, archived]}
                onCancel={vi.fn()}
                onSuccess={onSuccess}
                t={t}
            />,
        );

        const select = screen.getByRole('combobox');
        expect(screen.queryByRole('option', { name: 'Source' })).not.toBeInTheDocument();
        expect(screen.queryByRole('option', { name: 'Archived' })).not.toBeInTheDocument();
        expect(screen.getByRole('option', { name: 'Destination' })).toBeInTheDocument();

        fireEvent.change(select, { target: { value: 'p-dst' } });
        expect(screen.getByText('Move "Phase 2" (1 tasks) to Destination.')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Move to project…' }));
        await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
        expect(moveMock).toHaveBeenCalledTimes(1);
    });

    it('updates the move preview reactively when store tasks change while open', () => {
        render(
            <MoveSectionToProjectDialog
                section={section}
                projects={[source, destination, archived]}
                onCancel={vi.fn()}
                onSuccess={vi.fn()}
                t={t}
            />,
        );

        fireEvent.change(screen.getByRole('combobox'), { target: { value: 'p-dst' } });
        expect(screen.getByText('Move "Phase 2" (1 tasks) to Destination.')).toBeInTheDocument();

        const extraTask: Task = { ...task, id: 't-2', title: 'Verify' };
        act(() => {
            useTaskStore.setState({
                tasks: [task, extraTask],
                _allTasks: [task, extraTask],
            });
        });

        expect(screen.getByText('Move "Phase 2" (2 tasks) to Destination.')).toBeInTheDocument();
    });

    it('shows empty state when no other editable projects exist', () => {
        useTaskStore.setState({
            projects: [source, archived],
            _allProjects: [source, archived],
        });
        render(
            <MoveSectionToProjectDialog
                section={section}
                projects={[source, archived]}
                onCancel={vi.fn()}
                onSuccess={vi.fn()}
                t={t}
            />,
        );
        expect(screen.getByText('No other projects available.')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Move to project…' })).toBeDisabled();
    });
});
