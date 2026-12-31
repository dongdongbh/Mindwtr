import { useState } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { flushPendingSave, isProcessInboxReturningTask, useTaskStore, type AppData, type Area, type Project, type Task } from '@mindwtr/core';
import { useUiStore } from '../../../store/ui-store';
import { useInboxProcessingController } from './useInboxProcessingController';
import { holdSyncSave } from '../../../test/hold-sync-save';
import { isTauriRuntime } from '../../../lib/runtime';

const importDroppedMock = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/attachment-import', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../../lib/attachment-import')>()),
    importDroppedFileAttachment: importDroppedMock,
}));
vi.mock('../../../lib/runtime', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../../lib/runtime')>()),
    isTauriRuntime: vi.fn(() => false),
}));

type InboxControllerOptions = Parameters<typeof useInboxProcessingController>[0];
type AddTask = InboxControllerOptions['addTask'];
type UpdateTask = InboxControllerOptions['updateTask'];
type InboxWizard = ReturnType<typeof useInboxProcessingController>['wizardProps'];

const makeTask = (id: string, status: Task['status'] = 'inbox'): Task => ({
    id,
    title: `Task ${id}`,
    status,
    createdAt: '2026-07-15T00:00:00.000Z',
    updatedAt: '2026-07-15T00:00:00.000Z',
} as Task);

afterEach(() => {
    useTaskStore.setState({ _allTasks: [] });
});

describe('useInboxProcessingController session reconciliation', () => {
    it('advances when the current task leaves Inbox and closes when none remain', async () => {
        const setProcessingSpy = vi.fn();
        const initialTasks = [makeTask('one'), makeTask('two')];
        const { result, rerender } = renderHook(
            ({ tasks }: { tasks: Task[] }) => {
                const [isProcessing, setIsProcessingState] = useState(true);
                const setIsProcessing = (value: boolean) => {
                    setProcessingSpy(value);
                    setIsProcessingState(value);
                };
                return {
                    isProcessing,
                    controller: useInboxProcessingController({
                        t: (key) => key,
                        tasks,
                        projects: [],
                        areas: [],
                        settings: {},
                        addProject: async () => null,
                        addTask: async () => ({ success: true }),
                        updateTask: async () => ({ success: true }),
                        deleteTask: async () => ({ success: true }),
                        allContexts: [],
                        allTags: [],
                        isProcessing,
                        setIsProcessing,
                    }),
                };
            },
            { initialProps: { tasks: initialTasks } },
        );

        await waitFor(() => {
            expect(result.current.controller.wizardProps.processingTask?.id).toBe('one');
        });

        rerender({ tasks: [makeTask('one', 'next'), makeTask('two')] });

        await waitFor(() => {
            expect(result.current.controller.wizardProps.processingTask?.id).toBe('two');
        });

        rerender({ tasks: [makeTask('one', 'next'), makeTask('two', 'done')] });

        await waitFor(() => {
            expect(result.current.isProcessing).toBe(false);
        });
        expect(setProcessingSpy).toHaveBeenLastCalledWith(false);
    });

    it('matches against the full store and refreshes for draft, task, and store changes without writes', async () => {
        const updateTask = vi.fn(async () => ({ success: true }));
        const deleteTask = vi.fn(async () => ({ success: true }));
        const planTask = { ...makeTask('plan'), title: 'Plan launch' };
        const donePlan = { ...makeTask('done-plan', 'done'), title: 'Plan launch' };
        const venueTask = { ...makeTask('venue'), title: 'Book venue' };
        const archivedVenue = { ...makeTask('archived-venue', 'archived'), title: 'Book venue' };
        const initialTasks = [planTask, donePlan, venueTask, archivedVenue];
        useTaskStore.setState({ _allTasks: initialTasks });
        const { result, rerender } = renderHook(
            ({ tasks }: { tasks: Task[] }) => {
                const [isProcessing, setIsProcessing] = useState(true);
                return useInboxProcessingController({
                    t: (key) => key,
                    tasks,
                    projects: [],
                    areas: [],
                    settings: {},
                    addProject: async () => null,
                    addTask: async () => ({ success: true }),
                    updateTask,
                    deleteTask,
                    allContexts: [],
                    allTags: [],
                    isProcessing,
                    setIsProcessing,
                });
            },
            { initialProps: { tasks: initialTasks } },
        );

        await waitFor(() => {
            expect(result.current.wizardProps.processingTask?.id).toBe('plan');
        });
        expect(result.current.wizardProps.similarTasks.map((task) => task.id)).toEqual(['done-plan']);

        act(() => {
            result.current.wizardProps.setField('title', 'A wholly different title');
        });
        expect(result.current.wizardProps.similarTasks).toEqual([]);

        const venueSessionTasks: Task[] = [
            { ...planTask, status: 'next' },
            donePlan,
            venueTask,
            archivedVenue,
        ];
        act(() => {
            useTaskStore.setState({ _allTasks: venueSessionTasks });
        });
        rerender({ tasks: venueSessionTasks });
        await waitFor(() => {
            expect(result.current.wizardProps.processingTask?.id).toBe('venue');
        });
        expect(result.current.wizardProps.similarTasks.map((task) => task.id)).toEqual(['archived-venue']);

        const updatedStoreTasks: Task[] = [
            { ...planTask, status: 'next' },
            donePlan,
            venueTask,
            { ...archivedVenue, title: 'Reserve venue' },
        ];
        act(() => {
            useTaskStore.setState({ _allTasks: updatedStoreTasks });
        });
        rerender({ tasks: updatedStoreTasks });
        await waitFor(() => {
            expect(result.current.wizardProps.similarTasks).toEqual([]);
        });
        expect(updateTask).not.toHaveBeenCalled();
        expect(deleteTask).not.toHaveBeenCalled();
    });
});

describe('useInboxProcessingController not-actionable destinations', () => {
    const tasks = [makeTask('one')];
    const projects = [
        { id: 'p1', title: 'Project', status: 'active' } as Project,
        { id: 'p2', title: 'Work Project', status: 'active', areaId: 'area-1' } as Project,
    ];
    const areas: never[] = [];
    const tokens: string[] = [];
    const settings = {};

    const renderController = (
        updateTask: UpdateTask,
        controllerSettings: Parameters<typeof useInboxProcessingController>[0]['settings'] = settings,
        controllerTasks: Task[] = tasks,
    ) => renderHook(() => {


        const [isProcessing, setIsProcessing] = useState(true);
        return useInboxProcessingController({
            t: (key) => key,
            tasks: controllerTasks,
            projects,
            areas,
            settings: controllerSettings,
            addProject: async () => null,
            addTask: async () => ({ success: true }),
            updateTask,
            deleteTask: async () => ({ success: true }),
            allContexts: tokens,
            allTags: tokens,
            isProcessing,
            setIsProcessing,
        });
    });

    it('preserves concurrent file updates, link edits, and tombstones when saving an added link', async () => {
        const attachment = (id: string) => ({ id, kind: 'link' as const, title: id, uri: `https://${id}.example`, createdAt: tasks[0].createdAt, updatedAt: tasks[0].updatedAt });
        const file = { ...attachment('file'), kind: 'file' as const, uri: '/data/attachments/file.pdf', size: 4 };
        const opened = { ...tasks[0], attachments: [file, attachment('edited'), attachment('deleted')] };
        useTaskStore.setState({ _allTasks: [opened] });
        const { result } = renderController((id, updates) => useTaskStore.getState().updateTask(id, updates), settings, [opened]);
        await waitFor(() => expect(result.current.wizardProps.processingTask?.id).toBe('one'));
        act(() => {
            expect(result.current.wizardProps.onAddLinks('not a URL')).toBe(false);
            expect(result.current.wizardProps.onAddLinks('Draft | https://draft.example')).toBe(true);
        });
        const remoteAttachments = [
            { ...file, size: 8, cloudKey: 'attachments/file.pdf' },
            { ...attachment('edited'), title: 'Changed remotely', uri: 'https://changed.example' },
            { ...attachment('deleted'), deletedAt: new Date().toISOString() },
            attachment('new'),
        ];
        const finish = holdSyncSave(() => useTaskStore.setState({ _allTasks: [{ ...opened, rev: 5, attachments: remoteAttachments }] }));
        let committed!: Promise<unknown>;
        act(() => { committed = Promise.resolve(result.current.wizardProps.handleConfirmReference()); });
        await finish();
        await act(async () => { await committed; });
        const saved = useTaskStore.getState()._tasksById.get('one');
        expect(saved?.status).toBe('reference');
        expect(saved?.attachments).toEqual([...remoteAttachments, expect.objectContaining({ title: 'Draft', uri: 'https://draft.example' })]);
    });

    it('saves a picture pasted into the notes as a task attachment when the item is processed (#1684)', async () => {
        vi.mocked(isTauriRuntime).mockReturnValue(true);
        const image = { id: 'inbox-image', kind: 'file' as const, title: 'pasted-image-1.png', uri: '/data/attachments/inbox-image.png', mimeType: 'image/png', createdAt: tasks[0].createdAt, updatedAt: tasks[0].updatedAt };
        importDroppedMock.mockResolvedValue({ attachment: image });
        useTaskStore.setState({ _allTasks: tasks });
        const { result } = renderController((id, updates) => useTaskStore.getState().updateTask(id, updates));
        await waitFor(() => expect(result.current.wizardProps.processingTask?.id).toBe('one'));
        let imported: unknown;
        await act(async () => {
            imported = await result.current.wizardProps.onImportPastedImage!(new File(['x'], 'pasted-image-1.png', { type: 'image/png' }));
        });
        expect(imported).toEqual([image]);
        expect(useTaskStore.getState()._tasksById.get('one')?.attachments ?? []).toEqual([]);
        await act(async () => { await result.current.wizardProps.handleConfirmReference(); });
        expect(useTaskStore.getState()._tasksById.get('one')?.attachments).toEqual([image]);
        vi.mocked(isTauriRuntime).mockReturnValue(false);
    });

    it('leaves pasted pictures out of Inbox notes in the browser (#1684)', async () => {
        importDroppedMock.mockReset();
        useTaskStore.setState({ _allTasks: tasks });
        const { result } = renderController((id, updates) => useTaskStore.getState().updateTask(id, updates));
        await waitFor(() => expect(result.current.wizardProps.processingTask?.id).toBe('one'));
        await expect(result.current.wizardProps.onImportPastedImage!(new File(['x'], 'a.png', { type: 'image/png' }))).resolves.toEqual([]);
        expect(importDroppedMock).not.toHaveBeenCalled();
    });

    it('appends a title link to the attachments a sync save published while the write waited', async () => {
        useTaskStore.setState({ _allTasks: tasks });
        const updateTask: UpdateTask = (id, updates) => useTaskStore.getState().updateTask(id, updates);
        const { result } = renderController(updateTask);
        await waitFor(() => {
            expect(result.current.wizardProps.processingTask?.id).toBe('one');
        });
        act(() => {
            result.current.wizardProps.setField('title', 'Call Alice /link:https://notes.example');
            expect(result.current.wizardProps.onAddLinks('Draft | https://draft.example')).toBe(true);
        });
        const remote = { id: 'att-remote', kind: 'link' as const, title: 'Remote', uri: 'https://remote.example',
            createdAt: '2026-07-15T00:00:00.000Z', updatedAt: '2026-07-15T00:00:00.000Z' };

        const finish = holdSyncSave(() => useTaskStore.setState({
            _allTasks: useTaskStore.getState()._allTasks.map((task) => (task.id === 'one' ? { ...task, rev: 5, attachments: [remote] } : task)),
        }));
        let committed!: Promise<unknown>;
        act(() => {
            committed = Promise.resolve(result.current.wizardProps.handleConfirmReference());
        });
        await finish();
        await act(async () => { await committed; });

        expect(useTaskStore.getState()._tasksById.get('one')?.attachments?.map((attachment) => attachment.uri))
            .toEqual(['https://remote.example', 'https://notes.example', 'https://draft.example']);
    });

    it('merges the picked tags onto the tags a sync save published, and still appends a title link', async () => {
        useTaskStore.setState({ _allTasks: tasks });
        const updateTask: UpdateTask = (id, updates) => useTaskStore.getState().updateTask(id, updates);
        const { result } = renderController(updateTask);
        await waitFor(() => {
            expect(result.current.wizardProps.processingTask?.id).toBe('one');
        });
        act(() => {
            result.current.wizardProps.setField('title', 'Call Alice /link:https://notes.example');
            result.current.wizardProps.setField('tags', '#mine');
        });
        const remote = { id: 'att-remote', kind: 'link' as const, title: 'Remote', uri: 'https://remote.example',
            createdAt: '2026-07-15T00:00:00.000Z', updatedAt: '2026-07-15T00:00:00.000Z' };

        const finish = holdSyncSave(() => useTaskStore.setState({
            _allTasks: useTaskStore.getState()._allTasks.map((task) => (task.id === 'one'
                ? { ...task, rev: 5, tags: ['#remote'], attachments: [remote] }
                : task)),
        }));
        let committed!: Promise<unknown>;
        act(() => {
            committed = Promise.resolve(result.current.wizardProps.handleConfirmReference());
        });
        await finish();
        await act(async () => { await committed; });

        const stored = useTaskStore.getState()._tasksById.get('one');
        expect(stored?.tags).toEqual(['#remote', '#mine']);
        expect(stored?.attachments?.map((attachment) => attachment.uri)).toEqual(['https://remote.example', 'https://notes.example']);
    });


    it.each([
        ['reference', (wizard: ReturnType<typeof renderController>['result']['current']['wizardProps']) => wizard.handleConfirmReference()],
        ['someday', (wizard: ReturnType<typeof renderController>['result']['current']['wizardProps']) => wizard.handleConfirmSomeday()],
    ] as const)('keeps the picked project when the item goes to %s', async (status, commit) => {
        const updateTask = vi.fn(async () => ({ success: true }));
        const { result } = renderController(updateTask);

        await waitFor(() => {
            expect(result.current.wizardProps.processingTask?.id).toBe('one');
        });

        act(() => {
            result.current.wizardProps.setField('projectId', 'p1');
        });
        await act(async () => {
            await commit(result.current.wizardProps);
        });

        expect(updateTask).toHaveBeenCalledWith('one', expect.objectContaining({
            status,
            projectId: 'p1',
        }));
    });

    it('routes guided Someday through organization controls before committing', async () => {
        const updateTask = vi.fn(async () => ({ success: true }));
        const { result } = renderController(updateTask);

        await waitFor(() => {
            expect(result.current.wizardProps.processingTask?.id).toBe('one');
        });
        await act(async () => {
            await result.current.wizardProps.handleNotActionable('someday');
        });

        expect(result.current.wizardProps.processingStep).toBe('someday');
        expect(updateTask).not.toHaveBeenCalled();
    });


    it('routes guided Reference through organization controls when only containers are shown', async () => {
        const updateTask = vi.fn(async () => ({ success: true }));
        const { result } = renderController(updateTask, {
            gtd: { inboxProcessing: { contextStepEnabled: false } },
        } as Parameters<typeof useInboxProcessingController>[0]['settings']);

        await waitFor(() => {
            expect(result.current.wizardProps.processingTask?.id).toBe('one');
        });
        await act(async () => {
            await result.current.wizardProps.handleNotActionable('reference');
        });

        expect(result.current.wizardProps.processingStep).toBe('reference');
        expect(updateTask).not.toHaveBeenCalled();

        act(() => {
            result.current.wizardProps.setField('projectId', 'p1');
        });
        await act(async () => {
            await result.current.wizardProps.handleConfirmReference();
        });

        expect(updateTask).toHaveBeenCalledWith('one', expect.objectContaining({
            status: 'reference',
            projectId: 'p1',
        }));
    });

    it('keeps picked organization fields when delegated to Waiting', async () => {
        const updateTask = vi.fn(async () => ({ success: true }));
        const { result } = renderController(updateTask);

        await waitFor(() => {
            expect(result.current.wizardProps.processingTask?.id).toBe('one');
        });

        act(() => {
            result.current.wizardProps.setField('projectId', 'p1');
            result.current.wizardProps.toggleContext('@work');
            result.current.wizardProps.toggleTag('#follow-up');
        });
        await act(async () => {
            await result.current.wizardProps.handleConfirmWaiting();
        });

        expect(updateTask).toHaveBeenCalledWith('one', expect.objectContaining({
            status: 'waiting',
            projectId: 'p1',
            contexts: ['@work'],
            tags: ['#follow-up'],
        }));
    });

    it('lets the explicit Waiting follow-up override a parsed review command', async () => {
        const updateTask = vi.fn(async () => ({ success: true }));
        const { result } = renderController(updateTask);

        await waitFor(() => {
            expect(result.current.wizardProps.processingTask?.id).toBe('one');
        });

        act(() => {
            result.current.wizardProps.setField('title', 'Task one /review:2026-09-10');
            result.current.wizardProps.setDelegateFollowUp('2026-09-20');
        });
        await act(async () => {
            await result.current.wizardProps.handleConfirmWaiting();
        });

        expect(updateTask).toHaveBeenCalledWith('one', expect.objectContaining({
            status: 'waiting',
            reviewAt: new Date('2026-09-20T09:00:00').toISOString(),
        }));
    });

    it('lets the explicit Later date override a parsed start command', async () => {
        const updateTask = vi.fn(async () => ({ success: true }));
        const { result } = renderController(updateTask);

        await waitFor(() => {
            expect(result.current.wizardProps.processingTask?.id).toBe('one');
        });

        act(() => {
            result.current.wizardProps.setField(
                'title',
                'Task one /start:2026-09-10 /due:2026-09-11 /review:2026-09-12',
            );
            result.current.wizardProps.scheduleFields.start.onDateChange('2026-09-20');
        });
        await act(async () => {
            await result.current.wizardProps.handleLater();
        });

        expect(updateTask).toHaveBeenCalledWith('one', expect.objectContaining({
            status: 'next',
            startTime: '2026-09-20',
            dueDate: expect.stringContaining('2026-09-11'),
            reviewAt: expect.stringContaining('2026-09-12'),
        }));
    });

    it.each([
        ['start', 'startTime', '/start:2026-09-10'],
        ['due', 'dueDate', '/due:2026-09-10'],
        ['review', 'reviewAt', '/review:2026-09-10'],
    ] as const)(
        'lets a changed visible %s control override its parsed title command',
        async (control, field, command) => {
            const updateTask = vi.fn(async () => ({ success: true }));
            const { result } = renderController(updateTask, {
                gtd: {
                    inboxProcessing: { scheduleEnabled: true },
                    taskEditor: { hidden: [] },
                },
            });

            await waitFor(() => {
                expect(result.current.wizardProps.processingTask?.id).toBe('one');
            });

            act(() => {
                result.current.wizardProps.setField('title', `Call Sam ${command}`);
                result.current.wizardProps.scheduleFields[control].onDateChange('2026-09-20');
            });
            await act(async () => {
                await result.current.wizardProps.handleSetProject(null);
            });

            expect(updateTask).toHaveBeenCalledWith('one', expect.objectContaining({
                status: 'next',
                [field]: '2026-09-20',
            }));
        },
    );

    it('keeps the review date when a new one was picked for another choice and date fields are off', async () => {
        const updateTask = vi.fn(async (_id: string, _updates: Partial<Task>) => ({ success: true }));
        const { result } = renderController(updateTask, { gtd: { inboxProcessing: { scheduleEnabled: false } } });
        await waitFor(() => {
            expect(result.current.wizardProps.processingTask?.id).toBe('one');
        });
        act(() => {
            result.current.wizardProps.scheduleFields.review.onDateChange('2026-09-20');
        });
        await act(async () => {
            await result.current.wizardProps.handleSetProject(null);
        });
        expect(updateTask).toHaveBeenCalledTimes(1);
        expect(updateTask.mock.calls[0][1]).not.toHaveProperty('reviewAt');
    });

    it('lets an explicitly cleared visible date control override a parsed command on Complete', async () => {
        const updateTask = vi.fn(async () => ({ success: true }));
        const { result } = renderController(updateTask, {
            gtd: {
                inboxProcessing: { scheduleEnabled: true },
                taskEditor: { hidden: [] },
            },
        });

        await waitFor(() => {
            expect(result.current.wizardProps.processingTask?.id).toBe('one');
        });

        act(() => {
            result.current.wizardProps.setField('title', 'Call Sam /review:2026-09-10');
            result.current.wizardProps.scheduleFields.review.onClear();
        });
        await act(async () => {
            await result.current.wizardProps.handleTwoMinDone();
        });

        expect(updateTask).toHaveBeenCalledWith('one', expect.objectContaining({
            status: 'done',
            reviewAt: undefined,
        }));
    });

    it('keeps a parsed due command on Next when scheduling controls are off', async () => {
        const updateTask = vi.fn(async () => ({ success: true }));
        const { result } = renderController(updateTask);

        await waitFor(() => {
            expect(result.current.wizardProps.processingTask?.id).toBe('one');
        });

        act(() => {
            result.current.wizardProps.setField('title', 'Call Sam /due:2026-09-21');
        });
        await act(async () => {
            await result.current.wizardProps.handleSetProject(null);
        });

        expect(updateTask).toHaveBeenCalledWith('one', expect.objectContaining({
            status: 'next',
            dueDate: expect.stringContaining('2026-09-21'),
        }));
    });

    it('keeps a parsed review command on Complete when scheduling controls are off', async () => {
        const updateTask = vi.fn(async () => ({ success: true }));
        const { result } = renderController(updateTask);

        await waitFor(() => {
            expect(result.current.wizardProps.processingTask?.id).toBe('one');
        });

        act(() => {
            result.current.wizardProps.setField('title', 'Call Sam /review:2026-09-22');
        });
        await act(async () => {
            await result.current.wizardProps.handleTwoMinDone();
        });

        expect(updateTask).toHaveBeenCalledWith('one', expect.objectContaining({
            status: 'done',
            reviewAt: expect.stringContaining('2026-09-22'),
        }));
    });
});


describe('useInboxProcessingController overdue review date on Someday', () => {
    const returning = { ...makeTask('back', 'someday'), reviewAt: '2026-01-05' } as Task;

    const renderController = (updateTask: UpdateTask) => renderHook(() => {
        const [isProcessing, setIsProcessing] = useState(true);
        return useInboxProcessingController({
            t: (key) => key,
            tasks: [returning],
            projects: [],
            areas: [],
            settings: {},
            addProject: async () => null,
            addTask: async () => ({ success: true }),
            updateTask,
            deleteTask: async () => ({ success: true }),
            allContexts: [],
            allTags: [],
            isProcessing,
            setIsProcessing,
        });
    });

    it.each([
        ['guided', (wizard: InboxWizard) => wizard.handleConfirmSomeday()],
        ['quick', (wizard: InboxWizard) => wizard.handleNotActionable('someday')],
    ] as const)('clears it on the %s Someday path', async (mode, fileToSomeday) => {
        const updateTask = vi.fn<UpdateTask>(async () => ({ success: true }));
        const { result } = renderController(updateTask);

        await waitFor(() => {
            expect(result.current.wizardProps.processingTask?.id).toBe('back');
        });
        act(() => {
            result.current.wizardProps.onModeChange(mode);
        });
        expect(isProcessInboxReturningTask(returning)).toBe(true);
        await act(async () => {
            await fileToSomeday(result.current.wizardProps);
        });

        expect(updateTask).toHaveBeenCalledTimes(1);
        const updates = updateTask.mock.calls[0][1];
        expect(updates).toMatchObject({ status: 'someday' });
        expect(isProcessInboxReturningTask({ ...returning, ...updates })).toBe(false);
    });
});

describe('useInboxProcessingController draft writes', () => {
    const tasks = [makeTask('one')];
    const projects = [
        { id: 'p1', title: 'Project', status: 'active' } as Project,
        { id: 'p2', title: 'Work Project', status: 'active', areaId: 'area-1' } as Project,
    ];

    const renderController = (
        areas: Area[] = [],
        settings: AppData['settings'] = {},
    ) => renderHook(() => {
        const [isProcessing, setIsProcessing] = useState(true);
        return useInboxProcessingController({
            t: (key) => key,
            tasks,
            projects,
            areas,
            settings,
            addProject: async () => null,
            addTask: async () => ({ success: true }),
            updateTask: async () => ({ success: true }),
            deleteTask: async () => ({ success: true }),
            allContexts: [],
            allTags: [],
            isProcessing,
            setIsProcessing,
        });
    });

    const openFirstTask = async (result: ReturnType<typeof renderController>['result']) => {
        await waitFor(() => {
            expect(result.current.wizardProps.processingTask?.id).toBe('one');
        });
    };

    it('routes field writes through the core draft reducer', async () => {
        const { result } = renderController();
        await openFirstTask(result);

        act(() => {
            result.current.wizardProps.setField('title', 'Clarified');
        });
        const draft = result.current.wizardProps.draft;
        expect(draft.title).toBe('Clarified');


        act(() => {
            result.current.wizardProps.setField('title', 'Clarified');
        });
        expect(result.current.wizardProps.draft).toBe(draft);
    });

    it('starts a capture with no project or area in the default area (#1445)', async () => {
        const { result } = renderController(
            [{ id: 'area-1', name: 'Work' } as Area],
            { gtd: { defaultAreaMode: 'fixed', defaultAreaId: 'area-1' } } as AppData['settings'],
        );
        await openFirstTask(result);
        expect(result.current.wizardProps.draft.areaId).toBe('area-1');
    });

    it('drops a project that lives outside a newly picked area, and keeps one inside it', async () => {
        const { result } = renderController([{ id: 'area-1', name: 'Work', color: '#000', order: 0, createdAt: '', updatedAt: '' }]);
        await openFirstTask(result);

        act(() => {
            result.current.wizardProps.setField('projectId', 'p1');
        });
        act(() => {
            result.current.wizardProps.setField('areaId', 'area-1');
        });
        expect(result.current.wizardProps.draft).toMatchObject({ areaId: 'area-1', projectId: '' });

        act(() => {
            result.current.wizardProps.setField('projectId', 'p2');
        });
        act(() => {
            result.current.wizardProps.setField('areaId', 'area-1');
        });
        expect(result.current.wizardProps.draft).toMatchObject({ areaId: 'area-1', projectId: 'p2' });
    });
});

describe('useInboxProcessingController project conversion persistence', () => {
    const tasks = [makeTask('one')];
    const project = { id: 'p1', title: 'Plan Launch', status: 'active' } as Project;
    type RenderControllerOptions = {
        tasks?: Task[];
        projects?: Project[];
        addProject?: Parameters<typeof useInboxProcessingController>[0]['addProject'];
        liveTasks?: boolean;
    };

    const renderController = (
        addTask: AddTask,
        updateTask: UpdateTask,
        options: RenderControllerOptions = {},
    ) => renderHook(() => {
        const [isProcessing, setIsProcessing] = useState(true);
        const storeTasks = useTaskStore((state) => state.tasks);
        return useInboxProcessingController({
            t: (key) => key,
            tasks: options.liveTasks ? storeTasks : options.tasks ?? tasks,
            projects: options.projects ?? [project],
            areas: [],
            settings: {},
            addProject: options.addProject ?? (async () => project),
            addTask,
            updateTask,
            deleteTask: async () => ({ success: true }),
            allContexts: [],
            allTags: [],
            isProcessing,
            setIsProcessing,
        });
    });

    const prepareConversion = async (
        result: ReturnType<typeof renderController>['result'],
        extras: string[],
    ) => {
        await waitFor(() => {
            expect(result.current.wizardProps.processingTask?.id).toBe('one');
        });
        act(() => {
            result.current.wizardProps.setConvertToProject(true);
            result.current.wizardProps.setProjectName('Plan Launch');
            result.current.wizardProps.setNextActionDraft('Draft launch brief');
            result.current.wizardProps.setExtraActionDrafts(extras);
        });
    };

    it('keeps project edits separate when going back or leaving conversion', async () => {
        const { result } = renderController(vi.fn(), vi.fn());
        await waitFor(() => expect(result.current.wizardProps.processingTask?.id).toBe('one'));
        const captured = result.current.wizardProps.draft.title;
        act(() => result.current.wizardProps.handleProjectCheckYes());
        expect(result.current.wizardProps.projectName).toBe(captured);
        expect(result.current.wizardProps.nextActionDraft).toBe('');
        act(() => result.current.wizardProps.setProjectName('Launch outcome'));
        expect(result.current.wizardProps.nextActionDraft).toBe('');
        act(() => result.current.wizardProps.setNextActionDraft('Call Alex'));
        act(() => result.current.wizardProps.handleProjectCheckYes());
        expect(result.current.wizardProps.projectName).toBe('Launch outcome');
        expect(result.current.wizardProps.nextActionDraft).toBe('Call Alex');
        act(() => result.current.wizardProps.setConvertToProject(false));
        expect(result.current.wizardProps.draft.title).toBe(captured);
    });

    it('creates all extra actions before moving the original Inbox task', async () => {
        const addTask = vi.fn(async () => ({ success: true }));
        const updateTask = vi.fn(async () => ({ success: true }));
        const { result } = renderController(addTask, updateTask);
        await prepareConversion(result, ['Book venue']);

        await act(async () => {
            await result.current.wizardProps.handleConvertToProject();
        });

        expect(addTask).toHaveBeenCalledWith('Book venue', { status: 'inbox', projectId: 'p1' });
        expect(updateTask).toHaveBeenCalledWith('one', expect.objectContaining({
            title: 'Draft launch brief',
            status: 'next',
            projectId: 'p1',
        }));
        expect(addTask.mock.invocationCallOrder[0]).toBeLessThan(updateTask.mock.invocationCallOrder[0]);
    });

    it.each([
        [
            'an archived match before an active match',
            [
                { id: 'archived', title: 'Plan Launch', status: 'archived' } as Project,
                { id: 'active', title: 'PLAN LAUNCH', status: 'active' } as Project,
            ],
            'active',
            false,
        ],
        [
            'an active match',
            [{ id: 'active', title: 'Plan Launch', status: 'active' } as Project],
            'active',
            false,
        ],
        [
            'a someday match',
            [{ id: 'someday', title: 'Plan Launch', status: 'someday' } as Project],
            'someday',
            false,
        ],
    ] as Array<[string, Project[], string, boolean]>)('uses an assignable project for %s', async (
        _case,
        matchingProjects,
        expectedProjectId,
    ) => {
        const addProject = vi.fn();
        const addTask = vi.fn(async () => ({ success: true }));
        const updateTask = vi.fn(async () => ({ success: true }));
        const { result } = renderController(addTask, updateTask, {
            tasks: [makeTask('one'), makeTask('two')],
            projects: matchingProjects,
            addProject,
        });
        await prepareConversion(result, ['Book venue']);

        await act(async () => {
            await result.current.wizardProps.handleConvertToProject();
        });

        expect(addProject).not.toHaveBeenCalled();
        expect(addTask).toHaveBeenCalledWith('Book venue', {
            status: 'inbox',
            projectId: expectedProjectId,
        });
        expect(updateTask).toHaveBeenCalledWith('one', expect.objectContaining({
            status: 'next',
            projectId: expectedProjectId,
        }));
        await waitFor(() => {
            expect(result.current.wizardProps.processingTask?.id).toBe('two');
        });
    });

    it.each([
        ['an archived-only match', [{ id: 'archived', title: 'Plan Launch', status: 'archived' } as Project]],
        ['completed and deleted matches', [
            { id: 'completed', title: 'Plan Launch', status: 'completed' } as unknown as Project,
            { id: 'deleted', title: 'Plan Launch', status: 'active', deletedAt: '2026-01-01T00:00:00.000Z' } as Project,
        ]],
    ] as Array<[string, Project[]]>)('creates a new project of the same name for %s and files the item there', async (_case, matchingProjects) => {
        const created = { id: 'created', title: 'Plan Launch', status: 'active' } as Project;
        const addProject = vi.fn(async () => created);
        const addTask = vi.fn(async () => ({ success: true }));
        const updateTask = vi.fn(async () => ({ success: true }));
        const items = [makeTask('one'), makeTask('two')];
        act(() => useTaskStore.setState({ _allTasks: items, _allProjects: matchingProjects, _allSections: [], _allAreas: [] }));
        const { result } = renderController(addTask, updateTask, { tasks: items, projects: matchingProjects, addProject });
        await prepareConversion(result, ['Book venue']);

        await act(async () => {
            await result.current.wizardProps.handleConvertToProject();
        });

        expect(addProject).toHaveBeenCalledTimes(1);
        expect(addTask).toHaveBeenCalledWith('Book venue', { status: 'inbox', projectId: 'created' });
        expect(updateTask).toHaveBeenCalledWith('one', expect.objectContaining({
            title: 'Draft launch brief', status: 'next', projectId: 'created',
        }));
        await waitFor(() => {
            expect(result.current.wizardProps.processingTask?.id).toBe('two');
        });
    });

    it('makes the item a project in the store when no project has its name (#1675)', async () => {
        const addProject = vi.fn();
        const addTask = vi.fn(async () => ({ success: true }));
        const updateTask = vi.fn(async () => ({ success: true }));
        const items: Task[] = [{ ...makeTask('one'), startTime: '2026-08-01', dueDate: '2026-08-05', reviewAt: '2026-08-03' }, makeTask('two')];
        act(() => useTaskStore.setState({ _allTasks: items, _allProjects: [], _allSections: [], _allAreas: [] }));
        const { result } = renderController(addTask, updateTask, { tasks: items, projects: [], addProject });
        await prepareConversion(result, ['Book venue']);

        await act(async () => {
            await result.current.wizardProps.handleConvertToProject();
        });

        const created = useTaskStore.getState()._allProjects.find((row) => row.title === 'Plan Launch')!;
        expect(created).toBeTruthy();
        expect(created.startDate).toBeUndefined();
        const actions = useTaskStore.getState()._allTasks.filter((task) => task.projectId === created.id);
        expect(actions.map((task) => task.title)).toEqual(['Draft launch brief', 'Book venue']);
        expect(actions[0]).toMatchObject({ startTime: '2026-08-01', dueDate: '2026-08-05', reviewAt: '2026-08-03' });
        expect(useTaskStore.getState()._tasksById.get('one')?.deletedAt).toBeTruthy();
        expect(addProject).not.toHaveBeenCalled();
        expect(addTask).not.toHaveBeenCalled();
        expect(updateTask).not.toHaveBeenCalled();
        await waitFor(() => {
            expect(result.current.wizardProps.processingTask?.id).toBe('two');
        });
    });

    it('gives the project the item dates when only its checklist becomes next actions (#1675)', async () => {
        const items: Task[] = [{ ...makeTask('one'), dueDate: '2026-08-05', reviewAt: '2026-08-03',
            checklist: [{ id: 'c', title: 'Compare', isCompleted: false }] }];
        act(() => useTaskStore.setState({ _allTasks: items, _allProjects: [], _allSections: [], _allAreas: [] }));
        const { result } = renderController(vi.fn(), vi.fn(), { tasks: items, projects: [] });
        await waitFor(() => expect(result.current.wizardProps.processingTask?.id).toBe('one'));
        act(() => result.current.wizardProps.setConvertToProject(true));

        await act(async () => {
            await result.current.wizardProps.handleConvertToProject();
        });

        const created = useTaskStore.getState()._allProjects[0];
        expect(created).toMatchObject({ title: 'Task one', dueDate: '2026-08-05', reviewAt: '2026-08-03' });
        expect(useTaskStore.getState()._allTasks.filter((task) => task.projectId === created.id).map((task) => task.title))
            .toEqual(['Compare']);
    });

    it('gives a new fallback project the due date typed for the project (#1675)', async () => {
        const created = { id: 'created', title: 'Plan Launch', status: 'active' } as Project;
        const addProject = vi.fn(async () => created);
        const items: Task[] = [{ ...makeTask('one'), dueDate: '2026-08-05T09:00:00.000Z', dueReminderLeadMinutes: 30 }];
        act(() => useTaskStore.setState({ _allTasks: items, _allProjects: [], _allSections: [], _allAreas: [] }));
        const { result } = renderController(vi.fn(async () => ({ success: true })), vi.fn(async () => ({ success: true })),
            { tasks: items, projects: [], addProject });
        await prepareConversion(result, ['Book venue']);
        act(() => {
            result.current.wizardProps.setNextActionDraft('');
            result.current.wizardProps.setProjectDueDate('2026-09-01');
        });

        await act(async () => {
            await result.current.wizardProps.handleConvertToProject();
        });

        expect(addProject).toHaveBeenCalledWith('Plan Launch', expect.any(String), { dueDate: '2026-09-01' });
    });

    it('offers Retry when the project save fails, and Retry finishes the same conversion (#1675)', async () => {
        const items: Task[] = [makeTask('one'), makeTask('two'), makeTask('three')];
        act(() => {
            useTaskStore.setState({ _allTasks: items, _allProjects: [], _allSections: [], _allAreas: [] });
            useUiStore.setState({ toasts: [] });
        });
        const convert = useTaskStore.getState().convertChecklistToProject;
        const undo = useTaskStore.getState().undoChecklistToProject;
        const convertSpy = vi.fn(convert).mockImplementationOnce(async (command) => {
            await convert(command);
            return { success: false, error: 'task.expandChecklistSaveFailed' };
        });
        const undoSpy = vi.fn(undo).mockResolvedValueOnce({ success: false, error: 'task.expandChecklistSaveFailed' });
        act(() => useTaskStore.setState({ convertChecklistToProject: convertSpy, undoChecklistToProject: undoSpy }));
        const { result } = renderController(vi.fn(), vi.fn(), { liveTasks: true, projects: [] });
        await prepareConversion(result, ['Book venue']);
        const lastToast = () => useUiStore.getState().toasts.slice(-1)[0];

        await act(async () => {
            await result.current.wizardProps.handleConvertToProject();
        });
        expect(lastToast()).toMatchObject({ message: 'task.expandChecklistSaveFailed', tone: 'error', action: { label: 'common.retry' } });
        await act(async () => { lastToast().action!.onClick(); });
        await waitFor(() => expect(lastToast()).toMatchObject({ message: 'task.promoteToProjectCreated', action: { label: 'common.undo' } }));
        expect(convertSpy.mock.calls[1][0]).toBe(convertSpy.mock.calls[0][0]);
        expect(useTaskStore.getState()._tasksById.get('one')?.deletedAt).toBeTruthy();
        await waitFor(() => expect(result.current.wizardProps.processingTask?.id).toBe('two'));
        expect(result.current.wizardProps.extraActionDrafts).toEqual([]);
        expect(useTaskStore.getState()._allProjects).toHaveLength(1);
        expect(useTaskStore.getState()._allTasks.filter((task) => task.projectId === useTaskStore.getState()._allProjects[0].id)
            .map((task) => task.title)).toEqual(['Draft launch brief', 'Book venue']);

        await act(async () => { lastToast().action!.onClick(); });
        await waitFor(() => expect(lastToast()).toMatchObject({ message: 'task.expandChecklistSaveFailed', action: { label: 'common.retry' } }));
        await act(async () => { lastToast().action!.onClick(); });
        await waitFor(() => expect(useTaskStore.getState()._tasksById.get('one')?.deletedAt).toBeUndefined());
        expect(undoSpy).toHaveBeenCalledTimes(2);
        act(() => useTaskStore.setState({ convertChecklistToProject: convert, undoChecklistToProject: undo }));
    });

    it('retries only uncommitted extra actions and does not advance after a partial failure', async () => {
        const addTask = vi.fn()
            .mockResolvedValueOnce({ success: true })
            .mockResolvedValueOnce({ success: false, error: 'Offline' })
            .mockResolvedValueOnce({ success: true });
        const updateTask = vi.fn(async () => ({ success: true }));
        const { result } = renderController(addTask, updateTask);
        await prepareConversion(result, ['Book venue', 'Send invitations']);

        await act(async () => {
            await result.current.wizardProps.handleConvertToProject();
        });

        expect(addTask.mock.calls.map(([title]) => title)).toEqual(['Book venue', 'Send invitations']);
        expect(updateTask).not.toHaveBeenCalled();
        expect(result.current.wizardProps.processingTask?.id).toBe('one');
        expect(result.current.wizardProps.extraActionDrafts).toEqual(['Send invitations']);

        await act(async () => {
            await result.current.wizardProps.handleConvertToProject();
        });

        expect(addTask.mock.calls.map(([title]) => title)).toEqual([
            'Book venue',
            'Send invitations',
            'Send invitations',
        ]);
        expect(updateTask).toHaveBeenCalledTimes(1);
    });
});


describe('useInboxProcessingController title grammar', () => {
    const tasks = [makeTask('one')];
    const projects = [{ id: 'p1', title: 'Vacation', status: 'active' } as Project];
    const areas = [{ id: 'a1', name: 'Work', order: 0 } as Area];

    const renderController = (updateTask: UpdateTask) => renderHook(() => {
        const [isProcessing, setIsProcessing] = useState(true);
        return useInboxProcessingController({
            t: (key) => key,
            tasks,
            projects,
            areas,
            settings: {},
            addProject: async () => null,
            addTask: async () => ({ success: true }),
            updateTask,
            deleteTask: async () => ({ success: true }),
            allContexts: [],
            allTags: [],
            isProcessing,
            setIsProcessing,
        });
    });

    it.each([
        { token: '/estimate:45m', selected: undefined, estimate: 'custom:45' },
        { token: '/duration:1h30m', selected: '2hr', estimate: '2hr' },
        { token: '/estimate:tomorrow', selected: undefined, estimate: undefined },
    ] as const)('applies quick-add tokens while respecting the estimate selection: $token', async ({ token, selected, estimate }) => {
        const updateTask = vi.fn<UpdateTask>(async () => ({ success: true }));
        const { result } = renderController(updateTask);

        await waitFor(() => {
            expect(result.current.wizardProps.processingTask?.id).toBe('one');
        });

        act(() => {
            result.current.wizardProps.toggleContext('@office');
            if (selected) result.current.wizardProps.setField('timeEstimate', selected);
            result.current.wizardProps.setField(
                'title',
                `Call Alice @phone #urgent !Work /due:2026-09-01 ${token}`,
            );
        });
        await act(async () => {
            await result.current.wizardProps.handleSetProject(null);
        });

        expect(updateTask).toHaveBeenCalledWith('one', expect.objectContaining({
            status: 'next',
            title: estimate ? 'Call Alice' : `Call Alice ${token}`,

            contexts: ['@office', '@phone'],
            tags: ['#urgent'],
            areaId: 'a1',
        }));
        expect(updateTask.mock.calls[0][1].timeEstimate).toBe(estimate);
        expect(updateTask).toHaveBeenCalledWith('one', expect.objectContaining({
            dueDate: expect.stringContaining('2026-09-01'),
        }));
    });


    it('saves typed priority, energy, and person while their controls are hidden', async () => {
        const updateTask = vi.fn<UpdateTask>(async () => ({ success: true }));
        const { result } = renderController(updateTask);

        await waitFor(() => {
            expect(result.current.wizardProps.processingTask?.id).toBe('one');
        });

        act(() => {
            result.current.wizardProps.setField('title', 'Call bank /priority:high /energy:low %Alice');
        });
        await act(async () => {
            await result.current.wizardProps.handleSetProject(null);
        });

        expect(updateTask).toHaveBeenCalledWith('one', expect.objectContaining({
            status: 'next',
            title: 'Call bank',
            priority: 'high',
            energyLevel: 'low',
            assignedTo: 'Alice',
        }));
    });
});


describe('useInboxProcessingController inline person create', () => {
    it('reports a refused person create', async () => {
        useUiStore.setState({ toasts: [] });
        useTaskStore.setState({ addPerson: vi.fn(async () => null) } as never);

        const { result } = renderHook(() => useInboxProcessingController({
            t: (key: string) => key,
            tasks: [makeTask('one')],
            projects: [],
            areas: [],
            settings: {},
            addProject: async () => null,
            addTask: async () => ({ success: true }),
            updateTask: async () => ({ success: true }),
            deleteTask: async () => ({ success: true }),
            allContexts: [],
            allTags: [],
            isProcessing: true,
            setIsProcessing: () => undefined,
        } as unknown as InboxControllerOptions));

        await act(async () => {
            await result.current.wizardProps.onCreatePerson?.('Dana');
        });

        expect(useUiStore.getState().toasts.map((toast) => toast.message)).toContain('Failed to add task');
    });
});


describe('useInboxProcessingController project section', () => {
    afterEach(() => {
        useTaskStore.setState({ sections: [], _allSections: [] } as never);
    });

    it('writes the picked section and clears it when the project changes', async () => {
        const sections = [
            { id: 's-design', projectId: 'p-work', title: 'Design', order: 0, createdAt: '', updatedAt: '' },
        ];
        useTaskStore.setState({ sections, _allSections: sections } as never);
        const projects = [
            { id: 'p-work', title: 'Work', status: 'active', color: '#000', order: 0, tagIds: [], createdAt: '', updatedAt: '' },
            { id: 'p-home', title: 'Home', status: 'active', color: '#000', order: 1, tagIds: [], createdAt: '', updatedAt: '' },
        ] as Project[];
        const updateTask = vi.fn(async () => ({ success: true }));
        const { result } = renderHook(() => {
            const [isProcessing, setIsProcessing] = useState(true);
            return useInboxProcessingController({
                t: (key) => key,
                tasks: [makeTask('one')],
                projects,
                areas: [],
                settings: {},
                addProject: async () => null,
                addTask: async () => ({ success: true }),
                updateTask,
                deleteTask: async () => ({ success: true }),
                allContexts: [],
                allTags: [],
                isProcessing,
                setIsProcessing,
            });
        });
        await waitFor(() => {
            expect(result.current.wizardProps.processingTask?.id).toBe('one');
        });
        expect(result.current.wizardProps.options.sections).toEqual(sections);

        act(() => {
            result.current.wizardProps.setField('projectId', 'p-work');
            result.current.wizardProps.setField('sectionId', 's-design');
        });
        act(() => {
            result.current.wizardProps.setField('projectId', 'p-home');
        });
        expect(result.current.wizardProps.draft.sectionId).toBe('');

        act(() => {
            result.current.wizardProps.setField('projectId', 'p-work');
            result.current.wizardProps.setField('sectionId', 's-design');
        });
        await act(async () => {
            await result.current.wizardProps.handleSetProject('p-work');
        });
        expect(updateTask).toHaveBeenCalledWith('one', expect.objectContaining({
            status: 'next',
            projectId: 'p-work',
            sectionId: 's-design',
        }));
    });

    it.each([
        ['next', { projectId: 'p-home' }], ['skip', { projectId: 'p-home' }],
        ['next', { projectId: undefined, areaId: 'a-home' }], ['skip', { projectId: undefined, areaId: 'a-home' }],
    ] as const)('saves the picked section with its project and without the other area on %s after another device moved the item to %o', async (choice, destination) => {
        const at = '2026-07-15T00:00:00.000Z';
        const row = { createdAt: at, updatedAt: at };
        const areas = [{ id: 'a-home', name: 'Home', color: '#000', order: 0, ...row }];
        const projects = ['p-work', 'p-home'].map((id, order) => ({ id, title: id, status: 'active', color: '#000', order, tagIds: [],
            ...(id === 'p-home' ? { areaId: 'a-home' } : {}), ...row })) as Project[];
        const sections = [{ id: 's-design', projectId: 'p-work', title: 'Design', order: 0, ...row }];
        const opened = { ...makeTask('one'), projectId: 'p-work', tags: [], contexts: [] } as Task;
        useTaskStore.setState({ _allTasks: [opened], tasks: [opened], projects, _allProjects: projects, areas, _allAreas: areas, sections, _allSections: sections } as never);
        useUiStore.setState({ toasts: [] });
        const { result } = renderHook(() => {
            const [isProcessing, setIsProcessing] = useState(true);
            const store = useTaskStore();
            return useInboxProcessingController({
                t: (key) => key,
                tasks: store.tasks,
                projects: store.projects,
                areas: [],
                settings: {},
                addProject: store.addProject,
                addTask: store.addTask,
                updateTask: store.updateTask,
                deleteTask: store.deleteTask,
                allContexts: [],
                allTags: [],
                isProcessing,
                setIsProcessing,
            });
        });
        await waitFor(() => { expect(result.current.wizardProps.processingTask?.id).toBe('one'); });
        act(() => {
            result.current.wizardProps.setField('title', 'Typed title');
            result.current.wizardProps.setField('sectionId', 's-design');
        });
        const moved = { ...opened, ...destination, description: 'Other device', updatedAt: '2026-07-16T00:00:00.000Z' };
        act(() => { useTaskStore.setState({ _allTasks: [moved], tasks: [moved] } as never); });
        await act(async () => {
            if (choice === 'next') await result.current.wizardProps.handleSetProject('p-work');
            else result.current.wizardProps.handleSkip();
        });

        expect(useUiStore.getState().toasts).toEqual([]);
        expect(useTaskStore.getState()._tasksById.get('one')).toMatchObject({
            title: 'Typed title', description: 'Other device', projectId: 'p-work', sectionId: 's-design', status: choice === 'next' ? 'next' : 'inbox',
        });
        expect(useTaskStore.getState()._tasksById.get('one')?.areaId).toBeUndefined();
        await flushPendingSave();
        useTaskStore.setState({ tasks: [], projects: [], _allProjects: [], areas: [], _allAreas: [] } as never);
    });
});

describe('useInboxProcessingController when the chosen project closes', () => {
    const at = '2026-07-15T00:00:00.000Z';
    const project = (id: string, updates: Partial<Project> = {}) => (
        { id, title: id, status: 'active', color: '#000', order: 0, tagIds: [], createdAt: at, updatedAt: at, ...updates } as Project
    );
    const setProjects = (projects: Project[]) => useTaskStore.setState({ _allProjects: projects, projects: projects.filter((item) => !item.deletedAt) });
    const open = async () => {
        const task = makeTask('one');
        useTaskStore.setState({ _allTasks: [task], tasks: [task] });
        setProjects([project('p-work'), project('p-home')]);
        useUiStore.setState({ toasts: [] });
        const updateTask = vi.fn<UpdateTask>(async () => ({ success: true }));
        const deleteTask = vi.fn(async () => ({ success: true }));
        const { result } = renderHook(() => {
            const [isProcessing, setIsProcessing] = useState(true);
            const projects = useTaskStore((state) => state.projects);
            return useInboxProcessingController({
                t: (key) => key,
                tasks: [task],
                projects,
                areas: [],
                settings: {},
                addProject: async () => null,
                addTask: async () => ({ success: true }),
                updateTask,
                deleteTask,
                allContexts: [],
                allTags: [],
                isProcessing,
                setIsProcessing,
            });
        });
        await waitFor(() => { expect(result.current.wizardProps.processingTask?.id).toBe('one'); });
        act(() => {
            result.current.wizardProps.setField('title', 'Typed title');
            result.current.wizardProps.setField('projectId', 'p-work');
        });
        return { result, updateTask, deleteTask };
    };
    const messages = () => useUiStore.getState().toasts.map((toast) => toast.message);

    afterEach(() => {
        useTaskStore.setState({ tasks: [], _allTasks: [], projects: [], _allProjects: [], sections: [], _allSections: [] });
        useUiStore.setState({ toasts: [] });
    });

    it.each([
        ['archived', { status: 'archived' }],
        ['completed', { status: 'completed' as Project['status'] }],
        ['deleted', { deletedAt: at }],
    ] as const)('shows the line for a project that is now %s and refuses to file once', async (_name, change) => {
        const { result, updateTask } = await open();
        act(() => setProjects([project('p-work', change), project('p-home')]));

        expect(result.current.wizardProps.projectUnavailable).toBe('process.projectUnavailable');
        expect(result.current.wizardProps.draft).toMatchObject({ title: 'Typed title', projectId: '' });
        await act(async () => { await result.current.wizardProps.handleConfirmReference(); });
        expect(updateTask).not.toHaveBeenCalled();
        expect(messages()).toEqual(['process.projectUnavailable']);

        await act(async () => { await result.current.wizardProps.handleConfirmReference(); });
        expect(updateTask).toHaveBeenCalledTimes(1);
        expect(updateTask.mock.calls[0][1]).toMatchObject({ title: 'Typed title', status: 'reference' });
        expect(updateTask.mock.calls[0][1].projectId).toBeUndefined();
    });

    it('does not write when the project closes in the same moment as the click', async () => {
        const { result, updateTask } = await open();
        await act(async () => {
            const { handleTwoMinDone } = result.current.wizardProps;
            setProjects([project('p-work', { status: 'archived' }), project('p-home')]);
            await handleTwoMinDone();
        });

        expect(updateTask).not.toHaveBeenCalled();
        expect(messages()).toEqual(['process.projectUnavailable']);
    });

    it.each(['p-home', null])('files at the first click when the user picks %s', async (choice) => {
        const { result, updateTask } = await open();
        act(() => setProjects([project('p-work', { status: 'archived' }), project('p-home')]));
        await act(async () => { await result.current.wizardProps.handleSetProject(choice); });

        expect(updateTask.mock.calls[0][1]).toMatchObject({ status: 'next' });
        expect(updateTask.mock.calls[0][1].projectId).toBe(choice ?? undefined);
        expect(messages()).toEqual([]);
    });

    it.each([
        ['archived', { status: 'archived' }],
        ['deleted', { deletedAt: at }],
    ] as const)('does not write into a listed project that is %s in the same moment as the click on it', async (_name, change) => {
        const { result, updateTask } = await open();
        await act(async () => {
            const { handleSetProject } = result.current.wizardProps;
            setProjects([project('p-work'), project('p-home', change)]);
            await handleSetProject('p-home');
        });

        expect(updateTask).not.toHaveBeenCalled();
        expect(messages()).toEqual(['process.projectUnavailable']);
    });

    const sections = [{ id: 's-design', projectId: 'p-work', title: 'Design', order: 0, createdAt: at, updatedAt: at }];
    const closeChosen = (result: Awaited<ReturnType<typeof open>>['result']) => {
        act(() => useTaskStore.setState({ sections, _allSections: sections }));
        act(() => result.current.wizardProps.setField('sectionId', 's-design'));
        act(() => setProjects([project('p-work', { deletedAt: at }), project('p-home')]));
        expect(result.current.wizardProps.projectUnavailable).toBe('process.projectUnavailable');
        expect(result.current.wizardProps.draft).toMatchObject({ projectId: '', sectionId: '' });
    };
    const reopenChosen = () => setProjects([project('p-work'), project('p-home')]);

    it.each(['untold', 'told'])('chooses the project and its section again when the project comes back (%s)', async (line) => {
        const { result, updateTask } = await open();
        closeChosen(result);
        if (line === 'told') await act(async () => { await result.current.wizardProps.handleConfirmReference(); });
        expect(result.current.wizardProps.projectUnavailable).toBe('process.projectUnavailable');
        act(reopenChosen);

        expect(result.current.wizardProps.projectUnavailable).toBeNull();
        expect(result.current.wizardProps.draft).toMatchObject({ title: 'Typed title', projectId: 'p-work', sectionId: 's-design' });
        await act(async () => { await result.current.wizardProps.handleConfirmReference(); });
        expect(updateTask).toHaveBeenCalledTimes(1);
        expect(updateTask.mock.calls[0][1]).toMatchObject({ projectId: 'p-work', sectionId: 's-design', status: 'reference' });
    });

    it.each(['untold', 'told'])('files into a project that comes back in the same moment as the click (%s)', async (line) => {
        const { result, updateTask } = await open();
        closeChosen(result);
        if (line === 'told') await act(async () => { await result.current.wizardProps.handleConfirmReference(); });
        await act(async () => {
            const { handleConfirmReference } = result.current.wizardProps;
            reopenChosen();
            await handleConfirmReference();
        });

        expect(updateTask).toHaveBeenCalledTimes(1);
        expect(updateTask.mock.calls[0][1]).toMatchObject({ projectId: 'p-work', sectionId: 's-design', status: 'reference' });
    });

    it('chooses the project again without a section that was deleted in the meantime', async () => {
        const { result } = await open();
        closeChosen(result);
        act(() => useTaskStore.setState({ sections: [], _allSections: [] }));
        act(reopenChosen);

        expect(result.current.wizardProps.draft).toMatchObject({ projectId: 'p-work', sectionId: '' });
    });

    it.each([
        ['another project', 'projectId', 'p-home', { projectId: 'p-home' }],
        ['no project', 'projectId', '', { projectId: '' }],
        ['an area', 'areaId', 'a-home', { projectId: '', areaId: 'a-home' }],
    ] as const)('keeps the choice of %s when the closed project comes back', async (_name, field, value, kept) => {
        const area: Area = { id: 'a-home', name: 'Home', color: '#000', order: 0, createdAt: at, updatedAt: at };
        useTaskStore.setState({ areas: [area], _allAreas: [area] });
        const { result } = await open();
        closeChosen(result);
        act(() => result.current.wizardProps.setField(field, value));
        act(reopenChosen);

        expect(result.current.wizardProps.projectUnavailable).toBeNull();
        expect(result.current.wizardProps.draft).toMatchObject(kept);
        useTaskStore.setState({ areas: [], _allAreas: [] });
    });

    it('keeps the line while another project comes back', async () => {
        const { result } = await open();
        act(() => setProjects([project('p-work', { deletedAt: at }), project('p-home', { deletedAt: at })]));
        act(() => setProjects([project('p-work', { deletedAt: at }), project('p-home')]));

        expect(result.current.wizardProps.projectUnavailable).toBe('process.projectUnavailable');
        expect(result.current.wizardProps.draft.projectId).toBe('');
    });

    it('removes the line when the user selects another project', async () => {
        const { result } = await open();
        act(() => setProjects([project('p-work', { status: 'archived' }), project('p-home')]));
        act(() => result.current.wizardProps.setField('projectId', 'p-home'));

        expect(result.current.wizardProps.projectUnavailable).toBeNull();
    });

    it('files without an area that was deleted', async () => {
        const area: Area = { id: 'a-home', name: 'Home', color: '#000', order: 0, createdAt: at, updatedAt: at };
        useTaskStore.setState({ areas: [area], _allAreas: [area] });
        const { result, updateTask } = await open();
        act(() => result.current.wizardProps.setField('projectId', ''));
        act(() => result.current.wizardProps.setField('areaId', 'a-home'));
        expect(result.current.wizardProps.draft.areaId).toBe('a-home');
        act(() => useTaskStore.setState({ areas: [], _allAreas: [{ ...area, deletedAt: at }] }));

        expect(result.current.wizardProps.draft).toMatchObject({ title: 'Typed title', areaId: '' });
        await act(async () => { await result.current.wizardProps.handleConfirmReference(); });
        expect(updateTask.mock.calls[0][1]).toMatchObject({ title: 'Typed title', status: 'reference' });
        expect(updateTask.mock.calls[0][1].areaId).toBeUndefined();
        expect(messages()).toEqual([]);
        useTaskStore.setState({ areas: [], _allAreas: [] });
    });

    it('keeps the project when only the chosen area was deleted', async () => {
        const area: Area = { id: 'a-home', name: 'Home', color: '#000', order: 0, createdAt: at, updatedAt: at };
        useTaskStore.setState({ areas: [area], _allAreas: [area] });
        const { result } = await open();
        act(() => result.current.wizardProps.setField('areaId', 'a-home'));
        act(() => result.current.wizardProps.setField('projectId', 'p-home'));
        expect(result.current.wizardProps.draft).toMatchObject({ areaId: 'a-home', projectId: 'p-home' });
        act(() => useTaskStore.setState({ areas: [], _allAreas: [{ ...area, deletedAt: at }] }));

        expect(result.current.wizardProps.draft).toMatchObject({ areaId: '', projectId: 'p-home' });
        useTaskStore.setState({ areas: [], _allAreas: [] });
    });

    it('files into the project without a section that was deleted', async () => {
        const { result, updateTask } = await open();
        const sections = [{ id: 's-design', projectId: 'p-work', title: 'Design', order: 0, createdAt: at, updatedAt: at }];
        act(() => useTaskStore.setState({ sections, _allSections: sections }));
        act(() => result.current.wizardProps.setField('sectionId', 's-design'));
        expect(result.current.wizardProps.draft.sectionId).toBe('s-design');
        act(() => useTaskStore.setState({ sections: [], _allSections: [] }));

        expect(result.current.wizardProps.draft).toMatchObject({ projectId: 'p-work', sectionId: '' });
        await act(async () => { await result.current.wizardProps.handleConfirmReference(); });
        expect(updateTask.mock.calls[0][1]).toMatchObject({ projectId: 'p-work', status: 'reference' });
        expect(updateTask.mock.calls[0][1].sectionId).toBeUndefined();
        expect(messages()).toEqual([]);
    });

    it('moves the item to Trash without a question', async () => {
        const { result, deleteTask } = await open();
        act(() => setProjects([project('p-work', { status: 'archived' }), project('p-home')]));
        await act(async () => { await result.current.wizardProps.handleNotActionable('trash'); });

        expect(deleteTask).toHaveBeenCalledWith('one');
        expect(messages()).toEqual([]);
    });
});

describe('useInboxProcessingController when another device moved the open item', () => {
    const row = { createdAt: '2026-07-15T00:00:00.000Z', updatedAt: '2026-07-15T00:00:00.000Z' };
    const later = '2026-07-16T00:00:00.000Z';
    type Row = { id: string; deletedAt?: string };
    const projects = ['p-work', 'p-home'].map((id) => ({ id, title: id, status: 'active', color: '#000', order: 0, tagIds: [], ...row }) as Project);
    const sections = [['s-design', 'p-work'], ['s-garden', 'p-home']].map(([id, projectId]) => ({ id, projectId, title: id, order: 0, ...row }));
    const areas = ['a-work', 'a-home'].map((id) => ({ id, name: id, color: '#000', order: 0, ...row }) as Area);
    const put = (task: Task, changes: Record<string, object> = {}) => {
        const change = <T extends Row>(rows: readonly T[]) => rows.map((item) => ({ ...item, ...changes[item.id] }) as T);
        const live = <T extends Row>(rows: readonly T[]) => rows.filter((item) => !item.deletedAt);
        useTaskStore.setState({
            tasks: [task], _allTasks: [task], _tasksById: new Map([[task.id, task]]),
            projects: live(change(projects)), _allProjects: change(projects),
            sections: live(change(sections)), _allSections: change(sections),
            areas: live(change(areas)), _allAreas: change(areas),
        } as never);
    };
    const open = async (destination: Partial<Task>) => {
        const opened = { ...makeTask('one'), tags: [], contexts: [], ...destination } as Task;
        put(opened);
        useUiStore.setState({ toasts: [] });
        const { result } = renderHook(() => {
            const [isProcessing, setIsProcessing] = useState(true);
            const store = useTaskStore();
            return useInboxProcessingController({
                t: (key) => key, tasks: store.tasks, projects: store.projects, areas: store.areas, settings: {},
                addProject: store.addProject, addTask: store.addTask, updateTask: store.updateTask, deleteTask: store.deleteTask,
                allContexts: [], allTags: [], isProcessing, setIsProcessing,
            });
        });
        await waitFor(() => { expect(result.current.wizardProps.processingTask?.id).toBe('one'); });
        act(() => { result.current.wizardProps.setField('title', 'Typed title'); });
        const sync = (move: Partial<Task>, changes: Record<string, object>) => put({ ...opened, ...move, updatedAt: later }, changes);
        return { result, sync };
    };
    const saved = () => useTaskStore.getState()._tasksById.get('one');
    const messages = () => useUiStore.getState().toasts.map((toast) => toast.message);

    afterEach(async () => {
        await flushPendingSave();
        useTaskStore.setState({ tasks: [], _allTasks: [], _tasksById: new Map(), projects: [], _allProjects: [], sections: [], _allSections: [], areas: [], _allAreas: [] });
        useUiStore.setState({ toasts: [] });
    });

    it.each([
        ['project', { projectId: 'p-work', sectionId: 's-design' }, { projectId: 'p-home', sectionId: 's-garden' }, { 'p-work': { status: 'archived' } }],
        ['project', { projectId: 'p-work', sectionId: 's-design' }, { projectId: 'p-home', sectionId: 's-garden' }, { 'p-work': { deletedAt: later } }],
        ['section', { projectId: 'p-work', sectionId: 's-design' }, { projectId: 'p-home', sectionId: 's-garden' }, { 's-design': { deletedAt: later } }],
        ['project', { projectId: 'p-work' }, { projectId: undefined, areaId: 'a-home' }, { 'p-work': { status: 'archived' } }],
        ['area', { areaId: 'a-work' }, { areaId: 'a-home' }, { 'a-work': { deletedAt: later } }],
    ] as [string, Partial<Task>, Partial<Task>, Record<string, object>][])('keeps the new place when the old %s closed: %o to %o, %o', async (_name, from, to, changes) => {
        const { result, sync } = await open(from);
        act(() => sync(to, changes));

        expect(result.current.wizardProps.projectUnavailable).toBeNull();
        expect(result.current.wizardProps.draft).toMatchObject({ title: 'Typed title', projectId: to.projectId ?? '', sectionId: to.sectionId ?? '', areaId: to.areaId ?? '' });
        await act(async () => { await result.current.wizardProps.handleConfirmReference(); });

        expect(messages()).toEqual([]);
        expect(saved()).toMatchObject({ title: 'Typed title', status: 'reference', ...to });
    });

    it('keeps the new project when the change arrives in the same moment as the click', async () => {
        const { result, sync } = await open({ projectId: 'p-work' });
        await act(async () => {
            const { handleConfirmReference } = result.current.wizardProps;
            sync({ projectId: 'p-home' }, { 'p-work': { deletedAt: later } });
            await handleConfirmReference();
        });

        expect(messages()).toEqual([]);
        expect(saved()).toMatchObject({ title: 'Typed title', status: 'reference', projectId: 'p-home' });
    });

    it('drops a project that the person chose and that then closed, and says so', async () => {
        const { result, sync } = await open({});
        act(() => result.current.wizardProps.setField('projectId', 'p-work'));
        act(() => sync({ projectId: 'p-home' }, { 'p-work': { status: 'archived' } }));

        expect(result.current.wizardProps.projectUnavailable).toBe('process.projectUnavailable');
        await act(async () => { await result.current.wizardProps.handleConfirmReference(); });
        expect(messages()).toEqual(['process.projectUnavailable']);
        expect(saved()).toMatchObject({ status: 'inbox', projectId: 'p-home' });
    });
});

describe('useInboxProcessingController draft across a reload (#1302)', () => {
    const renderController = (tasks: Task[]) => renderHook(() => {
        const [isProcessing, setIsProcessing] = useState(false);
        return useInboxProcessingController({
            t: (key) => key,
            tasks,
            projects: [],
            areas: [],
            settings: {},
            addProject: async () => null,
            addTask: async () => ({ success: true }),
            updateTask: async () => ({ success: true }),
            deleteTask: async () => ({ success: true }),
            allContexts: [],
            allTags: [],
            isProcessing,
            setIsProcessing,
        });
    });

    it('reopens the item that had a half-typed answer, at the same step, and forgets it after a skip', async () => {
        const tasks = [makeTask('one'), makeTask('two')];
        const first = renderController(tasks);
        act(() => first.result.current.startProcessing());
        act(() => first.result.current.wizardProps.handleSkip());
        await waitFor(() => expect(first.result.current.wizardProps.processingTask?.id).toBe('two'));
        act(() => first.result.current.wizardProps.setField('title', 'Ask the landlord about the leak'));
        act(() => first.result.current.wizardProps.handleRefineNext());
        act(() => first.result.current.wizardProps.setNextActionDraft('Email the landlord'));
        const step = first.result.current.wizardProps.processingStep;
        const typedDraft = first.result.current.wizardProps.draft;
        expect(step).not.toBe('refine');
        first.unmount();

        const reloaded = renderController(tasks);
        act(() => reloaded.result.current.startProcessing());
        await waitFor(() => expect(reloaded.result.current.wizardProps.processingTask?.id).toBe('two'));
        expect(reloaded.result.current.wizardProps.draft).toEqual(typedDraft);
        expect(reloaded.result.current.wizardProps.draft.title).toBe('Ask the landlord about the leak');
        expect(reloaded.result.current.wizardProps.nextActionDraft).toBe('Email the landlord');
        expect(reloaded.result.current.wizardProps.processingStep).toBe(step);

        act(() => reloaded.result.current.wizardProps.handleSkip());
        await waitFor(() => expect(reloaded.result.current.wizardProps.isProcessing).toBe(false));
        reloaded.unmount();

        const afterSkip = renderController(tasks);
        act(() => afterSkip.result.current.startProcessing());
        await waitFor(() => expect(afterSkip.result.current.wizardProps.processingTask?.id).toBe('one'));
        act(() => afterSkip.result.current.wizardProps.handleSkip());
        await waitFor(() => expect(afterSkip.result.current.wizardProps.processingTask?.id).toBe('two'));
        expect(afterSkip.result.current.wizardProps.draft.title).toBe('Task two');
        expect(afterSkip.result.current.wizardProps.nextActionDraft).toBe('');
    });

    it.each([
        ['Quick mode, Skip', 'quick', 'skip'],
        ['Quick mode, Trash', 'quick', 'trash'],
        ['Guided mode, Skip', 'guided', 'skip'],
        ['Guided mode, Trash', 'guided', 'trash'],
    ] as const)('opens the next item without the person and the follow-up date of the item before: %s', async (_name, mode, leave) => {
        const { result } = renderController([makeTask('one'), makeTask('two')]);
        act(() => result.current.startProcessing());
        act(() => result.current.wizardProps.onModeChange(mode));
        act(() => {
            result.current.wizardProps.setDelegateWho('Alex');
            result.current.wizardProps.setDelegateFollowUp('2027-12-25');
        });
        expect(result.current.wizardProps.delegateWho).toBe('Alex');

        await act(async () => {
            if (leave === 'skip') result.current.wizardProps.handleSkip();
            else await result.current.wizardProps.handleNotActionable('trash');
        });
        await waitFor(() => expect(result.current.wizardProps.processingTask?.id).toBe('two'));

        expect(result.current.wizardProps.processingMode).toBe(mode);
        expect(result.current.wizardProps.delegateWho).toBe('');
        expect(result.current.wizardProps.delegateFollowUp).toBe('');
    });

    it('brings back the person and the follow-up date typed for the same item after a reload', async () => {
        const tasks = [makeTask('one'), makeTask('two')];
        const first = renderController(tasks);
        act(() => first.result.current.startProcessing());
        act(() => first.result.current.wizardProps.handleDelegate());
        act(() => {
            first.result.current.wizardProps.setDelegateWho('Alex');
            first.result.current.wizardProps.setDelegateFollowUp('2027-12-25');
        });
        first.unmount();

        const reloaded = renderController(tasks);
        act(() => reloaded.result.current.startProcessing());
        await waitFor(() => expect(reloaded.result.current.wizardProps.processingTask?.id).toBe('one'));
        expect(reloaded.result.current.wizardProps.processingStep).toBe('delegate');
        expect(reloaded.result.current.wizardProps.delegateWho).toBe('Alex');
        expect(reloaded.result.current.wizardProps.delegateFollowUp).toBe('2027-12-25');
    });

    it('starts at the first item and clears the saved answer when its item changed since (#1302)', async () => {
        const first = renderController([makeTask('one'), makeTask('two')]);
        act(() => first.result.current.startProcessing());
        act(() => first.result.current.wizardProps.handleSkip());
        await waitFor(() => expect(first.result.current.wizardProps.processingTask?.id).toBe('two'));
        act(() => first.result.current.wizardProps.setField('title', 'Typed before a sync'));
        first.unmount();

        const syncedTwo = { ...makeTask('two'), updatedAt: '2026-07-16T00:00:00.000Z' };
        const reloaded = renderController([makeTask('one'), syncedTwo]);
        act(() => reloaded.result.current.startProcessing());
        await waitFor(() => expect(reloaded.result.current.wizardProps.processingTask?.id).toBe('one'));
        expect(window.sessionStorage.getItem('mindwtr:inbox-processing-draft')).toBeNull();
    });

    it('drops a saved answer when the item changed after it was typed', async () => {
        const first = renderController([makeTask('one')]);
        act(() => first.result.current.startProcessing());
        await waitFor(() => expect(first.result.current.wizardProps.processingTask?.id).toBe('one'));
        act(() => first.result.current.wizardProps.setField('title', 'Typed before a sync'));
        first.unmount();

        const synced = { ...makeTask('one'), title: 'Renamed on another device', updatedAt: '2026-07-16T00:00:00.000Z' };
        const reloaded = renderController([synced]);
        act(() => reloaded.result.current.startProcessing());
        await waitFor(() => expect(reloaded.result.current.wizardProps.processingTask?.id).toBe('one'));
        expect(reloaded.result.current.wizardProps.draft.title).toBe('Renamed on another device');
    });
});
