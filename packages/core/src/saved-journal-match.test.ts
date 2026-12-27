import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as logger from './logger';
import { matchesSavedJournal } from './saved-journal-match';
import fixtures from './saved-journals-v1.4.0.fixtures.json';
import { openSqliteHost } from './screen-parity.replay';
import { flushPendingSave, resetForTests, useTaskStore } from './store';
import type { AppData } from './types';

type Reply = { ok: boolean; error?: unknown };
type Json = Record<string, unknown>;
type Step = { validate: string; commit: string; prepared: Json & { request: Json } };
type Journal = { name: string; waitingAfter: string[]; steps: Step[] };
type Sqlite = Awaited<ReturnType<typeof openSqliteHost>>;

const library = fixtures.library as unknown as AppData;
const journals = fixtures.journals as unknown as Journal[];
const AFTER_THE_UPDATE = '2026-12-07T21:30:00.000Z';
const openLibrary = () => openSqliteHost(library, undefined, {}, { rejectConcurrentWrites: true });
const copy = <T,>(entry: T): T => JSON.parse(JSON.stringify(entry)) as T;
const envelopeOf = (step: Step) => copy({ request: step.prepared.request, prepared: step.prepared });
const call = async (sqlite: Sqlite, method: string, envelope: unknown): Promise<Reply> => (
    (sqlite.host as unknown as Record<string, (input: unknown) => Reply | Promise<Reply>>)[method](envelope)
);
const savedTasks = async (sqlite: Sqlite) => sqlite.sql<Json>('SELECT * FROM tasks ORDER BY id');
const receipts = async (sqlite: Sqlite) => (await sqlite.receiptIds()).length;
const isAcceptedLine = ([, meta]: unknown[]) => (
    (meta as { context?: Json } | undefined)?.context?.releaseCheck === 'v1.4.1/ios-save-journal-older-version'
);

const editWaitingResults = (entry: unknown, waitingAfter: string[], edit: Json): number => {
    if (Array.isArray(entry)) return entry.reduce<number>((count, item) => count + editWaitingResults(item, waitingAfter, edit), 0);
    if (typeof entry !== 'object' || entry === null) return 0;
    const row = entry as Json;
    const isResult = row.status === 'waiting' && waitingAfter.includes(row.id as string)
        && !library.tasks.some((task) => task.id === row.id && task.updatedAt === row.updatedAt);
    if (isResult) Object.assign(row, edit);
    return Object.values(row).reduce<number>((count, item) => count + editWaitingResults(item, waitingAfter, edit), Number(isResult));
};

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

describe('a save journal that v1.4.0 left on the phone', () => {
    it.each(journals)('is finished after the update: $name', async ({ steps, waitingAfter }) => {
        const info = vi.spyOn(logger, 'logInfo');
        const sqlite = await openLibrary();
        try {
            for (const step of steps) {
                const envelope = envelopeOf(step);
                expect(await call(sqlite, step.validate, envelope), step.validate).toMatchObject({ ok: true });
                expect(await call(sqlite, step.commit, envelope), step.commit).toMatchObject({ ok: true });
                expect(envelope).toEqual(envelopeOf(step));
            }
            await flushPendingSave();
            const saved = await savedTasks(sqlite);
            const confirmed = await receipts(sqlite);
            for (const id of waitingAfter) {
                expect(saved.find((row) => row.id === id)).toMatchObject({ status: 'waiting', waitingSince: null });
            }
            expect(info.mock.calls.filter(isAcceptedLine).length).toBeGreaterThan(0);

            const last = steps[steps.length - 1];
            await sqlite.restart(undefined, { recoveryLoad: true });
            expect(await call(sqlite, last.validate, envelopeOf(last))).toMatchObject({ ok: true });
            expect(await call(sqlite, last.commit, envelopeOf(last))).toMatchObject({ ok: true });
            await flushPendingSave();
            expect(await savedTasks(sqlite)).toEqual(saved);
            expect(await receipts(sqlite)).toBe(confirmed);
        } finally { await sqlite.close(); }
    });

    it.each(journals)('is still refused when its result differs in another way: $name', async ({ steps, waitingAfter }) => {
        const sqlite = await openLibrary();
        try {
            const last = steps[steps.length - 1];
            const before = await savedTasks(sqlite);
            for (const edit of [{ description: 'Not in the request' }, { waitingSince: '2026-12-02T08:00:00.000Z' }]) {
                const envelope = envelopeOf(last);
                expect(editWaitingResults(envelope.prepared, waitingAfter, edit)).toBeGreaterThan(0);
                expect(await call(sqlite, last.validate, envelope)).toMatchObject({ ok: false });
                expect(await call(sqlite, last.commit, envelope)).toMatchObject({ ok: false });
            }
            await flushPendingSave();
            expect(await savedTasks(sqlite)).toEqual(before);
            expect(await receipts(sqlite)).toBe(0);
            expect(useTaskStore.getState().persistenceFailure).toBeNull();
        } finally { await sqlite.close(); }
    });
});

describe('matchesSavedJournal', () => {
    const now = '2026-12-07T09:00:00.000Z';
    const planned = { tasks: [{ after: { id: 'call', status: 'waiting', updatedAt: now, waitingSince: now } }] };
    const saved = (after: Json) => ({ tasks: [{ after: { id: 'call', status: 'waiting', updatedAt: now, ...after } }] }) as typeof planned;

    it('accepts only a missing waiting date that this save would have set', () => {
        const kept = { tasks: [{ after: { ...planned.tasks[0].after, waitingSince: '2026-11-01T09:00:00.000Z' } }] };
        expect(matchesSavedJournal(planned, saved({}))).toBe(true);
        expect(matchesSavedJournal(planned, copy(planned))).toBe(true);
        expect(matchesSavedJournal(planned, saved({ waitingSince: '2026-12-01T09:00:00.000Z' }))).toBe(false);
        expect(matchesSavedJournal(planned, saved({ title: 'Another title' }))).toBe(false);
        expect(matchesSavedJournal(kept, saved({}))).toBe(false);
    });

    it('stays silent when the results are the same or refused', () => {
        const info = vi.spyOn(logger, 'logInfo');
        matchesSavedJournal(planned, copy(planned));
        matchesSavedJournal(planned, saved({ title: 'Another title' }));
        expect(info).not.toHaveBeenCalled();
    });
});
