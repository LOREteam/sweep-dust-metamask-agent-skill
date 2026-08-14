import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildReleaseManifest } from "../src/cli/releaseManifest.js";

describe("release manifest", () => {
  it("includes release files with hashes while excluding local secrets and runtime state", () => {
    const rootDir = mkdtempSync(join(tmpdir(), "sweep-release-manifest-"));
    writeFileSync(join(rootDir, "package.json"), JSON.stringify({ name: "sweep", version: "1.2.3" }), "utf8");
    writeFileSync(join(rootDir, "README.md"), "# Sweep\n", "utf8");
    writeFileSync(join(rootDir, ".env"), "MM_CLI_PATH=C:\\secret\\mm.cmd\n", "utf8");
    writeFileSync(join(rootDir, ".env.example"), "MM_CLI_PATH=\n", "utf8");

    mkdirSync(join(rootDir, "src"));
    writeFileSync(join(rootDir, "src", "index.ts"), "export {};\n", "utf8");
    mkdirSync(join(rootDir, "src", "storage"));
    writeFileSync(join(rootDir, "src", "storage", "privateLocalPath.ts"), "export {};\n", "utf8");
    mkdirSync(join(rootDir, "dist", "src"), { recursive: true });
    writeFileSync(join(rootDir, "dist", "src", "index.js"), "export {};\n", "utf8");
    mkdirSync(join(rootDir, "dist", "tests"), { recursive: true });
    writeFileSync(join(rootDir, "dist", "tests", "index.test.js"), "export {};\n", "utf8");

    mkdirSync(join(rootDir, "scripts"));
    writeFileSync(join(rootDir, "scripts", "setup-windows.ps1"), "Write-Host setup\n", "utf8");

    mkdirSync(join(rootDir, "skills", "sweep-dust", "references"), { recursive: true });
    mkdirSync(join(rootDir, "skills", "sweep-dust", "workflows"), { recursive: true });
    writeFileSync(join(rootDir, "skills", "sweep-dust", "SKILL.md"), "# Sweep Dust Skill\n", "utf8");
    writeFileSync(join(rootDir, "skills", "sweep-dust", "references", "contract.md"), "# Contract\n", "utf8");
    writeFileSync(join(rootDir, "skills", "sweep-dust", "references", "safety.md"), "# Safety\n", "utf8");
    writeFileSync(join(rootDir, "skills", "sweep-dust", "workflows", "sweep.md"), "# Workflow\n", "utf8");

    mkdirSync(join(rootDir, "docs"));
    writeFileSync(join(rootDir, "docs", "security.md"), "# Security\n", "utf8");
    writeFileSync(join(rootDir, "docs", "demo.png"), "png bytes\n", "utf8");
    writeFileSync(join(rootDir, "docs", "demo.mp4"), "mp4 bytes\n", "utf8");
    writeFileSync(join(rootDir, "docs", "capture.log"), "raw command output\n", "utf8");
    writeFileSync(join(rootDir, "docs", "agent-progress.md"), "# Internal progress\n", "utf8");
    writeFileSync(join(rootDir, "docs", "goal-private-plan.md"), "# Internal goal\n", "utf8");
    writeFileSync(join(rootDir, "docs", "security-audit-task-list.md"), "# Internal tasks\n", "utf8");
    writeFileSync(join(rootDir, "docs", "~$security.md"), "office lock\n", "utf8");
    writeFileSync(join(rootDir, "docs", "state.json.bak"), "{\"jobs\":[]}\n", "utf8");
    writeFileSync(join(rootDir, "docs", "state.json.lock"), "123\n", "utf8");
    mkdirSync(join(rootDir, "docs", "superpowers"));
    writeFileSync(join(rootDir, "docs", "superpowers", "internal-plan.md"), "# Internal\n", "utf8");

    mkdirSync(join(rootDir, "config"));
    writeFileSync(join(rootDir, "config", "token-registry.json"), "[]\n", "utf8");
    writeFileSync(join(rootDir, "config", "registry-private.pem"), "PRIVATE KEY\n", "utf8");
    writeFileSync(join(rootDir, "config", ".env.production"), "MM_CLI_PATH=C:\\secret\\mm.cmd\n", "utf8");

    mkdirSync(join(rootDir, ".mm-home"));
    writeFileSync(join(rootDir, ".mm-home", "profile.json"), "{}\n", "utf8");

    mkdirSync(join(rootDir, ".sweep-dust"));
    writeFileSync(join(rootDir, ".sweep-dust", "state.json"), "{}\n", "utf8");
    writeFileSync(join(rootDir, ".sweep-dust", "state.json.corrupt-test"), "{bad", "utf8");

    const manifest = buildReleaseManifest({ rootDir, generatedAtUnixSeconds: 123 });
    const paths = manifest.files.map((file) => file.path);

    expect(manifest).toMatchObject({
      generatedAtUnixSeconds: 123,
      packageName: "sweep",
      packageVersion: "1.2.3",
    });
    expect(paths).toEqual([
      ".env.example",
      "README.md",
      "config/token-registry.json",
      "dist/src/index.js",
      "docs/security.md",
      "package.json",
      "scripts/setup-windows.ps1",
      "skills/sweep-dust/SKILL.md",
      "skills/sweep-dust/references/contract.md",
      "skills/sweep-dust/references/safety.md",
      "skills/sweep-dust/workflows/sweep.md",
      "src/index.ts",
      "src/storage/privateLocalPath.ts",
    ]);
    expect(manifest.files.every((file) => /^[a-f0-9]{64}$/.test(file.sha256))).toBe(true);
    expect(JSON.stringify(manifest)).not.toContain("secret");
    expect(JSON.stringify(manifest)).not.toContain("PRIVATE KEY");
    expect(paths.some((path) => path.includes(".mm-home") || path.includes(".sweep-dust"))).toBe(false);
    expect(paths.some((path) => path.includes("dist/tests"))).toBe(false);
    expect(paths.some((path) => path.includes("superpowers"))).toBe(false);
    expect(paths).not.toContain("config/registry-private.pem");
    expect(paths).not.toContain("config/.env.production");
    expect(paths.some((path) => path.includes("~$"))).toBe(false);
    expect(paths).not.toContain("docs/agent-progress.md");
    expect(paths).not.toContain("docs/goal-private-plan.md");
    expect(paths).not.toContain("docs/security-audit-task-list.md");
    expect(paths.some((path) => path.endsWith(".png") || path.endsWith(".mp4") || path.endsWith(".log"))).toBe(false);
  });

  it("rejects a symbolic-link release source root", () => {
    const rootDir = mkdtempSync(join(tmpdir(), "sweep-release-manifest-root-"));
    writeFileSync(join(rootDir, "package.json"), JSON.stringify({ name: "sweep", version: "1.2.3" }), "utf8");
    const aliasParent = mkdtempSync(join(tmpdir(), "sweep-release-manifest-alias-"));
    const alias = join(aliasParent, "source");
    symlinkSync(rootDir, alias, process.platform === "win32" ? "junction" : "dir");

    expect(() => buildReleaseManifest({ rootDir: alias })).toThrow("must be a regular directory");
  });

  it("rejects a top-level release directory junction outside the reviewed root", () => {
    const rootDir = mkdtempSync(join(tmpdir(), "sweep-release-manifest-junction-root-"));
    writeFileSync(join(rootDir, "package.json"), JSON.stringify({ name: "sweep", version: "1.2.3" }), "utf8");
    const outside = mkdtempSync(join(tmpdir(), "sweep-release-manifest-junction-target-"));
    writeFileSync(join(outside, "outside.ts"), "export const leaked = true;\n", "utf8");
    symlinkSync(outside, join(rootDir, "src"), process.platform === "win32" ? "junction" : "dir");

    expect(() => buildReleaseManifest({ rootDir })).toThrow("regular files and directories");
  });
});
