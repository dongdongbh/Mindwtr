import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import { createCloudService } from './cloud-service.js';
import { parseArgs } from './flags.js';
import { createMindwtrMcpServer, logServerStartup, registerMindwtrTools, resolveServerConfig, resolveServerModeFlags, type ServerConfig } from './index.js';
import { createLocalApiService } from './local-api-service.js';
import type { Task } from './queries.js';
import { createService, type MindwtrService } from './service.js';

const iso = '2026-03-01T00:00:00.000Z';
const inboxTask: Task = { id: 'created', title: 'Call the bank', status: 'inbox', tags: [], contexts: [], createdAt: iso, updatedAt: iso };

const OUT_OF_SCOPE_WRITE_TOOLS = [
  'mindwtr_update_task', 'mindwtr_complete_task', 'mindwtr_delete_task', 'mindwtr_restore_task', 'mindwtr_reopen_task',
  'mindwtr_add_project', 'mindwtr_update_project', 'mindwtr_delete_project',
  'mindwtr_add_section', 'mindwtr_update_section', 'mindwtr_delete_section',
  'mindwtr_add_area', 'mindwtr_update_area', 'mindwtr_delete_area',
  'mindwtr_add_person', 'mindwtr_update_person', 'mindwtr_rename_person', 'mindwtr_delete_person',
];

const INBOX_ADD_FIELDS = [
  'assignedTo', 'attachments', 'checklist', 'contexts', 'description', 'dueDate', 'dueReminderLeadMinutes', 'energyLevel',
  'location', 'priority', 'recurrence', 'relativeStartOffset', 'reminderPolicy', 'repeatReminderMinutes', 'reviewAt',
  'startReminderLeadMinutes', 'startTime', 'suppressMindwtrReminders', 'tags', 'taskMode', 'textDirection', 'timeEstimate', 'title',
];

const createRecordingService = (calls: string[], unsupportedTools?: MindwtrService['unsupportedTools']): MindwtrService => new Proxy({} as MindwtrService, {
  get: (_target, property) => {
    if (property === 'unsupportedTools') return unsupportedTools;
    if (typeof property !== 'string' || property === 'then') return undefined;
    return async (...args: unknown[]) => {
      calls.push(property === 'addTask' ? `addTask:${JSON.stringify(args[0])}` : property);
      if (property.startsWith('list')) return [];
      return inboxTask;
    };
  },
});

const registeredNames = (service: MindwtrService, options: { localApi?: boolean; inboxOnly?: boolean }): string[] => {
  const names: string[] = [];
  const server = { registerTool: (name: string) => { names.push(name); } } as unknown as McpServer;
  registerMindwtrTools(server, service, false, options);
  return names.sort();
};

const connect = async (service: MindwtrService, config: ServerConfig) => {
  const server = createMindwtrMcpServer(service, config);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'inbox-scope-test', version: '1.0.0' });
  await client.connect(clientTransport);
  return { client, close: async () => { await client.close(); await server.close(); } };
};

const isRefused = async (client: Client, name: string, args: Record<string, unknown>): Promise<boolean> => {
  try {
    const result = await client.callTool({ name, arguments: args });
    return result.isError === true;
  } catch {
    return true;
  }
};

const localInboxConfig: ServerConfig = { backend: 'local', readonly: false, inboxOnly: true, keepAlive: false };
const apiInboxConfig: ServerConfig = { backend: 'api', apiUrl: 'http://127.0.0.1:43123', apiToken: 'token', readonly: false, inboxOnly: true, keepAlive: false };
const cloudInboxConfig: ServerConfig = { backend: 'cloud', cloudUrl: 'https://mindwtr.example.com', cloudToken: 'token', allowInsecureHttp: false, readonly: false, inboxOnly: true, keepAlive: false };

describe('inbox write scope flags', () => {
  test('--write=inbox and MINDWTR_MCP_WRITE=inbox open a writable server limited to the Inbox', () => {
    expect(resolveServerModeFlags(parseArgs(['--write=inbox']), {})).toMatchObject({ readonly: false, inboxOnly: true });
    expect(resolveServerModeFlags(parseArgs(['--write', 'Inbox']), {})).toMatchObject({ readonly: false, inboxOnly: true });
    expect(resolveServerModeFlags(parseArgs([]), { MINDWTR_MCP_WRITE: 'inbox' })).toMatchObject({ readonly: false, inboxOnly: true });
  });

  test('the command-line flag wins over the environment, and --readonly wins over both', () => {
    expect(resolveServerModeFlags(parseArgs(['--write']), { MINDWTR_MCP_WRITE: 'inbox' })).toMatchObject({ readonly: false });
    expect(resolveServerModeFlags(parseArgs(['--write']), { MINDWTR_MCP_WRITE: 'inbox' }).inboxOnly).toBeUndefined();
    expect(resolveServerModeFlags(parseArgs(['--write=false']), { MINDWTR_MCP_WRITE: 'inbox' })).toMatchObject({ readonly: true });
    expect(resolveServerModeFlags(parseArgs(['--write=inbox']), { MINDWTR_MCP_WRITE: 'true' })).toMatchObject({ readonly: false, inboxOnly: true });
    const readonlyWins = resolveServerModeFlags(parseArgs(['--write=inbox', '--readonly']), {});
    expect(readonlyWins.readonly).toBe(true);
    expect(readonlyWins.inboxOnly).toBeUndefined();
  });

  test('plain --write keeps every write tool, as before', () => {
    expect(resolveServerModeFlags(parseArgs(['--write']), {})).toEqual({ allowWrite: true, readonly: false, keepAlive: true });
  });

  test('the startup log says the server runs in the inbox write scope', () => {
    const written: string[] = [];
    const stderr = spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown) => { written.push(String(chunk)); return true; }) as never);
    try {
      logServerStartup(resolveServerConfig(parseArgs(['--write=inbox', '--db', '/x/mindwtr.db']), {}), false);
    } finally {
      stderr.mockRestore();
    }
    expect(JSON.parse(written[0]!).context).toMatchObject({ write: 'true', writeScope: 'inbox', releaseCheck: 'v1.4.1/mcp-inbox-write-scope' });
  });

  test('every backend carries the inbox scope into its config', () => {
    expect(resolveServerConfig(parseArgs(['--write=inbox', '--db', '/x/mindwtr.db']), {})).toMatchObject({ backend: 'local', readonly: false, inboxOnly: true });
    expect(resolveServerConfig(parseArgs(['--write=inbox', '--api-url', 'http://127.0.0.1:3456']), { MINDWTR_MCP_API_TOKEN: 'token' })).toMatchObject({ backend: 'api', readonly: false, inboxOnly: true });
    expect(resolveServerConfig(parseArgs(['--write=inbox', '--cloud-url', 'https://mindwtr.example.com']), { MINDWTR_MCP_CLOUD_TOKEN: 'token' })).toMatchObject({ backend: 'cloud', readonly: false, inboxOnly: true });
  });
});

describe('inbox write scope tool advertisement', () => {
  const readTools = (names: string[]) => names.filter((name) => !OUT_OF_SCOPE_WRITE_TOOLS.includes(name));

  test('each backend advertises its read tools and mindwtr_add_task only', () => {
    const local = createRecordingService([]);
    const cloud = createCloudService({ url: 'https://mindwtr.example.com', token: 'token', fetcher: async () => new Response('{}') });
    const localApi = createLocalApiService({ url: 'http://127.0.0.1:43123', token: 'token', fetcher: async () => new Response('{}') });
    for (const [service, localApiMode] of [[local, false], [cloud, false], [localApi, true]] as const) {
      const full = registeredNames(service, { localApi: localApiMode });
      const inbox = registeredNames(service, { localApi: localApiMode, inboxOnly: true });
      expect(full).toContain('mindwtr_update_task');
      expect(inbox).toContain('mindwtr_add_task');
      expect(inbox).toEqual(readTools(full));
    }
  });

  test('the inbox add schema is an allowlist that cannot set a status or file the task', async () => {
    for (const config of [localInboxConfig, apiInboxConfig, cloudInboxConfig]) {
      const { client, close } = await connect(createRecordingService([]), config);
      try {
        const { tools } = await client.listTools();
        const addTask = tools.find((tool) => tool.name === 'mindwtr_add_task');
        const fields = Object.keys((addTask?.inputSchema as { properties?: Record<string, unknown> }).properties ?? {}).sort();
        const expected = config.backend === 'local' ? INBOX_ADD_FIELDS : [...INBOX_ADD_FIELDS, 'idempotencyKey'].sort();
        expect(fields).toEqual(expected);
        expect(tools.map((tool) => tool.name).filter((name) => OUT_OF_SCOPE_WRITE_TOOLS.includes(name))).toEqual([]);
      } finally {
        await close();
      }
    }
  });
});

describe('inbox write scope refusals', () => {
  test('a client that calls an unadvertised write tool anyway is refused and nothing runs', async () => {
    for (const config of [localInboxConfig, apiInboxConfig, cloudInboxConfig]) {
      const calls: string[] = [];
      const { client, close } = await connect(createRecordingService(calls), config);
      try {
        for (const name of OUT_OF_SCOPE_WRITE_TOOLS) {
          expect(await isRefused(client, name, { id: 'task-1', title: 'x', name: 'x', projectId: 'p1' })).toBe(true);
        }
        expect(calls).toEqual([]);
      } finally {
        await close();
      }
    }
  });

  test('an add that sets a status, a project, a section, an area, a view section, a cancellation or quick-add text is rejected', async () => {
    const calls: string[] = [];
    const { client, close } = await connect(createRecordingService(calls), localInboxConfig);
    try {
      for (const extra of [
        { status: 'next' }, { status: 'inbox' }, { projectId: 'p1' }, { sectionId: 's1' }, { areaId: 'a1' },
        { viewSectionIds: { someday: 'books' } }, { cancelledAt: iso }, { isFocusedToday: true },
      ]) {
        expect(await isRefused(client, 'mindwtr_add_task', { title: 'Call the bank', ...extra })).toBe(true);
      }
      expect(await isRefused(client, 'mindwtr_add_task', { quickAdd: 'Call the bank +Finance' })).toBe(true);
      expect(calls).toEqual([]);
    } finally {
      await close();
    }
  });

  test('the add handler itself refuses filing fields, so the scope does not rest on schema validation alone', async () => {
    const calls: string[] = [];
    let handler: ((input: Record<string, unknown>) => Promise<{ isError?: boolean }>) | undefined;
    const server = {
      registerTool: (name: string, _meta: unknown, registered: typeof handler) => { if (name === 'mindwtr_add_task') handler = registered; },
    } as unknown as McpServer;
    registerMindwtrTools(server, createRecordingService(calls), false, { inboxOnly: true });
    expect((await handler!({ title: 'Call the bank', projectId: 'p1' })).isError).toBe(true);
    expect((await handler!({ title: 'Call the bank', status: 'next' })).isError).toBe(true);
    expect(calls).toEqual([]);
  });

  test('an allowed add always reaches the backend with status inbox', async () => {
    const calls: string[] = [];
    const { client, close } = await connect(createRecordingService(calls), localInboxConfig);
    try {
      const result = await client.callTool({ name: 'mindwtr_add_task', arguments: { title: 'Call the bank', dueDate: '2026-03-20', contexts: ['@phone'] } });
      expect(Boolean(result.isError)).toBe(false);
      expect(calls).toHaveLength(1);
      expect(JSON.parse(calls[0]!.slice('addTask:'.length))).toMatchObject({ title: 'Call the bank', status: 'inbox', dueDate: '2026-03-20', contexts: ['@phone'] });
    } finally {
      await close();
    }
  });
});

describe('inbox write scope on each real backend', () => {
  let tempDir = '';
  let local: MindwtrService;

  beforeAll(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'mindwtr-mcp-inbox-scope-'));
    writeFileSync(join(tempDir, 'data.json'), JSON.stringify({ tasks: [], projects: [], sections: [], areas: [], people: [], settings: {} }));
    local = createService({ dbPath: join(tempDir, 'mindwtr.db'), readonly: false });
  });

  afterAll(async () => {
    await local.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  test('direct database: the added task is stored in the Inbox', async () => {
    const { client, close } = await connect(local, localInboxConfig);
    try {
      const peopleBefore = await local.listPeople();
      const result = await client.callTool({ name: 'mindwtr_add_task', arguments: { title: 'Call the bank', assignedTo: 'Someone New' } });
      const { task } = JSON.parse((result.content as Array<{ text: string }>)[0]!.text) as { task: Task };
      expect(task.status).toBe('inbox');
      const stored = await local.getTask({ id: task.id });
      expect(stored).toMatchObject({ status: 'inbox', assignedTo: 'Someone New' });
      expect([stored.projectId, stored.sectionId, stored.areaId]).toEqual([undefined, undefined, undefined]);
      expect(await local.listPeople()).toEqual(peopleBefore);
    } finally {
      await close();
    }
  });

  test('Local API and Cloud: the create request carries status inbox', async () => {
    const bodies: unknown[] = [];
    const fetcher = (async (_input: unknown, init?: RequestInit) => {
      if (init?.method === 'POST') bodies.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ task: inboxTask }), { status: 201 });
    }) as typeof fetch;
    const localApi = createLocalApiService({ url: 'http://127.0.0.1:43123', token: 'token', fetcher });
    const cloud = createCloudService({ url: 'https://mindwtr.example.com', token: 'token', fetcher });
    for (const [service, config] of [[localApi, apiInboxConfig], [cloud, cloudInboxConfig]] as const) {
      const { client, close } = await connect(service as MindwtrService, config);
      try {
        await client.callTool({ name: 'mindwtr_add_task', arguments: { title: 'Call the bank' } });
      } finally {
        await close();
      }
    }
    expect(bodies).toEqual([
      { title: 'Call the bank', props: { status: 'inbox' } },
      { title: 'Call the bank', props: { status: 'inbox' } },
    ]);
  });
});
