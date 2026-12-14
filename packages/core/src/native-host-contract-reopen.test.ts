import { afterEach, describe, expect, it } from 'vitest';
import { taskRevisionOf } from './native-request-receipts';
import { openSqliteHost } from './screen-parity.replay';
import { flushPendingSave, resetForTests, useTaskStore } from './store';
import type { AppData, Task } from './types';
import { settleTaskReopenFollowUps } from './undo-task-completion';

const NOW = '2026-10-02T13:00:00.000Z';
const ID = 'reopen-task';
const value = <T,>(result: { ok: true; value: T } | { ok: false; error: { code: string; message: string } }): T => {
    if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
    return result.value;
};
const task = (overrides: Partial<Task> = {}): Task => ({
    id: ID, title: 'Starred task', status: 'waiting', tags: [], contexts: [],
    createdAt: NOW, updatedAt: NOW, rev: 1, revBy: 'device-a', isFocusedToday: true, focusOrder: 4, ...overrides,
});
const seed = (): Partial<AppData> => ({
    tasks: [task()], projects: [], sections: [], areas: [], people: [],
    settings: { deviceId: 'device-a', analyticsProfileId: '00000000-0000-4000-8000-000000000301' },
});
const row = () => useTaskStore.getState()._tasksById.get(ID)!;

afterEach(async () => {
    await settleTaskReopenFollowUps();
    await flushPendingSave();
    resetForTests();
});

describe('native reopen of a completed task restores its Focus star (#1302)', () => {
    it.each([
        ['the Done row status menu', async (host: Awaited<ReturnType<typeof openSqliteHost>>['host']) => {
            const request = { id: ID, requestId: '00000000-0000-4000-8000-000000000302', status: 'waiting' as const, taskRevision: taskRevisionOf(row()) };
            const plan = value(await host.prepareDoneTaskStatus(request));
            if (plan.kind !== 'prepared') throw new Error('Expected a prepared status change');
            value(await host.commitPreparedDoneTaskStatus({ request, prepared: plan.prepared }));
        }],
        ['a Board move out of Done', async (host: Awaited<ReturnType<typeof openSqliteHost>>['host']) => {
            const request = { requestId: '00000000-0000-4000-8000-000000000303', action: { type: 'moveCard' as const, taskId: ID, status: 'waiting' as const,
                taskRevision: taskRevisionOf(row()), filters: value(host.getBoardView({ limit: 100 })).filters } };
            const plan = value(host.prepareBoardAction(request));
            if (plan.kind !== 'prepared') throw new Error('Expected a prepared Board move');
            value(await host.commitPreparedBoardAction({ request, prepared: plan.prepared }));
        }],
    ])('through %s', async (_name, reopen) => {
        const sqlite = await openSqliteHost(seed(), (client) => client, {}, { rejectConcurrentWrites: true });
        try {
            expect((await useTaskStore.getState().updateTask(ID, { status: 'done' })).success).toBe(true);
            expect(row()).toMatchObject({ status: 'done', isFocusedToday: false });
            await reopen(sqlite.host);
            await settleTaskReopenFollowUps();
            await flushPendingSave();
            expect(row()).toMatchObject({ status: 'waiting', isFocusedToday: true, focusOrder: 4 });
            const [stored] = await sqlite.sql(`SELECT status, isFocusedToday, focusOrder FROM tasks WHERE id = '${ID}'`) as Array<Record<string, unknown>>;
            expect(stored).toMatchObject({ status: 'waiting', isFocusedToday: 1, focusOrder: 4 });
        } finally {
            await sqlite.close();
        }
    });
});
