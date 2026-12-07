import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import type { AgentWalletAdapter } from "../src/agentWallet/agentWalletAdapter.js";
import { SweepDustError } from "../src/domain/errors.js";
import type {
  AgentWalletPendingRequest,
  AgentWalletQuote,
  DustBalance,
  HexAddress,
  NativeBalance,
  SweepPlan,
  TokenMetadata,
} from "../src/domain/types.js";
import {
  internalExecutionPlanForResult,
  resolveUserAccount,
  runSweepPipeline,
  type SweepPipelineSettings,
  type SweepPreviewProgress,
} from "../src/service/sweepPipeline.js";
import { InMemorySweepJobStore } from "../src/jobs/sweepJobStore.js";
import type { BalanceScanner } from "../src/scanner/scanner.js";
import { previewHash } from "../src/security/previewIntent.js";
import { InMemoryStatusStore } from "../src/status/statusStore.js";
import { buildSweepPreview } from "../src/output/sweepPresenter.js";
import { SUPPORTED_CHAINS } from "../src/config/chains.js";

const userAccount = "0xee6168555e90c11d3db3033cfe31b8ed76b88354" as HexAddress;
const lineaToken = "0x1789e0043623282d5dcc7f213d703c6d8bafbb04" as HexAddress;
const secondLineaToken = "0x00000000000000000000000000000000000000b2" as HexAddress;
const polygonToken = "0x0000000000000000000000000000000000000137" as HexAddress;

function deterministicConcurrencyBarrier(expectedConcurrentCalls: number): () => Promise<void> {
  let entered = 0;
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  return async () => {
    entered += 1;
    if (entered === expectedConcurrentCalls) {
      release();
    }
    await released;
  };
}

describe("resolveUserAccount", () => {
  it("never lets the user-account env value replace an available Agent Wallet account", async () => {
    const activeAccount = "0x52908400098527886e0f7030069857d2e4169ee7" as HexAddress;
    const agentWallet = { walletAddress: vi.fn(async () => activeAccount) };

    await expect(resolveUserAccount({
      allowDemoAccount: false,
      agentWallet,
      env: { SWEEP_DUST_USER_ACCOUNT: userAccount },
    })).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      details: { check: "activeByokAddress" },
    });
    expect(agentWallet.walletAddress).toHaveBeenCalledTimes(1);
  });

  it("uses the active BYOK account and rejects an env assertion mismatch", async () => {
    const activeAccount = "0x52908400098527886e0f7030069857d2e4169ee7" as HexAddress;
    const agentWallet = { walletAddress: vi.fn(async () => activeAccount) };

    await expect(resolveUserAccount({
      allowDemoAccount: false,
      agentWallet,
      env: {
        SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
        SWEEP_DUST_USER_ACCOUNT: userAccount,
      },
    })).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      details: { check: "activeByokAddress" },
    });
    expect(agentWallet.walletAddress).toHaveBeenCalledTimes(1);
  });

  it("uses a matching active BYOK account instead of the address environment value", async () => {
    const activeAccount = "0x52908400098527886e0f7030069857d2e4169ee7" as HexAddress;

    await expect(resolveUserAccount({
      allowDemoAccount: false,
      agentWallet: { walletAddress: async () => activeAccount },
      env: {
        SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
        SWEEP_DUST_USER_ACCOUNT: activeAccount,
      },
    })).resolves.toBe(activeAccount);
  });

  it("does not let an empty preferred BYOK assertion hide a legacy address mismatch", async () => {
    const activeAccount = "0x52908400098527886e0f7030069857d2e4169ee7" as HexAddress;
    const agentWallet = { walletAddress: vi.fn(async () => activeAccount) };

    await expect(resolveUserAccount({
      allowDemoAccount: false,
      agentWallet,
      env: {
        SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
        SWEEP_DUST_EXPECTED_BYOK_ADDRESS: "  ",
        SWEEP_DUST_USER_ACCOUNT: userAccount,
      },
    })).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      details: { check: "activeByokAddress" },
    });
    expect(agentWallet.walletAddress).toHaveBeenCalledTimes(1);
  });
});

describe("runSweepPipeline", () => {
  it("rejects Preview request settings without explicit sweepMode", async () => {
    const { sweepMode: _sweepMode, ...settingsWithoutMode } = defaultSettings();

    await expect(runSweepPipeline({
      mode: "dry-run",
      allowDemoAccount: true,
      includeRaw: false,
      waitForMfa: false,
      settings: settingsWithoutMode as SweepPipelineSettings,
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      tokenRegistry: tokenRegistry(),
    })).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      details: { field: "sweepMode" },
    });
  });

  it("builds a dry-run preview without requiring Agent Wallet", async () => {
    const result = await runSweepPipeline({
      mode: "dry-run",
      allowDemoAccount: true,
      includeRaw: false,
      waitForMfa: false,
      settings: defaultSettings(),
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      tokenRegistry: tokenRegistry(),
    });

    expect(result).toMatchObject({
      mode: "dry-run",
      execute: false,
      preview: {
        userAccount: "0x0000000000000000000000000000000000000001",
        guardModePolicy: {
          recommendedOutflowLimitUsd: "23",
        },
      },
    });
    expect(result.plan.steps).toEqual([]);
  });


  it("passes redacted scanner inventory stats through preview results", async () => {
    const result = await runSweepPipeline({
      mode: "dry-run",
      allowDemoAccount: true,
      includeRaw: false,
      waitForMfa: false,
      settings: defaultSettings(),
      nowUnixSeconds: 1_000,
      scanner: {
        scan: async () => [lineaBalance()],
        inventoryStats: () => ({
          agentWalletInventoryCount: 4,
          agentWalletErc20Count: 3,
          agentWalletNativeCount: 1,
        }),
      },
      tokenRegistry: tokenRegistry(),
    });

    expect(result.inventoryStats).toEqual({
      agentWalletInventoryCount: 4,
      agentWalletErc20Count: 3,
      agentWalletNativeCount: 1,
    });
  });

  it("falls back to source-native consolidation when direct cross-chain token quotes are unavailable", async () => {
    const quoteRoutes: string[] = [];
    const settings = {
      ...defaultSettings(),
      sourceChainIds: [59144],
      destinationChainId: 8453,
      destinationSymbol: "ETH",
      minNetProfitUsd: "0",
    };
    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings,
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance({ usdValue: "3" })]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async (input): Promise<AgentWalletQuote> => {
          quoteRoutes.push(`${input.fromSymbol}:${input.fromChainId}->${input.toSymbol}:${input.toChainId}`);
          if (input.fromSymbol === "LINEA" && input.toChainId !== input.fromChainId) {
            throw new Error("no route");
          }
          const quoteId = `quote-${quoteRoutes.length}`;
          return {
            quoteId,
            fromSymbol: input.fromSymbol,
            toSymbol: input.toSymbol,
            fromChainId: input.fromChainId,
            toChainId: input.toChainId,
            amount: input.amount,
            raw: `quoteId: ${quoteId}
quote:
  destAssetAmount: "372106937124085"
  minDestAssetAmount: "370246402438464"
  feeData:
    metabridge:
      usd: "0.01"
`,
          };
        },
      }),
      tokenRegistry: tokenRegistry(),
    });
    const internalPlan = internalExecutionPlanForResult(result);

    expect(internalPlan.steps.map((step) => [step.type, "routeRole" in step ? step.routeRole : undefined])).toEqual([
      ["swap", "source_native_consolidation"],
      ["native_bridge", "source_native_consolidation"],
    ]);
    expect(internalPlan.skipped).toEqual([]);
    expect(result.preview.steps.map((step) => step.type)).toEqual(["swap", "native_bridge"]);
    expect(quoteRoutes).toEqual([
      "LINEA:59144->ETH:8453",
      "LINEA:59144->ETH:59144",
      "ETH:59144->ETH:8453",
    ]);
  });

  it("falls back to a cheaper source-native route when the direct quote exceeds the fee cap", async () => {
    const quoteRoutes: string[] = [];
    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        sourceChainIds: [59144],
        destinationChainId: 8453,
        destinationSymbol: "ETH",
        minNetProfitUsd: "0",
        maxGasAndFeesUsd: "0.5",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance({ usdValue: "3" })]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async (input): Promise<AgentWalletQuote> => {
          quoteRoutes.push(`${input.fromSymbol}:${input.fromChainId}->${input.toSymbol}:${input.toChainId}`);
          const direct = input.fromSymbol === "LINEA" && input.toChainId !== input.fromChainId;
          const quoteId = `quote-economic-${quoteRoutes.length}`;
          return {
            quoteId,
            fromSymbol: input.fromSymbol,
            toSymbol: input.toSymbol,
            fromChainId: input.fromChainId,
            toChainId: input.toChainId,
            amount: input.amount,
            raw: `quoteId: ${quoteId}
quote:
  destAssetAmount: "372106937124085"
  minDestAssetAmount: "370246402438464"
  feeData:
    metabridge:
      usd: "${direct ? "0.8" : "0.05"}"
`,
          };
        },
      }),
      tokenRegistry: tokenRegistry(),
    });
    const internalPlan = internalExecutionPlanForResult(result);

    expect(internalPlan.steps.map((step) => [step.type, "routeRole" in step ? step.routeRole : undefined])).toEqual([
      ["swap", "source_native_consolidation"],
      ["native_bridge", "source_native_consolidation"],
    ]);
    expect(internalPlan.skipped).toEqual([]);
    expect(internalPlan.expectedNetProfitUsd).toBe("2.9");
    expect(quoteRoutes).toEqual([
      "LINEA:59144->ETH:8453",
      "LINEA:59144->ETH:59144",
      "ETH:59144->ETH:8453",
    ]);
  });

  it("quotes same-chain single-destination dust as a local native swap without bridge fallback", async () => {
    const baseUsdcToken = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913" as HexAddress;
    const quoteRoutes: Array<{ fromSymbol: string; toSymbol: string; fromChainId: number; toChainId: number }> = [];

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        sourceChainIds: [8453],
        destinationChainId: 8453,
        destinationSymbol: "ETH",
        minNetProfitUsd: "0",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([{
        chainId: 8453,
        token: baseUsdcToken,
        symbol: "USDC",
        decimals: 6,
        balanceRaw: 1_000_000n,
        humanAmount: "1",
        usdValue: "1",
        isDust: true,
      }]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async (input): Promise<AgentWalletQuote> => {
          quoteRoutes.push({
            fromSymbol: input.fromSymbol,
            toSymbol: input.toSymbol,
            fromChainId: input.fromChainId,
            toChainId: input.toChainId,
          });
          return {
            quoteId: "quote-base-usdc-to-eth",
            fromSymbol: input.fromSymbol,
            toSymbol: input.toSymbol,
            fromChainId: input.fromChainId,
            toChainId: input.toChainId,
            amount: input.amount,
            raw: `quoteId: quote-base-usdc-to-eth
quote:
  destAssetAmount: "500000000000000"
  minDestAssetAmount: "495000000000000"
  feeData:
    metabridge:
      usd: "0.01"
  requiresApproval: true
`,
          };
        },
      }),
      tokenRegistry: tokenRegistry([tokenRegistryEntry({
        chainId: 8453,
        token: baseUsdcToken,
        symbol: "USDC",
        decimals: 6,
      })]),
    });
    const internalPlan = internalExecutionPlanForResult(result);

    expect(quoteRoutes).toEqual([{
      fromSymbol: "USDC",
      toSymbol: "ETH",
      fromChainId: 8453,
      toChainId: 8453,
    }]);
    expect(internalPlan.steps).toEqual([
      expect.objectContaining({
        type: "swap",
        chainId: 8453,
      }),
    ]);
    expect(internalPlan.steps).not.toContainEqual(expect.objectContaining({ type: "bridge" }));
    expect(internalPlan.steps).not.toContainEqual(expect.objectContaining({ type: "native_bridge" }));
    expect(internalPlan.sourceNativeFallbackDiagnostics).toBeUndefined();
  });

  it("builds single-destination Preview for every supported destination without hidden defaults", async () => {
    const quoteRequests: Array<{ fromChainId: number; toChainId: number; toSymbol: string }> = [];
    for (const destination of SUPPORTED_CHAINS) {
      quoteRequests.length = 0;
      const settings = {
        ...defaultSettings(),
        sourceChainIds: [59144],
        destinationChainId: destination.chainId,
        destinationSymbol: destination.nativeTokenSymbol,
        minNetProfitUsd: "0",
      };

      const result = await runSweepPipeline({
        mode: "quote",
        allowDemoAccount: false,
        includeRaw: false,
        waitForMfa: false,
        settings,
        nowUnixSeconds: 1_000,
        scanner: scanner([lineaBalance()]),
        agentWallet: fakeAgentWallet({
          quoteSwap: async (input): Promise<AgentWalletQuote> => {
            quoteRequests.push({
              fromChainId: input.fromChainId,
              toChainId: input.toChainId,
              toSymbol: input.toSymbol,
            });
            return {
              quoteId: `quote-${destination.chainId}`,
              fromSymbol: input.fromSymbol,
              toSymbol: input.toSymbol,
              fromChainId: input.fromChainId,
              toChainId: input.toChainId,
              amount: input.amount,
              raw: `quoteId: quote-${destination.chainId}
quote:
  destAssetAmount: "372106937124085"
  minDestAssetAmount: "370246402438464"
  feeData:
    metabridge:
      usd: "0.005510701965815235"
`,
            };
          },
        }),
        tokenRegistry: tokenRegistry(),
      });

      expect(result.preview.policyScope).toMatchObject({
        sweepMode: "single-destination",
        destinationChainId: destination.chainId,
        destinationSymbol: destination.nativeTokenSymbol,
      });
      expect(result.preview.destination).toEqual({
        chainId: destination.chainId,
        symbol: destination.nativeTokenSymbol,
      });
      expect(internalExecutionPlanForResult(result).policy).toMatchObject({
        sweepMode: "single-destination",
        destinationChainId: destination.chainId,
        destinationSymbol: destination.nativeTokenSymbol,
      });
      expect(quoteRequests).toContainEqual({
        fromChainId: 59144,
        toChainId: destination.chainId,
        toSymbol: destination.nativeTokenSymbol,
      });
    }
  });

  it("binds partial source-chain scan coverage into Preview and blocks reviewed execute", async () => {
    let executeQuoteCalls = 0;
    const agentWallet = {
      ...fakeAgentWallet(),
      executeQuote: async () => {
        executeQuoteCalls += 1;
        throw new Error("executeQuote must not be called");
      },
    };
    const partialScanner: BalanceScanner = {
      scan: async () => [lineaBalance()],
      scanCoverage: () => ({
        requestedChainIds: [59144, 42161],
        completedChainIds: [59144],
        failedChainIds: [42161],
        uncoveredChainIds: [],
        complete: false,
      }),
    };
    const partialSettings = {
      ...defaultSettings(),
      sourceChainIds: [59144, 42161],
      minNetProfitUsd: "0",
    };
    const quoteResult = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: partialSettings,
      nowUnixSeconds: 1_000,
      scanner: partialScanner,
      agentWallet,
      tokenRegistry: tokenRegistry(),
    });

    expect(quoteResult.preview.scanCoverage).toEqual({
      requestedChainIds: [59144, 42161],
      completedChainIds: [59144],
      failedChainIds: [42161],
      uncoveredChainIds: [],
      complete: false,
    });
    expect(quoteResult.scanCoverage).toEqual(quoteResult.preview.scanCoverage);

    await expect(runSweepPipeline({
      mode: "execute",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: partialSettings,
      nowUnixSeconds: 1_000,
      scanner: partialScanner,
      agentWallet,
      statusStore: new InMemoryStatusStore(),
      tokenRegistry: tokenRegistry(),
      reviewedPlan: internalExecutionPlanForResult(quoteResult),
      reviewedPreview: quoteResult.preview,
    })).rejects.toMatchObject({
      code: "PREVIEW_INTENT_INVALID",
      details: { check: "scan_coverage", failedChainCount: 1, uncoveredChainCount: 0 },
    });
    expect(executeQuoteCalls).toBe(0);
  });

  it("rejects destination symbols that do not match the destination chain native token", async () => {
    await expect(runSweepPipeline({
      mode: "dry-run",
      allowDemoAccount: true,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        destinationChainId: 137,
        destinationSymbol: "ETH",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      tokenRegistry: tokenRegistry(),
    })).rejects.toThrow(/destinationSymbol/);
  });

  it("uses Agent Wallet quote data for quote preview and redacts raw quote output", async () => {
    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: { ...defaultSettings(), minNetProfitUsd: "0" },
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      agentWallet: fakeAgentWallet(),
      tokenRegistry: tokenRegistry(),
    });

    expect(result.preview.steps).toEqual([
      expect.objectContaining({
        sellSymbol: "LINEA",
        buySymbol: "ETH",
        requiresApproval: true,
      }),
    ]);
    expect(JSON.stringify(result, bigintReplacer)).not.toContain("raw quote body");
    expect(JSON.stringify(result, bigintReplacer)).toContain("[redacted]");
    expect(internalExecutionPlanForResult(result).steps[0]?.quote.raw).toContain("raw quote body");
  });

  it("quotes per-chain-native routes to the source-chain native token without bridge steps", async () => {
    const quoteInputs: Array<Parameters<AgentWalletAdapter["quoteSwap"]>[0]> = [];
    const {
      destinationChainId: _destinationChainId,
      destinationSymbol: _destinationSymbol,
      ...perChainNativeSettings
    } = defaultSettings();
    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...perChainNativeSettings,
        sweepMode: "per-chain-native",
        sourceChainIds: [59144, 137],
        minNetProfitUsd: "0",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([
        lineaBalance(),
        lineaBalance({
          chainId: 137,
          token: polygonToken,
          symbol: "POLYDUST",
          usdValue: "0.42",
        }),
      ]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async (input): Promise<AgentWalletQuote> => {
          quoteInputs.push(input);
          return {
            quoteId: "quote-source-native",
            fromSymbol: input.fromSymbol,
            toSymbol: input.toSymbol,
            fromChainId: input.fromChainId,
            toChainId: input.toChainId,
            amount: input.amount,
            raw: `quote:
  destAssetAmount: "372106937124085"
  minDestAssetAmount: "370246402438464"
  feeData:
    metabridge:
      usd: "0.01"
`,
          };
        },
      }),
      tokenRegistry: tokenRegistry([
        tokenRegistryEntry({
          chainId: 137,
          token: polygonToken,
          symbol: "POLYDUST",
        }),
      ]),
    });

    expect(quoteInputs).toEqual([
      expect.objectContaining({
        fromChainId: 59144,
        toChainId: 59144,
        toSymbol: "ETH",
      }),
      expect.objectContaining({
        fromChainId: 137,
        toChainId: 137,
        toSymbol: "POL",
      }),
    ]);
    const internalPlan = internalExecutionPlanForResult(result);
    expect(internalPlan.policy.sweepMode).toBe("per-chain-native");
    expect(internalPlan.policy).not.toHaveProperty("destinationChainId");
    expect(internalPlan.policy).not.toHaveProperty("destinationAsset");
    expect(internalPlan.policy).not.toHaveProperty("destinationSymbol");
    expect(internalPlan.steps).toEqual([
      expect.objectContaining({
        type: "swap",
        chainId: 59144,
      }),
      expect.objectContaining({
        type: "swap",
        chainId: 137,
      }),
    ]);
    expect(internalPlan.steps.some((step) =>
      step.type === "bridge" || step.type === "native_bridge" || step.type === "gas_top_up"
    )).toBe(false);
    expect(result.preview.destination).toBeUndefined();
    expect(result.preview.policyScope).toMatchObject({
      sweepMode: "per-chain-native",
      sourceChainIds: [59144, 137],
      nativeGasFundingChainIds: [59144, 137],
    });
    expect(result.preview.policyScope).not.toHaveProperty("destinationChainId");
    expect(result.preview.policyScope).not.toHaveProperty("destinationSymbol");
  });

  it("defaults to four Agent Wallet quote workers and preserves a lower configured limit", async () => {
    const balances = Array.from({ length: 4 }, (_, index) => lineaBalance({
      token: `0x${(index + 1).toString(16).padStart(40, "0")}` as HexAddress,
      symbol: `QUOTE${index + 1}`,
    }));
    const registry = tokenRegistry(balances.map((balance) => tokenRegistryEntry({
      token: balance.token,
      symbol: balance.symbol,
    })));
    const runFixture = async (configuredConcurrency?: string) => {
      let activeQuotes = 0;
      let maxConcurrentQuotes = 0;
      const quoteBarrier = deterministicConcurrencyBarrier(Number(configuredConcurrency ?? "4"));
      const result = await runSweepPipeline({
        mode: "quote",
        allowDemoAccount: false,
        includeRaw: false,
        waitForMfa: false,
        settings: { ...defaultSettings(), minNetProfitUsd: "0" },
        nowUnixSeconds: 1_000,
        scanner: scanner(balances),
        agentWallet: fakeAgentWallet({
          quoteSwap: async (input): Promise<AgentWalletQuote> => {
            activeQuotes += 1;
            maxConcurrentQuotes = Math.max(maxConcurrentQuotes, activeQuotes);
            await quoteBarrier();
            activeQuotes -= 1;
            return {
              quoteId: `quote-${input.fromSymbol}`,
              fromSymbol: input.fromSymbol,
              toSymbol: input.toSymbol,
              fromChainId: input.fromChainId,
              toChainId: input.toChainId,
              amount: input.amount,
              raw: `quote:\n  destAssetAmount: "372106937124085"\n  minDestAssetAmount: "370246402438464"\n  feeData:\n    metabridge:\n      usd: "0.01"\n`,
            };
          },
        }),
        env: configuredConcurrency
          ? { SWEEP_DUST_QUOTE_CONCURRENCY: configuredConcurrency }
          : {},
        tokenRegistry: registry,
      });
      return { maxConcurrentQuotes, result };
    };

    const defaultRun = await runFixture();
    expect(defaultRun.maxConcurrentQuotes).toBe(4);
    expect(defaultRun.result.preview.steps).toHaveLength(balances.length);

    const lowerRun = await runFixture("2");
    expect(lowerRun.maxConcurrentQuotes).toBe(2);
    expect(lowerRun.result.preview.steps).toHaveLength(balances.length);
  });

  it("rejects aggregate inventories above the bounded Preview limit", async () => {
    await expect(runSweepPipeline({
      mode: "dry-run",
      allowDemoAccount: true,
      includeRaw: false,
      waitForMfa: false,
      settings: defaultSettings(),
      nowUnixSeconds: 1_000,
      scanner: scanner(Array.from({ length: 513 }, () => lineaBalance())),
      tokenRegistry: tokenRegistry(),
    })).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      details: { maxBalanceCount: 512 },
    } satisfies Partial<SweepDustError>);
  });

  it("processes 501-token Preview inventory without dropping rows", async () => {
    const balances = Array.from({ length: 501 }, (_, index) => lineaBalance({
      token: `0x${(index + 1).toString(16).padStart(40, "0")}` as HexAddress,
      symbol: `T${index}`,
    }));

    const result = await runSweepPipeline({
      mode: "dry-run",
      allowDemoAccount: true,
      includeRaw: false,
      waitForMfa: false,
      settings: defaultSettings(),
      nowUnixSeconds: 1_000,
      scanner: scanner(balances),
      tokenRegistry: tokenRegistry(),
    });

    expect(result.balances).toHaveLength(501);
    expect(result.preview.skipped).toHaveLength(501);
    expect(new Set(result.balances.map((balance) => balance.token)).size).toBe(501);
  });

  it("auto-selects 50+ executable same-symbol dust tokens without merging distinct assets", async () => {
    const balances = Array.from({ length: 54 }, (_, index) => lineaBalance({
      token: `0x${(index + 1).toString(16).padStart(40, "0")}` as HexAddress,
      symbol: "USDC",
      humanAmount: "0.1",
      usdValue: "0.10",
      balanceRaw: 100_000n,
    }));
    let quoteCounter = 0;

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: { ...defaultSettings(), minNetProfitUsd: "0", maxTotalSweepUsd: "10" },
      nowUnixSeconds: 1_000,
      scanner: scanner(balances),
      agentWallet: fakeAgentWallet({
        quoteSwap: async (input): Promise<AgentWalletQuote> => {
          quoteCounter += 1;
          return {
            quoteId: `quote-${quoteCounter}`,
            fromSymbol: input.fromSymbol,
            toSymbol: input.toSymbol,
            fromChainId: input.fromChainId,
            toChainId: input.toChainId,
            amount: input.amount,
            raw: `quoteId: quote-${quoteCounter}
quote:
  destAssetAmount: "372106937124085"
  minDestAssetAmount: "370246402438464"
  feeData:
    metabridge:
      usd: "0.01"
`,
          };
        },
      }),
      tokenRegistry: tokenRegistry(balances.map((balance) => tokenRegistryEntry({
        chainId: balance.chainId,
        token: balance.token,
        symbol: balance.symbol,
      }))),
    });

    expect(result.balances).toHaveLength(54);
    expect(result.preview.steps).toHaveLength(54);
    expect(result.preview.skipped).toHaveLength(0);
    expect(internalExecutionPlanForResult(result).steps).toHaveLength(54);
    expect(new Set(result.preview.steps.map((step) => `${step.chainId}:${step.sellSymbol}`)).size).toBe(1);
    expect(new Set(internalExecutionPlanForResult(result).steps.map((step) => (
      step.type === "swap" ? step.balance.token : `${step.sourceChainId}:native`
    ))).size).toBe(54);
  });

  it("stops a cancelled Preview before scanning", async () => {
    const controller = new AbortController();
    controller.abort();
    let scanCalls = 0;

    await expect(runSweepPipeline({
      mode: "dry-run",
      allowDemoAccount: true,
      includeRaw: false,
      waitForMfa: false,
      settings: defaultSettings(),
      nowUnixSeconds: 1_000,
      scanner: { scan: async () => { scanCalls += 1; return []; } },
      tokenRegistry: tokenRegistry(),
      abortSignal: controller.signal,
    })).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      details: { stage: "preview_cancelled" },
    } satisfies Partial<SweepDustError>);
    expect(scanCalls).toBe(0);
  });
  it("emits bounded Preview progress across inventory, quoting, and completion", async () => {
    const progress: SweepPreviewProgress[] = [];

    await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: { ...defaultSettings(), sourceChainIds: [59144, 42161], minNetProfitUsd: "0" },
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance(), arbBalance()]),
      agentWallet: fakeAgentWallet(),
      tokenRegistry: tokenRegistry([{
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        symbol: "ARB",
        decimals: 18,
        riskLevel: "safe",
        riskReasons: ["Curated test token"],
        executableByDefault: true,
        governance: tokenRegistryEntry().governance!,
      }]),
      onPreviewProgress: (event) => progress.push(event),
    });

    expect(progress).toEqual(expect.arrayContaining([
      expect.objectContaining({ stage: "inventory", totalSourceChainCount: 2, completedSourceChainCount: 0 }),
      expect.objectContaining({ stage: "metadata_risk", totalSourceChainCount: 2, completedSourceChainCount: 0 }),
      expect.objectContaining({ stage: "quoting", totalCandidateCount: 2, completedCandidateCount: 0 }),
      expect.objectContaining({ stage: "quoting", totalCandidateCount: 2, completedCandidateCount: 1, completedSourceChainCount: 1 }),
      expect.objectContaining({ stage: "quoting", totalCandidateCount: 2, completedCandidateCount: 2, completedSourceChainCount: 2 }),
      expect.objectContaining({ stage: "native_routes", totalSourceChainCount: 2 }),
      expect.objectContaining({ stage: "complete", totalSourceChainCount: 2, completedSourceChainCount: 2 }),
    ]));
    expect(JSON.stringify(progress)).not.toMatch(/quote-|0x[0-9a-f]{40}|raw quote body/i);
  });

  it("forwards per-chain inventory progress without exposing token data", async () => {
    const progress: SweepPreviewProgress[] = [];
    const progressiveScanner: BalanceScanner = {
      scan: async () => [],
      scanSnapshot: async (_account, _chainIds, _maxDustUsdPerToken, options) => {
        options?.onChainProgress?.({ chainId: 59144, status: "completed" });
        options?.onChainProgress?.({ chainId: 42161, status: "failed" });
        return {
          balances: [lineaBalance()],
          scanCoverage: {
            requestedChainIds: [59144, 42161],
            completedChainIds: [59144],
            failedChainIds: [42161],
            uncoveredChainIds: [],
            complete: false,
          },
        };
      },
    };

    await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: { ...defaultSettings(), sourceChainIds: [59144, 42161], minNetProfitUsd: "0" },
      nowUnixSeconds: 1_000,
      scanner: progressiveScanner,
      agentWallet: fakeAgentWallet(),
      tokenRegistry: tokenRegistry(),
      onPreviewProgress: (event) => progress.push(event),
    });

    expect(progress).toEqual(expect.arrayContaining([
      expect.objectContaining({
        stage: "inventory",
        completedSourceChainIds: [59144],
        failedSourceChainIds: [42161],
      }),
    ]));
    expect(JSON.stringify(progress)).not.toMatch(/LINEA|quote-|0x[0-9a-f]{40}/i);
  });

  it("reuses native balances from the combined inventory snapshot", async () => {
    const scanInventory = vi.fn(async (
      _account: HexAddress,
      sourceChainIds: number[],
      nativeChainIds: number[],
    ) => ({
      balances: [lineaBalance()],
      nativeBalances: [nativeBalance({ chainId: 59144, amount: "0.005", usdValue: "10" })],
      scanCoverage: {
        requestedChainIds: [59144],
        completedChainIds: [59144],
        failedChainIds: [],
        uncoveredChainIds: [],
        complete: true,
      },
    }));
    const scanNativeBalances = vi.fn(async () => {
      throw new Error("combined inventory should avoid a repeated native balance scan");
    });
    const combinedScanner: BalanceScanner = {
      scan: async () => [],
      scanInventory,
      scanNativeBalances,
    };

    await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: { ...defaultSettings(), minNetProfitUsd: "0" },
      nowUnixSeconds: 1_000,
      scanner: combinedScanner,
      agentWallet: fakeAgentWallet(),
      tokenRegistry: tokenRegistry(),
    });

    expect(scanInventory).toHaveBeenCalledOnce();
    expect(scanInventory.mock.calls[0]?.[1]).toEqual([59144]);
    expect(scanInventory.mock.calls[0]?.[2]).toEqual([59144]);
    expect(scanNativeBalances).not.toHaveBeenCalled();
  });

  it("uses the reviewed max slippage percent when the first Agent Wallet quote has no route", async () => {
    const slippageCalls: string[] = [];
    let attempt = 0;

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        minNetProfitUsd: "0",
        slippagePercent: "0.5",
        maxSlippagePercent: "5",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async (input): Promise<AgentWalletQuote> => {
          slippageCalls.push(input.slippagePercent);
          attempt += 1;
          if (attempt === 1) {
            throw new Error("NO_QUOTES: No swap quotes returned");
          }
          return {
            quoteId: "quote-at-max-slippage",
            fromSymbol: "LINEA",
            toSymbol: "ETH",
            fromChainId: 59144,
            toChainId: 59144,
            amount: "250",
            raw: `quoteId: quote-at-max-slippage
quote:
  destAssetAmount: "2"
  minDestAssetAmount: "1"
  feeData:
    gas:
      usd: "0.01"
`,
          };
        },
      }),
      tokenRegistry: tokenRegistry(),
    });

    expect(slippageCalls).toEqual(["0.5", "1"]);
    expect(result.preview.steps).toEqual([
      expect.objectContaining({
        quoteId: "quote-at-max-slippage",
      }),
    ]);
  });

  it("does not request quotes for token balances below the configured minimum dust threshold", async () => {
    const quoteCalls: string[] = [];

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: { ...defaultSettings(), minDustUsdPerToken: "0.50", minNetProfitUsd: "0" },
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance({ usdValue: "0.49" })]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async () => {
          quoteCalls.push("quoteSwap");
          throw new Error("below-minimum dust should not be quoted");
        },
      }),
      tokenRegistry: tokenRegistry(),
    });

    expect(quoteCalls).toEqual([]);
    expect(result.preview.steps).toEqual([]);
    expect(result.preview.skipped).toEqual([
      expect.objectContaining({
        symbol: "LINEA",
        code: "policy",
        reason: "Token USD value is below minimum dust threshold",
        diagnosticCode: "policy_dust_min",
      }),
    ]);
  });

  it("uses the provided token registry as the risk allowlist", async () => {
    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: { ...defaultSettings(), minNetProfitUsd: "0" },
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      agentWallet: fakeAgentWallet(),
      tokenRegistry: [],
    });

    expect(result.preview.steps).toEqual([]);
    expect(result.preview.skipped).toEqual([
      expect.objectContaining({
        symbol: "LINEA",
        code: "risk",
      }),
    ]);
  });

  it("applies user token filters without expanding the curated execution allowlist", async () => {
    const quoteCalls: string[] = [];

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        minNetProfitUsd: "0",
        includeTokens: [{ chainId: 59144, token: lineaToken }],
        ignoreTokens: [{ chainId: 59144, token: lineaToken }],
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance(), unknownBalance()]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async () => {
          quoteCalls.push("quoteSwap");
          throw new Error("filtered tokens should not be quoted");
        },
      }),
      tokenRegistry: tokenRegistry(),
    });

    expect(quoteCalls).toEqual([]);
    expect(result.balances).toEqual([]);
    expect(result.preview.steps).toEqual([]);
    expect(result.preview.skipped).toEqual([]);
  });

  it("does not make an uncurated token executable when it is explicitly included", async () => {
    const quoteCalls: string[] = [];

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        minNetProfitUsd: "0",
        includeTokens: [{ chainId: 59144, token: unknownBalance().token }],
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance(), unknownBalance()]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async () => {
          quoteCalls.push("quoteSwap");
          throw new Error("uncurated token should not be quoted");
        },
      }),
      tokenRegistry: tokenRegistry(),
    });

    expect(quoteCalls).toEqual([]);
    expect(result.balances).toEqual([unknownBalance()]);
    expect(result.preview.steps).toEqual([]);
    expect(result.preview.skipped).toEqual([
      expect.objectContaining({
        symbol: "SCAM",
        code: "unsupported",
        diagnosticCode: "balance_zero_raw",
      }),
    ]);
  });

  it("surfaces unknown dust in preview without quoting or executing it", async () => {
    const quoteCalls: string[] = [];

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: { ...defaultSettings(), minNetProfitUsd: "0" },
      nowUnixSeconds: 1_000,
      scanner: scanner([unknownBalance()]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async () => {
          quoteCalls.push("quoteSwap");
          throw new Error("unknown token should not be quoted for auto execution");
        },
      }),
      tokenRegistry: tokenRegistry(),
    });

    expect(quoteCalls).toEqual([]);
    expect(result.balances).toEqual([unknownBalance()]);
    expect(result.preview.steps).toEqual([]);
    expect(result.preview.skipped).toEqual([
      expect.objectContaining({
        symbol: "SCAM",
        code: "unsupported",
        reason: "Token raw balance is zero after read-only balance resolution",
        diagnosticCode: "balance_zero_raw",
      }),
    ]);
  });

  it("keeps an unknown dust token blocked without positive adaptive evidence", async () => {
    const adaptiveUnknown = unknownBalance({
      symbol: "DUST",
      decimals: 6,
      balanceRaw: 1_250_000n,
      humanAmount: "1.25",
      usdValue: "0.42",
    });
    const quoteCalls: unknown[] = [];

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        riskMode: "include-unknown",
        minNetProfitUsd: "0",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([adaptiveUnknown]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async (input) => {
          quoteCalls.push(input);
          return {
            quoteId: "quote-adaptive",
            fromSymbol: "DUST",
            toSymbol: "ETH",
            amount: "1.25",
            fromChainId: 59144,
            toChainId: 59144,
            estimatedFeesUsd: "0.01",
            raw: `quote:
  destAssetAmount: "100"
  minDestAssetAmount: "99"
`,
          };
        },
      }),
      tokenRegistry: tokenRegistry(),
    });

    expect(quoteCalls).toEqual([]);
    expect(result.preview.steps).toEqual([]);
    expect(result.preview.skipped).toEqual([
      expect.objectContaining({
        symbol: "DUST",
        code: "risk",
        diagnosticCode: "risk_not_executable",
      }),
    ]);
  });

  it("uses curated-only raw resolution for safe-only quote previews", async () => {
    let observedRawResolution: string | undefined;
    const deferredUnknown = unknownBalance({
      symbol: "DUST",
      decimals: 6,
      balanceRaw: 0n,
      rawBalanceState: "unavailable",
      rawBalanceUnavailableReason: "deferred_until_quote",
      humanAmount: "1.25",
      usdValue: "0.42",
    });

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        riskMode: "safe-only",
        minNetProfitUsd: "0",
      },
      nowUnixSeconds: 1_000,
      scanner: {
        scan: async (_account, _chainIds, _maxDustUsdPerToken, options) => {
          observedRawResolution = options?.rawBalanceResolution;
          return [deferredUnknown];
        },
      },
      agentWallet: fakeAgentWallet({
        quoteSwap: async () => {
          throw new Error("unknown safe-only token must not be quoted");
        },
      }),
      tokenRegistry: tokenRegistry(),
    });

    expect(observedRawResolution).toBe("curated-only");
    expect(result.preview.steps).toEqual([]);
    expect(result.preview.skipped).toEqual([
      expect.objectContaining({
        symbol: "DUST",
        code: "risk",
        diagnosticCode: "risk_not_executable",
      }),
    ]);
  });

  it("does not quote when required adaptive provider evidence is unavailable", async () => {
    const adaptiveUnknown = unknownBalance({
      symbol: "DUST",
      decimals: 6,
      balanceRaw: 1_250_000n,
      humanAmount: "1.25",
      usdValue: "0.42",
    });
    const quoteCalls: unknown[] = [];

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        riskMode: "include-unknown",
        minNetProfitUsd: "0",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([adaptiveUnknown]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async () => {
          quoteCalls.push("quoteSwap");
          throw new Error("quote unavailable");
        },
      }),
      tokenRegistry: tokenRegistry(),
      env: { SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "true" },
    });

    expect(quoteCalls).toEqual([]);
    expect(result.preview.steps).toEqual([]);
    expect(result.preview.skipped).toEqual([
      expect.objectContaining({
        symbol: "DUST",
        code: "risk",
        diagnosticCode: "risk_not_executable",
      }),
    ]);
  });

  it("reports adaptive admission metadata coverage blockers before provider lookup", async () => {
    const zeroRawUnknown = unknownBalance({
      symbol: "ZERO",
      decimals: 6,
      balanceRaw: 0n,
      rawBalanceState: "unavailable",
      rawBalanceUnavailableReason: "balance_of_unavailable",
      humanAmount: "0",
      usdValue: "0.01",
    });
    const combinedRawUnknown = unknownBalance({
      token: "0x00000000000000000000000000000000000000ab",
      symbol: "COMBO",
      decimals: 0,
      balanceRaw: 0n,
      rawBalanceState: "unavailable",
      rawBalanceUnavailableReason: "decimals_and_balance_of_unavailable",
      humanAmount: "1.25",
      usdValue: "0.42",
    });
    const missingDecimalsUnknown = unknownBalance({
      token: "0x00000000000000000000000000000000000000ac",
      symbol: "NODEC",
      decimals: 99,
      balanceRaw: 1_250_000n,
      humanAmount: "1.25",
      usdValue: "0.42",
    });
    const providerUrls: string[] = [];

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        riskMode: "include-unknown",
        minNetProfitUsd: "0",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([zeroRawUnknown, combinedRawUnknown, missingDecimalsUnknown]),
      agentWallet: fakeAgentWallet(),
      tokenRegistry: tokenRegistry(),
      env: { SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "true" },
      adaptiveAdmissionProviderFetch: async (url) => {
        providerUrls.push(url);
        return { ok: false, status: 500, text: async () => "{}" };
      },
    });

    expect(providerUrls).toEqual([]);
    expect(result.preview.skipped).toEqual([
      expect.objectContaining({
        symbol: "ZERO",
        code: "unsupported",
        reason: "Token raw balance is unavailable after read-only balance resolution: balanceOf unavailable",
        diagnosticCode: "balance_raw_unavailable",
      }),
      expect.objectContaining({
        symbol: "COMBO",
        code: "unsupported",
        reason: "Token raw balance is unavailable after read-only balance resolution: decimals and balanceOf unavailable",
        diagnosticCode: "balance_raw_unavailable",
      }),
      expect.objectContaining({
        symbol: "NODEC",
        code: "risk",
        reason: "Adaptive admission blocked: token decimals metadata is unavailable",
        diagnosticCode: "risk_not_executable",
      }),
    ]);
  });

  it("uses positive adaptive admission evidence before quoting unknown dust", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-adaptive-admission-"));
    const admissionPath = join(dir, "admission.json");
    const adaptiveUnknown = unknownBalance({
      symbol: "DUST",
      decimals: 6,
      balanceRaw: 1_250_000n,
      humanAmount: "1.25",
      usdValue: "0.42",
    });
    writeFileSync(admissionPath, JSON.stringify([
      {
        chainId: adaptiveUnknown.chainId,
        token: adaptiveUnknown.token,
        symbol: "DUST",
        decimals: 6,
        metadataVerified: true,
        liquidityUsd: "250000",
        sellable: true,
        buyTaxBps: 0,
        sellTaxBps: 0,
        honeypot: false,
        blacklisted: false,
        paused: false,
        frozen: false,
        proxy: false,
        ownerRisk: false,
        ownerCanMint: false,
        ownerCanChangeFees: false,
        ownerCanChangeBlacklist: false,
        sanctionsRisk: false,
      },
    ]), "utf8");
    const quoteCalls: unknown[] = [];

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        riskMode: "include-unknown",
        minNetProfitUsd: "0",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([adaptiveUnknown]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async (input) => {
          quoteCalls.push(input);
          return {
            quoteId: "quote-admitted",
            fromSymbol: "DUST",
            toSymbol: "ETH",
            amount: "1.25",
            fromChainId: 59144,
            toChainId: 59144,
            estimatedFeesUsd: "0.01",
            raw: `quote:
  destAssetAmount: "100"
  minDestAssetAmount: "99"
`,
          };
        },
      }),
      tokenRegistry: tokenRegistry(),
      env: {
        SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "true",
        SWEEP_DUST_ADAPTIVE_ADMISSION_PATH: admissionPath,
      },
    });

    expect(quoteCalls).toEqual([
      expect.objectContaining({
        fromSymbol: "DUST",
        amount: "1.25",
      }),
    ]);
    expect(result.preview.steps).toHaveLength(1);
    expect(result.preview.skipped).toEqual([]);
  });

  it("automatically collects positive adaptive admission evidence before quoting unknown dust", async () => {
    const adaptiveUnknown = unknownBalance({
      symbol: "DUST",
      decimals: 6,
      balanceRaw: 1_250_000n,
      humanAmount: "1.25",
      usdValue: "0.42",
    });
    const providerUrls: string[] = [];
    const quoteCalls: unknown[] = [];

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        riskMode: "include-unknown",
        minNetProfitUsd: "0",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([adaptiveUnknown]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async (input) => {
          quoteCalls.push(input);
          return {
            quoteId: "quote-auto-admitted",
            fromSymbol: "DUST",
            toSymbol: "ETH",
            amount: "1.25",
            fromChainId: 59144,
            toChainId: 59144,
            estimatedFeesUsd: "0.01",
            raw: `quote:
  destAssetAmount: "100"
  minDestAssetAmount: "99"
`,
          };
        },
      }),
      tokenRegistry: tokenRegistry(),
      env: {
        SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "true",
        SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
        SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
      },
      adaptiveAdmissionProviderFetch: async (url) => {
        providerUrls.push(url);
        if (url.includes("token-pairs")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify([
              {
                baseToken: {
                  address: adaptiveUnknown.token,
                  symbol: "DUST",
                },
                liquidity: { usd: "250000" },
              },
            ]),
          };
        }
        if (url.includes("token_security")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({
              code: 1,
              result: {
                [adaptiveUnknown.token]: {
                  ...safeGoPlusRiskFields(),
                },
              },
            }),
          };
        }
        return { ok: false, status: 404, text: async () => "{}" };
      },
    });

    expect(providerUrls).toEqual([
      expect.stringContaining("token-pairs"),
      expect.stringContaining("token_security"),
    ]);
    expect(quoteCalls).toEqual([
      expect.objectContaining({
        fromSymbol: "DUST",
        amount: "1.25",
      }),
    ]);
    expect(result.preview.steps).toHaveLength(1);
    expect(result.preview.skipped).toEqual([]);
  });

  it("quotes unknown dust when adaptive admission has only a benign coverage warning", async () => {
    const adaptiveUnknown = unknownBalance({
      symbol: "DUST",
      decimals: 6,
      balanceRaw: 1_250_000n,
      humanAmount: "1.25",
      usdValue: "0.42",
    });
    const quoteCalls: unknown[] = [];

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        riskMode: "include-unknown",
        minNetProfitUsd: "0",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([adaptiveUnknown]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async (input) => {
          quoteCalls.push(input);
          return {
            quoteId: "quote-warning-admitted",
            fromSymbol: "DUST",
            toSymbol: "ETH",
            amount: "1.25",
            fromChainId: 59144,
            toChainId: 59144,
            estimatedFeesUsd: "0.01",
            raw: `quote:
  destAssetAmount: "100"
  minDestAssetAmount: "99"
`,
          };
        },
      }),
      tokenRegistry: tokenRegistry(),
      env: {
        SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "true",
        SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
        SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
        SWEEP_DUST_ADAPTIVE_ADMISSION_HONEYPOT_IS_ENABLED: "false",
      },
      adaptiveAdmissionProviderFetch: async (url) => {
        if (url.includes("token-pairs")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify([{
              baseToken: { address: adaptiveUnknown.token, symbol: "DUST" },
              liquidity: { usd: "250000" },
            }]),
          };
        }
        if (url.includes("token_security")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ code: 1, result: {} }),
          };
        }
        return { ok: false, status: 404, text: async () => "{}" };
      },
    });

    expect(quoteCalls).toEqual([expect.objectContaining({
      fromSymbol: "DUST",
      amount: "1.25",
    })]);
    expect(result.preview.steps).toHaveLength(1);
    expect(result.preview.skipped).toEqual([]);
  });

  it("reuses one complete request-scoped GoPlus batch for safety and adaptive admission", async () => {
    const adaptiveUnknown = unknownBalance({
      symbol: "DUST",
      decimals: 6,
      balanceRaw: 1_250_000n,
      humanAmount: "1.25",
      usdValue: "0.42",
    });
    const providerUrls: string[] = [];
    const quoteCalls: unknown[] = [];

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        riskMode: "include-unknown",
        minNetProfitUsd: "0",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([adaptiveUnknown]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async (input) => {
          quoteCalls.push(input);
          return {
            quoteId: "quote-shared-goplus",
            fromSymbol: "DUST",
            toSymbol: "ETH",
            amount: "1.25",
            fromChainId: 59144,
            toChainId: 59144,
            estimatedFeesUsd: "0.01",
            raw: `quote:
  destAssetAmount: "100"
  minDestAssetAmount: "99"
`,
          };
        },
      }),
      tokenRegistry: [],
      env: {
        SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "true",
        SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
        SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
        SWEEP_DUST_GOPLUS_TOKEN_SECURITY_ENABLED: "true",
        SWEEP_DUST_GOPLUS_API_TOKEN: "unit-test-token",
      },
      adaptiveAdmissionProviderFetch: async (url) => {
        providerUrls.push(url);
        if (url.includes("token_security")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({
              code: 1,
              result: { [adaptiveUnknown.token]: safeGoPlusRiskFields() },
            }),
          };
        }
        if (url.includes("token-pairs")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify([{
              baseToken: { address: adaptiveUnknown.token, symbol: "DUST" },
              liquidity: { usd: "250000" },
            }]),
          };
        }
        return { ok: false, status: 404, text: async () => "{}" };
      },
    });

    expect(providerUrls.filter((url) => url.includes("token_security"))).toHaveLength(1);
    expect(providerUrls.filter((url) => url.includes("token-pairs"))).toHaveLength(1);
    expect(quoteCalls).toHaveLength(1);
    expect(result.preview.steps).toHaveLength(1);
    expect(result.preview.skipped).toEqual([]);
  });

  it("queries GoPlus only for current balances while preserving present-token hard blocks", async () => {
    const absentArbitrum = tokenRegistryEntry({
      chainId: 42161,
      token: "0x0000000000000000000000000000000000000421",
      symbol: "ABSENT-ARB",
    });
    const absentCelo = tokenRegistryEntry({
      chainId: 42220,
      token: "0x000000000000000000000000000000000000ce10",
      symbol: "ABSENT-CELO",
    });
    const providerUrls: string[] = [];
    const quoteCalls: unknown[] = [];

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: { ...defaultSettings(), minNetProfitUsd: "0" },
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async () => {
          quoteCalls.push("quoteSwap");
          throw new Error("GoPlus honeypot must not be quoted");
        },
      }),
      tokenRegistry: tokenRegistry([absentArbitrum, absentCelo]),
      env: {
        SWEEP_DUST_GOPLUS_TOKEN_SECURITY_ENABLED: "true",
        SWEEP_DUST_GOPLUS_API_TOKEN: "unit-test-token",
      },
      adaptiveAdmissionProviderFetch: async (url) => {
        providerUrls.push(url);
        const requested = new URL(url).searchParams.get("contract_addresses")?.split(",") ?? [];
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            code: 1,
            result: Object.fromEntries(requested.map((token) => [
              token,
              {
                ...safeGoPlusRiskFields(),
                ...(token.toLowerCase() === lineaToken.toLowerCase() ? { is_honeypot: "1" } : {}),
              },
            ])),
          }),
        };
      },
    });

    const goPlusUrls = providerUrls.filter((url) => url.includes("token_security"));
    expect(goPlusUrls).toHaveLength(1);
    const goPlusUrl = new URL(goPlusUrls[0]!);
    expect(goPlusUrl.pathname).toContain("token_security/59144");
    expect(goPlusUrl.searchParams.get("contract_addresses")).toBe(lineaToken);
    expect(goPlusUrl.toString()).not.toContain(absentArbitrum.token);
    expect(goPlusUrl.toString()).not.toContain(absentCelo.token);
    expect(quoteCalls).toEqual([]);
    expect(result.preview.steps).toEqual([]);
    expect(result.preview.skipped).toEqual([
      expect.objectContaining({
        symbol: "LINEA",
        code: "risk",
        diagnosticCode: "risk_not_executable",
      }),
    ]);
  });

  it("does not quote a curated token with explicit GoPlus proxy, mint, mutable-fee, and high-tax risks", async () => {
    const quoteCalls: unknown[] = [];
    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: { ...defaultSettings(), minNetProfitUsd: "0" },
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async () => {
          quoteCalls.push("quoteSwap");
          throw new Error("explicit token risk must block before quote");
        },
      }),
      tokenRegistry: tokenRegistry(),
      env: {
        SWEEP_DUST_GOPLUS_TOKEN_SECURITY_ENABLED: "true",
        SWEEP_DUST_GOPLUS_API_TOKEN: "unit-test-token",
      },
      adaptiveAdmissionProviderFetch: async () => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          code: 1,
          result: {
            [lineaToken]: {
              ...safeGoPlusRiskFields(),
              is_proxy: "1",
              is_mintable: "1",
              slippage_modifiable: "1",
              sell_tax: "0.02",
            },
          },
        }),
      }),
    });

    expect(quoteCalls).toEqual([]);
    expect(result.preview.steps).toEqual([]);
    expect(result.preview.skipped).toEqual([
      expect.objectContaining({
        symbol: "LINEA",
        code: "risk",
        diagnosticCode: "risk_not_executable",
      }),
    ]);
  });

  it("keeps shared GoPlus honeypot evidence authoritative with zero quote calls", async () => {
    const adaptiveUnknown = unknownBalance({
      symbol: "DUST",
      decimals: 6,
      balanceRaw: 1_250_000n,
      humanAmount: "1.25",
      usdValue: "0.42",
    });
    const providerUrls: string[] = [];
    const quoteCalls: unknown[] = [];

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        riskMode: "include-unknown",
        minNetProfitUsd: "0",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([adaptiveUnknown]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async () => {
          quoteCalls.push("quoteSwap");
          throw new Error("GoPlus honeypot must not be quoted");
        },
      }),
      tokenRegistry: [],
      env: {
        SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "true",
        SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
        SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
        SWEEP_DUST_GOPLUS_TOKEN_SECURITY_ENABLED: "true",
        SWEEP_DUST_GOPLUS_API_TOKEN: "unit-test-token",
      },
      adaptiveAdmissionProviderFetch: async (url) => {
        providerUrls.push(url);
        if (url.includes("token_security")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({
              code: 1,
              result: {
                [adaptiveUnknown.token]: {
                  ...safeGoPlusRiskFields(),
                  is_honeypot: "1",
                },
              },
            }),
          };
        }
        if (url.includes("token-pairs")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify([{
              baseToken: { address: adaptiveUnknown.token, symbol: "DUST" },
              liquidity: { usd: "250000" },
            }]),
          };
        }
        return { ok: false, status: 404, text: async () => "{}" };
      },
    });

    expect(providerUrls.filter((url) => url.includes("token_security"))).toHaveLength(1);
    expect(quoteCalls).toEqual([]);
    expect(result.preview.steps).toEqual([]);
    expect(result.preview.skipped).toEqual([
      expect.objectContaining({
        symbol: "DUST",
        code: "risk",
        diagnosticCode: "risk_not_executable",
      }),
    ]);
  });

  it("automatically collects adaptive liquidity evidence for Celo unknown dust", async () => {
    const adaptiveUnknown = unknownBalance({
      chainId: 42220,
      token: "0x000000000000000000000000000000000000ce10",
      symbol: "CELODUST",
      decimals: 18,
      balanceRaw: 1_000_000_000_000_000_000n,
      humanAmount: "1",
      usdValue: "0.50",
    });
    const providerUrls: string[] = [];
    const quoteCalls: unknown[] = [];

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        sourceChainIds: [42220],
        destinationChainId: 42220,
        destinationSymbol: "CELO",
        riskMode: "include-unknown",
        minNetProfitUsd: "0",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([adaptiveUnknown]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async (input) => {
          quoteCalls.push(input);
          return {
            quoteId: "quote-celo-admitted",
            fromSymbol: "CELODUST",
            toSymbol: "CELO",
            amount: "1",
            fromChainId: 42220,
            toChainId: 42220,
            estimatedFeesUsd: "0.01",
            raw: `quote:
  destAssetAmount: "100"
  minDestAssetAmount: "99"
`,
          };
        },
      }),
      tokenRegistry: tokenRegistry(),
      env: {
        SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "true",
        SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
        SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
      },
      adaptiveAdmissionProviderFetch: async (url) => {
        providerUrls.push(url);
        if (url.includes("token-pairs")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify([
              {
                quoteToken: {
                  address: adaptiveUnknown.token.toUpperCase(),
                  symbol: "CELODUST",
                },
                liquidity: { usd: "175000" },
              },
            ]),
          };
        }
        if (url.includes("token_security")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({
              code: 1,
              result: {
                [adaptiveUnknown.token.toUpperCase()]: {
                  ...safeGoPlusRiskFields(),
                },
              },
            }),
          };
        }
        return { ok: false, status: 404, text: async () => "{}" };
      },
    });

    expect(providerUrls).toEqual([
      expect.stringContaining("token-pairs/v1/celo/"),
      expect.stringContaining("token_security/42220"),
    ]);
    expect(quoteCalls).toEqual([
      expect.objectContaining({
        fromChainId: 42220,
        toChainId: 42220,
        fromSymbol: "CELODUST",
      }),
    ]);
    expect(result.preview.steps).toHaveLength(1);
    expect(result.preview.skipped).toEqual([]);
  });
  it("requires explicit consent before automatic adaptive admission sends token addresses to providers", async () => {
    const adaptiveUnknown = unknownBalance({
      symbol: "DUST",
      decimals: 6,
      balanceRaw: 1_250_000n,
      humanAmount: "1.25",
      usdValue: "0.42",
    });
    const providerUrls: string[] = [];

    await expect(runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        riskMode: "include-unknown",
        minNetProfitUsd: "0",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([adaptiveUnknown]),
      agentWallet: fakeAgentWallet(),
      tokenRegistry: tokenRegistry(),
      env: {
        SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "true",
        SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
      },
      adaptiveAdmissionProviderFetch: async (url) => {
        providerUrls.push(url);
        return { ok: false, status: 500, text: async () => "{}" };
      },
    })).rejects.toThrow("Adaptive token admission auto-lookup requires");
    expect(providerUrls).toEqual([]);
  });

  it("does not quote automatic adaptive admission with proxy, owner-mint, and mutable-fee risks", async () => {
    const adaptiveUnknown = unknownBalance({
      symbol: "DUST",
      decimals: 6,
      balanceRaw: 1_250_000n,
      humanAmount: "1.25",
      usdValue: "0.42",
    });
    const quoteCalls: unknown[] = [];

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        riskMode: "include-unknown",
        minNetProfitUsd: "0",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([adaptiveUnknown]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async (): Promise<AgentWalletQuote> => {
          quoteCalls.push("quoteSwap");
          return {
            quoteId: "quote-1",
            fromSymbol: "DUST",
            toSymbol: "ETH",
            fromChainId: 59144,
            toChainId: 59144,
            amount: "1.25",
            estimatedFeesUsd: "0.01",
            raw: `quoteId: quote-1
quote:
  destAssetAmount: "100"
  minDestAssetAmount: "90"
  feeData:
    metabridge:
      usd: "0.01"
raw quote body
`,
          };
        },
      }),
      tokenRegistry: tokenRegistry(),
      env: {
        SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "true",
        SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
        SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
      },
      adaptiveAdmissionProviderFetch: async (url) => {
        if (url.includes("token-pairs")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify([
              {
                baseToken: {
                  address: adaptiveUnknown.token,
                  symbol: "DUST",
                },
                liquidity: { usd: "250000" },
              },
            ]),
          };
        }
        if (url.includes("token_security")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({
              code: 1,
              result: {
                [adaptiveUnknown.token]: {
                  ...safeGoPlusRiskFields(),
                  is_proxy: "1",
                  is_mintable: "1",
                  slippage_modifiable: "1",
                },
              },
            }),
          };
        }
        return { ok: false, status: 404, text: async () => "{}" };
      },
    });

    expect(quoteCalls).toEqual([]);
    expect(result.preview.steps).toEqual([]);
    expect(result.preview.skipped).toEqual([
      expect.objectContaining({
        symbol: "DUST",
        code: "risk",
        diagnosticCode: "risk_not_executable",
      }),
    ]);
  });

  it("does not adaptively admit unknown dust when a safety feed downgrades it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-adaptive-safety-feed-"));
    const feedPath = join(dir, "feed.json");
    const adaptiveUnknown = unknownBalance({
      decimals: 6,
      balanceRaw: 1_250_000n,
      humanAmount: "1.25",
      usdValue: "0.42",
    });
    writeFileSync(feedPath, JSON.stringify([
      {
        chainId: adaptiveUnknown.chainId,
        token: adaptiveUnknown.token,
        level: "unsellable",
        reasons: ["Safety feed: honeypot detected"],
      },
    ]), "utf8");
    const quoteCalls: unknown[] = [];

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        riskMode: "include-unknown",
        minNetProfitUsd: "0",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([adaptiveUnknown]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async () => {
          quoteCalls.push("quoteSwap");
          throw new Error("downgraded unknown token should not be quoted");
        },
      }),
      tokenRegistry: tokenRegistry(),
      env: { SWEEP_DUST_TOKEN_SAFETY_FEED_PATH: feedPath },
    });

    expect(quoteCalls).toEqual([]);
    expect(result.preview.steps).toEqual([]);
    expect(result.preview.skipped).toEqual([
      expect.objectContaining({
        symbol: "SCAM",
        code: "risk",
        diagnosticCode: "risk_not_executable",
      }),
    ]);
  });

  it("uses configured token safety feed to block executable quotes for downgraded tokens", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-safety-feed-"));
    const feedPath = join(dir, "feed.json");
    writeFileSync(feedPath, JSON.stringify([
      {
        chainId: 59144,
        token: lineaToken,
        level: "unsellable",
        reasons: ["Safety feed: honeypot detected"],
      },
    ]), "utf8");
    const quoteCalls: string[] = [];

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: { ...defaultSettings(), minNetProfitUsd: "0" },
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async () => {
          quoteCalls.push("quoteSwap");
          throw new Error("quoteSwap should not run for safety-feed blocked tokens");
        },
      }),
      tokenRegistry: tokenRegistry(),
      env: { SWEEP_DUST_TOKEN_SAFETY_FEED_PATH: feedPath },
    });

    expect(quoteCalls).toEqual([]);
    expect(result.preview.steps).toEqual([]);
    expect(result.preview.skipped).toEqual([
      expect.objectContaining({
        symbol: "LINEA",
        code: "risk",
        reason: "Risk level unsellable is not executable by default",
      }),
    ]);
  });

  it("uses safety feed executable disablement to block quotes before routing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-safety-feed-disabled-"));
    const feedPath = join(dir, "feed.json");
    writeFileSync(feedPath, JSON.stringify([
      {
        chainId: 59144,
        token: lineaToken,
        level: "safe",
        reasons: ["Safety feed: liquidity temporarily too thin"],
        executableByDefault: false,
      },
    ]), "utf8");
    const quoteCalls: string[] = [];

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: { ...defaultSettings(), minNetProfitUsd: "0" },
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async () => {
          quoteCalls.push("quoteSwap");
          throw new Error("quoteSwap should not run for safety-feed disabled tokens");
        },
      }),
      tokenRegistry: tokenRegistry(),
      env: { SWEEP_DUST_TOKEN_SAFETY_FEED_PATH: feedPath },
    });

    expect(quoteCalls).toEqual([]);
    expect(result.preview.steps).toEqual([]);
    expect(result.preview.skipped).toEqual([
      expect.objectContaining({
        symbol: "LINEA",
        code: "risk",
        reason: "Risk level safe is not executable by default",
      }),
    ]);
  });

  it("uses simulation safety verdicts to block quotes before Agent Wallet routing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-simulation-feed-"));
    const feedPath = join(dir, "feed.json");
    writeFileSync(feedPath, JSON.stringify([
      {
        chainId: 59144,
        token: lineaToken,
        simulation: { maliciousTransfer: true },
      },
    ]), "utf8");
    const quoteCalls: string[] = [];

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: { ...defaultSettings(), minNetProfitUsd: "0" },
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async () => {
          quoteCalls.push("quoteSwap");
          throw new Error("quoteSwap should not run for simulated malicious-transfer tokens");
        },
      }),
      tokenRegistry: tokenRegistry(),
      env: { SWEEP_DUST_TOKEN_SAFETY_FEED_PATH: feedPath },
    });

    expect(quoteCalls).toEqual([]);
    expect(result.preview.steps).toEqual([]);
    expect(result.preview.skipped).toEqual([
      expect.objectContaining({
        symbol: "LINEA",
        code: "risk",
        reason: "Risk level spam is not executable by default",
      }),
    ]);
  });

  it("uses bounded simulation trace feed to block quotes before Agent Wallet routing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-simulation-trace-feed-"));
    const feedPath = join(dir, "trace-feed.json");
    writeFileSync(feedPath, JSON.stringify([
      {
        chainId: 59144,
        token: lineaToken,
        sell: { reverts: true, outputReceived: false },
        state: { blacklisted: true },
      },
    ]), "utf8");
    const quoteCalls: string[] = [];

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: { ...defaultSettings(), minNetProfitUsd: "0" },
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async () => {
          quoteCalls.push("quoteSwap");
          throw new Error("quoteSwap should not run for trace-simulated unsafe tokens");
        },
      }),
      tokenRegistry: tokenRegistry(),
      env: { SWEEP_DUST_TOKEN_SIMULATION_FEED_PATH: feedPath },
    });

    expect(quoteCalls).toEqual([]);
    expect(result.preview.steps).toEqual([]);
    expect(result.preview.skipped).toEqual([
      expect.objectContaining({
        symbol: "LINEA",
        code: "risk",
        reason: "Risk level spam is not executable by default",
      }),
    ]);
  });

  it("blocks quotes when unsafe simulation contradicts a safe feed label", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-contradictory-simulation-feed-"));
    const feedPath = join(dir, "feed.json");
    writeFileSync(feedPath, JSON.stringify([
      {
        chainId: 59144,
        token: lineaToken,
        level: "safe",
        reasons: ["External feed label says safe"],
        simulation: { honeypot: true },
      },
    ]), "utf8");
    const quoteCalls: string[] = [];

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: { ...defaultSettings(), minNetProfitUsd: "0" },
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async () => {
          quoteCalls.push("quoteSwap");
          throw new Error("quoteSwap should not run when simulation contradicts safe label");
        },
      }),
      tokenRegistry: tokenRegistry(),
      env: { SWEEP_DUST_TOKEN_SAFETY_FEED_PATH: feedPath },
    });

    expect(quoteCalls).toEqual([]);
    expect(result.preview.steps).toEqual([]);
    expect(result.preview.skipped).toEqual([
      expect.objectContaining({
        symbol: "LINEA",
        code: "risk",
        reason: "Risk level unsellable is not executable by default",
      }),
    ]);
  });

  it("surfaces safe executable quote failure reasons in skipped preview items", async () => {
    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: { ...defaultSettings(), minNetProfitUsd: "0" },
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async () => {
          throw new Error("MetaMask quote timeout");
        },
      }),
      tokenRegistry: tokenRegistry(),
    });

    expect(result.preview.steps).toEqual([]);
    expect(result.preview.skipped).toEqual([
      expect.objectContaining({
        code: "no_quote",
        reason: "Quote unavailable: MetaMask quote timeout",
        diagnosticCode: "no_quote_agent_wallet_timeout",
      }),
    ]);
  });

  it("redacts unsafe executable quote failure reasons in skipped preview items", async () => {
    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: { ...defaultSettings(), minNetProfitUsd: "0" },
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async () => {
          throw new Error("raw stdout mnemonic alpha hunter2");
        },
      }),
      tokenRegistry: tokenRegistry(),
    });

    expect(result.preview.steps).toEqual([]);
    expect(result.preview.skipped).toEqual([
      expect.objectContaining({
        code: "no_quote",
        reason: "Quote unavailable: MetaMask Agent Wallet quote failed",
        diagnosticCode: "no_quote_agent_wallet_failed",
      }),
    ]);
    expect(JSON.stringify(result.preview.skipped)).not.toContain("hunter2");
    expect(JSON.stringify(result.preview.skipped)).not.toContain("mnemonic");
  });

  it("discards a quote when the active Agent Wallet changes during submission", async () => {
    const changedAccount = "0x2222222222222222222222222222222222222222" as HexAddress;
    let activeAccount = userAccount;
    const defaultWallet = fakeAgentWallet();
    const quoteSwap = vi.fn(async (quoteInput: Parameters<AgentWalletAdapter["quoteSwap"]>[0]) => {
      activeAccount = changedAccount;
      return defaultWallet.quoteSwap(quoteInput);
    });
    const executeQuote = vi.fn(defaultWallet.executeQuote);

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: { ...defaultSettings(), minNetProfitUsd: "0" },
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      agentWallet: fakeAgentWallet({
        walletAddress: async () => activeAccount,
        quoteSwap,
        executeQuote,
      }),
      tokenRegistry: tokenRegistry(),
    });

    expect(quoteSwap).toHaveBeenCalledTimes(1);
    expect(executeQuote).not.toHaveBeenCalled();
    expect(result.plan.steps).toEqual([]);
    expect(result.preview.steps).toEqual([]);
    expect(result.preview.skipped).toEqual([
      expect.objectContaining({
        code: "no_quote",
        reason: "Quote unavailable: Active Agent Wallet account changed during quote submission",
        diagnosticCode: "no_quote_agent_wallet_failed",
      }),
    ]);
    const serialized = JSON.stringify(result.preview.skipped);
    expect(serialized).not.toContain(userAccount);
    expect(serialized).not.toContain(changedAccount);
  });

  it("maps Agent Wallet quote output without a handle to a bounded diagnostic", async () => {
    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: { ...defaultSettings(), minNetProfitUsd: "0" },
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async () => {
          throw new SweepDustError("MetaMask Agent Wallet quote output did not include quoteId", "AGENT_WALLET_PARSE_FAILED", {
            stdout: "ok: true\nexpectedOutputAmount: 1",
          });
        },
      }),
      tokenRegistry: tokenRegistry(),
    });

    expect(result.preview.steps).toEqual([]);
    expect(result.preview.skipped).toEqual([
      expect.objectContaining({
        code: "no_quote",
        reason: "Quote unavailable: MetaMask Agent Wallet quote handle missing",
        diagnosticCode: "no_quote_agent_wallet_quote_handle_missing",
      }),
    ]);
    expect(JSON.stringify(result.preview.skipped)).not.toContain("expectedOutputAmount");
  });

  it("maps Agent Wallet cannot-sell quote failures to a bounded skipped diagnostic", async () => {
    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: { ...defaultSettings(), minNetProfitUsd: "0" },
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async () => {
          throw new SweepDustError("MetaMask Agent Wallet command failed", "AGENT_WALLET_COMMAND_FAILED", {
            stderr: "code: CANNOT_SELL\nmessage: Provider says cannot sell token 0x00000000000000000000000000000000000000aa\nquoteId: quote-secret",
            stdout: "",
            exitCode: 1,
          });
        },
      }),
      tokenRegistry: tokenRegistry(),
    });

    expect(result.preview.steps).toEqual([]);
    expect(result.preview.skipped).toEqual([
      expect.objectContaining({
        code: "no_quote",
        reason: "Quote unavailable: MetaMask Agent Wallet reports asset cannot be sold",
        diagnosticCode: "no_quote_agent_wallet_cannot_sell",
      }),
    ]);
    const serialized = JSON.stringify(result.preview.skipped);
    expect(serialized).not.toContain("quote-secret");
    expect(serialized).not.toContain("0x00000000000000000000000000000000000000aa");
  });


  it("maps Agent Wallet quote validation command failures to a bounded diagnostic", async () => {
    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: { ...defaultSettings(), minNetProfitUsd: "0" },
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async () => {
          throw new SweepDustError("MetaMask Agent Wallet command failed", "AGENT_WALLET_COMMAND_FAILED", {
            stderr: "HTTP 400 bad request: validation failed",
            stdout: "",
            exitCode: 1,
          });
        },
      }),
      tokenRegistry: tokenRegistry(),
    });

    expect(result.preview.steps).toEqual([]);
    expect(result.preview.skipped).toEqual([
      expect.objectContaining({
        code: "no_quote",
        reason: "Quote unavailable: MetaMask Agent Wallet validation failed",
        diagnosticCode: "no_quote_agent_wallet_validation_failed",
      }),
    ]);
    expect(JSON.stringify(result.preview.skipped)).not.toContain("HTTP 400");
  });


  it("maps Agent Wallet NO_QUOTES command failures to a bounded liquidity diagnostic", async () => {
    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: { ...defaultSettings(), minNetProfitUsd: "0" },
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async () => {
          throw new SweepDustError("MetaMask Agent Wallet command failed", "AGENT_WALLET_COMMAND_FAILED", {
            stderr: "code: NO_QUOTES\nmessage: No swap quotes returned for this request.",
            stdout: "",
            exitCode: 1,
          });
        },
      }),
      tokenRegistry: tokenRegistry(),
    });

    expect(result.preview.steps).toEqual([]);
    expect(result.preview.skipped).toEqual([
      expect.objectContaining({
        code: "no_quote",
        reason: "Quote unavailable: MetaMask Agent Wallet liquidity unavailable",
        diagnosticCode: "no_quote_liquidity_unavailable",
        diagnosticDetails: {
          agentWalletQuoteCommandFailureShape: "exit.positive.public_code.liquidity_unavailable",
        },
      }),
    ]);
    expect(JSON.stringify(result.preview.skipped)).not.toContain("NO_QUOTES");
  });

  it("keeps structured quote codes authoritative in public diagnostics", async () => {
    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: { ...defaultSettings(), minNetProfitUsd: "0" },
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async () => {
          throw new SweepDustError("MetaMask Agent Wallet command failed", "AGENT_WALLET_COMMAND_FAILED", {
            stderr: "code: AUTH_ERROR\nmessage: insufficient funds for gas\nquoteId: quote-secret",
          });
        },
      }),
      tokenRegistry: tokenRegistry(),
    });

    expect(result.preview.steps).toEqual([]);
    expect(result.preview.skipped).toEqual([
      expect.objectContaining({
        code: "no_quote",
        reason: "Quote unavailable: MetaMask Agent Wallet unavailable",
        diagnosticCode: "no_quote_agent_wallet_unavailable",
      }),
    ]);
    expect(JSON.stringify(result.preview)).not.toContain("insufficient funds");
    expect(JSON.stringify(result.preview)).not.toContain("quote-secret");
  });

  it("maps unclassified Agent Wallet command quote failures to a bounded diagnostic", async () => {
    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: { ...defaultSettings(), minNetProfitUsd: "0" },
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async () => {
          throw new SweepDustError("MetaMask Agent Wallet command failed", "AGENT_WALLET_COMMAND_FAILED", {
            stderr: "unexpected provider failure\nquoteId: quote-secret\nprivate key hunter2",
          });
        },
      }),
      tokenRegistry: tokenRegistry(),
    });

    expect(result.preview.steps).toEqual([]);
    expect(result.preview.skipped).toEqual([
      expect.objectContaining({
        code: "no_quote",
        reason: "Quote unavailable: MetaMask Agent Wallet command failed",
        diagnosticCode: "no_quote_agent_wallet_command_failed",
      }),
    ]);
    expect(JSON.stringify(result.preview)).not.toContain("quote-secret");
    expect(JSON.stringify(result.preview)).not.toContain("hunter2");
  });

  it("returns a partial Preview when the read-only quote budget is exhausted", async () => {
    let quoteCalls = 0;
    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: { ...defaultSettings(), minNetProfitUsd: "0" },
      nowUnixSeconds: 1_000,
      previewDeadlineMilliseconds: 100,
      nowMilliseconds: () => 100,
      scanner: scanner([lineaBalance()]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async () => {
          quoteCalls += 1;
          throw new Error("quote should not start after the Preview deadline");
        },
      }),
      tokenRegistry: tokenRegistry(),
    });

    expect(quoteCalls).toBe(0);
    expect(result.preview.steps).toEqual([]);
    expect(result.preview.skipped).toEqual([expect.objectContaining({
      code: "no_quote",
      diagnosticCode: "preview_deadline",
      reason: "Preview quote time budget reached; refine the selection or retry a fresh Preview",
    })]);
  });

  it("retains quotes completed before the deadline and blocks only remaining candidates", async () => {
    let nowMilliseconds = 99;
    let quoteCalls = 0;
    const quotedAgentWallet = fakeAgentWallet();
    const secondToken = "0x00000000000000000000000000000000000000bb" as const;
    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        sourceChainIds: [59144],
        destinationChainId: 59144,
        minNetProfitUsd: "0",
      },
      nowUnixSeconds: 1_000,
      previewDeadlineMilliseconds: 100,
      nowMilliseconds: () => nowMilliseconds,
      env: { SWEEP_DUST_QUOTE_CONCURRENCY: "1" },
      onPreviewProgress: (event) => {
        if (event.stage === "quoting" && event.completedCandidateCount === 1) {
          nowMilliseconds = 100;
        }
      },
      scanner: scanner([
        lineaBalance(),
        lineaBalance({ token: secondToken, symbol: "LINEA2", balanceRaw: 1n, humanAmount: "0.000000000000000001" }),
      ]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async (input) => {
          quoteCalls += 1;
          return quotedAgentWallet.quoteSwap(input);
        },
      }),
      tokenRegistry: tokenRegistry([tokenRegistryEntry({ token: secondToken, symbol: "LINEA2" })]),
    });

    expect(quoteCalls).toBe(1);
    expect(result.preview.steps).toHaveLength(1);
    expect(result.preview.skipped).toContainEqual(expect.objectContaining({
      code: "no_quote",
      reason: "Preview quote time budget reached; refine the selection or retry a fresh Preview",
    }));
  });

  it("aborts in-flight quotes at the remaining Preview deadline and does not launch queued candidates", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    try {
      const quoteSignals: AbortSignal[] = [];
      let quoteCalls = 0;
      let resolveQuotesStarted!: () => void;
      const quotesStarted = new Promise<void>((resolve) => {
        resolveQuotesStarted = resolve;
      });
      const tokenAddresses = Array.from({ length: 6 }, (_, index) =>
        `0x${(index + 1).toString(16).padStart(40, "0")}` as HexAddress
      );
      const sourceChainIds = tokenAddresses.map((_token, index) => index < 3 ? 59144 : 42161);
      const startedSourceChainIds: number[] = [];
      const resultPromise = runSweepPipeline({
        mode: "quote",
        allowDemoAccount: false,
        includeRaw: false,
        waitForMfa: false,
        settings: {
          ...defaultSettings(),
          sourceChainIds: [59144, 42161],
          destinationChainId: 59144,
          minNetProfitUsd: "0",
        },
        nowUnixSeconds: 1_000,
        previewDeadlineMilliseconds: 100,
        nowMilliseconds: Date.now,
        env: { SWEEP_DUST_QUOTE_CONCURRENCY: "2" },
        scanner: scanner(tokenAddresses.map((token, index) => lineaBalance({
          chainId: sourceChainIds[index]!,
          token,
          symbol: `LINEA${index + 1}`,
          balanceRaw: BigInt(index + 1),
          humanAmount: `0.00000000000000000${index + 1}`,
        }))),
        agentWallet: fakeAgentWallet({
          quoteSwap: async (input, options) => {
            quoteCalls += 1;
            startedSourceChainIds.push(input.fromChainId);
            if (options?.signal) {
              quoteSignals.push(options.signal);
            }
            if (quoteCalls === 2) {
              resolveQuotesStarted();
            }
            return new Promise<AgentWalletQuote>(() => undefined);
          },
        }),
        tokenRegistry: tokenRegistry(tokenAddresses.map((token, index) => tokenRegistryEntry({
          chainId: sourceChainIds[index]!,
          token,
          symbol: `LINEA${index + 1}`,
        }))),
      });

      await quotesStarted;
      expect(quoteCalls).toBe(2);
      expect(startedSourceChainIds).toEqual([59144, 42161]);
      expect(quoteSignals).toHaveLength(2);
      expect(quoteSignals.every((signal) => !signal.aborted)).toBe(true);

      await vi.advanceTimersByTimeAsync(100);
      const result = await resultPromise;

      expect(quoteSignals).toHaveLength(2);
      expect(quoteSignals.every((signal) => signal.aborted)).toBe(true);
      expect(result.preview.steps).toEqual([]);
      expect(result.preview.skipped).toHaveLength(6);
      expect(result.preview.skipped.map((skip) => skip.token)).toEqual(tokenAddresses);
      expect(result.preview.skipped.map((skip) => ({
        code: skip.code,
        diagnosticCode: skip.diagnosticCode,
        reason: skip.reason,
      }))).toEqual(tokenAddresses.map(() => ({
        code: "no_quote",
        diagnosticCode: "preview_deadline",
        reason: "Preview quote time budget reached; refine the selection or retry a fresh Preview",
      })));
    } finally {
      vi.useRealTimers();
    }
  });

  it("aborts in-flight adaptive evidence lookups and classifies queued assets at the Preview deadline", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const cancellation = new AbortController();
    const providerSignals: AbortSignal[] = [];
    let providerCalls = 0;
    let quoteCalls = 0;
    let resolveProvidersStarted!: () => void;
    const providersStarted = new Promise<void>((resolve) => {
      resolveProvidersStarted = resolve;
    });
    const tokenAddresses = Array.from({ length: 5 }, (_, index) =>
      `0x${(index + 101).toString(16).padStart(40, "0")}` as HexAddress
    );
    const resultPromise = runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        sourceChainIds: [59144],
        destinationChainId: 59144,
        riskMode: "include-unknown",
        minNetProfitUsd: "0",
      },
      nowUnixSeconds: 1_000,
      previewDeadlineMilliseconds: 100,
      nowMilliseconds: Date.now,
      abortSignal: cancellation.signal,
      scanner: scanner(tokenAddresses.map((token, index) => unknownBalance({
        token,
        symbol: `UNKNOWN${index + 1}`,
        decimals: 6,
        balanceRaw: BigInt(index + 1),
        humanAmount: `0.00000${index + 1}`,
        usdValue: "0.01",
      }))),
      agentWallet: fakeAgentWallet({
        quoteSwap: async () => {
          quoteCalls += 1;
          throw new Error("quote must not start after adaptive evidence exhausts the Preview budget");
        },
      }),
      tokenRegistry: [],
      env: {
        SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "true",
        SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
        SWEEP_DUST_ADAPTIVE_ADMISSION_CONCURRENCY: "2",
        SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT:
          "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
      },
      adaptiveAdmissionProviderFetch: async (_url, options) => {
        providerCalls += 1;
        if (options.signal) {
          providerSignals.push(options.signal);
        }
        if (providerCalls === 4) {
          resolveProvidersStarted();
        }
        return new Promise(() => undefined);
      },
    });

    try {
      await providersStarted;
      expect(providerCalls).toBe(4);
      expect(providerSignals).toHaveLength(4);
      expect(providerSignals.every((signal) => !signal.aborted)).toBe(true);

      await vi.advanceTimersByTimeAsync(100);
      const result = await resultPromise;

      expect(providerCalls).toBe(4);
      expect(providerSignals.every((signal) => signal.aborted)).toBe(true);
      expect(quoteCalls).toBe(0);
      expect(result.preview.steps).toEqual([]);
      expect(result.preview.skipped.map((skip) => skip.token)).toEqual(tokenAddresses);
      expect(result.preview.skipped.every((skip) =>
        skip.diagnosticCode === "preview_deadline" &&
        skip.reason === "Preview quote time budget reached; refine the selection or retry a fresh Preview"
      )).toBe(true);
    } finally {
      cancellation.abort();
      await resultPromise.catch(() => undefined);
      vi.useRealTimers();
    }
  });

  it("does not launch GoPlus safety or adaptive providers after the Preview deadline", async () => {
    let providerCalls = 0;
    let quoteCalls = 0;
    const token = unknownBalance({
      token: "0x00000000000000000000000000000000000000dd",
      symbol: "UNKNOWN",
      decimals: 6,
      balanceRaw: 1n,
      humanAmount: "0.000001",
      usdValue: "0.01",
    });

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        riskMode: "include-unknown",
        minNetProfitUsd: "0",
      },
      nowUnixSeconds: 1_000,
      previewDeadlineMilliseconds: 100,
      nowMilliseconds: () => 100,
      scanner: scanner([token]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async () => {
          quoteCalls += 1;
          throw new Error("quote must not start after the Preview deadline");
        },
      }),
      tokenRegistry: [],
      env: {
        SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "true",
        SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
        SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT:
          "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
        SWEEP_DUST_GOPLUS_TOKEN_SECURITY_ENABLED: "true",
        SWEEP_DUST_GOPLUS_API_TOKEN: "unit-test-token",
      },
      adaptiveAdmissionProviderFetch: async () => {
        providerCalls += 1;
        throw new Error("provider must not start after the Preview deadline");
      },
    });

    expect(providerCalls).toBe(0);
    expect(quoteCalls).toBe(0);
    expect(result.preview.steps).toEqual([]);
    expect(result.preview.skipped).toEqual([expect.objectContaining({
      token: token.token,
      diagnosticCode: "preview_deadline",
      reason: "Preview quote time budget reached; refine the selection or retry a fresh Preview",
    })]);
  });

  it("classifies quote failures caused by missing native gas without leaking CLI diagnostics", async () => {
    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: { ...defaultSettings(), minNetProfitUsd: "0" },
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async () => {
          throw new SweepDustError("MetaMask Agent Wallet command failed", "AGENT_WALLET_COMMAND_FAILED", {
            stderr: "insufficient funds for gas * price + value\nquoteId: quote-secret\nprivate key hunter2",
          });
        },
      }),
      tokenRegistry: tokenRegistry(),
    });

    expect(result.preview.steps).toEqual([]);
    expect(result.preview.skipped).toEqual([
      expect.objectContaining({
        code: "no_quote",
        reason: "Quote unavailable: insufficient_native_gas",
        diagnosticCode: "no_quote_insufficient_native_gas",
      }),
    ]);
    expect(JSON.stringify(result.preview)).not.toContain("quote-secret");
    expect(JSON.stringify(result.preview)).not.toContain("hunter2");
  });

  it("plans a native gas top-up and retries a dust quote once after insufficient native gas", async () => {
    const quoteCalls: unknown[] = [];
    const wallet = fakeAgentWallet({
      quoteSwap: async (input): Promise<AgentWalletQuote> => {
        quoteCalls.push(input);
        if (input.fromSymbol === "ARB" && quoteCalls.length === 1) {
          throw new SweepDustError("MetaMask Agent Wallet command failed", "AGENT_WALLET_COMMAND_FAILED", {
            stderr: "insufficient funds for gas * price + value\nquoteId: quote-secret\nprivate key hunter2",
          });
        }
        if (input.fromSymbol === "ETH" && input.toSymbol === "ETH") {
          return {
            quoteId: "quote-gas-top-up",
            fromSymbol: input.fromSymbol,
            toSymbol: input.toSymbol,
            fromChainId: input.fromChainId,
            toChainId: input.toChainId,
            amount: input.amount,
            raw: `quote:
  destAssetAmount: "250000000000000"
  minDestAssetAmount: "240000000000000"
  feeData:
    metabridge:
      usd: "0.02"
`,
          };
        }

        return {
          quoteId: "quote-dust-retry",
          fromSymbol: input.fromSymbol,
          toSymbol: input.toSymbol,
          fromChainId: input.fromChainId,
          toChainId: input.toChainId,
          amount: input.amount,
          raw: `quote:
  destAssetAmount: "1000000000000000"
  minDestAssetAmount: "990000000000000"
  feeData:
    metabridge:
      usd: "0.03"
`,
        };
      },
    });

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        sourceChainIds: [42161],
        destinationChainId: 59144,
        minNetProfitUsd: "0",
        nativeGasReserveUsd: "0.75",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([arbBalance()], [
        nativeBalance({ chainId: 42161, amount: "0", usdValue: "0" }),
        nativeBalance({ chainId: 59144, amount: "0.01", usdValue: "20" }),
      ]),
      agentWallet: wallet,
      tokenRegistry: tokenRegistry([
        {
          chainId: 42161,
          token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
          symbol: "ARB",
          decimals: 18,
        },
      ]),
    });

    expect(result.preview.steps).toEqual([
      expect.objectContaining({
        type: "gas_top_up",
        quoteId: "quote-gas-top-up",
        sourceChainId: 59144,
        destinationChainId: 42161,
      }),
      expect.objectContaining({
        type: "bridge",
        quoteId: "quote-dust-retry",
        sellSymbol: "ARB",
      }),
    ]);
    expect(result.preview.steps[0]).toMatchObject({
      type: "gas_top_up",
      nativeGasTopUp: {
        currentUsdValue: "0",
        reserveUsd: "0.78",
        postExecutionReserveUsd: "0.75",
        dependentFeesUsd: "0.03",
        reserveShortfallUsd: "0.78",
        safetyBufferBps: 2500,
        bufferedTopUpUsd: "0.975",
        countsTowardTotalUsd: true,
        countsTowardFeeUsd: true,
      },
    });    expect(result.preview.skipped).toEqual([]);
    expect(quoteCalls).toEqual(expect.arrayContaining([
      expect.objectContaining({ fromSymbol: "ARB", fromChainId: 42161 }),
      expect.objectContaining({ fromSymbol: "ETH", toSymbol: "ETH", fromChainId: 59144, toChainId: 42161, amount: "0.00046875" }),
      expect.objectContaining({ fromSymbol: "ETH", toSymbol: "ETH", fromChainId: 42161, toChainId: 59144, amount: "0.00099" }),
      expect.objectContaining({ fromSymbol: "ETH", toSymbol: "ETH", fromChainId: 59144, toChainId: 42161, amount: "0.0004875" }),
    ]));
    expect(JSON.stringify(result.preview)).not.toContain("quote-secret");
    expect(JSON.stringify(result.preview)).not.toContain("hunter2");
  });

  it("does not start the dust retry when the Preview budget expires after native gas top-up quoting", async () => {
    let clockReads = 0;
    const quoteCalls: Array<Parameters<AgentWalletAdapter["quoteSwap"]>[0]> = [];
    const wallet = fakeAgentWallet({
      quoteSwap: async (input): Promise<AgentWalletQuote> => {
        quoteCalls.push(input);
        if (input.fromSymbol === "ARB") {
          throw new SweepDustError("MetaMask Agent Wallet command failed", "AGENT_WALLET_COMMAND_FAILED", {
            stderr: "insufficient funds for gas * price + value\nquoteId: quote-secret\nprivate key hunter2",
          });
        }
        return {
          quoteId: "quote-gas-top-up",
          fromSymbol: input.fromSymbol,
          toSymbol: input.toSymbol,
          fromChainId: input.fromChainId,
          toChainId: input.toChainId,
          amount: input.amount,
          raw: `quote:
  destAssetAmount: "250000000000000"
  minDestAssetAmount: "240000000000000"
  feeData:
    metabridge:
      usd: "0.02"
`,
        };
      },
    });

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        sourceChainIds: [42161],
        destinationChainId: 59144,
        minNetProfitUsd: "0",
        nativeGasReserveUsd: "0.75",
      },
      nowUnixSeconds: 1_000,
      previewDeadlineMilliseconds: 100,
      nowMilliseconds: () => clockReads++ < 5 ? 99 : 100,
      scanner: scanner([arbBalance()], [
        nativeBalance({ chainId: 42161, amount: "0", usdValue: "0" }),
        nativeBalance({ chainId: 59144, amount: "0.01", usdValue: "20" }),
      ]),
      agentWallet: wallet,
      tokenRegistry: tokenRegistry([{
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        symbol: "ARB",
        decimals: 18,
      }]),
    });

    expect(quoteCalls.filter((input) => input.fromSymbol === "ARB")).toHaveLength(1);
    expect(result.preview.steps).toEqual([]);
    expect(result.preview.skipped).toEqual([expect.objectContaining({
      code: "no_quote",
      diagnosticCode: "preview_deadline",
      reason: "Preview quote time budget reached; refine the selection or retry a fresh Preview",
    })]);
    expect(JSON.stringify(result.preview)).not.toContain("quote-secret");
    expect(JSON.stringify(result.preview)).not.toContain("hunter2");
  });

  it("keeps per-chain-native insufficient gas failures local instead of planning cross-chain gas top-ups", async () => {
    const quoteCalls: unknown[] = [];
    const {
      destinationChainId: _destinationChainId,
      destinationSymbol: _destinationSymbol,
      ...settingsWithoutDestination
    } = defaultSettings();
    const wallet = fakeAgentWallet({
      quoteSwap: async (input): Promise<AgentWalletQuote> => {
        quoteCalls.push(input);
        if (input.fromSymbol === "ETH" && input.toSymbol === "ETH") {
          throw new Error("per-chain-native must not quote a cross-chain native gas top-up");
        }
        throw new SweepDustError("MetaMask Agent Wallet command failed", "AGENT_WALLET_COMMAND_FAILED", {
          stderr: "insufficient funds for gas * price + value\nquoteId: quote-secret\nprivate key hunter2",
        });
      },
    });

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...settingsWithoutDestination,
        sweepMode: "per-chain-native",
        sourceChainIds: [42161],
        minNetProfitUsd: "0",
        nativeGasReserveUsd: "0.75",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([arbBalance()], [
        nativeBalance({ chainId: 42161, amount: "0", usdValue: "0" }),
        nativeBalance({ chainId: 59144, amount: "0.01", usdValue: "20" }),
        nativeBalance({ chainId: 8453, amount: "0.02", usdValue: "40" }),
      ]),
      agentWallet: wallet,
      tokenRegistry: tokenRegistry([{
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        symbol: "ARB",
        decimals: 18,
      }]),
    });

    expect(result.preview.steps).toEqual([]);
    expect(result.preview.policyScope.sweepMode).toBe("per-chain-native");
    expect(result.preview.policyScope).not.toHaveProperty("destinationChainId");
    expect(result.preview.policyScope).not.toHaveProperty("destinationSymbol");
    expect(result.preview.skipped).toEqual([
      expect.objectContaining({
        chainId: 42161,
        symbol: "ARB",
        code: "no_quote",
        reason: "Quote unavailable: insufficient_native_gas",
        diagnosticCode: "no_quote_insufficient_native_gas",
      }),
    ]);
    expect(quoteCalls).toEqual([
      expect.objectContaining({
        fromSymbol: "ARB",
        toSymbol: "ETH",
        fromChainId: 42161,
        toChainId: 42161,
      }),
    ]);
    expect(JSON.stringify(result.preview)).not.toContain("quote-secret");
    expect(JSON.stringify(result.preview)).not.toContain("hunter2");
  });

  it("quotes a native gas top-up before dust execution when a source chain is underfunded", async () => {
    const quoteCalls: unknown[] = [];
    const wallet = fakeAgentWallet({
      quoteSwap: async (input): Promise<AgentWalletQuote> => {
        quoteCalls.push(input);
        if (input.fromSymbol === "ETH" && input.toSymbol === "ETH") {
          return {
            quoteId: "quote-gas-top-up",
            fromSymbol: input.fromSymbol,
            toSymbol: input.toSymbol,
            fromChainId: input.fromChainId,
            toChainId: input.toChainId,
            amount: input.amount,
            raw: `quote:
  destAssetAmount: "250000000000000"
  minDestAssetAmount: "240000000000000"
  feeData:
    metabridge:
      usd: "0.02"
`,
          };
        }

        return {
          quoteId: "quote-dust",
          fromSymbol: input.fromSymbol,
          toSymbol: input.toSymbol,
          fromChainId: input.fromChainId,
          toChainId: input.toChainId,
          amount: input.amount,
          raw: `quote:
  destAssetAmount: "1000000000000000"
  minDestAssetAmount: "990000000000000"
  feeData:
    metabridge:
      usd: "0.03"
`,
        };
      },
    });

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        sourceChainIds: [42161],
        destinationChainId: 59144,
        minNetProfitUsd: "0",
        nativeGasReserveUsd: "0.75",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([arbBalance()], [
        nativeBalance({ chainId: 42161, amount: "0", usdValue: "0" }),
        nativeBalance({ chainId: 59144, amount: "0.01", usdValue: "20" }),
      ]),
      agentWallet: wallet,
      tokenRegistry: tokenRegistry([
        {
          chainId: 42161,
          token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
          symbol: "ARB",
          decimals: 18,
        },
      ]),
      env: { SWEEP_DUST_NATIVE_GAS_RESERVE_USD: "0.50" },
    });

    expect(result.preview.steps).toEqual([
      expect.objectContaining({
        type: "gas_top_up",
        sourceChainId: 59144,
        destinationChainId: 42161,
        sellSymbol: "ETH",
        sellAmountHuman: "0.0004875",
        estimatedUsdValue: "0.975",
        quoteId: "quote-gas-top-up",
      }),
      expect.objectContaining({
        type: "bridge",
        sellSymbol: "ARB",
        quoteId: "quote-dust",
      }),
    ]);
    expect(result.preview.totals).toMatchObject({
      grossUsd: "4",
      estimatedFeesUsd: "0.05",
    });
    expect(quoteCalls).toContainEqual(expect.objectContaining({
      fromSymbol: "ETH",
      toSymbol: "ETH",
      amount: "0.0004875",
      fromChainId: 59144,
      toChainId: 42161,
    }));
  });

  it("keeps gas top-up and dependent dust when deprecated total cap is low", async () => {
    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        sourceChainIds: [42161],
        destinationChainId: 59144,
        minNetProfitUsd: "0",
        maxTotalSweepUsd: "4.5",
        nativeGasReserveUsd: "0.50",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([arbBalance()], [
        nativeBalance({ chainId: 42161, amount: "0", usdValue: "0" }),
        nativeBalance({ chainId: 59144, amount: "0.01", usdValue: "20" }),
      ]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async (input): Promise<AgentWalletQuote> => ({
          quoteId: input.fromSymbol === "ETH" ? "quote-top-up" : "quote-dust",
          fromSymbol: input.fromSymbol,
          toSymbol: input.toSymbol,
          fromChainId: input.fromChainId,
          toChainId: input.toChainId,
          amount: input.amount,
          raw: `quote:
  destAssetAmount: "1000000000000000"
  minDestAssetAmount: "990000000000000"
  feeData:
    route:
      usd: "${input.fromSymbol === "ETH" ? "0.02" : "0.03"}"
`,
        }),
      }),
      tokenRegistry: tokenRegistry([{
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        symbol: "ARB",
        decimals: 18,
      }]),
    });

    expect(result.preview.steps.map((step) => step.type)).toEqual(["gas_top_up", "bridge"]);
    expect(result.preview.skipped).toEqual([]);
  });

  it("requotes a small gas shortfall when the initial safety buffer is below the top-up route fee", async () => {
    const topUpAmounts: string[] = [];
    const wallet = fakeAgentWallet({
      quoteSwap: async (input): Promise<AgentWalletQuote> => {
        if (input.fromSymbol === "ETH" && input.toChainId === 42161) {
          topUpAmounts.push(input.amount);
        }
        return {
          quoteId: input.fromSymbol === "ETH" ? `quote-top-up-${topUpAmounts.length}` : "quote-dust",
          fromSymbol: input.fromSymbol,
          toSymbol: input.toSymbol,
          fromChainId: input.fromChainId,
          toChainId: input.toChainId,
          amount: input.amount,
          raw: `quote:
  destAssetAmount: "1000000000000000"
  minDestAssetAmount: "990000000000000"
  feeData:
    route:
      usd: "${input.fromSymbol === "ETH" ? "0.02" : "0.03"}"
`,
        };
      },
    });
    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        sourceChainIds: [42161],
        destinationChainId: 59144,
        minNetProfitUsd: "0",
        nativeGasReserveUsd: "0.50",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([arbBalance()], [
        nativeBalance({ chainId: 42161, amount: "0.00026", usdValue: "0.52" }),
        nativeBalance({ chainId: 59144, amount: "0.01", usdValue: "20" }),
      ]),
      agentWallet: wallet,
      tokenRegistry: tokenRegistry([{
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        symbol: "ARB",
        decimals: 18,
      }]),
    });

    expect(topUpAmounts).toEqual(["0.00000625", "0.00001875"]);
    expect(result.preview.steps[0]).toMatchObject({
      type: "gas_top_up",
      estimatedUsdValue: "0.0375",
      nativeGasTopUp: {
        currentUsdValue: "0.52",
        reserveUsd: "0.53",
        postExecutionReserveUsd: "0.50",
        dependentFeesUsd: "0.03",
        reserveShortfallUsd: "0.01",
        bufferedTopUpUsd: "0.0375",
      },
    });
  });

  it("falls back to a non-destination funding chain for native gas top-up when destination native gas is too low", async () => {
    const quoteCalls: unknown[] = [];
    const wallet = fakeAgentWallet({
      quoteSwap: async (input): Promise<AgentWalletQuote> => {
        quoteCalls.push(input);
        if (input.fromSymbol === "ETH" && input.toSymbol === "ETH") {
          return {
            quoteId: "quote-base-gas-top-up",
            fromSymbol: input.fromSymbol,
            toSymbol: input.toSymbol,
            fromChainId: input.fromChainId,
            toChainId: input.toChainId,
            amount: input.amount,
            raw: `quote:
  destAssetAmount: "250000000000000"
  minDestAssetAmount: "240000000000000"
  feeData:
    metabridge:
      usd: "0.02"
`,
          };
        }

        return {
          quoteId: "quote-dust",
          fromSymbol: input.fromSymbol,
          toSymbol: input.toSymbol,
          fromChainId: input.fromChainId,
          toChainId: input.toChainId,
          amount: input.amount,
          raw: `quote:
  destAssetAmount: "1000000000000000"
  minDestAssetAmount: "990000000000000"
  feeData:
    metabridge:
      usd: "0.03"
`,
        };
      },
    });

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        sourceChainIds: [42161, 8453],
        destinationChainId: 59144,
        minNetProfitUsd: "0",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([arbBalance()], [
        nativeBalance({ chainId: 42161, amount: "0", usdValue: "0" }),
        nativeBalance({ chainId: 59144, amount: "0.00001", usdValue: "0.02" }),
        nativeBalance({ chainId: 8453, amount: "0.02", usdValue: "40" }),
      ]),
      agentWallet: wallet,
      tokenRegistry: tokenRegistry([
        {
          chainId: 42161,
          token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
          symbol: "ARB",
          decimals: 18,
        },
      ]),
      env: { SWEEP_DUST_NATIVE_GAS_RESERVE_USD: "0.50" },
    });

    expect(result.preview.steps[0]).toEqual(expect.objectContaining({
      type: "gas_top_up",
      chainId: 8453,
      quoteId: "quote-base-gas-top-up",
    }));
    expect(quoteCalls).toContainEqual(expect.objectContaining({
      fromSymbol: "ETH",
      toSymbol: "ETH",
      amount: "0.00033125",
      fromChainId: 8453,
      toChainId: 42161,
    }));
  });

  it("uses planned destination native inflow to fund a later source-chain gas top-up", async () => {
    const quoteCalls: unknown[] = [];
    const wallet = fakeAgentWallet({
      quoteSwap: async (input): Promise<AgentWalletQuote> => {
        quoteCalls.push(input);
        if (input.fromSymbol === "ETH" && input.toSymbol === "ETH") {
          return {
            quoteId: "quote-destination-funded-gas-top-up",
            fromSymbol: input.fromSymbol,
            toSymbol: input.toSymbol,
            fromChainId: input.fromChainId,
            toChainId: input.toChainId,
            amount: input.amount,
            raw: `quote:
  destAssetAmount: "300000000000000"
  minDestAssetAmount: "290000000000000"
  feeData:
    metabridge:
      usd: "0.02"
`,
          };
        }

        return {
          quoteId: `quote-dust-${input.fromChainId}`,
          fromSymbol: input.fromSymbol,
          toSymbol: input.toSymbol,
          fromChainId: input.fromChainId,
          toChainId: input.toChainId,
          amount: input.amount,
          raw: `quote:
  destAssetAmount: "1000000000000000"
  minDestAssetAmount: "990000000000000"
  feeData:
    metabridge:
      usd: "0.03"
`,
        };
      },
    });

    const baseUsdcToken = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913" as HexAddress;
    const lineaUsdcToken = "0x176211869ca2b568f2a7d4ee941e073a821ee1ff" as HexAddress;

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        sourceChainIds: [8453, 59144],
        destinationChainId: 42161,
        minNetProfitUsd: "0",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([
        {
          chainId: 8453,
          token: baseUsdcToken,
          symbol: "USDC",
          decimals: 6,
          balanceRaw: 2_000_000n,
          humanAmount: "2",
          usdValue: "2",
          isDust: true,
        },
        {
          chainId: 59144,
          token: lineaUsdcToken,
          symbol: "USDC",
          decimals: 6,
          balanceRaw: 2_000_000n,
          humanAmount: "2",
          usdValue: "2",
          isDust: true,
        },
      ], [
        nativeBalance({ chainId: 8453, amount: "0.000265", usdValue: "0.53" }),
        nativeBalance({ chainId: 42161, amount: "0", usdValue: "0" }),
        nativeBalance({ chainId: 59144, amount: "0", usdValue: "0" }),
      ]),
      agentWallet: wallet,
      tokenRegistry: tokenRegistry([
        {
          chainId: 8453,
          token: baseUsdcToken,
          symbol: "USDC",
          decimals: 6,
        },
        {
          chainId: 59144,
          token: lineaUsdcToken,
          symbol: "USDC",
          decimals: 6,
        },
      ]),
      env: { SWEEP_DUST_NATIVE_GAS_RESERVE_USD: "0.50" },
    });

    expect(result.preview.steps).toEqual([
      expect.objectContaining({
        type: "bridge",
        sourceChainId: 8453,
        destinationChainId: 42161,
        sellSymbol: "USDC",
        quoteId: "quote-dust-8453",
      }),
      expect.objectContaining({
        type: "gas_top_up",
        sourceChainId: 42161,
        destinationChainId: 59144,
        sellSymbol: "ETH",
        sellAmountHuman: "0.000336294416243655",
        estimatedUsdValue: "0.6625",
        quoteId: "quote-destination-funded-gas-top-up",
      }),
      expect.objectContaining({
        type: "bridge",
        sourceChainId: 59144,
        destinationChainId: 42161,
        sellSymbol: "USDC",
        quoteId: "quote-dust-59144",
      }),
    ]);
    expect(result.preview.skipped).toEqual([]);
    expect(quoteCalls).toEqual(expect.arrayContaining([
      expect.objectContaining({ fromChainId: 8453, fromSymbol: "USDC", toChainId: 42161 }),
      expect.objectContaining({ fromChainId: 59144, fromSymbol: "USDC", toChainId: 42161 }),
      expect.objectContaining({ fromChainId: 8453, fromSymbol: "ETH", toChainId: 42161, amount: "0.00099" }),
      expect.objectContaining({ fromChainId: 59144, fromSymbol: "ETH", toChainId: 42161, amount: "0.00099" }),
      expect.objectContaining({
        fromChainId: 42161,
        toChainId: 59144,
        fromSymbol: "ETH",
        toSymbol: "ETH",
        amount: "0.000336294416243655",
      }),
    ]));
  });

  it("accounts for accepted native gas top-ups before funding another source chain", async () => {
    const wallet = fakeAgentWallet({
      quoteSwap: async (input): Promise<AgentWalletQuote> => {
        if (input.fromSymbol === "ETH" && input.toSymbol === "ETH") {
          return {
            quoteId: `quote-gas-top-up-${input.toChainId}`,
            fromSymbol: input.fromSymbol,
            toSymbol: input.toSymbol,
            fromChainId: input.fromChainId,
            toChainId: input.toChainId,
            amount: input.amount,
            raw: `quote:
  destAssetAmount: "250000000000000"
  minDestAssetAmount: "240000000000000"
  feeData:
    metabridge:
      usd: "0.02"
`,
          };
        }

        return {
          quoteId: `quote-dust-${input.fromChainId}`,
          fromSymbol: input.fromSymbol,
          toSymbol: input.toSymbol,
          fromChainId: input.fromChainId,
          toChainId: input.toChainId,
          amount: input.amount,
          raw: `quote:
  destAssetAmount: "1000000000000000"
  minDestAssetAmount: "990000000000000"
  feeData:
    metabridge:
      usd: "0.03"
`,
        };
      },
    });

    const baseUsdcToken = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913" as HexAddress;
    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        sourceChainIds: [42161, 8453],
        destinationChainId: 59144,
        minNetProfitUsd: "0",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([
        arbBalance(),
        {
          chainId: 8453,
          token: baseUsdcToken,
          symbol: "USDC",
          decimals: 6,
          balanceRaw: 4_000_000n,
          humanAmount: "4",
          usdValue: "4",
          isDust: true,
        },
      ], [
        nativeBalance({ chainId: 42161, amount: "0", usdValue: "0" }),
        nativeBalance({ chainId: 8453, amount: "0", usdValue: "0" }),
        nativeBalance({ chainId: 59144, amount: "0.00075", usdValue: "1.50" }),
      ]),
      agentWallet: wallet,
      tokenRegistry: tokenRegistry([
        {
          chainId: 42161,
          token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
          symbol: "ARB",
          decimals: 18,
        },
        {
          chainId: 8453,
          token: baseUsdcToken,
          symbol: "USDC",
          decimals: 6,
        },
      ]),
      env: { SWEEP_DUST_NATIVE_GAS_RESERVE_USD: "0.50" },
    });

    expect(result.preview.steps).toEqual([
      expect.objectContaining({
        type: "gas_top_up",
        sourceChainId: 59144,
        destinationChainId: 42161,
        quoteId: "quote-gas-top-up-42161",
      }),
      expect.objectContaining({
        type: "bridge",
        chainId: 42161,
        quoteId: "quote-dust-42161",
      }),
      expect.objectContaining({
        type: "gas_top_up",
        sourceChainId: 59144,
        destinationChainId: 8453,
        quoteId: "quote-gas-top-up-8453",
      }),
      expect.objectContaining({
        type: "bridge",
        chainId: 8453,
        quoteId: "quote-dust-8453",
      }),
    ]);
    expect(result.preview.skipped).toEqual([]);
  });

  it("does not bridge native surplus from a source chain already funding a gas top-up", async () => {
    const wallet = fakeAgentWallet({
      quoteSwap: async (input): Promise<AgentWalletQuote> => {
        if (input.fromSymbol === "ETH" && input.toSymbol === "ETH") {
          return {
            quoteId: `quote-native-${input.fromChainId}-${input.toChainId}-${input.amount}`,
            fromSymbol: input.fromSymbol,
            toSymbol: input.toSymbol,
            fromChainId: input.fromChainId,
            toChainId: input.toChainId,
            amount: input.amount,
            raw: `quote:
  destAssetAmount: "250000000000000"
  minDestAssetAmount: "240000000000000"
  feeData:
    metabridge:
      usd: "0.02"
`,
          };
        }

        return {
          quoteId: `quote-dust-${input.fromChainId}`,
          fromSymbol: input.fromSymbol,
          toSymbol: input.toSymbol,
          fromChainId: input.fromChainId,
          toChainId: input.toChainId,
          amount: input.amount,
          raw: `quote:
  destAssetAmount: "1000000000000000"
  minDestAssetAmount: "990000000000000"
  feeData:
    metabridge:
      usd: "0.03"
`,
        };
      },
    });

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        sourceChainIds: [42161, 8453],
        destinationChainId: 59144,
        minNetProfitUsd: "0",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([arbBalance()], [
        nativeBalance({ chainId: 42161, amount: "0", usdValue: "0" }),
        nativeBalance({ chainId: 59144, amount: "0.00001", usdValue: "0.02" }),
        nativeBalance({ chainId: 8453, amount: "0.001", usdValue: "2" }),
      ]),
      agentWallet: wallet,
      tokenRegistry: tokenRegistry([
        {
          chainId: 42161,
          token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
          symbol: "ARB",
          decimals: 18,
        },
      ]),
      env: { SWEEP_DUST_NATIVE_GAS_RESERVE_USD: "0.50" },
    });

    expect(result.preview.steps).toEqual([
      expect.objectContaining({
        type: "gas_top_up",
        sourceChainId: 8453,
        destinationChainId: 42161,
      }),
      expect.objectContaining({
        type: "bridge",
        chainId: 42161,
        quoteId: "quote-dust-42161",
      }),
    ]);
    expect(result.preview.skipped).toEqual([
      expect.objectContaining({
        chainId: 8453,
        symbol: "ETH",
        code: "policy",
        reason: "Native surplus bridge skipped because this chain is funding native gas top-ups",
      }),
    ]);
  });

  it("falls back when the preferred native gas top-up quote exceeds the fee cap", async () => {
    const quoteCalls: unknown[] = [];
    const wallet = fakeAgentWallet({
      quoteSwap: async (input): Promise<AgentWalletQuote> => {
        quoteCalls.push(input);
        if (input.fromSymbol === "ETH" && input.toSymbol === "ETH") {
          const fromDestination = input.fromChainId === 59144;
          return {
            quoteId: fromDestination ? "quote-linea-gas-top-up" : "quote-base-gas-top-up",
            fromSymbol: input.fromSymbol,
            toSymbol: input.toSymbol,
            fromChainId: input.fromChainId,
            toChainId: input.toChainId,
            amount: input.amount,
            raw: `quote:
  destAssetAmount: "250000000000000"
  minDestAssetAmount: "240000000000000"
  feeData:
    metabridge:
      usd: "${fromDestination ? "0.03" : "0.02"}"
`,
          };
        }

        return {
          quoteId: "quote-dust",
          fromSymbol: input.fromSymbol,
          toSymbol: input.toSymbol,
          fromChainId: input.fromChainId,
          toChainId: input.toChainId,
          amount: input.amount,
          raw: `quote:
  destAssetAmount: "1000000000000000"
  minDestAssetAmount: "990000000000000"
  feeData:
    metabridge:
      usd: "0.03"
`,
        };
      },
    });

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        sourceChainIds: [42161, 8453],
        destinationChainId: 59144,
        minNetProfitUsd: "0",
        nativeGasReserveUsd: "0.50",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([arbBalance()], [
        nativeBalance({ chainId: 42161, amount: "0", usdValue: "0" }),
        nativeBalance({ chainId: 59144, amount: "0.00059", usdValue: "1.18" }),
        nativeBalance({ chainId: 8453, amount: "0.02", usdValue: "40" }),
      ]),
      agentWallet: wallet,
      tokenRegistry: tokenRegistry([
        {
          chainId: 42161,
          token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
          symbol: "ARB",
          decimals: 18,
        },
      ]),
    });

    expect(result.preview.steps[0]).toEqual(expect.objectContaining({
      type: "gas_top_up",
      chainId: 8453,
      quoteId: "quote-base-gas-top-up",
    }));
    expect(quoteCalls).toEqual(expect.arrayContaining([
      expect.objectContaining({ fromChainId: 42161, fromSymbol: "ARB" }),
      expect.objectContaining({ fromChainId: 42161, fromSymbol: "ETH", toChainId: 59144, amount: "0.00099" }),
      expect.objectContaining({ fromChainId: 59144, fromSymbol: "ETH", toChainId: 42161 }),
      expect.objectContaining({ fromChainId: 8453, fromSymbol: "ETH", toChainId: 42161 }),
    ]));
  });

  it("classifies native gas top-up quote failures as quote-unavailable diagnostics", async () => {
    const wallet = fakeAgentWallet({
      quoteSwap: async (input): Promise<AgentWalletQuote> => {
        if (input.fromSymbol === "ETH" && input.toSymbol === "ETH") {
          throw new Error("bridge quote temporarily unavailable with internal id secret");
        }

        return {
          quoteId: "quote-dust",
          fromSymbol: input.fromSymbol,
          toSymbol: input.toSymbol,
          fromChainId: input.fromChainId,
          toChainId: input.toChainId,
          amount: input.amount,
          raw: `quote:
  destAssetAmount: "1000000000000000"
  minDestAssetAmount: "990000000000000"
  feeData:
    metabridge:
      usd: "0.03"
`,
        };
      },
    });

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        sourceChainIds: [42161],
        destinationChainId: 59144,
        minNetProfitUsd: "0",
        nativeGasReserveUsd: "0.50",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([arbBalance()], [
        nativeBalance({ chainId: 42161, amount: "0", usdValue: "0" }),
        nativeBalance({ chainId: 59144, amount: "0.01", usdValue: "20" }),
      ]),
      agentWallet: wallet,
      tokenRegistry: tokenRegistry([{
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        symbol: "ARB",
        decimals: 18,
      }]),
    });

    expect(result.preview.steps).toEqual([]);
    expect(result.preview.skipped).toEqual([
      expect.objectContaining({
        symbol: "ARB",
        code: "policy",
        diagnosticCode: "policy_native_gas_top_up_quote_unavailable",
        reason: "Quote unavailable: MetaMask Agent Wallet quote failed",
      }),
    ]);
    expect(JSON.stringify(result.preview)).not.toContain("internal id secret");
  });

  it("classifies native gas top-up funding reserve blockers separately", async () => {
    const wallet = fakeAgentWallet({
      quoteSwap: async (input): Promise<AgentWalletQuote> => {
        if (input.fromSymbol === "ETH" && input.toSymbol === "ETH") {
          return {
            quoteId: "quote-linea-gas-top-up",
            fromSymbol: input.fromSymbol,
            toSymbol: input.toSymbol,
            fromChainId: input.fromChainId,
            toChainId: input.toChainId,
            amount: input.amount,
            raw: `quote:
  destAssetAmount: "250000000000000"
  minDestAssetAmount: "240000000000000"
  feeData:
    metabridge:
      usd: "0.03"
`,
          };
        }

        return {
          quoteId: "quote-dust",
          fromSymbol: input.fromSymbol,
          toSymbol: input.toSymbol,
          fromChainId: input.fromChainId,
          toChainId: input.toChainId,
          amount: input.amount,
          raw: `quote:
  destAssetAmount: "1000000000000000"
  minDestAssetAmount: "990000000000000"
  feeData:
    metabridge:
      usd: "0.03"
`,
        };
      },
    });

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        sourceChainIds: [42161],
        destinationChainId: 59144,
        minNetProfitUsd: "0",
        nativeGasReserveUsd: "0.50",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([arbBalance()], [
        nativeBalance({ chainId: 42161, amount: "0", usdValue: "0" }),
        nativeBalance({ chainId: 59144, amount: "0.00059", usdValue: "1.18" }),
      ]),
      agentWallet: wallet,
      tokenRegistry: tokenRegistry([{
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        symbol: "ARB",
        decimals: 18,
      }]),
    });

    expect(result.preview.steps).toEqual([]);
    expect(result.preview.skipped).toEqual([
      expect.objectContaining({
        symbol: "ARB",
        code: "policy",
        diagnosticCode: "policy_native_gas_top_up_funding_reserve",
        reason: "Native gas top-up route from chain 59144 would drain funding native gas below 0.50 USD after fees",
      }),
    ]);
  });

  it("classifies missing candidate funding balance as funding reserve instead of scope", async () => {
    const wallet = fakeAgentWallet({
      quoteSwap: async (input): Promise<AgentWalletQuote> => ({
        quoteId: "quote-dust",
        fromSymbol: input.fromSymbol,
        toSymbol: input.toSymbol,
        fromChainId: input.fromChainId,
        toChainId: input.toChainId,
        amount: input.amount,
        raw: `quote:
  destAssetAmount: "1000000000000000"
  minDestAssetAmount: "990000000000000"
  feeData:
    metabridge:
      usd: "0.03"
`,
      }),
    });

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        sourceChainIds: [59144, 42161],
        destinationChainId: 42161,
        minNetProfitUsd: "0",
        nativeGasReserveUsd: "0.50",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()], [
        nativeBalance({ chainId: 59144, amount: "0", usdValue: "0" }),
      ]),
      agentWallet: wallet,
      tokenRegistry: tokenRegistry(),
    });

    expect(result.preview.steps).toEqual([]);
    expect(result.preview.skipped).toEqual([
      expect.objectContaining({
        symbol: "LINEA",
        code: "policy",
        diagnosticCode: "policy_native_gas_top_up_funding_reserve",
      }),
    ]);
  });

  it("allows execution when local native balance strictly exceeds dependent fees plus 25% buffer and no funding chain can top up", async () => {
    const wallet = fakeAgentWallet({
      quoteSwap: async (input): Promise<AgentWalletQuote> => ({
        quoteId: "quote-linea-usdc",
        fromSymbol: input.fromSymbol,
        toSymbol: input.toSymbol,
        fromChainId: input.fromChainId,
        toChainId: input.toChainId,
        amount: input.amount,
        raw: `quote:
  destAssetAmount: "1000000000000000"
  minDestAssetAmount: "990000000000000"
  feeData:
    metabridge:
      usd: "0.031"
`,
      }),
    });

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        sourceChainIds: [59144],
        destinationChainId: 59144,
        destinationToken: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        destinationSymbol: "LINEA",
        minNetProfitUsd: "0",
        nativeGasReserveUsd: "1",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([
        {
          chainId: 59144,
          token: "0x176211869ca2b568f2a7d4ee941e073a821ee1ff",
          symbol: "USDC",
          decimals: 6,
          balanceRaw: 250_000n,
          humanAmount: "0.25",
          usdValue: "0.25",
          isDust: true,
        },
      ], [
        nativeBalance({ chainId: 59144, amount: "0.000127", usdValue: "0.19" }),
      ]),
      agentWallet: wallet,
      tokenRegistry: tokenRegistry([
        {
          chainId: 59144,
          token: "0x176211869ca2b568f2a7d4ee941e073a821ee1ff",
          symbol: "USDC",
          decimals: 6,
        },
        {
          chainId: 59144,
          token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
          symbol: "LINEA",
          decimals: 18,
        },
      ]),
    });

    expect(result.preview.steps).toHaveLength(1);
    expect(result.preview.skipped).toEqual([]);
  });

  it("blocks execution when local native balance is positive but <= dependent fees plus 25% buffer and no funding chain can top up", async () => {
    const wallet = fakeAgentWallet({
      quoteSwap: async (input): Promise<AgentWalletQuote> => ({
        quoteId: "quote-linea-usdc",
        fromSymbol: input.fromSymbol,
        toSymbol: input.toSymbol,
        fromChainId: input.fromChainId,
        toChainId: input.toChainId,
        amount: input.amount,
        raw: `quote:
  destAssetAmount: "1000000000000000"
  minDestAssetAmount: "990000000000000"
  feeData:
    metabridge:
      usd: "0.031"
`,
      }),
    });

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        sourceChainIds: [59144],
        destinationChainId: 59144,
        destinationToken: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        destinationSymbol: "LINEA",
        minNetProfitUsd: "0",
        nativeGasReserveUsd: "1",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([
        {
          chainId: 59144,
          token: "0x176211869ca2b568f2a7d4ee941e073a821ee1ff",
          symbol: "USDC",
          decimals: 6,
          balanceRaw: 250_000n,
          humanAmount: "0.25",
          usdValue: "0.25",
          isDust: true,
        },
      ], [
        nativeBalance({ chainId: 59144, amount: "0.000015", usdValue: "0.03" }),
      ]),
      agentWallet: wallet,
      tokenRegistry: tokenRegistry([
        {
          chainId: 59144,
          token: "0x176211869ca2b568f2a7d4ee941e073a821ee1ff",
          symbol: "USDC",
          decimals: 6,
        },
        {
          chainId: 59144,
          token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
          symbol: "LINEA",
          decimals: 18,
        },
      ]),
    });

    expect(result.preview.steps).toEqual([]);
    expect(result.preview.skipped).toEqual([
      expect.objectContaining({
        symbol: "USDC",
        code: "policy",
        diagnosticCode: "policy_native_gas_top_up_scope",
      }),
    ]);
  });

  it("preserves local gas sufficiency at execute time and fails closed if native gas drops to <= 125% of fees", async () => {
    const lineaUsdc = {
      chainId: 59144,
      token: "0x176211869ca2b568f2a7d4ee941e073a821ee1ff" as HexAddress,
      symbol: "USDC",
      decimals: 6,
      balanceRaw: 250_000n,
      humanAmount: "0.25",
      usdValue: "0.25",
      isDust: true,
    };
    const executeCalls: string[] = [];
    let executeAttempt = 0;
    const wallet = fakeAgentWallet({
      quoteSwap: async (input): Promise<AgentWalletQuote> => ({
        quoteId: "quote-linea-usdc",
        fromSymbol: input.fromSymbol,
        toSymbol: input.toSymbol,
        fromChainId: input.fromChainId,
        toChainId: input.toChainId,
        amount: input.amount,
        raw: `quote:
  destAssetAmount: "1000000000000000"
  minDestAssetAmount: "995000000000000"
  feeData:
    metabridge:
      usd: "0.03"
`,
      }),
      executeQuote: async (quoteId): Promise<AgentWalletPendingRequest> => {
        executeCalls.push(quoteId);
        executeAttempt += 1;
        return {
          pollingId: `poll-local-gas-${executeAttempt}`,
          status: "COMPLETED",
          intent: "swap",
        };
      },
    });
    const settings = {
      ...defaultSettings(),
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationToken: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04" as HexAddress,
      destinationSymbol: "LINEA",
      minNetProfitUsd: "0",
      nativeGasReserveUsd: "1",
    };
    const registry = tokenRegistry([
      tokenRegistryEntry({
        chainId: 59144,
        token: "0x176211869ca2b568f2a7d4ee941e073a821ee1ff",
        symbol: "USDC",
        decimals: 6,
      }),
      tokenRegistryEntry({
        chainId: 59144,
        token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
        symbol: "LINEA",
        decimals: 18,
      }),
    ]);

    const reviewed = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings,
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaUsdc], [
        nativeBalance({ chainId: 59144, amount: "0.000095", usdValue: "0.19" }),
      ]),
      agentWallet: wallet,
      tokenRegistry: registry,
    });

    expect(reviewed.plan.localGasSufficiencyChainIds).toEqual([59144]);
    expect(reviewed.preview.steps).toHaveLength(1);

    await expect(runSweepPipeline({
      mode: "execute",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings,
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaUsdc], [
        nativeBalance({ chainId: 59144, amount: "0.0000185", usdValue: "0.037" }),
      ]),
      agentWallet: wallet,
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry: registry,
      tokenRegistryMetadata: signedRegistryMetadata(),
      tokenRegistryHash: signedRegistryMetadata().sha256,
      sweepId: "local-gas-sufficiency-drift-blocked",
      previewIntentHash: "d".repeat(64),
      expectedPreviewHash: previewHash(reviewed.preview),
      reviewedPlan: internalExecutionPlanForResult(reviewed),
      reviewedPreview: reviewed.preview,
    })).rejects.toMatchObject({
      code: "PREVIEW_INTENT_INVALID",
      details: {
        check: "fresh_native_balance",
        reasonCode: "balance_or_reserve_changed",
      },
    });
    expect(executeCalls).toEqual([]);

    let scanCall = 0;
    const executeScanner: BalanceScanner = {
      scan: async () => {
        scanCall += 1;
        return scanCall <= 2
          ? [lineaUsdc]
          : [];
      },
      scanNativeBalances: async () => [
        nativeBalance({ chainId: 59144, amount: "0.000095", usdValue: "0.19" }),
      ],
      tokenBalanceRaw: async ({ token }) =>
        token.toLowerCase() === "0x1789e0043623282d5dcc7f213d703c6d8bafbb04"
          ? (executeCalls.length > 0 ? 1_000_000_000_000_000n : 0n)
          : (executeCalls.length > 0 ? 0n : 250_000n),
    };
    const executed = await runSweepPipeline({
      mode: "execute",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings,
      nowUnixSeconds: 1_000,
      scanner: executeScanner,
      agentWallet: wallet,
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry: registry,
      tokenRegistryMetadata: signedRegistryMetadata(),
      tokenRegistryHash: signedRegistryMetadata().sha256,
      sweepId: "local-gas-sufficiency-execute-ok",
      previewIntentHash: "e".repeat(64),
      expectedPreviewHash: previewHash(reviewed.preview),
      reviewedPlan: internalExecutionPlanForResult(reviewed),
      reviewedPreview: reviewed.preview,
    });

    expect(executeCalls).toEqual(["quote-linea-usdc"]);
    expect(executed.executionResult?.status).toBe("completed");
    expect(executed.executionResult?.completedAgentWalletQuoteIds).toEqual(["quote-linea-usdc"]);
  });

  it("keeps native gas reserve requirements independent per source chain", async () => {
    const wallet = fakeAgentWallet({
      quoteSwap: async (input): Promise<AgentWalletQuote> => {
        const estimatedFeesUsd = input.fromSymbol === "ARB"
          ? "0.07"
          : input.fromSymbol === "LINEA"
          ? "0.03"
          : "0.02";
        return {
          quoteId: `quote-${input.fromChainId}-${input.toChainId}-${input.fromSymbol}`,
          fromSymbol: input.fromSymbol,
          toSymbol: input.toSymbol,
          fromChainId: input.fromChainId,
          toChainId: input.toChainId,
          amount: input.amount,
          raw: `quote:
  destAssetAmount: "250000000000000"
  minDestAssetAmount: "240000000000000"
  feeData:
    metabridge:
      usd: "${estimatedFeesUsd}"
`,
        };
      },
    });

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        sourceChainIds: [59144, 42161],
        destinationChainId: 8453,
        destinationSymbol: "ETH",
        minNetProfitUsd: "0",
        nativeGasReserveUsd: "0.50",
        maxGasAndFeesUsd: "0.10",
        nativeGasFundingChainIds: [8453],
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance(), arbBalance()], [
        nativeBalance({ chainId: 59144, amount: "0", usdValue: "0" }),
        nativeBalance({ chainId: 42161, amount: "0", usdValue: "0" }),
        nativeBalance({ chainId: 8453, amount: "0.05", usdValue: "100" }),
      ]),
      agentWallet: wallet,
      tokenRegistry: tokenRegistry([{
        chainId: 42161,
        token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
        symbol: "ARB",
        decimals: 18,
      }]),
    });

    const topUps = result.preview.steps.filter((step) => step.type === "gas_top_up");

    expect(topUps).toEqual([
      expect.objectContaining({
        type: "gas_top_up",
        sourceChainId: 8453,
        destinationChainId: 59144,
        nativeGasTopUp: expect.objectContaining({
          reserveUsd: "0.53",
          postExecutionReserveUsd: "0.50",
          dependentFeesUsd: "0.03",
        }),
      }),
      expect.objectContaining({
        type: "gas_top_up",
        sourceChainId: 8453,
        destinationChainId: 42161,
        nativeGasTopUp: expect.objectContaining({
          reserveUsd: "0.57",
          postExecutionReserveUsd: "0.50",
          dependentFeesUsd: "0.07",
        }),
      }),
    ]);
    expect(result.preview.skipped).toEqual([]);
  });

  it("uses explicitly reviewed native gas funding chains without scanning them as dust sources", async () => {
    const scannedNativeChainIds: number[][] = [];
    const wallet = fakeAgentWallet({
      quoteSwap: async (input): Promise<AgentWalletQuote> => {
        if (input.fromSymbol === "ETH" && input.toSymbol === "ETH") {
          return {
            quoteId: "quote-reviewed-gas-top-up",
            fromSymbol: input.fromSymbol,
            toSymbol: input.toSymbol,
            fromChainId: input.fromChainId,
            toChainId: input.toChainId,
            amount: input.amount,
            raw: `quote:
  destAssetAmount: "250000000000000"
  minDestAssetAmount: "240000000000000"
  feeData:
    metabridge:
      usd: "0.03"
`,
          };
        }

        return {
          quoteId: "quote-linea-dust",
          fromSymbol: input.fromSymbol,
          toSymbol: input.toSymbol,
          fromChainId: input.fromChainId,
          toChainId: input.toChainId,
          amount: input.amount,
          raw: `quote:
  destAssetAmount: "1000000000000000"
  minDestAssetAmount: "990000000000000"
  feeData:
    metabridge:
      usd: "0.03"
`,
        };
      },
    });
    const dustScanner: BalanceScanner = {
      scan: async (_account, chainIds) => {
        expect(chainIds).toEqual([59144]);
        return [lineaBalance()];
      },
      scanNativeBalances: async (_account, chainIds) => {
        scannedNativeChainIds.push([...chainIds]);
        return [
          nativeBalance({ chainId: 59144, amount: "0", usdValue: "0" }),
          nativeBalance({ chainId: 42161, amount: "0", usdValue: "0" }),
          nativeBalance({ chainId: 8453, amount: "0.02", usdValue: "40" }),
        ];
      },
    };

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        sourceChainIds: [59144],
        destinationChainId: 42161,
        minNetProfitUsd: "0",
        nativeGasReserveUsd: "0.50",
        nativeGasFundingChainIds: [8453],
      },
      nowUnixSeconds: 1_000,
      scanner: dustScanner,
      agentWallet: wallet,
      tokenRegistry: tokenRegistry(),
    });

    expect(scannedNativeChainIds[0]).toEqual(expect.arrayContaining([42161, 59144, 8453]));
    expect(result.preview.steps).toEqual([
      expect.objectContaining({
        type: "gas_top_up",
        sourceChainId: 8453,
        destinationChainId: 59144,
        quoteId: "quote-reviewed-gas-top-up",
      }),
      expect.objectContaining({
        type: "bridge",
        chainId: 59144,
        quoteId: "quote-linea-dust",
      }),
    ]);
  });

  it("bridges native dust surplus to the destination after preserving the gas reserve", async () => {
    const quoteCalls: unknown[] = [];
    const wallet = fakeAgentWallet({
      quoteSwap: async (input): Promise<AgentWalletQuote> => {
        quoteCalls.push(input);
        const amount = quoteCalls.length === 1 ? "0.0075" : "0.0073";
        return {
          quoteId: "quote-native-dust",
          fromSymbol: input.fromSymbol,
          toSymbol: input.toSymbol,
          fromChainId: input.fromChainId,
          toChainId: input.toChainId,
          amount,
          raw: `quote:
  destAssetAmount: "7300000000000000"
  minDestAssetAmount: "7200000000000000"
  feeData:
    metabridge:
      usd: "0.04"
`,
        };
      },
    });

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        sourceChainIds: [42161],
        destinationChainId: 59144,
        minNetProfitUsd: "0",
        nativeGasReserveUsd: "0.50",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([], [
        nativeBalance({ chainId: 42161, amount: "0.01", usdValue: "2" }),
        nativeBalance({ chainId: 59144, amount: "0.02", usdValue: "40" }),
      ]),
      agentWallet: wallet,
      tokenRegistry: tokenRegistry(),
    });

    expect(result.preview.steps).toEqual([
      expect.objectContaining({
        type: "native_bridge",
        sourceChainId: 42161,
        destinationChainId: 59144,
        sellSymbol: "ETH",
        sellAmountHuman: "0.0073",
        estimatedUsdValue: "1.46",
        quoteId: "quote-native-dust",
      }),
    ]);
    expect(result.preview.totals).toMatchObject({
      grossUsd: "1.46",
      estimatedFeesUsd: "0.04",
      expectedNetUsd: "1.42",
    });
    expect(quoteCalls).toEqual([
      expect.objectContaining({
        fromSymbol: "ETH",
        toSymbol: "ETH",
        amount: "0.0075",
        fromChainId: 42161,
        toChainId: 59144,
      }),
      expect.objectContaining({
        fromSymbol: "ETH",
        toSymbol: "ETH",
        amount: "0.0073",
        fromChainId: 42161,
        toChainId: 59144,
      }),
    ]);
  });

  it("does not execute a token swap when fresh native gas cannot preserve fees plus reserve", async () => {
    const executeCalls: string[] = [];
    const settings = {
      ...defaultSettings(),
      minNetProfitUsd: "0",
      nativeGasReserveUsd: "0.50",
    };
    const wallet = fakeAgentWallet({
      executeQuote: async (): Promise<AgentWalletPendingRequest> => {
        executeCalls.push("executeQuote");
        throw new Error("fresh native reserve must block execution");
      },
    });
    const reviewed = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings,
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()], [
        nativeBalance({ chainId: 59144, amount: "0.000255", usdValue: "0.51" }),
      ]),
      agentWallet: wallet,
      tokenRegistry: tokenRegistry(),
    });

    await expect(runSweepPipeline({
      mode: "execute",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings,
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()], [
        nativeBalance({ chainId: 59144, amount: "0.00025", usdValue: "0.50" }),
      ]),
      agentWallet: wallet,
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry: tokenRegistry(),
      tokenRegistryMetadata: signedRegistryMetadata(),
      tokenRegistryHash: signedRegistryMetadata().sha256,
      sweepId: "fresh-token-native-reserve-drift",
      previewIntentHash: "c".repeat(64),
      expectedPreviewHash: previewHash(reviewed.preview),
      reviewedPlan: internalExecutionPlanForResult(reviewed),
      reviewedPreview: reviewed.preview,
    })).rejects.toMatchObject({
      code: "PREVIEW_INTENT_INVALID",
      details: {
        check: "fresh_native_balance",
        reasonCode: "balance_or_reserve_changed",
      },
    });
    expect(executeCalls).toEqual([]);
  });

  it("invalidates a reviewed Preview before execution when the active Agent Wallet changes", async () => {
    const changedAccount = "0x52908400098527886e0f7030069857d2e4169ee7" as HexAddress;
    const addresses = [userAccount, changedAccount];
    const executeCalls: string[] = [];
    const wallet = fakeAgentWallet({
      walletAddress: async () => addresses.shift() ?? changedAccount,
      executeQuote: async (): Promise<AgentWalletPendingRequest> => {
        executeCalls.push("executeQuote");
        throw new Error("account drift must block before execution");
      },
    });
    const settings = { ...defaultSettings(), minNetProfitUsd: "0" };
    const reviewed = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings,
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      agentWallet: wallet,
      tokenRegistry: tokenRegistry(),
    });

    await expect(runSweepPipeline({
      mode: "execute",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings,
      nowUnixSeconds: 1_001,
      scanner: scanner([lineaBalance()]),
      agentWallet: wallet,
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_001),
      tokenRegistry: tokenRegistry(),
      tokenRegistryMetadata: signedRegistryMetadata(),
      tokenRegistryHash: signedRegistryMetadata().sha256,
      sweepId: "active-account-drift",
      previewIntentHash: "c".repeat(64),
      expectedPreviewHash: previewHash(reviewed.preview),
      reviewedPlan: internalExecutionPlanForResult(reviewed),
      reviewedPreview: reviewed.preview,
    })).rejects.toMatchObject({
      code: "PREVIEW_INTENT_INVALID",
      details: { check: "activeWallet", reasonCode: "active_account_changed" },
    });
    expect(executeCalls).toEqual([]);
  });

  it("rejects a reviewed Preview for a different user account before quote or execute", async () => {
    const changedAccount = "0x52908400098527886e0f7030069857d2e4169ee7" as HexAddress;
    const settings = { ...defaultSettings(), minNetProfitUsd: "0" };
    const reviewed = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings,
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      agentWallet: fakeAgentWallet(),
      tokenRegistry: tokenRegistry(),
    });
    const reviewedPlan = internalExecutionPlanForResult(reviewed);
    const mismatchedPreview = {
      ...reviewed.preview,
      userAccount: changedAccount,
    };
    const walletAddress = vi.fn(async () => userAccount);
    const quoteSwap = vi.fn(async () => {
      throw new Error("quoteSwap must not be called");
    });
    const executeQuote = vi.fn(async () => {
      throw new Error("executeQuote must not be called");
    });
    const executeScan = vi.fn(async () => {
      throw new Error("scan must not be called");
    });

    await expect(runSweepPipeline({
      mode: "execute",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings,
      nowUnixSeconds: 1_001,
      scanner: { scan: executeScan },
      agentWallet: fakeAgentWallet({ walletAddress, quoteSwap, executeQuote }),
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_001),
      tokenRegistry: tokenRegistry(),
      tokenRegistryMetadata: signedRegistryMetadata(),
      tokenRegistryHash: signedRegistryMetadata().sha256,
      sweepId: "reviewed-preview-account-mismatch",
      previewIntentHash: "c".repeat(64),
      expectedPreviewHash: previewHash(mismatchedPreview),
      reviewedPlan,
      reviewedPreview: mismatchedPreview,
    })).rejects.toMatchObject({
      code: "PREVIEW_INTENT_INVALID",
      details: { check: "reviewedPreview", reasonCode: "execution_boundary_changed" },
    });
    expect(walletAddress).not.toHaveBeenCalled();
    expect(quoteSwap).not.toHaveBeenCalled();
    expect(executeQuote).not.toHaveBeenCalled();
    expect(executeScan).not.toHaveBeenCalled();
  });

  it("does not execute when refreshed native network fee pricing exceeds the per-operation cap", async () => {
    const executeCalls: string[] = [];
    const settings = {
      ...defaultSettings(),
      minNetProfitUsd: "0",
      maxGasAndFeesUsd: "0.1",
      nativeGasReserveUsd: "0.1",
    };
    const wallet = fakeAgentWallet({
      executeQuote: async (): Promise<AgentWalletPendingRequest> => {
        executeCalls.push("executeQuote");
        throw new Error("fresh native fee cap must block execution");
      },
    });
    const reviewed = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings,
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()], [
        nativeBalance({ chainId: 59144, amount: "1", usdValue: "1000" }),
      ]),
      agentWallet: wallet,
      tokenRegistry: tokenRegistry(),
    });
    const reviewedPlan = internalExecutionPlanForResult(reviewed);
    const quote = reviewedPlan.steps[0]!.quote;
    quote.estimatedFeesUsd = "0.09";
    quote.selection = {
      mode: "all-quotes",
      candidateCount: 1,
      selectedIndex: 0,
      candidateSetHash: "a".repeat(64),
      selectedRouteHash: "b".repeat(64),
      appliedStrategy: ["cost", "speed"],
    };
    quote.gasEconomics = {
      paymentMode: "native",
      gasSponsored: false,
      gasIncluded: false,
      gasIncluded7702: false,
      sourceAssetHash: "c".repeat(64),
      totalSourceAmountRaw: quote.sellAmountRaw.toString(),
      swapSourceAmountRaw: quote.sellAmountRaw.toString(),
      feeUsdCoverage: "complete",
      serviceFeeUsd: "0.08",
      gaslessRelayFeeUsd: "0",
      networkFee: {
        amount: "0.00001",
        symbol: "ETH",
        usd: "0.01",
      },
    };
    const reviewedPreview = buildSweepPreview(reviewedPlan, {
      includeRaw: false,
      guardModePolicyNotice: reviewed.preview.guardModePolicy,
    });

    await expect(runSweepPipeline({
      mode: "execute",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings,
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()], [
        nativeBalance({ chainId: 59144, amount: "1", usdValue: "4000" }),
      ]),
      agentWallet: wallet,
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry: tokenRegistry(),
      tokenRegistryMetadata: signedRegistryMetadata(),
      tokenRegistryHash: signedRegistryMetadata().sha256,
      sweepId: "fresh-native-network-fee-cap",
      previewIntentHash: "c".repeat(64),
      expectedPreviewHash: previewHash(reviewedPreview),
      reviewedPlan,
      reviewedPreview,
    })).rejects.toMatchObject({
      code: "PREVIEW_INTENT_INVALID",
      details: {
        check: "fresh_native_network_fee",
        reasonCode: "fee_cap_exceeded",
      },
    });
    expect(executeCalls).toEqual([]);
  });

  it("does not execute when refreshed gasless source-token fees exceed the per-operation cap", async () => {
    const executeCalls: string[] = [];
    const settings = {
      ...defaultSettings(),
      minNetProfitUsd: "0",
      maxGasAndFeesUsd: "0.1",
    };
    const wallet = fakeAgentWallet({
      executeQuote: async (): Promise<AgentWalletPendingRequest> => {
        executeCalls.push("executeQuote");
        throw new Error("fresh gasless fee cap must block execution");
      },
    });
    const reviewed = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings,
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      agentWallet: wallet,
      tokenRegistry: tokenRegistry(),
    });
    const reviewedPlan = internalExecutionPlanForResult(reviewed);
    attachGaslessEconomicsForFreshFeeTest(reviewedPlan);
    const reviewedPreview = buildSweepPreview(reviewedPlan, {
      includeRaw: false,
      guardModePolicyNotice: reviewed.preview.guardModePolicy,
    });

    await expect(runSweepPipeline({
      mode: "execute",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings,
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      agentWallet: wallet,
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry: tokenRegistry(),
      tokenRegistryMetadata: signedRegistryMetadata(),
      tokenRegistryHash: signedRegistryMetadata().sha256,
      sweepId: "fresh-gasless-fee-cap",
      previewIntentHash: "c".repeat(64),
      expectedPreviewHash: previewHash(reviewedPreview),
      reviewedPlan,
      reviewedPreview,
    })).rejects.toMatchObject({
      code: "PREVIEW_INTENT_INVALID",
      details: {
        check: "fresh_fee_token",
        reasonCode: "fee_cap_exceeded",
      },
    });
    expect(executeCalls).toEqual([]);
  });

  it("rechecks Polygon native fee caps when a reviewed quote used the legacy MATIC fee symbol", async () => {
    const executeCalls: string[] = [];
    const settings = {
      ...defaultSettings(),
      sourceChainIds: [137],
      destinationChainId: 137,
      destinationSymbol: "POL",
      minNetProfitUsd: "0",
      maxGasAndFeesUsd: "0.1",
      nativeGasReserveUsd: "0.1",
    };
    const polygonDust = lineaBalance({
      chainId: 137,
      token: polygonToken,
      symbol: "POLYDUST",
      decimals: 18,
      balanceRaw: 1_000_000_000_000_000_000n,
      humanAmount: "1",
      usdValue: "1",
    });
    const wallet = fakeAgentWallet({
      quoteSwap: async (input): Promise<AgentWalletQuote> => ({
        quoteId: "quote-polygon-fee-alias",
        fromSymbol: input.fromSymbol,
        toSymbol: input.toSymbol,
        fromChainId: input.fromChainId,
        toChainId: input.toChainId,
        amount: input.amount,
        raw: `quoteId: quote-polygon-fee-alias
quote:
  destAssetAmount: "1200000000000000000"
  minDestAssetAmount: "1180000000000000000"
  feeData:
    metabridge:
      usd: "0.01"
`,
      }),
      executeQuote: async (): Promise<AgentWalletPendingRequest> => {
        executeCalls.push("executeQuote");
        throw new Error("fresh native fee cap must block execution");
      },
    });
    const reviewed = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings,
      nowUnixSeconds: 1_000,
      scanner: scanner([polygonDust], [
        nativeBalance({ chainId: 137, symbol: "POL", amount: "1", usdValue: "1000" }),
      ]),
      agentWallet: wallet,
      tokenRegistry: tokenRegistry([tokenRegistryEntry({
        chainId: 137,
        token: polygonToken,
        symbol: "POLYDUST",
      })]),
    });
    const reviewedPlan = internalExecutionPlanForResult(reviewed);
    const quote = reviewedPlan.steps[0]!.quote;
    quote.estimatedFeesUsd = "0.09";
    quote.selection = {
      mode: "all-quotes",
      candidateCount: 1,
      selectedIndex: 0,
      candidateSetHash: "a".repeat(64),
      selectedRouteHash: "b".repeat(64),
      appliedStrategy: ["cost", "speed"],
    };
    quote.gasEconomics = {
      paymentMode: "native",
      gasSponsored: false,
      gasIncluded: false,
      gasIncluded7702: false,
      sourceAssetHash: "c".repeat(64),
      totalSourceAmountRaw: quote.sellAmountRaw.toString(),
      swapSourceAmountRaw: quote.sellAmountRaw.toString(),
      feeUsdCoverage: "complete",
      serviceFeeUsd: "0.08",
      gaslessRelayFeeUsd: "0",
      networkFee: {
        amount: "0.00001",
        symbol: "MATIC",
        usd: "0.01",
      },
    };
    const reviewedPreview = buildSweepPreview(reviewedPlan, {
      includeRaw: false,
      guardModePolicyNotice: reviewed.preview.guardModePolicy,
    });

    await expect(runSweepPipeline({
      mode: "execute",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings,
      nowUnixSeconds: 1_000,
      scanner: scanner([polygonDust], [
        nativeBalance({ chainId: 137, symbol: "POL", amount: "1", usdValue: "4000" }),
      ]),
      agentWallet: wallet,
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry: tokenRegistry([tokenRegistryEntry({
        chainId: 137,
        token: polygonToken,
        symbol: "POLYDUST",
      })]),
      tokenRegistryMetadata: signedRegistryMetadata(),
      tokenRegistryHash: signedRegistryMetadata().sha256,
      sweepId: "fresh-polygon-native-network-fee-alias",
      previewIntentHash: "c".repeat(64),
      expectedPreviewHash: previewHash(reviewedPreview),
      reviewedPlan,
      reviewedPreview,
    })).rejects.toMatchObject({
      code: "PREVIEW_INTENT_INVALID",
      details: {
        check: "fresh_native_network_fee",
        reasonCode: "fee_cap_exceeded",
      },
    });
    expect(executeCalls).toEqual([]);
  });

  it("does not execute when refreshed native fee consumes the token value below the fee cap", async () => {
    const executeCalls: string[] = [];
    const settings = {
      ...defaultSettings(),
      minNetProfitUsd: "0",
      maxGasAndFeesUsd: "1",
      nativeGasReserveUsd: "0.1",
    };
    const wallet = fakeAgentWallet({
      executeQuote: async (): Promise<AgentWalletPendingRequest> => {
        executeCalls.push("executeQuote");
        throw new Error("fresh net-benefit gate must block execution");
      },
    });
    const reviewed = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings,
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()], [
        nativeBalance({ chainId: 59144, amount: "1", usdValue: "1000" }),
      ]),
      agentWallet: wallet,
      tokenRegistry: tokenRegistry(),
    });
    const reviewedPlan = internalExecutionPlanForResult(reviewed);
    const quote = reviewedPlan.steps[0]!.quote;
    quote.estimatedFeesUsd = "0.09";
    quote.selection = {
      mode: "all-quotes",
      candidateCount: 1,
      selectedIndex: 0,
      candidateSetHash: "a".repeat(64),
      selectedRouteHash: "b".repeat(64),
      appliedStrategy: ["cost", "speed"],
    };
    quote.gasEconomics = {
      paymentMode: "native",
      gasSponsored: false,
      gasIncluded: false,
      gasIncluded7702: false,
      sourceAssetHash: "c".repeat(64),
      totalSourceAmountRaw: quote.sellAmountRaw.toString(),
      swapSourceAmountRaw: quote.sellAmountRaw.toString(),
      feeUsdCoverage: "complete",
      serviceFeeUsd: "0.08",
      gaslessRelayFeeUsd: "0",
      networkFee: {
        amount: "0.00001",
        symbol: "ETH",
        usd: "0.01",
      },
    };
    const reviewedPreview = buildSweepPreview(reviewedPlan, {
      includeRaw: false,
      guardModePolicyNotice: reviewed.preview.guardModePolicy,
    });

    await expect(runSweepPipeline({
      mode: "execute",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings,
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()], [
        nativeBalance({ chainId: 59144, amount: "1", usdValue: "70000" }),
      ]),
      agentWallet: wallet,
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry: tokenRegistry(),
      tokenRegistryMetadata: signedRegistryMetadata(),
      tokenRegistryHash: signedRegistryMetadata().sha256,
      sweepId: "fresh-native-net-benefit",
      previewIntentHash: "c".repeat(64),
      expectedPreviewHash: previewHash(reviewedPreview),
      reviewedPlan,
      reviewedPreview,
    })).rejects.toMatchObject({
      code: "PREVIEW_INTENT_INVALID",
      details: {
        check: "fresh_profitability",
        reasonCode: "net_benefit_changed",
      },
    });
    expect(executeCalls).toEqual([]);
  });

  it("refreshes only source chains with reviewed token steps before execute", async () => {
    const settings = {
      ...defaultSettings(),
      sourceChainIds: [59144, 8453],
      minNetProfitUsd: "0",
      nativeGasReserveUsd: "0.50",
    };
    const reviewed = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings,
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      agentWallet: fakeAgentWallet(),
      tokenRegistry: tokenRegistry(),
    });
    const freshTokenChainIds: number[][] = [];
    const executeScanner: BalanceScanner = {
      scan: async () => {
        throw new Error("scanSnapshot should provide the focused refresh");
      },
      scanSnapshot: async (_account, chainIds) => {
        freshTokenChainIds.push([...chainIds]);
        return {
          balances: [lineaBalance()],
          scanCoverage: {
            requestedChainIds: [...chainIds],
            completedChainIds: [...chainIds],
            failedChainIds: [],
            uncoveredChainIds: [],
            complete: true,
          },
        };
      },
      scanNativeBalances: async (_account, chainIds) => chainIds.map((chainId) =>
        nativeBalance({ chainId, amount: "0.01", usdValue: "20" })
      ),
      tokenBalanceRaw: async () => 0n,
    };

    const result = await runSweepPipeline({
      mode: "execute",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings,
      nowUnixSeconds: 1_000,
      scanner: executeScanner,
      agentWallet: fakeAgentWallet(),
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry: tokenRegistry(),
      tokenRegistryMetadata: signedRegistryMetadata(),
      tokenRegistryHash: signedRegistryMetadata().sha256,
      sweepId: "focused-fresh-token-refresh",
      previewIntentHash: "c".repeat(64),
      expectedPreviewHash: previewHash(reviewed.preview),
      reviewedPlan: internalExecutionPlanForResult(reviewed),
      reviewedPreview: reviewed.preview,
    });

    expect(freshTokenChainIds).toEqual([[59144], [59144]]);
    expect(result.executionResult?.status).toBe("completed");
    expect(result.job?.balanceVerifiedRecoveryQuoteIds).toEqual(
      result.executionResult?.completedAgentWalletQuoteIds,
    );
  });

  it("revalidates the current reviewed step and blocks balance drift before the second submission", async () => {
    const settings = { ...defaultSettings(), minNetProfitUsd: "0" };
    const balances = [
      lineaBalance(),
      lineaBalance({ token: secondLineaToken, symbol: "ALT" }),
    ];
    const executeCalls: string[] = [];
    const wallet = fakeAgentWallet({
      quoteSwap: async (input): Promise<AgentWalletQuote> => {
        const quoteId = input.fromSymbol === "LINEA" ? "quote-linea" : "quote-alt";
        return {
          quoteId,
          fromSymbol: input.fromSymbol,
          toSymbol: input.toSymbol,
          fromChainId: input.fromChainId,
          toChainId: input.toChainId,
          amount: input.amount,
          raw: `quoteId: ${quoteId}
quote:
  destAssetAmount: "372106937124085"
  minDestAssetAmount: "370246402438464"
  feeData:
    metabridge:
      usd: "0.005510701965815235"
`,
        };
      },
      executeQuote: async (quoteId): Promise<AgentWalletPendingRequest> => {
        executeCalls.push(quoteId);
        return {
          pollingId: `poll-${quoteId}`,
          status: "COMPLETED",
          intent: "Reviewed swap completed",
        };
      },
      swapStatus: async () => `status: COMPLETED
txHash: 0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
`,
    });
    const registry = tokenRegistry([tokenRegistryEntry({
      token: secondLineaToken,
      symbol: "ALT",
    })]);
    const reviewed = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings,
      nowUnixSeconds: 1_000,
      scanner: scanner(balances),
      agentWallet: wallet,
      tokenRegistry: registry,
    });
    const reviewedPlan = internalExecutionPlanForResult(reviewed);
    expect(reviewedPlan.steps).toHaveLength(2);
    const reviewedBalances = reviewedPlan.steps.map((step) => {
      if (step.type !== "swap" && step.type !== "bridge") {
        throw new Error("Expected token step fixture");
      }
      return step.balance;
    });
    let freshScanCount = 0;
    const executeScanner: BalanceScanner = {
      scan: async () => {
        freshScanCount += 1;
        if (freshScanCount < 3) {
          return reviewedBalances;
        }
        return reviewedBalances.map((balance) => ({
          ...balance,
          balanceRaw: 0n,
          humanAmount: "0",
          usdValue: "0",
        }));
      },
      scanNativeBalances: async () => [nativeBalance({
        amountRaw: "10000000000000000",
        amount: "0.01",
        usdValue: "20",
      })],
      tokenBalanceRaw: async () => 0n,
    };
    let destinationBalanceReadCount = 0n;
    const postExecutionNativeBalanceReader = {
      scanNativeBalances: async () => {
        destinationBalanceReadCount += 1n;
        return [nativeBalance({
          amountRaw: (10_000_000_000_000_000n * destinationBalanceReadCount).toString(),
          amount: "0.01",
          usdValue: "20",
        })];
      },
    };

    const result = await runSweepPipeline({
      mode: "execute",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings,
      nowUnixSeconds: 1_000,
      scanner: executeScanner,
      postExecutionNativeBalanceReader,
      agentWallet: wallet,
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry: registry,
      tokenRegistryMetadata: signedRegistryMetadata(),
      tokenRegistryHash: signedRegistryMetadata().sha256,
      sweepId: "fresh-second-step-drift",
      previewIntentHash: "c".repeat(64),
      expectedPreviewHash: previewHash(reviewed.preview),
      reviewedPlan,
      reviewedPreview: reviewed.preview,
      env: {
        SWEEP_DUST_POST_BALANCE_ATTEMPTS: "1",
        SWEEP_DUST_POST_BALANCE_DELAY_MS: "0",
      },
    });

    expect(freshScanCount).toBe(3);
    expect(executeCalls).toEqual([reviewedPlan.steps[0]!.quote.agentWalletQuoteId]);
    expect(result.executionResult).toMatchObject({
      status: "partially_completed",
      completedAgentWalletQuoteIds: [reviewedPlan.steps[0]!.quote.agentWalletQuoteId],
      errors: ["agent_wallet_execution_failed"],
      assetOutcomes: [
        expect.objectContaining({ status: "completed" }),
        expect.objectContaining({ status: "failed" }),
      ],
    });
  });

  it("fails fresh native-state validation for a reviewed native-sell swap before submission", async () => {
    const settings = { ...defaultSettings(), minNetProfitUsd: "0", nativeGasReserveUsd: "0.50" };
    const executeCalls: string[] = [];
    const wallet = fakeAgentWallet({
      executeQuote: async (quoteId): Promise<AgentWalletPendingRequest> => {
        executeCalls.push(quoteId);
        throw new Error("native balance drift must block before submission");
      },
    });
    const reviewed = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings,
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      agentWallet: wallet,
      tokenRegistry: tokenRegistry(),
    });
    const retainedPlan = internalExecutionPlanForResult(reviewed);
    const reviewedPlan: SweepPlan = {
      ...retainedPlan,
      steps: retainedPlan.steps.map((step, index) => index === 0 && step.type === "swap"
        ? {
            ...step,
            quote: {
              ...step.quote,
              sellToken: "native" as const,
              sellSymbol: "ETH",
            },
          }
        : step),
    };
    const reviewedPreview = buildSweepPreview(reviewedPlan, {
      includeRaw: false,
      guardModePolicyNotice: reviewed.preview.guardModePolicy,
    });

    await expect(runSweepPipeline({
      mode: "execute",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings,
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()], [nativeBalance({
        amount: "0.01",
        amountRaw: "10000000000000000",
        usdValue: "20",
      })]),
      agentWallet: wallet,
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry: tokenRegistry(),
      tokenRegistryMetadata: signedRegistryMetadata(),
      tokenRegistryHash: signedRegistryMetadata().sha256,
      sweepId: "fresh-native-sell-swap-drift",
      previewIntentHash: "c".repeat(64),
      expectedPreviewHash: previewHash(reviewedPreview),
      reviewedPlan,
      reviewedPreview,
    })).rejects.toMatchObject({
      code: "PREVIEW_INTENT_INVALID",
      details: {
        check: "fresh_native_balance",
        reasonCode: "raw_balance_changed",
      },
    });
    expect(executeCalls).toEqual([]);
  });

  it.each([
    ["unavailable", undefined, "post_execution_balance_unavailable"],
    ["not reduced", lineaBalance().balanceRaw, "post_execution_balance_not_reduced"],
  ] as const)("fails terminal completion when source balance evidence is %s", async (_label, observedRaw, reasonCode) => {
    const settings = {
      ...defaultSettings(),
      minNetProfitUsd: "0",
      nativeGasReserveUsd: "0.50",
    };
    const balance = lineaBalance();
    const reviewed = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings,
      nowUnixSeconds: 1_000,
      scanner: scanner([balance]),
      agentWallet: fakeAgentWallet(),
      tokenRegistry: tokenRegistry(),
    });
    const executeScanner: BalanceScanner = {
      scan: async () => [balance],
      tokenBalanceRaw: async () => observedRaw,
    };
    const statusStore = new InMemoryStatusStore();
    const jobStore = new InMemorySweepJobStore(() => 1_000);

    const result = await runSweepPipeline({
      mode: "execute",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings,
      nowUnixSeconds: 1_000,
      scanner: executeScanner,
      agentWallet: fakeAgentWallet(),
      statusStore,
      jobStore,
      tokenRegistry: tokenRegistry(),
      tokenRegistryMetadata: signedRegistryMetadata(),
      tokenRegistryHash: signedRegistryMetadata().sha256,
      sweepId: `post-balance-${reasonCode}`,
      previewIntentHash: "c".repeat(64),
      expectedPreviewHash: previewHash(reviewed.preview),
      reviewedPlan: internalExecutionPlanForResult(reviewed),
      reviewedPreview: reviewed.preview,
      env: {
        SWEEP_DUST_POST_BALANCE_ATTEMPTS: "2",
        SWEEP_DUST_POST_BALANCE_DELAY_MS: "0",
      },
    });

    expect(result.executionResult).toMatchObject({
      status: "failed",
      errors: [reasonCode],
      assetOutcomes: [expect.objectContaining({ status: "failed", reasonCode })],
    });
    expect(result.job).toMatchObject({
      status: "failed",
      errors: [reasonCode],
      balanceVerifiedRecoveryQuoteIds: [],
    });
    const postBalanceEvent = statusStore.events(`post-balance-${reasonCode}`).at(-1);
    expect(postBalanceEvent).toMatchObject({
      type: "failed",
      metadata: {
        affectedOperationCount: 1,
        affectedChainIds: [59144],
        reasonCodes: [reasonCode],
      },
    });
    const serializedPostBalanceEvent = JSON.stringify(postBalanceEvent);
    expect(serializedPostBalanceEvent).not.toContain(balance.token);
    expect(serializedPostBalanceEvent).not.toContain(balance.symbol);
  });

  it("does not execute a reviewed native bridge when the fresh balance cannot preserve reserve", async () => {
    const executeCalls: string[] = [];
    let quoteCallCount = 0;
    const settings = {
      ...defaultSettings(),
      sourceChainIds: [42161],
      destinationChainId: 59144,
      minNetProfitUsd: "0",
      nativeGasReserveUsd: "0.50",
    };
    const wallet = fakeAgentWallet({
      quoteSwap: async (input): Promise<AgentWalletQuote> => {
        quoteCallCount += 1;
        const amount = quoteCallCount === 1 ? "0.0075" : "0.0073";
        return {
          quoteId: "quote-native-freshness",
          fromSymbol: input.fromSymbol,
          toSymbol: input.toSymbol,
          fromChainId: input.fromChainId,
          toChainId: input.toChainId,
          amount,
          raw: `quote:
  destAssetAmount: "7300000000000000"
  minDestAssetAmount: "7263500000000000"
  feeData:
    metabridge:
      usd: "0.04"
`,
        };
      },
      executeQuote: async (): Promise<AgentWalletPendingRequest> => {
        executeCalls.push("executeQuote");
        throw new Error("fresh native balance drift must block execution");
      },
    });
    const quoteResult = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings,
      nowUnixSeconds: 1_000,
      scanner: scanner([], [
        nativeBalance({
          chainId: 42161,
          amount: "0.01",
          amountRaw: "10000000000000000",
          usdValue: "2",
        }),
        nativeBalance({ chainId: 59144, amount: "0.02", usdValue: "40" }),
      ]),
      agentWallet: wallet,
      tokenRegistry: tokenRegistry(),
    });
    const reviewedPlan = internalExecutionPlanForResult(quoteResult);

    const driftCases = [
      {
        id: "reserve",
        balance: nativeBalance({
          chainId: 42161,
          amount: "0.004",
          amountRaw: "4000000000000000",
          usdValue: "0.8",
        }),
        reasonCode: "balance_or_reserve_changed",
      },
      {
        id: "raw",
        balance: nativeBalance({
          chainId: 42161,
          amount: "0.01",
          amountRaw: "7000000000000000",
          usdValue: "2",
        }),
        reasonCode: "raw_balance_changed",
      },
    ];
    for (const driftCase of driftCases) {
      await expect(runSweepPipeline({
        mode: "execute",
        allowDemoAccount: false,
        includeRaw: false,
        waitForMfa: true,
        settings,
        nowUnixSeconds: 1_000,
        scanner: scanner([], [
          driftCase.balance,
          nativeBalance({ chainId: 59144, amount: "0.02", usdValue: "40" }),
        ]),
        agentWallet: wallet,
        statusStore: new InMemoryStatusStore(),
        jobStore: new InMemorySweepJobStore(() => 1_000),
        tokenRegistry: tokenRegistry(),
        tokenRegistryMetadata: signedRegistryMetadata(),
        tokenRegistryHash: signedRegistryMetadata().sha256,
        sweepId: `fresh-native-balance-drift-${driftCase.id}`,
        previewIntentHash: "c".repeat(64),
        expectedPreviewHash: previewHash(quoteResult.preview),
        reviewedPlan,
        reviewedPreview: quoteResult.preview,
      })).rejects.toMatchObject({
        code: "PREVIEW_INTENT_INVALID",
        details: {
          check: "fresh_native_balance",
          reasonCode: driftCase.reasonCode,
        },
      });
    }

    expect(executeCalls).toEqual([]);

    const validScanner = scanner([], [
      nativeBalance({
        chainId: 42161,
        amount: "0.01",
        amountRaw: "10000000000000000",
        usdValue: "2",
      }),
      nativeBalance({
        chainId: 59144,
        amount: "0.02",
        amountRaw: "20000000000000000",
        usdValue: "40",
      }),
    ]);
    const scanValidNativeBalances = validScanner.scanNativeBalances!.bind(validScanner);
    let destinationBalanceReadCount = 0;
    validScanner.scanNativeBalances = async (account, chainIds, options) => {
      const balances = await scanValidNativeBalances(account, chainIds, options);
      if (chainIds.length !== 1 || chainIds[0] !== 59144) {
        return balances;
      }
      const destinationIncreaseRaw = destinationBalanceReadCount++ === 0
        ? 0n
        : 7_263_500_000_000_000n;
      const amountRaw = String(20_000_000_000_000_000n + destinationIncreaseRaw);
      return balances.map((balance) => balance.chainId === 59144
        ? { ...balance, amountRaw }
        : balance);
    };

    const validResult = await runSweepPipeline({
      mode: "execute",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings,
      nowUnixSeconds: 1_000,
      scanner: validScanner,
      agentWallet: fakeAgentWallet(),
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry: tokenRegistry(),
      tokenRegistryMetadata: signedRegistryMetadata(),
      tokenRegistryHash: signedRegistryMetadata().sha256,
      sweepId: "fresh-native-balance-valid",
      previewIntentHash: "c".repeat(64),
      expectedPreviewHash: previewHash(quoteResult.preview),
      reviewedPlan,
      reviewedPreview: quoteResult.preview,
    });
    expect(validResult.executionResult).toMatchObject({
      status: "completed",
      agentWalletQuoteIds: ["quote-native-freshness"],
    });

    const unchangedDestinationResult = await runSweepPipeline({
      mode: "execute",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings,
      nowUnixSeconds: 1_000,
      scanner: scanner([], [
        nativeBalance({
          chainId: 42161,
          amount: "0.01",
          amountRaw: "10000000000000000",
          usdValue: "2",
        }),
        nativeBalance({
          chainId: 59144,
          amount: "0.02",
          amountRaw: "20000000000000000",
          usdValue: "40",
        }),
      ]),
      agentWallet: fakeAgentWallet(),
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry: tokenRegistry(),
      tokenRegistryMetadata: signedRegistryMetadata(),
      tokenRegistryHash: signedRegistryMetadata().sha256,
      sweepId: "fresh-native-destination-unchanged",
      previewIntentHash: "c".repeat(64),
      expectedPreviewHash: previewHash(quoteResult.preview),
      reviewedPlan,
      reviewedPreview: quoteResult.preview,
      env: {
        SWEEP_DUST_POST_BALANCE_ATTEMPTS: "1",
        SWEEP_DUST_POST_BALANCE_DELAY_MS: "0",
      },
    });
    expect(unchangedDestinationResult.executionResult).toMatchObject({
      status: "failed",
      errors: ["post_execution_destination_balance_not_increased"],
      assetOutcomes: [expect.objectContaining({
        status: "failed",
        reasonCode: "post_execution_destination_balance_not_increased",
      })],
    });
  });

  it("keeps non-bridgeable native balances visible as protected inventory", async () => {
    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        sourceChainIds: [42161, 56, 10],
        destinationChainId: 10,
        destinationSymbol: "ETH",
        minNetProfitUsd: "0",
        nativeGasReserveUsd: "0.50",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([], [
        nativeBalance({ chainId: 42161, symbol: "ETH", amount: "0.0001", usdValue: "0.14" }),
        nativeBalance({ chainId: 56, symbol: "BNB", amount: "0.04993", usdValue: "0.06" }),
        nativeBalance({ chainId: 10, symbol: "ETH", amount: "0.0001", usdValue: "0.16" }),
      ]),
      agentWallet: fakeAgentWallet(),
      tokenRegistry: tokenRegistry(),
    });

    expect(result.preview.steps).toEqual([]);
    expect(result.plan.skipped).toEqual(expect.arrayContaining([
      expect.objectContaining({
        chainId: 42161,
        symbol: "ETH",
        code: "policy",
        diagnosticCode: "policy_native_reserve_protected",
        reason: "Native balance is at or below the protected native gas reserve",
      }),
      expect.objectContaining({
        chainId: 56,
        symbol: "BNB",
        code: "policy",
        diagnosticCode: "policy_native_reserve_protected",
        reason: "Native balance is at or below the protected native gas reserve",
      }),
      expect.objectContaining({
        chainId: 10,
        symbol: "ETH",
        code: "unsupported",
        diagnosticCode: "unsupported_destination_native",
        reason: "Destination-chain native balance is not swept",
      }),
    ]));
  });

  it("does not duplicate destination native inventory outside the current source scope", async () => {
    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        sourceChainIds: [42161],
        destinationChainId: 10,
        destinationSymbol: "ETH",
        minNetProfitUsd: "0",
        nativeGasReserveUsd: "0.50",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([], [
        nativeBalance({ chainId: 42161, symbol: "ETH", amount: "0.0001", usdValue: "0.14" }),
        nativeBalance({ chainId: 10, symbol: "ETH", amount: "0.0001", usdValue: "0.16" }),
      ]),
      agentWallet: fakeAgentWallet(),
      tokenRegistry: tokenRegistry(),
    });

    expect(result.plan.skipped).toEqual([
      expect.objectContaining({
        chainId: 42161,
        diagnosticCode: "policy_native_reserve_protected",
      }),
    ]);
  });

  it("preserves native gas reserve independently for each source chain", async () => {
    const quoteCalls: Array<{ fromChainId: number; amount: string }> = [];
    const wallet = fakeAgentWallet({
      quoteSwap: async (input): Promise<AgentWalletQuote> => {
        quoteCalls.push({
          fromChainId: input.fromChainId,
          amount: input.amount,
        });
        return {
          quoteId: "quote-base-native-dust",
          fromSymbol: input.fromSymbol,
          toSymbol: input.toSymbol,
          fromChainId: input.fromChainId,
          toChainId: input.toChainId,
          amount: input.amount,
          raw: `quote:
  destAssetAmount: "7300000000000000"
  minDestAssetAmount: "7200000000000000"
  feeData:
    metabridge:
      usd: "0.04"
`,
        };
      },
    });

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        sourceChainIds: [42161, 8453],
        destinationChainId: 59144,
        minNetProfitUsd: "0",
        nativeGasReserveUsd: "0.50",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([], [
        nativeBalance({ chainId: 42161, amount: "0.0001", usdValue: "0.14" }),
        nativeBalance({ chainId: 8453, amount: "0.01", usdValue: "2" }),
        nativeBalance({ chainId: 59144, amount: "0.001", usdValue: "2" }),
      ]),
      agentWallet: wallet,
      tokenRegistry: tokenRegistry(),
    });

    expect(quoteCalls).toEqual([
      { fromChainId: 8453, amount: "0.0075" },
      { fromChainId: 8453, amount: "0.0073" },
    ]);
    expect(result.preview.steps).toEqual([
      expect.objectContaining({
        type: "native_bridge",
        sourceChainId: 8453,
        destinationChainId: 59144,
        sellSymbol: "ETH",
        sellAmountHuman: "0.0073",
      }),
    ]);
    expect(result.preview.skipped).toEqual(expect.arrayContaining([
      expect.objectContaining({
        chainId: 42161,
        symbol: "ETH",
        diagnosticCode: "policy_native_reserve_protected",
      }),
    ]));
  });

  it("skips native dust bridge when route fees push it below the minimum net", async () => {
    const wallet = fakeAgentWallet({
      quoteSwap: async (input): Promise<AgentWalletQuote> => ({
        quoteId: "quote-native-dust",
        fromSymbol: input.fromSymbol,
        toSymbol: input.toSymbol,
        fromChainId: input.fromChainId,
        toChainId: input.toChainId,
        amount: input.amount,
        raw: `quote:
  destAssetAmount: "7300000000000000"
  minDestAssetAmount: "7200000000000000"
  feeData:
    metabridge:
      usd: "0.04"
`,
      }),
    });

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        sourceChainIds: [42161],
        destinationChainId: 59144,
        minNetProfitUsd: "1.49",
        nativeGasReserveUsd: "0.50",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([], [
        nativeBalance({ chainId: 42161, amount: "0.01", usdValue: "2" }),
        nativeBalance({ chainId: 59144, amount: "0.02", usdValue: "40" }),
      ]),
      agentWallet: wallet,
      tokenRegistry: tokenRegistry(),
    });

    expect(result.preview.steps).toEqual([]);
    expect(result.preview.skipped).toEqual(expect.arrayContaining([
      expect.objectContaining({
        chainId: 42161,
        symbol: "ETH",
        code: "not_profitable",
        reason: "Native bridge net USD 1.42 is below minimum 1.49",
      }),
    ]));
  });

  it("skips native dust bridge when verified surplus is below nativeMinBridgeUsd", async () => {
    const wallet = fakeAgentWallet({
      quoteSwap: async (input): Promise<AgentWalletQuote> => ({
        quoteId: "quote-native-dust",
        fromSymbol: input.fromSymbol,
        toSymbol: input.toSymbol,
        fromChainId: input.fromChainId,
        toChainId: input.toChainId,
        amount: input.amount,
        raw: `quote:
  destAssetAmount: "7300000000000000"
  minDestAssetAmount: "7200000000000000"
  feeData:
    metabridge:
      usd: "0.04"
`,
      }),
    });

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        sourceChainIds: [42161],
        destinationChainId: 59144,
        minNetProfitUsd: "0",
        nativeGasReserveUsd: "0.50",
        nativeMinBridgeUsd: "1.50",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([], [
        nativeBalance({ chainId: 42161, amount: "0.01", usdValue: "2" }),
        nativeBalance({ chainId: 59144, amount: "0.02", usdValue: "40" }),
      ]),
      agentWallet: wallet,
      tokenRegistry: tokenRegistry(),
    });

    expect(result.preview.steps).toEqual([]);
    expect(result.preview.skipped).toEqual(expect.arrayContaining([
      expect.objectContaining({
        chainId: 42161,
        symbol: "ETH",
        code: "not_profitable",
        reason: "Native bridge value 1.46 USD is below native bridge minimum 1.50",
      }),
    ]));
  });

  it("sanitizes native bridge all-quotes parse failures with the classified quote reason", async () => {
    const wallet = fakeAgentWallet({
      quoteSwap: async (): Promise<AgentWalletQuote> => {
        throw new SweepDustError(
          "MetaMask Agent Wallet all-quotes output is invalid",
          "AGENT_WALLET_PARSE_FAILED",
          { field: "output" },
        );
      },
    });

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        sourceChainIds: [42161],
        destinationChainId: 59144,
        minNetProfitUsd: "0",
        nativeGasReserveUsd: "0.50",
        nativeMinBridgeUsd: "0",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([], [
        nativeBalance({ chainId: 42161, amount: "0.01", usdValue: "2" }),
        nativeBalance({ chainId: 59144, amount: "0.02", usdValue: "0" }),
      ]),
      agentWallet: wallet,
      tokenRegistry: tokenRegistry(),
    });

    expect(result.preview.steps).toEqual([]);
    expect(result.preview.skipped).toEqual(expect.arrayContaining([
      expect.objectContaining({
        chainId: 42161,
        symbol: "ETH",
        code: "no_quote",
        diagnosticCode: "no_quote_agent_wallet_output_validation_failed",
        reason: "Quote unavailable: MetaMask Agent Wallet quote output validation failed",
      }),
    ]));
  });

  it("skips native dust bridge before quoting when destination already meets destinationNativeTargetUsd", async () => {
    const quoteCalls: unknown[] = [];
    const wallet = fakeAgentWallet({
      quoteSwap: async (input): Promise<AgentWalletQuote> => {
        quoteCalls.push(input);
        throw new Error("native bridge should not be quoted when destination already meets the target");
      },
    });

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        sourceChainIds: [42161],
        destinationChainId: 59144,
        minNetProfitUsd: "0",
        nativeGasReserveUsd: "0.50",
        destinationNativeTargetUsd: "10",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([], [
        nativeBalance({ chainId: 42161, amount: "0.01", usdValue: "2" }),
        nativeBalance({ chainId: 59144, amount: "0.02", usdValue: "40" }),
      ]),
      agentWallet: wallet,
      tokenRegistry: tokenRegistry(),
    });

    expect(quoteCalls).toEqual([]);
    expect(result.preview.steps).toEqual([]);
    expect(result.preview.skipped).toEqual(expect.arrayContaining([
      expect.objectContaining({
        chainId: 42161,
        symbol: "ETH",
        code: "not_profitable",
        reason: "Destination native balance 40 USD already meets destination native target 10",
      }),
    ]));
  });

  it("caps native dust bridge amount with nativeSweepPercent", async () => {
    const quoteCalls: Array<{ amount: string }> = [];
    const wallet = fakeAgentWallet({
      quoteSwap: async (input): Promise<AgentWalletQuote> => {
        quoteCalls.push({ amount: input.amount });
        return {
          quoteId: "quote-native-half",
          fromSymbol: input.fromSymbol,
          toSymbol: input.toSymbol,
          fromChainId: input.fromChainId,
          toChainId: input.toChainId,
          amount: input.amount,
          raw: `quote:
  destAssetAmount: "3750000000000000"
  minDestAssetAmount: "3700000000000000"
  feeData:
    metabridge:
      usd: "0"
`,
        };
      },
    });

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        sourceChainIds: [42161],
        destinationChainId: 59144,
        minNetProfitUsd: "0",
        nativeGasReserveUsd: "0.50",
        nativeSweepPercent: "50",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([], [
        nativeBalance({ chainId: 42161, amount: "0.01", usdValue: "2" }),
        nativeBalance({ chainId: 59144, amount: "0.001", usdValue: "2" }),
      ]),
      agentWallet: wallet,
      tokenRegistry: tokenRegistry(),
    });

    expect(quoteCalls).toEqual([{ amount: "0.00375" }]);
    expect(result.preview.steps).toEqual([
      expect.objectContaining({
        type: "native_bridge",
        sellAmountHuman: "0.00375",
        estimatedUsdValue: "0.75",
      }),
    ]);
  });

  it("skips native dust bridge before quoting when nativeSweepPercent is 0", async () => {
    const quoteCalls: unknown[] = [];
    const wallet = fakeAgentWallet({
      quoteSwap: async (input): Promise<AgentWalletQuote> => {
        quoteCalls.push(input);
        throw new Error("native bridge should not be quoted when nativeSweepPercent is 0");
      },
    });

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        sourceChainIds: [42161],
        destinationChainId: 59144,
        minNetProfitUsd: "0",
        nativeGasReserveUsd: "0.50",
        nativeSweepPercent: "0",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([], [
        nativeBalance({ chainId: 42161, amount: "0.01", usdValue: "2" }),
        nativeBalance({ chainId: 59144, amount: "0.001", usdValue: "2" }),
      ]),
      agentWallet: wallet,
      tokenRegistry: tokenRegistry(),
    });

    expect(quoteCalls).toEqual([]);
    expect(result.preview.steps).toEqual([]);
    expect(result.preview.skipped).toEqual(expect.arrayContaining([
      expect.objectContaining({
        chainId: 42161,
        symbol: "ETH",
        code: "not_profitable",
        reason: "Native sweep percent is 0",
      }),
    ]));
  });

  it("skips native dust bridge when route fee estimates do not stabilize before preserving the source reserve", async () => {
    const fees = ["0.04", "0.06", "0.08", "0.10"];
    const quoteCalls: unknown[] = [];
    const wallet = fakeAgentWallet({
      quoteSwap: async (input): Promise<AgentWalletQuote> => {
        quoteCalls.push(input);
        const fee = fees[Math.min(quoteCalls.length - 1, fees.length - 1)] ?? "0.10";
        return {
          quoteId: "quote-native-dust",
          fromSymbol: input.fromSymbol,
          toSymbol: input.toSymbol,
          fromChainId: input.fromChainId,
          toChainId: input.toChainId,
          amount: input.amount,
          raw: `quote:
  destAssetAmount: "7300000000000000"
  minDestAssetAmount: "7200000000000000"
  feeData:
    metabridge:
      usd: "${fee}"
`,
        };
      },
    });

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        sourceChainIds: [42161],
        destinationChainId: 59144,
        minNetProfitUsd: "0",
        nativeGasReserveUsd: "0.50",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([], [
        nativeBalance({ chainId: 42161, amount: "0.01", usdValue: "2" }),
        nativeBalance({ chainId: 59144, amount: "0.02", usdValue: "40" }),
      ]),
      agentWallet: wallet,
      tokenRegistry: tokenRegistry(),
    });

    expect(result.preview.steps).toEqual([]);
    expect(result.preview.skipped).toEqual(expect.arrayContaining([
      expect.objectContaining({
        chainId: 42161,
        symbol: "ETH",
        reason: "Quote unavailable: Native bridge fee estimate did not stabilize before preserving the source gas reserve",
      }),
    ]));
    expect(quoteCalls).toHaveLength(3);
  });

  it("does not fail the preview when optional native dust scanning is unavailable", async () => {
    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        sourceChainIds: [42161],
        destinationChainId: 59144,
        minNetProfitUsd: "0",
      },
      nowUnixSeconds: 1_000,
      scanner: {
        scan: async () => [],
        scanNativeBalances: async () => {
          throw new SweepDustError("MetaMask Agent Wallet command failed", "AGENT_WALLET_COMMAND_FAILED");
        },
      },
      agentWallet: fakeAgentWallet(),
      tokenRegistry: tokenRegistry(),
    });

    expect(result.preview.steps).toEqual([]);
    expect(result.preview.skipped).toEqual([]);
  });

  it("keeps dust when native gas top-up value exceeds the deprecated total cap", async () => {
    const wallet = fakeAgentWallet({
      quoteSwap: async (input): Promise<AgentWalletQuote> => {
        if (input.fromSymbol === "ETH" && input.toSymbol === "ETH") {
          return {
            quoteId: "quote-large-gas-top-up",
            fromSymbol: input.fromSymbol,
            toSymbol: input.toSymbol,
            fromChainId: input.fromChainId,
            toChainId: input.toChainId,
            amount: input.amount,
            raw: `quote:
  destAssetAmount: "5000000000000000"
  minDestAssetAmount: "4900000000000000"
  feeData:
    metabridge:
      usd: "0.02"
`,
          };
        }

        return {
          quoteId: "quote-dust",
          fromSymbol: input.fromSymbol,
          toSymbol: input.toSymbol,
          fromChainId: input.fromChainId,
          toChainId: input.toChainId,
          amount: input.amount,
          raw: `quote:
  destAssetAmount: "1000000000000000"
  minDestAssetAmount: "990000000000000"
  feeData:
    metabridge:
      usd: "0.03"
`,
        };
      },
    });

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        sourceChainIds: [42161],
        destinationChainId: 59144,
        minNetProfitUsd: "0",
        maxTotalSweepUsd: "5",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([arbBalance()], [
        nativeBalance({ chainId: 42161, amount: "0", usdValue: "0" }),
        nativeBalance({ chainId: 59144, amount: "0.1", usdValue: "200" }),
      ]),
      agentWallet: wallet,
      tokenRegistry: tokenRegistry([
        {
          chainId: 42161,
          token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
          symbol: "ARB",
          decimals: 18,
        },
      ]),
      env: { SWEEP_DUST_NATIVE_GAS_RESERVE_USD: "10" },
    });

    expect(result.preview.steps.map((step) => step.type)).toEqual(["gas_top_up", "bridge"]);
    expect(result.preview.skipped).toEqual([]);
  });

  it("executes quoted steps through the provided status store", async () => {
    const statusStore = new InMemoryStatusStore();
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const result = await runSweepPipeline({
      mode: "execute",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings: { ...defaultSettings(), minNetProfitUsd: "0" },
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      agentWallet: fakeAgentWallet(),
      statusStore,
      jobStore,
      tokenRegistry: tokenRegistry(),
      tokenRegistryMetadata: signedRegistryMetadata(),
      tokenRegistryHash: signedRegistryMetadata().sha256,
      sweepId: "test-sweep",
      previewIntentHash: "c".repeat(64),
      expectedPreviewHash: await reviewedPreviewHashFor({
        settings: { ...defaultSettings(), minNetProfitUsd: "0" },
      }),
    });

    expect(result.executionResult).toMatchObject({
      status: "completed",
      agentWalletQuoteIds: ["quote-1"],
      errors: [],
    });
    expect(statusStore.events("test-sweep")).toContainEqual(
      expect.objectContaining({ type: "completed" }),
    );
    expect(result.job).toMatchObject({
      sweepId: "test-sweep",
      status: "completed",
      quoteIds: ["quote-1"],
      pollingIds: ["poll-1"],
      transactionHashes: ["0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],
    });
    expect(jobStore.get("test-sweep")).toMatchObject({
      status: "completed",
      transactionHashes: ["0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],
    });
  });

  it("persists the canonical unknown-submission state without retrying executeQuote", async () => {
    const settings = { ...defaultSettings(), minNetProfitUsd: "0" };
    let executeQuoteCalls = 0;
    const wallet = fakeAgentWallet({
      executeQuote: async (): Promise<AgentWalletPendingRequest> => {
        executeQuoteCalls += 1;
        throw new Error("transport closed after possible submission");
      },
    });
    const reviewed = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings,
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      agentWallet: wallet,
      tokenRegistry: tokenRegistry(),
    });
    const jobStore = new InMemorySweepJobStore(() => 1_000);

    const result = await runSweepPipeline({
      mode: "execute",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings,
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      agentWallet: wallet,
      statusStore: new InMemoryStatusStore(),
      jobStore,
      tokenRegistry: tokenRegistry(),
      tokenRegistryMetadata: signedRegistryMetadata(),
      tokenRegistryHash: signedRegistryMetadata().sha256,
      sweepId: "canonical-unknown-submission",
      previewIntentHash: "c".repeat(64),
      expectedPreviewHash: previewHash(reviewed.preview),
      reviewedPlan: internalExecutionPlanForResult(reviewed),
      reviewedPreview: reviewed.preview,
    });

    expect(executeQuoteCalls).toBe(1);
    expect(result.executionResult).toMatchObject({
      status: "failed",
      executionStateUncertain: true,
    });
    expect(result.job).toMatchObject({
      status: "running",
      errors: expect.arrayContaining(["submission_state_unknown"]),
    });
    expect(jobStore.get("canonical-unknown-submission")?.errors).not.toContain(
      "agent_wallet_execution_state_uncertain",
    );
  });

  it("persists a wrong BYOK unlock as a terminal pre-submit blocker without retrying", async () => {
    const settings = { ...defaultSettings(), minNetProfitUsd: "0" };
    let executeQuoteCalls = 0;
    const wallet = fakeAgentWallet({
      executeQuote: async (): Promise<AgentWalletPendingRequest> => {
        executeQuoteCalls += 1;
        throw new SweepDustError(
          "MetaMask Agent Wallet could not unlock the local BYOK wallet",
          "AGENT_WALLET_NOT_READY",
          { adapter: "cli", blocker: "byok_wallet_unlock_failed" },
        );
      },
    });
    const reviewed = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings,
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      agentWallet: wallet,
      tokenRegistry: tokenRegistry(),
    });
    const jobStore = new InMemorySweepJobStore(() => 1_000);

    const result = await runSweepPipeline({
      mode: "execute",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings,
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      agentWallet: wallet,
      statusStore: new InMemoryStatusStore(),
      jobStore,
      tokenRegistry: tokenRegistry(),
      tokenRegistryMetadata: signedRegistryMetadata(),
      tokenRegistryHash: signedRegistryMetadata().sha256,
      sweepId: "byok-unlock-failed-before-submit",
      previewIntentHash: "c".repeat(64),
      expectedPreviewHash: previewHash(reviewed.preview),
      reviewedPlan: internalExecutionPlanForResult(reviewed),
      reviewedPreview: reviewed.preview,
    });

    expect(executeQuoteCalls).toBe(1);
    expect(result.executionResult).toMatchObject({
      status: "failed",
      executionStateUncertain: false,
      errors: ["agent_wallet_byok_unlock_failed"],
    });
    expect(result.job).toMatchObject({
      status: "failed",
      errors: ["agent_wallet_byok_unlock_failed"],
      quoteIds: ["quote-1"],
      pollingIds: [],
    });
    expect(jobStore.get("byok-unlock-failed-before-submit")?.errors).not.toContain(
      "submission_state_unknown",
    );
  });

  it("rejects execute mode before scanning when no reviewed preview hash is provided", async () => {
    const calls: string[] = [];
    const wallet = fakeAgentWallet({
      walletAddress: async () => {
        calls.push("walletAddress");
        return userAccount;
      },
      quoteSwap: async (): Promise<AgentWalletQuote> => {
        calls.push("quoteSwap");
        throw new Error("quote should not be requested");
      },
      executeQuote: async (): Promise<AgentWalletPendingRequest> => {
        calls.push("executeQuote");
        throw new Error("quote should not be executed");
      },
    });

    await expect(
      runSweepPipeline({
        mode: "execute",
        allowDemoAccount: false,
        includeRaw: false,
        waitForMfa: true,
        settings: defaultSettings(),
        nowUnixSeconds: 1_000,
        scanner: {
          scan: async () => {
            calls.push("scan");
            return [lineaBalance()];
          },
        },
        agentWallet: wallet,
        statusStore: new InMemoryStatusStore(),
        tokenRegistry: tokenRegistry(),
        tokenRegistryMetadata: signedRegistryMetadata(),
        tokenRegistryHash: signedRegistryMetadata().sha256,
        sweepId: "missing-preview-hash",
      }),
    ).rejects.toMatchObject({
      code: "PREVIEW_INTENT_INVALID",
      details: {
        gate: "sweep_reasoning_gate",
        check: "previewHash",
      },
    });
    expect(calls).toEqual([]);
  });

  it("rejects execute mode before scanning when executable registry metadata is not governed", async () => {
    const calls: string[] = [];
    await expect(
      runSweepPipeline({
        mode: "execute",
        allowDemoAccount: false,
        includeRaw: false,
        waitForMfa: true,
        settings: defaultSettings(),
        nowUnixSeconds: 1_000,
        scanner: {
          scan: async () => {
            calls.push("scan");
            return [lineaBalance()];
          },
        },
        agentWallet: fakeAgentWallet(),
        statusStore: new InMemoryStatusStore(),
        tokenRegistry: [
          {
            chainId: 59144,
            token: lineaToken,
            symbol: "LINEA",
            decimals: 18,
          },
        ],
        tokenRegistryMetadata: signedRegistryMetadata(),
        tokenRegistryHash: signedRegistryMetadata().sha256,
        previewIntentHash: "c".repeat(64),
        expectedPreviewHash: "reviewed-preview-hash",
        sweepId: "ungoverned-registry",
      }),
    ).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      message: "Real execution requires governed executable token registry metadata",
    });
    expect(calls).toEqual([]);
  });

  it("rejects execute mode before scanning when the bound token registry hash differs from signed metadata", async () => {
    const calls: string[] = [];
    const wallet = fakeAgentWallet({
      walletAddress: async () => {
        calls.push("walletAddress");
        return userAccount;
      },
      quoteSwap: async (): Promise<AgentWalletQuote> => {
        calls.push("quoteSwap");
        throw new Error("quote should not be requested");
      },
    });

    await expect(
      runSweepPipeline({
        mode: "execute",
        allowDemoAccount: false,
        includeRaw: false,
        waitForMfa: true,
        settings: defaultSettings(),
        nowUnixSeconds: 1_000,
        scanner: {
          scan: async () => {
            calls.push("scan");
            return [lineaBalance()];
          },
        },
        agentWallet: wallet,
        statusStore: new InMemoryStatusStore(),
        tokenRegistry: tokenRegistry(),
        tokenRegistryMetadata: signedRegistryMetadata(),
        tokenRegistryHash: "b".repeat(64),
        previewIntentHash: "c".repeat(64),
        expectedPreviewHash: "a".repeat(64),
        sweepId: "registry-hash-mismatch",
      }),
    ).rejects.toMatchObject({
      code: "PREVIEW_INTENT_INVALID",
      details: {
        gate: "sweep_reasoning_gate",
        check: "tokenRegistryHash",
      },
    });
    expect(calls).toEqual([]);
  });

  it("updates an already queued job instead of creating a second snapshot from scratch", async () => {
    const statusStore = new InMemoryStatusStore();
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    jobStore.create({
      sweepId: "queued-sweep",
      mode: "execute",
      idempotencyKey: "button-click-1",
      userAccount: "pending",
      sourceChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
    });

    const result = await runSweepPipeline({
      mode: "execute",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings: { ...defaultSettings(), minNetProfitUsd: "0" },
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      agentWallet: fakeAgentWallet(),
      statusStore,
      jobStore,
      tokenRegistry: tokenRegistry(),
      tokenRegistryMetadata: signedRegistryMetadata(),
      tokenRegistryHash: signedRegistryMetadata().sha256,
      sweepId: "queued-sweep",
      previewIntentHash: "c".repeat(64),
      expectedPreviewHash: await reviewedPreviewHashFor({
        settings: { ...defaultSettings(), minNetProfitUsd: "0" },
      }),
    });

    expect(result.job).toMatchObject({
      sweepId: "queued-sweep",
      status: "completed",
      idempotencyKey: "button-click-1",
      userAccount,
    });
    expect(jobStore.list()).toHaveLength(1);
  });

  it("accepts AUTHENTICATED Agent Wallet auth status output for execute readiness", async () => {
    const result = await runSweepPipeline({
      mode: "execute",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings: { ...defaultSettings(), minNetProfitUsd: "0" },
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      agentWallet: fakeAgentWallet({
        authStatus: async () => "status: AUTHENTICATED\n",
      }),
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry: tokenRegistry(),
      tokenRegistryMetadata: signedRegistryMetadata(),
      tokenRegistryHash: signedRegistryMetadata().sha256,
      sweepId: "authenticated-status-sweep",
      previewIntentHash: "c".repeat(64),
      expectedPreviewHash: await reviewedPreviewHashFor({
        settings: { ...defaultSettings(), minNetProfitUsd: "0" },
      }),
    });

    expect(result.executionResult).toMatchObject({
      status: "completed",
    });
    expect(result.job).toMatchObject({
      sweepId: "authenticated-status-sweep",
      status: "completed",
    });
  });

  it("rejects duplicate Agent Wallet readiness fields before quote or execute", async () => {
    const calls: string[] = [];
    const wallet = fakeAgentWallet({
      authStatus: async () => "authenticated: false\nauthenticated: true\n",
      quoteSwap: async () => {
        calls.push("quoteSwap");
        throw new Error("quote should not be requested");
      },
      executeQuote: async () => {
        calls.push("executeQuote");
        throw new Error("execute should not be requested");
      },
    });

    await expect(runSweepPipeline({
      mode: "execute",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings: { ...defaultSettings(), minNetProfitUsd: "0" },
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      agentWallet: wallet,
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry: tokenRegistry(),
      tokenRegistryMetadata: signedRegistryMetadata(),
      tokenRegistryHash: signedRegistryMetadata().sha256,
      sweepId: "duplicate-readiness-sweep",
      previewIntentHash: "c".repeat(64),
      expectedPreviewHash: "0".repeat(64),
    })).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
      details: { field: "authenticated" },
    });
    expect(calls).toEqual([]);
  });

  it("accepts server wallet mode for execute readiness", async () => {
    const result = await runSweepPipeline({
      mode: "execute",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings: { ...defaultSettings(), minNetProfitUsd: "0" },
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      agentWallet: fakeAgentWallet({
        initShow: async () => "walletMode: server\ntradingMode: guard\n",
      }),
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry: tokenRegistry(),
      tokenRegistryMetadata: signedRegistryMetadata(),
      tokenRegistryHash: signedRegistryMetadata().sha256,
      sweepId: "server-mode-sweep",
      previewIntentHash: "c".repeat(64),
      expectedPreviewHash: await reviewedPreviewHashFor({
        settings: { ...defaultSettings(), minNetProfitUsd: "0" },
      }),
    });

    expect(result.executionResult).toMatchObject({
      status: "completed",
    });
  });

  it("accepts reviewed data-wrapped readiness for execute", async () => {
    const settings = { ...defaultSettings(), minNetProfitUsd: "0" };
    const result = await runSweepPipeline({
      mode: "execute",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings,
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      agentWallet: fakeAgentWallet({
        authStatus: async () => "ok: true\ndata:\n  authenticated: true\n  summary:\n    signedInAs: private-user\n",
        initShow: async () => "ok: true\ndata:\n  walletMode: server-wallet\n  tradingMode: guard\n",
      }),
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry: tokenRegistry(),
      tokenRegistryMetadata: signedRegistryMetadata(),
      tokenRegistryHash: signedRegistryMetadata().sha256,
      sweepId: "data-wrapped-readiness-sweep",
      previewIntentHash: "c".repeat(64),
      expectedPreviewHash: await reviewedPreviewHashFor({ settings }),
    });

    expect(result.executionResult).toMatchObject({
      status: "completed",
    });
    expect(JSON.stringify(result, (_key, value) =>
      typeof value === "bigint" ? value.toString() : value,
    )).not.toContain("private-user");
  });

  it("rejects BYOK execute mode without explicit existing-wallet local consent", async () => {
    const calls: string[] = [];
    const byokWallet = fakeAgentWallet({
      initShow: async () => "walletMode: byok\ntradingMode:\n",
      quoteSwap: async (): Promise<AgentWalletQuote> => {
        calls.push("quoteSwap");
        throw new Error("quote should not be requested");
      },
    });

    await expect(
      runSweepPipeline({
        mode: "execute",
        allowDemoAccount: false,
        includeRaw: false,
        waitForMfa: true,
        settings: { ...defaultSettings(), minNetProfitUsd: "0" },
        nowUnixSeconds: 1_000,
        scanner: scanner([lineaBalance()]),
        agentWallet: byokWallet,
        statusStore: new InMemoryStatusStore(),
        jobStore: new InMemorySweepJobStore(() => 1_000),
        tokenRegistry: tokenRegistry(),
        tokenRegistryMetadata: signedRegistryMetadata(),
        tokenRegistryHash: signedRegistryMetadata().sha256,
        sweepId: "byok-without-consent-sweep",
        previewIntentHash: "c".repeat(64),
        expectedPreviewHash: "0".repeat(64),
      }),
    ).rejects.toMatchObject({
      code: "AGENT_WALLET_NOT_READY",
      details: {
        walletMode: "byok",
        executionBoundary: "guard-mode",
      },
    });
    expect(calls).toEqual([]);
  });

  it("accepts explicitly bounded BYOK local execution for existing wallet sweeps", async () => {
    const result = await runSweepPipeline({
      mode: "execute",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings: { ...defaultSettings(), minNetProfitUsd: "0" },
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      agentWallet: fakeAgentWallet({
        initShow: async () => "walletMode: byok\ntradingMode:\nmnemonicEncrypted: true\n",
      }),
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry: tokenRegistry(),
      tokenRegistryMetadata: signedRegistryMetadata(),
      tokenRegistryHash: signedRegistryMetadata().sha256,
      sweepId: "byok-local-existing-wallet-sweep",
      previewIntentHash: "c".repeat(64),
      expectedPreviewHash: await reviewedPreviewHashFor({
        settings: { ...defaultSettings(), minNetProfitUsd: "0" },
      }),
      env: {
        SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
        SWEEP_DUST_EXISTING_WALLET_LOCAL_EXECUTE_CONSENT: "I_UNDERSTAND_LOCAL_BYOK_IS_NOT_GUARD_MODE",
        MM_PASSWORD: "local-byok-password",
      },
    });

    expect(result.executionResult).toMatchObject({
      status: "completed",
    });
  });

  it("rejects encrypted BYOK execution when the runtime unlock is missing", async () => {
    await expect(
      runSweepPipeline({
        mode: "execute",
        allowDemoAccount: false,
        includeRaw: false,
        waitForMfa: true,
        settings: { ...defaultSettings(), minNetProfitUsd: "0" },
        nowUnixSeconds: 1_000,
        scanner: scanner([lineaBalance()]),
        agentWallet: fakeAgentWallet({
          initShow: async () => "walletMode: byok\ntradingMode:\nmnemonicEncrypted: true\n",
        }),
        statusStore: new InMemoryStatusStore(),
        jobStore: new InMemorySweepJobStore(() => 1_000),
        tokenRegistry: tokenRegistry(),
        tokenRegistryMetadata: signedRegistryMetadata(),
        tokenRegistryHash: signedRegistryMetadata().sha256,
        sweepId: "encrypted-byok-local-existing-wallet-sweep",
        previewIntentHash: "c".repeat(64),
        expectedPreviewHash: "0".repeat(64),
        env: {
          SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
          SWEEP_DUST_EXISTING_WALLET_LOCAL_EXECUTE_CONSENT: "I_UNDERSTAND_LOCAL_BYOK_IS_NOT_GUARD_MODE",
        },
      }),
    ).rejects.toMatchObject({
      code: "AGENT_WALLET_NOT_READY",
      details: {
        executionBoundary: "existing-wallet-local-bounded",
        blockers: expect.arrayContaining([
          "Encrypted BYOK runtime unlock is required for execution",
        ]),
      },
    });
  });

  it("rejects unencrypted BYOK execution without quoting or executing", async () => {
    const calls: string[] = [];
    const unencryptedByokWallet = fakeAgentWallet({
      initShow: async () => "walletMode: byok\ntradingMode:\nmnemonicEncrypted: false\n",
      quoteSwap: async (): Promise<AgentWalletQuote> => {
        calls.push("quoteSwap");
        throw new Error("quote should not be requested");
      },
      executeQuote: async (): Promise<AgentWalletPendingRequest> => {
        calls.push("executeQuote");
        throw new Error("quote should not be executed");
      },
    });

    await expect(
      runSweepPipeline({
        mode: "execute",
        allowDemoAccount: false,
        includeRaw: false,
        waitForMfa: true,
        settings: { ...defaultSettings(), minNetProfitUsd: "0" },
        nowUnixSeconds: 1_000,
        scanner: scanner([lineaBalance()]),
        agentWallet: unencryptedByokWallet,
        statusStore: new InMemoryStatusStore(),
        jobStore: new InMemorySweepJobStore(() => 1_000),
        tokenRegistry: tokenRegistry(),
        tokenRegistryMetadata: signedRegistryMetadata(),
        tokenRegistryHash: signedRegistryMetadata().sha256,
        sweepId: "unencrypted-byok-local-existing-wallet-sweep",
        previewIntentHash: "c".repeat(64),
        expectedPreviewHash: "0".repeat(64),
        env: {
          SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
          SWEEP_DUST_EXISTING_WALLET_LOCAL_EXECUTE_CONSENT: "I_UNDERSTAND_LOCAL_BYOK_IS_NOT_GUARD_MODE",
          MM_PASSWORD: "local-byok-password",
        },
      }),
    ).rejects.toMatchObject({
      code: "AGENT_WALLET_NOT_READY",
      details: {
        executionBoundary: "existing-wallet-local-bounded",
        blockers: expect.arrayContaining([
          "Sweep Dust execution requires an encrypted BYOK mnemonic",
        ]),
      },
    });
    expect(calls).toEqual([]);
  });

  it("rejects execute mode before quoting when Agent Wallet is not ready", async () => {
    const calls: string[] = [];
    const notReadyWallet = fakeAgentWallet({
      authStatus: async () => "authenticated: false\n",
      initShow: async () => "walletMode: eoa\ntradingMode: manual\n",
      quoteSwap: async (): Promise<AgentWalletQuote> => {
        calls.push("quoteSwap");
        throw new Error("quote should not be requested");
      },
      executeQuote: async (): Promise<AgentWalletPendingRequest> => {
        calls.push("executeQuote");
        throw new Error("quote should not be executed");
      },
    });

    await expect(
      runSweepPipeline({
        mode: "execute",
        allowDemoAccount: false,
        includeRaw: false,
        waitForMfa: true,
        settings: { ...defaultSettings(), minNetProfitUsd: "0" },
        nowUnixSeconds: 1_000,
        scanner: scanner([lineaBalance()]),
        agentWallet: notReadyWallet,
        statusStore: new InMemoryStatusStore(),
        jobStore: new InMemorySweepJobStore(() => 1_000),
        tokenRegistry: tokenRegistry(),
        tokenRegistryMetadata: signedRegistryMetadata(),
        tokenRegistryHash: signedRegistryMetadata().sha256,
        sweepId: "not-ready-sweep",
        previewIntentHash: "c".repeat(64),
        expectedPreviewHash: "0".repeat(64),
      }),
    ).rejects.toMatchObject({
      code: "AGENT_WALLET_NOT_READY",
      details: {
        authenticated: false,
        walletMode: "eoa",
        tradingMode: "manual",
      },
    });
    expect(calls).toEqual([]);
  });

  it("rejects execute mode before scanning when strict mode requires a verified signed token registry", async () => {
    const calls: string[] = [];
    const agentWallet = fakeAgentWallet({
      quoteSwap: async (): Promise<AgentWalletQuote> => {
        calls.push("quoteSwap");
        throw new Error("quote should not be requested");
      },
      executeQuote: async (): Promise<AgentWalletPendingRequest> => {
        calls.push("executeQuote");
        throw new Error("quote should not be executed");
      },
    });

    await expect(
      runSweepPipeline({
        mode: "execute",
        allowDemoAccount: false,
        includeRaw: false,
        waitForMfa: true,
        settings: { ...defaultSettings(), minNetProfitUsd: "0" },
        nowUnixSeconds: 1_000,
        scanner: {
          scan: async () => {
            calls.push("scan");
            return [lineaBalance()];
          },
        },
        agentWallet,
        statusStore: new InMemoryStatusStore(),
        jobStore: new InMemorySweepJobStore(() => 1_000),
        tokenRegistry: tokenRegistry(),
        tokenRegistryMetadata: {
          sourcePath: "in-memory",
          sha256: "a".repeat(64),
          tokenCount: 1,
          signature: { verified: false },
        },
        sweepId: "unsigned-registry-sweep",
        env: { SWEEP_DUST_REQUIRE_SIGNED_TOKEN_REGISTRY_FOR_EXECUTE: "true" },
      }),
    ).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      message: "Real execution requires a verified signed token registry",
    });
    expect(calls).toEqual([]);
  });

  it("executes when strict mode has a verified signed token registry", async () => {
    const result = await runSweepPipeline({
      mode: "execute",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings: { ...defaultSettings(), minNetProfitUsd: "0" },
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      agentWallet: fakeAgentWallet(),
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry: tokenRegistry(),
      tokenRegistryMetadata: {
        sourcePath: "in-memory",
        sha256: "a".repeat(64),
        tokenCount: 1,
        signature: { verified: true },
      },
      tokenRegistryHash: "a".repeat(64),
      sweepId: "signed-registry-sweep",
      env: { SWEEP_DUST_REQUIRE_SIGNED_TOKEN_REGISTRY_FOR_EXECUTE: "true" },
      previewIntentHash: "c".repeat(64),
      expectedPreviewHash: await reviewedPreviewHashFor({
        settings: { ...defaultSettings(), minNetProfitUsd: "0" },
        env: { SWEEP_DUST_REQUIRE_SIGNED_TOKEN_REGISTRY_FOR_EXECUTE: "true" },
      }),
    });

    expect(result.executionResult).toMatchObject({
      status: "completed",
      agentWalletQuoteIds: ["quote-1"],
    });
  });

  it("does not call executeQuote when a retained reviewed plan contains raw calldata", async () => {
    const executeCalls: string[] = [];
    const settings = { ...defaultSettings(), minNetProfitUsd: "0" };
    const quoteResult = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings,
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      agentWallet: fakeAgentWallet(),
      tokenRegistry: tokenRegistry(),
    });
    const retainedPlan = internalExecutionPlanForResult(quoteResult);
    const reviewedPlan = {
      ...retainedPlan,
      steps: retainedPlan.steps.map((step, index) => index === 0
        ? { ...step, quote: { ...step.quote, data: "0xabcdef" as `0x${string}` } }
        : step),
    };

    await expect(runSweepPipeline({
      mode: "execute",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings,
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      agentWallet: fakeAgentWallet({
        executeQuote: async (): Promise<AgentWalletPendingRequest> => {
          executeCalls.push("executeQuote");
          throw new Error("tampered plan must not execute");
        },
      }),
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry: tokenRegistry(),
      tokenRegistryMetadata: signedRegistryMetadata(),
      tokenRegistryHash: signedRegistryMetadata().sha256,
      sweepId: "retained-plan-calldata",
      previewIntentHash: "c".repeat(64),
      expectedPreviewHash: previewHash(quoteResult.preview),
      reviewedPlan,
      reviewedPreview: quoteResult.preview,
    })).rejects.toMatchObject({ code: "EXECUTION_FAILED" });

    expect(executeCalls).toEqual([]);
  });

  it("stops a retained execution when consent expires during fresh preflight", async () => {
    const settings = { ...defaultSettings(), minNetProfitUsd: "0" };
    const reviewed = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings,
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance()]),
      agentWallet: fakeAgentWallet(),
      tokenRegistry: tokenRegistry(),
    });
    const executeCalls: string[] = [];
    const clock = [1_000, 5_000];

    await expect(runSweepPipeline({
      mode: "execute",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings,
      nowUnixSeconds: 1_000,
      currentUnixSeconds: () => clock.shift() ?? 5_000,
      scanner: scanner([lineaBalance()]),
      agentWallet: fakeAgentWallet({
        executeQuote: async (): Promise<AgentWalletPendingRequest> => {
          executeCalls.push("executeQuote");
          throw new Error("expired consent must not execute");
        },
      }),
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry: tokenRegistry(),
      tokenRegistryMetadata: signedRegistryMetadata(),
      tokenRegistryHash: signedRegistryMetadata().sha256,
      sweepId: "retained-policy-expired-during-preflight",
      previewIntentHash: "c".repeat(64),
      expectedPreviewHash: previewHash(reviewed.preview),
      reviewedPlan: internalExecutionPlanForResult(reviewed),
      reviewedPreview: reviewed.preview,
    })).rejects.toMatchObject({ code: "POLICY_EXPIRED" });

    expect(executeCalls).toEqual([]);
  });

  it("requires a fresh Preview when any quote expires in a multi-step plan", async () => {
    const settings = {
      ...defaultSettings(),
      sourceChainIds: [59144, 42161],
      minNetProfitUsd: "0",
    };
    const balances = [lineaBalance(), arbBalance()];
    const registry = tokenRegistry([tokenRegistryEntry({
      chainId: 42161,
      token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
      symbol: "ARB",
    })]);
    const quoteCalls: number[] = [];
    const executeCalls: string[] = [];
    let refreshing = false;
    const agentWallet = fakeAgentWallet({
      quoteSwap: async (quoteInput): Promise<AgentWalletQuote> => {
        quoteCalls.push(quoteInput.fromChainId);
        const quoteId = `${refreshing ? "refreshed" : "reviewed"}-${quoteInput.fromChainId}`;
        return {
          quoteId,
          fromSymbol: quoteInput.fromSymbol,
          toSymbol: quoteInput.toSymbol,
          fromChainId: quoteInput.fromChainId,
          toChainId: quoteInput.toChainId,
          amount: quoteInput.amount,
          raw: `quoteId: ${quoteId}\nquote:\n  destAssetAmount: "372106937124085"\n  minDestAssetAmount: "370246402438464"\n  feeData:\n    metabridge:\n      usd: "0.005510701965815235"\n`,
        };
      },
      executeQuote: async (quoteId): Promise<AgentWalletPendingRequest> => {
        executeCalls.push(quoteId);
        return {
          pollingId: `poll-${executeCalls.length}`,
          status: "COMPLETED",
          intent: "Bounded test execution",
        };
      },
    });
    const reviewed = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings,
      nowUnixSeconds: 1_000,
      scanner: scanner(balances),
      agentWallet,
      tokenRegistry: registry,
    });
    const retainedPlan = internalExecutionPlanForResult(reviewed);
    const reviewedPlan = {
      ...retainedPlan,
      steps: retainedPlan.steps.map((step) => step.quote.chainId === 59144
        ? { ...step, quote: { ...step.quote, expiresAtUnixSeconds: 1_000 } }
        : step),
    };
    quoteCalls.length = 0;
    refreshing = true;

    await expect(runSweepPipeline({
      mode: "execute",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings,
      nowUnixSeconds: 1_000,
      scanner: scanner(balances),
      agentWallet,
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry: registry,
      tokenRegistryMetadata: { ...signedRegistryMetadata(), tokenCount: 2 },
      tokenRegistryHash: signedRegistryMetadata().sha256,
      sweepId: "partial-requote-sweep",
      previewIntentHash: "c".repeat(64),
      expectedPreviewHash: previewHash(reviewed.preview),
      reviewedPlan,
      reviewedPreview: reviewed.preview,
    })).rejects.toMatchObject({
      code: "EXECUTION_FAILED",
      details: { reasonCode: "execution_quote_expired" },
    });

    expect(quoteCalls).toEqual([]);
    expect(executeCalls).toEqual([]);
  });

  it("requires a fresh Preview when a consolidation quote expires", async () => {
    const secondToken = "0x2222222222222222222222222222222222222222" as HexAddress;
    const firstBalance = { ...arbBalance(), usdValue: "2" };
    const secondBalance: DustBalance = {
      chainId: 42161,
      token: secondToken,
      symbol: "ARB2",
      decimals: 18,
      balanceRaw: 2_000_000_000_000_000_000n,
      humanAmount: "2",
      usdValue: "2",
      isDust: true,
    };
    const settings = {
      ...defaultSettings(),
      sourceChainIds: [42161],
      destinationChainId: 59144,
      minNetProfitUsd: "0",
    };
    const registry = tokenRegistry([
      tokenRegistryEntry({
        chainId: 42161,
        token: firstBalance.token,
        symbol: firstBalance.symbol,
      }),
      tokenRegistryEntry({
        chainId: 42161,
        token: secondToken,
        symbol: "ARB2",
      }),
    ]);
    const quoteCalls: Array<{ fromSymbol: string; fromChainId: number; toChainId: number }> = [];
    const executeCalls: string[] = [];
    let quoteSequence = 0;
    let refreshing = false;
    const agentWallet = fakeAgentWallet({
      quoteSwap: async (quoteInput): Promise<AgentWalletQuote> => {
        quoteCalls.push({
          fromSymbol: quoteInput.fromSymbol,
          fromChainId: quoteInput.fromChainId,
          toChainId: quoteInput.toChainId,
        });
        quoteSequence += 1;
        const localSwap = quoteInput.fromChainId === quoteInput.toChainId;
        const nativeBridge = quoteInput.fromSymbol === "ETH" && !localSwap;
        const outputRaw = nativeBridge
          ? "300"
          : quoteInput.fromSymbol === "ARB2"
            ? "200"
            : "100";
        const feeUsd = localSwap || nativeBridge ? "0.01" : "0.10";
        return {
          quoteId: `${refreshing ? "fresh" : "reviewed"}-${quoteSequence}`,
          fromSymbol: quoteInput.fromSymbol,
          toSymbol: quoteInput.toSymbol,
          fromChainId: quoteInput.fromChainId,
          toChainId: quoteInput.toChainId,
          amount: quoteInput.amount,
          raw: `quoteId: internal\nquote:\n  destAssetAmount: "${outputRaw}"\n  minDestAssetAmount: "${outputRaw}"\n  feeData:\n    metabridge:\n      usd: "${feeUsd}"\n`,
        };
      },
      executeQuote: async (quoteId): Promise<AgentWalletPendingRequest> => {
        executeCalls.push(quoteId);
        return {
          pollingId: `poll-${executeCalls.length}`,
          status: "COMPLETED",
          intent: "Bounded consolidation execution",
        };
      },
    });
    const balances = [firstBalance, secondBalance];
    const insufficientNativeBalances = [nativeBalance({
      chainId: 42161,
      amount: "0.0000000000000003",
      amountRaw: "300",
      usdValue: "0.000001",
      assetId: "eip155:42161/slip44:60",
    })];
    const blockedReviewed = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings,
      nowUnixSeconds: 1_000,
      scanner: scanner(balances, insufficientNativeBalances),
      agentWallet,
      tokenRegistry: registry,
    });
    const blockedPlan = internalExecutionPlanForResult(blockedReviewed);
    expect(blockedPlan.steps).toEqual([]);
    expect(blockedPlan.skipped.filter((skip) => skip.token !== "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"))
      .toHaveLength(2);

    quoteCalls.length = 0;
    const nativeBalances = [nativeBalance({
      chainId: 42161,
      amount: "0.001",
      amountRaw: "1000000000000000",
      usdValue: "1",
      assetId: "eip155:42161/slip44:60",
    })];
    const reviewed = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings,
      nowUnixSeconds: 1_000,
      scanner: scanner(balances, nativeBalances),
      agentWallet,
      tokenRegistry: registry,
    });
    const retainedPlan = internalExecutionPlanForResult(reviewed);
    expect(retainedPlan.steps.map((step) => step.type)).toEqual(["swap", "swap", "native_bridge"]);
    expect(retainedPlan.steps.map((step) => "routeRole" in step ? step.routeRole : undefined)).toEqual([
      "source_native_consolidation",
      "source_native_consolidation",
      "source_native_consolidation",
    ]);
    const reviewedPlan = {
      ...retainedPlan,
      steps: retainedPlan.steps.map((step, index) => index === 0
        ? { ...step, quote: { ...step.quote, expiresAtUnixSeconds: 1_000 } }
        : step),
    };
    quoteCalls.length = 0;
    refreshing = true;

    await expect(runSweepPipeline({
      mode: "execute",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings,
      nowUnixSeconds: 1_000,
      scanner: scanner(balances, nativeBalances),
      agentWallet,
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry: registry,
      tokenRegistryMetadata: { ...signedRegistryMetadata(), tokenCount: 3 },
      tokenRegistryHash: signedRegistryMetadata().sha256,
      sweepId: "consolidation-requote-sweep",
      previewIntentHash: "c".repeat(64),
      expectedPreviewHash: previewHash(reviewed.preview),
      reviewedPlan,
      reviewedPreview: reviewed.preview,
    })).rejects.toMatchObject({
      code: "EXECUTION_FAILED",
      details: { reasonCode: "execution_quote_expired" },
    });

    expect(quoteCalls).toEqual([]);
    expect(executeCalls).toEqual([]);
  });

  it("rejects execute mode when no executable steps are available", async () => {
    const calls: string[] = [];
    const agentWallet = fakeAgentWallet({
      executeQuote: async (): Promise<AgentWalletPendingRequest> => {
        calls.push("executeQuote");
        throw new Error("empty plan should not execute");
      },
    });

    await expect(
      runSweepPipeline({
        mode: "execute",
        allowDemoAccount: false,
        includeRaw: false,
        waitForMfa: true,
        settings: { ...defaultSettings(), minNetProfitUsd: "0" },
        nowUnixSeconds: 1_000,
        scanner: scanner([]),
        agentWallet,
        statusStore: new InMemoryStatusStore(),
        jobStore: new InMemorySweepJobStore(() => 1_000),
        tokenRegistry: tokenRegistry(),
        tokenRegistryMetadata: signedRegistryMetadata(),
        tokenRegistryHash: signedRegistryMetadata().sha256,
        sweepId: "empty-execute-sweep",
        previewIntentHash: "c".repeat(64),
        expectedPreviewHash: await reviewedPreviewHashFor({
          settings: { ...defaultSettings(), minNetProfitUsd: "0" },
          balances: [],
        }),
      }),
    ).rejects.toMatchObject({
      code: "NO_EXECUTABLE_STEPS",
      details: {
        skippedCount: 0,
      },
    });
    expect(calls).toEqual([]);
  });

  it("records a sanitized gate UNCERTAIN before executeQuote when registry binding is absent", async () => {
    const calls: string[] = [];
    const statusStore = new InMemoryStatusStore();
    const agentWallet = fakeAgentWallet({
      executeQuote: async (): Promise<AgentWalletPendingRequest> => {
        calls.push("executeQuote");
        throw new Error("gate must stop execution");
      },
    });

    await expect(
      runSweepPipeline({
        mode: "execute",
        allowDemoAccount: false,
        includeRaw: false,
        waitForMfa: true,
        settings: { ...defaultSettings(), minNetProfitUsd: "0" },
        nowUnixSeconds: 1_000,
        scanner: scanner([lineaBalance()]),
        agentWallet,
        statusStore,
        jobStore: new InMemorySweepJobStore(() => 1_000),
        tokenRegistry: tokenRegistry(),
        tokenRegistryMetadata: signedRegistryMetadata(),
        sweepId: "gate-uncertain-sweep",
        previewIntentHash: "c".repeat(64),
        expectedPreviewHash: await reviewedPreviewHashFor({
          settings: { ...defaultSettings(), minNetProfitUsd: "0" },
        }),
      }),
    ).rejects.toMatchObject({ code: "PREVIEW_INTENT_INVALID" });

    expect(calls).toEqual([]);
    expect(statusStore.events("gate-uncertain-sweep")).toContainEqual(
      expect.objectContaining({
        type: "policy",
        userVisibleMessage: "Sweep reasoning gate blocked execution",
        metadata: expect.objectContaining({
          gate: "sweep_reasoning_gate",
          verdict: "UNCERTAIN",
          stage: "preflight",
          reasonCodes: ["token_registry_hash_missing"],
        }),
      }),
    );
  });
  it("records a sanitized gate BLOCK before executeQuote", async () => {
    const calls: string[] = [];
    const statusStore = new InMemoryStatusStore();
    const agentWallet = fakeAgentWallet({
      executeQuote: async (): Promise<AgentWalletPendingRequest> => {
        calls.push("executeQuote");
        throw new Error("gate must stop execution");
      },
    });

    await expect(
      runSweepPipeline({
        mode: "execute",
        allowDemoAccount: false,
        includeRaw: false,
        waitForMfa: true,
        settings: { ...defaultSettings(), minNetProfitUsd: "0" },
        nowUnixSeconds: 1_000,
        scanner: scanner([lineaBalance()]),
        agentWallet,
        statusStore,
        jobStore: new InMemorySweepJobStore(() => 1_000),
        tokenRegistry: tokenRegistry(),
        tokenRegistryMetadata: signedRegistryMetadata(),
        tokenRegistryHash: signedRegistryMetadata().sha256,
        sweepId: "gate-audit-sweep",
        previewIntentHash: "c".repeat(64),
        expectedPreviewHash: "0".repeat(64),
      }),
    ).rejects.toMatchObject({ code: "PREVIEW_INTENT_INVALID" });

    expect(calls).toEqual([]);
    expect(statusStore.events("gate-audit-sweep")).toContainEqual(
      expect.objectContaining({
        type: "policy",
        userVisibleMessage: "Sweep reasoning gate blocked execution",
        metadata: expect.objectContaining({
          gate: "sweep_reasoning_gate",
          verdict: "BLOCK",
          stage: "execution",
          reasonCodes: ["preview_hash_mismatch"],
        }),
      }),
    );
  });
  it("rejects execute mode when the recomputed preview no longer matches the reviewed preview hash", async () => {
    const calls: string[] = [];
    const agentWallet = fakeAgentWallet({
      executeQuote: async (): Promise<AgentWalletPendingRequest> => {
        calls.push("executeQuote");
        throw new Error("changed preview should not execute");
      },
    });

    await expect(
      runSweepPipeline({
        mode: "execute",
        allowDemoAccount: false,
        includeRaw: false,
        waitForMfa: true,
        settings: { ...defaultSettings(), minNetProfitUsd: "0" },
        nowUnixSeconds: 1_000,
        scanner: scanner([lineaBalance()]),
        agentWallet,
        statusStore: new InMemoryStatusStore(),
        jobStore: new InMemorySweepJobStore(() => 1_000),
        tokenRegistry: tokenRegistry(),
        tokenRegistryMetadata: signedRegistryMetadata(),
        tokenRegistryHash: signedRegistryMetadata().sha256,
        sweepId: "changed-preview-sweep",
        previewIntentHash: "c".repeat(64),
        expectedPreviewHash: "0".repeat(64),
      }),
    ).rejects.toMatchObject({
      code: "PREVIEW_INTENT_INVALID",
      details: {
        gate: "sweep_reasoning_gate",
        check: "previewHash",
        expectedPreviewHash: "0".repeat(64),
      },
    });
    expect(calls).toEqual([]);
  });
});

describe("quote-verified external discovery valuation", () => {
  it("uses the higher quote source valuation for curated tokens before applying the per-token cap", async () => {
    const executeQuote = vi.fn(async (): Promise<AgentWalletPendingRequest> => ({
      pollingId: "must-not-submit",
      status: "COMPLETED",
      intent: "must not execute",
    }));
    const baseWallet = fakeAgentWallet();
    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        minNetProfitUsd: "0",
        maxDustUsdPerToken: "100",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance({
        executionEvidenceState: "verified",
        usdValue: "1",
      })]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async (input) => ({
          ...(await baseWallet.quoteSwap(input)),
          sourceUsdValue: "200",
        }),
        executeQuote,
      }),
      tokenRegistry: tokenRegistry(),
    });

    expect(result.balances[0]).toMatchObject({
      usdValue: "200",
      executionEvidenceState: "verified",
    });
    expect(result.plan.steps).toEqual([]);
    expect(result.policy.tokenPermissions).toEqual([]);
    expect(result.plan.skipped).toContainEqual(expect.objectContaining({
      diagnosticCode: "policy_dust_max",
    }));
    expect(executeQuote).not.toHaveBeenCalled();
  });

  it("binds the exact higher curated quote valuation into permission, outflow, and profitability", async () => {
    const baseWallet = fakeAgentWallet();
    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        minNetProfitUsd: "10",
        maxDustUsdPerToken: "100",
        maxTotalSweepUsd: "100",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance({
        executionEvidenceState: "verified",
        usdValue: "1",
      })]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async (input) => ({
          ...(await baseWallet.quoteSwap(input)),
          sourceUsdValue: "40.123456789012345678",
        }),
      }),
      tokenRegistry: tokenRegistry(),
    });

    expect(result.balances[0]?.usdValue).toBe("40.123456789012345678");
    expect(result.policy.tokenPermissions[0]?.maxUsdValue).toBe("40.123456789012345678");
    expect(result.plan.steps).toHaveLength(1);
    expect(result.plan.steps[0]).toMatchObject({
      type: "swap",
      balance: { usdValue: "40.123456789012345678" },
    });
  });

  it("admits an RPC-resolved discovery balance after the Agent Wallet quote verifies its source USD value", async () => {
    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: { ...defaultSettings(), minNetProfitUsd: "0" },
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance({
        executionEvidenceState: "unverified",
        executionEvidenceUnavailableReason: "discovery_valuation_unverified",
        usdValue: "0.5",
      })]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async () => ({
          ...(await fakeAgentWallet().quoteSwap({
            fromSymbol: "LINEA",
            toSymbol: "ETH",
            fromChainId: 59144,
            toChainId: 59144,
            amount: "250",
            slippagePercent: "10",
          })),
          sourceUsdValue: "0.7",
        }),
      }),
      tokenRegistry: tokenRegistry(),
    });

    expect(result.plan.steps).toHaveLength(1);
    expect(result.balances[0]).toMatchObject({
      usdValue: "0.7",
      executionEvidenceState: "verified",
    });
    expect(result.policy.tokenPermissions[0]).toMatchObject({ maxUsdValue: "0.7" });
  });

  it("does not let Agent Wallet lower a higher discovery valuation below the dust cap", async () => {
    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: { ...defaultSettings(), minNetProfitUsd: "0" },
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance({
        executionEvidenceState: "unverified",
        executionEvidenceUnavailableReason: "discovery_valuation_unverified",
        usdValue: "999",
      })]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async () => ({
          ...(await fakeAgentWallet().quoteSwap({
            fromSymbol: "LINEA",
            toSymbol: "ETH",
            fromChainId: 59144,
            toChainId: 59144,
            amount: "250",
            slippagePercent: "10",
          })),
          sourceUsdValue: "0.7",
        }),
      }),
      tokenRegistry: tokenRegistry(),
    });

    expect(result.plan.steps).toEqual([]);
    expect(result.balances[0]).toMatchObject({
      usdValue: "999",
      executionEvidenceState: "verified",
    });
    expect(result.plan.skipped).toContainEqual(expect.objectContaining({
      diagnosticCode: "policy_dust_max",
    }));
  });

  it("revalidates an external discovery balance from retained quote evidence before reviewed execute", async () => {
    const settings = { ...defaultSettings(), minNetProfitUsd: "0" };
    const discoveredBalance = lineaBalance({
      executionEvidenceState: "unverified",
      executionEvidenceUnavailableReason: "discovery_valuation_unverified",
      usdValue: "0.5",
    });
    const baseWallet = fakeAgentWallet();
    const wallet = fakeAgentWallet({
      quoteSwap: async (input) => ({
        ...(await baseWallet.quoteSwap(input)),
        sourceUsdValue: "0.7",
      }),
    });
    const balanceScanner = scanner([discoveredBalance]);
    const registry = tokenRegistry();
    const reviewed = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings,
      nowUnixSeconds: 1_000,
      scanner: balanceScanner,
      agentWallet: wallet,
      tokenRegistry: registry,
    });

    const executed = await runSweepPipeline({
      mode: "execute",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings,
      nowUnixSeconds: 1_001,
      scanner: balanceScanner,
      agentWallet: wallet,
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_001),
      tokenRegistry: registry,
      tokenRegistryMetadata: signedRegistryMetadata(),
      tokenRegistryHash: signedRegistryMetadata().sha256,
      sweepId: "quote-verified-discovery-execute",
      previewIntentHash: "c".repeat(64),
      expectedPreviewHash: previewHash(reviewed.preview),
      reviewedPlan: internalExecutionPlanForResult(reviewed),
      reviewedPreview: reviewed.preview,
    });

    expect(executed.executionResult).toMatchObject({ status: "completed" });
  });

  it("blocks reviewed execute when quote evidence exceeds the scanner valuation and permission cap", async () => {
    const executeQuote = vi.fn(async (): Promise<AgentWalletPendingRequest> => ({
      pollingId: "must-not-submit",
      status: "COMPLETED",
      intent: "must not execute",
    }));
    const settings = {
      ...defaultSettings(),
      minNetProfitUsd: "0",
      maxDustUsdPerToken: "100",
    };
    const balance = lineaBalance({
      executionEvidenceState: "verified",
      usdValue: "1",
    });
    const baseWallet = fakeAgentWallet();
    const wallet = fakeAgentWallet({
      quoteSwap: async (input) => ({
        ...(await baseWallet.quoteSwap(input)),
        sourceUsdValue: "1",
      }),
      executeQuote,
    });
    const registry = tokenRegistry();
    const reviewed = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings,
      nowUnixSeconds: 1_000,
      scanner: scanner([balance]),
      agentWallet: wallet,
      tokenRegistry: registry,
    });
    const reviewedPlan = internalExecutionPlanForResult(reviewed);
    const reviewedStep = reviewedPlan.steps[0];
    const reviewedPermission = reviewedPlan.policy.tokenPermissions[0];
    expect(reviewedStep?.type).toBe("swap");
    expect(reviewedPermission).toBeDefined();
    if (!reviewedStep || reviewedStep.type !== "swap" || !reviewedPermission) {
      throw new Error("Expected a reviewed token swap fixture");
    }
    reviewedStep.quote.sourceUsdValue = "200";
    reviewedPermission.maxUsdValue = "100";

    await expect(runSweepPipeline({
      mode: "execute",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings,
      nowUnixSeconds: 1_001,
      scanner: scanner([balance]),
      agentWallet: wallet,
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_001),
      tokenRegistry: registry,
      tokenRegistryMetadata: signedRegistryMetadata(),
      tokenRegistryHash: signedRegistryMetadata().sha256,
      sweepId: "conservative-quote-valuation-execute",
      previewIntentHash: "c".repeat(64),
      expectedPreviewHash: previewHash(reviewed.preview),
      reviewedPlan,
      reviewedPreview: reviewed.preview,
    })).rejects.toMatchObject({
      code: "PREVIEW_INTENT_INVALID",
      details: {
        check: "fresh_token_balance",
        reasonCode: "balance_or_value_changed",
      },
    });
    expect(executeQuote).not.toHaveBeenCalled();
  });

  it("keeps an external discovery balance non-executable when the quote omits source USD evidence", async () => {
    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: { ...defaultSettings(), minNetProfitUsd: "0" },
      nowUnixSeconds: 1_000,
      scanner: scanner([lineaBalance({
        executionEvidenceState: "unverified",
        executionEvidenceUnavailableReason: "discovery_valuation_unverified",
      })]),
      agentWallet: fakeAgentWallet(),
      tokenRegistry: tokenRegistry(),
    });

    expect(result.plan.steps).toEqual([]);
    expect(result.plan.skipped).toEqual([
      expect.objectContaining({ diagnosticCode: "discovery_valuation_unverified" }),
    ]);
  });

  it("prunes only failed quoteIds, matches duplicate-symbol outcomes one-to-one, and preserves partially_completed across post-balance checks (M-11)", async () => {
    const settings = { ...defaultSettings(), minNetProfitUsd: "0" };
    const duplicateLineaToken = secondLineaToken;
    const balances = [
      lineaBalance({ balanceRaw: 250_000_000_000_000_000_000n, usdValue: "1.25" }),
      lineaBalance({ token: duplicateLineaToken, symbol: "LINEA", balanceRaw: 300_000_000_000_000_000_000n, usdValue: "1.50" }),
    ];
    const registry = tokenRegistry([
      tokenRegistryEntry({ token: duplicateLineaToken, symbol: "LINEA" }),
    ]);
    let quoteIndex = 0;
    const wallet = fakeAgentWallet({
      quoteSwap: async (input): Promise<AgentWalletQuote> => {
        quoteIndex += 1;
        const quoteId = quoteIndex === 1 ? "quote-first-linea" : "quote-second-linea";
        return {
          quoteId,
          fromSymbol: input.fromSymbol,
          toSymbol: input.toSymbol,
          fromChainId: input.fromChainId,
          toChainId: input.toChainId,
          amount: input.amount,
          raw: `quoteId: ${quoteId}
quote:
  destAssetAmount: "372106937124085"
  minDestAssetAmount: "370246402438464"
  feeData:
    metabridge:
      usd: "0.01"
`,
        };
      },
      executeQuote: async (quoteId): Promise<AgentWalletPendingRequest> => ({
        pollingId: `poll-${quoteId}`,
        status: "COMPLETED",
        intent: "Swap completed",
      }),
    });

    const reviewed = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings,
      nowUnixSeconds: 1_000,
      scanner: scanner(balances),
      agentWallet: wallet,
      tokenRegistry: registry,
    });
    const reviewedPlan = internalExecutionPlanForResult(reviewed);
    expect(reviewedPlan.steps).toHaveLength(2);
    const firstStep = reviewedPlan.steps[0] as Extract<typeof reviewedPlan.steps[number], { type: "swap" }>;
    const secondStep = reviewedPlan.steps[1] as Extract<typeof reviewedPlan.steps[number], { type: "swap" }>;

    const executeScanner: BalanceScanner = {
      scan: async () => balances,
      tokenBalanceRaw: async ({ token }) =>
        token.toLowerCase() === firstStep.balance.token.toLowerCase()
          ? 0n
          : secondStep.balance.balanceRaw,
    };
    const jobStore = new InMemorySweepJobStore(() => 1_000);
    const result = await runSweepPipeline({
      mode: "execute",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings,
      nowUnixSeconds: 1_000,
      scanner: executeScanner,
      agentWallet: wallet,
      statusStore: new InMemoryStatusStore(),
      jobStore,
      tokenRegistry: registry,
      tokenRegistryMetadata: signedRegistryMetadata(),
      tokenRegistryHash: signedRegistryMetadata().sha256,
      sweepId: "m11-partial-source-verification",
      previewIntentHash: "c".repeat(64),
      expectedPreviewHash: previewHash(reviewed.preview),
      reviewedPlan,
      reviewedPreview: reviewed.preview,
      env: {
        SWEEP_DUST_POST_BALANCE_ATTEMPTS: "1",
        SWEEP_DUST_POST_BALANCE_DELAY_MS: "0",
      },
    });

    expect(result.executionResult).toMatchObject({
      status: "partially_completed",
      completedAgentWalletQuoteIds: [firstStep.quote.agentWalletQuoteId],
      errors: ["post_execution_balance_not_reduced"],
      assetOutcomes: [
        expect.objectContaining({
          status: "completed",
          estimatedUsdValue: firstStep.balance.usdValue,
        }),
        expect.objectContaining({
          status: "failed",
          estimatedUsdValue: secondStep.balance.usdValue,
          reasonCode: "post_execution_balance_not_reduced",
        }),
      ],
    });
    expect(result.job).toMatchObject({
      status: "failed",
      creditedRecoveryQuoteIds: [firstStep.quote.agentWalletQuoteId],
      balanceVerifiedRecoveryQuoteIds: [],
    });
  });

  it("still verifies remaining completed cross-chain destination balance when source verification turns completed into partially_completed (M-11)", async () => {
    const settings = {
      ...defaultSettings(),
      sourceChainIds: [42161, 59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
      minNetProfitUsd: "0",
    };
    const arb = arbBalance();
    const linea = lineaBalance();
    const registry = tokenRegistry([
      tokenRegistryEntry({
        chainId: arb.chainId,
        token: arb.token,
        symbol: arb.symbol,
        decimals: arb.decimals,
      }),
    ]);
    let quoteIndex = 0;
    const wallet = fakeAgentWallet({
      quoteSwap: async (input): Promise<AgentWalletQuote> => {
        quoteIndex += 1;
        const quoteId = `quote-mixed-${quoteIndex}`;
        return {
          quoteId,
          fromSymbol: input.fromSymbol,
          toSymbol: input.toSymbol,
          fromChainId: input.fromChainId,
          toChainId: input.toChainId,
          amount: input.amount,
          raw: `quoteId: ${quoteId}
quote:
  destAssetAmount: "372106937124085"
  minDestAssetAmount: "370246402438464"
  feeData:
    metabridge:
      usd: "0.01"
`,
        };
      },
      executeQuote: async (quoteId): Promise<AgentWalletPendingRequest> => ({
        pollingId: `poll-${quoteId}`,
        status: "COMPLETED",
        intent: "Completed",
      }),
    });

    const reviewed = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings,
      nowUnixSeconds: 1_000,
      scanner: scanner([arb, linea], [
        nativeBalance({ chainId: 42161, amount: "0.01", amountRaw: "10000000000000000", usdValue: "20" }),
        nativeBalance({ chainId: 59144, amount: "0.01", amountRaw: "10000000000000000", usdValue: "20" }),
      ]),
      agentWallet: wallet,
      tokenRegistry: registry,
    });
    const reviewedPlan = internalExecutionPlanForResult(reviewed);
    const bridgeStep = reviewedPlan.steps.find((step) => step.type === "bridge");
    expect(bridgeStep).toBeDefined();

    const executeScanner: BalanceScanner = {
      scan: async () => [arb, linea],
      scanNativeBalances: async () => [
        nativeBalance({ chainId: 42161, amount: "0.01", amountRaw: "10000000000000000", usdValue: "20" }),
        nativeBalance({ chainId: 59144, amount: "0.01", amountRaw: "10000000000000000", usdValue: "20" }),
      ],
      tokenBalanceRaw: async ({ chainId }) => (chainId === 42161 ? 0n : linea.balanceRaw),
    };
    const result = await runSweepPipeline({
      mode: "execute",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings,
      nowUnixSeconds: 1_000,
      scanner: executeScanner,
      agentWallet: wallet,
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry: registry,
      tokenRegistryMetadata: signedRegistryMetadata(),
      tokenRegistryHash: signedRegistryMetadata().sha256,
      sweepId: "m11-dest-after-partial-source",
      previewIntentHash: "c".repeat(64),
      expectedPreviewHash: previewHash(reviewed.preview),
      reviewedPlan,
      reviewedPreview: reviewed.preview,
      env: {
        SWEEP_DUST_POST_BALANCE_ATTEMPTS: "1",
        SWEEP_DUST_POST_BALANCE_DELAY_MS: "0",
      },
    });

    expect(result.executionResult).toMatchObject({
      status: "failed",
      completedAgentWalletQuoteIds: [],
      errors: [
        "post_execution_balance_not_reduced",
        "post_execution_destination_balance_not_increased",
      ],
    });
  });

  it("evaluates adaptive admission for metadata-only curated unknown stubs only in include-unknown mode", async () => {
    const stubToken = "0x00000000000000000000000000000000000000bb" as const;
    const stubBalance = lineaBalance({
      token: stubToken,
      symbol: "STUB",
      decimals: 6,
      balanceRaw: 1_000_000n,
      humanAmount: "1",
      usdValue: "1.50",
    });
    const registry = [
      tokenRegistryEntry({
        token: stubToken,
        symbol: "STUB",
        decimals: 6,
        riskLevel: "unknown",
        riskReasons: ["Metadata-only curated candidate"],
        executableByDefault: false,
      }),
    ];
    const providerUrls: string[] = [];
    const providerFetch = async (url: string) => {
      providerUrls.push(url);
      if (url.includes("token-pairs")) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify([
            {
              baseToken: { address: stubToken, symbol: "STUB" },
              liquidity: { usd: "250000" },
            },
          ]),
        };
      }
      if (url.includes("token_security")) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            code: 1,
            result: { [stubToken]: { ...safeGoPlusRiskFields() } },
          }),
        };
      }
      return { ok: false, status: 404, text: async () => "{}" };
    };
    const env = {
      SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
      SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
    };

    const safeOnly = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: { ...defaultSettings(), riskMode: "safe-only", minNetProfitUsd: "0" },
      nowUnixSeconds: 1_000,
      scanner: scanner([stubBalance]),
      agentWallet: fakeAgentWallet(),
      tokenRegistry: registry,
      env,
      adaptiveAdmissionProviderFetch: providerFetch,
    });
    expect(safeOnly.plan.steps).toEqual([]);
    expect(safeOnly.plan.skipped).toEqual([
      expect.objectContaining({ token: stubToken, code: "risk" }),
    ]);

    const adaptive = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: { ...defaultSettings(), riskMode: "include-unknown", minNetProfitUsd: "0" },
      nowUnixSeconds: 1_000,
      scanner: scanner([stubBalance]),
      agentWallet: fakeAgentWallet({
        quoteSwap: async (input) => ({
          quoteId: "quote-stub-1",
          fromSymbol: input.fromSymbol,
          toSymbol: input.toSymbol,
          fromChainId: input.fromChainId,
          toChainId: input.toChainId,
          amount: input.amount,
          raw: `quoteId: quote-stub-1
quote:
  destAssetAmount: "372106937124085"
  minDestAssetAmount: "370246402438464"
  feeData:
    metabridge:
      usd: "0.01"
`,
        }),
      }),
      tokenRegistry: registry,
      env,
      adaptiveAdmissionProviderFetch: providerFetch,
    });
    expect(providerUrls.length).toBeGreaterThan(0);
    expect(adaptive.plan.steps).toHaveLength(1);
    expect(adaptive.plan.steps[0]?.quote.agentWalletQuoteId).toBe("quote-stub-1");
  });

  it("supports ERC-20 destinationToken resolution, direct quoting, self-swap skip, and forbids Stage-2 native bridges", async () => {
    const arb = arbBalance();
    const linea = lineaBalance();
    const usdcToken = "0x176211869ca2b568f2a7d4ee941e073a821ee1ff" as const;
    const registry = tokenRegistry([
      tokenRegistryEntry({
        chainId: arb.chainId,
        token: arb.token,
        symbol: arb.symbol,
        decimals: arb.decimals,
      }),
      tokenRegistryEntry({
        chainId: 59144,
        token: usdcToken,
        symbol: "USDC",
        decimals: 6,
      }),
    ]);
    const quoteInputs: Array<{ toSymbol: string; toAssetId?: string }> = [];
    const wallet = fakeAgentWallet({
      quoteSwap: async (input): Promise<AgentWalletQuote> => {
        quoteInputs.push({
          toSymbol: input.toSymbol,
          ...(input.toAssetId ? { toAssetId: input.toAssetId } : {}),
        });
        return {
          quoteId: `quote-${input.fromSymbol}`,
          fromSymbol: input.fromSymbol,
          toSymbol: input.toSymbol,
          ...(input.fromAssetId ? { fromAssetId: input.fromAssetId } : {}),
          ...(input.toAssetId ? { toAssetId: input.toAssetId } : {}),
          buyDecimals: 18,
          fromChainId: input.fromChainId,
          toChainId: input.toChainId,
          amount: input.amount,
          raw: `quoteId: quote-${input.fromSymbol}
quote:
  destAssetAmount: "1000000000000000000"
  minDestAssetAmount: "990000000000000000"
  feeData:
    metabridge:
      usd: "0.01"
`,
        };
      },
    });

    const result = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        sourceChainIds: [42161, 59144],
        destinationChainId: 59144,
        destinationToken: "LINEA",
        destinationSymbol: "LINEA",
        minNetProfitUsd: "0",
        maxTotalFeesUsd: "10",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([arb, linea], [
        nativeBalance({ chainId: 42161, amount: "1", usdValue: "2000" }),
        nativeBalance({ chainId: 59144, amount: "1", usdValue: "2000" }),
      ]),
      agentWallet: wallet,
      tokenRegistry: registry,
    });

    expect(result.policy.sweepMode).toBe("single-destination");
    if (result.policy.sweepMode === "single-destination") {
      expect(result.policy.destinationAsset).toBe(lineaToken);
      expect(result.policy.destinationSymbol).toBe("LINEA");
    }
    expect(quoteInputs).toEqual([
      {
        toSymbol: "LINEA",
        toAssetId: `eip155:59144/erc20:${lineaToken}`,
      },
    ]);
    expect(result.plan.steps).toHaveLength(1);
    expect(result.plan.steps[0]).toMatchObject({
      type: "bridge",
      quote: {
        buyToken: lineaToken,
        buySymbol: "LINEA",
        buyDecimals: 18,
      },
    });
    expect(result.plan.skipped).toContainEqual(expect.objectContaining({
      chainId: 59144,
      token: lineaToken,
      code: "unsupported",
    }));

    await expect(runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        destinationChainId: 59144,
        destinationToken: "0x00000000000000000000000000000000000000ff",
        destinationSymbol: "FAKE",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([linea]),
      agentWallet: wallet,
      tokenRegistry: registry,
    })).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      details: expect.objectContaining({ field: "destinationToken" }),
    });

    await expect(runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings: {
        ...defaultSettings(),
        destinationChainId: 59144,
        destinationToken: "LINEA",
        destinationSymbol: "USDC",
      },
      nowUnixSeconds: 1_000,
      scanner: scanner([linea]),
      agentWallet: wallet,
      tokenRegistry: registry,
    })).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      details: expect.objectContaining({ field: "destinationSymbol" }),
    });
  });

  it("enforces maxTotalFeesUsd in planning and fresh execute revalidation", async () => {
    const settings = {
      ...defaultSettings(),
      minNetProfitUsd: "0",
      maxGasAndFeesUsd: "1",
      maxTotalFeesUsd: "0.03",
    };
    const balances = [
      lineaBalance(),
      lineaBalance({ token: secondLineaToken, symbol: "ALT" }),
    ];
    const registry = tokenRegistry([
      tokenRegistryEntry({ token: secondLineaToken, symbol: "ALT" }),
    ]);
    let quoteCall = 0;
    const wallet = fakeAgentWallet({
      quoteSwap: async (input): Promise<AgentWalletQuote> => {
        quoteCall += 1;
        return {
          quoteId: `quote-cap-${quoteCall}`,
          fromSymbol: input.fromSymbol,
          toSymbol: input.toSymbol,
          fromChainId: input.fromChainId,
          toChainId: input.toChainId,
          amount: input.amount,
          raw: `quoteId: quote-cap-${quoteCall}
quote:
  destAssetAmount: "372106937124085"
  minDestAssetAmount: "370246402438464"
  feeData:
    metabridge:
      usd: "0.02"
`,
        };
      },
    });

    const quoted = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings,
      nowUnixSeconds: 1_000,
      scanner: scanner(balances),
      agentWallet: wallet,
      tokenRegistry: registry,
    });

    expect(quoted.plan.steps).toHaveLength(1);
    expect(quoted.plan.skipped).toEqual([
      expect.objectContaining({
        code: "policy",
        diagnosticCode: "policy_fee_cap",
      }),
    ]);

    const reviewedPlan = internalExecutionPlanForResult(quoted);
    const step = reviewedPlan.steps[0] as Extract<typeof reviewedPlan.steps[number], { type: "swap" }>;
    step.quote.estimatedFeesUsd = "0.04";
    const driftedPreview = buildSweepPreview(reviewedPlan, {
      includeRaw: false,
      guardModePolicyNotice: quoted.preview.guardModePolicy,
    });
    const executeQuote = vi.fn(async (): Promise<AgentWalletPendingRequest> => {
      throw new Error("must not execute above maxTotalFeesUsd");
    });
    await expect(runSweepPipeline({
      mode: "execute",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings,
      nowUnixSeconds: 1_000,
      scanner: scanner(balances),
      agentWallet: fakeAgentWallet({ executeQuote }),
      statusStore: new InMemoryStatusStore(),
      jobStore: new InMemorySweepJobStore(() => 1_000),
      tokenRegistry: registry,
      tokenRegistryMetadata: signedRegistryMetadata(),
      tokenRegistryHash: signedRegistryMetadata().sha256,
      sweepId: "execute-batch-fee-cap-reject",
      previewIntentHash: "c".repeat(64),
      expectedPreviewHash: previewHash(driftedPreview),
      reviewedPlan,
      reviewedPreview: driftedPreview,
    })).rejects.toMatchObject({
      code: "PREVIEW_INTENT_INVALID",
      details: {
        check: "fresh_fee_token",
        reasonCode: "fee_cap_exceeded",
      },
    });
    expect(executeQuote).not.toHaveBeenCalled();
  });
});

function defaultSettings(): SweepPipelineSettings {
  return {
    sweepMode: "single-destination",
    sourceChainIds: [59144],
    destinationChainId: 59144,
    destinationSymbol: "ETH",
    minDustUsdPerToken: "0",
    maxDustUsdPerToken: "5",
    minNetProfitUsd: "1",
    maxTotalSweepUsd: "20",
    maxGasAndFeesUsd: "3",
  };
}

function signedRegistryMetadata() {
  return {
    sourcePath: "in-memory",
    sha256: "a".repeat(64),
    tokenCount: 1,
    signature: { verified: true },
  };
}

async function reviewedPreviewHashFor(input: {
  settings?: ReturnType<typeof defaultSettings>;
  balances?: DustBalance[];
  nativeBalances?: NativeBalance[];
  agentWallet?: Pick<
    AgentWalletAdapter,
    "walletAddress" | "quoteSwap" | "authStatus" | "initShow" | "executeQuote" | "watchRequest" | "swapStatus"
  >;
  tokenRegistry?: TokenMetadata[];
  env?: NodeJS.ProcessEnv;
} = {}): Promise<string> {
  const result = await runSweepPipeline({
    mode: "quote",
    allowDemoAccount: false,
    includeRaw: false,
    waitForMfa: true,
    settings: input.settings ?? defaultSettings(),
    nowUnixSeconds: 1_000,
    scanner: scanner(input.balances ?? [lineaBalance()], input.nativeBalances),
    agentWallet: input.agentWallet ?? fakeAgentWallet(),
    tokenRegistry: input.tokenRegistry ?? tokenRegistry(),
    ...(input.env ? { env: input.env } : {}),
  });
  return previewHash(result.preview);
}

function scanner(balances: DustBalance[], nativeBalances?: NativeBalance[]): BalanceScanner {
  const result: BalanceScanner = {
    scan: async () => balances,
    tokenBalanceRaw: async ({ chainId, token }) => balances.some((balance) =>
      balance.chainId === chainId && balance.token.toLowerCase() === token.toLowerCase()
    ) ? 0n : undefined,
  };
  if (nativeBalances) {
    result.scanNativeBalances = async () => nativeBalances;
  }
  return result;
}

function attachGaslessEconomicsForFreshFeeTest(plan: SweepPlan): void {
  const quote = plan.steps[0]!.quote;
  const feeAmountRaw = 25_000_000_000_000_000_000n;
  quote.estimatedFeesUsd = "0.02";
  quote.quoteStrategy = ["cost", "speed"];
  quote.selection = {
    mode: "all-quotes",
    candidateCount: 1,
    selectedIndex: 0,
    candidateSetHash: "a".repeat(64),
    selectedRouteHash: "b".repeat(64),
    appliedStrategy: ["cost", "speed"],
  };
  quote.gasEconomics = {
    paymentMode: "gasless-relay",
    gasSponsored: false,
    gasIncluded: true,
    gasIncluded7702: true,
    sourceAssetHash: "c".repeat(64),
    totalSourceAmountRaw: quote.sellAmountRaw.toString(),
    swapSourceAmountRaw: (quote.sellAmountRaw - (feeAmountRaw * 2n)).toString(),
    feeUsdCoverage: "complete",
    serviceFeeUsd: "0.01",
    gaslessRelayFeeUsd: "0.01",
    serviceFeeToken: {
      chainId: quote.chainId,
      symbol: quote.sellSymbol,
      decimals: 18,
      amountRaw: feeAmountRaw.toString(),
      amount: "25",
      usd: "0.01",
      assetHash: "c".repeat(64),
    },
    feeToken: {
      chainId: quote.chainId,
      symbol: quote.sellSymbol,
      decimals: 18,
      amountRaw: feeAmountRaw.toString(),
      amount: "25",
      usd: "0.01",
      assetHash: "c".repeat(64),
    },
  };
}

function tokenRegistry(extra: TokenMetadata[] = []) {
  return [
    tokenRegistryEntry(),
    ...extra,
  ];
}

function tokenRegistryEntry(overrides: Partial<TokenMetadata> = {}): TokenMetadata {
  return {
    chainId: 59144,
    token: lineaToken,
    symbol: "LINEA",
    decimals: 18,
    riskLevel: "safe",
    riskReasons: ["Curated test token"],
    executableByDefault: true,
    governance: {
      reviewedAt: "2026-06-19",
      reviewer: "unit-test",
      evidence: ["Test fixture registry metadata"],
      rollbackTrigger: "Disable fixture token when test safety assumptions change",
    },
    ...overrides,
  };
}

function fakeAgentWallet(
  overrides: Partial<Pick<
    AgentWalletAdapter,
    "walletAddress" | "quoteSwap" | "authStatus" | "initShow" | "executeQuote" | "watchRequest" | "swapStatus"
  >> = {},
): Pick<
  AgentWalletAdapter,
  "walletAddress" | "quoteSwap" | "authStatus" | "initShow" | "executeQuote" | "watchRequest" | "swapStatus"
> {
  return {
    walletAddress: async () => userAccount,
    authStatus: async () => "authenticated: true\n",
    initShow: async () => "walletMode: server-wallet\ntradingMode: guard\n",
    quoteSwap: async (): Promise<AgentWalletQuote> => ({
      quoteId: "quote-1",
      fromSymbol: "LINEA",
      toSymbol: "ETH",
      fromChainId: 59144,
      toChainId: 59144,
      amount: "250",
      raw: `quoteId: quote-1
quote:
  destAssetAmount: "372106937124085"
  minDestAssetAmount: "370246402438464"
  feeData:
    metabridge:
      usd: "0.005510701965815235"
  requiresApproval: true
raw quote body
`,
    }),
    executeQuote: async (): Promise<AgentWalletPendingRequest> => ({
      pollingId: "poll-1",
      status: "COMPLETED",
      intent: "Swap LINEA to ETH",
    }),
    watchRequest: async (): Promise<AgentWalletPendingRequest> => ({
      pollingId: "poll-1",
      status: "COMPLETED",
      intent: "Swap LINEA to ETH",
    }),
    swapStatus: async () => `status: COMPLETED
txHash: 0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
`,
    ...overrides,
  };
}

function lineaBalance(overrides: Partial<DustBalance> = {}): DustBalance {
  return {
    chainId: 59144,
    token: lineaToken,
    symbol: "LINEA",
    decimals: 18,
    balanceRaw: 250_000_000_000_000_000_000n,
    humanAmount: "250",
    usdValue: "0.626065",
    isDust: true,
    ...overrides,
  };
}

function unknownBalance(overrides: Partial<DustBalance> = {}): DustBalance {
  return {
    chainId: 59144,
    token: "0x00000000000000000000000000000000000000aa",
    symbol: "SCAM",
    decimals: 0,
    balanceRaw: 0n,
    humanAmount: "1000",
    usdValue: "0.10",
    isDust: true,
    ...overrides,
  };
}

function arbBalance(): DustBalance {
  return {
    chainId: 42161,
    token: "0x912ce59144191c1204e64559fe8253a0e49e6548",
    symbol: "ARB",
    decimals: 18,
    balanceRaw: 4_000_000_000_000_000_000n,
    humanAmount: "4",
    usdValue: "4",
    isDust: true,
  };
}

function nativeBalance(overrides: Partial<NativeBalance> = {}): NativeBalance {
  return {
    chainId: 59144,
    symbol: "ETH",
    amount: "0.01",
    usdValue: "20",
    assetId: "eip155:59144/slip44:60",
    ...overrides,
  };
}

function bigintReplacer(_key: string, value: unknown): unknown {
  return typeof value === "bigint" ? value.toString() : value;
}

function safeGoPlusRiskFields(): Record<string, string> {
  return {
    is_honeypot: "0",
    cannot_sell_all: "0",
    is_blacklisted: "0",
    is_proxy: "0",
    is_mintable: "0",
    hidden_owner: "0",
    selfdestruct: "0",
    external_call: "0",
    owner_change_balance: "0",
    can_take_back_ownership: "0",
    slippage_modifiable: "0",
    personal_slippage_modifiable: "0",
    trading_cooldown: "0",
    is_open_source: "1",
    buy_tax: "0",
    sell_tax: "0",
  };
}
