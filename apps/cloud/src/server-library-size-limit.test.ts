import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { cloudPutJson, type AppData, type Task } from '@mindwtr/core';

import { startCloudServer } from './server';
import { tokenToKey } from './server-auth';

const token = 'library-size-throwaway-token';
const authHeaders = { Authorization: `Bearer ${token}`, 'content-type': 'application/json' };

const deviceLimitForApiLimit = (apiLimit: number) => Math.ceil((apiLimit * 10) / 9);

describe('library size limit for task API writes', () => {
    let dataDir = '';
    let baseUrl = '';
    let stopServer: (() => void) | null = null;

    const start = async (maxDataBodyBytes: number) => {
        stopServer?.();
        const server = await startCloudServer({
            host: '127.0.0.1',
            port: 0,
            dataDir,
            maxPerWindow: 1_000,
            maxDataBodyBytes,
            allowedAuthTokens: new Set([token]),
        });
        baseUrl = `http://127.0.0.1:${server.port}`;
        stopServer = server.stop;
    };
    const send = (method: string, path: string, body?: unknown) => fetch(`${baseUrl}/v1${path}`, {
        method,
        headers: authHeaders,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const createTask = async (title: string, props: Partial<Task> = {}): Promise<Task> => {
        const response = await send('POST', '/tasks', { title, props });
        expect(response.status).toBe(201);
        return (await response.json()).task;
    };
    const createRepeatingTask = (title: string) => createTask(title, {
        dueDate: '2026-12-01',
        recurrence: { rule: 'daily', strategy: 'strict' },
    });
    const uploadFromDevice = (library: AppData) => (
        cloudPutJson(`${baseUrl}/v1/data`, library, { token, allowInsecureHttp: true })
    );
    const libraryPath = () => join(dataDir, `${tokenToKey(token)}.json`);
    const storedText = () => readFileSync(libraryPath(), 'utf8');
    const storedSize = () => statSync(libraryPath()).size;
    const storedData = () => JSON.parse(storedText()) as AppData;

    beforeEach(async () => {
        dataDir = mkdtempSync(join(tmpdir(), 'mindwtr-cloud-library-size-'));
        await start(1_000_000);
    });

    afterEach(() => {
        stopServer?.();
        stopServer = null;
        rmSync(dataDir, { recursive: true, force: true });
    });

    test('refuses a create over the limit, names both limits and stores nothing', async () => {
        await createTask('First');
        const apiLimit = storedSize() + 200;
        const deviceLimit = deviceLimitForApiLimit(apiLimit);
        await start(deviceLimit);
        const before = storedText();

        const refused = await send('POST', '/tasks', { title: 'Second', props: { description: 'x'.repeat(500) } });

        expect(refused.status).toBe(413);
        expect(await refused.json()).toEqual({
            error: `Library too large for API writes: the limit is ${apiLimit} bytes. Devices can still sync up to ${deviceLimit} bytes`,
            limitBytes: apiLimit,
        });
        expect(storedText()).toBe(before);
    });

    test('counts the library the way the device upload counts it', async () => {
        await createTask('Zażółć gęślą jaźń');
        const library = storedData();
        const librarySize = Buffer.byteLength(storedText());
        const taskId = library.tasks[0].id;
        await start(librarySize - 1);
        await expect(uploadFromDevice(library)).rejects.toThrow('413');
        await start(librarySize);
        await uploadFromDevice(library);

        const edit = async (apiLimit: number, description: string) => {
            await start(deviceLimitForApiLimit(apiLimit));
            return (await send('PATCH', `/tasks/${taskId}`, { description })).status;
        };
        expect(await edit(1_000_000, 'ab')).toBe(200);
        const sizeAfterEdit = storedSize();
        expect(await edit(1_000_000, '')).toBe(200);
        expect(await edit(sizeAfterEdit - 1, 'ab')).toBe(413);
        expect(await edit(sizeAfterEdit, 'ab')).toBe(200);
    });

    test('a library over the limit still accepts delete, complete, archive and shorter text', async () => {
        const shortened = await createTask('Shorten', { description: 'a long note' });
        const completed = await createTask('Complete');
        const completedByPatch = await createTask('Complete by edit');
        const archived = await createTask('Archive');
        const deleted = await createTask('Delete');
        await start(100);

        expect((await send('PATCH', `/tasks/${shortened.id}`, { description: 'a long not' })).status).toBe(200);
        expect((await send('POST', `/tasks/${completed.id}/complete`)).status).toBe(200);
        expect((await send('PATCH', `/tasks/${completedByPatch.id}`, { status: 'done' })).status).toBe(200);
        expect((await send('POST', `/tasks/${archived.id}/archive`)).status).toBe(200);
        expect((await send('DELETE', `/tasks/${deleted.id}`)).status).toBe(200);

        const stored = new Map(storedData().tasks.map((task) => [task.id, task]));
        expect(stored.get(shortened.id)?.description).toBe('a long not');
        expect(stored.get(completed.id)?.status).toBe('done');
        expect(stored.get(completedByPatch.id)?.status).toBe('done');
        expect(stored.get(archived.id)?.status).toBe('archived');
        expect(stored.get(deleted.id)?.deletedAt).toBeTruthy();
    });

    test('a library over the limit refuses to complete a repeating task, because that adds the next task', async () => {
        const repeating = await createRepeatingTask('Repeat');
        const ordinary = await createTask('Ordinary');
        const ordinaryByPatch = await createTask('Ordinary by edit');
        await start(100);
        const before = storedText();

        expect((await send('POST', `/tasks/${repeating.id}/complete`)).status).toBe(413);
        expect((await send('PATCH', `/tasks/${repeating.id}`, { status: 'done' })).status).toBe(413);
        expect(storedText()).toBe(before);
        expect((await send('POST', `/tasks/${ordinary.id}/complete`)).status).toBe(200);
        expect((await send('PATCH', `/tasks/${ordinaryByPatch.id}`, { status: 'done' })).status).toBe(200);

        await start(1_000_000);
        expect((await send('POST', `/tasks/${repeating.id}/complete`)).status).toBe(200);
        expect(storedData().tasks.filter((task) => task.title === 'Repeat')).toHaveLength(2);
    });

    test('an API client that creates tasks until it is refused leaves room for the next task of a device', async () => {
        await start(60_000);
        const description = 'x'.repeat(500);
        let status = 201;
        for (let attempt = 0; status === 201 && attempt < 200; attempt += 1) {
            status = (await send('POST', '/tasks', { title: `Task ${attempt}`, props: { description } })).status;
        }
        expect(status).toBe(413);
        expect(storedSize() <= 54_000).toBe(true);

        const library = storedData();
        const fromDevice: Task = { ...library.tasks[0], id: crypto.randomUUID(), title: 'Made on the phone' };
        await uploadFromDevice({ ...library, tasks: [...library.tasks, fromDevice] });

        expect(storedData().tasks.some((task) => task.id === fromDevice.id)).toBe(true);
    });

    test('between the API limit and the device limit, devices sync and the API only accepts writes that add nothing', async () => {
        const shortened = await createTask('Shorten', { description: 'a long note' });
        const completed = await createTask('Complete');
        const deleted = await createTask('Delete');
        const repeating = await createRepeatingTask('Repeat');
        await createTask('Filler', { description: 'x'.repeat(10_000) });
        const size = storedSize();
        const deviceLimit = Math.floor(size / 0.95);
        const apiLimit = Math.floor((deviceLimit * 9) / 10);
        await start(deviceLimit);
        expect(apiLimit < size && size < deviceLimit).toBe(true);

        const refused = await send('POST', '/tasks', { title: 'New' });
        expect(refused.status).toBe(413);
        expect((await refused.json()).limitBytes).toBe(apiLimit);
        expect((await send('POST', `/tasks/${repeating.id}/complete`)).status).toBe(413);
        expect(storedSize()).toBe(size);

        expect((await send('PATCH', `/tasks/${shortened.id}`, { description: 'short' })).status).toBe(200);
        expect((await send('POST', `/tasks/${completed.id}/complete`)).status).toBe(200);
        expect((await send('DELETE', `/tasks/${deleted.id}`)).status).toBe(200);

        const library = storedData();
        const fromDevice: Task = { ...library.tasks[0], id: crypto.randomUUID(), title: 'Made on the phone' };
        await uploadFromDevice({ ...library, tasks: [...library.tasks, fromDevice] });
        expect(storedData().tasks.some((task) => task.id === fromDevice.id)).toBe(true);
        expect(storedSize() > apiLimit).toBe(true);
    });

    test('a library over the limit refuses every kind of growth', async () => {
        const task = await createTask('Task');
        const projectResponse = await send('POST', '/projects', { title: 'Project' });
        const project = (await projectResponse.json()).project;
        await start(100);
        const before = storedText();

        const refusals = [
            await send('POST', '/tasks', { title: 'New' }),
            await send('POST', '/projects', { title: 'New' }),
            await send('POST', '/sections', { title: 'New', projectId: project.id }),
            await send('POST', '/areas', { name: 'New' }),
            await send('POST', '/capture', { transcription: 'New' }),
            await send('PATCH', `/tasks/${task.id}`, { description: 'longer' }),
            await send('PATCH', `/tasks/${task.id}`, { status: 'next', description: 'longer' }),
            await send('PATCH', `/projects/${project.id}`, { supportNotes: 'longer' }),
        ];

        expect(refusals.map((response) => response.status)).toEqual(refusals.map(() => 413));
        expect(storedText()).toBe(before);
    });
});
