import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import { createCloudService } from './cloud-service.js';
import { registerMindwtrTools } from './index.js';
import { createLocalApiService } from './local-api-service.js';
import type { Task } from './queries.js';
import type { MindwtrService } from './service.js';

type SavedAnswer = { task: Task; version: string };
type AgentAnswer = Partial<SavedAnswer> & { code?: string; error?: string };
type AnswerKind = 'saved' | 'task_version_conflict' | 'idempotency_conflict';
type Step = {
  op: 'create' | 'edit' | 'complete' | 'deviceEdit' | 'deviceDelete';
  key?: string;
  input?: { title: string; props: Record<string, unknown> };
  on?: string;
  id?: string;
  patch?: Record<string, unknown>;
  as?: string;
  answer?: AnswerKind;
  sameTaskAs?: string;
  otherTaskThan?: string;
  sameVersionAs?: string;
  otherVersionThan?: string;
  tasks?: number;
  stored?: { task: string; deleted?: boolean; fields: Record<string, unknown> };
};

const { cases } = JSON.parse(readFileSync(
  new URL('../../../packages/core/src/__fixtures__/agent-task-writes.json', import.meta.url),
  'utf8',
)) as { cases: Array<{ name: string; steps: Step[] }> };

const token = 'agent-writes-throwaway-token';

type ToolHandler = (input: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>;
const toolsFor = (service: MindwtrService, backend: { cloud: true } | { localApi: true }) => {
  const handlers = new Map<string, ToolHandler>();
  const server = { registerTool: (name: string, _meta: unknown, handler: ToolHandler) => handlers.set(name, handler) };
  registerMindwtrTools(server as unknown as McpServer, service, false, backend);
  return async (name: string, input: Record<string, unknown>): Promise<AgentAnswer> => (
    JSON.parse((await handlers.get(name)!(input)).content[0].text)
  );
};

type AgentCall = 'create' | 'edit' | 'complete';
const desktopVersion = `sha256-${'a'.repeat(64)}`;
const desktopTask = {
  id: 'task-1', title: 'Draft', status: 'inbox', tags: [], contexts: [], rev: 1, revBy: 'device',
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
};
const desktopReplies = {
  saved: { status: 200, body: { task: desktopTask, version: desktopVersion } },
  task_version_conflict: { status: 412, body: { code: 'task_version_conflict', error: 'Task version does not match' } },
  idempotency_conflict: { status: 409, body: { code: 'idempotency_conflict', error: 'Idempotency token was already used with a different request' } },
} satisfies Record<AnswerKind, unknown>;
const agentCalls = {
  create: ['mindwtr_add_task', { title: 'Draft', idempotencyKey: 'request-1' }],
  edit: ['mindwtr_update_task', { id: 'task-1', title: 'Draft', expectedVersion: desktopVersion }],
  complete: ['mindwtr_complete_task', { id: 'task-1', expectedVersion: desktopVersion }],
} as const;
const desktopAnswer = async (call: AgentCall, kind: AnswerKind): Promise<AgentAnswer> => {
  const { status, body } = desktopReplies[kind];
  const fetcher: typeof fetch = async () => new Response(JSON.stringify(body), {
    status: call === 'create' && kind === 'saved' ? 201 : status,
    headers: kind === 'saved' ? { ETag: `"${desktopVersion}"` } : {},
  });
  const service = createLocalApiService({ url: 'http://127.0.0.1:3456', token, fetcher });
  const [name, input] = agentCalls[call];
  return await toolsFor(service, { localApi: true })(name, input);
};

describe('agent task writes against the real Cloud server', () => {
  let dataDir = '';
  let origin = '';
  let stopServer = () => {};

  beforeEach(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'mindwtr-agent-writes-'));
    const cloud = await import(new URL('../../cloud/src/server.ts', import.meta.url).href);
    const server = await cloud.startCloudServer({
      host: '127.0.0.1', port: 0, dataDir, maxPerWindow: 1_000, allowedAuthTokens: new Set([token]),
    });
    origin = `http://127.0.0.1:${server.port}`;
    stopServer = server.stop;
  });
  afterEach(() => {
    stopServer();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const fromDevice = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`${origin}/v1${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    expect(response.status).toBe(200);
    return await response.json();
  };

  for (const { name, steps } of cases) {
    test(name, async () => {
      const callTool = toolsFor(createCloudService({ url: origin, token }), { cloud: true });
      const saved = new Map<string, SavedAnswer>();
      for (const step of steps) {
        const target = step.on ? saved.get(step.on)! : undefined;
        if (step.op === 'deviceEdit') await fromDevice('PATCH', `/tasks/${target!.task.id}`, step.patch);
        if (step.op === 'deviceDelete') await fromDevice('DELETE', `/tasks/${target!.task.id}`);
        if (step.answer) {
          const answer = step.op === 'create'
            ? await callTool('mindwtr_add_task', { title: step.input!.title, ...step.input!.props, idempotencyKey: step.key })
            : await callTool(step.op === 'edit' ? 'mindwtr_update_task' : 'mindwtr_complete_task', {
              id: step.id ?? target!.task.id, expectedVersion: target!.version, ...step.patch,
            });
          expect(answer.code ?? 'saved').toBe(step.answer);
          if (step.answer === 'saved') expect(Object.keys(answer).sort()).toEqual(['task', 'version']);
          else expect(answer).toEqual(await desktopAnswer(step.op as AgentCall, step.answer));
          if (step.as) saved.set(step.as, answer as SavedAnswer);
          if (step.sameTaskAs) expect(answer.task!.id).toBe(saved.get(step.sameTaskAs)!.task.id);
          if (step.otherTaskThan) expect(answer.task!.id).not.toBe(saved.get(step.otherTaskThan)!.task.id);
          if (step.sameVersionAs) expect(answer.version).toBe(saved.get(step.sameVersionAs)!.version);
          if (step.otherVersionThan) expect(answer.version).not.toBe(saved.get(step.otherVersionThan)!.version);
        }
        const tasks = (await fromDevice('GET', '/data')).tasks as Task[];
        if (step.tasks !== undefined) expect(tasks).toHaveLength(step.tasks);
        if (step.stored) {
          const stored = tasks.find((task) => task.id === saved.get(step.stored!.task)!.task.id)!;
          expect(stored).toMatchObject(step.stored.fields);
          expect(Boolean(stored.deletedAt)).toBe(step.stored.deleted ?? false);
        }
      }
    });
  }
});

test('the desktop answers of the shared cases reach an agent in the same form', async () => {
  for (const { steps } of cases) {
    for (const { op, answer } of steps) {
      if (!answer) continue;
      const received = await desktopAnswer(op as AgentCall, answer);
      expect(received.code ?? 'saved').toBe(answer);
      if (answer === 'saved') expect(Object.keys(received).sort()).toEqual(['task', 'version']);
    }
  }
});
