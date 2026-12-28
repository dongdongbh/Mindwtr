import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { flushPendingSave, resetForTests, setStorageAdapter, useTaskStore } from './store';
import type { AppData, Task } from './types';
import { undoTaskDates, updateTaskDatesWithUndo } from './undo-task-dates';

const AT = '2026-01-01T00:00:00.000Z';
const pad = (n: number) => String(n).padStart(2, '0');
const day = (days: number) => {
    const now = new Date();
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const task = (fields: Partial<Task> = {}, id = 'a'): Task => ({
    id, title: `Title ${id}`, status: 'next', tags: [], contexts: [], pushCount: 0, createdAt: AT, updatedAt: AT, rev: 1, revBy: 'device-a', ...fields,
} as Task);
const stored = (id = 'a') => useTaskStore.getState()._tasksById.get(id)!;
const content = () => {
    const { rev: _rev, revBy: _revBy, updatedAt: _updatedAt, ...rest } = stored();
    return JSON.parse(JSON.stringify({ ...rest, isFocusedToday: rest.isFocusedToday === true }));
};

async function load(tasks: Task[], settings: AppData['settings'] = {}) {
    await flushPendingSave();
    resetForTests();
    let saved = { tasks, projects: [], sections: [], areas: [], people: [], settings: { deviceId: 'device-a', ...settings } } as AppData;
    setStorageAdapter({
        getData: async () => JSON.parse(JSON.stringify(saved)),
        saveData: async (next) => { saved = JSON.parse(JSON.stringify(next)); },
    });
    useTaskStore.setState({ tasks: [], _allTasks: [], _tasksById: new Map() });
    await useTaskStore.getState().fetchData({ throwOnError: true });
    await flushPendingSave();
}
const change = async (updates: Partial<Task>) => {
    const result = await updateTaskDatesWithUndo('a', updates);
    expect(result.success).toBe(true);
    return result.undo!;
};

describe('undo a quick date change (#1728)', () => {
    beforeEach(() => resetForTests());
    afterEach(async () => { await flushPendingSave(); resetForTests(); });

    const roundTrips: [string, Partial<Task>, Partial<Task>][] = [
        ['a due date with its time', { dueDate: `${day(3)}T09:30` }, { dueDate: day(9) }],
        ['an empty due date', {}, { dueDate: day(2) }],
        ['a cleared due date with a relative start', { dueDate: day(10), startTime: day(7), relativeStartOffset: { amount: -3, unit: 'day' } }, { dueDate: undefined }],
        ['a later due date that raised the push count', { dueDate: day(3), pushCount: 2 }, { dueDate: day(9) }],
        ['an earlier due date, whose return does not count as a push', { dueDate: day(9), pushCount: 2 }, { dueDate: day(3) }],
        ['a due date that moved a relative start', { dueDate: day(10), startTime: day(7), relativeStartOffset: { amount: -3, unit: 'day' } }, { dueDate: day(15) }],
        ['a start date that ended a relative start', { dueDate: day(10), startTime: day(7), relativeStartOffset: { amount: -3, unit: 'day' } }, { startTime: day(5) }],
        ['a start date that does not match its relative start', { dueDate: day(20), startTime: day(1) }, { startTime: day(5) }],
        ['a start date that made an Inbox task Next', { status: 'inbox', boardOrder: 4 }, { startTime: day(4) }],
        ['a cleared start date on an Inbox task', { status: 'inbox', startTime: day(4) }, { startTime: undefined }],
        ['a start date that removed the star', { status: 'waiting', isFocusedToday: true, focusOrder: 3 }, { startTime: day(4) }],
        ['a start date that cleared the Focus order', { isFocusedToday: true, focusOrder: 3 }, { startTime: day(4) }],
        ['a review date', { reviewAt: day(-1), dueDate: day(3) }, { reviewAt: day(6) }],
        ['both dates at once', { startTime: day(1), dueDate: day(3) }, { startTime: day(4), dueDate: day(8) }],
    ];
    for (const [name, fields, updates] of roundTrips) {
        it(`restores ${name}`, async () => {
            await load([task(fields)]);
            const before = content();
            const undo = await change(updates);
            expect(content()).not.toEqual(before);
            const revision = stored().rev!;
            expect(await undoTaskDates('a', undo)).toEqual({ success: true });
            expect(content()).toEqual(before);
            expect(stored().rev).toBeGreaterThan(revision);
        });
    }

    it('keeps the exact old start date when it does not follow from the old relative start', async () => {
        await load([task({ dueDate: day(20), startTime: day(1), relativeStartOffset: { amount: -3, unit: 'day' } })]);
        const undo = await change({ startTime: day(5) });
        await undoTaskDates('a', undo);
        expect(stored().startTime).toBe(day(1));
    });

    it('leaves edits to other fields and dates alone', async () => {
        await load([task({ dueDate: day(3) })]);
        const undo = await change({ dueDate: day(9) });
        await useTaskStore.getState().updateTask('a', { title: 'Renamed', reviewAt: day(2), status: 'waiting' });
        expect(await undoTaskDates('a', undo)).toEqual({ success: true });
        expect(stored()).toMatchObject({ title: 'Renamed', reviewAt: day(2), status: 'waiting', dueDate: day(3) });
    });

    it('changes nothing when that date changed again, or the task is gone', async () => {
        await load([task({ startTime: day(1), dueDate: day(3) })]);
        const undo = await change({ startTime: day(2), dueDate: day(9) });
        await useTaskStore.getState().updateTask('a', { dueDate: day(12) });
        const before = stored();
        expect(await undoTaskDates('a', undo)).toMatchObject({ success: false, error: expect.stringMatching(/^STALE_REVISION/) });
        expect(stored()).toBe(before);
        await useTaskStore.getState().deleteTask('a');
        expect(await undoTaskDates('a', undo)).toMatchObject({ success: false });
    });

    it('restores the date without the star when Focus is full', async () => {
        await load([task({ status: 'waiting', isFocusedToday: true }), task({}, 'b')], { gtd: { focusTaskLimit: 1 } } as AppData['settings']);
        const undo = await change({ startTime: day(4) });
        expect(stored().isFocusedToday).toBe(false);
        expect(await useTaskStore.getState().updateTask('b', { isFocusedToday: true })).toMatchObject({ success: true });
        expect(await undoTaskDates('a', undo)).toEqual({ success: true });
        expect(stored().startTime).toBeUndefined();
        expect(stored().isFocusedToday).toBe(false);
        expect(stored('b').isFocusedToday).toBe(true);
    });

    it('restores the date without the star when a deferred starred task gave its Focus place away', async () => {
        await load([task({ isFocusedToday: true, focusOrder: 3 }), task({}, 'b')], { gtd: { focusTaskLimit: 1 } } as AppData['settings']);
        const undo = await change({ startTime: day(1) });
        expect(stored().isFocusedToday).toBe(true);
        expect(await useTaskStore.getState().updateTask('b', { isFocusedToday: true })).toMatchObject({ success: true });
        expect(await undoTaskDates('a', undo)).toEqual({ success: true });
        expect(stored().startTime).toBeUndefined();
        expect(stored().isFocusedToday).toBe(false);
        expect(stored().focusOrder).toBeUndefined();
        expect(stored('b').isFocusedToday).toBe(true);
    });

    it('keeps the star of a task that waits for its start date when Focus is full', async () => {
        await load([task({ isFocusedToday: true, startTime: day(1) }), task({ isFocusedToday: true }, 'b')], { gtd: { focusTaskLimit: 1 } } as AppData['settings']);
        const undo = await change({ startTime: day(4) });
        expect(await undoTaskDates('a', undo)).toEqual({ success: true });
        expect(stored()).toMatchObject({ startTime: day(1), isFocusedToday: true });
    });

    it('writes nothing and offers no Undo when the value stays the same', async () => {
        await load([task({ dueDate: day(3) })]);
        const before = stored();
        expect(await updateTaskDatesWithUndo('a', { dueDate: day(3) })).toEqual({ success: true });
        expect(await updateTaskDatesWithUndo('a', { reviewAt: undefined })).toEqual({ success: true });
        expect(stored()).toBe(before);
    });

    it('a second Undo after a finished one writes nothing', async () => {
        await load([task({ dueDate: day(3) })]);
        const undo = await change({ dueDate: day(9) });
        await undoTaskDates('a', undo);
        const before = stored();
        expect(await undoTaskDates('a', undo)).toEqual({ success: true });
        expect(stored()).toBe(before);
    });
});
