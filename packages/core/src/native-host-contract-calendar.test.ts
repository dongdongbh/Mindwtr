import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createCalendarRecorder, loadCalendarViewsFixture, seedCalendarStore, type CalendarScenario } from './calendar-view-model.replay';
import {
    createCalendarLocaleDates,
    formatCalendarMonthTitle,
    formatCalendarWeekTitle,
    getCalendarDayNames,
    getCalendarLocale,
    getCalendarWeekDays,
    getCalendarDayLists,
    getCalendarMonthCell,
    getCalendarPlanningTasks,
    getCalendarRangeTasks,
    getCalendarSchedulableTasks,
    getCalendarScheduleSections,
    getCalendarDayItems,
    getCalendarVisibleRange,
    getCalendarWeekAllDayItems,
    getCalendarWeekStart,
    indexCalendarCompletedTasks,
    indexCalendarDeadlineTasks,
    indexCalendarEvents,
    indexCalendarScheduledTasks,
} from './calendar-view-model';
import { createDateFormatter, getWeekStartsOnIndex } from './date';
import { createNativeHostContract, sortAreasForDisplay } from './native-host-contract';
import type { NativeCalendarEntry, NativeCalendarFeed, NativeCalendarView } from './native-host-contract-calendar';
import { isTaskVisibleInArea, resolveAreaFilterSelection } from './area-filter';
import { requestRowId, taskRevisionOf, setNativeReplayTokens } from './native-request-receipts';
import { replayAfterRestart } from './screen-parity.replay';
import { flushPendingSave, resetForTests, setStorageAdapter, useTaskStore } from './store';
import { noopStorage } from './storage';
import { generateUUID } from './uuid';


const expansion = vi.hoisted(() => ({ calls: 0 }));
vi.mock('./recurrence', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./recurrence')>();
    return {
        ...actual,
        expandCalendarRecurringTaskSetInRange: (...args: Parameters<typeof actual.expandCalendarRecurringTaskSetInRange>) => {
            expansion.calls += 1;
            return actual.expandCalendarRecurringTaskSetInRange(...args);
        },
    };
});

const fixture = loadCalendarViewsFixture();
const scenario = (settings = 'month', extra: Partial<CalendarScenario> = {}): CalendarScenario => ({ name: 'contract', settings, actions: [], ...extra });
const page = { offset: 0, limit: 100 };
const ready: NativeCalendarFeed = { status: 'ready', calendars: fixture.calendars, events: fixture.calendarEvents };
const value = <T,>(result: { ok: true; value: T } | { ok: false; error: { code: string; message: string } }): T => {
    if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
    return result.value;
};
const days = (view: NativeCalendarView) => view.items.filter((entry): entry is Extract<NativeCalendarEntry, { type: 'day' }> => entry.type === 'day');
const items = (view: NativeCalendarView, lane: string) => view.items
    .filter((entry): entry is Extract<NativeCalendarEntry, { type: 'item' }> => entry.type === 'item' && entry.lane === lane)
    .map((entry) => entry.item);
const week = { viewMode: 'week' as const, selectedDate: '2026-10-28', visibleMonth: '2026-10-28' };

const sheetRevision = (host: ReturnType<typeof createNativeHostContract>, taskId: string) => {
    const sheet = value(host.getCalendarItemSheet({ taskId, state: week, calendar: ready }));
    if (sheet.kind !== 'task') throw new Error(`${taskId} has no task sheet`);
    return sheet.taskRevision;
};

const storeRevision = (taskId: string) => taskRevisionOf(useTaskStore.getState()._tasksById.get(taskId)!);

describe('native host contract: Calendar', () => {
    const originalTz = process.env.TZ;
    beforeAll(() => {
        process.env.TZ = fixture.timeZone;
    });
    afterAll(() => {
        if (originalTz === undefined) delete process.env.TZ;
        else process.env.TZ = originalTz;
    });
    afterEach(async () => {
        vi.useRealTimers();
        await flushPendingSave();
        resetForTests();
        vi.restoreAllMocks();
    });


    const freezeClock = (at = fixture.now) => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date(at));
    };
    const openHost = async (entry = scenario(), saveData?: (data: unknown) => Promise<void>, data = fixture) => {
        const recorder = createCalendarRecorder();
        await seedCalendarStore(data, entry, recorder, { saveData });
        const host = createNativeHostContract();
        expect(await host.setLanguage({ storedLanguage: 'en', systemLocale: fixture.deviceLocale })).toMatchObject({ ok: true });
        expect(await host.activate({ writeSafetyReady: true })).toEqual({ ok: true, value: null });
        recorder.log.length = 0;
        return { host, recorder };
    };

    it('always counts Day and Week all-day chips; includeAllDayLanes is accepted with no effect', async () => {
        freezeClock();
        const tasks = Array.from({ length: 6 }, (_, index) => ({ id: `lane-${index}`, title: `Lane ${index}`, status: 'next' as const,
            contexts: [], tags: [], createdAt: fixture.now, updatedAt: fixture.now, dueDate: '2026-10-28' }));
        const { host } = await openHost(scenario('day'), undefined, { ...fixture, tasks, projects: [], areas: [] });
        const input = { state: { viewMode: 'day' as const, selectedDate: '2026-10-28', visibleMonth: '2026-10-28' },
            calendar: { status: 'ready' as const, calendars: [], events: [] }, ...page };
        const legacy = value(host.getCalendarView(input)), legacyBytes = JSON.stringify(legacy);
        expect(value(host.getCalendarView({ ...input, includeAllDayLanes: false }))).toEqual(legacy);
        const detailed = value(host.getCalendarView({ ...input, includeAllDayLanes: true }));
        expect(detailed.content).toMatchObject({ mode: 'day', allDayLimit: 4, allDayMore: '+2 more' });
        expect(items(detailed, 'allDay')).toHaveLength(6);
        expect(detailed.text).toHaveProperty('allDayLess', 'Less');
        expect(JSON.stringify(detailed)).toBe(legacyBytes);
        expect(JSON.stringify(value(host.getCalendarView({ ...input, includeAllDayLanes: false })))).toBe(legacyBytes);
        expect(host.getCalendarView({ ...input, offset: 1, limit: 1, revision: detailed.revision })).toMatchObject({ ok: true });
        expect(host.getCalendarView({ ...input, includeAllDayLanes: 'true' } as never)).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
        const weekView = value(host.getCalendarView({ ...input, state: { ...input.state, viewMode: 'week' }, includeAllDayLanes: true }));
        const day = days(weekView).find((entry) => entry.key === '2026-10-28');
        expect(day).toMatchObject({ allDayMore: '+3 more', opens: { viewMode: 'day', selectedDate: '2026-10-28' } });
        expect(items(weekView, 'allDay')).toHaveLength(3);
        expect(items(weekView, 'allDay')[0].tones).toMatchObject({ fill: 'input', accent: 'danger', struck: false });
        expect(days(value(host.getCalendarView({ ...input, state: { ...input.state, viewMode: 'week' } })))).toEqual(days(weekView));
    });

    it('forwards all-day source/completed/projected tones and preserves Month and Schedule', async () => {
        freezeClock('2026-10-27T14:00:00.000Z');
        const base = { id: 'base', title: 'Base', status: 'next' as const, contexts: [], tags: [], createdAt: fixture.now, updatedAt: fixture.now };
        const tasks = [{ ...base, id: 'scheduled', startTime: '2026-10-28' },
            { ...base, id: 'deadline', dueDate: '2026-10-28' },
            { ...base, id: 'done', title: 'A completed', status: 'done' as const, completedAt: '2026-10-28T04:00:00.000Z' },
            { ...base, id: 'recurring', title: 'A projection', dueDate: '2026-10-27', recurrence: { rule: 'daily' as const, strategy: 'strict' as const }, showFutureRecurrence: true }];
        const event = { ...fixture.calendarEvents[0], id: 'all-day-source', start: '2026-10-28T04:00:00.000Z', end: '2026-10-29T04:00:00.000Z', allDay: true };
        const { host } = await openHost(scenario('completed'), undefined, { ...fixture, tasks, projects: [], areas: [] });
        const calendar = { status: 'ready' as const, calendars: fixture.calendars, events: [event] };
        const input = { state: { viewMode: 'day' as const, selectedDate: '2026-10-28', visibleMonth: '2026-10-28' }, calendar, ...page };
        const day = value(host.getCalendarView({ ...input, includeAllDayLanes: true }));
        const lane = items(day, 'allDay');
        const done = lane.find((item) => item.kind === 'completed');
        expect(done).toMatchObject({ pressable: false, tones: { fill: 'secondary', accent: 'secondary', text: 'secondary', struck: true } });
        const external = lane.find((item) => item.kind === 'event');
        expect(external?.sourceColor).toEqual(expect.any(String));
        expect(external).toMatchObject({ tones: { fill: 'secondary', accent: 'source' } });
        const projected = lane.find((item) => item.projected);
        expect(projected).toMatchObject({ pressable: true, tones: { text: 'tint', dashed: true } });
        expect(lane[lane.length - 1]).toBe(projected);
        const legacy = value(host.getCalendarView(input));
        expect(items(legacy, 'allDay')).toEqual(lane);
        const weekView = value(host.getCalendarView({ ...input, state: { ...input.state, viewMode: 'week' }, includeAllDayLanes: true }));
        const weekDay = days(weekView).find((entry) => entry.key === '2026-10-28');
        expect(weekDay).toMatchObject({ allDayMore: '+2 more', opens: { selectedDate: '2026-10-28', viewMode: 'day' } });
        expect(items(weekView, 'allDay').find((item) => item.kind === 'completed')).toMatchObject({ pressable: false, tones: { text: 'secondary', struck: true } });
        for (const mode of ['month', 'schedule'] as const) {
            const old = value(host.getCalendarView({ ...input, state: { ...input.state, viewMode: mode } }));
            const next = value(host.getCalendarView({ ...input, state: { ...input.state, viewMode: mode }, includeAllDayLanes: true }));
            expect(next.content).toEqual(old.content); expect(next.items).toEqual(old.items);
            expect(next.text).toEqual(old.text);
        }
        const current = useTaskStore.getState();
        useTaskStore.setState({ settings: { ...current.settings, calendar: { ...current.settings.calendar, showCompleted: false } }, lastDataChangeAt: current.lastDataChangeAt + 1 });
        expect(items(value(host.getCalendarView({ ...input, includeAllDayLanes: true })), 'allDay').some((item) => item.kind === 'completed')).toBe(false);
    });

    it('opens a future repeat with a time from Week as from Day', async () => {
        freezeClock('2026-10-27T14:00:00.000Z');
        const repeat = { id: 'repeat', title: 'Repeat', status: 'next' as const, contexts: [], tags: [], createdAt: fixture.now, updatedAt: fixture.now,
            startTime: '2026-10-27T09:00', recurrence: { rule: 'daily' as const, strategy: 'strict' as const }, showFutureRecurrence: true };
        const { host } = await openHost(scenario('day'), undefined, { ...fixture, tasks: [repeat], projects: [], areas: [] });
        const calendar = { status: 'ready' as const, calendars: [], events: [] };
        const timed = (['day', 'week'] as const).map((viewMode) => {
            const state = { viewMode, selectedDate: '2026-10-28', visibleMonth: '2026-10-28' };
            const item = items(value(host.getCalendarView({ state, calendar, ...page })), 'timed').find((entry) => entry.projected)!;
            return { pressable: item.pressable, spoken: [item.title, item.detail].join(), tones: item.tones, sheet: value(host.getCalendarItemSheet({ taskId: item.taskId!, state, calendar })) };
        });
        expect(timed[0]).toMatchObject({ pressable: true, spoken: expect.stringContaining('Projected'), sheet: { kind: 'projected' } });
        expect(timed[1]).toEqual(timed[0]);
    });

    it('keeps complete all-day overflow counts across bounded pages', async () => {
        freezeClock();
        const tasks = Array.from({ length: 63 }, (_, index) => ({ id: `paged-${index}`, title: `Paged ${String(index).padStart(2, '0')}`,
            status: 'next' as const, contexts: [], tags: [], createdAt: fixture.now, updatedAt: fixture.now,
            dueDate: index === 62 ? '2026-10-29' : '2026-10-28' }));
        const { host } = await openHost(scenario('day'), undefined, { ...fixture, tasks, projects: [], areas: [] });
        const input = { state: { viewMode: 'day' as const, selectedDate: '2026-10-28', visibleMonth: '2026-10-28' },
            calendar: { status: 'ready' as const, calendars: [], events: [] }, includeAllDayLanes: true, offset: 0, limit: 50 };
        const first = value(host.getCalendarView(input));
        expect(first.total).toBe(62); expect(first.items).toHaveLength(50);
        expect(first.content).toMatchObject({ allDayMore: '+58 more' });
        const second = value(host.getCalendarView({ ...input, offset: 50, revision: first.revision }));
        expect(second.items).toHaveLength(12); expect(second.content).toEqual(first.content);
        const ids = [...first.items, ...second.items].map((entry) => entry.type === 'item' ? entry.item.id : '');
        expect(new Set(ids).size).toBe(62);
        expect(host.getCalendarView({ ...input, includeAllDayLanes: false, offset: 50, revision: first.revision })).toMatchObject({ ok: true });
        const weekView = value(host.getCalendarView({ ...input, state: { ...input.state, viewMode: 'week' }, limit: 100 }));
        expect(days(weekView).find((entry) => entry.key === '2026-10-28')).toHaveProperty('allDayMore', '+59 more');
        expect(days(weekView).find((entry) => entry.key === '2026-10-29')).toHaveProperty('allDayMore', null);
    });

    it('emits deadline points separately from durations, including midnight', async () => {
        freezeClock();
        const { host, recorder } = await openHost(scenario());
        const store = useTaskStore.getState();
        const add = async (title: string, props: Record<string, unknown>) => {
            const result = await store.addTask(title, { status: 'next', ...props });
            if (!result.success || !result.id) throw new Error('seed failed');
            return result.id;
        };
        const same = await add('Timed same', { startTime: '2026-10-28T13:00:00Z', dueDate: '2026-10-28T19:00:00Z' });
        const midnight = await add('Midnight point', { dueDate: '2026-10-28T04:00:00Z' });
        const close = await add('Close point', { dueDate: '2026-10-28T19:05:00Z' });
        const end = await add('Last minute', { dueDate: '2026-10-29T03:59:00Z' });
        await flushPendingSave();
        const before = JSON.stringify(useTaskStore.getState().tasks);
        recorder.log.length = 0;
        for (const viewMode of ['day', 'week'] as const) {
            const view = value(host.getCalendarView({ state: { ...week, viewMode }, calendar: ready, ...page }));
            const markers = items(view, 'deadlineMarker');
            const point = markers.find((item) => item.taskId === same)!;
            expect(point).toMatchObject({ kind: 'deadline', detail: '3:00 PM · Due', timed: null, pressable: true, deadline: { startMinutes: 900 } });
            expect(items(view, 'timed').some((item) => item.taskId === same)).toBe(true);
            expect(items(view, 'allDay').some((item) => [same, midnight].includes(item.taskId!))).toBe(false);
            expect(markers.find((item) => item.taskId === midnight)?.deadline?.startMinutes).toBe(0);
            expect(markers.find((item) => item.taskId === close)?.deadline?.groupId).toBe(point.deadline?.groupId);
            expect(markers.find((item) => item.taskId === end)?.deadline?.startMinutes).toBe(1439);
        }
        expect(JSON.stringify(useTaskStore.getState().tasks)).toBe(before);
        expect(recorder.log).toEqual([]);
    });

    it('caps the all-day lanes with "+N more", and crosses out completed items (#1462)', async () => {
        freezeClock();
        const { host } = await openHost(scenario('completed'));
        const store = useTaskStore.getState();
        const added: string[] = [];
        for (let index = 0; index < 6; index += 1) {
            const result = await store.addTask(`All-day ${index}`, { status: 'next', dueDate: '2026-10-28' });
            if (!result.success || !result.id) throw new Error('seed failed');
            added.push(result.id);
        }
        await flushPendingSave();

        const day = value(host.getCalendarView({ state: { ...week, viewMode: 'day' }, calendar: ready, ...page }));
        if (day.content.mode !== 'day') throw new Error('not the day view');
        const allDay = items(day, 'allDay');

        expect(added.every((id) => allDay.some((item) => item.taskId === id))).toBe(true);
        expect(day.content.allDayLimit).toBe(4);
        expect(day.content.allDayMore).toBe(`+${allDay.length - 4} more`);
        expect(day.text.allDayLess).toBe('Less');

        const weekView = value(host.getCalendarView({ state: week, calendar: ready, ...page }));
        const wednesday = days(weekView).find((entry) => entry.key === '2026-10-28')!;
        const lane = weekView.items.filter((entry) => entry.type === 'item' && entry.lane === 'allDay' && entry.dayKey === '2026-10-28');
        expect(lane).toHaveLength(3);
        expect(wednesday.allDayMore).toBe(`+${allDay.length - 3} more`);
        expect(wednesday.opens).toMatchObject({ viewMode: 'day', selectedDate: '2026-10-28' });
        expect(days(weekView).find((entry) => entry.key === '2026-10-25')?.allDayMore).toBeNull();


        const completedDay = value(host.getCalendarView({ state: { viewMode: 'day', selectedDate: '2026-10-27', visibleMonth: '2026-10-27' }, calendar: ready, ...page }));
        for (const view of [weekView, completedDay]) {
            expect(items(view, 'allDay').find((item) => item.taskId === 'd-done')?.tones).toMatchObject({ struck: true, text: 'secondary', fill: 'secondary' });
        }
    });

    it('lists completed tasks in the day panel of the month, and only while Completed is on', async () => {
        freezeClock();
        const { host } = await openHost(scenario('completed'));
        const read = () => value(host.getCalendarView({ state: { viewMode: 'month', selectedDate: '2026-10-27', visibleMonth: '2026-10-27' }, calendar: { status: 'ready', calendars: [], events: [] }, ...page }));
        const shown = read();
        const completed = items(shown, 'completed');
        expect(completed.map((item) => item.taskId)).toContain('d-done');
        expect(completed[0]).toMatchObject({ kind: 'completed', pressable: false, showDone: false, detail: expect.any(String),
            tones: { fill: 'input', accent: 'secondary', text: 'secondary', struck: true } });
        expect(shown.content.mode === 'month' && shown.content.details?.empty).toBeNull();
        const current = useTaskStore.getState();
        useTaskStore.setState({ settings: { ...current.settings, calendar: { ...current.settings.calendar, showCompleted: false } }, lastDataChangeAt: current.lastDataChangeAt + 1 });
        expect(items(read(), 'completed')).toEqual([]);
    });

    it('returns what core\'s calendar model returns when called directly', async () => {
        freezeClock();
        const { host } = await openHost(scenario('completed'));
        const state = useTaskStore.getState();
        const now = new Date();
        const areas = sortAreasForDisplay(state.areas);
        const areaById = new Map(areas.map((area) => [area.id, area]));
        const projectById = new Map(state.projects.map((project) => [project.id, project]));
        const resolvedAreaFilter = resolveAreaFilterSelection(state.settings.filters, areas);
        const visible = state.tasks.filter((task) => isTaskVisibleInArea(task, { areaById, projectById, resolvedAreaFilter }));
        const index = (range: { rangeStart: Date; rangeEnd: Date }) => {
            const tasks = getCalendarRangeTasks(visible, { rangeStartMs: range.rangeStart.getTime(), rangeEndMs: range.rangeEnd.getTime() }, now.toISOString());
            return {
                scheduled: indexCalendarScheduledTasks(tasks),
                deadlines: indexCalendarDeadlineTasks(tasks),
                completed: indexCalendarCompletedTasks(state._allTasks, { showCompleted: true, projectById, areaById, resolvedAreaFilter }),
                events: indexCalendarEvents(fixture.calendarEvents),
            };
        };


        const month = value(host.getCalendarView({ state: { viewMode: 'month', selectedDate: '2026-10-28', visibleMonth: '2026-10-28' }, calendar: ready, ...page }));
        const monthIndex = index(getCalendarVisibleRange({
            calendarSystem: 'gregorian', currentMonthDate: new Date(2026, 9, 1), selectedDate: new Date(2026, 9, 28), viewMode: 'month',
            weekStartTime: getCalendarWeekStart(new Date(2026, 9, 28), 0).getTime(),
        }));
        const cells = Array.from({ length: 31 }, (_, offset) => {
            const date = new Date(2026, 9, offset + 1);
            return getCalendarMonthCell(date, getCalendarDayLists(monthIndex, date), { dates: createCalendarLocaleDates('en-US'), t: (key) => key });
        });
        expect(days(month).map((day) => [day.key.slice(-2), day.counts, day.preview.map((item) => item.id)]))
            .toEqual(cells.map((cell, offset) => [
                String(offset + 1).padStart(2, '0'),
                cell.showCounts ? { tasks: cell.taskCount, events: cell.eventCount } : null,
                cell.previewItems.map((item) => item.id),
            ]));
        const selectedLists = getCalendarDayLists(monthIndex, new Date(2026, 9, 28));
        expect(items(month, 'deadlines').map((item) => item.taskId)).toEqual(selectedLists.deadlines.filter((task) => !selectedLists.scheduled.some((scheduled) => scheduled.id === task.id)).map((task) => task.id));
        expect(items(month, 'scheduled').map((item) => item.taskId)).toEqual(selectedLists.scheduled.map((task) => task.id));
        expect(items(month, 'events').map((item) => item.eventId)).toEqual(selectedLists.events.map((event) => event.id));

        expect(items(month, 'scheduled').every((item) => item.row?.meta)).toBe(true);


        const week = value(host.getCalendarView({ state: { viewMode: 'week', selectedDate: '2026-10-28', visibleMonth: '2026-10-28' }, calendar: ready, ...page }));
        const weekStart = getCalendarWeekStart(new Date(2026, 9, 28), 0);
        const weekIndex = index(getCalendarVisibleRange({
            calendarSystem: 'gregorian', currentMonthDate: new Date(2026, 9, 1), selectedDate: new Date(2026, 9, 28), viewMode: 'week', weekStartTime: weekStart.getTime(),
        }));
        const weekDays = Array.from({ length: 7 }, (_, offset) => new Date(2026, 9, 25 + offset));
        expect(items(week, 'allDay').map((item) => item.id))
            .toEqual(weekDays.flatMap((date) => getCalendarWeekAllDayItems(getCalendarDayItems(getCalendarDayLists(weekIndex, date))).map((item) => item.id)));

        expect(items(week, 'allDay').some((item) => item.kind === 'completed' && item.taskId === 'd-done')).toBe(true);
        expect(items(week, 'allDay').find((item) => item.taskId === 'd-done')?.pressable).toBe(false);
        const completedDay = value(host.getCalendarView({ state: { viewMode: 'day', selectedDate: '2026-10-27', visibleMonth: '2026-10-27' }, calendar: ready, ...page }));
        expect(items(completedDay, 'allDay').find((item) => item.taskId === 'd-done')?.pressable).toBe(false);
        expect(host.getCalendarItemSheet({ taskId: 'd-done', state: week.state, calendar: ready })).toMatchObject({ ok: false, error: { code: 'TASK_NOT_FOUND' } });
        expect(value(host.getCalendarItemSheet({ taskId: 't-plan', state: week.state, calendar: ready }))).toMatchObject({
            kind: 'task', buttons: [{ id: 'edit' }, { id: 'unschedule' }, { id: 'done' }, { id: 'delete', style: 'destructive' }, { id: 'cancel', style: 'cancel' }],
        });


        const schedule = value(host.getCalendarView({ state: { viewMode: 'schedule', selectedDate: '2026-10-28', visibleMonth: '2026-10-28' }, calendar: ready, ...page }));
        const completedSchedule = value(host.getCalendarView({ state: { viewMode: 'schedule', selectedDate: '2026-10-27', visibleMonth: '2026-10-27' }, calendar: ready, ...page }));
        expect(items(completedSchedule, 'list').find((item) => item.taskId === 'd-done')?.pressable).toBe(false);
        const scheduleIndex = index(getCalendarVisibleRange({
            calendarSystem: 'gregorian', currentMonthDate: new Date(2026, 9, 1), selectedDate: new Date(2026, 9, 28), viewMode: 'schedule', weekStartTime: weekStart.getTime(),
        }));
        const sections = getCalendarScheduleSections(new Date(2026, 9, 28), (date) => getCalendarDayItems(getCalendarDayLists(scheduleIndex, date)));
        expect(days(schedule).map((day) => day.key)).toEqual(sections.map((section) => `${section.date.getFullYear()}-${String(section.date.getMonth() + 1).padStart(2, '0')}-${String(section.date.getDate()).padStart(2, '0')}`));
        const planning = getCalendarPlanningTasks(visible, { now, prioritiesEnabled: true, projects: state.projects, sections: state.sections });
        expect(schedule.items.filter((entry) => entry.type === 'task').map((entry) => entry.type === 'task' && entry.taskId)).toEqual(planning.map((task) => task.id));
        expect(getCalendarSchedulableTasks(visible).length).toBeGreaterThan(0);
    });

    it('loads more Schedule days by block only when asked, and opens a task from a later block', async () => {
        freezeClock();
        const tasks = Array.from({ length: 60 }, (_, index) => {
            const date = new Date(2026, 9, 28 + index);
            const day = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
            return { id: `day-${index}`, title: `Day ${index}`, status: 'next' as const, contexts: [], tags: [], createdAt: fixture.now, updatedAt: fixture.now, startTime: day };
        });
        const weekly = { id: 'weekly', title: 'Weekly', status: 'next' as const, contexts: [], tags: [], createdAt: fixture.now, updatedAt: fixture.now,
            dueDate: '2026-10-28', recurrence: { rule: 'weekly' as const, strategy: 'strict' as const }, showFutureRecurrence: true };
        const { host } = await openHost(scenario('schedule'), undefined, { ...fixture, tasks: [...tasks, weekly], projects: [], areas: [] });
        const input = { state: { viewMode: 'schedule' as const, selectedDate: '2026-10-28', visibleMonth: '2026-10-28' },
            calendar: { status: 'ready' as const, calendars: [], events: [] }, ...page };

        const legacy = value(host.getCalendarView(input));
        expect(Object.keys(legacy.content).sort()).toEqual(['empty', 'mode', 'planning']);
        expect(days(legacy)).toHaveLength(18);

        const first = value(host.getCalendarView({ ...input, scheduleBlocks: 1 }));
        expect(first.content).toMatchObject({ mode: 'schedule', nextScheduleBlocks: 2 });
        expect(first.items).toEqual(legacy.items);
        expect(first.range).toEqual(legacy.range);
        expect(first.revision).not.toBe(legacy.revision);

        const second = value(host.getCalendarView({ ...input, scheduleBlocks: 2 }));
        expect(days(second)).toHaveLength(36);
        expect(days(second).slice(0, 18)).toEqual(days(first));
        expect(days(second).at(-1)?.key).toBe('2026-12-02');
        expect(second.range.start).toBe(first.range.start);
        expect(new Date(second.range.end).getTime()).toBeGreaterThan(new Date(first.range.end).getTime());
        expect(second.revision).not.toBe(first.revision);
        expect(host.getCalendarView({ ...input, scheduleBlocks: 1, offset: 1, limit: 1, revision: second.revision }))
            .toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } });

        const lastPage = value(host.getCalendarView({ ...input, scheduleBlocks: 8 }));
        const last = { ...lastPage, items: [...lastPage.items] };
        while (last.items.length < last.total) {
            last.items.push(...value(host.getCalendarView({ ...input, scheduleBlocks: 8, offset: last.items.length, revision: lastPage.revision })).items);
        }
        expect(days(last).length).toBeGreaterThan(60);
        expect(last.content).toMatchObject({ mode: 'schedule', nextScheduleBlocks: null });
        const projected = items(last, 'list').find((item) => item.projected && item.taskId !== null && days(last).some((day) => day.key > '2027-01-01'
            && last.items.some((entry) => entry.type === 'item' && entry.dayKey === day.key && entry.item.id === item.id)));
        const late = { taskId: projected!.taskId!, state: input.state, calendar: input.calendar };
        expect(host.getCalendarItemSheet(late)).toMatchObject({ ok: false, error: { code: 'TASK_NOT_FOUND' } });
        expect(value(host.getCalendarItemSheet({ ...late, scheduleBlocks: 8 }))).toMatchObject({ kind: 'projected' });
        for (const scheduleBlocks of [0, 9, 1.5, '2', null]) {
            expect(host.getCalendarView({ ...input, scheduleBlocks } as never)).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
            expect(host.getCalendarItemSheet({ ...late, scheduleBlocks } as never)).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
        }
        const weekView = value(host.getCalendarView({ ...input, state: { ...input.state, viewMode: 'week' }, scheduleBlocks: 3 }));
        expect(weekView.range).toEqual(value(host.getCalendarView({ ...input, state: { ...input.state, viewMode: 'week' } })).range);
        expect(weekView.content).not.toHaveProperty('nextScheduleBlocks');
    });

    it('opens in the saved mode on today and fetches the view\'s range', async () => {
        freezeClock();
        const { host } = await openHost(scenario('week'));
        const view = value(host.getCalendarView({ ...page }));
        expect(view.state).toEqual({ viewMode: 'week', selectedDate: '2026-10-28', visibleMonth: '2026-10-28' });
        expect(view.range).toEqual({ start: '2026-10-25T04:00:00.000Z', end: '2026-11-01T03:59:59.999Z' });

        expect(view.header.next?.state).toEqual({ viewMode: 'week', selectedDate: '2026-11-04', visibleMonth: '2026-11-04' });
        const next = value(host.getCalendarView({ state: view.header.next!.state, ...page }));
        expect([next.header.title, next.range]).toEqual(['Nov 1 - Nov 7', { start: '2026-11-01T04:00:00.000Z', end: '2026-11-08T04:59:59.999Z' }]);
        expect(next.content.mode === 'week' && next.content.visibleDays).toBe(5);
    });

    it('shows a first-load calendar error in month details', async () => {
        freezeClock();
        const { host } = await openHost();
        const view = value(host.getCalendarView({ state: { viewMode: 'month', selectedDate: '2026-10-28', visibleMonth: '2026-10-28' }, calendar: { status: 'error', message: 'Feed unavailable' }, ...page }));
        expect(view.content.mode === 'month' && view.content.details?.events?.error).toBe('Feed unavailable');
    });

    it('publishes feed status in every mode while retaining refresh events, ready warnings and task presentation', async () => {
        freezeClock();
        const { host, recorder } = await openHost();
        const before = JSON.stringify(useTaskStore.getState().tasks);
        for (const viewMode of ['month', 'week', 'day', 'schedule'] as const) {
            const state = { ...week, viewMode };
            const shown = value(host.getCalendarView({ state, calendar: ready, ...page }));
            expect(shown.feedState).toEqual({ status: 'ready', message: null });
            const loading = value(host.getCalendarView({ state, calendar: { ...ready, status: 'loading' }, ...page }));
            expect(loading.feedState).toEqual({ status: 'loading', message: shown.text.loading });
            expect(loading.items).toEqual(shown.items);
            const partial = value(host.getCalendarView({ state, calendar: { ...ready, warning: 'Failed to load events' }, ...page }));
            expect(partial.feedState).toEqual({ status: 'ready', message: 'Failed to load events' });
            expect(partial.items).toEqual(shown.items);
            const failed = value(host.getCalendarView({ state, calendar: { status: 'error', message: 'Feed unavailable', calendars: fixture.calendars }, ...page }));
            const empty = value(host.getCalendarView({ state, calendar: { status: 'ready', calendars: fixture.calendars, events: [] }, ...page }));
            expect(failed.feedState).toEqual({ status: 'error', message: 'Feed unavailable' });
            expect(failed.items).toEqual(empty.items);
            expect(value(host.getCalendarView({ state, ...page })).feedState).toEqual({ status: 'ready', message: null });
        }
        expect(JSON.stringify(useTaskStore.getState().tasks)).toBe(before);
        expect(recorder.log).toEqual([]);
    });

    it('shows a task due and scheduled on one day only as scheduled in month details', async () => {
        freezeClock();
        const { host } = await openHost();
        const view = value(host.getCalendarView({ state: { viewMode: 'month', selectedDate: '2026-10-29', visibleMonth: '2026-10-29' }, calendar: ready, ...page }));
        expect([...items(view, 'deadlines'), ...items(view, 'scheduled')].filter((item) => item.taskId === 't-form')).toHaveLength(1);
        expect(items(view, 'scheduled').some((item) => item.taskId === 't-form')).toBe(true);
    });

    it('rejects malformed and oversized calendar Area associations at the native boundary', async () => {
        freezeClock();
        const { host } = await openHost();
        for (const areaIds of ['work', [42], ['x'.repeat(201)], Array(201).fill('a-work')]) {
            const calendar = { ...ready, calendars: ready.calendars?.map((entry) => ({ ...entry, areaIds })) };
            expect(host.getCalendarView({ state: { viewMode: 'month', selectedDate: '2026-10-28', visibleMonth: '2026-10-28' }, calendar, ...page } as never))
                .toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
        }
    });

    it('applies the shared Area association to native event rows', async () => {
        freezeClock();
        const { host } = await openHost();
        const settings = useTaskStore.getState().settings;
        useTaskStore.setState({ settings: { ...settings, filters: { ...settings.filters, areaId: 'a-home', areaIds: ['a-home'], excludedAreaIds: [] } } });
        const calendar = { ...ready, calendars: ready.calendars?.map((entry) => entry.id === 'ics-work' ? { ...entry, areaIds: ['a-work'] } : entry) } as NativeCalendarFeed;
        const view = value(host.getCalendarView({ state: { viewMode: 'month', selectedDate: '2026-10-28', visibleMonth: '2026-10-28' }, calendar, ...page }));
        expect(items(view, 'events').some((item) => item.eventId === 'e-sync')).toBe(false);
        expect(items(view, 'events').some((item) => item.eventId === 'e-lunch')).toBe(true);
    });

    it('uses Jalali month and year in contract headings', async () => {
        freezeClock();
        const { host } = await openHost();
        useTaskStore.setState({ settings: { ...useTaskStore.getState().settings, calendarSystem: 'jalali' } });
        expect(await host.setLanguage({ storedLanguage: 'fa', systemLocale: 'fa-IR' })).toMatchObject({ ok: true });
        const month = value(host.getCalendarView({ state: { viewMode: 'month', selectedDate: '2025-03-21', visibleMonth: '2025-03-21' }, calendar: ready, ...page }));
        expect(month.header.title).toBe('فروردین 1404');
    });

    it.each([
        ['de', 'de-DE', 'Oktober 2026'],
        ['zh', 'en-US', '2026年10月'],
        ['fr', 'en-US', 'octobre 2026'],
    ])('builds its headings like the React Native Calendar for app %s on %s', async (language, systemLocale, monthTitle) => {
        freezeClock();
        const { host } = await openHost(scenario('month'));
        expect(await host.setLanguage({ storedLanguage: language, systemLocale })).toMatchObject({ ok: true });
        const settings = useTaskStore.getState().settings;
        const rn = createCalendarLocaleDates(getCalendarLocale({ language: settings.language || language, settings, systemLocale }));
        const weekStartIndex = getWeekStartsOnIndex(settings.weekStart);
        const selected = new Date(2026, 9, 28);

        const state = { viewMode: 'month' as const, selectedDate: '2026-10-28', visibleMonth: '2026-10-28' };
        const month = value(host.getCalendarView({ state, calendar: ready, ...page }));
        expect(month.header.title).toBe(monthTitle);
        expect(month.header.title).toBe(formatCalendarMonthTitle(new Date(2026, 9, 1), rn));
        expect(month.content.mode === 'month' && month.content.dayNames).toEqual(getCalendarDayNames(rn, weekStartIndex));
        expect(month.content.mode === 'month' && month.content.details?.title).toBe(rn.longDate(selected));
        expect(days(month).find((day) => day.key === '2026-10-30')?.accessibilityLabel.startsWith(rn.cellDate(new Date(2026, 9, 30)))).toBe(true);
        const week = value(host.getCalendarView({ state: { ...state, viewMode: 'week' }, calendar: ready, ...page }));
        expect(week.header.title).toBe(formatCalendarWeekTitle(getCalendarWeekDays(getCalendarWeekStart(selected, weekStartIndex).getTime()), rn));
        const day = value(host.getCalendarView({ state: { ...state, viewMode: 'day' }, calendar: ready, ...page }));
        expect(day.header.title.startsWith(rn.dayTitle(selected))).toBe(true);
        const composer = value(host.openCalendarComposer({ day: '2026-10-31', calendar: ready })).composer!;
        expect(composer.dateLabel).toBe(rn.shortDate(new Date(2026, 9, 31)));
    });

    it('keeps Chinese composer edits raw while offering localized labels', async () => {
        freezeClock();
        const { host } = await openHost();
        expect(await host.setLanguage({ storedLanguage: 'zh-Hans', systemLocale: 'zh-CN' })).toMatchObject({ ok: true });
        const at = new Date(2026, 9, 31, 8);
        const opened = value(host.openCalendarComposer({ at: at.toISOString(), calendar: ready })).composer!;
        expect(opened.composer.startTimeValue).toBe('08:00');
        expect(opened.timeLabels.start).toContain('8:00');
        const titled = value(host.editCalendarComposer({ composer: opened.composer, edit: { type: 'title', title: 'Morning call' }, calendar: ready }));
        const edited = value(host.editCalendarComposer({ composer: titled.composer, edit: { type: 'startTime', value: '09:00' }, calendar: ready }));
        expect(edited.composer.startTimeValue).toBe('09:00');
        const saved = value(await host.runCalendarAction({ requestId: generateUUID(), action: { type: 'saveComposer', composer: edited.composer }, calendar: ready }));
        expect(saved.changed).toBe(true);
        expect(new Date(useTaskStore.getState().tasks.find((task) => task.id === saved.taskId)?.startTime ?? '').getHours()).toBe(9);
    });

    it('retains supplied events during a same-view refresh and clears them when the loading feed omits them', async () => {
        freezeClock();
        const { host } = await openHost();
        const state = { viewMode: 'month' as const, selectedDate: '2026-10-31', visibleMonth: '2026-10-31' };
        const shown = value(host.getCalendarView({ state, calendar: ready, ...page }));
        const eventIds = items(shown, 'events').map((item) => item.eventId);
        expect(eventIds).toEqual(['e-retreat']);
        const loading = value(host.getCalendarView({ state, calendar: { status: 'loading', calendars: fixture.calendars, events: fixture.calendarEvents }, ...page }));
        expect(items(loading, 'events').map((item) => item.eventId)).toEqual(eventIds);
        expect(loading.content.mode === 'month' && loading.content.details?.events?.loading).toBeTruthy();
        const empty = value(host.getCalendarView({ state, calendar: { status: 'loading', calendars: fixture.calendars }, ...page }));
        expect(items(empty, 'events')).toEqual([]);
    });

    it('checks frozen feed occupancy but excludes transient source and event data from both prepared composer families', async () => {
        freezeClock();
        const { host } = await openHost();
        const source = { ...fixture.calendars[0], id: 'PRIVATE_TRANSIENT_SOURCE', name: 'PRIVATE_TRANSIENT_NAME', url: 'https://PRIVATE_TRANSIENT_URL.invalid/calendar.ics' };
        for (const mode of ['new', 'existing'] as const) {
            const opened = value(host.openCalendarComposer({ day: '2026-10-31', ...(mode === 'new' ? { mode } : { scheduleTaskId: 'n-email' }) })).composer!;
            const composer = mode === 'new'
                ? value(host.editCalendarComposer({ composer: opened.composer, edit: { type: 'title', title: 'Planned task' } })).composer
                : opened.composer;
            const start = new Date(composer.startAt!);
            const event = { id: 'PRIVATE_TRANSIENT_EVENT', sourceId: source.id, title: 'PRIVATE_TRANSIENT_TITLE', start: start.toISOString(),
                end: new Date(start.getTime() + composer.durationMinutes * 60_000).toISOString(), allDay: false,
                description: 'PRIVATE_TRANSIENT_DESCRIPTION', location: 'PRIVATE_TRANSIENT_LOCATION' };
            const request = { requestId: generateUUID(), composer };
            const prepare = mode === 'new' ? host.prepareCalendarComposerCreate.bind(host) : host.prepareCalendarComposerSave.bind(host);
            const blocked = value(await prepare({ ...request, calendar: { status: 'ready', calendars: [source], events: [event] } }));
            expect(blocked).toMatchObject({ kind: 'refused', result: { composer: { composer: { error: { code: 'overlap' } } } } });
            const freeEvent = { ...event, start: '2026-11-20T12:00:00.000Z', end: '2026-11-20T13:00:00.000Z' };
            const prepared = value(await prepare({ ...request, calendar: { status: 'ready', calendars: [source], events: [freeEvent] } }));
            expect(prepared.kind).toBe('prepared');
            if (prepared.kind !== 'prepared') continue;
            expect(prepared.prepared.request).toEqual(request);
            expect(JSON.stringify(prepared)).not.toContain('PRIVATE_TRANSIENT');
        }
    });

    it('refuses supplied loading or failed feeds before suggesting or preparing composer availability', async () => {
        freezeClock();
        const { host, recorder } = await openHost();
        const opened = value(host.openCalendarComposer({ day: '2026-10-31', mode: 'new' })).composer!;
        const created = value(host.editCalendarComposer({ composer: opened.composer, edit: { type: 'title', title: 'Planned task' } })).composer;
        const existing = value(host.openCalendarComposer({ day: '2026-10-31', scheduleTaskId: 'n-email' })).composer!.composer;
        const before = JSON.stringify(useTaskStore.getState().tasks);
        for (const calendar of [
            { status: 'loading', calendars: fixture.calendars },
            { status: 'loading', calendars: fixture.calendars, events: fixture.calendarEvents },
            { status: 'error', message: 'Unavailable', calendars: fixture.calendars },
        ] as const) {
            for (const input of [{ day: '2026-10-31', mode: 'new' as const }, { day: '2026-10-31', scheduleTaskId: 'n-email' }, { at: created.startAt! }]) {
                expect(host.openCalendarComposer({ ...input, calendar })).toMatchObject({ ok: false, error: { code: 'ACTION_FAILED' } });
            }
            expect(host.editCalendarComposer({ composer: created, edit: { type: 'startTime', value: '09:30' }, calendar }))
                .toMatchObject({ ok: false, error: { code: 'ACTION_FAILED' } });
            expect(host.editCalendarComposer({ composer: created, edit: { type: 'title', title: 'Held edit' }, calendar }))
                .toMatchObject({ ok: false, error: { code: 'ACTION_FAILED' } });
            expect(await host.prepareCalendarComposerCreate({ requestId: generateUUID(), composer: created, calendar }))
                .toMatchObject({ ok: false, error: { code: 'ACTION_FAILED' } });
            expect(await host.prepareCalendarComposerSave({ requestId: generateUUID(), composer: existing, calendar }))
                .toMatchObject({ ok: false, error: { code: 'ACTION_FAILED' } });
        }
        const partial = { status: 'ready' as const, calendars: [], events: [], warning: 'Failed to load events' };
        expect(host.openCalendarComposer({ day: '2026-10-31', calendar: partial }).ok).toBe(true);
        expect(host.editCalendarComposer({ composer: created, edit: { type: 'title', title: 'Allowed' }, calendar: partial }).ok).toBe(true);
        expect(value(await host.prepareCalendarComposerCreate({ requestId: generateUUID(), composer: created, calendar: partial })).kind).toBe('prepared');
        expect(value(await host.prepareCalendarComposerSave({ requestId: generateUUID(), composer: existing, calendar: partial })).kind).toBe('prepared');
        expect(JSON.stringify(useTaskStore.getState().tasks)).toBe(before);
        expect(recorder.log).toEqual([]);
    });

    it('shows a ready feed warning while retaining its events and rejects malformed warnings', async () => {
        freezeClock();
        const { host } = await openHost();
        const state = { viewMode: 'month' as const, selectedDate: '2026-10-28', visibleMonth: '2026-10-28' };
        const shown = value(host.getCalendarView({ state, calendar: ready, ...page }));
        const warning = 'Failed to load events';
        const partial = value(host.getCalendarView({ state, calendar: { ...ready, warning }, ...page }));
        expect(items(partial, 'events')).toEqual(items(shown, 'events'));
        expect(partial.content.mode === 'month' && partial.content.details?.events?.error).toBe(warning);
        for (const malformed of [null, 42, 'x'.repeat(2001)]) {
            expect(host.getCalendarView({ state, calendar: { ...ready, warning: malformed }, ...page } as never))
                .toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
        }
    });

    it('leaves a task at the second fall 1:30 AM when its block is dropped in place', async () => {
        freezeClock();
        const { host } = await openHost();
        const later = '2026-11-01T06:30:00.000Z';
        await useTaskStore.getState().updateTask('t-standup', { startTime: later });
        const result = value(await host.runCalendarAction({
            requestId: generateUUID(), action: { type: 'moveTask', taskId: 't-standup', day: '2026-11-01', startMinutes: 90, durationMinutes: 30, taskRevision: storeRevision('t-standup') }, calendar: ready,
        }));
        expect(result.changed).toBe(false);
        expect(useTaskStore.getState().tasks.find((task) => task.id === 't-standup')?.startTime).toBe(later);
    });

    it('expands recurring tasks once per range: a new selected day, search or item sheet reuses it', async () => {
        freezeClock();
        const bulk = Array.from({ length: 5_000 }, (_, index) => ({
            id: `bulk-${index}`, title: `Bulk ${index}`, status: 'next' as const, contexts: [], tags: [],
            dueDate: `2026-10-${String((index % 28) + 1).padStart(2, '0')}`,
            createdAt: fixture.now, updatedAt: fixture.now,
            ...(index % 50 === 0 ? { recurrence: 'weekly', showFutureRecurrence: true } : {}),
        }));
        const recorder = createCalendarRecorder();
        await seedCalendarStore({ ...fixture, tasks: [...fixture.tasks, ...bulk] }, scenario(), recorder);
        const host = createNativeHostContract();
        expect(await host.setLanguage({ storedLanguage: 'en', systemLocale: fixture.deviceLocale })).toMatchObject({ ok: true });
        expect(await host.activate({ writeSafetyReady: true })).toEqual({ ok: true, value: null });
        const state = { viewMode: 'month' as const, selectedDate: null, visibleMonth: '2026-10-01' };
        value(host.getCalendarView({ state, calendar: ready, ...page }));
        const calls = expansion.calls;
        expect(calls).toBeGreaterThan(0);
        value(host.getCalendarView({ state: { ...state, selectedDate: '2026-10-12' }, calendar: ready, ...page }));
        value(host.getCalendarView({ state: { ...state, selectedDate: '2026-10-19' }, scheduleQuery: 'bulk 1', calendar: ready, ...page }));
        value(host.getCalendarView({ state: { ...state, viewMode: 'day', selectedDate: '2026-10-19' }, calendar: ready, ...page }));
        value(host.getCalendarItemSheet({ taskId: 'bulk-7', state: { ...state, selectedDate: '2026-10-19' }, calendar: ready }));
        expect(expansion.calls).toBe(calls);

        value(host.getCalendarView({ state: { ...state, visibleMonth: '2026-11-01' }, calendar: ready, ...page }));
        expect(expansion.calls).toBe(calls + 1);
    });

    it('pages within one revision and refuses a stale page after an edit and at a day boundary', async () => {
        freezeClock('2026-10-29T03:58:00.000Z');
        const { host } = await openHost();
        const state = { viewMode: 'month' as const, selectedDate: '2026-10-28', visibleMonth: '2026-10-28' };
        const first = value(host.getCalendarView({ state, calendar: ready, offset: 0, limit: 5 }));
        expect(first.total).toBeGreaterThan(5);
        expect(value(host.getCalendarView({ state, calendar: ready, offset: 5, limit: 5, revision: first.revision })).items).toHaveLength(5);
        expect(host.getCalendarView({ state, calendar: ready, offset: 5, limit: 5 })).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
        expect(host.getCalendarView({ state, calendar: ready, offset: 0, limit: 101 })).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });

        await useTaskStore.getState().updateTask('t-rent', { title: 'Pay the rent' });
        expect(host.getCalendarView({ state, calendar: ready, offset: 5, limit: 5, revision: first.revision })).toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } });
        const edited = value(host.getCalendarView({ state, calendar: ready, offset: 0, limit: 5 }));
        expect(edited.revision).not.toBe(first.revision);


        vi.setSystemTime(new Date('2026-10-29T04:01:00.000Z'));
        const tomorrow = value(host.getCalendarView({ state, calendar: ready, offset: 0, limit: 100 }));
        expect(tomorrow.revision).not.toBe(edited.revision);
        expect(days(tomorrow).find((day) => day.isToday)?.key).toBe('2026-10-29');

        expect(value(host.getCalendarView({ state, offset: 0, limit: 5 })).revision).not.toBe(tomorrow.revision);
    });

    it('retries a failed composer save exactly: one task, and the retry finishes the save', async () => {
        freezeClock();
        const saveData = vi.fn().mockResolvedValue(undefined);
        const { host, recorder } = await openHost(scenario(), saveData);
        const opened = value(host.openCalendarComposer({ day: '2026-10-31', calendar: ready }));
        const composer = value(host.editCalendarComposer({ composer: opened.composer!.composer, edit: { type: 'title', title: 'Buy paint +Kitchen /due:2026-11-02' }, calendar: ready }));
        const input = { requestId: generateUUID(), action: { type: 'saveComposer' as const, composer: composer.composer }, calendar: ready };
        saveData.mockRejectedValue(new Error('disk unavailable'));

        expect(await host.runCalendarAction(input)).toMatchObject({ ok: false, error: { code: 'SAVE_FAILED', message: 'disk unavailable' } });
        expect(recorder.log.map(([name]) => name)).toEqual(['addProject', 'addTask']);

        saveData.mockResolvedValue(undefined);
        const retried = value(await host.runCalendarAction(input));
        expect(retried).toMatchObject({ changed: true, taskId: input.requestId.toLowerCase(), next: { viewMode: 'day', selectedDate: '2026-10-31' }, scrollToMinutes: 8 * 60 });
        expect(recorder.log.map(([name]) => name)).toEqual(['addProject', 'addTask']);
        const saved = saveData.mock.lastCall?.[0] as { tasks: { id: string; title: string; dueDate?: string; startTime?: string; projectId?: string }[]; projects: { id: string; title: string }[] };
        const kitchen = saved.projects.filter((project) => project.title === 'Kitchen');
        expect(kitchen).toHaveLength(1);

        expect(saved.tasks.find((task) => task.id === input.requestId.toLowerCase())).toMatchObject({
            title: 'Buy paint', dueDate: '2026-11-02', startTime: new Date(2026, 9, 31, 8).toISOString(), projectId: kitchen[0].id,
        });

        const saves = saveData.mock.calls.length;
        expect(value(await host.runCalendarAction(input))).toEqual(retried);
        expect(saveData).toHaveBeenCalledTimes(saves);
        expect(await host.runCalendarAction({ ...input, action: { type: 'completeTask', taskId: 't-rent', taskRevision: sheetRevision(host, 't-rent') } }))
            .toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
    });

    it('retries a failed move exactly: one write', async () => {
        freezeClock();
        const saveData = vi.fn().mockResolvedValue(undefined);
        const { host, recorder } = await openHost(scenario(), saveData);
        const input = {
            requestId: generateUUID(), action: { type: 'moveTask' as const, taskId: 't-standup', day: '2026-10-28', startMinutes: 640, durationMinutes: 30, taskRevision: sheetRevision(host, 't-standup') }, calendar: ready,
        };
        saveData.mockRejectedValue(new Error('disk unavailable'));
        expect(await host.runCalendarAction(input)).toMatchObject({ ok: false, error: { code: 'SAVE_FAILED' } });
        saveData.mockResolvedValue(undefined);

        expect(value(await host.runCalendarAction(input))).toMatchObject({ changed: true });
        expect(recorder.log).toEqual([['updateTask', 't-standup', { startTime: '2026-10-28T14:40:00.000Z' }]]);
    });

    it('never acknowledges a composer project without its task, and a retry adds the task to that project', async () => {
        freezeClock();
        const { host, recorder } = await openHost();
        const opened = value(host.openCalendarComposer({ day: '2026-10-31', calendar: ready })).composer!;
        const composer = value(host.editCalendarComposer({ composer: opened.composer, edit: { type: 'title', title: 'Pick paint +Kitchen' }, calendar: ready }));
        const input = { requestId: generateUUID(), action: { type: 'saveComposer' as const, composer: composer.composer }, calendar: ready };
        const addTask = useTaskStore.getState().addTask;
        useTaskStore.setState({ addTask: async () => ({ success: false, error: 'Task store refused' }) });
        expect(await host.runCalendarAction(input)).toMatchObject({ ok: false, error: { code: 'ACTION_FAILED', message: 'Task store refused' } });
        const kitchens = () => useTaskStore.getState()._allProjects.filter((project) => project.title === 'Kitchen');
        expect(kitchens()).toHaveLength(1);
        expect(useTaskStore.getState()._allTasks.some((task) => task.id === input.requestId.toLowerCase())).toBe(false);

        useTaskStore.setState({ addTask });
        expect(value(await host.runCalendarAction(input))).toMatchObject({ changed: true, taskId: input.requestId.toLowerCase() });
        expect(kitchens()).toHaveLength(1);
        expect(useTaskStore.getState()._tasksById.get(input.requestId.toLowerCase())).toMatchObject({ title: 'Pick paint', projectId: kitchens()[0].id });
        expect(recorder.log.map(([name]) => name)).toEqual(['addProject', 'addTask']);
    });

    it('names a composer\'s new project from the request: a replay after its task failed uses it, renamed since, and refuses it deleted', async () => {
        freezeClock();
        const { host } = await openHost();
        const save = (title: string, day: string) => {
            const opened = value(host.openCalendarComposer({ day, calendar: ready })).composer!;
            const composer = value(host.editCalendarComposer({ composer: opened.composer, edit: { type: 'title', title }, calendar: ready }));
            return { requestId: generateUUID(), action: { type: 'saveComposer' as const, composer: composer.composer }, calendar: ready };
        };
        const failTask = async (input: ReturnType<typeof save>) => {
            const addTask = useTaskStore.getState().addTask;
            useTaskStore.setState({ addTask: async () => ({ success: false, error: 'Task store refused' }) });
            expect(await host.runCalendarAction(input)).toMatchObject({ ok: false, error: { code: 'ACTION_FAILED' } });
            useTaskStore.setState({ addTask });
        };
        const projectNamed = (title: string) => useTaskStore.getState()._allProjects.find((project) => project.title === title)!;
        const made = () => useTaskStore.getState()._allProjects
            .filter((project) => !fixture.projects.some((seeded) => seeded.id === project.id))
            .map((project) => [project.id, project.title, Boolean(project.deletedAt)]);

        const input = save('Pick paint +Kitchen', '2026-10-31');
        const taskId = input.requestId.toLowerCase();
        const projectId = requestRowId(input.requestId, 'project:kitchen');
        await failTask(input);
        await useTaskStore.getState().updateProject(projectNamed('Kitchen').id, { title: 'Paint' });
        const replay = await replayAfterRestart((restarted) => restarted.runCalendarAction(input));
        expect(replay.result).toMatchObject({ ok: true, value: { changed: true, taskId } });
        expect(made()).toEqual([[projectId, 'Paint', false]]);
        expect(useTaskStore.getState()._tasksById.get(taskId)).toMatchObject({ title: 'Pick paint', projectId });

        expect(await replayAfterRestart((restarted) => restarted.runCalendarAction(input)))
            .toMatchObject({ result: { ok: true, value: { changed: false, taskId } }, wrote: false });


        const other = save('Hang shelf +Garage', '2026-10-30');
        await failTask(other);
        await useTaskStore.getState().deleteProject(projectNamed('Garage').id);
        const gone = await replayAfterRestart((restarted) => restarted.runCalendarAction(other));
        expect(gone).toMatchObject({ result: { ok: false, error: { code: 'STALE_REVISION' } }, wrote: false });
        expect(made()).toEqual([[projectId, 'Paint', false], [requestRowId(other.requestId, 'project:garage'), 'Garage', true]]);
        expect(useTaskStore.getState()._tasksById.has(other.requestId.toLowerCase())).toBe(false);
    });

    it('a replay takes the composer\'s own project, renamed since, over a project given its old name since', async () => {
        freezeClock();
        const { host } = await openHost();
        const opened = value(host.openCalendarComposer({ day: '2026-10-31', calendar: ready })).composer!;
        const composer = value(host.editCalendarComposer({ composer: opened.composer, edit: { type: 'title', title: 'Pick paint +Kitchen' }, calendar: ready }));
        const input = { requestId: generateUUID(), action: { type: 'saveComposer' as const, composer: composer.composer }, calendar: ready };
        const projectId = requestRowId(input.requestId, 'project:kitchen');
        const addTask = useTaskStore.getState().addTask;
        useTaskStore.setState({ addTask: async () => ({ success: false, error: 'Task store refused' }) });
        expect(await host.runCalendarAction(input)).toMatchObject({ ok: false, error: { code: 'ACTION_FAILED' } });
        useTaskStore.setState({ addTask });
        await useTaskStore.getState().updateProject(projectId, { title: 'Paint' });
        const newer = await useTaskStore.getState().addProject('Kitchen', '#94a3b8');
        const replay = await replayAfterRestart((restarted) => restarted.runCalendarAction(input));
        expect(replay.result).toMatchObject({ ok: true, value: { changed: true } });
        expect(useTaskStore.getState()._tasksById.get(input.requestId.toLowerCase())?.projectId).toBe(projectId);
        expect(useTaskStore.getState()._tasksById.get(input.requestId.toLowerCase())?.projectId).not.toBe(newer!.id);
    });

    it('lets a move that owes its save finish even when its slot is taken since', async () => {
        freezeClock();
        const saveData = vi.fn().mockResolvedValue(undefined);
        const { host, recorder } = await openHost(scenario(), saveData);
        const move = { type: 'moveTask' as const, taskId: 't-standup', day: '2026-10-28', startMinutes: 640, durationMinutes: 30, taskRevision: sheetRevision(host, 't-standup') };
        const input = { requestId: generateUUID(), action: move, calendar: ready };
        saveData.mockRejectedValue(new Error('disk unavailable'));
        expect(await host.runCalendarAction(input)).toMatchObject({ ok: false, error: { code: 'SAVE_FAILED' } });

        await useTaskStore.getState().updateTask('t-rent', { startTime: '2026-10-28T14:40:00.000Z', timeEstimate: '1hr' });
        expect(value(await host.runCalendarAction({ requestId: generateUUID(), action: { ...move, taskId: 't-plan', taskRevision: sheetRevision(host, 't-plan') }, calendar: ready })))
            .toMatchObject({ changed: false, toast: { title: 'Time conflict' } });
        saveData.mockResolvedValue(undefined);

        expect(value(await host.runCalendarAction(input))).toMatchObject({ changed: true });
        expect(recorder.log.filter(([name, id]) => name === 'updateTask' && id === 't-standup')).toHaveLength(1);
        const saved = saveData.mock.lastCall?.[0] as { tasks: { id: string; startTime?: string }[] };
        expect(saved.tasks.find((task) => task.id === 't-standup')?.startTime).toBe('2026-10-28T14:40:00.000Z');
    });

    it('refuses a replayed request ID whose task is not what the request writes', async () => {
        freezeClock();
        const { host, recorder } = await openHost();
        const eventRequest = generateUUID();
        value(await host.runCalendarAction({ requestId: eventRequest, action: { type: 'createTaskFromEvent', event: fixture.calendarEvents[0] }, calendar: ready }));
        const opened = value(host.openCalendarComposer({ at: new Date(2026, 9, 28, 5).toISOString(), calendar: ready })).composer!;
        const titled = value(host.editCalendarComposer({ composer: opened.composer, edit: { type: 'title', title: 'Early call' }, calendar: ready }));
        const composerRequest = generateUUID();
        value(await host.runCalendarAction({ requestId: composerRequest, action: { type: 'saveComposer', composer: titled.composer }, calendar: ready }));
        const writes = recorder.log.length;

        const restarted = createNativeHostContract();
        expect(await restarted.setLanguage({ storedLanguage: 'en', systemLocale: fixture.deviceLocale })).toMatchObject({ ok: true });
        expect(await restarted.activate({ writeSafetyReady: true })).toEqual({ ok: true, value: null });

        const later = { ...fixture.calendarEvents[0], start: '2026-10-29T13:15:00.000Z', end: '2026-10-29T14:00:00.000Z' };
        expect(await restarted.runCalendarAction({ requestId: eventRequest, action: { type: 'createTaskFromEvent', event: later }, calendar: ready }))
            .toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
        const sixOClock = value(restarted.editCalendarComposer({ composer: titled.composer, edit: { type: 'startTime', value: '06:00' }, calendar: ready }));
        expect(await restarted.runCalendarAction({ requestId: composerRequest, action: { type: 'saveComposer', composer: sixOClock.composer }, calendar: ready }))
            .toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });

        expect(value(await restarted.runCalendarAction({ requestId: eventRequest, action: { type: 'createTaskFromEvent', event: fixture.calendarEvents[0] }, calendar: ready })))
            .toMatchObject({ changed: false, taskId: eventRequest.toLowerCase() });
        expect(recorder.log).toHaveLength(writes);
    });

    it('refuses what the screen refuses without writing, and leaves the request ID free', async () => {
        freezeClock();
        const { host, recorder } = await openHost();

        setNativeReplayTokens('required');
        const requestId = generateUUID();

        const conflict = value(await host.runCalendarAction({
            requestId, action: { type: 'moveTask', taskId: 't-standup', day: '2026-10-28', startMinutes: 855, durationMinutes: 30, taskRevision: sheetRevision(host, 't-standup') }, calendar: ready,
        }));
        expect(conflict).toMatchObject({ changed: false, toast: { tone: 'warning', title: 'Time conflict' } });

        const composer = value(host.openCalendarComposer({ day: '2026-10-29', calendar: ready })).composer!;
        const titled = value(host.editCalendarComposer({ composer: composer.composer, edit: { type: 'title', title: 'Lunch /due:someday' }, calendar: ready }));
        const refused = value(await host.runCalendarAction({ requestId, action: { type: 'saveComposer', composer: titled.composer }, calendar: ready }));
        expect(refused.composer?.error).toBe('Invalid date command: /due:someday');
        expect(recorder.log).toEqual([]);
        expect(value(await host.runCalendarAction({ requestId, action: { type: 'completeTask', taskId: 't-rent', taskRevision: sheetRevision(host, 't-rent') }, calendar: ready }))).toMatchObject({ changed: true });

        const week = value(host.getCalendarView({ state: { viewMode: 'week', selectedDate: '2026-10-28', visibleMonth: '2026-10-28' }, calendar: ready, ...page }));
        const projected = items(week, 'allDay').find((item) => item.projected)!;
        expect(projected.pressable).toBe(true);
        expect(await host.runCalendarAction({ requestId: generateUUID(), action: { type: 'completeTask', taskId: projected.taskId!, taskRevision: projected.row!.taskRevision }, calendar: ready }))
            .toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });

        for (const action of [
            { type: 'moveTask', taskId: 't-standup', day: '2026-10-28', startMinutes: 640, durationMinutes: 30 },
            { type: 'unscheduleTask', taskId: 't-plan' },
            { type: 'completeTask', taskId: 't-review', taskRevision: '' },
            { type: 'deleteTask', taskId: 't-review', taskRevision: 7 },
        ]) {
            expect(await host.runCalendarAction({ requestId: generateUUID(), action: action as never, calendar: ready }))
                .toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
        }

        const { taskRevision: _dropped, ...older } = titled.composer;
        expect(await host.runCalendarAction({ requestId: generateUUID(), action: { type: 'saveComposer', composer: older as never }, calendar: ready }))
            .toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
        expect(value(host.getCalendarItemSheet({ taskId: projected.taskId!, state: week.state, calendar: ready }))).toMatchObject({ kind: 'projected', buttons: [{ id: 'ok' }] });
        const schedule = value(host.openCalendarComposer({ scheduleTaskId: 'n-email', day: '2026-10-28', calendar: ready }));
        expect(schedule.composer?.composer).toMatchObject({ mode: 'existing', selectedTaskId: 'n-email', startTimeValue: '10:00', taskRevision: storeRevision('n-email') });
        expect(schedule.composer?.timeLabels.start).toBe('10:00 AM');
    });

    it('writes nothing when a request that already landed is replayed after a restart', async () => {
        freezeClock();
        const { host, recorder } = await openHost();
        const composer = value(host.openCalendarComposer({ at: new Date(2026, 9, 28, 5).toISOString(), calendar: ready })).composer!;
        const titled = value(host.editCalendarComposer({ composer: composer.composer, edit: { type: 'title', title: 'Early call' }, calendar: ready }));
        const actions: [string, unknown][] = [
            [generateUUID(), { type: 'saveComposer', composer: titled.composer }],
            [generateUUID(), { type: 'moveTask', taskId: 't-standup', day: '2026-10-28', startMinutes: 640, durationMinutes: 30, taskRevision: sheetRevision(host, 't-standup') }],
            [generateUUID(), { type: 'unscheduleTask', taskId: 't-plan', taskRevision: sheetRevision(host, 't-plan') }],
            [generateUUID(), { type: 'completeTask', taskId: 't-rent', taskRevision: sheetRevision(host, 't-rent') }],
            [generateUUID(), { type: 'deleteTask', taskId: 't-review', taskRevision: sheetRevision(host, 't-review') }],
            [generateUUID(), { type: 'createTaskFromEvent', event: fixture.calendarEvents[0] }],
            [generateUUID(), { type: 'setViewMode', viewMode: 'week' }],
            [generateUUID(), { type: 'setShowCompleted', on: true }],
            [generateUUID(), { type: 'setWeekVisibleDays', days: 7 }],
        ];
        const run = (target: typeof host, requestId: string, action: unknown) => target.runCalendarAction({ requestId, action: action as never, calendar: ready });
        for (const [requestId, action] of actions) expect(value(await run(host, requestId, action))).toMatchObject({ changed: true });
        const writes = recorder.log.length;
        expect(recorder.log.map(([name]) => name)).toEqual([
            'addTask', 'updateTask', 'updateTask', 'updateTask', 'deleteTask', 'addTask', 'updateSettings', 'updateSettings', 'updateSettings',
        ]);
        expect(recorder.log[5]).toEqual(['addTask', 'Team sync', {
            status: 'next', startTime: '2026-10-28T13:15:00.000Z', timeEstimate: 'custom:45', location: 'Room 4', description: 'Calendar: Work calendar',
        }]);

        const restarted = createNativeHostContract();
        expect(await restarted.setLanguage({ storedLanguage: 'en', systemLocale: fixture.deviceLocale })).toMatchObject({ ok: true });
        expect(await restarted.activate({ writeSafetyReady: true })).toEqual({ ok: true, value: null });
        for (const [requestId, action] of actions) expect(value(await run(restarted, requestId, action))).toMatchObject({ changed: false });
        expect(recorder.log).toHaveLength(writes);
    });

    it('refuses a move, Remove from calendar, Done, Delete or a scheduled existing task replayed after a restart once the task changed since', async () => {
        freezeClock();
        const { host } = await openHost();

        const day = value(host.getCalendarView({ state: { ...week, viewMode: 'day' }, calendar: ready, ...page }));
        const standup = items(day, 'timed').find((item) => item.taskId === 't-standup')!.row!.taskRevision;
        expect([standup, sheetRevision(host, 't-plan')]).toEqual([storeRevision('t-standup'), storeRevision('t-plan')]);
        const scheduling = value(host.openCalendarComposer({ scheduleTaskId: 'n-email', day: '2026-10-28', calendar: ready })).composer!;
        expect(scheduling.composer.taskRevision).toBe(storeRevision('n-email'));

        const existing = value(host.openCalendarComposer({ at: new Date(2026, 9, 31, 8).toISOString(), mode: 'existing', calendar: ready })).composer!;
        expect(existing.composer.taskRevision).toBeNull();
        const chosen = value(host.editCalendarComposer({ composer: existing.composer, edit: { type: 'selectTask', taskId: 'n-plumber' }, calendar: ready }));
        expect(chosen.composer.taskRevision).toBe(storeRevision('n-plumber'));
        expect(value(host.editCalendarComposer({ composer: chosen.composer, edit: { type: 'query', query: 'pack' }, calendar: ready })).composer.taskRevision).toBeNull();

        const later = '2026-10-28T20:00:00.000Z';
        const requests: [Record<string, unknown>, () => Promise<unknown>, () => unknown][] = [
            [{ type: 'moveTask', taskId: 't-standup', day: '2026-10-28', startMinutes: 640, durationMinutes: 30, taskRevision: standup },
                () => useTaskStore.getState().updateTask('t-standup', { startTime: later }), () => useTaskStore.getState()._tasksById.get('t-standup')?.startTime],
            [{ type: 'unscheduleTask', taskId: 't-plan', taskRevision: sheetRevision(host, 't-plan') },
                () => useTaskStore.getState().updateTask('t-plan', { startTime: '2026-10-29' }), () => useTaskStore.getState()._tasksById.get('t-plan')?.startTime],
            [{ type: 'completeTask', taskId: 't-rent', taskRevision: sheetRevision(host, 't-rent') },
                () => useTaskStore.getState().updateTask('t-rent', { status: 'next' }), () => useTaskStore.getState()._tasksById.get('t-rent')?.status],
            [{ type: 'deleteTask', taskId: 't-review', taskRevision: sheetRevision(host, 't-review') },
                () => useTaskStore.getState().restoreTask('t-review'), () => useTaskStore.getState()._tasksById.get('t-review')?.deletedAt ?? null],
            [{ type: 'saveComposer', composer: scheduling.composer },
                () => useTaskStore.getState().updateTask('n-email', { startTime: later }), () => useTaskStore.getState()._tasksById.get('n-email')?.startTime],
        ];
        for (const [action, change, read] of requests) {
            const input = { requestId: generateUUID(), action: action as never, calendar: ready };
            expect(value(await host.runCalendarAction(input))).toMatchObject({ changed: true });
            await change();
            const kept = read();
            const { result, wrote } = await replayAfterRestart((restarted) => restarted.runCalendarAction(input));
            expect(result).toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } });
            expect(wrote).toBe(false);
            expect(read()).toEqual(kept);
        }
    });

    it('answers a composer task, an event task and the view settings replayed after a restart, and keeps a later change', async () => {
        freezeClock();
        const { host } = await openHost();
        const opened = value(host.openCalendarComposer({ at: new Date(2026, 9, 28, 5).toISOString(), calendar: ready })).composer!;
        const titled = value(host.editCalendarComposer({ composer: opened.composer, edit: { type: 'title', title: 'Early call' }, calendar: ready }));

        for (const action of [{ type: 'saveComposer', composer: titled.composer }, { type: 'createTaskFromEvent', event: fixture.calendarEvents[0] }]) {
            const input = { requestId: generateUUID(), action: action as never, calendar: ready };
            const taskId = input.requestId.toLowerCase();
            expect(value(await host.runCalendarAction(input))).toMatchObject({ changed: true, taskId });
            await useTaskStore.getState().updateTask(taskId, { title: 'Renamed since' });
            const { result, wrote } = await replayAfterRestart((restarted) => restarted.runCalendarAction(input));
            expect(result).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
            expect(wrote).toBe(false);
            expect(useTaskStore.getState()._tasksById.get(taskId)?.title).toBe('Renamed since');
        }

        const settings: [Record<string, unknown>, Record<string, unknown>][] = [
            [{ type: 'setViewMode', viewMode: 'week' }, { weekVisibleDays: 3 }],
            [{ type: 'setShowCompleted', on: true }, { viewMode: 'day' }],
            [{ type: 'setWeekVisibleDays', days: 7 }, { showCompleted: false }],
        ];
        for (const [action, change] of settings) {
            const input = { requestId: generateUUID(), action: action as never, calendar: ready };
            expect(value(await host.runCalendarAction(input))).toMatchObject({ changed: true });
            await useTaskStore.getState().updateSettings({ calendar: { ...useTaskStore.getState().settings.calendar, ...change } });
            const kept = useTaskStore.getState().settings.calendar;
            const { result, wrote } = await replayAfterRestart((restarted) => restarted.runCalendarAction(input));
            expect(result).toMatchObject({ ok: true, value: { changed: false } });
            expect(wrote).toBe(false);
            expect(useTaskStore.getState().settings.calendar).toEqual(kept);
        }
    });

    it('is NOT_READY until storage is activated', async () => {
        setStorageAdapter(noopStorage);
        const host = createNativeHostContract();
        const notReady = { ok: false, error: { code: 'NOT_READY' } };
        expect(host.getCalendarView({ offset: 0, limit: 1 })).toMatchObject(notReady);
        expect(host.getCalendarItemSheet({ taskId: 't-rent' })).toMatchObject(notReady);
        expect(host.openCalendarComposer({ day: '2026-10-28' })).toMatchObject(notReady);
        expect(host.editCalendarComposer({ composer: {} as never, edit: { type: 'title', title: 'x' } })).toMatchObject(notReady);
        expect(await host.runCalendarAction({ requestId: generateUUID(), action: { type: 'completeTask', taskId: 't-rent', taskRevision: 'r' } })).toMatchObject(notReady);
    });
});
