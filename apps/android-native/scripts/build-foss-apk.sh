#!/usr/bin/env bash
set -euo pipefail

app="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
repo="$(cd "${app}/../.." && pwd)"
tools_link="apps/android-native/build-tools/node_modules"

if [[ -e "${repo}/node_modules" || -L "${repo}/node_modules" ]] && [[ "$(readlink "${repo}/node_modules" || true)" != "${tools_link}" ]]; then
  echo "build-foss-apk: ${repo}/node_modules already exists and is not ${tools_link}." >&2
  echo "Run this from a clean checkout, so the build uses only apps/android-native/build-tools/package-lock.json." >&2
  exit 1
fi

if [[ "${SKIP_NPM_CI:-0}" != "1" ]]; then
  npm ci --prefix "${app}/build-tools" --ignore-scripts --no-audit --no-fund
fi
ln -sfn "${tools_link}" "${repo}/node_modules"
mkdir -p "${app}/build-tools/node_modules/@mindwtr"
ln -sfn ../../../../../packages/core "${app}/build-tools/node_modules/@mindwtr/core"

unset MINDWTR_RELEASE_KEYSTORE MINDWTR_RELEASE_STORE_PASSWORD MINDWTR_RELEASE_KEY_ALIAS MINDWTR_RELEASE_KEY_PASSWORD
unset ANALYTICS_HEARTBEAT_URL ANALYTICS_HEARTBEAT_CHANNEL ANALYTICS_HEARTBEAT_DISABLED ANALYTICS_RELEASE_VERSION
unset DROPBOX_APP_KEY MINDWTR_GMAIL_DEV_ENABLED MINDWTR_GMAIL_PRODUCTION_VERIFIED
export LC_ALL=C.UTF-8
export FEEDBACK_ENDPOINT_URL="https://feedback.mindwtr.app"
export DONATION_PROMPT_ENABLED="true"

cd "${app}/android"
gradle_command=(./gradlew)
if [[ ! -f gradle/wrapper/gradle-wrapper.jar ]]; then
  gradle_command=(gradle)
fi
apk="${app}/android/app/build/outputs/apk/foss/release/app-foss-release-unsigned.apk"
rm -f "${apk}"
"${gradle_command[@]}" --no-daemon -Pmindwtr.abis=arm64-v8a :app:assembleFossRelease

if [[ ! -s "${apk}" ]]; then
  echo "build-foss-apk: Gradle did not produce ${apk}" >&2
  exit 1
fi
echo "Built ${apk}"
