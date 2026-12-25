#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -ne 2 ]; then
  echo "Usage: $0 <ios|macos> <source_root>" >&2
  exit 1
fi

PLATFORM="$1"
SOURCE_ROOT="$2"

if [ -z "${FASTLANE_SCREENSHOTS_DIR:-}" ]; then
  echo "FASTLANE_SCREENSHOTS_DIR is required" >&2
  exit 1
fi

if [ -z "${FASTLANE_METADATA_PATH:-}" ]; then
  echo "FASTLANE_METADATA_PATH is required" >&2
  exit 1
fi

rm -rf "${FASTLANE_SCREENSHOTS_DIR}"
mkdir -p "${FASTLANE_SCREENSHOTS_DIR}"

LOCALES=()
while IFS= read -r locale_path; do
  locale_name="$(basename "${locale_path}")"
  case "${locale_name}" in
    review_information|trade_representative_contact_information)
      continue
      ;;
  esac
  LOCALES+=("${locale_name}")
done < <(find "${FASTLANE_METADATA_PATH}" -mindepth 1 -maxdepth 1 -type d | sort)

if [ "${#LOCALES[@]}" -eq 0 ]; then
  echo "No fastlane locales found under ${FASTLANE_METADATA_PATH}; skipping screenshot preparation." >&2
  exit 0
fi

had_files=0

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

accepted_sizes() {
  local label="$1"

  case "${PLATFORM}:${label}" in
    ios:iPhone)
      echo "1320x2868 2868x1320 1290x2796 2796x1290"
      ;;
    ios:iPhoneDuo)
      echo "1398x2034 2034x1398 2007x2853 2853x2007"
      ;;
    ios:iPad)
      echo "2064x2752 2752x2064"
      ;;
    ios:AppleWatch)
      echo "422x514 410x502 416x496 396x484 368x448 312x390"
      ;;
    macos:macOS)
      echo "1440x900"
      ;;
    *)
      echo "Unsupported screenshot target: ${PLATFORM}:${label}" >&2
      exit 1
      ;;
  esac
}

iphone_set_short_side=""

require_single_iphone_size() {
  local path="$1"
  local width="$2"
  local height="$3"
  local short_side=$((width < height ? width : height))

  if [ -n "${iphone_set_short_side}" ] && [ "${short_side}" -ne "${iphone_set_short_side}" ]; then
    echo "::error file=${path}::iPhone screenshots mix ${iphone_set_short_side} and ${short_side} pixel sizes; use one iPhone size for the whole set." >&2
    exit 1
  fi
  iphone_set_short_side="${short_side}"
}

copy_screenshot() {
  local src_path="$1"
  local dest_path="$2"
  local label="$3"
  local width=""
  local height=""
  local sizes=""

  if ! read -r width height < <(read_dimensions "${src_path}"); then
    echo "::error::Unable to determine screenshot dimensions for ${src_path}." >&2
    exit 1
  fi

  sizes="$(accepted_sizes "${label}")"
  if [[ " ${sizes} " != *" ${width}x${height} "* ]]; then
    echo "::error file=${src_path}::${label} screenshot is ${width}x${height}; accepted sizes: ${sizes}." >&2
    exit 1
  fi

  if [ "${label}" = "iPhone" ]; then
    require_single_iphone_size "${src_path}" "${width}" "${height}"
  fi

  cp "${src_path}" "${dest_path}"
}

copy_group() {
  local src_dir="$1"
  local prefix="$2"
  local dest_dir="$3"
  local label="$4"

  if [ ! -d "${src_dir}" ]; then
    echo "Skipping ${label} screenshots (missing directory: ${src_dir})" >&2
    return
  fi

  local files=()
  while IFS= read -r file; do
    files+=("${file}")
  done < <(
    find "${src_dir}" -mindepth 1 -maxdepth 1 -type f \
      \( -iname '*.png' -o -iname '*.jpg' -o -iname '*.jpeg' \) \
      | sort
  )

  if [ "${#files[@]}" -eq 0 ]; then
    echo "Skipping ${label} screenshots (no image files found in ${src_dir})" >&2
    return
  fi

  local index=1
  local file=""
  for file in "${files[@]}"; do
    local base_name
    local stem
    local ordinal
    base_name="$(basename "${file}")"
    stem="${base_name%.*}"
    printf -v ordinal '%02d' "${index}"
    copy_screenshot "${file}" "${dest_dir}/${prefix}-${ordinal}-${stem}.png" "${label}"
    index=$((index + 1))
    had_files=1
  done
}

prepare_ios_locale() {
  local locale="$1"
  local dest_dir="${FASTLANE_SCREENSHOTS_DIR}/${locale}"
  mkdir -p "${dest_dir}"
  copy_group "${SOURCE_ROOT}/iphone" "iphone" "${dest_dir}" "iPhone"
  copy_group "${SOURCE_ROOT}/iphone-duo" "iphone-duo" "${dest_dir}" "iPhoneDuo"
  copy_group "${SOURCE_ROOT}/ipad" "ipad" "${dest_dir}" "iPad"
  copy_group "${SOURCE_ROOT}/watch" "watch" "${dest_dir}" "AppleWatch"
}

prepare_macos_locale() {
  local locale="$1"
  local dest_dir="${FASTLANE_SCREENSHOTS_DIR}/${locale}"
  mkdir -p "${dest_dir}"
  copy_group "${SOURCE_ROOT}" "mac" "${dest_dir}" "macOS"
}

locale=""
for locale in "${LOCALES[@]}"; do
  case "${PLATFORM}" in
    ios)
      prepare_ios_locale "${locale}"
      ;;
    macos)
      prepare_macos_locale "${locale}"
      ;;
    *)
      echo "Unsupported platform: ${PLATFORM}" >&2
      exit 1
      ;;
  esac
done

if [ "${had_files}" -eq 0 ]; then
  echo "No screenshots were prepared for ${PLATFORM}." >&2
  exit 0
fi

echo "Prepared fastlane screenshots for ${PLATFORM}:"
find "${FASTLANE_SCREENSHOTS_DIR}" -type f | sort
