#!/usr/bin/env bash
set -euo pipefail

failures=0
MAX_PLAY_BYTES=$((8 * 1024 * 1024))

read_dimensions() {
  local path="$1"
  local info=""
  info="$(file -b "${path}" 2>/dev/null || true)"
  if [[ "${info}" =~ ([0-9]+)\ x\ ([0-9]+) ]]; then
    printf '%s %s\n' "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}"
    return 0
  fi
  return 1
}

read_file_size() {
  local path="$1"
  wc -c < "${path}" | tr -d '[:space:]'
}

record_failure() {
  local path="$1"
  local message="$2"
  echo "::error file=${path}::${message}" >&2
  failures=$((failures + 1))
}

image_files() {
  local dir="$1"
  if [ ! -d "${dir}" ]; then
    return
  fi
  find "${dir}" -mindepth 1 -maxdepth 1 -type f \
    \( -iname '*.png' -o -iname '*.jpg' -o -iname '*.jpeg' \) \
    | sort
}

validate_no_alpha() {
  local path="$1"
  local info=""
  info="$(file -b "${path}" 2>/dev/null || true)"
  if [[ "${info}" == *RGBA* ]] || [[ "${info}" == *gray+alpha* ]]; then
    record_failure "${path}" "Apple App Store images must not include an alpha channel; actual: ${info}."
  fi
}

validate_max_bytes() {
  local path="$1"
  local max_bytes="$2"
  local size=""
  size="$(read_file_size "${path}")"
  if [ "${size}" -gt "${max_bytes}" ]; then
    record_failure "${path}" "Image exceeds ${max_bytes} bytes; actual: ${size} bytes."
  fi
}

validate_exact() {
  local path="$1"
  shift
  local width=""
  local height=""
  if ! read -r width height < <(read_dimensions "${path}"); then
    record_failure "${path}" "Unable to read image dimensions."
    return
  fi
  local expected=""
  for expected in "$@"; do
    if [ "${width}x${height}" = "${expected}" ]; then
      return
    fi
  done
  record_failure "${path}" "Expected dimensions: $*; actual: ${width}x${height}."
}

validate_exact_dir() {
  local dir="$1"
  shift
  local file=""
  while IFS= read -r file; do
    validate_exact "${file}" "$@"
  done < <(image_files "${dir}")
}

validate_apple_exact_dir() {
  local dir="$1"
  shift
  local file=""
  while IFS= read -r file; do
    validate_exact "${file}" "$@"
    validate_no_alpha "${file}"
  done < <(image_files "${dir}")
}

validate_single_iphone_size() {
  local dir="$1"
  local first_short_side=""
  local file=""
  while IFS= read -r file; do
    local width=""
    local height=""
    if ! read -r width height < <(read_dimensions "${file}"); then
      continue
    fi
    local short_side=$((width < height ? width : height))
    if [ -n "${first_short_side}" ] && [ "${short_side}" -ne "${first_short_side}" ]; then
      record_failure "${file}" "iPhone screenshots mix ${first_short_side} and ${short_side} pixel sizes; use one iPhone size for the whole set."
      return
    fi
    first_short_side="${short_side}"
  done < <(image_files "${dir}")
}

validate_apple_creative_dir() {
  local dir="$1"
  if [ ! -d "${dir}" ]; then
    return
  fi
  local header="${dir}/header.png"
  if [ -f "${header}" ]; then
    validate_exact "${header}" "3840x1646"
    validate_no_alpha "${header}"
  fi
  local search="${dir}/search-results.png"
  if [ -f "${search}" ]; then
    local width=""
    local height=""
    if ! read -r width height < <(read_dimensions "${search}"); then
      record_failure "${search}" "Unable to read image dimensions."
    else
      if [ "${width}" -lt 1920 ] || [ "${height}" -lt 1280 ] || [ "${width}" -gt 3840 ] || [ "${height}" -gt 2560 ]; then
        record_failure "${search}" "App Store Search Results asset must be between 1920x1280 and 3840x2560; actual: ${width}x${height}."
      fi
      if [ $((width * 2)) -ne $((height * 3)) ]; then
        record_failure "${search}" "App Store Search Results asset must have a 3:2 aspect ratio; actual: ${width}x${height}."
      fi
      validate_no_alpha "${search}"
    fi
  fi
}

validate_apple_localized_creative_dir() {
  if ! node "$(dirname "${BASH_SOURCE[0]}")/upload-store-creative-assets.mjs" --check "$1"; then
    failures=$((failures + 1))
  fi
}

is_exact_ratio() {
  local width="$1"
  local height="$2"
  local rw="$3"
  local rh="$4"
  [ $((width * rh)) -eq $((height * rw)) ]
}

validate_google_play_phone_dir() {
  local dir="$1"
  if [ ! -d "${dir}" ]; then
    return
  fi
  local count=0
  local file=""
  while IFS= read -r file; do
    count=$((count + 1))
    validate_max_bytes "${file}" "${MAX_PLAY_BYTES}"
    local width=""
    local height=""
    if ! read -r width height < <(read_dimensions "${file}"); then
      record_failure "${file}" "Unable to read image dimensions."
      continue
    fi
    if [ "${width}" -lt 320 ] || [ "${height}" -lt 320 ] || [ "${width}" -gt 3840 ] || [ "${height}" -gt 3840 ]; then
      record_failure "${file}" "Google Play phone screenshots must be between 320px and 3840px on each side; actual: ${width}x${height}."
      continue
    fi
    if ! is_exact_ratio "${width}" "${height}" 9 16 && ! is_exact_ratio "${width}" "${height}" 16 9; then
      record_failure "${file}" "Google Play phone screenshots must be 9:16 or 16:9; actual: ${width}x${height}."
    fi
  done < <(image_files "${dir}")
  if [ "${count}" -lt 2 ] || [ "${count}" -gt 8 ]; then
    record_failure "${dir}" "Google Play phone screenshots require 2 to 8 images; actual: ${count}."
  fi
}

validate_google_play_foldable_dir() {
  local dir="$1"
  if [ ! -d "${dir}" ]; then
    return
  fi
  local count=0
  local has_1_1=0
  local has_4_3=0
  local has_10_16=0
  local file=""
  while IFS= read -r file; do
    count=$((count + 1))
    validate_max_bytes "${file}" "${MAX_PLAY_BYTES}"
    local width=""
    local height=""
    if ! read -r width height < <(read_dimensions "${file}"); then
      record_failure "${file}" "Unable to read image dimensions."
      continue
    fi
    if [ "${width}" -lt 960 ] || [ "${height}" -lt 960 ] || [ "${width}" -gt 3840 ] || [ "${height}" -gt 3840 ]; then
      record_failure "${file}" "Google Play foldable screenshots must be between 960px and 3840px on each side; actual: ${width}x${height}."
      continue
    fi
    if is_exact_ratio "${width}" "${height}" 1 1; then
      has_1_1=1
    elif is_exact_ratio "${width}" "${height}" 4 3; then
      has_4_3=1
    elif is_exact_ratio "${width}" "${height}" 10 16; then
      has_10_16=1
    elif is_exact_ratio "${width}" "${height}" 3 4 \
      || is_exact_ratio "${width}" "${height}" 16 10 \
      || is_exact_ratio "${width}" "${height}" 16 9 \
      || is_exact_ratio "${width}" "${height}" 9 16; then
      true
    else
      record_failure "${file}" "Google Play foldable screenshot uses an unsupported aspect ratio; actual: ${width}x${height}."
    fi
  done < <(image_files "${dir}")
  if [ "${count}" -lt 3 ] || [ "${count}" -gt 8 ]; then
    record_failure "${dir}" "Google Play foldable screenshots require 3 to 8 images; actual: ${count}."
  fi
  if [ "${has_1_1}" -eq 0 ]; then
    record_failure "${dir}" "Google Play foldable screenshots require at least one 1:1 unfolded image."
  fi
  if [ "${has_4_3}" -eq 0 ]; then
    record_failure "${dir}" "Google Play foldable screenshots require at least one 4:3 unfolded image."
  fi
  if [ "${has_10_16}" -eq 0 ]; then
    record_failure "${dir}" "Google Play foldable screenshots require at least one 10:16 folded portrait image."
  fi
}

validate_google_play_tablet_dir() {
  local dir="$1"
  if [ ! -d "${dir}" ]; then
    return
  fi
  local file=""
  while IFS= read -r file; do
    validate_max_bytes "${file}" "${MAX_PLAY_BYTES}"
    local width=""
    local height=""
    if ! read -r width height < <(read_dimensions "${file}"); then
      record_failure "${file}" "Unable to read image dimensions."
      continue
    fi
    local short_side="${width}"
    local long_side="${height}"
    if [ "${width}" -gt "${height}" ]; then
      short_side="${height}"
      long_side="${width}"
    fi
    if [ "${short_side}" -lt 1080 ] || [ "${long_side}" -gt 7680 ]; then
      record_failure "${file}" "Google Play tablet screenshots must have min side >= 1080px and max side <= 7680px; actual: ${width}x${height}."
      continue
    fi
    if [ $((long_side * 10)) -gt $((short_side * 23)) ]; then
      record_failure "${file}" "Google Play tablet screenshot aspect ratio must not exceed 2.3:1; actual: ${width}x${height}."
    fi
  done < <(image_files "${dir}")
}

validate_msstore_screenshot() {
  local path="$1"
  local width=""
  local height=""
  if ! read -r width height < <(read_dimensions "${path}"); then
    record_failure "${path}" "Unable to read image dimensions."
    return
  fi
  if [ "${width}" -lt 1366 ] || [ "${height}" -lt 768 ]; then
    record_failure "${path}" "Microsoft Store screenshots must be at least 1366x768; actual: ${width}x${height}."
    return
  fi
  local ratio_delta=$((width * 9 - height * 16))
  if [ "${ratio_delta}" -lt 0 ]; then
    ratio_delta=$((-ratio_delta))
  fi
  if [ "${ratio_delta}" -gt 16 ]; then
    record_failure "${path}" "Microsoft Store screenshots must be 16:9; actual: ${width}x${height}."
  fi
}

validate_msstore_dir() {
  local dir="$1"
  local file=""
  while IFS= read -r file; do
    if [ "$(basename "${file}")" = "banner.png" ]; then
      validate_exact "${file}" "1920x1080"
    else
      validate_msstore_screenshot "${file}"
    fi
  done < <(image_files "${dir}")
}

validate_apple_exact_dir "apps/mobile/screenshots/iphone" "1320x2868" "2868x1320" "1290x2796" "2796x1290"
validate_single_iphone_size "apps/mobile/screenshots/iphone"
validate_apple_exact_dir "apps/mobile/screenshots/iphone-duo" "1398x2034" "2034x1398" "2007x2853" "2853x2007"
validate_apple_exact_dir "apps/mobile/screenshots/ipad" "2064x2752" "2752x2064"
validate_apple_exact_dir "apps/mobile/screenshots/watch" "422x514" "410x502" "416x496" "396x484" "368x448" "312x390"
validate_apple_creative_dir "apps/mobile/screenshots/appstore"
validate_apple_localized_creative_dir "apps/mobile/app-store-images"
validate_apple_exact_dir "apps/desktop/screenshots/mas" "1440x900"
validate_google_play_phone_dir "apps/mobile/screenshots/android/playstore/phone"
validate_google_play_phone_dir "metadata/en-US/images/phoneScreenshots"
validate_google_play_foldable_dir "apps/mobile/screenshots/android/playstore/foldable"
validate_google_play_tablet_dir "apps/mobile/screenshots/android/playstore/pad"
validate_google_play_tablet_dir "apps/mobile/screenshots/android/playstore/ten-inch-screenshots"
validate_msstore_dir "apps/desktop/screenshots/msstore"

if [ "${failures}" -gt 0 ]; then
  echo "Store image asset validation failed with ${failures} violation(s)." >&2
  exit 1
fi

echo "Store image asset validation passed."
