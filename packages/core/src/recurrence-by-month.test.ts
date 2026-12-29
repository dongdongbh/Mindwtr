import { format } from 'date-fns';
import { describe, expect, it } from 'vitest';
import { safeParseDate } from './date';
import {
    buildRRuleString,
    getRecurringTaskPreviewDate,
    createNextRecurringTask,
    createProjectedRecurringTask,
    editRRuleString,
    expandCalendarRecurringTasksInRange,
    formatRecurrenceLabel,
    normalizeRecurrenceForLoad,
    parseRRuleString,
    projectNextRecurringTask,
} from './recurrence';
import {
    editTaskDraftRecurrence,
    getTaskDraftRecurrenceMonths,
    toggleRecurrenceMonth,
    type TaskDraftRecurrence,
} from './task-editor-schedule';
import { getLocalizedMonthLabel } from './recurrence-constants';
import { applyTaskUpdates } from './store-helpers';
import { createTaskDraft, setTaskDraftField, taskDraftToUpdatePatch } from './task-draft';
import type { Recurrence, Task } from './types';

type Strategy = 'strict' | 'fluid';
type Schedule = 'start-only' | 'due-only' | 'both' | 'neither';
type Precision = 'date-only' | 'datetime';

type RuleCase = {
    name: string;
    recurrence: Recurrence;
    anchorDay: string;
    nextDay: string;
};

const RULE_CASES: RuleCase[] = [
    {
        name: 'daily',
        recurrence: { rule: 'daily', rrule: 'FREQ=DAILY;BYMONTH=1' },
        anchorDay: '2027-01-31',
        nextDay: '2028-01-01',
    },
    {
        name: 'weekly',
        recurrence: { rule: 'weekly', byDay: ['SA'], rrule: 'FREQ=WEEKLY;BYMONTH=7;BYDAY=SA' },
        anchorDay: '2027-07-31',
        nextDay: '2028-07-01',
    },
    {
        name: 'monthly-day',
        recurrence: { rule: 'monthly', byMonthDay: [15], rrule: 'FREQ=MONTHLY;BYMONTH=1,7;BYMONTHDAY=15' },
        anchorDay: '2027-01-15',
        nextDay: '2027-07-15',
    },
    {
        name: 'monthly-nth-weekday',
        recurrence: { rule: 'monthly', byDay: ['1MO'], rrule: 'FREQ=MONTHLY;BYMONTH=3,9;BYDAY=1MO' },
        anchorDay: '2027-03-01',
        nextDay: '2027-09-06',
    },
    {
        name: 'yearly',
        recurrence: { rule: 'yearly', rrule: 'FREQ=YEARLY;INTERVAL=2;BYMONTH=1,7' },
        anchorDay: '2027-07-15',
        nextDay: '2029-01-15',
    },
    {
        name: 'COUNT',
        recurrence: { rule: 'daily', count: 40, completedOccurrences: 30, rrule: 'FREQ=DAILY;BYMONTH=1;COUNT=40' },
        anchorDay: '2027-01-31',
        nextDay: '2028-01-01',
    },
];

const dayOf = (value: string | undefined): string | undefined => {
    const parsed = safeParseDate(value);
    return parsed ? format(parsed, 'yyyy-MM-dd') : undefined;
};

const shiftDay = (day: string, days: number): string => {
    const parsed = safeParseDate(day)!;
    parsed.setDate(parsed.getDate() + days);
    return format(parsed, 'yyyy-MM-dd');
};

const withPrecision = (day: string, precision: Precision): string => (
    precision === 'date-only' ? day : `${day}T09:00`
);

const buildTask = (ruleCase: RuleCase, strategy: Strategy, schedule: Schedule, precision: Precision): Task => {
    const anchor = withPrecision(ruleCase.anchorDay, precision);
    const start = withPrecision(shiftDay(ruleCase.anchorDay, -2), precision);
    return {
        id: `by-month-${ruleCase.name}-${strategy}-${schedule}-${precision}`,
        title: 'Month-limited task',
        status: 'next',
        tags: [],
        contexts: [],
        ...(schedule === 'start-only' ? { startTime: anchor } : {}),
        ...(schedule === 'due-only' ? { dueDate: anchor } : {}),
        ...(schedule === 'both' ? { startTime: start, dueDate: anchor } : {}),
        recurrence: { ...ruleCase.recurrence, strategy },
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
    };
};

const completionFor = (ruleCase: RuleCase): string => `${ruleCase.anchorDay}T10:00:00`;

const allowedMonths = (task: Task): number[] => parseRRuleString((task.recurrence as Recurrence).rrule!).byMonth!;

const matrix = RULE_CASES.flatMap((ruleCase) => (['strict', 'fluid'] as const).flatMap((strategy) => (
    (['start-only', 'due-only', 'both', 'neither'] as const).flatMap((schedule) => (
        (['date-only', 'datetime'] as const).map((precision) => ({ ruleCase, strategy, schedule, precision }))
    ))
)));

const fastestMilliseconds = (project: () => unknown): number => {
    let fastest = Number.POSITIVE_INFINITY;
    for (let batch = 0; batch < 5; batch += 1) {
        const started = performance.now();
        for (let run = 0; run < 10; run += 1) project();
        fastest = Math.min(fastest, (performance.now() - started) / 10);
    }
    return fastest;
};

describe('recurrence limited to chosen months (#1664)', () => {
    it.each(matrix.map((entry) => ({
        ...entry,
        label: `${entry.strategy} ${entry.schedule} ${entry.ruleCase.name} ${entry.precision}`,
    })))('creates the next instance in an allowed month: $label', ({ ruleCase, strategy, schedule, precision }) => {
        const task = buildTask(ruleCase, strategy, schedule, precision);
        const completedAt = completionFor(ruleCase);
        const next = createNextRecurringTask(task, completedAt, 'next');

        expect(next).not.toBeNull();
        const anchor = schedule === 'neither'
            ? next!.startTime
            : schedule === 'start-only' ? next!.startTime : next!.dueDate;
        expect(dayOf(anchor)).toBe(ruleCase.nextDay);
        expect(allowedMonths(task)).toContain(safeParseDate(anchor)!.getMonth() + 1);

        if (schedule === 'neither' || precision === 'date-only') {
            expect(anchor).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        } else {
            expect(anchor).toMatch(/T\d{2}:\d{2}/);
            if (strategy === 'strict') expect(anchor).toBe(`${ruleCase.nextDay}T09:00`);
        }
        if (schedule === 'both') {
            expect(dayOf(next!.startTime)).toBe(shiftDay(ruleCase.nextDay, -2));
        }
        if (schedule === 'neither') {
            expect(next!.dueDate).toBeUndefined();
        }

        const nextRecurrence = next!.recurrence as Recurrence;
        expect(nextRecurrence.rrule).toContain(`BYMONTH=${allowedMonths(task).join(',')}`);
        expect(nextRecurrence.strategy).toBe(strategy);
        if (ruleCase.name === 'COUNT') expect(nextRecurrence.completedOccurrences).toBe(31);

        const again = createNextRecurringTask(task, completedAt, 'next');
        expect({ ...again, id: next!.id }).toEqual(next);
        expect(projectNextRecurringTask(task, completedAt)).toEqual(projectNextRecurringTask(task, completedAt));

        const reloaded = normalizeRecurrenceForLoad(JSON.parse(JSON.stringify(nextRecurrence)));
        expect(parseRRuleString(reloaded!.rrule!).byMonth).toEqual(allowedMonths(task));
        expect(normalizeRecurrenceForLoad(reloaded)).toEqual(reloaded);
        const edited = editRRuleString(reloaded!.rrule!, reloaded!.rule, { interval: 1 });
        expect(parseRRuleString(edited).byMonth).toEqual(allowedMonths(task));
    });

    it('matches the calendar preview to the instance completion creates', () => {
        for (const ruleCase of RULE_CASES) {
            const task = { ...buildTask(ruleCase, 'strict', 'due-only', 'date-only'), showFutureRecurrence: true };
            const projected = createProjectedRecurringTask(task, `${ruleCase.anchorDay}T08:00:00`);
            const next = createNextRecurringTask(task, `${ruleCase.anchorDay}T08:00:00`, 'next');
            expect(projected?.dueDate).toBe(next?.dueDate);
        }
    });

    it('walks a daily January series across years without leaving January', () => {
        let task: Task | null = buildTask(RULE_CASES[0], 'strict', 'due-only', 'date-only');
        task = { ...task, dueDate: '2027-01-01' };
        const seen: string[] = [];
        for (let step = 0; step < 70 && task; step += 1) {
            task = createNextRecurringTask(task, `${task.dueDate}T12:00:00`, 'next');
            if (task) seen.push(task.dueDate!);
        }
        expect(seen).toHaveLength(70);
        expect(seen.every((day) => day.slice(5, 7) === '01')).toBe(true);
        expect(seen[29]).toBe('2027-01-31');
        expect(seen[30]).toBe('2028-01-01');
        expect([...seen].sort()).toEqual(seen);
    });

    it('expands calendar occurrences only inside the chosen months', () => {
        const task = { ...buildTask(RULE_CASES[0], 'strict', 'due-only', 'date-only'), dueDate: '2027-01-30', showFutureRecurrence: true };
        const expanded = expandCalendarRecurringTasksInRange(
            task,
            { startIso: '2027-01-01T00:00:00', endIso: '2028-01-03T23:59:59' },
            '2027-01-30T08:00:00',
        );
        expect(expanded.slice(1).map((occurrence) => occurrence.dueDate)).toEqual([
            '2027-01-31', '2028-01-01', '2028-01-02', '2028-01-03',
        ]);
    });

    it('repeats every other year in the chosen months for odd years only', () => {
        const task = buildTask(RULE_CASES[4], 'strict', 'due-only', 'date-only');
        const first = createNextRecurringTask({ ...task, dueDate: '2027-01-15' }, '2027-01-15T10:00:00', 'next');
        const second = createNextRecurringTask(first!, '2027-07-15T10:00:00', 'next');
        expect([first?.dueDate, second?.dueDate]).toEqual(['2027-07-15', '2029-01-15']);
    });

    it('ends at UNTIL and at COUNT', () => {
        const until = buildTask({ ...RULE_CASES[0], recurrence: { rule: 'daily', rrule: 'FREQ=DAILY;BYMONTH=1;UNTIL=20270215' } },
            'strict', 'due-only', 'date-only');
        expect(createNextRecurringTask(until, '2027-01-31T10:00:00', 'next')).toBeNull();
        expect(createNextRecurringTask({ ...until, dueDate: '2027-01-10' }, '2027-01-10T10:00:00', 'next')?.dueDate).toBe('2027-01-11');

        const count = buildTask({ ...RULE_CASES[5], recurrence: { rule: 'daily', count: 31, completedOccurrences: 30, rrule: 'FREQ=DAILY;BYMONTH=1;COUNT=31' } },
            'strict', 'due-only', 'date-only');
        expect(createNextRecurringTask(count, '2027-01-31T10:00:00', 'next')).toBeNull();
    });

    it('ends the series instead of failing when no chosen month can be reached', () => {
        const task = buildTask({
            name: 'unreachable',
            recurrence: { rule: 'monthly', rrule: 'FREQ=MONTHLY;BYMONTHDAY=30;BYMONTH=2' },
            anchorDay: '2027-01-30',
            nextDay: '',
        }, 'strict', 'due-only', 'date-only');
        expect(createNextRecurringTask(task, '2027-01-30T10:00:00', 'next')).toBeNull();
        expect(createProjectedRecurringTask({ ...task, showFutureRecurrence: true }, '2027-01-30T10:00:00')).toBeNull();
    });

    it('parses, builds and edits BYMONTH in one canonical form', () => {
        expect(parseRRuleString('FREQ=DAILY;BYMONTH=7,1,13,x,7').byMonth).toEqual([1, 7]);
        expect(parseRRuleString('FREQ=DAILY;BYMONTH=0').byMonth).toBeUndefined();
        expect(buildRRuleString('daily', undefined, 2, { byMonth: [7, 1] })).toBe('FREQ=DAILY;INTERVAL=2;BYMONTH=1,7');
        expect(editRRuleString('FREQ=DAILY;BYMONTH=1', 'weekly', { byDay: ['MO'] })).toBe('FREQ=WEEKLY;BYMONTH=1;BYDAY=MO');
        expect(editRRuleString('FREQ=DAILY;BYMONTH=1', 'daily', { byMonth: undefined })).toBe('FREQ=DAILY');
        expect(editRRuleString('FREQ=DAILY;COUNT=2;BYMONTH=1;X-FUTURE=1', 'daily', { count: 3 }))
            .toBe('FREQ=DAILY;BYMONTH=1;COUNT=3;X-FUTURE=1');
    });

    it('labels the chosen months and leaves other labels unchanged', () => {
        const t = (key: string) => ({
            'recurrence.daily': 'Daily',
            'recurrence.summaryOnlyInMonths': 'Only in {{months}}',
        } as Record<string, string>)[key] ?? key;
        expect(formatRecurrenceLabel({ recurrence: { rule: 'daily', rrule: 'FREQ=DAILY;BYMONTH=7,1' }, t, locale: 'en' }))
            .toBe('Daily · Only in Jan, Jul');
        expect(formatRecurrenceLabel({ recurrence: { rule: 'daily', rrule: 'FREQ=DAILY' }, t, locale: 'en' })).toBe('Daily');
    });

    it('edits the months in the shared editor model', () => {
        const context = { weekdays: [], defaultUntil: '2027-12-31' };
        const daily: TaskDraftRecurrence = { recurrence: 'daily', recurrenceStrategy: 'strict', recurrenceRRule: 'FREQ=DAILY' };
        const limited = editTaskDraftRecurrence(daily, { kind: 'months', months: [7, 1] }, context);
        expect(limited.recurrenceRRule).toBe('FREQ=DAILY;BYMONTH=1,7');
        expect(getTaskDraftRecurrenceMonths('daily', limited.recurrenceRRule)).toEqual([1, 7]);

        const weekly = editTaskDraftRecurrence(limited, { kind: 'rule', rule: 'weekly' }, context);
        expect(parseRRuleString(weekly.recurrenceRRule).byMonth).toEqual([1, 7]);
        const interval = editTaskDraftRecurrence(weekly, { kind: 'interval', interval: 2 }, context);
        expect(parseRRuleString(interval.recurrenceRRule).byMonth).toEqual([1, 7]);
        const custom = editTaskDraftRecurrence(interval, {
            kind: 'monthlyCustom',
            custom: { interval: 1, mode: 'date', ordinal: '1', weekday: 'MO', monthDays: [15] },
        }, context);
        expect(custom.recurrenceRRule).toBe('FREQ=MONTHLY;BYMONTH=1,7;BYMONTHDAY=15');

        const yearly = editTaskDraftRecurrence(custom, { kind: 'rule', rule: 'yearly' }, context);
        expect(parseRRuleString(yearly.recurrenceRRule).byMonth).toBeUndefined();

        const cleared = editTaskDraftRecurrence(limited, { kind: 'months', months: undefined }, context);
        expect(cleared.recurrenceRRule).toBe('FREQ=DAILY');
    });

    it('saves the chosen months from the editor draft and keeps them through load and the next edit', () => {
        const task: Task = {
            id: 'save-months', title: 'Water the winter plants', status: 'next', tags: [], contexts: [],
            dueDate: '2027-01-31', recurrence: { rule: 'weekly', byDay: ['SA'], rrule: 'FREQ=WEEKLY;BYDAY=SA' },
            createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
        };
        const draft = createTaskDraft(task);
        const edited = editTaskDraftRecurrence(draft, { kind: 'months', months: [1, 7] }, { weekdays: ['SA'], defaultUntil: '2027-12-31' });
        const withMonths = setTaskDraftField(draft, 'recurrenceRRule', edited.recurrenceRRule);
        const patch = taskDraftToUpdatePatch(withMonths, task);
        const saved = applyTaskUpdates(task, patch!, '2026-12-02T00:00:00.000Z').updatedTask;
        const stored = normalizeRecurrenceForLoad(JSON.parse(JSON.stringify(saved.recurrence)))!;
        expect(parseRRuleString(stored.rrule!).byMonth).toEqual([1, 7]);

        const reopened = createTaskDraft({ ...saved, recurrence: stored });
        expect(getTaskDraftRecurrenceMonths(reopened.recurrence, reopened.recurrenceRRule)).toEqual([1, 7]);
        const retitled = taskDraftToUpdatePatch(setTaskDraftField(reopened, 'title', 'Water the plants'), saved);
        const resaved = applyTaskUpdates(saved, retitled!, '2026-12-03T00:00:00.000Z').updatedTask;
        expect(parseRRuleString((resaved.recurrence as Recurrence).rrule!).byMonth).toEqual([1, 7]);
    });

        describe('moved or late occurrences (#1664 review)', () => {
        const monthly = (rrule: string, extra: Partial<Task>, strategy: Strategy = 'strict'): Task => ({
            id: 'moved', title: 'Quarterly report', status: 'next', tags: [], contexts: [],
            recurrence: { rule: 'monthly', strategy, rrule },
            createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', ...extra,
        });
        const quarterly = 'FREQ=MONTHLY;INTERVAL=3;BYMONTH=1,4,7,10';

        it.each([
            ['strict quarterly due moved to February', monthly(quarterly, { dueDate: '2027-02-15' }), '2027-02-15T12:00:00', '2027-07-15'],
            ['strict odd months every 2 due moved to February',
                monthly('FREQ=MONTHLY;INTERVAL=2;BYMONTH=1,3,5,7,9,11', { dueDate: '2027-02-15' }), '2027-02-15T12:00:00', '2027-05-15'],
            ['fluid quarterly completed 19 days late', monthly(quarterly, { dueDate: '2027-01-15' }, 'fluid'), '2027-02-03T12:00:00', '2027-07-03'],
            ['strict quarterly on schedule keeps its phase', monthly(quarterly, { dueDate: '2027-01-15' }), '2027-01-15T12:00:00', '2027-04-15'],
        ])('continues at the next chosen month at least one interval later: %s', (_name, task, completedAt, expected) => {
            expect(createNextRecurringTask(task, completedAt, 'next')?.dueDate).toBe(expected);
        });

        it('continues a quarterly task without dates completed in an unchosen month', () => {
            const next = createNextRecurringTask(monthly(quarterly, {}), '2027-02-03T12:00:00', 'next');
            expect(next?.startTime).toBe('2027-07-03');
        });

        it('still ends a set that no month can reach', () => {
            const task = monthly('FREQ=MONTHLY;BYMONTHDAY=30;BYMONTH=2', { dueDate: '2027-01-30' });
            expect(createNextRecurringTask(task, '2027-01-30T12:00:00', 'next')).toBeNull();
        });

        it('brings an overdue start-only task forward to today', () => {
            const task: Task = {
                id: 'stale', title: 'Stale routine', status: 'next', tags: [], contexts: [], startTime: '2020-01-01',
                recurrence: { rule: 'daily', rrule: 'FREQ=DAILY;BYMONTH=1,2,3,4,5,6,7,8,9,10,11' },
                createdAt: '2019-12-01T00:00:00.000Z', updatedAt: '2019-12-01T00:00:00.000Z',
            };
            expect(createNextRecurringTask(task, '2027-03-05T12:00:00', 'next')?.startTime).toBe('2027-03-05');
        });
    });

    it('previews a month-limited weekday rule quickly', () => {
        const task: Task = {
            id: 'perf', title: 'First weekday in February', status: 'next', tags: [], contexts: [], dueDate: '2027-01-01',
            recurrence: { rule: 'monthly', rrule: 'FREQ=MONTHLY;INTERVAL=2;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=1;BYMONTH=2' },
            createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
        };
        getRecurringTaskPreviewDate(task, '2027-01-10T12:00:00');
        expect(fastestMilliseconds(() => getRecurringTaskPreviewDate(task, '2027-01-10T12:00:00'))).toBeLessThan(5);
        expect(getRecurringTaskPreviewDate(task, '2027-01-10T12:00:00')).toBe('2028-02-01');
    });

    it('jumps a weekly weekday rule to the first matching day of the next chosen month', () => {
        const weekly = (rrule: string): Task => ({
            id: 'weekly-jump', title: 'April chores', status: 'next', tags: [], contexts: [], dueDate: '2027-01-11',
            recurrence: { rule: 'weekly', rrule },
            createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
        });
        expect(getRecurringTaskPreviewDate(weekly('FREQ=WEEKLY;BYDAY=TU;BYMONTH=4'), '2027-01-10T12:00:00')).toBe('2027-04-06');
        expect(getRecurringTaskPreviewDate(weekly('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR,SA,SU;BYMONTH=4'), '2027-01-10T12:00:00')).toBe('2027-04-01');
        expect(getRecurringTaskPreviewDate(weekly('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO;BYMONTH=4'), '2027-01-10T12:00:00')).toBe('2027-04-05');
    });

    describe('COUNT on a long-overdue month-limited repeat counts only the chosen months', () => {
        const overdue = (rule: Recurrence['rule'], rrule: string, count: number, dueDate = '2024-12-31'): Task => ({
            id: 'overdue-count', title: 'December routine', status: 'next', tags: [], contexts: [], dueDate,
            showFutureRecurrence: true,
            recurrence: { rule, count, rrule: `${rrule};COUNT=${count}` },
            createdAt: '2024-12-01T00:00:00.000Z', updatedAt: '2024-12-01T00:00:00.000Z',
        });
        const now = '2026-12-14T12:00:00';

        it.each([
            ['daily', 'daily', 'FREQ=DAILY;BYMONTH=12', 47, '2026-12-15'],
            ['weekly', 'weekly', 'FREQ=WEEKLY;BYMONTH=12', 9, '2026-12-15'],
            ['monthly', 'monthly', 'FREQ=MONTHLY;BYMONTH=12', 3, '2026-12-31'],
            ['yearly', 'yearly', 'FREQ=YEARLY;BYMONTH=6,12', 5, '2026-12-31'],
        ] as const)('%s', (_name, rule, rrule, lastOccurrence, expected) => {
            const last = overdue(rule, rrule, lastOccurrence);
            expect(createProjectedRecurringTask(last, now)?.dueDate).toBe(expected);
            const range = expandCalendarRecurringTasksInRange(last, { startIso: '2026-12-01T00:00:00', endIso: '2027-01-01T00:00:00' }, now);
            expect(range.slice(1).map((task) => task.dueDate)).toEqual([expected]);
            expect(createProjectedRecurringTask(overdue(rule, rrule, lastOccurrence - 1), now)).toBeNull();
        });

        it('stays fast when overdue by ten years', () => {
            const rrule = 'FREQ=DAILY;BYMONTH=2,3,4,5,6,7,8,9,10,11,12';
            let chosenDays = 0;
            for (let day = new Date(2017, 11, 31); day <= new Date(2027, 2, 6); day.setDate(day.getDate() + 1)) {
                if (day.getMonth() !== 0) chosenDays += 1;
            }
            const task = overdue('daily', rrule, chosenDays, '2017-12-31');
            const now = '2027-03-05T12:00:00';
            expect(createProjectedRecurringTask(task, now)?.dueDate).toBe('2027-03-06');
            expect(getRecurringTaskPreviewDate(task, now)).toBe('2018-02-01');
            expect(fastestMilliseconds(() => createProjectedRecurringTask(task, now))).toBeLessThan(5);
            expect(fastestMilliseconds(() => getRecurringTaskPreviewDate(task, now))).toBeLessThan(5);
            expect(createProjectedRecurringTask(overdue('daily', rrule, chosenDays - 1, '2017-12-31'), now)).toBeNull();
        });
    });

    it('treats all twelve months as no limit', () => {
        expect(parseRRuleString('FREQ=DAILY;BYMONTH=1,2,3,4,5,6,7,8,9,10,11,12').byMonth).toBeUndefined();
        expect(buildRRuleString('daily', undefined, 1, { byMonth: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] })).toBe('FREQ=DAILY');
    });

    it('shows the months of an imported yearly rule in the editor and lets them be removed', () => {
        expect(getTaskDraftRecurrenceMonths('yearly', 'FREQ=YEARLY;BYMONTH=1,7')).toEqual([1, 7]);
        const yearly: TaskDraftRecurrence = { recurrence: 'yearly', recurrenceStrategy: 'strict', recurrenceRRule: 'FREQ=YEARLY;BYMONTH=1,7' };
        expect(editTaskDraftRecurrence(yearly, { kind: 'months', months: undefined }, { weekdays: [], defaultUntil: '' }).recurrenceRRule)
            .toBe('FREQ=YEARLY');
    });

    it('names months in full for screen readers', () => {
        expect(getLocalizedMonthLabel(7, 'en', 'long')).toBe('July');
        expect(getLocalizedMonthLabel(7, 'en')).toBe('Jul');
    });

    it('keeps at least one month when toggling', () => {
        expect(toggleRecurrenceMonth([1], 7)).toEqual([1, 7]);
        expect(toggleRecurrenceMonth([1, 7], 1)).toEqual([7]);
        expect(toggleRecurrenceMonth([7], 7)).toEqual([7]);
    });
});
