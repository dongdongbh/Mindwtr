import { afterEach, describe, expect, it, vi } from 'vitest';

const hashing = vi.hoisted(() => ({ calls: 0 }));
vi.mock('@noble/hashes/sha2.js', async (original) => {
    const actual = await original<typeof import('@noble/hashes/sha2.js')>();
    const sha256 = Object.assign((...input: Parameters<typeof actual.sha256>) => { hashing.calls += 1; return actual.sha256(...input); }, actual.sha256);
    return { ...actual, sha256 };
});

import { openSqliteHost, value } from './screen-parity.replay';
import { flushPendingSave, resetForTests, useTaskStore } from './store';
import { taskRevisionOf } from './native-request-receipts';
import type { AppData, Task } from './types';

const NOW = '2026-10-14T12:00:00.000Z';
const data: Partial<AppData> = {
    tasks: ['inbox', 'next', 'next', 'waiting', 'done'].map((status, index) => ({
        id: `task-${index}`, title: `Task ${index}`, status, tags: [], contexts: [], createdAt: NOW, updatedAt: NOW, rev: 1, revBy: 'device-a',
    } as Task)),
    projects: [], sections: [], areas: [], people: [], settings: { deviceId: 'device-a', gtd: { autoArchiveDays: 0 } },
};
const readBoard = async (options: Parameters<typeof openSqliteHost>[2]) => {
    const sqlite = await openSqliteHost(data, undefined, options);
    try {
        hashing.calls = 0;
        const view = value(sqlite.host.getBoardView({ limit: 10 }));
        const next = value(sqlite.host.getBoardList({ filters: view.filters, list: 'cards', status: 'next', offset: 0, limit: 10, revision: view.revision }));
        return { view, next, hashes: hashing.calls };
    } finally { await sqlite.close(); }
};

afterEach(async () => { await flushPendingSave(); resetForTests(); vi.useRealTimers(); });

describe('Board card order in reads', () => {
    it('builds one order token when a move starts, also a few minutes after the Board was read', async () => {
        vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(NOW));
        const sqlite = await openSqliteHost(data, undefined, {});
        try {
            const view = value(sqlite.host.getBoardView({ limit: 10 }));
            vi.setSystemTime(new Date('2026-10-14T12:05:00.000Z'));
            hashing.calls = 0;
            const order = value(sqlite.host.getBoardList({ filters: view.filters, list: 'order', status: 'next', offset: 0, limit: 1, revision: view.revision }));
            expect(hashing.calls).toBe(1);
            expect(order).toMatchObject({ list: 'order', total: 2 });
            const moved = view.columns.find((column) => column.status === 'next')!.cards[1].row.id;
            expect(sqlite.host.prepareBoardAction({ requestId: '00000000-0000-4000-8000-000000000733', action: { type: 'orderCard', taskId: moved,
                status: 'next', afterId: null, filters: view.filters, expectedOrder: order.items[0] as string,
                taskRevision: taskRevisionOf(useTaskStore.getState()._tasksById.get(moved)!) } })).toMatchObject({ ok: true, value: { kind: 'prepared' } });
        } finally { await sqlite.close(); }
    });

    it('gives no order token for a Board that was read before another change', async () => {
        vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(NOW));
        const sqlite = await openSqliteHost(data, undefined, {});
        try {
            const view = value(sqlite.host.getBoardView({ limit: 10 }));
            useTaskStore.setState((state) => {
                const tasks = state._allTasks.map((task) => task.id === 'task-2' ? { ...task, title: 'Changed on another device', rev: 9, revBy: 'device-b' } : task);
                return { _allTasks: tasks, tasks, _tasksById: new Map(tasks.map((task) => [task.id, task])) };
            });
            hashing.calls = 0;
            expect(sqlite.host.getBoardList({ filters: view.filters, list: 'order', status: 'next', offset: 0, limit: 1, revision: view.revision }))
                .toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } });
            expect(hashing.calls).toBe(0);
        } finally { await sqlite.close(); }
    });

    it('is not built for a host that offers no card order, and the rest of the reply stays the same', async () => {
        vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(NOW));
        const ordered = await readBoard({});
        const plain = await readBoard({ boardCardOrder: false });
        expect(ordered.hashes).toBe(0);
        expect(plain.hashes).toBe(0);
        expect(ordered.view.columns.every((column) => column.order?.available)).toBe(true);

        const withoutOrder = ({ order: _order, ...column }: typeof ordered.view.columns[number]) => ({
            ...column, cards: column.cards.map(({ orderActions: _orderActions, ...card }) => card),
        });
        const { revision: _orderedRevision, columns: orderedColumns, ...orderedView } = ordered.view;
        const { revision: _plainRevision, columns: plainColumns, ...plainView } = plain.view;
        expect(plainView).toEqual(orderedView);
        expect(plainColumns).toEqual(orderedColumns.map(withoutOrder));
        expect(JSON.stringify([plain.view, plain.next])).not.toMatch(/"order"|orderActions|expectedOrder/);
        expect(ordered.next.items).toHaveLength(2);
        expect(plain.next.items).toEqual(ordered.next.items.map((item) => { const { orderActions: _orderActions, ...card } = item as { orderActions?: unknown }; return card; }));
    });
});
