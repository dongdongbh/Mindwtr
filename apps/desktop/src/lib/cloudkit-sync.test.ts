import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppData } from "@mindwtr/core";

const invoke = vi.hoisted(() => vi.fn());
const logInfo = vi.hoisted(() => vi.fn());
const logWarn = vi.hoisted(() => vi.fn());
const logError = vi.hoisted(() => vi.fn());

vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("./runtime", () => ({ isTauriRuntime: () => true }));
vi.mock("./app-log", () => ({ logInfo, logWarn, logError }));

import {
  CloudKitAttachmentNotFoundError,
  commitCloudKitChangeToken,
  fetchCloudKitAttachmentAsset,
  readRemoteCloudKit,
  writeRemoteCloudKit,
} from "./cloudkit-sync";

const CHANGE_TOKEN_KEY = "@mindwtr_cloudkit_change_token";
const TOKEN_RESET_KEY = "@mindwtr_cloudkit_token_reset_v1";
const RECORD_TYPES = {
  task: "MindwtrTask",
  project: "MindwtrProject",
  section: "MindwtrSection",
  area: "MindwtrArea",
  person: "MindwtrPerson",
  settings: "MindwtrSettings",
} as const;

const emptyChanges = (changeToken?: string) => ({
  records: {},
  deletedIDs: {},
  ...(changeToken ? { changeToken } : {}),
});

const fullFetchRecords: Record<string, Array<Record<string, unknown>>> = {
  [RECORD_TYPES.task]: [{ id: "task-1", title: "Remote task" }],
  [RECORD_TYPES.project]: [{ id: "project-1", title: "Remote project" }],
  [RECORD_TYPES.section]: [{ id: "section-1", title: "Remote section" }],
  [RECORD_TYPES.area]: [{ id: "area-1", name: "Remote area" }],
  [RECORD_TYPES.person]: [{ id: "person-1", name: "Remote person" }],
  [RECORD_TYPES.settings]: [
    { id: "settings", payload: { deviceId: "remote-device" } },
  ],
};

const installFullFetchMock = (nextToken = "token-after-full-fetch") => {
  invoke.mockImplementation(
    async (command: string, args?: Record<string, unknown>) => {
      if (command === "cloudkit_fetch_all_records") {
        return fullFetchRecords[String(args?.recordType)] ?? [];
      }
      if (command === "cloudkit_fetch_changes" && args?.changeToken === null) {
        return emptyChanges(nextToken);
      }
      throw new Error(`Unexpected CloudKit command: ${command}`);
    },
  );
};

describe("desktop CloudKit transport", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    commitCloudKitChangeToken();
    localStorage.clear();
    localStorage.setItem(TOKEN_RESET_KEY, "1");
    (
      window as unknown as { __TAURI_INTERNALS__: { invoke: typeof invoke } }
    ).__TAURI_INTERNALS__ = { invoke };
    Object.defineProperty(navigator, "platform", {
      configurable: true,
      value: "MacIntel",
    });
    Object.defineProperty(navigator, "userAgent", {
      configurable: true,
      value: "Mindwtr macOS",
    });
  });

  it("performs the initial full fetch and establishes an incremental token", async () => {
    installFullFetchMock();

    const data = await readRemoteCloudKit();

    expect(data).toMatchObject({
      tasks: [{ id: "task-1" }],
      projects: [{ id: "project-1" }],
      sections: [{ id: "section-1" }],
      areas: [{ id: "area-1" }],
      people: [{ id: "person-1" }],
      settings: { deviceId: "remote-device" },
    });
    expect(
      invoke.mock.calls.filter(
        ([command]) => command === "cloudkit_fetch_all_records",
      ),
    ).toHaveLength(6);
    expect(invoke).toHaveBeenCalledWith("cloudkit_fetch_changes", {
      changeToken: null,
    });
    expect(localStorage.getItem(CHANGE_TOKEN_KEY)).toBeNull();
    commitCloudKitChangeToken();
    expect(localStorage.getItem(CHANGE_TOKEN_KEY)).toBe(
      "token-after-full-fetch",
    );
  });

  it("returns no data for an empty incremental response and advances the token", async () => {
    localStorage.setItem(CHANGE_TOKEN_KEY, "token-before");
    invoke.mockResolvedValue(emptyChanges("token-after"));

    await expect(readRemoteCloudKit()).resolves.toBeNull();

    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith("cloudkit_fetch_changes", {
      changeToken: "token-before",
    });
    expect(localStorage.getItem(CHANGE_TOKEN_KEY)).toBe("token-before");
    commitCloudKitChangeToken();
    expect(localStorage.getItem(CHANGE_TOKEN_KEY)).toBe("token-after");
  });

  it("falls back to a full fetch when the incremental token expires", async () => {
    localStorage.setItem(CHANGE_TOKEN_KEY, "expired-token");
    invoke.mockImplementation(
      async (command: string, args?: Record<string, unknown>) => {
        if (
          command === "cloudkit_fetch_changes" &&
          args?.changeToken === "expired-token"
        ) {
          return { ...emptyChanges(), tokenExpired: true };
        }
        if (command === "cloudkit_fetch_all_records") {
          return fullFetchRecords[String(args?.recordType)] ?? [];
        }
        if (
          command === "cloudkit_fetch_changes" &&
          args?.changeToken === null
        ) {
          return emptyChanges("replacement-token");
        }
        throw new Error(`Unexpected CloudKit command: ${command}`);
      },
    );

    const data = await readRemoteCloudKit();

    expect(data?.tasks).toEqual([{ id: "task-1", title: "Remote task" }]);
    commitCloudKitChangeToken();
    expect(localStorage.getItem(CHANGE_TOKEN_KEY)).toBe("replacement-token");
    expect(logInfo).toHaveBeenCalledWith(
      "CloudKit change token expired; doing full fetch",
      { scope: "cloudkit" },
    );
  });

  it("fans writes out by record type, deletes purged records, and preserves the token on conflict", async () => {
    localStorage.setItem(CHANGE_TOKEN_KEY, "stable-token");
    const data = {
      tasks: [{ id: "task-1", purgedAt: "2026-08-05T12:00:00.000Z" }],
      projects: [{ id: "project-1", purgedAt: "2026-08-05T12:00:00.000Z" }],
      sections: [{ id: "section-1" }],
      areas: [{ id: "area-1" }],
      people: [{ id: "person-1" }],
      settings: { deviceId: "desktop-device" },
    } as unknown as AppData;
    invoke.mockImplementation(
      async (command: string, args?: Record<string, unknown>) => {
        if (command === "cloudkit_save_records") {
          return {
            conflictIDs:
              args?.recordType === RECORD_TYPES.task ? ["task-1"] : [],
          };
        }
        if (command === "cloudkit_delete_records") return true;
        throw new Error(`Unexpected CloudKit command: ${command}`);
      },
    );

    await writeRemoteCloudKit(data);

    const savedRecordTypes = invoke.mock.calls
      .filter(([command]) => command === "cloudkit_save_records")
      .map(([, args]) => args.recordType);
    const deletedRecords = invoke.mock.calls
      .filter(([command]) => command === "cloudkit_delete_records")
      .map(([, args]) => args);
    expect(savedRecordTypes).toEqual(Object.values(RECORD_TYPES));
    expect(deletedRecords).toEqual([
      { recordType: RECORD_TYPES.task, recordIds: ["task-1"] },
      { recordType: RECORD_TYPES.project, recordIds: ["project-1"] },
    ]);
    expect(
      invoke.mock.calls.some(
        ([command]) => command === "cloudkit_fetch_changes",
      ),
    ).toBe(false);
    expect(localStorage.getItem(CHANGE_TOKEN_KEY)).toBe("stable-token");
    expect(logWarn).toHaveBeenCalledWith(
      "CloudKit save had 1 conflicts (will resolve on next sync)",
      expect.objectContaining({ scope: "cloudkit" }),
    );
  });

  it("advances the token after a conflict-free write", async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === "cloudkit_save_records") return { conflictIDs: [] };
      if (command === "cloudkit_fetch_changes")
        return emptyChanges("token-after-write");
      throw new Error(`Unexpected CloudKit command: ${command}`);
    });
    const data = {
      tasks: [{ id: "task-1" }],
      projects: [],
      sections: [],
      areas: [],
      people: [],
      settings: {},
    } as unknown as AppData;

    await writeRemoteCloudKit(data);

    expect(invoke).toHaveBeenCalledWith("cloudkit_fetch_changes", {
      changeToken: null,
    });
    commitCloudKitChangeToken();
    expect(localStorage.getItem(CHANGE_TOKEN_KEY)).toBe("token-after-write");
  });

  it("skips the fetch step only for the first save of a type a full read found empty (#1278)", async () => {
    invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
      if (command === "cloudkit_fetch_all_records") {
        return args?.recordType === RECORD_TYPES.task ? [] : fullFetchRecords[String(args?.recordType)] ?? [];
      }
      if (command === "cloudkit_fetch_changes") return emptyChanges("token");
      if (command === "cloudkit_save_records") return { conflictIDs: [], savedCount: 1 };
      throw new Error(`Unexpected CloudKit command: ${command}`);
    });
    const data = {
      tasks: [{ id: "task-1" }],
      projects: [{ id: "project-1" }],
      sections: [],
      areas: [],
      people: [],
      settings: {},
    } as unknown as AppData;
    const assumeNewFor = (recordType: string) => invoke.mock.calls
      .filter(([command, args]) => command === "cloudkit_save_records" && args?.recordType === recordType)
      .map(([, args]) => args?.assumeNew);

    await readRemoteCloudKit();
    await writeRemoteCloudKit(data);
    await writeRemoteCloudKit(data);

    expect(assumeNewFor(RECORD_TYPES.task)).toEqual([true, false]);
    expect(assumeNewFor(RECORD_TYPES.project)).toEqual([false, false]);
  });

  it.each([
    "attachment-record-not-found",
    "attachment-asset-missing",
  ])("normalizes the structured terminal attachment error for %s", async (message) => {
    const nativeError = {
      code: "ERR_CLOUDKIT_ATTACHMENT_NOT_FOUND",
      message: `CloudKit error: ${message}`,
    };
    invoke.mockRejectedValue(nativeError);

    let thrown: unknown;
    try {
      await fetchCloudKitAttachmentAsset("attachment-1", "/tmp/staged-attachment");
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(CloudKitAttachmentNotFoundError);
    expect(thrown).toMatchObject({
      code: "ERR_CLOUDKIT_ATTACHMENT_NOT_FOUND",
      message: `CloudKit error: ${message}`,
      cause: nativeError,
    });
  });

  const installTokenAwareMock = (
    changes: Record<string, { records?: Record<string, Array<Record<string, unknown>>>; deletedIDs?: Record<string, string[]>; changeToken: string }>,
    remoteTasks: Array<Record<string, unknown>>,
  ) => {
    invoke.mockImplementation(
      async (command: string, args?: Record<string, unknown>) => {
        if (command === "cloudkit_fetch_changes") {
          const change = changes[String(args?.changeToken ?? "none")];
          if (!change) throw new Error(`Unexpected change token ${String(args?.changeToken)}`);
          return { records: change.records ?? {}, deletedIDs: change.deletedIDs ?? {}, changeToken: change.changeToken };
        }
        if (command === "cloudkit_fetch_all_records") {
          return args?.recordType === RECORD_TYPES.task ? remoteTasks : [];
        }
        if (command === "cloudkit_save_records") return { conflictIDs: [] };
        if (command === "cloudkit_delete_records") return true;
        throw new Error(`Unexpected CloudKit command: ${command}`);
      },
    );
  };
  const writtenTask = { id: "task-1", rev: 3, updatedAt: "2026-05-02T00:00:00.000Z" };
  const documentWith = (tasks: Array<Record<string, unknown>>) => ({
    tasks, projects: [], sections: [], areas: [], people: [], settings: {},
  }) as unknown as AppData;

  const rereadLines = () => logInfo.mock.calls
    .filter(([message]) => message === "CloudKit re-read changes that an earlier read did not keep");

  it("does not report a re-read when the earlier uncommitted read found no changes", async () => {
    localStorage.setItem(CHANGE_TOKEN_KEY, "token-1");
    installTokenAwareMock({ "token-1": { changeToken: "token-1b" } }, []);

    await expect(readRemoteCloudKit()).resolves.toBeNull();
    await expect(readRemoteCloudKit()).resolves.toBeNull();

    expect(rereadLines()).toHaveLength(0);
  });

  it("reports a re-read once when an uncommitted read that returned records is read again", async () => {
    localStorage.setItem(CHANGE_TOKEN_KEY, "token-1");
    installTokenAwareMock({
      "token-1": { records: { [RECORD_TYPES.task]: [{ id: "native-task" }] }, changeToken: "token-2" },
    }, [{ id: "native-task" }]);

    await readRemoteCloudKit();
    await readRemoteCloudKit();

    expect(rereadLines()).toHaveLength(1);
  });

  const savedSettingsRecord = () => {
    const call = invoke.mock.calls.find(([command, args]) => command === "cloudkit_save_records" && args?.recordType === RECORD_TYPES.settings);
    return (JSON.parse(String(call?.[1]?.recordsJson ?? "[]")) as Array<Record<string, unknown>>)[0];
  };
  const installSettingsEchoMock = (postUploadSettings: () => Record<string, unknown>) => {
    let fetches = 0;
    invoke.mockImplementation(async (command: string) => {
      if (command === "cloudkit_save_records") return { conflictIDs: [] };
      if (command === "cloudkit_fetch_changes") {
        fetches += 1;
        return fetches === 1
          ? emptyChanges("token-2")
          : { records: { [RECORD_TYPES.settings]: [postUploadSettings()] }, deletedIDs: {}, changeToken: "token-3" };
      }
      throw new Error(`Unexpected CloudKit command: ${command}`);
    });
  };

  it("treats its own settings record in the post-upload changes as its own upload", async () => {
    localStorage.setItem(CHANGE_TOKEN_KEY, "token-1");
    installSettingsEchoMock(() => ({ ...savedSettingsRecord() }));

    await readRemoteCloudKit();
    await writeRemoteCloudKit({ ...documentWith([]), settings: { theme: "dark" } } as unknown as AppData);
    commitCloudKitChangeToken();

    expect(savedSettingsRecord()).toMatchObject({ id: "settings", updatedAt: expect.any(String) });
    expect(localStorage.getItem(CHANGE_TOKEN_KEY)).toBe("token-3");
  });

  it("keeps the read token when another device saved settings between the read and the upload", async () => {
    localStorage.setItem(CHANGE_TOKEN_KEY, "token-1");
    installSettingsEchoMock(() => ({ ...savedSettingsRecord(), updatedAt: "2000-01-01T00:00:00.000Z" }));

    await readRemoteCloudKit();
    await writeRemoteCloudKit({ ...documentWith([]), settings: { theme: "dark" } } as unknown as AppData);
    commitCloudKitChangeToken();

    expect(localStorage.getItem(CHANGE_TOKEN_KEY)).toBe("token-2");
  });

  it("reads every record once after the upgrade even when the saved token is already past them", async () => {
    localStorage.removeItem(TOKEN_RESET_KEY);
    localStorage.setItem(CHANGE_TOKEN_KEY, "token-past-missed-records");
    installTokenAwareMock({
      "token-past-missed-records": { changeToken: "token-current" },
      "token-current": { changeToken: "token-current" },
    }, [{ id: "missed-native-task" }]);

    const upgradeRead = await readRemoteCloudKit();
    expect(upgradeRead?.tasks.map((task) => task.id)).toEqual(["missed-native-task"]);
    expect(invoke).not.toHaveBeenCalledWith("cloudkit_fetch_changes", { changeToken: null });
    commitCloudKitChangeToken();

    expect(localStorage.getItem(CHANGE_TOKEN_KEY)).toBe("token-current");
    expect(localStorage.getItem(TOKEN_RESET_KEY)).toBe("1");
    invoke.mockClear();
    await expect(readRemoteCloudKit()).resolves.toBeNull();
    expect(invoke.mock.calls.some(([command]) => command === "cloudkit_fetch_all_records")).toBe(false);
  });

  it("keeps the one-time full read pending until a sync cycle commits it", async () => {
    localStorage.removeItem(TOKEN_RESET_KEY);
    localStorage.setItem(CHANGE_TOKEN_KEY, "token-past-missed-records");
    installTokenAwareMock({
      "token-past-missed-records": { changeToken: "token-current" },
    }, [{ id: "missed-native-task" }]);

    await readRemoteCloudKit();
    const retriedRead = await readRemoteCloudKit();

    expect(retriedRead?.tasks.map((task) => task.id)).toEqual(["missed-native-task"]);
    expect(localStorage.getItem(TOKEN_RESET_KEY)).toBeNull();
    expect(localStorage.getItem(CHANGE_TOKEN_KEY)).toBe("token-past-missed-records");
  });

  it("reads again from the saved token when a read was never committed, so a discarded activation read cannot hide remote records", async () => {
    localStorage.setItem(CHANGE_TOKEN_KEY, "token-1");
    installTokenAwareMock({
      "token-1": { records: { [RECORD_TYPES.task]: [{ id: "native-task" }] }, changeToken: "token-2" },
      "token-2": { changeToken: "token-2" },
    }, [{ id: "native-task" }]);

    const discardedProbeRead = await readRemoteCloudKit();
    expect(discardedProbeRead?.tasks.map((task) => task.id)).toEqual(["native-task"]);
    expect(localStorage.getItem(CHANGE_TOKEN_KEY)).toBe("token-1");

    const cycleRead = await readRemoteCloudKit();
    expect(cycleRead?.tasks.map((task) => task.id)).toEqual(["native-task"]);

    commitCloudKitChangeToken();
    expect(localStorage.getItem(CHANGE_TOKEN_KEY)).toBe("token-2");
    await expect(readRemoteCloudKit()).resolves.toBeNull();
  });

  it("keeps the read token when another device changed a record between the read and the upload", async () => {
    localStorage.setItem(CHANGE_TOKEN_KEY, "token-1");
    installTokenAwareMock({
      "token-1": { records: { [RECORD_TYPES.task]: [writtenTask] }, changeToken: "token-2" },
      "token-2": {
        records: { [RECORD_TYPES.task]: [writtenTask, { id: "foreign-task", rev: 1 }] },
        changeToken: "token-3",
      },
    }, [writtenTask]);

    await readRemoteCloudKit();
    await writeRemoteCloudKit(documentWith([writtenTask]));
    expect(localStorage.getItem(CHANGE_TOKEN_KEY)).not.toBe("token-3");
    commitCloudKitChangeToken();

    expect(invoke).toHaveBeenLastCalledWith("cloudkit_fetch_changes", { changeToken: "token-2" });
    expect(localStorage.getItem(CHANGE_TOKEN_KEY)).toBe("token-2");
  });

  it("keeps the read token when another device deleted a record between the read and the upload", async () => {
    localStorage.setItem(CHANGE_TOKEN_KEY, "token-1");
    installTokenAwareMock({
      "token-1": { changeToken: "token-2" },
      "token-2": { deletedIDs: { [RECORD_TYPES.task]: ["foreign-task"] }, changeToken: "token-3" },
    }, []);

    await readRemoteCloudKit();
    await writeRemoteCloudKit(documentWith([writtenTask]));
    expect(localStorage.getItem(CHANGE_TOKEN_KEY)).not.toBe("token-3");
    commitCloudKitChangeToken();

    expect(localStorage.getItem(CHANGE_TOKEN_KEY)).toBe("token-2");
  });

  it("advances past its own upload when the only changes after the read are the records it wrote", async () => {
    localStorage.setItem(CHANGE_TOKEN_KEY, "token-1");
    const purged = { id: "task-purged", deletedAt: "2026-05-02T00:00:00.000Z", purgedAt: "2026-05-03T00:00:00.000Z" };
    installTokenAwareMock({
      "token-1": { changeToken: "token-2" },
      "token-2": {
        records: { [RECORD_TYPES.task]: [writtenTask], MindwtrAttachment: [{ id: "attachment-record" }] },
        deletedIDs: { [RECORD_TYPES.task]: ["task-purged"] },
        changeToken: "token-3",
      },
    }, []);

    await readRemoteCloudKit();
    await writeRemoteCloudKit(documentWith([writtenTask, purged]));
    commitCloudKitChangeToken();

    expect(localStorage.getItem(CHANGE_TOKEN_KEY)).toBe("token-3");
  });

  it("preserves transient attachment fetch failures without terminal normalization", async () => {
    const transientError = {
      message: "CloudKit error: network unavailable",
    };
    invoke.mockRejectedValue(transientError);

    await expect(
      fetchCloudKitAttachmentAsset("attachment-1", "/tmp/staged-attachment"),
    ).rejects.toBe(transientError);
  });
});
