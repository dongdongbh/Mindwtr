#!/usr/bin/env bash
set -euo pipefail

mode="${1:-full}"
case "$mode" in
  full|--build-only) ;;
  --shard)
    [[ "${2:-}" =~ ^([0-9]+)/([1-9][0-9]*)$ ]] && (( BASH_REMATCH[1] < BASH_REMATCH[2] )) || {
      echo "validate.sh: --shard needs INDEX/COUNT with INDEX < COUNT" >&2
      exit 2
    }
    shard_index="${BASH_REMATCH[1]}"
    shard_count="${BASH_REMATCH[2]}"
    ;;
  *) echo "usage: validate.sh [--build-only | --shard INDEX/COUNT]" >&2; exit 2 ;;
esac

repo="$(cd "$(dirname "$0")/../../.." && pwd)"
app="$repo/apps/ios-native"
build="${MINDWTR_SWIFTUI_BUILD:-$app/.build}"
export TMPDIR="$build/tmp"
mkdir -p "$TMPDIR"
cd "$repo"
node apps/ios-native/scripts/build-bundle.mjs
node apps/ios-native/scripts/build-bundle.mjs --crypto-test
node apps/ios-native/scripts/build-bundle.mjs --attachment-upload-test
node apps/ios-native/scripts/check-task-date-codec.mjs
node apps/ios-native/scripts/check-upnote-link.mjs
module_cache="${MINDWTR_NATIVE_CACHE:-$build}/modules"
swiftc -module-cache-path "$module_cache" -parse-as-library "$app/App/NativeCalendarEventEditor.swift" \
  "$app/Tests/AppLifecycle/CalendarEventEditorLifetimeChecks.swift" \
  -o "$build/calendar-editor-lifetime-check"
"$build/calendar-editor-lifetime-check"
python3 apps/ios-native/scripts/check-project-download-fixture.test.py
python3 apps/mobile/modules/whisper-engine/scripts/prepare_vendor.py "$repo/node_modules/whisper.rn"
export MINDWTR_CORE_BUNDLE="$app/Resources/core-host.js"
export MINDWTR_CRYPTO_TEST_BUNDLE="$app/.build/crypto-test-host.js"
export MINDWTR_ATTACHMENT_UPLOAD_TEST_BUNDLE="$app/.build/attachment-upload-test-host.js"
export TZ=America/New_York
export MINDWTR_FILE_SYNC_APP_BINDING_EVIDENCE_ROOT="${MINDWTR_FILE_SYNC_APP_BINDING_EVIDENCE_ROOT:-$build/file-sync-binding-evidence}"
mkdir -p "$MINDWTR_FILE_SYNC_APP_BINDING_EVIDENCE_ROOT"

swift_package=(--package-path "$app" --scratch-path "$build" --jobs 2)
run_swift_test() {
  if command -v stdbuf >/dev/null 2>&1; then
    stdbuf -oL -eL swift test "$@"
  else
    swift test "$@"
  fi
}
xcode_build() {
  xcodebuild -project "$app/MindwtrNative.xcodeproj" -scheme MindwtrNative \
    -configuration Debug -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' \
    -derivedDataPath "$build/DerivedData" -jobs 2 CODE_SIGNING_ALLOWED=NO "$@"
}

case "$mode" in
  full)
    run_swift_test "${swift_package[@]}"
    xcode_build build
    ;;
  --build-only)
    xcode_build ARCHS=arm64 build-for-testing
    products="$build/DerivedData/Build/Products"
    for bundle in Debug-iphonesimulator/MindwtrNative.app Debug-iphonesimulator/MindwtrWidgets.appex \
      Debug-iphonesimulator/ShareExtension.appex Debug-watchsimulator/MindwtrWatch.app Debug-watchsimulator/MindwtrWatchWidgets.appex; do
      [ -d "$products/$bundle" ] || { echo "validate.sh: $bundle was not built" >&2; exit 1; }
    done
    ;;
  --shard)
    swift build --build-tests "${swift_package[@]}"
    tests="$(swift test list --skip-build "${swift_package[@]}" | grep '^MindwtrNativeCoreTests\.' | sort \
      | awk -v shard="$shard_index" -v count="$shard_count" '(NR - 1) % count == shard' | sed 's/\./\\./g' | paste -sd '|' -)"
    [ -n "$tests" ] || { echo "validate.sh: shard $shard_index/$shard_count has no tests" >&2; exit 1; }
    echo "Shard $shard_index/$shard_count runs $(tr '|' '\n' <<< "$tests" | wc -l | tr -d ' ') tests"
    log="$TMPDIR/shard-$shard_index.log"
    if run_swift_test --skip-build "${swift_package[@]}" --filter "^($tests)\$" 2>&1 | tee "$log"; then exit 0; fi
    failed="$(sed -nE "s/^.*Test Case '-\[(MindwtrNativeCoreTests)\.([A-Za-z0-9_]+) ([A-Za-z0-9_]+)\]' failed.*$/\1.\2\/\3/p" "$log" | sort -u)"
    [ -n "$failed" ] || { echo "validate.sh: shard $shard_index/$shard_count failed with no failing test case" >&2; exit 1; }
    echo "Retrying $(wc -l <<< "$failed" | tr -d ' ') failed tests once"
    if run_swift_test --skip-build "${swift_package[@]}" --filter "^($(sed 's/\./\\./g' <<< "$failed" | paste -sd '|' -))\$"; then
      while read -r name; do echo "::warning title=Flaky iOS unit test::$name failed, then passed on retry"; done <<< "$failed"
      exit 0
    fi
    exit 1
    ;;
esac
