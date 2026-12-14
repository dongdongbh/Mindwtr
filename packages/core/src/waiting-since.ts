import { differenceInCalendarDays } from 'date-fns';
import { safeFormatDate, safeParseDate } from './date';
import { formatI18nTemplate, tFallback } from './i18n';
import { normalizeZonedTimestamp } from './task-status';
import type { Task } from './types';

export type WaitingSince = {
    since: string;
    days: number;
};

export type WaitingSinceLabel = WaitingSince & {
    label: string;
    exactLabel: string;
};

export function getWaitingSince(
    task: Pick<Task, 'status' | 'waitingSince' | 'createdAt'>,
    now: Date = new Date(),
): WaitingSince | null {
    if (task.status !== 'waiting') return null;
    const since = normalizeZonedTimestamp(task.waitingSince) ?? task.createdAt;
    const sinceDate = safeParseDate(since);
    if (!sinceDate) return null;
    return { since, days: Math.max(0, differenceInCalendarDays(now, sinceDate)) };
}

const formatWaitingDays = (days: number, t: (key: string) => string): string => {
    if (days === 0) return tFallback(t, 'waiting.sinceToday', 'today');
    if (days === 1) return tFallback(t, 'waiting.sinceOneDay', '1 day');
    return formatI18nTemplate(tFallback(t, 'waiting.sinceDays', '{{count}} days'), { count: days });
};

export function getWaitingSinceLabel(
    task: Pick<Task, 'status' | 'waitingSince' | 'createdAt'>,
    t: (key: string) => string,
    now: Date = new Date(),
): WaitingSinceLabel | null {
    const waiting = getWaitingSince(task, now);
    if (!waiting) return null;
    const prefix = tFallback(t, 'waiting.since', 'Waiting since {{date}}');
    return {
        ...waiting,
        label: `${formatI18nTemplate(prefix, { date: safeFormatDate(waiting.since, 'P') })} · ${formatWaitingDays(waiting.days, t)}`,
        exactLabel: formatI18nTemplate(prefix, { date: safeFormatDate(waiting.since, 'Pp') }),
    };
}
