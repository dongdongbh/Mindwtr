import type { CalendarPushEventDetails } from './calendar-push-service';
import type { DeviceCalendarEvent } from './external-calendar-feeds';

const DAY_MS = 86_400_000;
const MAX_READ_MS = 366 * DAY_MS;

export type CalendarPushReadWindow = { start: Date; end: Date };

export function calendarPushReadWindows(
    events: readonly Pick<CalendarPushEventDetails, 'startDate' | 'endDate'>[],
): CalendarPushReadWindow[] {
    const spans = events
        .map((event) => ({ start: event.startDate.getTime() - DAY_MS, end: event.endDate.getTime() + DAY_MS }))
        .filter((span) => span.end - span.start <= MAX_READ_MS)
        .sort((left, right) => left.start - right.start);
    const windows: { start: number; end: number }[] = [];
    for (const span of spans) {
        const open = windows[windows.length - 1];
        const end = Math.max(open?.end ?? span.end, span.end);
        if (open && span.start <= open.end && end - open.start <= MAX_READ_MS) open.end = end;
        else windows.push(span);
    }
    return windows.map((window) => ({ start: new Date(window.start), end: new Date(window.end) }));
}

export function calendarPushEventDifferences(
    event: DeviceCalendarEvent,
    details: CalendarPushEventDetails,
    os: string,
): string[] {
    const instant = (value: unknown) => new Date(value as string | number | Date).getTime();
    const differences: [string, boolean][] = [
        ['title', (event.title ?? '') !== details.title],
        ['start', instant(event.startDate) !== details.startDate.getTime()],
        ['end', instant(event.endDate) !== details.endDate.getTime()],
        ['allDay', event.allDay !== details.allDay],
        ['notes', (event.notes ?? '') !== details.notes],
        ['location', (event.location ?? '') !== details.location],
        ['url', os === 'ios' && details.url !== undefined && event.url !== details.url],
        ['recurring', event.isRecurring === true],
    ];
    return differences.filter(([, differs]) => differs).map(([name]) => name);
}
