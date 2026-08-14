import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";

import { safeTestEnv } from "./helpers/safeTestEnv.js";

const tempRoots: string[] = [];

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { force: true, recursive: true });
  }
});

describe.skipIf(process.platform !== "win32")("Windows setup", () => {
  it("creates an idempotent secret-bearing setup with verified private ACLs", () => {
    const root = join(tmpdir(), `sweep-dust-setup-${process.pid}-${Date.now()}`);
    tempRoots.push(root);
    mkdirSync(join(root, "scripts"), { recursive: true });
    copyFileSync(
      join(process.cwd(), "scripts", "setup-windows.ps1"),
      join(root, "scripts", "setup-windows.ps1"),
    );
    writeFileSync(
      join(root, ".env.example"),
      "SWEEP_DUST_PREVIEW_INTENT_SECRET=\nMM_HOME=.mm-home\n",
      "utf8",
    );

    const first = runSetup(root);
    expect(first.status, first.stderr).toBe(0);
    expect(first.stdout).toContain("Hardened local Windows ACLs");
    expect(first.stdout).toContain(
      "If mm is not installed on PATH, set MM_CLI_PATH to its absolute path in .env.",
    );
    expect(first.stdout).toContain(
      "Run npm run doctor; it verifies the reviewed Agent Wallet CLI version.",
    );
    expect(first.stdout).not.toMatch(/[a-f0-9]{64}/i);

    const envBefore = readFileSync(join(root, ".env"), "utf8");
    expect(envBefore).toMatch(/^SWEEP_DUST_PREVIEW_INTENT_SECRET=[a-f0-9]{64}$/m);

    const second = runSetup(root);
    expect(second.status, second.stderr).toBe(0);
    expect(second.stdout).toContain(".env already exists; leaving it unchanged");
    expect(readFileSync(join(root, ".env"), "utf8")).toBe(envBefore);
  });
});

function runSetup(root: string) {
  return spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      join(root, "scripts", "setup-windows.ps1"),
    ],
    {
      cwd: root,
      encoding: "utf8",
      env: safeTestEnv(),
      timeout: 15_000,
    },
  );
}
