import base64
import json
from pathlib import Path
import re
import runpy
import struct
import zlib

module = runpy.run_path(str(Path(__file__).with_name("stage-reminder-response-library.py")))
library = "abcdefab-cdef-4abc-8abc-abcdefabcdef"
prefix = f"mindwtr-native:tech.dongdongbh.mindwtr.native-ui.{library}:"
now = 1_800_000_000.0

seed = json.loads(zlib.decompress(base64.b64decode(module["packed_seed"]()), -15))
assert [task["id"] for task in seed["tasks"]] == ["task452-preview"]
assert set(seed) == {"tasks", "projects", "sections", "areas", "people", "settings"}

for kind in module["KINDS"]:
    document = json.loads(module["inbox_bytes"](kind, library, now))
    assert set(document) == {"version", "namespace", "nextSequence", "active", "tombstones"}
    assert document["version"] == 1 and document["tombstones"] == []
    assert document["namespace"] == f"tech.dongdongbh.mindwtr.native-ui.{library}"
    assert document["nextSequence"] == len(document["active"]) + 1
    ids = set()
    for sequence, record in enumerate(document["active"], start=1):
        assert set(record) == {"sequence", "stage", "response"} and record["sequence"] == sequence
        assert record["stage"] == "captured"
        response = record["response"]
        assert set(response) == {"requestID", "notificationIdentifier", "action", "deliveredAtBits", "requestedAtMs", "payloadJSON"}
        assert response["action"] == "open"
        assert re.fullmatch(r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}", response["requestID"])
        ids.add(response["requestID"])
        assert re.fullmatch(re.escape(prefix) + r"[1-9][0-9]*", response["notificationIdentifier"])
        assert re.fullmatch(r"[0-9a-f]{16}", response["deliveredAtBits"])
        delivered = struct.unpack(">d", bytes.fromhex(response["deliveredAtBits"]))[0]
        assert abs(delivered + module["APPLE_EPOCH_OFFSET"] - now) < 1
        payload = json.loads(response["payloadJSON"])
        assert payload["notificationId"] == response["notificationIdentifier"]
        assert payload["actionIdentifier"] == "open"
        assert set(payload) <= {"notificationId", "actionIdentifier", "kind", "taskId", "projectId", "context"}
        assert all(isinstance(value, str) for value in payload.values())
    assert len(ids) == len(document["active"])
    last = json.loads(document["active"][-1]["response"]["payloadJSON"])
    assert last["taskId"] == "task452-preview"
    if kind == "REVIEW":
        assert last["kind"] == "task-review"
    if kind.startswith("LONG"):
        first = json.loads(document["active"][0]["response"]["payloadJSON"])
        field = {"LONGTASK": "taskId", "LONGPROJECT": "projectId", "LONGCONTEXT": "context"}[kind]
        assert len(first[field].encode("utf-16-le")) // 2 == 501

for bad in [("TASK", library.upper()), ("OTHER", library), ("TASK", "not-a-uuid")]:
    try:
        module["stage"]("sim", "bundle", bad[1], bad[0])
    except SystemExit as refusal:
        assert str(refusal).startswith("STAGE-FAIL")
    else:
        raise AssertionError("Invalid staging input accepted")
print("PASS: inbox records match the native decoder shape for all five kinds; seed round-trips; bad input refused")
