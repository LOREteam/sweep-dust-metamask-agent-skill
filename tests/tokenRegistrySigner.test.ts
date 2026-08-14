import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { loadTokenRegistryWithMetadata } from "../src/config/tokenRegistry.js";
import { signTokenRegistryFile } from "../src/config/tokenRegistrySigner.js";

describe("signTokenRegistryFile", () => {
  it("writes a detached Ed25519 signature artifact that verifies the exact registry bytes", () => {
    const dir = mkdtempSync(join(tmpdir(), "token-registry-sign-"));
    const registryPath = join(dir, "tokens.json");
    const signaturePath = join(dir, "tokens.sig.json");
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const rawRegistry = JSON.stringify([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        symbol: "LINEA",
        decimals: 18,
      },
    ], null, 2);
    writeFileSync(registryPath, rawRegistry, "utf8");

    const result = signTokenRegistryFile({
      registryPath,
      signaturePath,
      privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    });

    expect(result).toEqual({
      registryPath,
      signaturePath,
      alg: "ed25519",
      sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      byteLength: Buffer.byteLength(rawRegistry),
      signedAtUnixSeconds: expect.any(Number),
    });
    expect(JSON.parse(readFileSync(signaturePath, "utf8"))).toEqual({
      alg: "ed25519",
      registrySha256: result.sha256,
      registryByteLength: Buffer.byteLength(rawRegistry),
      signedAtUnixSeconds: result.signedAtUnixSeconds,
      signature: expect.any(String),
    });

    const loaded = loadTokenRegistryWithMetadata(registryPath, {
      signaturePath,
      publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
    });

    expect(loaded.metadata.signature.verified).toBe(true);
  });
});
