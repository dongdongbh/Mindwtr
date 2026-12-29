import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createMockTask } from './sync-test-utils';
import { getPersonAgenda } from './people';
import { getWaitingSince, getWaitingSinceLabel } from './waiting-since';
import { configureDateFormatting, safeFormatDate } from './date';
import type { Task } from './types';

const CREATED = '2026-11-01T09:00:00.000Z';
const ENTERED = '2026-12-01T15:30:00.000Z';
const EDITED = '2026-12-05T10:00:00.000Z';

const task = (overrides: Partial<Task> = {}): Task => ({
    ...createMockTask('t1', CREATED),
    createdAt: CREATED,
    status: 'next',
    rev: 2,
    revBy: 'device-a',
    ...overrides,
});

describe('waiting since label', () => {
    const originalTimeZone = process.env.TZ;
    const t = (key: string) => key;

    beforeEach(() => configureDateFormatting({ language: 'en' }));
    afterEach(() => {
        configureDateFormatting();
        if (originalTimeZone === undefined) delete process.env.TZ;
        else process.env.TZ = originalTimeZone;
    });

    it('counts calendar days in the local time zone, not elapsed 24-hour blocks', () => {
        for (const zone of ['UTC', 'America/New_York', 'Asia/Tokyo', 'Pacific/Auckland']) {
            process.env.TZ = zone;
            const since = new Date(2026, 11, 1, 23, 50).toISOString();
            const waiting = { status: 'waiting' as const, waitingSince: since, createdAt: CREATED };
            expect(getWaitingSince(waiting, new Date(2026, 11, 1, 23, 59))?.days, zone).toBe(0);
            expect(getWaitingSince(waiting, new Date(2026, 11, 2, 0, 5))?.days, zone).toBe(1);
            expect(getWaitingSince(waiting, new Date(2026, 11, 13, 12, 0))?.days, zone).toBe(12);
        }
    });

    it('falls back to the creation time for a waiting task without the field, and is empty for other statuses', () => {
        process.env.TZ = 'UTC';
        expect(getWaitingSince({ status: 'waiting', createdAt: CREATED }, new Date(EDITED))).toEqual({ since: CREATED, days: 34 });
        expect(getWaitingSince({ status: 'next', waitingSince: ENTERED, createdAt: CREATED }, new Date(EDITED))).toBeNull();
    });

    it('reads "Waiting since <date> · <days>" with today and one day worded', () => {
        process.env.TZ = 'UTC';
        const english = (key: string) => ({
            'waiting.since': 'Waiting since {{date}}',
            'waiting.sinceToday': 'today',
            'waiting.sinceOneDay': '1 day',
            'waiting.sinceDays': '{{count}} days',
        }[key] ?? key);
        const waiting = { status: 'waiting' as const, waitingSince: ENTERED, createdAt: CREATED };
        const date = safeFormatDate(ENTERED, 'P');
        expect(getWaitingSinceLabel(waiting, english, new Date('2026-12-01T20:00:00.000Z'))?.label).toBe(`Waiting since ${date} · today`);
        expect(getWaitingSinceLabel(waiting, english, new Date('2026-12-02T08:00:00.000Z'))?.label).toBe(`Waiting since ${date} · 1 day`);
        expect(getWaitingSinceLabel(waiting, english, new Date('2026-12-13T08:00:00.000Z'))?.label).toBe(`Waiting since ${date} · 12 days`);
        expect(getWaitingSinceLabel(waiting, t, new Date('2026-12-13T08:00:00.000Z'))?.label).toBe(`Waiting since ${date} · 12 days`);
    });
});

describe('person agenda', () => {
    it('splits a person\'s open work into waiting (longest first) and next actions or Inbox items to discuss', () => {
        const tasks: Task[] = [
            task({ id: 'w-new', status: 'waiting', assignedTo: 'Ana Silva', waitingSince: EDITED }),
            task({ id: 'w-old', status: 'waiting', assignedTo: 'ana silva', waitingSince: ENTERED }),
            task({ id: 'w-legacy', status: 'waiting', assignedTo: 'Ana Silva', createdAt: CREATED }),
            task({ id: 'n1', status: 'next', assignedTo: 'Ana Silva' }),
            task({ id: 'ctx', status: 'next', contexts: ['@Ana Silva'] }),
            task({ id: 'in1', status: 'inbox', assignedTo: 'Ana Silva' }),
            task({ id: 'someday', status: 'someday', assignedTo: 'Ana Silva' }),
            task({ id: 'done', status: 'done', assignedTo: 'Ana Silva' }),
            task({ id: 'deleted', status: 'next', assignedTo: 'Ana Silva', deletedAt: EDITED }),
            task({ id: 'other', status: 'waiting', assignedTo: 'Bo' }),
        ];
        const agenda = getPersonAgenda(tasks, '  Ana   Silva ');
        expect(agenda.waiting.map(({ id }) => id)).toEqual(['w-legacy', 'w-old', 'w-new']);
        expect(agenda.discuss.map(({ id }) => id)).toEqual(['n1', 'ctx', 'in1']);
    });

    it('is empty for a blank name', () => {
        expect(getPersonAgenda([task({ status: 'waiting', assignedTo: 'Ana' })], ' ')).toEqual({ waiting: [], discuss: [], later: [] });
    });

    it('puts Someday tasks and actions that start after today in later, dated ones first', () => {
        const now = new Date(2026, 11, 13, 12);
        const at = (id: string, overrides: Partial<Task>) => task({ id, assignedTo: 'Ana', ...overrides });
        const agenda = getPersonAgenda([
            at('someday', { status: 'someday' }),
            at('someday-past', { status: 'someday', startTime: '2026-12-01' }),
            at('january', { status: 'next', startTime: '2027-01-10' }),
            at('tomorrow', { status: 'inbox', startTime: '2026-12-14' }),
            at('someday-dated', { status: 'someday', startTime: '2026-12-20' }),
            at('tonight', { status: 'next', startTime: '2026-12-13T22:00' }),
            at('started', { status: 'next', startTime: '2026-12-01' }),
            at('waits', { status: 'waiting', startTime: '2027-02-01' }),
            at('finished', { status: 'done', startTime: '2027-02-01' }),
            at('reference', { status: 'reference' }),
        ], 'Ana', now);
        expect(agenda.waiting.map(({ id }) => id)).toEqual(['waits']);
        expect(agenda.discuss.map(({ id }) => id)).toEqual(['tonight', 'started']);
        expect(agenda.later.map(({ id }) => id)).toEqual(['tomorrow', 'someday-dated', 'january', 'someday', 'someday-past']);
    });
});
