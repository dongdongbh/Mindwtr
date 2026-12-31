import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { parse } from "yaml";

test("published prereleases target beta Linux repositories", () => {
  const workflow = parse(readFileSync(".github/workflows/publish-repo.yml", "utf8"));
  const job = workflow.jobs["build-repo"];

  expect(job.env.REPO_CHANNEL).toContain("github.event.release.prerelease");
  expect(job.env.REPO_DIR_SUFFIX).toContain("github.event.release.prerelease");

  for (const name of ["Build DEB Repo", "Build RPM Repo"]) {
    const step = job.steps.find((candidate) => candidate.name === name);
    expect(step["working-directory"]).toContain("${{ env.REPO_DIR_SUFFIX }}");
    expect(step["working-directory"]).not.toContain("inputs.channel");
  }
});

test("beta repository package versions preserve the prerelease tilde", () => {
  const workflow = parse(readFileSync(".github/workflows/publish-repo.yml", "utf8"));
  const normalizeStep = workflow.jobs["build-repo"].steps.find(
    (step) => step.name === "Normalize prerelease package versions"
  );

  expect(normalizeStep).toBeDefined();
  expect(normalizeStep.run).toContain('PKG_VERSION="${VERSION/-/\\~}"');
  expect(normalizeStep.run).toContain('-e "PKG_VERSION=${PKG_VERSION}"');
  expect(normalizeStep.run).toContain("dnf -q install -y rpmrebuild");
  expect(normalizeStep.run).not.toContain("apt-get install -y rpm rpmrebuild");
});

test("each prerelease rpm is rebuilt in a container of its own architecture", () => {
  const steps = parse(readFileSync(".github/workflows/publish-repo.yml", "utf8")).jobs["build-repo"].steps;
  const qemuIndex = steps.findIndex((step) => step.name === "Set up QEMU for arm64 package rebuilds");
  const normalizeIndex = steps.findIndex((step) => step.name === "Normalize prerelease package versions");
  expect(qemuIndex).toBeGreaterThanOrEqual(0);
  expect(normalizeIndex).toBeGreaterThan(qemuIndex);
  expect(steps[qemuIndex].uses).toMatch(/^docker\/setup-qemu-action@[0-9a-f]{40}$/);
  expect(steps[qemuIndex].with.platforms).toBe("arm64");

  const run = steps[normalizeIndex].run;
  const containers = [...run.matchAll(
    /(x86_64|aarch64)\)\s+container_platform="([^"]+)"\s+container_image="(fedora@sha256:[0-9a-f]{64})"\s+;;/g
  )].map(([, architecture, platform, image]) => ({ architecture, platform, image }));
  expect(containers.map(({ architecture, platform }) => [architecture, platform])).toEqual([
    ["x86_64", "linux/amd64"],
    ["aarch64", "linux/arm64"],
  ]);
  expect(run).toContain('--platform "$container_platform"');
  expect(run).toContain('"$container_image"');
  expect(run.match(/fedora@sha256:/g)).toHaveLength(2);
  expect(run).toContain('-p "$RPM_FILE"');
});

test("the two rebuild containers never share one image digest, which Docker refuses to pull for a second platform", () => {
  const steps = parse(readFileSync(".github/workflows/publish-repo.yml", "utf8")).jobs["build-repo"].steps;
  const run = steps.find((step) => step.name === "Normalize prerelease package versions").run;
  const images = run.match(/fedora@sha256:[0-9a-f]{64}/g);
  expect(images).toHaveLength(2);
  expect(new Set(images).size).toBe(2);
});
