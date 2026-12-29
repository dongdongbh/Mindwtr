import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { spawn, type ChildProcess } from 'child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import type { AppData, Task } from '@mindwtr/core';

import { startCloudServer } from './server';
import { tokenToKey } from './server-auth';

const token = 'guarded-task-throwaway-token';
const otherToken = 'guarded-task-second-throwaway-token';
const versionPattern = /^sha256-[0-9a-f]{64}$/;

type GuardedAnswer = { task: Task; version: string; replayed?: boolean; error?: string; limitBytes?: number };

describe('guarded task addresses', () => {
    let dataDir = '';
    let baseUrl = '';
    let stopServer: (() => void) | null = null;

    const start = async (maxDataBodyBytes = 1_000_000) => {
        stopServer?.();
        const server = await startCloudServer({
            host: '127.0.0.1',
            port: 0,
            dataDir,
            maxPerWindow: 1_000,
            maxDataBodyBytes,
            allowedAuthTokens: new Set([token, otherToken]),
            logAllRequests: true,
        });
        baseUrl = `http://127.0.0.1:${server.port}`;
        stopServer = server.stop;
    };
    const send = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}, base = baseUrl) => {
        const response = await fetch(`${base}/v1${path}`, {
            method,
            headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        return { status: response.status, etag: response.headers.get('etag'), body: await response.json() as GuardedAnswer };
    };
    const create = (idempotencyKey: string, body: unknown, headers: Record<string, string> = {}, base = baseUrl) => (
        send('POST', '/guarded/tasks', body, { 'Idempotency-Key': idempotencyKey, ...headers }, base)
    );
    const edit = (id: string, version: string, body: unknown) => (
        send('PATCH', `/guarded/tasks/${id}`, body, { 'If-Match': `"mindwtr-entity-${version}"` })
    );
    const libraryText = () => readFileSync(join(dataDir, `${tokenToKey(token)}.json`), 'utf8');
    const storedTasks = () => (JSON.parse(libraryText()) as AppData).tasks;
    const readLibrary = async () => (await send('GET', '/data')).body as unknown as AppData;
    const syncFromDevice = async (change: (data: AppData) => void) => {
        const data = await readLibrary();
        change(data);
        expect((await send('PUT', '/data', data)).status).toBe(200);
    };

    beforeEach(async () => {
        dataDir = mkdtempSync(join(tmpdir(), 'mindwtr-cloud-guarded-'));
        await start();
    });

    afterEach(() => {
        stopServer?.();
        stopServer = null;
        rmSync(dataDir, { recursive: true, force: true });
    });

    test('creates one task for a key and returns the same task for a retry', async () => {
        const body = { title: 'Call the bank', props: { tags: ['#phone'], description: 'About the card' } };
        const first = await create('request-1', body);
        expect(first.status).toBe(201);
        expect(first.body.task).toMatchObject({ title: 'Call the bank', tags: ['#phone'], rev: 1 });
        expect(first.body.version).toMatch(versionPattern);
        expect(first.etag).toBe(`"mindwtr-entity-${first.body.version}"`);
        expect(first.body.replayed).toBeUndefined();

        const sameFieldsInAnotherOrder = { props: { description: 'About the card', tags: ['#phone'] }, title: 'Call the bank' };
        const retry = await create('request-1', sameFieldsInAnotherOrder);
        expect(retry.status).toBe(200);
        expect(retry.body).toEqual({ task: first.body.task, version: first.body.version, replayed: true });
        expect(storedTasks()).toHaveLength(1);
    });

    test('a retry with new attachment IDs and times is the same request', async () => {
        const bodyAt = (id: string, time: string) => ({
            title: 'Read this',
            props: { attachments: [{ id, kind: 'link', title: 'Page', uri: 'https://example.com', createdAt: time, updatedAt: time }] },
        });
        const first = await create('with-link', bodyAt('one', '2026-01-01T00:00:00.000Z'));
        const retry = await create('with-link', bodyAt('two', '2026-01-01T00:00:09.000Z'));
        expect([first.status, retry.status]).toEqual([201, 200]);
        expect(retry.body.task).toEqual(first.body.task);
    });

    test('refuses the same key with another request and changes nothing', async () => {
        await create('request-1', { title: 'First', props: {} });
        const before = libraryText();
        for (const body of [
            { title: 'Second', props: {} },
            { title: 'First', props: { dueReminderLeadMinutes: 0 } },
            { title: 'First', props: { isFocusedToday: false } },
            { input: 'First' },
        ]) {
            const refused = await create('request-1', body);
            expect(refused.status).toBe(409);
            expect(refused.body).toEqual({ error: 'Idempotency-Key was already used with a different request' } as never);
        }
        expect(libraryText()).toBe(before);
    });

    test('a key belongs to one account', async () => {
        const first = await create('shared', { title: 'Same' });
        const otherAccount = { Authorization: `Bearer ${otherToken}` };
        const second = await create('shared', { title: 'Same' }, otherAccount);
        expect([first.status, second.status]).toEqual([201, 201]);
        const idParts = (task: Task) => task.id.split('-');
        for (const [position, part] of idParts(first.body.task).entries()) {
            expect(idParts(second.body.task)[position]).not.toBe(part);
        }

        const repeats = [await create('shared', { title: 'Same' }), await create('shared', { title: 'Same' }, otherAccount)];
        expect(repeats.map((repeat) => [repeat.status, repeat.body.task.id])).toEqual([
            [200, first.body.task.id],
            [200, second.body.task.id],
        ]);
        expect(storedTasks()).toHaveLength(1);
    });

    test('a retry after a device edited or deleted the task returns the task as it is now', async () => {
        const { body: { task } } = await create('request-1', { title: 'Original' });
        await send('PATCH', `/tasks/${task.id}`, { title: 'Edited later' });
        const afterEdit = await create('request-1', { title: 'Original' });
        expect(afterEdit.status).toBe(200);
        expect(afterEdit.body.task.title).toBe('Edited later');

        await send('DELETE', `/tasks/${task.id}`);
        const afterDelete = await create('request-1', { title: 'Original' });
        expect(afterDelete.status).toBe(200);
        expect(afterDelete.body.task.deletedAt).toBeTruthy();
        expect((await create('request-1', { title: 'Other' })).status).toBe(409);
        expect(storedTasks()).toHaveLength(1);
        expect(storedTasks()[0].deletedAt).toBeTruthy();
    });

    test('refuses a missing, empty or unsuitable key and never repeats it', async () => {
        const missing = await send('POST', '/guarded/tasks', { title: 'No key' });
        expect(missing.status).toBe(400);
        for (const unsuitable of ['', ' ', 'two words', 'x'.repeat(129), 'caf\u00e9']) {
            const refused = await create(unsuitable, { title: 'Bad key' });
            expect(refused.status).toBe(400);
            expect(refused.body).toEqual({ error: 'Idempotency-Key is required: 1 to 128 visible ASCII characters' } as never);
        }
        expect((await create('x'.repeat(128), { title: 'Longest key' })).status).toBe(201);
        expect(storedTasks()).toHaveLength(1);
    });

    test('refuses a request with very deep nesting and changes nothing', async () => {
        const nested = (levels: number) => `${'['.repeat(levels)}${']'.repeat(levels)}`;
        const post = async (body: string) => {
            const response = await fetch(`${baseUrl}/v1/guarded/tasks`, {
                method: 'POST',
                headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json', 'Idempotency-Key': 'nested' },
                body,
            });
            return { status: response.status, body: await response.json() };
        };
        for (const levels of [40, 1_000, 100_000]) {
            for (const body of [
                `{"title":"Deep","note":${nested(levels)}}`,
                `{"title":"Deep","props":{"checklist":${nested(levels)}}}`,
            ]) {
                expect(await post(body)).toEqual({ status: 400, body: { error: 'Request is nested too deeply' } });
            }
        }
        expect(existsSync(join(dataDir, `${tokenToKey(token)}.json`))).toBe(false);
        expect((await post(`{"title":"Flat","note":${nested(20)}}`)).status).toBe(201);
    });

    test('refuses very deep nesting on every address that writes a task and changes nothing', async () => {
        const nested = (levels: number): unknown => JSON.parse(`${'['.repeat(levels)}${']'.repeat(levels)}`);
        const at = '2026-12-28T10:00:00.000Z';
        const withAttachment = (levels: number) => ({
            attachments: [{
                id: 'link', kind: 'link', title: 'Notes', uri: 'https://example.com', createdAt: at, updatedAt: at, extra: nested(levels),
            }],
        });
        const created = await create('nested-edit', { title: 'Keep me' });
        const { id } = created.body.task;
        const before = libraryText();

        for (const levels of [40, 130, 1_000]) {
            for (const answer of [
                await edit(id, created.body.version, withAttachment(levels)),
                await send('PATCH', `/tasks/${id}`, withAttachment(levels)),
                await send('POST', '/tasks', { title: 'Deep', props: withAttachment(levels) }),
            ]) {
                expect({ status: answer.status, body: answer.body as unknown })
                    .toEqual({ status: 400, body: { error: 'Request is nested too deeply' } });
            }
        }
        expect(libraryText()).toBe(before);
        expect((await send('GET', `/tasks/${id}`)).etag).toBe(created.etag);

        const everyNestedField = {
            ...withAttachment(20),
            checklist: [{ id: 'step', title: 'Step', isCompleted: false }],
            recurrence: { rule: 'weekly', strategy: 'strict', byDay: ['MO', 'TH'], rrule: 'FREQ=WEEKLY;BYDAY=MO,TH' },
            tags: ['#phone'],
        };
        expect((await edit(id, created.body.version, everyNestedField)).status).toBe(200);
        expect(storedTasks()[0].checklist).toHaveLength(1);
    });

    test('writes neither the key nor the text of a task to the server log', async () => {
        const lines: string[] = [];
        const capture = (chunk: unknown) => { lines.push(String(chunk)); return true; };
        const stdout = spyOn(process.stdout, 'write').mockImplementation(capture as never);
        const stderr = spyOn(process.stderr, 'write').mockImplementation(capture as never);
        try {
            const created = await create('private-request-name', { title: 'Private title' });
            await create('private-request-name', { title: 'Private title' });
            await create('private-request-name', { title: 'Private other' });
            await edit(created.body.task.id, created.body.version, { title: 'Private edit' });
            await edit(created.body.task.id, created.body.version, { title: 'Private edit again' });
        } finally {
            stdout.mockRestore();
            stderr.mockRestore();
        }
        const log = lines.join('');
        expect(log).not.toContain('private-request-name');
        expect(log).not.toContain('Private');
        const outcomes = lines.flatMap((line) => line.split('\n')).filter((line) => line.includes('v1.4.2/'))
            .map((line) => JSON.parse(line).context);
        expect(outcomes).toEqual([
            { releaseCheck: 'v1.4.2/cloud-guarded-create', outcome: 'created' },
            { releaseCheck: 'v1.4.2/cloud-guarded-create', outcome: 'replayed' },
            { releaseCheck: 'v1.4.2/cloud-guarded-create', outcome: 'conflict' },
            { releaseCheck: 'v1.4.2/cloud-guarded-edit', outcome: 'saved' },
            { releaseCheck: 'v1.4.2/cloud-guarded-edit', outcome: 'conflict' },
        ]);
        expect(log).toContain('"/v1/guarded/tasks"');
        expect(log).toContain('"/v1/guarded/tasks/:id"');
    });

    test('a create over the library limit can be repeated later with the same key', async () => {
        await create('first', { title: 'First' });
        await start(100);
        const refused = await create('second', { title: 'Second' });
        expect(refused.status).toBe(413);
        expect((await create('first', { title: 'First' })).status).toBe(200);
        await start();
        expect((await create('second', { title: 'Second' })).status).toBe(201);
    });

    test('over the library limit an edit to done works for an ordinary task and not for a repeating task', async () => {
        const repeating = (await create('repeating', {
            title: 'Repeat', props: { dueDate: '2026-12-01', recurrence: { rule: 'daily', strategy: 'strict' } },
        })).body;
        const ordinary = (await create('ordinary', { title: 'Ordinary' })).body;
        await start(100);
        const before = libraryText();

        expect((await edit(repeating.task.id, repeating.version, { status: 'done' })).status).toBe(413);
        expect(libraryText()).toBe(before);
        expect((await edit(ordinary.task.id, ordinary.version, { status: 'done' })).status).toBe(200);

        await start();
        expect((await edit(repeating.task.id, repeating.version, { status: 'done' })).status).toBe(200);
        expect(storedTasks().filter((task) => task.title === 'Repeat')).toHaveLength(2);
    });

    test('saves an edit only for the version that was read', async () => {
        const { body: created } = await create('request-1', { title: 'Before' });
        const read = await send('GET', `/tasks/${created.task.id}`);
        expect(read.body.version).toBe(created.version);
        expect(read.etag).toBe(`"mindwtr-entity-${created.version}"`);

        const saved = await edit(created.task.id, created.version, { title: 'After' });
        expect(saved.status).toBe(200);
        expect(saved.body.task).toMatchObject({ title: 'After', rev: 2 });
        expect(saved.body.version).toMatch(versionPattern);
        expect(saved.body.version).not.toBe(created.version);

        const before = libraryText();
        const stale = await edit(created.task.id, created.version, { title: 'Too late' });
        expect(stale.status).toBe(412);
        expect(stale.body).toEqual({ error: 'Entity changed; refresh and retry' } as never);
        expect(libraryText()).toBe(before);

        const completed = await edit(created.task.id, saved.body.version, { status: 'done' });
        expect(completed.body.task.status).toBe('done');
    });

    test('answers 412 and never 404 for a task that is missing or deleted', async () => {
        const { body: created } = await create('request-1', { title: 'Gone' });
        await send('DELETE', `/tasks/${created.task.id}`);
        expect((await edit(created.task.id, created.version, { title: 'x' })).status).toBe(412);
        expect((await edit(crypto.randomUUID(), created.version, { title: 'x' })).status).toBe(412);
        expect((await edit('not-a-uuid', created.version, { title: 'x' })).status).toBe(400);
    });

    test('requires one exact version on a guarded edit', async () => {
        const { body: created } = await create('request-1', { title: 'Before' });
        const path = `/guarded/tasks/${created.task.id}`;
        const refusals = [
            await send('PATCH', path, { title: 'x' }),
            await send('PATCH', path, { title: 'x' }, { 'If-Match': '*' }),
            await send('PATCH', path, { title: 'x' }, { 'If-Match': `"${created.version}"` }),
            await send('PATCH', path, { title: 'x' }, { 'If-Match': `W/"mindwtr-entity-${created.version}"` }),
        ];
        expect(refusals.map((refusal) => refusal.status)).toEqual([400, 400, 400, 400]);
        expect(storedTasks()[0].title).toBe('Before');
    });

    test('answers 405 for other methods', async () => {
        const id = crypto.randomUUID();
        expect((await send('GET', '/guarded/tasks')).status).toBe(405);
        expect((await send('GET', `/guarded/tasks/${id}`)).status).toBe(405);
        expect((await send('DELETE', `/guarded/tasks/${id}`)).status).toBe(405);
        expect((await send('POST', `/guarded/tasks/${id}/complete`)).status).toBe(405);
    });

    test('requires sign-in like every other task address', async () => {
        const refused = await create('request-1', { title: 'x' }, { Authorization: 'Bearer wrong-throwaway-token-value' });
        expect(refused.status).toBe(401);
    });

    test('a device sync that does not change the task keeps its version', async () => {
        const { body: created } = await create('request-1', { title: 'Mine', props: { tags: ['#a'] } });
        await syncFromDevice((data) => {
            data.tasks = data.tasks.map((task) => ({
                ...Object.fromEntries(Object.entries(task).reverse()) as Task,
                priority: null as never,
                assignedTo: '',
                checklist: [],
            }));
        });
        expect((await edit(created.task.id, created.version, { title: 'Saved' })).status).toBe(200);
    });

    test('a device change in a field the agent does not see is a conflict', async () => {
        const { body: created } = await create('request-1', { title: 'Mine' });
        await syncFromDevice((data) => {
            data.tasks[0] = { ...data.tasks[0], boardOrder: 4, rev: 2, revBy: 'device-a', updatedAt: new Date().toISOString() };
        });
        expect((await edit(created.task.id, created.version, { title: 'Too late' })).status).toBe(412);
    });

    test('a value changed and changed back is still a conflict', async () => {
        const { body: created } = await create('request-1', { title: 'Mine' });
        await send('PATCH', `/tasks/${created.task.id}`, { isFocusedToday: true });
        await send('PATCH', `/tasks/${created.task.id}`, { isFocusedToday: false });
        expect((await edit(created.task.id, created.version, { title: 'Too late' })).status).toBe(412);
    });

    test('two server processes create one task for the same key at the same moment', async () => {
        stopServer?.();
        stopServer = null;
        const workerPath = join(dirname(fileURLToPath(import.meta.url)), 'test-fixtures', 'cloud-server-worker.ts');
        const startWorker = async (name: string): Promise<{ child: ChildProcess; url: string }> => {
            const readyPath = join(dataDir, `${name}-ready`);
            const child = spawn(process.execPath, [workerPath, dataDir, readyPath], { stdio: 'ignore' });
            const deadline = Date.now() + 10_000;
            while (!existsSync(readyPath) || !readFileSync(readyPath, 'utf8')) {
                if (Date.now() > deadline) throw new Error(`${name} did not start`);
                await new Promise((resolve) => setTimeout(resolve, 10));
            }
            return { child, url: `http://127.0.0.1:${readFileSync(readyPath, 'utf8')}` };
        };
        const workers = [await startWorker('first'), await startWorker('second')];
        try {
            await send('GET', '/data', undefined, {}, workers[0].url);
            for (let round = 0; round < 10; round += 1) {
                const answers = await Promise.all([0, 1, 0, 1].map((worker) => (
                    create(`round-${round}`, { title: `Round ${round}` }, {}, workers[worker].url)
                )));
                expect(answers.map((answer) => answer.status).sort()).toEqual([200, 200, 200, 201]);
                expect(new Set(answers.map((answer) => answer.body.task.id)).size).toBe(1);

                const different = await Promise.all([0, 1].map((worker) => (
                    create(`different-${round}`, { title: `From ${worker}` }, {}, workers[worker].url)
                )));
                expect(different.map((answer) => answer.status).sort()).toEqual([201, 409]);
            }
            expect(storedTasks()).toHaveLength(20);
        } finally {
            for (const { child } of workers) child.kill('SIGTERM');
        }
    }, 30_000);
});
