import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";

const workflowText = readFileSync(".github/workflows/release-linux.yml", "utf8");
const steps = parse(workflowText).jobs.linux.steps;
const stepNamed = (name) => {
  const step = steps.find((candidate) => candidate.name === name);
  expect(step).toBeDefined();
  return step;
};

const resolveStepName = "Resolve AppImage update information for stable releases";

const resolveUpdateInformation = ({ tagInput = "", ref, arch = "x86_64" }) => {
  const dir = mkdtempSync(join(tmpdir(), "appimage-update-"));
  try {
    const binDir = join(dir, "bin");
    mkdirSync(binDir);
    const unameStub = join(binDir, "uname");
    writeFileSync(unameStub, `#!/bin/sh\necho ${arch}\n`);
    chmodSync(unameStub, 0o755);
    const outputFile = join(dir, "github-output");
    writeFileSync(outputFile, "");
    execFileSync("bash", ["-c", stepNamed(resolveStepName).run], {
      env: {
        PATH: `${binDir}:${process.env.PATH}`,
        RELEASE_TAG_INPUT: tagInput,
        GITHUB_REF: ref,
        GITHUB_OUTPUT: outputFile,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    return Object.fromEntries(
      readFileSync(outputFile, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test("stable tags resolve the gh-releases-zsync update information and the final AppImage name", () => {
  expect(resolveUpdateInformation({ tagInput: "v1.4.1", ref: "refs/heads/main" })).toEqual({
    version: "1.4.1",
    appimage_name: "Mindwtr-1.4.1-x86_64.AppImage",
    update_information: "gh-releases-zsync|dongdongbh|Mindwtr|latest|Mindwtr-*-x86_64.AppImage.zsync",
  });
  expect(resolveUpdateInformation({ ref: "refs/tags/v1.5.0" }).appimage_name).toBe(
    "Mindwtr-1.5.0-x86_64.AppImage",
  );
});

test("the update information pattern follows the runner architecture", () => {
  expect(resolveUpdateInformation({ tagInput: "v1.4.1", ref: "", arch: "arm64" })).toEqual({
    version: "1.4.1",
    appimage_name: "Mindwtr-1.4.1-aarch64.AppImage",
    update_information: "gh-releases-zsync|dongdongbh|Mindwtr|latest|Mindwtr-*-aarch64.AppImage.zsync",
  });
});

test("release candidates and untagged builds resolve no update information", () => {
  expect(resolveUpdateInformation({ tagInput: "v1.4.1-rc.1", ref: "refs/heads/main" })).toEqual({});
  expect(resolveUpdateInformation({ ref: "refs/tags/v1.4.1-rc.2" })).toEqual({});
  expect(resolveUpdateInformation({ ref: "refs/heads/main" })).toEqual({});
  expect(resolveUpdateInformation({ tagInput: "1.4.1", ref: "" })).toEqual({});
});

test("the resolve step runs before the AppImage repair, which reads its outputs", () => {
  const resolveIndex = steps.findIndex((step) => step.name === resolveStepName);
  const repairIndex = steps.findIndex((step) => step.name === "Repair AppImage metadata");
  expect(resolveIndex).toBeGreaterThanOrEqual(0);
  expect(repairIndex).toBeGreaterThan(resolveIndex);
  expect(stepNamed(resolveStepName).id).toBe("appimage_update");
  expect(stepNamed(resolveStepName).env).toEqual({
    RELEASE_TAG_INPUT: "${{ inputs.tag || github.event.inputs.tag }}",
  });
  expect(stepNamed("Repair AppImage metadata").env).toEqual({
    STABLE_APPIMAGE_VERSION: "${{ steps.appimage_update.outputs.version }}",
    RELEASE_APPIMAGE_NAME: "${{ steps.appimage_update.outputs.appimage_name }}",
    UPDATE_INFORMATION: "${{ steps.appimage_update.outputs.update_information }}",
  });
});

test("only the stable branch of the repair passes update information, the file URL and VERSION to appimagetool", () => {
  const script = stepNamed("Repair AppImage metadata").run;
  const stableStart = script.indexOf('if [ -n "$UPDATE_INFORMATION" ]; then');
  const otherStart = script.indexOf("else", stableStart);
  const branchEnd = script.slice(otherStart).search(/\n\s*fi\n/) + otherStart;
  expect(stableStart).toBeGreaterThanOrEqual(0);
  expect(otherStart).toBeGreaterThan(stableStart);
  expect(branchEnd).toBeGreaterThan(otherStart);

  const stableBranch = script.slice(stableStart, otherStart);
  const otherBranch = script.slice(otherStart, branchEnd);

  expect(stableBranch).toContain('VERSION="$STABLE_APPIMAGE_VERSION" ARCH="$RUNNER_ARCH" "$APPIMAGETOOL"');
  expect(stableBranch).toContain('-u "$UPDATE_INFORMATION"');
  expect(stableBranch).toContain('--file-url "$RELEASE_APPIMAGE_NAME"');
  expect(stableBranch).toContain('appdir "$RELEASE_APPIMAGE_NAME"');

  expect(otherBranch).toContain('ARCH="$RUNNER_ARCH" "$APPIMAGETOOL"');
  expect(otherBranch).toContain("appdir fixed.AppImage");
  expect(otherBranch).not.toContain("-u ");
  expect(otherBranch).not.toContain("--file-url");
  expect(otherBranch).not.toContain("VERSION=");

  expect(script.split('-u "$UPDATE_INFORMATION"').length).toBe(2);
  expect(workflowText).not.toMatch(/appimagetool[^\n]*\s(-g|--guess)\b/);
});

test("the stable repair fails when the AppImage or its zsync file does not carry the expected update data", () => {
  const script = stepNamed("Repair AppImage metadata").run;
  const stableStart = script.indexOf('if [ -n "$UPDATE_INFORMATION" ]; then');
  const stableBranch = script.slice(stableStart, script.indexOf("else", stableStart));

  expect(stableBranch).toContain('--appimage-updateinformation)"');
  expect(stableBranch).toContain('if [ "$EMBEDDED_UPDATE_INFORMATION" != "$UPDATE_INFORMATION" ]; then');
  expect(stableBranch).toContain('if [ ! -s "$RELEASE_APPIMAGE_NAME.zsync" ]; then');
  expect(stableBranch).toContain('grep -qxF "Filename: $RELEASE_APPIMAGE_NAME" zsync-header.txt');
  expect(stableBranch).toContain('grep -qxF "URL: $RELEASE_APPIMAGE_NAME" zsync-header.txt');
  expect(stableBranch).toContain('grep -qxF "SHA-1: $RELEASE_APPIMAGE_SHA1" zsync-header.txt');
  expect(stableBranch.match(/exit 1/g)?.length ?? 0).toBeGreaterThanOrEqual(3);
  expect(script).toContain('cp "$APP_WORKDIR/fixed.AppImage.zsync" "$APPIMAGE_PATH.zsync"');
});

test("the collected stable release carries the AppImage and its zsync file under the embedded name", () => {
  const collect = stepNamed("Collect Linux artifacts");
  expect(collect.env).toEqual({
    RELEASE_APPIMAGE_NAME: "${{ steps.appimage_update.outputs.appimage_name }}",
  });
  expect(collect.run).toContain(
    'cp "${APPIMAGE_PATH}.zsync" "release-artifacts/Mindwtr-${VERSION}-${ARCH}.AppImage.zsync"',
  );
  expect(collect.run).toContain('"release-artifacts/$RELEASE_APPIMAGE_NAME" "release-artifacts/$RELEASE_APPIMAGE_NAME.zsync"');
  expect(collect.run).toContain('if [ ! -s "$STABLE_APPIMAGE_ASSET" ]; then');
});

test("AppImage lookups match only files ending in .AppImage, never the zsync file", () => {
  const lookups = workflowText.match(/-name '[^']*AppImage[^']*'/g) ?? [];
  expect(lookups.length).toBeGreaterThanOrEqual(2);
  for (const lookup of lookups) expect(lookup).toBe("-name '*.AppImage'");
  for (const workflow of ["release.yml", "release-rc.yml"]) {
    const text = readFileSync(`.github/workflows/${workflow}`, "utf8");
    expect(text).toContain('has_match "*.AppImage"');
    expect(text).not.toMatch(/\*\.AppImage\*/);
  }
});
