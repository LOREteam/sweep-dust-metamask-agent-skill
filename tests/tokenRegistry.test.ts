import { mkdtempSync, truncateSync, writeFileSync } from "node:fs";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  assertSignedTokenRegistryForExecute,
  assertTokenRegistryGovernanceForExecute,
  loadTokenRegistry,
  loadTokenRegistryWithMetadata,
  parseTokenRegistry,
  signedTokenRegistryRequiredForExecute,
  tokenRegistryCurationFindings,
  tokenRegistryGovernanceFindings,
  tokenRiskEntries,
} from "../src/config/tokenRegistry.js";

describe("parseTokenRegistry", () => {
  it("validates token metadata and normalizes addresses", () => {
    const registry = parseTokenRegistry([
      {
        chainId: 59144,
        token: "0x1789E0043623282D5DCc7F213d703C6D8BAfBB04",
        symbol: "LINEA",
        decimals: 18,
        riskLevel: "safe",
        riskReasons: ["Curated canonical token"],
        governance: {
          reviewedAt: "2026-06-19",
          reviewer: "local-operator",
          evidence: ["Issuer registry checked", "Local safety tests passed"],
          rollbackTrigger: "Disable if safety evidence changes",
        },
      },
    ]);

    expect(registry).toEqual([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        symbol: "LINEA",
        decimals: 18,
        riskLevel: "safe",
        riskReasons: ["Curated canonical token"],
        governance: {
          reviewedAt: "2026-06-19",
          reviewer: "local-operator",
          evidence: ["Issuer registry checked", "Local safety tests passed"],
          rollbackTrigger: "Disable if safety evidence changes",
        },
      },
    ]);
  });

  it("rejects invalid risk metadata and unsafe executable defaults", () => {
    expect(() =>
      parseTokenRegistry([
        {
          chainId: 59144,
          token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
          symbol: "LINEA",
          decimals: 18,
          riskLevel: "definitely-safe",
        },
      ]),
    ).toThrow(/Invalid token registry risk metadata/);

    expect(() =>
      parseTokenRegistry([
        {
          chainId: 59144,
          token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
          symbol: "LINEA",
          decimals: 18,
          riskLevel: "suspicious",
          executableByDefault: true,
        },
      ]),
    ).toThrow(/Unsafe token registry executable default/);
  });

  it("rejects invalid governance metadata", () => {
    expect(() =>
      parseTokenRegistry([
        {
          chainId: 59144,
          token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
          symbol: "LINEA",
          decimals: 18,
          riskLevel: "safe",
          governance: {
            reviewedAt: "06/19/2026",
            reviewer: "local-operator",
            evidence: ["Issuer registry checked"],
            rollbackTrigger: "Disable if safety evidence changes",
          },
        },
      ]),
    ).toThrow(/Invalid token registry governance metadata/);

    expect(() =>
      parseTokenRegistry([
        {
          chainId: 59144,
          token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
          symbol: "LINEA",
          decimals: 18,
          riskLevel: "safe",
          governance: {
            reviewedAt: "2026-06-19",
            reviewer: "local-operator",
            evidence: [],
            rollbackTrigger: "Disable if safety evidence changes",
          },
        },
      ]),
    ).toThrow(/Invalid token registry governance metadata/);
  });

  it("rejects invalid token addresses and decimals", () => {
    expect(() =>
      parseTokenRegistry([
        { chainId: 59144, token: "LINEA", symbol: "LINEA", decimals: 18 },
      ]),
    ).toThrow(/Invalid token registry entry/);

    expect(() =>
      parseTokenRegistry([
        {
          chainId: 59144,
          token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
          symbol: "LINEA",
          decimals: 99,
        },
      ]),
    ).toThrow(/Invalid token registry entry/);
  });

  it("rejects unsupported chain ids", () => {
    expect(() =>
      parseTokenRegistry([
        {
          chainId: 999999,
          token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
          symbol: "LINEA",
          decimals: 18,
        },
      ]),
    ).toThrow(/Unsupported chain/);
  });

  it("rejects duplicate token entries on the same chain", () => {
    expect(() =>
      parseTokenRegistry([
        {
          chainId: 59144,
          token: "0x1789E0043623282D5DCc7F213d703C6D8BAfBB04",
          symbol: "LINEA",
          decimals: 18,
        },
        {
          chainId: 59144,
          token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
          symbol: "LINEA_DUP",
          decimals: 18,
        },
      ]),
    ).toThrow(/Duplicate token registry entry/);
  });
});

describe("loadTokenRegistry", () => {
  it("rejects an oversized registry before parsing it", () => {
    const directory = mkdtempSync(join(tmpdir(), "sweep-registry-oversized-"));
    const registryPath = join(directory, "token-registry.json");
    writeFileSync(registryPath, "[]", "utf8");
    truncateSync(registryPath, 4 * 1024 * 1024 + 1);

    expect(() => loadTokenRegistry(registryPath)).toThrow("bounded regular file");
  });

  it("unconditionally requires a signed token registry for real execution", () => {
    expect(signedTokenRegistryRequiredForExecute({})).toBe(true);
    expect(signedTokenRegistryRequiredForExecute({ SWEEP_DUST_REQUIRE_SIGNED_TOKEN_REGISTRY_FOR_EXECUTE: "false" })).toBe(true);
    expect(signedTokenRegistryRequiredForExecute({ SWEEP_DUST_REQUIRE_SIGNED_TOKEN_REGISTRY_FOR_EXECUTE: "0" })).toBe(true);
    expect(signedTokenRegistryRequiredForExecute({ SWEEP_DUST_REQUIRE_SIGNED_TOKEN_REGISTRY_FOR_EXECUTE: "no" })).toBe(true);
  });

  it("does not let the local preflight override bypass execute registry guards", () => {
    const localPreflightEnv = { SWEEP_DUST_REQUIRE_SIGNED_TOKEN_REGISTRY_FOR_EXECUTE: "false" };

    expect(() => assertSignedTokenRegistryForExecute(undefined, localPreflightEnv)).toThrow(
      "Real execution requires a verified signed token registry",
    );
    expect(() => assertTokenRegistryGovernanceForExecute([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        symbol: "LINEA",
        decimals: 18,
      },
    ], localPreflightEnv)).toThrow("Real execution requires governed executable token registry metadata");
  });
  it("reports executable entries missing explicit governance metadata", () => {
    expect(tokenRegistryGovernanceFindings([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        symbol: "LINEA",
        decimals: 18,
      },
    ])).toEqual([
      expect.objectContaining({
        chainId: 59144,
        symbol: "LINEA",
        message: '59144:LINEA executable entry must explicitly set riskLevel "safe"',
      }),
      expect.objectContaining({
        chainId: 59144,
        symbol: "LINEA",
        message: "59144:LINEA executable entry must explicitly set executableByDefault true",
      }),
      expect.objectContaining({
        chainId: 59144,
        symbol: "LINEA",
        message: "59144:LINEA executable entry must include explicit riskReasons",
      }),
      expect.objectContaining({
        chainId: 59144,
        symbol: "LINEA",
        message: "59144:LINEA executable entry must include governance evidence",
      }),
    ]);
  });

  it("reports every registry entry missing curation metadata, including disabled metadata-only entries", () => {
    expect(tokenRegistryCurationFindings([
      {
        chainId: 1,
        token: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
        symbol: "USDC",
        decimals: 6,
        riskLevel: "unknown",
        riskReasons: ["Metadata only"],
        executableByDefault: false,
      },
    ])).toEqual([
      expect.objectContaining({
        chainId: 1,
        symbol: "USDC",
        message: "1:USDC registry entry must include governance evidence",
      }),
    ]);
  });

  it("reports disabled metadata-only entries that are labeled safe", () => {
    expect(tokenRegistryCurationFindings([
      {
        chainId: 1,
        token: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
        symbol: "USDC",
        decimals: 6,
        riskLevel: "safe",
        riskReasons: ["Metadata only"],
        executableByDefault: false,
        governance: {
          reviewedAt: "2026-06-20",
          reviewer: "local-operator",
          evidence: ["Metadata-only entry"],
          rollbackTrigger: "Disable if safety evidence changes",
        },
      },
    ])).toEqual([
      expect.objectContaining({
        chainId: 1,
        symbol: "USDC",
        message: '1:USDC disabled metadata-only entry must use a non-safe riskLevel',
      }),
    ]);
  });

  it("ships only entries with curation metadata in the default registry", () => {
    expect(tokenRegistryCurationFindings(loadTokenRegistry("config/token-registry.json"))).toEqual([]);
  });

  it("ships curated Linea USDC for live dust sweep coverage", () => {
    expect(loadTokenRegistry("config/token-registry.json")).toContainEqual(
      expect.objectContaining({
        chainId: 59144,
        token: "0x176211869ca2b568f2a7d4ee941e073a821ee1ff",
        symbol: "USDC",
        decimals: 6,
        riskLevel: "safe",
        riskReasons: ["Curated canonical stablecoin"],
        executableByDefault: true,
        governance: expect.objectContaining({
          reviewedAt: "2026-06-19",
          reviewer: "local-operator",
          evidence: expect.any(Array),
          rollbackTrigger: expect.any(String),
        }),
      }),
    );
  });

  it("ships curated Circle USDC entries for Base, OP Mainnet, and Polygon PoS", () => {
    const registry = loadTokenRegistry("config/token-registry.json");

    expect(registry).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          chainId: 8453,
          token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          symbol: "USDC",
          decimals: 6,
          riskLevel: "safe",
          executableByDefault: true,
          governance: expect.objectContaining({ reviewedAt: "2026-06-19" }),
        }),
        expect.objectContaining({
          chainId: 10,
          token: "0x0b2c639c533813f4aa9d7837caf62653d097ff85",
          symbol: "USDC",
          decimals: 6,
          riskLevel: "safe",
          executableByDefault: true,
          governance: expect.objectContaining({ reviewedAt: "2026-06-19" }),
        }),
        expect.objectContaining({
          chainId: 137,
          token: "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359",
          symbol: "USDC",
          decimals: 6,
          riskLevel: "safe",
          executableByDefault: true,
          governance: expect.objectContaining({ reviewedAt: "2026-06-19" }),
        }),
      ]),
    );
  });

  it("ships Ethereum stablecoin metadata without enabling execution by default", () => {
    const registry = loadTokenRegistry("config/token-registry.json");

    expect(registry).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          chainId: 1,
          token: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
          symbol: "USDC",
          decimals: 6,
          riskLevel: "unknown",
          executableByDefault: false,
          governance: expect.objectContaining({ reviewedAt: "2026-06-19" }),
        }),
        expect.objectContaining({
          chainId: 1,
          token: "0xdac17f958d2ee523a2206206994597c13d831ec7",
          symbol: "USDT",
          decimals: 6,
          riskLevel: "unknown",
          executableByDefault: false,
          governance: expect.objectContaining({ reviewedAt: "2026-06-19" }),
        }),
      ]),
    );

    const metadataOnlyEntries = registry.filter((token) => token.chainId === 1);
    expect(metadataOnlyEntries.every((token) => token.executableByDefault === false)).toBe(true);
  });

  it("loads registry metadata from a JSON file", () => {
    const dir = mkdtempSync(join(tmpdir(), "token-registry-"));
    const filePath = join(dir, "tokens.json");
    writeFileSync(
      filePath,
      JSON.stringify([
        {
          chainId: 42161,
          token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
          symbol: "ARB",
          decimals: 18,
        },
      ]),
      "utf8",
    );

    expect(loadTokenRegistry(filePath)).toEqual([
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        symbol: "ARB",
        decimals: 18,
      },
    ]);
  });

  it("returns registry source metadata for auditability", () => {
    const dir = mkdtempSync(join(tmpdir(), "token-registry-"));
    const filePath = join(dir, "tokens.json");
    const rawRegistry = JSON.stringify([
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        symbol: "ARB",
        decimals: 18,
      },
    ]);
    writeFileSync(filePath, rawRegistry, "utf8");

    expect(loadTokenRegistryWithMetadata(filePath)).toEqual({
      tokens: [
        {
          chainId: 42161,
          token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
          symbol: "ARB",
          decimals: 18,
        },
      ],
      metadata: {
        sourcePath: filePath,
        sha256: createHash("sha256").update(rawRegistry).digest("hex"),
        tokenCount: 1,
        signature: {
          verified: false,
        },
      },
    });
  });

  it("verifies a signed registry when a public key is configured", () => {
    const dir = mkdtempSync(join(tmpdir(), "token-registry-"));
    const filePath = join(dir, "tokens.json");
    const signaturePath = `${filePath}.sig.json`;
    const rawRegistry = JSON.stringify([
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        symbol: "ARB",
        decimals: 18,
      },
    ]);
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    writeFileSync(filePath, rawRegistry, "utf8");
    writeFileSync(
      signaturePath,
      JSON.stringify(signedRegistryArtifact(rawRegistry, privateKey)),
      "utf8",
    );

    const loaded = loadTokenRegistryWithMetadata(filePath, {
      signaturePath,
      publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
    });

    expect(loaded.metadata.signature).toMatchObject({
      verified: true,
      alg: "ed25519",
      signaturePath,
    });
  });

  it("verifies a signed registry from the configured public key file path", () => {
    const dir = mkdtempSync(join(tmpdir(), "token-registry-"));
    const filePath = join(dir, "tokens.json");
    const signaturePath = `${filePath}.sig.json`;
    const publicKeyPath = join(dir, "registry-public.pem");
    const rawRegistry = JSON.stringify([
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        symbol: "ARB",
        decimals: 18,
      },
    ]);
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    writeFileSync(filePath, rawRegistry, "utf8");
    writeFileSync(publicKeyPath, publicKey.export({ type: "spki", format: "pem" }).toString(), "utf8");
    writeFileSync(
      signaturePath,
      JSON.stringify(signedRegistryArtifact(rawRegistry, privateKey)),
      "utf8",
    );

    const previousPublicKey = process.env["SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY"];
    const previousPublicKeyPath = process.env["SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY_PATH"];
    const previousSignaturePath = process.env["SWEEP_DUST_TOKEN_REGISTRY_SIGNATURE_PATH"];
    try {
      process.env["SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY"] = "";
      process.env["SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY_PATH"] = publicKeyPath;
      process.env["SWEEP_DUST_TOKEN_REGISTRY_SIGNATURE_PATH"] = signaturePath;

      const loaded = loadTokenRegistryWithMetadata(filePath);

      expect(loaded.metadata.signature).toMatchObject({
        verified: true,
        alg: "ed25519",
        signaturePath,
      });
    } finally {
      restoreEnv("SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY", previousPublicKey);
      restoreEnv("SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY_PATH", previousPublicKeyPath);
      restoreEnv("SWEEP_DUST_TOKEN_REGISTRY_SIGNATURE_PATH", previousSignaturePath);
    }
  });

  it("rejects a signed registry when the content hash no longer matches", () => {
    const dir = mkdtempSync(join(tmpdir(), "token-registry-"));
    const filePath = join(dir, "tokens.json");
    const signaturePath = `${filePath}.sig.json`;
    const originalRegistry = JSON.stringify([
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        symbol: "ARB",
        decimals: 18,
      },
    ]);
    const tamperedRegistry = JSON.stringify([
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        symbol: "ARBX",
        decimals: 18,
      },
    ]);
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    writeFileSync(filePath, tamperedRegistry, "utf8");
    writeFileSync(
      signaturePath,
      JSON.stringify(signedRegistryArtifact(originalRegistry, privateKey)),
      "utf8",
    );

    expect(() =>
      loadTokenRegistryWithMetadata(filePath, {
        signaturePath,
        publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
      }),
    ).toThrow(/signature hash does not match/);
  });

  it("rejects a signed registry when metadata matches but the signature is wrong", () => {
    const dir = mkdtempSync(join(tmpdir(), "token-registry-"));
    const filePath = join(dir, "tokens.json");
    const signaturePath = `${filePath}.sig.json`;
    const rawRegistry = JSON.stringify([
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        symbol: "ARB",
        decimals: 18,
      },
    ]);
    const otherRegistry = JSON.stringify([]);
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    writeFileSync(filePath, rawRegistry, "utf8");
    writeFileSync(
      signaturePath,
      JSON.stringify({
        ...signedRegistryArtifact(rawRegistry, privateKey),
        signature: sign(null, Buffer.from(otherRegistry), privateKey).toString("base64"),
      }),
      "utf8",
    );

    expect(() =>
      loadTokenRegistryWithMetadata(filePath, {
        signaturePath,
        publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
      }),
    ).toThrow(/signature verification failed/);
  });

  it("rejects a signed registry when signature metadata points to different bytes", () => {
    const dir = mkdtempSync(join(tmpdir(), "token-registry-"));
    const filePath = join(dir, "tokens.json");
    const signaturePath = `${filePath}.sig.json`;
    const rawRegistry = JSON.stringify([
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        symbol: "ARB",
        decimals: 18,
      },
    ]);
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    writeFileSync(filePath, rawRegistry, "utf8");
    writeFileSync(
      signaturePath,
      JSON.stringify({
        ...signedRegistryArtifact(rawRegistry, privateKey),
        registrySha256: "0".repeat(64),
      }),
      "utf8",
    );

    expect(() =>
      loadTokenRegistryWithMetadata(filePath, {
        signaturePath,
        publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
      }),
    ).toThrow(/signature hash does not match/);
  });

  it("rejects a configured signed registry when the signature file is missing", () => {
    const dir = mkdtempSync(join(tmpdir(), "token-registry-"));
    const filePath = join(dir, "tokens.json");
    const { publicKey } = generateKeyPairSync("ed25519");
    writeFileSync(filePath, "[]", "utf8");

    expect(() =>
      loadTokenRegistryWithMetadata(filePath, {
        signaturePath: `${filePath}.sig.json`,
        publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
      }),
    ).toThrow(/signature file does not exist/);
  });
});

function restoreEnv(key: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[key];
    return;
  }
  process.env[key] = value;
}

function signedRegistryArtifact(rawRegistry: string, privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"]) {
  return {
    alg: "ed25519",
    registrySha256: createHash("sha256").update(rawRegistry).digest("hex"),
    registryByteLength: Buffer.byteLength(rawRegistry),
    signedAtUnixSeconds: 1_781_685_700,
    signature: sign(null, Buffer.from(rawRegistry), privateKey).toString("base64"),
  };
}

describe("tokenRiskEntries", () => {
  it("converts registry metadata to risk engine allowlist entries", () => {
    expect(
      tokenRiskEntries([
        {
          chainId: 59144,
          token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
          symbol: "LINEA",
          decimals: 18,
          riskLevel: "safe",
          riskReasons: ["Curated canonical token"],
        },
      ]),
    ).toEqual([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        level: "safe",
        reasons: ["Curated canonical token"],
        executableByDefault: true,
      },
    ]);
  });
});

describe("tokenRegistryRiskSummary", () => {
  it("counts default executable and blocked registry entries", async () => {
    const { tokenRegistryRiskSummary } = await import("../src/config/tokenRegistry.js");

    expect(tokenRegistryRiskSummary([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        symbol: "LINEA",
        decimals: 18,
        riskLevel: "safe",
        executableByDefault: true,
      },
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        symbol: "ARB",
        decimals: 18,
        riskLevel: "spam",
        executableByDefault: false,
      },
    ])).toEqual({
      safe: 1,
      unknown: 0,
      suspicious: 0,
      spam: 1,
      unsellable: 0,
      executableByDefault: 1,
      blockedByDefault: 1,
    });
  });

  it("rejects non-Ed25519 public keys when verifying token registry signatures", () => {
    const directory = mkdtempSync(join(tmpdir(), "sweep-registry-non-ed25519-"));
    const registryPath = join(directory, "token-registry.json");
    const rawRegistry = JSON.stringify([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        symbol: "LINEA",
        decimals: 18,
      },
    ]);
    writeFileSync(registryPath, rawRegistry, "utf8");
    const { publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
    writeFileSync(`${registryPath}.sig.json`, JSON.stringify({
      alg: "ed25519",
      registrySha256: createHash("sha256").update(rawRegistry).digest("hex"),
      registryByteLength: Buffer.byteLength(rawRegistry),
      signedAtUnixSeconds: 1_700_000_000,
      signature: Buffer.alloc(64, 1).toString("base64"),
    }), "utf8");

    expect(() => loadTokenRegistryWithMetadata(registryPath, { publicKeyPem }))
      .toThrow("Token registry public key must use Ed25519");
  });
});
