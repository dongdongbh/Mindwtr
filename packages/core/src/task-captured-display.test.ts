import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDateFormatter } from './date';
import { en } from './i18n/locales/en';
import { deOverrides } from './i18n/locales/de';
import { formatTaskCapturedDisplay } from './task-captured-display';

const originalTimezone = process.env.TZ;
const now = new Date('2026-12-02T12:00:00.000Z');
const formatDate = createDateFormatter({ language: 'en', dateFormat: 'ymd', timeFormat: '24h', calendarSystem: 'gregorian' });
const english = (key: string) => en[key] ?? key;
const display = (createdAt: string | undefined, options: Partial<Parameters<typeof formatTaskCapturedDisplay>[0]> = {}) =>
    formatTaskCapturedDisplay({ createdAt, now, language: 'en', formatDate, t: english, ...options });
const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();

beforeEach(() => { process.env.TZ = 'UTC'; });
afterEach(() => {
    if (originalTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = originalTimezone;
});

describe('task captured line', () => {
    it('says how long ago the task was captured, with the exact date and time beside it', () => {
        expect(display('2026-11-30T09:15:00.000Z')).toEqual({ label: 'Captured 2 days ago', exactLabel: '2026-11-30 09:15' });
    });

    it.each([
        [20_000, 'Captured less than a minute ago'],
        [90_000, 'Captured 1 minute ago'],
        [3 * 3_600_000 + 59 * 60_000, 'Captured 3 hours ago'],
        [26 * 3_600_000, 'Captured 1 day ago'],
        [40 * 86_400_000, 'Captured 1 month ago'],
        [400 * 86_400_000, 'Captured 1 year ago'],
    ])('rounds %i ms down to the largest whole unit', (elapsed, label) => {
        expect(display(ago(elapsed))?.label).toBe(label);
    });

    it('treats a capture time ahead of this device clock as just captured', () => {
        expect(display(new Date(now.getTime() + 5 * 60_000).toISOString())?.label).toBe('Captured less than a minute ago');
    });

    it('writes the whole line in the app language', () => {
        const german = (key: string) => deOverrides[key] ?? english(key);
        expect(display(ago(2 * 86_400_000), { language: 'de', t: german })?.label).toBe('Erfasst vor 2 Tagen');
    });

    it.each([undefined, '', 'not a date'])('hides the line when createdAt is %j', (createdAt) => {
        expect(display(createdAt)).toBeNull();
    });
});
