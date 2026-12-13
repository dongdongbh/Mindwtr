import { readFileSync } from "node:fs";
import ts from "typescript";

export const FROZEN_REACT_NATIVE_WORKSPACE = "apps/mobile";
export const NATIVE_APP_PACKAGES_FROM_FROZEN_WORKSPACE = ["whisper.rn"];

export const parseBunLock = (text) => {
  const parsed = ts.parseConfigFileTextToJson("bun.lock", text);
  if (parsed.error) throw new Error(`Failed to parse bun.lock: ${parsed.error.messageText}`);
  return parsed.config;
};

const keySegments = (key) => key.split("/").reduce((segments, part) => {
  const last = segments.at(-1);
  if (last?.startsWith("@") && !last.includes("/")) segments[segments.length - 1] = `${last}/${part}`;
  else segments.push(part);
  return segments;
}, []);

const packageName = (metadata) => metadata[0].slice(0, metadata[0].lastIndexOf("@"));

const dependencyNames = (manifest) => Object.keys({
  ...manifest?.dependencies, ...manifest?.devDependencies, ...manifest?.optionalDependencies, ...manifest?.peerDependencies,
});

export const shippedPackageNames = (lock) => {
  const resolve = (scope, dependency) => {
    for (let depth = scope.length; depth >= 0; depth -= 1) {
      const key = [...scope.slice(0, depth), dependency].join("/");
      if (lock.packages[key]) return key;
    }
    return undefined;
  };
  const names = new Set();
  const visitedKeys = new Set();
  const visitedWorkspaces = new Set();
  const pending = [];
  const enqueueWorkspace = (path) => {
    if (visitedWorkspaces.has(path)) return;
    visitedWorkspaces.add(path);
    const manifest = lock.workspaces[path];
    const scope = path ? [manifest.name] : [];
    for (const dependency of dependencyNames(manifest)) pending.push(resolve(scope, dependency));
  };
  for (const path of Object.keys(lock.workspaces)) {
    if (path !== FROZEN_REACT_NATIVE_WORKSPACE) enqueueWorkspace(path);
  }
  const frozenScope = [lock.workspaces[FROZEN_REACT_NATIVE_WORKSPACE].name];
  for (const dependency of NATIVE_APP_PACKAGES_FROM_FROZEN_WORKSPACE) {
    const key = resolve(frozenScope, dependency);
    if (!key) throw new Error(`${dependency} is missing from bun.lock, but the native apps build it from node_modules`);
    pending.push(key);
  }
  while (pending.length) {
    const key = pending.pop();
    if (!key || visitedKeys.has(key)) continue;
    visitedKeys.add(key);
    const metadata = lock.packages[key];
    const workspace = metadata[0].match(/@workspace:(.+)$/)?.[1];
    if (workspace !== undefined) {
      enqueueWorkspace(workspace);
      continue;
    }
    names.add(packageName(metadata));
    for (const dependency of dependencyNames(metadata[2])) pending.push(resolve(keySegments(key), dependency));
  }
  return names;
};

export const frozenReactNativeIgnores = (report, lock) => {
  const shipped = shippedPackageNames(lock);
  return Object.entries(report).filter(([name]) => !shipped.has(name)).flatMap(([name, advisories]) => advisories.map((advisory) => {
    const id = advisory.url?.match(/\/advisories\/(GHSA-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{4})$/)?.[1];
    if (!id) throw new Error(`bun audit returned an advisory for ${name} without a GHSA URL`);
    return { name, id };
  }));
};

if (import.meta.main) {
  try {
    const reportPath = process.argv[2];
    if (!reportPath) throw new Error("usage: frozen-rn-audit-ignores.js <bun-audit.json>");
    const report = JSON.parse(readFileSync(reportPath, "utf8"));
    if (report === null || typeof report !== "object" || Array.isArray(report)) throw new Error("bun audit returned a malformed report");
    for (const { name, id } of frozenReactNativeIgnores(report, parseBunLock(readFileSync("bun.lock", "utf8")))) {
      console.error(`${id} in ${name} reaches only the frozen React Native workspace ${FROZEN_REACT_NATIVE_WORKSPACE}`);
      console.log(`--ignore=${id}`);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
