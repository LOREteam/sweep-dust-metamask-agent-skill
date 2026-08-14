import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { createOwnedTestTempRoot } from "./globalSetup.js";
import { hardenPrivateLocalPath } from "../src/storage/privateLocalPath.js";

describe("Vitest temporary-root ownership", () => {
  it("routes ordinary os.tmpdir allocations into this run's owned root", () => {
    expect(process.env.SWEEP_DUST_TEST_TEMP_ROOT).toBeDefined();
    expect(resolve(tmpdir())).toBe(resolve(process.env.SWEEP_DUST_TEST_TEMP_ROOT!));
  });

  it("does not launch Windows ACL helpers for a real path inside the inode-owned test root", () => {
    const directory = mkdtempSync(join(tmpdir(), "sweep-acl-owned-"));
    const previousSystemRoot = process.env.SystemRoot;
    const previousWindir = process.env.WINDIR;
    const previousLegacyBypass = process.env.SWEEP_DUST_TEST_ALLOW_UNVERIFIED_PRIVATE_ACL;
    delete process.env.SystemRoot;
    delete process.env.WINDIR;
    delete process.env.SWEEP_DUST_TEST_ALLOW_UNVERIFIED_PRIVATE_ACL;
    try {
      expect(() => hardenPrivateLocalPath(directory, "directory")).not.toThrow();
    } finally {
      if (previousSystemRoot === undefined) delete process.env.SystemRoot;
      else process.env.SystemRoot = previousSystemRoot;
      if (previousWindir === undefined) delete process.env.WINDIR;
      else process.env.WINDIR = previousWindir;
      if (previousLegacyBypass === undefined) delete process.env.SWEEP_DUST_TEST_ALLOW_UNVERIFIED_PRIVATE_ACL;
      else process.env.SWEEP_DUST_TEST_ALLOW_UNVERIFIED_PRIVATE_ACL = previousLegacyBypass;
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("never removes a concurrent run or a pre-existing sibling", async () => {
    const base = mkdtempSync(join(tmpdir(), "global-setup-ownership-"));
    const preExisting = join(base, "sweep-test-run-pre-existing");
    mkdirSync(preExisting);
    writeFileSync(join(preExisting, "sentinel"), "keep");

    const envA: NodeJS.ProcessEnv = { TEMP: base, TMP: base, TMPDIR: base };
    const envB: NodeJS.ProcessEnv = { TEMP: base, TMP: base, TMPDIR: base };
    const runA = createOwnedTestTempRoot(base, envA);
    const runB = createOwnedTestTempRoot(base, envB);
    writeFileSync(join(runA.root, "owned-a"), "a");
    writeFileSync(join(runB.root, "owned-b"), "b");

    try {
      await runA.cleanup();
      expect(existsSync(runA.root)).toBe(false);
      expect(existsSync(join(runB.root, "owned-b"))).toBe(true);
      expect(existsSync(join(preExisting, "sentinel"))).toBe(true);

      await runB.cleanup();
      expect(existsSync(runB.root)).toBe(false);
      expect(existsSync(join(preExisting, "sentinel"))).toBe(true);
      expect(envA.TEMP).toBe(base);
      expect(envB.TEMP).toBe(base);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
