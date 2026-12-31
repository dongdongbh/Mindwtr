import { readFileSync } from "node:fs";

export const AUDIT_EXCEPTIONS = {
  deepmerge: { versions: ["4.3.1"], advisories: {} },
  glob: { versions: ["6.0.4", "7.2.3", "10.5.0", "13.0.1", "13.0.6"], advisories: {
    "GHSA-3g3m-2fjr-6pw4": { range: ">=9.0.0 <13.0.7", severity: "moderate" },
    "GHSA-qxr8-q827-836c": { range: ">=13.0.5 <=14.0.5", severity: "moderate" },
    "GHSA-ph72-6qx5-m2gq": { range: ">=10.4.0 <=15.0.4", severity: "moderate" },
    "GHSA-w4g8-mp59-hhc3": { range: ">=9.2.0 <15.0.14", severity: "low" },
  } },
  minimatch: { versions: ["3.1.5", "5.1.8", "9.0.9", "10.2.4", "10.2.6"], advisories: {
    "GHSA-g3hv-75wg-m249": { range: ">=7.0.0 <11.0.1", severity: "moderate" },
    "GHSA-c859-jr93-m5j4": { range: ">=7.4.0 <=11.0.7", severity: "moderate" },
  } },
  tar: { versions: ["7.5.24"], advisories: {
    "GHSA-25mm-r35j-6hgm": { range: ">=7.5.22 <8.0.0", severity: "high" },
    "GHSA-343g-5v7x-x325": { range: "<8.0.0", severity: "high" },
    "GHSA-3wwj-8j6r-q339": { range: ">=7.5.5 <8.0.0", severity: "high" },
    "GHSA-4pf9-5fpx-xmr6": { range: ">=7.5.5 <8.0.0", severity: "high" },
    "GHSA-5qxq-cgm8-6j7r": { range: "<8.0.0", severity: "high" },
    "GHSA-6wwr-g865-f46r": { range: ">=7.5.22 <8.0.0", severity: "high" },
    "GHSA-72fp-85cc-g945": { range: ">=7.5.22 <8.0.0", severity: "high" },
    "GHSA-7c32-79xj-j3jp": { range: "<8.0.2", severity: "high" },
    "GHSA-9239-v992-p74f": { range: "<8.0.0", severity: "high" },
    "GHSA-98v3-7xjr-fg83": { range: ">=7.5.22 <8.0.0", severity: "high" },
    "GHSA-9hmx-4f52-v64x": { range: "<8.0.0", severity: "high" },
    "GHSA-ffhw-4r4q-5cwv": { range: "<8.0.0", severity: "high" },
    "GHSA-gvrf-jx37-rjv5": { range: "<8.0.0", severity: "high" },
    "GHSA-hqgx-p3r3-2cfg": { range: "<8.0.0", severity: "high" },
    "GHSA-jmj2-9c5q-vw73": { range: ">=7.5.5 <8.0.0", severity: "high" },
    "GHSA-mhqm-9wj8-w7r4": { range: "<8.0.0", severity: "high" },
    "GHSA-mpg7-vg3p-wc3m": { range: "<8.0.0", severity: "high" },
    "GHSA-p96f-8xj2-g85p": { range: ">=7.0.0 <8.0.0", severity: "moderate" },
    "GHSA-qv2w-fc3h-pm27": { range: "<8.0.0", severity: "high" },
    "GHSA-rgjp-p5j7-w36x": { range: ">=7.5.0 <8.0.0", severity: "high" },
    "GHSA-wpwg-r92p-fjjh": { range: "<8.0.0", severity: "high" },
    "GHSA-xm6h-2993-3ch9": { range: "<8.0.0", severity: "high" },
  } },
  "image-size": { versions: ["1.2.1"], advisories: {
    "GHSA-5p2g-fcmc-qvqq": { range: ">=1.2.0 <=2.0.2", severity: "high" },
    "GHSA-w3rx-r6r6-pgpr": { range: ">=0.6.3 <=2.0.2", severity: "high" },
  } },
};
const PROFILE_ROOTS = {
  mobile: ["image-size", "deepmerge", "glob", "minimatch", "tar"], desktop: ["minimatch"],
  "android-native": ["glob", "minimatch"],
};
export const PROFILE_PREFIXES = {
  mobile: "apps/mobile", desktop: "apps/desktop", "android-native": "apps/android-native/build-tools",
};
const reviewedTopology = JSON.parse(readFileSync(new URL("./audit-build-tool-topology.json", import.meta.url), "utf8"));
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const dependencyName = (path) => path.split("node_modules/").at(-1);
const sorted = (value) => JSON.stringify(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([name, metadata]) => [
  name, { ...metadata, edges: Object.fromEntries(Object.entries(metadata.edges).sort(([a], [b]) => a.localeCompare(b))) },
]));


export const npmAuditTopology = (lockfile, profile) => {
  if (!PROFILE_ROOTS[profile] || lockfile?.lockfileVersion !== 3 || !isRecord(lockfile.packages)) throw new Error("invalid audit profile or npm lockfile");
  const names = new Set(PROFILE_ROOTS[profile]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const [path, metadata] of Object.entries(lockfile.packages)) {
      if (!path || !isRecord(metadata)) continue;
      if (Object.keys({ ...metadata.dependencies, ...metadata.optionalDependencies, ...metadata.peerDependencies }).some((name) => names.has(name))) {
        const name = dependencyName(path);
        if (!names.has(name)) { names.add(name); changed = true; }
      }
    }
  }
  const graph = {};
  for (const [path, metadata] of Object.entries(lockfile.packages)) {
    if (path && !names.has(dependencyName(path))) continue;
    if (!isRecord(metadata)) throw new Error("invalid npm lockfile package metadata");
    const edges = {};
    for (const kind of ["dependencies", "optionalDependencies", "peerDependencies", "devDependencies"]) {
      for (const [name, version] of Object.entries(metadata[kind] ?? {})) if (names.has(name)) edges[`${kind}:${name}`] = version;
    }
    graph[path] = { version: path ? metadata.version : null, edges };
  }
  return graph;
};

export const validateNpmAuditTopology = (lockfile, profile) => {
  if (sorted(npmAuditTopology(lockfile, profile)) !== sorted(reviewedTopology[profile])) throw new Error(`unreviewed ${profile} build-tool dependency topology or version; remove or review the audit exceptions`);
};

export const bunAuditTopology = (lockfile) => {
  if (!isRecord(lockfile?.packages) || !isRecord(lockfile.workspaces)) throw new Error("invalid Bun lockfile");
  const names = new Set(Object.keys(AUDIT_EXCEPTIONS));
  let changed = true;
  while (changed) {
    changed = false;
    for (const metadata of Object.values(lockfile.packages)) {
      if (Object.keys({ ...metadata[2]?.dependencies, ...metadata[2]?.optionalDependencies, ...metadata[2]?.peerDependencies }).some((name) => names.has(name))) {
        const name = metadata[0].slice(0, metadata[0].lastIndexOf("@"));
        if (!names.has(name)) { names.add(name); changed = true; }
      }
    }
  }
  const graph = {};
  for (const [path, metadata] of Object.entries(lockfile.packages)) {
    if (!names.has(metadata[0].slice(0, metadata[0].lastIndexOf("@")))) continue;
    const edges = {};
    for (const kind of ["dependencies", "optionalDependencies", "peerDependencies"]) {
      for (const [name, version] of Object.entries(metadata[2]?.[kind] ?? {})) if (names.has(name)) edges[`${kind}:${name}`] = version;
    }
    graph[path] = { version: metadata[0], edges };
  }
  for (const [path, metadata] of Object.entries(lockfile.workspaces)) {
    const edges = {};
    for (const kind of ["dependencies", "optionalDependencies", "devDependencies"]) {
      for (const [name, version] of Object.entries(metadata[kind] ?? {})) if (names.has(name)) edges[`${kind}:${name}`] = version;
    }
    if (Object.keys(edges).length) graph[`workspace:${path}`] = { version: null, edges };
  }
  return graph;
};

export const validateBunAuditTopology = (lockfile) => {
  if (sorted(bunAuditTopology(lockfile)) !== sorted(reviewedTopology.bun)) throw new Error("unreviewed Bun build-tool dependency topology or version; remove or review the audit exceptions");
};

export const validateNpmAuditReport = (report, profile, lockfile) => {
  validateNpmAuditTopology(lockfile, profile);
  if (!isRecord(report) || Object.hasOwn(report, "error") || report.auditReportVersion !== 2 || !isRecord(report.vulnerabilities)) throw new Error("npm audit returned an error or malformed report");
  const vulnerabilities = report.vulnerabilities;
  const counts = report.metadata?.vulnerabilities;
  const severities = ["info", "low", "moderate", "high", "critical"];
  if (!isRecord(counts) || [...severities, "total"].some((key) => !Number.isInteger(counts[key]) || counts[key] < 0)
    || counts.total !== Object.keys(vulnerabilities).length
    || severities.reduce((sum, severity) => sum + counts[severity], 0) !== counts.total) throw new Error("npm audit returned invalid vulnerability counts");

  const directAdvisories = [];
  const edges = new Map();
  const observedCounts = Object.fromEntries(severities.map((severity) => [severity, 0]));
  for (const [name, vulnerability] of Object.entries(vulnerabilities)) {
    if (!isRecord(vulnerability) || vulnerability.name !== name || !severities.includes(vulnerability.severity)
      || !Array.isArray(vulnerability.via) || !vulnerability.via.length
      || !Array.isArray(vulnerability.nodes) || !vulnerability.nodes.length) throw new Error(`npm audit returned an invalid dependency record for ${name}`);
    observedCounts[vulnerability.severity] += 1;
    for (const node of vulnerability.nodes) {
      if (typeof node !== "string" || dependencyName(node) !== name || !isRecord(lockfile.packages[node])) throw new Error(`npm audit returned an unknown lockfile node for ${name}`);
    }
    const causes = [];
    for (const cause of vulnerability.via) {
      if (typeof cause === "string") {
        if (!vulnerability.nodes.some((node) => ["dependencies", "optionalDependencies", "peerDependencies"]
          .some((kind) => cause in (lockfile.packages[node][kind] ?? {})))) throw new Error(`npm audit returned an unrecognized dependency edge ${name} -> ${cause}`);
        causes.push(cause);
      } else if (isRecord(cause)) {
        const match = typeof cause.url === "string" && cause.url.match(/^https:\/\/github\.com\/advisories\/(GHSA-[a-z0-9-]+)$/);
        if (!match || cause.name !== name || cause.dependency !== name || !PROFILE_ROOTS[profile].includes(name)
          || AUDIT_EXCEPTIONS[name]?.advisories[match[1]]?.range !== cause.range
          || AUDIT_EXCEPTIONS[name].advisories[match[1]].severity !== cause.severity
          || vulnerability.nodes.some((node) => !AUDIT_EXCEPTIONS[name].versions.includes(lockfile.packages[node].version))) throw new Error(`npm audit returned unexpected direct advisories for ${name}`);
        directAdvisories.push(`${name}:${match[1]}`);
      } else throw new Error(`npm audit returned an invalid cause for ${name}`);
    }
    edges.set(name, causes);
  }
  if (severities.some((severity) => observedCounts[severity] !== counts[severity])) throw new Error("npm audit returned inconsistent severity counts");
  const expected = PROFILE_ROOTS[profile].flatMap((name) => Object.keys(AUDIT_EXCEPTIONS[name].advisories).map((id) => `${name}:${id}`)).sort();
  if (JSON.stringify(directAdvisories.sort()) !== JSON.stringify(expected)) throw new Error("npm audit returned unexpected direct advisories; exceptions require the exact reviewed advisory set");
  for (const [name, causes] of edges) for (const cause of causes) if (!edges.has(cause)) throw new Error(`npm audit linked ${name} to missing vulnerability ${cause}`);
  const reachesAllowedCause = (name, visiting = new Set()) => {
    if (PROFILE_ROOTS[profile].includes(name)) return true;
    if (visiting.has(name)) return false;
    const next = new Set(visiting).add(name);
    return (edges.get(name) ?? []).some((cause) => reachesAllowedCause(cause, next));
  };
  for (const name of edges.keys()) if (!reachesAllowedCause(name)) throw new Error(`npm audit vulnerability ${name} is not caused by a reviewed build-tool advisory`);
};

if (import.meta.main) {
  try {
    const [reportPath, profile] = process.argv.slice(2);
    if (!reportPath || !PROFILE_PREFIXES[profile]) throw new Error("usage: validate-npm-audit.js <report.json> <mobile|desktop|android-native>");
    const lockfile = JSON.parse(readFileSync(`${PROFILE_PREFIXES[profile]}/package-lock.json`, "utf8"));
    validateNpmAuditReport(JSON.parse(readFileSync(reportPath, "utf8")), profile, lockfile);
    console.log(`Accepted only the reviewed ${profile} build-tool advisory closure.`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
