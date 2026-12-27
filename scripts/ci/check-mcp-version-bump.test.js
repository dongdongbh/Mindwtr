import { afterEach, describe, expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkMcpDockerVersions, checkMcpVersionBump, gitEnvForDirectory } from './check-mcp-version-bump.mjs';

const roots = [];

const git = (root, ...args) => execFileSync('git', args, { cwd: root, env: gitEnvForDirectory(), stdio: 'ignore' });

const writeRepoFile = (root, path, content) => {
  mkdirSync(join(root, path, '..'), { recursive: true });
  writeFileSync(join(root, path), content);
};

const setMcpVersion = (root, version) => writeRepoFile(
  root,
  'apps/mcp-server/package.json',
  JSON.stringify({ name: 'mindwtr-mcp', version }),
);

const commitAll = (root, message) => {
  git(root, 'add', '-A');
  git(root, '-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '-m', message);
};

const createRepo = () => {
  const root = mkdtempSync(join(tmpdir(), 'mcp-version-bump-'));
  roots.push(root);
  git(root, 'init', '-q');
  setMcpVersion(root, '1.1.0');
  writeRepoFile(root, 'apps/mcp-server/src/index.ts', 'export const a = 1;\n');
  commitAll(root, 'initial');
  return root;
};

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('check-mcp-version-bump', () => {
  it('fails when shipped MCP source changed since the stable tag without a version bump', () => {
    const root = createRepo();
    git(root, 'tag', 'v1.0.0');
    git(root, 'tag', 'v1.0.1-rc.1');
    writeRepoFile(root, 'apps/mcp-server/src/index.ts', 'export const a = 2;\n');
    commitAll(root, 'change source');

    expect(checkMcpVersionBump(root).status).toBe('fail');

    setMcpVersion(root, '1.1.1');
    expect(checkMcpVersionBump(root).status).toBe('pass');
  });

  it('passes when only MCP tests changed since the stable tag', () => {
    const root = createRepo();
    git(root, 'tag', 'v1.0.0');
    writeRepoFile(root, 'apps/mcp-server/src/nested/index.test.ts', 'export {};\n');
    commitAll(root, 'add test');

    expect(checkMcpVersionBump(root).status).toBe('pass');
  });

  it('fails on a depth-1 clone that fetched only the stable tag', () => {
    const origin = createRepo();
    git(origin, 'tag', 'v1.0.0');
    writeRepoFile(origin, 'apps/mcp-server/src/index.ts', 'export const a = 2;\n');
    commitAll(origin, 'change source');
    const clone = mkdtempSync(join(tmpdir(), 'mcp-version-bump-clone-'));
    roots.push(clone);
    git(clone, 'clone', '-q', '--depth=1', '--no-tags', `file://${origin}`, '.');
    expect(checkMcpVersionBump(clone, {}).status).toBe('skip');

    git(clone, 'fetch', '-q', '--no-tags', '--depth=1', 'origin', 'refs/tags/v1.0.0:refs/tags/v1.0.0');
    expect(checkMcpVersionBump(clone).status).toBe('fail');
  });

  it('skips without failing when no stable tag is reachable on a local run', () => {
    const root = createRepo();
    git(root, 'tag', 'v1.0.1-rc.1');

    expect(checkMcpVersionBump(root, {}).status).toBe('skip');
  });

  it('fails in CI of the main repository when no stable tag is reachable, so a failed tag lookup cannot pass silently', () => {
    const root = createRepo();
    git(root, 'tag', 'v1.0.1-rc.1');

    const result = checkMcpVersionBump(root, { CI: 'true', GITHUB_REPOSITORY: 'dongdongbh/Mindwtr' });
    expect(result.status).toBe('fail');
    expect(result.message).toContain('Fetch the latest stable release tag');
  });

  it('skips in CI of a fork that has no stable tag', () => {
    const root = createRepo();
    git(root, 'tag', 'v1.0.1-rc.1');

    const result = checkMcpVersionBump(root, { CI: 'true', GITHUB_REPOSITORY: 'someone/Mindwtr' });
    expect(result.status).toBe('skip');
    expect(result.message).toContain('someone/Mindwtr');
  });
});

describe('checkMcpDockerVersions', () => {
  const dockerfile = (build, runtime) => `FROM bun AS build\nARG MCP_VERSION=${build}\nFROM node AS runtime\nARG MCP_VERSION=${runtime}\n`;
  const toolhive = (image) => `spec:\n  image: ${image}\n`;
  const check = (dockerfileText, toolhiveText) => {
    const root = createRepo();
    writeRepoFile(root, 'docker/mcp/Dockerfile', dockerfileText);
    writeRepoFile(root, 'docker/mcp/toolhive.yaml', toolhiveText);
    return checkMcpDockerVersions(root);
  };
  const image = 'ghcr.io/dongdongbh/mindwtr-mcp';

  it('passes when the Dockerfile and the ToolHive example name the package version', () => {
    expect(check(dockerfile('1.1.0', '1.1.0'), toolhive(`${image}:1.1.0`)).status).toBe('pass');
  });

  it.each([
    ['the build stage', dockerfile('1.0.9', '1.1.0'), toolhive(`${image}:1.1.0`), 'docker/mcp/Dockerfile: expected 1.1.0, got 1.0.9'],
    ['the runtime stage', dockerfile('1.1.0', '1.0.9'), toolhive(`${image}:1.1.0`), 'docker/mcp/Dockerfile: expected 1.1.0, got 1.0.9'],
    ['a Dockerfile without a version', 'FROM node\n', toolhive(`${image}:1.1.0`), 'docker/mcp/Dockerfile: expected 1.1.0, got no version'],
    ['the ToolHive image', dockerfile('1.1.0', '1.1.0'), toolhive(`${image}:1.0.9`), 'docker/mcp/toolhive.yaml: expected 1.1.0, got 1.0.9'],
    ['a ToolHive image without a tag', dockerfile('1.1.0', '1.1.0'), toolhive(image), 'docker/mcp/toolhive.yaml: expected 1.1.0, got no version'],
  ])('fails on a different version in %s', (_name, dockerfileText, toolhiveText, message) => {
    expect(check(dockerfileText, toolhiveText)).toEqual({ status: 'fail', message });
  });

  it('accepts the files of this repository', () => {
    expect(checkMcpDockerVersions().status).toBe('pass');
  });
});
