import { describe, expect, it } from 'vitest';

import { serializeMindwtrCsv } from './mindwtr-csv-export';
import { MINDWTR_CSV_COLUMNS, MINDWTR_CSV_KNOWN_COLUMNS } from './mindwtr-csv-columns';
import { applyMindwtrCsvImport, parseMindwtrCsvImportSource } from './mindwtr-csv-import';
import { normalizeContextName } from './import-source-reader';
import { createNextRecurringTask } from './recurrence';
import { getProjectFlowMode } from './task-utils';
import type { AppData, Project, Recurrence, Section, Task } from './types';

const task = (overrides: Partial<Task> = {}): Task => ({
    id: 'task-1',
    title: 'Draft launch email',
    status: 'next',
    tags: [],
    contexts: [],
    createdAt: '2026-08-01T09:00:00.000Z',
    updatedAt: '2026-08-01T09:00:00.000Z',
    ...overrides,
} as Task);

const project = (overrides: Partial<Project> = {}): Project => ({
    id: 'project-1',
    title: 'Marketing',
    color: '#000000',
    status: 'active',
    order: 0,
    createdAt: '2026-08-01T00:00:00.000Z',
    updatedAt: '2026-08-01T00:00:00.000Z',
    ...overrides,
} as Project);

const appData = (overrides: Partial<AppData> = {}): AppData => ({
    tasks: [],
    projects: [],
    sections: [],
    areas: [],
    settings: {},
    ...overrides,
});

const reimport = (csv: string) => {
    const result = parseMindwtrCsvImportSource({ fileName: 'export.csv', text: csv });
    expect(result.errors).toEqual([]);
    expect(result.valid).toBe(true);
    return result.parsedData!;
};

describe('serializeMindwtrCsv', () => {
    it('writes the documented header, and the importer accepts every column of it', () => {
        const header = serializeMindwtrCsv(appData()).split('\n')[0];

        expect(header).toBe(MINDWTR_CSV_COLUMNS.join(','));


        for (const column of MINDWTR_CSV_COLUMNS) {
            expect(MINDWTR_CSV_KNOWN_COLUMNS.has(column.toUpperCase())).toBe(true);
        }
    });

    it('round-trips every field the importer preserves', () => {
        const data = appData({
            areas: [{ id: 'area-1', name: 'Work', createdAt: '2026-08-01T00:00:00.000Z', updatedAt: '2026-08-01T00:00:00.000Z' }] as AppData['areas'],
            projects: [project({ areaId: 'area-1' })],
            sections: [{ id: 'section-1', projectId: 'project-1', title: 'Launch', order: 0, createdAt: '2026-08-01T00:00:00.000Z', updatedAt: '2026-08-01T00:00:00.000Z' }] as Section[],
            tasks: [task({
                projectId: 'project-1',
                sectionId: 'section-1',
                status: 'waiting',
                description: 'Multi-line\ndescription text',
                contexts: ['@phone', '@home'],
                tags: ['#urgent', '#review'],
                assignedTo: 'Alex',
                priority: 'high',
                energyLevel: 'low',
                startTime: '2026-09-01',
                dueDate: '2026-09-05T14:30:00.000Z',
                reviewAt: '2026-09-10',
                location: 'Office',
                order: 5,
                checklist: [
                    { id: 'c1', title: 'Draft copy', isCompleted: true },
                    { id: 'c2', title: 'Get approval', isCompleted: false },
                ],
            })],
        });

        const parsed = reimport(serializeMindwtrCsv(data));

        expect(parsed.areas).toMatchObject([{ name: 'Work' }]);
        expect(parsed.projects).toMatchObject([{ name: 'Marketing' }]);
        expect(parsed.sections).toMatchObject([{ name: 'Launch' }]);
        expect(parsed.tasks).toHaveLength(1);
        expect(parsed.tasks[0]).toMatchObject({
            title: 'Draft launch email',
            description: 'Multi-line\ndescription text',
            status: 'waiting',
            contexts: ['@phone', '@home'],
            tags: ['#urgent', '#review'],
            assignedTo: 'Alex',
            priority: 'high',
            energyLevel: 'low',
            reviewAt: '2026-09-10',
            location: 'Office',
            order: 5,
            createdAt: '2026-08-01T09:00:00.000Z',
            sourceIdentityKind: 'explicit-id',
            sourceId: 'task-1',
        });
        expect(parsed.tasks[0].checklist).toMatchObject([
            { title: 'Draft copy', isCompleted: true },
            { title: 'Get approval', isCompleted: false },
        ]);

        expect(parsed.tasks[0].startTime).toBe('2026-09-01');
        expect(new Date(parsed.tasks[0].dueDate!).toISOString()).toBe('2026-09-05T14:30:00.000Z');
    });

    it.each(['urgent', 'high', 'medium', 'low'] as const)('round-trips the priority %s (#1744)', (priority) => {
        const csv = serializeMindwtrCsv(appData({ tasks: [task({ priority })] }));

        expect(reimport(csv).tasks[0].priority).toBe(priority);
    });

    it.each([
        { mode: 'parallel', flow: {}, cells: 'parallel,,parallel' },
        { mode: 'sequential', flow: { isSequential: true }, cells: 'sequential,across sections,parallel' },
        { mode: 'sequential within sections', flow: { isSequential: true, sequentialScope: 'section' }, cells: 'sequential,within sections,parallel' },
        { mode: 'per section', flow: { isSequential: false, perSectionFlow: true }, cells: 'per section,,sequential', sectionFlow: true },
    ] as const)('round-trips the flow of a project: $mode (#1742, #1743)', ({ flow, cells, ...rest }) => {
        const sectionFlow = 'sectionFlow' in rest;
        const source = appData({
            tasks: [task({ projectId: 'project-1', sectionId: 'section-1' })],
            projects: [project(flow)],
            sections: [{
                id: 'section-1', projectId: 'project-1', title: 'Drafts', order: 0, isSequential: sectionFlow,
                createdAt: '2026-08-01T00:00:00.000Z', updatedAt: '2026-08-01T00:00:00.000Z',
            }],
        });
        const csv = serializeMindwtrCsv(source);
        const parsed = parseMindwtrCsvImportSource({ fileName: 'export.csv', text: csv });
        const imported = applyMindwtrCsvImport(appData(), parsed.parsedData!).data;

        expect(csv.split('\n')[1].endsWith(`,${cells}`)).toBe(true);
        expect(parsed.warnings).toEqual([]);
        expect(getProjectFlowMode(imported.projects[0])).toBe(getProjectFlowMode(source.projects[0]));
        expect(imported.projects[0].sequentialScope ?? 'project').toBe(source.projects[0].sequentialScope ?? 'project');
        expect(imported.sections[0].isSequential ?? false).toBe(sectionFlow);
    });

    it('leaves the flow cells empty for a task without a project', () => {
        expect(serializeMindwtrCsv(appData({ tasks: [task()] })).endsWith(',,,')).toBe(true);
    });

    it('round-trips the waiting-since date of a waiting task', () => {
        const waitingSince = '2026-12-01T09:00:00.000Z';
        const exported = appData({ tasks: [task({ id: 'waiting-task', status: 'waiting', waitingSince })] });

        const parsed = reimport(serializeMindwtrCsv(exported));
        expect(parsed.tasks[0]).toMatchObject({ sourceId: 'waiting-task', status: 'waiting', waitingSince });
        expect(applyMindwtrCsvImport(appData(), parsed).data.tasks[0]).toMatchObject({ status: 'waiting', waitingSince });
    });

    it('round-trips task cancellation without manufacturing a completion timestamp', () => {
        const cancelledAt = '2026-09-07T12:00:00.000Z';
        const exported = appData({
            tasks: [task({
                id: 'cancelled-task',
                status: 'archived',
                cancelledAt,
                completedAt: undefined,
            })],
        });

        const parsed = reimport(serializeMindwtrCsv(exported));
        expect(parsed.tasks[0]).toMatchObject({
            sourceId: 'cancelled-task',
            status: 'archived',
            cancelledAt,
        });
        expect(parsed.tasks[0].completedAt).toBeUndefined();

        const imported = applyMindwtrCsvImport(appData(), parsed);
        expect(imported.data.tasks[0]).toMatchObject({ status: 'archived', cancelledAt });
        expect(imported.data.tasks[0].completedAt).toBeUndefined();
    });


    it('re-imports an export onto the same tasks instead of duplicating them', () => {
        const data = appData({ tasks: [task({ id: 'stable-id' }), task({ id: 'other-id', title: 'Second' })] });

        const result = applyMindwtrCsvImport(data, reimport(serializeMindwtrCsv(data)));

        expect(result.data.tasks).toHaveLength(2);
        expect(result.data.tasks.map((item) => item.id).sort()).toEqual(['other-id', 'stable-id']);
    });


    it('adds nothing at all when an unmodified export is re-imported', () => {
        const data = appData({
            areas: [{ id: 'area-1', name: 'Work', createdAt: '2026-08-01T00:00:00.000Z', updatedAt: '2026-08-01T00:00:00.000Z' }] as AppData['areas'],
            projects: [project({ areaId: 'area-1' })],
            sections: [{ id: 'section-1', projectId: 'project-1', title: 'Launch', order: 0, createdAt: '2026-08-01T00:00:00.000Z', updatedAt: '2026-08-01T00:00:00.000Z' }] as Section[],
            tasks: [task({ id: 'stable-id', projectId: 'project-1', sectionId: 'section-1' })],
        });

        const result = applyMindwtrCsvImport(data, reimport(serializeMindwtrCsv(data)));

        expect(result.data.tasks).toHaveLength(1);
        expect(result.data.projects).toHaveLength(1);
        expect(result.data.sections).toHaveLength(1);
        expect(result.data.areas).toHaveLength(1);
        expect(result.data.areas.map((area) => area.name)).toEqual(['Work']);
        expect(result.data.projects.map((item) => item.title)).toEqual(['Marketing']);
    });


    it('never carries a container from a tombstoned task or into a deleted project', () => {
        const data = appData({
            projects: [project({ deletedAt: '2026-08-02T00:00:00.000Z' })],
            tasks: [
                task({ id: 'gone', title: 'Old', projectId: 'project-1', deletedAt: '2026-08-02T00:00:00.000Z' }),
                task({ id: 'fresh', title: 'New' }),
            ],
        });
        const csv = serializeMindwtrCsv(appData({
            projects: [project()],
            tasks: [task({ id: 'gone', title: 'Old', projectId: 'project-1' }), task({ id: 'added', title: 'Added', projectId: 'project-1' })],
        }));

        const result = applyMindwtrCsvImport(data, reimport(csv));

        const added = result.data.tasks.find((item) => item.title === 'Added');
        expect(added?.projectId).toBeDefined();
        const landedIn = result.data.projects.find((item) => item.id === added?.projectId);
        expect(landedIn?.deletedAt).toBeUndefined();
    });


    it('does not let row order decide where a moved task redirects new rows', () => {
        const exported = appData({
            projects: [project({ id: 'proj-alpha', title: 'Alpha' }), project({ id: 'proj-beta', title: 'Beta' })],
            tasks: [
                task({ id: 't1', title: 'One', projectId: 'proj-alpha' }),
                task({ id: 't2', title: 'Two', projectId: 'proj-alpha' }),
                task({ id: 't3', title: 'Three', projectId: 'proj-alpha' }),
            ],
        });
        const live = appData({
            projects: exported.projects,

            tasks: [task({ id: 't1', title: 'One', projectId: 'proj-beta' }), task({ id: 't2', title: 'Two', projectId: 'proj-alpha' })],
        });

        const forward = serializeMindwtrCsv(exported);
        const lines = forward.split('\n');
        const reversed = [lines[0], ...lines.slice(1).reverse()].join('\n');

        const landed = (csv: string) => {
            const result = applyMindwtrCsvImport(live, reimport(csv));
            const three = result.data.tasks.find((item) => item.title === 'Three');
            expect(three?.projectId).toBeDefined();
            return result.data.projects.find((item) => item.id === three?.projectId)?.title;
        };

        expect(landed(forward)).toBe(landed(reversed));
        expect(landed(forward)).not.toBe('Beta');
    });


    it('never pairs a resolved project with another project\'s section', () => {
        const csv = serializeMindwtrCsv(appData({ tasks: [task({ id: 't1', title: 'One' })] }))
            .replace('One,,next,,,', 'One,,next,Alpha,Sprint,');


        const seeded = applyMindwtrCsvImport(appData({}), reimport(csv));
        const alpha = seeded.data.projects[0];
        const sprint = seeded.data.sections[0];
        expect(sprint?.projectId).toBe(alpha?.id);


        const live = appData({
            projects: [alpha, project({ id: 'proj-beta', title: 'Beta' })],
            sections: [sprint, { id: 'sec-s2', projectId: 'proj-beta', title: 'Backlog', order: 0, createdAt: '2026-08-01T00:00:00.000Z', updatedAt: '2026-08-01T00:00:00.000Z' }] as unknown as Section[],
            tasks: seeded.data.tasks.map((item) => ({ ...item, projectId: 'proj-beta', sectionId: 'sec-s2' })),
        });

        const withNewRow = `${csv}\nThree,,next,Alpha,Sprint,,,,,,,,,,,,,0,t3,2026-08-01T00:00:00.000Z`;
        const result = applyMindwtrCsvImport(live, reimport(withNewRow));

        const three = result.data.tasks.find((item) => item.title === 'Three');
        expect(three?.projectId).toBeDefined();
        expect(three?.sectionId).not.toBe('sec-s2');
        if (three?.sectionId) {
            const section = result.data.sections.find((item) => item.id === three.sectionId);
            expect(section?.projectId).toBe(three.projectId);
        }
    });

    it('skips rather than duplicates a re-imported export whose fields were edited', () => {
        const data = appData({ tasks: [task({ id: 'stable-id', title: 'Before' })] });
        const edited = serializeMindwtrCsv(data).replace('Before', 'After');

        const result = applyMindwtrCsvImport(data, reimport(edited));

        expect(result.data.tasks).toHaveLength(1);
        expect(result.data.tasks[0]).toMatchObject({ id: 'stable-id', title: 'Before' });
        expect(result.warnings.join(' ')).toContain('already imported');
    });

    it('survives quotes, delimiters, newlines and CJK in text', () => {
        const title = 'Say "hello", 你好\nand more; done';
        const parsed = reimport(serializeMindwtrCsv(appData({ tasks: [task({ title, location: 'a;b,c' })] })));

        expect(parsed.tasks[0].title).toBe(title);
        expect(parsed.tasks[0].location).toBe('a;b,c');
    });

    it('round-trips through a semicolon delimiter too', () => {
        const parsed = reimport(serializeMindwtrCsv(
            appData({ tasks: [task({ title: 'Comma, inside', location: 'x;y' })] }),
            { delimiter: ';' },
        ));

        expect(parsed.tasks[0].title).toBe('Comma, inside');
        expect(parsed.tasks[0].location).toBe('x;y');
    });

    it('never exports tombstones, which the CSV format cannot represent', () => {
        const data = appData({
            tasks: [
                task({ id: 'live' }),
                task({ id: 'deleted', title: 'Soft deleted', deletedAt: '2026-08-02T00:00:00.000Z' }),
                task({ id: 'purged', title: 'Purged', deletedAt: '2026-08-02T00:00:00.000Z', purgedAt: '2026-08-03T00:00:00.000Z' }),
            ],
        });

        const parsed = reimport(serializeMindwtrCsv(data));


        expect(parsed.tasks.map((item) => item.sourceId)).toEqual(['live']);
    });

    it('drops a section whose project was deleted, matching what import would do', () => {
        const data = appData({
            projects: [project({ deletedAt: '2026-08-02T00:00:00.000Z' })],
            sections: [{ id: 'section-1', projectId: 'project-1', title: 'Launch', order: 0, createdAt: '2026-08-01T00:00:00.000Z', updatedAt: '2026-08-01T00:00:00.000Z' }] as Section[],
            tasks: [task({ projectId: 'project-1', sectionId: 'section-1' })],
        });

        const parsed = reimport(serializeMindwtrCsv(data));

        expect(parsed.projects).toEqual([]);
        expect(parsed.sections).toEqual([]);
        expect(parsed.tasks[0].projectSourceKey).toBeUndefined();
    });


    const RECURRENCE_MATRIX: Array<{ name: string; recurrence: Recurrence; cell: string; imported: Recurrence }> = [
        {
            name: 'daily',
            recurrence: { rule: 'daily' },
            cell: 'FREQ=DAILY',
            imported: { rule: 'daily', rrule: 'FREQ=DAILY' },
        },
        {
            name: 'every 3 days after completion',
            recurrence: { rule: 'daily', strategy: 'fluid', rrule: 'FREQ=DAILY;INTERVAL=3' },
            cell: 'FREQ=DAILY;INTERVAL=3;X-MINDWTR-STRATEGY=FLUID',
            imported: { rule: 'daily', strategy: 'fluid', rrule: 'FREQ=DAILY;INTERVAL=3' },
        },
        {
            name: 'weekly on two weekdays',
            recurrence: { rule: 'weekly', byDay: ['MO', 'WE'], rrule: 'FREQ=WEEKLY;BYDAY=MO,WE' },
            cell: 'FREQ=WEEKLY;BYDAY=MO,WE',
            imported: { rule: 'weekly', byDay: ['MO', 'WE'], rrule: 'FREQ=WEEKLY;BYDAY=MO,WE' },
        },
        {
            name: 'fortnightly with an explicit week start',
            recurrence: { rule: 'weekly', byDay: ['SU'], weekStart: 'MO', rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=SU;WKST=MO' },
            cell: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=SU;WKST=MO',
            imported: { rule: 'weekly', byDay: ['SU'], weekStart: 'MO', rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=SU;WKST=MO' },
        },
        {
            name: 'monthly on days of the month',
            recurrence: { rule: 'monthly', byMonthDay: [1, 15], rrule: 'FREQ=MONTHLY;BYMONTHDAY=1,15' },
            cell: 'FREQ=MONTHLY;BYMONTHDAY=1,15',
            imported: { rule: 'monthly', byMonthDay: [1, 15], rrule: 'FREQ=MONTHLY;BYMONTHDAY=1,15' },
        },
        {
            name: 'monthly on the nth weekday',
            recurrence: { rule: 'monthly', byDay: ['2TU'], rrule: 'FREQ=MONTHLY;BYDAY=2TU' },
            cell: 'FREQ=MONTHLY;BYDAY=2TU',
            imported: { rule: 'monthly', byDay: ['2TU'], rrule: 'FREQ=MONTHLY;BYDAY=2TU' },
        },
        {
            name: 'monthly on the last weekday',
            recurrence: { rule: 'monthly', byDay: ['-1FR'], strategy: 'fluid', rrule: 'FREQ=MONTHLY;BYDAY=-1FR' },
            cell: 'FREQ=MONTHLY;BYDAY=-1FR;X-MINDWTR-STRATEGY=FLUID',
            imported: { rule: 'monthly', byDay: ['-1FR'], strategy: 'fluid', rrule: 'FREQ=MONTHLY;BYDAY=-1FR' },
        },
        {
            name: 'weekly only in chosen months (#1664)',
            recurrence: { rule: 'weekly', byDay: ['SA'], rrule: 'FREQ=WEEKLY;BYMONTH=1,7;BYDAY=SA' },
            cell: 'FREQ=WEEKLY;BYMONTH=1,7;BYDAY=SA',
            imported: { rule: 'weekly', byDay: ['SA'], rrule: 'FREQ=WEEKLY;BYMONTH=1,7;BYDAY=SA' },
        },
        {
            name: 'every other year',
            recurrence: { rule: 'yearly', rrule: 'FREQ=YEARLY;INTERVAL=2' },
            cell: 'FREQ=YEARLY;INTERVAL=2',
            imported: { rule: 'yearly', rrule: 'FREQ=YEARLY;INTERVAL=2' },
        },
        {
            name: 'a counted series',
            recurrence: { rule: 'daily', count: 5, completedOccurrences: 2, seriesId: 'series-a', rrule: 'FREQ=DAILY;COUNT=5' },
            cell: 'FREQ=DAILY;COUNT=5',
            imported: { rule: 'daily', count: 5, rrule: 'FREQ=DAILY;COUNT=5' },
        },
        {
            name: 'a series ending on a date',
            recurrence: { rule: 'weekly', until: '2026-12-31', rrule: 'FREQ=WEEKLY' },
            cell: 'FREQ=WEEKLY;UNTIL=20261231',
            imported: { rule: 'weekly', until: '2026-12-31', rrule: 'FREQ=WEEKLY;UNTIL=20261231' },
        },
        {
            name: 'a series ending at an instant',
            recurrence: { rule: 'weekly', until: '2026-12-31T17:00:00.000Z', rrule: 'FREQ=WEEKLY' },
            cell: 'FREQ=WEEKLY;UNTIL=20261231T170000Z',
            imported: { rule: 'weekly', until: '2026-12-31T17:00:00.000Z', rrule: 'FREQ=WEEKLY;UNTIL=20261231T170000Z' },
        },
    ];


    const recurrenceCell = (recurrence?: Task['recurrence']): string => {
        const rows = serializeMindwtrCsv(appData({ tasks: [task({ recurrence })] }), { delimiter: '\t' }).split('\n');
        return rows[1].split('\t')[rows[0].split('\t').indexOf('Recurrence')];
    };

    it.each(RECURRENCE_MATRIX)('round-trips recurrence: $name', ({ recurrence, cell, imported }) => {
        expect(recurrenceCell(recurrence)).toBe(cell);
        expect(reimport(serializeMindwtrCsv(appData({ tasks: [task({ recurrence })] }))).tasks[0].recurrence)
            .toEqual(imported);
    });

    it('leaves the Recurrence cell empty for a task that does not repeat', () => {
        expect(recurrenceCell()).toBe('');
        expect(reimport(serializeMindwtrCsv(appData({ tasks: [task()] }))).tasks[0].recurrence).toBeUndefined();
    });

    it('normalizes a legacy bare-string recurrence into a rule the importer reads', () => {
        const csv = serializeMindwtrCsv(appData({ tasks: [task({ recurrence: 'weekly' })] }));

        expect(reimport(csv).tasks[0].recurrence).toEqual({ rule: 'weekly', rrule: 'FREQ=WEEKLY' });
    });

    const nextDueDates = (recurrence: Task['recurrence']): string[] => {
        const dates: string[] = [];
        let current = task({ recurrence, dueDate: '2026-12-31' });
        for (let index = 0; index < 12; index += 1) {
            const next = createNextRecurringTask(current, `${current.dueDate}T12:00:00`, 'next');
            if (!next?.dueDate) break;
            dates.push(next.dueDate);
            current = next;
        }
        return dates;
    };

    const WEEKDAYS = 'BYDAY=FR,MO,TH,TU,WE';

    const MONTHLY_POSITION_RULES: Array<{ name: string; rrule: string; nextDate: string }> = [
        { name: 'last weekday', rrule: `FREQ=MONTHLY;${WEEKDAYS};BYSETPOS=-1`, nextDate: '2027-01-29' },
        { name: 'first weekday', rrule: `FREQ=MONTHLY;${WEEKDAYS};BYSETPOS=1`, nextDate: '2027-01-01' },
        { name: 'second weekday', rrule: `FREQ=MONTHLY;${WEEKDAYS};BYSETPOS=2`, nextDate: '2027-01-04' },
        { name: 'third weekday', rrule: `FREQ=MONTHLY;${WEEKDAYS};BYSETPOS=3`, nextDate: '2027-01-05' },
        { name: 'fourth weekday', rrule: `FREQ=MONTHLY;${WEEKDAYS};BYSETPOS=4`, nextDate: '2027-01-06' },
        { name: 'last named day', rrule: 'FREQ=MONTHLY;BYDAY=-1FR', nextDate: '2027-01-29' },
        { name: 'last named day by position', rrule: 'FREQ=MONTHLY;BYDAY=FR;BYSETPOS=-1', nextDate: '2027-01-29' },
        { name: 'last weekday in chosen months', rrule: `FREQ=MONTHLY;BYMONTH=3,6;${WEEKDAYS};BYSETPOS=-1`, nextDate: '2027-03-31' },
        { name: 'last weekday of every second month', rrule: `FREQ=MONTHLY;INTERVAL=2;${WEEKDAYS};BYSETPOS=-1`, nextDate: '2027-02-26' },
        { name: 'last of several month days', rrule: 'FREQ=MONTHLY;BYMONTHDAY=10,20;BYSETPOS=-1', nextDate: '2027-01-20' },
        { name: 'last weekday with an end count', rrule: `FREQ=MONTHLY;${WEEKDAYS};BYSETPOS=-1;COUNT=4`, nextDate: '2027-01-29' },
    ];

    it.each(MONTHLY_POSITION_RULES.flatMap((rule) => (['strict', 'fluid'] as const).map((strategy) => ({ ...rule, strategy }))))(
        'keeps the next dates of a $strategy repeat through a file: $name',
        ({ rrule, nextDate, strategy }) => {
            const recurrence: Recurrence = { rule: 'monthly', strategy, rrule };
            const imported = reimport(serializeMindwtrCsv(appData({ tasks: [task({ recurrence })] }))).tasks[0].recurrence;

            expect(nextDueDates(imported)[0]).toBe(nextDate);
            expect(nextDueDates(imported)).toEqual(nextDueDates(recurrence));
        },
    );
});


describe('serializeMindwtrCsv with a task subset', () => {
    const titles = (csv: string) => csv.split('\n').slice(1).map((row) => row.split(',')[0]);

    const filterableData = () => appData({
        areas: [{ id: 'area-1', name: 'Work', createdAt: '2026-08-01T00:00:00.000Z', updatedAt: '2026-08-01T00:00:00.000Z' }] as AppData['areas'],
        projects: [project({ areaId: 'area-1' })],
        sections: [{ id: 'section-1', projectId: 'project-1', title: 'Launch', order: 0, createdAt: '2026-08-01T00:00:00.000Z', updatedAt: '2026-08-01T00:00:00.000Z' }] as Section[],
        tasks: [
            task({ id: 'kept', title: 'Kept', projectId: 'project-1', sectionId: 'section-1', contexts: ['@customer1'] }),
            task({ id: 'dropped', title: 'Dropped', projectId: 'project-1', contexts: ['@other'] }),
        ],
    });

    it('writes only the given tasks', () => {
        const data = filterableData();
        const kept = data.tasks.filter((item) => item.contexts?.includes('@customer1'));

        expect(titles(serializeMindwtrCsv(data, { tasks: kept }))).toEqual(['Kept']);
    });

    it('still resolves project, section and inherited area from the full dataset', () => {
        const data = filterableData();
        const csv = serializeMindwtrCsv(data, { tasks: [data.tasks[0]] });
        const header = csv.split('\n')[0].split(',');
        const cells = csv.split('\n')[1].split(',');

        expect(csv.split('\n')).toHaveLength(2);
        expect(cells[header.indexOf('Project')]).toBe('Marketing');
        expect(cells[header.indexOf('Section')]).toBe('Launch');
        expect(cells[header.indexOf('Area')]).toBe('Work');
    });

    it('keeps the caller ordering', () => {
        const data = filterableData();

        expect(titles(serializeMindwtrCsv(data, { tasks: [data.tasks[1], data.tasks[0]] })))
            .toEqual(['Dropped', 'Kept']);
    });

    it('still drops tombstones from the subset', () => {
        const data = filterableData();
        const deleted = task({ id: 'gone', title: 'Gone', deletedAt: '2026-08-02T00:00:00.000Z' });

        expect(titles(serializeMindwtrCsv(data, { tasks: [data.tasks[0], deleted] }))).toEqual(['Kept']);
    });

    it('exports the whole dataset, byte for byte, when no subset is given', () => {
        const data = filterableData();

        expect(serializeMindwtrCsv(data, {})).toBe(serializeMindwtrCsv(data));
        expect(titles(serializeMindwtrCsv(data))).toEqual(['Kept', 'Dropped']);
    });
});

describe('spreadsheet formula guard', () => {
    const cellsOf = (csv: string): Record<string, string> => {
        const [header, row] = csv.split('\n');
        const columns = header.split('\t');
        const values = row.split('\t');
        return Object.fromEntries(columns.map((column, index) => [column, values[index] ?? '']));
    };

    it('writes a formula-like title behind a leading apostrophe', () => {
        const csv = serializeMindwtrCsv(appData({ tasks: [task({ title: '=HYPERLINK("http://x","y")' })] }));

        expect(csv.split('\n')[1].startsWith('"\'=HYPERLINK(""http://x"",""y"")"')).toBe(true);
    });

    it('returns every title unchanged after export and import', () => {
        const titles = ['=1+1', '-buy milk', '+1 call', '@home', '\'=kept', '\'\'-twice', '\'plain', 'Normal title'];
        const data = appData({ tasks: titles.map((title, index) => task({ id: `task-${index}`, title })) });

        const parsed = reimport(serializeMindwtrCsv(data));

        expect(parsed.tasks.map((item) => item.title)).toEqual(titles);
    });

    it('guards description, checklist, contexts, assignee, location, project, section and area cells', () => {
        const data = appData({
            areas: [{ id: 'area-1', name: '+Work', createdAt: '2026-08-01T00:00:00.000Z', updatedAt: '2026-08-01T00:00:00.000Z' }] as AppData['areas'],
            projects: [project({ title: '-Personal', areaId: 'area-1' })],
            sections: [{ id: 'section-1', projectId: 'project-1', title: '@Later', order: 0, createdAt: '2026-08-01T00:00:00.000Z', updatedAt: '2026-08-01T00:00:00.000Z' }] as Section[],
            tasks: [task({
                projectId: 'project-1',
                sectionId: 'section-1',
                description: '=SUM(A1:A2)',
                contexts: ['@phone', '@home'],
                tags: ['#urgent'],
                assignedTo: '+Alex',
                location: '-Office',
                order: -3,
                checklist: [
                    { id: 'c1', title: '=step one', isCompleted: true },
                    { id: 'c2', title: '-step two', isCompleted: false },
                ],
            })],
        });

        const csv = serializeMindwtrCsv(data, { delimiter: '\t' });
        const cells = cellsOf(csv);

        expect(cells).toMatchObject({
            'Description': '\'=SUM(A1:A2)',
            'Contexts': '@phone, @home',
            'Tags': '#urgent',
            'Assigned To': '\'+Alex',
            'Location': '\'-Office',
            'Project': '\'-Personal',
            'Section': '\'@Later',
            'Area': '\'+Work',
            'Checklist': '[x] =step one|[ ] -step two',
            'Order': '-3',
        });

        const parsed = reimport(csv);
        expect(parsed.areas).toMatchObject([{ name: '+Work' }]);
        expect(parsed.projects).toMatchObject([{ name: '-Personal' }]);
        expect(parsed.sections).toMatchObject([{ name: '@Later' }]);
        expect(parsed.tasks[0]).toMatchObject({
            description: '=SUM(A1:A2)',
            contexts: ['@phone', '@home'],
            tags: ['#urgent'],
            assignedTo: '+Alex',
            location: '-Office',
            order: -3,
        });
        expect(parsed.tasks[0].checklist).toMatchObject([
            { title: '=step one', isCompleted: true },
            { title: '-step two', isCompleted: false },
        ]);
    });

    it('guards a cell that starts with a tab or carriage return', () => {
        const csv = serializeMindwtrCsv(appData({ tasks: [task({ title: 'Tabbed', description: '\tindented' })] }));

        expect(csv.split('\n')[1].startsWith('Tabbed,\'\tindented,')).toBe(true);
        expect(reimport(csv).tasks[0].description).toBe('indented');
    });

    it('leaves plain contexts and tags unguarded and guards ones that could be a formula', () => {
        const contextsCell = (contexts: string[], tags: string[] = []): Record<string, string> => cellsOf(
            serializeMindwtrCsv(appData({ tasks: [task({ contexts, tags })] }), { delimiter: '\t' }),
        );

        expect(contextsCell(['@home', '@work'], ['#urgent', '#a/b'])).toMatchObject({ 'Contexts': '@home, @work', 'Tags': '#urgent, #a/b' });
        expect(contextsCell(['@SUM(1+1)'])['Contexts']).toBe('\'@SUM(1+1)');
        expect(contextsCell(['@cmd|\'/c calc\'!A0'])['Contexts']).toBe('\'@cmd|\'/c calc\'!A0');
        expect(contextsCell(['@home'], ['-x+1'])['Tags']).toBe('\'-x+1');
    });

    it('hands the importer the exact context text for plain and guarded cells', () => {
        const cases = [['@home'], ['\'@home'], ['@SUM(1)'], ['-@x'], ['@home', '@work', '@deep_focus']];
        const data = appData({ tasks: cases.map((contexts, index) => task({ id: `task-${index}`, title: `Task ${index}`, contexts })) });

        const parsed = reimport(serializeMindwtrCsv(data));

        expect(parsed.tasks.map((item) => item.contexts)).toEqual(cases.map((contexts) => contexts.map(normalizeContextName)));
    });
});
