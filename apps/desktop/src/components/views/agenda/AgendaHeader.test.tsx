import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useTaskStore, type Task } from '@mindwtr/core';

import { AgendaHeader } from './AgendaHeader';
import { selectToolbarOption } from '../../../test/toolbar-select';

const resolveText = (key: string, fallback: string) => {
    if (key === 'tags.title') return 'Tags';
    return fallback;
};

const t = (key: string) => resolveText(key, key);

const renderHeader = (overrides: Partial<Parameters<typeof AgendaHeader>[0]> = {}) => render(
    <AgendaHeader
        selectionMode={false}
        onToggleSelection={vi.fn()}
        filterCount={0}
        filtersOpen={false}
        nextActionsCount={3}
        nextGroupBy="none"
        focusSortBy="default"
        energyInUse
        canToggleOtherSections
        collapseOtherSections
        onChangeGroupBy={vi.fn()}
        onChangeSortBy={vi.fn()}
        onToggleDetails={vi.fn()}
        onToggleFilters={vi.fn()}
        onToggleOtherSections={vi.fn()}
        resolveText={resolveText}
        showListDetails={false}
        t={t}
        {...overrides}
    />
);

describe('AgendaHeader', () => {
    const initialTaskState = useTaskStore.getState();
    afterEach(() => useTaskStore.setState(initialTaskState, true));

    it('offers Energy sort and grouping only while a Focus task has an energy level (#1702)', () => {
        const energized: Task = { id: 'e', title: 'e', status: 'next', energyLevel: 'low', tags: [], contexts: [], createdAt: 'x', updatedAt: 'x' };
        useTaskStore.setState({ tasks: [energized], _allTasks: [energized] });
        const choices = (name: string) => {
            fireEvent.click(screen.getByRole('combobox', { name }));
            const labels = screen.getAllByRole('option').map((option) => option.textContent);
            fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
            return labels;
        };
        const view = renderHeader({ energyInUse: true });
        expect(choices('Sort')).toContain('Energy');
        expect(choices('Group')).toContain('Energy');
        view.unmount();
        renderHeader({ energyInUse: false });
        expect(choices('Sort')).not.toContain('Energy');
        expect(choices('Group')).not.toContain('Energy');
    });

    it('shows direct Sort and Group controls and highlights each non-default value independently', () => {
        const view = renderHeader();
        const sort = view.getByRole('combobox', { name: 'Sort' });
        const group = view.getByRole('combobox', { name: 'Group' });

        expect(view.queryByRole('button', { name: 'common.viewOptions' })).not.toBeInTheDocument();
        expect(sort).toHaveClass('bg-card');
        expect(group).toHaveClass('bg-card');

        view.rerender(
            <AgendaHeader
                selectionMode={false}
                onToggleSelection={vi.fn()}
                filterCount={0}
                filtersOpen={false}
                nextActionsCount={3}
                nextGroupBy="none"
                focusSortBy="due"
                energyInUse
                canToggleOtherSections
                collapseOtherSections
                onChangeGroupBy={vi.fn()}
                onChangeSortBy={vi.fn()}
                onToggleDetails={vi.fn()}
                onToggleFilters={vi.fn()}
                onToggleOtherSections={vi.fn()}
                resolveText={resolveText}
                showListDetails={false}
                t={t}
            />
        );
        expect(sort).toHaveClass('bg-primary/10');
        expect(group).toHaveClass('bg-card');

        view.rerender(
            <AgendaHeader
                selectionMode={false}
                onToggleSelection={vi.fn()}
                filterCount={0}
                filtersOpen={false}
                nextActionsCount={3}
                nextGroupBy="project"
                focusSortBy="default"
                energyInUse
                canToggleOtherSections
                collapseOtherSections
                onChangeGroupBy={vi.fn()}
                onChangeSortBy={vi.fn()}
                onToggleDetails={vi.fn()}
                onToggleFilters={vi.fn()}
                onToggleOtherSections={vi.fn()}
                resolveText={resolveText}
                showListDetails={false}
                t={t}
            />
        );
        expect(sort).toHaveClass('bg-card');
        expect(group).toHaveClass('bg-primary/10');
        expect(group).toHaveTextContent(/Group.*Project/);
        expect(group).toHaveAttribute('title', 'Group: Project');

        view.rerender(
            <AgendaHeader
                selectionMode={false}
                onToggleSelection={vi.fn()}
                filterCount={0}
                filtersOpen={false}
                nextActionsCount={3}
                nextGroupBy="none"
                focusSortBy="default"
                energyInUse
                canToggleOtherSections
                collapseOtherSections
                onChangeGroupBy={vi.fn()}
                onChangeSortBy={vi.fn()}
                onToggleDetails={vi.fn()}
                onToggleFilters={vi.fn()}
                onToggleOtherSections={vi.fn()}
                resolveText={resolveText}
                showListDetails={false}
                t={t}
            />
        );
        expect(sort).toHaveClass('bg-card');
        expect(group).toHaveClass('bg-card');
    });

    it('offers tag as a Focus grouping option', () => {
        const onChangeGroupBy = vi.fn();
        renderHeader({ onChangeGroupBy });

        selectToolbarOption('Group', 'Tags');

        expect(onChangeGroupBy).toHaveBeenCalledWith('tag');
    });


    it('names the details button by its action without also claiming a pressed state', () => {
        const { getByRole, rerender } = renderHeader();
        expect(getByRole('button', { name: 'Show details' })).not.toHaveAttribute('aria-pressed');

        rerender(
            <AgendaHeader
                selectionMode={false}
                onToggleSelection={vi.fn()}
                filterCount={0}
                filtersOpen={false}
                nextActionsCount={3}
                nextGroupBy="none"
                focusSortBy="default"
                energyInUse
                canToggleOtherSections
                collapseOtherSections
                onChangeGroupBy={vi.fn()}
                onChangeSortBy={vi.fn()}
                onToggleDetails={vi.fn()}
                onToggleFilters={vi.fn()}
                onToggleOtherSections={vi.fn()}
                resolveText={resolveText}
                showListDetails
                t={t}
            />
        );
        expect(getByRole('button', { name: 'Hide details' })).not.toHaveAttribute('aria-pressed');
    });

    it('names the section shortcut by its action without claiming a pressed state', () => {
        const { getByRole, rerender } = renderHeader();

        expect(getByRole('button', { name: 'Focus only' }))
            .not.toHaveAttribute('aria-pressed');

        rerender(
            <AgendaHeader
                selectionMode={false}
                onToggleSelection={vi.fn()}
                filterCount={0}
                filtersOpen={false}
                nextActionsCount={3}
                nextGroupBy="none"
                focusSortBy="default"
                energyInUse
                canToggleOtherSections
                collapseOtherSections={false}
                onChangeGroupBy={vi.fn()}
                onChangeSortBy={vi.fn()}
                onToggleDetails={vi.fn()}
                onToggleFilters={vi.fn()}
                onToggleOtherSections={vi.fn()}
                resolveText={resolveText}
                showListDetails={false}
                t={t}
            />
        );

        expect(getByRole('button', { name: 'Expand sections' }))
            .not.toHaveAttribute('aria-pressed');
    });

    it('disables the section shortcut when there are no sections to change', () => {
        const { getByRole } = renderHeader({
            canToggleOtherSections: false,
            collapseOtherSections: false,
        });

        expect(getByRole('button', { name: 'Expand sections' })).toBeDisabled();
    });


    it('renders its controls in the shared list-toolbar style', () => {
        const { container, getByRole, getByText } = renderHeader();

        const groupTrigger = getByRole('combobox', { name: 'Group' });
        expect(groupTrigger.className).toContain('native-control--sm');
        expect(groupTrigger.className).toContain('native-control');
        expect(getByText('Group')).toBeInTheDocument();

        const buttons = [...container.querySelectorAll('button')];
        expect(buttons.length).toBeGreaterThan(0);
        buttons.forEach((button) => {
            expect(button.className).toContain('native-control--sm');
            expect(button.className).toContain('native-control');
            expect(button.className).not.toContain('rounded-full');
        });
    });

    it('keeps density out of the Focus toolbar', () => {
        const { queryByRole } = renderHeader();

        expect(queryByRole('button', { name: /Density:/ })).not.toBeInTheDocument();
    });
});
