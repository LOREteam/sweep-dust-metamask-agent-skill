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
});
