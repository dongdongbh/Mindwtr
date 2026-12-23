# Native Android release candidates

This page explains how the release workflows build Android while the native Kotlin app is in release candidate (RC) testing. The plan and its rules live in [Native mobile migration](native-mobile-migration.md). This page covers the workflow details.

## Which client each workflow builds

- **Every release workflow builds only the native app.** `release-rc.yml`, `release.yml`, `release-android.yml`, `release-android-foss.yml` and `release-ios-appstore.yml` have no client choice. The React Native (RN) release jobs are gone.
- **A tag below 1.4.0 stops in the `validate` job** of `release.yml` and `release-rc.yml`, before any build. So the workflows on `main` can no longer rebuild a 1.3.x tag.
- **A native stable release goes to** Play production, the GitHub release, the App Store review and the `external_testing` TestFlight group. RC tags go to Play internal and beta, the GitHub prerelease and TestFlight.

A native RC makes three files:

| File | Gradle task | ABIs | Signing key | Where it goes |
| --- | --- | --- | --- | --- |
| `mindwtr-<version>.aab` | `:app:bundlePlayRelease` | arm64-v8a, armeabi-v7a | Play upload key | Play internal and beta |
| `mindwtr-<version>.apk` | `:app:assemblePlayRelease` | arm64-v8a, armeabi-v7a | Play upload key | GitHub prerelease |
| `mindwtr-<version>-foss.apk` | `:app:assembleFossRelease`, through `apps/android-native/scripts/build-foss-apk.sh` | arm64-v8a | Maintainer release key, applied by `apksigner` after the unsigned build | GitHub prerelease |

An ABI (application binary interface) is a processor type that a native library is built for. The sets match what RN ships today.

`scripts/ci/build-android-native-release.sh <aab|apk|foss> <output-dir>` builds and checks each file. It first checks that `RELEASE_VERSION` (the tag without `v`) and `RELEASE_VERSION_CODE` equal the committed native version (see **Version source** below). For the AAB and the APK, it runs Gradle in `apps/android-native/android` with the signing key. For FOSS, it runs the FOSS entry point (see **FOSS build** below) and then signs the unsigned APK with `apksigner`. Then it checks:

- the signer certificate SHA-256 equals `EXPECTED_SIGNER_SHA256` (the workflow sets the known Play upload or maintainer certificate; in a fork, the FOSS workflow reads it from the repository variable `FOSS_EXPECTED_SIGNER_SHA256`, and the build stops if it is not set);
- the APK package name, versionCode, and versionName (with `aapt2 dump badging`);
- 16 KB alignment of the 64-bit native libraries;
- for FOSS, that no Google Play library class is in the APK.

The release build runs R8. R8 shrinks the code and removes unused resources. In the Play build (the AAB and the GitHub APK), R8 also renames classes and methods to short names (obfuscation). The FOSS build keeps the original names: only the FOSS flavor adds `apps/android-native/android/app/proguard-foss.pro`, which holds `-dontobfuscate`. We promised IzzyOnDroid this in #682. For each APK, the script also writes R8's mapping file next to it, compressed with gzip: `mindwtr-<version>-mapping.txt.gz` and `mindwtr-<version>-foss-mapping.txt.gz`. The mapping file lists the original name of each renamed class and method, and the original line numbers of code that R8 moved. These files are public release assets. The AAB carries its own mapping, and Play reads it from there.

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

- **Gradle reads only this file** for the release versionCode and versionName.
- **`scripts/bump-version.sh` writes it** for every version at 1.4.0 or later. It sets versionName to the tag without `v` (for example `1.4.0-rc.2`). It sets versionCode to the larger of (committed code + 1) and the policy minimum below. So two bumps in a row always go up, even without Play data.
- **CI uses the committed value.** It never computes or overrides the code. A requested `version_code` must equal the committed code.
- **F-Droid reads it** for automatic updates: `UpdateCheckData: apps/android-native/version.properties|versionCode=(\d+)|.|versionName=([\d.]+)`.

We chose a properties file because one line per key is easy to read for Gradle (`java.util.Properties`), bash (`sed`), Node and F-Droid's one-line regex.

## Version codes

`scripts/ci/android-version-code-policy.js` holds every Android versionCode rule.

- **The release code** is the committed code in `apps/android-native/version.properties`. The policy checks that it is at least one above the highest code on Google Play. That highest code is the largest of: every code in every release on every track (whatever the release name), the `maxVersionCode` that `google-play-edit.py max-version-code` reports, and `PLAY_MAX_VERSION_CODE`. When the committed code is lower, the workflow fails and names the lowest allowed code. With `WRITE_NATIVE_VERSION_NAME`, the policy writes the next native version instead; `scripts/bump-version.sh` uses this.
- **The RN code in `apps/mobile/app.json` plays no part.** `bump-version.sh` no longer changes it.
- **One code per release.** The Play AAB, the GitHub APK, and the FOSS APK of one release share the code.

Example: production holds 1.4.0 at 179 (also copied to beta and internal by `promote-play-testing.yml`), so the next native code is 180.

`max-version-code` reads only the track releases. A bundle uploaded to Play but never assigned to a track is not counted.

An RC dispatch with `run_play_testing` off cannot read the codes from Play. It uses the committed code as is. `android_version_code` is optional; when you give it, it must equal the committed code.

The release planner (`scripts/ci/android-play-release-plan.py`) refuses any version below 1.4.0, on every track. It names every testing-track release `<version> native testing`.

`scripts/bump-version.sh` with `ANDROID_REMOTE_MAX_VERSION_CODE` passes that number as `PLAY_MAX_VERSION_CODE`. So for 1.4.1, passing the production code 179 gives 180.

## Secrets

| Secret | Used for |
| --- | --- |
| `ANDROID_UPLOAD_KEYSTORE_BASE64` | Play upload keystore, base64 |
| `ANDROID_UPLOAD_KEY_ALIAS` | its key alias |
| `ANDROID_UPLOAD_STORE_PASSWORD` | its keystore password |
| `ANDROID_UPLOAD_KEY_PASSWORD` | its key password |
| `ANDROID_RELEASE_KEYSTORE_BASE64`, `ANDROID_RELEASE_KEY_ALIAS`, `ANDROID_RELEASE_STORE_PASSWORD`, `ANDROID_RELEASE_KEY_PASSWORD` | maintainer FOSS key, the same secrets the RN FOSS build used |

The `validate` jobs of `release-rc.yml` and `release.yml` check all eight secrets. When one is missing, the RC stops before any platform builds or publishes.

The upload keystore lives only in these secrets and in the maintainer's own backup. GitHub cannot read a secret back. To restore the secrets from the backup:

1. Check the certificate: `keytool -list -v -keystore <file>.jks` must show SHA256 `09:90:2A:7F:33:AE:C0:74:A1:FA:56:42:EF:36:0F:34:9D:AE:6E:8B:67:38:7D:36:B5:23:F9:66:A3:22:0E:F8`.
2. Run `base64 -w0 <file>.jks | gh secret set ANDROID_UPLOAD_KEYSTORE_BASE64`.
3. Run `gh secret set` for `ANDROID_UPLOAD_KEY_ALIAS`, `ANDROID_UPLOAD_STORE_PASSWORD`, and `ANDROID_UPLOAD_KEY_PASSWORD`.

If the key is lost, request an upload key reset on the App integrity page in Play Console. Google re-signs every Play install with its own app signing key, so a new upload key keeps Play updates working. The GitHub `mindwtr-<version>.apk` is signed with the upload key itself, so a new key means users of that APK must uninstall it before they can update.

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

**The build-tools lock overrides three transitive packages.** `uuid` is 14.0.0, the same override as the root and mobile. `plist` is 5.0.1, the first release without GHSA-rwwr-mcmf-whxp; only `xcode` loads it, through `simple-plist`, and the Android build never does. `glob` is 13.0.6. `@expo/config-plugins` 54 needs `glob ^13`, and no 13.x release is free of the glob advisories. 13.0.6 is the version the mobile lock already uses, so the `android-native` profile in `scripts/ci/validate-npm-audit.js` accepts the same reviewed glob and minimatch advisories. These tools run only at build time and do not ship in the APK.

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

## Read an obfuscated stack trace

R8 renames classes and methods in the Play build. A crash in logcat then shows names such as `a.b.c(SourceFile:12)`. Play Console shows readable crash reports, because Play reads the mapping from the AAB. For a GitHub Play APK, download the mapping file of the same version from the GitHub release, then run:

```sh
gunzip mindwtr-<version>-mapping.txt.gz
$ANDROID_HOME/cmdline-tools/latest/bin/retrace mindwtr-<version>-mapping.txt trace.txt
```

A FOSS stack trace shows the original class and method names. R8 still inlines small methods into their callers, so a FOSS trace can lack the inlined frames and show changed line numbers. Run `retrace` with `mindwtr-<version>-foss-mapping.txt` to get them back. IzzyOnDroid ships the GitHub FOSS APK only when its own rebuild matches it byte for byte, so the FOSS mapping file fits the IzzyOnDroid APK. F-Droid builds and signs its own APK. The FOSS mapping file fits that APK only when F-Droid's build matches ours.

The Diagnostics log has no stack traces. Its `error=` fields hold exception class names. `apps/android-native/android/app/proguard-rules.pro` keeps the names of exception classes, so these fields stay readable without a mapping file.

The FOSS build keeps class names, so the dex scan in `verify_foss_no_google_services.py` sees every Google Play library class by its real name. The Gradle task `checkFossDependencies` also checks the FOSS dependency list.

## Update checks in a native RC

A native RC build sets `releaseCandidateUpdates` in its About app info when its release version contains `-rc.`. Its GitHub update check then reads the release list, not `releases/latest`. It offers only a newer RC prerelease (for example `1.4.0-rc.2` over `1.4.0-rc.1`). It never offers a stable release, because a stable release is RN until native goes stable, and an RN APK has a lower versionCode and cannot install over the RC. The same rule applies when the Play check fails and the app falls back to GitHub. A Play install still asks Play, which offers only higher versionCodes.

**When native goes stable, change this rule** so that the RC line also offers native stable releases.

## Play Console declarations

We compared the merged manifest of the native Play build (`1.4.0-rc.1`, local build) with the RN `mindwtr-1.3.8.apk` from the GitHub release. The GitHub APK and the Play AAB share one manifest in both apps. We used `aapt2 dump permissions` and `aapt2 dump xmltree`.

- **New permission:** `com.google.android.finsky.permission.BIND_GET_INSTALL_REFERRER_SERVICE`. It is a normal permission that the Play Install Referrer library adds. It needs no Play Console declaration. The FOSS APK does not have it.
- **No other permission changes.** Both builds request the same 16 other permissions, including `SCHEDULE_EXACT_ALARM`, `READ_CALENDAR`, `WRITE_CALENDAR`, `RECORD_AUDIO`, `POST_NOTIFICATIONS`, and `FOREGROUND_SERVICE`. Their existing declarations stay valid.
- **No new foreground service types.** The native app declares no `foregroundServiceType`. RN declares `mediaPlayback` (`expo.modules.audio.service.AudioControlsService`) and `microphone` (`expo.modules.audio.service.AudioRecordingService`). Nothing new needs a declaration. The existing foreground service declaration in Play Console describes features the native app does not use; update it when native goes stable.
- **Target SDK:** 36 in both.
