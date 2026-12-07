import { createHash } from "node:crypto";
import { existsSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  buildSkillPackage,
  runSkillPackageCli,
  runSkillPackageVerifyCli,
  SKILL_PACKAGE_FILES,
  skillPackageSourceMatchesAllowlist,
  verifySkillPackage,
} from "../src/cli/skillPackage.js";
import { createBundleRoot } from "./helpers/releaseBundleFixture.js";

function createSkillPackageRoot(): string {
  const rootDir = createBundleRoot();
  writeFileSync(join(rootDir, "skills", "sweep-dust", "SKILL.md"), [
    "# Sweep Dust",
    "Supports Guard Mode (`server-wallet` + `guard`) and Encrypted Local BYOK (`byok` + `mnemonicEncrypted: true`).",
    "An expired quote always requires a fresh Preview; prior consent never carries over.",
  ].join("\n"), "utf8");
  writeFileSync(join(rootDir, "skills", "sweep-dust", "references", "contract.md"), [
    "# Contract",
    "Supports Guard Mode (`server-wallet` + `guard`) and Encrypted Local BYOK (`byok` + `mnemonicEncrypted: true`).",
    "Requires fresh exact consent. Prior consent never carries over.",
  ].join("\n"), "utf8");
  writeFileSync(join(rootDir, "skills", "sweep-dust", "workflows", "sweep.md"), [
    "# Workflow",
    "Supports Guard Mode (`server-wallet` + `guard`) and Encrypted Local BYOK (`byok` + `mnemonicEncrypted: true`).",
    "Requires fresh exact consent. Prior approval or consent never carries over.",
  ].join("\n"), "utf8");
  return rootDir;
}

describe("standalone Skill package", () => {
  it("builds and verifies an exact minimal installable package", () => {
    const rootDir = createSkillPackageRoot();
    const outputDir = join(rootDir, ".release");

    const result = buildSkillPackage({ rootDir, outputDir, generatedAtUnixSeconds: 123 });

    expect(result).toEqual(expect.objectContaining({
      ok: true,
      packageName: "sweep-dust",
      packageVersion: "1.2.3",
      fileCount: 11,
      packagePath: join(outputDir, "sweep-dust-skill-1.2.3-123"),
      installPath: join(outputDir, "sweep-dust-skill-1.2.3-123", "skills", "sweep-dust"),
    }));
    expect(result.files).toEqual([...SKILL_PACKAGE_FILES]);
    expect(existsSync(join(result.packagePath, "src"))).toBe(false);
    expect(existsSync(join(result.packagePath, "dist"))).toBe(false);
    expect(existsSync(join(result.packagePath, "package.json"))).toBe(false);
    expect(JSON.parse(readFileSync(result.manifestPath, "utf8"))).toMatchObject({
      executionMode: "guard-mode-consent-bound",
      requiresExternalAgentWalletAuthority: true,
    });
    const verification = verifySkillPackage({ packageDir: result.packagePath });
    expect(verification.ok).toBe(true);
    expect(verification.checks).toContainEqual(expect.objectContaining({
      id: "skill-package-guard-mode-doc-contract",
      status: "pass",
    }));
  });

  it("builds and verifies a package outside the reviewed repository tree", () => {
    const rootDir = createSkillPackageRoot();
    const outputDir = join(rootDir, "detached", "packages");

    const result = buildSkillPackage({ rootDir, outputDir, generatedAtUnixSeconds: 124 });

    expect(result.packagePath).toBe(join(outputDir, "sweep-dust-skill-1.2.3-124"));
    expect(verifySkillPackage({
      packageDir: result.packagePath,
      reviewedRootDir: rootDir,
    }).ok).toBe(true);
  });

  it("is byte reproducible for the same inputs and timestamp", () => {
    const rootDir = createSkillPackageRoot();
    const outputDir = join(rootDir, ".release");
    const first = buildSkillPackage({ rootDir, outputDir, generatedAtUnixSeconds: 456 });
    const second = buildSkillPackage({ rootDir, outputDir, generatedAtUnixSeconds: 456 });

    expect(readFileSync(first.manifestPath)).toEqual(readFileSync(second.manifestPath));
    for (const path of first.files) {
      expect(readFileSync(join(first.packagePath, ...path.split("/")))).toEqual(
        readFileSync(join(second.packagePath, ...path.split("/"))),
      );
    }
  });

  it("rejects unreviewed files in the source Skill tree", () => {
    const rootDir = createSkillPackageRoot();
    writeFileSync(join(rootDir, "skills", "sweep-dust", "install.js"), "export {};\n", "utf8");

    expect(() => buildSkillPackage({ rootDir, outputDir: join(rootDir, ".release") }))
      .toThrow("differs from the reviewed package allowlist");
  });

  it("rejects a package when compiled output is older than source", () => {
    const rootDir = createSkillPackageRoot();
    const future = new Date(Date.now() + 60_000);
    utimesSync(join(rootDir, "src", "index.ts"), future, future);

    expect(() => buildSkillPackage({ rootDir, outputDir: join(rootDir, ".release") }))
      .toThrow("Skill package requires current compiled output; run npm run build first");
  });

  it("fails verification after packaged runtime tampering", () => {
    const rootDir = createSkillPackageRoot();
    const result = buildSkillPackage({ rootDir, outputDir: join(rootDir, ".release") });
    writeFileSync(
      join(result.packagePath, "skills", "sweep-dust", "runtime", "sweep-dust-runtime.mjs"),
      "export const changed = true;\n",
      "utf8",
    );

    const report = verifySkillPackage({ packageDir: result.packagePath });
    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(expect.objectContaining({ id: "bundle-file-hashes", status: "fail" }));
  });

  it("rejects a full developer bundle even when its generic verification passes", () => {
    const rootDir = createSkillPackageRoot();
    const result = buildSkillPackage({ rootDir, outputDir: join(rootDir, ".release") });
    const manifest = JSON.parse(readFileSync(result.manifestPath, "utf8")) as {
      files: Array<{ path: string; byteLength: number; sha256: string }>;
    };
    const extra = Buffer.from("export {};\n", "utf8");
    writeFileSync(join(result.packagePath, "operator.js"), extra);
    manifest.files.push({
      path: "operator.js",
      byteLength: extra.byteLength,
      sha256: createHash("sha256").update(extra).digest("hex"),
    });
    writeFileSync(result.manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

    const report = verifySkillPackage({ packageDir: result.packagePath });
    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(expect.objectContaining({ id: "skill-package-exact-files", status: "fail" }));
  });

  it("rejects a rehashed package that makes unsafe execution claims", () => {
    const rootDir = createSkillPackageRoot();
    const result = buildSkillPackage({ rootDir, outputDir: join(rootDir, ".release") });
    const skillPath = join(result.packagePath, "skills", "sweep-dust", "SKILL.md");
    const changed = Buffer.from(`${readFileSync(skillPath, "utf8")}\nUsers may paste your password into chat.\n`, "utf8");
    writeFileSync(skillPath, changed);

    const manifest = JSON.parse(readFileSync(result.manifestPath, "utf8")) as {
      files: Array<{ path: string; byteLength: number; sha256: string }>;
    };
    const entry = manifest.files.find((file) => file.path === "skills/sweep-dust/SKILL.md");
    expect(entry).toBeDefined();
    entry!.byteLength = changed.byteLength;
    entry!.sha256 = createHash("sha256").update(changed).digest("hex");
    writeFileSync(result.manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

    const report = verifySkillPackage({ packageDir: result.packagePath });
    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "skill-package-guard-mode-doc-contract",
      status: "fail",
    }));
  });

  it("matches the live repository skills/sweep-dust allowlist and Guard Mode documentation contract", () => {
    expect(skillPackageSourceMatchesAllowlist(process.cwd())).toBe(true);
  });

  it("enforces strict --flag parsing in skill:verify-package CLI", () => {
    expect(() => runSkillPackageVerifyCli({ argv: ["--root", "."] }))
      .toThrow("requires --package <path>");
    expect(() => runSkillPackageVerifyCli({ argv: ["--package", "a", "--bundle", "b"] }))
      .toThrow("accepts --package or --bundle, not both");
  });

  it("honors SOURCE_DATE_EPOCH in the CLI report", () => {
    const rootDir = createSkillPackageRoot();
    const parsed = JSON.parse(runSkillPackageCli({
      argv: ["--root", rootDir, "--out", join(rootDir, ".release")],
      env: { SOURCE_DATE_EPOCH: "789" },
    })) as { generatedAtUnixSeconds: number; fileCount: number };

    expect(parsed).toEqual(expect.objectContaining({ generatedAtUnixSeconds: 789, fileCount: 11 }));
  });
});
