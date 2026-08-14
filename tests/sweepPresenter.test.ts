import { describe, expect, it } from "vitest";

import {
  buildSweepPreview,
  redactPlanRawQuotes,
} from "../src/output/sweepPresenter.js";
import type {
  HexAddress,
  SingleDestinationSweepPolicy,
  SweepPlan,
} from "../src/domain/types.js";

const userAccount = "0xee6168555e90c11d3db3033cfe31b8ed76b88354" as HexAddress;
const lineaToken = "0x1789e0043623282d5dcc7f213d703c6d8bafbb04" as HexAddress;

describe("buildSweepPreview", () => {
  it("reports the cleanup cost when route fees exceed gross dust value", () => {
    const cleanupPlan = plan();
    const cleanupStep = cleanupPlan.steps[0]!;
    if (cleanupStep.type !== "swap") {
      throw new Error("Expected the cleanup fixture to start with a swap step");
    }
    cleanupStep.balance.usdValue = "1";
    cleanupStep.quote.estimatedFeesUsd = "3";
    cleanupPlan.expectedNetProfitUsd = "0";

    const preview = buildSweepPreview(cleanupPlan, {
      includeRaw: false,
      guardModePolicyNotice: {
        recommendedOutflowLimitUsd: "4",
        tokenRecipientAllowlistAddress: userAccount,
        policyTtlSeconds: 3_600,
        validUntilUnixSeconds: 4_600,
        executableProvider: "metamask-agent-wallet",
        executionProvider: "metamask-agent-wallet",
        serviceFee: { enabled: false, bps: "0", recipient: null, capUsd: "0" },
        message: "Review cleanup cost.",
      },
    });

    expect(preview.totals).toMatchObject({
      grossUsd: "1",
      estimatedFeesUsd: "3",
      expectedNetUsd: "0",
      expectedCleanupCostUsd: "2",
      cleanupCostUsd: "2",
    });
  });

  it("summarizes executable steps without raw quote output by default", () => {
    const preview = buildSweepPreview(plan(), {
      includeRaw: false,
      guardModePolicyNotice: {
        recommendedOutflowLimitUsd: "23",
        tokenRecipientAllowlistAddress: userAccount,
        policyTtlSeconds: 3_600,
        validUntilUnixSeconds: 4_600,
        executableProvider: "metamask-agent-wallet",
        executionProvider: "metamask-agent-wallet",
        serviceFee: { enabled: false, bps: "0", recipient: null, capUsd: "0" },
        message: "Set the 24h Outflow Limit to at least 23 USD.",
      },
    });

    expect(preview).toMatchObject({
      userAccount,
      destination: {
        chainId: 59144,
        symbol: "ETH",
      },
      policyScope: {
        sourceChainIds: [59144],
        destinationChainId: 59144,
        destinationSymbol: "ETH",
        executableProvider: "metamask-agent-wallet",
        allowedTokens: [
          {
            chainId: 59144,
            token: lineaToken,
            symbol: "LINEA",
            maxUsdValue: "0.6261525",
          },
        ],
      },
      guardModePolicy: {
        recommendedOutflowLimitUsd: "23",
        tokenRecipientAllowlistAddress: userAccount,
      },
      totals: {
        estimatedFeesUsd: "0.005511753062333719",
        expectedNetUsd: "0.620640746937666281",
        expectedDestinationAmountRaw: "372106937124085",
        minDestinationAmountRaw: "370246402438464",
      },
      executionGroups: [
        {
          id: "source-chain:59144",
          sourceChainId: 59144,
          destinationChainId: 59144,
          stepIndexes: [0],
          stepCount: 1,
          tokenStepCount: 1,
          gasTopUpStepCount: 0,
          nativeBridgeStepCount: 0,
          batchCandidateStepCount: 1,
          batchStatus: "single_candidate",
          currentExecutionMode: "sequential",
        },
      ],
      steps: [
        {
          admission: "AUTO_ELIGIBLE",
          type: "swap",
          chainId: 59144,
          sellSymbol: "LINEA",
          sellAmountHuman: "250",
          estimatedUsdValue: "0.6261525",
          buySymbol: "ETH",
          requiresApproval: true,
          provider: "metamask-agent-wallet",
        },
      ],
    });
    expect(JSON.stringify(preview)).not.toContain("raw quote body");
  });

  it("includes raw quote output only when explicitly requested", () => {
    const preview = buildSweepPreview(plan(), {
      includeRaw: true,
      guardModePolicyNotice: {
        recommendedOutflowLimitUsd: "23",
        tokenRecipientAllowlistAddress: userAccount,
        policyTtlSeconds: 3_600,
        validUntilUnixSeconds: 4_600,
        executableProvider: "metamask-agent-wallet",
        executionProvider: "metamask-agent-wallet",
        serviceFee: { enabled: false, bps: "0", recipient: null, capUsd: "0" },
        message: "Set the 24h Outflow Limit to at least 23 USD.",
      },
    });

    expect(JSON.stringify(preview)).toContain("raw quote body");
  });

  it("exposes bounded all-quotes selection evidence without quote handles", () => {
    const selectedPlan = plan();
    selectedPlan.steps[0]!.quote.selection = {
      mode: "all-quotes",
      candidateCount: 6,
      selectedIndex: 0,
      candidateSetHash: "a".repeat(64),
      selectedRouteHash: "b".repeat(64),
      appliedStrategy: ["cost", "speed"],
    };

    const preview = buildSweepPreview(selectedPlan, {
      includeRaw: false,
      guardModePolicyNotice: {
        recommendedOutflowLimitUsd: "23",
        tokenRecipientAllowlistAddress: userAccount,
        policyTtlSeconds: 3_600,
        validUntilUnixSeconds: 4_600,
        executableProvider: "metamask-agent-wallet",
        executionProvider: "metamask-agent-wallet",
        serviceFee: { enabled: false, bps: "0", recipient: null, capUsd: "0" },
        message: "Set Guard Mode policy.",
      },
    });

    expect(preview.steps[0]?.quoteSelection).toEqual(selectedPlan.steps[0]?.quote.selection);
    expect(JSON.stringify(preview.steps[0]?.quoteSelection)).not.toContain("quote-1");
  });

  it("exposes bounded gasless fee-token economics without token addresses", () => {
    const selectedPlan = plan();
    selectedPlan.steps[0]!.quote.estimatedFeesUsd = "0.032";
    selectedPlan.steps[0]!.quote.gasEconomics = {
      paymentMode: "gasless-relay",
      gasSponsored: false,
      gasIncluded: true,
      gasIncluded7702: true,
      sourceAssetHash: "c".repeat(64),
      totalSourceAmountRaw: "1000000",
      swapSourceAmountRaw: "990000",
      feeUsdCoverage: "complete",
      serviceFeeUsd: "0.01",
      gaslessRelayFeeUsd: "0.012",
      serviceFeeToken: {
        chainId: 8453,
        symbol: "USDC",
        decimals: 6,
        amountRaw: "10000",
        amount: "0.01",
        usd: "0.01",
        assetHash: "c".repeat(64),
      },
      feeToken: {
        chainId: 8453,
        symbol: "USDC",
        decimals: 6,
        amountRaw: "10000",
        amount: "0.01",
        usd: "0.012",
        assetHash: "c".repeat(64),
      },
    };

    const preview = buildSweepPreview(selectedPlan, {
      includeRaw: false,
      guardModePolicyNotice: {
        recommendedOutflowLimitUsd: "23",
        tokenRecipientAllowlistAddress: userAccount,
        policyTtlSeconds: 3_600,
        validUntilUnixSeconds: 4_600,
        executableProvider: "metamask-agent-wallet",
        executionProvider: "metamask-agent-wallet",
        serviceFee: { enabled: false, bps: "0", recipient: null, capUsd: "0" },
        message: "Set Guard Mode policy.",
      },
    });

    expect(preview.steps[0]?.gasPayment).toMatchObject({
      mode: "gasless-relay",
      feeUsdCoverage: "complete",
      gaslessRelayFeeUsd: "0.012",
      feeToken: {
        symbol: "USDC",
        amount: "0.01",
        usd: "0.012",
        assetHash: "c".repeat(64),
      },
    });
    expect(preview.totals.feeBreakdown).toEqual({
      reportingMode: "agent_wallet_components",
      aggregateRouteFeesUsd: "0.032",
      sweepDustServiceFeeUsd: "0",
      metamaskServiceFeeUsd: "0.01",
      networkAndBridgeFeesUsd: "0.022",
    });
    expect(JSON.stringify(preview.steps[0]?.gasPayment)).not.toContain("0x");
  });

  it("surfaces native gas top-up route details in preview output", () => {
    const preview = buildSweepPreview(gasTopUpPlan(), {
      includeRaw: false,
      guardModePolicyNotice: {
        recommendedOutflowLimitUsd: "1",
        tokenRecipientAllowlistAddress: userAccount,
        policyTtlSeconds: 3_600,
        validUntilUnixSeconds: 4_600,
        executableProvider: "metamask-agent-wallet",
        executionProvider: "metamask-agent-wallet",
        serviceFee: { enabled: false, bps: "0", recipient: null, capUsd: "0" },
        message: "Set the 24h Outflow Limit to at least 1 USD.",
      },
    });

    expect(preview.steps[0]).toMatchObject({
      type: "gas_top_up",
      chainId: 59144,
      sourceChainId: 59144,
      destinationChainId: 42161,
      sellSymbol: "ETH",
      sellAmountHuman: "0.00025",
      estimatedUsdValue: "0.50",
      buySymbol: "ETH",
    });
  });

  it("surfaces native bridge route details and fees in preview output", () => {
    const preview = buildSweepPreview(nativeBridgePlan(), {
      includeRaw: false,
      guardModePolicyNotice: {
        recommendedOutflowLimitUsd: "2",
        tokenRecipientAllowlistAddress: userAccount,
        policyTtlSeconds: 3_600,
        validUntilUnixSeconds: 4_600,
        executableProvider: "metamask-agent-wallet",
        executionProvider: "metamask-agent-wallet",
        serviceFee: { enabled: false, bps: "0", recipient: null, capUsd: "0" },
        message: "Set the 24h Outflow Limit to at least 2 USD.",
      },
    });

    expect(preview.totals).toMatchObject({
      grossUsd: "1.5",
      estimatedFeesUsd: "0.03",
      expectedNetUsd: "1.47",
      expectedDestinationAmountRaw: "700000000000000",
      minDestinationAmountRaw: "680000000000000",
    });
    expect(preview.steps[0]).toMatchObject({
      type: "native_bridge",
      chainId: 42161,
      sourceChainId: 42161,
      destinationChainId: 59144,
      sellSymbol: "ETH",
      sellAmountHuman: "0.0007",
      estimatedUsdValue: "1.50",
      buySymbol: "ETH",
      expectedBuyAmountRaw: "700000000000000",
      minBuyAmountRaw: "680000000000000",
      estimatedFeesUsd: "0.03",
    });
  });

  it("counts source-native consolidation value once and only the final bridge as destination output", () => {
    const preview = buildSweepPreview(consolidationPlan(), {
      includeRaw: false,
      guardModePolicyNotice: {
        recommendedOutflowLimitUsd: "3.4",
        tokenRecipientAllowlistAddress: userAccount,
        policyTtlSeconds: 3_600,
        validUntilUnixSeconds: 4_600,
        executableProvider: "metamask-agent-wallet",
        executionProvider: "metamask-agent-wallet",
        serviceFee: { enabled: false, bps: "0", recipient: null, capUsd: "0" },
        message: "Set Guard Mode policy.",
      },
    });

    expect(preview.totals).toEqual({
      grossUsd: "3",
      estimatedFeesUsd: "0.4",
      expectedCleanupCostUsd: "0",
      cleanupCostUsd: "0",
      feeBreakdown: {
        reportingMode: "agent_wallet_aggregate_only",
        aggregateRouteFeesUsd: "0.4",
        sweepDustServiceFeeUsd: "0",
        metamaskServiceFeeUsd: null,
        networkAndBridgeFeesUsd: null,
      },
      expectedNetUsd: "2.6",
      expectedDestinationAmountRaw: "250",
      minDestinationAmountRaw: "240",
    });
    expect(preview.steps.map((step) => step.routeRole)).toEqual([
      "source_native_consolidation",
      "source_native_consolidation",
      "source_native_consolidation",
    ]);
  });

  it("adds machine-readable skipped diagnostics for MetaMask preview UI", () => {
    const preview = buildSweepPreview({
      ...plan(),
      steps: [],
      skipped: [
        {
          chainId: 59144,
          token: lineaToken,
          symbol: "LINEA",
          code: "policy",
          reason: "Adding 0.4 USD fees would exceed fee USD cap 1",
        },
        {
          chainId: 42161,
          token: lineaToken,
          symbol: "LINEA",
          code: "policy",
          reason: "Native gas on chain 42161 is below 0.25 USD and no safe top-up route is available",
        },
        {
          chainId: 59144,
          token: lineaToken,
          symbol: "RISKY",
          code: "risk",
          reason: "Risk level spam is not executable by default",
        },
      ],
    }, {
      includeRaw: false,
      guardModePolicyNotice: {
        recommendedOutflowLimitUsd: "23",
        tokenRecipientAllowlistAddress: userAccount,
        policyTtlSeconds: 3_600,
        validUntilUnixSeconds: 4_600,
        executableProvider: "metamask-agent-wallet",
        executionProvider: "metamask-agent-wallet",
        serviceFee: { enabled: false, bps: "0", recipient: null, capUsd: "0" },
        message: "Set the 24h Outflow Limit to at least 23 USD.",
      },
    });

    expect(preview.skipped).toEqual([
      expect.objectContaining({
        code: "policy",
        diagnosticCode: "policy_fee_cap",
        admission: "TECHNICALLY_UNAVAILABLE",
      }),
      expect.objectContaining({
        code: "policy",
        diagnosticCode: "policy_native_gas_top_up",
        admission: "TECHNICALLY_UNAVAILABLE",
      }),
      expect.objectContaining({
        code: "risk",
        diagnosticCode: "risk_not_executable",
        admission: "HARD_BLOCKED",
      }),
    ]);
  });

  it("redacts raw quote fields from full plan output unless raw output is requested", () => {
    const redacted = redactPlanRawQuotes(plan(), false);
    const unredacted = redactPlanRawQuotes(plan(), true);

    expect(stableJson(redacted)).not.toContain("raw quote body");
    expect(stableJson(redacted)).toContain("[redacted]");
    expect(stableJson(unredacted)).toContain("raw quote body");
  });
});

function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    typeof item === "bigint" ? item.toString() : item,
  );
}

function gasTopUpPlan(): SweepPlan {
  return {
    policy: {
      ...policy(),
      sourceChainIds: [42161],
      destinationChainId: 59144,
    },
    steps: [
      {
        type: "gas_top_up",
        sourceChainId: 59144,
        destinationChainId: 42161,
        fromSymbol: "ETH",
        toSymbol: "ETH",
        amountHuman: "0.00025",
        estimatedUsdValue: "0.50",
        quote: {
          provider: "metamask-agent-wallet",
          chainId: 59144,
          sellToken: "native",
          sellSymbol: "ETH",
          buyToken: "native",
          buySymbol: "ETH",
          sellAmountRaw: 250_000_000_000_000n,
          sellAmountHuman: "0.00025",
          minBuyAmountRaw: 240_000_000_000_000n,
          estimatedFeesUsd: "0.02",
          valueRaw: 250_000_000_000_000n,
          estimatedGasRaw: 0n,
          expiresAtUnixSeconds: 1_000,
          agentWalletQuoteId: "quote-gas",
          raw: "raw quote body",
        },
      },
    ],
    skipped: [],
    expectedDestinationAmountRaw: 0n,
    expectedNetProfitUsd: "-0.02",
  };
}

function nativeBridgePlan(): SweepPlan {
  return {
    policy: {
      ...policy(),
      sourceChainIds: [42161],
      destinationChainId: 59144,
    },
    steps: [
      {
        type: "native_bridge",
        sourceChainId: 42161,
        destinationChainId: 59144,
        fromSymbol: "ETH",
        toSymbol: "ETH",
        amountHuman: "0.0007",
        estimatedUsdValue: "1.50",
        quote: {
          provider: "metamask-agent-wallet",
          chainId: 42161,
          sellToken: "native",
          sellSymbol: "ETH",
          buyToken: "native",
          buySymbol: "ETH",
          sellAmountRaw: 700_000_000_000_000n,
          sellAmountHuman: "0.0007",
          minBuyAmountRaw: 680_000_000_000_000n,
          estimatedFeesUsd: "0.03",
          valueRaw: 700_000_000_000_000n,
          estimatedGasRaw: 0n,
          expiresAtUnixSeconds: 1_000,
          agentWalletQuoteId: "quote-native-bridge",
          raw: "raw bridge quote body",
        },
      },
    ],
    skipped: [],
    expectedDestinationAmountRaw: 700_000_000_000_000n,
    expectedNetProfitUsd: "1.47",
  };
}

function consolidationPlan(): SweepPlan {
  const secondToken = "0x2789e0043623282d5dcc7f213d703c6d8bafbb04" as HexAddress;
  const swap = (token: HexAddress, symbol: string, usdValue: string, outputRaw: bigint, quoteId: string) => ({
    type: "swap" as const,
    routeRole: "source_native_consolidation" as const,
    chainId: 10,
    balance: {
      chainId: 10,
      token,
      symbol,
      decimals: 18,
      balanceRaw: 1n,
      humanAmount: "0.000000000000000001" as const,
      usdValue,
      isDust: true,
    },
    quote: {
      provider: "metamask-agent-wallet" as const,
      chainId: 10,
      sellToken: token,
      sellSymbol: symbol,
      buyToken: "native" as const,
      buySymbol: "ETH",
      sellAmountRaw: 1n,
      sellAmountHuman: "0.000000000000000001" as const,
      minBuyAmountRaw: outputRaw,
      estimatedFeesUsd: "0.1" as const,
      valueRaw: outputRaw,
      estimatedGasRaw: 0n,
      expiresAtUnixSeconds: 1_000,
      agentWalletQuoteId: quoteId,
      raw: "raw quote body",
    },
  });
  return {
    policy: {
      ...policy(),
      sourceChainIds: [10],
      nativeGasFundingChainIds: [10, 8453],
      destinationChainId: 8453,
    },
    steps: [
      swap(lineaToken, "ONE", "1", 100n, "consolidation-1"),
      swap(secondToken, "TWO", "2", 200n, "consolidation-2"),
      {
        type: "native_bridge",
        routeRole: "source_native_consolidation",
        sourceChainId: 10,
        destinationChainId: 8453,
        fromSymbol: "ETH",
        toSymbol: "ETH",
        amountHuman: "0.0000000000000003",
        estimatedUsdValue: "2.8",
        quote: {
          provider: "metamask-agent-wallet",
          chainId: 10,
          sellToken: "native",
          sellSymbol: "ETH",
          buyToken: "native",
          buySymbol: "ETH",
          sellAmountRaw: 300n,
          sellAmountHuman: "0.0000000000000003",
          minBuyAmountRaw: 240n,
          estimatedFeesUsd: "0.2",
          valueRaw: 250n,
          estimatedGasRaw: 0n,
          expiresAtUnixSeconds: 1_000,
          agentWalletQuoteId: "consolidation-bridge",
          raw: "raw quote body",
        },
      },
    ],
    skipped: [],
    expectedDestinationAmountRaw: 250n,
    expectedNetProfitUsd: "2.6",
  };
}

function plan(): SweepPlan {
  return {
    policy: policy(),
    steps: [
      {
        type: "swap",
        chainId: 59144,
        balance: {
          chainId: 59144,
          token: lineaToken,
          symbol: "LINEA",
          decimals: 18,
          balanceRaw: 250_000_000_000_000_000_000n,
          humanAmount: "250",
          usdValue: "0.6261525",
          isDust: true,
        },
        quote: {
          provider: "metamask-agent-wallet",
          chainId: 59144,
          sellToken: lineaToken,
          sellSymbol: "LINEA",
          buyToken: "native",
          buySymbol: "ETH",
          sellAmountRaw: 250_000_000_000_000_000_000n,
          sellAmountHuman: "250",
          minBuyAmountRaw: 370_246_402_438_464n,
          estimatedFeesUsd: "0.005511753062333719",
          valueRaw: 372_106_937_124_085n,
          estimatedGasRaw: 0n,
          expiresAtUnixSeconds: 1_000,
          agentWalletQuoteId: "0xquote",
          requiresApproval: true,
          raw: "raw quote body",
        },
      },
    ],
    skipped: [],
    expectedDestinationAmountRaw: 0n,
    expectedNetProfitUsd: "0.620640746937666281",
  };
}

function policy(): SingleDestinationSweepPolicy {
  return {
    userAccount,
    recipient: userAccount,
    sweepMode: "single-destination",
    sourceChainIds: [59144],
    nativeGasFundingChainIds: [59144],
    destinationChainId: 59144,
    destinationAsset: "native",
    destinationSymbol: "ETH",
    tokenPermissions: [
      {
        chainId: 59144,
        token: lineaToken,
        symbol: "LINEA",
        decimals: 18,
        maxAmountRaw: 250_000_000_000_000_000_000n,
        maxUsdValue: "0.6261525",
      },
    ],
    routerPermissions: [],
    bridgePermissions: [],
    maxTotalSweepUsd: "20",
    maxGasAndFeesUsd: "3",
    minNetProfitUsd: "0",
    expiry: {
      validAfterUnixSeconds: 1,
      validUntilUnixSeconds: 2,
      maxExecutions: 1,
    },
  };
}
