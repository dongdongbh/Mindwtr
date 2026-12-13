import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const prepareCacheScript = fileURLToPath(new URL('./prepare-apple-cache.sh', import.meta.url));

test('hosted Apple cache setup preserves its paths and does not require the SSD', () => {
  const root = mkdtempSync(join(tmpdir(), 'mindwtr-hosted-cache-'));
  try {
    const bin = join(root, 'bin'); mkdirSync(bin);
    writeFileSync(join(bin, 'xcodebuild'), '#!/bin/sh\necho Xcode27\n', { mode: 0o755 });
    const envFile = join(root, 'env');
    const result = spawnSync('bash', [prepareCacheScript], { encoding: 'utf8', env: {
      ...process.env, PATH: `${bin}:${process.env.PATH}`, GITHUB_ACTIONS: 'true',
      RUNNER_ENVIRONMENT: 'github-hosted', RUNNER_TEMP: root, GITHUB_ENV: envFile,
    } });
    expect(result.status).toBe(0);
    const output = readFileSync(envFile, 'utf8');
    expect(output).toContain(`MINDWTR_NATIVE_CACHE=${root}/mindwtr-native/`);
    expect(output).toContain(`MINDWTR_APPLE_TEMP=${root}`);
    expect(output).not.toContain('TMPDIR=');
    const archive = spawnSync('bash', [prepareCacheScript, 'before-archive'], { env: {
      ...process.env, GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted',
    } });
    expect(archive.status).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('self-hosted startup keeps dependencies and cleans stale generated sources after storage preparation', () => {
  const root = mkdtempSync(join(tmpdir(), 'mindwtr-self-hosted-cache-'));
  try {
    const bin = join(root, 'bin'); const repo = join(root, 'repo'); mkdirSync(bin); mkdirSync(repo);
    expect(spawnSync('git', ['init', '-q', repo]).status).toBe(0);
    for (const path of ['node_modules/dependency', 'apps/mobile/node_modules/dependency', 'apps/mobile/ios/stale.swift']) {
      mkdirSync(join(repo, path, '..'), { recursive: true }); writeFileSync(join(repo, path), 'fixture');
    }
    writeFileSync(join(bin, 'python3'), '#!/bin/sh\ntest "$DEVELOPER_DIR" = /Applications/Xcode.app/Contents/Developer\ntest "$2" = startup\necho prepared > "$HOME/prepared"\n', { mode: 0o755 });
    writeFileSync(join(bin, 'watchman'), '#!/bin/sh\nexit 88\n', { mode: 0o755 });
    const result = spawnSync('bash', [prepareCacheScript], { cwd: repo, encoding: 'utf8', env: {
      ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: root,
      GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'self-hosted',
      GITHUB_ENV: join(root, 'env'), GITHUB_PATH: join(root, 'path'),
    } });
    expect(result.status).toBe(0);
    expect(readFileSync(join(root, 'prepared'), 'utf8').trim()).toBe('prepared');
    expect(existsSync(join(repo, 'node_modules/dependency'))).toBe(true);
    expect(existsSync(join(repo, 'apps/mobile/node_modules/dependency'))).toBe(true);
    expect(existsSync(join(repo, 'apps/mobile/ios/stale.swift'))).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
