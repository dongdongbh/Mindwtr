import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTaskStore, type Area, type Project, type Task } from '@mindwtr/core';

import { logInfo } from '../../lib/app-log';
import { reportError } from '../../lib/report-error';
import { clearUndoableAction, takeRedoableAction, takeUndoableAction } from '../../lib/undo-registry';
import { useUiStore } from '../../store/ui-store';
import { TaskQuickActionMenuHost, useTaskQuickActionMenuProps } from './useTaskQuickActionMenuProps';
import { holdSyncSave } from '../../test/hold-sync-save';

const createProjectMock = vi.hoisted(() => vi.fn());
const logInfoMock = vi.hoisted(() => vi.fn());

vi.mock('@mindwtr/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@mindwtr/core')>();
    return { ...actual, createBulkOrganizeProject: createProjectMock };
});

vi.mock('../../contexts/language-context', () => ({
    getCurrentUiLanguage: () => 'en',
    useLanguage: () => ({ language: 'en', t: (key: string) => key }),
}));

vi.mock('../../lib/app-log', () => ({
    logInfo: logInfoMock,
}));

vi.mock('../../lib/report-error', () => ({
    reportError: vi.fn(),
}));

vi.mock('./useTaskItemProjectContext', () => ({
    useTaskItemProjectContext: () => ({ allContexts: [], popularContextOptions: [] }),
}));

const now = '2026-09-09T00:00:00.000Z';
const task: Task = {
    id: 'task-1',
    title: 'Task',
    status: 'next',
    tags: [],
    contexts: [],
    createdAt: now,
    updatedAt: now,
};
const areas: Area[] = [
    { id: 'area-task', name: 'Task area', color: '#2563eb', order: 0, createdAt: now, updatedAt: now },
    { id: 'area-project', name: 'Project area', color: '#2563eb', order: 1, createdAt: now, updatedAt: now },
    { id: 'area-deleted', name: 'Deleted area', color: '#2563eb', order: 2, createdAt: now, updatedAt: now, deletedAt: now },
];
const projects: Project[] = [{
    id: 'project-current',
    title: 'Current',
    status: 'active',
    areaId: 'area-project',
    color: '#2563eb',
    order: 0,
    tagIds: [],
    createdAt: now,
    updatedAt: now,
}];

const initialTaskState = useTaskStore.getState();
const initialUiState = useUiStore.getState();

describe('useTaskQuickActionMenuProps project creation', () => {
    beforeEach(() => {
        createProjectMock.mockReset();
        logInfoMock.mockReset();
        logInfoMock.mockResolvedValue(null);
        vi.mocked(reportError).mockReset();
        act(() => {
            useTaskStore.setState({ _allAreas: areas, _allProjects: projects });
            useUiStore.setState({ showToast: vi.fn() });
        });
    });

    afterEach(() => {
        act(() => {
            useTaskStore.setState(initialTaskState, true);
            useUiStore.setState(initialUiState, true);
        });
    });

    it('creates durably in the current project area and records the proving diagnostic', async () => {
        createProjectMock.mockResolvedValue({ ...projects[0], id: 'project-created', title: 'Garden redesign' });
        const { result } = renderHook(() => useTaskQuickActionMenuProps({
            ...task,
            projectId: 'project-current',
            areaId: 'area-task',
        }));

        let createdId: string | null = null;
        await act(async () => {
            createdId = await result.current.onCreateProject('Garden redesign');
        });

        expect(createdId).toBe('project-created');
        expect(createProjectMock).toHaveBeenCalledExactlyOnceWith('Garden redesign', 'area-project');
        expect(logInfo).toHaveBeenCalledExactlyOnceWith('Task menu project creation saved', {
            scope: 'project',
            extra: {
                outcome: 'created',
            },
        });
    });

    it('inherits a task area only when the task is not assigned to a project', async () => {
        createProjectMock.mockResolvedValue({ ...projects[0], id: 'project-created' });
        const { result } = renderHook(() => useTaskQuickActionMenuProps({ ...task, areaId: 'area-task' }));

        await act(async () => {
            await result.current.onCreateProject('Garden redesign');
        });

        expect(createProjectMock).toHaveBeenCalledExactlyOnceWith('Garden redesign', 'area-task');
    });

    it('does not inherit a deleted area from the assigned project', async () => {
        createProjectMock.mockResolvedValue({ ...projects[0], id: 'project-created' });
        act(() => {
            useTaskStore.setState({
                _allProjects: [{ ...projects[0], areaId: 'area-deleted' }],
            });
        });
        const { result } = renderHook(() => useTaskQuickActionMenuProps({
            ...task,
            projectId: 'project-current',
            areaId: 'area-task',
        }));

        await act(async () => {
            await result.current.onCreateProject('Garden redesign');
        });

        expect(createProjectMock).toHaveBeenCalledExactlyOnceWith('Garden redesign', undefined);
    });

    it.each([
        ['null result', null],
        ['rejection', new Error('disk full')],
    ])('returns null, reports failure, and never logs success for a %s', async (_case, failure) => {
        if (failure instanceof Error) createProjectMock.mockRejectedValue(failure);
        else createProjectMock.mockResolvedValue(failure);
        const showToast = vi.fn();
        useUiStore.setState({ showToast });
        const { result } = renderHook(() => useTaskQuickActionMenuProps(task));

        let createdId: string | null = 'not-null';
        await act(async () => {
            createdId = await result.current.onCreateProject('Garden redesign');
        });

        expect(createdId).toBeNull();
        expect(showToast).toHaveBeenCalledExactlyOnceWith('Failed to create project', 'error');
        expect(logInfo).not.toHaveBeenCalled();
        if (failure instanceof Error) {
            expect(reportError).toHaveBeenCalledWith('Failed to create project from task quick actions', failure);
        } else {
            expect(reportError).not.toHaveBeenCalled();
        }
    });

    it('keeps a successful creation successful when the proving diagnostic rejects', async () => {
        const diagnosticError = new Error('log unavailable');
        createProjectMock.mockResolvedValue({ ...projects[0], id: 'project-created' });
        logInfoMock.mockRejectedValue(diagnosticError);
        const { result } = renderHook(() => useTaskQuickActionMenuProps(task));

        let createdId: string | null = null;
        await act(async () => {
            createdId = await result.current.onCreateProject('Garden redesign');
            await Promise.resolve();
        });

        expect(createdId).toBe('project-created');
        expect(reportError).toHaveBeenCalledWith('Failed to log task-menu project creation', diagnosticError);
    });
});

describe('task cancellation quick action', () => {
    const cancelledAt = '2026-09-24T12:00:00.000Z';
    const focusedTask = { ...task, isFocusedToday: true, focusOrder: 3, boardOrder: 7 };
    const initialTaskState = useTaskStore.getState();
    const initialUiState = useUiStore.getState();

    afterEach(() => {
        act(() => {
            useTaskStore.setState(initialTaskState, true);
            useUiStore.setState(initialUiState, true);
        });
    });

    it.each([false, true])('shows Archive feedback and undoes a %s recurring task without losing newer edits', async (recurring) => {
        const original: Task = recurring
            ? { ...focusedTask, recurrence: { rule: 'daily', strategy: 'strict' } }
            : focusedTask;
        const showToast = vi.fn();
        const cancelTask = vi.fn(async () => {
            const cancelled = { ...original, status: 'archived' as const, cancelledAt, isFocusedToday: false, focusOrder: undefined, boardOrder: undefined };
            useTaskStore.setState({ _allTasks: [cancelled], _tasksById: new Map([[task.id, cancelled]]) });
            return { success: true };
        });
        const updateTask = vi.fn(async (_id: string, patch: Partial<Task>) => {
            const current = useTaskStore.getState()._tasksById.get(task.id)!;
            const restored = { ...current, ...patch };
            useTaskStore.setState({ _allTasks: [restored], _tasksById: new Map([[task.id, restored]]) });
            return { success: true };
        });
        act(() => {
            useTaskStore.setState({ _allTasks: [original], _tasksById: new Map([[task.id, original]]), cancelTask, updateTask });
            useUiStore.setState({ showToast });
        });
        const { result } = renderHook(() => useTaskQuickActionMenuProps(original));

        await act(async () => {
            await result.current.extraActions?.find((action) => action.id === 'cancel-task')?.onSelect();
        });
        expect(cancelTask).toHaveBeenCalledExactlyOnceWith(task.id);
        expect(showToast).toHaveBeenCalledWith(
            'Task cancelled. You can restore it from Archive.', 'info', 5000,
            expect.objectContaining({ label: 'Undo' }),
        );
        const undo = showToast.mock.calls[0][3].onClick as () => void;
        const newer = { ...useTaskStore.getState()._tasksById.get(task.id)!, title: 'Later edit' };
        act(() => useTaskStore.setState({ _allTasks: [newer], _tasksById: new Map([[task.id, newer]]) }));

        await act(async () => { undo(); await Promise.resolve(); });
        expect(updateTask).toHaveBeenCalledExactlyOnceWith(task.id, {
            status: 'next', cancelledAt: undefined, completedAt: undefined,
            isFocusedToday: true, focusOrder: 3, boardOrder: 7,
        });
        expect(useTaskStore.getState()._tasksById.get(task.id)).toMatchObject({ title: 'Later edit', status: 'next', isFocusedToday: true });
    });

    it('offers a durable retry after optimistic cancellation fails, then undoes to the original status', async () => {
        const showToast = vi.fn();
        const cancelled = { ...task, status: 'archived' as const, cancelledAt };
        const cancelTask = vi.fn()
            .mockImplementationOnce(async () => {
                useTaskStore.setState({ _allTasks: [cancelled], _tasksById: new Map([[task.id, cancelled]]) });
                return { success: false, error: 'disk full' };
            })
            .mockResolvedValueOnce({ success: true });
        const updateTask = vi.fn(async (_id: string, patch: Partial<Task>) => {
            const restored = { ...useTaskStore.getState()._tasksById.get(task.id)!, ...patch };
            useTaskStore.setState({ _allTasks: [restored], _tasksById: new Map([[task.id, restored]]) });
            return { success: true };
        });
        act(() => {
            useTaskStore.setState({ _allTasks: [task], _tasksById: new Map([[task.id, task]]), cancelTask, updateTask });
            useUiStore.setState({ showToast });
        });
        const { result } = renderHook(() => useTaskQuickActionMenuProps(task));
        await act(async () => {
            await result.current.extraActions?.find((action) => action.id === 'cancel-task')?.onSelect();
        });
        expect(showToast).toHaveBeenCalledExactlyOnceWith('disk full', 'error', 5000, expect.objectContaining({ label: 'Try again' }));
        await act(async () => { showToast.mock.calls[0][3].onClick(); await Promise.resolve(); });
        expect(cancelTask).toHaveBeenCalledTimes(2);
        expect(showToast).toHaveBeenLastCalledWith(
            'Task cancelled. You can restore it from Archive.', 'info', 5000,
            expect.objectContaining({ label: 'Undo' }),
        );
        await act(async () => { showToast.mock.lastCall?.[3].onClick(); await Promise.resolve(); });
        expect(updateTask).toHaveBeenCalledWith(task.id, expect.objectContaining({ status: 'next', cancelledAt: undefined }));
    });
});

describe('useTaskQuickActionMenuProps contexts panel', () => {
    afterEach(() => {
        act(() => {
            useTaskStore.setState(initialTaskState, true);
            useUiStore.setState(initialUiState, true);
        });
    });

    it('merges the saved contexts onto the contexts a sync save published since the panel opened', async () => {
        const opened: Task = { ...task, contexts: ['@a'], rev: 1 };
        act(() => { useTaskStore.setState({ _allTasks: [opened] }); });
        render(<TaskQuickActionMenuHost task={opened} x={0} y={0} onClose={vi.fn()} />);
        fireEvent.click(screen.getByRole('menuitem', { name: 'Contexts…' }));
        fireEvent.change(screen.getByRole('textbox', { name: 'task.aria.contexts' }), { target: { value: '@a, @mine' } });

        const finish = holdSyncSave(() => useTaskStore.setState({ _allTasks: [{ ...opened, rev: 3, contexts: ['@a', '@remote'] }] }));
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));
        await act(finish);

        await vi.waitFor(() => expect(useTaskStore.getState()._tasksById.get(task.id)?.contexts).toEqual(['@a', '@remote', '@mine']));
    });
});

describe('Add to checklist quick action (#1467)', () => {
    const initialTaskState = useTaskStore.getState();
    const initialUiState = useUiStore.getState();
    const capture: Task = { ...task, id: 'capture', title: 'Eggs', status: 'inbox' };

    afterEach(() => {
        act(() => {
            useTaskStore.setState(initialTaskState, true);
            useUiStore.setState(initialUiState, true);
        });
    });

    it('is offered only for a title-only Inbox task that is not read-only', () => {
        expect(renderHook(() => useTaskQuickActionMenuProps(capture)).result.current.checklistMove).toBeDefined();
        expect(renderHook(() => useTaskQuickActionMenuProps({ ...capture, tags: ['#x'] })).result.current.checklistMove).toBeUndefined();
        expect(renderHook(() => useTaskQuickActionMenuProps({ ...capture, status: 'next' })).result.current.checklistMove).toBeUndefined();
        expect(renderHook(() => useTaskQuickActionMenuProps(capture, { readOnly: true })).result.current.checklistMove).toBeUndefined();
    });

    it('moves through the one store action and undoes through its pair', async () => {
        const showToast = vi.fn();
        const moveTaskToChecklist = vi.fn(async () => ({ success: true, id: 'target' }));
        const undoMoveTaskToChecklist = vi.fn(async () => ({ success: true }));
        act(() => {
            useTaskStore.setState({ moveTaskToChecklist, undoMoveTaskToChecklist });
            useUiStore.setState({ showToast });
        });
        const { result } = renderHook(() => useTaskQuickActionMenuProps(capture));
        await act(async () => {
            result.current.checklistMove!.onSelect('target');
            await Promise.resolve();
        });
        expect(moveTaskToChecklist).toHaveBeenCalledExactlyOnceWith('capture', 'target');
        expect(showToast).toHaveBeenCalledExactlyOnceWith('Added to checklist', 'info', 5000, expect.objectContaining({ label: 'Undo' }));
        await act(async () => { showToast.mock.calls[0][3].onClick(); await Promise.resolve(); });
        expect(undoMoveTaskToChecklist).toHaveBeenCalledExactlyOnceWith('capture', 'target');
    });
});

describe('status change quick action Undo', () => {
    beforeEach(() => vi.mocked(reportError).mockReset());

    afterEach(() => {
        act(() => {
            useTaskStore.setState(initialTaskState, true);
            useUiStore.setState(initialUiState, true);
        });
    });

    it('restores the due date, recurrence, priority and Focus star that a move to Reference cleared', async () => {
        const rich: Task = {
            ...task, rev: 1, dueDate: '2027-01-20', priority: 'high', timeEstimate: '30min',
            recurrence: { rule: 'weekly' }, isFocusedToday: true, focusOrder: 2, boardOrder: 4,
        };
        const showToast = vi.fn();
        act(() => {
            useTaskStore.setState({ _allTasks: [rich], settings: { ...initialTaskState.settings, undoNotificationsEnabled: true } });
            useUiStore.setState({ showToast });
        });
        const { result } = renderHook(() => useTaskQuickActionMenuProps(rich));

        await act(async () => { result.current.onStatusChange?.('reference'); });
        await vi.waitFor(() => expect(showToast).toHaveBeenCalledWith(
            'Task moved to reference', 'info', 5000, expect.objectContaining({ label: 'Undo' }),
        ));
        expect(useTaskStore.getState()._tasksById.get(task.id)).toMatchObject({ status: 'reference', dueDate: undefined });

        await act(async () => { showToast.mock.calls[0][3].onClick(); });

        await vi.waitFor(() => expect(useTaskStore.getState()._tasksById.get(task.id)).toMatchObject({
            status: 'next', dueDate: '2027-01-20', priority: 'high', timeEstimate: '30min',
            recurrence: expect.objectContaining({ rule: 'weekly' }), isFocusedToday: true, focusOrder: 2, boardOrder: 4,
        }));
        expect(vi.mocked(reportError).mock.calls.map(([label, error]) => [label, String(error)])).toEqual([]);
    });
});

describe('date quick action Undo (#1728)', () => {
    const dated: Task = {
        ...task, rev: 1, isFocusedToday: true, focusOrder: 2,
        startTime: '2026-09-01T08:30', dueDate: '2026-09-10T17:00', reviewAt: '2026-09-05',
    };
    const saved = () => useTaskStore.getState()._tasksById.get(task.id)!;
    const setup = (value: Task = dated, undoNotificationsEnabled = true) => {
        const showToast = vi.fn();
        act(() => {
            useTaskStore.setState({ _allTasks: [value], settings: { ...initialTaskState.settings, undoNotificationsEnabled } });
            useUiStore.setState({ showToast });
        });
        const { result } = renderHook(() => useTaskQuickActionMenuProps(value));
        const change = (updates: Partial<Task>) => act(async () => { expect(await result.current.onUpdateTask(updates)).toMatchObject({ success: true }); });
        return { showToast, change };
    };
    const run = (action: (() => void) | null) => act(async () => {
        expect(action).not.toBeNull();
        action!();
        await new Promise((resolve) => setTimeout(resolve, 0));
    });

    beforeEach(() => {
        clearUndoableAction();
        vi.mocked(reportError).mockReset();
        logInfoMock.mockResolvedValue(null);
    });

    afterEach(() => {
        act(() => {
            useTaskStore.setState(initialTaskState, true);
            useUiStore.setState(initialUiState, true);
        });
    });

    it.each<[string, Partial<Task>]>([
        ['start', { startTime: '2999-01-02' }],
        ['cleared start', { startTime: undefined }],
        ['due', { dueDate: '2026-09-20' }],
        ['cleared due', { dueDate: undefined }],
        ['review', { reviewAt: '2026-09-12T09:00' }],
        ['cleared review', { reviewAt: undefined }],
    ])('brings back the old value after a changed %s date, from the message and with redo', async (_name, updates) => {
        const { showToast, change } = setup();
        await change(updates);
        const changed = saved();
        expect(changed).toMatchObject(updates);
        expect(showToast).toHaveBeenCalledExactlyOnceWith('timeline.datesUpdated', 'info', 5000, expect.objectContaining({ label: 'Undo' }));

        await run(showToast.mock.calls[0][3].onClick);
        const { startTime, dueDate, reviewAt, status, isFocusedToday, focusOrder } = dated;
        expect(saved()).toMatchObject({ startTime, dueDate, reviewAt, status, isFocusedToday, focusOrder });

        await run(takeRedoableAction());
        expect(saved()).toMatchObject({ ...updates, isFocusedToday: changed.isFocusedToday });
        await run(takeUndoableAction());
        expect(saved()).toMatchObject({ startTime, dueDate, reviewAt, status, isFocusedToday, focusOrder });
        expect(reportError).not.toHaveBeenCalled();
    });

    it('brings back an empty date and the Inbox status', async () => {
        const { change } = setup({ ...task, rev: 1, status: 'inbox' });
        await change({ startTime: '2999-01-02' });
        await run(takeUndoableAction());
        expect(saved().startTime).toBeUndefined();
        expect(saved().status).toBe('inbox');
    });

    it('changes nothing and says so when the date changed again', async () => {
        const { change } = setup();
        await change({ dueDate: '2026-09-20' });
        await act(async () => { await useTaskStore.getState().updateTask(task.id, { dueDate: '2026-09-25' }); });
        await run(takeUndoableAction());
        expect(saved().dueDate).toBe('2026-09-25');
        expect(reportError).toHaveBeenCalledExactlyOnceWith(expect.any(String), expect.any(Error), { userMessage: 'timeline.dateUndoConflict' });
        expect(takeRedoableAction()).toBeNull();
    });

    it('offers Undo again when its save fails', async () => {
        const { showToast, change } = setup();
        await change({ dueDate: '2026-09-20' });
        const { updateTask } = useTaskStore.getState();
        useTaskStore.setState({ updateTask: vi.fn(async () => ({ success: false, error: 'disk full' })) });
        await run(takeUndoableAction());
        expect(showToast).toHaveBeenLastCalledWith('timeline.dateUndoFailed', 'info', 5000, expect.objectContaining({ label: 'Undo' }));
        useTaskStore.setState({ updateTask });
        await run(showToast.mock.lastCall![3].onClick);
        expect(saved().dueDate).toBe(dated.dueDate);
    });

    it('shows no message when undo messages are off, and Ctrl+Z still works', async () => {
        const { showToast, change } = setup(dated, false);
        await change({ dueDate: '2026-09-20' });
        expect(showToast).not.toHaveBeenCalled();
        await run(takeUndoableAction());
        expect(saved().dueDate).toBe(dated.dueDate);
    });

    it.each<[string, Partial<Task>]>([
        ['the same date', { dueDate: dated.dueDate }],
        ['another field', { contexts: ['@home'] }],
    ])('offers nothing after a save of %s', async (_name, updates) => {
        const { showToast, change } = setup();
        await change(updates);
        expect(showToast).not.toHaveBeenCalled();
        expect(takeUndoableAction()).toBeNull();
    });

    it('works from the menu: Mark reviewed', async () => {
        const due: Task = { ...dated, reviewAt: '2020-01-01' };
        const { showToast } = setup(due);
        render(<TaskQuickActionMenuHost task={due} x={0} y={0} onClose={vi.fn()} />);
        fireEvent.click(screen.getByRole('menuitem', { name: /Mark reviewed/i }));
        await vi.waitFor(() => expect(showToast).toHaveBeenCalledOnce());
        expect(saved().reviewAt).toBeUndefined();
        await run(showToast.mock.calls[0][3].onClick);
        expect(saved().reviewAt).toBe('2020-01-01');
    });
});
