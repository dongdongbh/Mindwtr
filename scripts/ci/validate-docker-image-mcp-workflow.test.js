import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';

const { on: triggers, jobs } = parse(readFileSync('.github/workflows/docker-image-mcp.yml', 'utf8'));
const LATEST = 'ghcr.io/dongdongbh/mindwtr-mcp:latest';
const roots = [];

const imageJson = (version) => JSON.stringify(Object.fromEntries(['linux/amd64', 'linux/arm64'].map((platform) => [
  platform,
  { config: { Labels: { 'org.opencontainers.image.version': version } } },
])));

const moveLatest = ({ version, image, error }) => {
  const root = mkdtempSync(join(tmpdir(), 'mcp-latest-'));
  roots.push(root);
  const calls = join(root, 'create-calls');
  writeFileSync(join(root, 'image.json'), image ?? '');
  writeFileSync(join(root, 'error'), error ?? '');
  writeFileSync(join(root, 'docker'), `#!/usr/bin/env bash
if [ "$3" = create ]; then printf '%s\\n' "$*" >> "${calls}"; exit 0; fi
if [ -s "${root}/error" ]; then cat "${root}/error" >&2; exit 1; fi
cat "${root}/image.json"
`);
  chmodSync(join(root, 'docker'), 0o755);
  const step = jobs.latest.steps.find(({ name }) => name === 'Move latest to this version');
  const result = spawnSync('bash', ['-c', step.run], {
    encoding: 'utf8',
    env: {
      PATH: `${root}:${process.env.PATH}`,
      RUNNER_TEMP: root,
      GITHUB_STEP_SUMMARY: join(root, 'summary'),
      IMAGE_NAME: 'dongdongbh/mindwtr-mcp',
      MCP_VERSION: version,
    },
  });
  return { status: result.status, created: existsSync(calls) ? readFileSync(calls, 'utf8').trim() : '' };
};

const createCall = (version) => `buildx imagetools create --tag ${LATEST} ghcr.io/dongdongbh/mindwtr-mcp:${version}`;

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test('a stable release tag moves latest whether or not the version was published before', () => {
  expect(triggers.push.tags).toEqual(['v[0-9]*.[0-9]*.[0-9]*', '!v*-*']);
  expect(jobs.latest.needs).toEqual(['prepare', 'publish']);
  expect(jobs.latest.if.replace(/\s+/g, ' ').trim()).toBe(
    "${{ !cancelled() && github.event_name == 'push' && needs.prepare.result == 'success' "
    + "&& (needs.prepare.outputs.exists == 'true' || needs.publish.result == 'success') }}",
  );
});

test('only the latest job writes the latest tag, and it never builds', () => {
  const { latest, ...others } = jobs;
  expect(JSON.stringify(others)).not.toContain(':latest');
  expect(JSON.stringify(latest)).not.toContain('build-push-action');
});

test.each([
  ['an older version', '1.1.17', { image: imageJson('1.1.16') }],
  ['a version with fewer digits', '1.1.17', { image: imageJson('1.1.9') }],
  ['the same version', '1.1.17', { image: imageJson('1.1.17') }],
  ['nothing yet', '1.1.17', { error: `ERROR: ${LATEST}: not found\n` }],
])('latest moves when it points to %s', (_name, version, registry) => {
  expect(moveLatest({ version, ...registry })).toEqual({ status: 0, created: createCall(version) });
});

test('latest never moves back to an older version', () => {
  expect(moveLatest({ version: '1.1.9', image: imageJson('1.1.17') })).toEqual({ status: 0, created: '' });
});

test.each([
  ['the registry cannot answer', { error: 'ERROR: unexpected status from HEAD request: 503 Service Unavailable\n' }],
  ['the image names no version', { image: imageJson(undefined) }],
  ['the image names an unreadable version', { image: imageJson('main') }],
])('the job fails and leaves latest alone when %s', (_name, registry) => {
  const { status, created } = moveLatest({ version: '1.1.17', ...registry });
  expect(status).not.toBe(0);
  expect(created).toBe('');
});
