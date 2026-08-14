import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

import { safeTestEnv } from "./helpers/safeTestEnv.js";

describe("release check CLI evidence boundary", () => {
  it("allows structural CI to omit wallet-changing evidence explicitly", () => {
    const result = runReleaseCheck(["--structural-only"]);
    const report = JSON.parse(result.stdout) as {
      gates: Array<{ id: string; status: string }>;
    };

    expect([0, 1]).toContain(result.status);
    expect(report.gates).toContainEqual(expect.objectContaining({
      id: "real-live-swaps",
      status: "requires-evidence",
    }));
  });

  it("rejects unknown arguments", () => {
    const result = runReleaseCheck(["--unknown"]);

    expect(result.status).not.toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("Unknown release:check argument");
  });
});

function runReleaseCheck(args: string[]) {
  return spawnSync(process.execPath, [
    "node_modules/tsx/dist/cli.mjs",
    "src/releaseCheck.ts",
    ...args,
  ], {
    cwd: process.cwd(),
    env: safeTestEnv(),
    encoding: "utf8",
    timeout: 15_000,
  });
}
