#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.."
pinned="$(tr -d '[:space:]' < .bun-version)"

compare_with_pinned() {
  local program="$1"
  local running
  running="$("$program" --version)"
  if [ "$running" = "$pinned" ]; then
    return 0
  fi
  if [ "${running%.*}" = "${pinned%.*}" ]; then
    echo "Warning: Bun $running runs these checks, .bun-version says $pinned ($program)" >&2
    return 0
  fi
  {
    echo "Wrong Bun: version $running runs these checks, .bun-version says $pinned"
    echo "Program: $program"
    echo "Fix: install Bun $pinned (curl -fsSL https://bun.sh/install | bash -s bun-v$pinned) and put its folder first in PATH"
  } >&2
  return 1
}

bun_in_path="$(command -v bun)"
compare_with_pinned "$bun_in_path"

starter="${npm_execpath:-}"
if [ "$(basename "$starter")" = "bun" ] && [ ! "$starter" -ef "$bun_in_path" ]; then
  compare_with_pinned "$starter"
fi
