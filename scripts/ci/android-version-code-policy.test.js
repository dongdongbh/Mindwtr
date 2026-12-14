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

const run = (localCode, env, releases, nativeVersion = "versionName=1.4.0-rc.1\nversionCode=177\n") => {
  const dir = mkdtempSync(join(tmpdir(), "android-version-code-"));
  dirs.push(dir);
  const appJson = join(dir, "app.json");
  const nativeVersionPath = join(dir, "version.properties");
  const output = join(dir, "output");
  writeFileSync(appJson, JSON.stringify({ expo: { android: { versionCode: localCode } } }));
  writeFileSync(nativeVersionPath, nativeVersion);
  writeFileSync(output, "");
  if (releases) {
    const file = join(dir, "play.json");
    writeFileSync(file, JSON.stringify({ maxVersionCode: 0, releases }));
    env = { ...env, PLAY_RELEASES_FILE: file };
  }
  const result = spawnSync("node", [script], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, APP_JSON_PATH: appJson, NATIVE_VERSION_PATH: nativeVersionPath, GITHUB_OUTPUT: output, ...env },
  });
  const outputs = Object.fromEntries(
    readFileSync(output, "utf8").trim().split("\n").filter(Boolean).map((line) => line.split("=")),
  );
  return {
    status: result.status,
    stderr: result.stderr,
    outputs,
    appJson: JSON.parse(readFileSync(appJson, "utf8")),
    nativeVersion: readFileSync(nativeVersionPath, "utf8"),
  };
};

const release = (track, name, ...codes) => ({ track, name, versionCodes: codes });
const stable = (code, version = "1.3.8") => [
  release("production", version, code),
  release("beta", `${version} stable beta`, code),
  release("internal", `${version} stable internal`, code),
];
const nativeRc = (code, version = "1.4.0-rc.1") => [
  release("beta", `${version} native testing`, code),
  release("internal", `${version} native testing`, code),
];
const committed = (code, name = "1.4.0-rc.1") => `versionName=${name}\nversionCode=${code}\n`;
const native = (localCode, committedCode, releases, env = {}) =>
  run(localCode, { ANDROID_CLIENT: "native", ...env }, releases, committed(committedCode));
const nativeMinimum = (localCode, releases) => {
  const tooLow = native(localCode, 1, releases);
  expect(tooLow.status).toBe(1);
  const minimum = Number(/must be at least (\d+)/.exec(tooLow.stderr)?.[1]);
  const atMinimum = native(localCode, minimum, releases);
  expect(atMinimum.status).toBe(0);
  expect(atMinimum.outputs.resolved_code).toBe(String(minimum));
  const below = native(localCode, minimum - 1, releases);
  expect(below.status).toBe(1);
  expect(below.stderr).toContain(`must be at least ${minimum}`);
  return minimum;
};
const bumpNative = (localCode, committedCode, name, releases, env = {}) =>
  native(localCode, committedCode, releases, { WRITE_NATIVE_VERSION_NAME: name, ...env });

test("the first native RC needs a committed code 15 above React Native, before any RC exists", () => {
  expect(nativeMinimum(160, stable(160))).toBe(175);
});

test("the first native RC also clears an old React Native RC still on beta", () => {
  expect(nativeMinimum(160, [release("production", "1.3.7", 159), release("beta", "1.3.8-rc.1 testing", 160)])).toBe(175);
  expect(nativeMinimum(160, [release("production", "1.3.7", 159), release("internal", "1.3.8-rc.9 testing", 180)])).toBe(195);
});

test("a native RC counts the tracked app.json code as the React Native code", () => {
  expect(nativeMinimum(162, stable(160))).toBe(177);
});

test("each native RC needs a committed code above the last one on Play", () => {
  expect(nativeMinimum(160, [...stable(160).slice(0, 1), ...nativeRc(175)])).toBe(176);
  expect(nativeMinimum(160, [...stable(160).slice(0, 1), ...nativeRc(176, "1.4.0-rc.2")])).toBe(177);
});

test("a native RC after a React Native stable keeps the 15-code lead", () => {
  expect(nativeMinimum(161, [release("production", "1.3.9", 161), ...nativeRc(177, "1.4.0-rc.3")])).toBe(178);
  expect(nativeMinimum(170, [release("production", "1.3.12", 170), ...nativeRc(178, "1.4.0-rc.4")])).toBe(185);
});

test("the first native stable needs a code above every native RC already on Play", () => {
  expect(nativeMinimum(163, [release("production", "1.3.9", 161), ...nativeRc(178, "1.4.0-rc.2")])).toBe(179);
});

test("native production from 1.4.0 counts as native, so later native releases step by one", () => {
  const afterStable = [release("production", "1.4.0", 179), ...nativeRc(178, "1.4.0-rc.2")];
  expect(nativeMinimum(164, afterStable)).toBe(180);
  expect(nativeMinimum(165, [release("production", "1.4.1", 180), ...nativeRc(181, "1.4.2-rc.1")])).toBe(182);
  expect(bumpNative(165, 179, "1.4.1-rc.1", afterStable).nativeVersion).toBe(committed(180, "1.4.1-rc.1"));
});

test("a stable native release promoted to the testing tracks still steps the next native code by one", () => {
  const promoted = [release("production", "1.4.0", 179), release("beta", "1.4.0", 179), release("internal", "1.4.0", 179)];
  expect(nativeMinimum(164, promoted)).toBe(180);
  expect(bumpNative(164, 179, "1.4.1-rc.1", promoted).nativeVersion).toBe(committed(180, "1.4.1-rc.1"));
});

test("React Native never goes to Play once native is on production", () => {
  for (const releases of [[release("production", "1.4.0", 179)], [release("production", "1.3.9", 161), release("production", "1.4.0", 179)]]) {
    for (const localCode of [170, 180]) {
      const refused = run(localCode, {}, releases);
      expect(refused.status).toBe(1);
      expect(refused.stderr).toContain("Google Play production already holds the native app (versionCode 179)");
      expect(refused.outputs.resolved_code).toBeUndefined();
    }
  }
  expect(run(162, {}, [release("production", "1.3.9", 161), ...nativeRc(178, "1.4.0-rc.2")]).status).toBe(0);
  expect(run(165, {}).status).toBe(0);
});

test("a Play maximum from release prep counts as any Play code, without the React Native lead", () => {
  expect(bumpNative(164, 178, "1.4.0", undefined, { PLAY_MAX_VERSION_CODE: "161" }).nativeVersion).toBe(committed(179, "1.4.0"));
  expect(bumpNative(164, 178, "1.4.0", undefined, { PLAY_MAX_VERSION_CODE: "178" }).nativeVersion).toBe(committed(179, "1.4.0"));
  expect(bumpNative(165, 179, "1.4.1", undefined, { PLAY_MAX_VERSION_CODE: "179" }).nativeVersion).toBe(committed(180, "1.4.1"));
  expect(bumpNative(165, 179, "1.4.1", undefined, { PLAY_MAX_VERSION_CODE: "185" }).nativeVersion).toBe(committed(186, "1.4.1"));
});

test("native builds use the committed code, never a different requested one", () => {
  const releases = [release("production", "1.3.8", 160), ...nativeRc(175)];
  expect(native(160, 176, releases, { REQUESTED_VERSION_CODE: "176" }).outputs.resolved_code).toBe("176");
  const higher = native(160, 176, releases, { REQUESTED_VERSION_CODE: "180" });
  expect(higher.status).toBe(1);
  expect(higher.stderr).toContain("use the versionCode committed in");
  expect(native(160, 176, releases, { REQUESTED_VERSION_CODE: "175" }).status).toBe(1);
});

test("without Play data the committed code still has to clear the React Native lead", () => {
  expect(native(162, 177).outputs.resolved_code).toBe("177");
  const behind = native(163, 177);
  expect(behind.status).toBe(1);
  expect(behind.stderr).toContain("must be at least 178");
});

test("native codes never pass Google Play's limit", () => {
  const result = native(160, 2100000001, [release("production", "9.9.9", 2100000000)]);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("2100000000");
});

test("native codes are never written into the React Native app.json", () => {
  const result = native(160, 177, undefined, { WRITE_APP_JSON: "1" });
  expect(result.status).toBe(1);
  expect(result.appJson.expo.android.versionCode).toBe(160);
});

test("release prep writes the next native version, one above the committed code at least", () => {
  const first = bumpNative(162, 177, "1.4.0-rc.2");
  expect(first.status).toBe(0);
  expect(first.nativeVersion).toBe(committed(178, "1.4.0-rc.2"));
  const second = run(163, { ANDROID_CLIENT: "native", WRITE_NATIVE_VERSION_NAME: "1.4.0" }, undefined, first.nativeVersion);
  expect(second.status).toBe(0);
  expect(second.nativeVersion).toBe(committed(179, "1.4.0"));
});

test("release prep keeps the native code 15 above React Native and above Play", () => {
  expect(bumpNative(170, 177, "1.4.1").nativeVersion).toBe(committed(185, "1.4.1"));
  expect(bumpNative(162, 177, "1.4.1", [release("production", "1.4.0", 190)]).nativeVersion).toBe(committed(191, "1.4.1"));
  expect(bumpNative(162, 177, "1.4.1", undefined, { REMOTE_MAX_VERSION_CODE: "171" }).nativeVersion).toBe(committed(186, "1.4.1"));
});

test("release prep refuses a version name that is not a release version", () => {
  const result = bumpNative(162, 177, "1.4");
  expect(result.status).toBe(1);
  expect(result.nativeVersion).toBe(committed(177));
});

test("React Native stable after a native RC uses the highest React Native code", () => {
  const releases = [release("production", "1.3.8", 160), ...nativeRc(175)];
  const result = run(161, {}, releases);
  expect(result.status).toBe(0);
  expect(result.outputs.resolved_code).toBe("161");
  expect(result.outputs.remote_max_code).toBe("160");
});

test("React Native stable still refuses a code Play already has", () => {
  const result = run(160, {}, [release("production", "1.3.8", 160), ...nativeRc(175)]);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("bump apps/mobile/app.json above 160");
});

test("React Native may come within one of the native RC but never reach it", () => {
  const releases = [release("production", "1.3.20", 173), ...nativeRc(175)];
  expect(run(174, {}, releases).status).toBe(0);
  const caught = run(175, {}, releases);
  expect(caught.status).toBe(1);
  expect(caught.stderr).toContain("Cut a new native release candidate first");
  expect(run(176, {}, releases).status).toBe(1);
});

test("release prep bumps app.json above React Native codes only, and stops at the native RC", () => {
  const releases = [release("production", "1.3.8", 158), ...nativeRc(173)];
  const bumped = run(150, { WRITE_APP_JSON: "1", AUTO_BUMP_APP_JSON_VERSION_CODE: "1" }, releases);
  expect(bumped.status).toBe(0);
  expect(bumped.appJson.expo.android.versionCode).toBe(159);
  const blocked = run(150, { WRITE_APP_JSON: "1", AUTO_BUMP_APP_JSON_VERSION_CODE: "1" }, [release("production", "1.3.8", 172), ...nativeRc(173)]);
  expect(blocked.status).toBe(1);
  expect(blocked.appJson.expo.android.versionCode).toBe(150);
});

test("a React Native stable after several native RCs stays below the newest RC, and the next RC still goes up", () => {
  const releases = [release("production", "1.3.8", 160), ...nativeRc(177, "1.4.0-rc.3")];
  const reactNative = run(161, {}, releases);
  expect(reactNative.status).toBe(0);
  expect(reactNative.outputs.resolved_code).toBe("161");
  expect(run(177, {}, releases).status).toBe(1);
  const afterStable = [release("production", "1.3.9", 161), ...nativeRc(177, "1.4.0-rc.3")];
  expect(nativeMinimum(161, afterStable)).toBe(178);
});

test("a native-looking name on production never counts as a native RC", () => {
  const result = run(161, {}, [release("production", "1.3.8 native testing", 160)]);
  expect(result.status).toBe(0);
  expect(result.outputs.remote_max_code).toBe("160");
});

test("an unknown release on a testing track fails loudly instead of guessing", () => {
  for (const name of ["", "160 (1.3.8)", "1.4.0-rc.1 Native testing", "hotfix"]) {
    const reactNative = run(161, {}, [release("production", "1.3.8", 160), release("internal", name, 170)]);
    expect(reactNative.status).toBe(1);
    expect(reactNative.stderr).toContain("will not guess");
    expect(native(161, 200, [release("beta", name, 170)]).status).toBe(1);
  }
});

test.each([
  "1.2.6-rc.1 release candidate",
  "1.2.0 internal diagnostic 512",
  "1.1.0 (internal)",
  "1.3.8",
  "1.3.9-beta.1 testing",
])("the historical React Native name %p counts as React Native, even above production", (name) => {
  const releases = [release("production", "1.3.7", 159), release("internal", name, 165)];
  const reactNative = run(166, {}, releases);
  expect(reactNative.status).toBe(0);
  expect(reactNative.outputs.remote_max_code).toBe("165");
  expect(run(165, {}, releases).status).toBe(1);
  expect(nativeMinimum(166, releases)).toBe(181);
});

test("an empty release with no name and no codes is ignored", () => {
  const releases = [release("production", "1.3.8", 160), { track: "internal" }, { track: "beta", name: "", versionCodes: [] }];
  expect(run(161, {}, releases).status).toBe(0);
  expect(nativeMinimum(160, releases)).toBe(175);
});

test("an unknown release at or below production is ignored instead of blocking the run", () => {
  const releases = [release("production", "1.3.8", 160), release("alpha", "Old closed test", 120, 160), release("internal", "", 158)];
  const reactNative = run(161, {}, releases);
  expect(reactNative.status).toBe(0);
  expect(reactNative.outputs.resolved_code).toBe("161");
  expect(nativeMinimum(160, releases)).toBe(175);
});

test("an unknown client is refused", () => {
  expect(run(160, { ANDROID_CLIENT: "hybrid" }).status).toBe(1);
});
