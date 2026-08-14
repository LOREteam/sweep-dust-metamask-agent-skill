import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runReleaseManifestCli } from "../src/cli/releaseManifest.js";

describe("release manifest CLI", () => {
  it("prints a safe manifest for the requested root directory", () => {
    const rootDir = mkdtempSync(join(tmpdir(), "sweep-release-manifest-cli-"));
    writeFileSync(join(rootDir, "package.json"), JSON.stringify({ name: "sweep", version: "0.1.0" }), "utf8");
    writeFileSync(join(rootDir, ".env"), "SECRET=value\n", "utf8");
    mkdirSync(join(rootDir, "src"));
    writeFileSync(join(rootDir, "src", "main.ts"), "export {};\n", "utf8");

    const output = runReleaseManifestCli({
      argv: ["--root", rootDir],
      generatedAtUnixSeconds: 456,
    });
    const parsed = JSON.parse(output) as { generatedAtUnixSeconds: number; files: Array<{ path: string }> };

    expect(parsed.generatedAtUnixSeconds).toBe(456);
    expect(parsed.files.map((file) => file.path)).toEqual(["package.json", "src/main.ts"]);
    expect(output).not.toContain("SECRET");
  });
});
