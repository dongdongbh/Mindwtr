#!/usr/bin/env python3
from __future__ import annotations

import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

SCRIPT_PATH = Path(__file__).with_name("android-play-release-plan.py")
SPEC = importlib.util.spec_from_file_location("android_play_release_plan", SCRIPT_PATH)
if SPEC is None or SPEC.loader is None:
    raise RuntimeError(f"Unable to load {SCRIPT_PATH}")
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


class AndroidPlayReleasePlanTest(unittest.TestCase):
    def test_rc_tracks_are_deduplicated_and_keep_internal_and_beta(self) -> None:
        self.assertEqual(
            MODULE.resolve_tracks(
                " internal, beta,internal ",
                internal_test_release=False,
                stable_production_tag=False,
            ),
            ["internal", "beta"],
        )

    def test_stable_tag_publishes_production_only_so_native_rcs_keep_beta_and_internal(self) -> None:
        self.assertEqual(
            MODULE.resolve_tracks(
                "production",
                internal_test_release=False,
                stable_production_tag=True,
            ),
            ["production"],
        )
        with self.assertRaises(ValueError):
            MODULE.build_plan(
                package="tech.dongdongbh.mindwtr",
                artifact_path="mindwtr-1.4.0.aab",
                expected_version_code=200,
                version="1.4.0",
                tracks=["production", "beta", "internal"],
                stable_production=True,
            )

    def test_manual_production_does_not_gain_testing_tracks(self) -> None:
        self.assertEqual(
            MODULE.resolve_tracks(
                "production",
                internal_test_release=False,
                stable_production_tag=False,
            ),
            ["production"],
        )

    def test_compatibility_internal_release_is_internal_only_normal_build(self) -> None:
        self.assertEqual(
            MODULE.resolve_tracks(
                "production,beta",
                internal_test_release=True,
                stable_production_tag=False,
            ),
            ["internal"],
        )

    def test_none_skips_play_and_invalid_mixes_are_rejected(self) -> None:
        self.assertEqual(
            MODULE.resolve_tracks(
                "none",
                internal_test_release=False,
                stable_production_tag=False,
            ),
            [],
        )
        for tracks in ("none,beta", "production,beta"):
            with self.subTest(tracks=tracks):
                with self.assertRaises(ValueError):
                    MODULE.resolve_tracks(
                        tracks,
                        internal_test_release=False,
                        stable_production_tag=False,
                    )

    def test_stable_plan_uses_one_artifact_and_version_for_production(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            notes = root / "notes"
            notes.mkdir()
            (notes / "whatsnew-en-US").write_text("Stable notes\n", encoding="utf-8")
            assets = root / "assets.json"
            listings = root / "listings.json"
            assets.write_text(json.dumps([{"language": "en-US"}]), encoding="utf-8")
            listings.write_text(json.dumps([{"language": "en-US"}]), encoding="utf-8")

            plan = MODULE.build_plan(
                package="tech.dongdongbh.mindwtr",
                artifact_path="mindwtr-1.4.0.aab",
                expected_version_code=200,
                version="1.4.0",
                tracks=["production"],
                stable_production=True,
                stable_release_notes_directory=str(notes),
                listing_assets_file=str(assets),
                listings_file=str(listings),
            )

        self.assertEqual(plan["artifactPath"], "mindwtr-1.4.0.aab")
        self.assertEqual(plan["expectedVersionCode"], 200)
        self.assertEqual(
            [release["track"] for release in plan["tracks"]],
            ["production"],
        )
        self.assertEqual(plan["tracks"][0]["status"], "inProgress")
        self.assertEqual(plan["tracks"][0]["userFraction"], 0.05)
        self.assertEqual(plan["tracks"][0]["releaseNotes"][0]["text"], "Stable notes")

    def test_immediate_stable_plan_completes_production_without_fraction(self) -> None:
        plan = MODULE.build_plan(
            package="tech.dongdongbh.mindwtr",
            artifact_path="mindwtr-1.4.0.aab",
            expected_version_code=200,
            version="1.4.0",
            tracks=["production"],
            stable_production=True,
            rollout_mode="immediate",
            rollout_percentage=99,
        )

        for release in plan["tracks"]:
            self.assertEqual(release["status"], "completed")
            self.assertNotIn("userFraction", release)

    def test_rollout_inputs_are_validated(self) -> None:
        common = {
            "package": "tech.dongdongbh.mindwtr",
            "artifact_path": "mindwtr-1.4.0.aab",
            "expected_version_code": 200,
            "version": "1.4.0",
            "tracks": ["production", "beta", "internal"],
            "stable_production": True,
        }
        for mode, percentage in (
            ("unknown", 5),
            ("staged", 0),
            ("staged", 100),
            ("staged", float("nan")),
            ("staged", float("inf")),
        ):
            with self.subTest(mode=mode, percentage=percentage):
                with self.assertRaises(ValueError):
                    MODULE.build_plan(
                        **common,
                        rollout_mode=mode,
                        rollout_percentage=percentage,
                    )

    def test_immediate_resolver_keeps_percentage_available_for_plan_cli(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            output = Path(temp_dir) / "github-output"
            exit_code = MODULE.main(
                [
                    "resolve-tracks",
                    "--play-tracks",
                    "production",
                    "--stable-production-tag",
                    "true",
                    "--rollout-mode",
                    "immediate",
                    "--rollout-percentage",
                    "99",
                    "--github-output",
                    str(output),
                ]
            )

            values = dict(
                line.split("=", 1)
                for line in output.read_text(encoding="utf-8").splitlines()
            )

        self.assertEqual(exit_code, 0)
        self.assertEqual(values["rollout_mode"], "immediate")
        self.assertEqual(values["rollout_percentage"], "99")

    def test_testing_plan_uses_same_release_notes_for_every_track(self) -> None:
        plan = MODULE.build_plan(
            package="tech.dongdongbh.mindwtr",
            artifact_path="mindwtr-1.3.9-rc.1.aab",
            expected_version_code=199,
            version="1.3.9-rc.1",
            tracks=["internal", "beta"],
            stable_production=False,
            testing_release_notes="Test this release",
        )

        self.assertEqual(
            [release["track"] for release in plan["tracks"]],
            ["internal", "beta"],
        )
        for release in plan["tracks"]:
            self.assertEqual(release["status"], "completed")
            self.assertNotIn("userFraction", release)
            self.assertEqual(release["releaseNotes"][0]["text"], "Test this release")

    def test_native_release_candidate_names_mark_every_testing_release(self) -> None:
        common = {
            "package": "tech.dongdongbh.mindwtr",
            "artifact_path": "mindwtr-1.4.0-rc.1.aab",
            "expected_version_code": 175,
            "version": "1.4.0-rc.1",
            "tracks": ["internal", "beta"],
            "stable_production": False,
        }
        native = MODULE.build_plan(**common, native_release_candidate=True)
        react_native = MODULE.build_plan(**{**common, "version": "1.3.9"})

        self.assertEqual(
            [release["name"] for release in native["tracks"]],
            ["1.4.0-rc.1 native testing", "1.4.0-rc.1 native testing"],
        )
        self.assertEqual(
            [release["name"] for release in react_native["tracks"]],
            ["1.3.9 testing", "1.3.9 testing"],
        )
        with self.assertRaises(ValueError):
            MODULE.build_plan(
                **{**common, "tracks": ["production"], "stable_production": True},
                native_release_candidate=True,
            )

    def test_testing_cutover_allows_final_rn_and_native_140_but_refuses_later_rn(self) -> None:
        for version, native, allowed in [
            ("1.3.9", False, True), ("1.3.10", False, False),
            ("1.4.0-rc.1", False, False), ("1.4.0-rc.1", True, True),
            ("1.3.9-rc.1", True, False),
        ]:
            with self.subTest(version=version, native=native):
                options = dict(internal_test_release=False, stable_production_tag=False,
                               version=version, native_release_candidate=native)
                if allowed:
                    self.assertEqual(MODULE.resolve_tracks("internal,beta", **options), ["internal", "beta"])
                else:
                    with self.assertRaises(ValueError):
                        MODULE.resolve_tracks("internal,beta", **options)
                    with self.assertRaises(ValueError):
                        MODULE.build_plan(package="tech.dongdongbh.mindwtr", artifact_path="fixture.aab",
                                          expected_version_code=161, version=version,
                                          tracks=["internal", "beta"], stable_production=False,
                                          native_release_candidate=native)

    def test_android_client_cutover_blocks_rn_140_across_production_none_and_testing(self) -> None:
        for version, tracks in [
            ("1.4.0", "production"),
            ("1.4.0", "none"),
            ("1.4.0-rc.1", "internal,beta"),
            ("1.4.1", "production"),
        ]:
            with self.subTest(client="rn", version=version, tracks=tracks):
                with self.assertRaises(ValueError):
                    MODULE.resolve_tracks(
                        tracks,
                        internal_test_release=False,
                        stable_production_tag=tracks == "production",
                        version=version,
                        android_client="rn",
                    )

        with self.assertRaises(ValueError):
            MODULE.build_plan(
                package="tech.dongdongbh.mindwtr",
                artifact_path="mindwtr-1.4.0.aab",
                expected_version_code=200,
                version="1.4.0",
                tracks=["production"],
                stable_production=True,
                android_client="rn",
            )

        with self.assertRaises(ValueError):
            MODULE.resolve_tracks(
                "production",
                internal_test_release=False,
                stable_production_tag=True,
                version="1.3.9",
                android_client="native",
            )

        self.assertEqual(
            MODULE.resolve_tracks(
                "production",
                internal_test_release=False,
                stable_production_tag=True,
                version="1.4.0",
                android_client="native",
            ),
            ["production"],
        )
        self.assertEqual(
            MODULE.resolve_tracks(
                "production",
                internal_test_release=False,
                stable_production_tag=True,
                version="1.4.0",
                native_release_candidate=True,
                android_client="native",
            ),
            ["production"],
        )
        self.assertEqual(
            MODULE.resolve_tracks(
                "none",
                internal_test_release=False,
                stable_production_tag=False,
                version="1.4.0-rc.1",
                android_client="native",
            ),
            [],
        )
        native_stable = MODULE.build_plan(
            package="tech.dongdongbh.mindwtr",
            artifact_path="mindwtr-1.4.0.aab",
            expected_version_code=200,
            version="1.4.0",
            tracks=["production"],
            stable_production=True,
            android_client="native",
        )
        self.assertEqual(native_stable["tracks"][0]["track"], "production")


if __name__ == "__main__":
    unittest.main()
