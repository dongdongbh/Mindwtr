import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const repo = resolve(import.meta.dir, "../..");
const dirs = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const write = (root, file, text) => {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
};

const sandbox = (nativeVersion, rnCode) => {
  const root = mkdtempSync(join(tmpdir(), "bump-version-native-"));
  dirs.push(root);
  for (const file of ["scripts/bump-version.sh", "scripts/update-versions.js", "scripts/ci/android-version-code-policy.js", "scripts/ci/rn-release-allowed.sh"]) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    copyFileSync(join(repo, file), join(root, file));
  }
  for (const file of ["scripts/ci/check-package-lock-sync.js", "scripts/ci/check-mobile-foss-lock-sync.js"]) write(root, file, "process.exit(0);\n");
  write(root, "scripts/ci/repair-package-lock.py", "");
  write(root, "bin/bun", "#!/bin/sh\nexit 0\n");
  chmodSync(join(root, "bin/bun"), 0o755);
  write(root, "apps/mobile/app.json", `${JSON.stringify({ expo: { version: "1.4.0", android: { versionCode: rnCode } } }, null, 2)}\n`);
  write(root, "apps/android-native/version.properties", nativeVersion);
  return root;
};

const bump = (root, version, env = {}) => spawnSync("bash", ["scripts/bump-version.sh", version], {
  cwd: root,
  encoding: "utf8",
  env: { PATH: `${join(root, "bin")}:${process.env.PATH}`, HOME: root, ...env },
});
const nativeVersion = (root) => readFileSync(join(root, "apps/android-native/version.properties"), "utf8");
const rnCode = (root) => JSON.parse(readFileSync(join(root, "apps/mobile/app.json"), "utf8")).expo.android.versionCode;

test("bump-version writes the native versionName and a higher native versionCode on every bump", () => {
  const root = sandbox("versionName=1.4.0-rc.1\nversionCode=177\n", 162);
  const rc = bump(root, "v1.4.0-rc.2");
  expect(rc.status).toBe(0);
  expect(rnCode(root)).toBe(163);
  expect(nativeVersion(root)).toBe("versionName=1.4.0-rc.2\nversionCode=178\n");
  const stable = bump(root, "1.4.0");
  expect(stable.status).toBe(0);
  expect(nativeVersion(root)).toBe("versionName=1.4.0\nversionCode=179\n");
});

test("bump-version keeps the native code 15 above the React Native code", () => {
  const root = sandbox("versionName=1.4.0-rc.1\nversionCode=177\n", 170);
  expect(bump(root, "1.4.1").status).toBe(0);
  expect(nativeVersion(root)).toBe("versionName=1.4.1\nversionCode=186\n");
});

test("a React Native version bump leaves the native version alone", () => {
  const root = sandbox("versionName=1.4.0-rc.1\nversionCode=177\n", 161);
  expect(bump(root, "1.3.10").status).toBe(0);
  expect(nativeVersion(root)).toBe("versionName=1.4.0-rc.1\nversionCode=177\n");
});

test("the 1.4.0 bump clears production 161 and rc.2 178 by one, even when given the RC code", () => {
  for (const playMax of ["161", "178"]) {
    const root = sandbox("versionName=1.4.0-rc.2\nversionCode=178\n", 163);
    expect(bump(root, "1.4.0", { ANDROID_REMOTE_MAX_VERSION_CODE: playMax }).status).toBe(0);
    expect(nativeVersion(root)).toBe("versionName=1.4.0\nversionCode=179\n");
    expect(rnCode(root)).toBe(164);
  }
});

test("a native bump after 1.4.0 steps by one above the production code", () => {
  const root = sandbox("versionName=1.4.0\nversionCode=179\n", 164);
  expect(bump(root, "1.4.1", { ANDROID_REMOTE_MAX_VERSION_CODE: "179" }).status).toBe(0);
  expect(nativeVersion(root)).toBe("versionName=1.4.1\nversionCode=180\n");
});
