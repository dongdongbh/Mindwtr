import { describe, expect, it } from 'vitest';
import { createNativeHostContract, type NativeHostResult } from './native-host-contract';
import type { NativeTaskDates } from './native-host-contract-task-swipe';
import { taskRevisionOf } from './native-request-receipts';
import { flushPendingSave, resetForTests, setStorageAdapter, useTaskStore } from './store';
import type { AppData, Task } from './types';
import { generateUUID } from './uuid';

const value = <T,>(result: NativeHostResult<T>): T => {
    if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
    return result.value;
};
const NOW = new Date().toISOString();
const task = (id: string, status: Task['status'], fields: Partial<Task> = {}): Task => ({
    id, title: `Title ${id}`, status, tags: [], contexts: [], createdAt: NOW, updatedAt: NOW, rev: 1, revBy: 'device-a', ...fields,
} as Task);
const pad = (n: number) => String(n).padStart(2, '0');
const dayOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

async function openHost(data: Partial<AppData>) {
    await flushPendingSave();
    resetForTests();
    let saved = { tasks: [], projects: [], sections: [], areas: [], people: [], settings: { deviceId: 'device-a' }, ...data };
    setStorageAdapter({
        getData: async () => JSON.parse(JSON.stringify(saved)),
        saveData: async (next) => { saved = JSON.parse(JSON.stringify(next)); },
    });
    useTaskStore.setState({ error: null, persistenceFailure: null, isLoading: false, editLockCount: 0,
        tasks: [], _allTasks: [], projects: [], _allProjects: [] } as never);
    await useTaskStore.getState().fetchData({ throwOnError: true });
    await flushPendingSave();
    const host = createNativeHostContract();
    value(await host.setLanguage({ storedLanguage: 'en', systemLocale: 'en-US' }));
    value(await host.activate({ writeSafetyReady: true }));
    return host;
}
const stored = (id: string) => useTaskStore.getState()._tasksById.get(id)!;

describe('native host contract: swipe tray', () => {
    it('gives each status its RN tray in screen order, Remove from focus on a starred row (#1464)', async () => {
        const host = await openHost({});
        const { trays } = value(host.getTaskRowSwipeTrays());
        const ids = (key: string) => [trays[key].swipeRight.map((a) => a.id), trays[key].swipeLeft.map((a) => a.id)];
        for (const status of ['inbox', 'next', 'waiting', 'someday']) expect(ids(status)).toEqual([['done', 'focus'], ['organize', 'dates', 'delete']]);
        expect(ids('done')).toEqual([['restore'], ['organize', 'delete']]);
        expect(ids('reference')).toEqual([['next'], ['organize', 'delete']]);
        expect(ids('archived')).toEqual([['done'], ['delete']]);
        expect(trays.next.swipeRight.map((a) => a.label)).toEqual(['Done', 'Focus']);
        expect(trays['next:focused'].swipeRight[1]).toMatchObject({ label: 'Remove from focus', focused: true });
        expect(trays.next.swipeLeft.map((a) => a.label)).toEqual(['Organize', 'Dates…', 'Delete']);
    });

    it('gives a row that shows its star button a tray without the swipe Focus', async () => {
        const host = await openHost({});
        const { trays } = value(host.getTaskRowSwipeTrays());
        for (const status of ['inbox', 'next', 'waiting', 'someday']) {
            for (const key of [`${status}:rowStar`, `${status}:focused:rowStar`]) {
                expect(trays[key].swipeRight.map((a) => a.id)).toEqual(['done']);
                expect(trays[key].swipeLeft).toEqual(trays[status].swipeLeft);
            }
            expect(trays[status].swipeRight.map((a) => a.id)).toEqual(['done', 'focus']);
        }
        for (const status of ['done', 'reference', 'archived']) expect(trays[`${status}:rowStar`]).toEqual(trays[status]);
    });

    it('reads one iOS row tray without the swipe Focus when the row shows its star button', async () => {
        const host = await openHost({});
        const flags = { status: 'next' as const, isFocusedToday: true, selectionMode: false, interactionDisabled: false };
        expect(value(host.getTaskRowSwipeActions({ ...flags, rowShowsFocusStar: true })).swipeRight.map((a) => a.id)).toEqual(['done']);
        expect(value(host.getTaskRowSwipeActions({ ...flags, rowShowsFocusStar: false })).swipeRight.map((a) => a.id)).toEqual(['done', 'focus']);
        const missing = host.getTaskRowSwipeActions(flags as Parameters<typeof host.getTaskRowSwipeActions>[0]);
        expect(missing.ok ? '' : missing.error.code).toBe('INVALID_INPUT');
        const wrongType = host.getTaskRowSwipeActions({ ...flags, rowShowsFocusStar: 1 as unknown as boolean });
        expect(wrongType.ok ? '' : wrongType.error.code).toBe('INVALID_INPUT');
    });

    it('Focus on an Inbox task stars it and makes it Next in one write; a second Focus unstars (RN toggleFocus(true))', async () => {
        const host = await openHost({ tasks: [task('a', 'inbox')] });
        expect(value(await host.setTaskSwipeFocus({ requestId: generateUUID(), taskId: 'a', taskRevision: taskRevisionOf(stored('a')) })))
            .toEqual({ id: 'a', focused: true });
        expect(stored('a')).toMatchObject({ status: 'next', isFocusedToday: true });
        expect(value(await host.setTaskSwipeFocus({ requestId: generateUUID(), taskId: 'a', taskRevision: taskRevisionOf(stored('a')) })))
            .toEqual({ id: 'a', focused: false });
        expect(stored('a').isFocusedToday).toBeFalsy();
        expect(stored('a').status).toBe('next');
    });

    it('a refused Focus writes nothing and answers RN\'s warning words; a stale row is refused', async () => {
        const host = await openHost({ tasks: [task('a', 'inbox'), task('b', 'next', { isFocusedToday: true })],
            settings: { deviceId: 'device-a', gtd: { focusTaskLimit: 1 } } as AppData['settings'] });
        const before = taskRevisionOf(stored('a'));
        const reply = value(await host.setTaskSwipeFocus({ requestId: generateUUID(), taskId: 'a', taskRevision: before }));
        expect(reply).toMatchObject({ blockedTitle: 'Focus' });
        expect((reply as { blocked: string }).blocked).not.toBe('');
        expect(stored('a')).toMatchObject({ status: 'inbox' });
        expect(taskRevisionOf(stored('a'))).toBe(before);
        const stale = await host.setTaskSwipeFocus({ requestId: generateUUID(), taskId: 'b', taskRevision: 'old' });
        expect(stale.ok ? '' : stale.error.code).toBe('STALE_REVISION');
    });

    it('the Dates sheet shows the task\'s dates, the editor\'s quick dates, and RN\'s start-after-due warning', async () => {
        const host = await openHost({ tasks: [task('a', 'next', { dueDate: '2030-05-10' })] });
        const { sheet } = value(host.getTaskDatesSheet({ taskId: 'a' }));
        expect(sheet).toMatchObject({ title: 'Task dates', cancel: 'Cancel', save: 'Save', base: { startTime: '', dueDate: '2030-05-10' } });
        expect(sheet.fields.map((f) => f.label)).toEqual(['Start Date', 'Due Date']);
        expect(sheet.fields[0]).toMatchObject({ value: 'Not set', pickerStart: dayOf(new Date()) });
        expect(sheet.fields[1].pickerStart).toBe('2030-05-10');
        expect(sheet.fields[0].quickDates.map((q) => q.label)).toContain('Tomorrow');
        expect(sheet.issue).toBe('');
        const later = value(host.getTaskDatesSheet({ taskId: 'a', base: sheet.base, draft: sheet.base, pick: { field: 'startTime', day: '2030-06-01' } })).sheet;
        expect(later.draft).toEqual({ startTime: '2030-06-01', dueDate: '2030-05-10' });
        expect(later.base).toEqual(sheet.base);
        expect(later.issue).toBe('Starts after due date');
        expect(stored('a').startTime).toBeUndefined();
    });

    it('Save sends the editor\'s patch: a start date on an Inbox task makes it Next, and a sync rename is kept', async () => {
        const host = await openHost({ tasks: [task('a', 'inbox')] });
        const { sheet } = value(host.getTaskDatesSheet({ taskId: 'a' }));
        const tomorrow = sheet.fields[0].quickDates.find((q) => q.label === 'Tomorrow')!.value;
        await useTaskStore.getState().updateTask('a', { title: 'Renamed elsewhere' });
        expect(value(await host.saveTaskDates({ requestId: generateUUID(), taskId: 'a', base: sheet.base, draft: { startTime: tomorrow, dueDate: '' } })))
            .toMatchObject({ id: 'a', changed: true });
        expect(stored('a')).toMatchObject({ title: 'Renamed elsewhere', startTime: tomorrow, status: 'next' });
    });

    const saveDates = async (host: Awaited<ReturnType<typeof openHost>>, base: NativeTaskDates, draft: NativeTaskDates, defer?: { refocus: boolean }) => {
        const requestId = generateUUID();
        const saved = value(await host.saveTaskDates({ requestId, taskId: 'a', base, draft, ...(defer ? { defer } : {}) }));
        expect(saved).toEqual({ id: 'a', changed: true, toast: { title: 'Title a', message: 'Dates updated', undoLabel: 'Undo' } });
        return requestId;
    };
    const undoDates = async (host: Awaited<ReturnType<typeof openHost>>, undoOf: string, requestId = generateUUID()) => {
        const result = await host.saveTaskDates({ requestId, taskId: 'a', undoOf });
        return result.ok ? result.value : result.error.code;
    };

    it('undoOf restores the dates of that save and all that the save changed, once (#1728)', async () => {
        const host = await openHost({ tasks: [task('a', 'inbox', { dueDate: '2030-05-10T09:30' })] });
        const { base } = value(host.getTaskDatesSheet({ taskId: 'a' })).sheet;
        const undoOf = await saveDates(host, base, { startTime: '2030-05-01', dueDate: '2030-05-12' });
        expect(stored('a').status).toBe('next');
        const requestId = generateUUID();
        expect(await undoDates(host, undoOf, requestId)).toEqual({ id: 'a', changed: true });
        expect(stored('a')).toMatchObject({ status: 'inbox', dueDate: '2030-05-10T09:30' });
        expect(stored('a').startTime).toBeUndefined();
        const undone = stored('a');
        expect(await undoDates(host, undoOf, requestId)).toEqual({ id: 'a', changed: true });
        expect(await undoDates(host, undoOf)).toEqual({ id: 'a', changed: false });
        expect(stored('a')).toBe(undone);
    });

    it('undoOf after a defer restores the star and its place, or only the date when Focus is full (#1728)', async () => {
        for (const focusIsFull of [false, true]) {
            const host = await openHost({ tasks: [task('a', 'waiting', { isFocusedToday: true, focusOrder: 3 }), task('b', 'next')],
                settings: { deviceId: 'device-a', gtd: { focusTaskLimit: 1 } } as AppData['settings'] });
            const undoOf = await saveDates(host, { startTime: '', dueDate: '' }, { startTime: '2030-05-01', dueDate: '' }, { refocus: false });
            expect(stored('a').isFocusedToday).toBe(false);
            if (focusIsFull) await useTaskStore.getState().updateTask('b', { isFocusedToday: true });
            expect(await undoDates(host, undoOf)).toEqual({ id: 'a', changed: true });
            expect(stored('a').startTime).toBeUndefined();
            expect(stored('a').isFocusedToday === true).toBe(!focusIsFull);
            if (!focusIsFull) expect(stored('a').focusOrder).toBe(3);
        }
    });

    it('undoOf is refused after that date changed again, and leaves other edits alone (#1728)', async () => {
        const base = { startTime: '', dueDate: '2030-05-10' };
        const changed = { startTime: '', dueDate: '2030-05-12' };
        const host = await openHost({ tasks: [task('a', 'next', { dueDate: base.dueDate })] });
        const first = await saveDates(host, base, changed);
        await useTaskStore.getState().updateTask('a', { description: 'Later note', startTime: '2030-05-02' });
        expect(await undoDates(host, first)).toEqual({ id: 'a', changed: true });
        expect(stored('a')).toMatchObject({ description: 'Later note', startTime: '2030-05-02', dueDate: base.dueDate });

        const second = await saveDates(host, { ...base, startTime: '2030-05-02' }, { ...changed, startTime: '2030-05-02' });
        await useTaskStore.getState().updateTask('a', { dueDate: '2030-07-01' });
        const before = stored('a');
        expect(await host.saveTaskDates({ requestId: generateUUID(), taskId: 'a', undoOf: second })).toEqual({ ok: false, error: {
            code: 'STALE_REVISION', message: 'Dates changed since this edit. Undo was skipped.', userText: 'Dates changed since this edit. Undo was skipped.',
        } });
        expect(await undoDates(host, generateUUID())).toBe('STALE_REVISION');
        expect(stored('a')).toBe(before);
    });

    it('undoOf stands alone in its request, and names a save of the same task (#1728)', async () => {
        const host = await openHost({ tasks: [task('a', 'next'), task('b', 'next')] });
        const dates = { startTime: '', dueDate: '' };
        const undoOf = await saveDates(host, dates, { startTime: '', dueDate: '2030-05-12' });
        const requestId = generateUUID();
        for (const request of [
            { undoOf: 'not-a-uuid' }, { undoOf: requestId }, { undoOf, base: dates, draft: dates }, { undoOf, defer: { refocus: false } },
        ]) {
            const refused = await host.saveTaskDates({ requestId, taskId: 'a', ...request } as never);
            expect(refused.ok ? '' : refused.error.code).toBe('INVALID_INPUT');
        }
        const other = await host.saveTaskDates({ requestId: generateUUID(), taskId: 'b', undoOf });
        expect(other.ok ? '' : other.error.code).toBe('STALE_REVISION');
        expect(stored('a').dueDate).toBe('2030-05-12');
    });

    it('a save offers Undo also with the desktop switch for Undo notifications off (#1728)', async () => {
        const host = await openHost({ tasks: [task('a', 'next')], settings: { deviceId: 'device-a', undoNotificationsEnabled: false } as AppData['settings'] });
        expect(value(await host.saveTaskDates({ requestId: generateUUID(), taskId: 'a', base: { startTime: '', dueDate: '' }, draft: { startTime: '', dueDate: '2030-05-12' } })))
            .toMatchObject({ id: 'a', changed: true, toast: { message: 'Dates updated', undoLabel: 'Undo' } });
    });

    it('Save with no change writes nothing; dates changed since the sheet opened are refused', async () => {
        const host = await openHost({ tasks: [task('a', 'next', { dueDate: '2030-05-10' })] });
        const { sheet } = value(host.getTaskDatesSheet({ taskId: 'a' }));
        const before = taskRevisionOf(stored('a'));
        expect(value(await host.saveTaskDates({ requestId: generateUUID(), taskId: 'a', base: sheet.base, draft: sheet.base })))
            .toEqual({ id: 'a', changed: false });
        expect(taskRevisionOf(stored('a'))).toBe(before);
        await useTaskStore.getState().updateTask('a', { dueDate: '2030-07-01' });
        const stale = await host.saveTaskDates({ requestId: generateUUID(), taskId: 'a', base: sheet.base, draft: { startTime: '', dueDate: '' } });
        expect(stale.ok ? '' : stale.error.code).toBe('STALE_REVISION');
        expect(stored('a').dueDate).toBe('2030-07-01');
    });

    it('No date clears a due date', async () => {
        const host = await openHost({ tasks: [task('a', 'next', { dueDate: '2030-05-10' })] });
        const { sheet } = value(host.getTaskDatesSheet({ taskId: 'a' }));
        const noDate = sheet.fields[1].quickDates.at(-1)!;
        expect(noDate).toMatchObject({ label: 'No date', value: '' });
        value(await host.saveTaskDates({ requestId: generateUUID(), taskId: 'a', base: sheet.base, draft: { startTime: '', dueDate: noDate.value } }));
        expect(stored('a').dueDate).toBeUndefined();
    });

    it('a draft date that is neither empty nor a date is refused, and nothing is written', async () => {
        const host = await openHost({ tasks: [task('a', 'next', { dueDate: '2030-05-10' })] });
        const { sheet } = value(host.getTaskDatesSheet({ taskId: 'a' }));
        const before = taskRevisionOf(stored('a'));
        for (const dueDate of ['tomorrow', '2030-13-40', 'x'.repeat(20)]) {
            const read = host.getTaskDatesSheet({ taskId: 'a', base: sheet.base, draft: { startTime: '', dueDate } });
            expect(read.ok ? '' : read.error.code).toBe('INVALID_INPUT');
            const saved = await host.saveTaskDates({ requestId: generateUUID(), taskId: 'a', base: sheet.base, draft: { startTime: '', dueDate } });
            expect(saved.ok ? '' : saved.error.code).toBe('INVALID_INPUT');
        }
        expect(taskRevisionOf(stored('a'))).toBe(before);
        expect(value(host.getTaskDatesSheet({ taskId: 'a', base: sheet.base, draft: { startTime: '2030-05-01T09:30', dueDate: '' } })).sheet.draft)
            .toEqual({ startTime: '2030-05-01T09:30', dueDate: '' });
    });
});

describe('native host contract: Focus row Start Date menu (RN focus.tsx openDeferMenu)', () => {
    const offset = (days: number) => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days); };
    const pp = (d: Date) => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' }).format(d);

    it('offers RN\'s choices only to starred or Next tasks that can start tomorrow, with RN\'s toast words', async () => {
        const host = await openHost({ tasks: [
            task('free', 'waiting', { isFocusedToday: true }),
            task('soon', 'next', { dueDate: dayOf(offset(3)) }),
            task('today', 'next', { startTime: dayOf(offset(0)) }),
            task('due', 'next', { dueDate: dayOf(offset(0)) }),
            task('plain', 'waiting'),
        ] });
        const { defer: menus } = value(host.getFocusRowMenus({ deferIds: ['free', 'soon', 'today', 'due', 'plain', 'gone'], reviewIds: [] }));
        expect(Object.keys(menus).sort()).toEqual(['free', 'soon', 'today']);
        expect(menus.free).toMatchObject({ title: 'Start Date', message: 'Title free', cancel: 'Cancel',
            custom: { label: 'Custom…', min: dayOf(offset(1)), max: null } });
        expect(menus.free.options).toEqual([
            { id: 'today', label: 'Today', draft: { startTime: dayOf(offset(0)), dueDate: '' }, refocus: false, toast: { title: 'Title free', message: 'Start Date: Today' } },
            { id: 'tomorrow', label: 'Tomorrow', draft: { startTime: dayOf(offset(1)), dueDate: '' }, refocus: true, toast: { title: 'Title free', message: `Defer until ${pp(offset(1))}` } },
            { id: 'nextWeek', label: 'Next week', draft: { startTime: dayOf(offset(7)), dueDate: '' }, refocus: true, toast: { title: 'Title free', message: `Defer until ${pp(offset(7))}` } },
        ]);
        expect(menus.soon.options.map((o) => [o.id, o.refocus])).toEqual([['today', false], ['tomorrow', false]]);
        expect(menus.soon.custom.max).toBe(dayOf(offset(3)));
        expect(menus.today.options.map((o) => o.id)).toEqual(['tomorrow', 'nextWeek']);
    });

    it('a Review Due row with a review date gets RN\'s Mark reviewed menu with core\'s actions; one without falls back to Start Date', async () => {
        const host = await openHost({ tasks: [
            task('r', 'waiting', { reviewAt: dayOf(offset(-1)) }),
            task('w-due', 'waiting', { dueDate: dayOf(offset(0)) }),
            task('w-future-review', 'waiting', { dueDate: dayOf(offset(0)), reviewAt: dayOf(offset(5)) }),
            task('n', 'next'),
        ] });
        const reply = value(host.getFocusRowMenus({ deferIds: [], reviewIds: ['r', 'w-due', 'w-future-review', 'n'] }));
        expect(Object.keys(reply).sort()).toEqual(['defer', 'pick', 'review']);
        expect(reply.pick).toBeNull();
        const { review, defer } = reply;
        expect(review).toEqual({ r: { title: 'Title r', cancel: 'Cancel', options: [
            { label: 'Mark reviewed', action: { type: 'markTaskReviewed', taskId: 'r', advance: false, taskRevision: taskRevisionOf(stored('r')) } },
            { label: 'Review in 1 week', action: { type: 'markTaskReviewed', taskId: 'r', advance: true, taskRevision: taskRevisionOf(stored('r')) } },
        ] } });
        expect(Object.keys(defer)).toEqual(['n']);
    });

    it('Custom checks one picked day: a past day moves to tomorrow, a day after the due date is refused with RN\'s words', async () => {
        const host = await openHost({ tasks: [task('soon', 'next', { dueDate: dayOf(offset(3)) })] });
        expect(value(host.getFocusRowMenus({ deferIds: ['soon'], reviewIds: [], day: dayOf(offset(-2)) })).pick)
            .toMatchObject({ option: { id: 'custom', draft: { startTime: dayOf(offset(1)), dueDate: dayOf(offset(3)) } }, issue: '' });
        expect(value(host.getFocusRowMenus({ deferIds: ['soon'], reviewIds: [], day: dayOf(offset(5)) })).pick)
            .toEqual({ option: null, issue: 'Starts after due date' });
        const bad = host.getFocusRowMenus({ deferIds: ['soon', 'x'], reviewIds: [], day: dayOf(offset(1)) });
        expect(bad.ok ? '' : bad.error.code).toBe('INVALID_INPUT');
    });

    it('a defer writes only the start date and unstars as RN (the store drops a relative start, as for RN); Undo with refocus stars it again', async () => {
        const host = await openHost({ tasks: [task('w', 'waiting', { isFocusedToday: true, startTime: dayOf(offset(0)),
            dueDate: dayOf(offset(20)), relativeStartOffset: { amount: -3, unit: 'day' } })] });
        const menu = value(host.getFocusRowMenus({ deferIds: ['w'], reviewIds: [] })).defer.w;
        const tomorrow = menu.options.find((o) => o.id === 'tomorrow')!;
        const draft = tomorrow.draft;
        expect(value(await host.saveTaskDates({ requestId: generateUUID(), taskId: 'w', base: menu.base, draft, defer: { refocus: false } })))
            .toMatchObject({ id: 'w', changed: true });
        expect(stored('w')).toMatchObject({ startTime: dayOf(offset(1)), isFocusedToday: false });
        expect(stored('w').relativeStartOffset).toBeUndefined();
        expect(value(await host.saveTaskDates({ requestId: generateUUID(), taskId: 'w', base: draft, draft: menu.base, defer: { refocus: tomorrow.refocus } })))
            .toMatchObject({ id: 'w', changed: true });
        expect(stored('w')).toMatchObject({ startTime: dayOf(offset(0)), isFocusedToday: true });
        for (const defer of [{ refocus: 'yes' }, { refocus: true, extra: 1 }, null]) {
            const refused = await host.saveTaskDates({ requestId: generateUUID(), taskId: 'w', base: menu.base, draft, defer } as never);
            expect(refused.ok ? '' : refused.error.code).toBe('INVALID_INPUT');
        }
    });
});

