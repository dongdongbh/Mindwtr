import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadTranslations } from './i18n/i18n-loader';
import * as i18nLoader from './i18n/i18n-loader';
import { getDigestSchedule } from './schedule-utils';
import { buildReminderAlarmDetails, planReminderAlarms, readReminderAlarmMap } from './mobile-reminder-alarms';
import { createNativeHostContract, type NativeHostResult } from './native-host-contract';
import { openSqliteHost, requestId as newRequestId } from './screen-parity.replay';
import { flushPendingSave, getStorageAdapter, resetForTests, setStorageAdapter, useTaskStore } from './store';
import type { AppSettings, Task } from './types';
import { settleTaskReopenFollowUps } from './undo-task-completion';
import { generateUUID } from './uuid';
import { consoleLogger, setLogger, type LogPayload } from './logger';

const NOW = '2026-09-28T10:00:00.000Z';
const T0 = '2026-09-01T10:00:00.000Z';
const task = (fields: Partial<Task> & Pick<Task, 'id'>): Task => ({
    title: `Task ${fields.id}`, status: 'next', tags: [], contexts: [], createdAt: T0, updatedAt: T0, ...fields,
});
const TASKS: Task[] = [
    task({ id: 't-rent', title: 'Pay rent', description: 'Bring the keys', dueDate: '2026-09-28T11:00:00.000Z' }),
    task({ id: 't-standup', title: 'Standup', dueDate: '2026-09-28T12:00:00.000Z', recurrence: { rule: 'daily', strategy: 'strict' } }),
    task({ id: 't-call', title: 'Call back', dueDate: '2026-09-28T10:20:00.000Z', repeatReminderMinutes: 30 }),
    task({ id: 't-review', title: 'Review proposal', reviewAt: '2026-09-28T15:00:00.000Z' }),
    task({ id: 't-date-only', title: 'Date only', dueDate: '2026-09-29' }),
    task({ id: 't-done', title: 'Finished', status: 'done', dueDate: '2026-09-28T13:00:00.000Z' }),
    task({ id: 't-deleted', title: 'Gone', dueDate: '2026-09-28T13:00:00.000Z', deletedAt: T0 }),
];
const SETTINGS: Partial<AppSettings> = { dailyDigestMorningEnabled: true, weeklyReviewEnabled: true };
const snoozeRequest = (requestId = 'abcdefab-cdef-4abc-8abc-abcdefabcdef') => ({ requestId,
    requestedAt: Date.parse(NOW), details: buildReminderAlarmDetails('task:t-rent', {
        title: 'Pay rent', message: 'Due date reminders', hasSnoozeAction: true, data: { taskId: 't-rent' },
    }) });

type Host = ReturnType<typeof createNativeHostContract>;
const saveData = vi.fn(async (_data: unknown) => undefined);
let realUpdateTask: ((...args: any[]) => Promise<any>) | null = null;
const updates: unknown[][] = [];

async function seed(settings: Partial<AppSettings> = SETTINGS, tasks: Task[] = TASKS) {
    await flushPendingSave();
    resetForTests();
    realUpdateTask ??= useTaskStore.getState().updateTask;
    const real = realUpdateTask;
    let data = JSON.parse(JSON.stringify({ tasks, projects: [], sections: [], areas: [], people: [], settings }));
    setStorageAdapter({
        getData: async () => data,
        saveData: async (next) => {
            await saveData(next);
            data = JSON.parse(JSON.stringify(next));
        },
    });
    useTaskStore.setState({
        updateTask: real,
        _allTasks: [], _allProjects: [], _allSections: [], _allAreas: [], _allPeople: [],
        settings: {}, error: null, persistenceFailure: null, isLoading: false, editLockCount: 0, lastDataChangeAt: 0,
    } as never);
    await useTaskStore.getState().fetchData({ throwOnError: true });
    await flushPendingSave();
    useTaskStore.setState({
        updateTask: async (id: string, patch: Partial<Task>) => { updates.push([id, patch]); return real(id, patch); },
    } as never);
    updates.length = 0;
    saveData.mockClear();
}


async function openHost(reminderPlatform?: 'android' | 'ios'): Promise<Host> {
    const host = reminderPlatform ? createNativeHostContract({ reminderPlatform }) : createNativeHostContract();
    expect(await host.setLanguage({ storedLanguage: 'en', systemLocale: 'en-US' })).toMatchObject({ ok: true });
    expect(await host.activate({ writeSafetyReady: true })).toEqual({ ok: true, value: null });
    return host;
}

const value = <T,>(result: NativeHostResult<T>): T => {
    if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
    return result.value;
};
const invalid = { ok: false, error: { code: 'INVALID_INPUT' } };
const openFollowUps = (id: string) => useTaskStore.getState()._allTasks.filter((entry) => entry.id !== id && entry.title === 'Standup' && entry.status !== 'done');

describe('native host contract: reminders', () => {
    const originalTz = process.env.TZ;
    beforeAll(() => {
        process.env.TZ = 'UTC';
    });
    afterAll(() => {
        if (originalTz === undefined) delete process.env.TZ;
        else process.env.TZ = originalTz;
    });
    afterEach(async () => {
        vi.useRealTimers();
        await flushPendingSave();
        resetForTests();
        saveData.mockReset();
        saveData.mockImplementation(async () => undefined);
    });
    const freezeClock = () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date(NOW));
    };

    it.each(['android', 'ios'] as const)('reconciles date-only preferences through durable native alarm maps (%s)', async (platform) => {
        freezeClock();
        const tasks = [task({ id: 'date-due', dueDate: '2026-09-28', dueReminderLeadMinutes: 30 }),
            task({ id: 'date-start', startTime: '2026-09-28' }), task({ id: 'review', reviewAt: '2026-09-28T15:00:00Z' })];
        const settings = { dateOnlyDueReminderTime: '11:00', dateOnlyStartReminderTime: '12:00' };
        await seed(settings, tasks);
        const host = await openHost(platform);
        const first = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true }));
        const due = first.schedule.find((alarm) => alarm.key === 'task:date-due')!;
        expect(due.fireAtMs).toBe(Date.parse('2026-09-28T11:00:00Z'));
        expect(due.details.data).toMatchObject({ dateOnly: 'true', dateOnlyKind: 'due' });
        expect(value(await host.planReminderAlarms({ storedAlarms: first.alarms, storedState: first.state, permissionGranted: true })).schedule).toEqual([]);
        useTaskStore.setState({ settings: { ...settings, dateOnlyDueReminderTime: '13:00' } });
        const changed = value(await host.planReminderAlarms({ storedAlarms: first.alarms, storedState: first.state, permissionGranted: true }));
        expect(changed.schedule.find((alarm) => alarm.key === 'task:date-due')).toMatchObject({ id: due.id, fireAtMs: Date.parse('2026-09-28T13:00:00Z'), replacing: 'withdrawn' });
        expect(changed.schedule.some((alarm) => alarm.key === 'task:date-start')).toBe(false);
        useTaskStore.setState({ settings: {} });
        const off = value(await host.planReminderAlarms({ storedAlarms: changed.alarms, storedState: changed.state, permissionGranted: true }));
        expect(off.cancel).toContainEqual({ key: due.key, id: due.id, reason: 'withdrawn' });
        expect(off.schedule).toEqual([]);
        useTaskStore.setState({ settings: { dateOnlyDueReminderTime: '09:59', dateOnlyStartReminderTime: '09:59' } });
        const past = value(await host.planReminderAlarms({ storedAlarms: off.alarms, storedState: off.state, permissionGranted: true }));
        expect(past.schedule).toEqual([]);
        expect(useTaskStore.getState().tasks.map((entry) => [entry.startTime, entry.dueDate, entry.reviewAt]))
            .toEqual(tasks.map((entry) => [entry.startTime, entry.dueDate, entry.reviewAt]));
    });

    describe('iOS reminders whose time names no time zone', () => {
        const NEW_YORK = 'America/New_York', LONDON = 'Europe/London';
        const settings = { dateOnlyDueReminderTime: '09:00', dateOnlyStartReminderTime: '08:15' };
        const local = (day: number, hour: number, minute = 0) => ({ month: 9, day, hour, minute, second: 0 });
        const planIn = async (host: Host, zone: string, previous?: { alarms: string; state: string }, extra: object = {}) => {
            vi.stubEnv('TZ', zone);
            return value(await host.planReminderAlarms({ storedAlarms: previous?.alarms ?? null, storedState: previous?.state ?? null, permissionGranted: true, ...extra }));
        };
        const calendars = (plan: { schedule: { key: string; calendar?: unknown }[] }) => Object.fromEntries(plan.schedule.map((alarm) => [alarm.key, alarm.calendar]));
        afterEach(() => { vi.unstubAllEnvs(); });

        it('gives the local date and time only when the saved time has no zone', async () => {
            freezeClock();
            await seed(settings, [
                task({ id: 'due', dueDate: '2026-09-29', repeatReminderMinutes: 60 }),
                task({ id: 'ahead', dueDate: '2026-09-29', dueReminderLeadMinutes: 1440, reminderPolicy: 'due' }),
                task({ id: 'start', startTime: '2026-09-30' }),
                task({ id: 'review', reviewAt: '2026-09-29T16:30' }),
                task({ id: 'default-time', dueDate: '2026-09-29T07:45' }),
                task({ id: 'fixed', dueDate: '2026-09-29T13:00:00.000Z' }),
                task({ id: 'offset', reviewAt: '2026-09-29T13:00:00-04:00' }),
            ]);
            const host = await openHost('ios');
            await useTaskStore.getState().addProject('Plan', '#111111', { reviewAt: '2026-09-29T10:00' });
            const projectId = useTaskStore.getState().projects[0].id;
            const plan = await planIn(host, NEW_YORK), found = calendars(plan);
            expect(found).toEqual({
                'task:due': local(29, 9), 'task:due:r1': local(29, 10), 'task:due:r2': local(29, 11),
                [plan.schedule.find((alarm) => alarm.key.startsWith('task:ahead'))!.key]: local(28, 9),
                'task:start': local(30, 8, 15), 'task:review': local(29, 16, 30), 'task:default-time': local(29, 7, 45),
                [`project:${projectId}`]: local(29, 10), 'task:fixed': undefined, 'task:offset': undefined,
            });
            expect(plan.schedule.every((alarm) => alarm.repeat === 'once')).toBe(true);
        });

        it('keeps the notification after a flight when it came at the new local time', async () => {
            freezeClock();
            await seed(settings, [task({ id: 'due', dueDate: '2026-09-29' })]);
            const host = await openHost('ios'), first = await planIn(host, NEW_YORK), [alarm] = first.schedule;
            expect(alarm).toMatchObject({ fireAtMs: Date.parse('2026-09-29T13:00:00Z'), calendar: local(29, 9) });
            vi.setSystemTime(new Date('2026-09-28T20:00:00Z'));
            const landed = await planIn(host, LONDON, first);
            expect(landed.schedule).toMatchObject([{ id: alarm.id, fireAtMs: Date.parse('2026-09-29T08:00:00Z'), calendar: local(29, 9) }]);
            vi.setSystemTime(new Date('2026-09-29T09:00:00Z'));
            const opened = await planIn(host, LONDON, first, { remake: [alarm.key], fired: [alarm.id], shown: [alarm.id] });
            expect(opened.schedule).toEqual([]);
            expect(opened.cancel).toEqual([{ key: alarm.key, id: alarm.id, reason: 'expired' }]);
            expect(JSON.parse(opened.state)).toMatchObject({ [alarm.key]: { kind: 'delivered', id: alarm.id } });
        });

        it.each([
            ['before the due date', ':a1440:', 28, { dueDate: '2026-09-29', dueReminderLeadMinutes: 1440 }, { dueReminderLeadMinutes: 60 }, { dueDate: '2026-10-05' }],
            ['before the start', ':sa60:', 29, { startTime: '2026-09-29', startReminderLeadMinutes: 60 }, { startReminderLeadMinutes: 30 }, { startTime: '2026-10-05' }],
        ])('keeps the notification of an early reminder %s after a flight, and removes it when the task changed', async (_, kind, day, reminder, otherLead, otherDate) => {
            const change = async (updates: Partial<Task> | null) => {
                freezeClock();
                await seed(settings, [task({ id: 'early', ...reminder })]);
                const host = await openHost('ios'), first = await planIn(host, NEW_YORK);
                const alarm = first.schedule.find((entry) => entry.key.includes(kind))!;
                expect(alarm.calendar).toMatchObject({ month: 9, day });
                vi.setSystemTime(new Date(`2026-09-${day}T10:00:00Z`));
                if (updates) await useTaskStore.getState().updateTask('early', updates);
                const opened = await planIn(host, LONDON, first, { remake: [alarm.key], fired: [alarm.id], shown: [alarm.id] });
                return opened.cancel.find((entry) => entry.key === alarm.key)?.reason;
            };
            expect(await change(null)).toBe('expired');
            expect(await change(otherLead)).toBe('withdrawn');
            expect(await change(otherDate)).toBe('withdrawn');
        });

        it('makes an alarm from an older version again, once', async () => {
            freezeClock();
            await seed(settings, [task({ id: 'due', dueDate: '2026-09-29' }), task({ id: 'fixed', dueDate: '2026-09-29T13:00:00.000Z' })]);
            const host = await openHost('ios'), first = await planIn(host, NEW_YORK);
            const older = JSON.parse(first.alarms);
            for (const entry of Object.values(older) as { signature: string }[]) {
                const signed = JSON.parse(entry.signature.slice('native:'.length));
                delete signed.data.localTime;
                entry.signature = `native:${JSON.stringify(signed)}`;
            }
            const updated = await planIn(host, NEW_YORK, { alarms: JSON.stringify(older), state: first.state });
            expect(calendars(updated)).toEqual({ 'task:due': local(29, 9) });
            expect((await planIn(host, NEW_YORK, updated)).schedule).toEqual([]);
        });

        const withoutLocalTimes = (alarms: string) => JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(alarms) as Record<string, { signature: string }>).map(([key, entry]) => {
            const signed = JSON.parse(entry.signature.slice('native:'.length));
            delete signed.data.localTime;
            return [key, { ...entry, signature: `native:${JSON.stringify(signed)}` }];
        })));

        it('moves a reminder in the hour that the clock change skips to the time the phone shows then', async () => {
            vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-03-13T12:00:00Z') });
            await seed({ dateOnlyDueReminderTime: '02:30' }, [task({ id: 'due', dueDate: '2027-03-14' }), task({ id: 'review', reviewAt: '2027-03-14T02:10' })]);
            const plan = await planIn(await openHost('ios'), NEW_YORK);
            expect(Object.fromEntries(plan.schedule.map((alarm) => [alarm.key, [new Date(alarm.fireAtMs).toISOString(), alarm.calendar]]))).toEqual({
                'task:due': ['2027-03-14T07:30:00.000Z', { month: 3, day: 14, hour: 3, minute: 30, second: 0 }],
                'task:review': ['2027-03-14T07:10:00.000Z', { month: 3, day: 14, hour: 3, minute: 10, second: 0 }],
            });
        });

        it('gives 29 February and a day more than a year away the right date', async () => {
            vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-10T12:00:00Z') });
            await seed(settings, [task({ id: 'leap', dueDate: '2028-02-29' }), task({ id: 'later', dueDate: '2028-06-01' })]);
            const plan = await planIn(await openHost('ios'), NEW_YORK);
            expect(Object.fromEntries(plan.schedule.map((alarm) => [alarm.key, [new Date(alarm.fireAtMs).toISOString(), alarm.calendar]]))).toEqual({
                'task:leap': ['2028-02-29T14:00:00.000Z', { month: 2, day: 29, hour: 9, minute: 0, second: 0 }],
                'task:later': ['2028-06-01T13:00:00.000Z', { month: 6, day: 1, hour: 9, minute: 0, second: 0 }],
            });
        });

        it('leaves every reminder of an older version exactly once after the update, also when iOS has no free place', async () => {
            freezeClock();
            await seed({ ...settings, dailyDigestMorningEnabled: true, weeklyReviewEnabled: true }, [
                ...Array.from({ length: 70 }, (_, index) => task({ id: `day-${String(index).padStart(2, '0')}`, dueDate: `2026-10-${String(1 + index % 28).padStart(2, '0')}` })),
                task({ id: 'fixed', dueDate: '2026-09-29T13:00:00.000Z' }), task({ id: 'repeat', dueDate: '2026-09-29', repeatReminderMinutes: 60 }),
            ]);
            const host = await openHost('ios'), first = await planIn(host, NEW_YORK);
            const onPhone = new Map(first.schedule.map((alarm) => [alarm.id, { key: alarm.key, fireAtMs: alarm.fireAtMs, calendar: undefined as unknown }]));
            const before = [...onPhone.values()].map(({ key, fireAtMs }) => `${key}@${fireAtMs}`).sort();
            const updated = await planIn(host, NEW_YORK, { alarms: withoutLocalTimes(first.alarms), state: first.state });
            for (const { id } of updated.cancel) onPhone.delete(id);
            for (const { id, key, fireAtMs, calendar } of updated.schedule) onPhone.set(id, { key, fireAtMs, calendar });
            expect([...onPhone.values()].map(({ key, fireAtMs }) => `${key}@${fireAtMs}`).sort()).toEqual(before);
            expect(new Set([...onPhone.values()].map(({ key }) => key)).size).toBe(onPhone.size);
            expect([...onPhone.values()].filter(({ key }) => /^task:(day|repeat)/.test(key)).every(({ calendar }) => calendar)).toBe(true);
            expect(updated.schedule.map(({ key }) => key)).not.toContain('task:fixed');
            const settled = await planIn(host, NEW_YORK, updated);
            expect([settled.schedule, settled.cancel]).toEqual([[], []]);
        });

        it('keeps the stored signatures of Android as they were', async () => {
            freezeClock();
            await seed(settings, [task({ id: 'due', dueDate: '2026-09-29', repeatReminderMinutes: 60 }), task({ id: 'review', reviewAt: '2026-09-29T16:30' })]);
            const stored = JSON.parse((await planIn(await openHost('android'), NEW_YORK)).alarms) as Record<string, { signature: string }>;
            expect(Object.fromEntries(Object.entries(stored).map(([key, entry]) => [key, entry.signature]))).toMatchInlineSnapshot(`
              {
                "task:due": "native:{"title":"Task due","message":"Due date reminders","fireAt":"2026-09-29T13:00:00.000Z","repeatInterval":"once","hasSnoozeAction":true,"hasCompleteAction":true,"data":{"kind":"task-reminder","taskId":"due","dateOnly":"true","dateOnlyKind":"due"}}",
                "task:due:r1": "native:{"title":"Task due","message":"Due date reminders","fireAt":"2026-09-29T14:00:00.000Z","repeatInterval":"once","hasSnoozeAction":true,"hasCompleteAction":true,"data":{"kind":"task-reminder","taskId":"due","dateOnly":"true","dateOnlyKind":"due"}}",
                "task:due:r2": "native:{"title":"Task due","message":"Due date reminders","fireAt":"2026-09-29T15:00:00.000Z","repeatInterval":"once","hasSnoozeAction":true,"hasCompleteAction":true,"data":{"kind":"task-reminder","taskId":"due","dateOnly":"true","dateOnlyKind":"due"}}",
                "task:review": "native:{"title":"Task review","message":"Review date reminders","fireAt":"2026-09-29T20:30:00.000Z","repeatInterval":"once","hasSnoozeAction":true,"data":{"kind":"task-review","taskId":"review"}}",
              }
            `);
        });

        it('keeps a fixed moment for the second pass through a repeated clock hour, for Snooze and on Android', async () => {
            vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-31T12:00:00Z') });
            await seed({ dateOnlyDueReminderTime: '00:30' }, [task({ id: 'due', dueDate: '2026-11-01', repeatReminderMinutes: 60 })]);
            const host = await openHost('ios');
            expect(calendars(await planIn(host, NEW_YORK))).toEqual({
                'task:due': { ...local(1, 0, 30), month: 11 }, 'task:due:r1': { ...local(1, 1, 30), month: 11 }, 'task:due:r2': undefined,
            });
            expect(value(await host.snoozeReminder(snoozeRequest(newRequestId())))).not.toHaveProperty('calendar');
            const android = await planIn(await openHost('android'), NEW_YORK);
            expect(android.schedule.every((alarm) => !alarm.calendar && !(alarm.details.data as object).hasOwnProperty('localTime'))).toBe(true);
        });
    });

    it.each(['android', 'ios'] as const)('gives advance alerts durable identities, replaces deadlines and supports Done/Snooze (%s)', async (platform) => {
        freezeClock();
        await seed({}, [task({ id: 'advance', dueDate: '2026-09-28T12:00:00Z', dueReminderLeadMinutes: 60, repeatReminderMinutes: 30 })]);
        const host = await openHost(platform);
        const first = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true }));
        const advance = first.schedule.find((alarm) => (alarm.details.data as Record<string, unknown>)?.kind === 'task-due-advance')!;
        expect(advance.fireAtMs).toBe(Date.parse('2026-09-28T11:00:00Z'));
        expect(first.schedule).toHaveLength(6);
        const again = value(await host.planReminderAlarms({ storedAlarms: first.alarms, storedState: first.state, permissionGranted: true }));
        expect(again.schedule).toEqual([]);
        await useTaskStore.getState().updateTask('advance', { dueDate: '2026-09-28T13:00:00Z' });
        const changed = value(await host.planReminderAlarms({ storedAlarms: first.alarms, storedState: first.state, permissionGranted: true }));
        const moved = changed.schedule.find((alarm) => (alarm.details.data as Record<string, unknown>)?.kind === 'task-due-advance')!;
        expect(changed.cancel).toContainEqual({ key: advance.key, id: advance.id, reason: 'withdrawn' });
        expect(moved.id).not.toBe(advance.id);
        const snoozed = value(await host.snoozeReminder({ requestId: generateUUID(), requestedAt: Date.parse(NOW), details: moved.details }));
        expect(snoozed.details.data).toEqual(moved.details.data);
        expect(value(await host.planReminderSnooze({ storedState: changed.state, alarm: snoozed, permissionGranted: true })).schedule).toEqual([snoozed]);
        expect(value(await host.completeReminderTask({ requestId: generateUUID(), taskId: 'advance' })).changed).toBe(true);
        const done = value(await host.planReminderAlarms({ storedAlarms: changed.alarms, storedState: changed.state, permissionGranted: true }));
        expect(done.cancel).toContainEqual({ key: moved.key, id: moved.id, reason: 'withdrawn' });
    });

    it.each(['android', 'ios'] as const)('gives start advance alerts durable identities, replaces starts and supports Done/Snooze (%s)', async (platform) => {
        freezeClock();
        await seed({}, [task({ id: 'advance', startTime: '2026-09-28T12:00:00Z', startReminderLeadMinutes: 60 })]);
        const host = await openHost(platform);
        const first = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true }));
        const advance = first.schedule.find((alarm) => (alarm.details.data as Record<string, unknown>)?.kind === 'task-start-advance')!;
        expect(advance.fireAtMs).toBe(Date.parse('2026-09-28T11:00:00Z'));
        expect(first.schedule).toHaveLength(2);
        const again = value(await host.planReminderAlarms({ storedAlarms: first.alarms, storedState: first.state, permissionGranted: true }));
        expect(again.schedule).toEqual([]);
        await useTaskStore.getState().updateTask('advance', { startTime: '2026-09-28T13:00:00Z' });
        const changed = value(await host.planReminderAlarms({ storedAlarms: first.alarms, storedState: first.state, permissionGranted: true }));
        const moved = changed.schedule.find((alarm) => (alarm.details.data as Record<string, unknown>)?.kind === 'task-start-advance')!;
        expect(changed.cancel).toContainEqual({ key: advance.key, id: advance.id, reason: 'withdrawn' });
        expect(moved.id).not.toBe(advance.id);
        const snoozed = value(await host.snoozeReminder({ requestId: generateUUID(), requestedAt: Date.parse(NOW), details: moved.details }));
        expect(snoozed.details.data).toEqual(moved.details.data);
        expect(value(await host.planReminderSnooze({ storedState: changed.state, alarm: snoozed, permissionGranted: true })).schedule).toEqual([snoozed]);
        expect(value(await host.completeReminderTask({ requestId: generateUUID(), taskId: 'advance' })).changed).toBe(true);
        const done = value(await host.planReminderAlarms({ storedAlarms: changed.alarms, storedState: changed.state, permissionGranted: true }));
        expect(done.cancel).toContainEqual({ key: moved.key, id: moved.id, reason: 'withdrawn' });
    });

    it.each(['android', 'ios'] as const)('schedules separate timed advance alerts, none for date-only tasks, and withdraws them on task Skip (%s)', async (platform) => {
        freezeClock();
        await seed({}, [
            task({ id: 'timed', startTime: '2026-09-28T11:30:00Z', startReminderLeadMinutes: 15, dueDate: '2026-09-28T12:00:00Z', dueReminderLeadMinutes: 60 }),
            task({ id: 'dated', startTime: '2026-09-29', startReminderLeadMinutes: 15, dueDate: '2026-09-30', dueReminderLeadMinutes: 60 }),
        ]);
        const logs: LogPayload[] = []; setLogger((payload) => logs.push(payload));
        try {
            const host = await openHost(platform);
            const first = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true }));
            const kindOf = (alarm: { details: { data?: unknown } }) => (alarm.details.data as Record<string, unknown>)?.kind;
            const advances = first.schedule.filter((alarm) => kindOf(alarm) === 'task-due-advance' || kindOf(alarm) === 'task-start-advance');
            expect(advances.map((alarm) => [kindOf(alarm), alarm.fireAtMs])).toEqual(expect.arrayContaining([
                ['task-due-advance', Date.parse('2026-09-28T11:00:00Z')],
                ['task-start-advance', Date.parse('2026-09-28T11:15:00Z')],
            ]));
            expect(advances).toHaveLength(2);
            expect(new Set(advances.map((alarm) => alarm.id)).size).toBe(2);
            expect(first.schedule.some((alarm) => alarm.key.startsWith('task:dated'))).toBe(false);
            const marker = logs.filter((entry) => (entry.context as Record<string, unknown> | undefined)?.releaseCheck === 'v1.3.9/ios-advance-reminders');
            expect(marker.map((entry) => entry.context)).toEqual(platform === 'ios' ? [{ releaseCheck: 'v1.3.9/ios-advance-reminders', outcome: 'scheduled', count: 2 }] : []);
            vi.setSystemTime(new Date('2026-09-28T11:00:01.000Z'));
            const expired = value(await host.planReminderAlarms({ storedAlarms: first.alarms, storedState: first.state, permissionGranted: true }));
            await useTaskStore.getState().updateTask('timed', { reminderPolicy: 'skip' });
            const skipped = value(await host.planReminderAlarms({ storedAlarms: expired.alarms, storedState: expired.state, permissionGranted: true }));
            for (const alarm of advances) expect(skipped.cancel).toContainEqual(expect.objectContaining({ key: alarm.key, reason: 'withdrawn' }));
            expect(skipped.schedule).toEqual([]);
            expect(useTaskStore.getState().tasks.find((entry) => entry.id === 'timed')).toMatchObject({ dueReminderLeadMinutes: 60, startReminderLeadMinutes: 15 });
        } finally { setLogger(consoleLogger); }
    });

    it.each(['android', 'ios'] as const)('withdraws inherited pending alarms and delivered reminders on default Skip (%s)', async (platform) => {
        freezeClock();
        await seed({ taskReminderDefault: 'send' }, [
            task({ id: 'inherit', reminderPolicy: 'inherit', dueDate: '2026-09-28T11:00:00.000Z', repeatReminderMinutes: 30 }),
            task({ id: 'review', reminderPolicy: 'inherit', reviewAt: '2026-09-28T12:00:00.000Z' }),
        ]);
        const host = await openHost(platform);
        const first = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true }));
        expect(first.schedule).toHaveLength(6);
        await useTaskStore.getState().updateSettings({ taskReminderDefault: 'skip' });
        const skipped = value(await host.planReminderAlarms({ storedAlarms: first.alarms, permissionGranted: true }));
        expect(skipped.cancel).toHaveLength(5);
        expect(skipped.cancel.every((entry) => entry.reason === 'withdrawn')).toBe(true);
        expect(skipped.schedule).toEqual([]);
        expect(Array.from(readReminderAlarmMap(skipped.alarms).keys())).toEqual(['task:review']);
        await useTaskStore.getState().updateSettings({ taskReminderDefault: 'send' });
        const sent = value(await host.planReminderAlarms({ storedAlarms: skipped.alarms, permissionGranted: true }));
        expect(sent.schedule).toHaveLength(5);
        expect(sent.schedule.filter((entry) => entry.key === 'task:inherit')).toHaveLength(1);
        expect(value(await host.planReminderAlarms({ storedAlarms: sent.alarms, permissionGranted: true })).schedule).toEqual([]);

        vi.setSystemTime(new Date('2026-09-28T11:00:01.000Z'));
        const expired = value(await host.planReminderAlarms({ storedAlarms: sent.alarms, permissionGranted: true }));
        await useTaskStore.getState().updateSettings({ taskReminderDefault: 'skip' });
        const delivered = value(await host.planReminderAlarms({ storedAlarms: expired.alarms, storedState: expired.state, permissionGranted: true }));
        expect(delivered.cancel).toContainEqual(expect.objectContaining({ key: 'task:inherit', reason: 'withdrawn' }));
        expect(useTaskStore.getState().tasks.find((entry) => entry.id === 'inherit')?.repeatReminderMinutes).toBe(30);
    });

    it('strict Snooze refuses a noncanonical UUID before creating a receipt', async () => {
        await seed(); const host = await openHost('ios'), input = snoozeRequest();
        expect(await host.commitReminderSnooze({ ...input, requestId: input.requestId.toUpperCase() })).toMatchObject(invalid);
        expect(saveData).not.toHaveBeenCalled();
    });

    it('strict Snooze refuses extra request fields and native detail shape violations before saving', async () => {
        await seed(); const host = await openHost('ios'), input = snoozeRequest();
        for (const bad of [{ ...input, extra: true }, { ...input, details: { ...input.details, data: { alarmKey: 'PRIVATE_INVALID' } } },
            { ...input, details: { ...input.details, play_sound: 'true' } }]) {
            expect(await host.commitReminderSnooze(bad)).toMatchObject(invalid);
        }
        expect(saveData).not.toHaveBeenCalled();
    });

    it('strict Snooze rejects fractional, out-of-Date-range and overflowing alarm instants', async () => {
        await seed(); const host = await openHost('ios'), input = snoozeRequest();
        for (const bad of [{ ...input, requestedAt: input.requestedAt + 0.5 }, { ...input, requestedAt: 8.64e15 + 1 },
            { ...input, details: { ...input.details, snooze_interval: Number.MAX_VALUE } }]) {
            expect(await host.commitReminderSnooze(bad)).toMatchObject(invalid);
        }
        expect(saveData).not.toHaveBeenCalled();
    });

    it('strict Snooze preview is pure before activation and preserves every shared platform detail', async () => {
        await seed(); const host = createNativeHostContract({ reminderPlatform: 'ios' }), input = snoozeRequest();
        const preview = host.previewReminderSnooze(input);
        expect(preview).toMatchObject({ ok: true, value: { key: `snooze:${input.requestId}`, repeat: 'once', replacing: null } });
        expect(value(preview).details).toEqual({ ...input.details, schedule_type: 'once', data: input.details.data });
        expect(saveData).not.toHaveBeenCalled(); expect(updates).toEqual([]);
        const active = await openHost('ios');
        expect(await active.commitReminderSnooze(input)).toEqual(preview);
        expect(await active.snoozeReminder(input)).toEqual(preview);
        expect(active.probeReminderSnoozeOutcome(input)).toEqual(preview);
        expect(await active.retryReminderSnooze(input)).toEqual(preview);
    });

    it('strict Snooze validates all APIs, byte bounds and UTF16 title bounds without narrowing legacy Android', async () => {
        await seed(); const host = await openHost('ios'), input = snoozeRequest();
        const cyclic: Record<string, unknown> = {}; cyclic.self = cyclic;
        const bad = [null, [], {}, { ...input, extra: true }, { ...input, requestId: 'bad' },
            { ...input, requestedAt: NaN }, { ...input, requestedAt: Infinity }, { ...input, requestedAt: 8.64e15 },
            ...[0, -1, Infinity, '10'].map((snooze_interval) => ({ ...input, details: { ...input.details, snooze_interval } })),
            { ...input, details: { ...input.details, title: '😀'.repeat(5001) } },
            { ...input, details: { ...input.details, data: { alarmKey: 'task:t-rent', count: 1 } } },
            ...[undefined, NaN, new Date(), cyclic].map((extra) => ({ ...input, details: { ...input.details, extra } })),
            { ...input, details: { ...input.details, extra: '漢'.repeat(22_000) } }];
        for (const entry of bad) {
            expect(host.previewReminderSnooze(entry)).toMatchObject(invalid);
            expect(await host.commitReminderSnooze(entry)).toMatchObject(invalid);
            expect(host.probeReminderSnoozeOutcome(entry)).toMatchObject(invalid);
            expect(await host.retryReminderSnooze(entry)).toMatchObject(invalid);
        }
        expect(saveData).not.toHaveBeenCalled(); expect(updates).toEqual([]);
        const bounded = { ...input, details: { ...input.details, title: '😀'.repeat(5000), extra: '' } };
        bounded.details.extra = 'x'.repeat(65_536 - new TextEncoder().encode(JSON.stringify(bounded)).byteLength);
        expect(new TextEncoder().encode(JSON.stringify(bounded)).byteLength).toBe(65_536);
        expect(host.previewReminderSnooze(bounded)).toMatchObject({ ok: true });
        expect(host.previewReminderSnooze({ ...bounded, details: { ...bounded.details, extra: bounded.details.extra + 'x' } })).toMatchObject(invalid);
        expect(await host.snoozeReminder({ ...input, requestId: input.requestId.toUpperCase(), extra: true } as never)).toMatchObject({ ok: true });
    });

    it('strict unknown Snooze probe/retry never save or reserve a UUID; collisions retain the original fingerprint', async () => {
        await seed(); const host = await openHost('ios'), input = snoozeRequest();
        expect(host.probeReminderSnoozeOutcome(input)).toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } });
        expect(await host.retryReminderSnooze(input)).toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } });
        expect(saveData).not.toHaveBeenCalled(); expect(updates).toEqual([]);
        const first = await host.commitReminderSnooze({ ...input, requestedAt: input.requestedAt + 60_000 });
        expect(first).toMatchObject({ ok: true });
        for (const changed of [input, { ...input, requestedAt: input.requestedAt + 60_000,
            details: { ...input.details, title: 'Changed' } }]) {
            expect(await host.commitReminderSnooze(changed)).toMatchObject(invalid);
            expect(host.probeReminderSnoozeOutcome(changed)).toMatchObject(invalid);
            expect(await host.retryReminderSnooze(changed)).toMatchObject(invalid);
        }
        expect(await host.commitReminderCompletion({ requestId: input.requestId, taskId: 't-rent' })).toMatchObject(invalid);
        expect(updates).toEqual([]);
    });

    it.each([undefined, 'android' as const])('keeps all Android/default alarm fields and saved maps unchanged (%s)', async (platform) => {
        freezeClock(); await seed({ ...SETTINGS, dailyDigestEveningEnabled: true });
        const android = value(await (await openHost(platform)).planReminderAlarms({ storedAlarms: null, permissionGranted: true }));
        expect(android.schedule.every((alarm) => !Object.hasOwn(alarm, 'calendar'))).toBe(true);
        const ios = value(await (await openHost('ios')).planReminderAlarms({ storedAlarms: null, permissionGranted: true }));
        expect({ ...ios, schedule: ios.schedule.map(({ calendar: _calendar, ...alarm }) => alarm) }).toEqual(android);
        expect(ios.alarms).not.toContain('calendar'); expect(ios.writeAhead).not.toContain('calendar');
        expect(saveData).not.toHaveBeenCalled(); expect(updates).toEqual([]);
    });

    it.each([
        { name: 'custom', settings: { dailyDigestMorningTime: '02:30', dailyDigestEveningTime: '21:17', weeklyReviewTime: '06:45', weeklyReviewDay: 3 },
            expected: [{ hour: 2, minute: 30 }, { hour: 21, minute: 17 }, { hour: 6, minute: 45, weekday: 3 }] },
        { name: 'default', settings: {},
            expected: [{ hour: 9, minute: 0 }, { hour: 20, minute: 0 }, { hour: 18, minute: 0, weekday: 0 }] },
        { name: 'invalid-time and upper-day-clamped', settings: { dailyDigestMorningTime: '99:80', dailyDigestEveningTime: 'invalid', weeklyReviewTime: '-1:20', weeklyReviewDay: 99.5 },
            expected: [{ hour: 9, minute: 0 }, { hour: 20, minute: 0 }, { hour: 18, minute: 0, weekday: 6 }] },
    ])('retains the iOS $name digest wall-clock slots from shared settings policy', async ({ settings, expected }) => {
        freezeClock(); await seed({ dailyDigestMorningEnabled: true, dailyDigestEveningEnabled: true, weeklyReviewEnabled: true, ...settings });
        const host = await openHost('ios'), before = JSON.stringify(useTaskStore.getState().settings);
        const plan = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true }));
        const recurring = plan.schedule.filter((alarm) => alarm.repeat !== 'once');
        expect(recurring.map((alarm) => alarm.key)).toEqual(['digest:morning', 'digest:evening', 'digest:weekly-review']);
        expect(recurring.map((alarm) => alarm.calendar)).toEqual(expected);
        const shared = getDigestSchedule(useTaskStore.getState().settings);
        expect(recurring.map((alarm) => alarm.calendar)).toEqual([
            { hour: shared.morning.hour, minute: shared.morning.minute }, { hour: shared.evening.hour, minute: shared.evening.minute },
            { hour: shared.weekly.hour, minute: shared.weekly.minute, weekday: shared.weekly.day },
        ]);
        expect(plan.schedule.filter((alarm) => alarm.repeat === 'once').every((alarm) => !Object.hasOwn(alarm, 'calendar'))).toBe(true);
        expect(JSON.stringify(useTaskStore.getState().settings)).toBe(before); expect(saveData).not.toHaveBeenCalled(); expect(updates).toEqual([]);
    });

    it('keeps iOS one-shots, summaries, live Snoozes and a Pomodoro slot within 64 pending, keeping the earliest', async () => {
        freezeClock();
        const many = Array.from({ length: 62 }, (_, index) => task({ id: `t-${String(index).padStart(2, '0')}`,
            dueDate: new Date(Date.parse('2026-09-28T11:00:00.000Z') + index * 60_000).toISOString() }));
        await seed({ dailyDigestMorningEnabled: true, dailyDigestEveningEnabled: true, weeklyReviewEnabled: true }, many);
        const host = await openHost('ios');
        const pending = (plan: { alarms: string; state: string }) => readReminderAlarmMap(plan.alarms).size
            + Object.values(JSON.parse(plan.state) as Record<string, { kind: string; fireAtMs: number }>)
                .filter((entry) => entry.kind === 'snooze' && entry.fireAtMs > Date.now()).length;
        const first = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true }));
        expect([...readReminderAlarmMap(first.alarms).keys()].filter((key) => key.startsWith('digest:'))).toHaveLength(3);
        expect(pending(first) + 1).toBeLessThanOrEqual(64);
        const fired = first.schedule.find((alarm) => alarm.key === 'task:t-00')!;
        const snooze = value(await host.snoozeReminder({ requestId: generateUUID(), requestedAt: Date.now(), details: fired.details }));
        const made = value(await host.planReminderSnooze({ storedState: first.state, alarm: snooze, permissionGranted: true }));
        const second = value(await host.planReminderAlarms({ storedAlarms: first.alarms, storedState: made.stateAhead, permissionGranted: true }));
        expect(pending(second) + 1).toBeLessThanOrEqual(64);
        const kept = [...readReminderAlarmMap(second.alarms).keys()].filter((key) => key.startsWith('task:')).sort();
        expect(kept).toEqual(many.slice(0, kept.length).map((entry) => `task:${entry.id}`));
        expect(second.cancel.map((entry) => entry.key)).toEqual([`task:${many[kept.length].id}`]);
    });

    it('reads iOS calendar slots from settings after the held translation await', async () => {
        freezeClock(); await seed({ dailyDigestMorningEnabled: true, weeklyReviewEnabled: true, dailyDigestMorningTime: '02:30', weeklyReviewDay: 0 });
        const host = await openHost('ios'), translations = await loadTranslations('en');
        let release!: (value: Record<string, string>) => void;
        const held = new Promise<Record<string, string>>((resolve) => { release = resolve; });
        const loader = vi.spyOn(i18nLoader, 'loadTranslations').mockReturnValueOnce(held);
        try {
            const pending = host.planReminderAlarms({ storedAlarms: null, permissionGranted: true });
            expect(loader).toHaveBeenCalledOnce();
            useTaskStore.setState({ settings: { ...useTaskStore.getState().settings, dailyDigestMorningTime: '04:22', weeklyReviewTime: '07:11', weeklyReviewDay: 5 } });
            release(translations);
            const plan = value(await pending);
            expect(plan.schedule.find((alarm) => alarm.key === 'digest:morning')?.calendar).toEqual({ hour: 4, minute: 22 });
            expect(plan.schedule.find((alarm) => alarm.key === 'digest:weekly-review')?.calendar).toEqual({ hour: 7, minute: 11, weekday: 5 });
            expect(saveData).not.toHaveBeenCalled(); expect(updates).toEqual([]);
        } finally { release(translations); loader.mockRestore(); }
    });

    it('keeps iOS ordinary reminders and new or replayed Snoozes free of calendar metadata', async () => {
        freezeClock(); await seed(); const host = await openHost('ios');
        const first = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true }));
        const fired = first.schedule.find((alarm) => alarm.key === 'task:t-rent')!;
        expect(fired).toBeDefined(); expect(Object.hasOwn(fired, 'calendar')).toBe(false);
        const snooze = value(await host.snoozeReminder({ requestId: generateUUID(), requestedAt: Date.now(), details: fired.details }));
        expect(Object.hasOwn(snooze, 'calendar')).toBe(false);
        const made = value(await host.planReminderSnooze({ storedState: first.state, alarm: snooze, permissionGranted: true }));
        const replay = value(await host.planReminderAlarms({ storedAlarms: first.alarms, storedState: made.stateAhead, permissionGranted: true }));
        const scheduled = replay.schedule.filter((alarm) => alarm.key === snooze.key);
        expect(scheduled).toEqual([snooze]); expect(scheduled.every((alarm) => !Object.hasOwn(alarm, 'calendar'))).toBe(true);
    });

    it('keeps malformed saved maps as a pure preview without logging their private parse text', async () => {
        freezeClock(); await seed(); const host = await openHost();
        const warnings: LogPayload[] = []; setLogger((payload) => warnings.push(payload));
        const before = JSON.stringify({ tasks: useTaskStore.getState()._allTasks, settings: useTaskStore.getState().settings });
        try {
            const result = value(await host.planReminderAlarms({ storedAlarms: 'PRIVATE', storedState: 'PRIVATE', permissionGranted: true }));
            expect(result.mode).toBe('active'); expect(result.schedule.length).toBeGreaterThan(0);
            expect(warnings).toEqual([
                { level: 'warn', message: 'Stored reminder alarm map unreadable; starting from none', scope: 'notifications' },
                { level: 'warn', message: 'Stored native reminder state unreadable; starting from none', scope: 'notifications' },
            ]);
            expect(JSON.stringify(warnings)).not.toContain('PRIVATE');
            expect(JSON.stringify({ tasks: useTaskStore.getState()._allTasks, settings: useTaskStore.getState().settings })).toBe(before);
            expect(saveData).not.toHaveBeenCalled(); expect(updates).toEqual([]);
        } finally { setLogger(consoleLogger); }
    });

    it('plans what core\'s planner decides for the store, with an id per alarm and the maps to store', async () => {
        freezeClock();
        await seed();
        const host = await openHost();
        const plan = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true }));
        const state = useTaskStore.getState();
        const direct = planReminderAlarms({
            settings: state.settings, tasks: state.tasks, projects: state.projects, now: new Date(NOW),
            translations: await loadTranslations('en'), maxOneShotReminders: 200, alarms: new Map(),
        });
        const requests = [...direct.recurring, ...direct.oneShot];
        expect(plan.mode).toBe('active');
        expect(plan.cancel).toEqual([]);
        expect(plan.schedule.map((alarm) => alarm.key)).toEqual(requests.map((request) => request.key));
        expect(plan.schedule.map((alarm) => alarm.key)).not.toContain('task:t-date-only');
        for (const [index, alarm] of plan.schedule.entries()) {
            const { config, key } = requests[index];
            expect(alarm).toMatchObject({ fireAtMs: config.fireAt.getTime(), repeat: config.repeatInterval ?? 'once', details: buildReminderAlarmDetails(key, config), replacing: null });
        }
        expect(plan.schedule.find((alarm) => alarm.key === 'task:t-rent')?.details).toMatchObject({
            channel: 'mindwtr_reminders_v2', has_complete_action: true, snooze_interval: 10, data: { taskId: 't-rent', kind: 'task-reminder' },
        });
        const ids = plan.schedule.map((alarm) => alarm.id);
        expect(new Set(ids).size).toBe(ids.length);
        ids.forEach((id) => expect(id).toBeGreaterThan(0));
        ids.forEach((id) => expect(id).toBeLessThan(2 ** 30));
        expect(Object.values(JSON.parse(plan.writeAhead!))).toEqual(plan.schedule.map((alarm) => expect.objectContaining({ id: alarm.id, pending: true })));
        expect(Object.values(JSON.parse(plan.alarms)).some((entry) => (entry as { pending?: true }).pending)).toBe(false);
        expect(plan.topUpDelayMs).toBe(20 * 60_000 + 5_000);
        expect(plan.clearDelivered).toBe(false);
    });

    it.each([
        { platform: undefined, cap: 200, label: 'omitted Android default' },
        { platform: 'android' as const, cap: 200, label: 'explicit Android' },
        { platform: 'ios' as const, cap: 60, label: 'iOS' },
    ])('selects the trusted reminder platform cap: $label, with recurring alarms and unchanged top-up', async ({ platform, cap }) => {
        freezeClock();
        const timed = Array.from({ length: 205 }, (_, index) => task({
            id: `cap-${index}`, status: index === 0 ? 'waiting' : index === 1 ? 'someday' : 'next',
            dueDate: new Date(Date.parse(NOW) + (index + 1) * 60_000).toISOString(),
        })).reverse();
        const ineligible = [
            task({ id: 'cap-date-only', dueDate: '2026-09-29' }),
            ...(['done', 'archived', 'reference'] as const).map((status) => task({
                id: `cap-${status}`, status, dueDate: '2026-09-28T10:00:30.000Z',
            })),
            task({ id: 'cap-deleted', deletedAt: T0, dueDate: '2026-09-28T10:00:30.000Z' }),
        ];
        await seed({ dailyDigestMorningEnabled: true, dailyDigestEveningEnabled: true, weeklyReviewEnabled: true }, [...timed, ...ineligible]);
        const host = await openHost(platform);
        const before = JSON.stringify({ tasks: useTaskStore.getState()._allTasks, settings: useTaskStore.getState().settings });
        const first = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true }));
        const recurring = ['digest:morning', 'digest:evening', 'digest:weekly-review'];
        const earliest = Array.from({ length: cap }, (_, index) => `task:cap-${index}`);
        expect(first.schedule.map((alarm) => alarm.key)).toEqual([...recurring, ...earliest]);
        expect(first.schedule.map((alarm) => alarm.repeat)).toEqual(['daily', 'daily', 'weekly', ...earliest.map(() => 'once')]);
        expect(first.topUpDelayMs).toBe(65_000);
        expect(readReminderAlarmMap(first.alarms).size).toBe(cap + 3);
        const held = value(await host.planReminderAlarms({ storedAlarms: first.alarms, permissionGranted: true }));
        expect(held).toMatchObject({ schedule: [], cancel: [], writeAhead: null, alarms: first.alarms, topUpDelayMs: 65_000 });


        vi.setSystemTime(new Date('2026-09-28T10:01:05.000Z'));
        const next = value(await host.planReminderAlarms({ storedAlarms: first.alarms, permissionGranted: true }));
        expect(next.cancel).toEqual([{ key: 'task:cap-0', id: first.schedule[3].id, reason: 'expired' }]);
        expect(next.schedule.map((alarm) => alarm.key)).toEqual([`task:cap-${cap}`]);
        expect(next.topUpDelayMs).toBe(60_000);
        expect(Array.from(readReminderAlarmMap(next.alarms).keys())).toEqual([...recurring, ...earliest.slice(1), `task:cap-${cap}`]);
        expect(JSON.stringify({ tasks: useTaskStore.getState()._allTasks, settings: useTaskStore.getState().settings })).toBe(before);
        expect(saveData).not.toHaveBeenCalled();
    });

    it('stores its alarm map under React Native\'s key so that a React Native recovery build makes every alarm again', async () => {
        freezeClock();
        await seed();
        const host = await openHost();
        const first = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true }));

        expect(value(await host.planReminderAlarms({ storedAlarms: first.alarms, permissionGranted: true }))).toMatchObject({ schedule: [], cancel: [] });

        const state = useTaskStore.getState();
        const rn = planReminderAlarms({
            settings: state.settings, tasks: state.tasks, projects: state.projects, now: new Date(NOW),
            translations: await loadTranslations('en'), maxOneShotReminders: 200, alarms: readReminderAlarmMap(first.alarms),
        });
        expect(rn.keep).toEqual([]);
        expect(rn.schedule).toEqual(first.schedule.map((alarm) => alarm.key));
        expect(Object.values(rn.reasons).every((reason) => reason === 'expired')).toBe(true);
    });

    it('replays an interrupted plan after a restart: the same alarms under the same ids, and none left behind', async () => {
        freezeClock();
        await seed();
        const first = value(await (await openHost()).planReminderAlarms({ storedAlarms: null, permissionGranted: true }));


        const replay = value(await (await openHost()).planReminderAlarms({ storedAlarms: first.writeAhead, permissionGranted: true }));
        expect(replay.schedule).toEqual(first.schedule.map((alarm) => ({ ...alarm, replacing: 'expired' })));
        expect(replay.cancel).toEqual([]);
        expect(replay.alarms).toBe(first.alarms);


        const settled = value(await (await openHost()).planReminderAlarms({ storedAlarms: first.alarms, permissionGranted: true }));
        expect(settled).toMatchObject({ schedule: [], cancel: [], writeAhead: null, alarms: first.alarms });


        await useTaskStore.getState().updateTask('t-rent', { status: 'done' });
        await flushPendingSave();
        const afterDone = value(await (await openHost()).planReminderAlarms({ storedAlarms: first.writeAhead, permissionGranted: true }));
        const rentId = first.schedule.find((alarm) => alarm.key === 'task:t-rent')!.id;
        expect(afterDone.cancel).toEqual([{ key: 'task:t-rent', id: rentId, reason: 'withdrawn' }]);
        expect(afterDone.schedule.map((alarm) => alarm.key)).not.toContain('task:t-rent');
        expect(readReminderAlarmMap(afterDone.alarms).has('task:t-rent')).toBe(false);
    });

    it('replays an interrupted plan without forgetting that a moved reminder withdraws what it delivered', async () => {
        freezeClock();
        await seed();
        const host = await openHost();
        const first = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true }));

        vi.setSystemTime(new Date('2026-09-28T11:00:05.000Z'));
        await useTaskStore.getState().updateTask('t-rent', { dueDate: '2026-09-28T12:30:00.000Z' });
        await flushPendingSave();
        const moved = value(await host.planReminderAlarms({ storedAlarms: first.alarms, permissionGranted: true }));
        const rent = (plan: typeof moved) => plan.schedule.find((alarm) => alarm.key === 'task:t-rent');
        expect(rent(moved)).toMatchObject({ replacing: 'withdrawn' });

        const replay = value(await (await openHost()).planReminderAlarms({ storedAlarms: moved.writeAhead, permissionGranted: true }));
        expect(rent(replay)).toEqual(rent(moved));
        expect(replay.cancel).toEqual(moved.cancel);
        expect(readReminderAlarmMap(replay.alarms)).toEqual(readReminderAlarmMap(moved.alarms));
    });

    it('judges the store as it is after loading the alarm texts, not before', async () => {
        freezeClock();
        await seed();
        const host = await openHost();
        const first = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true }));
        const rentId = first.schedule.find((alarm) => alarm.key === 'task:t-rent')!.id;

        const planned = host.planReminderAlarms({ storedAlarms: first.alarms, permissionGranted: true });
        useTaskStore.setState({ tasks: useTaskStore.getState().tasks.map((entry) => (entry.id === 't-rent' ? { ...entry, status: 'done' as const } : entry)) });
        expect(value(await planned).cancel).toContainEqual({ key: 'task:t-rent', id: rentId, reason: 'withdrawn' });
    });

    it('lets an alarm whose time passed expire, keeping what it delivered', async () => {
        freezeClock();
        await seed();
        const host = await openHost();
        const first = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true }));
        vi.setSystemTime(new Date('2026-09-28T11:00:05.000Z'));
        const later = value(await host.planReminderAlarms({ storedAlarms: first.alarms, permissionGranted: true }));
        const held = (key: string) => first.schedule.find((alarm) => alarm.key === key)!.id;
        expect(later.cancel).toEqual(expect.arrayContaining([{ key: 'task:t-rent', id: held('task:t-rent'), reason: 'expired' }]));
        expect(later.cancel.every((entry) => entry.reason === 'expired')).toBe(true);
    });

    it('keeps an Android alarm that has not fired past its time, remakes it at its time after a restart, and expires it once it fired', async () => {
        freezeClock();
        await seed();
        const host = await openHost('android');
        const first = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true, fired: [], shown: [] }));
        const rent = first.schedule.find((alarm) => alarm.key === 'task:t-rent')!;
        const heldRent = JSON.parse(first.alarms)['task:t-rent'];

        vi.setSystemTime(new Date('2026-09-28T11:00:05.000Z'));
        const waiting = value(await host.planReminderAlarms({ storedAlarms: first.alarms, storedState: first.state, permissionGranted: true, fired: [], shown: [] }));
        expect(waiting.cancel.filter((entry) => entry.key === rent.key)).toEqual([]);
        expect(waiting.schedule.filter((alarm) => alarm.key === rent.key)).toEqual([]);
        expect(JSON.parse(waiting.alarms)[rent.key]).toEqual(heldRent);
        expect(waiting.topUpDelayMs).toBeGreaterThan(5_000);

        const restart = value(await host.planReminderAlarms({ storedAlarms: waiting.alarms, storedState: waiting.state, permissionGranted: true, remake: 'all', fired: [], shown: [] }));
        expect(restart.cancel.filter((entry) => entry.key === rent.key)).toEqual([]);
        expect(restart.schedule.filter((alarm) => alarm.key === rent.key)).toEqual([rent]);
        expect(JSON.parse(restart.alarms)[rent.key]).toEqual(heldRent);
        expect(JSON.parse(restart.writeAhead!)[rent.key]).toMatchObject({ id: rent.id, pending: true });

        vi.setSystemTime(new Date('2026-09-28T11:09:00.000Z'));
        const delivered = value(await host.planReminderAlarms({ storedAlarms: restart.alarms, storedState: restart.state, permissionGranted: true, fired: [rent.id], shown: [rent.id] }));
        expect(delivered.cancel).toContainEqual({ key: rent.key, id: rent.id, reason: 'expired' });
        expect(delivered.schedule.filter((alarm) => alarm.key === rent.key)).toEqual([]);
        expect(JSON.parse(delivered.state)[rent.key]).toMatchObject({ kind: 'delivered', id: rent.id, firedAtMs: rent.fireAtMs });

        await useTaskStore.getState().updateTask('t-rent', { status: 'done' });
        await flushPendingSave();
        const done = value(await host.planReminderAlarms({ storedAlarms: waiting.alarms, storedState: waiting.state, permissionGranted: true, remake: 'all', fired: [], shown: [] }));
        expect(done.cancel).toContainEqual({ key: rent.key, id: rent.id, reason: 'withdrawn' });
        expect(done.schedule.filter((alarm) => alarm.key === rent.key)).toEqual([]);
        expect(JSON.parse(done.alarms)[rent.key]).toBeUndefined();
    });

    it('delivers a past Android digest and weekly review whose late alarm a restart dropped once, then moves them to their next time', async () => {
        freezeClock();
        await seed({ ...SETTINGS, dailyDigestMorningTime: '10:30', weeklyReviewDay: 1, weeklyReviewTime: '10:30' }, []);
        const host = await openHost('android');
        const dueAtMs = Date.parse('2026-09-28T10:30:00.000Z');
        const day = 24 * 60 * 60 * 1000;
        const ledger = { fired: [] as number[], shown: [] as number[] };
        const first = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true, ...ledger }));
        const repeating = first.schedule.filter((alarm) => alarm.key.startsWith('digest:'));
        expect(repeating.map((alarm) => [alarm.key, alarm.fireAtMs])).toEqual([['digest:morning', dueAtMs], ['digest:weekly-review', dueAtMs]]);
        const next = { 'digest:morning': dueAtMs + day, 'digest:weekly-review': dueAtMs + 7 * day } as Record<string, number>;

        vi.setSystemTime(new Date(dueAtMs + 10 * 60 * 1000));
        const plain = value(await host.planReminderAlarms({ storedAlarms: first.alarms, storedState: first.state, permissionGranted: true, ...ledger }));
        expect(plain.schedule).toEqual([]);
        expect(plain.cancel).toEqual([]);

        const restart = value(await host.planReminderAlarms({ storedAlarms: plain.alarms, storedState: plain.state, permissionGranted: true, remake: 'all', ...ledger }));
        expect(restart.schedule.filter((alarm) => alarm.key.startsWith('digest:'))).toEqual(repeating);
        const again = value(await host.planReminderAlarms({ storedAlarms: restart.alarms, storedState: restart.state, permissionGranted: true, remake: 'all', ...ledger }));
        expect(again.schedule.filter((alarm) => alarm.key.startsWith('digest:'))).toEqual(repeating);
        const yesterdayInTray = value(await host.planReminderAlarms({ storedAlarms: plain.alarms, storedState: plain.state, permissionGranted: true, remake: 'all',
            fired: [], shown: repeating.map((alarm) => alarm.id) }));
        expect(yesterdayInTray.schedule.filter((alarm) => alarm.key.startsWith('digest:'))).toEqual(repeating);
        expect(JSON.parse(yesterdayInTray.writeAhead!)['digest:morning']).toMatchObject({ fireAtMs: dueAtMs, pending: true });

        const morning = repeating[0];
        const firedWhileStopped = value(await host.planReminderAlarms({ storedAlarms: again.alarms, storedState: again.state, permissionGranted: true,
            remake: 'all', fired: [morning.id], shown: [] }));
        expect(firedWhileStopped.schedule.filter((alarm) => alarm.key.startsWith('digest:')).map((alarm) => [alarm.key, alarm.fireAtMs]))
            .toEqual([['digest:morning', next['digest:morning']], ['digest:weekly-review', dueAtMs]]);
        const delivered = value(await host.planReminderAlarms({ storedAlarms: again.alarms, storedState: again.state, permissionGranted: true,
            remake: ['digest:morning'], fired: [morning.id], shown: [] }));
        expect(delivered.schedule.map((alarm) => [alarm.key, alarm.fireAtMs])).toEqual([['digest:morning', next['digest:morning']]]);
        const later = value(await host.planReminderAlarms({ storedAlarms: delivered.alarms, storedState: delivered.state, permissionGranted: true, remake: 'all', ...ledger }));
        expect(later.schedule.filter((alarm) => alarm.key.startsWith('digest:')).map((alarm) => [alarm.key, alarm.fireAtMs]))
            .toEqual([['digest:morning', next['digest:morning']], ['digest:weekly-review', dueAtMs]]);

        vi.setSystemTime(new Date(dueAtMs + day + 1_000));
        const stale = value(await host.planReminderAlarms({ storedAlarms: restart.alarms, storedState: restart.state, permissionGranted: true, remake: 'all', ...ledger }));
        expect(stale.schedule.filter((alarm) => alarm.key === 'digest:weekly-review').map((alarm) => alarm.fireAtMs)).toEqual([next['digest:weekly-review']]);

        vi.setSystemTime(new Date(dueAtMs + 10 * 60 * 1000));
        await useTaskStore.getState().updateSettings({ dailyDigestMorningTime: '10:35' });
        const moved = value(await host.planReminderAlarms({ storedAlarms: restart.alarms, storedState: restart.state, permissionGranted: true, remake: 'all', ...ledger }));
        expect(moved.schedule.find((alarm) => alarm.key === 'digest:morning')).toMatchObject({ fireAtMs: Date.parse('2026-09-29T10:35:00.000Z'), replacing: 'expired' });
        await useTaskStore.getState().updateSettings({ dailyDigestMorningEnabled: false, weeklyReviewEnabled: false });
        const off = value(await host.planReminderAlarms({ storedAlarms: restart.alarms, storedState: restart.state, permissionGranted: true, remake: 'all', ...ledger }));
        expect(off.schedule).toEqual([]);
        expect(off.cancel).toEqual(repeating.map((alarm) => ({ key: alarm.key, id: alarm.id, reason: 'withdrawn' })));
    });

    it('makes no Android digest that was turned on after its time today', async () => {
        freezeClock();
        vi.setSystemTime(new Date('2026-09-28T10:40:00.000Z'));
        await seed({ ...SETTINGS, dailyDigestMorningTime: '10:30' }, []);
        const host = await openHost('android');
        const first = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true, fired: [], shown: [] }));
        const restart = value(await host.planReminderAlarms({ storedAlarms: first.alarms, storedState: first.state, permissionGranted: true, remake: 'all', fired: [], shown: [] }));
        for (const plan of [first, restart]) {
            expect(plan.schedule.find((alarm) => alarm.key === 'digest:morning')?.fireAtMs).toBe(Date.parse('2026-09-29T10:30:00.000Z'));
        }
    });

    it('moves a past iOS digest to its next time at a restart and holds no delivery time for it', async () => {
        freezeClock();
        await seed({ ...SETTINGS, dailyDigestMorningTime: '10:30' }, []);
        const host = await openHost('ios');
        const dueAtMs = Date.parse('2026-09-28T10:30:00.000Z');
        const first = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true, fired: [], shown: [] }));
        const morning = first.schedule.find((alarm) => alarm.key === 'digest:morning')!;
        expect(morning.fireAtMs).toBe(dueAtMs);
        vi.setSystemTime(new Date(dueAtMs + 10 * 60 * 1000));
        const restart = value(await host.planReminderAlarms({ storedAlarms: first.alarms, storedState: first.state, permissionGranted: true, remake: 'all', fired: [], shown: [] }));
        expect(restart.schedule.find((alarm) => alarm.key === 'digest:morning')).toEqual({ ...morning, fireAtMs: dueAtMs + 24 * 60 * 60 * 1000, replacing: 'expired' });
        expect(JSON.parse(restart.alarms)['digest:morning']).toEqual({ id: morning.id, signature: JSON.parse(first.alarms)['digest:morning'].signature });
    });

    it('expires an Android alarm that never fired a day after its time, and an iOS one at once', async () => {
        freezeClock();
        await seed();
        for (const platform of ['android', 'ios'] as const) {
            vi.setSystemTime(new Date(NOW));
            const host = await openHost(platform);
            const first = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true, fired: [], shown: [] }));
            const rent = first.schedule.find((alarm) => alarm.key === 'task:t-rent')!;
            vi.setSystemTime(new Date(platform === 'android' ? '2026-09-29T11:00:01.000Z' : '2026-09-28T11:00:05.000Z'));
            for (const remake of [{}, { remake: 'all' as const }]) {
                const later = value(await host.planReminderAlarms({ storedAlarms: first.alarms, storedState: first.state, permissionGranted: true, fired: [], shown: [], ...remake }));
                expect(later.cancel).toContainEqual({ key: rent.key, id: rent.id, reason: 'expired' });
                expect(later.schedule.filter((alarm) => alarm.key === rent.key)).toEqual([]);
            }
        }
    });

    it('remembers a reminder that fired after its alarm expires, and withdraws what it delivered when its task is done later', async () => {
        freezeClock();
        await seed();
        const host = await openHost();
        const first = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true }));
        const rentId = first.schedule.find((alarm) => alarm.key === 'task:t-rent')!.id;
        expect(first.state).toBe('{}');

        vi.setSystemTime(new Date('2026-09-28T11:00:05.000Z'));
        const topUp = value(await host.planReminderAlarms({ storedAlarms: first.alarms, permissionGranted: true, storedState: first.state }));
        expect(topUp.cancel).toEqual(expect.arrayContaining([{ key: 'task:t-rent', id: rentId, reason: 'expired' }]));
        expect(JSON.parse(topUp.state)['task:t-rent']).toMatchObject({ kind: 'delivered', id: rentId, firedAtMs: Date.parse('2026-09-28T11:00:00.000Z') });

        vi.setSystemTime(new Date('2026-09-28T12:00:05.000Z'));
        const later = value(await host.planReminderAlarms({ storedAlarms: topUp.alarms, permissionGranted: true, storedState: topUp.state }));
        expect(later.cancel.filter((entry) => entry.key === 'task:t-rent')).toEqual([]);
        expect(JSON.parse(later.state)['task:t-rent']).toMatchObject({ id: rentId });

        await useTaskStore.getState().updateTask('t-rent', { status: 'done' });
        await flushPendingSave();
        const done = value(await host.planReminderAlarms({ storedAlarms: later.alarms, permissionGranted: true, storedState: later.state }));
        expect(done.cancel).toEqual(expect.arrayContaining([{ key: 'task:t-rent', id: rentId, reason: 'withdrawn' }]));
        expect(JSON.parse(done.state)['task:t-rent']).toBeUndefined();

        vi.setSystemTime(new Date('2026-10-29T12:00:00.000Z'));
        expect(JSON.parse(value(await host.planReminderAlarms({ storedAlarms: later.alarms, permissionGranted: true, storedState: later.state })).state)['task:t-rent'])
            .toBeUndefined();
    });

    it('withdraws every delivered reminder it remembers when reminders go off or the permission is revoked, and never reuses its id', async () => {
        freezeClock();
        await seed();
        const host = await openHost();
        const first = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true }));
        const rent = first.schedule.find((alarm) => alarm.key === 'task:t-rent')!;
        const signature = JSON.parse(first.alarms)['task:t-rent'].signature.replace(/^native:/, '');

        const state = JSON.stringify({ 'task:t-rent': { kind: 'delivered', id: rent.id, signature, firedAtMs: rent.fireAtMs } });
        const fresh = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true, storedState: state }));
        expect(fresh.schedule.find((alarm) => alarm.key === 'task:t-rent')!.id).not.toBe(rent.id);
        expect(fresh.cancel).toEqual([]);
        expect(value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: false, storedState: state })))
            .toMatchObject({ cancel: [{ key: 'task:t-rent', id: rent.id, reason: 'withdrawn' }], state: '{}' });
        await useTaskStore.getState().updateSettings({ notificationsEnabled: false, dailyDigestMorningEnabled: false, weeklyReviewEnabled: false });
        expect(value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true, storedState: state })))
            .toMatchObject({ mode: 'inactive', cancel: [{ key: 'task:t-rent', id: rent.id, reason: 'withdrawn' }], state: '{}' });
        expect(value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true, storedState: '{not json' }))).toMatchObject({ state: '{}' });
    });

    it('makes a repeating alarm that fired again at its next time, by core\'s schedule, or cancels it when it was turned off', async () => {
        freezeClock();
        await seed();
        const host = await openHost();
        const first = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true }));
        const morning = first.schedule.find((alarm) => alarm.key === 'digest:morning')!;
        expect(morning.repeat).toBe('daily');

        vi.setSystemTime(new Date(morning.fireAtMs + 2_000));
        expect(value(await host.planReminderAlarms({ storedAlarms: first.alarms, permissionGranted: true })).schedule).toEqual([]);
        const fired = value(await host.planReminderAlarms({ storedAlarms: first.alarms, permissionGranted: true, remake: ['digest:morning', 'digest:gone'] }));
        expect(fired.schedule).toEqual([{ ...morning, fireAtMs: morning.fireAtMs + 24 * 60 * 60 * 1000, replacing: 'expired' }]);
        expect(fired.cancel.map((entry) => entry.key)).not.toContain('digest:morning');
        await useTaskStore.getState().updateSettings({ dailyDigestMorningEnabled: false });
        const off = value(await host.planReminderAlarms({ storedAlarms: first.alarms, permissionGranted: true, remake: ['digest:morning'] }));
        expect(off.schedule.map((alarm) => alarm.key)).not.toContain('digest:morning');
        expect(off.cancel).toContainEqual({ key: 'digest:morning', id: morning.id, reason: 'withdrawn' });
        expect(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true, remake: [7] as never })).toMatchObject(invalid);
    });

    it('keeps an alarm\'s id when it changes, and gives a new key an id no held alarm has', async () => {
        freezeClock();
        await seed();
        const host = await openHost();
        const first = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true }));
        await useTaskStore.getState().updateTask('t-rent', { dueDate: '2026-09-28T11:30:00.000Z' });
        await useTaskStore.getState().updateTask('t-date-only', { dueDate: '2026-09-28T14:00:00.000Z' });
        const next = value(await host.planReminderAlarms({ storedAlarms: first.alarms, permissionGranted: true }));
        expect(next.schedule.map((alarm) => alarm.key)).toEqual(['task:t-rent', 'task:t-date-only']);

        expect(next.schedule.map((alarm) => alarm.replacing)).toEqual(['withdrawn', null]);
        expect(next.schedule[0].id).toBe(first.schedule.find((alarm) => alarm.key === 'task:t-rent')!.id);
        expect(first.schedule.map((alarm) => alarm.id)).not.toContain(next.schedule[1].id);
        expect(next.cancel).toEqual([]);
    });

    it('cancels every alarm without permission or with every reminder off, and starts over from an unreadable map', async () => {
        freezeClock();
        await seed();
        const host = await openHost();
        const first = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true }));
        const everyAlarm = first.schedule.map(({ key, id }) => ({ key, id, reason: 'withdrawn' }));
        expect(value(await host.planReminderAlarms({ storedAlarms: first.alarms, permissionGranted: false })))
            .toEqual({ mode: 'revoked', cancel: everyAlarm, schedule: [], writeAhead: null, alarms: '{}', state: '{}', topUpDelayMs: null, clearDelivered: true });
        await useTaskStore.getState().updateSettings({ notificationsEnabled: false, dailyDigestMorningEnabled: false, weeklyReviewEnabled: false });
        expect(value(await host.planReminderAlarms({ storedAlarms: first.alarms, permissionGranted: true })))
            .toMatchObject({ mode: 'inactive', cancel: everyAlarm, schedule: [], alarms: '{}', clearDelivered: false });
        expect(value(await host.planReminderAlarms({ storedAlarms: '{not json', permissionGranted: true }))).toMatchObject({ cancel: [], alarms: '{}' });
        expect(await host.planReminderAlarms({ storedAlarms: 7 as never, permissionGranted: true })).toMatchObject(invalid);
    });

    it('is not ready before the store is loaded', async () => {
        const host = createNativeHostContract();
        expect(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true })).toMatchObject({ ok: false, error: { code: 'NOT_READY' } });
        expect(await host.completeReminderTask({ requestId: generateUUID(), taskId: 't-rent' })).toMatchObject({ ok: false, error: { code: 'NOT_READY' } });
        expect(await host.snoozeReminder({ requestId: generateUUID(), requestedAt: Date.parse(NOW), details: { title: 'Pay rent', snooze_interval: 10 } }))
            .toMatchObject({ ok: false, error: { code: 'NOT_READY' } });
    });

    it('completes a recurring task once from Done: an exact retry and a replay after a restart make no second next instance', async () => {
        freezeClock();
        await seed();
        const host = await openHost();
        const input = { requestId: generateUUID(), taskId: 't-standup' };
        const [first, second] = await Promise.all([host.completeReminderTask(input), host.completeReminderTask(input)]);
        expect(first).toEqual({ ok: true, value: { changed: true, outcome: 'completed' } });
        expect(second).toEqual(first);
        expect(updates).toEqual([['t-standup', { status: 'done', isFocusedToday: false }]]);
        expect(useTaskStore.getState()._tasksById.get('t-standup')).toMatchObject({ status: 'done' });
        expect(openFollowUps('t-standup')).toHaveLength(1);
        const tasksAfter = useTaskStore.getState()._allTasks.map((entry) => [entry.id, entry.rev]);
        expect(await host.completeReminderTask({ ...input, taskId: 't-rent' })).toMatchObject(invalid);

        const restarted = await openHost();
        expect(await restarted.completeReminderTask(input)).toEqual({ ok: true, value: { changed: false, outcome: 'not-actionable' } });
        expect(updates).toHaveLength(1);
        expect(openFollowUps('t-standup')).toHaveLength(1);
        expect(useTaskStore.getState()._allTasks.map((entry) => [entry.id, entry.rev])).toEqual(tasksAfter);
    });

    it('strict Complete commits a recurring task once and probes or retries its original outcome', async () => {
        freezeClock(); await seed(); const host = await openHost('ios');
        const input = { requestId: generateUUID(), taskId: 't-standup' };
        const first = { ok: true, value: { changed: true, outcome: 'completed' } };
        expect(await host.commitReminderCompletion(input)).toEqual(first);
        expect(host.probeReminderCompletionOutcome(input)).toEqual(first);
        expect(await host.retryReminderCompletion(input)).toEqual(first);
        expect(updates).toEqual([['t-standup', { status: 'done', isFocusedToday: false }]]);
        expect(openFollowUps('t-standup')).toHaveLength(1);
    });

    it('strict unknown Complete probe and retry neither write nor save or reserve the UUID', async () => {
        freezeClock(); await seed(); const host = await openHost('ios');
        const input = { requestId: generateUUID(), taskId: 't-standup' };
        expect(host.probeReminderCompletionOutcome(input)).toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } });
        expect(await host.retryReminderCompletion(input)).toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } });
        expect(updates).toEqual([]); expect(saveData).not.toHaveBeenCalled(); expect(openFollowUps('t-standup')).toHaveLength(0);
        expect(await host.commitReminderCompletion({ ...input, taskId: 't-rent' }))
            .toEqual({ ok: true, value: { changed: true, outcome: 'completed' } });
    });

    it('strict Complete retries only its failed save and keeps the original recurrence outcome', async () => {
        freezeClock(); await seed(); const host = await openHost('ios');
        const input = { requestId: generateUUID(), taskId: 't-standup' };
        saveData.mockRejectedValue(new Error('disk unavailable'));
        expect(await host.commitReminderCompletion(input)).toMatchObject({ ok: false, error: { code: 'SAVE_FAILED' } });
        expect(host.probeReminderCompletionOutcome(input)).toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } });
        saveData.mockResolvedValue(undefined);
        expect(await host.retryReminderCompletion(input)).toEqual({ ok: true, value: { changed: true, outcome: 'completed' } });
        expect(updates).toEqual([['t-standup', { status: 'done', isFocusedToday: false }]]);
        expect(openFollowUps('t-standup')).toHaveLength(1);
    });

    it('strict Complete joins an in-flight completion without another writer', async () => {
        freezeClock(); await seed(); const host = await openHost('ios');
        const input = { requestId: generateUUID(), taskId: 't-standup' };
        let entered!: () => void, release!: () => void;
        const started = new Promise<void>((resolve) => { entered = resolve; });
        const gate = new Promise<void>((resolve) => { release = resolve; });
        saveData.mockImplementationOnce(async () => { entered(); await gate; });
        const committing = host.commitReminderCompletion(input); await started;
        const retrying = host.retryReminderCompletion(input); release();
        const first = await committing;
        expect(first).toEqual({ ok: true, value: { changed: true, outcome: 'completed' } });
        expect(await retrying).toEqual(first); expect(updates).toHaveLength(1); expect(openFollowUps('t-standup')).toHaveLength(1);
    });

    it('strict Complete checks closed requests and UTF16 bounds without changing legacy Android acceptance', async () => {
        freezeClock(); await seed(); const host = await openHost('ios');
        const input = { requestId: 'abcdefab-cdef-4abc-8abc-abcdefabcdef', taskId: 't-rent' };
        for (const bad of [null, [], {}, { ...input, extra: true }, { ...input, requestId: input.requestId.toUpperCase() },
            { ...input, requestId: 'not-a-uuid' }, { ...input, taskId: '' }, { ...input, taskId: 'x'.repeat(501) },
            { ...input, taskId: '😀'.repeat(251) }, { ...input, taskId: 42 }]) {
            expect(await host.commitReminderCompletion(bad)).toMatchObject(invalid);
            expect(host.probeReminderCompletionOutcome(bad)).toMatchObject(invalid);
            expect(await host.retryReminderCompletion(bad)).toMatchObject(invalid);
        }
        expect(updates).toEqual([]); expect(saveData).not.toHaveBeenCalled();
        for (const taskId of ['x'.repeat(500), '😀'.repeat(250), '  exact task ID  ']) {
            expect(await host.commitReminderCompletion({ requestId: generateUUID(), taskId }))
                .toEqual({ ok: true, value: { changed: false, outcome: 'task-not-found' } });
        }
        expect(await host.completeReminderTask({ ...input, requestId: input.requestId.toUpperCase(), extra: true } as never))
            .toEqual({ ok: true, value: { changed: true, outcome: 'completed' } });
    });

    it('strict Complete rejects a UUID owned by another task or command without writing', async () => {
        freezeClock(); await seed(); const host = await openHost('ios');
        const input = { requestId: generateUUID(), taskId: 't-rent' };
        expect(await host.commitReminderCompletion(input)).toMatchObject({ ok: true });
        const changed = { ...input, taskId: 't-standup' };
        expect(await host.commitReminderCompletion(changed)).toMatchObject(invalid);
        expect(host.probeReminderCompletionOutcome(changed)).toMatchObject(invalid);
        expect(await host.retryReminderCompletion(changed)).toMatchObject(invalid);
        const snooze = { requestId: input.requestId, requestedAt: Date.parse(NOW), details: { title: 'Private', snooze_interval: 10 } };
        expect(await host.snoozeReminder(snooze)).toMatchObject(invalid);
        expect(updates).toHaveLength(1); expect(openFollowUps('t-standup')).toHaveLength(0);
    });

    it('finishes a Done whose save failed on retry, without a second write', async () => {
        freezeClock();
        await seed();
        const host = await openHost();
        const input = { requestId: generateUUID(), taskId: 't-standup' };
        saveData.mockRejectedValue(new Error('disk unavailable'));
        expect(await host.completeReminderTask(input)).toMatchObject({ ok: false, error: { code: 'SAVE_FAILED' } });
        saveData.mockResolvedValue(undefined);
        expect(await host.completeReminderTask(input)).toEqual({ ok: true, value: { changed: true, outcome: 'completed' } });
        expect(updates).toHaveLength(1);
        expect(openFollowUps('t-standup')).toHaveLength(1);
    });

    it('leaves a missing, deleted or finished task alone', async () => {

        freezeClock();
        await seed();
        const host = await openHost();
        const done = (taskId: string) => host.completeReminderTask({ requestId: generateUUID(), taskId });
        expect(await done('t-missing')).toEqual({ ok: true, value: { changed: false, outcome: 'task-not-found' } });
        expect(await done('t-deleted')).toEqual({ ok: true, value: { changed: false, outcome: 'task-deleted' } });
        expect(await done('t-done')).toEqual({ ok: true, value: { changed: false, outcome: 'not-actionable' } });
        expect(await host.completeReminderTask({ requestId: 'not-a-uuid', taskId: 't-rent' })).toMatchObject(invalid);
        expect(await host.completeReminderTask({ requestId: generateUUID(), taskId: '' })).toMatchObject(invalid);
        expect(updates).toEqual([]);
    });

    it('snoozes as the same alarm again ten minutes after the tap, and a replay after a restart returns that same alarm', async () => {
        freezeClock();
        await seed();
        const host = await openHost();
        const fired = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true })).schedule.find((alarm) => alarm.key === 'task:t-rent')!;
        const input = { requestId: generateUUID(), requestedAt: Date.parse('2026-09-28T11:00:42.500Z'), details: fired.details };
        const snoozed = value(await host.snoozeReminder(input));
        expect(snoozed).toEqual({
            key: `snooze:${input.requestId.toLowerCase()}`,
            id: snoozed.id,
            fireAtMs: Date.parse('2026-09-28T11:10:42.000Z'),
            repeat: 'once',
            details: { ...fired.details, schedule_type: 'once' },
            replacing: null,
        });
        expect(snoozed.id).toBeGreaterThanOrEqual(2 ** 30);
        expect(value(await (await openHost()).snoozeReminder(input))).toEqual(snoozed);
        const digest = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true })).schedule.find((alarm) => alarm.key === 'digest:morning')!;
        expect(await host.snoozeReminder({ ...input, requestId: generateUUID(), details: digest.details })).toMatchObject(invalid);
        expect(await host.snoozeReminder({ ...input, requestId: 'x' })).toMatchObject(invalid);
    });

    it.each([
        { platform: 'android', policy: 'skip' }, { platform: 'ios', policy: 'skip' },
        { platform: 'android', policy: 'inherit' }, { platform: 'ios', policy: 'inherit' },
        { platform: 'android', policy: 'due' }, { platform: 'ios', policy: 'start' },
    ] as const)('withdraws and refuses date Snoozes under $policy policy on $platform, preserving review Snoozes', async ({ platform, policy }) => {
        freezeClock();
        await seed({ taskReminderDefault: 'send' }, [task({ id: 'snoozed', reminderPolicy: 'inherit', dueDate: '2026-09-28T11:00:00.000Z' })]);
        const host = await openHost(platform);
        const fired = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true })).schedule[0];
        const snoozes = [];
        for (const kind of [undefined, 'task-start', 'task-due', 'task-due-advance', 'task-start-advance', 'task-reminder', 'task-review']) {
            const data = { ...(fired.details.data as Record<string, string>) };
            if (kind) data.kind = kind;
            else delete data.kind;
            if (kind === 'task-start-advance') data.alarmKey = 'task:snoozed:sa15:1790593200000';
            const alarm = value(await host.snoozeReminder({ requestId: generateUUID(), requestedAt: Date.now(), details: { ...fired.details, data } }));
            const made = value(await host.planReminderSnooze({ storedState: null, alarm, permissionGranted: true }));
            expect(made.schedule).toEqual([alarm]);
            snoozes.push({ kind, alarm, made });
        }
        if (policy !== 'inherit') await useTaskStore.getState().updateTask('snoozed', { reminderPolicy: policy });
        else await useTaskStore.getState().updateSettings({ taskReminderDefault: 'skip' });
        for (const { kind, alarm, made } of snoozes) {
            const rebuilt = value(await host.planReminderAlarms({ storedAlarms: null, storedState: made.state, permissionGranted: true, remake: 'all' }));
            const fresh = value(await host.planReminderSnooze({ storedState: null, alarm, permissionGranted: true }));
            const replay = value(await host.planReminderSnooze({ storedState: made.stateAhead, alarm, permissionGranted: true }));
            if (kind === 'task-review') {
                expect(rebuilt.cancel).toEqual([]);
                expect(rebuilt.schedule.filter(item => item.key.startsWith('snooze:'))).toEqual([alarm]);
                expect(fresh.schedule).toEqual([alarm]);
                expect(replay.schedule).toEqual([alarm]);
            } else {
                expect(rebuilt.cancel).toEqual([{ key: alarm.key, id: alarm.id, reason: 'withdrawn' }]);
                expect(rebuilt.schedule.filter(item => item.key.startsWith('snooze:'))).toEqual([]);
                expect(JSON.parse(rebuilt.state)[alarm.key]).toBeUndefined();
                expect(fresh).toEqual({ schedule: [], stateAhead: null, state: null });
                expect(replay).toEqual({ schedule: [], stateAhead: null, state: null });
            }
        }
    });

    it.each(['start', 'due'] as const)('withdraws selected %s Snoozes when device reminders are disabled', async (reminderPolicy) => {
        for (const setting of ['notificationsEnabled', reminderPolicy === 'start' ? 'startDateNotificationsEnabled' : 'dueDateNotificationsEnabled']) {
            freezeClock();
            await seed({}, [task({ id: 'selective-snooze', reminderPolicy, startTime: '2026-09-28T11:00:00.000Z', dueDate: '2026-09-28T12:00:00.000Z' })]);
            const host = await openHost();
            const fired = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true })).schedule[0];
            const alarm = value(await host.snoozeReminder({ requestId: generateUUID(), requestedAt: Date.now(), details: fired.details }));
            const made = value(await host.planReminderSnooze({ storedState: null, alarm, permissionGranted: true }));
            expect(made.schedule).toEqual([alarm]);
            await useTaskStore.getState().updateSettings({ [setting]: false });
            expect(value(await host.planReminderSnooze({ storedState: null, alarm, permissionGranted: true })).schedule).toEqual([]);
            const rebuilt = value(await host.planReminderAlarms({ storedAlarms: null, storedState: made.state, permissionGranted: true, remake: 'all' }));
            expect(rebuilt.schedule).toEqual([]);
            expect(rebuilt.cancel).toContainEqual({ key: alarm.key, id: alarm.id, reason: 'withdrawn' });
        }
    });

    it('keeps each Snooze it made: armed once across retries and restarts, made again after a reboot, withdrawn with its task', async () => {
        freezeClock();
        await seed();
        const host = await openHost();
        const first = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true }));
        const fired = first.schedule.find((alarm) => alarm.key === 'task:t-rent')!;
        vi.setSystemTime(new Date('2026-09-28T11:00:42.000Z'));
        const snooze = value(await host.snoozeReminder({ requestId: generateUUID(), requestedAt: Date.now(), details: fired.details }));

        const made = value(await host.planReminderSnooze({ storedState: first.state, alarm: snooze, permissionGranted: true }));
        expect(made.schedule).toEqual([snooze]);
        expect(JSON.parse(made.stateAhead!)[snooze.key]).toMatchObject({ kind: 'snooze', id: snooze.id, fireAtMs: snooze.fireAtMs, armed: false });
        expect(JSON.parse(made.state!)[snooze.key]).toMatchObject({ armed: true });

        vi.setSystemTime(new Date('2026-09-28T11:11:00.000Z'));
        expect(value(await (await openHost()).planReminderSnooze({ storedState: made.state, alarm: snooze, permissionGranted: true }))).toEqual({ schedule: [], stateAhead: null, state: null });
        expect(value(await host.planReminderSnooze({ storedState: made.stateAhead, alarm: snooze, permissionGranted: true })).schedule).toEqual([snooze]);

        const stopped = value(await host.planReminderAlarms({ storedAlarms: first.alarms, permissionGranted: true, storedState: made.stateAhead }));
        expect(stopped.schedule.filter((alarm) => alarm.key === snooze.key)).toEqual([snooze]);
        expect(JSON.parse(stopped.state)[snooze.key]).toMatchObject({ armed: true });

        vi.setSystemTime(new Date('2026-09-28T11:05:00.000Z'));
        const plain = value(await host.planReminderAlarms({ storedAlarms: first.alarms, permissionGranted: true, storedState: made.state }));
        expect(plain.schedule.filter((alarm) => alarm.key === snooze.key)).toEqual([]);
        const rebuild = value(await host.planReminderAlarms({ storedAlarms: first.alarms, permissionGranted: true, storedState: made.state, remake: 'all' }));
        expect(rebuild.schedule.filter((alarm) => alarm.key === snooze.key)).toEqual([snooze]);
        vi.setSystemTime(new Date('2026-09-28T11:20:00.000Z'));
        const late = value(await host.planReminderAlarms({ storedAlarms: first.alarms, permissionGranted: true, storedState: made.state, remake: 'all' }));
        expect(late.schedule.filter((alarm) => alarm.key === snooze.key)).toEqual([]);
        expect(JSON.parse(late.state)[snooze.key]).toMatchObject({ armed: true });

        expect(value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: false, storedState: made.state })).cancel)
            .toEqual([{ key: snooze.key, id: snooze.id, reason: 'withdrawn' }]);
        await useTaskStore.getState().updateSettings({ notificationsEnabled: false, dailyDigestMorningEnabled: false, weeklyReviewEnabled: false });
        const off = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true, storedState: made.state }));
        expect(off.cancel).toEqual([]);
        expect(JSON.parse(off.state)[snooze.key]).toMatchObject({ armed: true });
        await useTaskStore.getState().updateTask('t-rent', { status: 'done' });
        await flushPendingSave();
        const done = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true, storedState: made.state }));
        expect(done.cancel).toEqual([{ key: snooze.key, id: snooze.id, reason: 'withdrawn' }]);
        expect(JSON.parse(done.state)[snooze.key]).toBeUndefined();
    });

    it('selectively remakes only a selected future armed Snooze with its exact original alarm', async () => {
        freezeClock();
        await seed({ notificationsEnabled: false, dailyDigestMorningEnabled: false, weeklyReviewEnabled: false });
        const host = await openHost('ios');
        const details = { title: 'Original Snooze', message: 'Original message', tag: 'task:t-rent', play_sound: true,
            snooze_interval: 10, data: { alarmKey: 'task:t-rent' }, schedule_type: 'once' };
        const selected = 'snooze:11111111-1111-4111-8111-111111111111';
        const unrelated = 'snooze:22222222-2222-4222-8222-222222222222';
        const storedState = JSON.stringify({
            [selected]: { kind: 'snooze', id: 1073741831, fireAtMs: Date.parse('2026-09-28T10:10:00.000Z'), details, armed: true },
            [unrelated]: { kind: 'snooze', id: 1073741832, fireAtMs: Date.parse('2026-09-28T10:20:00.000Z'), details, armed: true },
        });
        const result = value(await host.planReminderAlarms({ storedAlarms: null, storedState, permissionGranted: true,
            remake: [selected], fired: [], shown: [] }));
        expect(result.schedule).toEqual([{ key: selected, id: 1073741831, fireAtMs: Date.parse('2026-09-28T10:10:00.000Z'),
            details, repeat: 'once', replacing: null }]);
        expect(result.cancel).toEqual([]);
        expect(JSON.parse(result.state)).toEqual(JSON.parse(storedState));
        expect(result.writeAhead).toBeNull();
        expect(saveData).not.toHaveBeenCalled();
    });

    it.each([
        { name: 'equal deadline', offset: 0, armed: true, granted: true, done: false, delivered: false, scheduled: false, reason: null },
        { name: 'recent past', offset: -1, armed: true, granted: true, done: false, delivered: false, scheduled: false, reason: null },
        { name: 'too late', offset: -86_400_001, armed: true, granted: true, done: false, delivered: false, scheduled: false, reason: 'expired' },
        { name: 'already delivered', offset: 600_000, armed: true, granted: true, done: false, delivered: true, scheduled: false, reason: null },
        { name: 'owner done', offset: 600_000, armed: true, granted: true, done: true, delivered: false, scheduled: false, reason: 'withdrawn' },
        { name: 'permission revoked', offset: 600_000, armed: true, granted: false, done: false, delivered: false, scheduled: false, reason: 'withdrawn' },
        { name: 'unarmed recent past', offset: -60_000, armed: false, granted: true, done: false, delivered: false, scheduled: true, reason: null },
    ])('preserves $name precedence over selective Snooze remake', async ({ offset, armed, granted, done, delivered, scheduled, reason }) => {
        freezeClock();
        await seed({ notificationsEnabled: false }, [task({ id: 't-rent', status: done ? 'done' : 'next' })]);
        const host = await openHost('ios');
        const key = 'snooze:11111111-1111-4111-8111-111111111111', id = 1073741831;
        const fireAtMs = Date.parse(NOW) + offset;
        const details = { title: 'Snooze', message: 'Message', tag: 'task:t-rent', play_sound: true, data: { alarmKey: 'task:t-rent' } };
        const entry = { kind: 'snooze', id, fireAtMs, details, armed };
        const result = value(await host.planReminderAlarms({ storedAlarms: null, storedState: JSON.stringify({ [key]: entry }),
            permissionGranted: granted, remake: [key], fired: delivered ? [id] : [], shown: delivered ? [id] : [] }));
        expect(result.schedule).toEqual(scheduled ? [{ key, id, fireAtMs, details, repeat: 'once', replacing: null }] : []);
        expect(result.cancel).toEqual(reason ? [{ key, id, reason }] : []);
        expect(JSON.parse(result.state)[key]).toEqual(reason ? undefined : { ...entry, armed: true });
        expect(result.writeAhead).toBeNull();
        expect(saveData).not.toHaveBeenCalled();
    });

    it('never makes a replayed Snooze again once a plan withdrew it: no permission, or its task done', async () => {
        freezeClock();
        await seed();
        const host = await openHost();
        const fired = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true })).schedule.find((alarm) => alarm.key === 'task:t-rent')!;
        const snooze = value(await host.snoozeReminder({ requestId: generateUUID(), requestedAt: Date.now(), details: fired.details }));
        const made = value(await host.planReminderSnooze({ storedState: null, alarm: snooze, permissionGranted: true }));

        const revoked = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: false, storedState: made.state }));
        expect(revoked.cancel).toContainEqual({ key: snooze.key, id: snooze.id, reason: 'withdrawn' });
        expect(value(await host.planReminderSnooze({ storedState: revoked.state, alarm: snooze, permissionGranted: false })))
            .toEqual({ schedule: [], stateAhead: null, state: null });

        await useTaskStore.getState().updateTask('t-rent', { status: 'done' });
        await flushPendingSave();
        const done = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true, storedState: made.state }));
        expect(value(await host.planReminderSnooze({ storedState: done.state, alarm: snooze, permissionGranted: true })))
            .toEqual({ schedule: [], stateAhead: null, state: null });
    });

    it('never makes a Snooze that showed again, and makes one the phone missed while off once at boot within a day', async () => {
        freezeClock();
        await seed();
        const host = await openHost();
        const fired = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true })).schedule.find((alarm) => alarm.key === 'task:t-rent')!;
        vi.setSystemTime(new Date('2026-09-28T11:00:42.000Z'));
        const snooze = value(await host.snoozeReminder({ requestId: generateUUID(), requestedAt: Date.now(), details: fired.details }));
        const made = value(await host.planReminderSnooze({ storedState: null, alarm: snooze, permissionGranted: true }));

        vi.setSystemTime(new Date('2026-09-28T11:30:00.000Z'));
        const restart = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true, storedState: made.stateAhead, remake: 'all', fired: [snooze.id], shown: [snooze.id] }));
        expect(restart.schedule.map((alarm) => alarm.key)).not.toContain(snooze.key);
        expect(JSON.parse(restart.state)[snooze.key]).toMatchObject({ armed: true });
        const replay = value(await host.planReminderSnooze({ storedState: made.stateAhead, alarm: snooze, permissionGranted: true, fired: [snooze.id] }));
        expect(replay.schedule).toEqual([]);
        expect(JSON.parse(replay.state!)[snooze.key]).toMatchObject({ armed: true });


        const boot = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true, storedState: made.state, remake: 'all', fired: [], shown: [] }));
        expect(boot.schedule.filter((alarm) => alarm.key === snooze.key)).toEqual([snooze]);
        const plain = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true, storedState: made.state, fired: [], shown: [] }));
        expect(plain.schedule.filter((alarm) => alarm.key === snooze.key)).toEqual([]);
        vi.setSystemTime(new Date('2026-09-29T11:30:00.000Z'));
        const late = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true, storedState: made.state, remake: 'all', fired: [], shown: [] }));
        expect(late.schedule.filter((alarm) => alarm.key === snooze.key)).toEqual([]);
        expect(late.cancel).toContainEqual({ key: snooze.key, id: snooze.id, reason: 'expired' });

        const kept = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true, storedState: made.state, fired: [snooze.id], shown: [snooze.id] }));
        expect(JSON.parse(kept.state)[snooze.key]).toMatchObject({ armed: true });
        const gone = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true, storedState: made.state, fired: [snooze.id], shown: [] }));
        expect(JSON.parse(gone.state)[snooze.key]).toBeUndefined();
        expect(gone.cancel).toContainEqual({ key: snooze.key, id: snooze.id, reason: 'expired' });
    });

    it('remembers a delivered reminder while it is in the tray, past 30 days, and forgets it once it is gone', async () => {
        freezeClock();
        await seed();
        const host = await openHost();
        const first = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true }));
        const rentId = first.schedule.find((alarm) => alarm.key === 'task:t-rent')!.id;
        vi.setSystemTime(new Date('2026-09-28T11:00:05.000Z'));
        const topUp = value(await host.planReminderAlarms({ storedAlarms: first.alarms, permissionGranted: true, storedState: first.state, fired: [], shown: [rentId] }));
        expect(JSON.parse(topUp.state)['task:t-rent']).toMatchObject({ id: rentId });
        vi.setSystemTime(new Date('2026-11-28T11:00:05.000Z'));
        const shown = value(await host.planReminderAlarms({ storedAlarms: topUp.alarms, permissionGranted: true, storedState: topUp.state, fired: [], shown: [rentId] }));
        expect(JSON.parse(shown.state)['task:t-rent']).toMatchObject({ id: rentId });
        await useTaskStore.getState().updateTask('t-rent', { status: 'done' });
        await flushPendingSave();
        const done = value(await host.planReminderAlarms({ storedAlarms: topUp.alarms, permissionGranted: true, storedState: shown.state, fired: [], shown: [rentId] }));
        expect(done.cancel).toContainEqual({ key: 'task:t-rent', id: rentId, reason: 'withdrawn' });
        const dismissed = value(await host.planReminderAlarms({ storedAlarms: topUp.alarms, permissionGranted: true, storedState: topUp.state, fired: [], shown: [] }));
        expect(JSON.parse(dismissed.state)['task:t-rent']).toBeUndefined();
    });

    it('lets a Snooze that was never made expire a day after its time', async () => {
        freezeClock();
        await seed();
        const host = await openHost();
        const fired = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true })).schedule.find((alarm) => alarm.key === 'task:t-rent')!;
        const snooze = value(await host.snoozeReminder({ requestId: generateUUID(), requestedAt: Date.now(), details: fired.details }));
        const { stateAhead } = value(await host.planReminderSnooze({ storedState: null, alarm: snooze, permissionGranted: true }));
        vi.setSystemTime(new Date(snooze.fireAtMs + 25 * 60 * 60 * 1000));
        const plan = value(await host.planReminderAlarms({ storedAlarms: null, permissionGranted: true, storedState: stateAhead }));
        expect(plan.schedule.filter((alarm) => alarm.key === snooze.key)).toEqual([]);
        expect(plan.cancel).toEqual([{ key: snooze.key, id: snooze.id, reason: 'expired' }]);
        expect(plan.state).toBe('{}');
        expect(await host.planReminderSnooze({ storedState: null, alarm: { ...snooze, key: 'task:t-rent' }, permissionGranted: true })).toMatchObject(invalid);
    });

    it('routes a notification tap, the same way after a restart', async () => {
        freezeClock();
        await seed();
        const host = await openHost();
        const payloads = [
            { actionIdentifier: 'complete', taskId: 't-rent', notificationId: 'task:t-rent' },
            { actionIdentifier: 'snooze', taskId: 't-rent' },
            { kind: 'task-review', taskId: 't-review', notificationId: 'task:t-review' },
            { notificationId: 'digest:morning' },
            { projectId: 'p-1' },
        ];
        const routes = payloads.map((payload) => value(host.routeNotificationOpen(payload)));
        expect(routes).toEqual([
            { type: 'complete', taskId: 't-rent', actionKey: 'task:t-rent:t-rent:complete' },
            { type: 'none' },
            { type: 'review', openToken: 'task:t-review', taskId: 't-review' },
            { type: 'daily-review', openToken: 'digest:morning' },
            { type: 'project', projectId: 'p-1' },
        ]);
        const restarted = await openHost();
        expect(payloads.map((payload) => value(restarted.routeNotificationOpen(payload)))).toEqual(routes);
        expect(value(host.routeNotificationOpen({ taskId: 't-rent' }))).toEqual({ type: 'task', taskId: 't-rent', openToken: `notification:${Date.parse(NOW)}:1` });
        expect(host.routeNotificationOpen(null as never)).toMatchObject(invalid);
    });
});

describe('native host contract: reminders over SQLite, after process death', () => {
    const originalTz = process.env.TZ;
    let env: Awaited<ReturnType<typeof openSqliteHost>> | null = null;
    beforeAll(() => {
        process.env.TZ = 'UTC';
    });
    afterAll(() => {
        if (originalTz === undefined) delete process.env.TZ;
        else process.env.TZ = originalTz;
    });
    afterEach(async () => {
        vi.useRealTimers();
        await env?.close();
        env = null;
    });
    const later = async (change: () => Promise<unknown>) => {
        await change();
        await settleTaskReopenFollowUps();
        await flushPendingSave();
    };
    const standups = () => useTaskStore.getState()._allTasks.filter((entry) => entry.title === 'Standup' && !entry.deletedAt);

    it('answers a Done replayed after a restart from its first reply, even after the task was reopened: one next instance', async () => {
        env = await openSqliteHost({ tasks: TASKS });
        const input = { requestId: newRequestId(), taskId: 't-standup' };
        const first = await env.host.completeReminderTask(input);
        expect(first).toEqual({ ok: true, value: { changed: true, outcome: 'completed' } });
        const [next] = standups().filter((entry) => entry.id !== 't-standup');
        expect(next).toBeDefined();

        await later(() => useTaskStore.getState().updateTask(next.id, { title: 'Standup', description: 'Moved to the big room' }));
        await later(() => useTaskStore.getState().updateTask('t-standup', { status: 'next' }));
        expect(standups()).toHaveLength(2);

        const replay = await env.replay((host) => host.completeReminderTask(input));
        expect(replay.result).toEqual(first);
        expect(replay.wrote).toBe(false);
        expect(standups()).toHaveLength(2);
        expect(useTaskStore.getState()._tasksById.get('t-standup')?.status).toBe('next');
        expect(await env.receiptIds()).toEqual([input.requestId]);
    });

    it('strict Complete proves the original SQLite receipt after a later recurring task reopen and edit, which removes the untouched next instance (#1302)', async () => {
        env = await openSqliteHost({ tasks: TASKS }, undefined, { reminderPlatform: 'ios' });
        const input = { requestId: newRequestId(), taskId: 't-standup' };
        const first = await env.host.commitReminderCompletion(input);
        expect(first).toEqual({ ok: true, value: { changed: true, outcome: 'completed' } });
        await later(() => useTaskStore.getState().updateTask('t-standup', { status: 'next', description: 'Later edit' }));
        const before = await env.sql('SELECT * FROM tasks ORDER BY id');
        const replay = await env.replay(async (host) => host.probeReminderCompletionOutcome(input));
        expect(replay).toEqual({ result: first, wrote: false, receipts: false });
        expect(await env.host.retryReminderCompletion(input)).toEqual(first);
        expect(await env.host.commitReminderCompletion(input)).toEqual(first);
        expect(await env.sql('SELECT * FROM tasks ORDER BY id')).toEqual(before);
        expect(standups()).toHaveLength(1);
    });

    it.each([
        ['t-missing', 'task-not-found'], ['t-deleted', 'task-deleted'], ['t-done', 'not-actionable'],
    ])('strict Complete retains the SQLite %s no-op after the task becomes actionable', async (taskId, outcome) => {
        vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(NOW));
        env = await openSqliteHost({ tasks: TASKS }, undefined, { reminderPlatform: 'ios' });
        const input = { requestId: newRequestId(), taskId };
        const first = await env.host.commitReminderCompletion(input);
        expect(first).toEqual({ ok: true, value: { changed: false, outcome } });
        expect(await env.receiptIds()).toEqual([input.requestId]);
        if (taskId === 't-missing') {

            const adapter = getStorageAdapter(), data = await adapter.getData();
            await adapter.saveData({ ...data, tasks: [...data.tasks, task({ id: taskId })] });
            await useTaskStore.getState().fetchData({ throwOnError: true }); await flushPendingSave();
        }
        else if (taskId === 't-deleted') await later(() => useTaskStore.getState().restoreTask(taskId));
        else await later(() => useTaskStore.getState().updateTask(taskId, { status: 'next' }));
        expect(useTaskStore.getState()._tasksById.get(taskId)?.status).toBe('next');
        const before = await env.sql('SELECT * FROM tasks ORDER BY id');
        const replay = await env.replay(async (host) => host.probeReminderCompletionOutcome(input));
        expect(replay).toEqual({ result: first, wrote: false, receipts: false });
        expect(await env.host.retryReminderCompletion(input)).toEqual(first);
        expect(await env.host.commitReminderCompletion(input)).toEqual(first);
        expect(await env.sql('SELECT * FROM tasks ORDER BY id')).toEqual(before);
    });

    it('strict Complete warm SQLite save recovery does not repeat the recurrence writer', async () => {
        let failures = 0;
        env = await openSqliteHost({ tasks: TASKS }, (client) => ({ ...client, run: async (sql, params) => {
            if (sql === 'COMMIT' && failures > 0) { failures -= 1; throw new Error('injected Complete commit failure'); }
            await client.run(sql, params);
        } }), { reminderPlatform: 'ios' });
        const input = { requestId: newRequestId(), taskId: 't-standup' };
        failures = 20;
        expect(await env.host.commitReminderCompletion(input)).toMatchObject({ ok: false, error: { code: 'SAVE_FAILED' } });
        expect(env.host.probeReminderCompletionOutcome(input)).toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } });
        expect(await env.receiptIds()).toEqual([]); expect(standups()).toHaveLength(2);
        failures = 0;
        expect(await env.host.retryReminderCompletion(input)).toEqual({ ok: true, value: { changed: true, outcome: 'completed' } });
        expect(standups()).toHaveLength(2); expect(await env.receiptIds()).toEqual([input.requestId]);
        const replay = await env.replay(async (host) => host.probeReminderCompletionOutcome(input));
        expect(replay).toEqual({ result: { ok: true, value: { changed: true, outcome: 'completed' } }, wrote: false, receipts: false });
    });

    it('strict cold SQLite unknown probe and retry preserve an actionable task and create no receipt', async () => {
        env = await openSqliteHost({ tasks: TASKS }, undefined, { reminderPlatform: 'ios' });
        const input = { requestId: newRequestId(), taskId: 't-standup' };
        await env.restart(); const before = await env.sql('SELECT * FROM tasks ORDER BY id');
        expect(env.host.probeReminderCompletionOutcome(input)).toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } });
        expect(await env.host.retryReminderCompletion(input)).toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } });
        expect(await env.sql('SELECT * FROM tasks ORDER BY id')).toEqual(before);
        expect(await env.receiptIds()).toEqual([]); expect(standups()).toHaveLength(1);
    });

    it.each([null, [], {}, { changed: 1, outcome: 'completed' }, { changed: true, outcome: 'not-actionable' },
        { changed: false, outcome: 'completed' }, { changed: false, outcome: 'unknown' },
        { changed: true, outcome: 'completed', extra: true }])('strict Complete refuses malformed saved SQLite receipt %# before any writer', async (reply) => {
        env = await openSqliteHost({ tasks: TASKS }, undefined, { reminderPlatform: 'ios' });
        const input = { requestId: newRequestId(), taskId: 't-rent' };
        expect(await env.host.commitReminderCompletion(input)).toMatchObject({ ok: true });
        await later(() => useTaskStore.getState().updateTask('t-rent', { status: 'next' }));
        await env.client().run('UPDATE native_request_receipts SET reply = ? WHERE request_id = ?', [JSON.stringify(reply), input.requestId]);
        await env.restart(); const before = await env.sql('SELECT * FROM tasks ORDER BY id');
        expect(env.host.probeReminderCompletionOutcome(input)).toMatchObject(invalid);
        expect(await env.host.retryReminderCompletion(input)).toMatchObject(invalid);
        expect(await env.host.commitReminderCompletion(input)).toMatchObject(invalid);
        expect(await env.sql('SELECT * FROM tasks ORDER BY id')).toEqual(before);
        expect(await env.sql<{ reply: string }>('SELECT reply FROM native_request_receipts')).toEqual([{ reply: JSON.stringify(reply) }]);
    });

    it('keeps a Snooze\'s first reply on disk: a replay after a restart gets it, and its request ID stays its own', async () => {
        env = await openSqliteHost({ tasks: TASKS });
        const details = { title: 'Pay rent', message: 'Due date reminders', snooze_interval: 10, schedule_type: 'once', data: { taskId: 't-rent', alarmKey: 'task:t-rent' } };
        const input = { requestId: newRequestId(), requestedAt: Date.parse('2026-09-28T11:00:42.500Z'), details };
        const first = value(await env.host.snoozeReminder(input));
        expect(await env.receiptIds()).toEqual([input.requestId]);
        const replay = await env.replay((host) => host.snoozeReminder(input));
        expect(replay.result).toEqual({ ok: true, value: first });
        const reused = await env.host.snoozeReminder({ ...input, details: { ...details, title: 'Another reminder' } });
        expect(reused).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
    });

    it('strict Snooze proves its original SQLite receipt after later owner completion and process reopen', async () => {
        env = await openSqliteHost({ tasks: TASKS }, undefined, { reminderPlatform: 'ios' });
        const input = snoozeRequest(newRequestId()), first = await env.host.commitReminderSnooze(input);
        expect(first).toEqual(env.host.previewReminderSnooze(input));
        await later(() => useTaskStore.getState().updateTask('t-rent', { status: 'done', description: 'Later edit' }));
        const before = await env.sql('SELECT * FROM tasks ORDER BY id');
        expect(await env.replay(async (host) => host.probeReminderSnoozeOutcome(input))).toEqual({ result: first, wrote: false, receipts: false });
        expect(await env.host.retryReminderSnooze(input)).toEqual(first);
        expect(await env.host.commitReminderSnooze(input)).toEqual(first);
        expect(await env.sql('SELECT * FROM tasks ORDER BY id')).toEqual(before);
        expect(await env.receiptIds()).toEqual([input.requestId]);
    });

    it('strict Snooze cold unknown probe and retry leave SQLite and owner unchanged', async () => {
        env = await openSqliteHost({ tasks: TASKS }, undefined, { reminderPlatform: 'ios' });
        const input = snoozeRequest(newRequestId()); await env.restart();
        const before = await env.sql('SELECT * FROM tasks ORDER BY id');
        expect(env.host.probeReminderSnoozeOutcome(input)).toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } });
        expect(await env.host.retryReminderSnooze(input)).toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } });
        expect(await env.sql('SELECT * FROM tasks ORDER BY id')).toEqual(before); expect(await env.receiptIds()).toEqual([]);
    });

    it('strict Snooze warm retry joins the original in-flight SQLite receipt transaction', async () => {
        let hold = false, heldCommits = 0, entered!: () => void, release!: () => void;
        const started = new Promise<void>((resolve) => { entered = resolve; }), gate = new Promise<void>((resolve) => { release = resolve; });
        env = await openSqliteHost({ tasks: TASKS }, (client) => ({ ...client, run: async (sql, params) => {
            if (sql === 'COMMIT' && hold) { heldCommits += 1; entered(); await gate; }
            await client.run(sql, params);
        } }), { reminderPlatform: 'ios' });
        const input = snoozeRequest(newRequestId()), expected = env.host.previewReminderSnooze(input);
        hold = true; const committing = env.host.commitReminderSnooze(input); await started;
        const retrying = env.host.retryReminderSnooze(input); release();
        expect(await committing).toEqual(expected); expect(await retrying).toEqual(expected);
        expect(heldCommits).toBe(1); expect(await env.receiptIds()).toEqual([input.requestId]);
    });

    it('strict Snooze warm SQLite uncertainty finishes only its owed original receipt save', async () => {
        let failures = 0;
        env = await openSqliteHost({ tasks: TASKS }, (client) => ({ ...client, run: async (sql, params) => {
            if (sql === 'COMMIT' && failures > 0) { failures -= 1; throw new Error('injected Snooze commit failure'); }
            await client.run(sql, params);
        } }), { reminderPlatform: 'ios' });
        const input = snoozeRequest(newRequestId()), expected = env.host.previewReminderSnooze(input);
        failures = 20;
        expect(await env.host.commitReminderSnooze(input)).toMatchObject({ ok: false, error: { code: 'SAVE_FAILED' } });
        expect(env.host.probeReminderSnoozeOutcome(input)).toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } });
        expect(await env.receiptIds()).toEqual([]);
        failures = 0;
        expect(await env.host.retryReminderSnooze(input)).toEqual(expected);
        expect(await env.receiptIds()).toEqual([input.requestId]);
        expect(await env.replay(async (host) => host.probeReminderSnoozeOutcome(input))).toEqual({ result: expected, wrote: false, receipts: false });
    });

    it.each(['probeReminderSnoozeOutcome', 'retryReminderSnooze', 'commitReminderSnooze'] as const)('strict Snooze %s refuses nonfinite saved SQLite details that stringify as the valid request null', async (method) => {
        const writes: string[] = []; let tracking = false;
        env = await openSqliteHost({ tasks: TASKS }, (client) => ({ ...client, run: async (sql, params) => {
            if (tracking && /^(INSERT|UPDATE|DELETE)\b/i.test(sql.trimStart())) writes.push(sql);
            await client.run(sql, params);
        } }), { reminderPlatform: 'ios' });
        const original = snoozeRequest(newRequestId()), input = { ...original, details: { ...original.details, extra: null } };
        const alarm = value(await env.host.commitReminderSnooze(input));
        const reply = JSON.stringify(alarm).replace('"extra":null', '"extra":1e309');
        expect(JSON.parse(reply).details.extra).toBe(Infinity);
        expect(JSON.stringify(JSON.parse(reply))).toBe(JSON.stringify(alarm));
        await env.client().run('UPDATE native_request_receipts SET reply = ? WHERE request_id = ?', [reply, input.requestId]);
        await env.restart(); const before = await env.sql('SELECT * FROM tasks ORDER BY id'); tracking = true;
        expect(await env.host[method](input)).toMatchObject(invalid);
        expect(writes).toEqual([]);
        expect(await env.sql('SELECT * FROM tasks ORDER BY id')).toEqual(before);
        expect(await env.sql<{ request_id: string; reply: string }>('SELECT request_id, reply FROM native_request_receipts'))
            .toEqual([{ request_id: input.requestId, reply }]);
    });

    it.each(['null', 'array', 'id', 'time', 'details', 'key', 'repeat', 'replacing', 'extra'])('strict Snooze refuses malformed saved SQLite %s result without a new writer', async (kind) => {
        env = await openSqliteHost({ tasks: TASKS }, undefined, { reminderPlatform: 'ios' });
        const input = snoozeRequest(newRequestId()), alarm = value(await env.host.commitReminderSnooze(input));
        const replies: Record<string, unknown> = { null: null, array: [], id: { ...alarm, id: alarm.id + 1 },
            time: { ...alarm, fireAtMs: alarm.fireAtMs + 60_000 }, details: { ...alarm, details: { ...alarm.details, title: 'Changed' } },
            key: { ...alarm, key: 'snooze:00000000-0000-0000-0000-000000000000' }, repeat: { ...alarm, repeat: 'daily' },
            replacing: { ...alarm, replacing: 'expired' }, extra: { ...alarm, extra: true } };
        const reply = JSON.stringify(replies[kind]);
        await env.client().run('UPDATE native_request_receipts SET reply = ? WHERE request_id = ?', [reply, input.requestId]);
        await env.restart(); const before = await env.sql('SELECT * FROM tasks ORDER BY id');
        expect(env.host.probeReminderSnoozeOutcome(input)).toMatchObject(invalid);
        expect(await env.host.retryReminderSnooze(input)).toMatchObject(invalid);
        expect(await env.host.commitReminderSnooze(input)).toMatchObject(invalid);
        expect(await env.sql('SELECT * FROM tasks ORDER BY id')).toEqual(before);
        expect(await env.sql<{ reply: string }>('SELECT reply FROM native_request_receipts')).toEqual([{ reply }]);
    });
});
