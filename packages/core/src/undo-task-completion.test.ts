import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { formatProcessInboxCommitMessage } from './process-inbox-model';
import { formatSomedaySectionMoved } from './someday-sections-model';
import { flushPendingSave, resetForTests, setStorageAdapter, useTaskStore } from './store';
import { mockAppData } from './sync-test-utils';
import { runSyncStoreSave } from './store-write-gate';
import type { AppData, Task } from './types';
import { formatTaskMarkedDoneMessage, formatTaskMovedMessage, restoreTaskSnapshot, undoTaskCompletion } from './undo-task-completion';


describe('task action toast text', () => {
    const passthrough = (key: string) => key;

    it('falls back to English when the key is missing', () => {
        expect(formatTaskMarkedDoneMessage(passthrough, 'File taxes')).toBe('File taxes marked Done');
        expect(formatTaskMovedMessage(passthrough, 'File taxes', 'waiting'))
            .toBe('File taxes moved to waiting');
    });

    it('fills a translated template and the translated status name', () => {
        const t = (key: string) => (
            key === 'task.markedDone' ? '{title} erledigt'
                : key === 'task.movedToStatus' ? '{{title}} nach {{status}} verschoben'
                    : key === 'status.waiting' ? 'Wartend'
                        : key
        );
        expect(formatTaskMarkedDoneMessage(t, 'Steuern')).toBe('Steuern erledigt');
        expect(formatTaskMovedMessage(t, 'Steuern', 'waiting')).toBe('Steuern nach Wartend verschoben');
    });

    it('inserts a title or section name literally, even with $ replacement patterns', () => {

        const title = 'Pay $& and $$ {{status}}';
        expect(formatTaskMarkedDoneMessage(passthrough, title)).toBe(`${title} marked Done`);
        expect(formatTaskMovedMessage(passthrough, title, 'waiting')).toBe(`${title} moved to waiting`);
        expect(formatProcessInboxCommitMessage(passthrough, 'trash', title)).toBe(`${title} moved to Trash`);
        expect(formatSomedaySectionMoved(passthrough, 2, 'Ideas $&')).toBe('Moved to Ideas $& (2)');
    });
});

describe('undo of a processed task after sync changed it', () => {
    afterEach(async () => { await flushPendingSave(); resetForTests(); });
    const AT = new Date(Date.now() - 60_000).toISOString();
    const row = (extra: Partial<Task>): Task => ({
        id: 't1', title: 'Inbox item', status: 'done', tags: [], contexts: [], createdAt: AT, updatedAt: AT,
        rev: 2, revBy: 'this-device', ...extra,
    } as Task);

    it('refuses to restore the fields it saw when another device wrote the task after the decision', async () => {
        useTaskStore.setState({ settings: { deviceId: 'this-device' }, _allTasks: [row({})] });
        let release!: () => void;
        const held = new Promise<void>((resolve) => { release = resolve; });

        const save = runSyncStoreSave(async () => {
            await held;
            useTaskStore.setState({ _allTasks: [row({ rev: 3, revBy: 'other-device', tags: ['remote'] })] });
        });
        const undo = undoTaskCompletion('t1', 'inbox', false, { restoreUpdates: { title: 'Inbox item', tags: [], status: 'inbox' } });
        const restore = restoreTaskSnapshot('t1', { tags: [] });
        release();
        await save;
        await expect(undo).rejects.toThrow(/^STALE_REVISION/);
        expect(await restore).toMatchObject({ success: false, error: expect.stringMatching(/^STALE_REVISION/) });
        expect(useTaskStore.getState()._tasksById.get('t1')).toMatchObject({ tags: ['remote'], status: 'done' });
    });

    it('restores when only this device wrote the task since', async () => {
        useTaskStore.setState({ settings: { deviceId: 'this-device' }, _allTasks: [row({ tags: ['decided'] })] });
        await undoTaskCompletion('t1', 'inbox', false, { restoreUpdates: { tags: [], status: 'inbox' } });
        expect(useTaskStore.getState()._tasksById.get('t1')).toMatchObject({ tags: [], status: 'inbox' });
    });
});


describe('undo of a recurring completion', () => {
    beforeEach(() => {
        resetForTests();
        setStorageAdapter({ getData: async () => mockAppData(), saveData: async () => undefined });
        useTaskStore.setState({ _allTasks: [], tasks: [], _tasksById: new Map(), _allProjects: [], projects: [],
            _allSections: [], sections: [], _allAreas: [], areas: [], settings: { deviceId: 'this-device' }, isLoading: false, error: null });
    });
    afterEach(async () => { await flushPendingSave(); resetForTests(); });

    const completeRoutine = async () => {
        const task = await useTaskStore.getState().addTask('Water the plants', { status: 'next', recurrence: { rule: 'daily', strategy: 'strict' }, dueDate: '2026-10-25' });
        expect((await useTaskStore.getState().updateTask(task.id, { status: 'done' })).success).toBe(true);
        const next = useTaskStore.getState()._allTasks.find((row) => row.id !== task.id && !row.deletedAt)!;
        expect(next).toBeDefined();
        return { task, next };
    };

    it('removes the next occurrence it made when nothing edited it', async () => {
        const { task, next } = await completeRoutine();
        await undoTaskCompletion(task.id, 'next', false);
        const state = useTaskStore.getState();
        expect(state._tasksById.get(task.id)?.status).toBe('next');
        expect(state._allTasks.find((row) => row.id === next.id)?.deletedAt).toBeTruthy();
    });

    it('keeps the next occurrence when another device edited it since', async () => {
        const { task, next } = await completeRoutine();
        const later = new Date(Date.parse(next.updatedAt) + 1000).toISOString();
        useTaskStore.setState((state) => ({ _allTasks: state._allTasks.map((row) => (row.id === next.id
            ? { ...row, title: 'Water the plants and herbs', rev: (row.rev ?? 1) + 1, revBy: 'other-device', updatedAt: later } : row)) }));
        await undoTaskCompletion(task.id, 'next', false);
        const state = useTaskStore.getState();
        expect(state._tasksById.get(task.id)?.status).toBe('next');
        expect(state._allTasks.find((row) => row.id === next.id)).toMatchObject({ title: 'Water the plants and herbs' });
        expect(state._allTasks.find((row) => row.id === next.id)?.deletedAt).toBeFalsy();
    });
});

describe('undo of a completed task copied with its project', () => {
    afterEach(async () => { await flushPendingSave(); resetForTests(); vi.useRealTimers(); });

    it('removes only the copy\'s next task when the original was completed at the same moment', async () => {
        setStorageAdapter({ getData: async () => ({ tasks: [], projects: [], sections: [], areas: [], people: [], settings: {} }) as unknown as AppData,
            saveData: async () => undefined });
        useTaskStore.setState({ tasks: [], _allTasks: [], _allProjects: [], _allSections: [], _allAreas: [], settings: {} } as never);
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-03-02T09:00:00.000Z'));
        const project = (await useTaskStore.getState().addProject('Routine', '#123456'))!;
        const first = await useTaskStore.getState().addTask('Water plants', { projectId: project.id, status: 'next',
            dueDate: '2026-03-02', recurrence: { rule: 'daily' } });
        await useTaskStore.getState().updateTask(first.id!, { status: 'done' });
        const original = useTaskStore.getState()._allTasks.find((task) => task.projectId === project.id && task.status === 'next')!;
        await useTaskStore.getState().deleteTask(first.id!);
        vi.setSystemTime(new Date('2026-03-02T10:00:00.000Z'));
        const copyProject = (await useTaskStore.getState().duplicateProject(project.id))!;
        const [copy] = useTaskStore.getState()._allTasks.filter((task) => task.projectId === copyProject.id);
        vi.setSystemTime(new Date('2026-03-02T18:00:00.000Z'));
        await useTaskStore.getState().updateTask(original.id, { status: 'done' });
        await useTaskStore.getState().updateTask(copy.id, { status: 'done' });
        const openIn = (projectId: string) => useTaskStore.getState()._allTasks
            .filter((task) => task.projectId === projectId && !task.deletedAt && task.status !== 'done').map((task) => task.id);
        const originalNext = openIn(project.id);
        expect(originalNext).toHaveLength(1);
        await undoTaskCompletion(copy.id, 'next', false);
        expect(openIn(project.id)).toEqual(originalNext);
        expect(useTaskStore.getState()._tasksById.get(copy.id)?.status).toBe('next');
        expect(openIn(copyProject.id).filter((id) => id !== copy.id
            && useTaskStore.getState()._tasksById.get(id)?.createdAt === '2026-03-02T18:00:00.000Z')).toEqual([]);
    });
});
