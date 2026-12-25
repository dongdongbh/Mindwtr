import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as logger from './logger';
import fixtures from './saved-journals-v1.4.0-rules.fixtures.json';
import { openSqliteHost } from './screen-parity.replay';
import { flushPendingSave, resetForTests } from './store';
import type { AppData } from './types';

type Json = Record<string, unknown>;
type Reply = { ok: boolean; error?: unknown };
type Step = { validate: string; commit: string; prepared: Json & { request: Json } };
type Journal = { name: string; library: AppData; steps: Step[]; after: { tasks: Json[] } };
type Sqlite = Awaited<ReturnType<typeof openSqliteHost>>;

const journals = fixtures.journals as unknown as Journal[];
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
