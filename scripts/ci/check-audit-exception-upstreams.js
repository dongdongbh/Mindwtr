import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const GLOB_ADVISORIES = {
  "GHSA-3g3m-2fjr-6pw4": "14.0.6", "GHSA-qxr8-q827-836c": "14.0.6", "GHSA-ph72-6qx5-m2gq": "15.0.5", "GHSA-w4g8-mp59-hhc3": "15.0.14",
};
const MINIMATCH_ADVISORIES = { "GHSA-g3hv-75wg-m249": "11.0.1", "GHSA-c859-jr93-m5j4": "11.0.8" };
const TAR_ADVISORIES = "tar <8.0.2";
const MINIMATCH_CONSUMERS = [
  ["eslint", "^9.39.1"], ["@eslint/config-array", "^0.21.1"], ["@eslint/eslintrc", "^3.3.3"],
  ["glob", "^7.2.3"], ["glob", "^10.5.0"], ["glob", "^13.0.0"],
  ["@expo/cli", "^54.0.20"], ["@expo/fingerprint", "^0.15.4"], ["@expo/metro-config", "^54.0.12"],
];

export const UPSTREAM_GUARDS = [
  ...Object.entries(GLOB_ADVISORIES).map(([advisory, fixed]) => ({ advisory, consumer: "@expo/cli", range: "^54.0.20", dependency: "glob", fixed })),
  ...Object.entries(MINIMATCH_ADVISORIES).flatMap(([advisory, fixed]) => MINIMATCH_CONSUMERS
    .map(([consumer, range]) => ({ advisory, consumer, range, dependency: "minimatch", fixed }))),
  { advisory: TAR_ADVISORIES, consumer: "@expo/cli", range: "^54.0.20", dependency: "tar", fixed: "8.0.2" },
];

export const upstreamGuardFailure = (guard, ranges) => {
  const published = [ranges].flat().filter((range) => typeof range === "string");
  const line = `${guard.consumer}@${guard.range}`;
  if (!published.length) return `${line} no longer depends on ${guard.dependency}: re-check ${guard.advisory} and its audit exception.`;
  if (published.some((range) => Bun.semver.satisfies(guard.fixed, range))) {
    return `${line} now accepts ${guard.dependency} ${guard.fixed}: update it and drop the ${guard.advisory} audit exception.`;
  }
  return null;
};

export const bunLockedVersions = (lockText, name) => {
  const escaped = name.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  return [...new Set([...lockText.matchAll(new RegExp(`\\["${escaped}@([^"]+)"`, "g"))].map((match) => match[1]))].sort();
};

export const unwatchedLockedVersions = (lockText, guards = UPSTREAM_GUARDS) => {
  const failures = [];
  for (const key of new Set(guards.map((guard) => `${guard.advisory}\0${guard.consumer}\0${guard.dependency}`))) {
    const [advisory, consumer, dependency] = key.split("\0");
    const ranges = guards.filter((guard) => guard.advisory === advisory && guard.consumer === consumer && guard.dependency === dependency)
      .map((guard) => guard.range);
    const locked = bunLockedVersions(lockText, consumer);
    if (!locked.length) failures.push(`${consumer} is no longer in bun.lock: re-check the ${advisory} guard for ${dependency}.`);
    for (const version of locked) {
      if (!ranges.some((range) => Bun.semver.satisfies(version, range))) {
        failures.push(`${consumer}@${version} in bun.lock is outside the ${advisory} guard ranges ${ranges.join(", ")} for ${dependency}: move the guard to the locked line.`);
      }
    }
  }
  return failures;
};

const publishedRanges = ({ consumer, range, dependency }) => {
  const output = execFileSync("npm", ["view", `${consumer}@${range}`, `dependencies.${dependency}`, "--json"], { encoding: "utf8" }).trim();
  return output ? JSON.parse(output) : [];
};

if (import.meta.main) {
  const failures = [
    ...unwatchedLockedVersions(readFileSync("bun.lock", "utf8")),
    ...UPSTREAM_GUARDS.map((guard) => upstreamGuardFailure(guard, publishedRanges(guard))).filter(Boolean),
  ];
  for (const failure of failures) console.error(failure);
  if (failures.length) process.exit(1);
  console.log("Every locked glob, minimatch and tar consumer is watched, and no release in those lines accepts the fix yet.");
}
