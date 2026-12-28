import { describe, expect, test } from 'bun:test';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AppData } from '@mindwtr/core';

import { createCloudService } from './cloud-service.js';
import type { AddTaskInput, UpdateTaskInput } from './queries.js';

const iso = '2026-01-01T00:00:00.000Z';

const version = `sha256-${'a'.repeat(64)}`;
const newerVersion = `sha256-${'b'.repeat(64)}`;
const guardedTask = { id: 'task-1', title: 'Guarded', status: 'inbox', tags: [], contexts: [], createdAt: iso, updatedAt: iso, rev: 1, revBy: 'cloud' };

type RecordedCall = { method: string; path: string; headers: Headers; body: Record<string, unknown> | undefined };
const guardedFixture = (reply: (call: RecordedCall) => { status?: number; body: unknown }) => {
  const calls: RecordedCall[] = [];
  const service = createCloudService({
    url: 'https://mindwtr.example.com',
    token: 'fixture-token',
    fetcher: async (input, init) => {
      const call: RecordedCall = {
        method: init?.method ?? 'GET',
        path: new URL(String(input)).pathname,
        headers: new Headers(init?.headers),
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      };
      calls.push(call);
      const { status = 200, body } = reply(call);
      return new Response(JSON.stringify(body), { status });
    },
  });
  return { service, calls, paths: () => calls.map((call) => `${call.method} ${call.path}`) };
};

describe('Cloud writes that are safe to repeat', () => {
  test('sends the key and the version to the guarded addresses and returns the new version', async () => {
    const { service, calls, paths } = guardedFixture(() => ({ body: { task: guardedTask, version } }));
    const versioned = { ...guardedTask, version };
    expect(await service.getTask({ id: 'task-1' })).toEqual(versioned);
    expect(await service.addTask({ title: 'Guarded', idempotencyKey: 'request-1' } as AddTaskInput)).toEqual(versioned);
    expect(await service.updateTask({ id: 'task-1', title: 'New', expectedVersion: version } as UpdateTaskInput)).toEqual(versioned);
    expect(await service.completeTask('task-1', { expectedVersion: version })).toEqual(versioned);

    expect(paths()).toEqual([
      'GET /v1/tasks/task-1', 'POST /v1/guarded/tasks', 'PATCH /v1/guarded/tasks/task-1', 'PATCH /v1/guarded/tasks/task-1',
    ]);
    expect(calls[1].headers.get('Idempotency-Key')).toBe('request-1');
    expect(calls[1].body).toEqual({ title: 'Guarded', props: {} });
    expect(calls[2].headers.get('If-Match')).toBe(`"mindwtr-entity-${version}"`);
    expect(calls[2].body).toEqual({ title: 'New' });
    expect(calls[3].headers.get('If-Match')).toBe(`"mindwtr-entity-${version}"`);
    expect(calls[3].body).toEqual({ status: 'done' });
  });

  test('sends an attachment change once, and only for the version that was read', async () => {
    const link = { id: 'link', kind: 'link', title: 'Page', uri: 'https://example.com', createdAt: iso, updatedAt: iso };
    const current = guardedFixture(() => ({ body: { task: { ...guardedTask, attachments: [link] }, version } }));
    await current.service.updateTask({ id: 'task-1', attachments: [{ uri: 'https://example.org' }], expectedVersion: version } as UpdateTaskInput);
    expect(current.paths()).toEqual(['GET /v1/tasks/task-1', 'PATCH /v1/guarded/tasks/task-1']);
    expect(current.calls[1].headers.get('If-Match')).toBe(`"mindwtr-entity-${version}"`);

    const changed = guardedFixture(() => ({ body: { task: guardedTask, version: newerVersion } }));
    await expect(changed.service.updateTask({ id: 'task-1', attachments: [], expectedVersion: version } as UpdateTaskInput))
      .rejects.toMatchObject({ code: 'task_version_conflict' });
    expect(changed.paths()).toEqual(['GET /v1/tasks/task-1']);
  });

  test('reports a conflict once and does not repeat the write', async () => {
    const answers = [
      [412, 'task_version_conflict', 'The task changed. Read it again and review your update before retrying.'],
      [409, 'idempotency_conflict', 'This idempotency key was already used with different task input. Reuse the original input or start a new operation.'],
    ] as const;
    for (const [status, code, message] of answers) {
      const { service, calls } = guardedFixture(() => ({ status, body: { error: 'server text' } }));
      const write = status === 412
        ? service.updateTask({ id: 'task-1', title: 'New', expectedVersion: version } as UpdateTaskInput)
        : service.addTask({ title: 'Guarded', idempotencyKey: 'request-1' } as AddTaskInput);
      await expect(write).rejects.toMatchObject({ code, message });
      expect(calls).toHaveLength(1);
    }
    const focusLimit = guardedFixture(() => ({ status: 409, body: { error: 'Focus limit reached' } }));
    await expect(focusLimit.service.updateTask({ id: 'task-1', isFocusedToday: true, expectedVersion: version } as UpdateTaskInput))
      .rejects.toMatchObject({ code: 'validation_error', message: 'Focus limit reached' });
  });

  test('says that an old server is too old and never writes without the protection', async () => {
    const { service, paths } = guardedFixture(({ path }) => (
      path.startsWith('/v1/guarded/') ? { status: 404, body: { error: 'Not found' } } : { body: { task: guardedTask } }
    ));
    expect(await service.getTask({ id: 'task-1' })).toEqual(guardedTask as never);
    const writes = [
      () => service.addTask({ title: 'Guarded', idempotencyKey: 'request-1' } as AddTaskInput),
      () => service.updateTask({ id: 'task-1', title: 'New', expectedVersion: version } as UpdateTaskInput),
      () => service.completeTask('task-1', { expectedVersion: version }),
    ];
    for (const write of writes) {
      await expect(write()).rejects.toMatchObject({
        code: 'validation_error',
        message: 'This Mindwtr Cloud server is too old for idempotencyKey and expectedVersion. Nothing was changed. Update the server to 1.4.2 or newer.',
      });
    }
    await expect(service.updateTask({ id: 'task-1', attachments: [], expectedVersion: version } as UpdateTaskInput)).rejects.toMatchObject({ code: 'validation_error' });
    expect(paths().filter((path) => !path.startsWith('GET ') && !path.includes('/v1/guarded/'))).toEqual([]);
  });

  test('refuses an unsuitable key or version before it contacts the server and never repeats the value', async () => {
    const { service, calls } = guardedFixture(() => ({ body: {} }));
    for (const idempotencyKey of ['', 'x'.repeat(129), 'secret words', '\t', '\u00e9']) {
      await expect(service.addTask({ title: 'Guarded', idempotencyKey } as AddTaskInput)).rejects.toMatchObject({
        code: 'validation_error', message: 'idempotencyKey must be 1 to 128 visible ASCII characters without spaces.',
      });
    }
    for (const expectedVersion of ['', '1', '*', `"${version}"`]) {
      const refusal = { code: 'validation_error', message: 'expectedVersion must be the version from a task read.' };
      await expect(service.updateTask({ id: 'task-1', title: 'New', expectedVersion } as UpdateTaskInput)).rejects.toMatchObject(refusal);
      await expect(service.completeTask('task-1', { expectedVersion })).rejects.toMatchObject(refusal);
    }
    expect(calls).toHaveLength(0);
  });

  test('says that the outcome is unknown when a guarded answer has no version', async () => {
    const { service } = guardedFixture(() => ({ body: { task: guardedTask } }));
    await expect(service.addTask({ title: 'Guarded', idempotencyKey: 'request-1' } as AddTaskInput)).rejects.toThrow('outcome is unknown');
    await expect(service.completeTask('task-1', { expectedVersion: version })).rejects.toThrow('outcome is unknown');
  });

  test('reads a task that the single-task address refuses from the library', async () => {
    const { service, paths } = guardedFixture(({ path }) => (
      path === '/v1/data'
        ? { body: { tasks: [{ ...guardedTask, id: 'old id' }], projects: [], sections: [], areas: [], settings: {} } }
        : { status: 400, body: { error: 'Invalid task id' } }
    ));
    expect((await service.getTask({ id: 'old id' })).title).toBe('Guarded');
    await expect(service.getTask({ id: 'missing' })).rejects.toMatchObject({ code: 'not_found', message: 'Task not found: missing' });
    expect(paths()).toEqual(['GET /v1/tasks/old%20id', 'GET /v1/data', 'GET /v1/tasks/missing', 'GET /v1/data']);
  });
});

test('a redirected Cloud read is refused before the other address is contacted', async () => {
  let contacted = 0;
  const start = async (handler: RequestListener) => {
    const server = createServer(handler);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
  };
  const other = await start((_request, response) => { contacted += 1; response.end('{}'); });
  const configured = await start((_request, response) => {
    response.writeHead(302, { location: `${other.url}/v1/data` });
    response.end();
  });
  try {
    const service = createCloudService({ url: configured.url, token: 'fixture-token' });
    await expect(service.listTasks({})).rejects.toThrow('Cloud sync refused a redirect');
    expect(contacted).toBe(0);
  } finally {
    configured.server.close();
    other.server.close();
  }
});

const cloudData: AppData = {
  tasks: [
    {
      id: 'task-next',
      title: 'Call supplier',
      status: 'next',
      tags: ['#ops'],
      contexts: ['@phone'],
      description: 'Ask about the quote',
      projectId: 'project-1',
      dueDate: '2026-01-10',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-03T00:00:00.000Z',
    },
    {
      id: 'task-inbox',
      title: 'Inbox note',
      status: 'inbox',
      tags: [],
      contexts: [],
      createdAt: '2026-01-02T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z',
    },


    {
      id: 'task-token-only',
      title: 'Call finance',
      status: 'next',
      tags: ['#quote'],
      contexts: ['@quote'],
      assignedTo: 'Quote Owner',
      description: 'No matching body text',
      projectId: 'project-1',
      dueDate: '2026-01-11',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-03T00:00:00.000Z',
    },
    {
      id: 'task-deleted',
      title: 'Deleted task',
      status: 'next',
      tags: [],
      contexts: [],
      createdAt: iso,
      updatedAt: iso,
      deletedAt: '2026-01-04T00:00:00.000Z',
    },
  ],
  projects: [
    {
      id: 'project-1',
      title: 'Project One',
      status: 'active',
      color: '#6B7280',
      order: 0,
      tagIds: [],
      createdAt: iso,
      updatedAt: iso,
    },
    {
      id: 'project-deleted',
      title: 'Deleted Project',
      status: 'active',
      color: '#6B7280',
      order: 1,
      tagIds: [],
      createdAt: iso,
      updatedAt: iso,
      deletedAt: '2026-01-04T00:00:00.000Z',
    },
  ],
  sections: [
    {
      id: 'section-1',
      projectId: 'project-1',
      title: 'Section One',
      order: 0,
      createdAt: iso,
      updatedAt: iso,
    },
  ],
  areas: [
    {
      id: 'area-1',
      name: 'Work',
      order: 0,
      createdAt: iso,
      updatedAt: iso,
    },
  ],
  people: [
    {
      id: 'person-1',
      name: 'Alex',
      createdAt: iso,
      updatedAt: iso,
    },
    {
      id: 'person-deleted',
      name: 'Deleted Person',
      createdAt: iso,
      updatedAt: iso,
      deletedAt: '2026-01-04T00:00:00.000Z',
    },
  ],
  settings: {},
};

describe('cloud-backed MCP service', () => {
  test('reads and filters self-hosted Cloud data through /v1/data', async () => {
    const requests: Array<{ url: string; authorization: string | null }> = [];
    const fetcher: typeof fetch = async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      requests.push({ url, authorization: headers.get('authorization') });
      return new Response(JSON.stringify(cloudData), { status: 200 });
    };
    const service = createCloudService({
      url: 'https://mindwtr.example.com',
      token: 'cloud-token',
      fetcher,
    });

    const tasks = await service.listTasks({
      status: 'next',
      projectId: 'project-1',
      search: 'quote',
      dueDateFrom: '2026-01-01',
      dueDateTo: '2026-01-31',
      sortBy: 'title',
      sortOrder: 'asc',
    });
    const task = await service.getTask({ id: 'task-next' });
    const projects = await service.listProjects();
    const sections = await service.listSections({ projectId: 'project-1' });
    const areas = await service.listAreas();
    const people = await service.listPeople();
    const deletedPeople = await service.listPeople({ includeDeleted: true });

    expect(requests[0]).toEqual({
      url: 'https://mindwtr.example.com/v1/data',
      authorization: 'Bearer cloud-token',
    });


    expect(tasks.map((item) => item.id)).toEqual(['task-token-only', 'task-next']);
    expect(task.title).toBe('Call supplier');
    expect(projects.map((item) => item.id)).toEqual(['project-1']);
    expect(sections.map((item) => item.id)).toEqual(['section-1']);
    expect(areas.map((item) => item.id)).toEqual(['area-1']);
    expect(people.map((item) => item.id)).toEqual(['person-1']);
    expect(deletedPeople.map((item) => item.id)).toEqual(['person-1', 'person-deleted']);
  });

  test('routes writes through the per-resource REST endpoints', async () => {
    const requests: Array<{ method: string; url: string; body: unknown }> = [];
    const fetcher: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      requests.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (method === 'GET') return new Response(JSON.stringify(cloudData), { status: 200 });
      if (method === 'DELETE') return new Response(JSON.stringify({ ok: true }), { status: 200 });
      if (url.endsWith('/v1/tasks')) {
        return new Response(JSON.stringify({ task: { ...cloudData.tasks[0], id: 'task-new', title: 'Created' } }), { status: 201 });
      }
      if (url.endsWith('/complete')) {
        return new Response(JSON.stringify({ task: { ...cloudData.tasks[0], status: 'done' } }), { status: 200 });
      }
      if (url.includes('/v1/tasks/')) {
        return new Response(JSON.stringify({ task: { ...cloudData.tasks[0], title: 'Patched' } }), { status: 200 });
      }
      if (url.includes('/v1/projects')) {
        return new Response(JSON.stringify({ project: cloudData.projects[0] }), { status: 200 });
      }
      if (url.includes('/v1/sections')) {
        return new Response(JSON.stringify({ section: cloudData.sections?.[0] }), { status: 200 });
      }
      if (url.includes('/v1/areas')) {
        return new Response(JSON.stringify({ area: cloudData.areas?.[0] }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: 'Unexpected route' }), { status: 500 });
    };
    const service = createCloudService({
      url: 'https://mindwtr.example.com',
      token: 'cloud-token',
      fetcher,
    });

    const created = await service.addTask({
      quickAdd: 'Buy milk @errands',
      recurrence: 'FREQ=WEEKLY;BYDAY=MO',
    });
    expect(created.id).toBe('task-new');
    expect(requests[0]).toMatchObject({
      method: 'POST',
      url: 'https://mindwtr.example.com/v1/tasks',
      body: {
        input: 'Buy milk @errands',
        props: {
          recurrence: {
            rule: 'weekly',
            byDay: ['MO'],
            rrule: 'FREQ=WEEKLY;BYDAY=MO',
          },
        },
      },
    });

    const patched = await service.updateTask({
      id: 'task-next',
      title: 'Patched',
      dueDate: null,
      recurrence: null,
    });
    expect(patched.title).toBe('Patched');
    expect(requests[1]).toMatchObject({
      method: 'PATCH',
      url: 'https://mindwtr.example.com/v1/tasks/task-next',
      body: { title: 'Patched', dueDate: null, recurrence: null },
    });

    const completed = await service.completeTask('task-next');
    expect(completed.status).toBe('done');
    expect(requests[2]).toMatchObject({
      method: 'POST',
      url: 'https://mindwtr.example.com/v1/tasks/task-next/complete',
    });

    const deleted = await service.deleteTask('task-deleted');
    expect(deleted.id).toBe('task-deleted');
    expect(requests[3]).toMatchObject({
      method: 'DELETE',
      url: 'https://mindwtr.example.com/v1/tasks/task-deleted',
    });
    expect(requests[4]?.method).toBe('GET');

    await service.addProject({ title: 'New project', areaId: 'area-1' });
    expect(requests[5]).toMatchObject({
      method: 'POST',
      url: 'https://mindwtr.example.com/v1/projects',
      body: { title: 'New project', props: { areaId: 'area-1' } },
    });

    await service.updateArea({ id: 'area-1', color: null });
    expect(requests[6]).toMatchObject({
      method: 'PATCH',
      url: 'https://mindwtr.example.com/v1/areas/area-1',
      body: { color: null },
    });

    await service.addSection({ projectId: 'project-1', title: 'New section' });
    expect(requests[7]).toMatchObject({
      method: 'POST',
      url: 'https://mindwtr.example.com/v1/sections',
      body: { title: 'New section', projectId: 'project-1' },
    });
  });

  test('re-reads and recomputes a task link replacement after a conditional conflict', async () => {
    const originalLink = {
      id: 'link-old', kind: 'link' as const, title: 'Old', uri: 'https://example.com/old', createdAt: iso, updatedAt: iso,
    };
    const originalFile = {
      id: 'file-1', kind: 'file' as const, title: 'Draft.pdf', uri: '', createdAt: iso, updatedAt: iso,
    };
    const changedFile = { ...originalFile, title: 'Final.pdf', updatedAt: '2026-01-02T00:00:00.000Z' };
    const addedFile = {
      id: 'file-2', kind: 'file' as const, title: 'Appendix.pdf', uri: '', createdAt: iso, updatedAt: '2026-01-02T00:00:00.000Z',
    };
    const deletedFile = {
      id: 'file-3', kind: 'file' as const, title: 'Removed.pdf', uri: '', createdAt: iso,
      updatedAt: '2026-01-02T00:00:00.000Z', deletedAt: '2026-01-02T00:00:00.000Z',
    };
    const afterConflict = {
      ...cloudData.tasks[0],
      attachments: [
        changedFile,
        addedFile,
        deletedFile,
        { ...originalLink, deletedAt: '2026-01-02T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z' },
      ],
    };
    const requests: Array<{ method: string; headers: Headers; body?: any }> = [];
    const logs: Array<{ message: string; context?: Record<string, unknown> }> = [];
    let getCount = 0;
    let patchCount = 0;
    const service = createCloudService({
      url: 'https://mindwtr.example.com',
      token: 'cloud-token',
      logInfo: (message, context) => logs.push({ message, context }),
      fetcher: async (_input, init) => {
        const method = init?.method ?? 'GET';
        const headers = new Headers(init?.headers);
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        requests.push({ method, headers, body });
        if (method === 'GET') {
          getCount += 1;
          const task = getCount === 1
            ? { ...cloudData.tasks[0], attachments: [originalFile, originalLink] }
            : afterConflict;
          return new Response(JSON.stringify({ task }), {
            status: 200,
            headers: { ETag: `"mindwtr-entity-sha256-${getCount}"` },
          });
        }
        patchCount += 1;
        if (patchCount === 1) {
          return new Response(JSON.stringify({ error: 'Entity changed; refresh and retry' }), { status: 412 });
        }
        return new Response(JSON.stringify({ task: { ...afterConflict, attachments: body.attachments } }), { status: 200 });
      },
    });

    const updated = await service.updateTask({
      id: 'task-next',
      attachments: [{ uri: 'obsidian://open?vault=work&file=notes' }],
    });

    expect(getCount).toBe(2);
    expect(patchCount).toBe(2);
    expect(requests.map((item) => item.method)).toEqual(['GET', 'PATCH', 'GET', 'PATCH']);
    expect(requests[0].headers.get('accept-encoding')).toBe('identity');
    expect(requests[1].headers.get('if-match')).toBe('"mindwtr-entity-sha256-1"');
    expect(requests[3].headers.get('if-match')).toBe('"mindwtr-entity-sha256-2"');
    expect(updated.attachments?.slice(0, 3)).toEqual([changedFile, addedFile, deletedFile]);
    expect(updated.attachments?.[3]).toMatchObject({
      id: 'link-old',
      deletedAt: '2026-01-02T00:00:00.000Z',
    });
    expect(updated.attachments?.[4]).toMatchObject({
      kind: 'link',
      uri: 'obsidian://open?vault=work&file=notes',
    });
    expect(logs).toEqual([{
      message: 'MCP attachment link replacement committed',
      context: {
        backend: 'cloud',
        entity: 'task',
      },
    }]);
  });

  test('retries an existing network-link title edit against the latest cloud entity', async () => {
    const networkUri = '\\\\host\\share\\task-notes.txt';
    const originalLink = {
      id: 'network-link', kind: 'link' as const, title: 'Old', uri: networkUri, createdAt: iso, updatedAt: iso,
    };
    const concurrentLink = { ...originalLink, title: 'Concurrent title', updatedAt: '2026-01-02T00:00:00.000Z' };
    const requests: Array<{ method: string; headers: Headers; body?: any }> = [];
    const logs: Array<{ message: string; context?: Record<string, unknown> }> = [];
    let getCount = 0;
    let patchCount = 0;
    const service = createCloudService({
      url: 'https://mindwtr.example.com',
      token: 'cloud-token',
      logInfo: (message, context) => logs.push({ message, context }),
      fetcher: async (_input, init) => {
        const method = init?.method ?? 'GET';
        const headers = new Headers(init?.headers);
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        requests.push({ method, headers, body });
        if (method === 'GET') {
          getCount += 1;
          const task = {
            ...cloudData.tasks[0],
            attachments: [getCount === 1 ? originalLink : concurrentLink],
          };
          return new Response(JSON.stringify({ task }), {
            status: 200,
            headers: { ETag: `"mindwtr-entity-sha256-network-${getCount}"` },
          });
        }
        patchCount += 1;
        if (patchCount === 1) {
          return new Response(JSON.stringify({ error: 'Entity changed; refresh and retry' }), { status: 412 });
        }
        return new Response(JSON.stringify({
          task: { ...cloudData.tasks[0], attachments: body.attachments },
        }), { status: 200 });
      },
    });

    const updated = await service.updateTask({
      id: 'task-next',
      attachments: [{ id: originalLink.id, title: 'Renamed', uri: networkUri }],
    });

    expect(getCount).toBe(2);
    expect(patchCount).toBe(2);
    expect(requests.map((item) => item.method)).toEqual(['GET', 'PATCH', 'GET', 'PATCH']);
    expect(requests[1].headers.get('if-match')).toBe('"mindwtr-entity-sha256-network-1"');
    expect(requests[3].headers.get('if-match')).toBe('"mindwtr-entity-sha256-network-2"');
    expect(requests[3].body.attachments[0]).toMatchObject({
      id: originalLink.id,
      title: 'Renamed',
      uri: networkUri,
    });
    expect(updated.attachments?.[0]).toMatchObject({
      id: originalLink.id,
      title: 'Renamed',
      uri: networkUri,
    });
    expect(logs).toEqual([{
      message: 'MCP attachment link replacement committed',
      context: {
        backend: 'cloud',
        entity: 'task',
        count: 1,
      },
    }]);
  });

  test('re-reads and recomputes a project link replacement after a conditional conflict', async () => {
    const liveLink = {
      id: 'project-link-old', kind: 'link' as const, title: 'Old', uri: 'https://example.com/old', createdAt: iso, updatedAt: iso,
    };
    const deletedFile = {
      id: 'project-file-1', kind: 'file' as const, title: 'Deleted.pdf', uri: '', createdAt: iso,
      updatedAt: '2026-01-02T00:00:00.000Z', deletedAt: '2026-01-02T00:00:00.000Z',
    };
    const originalFile = {
      id: 'project-file-2', kind: 'file' as const, title: 'Draft.pdf', uri: '', createdAt: iso, updatedAt: iso,
    };
    const changedFile = { ...originalFile, title: 'Final.pdf', updatedAt: '2026-01-02T00:00:00.000Z' };
    const addedFile = {
      id: 'project-file-3', kind: 'file' as const, title: 'New.pdf', uri: '', createdAt: iso, updatedAt: '2026-01-02T00:00:00.000Z',
    };
    const beforeConflict = { ...cloudData.projects[0], attachments: [originalFile, liveLink] };
    const afterConflict = { ...cloudData.projects[0], attachments: [changedFile, deletedFile, addedFile, liveLink] };
    const requests: Array<{ method: string; headers: Headers; body?: any }> = [];
    let getCount = 0;
    let patchCount = 0;
    const service = createCloudService({
      url: 'https://mindwtr.example.com',
      token: 'cloud-token',
      fetcher: async (_input, init) => {
        const method = init?.method ?? 'GET';
        const headers = new Headers(init?.headers);
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        requests.push({ method, headers, body });
        if (method === 'GET') {
          getCount += 1;
          return new Response(JSON.stringify({ project: getCount === 1 ? beforeConflict : afterConflict }), {
            status: 200,
            headers: { ETag: `"mindwtr-entity-sha256-project-${getCount}"` },
          });
        }
        patchCount += 1;
        if (patchCount === 1) {
          return new Response(JSON.stringify({ error: 'Entity changed; refresh and retry' }), { status: 412 });
        }
        return new Response(JSON.stringify({ project: { ...afterConflict, attachments: body.attachments } }), { status: 200 });
      },
    });

    const updated = await service.updateProject({
      id: 'project-1',
      attachments: [{ uri: 'obsidian://open?vault=work&file=project' }],
    });

    expect(getCount).toBe(2);
    expect(patchCount).toBe(2);
    expect(requests.map((item) => item.method)).toEqual(['GET', 'PATCH', 'GET', 'PATCH']);
    expect(requests[3].headers.get('if-match')).toBe('"mindwtr-entity-sha256-project-2"');
    expect(updated.attachments?.slice(0, 3)).toEqual([changedFile, deletedFile, addedFile]);
    expect(updated.attachments?.[3]?.id).toBe('project-link-old');
    expect(typeof updated.attachments?.[3]?.deletedAt).toBe('string');
    expect(updated.attachments?.[4]).toMatchObject({
      kind: 'link',
      uri: 'obsidian://open?vault=work&file=project',
    });
  });

  test('stops task and project conditional attachment writes after three conflicts', async () => {
    for (const entity of ['task', 'project'] as const) {
      let getCount = 0;
      let patchCount = 0;
      const service = createCloudService({
        url: 'https://mindwtr.example.com',
        token: 'cloud-token',
        fetcher: async (_input, init) => {
          const method = init?.method ?? 'GET';
          if (method === 'GET') {
            getCount += 1;
            const value = entity === 'task' ? cloudData.tasks[0] : cloudData.projects[0];
            return new Response(JSON.stringify({ [entity]: value }), {
              status: 200,
              headers: { ETag: `"mindwtr-entity-sha256-${entity}-${getCount}"` },
            });
          }
          patchCount += 1;
          return new Response(JSON.stringify({ error: 'Entity changed; refresh and retry' }), { status: 412 });
        },
      });

      const operation = entity === 'task'
        ? service.updateTask({ id: 'task-next', attachments: [] })
        : service.updateProject({ id: 'project-1', attachments: [] });
      await expect(operation).rejects.toThrow(
        `${entity === 'task' ? 'Task' : 'Project'} changed during attachment link update after 3 attempts; refresh and retry.`,
      );
      expect(getCount).toBe(3);
      expect(patchCount).toBe(3);
    }
  });

  test('rejects task and project attachment writes before PATCH when the server lacks a strong ETag', async () => {
    for (const entity of ['task', 'project'] as const) {
      let patchCount = 0;
      const service = createCloudService({
        url: 'https://mindwtr.example.com',
        token: 'cloud-token',
        fetcher: async (_input, init) => {
          const method = init?.method ?? 'GET';
          if (method === 'PATCH') patchCount += 1;
          const value = entity === 'task' ? cloudData.tasks[0] : cloudData.projects[0];
          return new Response(JSON.stringify({ [entity]: value }), {
            status: 200,
            ...(entity === 'project' ? { headers: { ETag: 'W/"old-server"' } } : {}),
          });
        },
      });

      const operation = entity === 'task'
        ? service.updateTask({ id: 'task-next', attachments: [] })
        : service.updateProject({ id: 'project-1', attachments: [] });
      await expect(operation).rejects.toThrow(
        'Attachment link updates require Mindwtr Cloud 1.2.8 or newer; this server did not return a strong entity ETag.',
      );
      expect(patchCount).toBe(0);
    }
  });

  for (const networkUri of ['//host/share/file.txt', 'file:///%2fhost/share/file.txt']) {
  test(`rejects new or changed network-share links before a cloud PATCH: ${networkUri}`, async () => {
    const cases = [
      {
        attachments: [],
        input: [{ uri: networkUri }],
      },
      {
        attachments: [{
          id: 'safe-link', kind: 'link' as const, title: 'Safe', uri: 'https://example.com/safe',
          createdAt: iso, updatedAt: iso,
        }],
        input: [{ id: 'safe-link', uri: networkUri }],
      },
      {
        attachments: [{
          id: 'network-link', kind: 'link' as const, title: 'Share', uri: networkUri,
          createdAt: iso, updatedAt: iso,
        }],
        input: [{ id: 'network-link', uri: '//host/share/other.txt' }],
      },
    ];

    for (const testCase of cases) {
      let patchCount = 0;
      const service = createCloudService({
        url: 'https://mindwtr.example.com',
        token: 'cloud-token',
        fetcher: async (_input, init) => {
          if ((init?.method ?? 'GET') === 'PATCH') patchCount += 1;
          return new Response(JSON.stringify({
            task: { ...cloudData.tasks[0], attachments: testCase.attachments },
          }), { status: 200, headers: { ETag: '"mindwtr-entity-sha256-task"' } });
        },
      });

      await expect(service.updateTask({ id: 'task-next', attachments: testCase.input }))
        .rejects.toThrow('Link attachment uri must not point at a network share');
      expect(patchCount).toBe(0);
    }
  });
  }

  test('refuses a quickAdd link to a network share before contacting the Cloud backend', async () => {
    let requests = 0;
    const service = createCloudService({
      url: 'https://mindwtr.example.com',
      token: 'cloud-token',
      fetcher: async () => {
        requests += 1;
        return new Response(JSON.stringify({ task: cloudData.tasks[0] }), { status: 201 });
      },
    });
    await expect(service.addTask({ quickAdd: 'Review doc /link:file://host/share/doc.txt' }))
      .rejects.toThrow('Link attachment uri must not point at a network share');
    expect(requests).toBe(0);
  });

  test('keeps scalar task and project updates unconditional', async () => {
    const requests: Array<{ method: string; headers: Headers; body?: any }> = [];
    const service = createCloudService({
      url: 'https://mindwtr.example.com',
      token: 'cloud-token',
      fetcher: async (input, init) => {
        const method = init?.method ?? 'GET';
        const headers = new Headers(init?.headers);
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        requests.push({ method, headers, body });
        const isProject = String(input).includes('/projects/');
        return new Response(JSON.stringify(isProject
          ? { project: { ...cloudData.projects[0], ...body } }
          : { task: { ...cloudData.tasks[0], ...body } }), { status: 200 });
      },
    });

    await service.updateTask({ id: 'task-next', title: 'Renamed task' });
    await service.updateProject({ id: 'project-1', title: 'Renamed project' });

    expect(requests.map((item) => item.method)).toEqual(['PATCH', 'PATCH']);
    expect(requests.every((item) => item.headers.get('if-match') === null)).toBe(true);
    expect(requests.map((item) => item.body)).toEqual([
      { title: 'Renamed task' },
      { title: 'Renamed project' },
    ]);
  });

  test('accepts null to remove every task and project link while preserving file records', async () => {
    const file = {
      id: 'file-1', kind: 'file' as const, title: 'Plan.pdf', uri: '', createdAt: iso, updatedAt: iso,
    };
    const liveLink = {
      id: 'link-live', kind: 'link' as const, title: 'Live', uri: 'https://example.com/live', createdAt: iso, updatedAt: iso,
    };
    const deletedLink = {
      id: 'link-deleted', kind: 'link' as const, title: 'Deleted', uri: 'https://example.com/deleted',
      createdAt: iso, updatedAt: iso, deletedAt: iso,
    };

    for (const entity of ['task', 'project'] as const) {
      let patchBody: {
        attachments?: Array<{ id: string; deletedAt?: string; [key: string]: unknown }>;
      } | undefined;
      const base = entity === 'task' ? cloudData.tasks[0] : cloudData.projects[0];
      const service = createCloudService({
        url: 'https://mindwtr.example.com',
        token: 'cloud-token',
        fetcher: async (_input, init) => {
          if ((init?.method ?? 'GET') === 'GET') {
            return new Response(JSON.stringify({
              [entity]: { ...base, attachments: [file, liveLink, deletedLink] },
            }), { status: 200, headers: { ETag: `"mindwtr-entity-sha256-${entity}"` } });
          }
          patchBody = JSON.parse(String(init?.body));
          return new Response(JSON.stringify({
            [entity]: { ...base, attachments: patchBody?.attachments },
          }), { status: 200 });
        },
      });

      if (entity === 'task') {
        await service.updateTask({ id: 'task-next', attachments: null });
      } else {
        await service.updateProject({ id: 'project-1', attachments: null });
      }

      expect(patchBody?.attachments?.[0]).toEqual(file);
      expect(patchBody?.attachments?.[1]?.id).toBe('link-live');
      expect(typeof patchBody?.attachments?.[1]?.deletedAt).toBe('string');
      expect(patchBody?.attachments?.[2]).toEqual(deletedLink);
    }
  });

  test('maps cloud API errors onto MCP error types', async () => {
    const service = createCloudService({
      url: 'https://mindwtr.example.com',
      token: 'cloud-token',
      fetcher: async (_input, init) => {
        if ((init?.method ?? 'GET') === 'PATCH') {
          return new Response(JSON.stringify({ error: 'Task not found' }), { status: 404 });
        }
        return new Response(JSON.stringify({ error: 'Invalid task status' }), { status: 400 });
      },
    });

    await expect(service.updateTask({ id: 'missing', title: 'x' })).rejects.toMatchObject({
      name: 'NotFoundError',
      message: 'Task not found',
    });
    await expect(service.addTask({ title: 'x', status: 'bogus' as never })).rejects.toMatchObject({
      name: 'ValidationError',
      message: 'Invalid task status',
    });
  });

  test('a conflict the server refuses with 409 is a validation error with the server message', async () => {
    let refusal = '';
    const service = createCloudService({
      url: 'https://mindwtr.example.com',
      token: 'cloud-token',
      fetcher: async () => new Response(JSON.stringify({ error: refusal }), { status: 409 }),
    });
    const conflicts: [string, () => Promise<unknown>][] = [
      ['Area name already exists', () => service.updateArea({ id: 'area-1', name: 'Work' })],
      ['Cannot move section between inactive projects', () => service.updateSection({ id: 'section-1', title: 'Moved' })],
      ['Focus limit reached', () => service.updateTask({ id: 'task-next', isFocusedToday: true })],
      ['Focus limit reached', () => service.completeTask('task-next')],
    ];
    for (const [message, write] of conflicts) {
      refusal = message;
      await expect(write()).rejects.toMatchObject({ code: 'validation_error', message });
    }
  });

  test('rejects unsupported cloud writes with clear errors', async () => {
    const service = createCloudService({
      url: 'https://mindwtr.example.com',
      token: 'cloud-token',
      fetcher: async () => new Response(JSON.stringify(cloudData), { status: 200 }),
    });

    await expect(service.addPerson({ name: 'Alex' })).rejects.toThrow('does not support person edits');
    await expect(service.restoreTask('task-deleted')).rejects.toThrow('does not support restoring');
  });

  test('requires either title or quickAdd when adding a task', async () => {
    const service = createCloudService({
      url: 'https://mindwtr.example.com',
      token: 'cloud-token',
      fetcher: async () => new Response(JSON.stringify(cloudData), { status: 200 }),
    });

    await expect(service.addTask({})).rejects.toThrow('Either title or quickAdd is required');
    await expect(service.addTask({ title: 'a', quickAdd: 'b' })).rejects.toThrow('not both');
  });
});

describe('Cloud data read diagnostics', () => {
  const collectLogs = () => {
    const info: Array<{ message: string; context?: Record<string, unknown> }> = [];
    const warn: Array<{ message: string; context?: Record<string, unknown> }> = [];
    return {
      info,
      warn,
      logInfo: (message: string, context?: Record<string, unknown>) => { info.push({ message, context }); },
      logWarn: (message: string, context?: Record<string, unknown>) => { warn.push({ message, context }); },
    };
  };

  test('warns once per process when the token reads an empty snapshot', async () => {
    const logs = collectLogs();
    const service = createCloudService({
      url: 'https://mindwtr.example.com',
      token: 'cloud-token',
      logInfo: logs.logInfo,
      logWarn: logs.logWarn,
      fetcher: async () => new Response(JSON.stringify({ tasks: [], projects: [], sections: [], areas: [], settings: {} }), { status: 200 }),
    });

    await service.listTasks({});
    await service.listProjects();
    await service.listAreas();

    expect(logs.info.filter((entry) => entry.message === 'Cloud data read')).toEqual([{
      message: 'Cloud data read',
      context: { tasks: 0, liveTasks: 0, projects: 0, liveProjects: 0, areas: 0, liveAreas: 0 },
    }]);
    expect(logs.warn).toEqual([{
      message: 'The Cloud server returned no data for this token. Each token opens one account\'s data. Use a token for the account your apps sync with.',
      context: undefined,
    }]);
  });

  test('logs counts once and does not warn when the snapshot has data', async () => {
    const logs = collectLogs();
    const service = createCloudService({
      url: 'https://mindwtr.example.com',
      token: 'cloud-token',
      logInfo: logs.logInfo,
      logWarn: logs.logWarn,
      fetcher: async () => new Response(JSON.stringify(cloudData), { status: 200 }),
    });

    await service.listTasks({});
    await service.listProjects();

    expect(logs.info.filter((entry) => entry.message === 'Cloud data read')).toEqual([{
      message: 'Cloud data read',
      context: { tasks: 4, liveTasks: 3, projects: 2, liveProjects: 1, areas: 1, liveAreas: 1 },
    }]);
    expect(logs.warn).toEqual([]);
  });

  test('a failed read does not use up the first-read line', async () => {
    const logs = collectLogs();
    let calls = 0;
    const service = createCloudService({
      url: 'https://mindwtr.example.com',
      token: 'cloud-token',
      logInfo: logs.logInfo,
      logWarn: logs.logWarn,
      fetcher: async () => {
        calls += 1;
        if (calls === 1) return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });
        return new Response(JSON.stringify(cloudData), { status: 200 });
      },
    });

    await expect(service.listTasks({})).rejects.toThrow();
    await service.listTasks({});

    expect(logs.info.filter((entry) => entry.message === 'Cloud data read')).toHaveLength(1);
  });
});
