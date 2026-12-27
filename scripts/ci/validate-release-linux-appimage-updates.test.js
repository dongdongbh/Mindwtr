import { expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
    appimage_name: "Mindwtr-arm64-1.4.1.AppImage",
    update_information: "gh-releases-zsync|dongdongbh|Mindwtr|latest|Mindwtr-arm64-*.AppImage.zsync",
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
    'cp "${APPIMAGE_PATH}.zsync" "release-artifacts/${APPIMAGE_ASSET}.zsync"',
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

test("each Linux architecture builds on its own native runner and uploads its own artifact, and only x86_64 builds the snap", () => {
  const job = parse(workflowText).jobs.linux;
  expect(job.strategy["fail-fast"]).toBe(false);
  expect(job.strategy.matrix.include).toEqual([
    { runner: "ubuntu-22.04", arch: "x86_64" },
    { runner: "ubuntu-22.04-arm", arch: "aarch64" },
  ]);
  expect(job["runs-on"]).toBe("${{ matrix.runner }}");
  expect(stepNamed("Upload Linux artifacts").with.name).toBe("release-linux-${{ matrix.arch }}");
  expect(stepNamed("Build Snap").if).toBe("matrix.arch == 'x86_64'");
  for (const step of steps.filter((candidate) => /snap/i.test(candidate.name) && candidate.name !== "Build Snap")) {
    expect(step.if).toContain("steps.snap_build.outcome");
  }
});

const baseVersion = JSON.parse(readFileSync("apps/desktop/src-tauri/tauri.conf.json", "utf8")).version;

const collectLinuxAssets = ({ tag, arch }) => {
  const dir = mkdtempSync(join(tmpdir(), "linux-assets-"));
  try {
    const binDir = join(dir, "bin");
    mkdirSync(binDir);
    writeFileSync(join(binDir, "uname"), `#!/bin/sh\necho ${arch}\n`);
    chmodSync(join(binDir, "uname"), 0o755);
    mkdirSync(join(dir, "apps/desktop/src-tauri"), { recursive: true });
    writeFileSync(
      join(dir, "apps/desktop/src-tauri/tauri.conf.json"),
      readFileSync("apps/desktop/src-tauri/tauri.conf.json"),
    );
    const bundle = join(dir, "apps/desktop/src-tauri/target/release/bundle");
    const tauriArch = { x86_64: { appimage: "amd64", deb: "amd64" }, aarch64: { appimage: "aarch64", deb: "arm64" } }[arch];
    const appImage = join(bundle, "appimage", `Mindwtr_${baseVersion}_${tauriArch.appimage}.AppImage`);
    const bundled = [
      appImage,
      `${appImage}.zsync`,
      join(bundle, "deb", `Mindwtr_${baseVersion}_${tauriArch.deb}.deb`),
      join(bundle, "rpm", `Mindwtr-${baseVersion}-1.${arch}.rpm`),
    ];
    for (const file of bundled) {
      mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(file, "x");
    }
    const resolved = resolveUpdateInformation({ tagInput: tag, ref: "", arch });
    execFileSync(
      "bash",
      ["-c", stepNamed("Collect Linux artifacts").run.replaceAll("${{ inputs.tag || github.event.inputs.tag }}", tag)],
      {
        cwd: dir,
        env: { PATH: `${binDir}:${process.env.PATH}`, GITHUB_REF: "", RELEASE_APPIMAGE_NAME: resolved.appimage_name ?? "" },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    return readdirSync(join(dir, "release-artifacts"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test("a 1.4.0 client's first AppImage and rpm match in a release listing is still the x86_64 file", () => {
  for (const tag of [`v${baseVersion}`, `v${baseVersion}-rc.1`]) {
    const version = tag.slice(1);
    const x86 = collectLinuxAssets({ tag, arch: "x86_64" });
    const arm = collectLinuxAssets({ tag, arch: "aarch64" });
    expect(arm).toContain(`Mindwtr-arm64-${version}.AppImage`);
    expect(arm).toContain(`mindwtr-arm64-${version}-1.aarch64.rpm`);
    expect(arm).toContain(`mindwtr_${version}_arm64.deb`);
    expect(x86).toContain(`Mindwtr-${version}-x86_64.AppImage`);

    const listing = [
      ...x86,
      ...arm,
      `mindwtr-${version}-foss.apk`,
      `mindwtr-${version}.apk`,
      `mindwtr_${version}_aarch64.dmg`,
      `mindwtr_${version}_x64-setup.exe`,
      "SHA256SUMS",
    ].sort((a, b) => {
      const left = a.toLowerCase();
      const right = b.toLowerCase();
      return left < right ? -1 : left > right ? 1 : 0;
    });
    expect(listing.find((name) => /\.AppImage$/i.test(name))).toBe(`Mindwtr-${version}-x86_64.AppImage`);
    expect(listing.find((name) => /\.rpm$/i.test(name))).toBe(`mindwtr-${version}-1.x86_64.rpm`);
    expect(listing.find((name) => /\.deb$/i.test(name))).toBe(`mindwtr_${version}_amd64.deb`);
  }
});

test("the arm64 and x86_64 AppImage update patterns never match each other's zsync file", () => {
  const x86 = resolveUpdateInformation({ tagInput: "v1.4.1", ref: "", arch: "x86_64" });
  const arm = resolveUpdateInformation({ tagInput: "v1.4.1", ref: "", arch: "aarch64" });
  const globToRegExp = (glob) => new RegExp(`^${glob.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);
  const x86Pattern = globToRegExp(x86.update_information.split("|").at(-1));
  const armPattern = globToRegExp(arm.update_information.split("|").at(-1));
  expect(x86Pattern.test(`${x86.appimage_name}.zsync`)).toBe(true);
  expect(armPattern.test(`${arm.appimage_name}.zsync`)).toBe(true);
  expect(x86Pattern.test(`${arm.appimage_name}.zsync`)).toBe(false);
  expect(armPattern.test(`${x86.appimage_name}.zsync`)).toBe(false);
});

test("the runner gets xdg-utils, because the arm64 image has no xdg-mime for the AppImage bundle", () => {
  expect(stepNamed("Install system dependencies").run).toMatch(/apt-get install -y[\s\S]*\bxdg-utils\b/);
});

const runTauriBuild = (failures) => {
  const dir = mkdtempSync(join(tmpdir(), "tauri-build-"));
  try {
    const binDir = join(dir, "bin");
    mkdirSync(join(dir, "apps/desktop"), { recursive: true });
    mkdirSync(binDir);
    const calls = join(dir, "calls");
    writeFileSync(calls, "");
    writeFileSync(join(binDir, "sleep"), "#!/bin/sh\nexit 0\n");
    writeFileSync(
      join(binDir, "bunx"),
      `#!/bin/sh\necho "$*" >> "${calls}"\n[ "$(wc -l < "${calls}")" -gt ${failures} ]\n`,
    );
    for (const name of ["sleep", "bunx"]) chmodSync(join(binDir, name), 0o755);
    const { status } = spawnSync("bash", ["-eo", "pipefail", "-c", stepNamed("Build Tauri app").run], {
      cwd: dir,
      env: { PATH: `${binDir}:${process.env.PATH}` },
    });
    return { status, calls: readFileSync(calls, "utf8").trim().split("\n") };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test("the bundle step tries again after a failed download and still fails after three attempts", () => {
  const command = "tauri build --verbose --bundles deb,rpm,appimage";
  expect(runTauriBuild(0)).toEqual({ status: 0, calls: [command] });
  expect(runTauriBuild(1)).toEqual({ status: 0, calls: [command, command] });
  expect(runTauriBuild(9)).toEqual({ status: 1, calls: [command, command, command] });
});

test("a change to the Linux builder on main runs the real build, which publishes nothing", () => {
  const workflow = parse(workflowText);
  expect(workflow.on.push).toEqual({ branches: ["main"], paths: [".github/workflows/release-linux.yml"] });
  const publishing = steps.filter((step) => /publish/i.test(`${step.name} ${step.run ?? ""}`));
  expect(publishing.map((step) => step.name)).toEqual(["Publish Snap (stable)"]);
  expect(publishing[0].if).toStartWith("startsWith(github.ref, 'refs/tags/') &&");
});

test("release downloads try again after a server error", () => {
  const downloads = workflowText.split("\n").filter((line) => /^\s*curl .* -o /.test(line));
  expect(downloads).toHaveLength(2);
  for (const line of downloads) expect(line).toContain("--retry 5 --retry-all-errors");
});

test("on-device transcription is compiled for ordinary processors, not for the build server's own", () => {
  const names = steps.map((step) => step.name);
  const build = stepNamed("Build Tauri app");
  expect(build.env.GGML_NATIVE).toBe("OFF");
  expect(stepNamed("Discard the cached transcription library").run).toBe(
    "cargo clean --release --package whisper-rs-sys --manifest-path apps/desktop/src-tauri/Cargo.toml",
  );
  expect(names.indexOf("Discard the cached transcription library")).toBeLessThan(names.indexOf("Build Tauri app"));
});
