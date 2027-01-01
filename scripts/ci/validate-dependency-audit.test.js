import { expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import ts from "typescript";
import { parse } from "yaml";

import { validateMobileAuditReport } from "./validate-mobile-npm-audit.js";
import { AUDIT_EXCEPTIONS, validateBunAuditTopology, validateNpmAuditTopology, validateNpmAuditReport } from "./validate-npm-audit.js";
import { UPSTREAM_GUARDS, bunLockedVersions, unwatchedLockedVersions, upstreamGuardFailure } from "./check-audit-exception-upstreams.js";
import { FROZEN_REACT_NATIVE_WORKSPACE, NATIVE_APP_PACKAGES_FROM_FROZEN_WORKSPACE, frozenReactNativeIgnores, shippedPackageNames } from "./frozen-rn-audit-ignores.js";

const rootRequire = createRequire(import.meta.url);

test("chrono maintenance exception rejects changed versions and additional consumers", () => {
  const workflow = parse(readFileSync(".github/workflows/dependency-audit.yml", "utf8"));
  const steps = workflow.jobs["cargo-audit"].steps;
  const guard = steps.find((step) => step.name === "Assert chrono remains limited to the reviewed IMAP dependency");
  expect(steps.find((step) => step.name === "Audit Rust dependencies").run).toContain("--ignore RUSTSEC-2026-0543");
  for (const [tree, status] of [
    ["chrono v0.4.42\nimap v2.4.1", 0],
    ["chrono v0.4.43\nimap v2.4.1", 1],
    ["chrono v0.4.42\nimap v2.4.1\nother v1.0.0", 1],
  ]) {
    const result = spawnSync("bash", ["-c", `cargo() { printf '%s\\n' "$CHRONO_TEST_TREE"; }; ${guard.run}`], {
      env: { ...process.env, CHRONO_TEST_TREE: tree }, encoding: "utf8",
    });
    expect(result.status).toBe(status);
  }
});

test("zbus and zvariant exceptions cover only the old password store dependency and require patched versions elsewhere", () => {
  const steps = parse(readFileSync(".github/workflows/dependency-audit.yml", "utf8")).jobs["cargo-audit"].steps;
  const guard = steps.find((step) => step.name === "Assert the unpatched zbus remains limited to the reviewed password store dependency");
  const reviewed = [["RUSTSEC-2026-0724", "zbus", "3.15.2"], ["RUSTSEC-2026-0740", "zbus", "3.15.2"], ["RUSTSEC-2026-0741", "zvariant", "3.15.2"], ["RUSTSEC-2026-0752", "zbus", "3.15.2"]];
  const audit = steps.find((step) => step.name === "Audit Rust dependencies").run;
  for (const [id] of reviewed) expect(audit).toContain(`--ignore ${id} `);
  const zbusTree = "zbus v3.15.2\nsecret-service v3.1.0\nkeyring v2.3.3";
  const zvariantTree = "zvariant v3.15.2\nzbus v3.15.2\nzbus_names v2.6.1";
  const report = (found) => JSON.stringify({ vulnerabilities: { list: [...found, ["RUSTSEC-2026-0235", "rkyv", "0.7.46"]]
    .map(([id, name, version]) => ({ advisory: { id }, package: { name, version } })) } });
  const fakeCargo = `cargo() { case "$*" in audit*) printf '%s' "$AUDIT"; return 1;; *zvariant@*) printf '%s\\n' "$ZVARIANT_TREE";; *) printf '%s\\n' "$ZBUS_TREE";; esac; }`;
  const temp = mkdtempSync(join(tmpdir(), "mindwtr-zbus-guard-"));
  for (const [name, AUDIT, ZBUS_TREE, ZVARIANT_TREE, status] of [
    ["reviewed", report(reviewed), zbusTree, zvariantTree, 0],
    ["patched line vulnerable again", report([...reviewed, ["RUSTSEC-2026-0752", "zbus", "5.19.2"]]), zbusTree, zvariantTree, 1],
    ["new advisory", report([...reviewed, ["RUSTSEC-2027-0001", "zvariant", "3.15.2"]]), zbusTree, zvariantTree, 1],
    ["exception no longer needed", report(reviewed.slice(1)), zbusTree, zvariantTree, 1],
    ["no audit report", "", zbusTree, zvariantTree, 1],
    ["new zbus consumer", report(reviewed), `${zbusTree}\nother v1.0.0`, zvariantTree, 1],
    ["new zvariant consumer", report(reviewed), zbusTree, `${zvariantTree}\nother v1.0.0`, 1],
  ]) {
    const result = spawnSync("bash", ["-c", `${fakeCargo}; ${guard.run}`], {
      env: { ...process.env, RUNNER_TEMP: temp, AUDIT, ZBUS_TREE, ZVARIANT_TREE }, encoding: "utf8",
    });
    expect([name, result.status]).toEqual([name, status]);
  }
  rmSync(temp, { recursive: true });
});

const IMAGE_SIZE_ADVISORIES = ["GHSA-5p2g-fcmc-qvqq", "GHSA-w3rx-r6r6-pgpr"];
const DEEPMERGE_ADVISORY = "GHSA-gcqx-w48m-w2h4";
const GLOB_ADVISORY = "GHSA-3g3m-2fjr-6pw4";
const GLOB_IGNORE_ADVISORY = "GHSA-qxr8-q827-836c";
const GLOB_CHILD_MATCHES_ADVISORY = "GHSA-ph72-6qx5-m2gq";
const GLOB_CHILDREN_IGNORED_ADVISORY = "GHSA-w4g8-mp59-hhc3";
const MINIMATCH_ADVISORY = "GHSA-g3hv-75wg-m249";
const MINIMATCH_ESCAPE_ADVISORY = "GHSA-c859-jr93-m5j4";
const TAR_ADVISORIES = Object.keys(AUDIT_EXCEPTIONS.tar.advisories);
const BUN_ADVISORIES = [...IMAGE_SIZE_ADVISORIES, GLOB_ADVISORY, GLOB_CHILD_MATCHES_ADVISORY, GLOB_CHILDREN_IGNORED_ADVISORY, MINIMATCH_ADVISORY, MINIMATCH_ESCAPE_ADVISORY, ...TAR_ADVISORIES];
const profiles = {mobile: "apps/mobile", desktop: "apps/desktop", "android-native": "apps/android-native/build-tools"};
const bunLockText = readFileSync("bun.lock", "utf8");
const parsedBunLock = (() => {
  const parsed = ts.parseConfigFileTextToJson("bun.lock", bunLockText);
  if (parsed.error) throw new Error(`Failed to parse bun.lock: ${parsed.error.messageText}`);
  return parsed.config;
})();
const parsedNpmLocks = Object.fromEntries(
  Object.keys(profiles).map((profile) => [profile, JSON.parse(readFileSync(`${profiles[profile]}/package-lock.json`, "utf8"))]),
);
const npmLock = (profile) => structuredClone(parsedNpmLocks[profile]);
const bunLock = () => structuredClone(parsedBunLock);

const REQUIRED_PULL_REQUEST_PATHS = [
  ".github/workflows/dependency-audit.yml",
  "**/package-lock.json",
  "apps/*/package.json",
  "apps/desktop/src-tauri/Cargo.lock",
  "apps/desktop/src-tauri/Cargo.toml",
  "bun.lock",
  "package.json",
  "packages/*/package.json",
  "scripts/ci/validate-dependency-audit.test.js",
  "scripts/ci/frozen-rn-audit-ignores.js",
  "scripts/ci/validate-npm-audit.js",
  "scripts/ci/audit-build-tool-topology.json",
  "scripts/ci/check-audit-exception-upstreams.js",
  "apps/android-native/build-tools/package.json",
  ".bun-version",
  "scripts/ci/check-bun-runtime-advisories.mjs",
];

const TRACKED_NPM_LOCKFILES = execFileSync(
  "git",
  ["ls-files", "*package-lock.json"],
  { encoding: "utf8" },
).trim().split("\n").filter(Boolean).sort();

test("Bun audit exceptions stay limited to exact reviewed build-tool advisories and topology", () => {
  const workflow = readFileSync(".github/workflows/dependency-audit.yml", "utf8");
  const lockfile = bunLockText;

  for (const advisory of BUN_ADVISORIES) {
    expect(workflow.match(new RegExp(`--ignore=${advisory}`, "g"))).toHaveLength(1);
  }
  expect(workflow.match(/--ignore=/g)).toHaveLength(BUN_ADVISORIES.length);
  expect(() => validateBunAuditTopology(bunLock())).not.toThrow();

  const imageSizeReferences = lockfile.match(/"image-size": "[^"]+"/g) ?? [];
  expect(imageSizeReferences).toEqual([
    '"image-size": "bin/image-size.js"',
    '"image-size": "^1.0.2"',
  ]);
  expect(lockfile).toContain('["image-size@1.2.1"');
  expect(lockfile).toMatch(
    /\["metro@[^\n]+"[^\n]+"dependencies": \{[^\n]+"image-size": "\^1\.0\.2"/,
  );
});

test("mobile query parsing keeps a patched CommonJS-compatible resolution", () => {
  const rootManifest = JSON.parse(readFileSync("package.json", "utf8"));
  const mobileManifest = JSON.parse(readFileSync("apps/mobile/package.json", "utf8"));
  const mobileLock = parsedNpmLocks.mobile;
  const bunLock = bunLockText;
  const compatibilityPatch = readFileSync(
    "patches/query-string@7.1.3.patch",
    "utf8",
  );

  expect(rootManifest.dependencies["decode-uri-component"]).toBe("0.5.1");
  expect(rootManifest.dependencies["query-string"]).toBe("^9.3.1");
  expect(rootManifest.overrides["decode-uri-component"]).toBe("0.5.1");
  expect(rootManifest.resolutions["decode-uri-component"]).toBe("0.5.1");
  expect(rootManifest.patchedDependencies["query-string@7.1.3"]).toBe(
    "patches/query-string@7.1.3.patch",
  );
  expect(mobileManifest.dependencies["decode-uri-component"]).toBe("0.5.1");
  expect(mobileManifest.dependencies["query-string"]).toBe("7.1.3");
  expect(mobileManifest.overrides["decode-uri-component"]).toBe("0.5.1");
  expect(mobileManifest.overrides["query-string"]).toBe("7.1.3");
  expect(mobileManifest.scripts.postinstall).toBe(
    "node scripts/patch_query_string_cjs.js",
  );
  expect(compatibilityPatch).toContain(
    "const decodeComponent = decodeComponentModule.default ?? decodeComponentModule;",
  );

  const decodeVersions = new Set();
  const queryStringVersions = new Set();
  for (const [path, metadata] of Object.entries(mobileLock.packages)) {
    if (
      path === "node_modules/decode-uri-component" ||
      path.endsWith("/node_modules/decode-uri-component")
    ) {
      decodeVersions.add(metadata.version);
    }
    if (
      path === "node_modules/query-string" ||
      path.endsWith("/node_modules/query-string")
    ) {
      queryStringVersions.add(metadata.version);
    }
  }
  expect([...decodeVersions]).toEqual(["0.5.1"]);
  expect([...queryStringVersions]).toEqual(["7.1.3"]);
  expect(bunLock).toContain('["decode-uri-component@0.5.1"');
  expect(bunLock).not.toMatch(/decode-uri-component@(?:0\.[0-4](?:\.|\")|0\.4\.2)/);
  expect(new Set(bunLock.match(/\["query-string@[^\"]+"/g))).toEqual(new Set([
    '["query-string@7.1.3"',
    '["query-string@9.3.1"',
  ]));

  const { hasCompatibleImport, patchQueryString } = rootRequire(
    "../../apps/mobile/scripts/patch_query_string_cjs.js",
  );
  const compatibleImport = [
    "const decodeComponentModule = require('decode-uri-component');",
    "const decodeComponent = decodeComponentModule.default ?? decodeComponentModule;",
  ];
  expect(hasCompatibleImport(compatibleImport.join("\n"))).toBe(true);
  expect(hasCompatibleImport(compatibleImport.join("\r\n"))).toBe(true);
  expect(() => patchQueryString()).not.toThrow();

  const navigationRequire = createRequire(
    rootRequire.resolve("@react-navigation/core/package.json"),
  );
  const queryString = navigationRequire("query-string");
  expect(typeof queryString.parse).toBe("function");
  expect(queryString.parse("screen=Inbox%20Today&tag=next")).toEqual({
    screen: "Inbox Today",
    tag: "next",
  });
});

test("dependency changes run the audit before merge", () => {
  const workflow = readFileSync(".github/workflows/dependency-audit.yml", "utf8");
  const pullRequestBlock = workflow.match(/\n  pull_request:\n    paths:\n((?:      - .+\n)+)/)?.[1];

  expect(pullRequestBlock).toBeDefined();
  const paths = pullRequestBlock
    .trim()
    .split("\n")
    .map((line) => line.replace(/^\s*-\s*/, "").replace(/^['\"]|['\"]$/g, ""))
    .sort();

  expect(paths).toEqual([...REQUIRED_PULL_REQUEST_PATHS].sort());
  expect(workflow).toContain('cron: "23 3 * * 1"');
  expect(workflow).toMatch(/\n  workflow_dispatch:\s*\n/);
});

test("every tracked npm package lock triggers and runs its own audit", () => {
  const workflow = readFileSync(".github/workflows/dependency-audit.yml", "utf8");
  const pullRequestBlock = workflow.match(/\n  pull_request:\n    paths:\n((?:      - .+\n)+)/)?.[1] ?? "";
  const pullRequestPaths = pullRequestBlock
    .trim()
    .split("\n")
    .map((line) => line.replace(/^\s*-\s*/, "").replace(/^['\"]|['\"]$/g, ""));

  expect(pullRequestPaths).toContain("**/package-lock.json");

  const auditedPrefixes = [...workflow.matchAll(
    /npm audit --prefix ([^\s]+) --audit-level=low/g,
  )].map((match) => match[1]).sort();
  expect(auditedPrefixes).toEqual(
    TRACKED_NPM_LOCKFILES.map((lockfile) => dirname(lockfile)).filter((prefix) => prefix !== FROZEN_REACT_NATIVE_WORKSPACE).sort(),
  );
  expect(workflow).not.toContain("npm audit --prefix apps/mobile");
  expect(workflow).not.toContain("validate-mobile-npm-audit.js");
});

test("Bun audit excuses only advisories that reach nothing but the frozen React Native workspace", () => {
  const step = parse(readFileSync(".github/workflows/dependency-audit.yml", "utf8")).jobs["bun-audit"].steps
    .find((candidate) => candidate.name === "Audit Bun dependencies").run;
  expect(step).toContain('bun audit --json > "$RUNNER_TEMP/bun-audit.json" || true');
  expect(step).toContain('bun scripts/ci/frozen-rn-audit-ignores.js "$RUNNER_TEMP/bun-audit.json" > "$RUNNER_TEMP/frozen-rn-ignores.txt"');
  expect(step.indexOf("frozen-rn-audit-ignores.js")).toBeLessThan(step.indexOf("if ! bun audit"));
  expect(step).toContain('"${frozen_rn_ignores[@]}"');

  const cssWhat = [1, 2].map((n) => ({ url: `https://github.com/advisories/GHSA-cssw-hat${n}-000${n}` }));
  const report = { "css-what": cssWhat, hono: [{ url: "https://github.com/advisories/GHSA-hono-0000-0001" }] };
  expect(frozenReactNativeIgnores(report, bunLock())).toEqual(cssWhat.map((advisory, index) => ({
    name: "css-what", id: `GHSA-cssw-hat${index + 1}-000${index + 1}`,
  })));
  for (const workspace of ["apps/desktop", "packages/core", "apps/cloud", "apps/mcp-server", ""]) {
    const lock = bunLock();
    lock.workspaces[workspace].dependencies = { ...lock.workspaces[workspace].dependencies, "react-native-svg": "15.12.1" };
    expect(frozenReactNativeIgnores(report, lock)).toEqual([]);
  }
  const transitive = bunLock();
  transitive.packages.hono[2] = { ...transitive.packages.hono[2], dependencies: { ...transitive.packages.hono[2]?.dependencies, "css-select": "^5.1.0" } };
  expect(frozenReactNativeIgnores(report, transitive)).toEqual([]);
  expect(() => frozenReactNativeIgnores({ "css-what": [{ url: "https://evil.example/GHSA-cssw-hat1-0001" }] }, bunLock())).toThrow(/without a GHSA URL/);
  expect(frozenReactNativeIgnores({ "whisper.rn": [{ url: "https://github.com/advisories/GHSA-whis-per0-0001" }] }, bunLock())).toEqual([]);
});

test("every node_modules package a native build reads counts as shipped in the Bun audit", () => {
  const shipped = shippedPackageNames(bunLock());
  const nativeBuildFiles = [
    ...execFileSync("git", ["ls-files", ".github/workflows/release-*.yml", "apps/ios-native/scripts", "apps/android-native/android"], { encoding: "utf8" })
      .trim().split("\n").filter((path) => /\.(ya?ml|sh|py|kts)$|CMakeLists\.txt$/.test(path)),
  ];
  const packages = new Set(nativeBuildFiles.flatMap((path) => [...readFileSync(path, "utf8")
    .matchAll(/node_modules\/((?:@[\w.-]+\/)?[\w.-]+)/g)].map((match) => match[1]).filter((name) => name !== ".bin")));
  expect([...packages].sort()).toEqual([...NATIVE_APP_PACKAGES_FROM_FROZEN_WORKSPACE].sort());
  for (const name of packages) expect([name, shipped.has(name)]).toEqual([name, true]);
});

const advisory = (name, id, range, severity) => ({
  name, dependency: name, range, severity, url: `https://github.com/advisories/${id}`,
});

const allowedReport = (profile) => {
  const vulnerabilities = {
    minimatch: {name: "minimatch", severity: "moderate", via: [
      advisory("minimatch", MINIMATCH_ADVISORY, ">=7.0.0 <11.0.1", "moderate"),
      advisory("minimatch", MINIMATCH_ESCAPE_ADVISORY, ">=7.4.0 <=11.0.7", "moderate"),
    ], nodes: ["node_modules/minimatch"]},
  };
  if (profile !== "desktop") {
    vulnerabilities.glob = {name: "glob", severity: "moderate", via: [
      advisory("glob", GLOB_ADVISORY, ">=9.0.0 <13.0.7", "moderate"),
      advisory("glob", GLOB_IGNORE_ADVISORY, ">=13.0.5 <=14.0.5", "moderate"),
      advisory("glob", GLOB_CHILD_MATCHES_ADVISORY, ">=10.4.0 <=15.0.4", "moderate"),
      advisory("glob", GLOB_CHILDREN_IGNORED_ADVISORY, ">=9.2.0 <15.0.14", "low"),
      "minimatch",
    ], nodes: ["node_modules/glob"]};
  }
  if (profile === "mobile") {
    vulnerabilities.tar = {name: "tar", severity: "high", nodes: ["node_modules/tar"], via: Object.entries(AUDIT_EXCEPTIONS.tar.advisories)
      .map(([id, {range, severity}]) => advisory("tar", id, range, severity))};
  }
  if (profile === "mobile") vulnerabilities["image-size"] = {
    name: "image-size", severity: "high", via: [
      advisory("image-size", IMAGE_SIZE_ADVISORIES[0], ">=1.2.0 <=2.0.2", "high"),
      advisory("image-size", IMAGE_SIZE_ADVISORIES[1], ">=0.6.3 <=2.0.2", "high"),
    ], nodes: ["node_modules/image-size"],
  };
  const count = (severity) => Object.values(vulnerabilities).filter((vulnerability) => vulnerability.severity === severity).length;
  return {auditReportVersion: 2, vulnerabilities, metadata: {vulnerabilities: {
    info: 0, low: count("low"), moderate: count("moderate"), high: count("high"), critical: 0, total: Object.keys(vulnerabilities).length,
  }}};
};

for (const profile of Object.keys(profiles)) {
  test(`${profile} npm audit accepts only the exact reviewed advisory set`, () => {
    expect(() => validateNpmAuditReport(allowedReport(profile), profile, npmLock(profile))).not.toThrow();
    if (profile === "mobile") expect(() => validateMobileAuditReport(allowedReport(profile))).not.toThrow();
    const unexpected = allowedReport(profile);
    unexpected.vulnerabilities.minimatch.via.push(advisory("minimatch", "GHSA-unexpected-advisory", ">=7.0.0 <11.0.1", "moderate"));
    expect(() => validateNpmAuditReport(unexpected, profile, npmLock(profile))).toThrow(/unexpected direct advisories/);
    const everyCopy = allowedReport(profile);
    everyCopy.vulnerabilities.minimatch.nodes = Object.keys(npmLock(profile).packages).filter((path) => path.endsWith("node_modules/minimatch"));
    expect(() => validateNpmAuditReport(everyCopy, profile, npmLock(profile))).not.toThrow();
    const broadened = allowedReport(profile);
    broadened.vulnerabilities.minimatch.via[0].range = "<11.0.1";
    expect(() => validateNpmAuditReport(broadened, profile, npmLock(profile))).toThrow(/unexpected direct advisories/);
    const outsideVersions = npmLock(profile);
    outsideVersions.packages["node_modules/minimatch"].version = "11.0.0";
    expect(() => validateNpmAuditReport(allowedReport(profile), profile, outsideVersions)).toThrow(/unreviewed/);
    const missing = allowedReport(profile);
    missing.vulnerabilities.minimatch.via = [];
    expect(() => validateNpmAuditReport(missing, profile, npmLock(profile))).toThrow(/invalid dependency record/);
  });

  test(`${profile} exceptions fail on version, topology, or runtime exposure drift`, () => {
    const consumerOf = (lock, name) => Object.keys(lock.packages).find((path) => path && lock.packages[path].dependencies?.[name]);
    const mutations = (name) => [
      (lock) => { lock.packages[`node_modules/${name}`].version = "99.0.0"; },
      (lock) => { lock.packages["node_modules/new-runtime"] = {version: "1.0.0", dependencies: {[name]: "*"}}; },
      (lock) => { lock.packages[`node_modules/nested/node_modules/${name}`] = {version: lock.packages[`node_modules/${name}`].version}; },
      (lock) => { lock.packages[""].dependencies = {...lock.packages[""].dependencies, [name]: "*"}; },
      (lock) => { lock.packages[consumerOf(lock, name)].dependencies[name] = "^0.10.0"; },
    ];
    for (const mutate of Object.keys(allowedReport(profile).vulnerabilities).flatMap(mutations)) {
      const lock = npmLock(profile);
      mutate(lock);
      expect(() => validateNpmAuditTopology(lock, profile)).toThrow(/unreviewed/);
    }
  });
}

test("npm exceptions reject malformed reports, API errors, unknown records, and altered IDs or ranges", () => {
  for (const mutate of [
    (r) => { r.error = {code: "EAUDITNETWORK"}; },
    (r) => { r.auditReportVersion = 1; },
    (r) => { r.vulnerabilities = []; },
    (r) => { delete r.metadata; },
    (r) => { r.metadata.vulnerabilities.total = 999; },
    (r) => { r.metadata.vulnerabilities.high = -1; },
    (r) => { r.vulnerabilities.glob.name = "unrelated"; },
    (r) => { r.vulnerabilities.glob.severity = "unknown"; },
    (r) => { r.vulnerabilities.glob.nodes = ["node_modules/unknown"]; },
    (r) => { r.vulnerabilities.glob.via[0].dependency = "unrelated"; },
    (r) => { r.vulnerabilities.glob.via[0].url = `https://evil.example/advisories/${GLOB_ADVISORY}`; },
    (r) => { r.vulnerabilities.glob.via[0].range = "*"; },
    (r) => { r.vulnerabilities.glob.via[0].severity = "critical"; },
    (r) => { delete r.vulnerabilities.glob.via[0].severity; },
    (r) => { r.vulnerabilities.glob.via.push(null); },
    (r) => { r.vulnerabilities.glob.via.push("unrelated"); },
    (r) => { r.vulnerabilities.glob.via.push(r.vulnerabilities.glob.via[0]); },
  ]) {
    const report = allowedReport("mobile");
    mutate(report);
    expect(() => validateMobileAuditReport(report)).toThrow();
  }
});

test("withdrawn deepmerge advisory no longer has an audit exception", () => {
  const report = allowedReport("mobile");
  report.vulnerabilities.deepmerge = {
    name: "deepmerge", severity: "low", nodes: ["node_modules/deepmerge"],
    via: [advisory("deepmerge", DEEPMERGE_ADVISORY, ">=4.2.0 <=4.3.1", "low")],
  };
  report.metadata.vulnerabilities.low += 1;
  report.metadata.vulnerabilities.total += 1;
  expect(() => validateMobileAuditReport(report)).toThrow(/unexpected direct advisories/);
});

test("npm advisory closure rejects missing dependencies and unrelated cycles", () => {
  const missing = allowedReport("mobile");
  missing.vulnerabilities["@expo/cli"] = {
    name: "@expo/cli", severity: "moderate", via: ["glob"], nodes: ["node_modules/@expo/cli"],
  };
  missing.metadata.vulnerabilities.moderate += 1;
  missing.metadata.vulnerabilities.total += 1;
  expect(() => validateMobileAuditReport(missing)).not.toThrow();
  delete missing.vulnerabilities.glob;
  missing.metadata.vulnerabilities.moderate -= 1;
  missing.metadata.vulnerabilities.total -= 1;
  expect(() => validateMobileAuditReport(missing)).toThrow(/unexpected direct advisories/);
  const unrelated = allowedReport("mobile");
  unrelated.vulnerabilities["metro-config"] = {name: "metro-config", severity: "high", via: ["metro"], nodes: ["node_modules/metro-config"]};
  unrelated.vulnerabilities.metro = {name: "metro", severity: "high", via: ["metro-config"], nodes: ["node_modules/metro"]};
  unrelated.metadata.vulnerabilities.high += 2;
  unrelated.metadata.vulnerabilities.total += 2;
  expect(() => validateMobileAuditReport(unrelated)).toThrow(/not caused by a reviewed build-tool advisory/);
});

test("Bun exceptions reject new runtime consumers, nested copies, and changed versions", () => {
  for (const mutate of [
    (lock) => { lock.packages.deepmerge[0] = "deepmerge@4.3.2"; },
    (lock) => { lock.packages.minimatch[0] = "minimatch@11.0.4"; },
    (lock) => { lock.packages["@expo/cli/glob"][0] = "glob@14.0.3"; },
    (lock) => { lock.packages["unexpected-runtime"] = ["unexpected-runtime@1.0.0", "", {dependencies: {deepmerge: "4.3.1"}}]; },
    (lock) => { lock.packages["nested/deepmerge"] = structuredClone(lock.packages.deepmerge); },
    (lock) => { lock.workspaces["apps/cloud"].dependencies.deepmerge = "4.3.1"; },
    (lock) => { lock.workspaces["packages/core"].dependencies = {...lock.workspaces["packages/core"].dependencies, deepmerge: "^4.3.1"}; },
  ]) {
    const lock = bunLock();
    mutate(lock);
    expect(() => validateBunAuditTopology(lock)).toThrow(/unreviewed/);
  }
});

test("Hono is pinned to the patched version throughout the Bun lock", () => {
  const manifest = JSON.parse(readFileSync("package.json", "utf8"));
  expect(manifest.overrides.hono).toBe("4.13.26");
  expect(manifest.resolutions.hono).toBe("4.13.26");
  const versions = Object.values(bunLock().packages).filter((metadata) => metadata[0].startsWith("hono@"));
  expect(versions.map((metadata) => metadata[0])).toEqual(["hono@4.13.26"]);
});

const buildToolImportNames = [
  "braces", "node-forge", "image-size", "micromatch", "chokidar", "fast-glob", "tailwindcss", "metro", "metro-config",
  "@expo/cli", "@expo/code-signing-certificates", "@expo/pkcs12", "jks-js", "nativewind/metro",
  "deepmerge", "@expo/config", "expo/config", "glob", "minimatch", "tar",
];


const EXPO_CONFIG_BUILD_TOOLS = ["@expo/cli", "@expo/metro-config", "@expo/prebuild-config", "eas-cli"];
const EXPO_CONFIG_RUNTIME_PACKAGES = ["expo", "expo-constants", "expo-manifests"];
test("deepmerge retains its build-only topology without the withdrawn advisory exception", () => {
  const workflow = readFileSync(".github/workflows/dependency-audit.yml", "utf8");
  const excepted = AUDIT_EXCEPTIONS.deepmerge;
  expect(excepted.advisories).toEqual({});
  expect(excepted.versions).toEqual(["4.3.1"]);
  expect(workflow).not.toContain(DEEPMERGE_ADVISORY);
  const consumers = new Set();
  const configUsers = new Set();
  for (const profile of Object.keys(profiles)) {
    for (const [path, metadata] of Object.entries(npmLock(profile).packages)) {
      const name = path.split("node_modules/").at(-1);
      const deps = {...metadata.dependencies, ...metadata.optionalDependencies};
      if (name === "deepmerge") expect(metadata.version).toBe(excepted.versions[0]);
      if ("deepmerge" in deps) consumers.add(name);
      if ("@expo/config" in deps) configUsers.add(name);
    }
  }
  for (const metadata of Object.values(bunLock().packages)) {
    const name = metadata[0].slice(0, metadata[0].lastIndexOf("@"));
    const deps = {...metadata[2]?.dependencies, ...metadata[2]?.optionalDependencies};
    if (name === "deepmerge") expect(metadata[0]).toBe(`deepmerge@${excepted.versions[0]}`);
    if ("deepmerge" in deps) consumers.add(name);
    if ("@expo/config" in deps) configUsers.add(name);
  }
  expect([...consumers]).toEqual(["@expo/config"]);
  expect([...configUsers].sort()).toEqual([...EXPO_CONFIG_BUILD_TOOLS, ...EXPO_CONFIG_RUNTIME_PACKAGES].filter((name) => configUsers.has(name)).sort());
  const installed = (path) => readdirSync(path, {withFileTypes: true}).flatMap((entry) => {
    if (entry.name === "node_modules") return [];
    const child = join(path, entry.name);
    return entry.isDirectory() ? installed(child) : /\.[cm]?[jt]sx?$/.test(entry.name) && !entry.name.endsWith(".d.ts") ? [child] : [];
  });
  for (const name of EXPO_CONFIG_RUNTIME_PACKAGES) {
    const root = dirname(rootRequire.resolve(`${name}/package.json`));
    const runtimeImports = installed(root).filter((path) => /@expo\/config/.test(readFileSync(path, "utf8")))
      .flatMap((path) => buildToolImports(readFileSync(path, "utf8"), path).filter((spec) => spec.startsWith("@expo/config"))
        .map(() => path.slice(root.length + 1)))
      .filter((path) => !/^(config|scripts)\//.test(path));
    expect([name, runtimeImports]).toEqual([name, []]);
  }
});
const buildToolImports = (source, path = "runtime.ts") => {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const matches = [];
  const visit = (node) => {
    let literal;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) literal = node.moduleSpecifier;
    else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
      || (ts.isIdentifier(node.expression) && node.expression.text === "require"))) literal = node.arguments[0];
    if (literal && ts.isStringLiteralLike(literal)
      && buildToolImportNames.some((name) => literal.text === name || literal.text.startsWith(`${name}/`))) matches.push(literal.text);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return matches;
};

test("runtime exposure guard catches static, side-effect, dynamic, and template-literal imports", () => {
  for (const source of [
    'import {expand} from "braces";',
    'import "node-forge";',
    'export * from "micromatch";',
    'require ("@expo/cli/build");',
    'import(`node-forge`);',
  ]) expect(buildToolImports(source)).toHaveLength(1);
  expect(buildToolImports('import {Text} from "react-native"; const label = "braces";')).toEqual([]);
});

test("shipped runtime sources never import the excepted Node build-tool chains", () => {
  const files = (path) => readdirSync(path, {withFileTypes: true}).flatMap((entry) => {

    if (["node_modules", "__tests__", ".expo", "dist", "build", ".build", "Pods"].includes(entry.name)) return [];
    const child = join(path, entry.name);
    return entry.isDirectory() ? files(child) : /\.[cm]?[jt]sx?$/.test(entry.name) && !/\.(test|spec)\./.test(entry.name) ? [child] : [];
  });
  const roots = [
    "apps/desktop/src", "apps/mobile/app", "apps/mobile/lib", "apps/mobile/components", "apps/mobile/hooks",
    "apps/mobile/contexts", "apps/mobile/constants", "apps/mobile/utils", "apps/mobile/modules", "apps/mobile/shims",
    "apps/android-native/bundle", "apps/ios-native/bundle",
    "packages/core/src", "apps/cloud/src", "apps/mcp-server/src",
  ];
  const sources = [...roots.flatMap(files), "apps/mobile/index.js", "apps/mobile/polyfills.js"];

  const imports = sources.flatMap((path) => {
    const source = readFileSync(path, "utf8");
    if (!buildToolImportNames.some((name) => source.includes(name))) return [];
    return buildToolImports(source, path).map((name) => `${path}: ${name}`);
  });
  expect(imports).toEqual([]);
}, 20_000);

test("glob, minimatch and tar exceptions name only the reviewed advisories and fail once a locked line accepts the fix", () => {
  const workflow = readFileSync(".github/workflows/dependency-audit.yml", "utf8");
  expect(AUDIT_EXCEPTIONS.glob).toEqual({versions: ["6.0.4", "7.2.3", "10.5.0", "13.0.1", "13.0.6"], advisories: {
    [GLOB_ADVISORY]: {range: ">=9.0.0 <13.0.7", severity: "moderate"},
    [GLOB_IGNORE_ADVISORY]: {range: ">=13.0.5 <=14.0.5", severity: "moderate"},
    [GLOB_CHILD_MATCHES_ADVISORY]: {range: ">=10.4.0 <=15.0.4", severity: "moderate"},
    [GLOB_CHILDREN_IGNORED_ADVISORY]: {range: ">=9.2.0 <15.0.14", severity: "low"},
  }});
  expect(AUDIT_EXCEPTIONS.minimatch).toEqual({versions: ["3.1.5", "5.1.8", "9.0.9", "10.2.4", "10.2.6"], advisories: {
    [MINIMATCH_ADVISORY]: {range: ">=7.0.0 <11.0.1", severity: "moderate"},
    [MINIMATCH_ESCAPE_ADVISORY]: {range: ">=7.4.0 <=11.0.7", severity: "moderate"},
  }});
  expect(AUDIT_EXCEPTIONS.tar.versions).toEqual(["7.5.24"]);
  expect(TAR_ADVISORIES).toHaveLength(22);
  expect(Object.values(AUDIT_EXCEPTIONS.tar.advisories).every(({range}) => !Bun.semver.satisfies("8.0.2", range))).toBe(true);
  const steps = parse(workflow).jobs["bun-audit"].steps;
  const upstream = steps.at(-1);
  expect(upstream.name).toBe("Check upstream fixes for audit exceptions");
  expect(upstream.if).toBe("always()");
  expect(upstream.run).not.toContain("deepmerge");
  expect(upstream.run.trim().endsWith("bun scripts/ci/check-audit-exception-upstreams.js")).toBe(true);
  expect(steps.slice(0, -1).some((step) => /check-audit-exception-upstreams|npm view deepmerge/.test(step.run ?? ""))).toBe(false);
  expect(UPSTREAM_GUARDS.filter((guard) => guard.dependency === "glob").map((guard) => [guard.consumer, guard.fixed, guard.advisory]))
    .toEqual([
      ["@expo/cli", "14.0.6", GLOB_ADVISORY], ["@expo/cli", "14.0.6", GLOB_IGNORE_ADVISORY],
      ["@expo/cli", "15.0.5", GLOB_CHILD_MATCHES_ADVISORY], ["@expo/cli", "15.0.14", GLOB_CHILDREN_IGNORED_ADVISORY],
    ]);
  const minimatchConsumers = UPSTREAM_GUARDS.filter((guard) => guard.dependency === "minimatch");
  const consumerNames = [
    "eslint", "@eslint/config-array", "@eslint/eslintrc", "glob", "glob", "glob", "@expo/cli", "@expo/fingerprint", "@expo/metro-config",
  ];
  for (const [id, fixed] of [[MINIMATCH_ADVISORY, "11.0.1"], [MINIMATCH_ESCAPE_ADVISORY, "11.0.8"]]) {
    const guards = minimatchConsumers.filter((guard) => guard.advisory === id);
    expect(guards.every((guard) => guard.fixed === fixed)).toBe(true);
    expect(guards.map((guard) => guard.consumer)).toEqual(consumerNames);
  }
  expect(minimatchConsumers).toHaveLength(consumerNames.length * 2);
  expect(UPSTREAM_GUARDS.filter((guard) => guard.dependency === "tar").map((guard) => [guard.consumer, guard.range, guard.fixed]))
    .toEqual([["@expo/cli", "^54.0.20", "8.0.2"]]);
  const [globGuard] = UPSTREAM_GUARDS;
  expect(upstreamGuardFailure(globGuard, ["^13.0.0", "^13.0.0"])).toBeNull();
  expect(upstreamGuardFailure(globGuard, "^13.0.0")).toBeNull();
  expect(upstreamGuardFailure(globGuard, ["^13.0.0", "^13.0.0 || ^14.0.6"])).toContain("drop the GHSA-3g3m-2fjr-6pw4 audit exception");
  expect(upstreamGuardFailure(globGuard, ["^14.0.0"])).toContain("now accepts glob 14.0.6");
  expect(upstreamGuardFailure(globGuard, [])).toContain("no longer depends on glob");
  expect(upstreamGuardFailure(minimatchConsumers[0], ["^3.1.5"])).toBeNull();
  expect(upstreamGuardFailure(minimatchConsumers[0], ["^11.0.1"])).toContain("now accepts minimatch 11.0.1");
  const tarGuard = UPSTREAM_GUARDS.find((guard) => guard.dependency === "tar");
  expect(upstreamGuardFailure(tarGuard, ["^7.5.2"])).toBeNull();
  expect(upstreamGuardFailure(tarGuard, ["^7.5.2 || ^8.0.2"])).toContain("now accepts tar 8.0.2");
});

test("every locked glob and minimatch consumer in bun.lock sits inside a guarded release line", () => {
  const lockText = bunLockText;
  expect(unwatchedLockedVersions(lockText)).toEqual([]);
  expect(bunLockedVersions(lockText, "glob")).toEqual(["10.5.0", "13.0.0", "7.2.3"]);
  const movedLine = lockText.replace('["@expo/cli@54.0.20"', '["@expo/cli@55.0.1"');
  expect(unwatchedLockedVersions(movedLine)).toEqual([
    "@expo/cli@55.0.1 in bun.lock is outside the GHSA-3g3m-2fjr-6pw4 guard ranges ^54.0.20 for glob: move the guard to the locked line.",
    "@expo/cli@55.0.1 in bun.lock is outside the GHSA-qxr8-q827-836c guard ranges ^54.0.20 for glob: move the guard to the locked line.",
    "@expo/cli@55.0.1 in bun.lock is outside the GHSA-ph72-6qx5-m2gq guard ranges ^54.0.20 for glob: move the guard to the locked line.",
    "@expo/cli@55.0.1 in bun.lock is outside the GHSA-w4g8-mp59-hhc3 guard ranges ^54.0.20 for glob: move the guard to the locked line.",
    "@expo/cli@55.0.1 in bun.lock is outside the GHSA-g3hv-75wg-m249 guard ranges ^54.0.20 for minimatch: move the guard to the locked line.",
    "@expo/cli@55.0.1 in bun.lock is outside the GHSA-c859-jr93-m5j4 guard ranges ^54.0.20 for minimatch: move the guard to the locked line.",
    "@expo/cli@55.0.1 in bun.lock is outside the tar <8.0.2 guard ranges ^54.0.20 for tar: move the guard to the locked line.",
  ]);
  const newGlobLine = lockText.replace('["glob@7.2.3"', '["glob@8.1.0"');
  expect(unwatchedLockedVersions(newGlobLine)).toEqual([
    "glob@8.1.0 in bun.lock is outside the GHSA-g3hv-75wg-m249 guard ranges ^7.2.3, ^10.5.0, ^13.0.0 for minimatch: move the guard to the locked line.",
    "glob@8.1.0 in bun.lock is outside the GHSA-c859-jr93-m5j4 guard ranges ^7.2.3, ^10.5.0, ^13.0.0 for minimatch: move the guard to the locked line.",
  ]);
  const dropped = lockText.replaceAll('["@expo/fingerprint@0.15.4"', '["@expo/fingerprint-gone@0.15.4"');
  expect(unwatchedLockedVersions(dropped)).toEqual([
    "@expo/fingerprint is no longer in bun.lock: re-check the GHSA-g3hv-75wg-m249 guard for minimatch.",
    "@expo/fingerprint is no longer in bun.lock: re-check the GHSA-c859-jr93-m5j4 guard for minimatch.",
  ]);
});

test("the desktop and android-native npm audits each run through their exact validator profile", () => {
  const run = parse(readFileSync(".github/workflows/dependency-audit.yml", "utf8")).jobs["bun-audit"].steps
    .find((step) => step.name === "Audit shipped npm package locks").run;
  for (const line of [
    'npm audit --prefix apps/desktop --audit-level=low --json > "$desktop_audit_report"',
    'bun scripts/ci/validate-npm-audit.js "$desktop_audit_report" desktop',
    "npm audit --prefix packages/core --audit-level=low\n",
    'npm audit --prefix apps/android-native/build-tools --audit-level=low --json > "$android_native_audit_report"',
    'bun scripts/ci/validate-npm-audit.js "$android_native_audit_report" android-native',
  ]) expect(run).toContain(line);
  expect(run.match(/validate-(?:mobile-)?npm-audit\.js/g)).toHaveLength(2);
});

test("topology closure follows peer dependencies", () => {
  const lock = npmLock("mobile");
  lock.packages["node_modules/peer-consumer"] = {version: "1.0.0", peerDependencies: {minimatch: "*"}};
  expect(() => validateNpmAuditTopology(lock, "mobile")).toThrow(/unreviewed/);
  const bun = bunLock();
  bun.packages["peer-consumer"] = ["peer-consumer@1.0.0", "", {peerDependencies: {glob: "*"}}];
  expect(() => validateBunAuditTopology(bun)).toThrow(/unreviewed/);
});
