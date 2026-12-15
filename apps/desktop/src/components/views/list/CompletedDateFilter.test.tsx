import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { CompletedDateFilter } from './CompletedDateFilter';

const translations: Record<string, string> = {
    'filters.completedDate': 'Completed',
    'filters.anyTime': 'Any time',
    'filters.datePreset.today': 'Today',
    'filters.datePreset.yesterday': 'Yesterday',
    'filters.datePreset.last_7_days': 'Last 7 days',
    'filters.datePreset.last_30_days': 'Last 30 days',
    'filters.datePreset.this_month': 'This month',
    'filters.datePreset.last_month': 'Last month',
    'filters.customRange': 'Custom range',
    'filters.dateFrom': 'From',
    'filters.dateTo': 'To',
    'filters.after': 'After',
    'filters.before': 'Before',
};

const t = (key: string) => translations[key] ?? key;

describe('CompletedDateFilter', () => {
    it('renders past presets and clears through Any time', () => {
        const onChange = vi.fn();
        render(
            <CompletedDateFilter
                id="done-completed-filter"
                value={{ preset: 'last_7_days' }}
                onChange={onChange}
                expanded
                onToggle={vi.fn()}
                t={t}
            />,
        );

        expect(screen.getByRole('button', { name: 'Completed' })).toHaveAttribute('aria-expanded', 'true');
        expect(screen.getByRole('button', { name: 'Last 7 days' })).toHaveAttribute('aria-pressed', 'true');
        expect(screen.getByRole('button', { name: 'Yesterday' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Last 30 days' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'This month' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Last month' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Overdue|Next 7 days|upcoming/i })).not.toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Yesterday' }));
        expect(onChange).toHaveBeenCalledWith({ preset: 'yesterday' });

        fireEvent.click(screen.getByRole('button', { name: 'Any time' }));
        expect(onChange).toHaveBeenLastCalledWith(undefined);
    });

    it('reveals From/To date inputs on Custom range, enforces From <= To, and returns to Any time when cleared', () => {
        const onChange = vi.fn();
        const { rerender } = render(
            <CompletedDateFilter
                id="done-completed-filter"
                value={undefined}
                onChange={onChange}
                expanded
                onToggle={vi.fn()}
                t={t}
            />,
        );

        expect(screen.queryByLabelText('From')).not.toBeInTheDocument();
        expect(screen.queryByLabelText('To')).not.toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Custom range' }));
        const fromInput = screen.getByLabelText('From');
        expect(screen.getByLabelText('To')).toBeInTheDocument();

        fireEvent.change(fromInput, { target: { value: '2026-10-10' } });
        expect(onChange).toHaveBeenLastCalledWith({ from: '2026-10-10' });

        rerender(
            <CompletedDateFilter
                id="done-completed-filter"
                value={{ from: '2026-10-10' }}
                onChange={onChange}
                expanded
                onToggle={vi.fn()}
                t={t}
            />,
        );

        expect(screen.getByLabelText('To')).toHaveAttribute('min', '2026-10-10');
        fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-10-05' } });
        expect(onChange).toHaveBeenLastCalledWith({ from: '2026-10-05', to: '2026-10-05' });

        rerender(
            <CompletedDateFilter
                id="done-completed-filter"
                value={{ from: '2026-10-05', to: '2026-10-15' }}
                onChange={onChange}
                expanded
                onToggle={vi.fn()}
                t={t}
            />,
        );

        expect(screen.getByLabelText('From')).toHaveAttribute('max', '2026-10-15');
        fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-10-20' } });
        expect(onChange).toHaveBeenLastCalledWith({ from: '2026-10-20', to: '2026-10-20' });

        rerender(
            <CompletedDateFilter
                id="done-completed-filter"
                value={{ from: '2026-10-20' }}
                onChange={onChange}
                expanded
                onToggle={vi.fn()}
                t={t}
            />,
        );

        fireEvent.change(screen.getByLabelText('From'), { target: { value: '' } });
        expect(onChange).toHaveBeenLastCalledWith(undefined);
    });
});
