import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
    buildCalendarSyncTaskMap,
    buildEntityOpenUrl,
    buildWidgetCompletionToken,
    calendarPushChangedTaskIds,
    mergeAppData,
    NATIVE_WIDGET_NAMESPACE,
    nativeWidgetIdentifier,
    parseEntityOpenUrl,
    prepareRestoredBackupDataForSync,
    PRODUCTION_WIDGET_NAMESPACE,
    readNativeWidgetCompletionSource,
    sanitizeAppDataForRemote,
    serializeBackupData,
    SqliteAdapter,
    validateBackupJson,
    type AppData,
    type SqliteClient,
    type Task,
} from '@mindwtr/core';

import { startCloudServer } from './server';
import { UUID_PATTERN } from './server-config';
import { buildGuardedTaskId } from './server-guarded-tasks';

const token = 'guarded-task-id-throwaway-token';
const guardedIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const sqliteClient = (database: Database): SqliteClient => ({
    run: async (sql, params = []) => { database.run(sql, params); },
    all: async <T>(sql: string, params: unknown[] = []) => database.query(sql).all(params) as T[],
    get: async <T>(sql: string, params: unknown[] = []) => (database.query(sql).get(params) ?? undefined) as T | undefined,
    exec: async (sql) => { database.exec(sql); },
});

describe('IDs of guarded tasks', () => {
    let dataDir = '';
    let baseUrl = '';
    let stopServer: (() => void) | null = null;

    const startServer = async () => {
        dataDir = mkdtempSync(join(tmpdir(), 'mindwtr-cloud-guarded-id-'));
        const server = await startCloudServer({
            host: '127.0.0.1',
            port: 0,
            dataDir,
            maxPerWindow: 1_000,
            allowedAuthTokens: new Set([token]),
        });
        baseUrl = `http://127.0.0.1:${server.port}/v1`;
        stopServer = server.stop;
    };
    const stopAndClean = () => {
        stopServer?.();
        rmSync(dataDir, { recursive: true, force: true });
    };
    const send = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
        const response = await fetch(`${baseUrl}${path}`, {
            method,
            headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        return { status: response.status, body: await response.json() };
    };
    const request = {
        title: 'Call the bank',
        props: {
            description: 'About the card',
            tags: ['#phone'],
            dueDate: '2027-01-05',
            dueReminderLeadMinutes: 0,
            checklist: [{ id: 'step', title: 'Find the number', isCompleted: false }],
            attachments: [{ id: 'link', kind: 'link', title: 'Page', uri: 'https://example.com', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' }],
        },
    };
    const create = () => send('POST', '/guarded/tasks', request, { 'Idempotency-Key': 'request-1' });
    const library = async (): Promise<AppData> => (await send('GET', '/data')).body;
    const syncDevice = async (adapter: SqliteAdapter) => {
        const merged = mergeAppData(await adapter.getData(), await library());
        await adapter.saveData(merged);
        const upload = sanitizeAppDataForRemote(await adapter.getData());
        expect((await send('PUT', '/data', upload)).status).toBe(200);
    };

    beforeEach(startServer);
    afterEach(stopAndClean);

    test('have the UUID form that every app reads, for any key', () => {
        const ids = Array.from({ length: 2_000 }, (_, index) => (
            buildGuardedTaskId('account', `request-${index}`, { title: 'Same' })
        ));
        for (const id of ids) {
            expect(id).toMatch(guardedIdPattern);
            expect(id).toMatch(UUID_PATTERN);
        }
        expect(new Set(ids).size).toBe(ids.length);
    });

    test('work in deep links, widgets and calendar changes', async () => {
        const task = (await create()).body.task as Task;
        expect(parseEntityOpenUrl(buildEntityOpenUrl('task', task.id))).toEqual({ kind: 'task', id: task.id });

        const widgetSource = {
            actionId: crypto.randomUUID(),
            token: buildWidgetCompletionToken(task),
            createdAt: Date.now(),
        };
        expect(readNativeWidgetCompletionSource({
            ...widgetSource, namespace: PRODUCTION_WIDGET_NAMESPACE, identifier: task.id,
        })).not.toBeNull();
        expect(readNativeWidgetCompletionSource({
            ...widgetSource, namespace: NATIVE_WIDGET_NAMESPACE, identifier: nativeWidgetIdentifier(task.id),
        })).not.toBeNull();
        expect(calendarPushChangedTaskIds(buildCalendarSyncTaskMap([]), [task])).toEqual([task.id]);
    });

    test('keep the version and the retry after a device database synced the task away and back', async () => {
        const created = (await create()).body;
        const databases = [new Database(':memory:'), new Database(':memory:')];
        try {
            for (const database of [...databases, databases[0]]) {
                await syncDevice(new SqliteAdapter(sqliteClient(database)));
            }
            const read = await send('GET', `/tasks/${created.task.id}`);
            expect(read.body.version).toBe(created.version);
            const retry = await create();
            expect(retry.status).toBe(200);
            expect(retry.body.task.id).toBe(created.task.id);
            expect((await library()).tasks).toHaveLength(1);
        } finally {
            for (const database of databases) database.close();
        }
    });

    test('keep the retry after a device restored a backup that holds the task', async () => {
        const created = (await create()).body;
        const backup = validateBackupJson(serializeBackupData(await library()));
        expect(backup.valid).toBe(true);
        expect((await send('DELETE', `/tasks/${created.task.id}`)).status).toBe(200);

        const restored = prepareRestoredBackupDataForSync(backup.data!, { previousData: await library() });
        expect((await send('PUT', '/data', sanitizeAppDataForRemote(restored))).status).toBe(200);
        const retry = await create();
        expect(retry.status).toBe(200);
        expect(retry.body.task).toMatchObject({ id: created.task.id, title: 'Call the bank' });
        expect(retry.body.task.deletedAt ?? null).toBeNull();
        expect((await library()).tasks).toHaveLength(1);
    });

    test('keep the retry on a new server that got the library from a backup', async () => {
        const created = (await create()).body;
        const backup = validateBackupJson(serializeBackupData(await library()));
        stopAndClean();
        await startServer();
        const restored = prepareRestoredBackupDataForSync(backup.data!);
        expect((await send('PUT', '/data', sanitizeAppDataForRemote(restored))).status).toBe(200);
        const retry = await create();
        expect(retry.status).toBe(200);
        expect(retry.body.task.id).toBe(created.task.id);
        expect((await library()).tasks).toHaveLength(1);
    });
});
