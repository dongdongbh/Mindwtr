import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const script = join(import.meta.dir, "android-version-code-policy.js");
const dirs = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const committed = (code, name = "1.4.0-rc.1") => `versionName=${name}\nversionCode=${code}\n`;

const run = (committedCode, releases, env = {}, nativeVersion = committed(committedCode), maxVersionCode = 0) => {
  const dir = mkdtempSync(join(tmpdir(), "android-version-code-"));
  dirs.push(dir);
  const nativeVersionPath = join(dir, "version.properties");
  const output = join(dir, "output");
  writeFileSync(nativeVersionPath, nativeVersion);
  writeFileSync(output, "");
  if (releases) {
    const file = join(dir, "play.json");
    writeFileSync(file, JSON.stringify({ maxVersionCode, releases }));
    env = { ...env, PLAY_RELEASES_FILE: file };
  }
  const result = spawnSync("node", [script], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, NATIVE_VERSION_PATH: nativeVersionPath, GITHUB_OUTPUT: output, ...env },
  });
  const outputs = Object.fromEntries(
    readFileSync(output, "utf8").trim().split("\n").filter(Boolean).map((line) => line.split("=")),
  );
  return { status: result.status, stderr: result.stderr, outputs, nativeVersion: readFileSync(nativeVersionPath, "utf8") };
};

const release = (track, name, ...codes) => ({ track, name, versionCodes: codes });
const nativeRc = (code, version = "1.4.0-rc.1") => [
  release("beta", `${version} native testing`, code),
  release("internal", `${version} native testing`, code),
];
const minimum = (releases, maxVersionCode = 0) => {
  const tooLow = run(1, releases, {}, committed(1), maxVersionCode);
  expect(tooLow.status).toBe(1);
  const found = Number(/must be at least (\d+)/.exec(tooLow.stderr)?.[1]);
  const atMinimum = run(found, releases, {}, committed(found), maxVersionCode);
  expect(atMinimum.status).toBe(0);
  expect(atMinimum.outputs.resolved_code).toBe(String(found));
  expect(run(found - 1, releases, {}, committed(found - 1), maxVersionCode).status).toBe(1);
  return found;
};
const bump = (committedCode, name, releases, env = {}) =>
  run(committedCode, releases, { WRITE_NATIVE_VERSION_NAME: name, ...env });

test("the native minimum is one above the highest code on any Play track", () => {
  expect(minimum([release("production", "1.4.0", 179)])).toBe(180);
  expect(minimum([release("production", "1.4.0", 179), ...nativeRc(181, "1.4.1-rc.1")])).toBe(182);
  expect(minimum([release("production", "1.3.9", 161), ...nativeRc(178, "1.4.0-rc.2")])).toBe(179);
});

test("a stable native release promoted to the testing tracks still steps the next native code by one", () => {
  const promoted = [release("production", "1.4.0", 179), release("beta", "1.4.0", 179), release("internal", "1.4.0", 179)];
  expect(minimum(promoted)).toBe(180);
  expect(bump(179, "1.4.1-rc.1", promoted).nativeVersion).toBe(committed(180, "1.4.1-rc.1"));
});

test("every Play release counts whatever its name, including old React Native ones above production", () => {
  for (const name of ["", "hotfix", "1.3.9-beta.1 testing", "1.2.0 internal diagnostic 512", "1.4.0-rc.1 Native testing"]) {
    expect(minimum([release("production", "1.4.0", 179), release("internal", name, 190)])).toBe(191);
  }
  expect(minimum([release("production", "1.4.0", 179), { track: "internal" }, { track: "beta", name: "", versionCodes: [] }])).toBe(180);
});

test("the Play maxVersionCode in the releases file counts as a Play code", () => {
  expect(minimum([release("production", "1.4.0", 179)], 185)).toBe(186);
});

test("React Native's app.json versionCode no longer raises the native minimum", () => {
  expect(run(180, [release("production", "1.4.0", 179)], { APP_JSON_PATH: "/nonexistent/app.json" }).status).toBe(0);
});

test("a Play maximum from release prep counts as any Play code", () => {
  expect(bump(178, "1.4.0", undefined, { PLAY_MAX_VERSION_CODE: "161" }).nativeVersion).toBe(committed(179, "1.4.0"));
  expect(bump(178, "1.4.0", undefined, { PLAY_MAX_VERSION_CODE: "178" }).nativeVersion).toBe(committed(179, "1.4.0"));
  expect(bump(179, "1.4.1", undefined, { PLAY_MAX_VERSION_CODE: "179" }).nativeVersion).toBe(committed(180, "1.4.1"));
  expect(bump(179, "1.4.1", undefined, { PLAY_MAX_VERSION_CODE: "185" }).nativeVersion).toBe(committed(186, "1.4.1"));
});

test("native builds use the committed code, never a different requested one", () => {
  const releases = [release("production", "1.4.0", 179)];
  expect(run(180, releases, { REQUESTED_VERSION_CODE: "180" }).outputs.resolved_code).toBe("180");
  const higher = run(180, releases, { REQUESTED_VERSION_CODE: "181" });
  expect(higher.status).toBe(1);
  expect(higher.stderr).toContain("use the versionCode committed in");
  expect(run(180, releases, { REQUESTED_VERSION_CODE: "179" }).status).toBe(1);
});

test("without Play data any committed code passes", () => {
  expect(run(1).outputs.resolved_code).toBe("1");
  expect(run(180).outputs.remote_max_code).toBe("0");
});

test("native codes never pass Google Play's limit", () => {
  const result = run(2100000001, [release("production", "9.9.9", 2100000000)]);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("2100000000");
});

test("release prep writes the next native version, one above the committed code at least", () => {
  const first = bump(177, "1.4.0-rc.2");
  expect(first.status).toBe(0);
  expect(first.nativeVersion).toBe(committed(178, "1.4.0-rc.2"));
  const second = run(178, undefined, { WRITE_NATIVE_VERSION_NAME: "1.4.0" }, first.nativeVersion);
  expect(second.status).toBe(0);
  expect(second.nativeVersion).toBe(committed(179, "1.4.0"));
  expect(bump(177, "1.4.1", [release("production", "1.4.0", 190)]).nativeVersion).toBe(committed(191, "1.4.1"));
});

test("release prep refuses a version name that is not a release version", () => {
  const result = bump(177, "1.4");
  expect(result.status).toBe(1);
  expect(result.nativeVersion).toBe(committed(177));
});
