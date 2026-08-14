import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  loadSafeDotenv,
  maxWorkspaceDotenvBytes,
  readSafeDotenvFile,
} from "../src/config/safeDotenv.js";

describe("safe dotenv loading", () => {
  it("loads a bounded regular file without overriding existing process values", () => {
    const directory = mkdtempSync(join(tmpdir(), "sweep-dotenv-"));
    const path = join(directory, ".env");
    writeFileSync(path, "FIRST=from-file\nSECOND=second\n", "utf8");
    const env: NodeJS.ProcessEnv = { FIRST: "from-process" };

    loadSafeDotenv(path, env);

    expect(env).toMatchObject({ FIRST: "from-process", SECOND: "second" });
  });

  it("rejects oversized or non-regular dotenv paths", () => {
    const directory = mkdtempSync(join(tmpdir(), "sweep-dotenv-"));
    const oversizedPath = join(directory, "oversized.env");
    const directoryPath = join(directory, "directory.env");
    writeFileSync(oversizedPath, "A".repeat(maxWorkspaceDotenvBytes + 1), "utf8");
    mkdirSync(directoryPath);

    expect(() => readSafeDotenvFile(oversizedPath)).toThrow(/bounded regular file/);
    expect(() => readSafeDotenvFile(directoryPath)).toThrow(/bounded regular file/);
  });

  it.each([
    "MM_MNEMONIC",
    "MM_PASSWORD",
    "MM_PRIVATE_KEY",
    "MM_RECOVERY_PHRASE",
    "MM_SEED_PHRASE",
    "WALLET_MNEMONIC",
    "BYOK_PASSWORD_BACKUP",
    "SIGNER_PRIVATE_KEY",
    "WALLET_PRIVATE_KEY_PATH",
    "RECOVERY_PHRASE_BACKUP",
    "USER_SEED_PHRASE",
    "WALLET_PASSPHRASE",
  ])("rejects %s in workspace dotenv without copying or exposing its value", (key) => {
    const directory = mkdtempSync(join(tmpdir(), "sweep-dotenv-"));
    const path = join(directory, ".env");
    const secret = `sentinel-${key.toLowerCase()}`;
    writeFileSync(path, `SAFE_VALUE=must-not-copy\n${key}=${secret}\n`, "utf8");
    const env: NodeJS.ProcessEnv = { MM_PASSWORD: "shell-runtime-password" };

    let thrown: unknown;
    try {
      loadSafeDotenv(path, env);
    } catch (error) {
      thrown = error;
    }

    expect(String(thrown)).toContain(key);
    expect(String(thrown)).not.toContain(secret);
    expect(env.SAFE_VALUE).toBeUndefined();
    expect(env.MM_PASSWORD).toBe("shell-runtime-password");
  });

  it("allows reviewed private-key path configuration without accepting inline key material", () => {
    const directory = mkdtempSync(join(tmpdir(), "sweep-dotenv-"));
    const path = join(directory, ".env");
    const env: NodeJS.ProcessEnv = {};
    writeFileSync(
      path,
      "SWEEP_DUST_TOKEN_REGISTRY_PRIVATE_KEY_PATH=C:\\secure\\registry-ed25519.pem\n",
      "utf8",
    );

    loadSafeDotenv(path, env);

    expect(env.SWEEP_DUST_TOKEN_REGISTRY_PRIVATE_KEY_PATH).toBe("C:\\secure\\registry-ed25519.pem");
  });

  it("keeps the shipped dotenv template loadable", () => {
    expect(() => readSafeDotenvFile(".env.example")).not.toThrow();
  });

  it("keeps local secret and wallet runtime paths ignored by Git and Codex", () => {
    const gitignore = readFileSync(".gitignore", "utf8");
    const codexignore = readFileSync(".codexignore", "utf8");

    for (const ignoredPath of [".env", ".env.*", ".mm-home/", ".mm-home-byok/"]) {
      expect(gitignore).toContain(ignoredPath);
      expect(codexignore).toContain(ignoredPath);
    }
    expect(gitignore).toContain("!.env.example");
    expect(codexignore).toContain("!.env.example");
  });

  it("keeps source entrypoints off the unbounded dotenv/config side effect", () => {
    const sourceFiles = collectTypeScriptSourceFiles();

    expect(sourceFiles.filter((path) => readFileSync(path, "utf8").includes("dotenv/config"))).toEqual([]);
  });

  it("keeps direct readFileSync calls inside the fd-safe bounded file helper", () => {
    const directReaders = collectTypeScriptSourceFiles().filter((path) =>
      path.replaceAll("\\", "/") !== "src/storage/boundedFile.ts" &&
      readFileSync(path, "utf8").includes("readFileSync(")
    );

    expect(directReaders).toEqual([]);
  });
});

function collectTypeScriptSourceFiles(): string[] {
  const pending = ["src"];
  const sourceFiles: string[] = [];
  while (pending.length > 0) {
    const directory = pending.pop()!;
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        pending.push(path);
      } else if (entry.isFile() && path.endsWith(".ts")) {
        sourceFiles.push(path);
      }
    }
  }
  return sourceFiles;
}
