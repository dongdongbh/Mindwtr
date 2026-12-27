import { describe, expect, spyOn, test } from 'bun:test';
import { spawn, spawnSync } from 'child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { tmpdir } from 'os';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';

import { logServerStartup, parseArgs, resolveDebugMode, resolveServerConfig } from './index.js';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const packageVersion = (JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')) as { version: string }).version;

const SYNC_TOKEN = 'sync-token-7d1f0c9e4b2a';
const OTHER_TOKEN = 'other-token-3a8e5f6b9c1d';
const PRIVATE_TITLE = 'Private title for the dentist';
const iso = '2026-01-01T00:00:00.000Z';

const captureStderr = (run: () => void): string[] => {
  const lines: string[] = [];
  const spy = spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
    lines.push(String(chunk));
    return true;
  });
  const stdoutSpy = spyOn(process.stdout, 'write').mockImplementation(() => {
    throw new Error('MCP logs must not write to stdout');
  });
  try {
    run();
  } finally {
    spy.mockRestore();
    stdoutSpy.mockRestore();
  }
  return lines;
};

describe('MCP debug mode', () => {
  test('turns on with --debug or MINDWTR_MCP_DEBUG and stays off by default', () => {
    expect(resolveDebugMode(parseArgs([]), {})).toBe(false);
    expect(resolveDebugMode(parseArgs(['--debug']), {})).toBe(true);
    expect(resolveDebugMode(parseArgs([]), { MINDWTR_MCP_DEBUG: '1' })).toBe(true);
    expect(resolveDebugMode(parseArgs(['--debug=false']), { MINDWTR_MCP_DEBUG: '1' })).toBe(false);
    expect(() => resolveDebugMode(parseArgs([]), { MINDWTR_MCP_DEBUG: 'loud' })).toThrow(/MINDWTR_MCP_DEBUG/);
  });
});

describe('MCP startup line', () => {
  test('names version, backend, transport and write mode, and keeps only the Cloud URL origin', () => {
    const config = resolveServerConfig(
      parseArgs(['--cloud-url', 'https://alice:hunter2@cloud.example.com:8443/team/v1/data?token=abc']),
      { MINDWTR_MCP_CLOUD_TOKEN: SYNC_TOKEN },
    );
    const lines = captureStderr(() => logServerStartup(config, false));

    expect(lines).toHaveLength(1);
    const record = JSON.parse(lines[0]!);
    expect(record).toMatchObject({
      level: 'info',
      scope: 'mcp',
      message: 'MCP server starting',
      context: {
        version: packageVersion,
        backend: 'cloud',
        transport: 'stdio',
        write: 'false',
        debug: 'false',
        origin: 'https://cloud.example.com:8443/',
      },
    });
    expect(lines[0]).not.toContain(SYNC_TOKEN);
    expect(lines[0]).not.toContain('alice');
    expect(lines[0]).not.toContain('hunter2');
    expect(lines[0]).not.toContain('/team');
    expect(lines[0]).not.toContain('abc');
  });

  test('reports the SQLite backend without an origin and the HTTP transport when it is on', () => {
    const config = resolveServerConfig(
      parseArgs(['--db', '/home/someone/mindwtr.db', '--write', '--http', '--http-token', 'http-token-0123456789abcdef']),
      {},
    );
    const lines = captureStderr(() => logServerStartup(config, true));

    const record = JSON.parse(lines[0]!);
    expect(record.context).toEqual({
      version: packageVersion,
      backend: 'sqlite',
      transport: 'http',
      write: 'true',
      debug: 'true',
    });
  });
});

type CloudFixture = { server: Server; url: string; requests: Array<{ path: string; authorization?: string }> };

const startFakeCloud = async (): Promise<CloudFixture> => {
  const requests: CloudFixture['requests'] = [];
  const data = {
    tasks: [
      { id: 'task-1', title: PRIVATE_TITLE, status: 'next', tags: [], contexts: [], createdAt: iso, updatedAt: iso },
      { id: 'task-2', title: 'Deleted task', status: 'inbox', tags: [], contexts: [], createdAt: iso, updatedAt: iso, deletedAt: iso },
    ],
    projects: [],
    sections: [],
    areas: [{ id: 'area-1', name: 'Home', order: 0, createdAt: iso, updatedAt: iso }],
    people: [],
    settings: {},
  };
  const empty = { tasks: [], projects: [], sections: [], areas: [], settings: {} };
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    requests.push({ path, authorization: req.headers.authorization });
    res.setHeader('Content-Type', 'application/json');
    if (path !== '/v1/data' || req.method !== 'GET') {
      res.statusCode = 404;
      res.end(JSON.stringify({ error: 'Not found' }));
      return;
    }
    res.end(JSON.stringify(req.headers.authorization === `Bearer ${SYNC_TOKEN}` ? data : empty));
  });
  await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const { port } = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${port}`, requests };
};

type StdioRun = { stdout: string[]; stderr: string; records: Array<Record<string, any>>; toolTexts: string[] };

type ToolCall = { name: string; arguments: Record<string, unknown> };
const READ_CALLS: ToolCall[] = [{ name: 'mindwtr_list_tasks', arguments: {} }, { name: 'mindwtr_list_areas', arguments: {} }];

const runStdioSession = async (args: string[], env: Record<string, string>, calls = READ_CALLS): Promise<StdioRun> => {
  const child = spawn(process.execPath, [join(packageRoot, 'src/cli.ts'), ...args], {
    cwd: packageRoot,
    env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const closed = new Promise<number | null>((resolveClose) => child.once('close', resolveClose));
  const stdout: string[] = [];
  const pending = new Map<number, (record: any) => void>();
  let stdoutBuffer = '';
  let stderr = '';
  let nextId = 1;
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    stdoutBuffer += chunk;
    while (stdoutBuffer.includes('\n')) {
      const end = stdoutBuffer.indexOf('\n');
      const line = stdoutBuffer.slice(0, end);
      stdoutBuffer = stdoutBuffer.slice(end + 1);
      stdout.push(line);
      try {
        const record = JSON.parse(line);
        pending.get(record.id)?.(record);
        pending.delete(record.id);
      } catch {
        continue;
      }
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => { stderr += chunk; });
  const request = (method: string, params: unknown): Promise<any> => new Promise((resolveResponse) => {
    const id = nextId++;
    pending.set(id, resolveResponse);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });

  const toolTexts: string[] = [];
  try {
    await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'logging-test', version: '1.0' } });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    for (const call of calls) {
      const response = await request('tools/call', call);
      toolTexts.push(String(response.result?.content?.[0]?.text ?? ''));
    }
    child.stdin.end();
    await closed;
  } finally {
    if (child.exitCode === null) child.kill('SIGKILL');
  }
  const records = stderr.split('\n').filter((line) => line.startsWith('{')).map((line) => JSON.parse(line) as Record<string, any>);
  return { stdout: stdout.filter(Boolean), stderr, records, toolTexts };
};

describe('MCP Cloud diagnostics over stdio', () => {
  test('debug mode logs each backend request and tool call without tokens, titles or arguments', async () => {
    const cloud = await startFakeCloud();
    try {
      const run = await runStdioSession(
        ['--cloud-url', `${cloud.url}/v1`, '--cloud-allow-insecure-http=true'],
        { MINDWTR_MCP_CLOUD_TOKEN: SYNC_TOKEN, MINDWTR_MCP_DEBUG: '1' },
      );

      expect(run.toolTexts[0]).toContain(PRIVATE_TITLE);
      expect(run.stdout.every((line) => JSON.parse(line).jsonrpc === '2.0')).toBe(true);

      expect(run.records.find((record) => record.message === 'MCP server starting')?.context).toEqual({
        version: packageVersion,
        backend: 'cloud',
        transport: 'stdio',
        write: 'false',
        debug: 'true',
        origin: `${cloud.url}/`,
      });
      expect(run.records.filter((record) => record.message === 'Cloud data read').map((record) => record.context)).toEqual([
        { tasks: '2', liveTasks: '1', projects: '0', liveProjects: '0', areas: '1', liveAreas: '1' },
      ]);
      expect(run.records.filter((record) => record.level === 'warn')).toEqual([]);

      const backendLines = run.records.filter((record) => record.message === 'Backend request');
      expect(backendLines).toHaveLength(cloud.requests.length);
      expect(backendLines[0]).toMatchObject({ level: 'debug', context: { method: 'GET', path: '/v1/data', status: '200' } });
      expect(Number.isFinite(Number(backendLines[0]!.context.durationMs))).toBe(true);

      const toolLines = run.records.filter((record) => record.message === 'Tool call');
      expect(toolLines.map((record) => [record.level, record.context.tool, record.context.outcome])).toEqual([
        ['debug', 'mindwtr_list_tasks', 'ok'],
        ['debug', 'mindwtr_list_areas', 'ok'],
      ]);
      expect(Number.isFinite(Number(toolLines[0]!.context.durationMs))).toBe(true);

      expect(run.stderr).not.toContain(SYNC_TOKEN);
      expect(run.stderr).not.toContain(PRIVATE_TITLE);
      expect(run.stderr).not.toContain('Deleted task');
      expect(run.stderr.toLowerCase()).not.toContain('bearer');
    } finally {
      cloud.server.close();
    }
  }, 30_000);

  test('a token with no data warns once, and without debug there are no request or tool lines', async () => {
    const cloud = await startFakeCloud();
    try {
      const run = await runStdioSession(
        ['--cloud-url', `${cloud.url}/v1`, '--cloud-allow-insecure-http=true'],
        { MINDWTR_MCP_CLOUD_TOKEN: OTHER_TOKEN },
      );

      expect(cloud.requests.length >= 2).toBe(true);
      expect(run.stdout.every((line) => JSON.parse(line).jsonrpc === '2.0')).toBe(true);
      expect(run.records.find((record) => record.message === 'MCP server starting')?.context?.debug).toBe('false');
      expect(run.records.filter((record) => record.level === 'warn').map((record) => record.message)).toEqual([
        'The Cloud server returned no data for this token. Each token opens one account\'s data. Use a token for the account your apps sync with.',
      ]);
      expect(run.records.filter((record) => record.level === 'debug')).toEqual([]);
      expect(run.stderr).not.toContain(OTHER_TOKEN);
    } finally {
      cloud.server.close();
    }
  }, 30_000);
});

const FAILING_CALLS: ToolCall[] = [
  { name: 'mindwtr_add_task', arguments: { title: 'argtitle-one', attachments: [{ title: 'arglinktitle-two', uri: '\\\\arghost-three\\share' }] } },
  { name: 'mindwtr_add_task', arguments: { quickAdd: 'argquick-four /due:argdate-five' } },
  { name: 'mindwtr_update_task', arguments: { id: 'argid-six', description: 'argnote-seven' } },
  { name: 'mindwtr_get_task', arguments: { id: 'argid-eight' } },
  { name: 'mindwtr_complete_task', arguments: { id: 'argid-nine' } },
  { name: 'mindwtr_delete_section', arguments: { id: 'argid-ten' } },
  { name: 'mindwtr_update_project', arguments: { id: 'argid-eleven', title: 'argtitle-twelve' } },
];
const FAILING_CALL_VALUES = JSON.stringify(FAILING_CALLS).match(/arg[a-z]+-[a-z]+/g)!;

describe('MCP error logs', () => {
  const expectNoArguments = (run: StdioRun) => {
    expect(FAILING_CALL_VALUES).toHaveLength(12);
    expect(FAILING_CALL_VALUES.filter((value) => run.stderr.includes(value))).toEqual([]);
    expect(run.toolTexts.map((text) => Object.keys(JSON.parse(text)))).toEqual(FAILING_CALLS.map(() => ['error', 'code']));
    expect(run.toolTexts[0]).toContain('arghost-three');
    const failures = run.records.filter((record) => record.message.startsWith('Tool execution failed'));
    expect(failures.map((record) => [record.message, record.context])).toEqual(FAILING_CALLS.map((call, index) => [
      `Tool execution failed: ${call.name}`, { code: JSON.parse(run.toolTexts[index]!).code },
    ]));
  };

  test('SQLite mode names the tool and the error code, never an argument', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mindwtr-mcp-error-logs-'));
    try {
      writeFileSync(join(dir, 'data.json'), JSON.stringify({ tasks: [], projects: [], sections: [], areas: [], people: [], settings: {} }));
      const run = await runStdioSession(['--db', join(dir, 'mindwtr.db'), '--write'], { MINDWTR_MCP_DEBUG: '1' }, FAILING_CALLS);
      expectNoArguments(run);
      expect(run.toolTexts[1]).toContain('argdate-five');
      expect(run.records.map((record) => record.message)).toContain('deleteSection skipped: section not found');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  test('Cloud mode names the tool and the error code, and hides ids in request paths', async () => {
    const cloud = await startFakeCloud();
    try {
      const run = await runStdioSession(
        ['--cloud-url', `${cloud.url}/v1`, '--cloud-allow-insecure-http=true', '--write'],
        { MINDWTR_MCP_CLOUD_TOKEN: SYNC_TOKEN, MINDWTR_MCP_DEBUG: '1' },
        FAILING_CALLS,
      );
      expectNoArguments(run);
      expect(cloud.requests.map((request) => request.path)).toContain('/v1/tasks/argid-nine/complete');
      expect(run.records.filter((record) => record.message === 'Backend request').map((record) => record.context.path)).toContain('/v1/tasks/:id/complete');
    } finally {
      cloud.server.close();
    }
  }, 30_000);

  test('an internal error also names the kind of error, never its message or path', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'argdir-internal-'));
    try {
      writeFileSync(join(dir, 'mindwtr.db'), 'not a database '.repeat(400));
      const run = await runStdioSession(['--db', join(dir, 'mindwtr.db')], { MINDWTR_MCP_DEBUG: '1' }, READ_CALLS.slice(0, 1));
      const failure = run.records.find((record) => record.message.startsWith('Tool execution failed'));
      expect(failure?.context).toEqual({ code: 'internal_error', error: 'SQLITE_NOTADB' });
      expect(JSON.stringify(failure)).not.toContain('argdir-internal');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  test('a database that fails to close logs the kind of error without its message or stack', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mindwtr-mcp-close-log-'));
    try {
      writeFileSync(join(dir, 'data.json'), JSON.stringify({ tasks: [], projects: [], sections: [], areas: [], people: [], settings: {} }));
      const script = `
        import { Database } from 'bun:sqlite';
        import { startMcpServer } from './src/index.ts';
        await startMcpServer(['--db', ${JSON.stringify(join(dir, 'mindwtr.db'))}, '--write', '--nowait']);
        setTimeout(() => {
          Database.prototype.close = () => { throw new Error('close failed at /private/argpath-one'); };
          process.emit('SIGTERM');
        }, 1500);
      `;
      const requests = [
        { id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'close-log', version: '1' } } },
        { method: 'notifications/initialized' },
        { id: 2, method: 'tools/call', params: { name: 'mindwtr_add_task', arguments: { title: 'Saved before the close' } } },
      ];
      const child = spawnSync(process.execPath, ['-e', script], {
        cwd: packageRoot,
        input: requests.map((request) => `${JSON.stringify({ jsonrpc: '2.0', ...request })}\n`).join(''),
        encoding: 'utf8',
        timeout: 15_000,
      });
      const closeLines = child.stderr.split('\n').filter((line) => line.includes('Failed to close database connection'));
      expect(child.stdout).toContain('Saved before the close');
      expect(closeLines.length > 0).toBe(true);
      expect(closeLines.map((line) => JSON.parse(line).context)).toEqual(closeLines.map(() => ({ error: 'Error' })));
      expect(child.stderr).not.toContain('argpath-one');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
