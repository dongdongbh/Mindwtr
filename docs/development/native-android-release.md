# Native Android release candidates

This page explains how the release workflows build Android while the native Kotlin app is in release candidate (RC) testing. The plan and its rules live in [Native mobile migration](native-mobile-migration.md). This page covers the workflow details.

## Which client each workflow builds

- **RC tags (`release-rc.yml`) always build the native app.** The workflow passes `android_client: native` to `release-android.yml` and `release-android-foss.yml`.
- **Stable tags (`release.yml`) build the native app from 1.4.0.** The `validate` job sets `mobile_client` from the tag version with `scripts/ci/rn-release-allowed.sh`: `native` for 1.4.0 and later, `rn` for 1.3.x. It passes that value as `android_client` to `release-android.yml` and `release-android-foss.yml`, and as `ios_client` to `release-ios-appstore.yml`. No input can override it. A native stable release goes to Play production, the GitHub release, the App Store review and the `external_testing` TestFlight group.
- **A manual run of `release-android.yml` or `release-android-foss.yml` builds native by default.** The dispatch form has an `android_client` choice. Pick `rn` only for a 1.3.x build.

A native RC makes three files:

| File | Gradle task | ABIs | Signing key | Where it goes |
| --- | --- | --- | --- | --- |
| `mindwtr-<version>.aab` | `:app:bundlePlayRelease` | arm64-v8a, armeabi-v7a | EAS upload key | Play internal and beta |
| `mindwtr-<version>.apk` | `:app:assemblePlayRelease` | arm64-v8a, armeabi-v7a | EAS upload key | GitHub prerelease |
| `mindwtr-<version>-foss.apk` | `:app:assembleFossRelease`, through `apps/android-native/scripts/build-foss-apk.sh` | arm64-v8a | Maintainer release key, applied by `apksigner` after the unsigned build | GitHub prerelease |

An ABI (application binary interface) is a processor type that a native library is built for. The sets match what RN ships today.

`scripts/ci/build-android-native-release.sh <aab|apk|foss> <output-dir>` builds and checks each file. It first checks that `RELEASE_VERSION` (the tag without `v`) and `RELEASE_VERSION_CODE` equal the committed native version (see **Version source** below). For the AAB and the APK, it runs Gradle in `apps/android-native/android` with the signing key. For FOSS, it runs the FOSS entry point (see **FOSS build** below) and then signs the unsigned APK with `apksigner`. Then it checks:

- the signer certificate SHA-256 equals `EXPECTED_SIGNER_SHA256` (the workflow sets the known EAS or maintainer certificate);
- the APK package name, versionCode, and versionName (with `aapt2 dump badging`);
- 16 KB alignment of the 64-bit native libraries;
- for FOSS, that no Google Play library class is in the APK.

The Play AAB and the GitHub APK need different diagnostic heartbeat channels. So the workflow runs Gradle twice in one job. The second run reuses the first run's compiled outputs.

## Gradle inputs

The release build type reads these values. Each has a safe local default.

| Input | Kind | Default |
| --- | --- | --- |
| `versionCode`, `versionName` | `apps/android-native/version.properties` | committed; there is no override |
| `mindwtr.abis` | Gradle property, comma list | every ABI |
| `MINDWTR_RELEASE_KEYSTORE`, `MINDWTR_RELEASE_STORE_PASSWORD`, `MINDWTR_RELEASE_KEY_ALIAS`, `MINDWTR_RELEASE_KEY_PASSWORD` | environment | unset: the release build is unsigned |

The native versionName is the full release version, for example `1.4.0-rc.1` or `1.4.0`. The About screen keeps `RN_VERSION` (`1.4.0`) and `RN_RELEASE_VERSION` (the tag). The package name and the launcher name still come from `apps/mobile/app.json`.

## Version source

`apps/android-native/version.properties` holds the native versionName and versionCode:

```properties
versionName=1.4.0-rc.1
versionCode=177
```

- **Gradle reads only this file** for the release versionCode and versionName. `apps/mobile/app.json` keeps the RN code.
- **`scripts/bump-version.sh` writes it** for every version at 1.4.0 or later. It sets versionName to the tag without `v` (for example `1.4.0-rc.2`). It sets versionCode to the larger of (committed code + 1) and the policy minimum below. So two bumps in a row always go up, even without Play data.
- **CI uses the committed value.** It never computes or overrides the code. A requested `version_code` must equal the committed code.
- **F-Droid reads it** for automatic updates: `UpdateCheckData: apps/android-native/version.properties|versionCode=(\d+)|.|versionName=([\d.]+)`.

We chose a properties file because one line per key is easy to read for Gradle (`java.util.Properties`), bash (`sed`), Node and F-Droid's one-line regex.

## Version codes

`scripts/ci/android-version-code-policy.js` holds every Android versionCode rule. `ANDROID_CLIENT` selects the rule. `NATIVE_RC_LEAD` (15) is defined only in that file.

- **Native:** the committed code in `apps/android-native/version.properties`. The policy checks that it is at least the larger of (highest RN code + 15) and (highest code on any Play track + 1). The highest RN code also counts the tracked `app.json` code. When the committed code is lower, the workflow fails and names the lowest allowed code. With `WRITE_NATIVE_VERSION_NAME`, the policy writes the next native version instead; `scripts/bump-version.sh` uses this.
- **RN stable:** the tracked `app.json` code. It must be above every RN code on Play and below the newest native RC code on Play. When it would reach the RC code, the workflow fails and asks for a new native RC first. Play gives a tester the highest code they are eligible for, so this keeps RC testers on native.
- **One code per release.** The Play AAB, the GitHub APK, and the FOSS APK of one release share the code.

The policy reads the Play track releases from `google-play-edit.py max-version-code`. It sorts each release like this:

1. A release on `production` named with a bare version of 1.4.0 or later (for example `1.4.0`) is native. Any other release on `production` is RN. So after 1.4.0, the next native code is one above production. Once a native release is on production, the policy refuses every RN build that would go to Play.
2. A release named `<version> native testing` on a testing track is a native RC. Only native RC publication uses this name.
3. A release with a name the RN workflows have used is RN: a bare `<version>`, `<version> testing` (any version, for example `1.3.9-beta.1 testing`), `<version> stable <track>`, `<version> release candidate`, `<version> internal diagnostic <n>`, and `<version> (internal)`.
4. Any other release is ignored when all its codes are at or below the highest production code. A release with no name and no codes is ignored too.
5. Any other release above production stops the workflow. The policy never guesses whether it is native. Rename or replace that release in Play Console.

An RC dispatch with `run_play_testing` off cannot read the codes from Play. It uses the committed code and checks only the RN lead. `android_version_code` is optional; when you give it, it must equal the committed code.

**After v1.3.9, RN stable releases publish to Play production only.** v1.3.9 is the final RN release shared with open and internal testing. Native testing begins at v1.4.0. Replacing those native RCs with a later RN stable release would remove the native RC from every track, and the policy could no longer see its code. The release planner rejects RN testing versions above 1.3.9 and native testing versions below 1.4.0.

`scripts/bump-version.sh` with `ANDROID_REMOTE_MAX_VERSION_CODE` uses that number in two ways. For a 1.3.x bump, it is an RN code: `app.json` goes above it. For a 1.4.0 or later bump, it is the highest code on any Play track (`PLAY_MAX_VERSION_CODE`), with no 15-code lead, and `app.json` only goes up by one. So for 1.4.0, passing the production code 161 or the rc.2 code 178 both give 179.

## Secrets

| Secret | Used for |
| --- | --- |
| `ANDROID_UPLOAD_KEYSTORE_BASE64` | EAS upload keystore, base64 |
| `ANDROID_UPLOAD_KEY_ALIAS` | its key alias |
| `ANDROID_UPLOAD_STORE_PASSWORD` | its keystore password |
| `ANDROID_UPLOAD_KEY_PASSWORD` | its key password |
| `ANDROID_RELEASE_KEYSTORE_BASE64`, `ANDROID_RELEASE_KEY_ALIAS`, `ANDROID_RELEASE_STORE_PASSWORD`, `ANDROID_RELEASE_KEY_PASSWORD` | maintainer FOSS key, the same secrets the RN FOSS build uses |

The `validate` job of `release-rc.yml` checks all eight secrets. When one is missing, the RC stops before any platform builds or publishes.

`eas-cli` 21.5.0 cannot download the keystore without prompts. Export it once by hand:

1. Run `tools/eas-cli/node_modules/.bin/eas credentials -p android` in `apps/mobile`.
2. Choose the `production` build profile.
3. Choose **Keystore: Manage everything needed to build your project**, then **Download existing keystore**.
4. Note the keystore password, key alias, and key password that it prints. It saves a `.jks` file in the current folder.
5. Check the certificate: `keytool -list -v -keystore <file>.jks` must show SHA256 `09:90:2A:7F:33:AE:C0:74:A1:FA:56:42:EF:36:0F:34:9D:AE:6E:8B:67:38:7D:36:B5:23:F9:66:A3:22:0E:F8`.
6. Run `base64 -w0 <file>.jks | gh secret set ANDROID_UPLOAD_KEYSTORE_BASE64`.
7. Run `gh secret set` for `ANDROID_UPLOAD_KEY_ALIAS`, `ANDROID_UPLOAD_STORE_PASSWORD`, and `ANDROID_UPLOAD_KEY_PASSWORD`.
8. Delete the `.jks` file.

## FOSS build (F-Droid and IzzyOnDroid)

`apps/android-native/scripts/build-foss-apk.sh` is the one FOSS entry point. CI, IzzyOnDroid and F-Droid all call it from a clean checkout of the tag. It writes the unsigned APK to `apps/android-native/android/app/build/outputs/apk/foss/release/app-foss-release-unsigned.apk`.

It needs JDK 17, the Android SDK (platform 36, build-tools 36, CMake 3.22.1), NDK r27b (27.1.12297006), Node.js with npm, and a host C compiler as `cc` on `PATH`. It needs no Bun and no EAS.

The script does this:

1. **It refuses a `node_modules` from another install** at the repository root. Bun's tree would give the build other inputs than the committed npm lock.
2. **It runs `npm ci`** in `apps/android-native/build-tools`. That `package.json` pins esbuild, TypeScript, xml2js, `@expo/config-plugins` and every `packages/core` dependency at the versions `bun.lock` resolves. `scripts/ci/android-native-foss-build.test.js` fails when they drift. Set `SKIP_NPM_CI=1` when the same `npm ci` already ran (F-Droid runs it in `prebuild`, so its scanner sees the packages).
3. **It links that tree** as the root `node_modules`, and links `@mindwtr/core` to `packages/core`, the same layout Bun makes.
4. **It fixes every value baked into the APK.** It clears the signing, analytics, Dropbox and Gmail environment variables, and sets `FEEDBACK_ENDPOINT_URL=https://feedback.mindwtr.app` and `DONATION_PROMPT_ENABLED=true`. A CI variable can no longer change the FOSS APK. It also sets `LC_ALL=C.UTF-8`. Without a UTF-8 locale, as in the IzzyOnDroid rebuilder container, Gradle cannot read the non-ASCII test fixture names under `packages/core/src` and `:app:buildCoreBundle` fails.
5. **It runs Gradle** `:app:assembleFossRelease` with `-Pmindwtr.abis=arm64-v8a`. It uses `./gradlew`, or `gradle` on `PATH` when `gradle/wrapper/gradle-wrapper.jar` is missing (F-Droid's scanner deletes it).

The core bundle and the generated widget and shortcut files are byte-identical between this npm tree and Bun's tree, and between Node 22 and Node 24. The bytecode is identical whether `cc` is gcc or clang.

**CI signs with `apksigner sign --alignment-preserved`.** Without that flag, apksigner realigns the APK. Then IzzyOnDroid cannot copy our signature onto its unsigned rebuild with `apksigcopier`, and the reproducibility check fails.

**The build-tools lock overrides two transitive packages.** `uuid` is 14.0.0, the same override as the root and mobile. `glob` is 13.0.6. `@expo/config-plugins` 54 needs `glob ^13`, and no 13.x release is free of the glob advisories. 13.0.6 is the version the mobile and EAS locks already use, so the `android-native` profile in `scripts/ci/validate-npm-audit.js` accepts the same reviewed glob and minimatch advisories. These tools run only at build time and do not ship in the APK.

The React Native Android build (`apps/mobile/scripts/android_build.sh`) refuses version 1.4.0 and later. So an old store recipe fails loudly instead of shipping a React Native 1.4.x.

## Build a release locally

Use a throwaway keystore. Never use a real key on a workstation. Set `RELEASE_VERSION` and `RELEASE_VERSION_CODE` to the values in `apps/android-native/version.properties`.

```sh
RELEASE_VERSION=1.4.0-rc.1 RELEASE_VERSION_CODE=177 \
  EXPECTED_SIGNER_SHA256=<throwaway certificate SHA-256> \
  SIGNING_KEYSTORE_BASE64="$(base64 -w0 throwaway.jks)" SIGNING_KEY_ALIAS=<alias> \
  SIGNING_STORE_PASSWORD=<password> SIGNING_KEY_PASSWORD=<password> \
  bash scripts/ci/build-android-native-release.sh apk out
```

For the FOSS APK alone, run `bash apps/android-native/scripts/build-foss-apk.sh` in a clean clone.

## Update checks in a native RC

A native RC build sets `releaseCandidateUpdates` in its About app info when its release version contains `-rc.`. Its GitHub update check then reads the release list, not `releases/latest`. It offers only a newer RC prerelease (for example `1.4.0-rc.2` over `1.4.0-rc.1`). It never offers a stable release, because a stable release is RN until native goes stable, and an RN APK has a lower versionCode and cannot install over the RC. The same rule applies when the Play check fails and the app falls back to GitHub. A Play install still asks Play, which offers only higher versionCodes.

**When native goes stable, change this rule** so that the RC line also offers native stable releases.

## Play Console declarations

We compared the merged manifest of the native Play build (`1.4.0-rc.1`, local build) with the RN `mindwtr-1.3.8.apk` from the GitHub release. The GitHub APK and the Play AAB share one manifest in both apps. We used `aapt2 dump permissions` and `aapt2 dump xmltree`.

- **New permission:** `com.google.android.finsky.permission.BIND_GET_INSTALL_REFERRER_SERVICE`. It is a normal permission that the Play Install Referrer library adds. It needs no Play Console declaration. The FOSS APK does not have it.
- **No other permission changes.** Both builds request the same 16 other permissions, including `SCHEDULE_EXACT_ALARM`, `READ_CALENDAR`, `WRITE_CALENDAR`, `RECORD_AUDIO`, `POST_NOTIFICATIONS`, and `FOREGROUND_SERVICE`. Their existing declarations stay valid.
- **No new foreground service types.** The native app declares no `foregroundServiceType`. RN declares `mediaPlayback` (`expo.modules.audio.service.AudioControlsService`) and `microphone` (`expo.modules.audio.service.AudioRecordingService`). Nothing new needs a declaration. The existing foreground service declaration in Play Console describes features the native app does not use; update it when native goes stable.
- **Target SDK:** 36 in both.
