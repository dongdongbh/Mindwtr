import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import { act, cleanup, fireEvent, render as renderWithoutLanguage, waitFor, within } from '@testing-library/react';
import { createTaskDraft, setTaskDraftField, taskDraftToUpdatePatch, useTaskStore, type Task, type TaskDraft } from '@mindwtr/core';

import {
    TaskItemFieldRenderer,
    type TaskEditorEnv,
    type TaskEditorOptionLists,
} from './TaskItemFieldRenderer';
import { LanguageProvider } from '../../contexts/language-context';
import { holdSyncSave } from '../../test/hold-sync-save';

const render = (element: ReactElement) => renderWithoutLanguage(element, { wrapper: LanguageProvider });

const audioMocks = vi.hoisted(() => ({
    startAudioCapture: vi.fn(),
    processAudioCapture: vi.fn(),
    resolveSpeechCapture: vi.fn(async () => ({ ready: true, config: {} })),
    remove: vi.fn(async () => undefined),
}));
const logMocks = vi.hoisted(() => ({
    logInfo: vi.fn(async () => null),
}));
const coreMocks = vi.hoisted(() => ({
    flushPendingSave: vi.fn(async () => undefined),
}));

vi.mock('@mindwtr/core', async (importOriginal) => ({
    ...await importOriginal<typeof import('@mindwtr/core')>(),
    flushPendingSave: coreMocks.flushPendingSave,
}));

vi.mock('../../lib/audio-capture', () => ({
    startAudioCapture: audioMocks.startAudioCapture,
}));
vi.mock('../../lib/speech-to-text', () => ({
    processAudioCapture: audioMocks.processAudioCapture,
    resolveSpeechCapture: audioMocks.resolveSpeechCapture,
}));
vi.mock('@tauri-apps/plugin-fs', () => ({
    remove: audioMocks.remove,
}));
vi.mock('../../lib/app-log', async (importOriginal) => ({
    ...await importOriginal<typeof import('../../lib/app-log')>(),
    logInfo: logMocks.logInfo,
}));

const baseTask: Task = {
    id: 'task-1',
    title: 'Test task',
    status: 'inbox',
    tags: [],
    contexts: [],
    createdAt: '2026-04-13T00:00:00.000Z',
    updatedAt: '2026-04-13T00:00:00.000Z',
};

const t = (key: string) => {
    const labels: Record<string, string> = {
        'common.clear': 'Clear',
        'common.none': 'None',
        'nav.calendar': 'Calendar',
        'calendar.prevMonth': 'Previous month',
        'calendar.nextMonth': 'Next month',
        'task.aria.status': 'Task status',
        'taskEdit.startDateLabel': 'Start Date',
        'taskEdit.dueDateLabel': 'Due Date',
        'taskEdit.reviewDateLabel': 'Review Date',
        'taskEdit.dateOnly': 'Date only',
        'taskEdit.startModeLabel': 'Start mode',
        'taskEdit.startModeAbsolute': 'Absolute',
        'taskEdit.startModeRelative': 'Relative',
        'taskEdit.relativeStartAmount': 'Start lead time',
        'taskEdit.relativeStartUnit': 'Start lead time unit',
        'taskEdit.relativeStartMinutes': 'minutes before due',
        'taskEdit.relativeStartHours': 'hours before due',
        'taskEdit.relativeStartDays': 'days before due',
        'taskEdit.relativeStartWeeks': 'weeks before due',
        'taskEdit.statusLabel': 'Status',
        'taskEdit.priorityLabel': 'Priority',
        'taskEdit.energyLevel': 'Energy Level',
        'taskEdit.contextsLabel': 'Contexts',
        'taskEdit.contextsPlaceholder': 'Add contexts',
        'taskEdit.tagsLabel': 'Tags',
        'taskEdit.tagsPlaceholder': 'Add tags',
        'taskEdit.assignedTo': 'Assigned to',
        'taskEdit.assignedToPlaceholder': 'Delegate to...',
        'people.new': 'New Person',
        'task.aria.startDate': 'Start date',
        'task.aria.startTime': 'Start time',
        'task.aria.dueDate': 'Due date',
        'task.aria.dueTime': 'Due time',
        'task.aria.reviewDate': 'Review date',
        'task.aria.reviewTime': 'Review time',
        'task.aria.contexts': 'Contexts',
        'task.aria.tags': 'Tags',
        'task.aria.description': 'Description',
        'task.aria.location': 'Location',
        'task.aria.recurrence': 'Recurrence',
        'task.dateIssue.startAfterDue': 'Starts after due date',
        'taskEdit.descriptionLabel': 'Description',
        'taskEdit.descriptionPlaceholder': 'Add notes...',
        'taskEdit.locationLabel': 'Location',
        'taskEdit.locationPlaceholder': 'Add location',
        'taskEdit.recurrenceLabel': 'Recurrence',
        'taskEdit.repeatReminderLabel': 'Repeat reminder',
        'taskEdit.repeatReminderOff': 'Off',
        'taskEdit.repeatReminderEveryMinutes': 'Every {count} min',
        'taskEdit.repeatReminderMinutesShort': '{count} min',
        'taskEdit.remindersSummaryOn': 'Reminders on',
        'taskEdit.suppressMindwtrReminders': 'Skip reminders',
        'taskEdit.suppressMindwtrRemindersHint': 'Skip start and due reminders for this task.',
        'taskEdit.suppressMindwtrRemindersViewValue': 'Start/due reminders: Skip',
        'taskEdit.checklist': 'Checklist',
        'taskEdit.tab.list': 'List',
        'attachments.title': 'Attachments',
        'recurrence.none': 'None',
        'recurrence.daily': 'Daily',
        'recurrence.weekly': 'Weekly',
        'recurrence.monthly': 'Monthly',
        'recurrence.yearly': 'Yearly',
        'recurrence.repeatEvery': 'Repeat every',
        'recurrence.repeatOn': 'Repeat on',
        'recurrence.onLabel': 'On',
        'recurrence.summaryOnDays': 'on {{days}}',
        'recurrence.onDayOfMonth': 'Day {day}',
        'recurrence.dayUnit': 'day(s)',
        'recurrence.weekUnit': 'week(s)',
        'recurrence.monthUnit': 'month(s)',
        'recurrence.afterCompletion': 'Repeat after completion',
        'recurrence.afterCompletionShort': 'after completion',
        'recurrence.showFutureInCalendar': 'Show future occurrences in Calendar',
        'recurrence.showFutureInCalendarHint': 'Planning-only preview.',
        'recurrence.nextCalendarPreview': 'Next',
        'recurrence.yearUnit': 'year(s)',
        'recurrence.endsLabel': 'Ends',
        'recurrence.endsNever': 'Never',
        'recurrence.endsOnDate': 'On date',
        'recurrence.endsAfterCount': 'After',
        'recurrence.occurrenceUnit': 'occurrence(s)',
        'recurrence.monthlyOnDay': 'Monthly on same day',
        'recurrence.custom': 'Custom...',
        'recurrence.onlyInMonths': 'Only in these months',
        'recurrence.summaryOnlyInMonths': 'Only in {{months}}',
        'recurrence.lastMonthHint': 'Choose another month before removing this one.',
        'status.inbox': 'Inbox',
        'status.next': 'Next',
        'status.waiting': 'Waiting',
        'status.someday': 'Someday',
        'status.reference': 'Reference',
        'status.done': 'Done',
        'status.archived': 'Archived',
        'priority.low': 'Low',
        'priority.medium': 'Medium',
        'priority.high': 'High',
        'priority.urgent': 'Urgent',
        'energyLevel.low': 'Low energy',
        'energyLevel.medium': 'Medium energy',
        'energyLevel.high': 'High energy',
        'markdown.preview': 'Preview',
        'markdown.edit': 'Edit',
        'markdown.expand': 'Expand',
        'taskEdit.timeSpentLabel': 'Time Spent',
    };
    return labels[key] ?? key;
};

const baseEnv: TaskEditorEnv = {
    t,
    language: 'en',
    dateFormatSetting: 'system',
    nativeDateInputLocale: 'en-US',
    defaultScheduleTime: '',
    timeSpentEnabled: true,
    showObsidianNoteAttachment: true,
};

const baseOptions: TaskEditorOptionLists = {
    allContextOptions: [],
    allTagOptions: [],
    popularContextOptions: [],
    popularTagOptions: [],
    assignedToOptions: [],
};

type RendererProps = Parameters<typeof TaskItemFieldRenderer>[0];

type FixtureOverrides = {
    task?: Task;
    draft?: Partial<TaskDraft>;
    env?: Partial<TaskEditorEnv>;
    options?: Partial<TaskEditorOptionLists>;
    showDescriptionPreview?: boolean;
    descriptionPreview?: Partial<RendererProps['descriptionPreview']>;
    attachments?: Partial<RendererProps['attachments']>;
    actions?: Partial<RendererProps['actions']>;
    setField?: RendererProps['setField'];
};

const createProps = (overrides: FixtureOverrides = {}): Omit<RendererProps, 'fieldId'> => {
    const task = overrides.task ?? baseTask;
    return {
        task,
        draft: { ...createTaskDraft(task), ...overrides.draft },
        setField: overrides.setField ?? vi.fn(),
        monthlyRecurrence: { pattern: 'date', interval: 1 },
        descriptionPreview: {
            visible: overrides.showDescriptionPreview ?? false,
            toggle: vi.fn(),
            editSource: vi.fn(),
            ...overrides.descriptionPreview,
        },
        env: { ...baseEnv, ...overrides.env },
        options: { ...baseOptions, ...overrides.options },
        attachments: {
            attachmentError: null,
            visibleEditAttachments: [],
            addFileAttachment: vi.fn(),
            addDroppedFileAttachments: vi.fn(async () => []),
            addLinkAttachment: vi.fn(),
            addFolderLinkAttachment: vi.fn(),
            addObsidianNoteAttachment: vi.fn(),
            editLinkAttachment: vi.fn(),
            appendRetainedAttachment: vi.fn(),
            openAttachment: vi.fn(),
            removeAttachment: vi.fn(),
            ...overrides.attachments,
        },
        actions: {
            openCustomRecurrence: vi.fn(),
            createAssignedToPerson: vi.fn(),
            resetTaskChecklist: vi.fn(),
            ...overrides.actions,
        },
    };
};


function DraftFieldHarness({
    fieldId,
    initialDraft = {},
    options = {},
    attachments = {},
}: {
    fieldId: RendererProps['fieldId'];
    initialDraft?: Partial<TaskDraft>;
    options?: Partial<TaskEditorOptionLists>;
    attachments?: Partial<RendererProps['attachments']>;
}) {
    const [draft, setDraft] = useState<TaskDraft>(() => ({ ...createTaskDraft(baseTask), ...initialDraft }));

    return (
        <TaskItemFieldRenderer
            fieldId={fieldId}
            {...createProps({ options, attachments })}
            draft={draft}
            setField={(field, value) => setDraft((current) => setTaskDraftField(current, field, value))}
        />
    );
}

function DescriptionHarness() {
    return <DraftFieldHarness fieldId="description" />;
}

function DescriptionPreviewHarness() {
    const [showDescriptionPreview, setShowDescriptionPreview] = useState(true);

    return (
        <TaskItemFieldRenderer
            fieldId="description"
            {...createProps({
                draft: { description: '**Project notes**' },
                showDescriptionPreview,
                descriptionPreview: {
                    editSource: () => setShowDescriptionPreview(false),
                },
            })}
        />
    );
}

function ContextAutocompleteHarness({
    initialValue = '',
    allContextOptions = ['@computer', '@phone'],
    popularContextOptions = [],
}: {
    initialValue?: string;
    allContextOptions?: string[];
    popularContextOptions?: string[];
} = {}) {
    return (
        <DraftFieldHarness
            fieldId="contexts"
            initialDraft={{ contexts: initialValue }}
            options={{ allContextOptions, popularContextOptions }}
        />
    );
}

function TagAutocompleteHarness() {
    return (
        <DraftFieldHarness
            fieldId="tags"
            options={{ allTagOptions: ['#music', '#mindwtr'], popularTagOptions: [] }}
        />
    );
}

const selectTextareaRange = (textarea: HTMLTextAreaElement, start: number, end: number) => {
    fireEvent.focus(textarea);
    textarea.setSelectionRange(start, end);
};

function AssignedToAutocompleteHarness() {
    return (
        <DraftFieldHarness
            fieldId="assignedTo"
            options={{ assignedToOptions: ['Alex', 'Jordan'] }}
        />
    );
}


describe('TaskItemFieldRenderer description dictation', () => {
    const initialTaskState = useTaskStore.getState();

    afterEach(() => {
        cleanup();
        vi.clearAllMocks();
        audioMocks.resolveSpeechCapture.mockResolvedValue({ ready: true, config: {} });
        act(() => {
            useTaskStore.setState(initialTaskState, true);
        });
    });

    const seedStore = (
        task: Task,
        updateTask: (taskId: string, updates: Partial<Task>) => unknown,
    ) => {
        act(() => {
            useTaskStore.setState((state) => ({
                ...state,
                tasks: [task],
                _allTasks: [task],
                _tasksById: new Map([[task.id, task]]),
                updateTask,
            }) as never);
        });
    };

    const dictate = async (overrides: FixtureOverrides = {}) => {
        const capture = {
            path: '/data/audio-captures/mindwtr-audio-20260918T101112-uuid.wav',
            name: 'mindwtr-audio-20260918T101112-uuid.wav',
            mimeType: 'audio/wav' as const,
            size: 64,
            bytes: async () => new Uint8Array([1, 2, 3]),
        };
        audioMocks.startAudioCapture.mockResolvedValue({
            backend: 'native',
            stop: async () => capture,
            cancel: async () => undefined,
        });
        const { getByRole } = render(
            <LanguageProvider>
                <TaskItemFieldRenderer fieldId="description" {...createProps(overrides)} />
            </LanguageProvider>
        );

        await act(async () => {
            fireEvent.click(getByRole('button', { name: 'Dictate description' }));
        });
        await act(async () => {
            fireEvent.click(getByRole('button', { name: 'Stop dictation' }));
        });
        return { capture, getByRole };
    };

    it('keeps the recording as an attachment when transcription fails', async () => {
        audioMocks.processAudioCapture.mockRejectedValue(new Error('Whisper model not found'));
        const updateTask = vi.fn(async () => ({ success: true }));
        const appendRetainedAttachment = vi.fn();
        seedStore(baseTask, updateTask);

        const { capture } = await dictate({ attachments: { appendRetainedAttachment } });

        await waitFor(() => expect(updateTask).toHaveBeenCalled());
        expect(updateTask).toHaveBeenCalledWith(baseTask.id, expect.objectContaining({
            attachments: [expect.objectContaining({
                kind: 'file',
                mimeType: 'audio/wav',
                uri: capture.path,
            })],
        }));
        expect(appendRetainedAttachment).toHaveBeenCalledWith(
            expect.objectContaining({ uri: capture.path }),
            [],
        );
        expect(logMocks.logInfo).toHaveBeenCalledWith('Dictation audio retained after task save completed', {
            scope: 'audio',
            extra: { releaseCheck: 'v1.3.2/dictation-audio-retained' },
        });
        expect(coreMocks.flushPendingSave.mock.invocationCallOrder[0])
            .toBeLessThan(logMocks.logInfo.mock.invocationCallOrder[0]);
        expect(audioMocks.remove).not.toHaveBeenCalled();
    });

    it('keeps the recording in the draft when the immediate task update is rejected', async () => {
        audioMocks.processAudioCapture.mockRejectedValue(new Error('Whisper model not found'));
        const updateTask = vi.fn(async () => ({ success: false, error: 'Store rejected update' }));
        const appendRetainedAttachment = vi.fn();
        seedStore(baseTask, updateTask);

        const { capture } = await dictate({ attachments: { appendRetainedAttachment } });

        await waitFor(() => expect(updateTask).toHaveBeenCalled());
        expect(appendRetainedAttachment).toHaveBeenCalledWith(
            expect.objectContaining({ uri: capture.path }),
            [],
        );
        expect(coreMocks.flushPendingSave).not.toHaveBeenCalled();
        expect(logMocks.logInfo).not.toHaveBeenCalled();
        expect(audioMocks.remove).not.toHaveBeenCalledWith(capture.path);
    });

    it('removes the recording once the transcript reached the description', async () => {
        audioMocks.processAudioCapture.mockResolvedValue({ transcript: 'Buy milk' });
        const updateTask = vi.fn(async () => ({ success: true }));
        seedStore(baseTask, updateTask);

        const { capture } = await dictate();

        await waitFor(() => expect(audioMocks.remove).toHaveBeenCalledWith(capture.path));
        expect(updateTask).not.toHaveBeenCalled();
    });


    it('never pins the capture file name', async () => {
        audioMocks.processAudioCapture.mockResolvedValue({ transcript: 'Buy milk' });
        seedStore(baseTask, vi.fn(async () => ({ success: true })));

        await dictate();

        expect(audioMocks.startAudioCapture).toHaveBeenCalledTimes(1);
        const options = audioMocks.startAudioCapture.mock.calls[0]?.[0] as
            { defaultName?: unknown } | undefined;
        expect(options?.defaultName).toBeUndefined();
    });


    it('appends to the attachment list the store holds at write time', async () => {
        audioMocks.processAudioCapture.mockRejectedValue(new Error('Whisper model not found'));
        const updateTask = vi.fn(async () => ({ success: true }));
        seedStore(baseTask, updateTask);

        const started = dictate();
        const laterAttachment = {
            id: 'landed-while-transcribing',
            kind: 'file' as const,
            title: 'Spec',
            uri: '/data/attachments/landed-while-transcribing.pdf',
            createdAt: '2026-09-18T00:00:00.000Z',
            updatedAt: '2026-09-18T00:00:00.000Z',
        };
        seedStore({ ...baseTask, attachments: [laterAttachment] }, updateTask);
        const { capture } = await started;

        await waitFor(() => expect(updateTask).toHaveBeenCalled());
        expect(updateTask).toHaveBeenCalledWith(baseTask.id, {
            attachments: [
                laterAttachment,
                expect.objectContaining({ uri: capture.path }),
            ],
        });
    });

    it('appends the kept recording to the attachments a sync save published while the write waited', async () => {
        audioMocks.processAudioCapture.mockRejectedValue(new Error('Whisper model not found'));
        const file = (id: string) => ({
            id, kind: 'file' as const, title: id, uri: `/data/attachments/${id}.pdf`,
            createdAt: '2026-09-18T00:00:00.000Z', updatedAt: '2026-09-18T00:00:00.000Z',
        });
        const stored: Task = { ...baseTask, rev: 1, attachments: [file('A')] };
        act(() => useTaskStore.setState({ _allTasks: [stored], tasks: [stored] }));

        const finish = holdSyncSave(() => useTaskStore.setState({ _allTasks: [{ ...stored, rev: 3, attachments: [file('A'), file('B')] }] }));
        const { capture } = await dictate({ task: stored });
        await act(finish);

        await waitFor(() => expect(useTaskStore.getState()._tasksById.get(stored.id)?.attachments?.map((item) => item.uri))
            .toEqual(['/data/attachments/A.pdf', '/data/attachments/B.pdf', capture.path]));
    });

    it('stays in the transcribing state until the kept attachment is written', async () => {
        audioMocks.processAudioCapture.mockRejectedValue(new Error('Whisper model not found'));
        let releaseWrite!: () => void;
        const written = new Promise<void>((resolve) => { releaseWrite = resolve; });
        const updateTask = vi.fn(async () => {
            await written;
            return { success: true };
        });
        seedStore(baseTask, updateTask);

        const { getByRole } = await dictate();

        await waitFor(() => expect(updateTask).toHaveBeenCalled());
        expect(getByRole('button', { name: 'Dictate description' })).toBeDisabled();

        await act(async () => {
            releaseWrite();
            await written;
        });
        await waitFor(() => (
            expect(getByRole('button', { name: 'Dictate description' })).not.toBeDisabled()
        ));
    });
});

describe('TaskItemFieldRenderer date clear buttons', () => {
    afterEach(() => {
        cleanup();
    });

    it('edits the location field through the configurable renderer', () => {
        const setField = vi.fn();

        const { getByLabelText } = render(
            <TaskItemFieldRenderer
                fieldId="location"
                {...createProps({ draft: { location: 'Office' }, setField })}
            />
        );

        const input = getByLabelText('Location');
        expect(input).toHaveValue('Office');

        fireEvent.change(input, { target: { value: 'Home' } });

        expect(setField).toHaveBeenCalledWith('location', 'Home');
    });

    it.each([
        ['dueDate' as const, 'Due Date'],
        ['status' as const, 'Status'],
        ['description' as const, 'Description'],
        ['recurrence' as const, 'Recurrence'],
        ['attachments' as const, 'Attachments'],
        ['checklist' as const, 'Checklist'],
        ['location' as const, 'Location'],
    ])('uses stronger weight for the %s field label without changing label size', (fieldId, label) => {
        const { getByText } = render(
            <TaskItemFieldRenderer
                fieldId={fieldId}
                {...createProps(fieldId === 'description' ? { draft: { description: 'Notes' }, showDescriptionPreview: true } : {})}
            />
        );

        expect(getByText(label)).toHaveClass('text-xs', 'font-semibold');
        expect(getByText(label)).not.toHaveClass('font-medium');
    });

    it('offers recurrence reset only for ordinary recurring checklists and edits only the preference', () => {
        const setField = vi.fn();
        const task: Task = { ...baseTask, recurrence: { rule: 'weekly' },
            checklist: [{ id: 'a', title: 'First', isCompleted: true }] };
        const props = createProps({ task, draft: { recurrence: 'weekly', preserveChecklistOnRepeat: false }, setField });
        const view = render(<TaskItemFieldRenderer fieldId="checklist" {...props} />);
        const toggle = view.getByRole('checkbox', { name: 'taskEdit.resetChecklistOnRepeat' });
        expect(toggle).toBeChecked();
        fireEvent.click(toggle);
        expect(setField).toHaveBeenCalledWith('preserveChecklistOnRepeat', true);
        expect(task.checklist![0].isCompleted).toBe(true);
        view.rerender(<TaskItemFieldRenderer fieldId="checklist" {...props} task={{ ...task, taskMode: 'list' }} />);
        expect(view.queryByRole('checkbox', { name: 'taskEdit.resetChecklistOnRepeat' })).toBeNull();
        view.rerender(<TaskItemFieldRenderer fieldId="checklist" {...createProps({ task, draft: { recurrence: '' } })} />);
        expect(view.queryByRole('checkbox', { name: 'taskEdit.resetChecklistOnRepeat' })).toBeNull();
    });

    it('uses the effective draft status to label a retained reference checklist List, with checkboxes and Reset (#1416)', () => {
        const task: Task = {
            ...baseTask,
            status: 'next',
            checklist: [{ id: 'item-1', title: 'Retained item', isCompleted: true }],
        };
        const { getByText, queryByRole, queryByText } = render(
            <TaskItemFieldRenderer
                fieldId="checklist"
                {...createProps({ task, draft: { status: 'reference' } })}
            />
        );

        expect(getByText('List')).toBeInTheDocument();
        expect(queryByRole('button', { name: 'List 1' })).toBeInTheDocument();
        expect(queryByText('taskEdit.resetChecklist')).toBeInTheDocument();
    });

    it('shows a date-coherence note on conflicting start and due date fields', () => {
        const props = createProps({
            draft: {
                startTime: '2026-04-25',
                dueDate: '2026-04-24',
            },
        });

        const { getByText, rerender } = render(
            <TaskItemFieldRenderer
                fieldId="startTime"
                {...props}
            />
        );

        expect(getByText('Starts after due date')).toBeInTheDocument();

        rerender(
            <TaskItemFieldRenderer
                fieldId="dueDate"
                {...props}
            />
        );

        expect(getByText('Starts after due date')).toBeInTheDocument();
    });

    it.each([
        {
            fieldId: 'startTime' as const,
            draftValue: { startTime: '2026-04-18T09:30' },
            clearLabel: 'Clear Start Date',
            draftKey: 'startTime' as const,
        },
        {
            fieldId: 'dueDate' as const,
            draftValue: { dueDate: '2026-04-19T11:45' },
            clearLabel: 'Clear Due Date',
            draftKey: 'dueDate' as const,
        },
        {
            fieldId: 'reviewAt' as const,
            draftValue: { reviewAt: '2026-04-20T14:15' },
            clearLabel: 'Clear Review Date',
            draftKey: 'reviewAt' as const,
        },
    ])('clears $fieldId when the clear button is clicked', ({ fieldId, draftValue, clearLabel, draftKey }) => {
        const setField = vi.fn();

        const { getByRole } = render(
            <TaskItemFieldRenderer
                fieldId={fieldId}
                {...createProps({ draft: draftValue, setField })}
            />
        );

        fireEvent.click(getByRole('button', { name: clearLabel }));

        expect(setField).toHaveBeenCalledWith(draftKey, '');
    });

    it('offers the start-mode toggle on a due date alone, before any start value exists', () => {
        const setField = vi.fn();
        const { getByRole } = render(
            <TaskItemFieldRenderer
                fieldId="startTime"
                {...createProps({ draft: { dueDate: '2026-04-19T11:45', startTime: '' }, setField })}
            />
        );


        fireEvent.click(getByRole('button', { name: 'Relative' }));

        expect(setField).toHaveBeenCalledWith('relativeStartOffset', { amount: -3, unit: 'day' });
    });

    it('hides the clear button when the date field is empty', () => {
        const { queryByRole } = render(
            <TaskItemFieldRenderer
                fieldId="dueDate"
                {...createProps()}
            />
        );

        expect(queryByRole('button', { name: 'Clear Due Date' })).toBeNull();
    });

    it.each([
        {
            fieldId: 'startTime' as const,
            draftValue: { startTime: '2026-04-18T09:30' },
            dateOnlyLabel: 'Date only: Start Date',
            draftKey: 'startTime' as const,
            expected: '2026-04-18',
        },
        {
            fieldId: 'dueDate' as const,
            draftValue: { dueDate: '2026-04-19T11:45' },
            dateOnlyLabel: 'Date only: Due Date',
            draftKey: 'dueDate' as const,
            expected: '2026-04-19',
        },
        {
            fieldId: 'reviewAt' as const,
            draftValue: { reviewAt: '2026-04-20T14:15' },
            dateOnlyLabel: 'Date only: Review Date',
            draftKey: 'reviewAt' as const,
            expected: '2026-04-20',
        },
    ])('strips the time from $fieldId when the date-only button is clicked', ({ fieldId, draftValue, dateOnlyLabel, draftKey, expected }) => {
        const setField = vi.fn();

        const { getByRole } = render(
            <TaskItemFieldRenderer
                fieldId={fieldId}
                {...createProps({ draft: draftValue, setField })}
            />
        );

        fireEvent.click(getByRole('button', { name: dateOnlyLabel }));

        expect(setField).toHaveBeenCalledWith(draftKey, expected);
    });

    it('hides the date-only button when the due date has no time component', () => {
        const { queryByRole } = render(
            <TaskItemFieldRenderer
                fieldId="dueDate"
                {...createProps({ draft: { dueDate: '2026-04-19' } })}
            />
        );

        expect(queryByRole('button', { name: 'Date only: Due Date' })).toBeNull();
    });

    it('collapses both due-date reminder controls behind one summary line until it is opened', () => {
        const setField = vi.fn();

        const { getByRole, queryByRole } = render(
            <TaskItemFieldRenderer
                fieldId="dueDate"
                {...createProps({ draft: { dueDate: '2026-04-19T11:45' }, setField })}
            />
        );


        expect(queryByRole('combobox', { name: 'Start/due reminders' })).toBeNull();
        expect(queryByRole('group', { name: 'Repeat reminder' })).toBeNull();
        const summaryRow = getByRole('button', { name: 'Start/due reminders: Send · Repeat reminder: Off' });
        expect(summaryRow).toHaveAttribute('aria-expanded', 'false');

        fireEvent.click(summaryRow);

        expect(summaryRow).toHaveAttribute('aria-expanded', 'true');
        expect(queryByRole('combobox', { name: 'Start/due reminders' })).not.toBeNull();
        fireEvent.click(getByRole('button', { name: '10 min' }));

        expect(setField).toHaveBeenCalledWith('repeatReminderMinutes', 10);
    });

    it('surfaces a non-default repeat interval in the collapsed reminder summary', () => {
        const { getByRole } = render(
            <TaskItemFieldRenderer
                fieldId="dueDate"
                {...createProps({ draft: { dueDate: '2026-04-19T11:45', repeatReminderMinutes: 10 } })}
            />
        );

        expect(getByRole('button', { name: 'Start/due reminders: Send · Repeat reminder: Every 10 min' })).toHaveAttribute('aria-expanded', 'false');
    });

    it('leaves the summary at rest when a stored repeat interval is out of reach', () => {


        const { getByRole } = render(
            <TaskItemFieldRenderer
                fieldId="dueDate"
                {...createProps({
                    draft: { startTime: '2026-04-19T09:30', dueDate: '2026-04-19', repeatReminderMinutes: 10, reminderPolicy: 'inherit' },
                })}
            />
        );

        const summaryRow = getByRole('button', { name: 'Start/due reminders: Use default (Send)' });
        expect(summaryRow.className).not.toContain('border-primary/60');
    });

    it('says reminders are skipped in the collapsed summary when they are suppressed', () => {
        const { getByRole, queryByRole } = render(
            <TaskItemFieldRenderer
                fieldId="dueDate"
                {...createProps({ draft: { dueDate: '2026-04-19T11:45', suppressMindwtrReminders: true, reminderPolicy: 'skip' } })}
            />
        );

        expect(getByRole('button', { name: 'Start/due reminders: Skip' })).toBeInTheDocument();

        fireEvent.click(getByRole('button', { name: 'Start/due reminders: Skip' }));
        expect(queryByRole('group', { name: 'Repeat reminder' })).toBeNull();
    });

    it('applies the configured locale to date and deterministic time inputs', () => {
        const { getByLabelText } = render(
            <TaskItemFieldRenderer
                fieldId="dueDate"
                {...createProps({
                    draft: { dueDate: '2026-04-19T11:45' },
                    env: { nativeDateInputLocale: 'en-CA-u-hc-h23-fw-mon' },
                })}
            />
        );

        expect(getByLabelText('Due date')).toHaveAttribute('lang', 'en-CA-u-hc-h23-fw-mon');
        expect(getByLabelText('Due time')).toHaveAttribute('lang', 'en-CA-u-hc-h23-fw-mon');
    });

    it('gives the review date the same deterministic time input as start and due', () => {
        const setField = vi.fn();

        const { getByLabelText } = render(
            <TaskItemFieldRenderer
                fieldId="reviewAt"
                {...createProps({
                    draft: { reviewAt: '2026-04-19T11:45' },
                    env: { nativeDateInputLocale: 'en-CA-u-hc-h23-fw-mon' },
                    setField,
                })}
            />
        );

        const reviewTime = getByLabelText('Review time');
        expect(reviewTime).toHaveAttribute('type', 'text');
        expect(reviewTime).toHaveAttribute('lang', 'en-CA-u-hc-h23-fw-mon');
        expect(reviewTime).toHaveValue('11:45 AM');

        fireEvent.change(reviewTime, { target: { value: '08:30' } });
        expect(setField).toHaveBeenCalledWith('reviewAt', '2026-04-19T08:30');
    });

    it('applies the default schedule time when a due date is selected without an existing time', () => {
        const setField = vi.fn();

        const { getByLabelText } = render(
            <TaskItemFieldRenderer
                fieldId="dueDate"
                {...createProps({ env: { defaultScheduleTime: '09:00' }, setField })}
            />
        );

        fireEvent.change(getByLabelText('Due date'), { target: { value: '2026-04-19' } });

        expect(setField).toHaveBeenCalledWith('dueDate', '2026-04-19T09:00');
    });

    it.each([
        {
            dateFormatSetting: 'dmy',
            nativeDateInputLocale: 'en-GB-u-fw-mon',
            initialDisplay: '19/04/2026',
            nextDisplay: '20/04/2026',
            expectedDate: '2026-04-20',
        },
        {
            dateFormatSetting: 'mdy',
            nativeDateInputLocale: 'en-US-u-fw-sun',
            initialDisplay: '04/19/2026',
            nextDisplay: '04/20/2026',
            expectedDate: '2026-04-20',
        },
        {
            dateFormatSetting: 'ymd',
            nativeDateInputLocale: 'en-CA-u-fw-mon',
            initialDisplay: '2026-04-19',
            nextDisplay: '2026-04-20',
            expectedDate: '2026-04-20',
        },
    ])(
        'formats and parses date text using the $dateFormatSetting date format setting',
        ({ dateFormatSetting, nativeDateInputLocale, initialDisplay, nextDisplay, expectedDate }) => {
            const setField = vi.fn();

            const { getByLabelText } = render(
                <TaskItemFieldRenderer
                    fieldId="dueDate"
                    {...createProps({
                        draft: { dueDate: '2026-04-19' },
                        env: { dateFormatSetting, nativeDateInputLocale },
                        setField,
                    })}
                />
            );

            const input = getByLabelText('Due date') as HTMLInputElement;

            expect(input.value).toBe(initialDisplay);

            fireEvent.change(input, { target: { value: nextDisplay } });

            expect(setField).toHaveBeenCalledWith('dueDate', expectedDate);
        }
    );

    it.each([
        {
            fieldId: 'startTime' as const,
            draftValue: { startTime: '2026-04-18' },
            inputLabel: 'Start date',
            dialogLabel: 'Start Date Calendar',
        },
        {
            fieldId: 'dueDate' as const,
            draftValue: { dueDate: '2026-04-19' },
            inputLabel: 'Due date',
            dialogLabel: 'Due Date Calendar',
        },
        {
            fieldId: 'reviewAt' as const,
            draftValue: { reviewAt: '2026-04-20' },
            inputLabel: 'Review date',
            dialogLabel: 'Review Date Calendar',
        },
    ])('closes the $fieldId mini calendar when clicking outside', ({ fieldId, draftValue, dialogLabel }) => {
        const { getByRole, queryByRole } = render(
            <TaskItemFieldRenderer
                fieldId={fieldId}
                {...createProps({ draft: draftValue })}
            />
        );

        fireEvent.click(getByRole('button', { name: dialogLabel }));
        expect(getByRole('dialog', { name: dialogLabel })).toBeInTheDocument();

        fireEvent.mouseDown(document.body);

        expect(queryByRole('dialog', { name: dialogLabel })).not.toBeInTheDocument();
    });

    it('sets the date and closes the mini calendar when a day is selected', () => {
        const setField = vi.fn();

        const { getByRole, queryByRole } = render(
            <TaskItemFieldRenderer
                fieldId="dueDate"
                {...createProps({ draft: { dueDate: '2026-04-12' }, setField })}
            />
        );

        fireEvent.click(getByRole('button', { name: 'Due Date Calendar' }));
        const dialog = getByRole('dialog', { name: 'Due Date Calendar' });

        fireEvent.click(within(dialog).getByRole('button', { name: /April 19, 2026/i }));

        expect(setField).toHaveBeenCalledWith('dueDate', '2026-04-19');
        expect(queryByRole('dialog', { name: 'Due Date Calendar' })).not.toBeInTheDocument();
        expect(dialog).not.toBeInTheDocument();
    });

    it('does not render quick-date suggestions when the date input receives focus', () => {
        const { getByLabelText, queryByRole } = render(
            <TaskItemFieldRenderer
                fieldId="dueDate"
                {...createProps({ draft: { dueDate: '2026-04-12' } })}
            />
        );

        fireEvent.focus(getByLabelText('Due date'));


        expect(queryByRole('dialog', { name: 'Due Date Calendar' })).not.toBeInTheDocument();
        expect(queryByRole('button', { name: 'Today' })).not.toBeInTheDocument();
        expect(queryByRole('button', { name: 'Next month' })).not.toBeInTheDocument();
    });


    it('opens the calendar popover when the date input itself is clicked', () => {
        const { getByLabelText, getByRole, queryByRole } = render(
            <TaskItemFieldRenderer
                fieldId="dueDate"
                {...createProps({ draft: { dueDate: '2026-04-12' } })}
            />
        );

        expect(queryByRole('dialog', { name: 'Due Date Calendar' })).not.toBeInTheDocument();

        fireEvent.click(getByLabelText('Due date'));

        expect(getByRole('dialog', { name: 'Due Date Calendar' })).toBeInTheDocument();
    });

    it.each([
        ['startTime' as const, 'Start time', 'startTime' as const],
        ['dueDate' as const, 'Due time', 'dueDate' as const],
    ])('does not force the native picker when the $fieldId time input is clicked', (fieldId, label, draftKey) => {
        const setField = vi.fn();
        const { getByLabelText } = render(
            <TaskItemFieldRenderer
                fieldId={fieldId}
                {...createProps({
                    draft: { [draftKey]: '2026-04-18T09:30' },
                    setField,
                })}
            />
        );
        const input = getByLabelText(label) as HTMLInputElement;
        const showPicker = vi.fn();
        Object.defineProperty(input, 'showPicker', { configurable: true, value: showPicker });

        fireEvent.click(input);
        fireEvent.change(input, { target: { value: '10:15' } });

        expect(showPicker).not.toHaveBeenCalled();
        expect(setField).toHaveBeenCalledWith(draftKey, '2026-04-18T10:15');
    });


    it('accepts a Time Spent value that is not a multiple of five', () => {


        const { getByLabelText } = render(<DraftFieldHarness fieldId="timeEstimate" />);

        const input = getByLabelText('Time Spent') as HTMLInputElement;
        fireEvent.change(input, { target: { value: '7' } });
        expect(input.value).toBe('7');

        expect(input.validity.stepMismatch).toBe(false);
        expect(input.validity.valid).toBe(true);
    });

    it('shows the quick-date suggestions inside the calendar popover', () => {
        const { getByRole, queryByRole } = render(
            <TaskItemFieldRenderer
                fieldId="dueDate"
                {...createProps({ draft: { dueDate: '2026-04-12' } })}
            />
        );

        expect(queryByRole('button', { name: 'Today' })).not.toBeInTheDocument();

        fireEvent.click(getByRole('button', { name: 'Due Date Calendar' }));

        const dialog = getByRole('dialog', { name: 'Due Date Calendar' });
        expect(within(dialog).getByRole('button', { name: 'Today' })).toBeInTheDocument();
        expect(within(dialog).getByRole('button', { name: '+2 days' })).toBeInTheDocument();
        expect(within(dialog).getByRole('button', { name: 'Next month' })).toBeInTheDocument();
        expect(within(dialog).getByRole('button', { name: 'No date' })).toBeInTheDocument();
    });

    it('keeps the mini calendar closed after selecting a date from another month', async () => {
        const setField = vi.fn();

        const { getByRole, queryByRole } = render(
            <TaskItemFieldRenderer
                fieldId="dueDate"
                {...createProps({ draft: { dueDate: '2026-04-12' }, setField })}
            />
        );

        fireEvent.click(getByRole('button', { name: 'Due Date Calendar' }));
        const dialog = getByRole('dialog', { name: 'Due Date Calendar' });
        const nextMonthButton = within(dialog).getByRole('button', { name: 'Calendar: Next month' });
        fireEvent.click(nextMonthButton);

        const updatedDialog = getByRole('dialog', { name: 'Due Date Calendar' });
        fireEvent.click(
            within(updatedDialog).getByRole('button', { name: /May 19, 2026/i })
        );
        await new Promise((resolve) => window.setTimeout(resolve, 0));

        expect(setField).toHaveBeenCalledWith('dueDate', '2026-05-19');
        await waitFor(() => {
            expect(queryByRole('dialog', { name: 'Due Date Calendar' })).not.toBeInTheDocument();
        });
    });

    it.each([
        {
            fieldId: 'startTime' as const,
            calendarLabel: 'Start Date',
            draftKey: 'startTime' as const,
        },
        {
            fieldId: 'dueDate' as const,
            calendarLabel: 'Due Date',
            draftKey: 'dueDate' as const,
        },
        {
            fieldId: 'reviewAt' as const,
            calendarLabel: 'Review Date',
            draftKey: 'reviewAt' as const,
        },
    ])('applies the Tomorrow suggestion from the $fieldId popover and closes it', ({ fieldId, calendarLabel, draftKey }) => {
        const setField = vi.fn();

        const { getByRole, queryByRole } = render(
            <TaskItemFieldRenderer
                fieldId={fieldId}
                {...createProps({ setField })}
            />
        );

        fireEvent.click(getByRole('button', { name: `${calendarLabel} Calendar` }));
        const dialog = getByRole('dialog', { name: `${calendarLabel} Calendar` });
        const tomorrowButton = within(dialog).getByRole('button', { name: 'Tomorrow' });
        fireEvent.mouseDown(tomorrowButton);
        fireEvent.click(tomorrowButton);

        const tomorrow = new Date();
        tomorrow.setHours(0, 0, 0, 0);
        tomorrow.setDate(tomorrow.getDate() + 1);
        const pad = (value: number) => String(value).padStart(2, '0');
        const expected = `${tomorrow.getFullYear()}-${pad(tomorrow.getMonth() + 1)}-${pad(tomorrow.getDate())}`;

        expect(setField).toHaveBeenCalledWith(draftKey, expected);
        expect(queryByRole('dialog', { name: `${calendarLabel} Calendar` })).not.toBeInTheDocument();
    });

    it('clears the date when the No date suggestion is chosen from the popover', () => {
        const setField = vi.fn();

        const { getByRole, queryByRole } = render(
            <TaskItemFieldRenderer
                fieldId="dueDate"
                {...createProps({ draft: { dueDate: '2026-04-12' }, setField })}
            />
        );

        fireEvent.click(getByRole('button', { name: 'Due Date Calendar' }));
        const dialog = getByRole('dialog', { name: 'Due Date Calendar' });
        const noDateButton = within(dialog).getByRole('button', { name: 'No date' });
        fireEvent.mouseDown(noDateButton);
        fireEvent.click(noDateButton);

        expect(setField).toHaveBeenCalledWith('dueDate', '');
        expect(queryByRole('dialog', { name: 'Due Date Calendar' })).not.toBeInTheDocument();
    });

    it('closes the calendar popover when a pointer press lands outside the field', async () => {
        const { getByRole, queryByRole } = render(
            <TaskItemFieldRenderer
                fieldId="dueDate"
                {...createProps()}
            />
        );

        fireEvent.click(getByRole('button', { name: 'Due Date Calendar' }));
        expect(getByRole('dialog', { name: 'Due Date Calendar' })).toBeInTheDocument();

        act(() => {
            document.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        });

        await waitFor(() => {
            expect(queryByRole('dialog', { name: 'Due Date Calendar' })).not.toBeInTheDocument();
        });
    });

    it('closes the calendar popover on a keyboard blur', async () => {
        const { getByLabelText, getByRole, queryByRole } = render(
            <TaskItemFieldRenderer
                fieldId="dueDate"
                {...createProps()}
            />
        );

        fireEvent.focus(getByLabelText('Due date'));
        fireEvent.keyDown(getByLabelText('Due date'), { key: 'ArrowDown' });
        expect(getByRole('dialog', { name: 'Due Date Calendar' })).toBeInTheDocument();


        fireEvent.blur(getByLabelText('Due date'));
        await waitFor(() => {
            expect(queryByRole('dialog', { name: 'Due Date Calendar' })).not.toBeInTheDocument();
        });
    });

    it('renders status choices as a menu list with status colors and keeps archived available', () => {
        const setField = vi.fn();

        const { getByRole, queryByRole } = render(
            <TaskItemFieldRenderer
                fieldId="status"
                {...createProps({ setField })}
            />
        );

        expect(queryByRole('combobox', { name: 'Task status' })).toBeNull();
        const statusGroup = getByRole('group', { name: 'Task status' });
        expect(statusGroup).toBeInTheDocument();
        const selectedStatus = getByRole('button', { name: 'Inbox' });
        expect(selectedStatus).toHaveAttribute('aria-pressed', 'true');

        expect(selectedStatus.querySelector('.lucide-inbox')).toHaveClass('text-[hsl(var(--status-inbox))]');
        expect(selectedStatus).not.toHaveClass('bg-primary');
        expect(selectedStatus.lastElementChild).toHaveClass('lucide-check');
        expect(getByRole('button', { name: 'Archived' })).toBeInTheDocument();
        expect(statusGroup.querySelectorAll('svg[class*="--status-"]')).toHaveLength(7);
        expect(getByRole('button', { name: 'Someday' }).querySelector('[class*="lucide-calendar"]')).toBeNull();
        expect(getByRole('button', { name: 'Next' }).querySelector('.lucide-arrow-right')).not.toBeNull();

        expect(getByRole('button', { name: 'Waiting' }).querySelector('.lucide-hourglass')).toBeNull();
        expect(getByRole('button', { name: 'Waiting' }).querySelector('.lucide-pause-circle')).not.toBeNull();

        fireEvent.click(getByRole('button', { name: 'Waiting' }));

        expect(setField).toHaveBeenCalledWith('status', 'waiting');
    });


    it('offers Reference as a status choice for a task that is not one yet', () => {
        const setField = vi.fn();

        const { getByRole } = render(
            <TaskItemFieldRenderer
                fieldId="status"
                {...createProps({ setField })}
            />
        );

        fireEvent.click(getByRole('button', { name: 'Reference' }));

        expect(setField).toHaveBeenCalledWith('status', 'reference');
    });

    it('moves focus through status choices with arrow keys without picking one (#1302)', () => {
        const setField = vi.fn();

        const { getByRole } = render(
            <TaskItemFieldRenderer
                fieldId="status"
                {...createProps({ setField })}
            />
        );

        const inboxButton = getByRole('button', { name: 'Inbox' });
        inboxButton.focus();
        fireEvent.keyDown(inboxButton, { key: 'ArrowDown' });
        fireEvent.keyDown(getByRole('button', { name: 'Next' }), { key: 'ArrowDown' });

        expect(getByRole('button', { name: 'Waiting' })).toHaveFocus();
        expect(setField).not.toHaveBeenCalled();
        fireEvent.click(getByRole('button', { name: 'Waiting' }));
        expect(setField).toHaveBeenCalledWith('status', 'waiting');
    });

    it('requests a completion time when the Done status pill is right-clicked', () => {
        const setField = vi.fn();
        const requestBackdatedComplete = vi.fn();
        const { getByRole } = render(
            <TaskItemFieldRenderer
                fieldId="status"
                {...createProps({
                    setField,
                    actions: { requestBackdatedComplete },
                })}
            />
        );

        fireEvent.contextMenu(getByRole('button', { name: 'Done' }));

        expect(requestBackdatedComplete).toHaveBeenCalledTimes(1);
        expect(setField).not.toHaveBeenCalled();
    });

    it('renders priority choices as a menu list including None, without an accent fill', () => {
        const setField = vi.fn();

        const { getByRole, queryByRole } = render(
            <TaskItemFieldRenderer
                fieldId="priority"
                {...createProps({ draft: { priority: 'low' }, setField })}
            />
        );

        expect(queryByRole('combobox', { name: 'Priority' })).toBeNull();
        const priorityGroup = getByRole('group', { name: 'Priority' });
        expect(priorityGroup).toBeInTheDocument();
        const selectedPriority = getByRole('button', { name: 'Low' });
        expect(selectedPriority).toHaveAttribute('aria-pressed', 'true');
        expect(selectedPriority).not.toHaveClass('bg-primary');
        expect(selectedPriority.lastElementChild).toHaveClass('lucide-check');

        expect(priorityGroup.querySelectorAll('[data-priority-flag]')).toHaveLength(4);
        expect(priorityGroup.querySelector('[data-priority-flag="low"]')).toHaveAttribute('stroke', '#3b82f6');
        expect(priorityGroup.querySelector('[data-priority-flag="urgent"]')).toHaveAttribute('stroke', '#dc2626');
        const nonePriorityButton = getByRole('button', { name: 'None' });
        expect(nonePriorityButton.querySelector('[data-priority-flag]')).toBeNull();


        expect(nonePriorityButton.querySelector('.lucide-circle-slash')).not.toBeNull();
        expect(nonePriorityButton).toHaveTextContent('None');

        fireEvent.click(getByRole('button', { name: 'None' }));

        expect(setField).toHaveBeenCalledWith('priority', '');
    });

    it('renders energy level choices as a menu list including None, without an accent fill', () => {
        const setField = vi.fn();

        const { getByRole, queryByRole } = render(
            <TaskItemFieldRenderer
                fieldId="energyLevel"
                {...createProps({ draft: { energyLevel: 'medium' }, setField })}
            />
        );

        expect(queryByRole('combobox', { name: 'Energy Level' })).toBeNull();
        const energyGroup = getByRole('group', { name: 'Energy Level' });
        expect(energyGroup).toBeInTheDocument();
        const selectedEnergyLevel = getByRole('button', { name: 'Medium energy' });
        expect(selectedEnergyLevel).toHaveAttribute('aria-pressed', 'true');
        expect(selectedEnergyLevel).not.toHaveClass('bg-primary');
        expect(selectedEnergyLevel.lastElementChild).toHaveClass('lucide-check');

        expect(energyGroup.querySelectorAll('.lucide-battery-low, .lucide-battery-medium, .lucide-battery-full')).toHaveLength(3);
        expect(getByRole('button', { name: 'Low energy' }).querySelector('.lucide-battery-low')).not.toBeNull();
        expect(getByRole('button', { name: 'High energy' }).querySelector('.lucide-battery-full')).not.toBeNull();

        fireEvent.click(getByRole('button', { name: 'High energy' }));

        expect(setField).toHaveBeenCalledWith('energyLevel', 'high');
    });

    it('emphasizes selected context tokens', () => {
        const setField = vi.fn();

        const { getByRole } = render(
            <TaskItemFieldRenderer
                fieldId="contexts"
                {...createProps({
                    draft: { contexts: 'Home' },
                    options: { popularContextOptions: ['Home', 'Office'] },
                    setField,
                })}
            />
        );

        expect(getByRole('button', { name: 'Home' })).toHaveClass('bg-primary', 'text-primary-foreground');

        fireEvent.click(getByRole('button', { name: 'Office' }));

        expect(setField).toHaveBeenCalledWith('contexts', 'Home, Office');
    });

    it('emphasizes selected tag tokens', () => {
        const setField = vi.fn();

        const { getByRole } = render(
            <TaskItemFieldRenderer
                fieldId="tags"
                {...createProps({
                    draft: { tags: 'Launch' },
                    options: { popularTagOptions: ['Launch', 'Follow-up'] },
                    setField,
                })}
            />
        );

        expect(getByRole('button', { name: 'Launch' })).toHaveClass('bg-primary', 'text-primary-foreground');

        fireEvent.click(getByRole('button', { name: 'Follow-up' }));

        expect(setField).toHaveBeenCalledWith('tags', 'Launch, Follow-up');
    });

    it('suggests existing contexts while typing without requiring @', async () => {
        const { findByRole, getByRole } = render(<ContextAutocompleteHarness />);
        const input = getByRole('textbox', { name: 'Contexts' });

        fireEvent.focus(input);
        fireEvent.change(input, { target: { value: 'computer' } });

        expect(await findByRole('option', { name: '@computer' })).toBeInTheDocument();

        fireEvent.keyDown(input, { key: 'Enter' });

        expect(input).toHaveValue('@computer');
    });

    it('browses all contexts, keeps the search open after toggles, and preserves typed entries', () => {
        const allContextOptions = Array.from({ length: 12 }, (_, index) => `@context ${index + 1}`);
        allContextOptions.push('@CONTEXT 1');
        const { getAllByRole, getByRole, queryByRole } = render(<ContextAutocompleteHarness
            initialValue="@CONTEXT 1, custom entry"
            allContextOptions={allContextOptions}
            popularContextOptions={['@context 1']}
        />);
        const browse = getByRole('button', { name: /Contexts · / });
        fireEvent.click(browse);
        const search = getByRole('searchbox');
        expect(search).toHaveFocus();
        expect(getAllByRole('checkbox')).toHaveLength(14);
        expect(getByRole('checkbox', { name: '@CONTEXT 1' })).toBeChecked();
        expect(getByRole('checkbox', { name: '@context 1' })).not.toBeChecked();
        fireEvent.click(getByRole('checkbox', { name: '@context 1' }));
        fireEvent.click(getByRole('checkbox', { name: '@CONTEXT 1' }));
        expect(getByRole('checkbox', { name: '@context 1' })).toBeChecked();
        expect(getByRole('checkbox', { name: '@CONTEXT 1' })).not.toBeChecked();
        fireEvent.change(search, { target: { value: 'CONTEXT 1' } });
        expect(getAllByRole('checkbox')).toHaveLength(5);
        fireEvent.click(getByRole('checkbox', { name: '@context 11' }));
        fireEvent.click(getByRole('checkbox', { name: '@context 12' }));
        expect(getByRole('textbox', { name: 'Contexts' })).toHaveValue('custom entry, @context 1, @context 11, @context 12');
        expect(search).toHaveValue('CONTEXT 1');
        fireEvent.keyDown(search, { key: 'Escape' });
        expect(queryByRole('searchbox')).toBeNull();
        expect(browse).toHaveFocus();
    });

    it('suggests visible context chips after a comma when the full option list is empty', async () => {
        const { findByRole, getByRole } = render(
            <ContextAutocompleteHarness
                initialValue="@health, com"
                allContextOptions={[]}
                popularContextOptions={['@computer']}
            />
        );
        const input = getByRole('textbox', { name: 'Contexts' }) as HTMLInputElement;
        input.setSelectionRange(input.value.length, input.value.length);

        fireEvent.focus(input);

        expect(await findByRole('option', { name: '@computer' })).toBeInTheDocument();

        fireEvent.keyDown(input, { key: 'Enter' });

        expect(input).toHaveValue('@health, @computer');
    });

    it('treats a space after a completed prefixed context as a new token query', async () => {
        const { findByRole, getByRole } = render(
            <ContextAutocompleteHarness initialValue="@health comp" />
        );
        const input = getByRole('textbox', { name: 'Contexts' }) as HTMLInputElement;
        input.setSelectionRange(input.value.length, input.value.length);

        fireEvent.focus(input);

        expect(await findByRole('option', { name: '@computer' })).toBeInTheDocument();

        fireEvent.keyDown(input, { key: 'Enter' });

        expect(input).toHaveValue('@health, @computer');
    });

    it('lets keyboard navigation choose between existing tag suggestions', async () => {
        const { findByRole, getByRole } = render(<TagAutocompleteHarness />);
        const input = getByRole('textbox', { name: 'Tags' });

        fireEvent.focus(input);
        fireEvent.change(input, { target: { value: 'm' } });

        expect(await findByRole('option', { name: '#music' })).toBeInTheDocument();
        expect(await findByRole('option', { name: '#mindwtr' })).toBeInTheDocument();

        fireEvent.keyDown(input, { key: 'ArrowDown' });
        fireEvent.keyDown(input, { key: 'Enter' });

        expect(input).toHaveValue('#mindwtr');
    });

    it('suggests existing assignees in the assigned-to field', async () => {
        const { findByRole, getByRole } = render(<AssignedToAutocompleteHarness />);
        const input = getByRole('textbox', { name: 'Assigned to' });

        fireEvent.focus(input);
        fireEvent.change(input, { target: { value: 'ale' } });

        expect(await findByRole('option', { name: 'Alex' })).toBeInTheDocument();

        fireEvent.keyDown(input, { key: 'Enter' });

        expect(input).toHaveValue('Alex');
    });

    it('offers to create an assignee from an unmatched assigned-to value', async () => {
        const createAssignedToPerson = vi.fn();
        const { findByRole, getByRole } = render(
            <TaskItemFieldRenderer
                fieldId="assignedTo"
                {...createProps({
                    draft: { assignedTo: 'Morgan' },
                    options: { assignedToOptions: ['Alex'] },
                    actions: { createAssignedToPerson },
                })}
            />
        );

        const input = getByRole('textbox', { name: 'Assigned to' });
        fireEvent.focus(input);

        fireEvent.click(await findByRole('option', { name: 'New Person: Morgan' }));

        expect(createAssignedToPerson).toHaveBeenCalledWith('Morgan');
    });

    it('updates weekly recurrence intervals without dropping selected weekdays', () => {
        const setField = vi.fn();
        const { container, getByRole } = render(
            <LanguageProvider>
                <TaskItemFieldRenderer
                    fieldId="recurrence"
                    {...createProps({
                        draft: {
                            recurrence: 'weekly',
                            recurrenceRRule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU;WKST=SU;X-CUSTOM=keep',
                        },
                        setField,
                    })}
                />
            </LanguageProvider>
        );
        fireEvent.click(getByRole('button', { name: 'Repeat every 2 week(s) on Tue · Ends: Never' }));
        const input = container.querySelector('input[type="number"]') as HTMLInputElement | null;

        expect(input).toBeTruthy();
        fireEvent.change(input!, { target: { value: '78' } });

        expect(setField).toHaveBeenCalledWith(
            'recurrenceRRule',
            'FREQ=WEEKLY;INTERVAL=78;BYDAY=TU;WKST=SU;X-CUSTOM=keep',
        );

        fireEvent.click(getByRole('button', { name: 'Wed' }));

        expect(setField).toHaveBeenCalledWith(
            'recurrenceRRule',
            'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,WE;WKST=SU;X-CUSTOM=keep',
        );
    });

    it('updates yearly recurrence intervals', () => {
        const setField = vi.fn();
        const { container, getByRole } = render(
            <LanguageProvider>
                <TaskItemFieldRenderer
                    fieldId="recurrence"
                    {...createProps({
                        draft: {
                            recurrence: 'yearly',
                            recurrenceRRule: 'FREQ=YEARLY',
                        },
                        setField,
                    })}
                />
            </LanguageProvider>
        );
        fireEvent.click(getByRole('button', { name: 'Yearly · Ends: Never' }));
        const input = container.querySelector('input[type="number"]') as HTMLInputElement | null;

        expect(input).toBeTruthy();
        fireEvent.change(input!, { target: { value: '2' } });

        expect(setField).toHaveBeenCalledWith('recurrenceRRule', 'FREQ=YEARLY;INTERVAL=2');
    });

    it('updates monthly recurrence intervals from the monthly recurrence controls', () => {
        const setField = vi.fn();
        const { container, getByRole } = render(
            <LanguageProvider>
                <TaskItemFieldRenderer
                    fieldId="recurrence"
                    {...createProps({
                        draft: {
                            recurrence: 'monthly',
                            recurrenceRRule: 'FREQ=MONTHLY;BYMONTHDAY=15',
                        },
                        setField,
                    })}
                />
            </LanguageProvider>
        );
        fireEvent.click(getByRole('button', { name: 'Monthly · Day 15 · Ends: Never' }));
        const input = container.querySelector('input[type="number"]') as HTMLInputElement | null;

        expect(input).toBeTruthy();
        fireEvent.change(input!, { target: { value: '3' } });

        expect(setField).toHaveBeenCalledWith('recurrenceRRule', 'FREQ=MONTHLY;INTERVAL=3;BYMONTHDAY=15');
    });

    it('limits a recurrence to chosen months behind the Only in these months option (#1664)', () => {
        const { getByRole, getByLabelText, queryByRole } = render(
            <LanguageProvider>
                <DraftFieldHarness
                    fieldId="recurrence"
                    initialDraft={{ recurrence: 'weekly', recurrenceRRule: 'FREQ=WEEKLY;BYDAY=SA', dueDate: '2027-07-03' }}
                />
            </LanguageProvider>
        );
        fireEvent.click(getByRole('button', { name: 'Weekly on Sat · Ends: Never' }));
        expect(queryByRole('group', { name: 'Only in these months' })).toBeNull();

        fireEvent.click(getByRole('checkbox', { name: 'Only in these months' }));
        const months = getByRole('group', { name: 'Only in these months' });
        expect(within(months).getByRole('button', { name: 'July' })).toHaveAttribute('aria-pressed', 'true');
        expect(within(months).getAllByRole('button')).toHaveLength(12);

        fireEvent.click(within(months).getByRole('button', { name: 'January' }));
        expect(getByRole('button', { name: 'Weekly on Sat · Only in Jan, Jul · Ends: Never' })).toBeTruthy();

        fireEvent.click(within(months).getByRole('button', { name: 'July' }));
        const lastMonth = within(months).getByRole('button', { name: 'January' });
        expect(lastMonth).toHaveAttribute('aria-disabled', 'true');
        expect(lastMonth).toHaveAttribute('title', 'Choose another month before removing this one.');
        fireEvent.click(lastMonth);
        expect(lastMonth).toHaveAttribute('aria-pressed', 'true');

        fireEvent.change(getByLabelText('Recurrence'), { target: { value: 'daily' } });
        expect(getByRole('button', { name: 'Daily · Only in Jan · Ends: Never' })).toBeTruthy();

        fireEvent.click(getByRole('checkbox', { name: 'Only in these months' }));
        expect(getByRole('button', { name: 'Daily · Ends: Never' })).toBeTruthy();
        expect(queryByRole('group', { name: 'Only in these months' })).toBeNull();

        fireEvent.click(getByRole('checkbox', { name: 'Only in these months' }));
        fireEvent.change(getByLabelText('Recurrence'), { target: { value: 'yearly' } });
        expect(getByRole('button', { name: 'Yearly · Ends: Never' })).toBeTruthy();
        expect(queryByRole('checkbox', { name: 'Only in these months' })).toBeNull();
    });

    it('shows the months of an imported yearly rule and lets them be removed (#1664)', () => {
        const { getByRole, queryByRole } = render(
            <LanguageProvider>
                <DraftFieldHarness
                    fieldId="recurrence"
                    initialDraft={{ recurrence: 'yearly', recurrenceRRule: 'FREQ=YEARLY;BYMONTH=1,7' }}
                />
            </LanguageProvider>
        );
        fireEvent.click(getByRole('button', { name: 'Yearly · Only in Jan, Jul · Ends: Never' }));
        const months = getByRole('group', { name: 'Only in these months' });
        expect(within(months).getByRole('button', { name: 'July' })).toHaveAttribute('aria-pressed', 'true');

        fireEvent.click(getByRole('checkbox', { name: 'Only in these months' }));
        expect(getByRole('button', { name: 'Yearly · Ends: Never' })).toBeTruthy();
        expect(queryByRole('checkbox', { name: 'Only in these months' })).toBeNull();
    });

    it('rests a set recurrence rule as a one-sentence summary row', () => {
        const { getByRole, queryByLabelText } = render(
            <LanguageProvider>
                <TaskItemFieldRenderer
                    fieldId="recurrence"
                    {...createProps({
                        draft: {
                            recurrence: 'weekly',
                            recurrenceStrategy: 'fluid',
                            recurrenceRRule: 'FREQ=WEEKLY;BYDAY=MO,TU;COUNT=5',
                        },
                    })}
                />
            </LanguageProvider>
        );

        const summaryRow = getByRole('button', {
            name: 'Weekly on Mon, Tue · Ends: After 5 occurrence(s) · after completion',
        });
        expect(summaryRow).toHaveAttribute('aria-expanded', 'false');
        expect(queryByLabelText('Recurrence')).toBeNull();

        fireEvent.click(summaryRow);

        expect(summaryRow).toHaveAttribute('aria-expanded', 'true');
        expect(queryByLabelText('Recurrence')).not.toBeNull();
    });

    it('keeps the plain dropdown resting while no recurrence rule is set', () => {
        const setField = vi.fn();
        const { getByLabelText, queryByRole } = render(
            <LanguageProvider>
                <TaskItemFieldRenderer fieldId="recurrence" {...createProps({ setField })} />
            </LanguageProvider>
        );

        const select = getByLabelText('Recurrence');
        expect(queryByRole('button', { name: /Ends:/ })).toBeNull();

        fireEvent.change(select, { target: { value: 'daily' } });

        expect(setField).toHaveBeenCalledWith('recurrence', 'daily');
    });

    it('only explains the calendar preview once future occurrences are shown', () => {
        const renderRecurrence = (showFutureRecurrence: boolean) => render(
            <LanguageProvider>
                <TaskItemFieldRenderer
                    fieldId="recurrence"
                    {...createProps({
                        draft: { recurrence: 'daily', recurrenceRRule: 'FREQ=DAILY', showFutureRecurrence },
                    })}
                />
            </LanguageProvider>
        );

        const unchecked = renderRecurrence(false);
        fireEvent.click(unchecked.getByRole('button', { name: 'Daily · Ends: Never' }));
        expect(unchecked.queryByText(/Planning-only preview/)).toBeNull();
        cleanup();

        const checked = renderRecurrence(true);
        fireEvent.click(checked.getByRole('button', { name: 'Daily · Ends: Never' }));
        expect(checked.queryByText(/Planning-only preview/)).not.toBeNull();
    });

    it('undoes markdown description edits with Ctrl+Z', async () => {
        const { getByRole } = render(<DescriptionHarness />);
        const textarea = getByRole('textbox', { name: 'Description' }) as HTMLTextAreaElement;

        textarea.setSelectionRange(textarea.value.length, textarea.value.length);
        fireEvent.change(textarea, { target: { value: 'First draft' } });

        expect(textarea.value).toBe('First draft');

        fireEvent.keyDown(textarea, { key: 'z', ctrlKey: true });

        await waitFor(() => {
            expect(textarea.value).toBe('');
        });
    });

    it('restores the description caret after Ctrl+Z undo', async () => {
        const { getByRole } = render(<DescriptionHarness />);
        const textarea = getByRole('textbox', { name: 'Description' }) as HTMLTextAreaElement;
        const original = 'Line one\nLine two\nLine three';
        const insertionPoint = original.indexOf('Line three');

        fireEvent.change(textarea, {
            target: {
                value: original,
                selectionStart: insertionPoint,
                selectionEnd: insertionPoint,
            },
        });
        fireEvent.change(textarea, {
            target: {
                value: `${original.slice(0, insertionPoint)}extra ${original.slice(insertionPoint)}`,
                selectionStart: insertionPoint + 'extra '.length,
                selectionEnd: insertionPoint + 'extra '.length,
            },
        });
        const selectionSpy = vi.spyOn(HTMLTextAreaElement.prototype, 'setSelectionRange');

        try {
            fireEvent.keyDown(textarea, { key: 'z', ctrlKey: true });

            await waitFor(() => {
                expect(textarea).toHaveValue(original);
                expect(selectionSpy).toHaveBeenCalledWith(insertionPoint, insertionPoint);
            });
        } finally {
            selectionSpy.mockRestore();
        }
    });

    it('sizes the description textarea to its text when focused instead of jumping to a fixed height', () => {
        const { getByRole } = render(<DescriptionHarness />);
        const textarea = getByRole('textbox', { name: 'Description' }) as HTMLTextAreaElement;
        Object.defineProperty(textarea, 'scrollHeight', {
            configurable: true,
            value: 80,
        });

        fireEvent.focus(textarea);

        expect(textarea.style.height).toBe('80px');
    });

    it('enables native spell checking for inline description edits', () => {
        const { getByRole } = render(<DescriptionHarness />);
        const textarea = getByRole('textbox', { name: 'Description' });

        expect(textarea).toHaveAttribute('spellcheck', 'true');
    });

    it('wraps selected description text when a backtick key press is intercepted', async () => {
        const { getByRole } = render(<DescriptionHarness />);
        const textarea = getByRole('textbox', { name: 'Description' }) as HTMLTextAreaElement;

        fireEvent.change(textarea, { target: { value: 'run tests' } });
        selectTextareaRange(textarea, 0, 9);
        fireEvent.keyDown(textarea, { key: '`' });

        await waitFor(() => {
            expect(textarea).toHaveValue('`run tests`');
            expect(textarea.selectionStart).toBe(1);
            expect(textarea.selectionEnd).toBe(10);
        });
    });

    it('keeps repeated description backticks on the selected text when the textarea selection briefly collapses', async () => {
        const { getByRole } = render(<DescriptionHarness />);
        const textarea = getByRole('textbox', { name: 'Description' }) as HTMLTextAreaElement;

        fireEvent.change(textarea, { target: { value: 'run tests' } });
        selectTextareaRange(textarea, 0, 9);
        fireEvent.keyDown(textarea, { key: '`' });

        await waitFor(() => {
            expect(textarea).toHaveValue('`run tests`');
        });

        textarea.setSelectionRange(textarea.value.length, textarea.value.length);
        fireEvent.keyDown(textarea, { key: '`' });

        await waitFor(() => {
            expect(textarea).toHaveValue('``run tests``');
        });

        textarea.setSelectionRange(textarea.value.length, textarea.value.length);
        fireEvent.keyDown(textarea, { key: '`' });

        await waitFor(() => {
            expect(textarea).toHaveValue('```\nrun tests\n```');
            expect(textarea.selectionStart).toBe(4);
            expect(textarea.selectionEnd).toBe(13);
        });
    });

    it('wraps selected description text when a tilde key press is intercepted', async () => {
        const { getByRole } = render(<DescriptionHarness />);
        const textarea = getByRole('textbox', { name: 'Description' }) as HTMLTextAreaElement;

        fireEvent.change(textarea, { target: { value: 'drop this' } });
        selectTextareaRange(textarea, 0, 9);
        fireEvent.keyDown(textarea, { key: '~' });

        await waitFor(() => {
            expect(textarea).toHaveValue('~~drop this~~');
            expect(textarea.selectionStart).toBe(2);
            expect(textarea.selectionEnd).toBe(11);
        });
    });

    it('wraps selected description text when native input replaces it with a backtick', async () => {
        const { getByRole } = render(<DescriptionHarness />);
        const textarea = getByRole('textbox', { name: 'Description' }) as HTMLTextAreaElement;

        fireEvent.change(textarea, {
            target: { value: 'run tests', selectionStart: 0, selectionEnd: 9 },
        });
        fireEvent.change(textarea, { target: { value: '`' } });

        await waitFor(() => {
            expect(textarea).toHaveValue('`run tests`');
            expect(textarea.selectionStart).toBe(1);
            expect(textarea.selectionEnd).toBe(10);
        });
    });

    it('wraps selected description text when native input replaces it with a tilde', async () => {
        const { getByRole } = render(<DescriptionHarness />);
        const textarea = getByRole('textbox', { name: 'Description' }) as HTMLTextAreaElement;

        fireEvent.change(textarea, {
            target: { value: 'drop this', selectionStart: 0, selectionEnd: 9 },
        });
        fireEvent.change(textarea, { target: { value: '~' } });

        await waitFor(() => {
            expect(textarea).toHaveValue('~~drop this~~');
            expect(textarea.selectionStart).toBe(2);
            expect(textarea.selectionEnd).toBe(11);
        });
    });

    it('wraps selected description text in a fenced code block when triple backticks replace it', async () => {
        const { getByRole } = render(<DescriptionHarness />);
        const textarea = getByRole('textbox', { name: 'Description' }) as HTMLTextAreaElement;

        fireEvent.change(textarea, {
            target: { value: 'run tests', selectionStart: 0, selectionEnd: 9 },
        });
        fireEvent.change(textarea, { target: { value: '```' } });

        await waitFor(() => {
            expect(textarea).toHaveValue('```\nrun tests\n```');
            expect(textarea.selectionStart).toBe(4);
            expect(textarea.selectionEnd).toBe(13);
        });
    });

    it('creates a fenced code block when three backticks are typed in an empty description', async () => {
        const { getByRole } = render(<DescriptionHarness />);
        const textarea = getByRole('textbox', { name: 'Description' }) as HTMLTextAreaElement;

        fireEvent.keyDown(textarea, { key: '`' });

        await waitFor(() => {
            expect(textarea).toHaveValue('``');
            expect(textarea.selectionStart).toBe(1);
            expect(textarea.selectionEnd).toBe(1);
        });

        fireEvent.keyDown(textarea, { key: '`' });

        await waitFor(() => {
            expect(textarea).toHaveValue('``');
            expect(textarea.selectionStart).toBe(2);
            expect(textarea.selectionEnd).toBe(2);
        });

        fireEvent.keyDown(textarea, { key: '`' });

        await waitFor(() => {
            expect(textarea).toHaveValue('```\n\n```');
            expect(textarea.selectionStart).toBe(4);
            expect(textarea.selectionEnd).toBe(4);
        });
    });

    it('keeps focus and selection in the expanded description editor after continuing a list', async () => {
        const { getByRole } = render(<DescriptionHarness />);
        const collapsedTextarea = getByRole('textbox', { name: 'Description' }) as HTMLTextAreaElement;

        fireEvent.change(collapsedTextarea, { target: { value: '- item' } });
        fireEvent.click(getByRole('button', { name: 'Expand' }));

        const dialog = getByRole('dialog');
        const expandedTextarea = within(dialog).getByRole('textbox') as HTMLTextAreaElement;

        await waitFor(() => {
            expect(expandedTextarea).toHaveFocus();
        });

        expandedTextarea.setSelectionRange(expandedTextarea.value.length, expandedTextarea.value.length);
        fireEvent.keyDown(expandedTextarea, { key: 'Enter' });

        await waitFor(() => {
            expect(expandedTextarea).toHaveValue('- item\n- ');
            expect(expandedTextarea).toHaveFocus();
            expect(expandedTextarea.selectionStart).toBe(9);
            expect(expandedTextarea.selectionEnd).toBe(9);
        });
        expect(collapsedTextarea).not.toHaveFocus();
    });

    it('scrolls the description textarea to keep a continued list marker visible', async () => {
        const { getByRole } = render(<DescriptionHarness />);
        const textarea = getByRole('textbox', { name: 'Description' }) as HTMLTextAreaElement;
        const list = Array.from({ length: 20 }, (_, index) => `- item ${index + 1}`).join('\n');

        Object.defineProperty(textarea, 'clientHeight', {
            configurable: true,
            value: 48,
        });
        Object.defineProperty(textarea, 'scrollHeight', {
            configurable: true,
            value: 600,
        });
        textarea.scrollTop = 360;

        fireEvent.change(textarea, { target: { value: list } });
        textarea.setSelectionRange(textarea.value.length, textarea.value.length);
        fireEvent.keyDown(textarea, { key: 'Enter' });

        await waitFor(() => {
            expect(textarea).toHaveValue(`${list}\n- `);
            expect(textarea.scrollTop).toBeGreaterThan(360);
        });
    });

    it('switches the description preview back to focused editing when clicked', async () => {
        const { getByRole, queryByRole } = render(<DescriptionPreviewHarness />);

        expect(queryByRole('textbox', { name: 'Description' })).toBeNull();

        fireEvent.click(getByRole('button', { name: 'Edit Description' }));

        await waitFor(() => {
            expect(getByRole('textbox', { name: 'Description' })).toHaveFocus();
        });
    });

    it('does not force preview-to-edit clicks to the end of the description', async () => {
        const selectionSpy = vi.spyOn(HTMLTextAreaElement.prototype, 'setSelectionRange').mockImplementation(() => {});
        try {
            const { getByRole } = render(<DescriptionPreviewHarness />);

            fireEvent.click(getByRole('button', { name: 'Edit Description' }));

            await waitFor(() => {
                expect(getByRole('textbox', { name: 'Description' })).toHaveFocus();
            });
            expect(selectionSpy).not.toHaveBeenCalled();
        } finally {
            selectionSpy.mockRestore();
        }
    });
});

describe('TaskItemFieldRenderer reminder policy', () => {
    afterEach(cleanup);

    const timedTask: Task = { ...baseTask, dueDate: '2026-04-19T11:45' };


    const openReminders = (getByRole: ReturnType<typeof render>['getByRole']) => {
        fireEvent.click(getByRole('button', { name: /^Start\/due reminders:/ }));
    };

    it('reflects the explicit legacy Send policy and lets it change to Skip', () => {
        const { getByRole } = render(
            <DraftFieldHarness fieldId="dueDate" initialDraft={{ dueDate: '2026-04-19T11:45' }} />
        );

        openReminders(getByRole);
        const toggle = getByRole('combobox', { name: 'Start/due reminders' }) as HTMLSelectElement;

        expect(toggle.value).toBe('send');

        fireEvent.change(toggle, { target: { value: 'skip' } });
        expect((getByRole('combobox', { name: 'Start/due reminders' }) as HTMLSelectElement).value).toBe('skip');
    });

    it('shows the current inherited effect and explains a disabled device master', () => {
        const previous = useTaskStore.getState().settings;
        useTaskStore.setState({ settings: { ...previous, taskReminderDefault: 'skip', notificationsEnabled: false } });
        const setField = vi.fn();
        const { getByRole, getByText, queryByRole } = render(
            <TaskItemFieldRenderer fieldId="dueDate" {...createProps({
                draft: { dueDate: '2026-04-19T11:45', reminderPolicy: 'inherit', repeatReminderMinutes: 15 }, setField,
            })} />
        );
        openReminders(getByRole);
        expect(getByRole('option', { name: 'Use default (Skip)' })).toBeInTheDocument();
        expect(getByRole('combobox', { name: 'Start/due reminders' })).toHaveValue('inherit');
        expect(getByText(/turned off in Notifications/)).toBeInTheDocument();
        expect(getByText(/explicit time/)).toBeInTheDocument();
        expect(queryByRole('group', { name: 'Repeat reminder' })).toBeNull();
        fireEvent.change(getByRole('combobox', { name: 'Start/due reminders' }), { target: { value: 'send' } });
        expect(setField).toHaveBeenCalledWith('reminderPolicy', 'send');
        expect(setField).toHaveBeenCalledTimes(1);
        useTaskStore.setState({ settings: previous });
    });

    it('explains why the advance reminder is disabled for a date-only due date', () => {
        const { queryByRole, getByRole, rerender } = render(
            <TaskItemFieldRenderer fieldId="dueDate" {...createProps({ draft: { dueDate: '2026-04-19' } })} />
        );
        openReminders(getByRole);
        expect(getByRole('combobox', { name: 'Advance reminder' })).toBeDisabled();

        rerender(
            <TaskItemFieldRenderer fieldId="dueDate" {...createProps({ draft: { dueDate: '2026-04-19T11:45' } })} />
        );
        expect(queryByRole('combobox', { name: 'Start/due reminders' })).not.toBeNull();
    });

    it('appears for a timed start even when the task has no due date', () => {
        const { getByRole } = render(
            <TaskItemFieldRenderer
                fieldId="dueDate"
                {...createProps({ draft: { startTime: '2026-04-19T09:30', dueDate: '' } })}
            />
        );


        openReminders(getByRole);
        expect(getByRole('combobox', { name: 'Start/due reminders' })).not.toBeNull();
    });

    it('offers start presets only for an explicit start time and writes Off explicitly', () => {
        const setField = vi.fn();
        const { getByRole, queryByRole, rerender } = render(
            <TaskItemFieldRenderer fieldId="startTime" {...createProps({ draft: { startTime: '2026-04-19T09:30', startReminderLeadMinutes: 15 }, setField })} />
        );
        const control = getByRole('combobox', { name: 'Before start' });
        expect(control).toHaveValue('15');
        expect(Array.from(control.querySelectorAll('option'), (option) => option.value)).toEqual(['0', '5', '15', '30', '60']);
        fireEvent.change(control, { target: { value: '30' } });
        fireEvent.change(control, { target: { value: '0' } });
        expect(setField).toHaveBeenNthCalledWith(1, 'startReminderLeadMinutes', 30);
        expect(setField).toHaveBeenNthCalledWith(2, 'startReminderLeadMinutes', 0);
        rerender(<TaskItemFieldRenderer fieldId="startTime" {...createProps({ draft: { startTime: '2026-04-19', startReminderLeadMinutes: 15 }, setField })} />);
        expect(queryByRole('combobox', { name: 'Before start' })).toBeNull();
        expect(setField).toHaveBeenCalledTimes(2);
    });

    it('selects advance presets, preserves the choice while inactive, and turns it Off explicitly', () => {
        const { getByRole, getByText } = render(
            <DraftFieldHarness fieldId="dueDate" initialDraft={{ dueDate: '2026-04-19T11:45', dueReminderLeadMinutes: 90 }} />
        );
        openReminders(getByRole);
        const advance = getByRole('combobox', { name: 'Advance reminder' });
        expect(advance).toHaveValue('90');
        expect(getByRole('option', { name: '90 min before' })).toBeInTheDocument();
        fireEvent.change(advance, { target: { value: '1440' } });
        expect(advance).toHaveValue('1440');
        fireEvent.change(getByRole('combobox', { name: 'Start/due reminders' }), { target: { value: 'skip' } });
        expect(advance).toBeDisabled();
        expect(advance).toHaveValue('1440');
        expect(getByText(/Enable start\/due reminders for this task/)).toBeInTheDocument();
        fireEvent.change(getByRole('combobox', { name: 'Start/due reminders' }), { target: { value: 'send' } });
        expect(advance).not.toBeDisabled();
        expect(advance).toHaveValue('1440');
        fireEvent.change(advance, { target: { value: '0' } });
        expect(advance).toHaveValue('0');
    });

    it('switches between selective reminder modes without clearing saved leads or repeats', () => {
        const { getByRole, getByText, queryByRole } = render(
            <DraftFieldHarness fieldId="dueDate" initialDraft={{
                startTime: '2026-04-19T09:30', dueDate: '2026-04-19T11:45',
                startReminderLeadMinutes: 15, dueReminderLeadMinutes: 30, repeatReminderMinutes: 10,
            }} />
        );
        openReminders(getByRole);
        const policy = getByRole('combobox', { name: 'Start/due reminders' });
        fireEvent.change(policy, { target: { value: 'start' } });
        expect(policy).toHaveValue('start');
        expect(getByRole('option', { name: 'Start only' })).toBeInTheDocument();
        expect(getByRole('option', { name: 'Due only' })).toBeInTheDocument();
        expect(queryByRole('combobox', { name: 'Advance reminder' })).toBeNull();
        expect(queryByRole('group', { name: 'Repeat reminder' })).toBeNull();
        expect(getByRole('button', { name: 'Start/due reminders: Start only' })).toBeInTheDocument();
        expect(getByText(/or its advance time instead/)).toBeInTheDocument();
        fireEvent.change(policy, { target: { value: 'due' } });
        expect(getByRole('combobox', { name: 'Advance reminder' })).toHaveValue('30');
        expect(queryByRole('group', { name: 'Repeat reminder' })).toBeNull();
        expect(getByRole('option', { name: '120 min before' })).toBeInTheDocument();
        fireEvent.change(getByRole('combobox', { name: 'Advance reminder' }), { target: { value: '120' } });
        fireEvent.change(policy, { target: { value: 'send' } });
        expect(getByRole('combobox', { name: 'Advance reminder' })).toHaveValue('120');
        expect(getByRole('button', { name: '10 min' })).toHaveAttribute('aria-pressed', 'true');
    });

    it.each(['start', 'due'] as const)('shows the start advance only when selected in %s-only mode', (reminderPolicy) => {
        const setField = vi.fn();
        const { queryByRole } = render(
            <TaskItemFieldRenderer fieldId="startTime" {...createProps({ draft: {
                startTime: '2026-04-19T09:30', dueDate: '2026-04-19T11:45',
                reminderPolicy, suppressMindwtrReminders: true, startReminderLeadMinutes: 15,
            }, setField })} />
        );
        if (reminderPolicy === 'start') expect(queryByRole('combobox', { name: 'Before start' })).toHaveValue('15');
        else expect(queryByRole('combobox', { name: 'Before start' })).toBeNull();
        expect(setField).not.toHaveBeenCalled();
    });

    it('serializes legacy controls as explicit reminder policies', () => {
        const on = setTaskDraftField(createTaskDraft(timedTask), 'suppressMindwtrReminders', true);
        expect(taskDraftToUpdatePatch(on, timedTask)).toMatchObject({ reminderPolicy: 'skip' });

        const suppressed: Task = { ...timedTask, suppressMindwtrReminders: true };
        const off = setTaskDraftField(createTaskDraft(suppressed), 'suppressMindwtrReminders', false);
        const offPatch = taskDraftToUpdatePatch(off, suppressed);
        expect(offPatch).not.toBeNull();
        expect(offPatch?.suppressMindwtrReminders).toBeUndefined();
        expect(offPatch?.reminderPolicy).toBe('send');
        expect('suppressMindwtrReminders' in (offPatch ?? {})).toBe(false);
    });
});

describe('TaskItemFieldRenderer quick-add token hints (#918)', () => {
    afterEach(cleanup);

    it.each([
        ['startTime' as const, '/start:'],
        ['dueDate' as const, '/due:'],
        ['reviewAt' as const, '/review:'],
        ['priority' as const, '/priority:'],
        ['energyLevel' as const, '/energy:'],
        ['assignedTo' as const, '%Name'],
        ['contexts' as const, '@context'],
        ['tags' as const, '#tag'],
        ['description' as const, '/note:'],
        ['attachments' as const, '/link:'],
    ])('shows the %s field quick-add token as a quiet badge', (fieldId, token) => {
        const { getByTitle } = render(
            <TaskItemFieldRenderer fieldId={fieldId} {...createProps(fieldId === 'description' ? { draft: { description: 'Notes' }, showDescriptionPreview: true } : {})} />
        );

        expect(getByTitle(`Quick add: ${token}`)).toHaveTextContent(token);
    });

    it.each(['status' as const, 'location' as const])(
        'leaves the %s field without a token badge',
        (fieldId) => {
            const { queryByTitle } = render(
                <TaskItemFieldRenderer fieldId={fieldId} {...createProps()} />
            );

            expect(queryByTitle(/^Quick add:/)).not.toBeInTheDocument();
        },
    );
});


describe('browser description image paste', () => {
    it('inserts a managed reference once and preserves intervening typing', async () => {
        delete (window as typeof window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
        let finish!: (attachments: import('@mindwtr/core').Attachment[]) => void;
        const addDroppedFileAttachments = vi.fn((_files: File[]) => new Promise<import('@mindwtr/core').Attachment[]>((resolve) => { finish = resolve; }));
        const { getByRole } = render(<DraftFieldHarness fieldId="description" initialDraft={{ description: 'Before' }} attachments={{ addDroppedFileAttachments }} />);
        const textarea = getByRole('textbox', { name: 'Description' }) as HTMLTextAreaElement;
        const image = new File(['image'], 'image.png', { type: 'image/png' });
        fireEvent.paste(textarea, { clipboardData: { items: [{ kind: 'file', type: image.type, getAsFile: () => new File([image], image.name, { type: image.type }) }], files: [image], getData: () => 'caption' } });
        fireEvent.change(textarea, { target: { value: 'Before typing' } });
        await act(async () => finish([{ id: 'image-1', kind: 'file', title: 'image.png', uri: '', mimeType: 'image/png', createdAt: baseTask.createdAt, updatedAt: baseTask.updatedAt }]));
        expect(addDroppedFileAttachments).toHaveBeenCalledOnce();
        expect(addDroppedFileAttachments.mock.calls[0][0]).toHaveLength(1);
        expect(textarea.value).toBe('Before typingcaption\n\n![Image](mindwtr://attachment/image-1)');
    });

    it('reads the image through the async clipboard when WebKitGTK sends an empty paste (#1403)', async () => {
        (window as typeof window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
        const png = new Blob(['png'], { type: 'image/png' });
        const read = vi.fn(async () => [{ types: ['image/png'], getType: async () => png }]);
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { read } });
        const attachment = { id: 'linux-image', kind: 'file' as const, title: 'clipboard-0', uri: '/data/attachments/linux-image.png', mimeType: 'image/png', createdAt: baseTask.createdAt, updatedAt: baseTask.updatedAt };
        const addDroppedFileAttachments = vi.fn(async (_files: File[]) => [attachment]);
        const { getByRole } = render(<DraftFieldHarness fieldId="description" initialDraft={{ description: '' }} attachments={{ addDroppedFileAttachments }} />);
        const textarea = getByRole('textbox', { name: 'Description' }) as HTMLTextAreaElement;
        await act(async () => {
            fireEvent.paste(textarea, { clipboardData: { items: [], files: [], types: [], getData: () => '' } });
        });
        await vi.waitFor(() => expect(textarea.value).toBe('![Image](mindwtr://attachment/linux-image)'));
        expect(read).toHaveBeenCalledOnce();
        expect(addDroppedFileAttachments.mock.calls[0][0][0]).toMatchObject({ type: 'image/png' });
        Reflect.deleteProperty(navigator, 'clipboard');
        delete (window as typeof window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    });

    it('imports a pasted image in the desktop app and inserts its managed reference (#1403)', async () => {
        (window as typeof window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
        logMocks.logInfo.mockClear();
        const attachment = { id: 'desktop-image', kind: 'file' as const, title: 'image.png', uri: '/data/attachments/desktop-image.png', mimeType: 'image/png', createdAt: baseTask.createdAt, updatedAt: baseTask.updatedAt };
        const addDroppedFileAttachments = vi.fn(async () => [attachment]);
        const { getByRole } = render(<DraftFieldHarness fieldId="description" initialDraft={{ description: 'Notes' }} attachments={{ addDroppedFileAttachments }} />);
        const textarea = getByRole('textbox', { name: 'Description' }) as HTMLTextAreaElement;
        textarea.setSelectionRange(5, 5);
        await act(async () => {
            fireEvent.paste(textarea, { clipboardData: { items: [], files: [new File(['x'], 'image.png', { type: 'image/png' })], getData: () => '' } });
        });
        expect(addDroppedFileAttachments).toHaveBeenCalledOnce();
        expect(textarea.value).toBe('Notes![Image](mindwtr://attachment/desktop-image)');
        expect(logMocks.logInfo).toHaveBeenCalledWith('Description clipboard image references inserted', {
            scope: 'attachment',
            extra: { releaseCheck: 'v1.3.8/description-clipboard-images', count: 1 },
        });
        delete (window as typeof window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    });
});

describe('description rich HTML paste (#1684)', () => {
    const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
    const clipboard = (html: string, text: string, files: File[] = []) => ({
        items: files.map((file) => ({ kind: 'file', type: file.type, getAsFile: () => file })),
        files,
        types: ['text/html', 'text/plain', ...(files.length ? ['Files'] : [])],
        getData: (type: string) => (type === 'text/html' ? html : type === 'text/plain' ? text : ''),
    });
    const attachmentFor = (id: string, file: File) => ({ id, kind: 'file' as const, title: file.name, uri: `/data/attachments/${id}.png`, mimeType: file.type, createdAt: baseTask.createdAt, updatedAt: baseTask.updatedAt });

    afterEach(() => {
        cleanup();
        delete (window as typeof window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    });

    it('converts pasted email HTML to Markdown and saves its embedded image as an attachment', async () => {
        logMocks.logInfo.mockClear();
        const addDroppedFileAttachments = vi.fn(async (files: File[]) => [attachmentFor('mail-image', files[0])]);
        const { getByRole } = render(<DraftFieldHarness fieldId="description" initialDraft={{ description: 'Notes: ' }} attachments={{ addDroppedFileAttachments }} />);
        const textarea = getByRole('textbox', { name: 'Description' }) as HTMLTextAreaElement;
        textarea.setSelectionRange(7, 7);
        const html = `<div>See <a href="https://example.com/plan">the plan</a> and <b>reply</b>.</div><div><img src="${PNG}" alt="chart"></div><img src="https://t.example.com/o.gif" width="1" height="1">`;
        await act(async () => {
            fireEvent.paste(textarea, { clipboardData: clipboard(html, 'See the plan and reply.') });
        });
        await vi.waitFor(() => expect(textarea.value).toBe('Notes: See [the plan](https://example.com/plan) and **reply**.\n![chart](mindwtr://attachment/mail-image)'));
        expect(addDroppedFileAttachments).toHaveBeenCalledOnce();
        expect(addDroppedFileAttachments.mock.calls[0][0][0]).toMatchObject({ type: 'image/png', name: 'pasted-image-1.png' });
        expect(logMocks.logInfo).toHaveBeenCalledWith('Rich paste images saved as attachments', {
            scope: 'attachment',
            extra: { releaseCheck: 'v1.4.1/rich-html-paste-images', images: 1, withData: 1, saved: 1 },
        });
    });

    it('fills cid images from clipboard image files and keeps the text when an image fails', async () => {
        const photo = new File(['photo'], 'image.png', { type: 'image/png' });
        const addDroppedFileAttachments = vi.fn(async (files: File[]) => (files[0].name === 'pasted-image-1.png' ? [attachmentFor('photo', files[0])] : []));
        const { getByRole } = render(<DraftFieldHarness fieldId="description" initialDraft={{ description: '' }} attachments={{ addDroppedFileAttachments }} />);
        const textarea = getByRole('textbox', { name: 'Description' }) as HTMLTextAreaElement;
        const html = `<div><b>Site visit</b></div><div><img src="cid:one@mail" alt="photo"></div><div><img src="${PNG}" alt="too big"></div><div>End</div>`;
        await act(async () => {
            fireEvent.paste(textarea, { clipboardData: clipboard(html, 'Site visit\nEnd', [photo]) });
        });
        await vi.waitFor(() => expect(textarea.value).toBe('**Site visit**\n![photo](mindwtr://attachment/photo)\nEnd'));
        expect(addDroppedFileAttachments).toHaveBeenCalledTimes(2);
    });

    it('logs pictures that arrive without data and skips clipboard files when their count does not match', async () => {
        logMocks.logInfo.mockClear();
        const extra = new File(['photo'], 'image.png', { type: 'image/png' });
        const addDroppedFileAttachments = vi.fn(async () => []);
        const { getByRole } = render(<DraftFieldHarness fieldId="description" initialDraft={{ description: '' }} attachments={{ addDroppedFileAttachments }} />);
        const textarea = getByRole('textbox', { name: 'Description' }) as HTMLTextAreaElement;
        const html = '<div><b>Report</b></div><div><img src="cid:a@mail"></div><div><img src="cid:b@mail"></div><div>Done</div>';
        await act(async () => {
            fireEvent.paste(textarea, { clipboardData: clipboard(html, 'Report\nDone', [extra]) });
        });
        await vi.waitFor(() => expect(textarea.value).toBe('**Report**\nDone'));
        expect(addDroppedFileAttachments).not.toHaveBeenCalled();
        expect(logMocks.logInfo).toHaveBeenCalledWith('Rich paste images saved as attachments', {
            scope: 'attachment',
            extra: { releaseCheck: 'v1.4.1/rich-html-paste-images', images: 2, withData: 0, saved: 0 },
        });
    });

    it('keeps the single image paste path when the HTML holds only that image', async () => {
        const image = new File(['image'], 'image.png', { type: 'image/png' });
        const addDroppedFileAttachments = vi.fn(async () => [attachmentFor('copied-image', image)]);
        const { getByRole } = render(<DraftFieldHarness fieldId="description" initialDraft={{ description: '' }} attachments={{ addDroppedFileAttachments }} />);
        const textarea = getByRole('textbox', { name: 'Description' }) as HTMLTextAreaElement;
        await act(async () => {
            fireEvent.paste(textarea, { clipboardData: clipboard('<meta charset="utf-8"><img src="https://cdn.example.com/photo.png" alt="">', '', [image]) });
        });
        await vi.waitFor(() => expect(textarea.value).toBe('![Image](mindwtr://attachment/copied-image)'));
    });

    it('leaves plain HTML, code blocks and Ctrl+Shift+V to the plain text paste', () => {
        const addDroppedFileAttachments = vi.fn(async () => []);
        const { getByRole } = render(<DraftFieldHarness fieldId="description" initialDraft={{ description: '```\ncode\n```' }} attachments={{ addDroppedFileAttachments }} />);
        const textarea = getByRole('textbox', { name: 'Description' }) as HTMLTextAreaElement;
        const rich = clipboard('<p><b>Bold</b> <a href="https://example.com">link</a></p>', 'Bold link');

        textarea.setSelectionRange(5, 5);
        expect(fireEvent.paste(textarea, { clipboardData: rich })).toBe(true);

        textarea.setSelectionRange(textarea.value.length, textarea.value.length);
        expect(fireEvent.paste(textarea, { clipboardData: clipboard('<p>Just text</p>', 'Just text') })).toBe(true);

        fireEvent.keyDown(textarea, { key: 'V', code: 'KeyV', ctrlKey: true, shiftKey: true });
        expect(fireEvent.paste(textarea, { clipboardData: rich })).toBe(true);
        expect(textarea.value).toBe('```\ncode\n```');

        textarea.setSelectionRange(0, 0);
        expect(fireEvent.paste(textarea, { clipboardData: rich })).toBe(false);
        expect(addDroppedFileAttachments).not.toHaveBeenCalled();
    });
});
