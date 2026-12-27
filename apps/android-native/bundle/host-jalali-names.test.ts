import { describe, expect, test } from 'bun:test';
import { addCalendarMonths, formatCalendarInputDate, startOfCalendarMonth } from '@mindwtr/core';

import { jalaliPickerNames } from './host-jalali-names';

const persian = { language: 'fa', calendarSystem: 'jalali', systemLocale: 'fa-IR' };

describe('the names of the Android Jalali date picker', () => {
    test('are the names of the Calendar tab', () => {
        const names = jalaliPickerNames(persian, 'saturday')!;
        expect(names.weekStart).toBe(6);
        expect(names.months).toEqual(['فروردین', 'اردیبهشت', 'خرداد', 'تیر', 'مرداد', 'شهریور', 'مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند']);
        expect(names.weekdays[6]).toBe('شنبه');
        expect(names.weekdays[5]).toBe('جمعه');
        expect(names.weekdaysShort).toHaveLength(7);
        expect(new Set(names.weekdaysShort).size).toBe(7);
    });

    test('follow the week start', () => {
        expect(jalaliPickerNames(persian, 'monday')!.weekStart).toBe(1);
        expect(jalaliPickerNames(persian, 'sunday')!.weekStart).toBe(0);
    });

    test('exist for an English app on a Persian phone', () => {
        const names = jalaliPickerNames({ ...persian, language: 'en' }, 'saturday')!;
        expect(names.months[0]).toBe('فروردین');
        expect(names.weekdays[6]).toBe('Saturday');
    });

    test('are absent when the calendar is not Jalali in effect', () => {
        expect(jalaliPickerNames({ ...persian, calendarSystem: 'gregorian' }, 'saturday')).toBeNull();
        expect(jalaliPickerNames({ ...persian, calendarSystem: undefined }, 'saturday')).toBeNull();
        expect(jalaliPickerNames({ language: 'en', calendarSystem: 'jalali', systemLocale: 'en-US' }, 'saturday')).toBeNull();
    });

    test('the year rule of the Kotlin grid gives the Nowruz of core from 1278 to 1479', () => {
        const kotlinNowruz = (year: number) => -492_268 + 365 * (year - 1) + Math.floor((8 * year + 21) / 33);
        let day = startOfCalendarMonth(new Date(1899, 2, 21), 'jalali');
        for (let year = 1278; year <= 1479; year += 1) {
            expect(formatCalendarInputDate(day, 'jalali')).toBe(`${year}-01-01`);
            expect(Date.UTC(day.getFullYear(), day.getMonth(), day.getDate()) / 86_400_000).toBe(kotlinNowruz(year));
            day = addCalendarMonths(day, 12, 'jalali');
        }
    });
});
