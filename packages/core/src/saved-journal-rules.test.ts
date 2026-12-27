import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as logger from './logger';
import fixtures from './saved-journals-v1.4.0-rules.fixtures.json';
import { openSqliteHost, value } from './screen-parity.replay';
import { flushPendingSave, resetForTests } from './store';
import type { AppData, TaskEditorFieldId } from './types';

type Json = Record<string, unknown>;
type Reply = { ok: boolean; error?: unknown };
type Step = { validate: string; commit: string; prepared: Json & { request: Json } };
type Journal = { name: string; library: AppData; steps: Step[]; after: { tasks: Json[] } };
type Sqlite = Awaited<ReturnType<typeof openSqliteHost>>;

type LayoutEdit = { type: 'taskEditorOrder' | 'taskEditorFieldSection'; field: TaskEditorFieldId; value: string | string[] };

const journals = fixtures.journals as unknown as Journal[];
const layoutJournals = journals.filter(({ steps }) => steps[0].validate === 'validatePreparedGtdWorkflow');
const monthJournals = journals.filter(({ library }) => JSON.stringify(library).includes('BYMONTH='));
const AFTER_THE_UPDATE = '2026-12-07T21:30:00.000Z';
const TASK_COLUMNS = 'id, status, dueDate, isFocusedToday, focusOrder, viewSectionIds, recurrence, deletedAt';
const copy = <T,>(entry: T): T => JSON.parse(JSON.stringify(entry)) as T;
const envelopeOf = (step: Step) => copy({ request: step.prepared.request, prepared: step.prepared });
const openLibrary = (journal: Journal) => openSqliteHost(copy(journal.library), undefined, {}, { rejectConcurrentWrites: true });
const call = async (sqlite: Sqlite, method: string, envelope: unknown): Promise<Reply> => (
    (sqlite.host as unknown as Record<string, (input: unknown) => Reply | Promise<Reply>>)[method](envelope)
);
const savedTasks = (sqlite: Sqlite) => sqlite.sql<Json>(`SELECT ${TASK_COLUMNS} FROM tasks ORDER BY rowid`);
const acceptedLines = (calls: unknown[][]) => calls.filter(([, meta]) => (
    (meta as { context?: Json } | undefined)?.context?.releaseCheck === 'v1.4.1/ios-save-journal-older-version'
)).length;

const OTHER_RESULTS: Json[] = [{ description: 'Not in the request' }, { focusOrder: 9 }, { viewSectionIds: { focus: 'desk' } }];

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(AFTER_THE_UPDATE));
    vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(async () => {
    await flushPendingSave();
    resetForTests();
    vi.restoreAllMocks();
    vi.useRealTimers();
});

describe('a save journal that v1.4.0 planned with a rule that has changed', () => {
    it.each(journals)('is finished after the update exactly as v1.4.0 would have saved it: $name', async (journal) => {
        const info = vi.spyOn(logger, 'logInfo');
        const sqlite = await openLibrary(journal);
        try {
            for (const step of journal.steps) {
                expect(await call(sqlite, step.validate, envelopeOf(step)), step.validate).toMatchObject({ ok: true });
                expect(await call(sqlite, step.commit, envelopeOf(step)), step.commit).toMatchObject({ ok: true });
            }
            await flushPendingSave();
            expect(await savedTasks(sqlite)).toEqual(journal.after.tasks);
            expect(acceptedLines(info.mock.calls)).toBeGreaterThan(0);
        } finally { await sqlite.close(); }
    });

    it('has one time for an Undo that restores the status and the star, as v1.4.1 saved it', async () => {
        const journal = journals.find(({ name }) => name.startsWith('Undo of a task completed on the Board'))!;
        const undoneAt = '2026-12-07T09:05:00.000Z';
        const undo = envelopeOf(journal.steps[1]);
        const { witness, effect } = undo.prepared as unknown as { witness: { preparedAt: string }; effect: { tasks: { after: { rev: number; updatedAt: string } }[] } };
        witness.preparedAt = undoneAt;
        effect.tasks[0].after.updatedAt = undoneAt;
        expect(effect.tasks[0].after.rev).toBe(4);
        const sqlite = await openLibrary(journal);
        try {
            expect(await call(sqlite, journal.steps[1].validate, undo)).toMatchObject({ ok: true });
        } finally { await sqlite.close(); }
    });

    it.each(monthJournals)('is still refused when its repeat plan differs in more than the months: $name', async (journal) => {
        const sqlite = await openLibrary(journal);
        try {
            const [step] = journal.steps;
            for (const otherRule of ['FREQ=YEARLY;', 'BYMONTH=5;FREQ=']) {
                const changed = JSON.stringify(envelopeOf(step)).replaceAll('"rruleText":"FREQ=', `"rruleText":"${otherRule}`);
                expect(changed).not.toBe(JSON.stringify(envelopeOf(step)));
                expect(await call(sqlite, step.validate, JSON.parse(changed))).toMatchObject({ ok: false });
            }
        } finally { await sqlite.close(); }
    });

    it.each(layoutJournals)('leaves a normal task editor and is no longer offered: $name', async (journal) => {
        const sqlite = await openLibrary(journal);
        try {
            const [step] = journal.steps;
            const { edit } = step.prepared.request as { edit: LayoutEdit };
            const host = sqlite.host;
            const fresh = async () => value(await host.getGtdTaskEditorFieldOptions({}));
            const requestFromToday = async (requestId: string) => host.prepareGtdWorkflow(
                { requestId, edit, expected: (await fresh()).expected } as Parameters<typeof host.prepareGtdWorkflow>[0]);
            const refused = { ok: false, error: { code: 'INVALID_INPUT' } };
            expect(await requestFromToday('00000000-0000-4000-8000-000000000901')).toMatchObject(refused);

            expect(await call(sqlite, step.commit, envelopeOf(step))).toMatchObject({ ok: true });
            await flushPendingSave();
            const { layout } = value(host.getTaskEditorModel({ id: 'call', mainFields: true }));
            const shown = layout.sections.flatMap(({ fields }) => fields);
            const section = layout.sections.find(({ fields }) => fields.includes(edit.field))?.id;
            expect(layout.showStatusField).toBe(true);
            expect(layout.mainFields).toEqual(expect.arrayContaining(['status', 'description']));
            expect([...shown].sort()).toEqual([...new Set(shown)].sort());
            expect(shown).toEqual(expect.arrayContaining(['status', 'project', 'area', 'description', 'dueDate']));
            expect(section).toBe(edit.type === 'taskEditorFieldSection' ? edit.value : 'basic');
            const { taskEditor } = await fresh();
            expect(taskEditor.headerFields?.map(({ id, visible }) => [id, visible])).toEqual([['status', true], ['project', true], ['area', true]]);
            expect(taskEditor.groups.flatMap(({ fields }) => fields.map(({ id }) => id as string))).not.toContain('status');
        } finally { await sqlite.close(); }
    });

    it.each(layoutJournals)('is still refused when no version offered that move: $name', async (journal) => {
        const sqlite = await openLibrary(journal);
        try {
            const [step] = journal.steps;
            const { edit } = step.prepared.request as { edit: LayoutEdit };
            const otherValue = edit.type === 'taskEditorFieldSection' ? 'basic' : [...edit.value as string[]].reverse();
            const envelope = JSON.parse(JSON.stringify(envelopeOf(step)).replaceAll(JSON.stringify(edit.value), JSON.stringify(otherValue)));
            expect(envelope.request.edit.value).toEqual(otherValue);
            expect(await call(sqlite, step.validate, envelope)).toMatchObject({ ok: false });
        } finally { await sqlite.close(); }
    });

    it.each(journals.filter(({ steps }) => 'effect' in steps[steps.length - 1].prepared))(
        'is still refused when its result differs in another way: $name', async (journal) => {
            const sqlite = await openLibrary(journal);
            try {
                const last = journal.steps[journal.steps.length - 1];
                for (const edit of OTHER_RESULTS) {
                    const envelope = envelopeOf(last);
                    const effect = envelope.prepared.effect as { tasks: { after: Json }[] };
                    Object.assign(effect.tasks[effect.tasks.length - 1].after, edit);
                    expect(await call(sqlite, last.validate, envelope)).toMatchObject({ ok: false });
                }
            } finally { await sqlite.close(); }
        });
});
