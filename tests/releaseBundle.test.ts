import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { buildReleaseBundle, runReleaseBundleCli } from "../src/cli/releaseBundle.js";

describe("release bundle", () => {
  it("copies only safe release manifest files into a versioned package directory", () => {
    const rootDir = createBundleRoot();
    const outputDir = join(rootDir, ".release");

    const bundle = buildReleaseBundle({
      rootDir,
      outputDir,
      generatedAtUnixSeconds: 333,
    });

    expect(bundle).toEqual(expect.objectContaining({
      ok: true,
      packageName: "sweep",
      packageVersion: "1.2.3",
      fileCount: 24,
      packagePath: join(outputDir, "sweep-1.2.3-333"),
      manifestPath: join(outputDir, "sweep-1.2.3-333", "release-manifest.json"),
    }));
    expect(existsSync(join(bundle.packagePath, "package.json"))).toBe(true);
    expect(existsSync(join(bundle.packagePath, "src", "index.ts"))).toBe(true);
    expect(existsSync(join(bundle.packagePath, "dist", "src", "index.js"))).toBe(true);
    expect(existsSync(join(bundle.packagePath, "skills", "sweep-dust", "SKILL.md"))).toBe(true);
    expect(existsSync(join(bundle.packagePath, "skills", "sweep-dust", "references", "contract.md"))).toBe(true);
    expect(existsSync(join(bundle.packagePath, "skills", "sweep-dust", "references", "safety.md"))).toBe(true);
    expect(existsSync(join(bundle.packagePath, "skills", "sweep-dust", "workflows", "sweep.md"))).toBe(true);
    expect(existsSync(join(bundle.packagePath, "sbom.cdx.json"))).toBe(true);
    expect(existsSync(join(bundle.packagePath, "dist", "tests"))).toBe(false);
    expect(existsSync(join(bundle.packagePath, ".env"))).toBe(false);
    expect(existsSync(join(bundle.packagePath, ".mm-home"))).toBe(false);
    expect(existsSync(join(bundle.packagePath, ".sweep-dust"))).toBe(false);
    expect(existsSync(join(bundle.packagePath, "docs", "state.json.lock"))).toBe(false);

    const manifest = JSON.parse(readFileSync(bundle.manifestPath, "utf8")) as { files: Array<{ path: string }> };
    expect(manifest.files.map((file) => file.path)).toEqual(bundle.files);
    expect(bundle.files).toEqual([
      ".env.example",
      "README.md",
      "config/token-registry-public.pem",
      "config/token-registry.json",
      "dist/src/index.js",
      "dist/src/server.js",
      "docs/security.md",
      "package-lock.json",
      "package.json",
      "sbom.cdx.json",
      "scripts/setup-windows.ps1",
      "skills/sweep-dust/SKILL.md",
      "skills/sweep-dust/config/token-registry-public.pem",
      "skills/sweep-dust/config/token-registry.json",
      "skills/sweep-dust/config/token-registry.json.sig.json",
      "skills/sweep-dust/permissions.json",
      "skills/sweep-dust/references/contract.md",
      "skills/sweep-dust/references/safety.md",
      "skills/sweep-dust/runtime/runtime-manifest.json",
      "skills/sweep-dust/runtime/sweep-dust-runtime.mjs",
      "skills/sweep-dust/scripts/sweep-dust.mjs",
      "skills/sweep-dust/workflows/sweep.md",
      "src/index.ts",
      "tsconfig.json",
    ]);
    expect(JSON.stringify(manifest)).not.toContain("secret");
  });

  it("prints a safe JSON report without leaking local env values", () => {
    const rootDir = createBundleRoot();
    const outputDir = join(rootDir, ".release");

    const output = runReleaseBundleCli({
      argv: ["--root", rootDir, "--out", outputDir],
      generatedAtUnixSeconds: 444,
    });
    const parsed = JSON.parse(output) as { ok: boolean; packagePath: string; files: string[] };

    expect(parsed.ok).toBe(true);
    expect(parsed.packagePath).toBe(join(outputDir, "sweep-1.2.3-444"));
    expect(parsed.files).toContain("package.json");
    expect(output).not.toContain("C:\\secret");
  });

  it("honors SOURCE_DATE_EPOCH for reproducible CLI bundles", () => {
    const rootDir = createBundleRoot();
    const outputDir = join(rootDir, ".release");
    const first = JSON.parse(runReleaseBundleCli({
      argv: ["--root", rootDir, "--out", outputDir],
      env: { SOURCE_DATE_EPOCH: "777" },
    })) as { generatedAtUnixSeconds: number; packagePath: string; manifestPath: string; files: string[] };
    const second = JSON.parse(runReleaseBundleCli({
      argv: ["--root", rootDir, "--out", outputDir],
      env: { SOURCE_DATE_EPOCH: "777" },
    })) as { generatedAtUnixSeconds: number; packagePath: string; manifestPath: string; files: string[] };

    expect(first.generatedAtUnixSeconds).toBe(777);
    expect(second.generatedAtUnixSeconds).toBe(777);
    expect(readFileSync(second.manifestPath)).toEqual(readFileSync(first.manifestPath));
    for (const path of first.files) {
      expect(readFileSync(join(second.packagePath, path))).toEqual(readFileSync(join(first.packagePath, path)));
    }
  });

  it("rejects an invalid reproducible bundle timestamp", () => {
    const rootDir = createBundleRoot();
    expect(() => runReleaseBundleCli({
      argv: ["--root", rootDir, "--out", join(rootDir, ".release")],
      env: { SOURCE_DATE_EPOCH: "not-a-timestamp" },
    })).toThrow("timestamp must be a non-negative integer");
  });

  it("rejects building a runtime bundle before compiled server output exists", () => {
    const rootDir = createBundleRoot({ includeDist: false });
    const outputDir = join(rootDir, ".release");

    expect(() =>
      buildReleaseBundle({
        rootDir,
        outputDir,
        generatedAtUnixSeconds: 445,
      }),
    ).toThrow("release bundle requires compiled output");
  });

  it("rejects stale compiled runtime output before packaging", () => {
    const rootDir = createBundleRoot();
    const sourcePath = join(rootDir, "src", "index.ts");
    const future = new Date(Date.now() + 5_000);
    utimesSync(sourcePath, future, future);

    expect(() => buildReleaseBundle({
      rootDir,
      outputDir: join(rootDir, ".release"),
      generatedAtUnixSeconds: 446,
    })).toThrow("current compiled output");
  });

  it("rejects a symbolic-link release source root", () => {
    const rootDir = createBundleRoot();
    const aliasParent = mkdtempSync(join(tmpdir(), "sweep-release-root-alias-"));
    const alias = join(aliasParent, "source");
    symlinkSync(rootDir, alias, process.platform === "win32" ? "junction" : "dir");

    expect(() => buildReleaseBundle({
      rootDir: alias,
      outputDir: join(rootDir, ".release"),
      generatedAtUnixSeconds: 447,
    })).toThrow("must be a regular directory");
  });

  it("rejects hardlinked release source files", () => {
    const rootDir = createBundleRoot();
    const outside = join(mkdtempSync(join(tmpdir(), "sweep-release-hardlink-")), "outside.md");
    writeFileSync(outside, "outside\n", "utf8");
    linkSync(outside, join(rootDir, "docs", "hardlinked.md"));

    expect(() => buildReleaseBundle({
      rootDir,
      outputDir: join(rootDir, ".release"),
      generatedAtUnixSeconds: 448,
    })).toThrow(/hardlinked|regular/iu);
  });

  it("uses a suffixed package directory when the timestamped bundle path already exists", () => {
    const rootDir = createBundleRoot();
    const outputDir = join(rootDir, ".release");

    const first = buildReleaseBundle({ rootDir, outputDir, generatedAtUnixSeconds: 555 });
    const second = buildReleaseBundle({ rootDir, outputDir, generatedAtUnixSeconds: 555 });

    expect(first.packagePath).toBe(join(outputDir, "sweep-1.2.3-555"));
    expect(second.packagePath).toBe(join(outputDir, "sweep-1.2.3-555-2"));
    expect(existsSync(join(second.packagePath, "release-manifest.json"))).toBe(true);
    expect(readFileSync(second.manifestPath)).toEqual(readFileSync(first.manifestPath));
    for (const path of first.files) {
      expect(readFileSync(join(second.packagePath, path))).toEqual(readFileSync(join(first.packagePath, path)));
    }
  });
});

function createBundleRoot(options: { includeDist?: boolean } = {}): string {
  const rootDir = mkdtempSync(join(tmpdir(), "sweep-release-bundle-"));
  writeFileSync(join(rootDir, "package.json"), JSON.stringify({ name: "sweep", version: "1.2.3" }), "utf8");
  writeFileSync(join(rootDir, "package-lock.json"), "{}\n", "utf8");
  writeFileSync(join(rootDir, "tsconfig.json"), "{}\n", "utf8");
  writeFileSync(join(rootDir, "README.md"), "# Sweep\n", "utf8");
  writeFileSync(join(rootDir, ".env.example"), "MM_CLI_PATH=\n", "utf8");
  writeFileSync(join(rootDir, ".env"), "MM_CLI_PATH=C:\\secret\\mm.cmd\n", "utf8");

  mkdirSync(join(rootDir, "src"));
  writeFileSync(join(rootDir, "src", "index.ts"), "export {};\n", "utf8");
  if (options.includeDist !== false) {
    mkdirSync(join(rootDir, "dist", "src"), { recursive: true });
    writeFileSync(join(rootDir, "dist", "src", "index.js"), "export {};\n", "utf8");
    writeFileSync(join(rootDir, "dist", "src", "server.js"), "export {};\n", "utf8");
    mkdirSync(join(rootDir, "dist", "tests"), { recursive: true });
    writeFileSync(join(rootDir, "dist", "tests", "index.test.js"), "export {};\n", "utf8");
  }

  mkdirSync(join(rootDir, "scripts"));
  writeFileSync(join(rootDir, "scripts", "setup-windows.ps1"), "Write-Host setup\n", "utf8");

  mkdirSync(join(rootDir, "skills", "sweep-dust", "references"), { recursive: true });
  mkdirSync(join(rootDir, "skills", "sweep-dust", "workflows"), { recursive: true });
  mkdirSync(join(rootDir, "skills", "sweep-dust", "scripts"), { recursive: true });
  mkdirSync(join(rootDir, "skills", "sweep-dust", "runtime"), { recursive: true });
  mkdirSync(join(rootDir, "skills", "sweep-dust", "config"), { recursive: true });
  writeFileSync(join(rootDir, "skills", "sweep-dust", "SKILL.md"), "# Sweep Dust Skill\n", "utf8");
  writeFileSync(join(rootDir, "skills", "sweep-dust", "permissions.json"), "{}\n", "utf8");
  writeFileSync(join(rootDir, "skills", "sweep-dust", "references", "contract.md"), "# Contract\n", "utf8");
  writeFileSync(join(rootDir, "skills", "sweep-dust", "references", "safety.md"), "# Safety\n", "utf8");
  writeFileSync(join(rootDir, "skills", "sweep-dust", "workflows", "sweep.md"), "# Workflow\n", "utf8");
  writeFileSync(join(rootDir, "skills", "sweep-dust", "scripts", "sweep-dust.mjs"), "export {};\n", "utf8");
  writeFileSync(join(rootDir, "skills", "sweep-dust", "runtime", "sweep-dust-runtime.mjs"), "export {};\n", "utf8");
  writeFileSync(join(rootDir, "skills", "sweep-dust", "runtime", "runtime-manifest.json"), "{}\n", "utf8");
  writeFileSync(join(rootDir, "skills", "sweep-dust", "config", "token-registry.json"), "[]\n", "utf8");
  writeFileSync(join(rootDir, "skills", "sweep-dust", "config", "token-registry.json.sig.json"), "{}\n", "utf8");
  writeFileSync(join(rootDir, "skills", "sweep-dust", "config", "token-registry-public.pem"), "PUBLIC KEY\n", "utf8");

  mkdirSync(join(rootDir, "docs"));
  writeFileSync(join(rootDir, "docs", "security.md"), "# Security\n", "utf8");
  writeFileSync(join(rootDir, "docs", "agent-progress.md"), "# Internal progress\n", "utf8");
  writeFileSync(join(rootDir, "docs", "state.json.lock"), "123\n", "utf8");

  mkdirSync(join(rootDir, "config"));
  writeFileSync(join(rootDir, "config", "token-registry.json"), "[]\n", "utf8");
  writeFileSync(join(rootDir, "config", "token-registry-public.pem"), "PUBLIC KEY\n", "utf8");

  mkdirSync(join(rootDir, ".mm-home"));
  writeFileSync(join(rootDir, ".mm-home", "profile.json"), "{}\n", "utf8");
  mkdirSync(join(rootDir, ".sweep-dust"));
  writeFileSync(join(rootDir, ".sweep-dust", "state.json"), "{}\n", "utf8");

  return rootDir;
}
