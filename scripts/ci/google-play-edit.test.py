#!/usr/bin/env python3
from __future__ import annotations

import importlib.util
import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stderr
from pathlib import Path
from unittest.mock import patch

SCRIPT_PATH = Path(__file__).with_name("google-play-edit.py")
SPEC = importlib.util.spec_from_file_location("google_play_edit", SCRIPT_PATH)
if SPEC is None or SPEC.loader is None:
    raise RuntimeError(f"Unable to load {SCRIPT_PATH}")
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


PLAN_TEST_PATH = Path(__file__).with_name("android-play-release-plan.test.py")
PLAN_TEST_SPEC = importlib.util.spec_from_file_location(
    "android_play_release_plan_test", PLAN_TEST_PATH
)
if PLAN_TEST_SPEC is None or PLAN_TEST_SPEC.loader is None:
    raise RuntimeError(f"Unable to load {PLAN_TEST_PATH}")
PLAN_TEST_MODULE = importlib.util.module_from_spec(PLAN_TEST_SPEC)
PLAN_TEST_SPEC.loader.exec_module(PLAN_TEST_MODULE)
AndroidPlayReleasePlanTest = PLAN_TEST_MODULE.AndroidPlayReleasePlanTest


class FakeTransport:
    def __init__(self) -> None:
        self.calls: list[dict[str, object]] = []
        self.fail_track = False
        self.fail_cleanup = False
        self.timeout_commit = False
        self.reject_commit = False
        self.uploaded_version_code = "42"
        self.cleanup_message = "cleanup failure"
        self.production_track: dict[str, object] = {
            "track": "production",
            "releases": [
                {
                    "name": "1.3.1",
                    "versionCodes": ["41"],
                    "status": "completed",
                    "releaseNotes": [{"language": "en-US", "text": "Previous"}],
                },
                {
                    "name": "1.4.0",
                    "versionCodes": ["42"],
                    "status": "inProgress",
                    "userFraction": 0.05,
                    "releaseNotes": [{"language": "en-US", "text": "Current"}],
                    "countryTargeting": {"countries": ["US"], "includeRestOfWorld": True},
                    "inAppUpdatePriority": 3,
                },
            ],
        }

    def request(
        self,
        method: str,
        path: str,
        *,
        json_body: object | None = None,
        data_path: Path | None = None,
        content_type: str | None = None,
    ) -> object:
        self.calls.append(
            {
                "method": method,
                "path": path,
                "json_body": json_body,
                "data_path": data_path,
                "content_type": content_type,
            }
        )
        if method == "POST" and path.endswith("/edits"):
            return {"id": "edit-1"}
        if method == "GET" and path.endswith("/tracks"):
            return {
                "tracks": [
                    {"releases": [{"versionCodes": ["7", "19"]}]},
                    {"releases": [{"versionCodes": ["11"]}]},
                ]
            }
        if method == "GET" and path.endswith("/tracks/production"):
            return json.loads(json.dumps(self.production_track))
        if method == "POST" and "/bundles?" in path:
            return {"versionCode": self.uploaded_version_code}
        if method == "PUT" and "/tracks/" in path:
            if self.fail_track:
                raise MODULE.GooglePlayApiError("primary track failure")
            return {"track": path.rsplit("/", 1)[-1]}
        if method == "POST" and path.endswith(":commit"):
            if self.timeout_commit:
                raise TimeoutError("commit timed out")
            if self.reject_commit:
                raise MODULE.GooglePlayApiError("commit rejected with HTTP 400")
            return {"id": "edit-1", "expiryTimeSeconds": "1"}
        if method == "DELETE" and path.endswith("/edit-1"):
            if self.fail_cleanup:
                raise MODULE.GooglePlayApiError(self.cleanup_message)
            return {}
        if method == "DELETE" and "/listings/" in path:
            return {}
        if method == "POST" and "/listings/" in path:
            return {"id": "image"}
        if method == "PUT" and "/listings/" in path:
            return json_body or {}
        raise AssertionError(f"Unexpected transport call: {method} {path}")


class TestingPromotionTransport(FakeTransport):
    def __init__(self) -> None:
        super().__init__()
        release = self.production_track["releases"][1]
        release["name"] = "1.4.0"
        self.production_track["releases"] = [release]
        self.testing_tracks = [
            {"track": name, "releases": [{"name": "1.4.0-rc.2", "versionCodes": ["41"], "status": "completed"}]}
            for name in ("alpha", "beta", "internal", "wear:beta")
        ]
        self.testing_tracks.append({"track": "qa"})

    def request(self, method: str, path: str, **options: object) -> object:
        if method == "GET" and path.endswith("/tracks"):
            self.calls.append({"method": method, "path": path})
            return {"tracks": json.loads(json.dumps([self.production_track, *self.testing_tracks]))}
        return super().request(method, path, **options)


class FakeHttpResponse:
    def __init__(self, status: int = 200, body: bytes = b"{}", reason: str = "OK") -> None:
        self.status = status
        self.reason = reason
        self.body = body
        self.read_sizes: list[int | None] = []
        self.closed = False

    def read(self, size: int | None = None) -> bytes:
        self.read_sizes.append(size)
        if size is None:
            return self.body
        return self.body[:size]

    def close(self) -> None:
        self.closed = True


class FakeHttpsConnection:
    def __init__(self, response: FakeHttpResponse) -> None:
        self.response = response
        self.requests: list[dict[str, object]] = []
        self.closed = False

    def request(
        self,
        method: str,
        path: str,
        body: object | None = None,
        headers: dict[str, str] | None = None,
    ) -> None:
        recorded_body = body.read() if hasattr(body, "read") else body
        self.requests.append(
            {
                "method": method,
                "path": path,
                "body": recorded_body,
                "headers": headers or {},
            }
        )

    def getresponse(self) -> FakeHttpResponse:
        return self.response

    def close(self) -> None:
        self.closed = True


def make_plan(root: Path) -> dict[str, object]:
    artifact = root / "mindwtr.aab"
    artifact.write_bytes(b"aab-bytes")
    image = root / "phone.png"
    image.write_bytes(b"png-bytes")
    return {
        "package": "tech.dongdongbh.mindwtr",
        "artifactPath": str(artifact),
        "expectedVersionCode": 42,
        "tracks": [
            {
                "track": "production",
                "name": "1.2.6",
                "status": "completed",
                "releaseNotes": [{"language": "en-US", "text": "Stable release"}],
            },
            {
                "track": "beta",
                "name": "1.2.6 stable beta",
                "status": "completed",
            },
            {
                "track": "internal",
                "name": "1.2.6 stable internal",
                "status": "completed",
            },
        ],
        "listingAssets": [
            {
                "language": "en-US",
                "imageType": "phoneScreenshots",
                "path": str(image),
            }
        ],
        "listings": [
            {
                "language": "en-US",
                "title": "Mindwtr",
                "shortDescription": "A local-first GTD app",
                "fullDescription": "Capture and organize tasks locally.",
            }
        ],
    }


class GooglePlayEditTest(unittest.TestCase):
    def test_promotes_existing_build_to_every_used_testing_track_without_upload_or_production_write(self) -> None:
        transport = TestingPromotionTransport()
        before = json.loads(json.dumps(transport.production_track))
        result = MODULE.promote_testing("tech.dongdongbh.mindwtr", 42, "1.4.0", transport, apply=True)
        writes = [call for call in transport.calls if call["method"] == "PUT"]
        self.assertEqual([call["path"].rsplit("/", 1)[-1] for call in writes], ["alpha", "beta", "internal"])
        self.assertEqual(result["emptyTracks"], ["qa"])
        for call in writes:
            release = call["json_body"]["releases"][0]
            self.assertEqual(release["versionCodes"], ["42"])
            self.assertEqual(release["status"], "completed")
            self.assertEqual(release["releaseNotes"], before["releases"][0]["releaseNotes"])
            self.assertNotIn("userFraction", release)
        self.assertEqual(transport.production_track, before)
        self.assertFalse(any("/bundles" in call["path"] for call in transport.calls))
        self.assertTrue(result["committed"])

    def test_testing_inspection_and_already_promoted_build_do_not_commit(self) -> None:
        for already_promoted in (False, True):
            transport = TestingPromotionTransport()
            if already_promoted:
                release = transport.production_track["releases"][0]
                target = {field: release[field] for field in ("name", "versionCodes", "releaseNotes")}
                target["status"] = "completed"
                for track in transport.testing_tracks[:3]:
                    track["releases"] = [target]
            result = MODULE.promote_testing("tech.dongdongbh.mindwtr", 42, "1.4.0", transport, apply=already_promoted)
            self.assertFalse(result["committed"])
            self.assertFalse(any(call["method"] == "PUT" or call["path"].endswith(":commit") for call in transport.calls))
            self.assertEqual(transport.calls[-1]["method"], "DELETE")

    def test_testing_refuses_newer_testing_builds_wrong_source_and_ambiguous_codes_before_writes(self) -> None:
        for condition in ("newer", "wrong_version", "prerelease", "ambiguous", "missing"):
            with self.subTest(condition=condition):
                transport = TestingPromotionTransport()
                source = transport.production_track["releases"][0]
                if condition == "newer":
                    transport.testing_tracks[1]["releases"][0]["versionCodes"] = ["43"]
                elif condition == "wrong_version":
                    source["name"] = "1.3.9"
                elif condition == "prerelease":
                    source["name"] = "1.4.0-rc.2"
                elif condition == "ambiguous":
                    source["versionCodes"] = ["42", "41"]
                else:
                    source["versionCodes"] = ["41"]
                with self.assertRaises(MODULE.GooglePlayApiError):
                    MODULE.promote_testing("tech.dongdongbh.mindwtr", 42, source["name"] if condition == "prerelease" else "1.4.0", transport, apply=True)
                self.assertFalse(any(call["method"] == "PUT" or call["path"].endswith(":commit") for call in transport.calls))
                self.assertEqual([call["method"] for call in transport.calls[-1:]], [] if condition == "prerelease" else ["DELETE"])

    def test_testing_unknown_commit_is_not_retried(self) -> None:
        transport = TestingPromotionTransport()
        transport.timeout_commit = True
        with self.assertRaises(MODULE.CommitOutcomeUnknown):
            MODULE.promote_testing("tech.dongdongbh.mindwtr", 42, "1.4.0", transport, apply=True)
        self.assertEqual(sum(call["path"].endswith(":commit") for call in transport.calls), 1)

    def test_transport_uses_one_fixed_host_without_redirects_and_streams_auth_body(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            artifact = Path(temp_dir) / "artifact.aab"
            artifact.write_bytes(b"aab-bytes")
            response = FakeHttpResponse()
            connection = FakeHttpsConnection(response)
            with patch.dict(os.environ, {"GOOGLE_PLAY_ACCESS_TOKEN": "top-secret"}):
                with patch.object(
                    MODULE.http.client,
                    "HTTPSConnection",
                    return_value=connection,
                ) as connection_factory:
                    transport = MODULE.GooglePlayTransport()
                    transport.request(
                        "POST",
                        "/upload/androidpublisher/v3/example",
                        data_path=artifact,
                        content_type="application/octet-stream",
                    )

            request = connection.requests[0]

        self.assertEqual(
            connection_factory.call_args.args,
            ("androidpublisher.googleapis.com",),
        )
        self.assertEqual(connection_factory.call_args.kwargs, {"timeout": 300})
        self.assertEqual(request["path"], "/upload/androidpublisher/v3/example")
        self.assertEqual(request["headers"]["Authorization"], "Bearer top-secret")
        self.assertEqual(request["headers"]["Content-Length"], "9")
        self.assertEqual(request["body"], b"aab-bytes")
        self.assertTrue(connection.closed)
        self.assertTrue(response.closed)
        with self.assertRaisesRegex(ValueError, "origin-relative"):
            transport.request("GET", "https://example.com/not-allowed")

        redirect = FakeHttpResponse(
            status=302,
            body=b"redirect",
            reason="Found",
        )
        redirect_connection = FakeHttpsConnection(redirect)
        with patch.dict(os.environ, {"GOOGLE_PLAY_ACCESS_TOKEN": "top-secret"}):
            with patch.object(
                MODULE.http.client,
                "HTTPSConnection",
                return_value=redirect_connection,
            ) as redirect_factory:
                with self.assertRaisesRegex(MODULE.GooglePlayApiError, "HTTP 302"):
                    MODULE.GooglePlayTransport().request("GET", "/redirect")

        redirect_factory.assert_called_once_with(
            "androidpublisher.googleapis.com", timeout=300
        )
        self.assertEqual(len(redirect_connection.requests), 1)

    def test_transport_bounds_responses_and_redacts_echoed_tokens(self) -> None:
        oversized = FakeHttpResponse(
            body=b"x" * (MODULE.MAX_RESPONSE_BYTES + 2),
        )
        oversized_connection = FakeHttpsConnection(oversized)
        with patch.dict(os.environ, {"GOOGLE_PLAY_ACCESS_TOKEN": "top-secret"}):
            with patch.object(
                MODULE.http.client,
                "HTTPSConnection",
                return_value=oversized_connection,
            ):
                with self.assertRaisesRegex(MODULE.GooglePlayApiError, "exceeded"):
                    MODULE.GooglePlayTransport().request("GET", "/oversized")

        self.assertEqual(oversized.read_sizes, [MODULE.MAX_RESPONSE_BYTES + 1])

        echoed_token = FakeHttpResponse(
            status=400,
            body=b'{"error":"Bearer top-secret was rejected"}',
            reason="Bad Request",
        )
        token_connection = FakeHttpsConnection(echoed_token)
        with patch.dict(os.environ, {"GOOGLE_PLAY_ACCESS_TOKEN": "top-secret"}):
            with patch.object(
                MODULE.http.client,
                "HTTPSConnection",
                return_value=token_connection,
            ):
                with self.assertRaises(MODULE.GooglePlayApiError) as raised:
                    MODULE.GooglePlayTransport().request("GET", "/echo-token")

        message = str(raised.exception)
        self.assertNotIn("top-secret", message)
        self.assertIn("[REDACTED]", message)

    def test_transport_treats_invalid_successful_commit_responses_as_unknown(self) -> None:
        cases = (
            ("empty", b""),
            ("truncated", b'{"id":'),
            ("wrong shape", b"[]"),
            ("empty object", b"{}"),
            ("missing identity", b'{"expiryTimeSeconds":"1"}'),
            ("wrong identity", b'{"id":"edit-2","expiryTimeSeconds":"1"}'),
            ("non-string identity", b'{"id":1,"expiryTimeSeconds":"1"}'),
            ("oversized", b"x" * (MODULE.MAX_RESPONSE_BYTES + 2)),
        )
        for label, body in cases:
            with self.subTest(label=label):
                response = FakeHttpResponse(body=body)
                connection = FakeHttpsConnection(response)
                with patch.dict(os.environ, {"GOOGLE_PLAY_ACCESS_TOKEN": "top-secret"}):
                    with patch.object(
                        MODULE.http.client,
                        "HTTPSConnection",
                        return_value=connection,
                    ):
                        with self.assertRaisesRegex(
                            MODULE.CommitOutcomeUnknown,
                            "unknown; do not retry automatically",
                        ):
                            MODULE.GooglePlayTransport().request(
                                "POST",
                                "/androidpublisher/v3/applications/tech.dongdongbh.mindwtr/edits/edit-1:commit",
                            )

                self.assertTrue(connection.closed)
                self.assertTrue(response.closed)

    def test_transport_accepts_commit_response_for_the_requested_edit(self) -> None:
        response = FakeHttpResponse(
            body=b'{"id":"edit-1","expiryTimeSeconds":"1"}',
        )
        connection = FakeHttpsConnection(response)
        with patch.dict(os.environ, {"GOOGLE_PLAY_ACCESS_TOKEN": "top-secret"}):
            with patch.object(
                MODULE.http.client,
                "HTTPSConnection",
                return_value=connection,
            ):
                result = MODULE.GooglePlayTransport().request(
                    "POST",
                    "/androidpublisher/v3/applications/tech.dongdongbh.mindwtr/edits/edit-1:commit",
                )

        self.assertEqual(result["id"], "edit-1")

    def test_transport_keeps_verified_commit_rejections_definite(self) -> None:
        response = FakeHttpResponse(
            status=400,
            body=b'{"error":"commit rejected"}',
            reason="Bad Request",
        )
        connection = FakeHttpsConnection(response)
        with patch.dict(os.environ, {"GOOGLE_PLAY_ACCESS_TOKEN": "top-secret"}):
            with patch.object(
                MODULE.http.client,
                "HTTPSConnection",
                return_value=connection,
            ):
                with self.assertRaisesRegex(MODULE.GooglePlayApiError, "HTTP 400"):
                    MODULE.GooglePlayTransport().request(
                        "POST",
                        "/androidpublisher/v3/applications/tech.dongdongbh.mindwtr/edits/edit-1:commit",
                    )

    def test_validates_every_local_input_before_creating_edit(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            plan = make_plan(Path(temp_dir))
            plan["listingAssets"][0]["path"] = str(Path(temp_dir) / "missing.png")
            transport = FakeTransport()

            with self.assertRaisesRegex(ValueError, "listing asset"):
                MODULE.publish_release(plan, transport)

        self.assertEqual(transport.calls, [])

    def test_mutations_are_ordered_and_stable_tracks_share_one_commit(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            transport = FakeTransport()
            result = MODULE.publish_release(make_plan(Path(temp_dir)), transport)

        operations = [(call["method"], call["path"]) for call in transport.calls]
        self.assertEqual(
            operations,
            [
                ("POST", "/androidpublisher/v3/applications/tech.dongdongbh.mindwtr/edits"),
                (
                    "POST",
                    "/upload/androidpublisher/v3/applications/tech.dongdongbh.mindwtr/edits/edit-1/bundles?uploadType=media",
                ),
                (
                    "DELETE",
                    "/androidpublisher/v3/applications/tech.dongdongbh.mindwtr/edits/edit-1/listings/en-US/phoneScreenshots",
                ),
                (
                    "POST",
                    "/upload/androidpublisher/v3/applications/tech.dongdongbh.mindwtr/edits/edit-1/listings/en-US/phoneScreenshots?uploadType=media",
                ),
                (
                    "PUT",
                    "/androidpublisher/v3/applications/tech.dongdongbh.mindwtr/edits/edit-1/listings/en-US",
                ),
                (
                    "PUT",
                    "/androidpublisher/v3/applications/tech.dongdongbh.mindwtr/edits/edit-1/tracks/production",
                ),
                (
                    "PUT",
                    "/androidpublisher/v3/applications/tech.dongdongbh.mindwtr/edits/edit-1/tracks/beta",
                ),
                (
                    "PUT",
                    "/androidpublisher/v3/applications/tech.dongdongbh.mindwtr/edits/edit-1/tracks/internal",
                ),
                (
                    "POST",
                    "/androidpublisher/v3/applications/tech.dongdongbh.mindwtr/edits/edit-1:commit",
                ),
            ],
        )
        self.assertEqual(result["versionCode"], 42)
        self.assertEqual(result["tracks"], ["production", "beta", "internal"])
        self.assertTrue(result["committed"])

        track_calls = [
            call for call in transport.calls if call["method"] == "PUT" and "/tracks/" in call["path"]
        ]
        for call in track_calls:
            self.assertEqual(call["json_body"]["releases"][0]["versionCodes"], ["42"])
        listing_call = next(
            call
            for call in transport.calls
            if call["method"] == "PUT" and "/listings/en-US" in call["path"]
        )
        self.assertEqual(listing_call["json_body"]["language"], "en-US")

    def test_staged_publish_validates_existing_state_but_sends_only_new_release(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            plan = make_plan(Path(temp_dir))
            plan["tracks"][0]["status"] = "inProgress"
            plan["tracks"][0]["userFraction"] = 0.05
            transport = FakeTransport()
            previous_release = {
                "name": "1.3.1",
                "versionCodes": ["41"],
                "status": "completed",
                "releaseNotes": [{"language": "en-US", "text": "Previous"}],
                "countryTargeting": {"countries": ["US"], "includeRestOfWorld": True},
            }
            transport.production_track = {
                "track": "production",
                "releases": [json.loads(json.dumps(previous_release))],
            }

            MODULE.publish_release(plan, transport)

        operations = [(call["method"], call["path"]) for call in transport.calls]
        self.assertEqual(operations[0][0], "POST")
        self.assertEqual(operations[1][0], "GET")
        self.assertTrue(operations[1][1].endswith("/tracks/production"))
        bundle_index = next(
            index for index, (_, path) in enumerate(operations) if "/bundles?" in path
        )
        self.assertGreater(bundle_index, 1)
        production_call = next(
            call
            for call in transport.calls
            if call["method"] == "PUT" and str(call["path"]).endswith("/tracks/production")
        )
        releases = production_call["json_body"]["releases"]
        self.assertEqual(releases[0]["versionCodes"], ["42"])
        self.assertEqual(releases[0]["status"], "inProgress")
        self.assertEqual(releases[0]["userFraction"], 0.05)
        self.assertEqual(len(releases), 1)
        self.assertEqual(transport.production_track["releases"], [previous_release])

    def test_staged_publish_rejects_unfinished_prior_rollout_before_upload(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            plan = make_plan(Path(temp_dir))
            plan["tracks"][0]["status"] = "inProgress"
            plan["tracks"][0]["userFraction"] = 0.05
            transport = FakeTransport()
            transport.production_track = {
                "track": "production",
                "releases": [
                    {
                        "name": "1.3.1",
                        "versionCodes": ["41"],
                        "status": "inProgress",
                        "userFraction": 0.25,
                    }
                ],
            }

            with self.assertRaisesRegex(MODULE.GooglePlayApiError, "unfinished"):
                MODULE.publish_release(plan, transport)

        self.assertFalse(any("/bundles" in str(call["path"]) for call in transport.calls))
        self.assertEqual(transport.calls[-1]["method"], "DELETE")

    def test_staged_publish_accepts_halted_predecessor_without_resubmitting_prior_releases(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            plan = make_plan(Path(temp_dir))
            plan["tracks"][0]["status"] = "inProgress"
            plan["tracks"][0]["userFraction"] = 0.05
            transport = FakeTransport()
            completed_fallback = {
                "name": "1.3.0",
                "versionCodes": ["40"],
                "status": "completed",
                "releaseNotes": [{"language": "en-US", "text": "Fallback"}],
            }
            transport.production_track = {
                "track": "production",
                "releases": [
                    json.loads(json.dumps(completed_fallback)),
                    {
                        "name": "1.3.1",
                        "versionCodes": ["41"],
                        "status": "halted",
                        "userFraction": 0.25,
                        "releaseNotes": [{"language": "en-US", "text": "Stopped"}],
                    },
                ],
            }
            original_track = json.loads(json.dumps(transport.production_track))

            MODULE.publish_release(plan, transport)

        self.assertTrue(any("/bundles" in str(call["path"]) for call in transport.calls))
        production_call = next(
            call
            for call in transport.calls
            if call["method"] == "PUT" and str(call["path"]).endswith("/tracks/production")
        )
        releases = production_call["json_body"]["releases"]
        self.assertEqual([release["versionCodes"] for release in releases], [["42"]])
        self.assertEqual(transport.production_track, original_track)

    def test_pre_commit_failure_deletes_the_edit(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            transport = FakeTransport()
            transport.fail_track = True

            with self.assertRaisesRegex(MODULE.GooglePlayApiError, "primary track failure"):
                MODULE.publish_release(make_plan(Path(temp_dir)), transport)

        self.assertEqual(transport.calls[-1]["method"], "DELETE")
        self.assertTrue(str(transport.calls[-1]["path"]).endswith("/edit-1"))

    def test_uploaded_version_mismatch_deletes_the_edit(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            transport = FakeTransport()
            transport.uploaded_version_code = "41"

            with self.assertRaisesRegex(MODULE.GooglePlayApiError, "expected 42"):
                MODULE.publish_release(make_plan(Path(temp_dir)), transport)

        self.assertEqual(transport.calls[-1]["method"], "DELETE")

    def test_confirmed_commit_http_rejection_deletes_the_edit(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            transport = FakeTransport()
            transport.reject_commit = True

            with self.assertRaisesRegex(MODULE.GooglePlayApiError, "HTTP 400"):
                MODULE.publish_release(make_plan(Path(temp_dir)), transport)

        self.assertEqual(transport.calls[-2]["method"], "POST")
        self.assertTrue(str(transport.calls[-2]["path"]).endswith(":commit"))
        self.assertEqual(transport.calls[-1]["method"], "DELETE")

    def test_cleanup_failure_does_not_replace_the_primary_failure(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            transport = FakeTransport()
            transport.fail_track = True
            transport.fail_cleanup = True

            with self.assertRaisesRegex(MODULE.GooglePlayApiError, "primary track failure") as raised:
                MODULE.publish_release(make_plan(Path(temp_dir)), transport)

        self.assertTrue(any("cleanup failure" in note for note in raised.exception.__notes__))

    def test_commit_timeout_preserves_unknown_outcome_and_attempts_cleanup(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            transport = FakeTransport()
            transport.timeout_commit = True

            with self.assertRaisesRegex(
                MODULE.CommitOutcomeUnknown,
                "unknown; do not retry automatically",
            ) as raised:
                MODULE.publish_release(make_plan(Path(temp_dir)), transport)

        self.assertEqual(transport.calls[-2]["method"], "POST")
        self.assertTrue(str(transport.calls[-2]["path"]).endswith(":commit"))
        self.assertEqual(transport.calls[-1]["method"], "DELETE")
        self.assertNotIn("rollback", str(raised.exception).lower())

    def test_unknown_commit_cleanup_failure_is_a_secondary_note(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            transport = FakeTransport()
            transport.timeout_commit = True
            transport.fail_cleanup = True

            with self.assertRaises(MODULE.CommitOutcomeUnknown) as raised:
                MODULE.publish_release(make_plan(Path(temp_dir)), transport)

        self.assertIn("unknown", str(raised.exception))
        self.assertTrue(
            any("cleanup failure" in note for note in raised.exception.__notes__)
        )

    def test_reads_max_version_code_and_cleans_up_read_edit(self) -> None:
        transport = FakeTransport()

        maximum = MODULE.read_max_version_code("tech.dongdongbh.mindwtr", transport)

        self.assertEqual(maximum, 19)
        self.assertEqual(transport.calls[-1]["method"], "DELETE")

    def test_read_only_lookup_survives_a_failed_edit_cleanup(self) -> None:
        transport = FakeTransport()
        transport.fail_cleanup = True
        stderr = io.StringIO()

        with redirect_stderr(stderr):
            maximum, releases = MODULE.read_track_version_codes("tech.dongdongbh.mindwtr", transport)

        self.assertEqual(maximum, 19)
        self.assertTrue(releases)
        self.assertEqual(transport.calls[-1]["method"], "DELETE")
        self.assertIn("cleanup failed", stderr.getvalue())

    def test_rollout_status_is_read_only_and_deletes_the_edit(self) -> None:
        transport = FakeTransport()

        result = MODULE.control_rollout(
            "tech.dongdongbh.mindwtr",
            42,
            "status",
            None,
            transport,
        )

        operations = [(call["method"], call["path"]) for call in transport.calls]
        self.assertEqual(
            operations,
            [
                ("POST", "/androidpublisher/v3/applications/tech.dongdongbh.mindwtr/edits"),
                (
                    "GET",
                    "/androidpublisher/v3/applications/tech.dongdongbh.mindwtr/edits/edit-1/tracks/production",
                ),
                ("DELETE", "/androidpublisher/v3/applications/tech.dongdongbh.mindwtr/edits/edit-1"),
            ],
        )
        self.assertEqual(result["status"], "inProgress")
        self.assertEqual(result["percentage"], 5.0)
        self.assertFalse(result["committed"])
        self.assertFalse(any("/bundles" in str(call["path"]) for call in transport.calls))

    def test_rollout_status_without_version_code_reports_whether_production_is_open(self) -> None:
        cases = (
            ("inProgress", 0.05, True, 5.0),
            ("draft", None, True, None),
            ("halted", 0.2, False, 20.0),
            ("completed", None, False, None),
        )
        for status, fraction, expected_open, expected_percentage in cases:
            with self.subTest(status=status):
                transport = FakeTransport()
                target = transport.production_track["releases"][1]
                target["status"] = status
                if fraction is None:
                    target.pop("userFraction", None)
                else:
                    target["userFraction"] = fraction

                result = MODULE.control_rollout(
                    "tech.dongdongbh.mindwtr",
                    None,
                    "status",
                    None,
                    transport,
                )

                self.assertEqual(result["versionCode"], 42)
                self.assertEqual(result["status"], status)
                self.assertEqual(result["open"], expected_open)
                self.assertEqual(result["percentage"], expected_percentage)
                self.assertFalse(result["committed"])
                self.assertEqual(transport.calls[-1]["method"], "DELETE")
                self.assertFalse(
                    any(call["method"] in {"PUT", "POST"} and "/tracks/" in str(call["path"])
                        for call in transport.calls)
                )

    def test_rollout_status_reports_an_empty_production_track_instead_of_failing(self) -> None:
        transport = FakeTransport()
        transport.production_track["releases"] = []

        result = MODULE.control_rollout(
            "tech.dongdongbh.mindwtr",
            None,
            "status",
            None,
            transport,
        )


        self.assertIsNone(result["versionCode"])
        self.assertEqual(result["status"], "none")
        self.assertFalse(result["open"])
        self.assertFalse(result["committed"])
        self.assertEqual(transport.calls[-1]["method"], "DELETE")

        empty = FakeTransport()
        empty.production_track["releases"] = []
        with self.assertRaises(MODULE.GooglePlayApiError):
            MODULE.control_rollout("tech.dongdongbh.mindwtr", None, "auto", None, empty)

    def test_rollout_mutations_still_require_an_exact_version_code(self) -> None:
        for action in ("increase", "halt", "resume", "finalize"):
            with self.subTest(action=action):
                transport = FakeTransport()
                with self.assertRaises(ValueError):
                    MODULE.control_rollout(
                        "tech.dongdongbh.mindwtr",
                        None,
                        action,
                        20 if action == "increase" else None,
                        transport,
                    )
                self.assertEqual(transport.calls, [])

    def test_rollout_status_cli_discovers_production_without_a_version_code(self) -> None:
        transport = FakeTransport()
        with tempfile.TemporaryDirectory() as directory:
            result_path = Path(directory) / "status.json"
            with patch.object(MODULE, "GooglePlayTransport", return_value=transport):
                with patch.dict(os.environ, {"GOOGLE_PLAY_ACCESS_TOKEN": "top-secret"}):
                    exit_code = MODULE.main(
                        [
                            "rollout",
                            "--package",
                            "tech.dongdongbh.mindwtr",
                            "--action",
                            "status",
                            "--result",
                            str(result_path),
                        ]
                    )
            self.assertEqual(exit_code, 0)
            result = json.loads(result_path.read_text(encoding="utf-8"))
        self.assertEqual(result["versionCode"], 42)
        self.assertTrue(result["open"])
        self.assertFalse(result["committed"])

    def test_rollout_increase_preserves_target_metadata_and_omits_unrelated_releases(self) -> None:
        transport = FakeTransport()
        original_releases = json.loads(json.dumps(transport.production_track["releases"]))

        result = MODULE.control_rollout(
            "tech.dongdongbh.mindwtr",
            42,
            "increase",
            25,
            transport,
        )

        track_call = next(
            call
            for call in transport.calls
            if call["method"] == "PUT" and str(call["path"]).endswith("/tracks/production")
        )
        releases = track_call["json_body"]["releases"]
        self.assertEqual(len(releases), 1)
        self.assertEqual(
            {key: value for key, value in releases[0].items() if key != "userFraction"},
            {key: value for key, value in original_releases[1].items() if key != "userFraction"},
        )
        self.assertEqual(releases[0]["userFraction"], 0.25)
        self.assertEqual(transport.production_track["releases"], original_releases)
        self.assertEqual(result["percentage"], 25.0)
        self.assertTrue(result["committed"])
        self.assertFalse(any("/bundles" in str(call["path"]) for call in transport.calls))

    def test_rollout_halt_resume_and_finalize_state_transitions(self) -> None:
        cases = (
            ("halt", "inProgress", 0.05, "halted", 0.05),
            ("resume", "halted", 0.05, "inProgress", 0.05),
            ("finalize", "halted", 0.05, "completed", None),
        )
        for action, initial_status, initial_fraction, expected_status, expected_fraction in cases:
            with self.subTest(action=action):
                transport = FakeTransport()
                target = transport.production_track["releases"][1]
                target["status"] = initial_status
                target["userFraction"] = initial_fraction

                result = MODULE.control_rollout(
                    "tech.dongdongbh.mindwtr",
                    42,
                    action,
                    None,
                    transport,
                )

                track_call = next(
                    call for call in transport.calls if call["method"] == "PUT"
                )
                updated = track_call["json_body"]["releases"][0]
                self.assertEqual(updated["status"], expected_status)
                if expected_fraction is None:
                    self.assertNotIn("userFraction", updated)
                    self.assertIsNone(result["percentage"])
                else:
                    self.assertEqual(updated["userFraction"], expected_fraction)
                    self.assertEqual(result["percentage"], expected_fraction * 100)

    def test_automatic_rollout_advances_one_stage_and_discovers_latest_production_version(self) -> None:
        cases = (
            (0.05, "increase", 20.0, "inProgress"),
            (0.20, "increase", 50.0, "inProgress"),
            (0.50, "finalize", None, "completed"),
        )
        for initial_fraction, decision, expected_percentage, expected_status in cases:
            with self.subTest(initial_fraction=initial_fraction):
                transport = FakeTransport()
                target = transport.production_track["releases"][1]
                target["userFraction"] = initial_fraction

                result = MODULE.control_rollout(
                    "tech.dongdongbh.mindwtr",
                    None,
                    "auto",
                    None,
                    transport,
                )

                self.assertEqual(result["versionCode"], 42)
                self.assertEqual(result["decision"], decision)
                self.assertEqual(result["percentage"], expected_percentage)
                self.assertEqual(result["status"], expected_status)
                self.assertTrue(result["committed"])
                self.assertEqual(
                    len([call for call in transport.calls if call["method"] == "PUT"]),
                    1,
                )

    def test_automatic_rollout_treats_paused_complete_and_waiting_states_as_no_ops(self) -> None:
        cases = (
            ("halted", 0.20, "paused"),
            ("completed", None, "complete"),
            ("draft", None, "waiting"),
        )
        for status, fraction, decision in cases:
            with self.subTest(status=status):
                transport = FakeTransport()
                target = transport.production_track["releases"][1]
                target["status"] = status
                if fraction is None:
                    target.pop("userFraction", None)
                else:
                    target["userFraction"] = fraction

                result = MODULE.control_rollout(
                    "tech.dongdongbh.mindwtr",
                    None,
                    "auto",
                    None,
                    transport,
                )

                self.assertEqual(result["decision"], decision)
                self.assertFalse(result["committed"])
                self.assertFalse(any(call["method"] == "PUT" for call in transport.calls))
                self.assertEqual(transport.calls[-1]["method"], "DELETE")

    def test_automatic_rollout_rejects_unexpected_percentage_without_mutation(self) -> None:
        transport = FakeTransport()
        transport.production_track["releases"][1]["userFraction"] = 0.10

        with self.assertRaisesRegex(MODULE.GooglePlayApiError, "automatic 5, 20, 50"):
            MODULE.control_rollout(
                "tech.dongdongbh.mindwtr",
                None,
                "auto",
                None,
                transport,
            )

        self.assertFalse(any(call["method"] == "PUT" for call in transport.calls))
        self.assertEqual(transport.calls[-1]["method"], "DELETE")

    def test_rollout_rejects_invalid_or_decreasing_mutations_before_put(self) -> None:
        cases = (
            ("increase", None, "percentage is required", False),
            ("increase", 5, "greater than", True),
            ("increase", float("nan"), "finite", False),
            ("halt", 20, "only valid for increase", False),
        )
        for action, percentage, message, opened_edit in cases:
            with self.subTest(action=action, percentage=percentage):
                transport = FakeTransport()
                with self.assertRaisesRegex(ValueError, message):
                    MODULE.control_rollout(
                        "tech.dongdongbh.mindwtr",
                        42,
                        action,
                        percentage,
                        transport,
                    )
                self.assertFalse(any(call["method"] == "PUT" for call in transport.calls))
                if opened_edit:
                    self.assertEqual(transport.calls[-1]["method"], "DELETE")
                else:
                    self.assertEqual(transport.calls, [])

    def test_rollout_rejects_mismatched_ambiguous_superseded_and_unsupported_targets(self) -> None:
        cases = (
            ("mismatched", "mismatched"),
            ("ambiguous", "ambiguous"),
            ("multi-code ambiguous", "ambiguous"),
            ("superseded", "superseded"),
            ("unsupported", "unsupported"),
        )
        for case, expected_message in cases:
            with self.subTest(case=case):
                transport = FakeTransport()
                if case == "mismatched":
                    transport.production_track["track"] = "beta"
                elif case == "ambiguous":
                    transport.production_track["releases"].append(
                        {"versionCodes": ["42"], "status": "inProgress", "userFraction": 0.05}
                    )
                elif case == "multi-code ambiguous":
                    transport.production_track["releases"][1]["versionCodes"] = ["42", "44"]
                elif case == "superseded":
                    transport.production_track["releases"].append(
                        {"versionCodes": ["43"], "status": "completed"}
                    )
                else:
                    transport.production_track["releases"][1]["status"] = "draft"

                with self.assertRaisesRegex(
                    (ValueError, MODULE.GooglePlayApiError),
                    expected_message,
                ):
                    MODULE.control_rollout(
                        "tech.dongdongbh.mindwtr",
                        42,
                        "increase",
                        25,
                        transport,
                    )
                self.assertFalse(any(call["method"] == "PUT" for call in transport.calls))
                self.assertEqual(transport.calls[-1]["method"], "DELETE")

    def test_rollout_cli_writes_status_result_without_upload(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            result_path = Path(temp_dir) / "rollout.json"
            transport = FakeTransport()

            with patch.object(MODULE, "GooglePlayTransport", return_value=transport):
                with patch.dict(os.environ, {"GOOGLE_PLAY_ACCESS_TOKEN": "top-secret"}):
                    exit_code = MODULE.main(
                        [
                            "rollout",
                            "--package",
                            "tech.dongdongbh.mindwtr",
                            "--version-code",
                            "42",
                            "--action",
                            "status",
                            "--result",
                            str(result_path),
                        ]
                    )

            result = json.loads(result_path.read_text(encoding="utf-8"))

        self.assertEqual(exit_code, 0)
        self.assertEqual(result["versionCode"], 42)
        self.assertEqual(result["status"], "inProgress")
        self.assertFalse(result["committed"])
        self.assertFalse(any("/bundles" in str(call["path"]) for call in transport.calls))

    def test_automatic_rollout_cli_discovers_and_advances_without_upload(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            result_path = Path(temp_dir) / "rollout.json"
            transport = FakeTransport()

            with patch.object(MODULE, "GooglePlayTransport", return_value=transport):
                with patch.dict(os.environ, {"GOOGLE_PLAY_ACCESS_TOKEN": "top-secret"}):
                    exit_code = MODULE.main(
                        [
                            "auto-rollout",
                            "--package",
                            "tech.dongdongbh.mindwtr",
                            "--result",
                            str(result_path),
                        ]
                    )

            result = json.loads(result_path.read_text(encoding="utf-8"))

        self.assertEqual(exit_code, 0)
        self.assertEqual(result["versionCode"], 42)
        self.assertEqual(result["decision"], "increase")
        self.assertEqual(result["percentage"], 20.0)
        self.assertFalse(any("/bundles" in str(call["path"]) for call in transport.calls))

    def test_rollout_unknown_commit_is_not_retried_and_cleanup_is_attempted(self) -> None:
        transport = FakeTransport()
        transport.timeout_commit = True

        with self.assertRaisesRegex(
            MODULE.CommitOutcomeUnknown,
            "unknown; do not retry automatically",
        ):
            MODULE.control_rollout(
                "tech.dongdongbh.mindwtr",
                42,
                "increase",
                25,
                transport,
            )

        commit_calls = [
            call for call in transport.calls if str(call["path"]).endswith(":commit")
        ]
        self.assertEqual(len(commit_calls), 1)
        self.assertEqual(transport.calls[-1]["method"], "DELETE")

    def test_publish_cli_writes_a_non_secret_result_file(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            plan_path = root / "plan.json"
            result_path = root / "result.json"
            plan_path.write_text(json.dumps(make_plan(root)), encoding="utf-8")
            transport = FakeTransport()

            with patch.object(MODULE, "GooglePlayTransport", return_value=transport):
                with patch.dict(os.environ, {"GOOGLE_PLAY_ACCESS_TOKEN": "top-secret"}):
                    exit_code = MODULE.main(
                        ["publish", "--plan", str(plan_path), "--result", str(result_path)]
                    )

            result_text = result_path.read_text(encoding="utf-8")

        self.assertEqual(exit_code, 0)
        self.assertNotIn("top-secret", result_text)
        self.assertEqual(json.loads(result_text)["versionCode"], 42)

    def test_publish_cli_distinguishes_result_recording_failure_after_commit(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            plan_path = root / "plan.json"
            result_path = root / "result.json"
            plan_path.write_text(json.dumps(make_plan(root)), encoding="utf-8")
            transport = FakeTransport()
            stderr = io.StringIO()

            with patch.object(MODULE, "GooglePlayTransport", return_value=transport):
                with patch.object(
                    MODULE,
                    "_write_result",
                    side_effect=OSError("disk full"),
                ):
                    with patch.dict(
                        os.environ,
                        {"GOOGLE_PLAY_ACCESS_TOKEN": "top-secret"},
                    ):
                        with redirect_stderr(stderr):
                            exit_code = MODULE.main(
                                [
                                    "publish",
                                    "--plan",
                                    str(plan_path),
                                    "--result",
                                    str(result_path),
                                ]
                            )

        self.assertEqual(exit_code, 1)
        self.assertIn(
            "publication succeeded, but recording the local result failed",
            stderr.getvalue(),
        )
        self.assertIn("disk full", stderr.getvalue())
        self.assertEqual(transport.calls[-1]["method"], "POST")
        self.assertTrue(str(transport.calls[-1]["path"]).endswith(":commit"))

    def test_cli_prints_redacted_secondary_unknown_cleanup_notes(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            plan_path = root / "plan.json"
            result_path = root / "result.json"
            plan_path.write_text(json.dumps(make_plan(root)), encoding="utf-8")
            transport = FakeTransport()
            transport.timeout_commit = True
            transport.fail_cleanup = True
            transport.cleanup_message = "cleanup echoed top-secret"
            stderr = io.StringIO()

            with patch.object(MODULE, "GooglePlayTransport", return_value=transport):
                with patch.dict(os.environ, {"GOOGLE_PLAY_ACCESS_TOKEN": "top-secret"}):
                    with redirect_stderr(stderr):
                        exit_code = MODULE.main(
                            [
                                "publish",
                                "--plan",
                                str(plan_path),
                                "--result",
                                str(result_path),
                            ]
                        )

        output = stderr.getvalue()
        self.assertEqual(exit_code, 1)
        self.assertIn("unknown; do not retry automatically", output)
        self.assertIn("cleanup also failed", output)
        self.assertIn("[REDACTED]", output)
        self.assertNotIn("top-secret", output)

    def test_max_version_code_cli_writes_its_result_file(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            result_path = Path(temp_dir) / "result.json"
            transport = FakeTransport()

            with patch.object(MODULE, "GooglePlayTransport", return_value=transport):
                with patch.dict(os.environ, {"GOOGLE_PLAY_ACCESS_TOKEN": "top-secret"}):
                    exit_code = MODULE.main(
                        [
                            "max-version-code",
                            "--package",
                            "tech.dongdongbh.mindwtr",
                            "--result",
                            str(result_path),
                        ]
                    )

            result = json.loads(result_path.read_text(encoding="utf-8"))

        self.assertEqual(exit_code, 0)
        self.assertEqual(result["maxVersionCode"], 19)
        self.assertTrue(result["releases"])
        for release in result["releases"]:
            self.assertEqual(set(release), {"track", "name", "versionCodes"})
            self.assertTrue(all(isinstance(code, int) for code in release["versionCodes"]))
        self.assertEqual(
            max(code for release in result["releases"] for code in release["versionCodes"]),
            19,
        )
        self.assertEqual(transport.calls[-1]["method"], "DELETE")


if __name__ == "__main__":
    unittest.main()
