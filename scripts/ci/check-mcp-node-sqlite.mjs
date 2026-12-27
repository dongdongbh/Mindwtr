#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

assert.equal(typeof globalThis.Bun, 'undefined', 'Run this check with Node, not Bun');

const packageRoot = resolve(fileURLToPath(import.meta.url), '../../../apps/mcp-server');
const cli = join(packageRoot, 'dist/cli.js');
execFileSync('bun', ['run', 'build'], { cwd: packageRoot, stdio: 'inherit' });
const Database = createRequire(cli)('better-sqlite3');

const library = mkdtempSync(join(tmpdir(), 'mindwtr-mcp-node-sqlite-'));
const dbPath = join(library, 'mindwtr.db');
writeFileSync(join(library, 'data.json'), JSON.stringify({ tasks: [], projects: [], sections: [], areas: [], people: [], settings: {} }));

const withServer = async (args, use) => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cli, '--db', dbPath, ...args],
    env: { PATH: process.env.PATH, HOME: library, TMPDIR: library },
    stderr: 'pipe',
  });
  let log = '';
  transport.stderr.on('data', (chunk) => { log += chunk; });
  const client = new Client({ name: 'mindwtr-node-sqlite-check', version: '1.0.0' });
  const call = async (name, input) => {
    const result = await client.callTool({ name, arguments: input }, undefined, { timeout: 30_000 });
    const text = result.content[0].text;
    assert.ok(!result.isError, `${name} failed: ${text}\n${log}`);
    console.log(`ok ${name}`);
    return JSON.parse(text);
  };
  try {
    await client.connect(transport, { timeout: 30_000 });
    return await use(call);
  } finally {
    await client.close();
  }
};

const readTaskFromFile = (id) => {
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
    return db.prepare('SELECT title, description, status, projectId, tags, completedAt, deletedAt FROM tasks WHERE id = ?').get(id);
  } finally {
    db.close();
  }
};

try {
  const { taskId, projectId } = await withServer(['--write'], async (call) => {
    const { project } = await call('mindwtr_add_project', { title: 'Node project' });
    const { task } = await call('mindwtr_add_task', { title: 'Node task', projectId: project.id, tags: ['#node'] });
    await call('mindwtr_update_task', { id: task.id, description: 'Written by Node' });
    await call('mindwtr_complete_task', { id: task.id });
    const { tasks } = await call('mindwtr_list_tasks', { status: 'all', search: 'Node task' });
    assert.deepEqual(tasks.map(({ id, status, description }) => ({ id, status, description })), [
      { id: task.id, status: 'done', description: 'Written by Node' },
    ]);
    await call('mindwtr_delete_task', { id: task.id });
    assert.ok(readTaskFromFile(task.id).deletedAt, 'The deleted task has no deletedAt in the file');
    await call('mindwtr_restore_task', { id: task.id });
    return { taskId: task.id, projectId: project.id };
  });

  const { completedAt, ...stored } = readTaskFromFile(taskId);
  assert.ok(completedAt, 'The completed task has no completedAt in the file');
  assert.deepEqual(stored, {
    title: 'Node task', description: 'Written by Node', status: 'done', projectId, tags: '["#node"]', deletedAt: null,
  });

  await withServer([], async (call) => {
    const { tasks } = await call('mindwtr_list_tasks', { status: 'all' });
    assert.deepEqual(tasks.map(({ id }) => id), [taskId]);
  });
  console.log(`MCP package on Node ${process.version} with better-sqlite3: all steps passed`);
} finally {
  rmSync(library, { recursive: true, force: true });
}
