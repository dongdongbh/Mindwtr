import {
    addCalendarMonths,
    createCalendarPatternDates,
    createDateFormatter,
    getWeekStartsOnIndex,
    resolveCalendarSystemSetting,
    startOfCalendarMonth,
    type DateFormattingConfig,
} from '@mindwtr/core';

type JalaliPickerNames = { weekStart: number; months: string[]; weekdays: string[]; weekdaysShort: string[] };

const NOWRUZ = new Date(2026, 2, 21);

export const jalaliPickerNames = (config: DateFormattingConfig, weekStart: string | null | undefined): JalaliPickerNames | null => {
    if (resolveCalendarSystemSetting(config.calendarSystem, config) !== 'jalali') return null;
    const formatDate = createDateFormatter(config, { jalaliMonthNames: true });
    const farvardin = startOfCalendarMonth(NOWRUZ, 'jalali');
    return {
        weekStart: getWeekStartsOnIndex(weekStart),
        months: Array.from({ length: 12 }, (_, index) => formatDate(addCalendarMonths(farvardin, index, 'jalali'), 'LLLL')),
        weekdays: Array.from({ length: 7 }, (_, day) => formatDate(new Date(2023, 0, 1 + day), 'EEEE')),
        weekdaysShort: [...createCalendarPatternDates(formatDate).weekdays],
    };
};
