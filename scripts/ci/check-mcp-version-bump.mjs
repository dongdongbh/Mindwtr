#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MCP_PACKAGE_PATH = 'apps/mcp-server/package.json';
const MCP_SHIPPED_SOURCE_PATHSPECS = [
  'apps/mcp-server/src',
  ':(exclude,glob)apps/mcp-server/src/**/*.test.ts',
];
const STABLE_TAG_PATTERN = /^v\d+\.\d+\.\d+$/;

export const gitEnvForDirectory = () => Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')),
);

const git = (cwd, args) => execFileSync('git', args, {
  cwd,
  encoding: 'utf8',
  env: gitEnvForDirectory(),
  stdio: ['ignore', 'pipe', 'ignore'],
});

const readReleasedVersion = (cwd, tag) => {
  try {
    return JSON.parse(git(cwd, ['show', `${tag}:${MCP_PACKAGE_PATH}`])).version;
  } catch {
    return undefined;
  }
};

const MAIN_REPOSITORY = 'dongdongbh/Mindwtr';

const unverifiable = (env, message) => {
  if (!env.CI) return { status: 'skip', message };
  if (env.GITHUB_REPOSITORY !== MAIN_REPOSITORY) {
    return {
      status: 'skip',
      message: `${message}. Skipped in CI of ${env.GITHUB_REPOSITORY || 'an unknown repository'}; `
        + `only ${MAIN_REPOSITORY} must provide a stable release tag.`,
    };
  }
  return {
    status: 'fail',
    message: `${message}. In CI the Governance step "Fetch the latest stable release tag" must provide it; `
      + 'check that git ls-remote and the tag fetch succeeded.',
  };
};

export function checkMcpVersionBump(cwd = process.cwd(), env = process.env) {
  const tag = git(cwd, ['tag', '--list', 'v*', '--sort=-v:refname'])
    .split('\n')
    .find((name) => STABLE_TAG_PATTERN.test(name));
  if (!tag) {
    return unverifiable(env, 'no stable release tag is reachable (shallow clone or no tags fetched)');
  }
  const releasedVersion = readReleasedVersion(cwd, tag);
  if (!releasedVersion) {
    return unverifiable(env, `${tag} has no readable ${MCP_PACKAGE_PATH}`);
  }
  const currentVersion = JSON.parse(readFileSync(join(cwd, MCP_PACKAGE_PATH), 'utf8')).version;
  if (currentVersion !== releasedVersion) {
    return { status: 'pass', message: `MCP version ${currentVersion} differs from ${releasedVersion} in ${tag}` };
  }
  const changedFiles = git(cwd, ['diff', '--name-only', tag, 'HEAD', '--', ...MCP_SHIPPED_SOURCE_PATHSPECS]).trim();
  if (!changedFiles) {
    return { status: 'pass', message: `apps/mcp-server/src is unchanged since ${tag}` };
  }
  return {
    status: 'fail',
    message: `apps/mcp-server/src changed since ${tag}, but the MCP version is still ${currentVersion}, `
      + 'which npm and GHCR already hold, so the publish workflows would skip it. '
      + 'Bump the version in apps/mcp-server/package.json, apps/mcp-server/server.json, '
      + 'docker/mcp/Dockerfile and docker/mcp/toolhive.yaml.',
  };
}

const DOCKER_VERSION_PATTERNS = {
  'docker/mcp/Dockerfile': /^ARG MCP_VERSION=(\S+)$/gm,
  'docker/mcp/toolhive.yaml': /^\s*image:\s*ghcr\.io\/dongdongbh\/mindwtr-mcp:(\S+)$/gm,
};

export function checkMcpDockerVersions(cwd = process.cwd()) {
  const expected = JSON.parse(readFileSync(join(cwd, MCP_PACKAGE_PATH), 'utf8')).version;
  const mismatches = Object.entries(DOCKER_VERSION_PATTERNS).flatMap(([path, pattern]) => {
    const versions = [...readFileSync(join(cwd, path), 'utf8').matchAll(pattern)].map((match) => match[1]);
    const found = versions.length > 0 ? versions : ['no version'];
    return found.filter((version) => version !== expected).map((version) => `${path}: expected ${expected}, got ${version}`);
  });
  return mismatches.length > 0
    ? { status: 'fail', message: mismatches.join('; ') }
    : { status: 'pass', message: `the Dockerfile and the ToolHive example name ${expected}` };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const results = { 'version bump': checkMcpVersionBump(), 'Docker version': checkMcpDockerVersions() };
  for (const [name, { status, message }] of Object.entries(results)) {
    if (status === 'fail') {
      console.error(`::error::${message}`);
      process.exitCode = 1;
      continue;
    }
    console.log(`${status === 'skip' ? 'SKIP' : 'OK'} MCP ${name} check: ${message}`);
  }
}
