import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  formatLiveReadonlyMatrixFatalError,
  liveReadonlyMatrixExitCode,
  liveReadonlyMatrixReportHasTimeout,
  runLiveReadonlyMatrix,
  summarizePreviewGasPayment,
  type LiveReadonlyProgress,
} from "../src/cli/liveReadonlyMatrix.js";
import { SUPPORTED_CHAIN_IDS } from "../src/config/supportedChains.js";
import { SUPPORTED_CHAINS } from "../src/config/chains.js";
import { StaticDemoScanner, type BalanceScanOptions } from "../src/scanner/scanner.js";
import type { AgentWalletQuote, HexAddress } from "../src/domain/types.js";
import { SweepDustError } from "../src/domain/errors.js";

const activeWalletConsent = "READ_ACTIVE_AGENT_WALLET";
const testWalletAddress = "0x19e7e376e7c213b7e7e7e46cc70a5dd086daff2a" as HexAddress;
const externalDiscoveryChainIds = SUPPORTED_CHAINS
  .filter((chain) => !chain.agentWalletBalanceDiscoverySafe)
  .map((chain) => chain.chainId);
const externalDiscoveryNativeSymbols = SUPPORTED_CHAINS
  .filter((chain) => externalDiscoveryChainIds.includes(chain.chainId))
  .map((chain) => chain.nativeTokenSymbol)
  .sort();

describe("runLiveReadonlyMatrix", () => {
  it("summarizes gas-payment modes without exposing fee-token or quote identifiers", () => {
    const summary = summarizePreviewGasPayment([
      {
        gasPayment: {
          mode: "gasless-relay",
          gasSponsored: true,
          gasIncluded: true,
          gasIncluded7702: true,
          sourceAssetHash: "a".repeat(64),
          feeUsdCoverage: "complete",
          totalSourceAmountRaw: "100",
          swapSourceAmountRaw: "95",
          serviceFeeUsd: "0.01",
          gaslessRelayFeeUsd: "0.02",
        },
      },
      {
        gasPayment: {
          mode: "native",
          gasSponsored: false,
          gasIncluded: false,
          gasIncluded7702: false,
          sourceAssetHash: "b".repeat(64),
          feeUsdCoverage: "network-fee-unpriced",
          totalSourceAmountRaw: "200",
          swapSourceAmountRaw: "200",
          serviceFeeUsd: "0.01",
          gaslessRelayFeeUsd: "0",
        },
      },
      {},
    ]);

    expect(summary).toEqual({
      gasPaymentModeCounts: {
        "gasless-relay": 1,
        native: 1,
      },
      feeUsdCoverageCounts: {
        complete: 1,
        "network-fee-unpriced": 1,
      },
      gasSponsoredStepCount: 1,
      gasPaymentUnavailableStepCount: 1,
    });
    expect(JSON.stringify(summary)).not.toContain("quote");
    expect(JSON.stringify(summary)).not.toContain("feeToken");
  });

  it("does not expose Linea or Base specific built-in scenario ids", async () => {
    const report = await runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
      },
      nowUnixSeconds: 1_000,
      maxDurationMs: 10_000,
      scanner: new StaticDemoScanner(),
      agentWallet: fakeQuoteOnlyAgentWallet(),
    });

    expect(report.scenarios.map((scenario) => scenario.id)).not.toEqual(expect.arrayContaining([
      expect.stringMatching(/linea|base/i),
    ]));
  });
  it("fails closed before scanning when active Agent Wallet read-only consent is absent", async () => {
    const previousCwd = process.cwd();
    const dir = mkdtempSync(join(tmpdir(), "sweep-live-matrix-missing-wallet-"));
    const wallet = fakeQuoteOnlyAgentWallet();

    try {
      process.chdir(dir);
      await expect(runLiveReadonlyMatrix({
        env: {},
        nowUnixSeconds: 1_000,
        scanner: new StaticDemoScanner(),
        agentWallet: wallet,
        tokenRegistry: [],
        tokenRegistryHash: "test-registry-hash",
      })).rejects.toMatchObject({
        code: "INVARIANT_FAILED",
        message: "Live readonly requires SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT=READ_ACTIVE_AGENT_WALLET.",
      });
    } finally {
      process.chdir(previousCwd);
    }

    expect(wallet.quoteCalls).toHaveLength(0);
    expect(wallet.executeCalls).toBe(0);
  });

  it("allows an explicitly selected active Agent Wallet for read-only scanning without a private key", async () => {
    const wallet = fakeQuoteOnlyAgentWallet(testWalletAddress);
    const report = await runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: "READ_ACTIVE_AGENT_WALLET",
      },
      nowUnixSeconds: 1_000,
      scanner: new StaticDemoScanner(),
      agentWallet: wallet,
      tokenRegistry: [],
      tokenRegistryHash: "test-registry-hash",
    });

    expect(report.walletDiagnostics).toEqual({
      activeAgentWalletReadOnlyConsent: true,
    });
    expect(JSON.stringify(report)).not.toContain("0x19e7");
    expect(wallet.executeCalls).toBe(0);
  });

  it("does not accept a private key from dotenv in place of active-wallet consent", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-live-matrix-dotenv-wallet-"));
    writeFileSync(join(dir, ".env"), `SWEEP_DUST_TEST_WALLET_PRIVATE_KEY=0x${"1".repeat(64)}\n`, "utf8");
    const wallet = fakeQuoteOnlyAgentWallet(testWalletAddress);

    const previousCwd = process.cwd();
    process.chdir(dir);
    try {
      await expect(runLiveReadonlyMatrix({
        env: {},
        nowUnixSeconds: 1_000,
        scanner: new StaticDemoScanner(),
        agentWallet: wallet,
        tokenRegistry: [],
        tokenRegistryHash: "test-registry-hash",
      })).rejects.toMatchObject({
        code: "INVARIANT_FAILED",
        message: "Live readonly requires SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT=READ_ACTIVE_AGENT_WALLET.",
      });
      expect(wallet.executeCalls).toBe(0);
    } finally {
      process.chdir(previousCwd);
    }
  });

  it("allows the live-readonly max dust cap to be overridden for bounded registry previews", async () => {
    const scanner = new MaxDustTrackerScanner(new StaticDemoScanner());
    const wallet = fakeQuoteOnlyAgentWallet(testWalletAddress);

    await runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
        SWEEP_DUST_LIVE_READONLY_MAX_DUST_USD: "20",
      },
      nowUnixSeconds: 1_000,
      scanner,
      agentWallet: wallet,
      tokenRegistry: [],
      tokenRegistryHash: "test-registry-hash",
    });

    expect(new Set(scanner.maxDustUsdPerTokenValues)).toEqual(new Set(["20"]));
    expect(wallet.executeCalls).toBe(0);
  });

  it("adds a custom read-only route for any supported source and destination chains", async () => {
    const wallet = fakeQuoteOnlyAgentWallet(testWalletAddress);
    const report = await runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
        SWEEP_DUST_SWEEP_MODE: "single-destination",
        SWEEP_DUST_LIVE_READONLY_SCENARIO_ID: "live-readonly-custom-route",
        SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS: "base",
        SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAIN: "base",
        SWEEP_DUST_LIVE_READONLY_DESTINATION_SYMBOL: "ETH",
      },
      nowUnixSeconds: 1_000,
      scanner: new StaticDemoScanner(),
      agentWallet: wallet,
      tokenRegistry: [
        {
          chainId: 8453,
          token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          symbol: "USDC",
          decimals: 6,
          riskLevel: "safe",
          riskReasons: ["Curated test USDC"],
          executableByDefault: true,
        },
      ],
      tokenRegistryHash: "test-registry-hash",
    });

    expect(report.scenarios).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "live-readonly-custom-route",
        status: "pass",
        summary: expect.objectContaining({
          mode: "quote",
          execute: false,
          sourceChainIds: [8453],
          destinationChainId: 8453,
          destinationSymbol: "ETH",
          tokenSymbols: ["USDC"],
          executableStepCount: 1,
          dustExecutableStepCount: 1,
          gasPaymentModeCounts: {},
          feeUsdCoverageCounts: {},
          gasSponsoredStepCount: 0,
          gasPaymentUnavailableStepCount: 1,
          estimatedFeesUsd: "0.01",
          maxEstimatedFeePerOperationUsd: "0.01",
          maxFeePerOperationUsd: "1",
          slippagePercent: "0.5",
          maxSlippagePercent: "0.5",
          previewHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        }),
      }),
    ]));
    expect(wallet.executeCalls).toBe(0);
  });

  it("can run only the custom read-only route for focused adaptive validation", async () => {
    const wallet = fakeQuoteOnlyAgentWallet(testWalletAddress);
    const report = await runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
        SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM: "true",
        SWEEP_DUST_SWEEP_MODE: "single-destination",
        SWEEP_DUST_LIVE_READONLY_SCENARIO_ID: "live-readonly-custom-route",
        SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS: "base",
        SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAIN: "base",
        SWEEP_DUST_LIVE_READONLY_DESTINATION_SYMBOL: "ETH",
      },
      nowUnixSeconds: 1_000,
      scanner: new StaticDemoScanner(),
      agentWallet: wallet,
      tokenRegistry: [
        {
          chainId: 8453,
          token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          symbol: "USDC",
          decimals: 6,
          riskLevel: "safe",
          riskReasons: ["Curated test USDC"],
          executableByDefault: true,
        },
      ],
      tokenRegistryHash: "test-registry-hash",
    });

    expect(report.scenarios.map((scenario) => scenario.id)).toEqual(["live-readonly-custom-route"]);
    expect(report.scenarios[0]).toMatchObject({
      status: "pass",
      summary: expect.objectContaining({
        mode: "quote",
        execute: false,
        sourceChainIds: [8453],
        destinationChainId: 8453,
        executableStepCount: 1,
        previewHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
    });
    expect(wallet.executeCalls).toBe(0);
  });

  it("rejects custom read-only routes without explicit sweep mode before quoting", async () => {
    const wallet = fakeQuoteOnlyAgentWallet(testWalletAddress);

    await expect(runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
        SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM: "true",
        SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS: "base",
        SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAIN: "base",
        SWEEP_DUST_LIVE_READONLY_DESTINATION_SYMBOL: "ETH",
      },
      nowUnixSeconds: 1_000,
      scanner: new StaticDemoScanner(),
      agentWallet: wallet,
      tokenRegistry: [],
      tokenRegistryHash: "test-registry-hash",
    })).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      details: { env: "SWEEP_DUST_SWEEP_MODE" },
    });
    expect(wallet.quoteCalls).toHaveLength(0);
    expect(wallet.executeCalls).toBe(0);
  });

  it("adds opt-in safe quote trace without exposing quote handles or raw diagnostics", async () => {
    const wallet = fakeQuoteOnlyAgentWallet(testWalletAddress);
    const report = await runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
        SWEEP_DUST_RISK_MODE: "safe-only",
        SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM: "true",
        SWEEP_DUST_SWEEP_MODE: "single-destination",
        SWEEP_DUST_LIVE_READONLY_QUOTE_TRACE: "SAFE",
        SWEEP_DUST_LIVE_READONLY_SCENARIO_ID: "safe-quote-trace",
        SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS: "base",
        SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAIN: "base",
        SWEEP_DUST_LIVE_READONLY_DESTINATION_SYMBOL: "ETH",
      },
      nowUnixSeconds: 1_000,
      scanner: new StaticDemoScanner(),
      agentWallet: wallet,
      tokenRegistry: [
        {
          chainId: 8453,
          token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          symbol: "USDC",
          decimals: 6,
          riskLevel: "safe",
          riskReasons: ["Curated test USDC"],
          executableByDefault: true,
        },
      ],
      tokenRegistryHash: "test-registry-hash",
    });

    expect(report.scenarios).toEqual([
      expect.objectContaining({
        id: "safe-quote-trace",
        status: "pass",
        summary: expect.objectContaining({
          safeQuoteTrace: {
            requestCount: 1,
            routeCounts: {
              "USDC:8453->ETH:8453": 1,
            },
            statusCounts: {
              success: 1,
            },
          },
        }),
      }),
    ]);
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain("quote-secret");
    expect(serialized).not.toContain("raw:");
    expect(serialized).not.toContain("quoteId");
    expect(serialized).not.toContain("fromAssetId");
    expect(serialized).not.toContain("toAssetId");
    expect(serialized).not.toContain("0x833589fcd6edb6e08f4c7c32d4f71b54bda02913");
    expect(wallet.executeCalls).toBe(0);
  });

  it("keeps opt-in safe quote trace when custom routes are split by source chain", async () => {
    const wallet = fakeQuoteOnlyAgentWallet(testWalletAddress);
    const report = await runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
        SWEEP_DUST_RISK_MODE: "safe-only",
        SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM: "true",
        SWEEP_DUST_SWEEP_MODE: "single-destination",
        SWEEP_DUST_LIVE_READONLY_QUOTE_TRACE: "SAFE",
        SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS: "base,linea",
        SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAIN: "base",
        SWEEP_DUST_LIVE_READONLY_DESTINATION_SYMBOL: "ETH",
      },
      nowUnixSeconds: 1_000,
      scanner: new StaticDemoScanner(),
      agentWallet: wallet,
      tokenRegistry: [
        {
          chainId: 8453,
          token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          symbol: "USDC",
          decimals: 6,
          riskLevel: "safe",
          riskReasons: ["Curated test USDC"],
          executableByDefault: true,
        },
      ],
      tokenRegistryHash: "test-registry-hash",
    });

    expect(report.scenarios).toEqual([
      expect.objectContaining({
        id: "live-readonly-custom-route",
        status: "pass",
        summary: expect.objectContaining({
          sourceChainIds: [8453, 59144],
          safeQuoteTrace: expect.objectContaining({
            requestCount: 3,
            routeCounts: expect.objectContaining({
              "ETH:59144->ETH:8453": 2,
              "USDC:8453->ETH:8453": 1,
            }),
            statusCounts: {
              success: 3,
            },
          }),
        }),
      }),
    ]);
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain("quote-secret");
    expect(serialized).not.toContain("raw:");
    expect(serialized).not.toContain("quoteId");
    expect(serialized).not.toContain("fromAssetId");
    expect(serialized).not.toContain("toAssetId");
    expect(serialized).not.toContain("0x833589fcd6edb6e08f4c7c32d4f71b54bda02913");
    expect(wallet.executeCalls).toBe(0);
  });

  it("keeps unknown tokens review-only without complete positive evidence", async () => {
    const wallet = fakeQuoteOnlyAgentWallet(testWalletAddress);
    const report = await runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
        SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM: "true",
        SWEEP_DUST_SWEEP_MODE: "single-destination",
        SWEEP_DUST_LIVE_READONLY_QUOTE_TRACE: "SAFE",
        SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS: "base,linea",
        SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAIN: "base",
        SWEEP_DUST_LIVE_READONLY_DESTINATION_SYMBOL: "ETH",
      },
      nowUnixSeconds: 1_000,
      scanner: new StaticDemoScanner(),
      agentWallet: wallet,
      tokenRegistry: [
        {
          chainId: 8453,
          token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          symbol: "USDC",
          decimals: 6,
          riskLevel: "safe",
          riskReasons: ["Curated test USDC"],
          executableByDefault: true,
        },
      ],
      tokenRegistryHash: "test-registry-hash",
    });

    expect(report.scenarios).toEqual([
      expect.objectContaining({
        id: "live-readonly-custom-route",
        status: "pass",
        summary: expect.objectContaining({
          safeQuoteTrace: expect.objectContaining({
            requestCount: 3,
            routeCounts: expect.objectContaining({
              "USDC:8453->ETH:8453": 1,
              "ETH:59144->ETH:8453": 2,
            }),
          }),
          reviewCandidates: {
            count: 1,
            chainCounts: { "59144": 1 },
            symbolCounts: { LINEA: 1 },
          },
        }),
      }),
    ]);
    expect(wallet.executeCalls).toBe(0);
  });

  it("lets explicit cleanup-over-profit live preview admit zero-net dust without execute", async () => {
    const wallet = fakeQuoteOnlyAgentWallet(testWalletAddress, "2");
    const report = await runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
        SWEEP_DUST_ALLOW_UNECONOMIC_SWAPS: "true",
        SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM: "true",
        SWEEP_DUST_SWEEP_MODE: "single-destination",
        SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS: "base",
        SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAIN: "base",
        SWEEP_DUST_LIVE_READONLY_DESTINATION_SYMBOL: "ETH",
        SWEEP_DUST_LIVE_READONLY_MAX_FEES_USD: "3",
      },
      nowUnixSeconds: 1_000,
      scanner: new StaticDemoScanner(),
      agentWallet: wallet,
      tokenRegistry: [
        {
          chainId: 8453,
          token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          symbol: "USDC",
          decimals: 6,
          riskLevel: "safe",
          riskReasons: ["Curated test USDC"],
          executableByDefault: true,
        },
      ],
      tokenRegistryHash: "test-registry-hash",
    });

    expect(report.scenarios).toEqual([
      expect.objectContaining({
        id: "live-readonly-custom-route",
        status: "pass",
        summary: expect.objectContaining({
          execute: false,
          executableStepCount: 1,
          skippedDiagnosticCounts: {
            unsupported_destination_native: 1,
          },
          maxFeePerOperationUsd: "3",
        }),
      }),
    ]);
    expect(JSON.stringify(report)).not.toContain("not_profitable");
    expect(wallet.executeCalls).toBe(0);
  });

  it("marks returned quotes that fail binding validation as failed in safe quote trace", async () => {
    const wallet = fakeIdentityDriftQuoteAgentWallet(testWalletAddress);
    const report = await runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
        SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM: "true",
        SWEEP_DUST_SWEEP_MODE: "per-chain-native",
        SWEEP_DUST_LIVE_READONLY_QUOTE_TRACE: "SAFE",
        SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS: "base",
      },
      nowUnixSeconds: 1_000,
      scanner: new StaticDemoScanner(),
      agentWallet: wallet,
      tokenRegistry: [
        {
          chainId: 8453,
          token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          symbol: "USDC",
          decimals: 6,
          riskLevel: "safe",
          riskReasons: ["Curated test USDC"],
          executableByDefault: true,
        },
      ],
      tokenRegistryHash: "test-registry-hash",
    });

    expect(report.scenarios).toEqual([
      expect.objectContaining({
        id: "live-readonly-custom-route",
        status: "pass",
        summary: expect.objectContaining({
          executableStepCount: 0,
          skippedDiagnosticCounts: {
            no_quote_agent_wallet_output_validation_failed: 1,
          },
          safeQuoteTrace: {
            requestCount: 1,
            routeCounts: {
              "USDC:8453->ETH:8453": 1,
            },
            statusCounts: {
              failed: 1,
            },
            failureCounts: {
              agent_wallet_quote_output_validation_failed: 1,
            },
          },
        }),
      }),
    ]);
    expect(JSON.stringify(report)).not.toContain("quote-secret");
    expect(wallet.executeCalls).toBe(0);
  });

  it("reports critical MetaMask quote security warnings without exposing raw diagnostics", async () => {
    const wallet = fakeSecurityWarningQuoteAgentWallet(testWalletAddress);
    const report = await runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
        SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM: "true",
        SWEEP_DUST_SWEEP_MODE: "per-chain-native",
        SWEEP_DUST_LIVE_READONLY_QUOTE_TRACE: "SAFE",
        SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS: "base",
      },
      nowUnixSeconds: 1_000,
      scanner: new StaticDemoScanner(),
      agentWallet: wallet,
      tokenRegistry: [
        {
          chainId: 8453,
          token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          symbol: "USDC",
          decimals: 6,
          riskLevel: "safe",
          riskReasons: ["Curated test USDC"],
          executableByDefault: true,
        },
      ],
      tokenRegistryHash: "test-registry-hash",
    });

    expect(report.scenarios).toEqual([
      expect.objectContaining({
        id: "live-readonly-custom-route",
        status: "pass",
        summary: expect.objectContaining({
          executableStepCount: 0,
          skippedDiagnosticCounts: {
            no_quote_agent_wallet_security_warning: 1,
          },
          safeQuoteTrace: {
            requestCount: 1,
            routeCounts: {
              "USDC:8453->ETH:8453": 1,
            },
            statusCounts: {
              failed: 1,
            },
            failureCounts: {
              agent_wallet_quote_security_warning: 1,
            },
          },
        }),
      }),
    ]);
    expect(JSON.stringify(report)).not.toContain("malicious-token");
    expect(JSON.stringify(report)).not.toContain("quote-secret");
    expect(wallet.executeCalls).toBe(0);
  });

  it("accepts every supported destination chain in custom-only read-only routes", async () => {
    for (const chain of SUPPORTED_CHAINS.filter((item) => item.executionSafe)) {
      const wallet = fakeQuoteOnlyAgentWallet(testWalletAddress);
      const report = await runLiveReadonlyMatrix({
        env: {
          SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
          SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM: "true",
        SWEEP_DUST_SWEEP_MODE: "single-destination",
          SWEEP_DUST_LIVE_READONLY_SCENARIO_ID: `custom-destination-${chain.chainId}`,
          SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS: "base",
          SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAIN: String(chain.chainId),
          SWEEP_DUST_LIVE_READONLY_DESTINATION_SYMBOL: chain.nativeTokenSymbol,
        },
        nowUnixSeconds: 1_000,
        scanner: new StaticDemoScanner(),
        agentWallet: wallet,
        tokenRegistry: [
          {
            chainId: 8453,
            token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
            symbol: "USDC",
            decimals: 6,
            riskLevel: "safe",
            riskReasons: ["Reviewed test USDC"],
            executableByDefault: true,
          },
        ],
        tokenRegistryHash: "test-registry-hash",
      });

      expect(report.scenarios).toEqual([
        expect.objectContaining({
          id: `custom-destination-${chain.chainId}`,
          status: "pass",
          summary: expect.objectContaining({
            mode: "quote",
            execute: false,
            sourceChainIds: [8453],
            destinationChainId: chain.chainId,
            destinationSymbol: chain.nativeTokenSymbol,
          }),
        }),
      ]);
      expect(wallet.executeCalls).toBe(0);
    }
  });

  it.each(SUPPORTED_CHAINS.flatMap((sourceChain) => SUPPORTED_CHAINS.map((destinationChain) => [sourceChain, destinationChain] as const)))(
    "accepts explicit source %s and destination %s in a read-only route",
    async (sourceChain, destinationChain) => {
      const wallet = fakeQuoteOnlyAgentWallet(testWalletAddress);
      const report = await runLiveReadonlyMatrix({
        env: {
          SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
          SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM: "true",
        SWEEP_DUST_SWEEP_MODE: "single-destination",
          SWEEP_DUST_LIVE_READONLY_SCENARIO_ID: `source-${sourceChain.chainId}-destination-${destinationChain.chainId}`,
          SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS: String(sourceChain.chainId),
          SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAIN: String(destinationChain.chainId),
          SWEEP_DUST_LIVE_READONLY_DESTINATION_SYMBOL: destinationChain.nativeTokenSymbol,
        },
        nowUnixSeconds: 1_000,
        scanner: new StaticDemoScanner(),
        agentWallet: wallet,
        tokenRegistry: [],
        tokenRegistryHash: "test-registry-hash",
      });

      expect(report.scenarios).toEqual([
        expect.objectContaining({
          id: `source-${sourceChain.chainId}-destination-${destinationChain.chainId}`,
          status: "pass",
          summary: expect.objectContaining({
            execute: false,
            sourceChainIds: [sourceChain.chainId],
            destinationChainId: destinationChain.chainId,
            destinationSymbol: destinationChain.nativeTokenSymbol,
          }),
        }),
      ]);
      expect(wallet.executeCalls).toBe(0);
    },
  );
  it("splits custom multi-source read-only routes into per-chain quote previews", async () => {
    const wallet = fakeQuoteOnlyAgentWallet(testWalletAddress);
    const staticScanner = new StaticDemoScanner();
    const seenChainSelections: number[][] = [];
    const scanner = {
      async scan(account: HexAddress, chainIds: number[], maxDustUsdPerToken: string) {
        seenChainSelections.push(chainIds);
        return staticScanner.scan(account, chainIds, maxDustUsdPerToken);
      },
    };

    const report = await runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
        SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM: "true",
        SWEEP_DUST_SWEEP_MODE: "single-destination",
        SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS: "59144,42161",
        SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAIN: "8453",
        SWEEP_DUST_LIVE_READONLY_DESTINATION_SYMBOL: "ETH",
      },
      nowUnixSeconds: 1_000,
      scanner,
      agentWallet: wallet,
      tokenRegistry: [
        {
          chainId: 59144,
          token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
          symbol: "LINEA",
          decimals: 18,
          riskLevel: "safe",
          riskReasons: ["Curated test LINEA"],
          executableByDefault: true,
        },
        {
          chainId: 42161,
          token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
          symbol: "ARB",
          decimals: 18,
          riskLevel: "safe",
          riskReasons: ["Curated test ARB"],
          executableByDefault: true,
        },
      ],
      tokenRegistryHash: "test-registry-hash",
    });

    expect(seenChainSelections).toEqual([[59144], [42161]]);
    expect(report.scenarios).toEqual([
      expect.objectContaining({
        id: "live-readonly-custom-route",
        status: "pass",
        summary: expect.objectContaining({
          mode: "quote",
          execute: false,
          sourceChainIds: [59144, 42161],
          destinationChainId: 8453,
          tokenSymbols: ["ARB", "LINEA"],
          executableStepCount: 2,
          dustExecutableStepCount: 2,
          successfulChainCount: 2,
          failedChainCount: 0,
        }),
      }),
    ]);
    expect(wallet.executeCalls).toBe(0);
  });

  it("honors a live-readonly minimum dust USD threshold", async () => {
    const wallet = fakeQuoteOnlyAgentWallet(testWalletAddress);
    const staticScanner = new StaticDemoScanner();
    const scanner = {
      async scan(account: HexAddress, chainIds: number[], maxDustUsdPerToken: string) {
        const balances = await staticScanner.scan(account, chainIds, maxDustUsdPerToken);
        return balances.map((balance) => balance.symbol === "LINEA"
          ? { ...balance, usdValue: "0.10" }
          : balance);
      },
    };

    const report = await runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
        SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM: "true",
        SWEEP_DUST_SWEEP_MODE: "single-destination",
        SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS: "59144,42161",
        SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAIN: "8453",
        SWEEP_DUST_LIVE_READONLY_DESTINATION_SYMBOL: "ETH",
        SWEEP_DUST_LIVE_READONLY_MIN_DUST_USD: "0.2",
      },
      nowUnixSeconds: 1_000,
      scanner,
      agentWallet: wallet,
      tokenRegistry: [
        {
          chainId: 59144,
          token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
          symbol: "LINEA",
          decimals: 18,
          riskLevel: "safe",
          riskReasons: ["Curated test LINEA"],
          executableByDefault: true,
        },
        {
          chainId: 42161,
          token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
          symbol: "ARB",
          decimals: 18,
          riskLevel: "safe",
          riskReasons: ["Curated test ARB"],
          executableByDefault: true,
        },
      ],
      tokenRegistryHash: "test-registry-hash",
    });

    expect(report.scenarios).toEqual([
      expect.objectContaining({
        id: "live-readonly-custom-route",
        status: "pass",
        summary: expect.objectContaining({
          destinationChainId: 8453,
          tokenSymbols: ["ARB", "LINEA"],
          executableStepCount: 1,
          dustExecutableStepCount: 1,
          skippedDiagnosticCounts: { policy_dust_min: 1 },
        }),
      }),
    ]);
    expect(wallet.quoteCalls).toHaveLength(3);
    expect(wallet.quoteCalls).toEqual(expect.arrayContaining([
      expect.objectContaining({ fromSymbol: "ARB", toChainId: 8453 }),
      expect.objectContaining({ fromSymbol: "ARB", toChainId: 42161 }),
      expect.objectContaining({ fromSymbol: "ETH", fromChainId: 42161, toChainId: 8453 }),
    ]));
    expect(wallet.executeCalls).toBe(0);
  });
  it("honors live-readonly fee and native reserve caps for execute-like previews", async () => {
    const wallet = fakeQuoteOnlyAgentWallet(testWalletAddress);
    const report = await runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
        SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM: "true",
        SWEEP_DUST_SWEEP_MODE: "single-destination",
        SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS: "59144,42161",
        SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAIN: "8453",
        SWEEP_DUST_LIVE_READONLY_DESTINATION_SYMBOL: "ETH",
        SWEEP_DUST_LIVE_READONLY_MAX_TOTAL_USD: "0.5",
        SWEEP_DUST_LIVE_READONLY_MAX_FEES_USD: "1",
        SWEEP_DUST_LIVE_READONLY_NATIVE_GAS_RESERVE_USD: "1",
      },
      nowUnixSeconds: 1_000,
      scanner: new StaticDemoScanner(),
      agentWallet: wallet,
      tokenRegistry: [
        {
          chainId: 59144,
          token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
          symbol: "LINEA",
          decimals: 18,
          riskLevel: "safe",
          riskReasons: ["Curated test LINEA"],
          executableByDefault: true,
        },
        {
          chainId: 42161,
          token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
          symbol: "ARB",
          decimals: 18,
          riskLevel: "safe",
          riskReasons: ["Curated test ARB"],
          executableByDefault: true,
        },
      ],
      tokenRegistryHash: "test-registry-hash",
    });

    expect(report.scenarios).toEqual([
      expect.objectContaining({
        id: "live-readonly-custom-route",
        status: "pass",
        summary: expect.objectContaining({
          executableStepCount: 4,
          dustExecutableStepCount: 2,
          nativeBridgeStepCount: 2,
          skippedDiagnosticCounts: {},
        }),
      }),
    ]);
    expect(wallet.executeCalls).toBe(0);
  });

  it("does not apply the old hidden 20 USD aggregate cap in live-readonly defaults", async () => {
    const wallet = fakeQuoteOnlyAgentWallet(testWalletAddress);
    const scanner = new StaticDemoScanner();
    const originalScan = scanner.scan.bind(scanner);
    scanner.scan = async (account, chainIds, maxDustUsdPerToken) => {
      const balances = await originalScan(account, chainIds, maxDustUsdPerToken);
      return balances.map((balance) => balance.symbol === "ARB"
        ? { ...balance, usdValue: "21" }
        : balance);
    };

    const report = await runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
        SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM: "true",
        SWEEP_DUST_SWEEP_MODE: "single-destination",
        SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS: "42161",
        SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAIN: "8453",
        SWEEP_DUST_LIVE_READONLY_DESTINATION_SYMBOL: "ETH",
      },
      nowUnixSeconds: 1_000,
      scanner,
      agentWallet: wallet,
      tokenRegistry: [
        {
          chainId: 42161,
          token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
          symbol: "ARB",
          decimals: 18,
          riskLevel: "safe",
          riskReasons: ["Curated test ARB"],
          executableByDefault: true,
        },
      ],
      tokenRegistryHash: "test-registry-hash",
    });

    expect(report.scenarios).toEqual([
      expect.objectContaining({
        id: "live-readonly-custom-route",
        status: "pass",
        summary: expect.objectContaining({
          executableStepCount: 2,
          dustExecutableStepCount: 1,
          skippedDiagnosticCounts: {},
        }),
      }),
    ]);
    expect(wallet.executeCalls).toBe(0);
  });

  it("runs custom multi-source read-only chains sequentially", async () => {
    const wallet = fakeQuoteOnlyAgentWallet(testWalletAddress);
    const scanner = new ConcurrentScanTracker(new StaticDemoScanner());

    const report = await runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
        SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM: "true",
        SWEEP_DUST_SWEEP_MODE: "single-destination",
        SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS: "59144,42161,8453",
        SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAIN: "8453",
        SWEEP_DUST_LIVE_READONLY_DESTINATION_SYMBOL: "ETH",
        SWEEP_DUST_LIVE_READONLY_ALL_SUPPORTED_SCAN_CONCURRENCY: "3",
      },
      nowUnixSeconds: 1_000,
      scanner,
      agentWallet: wallet,
      tokenRegistry: [
        {
          chainId: 59144,
          token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
          symbol: "LINEA",
          decimals: 18,
          riskLevel: "safe",
          riskReasons: ["Curated test LINEA"],
          executableByDefault: true,
        },
        {
          chainId: 42161,
          token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
          symbol: "ARB",
          decimals: 18,
          riskLevel: "safe",
          riskReasons: ["Curated test ARB"],
          executableByDefault: true,
        },
        {
          chainId: 8453,
          token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          symbol: "USDC",
          decimals: 6,
          riskLevel: "safe",
          riskReasons: ["Curated test USDC"],
          executableByDefault: true,
        },
      ],
      tokenRegistryHash: "test-registry-hash",
    });

    expect(report.ok).toBe(true);
    expect(report.scenarios[0]).toMatchObject({
      status: "pass",
      summary: expect.objectContaining({
        successfulChainCount: 3,
        inventoryScanConcurrency: 1,
        scanConcurrency: 1,
        estimatedFeesUsd: "0.05",
        maxEstimatedFeePerOperationUsd: "0.01",
        maxFeePerOperationUsd: "1",
        slippagePercent: "0.5",
        maxSlippagePercent: "0.5",
      }),
    });
    expect(scanner.maxConcurrentScans).toBe(1);
    expect(wallet.executeCalls).toBe(0);
  });

  it("bounds multi-source inventory and read-only quote planning concurrency", async () => {
    const wallet = fakeQuoteOnlyAgentWallet(testWalletAddress);
    const scanner = new ConcurrentScanTracker(new StaticDemoScanner());
    const progress: LiveReadonlyProgress[] = [];

    const report = await runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
        SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM: "true",
        SWEEP_DUST_SWEEP_MODE: "single-destination",
        SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS: "59144,42161,8453",
        SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAIN: "8453",
        SWEEP_DUST_LIVE_READONLY_DESTINATION_SYMBOL: "ETH",
      },
      nowUnixSeconds: 1_000,
      allSupportedScanConcurrency: 3,
      scanner,
      agentWallet: wallet,
      onProgress: (event) => progress.push(event),
      tokenRegistry: [],
      tokenRegistryHash: "test-registry-hash",
    });

    expect(report.scenarios[0]).toMatchObject({
      status: "pass",
      summary: expect.objectContaining({
        inventoryScanConcurrency: 3,
        scanConcurrency: 3,
      }),
    });
    expect(scanner.maxConcurrentScans).toBe(3);
    expect(wallet.executeCalls).toBe(0);
    expect(progress).toEqual([
      { phase: "chain_complete", completedChainCount: 1, totalChainCount: 3 },
      { phase: "chain_complete", completedChainCount: 2, totalChainCount: 3 },
      { phase: "chain_complete", completedChainCount: 3, totalChainCount: 3 },
    ]);
    const serializedProgress = JSON.stringify(progress);
    expect(serializedProgress).not.toContain(testWalletAddress);
    expect(serializedProgress).not.toContain("quote-secret");
    expect(serializedProgress).not.toContain("0x833589fcd6edb6e08f4c7c32d4f71b54bda02913");
    expect(serializedProgress).not.toMatch(/quote|token|address|calldata|diagnostic/iu);
  });

  it("prefetches custom multi-source quotes through one bulk inventory read when available", async () => {
    const wallet = fakeQuoteOnlyAgentWallet(testWalletAddress);
    const delegate = new StaticDemoScanner();
    let inventoryCalls = 0;
    const scanner = {
      scan: delegate.scan.bind(delegate),
      scanNativeBalances: delegate.scanNativeBalances.bind(delegate),
      async scanInventory(
        account: HexAddress,
        chainIds: number[],
        nativeChainIds: number[],
        maxDustUsdPerToken: string,
        _options?: BalanceScanOptions,
      ) {
        inventoryCalls += 1;
        return {
          balances: await delegate.scan(account, chainIds, maxDustUsdPerToken),
          nativeBalances: await delegate.scanNativeBalances(account, nativeChainIds),
        };
      },
    };

    const report = await runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
        SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM: "true",
        SWEEP_DUST_SWEEP_MODE: "single-destination",
        SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS: "59144,42161,8453",
        SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAIN: "8453",
        SWEEP_DUST_LIVE_READONLY_DESTINATION_SYMBOL: "ETH",
      },
      nowUnixSeconds: 1_000,
      allSupportedScanConcurrency: 3,
      scanner,
      agentWallet: wallet,
      tokenRegistry: [],
      tokenRegistryHash: "test-registry-hash",
    });

    expect(report.scenarios[0]).toMatchObject({
      status: "pass",
      summary: expect.objectContaining({
        inventoryScanConcurrency: 1,
        scanConcurrency: 3,
      }),
    });
    expect(inventoryCalls).toBe(1);
    expect(wallet.executeCalls).toBe(0);
  });

  it("keeps native fee price evidence when prefetched split quote inventory is reused", async () => {
    const wallet = fakeNativeFeeQuoteAgentWallet(testWalletAddress);
    const scanner = new ConcurrentScanTracker(new StaticDemoScanner());

    const report = await runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
        SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM: "true",
        SWEEP_DUST_SWEEP_MODE: "per-chain-native",
        SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS: "59144,42161,8453",
      },
      nowUnixSeconds: 1_000,
      allSupportedScanConcurrency: 3,
      scanner,
      agentWallet: wallet,
      tokenRegistry: [
        {
          chainId: 59144,
          token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
          symbol: "LINEA",
          decimals: 18,
          riskLevel: "safe",
          riskReasons: ["Curated test LINEA"],
          executableByDefault: true,
        },
        {
          chainId: 42161,
          token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
          symbol: "ARB",
          decimals: 18,
          riskLevel: "safe",
          riskReasons: ["Curated test ARB"],
          executableByDefault: true,
        },
        {
          chainId: 8453,
          token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          symbol: "USDC",
          decimals: 6,
          riskLevel: "safe",
          riskReasons: ["Curated test USDC"],
          executableByDefault: true,
        },
      ],
      tokenRegistryHash: "test-registry-hash",
    });

    expect(report.scenarios[0]).toMatchObject({
      status: "pass",
      summary: expect.objectContaining({
        executableStepCount: 3,
        skippedDiagnosticCounts: {},
        estimatedFeesUsd: "0.63",
        maxEstimatedFeePerOperationUsd: "0.21",
      }),
    });
    expect(wallet.executeCalls).toBe(0);
  });

  it("keeps native fee price evidence for single-destination split quote inventory", async () => {
    const wallet = fakeNativeFeeQuoteAgentWallet(testWalletAddress);
    const scanner = new ConcurrentScanTracker(new StaticDemoScanner());

    const report = await runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
        SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM: "true",
        SWEEP_DUST_SWEEP_MODE: "single-destination",
        SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS: "59144,42161,8453",
        SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAIN: "8453",
        SWEEP_DUST_LIVE_READONLY_DESTINATION_SYMBOL: "ETH",
      },
      nowUnixSeconds: 1_000,
      allSupportedScanConcurrency: 3,
      scanner,
      agentWallet: wallet,
      tokenRegistry: [
        {
          chainId: 59144,
          token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
          symbol: "LINEA",
          decimals: 18,
          riskLevel: "safe",
          riskReasons: ["Curated test LINEA"],
          executableByDefault: true,
        },
        {
          chainId: 42161,
          token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
          symbol: "ARB",
          decimals: 18,
          riskLevel: "safe",
          riskReasons: ["Curated test ARB"],
          executableByDefault: true,
        },
        {
          chainId: 8453,
          token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          symbol: "USDC",
          decimals: 6,
          riskLevel: "safe",
          riskReasons: ["Curated test USDC"],
          executableByDefault: true,
        },
      ],
      tokenRegistryHash: "test-registry-hash",
    });

    expect(report.scenarios[0]).toMatchObject({
      status: "pass",
      summary: expect.objectContaining({
        executableStepCount: 5,
        dustExecutableStepCount: 3,
        nativeBridgeStepCount: 2,
        skippedDiagnosticCounts: {
          unsupported_destination_native: 1,
        },
        feeUsdCoverageCounts: {
          complete: 5,
        },
        estimatedFeesUsd: "1.05",
        maxEstimatedFeePerOperationUsd: "0.21",
      }),
    });
    expect(JSON.stringify(report.scenarios[0]?.summary)).not.toContain("local_quote_network_fee_unpriced");
    expect(wallet.executeCalls).toBe(0);
  });

  it("defaults the live-readonly dust cap to 100 USD", async () => {
    const scanner = new MaxDustTrackerScanner(new StaticDemoScanner());
    const wallet = fakeQuoteOnlyAgentWallet(testWalletAddress);

    await runLiveReadonlyMatrix({
      env: { SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent },
      nowUnixSeconds: 1_000,
      scanner,
      agentWallet: wallet,
      tokenRegistry: [],
      tokenRegistryHash: "test-registry-hash",
    });

    expect(new Set(scanner.maxDustUsdPerTokenValues)).toEqual(new Set(["100"]));
    expect(wallet.executeCalls).toBe(0);
  });

  it("preserves completed custom-route chain results when a later chain reaches the deadline", async () => {
    const wallet = fakeQuoteOnlyAgentWallet(testWalletAddress);
    const staticScanner = new StaticDemoScanner();
    const scanner = {
      async scan(account: HexAddress, chainIds: number[], maxDustUsdPerToken: string) {
        if (chainIds.includes(42161)) {
          return new Promise<never>(() => undefined);
        }
        return staticScanner.scan(account, chainIds, maxDustUsdPerToken);
      },
    };

    const report = await runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
        SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM: "true",
        SWEEP_DUST_SWEEP_MODE: "single-destination",
        SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS: "59144,42161",
        SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAIN: "8453",
        SWEEP_DUST_LIVE_READONLY_DESTINATION_SYMBOL: "ETH",
      },
      nowUnixSeconds: 1_000,
      maxDurationMs: 100,
      scanner,
      agentWallet: wallet,
      tokenRegistry: [
        {
          chainId: 59144,
          token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
          symbol: "LINEA",
          decimals: 18,
          riskLevel: "safe",
          riskReasons: ["Curated test LINEA"],
          executableByDefault: true,
        },
        {
          chainId: 42161,
          token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
          symbol: "ARB",
          decimals: 18,
          riskLevel: "safe",
          riskReasons: ["Curated test ARB"],
          executableByDefault: true,
        },
      ],
      tokenRegistryHash: "test-registry-hash",
    });

    expect(report.scenarios[0]).toMatchObject({
      status: "partial",
      summary: expect.objectContaining({
        mode: "quote",
        execute: false,
        tokenSymbols: ["LINEA"],
        balanceCount: 1,
        executableStepCount: 1,
        successfulChainCount: 1,
        failedChainCount: 0,
        timedOut: true,
        remainingChainCount: 1,
      }),
    });
    expect(wallet.executeCalls).toBe(0);
  });

  it("fails closed before scanning when active Agent Wallet read-only consent is not exact", async () => {
    const wallet = fakeQuoteOnlyAgentWallet();

    await expect(runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: "read_active_agent_wallet",
      },
      nowUnixSeconds: 1_000,
      scanner: new StaticDemoScanner(),
      agentWallet: wallet,
      tokenRegistry: [
        {
          chainId: 59144,
          token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
          symbol: "LINEA",
          decimals: 18,
        },
      ],
      tokenRegistryHash: "test-registry-hash",
    })).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      message: "Live readonly requires SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT=READ_ACTIVE_AGENT_WALLET.",
    });

    expect(wallet.quoteCalls).toHaveLength(0);
    expect(wallet.executeCalls).toBe(0);
  });

  it("fails closed before scanning when the active Agent Wallet address cannot be verified", async () => {
    const wallet = {
      quoteCalls: [] as unknown[],
      executeCalls: 0,
      async walletAddress(): Promise<HexAddress> {
        throw new SweepDustError(
          "MetaMask Agent Wallet address unavailable",
          "AGENT_WALLET_UNAVAILABLE",
        );
      },
      async quoteSwap(): Promise<AgentWalletQuote> {
        throw new Error("quoteSwap should not run when wallet alignment is unavailable");
      },
    };

    await expect(runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
      },
      nowUnixSeconds: 1_000,
      scanner: new StaticDemoScanner(),
      agentWallet: wallet,
      tokenRegistry: [
        {
          chainId: 59144,
          token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
          symbol: "LINEA",
          decimals: 18,
        },
      ],
      tokenRegistryHash: "test-registry-hash",
    })).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      message: "Live readonly could not verify the active Agent Wallet selected for read-only scanning.",
    });

    expect(wallet.quoteCalls).toHaveLength(0);
    expect(wallet.executeCalls).toBe(0);
  });

  it("quotes the network matrix without exposing quote ids or executing swaps", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-live-matrix-"));
    const registryPath = join(dir, "tokens.json");
    mkdirSync(dir, { recursive: true });
    writeFileSync(registryPath, JSON.stringify([
      {
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        symbol: "LINEA",
        decimals: 18,
      },
      {
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        symbol: "ARB",
        decimals: 18,
      },
      {
        chainId: 8453,
        token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        symbol: "USDC",
        decimals: 6,
      },
      {
        chainId: 10,
        token: "0x0b2c639c533813f4aa9d7837caf62653d097ff85",
        symbol: "USDC",
        decimals: 6,
      },
      {
        chainId: 137,
        token: "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359",
        symbol: "USDC",
        decimals: 6,
      },
    ]), "utf8");
    const wallet = fakeQuoteOnlyAgentWallet("0x19e7e376e7c213b7e7e7e46cc70a5dd086daff2a");

    const report = await runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_TOKEN_REGISTRY_PATH: registryPath,
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
      },
      nowUnixSeconds: 1_000,
      scanner: new StaticDemoScanner(),
      agentWallet: wallet,
    });

    expect(report.ok).toBe(true);
    expect(report.generatedAtUnixSeconds).toBe(1_000);
    expect(report.walletDiagnostics).toEqual({
      activeAgentWalletReadOnlyConsent: true,
    });
    expect(JSON.stringify(report)).not.toContain("0x19e7");
    expect(wallet.quoteCalls).toHaveLength(0);
    expect(wallet.maxConcurrentQuoteCalls).toBe(0);
    expect(wallet.executeCalls).toBe(0);
    expect(report.scenarios).toEqual([
      expect.objectContaining({
        id: "live-readonly-all-supported-chains-scan",
        status: "pass",
        summary: expect.objectContaining({
          mode: "live-scan",
          execute: false,
          quoteMode: "not_requested",
          sweepMode: "per-chain-native",
          supportedChainCount: SUPPORTED_CHAIN_IDS.length,
          sourceChainIds: SUPPORTED_CHAIN_IDS,
          destinationChainIds: SUPPORTED_CHAIN_IDS,
          nativeBalanceCount: externalDiscoveryChainIds.length,
          nativeBalanceChainIds: externalDiscoveryChainIds,
          nativeSymbols: externalDiscoveryNativeSymbols,
          nativeFailedChainIds: [],
          executableStepCount: 0,
          dustExecutableStepCount: 0,
          gasTopUpStepCount: 0,
          nativeBridgeStepCount: 0,
        }),
      }),
    ]);    expect(report.scenarios[0]?.summary).not.toHaveProperty("destinationChainId");
    expect(report.scenarios[0]?.summary).not.toHaveProperty("destinationSymbol");
    expect(JSON.stringify(report)).not.toContain("quote-secret");
    expect(JSON.stringify(report)).not.toContain("raw:");
  });

  it("summarizes skipped route codes without exposing token addresses or reasons", async () => {
    const wallet = fakeQuoteOnlyAgentWallet();

    const report = await runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
        SWEEP_DUST_RISK_MODE: "safe-only",
        SWEEP_DUST_SWEEP_MODE: "single-destination",
        SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS: "8453",
        SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAIN: "8453",
        SWEEP_DUST_LIVE_READONLY_DESTINATION_SYMBOL: "ETH",
      },
      nowUnixSeconds: 1_000,
      scanner: new StaticDemoScanner(),
      agentWallet: wallet,
      tokenRegistry: [],
      tokenRegistryHash: "test-registry-hash",
    });

    expect(report.ok).toBe(true);
    expect(report.scenarios[0]).toMatchObject({
      id: "live-readonly-all-supported-chains-scan",
      status: "pass",
      summary: expect.objectContaining({
        skippedCount: 5,
        skippedCodeCounts: { risk: 5 },
        skippedReasonCounts: { "Risk level unknown is not executable by default": 5 },
        skippedDiagnosticCounts: { risk_not_executable: 5 },
        blockedGroups: [
          {
            diagnosticCode: "risk_not_executable",
            code: "risk",
            count: 5,
            nextAction: "review_token_registry_or_keep_blocked",
            symbolCounts: {
              ARB: 1,
              LINEA: 1,
              USDC: 3,
            },
            chainCounts: {
              "10": 1,
              "137": 1,
              "42161": 1,
              "8453": 1,
              "59144": 1,
            },
          },
        ],
        skippedSymbolCodeCounts: {
          ARB: { risk: 1 },
          LINEA: { risk: 1 },
          USDC: { risk: 3 },
        },
        skippedSymbolDiagnosticCounts: {
          ARB: { risk_not_executable: 1 },
          LINEA: { risk_not_executable: 1 },
          USDC: { risk_not_executable: 3 },
        },
        skippedSymbolReasonCounts: {
          ARB: { "Risk level unknown is not executable by default": 1 },
          LINEA: { "Risk level unknown is not executable by default": 1 },
          USDC: { "Risk level unknown is not executable by default": 3 },
        },
        skippedChainDiagnosticCounts: {
          "10": { risk_not_executable: 1 },
          "137": { risk_not_executable: 1 },
          "42161": { risk_not_executable: 1 },
          "8453": { risk_not_executable: 1 },
          "59144": { risk_not_executable: 1 },
        },
        skippedChainReasonCounts: {
          "10": { "Risk level unknown is not executable by default": 1 },
          "137": { "Risk level unknown is not executable by default": 1 },
          "42161": { "Risk level unknown is not executable by default": 1 },
          "8453": { "Risk level unknown is not executable by default": 1 },
          "59144": { "Risk level unknown is not executable by default": 1 },
        },
        reviewCandidates: {
          count: 5,
          symbolCounts: {
            ARB: 1,
            LINEA: 1,
            USDC: 3,
          },
          chainCounts: {
            "10": 1,
            "137": 1,
            "42161": 1,
            "8453": 1,
            "59144": 1,
          },
        },
      }),
    });
    expect(report.scenarios[1]).toMatchObject({
      id: "live-readonly-custom-route",
      status: "pass",
      summary: expect.objectContaining({
        skippedCount: 2,
        skippedCodeCounts: { risk: 1, unsupported: 1 },
        skippedReasonCounts: {
          "Destination-chain native balance is not swept": 1,
          "Risk level unknown is not executable by default": 1,
        },
        skippedDiagnosticCounts: {
          risk_not_executable: 1,
          unsupported_destination_native: 1,
        },
        blockedGroups: [
          {
            diagnosticCode: "risk_not_executable",
            code: "risk",
            count: 1,
            nextAction: "review_token_registry_or_keep_blocked",
            symbolCounts: { USDC: 1 },
            chainCounts: { "8453": 1 },
          },
          {
            diagnosticCode: "unsupported_destination_native",
            code: "unsupported",
            count: 1,
            nextAction: "leave_destination_native_balance",
            symbolCounts: { ETH: 1 },
            chainCounts: { "8453": 1 },
          },
        ],
        skippedSymbolCodeCounts: {
          ETH: { unsupported: 1 },
          USDC: { risk: 1 },
        },
        skippedSymbolDiagnosticCounts: {
          ETH: { unsupported_destination_native: 1 },
          USDC: { risk_not_executable: 1 },
        },
        skippedSymbolReasonCounts: {
          ETH: { "Destination-chain native balance is not swept": 1 },
          USDC: { "Risk level unknown is not executable by default": 1 },
        },
        skippedChainDiagnosticCounts: {
          "8453": {
            risk_not_executable: 1,
            unsupported_destination_native: 1,
          },
        },
        skippedChainReasonCounts: {
          "8453": {
            "Destination-chain native balance is not swept": 1,
            "Risk level unknown is not executable by default": 1,
          },
        },
        reviewCandidates: {
          count: 1,
          symbolCounts: {
            USDC: 1,
          },
          chainCounts: {
            "8453": 1,
          },
        },
      }),
    });
    expect(wallet.quoteCalls).toHaveLength(0);
    expect(JSON.stringify(report)).not.toContain("0x833589fcd6edb6e08f4c7c32d4f71b54bda02913");
    expect(JSON.stringify(report)).not.toContain("Token is not allowlisted");
  });

  it("writes opt-in private curation candidates without leaking addresses into the public report", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-live-curation-candidates-"));
    const outputPath = join(dir, "private-candidates.json");
    const wallet = fakeQuoteOnlyAgentWallet();
    const hardenedPaths: Array<{ path: string; kind: string }> = [];

    const report = await runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
        SWEEP_DUST_RISK_MODE: "safe-only",
      },
      nowUnixSeconds: 1_000,
      scanner: new StaticDemoScanner(),
      agentWallet: wallet,
      tokenRegistry: [],
      tokenRegistryHash: "test-registry-hash",
      privateCurationCandidatesPath: outputPath,
      privatePathHardener: (path, kind) => hardenedPaths.push({ path, kind }),
    });

    const artifact = JSON.parse(readFileSync(outputPath, "utf8")) as {
      ok: boolean;
      tokenRegistryHash: string;
      candidateCount: number;
      candidates: Array<Record<string, unknown>>;
    };
    expect(report.ok).toBe(true);
    expect(report).toMatchObject({
      privateCurationCandidates: {
        written: true,
        candidateCount: 5,
      },
    });
    expect(artifact).toMatchObject({
      ok: true,
      generatedAtUnixSeconds: 1_000,
      tokenRegistryHash: "test-registry-hash",
      candidateCount: 5,
    });
    expect(artifact.candidates).toHaveLength(5);
    expect(artifact.candidates).toEqual(expect.arrayContaining([
        {
          chainId: 10,
          token: "0x0b2c639c533813f4aa9d7837caf62653d097ff85",
          symbol: "USDC",
          decimals: 6,
          discoveredInScenarioIds: expect.arrayContaining(["live-readonly-all-supported-chains-scan"]),
        },
        {
          chainId: 42161,
          token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
          symbol: "ARB",
          decimals: 18,
          discoveredInScenarioIds: expect.arrayContaining(["live-readonly-all-supported-chains-scan"]),
        },
        {
          chainId: 59144,
          token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
          symbol: "LINEA",
          decimals: 18,
          discoveredInScenarioIds: expect.arrayContaining(["live-readonly-all-supported-chains-scan"]),
        },
    ]));
    expect(artifact.candidates[0]).not.toHaveProperty("humanAmount");
    expect(artifact.candidates[0]).not.toHaveProperty("usdValue");
    expect(JSON.stringify(report)).not.toContain("0x0b2c639c533813f4aa9d7837caf62653d097ff85");
    expect(JSON.stringify(report)).not.toContain(outputPath);
    expect(hardenedPaths).toEqual([{ path: outputPath, kind: "file" }]);
    expect(wallet.executeCalls).toBe(0);
  });

  it("removes a private curation artifact when ACL hardening cannot be verified", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-live-curation-acl-failure-"));
    const outputPath = join(dir, "private-candidates.json");

    await expect(runLiveReadonlyMatrix({
      env: { SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent },
      nowUnixSeconds: 1_000,
      scanner: new StaticDemoScanner(),
      agentWallet: fakeQuoteOnlyAgentWallet(),
      tokenRegistry: [],
      tokenRegistryHash: "test-registry-hash",
      privateCurationCandidatesPath: outputPath,
      privatePathHardener: () => {
        throw new Error("acl unavailable");
      },
    })).rejects.toThrow("acl unavailable");
    expect(existsSync(outputPath)).toBe(false);
  });

  it("summarizes no-quote diagnostics without exposing quote failure text", async () => {
    const wallet = fakeFailingQuoteAgentWallet(new Error("Unexpected MetaMask quote failure private key hunter2"));
    const scanner = {
      async scan(): Promise<Awaited<ReturnType<StaticDemoScanner["scan"]>>> {
        return [
          {
            chainId: 8453,
            token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
            symbol: "USDC",
            decimals: 6,
            balanceRaw: 1_250_000n,
            humanAmount: "1.25",
            usdValue: "1.25",
            isDust: true,
          },
        ];
      },
    };

    const report = await runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
        SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM: "true",
        SWEEP_DUST_SWEEP_MODE: "single-destination",
        SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS: "8453",
        SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAIN: "8453",
        SWEEP_DUST_LIVE_READONLY_DESTINATION_SYMBOL: "ETH",
      },
      nowUnixSeconds: 1_000,
      scanner,
      agentWallet: wallet,
      tokenRegistry: [
        {
          chainId: 8453,
          token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          symbol: "USDC",
          decimals: 6,
        },
      ],
      tokenRegistryHash: "test-registry-hash",
    });

    expect(report.ok).toBe(true);
    expect(report.scenarios[0]).toMatchObject({
      id: "live-readonly-custom-route",
      status: "pass",
      summary: expect.objectContaining({
        skippedCodeCounts: { no_quote: 1 },
        skippedDiagnosticCounts: { no_quote_agent_wallet_failed: 1 },
        skippedSymbolCodeCounts: { USDC: { no_quote: 1 } },
        skippedSymbolDiagnosticCounts: { USDC: { no_quote_agent_wallet_failed: 1 } },
        skippedChainDiagnosticCounts: { "8453": { no_quote_agent_wallet_failed: 1 } },
        quoteUnavailableNextActions: { inspect_agent_wallet_quote_surface: 1 },
      }),
    });
    expect(wallet.executeCalls).toBe(0);
    expect(JSON.stringify(report)).not.toContain("hunter2");
    expect(JSON.stringify(report)).not.toContain("private key");
    expect(JSON.stringify(report)).not.toContain("Unexpected MetaMask quote failure");
  });

  it("summarizes safe Agent Wallet parse-shape diagnostics without raw quote output", async () => {
    const wallet = fakeFailingQuoteAgentWallet(new SweepDustError(
      "MetaMask Agent Wallet all-quotes output is invalid",
      "AGENT_WALLET_PARSE_FAILED",
      {
        field: "quoteId",
        valueShape: {
          type: "object",
          keys: ["status", "quoteId", "calldata"],
        },
        rawQuoteOutput: "quote-secret private key hunter2",
      },
    ));
    const scanner = {
      async scan(): Promise<Awaited<ReturnType<StaticDemoScanner["scan"]>>> {
        return [
          {
            chainId: 8453,
            token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
            symbol: "USDC",
            decimals: 6,
            balanceRaw: 1_250_000n,
            humanAmount: "1.25",
            usdValue: "1.25",
            isDust: true,
          },
        ];
      },
    };

    const report = await runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
        SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM: "true",
        SWEEP_DUST_SWEEP_MODE: "per-chain-native",
        SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS: "8453",
      },
      nowUnixSeconds: 1_000,
      scanner,
      agentWallet: wallet,
      tokenRegistry: [
        {
          chainId: 8453,
          token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          symbol: "USDC",
          decimals: 6,
        },
      ],
      tokenRegistryHash: "test-registry-hash",
    });

    expect(report.scenarios[0]).toMatchObject({
      summary: expect.objectContaining({
        skippedDiagnosticCounts: { no_quote_agent_wallet_quote_handle_missing: 1 },
        blockedDiagnosticDetails: {
          agentWalletQuoteParseShape: {
            "unsafe-payload-key.object.keys.status_unsafe-payload-key": 1,
          },
        },
      }),
    });
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain("quoteId");
    expect(serialized).not.toContain("calldata");
    expect(serialized).not.toContain("quote-secret");
    expect(serialized).not.toContain("hunter2");
    expect(serialized).not.toContain("private key");
    expect(wallet.executeCalls).toBe(0);
  });

  it("summarizes quote-handle failures even when Agent Wallet parse shape is unavailable", async () => {
    const wallet = fakeFailingQuoteAgentWallet(new SweepDustError(
      "MetaMask Agent Wallet all-quotes output is invalid",
      "AGENT_WALLET_PARSE_FAILED",
      {
        field: "selectedQuote",
        rawQuoteOutput: "quote-secret private key hunter2",
      },
    ));
    const scanner = {
      async scan(): Promise<Awaited<ReturnType<StaticDemoScanner["scan"]>>> {
        return [
          {
            chainId: 8453,
            token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
            symbol: "USDC",
            decimals: 6,
            balanceRaw: 1_250_000n,
            humanAmount: "1.25",
            usdValue: "1.25",
            isDust: true,
          },
        ];
      },
    };

    const report = await runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
        SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM: "true",
        SWEEP_DUST_SWEEP_MODE: "per-chain-native",
        SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS: "8453",
      },
      nowUnixSeconds: 1_000,
      scanner,
      agentWallet: wallet,
      tokenRegistry: [
        {
          chainId: 8453,
          token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          symbol: "USDC",
          decimals: 6,
        },
      ],
      tokenRegistryHash: "test-registry-hash",
    });

    expect(report.scenarios[0]).toMatchObject({
      summary: expect.objectContaining({
        skippedDiagnosticCounts: { no_quote_agent_wallet_quote_handle_missing: 1 },
        blockedDiagnosticDetails: {
          agentWalletQuoteFailureShape: {
            quote_handle_missing_without_value_shape: 1,
          },
        },
      }),
    });
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain("quote-secret");
    expect(serialized).not.toContain("hunter2");
    expect(serialized).not.toContain("private key");
    expect(wallet.executeCalls).toBe(0);
  });

  it("summarizes Agent Wallet command failures with bounded public-code shape", async () => {
    const wallet = fakeFailingQuoteAgentWallet(new SweepDustError(
      "MetaMask Agent Wallet command failed",
      "AGENT_WALLET_COMMAND_FAILED",
      {
        exitCode: 1,
        stderr: "code: ROUTER_EMPTY\nmessage: quote-secret private key hunter2",
      },
    ));
    const scanner = {
      async scan(): Promise<Awaited<ReturnType<StaticDemoScanner["scan"]>>> {
        return [
          {
            chainId: 8453,
            token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
            symbol: "USDC",
            decimals: 6,
            balanceRaw: 1_250_000n,
            humanAmount: "1.25",
            usdValue: "1.25",
            isDust: true,
          },
        ];
      },
    };

    const report = await runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
        SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM: "true",
        SWEEP_DUST_SWEEP_MODE: "per-chain-native",
        SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS: "8453",
      },
      nowUnixSeconds: 1_000,
      scanner,
      agentWallet: wallet,
      tokenRegistry: [
        {
          chainId: 8453,
          token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          symbol: "USDC",
          decimals: 6,
        },
      ],
      tokenRegistryHash: "test-registry-hash",
    });

    expect(report.scenarios[0]).toMatchObject({
      summary: expect.objectContaining({
        skippedDiagnosticCounts: { no_quote_agent_wallet_command_failed: 1 },
        blockedDiagnosticDetails: {
          agentWalletQuoteCommandFailureShape: {
            "exit.positive.public_code.ROUTER_EMPTY": 1,
          },
        },
      }),
    });
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain("quote-secret");
    expect(serialized).not.toContain("hunter2");
    expect(serialized).not.toContain("private key");
    expect(wallet.executeCalls).toBe(0);
  });

  it("drops unreviewed safe-looking diagnostic detail buckets from read-only reports", async () => {
    const wallet = fakeFailingQuoteAgentWallet(new SweepDustError(
      "MetaMask Agent Wallet all-quotes output is invalid",
      "AGENT_WALLET_PARSE_FAILED",
      {
        field: "quote-secret",
        valueShape: {
          type: "object",
          keys: ["status"],
        },
        rawQuoteOutput: "quote-secret private key hunter2",
      },
    ));
    const scanner = {
      async scan(): Promise<Awaited<ReturnType<StaticDemoScanner["scan"]>>> {
        return [
          {
            chainId: 8453,
            token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
            symbol: "USDC",
            decimals: 6,
            balanceRaw: 1_250_000n,
            humanAmount: "1.25",
            usdValue: "1.25",
            isDust: true,
          },
        ];
      },
    };

    const report = await runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
        SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM: "true",
        SWEEP_DUST_SWEEP_MODE: "per-chain-native",
        SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS: "8453",
      },
      nowUnixSeconds: 1_000,
      scanner,
      agentWallet: wallet,
      tokenRegistry: [
        {
          chainId: 8453,
          token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          symbol: "USDC",
          decimals: 6,
        },
      ],
      tokenRegistryHash: "test-registry-hash",
    });

    expect(report.scenarios[0]?.summary).toMatchObject({
      skippedDiagnosticCounts: { no_quote_agent_wallet_output_validation_failed: 1 },
    });
    expect(report.scenarios[0]?.summary).not.toHaveProperty("blockedDiagnosticDetails");
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain("quote-secret");
    expect(serialized).not.toContain("hunter2");
    expect(serialized).not.toContain("private key");
    expect(wallet.executeCalls).toBe(0);
  });

  it("uses source-native retry actions for per-chain-native no-route quotes", async () => {
    const wallet = fakeFailingQuoteAgentWallet(new Error("route unsupported"));
    const scanner = {
      async scan(): Promise<Awaited<ReturnType<StaticDemoScanner["scan"]>>> {
        return [
          {
            chainId: 8453,
            token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
            symbol: "USDC",
            decimals: 6,
            balanceRaw: 1_250_000n,
            humanAmount: "1.25",
            usdValue: "1.25",
            isDust: true,
          },
        ];
      },
    };

    const report = await runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
        SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM: "true",
        SWEEP_DUST_SWEEP_MODE: "per-chain-native",
        SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS: "8453",
      },
      nowUnixSeconds: 1_000,
      scanner,
      agentWallet: wallet,
      tokenRegistry: [
        {
          chainId: 8453,
          token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          symbol: "USDC",
          decimals: 6,
        },
      ],
      tokenRegistryHash: "test-registry-hash",
    });

    expect(report.scenarios[0]).toMatchObject({
      summary: expect.objectContaining({
        sweepMode: "per-chain-native",
        skippedDiagnosticCounts: { no_quote_route_unsupported: 1 },
        quoteUnavailableNextActions: { retry_source_native_quote_or_leave_dust: 1 },
        blockedGroups: [
          expect.objectContaining({
            diagnosticCode: "no_quote_route_unsupported",
            nextAction: "retry_source_native_quote_or_leave_dust",
          }),
        ],
      }),
    });
    expect(report.scenarios[0]?.summary).not.toHaveProperty("destinationChainId");
    expect(report.scenarios[0]?.summary).not.toHaveProperty("destinationSymbol");
    expect(JSON.stringify(report)).not.toContain("choose_different_destination_or_leave_dust");
    expect(JSON.stringify(report)).not.toContain("choose_supported_destination_or_leave_dust");
    expect(wallet.executeCalls).toBe(0);
  });

  it("summarizes Agent Wallet quote command exceptions with a bounded next action", async () => {
    const wallet = fakeFailingQuoteAgentWallet(new SweepDustError("MetaMask Agent Wallet command failed", "AGENT_WALLET_COMMAND_FAILED", {
      stderr: "Unhandled exception: TypeError in quote command private key hunter2",
    }));
    const scanner = {
      async scan(): Promise<Awaited<ReturnType<StaticDemoScanner["scan"]>>> {
        return [
          {
            chainId: 8453,
            token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
            symbol: "USDC",
            decimals: 6,
            balanceRaw: 1_250_000n,
            humanAmount: "1.25",
            usdValue: "1.25",
            isDust: true,
          },
        ];
      },
    };

    const report = await runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
        SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM: "true",
        SWEEP_DUST_SWEEP_MODE: "single-destination",
        SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS: "8453",
        SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAIN: "8453",
        SWEEP_DUST_LIVE_READONLY_DESTINATION_SYMBOL: "ETH",
      },
      nowUnixSeconds: 1_000,
      scanner,
      agentWallet: wallet,
      tokenRegistry: [
        {
          chainId: 8453,
          token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          symbol: "USDC",
          decimals: 6,
        },
      ],
      tokenRegistryHash: "test-registry-hash",
    });

    expect(report.scenarios[0]).toMatchObject({
      summary: expect.objectContaining({
        skippedDiagnosticCounts: { no_quote_agent_wallet_command_exception: 1 },
        quoteUnavailableNextActions: { inspect_agent_wallet_quote_surface: 1 },
      }),
    });
    expect(JSON.stringify(report)).not.toContain("hunter2");
    expect(JSON.stringify(report)).not.toContain("private key");
  });
  it("degrades the all-supported live scan to partial when one chain balance read fails", async () => {
    const wallet = fakeQuoteOnlyAgentWallet();
    const scanner = new FailingSingleChainScanner(new StaticDemoScanner(), 56);

    const report = await runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
      },
      nowUnixSeconds: 1_000,
      scanner,
      agentWallet: wallet,
      tokenRegistry: [
        {
          chainId: 59144,
          token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
          symbol: "LINEA",
          decimals: 18,
        },
      ],
      tokenRegistryHash: "test-registry-hash",
    });

    expect(report.ok).toBe(true);
    expect(report.scenarios[0]).toMatchObject({
      id: "live-readonly-all-supported-chains-scan",
      status: "partial",
      summary: {
        mode: "live-scan",
        execute: false,
        inventoryPrefetchMode: "per-chain-fallback",
        supportedChainCount: SUPPORTED_CHAIN_IDS.length,
        successfulChainCount: SUPPORTED_CHAIN_IDS.length - 1,
        failedChainCount: 1,
        failedChainIds: [56],
      },
    });
    expect(JSON.stringify(report.scenarios[0])).not.toContain("private key");
  });

  it("redacts fatal live readonly errors before CLI output", () => {
    const output = formatLiveReadonlyMatrixFatalError(
      new Error("stdout quoteId: quote-secret private key hunter2"),
    );

    expect(output).toEqual({
      ok: false,
      code: "LIVE_READONLY_MATRIX_FAILED",
      message: "Live readonly matrix scenario failed",
    });
    expect(JSON.stringify(output)).not.toContain("quote-secret");
    expect(JSON.stringify(output)).not.toContain("hunter2");
    expect(JSON.stringify(output)).not.toContain("private key");
  });

  it("redacts transaction hashes from fatal live readonly errors", () => {
    const output = formatLiveReadonlyMatrixFatalError(
      new Error("txHash: 0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"),
    );

    expect(output).toEqual({
      ok: false,
      code: "LIVE_READONLY_MATRIX_FAILED",
      message: "Live readonly matrix scenario failed",
    });
    expect(JSON.stringify(output)).not.toContain("0xaaaaaaaa");
  });

  it("redacts credential-shaped provider keys from fatal live readonly errors", () => {
    const output = formatLiveReadonlyMatrixFatalError(
      new Error(
        `provider failed with ${["s", "k", "_live_", "1234567890abcdef"].join("")}`,
      ),
    );

    expect(output).toEqual({
      ok: false,
      code: "LIVE_READONLY_MATRIX_FAILED",
      message: "Live readonly matrix scenario failed",
    });
    expect(JSON.stringify(output)).not.toContain("sk_live");
  });

  it("returns partial timed-out scenarios when the live readonly deadline is already exhausted", async () => {
    const wallet = fakeQuoteOnlyAgentWallet();

    const report = await runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
      },
      nowUnixSeconds: 1_000,
      maxDurationMs: 0,
      scanner: new StaticDemoScanner(),
      agentWallet: wallet,
      tokenRegistry: [
        {
          chainId: 59144,
          token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
          symbol: "LINEA",
          decimals: 18,
        },
      ],
      tokenRegistryHash: "test-registry-hash",
    });

    expect(report.ok).toBe(true);
    expect(wallet.quoteCalls).toHaveLength(0);
    expect(wallet.executeCalls).toBe(0);
    expect(report.scenarios).toHaveLength(1);
    expect(report.scenarios).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "live-readonly-all-supported-chains-scan",
        status: "partial",
        summary: expect.objectContaining({
          mode: "live-scan",
          execute: false,
          timedOut: true,
          reason: "live_readonly_deadline_exceeded",
        }),
      }),
    ]));
    expect(report.scenarios[0]?.summary).not.toHaveProperty("destinationChainId");
    expect(report.scenarios[0]?.summary).not.toHaveProperty("destinationSymbol");
    expect(JSON.stringify(report)).not.toContain("quote-secret");
  });

  it("returns partial when a live readonly scenario stalls past its deadline", async () => {
    const wallet = fakeQuoteOnlyAgentWallet();
    let deadlineSignal: AbortSignal | undefined;
    const stalled = await Promise.race([
      runLiveReadonlyMatrix({
        env: {
          SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
          SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM: "true",
        SWEEP_DUST_SWEEP_MODE: "single-destination",
          SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS: "8453",
          SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAIN: "8453",
          SWEEP_DUST_LIVE_READONLY_DESTINATION_SYMBOL: "ETH",
        },
        nowUnixSeconds: 1_000,
        maxDurationMs: 100,
        scanner: {
          async scan(
            _account: HexAddress,
            _chainIds: number[],
            _maxDustUsdPerToken: string,
            options?: BalanceScanOptions,
          ) {
            deadlineSignal = options?.signal;
            return new Promise(() => undefined);
          },
        },
        agentWallet: wallet,
        tokenRegistry: [
          {
            chainId: 8453,
            token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
            symbol: "USDC",
            decimals: 6,
          },
        ],
        tokenRegistryHash: "test-registry-hash",
      }),
      new Promise<"still-running">((resolve) => setTimeout(() => resolve("still-running"), 250)),
    ]);

    expect(stalled).not.toBe("still-running");
    if (stalled === "still-running") {
      throw new Error("live readonly matrix exceeded the test deadline");
    }
    expect(stalled).toMatchObject({
      ok: true,
      scenarios: [
        {
          id: "live-readonly-custom-route",
          status: "partial",
          summary: {
            mode: "quote",
            execute: false,
            timedOut: true,
            reason: "live_readonly_deadline_exceeded",
          },
        },
      ],
    });
    expect(wallet.executeCalls).toBe(0);
    expect(liveReadonlyMatrixReportHasTimeout(stalled)).toBe(true);
    expect(liveReadonlyMatrixExitCode(stalled)).toBe(1);
    expect(deadlineSignal?.aborted).toBe(true);
  });

  it("caps the all-supported scan separately so focused scenarios can still quote", async () => {
    const wallet = fakeQuoteOnlyAgentWallet();
    const input = {
      env: {
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
        SWEEP_DUST_SWEEP_MODE: "single-destination",
        SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS: "59144",
        SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAIN: "59144",
        SWEEP_DUST_LIVE_READONLY_DESTINATION_SYMBOL: "ETH",
      },
      nowUnixSeconds: 1_000,
      maxDurationMs: 10_000,
      allSupportedScanMaxDurationMs: 0,
      scanner: new StaticDemoScanner(),
      agentWallet: wallet,
      tokenRegistry: [
        {
          chainId: 59144,
          token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04" as HexAddress,
          symbol: "LINEA",
          decimals: 18,
        },
        {
          chainId: 42161,
          token: "0x912ce59144191c1204e64559fe8253a0e49e6548" as HexAddress,
          symbol: "ARB",
          decimals: 18,
        },
      ],
      tokenRegistryHash: "test-registry-hash",
    };

    const report = await runLiveReadonlyMatrix(input);

    expect(report.ok).toBe(true);
    expect(report.scenarios[0]).toMatchObject({
      id: "live-readonly-all-supported-chains-scan",
      status: "partial",
      summary: {
        mode: "live-scan",
        execute: false,
        timedOut: true,
        reason: "live_readonly_deadline_exceeded",
      },
    });
    expect(report.scenarios[1]).toMatchObject({
      id: "live-readonly-custom-route",
      status: "pass",
      summary: {
        mode: "quote",
        execute: false,
        tokenSymbols: ["LINEA"],
        executableStepCount: 1,
      },
    });
    expect(wallet.executeCalls).toBe(0);
    expect(report.scenarios[0]?.summary).not.toHaveProperty("destinationChainId");
    expect(report.scenarios[0]?.summary).not.toHaveProperty("destinationSymbol");
    expect(JSON.stringify(report)).not.toContain("quote-secret");
  });

  it("scans all-supported source chains through one multi-chain inventory request", async () => {
    const wallet = fakeQuoteOnlyAgentWallet();
    const scanner = new ConcurrentScanTracker(new StaticDemoScanner());

    const report = await runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
      },
      nowUnixSeconds: 1_000,
      maxDurationMs: 10_000,
      allSupportedScanConcurrency: 3,
      scanner,
      agentWallet: wallet,
      tokenRegistry: [
        {
          chainId: 59144,
          token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
          symbol: "LINEA",
          decimals: 18,
        },
      ],
      tokenRegistryHash: "test-registry-hash",
    });

    expect(report.ok).toBe(true);
    expect(report.scenarios[0]).toMatchObject({
      id: "live-readonly-all-supported-chains-scan",
      status: "pass",
      summary: {
        mode: "live-scan",
        execute: false,
        inventoryPrefetchMode: "multi-chain",
        scanConcurrency: 3,
        successfulChainCount: SUPPORTED_CHAIN_IDS.length,
        failedChainCount: 0,
      },
    });
    expect(scanner.maxConcurrentScans).toBe(1);
    expect(scanner.requestedChainIds).toEqual([SUPPORTED_CHAIN_IDS]);
    expect(scanner.maxConcurrentNativeScans).toBe(0);
    expect(wallet.executeCalls).toBe(0);
    expect(JSON.stringify(report)).not.toContain("0x19e7e376e7c213b7e7e7e46cc70a5dd086daff2a");
    expect(JSON.stringify(report)).not.toContain("111111111111");
  });

  it("defaults all-supported source scans to bounded parallel read-only concurrency", async () => {
    const wallet = fakeQuoteOnlyAgentWallet();
    const scanner = new ConcurrentScanTracker(new StaticDemoScanner());

    const report = await runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
        SWEEP_DUST_RISK_MODE: "safe-only",
      },
      nowUnixSeconds: 1_000,
      maxDurationMs: 60_000,
      scanner,
      agentWallet: wallet,
      tokenRegistry: [
        {
          chainId: 59144,
          token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
          symbol: "LINEA",
          decimals: 18,
        },
      ],
      tokenRegistryHash: "test-registry-hash",
    });

    expect(report.ok).toBe(true);
    expect(report.scenarios[0]).toMatchObject({
      id: "live-readonly-all-supported-chains-scan",
      status: "pass",
      summary: {
        mode: "live-scan",
        execute: false,
        inventoryPrefetchMode: "multi-chain",
        scanConcurrency: 4,
        successfulChainCount: SUPPORTED_CHAIN_IDS.length,
        failedChainCount: 0,
      },
    });
    expect(scanner.maxConcurrentScans).toBeLessThanOrEqual(1);
    expect(scanner.requestedChainIds).toEqual([SUPPORTED_CHAIN_IDS]);
    expect(scanner.maxConcurrentScans).toBeLessThanOrEqual(4);
    expect(wallet.executeCalls).toBe(0);
  });
  it("uses Agent Wallet token assets metadata in the all-supported live scan", async () => {
    const token = "0x00000000000000000000000000000000000000aa" as HexAddress;
    const requestedAssetIds: string[][] = [];
    const wallet = {
      quoteCalls: [] as unknown[],
      executeCalls: 0,
      async walletAddress(): Promise<HexAddress> {
        return testWalletAddress;
      },
      async walletBalance(): Promise<string> {
        return JSON.stringify({
          ok: true,
          data: {
            chains: SUPPORTED_CHAINS.map((chain) => ({
              chainId: chain.chainId,
              tokens: [
                {
                  symbol: chain.nativeTokenSymbol,
                  amount: "0",
                  usdValue: "0",
                  assetId: `eip155:${chain.chainId}/slip44:60`,
                  type: "native",
                },
                ...(chain.chainId === 8453
                  ? [{
                    token,
                    symbol: "DUST",
                    amount: "1.25",
                    usdValue: "0.42",
                    assetId: `eip155:8453/erc20:${token}`,
                    name: "Dust Token",
                    type: "erc20",
                  }]
                  : []),
              ],
            })),
          },
        });
      },
      async tokenAssets(assetIds: string[]): Promise<string> {
        requestedAssetIds.push(assetIds);
        return JSON.stringify({
          ok: true,
          data: {
            assets: [
              {
                assetId: assetIds[0],
                decimals: 6,
              },
            ],
          },
        });
      },
      async quoteSwap(input: unknown): Promise<AgentWalletQuote> {
        this.quoteCalls.push(input);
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
        this.executeCalls += 1;
        throw new Error("executeQuote must not be called by live-readonly matrix");
      },
    };

    const report = await runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
        SWEEP_DUST_RISK_MODE: "include-unknown",
      },
      nowUnixSeconds: 1_000,
      maxDurationMs: 10_000,
      allSupportedScanConcurrency: 1,
      agentWallet: wallet,
      tokenRegistry: [],
      tokenRegistryHash: "test-registry-hash",
    });

    expect(requestedAssetIds).toEqual([[`eip155:8453/erc20:${token}`]]);
    expect(report.scenarios[0]).toMatchObject({
      id: "live-readonly-all-supported-chains-scan",
      status: "pass",
      summary: expect.objectContaining({
        scanConcurrency: 1,
        executableStepCount: 0,
        skippedDiagnosticCounts: expect.objectContaining({
          balance_raw_unavailable: 1,
        }),
        rawBalanceUnavailableReasonCounts: {
          deferredUntilQuote: 1,
        },
        rawBalanceUnavailableNextActions: {
          select_token_and_run_quote_preview: 1,
        },
      }),
    });
    expect(wallet.executeCalls).toBe(0);
  }, 70_000);
  it("keeps unavailable Agent Wallet CLI failures actionable in scenario summaries", async () => {
    const report = await runLiveReadonlyMatrix({
      env: {
        SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT: activeWalletConsent,
      },
      nowUnixSeconds: 1_000,
      tokenRegistry: [
        {
          chainId: 59144,
          token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
          symbol: "LINEA",
          decimals: 18,
        },
      ],
      agentWallet: {
        async walletAddress(): Promise<HexAddress> {
          return testWalletAddress;
        },
        async walletBalance(): Promise<string> {
          throw new SweepDustError(
            "MetaMask Agent Wallet is unavailable",
            "AGENT_WALLET_UNAVAILABLE",
          );
        },
        async quoteSwap(): Promise<AgentWalletQuote> {
          throw new Error("quoteSwap should not run when balance reads are unavailable");
        },
      },
      scanner: {
        async scan() {
          throw new SweepDustError(
            "MetaMask Agent Wallet is unavailable",
            "AGENT_WALLET_UNAVAILABLE",
          );
        },
        async scanNativeBalances() {
          return [];
        },
      },
    });

    expect(report.ok).toBe(false);
    expect(report.scenarios[0]).toMatchObject({
      status: "fail",
      summary: {
        code: "AGENT_WALLET_UNAVAILABLE",
        message: "MetaMask Agent Wallet is unavailable",
      },
    });
  });
});

class FailingSingleChainScanner extends StaticDemoScanner {
  constructor(
    private readonly delegate: StaticDemoScanner,
    private readonly failingChainId: number,
  ) {
    super();
  }

  override async scan(
    account: HexAddress,
    chainIds: number[],
    maxDustUsdPerToken: string,
  ) {
    if (chainIds.includes(this.failingChainId)) {
      throw new SweepDustError(
        "MetaMask Agent Wallet command failed with private key shaped text",
        "AGENT_WALLET_COMMAND_FAILED",
      );
    }
    return this.delegate.scan(account, chainIds, maxDustUsdPerToken);
  }

  override async scanNativeBalances(account: HexAddress, chainIds: number[]) {
    if (chainIds.includes(this.failingChainId)) {
      throw new SweepDustError(
        "MetaMask Agent Wallet command failed with private key shaped text",
        "AGENT_WALLET_COMMAND_FAILED",
      );
    }
    return this.delegate.scanNativeBalances(account, chainIds);
  }
}

class MaxDustTrackerScanner extends StaticDemoScanner {
  maxDustUsdPerTokenValues: string[] = [];

  constructor(private readonly delegate: StaticDemoScanner) {
    super();
  }

  override async scan(
    account: HexAddress,
    chainIds: number[],
    maxDustUsdPerToken: string,
  ) {
    this.maxDustUsdPerTokenValues.push(maxDustUsdPerToken);
    return this.delegate.scan(account, chainIds, maxDustUsdPerToken);
  }

  override async scanNativeBalances(account: HexAddress, chainIds: number[]) {
    return this.delegate.scanNativeBalances(account, chainIds);
  }
}

class ConcurrentScanTracker extends StaticDemoScanner {
  activeScans = 0;
  maxConcurrentScans = 0;
  activeNativeScans = 0;
  maxConcurrentNativeScans = 0;
  requestedChainIds: number[][] = [];

  constructor(private readonly delegate: StaticDemoScanner) {
    super();
  }

  override async scan(
    account: HexAddress,
    chainIds: number[],
    maxDustUsdPerToken: string,
  ) {
    this.requestedChainIds.push([...chainIds]);
    this.activeScans += 1;
    this.maxConcurrentScans = Math.max(this.maxConcurrentScans, this.activeScans);
    await new Promise((resolve) => setTimeout(resolve, 0));
    try {
      return await this.delegate.scan(account, chainIds, maxDustUsdPerToken);
    } finally {
      this.activeScans -= 1;
    }
  }

  override async scanNativeBalances(account: HexAddress, chainIds: number[]) {
    this.activeNativeScans += 1;
    this.maxConcurrentNativeScans = Math.max(
      this.maxConcurrentNativeScans,
      this.activeNativeScans,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    try {
      return await this.delegate.scanNativeBalances(account, chainIds);
    } finally {
      this.activeNativeScans -= 1;
    }
  }
}

function fakeQuoteOnlyAgentWallet(address: HexAddress = testWalletAddress, estimatedFeesUsd = "0.01") {
  return {
    quoteCalls: [] as unknown[],
    activeQuoteCalls: 0,
    maxConcurrentQuoteCalls: 0,
    executeCalls: 0,
    async walletAddress(): Promise<HexAddress> {
      return address;
    },
    async quoteSwap(input: unknown): Promise<AgentWalletQuote> {
      this.quoteCalls.push(input);
      const request = input as {
        fromSymbol: string;
        toSymbol: string;
        fromChainId: number;
        toChainId: number;
        amount: string;
        slippagePercent: string;
      };
      this.activeQuoteCalls += 1;
      this.maxConcurrentQuoteCalls = Math.max(this.maxConcurrentQuoteCalls, this.activeQuoteCalls);
      await new Promise((resolve) => setTimeout(resolve, 0));
      this.activeQuoteCalls -= 1;
      return {
        quoteId: `quote-secret-${this.quoteCalls.length}`,
        fromSymbol: request.fromSymbol,
        toSymbol: request.toSymbol,
        fromChainId: request.fromChainId,
        toChainId: request.toChainId,
        amount: request.amount,
        expectedOutputAmount: "0.001",
        estimatedFeesUsd,
        raw: `quoteId: quote-secret\nraw: quote-secret\ndestAssetAmount: 1000\nminDestAssetAmount: 995\nusd: "${estimatedFeesUsd}"\nrequiresApproval: false\n`,
      };
    },
    async executeQuote(): Promise<never> {
      this.executeCalls += 1;
      throw new Error("executeQuote must not be called by live-readonly matrix");
    },
  };
}

function fakeFailingQuoteAgentWallet(error: Error, address: HexAddress = testWalletAddress) {
  return {
    quoteCalls: [] as unknown[],
    executeCalls: 0,
    async walletAddress(): Promise<HexAddress> {
      return address;
    },
    async quoteSwap(input: unknown): Promise<AgentWalletQuote> {
      this.quoteCalls.push(input);
      throw error;
    },
    async executeQuote(): Promise<never> {
      this.executeCalls += 1;
      throw new Error("executeQuote must not be called by live-readonly matrix");
    },
  };
}

function fakeNativeFeeQuoteAgentWallet(address: HexAddress = testWalletAddress) {
  const wallet = fakeQuoteOnlyAgentWallet(address);
  return {
    ...wallet,
    async quoteSwap(input: unknown): Promise<AgentWalletQuote> {
      wallet.quoteCalls.push(input);
      const request = input as {
        fromSymbol: string;
        toSymbol: string;
        fromAssetId: string;
        toAssetId: string;
        fromChainId: number;
        toChainId: number;
        amount: string;
        slippagePercent: string;
      };
      const srcDecimals = request.fromSymbol === "USDC" ? 6 : 18;
      const srcAddress = erc20AddressFromAssetId(request.fromAssetId);
      const srcAsset = {
        ...(srcAddress ? { address: srcAddress } : {}),
        assetId: request.fromAssetId,
        chainId: request.fromChainId,
        symbol: request.fromSymbol,
        decimals: srcDecimals,
      };
      const destAsset = {
        assetId: request.toAssetId,
        chainId: request.toChainId,
        symbol: request.toSymbol,
        decimals: 18,
      };
      const sourceAmountRaw = decimalToRawAmount(request.amount, srcDecimals);
      return {
        quoteId: `quote-secret-${wallet.quoteCalls.length}`,
        fromSymbol: request.fromSymbol,
        toSymbol: request.toSymbol,
        fromChainId: request.fromChainId,
        toChainId: request.toChainId,
        amount: request.amount,
        destAssetAmountRaw: "1000",
        minDestAssetAmountRaw: "995",
        estimatedFeesUsd: "0.01",
        slippagePercent: request.slippagePercent,
        selection: {
          mode: "all-quotes",
          candidateCount: 1,
          selectedIndex: 0,
          candidateSetHash: "a".repeat(64),
          selectedRouteHash: "b".repeat(64),
          appliedStrategy: ["cost", "speed"],
        },
        gasEconomics: {
          paymentMode: "native",
          gasSponsored: false,
          gasIncluded: false,
          gasIncluded7702: false,
          sourceAssetHash: agentWalletAssetHash(srcAsset),
          totalSourceAmountRaw: sourceAmountRaw,
          swapSourceAmountRaw: sourceAmountRaw,
          feeUsdCoverage: "network-fee-unpriced",
          serviceFeeUsd: "0.01",
          gaslessRelayFeeUsd: "0",
          networkFee: {
            amount: "0.0001",
            symbol: "ETH",
          },
        },
        raw: JSON.stringify({
          srcChainId: request.fromChainId,
          destChainId: request.toChainId,
          srcAssetAmount: sourceAmountRaw,
          destAssetAmount: "1000",
          minDestAssetAmount: "995",
          srcAsset,
          destAsset,
          feeData: { metabridge: { usd: "0.01" } },
          gasSponsored: false,
          gasIncluded: false,
          gasIncluded7702: false,
          networkFee: { amount: "0.0001", symbol: "ETH" },
          slippage: request.slippagePercent,
          requiresApproval: false,
        }),
      };
    },
  };
}

function fakeIdentityDriftQuoteAgentWallet(address: HexAddress = testWalletAddress) {
  const wallet = fakeQuoteOnlyAgentWallet(address);
  return {
    ...wallet,
    async quoteSwap(input: unknown): Promise<AgentWalletQuote> {
      wallet.quoteCalls.push(input);
      const request = input as {
        fromSymbol: string;
        toSymbol: string;
        fromAssetId: string;
        toAssetId: string;
        fromChainId: number;
        toChainId: number;
        amount: string;
        slippagePercent: string;
      };
      const sourceAsset = {
        address: "0x0000000000000000000000000000000000000001",
        assetId: "eip155:8453/erc20:0x0000000000000000000000000000000000000001",
        chainId: request.fromChainId,
        symbol: request.fromSymbol,
        decimals: 6,
      };
      const destAsset = {
        assetId: request.toAssetId,
        chainId: request.toChainId,
        symbol: request.toSymbol,
        decimals: 18,
      };
      const sourceAmountRaw = decimalToRawAmount(request.amount, 6);
      const sourceAssetHash = agentWalletAssetHash(sourceAsset);
      return {
        quoteId: `quote-secret-${wallet.quoteCalls.length}`,
        fromSymbol: request.fromSymbol,
        toSymbol: request.toSymbol,
        fromChainId: request.fromChainId,
        toChainId: request.toChainId,
        amount: request.amount,
        destAssetAmountRaw: "1000",
        minDestAssetAmountRaw: "995",
        estimatedFeesUsd: "0.01",
        slippagePercent: request.slippagePercent,
        selection: {
          mode: "all-quotes",
          candidateCount: 1,
          selectedIndex: 0,
          candidateSetHash: "a".repeat(64),
          selectedRouteHash: "b".repeat(64),
          appliedStrategy: [],
        },
        gasEconomics: {
          paymentMode: "native",
          gasSponsored: false,
          gasIncluded: false,
          gasIncluded7702: false,
          sourceAssetHash,
          totalSourceAmountRaw: sourceAmountRaw,
          swapSourceAmountRaw: sourceAmountRaw,
          feeUsdCoverage: "complete",
          serviceFeeUsd: "0.01",
          gaslessRelayFeeUsd: "0",
        },
        raw: JSON.stringify({
          srcChainId: request.fromChainId,
          destChainId: request.toChainId,
          srcAssetAmount: sourceAmountRaw,
          destAssetAmount: "1000",
          minDestAssetAmount: "995",
          srcAsset: sourceAsset,
          destAsset,
          feeData: { gas: { usd: "0.01" } },
          gasSponsored: false,
          gasIncluded: false,
          gasIncluded7702: false,
          slippage: request.slippagePercent,
          requiresApproval: false,
        }),
      };
    },
  };
}

function fakeSecurityWarningQuoteAgentWallet(address: HexAddress = testWalletAddress) {
  const wallet = fakeQuoteOnlyAgentWallet(address);
  return {
    ...wallet,
    async quoteSwap(input: unknown): Promise<AgentWalletQuote> {
      wallet.quoteCalls.push(input);
      const request = input as {
        fromSymbol: string;
        toSymbol: string;
        fromAssetId: string;
        toAssetId: string;
        fromChainId: number;
        toChainId: number;
        amount: string;
        slippagePercent: string;
      };
      const sourceAmountRaw = decimalToRawAmount(request.amount, 6);
      return {
        quoteId: `quote-secret-${wallet.quoteCalls.length}`,
        fromSymbol: request.fromSymbol,
        toSymbol: request.toSymbol,
        fromChainId: request.fromChainId,
        toChainId: request.toChainId,
        amount: request.amount,
        destAssetAmountRaw: "1000",
        minDestAssetAmountRaw: "995",
        estimatedFeesUsd: "0.01",
        raw: JSON.stringify({
          srcChainId: request.fromChainId,
          destChainId: request.toChainId,
          srcAssetAmount: sourceAmountRaw,
          destAssetAmount: "1000",
          minDestAssetAmount: "995",
          srcAsset: {
            assetId: request.fromAssetId,
            chainId: request.fromChainId,
            symbol: request.fromSymbol,
            decimals: 6,
          },
          destAsset: {
            assetId: request.toAssetId,
            chainId: request.toChainId,
            symbol: request.toSymbol,
            decimals: 18,
          },
          feeData: { gas: { usd: "0.01" } },
          securityWarnings: [{
            severity: "critical",
            code: "malicious-token",
          }],
        }),
      };
    },
  };
}

function erc20AddressFromAssetId(assetId: string): string | undefined {
  return /^eip155:\d+\/erc20:(0x[0-9a-f]{40})$/iu.exec(assetId)?.[1]?.toLowerCase();
}

function decimalToRawAmount(value: string, decimals: number): string {
  const [integer = "0", fraction = ""] = value.split(".", 2);
  return `${integer}${fraction.padEnd(decimals, "0")}`.replace(/^0+(?=\d)/u, "");
}

function agentWalletAssetHash(asset: {
  address?: string;
  assetId: string;
  chainId: number;
  decimals: number;
  symbol: string;
}): string {
  return createHash("sha256").update(canonicalJson({
    ...(asset.address ? { address: asset.address.toLowerCase() } : {}),
    assetId: asset.assetId.toLowerCase(),
    chainId: asset.chainId,
    decimals: asset.decimals,
    symbol: asset.symbol.toUpperCase(),
  })).digest("hex");
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalValue(value));
}

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalValue);
  }
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, canonicalValue(item)]),
    );
  }
  return value;
}
