import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

const scriptPath = join(process.cwd(), "scripts", "setup-portable.mjs");

async function portableSetup() {
  return import(pathToFileURL(scriptPath).href) as Promise<{
    runPortableSetup(input: { rootDir: string; platform: string }): {
      createdEnv: boolean;
      protectedStateDirectories: number;
      platform: string;
    };
  }>;
}

describe("portable setup", () => {
  it("creates a private local bootstrap on a POSIX platform without overwriting env", async () => {
    const rootDir = mkdtempSync(join(tmpdir(), "sweep-portable-setup-"));
    writeFileSync(join(rootDir, ".env.example"), "MM_HOME=.mm-home\nSWEEP_DUST_PREVIEW_INTENT_SECRET=\n", "utf8");
    const { runPortableSetup } = await portableSetup();

    expect(runPortableSetup({ rootDir, platform: "linux" })).toEqual({
      createdEnv: true,
      protectedStateDirectories: 2,
      platform: "linux",
    });
    expect(readFileSync(join(rootDir, ".env"), "utf8")).toMatch(/SWEEP_DUST_PREVIEW_INTENT_SECRET=[a-f0-9]{64}/);
    expect(existsSync(join(rootDir, ".sweep-dust"))).toBe(true);
    expect(existsSync(join(rootDir, ".mm-home"))).toBe(true);

    writeFileSync(join(rootDir, ".env"), "preserve=true\n", "utf8");
    expect(runPortableSetup({ rootDir, platform: "darwin" }).createdEnv).toBe(false);
    expect(readFileSync(join(rootDir, ".env"), "utf8")).toBe("preserve=true\n");
  });

  it("rejects an unsafe env path and Windows", async () => {
    const rootDir = mkdtempSync(join(tmpdir(), "sweep-portable-setup-links-"));
    writeFileSync(join(rootDir, ".env.example"), "SWEEP_DUST_PREVIEW_INTENT_SECRET=\n", "utf8");
    mkdirSync(join(rootDir, ".env"));
    const { runPortableSetup } = await portableSetup();

    expect(() => runPortableSetup({ rootDir, platform: "linux" })).toThrow(/regular file/);
    expect(() => runPortableSetup({ rootDir, platform: "win32" })).toThrow(/setup:windows/);
  });
});
