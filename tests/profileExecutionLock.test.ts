import { existsSync, mkdtempSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { acquireAgentWalletProfileExecutionLock } from "../src/agentWallet/profileExecutionLock.js";

describe("Agent Wallet profile execution lock", () => {
  it("excludes a second process boundary and releases only the same lock identity", () => {
    const home = mkdtempSync(join(tmpdir(), "sweep-dust-mm-home-lock-"));
    const path = join(home, ".sweep-dust-mm-profile.lock");
    const first = acquireAgentWalletProfileExecutionLock(home);

    expect(() => acquireAgentWalletProfileExecutionLock(home)).toThrow("already in use");
    expect(existsSync(path)).toBe(true);
    first.release();
    expect(existsSync(path)).toBe(false);
    const replacement = acquireAgentWalletProfileExecutionLock(home);
    replacement.release();
  });

  it("does not unlink a lock path that changed identity", () => {
    const home = mkdtempSync(join(tmpdir(), "sweep-dust-mm-home-lock-swap-"));
    const path = join(home, ".sweep-dust-mm-profile.lock");
    const moved = `${path}.moved`;
    const lock = acquireAgentWalletProfileExecutionLock(home);
    renameSync(path, moved);
    writeFileSync(path, "replacement", "utf8");

    expect(() => lock.release()).toThrow("identity changed");
    expect(existsSync(path)).toBe(true);
  });

  it("reclaims a stale lock left behind by a dead PID", () => {
    const home = mkdtempSync(join(tmpdir(), "sweep-dust-mm-home-lock-stale-"));
    const lockPath = join(home, ".sweep-dust-mm-profile.lock");
    writeFileSync(lockPath, "999999999\n", "utf8");

    const lock = acquireAgentWalletProfileExecutionLock(home);
    expect(existsSync(lockPath)).toBe(true);
    lock.release();
    expect(existsSync(lockPath)).toBe(false);
  });

  it("does not reclaim a lock held by a live PID", () => {
    const home = mkdtempSync(join(tmpdir(), "sweep-dust-mm-home-lock-live-"));
    const lockPath = join(home, ".sweep-dust-mm-profile.lock");
    writeFileSync(lockPath, `${process.pid}\n`, "utf8");

    expect(() => acquireAgentWalletProfileExecutionLock(home)).toThrow("already in use");
  });

  it("accepts case-insensitive canonical paths on win32", () => {
    if (process.platform !== "win32") {
      return;
    }
    const home = mkdtempSync(join(tmpdir(), "sweep-dust-mm-home-lock-case-"));
    const lock = acquireAgentWalletProfileExecutionLock(home.toLowerCase());
    lock.release();
  });
});
