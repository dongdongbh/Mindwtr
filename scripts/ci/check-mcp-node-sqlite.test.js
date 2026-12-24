import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { parse } from "yaml";

test("the Cloud and MCP job runs the MCP package on Node with better-sqlite3", () => {
  const { steps } = parse(readFileSync(".github/workflows/ci.yml", "utf8")).jobs["cloud-mcp"];
  const step = steps.find(({ run }) => run === "node scripts/ci/check-mcp-node-sqlite.mjs");
  expect(step).toBeDefined();
  expect(step["continue-on-error"]).toBeUndefined();
});
