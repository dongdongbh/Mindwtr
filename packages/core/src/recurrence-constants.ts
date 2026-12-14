import type { RecurrenceWeekday } from './types';

export const WEEKDAY_ORDER: RecurrenceWeekday[] = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

export const WEEKDAY_BUTTONS: { key: RecurrenceWeekday; label: string }[] = [
    { key: 'SU', label: 'S' },
    { key: 'MO', label: 'M' },
    { key: 'TU', label: 'T' },
    { key: 'WE', label: 'W' },
    { key: 'TH', label: 'T' },
    { key: 'FR', label: 'F' },
    { key: 'SA', label: 'S' },
];

export const WEEKDAY_FULL_LABELS: Record<RecurrenceWeekday, string> = {
    SU: 'Sunday',
    MO: 'Monday',
    TU: 'Tuesday',
    WE: 'Wednesday',
    TH: 'Thursday',
    FR: 'Friday',
    SA: 'Saturday',
};

export const MONTHLY_WEEKDAY_LABELS: Record<RecurrenceWeekday, string> = { ...WEEKDAY_FULL_LABELS };

type WeekdayLabelWidth = 'narrow' | 'short' | 'long';

const WEEKDAY_INDEX_MAP: Record<RecurrenceWeekday, number> = {
    SU: 0,
    MO: 1,
    TU: 2,
    WE: 3,
    TH: 4,
    FR: 5,
    SA: 6,
};

const WEEKDAY_SHORT_FALLBACK: Record<RecurrenceWeekday, string> = {
    SU: 'Sun',
    MO: 'Mon',
    TU: 'Tue',
    WE: 'Wed',
    TH: 'Thu',
    FR: 'Fri',
    SA: 'Sat',
};

const getWeekdayDate = (weekday: RecurrenceWeekday) =>
    new Date(2024, 0, 7 + WEEKDAY_INDEX_MAP[weekday], 12, 0, 0);

const getWeekdayFallbackLabel = (weekday: RecurrenceWeekday, width: WeekdayLabelWidth): string => {
    if (width === 'narrow') {
        return WEEKDAY_BUTTONS.find((day) => day.key === weekday)?.label ?? weekday;
    }
    if (width === 'short') {
        return WEEKDAY_SHORT_FALLBACK[weekday] ?? weekday;
    }
    return WEEKDAY_FULL_LABELS[weekday] ?? weekday;
};

export const getLocalizedWeekdayLabel = (
    weekday: RecurrenceWeekday,
    locale: string | undefined,
    width: WeekdayLabelWidth = 'long'
): string => {
    try {
        const formatter = new Intl.DateTimeFormat(locale || 'en', { weekday: width });
        return formatter.format(getWeekdayDate(weekday));
    } catch {
        return getWeekdayFallbackLabel(weekday, width);
    }
};

export const getLocalizedWeekdayLabels = (
    locale: string | undefined,
    width: WeekdayLabelWidth = 'long'
): Record<RecurrenceWeekday, string> => {
    return WEEKDAY_ORDER.reduce<Record<RecurrenceWeekday, string>>((acc, weekday) => {
        acc[weekday] = getLocalizedWeekdayLabel(weekday, locale, width);
        return acc;
    }, {} as Record<RecurrenceWeekday, string>);
};

export const getLocalizedWeekdayButtons = (
    locale: string | undefined,
    width: WeekdayLabelWidth = 'narrow'
): { key: RecurrenceWeekday; label: string }[] => {
    return WEEKDAY_ORDER.map((weekday) => ({
        key: weekday,
        label: getLocalizedWeekdayLabel(weekday, locale, width),
    }));
};

const MONTH_SHORT_FALLBACK = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const RECURRENCE_MONTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] as const;

const MONTH_LONG_FALLBACK = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const monthFormatters = new Map<string, Intl.DateTimeFormat | null>();

const getMonthFormatter = (locale: string, width: 'short' | 'long'): Intl.DateTimeFormat | null => {
    const cacheKey = `${locale}|${width}`;
    if (!monthFormatters.has(cacheKey)) {
        try {
            monthFormatters.set(cacheKey, new Intl.DateTimeFormat(locale, { month: width }));
        } catch {
            monthFormatters.set(cacheKey, null);
        }
    }
    return monthFormatters.get(cacheKey) ?? null;
};

export const getLocalizedMonthLabel = (
    month: number,
    locale: string | undefined,
    width: 'short' | 'long' = 'short',
): string => {
    const formatter = getMonthFormatter(locale || 'en', width);
    if (formatter) return formatter.format(new Date(2024, month - 1, 15, 12));
    return (width === 'long' ? MONTH_LONG_FALLBACK : MONTH_SHORT_FALLBACK)[month - 1] ?? String(month);
};
