import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as logger from './logger';
import { flushPendingSave, resetForTests, setStorageAdapter, useTaskStore } from './store';
import { checklistProjectBlockReason, prepareChecklistProjectConversion, type ProjectConversionOptions } from './checklist-project-conversion';
import { markMissingLocalAttachmentFiles, runAttachmentCleanupLifecycle, settingsWithPurgedParentAttachmentDeletes } from './attachment-cleanup';
import { applyAttachmentPatches, collectAttachmentsById } from './attachment-transfer';
import { isNativeAttachmentCleanupWitnessEligible, prepareNativeAttachmentCleanupWitness } from './native-attachment-cleanup';
import { mergeAppDataWithStats } from './sync';
import type { AppData, Attachment, Task } from './types';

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
        expect(checklistProjectBlockReason(busy, {}, { nextActions: [], project: { dueDate: null } })).toBe('task.expandChecklistSchedule');
        expect(checklistProjectBlockReason(busy, {}, { nextActions: [], project: { dueDate: null, startDate: null, reviewAt: null } })).toBeNull();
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

const inboxOptions = (nextActions: string[], project: ProjectConversionOptions['project'] = { supportNotes: null }): ProjectConversionOptions => ({
    nextActions: nextActions.map(title => ({ title })), project });
const convertItem = async (item: Task, options?: ProjectConversionOptions, title = 'Car project') => {
    useTaskStore.setState({ _allTasks: [item] });
    const prepared = prepareChecklistProjectConversion(useTaskStore.getState(), item, title, undefined, undefined, undefined, options);
    if (!prepared.success) throw new Error(prepared.error);
    expect(await useTaskStore.getState().convertChecklistToProject(prepared.command)).toMatchObject({ success: true });
    return prepared.command;
};
const snapshot = async () => { await flushPendingSave(); return structuredClone(saved!); };
const cleanup = async (appData: AppData) => {
    const local: string[] = []; const remote: string[] = [];
    const result = await runAttachmentCleanupLifecycle({ appData,
        deleteLocalAttachment: async attachment => { local.push(attachment.uri); },
        deleteRemoteAttachment: async target => { remote.push(target.cloudKey); } });
    return { local, remote, data: result.appData };
};
const nativeRows = (data: AppData) => ({ version: 1 as const,
    tasks: data.tasks.map(t => ({ id: t.id, purgedAt: t.purgedAt ?? null, attachments: t.attachments ? JSON.stringify(t.attachments) : null })),
    projects: data.projects.map(p => ({ id: p.id, purgedAt: p.purgedAt ?? null, attachments: p.attachments ? JSON.stringify(p.attachments) : null })) });
const nativeCleanup = async (appData: AppData) => {
    const local: string[] = []; const refused: string[] = [];
    const result = await runAttachmentCleanupLifecycle({ appData, deleteRemoteAttachment: async () => {},
        deleteLocalAttachment: async attachment => {
            const rows = nativeRows(appData);
            const witness = prepareNativeAttachmentCleanupWitness(rows, { attachmentID: attachment.id, targetURI: attachment.uri });
            (witness && isNativeAttachmentCleanupWitnessEligible(rows, witness) ? local : refused).push(attachment.uri);
        } });
    return { local, refused, data: result.appData };
};
const file: Attachment = { id: 'att1', kind: 'file', title: 'Brief', uri: '/data/brief.pdf', cloudKey: 'attachments/att1.pdf',
    localStatus: 'available', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' };
const inboxItem = (props: Partial<Task> = {}): Task => ({ ...source(), status: 'inbox', checklist: undefined, description: undefined,
    dueDate: undefined, startTime: undefined, reviewAt: undefined, attachments: [file], ...props });

describe('task to project review fixes', () => {
    it('falls back when a reminder would land on the project, and converts when every date moves to the actions', () => {
        const due = '2026-12-20T09:00:00.000Z';
        const step = [{ id: 'c1', title: 'Step', isCompleted: false }];
        const blocked: [Partial<Task>, ProjectConversionOptions, AppData['settings']][] = [
            [{ dueDate: due, dueReminderLeadMinutes: 30 }, inboxOptions([]), {}],
            [{ dueDate: due, dueReminderLeadMinutes: 30 }, inboxOptions(['Extra']), {}],
            [{ dueDate: due }, inboxOptions([]), { taskReminderDefault: 'send' } as AppData['settings']],
            [{ startTime: due, startReminderLeadMinutes: 10 }, inboxOptions([]), {}],
            [{ dueDate: due, dueReminderLeadMinutes: 30 }, inboxOptions(['Call'], { dueDate: null, startDate: null }), {}],
        ];
        for (const [props, options, settings] of blocked) {
            useTaskStore.setState({ settings });
            expect(prepareChecklistProjectConversion(useTaskStore.getState(), inboxItem({ checklist: step, ...props }), 'Car project',
                undefined, undefined, undefined, options)).toEqual({ success: false, error: 'task.expandChecklistSchedule' });
        }
        useTaskStore.setState({ settings: {} });
        const moved = prepareChecklistProjectConversion(useTaskStore.getState(), inboxItem({ checklist: step, dueDate: due, dueReminderLeadMinutes: 30 }),
            'Car project', undefined, undefined, undefined,
            { nextActions: [{ title: 'Call', dueDate: due }], project: { supportNotes: null, dueDate: null, startDate: null, reviewAt: null } });
        if (!moved.success) throw new Error(moved.error);
        expect(moved.command.project.dueDate).toBeUndefined();
        expect(moved.command.tasks[0]).toMatchObject({ title: 'Call', dueDate: due, dueReminderLeadMinutes: 30 });
    });
    it('shares the item attachment rows with the project, skips removed attachments, and keeps Undo exact', async () => {
        const removed: Attachment = { ...file, id: 'gone', uri: '/data/gone.pdf', cloudKey: undefined, deletedAt: '2026-01-02T00:00:00Z' };
        const link: Attachment = { ...file, id: 'lnk', kind: 'link', uri: 'https://example.com', cloudKey: undefined };
        const command = await convertItem(inboxItem({ attachments: [file, removed] }), inboxOptions(['Call'], { supportNotes: null,
            attachments: [file, removed, link] }));
        expect(command.project.attachments).toEqual([file, link]);
        const plain = await convertItem({ ...inboxItem({ status: 'next', attachments: [file, removed] }), id: 'plain',
            checklist: [{ id: 'c', title: 'Step', isCompleted: false }] }, undefined, 'Plain project');
        expect(plain.project.attachments).toEqual([file]);
        expect(await useTaskStore.getState().undoChecklistToProject(plain)).toMatchObject({ success: true });
        expect(useTaskStore.getState()._tasksById.get('plain')!.attachments).toEqual([file, removed]);
    });
    it('keeps a removed project attachment removed after the trashed item is purged and a peer still has the old copy', async () => {
        await convertItem(inboxItem(), inboxOptions(['Call']));
        const peer = await snapshot();
        const project = useTaskStore.getState()._allProjects[0];
        const now = new Date().toISOString();
        await useTaskStore.getState().updateProject(project.id, { attachments: project.attachments!.map(a => ({ ...a, deletedAt: now, updatedAt: now })) });
        await useTaskStore.getState().purgeTask('source');
        const info = vi.spyOn(logger, 'logInfo');
        const cleaned = await cleanup(await snapshot());
        expect(info.mock.calls.filter(([message]) => message === 'Attachment cleanup kept a row that shares a cleaned id')
            .map(([, options]) => options?.context)).toEqual([{ releaseCheck: 'v1.4.1/attachment-cleanup-shared-id', keptRows: 1 }]);
        info.mockRestore();
        expect(cleaned.local).toEqual([file.uri]);
        expect(cleaned.remote).toEqual([file.cloudKey]);
        const merged = mergeAppDataWithStats(cleaned.data, peer).data;
        expect(merged.projects[0].attachments).toEqual([expect.objectContaining({ uri: file.uri, deletedAt: expect.any(String) })]);
    });
    it('deletes the shared file once the trashed item is purged, after a cleanup ran while the item was still in Trash', async () => {
        await convertItem(inboxItem(), inboxOptions(['Call']));
        const project = useTaskStore.getState()._allProjects[0];
        const now = new Date().toISOString();
        await useTaskStore.getState().updateProject(project.id, { attachments: project.attachments!.map(a => ({ ...a, deletedAt: now, updatedAt: now })) });
        const whileInTrash = await cleanup(await snapshot());
        expect(whileInTrash).toMatchObject({ local: [], remote: [] });
        saved = whileInTrash.data;
        await useTaskStore.getState().fetchData();
        await useTaskStore.getState().purgeTask('source');
        const purged = await snapshot();
        expect(purged.settings.attachments?.pendingRemoteDeletes).toEqual([expect.objectContaining({ cloudKey: file.cloudKey })]);
        const afterPurge = await cleanup(purged);
        expect(afterPurge.local).toEqual([file.uri]);
        expect(afterPurge.remote).toEqual([file.cloudKey]);
        expect(afterPurge.data.tasks.find(task => task.id === 'source')?.attachments).toEqual([]);
        expect(afterPurge.data.projects[0].attachments).toEqual([expect.objectContaining({ id: file.id, deletedAt: now })]);
        expect(await cleanup(afterPurge.data)).toMatchObject({ local: [], remote: [] });
    });
    it('deletes the shared file through the native iOS witness once the trashed item is purged, after the removed copy was marked missing', async () => {
        await convertItem(inboxItem(), inboxOptions(['Call']));
        const project = useTaskStore.getState()._allProjects[0];
        const now = new Date().toISOString();
        await useTaskStore.getState().updateProject(project.id, { attachments: project.attachments!.map(a => ({ ...a, deletedAt: now, updatedAt: now })) });
        const whileInTrash = await nativeCleanup(await snapshot());
        expect(whileInTrash).toMatchObject({ local: [], refused: [] });
        expect(whileInTrash.data.projects[0].attachments).toEqual([expect.objectContaining({ id: file.id, localStatus: 'missing' })]);
        saved = whileInTrash.data;
        await useTaskStore.getState().fetchData();
        await useTaskStore.getState().purgeTask('source');
        const afterPurge = await nativeCleanup(await snapshot());
        expect(afterPurge).toMatchObject({ local: [file.uri], refused: [] });
        expect(afterPurge.data.tasks.find(task => task.id === 'source')?.attachments).toEqual([]);
        expect(await nativeCleanup(afterPurge.data)).toMatchObject({ local: [], refused: [] });
    });
    it('retries the shared file through the native iOS witness at the purge, after both removed copies were refused and marked missing', async () => {
        await convertItem(inboxItem(), inboxOptions(['Call']));
        const now = new Date().toISOString();
        const removed = (attachments?: Attachment[]) => attachments!.map(a => ({ ...a, deletedAt: now, updatedAt: now }));
        const trashed = await snapshot();
        const bothRemoved: AppData = { ...trashed,
            tasks: trashed.tasks.map(task => task.id === 'source' ? { ...task, attachments: removed(task.attachments) } : task),
            projects: trashed.projects.map(project => ({ ...project, attachments: removed(project.attachments) })) };
        const refused = await nativeCleanup(bothRemoved);
        expect(refused).toMatchObject({ local: [], refused: [file.uri] });
        const missing = [...refused.data.tasks.filter(task => task.id === 'source'), ...refused.data.projects]
            .flatMap(parent => parent.attachments ?? []).map(a => a.localStatus);
        expect(missing).toEqual(['missing', 'missing']);
        expect(await nativeCleanup(refused.data)).toMatchObject({ local: [], refused: [] });
        const purged: AppData = { ...refused.data,
            tasks: refused.data.tasks.map(task => task.id === 'source' ? { ...task, purgedAt: now } : task) };
        const afterPurge = await nativeCleanup(purged);
        expect(afterPurge).toMatchObject({ local: [file.uri], refused: [] });
        expect(await nativeCleanup(afterPurge.data)).toMatchObject({ local: [], refused: [] });
    });
    it('keeps the project file when the restored item drops its own copy', async () => {
        await convertItem(inboxItem(), inboxOptions(['Call']));
        await useTaskStore.getState().restoreTask('source');
        const now = new Date().toISOString();
        await useTaskStore.getState().updateTask('source', { attachments: [{ ...file, deletedAt: now, updatedAt: now }] });
        const info = vi.spyOn(logger, 'logInfo');
        const cleaned = await cleanup(await snapshot());
        await cleanup((await cleanup(cleaned.data)).data);
        expect(info.mock.calls.filter(([message]) => message === 'Attachment cleanup kept a row that shares a cleaned id')
            .map(([, options]) => options?.context)).toEqual([{ releaseCheck: 'v1.4.1/attachment-cleanup-shared-id', keptRows: 1 }]);
        info.mockRestore();
        expect(cleaned.local).toEqual([]);
        expect(cleaned.remote).toEqual([]);
        expect(cleaned.data.projects[0].attachments?.[0]).toMatchObject({ uri: file.uri, localStatus: 'available' });
        expect(cleaned.data.projects[0].attachments?.[0].deletedAt).toBeUndefined();
    });
    it('keeps the restored item\'s removed copy removed when the project copy is uploaded, downloaded or found missing', async () => {
        await convertItem(inboxItem(), inboxOptions(['Call']));
        await useTaskStore.getState().restoreTask('source');
        const now = new Date().toISOString();
        const removed = { ...file, deletedAt: now, updatedAt: now };
        await useTaskStore.getState().updateTask('source', { attachments: [removed] });
        const data = await snapshot();
        const taskCopy = (next: AppData) => next.tasks.find(task => task.id === 'source')!.attachments;
        expect(collectAttachmentsById(data).get(file.id)).toEqual(file);
        const reversed = { ...data, projects: data.projects.map(project => ({ ...project, attachments: [removed] })),
            tasks: data.tasks.map(task => task.id === 'source' ? { ...task, attachments: [file] } : task) };
        expect(collectAttachmentsById(reversed).get(file.id)).toEqual(file);
        const info = vi.spyOn(logger, 'logInfo');
        const uploaded = applyAttachmentPatches(data, new Map([[file.id, { ...file, cloudKey: 'attachments/att1-v2.pdf' }]]));
        expect(info.mock.calls.filter(([message]) => message === 'Attachment update skipped a removed copy that shares its id')
            .map(([, options]) => options?.context)).toEqual([{ releaseCheck: 'v1.4.1/attachment-patch-keeps-removed-copy', keptRemoved: 1 }]);
        info.mockRestore();
        expect(taskCopy(uploaded)).toEqual([removed]);
        expect(uploaded.projects[0].attachments).toEqual([{ ...file, cloudKey: 'attachments/att1-v2.pdf' }]);
        const missing = await markMissingLocalAttachmentFiles(data, async () => 'confirmed-not-found');
        expect(taskCopy(missing)).toEqual([removed]);
        expect(missing.projects[0].attachments).toEqual([{ ...file, localStatus: 'missing' }]);
    });
    it('deletes the shared file only when both rows are gone, on the native iOS witness too', async () => {
        const command = await convertItem(inboxItem(), inboxOptions(['Call']));
        await useTaskStore.getState().purgeTask('source');
        const kept = await cleanup(await snapshot());
        expect(kept).toMatchObject({ local: [], remote: [] });
        expect(kept.data.projects[0].attachments).toEqual([file]);
        const now = new Date().toISOString();
        const bothGone: AppData = { ...kept.data, projects: kept.data.projects.map(project => ({ ...project,
            attachments: [{ ...file, deletedAt: now, updatedAt: now }] })) };
        expect(prepareNativeAttachmentCleanupWitness(nativeRows(kept.data), { attachmentID: file.id, targetURI: file.uri })).toBeNull();
        expect(prepareNativeAttachmentCleanupWitness(nativeRows(bothGone), { attachmentID: file.id, targetURI: file.uri }))
            .toMatchObject({ parentKind: 'project', parentID: command.project.id });
        const deleted = await cleanup(bothGone);
        expect(deleted).toMatchObject({ local: [file.uri], remote: [file.cloudKey] });
        expect(deleted.data.tasks.find(task => task.id === 'source')?.attachments).toEqual([]);
        expect(deleted.data.projects[0].attachments).toEqual([expect.objectContaining({ id: file.id, deletedAt: now })]);
        expect(prepareNativeAttachmentCleanupWitness(nativeRows({ ...deleted.data, projects: bothGone.projects }),
            { attachmentID: file.id, targetURI: file.uri })).toMatchObject({ parentKind: 'project', parentID: command.project.id });
    });
    it('logs how many attachments the project got on both the typed and the plain checklist path', async () => {
        const info = vi.spyOn(logger, 'logInfo');
        const copies = () => info.mock.calls.filter(([message]) => message === 'Project made from a task got its attachments')
            .map(([, options]) => options?.context);
        await convertItem(inboxItem(), inboxOptions(['Call']));
        await convertItem({ ...inboxItem({ status: 'next', attachments: [file, { ...file, id: 'att2', uri: '/data/two.pdf' }] }), id: 'plain',
            checklist: [{ id: 'c', title: 'Step', isCompleted: false }] }, undefined, 'Plain project');
        expect(copies()).toEqual([
            { releaseCheck: 'v1.4.1/task-to-project-attachments', conversion: 'typed', projectAttachments: 1 },
            { releaseCheck: 'v1.4.1/task-to-project-attachments', conversion: 'checklist', projectAttachments: 2 },
        ]);
        info.mockRestore();
    });
    it('skips blank checklist rows when the caller chose the next actions', () => {
        const item = inboxItem({ checklist: [{ id: 'c1', title: 'Step', isCompleted: false }, { id: 'c2', title: '  ', isCompleted: false }] });
        expect(checklistProjectBlockReason(item)).toBe('task.expandChecklistInvalid');
        const prepared = prepareChecklistProjectConversion(useTaskStore.getState(), item, 'Car project', undefined, undefined, undefined, inboxOptions(['Call']));
        expect(prepared.success && prepared.command.tasks.map(task => task.title)).toEqual(['Call', 'Step']);
        const blankOnly = inboxItem({ checklist: [{ id: 'c2', title: ' ', isCompleted: false }] });
        expect(checklistProjectBlockReason(blankOnly, {}, inboxOptions([]))).toBe('task.expandChecklistInvalid');
    });
    it('keeps the item in Focus through its first open next action', () => {
        const item = inboxItem({ status: 'next', isFocusedToday: true, focusOrder: 4, viewSectionIds: { focus: 'vs-focus', someday: 'vs-someday' },
            location: 'Garage', checklist: [{ id: 'c1', title: 'Done step', isCompleted: true }, { id: 'c2', title: 'Open step', isCompleted: false }] });
        const prepared = prepareChecklistProjectConversion(useTaskStore.getState(), item, 'Car project', undefined, undefined, undefined, inboxOptions([]));
        if (!prepared.success) throw new Error(prepared.error);
        const [done, open] = prepared.command.tasks;
        expect(done).toMatchObject({ title: 'Done step', status: 'done', isFocusedToday: false });
        expect(done.location).toBeUndefined();
        expect(open).toMatchObject({ title: 'Open step', status: 'next', isFocusedToday: true, focusOrder: 4,
            viewSectionIds: { focus: 'vs-focus' }, location: 'Garage' });
    });
});
