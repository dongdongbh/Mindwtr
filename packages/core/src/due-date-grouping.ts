import { differenceInCalendarDays, format } from 'date-fns';
import type { CompletionDateSection } from './completion-grouping';
import { hasTimeComponent, safeFormatDate, safeParseDueDate, type DateFormatter } from './date';
import { tFallback, type TranslateFn } from './i18n';
import { formatNearDay } from './task-schedule-display';
import { isTaskActionable } from './task-status';
import type { Task } from './types';

const timedFirst = (a: Task, b: Task): number => {
    const time = ({ dueDate }: Task) => (hasTimeComponent(dueDate) ? safeParseDueDate(dueDate)!.getTime() : Number.MAX_VALUE);
    return time(a) - time(b);
};

export function buildDueDateSections({ tasks, t, now = new Date(), formatDate = safeFormatDate, recentlyCompleted, keepOrder = false }: {
    tasks: readonly Task[];
    t: TranslateFn;
    now?: Date;
    formatDate?: DateFormatter;
    recentlyCompleted?: ReadonlyMap<string, Task>;
    keepOrder?: boolean;
}): CompletionDateSection<Task>[] {
    const overdue: Task[] = [];
    const earlier: Task[] = [];
    const undated: Task[] = [];
    const days = new Map<string, { date: Date; tasks: Task[] }>();

    tasks.forEach((task) => {
        const listed = recentlyCompleted?.get(task.id) ?? task;
        const due = safeParseDueDate(listed.dueDate);
        if (!due) undated.push(task);
        else if (differenceInCalendarDays(due, now) < 0) (isTaskActionable(listed) ? overdue : earlier).push(task);
        else {
            const key = format(due, 'yyyy-MM-dd');
            const day = days.get(key) ?? { date: due, tasks: [] };
            day.tasks.push(task);
            days.set(key, day);
        }
    });

    const section = (key: string, title: string, items: Task[], muted = false): CompletionDateSection<Task>[] =>
        items.length > 0 ? [{ id: `dueDate:${key}`, title, tasks: items, muted }] : [];

    return [
        ...section('overdue', tFallback(t, 'search.due.overdue', 'Overdue'), overdue),
        ...[...days].sort(([a], [b]) => a.localeCompare(b)).flatMap(([key, day]) => section(
            ['today', 'tomorrow'][differenceInCalendarDays(day.date, now)] ?? key,
            formatNearDay(day.date, now, formatDate, t) ?? formatDate(day.date, 'P', key),
            keepOrder ? day.tasks : day.tasks.sort(timedFirst),
        )),
        ...section('earlier', tFallback(t, 'list.completedGroup.earlier', 'Earlier'), earlier),
        ...section('none', tFallback(t, 'search.due.none', 'No due date'), undated, true),
    ];
}
