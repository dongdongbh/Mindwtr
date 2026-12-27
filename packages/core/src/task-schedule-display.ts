import { differenceInCalendarDays } from 'date-fns';
import { createDateFormatter, hasTimeComponent, safeParseDate, safeParseDueDate, type DateFormatter, type DateFormattingConfig } from './date';
import { tFallback, type TranslateFn } from './i18n';

export type TaskScheduleDisplay = {
    label: string;
    exactLabel: string;
};

export function formatNearDay(date: Date, now: Date, formatDate: DateFormatter, t: TranslateFn): string | null {
    const days = differenceInCalendarDays(date, now);
    if (!Number.isFinite(days) || days < 0 || days >= 7) return null;
    if (days === 0) return tFallback(t, 'quickDate.today', 'Today');
    return days === 1 ? tFallback(t, 'quickDate.tomorrow', 'Tomorrow') : formatDate(date, 'EEEE');
}

export function formatTaskScheduleDisplay(input: {
    value: string | undefined;
    kind: 'start' | 'due';
    relative: boolean;
    now: Date;
    dateFormatting: DateFormattingConfig;
    t: TranslateFn;
}): TaskScheduleDisplay | null {
    const date = input.kind === 'due' ? safeParseDueDate(input.value) : safeParseDate(input.value);
    if (!date) return null;
    const formatDate = createDateFormatter(input.dateFormatting);
    const timed = hasTimeComponent(input.value);
    const exactLabel = formatDate(date, timed ? 'Pp' : 'P');
    const day = input.relative ? formatNearDay(date, input.now, formatDate, input.t) : null;
    if (day === null) return { label: exactLabel, exactLabel };
    return { label: timed ? `${day} · ${formatDate(date, 'p')}` : day, exactLabel };
}
