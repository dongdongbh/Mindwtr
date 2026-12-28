import { beforeEach, describe, expect, it, vi } from "vitest";
import { CLOUDKIT_WRITE_BASELINE_STORAGE_KEY, type AppData } from "@mindwtr/core";

const invoke = vi.hoisted(() => vi.fn());
const logInfo = vi.hoisted(() => vi.fn());
const logWarn = vi.hoisted(() => vi.fn());
const logError = vi.hoisted(() => vi.fn());

vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("./runtime", () => ({ isTauriRuntime: () => true }));
vi.mock("./app-log", () => ({ logInfo, logWarn, logError }));

import {
  clearCloudKitWriteBaseline,
  cloudKitLibrarySizeStore,
  CloudKitAttachmentNotFoundError,
  commitCloudKitChangeToken,
  ensureCloudKitReady,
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

  it("fans writes out by record type, keeps recent purges, deletes expired purged records, and preserves the token on conflict", async () => {
    localStorage.setItem(CHANGE_TOKEN_KEY, "stable-token");
    const expiredAt = "2026-08-05T12:00:00.000Z";
    const data = {
      tasks: [{ id: "task-1", purgedAt: new Date().toISOString() }, { id: "task-expired", purgedAt: expiredAt }],
      projects: [{ id: "project-1", purgedAt: expiredAt }, { id: "project-2" }],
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
      { recordType: RECORD_TYPES.task, recordIds: ["task-expired"] },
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
    await writeRemoteCloudKit({
      ...data,
      tasks: [{ id: "task-1", title: "Edited" }],
      projects: [{ id: "project-1", title: "Edited" }],
    } as unknown as AppData);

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

  it("keeps the read token when another device saved other settings between the read and the upload", async () => {
    localStorage.setItem(CHANGE_TOKEN_KEY, "token-1");
    installSettingsEchoMock(() => ({ ...savedSettingsRecord(), payload: { theme: "light" } }));

    await readRemoteCloudKit();
    await writeRemoteCloudKit({ ...documentWith([]), settings: { theme: "dark" } } as unknown as AppData);
    commitCloudKitChangeToken();

    expect(localStorage.getItem(CHANGE_TOKEN_KEY)).toBe("token-2");
  });

  it("reads every record again after the read position was forgotten, then goes on from the new one", async () => {
    localStorage.setItem(CHANGE_TOKEN_KEY, "token-current");
    installFullFetchMock("token-after-reread");
    await cloudKitLibrarySizeStore.forgetReadPosition();

    expect((await readRemoteCloudKit())?.tasks.map((task) => task.id)).toEqual(["task-1"]);
    commitCloudKitChangeToken();

    expect(localStorage.getItem(CHANGE_TOKEN_KEY)).toBe("token-after-reread");
  });

  it("reads every record again once after another library was opened", async () => {
    const readTokens = async (change: string | null) => {
      invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
        if (command === "data_folder_library_change") return change;
        if (command === "cloudkit_fetch_all_records") return fullFetchRecords[String(args?.recordType)] ?? [];
        if (command === "cloudkit_fetch_changes") return emptyChanges("token-next");
        return undefined;
      });
      invoke.mockClear();
      await ensureCloudKitReady();
      const remote = await readRemoteCloudKit();
      commitCloudKitChangeToken();
      return remote?.tasks.map((task) => task.id) ?? null;
    };
    await readTokens(null);

    expect(await readTokens(null)).toBeNull();
    expect(await readTokens("change-1")).toEqual(["task-1"]);
    expect(await readTokens("change-1")).toBeNull();
    expect(logInfo.mock.calls.filter(([, payload]) => (
      payload?.extra?.releaseCheck === "v1.4.2/cloudkit-library-change-reads-all"
    ))).toHaveLength(1);
    expect(await readTokens("change-2")).toEqual(["task-1"]);
  });

  it("keeps the read position when no other library was opened", async () => {
    localStorage.setItem(CHANGE_TOKEN_KEY, "token-saved");
    localStorage.setItem("@mindwtr_cloudkit_zone_created", "1");
    const before = JSON.stringify({ ...localStorage });
    invoke.mockImplementation(async (command: string) => (
      command === "data_folder_library_change" ? null : undefined
    ));

    await ensureCloudKitReady();

    expect(invoke.mock.calls.filter(([command]) => command === "data_folder_library_change")).toHaveLength(1);
    expect(localStorage.getItem(CHANGE_TOKEN_KEY)).toBe("token-saved");
    expect(JSON.stringify({ ...localStorage })).toBe(before);
    expect(logInfo.mock.calls.filter(([, payload]) => (
      payload?.extra?.releaseCheck === "v1.4.2/cloudkit-library-change-reads-all"
    ))).toHaveLength(0);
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
    }, []);

    await readRemoteCloudKit();
    expect(await writeRemoteCloudKit(documentWith([writtenTask]))).toEqual({ remoteHasUnreadChanges: true });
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

  describe("uploads only records that changed since the last confirmed save (#1667)", () => {
    const stamp = (rev: number) => `2026-12-${String(rev).padStart(2, "0")}T10:00:00.000Z`;
    const row = (id: string, rev = 1, extra: Record<string, unknown> = {}) => ({
      id, title: `Synthetic ${id}`, rev, revBy: "desktop", updatedAt: stamp(rev), ...extra,
    });
    const library = (tasks: Array<Record<string, unknown>>, settings: Record<string, unknown> = { theme: "dark" }) => ({
      tasks, projects: [row("project-1")], sections: [], areas: [], people: [], settings,
    }) as unknown as AppData;
    const remoteRows: Record<string, Array<Record<string, unknown>>> = {};
    let failSaveFor: string | null = null;
    let conflictIDs: string[] = [];
    let changesSinceToken: { records: Record<string, Array<Record<string, unknown>>>; deletedIDs: Record<string, string[]> } | null = null;
    let expireToken = false;
    let zoneGone = false;
    let ensureZoneFailures = 0;
    let failTaskSaveCall: number | null = null;
    let failDeletes = false;
    let taskSaveCalls = 0;
    let libraryChange: string | null = null;

    const installServer = () => {
      failTaskSaveCall = null;
      failDeletes = false;
      taskSaveCalls = 0;
      for (const key of Object.keys(remoteRows)) delete remoteRows[key];
      failSaveFor = null;
      conflictIDs = [];
      changesSinceToken = null;
      expireToken = false;
      zoneGone = false;
      ensureZoneFailures = 0;
      libraryChange = null;
      invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
        if (command === "cloudkit_fetch_changes") {
          if (expireToken && args?.changeToken) return { ...emptyChanges(), tokenExpired: true };
          if (zoneGone) return { ...emptyChanges(), tokenExpired: false, zoneGone: true };
          const changes = changesSinceToken;
          changesSinceToken = null;
          return { ...(changes ?? emptyChanges()), changeToken: "token-current" };
        }
        if (command === "cloudkit_ensure_zone") {
          if (ensureZoneFailures > 0) {
            ensureZoneFailures -= 1;
            throw new Error("CloudKit error: Request Rate Limited [retryAfter=30]");
          }
          zoneGone = false;
          return null;
        }
        if (command === "data_folder_library_change") return libraryChange;
        if (command === "cloudkit_ensure_subscription" || command === "cloudkit_register_for_notifications") return null;
        if (command === "cloudkit_fetch_all_records" && zoneGone) throw new Error("CloudKit error: Zone does not exist");
        if (command === "cloudkit_fetch_all_records") return remoteRows[String(args?.recordType)] ?? [];
        if (command === "cloudkit_save_records") {
          if (zoneGone) throw new Error("CloudKit error: Zone does not exist");
          const recordType = String(args?.recordType);
          if (failSaveFor === recordType) throw new Error("CloudKit error: Request Rate Limited [retryAfter=79]");
          if (recordType === RECORD_TYPES.task) {
            taskSaveCalls += 1;
            if (taskSaveCalls === failTaskSaveCall) throw new Error("CloudKit error: Request Rate Limited [retryAfter=79]");
          }
          const saved = JSON.parse(String(args?.recordsJson)) as Array<Record<string, unknown>>;
          const kept = (remoteRows[recordType] ?? []).filter((existing) => !saved.some((next) => next.id === existing.id));
          remoteRows[recordType] = [...kept, ...saved.filter((next) => !conflictIDs.includes(String(next.id)))];
          return { conflictIDs: saved.filter((next) => conflictIDs.includes(String(next.id))).map((next) => next.id), savedCount: saved.length };
        }
        if (command === "cloudkit_delete_records") {
          const ids = args?.recordIds as string[];
          const recordType = String(args?.recordType);
          if (failDeletes) throw new Error("CloudKit error: Request Rate Limited [retryAfter=79]");
          remoteRows[recordType] = (remoteRows[recordType] ?? []).filter((existing) => !ids.includes(String(existing.id)));
          return true;
        }
        throw new Error(`Unexpected CloudKit command: ${command}`);
      });
    };
    const syncWith = async (data: AppData) => {
      await readRemoteCloudKit();
      const outcome = await writeRemoteCloudKit(data);
      commitCloudKitChangeToken();
      return outcome;
    };
    const savedRows = () => invoke.mock.calls
      .filter(([command]) => command === "cloudkit_save_records")
      .map(([, args]) => ({
        recordType: args.recordType as string,
        ids: (JSON.parse(String(args.recordsJson)) as Array<{ id: string }>).map((saved) => saved.id),
      }));
    const writeCommands = () => invoke.mock.calls
      .map(([command]) => command as string)
      .filter((command) => !["cloudkit_fetch_changes", "cloudkit_fetch_all_records", "data_folder_library_change"].includes(command));
    const changedRowsLines = () => logInfo.mock.calls
      .filter(([, payload]) => payload?.extra?.releaseCheck === "v1.4.0/cloudkit-changed-rows-write")
      .map(([, payload]) => payload.extra);

    beforeEach(() => {
      installServer();
      localStorage.setItem(CHANGE_TOKEN_KEY, "token-current");
    });

    it("makes no save, delete, or post-upload call on a second sync of aligned data", async () => {
      const data = library([row("task-1"), row("task-2", 1, { purgedAt: stamp(1) })]);
      await syncWith(data);
      invoke.mockClear();
      logInfo.mockClear();

      await syncWith(data);

      expect(invoke.mock.calls.map(([command]) => command)).toEqual(["cloudkit_fetch_changes"]);
      expect(changedRowsLines()).toEqual([
        expect.objectContaining({ outcome: "skipped-unchanged", sentRows: "0", totalRows: "4" }),
      ]);
    });

    it("saves one row when one task of 2,400 changed", async () => {
      const tasks = Array.from({ length: 2_400 }, (_, index) => row(`task-${index}`));
      await syncWith(library(tasks));
      invoke.mockClear();
      logInfo.mockClear();

      await syncWith(library(tasks.map((task, index) => (index === 1_234 ? row("task-1234", 2) : task))));

      expect(savedRows()).toEqual([{ recordType: RECORD_TYPES.task, ids: ["task-1234"] }]);
      expect(changedRowsLines()).toEqual([
        expect.objectContaining({ outcome: "written", sentRows: "1", totalRows: "2402" }),
      ]);
    });

    it("uploads a first sync of 2,400 records in calls of at most 200 records", async () => {
      await syncWith(library(Array.from({ length: 2_400 }, (_, index) => row(`task-${index}`))));

      const taskCalls = savedRows().filter((saved) => saved.recordType === RECORD_TYPES.task);
      expect(taskCalls).toHaveLength(12);
      expect(taskCalls.every((saved) => saved.ids.length <= 200)).toBe(true);
    });

    it("resumes a throttled first upload at the chunk that failed", async () => {
      const tasks = Array.from({ length: 2_400 }, (_, index) => row(`task-${index}`));
      failTaskSaveCall = 3;
      await expect(syncWith(library(tasks))).rejects.toThrow("Rate Limited");
      failTaskSaveCall = null;
      invoke.mockClear();

      await syncWith(library(tasks));

      const resent = savedRows().filter((saved) => saved.recordType === RECORD_TYPES.task).flatMap((saved) => saved.ids);
      expect(resent).toEqual(tasks.slice(400).map((task) => task.id));
    });

    it("forgets a confirmed delete once the purged record is gone from this device", async () => {
      await syncWith(library([row("task-1"), row("task-2", 1, { purgedAt: "2026-08-05T12:00:00.000Z" })]));
      expect(JSON.parse(localStorage.getItem(CLOUDKIT_WRITE_BASELINE_STORAGE_KEY) ?? "{}").entries[RECORD_TYPES.task]["task-2"]).toBe("deleted");

      await syncWith(library([row("task-1", 2)]));

      expect(Object.keys(JSON.parse(localStorage.getItem(CLOUDKIT_WRITE_BASELINE_STORAGE_KEY) ?? "{}").entries[RECORD_TYPES.task])).toEqual(["task-1"]);
    });

    it("deletes an expired purged record again on the next write when the delete failed", async () => {
      const data = library([row("task-1"), row("task-2", 1, { purgedAt: "2026-08-05T12:00:00.000Z" })]);
      failDeletes = true;
      await expect(syncWith(data)).rejects.toThrow("Rate Limited");
      failDeletes = false;
      invoke.mockClear();

      await syncWith(data);

      expect(invoke.mock.calls.filter(([command]) => command === "cloudkit_delete_records").map(([, args]) => args.recordIds))
        .toEqual([["task-2"]]);
    });

    it("sends nothing back after an older device saves a purged record and then deletes it", async () => {
      await syncWith(library([row("task-1"), row("task-2")]));
      const tombstone = row("task-2", 2, { deletedAt: stamp(2), purgedAt: stamp(2) });
      remoteRows[RECORD_TYPES.task] = [row("task-1"), tombstone];
      changesSinceToken = { records: { [RECORD_TYPES.task]: [tombstone] }, deletedIDs: {} };
      await readRemoteCloudKit();
      commitCloudKitChangeToken();
      remoteRows[RECORD_TYPES.task] = [row("task-1")];
      changesSinceToken = { records: {}, deletedIDs: { [RECORD_TYPES.task]: ["task-2"] } };
      invoke.mockClear();
      logInfo.mockClear();

      await syncWith(library([row("task-1"), tombstone]));

      expect(writeCommands()).toEqual([]);
      expect(changedRowsLines()).toEqual([expect.objectContaining({ outcome: "skipped-unchanged", sentRows: "0", deletedRows: "0", purgedGoneRows: "1" })]);
    });

    it("sends a conflicted record again on the next write", async () => {
      const data = library([row("task-1"), row("task-2")]);
      conflictIDs = ["task-1"];
      expect(await syncWith(data)).toEqual({ remoteHasUnreadChanges: true });
      conflictIDs = [];
      invoke.mockClear();

      expect(await syncWith(data)).toEqual({ remoteHasUnreadChanges: false });

      expect(savedRows()).toEqual([{ recordType: RECORD_TYPES.task, ids: ["task-1"] }]);
    });

    it("keeps every record of a type that failed to save, and the types after it, for the next write", async () => {
      const data = library([row("task-1")]);
      failSaveFor = RECORD_TYPES.project;
      await expect(syncWith(data)).rejects.toThrow("retryAfter=79");
      failSaveFor = null;
      invoke.mockClear();

      await syncWith(data);

      expect(savedRows()).toEqual([
        { recordType: RECORD_TYPES.project, ids: ["project-1"] },
        { recordType: RECORD_TYPES.settings, ids: ["settings"] },
      ]);
    });

    it("reads a record again when another device saves other content under our version right after our upload", async () => {
      await syncWith(library([row("task-1", 2, { description: "first" })]));
      const ours = row("task-1", 3, { description: "ours" });
      const mixed = { ...ours, description: "theirs" };
      const base = invoke.getMockImplementation()!;
      let fetches = 0;
      invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
        if (command === "cloudkit_save_records") {
          const result = await base(command, args);
          remoteRows[RECORD_TYPES.task] = [mixed];
          return result;
        }
        if (command === "cloudkit_fetch_changes") {
          fetches += 1;
          if (args?.changeToken === "token-after-peer") return { ...emptyChanges(), changeToken: "token-after-peer" };
          return {
            records: fetches === 1 ? {} : { [RECORD_TYPES.task]: [mixed] },
            deletedIDs: {},
            changeToken: fetches === 2 ? "token-after-peer" : "token-before-peer",
          };
        }
        return base(command, args);
      });
      await syncWith(library([ours]));
      invoke.mockClear();

      await syncWith(library([ours]));

      expect(savedRows()).toEqual([{ recordType: RECORD_TYPES.task, ids: ["task-1"] }]);
    });

    it("sends a record again when a full read shows another version on the server", async () => {
      const data = library([row("task-1", 3), row("task-2", 3)]);
      await syncWith(data);
      remoteRows[RECORD_TYPES.task] = remoteRows[RECORD_TYPES.task].map((saved) => (
        saved.id === "task-1" ? { ...saved, rev: 2, revBy: "phone", updatedAt: stamp(2) } : saved
      ));
      changesSinceToken = { records: { [RECORD_TYPES.task]: [remoteRows[RECORD_TYPES.task][0]] }, deletedIDs: {} };
      invoke.mockClear();

      await syncWith(data);

      expect(savedRows()).toEqual([{ recordType: RECORD_TYPES.task, ids: ["task-1"] }]);
    });

    it("keeps its baseline when a peer on the old version rewrites the same records and a new settings stamp", async () => {
      const data = library([row("task-1"), row("task-2")]);
      await syncWith(data);
      remoteRows[RECORD_TYPES.settings] = remoteRows[RECORD_TYPES.settings].map((settings) => ({
        ...settings, updatedAt: "2026-12-31T00:00:00.000Z",
      }));
      changesSinceToken = { records: { [RECORD_TYPES.settings]: remoteRows[RECORD_TYPES.settings] }, deletedIDs: {} };
      invoke.mockClear();

      await syncWith(data);

      expect(writeCommands()).toEqual([]);
    });

    it("saves the settings record only when its payload changed", async () => {
      await syncWith(library([row("task-1")], { theme: "dark" }));
      invoke.mockClear();
      await syncWith(library([row("task-1")], { theme: "dark" }));
      expect(savedRows()).toEqual([]);

      await syncWith(library([row("task-1")], { theme: "light" }));
      expect(savedRows()).toEqual([{ recordType: RECORD_TYPES.settings, ids: ["settings"] }]);
    });

    it("deletes an expired purged record once", async () => {
      const data = library([row("task-1"), row("task-purged", 2, { deletedAt: "2026-08-05T12:00:00.000Z", purgedAt: "2026-08-05T12:00:00.000Z" })]);
      await syncWith(data);
      expect(invoke).toHaveBeenCalledWith("cloudkit_delete_records", { recordType: RECORD_TYPES.task, recordIds: ["task-purged"] });
      invoke.mockClear();

      await syncWith(data);

      expect(invoke.mock.calls.some(([command]) => command === "cloudkit_delete_records")).toBe(false);
      expect(savedRows()).toEqual([]);
    });

    it("keeps an unchanged task another device removed, sends it once edited, and sends it again after the change token expires", async () => {
      const data = library([row("task-1"), row("task-2"), row("task-3", 1, { purgedAt: stamp(1) })]);
      await syncWith(data);
      remoteRows[RECORD_TYPES.task] = remoteRows[RECORD_TYPES.task].filter((saved) => saved.id !== "task-2");
      changesSinceToken = { records: {}, deletedIDs: { [RECORD_TYPES.task]: ["task-2"] } };
      invoke.mockClear();
      logInfo.mockClear();

      await syncWith(data);

      expect(writeCommands()).toEqual([]);
      expect(changedRowsLines()).toEqual([expect.objectContaining({ outcome: "skipped-unchanged", vanishedLiveRows: "1" })]);
      expireToken = true;
      invoke.mockClear();

      await syncWith(data);

      expect(savedRows()).toEqual([{ recordType: RECORD_TYPES.task, ids: ["task-2"] }]);
      expireToken = false;
      remoteRows[RECORD_TYPES.task] = remoteRows[RECORD_TYPES.task].filter((saved) => saved.id !== "task-2");
      changesSinceToken = { records: {}, deletedIDs: { [RECORD_TYPES.task]: ["task-2"] } };
      await syncWith(data);
      invoke.mockClear();

      await syncWith(library([row("task-1"), row("task-2", 2), row("task-3", 1, { purgedAt: stamp(1) })]));

      expect(savedRows()).toEqual([{ recordType: RECORD_TYPES.task, ids: ["task-2"] }]);
    });

    describe("after another library was opened (#1617)", () => {
      const remoteTasks = () => (remoteRows[RECORD_TYPES.task] ?? []).map((task) => `${task.id}@${task.rev}`).sort();
      const openAnotherLibrary = async () => {
        libraryChange = "change-1";
        localStorage.setItem("@mindwtr_cloudkit_zone_created", "1");
        await ensureCloudKitReady();
        expect(localStorage.getItem(CLOUDKIT_WRITE_BASELINE_STORAGE_KEY)).toContain("task-1");
        invoke.mockClear();
        return await readRemoteCloudKit();
      };

      it("gives an empty library every record back and deletes none that is only missing on this computer", async () => {
        vi.useFakeTimers({ toFake: ["Date"], now: new Date(stamp(20)) });
        try {
          await syncWith(library([row("task-1"), row("task-2"), row("task-3", 1, { purgedAt: stamp(1) })]));
          vi.setSystemTime(new Date("2027-05-01T10:00:00.000Z"));
          remoteRows[RECORD_TYPES.task] = [row("task-1"), row("task-2"), row("task-3", 9)];

          const remote = await openAnotherLibrary();
          expect(remote?.tasks.map((task) => task.id)).toEqual(["task-1", "task-2", "task-3"]);
          await writeRemoteCloudKit({ tasks: [], projects: [], sections: [], areas: [], people: [], settings: {} } as unknown as AppData);

          expect(invoke.mock.calls.filter(([command]) => command === "cloudkit_delete_records")).toEqual([]);
          expect(remoteTasks()).toEqual(["task-1@1", "task-2@1", "task-3@9"]);
          expect(remoteRows[RECORD_TYPES.project]).toHaveLength(1);
        } finally {
          vi.useRealTimers();
        }
      });

      it("uploads what iCloud does not have yet, also for a task it knew before", async () => {
        await syncWith(library([row("task-1"), row("task-2")]));
        remoteRows[RECORD_TYPES.task] = [row("task-1"), row("task-2", 5)];

        await openAnotherLibrary();
        await writeRemoteCloudKit(library([row("task-1", 3), row("task-2", 6), row("task-new")]));

        expect(remoteTasks()).toEqual(["task-1@3", "task-2@6", "task-new@1"]);
        expect(invoke.mock.calls.filter(([command]) => command === "cloudkit_delete_records")).toEqual([]);
      });

      it("uploads a task again when iCloud holds other content than the last upload", async () => {
        await syncWith(library([row("task-1")]));
        remoteRows[RECORD_TYPES.task] = [row("task-1", 5)];

        await openAnotherLibrary();
        await writeRemoteCloudKit(library([row("task-1")]));

        expect(remoteTasks()).toEqual(["task-1@1"]);
      });

      it("keeps an unchanged task that iCloud no longer has on this computer, and uploads it once it is edited", async () => {
        await syncWith(library([row("task-1"), row("task-2")]));
        remoteRows[RECORD_TYPES.task] = [row("task-2")];

        await openAnotherLibrary();
        await writeRemoteCloudKit(library([row("task-1"), row("task-2")]));
        expect(remoteTasks()).toEqual(["task-2@1"]);

        await writeRemoteCloudKit(library([row("task-1", 2), row("task-2")]));
        expect(remoteTasks()).toEqual(["task-1@2", "task-2@1"]);
        expect(invoke.mock.calls.filter(([command]) => command === "cloudkit_delete_records")).toEqual([]);
      });
    });

    it("sends every record after the sync backend was switched", async () => {
      const data = library([row("task-1")]);
      await syncWith(data);
      clearCloudKitWriteBaseline();
      invoke.mockClear();

      await syncWith(data);

      expect(savedRows().map((saved) => saved.recordType)).toEqual([
        RECORD_TYPES.task, RECORD_TYPES.project, RECORD_TYPES.settings,
      ]);
    });

    it("recreates a deleted zone and sends every record again, even when another device already wrote into the new zone", async () => {
      const data = library([row("task-1"), row("task-2")]);
      await syncWith(data);
      for (const key of Object.keys(remoteRows)) remoteRows[key] = [];
      zoneGone = true;
      remoteRows[RECORD_TYPES.settings] = [{ id: "settings", payload: { theme: "light" }, updatedAt: stamp(9) }];
      remoteRows[RECORD_TYPES.task] = [row("task-2")];
      invoke.mockClear();
      logInfo.mockClear();

      await syncWith(data);

      expect(invoke).toHaveBeenCalledWith("cloudkit_ensure_zone");
      expect(savedRows()).toEqual(expect.arrayContaining([
        { recordType: RECORD_TYPES.task, ids: ["task-1"] },
        { recordType: RECORD_TYPES.project, ids: ["project-1"] },
      ]));
      expect(logInfo.mock.calls.map(([, payload]) => payload?.extra)).toContainEqual(
        expect.objectContaining({ releaseCheck: "v1.4.0/cloudkit-zone-gone-resend", outcome: "zone-gone" }),
      );
      expect(localStorage.getItem(CHANGE_TOKEN_KEY)).toBe("token-current");
    });

    it("sends a task again when the change token expired and the full read no longer finds it", async () => {
      const data = library([row("task-1"), row("task-2")]);
      await syncWith(data);
      expireToken = true;
      remoteRows[RECORD_TYPES.task] = remoteRows[RECORD_TYPES.task].filter((saved) => saved.id !== "task-2");
      invoke.mockClear();

      await syncWith(data);

      expect(savedRows()).toEqual([{ recordType: RECORD_TYPES.task, ids: ["task-2"] }]);
    });

    it("recreates a deleted zone on a later sync when recreating it failed once, and sends every record again", async () => {
      const data = library([row("task-1"), row("task-2")]);
      await ensureCloudKitReady();
      await syncWith(data);
      for (const key of Object.keys(remoteRows)) remoteRows[key] = [];
      zoneGone = true;
      ensureZoneFailures = 1;
      await expect(syncWith(data)).rejects.toThrow("Request Rate Limited");
      invoke.mockClear();

      await ensureCloudKitReady();
      await syncWith(data);

      expect(savedRows()).toEqual(expect.arrayContaining([
        { recordType: RECORD_TYPES.task, ids: ["task-1", "task-2"] },
        { recordType: RECORD_TYPES.project, ids: ["project-1"] },
      ]));
      invoke.mockClear();

      await ensureCloudKitReady();
      await syncWith(data);

      expect(writeCommands()).toEqual(["cloudkit_ensure_subscription", "cloudkit_register_for_notifications"]);
    });

    it("recreates a deleted zone found by a read without a change token, and sends every record again", async () => {
      const data = library([row("task-1")]);
      await ensureCloudKitReady();
      await syncWith(data);
      localStorage.removeItem(CHANGE_TOKEN_KEY);
      for (const key of Object.keys(remoteRows)) remoteRows[key] = [];
      zoneGone = true;
      invoke.mockClear();

      await syncWith(data);

      expect(invoke).toHaveBeenCalledWith("cloudkit_ensure_zone");
      expect(savedRows()).toEqual(expect.arrayContaining([{ recordType: RECORD_TYPES.task, ids: ["task-1"] }]));
    });

    it("fails a save that finds its zone deleted, then recreates the zone and sends every record on the next sync", async () => {
      await syncWith(library([row("task-1")]));
      expect(await readRemoteCloudKit()).toBeNull();
      for (const key of Object.keys(remoteRows)) remoteRows[key] = [];
      zoneGone = true;
      await expect(writeRemoteCloudKit(library([row("task-1", 2)]))).rejects.toThrow("Zone does not exist");
      remoteRows[RECORD_TYPES.settings] = [{ id: "settings", payload: { theme: "light" }, updatedAt: stamp(9) }];
      invoke.mockClear();

      await syncWith(library([row("task-1", 2)]));

      expect(invoke).toHaveBeenCalledWith("cloudkit_ensure_zone");
      expect(savedRows().map((saved) => saved.recordType)).toEqual(expect.arrayContaining([RECORD_TYPES.task, RECORD_TYPES.project]));
    });

    it("sends every record after a full read finds the zone empty", async () => {
      const data = library([row("task-1")]);
      await syncWith(data);
      for (const key of Object.keys(remoteRows)) remoteRows[key] = [];
      changesSinceToken = { records: {}, deletedIDs: { [RECORD_TYPES.task]: ["task-1"] } };
      invoke.mockClear();

      await syncWith(data);

      expect(savedRows().map((saved) => saved.recordType)).toEqual([
        RECORD_TYPES.task, RECORD_TYPES.project, RECORD_TYPES.settings,
      ]);
    });
  });
});
