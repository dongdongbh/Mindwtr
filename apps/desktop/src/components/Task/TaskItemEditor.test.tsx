import { fireEvent, render, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTaskDraft, type Area, type Task } from '@mindwtr/core';

import { TaskItemEditor } from './TaskItemEditor';
import { LanguageProvider } from '../../contexts/language-context';

type EditorAi = Parameters<typeof TaskItemEditor>[0]['ai'];


const createAi = (overrides: Partial<EditorAi> = {}): EditorAi => ({
    aiEnabled: true,
    isAIWorking: false,
    aiClarifyResponse: null,
    clarifyArea: undefined,
    aiError: null,
    aiBreakdownSteps: null,
    copilotSuggestion: null,
    copilotContext: undefined,
    copilotEstimate: undefined,
    copilotTags: [],
    pendingCopilotParts: [],
    resetCopilotDraft: vi.fn(),
    resetAiState: vi.fn(),
    clearAiBreakdown: vi.fn(),
    clearAiClarify: vi.fn(),
    applyCopilotPart: vi.fn(),
    applyCopilotSuggestion: vi.fn(),
    addBreakdownStepsToChecklist: vi.fn(),
    selectClarifyOption: vi.fn(),
    applyClarifySuggestion: vi.fn(),
    applyClarifyArea: vi.fn(),
    handleAIClarify: vi.fn(async () => undefined),
    handleAIBreakdown: vi.fn(async () => undefined),
    ...overrides,
});

const baseTask: Task = {
    id: 'task-1',
    title: 'Reserve acupuncture',
    status: 'next',
    tags: [],
    contexts: [],
    createdAt: '2026-05-01T00:00:00.000Z',
    updatedAt: '2026-05-01T00:00:00.000Z',
};

const translations: Record<string, string> = {
    'taskEdit.scheduling': 'Scheduling',
    'taskEdit.organization': 'Organization',
    'taskEdit.details': 'Details',
    'taskEdit.schedulingEmpty': 'No scheduling fields',
    'taskEdit.organizationEmpty': 'No organization fields',
    'taskEdit.detailsEmpty': 'No details fields',
    'areas.create': 'Create area',
    'areas.new': 'New area',
    'areas.search': 'Search areas',
    'areas.title': 'Areas',
    'common.none': 'None',
    'common.noMatches': 'No matches',
    'common.search': 'Search',
    'projects.addSection': 'Add section',
    'projects.create': 'Create project',
    'projects.new': 'New project',
    'projects.search': 'Search projects',
    'projects.title': 'Projects',
    'sections.search': 'Search sections',
    'taskEdit.areaLabel': 'Area',
    'taskEdit.locationLabel': 'Location',
    'taskEdit.noAreaOption': 'No Area',
    'taskEdit.noProjectOption': 'No Project',
    'taskEdit.noSectionOption': 'No Section',
    'taskEdit.sectionLabel': 'Section',
    'taskEdit.titleLabel': 'Task title',
    'task.destination': 'Destination',
    'taskEdit.editorLayoutHelpLabel': 'Editor layout help',
    'taskEdit.editorLayoutHelpText': 'You can customize which fields appear here in Settings -> GTD -> Task Editor Layout.',
    'task.aria.location': 'Location',
    'taskEdit.locationPlaceholder': 'Add location',
    'taskEdit.aiAssistant': 'AI assistant',
    'ai.working': 'Working...',
    'ai.breakdownTitle': 'Suggested steps',
    'ai.addSteps': 'Add steps',
    'ai.applySuggestion': 'Apply suggestion',
    'copilot.suggested': 'Suggested:',
    'copilot.applyHint': 'Click to apply',
    'copilot.applyAll': 'Apply all',
    'copilot.applied': 'Applied:',
    'common.delete': 'Delete',
    'common.save': 'Save',
    'common.cancel': 'Cancel',
    'viewSections.add': 'New section…',
    'viewSections.nameHint': 'Section name',
    'viewSections.namePlaceholder': 'Books to read',
    'viewSections.noSection': 'No section',
    'viewSections.somedaySection': 'Someday section',
    'status.done': 'Done',
    'reference.convertToAction': 'Convert to action',
};

const t = (key: string) => translations[key] ?? key;


Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
});

const createDataTransfer = (types: string[], files: File[] = []) =>
    ({ types, files }) as unknown as DataTransfer;

const baseProps: Parameters<typeof TaskItemEditor>[0] = {
    t,
    draft: createTaskDraft(baseTask),
    setField: vi.fn(),
    autoFocusTitle: false,
    ai: createAi({ aiEnabled: false }),
    timeEstimatesEnabled: false,
    projects: [],
    sections: [],
    areas: [],
    somedaySections: [],
    onCreateProject: vi.fn().mockResolvedValue(null),
    onCreateArea: vi.fn().mockResolvedValue(null),
    onCreateSection: vi.fn().mockResolvedValue(null),
    onCreateSomedaySection: vi.fn().mockResolvedValue(null),
    organizerFields: [],
    basicFieldsBeforeOrganizers: [],
    basicFieldsAfterOrganizers: [],
    schedulingFields: ['recurrence'],
    organizationFields: ['contexts'],
    detailsFields: ['description'],
    sectionCounts: {
        scheduling: 0,
        organization: 0,
        details: 0,
    },
    sectionOpenDefaults: {
        basic: true,
        scheduling: false,
        organization: false,
        details: false,
    },
    renderField: (fieldId) => <div>{`field:${fieldId}`}</div>,
    language: 'en',
    inputContexts: [],
    onCancel: vi.fn(),
    onSubmit: vi.fn(),
};

describe('TaskItemEditor', () => {
    beforeEach(() => {
        window.localStorage.clear();
    });

    it.each([false, true])('keeps configured fields once and in reading order (modal: %s)', (isModalEditor) => {
        const { getByText, getAllByText, getByRole } = render(
            <TaskItemEditor
                {...baseProps}
                isModalEditor={isModalEditor}
                basicFieldsBeforeOrganizers={['status']}
                basicFieldsAfterOrganizers={['description']}
                detailsFields={['checklist', 'attachments']}
                sectionOpenDefaults={{ basic: true, scheduling: true, organization: true, details: true }}
            />
        );

        for (const field of ['status', 'description', 'checklist', 'attachments', 'recurrence', 'contexts']) {
            expect(getAllByText(`field:${field}`)).toHaveLength(1);
        }
        const metadata = getByText('field:status');
        const content = getByText('field:checklist');
        const first = isModalEditor ? content : metadata;
        const second = isModalEditor ? metadata : content;
        expect(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

        fireEvent.click(getByRole('button', { name: /^Details/i }));
        expect(getByRole('button', { name: /^Details/i })).toHaveAttribute('aria-expanded', 'false');
        expect(getByText('field:description')).toBeVisible();
    });

    it.each([false, true])('shows when the task was captured below the fields, with the exact time on hover (modal: %s)', (isModalEditor) => {
        const createdAt = new Date(Date.now() - 50 * 3_600_000).toISOString();
        const view = render(<TaskItemEditor {...baseProps} isModalEditor={isModalEditor} createdAt={createdAt} />);
        const line = view.getByText('Captured 2 days ago');
        expect(line).toHaveAttribute('title', expect.stringMatching(/\d/));
        for (const section of view.getAllByRole('button', { name: /^Details|organization|scheduling/i })) {
            expect(section.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        }
        view.unmount();

        expect(render(<TaskItemEditor {...baseProps} isModalEditor={isModalEditor} />).queryByText(/^Captured /)).toBeNull();
    });

    it('assigns a Someday section without changing project or project-section membership', () => {
        const setField = vi.fn();
        const somedayTask: Task = {
            ...baseTask,
            status: 'someday',
            projectId: 'project-1',
            sectionId: 'project-section-1',
            viewSectionIds: { waiting: 'waiting-heading' },
        };
        const { getByRole } = render(
            <TaskItemEditor
                {...baseProps}
                draft={createTaskDraft(somedayTask)}
                setField={setField}
                somedaySections={[{ id: 'books', title: 'Books to read', order: 0 }]}
            />
        );

        fireEvent.change(getByRole('combobox', { name: 'Someday section' }), {
            target: { value: 'books' },
        });

        expect(setField).toHaveBeenCalledWith('viewSectionIds', {
            someday: 'books',
            waiting: 'waiting-heading',
        });
        expect(setField).not.toHaveBeenCalledWith('projectId', expect.anything());
        expect(setField).not.toHaveBeenCalledWith('sectionId', expect.anything());
    });

    it('creates and assigns a new Someday section from the assignment picker', async () => {
        const setField = vi.fn();
        const onCreateSomedaySection = vi.fn().mockResolvedValue('career');
        const somedayTask: Task = {
            ...baseTask,
            status: 'someday',
            viewSectionIds: { waiting: 'waiting-heading' },
        };
        const view = render(
            <LanguageProvider>
                <TaskItemEditor
                    {...baseProps}
                    draft={createTaskDraft(somedayTask)}
                    setField={setField}
                    onCreateSomedaySection={onCreateSomedaySection}
                />
            </LanguageProvider>
        );

        fireEvent.change(view.getByRole('combobox', { name: 'Someday section' }), {
            target: { value: '__new-someday-section__' },
        });
        fireEvent.change(view.getByPlaceholderText('Books to read'), {
            target: { value: 'Career ideas' },
        });
        fireEvent.click(within(view.getByRole('dialog')).getByRole('button', { name: 'Save' }));

        await waitFor(() => {
            expect(onCreateSomedaySection).toHaveBeenCalledWith('Career ideas');
            expect(setField).toHaveBeenCalledWith('viewSectionIds', {
                someday: 'career',
                waiting: 'waiting-heading',
            });
        });
    });

    it('keeps empty optional sections collapsed when their defaults are off', () => {
        const { getByRole, queryByText } = render(<TaskItemEditor {...baseProps} />);

        expect(getByRole('button', { name: /^Scheduling/i })).toHaveAttribute('aria-expanded', 'false');
        expect(getByRole('button', { name: /^Organization/i })).toHaveAttribute('aria-expanded', 'false');
        expect(getByRole('button', { name: /^Details/i })).toHaveAttribute('aria-expanded', 'false');

        expect(queryByText('field:recurrence')).not.toBeInTheDocument();
        expect(queryByText('field:contexts')).not.toBeInTheDocument();
        expect(queryByText('field:description')).not.toBeInTheDocument();
        expect(queryByText('Location')).not.toBeInTheDocument();
    });

    it('opens populated sections and honors open defaults for empty sections', () => {
        const { getByRole, getByText } = render(
            <TaskItemEditor
                {...baseProps}
                sectionCounts={{ scheduling: 1, organization: 0, details: 1 }}
                sectionOpenDefaults={{ ...baseProps.sectionOpenDefaults, organization: true }}
            />
        );

        for (const name of [/^Scheduling/i, /^Organization/i, /^Details/i]) {
            expect(getByRole('button', { name })).toHaveAttribute('aria-expanded', 'true');
        }
        for (const field of ['recurrence', 'contexts', 'description']) {
            expect(getByText(`field:${field}`)).toBeVisible();
        }
    });

    it('keeps manual section choices for the rest of the editing session', () => {
        const props = { ...baseProps, sectionCounts: { scheduling: 1, organization: 0, details: 0 } };
        const { getByRole, rerender } = render(<TaskItemEditor {...props} />);
        fireEvent.click(getByRole('button', { name: /^Scheduling/i }));
        rerender(<TaskItemEditor {...props} sectionCounts={{ scheduling: 2, organization: 1, details: 0 }} />);

        expect(getByRole('button', { name: /^Scheduling/i })).toHaveAttribute('aria-expanded', 'false');
        expect(getByRole('button', { name: /^Organization/i })).toHaveAttribute('aria-expanded', 'false');
    });

    it('does not render optional sections that have no fields', () => {
        const { getByRole, queryByRole } = render(
            <TaskItemEditor
                {...baseProps}
                schedulingFields={[]}
                organizationFields={['contexts']}
                detailsFields={[]}
                sectionCounts={{ scheduling: 0, organization: 0, details: 0 }}
            />
        );

        expect(queryByRole('button', { name: /^Scheduling/i })).not.toBeInTheDocument();
        expect(getByRole('button', { name: /^Organization/i })).toBeInTheDocument();
        expect(queryByRole('button', { name: /Details/i })).not.toBeInTheDocument();
    });

    it('shows a visible loading label while AI is working', () => {
        const { getByRole, getByText } = render(
            <TaskItemEditor {...baseProps} ai={createAi({ isAIWorking: true })} />
        );

        expect(getByRole('button', { name: 'AI assistant' })).toBeDisabled();
        expect(getByText('Working...')).toBeInTheDocument();
    });

    it('calls the edit-mode delete action when provided', () => {
        const onDeleteTask = vi.fn();
        const { getByRole } = render(
            <TaskItemEditor
                {...baseProps}
                onDeleteTask={onDeleteTask}
            />
        );

        fireEvent.click(getByRole('button', { name: 'Delete' }));

        expect(onDeleteTask).toHaveBeenCalledTimes(1);
    });

    it('calls the title-row done action when provided', () => {
        const onMarkDone = vi.fn();
        const { getByRole } = render(
            <TaskItemEditor
                {...baseProps}
                onMarkDone={onMarkDone}
            />
        );

        const doneButton = getByRole('button', { name: 'Done' });
        expect(doneButton).toHaveAttribute('aria-pressed', 'false');
        expect(doneButton).toHaveClass('focus-visible:ring-2');
        expect(doneButton).not.toHaveClass('focus:ring-2');
        fireEvent.click(doneButton);

        expect(onMarkDone).toHaveBeenCalledTimes(1);
    });

    it('keeps the secondary Convert to action shortcut for Reference', () => {
        const setField = vi.fn();
        const referenceTask: Task = {
            ...baseTask,
            status: 'reference',
        };
        const { getByRole } = render(
            <TaskItemEditor
                {...baseProps}
                draft={createTaskDraft(referenceTask)}
                setField={setField}
            />
        );

        fireEvent.click(getByRole('button', { name: 'Convert to action' }));

        expect(setField).toHaveBeenCalledWith('status', 'next');
    });

    it('requests a completion time when the title-row done action is right-clicked', () => {
        const onMarkDone = vi.fn();
        const onRequestBackdatedComplete = vi.fn();
        const { getByRole } = render(
            <TaskItemEditor
                {...baseProps}
                onMarkDone={onMarkDone}
                onRequestBackdatedComplete={onRequestBackdatedComplete}
            />
        );

        fireEvent.contextMenu(getByRole('button', { name: 'Done' }));

        expect(onRequestBackdatedComplete).toHaveBeenCalledTimes(1);
        expect(onMarkDone).not.toHaveBeenCalled();
    });

    it('emphasizes the task title field in the editor header', () => {
        const { getByRole } = render(<TaskItemEditor {...baseProps} />);

        expect(getByRole('combobox', { name: 'Task title' })).toHaveClass(
            'text-lg',
            'font-semibold',
            'text-foreground',
            'focus-visible:ring-2'
        );
    });

    it('shows task editor layout help in an inline popover and removes the icon once dismissed', () => {
        const { getByRole, getByText, queryByRole, queryByText, unmount } = render(<TaskItemEditor {...baseProps} />);

        fireEvent.click(getByRole('button', { name: 'Editor layout help' }));

        expect(getByText('You can customize which fields appear here in Settings -> GTD -> Task Editor Layout.')).toBeInTheDocument();

        fireEvent.click(getByRole('button', { name: 'Editor layout help' }));

        expect(queryByText('You can customize which fields appear here in Settings -> GTD -> Task Editor Layout.')).not.toBeInTheDocument();
        expect(queryByRole('button', { name: 'Editor layout help' })).not.toBeInTheDocument();

        unmount();
        const remounted = render(<TaskItemEditor {...baseProps} />);
        expect(remounted.queryByRole('button', { name: 'Editor layout help' })).not.toBeInTheDocument();
        expect(remounted.getByRole('button', { name: 'onboarding.help: Details' })).toBeInTheDocument();
    });

    it('dismisses section contextual help without hiding other editor help buttons', () => {
        const { getByRole, queryByRole } = render(<TaskItemEditor {...baseProps} />);

        fireEvent.click(getByRole('button', { name: 'onboarding.help: Details' }));
        fireEvent.click(getByRole('button', { name: 'common.dismiss' }));

        expect(queryByRole('button', { name: 'onboarding.help: Details' })).not.toBeInTheDocument();
        expect(getByRole('button', { name: 'Editor layout help' })).toBeInTheDocument();

        fireEvent.click(getByRole('button', { name: /^Scheduling/i }));
        expect(getByRole('button', { name: 'onboarding.help: Scheduling' })).toBeInTheDocument();
    });

    it('keeps the configured area order through search without mutating the supplied areas (#1217)', () => {
        const makeArea = (id: string, name: string, order: number, deletedAt?: string): Area => ({
            id,
            name,
            order,
            createdAt: '2026-05-01T00:00:00.000Z',
            updatedAt: '2026-05-01T00:00:00.000Z',
            deletedAt,
        });
        const areas = Object.freeze([
            makeArea('apple', 'Apple', 1),
            makeArea('azure', 'Azure', 1),
            makeArea('deleted', 'Archived area', -1, '2026-05-02T00:00:00.000Z'),
            makeArea('zebra', 'Zebra', 0),
            makeArea('z-unset', 'Zed unset', Number.NaN),
            makeArea('a-unset', 'Alpha unset', Number.NaN),
        ]) as unknown as Area[];
        const originalIds = areas.map((area) => area.id);
        const { getAllByRole, getByRole, queryByRole } = render(
            <TaskItemEditor
                {...baseProps}
                areas={areas}
                organizerFields={['area']}
            />
        );

        fireEvent.click(getByRole('button', { name: 'Destination' }));
        expect(getAllByRole('option').map((option) => option.textContent))
            .toEqual(['None', 'Zebra', 'Apple', 'Azure', 'Alpha unset', 'Zed unset']);


        const areaMatches = () => within(getByRole('group', { name: 'areas.manage' })).getAllByRole('option')
            .map((option) => option.textContent);
        fireEvent.change(getByRole('textbox', { name: 'Search' }), { target: { value: 'a' } });
        expect(areaMatches()).toEqual(['Zebra', 'Apple', 'Azure', 'Alpha unset']);
        fireEvent.change(getByRole('textbox', { name: 'Search' }), { target: { value: 'az' } });
        expect(areaMatches()).toEqual(['Azure']);
        expect(queryByRole('option', { name: 'Archived area' })).not.toBeInTheDocument();
        expect(areas.map((area) => area.id)).toEqual(originalIds);
    });

    it('uses stronger weight for organization field labels without changing label size', () => {
        const { getByText } = render(
            <TaskItemEditor
                {...baseProps}
                organizerFields={['area', 'project', 'section']}
            />
        );

        ['Destination'].forEach((label) => {
            expect(getByText(label)).toHaveClass('text-xs', 'font-semibold');
            expect(getByText(label)).not.toHaveClass('font-medium');
        });
    });

    it('does not show a delete action without an edit-mode delete handler', () => {
        const { queryByRole } = render(<TaskItemEditor {...baseProps} />);

        expect(queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
    });
});

describe('TaskItemEditor AI panels', () => {
    it('renders nothing from the AI hook while AI is disabled', () => {
        const { queryByRole, queryByText } = render(
            <TaskItemEditor
                {...baseProps}
                ai={createAi({ aiEnabled: false, aiError: 'Rate limited', aiBreakdownSteps: ['Step one'] })}
            />
        );

        expect(queryByRole('button', { name: 'AI assistant' })).not.toBeInTheDocument();
        expect(queryByText('Rate limited')).not.toBeInTheDocument();
        expect(queryByText('Suggested steps')).not.toBeInTheDocument();
    });

    it('lists breakdown steps and turns them into checklist items', () => {
        const addBreakdownStepsToChecklist = vi.fn();
        const clearAiBreakdown = vi.fn();
        const { getByText } = render(
            <TaskItemEditor
                {...baseProps}
                ai={createAi({
                    aiBreakdownSteps: ['Call the clinic', 'Book a slot'],
                    addBreakdownStepsToChecklist,
                    clearAiBreakdown,
                })}
            />
        );

        const panel = getByText('Suggested steps').parentElement!;
        expect(within(panel).getByText('1. Call the clinic')).toBeInTheDocument();
        expect(within(panel).getByText('2. Book a slot')).toBeInTheDocument();

        fireEvent.click(within(panel).getByRole('button', { name: 'Add steps' }));
        expect(addBreakdownStepsToChecklist).toHaveBeenCalledTimes(1);

        fireEvent.click(within(panel).getByRole('button', { name: 'Cancel' }));
        expect(clearAiBreakdown).toHaveBeenCalledTimes(1);
    });

    it('offers each clarify option and the suggested action', () => {
        const selectClarifyOption = vi.fn();
        const applyClarifySuggestion = vi.fn();
        const { getByText } = render(
            <TaskItemEditor
                {...baseProps}
                ai={createAi({
                    aiClarifyResponse: {
                        question: 'What does done look like?',
                        options: [
                            { label: 'Book it', action: 'Book the acupuncture slot' },
                            { label: 'Ask first', action: 'Ask about availability' },
                        ],
                        suggestedAction: { title: 'Book the acupuncture slot' },
                    },
                    selectClarifyOption,
                    applyClarifySuggestion,
                })}
            />
        );

        const panel = getByText('What does done look like?').parentElement!;

        fireEvent.click(within(panel).getByRole('button', { name: 'Ask first' }));
        expect(selectClarifyOption).toHaveBeenCalledWith('Ask about availability');

        fireEvent.click(within(panel).getByRole('button', { name: 'Apply suggestion' }));
        expect(applyClarifySuggestion).toHaveBeenCalledTimes(1);
    });

    it('applies one suggested part per chip, and the rest through apply all', () => {
        const applyCopilotPart = vi.fn();
        const applyCopilotSuggestion = vi.fn();
        const { getByRole } = render(
            <TaskItemEditor
                {...baseProps}
                timeEstimatesEnabled
                ai={createAi({
                    copilotSuggestion: { context: '@phone', timeEstimate: '15min', tags: ['#health'] },
                    pendingCopilotParts: [
                        { kind: 'context', value: '@phone' },
                        { kind: 'timeEstimate', value: '15min' },
                        { kind: 'tag', value: '#health' },
                    ],
                    applyCopilotPart,
                    applyCopilotSuggestion,
                })}
            />
        );

        fireEvent.click(getByRole('button', { name: '#health' }));
        expect(applyCopilotPart).toHaveBeenCalledTimes(1);
        expect(applyCopilotPart).toHaveBeenCalledWith({ kind: 'tag', value: '#health' });
        expect(applyCopilotSuggestion).not.toHaveBeenCalled();

        fireEvent.click(getByRole('button', { name: 'Apply all' }));
        expect(applyCopilotSuggestion).toHaveBeenCalledTimes(1);
    });

    it('keeps the unapplied parts suggestible beside the applied summary', () => {
        const { getByRole, getByText, queryByRole } = render(
            <TaskItemEditor
                {...baseProps}
                timeEstimatesEnabled
                ai={createAi({
                    copilotSuggestion: { context: '@phone', timeEstimate: '15min' },
                    copilotContext: '@phone',
                    pendingCopilotParts: [{ kind: 'timeEstimate', value: '15min' }],
                })}
            />
        );

        expect(getByRole('button', { name: '15min' })).toBeInTheDocument();
        expect(queryByRole('button', { name: '@phone' })).not.toBeInTheDocument();

        expect(queryByRole('button', { name: 'Apply all' })).not.toBeInTheDocument();
        expect(getByText(/Applied:/)).toHaveTextContent('@phone');
    });

    it('drops the suggestion row once every part is applied', () => {
        const { getByText, queryByRole } = render(
            <TaskItemEditor
                {...baseProps}
                timeEstimatesEnabled
                ai={createAi({
                    copilotSuggestion: { context: '@phone' },
                    copilotContext: '@phone',
                    copilotEstimate: '15min',
                    pendingCopilotParts: [],
                })}
            />
        );

        expect(queryByRole('button', { name: '@phone' })).not.toBeInTheDocument();
        const applied = getByText(/Applied:/);
        expect(applied).toHaveTextContent('@phone');
        expect(applied).toHaveTextContent('15min');
    });

    it('shows the AI error text when a request fails', () => {
        const { getByText } = render(
            <TaskItemEditor {...baseProps} ai={createAi({ aiError: 'Rate limited by the provider' })} />
        );

        expect(getByText('Rate limited by the provider')).toBeInTheDocument();
    });
});

describe('TaskItemEditor file drop', () => {
    it('ignores a task drag (non-Files dataTransfer types) so calendar/sidebar dragging still works', () => {
        const onFilesDropped = vi.fn();
        const { container } = render(<TaskItemEditor {...baseProps} onFilesDropped={onFilesDropped} />);
        const form = container.querySelector('form')!;

        const dataTransfer = createDataTransfer(['application/x-mindwtr-task']);
        fireEvent.dragOver(form, { dataTransfer });
        fireEvent.drop(form, { dataTransfer });

        expect(onFilesDropped).not.toHaveBeenCalled();
    });

    it('attaches OS files dropped anywhere on the editor', () => {
        const onFilesDropped = vi.fn();
        const file = new File(['hi'], 'a.txt');
        const { container } = render(<TaskItemEditor {...baseProps} onFilesDropped={onFilesDropped} />);
        const form = container.querySelector('form')!;

        const dataTransfer = createDataTransfer(['Files'], [file]);
        fireEvent.dragOver(form, { dataTransfer });
        fireEvent.drop(form, { dataTransfer });

        expect(onFilesDropped).toHaveBeenCalledWith([file]);
    });

});

describe('TaskItemEditor two-column resizing and flexible field sections (#1635)', () => {
    it('renders a resizable column divider in two-column modal mode and persists keyboard and reset changes', () => {
        window.localStorage.clear();
        const { getByTestId, unmount } = render(
            <TaskItemEditor
                {...baseProps}
                isModalEditor
                basicFieldsBeforeOrganizers={['status']}
                detailsFields={['description']}
                sectionOpenDefaults={{ basic: true, scheduling: false, organization: false, details: true }}
            />
        );

        const divider = getByTestId('task-editor-column-divider');
        expect(divider).toHaveAttribute('role', 'separator');
        expect(divider).toHaveAttribute('aria-valuenow', '380');

        fireEvent.keyDown(divider, { key: 'ArrowLeft' });
        expect(divider).toHaveAttribute('aria-valuenow', '404');
        expect(window.localStorage.getItem('mindwtr:desktop:taskEditorRightColumnWidth:v1')).toBe('404');

        fireEvent.keyDown(divider, { key: 'ArrowRight' });
        expect(divider).toHaveAttribute('aria-valuenow', '380');

        fireEvent.keyDown(divider, { key: 'ArrowLeft', shiftKey: true });
        expect(divider).toHaveAttribute('aria-valuenow', '428');

        unmount();

        const second = render(
            <TaskItemEditor
                {...baseProps}
                isModalEditor
                basicFieldsBeforeOrganizers={['status']}
                detailsFields={['description']}
                sectionOpenDefaults={{ basic: true, scheduling: false, organization: false, details: true }}
            />
        );
        const restoredDivider = second.getByTestId('task-editor-column-divider');
        expect(restoredDivider).toHaveAttribute('aria-valuenow', '428');

        fireEvent.doubleClick(restoredDivider);
        expect(restoredDivider).toHaveAttribute('aria-valuenow', '380');
        expect(window.localStorage.getItem('mindwtr:desktop:taskEditorRightColumnWidth:v1')).toBeNull();
    });

    it('hides the column divider in inline mode and when the right column has no content', () => {
        const inlineView = render(
            <TaskItemEditor
                {...baseProps}
                isModalEditor={false}
                basicFieldsBeforeOrganizers={['status']}
                detailsFields={['description']}
            />
        );
        expect(inlineView.queryByTestId('task-editor-column-divider')).not.toBeInTheDocument();
        inlineView.unmount();

        const singleColumnModal = render(
            <TaskItemEditor
                {...baseProps}
                isModalEditor
                schedulingFields={[]}
                organizationFields={[]}
                detailsFields={['status', 'description']}
                sectionOpenDefaults={{ basic: true, scheduling: false, organization: false, details: true }}
            />
        );
        expect(singleColumnModal.queryByTestId('task-editor-column-divider')).not.toBeInTheDocument();
    });

    it('renders status, destination, and project section when assigned to non-basic sections', () => {
        const projectTask: Task = {
            ...baseTask,
            projectId: 'proj-1',
            sectionId: 'sec-1',
        };
        const { getByText, getByRole } = render(
            <TaskItemEditor
                {...baseProps}
                isModalEditor
                draft={createTaskDraft(projectTask)}
                projects={[{
                    id: 'proj-1',
                    title: 'Alpha',
                    status: 'active',
                    color: '#3b82f6',
                    order: 0,
                    tagIds: [],
                    createdAt: '2026-03-01T00:00:00.000Z',
                    updatedAt: '2026-03-01T00:00:00.000Z',
                }]}
                sections={[{
                    id: 'sec-1',
                    projectId: 'proj-1',
                    title: 'Phase 1',
                    order: 0,
                    createdAt: '2026-03-01T00:00:00.000Z',
                    updatedAt: '2026-03-01T00:00:00.000Z',
                }]}
                detailsFields={['status', 'project', 'section']}
                organizationFields={['tags']}
                sectionOpenDefaults={{ basic: true, scheduling: false, organization: true, details: true }}
            />
        );

        expect(getByText('field:status')).toBeInTheDocument();
        expect(getByRole('button', { name: 'Destination' })).toBeInTheDocument();
        expect(getByRole('button', { name: 'Phase 1' })).toBeInTheDocument();
    });

    it('groups consecutive date fields in a responsive grid row while preserving configured field order', () => {
        const { getAllByTestId } = render(
            <TaskItemEditor
                {...baseProps}
                isModalEditor
                basicFieldsBeforeOrganizers={['status', 'dueDate', 'startTime']}
                detailsFields={['description', 'reviewAt', 'startTime', 'dueDate', 'checklist']}
                sectionOpenDefaults={{ basic: true, scheduling: false, organization: false, details: true }}
            />
        );

        const dateRows = getAllByTestId('task-editor-date-row');
        expect(dateRows).toHaveLength(2);
        expect(dateRows[0].className).toContain('grid-cols-[repeat(auto-fit,minmax(min(14.5rem,100%),1fr))]');
        expect(Array.from(dateRows[0].children).map((child) => child.textContent)).toEqual([
            'field:reviewAt',
            'field:startTime',
            'field:dueDate',
        ]);
        expect(Array.from(dateRows[1].children).map((child) => child.textContent)).toEqual([
            'field:dueDate',
            'field:startTime',
        ]);
    });

    it('does not wrap single or non-consecutive date fields in a date row', () => {
        const { queryByTestId, getByText } = render(
            <TaskItemEditor
                {...baseProps}
                isModalEditor
                detailsFields={['startTime', 'recurrence', 'dueDate']}
                schedulingFields={['reviewAt']}
                sectionOpenDefaults={{ basic: true, scheduling: true, organization: false, details: true }}
            />
        );

        expect(queryByTestId('task-editor-date-row')).not.toBeInTheDocument();
        expect(getByText('field:startTime')).toBeInTheDocument();
        expect(getByText('field:recurrence')).toBeInTheDocument();
        expect(getByText('field:dueDate')).toBeInTheDocument();
        expect(getByText('field:reviewAt')).toBeInTheDocument();
    });

    it('opens Details by default in Pop-up mode even when empty, while keeping empty right-column sections collapsed', () => {
        const { getByRole, getByText } = render(
            <TaskItemEditor
                {...baseProps}
                isModalEditor
                basicFieldsBeforeOrganizers={['status']}
                schedulingFields={['startTime']}
                organizationFields={['tags']}
                detailsFields={['description']}
                sectionCounts={{ scheduling: 0, organization: 0, details: 0 }}
                sectionOpenDefaults={{ basic: true, scheduling: false, organization: false, details: false }}
            />
        );

        expect(getByRole('button', { name: /^Details/i })).toHaveAttribute('aria-expanded', 'true');
        expect(getByText('field:description')).toBeVisible();
        expect(getByRole('button', { name: /^Scheduling/i })).toHaveAttribute('aria-expanded', 'false');
        expect(getByRole('button', { name: /^Organization/i })).toHaveAttribute('aria-expanded', 'false');
    });

    it('auto-opens the first right-column section in Pop-up mode when no Basic fields remain on the right', () => {
        const { getByRole, getByText } = render(
            <TaskItemEditor
                {...baseProps}
                isModalEditor
                basicFieldsBeforeOrganizers={[]}
                organizerFields={[]}
                basicFieldsAfterOrganizers={[]}
                schedulingFields={['startTime']}
                organizationFields={['tags']}
                detailsFields={['status', 'description']}
                sectionCounts={{ scheduling: 0, organization: 0, details: 0 }}
                sectionOpenDefaults={{ basic: true, scheduling: false, organization: false, details: false }}
            />
        );

        expect(getByRole('button', { name: /^Details/i })).toHaveAttribute('aria-expanded', 'true');
        expect(getByRole('button', { name: /^Scheduling/i })).toHaveAttribute('aria-expanded', 'true');
        expect(getByText('field:startTime')).toBeVisible();
        expect(getByRole('button', { name: /^Organization/i })).toHaveAttribute('aria-expanded', 'false');
    });
});
