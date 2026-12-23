import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const repo = resolve(import.meta.dir, "../..");
const read = (file) => readFileSync(join(repo, file), "utf8");
const dirs = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const sandbox = (files) => {
  const root = mkdtempSync(join(tmpdir(), "android-native-foss-"));
  dirs.push(root);
  for (const file of files) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    copyFileSync(join(repo, file), join(root, file));
  }
  return root;
};

test("the committed native version is a release versionName and a positive versionCode", () => {
  expect(read("apps/android-native/version.properties")).toMatch(/^versionName=\d+\.\d+\.\d+(-rc\.\d+)?\nversionCode=[1-9]\d*\n$/);
});

test("Gradle takes the release versionCode and versionName only from the committed native version file", () => {
  const gradle = read("apps/android-native/android/app/build.gradle.kts");
  expect(gradle).toContain('rootProject.projectDir.resolve("../version.properties")');
  expect(gradle).toContain("it.versionCode.set(releaseVersionCode.toInt()); it.versionName.set(releaseVersionName)");
  expect(gradle).not.toContain("mindwtr.versionCode");
  expect(gradle).not.toContain("mindwtr.versionName");
  expect(gradle).not.toContain('["versionCode"]');
});

test("the native release build refuses a tag or versionCode that differs from the committed native version", () => {
  const root = sandbox(["scripts/ci/build-android-native-release.sh"]);
  mkdirSync(join(root, "apps/android-native"), { recursive: true });
  writeFileSync(join(root, "apps/android-native/version.properties"), "versionName=1.4.0-rc.2\nversionCode=178\n");
  const build = (version, code) => spawnSync("bash", ["scripts/ci/build-android-native-release.sh", "foss", "out"], {
    cwd: root,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      RELEASE_VERSION: version,
      RELEASE_VERSION_CODE: code,
      EXPECTED_SIGNER_SHA256: "00",
      SIGNING_KEYSTORE_BASE64: "AA==",
      SIGNING_KEY_ALIAS: "alias",
      SIGNING_STORE_PASSWORD: "throwaway",
      SIGNING_KEY_PASSWORD: "throwaway",
    },
  });
  for (const [version, code] of [["1.4.0-rc.3", "178"], ["1.4.0-rc.2", "179"], ["1.4.0", "178"]]) {
    const refused = build(version, code);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("apps/android-native/version.properties holds 1.4.0-rc.2 (178)");
  }
  const matching = build("1.4.0-rc.2", "178");
  expect(matching.stderr).not.toContain("version.properties holds");
  expect(matching.stderr).toContain("ANDROID_HOME is not set");
});

test("the FOSS entry point fixes or clears every environment value the Gradle build reads", () => {
  const gradle = ["apps/android-native/android/app/build.gradle.kts", "apps/android-native/android/settings.gradle.kts"].map(read).join("\n");
  const script = read("apps/android-native/scripts/build-foss-apk.sh");
  const handled = new Set([...script.matchAll(/^(?:unset|export) (.+)$/gm)].flatMap((match) => match[1].split(" ").map((word) => word.split("=")[0])));
  const read_by_gradle = [...new Set([...gradle.matchAll(/System\.getenv\("([A-Z0-9_]+)"\)/g)].map((match) => match[1]))];
  expect(read_by_gradle.length).toBeGreaterThan(5);
  expect(read_by_gradle.filter((name) => !handled.has(name) && name !== "GITHUB_ACTIONS")).toEqual([]);
  expect(script).toContain('export FEEDBACK_ENDPOINT_URL="https://feedback.mindwtr.app"');
  expect(script).toContain('export DONATION_PROMPT_ENABLED="true"');
  expect(script).toContain("-Pmindwtr.abis=arm64-v8a :app:assembleFossRelease");
});

test("the FOSS entry point runs Gradle in a UTF-8 locale, so a rebuilder without a locale can read non-ASCII file names", () => {
  const script = read("apps/android-native/scripts/build-foss-apk.sh");
  expect(script.indexOf("export LC_ALL=C.UTF-8")).toBeGreaterThan(-1);
  expect(script.indexOf("export LC_ALL=C.UTF-8")).toBeLessThan(script.indexOf(':app:assembleFossRelease'));
});

test("the FOSS entry point refuses a checkout whose node_modules came from another install", () => {
  const root = sandbox(["apps/android-native/scripts/build-foss-apk.sh"]);
  const run = () => spawnSync("bash", ["apps/android-native/scripts/build-foss-apk.sh"], {
    cwd: root,
    encoding: "utf8",
    env: { PATH: process.env.PATH, SKIP_NPM_CI: "1" },
  });
  mkdirSync(join(root, "node_modules"));
  const directory = run();
  expect(directory.status).toBe(1);
  expect(directory.stderr).toContain("Run this from a clean checkout");
  rmSync(join(root, "node_modules"), { recursive: true });
  symlinkSync("elsewhere/node_modules", join(root, "node_modules"));
  expect(run().stderr).toContain("Run this from a clean checkout");
});

test("the FOSS build tools pin every package at the version bun.lock resolves, including all core dependencies", () => {
  const manifest = JSON.parse(read("apps/android-native/build-tools/package.json")).dependencies;
  const lock = JSON.parse(read("apps/android-native/build-tools/package-lock.json")).packages;
  const core = JSON.parse(read("packages/core/package.json")).dependencies;
  const bunLock = read("bun.lock");
  const escape = (text) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  const bunVersion = (name) => new RegExp(`^    "${escape(name)}": \\["${escape(name)}@([^"]+)"`, "m").exec(bunLock)?.[1];
  expect(Object.keys(core).filter((name) => !(name in manifest))).toEqual([]);
  for (const name of [...Object.keys(manifest), "react", "use-sync-external-store"]) {
    expect([name, lock[`node_modules/${name}`]?.version]).toEqual([name, bunVersion(name)]);
  }
  for (const [name, version] of Object.entries(manifest)) expect([name, version]).toEqual([name, lock[`node_modules/${name}`].version]);
  expect(lock[""].dependencies).toEqual(manifest);
});

test("CI signs the FOSS APK without realigning it, so apksigcopier can move the signature onto a rebuild", () => {
  const script = read("scripts/ci/build-android-native-release.sh");
  const foss = script.slice(script.indexOf('if [[ "${artifact_kind}" == "foss" ]]; then'), script.indexOf("else\n  (\n"));
  expect(foss).toContain("apps/android-native/scripts/build-foss-apk.sh");
  expect(foss).toContain("--alignment-preserved");
  expect(foss).not.toContain("zipalign");
});

test("R8 keeps class names only in the FOSS build, so IzzyOnDroid's rebuild and the Google class scan read original names (#682)", () => {
  const gradle = read("apps/android-native/android/app/build.gradle.kts");
  const flavor = (name) => gradle.slice(gradle.indexOf(`create("${name}") {`), gradle.indexOf("}", gradle.indexOf(`create("${name}") {`)));
  expect(read("apps/android-native/android/app/proguard-foss.pro")).toBe("-dontobfuscate\n");
  expect(flavor("foss")).toContain('proguardFile("proguard-foss.pro")');
  expect(flavor("play")).not.toContain("proguard");
  expect(read("apps/android-native/android/app/proguard-rules.pro")).not.toContain("-dontobfuscate");
});
