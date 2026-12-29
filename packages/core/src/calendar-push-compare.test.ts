import { describe, expect, it } from 'vitest';
import { calendarPushReadWindows } from './calendar-push-compare';

const event = (start: string, end: string) => ({ startDate: new Date(start), endDate: new Date(end) });

describe('calendarPushReadWindows', () => {
    it('reads close events together, and far events apart', () => {
        expect(calendarPushReadWindows([
            event('2026-09-12T09:00:00Z', '2026-09-12T10:00:00Z'),
            event('2026-09-10T09:00:00Z', '2026-09-11T09:00:00Z'),
            event('2024-01-05T09:00:00Z', '2024-01-05T10:00:00Z'),
        ]).map(({ start, end }) => [start.toISOString(), end.toISOString()])).toEqual([
            ['2024-01-04T09:00:00.000Z', '2024-01-06T10:00:00.000Z'],
            ['2026-09-09T09:00:00.000Z', '2026-09-13T10:00:00.000Z'],
        ]);
    });

    it('never asks the phone for more than 366 days, and leaves out an event that is longer', () => {
        const start = Date.UTC(2026, 0, 1);
        const days = Array.from({ length: 800 }, (_value, index) => event(
            new Date(start + index * 86_400_000).toISOString(), new Date(start + index * 86_400_000 + 3_600_000).toISOString(),
        ));
        const windows = calendarPushReadWindows([...days, event('2020-01-01T00:00:00Z', '2021-06-01T00:00:00Z')]);
        expect(windows.length).toBe(3);
        for (const window of windows) expect(window.end.getTime() - window.start.getTime()).toBeLessThanOrEqual(366 * 86_400_000);
        for (const day of days) {
            expect(windows.some((window) => window.start < day.startDate && window.end > day.endDate)).toBe(true);
        }
        expect(windows.every((window) => window.start.getTime() > Date.UTC(2025, 0, 1))).toBe(true);
    });
});
