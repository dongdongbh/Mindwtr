import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const pinned = readFileSync(".bun-version", "utf8").trim();
const [major, minor, patch] = pinned.split(".").map(Number);
const otherMinor = `${major}.${minor + 1}.${patch}`;
const otherPatch = `${major}.${minor}.${patch + 1}`;
const folders = [];

afterAll(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

const bunThatReports = (version) => {
  const folder = mkdtempSync(join(tmpdir(), "mindwtr-bun-version-"));
  folders.push(folder);
  const program = join(folder, "bun");
  writeFileSync(program, `#!/bin/sh\necho ${version}\n`);
  chmodSync(program, 0o755);
  return { folder, program };
};

const check = (inPath, startedBy = inPath, args = ["scripts/ci/check-bun-version.sh"]) =>
  spawnSync("/bin/bash", args, {
    encoding: "utf8",
    env: { PATH: `${inPath.folder}:/usr/bin:/bin`, npm_execpath: startedBy.program },
  });

test("accepts the pinned Bun without a message", () => {
  const result = check(bunThatReports(pinned));
  expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: "" });
});

test("warns about another patch number and goes on", () => {
  const bun = bunThatReports(otherPatch);
  const result = check(bun);
  expect(result.status).toBe(0);
  for (const text of ["Warning", otherPatch, pinned, bun.program]) expect(result.stderr).toContain(text);
});

test("stops when the Bun in PATH has another minor number, although another Bun started the script", () => {
  const wrong = bunThatReports(otherMinor);
  const result = check(wrong, bunThatReports(pinned));
  expect(result.status).toBe(1);
  for (const text of [otherMinor, pinned, wrong.program, "Fix:"]) expect(result.stderr).toContain(text);
});

test("stops when the Bun that started the script has another minor number, although PATH has the pinned one", () => {
  const wrong = bunThatReports(otherMinor);
  const result = check(bunThatReports(pinned), wrong);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(wrong.program);
});

test("governance stops before its other checks", () => {
  const result = check(bunThatReports(otherMinor), undefined, ["scripts/ci/governance.sh"]);
  expect(result.status).toBe(1);
  expect(result.stdout.match(/^==> .*$/gm)).toEqual(["==> Bun version check"]);
});

test("verify compares the versions before everything else", () => {
  const { verify } = JSON.parse(readFileSync("package.json", "utf8")).scripts;
  expect(verify.split(" && ")[0]).toBe("bash scripts/ci/check-bun-version.sh");
});
