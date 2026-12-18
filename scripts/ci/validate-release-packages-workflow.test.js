import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";

const packageSteps = () => parse(readFileSync(".github/workflows/release.yml", "utf8")).jobs["update-packages"].steps;
const stepIndex = (steps, name) => steps.findIndex((step) => step.name === name);

test("the Scoop manifest is pushed before any winget step can fail", () => {
  const steps = packageSteps();
  const scoopPush = stepIndex(steps, "Commit and push Scoop manifest");
  expect(scoopPush).toBeGreaterThan(stepIndex(steps, "Update Scoop manifest"));
  for (const name of ["Check Winget package exists", "Checkout winget-pkgs fork", "Prepare Winget manifests", "Submit Winget PR"]) {
    expect(stepIndex(steps, name)).toBeGreaterThan(scoopPush);
  }
});

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const fakeGh = `#!/usr/bin/env bash
echo "$*" >> "$GH_CALLS"
if [ "$1 $2" = "pr list" ]; then
  filter=""
  while [ $# -gt 0 ]; do
    if [ "$1" = "--jq" ]; then filter="$2"; fi
    shift
  done
  jq -r "$filter" "$GH_PR_STATE"
  exit 0
fi
if [ "$1 $2" = "pr create" ]; then
  jq '. + [{"url": "https://github.com/microsoft/winget-pkgs/pull/3", "state": "OPEN", "headRepositoryOwner": {"login": "dongdongbh"}}]' "$GH_PR_STATE" > "$GH_PR_STATE.next"
  mv "$GH_PR_STATE.next" "$GH_PR_STATE"
  exit 0
fi
exit 1
`;

const earlierPullRequests = [
  { url: "https://github.com/microsoft/winget-pkgs/pull/1", state: "CLOSED", headRepositoryOwner: { login: "dongdongbh" } },
  { url: "https://github.com/microsoft/winget-pkgs/pull/2", state: "OPEN", headRepositoryOwner: { login: "someone-else" } },
];

test("a rerun of the winget submission updates the fork branch and opens one pull request past closed and foreign ones", () => {
  const step = packageSteps().find((candidate) => candidate.name === "Submit Winget PR");
  const script = step.run.replaceAll("${{ steps.version.outputs.version }}", "1.4.1");
  const root = mkdtempSync(join(tmpdir(), "winget-rerun-"));
  try {
    const fork = join(root, "fork.git");
    git(root, "init", "-q", "--bare", "-b", "master", fork);
    const seed = join(root, "seed");
    git(root, "clone", "-q", fork, seed);
    git(seed, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "base");
    git(seed, "push", "-q", "origin", "HEAD:master");
    const bin = join(root, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "gh"), fakeGh);
    chmodSync(join(bin, "gh"), 0o755);
    const env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      GH_CALLS: join(root, "gh-calls"),
      GH_PR_STATE: join(root, "gh-pr"),
    };
    writeFileSync(env.GH_PR_STATE, JSON.stringify(earlierPullRequests));

    for (const run of [1, 2]) {
      const job = join(root, `job-${run}`);
      mkdirSync(job);
      git(job, "clone", "-q", fork, "winget-pkgs");
      const manifest = join(job, "winget-pkgs/manifests/d/dongdongbh/Mindwtr/1.4.1");
      mkdirSync(manifest, { recursive: true });
      writeFileSync(join(manifest, "dongdongbh.Mindwtr.yaml"), `PackageVersion: 1.4.1\nRun: ${run}\n`);
      execFileSync("bash", ["-euo", "pipefail", "-c", script], { cwd: job, env, stdio: ["ignore", "pipe", "pipe"] });
    }

    const pushed = git(root, "--git-dir", fork, "show", "refs/heads/mindwtr-1.4.1:manifests/d/dongdongbh/Mindwtr/1.4.1/dongdongbh.Mindwtr.yaml");
    expect(pushed).toContain("Run: 2");
    const calls = readFileSync(env.GH_CALLS, "utf8").trim().split("\n");
    expect(calls.filter((call) => call.startsWith("pr create"))).toHaveLength(1);
    expect(calls.filter((call) => call.startsWith("pr list"))).toHaveLength(2);
    expect(JSON.parse(readFileSync(env.GH_PR_STATE, "utf8"))).toHaveLength(3);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
