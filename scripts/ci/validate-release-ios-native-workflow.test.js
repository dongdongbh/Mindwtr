import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';

const workflow = (name) => parse(readFileSync(`.github/workflows/${name}.yml`, 'utf8'));
const ios = workflow('release-ios-appstore');
const job = ios.jobs['ios-appstore'];
const step = (name) => job.steps.find((item) => item.name === name || item.id === name);
const evaluate = (expression, scope) => {
  const body = expression.replace(/^\$\{\{\s*|\s*\}\}$/g, '').replace(/\bneeds\.([\w-]+)/g, 'needs["$1"]');
  return new Function(...Object.keys(scope), `return (${body});`)(...Object.values(scope));
};

const rcIos = workflow('release-rc').jobs['ios-appstore'];
const rcScope = (rnIos, event = 'push', inputs = {}) => ({
  github: { event_name: event },
  inputs,
  needs: { validate: { result: 'success', outputs: { existing_release: 'false', rn_ios: rnIos, tag: 'v1.4.0-rc.1' } } },
});

test('an RC at 1.4.0 or later uploads the native iOS client to external_testing, where earlier RCs uploaded RN', () => {
  for (const [event, inputs] of [['push', {}], ['workflow_dispatch', { run_ios_testflight: true, testflight_group: 'external_testing' }]]) {
    const native = rcScope('false', event, inputs);
    expect(Boolean(evaluate(rcIos.if, native))).toBe(true);
    expect(evaluate(rcIos.with.ios_client, native)).toBe('native');
    expect(evaluate(rcIos.with.testflight_group, native)).toBe('external_testing');
    const rn = rcScope('true', event, inputs);
    expect(evaluate(rcIos.with.ios_client, rn)).toBe('rn');
    expect(evaluate(rcIos.with.testflight_group, rn)).toBe('external_testing');
  }
  for (const rnIos of ['true', 'false']) {
    expect(evaluate(rcIos.with.testflight_group, rcScope(rnIos, 'workflow_dispatch', { testflight_group: 'other_group' }))).toBe('other_group');
  }
  expect(rcIos.with.testflight_only).toBe(true);
});

test('the iOS release workflow defaults to RN and offers only rn or native', () => {
  expect(ios.on.workflow_call.inputs.ios_client.default).toBe('rn');
  expect(ios.on.workflow_dispatch.inputs.ios_client.default).toBe('rn');
  expect(ios.on.workflow_dispatch.inputs.ios_client.options).toEqual(['rn', 'native']);
  expect(job.env.IOS_CLIENT).toBe('${{ inputs.ios_client }}');
});

test('native iOS builds take the TestFlight-only RC route or the App Store review route', () => {
  const gate = step('Validate iOS distribution mode');
  const run = (env) => spawnSync('bash', ['-c', gate.run], {
    env: { PATH: process.env.PATH, TESTFLIGHT_ONLY: 'true', REQUESTED_SUBMIT_FOR_REVIEW: 'false', FORCE_APPSTORE_UPLOAD: 'false', ...env },
    encoding: 'utf8',
  }).status;
  for (const client of ['native', 'rn']) {
    expect(run({ IOS_CLIENT: client })).toBe(0);
    expect(run({ IOS_CLIENT: client, TESTFLIGHT_ONLY: 'false', REQUESTED_SUBMIT_FOR_REVIEW: 'true' })).toBe(0);
    expect(run({ IOS_CLIENT: client, REQUESTED_SUBMIT_FOR_REVIEW: 'true' })).not.toBe(0);
    expect(run({ IOS_CLIENT: client, RELEASE_TAG: 'v1.4.0-rc.3' })).toBe(0);
    expect(run({ IOS_CLIENT: client, RELEASE_TAG: 'v1.4.0', TESTFLIGHT_ONLY: 'false' })).toBe(0);
    expect(run({ IOS_CLIENT: client, RELEASE_TAG: 'v1.4.0-rc.3', TESTFLIGHT_ONLY: 'false' })).not.toBe(0);
  }
  expect(step('Validate iOS distribution mode').env.RELEASE_TAG).toBe('${{ inputs.tag }}');
  expect(run({ IOS_CLIENT: 'flutter' })).not.toBe(0);
});

test('a native App Store build uploads metadata and screenshots through the App Store route', () => {
  const runs = (name, inputs) => Boolean(evaluate(step(name).if, { inputs, env: {} }));
  const stable = { upload: true, testflight_only: false, skip_screenshots: false };
  expect(runs('Prepare Fastlane metadata', stable)).toBe(true);
  expect(runs('Prepare Fastlane screenshots', stable)).toBe(true);
  expect(runs('Upload IPA to App Store Connect', stable)).toBe(true);
  expect(runs('Upload TestFlight-only IPA', stable)).toBe(false);
  expect(step('Prepare Fastlane screenshots').run).toContain('prepare-fastlane-screenshots.sh ios apps/mobile/screenshots');
  expect(job.env.MINDWTR_WATCH_ENABLED).toContain("inputs.ios_client == 'native'");
});

const resolveVersion = ({ client, tag = '', appJsonVersion }) => {
  const head = step('ios-version').run.split('\nAPPSTORE_APP_ID=""')[0];
  const dir = mkdtempSync(join(tmpdir(), 'mindwtr-ios-native-version-'));
  try {
    mkdirSync(join(dir, 'scripts/ci'), { recursive: true });
    copyFileSync('scripts/ci/rn-release-allowed.sh', join(dir, 'scripts/ci/rn-release-allowed.sh'));
    if (appJsonVersion) {
      mkdirSync(join(dir, 'apps/mobile'), { recursive: true });
      writeFileSync(join(dir, 'apps/mobile/app.json'), JSON.stringify({ expo: { version: appJsonVersion, ios: { buildNumber: '4' } } }));
    }
    const result = spawnSync('bash', ['-c', `${head}\necho "$APP_VERSION $APP_BUILD_NUMBER_BASE"`], {
      cwd: dir,
      env: { PATH: process.env.PATH, IOS_CLIENT: client, RELEASE_TAG: tag },
      encoding: 'utf8',
    });
    return result.status === 0 ? result.stdout.trim() : null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test('a native build takes its version from the tag, never from apps/mobile/app.json', () => {
  expect(resolveVersion({ client: 'native', tag: 'v1.4.0-rc.1' })).toBe('1.4.0 0');
  expect(resolveVersion({ client: 'native', tag: 'v1.4.0-rc.1', appJsonVersion: '1.3.8' })).toBe('1.4.0 0');
  expect(resolveVersion({ client: 'native', tag: 'v1.5.2' })).toBe('1.5.2 0');
  expect(resolveVersion({ client: 'native', tag: '' })).toBeNull();
  expect(resolveVersion({ client: 'native', tag: 'main' })).toBeNull();
  expect(resolveVersion({ client: 'native', tag: 'v1.3.9-rc.1' })).toBeNull();
  expect(resolveVersion({ client: 'rn', tag: 'v1.3.9-rc.1', appJsonVersion: '1.3.9' })).toBe('1.3.9 4');
  expect(resolveVersion({ client: 'rn', tag: 'v1.4.0-rc.1', appJsonVersion: '1.4.0' })).toBeNull();
});

test('a native build skips the RN project steps and archives the native project with all five bundles signed', () => {
  for (const name of ['Generate iOS native project for release channel', 'Cache CocoaPods dependencies', 'Install CocoaPods dependencies',
    'Apply iOS version and build number', 'Apply CI signing settings to Xcode project']) {
    expect(step(name).if).toBe("env.IOS_CLIENT == 'rn'");
  }
  const bundle = step('Build native iOS core bundle');
  expect(bundle.if).toBe("env.IOS_CLIENT == 'native'");
  expect(bundle.run).toContain('node apps/ios-native/scripts/build-bundle.mjs');
  expect(bundle.run).toContain('prepare_vendor.py node_modules/whisper.rn');
  const steps = job.steps.map((item) => item.name);
  expect(steps.indexOf('Build native iOS core bundle')).toBeLessThan(steps.indexOf('Archive iOS app'));

  const archive = step('Archive iOS app').run;
  expect(archive).toContain('-project apps/ios-native/MindwtrNative.xcodeproj -scheme MindwtrNative CODE_SIGNING_ALLOWED=YES');
  expect(archive).toContain('DEVELOPMENT_TEAM="$EXPECTED_TEAM_ID"');
  expect(archive).toContain('MARKETING_VERSION="$APP_VERSION"');
  expect(archive).toContain('CURRENT_PROJECT_VERSION="$APP_BUILD_NUMBER"');
  expect(archive).toContain('"$BUNDLE_COUNT" -ne 5');
});

test('a native build always installs and maps the profiles of all five native bundle IDs', () => {
  const ids = {
    EXPECTED_BUNDLE_ID: 'tech.dongdongbh.mindwtr',
    EXPECTED_WIDGET_BUNDLE_ID: 'tech.dongdongbh.mindwtr.MindwtrWidgets',
    EXPECTED_SHARE_EXTENSION_BUNDLE_ID: 'tech.dongdongbh.mindwtr.share-extension',
    EXPECTED_WATCH_BUNDLE_ID: 'tech.dongdongbh.mindwtr.watchkitapp',
    EXPECTED_WATCH_WIDGET_BUNDLE_ID: 'tech.dongdongbh.mindwtr.watchkitapp.widgets',
  };
  const exportOptions = step('Prepare ExportOptions.plist').run;
  const project = readFileSync('apps/ios-native/MindwtrNative.xcodeproj/project.pbxproj', 'utf8');
  for (const [variable, bundle] of Object.entries(ids)) {
    expect(job.env[variable]).toBe(bundle);
    expect(exportOptions).toContain(`Add :provisioningProfiles:$${variable} string`);
    expect(project).toMatch(new RegExp(`PRODUCT_BUNDLE_IDENTIFIER = "?${bundle.replace(/\./g, '\\.')}"?;[^\\n]*PROVISIONING_PROFILE_SPECIFIER\\[sdk=(iphoneos|watchos)\\*\\]`));
  }
  expect(step('Install Watch provisioning profiles').if).toBe("env.MINDWTR_WATCH_ENABLED == 'true'");
  for (const includeWatch of [false, true]) {
    expect(evaluate(job.env.MINDWTR_WATCH_ENABLED, { inputs: { include_watch: includeWatch, ios_client: 'native' } })).toBe('true');
  }
  expect(evaluate(job.env.MINDWTR_WATCH_ENABLED, { inputs: { include_watch: false, ios_client: 'rn' } })).toBe('false');
});

test('a native build stops before archiving when an installed profile name differs from the project', () => {
  const check = step('Check native signing profile names');
  expect(check.if).toBe("env.IOS_CLIENT == 'native'");
  const names = {
    APP_PROFILE_NAME: 'Mindwtr_iOS_AppStore',
    WIDGET_PROFILE_NAME: 'Mindwtr_iOS_Widget_AppStore',
    SHARE_EXTENSION_PROFILE_NAME: 'Mindwtr_ShareExtension_AppStore',
    WATCH_PROFILE_NAME: 'Mindwtr Watch App Store',
    WATCH_WIDGET_PROFILE_NAME: 'Mindwtr Watch Widgets App Store',
  };
  const ids = Object.fromEntries(Object.entries(job.env).filter(([name]) => /^EXPECTED_.*BUNDLE_ID$/.test(name)));
  const run = (overrides = {}) => spawnSync('bash', ['-c', check.run], {
    env: { PATH: process.env.PATH, ...ids, ...names, ...overrides },
    encoding: 'utf8',
  });
  expect(run().status).toBe(0);
  for (const name of Object.keys(names)) {
    const result = run({ [name]: 'Mindwtr Other' });
    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain("is named 'Mindwtr Other'");
  }
  expect(run({ EXPECTED_BUNDLE_ID: 'tech.dongdongbhXmindwtr' }).status).not.toBe(0);
  const steps = job.steps.map((item) => item.name);
  expect(steps.indexOf('Install Watch provisioning profiles')).toBeLessThan(steps.indexOf('Check native signing profile names'));
  expect(steps.indexOf('Check native signing profile names')).toBeLessThan(steps.indexOf('Archive iOS app'));
});

test('the shared native scheme builds the app for the archive action', () => {
  const scheme = readFileSync('apps/ios-native/MindwtrNative.xcodeproj/xcshareddata/xcschemes/MindwtrNative.xcscheme', 'utf8');
  const entry = scheme.match(/<BuildActionEntry ([^>]*)>\s*<BuildableReference [^>]*BlueprintName="MindwtrNative"/);
  expect(entry?.[1]).toContain('buildForArchiving="YES"');
  expect(scheme).toContain('<ArchiveAction buildConfiguration="Release"');
});

test('the native iOS archive and its job have time for a full Release compile with the Watch app', () => {
  expect(step('Archive iOS app')['timeout-minutes']).toBeGreaterThanOrEqual(60);
  expect(job['timeout-minutes']).toBeGreaterThanOrEqual(150);
});

test('the App Store upload outlasts the slowest Apple processing seen, and the job outlasts every App Store route step', () => {
  expect(step('Upload IPA to App Store Connect')['timeout-minutes']).toBeGreaterThanOrEqual(150);
  const appStoreRoute = job.steps.filter((item) => item.name !== 'Upload TestFlight-only IPA');
  const stepMinutes = appStoreRoute.reduce((sum, item) => sum + (item['timeout-minutes'] ?? 0), 0);
  expect(job['timeout-minutes']).toBeGreaterThan(stepMinutes);
  expect(job['timeout-minutes']).toBeLessThanOrEqual(360);
});

test('a TestFlight-only native rebuild can take its code from a later main commit while keeping the tag version', () => {
  for (const trigger of ['workflow_call', 'workflow_dispatch']) {
    expect(ios.on[trigger].inputs.source_ref).toMatchObject({ required: false, type: 'string', default: '' });
  }
  const checkout = step('Checkout code');
  const sha = 'a'.repeat(40);
  expect(evaluate(checkout.with.ref, { inputs: { source_ref: sha, tag: 'v1.4.0-rc.1' }, github: { event: { inputs: {} }, ref: 'refs/heads/main' } })).toBe(sha);
  expect(evaluate(checkout.with.ref, { inputs: { source_ref: '', tag: 'v1.4.0-rc.1' }, github: { event: { inputs: {} }, ref: 'refs/heads/main' } })).toBe('v1.4.0-rc.1');
  expect(String(evaluate(checkout.with['fetch-depth'], { inputs: { source_ref: sha } }))).toBe('0');
  expect(job.env.MINDWTR_RELEASE_VERSION).toContain('inputs.tag');

  const validate = step('Validate iOS distribution mode');
  const run = (env) => spawnSync('bash', ['-c', validate.run], { env: { PATH: process.env.PATH, REQUESTED_SUBMIT_FOR_REVIEW: 'false', FORCE_APPSTORE_UPLOAD: 'false', ...env } }).status;
  expect(run({ SOURCE_REF: sha, TESTFLIGHT_ONLY: 'true', IOS_CLIENT: 'native' })).toBe(0);
  expect(run({ SOURCE_REF: 'main', TESTFLIGHT_ONLY: 'true', IOS_CLIENT: 'native' })).not.toBe(0);
  expect(run({ SOURCE_REF: sha, TESTFLIGHT_ONLY: 'false', IOS_CLIENT: 'native' })).not.toBe(0);
  expect(run({ SOURCE_REF: sha, TESTFLIGHT_ONLY: 'true', IOS_CLIENT: 'rn' })).not.toBe(0);

  const verify = step('Verify TestFlight source commit');
  expect(verify.if).toContain('inputs.source_ref');
  expect(verify.run).toContain('merge-base --is-ancestor');
  expect(verify.run).toContain('origin/main');
});
