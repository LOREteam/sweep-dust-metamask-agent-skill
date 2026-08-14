import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import { safeTestEnv } from "./helpers/safeTestEnv.js";

describe("cross-platform CI workflow", () => {
  const workflow = readFileSync(join(process.cwd(), ".github", "workflows", "ci.yml"), "utf8");

  it("covers Linux, Windows, and macOS on both reviewed Node majors", () => {
    expect(workflow).toContain("os: [ubuntu-latest, windows-latest, macos-latest]");
    expect(workflow).toContain('node: ["22.18.0", "24"]');
    expect(workflow).not.toContain("exclude:");
  });

  it("runs the dependency-free standalone Skill smoke on every matrix target", () => {
    expect(workflow).toContain("- run: npm run smoke:skill-runtime");
  });

  it("builds and verifies the real portable Skill and release bundle on every matrix target", () => {
    expect(workflow).toContain("npm run ci:verify-portable-release -- --evidence-out");
    expect(workflow).toContain('--os-label "${{ matrix.os }}"');
    expect(workflow).toContain('--node-label "${{ matrix.node }}"');
  });

  it("runs release and security gates on every matrix target", () => {
    expect(workflow).toContain("- run: npm run security:audit-local");
    expect(workflow).toContain("- run: npm run release:check:structural");
    expect(workflow).not.toMatch(/- run: npm run release:check\r?$/mu);
  });

  it("aggregates the exact reproducible matrix into an unsigned publication candidate", () => {
    expect(workflow).toContain('SOURCE_DATE_EPOCH: "1700000000"');
    expect(workflow).toContain("aggregate-portable-evidence:");
    expect(workflow).toContain("pattern: portable-evidence-*");
    expect(workflow).toContain("merge-multiple: true");
    expect(workflow).toContain("node scripts/aggregate-portable-release-evidence.mjs");
    expect(workflow).toContain("name: cross-platform-runtime-evidence-candidate");
  });

  it("keeps the portable evidence writer argv parser wired to the value after each flag", () => {
    const script = readFileSync(join(process.cwd(), "scripts", "verify-portable-release.mjs"), "utf8");
    expect(script).toContain("const args = process.argv.slice(2)");
    expect(script).toContain("const value = args[indexes[0] + 1]");
    expect(script).toContain('writeFileSync(resolvedEvidencePath');
    expect(script).toContain('kind: "portable-release-run-evidence"');
  });

  it("rejects incomplete matrix evidence and emits the exact publish payload for six matching runs", () => {
    const root = mkdtempSync(join(tmpdir(), "sweep-ci-evidence-"));
    const output = join(root, "aggregate.json");
    const digest = "a".repeat(64);
    const identities = [
      ["macos-latest", "22.18.0"], ["macos-latest", "24"],
      ["ubuntu-latest", "22.18.0"], ["ubuntu-latest", "24"],
      ["windows-latest", "22.18.0"], ["windows-latest", "24"],
    ];
    const writeRun = (index: number): void => {
      const [os, nodeVersion] = identities[index]!;
      writeFileSync(join(root, `run-${index}.json`), JSON.stringify({
        schemaVersion: 1,
        kind: "portable-release-run-evidence",
        manifestSha256: digest,
        manifestByteLength: 123,
        bundleFileCount: 456,
        run: {
          os, nodeVersion, status: "pass",
          sourceDigestSha256: "b".repeat(64),
          releaseBundleDigestSha256: digest,
          sbomDigestSha256: "c".repeat(64),
          skillPackageDigestSha256: "d".repeat(64),
          checks: [
            "build", "full-offline-tests", "launcher", "permissions",
            "release-bundle-verification", "security-audit", "skill-package-verification",
          ],
        },
      }));
    };
    try {
      for (let index = 0; index < 5; index += 1) writeRun(index);
      expect(() => execFileSync(process.execPath, [
        "scripts/aggregate-portable-release-evidence.mjs", "--input-dir", root, "--out", output,
      ], { cwd: process.cwd(), env: safeTestEnv(), stdio: "pipe" })).toThrow();
      writeRun(5);
      const stdout = execFileSync(process.execPath, [
        "scripts/aggregate-portable-release-evidence.mjs", "--input-dir", root, "--out", output,
      ], { cwd: process.cwd(), env: safeTestEnv(), encoding: "utf8" });
      expect(JSON.parse(stdout)).toEqual({ ok: true, runCount: 6 });
      const aggregate = JSON.parse(readFileSync(output, "utf8")) as Record<string, unknown>;
      expect(aggregate).toMatchObject({
        schemaVersion: 1,
        kind: "cross-platform-runtime-evidence",
        manifestSha256: digest,
        manifestByteLength: 123,
        bundleFileCount: 456,
      });
      expect(aggregate["runs"]).toHaveLength(6);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
