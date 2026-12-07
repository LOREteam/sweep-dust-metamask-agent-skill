import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { runLocalE2eScenarios } from "../src/cli/localE2e.js";
import { SUPPORTED_CHAINS } from "../src/config/chains.js";

describe("runLocalE2eScenarios", () => {
  it("runs local safe scenarios without requiring real Agent Wallet execution", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-local-e2e-"));
    const registryPath = join(dir, "tokens.json");
    const publicKeyPath = join(dir, "tokens-public.pem");
    const mmCliPath = join(dir, "mm.cmd");
    const mmHome = join(dir, ".mm-home");
    const governance = {
      reviewedAt: "2026-06-19",
      reviewer: "local-operator",
      evidence: ["Local fixture safety review passed"],
      rollbackTrigger: "Disable if fixture changes",
    };
    const riskReasons = ["Curated canonical fixture token"];
    const rawRegistry = JSON.stringify([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        symbol: "LINEA",
        decimals: 18,
        riskLevel: "safe",
        riskReasons,
        executableByDefault: true,
        governance,
      },
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        symbol: "ARB",
        decimals: 18,
        riskLevel: "safe",
        riskReasons,
        executableByDefault: true,
        governance,
      },
      {
        chainId: 8453,
        token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        symbol: "USDC",
        decimals: 6,
        riskLevel: "safe",
        riskReasons,
        executableByDefault: true,
        governance,
      },
      {
        chainId: 10,
        token: "0x0b2c639c533813f4aa9d7837caf62653d097ff85",
        symbol: "USDC",
        decimals: 6,
        riskLevel: "safe",
        riskReasons,
        executableByDefault: true,
        governance,
      },
      {
        chainId: 137,
        token: "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359",
        symbol: "USDC",
        decimals: 6,
        riskLevel: "safe",
        riskReasons,
        executableByDefault: true,
        governance,
      },
    ]);
    writeFileSync(registryPath, rawRegistry, "utf8");
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    writeFileSync(publicKeyPath, publicKey.export({ type: "spki", format: "pem" }).toString(), "utf8");
    writeFileSync(`${registryPath}.sig.json`, JSON.stringify({
      alg: "ed25519",
      registrySha256: createHash("sha256").update(rawRegistry).digest("hex"),
      registryByteLength: Buffer.byteLength(rawRegistry),
      signedAtUnixSeconds: 1_700_000_000,
      signature: sign(null, Buffer.from(rawRegistry), privateKey).toString("base64"),
    }), "utf8");
    writeFileSync(mmCliPath, "@echo off\n", "utf8");
    mkdirSync(mmHome);

    const report = await runLocalE2eScenarios({
      MM_CLI_PATH: mmCliPath,
      MM_HOME: mmHome,
      SWEEP_DUST_TOKEN_REGISTRY_PATH: registryPath,
      SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY_PATH: publicKeyPath,
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "secret-that-must-not-leak",
    }, 1_000);

    expect(report.ok).toBe(true);
    expect(report.generatedAtUnixSeconds).toBe(1_000);
    expect(JSON.stringify(report)).not.toContain("tokenRegistryHash");
    expect(report.scenarios).toEqual([
      expect.objectContaining({ id: "doctor-report", status: "pass" }),
      expect.objectContaining({ id: "preflight-quote-ready-execution-blocked", status: "pass" }),
      expect.objectContaining({ id: "dry-run-demo-plan", status: "pass" }),
      expect.objectContaining({ id: "matrix-chain-59144-to-59144", status: "pass" }),
      expect.objectContaining({ id: "matrix-chain-42161-to-1", status: "pass" }),
      expect.objectContaining({ id: "matrix-chains-59144-42161-to-42161", status: "pass" }),
      expect.objectContaining({ id: "matrix-chain-8453-to-8453", status: "pass" }),
      expect.objectContaining({ id: "matrix-optimism-usdc-to-optimism-eth", status: "pass" }),
      expect.objectContaining({ id: "matrix-polygon-usdc-to-polygon-pol", status: "pass" }),
      expect.objectContaining({ id: "single-destination-all-supported-destinations", status: "pass" }),
      expect.objectContaining({ id: "per-chain-native-base-usdc-to-base-eth", status: "pass" }),
      expect.objectContaining({ id: "single-destination-base-usdc-to-base-eth", status: "pass" }),
      expect.objectContaining({ id: "per-chain-native-multi-source-no-bridge", status: "pass" }),
      expect.objectContaining({ id: "single-destination-source-native-fallback", status: "pass" }),
      expect.objectContaining({ id: "native-gas-top-up-selected-value-not-capped", status: "pass" }),
      expect.objectContaining({ id: "native-gas-top-up-cumulative-funding", status: "pass" }),
      expect.objectContaining({ id: "native-dust-bridge", status: "pass" }),
      expect.objectContaining({ id: "sqlite-storage-persistence", status: "pass" }),
      expect.objectContaining({ id: "unsupported-chain-rejected", status: "pass" }),
      expect.objectContaining({ id: "execute-consent-required", status: "pass" }),
      expect.objectContaining({ id: "execute-demo-account-forbidden", status: "pass" }),
    ]);
    expect(report.scenarios).toContainEqual(expect.objectContaining({
      id: "preflight-quote-ready-execution-blocked",
      summary: expect.objectContaining({
        ready: false,
        executionAuthorityBlocked: true,
        quoteReady: true,
        providerExecutionMode: "quote-only",
      }),
    }));
    expect(report.scenarios).toContainEqual(expect.objectContaining({
      id: "single-destination-all-supported-destinations",
      summary: expect.objectContaining({
        execute: false,
        sweepMode: "single-destination",
        destinationCount: SUPPORTED_CHAINS.length,
        destinationChainIds: SUPPORTED_CHAINS.map((chain) => chain.chainId),
        destinationSymbols: SUPPORTED_CHAINS.map((chain) => chain.nativeTokenSymbol),
        hiddenDestination: false,
      }),
    }));
    expect(report.scenarios).toContainEqual(expect.objectContaining({
      id: "per-chain-native-base-usdc-to-base-eth",
      summary: expect.objectContaining({
        execute: false,
        sweepMode: "per-chain-native",
        sourceChainIds: [8453],
        executableStepCount: 1,
        swapStepCount: 1,
        bridgeStepCount: 0,
        chainId: 8453,
        buySymbol: "ETH",
        hiddenDestination: false,
        skippedCount: 0,
      }),
    }));
    expect(report.scenarios).toContainEqual(expect.objectContaining({
      id: "per-chain-native-multi-source-no-bridge",
      summary: expect.objectContaining({
        execute: false,
        sweepMode: "per-chain-native",
        sourceChainIds: [8453, 137],
        executableStepCount: 2,
        swapStepCount: 2,
        bridgeStepCount: 0,
        routePairs: ["137:POL", "8453:ETH"],
        hiddenDestination: false,
        skippedCount: 0,
      }),
    }));
    expect(report.scenarios).toContainEqual(expect.objectContaining({
      id: "native-gas-top-up-selected-value-not-capped",
      summary: expect.objectContaining({
        execute: false,
        executableStepCount: 2,
        gasTopUpStepCount: 1,
        dustExecutableStepCount: 1,
        deprecatedTotalCapBlocked: false,
      }),
    }));
    expect(report.scenarios).toContainEqual(expect.objectContaining({
      id: "native-gas-top-up-cumulative-funding",
      summary: expect.objectContaining({
        execute: false,
        executableStepCount: 4,
        gasTopUpStepCount: 2,
        dustExecutableStepCount: 2,
        skippedCount: 0,
        usedPlannedDestinationFunding: true,
      }),
    }));
    expect(report.scenarios).toContainEqual(expect.objectContaining({
      id: "native-dust-bridge",
      summary: expect.objectContaining({
        execute: false,
        executableStepCount: 1,
        stepType: "native_bridge",
        sourceChainId: 42161,
        destinationChainId: 59144,
      }),
    }));
    expect(report.scenarios).toContainEqual(expect.objectContaining({
      id: "sqlite-storage-persistence",
      summary: expect.objectContaining({
        storageKind: "sqlite",
        reloadedJobMode: "quote",
        reloadedJobStatus: "running",
        auditEventCount: 1,
        leakedSecret: false,
      }),
    }));
    const matrix = report.scenarios.filter((item) => item.id.startsWith("matrix-"));
    expect(matrix).toHaveLength(6);
    expect(matrix).toEqual([
      expect.objectContaining({
        summary: expect.objectContaining({
          sourceChainIds: [59144],
          destinationChainId: 59144,
          executableStepCount: expect.any(Number),
          execute: false,
        }),
      }),
      expect.objectContaining({
        summary: expect.objectContaining({
          sourceChainIds: [42161],
          destinationChainId: 1,
          execute: false,
        }),
      }),
      expect.objectContaining({
        summary: expect.objectContaining({
          sourceChainIds: [59144, 42161],
          destinationChainId: 42161,
          execute: false,
        }),
      }),
      expect.objectContaining({
        summary: expect.objectContaining({
          sourceChainIds: [8453],
          destinationChainId: 8453,
          tokenSymbols: ["USDC"],
          execute: false,
        }),
      }),
      expect.objectContaining({
        summary: expect.objectContaining({
          sourceChainIds: [10],
          destinationChainId: 10,
          tokenSymbols: ["USDC"],
          execute: false,
        }),
      }),
      expect.objectContaining({
        summary: expect.objectContaining({
          sourceChainIds: [137],
          destinationChainId: 137,
          tokenSymbols: ["USDC"],
          execute: false,
        }),
      }),
    ]);
    expect(JSON.stringify(report)).not.toContain("secret-that-must-not-leak");
  });
});
