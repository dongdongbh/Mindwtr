import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

test("every desktop release build bakes its release tag in for update checks", () => {
  for (const workflow of ["release-linux.yml", "release-macos.yml", "release-windows.yml", "release-macos-appstore.yml"]) {
    const text = readFileSync(`.github/workflows/${workflow}`, "utf8");
    expect(text).toMatch(/VITE_ANALYTICS_RELEASE_VERSION: \$\{\{ inputs\.tag \|\| /);
  }
});
