import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';

const allowed = (version) => spawnSync('bash', ['scripts/ci/rn-release-allowed.sh', version], { encoding: 'utf8' });
const workflow = (name) => parse(readFileSync(`.github/workflows/${name}.yml`, 'utf8'));
const condition = (expression) => {
  const body = expression.replace(/^\$\{\{\s*|\s*\}\}$/g, '').replace(/always\(\)/g, 'true').replace(/\bneeds\.([\w-]+)/g, 'needs["$1"]');
  return new Function('github', 'inputs', 'needs', `return Boolean(${body})`);
};

test('React Native releases stop at 1.4.0, where native releases start', () => {
  for (const version of ['1.3.9', 'v1.3.9', '1.3.9-rc.2', 'v1.3.10-rc.1', '0.9.0']) {
    expect(allowed(version)).toMatchObject({ status: 0, stdout: 'true\n' });
  }
  for (const version of ['1.4.0', 'v1.4.0-rc.1', '1.4.1', '1.10.0', '2.0.0']) {
    expect(allowed(version)).toMatchObject({ status: 0, stdout: 'false\n' });
  }
  for (const version of ['', 'x', '1.4', 'v1.x.0']) expect(allowed(version).status).not.toBe(0);
});

test('an RC at 1.4.0 or higher builds the native iOS client instead of React Native and still publishes the prerelease', () => {
  const rc = workflow('release-rc');
  const base = rc.jobs.validate.steps.find((step) => step.id === 'base');
  expect(base.run).toContain('rn_ios=$(bash scripts/ci/rn-release-allowed.sh "$BASE_VERSION")');
  expect(rc.jobs.validate.outputs.rn_ios).toBe('${{ steps.base.outputs.rn_ios }}');
  const ios = condition(rc.jobs['ios-appstore'].if);
  const needs = (rnIos) => ({ validate: { result: 'success', outputs: { existing_release: 'false', rn_ios: rnIos } } });
  expect(ios({ event_name: 'push' }, {}, needs('true'))).toBe(true);
  expect(ios({ event_name: 'push' }, {}, needs('false'))).toBe(true);
  expect(ios({ event_name: 'workflow_dispatch' }, { run_ios_testflight: false }, needs('false'))).toBe(false);
  expect(rc.jobs['ios-appstore'].with.ios_client).toBe("${{ needs.validate.outputs.rn_ios == 'true' && 'rn' || 'native' }}");
  expect(rc.jobs.prerelease.if).toContain("needs.ios-appstore.result == 'skipped'");
});

test('a stable tag at 1.4.0 or higher stops before any React Native app is built', () => {
  const stable = workflow('release');
  const steps = stable.jobs.validate.steps;
  const refuse = steps.findIndex((step) => step.name === 'Refuse a React Native stable release at 1.4.0 or higher');
  expect(refuse).toBeGreaterThan(steps.findIndex((step) => step.id === 'version'));
  expect(steps[refuse].env.VERSION).toBe('${{ steps.version.outputs.version }}');
  const run = (version) => spawnSync('bash', ['-c', steps[refuse].run], { encoding: 'utf8', env: { ...process.env, VERSION: version } });
  expect(run('1.3.9').status).toBe(0);
  expect(run('1.4.0').status).not.toBe(0);
  expect(run('1.4.0').stderr).toContain('1.4.0 and later ship native apps only');
});

test('the React Native Android build refuses 1.4.0 and later before it prepares anything', () => {
  const root = mkdtempSync(join(tmpdir(), 'rn-android-build-'));
  try {
    for (const file of ['apps/mobile/scripts/android_build.sh', 'scripts/ci/rn-release-allowed.sh']) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      copyFileSync(file, join(root, file));
    }
    mkdirSync(join(root, 'bin'));
    writeFileSync(join(root, 'bin/npx'), '#!/bin/sh\necho reached-expo-prebuild\nexit 3\n', { mode: 0o755 });
    const build = (version) => {
      writeFileSync(join(root, 'apps/mobile/app.json'), JSON.stringify({ expo: { version } }));
      return spawnSync('bash', ['apps/mobile/scripts/android_build.sh'], {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}`, FOSS_BUILD: '0' },
      });
    };
    for (const version of ['1.4.0', '1.4.1', '2.0.0']) {
      const refused = build(version);
      expect(refused.status).toBe(1);
      expect(refused.stderr).toContain(`Refusing to build the React Native Android app at ${version}`);
      expect(refused.stdout).not.toContain('reached-expo-prebuild');
    }
    const allowed = build('1.3.9');
    expect(allowed.stdout).toContain('reached-expo-prebuild');
    expect(allowed.stderr).not.toContain('Refusing');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
