#!/usr/bin/env python3
from __future__ import annotations

import importlib.util
import struct
import tempfile
import unittest
import zlib
from pathlib import Path

SCRIPT_PATH = Path(__file__).with_name("prepare-google-play-listing-assets.py")
SPEC = importlib.util.spec_from_file_location("prepare_google_play_listing_assets", SCRIPT_PATH)
if SPEC is None or SPEC.loader is None:
    raise RuntimeError(f"Unable to load {SCRIPT_PATH}")
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


def png_bytes(width: int, height: int) -> bytes:
    def chunk(chunk_type: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IEND", b"")


def write_png(path: Path, width: int, height: int) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(png_bytes(width, height))


class PrepareGooglePlayListingAssetsTest(unittest.TestCase):
    def test_skips_foldable_directory_while_collecting_supported_types(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            write_png(root / "phone" / "01-focus.png", 1080, 1920)
            write_png(root / "pad" / "01-focus.png", 1920, 1080)
            write_png(root / "ten-inch-screenshots" / "01-focus.png", 1920, 1080)
            write_png(root / "foldable" / "01-folded-capture-10x16.png", 1260, 2016)
            write_png(root / "foldable" / "02-unfolded-focus-1x1.png", 2048, 2048)
            write_png(root / "foldable" / "03-unfolded-board-4x3.png", 2048, 1536)

            assets = MODULE.collect_assets(root)

            summary = [(item["language"], item["imageType"], Path(item["path"]).name) for item in assets]
            self.assertEqual(
                summary,
                [
                    ("en-US", "sevenInchScreenshots", "01-focus.png"),
                    ("en-US", "phoneScreenshots", "01-focus.png"),
                    ("en-US", "tenInchScreenshots", "01-focus.png"),
                ],
            )

    def test_collects_localized_assets_and_ignores_unknown_non_locale_dirs(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            write_png(root / "de-DE" / "phone" / "01-focus.png", 1080, 1920)
            write_png(root / "de-DE" / "foldable" / "01-unfolded.png", 2048, 2048)
            write_png(root / "scratch-notes" / "01-extra.png", 1080, 1920)

            assets = MODULE.collect_assets(root)

            summary = [(item["language"], item["imageType"], Path(item["path"]).name) for item in assets]
            self.assertEqual(summary, [("de-DE", "phoneScreenshots", "01-focus.png")])


if __name__ == "__main__":
    unittest.main()
