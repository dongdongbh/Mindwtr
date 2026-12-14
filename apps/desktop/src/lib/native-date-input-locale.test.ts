import { describe, expect, it } from 'vitest';

import { resolveNativeDateInputLocale } from './native-date-input-locale';

describe('resolveNativeDateInputLocale', () => {
    it('uses a Canadian English locale for english YMD overrides and preserves 24h + Monday preferences', () => {
        expect(resolveNativeDateInputLocale({
            language: 'en',
            dateFormat: 'ymd',
            timeFormat: '24h',
            weekStart: 'monday',
            systemLocale: 'en-US',
        })).toBe('en-CA-u-hc-h23-fw-mon');
    });

    it('uses a British English locale for english DMY overrides', () => {
        expect(resolveNativeDateInputLocale({
            language: 'en',
            dateFormat: 'dmy',
            timeFormat: 'system',
            weekStart: 'monday',
            systemLocale: 'en-US',
        })).toBe('en-GB-u-fw-mon');
    });

    it('keeps the system locale when the date format is system and only applies the explicit time override', () => {
        expect(resolveNativeDateInputLocale({
            language: 'en',
            dateFormat: 'system',
            timeFormat: '24h',
            weekStart: 'sunday',
            systemLocale: 'en-US',
        })).toBe('en-US-u-hc-h23-fw-sun');
    });

    it('applies Saturday first-weekday preference', () => {
        expect(resolveNativeDateInputLocale({
            language: 'en',
            dateFormat: 'system',
            timeFormat: 'system',
            weekStart: 'saturday',
            systemLocale: 'en-US',
        })).toBe('en-US-u-fw-sat');
    });

    it('uses the Persian calendar locale only when the system locale is Persian', () => {
        expect(resolveNativeDateInputLocale({
            language: 'en',
            dateFormat: 'system',
            calendarSystem: 'jalali',
            timeFormat: '24h',
            weekStart: 'saturday',
            systemLocale: 'fa-IR',
        })).toBe('fa-IR-u-ca-persian-hc-h23-fw-sat');

        expect(resolveNativeDateInputLocale({
            language: 'en',
            dateFormat: 'system',
            calendarSystem: 'jalali',
            timeFormat: 'system',
            weekStart: 'sunday',
            systemLocale: 'en-US',
        })).toBe('en-US-u-fw-sun');
    });

    it('keeps the device date order for an app language that differs from the device', () => {
        expect(resolveNativeDateInputLocale({
            language: 'en',
            dateFormat: 'system',
            timeFormat: 'system',
            weekStart: 'monday',
            systemLocale: 'de-DE',
        })).toBe('de-DE-u-fw-mon');
    });
});
