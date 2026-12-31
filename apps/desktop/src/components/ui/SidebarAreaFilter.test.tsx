import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { Area, AreaFilterSelection } from '@mindwtr/core';

import { AREA_FILTER_NONE } from '@mindwtr/core';
import { buildAreaOptions, type AreaFilterLabels } from '../../lib/area-selection';
import { SidebarAreaFilter } from './SidebarAreaFilter';
import { SidebarAreaSection } from './SidebarAreaSection';

const areas: Area[] = [
    { id: 'a1', name: 'Work', color: '#3b82f6', order: 0, createdAt: '', updatedAt: '' },
    { id: 'a2', name: 'Home', color: '#10b981', order: 1, createdAt: '', updatedAt: '' },
];

const labels: AreaFilterLabels = {
    areas: 'Areas',
    areaFilter: 'Area filter',
    allAreas: 'All areas',
    noArea: 'No area',
    excluded: 'Excluded',
    addToFilter: 'Add to filter',
    exclude: 'Exclude',
    more: 'More',
};

const rowsProps = (selection: AreaFilterSelection, onChange: (selection: AreaFilterSelection) => void) => ({
    options: buildAreaOptions(areas, labels.noArea),
    selection,
    onChange,
    labels,
    theme: 'light' as const,
});

const renderFilter = (selection: AreaFilterSelection, onChange = vi.fn()) => ({
    onChange,
    ...render(<SidebarAreaFilter {...rowsProps(selection, onChange)} />),
});

const renderSection = (selection: AreaFilterSelection, folded = false) => {
    const onChange = vi.fn();
    const onToggleFold = vi.fn();
    render(<SidebarAreaSection {...rowsProps(selection, onChange)} folded={folded} onToggleFold={onToggleFold} />);
    return { onChange, onToggleFold };
};

describe('SidebarAreaFilter', () => {
    it('shows all area options and includes the clicked one', () => {
        const { getByRole, onChange } = renderFilter({ included: [], excluded: [] });

        fireEvent.click(getByRole('button', { name: /^Area filter:/ }));
        const group = getByRole('group', { name: 'Area filter' });

        within(group).getByText('All areas');
        within(group).getByText('Work');
        within(group).getByText('Home');
        within(group).getByText('No area');

        fireEvent.click(within(group).getByText('Home'));
        expect(onChange).toHaveBeenCalledWith({ included: ['a2'], excluded: [] });
    });

    it('selects only the clicked area and shows everything from the only selected one', () => {
        const { getByRole, onChange } = renderFilter({ included: ['a1'], excluded: [] });

        fireEvent.click(getByRole('button', { name: /^Area filter:/ }));
        fireEvent.click(getByRole('button', { name: 'Home' }));
        expect(onChange).toHaveBeenLastCalledWith({ included: ['a2'], excluded: [] });

        fireEvent.click(getByRole('button', { name: 'Work' }));
        expect(onChange).toHaveBeenLastCalledWith({ included: [], excluded: [] });
    });

    it('keeps several areas selected at once with Ctrl-click', () => {
        const { getByRole, onChange } = renderFilter({ included: ['a1'], excluded: [] });

        fireEvent.click(getByRole('button', { name: /^Area filter:/ }));
        fireEvent.click(within(getByRole('group', { name: 'Area filter' })).getByText('Home'), { ctrlKey: true });

        expect(onChange).toHaveBeenCalledWith({ included: ['a1', 'a2'], excluded: [] });
    });

    it('supports selecting the no-area filter', () => {
        const { getByRole, onChange } = renderFilter({ included: ['a1'], excluded: [] });

        fireEvent.click(getByRole('button', { name: /^Area filter:/ }));
        fireEvent.click(within(getByRole('group', { name: 'Area filter' })).getByText('No area'), { ctrlKey: true });

        expect(onChange).toHaveBeenCalledWith({ included: ['a1', AREA_FILTER_NONE], excluded: [] });
    });

    it('clears the selection from the all-areas row', () => {
        const { getByRole, onChange } = renderFilter({ included: ['a1'], excluded: ['a2'] });

        fireEvent.click(getByRole('button', { name: /^Area filter:/ }));
        fireEvent.click(within(getByRole('group', { name: 'Area filter' })).getByText('All areas'));

        expect(onChange).toHaveBeenCalledWith({ included: [], excluded: [] });
    });

    it('excludes an area from its visible menu button and stays open', () => {
        const { getByRole, onChange } = renderFilter({ included: ['a1'], excluded: [] });

        fireEvent.click(getByRole('button', { name: /^Area filter:/ }));
        const actions = getByRole('button', { name: 'More: Work' });
        expect(actions).not.toHaveClass('opacity-0');
        fireEvent.click(actions);
        const exclude = getByRole('menuitemcheckbox', { name: 'Exclude' });
        fireEvent.mouseDown(exclude);
        fireEvent.click(exclude);

        expect(onChange).toHaveBeenCalledWith({ included: [], excluded: ['a1'] });
        getByRole('group', { name: 'Area filter' });
    });

    it('moves focus with the arrow keys and closes on Escape', () => {
        const { getByRole, queryByRole } = renderFilter({ included: [], excluded: [] });

        fireEvent.click(getByRole('button', { name: /^Area filter:/ }));
        const group = getByRole('group', { name: 'Area filter' });
        fireEvent.keyDown(group, { key: 'ArrowDown' });
        expect(document.activeElement?.textContent).toContain('All areas');
        fireEvent.keyDown(group, { key: 'ArrowDown' });
        expect(document.activeElement?.textContent).toContain('Work');

        fireEvent.keyDown(group, { key: 'Escape' });
        expect(queryByRole('group', { name: 'Area filter' })).toBeNull();
    });

    it('closes only the menu on the first Escape', () => {
        const { getByRole, queryByRole } = renderFilter({ included: [], excluded: [] });

        fireEvent.click(getByRole('button', { name: /^Area filter:/ }));
        fireEvent.click(getByRole('button', { name: 'More: Home' }));
        fireEvent.keyDown(getByRole('menuitemcheckbox', { name: 'Add to filter' }), { key: 'Escape' });

        expect(queryByRole('menu')).toBeNull();
        getByRole('group', { name: 'Area filter' });
        expect(getByRole('button', { name: 'More: Home' })).toHaveFocus();
    });
});

describe('SidebarAreaSection', () => {
    it('names the filter in the heading while folded, with the full text as tooltip', () => {
        renderSection({ included: ['a1'], excluded: ['a2'] }, true);
        const heading = screen.getByRole('button', { name: /^Areas/ });

        expect(heading).toHaveAttribute('aria-expanded', 'false');
        within(heading).getByText('Work');
        expect(within(heading).getByText('Home')).toHaveClass('line-through', 'text-destructive');
        expect(heading).toHaveAttribute('title', 'Area filter: Work · Excluded: Home');
    });

    it('summarizes multiple areas and resets without folding', () => {
        const { onChange, onToggleFold } = renderSection({ included: ['a1', 'a2'], excluded: [AREA_FILTER_NONE] });
        const heading = screen.getByRole('button', { name: /^Areas/ });

        within(heading).getByText('Work');
        within(heading).getByText('+ 1');
        expect(within(heading).getByText('No area')).toHaveClass('line-through');
        within(heading).getByText('Area filter: Work, Home · Excluded: No area');
        fireEvent.click(screen.getByRole('button', { name: 'All areas' }));
        expect(onChange).toHaveBeenCalledWith({ included: [], excluded: [] });
        expect(onToggleFold).not.toHaveBeenCalled();
    });

    it('shows no filter name and no reset without a filter', () => {
        renderSection({ included: [], excluded: [] });

        expect(screen.getByRole('button', { name: 'Areas' })).not.toHaveAttribute('title');
        expect(screen.queryByRole('button', { name: 'All areas' })).toBeNull();
    });

    it('marks selected and excluded rows for eyes and screen readers', () => {
        renderSection({ included: ['a1'], excluded: ['a2'] });

        const selected = screen.getByRole('button', { name: 'Work' });
        expect(selected).toHaveAttribute('aria-pressed', 'true');
        expect(selected).toHaveClass('text-primary');
        expect(selected).not.toHaveClass('bg-primary/5');
        const excluded = screen.getByRole('button', { name: 'Home (Excluded)' });
        expect(excluded).toHaveAttribute('aria-pressed', 'false');
        expect(within(excluded).getByText('Home')).toHaveClass('line-through');
    });

    it('opens the same menu with a right-click and returns focus to the row', () => {
        const { onChange } = renderSection({ included: [], excluded: ['a2'] });
        const home = screen.getByRole('button', { name: 'Home (Excluded)' });

        fireEvent.contextMenu(home, { clientX: 40, clientY: 40 });
        const exclude = screen.getByRole('menuitemcheckbox', { name: 'Exclude' });
        expect(exclude).toHaveAttribute('aria-checked', 'true');
        fireEvent.click(exclude);

        expect(onChange).toHaveBeenCalledWith({ included: [], excluded: [] });
        expect(home).toHaveFocus();
    });
});
