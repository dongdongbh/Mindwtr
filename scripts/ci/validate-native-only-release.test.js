import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';

const workflow = (name) => parse(readFileSync(`.github/workflows/${name}.yml`, 'utf8'));
const condition = (expression) => {
  const body = expression.replace(/^\$\{\{\s*|\s*\}\}$/g, '').replace(/always\(\)/g, 'true').replace(/\bneeds\.([\w-]+)/g, 'needs["$1"]');
  return new Function('github', 'inputs', 'needs', `return Boolean(${body})`);
};
const releaseWorkflows = readdirSync('.github/workflows')
  .filter((file) => /^release.*\.yml$/.test(file) || ['promote-play-testing.yml', 'rollout.yml'].includes(file));
const reactNativeReleaseMarkers = [
  /\b(android|ios|mobile)_client\b/,
  /\b(ANDROID|IOS|MOBILE)_CLIENT\b/,
  /\brn_ios\b/,
  /rn-release-allowed/,
  /eas build|tools\/eas-cli/,
  /expo prebuild|pod install|apps\/mobile\/ios/,
  /android_build\.sh|fdroid_prep\.sh/,
  /--native-release-candidate|--android-client/,
];

test('no release workflow keeps a React Native build path or a mobile client choice', () => {
  expect(releaseWorkflows).toEqual(expect.arrayContaining(['release.yml', 'release-rc.yml', 'release-android.yml', 'release-android-foss.yml', 'release-ios-appstore.yml']));
  for (const file of releaseWorkflows) {
    const text = readFileSync(`.github/workflows/${file}`, 'utf8');
    for (const marker of reactNativeReleaseMarkers) expect({ file, found: marker.test(text) }).toEqual({ file, found: false });
  }
});

const tagGuard = (workflowName, stepName, tag) => {
  const step = workflow(workflowName).jobs.validate.steps.find((item) => item.name === stepName);
  const dir = mkdtempSync(join(tmpdir(), 'release-tag-guard-'));
  try {
    const output = join(dir, 'output');
    writeFileSync(output, '');
    const run = step.run
      .replaceAll('${{ steps.version.outputs.tag }}', tag)
      .replaceAll('${{ steps.version.outputs.version }}', tag.replace(/^v/, ''));
    return spawnSync('bash', ['-c', run], { encoding: 'utf8', env: { PATH: process.env.PATH, GITHUB_OUTPUT: output } });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test('stable and RC tags below 1.4.0 stop in validation, before any build', () => {
  for (const [name, stepName, allowed, refused] of [
    ['release', 'Validate stable tag naming', ['v1.4.0', 'v1.4.1', 'v1.10.0', 'v2.0.0'], ['v1.3.9', 'v1.3.10', 'v0.9.0']],
    ['release-rc', 'Validate RC naming', ['v1.4.0-rc.1', 'v1.5.0-rc.2', 'v2.0.0-rc.1'], ['v1.3.9-rc.1', 'v1.3.10-rc.2', 'v0.9.0-rc.1']],
  ]) {
    for (const tag of allowed) expect({ tag, status: tagGuard(name, stepName, tag).status }).toEqual({ tag, status: 0 });
    for (const tag of refused) {
      const result = tagGuard(name, stepName, tag);
      expect({ tag, status: result.status }).toEqual({ tag, status: 1 });
      expect(result.stderr).toContain('Release tags start at v1.4.0');
    }
  }
});

test('stable and RC validation always require the Android signing secrets', () => {
  const secrets = (name) => workflow(name).jobs.validate.steps.find((step) => step.name === 'Require Android signing secrets');
  expect(secrets('release').if).toBeUndefined();
  expect(secrets('release-rc').if).toBeUndefined();
  expect(secrets('release').env).toEqual(secrets('release-rc').env);
  expect(secrets('release').run).toBe(secrets('release-rc').run);
});

test('a stable release keeps the stable store destinations', () => {
  const stable = workflow('release');
  expect(stable.jobs.android.with.play_track).toBe('production');
  expect(stable.jobs['ios-appstore'].with).toMatchObject({ upload: true, submit_for_review: true, testflight_only: false, distribute_testflight: true });
  expect(stable.jobs['update-flathub'].with.channel).toBeUndefined();
  expect(stable.jobs['update-aur'].steps.some((step) => String(step.run).includes('aur.archlinux.org/mindwtr-bin.git'))).toBe(true);
});

test('an RC builds the native iOS app on every tag push and still publishes the prerelease when iOS is skipped', () => {
  const rc = workflow('release-rc');
  const ios = condition(rc.jobs['ios-appstore'].if);
  const needs = { validate: { result: 'success', outputs: { existing_release: 'false' } } };
  expect(ios({ event_name: 'push' }, {}, needs)).toBe(true);
  expect(ios({ event_name: 'workflow_dispatch' }, { run_ios_testflight: false }, needs)).toBe(false);
  expect(rc.jobs.prerelease.if).toContain("needs.ios-appstore.result == 'skipped'");
});

test('a stable release stops early when the native Android versionName does not match the tag', () => {
  const step = workflow('release').jobs.validate.steps.find((item) => item.name === 'Verify app versions match the stable tag');
  expect(step.env).toEqual({ VERSION: '${{ steps.version.outputs.version }}' });
  const verify = (nativeName) => {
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
      return spawnSync('bash', ['-c', step.run], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, VERSION: '1.4.0' } });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  expect(verify('1.4.0').status).toBe(0);
  const stale = verify('1.4.0-rc.2');
  expect(stale.status).toBe(1);
  expect(stale.stderr).toContain('apps/android-native/version.properties: expected versionName 1.4.0, got 1.4.0-rc.2');
});

test('the React Native Android build refuses 1.4.0 and later before it prepares anything, so an old store recipe fails loudly', () => {
  const root = mkdtempSync(join(tmpdir(), 'rn-android-build-'));
  try {
    const script = 'apps/mobile/scripts/android_build.sh';
    mkdirSync(dirname(join(root, script)), { recursive: true });
    copyFileSync(script, join(root, script));
    mkdirSync(join(root, 'bin'));
    writeFileSync(join(root, 'bin/npx'), '#!/bin/sh\necho reached-expo-prebuild\nexit 3\n', { mode: 0o755 });
    const build = (version) => {
      writeFileSync(join(root, 'apps/mobile/app.json'), JSON.stringify({ expo: { version } }));
      return spawnSync('bash', [script], {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}`, FOSS_BUILD: '0' },
      });
    };
    for (const version of ['1.4.0', '1.4.1', '1.10.0', '2.0.0', 'x']) {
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
