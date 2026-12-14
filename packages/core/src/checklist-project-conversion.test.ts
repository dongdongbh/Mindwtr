import { beforeEach, describe, expect, it } from 'vitest';
import { resetForTests, setStorageAdapter, useTaskStore } from './store';
import { checklistProjectBlockReason, prepareChecklistProjectConversion } from './checklist-project-conversion';
import { settingsWithPurgedParentAttachmentDeletes } from './attachment-cleanup';
import type { AppData, Task } from './types';

let saved: AppData | undefined;
let failSave = false;
const source = (): Task => ({ id: 'source', title: 'Launch', status: 'next', tags: ['work'], contexts: ['@computer'],
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', rev: 1,
    description: 'Instructions', dueDate: '2026-12-01', startTime: '2026-11-01', reviewAt: '2026-11-15',
    attachments: [{ id: 'file', kind: 'file', title: 'Brief', uri: '/brief.pdf', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' }],
    checklist: [{ id: 'duplicate', title: 'First', isCompleted: true }, { id: 'duplicate', title: 'Second', isCompleted: false }] });
const prepare = () => {
    const state = useTaskStore.getState();
    const prepared = prepareChecklistProjectConversion(state, state._tasksById.get('source')!, 'Launch');
    if (!prepared.success) throw new Error(prepared.error);
    return prepared.command;
};
beforeEach(() => {
    resetForTests(); saved = undefined; failSave = false;
    setStorageAdapter({ getData: async () => saved!, saveData: async data => {
        if (failSave) throw new Error('Disk unavailable');
        saved = structuredClone(data);
    } });
    useTaskStore.setState({ _allTasks: [source()], _allProjects: [], _allSections: [], _allAreas: [], settings: {} });
});
describe('optional checklist project conversion', () => {
    it('keeps default promotion unchanged', async () => {
        const result = await useTaskStore.getState().promoteTaskToProject('source');
        expect(result.success).toBe(true);
        expect(useTaskStore.getState().tasks).toHaveLength(1);
        expect(useTaskStore.getState().tasks[0].checklist).toEqual(source().checklist);
    });
    it('atomically transfers metadata, preserves checked state/order, replays, and undoes without duplicates', async () => {
        const command = prepare();
        expect(await useTaskStore.getState().convertChecklistToProject(command)).toMatchObject({ success: true });
        expect(saved?.projects[0]).toMatchObject({ supportNotes: 'Instructions', dueDate: '2026-12-01', startDate: '2026-11-01', attachments: source().attachments });
        expect(saved?.tasks.find(task => task.id === 'source')?.deletedAt).toBeTruthy();
        expect(useTaskStore.getState().tasks.map(task => [task.title, task.status, task.order, task.completedAt]))
            .toEqual([['First', 'done', 0, command.project.createdAt], ['Second', 'next', 1, undefined]]);
        expect(useTaskStore.getState().tasks.every(task => !task.dueDate && !task.recurrence && !task.attachments)).toBe(true);
        expect(await useTaskStore.getState().convertChecklistToProject(command)).toMatchObject({ success: true });
        expect(useTaskStore.getState()._allTasks).toHaveLength(3);
        expect(await useTaskStore.getState().undoChecklistToProject(command)).toMatchObject({ success: true });
        expect(useTaskStore.getState().tasks).toHaveLength(1);
        expect(useTaskStore.getState().tasks[0]).toMatchObject({ title: 'Launch', checklist: source().checklist, attachments: source().attachments });
        expect(useTaskStore.getState().projects).toHaveLength(0);
        for (const child of command.tasks) {
            const retired = saved?.tasks.find(task => task.id === child.id);
            expect(retired?.deletedAt).toBeTruthy();
            for (const field of ['projectId', 'sectionId', 'order', 'orderNum'] as const) expect(retired?.[field]).toBeUndefined();
        }
        expect(await useTaskStore.getState().undoChecklistToProject(command)).toMatchObject({ success: true });
    });
    it('rejects a changed source or destination and never overwrites edits during undo', async () => {
        const command = prepare();
        useTaskStore.setState({ _allTasks: [{ ...source(), description: 'New edit' }] });
        expect((await useTaskStore.getState().convertChecklistToProject(command)).success).toBe(false);
        const fresh = prepare();
        await useTaskStore.getState().convertChecklistToProject(fresh);
        await useTaskStore.getState().updateTask(fresh.tasks[1].id, { title: 'Edited child' });
        expect((await useTaskStore.getState().undoChecklistToProject(fresh)).success).toBe(false);
        expect(useTaskStore.getState()._tasksById.get(fresh.tasks[1].id)?.title).toBe('Edited child');
    });
    it('preserves unrelated edits and refuses undo after new tasks were added to the project', async () => {
        const command = prepare();
        await useTaskStore.getState().convertChecklistToProject(command);
        const unrelated = await useTaskStore.getState().addTask('Unrelated');
        expect((await useTaskStore.getState().undoChecklistToProject(command)).success).toBe(true);
        expect(useTaskStore.getState()._tasksById.get(unrelated.id!)?.title).toBe('Unrelated');
        const next = prepare();
        await useTaskStore.getState().convertChecklistToProject(next);
        await useTaskStore.getState().addTask('New project work', { projectId: next.project.id });
        expect((await useTaskStore.getState().undoChecklistToProject(next)).success).toBe(false);
    });
    it('rejects task-only commitments and existing names without changing source data', () => {
        for (const patch of [{ recurrence: 'daily' }, { repeatReminderMinutes: 10 }, { dueDate: '2026-11-01T10:00:00Z' },
            { reviewAt: '2026-11-01T10:00:00Z', suppressMindwtrReminders: true }, { timeSpentMinutes: 10 }, { assignedTo: 'Someone' }, { location: 'Office' }, { status: 'archived' }]) {
            expect(checklistProjectBlockReason({ ...source(), ...patch } as Task)).not.toBeNull();
        }
        const command = prepare();
        useTaskStore.setState({ _allProjects: [command.project] });
        expect(prepareChecklistProjectConversion(useTaskStore.getState(), source(), 'Launch'))
            .toEqual({ success: false, error: 'task.expandChecklistNameExists' });
        expect(useTaskStore.getState()._tasksById.get('source')?.deletedAt).toBeUndefined();
    });
    it('resolves inherited reminders again before conversion, even with a stale legacy snapshot', () => {
        const task: Task = { ...source(), dueDate: '2026-11-01T10:00:00Z', reminderPolicy: 'inherit', suppressMindwtrReminders: true };
        expect(checklistProjectBlockReason(task, { taskReminderDefault: 'skip' })).toBeNull();
        expect(checklistProjectBlockReason(task, { taskReminderDefault: 'send' })).toBe('task.expandChecklistSchedule');
        useTaskStore.setState({ _allTasks: [task], settings: { taskReminderDefault: 'skip' } });
        const command = prepare();
        useTaskStore.setState({ settings: { taskReminderDefault: 'send' } });
        expect(prepareChecklistProjectConversion(useTaskStore.getState(), command.source, 'Launch'))
            .toEqual({ success: false, error: 'task.expandChecklistSchedule' });
    });
    it('turns an item into a project with its notes, a typed first next action and its checklist, and undoes it exactly', async () => {
        const item: Task = { ...source(), status: 'inbox', assignedTo: 'Sam', location: 'Garage', timeEstimate: '30min',
            timeSpentMinutes: 15, priority: 'high', energyLevel: 'low', textDirection: 'rtl' };
        useTaskStore.setState({ _allTasks: [item] });
        const prepared = prepareChecklistProjectConversion(useTaskStore.getState(), item, 'Buy car', undefined, undefined, undefined, {
            nextActions: [{ title: ' Call the dealer ', contexts: ['@phone'], tags: ['car'], dueDate: '2026-11-20', assignedTo: null }],
            project: { supportNotes: 'Brainstorm', dueDate: '2026-12-24', startDate: null, reviewAt: null },
        });
        if (!prepared.success) throw new Error(prepared.error);
        const command = prepared.command;
        expect(await useTaskStore.getState().convertChecklistToProject(command)).toMatchObject({ success: true });
        const project = useTaskStore.getState().projects[0];
        expect(project).toMatchObject({ title: 'Buy car', supportNotes: 'Brainstorm', dueDate: '2026-12-24', tagIds: ['work'],
            attachments: item.attachments });
        expect(project.startDate).toBeUndefined();
        expect(project.reviewAt).toBeUndefined();
        const actions = useTaskStore.getState().tasks;
        expect(actions.map(task => [task.title, task.status, task.projectId])).toEqual([
            ['Call the dealer', 'next', project.id], ['First', 'done', project.id], ['Second', 'next', project.id]]);
        expect(actions.some(task => task.title === 'Buy car' || task.description)).toBe(false);
        expect(actions[0]).toMatchObject({ contexts: ['@phone'], tags: ['car'], dueDate: '2026-11-20', priority: 'high', energyLevel: 'low',
            location: 'Garage', timeEstimate: '30min', timeSpentMinutes: 15, textDirection: 'rtl' });
        expect(actions[0].assignedTo).toBeUndefined();
        expect(actions[1]).toMatchObject({ contexts: ['@computer'], tags: ['work'] });
        expect(actions[1].location).toBeUndefined();
        expect(saved?.tasks.find(task => task.id === 'source')?.deletedAt).toBeTruthy();
        expect(await useTaskStore.getState().convertChecklistToProject(command)).toMatchObject({ success: true });
        expect(useTaskStore.getState()._allTasks).toHaveLength(4);
        expect(await useTaskStore.getState().undoChecklistToProject(command)).toMatchObject({ success: true });
        const restored = useTaskStore.getState()._tasksById.get('source')!;
        const { rev, revBy: _revBy, updatedAt: _updatedAt, ...restoredFields } = restored;
        const { rev: _rev, revBy: _itemRevBy, updatedAt: _itemUpdatedAt, ...itemFields } = item;
        expect(restoredFields).toEqual(itemFields);
        expect(rev).toBeGreaterThan(command.retired.rev!);
        expect(useTaskStore.getState().tasks).toEqual([restored]);
        expect(useTaskStore.getState().projects).toHaveLength(0);
    });
    it('makes a project from an item with no checklist once a next action is typed', () => {
        const item: Task = { ...source(), checklist: undefined };
        const state = useTaskStore.getState();
        expect(checklistProjectBlockReason(item, {}, { nextActions: [] })).toBe('task.expandChecklistInvalid');
        expect(checklistProjectBlockReason(item, {}, { nextActions: [{ title: 'Call' }] })).toBeNull();
        const prepared = prepareChecklistProjectConversion(state, item, 'Launch plan', undefined, undefined, undefined,
            { nextActions: [{ title: 'Call' }] });
        expect(prepared.success && prepared.command.tasks.map(task => task.title)).toEqual(['Call']);
        expect(prepareChecklistProjectConversion(state, item, 'Launch plan', undefined, undefined, undefined,
            { nextActions: [{ title: '  ' }] })).toEqual({ success: false, error: 'task.expandChecklistInvalid' });
    });
    it('moves task details to the first next action instead of refusing, and keeps reminders when the dates stay on actions', () => {
        const busy: Task = { ...source(), assignedTo: 'Someone', location: 'Office', timeSpentMinutes: 10,
            dueDate: '2026-11-01T10:00:00Z', dueReminderLeadMinutes: 30 };
        expect(checklistProjectBlockReason(busy)).not.toBeNull();
        expect(checklistProjectBlockReason(busy, {}, { nextActions: [] })).toBe('task.expandChecklistSchedule');
        expect(checklistProjectBlockReason(busy, {}, { nextActions: [], project: { dueDate: null } })).toBeNull();
        const prepared = prepareChecklistProjectConversion(useTaskStore.getState(), busy, 'Launch', undefined, undefined, undefined,
            { nextActions: [{ title: 'Call', dueDate: busy.dueDate }], project: { dueDate: null, startDate: null, reviewAt: null } });
        if (!prepared.success) throw new Error(prepared.error);
        expect(prepared.command.tasks[0]).toMatchObject({ title: 'Call', dueDate: busy.dueDate, dueReminderLeadMinutes: 30,
            assignedTo: 'Someone', location: 'Office', timeSpentMinutes: 10 });
        for (const patch of [{ recurrence: 'daily' }, { relativeStartOffset: { amount: 1, unit: 'day' } }]) {
            expect(checklistProjectBlockReason({ ...busy, ...patch } as Task, {}, { nextActions: [{ title: 'Call' }], project: {} }))
                .toBe('task.expandChecklistSchedule');
        }
    });
    it('converts a Someday or Waiting item when the caller chose the project, which plain expansion still refuses', () => {
        for (const status of ['someday', 'waiting'] as const) {
            const item: Task = { ...source(), status };
            expect(checklistProjectBlockReason(item)).toBe('task.expandChecklistInactive');
            expect(checklistProjectBlockReason(item, {}, { nextActions: [{ title: 'Call' }] })).toBeNull();
        }
    });
    it('keeps a file the project shares with the trashed item when that item is purged', async () => {
        const shared = { ...source().attachments![0], cloudKey: 'shared-key' };
        useTaskStore.setState({ _allTasks: [{ ...source(), attachments: [shared] }] });
        const prepared = prepareChecklistProjectConversion(useTaskStore.getState(), useTaskStore.getState()._tasksById.get('source')!,
            'Launch', undefined, undefined, undefined, { nextActions: [{ title: 'Call' }] });
        if (!prepared.success) throw new Error(prepared.error);
        await useTaskStore.getState().convertChecklistToProject(prepared.command);
        const state = useTaskStore.getState();
        const trashed = state._tasksById.get('source')!;
        const purge = (projects: typeof state._allProjects) => settingsWithPurgedParentAttachmentDeletes({},
            [trashed, ...state.tasks], projects, new Set(['source']), new Set()).attachments?.pendingRemoteDeletes ?? [];
        expect(state._allProjects[0].attachments?.[0].cloudKey).toBe('shared-key');
        expect(purge(state._allProjects)).toEqual([]);
        expect(purge([])).toEqual([{ cloudKey: 'shared-key' }]);
    });
    it('retains one conversion across a failed save and retry', async () => {
        const command = prepare(); failSave = true;
        const failed = await useTaskStore.getState().convertChecklistToProject(command);
        expect(failed.success).toBe(false);
        failSave = false;
        expect((await useTaskStore.getState().convertChecklistToProject(command)).success).toBe(true);
        expect(saved?.tasks).toHaveLength(3);
        expect(saved?.projects).toHaveLength(1);
    });
});
