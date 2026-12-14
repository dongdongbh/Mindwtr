import {
    formatI18nTemplate,
    formatRecurrenceCountLabel,
    formatRecurrenceMonthsLabel,
    getLocalizedWeekdayLabels,
    isMonthlyWeekdaySet,
    safeFormatDate,
    type RecurrenceByDay,
    type RecurrenceRule,
    type RecurrenceStrategy,
    type RecurrenceWeekday,
} from '@mindwtr/core';

const RULE_LABEL_KEY: Record<RecurrenceRule, string> = {
    daily: 'recurrence.daily',
    weekly: 'recurrence.weekly',
    monthly: 'recurrence.monthly',
    yearly: 'recurrence.yearly',
};

const RULE_UNIT_KEY: Record<RecurrenceRule, string> = {
    daily: 'recurrence.dayUnit',
    weekly: 'recurrence.weekUnit',
    monthly: 'recurrence.monthUnit',
    yearly: 'recurrence.yearUnit',
};

const ORDINAL_LABEL_KEY: Record<string, string> = {
    '1': 'recurrence.ordinal.first',
    '2': 'recurrence.ordinal.second',
    '3': 'recurrence.ordinal.third',
    '4': 'recurrence.ordinal.fourth',
    '-1': 'recurrence.ordinal.last',
};

export type RecurrenceSummaryInput = {
    rule: RecurrenceRule;
    strategy: RecurrenceStrategy;
    interval?: number;
    byDay?: RecurrenceByDay[];
    byMonthDay?: number[];
    bySetPos?: number;
    byMonth?: number[];
    count?: number;
    completedOccurrences?: number;
    until?: string;
};

const splitByDay = (token: RecurrenceByDay): { ordinal?: string; weekday: RecurrenceWeekday } => {
    const match = /^(-?\d+)?([A-Z]{2})$/.exec(token);
    if (!match) return { weekday: token as RecurrenceWeekday };
    return { ordinal: match[1], weekday: match[2] as RecurrenceWeekday };
};


export function formatRecurrenceSummary(
    input: RecurrenceSummaryInput,
    t: (key: string) => string,
    language: string,
): string {
    const interval = Math.max(Math.round(input.interval ?? 1), 1);
    const shortWeekdays = getLocalizedWeekdayLabels(language, 'short');
    const longWeekdays = getLocalizedWeekdayLabels(language, 'long');
    const parsedByDay = (input.byDay ?? []).map(splitByDay);
    const ordinalDays = parsedByDay.filter((day) => day.ordinal);
    const weekdayPosition = input.bySetPos && isMonthlyWeekdaySet(input.byDay)
        ? ORDINAL_LABEL_KEY[String(input.bySetPos)]
        : undefined;

    let frequency = interval > 1
        ? `${t('recurrence.repeatEvery')} ${interval} ${t(RULE_UNIT_KEY[input.rule])}`
        : t(RULE_LABEL_KEY[input.rule]);
    if (parsedByDay.length > 0 && ordinalDays.length === 0 && !weekdayPosition) {
        const days = parsedByDay.map((day) => shortWeekdays[day.weekday] ?? day.weekday).join(', ');
        frequency = `${frequency} ${formatI18nTemplate(t('recurrence.summaryOnDays'), { days })}`;
    }

    const segments = [frequency];

    if (weekdayPosition) {
        segments.push(formatI18nTemplate(t('recurrence.onNthWeekday'), {
            ordinal: t(weekdayPosition),
            weekday: t('recurrence.weekdayMonFri'),
        }));
    } else if (ordinalDays.length > 0) {
        segments.push(ordinalDays.map((day) => formatI18nTemplate(t('recurrence.onNthWeekday'), {
            ordinal: t(ORDINAL_LABEL_KEY[day.ordinal ?? ''] ?? ''),
            weekday: longWeekdays[day.weekday] ?? day.weekday,
        })).join(', '));
    } else if ((input.byMonthDay ?? []).length > 0) {
        const monthDays = input.byMonthDay ?? [];


        segments.push(monthDays.length > 1 && !monthDays.includes(-1)
            ? formatI18nTemplate(t('recurrence.summaryOnDays'), { days: monthDays.join(', ') })
            : monthDays
                .map((day) => (day === -1
                    ? t('recurrence.lastDayOfMonth')
                    : formatI18nTemplate(t('recurrence.onDayOfMonth'), { day })))
                .join(', '));
    }

    if (input.byMonth?.length) {
        segments.push(formatRecurrenceMonthsLabel(input.byMonth, t, language));
    }

    const endsValue = input.count
        ? formatRecurrenceCountLabel(input.count, input.completedOccurrences, t)
        : input.until
            ? safeFormatDate(input.until, 'PP', input.until)
            : t('recurrence.endsNever');
    segments.push(`${t('recurrence.endsLabel')}: ${endsValue}`);

    if (input.strategy === 'fluid') {
        segments.push(t('recurrence.afterCompletionShort'));
    }

    return segments.join(' · ');
}
