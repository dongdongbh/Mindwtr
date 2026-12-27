import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';

import { CalendarSelectedDayPanel } from './CalendarSelectedDayPanel';

const renderPanel = (locale: string) => render(<CalendarSelectedDayPanel controller={{
    locale,
    selectedDate: new Date(2026, 11, 24),
    selectedTaskRows: [], selectedExternalEvents: [], selectedAllDayEvents: [], selectedTimedEvents: [], scheduleCandidates: [],
    scheduleError: null, scheduleQuery: '', isExternalLoading: false,
    resolveText: (_key: string, fallback: string) => fallback, t: (key: string) => key,
} as never} />);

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
