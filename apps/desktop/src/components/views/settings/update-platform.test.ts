import { describe, expect, it } from "vitest";
import type { UpdateInfo } from "../../../lib/update-service";
import {
  resolvePreferredDownloadUrl,
  resolveRecommendedDownload,
  type LinuxFlavor,
} from "./update-platform";

const releaseUrl = "https://github.com/dongdongbh/Mindwtr/releases/tag/v1.4.1";
const assetNames = [
  "Mindwtr-arm64-1.4.1.AppImage",
  "Mindwtr-arm64-1.4.1.AppImage.zsync",
  "mindwtr-arm64-1.4.1-1.aarch64.rpm",
  "mindwtr_1.4.1_aarch64.dmg",
  "mindwtr_1.4.1_arm64.deb",
  "mindwtr-1.4.1-1.x86_64.rpm",
  "Mindwtr-1.4.1-x86_64.AppImage",
  "Mindwtr-1.4.1-x86_64.AppImage.zsync",
  "mindwtr_1.4.1_amd64.deb",
];

const linuxUpdate = (names: string[] = assetNames): UpdateInfo => ({
  hasUpdate: true,
  currentVersion: "1.4.0",
  latestVersion: "1.4.1",
  releaseUrl,
  latestReleasedAt: null,
  releaseNotes: "",
  downloadUrl: `https://example.test/${names[0]}`,
  platform: "linux",
  assets: names.map((name) => ({ name, url: `https://example.test/${name}` })),
  source: "github-release",
  installSource: "github-release",
  sourceFallback: false,
});

const recommendedName = (
  linuxFlavor: LinuxFlavor,
  linuxArch: string | undefined,
  updateInfo = linuxUpdate(),
) =>
  resolveRecommendedDownload({
    installSource: "github-release",
    linuxFlavor,
    linuxArch,
    updateInfo,
  })?.url?.split("/").pop();

describe("Linux update downloads", () => {
  it("offers the package built for the running CPU", () => {
    expect(recommendedName("other", "x86_64")).toBe("Mindwtr-1.4.1-x86_64.AppImage");
    expect(recommendedName("debian", "x86_64")).toBe("mindwtr_1.4.1_amd64.deb");
    expect(recommendedName("rpm", "x86_64")).toBe("mindwtr-1.4.1-1.x86_64.rpm");
    expect(recommendedName("other", "aarch64")).toBe("Mindwtr-arm64-1.4.1.AppImage");
    expect(recommendedName("debian", "aarch64")).toBe("mindwtr_1.4.1_arm64.deb");
    expect(recommendedName("rpm", "aarch64")).toBe("mindwtr-arm64-1.4.1-1.aarch64.rpm");
  });

  it("treats an unknown CPU as x86_64, as releases before arm64 builds did", () => {
    expect(recommendedName("other", undefined)).toBe("Mindwtr-1.4.1-x86_64.AppImage");
  });

  it("offers the release page when no package matches the CPU", () => {
    const x86Only = linuxUpdate(["Mindwtr-1.4.0-x86_64.AppImage", "mindwtr_1.4.0_amd64.deb"]);
    for (const linuxFlavor of ["other", "debian"] as const) {
      const recommendedDownload = resolveRecommendedDownload({
        installSource: "github-release",
        linuxFlavor,
        linuxArch: "aarch64",
        updateInfo: x86Only,
      });
      expect(recommendedDownload).toBeNull();
      expect(
        resolvePreferredDownloadUrl({
          installSource: "github-release",
          linuxFlavor,
          recommendedDownload,
          updateInfo: x86Only,
        }),
      ).toBe(releaseUrl);
    }
    expect(recommendedName("other", "riscv64")).toBeUndefined();
  });
});
