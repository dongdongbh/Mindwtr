import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";

const readWorkflow = (name) => parse(readFileSync(`.github/workflows/${name}.yml`, "utf8"));
const android = readWorkflow("release-android");
const publish = android.jobs.publish;
const waitName = "Wait for the desktop builds of this release";
const waitStep = publish.steps.find((step) => step.name === waitName);

const job = (name, status, conclusion = null) => ({ name, status, conclusion });
const passed = [
  job("linux / Linux Build (x86_64)", "completed", "success"),
  job("linux / Linux Build (aarch64)", "completed", "success"),
  job("macos / macOS Build (x86_64-apple-darwin)", "completed", "success"),
  job("windows / Windows Release", "completed", "success"),
];
const unrelated = [
  job("macos-appstore / macos-appstore", "completed", "failure"),
  job("android / Android Publish", "in_progress"),
];

const runWait = (responses) => {
  expect(waitStep).toBeDefined();
  const dir = mkdtempSync(join(tmpdir(), "play-wait-"));
  try {
    responses.forEach((jobs, index) => {
      if (jobs) writeFileSync(join(dir, `response-${index + 1}`), JSON.stringify({ jobs }));
    });
    writeFileSync(join(dir, "calls"), "");
    writeFileSync(join(dir, "sleep"), "#!/bin/sh\nexit 0\n");
    writeFileSync(
      join(dir, "gh"),
      `#!/bin/bash
echo call >> "${dir}/calls"
n="$(wc -l < "${dir}/calls")"
[ "$n" -gt ${responses.length} ] && n=${responses.length}
[ -f "${dir}/response-$n" ] || exit 1
while [ "$1" != "--jq" ]; do shift; done
jq -r "$2" "${dir}/response-$n"
`,
    );
    for (const name of ["sleep", "gh"]) chmodSync(join(dir, name), 0o755);
    const { status, stdout } = spawnSync("bash", ["-eo", "pipefail", "-c", waitStep.run], {
      encoding: "utf8",
      env: { PATH: `${dir}:${process.env.PATH}`, GITHUB_REPOSITORY: "owner/repo", GITHUB_RUN_ID: "1" },
    });
    return { status, stdout, calls: readFileSync(join(dir, "calls"), "utf8").trim().split("\n").length };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test("Google Play gets the app only after every desktop build passed", () => {
  const building = passed.map((entry, index) => (index === 2 ? job(entry.name, "in_progress") : entry));
  expect(runWait([[...passed, ...unrelated]])).toMatchObject({ status: 0, calls: 1 });
  expect(runWait([[...building, ...unrelated], [...passed, ...unrelated]])).toMatchObject({ status: 0, calls: 2 });
});

test("a failed or cancelled desktop build stops the upload while the other builds still run", () => {
  for (const conclusion of ["failure", "cancelled", "timed_out"]) {
    const jobs = [job("linux / Linux Build (aarch64)", "completed", conclusion), job("windows / Windows Release", "in_progress")];
    const result = runWait([jobs]);
    expect(result.status).toBe(1);
    expect(result.calls).toBe(1);
    expect(result.stdout).toContain("linux / Linux Build (aarch64)");
  }
});

test("a run without desktop builds uploads at once, and an unreadable job list never counts as passed", () => {
  const skipped = ["linux", "macos", "windows"].map((name) => job(name, "completed", "skipped"));
  expect(runWait([skipped])).toMatchObject({ status: 0, calls: 1 });
  expect(runWait([unrelated])).toMatchObject({ status: 0, calls: 1 });
  expect(runWait([null, passed])).toMatchObject({ status: 0, calls: 2 });
  expect(runWait([null]).status).toBe(1);
});

test("the wait comes before the store login, fits in the job limit, and matches the callers' job names", () => {
  const names = publish.steps.map((step) => step.name);
  expect(names.indexOf(waitName)).toBeGreaterThan(-1);
  expect(names.indexOf(waitName)).toBeLessThan(names.indexOf("Authenticate Google Play API"));
  expect(publish["timeout-minutes"]).toBeGreaterThanOrEqual(waitStep["timeout-minutes"] + 30);
  expect(android.permissions.actions).toBe("read");
  for (const name of ["release", "release-rc"]) {
    const { jobs } = readWorkflow(name);
    expect(jobs.android.uses).toBe("./.github/workflows/release-android.yml");
    expect(jobs.android.permissions.actions).toBe("read");
    for (const builder of ["linux", "macos", "windows"]) {
      expect(jobs[builder].uses).toStartWith("./.github/workflows/release-");
      expect(jobs[builder].name).toBeUndefined();
      expect([jobs[builder].needs].flat()).not.toContain("android");
    }
  }
});
