#!/usr/bin/env bash

api_get() {
  local out_file="$1"
  shift

  local prefix="${ASC_API_TMP_PREFIX:-asc-api}"
  local attempts="${ASC_API_ATTEMPTS:-3}"
  local delay="${ASC_API_RETRY_DELAY_SECONDS:-5}"
  local attempt tmp_body http_code preview

  for ((attempt = 1; attempt <= attempts; attempt++)); do
    tmp_body="${RUNNER_TEMP}/${prefix}-$(date +%s)-$RANDOM.json"
    http_code="$(curl -sS -w '%{http_code}' -o "$tmp_body" "$@" || true)"
    if [ "${http_code}" -ge 200 ] && [ "${http_code}" -lt 300 ]; then
      mv "$tmp_body" "$out_file"
      return 0
    fi

    preview="$(tr '\n' ' ' < "$tmp_body" 2>/dev/null | head -c 240)"
    rm -f "$tmp_body"
    echo "::warning::App Store Connect API request failed (HTTP ${http_code}, attempt ${attempt} of ${attempts}): ${preview}"
    if [ "${http_code}" -ne 0 ] && [ "${http_code}" -lt 500 ]; then
      return 1
    fi
    if [ "${attempt}" -lt "${attempts}" ]; then
      sleep "$((delay * attempt))"
    fi
  done
  return 1
}
