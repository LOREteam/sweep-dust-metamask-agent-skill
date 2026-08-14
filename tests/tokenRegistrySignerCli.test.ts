import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { runTokenRegistrySignerCli } from "../src/cli/tokenRegistrySigner.js";
import { runTokenRegistryVerifierCli } from "../src/cli/tokenRegistryVerifier.js";
import { loadTokenRegistryWithMetadata } from "../src/config/tokenRegistry.js";
import { safeTestEnv } from "./helpers/safeTestEnv.js";

describe("runTokenRegistrySignerCli", () => {
  it("prints help before reading a private key or writing a signature", () => {
    const cwd = mkdtempSync(join(tmpdir(), "token-registry-sign-help-"));
    const result = spawnSync(process.execPath, [
      fileURLToPath(new URL("../node_modules/tsx/dist/cli.mjs", import.meta.url)),
      fileURLToPath(new URL("../src/signTokenRegistry.ts", import.meta.url)),
      "--help",
      "--private-key",
      "C:\\definitely-missing\\registry-private.pem",
    ], {
      cwd,
      encoding: "utf8",
      env: safeTestEnv(),
      timeout: 5_000,
    });

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("Usage: npm.cmd run registry:sign");
    expect(result.stdout).not.toContain("definitely-missing");
  });

  it("signs the configured registry and returns redacted JSON output", () => {
    const dir = mkdtempSync(join(tmpdir(), "token-registry-sign-cli-"));
    const registryPath = join(dir, "tokens.json");
    const signaturePath = join(dir, "tokens.sig.json");
    const privateKeyPath = join(dir, "registry-private.pem");
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    writeFileSync(privateKeyPath, privateKeyPem, "utf8");
    writeFileSync(registryPath, "[]", "utf8");

    const output = runTokenRegistrySignerCli({
      argv: [
        "node",
        "src/signTokenRegistry.ts",
        "--registry",
        registryPath,
        "--signature",
        signaturePath,
        "--private-key",
        privateKeyPath,
      ],
      env: {},
    });

    expect(JSON.parse(output)).toMatchObject({
      ok: true,
      result: {
        registryPath,
        signaturePath,
        alg: "ed25519",
        sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
        byteLength: 2,
      },
    });
    expect(output).not.toContain(privateKeyPem);

    expect(loadTokenRegistryWithMetadata(registryPath, {
      signaturePath,
      publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
    }).metadata.signature.verified).toBe(true);
  });

  it("rejects oversized private key and registry files before parsing", () => {
    const dir = mkdtempSync(join(tmpdir(), "token-registry-sign-bounds-"));
    const oversizedKeyPath = join(dir, "oversized-private.pem");
    const oversizedRegistryPath = join(dir, "oversized-registry.json");
    writeFileSync(oversizedKeyPath, "K".repeat(64 * 1024 + 1), "utf8");
    writeFileSync(oversizedRegistryPath, "[" + " ".repeat(4 * 1024 * 1024) + "]", "utf8");

    expect(() => runTokenRegistrySignerCli({
      argv: ["node", "sign", "--registry", oversizedRegistryPath, "--private-key", oversizedKeyPath],
      env: {},
    })).toThrow(/bounded regular file/);

    const { privateKey } = generateKeyPairSync("ed25519");
    const validKeyPath = join(dir, "valid-private.pem");
    writeFileSync(validKeyPath, privateKey.export({ type: "pkcs8", format: "pem" }), "utf8");
    expect(() => runTokenRegistrySignerCli({
      argv: ["node", "sign", "--registry", oversizedRegistryPath, "--private-key", validKeyPath],
      env: {},
    })).toThrow(/bounded regular file/);
  });
});

describe("runTokenRegistryVerifierCli", () => {
  it("verifies a signed registry and returns safe metadata", () => {
    const dir = mkdtempSync(join(tmpdir(), "token-registry-verify-cli-"));
    const registryPath = join(dir, "tokens.json");
    const signaturePath = join(dir, "tokens.sig.json");
    const privateKeyPath = join(dir, "registry-private.pem");
    const publicKeyPath = join(dir, "registry-public.pem");
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
    writeFileSync(privateKeyPath, privateKeyPem, "utf8");
    writeFileSync(publicKeyPath, publicKeyPem, "utf8");
    writeFileSync(registryPath, "[]", "utf8");
    runTokenRegistrySignerCli({
      argv: [
        "node",
        "src/signTokenRegistry.ts",
        "--registry",
        registryPath,
        "--signature",
        signaturePath,
        "--private-key",
        privateKeyPath,
      ],
      env: {},
    });

    const output = runTokenRegistryVerifierCli({
      argv: [
        "node",
        "src/verifyTokenRegistry.ts",
        "--registry",
        registryPath,
        "--signature",
        signaturePath,
        "--public-key",
        publicKeyPath,
      ],
      env: {},
    });

    expect(JSON.parse(output)).toMatchObject({
      ok: true,
      result: {
        metadata: {
          sourcePath: registryPath,
          tokenCount: 0,
          sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
          signature: {
            verified: true,
            alg: "ed25519",
            signaturePath,
            publicKeyFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
          },
        },
        riskSummary: {
          safe: 0,
          unknown: 0,
          suspicious: 0,
          spam: 0,
          unsellable: 0,
          executableByDefault: 0,
          blockedByDefault: 0,
        },
      },
    });
    expect(output).not.toContain(privateKeyPem);
    expect(output).not.toContain(publicKeyPem);
  });

  it("fails closed when no public key is provided", () => {
    const dir = mkdtempSync(join(tmpdir(), "token-registry-verify-cli-"));
    const registryPath = join(dir, "tokens.json");
    writeFileSync(registryPath, "[]", "utf8");

    expect(() =>
      runTokenRegistryVerifierCli({
        argv: ["node", "src/verifyTokenRegistry.ts", "--registry", registryPath],
        env: {},
      }),
    ).toThrow(/requires --public-key/);
  });

  it("rejects an oversized public key file before verification", () => {
    const dir = mkdtempSync(join(tmpdir(), "token-registry-verify-bounds-"));
    const registryPath = join(dir, "tokens.json");
    const publicKeyPath = join(dir, "oversized-public.pem");
    writeFileSync(registryPath, "[]", "utf8");
    writeFileSync(publicKeyPath, "P".repeat(64 * 1024 + 1), "utf8");

    expect(() => runTokenRegistryVerifierCli({
      argv: ["node", "verify", "--registry", registryPath, "--public-key", publicKeyPath],
      env: {},
    })).toThrow(/bounded regular file/);
  });
});
