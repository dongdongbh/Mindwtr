import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createNextRecurringTask } from './recurrence';
import type { Recurrence, Task, TaskStatus } from './types';

type ScheduleFields = Pick<Task, 'startTime' | 'dueDate' | 'reviewAt'>;

type MatrixCase = {
    name: string;
    completedAt: string;
    schedule: ScheduleFields;
    recurrence: Task['recurrence'];
    previousStatus?: TaskStatus;
    localApiRefusesIn?: readonly string[];
};

type MatrixRow = {
    name: string;
    timeZone: string;
    posixTimeZone: string;
    completedAt: string;
    previousStatus: TaskStatus;
    task: Task;
    expected: Record<string, unknown> | null;
    coreError?: string;
    localApi: 'match' | 'refuse';
};

const FIXTURE_URL = new URL('./fixtures/recurrence-local-api-matrix.json', import.meta.url);
const WRITE_FLAG = 'MINDWTR_WRITE_RECURRENCE_MATRIX';

const ZONES = [
    { timeZone: 'UTC', posixTimeZone: 'UTC0' },
    { timeZone: 'America/New_York', posixTimeZone: 'EST5EDT,M3.2.0/2,M11.1.0/2' },
    { timeZone: 'Asia/Shanghai', posixTimeZone: 'CST-8' },
] as const;
const ALL_ZONES = ZONES.map((zone) => zone.timeZone);

const MATRIX_COMPLETED_AT = '2026-12-18T23:30:00.000Z';
const MATRIX_FORMATS = {
    'date-only': { startTime: '2026-12-18', dueDate: '2026-12-19' },
    datetime: { startTime: '2026-12-18T09:00:00.000Z', dueDate: '2026-12-19T17:00:00.000Z' },
} as const;
const MATRIX_SHAPES = {
    'start-only': (dates: { startTime: string; dueDate: string }): ScheduleFields => ({ startTime: dates.startTime }),
    'due-only': (dates: { startTime: string; dueDate: string }): ScheduleFields => ({ dueDate: dates.dueDate }),
    both: (dates: { startTime: string; dueDate: string }): ScheduleFields => ({ ...dates }),
    neither: (): ScheduleFields => ({}),
} as const;

const recurrenceFor = (strategy: 'strict' | 'fluid', rule: Recurrence['rule']): Recurrence => (
    strategy === 'fluid' ? { rule, strategy: 'fluid' } : { rule }
);

const matrixCases = (): MatrixCase[] => {
    const cases: MatrixCase[] = [];
    for (const strategy of ['strict', 'fluid'] as const) {
        for (const [shapeName, shape] of Object.entries(MATRIX_SHAPES)) {
            for (const rule of ['daily', 'weekly', 'monthly'] as const) {
                const formats = shapeName === 'neither' ? ['date-only'] as const : ['date-only', 'datetime'] as const;
                for (const format of formats) {
                    cases.push({
                        name: `matrix ${strategy} ${shapeName} ${rule} ${shapeName === 'neither' ? 'unscheduled' : format}`,
                        completedAt: MATRIX_COMPLETED_AT,
                        schedule: shape(MATRIX_FORMATS[format]),
                        recurrence: recurrenceFor(strategy, rule),
                    });
                }
            }
        }
    }
    return cases;
};

const namedCases = (): MatrixCase[] => [
    {
        name: 'undated daily completed in the New York evening',
        completedAt: '2026-12-19T02:00:00.000Z',
        schedule: {},
        recurrence: recurrenceFor('fluid', 'daily'),
    },
    {
        name: 'trace a: fluid weekly with start and due completed on the due day',
        completedAt: '2026-12-18T12:00:00.000Z',
        schedule: { startTime: '2026-12-16', dueDate: '2026-12-18' },
        recurrence: recurrenceFor('fluid', 'weekly'),
    },
    {
        name: 'trace a: fluid weekly with a future start',
        completedAt: '2026-12-18T12:00:00.000Z',
        schedule: { startTime: '2026-12-20', dueDate: '2026-12-24' },
        recurrence: recurrenceFor('fluid', 'weekly'),
    },
    {
        name: 'trace b: fluid daily overdue date-only due completed late in the UTC day',
        completedAt: '2026-12-18T23:30:00Z',
        schedule: { dueDate: '2026-12-10' },
        recurrence: recurrenceFor('fluid', 'daily'),
    },
    {
        name: 'trace c: strict daily overdue start and due',
        completedAt: '2026-12-18T12:00:00.000Z',
        schedule: { startTime: '2026-12-09', dueDate: '2026-12-10' },
        recurrence: recurrenceFor('strict', 'daily'),
    },
    {
        name: 'overdue strict weekly start and due datetime',
        completedAt: '2026-12-18T12:00:00.000Z',
        schedule: { startTime: '2026-11-30T09:00:00.000Z', dueDate: '2026-12-01T17:00:00.000Z' },
        recurrence: recurrenceFor('strict', 'weekly'),
    },
    {
        name: 'overdue strict monthly start only',
        completedAt: '2026-12-18T12:00:00.000Z',
        schedule: { startTime: '2026-09-15' },
        recurrence: recurrenceFor('strict', 'monthly'),
    },
    {
        name: 'overdue strict daily due only keeps one step',
        completedAt: '2026-12-18T12:00:00.000Z',
        schedule: { dueDate: '2026-12-01' },
        recurrence: recurrenceFor('strict', 'daily'),
    },
    {
        name: 'overdue fluid monthly start datetime',
        completedAt: '2026-12-18T12:00:00.000Z',
        schedule: { startTime: '2026-10-31T08:00:00.000Z' },
        recurrence: recurrenceFor('fluid', 'monthly'),
    },
    {
        name: 'strict daily start on the completion day with a due date',
        completedAt: '2026-12-18T12:00:00.000Z',
        schedule: { startTime: '2026-12-17', dueDate: '2026-12-18' },
        recurrence: recurrenceFor('strict', 'daily'),
    },
    {
        name: 'strict daily start-only on the day before completion',
        completedAt: '2026-12-18T12:00:00.000Z',
        schedule: { startTime: '2026-12-17' },
        recurrence: recurrenceFor('strict', 'daily'),
    },
    {
        name: 'strict monthly start and due across a month end',
        completedAt: '2027-01-20T12:00:00.000Z',
        schedule: { startTime: '2027-01-28', dueDate: '2027-01-31' },
        recurrence: recurrenceFor('strict', 'monthly'),
    },
    {
        name: 'strict monthly due datetime near the end of a UTC day',
        completedAt: '2027-01-20T12:00:00.000Z',
        schedule: { dueDate: '2027-01-30T20:00:00.000Z' },
        recurrence: recurrenceFor('strict', 'monthly'),
    },
    {
        name: 'strict yearly review only',
        completedAt: '2026-12-18T12:00:00.000Z',
        schedule: { reviewAt: '2026-12-20' },
        recurrence: recurrenceFor('strict', 'yearly'),
    },
    {
        name: 'strict weekly review only datetime',
        completedAt: '2026-12-18T12:00:00.000Z',
        schedule: { reviewAt: '2026-12-20T10:00:00.000Z' },
        recurrence: recurrenceFor('strict', 'weekly'),
    },
    {
        name: 'strict daily instant without milliseconds',
        completedAt: '2026-12-18T12:00:00.000Z',
        schedule: { dueDate: '2026-12-19T09:00:00Z' },
        recurrence: recurrenceFor('strict', 'daily'),
    },
    {
        name: 'strict daily instant with an offset',
        completedAt: '2026-12-18T12:00:00.000Z',
        schedule: { dueDate: '2026-12-19T09:00:00+02:00' },
        recurrence: recurrenceFor('strict', 'daily'),
    },
    {
        name: 'strict daily instant across the March daylight saving change',
        completedAt: '2026-03-07T15:00:00.000Z',
        schedule: { dueDate: '2026-03-07T14:00:00.000Z' },
        recurrence: recurrenceFor('strict', 'daily'),
    },
    {
        name: 'strict weekly instant across the November daylight saving change',
        completedAt: '2026-10-30T15:00:00.000Z',
        schedule: { dueDate: '2026-10-30T13:00:00.000Z' },
        recurrence: recurrenceFor('strict', 'weekly'),
    },
    {
        name: 'strict daily floating time with seconds',
        completedAt: '2026-12-18T12:00:00.000Z',
        schedule: { dueDate: '2026-12-19T09:00:30' },
        recurrence: recurrenceFor('strict', 'daily'),
    },
    {
        name: 'strict weekly floating time',
        completedAt: '2026-12-18T12:00:00.000Z',
        schedule: { startTime: '2026-12-19T08:00', dueDate: '2026-12-19T09:00' },
        recurrence: recurrenceFor('strict', 'weekly'),
    },
    {
        name: 'fluid daily floating due',
        completedAt: '2026-12-18T12:00:00.000Z',
        schedule: { dueDate: '2026-12-17T09:00' },
        recurrence: recurrenceFor('fluid', 'daily'),
    },
    {
        name: 'fluid weekly future due only',
        completedAt: '2026-12-18T12:00:00.000Z',
        schedule: { dueDate: '2026-12-25' },
        recurrence: recurrenceFor('fluid', 'weekly'),
    },
    {
        name: 'object interval without an rrule',
        completedAt: '2026-12-18T12:00:00.000Z',
        schedule: { dueDate: '2026-12-19' },
        recurrence: { rule: 'daily', interval: 3 } as unknown as Recurrence,
    },
    {
        name: 'rrule without a rule field',
        completedAt: '2026-12-18T12:00:00.000Z',
        schedule: { dueDate: '2026-12-19' },
        recurrence: { rrule: 'FREQ=DAILY' } as unknown as Recurrence,
        localApiRefusesIn: ALL_ZONES,
    },
    {
        name: 'strict daily stops at a date-only until',
        completedAt: '2026-12-18T12:00:00.000Z',
        schedule: { dueDate: '2026-12-19' },
        recurrence: { rule: 'daily', until: '2026-12-19' },
    },
    {
        name: 'strict daily continues up to a date-only until',
        completedAt: '2026-12-18T12:00:00.000Z',
        schedule: { dueDate: '2026-12-18' },
        recurrence: { rule: 'daily', until: '2026-12-19' },
    },
    {
        name: 'strict daily instant until near a local day edge',
        completedAt: '2026-12-18T12:00:00.000Z',
        schedule: { dueDate: '2026-12-18T20:00:00.000Z' },
        recurrence: { rule: 'daily', until: '2026-12-19' },
    },
    {
        name: 'strict daily stops at an instant until',
        completedAt: '2026-12-18T12:00:00.000Z',
        schedule: { dueDate: '2026-12-18T09:00:00.000Z' },
        recurrence: { rule: 'daily', until: '2026-12-19T08:00:00.000Z' },
    },
    {
        name: 'weekly byDay needs the app',
        completedAt: '2026-12-18T12:00:00.000Z',
        schedule: { dueDate: '2026-12-18' },
        recurrence: { rule: 'weekly', byDay: ['MO', 'FR'] },
        localApiRefusesIn: ALL_ZONES,
    },
    {
        name: 'monthly byMonthDay needs the app',
        completedAt: '2026-12-18T12:00:00.000Z',
        schedule: { dueDate: '2026-12-15' },
        recurrence: { rule: 'monthly', byMonthDay: [1, 15] },
        localApiRefusesIn: ALL_ZONES,
    },
    {
        name: 'strict daily floating time in the spring-forward gap needs the app in New York',
        completedAt: '2026-03-07T12:00:00.000Z',
        schedule: { dueDate: '2026-03-07T02:30' },
        recurrence: recurrenceFor('strict', 'daily'),
        localApiRefusesIn: ['America/New_York'],
    },
    {
        name: 'strict monthly counted series stores anchors',
        completedAt: '2026-12-18T12:00:00.000Z',
        schedule: { dueDate: '2026-12-31' },
        recurrence: { rule: 'monthly', count: 5, completedOccurrences: 2 },
    },
];

const snapshot = (task: Task | null): Record<string, unknown> | null => {
    if (!task) return null;
    const { id: _id, ...rest } = task;
    return JSON.parse(JSON.stringify(rest)) as Record<string, unknown>;
};

const buildRows = (): MatrixRow[] => {
    const originalTimeZone = process.env.TZ;
    const rows: MatrixRow[] = [];
    try {
        for (const zone of ZONES) {
            process.env.TZ = zone.timeZone;
            for (const testCase of [...matrixCases(), ...namedCases()]) {
                const previousStatus = testCase.previousStatus ?? 'next';
                const task: Task = {
                    id: 'matrix-task',
                    title: 'Matrix task',
                    status: previousStatus,
                    ...testCase.schedule,
                    recurrence: testCase.recurrence,
                    tags: [],
                    contexts: [],
                    createdAt: '2026-01-01T00:00:00.000Z',
                    updatedAt: '2026-01-01T00:00:00.000Z',
                };
                let expected: Record<string, unknown> | null = null;
                let coreError: string | undefined;
                try {
                    expected = snapshot(createNextRecurringTask(task, testCase.completedAt, previousStatus, {
                        createId: () => 'matrix-next',
                    }));
                } catch (error) {
                    coreError = error instanceof Error ? error.message : String(error);
                }
                const refuses = (testCase.localApiRefusesIn ?? []).includes(zone.timeZone);
                rows.push({
                    name: testCase.name,
                    timeZone: zone.timeZone,
                    posixTimeZone: zone.posixTimeZone,
                    completedAt: testCase.completedAt,
                    previousStatus,
                    task,
                    expected,
                    ...(coreError ? { coreError } : {}),
                    localApi: refuses || coreError ? 'refuse' : 'match',
                });
            }
        }
    } finally {
        if (originalTimeZone === undefined) delete process.env.TZ;
        else process.env.TZ = originalTimeZone;
    }
    return rows;
};

describe('local API recurrence matrix fixture', () => {
    it('pins each zone so date math follows that zone', () => {
        const originalTimeZone = process.env.TZ;
        try {
            process.env.TZ = 'Asia/Shanghai';
            expect(new Date(MATRIX_COMPLETED_AT).getDate()).toBe(19);
            process.env.TZ = 'America/New_York';
            expect(new Date(MATRIX_COMPLETED_AT).getDate()).toBe(18);
        } finally {
            if (originalTimeZone === undefined) delete process.env.TZ;
            else process.env.TZ = originalTimeZone;
        }
    });

    it('matches the committed table written from createNextRecurringTask', () => {
        const rows = buildRows();
        expect(new Set(rows.map((row) => row.timeZone))).toEqual(new Set(ALL_ZONES));
        if (process.env[WRITE_FLAG] === '1') {
            writeFileSync(FIXTURE_URL, `${JSON.stringify(rows, null, 2)}\n`);
        }
        expect(JSON.parse(readFileSync(FIXTURE_URL, 'utf8'))).toEqual(rows);
    });
});
