import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

const catalogs = [
  "apps/ios-native/Localization/App/InfoPlist.xcstrings",
  "apps/ios-native/Localization/Watch/InfoPlist.xcstrings",
];

describe("iOS Info.plist string catalogs", () => {
  it.each(catalogs)("%s gives every purpose string an English value", (path) => {
    const { strings } = JSON.parse(readFileSync(path, "utf8"));
    const missing = Object.entries(strings)
      .filter(([key]) => /^NS\w+UsageDescription$/.test(key))
      .filter(([key, entry]) => {
        const english = entry.localizations?.en?.stringUnit?.value;
        return typeof english !== "string" || english.trim() === "" || english === key;
      })
      .map(([key]) => key);
    expect(missing).toEqual([]);
  });
});
