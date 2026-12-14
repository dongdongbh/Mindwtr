import { describe, expect, it } from 'vitest';
import {
    advanceRecentlyCompletedRows,
    createRecentlyCompletedRows,
    type RecentlyCompletedRows,
} from './recently-completed-rows';
import type { Task } from './types';

const DEVICE = 'device-local';

const task = (id: string, overrides: Partial<Task> = {}): Task => ({
    id,
    title: id,
    status: 'next',
    tags: [],
    contexts: [],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    revBy: DEVICE,
    ...overrides,
});

const done = (source: Task, overrides: Partial<Task> = {}): Task => ({
    ...source,
    status: 'done',
    completedAt: '2026-12-13T10:00:00.000Z',
    isFocusedToday: false,
    ...overrides,
});

const advance = (
    state: RecentlyCompletedRows<Task>,
    tasks: Task[],
    live: Task[],
    scopeKey = state.scopeKey,
) => {
    const byId = new Map(live.map((row) => [row.id, row]));
    return advanceRecentlyCompletedRows(state, {
        scopeKey,
        tasks,
        getLiveTask: (id) => byId.get(id),
        deviceId: DEVICE,
    });
};

const ids = (state: RecentlyCompletedRows<Task>) => state.shown.map((row) => row.id);

describe('recently completed rows', () => {
    const a = task('a');
    const b = task('b', { isFocusedToday: true });
    const c = task('c');

    it('keeps a task completed on this device in its place, as the live completed task', () => {
        const start = createRecentlyCompletedRows('next', [a, b, c]);
        const bDone = done(b);
        const next = advance(start, [a, c], [a, bDone, c]);

        expect(ids(next)).toEqual(['a', 'b', 'c']);
        expect(next.shown[1]).toBe(bDone);
        expect(next.retained.get('b')).toBe(b);
    });

    it('keeps the first and last rows in place', () => {
        const start = createRecentlyCompletedRows('next', [a, b, c]);
        const next = advance(start, [b], [done(a), b, done(c)]);
        expect(ids(next)).toEqual(['a', 'b', 'c']);
    });

    it('keeps a row in place when every row is completed', () => {
        const start = createRecentlyCompletedRows('next', [a, b]);
        const first = advance(start, [b], [done(a), b]);
        const second = advance(first, [], [done(a), done(b)]);
        expect(ids(second)).toEqual(['a', 'b']);
    });

    it('keeps the row in place across later list changes and new rows', () => {
        const start = createRecentlyCompletedRows('next', [a, b, c]);
        const bDone = done(b);
        const first = advance(start, [a, c], [a, bDone, c]);
        const d = task('d');
        const second = advance(first, [d, a, c], [d, a, bDone, c]);
        expect(ids(second)).toEqual(['d', 'a', 'b', 'c']);
    });

    it('returns the same list without work when nothing is kept', () => {
        const start = createRecentlyCompletedRows('next', [a, b, c]);
        const list = [a, b];
        const next = advance(start, list, [a, b, task('c', { status: 'waiting' })]);
        expect(next.shown).toBe(list);
        expect(next.retained.size).toBe(0);
    });

    it('does not keep a task completed on another device', () => {
        const start = createRecentlyCompletedRows('next', [a, b, c]);
        const next = advance(start, [a, c], [a, done(b, { revBy: 'device-remote' }), c]);
        expect(ids(next)).toEqual(['a', 'c']);
    });

    it('does not keep a task an MCP client completed on this device', () => {
        const start = createRecentlyCompletedRows('next', [a, b, c]);
        const next = advance(start, [a, c], [a, done(b, { revBy: `mcp:${DEVICE}` }), c]);
        expect(ids(next)).toEqual(['a', 'c']);
    });

    it('does not keep a task whose writer is unknown', () => {
        const start = createRecentlyCompletedRows('next', [a, b, c]);
        const next = advance(start, [a, c], [a, done(b, { revBy: undefined }), c]);
        expect(ids(next)).toEqual(['a', 'c']);
    });

    it('does not keep a cancelled, deleted, or moved task', () => {
        const start = createRecentlyCompletedRows('next', [a, b, c]);
        const live = [
            task('a', { status: 'archived', cancelledAt: '2026-12-13T10:00:00.000Z' }),
            done(b, { deletedAt: '2026-12-13T10:00:00.000Z' }),
            task('c', { status: 'someday' }),
        ];
        expect(ids(advance(start, [], live))).toEqual([]);
    });

    it('drops a kept row when the task is deleted or purged later', () => {
        const start = createRecentlyCompletedRows('next', [a, b, c]);
        const first = advance(start, [a, c], [a, done(b), c]);
        const deleted = advance(first, [a, c], [a, done(b, { deletedAt: '2026-12-13T11:00:00.000Z' }), c]);
        expect(ids(deleted)).toEqual(['a', 'c']);
        const purged = advance(first, [a, c], [a, c]);
        expect(ids(purged)).toEqual(['a', 'c']);
    });

    it('shows the task once, as a normal row, after it is unchecked', () => {
        const start = createRecentlyCompletedRows('next', [a, b, c]);
        const first = advance(start, [a, c], [a, done(b), c]);
        const restored = task('b', { isFocusedToday: true, updatedAt: '2026-12-13T11:00:00.000Z' });
        const second = advance(first, [a, restored, c], [a, restored, c]);

        expect(ids(second)).toEqual(['a', 'b', 'c']);
        expect(second.shown[1]).toBe(restored);
        expect(second.retained.size).toBe(0);
    });

    it('never duplicates a kept task that the view also lists', () => {
        const start = createRecentlyCompletedRows('search', [a, b, c]);
        const bDone = done(b);
        const first = advance(start, [a, c], [a, bDone, c]);
        const second = advance(first, [bDone, a, c], [a, bDone, c]);
        expect(ids(second)).toEqual(['b', 'a', 'c']);
        expect(second.retained.size).toBe(0);
    });

    it('forgets kept rows when the scope changes, and they do not come back', () => {
        const start = createRecentlyCompletedRows('next', [a, b, c]);
        const live = [a, done(b), c];
        const first = advance(start, [a, c], live);
        const other = advance(first, [a, c], live, 'next|filter:@home');
        expect(ids(other)).toEqual(['a', 'c']);
        const back = advance(other, [a, c], live, 'next');
        expect(ids(back)).toEqual(['a', 'c']);
    });

    it('does not keep a task that was already done when it left the list', () => {
        const bDone = done(b);
        const start = createRecentlyCompletedRows('search', [a, bDone, c]);
        const next = advance(start, [a, c], [a, bDone, c]);
        expect(ids(next)).toEqual(['a', 'c']);
    });

    it('keeps the completed instance of a recurring task next to the new instance', () => {
        const recurring = task('r', { recurrence: { rule: 'daily', seriesId: 'r' } });
        const start = createRecentlyCompletedRows('next', [a, recurring, c]);
        const nextInstance = task('r2', { recurrence: { rule: 'daily', seriesId: 'r' } });
        const next = advance(start, [a, c, nextInstance], [a, done(recurring), c, nextInstance]);
        expect(ids(next)).toEqual(['a', 'r', 'c', 'r2']);
    });

    it('keeps the same state when the list did not change', () => {
        const list = [a, b, c];
        const start = createRecentlyCompletedRows('next', list);
        expect(advance(start, list, list)).toBe(start);
    });
});
