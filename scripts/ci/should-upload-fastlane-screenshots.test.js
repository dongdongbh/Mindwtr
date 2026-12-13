import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const script = resolve(import.meta.dir, 'should-upload-fastlane-screenshots.sh');
const dirs = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const git = (cwd, ...args) => {
  const result = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' });
  expect(result.status).toBe(0);
};

const commit = (cwd, file, text, tag) => {
  mkdirSync(join(cwd, 'shots'), { recursive: true });
  writeFileSync(join(cwd, file), text);
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-qm', text);
  if (tag) git(cwd, 'tag', tag);
};

test('stable screenshots compare against the previous stable tag, because release candidates never upload them', () => {
  const repo = mkdtempSync(join(tmpdir(), 'screenshots-'));
  dirs.push(repo);
  git(repo, 'init', '-q');
  commit(repo, 'shots/a.png', 'rn', 'v1.3.9');
  commit(repo, 'shots/a.png', 'native', 'v1.4.0-rc.2');
  commit(repo, 'other.txt', 'fix', 'v1.4.0-rc.3');
  commit(repo, 'other.txt', 'release', 'v1.4.0');
  const run = (env) => spawnSync('bash', [script, 'shots'], { cwd: repo, encoding: 'utf8', env: { PATH: process.env.PATH, ...env } });
  expect(run({ GITHUB_REF_NAME: 'v1.4.0' }).stdout.trim()).toBe('true');
  commit(repo, 'other.txt', 'hotfix', 'v1.4.1');
  expect(run({ GITHUB_REF_NAME: 'v1.4.1' }).stdout.trim()).toBe('false');
});
