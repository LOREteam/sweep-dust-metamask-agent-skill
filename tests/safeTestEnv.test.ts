import { spawnSync } from "node:child_process";

import { describe, expect, it } from "vitest";

import { safeTestEnv } from "./helpers/safeTestEnv.js";

describe("safe subprocess test environment", () => {
  it("drops wallet, mnemonic, API, and private-key values from the parent environment", () => {
    const sentinel = "must-not-reach-child";
    const source: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      TEMP: process.env.TEMP,
      MM_PASSWORD: sentinel,
      MM_MNEMONIC: sentinel,
      SWEEP_DUST_API_TOKEN: sentinel,
      PRIVATE_KEY: sentinel,
    };
    const env = safeTestEnv({ EXPLICIT_FIXTURE_VALUE: "allowed" }, source);
    const child = spawnSync(process.execPath, [
      "-e",
      "process.stdout.write(JSON.stringify(process.env))",
    ], { env, encoding: "utf8", timeout: 5_000 });

    expect(child.status).toBe(0);
    expect(child.stderr).toBe("");
    expect(child.stdout).toContain("EXPLICIT_FIXTURE_VALUE");
    expect(child.stdout).not.toContain(sentinel);
    expect(child.stdout).not.toContain("MM_PASSWORD");
    expect(child.stdout).not.toContain("MM_MNEMONIC");
    expect(child.stdout).not.toContain("SWEEP_DUST_API_TOKEN");
    expect(child.stdout).not.toContain("PRIVATE_KEY");
  });
});
