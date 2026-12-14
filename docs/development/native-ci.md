# Native mobile CI

This page says which checks run for the native iOS app (`apps/ios-native`) and the native Android app (`apps/android-native`), and when. All CI jobs run on GitHub-hosted runners. iOS jobs use the hosted `xcode-27` image.

## On every push and pull request

`Native Platform CI` (`.github/workflows/native-platform-ci.yml`) filters by changed paths.

| Job | What it checks | Typical time |
| --- | --- | --- |
| `android-client` | Native host typecheck, core bundle, boot gates, Debug Play build, variant identity, JNI symbols, JVM unit tests (Play, FOSS, widget), and the NewApi lint gate | about 14 min before the lint gate |
| `ios-client` | `apps/ios-native/scripts/validate.sh --build-only`: core bundles, Swift-only helper checks, then `xcodebuild build-for-testing` (arm64) of the app, widgets, Share extension, Watch app, Watch widgets and the UI tests | about 38 min |
| `ios-modules` | Package tests of the `apps/mobile` Swift modules the native app links, plus widget and Watch receiver typechecks | not yet measured on a hosted runner |

`ci.yml` also runs the iOS and Android bundle tests (`test:native-bundle`) and `governance` on every push. Governance covers the diagnostics ledger, the iOS log allowlist, App Intents availability and the production identity checks.

The NewApi lint gate fails the push when code calls an Android API newer than `minSdk` 24 without a `Build.VERSION.SDK_INT` check. On Android 7 such a call throws `NoClassDefFoundError`, `NoSuchMethodError` or `NoSuchFieldError`. The gate runs `:app:lintPlayDebug` and `:app:lintFossDebug` with `-PnewApiGate`. This property makes lint check only `NewApi`, in the app and in its library modules (widget, whisper, quickjs-wrapper). Other lint findings never fail a push. Run the same command locally from `apps/android-native/android`:

```sh
./gradlew :app:lintPlayDebug :app:lintFossDebug -PnewApiGate
```

Lint reads only the Kotlin and Java code. It cannot see a guard in the JavaScript bundle, so put the `SDK_INT` check in Kotlin. For `java.util.Base64` use `kotlin.io.encoding.Base64`. For `java.time` use `java.util` calendars, as `HostCalendars.kt` does.

Every push or pull request that changes iOS code or the shared core runs the full Swift unit suite (about 3,950 tests) in its own workflow, `iOS Unit Tests` (`.github/workflows/ios-unit.yml`). Hosted Mac runners are scarce, so a newer push cancels an older unit run on the same branch, and the other native jobs never wait behind it. It splits the suite by test across 5 hosted runners with `validate.sh --shard I/5`. A shard retries its failed tests once. A test that passes on the retry shows a "Flaky iOS unit test" warning on the run; a test that fails twice fails the job.

## Nightly

`Native Nightly` (`.github/workflows/native-nightly.yml`) runs at 06:00 UTC when `main` has a commit from the last 24 hours. Start it by hand with `gh workflow run native-nightly.yml`.

| Job | What it checks |
| --- | --- |
| `ios-archive` | An unsigned Release archive of the app; the archive must hold 5 bundles. The step summary records the archive time |
| `android-play-release` | Unsigned Play AAB and APK, with the 16 KB native library alignment check |
| `android-foss-release` | `build-foss-apk.sh` on a clean checkout with no locale set, as F-Droid and IzzyOnDroid rebuild it, then the 16 KB and no-Google-services checks |
| `android-lint` | `:app:lintPlayDebug` as a report. It never fails the night. The step summary counts findings |

## Manual, on devices

- The XCUITest suite (about 1,380 tests) runs once per TestFlight build or release candidate, sharded across simulators on the Mac minis. It needs seeded simulator libraries and local fixture servers.
- Android device checks run on the test phone with `apps/android-native/scripts/run-device-batch.mjs`.
- Performance budgets and live iCloud and Dropbox sync are checked on devices.

## Run the iOS checks on a Mac

From the repository root, with JavaScript dependencies installed:

```sh
bash apps/ios-native/scripts/validate.sh                # full Swift suite and simulator build
bash apps/ios-native/scripts/validate.sh --build-only   # what ios-client runs
bash apps/ios-native/scripts/validate.sh --shard 0/5    # one nightly shard
```

## History

Until 2026-12, pushes to `main` sent iOS validation to a self-hosted Mac mini through the private `Mindwtr-native-ci` repository. That path built the frozen React Native app. It was retired with the React Native CI, because the Mac mini runner did not take the Mac job lock and allowed the internal disk to fall to 12 GiB free.
