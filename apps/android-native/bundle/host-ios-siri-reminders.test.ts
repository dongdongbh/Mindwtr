import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { SqliteAdapter, type SqliteClient } from '../../../packages/core/src/sqlite-adapter';
import { resetForTests, setStorageAdapter, useTaskStore } from '../../../packages/core/src/store';
import type { Task } from '../../../packages/core/src/types';
import { createIOSSiriReminders } from './host-ios-siri-reminders';

const createId = '00000000-0000-4000-8000-000000000001';
const updateId = '00000000-0000-4000-8000-000000000002';
const otherId = '00000000-0000-4000-8000-000000000003';
const at = '2026-01-01T00:00:00.000Z';
const inbox = (id: string): Task => ({ id, title: 'Call Lee', status: 'inbox', tags: [], contexts: [], createdAt: at, updatedAt: at, rev: 1 });

describe('native iOS Siri Reminder host methods', () => {
    let db: Database;
    let adapter: SqliteAdapter;
    let ready = true;
    let acknowledged: unknown[] = [];
    const reminders = () => createIOSSiriReminders({
        current: () => { if (!ready) throw new Error('NOT_READY: personal storage'); },
        requireSaved: () => undefined,
        acknowledged: (context) => { acknowledged.push(context); },
    });
    const request = (fields: object, extra: Record<string, unknown> = {}) => {
        const now = Date.now();
        return JSON.stringify({ version: 1, id: createId.toUpperCase(), replayOnly: false, operation: 'create',
            createdAt: now, expiresAt: now + 12_000, fields, clearFields: [], ...extra });
    };

    beforeEach(async () => {
        db = new Database(':memory:');
        const client: SqliteClient = {
            exec: async (sql) => { db.exec(sql); },
            run: async (sql, params = []) => { db.prepare(sql).run(...(params as never[])); },
            all: async <T>(sql: string, params: unknown[] = []) => db.prepare(sql).all(...(params as never[])) as T[],
            get: async <T>(sql: string, params: unknown[] = []) => (db.prepare(sql).get(...(params as never[])) ?? undefined) as T | undefined,
        };
        resetForTests();
        adapter = new SqliteAdapter(client);
        setStorageAdapter(adapter);
        useTaskStore.setState({ _allTasks: [], settings: {} });
        await adapter.saveData({ tasks: [inbox(otherId), { ...inbox(updateId), status: 'next' }], projects: [], sections: [], areas: [], people: [],
            settings: { deviceId: 'device' } });
        ready = true;
        acknowledged = [];
    });

    afterEach(() => {
        resetForTests();
        db.close();
    });

    it('creates an Inbox task once, answers its replay from the receipt and publishes it first in the snapshot', async () => {
        const host = reminders(), body = request({ title: 'Call Lee', dueDate: '2030-02-28' });
        const created = await host.apply(body, JSON.stringify([createId.toUpperCase()]));
        expect(created.outcome).toBe('persisted');
        const task = JSON.parse((created as { task: string }).task);
        expect(task).toMatchObject({ id: createId, title: 'Call Lee', dueDate: '2030-02-28' });
        expect(await host.apply(JSON.stringify({ ...JSON.parse(body), replayOnly: true }), JSON.stringify([createId]))).toEqual(created);
        expect((await adapter.getData()).tasks.filter((row) => row.id === createId)).toHaveLength(1);
        const snapshot = await host.snapshot(createId);
        expect(snapshot).toMatchObject({ version: 1, omittedCount: 0 });
        expect(snapshot.items.map((item) => item.id)).toEqual([createId, otherId]);
        expect(acknowledged).toEqual([{ operation: 'create', outcome: 'persisted' }, { operation: 'create', outcome: 'persisted' }]);
    });

    it('rejects unsupported fields and an unclaimed or malformed request before any write', async () => {
        const host = reminders(), before = await adapter.getData();
        expect(await host.apply(request({ title: 'Call Lee', tags: ['a'] }), JSON.stringify([createId])))
            .toEqual({ outcome: 'rejected', reason: 'unsupported' });
        await expect(host.apply(request({ title: 'Call Lee' }), JSON.stringify([otherId]))).rejects.toThrow('INVALID_INPUT');
        await expect(host.apply('{', JSON.stringify([createId]))).rejects.toThrow('INVALID_INPUT');
        await expect(host.apply(request({ title: 'Call Lee' }, { replayOnly: undefined }), JSON.stringify([createId]))).rejects.toThrow('INVALID_INPUT');
        await expect(host.snapshot('not-an-id')).rejects.toThrow('INVALID_INPUT');
        expect(await adapter.getData()).toEqual(before);
    });

    it('writes nothing and publishes nothing while personal storage is unavailable', async () => {
        ready = false;
        const host = reminders(), before = await adapter.getData();
        await expect(host.apply(request({ title: 'Call Lee' }), JSON.stringify([createId]))).rejects.toThrow('NOT_READY');
        await expect(host.snapshot('')).rejects.toThrow('NOT_READY');
        expect(await adapter.getData()).toEqual(before);
        expect(acknowledged).toEqual([]);
    });

    it('refuses a replay whose words differ from the saved receipt and never writes it twice', async () => {
        const host = reminders(), body = request({ title: 'Call Lee' });
        expect((await host.apply(body, JSON.stringify([createId]))).outcome).toBe('persisted');
        const changed = JSON.stringify({ ...JSON.parse(body), fields: { title: 'Call Kim' }, replayOnly: true });
        expect(await host.apply(changed, JSON.stringify([createId]))).toEqual({ outcome: 'rejected', reason: 'invalid' });
        const tasks = (await adapter.getData()).tasks.filter((row) => row.id === createId);
        expect(tasks.map((row) => row.title)).toEqual(['Call Lee']);
    });

    it('changes and clears the due date of an Inbox task shown in the snapshot', async () => {
        const host = reminders(), shown = (await host.snapshot('')).items.find((item) => item.id === otherId)!;
        const now = Date.now();
        const update = (id: string, fields: object, clearFields: string[], token: string) => JSON.stringify({ version: 1, id, replayOnly: false,
            operation: 'update', targetId: otherId, expectedToken: token, createdAt: now, expiresAt: now + 12_000, fields, clearFields });
        const set = await host.apply(update(createId, { dueDate: '2030-03-01' }, [], shown.token), JSON.stringify([createId]));
        expect(set.outcome).toBe('persisted');
        const token = JSON.parse((set as { task: string }).task).token;
        expect((await adapter.getData()).tasks.find((row) => row.id === otherId)?.dueDate).toBe('2030-03-01');
        expect(await host.apply(update(updateId, { dueDate: '2030-04-01' }, [], shown.token), JSON.stringify([updateId])))
            .toEqual({ outcome: 'rejected', reason: 'stale' });
        expect((await host.apply(update(updateId, {}, ['dueDate'], token), JSON.stringify([updateId]))).outcome).toBe('persisted');
        expect((await adapter.getData()).tasks.find((row) => row.id === otherId)?.dueDate).toBeUndefined();
    });
});
