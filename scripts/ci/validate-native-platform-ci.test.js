import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";

test("native CI generates clean projects and compiles Android and iOS sources", () => {
  const workflow = readFileSync(".github/workflows/native-platform-ci.yml", "utf8");
  const iosJob = workflow.match(
    /\n  ios-native:\n([\s\S]*?)(?=\n  [a-z][a-z-]+:\n|$)/,
  )?.[1];

  expect(workflow).toContain('apps/mobile/modules/**/android/**');
  expect(workflow.match(/- "apps\/android-native\/\*\*"/g)).toHaveLength(2);
  expect(workflow.match(/- "packages\/core\/package\.json"/g)).toHaveLength(2);
  expect(workflow).toContain('android_client: ${{ steps.filter.outputs.android_client }}');
  expect(workflow).toContain('apps/android-native/*|apps/mobile/modules/sync-file-lock/*|apps/mobile/modules/sync-file-transition-cas/*|packages/core/src/*|packages/core/package.json|');
  expect(workflow).toContain('apps/mobile/modules/*/android/*|apps/mobile/plugins/*|apps/mobile/app.config.ts|apps/mobile/app.json|apps/mobile/release-version.json|apps/mobile/assets/images/widget-*|');
  expect(workflow.match(/- "apps\/mobile\/release-version\.json"/g)).toHaveLength(2);
  expect(workflow.match(/- "apps\/mobile\/assets\/images\/widget-\*\.png"/g)).toHaveLength(2);

  expect(workflow).toContain('ndk;27.1.12297006 cmake;3.22.1');
  expect(workflow).toContain('name: Verify the native app\'s File Sync lock JNI');
  const clientJob = parse(workflow).jobs['android-client'];
  expect(clientJob.if).toContain("needs.changes.outputs.android_client == 'true'");
  expect(clientJob.steps.find((step) => step.name === 'Build Android Compose client')).toMatchObject({
    'working-directory': 'apps/android-native/android',
    run: './gradlew :app:assembleDebug :app:checkVariantIdentity --no-daemon',
  });
  expect(workflow).toContain('apps/mobile/modules/**/ios/**');
  expect(workflow).not.toContain("expo-module.config.json");


  expect(workflow.match(/- "apps\/mobile\/ios-app-intents\/\*\*"/g)).toHaveLength(2);
  expect(workflow.match(/- "apps\/mobile\/widgets-ios\/\*\*"/g)).toHaveLength(2);
  expect(workflow).not.toContain("setup-ruby.sh");
  expect(workflow).toContain("ios: ${{ steps.filter.outputs.ios }}");
  expect(workflow).toMatch(/apps\/mobile\/ios-app-intents\/\*\|apps\/mobile\/widgets-ios\/\*\|[^\n]*scripts\/ci\/collect-ios27-environment\.sh\|/);


  expect(workflow).not.toContain("apps/mobile/ios/**");
  expect(workflow).not.toContain("apps/mobile/android/**");

  expect(parse(workflow).jobs["android-native"]).toBeUndefined();
  expect(workflow).not.toContain("--platform android");
  const clientSteps = clientJob.steps;
  const compatibilityLock = clientSteps.find((step) => step.name === "Run Android compatibility-lock process regression");
  expect(compatibilityLock.run).toContain("file_compat_lock.cpp");
  expect(compatibilityLock.run).toContain("file_compat_lock_test.cpp");
  const pluginTests = clientSteps.find((step) => step.name === "Test the Expo plugin code the native build reuses");
  expect(pluginTests["working-directory"]).toBe("apps/mobile");
  for (const plugin of readFileSync("apps/android-native/scripts/build-widgets.mjs", "utf8").match(/plugins\/[a-z-]+\.js/g)) {
    const suite = plugin.replace(/(-preview|-locales)?\.js$/, ".test.js");
    expect(pluginTests.run).toContain(suite);
  }
  expect(clientSteps.indexOf(pluginTests)).toBeLessThan(clientSteps.findIndex((step) => step.name === "Build Android Compose client"));

  expect(workflow).toContain("name: iOS Swift compile");
  for (const reactNativeOnly of ["cocoapods", "prebuild", "pod install", "apps/mobile/ios", "xcodebuild", "probe-apple-sdk.sh",
    "apple-foundation-models", "apple-task-search", "apple-image-capture", "ios-scene-lifecycle", "apps/mobile/hooks", "apps/mobile/app/",
    "apps/mobile/package.json", "plugins/ios-widgets-and-shortcuts.test.js"]) {
    expect(iosJob).not.toContain(reactNativeOnly);
  }
  expect(iosJob).toContain("swift test --package-path apps/mobile/modules/watch-connectivity");
  expect(iosJob).toContain("swift test --package-path apps/mobile/modules/ios-widget");
  expect(workflow.match(/- "apps\/mobile\/modules\/ios-widget\/Package\.swift"/g)).toHaveLength(2);
  expect(workflow.match(/- "apps\/mobile\/modules\/ios-widget\/tests\/\*\*"/g)).toHaveLength(2);
  expect(workflow.match(/- "apps\/mobile\/modules\/ios-siri-actions\/\*\*"/g)).toHaveLength(2);
  expect(workflow).toContain("apps/mobile/modules/ios-siri-actions/*|");
  expect(iosJob).toContain("swift test --package-path apps/mobile/modules/ios-siri-actions");
  expect(workflow).toContain("apps/mobile/modules/ios-widget/Package.swift|apps/mobile/modules/ios-widget/tests/*|");
  const widgetActionStore = readFileSync("apps/mobile/modules/ios-widget/ios/MindwtrWidgetActionStore.swift", "utf8");
  expect(widgetActionStore).not.toContain("Darwin.flock(");
  expect(widgetActionStore).not.toContain("Glibc.flock(");
  expect(widgetActionStore).toContain("func cancel(id: String) throws -> Bool");
  expect(iosJob).toContain("name: Run Watch outbox retry tests");
  expect(iosJob).toContain("swift test --package-path apps/mobile/targets/watch");
  expect(iosJob).toContain("name: Typecheck Watch receiver against the iOS SDK");
  expect(iosJob).toContain("apps/mobile/modules/watch-connectivity/ios/MindwtrWatchConnectivityReceiver.swift");
  expect(iosJob).toContain("apps/mobile/modules/watch-connectivity/ios/MindwtrWatchPendingCommand.swift");
  expect(iosJob).toContain("apps/mobile/modules/watch-connectivity/ios/MindwtrWatchRetainedAudio.swift");
  expect(iosJob).toContain("name: Run attachment installer Swift recovery tests");
  expect(iosJob).toContain(
    "swift test --package-path apps/mobile/modules/attachment-file-installer/ios",
  );
  expect(iosJob).toContain("name: Run File Sync stable-lock Swift tests");
  expect(iosJob).toContain(
    "swift test --package-path apps/mobile/modules/sync-file-lock/ios",
  );
  expect(iosJob).toContain("name: Run CloudKit attachment error classifier tests");
  expect(iosJob).toContain(
    "swift test --package-path apps/mobile/modules/cloudkit-sync",
  );
  expect(
    workflow.match(/- "apps\/mobile\/modules\/cloudkit-sync\/Package\.swift"/g),
  ).toHaveLength(2);
  expect(
    workflow.match(/- "apps\/mobile\/modules\/cloudkit-sync\/tests\/\*\*"/g),
  ).toHaveLength(2);
  expect(workflow).toMatch(
    /apps\/mobile\/modules\/cloudkit-sync\/Package\.swift\|apps\/mobile\/modules\/cloudkit-sync\/tests\/\*\|/,
  );
});

test("native CI uses one Xcode 27 lane and retains Apple validation coverage", () => {
  const workflowText = readFileSync(".github/workflows/native-platform-ci.yml", "utf8");
  const workflow = parse(workflowText);
  const job = workflow.jobs["ios-native"];
  expect(job.defaults.run.shell).toBe('python3 "${{ github.workspace }}/scripts/ci/apple_ci_storage.py" run {0}');
  const lanes = Object.fromEntries(
    appleRouting(false, false).matrix.include.map((entry) => [entry.lane, entry]),
  );

  expect(job.strategy["fail-fast"]).toBe(false);
  expect(Object.keys(lanes)).toEqual(["xcode27"]);
  expect(lanes.xcode27.runner).toBe("xcode-27");
  expect(workflow.on.push.branches).toContain("fix/ios27-1193");

  const environment = job.steps.find((step) => step.name === "Capture and validate Xcode 27 environment");
  expect(environment.if).toContain("matrix.lane == 'xcode27'");
  expect(environment.run).toContain("collect-ios27-environment.sh");

  for (const stepName of [
    "Typecheck iOS widgets at the minimum deployment target",
    "Typecheck Watch receiver against the iOS SDK",
    "Run attachment installer Swift recovery tests",
    "Run File Sync stable-lock Swift tests",
    "Run CloudKit attachment error classifier tests",
    "Run Watch payload and receipt recovery tests",
    "Test iOS widget durable action queue",
    "Test iOS Siri durable action transport",
    "Run Watch outbox retry tests",
  ]) {
    const step = job.steps.find((step) => step.name === stepName);
    expect(step).toBeDefined();
    expect(step.if).toBeUndefined();
  }

  expect(job.steps.find((step) => step.name === "Select the requested Apple SDK").run)
    .toContain("select-apple-sdk.sh 27");

  const upload = job.steps.find((step) => step.name === "Upload Xcode 27 validation evidence");
  expect(upload.uses).toBe(
    "actions/upload-artifact@b7c566a772e6b6bfb58ed0dc250532a479d7789f",
  );
  expect(upload.with.path).toBe("${{ env.MINDWTR_APPLE_TEMP }}/ios27-artifacts");

  expect(upload.with.name).toBe("ios27-native-validation-${{ github.run_id }}-${{ github.run_attempt }}");
  const environmentScript = "scripts/ci/collect-ios27-environment.sh";
  expect(() => execFileSync("bash", ["-n", environmentScript])).not.toThrow();
  expect(readFileSync(environmentScript, "utf8")).not.toMatch(/\bpod\b|ruby|apps\/mobile/);
  expect(workflowText.match(/- "scripts\/ci\/collect-ios27-environment\.sh"/g)).toHaveLength(2);
});

test("native CI typechecks all maintained widgets before the Swift package tests", () => {
  const workflow = parse(readFileSync(".github/workflows/native-platform-ci.yml", "utf8"));
  const steps = workflow.jobs["ios-native"].steps;
  const index = steps.findIndex((step) => step.name === "Typecheck iOS widgets at the minimum deployment target");
  expect(index).toBeGreaterThan(-1);
  expect(index).toBeLessThan(steps.findIndex((step) => step.name === "Run attachment installer Swift recovery tests"));
  const command = steps[index].run;
  expect(command).toContain("xcrun swiftc");
  expect(command).toContain("-typecheck");
  expect(command).toContain("-application-extension");
  expect(command).toContain("-apple-ios15.1-simulator");
  expect(command).toContain("apps/mobile/widgets-ios/*.swift");
  expect(command).toContain("apps/mobile/modules/ios-widget/ios/MindwtrWidgetTaskItem.swift");
  expect(command).toContain("apps/mobile/modules/ios-widget/ios/MindwtrWidgetActionStore.swift");
});

test("attachment installer native CI collects the recovery suites", () => {
  const androidTests = readFileSync(
    "apps/mobile/modules/attachment-file-installer/android/src/test/java/tech/dongdongbh/mindwtr/attachmentfileinstaller/AttachmentFileInstallerCoreTest.kt",
    "utf8",
  );
  const androidPublisher = readFileSync(
    "apps/mobile/modules/attachment-file-installer/android/src/main/cpp/exact_attachment_publisher.cpp",
    "utf8",
  );
  const androidDirectoryRetirement = readFileSync(
    "apps/mobile/modules/attachment-file-installer/android/src/main/cpp/exact_directory_retirement.cpp",
    "utf8",
  );
  const androidDirectoryRetirementTests = readFileSync(
    "apps/mobile/modules/attachment-file-installer/android/src/test/cpp/exact_directory_retirement_test.cpp",
    "utf8",
  );
  const swiftPackage = readFileSync(
    "apps/mobile/modules/attachment-file-installer/ios/Package.swift",
    "utf8",
  );
  const swiftEngine = readFileSync(
    "apps/mobile/modules/attachment-file-installer/ios/AttachmentFileInstallerModule.swift",
    "utf8",
  );
  const swiftTests = readFileSync(
    "apps/mobile/modules/attachment-file-installer/ios/Tests/AttachmentFileInstallerEngineTests.swift",
    "utf8",
  );
  const cloudKitSwiftPackage = readFileSync(
    "apps/mobile/modules/cloudkit-sync/Package.swift",
    "utf8",
  );
  const cloudKitSwiftTests = readFileSync(
    "apps/mobile/modules/cloudkit-sync/tests/CloudKitAttachmentErrorClassifierTests.swift",
    "utf8",
  );

  expect(androidTests.match(/^\s*@Test$/gm)).toHaveLength(38);
  expect(androidTests).toContain(
    "unclaimedPrivateRetirementIsRecoveredFromItsDurableReservation",
  );
  expect(androidPublisher).toContain("fstatat(private_fd, \"stage\"");
  expect(androidPublisher).toContain("SYS_renameat2");
  expect(androidPublisher).toContain("RENAME_NOREPLACE");
  expect(androidPublisher).toContain("error == EINVAL");
  expect(androidPublisher).toContain(
    "static_assert(!rename_noreplace_needs_exact_handle_fallback(EEXIST))",
  );
  expect(androidPublisher).toContain("AT_SYMLINK_FOLLOW");
  expect(androidDirectoryRetirement).toContain("DirectoryRetirementResult::kMissing");
  expect(androidDirectoryRetirement).toContain("kBeforeFinalIdentityCheck");
  expect(androidDirectoryRetirement).toContain("kAfterRetirementBeforeParentSync");
  expect(androidDirectoryRetirement).toContain(
    'std::string(directory_name) + ".retiring"',
  );
  expect(androidDirectoryRetirementTests).toContain("preserves_a_peer_swapped_in_before_quarantine");
  expect(androidDirectoryRetirementTests).toContain(
    "preserves_a_peer_swapped_in_before_final_identity_check",
  );
  expect(androidDirectoryRetirementTests).toContain("resumes_after_crash_with_expected_quarantine");
  expect(androidDirectoryRetirementTests).toContain("confirms_missing_after_crash_before_parent_sync");
  expect(androidDirectoryRetirementTests).toContain("preserves_peer_after_crash_before_restore_sync");
  expect(androidDirectoryRetirementTests).toContain("rejects_a_rebound_parent");
  expect(androidDirectoryRetirementTests).toContain("preserves_a_preexisting_peer_quarantine");
  expect(androidDirectoryRetirementTests).toContain("retires_an_unclaimed_reserved_stage");
  expect(androidDirectoryRetirementTests).toContain("resumes_an_unclaimed_reserved_quarantine");
  expect(androidDirectoryRetirementTests).toContain("retains_the_open_parent_across_path_rebind");
  expect(swiftPackage).toContain(".testTarget(");
  expect(swiftEngine).not.toContain("Darwin.flock(");
  expect(swiftEngine.match(/\bflock\(descriptor, LOCK_(?:EX|UN)\)/g)).toHaveLength(4);
  expect(swiftTests).toContain("testAbsentGenerationUsesCreateNoReplace");
  expect(swiftTests).toContain("testPresentGenerationReplacesOnlyMatchingTargetAndPreservesIt");
  expect(swiftTests).toContain("testInitialJournalCrashRecoversUntouchedTargetAndRetries");
  expect(swiftTests).toContain("testLinkBeforeUnlinkCrashRecoversBothNamesAndRetries");
  expect(swiftTests).toContain("testLateWriterMutatesRetainedOldInodeWithoutTouchingInstalledGeneration");
  expect(swiftTests).toContain("testImmutablePublisherCreatesNoSharedInstallerRecoveryArtifacts");
  expect(swiftTests).toContain("testImmutablePublisherPreservesOwnedStageAndPeerTargetOnCollision");
  expect(swiftTests).toContain("testImmutablePublisherRejectsVerifiedStageNameSwap");
  expect(swiftTests).toContain("testPreparedPrivateStageRecoveryRemovesOnlyRecordedInode");
  expect(swiftTests).toContain("testOwnedStageRecoveryDeletesOnlyRecordedInodeAndDigest");
  expect(swiftTests).toContain("testOwnedStageRecoveryPreservesReplacementInodeWithSameDigest");
  expect(swiftTests).toContain("testOwnedStageRecoveryRejectsReplacedAttachmentRoot");
  expect(cloudKitSwiftPackage).toContain("CloudKitAttachmentErrorClassifierTests");
  expect(cloudKitSwiftPackage).toContain('.testTarget(');
  expect(cloudKitSwiftTests).toContain("testClassifiesMindwtrRecordAndAssetAbsenceAsTerminal");
  expect(cloudKitSwiftTests).toContain("testClassifiesCloudKitUnknownItemAsTerminal");
  expect(cloudKitSwiftTests).toContain("testPreservesTransientAndUnrelatedErrors");
});

test("File Sync lock native CI collects stable-authority suites", () => {
  const androidTests = readFileSync(
    "apps/mobile/modules/sync-file-lock/android/src/test/java/tech/dongdongbh/mindwtr/syncfilelock/SyncFileLockModuleTest.kt",
    "utf8",
  );
  const androidStableLock = readFileSync(
    "apps/mobile/modules/sync-file-lock/android/src/main/cpp/stable_root_lock.cpp",
    "utf8",
  );
  const androidCompatibilityLock = readFileSync(
    "apps/mobile/modules/sync-file-lock/android/src/main/cpp/file_compat_lock.cpp",
    "utf8",
  );
  const androidCompatibilityLockTest = readFileSync(
    "apps/mobile/modules/sync-file-lock/android/src/test/cpp/file_compat_lock_test.cpp",
    "utf8",
  );
  const swiftPackage = readFileSync(
    "apps/mobile/modules/sync-file-lock/ios/Package.swift",
    "utf8",
  );
  const swiftTests = readFileSync(
    "apps/mobile/modules/sync-file-lock/ios/Tests/SyncFileLockEngineTests.swift",
    "utf8",
  );
  const swiftEngine = readFileSync(
    "apps/mobile/modules/sync-file-lock/ios/SyncFileLockModule.swift",
    "utf8",
  );

  expect(androidTests.match(/^\s*@Test$/gm)).toHaveLength(7);
  expect(androidTests).toContain("safUsesPrivateStableAuthorityWithoutOpeningProviderDirectory");
  expect(androidTests).toContain("replacedLegacyLockCannotCreateSecondCurrentVersionOwner");
  expect(androidStableLock).toContain("flock(fd, LOCK_EX | LOCK_NB)");
  expect(androidStableLock).toContain("flock(fd, LOCK_UN)");
  expect(androidCompatibilityLock).toContain("F_OFD_SETLK");
  expect(androidCompatibilityLockTest).toContain("F_SETLK");
  expect(androidCompatibilityLockTest).toContain("fork()");
  expect(androidCompatibilityLockTest).toContain("validation_fd = open");
  expect(androidCompatibilityLockTest).toContain("legacy lock unexpectedly acquired after revalidation");
  expect(swiftPackage).toContain(".testTarget(");
  expect(swiftEngine).toContain("private var destroyed = false");
  expect(swiftEngine).toContain("guard !destroyed else");
  expect(swiftTests).toContain("testDrainRejectsAcquireCompletingAfterTeardown");
  expect(swiftTests).toContain("reachedRegistration");
  expect(swiftTests).toContain("testRootAuthorityBlocksReplacementLockOwner");
  expect(swiftTests).toContain("testSymlinkLockFailsClosedWithoutTouchingPeer");
});

test("desktop Rust pull requests check and test the native library on Windows", () => {
  const workflow = readFileSync(".github/workflows/native-platform-ci.yml", "utf8");
  const windowsJob = workflow.match(
    /\n  windows-rust:\n([\s\S]*?)(?=\n  [a-z][a-z-]+:\n|$)/,
  )?.[1];

  expect(workflow.match(/- "apps\/desktop\/src-tauri\/\*\*"/g)).toHaveLength(2);
  expect(workflow).toContain("windows: ${{ steps.filter.outputs.windows }}");
  expect(workflow).toMatch(
    /apps\/desktop\/src-tauri\/\*\|\.github\/workflows\/native-platform-ci\.yml\)\n\s+windows=true/,
  );
  expect(workflow).toContain('echo "windows=$windows" >> "$GITHUB_OUTPUT"');

  expect(windowsJob).toBeDefined();
  expect(windowsJob).toContain("if: needs.changes.outputs.windows == 'true'");
  expect(windowsJob).toContain("needs: changes");
  expect(windowsJob).toContain("runs-on: windows-latest");
  expect(windowsJob).toContain(
    "uses: dtolnay/rust-toolchain@631a55b12751854ce901bb631d5902ceb48146f7",
  );
  expect(windowsJob).toContain("RUSTFLAGS: -C target-feature=-crt-static");
  expect(windowsJob).toContain(
    "run: cargo check --locked --manifest-path apps/desktop/src-tauri/Cargo.toml",
  );
  expect(windowsJob).toContain("name: Run Windows native library tests");
  expect(windowsJob).toContain(
    "run: cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml --lib",
  );
});

test("manual native CI selects one platform or all platforms", () => {
  const workflow = parse(readFileSync(".github/workflows/native-platform-ci.yml", "utf8"));
  const platforms = ["ios", "android", "macos", "windows"];
  const outputs = ["ios", "macos", "windows", "android_client", "ios_client"];
  expect(workflow.on.workflow_dispatch.inputs.platform.default).toBe("all");
  const script = workflow.jobs.changes.steps.find((step) => step.id === "filter").run;
  const directory = mkdtempSync(join(tmpdir(), "mindwtr-native-dispatch-"));
  try {
    for (const selection of ["all", ...platforms]) {
      const output = join(directory, selection);
      execFileSync("bash", ["-euc", script], {
        env: { ...process.env, EVENT_NAME: "workflow_dispatch", DISPATCH_PLATFORM: selection, GITHUB_OUTPUT: output },
      });
      const actual = Object.fromEntries(readFileSync(output, "utf8").trim().split("\n").map((line) => line.split("=")));
      expect(actual).toEqual(Object.fromEntries(outputs.map((platform) => [
        platform, String(selection === "all" || selection === platform
          || (platform === "android_client" && selection === "android")
          || (platform === "ios_client" && selection === "ios")),
      ])));
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("SwiftUI client detection is retained while its CI job is paused for migration", () => {
  const workflow = parse(readFileSync(".github/workflows/native-platform-ci.yml", "utf8"));
  for (const event of ["push", "pull_request"]) {
    expect(workflow.on[event].paths).toContain("apps/ios-native/**");
  }
  const script = workflow.jobs.changes.steps.find((step) => step.id === "filter").run;
  const directory = mkdtempSync(join(tmpdir(), "mindwtr-ios-client-filter-"));
  try {
    for (const [path, expected] of [
      ["apps/ios-native/App/InboxView.swift", true],
      ["apps/android-native/bundle/host-entry.ts", true],
      ["packages/core/src/native-host-contract.ts", true],
      ["apps/mobile/app.config.ts", false],
      ["docs/README.md", false],
    ]) {
      const output = join(directory, "output");
      writeFileSync(output, "");
      writeFileSync(join(directory, "native-changed-paths.txt"), path + "\n");
      execFileSync("bash", ["-euc", script.slice(script.indexOf("android_client=false"))], {
        env: { ...process.env, RUNNER_TEMP: directory, GITHUB_OUTPUT: output },
      });
      expect(readFileSync(output, "utf8")).toContain(`ios_client=${expected}`);
    }
  } finally { rmSync(directory, { recursive: true, force: true }); }
  const job = workflow.jobs["ios-client"];
  expect(job.defaults.run.shell).toBe('python3 "${{ github.workspace }}/scripts/ci/apple_ci_storage.py" run {0}');
  expect(job.if).toStartWith("false && ");
  expect(job.if).toContain("needs.changes.outputs.ios_client == 'true'");
  expect(job.if).toContain("needs.changes.outputs.macmini != 'true'");
  const validation = job.steps.find((step) => step.run?.includes("bash apps/ios-native/scripts/validate.sh"));
  expect(validation).toBeDefined();
  expect(validation.run).toContain("set -o pipefail");
  expect(validation.run).toContain('bash apps/ios-native/scripts/validate.sh 2>&1 | tee "$MINDWTR_APPLE_TEMP/ios-swiftui-artifacts/validation.log"');
  expect(job.steps.find((step) => step.name === "Upload SwiftUI validation evidence").with.path)
    .toBe("${{ env.MINDWTR_APPLE_TEMP }}/ios-swiftui-artifacts");
  expect(readFileSync("apps/ios-native/scripts/validate.sh", "utf8")).toContain("export TZ=America/New_York");
  expect(workflow.jobs["ios-macmini"].if).toBe("needs.changes.outputs.ios == 'true' && needs.changes.outputs.macmini == 'true'");
  expect(workflow.jobs["ios-native"].if).toBe("needs.changes.outputs.ios == 'true' && needs.changes.outputs.macmini != 'true'");
});

test("macOS native CI links the release Rust and Swift bridges", () => {
  const workflow = readFileSync(".github/workflows/native-platform-ci.yml", "utf8");
  const macosJob = workflow.match(
    /\n  macos-rust:\n([\s\S]*?)(?=\n  [a-z][a-z-]+:\n|$)/,
  )?.[1];

  expect(macosJob).toBeDefined();
  expect(macosJob).toContain("name: Link release macOS Rust and Swift bridges");
  expect(macosJob).toContain(
    "run: cargo build --release --locked --manifest-path apps/desktop/src-tauri/Cargo.toml --lib",
  );
  expect(macosJob).toContain('MACOSX_DEPLOYMENT_TARGET: "12.0"');
  expect(workflow.match(/- "scripts\/ci\/test-build-macos-widget\.sh"/g)).toHaveLength(2);
  expect(macosJob).toContain("name: Exercise macOS widget packaging and signing order");
  expect(macosJob).toContain("run: bash scripts/ci/test-build-macos-widget.sh");
  const loadStep = parse(workflow).jobs["macos-rust"].steps.find(
    (step) => step.name === "Load release macOS library with the system Swift runtime",
  );
  expect(loadStep.run).toContain("target/release/libapp_lib.dylib");
  expect(loadStep.run).toContain("path /usr/lib/swift (offset");
  expect(loadStep.run).toContain("ctypes.CDLL(sys.argv[1])");
  expect(loadStep.run).toContain("env -u DYLD_LIBRARY_PATH -u DYLD_FALLBACK_LIBRARY_PATH");
});

function appleRouting(privateRunner, enabled) {
  const workflow = parse(readFileSync(".github/workflows/native-platform-ci.yml", "utf8"));
  const step = workflow.jobs.changes.steps.find((step) => step.id === "routing");
  const root = mkdtempSync(join(tmpdir(), "mindwtr-routing-"));
  try {
    const output = join(root, "output");
    execFileSync("bash", ["-c", step.run], { env: {
      ...process.env, GITHUB_OUTPUT: output,
      PRIVATE_MACMINI: String(privateRunner), USE_MACMINI: String(enabled),
    }});
    const values = Object.fromEntries(readFileSync(output, "utf8").trim().split("\n")
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
    return { matrix: JSON.parse(values.matrix), macmini: values.macmini };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test("Apple routing keeps hosted fallback and isolates the private Mac runner", () => {
  expect(appleRouting(false, false).matrix.include.map((lane) => lane.runner))
    .toEqual(["xcode-27"]);
  expect(appleRouting(false, true)).toMatchObject({
    matrix: { include: [{ lane: "xcode27", runner: "xcode-27" }] }, macmini: "true",
  });
  const privateRoute = appleRouting(true, true);
  expect(privateRoute.macmini).toBe("false");
  expect(privateRoute.matrix.include).toHaveLength(1);
  expect(privateRoute.matrix.include[0].runner).toEqual(["self-hosted", "macOS", "ARM64", "mindwtr-apple"]);
  const workflow = parse(readFileSync(".github/workflows/native-platform-ci.yml", "utf8"));
  const steps = workflow.jobs.changes.steps;
  const routing = steps.find((step) => step.id === "routing");
  expect(routing.env.USE_MACMINI).toContain("github.ref == 'refs/heads/main'");
  expect(routing.env.USE_MACMINI).toContain("github.event_name == 'push' || github.event_name == 'workflow_dispatch'");
  expect(routing.env.USE_MACMINI).toContain("inputs.apple_runner != 'github'");
  expect(routing.env.PRIVATE_MACMINI).toContain("github.repository == 'dongdongbh/Mindwtr-native-ci'");
  const guard = steps.find((step) => step.name === "Require a commit already merged into public main");
  expect(guard.run).toBe('git merge-base --is-ancestor "$SOURCE_SHA" origin/main');
  expect(steps.indexOf(guard)).toBeLessThan(steps.indexOf(routing));
  expect(workflow.jobs["ios-native"].needs).toBe("changes");
  expect(workflow.jobs["ios-native"].if).toContain("needs.changes.outputs.macmini != 'true'");
  expect(workflow.jobs["ios-macmini"].if).toContain("needs.changes.outputs.macmini == 'true'");
  expect(workflow.jobs["ios-macmini"]["runs-on"]).toBe("ubuntu-latest");
});
