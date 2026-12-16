#!/usr/bin/env bash
set -euo pipefail

ICON_DIR="$(pwd)/apps/desktop/src-tauri/icons/macos"
MINIMUM_SYSTEM_VERSION="$(python3 -c 'import json; print(json.load(open("apps/desktop/src-tauri/tauri.conf.json"))["bundle"]["macOS"]["minimumSystemVersion"])')"
OUT_DIR="$(mktemp -d)"
trap 'rm -rf "$OUT_DIR"' EXIT

xcrun actool "$ICON_DIR/Mindwtr.icon" \
  --compile "$OUT_DIR" \
  --output-format human-readable-text --warnings --errors \
  --output-partial-info-plist "$OUT_DIR/partial.plist" \
  --app-icon Mindwtr --include-all-app-icons \
  --development-region en --target-device mac --platform macosx \
  --minimum-deployment-target "$MINIMUM_SYSTEM_VERSION"

cp "$OUT_DIR/Assets.car" "$ICON_DIR/Assets.car"
(cd "$ICON_DIR" && find Mindwtr.icon -type f ! -name .DS_Store | LC_ALL=C sort | xargs shasum -a 256) > "$ICON_DIR/Assets.car.sources.sha256"
