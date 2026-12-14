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

const appJsonPath = path.resolve(process.env.APP_JSON_PATH || 'apps/mobile/app.json');
const appJson = JSON.parse(fs.readFileSync(appJsonPath, 'utf8'));
const localCode = parseInteger('expo.android.versionCode in apps/mobile/app.json', appJson.expo?.android?.versionCode);
const requestedCode = parseInteger('requested Android versionCode', process.env.REQUESTED_VERSION_CODE, { allowEmpty: true });
const nativeVersionPath = path.resolve(process.env.NATIVE_VERSION_PATH || 'apps/android-native/version.properties');
const writeNativeVersion = String(process.env.WRITE_NATIVE_VERSION_NAME ?? '').trim();

const NATIVE_RC_LEAD = 15;
const RELEASE_VERSION = String.raw`\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?`;
const NATIVE_RELEASE_NAME = new RegExp(`^${RELEASE_VERSION} native testing$`);
const REACT_NATIVE_RELEASE_NAMES = [
  new RegExp(`^${RELEASE_VERSION}$`),
  new RegExp(`^${RELEASE_VERSION} testing$`),
  new RegExp(`^${RELEASE_VERSION} stable [a-z]+$`),
  new RegExp(`^${RELEASE_VERSION} release candidate$`),
  new RegExp(`^${RELEASE_VERSION} internal diagnostic \\d+$`),
  new RegExp(`^${RELEASE_VERSION} \\(internal\\)$`),
];
const PLAY_MAX_VERSION_CODE = 2_100_000_000;

const playReleases = process.env.PLAY_RELEASES_FILE
  ? JSON.parse(fs.readFileSync(process.env.PLAY_RELEASES_FILE, 'utf8')).releases ?? []
  : [];
const codesOf = (releases) => releases.flatMap((release) => (release.versionCodes ?? [])
  .map((code) => parseInteger(`Google Play versionCode on ${release.track}`, code)));
const productionMaxCode = Math.max(0, ...codesOf(playReleases.filter((release) => release.track === 'production')));
const isNativeStableName = (name) => {
  const match = /^(\d+)\.(\d+)\.\d+$/.exec(name);
  if (!match) return false;
  const [major, minor] = [Number(match[1]), Number(match[2])];
  return major > 1 || (major === 1 && minor >= 4);
};
const releaseKind = (release) => {
  const name = String(release.name ?? '').trim();
  if (isNativeStableName(name)) return 'native';
  if (release.track === 'production') return 'rn';
  if (NATIVE_RELEASE_NAME.test(name)) return 'native';
  if (REACT_NATIVE_RELEASE_NAMES.some((pattern) => pattern.test(name))) return 'rn';
  if (codesOf([release]).every((code) => code <= productionMaxCode)) return 'ignored';
  throw new Error(
    `Google Play ${release.track} holds release '${name}' (versionCodes ${(release.versionCodes ?? []).join(', ')}) above production `
    + `${productionMaxCode}. Its name is neither a native release candidate ('<version> native testing') nor a known React Native release, `
    + `so the versionCode policy will not guess whether it is native. Rename or replace it in Play Console.`
  );
};
const releasesOfKind = (kind) => playReleases.filter((release) => releaseKind(release) === kind);
const reactNativePlayCode = Math.max(0, ...codesOf(releasesOfKind('rn')));
const playMaxCode = Math.max(
  reactNativePlayCode,
  ...codesOf(releasesOfKind('native')),
  parseInteger('Google Play versionCode maximum', process.env.PLAY_MAX_VERSION_CODE || '0', { min: 0 }),
);

const nativeVersionText = fs.readFileSync(nativeVersionPath, 'utf8');
const nativeField = (key) => new RegExp(`^${key}=(.*)$`, 'm').exec(nativeVersionText)?.[1]?.trim();
const committedCode = parseInteger(`versionCode in ${nativeVersionPath}`, nativeField('versionCode'));
const reactNativeCode = Math.max(reactNativePlayCode, localCode);
const minimumCode = Math.max(reactNativeCode + NATIVE_RC_LEAD, playMaxCode + 1);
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
    `The committed native versionCode ${committedCode} in ${nativeVersionPath} must be at least ${minimumCode}: `
    + `${NATIVE_RC_LEAD} above the React Native code ${reactNativeCode} and above every Google Play code (highest ${playMaxCode}). `
    + `Set versionCode to ${minimumCode} or higher, commit it, and tag again.`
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
console.log(`Using the committed native versionCode ${committedCode} (at least ${minimumCode}: React Native ${reactNativeCode} + ${NATIVE_RC_LEAD}, Google Play max ${playMaxCode}).`);
