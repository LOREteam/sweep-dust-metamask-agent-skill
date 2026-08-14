import { spawnSync } from "node:child_process";

import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { runLiveReadonlyMatrix } from "../src/cli/liveReadonlyMatrix.js";
import type {
  LiveReadonlyProgress,
  LiveReadonlyMatrixReport,
} from "../src/cli/liveReadonlyMatrix.js";
import type { AgentWalletQuote, HexAddress } from "../src/domain/types.js";
import { StaticDemoScanner } from "../src/scanner/scanner.js";
import { safeTestEnv } from "./helpers/safeTestEnv.js";

const importRepositoryRoot = process.cwd();
const importSafeCwd = mkdtempSync(join(tmpdir(), "sweep-live-readonly-import-"));
process.chdir(importSafeCwd);
const liveReadonlyCli = await import("../src/liveReadonlyMatrix.js").finally(() => {
  process.chdir(importRepositoryRoot);
});
const {
  formatLiveReadonlyProgressJsonlEvent,
  formatLiveReadonlyMatrixSummaryOnlyReport,
  liveReadonlyAllSupportedScanConcurrency,
  liveReadonlyAllSupportedScanTimeoutMs,
  liveReadonlyCliEnv,
  liveReadonlyCommandTimeoutMs,
  liveReadonlyMatrixTimeoutMs,
  liveReadonlyProgressJsonlRequested,
  liveReadonlyRetryDelayMs,
  liveReadonlySummaryOnlyRequested,
} = liveReadonlyCli;

const activeWalletConsent = "READ_ACTIVE_AGENT_WALLET";
const testWalletAddress = "0x19e7e376e7c213b7e7e7e46cc70a5dd086daff2a" as HexAddress;

describe("liveReadonlyMatrix CLI options", () => {
  it.each(["--help", "-h"])(
    "prints help for %s without creating an Agent Wallet adapter or scanning balances",
    (helpFlag) => {
    const repositoryRoot = process.cwd();
    const safeCwd = mkdtempSync(join(tmpdir(), "sweep-live-readonly-help-"));
    const result = spawnSync(process.execPath, [
      resolve(repositoryRoot, "node_modules/tsx/dist/cli.mjs"),
      resolve(repositoryRoot, "src/liveReadonlyMatrix.ts"),
      helpFlag,
    ], {
      cwd: safeCwd,
      env: safeTestEnv({
        MM_CLI_PATH: "C:\\definitely-missing\\mm.cmd",
      }),
      encoding: "utf8",
      timeout: 5_000,
    });

    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("Usage: npm.cmd run e2e:live-readonly");
    expect(result.stdout).toContain("--sweep-mode <single-destination|per-chain-native>");
    expect(result.stdout).toContain("--destination-chain <chain-id>");
    expect(result.stdout).toContain("--destination-chain-id <chain-id>");
    expect(result.stdout).toContain("--destination-symbol <native-symbol>");
    expect(result.stdout).toContain("--max-dust-usd <usd>");
    expect(result.stdout).toContain("--max-fee-per-operation-usd <usd>");
    expect(result.stdout).toContain("--max-fee-per-transaction-usd <usd>");
    expect(result.stdout).toContain("--max-slippage-percent <0-10>");
    expect(result.stdout).toContain("--max-slippage <0-10>");
    expect(result.stdout).toContain("--summary-only");
    expect(result.stdout).toContain("--progress-jsonl");
    expect(result.stdout).toContain("--custom-only");
    expect(result.stdout).not.toContain("walletDiagnostics");
    expect(result.stdout).not.toContain("live-readonly-all-supported-chains-scan");
    },
  );

  it("uses the active Agent Wallet for read-only CLI previews", () => {
    const argv = ["node", "tsx", "src/liveReadonlyMatrix.ts", "--summary-only", "--progress-jsonl"];

    expect(liveReadonlySummaryOnlyRequested(argv)).toBe(true);
    expect(liveReadonlyProgressJsonlRequested(argv)).toBe(true);
    expect(liveReadonlyCliEnv(argv, {})).toEqual({
      SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: "READ_ACTIVE_AGENT_WALLET",
    });
  });

  it("keeps progress-jsonl output allowlisted and free of internal route data", () => {
    const compact = formatLiveReadonlyProgressJsonlEvent({
      phase: "chain_complete",
      completedChainCount: 2,
      totalChainCount: 9,
      quoteId: "quote-secret",
      previewHash: "a".repeat(64),
      tokenRegistryHash: "b".repeat(64),
      previewIntentToken: `preview_${"c".repeat(43)}`,
      tokenAddress: "0x1111111111111111111111111111111111111111",
      calldata: "0xdeadbeef",
      rawDiagnostics: "stderr quoteId quote-secret",
      chainIds: [1, 8453],
    });
    const serialized = JSON.stringify(compact);

    expect(compact).toEqual({
      type: "live_readonly_progress",
      phase: "chain_complete",
      completedChainCount: 2,
      totalChainCount: 9,
    });
    expect(serialized).not.toContain("quote-secret");
    expect(serialized).not.toContain("preview_");
    expect(serialized).not.toContain("0x1111111111111111111111111111111111111111");
    expect(serialized).not.toContain("0xdeadbeef");
    expect(serialized).not.toContain("rawDiagnostics");
    expect(serialized).not.toContain("chainIds");
  });

  it("formats summary-only output as a short user Preview without raw diagnostics", () => {
    const report: LiveReadonlyMatrixReport = {
      ok: true,
      generatedAtUnixSeconds: 1_000,
      walletDiagnostics: {
        activeAgentWalletReadOnlyConsent: true,
      },
      scenarios: [
        {
          id: "live-readonly-custom-route",
          status: "pass",
          summary: {
            mode: "quote",
            execute: false,
            sweepMode: "single-destination",
            sourceChainIds: [8453],
            destinationChainId: 8453,
            destinationSymbol: "ETH",
            executableStepCount: 2,
            skippedCount: 1,
            skippedCodeCounts: { no_quote: 1 },
            estimatedFeesUsd: "0.02",
            maxEstimatedFeePerOperationUsd: "0.01",
            maxFeePerOperationUsd: "1",
            previewHash: "a".repeat(64),
            tokenRegistryHash: "test-registry-hash",
            previewIntentToken: "preview_abcdefghijklmnopqrstuvwxyzABCDEFGH1234567890",
            publicPreviewIntentToken: "preview_1234567890ABCDEFGHabcdefghijklmnopqrstuvwxyz",
            tokenSymbols: ["USDC", "DAI"],
            nativeSymbols: ["ETH"],
            previewHashesByChain: {
              "8453": "b".repeat(64),
            },
            quoteId: "quote-secret",
            quote: { id: "quote-secret" },
            raw: "quoteId: quote-secret",
            rawDiagnostics: "quoteId: quote-secret",
            calldata: "0xdeadbeef",
            tokenAddress: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
            tokenAddresses: ["0x833589fcd6edb6e08f4c7c32d4f71b54bda02913"],
          },
        },
      ],
    };

    const compact = formatLiveReadonlyMatrixSummaryOnlyReport(report);
    const serialized = JSON.stringify(compact);
    const scenarios = compact.scenarios as Array<{ summary: Record<string, unknown> }>;
    const scenarioSummary = scenarios[0]?.summary ?? {};

    expect(serialized).not.toContain("quote-secret");
    expect(serialized).not.toContain("quoteId");
    expect(serialized).not.toContain("0x833589fcd6edb6e08f4c7c32d4f71b54bda02913");
    expect(serialized).not.toContain("0xdeadbeef");
    expect(serialized).not.toContain("test-registry-hash");
    expect(serialized).not.toContain("preview_");
    expect(serialized).not.toContain("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    expect(serialized).not.toContain("walletDiagnostics");
    expect(serialized).not.toContain("testPrivateKey");
    expect(scenarioSummary).not.toHaveProperty("previewHash");
    expect(scenarioSummary).not.toHaveProperty("tokenRegistryHash");
    expect(scenarioSummary).not.toHaveProperty("previewIntentToken");
    expect(scenarioSummary).not.toHaveProperty("publicPreviewIntentToken");
    expect(scenarioSummary).not.toHaveProperty("tokenSymbols");
    expect(scenarioSummary).not.toHaveProperty("nativeSymbols");
    expect(scenarioSummary).not.toHaveProperty("previewHashesByChain");
    expect(scenarioSummary).not.toHaveProperty("blockedGroups");
    expect(scenarioSummary).toMatchObject({
      execute: false,
      sweepMode: "single-destination",
      destinationChainId: 8453,
      destinationSymbol: "ETH",
      executableStepCount: 2,
      operationCount: 2,
      skippedCount: 1,
      skippedGroups: 1,
      estimatedFeesUsd: "0.02",
      fees: {
        estimatedTotalUsd: "0.02",
        maxEstimatedPerOperationUsd: "0.01",
        maxAllowedPerOperationUsd: "1",
      },
      destination: "ETH on Base",
      expectedResult: "Executable dust can be consolidated into ETH on Base.",
      recommendedAction: "Review skipped group counts, then create a fresh Preview before execution.",
    });
  });

  it("explains a zero-operation Preview with no discovered assets without exposing wallet details", () => {
    const compact = formatLiveReadonlyMatrixSummaryOnlyReport({
      ok: true,
      generatedAtUnixSeconds: 1_000,
      scenarios: [
        {
          id: "live-readonly-custom-route",
          status: "pass",
          summary: {
            execute: false,
            sweepMode: "per-chain-native",
            supportedChainCount: 9,
            balanceCount: 0,
            executableStepCount: 0,
            skippedCount: 0,
            estimatedFeesUsd: "0",
            maxEstimatedFeePerOperationUsd: "0",
            maxFeePerOperationUsd: "1",
          },
        },
      ],
    });

    const summary = (compact.scenarios as Array<{ summary: Record<string, unknown> }>)[0]?.summary ?? {};
    expect(summary).toMatchObject({
      discoveredAssetCount: 0,
      operationCount: 0,
      recommendedAction:
        "No token assets were found in the active Agent Wallet. Confirm the intended Agent Wallet, then create a fresh Preview.",
    });
    expect(JSON.stringify(summary)).not.toMatch(/walletAddress|tokenRegistryHash|quoteId|calldata/iu);
  });

  it("keeps summary-only output bounded even when the full report has large route details", () => {
    const compact = formatLiveReadonlyMatrixSummaryOnlyReport({
      ok: true,
      generatedAtUnixSeconds: 1_000,
      walletDiagnostics: {
        activeAgentWalletReadOnlyConsent: true,
      },
      scenarios: [
        {
          id: "live-readonly-custom-route",
          status: "pass",
          summary: {
            execute: false,
            sweepMode: "single-destination",
            destinationChainId: 59144,
            destinationSymbol: "ETH",
            executableStepCount: 51,
            skippedCount: 75,
            estimatedFeesUsd: "0.51",
            skippedCodeCounts: { no_quote: 75 },
            executableSteps: Array.from({ length: 51 }, (_, index) => ({
              quoteId: `quote-secret-${index}`,
              tokenAddress: "0x1111111111111111111111111111111111111111",
              calldata: "0xdeadbeef",
            })),
            skipped: Array.from({ length: 75 }, (_, index) => ({
              reason: `raw diagnostics quoteId quote-secret-${index}`,
              tokenAddress: "0x2222222222222222222222222222222222222222",
            })),
            rawDiagnostics: "quoteId quote-secret calldata 0xdeadbeef",
            blockedDiagnosticDetails: {
              unsafe: {
                "quoteId:quote-secret": 1,
              },
            },
          },
        },
      ],
    });
    const serialized = JSON.stringify(compact);
    const scenarios = compact.scenarios as Array<{ summary: Record<string, unknown> }>;
    const scenarioSummary = scenarios[0]?.summary ?? {};

    expect(serialized.length).toBeLessThan(1_200);
    expect(serialized).not.toContain("quote-secret");
    expect(serialized).not.toContain("0x1111111111111111111111111111111111111111");
    expect(serialized).not.toContain("0x2222222222222222222222222222222222222222");
    expect(serialized).not.toContain("0xdeadbeef");
    expect(scenarioSummary).not.toHaveProperty("executableSteps");
    expect(scenarioSummary).not.toHaveProperty("skipped");
    expect(scenarioSummary).not.toHaveProperty("rawDiagnostics");
    expect(scenarioSummary).not.toHaveProperty("blockedDiagnosticDetails");
    expect(scenarioSummary).toMatchObject({
      sweepMode: "single-destination",
      destinationChainId: 59144,
      destinationSymbol: "ETH",
      executableStepCount: 51,
      operationCount: 51,
      skippedCount: 75,
      skippedGroups: 75,
      estimatedFeesUsd: "0.51",
      fees: {
        estimatedTotalUsd: "0.51",
      },
      destination: "ETH on Linea",
    });
  });

  it("drops malformed allowlisted summary fields instead of serializing nested diagnostics", () => {
    const compact = formatLiveReadonlyMatrixSummaryOnlyReport({
      ok: true,
      generatedAtUnixSeconds: 1_000,
      scenarios: [
        {
          id: "live-readonly-custom-route",
          status: "pass",
          summary: {
            execute: { quoteId: "quote-secret" },
            sweepMode: { tokenAddress: "0x1111111111111111111111111111111111111111" },
            destinationSymbol: { calldata: "0xdeadbeef" },
            executableStepCount: { rawDiagnostics: "quote-secret" },
            estimatedFeesUsd: { previewIntentToken: `preview_${"a".repeat(43)}` },
            code: { message: "quote-secret" },
            message: "safe failure",
          },
        },
      ],
    });
    const serialized = JSON.stringify(compact);
    const summary = (compact.scenarios as Array<{ summary: Record<string, unknown> }>)[0]?.summary ?? {};

    expect(summary).toEqual({ message: "safe failure" });
    expect(serialized).not.toContain("quote-secret");
    expect(serialized).not.toContain("0x1111111111111111111111111111111111111111");
    expect(serialized).not.toContain("0xdeadbeef");
    expect(serialized).not.toContain("preview_");
  });

  it("formats per-chain-native summary-only destination without bridge internals", () => {
    const compact = formatLiveReadonlyMatrixSummaryOnlyReport({
      ok: true,
      generatedAtUnixSeconds: 1_000,
      scenarios: [
        {
          id: "live-readonly-custom-route",
          status: "pass",
          summary: {
            execute: false,
            sweepMode: "per-chain-native",
            executableStepCount: 3,
            skippedCount: 0,
            estimatedFeesUsd: "0.03",
            previewHash: "b".repeat(64),
            tokenRegistryHash: "registry-secret",
            quoteId: "quote-secret",
            rawDiagnostics: "quoteId: quote-secret",
            tokenAddresses: ["0x833589fcd6edb6e08f4c7c32d4f71b54bda02913"],
          },
        },
      ],
    });
    const serialized = JSON.stringify(compact);
    const scenarios = compact.scenarios as Array<{ summary: Record<string, unknown> }>;

    expect(serialized).not.toContain("quote-secret");
    expect(serialized).not.toContain("registry-secret");
    expect(serialized).not.toContain("0x833589fcd6edb6e08f4c7c32d4f71b54bda02913");
    expect(scenarios[0]?.summary).toMatchObject({
      sweepMode: "per-chain-native",
      executableStepCount: 3,
      operationCount: 3,
      skippedCount: 0,
      skippedGroups: 0,
      estimatedFeesUsd: "0.03",
      fees: {
        estimatedTotalUsd: "0.03",
      },
      destination: "Each source chain native token; no bridge.",
      expectedResult: "Executable ERC-20 dust can be swapped into each source chain native token; no bridge is used.",
      recommendedAction: "Create a fresh Preview before execution.",
    });
  });

  it("marks summary-only output incomplete when the matrix timed out", () => {
    const compact = formatLiveReadonlyMatrixSummaryOnlyReport({
      ok: true,
      generatedAtUnixSeconds: 1_000,
      scenarios: [
        {
          id: "live-readonly-custom-route",
          status: "partial",
          summary: {
            execute: false,
            timedOut: true,
            remainingChainCount: 1,
          },
        },
      ],
    });

    expect(compact).toMatchObject({
      ok: false,
      scenarioCount: 1,
      scenarios: [
        {
          status: "partial",
          summary: {
            execute: false,
            timedOut: true,
            remainingChainCount: 1,
          },
        },
      ],
    });
  });

  it("redacts unsafe summary-only failure messages before compact output", () => {
    const compact = formatLiveReadonlyMatrixSummaryOnlyReport({
      ok: false,
      generatedAtUnixSeconds: 1_000,
      scenarios: [
        {
          id: "live-readonly-custom-route",
          status: "fail",
          summary: {
            execute: false,
            code: "AGENT_WALLET_COMMAND_FAILED",
            message: "stderr quoteId: quote-secret session preview_abcdefghijklmnopqrstuvwxyzABCDEFGH1234567890 token 0x1111111111111111111111111111111111111111 calldata 0xdeadbeef private key hunter2",
          },
        },
      ],
    });
    const serialized = JSON.stringify(compact);

    expect(serialized).toContain("Live readonly matrix scenario failed");
    expect(serialized).not.toContain("quote-secret");
    expect(serialized).not.toContain("preview_abcdefghijklmnopqrstuvwxyzABCDEFGH1234567890");
    expect(serialized).not.toContain("0x1111111111111111111111111111111111111111");
    expect(serialized).not.toContain("0xdeadbeef");
    expect(serialized).not.toContain("hunter2");
    expect(serialized).not.toContain("private key");
  });

  it("omits internal preview bindings from summary-only output", () => {
    const compact = formatLiveReadonlyMatrixSummaryOnlyReport({
      ok: true,
      generatedAtUnixSeconds: 1_000,
      scenarios: [
        {
          id: "live-readonly-custom-route",
          status: "pass",
          summary: {
            execute: false,
            sweepMode: "single-destination",
            destinationChainId: 59144,
            destinationSymbol: "ETH",
            executableStepCount: 1,
            previewHash: "a".repeat(64),
            tokenRegistryHash: "b".repeat(64),
            previewIntentToken: `preview_${"c".repeat(43)}`,
          },
        },
      ],
    });
    const serialized = JSON.stringify(compact);
    const scenarios = compact.scenarios as Array<{ summary: Record<string, unknown> }>;

    expect(scenarios[0]?.summary).not.toHaveProperty("previewHash");
    expect(scenarios[0]?.summary).not.toHaveProperty("tokenRegistryHash");
    expect(scenarios[0]?.summary).not.toHaveProperty("previewIntentToken");
    expect(serialized).not.toContain("a".repeat(64));
    expect(serialized).not.toContain("b".repeat(64));
    expect(serialized).not.toContain(`preview_${"c".repeat(43)}`);
  });

  it("drops summary-only timeout reason and technical skipped-code keys", () => {
    const compact = formatLiveReadonlyMatrixSummaryOnlyReport({
      ok: false,
      generatedAtUnixSeconds: 1_000,
      scenarios: [
        {
          id: "live-readonly-custom-route",
          status: "partial",
          summary: {
            execute: false,
            code: "AGENT_WALLET_COMMAND_FAILED",
            reason: "live_readonly_deadline_exceeded",
            skippedCodeCounts: {
              no_quote: 2,
              "quoteId:quote-secret": 1,
              "0x1111111111111111111111111111111111111111": 1,
              negative_count: -1,
            },
          },
        },
      ],
    });
    const serialized = JSON.stringify(compact);
    const scenarios = compact.scenarios as Array<{ summary: Record<string, unknown> }>;

    expect(scenarios[0]?.summary.code).toBe("AGENT_WALLET_COMMAND_FAILED");
    expect(scenarios[0]?.summary).not.toHaveProperty("reason");
    expect(scenarios[0]?.summary).not.toHaveProperty("skippedCodeCounts");
    expect(serialized).not.toContain("quote-secret");
    expect(serialized).not.toContain("0x1111111111111111111111111111111111111111");
    expect(serialized).not.toContain("negative_count");
  });

  it("rejects unknown direct CLI flags before creating an Agent Wallet adapter without echoing the flag", () => {
    const unknownFlag = "--private-key-shaped-unknown-flag";
    const repositoryRoot = process.cwd();
    const safeCwd = mkdtempSync(join(tmpdir(), "sweep-live-readonly-flag-"));
    const result = spawnSync(process.execPath, [
      resolve(repositoryRoot, "node_modules/tsx/dist/cli.mjs"),
      resolve(repositoryRoot, "src/liveReadonlyMatrix.ts"),
      unknownFlag,
    ], {
      cwd: safeCwd,
      env: safeTestEnv({
        MM_CLI_PATH: "C:\\definitely-missing\\mm.cmd",
      }),
      encoding: "utf8",
      timeout: 5_000,
    });

    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("Unknown live-readonly CLI argument");
    expect(result.stderr).not.toContain("argumentIndex");
    expect(result.stderr).not.toContain(unknownFlag);
    expect(result.stderr).not.toContain("Cannot access");
    expect(result.stderr).not.toContain("definitely-missing");
  });

  it("does not force process.exit after writing the read-only report", () => {
    const source = readFileSync("src/liveReadonlyMatrix.ts", "utf8");

    expect(source).toContain("process.exitCode = exitCode");
    expect(source).not.toContain("process.exit(exitCode)");
  });

  it("maps goal CLI route flags into live-readonly custom route env", () => {
    expect(liveReadonlyCliEnv(
      [
        "node",
        "tsx",
        "src/liveReadonlyMatrix.ts",
        "--sweep-mode",
        "single-destination",
        "--source-chains",
        "all-supported",
        "--destination-chains",
        "all-supported",
        "--dry-run",
        "--risk-mode",
        "include-unknown",
        "--min-dust-usd",
        "0.05",
        "--max-dust-usd",
        "100",
        "--max-fees-usd",
        "1",
        "--max-slippage-percent",
        "3",
      ],
      {},
    )).toMatchObject({
      SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM: "true",
      SWEEP_DUST_SWEEP_MODE: "single-destination",
      SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS: "all-supported",
      SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAINS: "all-supported",
      SWEEP_DUST_LIVE_READONLY_DRY_RUN: "true",
      SWEEP_DUST_RISK_MODE: "include-unknown",
      SWEEP_DUST_LIVE_READONLY_MIN_DUST_USD: "0.05",
      SWEEP_DUST_LIVE_READONLY_MAX_DUST_USD: "100",
      SWEEP_DUST_LIVE_READONLY_MAX_FEE_PER_OPERATION_USD: "1",
      SWEEP_DUST_LIVE_READONLY_MAX_FEES_USD: "1",
      SWEEP_DUST_MAX_SLIPPAGE_PERCENT: "3",
    });
  });

  it("maps user-friendly live-readonly aliases into the same custom route env", () => {
    expect(liveReadonlyCliEnv(
      [
        "node",
        "tsx",
        "src/liveReadonlyMatrix.ts",
        "--sweep-mode",
        "single-destination",
        "--source-chains",
        "all-supported",
        "--destination-chain-id",
        "8453",
        "--destination-symbol",
        "ETH",
        "--max-fee-per-transaction-usd",
        "1",
        "--max-slippage",
        "10",
      ],
      {},
    )).toMatchObject({
      SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM: "true",
      SWEEP_DUST_SWEEP_MODE: "single-destination",
      SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS: "all-supported",
      SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAIN: "8453",
      SWEEP_DUST_LIVE_READONLY_DESTINATION_SYMBOL: "ETH",
      SWEEP_DUST_LIVE_READONLY_MAX_FEE_PER_OPERATION_USD: "1",
      SWEEP_DUST_LIVE_READONLY_MAX_FEES_USD: "1",
      SWEEP_DUST_MAX_SLIPPAGE_PERCENT: "10",
    });
  });

  it("keeps legacy live-readonly fee env compatible while preferring the per-operation name", async () => {
    const report = await runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_SWEEP_MODE: "single-destination",
        SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM: "true",
        SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS: "8453",
        SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAIN: "8453",
        SWEEP_DUST_LIVE_READONLY_DESTINATION_SYMBOL: "ETH",
        SWEEP_DUST_LIVE_READONLY_MAX_FEES_USD: "0.2",
        SWEEP_DUST_LIVE_READONLY_MAX_FEE_PER_OPERATION_USD: "0.7",
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: "READ_ACTIVE_AGENT_WALLET",
      },
      agentWallet: fakeQuoteOnlyAgentWallet(),
      scanner: new StaticDemoScanner(),
    });

    expect(report.ok).toBe(true);
    expect(report.scenarios[0]?.summary).toMatchObject({
      maxFeePerOperationUsd: "0.7",
    });
  });

  it("maps cleanup-over-profit live-readonly flag without enabling execute", () => {
    const env = liveReadonlyCliEnv(
      [
        "node",
        "tsx",
        "src/liveReadonlyMatrix.ts",
        "--sweep-mode",
        "per-chain-native",
        "--source-chains",
        "all-supported",
        "--allow-uneconomic-swaps",
      ],
      {},
    );

    expect(env).toMatchObject({
      SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM: "true",
      SWEEP_DUST_SWEEP_MODE: "per-chain-native",
      SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS: "all-supported",
      SWEEP_DUST_ALLOW_UNECONOMIC_SWAPS: "true",
    });
    expect(env).not.toHaveProperty("SWEEP_DUST_LIVE_EXECUTE_CONSENT");
  });

  it("maps custom-only as a real live-readonly CLI flag", () => {
    expect(liveReadonlyCliEnv(
      ["node", "tsx", "src/liveReadonlyMatrix.ts", "--custom-only"],
      {},
    )).toMatchObject({
      SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM: "true",
    });
  });

  it("rejects unknown, duplicate, and missing-value live-readonly flags before wallet access", () => {
    expect(() => liveReadonlyCliEnv(
      ["node", "tsx", "src/liveReadonlyMatrix.ts", "--destination-symbol", "ETH"],
      {},
    )).toThrow("--destination-symbol requires one --destination-chain");

    expect(() => liveReadonlyCliEnv(
      ["node", "tsx", "src/liveReadonlyMatrix.ts", "--destination-chain", "8453", "--destination-chain-id", "8453"],
      {},
    )).toThrow("Conflicting live-readonly CLI argument aliases");

    expect(() => liveReadonlyCliEnv(
      ["node", "tsx", "src/liveReadonlyMatrix.ts", "--source-chains", "base", "--source-chains", "linea"],
      {},
    )).toThrow("Duplicate live-readonly CLI argument");

    expect(() => liveReadonlyCliEnv(
      ["node", "tsx", "src/liveReadonlyMatrix.ts", "--source-chains"],
      {},
    )).toThrow("Missing live-readonly CLI argument value");

    expect(() => liveReadonlyCliEnv(
      ["node", "tsx", "src/liveReadonlyMatrix.ts", "--typo"],
      {},
    )).toThrow("Unknown live-readonly CLI argument");
    try {
      liveReadonlyCliEnv(["node", "tsx", "src/liveReadonlyMatrix.ts", "--secret-shaped-flag"], {});
      throw new Error("expected unknown argument failure");
    } catch (error) {
      expect(error).toMatchObject({
        code: "INVARIANT_FAILED",
        message: "Unknown live-readonly CLI argument",
        details: { argumentIndex: 3 },
      });
      expect(JSON.stringify(error)).not.toContain("--secret-shaped-flag");
    }
  });

  it("rejects mismatched destination symbol before wallet access", () => {
    expect(() => liveReadonlyCliEnv(
      [
        "node",
        "tsx",
        "src/liveReadonlyMatrix.ts",
        "--sweep-mode",
        "single-destination",
        "--source-chains",
        "all-supported",
        "--destination-chain-id",
        "8453",
        "--destination-symbol",
        "POL",
      ],
      {},
    )).toThrow("--destination-symbol must match the selected destination chain native token");
  });

  it("rejects duplicate live-readonly fee cap aliases before wallet access", () => {
    expect(() => liveReadonlyCliEnv(
      [
        "node",
        "tsx",
        "src/liveReadonlyMatrix.ts",
        "--max-fee-per-operation-usd",
        "1",
        "--max-fees-usd",
        "1",
      ],
      {},
    )).toThrow("Conflicting live-readonly CLI argument aliases");
  });

  it("rejects custom route flags without an explicit sweep mode", () => {
    expect(() => liveReadonlyCliEnv(
      [
        "node",
        "tsx",
        "src/liveReadonlyMatrix.ts",
        "--source-chains",
        "all-supported",
        "--destination-chain",
        "8453",
      ],
      {},
    )).toThrow("--sweep-mode is required for custom live-readonly routes");
  });

  it("maps per-chain-native CLI route without destination env", () => {
    expect(liveReadonlyCliEnv(
      [
        "node",
        "tsx",
        "src/liveReadonlyMatrix.ts",
        "--sweep-mode",
        "per-chain-native",
        "--source-chains",
        "8453",
        "--dry-run",
      ],
      {},
    )).toMatchObject({
      SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM: "true",
      SWEEP_DUST_SWEEP_MODE: "per-chain-native",
      SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS: "8453",
      SWEEP_DUST_LIVE_READONLY_DRY_RUN: "true",
    });
  });

  it("rejects max slippage above the supported range before wallet access", () => {
    expect(() => liveReadonlyCliEnv(
      ["node", "tsx", "src/liveReadonlyMatrix.ts", "--max-slippage-percent", "10.01"],
      {},
    )).toThrow("--max-slippage-percent must be a decimal from 0 to 10");
  });

  it("accepts the v3 ten percent max slippage cap before wallet access", () => {
    expect(liveReadonlyCliEnv(
      ["node", "tsx", "src/liveReadonlyMatrix.ts", "--max-slippage-percent", "10"],
      {},
    )).toMatchObject({
      SWEEP_DUST_MAX_SLIPPAGE_PERCENT: "10",
    });
  });

  it("binds one-run external token risk lookup consent without enabling execute", () => {
    const env = liveReadonlyCliEnv(
      [
        "node",
        "tsx",
        "src/liveReadonlyMatrix.ts",
        "--allow-external-token-risk-lookup",
      ],
      {},
    );

    expect(env).toMatchObject({
      SWEEP_DUST_RISK_MODE: "include-unknown",
      SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT:
        "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
      SWEEP_DUST_ERC20_METADATA_AUTO: "true",
      SWEEP_DUST_ERC20_METADATA_EXTERNAL_LOOKUP_CONSENT:
        "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
    });
    expect(env.SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED).toBeUndefined();
    expect(env.SWEEP_DUST_LIVE_EXECUTE_CONSENT).toBeUndefined();
  });
  it("gives focused all-supported custom scans the full matrix timeout by default", () => {
    const env = liveReadonlyCliEnv(
      [
        "node",
        "tsx",
        "src/liveReadonlyMatrix.ts",
        "--sweep-mode",
        "single-destination",
        "--source-chains",
        "all-supported",
        "--destination-chains",
        "all-supported",
        "--dry-run",
      ],
      {},
    );

    expect(liveReadonlyAllSupportedScanTimeoutMs(env, 240_000)).toBe(240_000);
    expect(liveReadonlyAllSupportedScanTimeoutMs({}, 240_000)).toBe(240_000);
  });

  it("gives focused all-supported to single-destination custom scans the full matrix timeout by default", () => {
    const env = liveReadonlyCliEnv(
      [
        "node",
        "tsx",
        "src/liveReadonlyMatrix.ts",
        "--sweep-mode",
        "single-destination",
        "--source-chains",
        "all-supported",
        "--destination-chains",
        "8453",
        "--dry-run",
      ],
      {},
    );

    expect(liveReadonlyAllSupportedScanTimeoutMs(env, 240_000)).toBe(240_000);
  });

  it("gives focused all-supported custom scans a longer matrix timeout by default", () => {
    const env = liveReadonlyCliEnv(
      [
        "node",
        "tsx",
        "src/liveReadonlyMatrix.ts",
        "--sweep-mode",
        "single-destination",
        "--source-chains",
        "all-supported",
        "--destination-chain",
        "8453",
        "--dry-run",
      ],
      {},
    );

    expect(liveReadonlyMatrixTimeoutMs(env)).toBe(600_000);
    expect(liveReadonlyMatrixTimeoutMs({})).toBe(240_000);
  });

  it("maps explicit read-only timeout flags to bounded environment settings", () => {
    const env = liveReadonlyCliEnv(
      [
        "node",
        "tsx",
        "src/liveReadonlyMatrix.ts",
        "--max-duration-ms",
        "180000",
        "--all-supported-scan-timeout-ms",
        "120000",
        "--command-timeout-ms",
        "45000",
      ],
      {},
    );

    expect(env).toMatchObject({
      SWEEP_DUST_LIVE_READONLY_MATRIX_TIMEOUT_MS: "180000",
      SWEEP_DUST_LIVE_READONLY_ALL_SUPPORTED_SCAN_TIMEOUT_MS: "120000",
      SWEEP_DUST_LIVE_READONLY_COMMAND_TIMEOUT_MS: "45000",
    });
    expect(env.SWEEP_DUST_LIVE_EXECUTE_CONSENT).toBeUndefined();
    expect(liveReadonlyMatrixTimeoutMs(env)).toBe(180_000);
    expect(liveReadonlyAllSupportedScanTimeoutMs(env, 180_000)).toBe(120_000);
    expect(liveReadonlyCommandTimeoutMs(env)).toBe(45_000);
  });

  it("rejects invalid read-only timeout flags", () => {
    expect(() => liveReadonlyCliEnv(
      ["node", "tsx", "src/liveReadonlyMatrix.ts", "--max-duration-ms", "0"],
      {},
    )).toThrow(/--max-duration-ms must be a positive integer/);
    expect(() => liveReadonlyCliEnv(
      ["node", "tsx", "src/liveReadonlyMatrix.ts", "--all-supported-scan-timeout-ms", "1.5"],
      {},
    )).toThrow(/--all-supported-scan-timeout-ms must be a positive integer/);
    expect(() => liveReadonlyCliEnv(
      ["node", "tsx", "src/liveReadonlyMatrix.ts", "--command-timeout-ms", "abc"],
      {},
    )).toThrow(/--command-timeout-ms must be a positive integer/);
  });

  it("bounds read-only Agent Wallet retry delay env without throwing", () => {
    expect(liveReadonlyRetryDelayMs({})).toBe(5_000);
    expect(liveReadonlyRetryDelayMs({ SWEEP_DUST_AGENT_READ_ONLY_RETRY_DELAY_MS: "0" })).toBe(0);
    expect(liveReadonlyRetryDelayMs({ SWEEP_DUST_AGENT_READ_ONLY_RETRY_DELAY_MS: "250.9" })).toBe(250);
    expect(liveReadonlyRetryDelayMs({ SWEEP_DUST_AGENT_READ_ONLY_RETRY_DELAY_MS: "999999" })).toBe(30_000);
    expect(liveReadonlyRetryDelayMs({ SWEEP_DUST_AGENT_READ_ONLY_RETRY_DELAY_MS: "-1" })).toBe(5_000);
    expect(liveReadonlyRetryDelayMs({ SWEEP_DUST_AGENT_READ_ONLY_RETRY_DELAY_MS: "abc" })).toBe(5_000);
  });

  it("uses CLI scan concurrency before live-readonly env, generic env, and default", () => {
    expect(liveReadonlyAllSupportedScanConcurrency(
      ["node", "tsx", "src/liveReadonlyMatrix.ts", "--scan-concurrency", "1"],
      {
        SWEEP_DUST_LIVE_READONLY_ALL_SUPPORTED_SCAN_CONCURRENCY: "3",
        SWEEP_DUST_SCAN_CONCURRENCY: "2",
      },
    )).toBe(1);
  });

  it("falls back from live-readonly scan concurrency env to generic scan concurrency env then default", () => {
    expect(liveReadonlyAllSupportedScanConcurrency(
      ["node", "tsx", "src/liveReadonlyMatrix.ts"],
      {
        SWEEP_DUST_LIVE_READONLY_ALL_SUPPORTED_SCAN_CONCURRENCY: "3",
        SWEEP_DUST_SCAN_CONCURRENCY: "2",
      },
    )).toBe(3);
    expect(liveReadonlyAllSupportedScanConcurrency(
      ["node", "tsx", "src/liveReadonlyMatrix.ts"],
      { SWEEP_DUST_SCAN_CONCURRENCY: "2" },
    )).toBe(2);
    expect(liveReadonlyAllSupportedScanConcurrency(["node", "tsx", "src/liveReadonlyMatrix.ts"], {})).toBe(4);
  });

  it("caps all-supported scan concurrency at the reviewed upper bound", () => {
    expect(liveReadonlyAllSupportedScanConcurrency(
      ["node", "tsx", "src/liveReadonlyMatrix.ts", "--scan-concurrency", "99"],
      {
        SWEEP_DUST_LIVE_READONLY_ALL_SUPPORTED_SCAN_CONCURRENCY: "99",
        SWEEP_DUST_SCAN_CONCURRENCY: "99",
      },
    )).toBe(8);
  });

  it("applies CLI scan concurrency to the all-supported live-readonly JSON summary", async () => {
    const env = {
      SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
      SWEEP_DUST_LIVE_READONLY_ALL_SUPPORTED_SCAN_CONCURRENCY: "3",
      SWEEP_DUST_SCAN_CONCURRENCY: "2",
    };

    const report = await runLiveReadonlyMatrix({
      env,
      nowUnixSeconds: 1_000,
      maxDurationMs: 10_000,
      allSupportedScanConcurrency: liveReadonlyAllSupportedScanConcurrency(
        ["node", "tsx", "src/liveReadonlyMatrix.ts", "--scan-concurrency", "1"],
        env,
      ),
      scanner: new StaticDemoScanner(),
      agentWallet: fakeQuoteOnlyAgentWallet(),
    });

    expect(report.scenarios[0]).toMatchObject({
      id: "live-readonly-all-supported-chains-scan",
      summary: expect.objectContaining({
        execute: false,
        mode: "live-scan",
        scanConcurrency: 1,
      }),
    });
  });

  it("emits aggregate-only live-readonly progress events", async () => {
    const progressEvents: LiveReadonlyProgress[] = [];

    const report = await runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
      },
      nowUnixSeconds: 1_000,
      maxDurationMs: 10_000,
      allSupportedScanConcurrency: 1,
      scanner: new StaticDemoScanner(),
      agentWallet: fakeQuoteOnlyAgentWallet(),
      onProgress: (event) => progressEvents.push(event),
    });

    expect(report.ok).toBe(true);
    expect(progressEvents.length).toBeGreaterThan(0);
    for (const event of progressEvents) {
      expect(Object.keys(event).sort()).toEqual([
        "completedChainCount",
        "phase",
        "totalChainCount",
      ]);
      expect(event).toMatchObject({
        phase: "chain_complete",
        completedChainCount: expect.any(Number),
        totalChainCount: expect.any(Number),
      });
      expect(event.completedChainCount).toBeGreaterThanOrEqual(1);
      expect(event.completedChainCount).toBeLessThanOrEqual(event.totalChainCount);
    }

    const serialized = JSON.stringify(progressEvents);
    expect(serialized).not.toContain(testWalletAddress);
    expect(serialized).not.toContain("quote-secret");
    expect(serialized).not.toContain("previewHash");
    expect(serialized).not.toContain("tokenRegistryHash");
    expect(serialized).not.toContain("preview_");
    expect(serialized).not.toContain("0xdeadbeef");
  });

  it("uses bounded parallel all-supported scan concurrency when called without CLI wrapper", async () => {
    const report = await runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
      },
      nowUnixSeconds: 1_000,
      maxDurationMs: 10_000,
      scanner: new StaticDemoScanner(),
      agentWallet: fakeQuoteOnlyAgentWallet(),
    });

    expect(report.scenarios[0]).toMatchObject({
      id: "live-readonly-all-supported-chains-scan",
      summary: expect.objectContaining({
        execute: false,
        mode: "live-scan",
        scanConcurrency: 4,
      }),
    });
  });

  it("runs the goal all-supported to all-supported dry-run route without a Linea destination default", async () => {
    const env = {
      SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
      SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM: "true",
      SWEEP_DUST_SWEEP_MODE: "single-destination",
      SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS: "all-supported",
      SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAINS: "all-supported",
      SWEEP_DUST_LIVE_READONLY_DRY_RUN: "true",
    };

    const report = await runLiveReadonlyMatrix({
      env,
      nowUnixSeconds: 1_000,
      maxDurationMs: 10_000,
      allSupportedScanConcurrency: liveReadonlyAllSupportedScanConcurrency(
        ["node", "tsx", "src/liveReadonlyMatrix.ts", "--scan-concurrency", "1"],
        env,
      ),
      scanner: new StaticDemoScanner(),
      agentWallet: fakeQuoteOnlyAgentWallet(),
    });

    expect(report.scenarios).toHaveLength(1);
    expect(report.scenarios[0]).toMatchObject({
      id: "live-readonly-all-supported-chains-scan",
      status: "pass",
      summary: expect.objectContaining({
        execute: false,
        mode: "live-scan",
        scanConcurrency: 1,
        quoteMode: "not_requested",
        sweepMode: "per-chain-native",
        destinationChainIds: expect.arrayContaining([1, 137, 8453, 59144]),
        skippedDiagnosticCounts: expect.objectContaining({
          quote_not_requested: expect.any(Number),
        }),
        quoteUnavailableNextActions: expect.objectContaining({
          select_single_destination_chain_for_quotes: expect.any(Number),
        }),
      }),
    });
    expect(report.scenarios[0]?.summary).not.toHaveProperty("destinationChainId");
    expect(report.scenarios[0]?.summary).not.toHaveProperty("destinationSymbol");
    expect(report.scenarios[0]?.summary).not.toHaveProperty("skippedDiagnosticCounts.no_quote_unavailable");
  });

  it("treats a single --destination-chains value as inventory-only without destination token defaults", async () => {
    const env = {
      SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
      SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM: "true",
      SWEEP_DUST_SWEEP_MODE: "single-destination",
      SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS: "all-supported",
      SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAINS: "8453",
      SWEEP_DUST_LIVE_READONLY_DRY_RUN: "true",
    };

    const report = await runLiveReadonlyMatrix({
      env,
      nowUnixSeconds: 1_000,
      maxDurationMs: 30_000,
      allSupportedScanConcurrency: 1,
      scanner: new StaticDemoScanner(),
      agentWallet: fakeQuoteOnlyAgentWallet(),
    });

    expect(report.scenarios).toHaveLength(1);
    expect(report.scenarios[0]?.summary).toEqual(expect.objectContaining({
      execute: false,
      mode: "live-scan",
      destinationChainIds: [8453],
      quoteMode: "not_requested",
    }));
    expect(report.scenarios[0]?.summary).not.toHaveProperty("destinationChainId");
    expect(report.scenarios[0]?.summary).not.toHaveProperty("destinationSymbol");
    expect(report.scenarios[0]?.summary).not.toHaveProperty("previewHash");
  });

  it("runs a per-chain-native custom read-only route without destination defaults", async () => {
    const env = {
      SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
      SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM: "true",
      SWEEP_DUST_SWEEP_MODE: "per-chain-native",
      SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS: "8453",
      SWEEP_DUST_LIVE_READONLY_DRY_RUN: "true",
    };

    const report = await runLiveReadonlyMatrix({
      env,
      nowUnixSeconds: 1_000,
      maxDurationMs: 30_000,
      allSupportedScanConcurrency: 1,
      scanner: new StaticDemoScanner(),
      agentWallet: fakeQuoteOnlyAgentWallet(),
    });

    expect(report.scenarios).toHaveLength(1);
    expect(report.scenarios[0]?.summary).toEqual(expect.objectContaining({
      execute: false,
      mode: "quote",
      sweepMode: "per-chain-native",
      previewHash: expect.stringMatching(/^[a-f0-9]{64}$/),
    }));
    expect(report.scenarios[0]?.summary).not.toHaveProperty("destinationChainId");
    expect(report.scenarios[0]?.summary).not.toHaveProperty("destinationSymbol");
    expect(report.scenarios[0]?.summary).not.toHaveProperty("destinationChainIds");
  });

});

function fakeQuoteOnlyAgentWallet(address: HexAddress = testWalletAddress) {
  return {
    async walletAddress(): Promise<HexAddress> {
      return address;
    },
    async quoteSwap(input: unknown): Promise<AgentWalletQuote> {
      const request = input as {
        fromSymbol: string;
        toSymbol: string;
        fromChainId: number;
        toChainId: number;
        amount: string;
      };
      return {
        quoteId: "quote-secret",
        fromSymbol: request.fromSymbol,
        toSymbol: request.toSymbol,
        fromChainId: request.fromChainId,
        toChainId: request.toChainId,
        amount: request.amount,
        expectedOutputAmount: "0.001",
        estimatedFeesUsd: "0.01",
        raw: "quoteId: quote-secret\nrequiresApproval: false\n",
      };
    },
    async executeQuote(): Promise<never> {
      throw new Error("executeQuote must not be called by live-readonly matrix");
    },
  };
}
