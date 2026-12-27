import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

import { createCloudService } from './cloud-service.js';
import { createMindwtrMcpServer, type ServerConfig } from './index.js';
import { createLocalApiService } from './local-api-service.js';
import type { Task } from './queries.js';
import { createService, type MindwtrService } from './service.js';

const at = '2026-12-01T09:00:00.000Z';
const named: Task = { id: 'named', title: 'Call the bank', status: 'next', tags: [], contexts: [], createdAt: at, updatedAt: at, rev: 1, revBy: 'desktop' };
const alreadyBlank: Task = { ...named, id: 'already-blank', title: '' };
const library = { tasks: [named, alreadyBlank], projects: [], sections: [], areas: [], people: [], settings: { deviceId: 'desktop' } };

const REAL_SQLITE_TEST_TIMEOUT_MS = 20_000;

describe('a task title can never become blank', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mindwtr-mcp-blank-title-'));
  const patches: string[] = [];
  const fetcher = (async (_input: unknown, init?: RequestInit) => {
    if (init?.method === 'PATCH') patches.push(String(init.body));
    return new Response(JSON.stringify({ task: named }), { status: 200 });
  }) as typeof fetch;
  let backends: { name: string; service: MindwtrService; config: ServerConfig }[] = [];

  beforeAll(() => {
    writeFileSync(join(dir, 'data.json'), JSON.stringify(library));
    backends = [
      { name: 'sqlite', service: createService({ dbPath: join(dir, 'mindwtr.db'), readonly: false }), config: { backend: 'local', readonly: false, keepAlive: false } },
      { name: 'cloud', service: createCloudService({ url: 'https://mindwtr.example.com', token: 'token', fetcher }), config: { backend: 'cloud', cloudUrl: 'https://mindwtr.example.com', cloudToken: 'token', allowInsecureHttp: false, readonly: false, keepAlive: false } },
      { name: 'local api', service: createLocalApiService({ url: 'http://127.0.0.1:43123', token: 'token', fetcher }), config: { backend: 'api', apiUrl: 'http://127.0.0.1:43123', apiToken: 'token', readonly: false, keepAlive: false } },
    ];
  });

  afterAll(async () => {
    for (const { service } of backends) await service.close();
    rmSync(dir, { recursive: true, force: true });
  });

  for (const title of ['', '   ']) test(`every service refuses the title ${JSON.stringify(title)} with validation_error and sends nothing`, async () => {
    for (const { service } of backends) {
      await expect(service.updateTask({ id: 'named', title, status: 'waiting' })).rejects.toMatchObject({ code: 'validation_error' });
    }
    expect(patches).toEqual([]);
    expect(await backends[0]!.service.getTask({ id: 'named' })).toMatchObject({ title: 'Call the bank', status: 'next', rev: 1 });
  }, REAL_SQLITE_TEST_TIMEOUT_MS);

  for (const title of ['', '   ']) test(`every update tool refuses the title ${JSON.stringify(title)} before the service runs`, async () => {
    for (const { name, config } of backends) {
      const calls: string[] = [];
      const service = { updateTask: async () => { calls.push(name); return named; } } as unknown as MindwtrService;
      const server = createMindwtrMcpServer(service, config);
      const client = new Client({ name: 'blank-title-test', version: '1.0.0' });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      try {
        const reply = await client.callTool({ name: 'mindwtr_update_task', arguments: { id: 'named', title } }) as { isError?: boolean; content: { text: string }[] };
        expect(reply.isError).toBe(true);
        expect(reply.content[0]!.text).toContain('Task title is required');
        expect(calls).toEqual([]);
      } finally {
        await client.close();
        await server.close();
      }
    }
  });

  test('a task that already has a blank title still accepts other edits and a new title', async () => {
    const { service } = backends[0]!;
    expect(await service.updateTask({ id: 'already-blank', status: 'waiting' })).toMatchObject({ title: '', status: 'waiting' });
    expect(await service.updateTask({ id: 'already-blank', title: '  Renamed  ' })).toMatchObject({ title: 'Renamed', status: 'waiting' });
  }, REAL_SQLITE_TEST_TIMEOUT_MS);
});
