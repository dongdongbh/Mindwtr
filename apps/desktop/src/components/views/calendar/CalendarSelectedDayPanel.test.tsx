import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { LanguageProvider } from '../../../contexts/language-context';
import { CalendarSelectedDayPanel } from './CalendarSelectedDayPanel';

const renderPanel = (locale: string, overrides: Record<string, unknown> = {}) => render(<LanguageProvider><CalendarSelectedDayPanel controller={{
    locale,
    selectedDate: new Date(2026, 11, 24),
    selectedTaskRows: [], selectedExternalEvents: [], selectedAllDayEvents: [], selectedTimedEvents: [], scheduleCandidates: [],
    scheduleError: null, scheduleQuery: '', isExternalLoading: false,
    resolveText: (_key: string, fallback: string) => fallback, t: (key: string) => key,
    ...overrides,
} as never} /></LanguageProvider>);

it.each([
    ['en-US', 'Thursday, December 24, 2026'],
    ['de-DE', 'Donnerstag, 24. Dezember 2026'],
])('titles the selected day in the %s order', (locale, expected) => {
    renderPanel(locale);
    expect(screen.getByText(expected)).toBeInTheDocument();
});

it('titles the selected day in the Persian calendar', () => {
    renderPanel('fa-IR-u-ca-persian');
    expect(screen.getByText(/دی/)).toBeInTheDocument();
});

it('keeps the time field open with the cursor in it when Save finds a wrong time', () => {
    const commitEditScheduledTime = vi.fn();
    renderPanel('en-US', {
        commitEditScheduledTime,
        editingTimeTaskId: 'call',
        editingTimeValue: '09:00',
        updateEditingTimeValue: vi.fn(),
        timeEstimateToMinutes: () => 30,
        selectedTaskRows: [{
            id: 'call-scheduled',
            kind: 'scheduled',
            start: new Date(2026, 11, 24, 9),
            task: { id: 'call', title: 'Call', status: 'next', startTime: '2026-12-24T09:00', tags: [], contexts: [], createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' },
        }],
    });
    const time = screen.getByRole('textbox', { name: 'calendar.time' });
    act(() => time.focus());
    fireEvent.change(time, { target: { value: '25:00' } });
    act(() => time.blur());
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    expect(commitEditScheduledTime).not.toHaveBeenCalled();
    expect(time).toHaveFocus();

    fireEvent.change(time, { target: { value: '10:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    expect(commitEditScheduledTime).toHaveBeenCalledOnce();
});

it('shows a completed task crossed out with its completion time and without actions', () => {
    renderPanel('en-US', {
        timeEstimateToMinutes: () => 30,
        selectedTaskRows: [{
            id: 'completed-call',
            kind: 'completed',
            start: new Date(2026, 11, 24, 16, 5),
            task: { id: 'call', title: 'Call', status: 'done', completedAt: '2026-12-24T16:05', tags: [], contexts: [], createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-24T16:05:00.000Z' },
        }],
    });
    const title = screen.getByText('Call');
    expect(title).toHaveClass('line-through');
    expect(title.closest('button')).toHaveTextContent(/4:05|16:05/);
    expect(title.closest('[data-task-id]')).toHaveAttribute('draggable', 'false');
    expect(screen.queryByRole('button', { name: 'status.done' })).toBeNull();
});
