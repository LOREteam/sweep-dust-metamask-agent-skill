import { describe, expect, it } from "vitest";

import type { DustBalance, HexAddress, NormalizedQuote, SweepPlan } from "../src/domain/types.js";
import { SweepDustError } from "../src/domain/errors.js";
import { validateExecutableSweepPlan } from "../src/executor/executionPlanValidator.js";
import { buildSweepExecutionGroups } from "../src/planner/planner.js";
import type { PlanningCandidate } from "../src/planner/planner.js";
import { selectSourceNativeConsolidationRoutes } from "../src/planner/sourceNativeConsolidation.js";

const account = "0x1111111111111111111111111111111111111111" as HexAddress;
const tokenA = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as HexAddress;
const tokenB = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as HexAddress;

describe("source-native consolidation route selection", () => {
  it("leaves per-chain-native plans unchanged without requesting bridge consolidation quotes", async () => {
    const calls = { local: 0, bridge: 0 };
    const first = balance(tokenA, "ONE", 100n, "1");
    const second = balance(tokenB, "TWO", 200n, "2");
    const original: SweepPlan = {
      policy: {
        sweepMode: "per-chain-native",
        userAccount: account,
        recipient: account,
        sourceChainIds: [10],
        nativeGasFundingChainIds: [10],
        tokenPermissions: [
          permission(first),
          permission(second),
        ],
        routerPermissions: [],
        bridgePermissions: [],
        maxTotalSweepUsd: "3",
        maxGasAndFeesUsd: "0.5",
        minNetProfitUsd: "0",
        expiry: {
          validAfterUnixSeconds: 1_000,
          validUntilUnixSeconds: 2_000,
          maxExecutions: 1,
        },
      },
      steps: [
        {
          type: "swap",
          chainId: 10,
          balance: first,
          quote: quote({
            chainId: 10,
            sellToken: first.token,
            sellSymbol: first.symbol,
            sellAmountRaw: first.balanceRaw,
            sellAmountHuman: first.humanAmount,
            agentWalletQuoteId: "local-1",
          }),
        },
        {
          type: "swap",
          chainId: 10,
          balance: second,
          quote: quote({
            chainId: 10,
            sellToken: second.token,
            sellSymbol: second.symbol,
            sellAmountRaw: second.balanceRaw,
            sellAmountHuman: second.humanAmount,
            agentWalletQuoteId: "local-2",
          }),
        },
      ],
      skipped: [],
      expectedDestinationAmountRaw: 0n,
      expectedNetProfitUsd: "2.6",
    };

    const plan = await selectSourceNativeConsolidationRoutes({
      plan: original,
      quoteEngine: fakeQuoteEngine(calls, "0.01", "0.01"),
    });

    expect(plan).toBe(original);
    expect(plan.steps.map((step) => step.type)).toEqual(["swap", "swap"]);
    expect(plan.steps.some((step) => step.type === "native_bridge")).toBe(false);
    expect(calls).toEqual({ local: 0, bridge: 0 });
  });

  it("selects two local swaps and one bridge when their total fee is lower", async () => {
    const calls = { local: 0, bridge: 0 };
    const plan = await selectSourceNativeConsolidationRoutes({
      plan: directPlan(),
      quoteEngine: fakeQuoteEngine(calls, "0.05", "0.05"),
    });

    expect(plan.steps.map((step) => [step.type, "routeRole" in step ? step.routeRole : undefined])).toEqual([
      ["swap", "source_native_consolidation"],
      ["swap", "source_native_consolidation"],
      ["native_bridge", "source_native_consolidation"],
    ]);
    expect(plan.expectedNetProfitUsd).toBe("2.85");
    expect(calls).toEqual({ local: 2, bridge: 1 });
    expect(buildSweepExecutionGroups(plan)).toEqual([
      expect.objectContaining({
        sourceChainId: 10,
        destinationChainId: 8453,
        stepIndexes: [0, 1, 2],
        stepCount: 3,
        batchCandidateStepCount: 2,
        batchStatus: "ready_when_supported",
        currentExecutionMode: "sequential",
      }),
    ]);
    expect(() => validateExecutableSweepPlan(plan, 1_500)).not.toThrow();
  });

  it("compares source-native consolidation even for one direct cross-chain token", async () => {
    const calls = { local: 0, bridge: 0 };
    const original = singleDirectPlan();
    const plan = await selectSourceNativeConsolidationRoutes({
      plan: original,
      quoteEngine: fakeQuoteEngine(calls, "0.02", "0.02", 120n, 125n, 100n),
    });

    expect(plan).not.toBe(original);
    expect(plan.steps.map((step) => [step.type, "routeRole" in step ? step.routeRole : undefined])).toEqual([
      ["swap", "source_native_consolidation"],
      ["native_bridge", "source_native_consolidation"],
    ]);
    expect(plan.expectedNetProfitUsd).toBe("0.96");
    expect(calls).toEqual({ local: 1, bridge: 1 });
    expect(() => validateExecutableSweepPlan(plan, 1_500)).not.toThrow();
  });

  it("creates a source-native fallback when direct cross-chain quotes are unavailable", async () => {
    const calls = { local: 0, bridge: 0 };
    const first = balance(tokenA, "ONE", 100n, "1");
    const second = balance(tokenB, "TWO", 200n, "2");
    const plan = await selectSourceNativeConsolidationRoutes({
      plan: failedDirectPlan(first, second),
      fallbackCandidates: [
        failedDirectCandidate(first),
        failedDirectCandidate(second),
      ],
      quoteEngine: fakeQuoteEngine(calls, "0.05", "0.05"),
    });

    expect(plan.steps.map((step) => [step.type, "routeRole" in step ? step.routeRole : undefined])).toEqual([
      ["swap", "source_native_consolidation"],
      ["swap", "source_native_consolidation"],
      ["native_bridge", "source_native_consolidation"],
    ]);
    expect(plan.skipped).toEqual([]);
    expect(plan.expectedNetProfitUsd).toBe("2.85");
    expect(plan.sourceNativeFallbackDiagnostics).toEqual({
      attemptedGroupCount: 1,
      acceptedGroupCount: 1,
      rejectionCodeCounts: {},
    });
    expect(calls).toEqual({ local: 2, bridge: 1 });
    expect(buildSweepExecutionGroups(plan)).toEqual([
      expect.objectContaining({
        sourceChainId: 10,
        destinationChainId: 8453,
        stepIndexes: [0, 1, 2],
        batchCandidateStepCount: 2,
        currentExecutionMode: "sequential",
      }),
    ]);
    expect(() => validateExecutableSweepPlan(plan, 1_500)).not.toThrow();
  });

  it.each([
    ["policy_fee_cap", "policy"],
    ["not_profitable", "not_profitable"],
  ] as const)("replaces a direct %s skip with a cheaper safe source-native fallback", async (
    diagnosticCode,
    code,
  ) => {
    const calls = { local: 0, bridge: 0 };
    const first = balance(tokenA, "ONE", 100n, "1");
    const candidate = quotedDirectCandidate(first, "0.8");
    const original = failedDirectPlan(first, first);
    original.policy.tokenPermissions = [permission(first)];
    original.policy.maxTotalSweepUsd = "1";
    original.steps = [];
    original.skipped = [{
      chainId: first.chainId,
      token: first.token,
      symbol: first.symbol,
      code,
      reason: "Direct route failed reviewed economics",
      diagnosticCode,
    }];
    original.expectedNetProfitUsd = "0";

    const plan = await selectSourceNativeConsolidationRoutes({
      plan: original,
      fallbackCandidates: [candidate],
      quoteEngine: fakeQuoteEngine(calls, "0.05", "0.05", 90n, 95n, 100n),
    });

    expect(plan.steps.map((step) => step.type)).toEqual(["swap", "native_bridge"]);
    expect(plan.skipped).toEqual([]);
    expect(plan.expectedNetProfitUsd).toBe("0.9");
    expect(plan.sourceNativeFallbackDiagnostics).toMatchObject({
      attemptedGroupCount: 1,
      acceptedGroupCount: 1,
    });
    expect(calls).toEqual({ local: 1, bridge: 1 });
  });

  it("preserves an economic direct skip when the alternative also violates the fee cap", async () => {
    const calls = { local: 0, bridge: 0 };
    const first = balance(tokenA, "ONE", 100n, "1");
    const original = failedDirectPlan(first, first);
    original.policy.tokenPermissions = [permission(first)];
    original.policy.maxTotalSweepUsd = "1";
    original.steps = [];
    original.skipped = [{
      chainId: first.chainId,
      token: first.token,
      symbol: first.symbol,
      code: "policy",
      reason: "Direct route fee exceeded the reviewed cap",
      diagnosticCode: "policy_fee_cap",
    }];
    original.expectedNetProfitUsd = "0";

    const plan = await selectSourceNativeConsolidationRoutes({
      plan: original,
      fallbackCandidates: [quotedDirectCandidate(first, "0.8")],
      quoteEngine: fakeQuoteEngine(calls, "0.6", "0.05"),
    });

    expect(plan.steps).toEqual([]);
    expect(plan.skipped).toEqual(original.skipped);
    expect(plan.sourceNativeFallbackDiagnostics).toMatchObject({
      attemptedGroupCount: 1,
      acceptedGroupCount: 0,
      rejectionCodeCounts: { local_fee_cap: 1, no_local_swaps: 1 },
    });
    expect(calls).toEqual({ local: 1, bridge: 0 });
  });

  it("preserves a successful direct token while routing a failed peer through source native", async () => {
    const calls = { local: 0, bridge: 0 };
    const first = balance(tokenA, "ONE", 100n, "1");
    const second = balance(tokenB, "TWO", 200n, "2");
    const original = failedDirectPlan(first, second);
    original.steps = [directBridge(first, "direct-1")];
    original.skipped = original.skipped.filter((item) => item.token === second.token);
    original.expectedNetProfitUsd = "0.8";

    const plan = await selectSourceNativeConsolidationRoutes({
      plan: original,
      fallbackCandidates: [failedDirectCandidate(second)],
      quoteEngine: {
        quoteToSourceNative: async (balanceValue) => {
          calls.local += 1;
          if (balanceValue.token === first.token) {
            throw new Error("direct route must remain selected");
          }
          return quote({
            chainId: balanceValue.chainId,
            sellToken: balanceValue.token,
            sellSymbol: balanceValue.symbol,
            sellAmountRaw: balanceValue.balanceRaw,
            sellAmountHuman: balanceValue.humanAmount,
            minBuyAmountRaw: 180n,
            valueRaw: 190n,
            estimatedFeesUsd: "0.05",
            agentWalletQuoteId: "fallback-local",
          });
        },
        quoteNativeGasTopUp: async (input) => {
          calls.bridge += 1;
          return quote({
            chainId: input.fromChainId,
            sellToken: "native",
            sellSymbol: input.fromSymbol,
            buyToken: "native",
            buySymbol: input.toSymbol,
            sellAmountRaw: 180n,
            sellAmountHuman: input.amountHuman,
            minBuyAmountRaw: 170n,
            valueRaw: 175n,
            estimatedFeesUsd: "0.05",
            agentWalletQuoteId: "fallback-bridge",
          });
        },
      },
    });

    expect(plan.steps.map((step) => [step.type, "routeRole" in step ? step.routeRole : undefined])).toEqual([
      ["bridge", undefined],
      ["swap", "source_native_consolidation"],
      ["native_bridge", "source_native_consolidation"],
    ]);
    expect(plan.steps[0]).toBe(original.steps[0]);
    expect(plan.skipped).toEqual([]);
    expect(plan.expectedNetProfitUsd).toBe("2.7");
    expect(plan.sourceNativeFallbackDiagnostics).toEqual({
      attemptedGroupCount: 1,
      acceptedGroupCount: 1,
      rejectionCodeCounts: {},
    });
    expect(calls).toEqual({ local: 2, bridge: 1 });
    expect(() => validateExecutableSweepPlan(plan, 1_500)).not.toThrow();
  });

  it("passes the reviewed source-native USD value to fallback bridge quotes", async () => {
    const calls = { local: 0, bridge: 0 };
    let bridgeSourceUsdValue: string | undefined;
    const first = balance(tokenA, "ONE", 100n, "1");
    const second = balance(tokenB, "TWO", 200n, "2");
    const plan = await selectSourceNativeConsolidationRoutes({
      plan: failedDirectPlan(first, second),
      fallbackCandidates: [
        failedDirectCandidate(first),
        failedDirectCandidate(second),
      ],
      quoteEngine: {
        ...fakeQuoteEngine(calls, "0.05", "0.05"),
        quoteNativeGasTopUp: async (input: {
          fromChainId: number;
          toChainId: number;
          fromSymbol: string;
          toSymbol: string;
          amountHuman: string;
          sourceUsdValue?: string;
        }): Promise<NormalizedQuote> => {
          calls.bridge += 1;
          bridgeSourceUsdValue = input.sourceUsdValue;
          return quote({
            chainId: input.fromChainId,
            sellToken: "native",
            sellSymbol: input.fromSymbol,
            buyToken: "native",
            buySymbol: input.toSymbol,
            sellAmountRaw: 300n,
            sellAmountHuman: input.amountHuman,
            minBuyAmountRaw: 280n,
            valueRaw: 280n,
            estimatedFeesUsd: "0.05",
            agentWalletQuoteId: "consolidation-bridge",
          });
        },
      },
    });

    expect(plan.sourceNativeFallbackDiagnostics?.acceptedGroupCount).toBe(1);
    expect(bridgeSourceUsdValue).toBe("2.9");
  });

  it("keeps source-native cleanup executable when explicit policy accepts zero net value", async () => {
    const calls = { local: 0, bridge: 0 };
    const first = balance(tokenA, "ONE", 100n, "1");
    const second = balance(tokenB, "TWO", 200n, "2");
    const original = failedDirectPlan(first, second);
    original.policy.allowUneconomicSwaps = true;
    original.policy.maxGasAndFeesUsd = "2";
    const plan = await selectSourceNativeConsolidationRoutes({
      plan: original,
      fallbackCandidates: [
        failedDirectCandidate(first),
        failedDirectCandidate(second),
      ],
      quoteEngine: fakeQuoteEngine(calls, "1", "1.5"),
    });

    expect(plan.steps.map((step) => [step.type, "routeRole" in step ? step.routeRole : undefined])).toEqual([
      ["swap", "source_native_consolidation"],
      ["swap", "source_native_consolidation"],
      ["native_bridge", "source_native_consolidation"],
    ]);
    expect(plan.expectedNetProfitUsd).toBe("0");
    expect(plan.sourceNativeFallbackDiagnostics?.acceptedGroupCount).toBe(1);
    expect(() => validateExecutableSweepPlan(plan, 1_500)).not.toThrow();
  });

  it("records bounded source-native fallback rejection diagnostics", async () => {
    const calls = { local: 0, bridge: 0 };
    const first = balance(tokenA, "ONE", 100n, "1");
    const second = balance(tokenB, "TWO", 200n, "2");
    const original = failedDirectPlan(first, second);
    const plan = await selectSourceNativeConsolidationRoutes({
      plan: original,
      fallbackCandidates: [
        failedDirectCandidate(first),
        failedDirectCandidate(second),
      ],
      quoteEngine: fakeQuoteEngine(calls, "0.05", "0.6"),
    });

    expect(plan.steps).toEqual([]);
    expect(plan.skipped).toEqual(original.skipped);
    expect(plan.sourceNativeFallbackDiagnostics).toEqual({
      attemptedGroupCount: 1,
      acceptedGroupCount: 0,
      rejectionCodeCounts: {
        bridge_fee_cap: 2,
      },
    });
    expect(calls).toEqual({ local: 2, bridge: 2 });
  });

  it("salvages the largest deterministic prefix when the aggregate bridge exceeds the fee cap", async () => {
    const calls = { local: 0, bridge: 0 };
    const first = balance(tokenA, "ONE", 100n, "1");
    const second = balance(tokenB, "TWO", 200n, "2");
    const original = failedDirectPlan(first, second);
    const bridgeAmounts: string[] = [];
    const engine = fakeQuoteEngine(calls, "0.05", "0.1");

    const plan = await selectSourceNativeConsolidationRoutes({
      plan: original,
      fallbackCandidates: [failedDirectCandidate(second), failedDirectCandidate(first)],
      quoteEngine: {
        quoteToSourceNative: engine.quoteToSourceNative,
        quoteNativeGasTopUp: async (input) => {
          bridgeAmounts.push(input.amountHuman);
          const aggregate = bridgeAmounts.length === 1;
          calls.bridge += 1;
          return quote({
            chainId: input.fromChainId,
            sellToken: "native",
            sellSymbol: input.fromSymbol,
            buyToken: "native",
            buySymbol: input.toSymbol,
            sellAmountRaw: aggregate ? 300n : 100n,
            sellAmountHuman: input.amountHuman,
            minBuyAmountRaw: aggregate ? 280n : 90n,
            valueRaw: aggregate ? 290n : 95n,
            estimatedFeesUsd: aggregate ? "0.6" : "0.1",
            agentWalletQuoteId: aggregate ? "aggregate-over-cap" : "prefix-safe",
          });
        },
      },
    });

    expect(bridgeAmounts).toEqual(["0.0000000000000003", "0.0000000000000001"]);
    expect(calls).toEqual({ local: 2, bridge: 2 });
    expect(plan.steps.map((step) => step.type)).toEqual(["swap", "native_bridge"]);
    expect(plan.steps[0]?.type === "swap" ? plan.steps[0].balance.token : undefined).toBe(tokenA);
    expect(plan.skipped).toEqual([original.skipped[1]]);
    expect(plan.expectedNetProfitUsd).toBe("0.85");
    expect(plan.sourceNativeFallbackDiagnostics).toEqual({
      attemptedGroupCount: 1,
      acceptedGroupCount: 1,
      rejectionCodeCounts: { bridge_fee_cap: 1 },
    });
  });

  it("classifies post-quote source-native fallback validation failures without raw diagnostics", async () => {
    const calls = { local: 0, bridge: 0 };
    const first = balance(tokenA, "ONE", 100n, "1");
    const plan = await selectSourceNativeConsolidationRoutes({
      plan: {
        ...failedDirectPlan(first, balance(tokenB, "TWO", 200n, "2")),
        skipped: [failedDirectPlan(first, balance(tokenB, "TWO", 200n, "2")).skipped[0]!],
      },
      fallbackCandidates: [failedDirectCandidate(first)],
      quoteEngine: {
        quoteToSourceNative: async () => {
          calls.local += 1;
          throw new SweepDustError(
            "MetaMask Agent Wallet typed gas economics drifted from the selected quote",
            "AGENT_WALLET_PARSE_FAILED",
            { field: "quoteGasEconomicsBinding" },
          );
        },
        quoteNativeGasTopUp: async () => {
          calls.bridge += 1;
          throw new Error("bridge must not be quoted");
        },
      },
    });

    expect(plan.steps).toEqual([]);
    expect(plan.sourceNativeFallbackDiagnostics).toEqual({
      attemptedGroupCount: 1,
      acceptedGroupCount: 0,
      rejectionCodeCounts: {
        local_quote_gas_economics_invalid: 1,
        no_local_swaps: 1,
      },
    });
    expect(JSON.stringify(plan.sourceNativeFallbackDiagnostics)).not.toContain("typed gas economics drifted");
    expect(calls).toEqual({ local: 1, bridge: 0 });
  });

  it("classifies source-native bridge quote validation failures without raw diagnostics", async () => {
    const calls = { local: 0, bridge: 0 };
    const first = balance(tokenA, "ONE", 100n, "1");
    const plan = await selectSourceNativeConsolidationRoutes({
      plan: {
        ...failedDirectPlan(first, balance(tokenB, "TWO", 200n, "2")),
        skipped: [failedDirectPlan(first, balance(tokenB, "TWO", 200n, "2")).skipped[0]!],
      },
      fallbackCandidates: [failedDirectCandidate(first)],
      quoteEngine: {
        quoteToSourceNative: async (balanceValue) => {
          calls.local += 1;
          return quote({
            chainId: 10,
            sellToken: balanceValue.token,
            sellSymbol: balanceValue.symbol,
            sellAmountRaw: balanceValue.balanceRaw,
            sellAmountHuman: balanceValue.humanAmount,
            minBuyAmountRaw: 100n,
            valueRaw: 101n,
            estimatedFeesUsd: "0.05",
            agentWalletQuoteId: "local-accepted",
          });
        },
        quoteNativeGasTopUp: async () => {
          calls.bridge += 1;
          throw new SweepDustError(
            "MetaMask Agent Wallet typed gas economics drifted from the selected quote",
            "AGENT_WALLET_PARSE_FAILED",
            { field: "quoteGasEconomicsBinding" },
          );
        },
      },
    });

    expect(plan.steps).toEqual([]);
    expect(plan.sourceNativeFallbackDiagnostics).toEqual({
      attemptedGroupCount: 1,
      acceptedGroupCount: 0,
      rejectionCodeCounts: {
        bridge_quote_gas_economics_invalid: 1,
      },
    });
    expect(JSON.stringify(plan.sourceNativeFallbackDiagnostics)).not.toContain("typed gas economics drifted");
    expect(calls).toEqual({ local: 1, bridge: 1 });
  });

  it("accepts partial same-chain fallback swaps without requiring a native bridge", async () => {
    const calls = { local: 0, bridge: 0 };
    const first = balance(tokenA, "ONE", 100n, "1");
    const second = balance(tokenB, "TWO", 200n, "2");
    const basePlan = failedDirectPlan(first, second);
    const original: SweepPlan = {
      ...basePlan,
      policy: {
        ...basePlan.policy,
        sweepMode: "single-destination",
        destinationChainId: 10,
        destinationAsset: "native",
        destinationSymbol: "ETH",
      },
    };
    const plan = await selectSourceNativeConsolidationRoutes({
      plan: original,
      fallbackCandidates: [
        failedDirectCandidate(first),
        failedDirectCandidate(second),
      ],
      quoteEngine: {
        quoteToSourceNative: async (balanceValue) => {
          calls.local += 1;
          if (balanceValue.token === tokenB) {
            throw new Error("quote unavailable");
          }
          return quote({
            chainId: 10,
            sellToken: balanceValue.token,
            sellSymbol: balanceValue.symbol,
            sellAmountRaw: balanceValue.balanceRaw,
            sellAmountHuman: balanceValue.humanAmount,
            minBuyAmountRaw: 100n,
            valueRaw: 101n,
            estimatedFeesUsd: "0.05",
            agentWalletQuoteId: "local-accepted",
          });
        },
        quoteNativeGasTopUp: async () => {
          calls.bridge += 1;
          throw new Error("same-chain fallback must not bridge");
        },
      },
    });

    expect(plan.steps.map((step) => [step.type, "routeRole" in step ? step.routeRole : undefined])).toEqual([
      ["swap", "source_native_consolidation"],
    ]);
    expect(plan.skipped.map((item) => item.symbol)).toEqual(["TWO"]);
    expect(plan.expectedNetProfitUsd).toBe("0.95");
    expect(plan.sourceNativeFallbackDiagnostics).toEqual({
      attemptedGroupCount: 1,
      acceptedGroupCount: 1,
      rejectionCodeCounts: {
        local_quote_failed: 1,
      },
    });
    expect(calls).toEqual({ local: 2, bridge: 0 });
  });

  it("keeps the direct plan when consolidation is not cheaper", async () => {
    const calls = { local: 0, bridge: 0 };
    const original = directPlan();
    const plan = await selectSourceNativeConsolidationRoutes({
      plan: original,
      quoteEngine: fakeQuoteEngine(calls, "0.20", "0.10"),
    });

    expect(plan).toBe(original);
    expect(plan.steps.every((step) => step.type === "bridge")).toBe(true);
    expect(calls).toEqual({ local: 2, bridge: 1 });
  });

  it("selects consolidation when fees are equal and destination output is better", async () => {
    const calls = { local: 0, bridge: 0 };
    const plan = await selectSourceNativeConsolidationRoutes({
      plan: directPlan(),
      quoteEngine: fakeQuoteEngine(calls, "0.15", "0.10", 200n, 210n),
    });

    expect(plan.steps.map((step) => step.type)).toEqual(["swap", "swap", "native_bridge"]);
    expect(plan.expectedNetProfitUsd).toBe("2.6");
  });

  it("keeps the direct plan when consolidation economics are identical", async () => {
    const original = directPlan();
    const plan = await selectSourceNativeConsolidationRoutes({
      plan: original,
      quoteEngine: fakeQuoteEngine({ local: 0, bridge: 0 }, "0.15", "0.10", 180n, 190n),
    });

    expect(plan).toBe(original);
  });

  it("keeps the direct plan when lower fees would produce worse destination output", async () => {
    const calls = { local: 0, bridge: 0 };
    const original = directPlan();
    const plan = await selectSourceNativeConsolidationRoutes({
      plan: original,
      quoteEngine: fakeQuoteEngine(calls, "0.01", "0.01", 100n),
    });

    expect(plan).toBe(original);
    expect(plan.steps.every((step) => step.type === "bridge")).toBe(true);
    expect(calls).toEqual({ local: 2, bridge: 1 });
  });

  it("does not request comparison quotes after the Preview deadline", async () => {
    const calls = { local: 0, bridge: 0 };
    const original = directPlan();
    const plan = await selectSourceNativeConsolidationRoutes({
      plan: original,
      quoteEngine: fakeQuoteEngine(calls, "0.05", "0.05"),
      previewDeadlineMilliseconds: 100,
      nowMilliseconds: () => 100,
    });

    expect(plan).toBe(original);
    expect(calls).toEqual({ local: 0, bridge: 0 });
  });

  it("quotes local consolidation legs with bounded fair concurrency and merges in canonical plan order", async () => {
    const first10 = balance(tokenA, "ONE", 100n, "1");
    const second10 = balance(tokenB, "TWO", 200n, "2");
    const first42161 = { ...first10, chainId: 42161, symbol: "THREE" };
    const second42161 = { ...second10, chainId: 42161, symbol: "FOUR" };
    const sourceBalances = [first10, first42161, second10, second42161];
    const original: SweepPlan = {
      ...directPlan(),
      policy: {
        ...directPlan().policy,
        sourceChainIds: [10, 42161],
        tokenPermissions: sourceBalances.map(permission),
        maxTotalSweepUsd: "6",
      },
      steps: sourceBalances.map((balanceValue, index) => ({
        ...directBridge(balanceValue, `direct-${index}`),
        sourceChainId: balanceValue.chainId,
        balance: balanceValue,
        quote: quote({
          chainId: balanceValue.chainId,
          sellToken: balanceValue.token,
          sellSymbol: balanceValue.symbol,
          sellAmountRaw: balanceValue.balanceRaw,
          sellAmountHuman: balanceValue.humanAmount,
          agentWalletQuoteId: `direct-${index}`,
        }),
      })),
      expectedNetProfitUsd: "5.2",
    };
    const starts: number[] = [];
    let active = 0;
    let maximumActive = 0;
    let releaseLocalQuotes: (() => void) | undefined;
    const localQuotesMayFinish = new Promise<void>((resolve) => {
      releaseLocalQuotes = resolve;
    });

    const plan = await selectSourceNativeConsolidationRoutes({
      plan: original,
      quoteEngine: {
        quoteToSourceNative: async (balanceValue) => {
          starts.push(balanceValue.chainId);
          active += 1;
          maximumActive = Math.max(maximumActive, active);
          if (starts.length === 4) {
            releaseLocalQuotes?.();
          }
          await localQuotesMayFinish;
          active -= 1;
          return quote({
            chainId: balanceValue.chainId,
            sellToken: balanceValue.token,
            sellSymbol: balanceValue.symbol,
            sellAmountRaw: balanceValue.balanceRaw,
            sellAmountHuman: balanceValue.humanAmount,
            minBuyAmountRaw: balanceValue.balanceRaw,
            valueRaw: balanceValue.balanceRaw + 1n,
            estimatedFeesUsd: "0.05",
            agentWalletQuoteId: `local-${balanceValue.chainId}-${balanceValue.symbol}`,
          });
        },
        quoteNativeGasTopUp: async (input) => {
          expect(active).toBe(0);
          return quote({
            chainId: input.fromChainId,
            sellToken: "native",
            sellSymbol: input.fromSymbol,
            buyToken: "native",
            buySymbol: input.toSymbol,
            sellAmountRaw: 300n,
            sellAmountHuman: input.amountHuman,
            minBuyAmountRaw: 280n,
            valueRaw: 290n,
            estimatedFeesUsd: "0.1",
            agentWalletQuoteId: `bridge-${input.fromChainId}`,
          });
        },
      },
    });

    expect(starts).toEqual([10, 42161, 10, 42161]);
    expect(maximumActive).toBe(4);
    expect(plan.steps.map((step) =>
      step.type === "swap" ? `${step.type}:${step.chainId}:${step.balance.symbol}` :
        step.type === "native_bridge" ? `${step.type}:${step.sourceChainId}` : step.type
    )).toEqual([
      "swap:10:ONE",
      "swap:42161:THREE",
      "swap:10:TWO",
      "native_bridge:10",
      "swap:42161:FOUR",
      "native_bridge:42161",
    ]);
  });
});

function fakeQuoteEngine(
  calls: { local: number; bridge: number },
  localFeeUsd: string,
  bridgeFeeUsd: string,
  bridgeOutputRaw = 280n,
  bridgeExpectedOutputRaw = bridgeOutputRaw,
  bridgeSellAmountRaw = 300n,
) {
  return {
    quoteToSourceNative: async (balance: DustBalance): Promise<NormalizedQuote> => {
      calls.local += 1;
      const outputRaw = balance.token === tokenA ? 100n : 200n;
      return quote({
        chainId: 10,
        sellToken: balance.token,
        sellSymbol: balance.symbol,
        sellAmountRaw: balance.balanceRaw,
        sellAmountHuman: balance.humanAmount,
        minBuyAmountRaw: outputRaw,
        valueRaw: outputRaw + 1n,
        estimatedFeesUsd: localFeeUsd,
        agentWalletQuoteId: `local-${calls.local}`,
      });
    },
    quoteNativeGasTopUp: async (input: {
      fromChainId: number;
      toChainId: number;
      fromSymbol: string;
      toSymbol: string;
      amountHuman: string;
    }): Promise<NormalizedQuote> => {
      calls.bridge += 1;
      return quote({
        chainId: input.fromChainId,
        sellToken: "native",
        sellSymbol: input.fromSymbol,
        buyToken: "native",
        buySymbol: input.toSymbol,
        sellAmountRaw: bridgeSellAmountRaw,
        sellAmountHuman: input.amountHuman,
        minBuyAmountRaw: bridgeOutputRaw,
        valueRaw: bridgeExpectedOutputRaw,
        estimatedFeesUsd: bridgeFeeUsd,
        agentWalletQuoteId: "consolidation-bridge",
      });
    },
  };
}

function directPlan(): SweepPlan {
  const first = balance(tokenA, "ONE", 100n, "1");
  const second = balance(tokenB, "TWO", 200n, "2");
  return {
    policy: {
      sweepMode: "single-destination",
      userAccount: account,
      recipient: account,
      sourceChainIds: [10],
      nativeGasFundingChainIds: [10, 8453],
      destinationChainId: 8453,
      destinationAsset: "native",
      destinationSymbol: "ETH",
      tokenPermissions: [
        permission(first),
        permission(second),
      ],
      routerPermissions: [],
      bridgePermissions: [],
      maxTotalSweepUsd: "3",
      maxGasAndFeesUsd: "0.5",
      minNetProfitUsd: "0",
      expiry: {
        validAfterUnixSeconds: 1_000,
        validUntilUnixSeconds: 2_000,
        maxExecutions: 1,
      },
    },
    steps: [
      directBridge(first, "direct-1"),
      directBridge(second, "direct-2"),
    ],
    skipped: [],
    expectedDestinationAmountRaw: 0n,
    expectedNetProfitUsd: "2.6",
  };
}

function singleDirectPlan(): SweepPlan {
  const first = balance(tokenA, "ONE", 100n, "1");
  return {
    ...directPlan(),
    policy: {
      ...directPlan().policy,
      tokenPermissions: [permission(first)],
      maxTotalSweepUsd: "1",
    },
    steps: [directBridge(first, "direct-1")],
    expectedNetProfitUsd: "0.8",
  };
}

function failedDirectPlan(first: DustBalance, second: DustBalance): SweepPlan {
  return {
    ...directPlan(),
    steps: [],
    skipped: [first, second].map((item) => ({
      chainId: item.chainId,
      token: item.token,
      symbol: item.symbol,
      code: "no_quote",
      reason: "Quote unavailable: MetaMask Agent Wallet route unsupported",
      diagnosticCode: "no_quote_route_unsupported",
    })),
    expectedNetProfitUsd: "0",
  };
}

function failedDirectCandidate(balanceValue: DustBalance): PlanningCandidate {
  return {
    balance: balanceValue,
    risk: {
      chainId: balanceValue.chainId,
      token: balanceValue.token,
      level: "safe",
      reasons: ["safe fixture"],
      executableByDefault: true,
      executionEligibility: "AUTO_ELIGIBLE",
    },
    quoteFailureCode: "agent_wallet_route_unsupported",
    quoteFailureReason: "Quote unavailable: MetaMask Agent Wallet route unsupported",
  };
}

function quotedDirectCandidate(balanceValue: DustBalance, estimatedFeesUsd: string): PlanningCandidate {
  return {
    ...failedDirectCandidate(balanceValue),
    quote: quote({
      chainId: balanceValue.chainId,
      sellToken: balanceValue.token,
      sellSymbol: balanceValue.symbol,
      sellAmountRaw: balanceValue.balanceRaw,
      sellAmountHuman: balanceValue.humanAmount,
      estimatedFeesUsd,
      agentWalletQuoteId: "rejected-direct",
    }),
    quoteFailureCode: undefined,
    quoteFailureReason: undefined,
  };
}

function directBridge(balanceValue: DustBalance, quoteId: string): SweepPlan["steps"][number] {
  return {
    type: "bridge",
    sourceChainId: 10,
    destinationChainId: 8453,
    balance: balanceValue,
    quote: quote({
      chainId: 10,
      sellToken: balanceValue.token,
      sellSymbol: balanceValue.symbol,
      sellAmountRaw: balanceValue.balanceRaw,
      sellAmountHuman: balanceValue.humanAmount,
      estimatedFeesUsd: "0.2",
      agentWalletQuoteId: quoteId,
    }),
  };
}

function balance(token: HexAddress, symbol: string, balanceRaw: bigint, usdValue: string): DustBalance {
  return {
    chainId: 10,
    token,
    symbol,
    decimals: 6,
    balanceRaw,
    humanAmount: balanceRaw === 100n ? "0.0001" : "0.0002",
    usdValue,
    isDust: true,
  };
}

function permission(balanceValue: DustBalance) {
  return {
    chainId: balanceValue.chainId,
    token: balanceValue.token,
    symbol: balanceValue.symbol,
    decimals: balanceValue.decimals,
    maxAmountRaw: balanceValue.balanceRaw,
    maxUsdValue: balanceValue.usdValue,
  };
}

function quote(overrides: Partial<NormalizedQuote>): NormalizedQuote {
  return {
    provider: "metamask-agent-wallet",
    chainId: 10,
    sellToken: tokenA,
    sellSymbol: "ONE",
    buyToken: "native",
    buySymbol: "ETH",
    sellAmountRaw: 100n,
    sellAmountHuman: "0.0001",
    minBuyAmountRaw: 90n,
    estimatedFeesUsd: "0.2",
    valueRaw: 95n,
    estimatedGasRaw: 0n,
    expiresAtUnixSeconds: 2_000,
    agentWalletQuoteId: "quote",
    raw: "",
    ...overrides,
  };
}
