import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { useTaskStore, type Project } from '@mindwtr/core';

import { LanguageProvider } from '../../../contexts/language-context';
import { runAfterTaskEditExit } from '../../Task/task-edit-session';
import { ProjectDetailsFields } from './ProjectDetailsFields';

const translations: Record<string, string> = {
    'projects.areaLabel': 'Area',
    'projects.create': 'Create',
    'projects.noArea': 'No area',
    'projects.parallel': 'Parallel',
    'projects.parallelTooltip': 'Parallel project',
    'projects.perSection': 'Per section',
    'projects.reviewAt': 'Review Date',
    'projects.reviewAtHint': 'Review reminders keep projects visible in Review.',
    'projects.repeatInvalidInterval': 'Enter a whole number from 1 to 1200.',
    'projects.repeatTaskConflict': 'Turn off repeats on active tasks before setting this project to repeat.',
    'recurrence.afterCompletion': 'Repeat after completion',
    'recurrence.repeatEvery': 'Repeat every',
    'recurrence.dayUnit': 'day(s)',
    'recurrence.weekUnit': 'week(s)',
    'recurrence.monthUnit': 'month(s)',
    'recurrence.yearUnit': 'year(s)',
    'common.save': 'Save',
    'settings.off': 'Off',
    'projects.sequenceMode': 'Flow Mode',
    'projects.sequential': 'Sequential',
    'projects.sequentialAcrossSections': 'Across sections',
    'projects.sequentialScope': 'Sequential Scope',
    'projects.sequentialTooltip': 'Sequential project',
    'projects.sequentialWithinSections': 'Within sections',
    'projects.statusLabel': 'Status',
    'status.active': 'Active',
    'status.someday': 'Someday',
    'status.waiting': 'Waiting',
    'taskEdit.dueDateLabel': 'Due Date',
    'taskEdit.startDateLabel': 'Start Date',
    'taskEdit.tagsLabel': 'Tags',
};

const t = (key: string) => translations[key] ?? key;

function buildProject(overrides: Partial<Project> = {}): Project {
    return {
        id: 'project-1',
        title: 'Launch site',
        status: 'active',
        color: '#3b82f6',
        order: 0,
        tagIds: [],
        createdAt: '2026-03-30T09:00:00',
        updatedAt: '2026-03-30T09:00:00',
        ...overrides,
    };
}

const defaultProps = {
    project: buildProject(),
    selectedAreaId: '__no_area__',
    sortedAreas: [],
    noAreaId: '__no_area__',
    t,
    tagDraft: '#cl',
    onTagDraftChange: vi.fn(),
    onCommitTags: vi.fn(),
    onNewArea: vi.fn(),
    onAreaChange: vi.fn(),
    flowMode: 'parallel' as const,
    onFlowModeChange: vi.fn(),
    sequentialScope: 'project' as Project['sequentialScope'],
    onSequentialScopeChange: vi.fn(),
    status: 'active' as Project['status'],
    onChangeStatus: vi.fn(),
    startDateValue: '',
    onStartDateChange: vi.fn(),
    dueDateValue: '',
    onDueDateChange: vi.fn(),
    onRepeatAfterChange: vi.fn(),
    reviewAtValue: '',
    onReviewAtChange: vi.fn(),
};

describe('ProjectDetailsFields', () => {
    it('validates and saves the count and unit together, keeping the draft on conflict', async () => {
        const save = vi.fn(async () => ({ success: false, error: 'PROJECT_REPEAT_TASK_RECURRENCE' }));
        render(<LanguageProvider><ProjectDetailsFields {...defaultProps} onRepeatAfterChange={save} /></LanguageProvider>);
        const repeat = screen.getByRole('textbox', { name: 'Repeat after completion' });
        const unit = screen.getByRole('combobox', { name: 'Repeat every' });
        expect(repeat).toHaveAttribute('placeholder', 'Off');
        expect(unit).toHaveValue('month');
        expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
        expect(Array.from(unit.querySelectorAll('option'), (option) => option.textContent))
            .toEqual(['day(s)', 'week(s)', 'month(s)', 'year(s)']);
        fireEvent.change(repeat, { target: { value: '1201' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));
        expect(screen.getByRole('alert')).toHaveTextContent('Enter a whole number from 1 to 1200.');
        expect(save).not.toHaveBeenCalled();
        fireEvent.change(repeat, { target: { value: '10' } });
        fireEvent.blur(repeat);
        fireEvent.change(unit, { target: { value: 'week' } });
        expect(save).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Turn off repeats on active tasks'));
        expect(save).toHaveBeenCalledExactlyOnceWith({ repeatAfterCount: 10, repeatAfterUnit: 'week' });
        expect(repeat).toHaveValue('10');
        expect(unit).toHaveValue('week');
        expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    });

    it('offers the Area picker and New area, but no Area manager: Areas are managed in Settings', () => {
        const onNewArea = vi.fn();
        render(<LanguageProvider><ProjectDetailsFields {...defaultProps} onNewArea={onNewArea} /></LanguageProvider>);
        fireEvent.click(screen.getByRole('button', { name: 'Create' }));
        expect(onNewArea).toHaveBeenCalledOnce();
        expect(screen.queryByRole('button', { name: /manage ?areas/i })).toBeNull();
    });

    it('displays a saved interval and clears both fields in one update', async () => {
        const save = vi.fn(async () => ({ success: true }));
        const { rerender } = render(<LanguageProvider>
            <ProjectDetailsFields {...defaultProps} project={buildProject({ repeatAfterCount: 3, repeatAfterUnit: 'year' })} onRepeatAfterChange={save} />
        </LanguageProvider>);
        const repeat = screen.getByRole('textbox', { name: 'Repeat after completion' });
        const unit = screen.getByRole('combobox', { name: 'Repeat every' });
        expect(repeat).toHaveValue('3');
        expect(unit).toHaveValue('year');
        fireEvent.change(repeat, { target: { value: '' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));
        rerender(<LanguageProvider><ProjectDetailsFields {...defaultProps} onRepeatAfterChange={save} /></LanguageProvider>);
        await waitFor(() => expect(screen.queryByRole('button', { name: 'Save' })).toBeNull());
        expect(save).toHaveBeenCalledExactlyOnceWith({ repeatAfterCount: undefined, repeatAfterUnit: undefined });
        expect(repeat).toHaveValue('');
        expect(unit).toHaveValue('month');
    });

    it('picks Parallel, Sequential or Per section, and shows the scope only for Sequential (#1429)', () => {
        const onFlowModeChange = vi.fn();
        const { rerender } = render(<LanguageProvider><ProjectDetailsFields {...defaultProps} onFlowModeChange={onFlowModeChange} /></LanguageProvider>);
        const select = screen.getByRole('combobox', { name: 'Flow Mode' });
        expect(Array.from((select as HTMLSelectElement).options).map((option) => option.textContent))
            .toEqual(['Parallel', 'Sequential', 'Per section']);
        fireEvent.change(select, { target: { value: 'perSection' } });
        expect(onFlowModeChange).toHaveBeenCalledWith('perSection');
        expect(screen.queryByText('Sequential Scope')).toBeNull();

        rerender(<LanguageProvider><ProjectDetailsFields {...defaultProps} flowMode="sequential" /></LanguageProvider>);
        expect(screen.getByText('Sequential Scope')).toBeInTheDocument();
        rerender(<LanguageProvider><ProjectDetailsFields {...defaultProps} flowMode="perSection" /></LanguageProvider>);
        expect((screen.getByRole('combobox', { name: 'Flow Mode' }) as HTMLSelectElement).value).toBe('perSection');
        expect(screen.queryByText('Sequential Scope')).toBeNull();
    });

    it('saves an explicit swatch and retries a refused durable save without losing its intent', async () => {
        const onColorChange = vi.fn().mockRejectedValueOnce(new Error('disk unavailable')).mockResolvedValue({ success: true });
        render(<LanguageProvider><ProjectDetailsFields {...defaultProps} onColorChange={onColorChange} /></LanguageProvider>);
        fireEvent.click(screen.getByRole('button', { name: 'Project color' }));
        fireEvent.click(screen.getByRole('button', { name: 'Project color: #3b82f6' }));
        await screen.findByRole('alert');
        expect(onColorChange).toHaveBeenLastCalledWith('#3b82f6');
        fireEvent.click(screen.getByRole('button', { name: 'common.retry' }));
        await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
        expect(onColorChange).toHaveBeenCalledTimes(2);
        expect(onColorChange).toHaveBeenLastCalledWith('#3b82f6');
    });

    it('resets only through the explicit Area color option', async () => {
        const onColorChange = vi.fn().mockResolvedValue({ success: true });
        render(<LanguageProvider><ProjectDetailsFields {...defaultProps} project={buildProject({ colorOverride: '#3b82f6' })} onColorChange={onColorChange} /></LanguageProvider>);
        fireEvent.click(screen.getByRole('button', { name: 'Project color' }));
        fireEvent.click(screen.getByRole('button', { name: 'Use Area color' }));
        await waitFor(() => expect(onColorChange).toHaveBeenCalledWith(null));
    });
    it('edits the review date in the app date field, empty when unset and in the chosen date format (#1556)', async () => {
        useTaskStore.setState({ settings: { ...useTaskStore.getState().settings, dateFormat: 'dmy' } });
        const onReviewAtChange = vi.fn();
        const { rerender } = render(<LanguageProvider><ProjectDetailsFields {...defaultProps} onReviewAtChange={onReviewAtChange} /></LanguageProvider>);
        const review = screen.getByLabelText('Review Date') as HTMLInputElement;
        expect(review.type).toBe('text');
        expect(review.value).toBe('');
        expect(document.querySelector('input[type="datetime-local"]')).toBeNull();

        fireEvent.change(review, { target: { value: '20/04/2027' } });
        fireEvent.blur(review);
        await waitFor(() => expect(onReviewAtChange).toHaveBeenLastCalledWith('2027-04-20'));

        rerender(<LanguageProvider><ProjectDetailsFields {...defaultProps} reviewAtValue="2027-04-20T09:30" onReviewAtChange={onReviewAtChange} /></LanguageProvider>);
        expect((screen.getByLabelText('Review Date') as HTMLInputElement).value).toBe('20/04/2027');
    });

    it('uses a compact responsive settings grid', () => {
        const { container } = render(
            <LanguageProvider>
                <ProjectDetailsFields {...defaultProps} />
            </LanguageProvider>
        );

        const grid = container.querySelector('[data-project-details-grid]');
        expect(grid).toHaveClass('sm:grid-cols-2', 'xl:grid-cols-4', '2xl:grid-cols-6');
        expect(screen.getByLabelText('Start Date')).toHaveClass('h-8');
        expect(screen.getByText('Review reminders keep projects visible in Review.')).toHaveClass('sr-only');
    });

    it('offers existing tag completions for the project tag field', async () => {
        render(
            <LanguageProvider>
                <ProjectDetailsFields
                    {...defaultProps}
                    tagSuggestions={['#client', '#creative']}
                />
            </LanguageProvider>
        );

        const tagInput = screen.getByRole('combobox', { name: 'Tags' }) as HTMLInputElement;
        tagInput.setSelectionRange(3, 3);

        fireEvent.keyUp(tagInput, { key: 'l' });
        await screen.findByRole('option', { name: '#client' });

        fireEvent.keyDown(tagInput, { key: 'ArrowDown' });
        fireEvent.keyDown(tagInput, { key: 'Enter' });

        expect(defaultProps.onTagDraftChange).toHaveBeenCalledWith('#client, ');
    });

    it('offers a start date beside the due date and reports what was typed', () => {
        const onStartDateChange = vi.fn();
        render(
            <LanguageProvider>
                <ProjectDetailsFields {...defaultProps} onStartDateChange={onStartDateChange} />
            </LanguageProvider>
        );

        const startInput = screen.getByLabelText('Start Date');
        expect(screen.getByLabelText('Due Date')).toBeTruthy();

        fireEvent.change(startInput, { target: { value: '2026-10-05' } });
        expect(onStartDateChange).toHaveBeenCalledWith('2026-10-05');
    });

    it.each([
        ['start date', 'Start Date', '12/25/27', 'onStartDateChange', '2027-12-25'],
        ['cleared review time', 'task.aria.reviewTime', '', 'onReviewAtChange', '2027-01-06'],
    ] as const)('saves a typed %s before the page changes from the menu or the app quits', (_name, label, typed, callback, saved) => {
        useTaskStore.setState({ settings: { dateFormat: 'mdy' } });
        const steps: string[] = [];
        render(
            <LanguageProvider>
                <ProjectDetailsFields
                    {...defaultProps}
                    reviewAtValue="2027-01-06T09:30"
                    {...{ [callback]: (value: string) => steps.push(value) }}
                />
            </LanguageProvider>
        );
        const field = screen.getByLabelText(label);
        act(() => field.focus());
        fireEvent.change(field, { target: { value: typed } });
        act(() => runAfterTaskEditExit(() => steps.push('leaves')));

        expect(steps).toEqual([saved, 'leaves']);
    });

    it('renders Project color as the last field in the project details grid', () => {
        const onColorChange = vi.fn().mockResolvedValue({ success: true });
        const { container, rerender } = render(
            <LanguageProvider>
                <ProjectDetailsFields {...defaultProps} onColorChange={onColorChange} />
            </LanguageProvider>
        );

        const assertColorFieldLast = () => {
            const grid = container.querySelector('[data-project-details-grid]');
            const reviewInput = screen.getByLabelText('Review Date');
            const colorButton = screen.getByRole('button', { name: 'Project color' });
            expect(grid).not.toBeNull();
            expect(grid?.lastElementChild?.contains(colorButton)).toBe(true);
            expect(reviewInput.compareDocumentPosition(colorButton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        };

        assertColorFieldLast();

        rerender(
            <LanguageProvider>
                <ProjectDetailsFields {...defaultProps} flowMode="sequential" onColorChange={onColorChange} />
            </LanguageProvider>
        );

        assertColorFieldLast();
    });
});
