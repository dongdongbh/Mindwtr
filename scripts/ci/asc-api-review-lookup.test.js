import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';

const dirs = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const fakeCurl = `#!/usr/bin/env bash
request="$*"
out=""
while [ "$#" -gt 0 ]; do
  if [ "$1" = "-o" ]; then out="$2"; shift; fi
  shift
done
count=$(( $(cat "$CURL_COUNT" 2>/dev/null || echo 0) + 1 ))
echo "$count" > "$CURL_COUNT"
read -r -a codes <<< "$CURL_CODES"
code="\${codes[$((count - 1))]:-\${codes[-1]}}"
if [ "$code" = "000" ]; then printf '000'; exit 7; fi
case "$request" in
  *appStoreVersions*) printf '{"data":[]}' > "$out" ;;
  *) printf '{"data":[{"id":"app-1"}]}' > "$out" ;;
esac
printf '%s' "$code"
`;

const sandbox = () => {
  const root = mkdtempSync(join(tmpdir(), 'asc-api-'));
  dirs.push(root);
  mkdirSync(join(root, 'bin'));
  mkdirSync(join(root, 'tmp'));
  mkdirSync(join(root, 'scripts/ci'), { recursive: true });
  writeFileSync(join(root, 'bin/curl'), fakeCurl, { mode: 0o755 });
  writeFileSync(join(root, 'bin/openssl'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  copyFileSync('scripts/ci/asc-api-utils.sh', join(root, 'scripts/ci/asc-api-utils.sh'));
  writeFileSync(join(root, 'scripts/ci/write-asc-private-key.sh'), 'printf key > "$2"\n');
  writeFileSync(join(root, 'scripts/ci/generate-asc-jwt.js'), 'if (process.env.JWT_FAILS) process.exit(1); console.log("token");\n');
  writeFileSync(join(root, 'env'), '');
  return root;
};

const env = (root, codes, extra = {}) => ({
  PATH: `${join(root, 'bin')}:${process.env.PATH}`,
  RUNNER_TEMP: join(root, 'tmp'),
  CURL_CODES: codes,
  CURL_COUNT: join(root, 'count'),
  ASC_API_RETRY_DELAY_SECONDS: '0',
  ...extra,
});
const calls = (root) => Number(readFileSync(join(root, 'count'), 'utf8'));

const apiGet = (codes) => {
  const root = sandbox();
  const result = spawnSync('bash', ['-c', 'source scripts/ci/asc-api-utils.sh; api_get "$RUNNER_TEMP/out.json" https://example.invalid'], {
    cwd: root, encoding: 'utf8', env: env(root, codes),
  });
  return { status: result.status, calls: calls(root), saved: existsSync(join(root, 'tmp/out.json')) };
};

test('App Store Connect lookups retry server errors and network failures, then give up after three tries', () => {
  expect(apiGet('500 503 200')).toEqual({ status: 0, calls: 3, saved: true });
  expect(apiGet('000 200')).toEqual({ status: 0, calls: 2, saved: true });
  expect(apiGet('500 500 500 200')).toEqual({ status: 1, calls: 3, saved: false });
});

test('App Store Connect lookups do not retry client errors', () => {
  expect(apiGet('404 200')).toEqual({ status: 1, calls: 1, saved: false });
  expect(apiGet('401 200')).toEqual({ status: 1, calls: 1, saved: false });
});

const reviewSteps = Object.entries({ 'release-ios-appstore': 'ios-appstore', 'release-macos-appstore': 'macos-appstore' })
  .map(([file, jobName]) => [file, parse(readFileSync(`.github/workflows/${file}.yml`, 'utf8')).jobs[jobName]])
  .map(([file, job]) => [file, job?.steps.find((step) => step.name === 'Resolve App Store review submission flag')]);

const resolveReview = ({ reviewStep, tag, submit = 'true', codes = '500', jwtFails = false }) => {
  const root = sandbox();
  const result = spawnSync('bash', ['-c', reviewStep.run], {
    cwd: root,
    encoding: 'utf8',
    env: env(root, codes, {
      GITHUB_ENV: join(root, 'env'),
      RELEASE_TAG: tag,
      TESTFLIGHT_ONLY: 'false',
      REQUESTED_SUBMIT_FOR_REVIEW: submit,
      REQUESTED_DISTRIBUTE_TESTFLIGHT: 'true',
      FORCE_APPSTORE_UPLOAD: 'false',
      MINDWTR_WATCH_ENABLED: 'false',
      EXPECTED_BUNDLE_ID: 'tech.dongdongbh.mindwtr',
      APP_VERSION: '1.4.0',
      IOS_ASC_KEY_ID: 'ABCDE12345',
      IOS_ASC_ISSUER_ID: '00000000-0000-0000-0000-000000000000',
      IOS_ASC_PRIVATE_KEY: 'key',
      ...(jwtFails ? { JWT_FAILS: '1' } : {}),
    }),
  });
  return { status: result.status, stdout: result.stdout, githubEnv: readFileSync(join(root, 'env'), 'utf8') };
};

test.each(reviewSteps)('%s: a stable release that asks for App Review stops before upload when App Store Connect cannot answer', (_, reviewStep) => {
  expect(reviewStep.env.RELEASE_TAG).toBe('${{ inputs.tag }}');
  for (const failure of [{ codes: '500' }, { codes: '200 500' }, { jwtFails: true }]) {
    const stopped = resolveReview({ reviewStep, tag: 'v1.4.0', ...failure });
    expect(stopped.status).toBe(1);
    expect(stopped.stdout).toContain('::error::');
    expect(stopped.githubEnv).not.toContain('EFFECTIVE_SUBMIT_FOR_REVIEW=false');
  }
});

test.each(reviewSteps)('%s: without a stable review request, a failed lookup still falls back to TestFlight only', (_, reviewStep) => {
  for (const run of [{ tag: 'v1.4.0', submit: 'false' }, { tag: 'v1.4.0-rc.3', submit: 'true' }]) {
    const fallback = resolveReview({ reviewStep, ...run });
    expect(fallback.status).toBe(0);
    expect(fallback.githubEnv).toContain('EFFECTIVE_SUBMIT_FOR_REVIEW=false');
  }
});

test.each(reviewSteps)('%s: a stable review request proceeds when App Store Connect answers', (_, reviewStep) => {
  const ok = resolveReview({ reviewStep, tag: 'v1.4.0', codes: '200' });
  expect(ok.status).toBe(0);
  expect(ok.githubEnv).not.toContain('EFFECTIVE_SUBMIT_FOR_REVIEW=false');
});
