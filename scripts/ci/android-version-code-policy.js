#!/usr/bin/env node

const fs = require('fs');
const path = require('path');

process.on('uncaughtException', (error) => {
  console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});

const parseInteger = (label, raw, { allowEmpty = false, min = 1 } = {}) => {
  const value = String(raw ?? '').trim();
  if (!value) {
    if (allowEmpty) return null;
    throw new Error(`Missing ${label}`);
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min) {
    throw new Error(`Invalid ${label}: ${value}`);
  }
  return parsed;
};

const requestedCode = parseInteger('requested Android versionCode', process.env.REQUESTED_VERSION_CODE, { allowEmpty: true });
const nativeVersionPath = path.resolve(process.env.NATIVE_VERSION_PATH || 'apps/android-native/version.properties');
const writeNativeVersion = String(process.env.WRITE_NATIVE_VERSION_NAME ?? '').trim();

const RELEASE_VERSION = String.raw`\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?`;
const PLAY_MAX_VERSION_CODE = 2_100_000_000;

const playData = process.env.PLAY_RELEASES_FILE
  ? JSON.parse(fs.readFileSync(process.env.PLAY_RELEASES_FILE, 'utf8'))
  : {};
const playMaxCode = Math.max(
  parseInteger('Google Play maxVersionCode', String(playData.maxVersionCode ?? '0'), { min: 0 }),
  ...(playData.releases ?? []).flatMap((release) => (release.versionCodes ?? [])
    .map((code) => parseInteger(`Google Play versionCode on ${release.track}`, code))),
  parseInteger('Google Play versionCode maximum', process.env.PLAY_MAX_VERSION_CODE || '0', { min: 0 }),
);

const nativeVersionText = fs.readFileSync(nativeVersionPath, 'utf8');
const nativeField = (key) => new RegExp(`^${key}=(.*)$`, 'm').exec(nativeVersionText)?.[1]?.trim();
const committedCode = parseInteger(`versionCode in ${nativeVersionPath}`, nativeField('versionCode'));
const minimumCode = playMaxCode + 1;
const output = process.env.GITHUB_OUTPUT;

if (writeNativeVersion) {
  if (!new RegExp(`^${RELEASE_VERSION}$`).test(writeNativeVersion)) {
    throw new Error(`Invalid native versionName: ${writeNativeVersion}`);
  }
  const nextCode = Math.max(committedCode + 1, minimumCode);
  if (nextCode > PLAY_MAX_VERSION_CODE) {
    throw new Error(`Native versionCode ${nextCode} exceeds Google Play's limit ${PLAY_MAX_VERSION_CODE}.`);
  }
  fs.writeFileSync(nativeVersionPath, `versionName=${writeNativeVersion}\nversionCode=${nextCode}\n`);
  console.log(`Native Android version: ${nativeField('versionName')} (${committedCode}) -> ${writeNativeVersion} (${nextCode})`);
  process.exit(0);
}
if (requestedCode !== null && requestedCode !== committedCode) {
  throw new Error(
    `Native Android builds use the versionCode committed in ${nativeVersionPath}, ${committedCode}. `
    + `Requested ${requestedCode}. Run scripts/bump-version.sh before tagging instead of overriding the versionCode in CI.`
  );
}
if (committedCode < minimumCode) {
  throw new Error(
    `The committed native versionCode ${committedCode} in ${nativeVersionPath} must be at least ${minimumCode}, `
    + `one above the highest Google Play code ${playMaxCode}. Set versionCode to ${minimumCode} or higher, commit it, and tag again.`
  );
}
if (committedCode > PLAY_MAX_VERSION_CODE) {
  throw new Error(`Native versionCode ${committedCode} exceeds Google Play's limit ${PLAY_MAX_VERSION_CODE}.`);
}
if (output) {
  fs.appendFileSync(output, `local_code=${committedCode}\n`);
  fs.appendFileSync(output, `remote_max_code=${playMaxCode}\n`);
  fs.appendFileSync(output, `resolved_code=${committedCode}\n`);
}
console.log(`Using the committed native versionCode ${committedCode} (at least ${minimumCode}, one above the Google Play max ${playMaxCode}).`);
