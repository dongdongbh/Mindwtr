import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setStorageAdapter, useTaskStore, type AppData, type Area, type ClarifyResponse, type Project, type Task } from '@mindwtr/core';

import { LanguageProvider } from '../../contexts/language-context';
import { InboxProcessor } from './InboxProcessor';
import { useUiStore } from '../../store/ui-store';
import { openAttachmentTarget } from '../../lib/open-attachment-target';

vi.mock('../../lib/open-attachment-target', () => ({ openAttachmentTarget: vi.fn(async () => undefined) }));

const clarifyTask = vi.hoisted(() => vi.fn());

vi.mock('@mindwtr/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@mindwtr/core')>();
    return { ...actual, createAIProvider: () => ({ clarifyTask }) };
});

vi.mock('../../lib/report-error', () => ({
    reportError: vi.fn(),
}));

const nowIso = new Date().toISOString();

const seedTaskStore = (tasks: Task[], projects: Project[] = []) => {
    setStorageAdapter({
        getData: async () => ({ tasks, projects, sections: [], areas: [], settings: {} }),
        saveData: async () => undefined,
    });
    act(() => useTaskStore.setState({ _allTasks: tasks, _allProjects: projects, _allSections: [], _allAreas: [], settings: {} }));
};
const liveStoreTasks = () => useTaskStore.getState()._allTasks.filter((task) => !task.deletedAt);
const startGuidedProjectConversion = (view: ReturnType<typeof render>) => {
    fireEvent.click(view.getByRole('button', { name: /process\.btn/i }));
    fireEvent.click(view.getByText('process.refineNext'));
    fireEvent.click(view.getByText('process.yesActionable'));
    fireEvent.click(view.getByText('process.moreThanOneStepYes'));
};

const inboxTask: Task = {
    id: 'task-1',
    title: 'Plan launch',
    status: 'inbox',
    tags: [],
    contexts: [],
    createdAt: nowIso,
    updatedAt: nowIso,
};

const inboxTaskTwo: Task = {
    id: 'task-2',
    title: 'Follow up with Casey',
    status: 'inbox',
    tags: [],
    contexts: [],
    createdAt: nowIso,
    updatedAt: nowIso,
};

const createdProject: Project = {
    id: 'project-1',
    title: 'Plan launch',
    color: '#94a3b8',
    status: 'active',
    order: 0,
    tagIds: [],
    createdAt: nowIso,
    updatedAt: nowIso,
};

const workArea: Area = {
    id: 'area-work',
    name: 'Work',
    color: '#2563eb',
    order: 0,
    createdAt: nowIso,
    updatedAt: nowIso,
};

const homeArea: Area = {
    id: 'area-home',
    name: 'Home',
    color: '#16a34a',
    order: 1,
    createdAt: nowIso,
    updatedAt: nowIso,
};

const workProject: Project = {
    id: 'project-work',
    title: 'Work Project',
    color: '#2563eb',
    status: 'active',
    order: 0,
    tagIds: [],
    areaId: workArea.id,
    createdAt: nowIso,
    updatedAt: nowIso,
};

const homeProject: Project = {
    id: 'project-home',
    title: 'Home Project',
    color: '#16a34a',
    status: 'active',
    order: 1,
    tagIds: [],
    areaId: homeArea.id,
    createdAt: nowIso,
    updatedAt: nowIso,
};

type RenderResult = {
    addTask: ReturnType<typeof vi.fn>;
    addProject: ReturnType<typeof vi.fn>;
    updateTask: ReturnType<typeof vi.fn>;
    deleteTask: ReturnType<typeof vi.fn>;
} & ReturnType<typeof render>;

type RenderInboxProcessorOptions = {
    settings?: AppData['settings'];
    tasks?: Task[];
    projects?: Project[];
    areas?: Area[];
    allContexts?: string[];
    allTags?: string[];
};

const isRenderInboxProcessorOptions = (
    options: AppData['settings'] | RenderInboxProcessorOptions | undefined,
): options is RenderInboxProcessorOptions => (
    !!options
    && (
        'settings' in options
        || 'tasks' in options
        || 'projects' in options
        || 'areas' in options
        || 'allContexts' in options
        || 'allTags' in options
    )
);

const renderInboxProcessor = (options?: AppData['settings'] | RenderInboxProcessorOptions): RenderResult => {
    const renderOptions = isRenderInboxProcessorOptions(options)
        ? options
        : { settings: options };
        const addTask = vi.fn(async () => ({ success: true }));
    const addProject = vi.fn(async () => createdProject);
        const updateTask = vi.fn(async () => ({ success: true }));
        const deleteTask = vi.fn(async () => ({ success: true }));
    const tasks = renderOptions.tasks ?? [inboxTask];
    const projects = renderOptions.projects ?? [];
    const areas = renderOptions.areas ?? [];

    const TestHarness = () => {
        const [isProcessing, setIsProcessing] = useState(false);
        return (
            <LanguageProvider>
            <InboxProcessor
                t={(key) => key}
                isInbox
                tasks={tasks}
                projects={projects}
                areas={areas}
                settings={renderOptions.settings}
                addTask={addTask}
                addProject={addProject}
                updateTask={updateTask}
                deleteTask={deleteTask}
                allContexts={renderOptions.allContexts ?? []}
                allTags={renderOptions.allTags ?? []}
                isProcessing={isProcessing}
                setIsProcessing={setIsProcessing}
            />
            </LanguageProvider>
        );
    };

    return {
        ...render(<TestHarness />),
        addTask,
        addProject,
        updateTask,
        deleteTask,
    };
};

describe('InboxProcessor links', () => {
    afterEach(() => {
        cleanup();
        vi.clearAllMocks();
    });

    const addLinkDraft = (view: ReturnType<typeof renderInboxProcessor>, value = 'Notes | https://notes.example') => {
        fireEvent.click(view.getByRole('button', { name: 'attachments.addLink' }));
        const dialog = view.getByRole('dialog', { name: 'attachments.addLink' });
        fireEvent.change(within(dialog).getByRole('textbox'), { target: { value } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'common.save' }));
    };

    it.each(['quick', 'guided'] as const)('shows and opens saved live links in %s mode', async (mode) => {
        const link = { id: 'live', kind: 'link' as const, title: 'Saved notes', uri: 'https://saved.example', createdAt: nowIso, updatedAt: nowIso };
        const view = renderInboxProcessor({
            settings: { gtd: { inboxProcessing: { defaultMode: mode } } },
            tasks: [{ ...inboxTask, attachments: [link, { ...link, id: 'deleted', title: 'Deleted notes', deletedAt: nowIso }, { ...link, id: 'file', kind: 'file', title: 'File notes' }] }],
        });
        fireEvent.click(view.getByRole('button', { name: /process\.btn/i }));
        expect(view.queryByRole('button', { name: 'attachments.open: Deleted notes' })).not.toBeInTheDocument();
        expect(view.queryByRole('button', { name: 'attachments.open: File notes' })).not.toBeInTheDocument();
        fireEvent.click(view.getByRole('button', { name: 'attachments.open: Saved notes' }));
        await waitFor(() => expect(openAttachmentTarget).toHaveBeenCalledWith(link.uri, link.id));
        expect(view.updateTask).not.toHaveBeenCalled();
    });

    it('rejects invalid input and keeps prompt Enter shortcuts from processing the task', () => {
        const view = renderInboxProcessor({ gtd: { inboxProcessing: { defaultMode: 'quick' } } });
        fireEvent.click(view.getByRole('button', { name: /process\.btn/i }));
        fireEvent.click(view.getByRole('button', { name: 'attachments.addLink' }));
        const dialog = view.getByRole('dialog', { name: 'attachments.addLink' });
        const input = within(dialog).getByRole('textbox');
        fireEvent.change(input, { target: { value: 'not a URL' } });
        expect(within(dialog).getByRole('status')).toBeInTheDocument();
        expect(within(dialog).getByRole('button', { name: 'common.save' })).toBeDisabled();
        fireEvent.keyDown(input, { key: 'Enter' });
        fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
        fireEvent.keyDown(input, { key: 'Enter', metaKey: true });
        expect(view.updateTask).not.toHaveBeenCalled();
        fireEvent.click(within(dialog).getByRole('button', { name: 'common.cancel' }));
        expect(view.queryByRole('dialog')).not.toBeInTheDocument();
        expect(view.updateTask).not.toHaveBeenCalled();
    });

    it('preserves link drafts across modes, keeps them after failure, then saves with the decision', async () => {
        const view = renderInboxProcessor({ gtd: { inboxProcessing: { defaultMode: 'quick' } } });
        fireEvent.click(view.getByRole('button', { name: /process\.btn/i }));
        addLinkDraft(view);
        expect(view.updateTask).not.toHaveBeenCalled();
        fireEvent.click(view.getByRole('button', { name: 'process.modeGuided' }));
        expect(view.getByRole('button', { name: 'attachments.open: Notes' })).toBeInTheDocument();
        fireEvent.click(view.getByRole('button', { name: 'process.modeQuick' }));
        view.updateTask.mockResolvedValueOnce({ success: false, error: 'disk full' });
        fireEvent.keyDown(view.getByRole('textbox', { name: 'taskEdit.titleLabel' }), { key: 'Enter' });
        await waitFor(() => expect(view.updateTask).toHaveBeenCalledTimes(1));
        expect(view.getByRole('button', { name: 'attachments.open: Notes' })).toBeInTheDocument();
        fireEvent.keyDown(view.getByRole('textbox', { name: 'taskEdit.titleLabel' }), { key: 'Enter' });
        await waitFor(() => expect(view.updateTask).toHaveBeenCalledTimes(2));
        const first = view.updateTask.mock.calls[0][1];
        expect(first).toMatchObject({ status: 'next', attachments: [expect.objectContaining({ kind: 'link', title: 'Notes', uri: 'https://notes.example' })] });
        expect(view.updateTask.mock.calls[1][1].attachments).toEqual(first.attachments);
    });

    it('moves added links to the project when converting it (#1675)', async () => {
        seedTaskStore([inboxTask]);
        const view = renderInboxProcessor();
        fireEvent.click(view.getByRole('button', { name: /process\.btn/i }));
        addLinkDraft(view);
        fireEvent.click(view.getByText('process.refineNext'));
        fireEvent.click(view.getByText('process.yesActionable'));
        fireEvent.click(view.getByText('process.moreThanOneStepYes'));
        fireEvent.change(view.getByRole('textbox', { name: 'process.nextAction' }), { target: { value: 'Call the venue' } });
        fireEvent.click(view.getByText('process.createProject'));
        await waitFor(() => expect(useTaskStore.getState()._allProjects).toHaveLength(1));
        expect(useTaskStore.getState()._allProjects[0].attachments)
            .toEqual([expect.objectContaining({ title: 'Notes', uri: 'https://notes.example' })]);
        expect(liveStoreTasks().map((task) => task.title)).toEqual(['Call the venue']);
        expect(view.updateTask).not.toHaveBeenCalled();
    });

    it.each(['close', 'skip'] as const)('discards pending links on %s', async (action) => {
        const view = renderInboxProcessor({ gtd: { inboxProcessing: { defaultMode: 'quick' } } });
        fireEvent.click(view.getByRole('button', { name: /process\.btn/i }));
        addLinkDraft(view);
        fireEvent.click(view.getByRole('button', { name: action === 'close' ? 'common.close' : 'inbox.skip' }));
        await waitFor(() => expect(view.getByRole('button', { name: /process\.btn/i })).toBeInTheDocument());
        fireEvent.click(view.getByRole('button', { name: /process\.btn/i }));
        expect(view.queryByRole('button', { name: 'attachments.open: Notes' })).not.toBeInTheDocument();
        for (const [, updates] of view.updateTask.mock.calls) expect(updates.attachments).toBeUndefined();
    });
});

describe('InboxProcessor', () => {
    afterEach(() => {
        cleanup();
    });

    it('files a recurring item into a new project as before, because its schedule cannot move to a project', async () => {
        const recurring: Task = { ...inboxTask, recurrence: { rule: 'weekly' } };
        seedTaskStore([recurring]);
        const view = renderInboxProcessor({ tasks: [recurring] });
        startGuidedProjectConversion(view);
        fireEvent.change(view.getByRole('textbox', { name: 'process.nextAction' }), { target: { value: 'Call the venue' } });
        fireEvent.click(view.getByText('process.createProject'));

        await waitFor(() => expect(view.updateTask).toHaveBeenCalledWith('task-1', expect.objectContaining({
            title: 'Call the venue', status: 'next', projectId: 'project-1',
        })));
        expect(view.addProject).toHaveBeenCalledTimes(1);
        expect(useTaskStore.getState()._tasksById.get(recurring.id)?.deletedAt).toBeUndefined();
    });

    it('makes a returning incubated item a project (#1675)', async () => {
        const returning: Task = { ...inboxTask, status: 'someday', reviewAt: '2020-01-01T00:00:00.000Z' };
        seedTaskStore([returning]);
        const view = renderInboxProcessor({ tasks: [returning] });
        startGuidedProjectConversion(view);
        fireEvent.change(view.getByRole('textbox', { name: 'process.nextAction' }), { target: { value: 'Call the venue' } });
        fireEvent.click(view.getByText('process.createProject'));

        await waitFor(() => expect(useTaskStore.getState()._allProjects).toHaveLength(1));
        expect(liveStoreTasks().map((task) => [task.title, task.status])).toEqual([['Call the venue', 'next']]);
    });

    it('creates every typed next action in the new project, in order, without adding Inbox tasks (#827, #1675)', async () => {
        seedTaskStore([inboxTask]);
        const view = renderInboxProcessor();
        startGuidedProjectConversion(view);

        fireEvent.click(view.getByText('+ process.addAnotherAction'));
        fireEvent.click(view.getByText('+ process.addAnotherAction'));
        const actionInputs = view.getAllByPlaceholderText('taskEdit.titleLabel');
        expect(actionInputs).toHaveLength(3);
        fireEvent.change(actionInputs[0], { target: { value: 'Pick a date' } });
        fireEvent.change(actionInputs[1], { target: { value: 'Book venue' } });
        fireEvent.change(actionInputs[2], { target: { value: '   ' } });

        fireEvent.click(view.getByText('process.createProject'));

        await waitFor(() => expect(useTaskStore.getState()._allProjects).toHaveLength(1));
        const project = useTaskStore.getState()._allProjects[0];
        expect(liveStoreTasks().map((task) => [task.title, task.status, task.projectId]))
            .toEqual([['Pick a date', 'next', project.id], ['Book venue', 'next', project.id]]);
        expect(view.addTask).not.toHaveBeenCalled();
        expect(view.addProject).not.toHaveBeenCalled();
    });

    it('opens in quick mode when configured as the default inbox processing mode', () => {
        const { getByRole, getByText, queryByText } = renderInboxProcessor({
            gtd: {
                inboxProcessing: {
                    defaultMode: 'quick',
                },
            },
        });

        fireEvent.click(getByRole('button', { name: /process\.btn/i }));

        expect(getByText('process.quickDesc')).toBeTruthy();
        expect(queryByText('process.refineDesc')).toBeNull();
    });

    it('preselects the area already assigned to the inbox task', () => {
        const { getByRole } = renderInboxProcessor({
            settings: {
                gtd: {
                    inboxProcessing: {
                        defaultMode: 'quick',
                    },
                },
            },
            tasks: [{ ...inboxTask, areaId: 'area-work' }],
            areas: [workArea],
        });

        fireEvent.click(getByRole('button', { name: /process\.btn/i }));


        expect(getByRole('button', { name: 'Work' })).toBeTruthy();
    });

    it('filters quick processing project choices by the selected area', () => {
        const { getByRole, queryByRole } = renderInboxProcessor({
            settings: {
                gtd: {
                    inboxProcessing: {
                        defaultMode: 'quick',
                    },
                },
            },
            areas: [workArea, homeArea],
            projects: [workProject, homeProject],
        });

        fireEvent.click(getByRole('button', { name: /process\.btn/i }));
        fireEvent.click(getByRole('button', { name: 'projects.noArea' }));
        fireEvent.click(getByRole('option', { name: 'Work' }));
        fireEvent.click(getByRole('button', { name: 'process.project' }));

        expect(getByRole('option', { name: 'Work Project' })).toBeTruthy();
        expect(queryByRole('option', { name: 'Home Project' })).toBeNull();
    });

    it('shows area before project in guided project-first processing and filters projects', () => {
        const { container, getByRole, queryByRole } = renderInboxProcessor({
            settings: {
                gtd: {
                    inboxProcessing: {
                        projectFirst: true,
                    },
                },
            },
            areas: [workArea, homeArea],
            projects: [workProject, homeProject],
        });

        fireEvent.click(getByRole('button', { name: /process\.btn/i }));

        expect(container.innerHTML.indexOf('taskEdit.areaLabel')).toBeLessThan(
            container.innerHTML.indexOf('taskEdit.projectLabel'),
        );

        fireEvent.click(getByRole('button', { name: 'projects.noArea' }));
        fireEvent.click(getByRole('option', { name: 'Work' }));
        fireEvent.click(getByRole('button', { name: 'process.project' }));

        expect(getByRole('option', { name: 'Work Project' })).toBeTruthy();
        expect(queryByRole('option', { name: 'Home Project' })).toBeNull();
    });

    it('keeps processing cards from clipping project dropdowns', () => {
        const { getByRole, getByText } = renderInboxProcessor({
            gtd: {
                inboxProcessing: {
                    defaultMode: 'quick',
                },
            },
        });

        fireEvent.click(getByRole('button', { name: /process\.btn/i }));
        expect(getByText('process.quickDesc').closest('.rounded-xl')).toHaveClass('overflow-visible');

        fireEvent.click(getByRole('button', { name: 'process.modeGuided' }));
        expect(getByText('process.refineDesc').closest('.rounded-xl')).toHaveClass('overflow-visible');
    });

    it('makes the item a project with its notes and the typed next action, never a copy of the item, and Undo restores it (#1675)', async () => {
        useUiStore.setState({ toasts: [] });
        const item: Task = { ...inboxTask, description: 'Brainstorm: budget, models',
            checklist: [{ id: 'c1', title: 'Compare models', isCompleted: false }] };
        seedTaskStore([item]);
        const view = renderInboxProcessor({ tasks: [item] });
        startGuidedProjectConversion(view);

        expect(view.getByRole('textbox', { name: 'process.nextAction' })).toHaveValue('');
        fireEvent.change(view.getByRole('textbox', { name: 'process.nextAction' }), { target: { value: 'Set a budget' } });
        fireEvent.click(view.getByText('process.createProject'));

        await waitFor(() => expect(useTaskStore.getState()._allProjects).toHaveLength(1));
        const project = useTaskStore.getState()._allProjects[0];
        expect(project).toMatchObject({ title: 'Plan launch', supportNotes: 'Brainstorm: budget, models' });
        expect(liveStoreTasks().map((task) => [task.title, task.projectId, task.description]))
            .toEqual([['Set a budget', project.id, undefined], ['Compare models', project.id, undefined]]);
        expect(useTaskStore.getState()._tasksById.get(item.id)?.deletedAt).toBeTruthy();
        expect(view.updateTask).not.toHaveBeenCalled();

        const toast = useUiStore.getState().toasts.find((entry) => entry.message === 'task.promoteToProjectCreated');
        expect(toast?.action?.label).toBe('common.undo');
        act(() => toast?.action?.onClick());
        await waitFor(() => expect(useTaskStore.getState()._tasksById.get(item.id)?.deletedAt).toBeUndefined());
        const { rev: _rev, revBy: _revBy, updatedAt: _updatedAt, ...restored } = useTaskStore.getState()._tasksById.get(item.id)!;
        const { updatedAt: _itemUpdatedAt, ...itemFields } = item;
        expect(restored).toEqual(itemFields);
        expect(liveStoreTasks()).toHaveLength(1);
    });

    it('moves the item into an existing project with the same name as its next action', async () => {
        seedTaskStore([inboxTask], [createdProject]);
        const view = renderInboxProcessor({ projects: [createdProject] });
        startGuidedProjectConversion(view);
        fireEvent.change(view.getByRole('textbox', { name: 'process.nextAction' }), { target: { value: 'Call the venue' } });
        fireEvent.click(view.getByText('process.createProject'));

        await waitFor(() => expect(view.updateTask).toHaveBeenCalledWith('task-1', expect.objectContaining({
            title: 'Call the venue',
            status: 'next',
            projectId: 'project-1',
        })));
        expect(useTaskStore.getState()._allProjects).toHaveLength(1);
    });

    it('asks the project question right after actionable in quick mode and converts from Next (#1675)', async () => {
        seedTaskStore([inboxTask]);
        const view = renderInboxProcessor({ gtd: { inboxProcessing: { defaultMode: 'quick' } } });
        fireEvent.click(view.getByRole('button', { name: /process\.btn/i }));
        const project = view.getByText('process.moreThanOneStep');
        const twoMinute = view.getByText('process.twoMin');
        expect(project.compareDocumentPosition(twoMinute) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

        fireEvent.click(view.getByRole('button', { name: 'process.moreThanOneStepYes' }));
        expect(view.queryByText('process.twoMin')).toBeNull();
        expect(view.queryByText('process.nextStep')).toBeNull();
        expect(view.getByRole('region', { name: 'taskEdit.projectLabel' })).toBeInTheDocument();
        const nextActionGroup = view.getByRole('region', { name: 'process.nextAction' });
        expect(within(nextActionGroup).getByLabelText('taskEdit.contextsLabel')).toBeInTheDocument();
        expect(view.getByRole('textbox', { name: 'projects.projectName' })).toHaveValue('Plan launch');
        expect(view.getByLabelText('project.notes')).toBeInTheDocument();

        fireEvent.change(within(nextActionGroup).getByLabelText('process.nextAction'), { target: { value: 'Call the venue' } });
        fireEvent.click(view.getByRole('button', { name: /process\.next/ }));
        await waitFor(() => expect(useTaskStore.getState()._allProjects).toHaveLength(1));
        expect(liveStoreTasks().map((task) => task.title)).toEqual(['Call the venue']);
        expect(view.updateTask).not.toHaveBeenCalled();
    });

    it('continues to normal two-minute flow when item is a single action', () => {
        const { getByRole, getByText } = renderInboxProcessor();

        fireEvent.click(getByRole('button', { name: /process\.btn/i }));
        fireEvent.click(getByText('process.refineNext'));
        fireEvent.click(getByText('process.yesActionable'));
        fireEvent.click(getByText('process.moreThanOneStepNo'));

        expect(getByText('process.twoMinDesc')).toBeTruthy();
    });

    it('merges the two-minute shortcut into the actionable step by default', async () => {
        const { getByRole, getByText, updateTask } = renderInboxProcessor();

        fireEvent.click(getByRole('button', { name: /process\.btn/i }));
        fireEvent.click(getByText('process.refineNext'));

        fireEvent.click(getByText('process.doneIt'));

        await waitFor(() => {
            expect(updateTask).toHaveBeenCalledWith(
                'task-1',
                expect.objectContaining({
                    status: 'done',
                }),
            );
        });
    });

    it('keeps scheduling hidden by default while reference stays available', () => {
        const { getByRole, getByText, queryByText } = renderInboxProcessor();

        fireEvent.click(getByRole('button', { name: /process\.btn/i }));
        fireEvent.click(getByText('process.refineNext'));

        expect(queryByText('process.reference')).toBeNull();
        fireEvent.click(getByText('inbox.no'));
        expect(getByText('process.reference')).toBeTruthy();
        fireEvent.click(getByText('common.back'));

        fireEvent.click(getByText('process.yesActionable'));
        fireEvent.click(getByText('process.moreThanOneStepNo'));
        fireEvent.click(getByText('process.takesLonger'));

        expect(getByText('process.nextStepDesc')).toBeTruthy();
        expect(queryByText('taskEdit.startDateLabel')).toBeNull();
    });

    it('shows reference even when the old inbox reference setting is disabled', () => {
        const { getByRole, getByText } = renderInboxProcessor({
            gtd: {
                inboxProcessing: {
                    referenceEnabled: false,
                },
            },
        });

        fireEvent.click(getByRole('button', { name: /process\.btn/i }));
        fireEvent.click(getByText('process.refineNext'));

        fireEvent.click(getByText('inbox.no'));
        expect(getByText('process.reference')).toBeTruthy();
    });

    it('shows context and tag fields for quick Reference processing', async () => {
        const { getByRole, getByText, getByLabelText, updateTask } = renderInboxProcessor();

        fireEvent.click(getByRole('button', { name: /process\.btn/i }));
        fireEvent.click(getByRole('button', { name: 'process.modeQuick' }));
        fireEvent.click(getByText('process.reference'));
        fireEvent.change(getByLabelText('taskEdit.contextsLabel'), {
            target: { value: '@docs, @desk' },
        });
        fireEvent.change(getByLabelText('taskEdit.tagsLabel'), {
            target: { value: '#reference, #launch' },
        });

        fireEvent.click(getByRole('button', { name: 'process.next' }));

        await waitFor(() => {
            expect(updateTask).toHaveBeenCalledWith(
                'task-1',
                expect.objectContaining({
                    status: 'reference',
                    contexts: ['@docs', '@desk'],
                    tags: ['#reference', '#launch'],
                }),
            );
        });
    });

    it('shows context and tag fields before confirming guided Reference processing', async () => {
        const user = userEvent.setup();
        const { getAllByRole, getByPlaceholderText, getByRole, getByText, updateTask } = renderInboxProcessor();

        fireEvent.click(getByRole('button', { name: /process\.btn/i }));
        fireEvent.click(getByText('process.refineNext'));
        fireEvent.click(getByText('inbox.no'));
        fireEvent.click(getByText('process.reference'));

        await user.type(getByPlaceholderText('@home'), '@docs, @desk');
        fireEvent.click(getAllByRole('button', { name: '+' })[0]);
        await user.type(getByPlaceholderText('#deep-work'), '#reference, #launch');
        fireEvent.click(getAllByRole('button', { name: '+' })[1]);

        fireEvent.click(getByRole('button', { name: /process\.next/ }));

        await waitFor(() => {
            expect(updateTask).toHaveBeenCalledWith(
                'task-1',
                expect.objectContaining({
                    status: 'reference',
                    contexts: ['@docs', '@desk'],
                    tags: ['#reference', '#launch'],
                }),
            );
        });
    });

    it('shows scheduling options when enabled in settings and visible in the task editor layout', () => {
        const { getByRole, getByText } = renderInboxProcessor({
            gtd: {
                inboxProcessing: {
                    scheduleEnabled: true,
                },
                taskEditor: {
                    hidden: [],
                },
            },
        });

        fireEvent.click(getByRole('button', { name: /process\.btn/i }));
        fireEvent.click(getByText('process.refineNext'));

        fireEvent.click(getByText('inbox.no'));
        expect(getByText('process.reference')).toBeTruthy();
        fireEvent.click(getByText('common.back'));

        fireEvent.click(getByText('process.yesActionable'));
        fireEvent.click(getByText('process.moreThanOneStepNo'));
        fireEvent.click(getByText('process.takesLonger'));

        expect(getByText('taskEdit.startDateLabel')).toBeTruthy();
        expect(getByText('taskEdit.dueDateLabel')).toBeTruthy();
        expect(getByText('taskEdit.reviewDateLabel')).toBeTruthy();
    });

    it('moves a task to next with a date-only start date from the guided Start later shortcut', async () => {
        const { getByRole, getByText, getByLabelText, updateTask } = renderInboxProcessor();

        fireEvent.click(getByRole('button', { name: /process\.btn/i }));
        fireEvent.click(getByText('process.refineNext'));


        fireEvent.click(getByText('Start later'));
        fireEvent.change(getByLabelText('taskEdit.startDateLabel'), {
            target: { value: '2026-03-23' },
        });
        fireEvent.click(getByText('Start later'));

        await waitFor(() => {
            expect(updateTask).toHaveBeenCalledWith(
                'task-1',
                expect.objectContaining({
                    status: 'next',
                    startTime: '2026-03-23',
                }),
            );
        });
    });

    it('scrolls the processing panel back into view when advancing to the next task (#841)', async () => {
        const scrollIntoView = vi.fn();
        Element.prototype.scrollIntoView = scrollIntoView;
        const inboxTaskTwo: Task = { ...inboxTask, id: 'task-2', title: 'Second capture' };
        const { getByRole, updateTask } = renderInboxProcessor({
            settings: {
                gtd: {
                    inboxProcessing: {
                        defaultMode: 'quick',
                    },
                },
            },
            tasks: [inboxTask, inboxTaskTwo],
        });

        fireEvent.click(getByRole('button', { name: /process\.btn/i }));
        scrollIntoView.mockClear();
        fireEvent.click(getByRole('button', { name: 'process.next' }));

        await waitFor(() => {
            expect(updateTask).toHaveBeenCalled();
        });
        await waitFor(() => {
            expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start' });
        });
    });

    it('moves a task to next with a date-only start date from the quick Start later outcome', async () => {
        const { getByRole, getByText, getByLabelText, updateTask } = renderInboxProcessor();

        fireEvent.click(getByRole('button', { name: /process\.btn/i }));
        fireEvent.click(getByRole('button', { name: 'process.modeQuick' }));
        fireEvent.click(getByText('Start later'));
        fireEvent.change(getByLabelText('taskEdit.startDateLabel'), {
            target: { value: '2026-03-24' },
        });
        fireEvent.click(getByRole('button', { name: 'process.next' }));

        await waitFor(() => {
            expect(updateTask).toHaveBeenCalledWith(
                'task-1',
                expect.objectContaining({
                    status: 'next',
                    startTime: '2026-03-24',
                }),
            );
        });
    });


    it('incubates a capture as Someday with the return date', async () => {
        const { getByRole, getByText, getByLabelText, updateTask } = renderInboxProcessor();

        fireEvent.click(getByRole('button', { name: /process\.btn/i }));
        fireEvent.click(getByText('process.refineNext'));
        fireEvent.click(getByText('inbox.no'));
        fireEvent.click(getByText('Incubate'));
        fireEvent.change(getByLabelText('taskEdit.reviewDateLabel'), {
            target: { value: '2026-09-10' },
        });
        fireEvent.click(getByText('Incubate'));

        await waitFor(() => {
            expect(updateTask).toHaveBeenCalledWith(
                'task-1',
                expect.objectContaining({
                    status: 'someday',
                    reviewAt: '2026-09-10',
                }),
            );
        });
    });

    const PICKED_DATE = '2027-03-23';
    const text = (value: string) => (view: RenderResult) => fireEvent.click(view.getByText(value));
    const label = (value: string) => (view: RenderResult) => fireEvent.click(view.getByLabelText(value));
    const button = (name: string) => (view: RenderResult) => fireEvent.click(view.getByRole('button', { name }));
    const pick = (field: string) => (view: RenderResult) => (
        fireEvent.change(view.getByLabelText(field), { target: { value: PICKED_DATE } })
    );
    const guidedLater = [text('process.refineNext'), text('Start later'), pick('taskEdit.startDateLabel')];
    const guidedIncubate = [text('process.refineNext'), text('inbox.no'), text('Incubate'), pick('taskEdit.reviewDateLabel')];
    const quickLater = [text('Start later'), pick('taskEdit.startDateLabel')];
    const quickIncubate = [text('Incubate'), pick('taskEdit.reviewDateLabel')];
    const abandonedDates = [
        ['guided', 'Start later, Back, Done', [...guidedLater, text('common.back'), text('process.doneIt')]],
        ['guided', 'Start later, Back to the text, Done', [...guidedLater, label('common.back'), text('process.refineNext'), text('process.doneIt')]],
        ['guided', 'Start later, Skip', [...guidedLater, button('inbox.skip')]],
        ['guided', 'Start later, Quick, Next', [...guidedLater, button('process.modeQuick'), button('process.next')]],
        ['guided', 'Incubate, Back, Someday', [...guidedIncubate, text('common.back'), text('process.someday'), button('process.someday')]],
        ['guided', 'Incubate, Skip', [...guidedIncubate, button('inbox.skip')]],
        ['quick', 'Start later, Someday', [...quickLater, text('process.someday'), button('process.next')]],
        ['quick', 'Start later, Skip', [...quickLater, button('inbox.skip')]],
        ['quick', 'Incubate, Yes', [...quickIncubate, text('process.yesActionable'), button('process.next')]],
        ['quick', 'Incubate, Guided, Done', [...quickIncubate, button('process.modeGuided'), text('process.refineNext'), text('process.doneIt')]],
    ] as const;

    it.each([true, false].flatMap((scheduleEnabled) => (
        abandonedDates.map(([mode, name, steps]) => ({ scheduleEnabled, mode, name, steps }))
    )))('$mode, date fields $scheduleEnabled: leaves out a date that was picked for another choice: $name', async ({ scheduleEnabled, mode, steps }) => {
        const dated: Task = { ...inboxTask, startTime: '2026-01-05', reviewAt: '2027-01-06' };
        const view = renderInboxProcessor({
            settings: { gtd: { inboxProcessing: { defaultMode: mode, scheduleEnabled }, taskEditor: { hidden: [] } } },
            tasks: [dated, inboxTaskTwo],
        });
        fireEvent.click(view.getByRole('button', { name: /process\.btn/i }));
        steps.forEach((step) => step(view));

        await waitFor(() => expect(view.getByDisplayValue(inboxTaskTwo.title)).toBeInTheDocument());
        const savedDates = view.updateTask.mock.calls.flatMap(([, updates]) => [updates.startTime, updates.reviewAt]);
        expect(savedDates).not.toContain(PICKED_DATE);
        for (const [, updates] of view.updateTask.mock.calls) {
            expect('startTime' in updates ? updates.startTime : dated.startTime).toBe(dated.startTime);
            expect('reviewAt' in updates ? updates.reviewAt : dated.reviewAt).toBe(dated.reviewAt);
        }
    });

    it('brings a due incubated item back into the pass and says where it came from', async () => {
        const returning: Task = {
            id: 'task-returning',
            title: "Mom's birthday",
            status: 'someday',
            reviewAt: '2026-01-01',
            tags: [],
            contexts: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        };
        const { getByRole, getByText } = renderInboxProcessor({ tasks: [returning] });

        fireEvent.click(getByRole('button', { name: /process\.btn/i }));

        expect(getByText("Mom's birthday")).toBeTruthy();
        expect(getByText('Back to clarify')).toBeTruthy();
    });

    it('hides organization fields when the task editor layout disables them', () => {
        const { getByRole, getByText, queryByLabelText } = renderInboxProcessor({
            gtd: {
                taskEditor: {
                    hidden: ['energyLevel', 'assignedTo', 'timeEstimate'],
                },
            },
        });

        fireEvent.click(getByRole('button', { name: /process\.btn/i }));
        fireEvent.click(getByRole('button', { name: 'process.modeQuick' }));

        expect(queryByLabelText('taskEdit.energyLevel')).toBeNull();
        expect(queryByLabelText('taskEdit.assignedTo')).toBeNull();
        expect(queryByLabelText('taskEdit.timeEstimateLabel')).toBeNull();

        fireEvent.click(getByRole('button', { name: 'process.modeGuided' }));
        fireEvent.click(getByText('process.refineNext'));
        fireEvent.click(getByText('process.yesActionable'));
        fireEvent.click(getByText('process.moreThanOneStepNo'));
        fireEvent.click(getByText('process.takesLonger'));
        fireEvent.click(getByText('process.doIt'));

        expect(queryByLabelText('taskEdit.energyLevel')).toBeNull();
        expect(queryByLabelText('taskEdit.assignedTo')).toBeNull();
        expect(queryByLabelText('taskEdit.timeEstimateLabel')).toBeNull();
    });

    it('processes a task from quick mode with all visible organization and scheduling fields', async () => {
        const { getByRole, getByLabelText, updateTask } = renderInboxProcessor({
            gtd: {
                inboxProcessing: {
                    scheduleEnabled: true,
                },
                taskEditor: {
                    hidden: [],
                },
            },
        });

        fireEvent.click(getByRole('button', { name: /process\.btn/i }));
        fireEvent.click(getByRole('button', { name: 'process.modeQuick' }));

        fireEvent.change(getByLabelText('taskEdit.titleLabel'), {
            target: { value: 'Clarified task' },
        });
        fireEvent.change(getByLabelText('taskEdit.descriptionLabel'), {
            target: { value: 'Updated description' },
        });
        fireEvent.change(getByLabelText('taskEdit.contextsLabel'), {
            target: { value: '@home, @desk' },
        });
        fireEvent.change(getByLabelText('taskEdit.tagsLabel'), {
            target: { value: '#deep, #writing' },
        });
        fireEvent.change(getByLabelText('taskEdit.energyLevel'), {
            target: { value: 'medium' },
        });
        fireEvent.change(getByLabelText('taskEdit.timeEstimateLabel'), {
            target: { value: '30min' },
        });
        fireEvent.change(getByLabelText('taskEdit.assignedTo'), {
            target: { value: 'Morgan' },
        });
        fireEvent.click(getByRole('button', { name: 'priority.high' }));
        fireEvent.change(getByLabelText('taskEdit.startDateLabel'), {
            target: { value: '2026-03-23' },
        });
        fireEvent.change(getByLabelText('taskEdit.dueDateLabel'), {
            target: { value: '2026-03-24' },
        });
        fireEvent.change(getByLabelText('taskEdit.reviewDateLabel'), {
            target: { value: '2026-03-25' },
        });

        fireEvent.click(getByRole('button', { name: 'process.next' }));

        await waitFor(() => {
            expect(updateTask).toHaveBeenCalledWith(
                'task-1',
                expect.objectContaining({
                    title: 'Clarified task',
                    description: 'Updated description',
                    status: 'next',
                    contexts: ['@home', '@desk'],
                    tags: ['#deep', '#writing'],
                    energyLevel: 'medium',
                    timeEstimate: '30min',
                    assignedTo: 'Morgan',
                    priority: 'high',
                    startTime: '2026-03-23',
                    dueDate: '2026-03-24',
                    reviewAt: '2026-03-25',
                }),
            );
        });
    });

    it('commits quick processing with Enter from title input and advances to the next item', async () => {
        const { getByRole, getByLabelText, getByDisplayValue, updateTask } = renderInboxProcessor({
            settings: {
                gtd: {
                    inboxProcessing: {
                        defaultMode: 'quick',
                    },
                },
            },
            tasks: [inboxTask, inboxTaskTwo],
        });

        fireEvent.click(getByRole('button', { name: /process\.btn/i }));
        fireEvent.change(getByLabelText('taskEdit.titleLabel'), {
            target: { value: 'Clarified launch' },
        });
        fireEvent.keyDown(getByLabelText('taskEdit.titleLabel'), { key: 'Enter' });

        await waitFor(() => {
            expect(updateTask).toHaveBeenCalledWith(
                'task-1',
                expect.objectContaining({
                    title: 'Clarified launch',
                    status: 'next',
                }),
            );
        });
        expect(getByDisplayValue('Follow up with Casey')).toBeTruthy();
    });

    it('commits quick processing with Ctrl+Enter without requiring input focus', async () => {
        const { getByRole, getByDisplayValue, updateTask } = renderInboxProcessor({
            settings: {
                gtd: {
                    inboxProcessing: {
                        defaultMode: 'quick',
                    },
                },
            },
            tasks: [inboxTask, inboxTaskTwo],
        });

        fireEvent.click(getByRole('button', { name: /process\.btn/i }));
        fireEvent.keyDown(document, { key: 'Enter', ctrlKey: true });

        await waitFor(() => {
            expect(updateTask).toHaveBeenCalledWith(
                'task-1',
                expect.objectContaining({
                    title: 'Plan launch',
                    status: 'next',
                }),
            );
        });
        expect(getByDisplayValue('Follow up with Casey')).toBeTruthy();
    });

    it('commits quick processing with Cmd+Enter from the description textarea', async () => {
        const { getByRole, getByLabelText, updateTask } = renderInboxProcessor({
            settings: {
                gtd: {
                    inboxProcessing: {
                        defaultMode: 'quick',
                    },
                },
            },
        });

        fireEvent.click(getByRole('button', { name: /process\.btn/i }));
        fireEvent.change(getByLabelText('taskEdit.descriptionLabel'), {
            target: { value: 'Captured context' },
        });
        fireEvent.keyDown(getByLabelText('taskEdit.descriptionLabel'), { key: 'Enter', metaKey: true });

        await waitFor(() => {
            expect(updateTask).toHaveBeenCalledWith(
                'task-1',
                expect.objectContaining({
                    description: 'Captured context',
                    status: 'next',
                }),
            );
        });
    });

    it('does not commit quick processing when Enter is used in the description textarea', () => {
        const { getByRole, getByLabelText, updateTask } = renderInboxProcessor({
            gtd: {
                inboxProcessing: {
                    defaultMode: 'quick',
                },
            },
        });

        fireEvent.click(getByRole('button', { name: /process\.btn/i }));
        fireEvent.keyDown(getByLabelText('taskEdit.descriptionLabel'), { key: 'Enter' });

        expect(updateTask).not.toHaveBeenCalled();
    });

    it('keeps quick context and tag inputs editable while typing multiple tokens', async () => {
        const user = userEvent.setup();
        const { getByRole, getByLabelText, updateTask } = renderInboxProcessor({
            gtd: {
                taskEditor: {
                    hidden: [],
                },
            },
        });

        fireEvent.click(getByRole('button', { name: /process\.btn/i }));
        fireEvent.click(getByRole('button', { name: 'process.modeQuick' }));

        const contextsInput = getByLabelText('taskEdit.contextsLabel') as HTMLInputElement;
        const tagsInput = getByLabelText('taskEdit.tagsLabel') as HTMLInputElement;
        await user.type(contextsInput, '@home, @desk');
        await user.type(tagsInput, '#deep, #writing');

        expect(contextsInput.value).toBe('@home, @desk');
        expect(tagsInput.value).toBe('#deep, #writing');

        fireEvent.click(getByRole('button', { name: 'process.next' }));

        await waitFor(() => {
            expect(updateTask).toHaveBeenCalledWith(
                'task-1',
                expect.objectContaining({
                    status: 'next',
                    contexts: ['@home', '@desk'],
                    tags: ['#deep', '#writing'],
                }),
            );
        });
    });

    it('autocompletes quick processing context and tag inputs with ranked local labels', async () => {
        const user = userEvent.setup();
        const { getByRole, getByLabelText, updateTask } = renderInboxProcessor({
            settings: {
                gtd: {
                    taskEditor: {
                        hidden: [],
                    },
                },
            },
            allContexts: ['@school', '@office', '@chores'],
            allTags: ['#deep-work', '#writing'],
        });

        fireEvent.click(getByRole('button', { name: /process\.btn/i }));
        fireEvent.click(getByRole('button', { name: 'process.modeQuick' }));

        const contextsInput = getByLabelText('taskEdit.contextsLabel') as HTMLInputElement;
        const tagsInput = getByLabelText('taskEdit.tagsLabel') as HTMLInputElement;
        await user.type(contextsInput, 'of');
        fireEvent.keyDown(contextsInput, { key: 'ArrowDown' });
        fireEvent.keyDown(contextsInput, { key: 'Tab' });
        await waitFor(() => {
            expect(contextsInput.value).toBe('@office, ');
        });

        await user.type(tagsInput, 'wr');
        fireEvent.keyDown(tagsInput, { key: 'ArrowDown' });
        fireEvent.keyDown(tagsInput, { key: 'Tab' });
        await waitFor(() => {
            expect(tagsInput.value).toBe('#writing, ');
        });

        fireEvent.click(getByRole('button', { name: 'process.next' }));

        await waitFor(() => {
            expect(updateTask).toHaveBeenCalledWith(
                'task-1',
                expect.objectContaining({
                    status: 'next',
                    contexts: ['@office'],
                    tags: ['#writing'],
                }),
            );
        });
    });

    it('adds multiple custom contexts and tags from guided processing inputs', async () => {
        const user = userEvent.setup();
        const { getAllByRole, getByPlaceholderText, getByRole, getByText, updateTask } = renderInboxProcessor({
            gtd: {
                taskEditor: {
                    hidden: [],
                },
            },
        });

        fireEvent.click(getByRole('button', { name: /process\.btn/i }));
        fireEvent.click(getByText('process.refineNext'));
        fireEvent.click(getByText('process.yesActionable'));
        fireEvent.click(getByText('process.moreThanOneStepNo'));
        fireEvent.click(getByText('process.takesLonger'));
        fireEvent.click(getByText('process.doIt'));

        await user.type(getByPlaceholderText('@home'), '@home, @desk');
        fireEvent.click(getAllByRole('button', { name: '+' })[0]);
        await user.type(getByPlaceholderText('#deep-work'), '#deep, #writing');
        fireEvent.click(getAllByRole('button', { name: '+' })[1]);

        fireEvent.click(getByRole('button', { name: /process\.next/ }));
        fireEvent.click(getByRole('button', { name: /process\.noProject/ }));

        await waitFor(() => {
            expect(updateTask).toHaveBeenCalledWith(
                'task-1',
                expect.objectContaining({
                    status: 'next',
                    contexts: ['@home', '@desk'],
                    tags: ['#deep', '#writing'],
                }),
            );
        });
    });

    it.each(['guided', 'quick'])('files %s Inbox items with tokens selected from the full saved catalog', async (mode) => {
        const savedTag = '#Research, "Planning" \\ backlog';
        const savedTokens = ['@saved context', '@spare context', savedTag].map((token) => ({ token, rev: 1, revBy: 'test', updatedAt: nowIso }));
        const { getByRole, getByText, updateTask } = renderInboxProcessor({
            settings: { gtd: { taskEditor: { hidden: [] } }, taxonomy: { contexts: savedTokens.slice(0, 2), tags: savedTokens.slice(2) } },
            tasks: [{ ...inboxTask, contexts: ['@old context'] }],
        });
        fireEvent.click(getByRole('button', { name: /process\.btn/i }));
        if (mode === 'quick') {
            fireEvent.click(getByRole('button', { name: 'process.modeQuick' }));
        } else {
            for (const label of ['process.refineNext', 'process.yesActionable', 'process.moreThanOneStepNo', 'process.takesLonger', 'process.doIt']) {
                fireEvent.click(getByText(label));
            }
        }

        fireEvent.click(getByRole('button', { name: 'taskEdit.contextsLabel · settings.browse' }));
        expect(getByRole('checkbox', { name: '@old context' })).toBeChecked();
        fireEvent.click(getByRole('checkbox', { name: '@old context' }));
        fireEvent.click(getByRole('checkbox', { name: '@saved context' }));
        fireEvent.click(getByRole('checkbox', { name: '@spare context' }));
        fireEvent.click(getByRole('button', { name: 'taskEdit.tagsLabel · settings.browse' }));
        fireEvent.click(getByRole('checkbox', { name: savedTag }));
        fireEvent.click(getByRole('button', { name: /process\.next/ }));
        if (mode === 'guided') fireEvent.click(getByRole('button', { name: /process\.noProject/ }));

        await waitFor(() => expect(updateTask).toHaveBeenCalledWith('task-1', expect.objectContaining({
            contexts: ['@saved context', '@spare context'], tags: [savedTag], status: 'next',
        })));
    });

    it('prefills quick mode scheduling fields with the configured default time', async () => {
        const { getByRole, getByLabelText, updateTask } = renderInboxProcessor({
            gtd: {
                defaultScheduleTime: '09:00',
                inboxProcessing: {
                    scheduleEnabled: true,
                },
                taskEditor: {
                    hidden: [],
                },
            },
        });

        fireEvent.click(getByRole('button', { name: /process\.btn/i }));
        fireEvent.click(getByRole('button', { name: 'process.modeQuick' }));
        fireEvent.change(getByLabelText('taskEdit.startDateLabel'), {
            target: { value: '2026-03-23' },
        });
        fireEvent.change(getByLabelText('taskEdit.dueDateLabel'), {
            target: { value: '2026-03-24' },
        });
        fireEvent.change(getByLabelText('taskEdit.reviewDateLabel'), {
            target: { value: '2026-03-25' },
        });

        fireEvent.click(getByRole('button', { name: 'process.next' }));

        await waitFor(() => {
            expect(updateTask).toHaveBeenCalledWith(
                'task-1',
                expect.objectContaining({
                    startTime: '2026-03-23T09:00',
                    dueDate: '2026-03-24T09:00',
                    reviewAt: '2026-03-25T09:00',
                }),
            );
        });
    });

    it('parses quick-add date commands from the guided refine title before saving', async () => {
        const { getByRole, getByText, getByDisplayValue, updateTask } = renderInboxProcessor({
            quickAddAutoClean: true,
        });

        fireEvent.click(getByRole('button', { name: /process\.btn/i }));
        fireEvent.change(getByDisplayValue('Plan launch'), {
            target: {
                value: 'Clarified task /start:2026-03-23 12:00 /due:2026-03-24 13:00 /review:2026-03-25 14:00',
            },
        });
        fireEvent.click(getByText('process.refineNext'));
        fireEvent.click(getByText('process.yesActionable'));
        fireEvent.click(getByText('process.moreThanOneStepNo'));
        fireEvent.click(getByText('process.takesLonger'));
        fireEvent.click(getByText('process.doIt'));
        fireEvent.click(getByRole('button', { name: /process\.next/ }));
        fireEvent.click(getByRole('button', { name: /process\.noProject/ }));

        await waitFor(() => {
            expect(updateTask).toHaveBeenCalledWith(
                'task-1',
                expect.objectContaining({
                    title: 'Clarified task',
                    status: 'next',
                    startTime: expect.stringContaining('2026-03-23'),
                    dueDate: expect.stringContaining('2026-03-24'),
                    reviewAt: expect.stringContaining('2026-03-25'),
                }),
            );
        });
    });

    it('shows an error toast and blocks processing when the title contains an invalid date command', async () => {
        useUiStore.setState({ toasts: [] });
        const { getByRole, getByLabelText, updateTask } = renderInboxProcessor();

        fireEvent.click(getByRole('button', { name: /process\.btn/i }));
        fireEvent.click(getByRole('button', { name: 'process.modeQuick' }));
        fireEvent.change(getByLabelText('taskEdit.titleLabel'), {
            target: { value: 'Broken task /due:2026-04-31' },
        });

        fireEvent.click(getByRole('button', { name: 'process.next' }));

        await waitFor(() => {
            expect(useUiStore.getState().toasts).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({
                        message: 'quickAdd.invalidDateCommand: /due:2026-04-31',
                        tone: 'error',
                    }),
                ]),
            );
        });
        expect(updateTask).not.toHaveBeenCalled();
    });

    it('processes a task from guided mode with enabled optional organization fields', async () => {
        const { getByRole, getByText, updateTask } = renderInboxProcessor({
            gtd: {
                taskEditor: {
                    hidden: [],
                },
            },
        });

        fireEvent.click(getByRole('button', { name: /process\.btn/i }));
        fireEvent.click(getByText('process.refineNext'));
        fireEvent.click(getByText('process.yesActionable'));
        fireEvent.click(getByText('process.moreThanOneStepNo'));
        fireEvent.click(getByText('process.takesLonger'));
        fireEvent.click(getByText('process.doIt'));
        fireEvent.change(getByRole('combobox', { name: 'taskEdit.energyLevel' }), {
            target: { value: 'high' },
        });
        fireEvent.change(getByRole('combobox', { name: 'taskEdit.timeEstimateLabel' }), {
            target: { value: '1hr' },
        });
        fireEvent.change(getByRole('combobox', { name: 'taskEdit.assignedTo' }), {
            target: { value: 'Casey' },
        });
        fireEvent.click(getByRole('button', { name: 'priority.urgent' }));
        fireEvent.click(getByRole('button', { name: /process\.next/ }));
        fireEvent.click(getByRole('button', { name: /process\.noProject/ }));

        await waitFor(() => {
            expect(updateTask).toHaveBeenCalledWith(
                'task-1',
                expect.objectContaining({
                    status: 'next',
                    energyLevel: 'high',
                    timeEstimate: '1hr',
                    assignedTo: 'Casey',
                    priority: 'urgent',
                }),
            );
        });
    });

    it('moves delegated tasks to waiting with assignedTo instead of mutating the description', async () => {
        const { getByRole, getByText, getByPlaceholderText, updateTask } = renderInboxProcessor();

        fireEvent.click(getByRole('button', { name: /process\.btn/i }));
        fireEvent.click(getByText('process.refineNext'));
        fireEvent.click(getByText('process.yesActionable'));
        fireEvent.click(getByText('process.moreThanOneStepNo'));
        fireEvent.click(getByText('process.takesLonger'));
        fireEvent.click(getByText('process.delegate'));
        fireEvent.change(getByPlaceholderText('process.delegateWhoPlaceholder'), {
            target: { value: 'Alex' },
        });

        fireEvent.click(getByText('process.delegateMoveToWaiting'));

        await waitFor(() => {
            expect(updateTask).toHaveBeenCalledWith(
                'task-1',
                expect.objectContaining({
                    status: 'waiting',
                    assignedTo: 'Alex',
                }),
            );
        });

        const [, updates] = updateTask.mock.calls[updateTask.mock.calls.length - 1] as [string, Task];
        expect(updates.description).toBeUndefined();
    });

    it('keeps the person and the follow-up date after Back and Delegate again', () => {
        const view = renderInboxProcessor();
        fireEvent.click(view.getByRole('button', { name: /process\.btn/i }));
        fireEvent.click(view.getByText('process.refineNext'));
        fireEvent.click(view.getByText('process.yesActionable'));
        fireEvent.click(view.getByText('process.moreThanOneStepNo'));
        fireEvent.click(view.getByText('process.takesLonger'));
        fireEvent.click(view.getByText('process.delegate'));
        fireEvent.change(view.getByPlaceholderText('process.delegateWhoPlaceholder'), { target: { value: 'Alex' } });
        fireEvent.change(view.getByLabelText('process.delegateFollowUpLabel'), { target: { value: '2027-03-23' } });
        fireEvent.click(view.getByLabelText('common.back'));
        fireEvent.click(view.getByText('process.delegate'));

        expect(view.getByPlaceholderText('process.delegateWhoPlaceholder')).toHaveValue('Alex');
        expect(view.getByLabelText('process.delegateFollowUpLabel')).not.toHaveValue('');
    });

    it('offers AI clarify in the guided refine step when AI is on (#1022)', () => {
        const { getByRole } = renderInboxProcessor({
            settings: { ai: { enabled: true, provider: 'openai' } },
        });

        fireEvent.click(getByRole('button', { name: /process\.btn/i }));

        expect(getByRole('button', { name: 'taskEdit.aiClarify' })).toBeInTheDocument();
    });

    it('applies only the suggested area to the guided Inbox draft until the normal next action', async () => {
        clarifyTask.mockResolvedValueOnce({
            question: 'What needs to launch?',
            options: [],
            suggestedAction: { title: 'Launch the website', areaId: workArea.id },
        });
        const { findByRole, getByRole, updateTask } = renderInboxProcessor({
            settings: {
                ai: { enabled: true, provider: 'openai-compatible', baseUrl: 'http://localhost:11434/v1' },
                gtd: { inboxProcessing: { projectFirst: true } },
            },
            areas: [workArea, { ...homeArea, deletedAt: nowIso }],
        });

        fireEvent.click(getByRole('button', { name: /process\.btn/i }));
        fireEvent.click(getByRole('button', { name: 'taskEdit.aiClarify' }));
        fireEvent.click(await findByRole('button', { name: 'taskEdit.areaLabel: Work' }));

        expect(clarifyTask).toHaveBeenLastCalledWith(expect.objectContaining({ areas: [{ id: workArea.id, name: 'Work' }] }));
        expect(getByRole('button', { name: 'Work' })).toBeInTheDocument();
        expect(getByRole('button', { name: 'ai.applySuggestion' })).toBeInTheDocument();
        expect(updateTask).not.toHaveBeenCalled();

        fireEvent.click(getByRole('button', { name: 'process.refineNext' }));
        fireEvent.click(getByRole('button', { name: 'process.doneIt' }));
        await waitFor(() => expect(updateTask).toHaveBeenCalledWith(inboxTask.id, expect.objectContaining({
            areaId: workArea.id,
            title: inboxTask.title,
        })));
    });

    it('keeps a delayed Inbox area suggestion invalid after the user chooses an area and clears it', async () => {
        let finishClarify: (response: ClarifyResponse) => void = () => {};
        clarifyTask.mockImplementationOnce(() => new Promise<ClarifyResponse>((resolve) => { finishClarify = resolve; }));
        const { findByText, getByRole, queryByRole } = renderInboxProcessor({
            settings: {
                ai: { enabled: true, provider: 'openai-compatible', baseUrl: 'http://localhost:11434/v1' },
                gtd: { inboxProcessing: { projectFirst: true } },
            },
            areas: [workArea, homeArea],
        });

        fireEvent.click(getByRole('button', { name: /process\.btn/i }));
        fireEvent.click(getByRole('button', { name: 'taskEdit.aiClarify' }));
        await waitFor(() => expect(clarifyTask).toHaveBeenLastCalledWith(expect.objectContaining({ areas: [
            { id: workArea.id, name: 'Work' }, { id: homeArea.id, name: 'Home' },
        ] })));

        fireEvent.click(getByRole('button', { name: 'projects.noArea' }));
        fireEvent.click(getByRole('option', { name: 'Home' }));
        fireEvent.click(getByRole('button', { name: 'Home' }));
        fireEvent.click(getByRole('option', { name: 'projects.noArea' }));
        await act(async () => finishClarify({
            question: 'What is launching?',
            options: [],
            suggestedAction: { title: 'Set the date', areaId: workArea.id },
        }));

        expect(await findByText('What is launching?')).toBeInTheDocument();
        expect(queryByRole('button', { name: 'taskEdit.areaLabel: Work' })).not.toBeInTheDocument();
        expect(getByRole('button', { name: 'projects.noArea' })).toBeInTheDocument();
    });

    it('hides and excludes Area suggestions in Refine while an Inbox project conversion is selected', async () => {
        const initialSuggestion: ClarifyResponse = {
            question: 'What needs to launch?',
            options: [],
            suggestedAction: { title: 'Launch the website', areaId: workArea.id },
        };
        clarifyTask.mockResolvedValueOnce(initialSuggestion)
            .mockResolvedValueOnce({ ...initialSuggestion, question: 'Which project is this?' });
        const { findByRole, findByText, getByRole, queryByRole } = renderInboxProcessor({
            settings: { ai: { enabled: true, provider: 'openai-compatible', baseUrl: 'http://localhost:11434/v1' } },
            areas: [workArea],
        });

        fireEvent.click(getByRole('button', { name: /process\.btn/i }));
        fireEvent.click(getByRole('button', { name: 'taskEdit.aiClarify' }));
        expect(await findByRole('button', { name: 'taskEdit.areaLabel: Work' })).toBeInTheDocument();

        fireEvent.click(getByRole('button', { name: 'process.refineNext' }));
        fireEvent.click(getByRole('button', { name: 'process.yesActionable' }));
        fireEvent.click(getByRole('button', { name: 'process.moreThanOneStepYes' }));
        fireEvent.click(getByRole('button', { name: 'common.back' }));
        fireEvent.click(getByRole('button', { name: 'common.back' }));
        fireEvent.click(getByRole('button', { name: 'common.back' }));

        expect(queryByRole('button', { name: 'taskEdit.areaLabel: Work' })).not.toBeInTheDocument();
        fireEvent.click(getByRole('button', { name: 'taskEdit.aiClarify' }));
        expect(await findByText('Which project is this?')).toBeInTheDocument();
        expect(clarifyTask.mock.lastCall?.[0]).not.toHaveProperty('areas');
        expect(queryByRole('button', { name: 'taskEdit.areaLabel: Work' })).not.toBeInTheDocument();
    });

    it('does not show a delayed AI clarify response on the next inbox task', async () => {
        let resolveClarify!: (response: ClarifyResponse) => void;
        const delayedResponse = new Promise<ClarifyResponse>((resolve) => {
            resolveClarify = resolve;
        });
        clarifyTask.mockReturnValueOnce(delayedResponse);
        const { getByRole, getByText, queryByText } = renderInboxProcessor({
            settings: {
                ai: {
                    enabled: true,
                    provider: 'openai-compatible',
                    baseUrl: 'http://localhost:11434/v1',
                },
            },
            tasks: [inboxTask, inboxTaskTwo],
        });

        fireEvent.click(getByRole('button', { name: /process\.btn/i }));
        fireEvent.click(getByRole('button', { name: 'taskEdit.aiClarify' }));
        await waitFor(() => {
            expect(clarifyTask).toHaveBeenCalledWith(expect.objectContaining({ title: 'Plan launch' }));
        });

        fireEvent.click(getByRole('button', { name: 'inbox.skip' }));
        await waitFor(() => {
            expect(getByText('Follow up with Casey')).toBeInTheDocument();
        });

        await act(async () => {
            resolveClarify({
                question: 'Which launch?',
                options: [{ label: 'Launch website', action: 'Launch website' }],
            });
            await delayedResponse;
        });

        expect(queryByText('Which launch?')).not.toBeInTheDocument();
        expect(queryByText('Launch website')).not.toBeInTheDocument();
    });

    it('leaves the refine step free of AI actions when AI is off', () => {
        const { getByRole, queryByRole } = renderInboxProcessor();

        fireEvent.click(getByRole('button', { name: /process\.btn/i }));

        expect(queryByRole('button', { name: 'taskEdit.aiClarify' })).not.toBeInTheDocument();
    });
});
