import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { safeTestEnv } from "./helpers/safeTestEnv.js";

const repositoryRoot = process.cwd();
const tmpRoot = join(repositoryRoot, ".tmp");
const markerPath = join(tmpRoot, "maintenance-clean-test-marker");
const scriptPath = join(repositoryRoot, "scripts", "maintenance-clean.mjs");

let tmpExistedBefore = false;

beforeAll(async () => {
  tmpExistedBefore = existsSync(tmpRoot);
  await mkdir(tmpRoot, { recursive: true });
  await writeFile(markerPath, "cleanup age gate test\n", "utf8");
});

afterAll(async () => {
  await rm(markerPath, { force: true });
  if (!tmpExistedBefore) {
    await rm(tmpRoot, { recursive: true, force: true });
  }
});

describe("maintenance cleanup", () => {
  it("skips fresh disposable directories behind the cleanup age gate", () => {
    const summary = runMaintenanceClean("--json", "--min-age-hours", "168");

    expect(summary.ok).toBe(true);
    expect(summary.dryRun).toBe(true);
    expect(summary.minAgeHours).toBe(168);
    expect(summary.items.some((item: { path: string }) => item.path === ".tmp")).toBe(false);
    expect(summary.skipped).toContainEqual(
      expect.objectContaining({
        path: ".tmp",
        reason: expect.stringContaining("younger than 168 hour cleanup age"),
      }),
    );
  });

  it("lists allowlisted disposable directories when the age gate is disabled", () => {
    const summary = runMaintenanceClean("--json", "--min-age-hours", "0");

    expect(summary.ok).toBe(true);
    expect(summary.dryRun).toBe(true);
    expect(summary.minAgeHours).toBe(0);
    expect(summary.items).toContainEqual(
      expect.objectContaining({
        path: ".tmp",
        reason: "generated disposable directory",
      }),
    );
  });
});

function runMaintenanceClean(...args: string[]) {
  const result = spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: repositoryRoot,
    encoding: "utf8",
    env: safeTestEnv(),
  });
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout);
}
