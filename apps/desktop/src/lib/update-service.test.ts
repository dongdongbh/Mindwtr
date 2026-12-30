import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  checkForUpdates,
  compareVersions,
  findPortableZipAsset,
  getFlatpakInstallChannel,
  MS_STORE_UPDATES_URL,
  normalizeInstallSource,
  UPDATE_RATE_LIMIT_MESSAGE,
  UpdateRateLimitedError,
} from "./update-service";
import tauriConfig from "../../src-tauri/tauri.conf.json";
import { useTaskStore } from "@mindwtr/core";
import { useUiStore } from "../store/ui-store";

const logError = vi.hoisted(() => vi.fn(async () => null));
vi.mock("./app-log", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./app-log")>()),
  logError,
}));

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const atomResponse = (tags: string[], status = 200): Response =>
  new Response(
    `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom">${tags
      .map(
        (tag) =>
          `<entry><id>tag:github.com,2008:Repository/1/${tag}</id><link type="text/html" rel="alternate" href="https://github.com/dongdongbh/Mindwtr/releases/tag/${tag}"/><title>${tag}</title></entry>`,
      )
      .join("")}</feed>`,
    { status, headers: { "Content-Type": "application/atom+xml" } },
  );

const originalFetch = globalThis.fetch;
const originalUserAgent = navigator.userAgent;

describe("update-service failures", () => {
  const answerOnly = (reachable: (url: string) => Response | null) => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const response = reachable(String(input));
      if (!response) throw new TypeError("Load failed");
      return response;
    }) as unknown as typeof fetch;
  };
  const expectOnlyLogged = (steps: string[]) => {
    expect(useTaskStore.getState().error).toBeNull();
    expect(useUiStore.getState().toasts).toEqual([]);
    expect(logError.mock.calls).toEqual(
      steps.map((step) => [expect.any(TypeError), { scope: "updates", step }]),
    );
  };

  beforeEach(() => {
    logError.mockClear();
    useTaskStore.setState({ error: null });
    useUiStore.setState({ toasts: [] });
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("only logs a check without internet and leaves the failure to its caller", async () => {
    answerOnly(() => null);
    await expect(
      checkForUpdates("1.0.0", { installSource: "direct" }),
    ).rejects.toThrow("Load failed");
    expectOnlyLogged(["Failed to check for updates"]);
  });

  it("answers from GitHub and only logs when the package source fails", async () => {
    answerOnly((url) =>
      url.includes("api.github.com")
        ? jsonResponse({ tag_name: "v1.2.0", html_url: "https://github.com/x", assets: [] })
        : null,
    );
    const result = await checkForUpdates("1.0.0", { installSource: "aur-bin" });
    expect(result).toMatchObject({ hasUpdate: true, latestVersion: "1.2.0" });
    expectOnlyLogged(["Failed to check aur-bin for updates"]);
  });

  it("answers from the package source and only logs when GitHub fails", async () => {
    answerOnly((url) =>
      url.includes("aur.archlinux.org")
        ? jsonResponse({ results: [{ Version: "1.2.0-1" }] })
        : null,
    );
    const result = await checkForUpdates("1.0.0", { installSource: "aur-bin" });
    expect(result).toMatchObject({ hasUpdate: true, latestVersion: "1.2.0", source: "aur" });
    expectOnlyLogged(["Failed to check GitHub fallback for updates"]);
  });

  it("answers from the Microsoft Store and only logs when the release notes fail", async () => {
    answerOnly(() => null);
    const result = await checkForUpdates("1.0.0", {
      installSource: "microsoft-store",
      microsoftStoreUpdateProvider: async () => ({ hasUpdate: true, latestVersion: "1.2.0" }),
    });
    expect(result).toMatchObject({ hasUpdate: true, latestVersion: "1.2.0" });
    expectOnlyLogged([
      "Failed to fetch GitHub release notes for Microsoft Store update",
    ]);
  });
});

describe("update-service channel selection", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    globalThis.fetch = originalFetch;
    Object.defineProperty(window.navigator, "userAgent", {
      configurable: true,
      value: originalUserAgent,
    });
  });

  it("keeps mac app store installs on app store version even if github is newer", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("itunes.apple.com/lookup")) {
        return jsonResponse({
          results: [
            {
              version: "1.1.0",
              trackViewUrl: "https://apps.apple.com/app/mindwtr/id6758597144",
            },
          ],
        });
      }
      if (
        url.includes("api.github.com/repos/dongdongbh/Mindwtr/releases/latest")
      ) {
        return jsonResponse({
          tag_name: "v1.9.0",
          html_url: "https://github.com/dongdongbh/Mindwtr/releases/tag/v1.9.0",
          body: "latest notes",
          assets: [],
        });
      }
      return jsonResponse({}, 404);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await checkForUpdates("1.0.0", {
      installSource: "mac-app-store",
    });

    expect(result.hasUpdate).toBe(true);
    expect(result.source).toBe("app-store");
    expect(result.latestVersion).toBe("1.1.0");
    expect(result.sourceFallback).toBe(false);
  });

  it("ignores a newer iPhone version while the Mac App Store still has the installed one", async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.hostname !== "itunes.apple.com") return jsonResponse({}, 404);
      const asksForMacApps =
        url.searchParams.get("entity") === "desktopSoftware";
      return jsonResponse({
        results: [{ version: asksForMacApps ? "1.4.0" : "1.4.1" }],
      });
    }) as unknown as typeof fetch;

    const result = await checkForUpdates("1.4.0", {
      installSource: "mac-app-store",
    });

    expect(result).toMatchObject({
      hasUpdate: false,
      latestVersion: "1.4.0",
      source: "app-store",
    });
  });

  it("falls back to github when managed source lookup fails", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("itunes.apple.com/lookup")) {
        return jsonResponse({}, 500);
      }
      if (
        url.includes("api.github.com/repos/dongdongbh/Mindwtr/releases/latest")
      ) {
        return jsonResponse({
          tag_name: "v1.2.0",
          html_url: "https://github.com/dongdongbh/Mindwtr/releases/tag/v1.2.0",
          body: "latest notes",
          assets: [],
        });
      }
      return jsonResponse({}, 404);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await checkForUpdates("1.0.0", {
      installSource: "mac-app-store",
    });

    expect(result.hasUpdate).toBe(true);
    expect(result.source).toBe("github-release");
    expect(result.latestVersion).toBe("1.2.0");
  });

  it("keeps homebrew installs on homebrew version even if github is newer", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("formulae.brew.sh/api/cask/mindwtr.json")) {
        return jsonResponse({ version: "1.1.0" });
      }
      if (
        url.includes("api.github.com/repos/dongdongbh/Mindwtr/releases/latest")
      ) {
        return jsonResponse({
          tag_name: "v1.9.0",
          html_url: "https://github.com/dongdongbh/Mindwtr/releases/tag/v1.9.0",
          body: "latest notes",
          assets: [],
        });
      }
      return jsonResponse({}, 404);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await checkForUpdates("1.0.0", {
      installSource: "homebrew",
    });

    expect(result.hasUpdate).toBe(true);
    expect(result.source).toBe("homebrew");
    expect(result.latestVersion).toBe("1.1.0");
    expect(result.sourceFallback).toBe(false);
  });

  it("checks mindwtr AUR package for source installs", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (
        /aur\.archlinux\.org\/rpc\/\?v=5&type=info&arg%5B%5D=mindwtr(?:$|&)/.test(
          url,
        )
      ) {
        return jsonResponse({ results: [{ Version: "1.2.0-2" }] });
      }
      if (
        url.includes("api.github.com/repos/dongdongbh/Mindwtr/releases/latest")
      ) {
        return jsonResponse({
          tag_name: "v1.9.0",
          html_url: "https://github.com/dongdongbh/Mindwtr/releases/tag/v1.9.0",
          body: "latest notes",
          assets: [],
        });
      }
      return jsonResponse({}, 404);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await checkForUpdates("1.0.0", {
      installSource: "aur-source",
    });

    expect(result.hasUpdate).toBe(true);
    expect(result.source).toBe("aur");
    expect(result.releaseUrl).toBe(
      "https://aur.archlinux.org/packages/mindwtr",
    );
    expect(result.latestVersion).toBe("1.2.0");
  });

  it("checks mindwtr-bin AUR package for binary installs", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (
        /aur\.archlinux\.org\/rpc\/\?v=5&type=info&arg%5B%5D=mindwtr-bin(?:$|&)/.test(
          url,
        )
      ) {
        return jsonResponse({ results: [{ Version: "1.3.0-1" }] });
      }
      if (
        url.includes("api.github.com/repos/dongdongbh/Mindwtr/releases/latest")
      ) {
        return jsonResponse({
          tag_name: "v1.9.0",
          html_url: "https://github.com/dongdongbh/Mindwtr/releases/tag/v1.9.0",
          body: "latest notes",
          assets: [],
        });
      }
      return jsonResponse({}, 404);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await checkForUpdates("1.0.0", { installSource: "aur-bin" });

    expect(result.hasUpdate).toBe(true);
    expect(result.source).toBe("aur");
    expect(result.releaseUrl).toBe(
      "https://aur.archlinux.org/packages/mindwtr-bin",
    );
    expect(result.latestVersion).toBe("1.3.0");
  });

  it("normalizes scoop and chocolatey installs", () => {
    expect(normalizeInstallSource("scoop")).toBe("scoop");
    expect(normalizeInstallSource("SCOOP")).toBe("scoop");
    expect(normalizeInstallSource("chocolatey")).toBe("chocolatey");
    expect(normalizeInstallSource("choco")).toBe("chocolatey");
  });

  it("reports the GitHub release for scoop manual checks without a bucket lookup", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (
        url.includes("api.github.com/repos/dongdongbh/Mindwtr/releases/latest")
      ) {
        return jsonResponse({
          tag_name: "v1.9.0",
          html_url: "https://github.com/dongdongbh/Mindwtr/releases/tag/v1.9.0",
          body: "latest notes",
          assets: [],
        });
      }
      return jsonResponse({}, 404);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await checkForUpdates("1.0.0", { installSource: "scoop" });

    expect(result.hasUpdate).toBe(true);
    expect(result.source).toBe("github-release");
    expect(result.latestVersion).toBe("1.9.0");

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("pins chocolatey installs to the Chocolatey package version", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("community.chocolatey.org/api/v2/Packages()")) {
        return new Response(
          "<feed><entry><id>http://community.chocolatey.org/api/v2/Packages(Id='mindwtr',Version='1.1.0')</id></entry></feed>",
          { status: 200 },
        );
      }
      if (
        url.includes("api.github.com/repos/dongdongbh/Mindwtr/releases/latest")
      ) {
        return jsonResponse({
          tag_name: "v1.9.0",
          html_url: "https://github.com/dongdongbh/Mindwtr/releases/tag/v1.9.0",
          body: "latest notes",
          assets: [],
        });
      }
      return jsonResponse({}, 404);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await checkForUpdates("1.0.0", {
      installSource: "chocolatey",
    });

    expect(result.hasUpdate).toBe(true);
    expect(result.source).toBe("chocolatey");
    expect(result.latestVersion).toBe("1.1.0");
    expect(result.releaseUrl).toBe(
      "https://community.chocolatey.org/packages/mindwtr",
    );
  });

  it("normalizes flatpak branch installs while keeping the branch available for UI display", () => {
    expect(normalizeInstallSource("flatpak:test")).toBe("flatpak");
    expect(normalizeInstallSource("flatpak:master")).toBe("flatpak");
    expect(getFlatpakInstallChannel("flatpak:test")).toBe("test");
    expect(getFlatpakInstallChannel("flatpak:master")).toBe("master");
  });

  it("prefers the portable zip asset for portable windows installs", async () => {
    Object.defineProperty(window.navigator, "userAgent", {
      configurable: true,
      value: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (
        url.includes("api.github.com/repos/dongdongbh/Mindwtr/releases/latest")
      ) {
        return jsonResponse({
          tag_name: "v1.2.0",
          html_url: "https://github.com/dongdongbh/Mindwtr/releases/tag/v1.2.0",
          body: "latest notes",
          assets: [
            {
              name: "mindwtr_1.2.0_x64-setup.exe",
              browser_download_url:
                "https://example.com/mindwtr_1.2.0_x64-setup.exe",
            },
            {
              name: "mindwtr_1.2.0_windows_x64_portable.zip",
              browser_download_url:
                "https://example.com/mindwtr_1.2.0_windows_x64_portable.zip",
            },
          ],
        });
      }
      return jsonResponse({}, 404);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await checkForUpdates("1.0.0", {
      installSource: "portable",
    });

    expect(result.downloadUrl).toBe(
      "https://example.com/mindwtr_1.2.0_windows_x64_portable.zip",
    );
    expect(normalizeInstallSource("portable")).toBe("portable");
  });

  it("uses Microsoft Store availability instead of GitHub for Microsoft Store installs", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (
        url.includes("api.github.com/repos/dongdongbh/Mindwtr/releases/latest")
      ) {
        return jsonResponse({
          tag_name: "v9.9.9",
          html_url: "https://github.com/dongdongbh/Mindwtr/releases/tag/v9.9.9",
          body: "github notes",
          assets: [],
        });
      }
      return jsonResponse({}, 404);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await checkForUpdates("1.0.0", {
      installSource: "microsoft-store",
      microsoftStoreUpdateProvider: vi.fn().mockResolvedValue({
        hasUpdate: false,
        latestVersion: null,
      }),
    });

    expect(result.hasUpdate).toBe(false);
    expect(result.source).toBe("microsoft-store");
    expect(result.latestVersion).toBe("1.0.0");
    expect(result.releaseUrl).toBe(MS_STORE_UPDATES_URL);
    expect(result.downloadUrl).toBeNull();
  });

  it("allows the Microsoft Store updates page through the Tauri shell scope", () => {
    const openScope = tauriConfig.plugins.shell.open;

    expect(new RegExp(openScope).test(MS_STORE_UPDATES_URL)).toBe(true);
  });

  it("prefers explicitly windows-named portable assets when multiple portable zips exist", () => {
    const asset = findPortableZipAsset([
      { name: "mindwtr_1.2.0_portable.zip", url: "https://example.com/generic.zip" },
      {
        name: "mindwtr_1.2.0_windows_x64_portable.zip",
        url: "https://example.com/windows.zip",
      },
    ]);

    expect(asset?.name).toBe("mindwtr_1.2.0_windows_x64_portable.zip");
  });

  it("falls back to the releases.atom feed when the GitHub API is rate-limited (newer version)", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("api.github.com/repos/dongdongbh/Mindwtr/releases/latest")) {
        return jsonResponse({}, 403);
      }
      if (url.includes("github.com/dongdongbh/Mindwtr/releases.atom")) {
        return atomResponse(["v1.9.0", "v1.8.0"]);
      }
      return jsonResponse({}, 404);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await checkForUpdates("1.0.0", {
      installSource: "github-release",
    });

    expect(result.hasUpdate).toBe(true);
    expect(result.latestVersion).toBe("1.9.0");
    expect(result.source).toBe("github-release");
    expect(result.releaseNotes).toBe("");
    expect(result.assets).toEqual([]);
    expect(result.downloadUrl).toBeNull();
    expect(result.releaseUrl).toBe(
      "https://github.com/dongdongbh/Mindwtr/releases/tag/v1.9.0",
    );
  });

  it("falls back to the releases.atom feed when rate-limited (already up to date)", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("api.github.com/repos/dongdongbh/Mindwtr/releases/latest")) {
        return jsonResponse({}, 429);
      }
      if (url.includes("github.com/dongdongbh/Mindwtr/releases.atom")) {
        return atomResponse(["v1.0.0"]);
      }
      return jsonResponse({}, 404);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await checkForUpdates("1.0.0", {
      installSource: "github-release",
    });

    expect(result.hasUpdate).toBe(false);
    expect(result.releaseNotes).toBe("");
    expect(result.assets).toEqual([]);
    expect(result.downloadUrl).toBeNull();
  });

  it("does not consult the atom feed when the GitHub API succeeds", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("api.github.com/repos/dongdongbh/Mindwtr/releases/latest")) {
        return jsonResponse({
          tag_name: "v1.9.0",
          html_url: "https://github.com/dongdongbh/Mindwtr/releases/tag/v1.9.0",
          body: "latest notes",
          assets: [],
        });
      }
      return jsonResponse({}, 404);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await checkForUpdates("1.0.0", {
      installSource: "github-release",
    });

    expect(result.hasUpdate).toBe(true);
    expect(result.releaseNotes).toBe("latest notes");
    expect(
      fetchMock.mock.calls.some((call) =>
        String(call[0]).includes("releases.atom"),
      ),
    ).toBe(false);
  });

  it("surfaces a calm rate-limit message when both the API and the atom feed are rate-limited", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("api.github.com/repos/dongdongbh/Mindwtr/releases/latest")) {
        return jsonResponse({}, 403);
      }
      if (url.includes("github.com/dongdongbh/Mindwtr/releases.atom")) {
        return atomResponse([], 429);
      }
      return jsonResponse({}, 404);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      checkForUpdates("1.0.0", { installSource: "github-release" }),
    ).rejects.toMatchObject(
      expect.objectContaining({
        message: UPDATE_RATE_LIMIT_MESSAGE,
      }),
    );
    await expect(
      checkForUpdates("1.0.0", { installSource: "github-release" }),
    ).rejects.toBeInstanceOf(UpdateRateLimitedError);
  });

  it("leaves non-403 GitHub API errors unchanged (no atom fallback attempted)", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("api.github.com/repos/dongdongbh/Mindwtr/releases/latest")) {
        return jsonResponse({}, 500);
      }
      return jsonResponse({}, 404);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      checkForUpdates("1.0.0", { installSource: "github-release" }),
    ).rejects.toThrow("GitHub API error: 500");
    expect(
      fetchMock.mock.calls.some((call) =>
        String(call[0]).includes("releases.atom"),
      ),
    ).toBe(false);
  });
});

describe("release candidate update checks", () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  const serveLatest = (githubTag: string, homebrewVersion?: string) => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (homebrewVersion && url.includes("formulae.brew.sh/api/cask/mindwtr.json")) {
        return jsonResponse({ version: homebrewVersion });
      }
      if (url.includes("api.github.com/repos/dongdongbh/Mindwtr/releases/latest")) {
        return jsonResponse({
          tag_name: githubTag,
          html_url: `https://github.com/dongdongbh/Mindwtr/releases/tag/${githubTag}`,
          body: "notes",
          assets: [],
        });
      }
      return jsonResponse({}, 404);
    }) as unknown as typeof fetch;
  };

  it("ranks a stable release above its own release candidates", () => {
    expect(compareVersions("1.4.1", "1.4.1-rc.1")).toBe(1);
    expect(compareVersions("v1.4.1-rc.1", "1.4.1")).toBe(-1);
    expect(compareVersions("1.4.1-rc.10", "1.4.1-rc.2")).toBe(1);
    expect(compareVersions("1.4.0", "1.4.1-rc.1")).toBe(-1);
    expect(compareVersions("1.4.1", "1.4.1")).toBe(0);
  });

  it("offers the stable release to a release candidate build of the same version", async () => {
    serveLatest("v1.4.1");

    const result = await checkForUpdates("v1.4.1-rc.1", { installSource: "github-release" });

    expect(result.hasUpdate).toBe(true);
    expect(result.currentVersion).toBe("1.4.1-rc.1");
    expect(result.latestVersion).toBe("1.4.1");
  });

  it("keeps a build without a release tag on the plain version comparison", async () => {
    serveLatest("v1.4.1");

    const result = await checkForUpdates("1.4.1", { installSource: "github-release" });

    expect(result.hasUpdate).toBe(false);
    expect(result.currentVersion).toBe("1.4.1");
  });

  it("ignores release candidate tags in the rate-limited releases feed", async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("api.github.com/repos/dongdongbh/Mindwtr/releases/latest")) {
        return jsonResponse({ message: "rate limited" }, 403);
      }
      if (url.includes("releases.atom")) return atomResponse(["v1.4.1-rc.1", "v1.4.0"]);
      return jsonResponse({}, 404);
    }) as unknown as typeof fetch;

    const candidate = await checkForUpdates("v1.4.1-rc.1", { installSource: "github-release" });
    expect(candidate.hasUpdate).toBe(false);
    expect(candidate.latestVersion).toBe("1.4.0");

    const stable = await checkForUpdates("1.4.0", { installSource: "github-release" });
    expect(stable.hasUpdate).toBe(false);
  });

  it.each(["flatpak", "snap"] as const)("leaves %s store installs on their own version rule", async (installSource) => {
    serveLatest("v1.4.1");

    const result = await checkForUpdates("1.4.1-rc.1", { installSource });

    expect(result.hasUpdate).toBe(false);
    expect(result.currentVersion).toBe("1.4.1");
  });

  it("leaves package manager channels on their own version rule", async () => {
    serveLatest("v1.4.1", "1.4.1");

    const result = await checkForUpdates("1.4.1-rc.1", { installSource: "homebrew" });

    expect(result.hasUpdate).toBe(false);
    expect(result.currentVersion).toBe("1.4.1");
  });
});

describe("update download checksum", () => {
  const base = "https://github.com/dongdongbh/Mindwtr/releases/download/v1.4.1";
  const installer = "mindwtr_1.4.1_x64-setup.exe";
  const digest = "c".repeat(64);
  const assets = [
    { name: installer, url: `${base}/${installer}` },
    { name: `${installer}.sig`, url: `${base}/${installer}.sig` },
    { name: "SHA256SUMS", url: `${base}/SHA256SUMS` },
    { name: "SHA256SUMS.asc", url: `${base}/SHA256SUMS.asc` },
  ];
  const nativeFetch = vi.fn<(url: string) => Promise<Response>>();
  const invoke = vi.fn<(command: string, args: unknown) => Promise<unknown>>();
  const blockedPageFetch = vi.fn(async () => {
    throw new TypeError("Failed to fetch");
  });

  const download = async (manifest: string) => {
    nativeFetch.mockImplementation(async (url) =>
      url === `${base}/SHA256SUMS`
        ? new Response(manifest)
        : new Response("", { status: 404 }),
    );
    vi.resetModules();
    vi.doMock("./runtime", async (importOriginal) => ({
      ...(await importOriginal<typeof import("./runtime")>()),
      isTauriRuntime: () => true,
      isFlatpakRuntime: () => false,
    }));
    vi.doMock("@tauri-apps/plugin-http", () => ({ fetch: nativeFetch }));
    vi.doMock("./tauri-invoke", () => ({ invokeNative: invoke }));
    const service = await import("./update-service");
    return service.downloadCheckedUpdate(`${base}/${installer}`, assets);
  };

  beforeEach(() => {
    nativeFetch.mockReset();
    invoke.mockReset();
    blockedPageFetch.mockClear();
    globalThis.fetch = blockedPageFetch as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.doUnmock("./runtime");
    vi.doUnmock("@tauri-apps/plugin-http");
    vi.doUnmock("./tauri-invoke");
    vi.resetModules();
  });

  it("downloads and checks through the native client, because a page cannot read GitHub release files", async () => {
    invoke.mockResolvedValue("/home/me/Downloads/mindwtr.exe");

    await expect(
      download(`${"0".repeat(64)}  ${installer}.sig\n${digest}  ${installer}\n`),
    ).resolves.toEqual({ outcome: "verified", path: "/home/me/Downloads/mindwtr.exe" });
    expect(invoke).toHaveBeenCalledWith("download_checked_update", {
      url: `${base}/${installer}`,
      sha256: digest,
    });
    expect(blockedPageFetch).not.toHaveBeenCalled();
  });

  it("reports a file that differs from its SHA256SUMS line", async () => {
    invoke.mockResolvedValue(null);

    await expect(download(`${digest}  ${installer}\n`)).resolves.toEqual({ outcome: "mismatch" });
  });

  it("downloads nothing when SHA256SUMS has no line for the file", async () => {
    await expect(download(`${"b".repeat(64)}  ${installer}.sig\n`)).resolves.toEqual({
      outcome: "unavailable",
    });
    expect(invoke).not.toHaveBeenCalled();
  });
});
