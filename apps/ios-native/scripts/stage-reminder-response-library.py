import base64
import json
import os
from pathlib import Path
import re
import struct
import subprocess
import sys
import time
import uuid
import zlib

KINDS = ("TASK", "REVIEW", "LONGTASK", "LONGPROJECT", "LONGCONTEXT")
TASK_ID = "task452-preview"
SEED_TIMESTAMP = "2026-01-05T09:00:00.000Z"
APPLE_EPOCH_OFFSET = 978_307_200
UNSUPPORTED_LENGTH = 501


def namespace(library):
    return "tech.dongdongbh.mindwtr.native-ui." + library


def seed_document():
    task = {"id": TASK_ID, "title": "Task452 response preview", "status": "next", "tags": [], "contexts": ["@office"],
            "isFocusedToday": True, "createdAt": SEED_TIMESTAMP, "updatedAt": SEED_TIMESTAMP}
    return {"tasks": [task], "projects": [], "sections": [], "areas": [], "people": [], "settings": {}}


def packed_seed():
    raw = json.dumps(seed_document(), sort_keys=True, separators=(",", ":")).encode()
    deflate = zlib.compressobj(9, zlib.DEFLATED, -15)
    return base64.b64encode(deflate.compress(raw) + deflate.flush()).decode()


def open_payloads(kind, library):
    def payload(number, **fields):
        return {"notificationId": f"mindwtr-native:{namespace(library)}:{number}", "actionIdentifier": "open", **fields}
    valid = payload(452, taskId=TASK_ID)
    unsupported = {
        "LONGTASK": payload(451, taskId="t" * UNSUPPORTED_LENGTH),
        "LONGPROJECT": payload(451, projectId="p" * UNSUPPORTED_LENGTH),
        "LONGCONTEXT": payload(451, kind="context-automation", context="@" + "c" * (UNSUPPORTED_LENGTH - 1)),
    }
    if kind == "TASK":
        return [valid]
    if kind == "REVIEW":
        return [payload(452, kind="task-review", taskId=TASK_ID)]
    return [unsupported[kind], valid]


def inbox_document(kind, library, now):
    active = []
    for sequence, payload in enumerate(open_payloads(kind, library), start=1):
        delivered = now - APPLE_EPOCH_OFFSET + sequence / 1000
        active.append({"sequence": sequence, "stage": "captured", "response": {
            "requestID": str(uuid.uuid4()),
            "notificationIdentifier": payload["notificationId"],
            "action": "open",
            "deliveredAtBits": struct.pack(">d", delivered).hex(),
            "requestedAtMs": int(now * 1000) + sequence,
            "payloadJSON": json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False),
        }})
    return {"version": 1, "namespace": namespace(library), "nextSequence": len(active) + 1,
            "active": active, "tombstones": []}


def inbox_bytes(kind, library, now):
    document = inbox_document(kind, library, now)
    return json.dumps(document, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()


def simctl(*arguments, environment=None, check=True):
    return subprocess.run(["xcrun", "simctl", *arguments], env=environment, check=check,
                          capture_output=True, text=True).stdout.strip()


def seed_library(simulator, bundle, library, directory):
    environment = {**os.environ, "SIMCTL_CHILD_MINDWTR_UI_TEST_SEED": packed_seed()}
    simctl("launch", "--terminate-running-process", simulator, bundle, "--native-ui-test-library", library,
           "--native-no-startup-prompts", "-AppleLanguages", "(en-US)", "-AppleLocale", "en_US", environment=environment)
    marker = directory / "ui-test-seed.done"
    deadline = time.monotonic() + 90
    while not marker.is_file() and time.monotonic() < deadline:
        time.sleep(0.5)
    time.sleep(2)
    simctl("terminate", simulator, bundle, check=False)
    if not marker.is_file():
        raise SystemExit("STAGE-FAIL seed launch did not finish")


def stage(simulator, bundle, library, kind):
    if kind not in KINDS:
        raise SystemExit("STAGE-FAIL kind must be one of " + ",".join(KINDS))
    if not re.fullmatch(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", library):
        raise SystemExit("STAGE-FAIL library must be a canonical lowercase UUID")
    simctl("terminate", simulator, bundle, check=False)
    data = Path(simctl("get_app_container", simulator, bundle, "data"))
    if not re.search(r"/data/Containers/Data/Application/[0-9A-F-]{36}$", str(data)):
        raise SystemExit("STAGE-FAIL unexpected data container")
    directory = data / "Library/Application Support/NativeUITests" / library
    if directory.exists():
        raise SystemExit("STAGE-FAIL library already exists")
    seed_library(simulator, bundle, library, directory)
    responses = directory / "NotificationResponses"
    responses.mkdir(mode=0o700, exist_ok=True)
    with open(responses / "inbox.json", "xb") as file:
        file.write(inbox_bytes(kind, library, time.time()))
    print(f"STAGED {kind} {library} records={len(open_payloads(kind, library))}")


if __name__ == "__main__":
    if len(sys.argv) != 5:
        raise SystemExit("usage: stage-reminder-response-library.py SIMULATOR BUNDLE LIBRARY KIND")
    stage(*sys.argv[1:])
