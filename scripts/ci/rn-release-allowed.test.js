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

const stableClient = (version) => {
  const mobile = workflow('release').jobs.validate.steps.find((step) => step.id === 'mobile');
  const dir = mkdtempSync(join(tmpdir(), 'stable-mobile-client-'));
  try {
    const output = join(dir, 'output');
    writeFileSync(output, '');
    const result = spawnSync('bash', ['-c', mobile.run], { encoding: 'utf8', env: { PATH: process.env.PATH, VERSION: version, GITHUB_OUTPUT: output } });
    expect(result.status).toBe(0);
    return readFileSync(output, 'utf8').trim();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test('a stable tag builds the native iOS and Android apps from 1.4.0, and React Native only before it', () => {
  const stable = workflow('release');
  const steps = stable.jobs.validate.steps;
  const mobile = steps.findIndex((step) => step.id === 'mobile');
  expect(mobile).toBeGreaterThan(steps.findIndex((step) => step.id === 'version'));
  expect(steps[mobile].env).toEqual({ VERSION: '${{ steps.version.outputs.version }}' });
  expect(stableClient('1.3.9')).toBe('client=rn');
  for (const version of ['1.4.0', '1.4.1', '2.0.0']) expect(stableClient(version)).toBe('client=native');
  expect(stable.jobs.validate.outputs.mobile_client).toBe('${{ steps.mobile.outputs.client }}');
  const client = '${{ needs.validate.outputs.mobile_client }}';
  expect(stable.jobs.android.with.android_client).toBe(client);
  expect(stable.jobs['android-foss'].with.android_client).toBe(client);
  expect(stable.jobs['ios-appstore'].with.ios_client).toBe(client);
  expect(stable.jobs['android-version-code'].steps.find((step) => step.id === 'version_code').env.ANDROID_CLIENT).toBe(client);
  const secrets = (source) => source.jobs.validate.steps.find((step) => step.name === 'Require Android signing secrets');
  expect(secrets(stable).if).toBe("${{ steps.mobile.outputs.client == 'native' }}");
  expect(secrets(stable).env).toEqual(secrets(workflow('release-rc')).env);
  expect(secrets(stable).run).toBe(secrets(workflow('release-rc')).run);
});

test('a native stable release keeps the stable store destinations', () => {
  const stable = workflow('release');
  expect(stable.jobs.android.with.play_track).toBe('production');
  expect(stable.jobs['ios-appstore'].with).toMatchObject({ upload: true, submit_for_review: true, testflight_only: false, include_watch: true, distribute_testflight: true });
  expect(stable.jobs['update-flathub'].with.channel).toBeUndefined();
  expect(stable.jobs['update-aur'].steps.some((step) => String(step.run).includes('aur.archlinux.org/mindwtr-bin.git'))).toBe(true);
});

test('every React Native mobile build path refuses 1.4.0 and later, so stable can never ship React Native 1.4.x', () => {
  const stableText = readFileSync('.github/workflows/release.yml', 'utf8');
  for (const rnOnly of ['eas build', 'expo prebuild', 'android_build.sh', 'fdroid_prep.sh']) expect(stableText).not.toContain(rnOnly);
  const refusals = [
    [workflow('release-android').jobs.preflight, 'Refuse a React Native Android release at 1.4.0 or higher', "${{ inputs.android_client != 'native' }}"],
    [workflow('release-android-foss').jobs['android-foss'], 'Refuse a React Native Android FOSS release at 1.4.0 or higher', undefined],
  ];
  for (const [job, name, condition] of refusals) {
    const step = job.steps.find((item) => item.name === name);
    expect(step.if).toBe(condition);
    const run = (version) => spawnSync('bash', ['-c', step.run], { encoding: 'utf8', env: { PATH: process.env.PATH, VERSION: version } });
    expect(run('1.3.9').status).toBe(0);
    expect(run('1.4.0').status).not.toBe(0);
    expect(run('1.4.0').stderr).toContain('1.4.0 and later ship native apps only');
  }
  expect(workflow('release-android').jobs['build-aab'].if).toBe("${{ inputs.android_client != 'native' }}");
  expect(workflow('release-android-foss').jobs['android-foss'].if).toBe("${{ inputs.android_client != 'native' }}");
});

test('a native stable release stops early when the native Android versionName does not match the tag', () => {
  const step = workflow('release').jobs.validate.steps.find((item) => item.name === 'Verify app versions match the stable tag');
  expect(step.env.MOBILE_CLIENT).toBe('${{ steps.mobile.outputs.client }}');
  const verify = (client, nativeName) => {
    const dir = mkdtempSync(join(tmpdir(), 'stable-versions-'));
    try {
      const write = (file, text) => {
        mkdirSync(dirname(join(dir, file)), { recursive: true });
        writeFileSync(join(dir, file), text);
      };
      for (const file of ['package.json', 'apps/desktop/package.json', 'apps/mobile/package.json', 'apps/cloud/package.json', 'packages/core/package.json', 'apps/desktop/src-tauri/tauri.conf.json']) {
        write(file, JSON.stringify({ version: '1.4.0' }));
      }
      write('apps/mobile/app.json', JSON.stringify({ expo: { version: '1.4.0' } }));
      write('apps/desktop/src-tauri/Cargo.toml', 'version = "1.4.0"\n');
      write('apps/android-native/version.properties', `versionName=${nativeName}\nversionCode=179\n`);
      return spawnSync('bash', ['-c', step.run], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, VERSION: '1.4.0', MOBILE_CLIENT: client } });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  expect(verify('native', '1.4.0').status).toBe(0);
  const stale = verify('native', '1.4.0-rc.2');
  expect(stale.status).toBe(1);
  expect(stale.stderr).toContain('apps/android-native/version.properties: expected versionName 1.4.0, got 1.4.0-rc.2');
  expect(verify('rn', '1.4.0-rc.2').status).toBe(0);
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
