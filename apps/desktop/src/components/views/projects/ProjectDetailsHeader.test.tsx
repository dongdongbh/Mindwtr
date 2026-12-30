import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { configureDateFormatting, type Project } from '@mindwtr/core';

import { ProjectDetailsHeader } from './ProjectDetailsHeader';
import { expectMenuArrowKeys } from '../../../test/menu-keyboard';
import { useUiStore } from '../../../store/ui-store';

const translations: Record<string, string> = {
    'common.delete': 'Delete',
    'projects.archive': 'Archive',
    'projects.complete': 'Complete',
    'projects.cancel': 'Cancel project',
    'projects.details': 'Details',
    'projects.duplicate': 'Duplicate',
    'projects.convertToSection': 'Convert to section…',
    'projects.noActiveTasks': 'No active tasks',
    'projects.parallel': 'Parallel',
    'projects.projectTypeHelpLabel': 'Project type help',
    'projects.projectTypeHelpText': 'Sequential projects surface one available action at a time. Parallel projects can surface multiple independent Next tasks.',
    'projects.reviewAt': 'Review Date',
    'projects.reactivate': 'Reactivate',
    'projects.sequential': 'Sequential',
    'projects.title': 'Project title',
    'process.remaining': 'remaining',
    'status.active': 'Active',
    'status.archived': 'Archived',
    'status.done': 'Done',
    'status.waiting': 'Waiting',
    'taskEdit.details': 'Details',
    'taskEdit.dueDateLabel': 'Due Date',
    'taskEdit.moreOptions': 'More options',
    'taskEdit.startDateLabel': 'Start Date',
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

const openMenu = () => fireEvent.click(screen.getByRole('button', { name: /^More options: / }));

describe('ProjectDetailsHeader', () => {
    it.each([
        ['English', { language: 'en', systemLocale: 'en-US' }, 'Due Date: Dec 24'],
        ['German', { language: 'de', systemLocale: 'de-DE' }, 'Due Date: 24. Dez.'],
        ['Persian', { language: 'fa', systemLocale: 'fa-IR', calendarSystem: 'jalali' }, 'Due Date: 3 دی'],
    ])('shows the due date in the %s order and calendar', (_name, config, expected) => {
        configureDateFormatting(config);
        try {
            render(<ProjectDetailsHeader
                project={buildProject()} projectColor="#2563eb" isSequential={false} dueDate="2026-12-24"
                editTitle="Launch site" onEditTitleChange={vi.fn()} onCommitTitle={vi.fn()} onResetTitle={vi.fn()}
                detailsExpanded={false} onToggleDetails={vi.fn()} onDuplicate={vi.fn()}
                onArchive={vi.fn()} onReactivate={vi.fn()} onDelete={vi.fn()} t={t}
            />);
            expect(screen.getByText(expected)).toBeInTheDocument();
        } finally {
            configureDateFormatting({ systemLocale: 'en-US' });
        }
    });

    it('grows a wrapped title when its available width changes and releases the observer', () => {
        const resizes: (() => void)[] = [];
        const disconnect = vi.fn();
        vi.stubGlobal('ResizeObserver', class {
            constructor(callback: ResizeObserverCallback) { resizes.push(() => callback([], {} as ResizeObserver)); }
            observe = vi.fn();
            disconnect = disconnect;
        });
        try {
            const view = render(<ProjectDetailsHeader
                project={buildProject()} projectColor="#2563eb" isSequential={false}
                editTitle="A long project title" onEditTitleChange={vi.fn()} onCommitTitle={vi.fn()} onResetTitle={vi.fn()}
                detailsExpanded={false} onToggleDetails={vi.fn()} onDuplicate={vi.fn()}
                onArchive={vi.fn()} onReactivate={vi.fn()} onDelete={vi.fn()} t={t}
            />);
            const title = screen.getByRole('textbox', { name: 'Project title' });
            Object.defineProperty(title, 'clientWidth', { configurable: true, value: 200 });
            Object.defineProperty(title, 'scrollHeight', { configurable: true, value: 96 });
            act(() => resizes.forEach((resize) => resize()));
            expect(title).toHaveStyle({ height: '96px' });
            view.unmount();
            expect(disconnect).toHaveBeenCalledTimes(resizes.length);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('steps through the project actions menu with arrow keys', () => {
        render(<ProjectDetailsHeader
            project={buildProject()} projectColor="#2563eb" isSequential={false}
            editTitle="Launch site" onEditTitleChange={vi.fn()} onCommitTitle={vi.fn()} onResetTitle={vi.fn()}
            detailsExpanded={false} onToggleDetails={vi.fn()} onDuplicate={vi.fn()}
            onArchive={vi.fn()} onReactivate={vi.fn()} onDelete={vi.fn()} t={t}
        />);
        openMenu();
        expectMenuArrowKeys(screen.getByRole('menu'));
    });

    it('keeps conversion visible with a reason when blocked', () => {
        const onConvertToSection = vi.fn();
        render(<ProjectDetailsHeader
            project={buildProject()} projectColor="#2563eb" isSequential={false}
            editTitle="Launch site" onEditTitleChange={vi.fn()} onCommitTitle={vi.fn()} onResetTitle={vi.fn()}
            detailsExpanded={false} onToggleDetails={vi.fn()} onDuplicate={vi.fn()}
            onConvertToSection={onConvertToSection} convertToSectionBlockedReason="Remove attachments first."
            onArchive={vi.fn()} onReactivate={vi.fn()} onDelete={vi.fn()} t={t}
        />);
        openMenu();
        const action = screen.getByRole('menuitem', { name: 'Convert to section…' });
        expect(action).toBeDisabled();
        expect(action).toHaveAccessibleDescription('Remove attachments first.');
        fireEvent.click(action);
        expect(onConvertToSection).not.toHaveBeenCalled();
    });
    it('discards a project title edit on Escape and still commits later edits', () => {
        const project = buildProject();
        const onCommitTitle = vi.fn();
        const onResetTitle = vi.fn();

        function EditableHeader() {
            const [editTitle, setEditTitle] = useState(project.title);
            return (
                <ProjectDetailsHeader
                    project={project}
                    projectColor="#2563eb"
                    isSequential={false}
                    editTitle={editTitle}
                    onEditTitleChange={setEditTitle}
                    onCommitTitle={onCommitTitle}
                    onResetTitle={() => {
                        onResetTitle();
                        setEditTitle(project.title);
                    }}
                    detailsExpanded={false}
                    onToggleDetails={vi.fn()}
                    onDuplicate={vi.fn()}
                    onArchive={vi.fn()}
                    onReactivate={vi.fn()}
                    onDelete={vi.fn()}
                    t={t}
                />
            );
        }

        render(<EditableHeader />);
        const title = screen.getByRole('textbox', { name: 'Project title' });
        title.focus();
        fireEvent.change(title, { target: { value: 'Discarded rename' } });
        fireEvent.keyDown(title, { key: 'Escape' });

        expect(title).toHaveValue('Launch site');
        expect(onResetTitle).toHaveBeenCalledTimes(1);
        expect(onCommitTitle).not.toHaveBeenCalled();

        title.focus();
        fireEvent.change(title, { target: { value: 'New title on blur' } });
        title.blur();
        expect(onCommitTitle).toHaveBeenCalledTimes(1);

        title.focus();
        fireEvent.change(title, { target: { value: 'New title on Enter' } });
        fireEvent.keyDown(title, { key: 'Enter' });
        expect(onCommitTitle).toHaveBeenCalledTimes(2);
    });

    it('keeps only essential project summary metadata visible and exposes details from the menu', () => {
        const onToggleDetails = vi.fn();
        const project = buildProject({
            status: 'waiting',
            tagIds: ['#client'],
            startDate: '2026-03-24',
            dueDate: '2026-03-28',
            reviewAt: '2026-03-30T09:00:00',
        });

        render(
            <ProjectDetailsHeader
                project={project}
                projectColor="#2563eb"
                areaLabel="Ops"
                isSequential
                dueDate={project.dueDate}
                reviewAt={project.reviewAt}
                editTitle={project.title}
                onEditTitleChange={vi.fn()}
                onCommitTitle={vi.fn()}
                onResetTitle={vi.fn()}
                detailsExpanded={false}
                onToggleDetails={onToggleDetails}
                onDuplicate={vi.fn()}
                onArchive={vi.fn()}
                onReactivate={vi.fn()}
                onDelete={vi.fn()}
                projectProgress={{ total: 5, doneCount: 2, remainingCount: 3 }}
                t={t}
            />
        );

        expect(screen.getByDisplayValue('Launch site')).toHaveAttribute('title', 'Launch site');
        expect(screen.getByDisplayValue('Launch site').tagName).toBe('TEXTAREA');
        screen.getByText('Waiting');
        screen.getByText('Ops');
        screen.getByText('Due Date: Mar 28');
        screen.getByText('2/5 Done • 3 remaining');
        expect(screen.queryByText('Sequential')).not.toBeInTheDocument();
        expect(screen.queryByText('Start Date: Mar 24')).not.toBeInTheDocument();
        expect(screen.queryByText('Review Date: Mar 30')).not.toBeInTheDocument();
        expect(screen.queryByText('#client')).not.toBeInTheDocument();
        const progress = screen.getByRole('progressbar', { name: 'Done' });
        expect(progress).toHaveAttribute('value', '2');
        expect(progress).toHaveAttribute('max', '5');

        const details = screen.getByRole('button', { name: 'Details' });
        expect(details).toHaveAttribute('aria-expanded', 'false');
        expect(details).toHaveAttribute('aria-controls', 'project-details-fields');
        expect(screen.queryByRole('button', { name: 'Duplicate' })).not.toBeInTheDocument();

        fireEvent.click(details);
        expect(onToggleDetails).toHaveBeenCalledTimes(1);

        openMenu();
        expect(screen.getByRole('button', { name: 'More options: Launch site' })).toHaveAttribute('aria-expanded', 'true');
        expect(screen.queryByRole('menuitem', { name: 'Details' })).not.toBeInTheDocument();
    });

    it('routes duplicate, archive, and delete through the menu and closes it on Escape', () => {
        const onDuplicate = vi.fn();
        const onArchive = vi.fn();
        const onCancel = vi.fn();
        const onDelete = vi.fn();

        render(
            <ProjectDetailsHeader
                project={buildProject()}
                projectColor="#2563eb"
                isSequential={false}
                editTitle="Launch site"
                onEditTitleChange={vi.fn()}
                onCommitTitle={vi.fn()}
                onResetTitle={vi.fn()}
                detailsExpanded
                onToggleDetails={vi.fn()}
                onDuplicate={onDuplicate}
                onArchive={onArchive}
                onCancel={onCancel}
                onReactivate={vi.fn()}
                onDelete={onDelete}
                t={t}
            />
        );

        openMenu();
        expect(screen.getByRole('button', { name: 'Details' })).toHaveAttribute('aria-expanded', 'true');
        expect(screen.queryByRole('menuitem', { name: 'Reactivate' })).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('menuitem', { name: 'Duplicate' }));
        expect(onDuplicate).toHaveBeenCalledTimes(1);

        openMenu();
        fireEvent.click(screen.getByRole('menuitem', { name: 'Complete' }));
        expect(onArchive).toHaveBeenCalledTimes(1);

        openMenu();
        fireEvent.click(screen.getByRole('menuitem', { name: 'Cancel project' }));
        expect(onCancel).toHaveBeenCalledTimes(1);

        openMenu();
        fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
        expect(onDelete).toHaveBeenCalledTimes(1);

        openMenu();
        const focusedItem = screen.getByRole('menuitem', { name: 'Duplicate' });
        expect(focusedItem).toHaveFocus();
        fireEvent.keyDown(focusedItem, { key: 'Escape' });
        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'More options: Launch site' })).toHaveFocus();

        openMenu();
        const title = screen.getByRole('textbox', { name: 'Project title' });
        title.focus();
        fireEvent.mouseDown(title);
        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
        expect(title).toHaveFocus();

        onDuplicate.mockImplementation(() => title.focus());
        openMenu();
        fireEvent.click(screen.getByRole('menuitem', { name: 'Duplicate' }));
        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
        expect(title).toHaveFocus();
    });

    it('offers Reactivate instead of Archive and blocks Delete on a read-only archived project', () => {
        const onReactivate = vi.fn();
        const onDelete = vi.fn();

        render(
            <ProjectDetailsHeader
                project={buildProject({ status: 'archived' })}
                projectColor="#2563eb"
                isSequential={false}
                editTitle="Launch site"
                onEditTitleChange={vi.fn()}
                onCommitTitle={vi.fn()}
                onResetTitle={vi.fn()}
                detailsExpanded={false}
                onToggleDetails={vi.fn()}
                onDuplicate={vi.fn()}
                onArchive={vi.fn()}
                onReactivate={onReactivate}
                onDelete={onDelete}
                readOnly
                readOnlyHint="Archived projects are read-only"
                t={t}
            />
        );

        openMenu();
        expect(screen.queryByRole('menuitem', { name: 'Complete' })).not.toBeInTheDocument();
        expect(screen.getByRole('menuitem', { name: 'Delete' })).toBeDisabled();
        fireEvent.click(screen.getByRole('menuitem', { name: 'Reactivate' }));
        expect(onReactivate).toHaveBeenCalledTimes(1);
    });


    it('renders the menu in a portal outside the header so no header stacking context can cover it', () => {
        render(
            <ProjectDetailsHeader
                project={buildProject({ status: 'archived' })}
                projectColor="#2563eb"
                isSequential={false}
                editTitle="Launch site"
                onEditTitleChange={vi.fn()}
                onCommitTitle={vi.fn()}
                onResetTitle={vi.fn()}
                detailsExpanded={false}
                onToggleDetails={vi.fn()}
                onDuplicate={vi.fn()}
                onArchive={vi.fn()}
                onReactivate={vi.fn()}
                onDelete={vi.fn()}
                t={t}
            />
        );
        const header = screen.getByDisplayValue('Launch site').closest('.project-details-header');
        openMenu();
        const menu = screen.getByRole('menu');
        expect(header).not.toContainElement(menu);
        expect(menu.parentElement).toBe(document.body);
        expect(menu.style.position).toBe('fixed');
        expect(screen.getByRole('menuitem', { name: 'Reactivate' })).toBeInTheDocument();
    });


    it('lifts the header above the sticky toolbar only while the menu is open', () => {
        render(
            <ProjectDetailsHeader
                project={buildProject()}
                projectColor="#2563eb"
                isSequential={false}
                editTitle="Launch site"
                onEditTitleChange={vi.fn()}
                onCommitTitle={vi.fn()}
                onResetTitle={vi.fn()}
                detailsExpanded={false}
                onToggleDetails={vi.fn()}
                onDuplicate={vi.fn()}
                onArchive={vi.fn()}
                onReactivate={vi.fn()}
                onDelete={vi.fn()}
                t={t}
            />
        );
        const header = screen.getByDisplayValue('Launch site').closest('.project-details-header');
        expect(header).not.toHaveClass('z-30');

        openMenu();
        expect(screen.getByRole('menu')).toBeInTheDocument();
        expect(header).toHaveClass('relative', 'z-30');

        fireEvent.keyDown(window, { key: 'Escape' });
        expect(header).not.toHaveClass('z-30');
    });

    it('keeps a long project title whole beside the project actions', () => {
        render(
            <ProjectDetailsHeader
                project={buildProject()}
                projectColor="#2563eb"
                isSequential={false}
                dueDate={undefined}
                editTitle="A very long project name that should keep the whole details-column width"
                onEditTitleChange={vi.fn()}
                onCommitTitle={vi.fn()}
                onResetTitle={vi.fn()}
                detailsExpanded={false}
                onToggleDetails={vi.fn()}
                onDuplicate={vi.fn()}
                onArchive={vi.fn()}
                onReactivate={vi.fn()}
                onDelete={vi.fn()}
                t={t}
            />
        );

        const title = screen.getByDisplayValue('A very long project name that should keep the whole details-column width');
        const header = title.closest('.project-details-header');
        expect(header).not.toBeNull();
        expect(header).toHaveClass('project-details-header');
        expect(title).toHaveClass('break-words');
        expect(title).not.toHaveClass('truncate');
        expect(screen.getByRole('button', { name: 'More options: A very long project name that should keep the whole details-column width' }).closest('.toolbar-row')).toContainElement(title);
    });
});

describe('ProjectDetailsHeader in Focus mode', () => {
    afterEach(() => {
        useUiStore.setState({ isFocusMode: false });
    });

    it('keeps only the project title and restores actions and progress on exit (#1302)', () => {
        const view = render(<ProjectDetailsHeader
            project={buildProject()} projectColor="#2563eb" isSequential={false}
            editTitle="Launch site" onEditTitleChange={vi.fn()} onCommitTitle={vi.fn()} onResetTitle={vi.fn()}
            detailsExpanded={false} onToggleDetails={vi.fn()} onDuplicate={vi.fn()}
            onArchive={vi.fn()} onReactivate={vi.fn()} onDelete={vi.fn()} t={t}
            primaryAction={<button type="button">Add Task</button>}
            projectProgress={{ doneCount: 1, remainingCount: 2, total: 3, isArchived: false }}
        />);
        act(() => useUiStore.getState().setFocusMode(true));

        expect(view.getByRole('textbox', { name: 'Project title' })).toHaveValue('Launch site');
        expect(view.queryByRole('button', { name: 'Details' })).not.toBeInTheDocument();
        expect(view.queryByRole('button', { name: /^More options: / })).not.toBeInTheDocument();
        expect(view.queryByRole('button', { name: 'Add Task' })).not.toBeInTheDocument();
        expect(view.queryByRole('progressbar')).not.toBeInTheDocument();
        expect(view.getByText('1/3 Done • 2 remaining')).toBeInTheDocument();

        act(() => useUiStore.getState().setFocusMode(false));

        expect(view.getByRole('button', { name: 'Details' })).toBeInTheDocument();
        expect(view.getByRole('button', { name: 'Add Task' })).toBeInTheDocument();
        expect(view.getByRole('progressbar')).toBeInTheDocument();
    });
});
