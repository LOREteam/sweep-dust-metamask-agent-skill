import { describe, expect, it } from "vitest";

import type { TokenRegistryMetadata } from "../src/config/tokenRegistry.js";
import type { SweepPlan } from "../src/domain/types.js";
import { SweepDustError } from "../src/domain/errors.js";
import { buildGuardModePolicyNotice } from "../src/guard/guardPolicy.js";
import { buildSweepPreview } from "../src/output/sweepPresenter.js";
import { previewHash as computePreviewHash } from "../src/security/previewIntent.js";
import {
  assertSweepReasoningGate,
  evaluateSweepReasoningGate,
  isGuardModePolicyBoundToPlan,
} from "../src/security/sweepReasoningGate.js";

const previewHash = "a".repeat(64);
const registryHash = "b".repeat(64);
const registryMetadata = { sha256: registryHash } as TokenRegistryMetadata;

describe("sweep reasoning gate", () => {
  it("returns an explicit ALLOW decision for a bound preflight", () => {
    const decision = assertSweepReasoningGate({
      expectedPreviewHash: previewHash,
      tokenRegistryHash: registryHash,
      tokenRegistryMetadata: registryMetadata,
    });

    expect(decision).toMatchObject({
      verdict: "ALLOW",
      stage: "preflight",
      mandateHash: previewHash,
      reasonCodes: [],
    });
  });

  it("returns BLOCK for an invalid reviewed preview hash", () => {
    const decision = evaluateSweepReasoningGate({
      expectedPreviewHash: "invalid-preview-hash",
      tokenRegistryHash: registryHash,
      tokenRegistryMetadata: registryMetadata,
    });

    expect(decision).toMatchObject({
      verdict: "BLOCK",
      reasonCodes: ["preview_hash_invalid"],
    });
  });

  it("returns UNCERTAIN and prevents execution when the registry binding is absent", () => {
    const input = {
      expectedPreviewHash: previewHash,
      tokenRegistryMetadata: registryMetadata,
    };
    const decision = evaluateSweepReasoningGate(input as never);

    expect(decision).toMatchObject({
      verdict: "UNCERTAIN",
      reasonCodes: ["token_registry_hash_missing"],
    });
    expect(() => assertSweepReasoningGate(input as never)).toThrow(SweepDustError);
  });

  it("returns a bounded quote-expired reason without exposing quote details", () => {
    const plan = expiredSweepPlan();
    plan.settingsHash = "c".repeat(64);
    const decision = evaluateSweepReasoningGate({
      expectedPreviewHash: previewHash,
      tokenRegistryHash: registryHash,
      tokenRegistryMetadata: registryMetadata,
      settingsHash: "c".repeat(64),
      nowUnixSeconds: 1_000,
      plan,
    });

    expect(decision).toMatchObject({
      verdict: "BLOCK",
      stage: "execution",
      reasonCodes: ["execution_quote_expired"],
    });
    expect(() => assertSweepReasoningGate({
      expectedPreviewHash: previewHash,
      tokenRegistryHash: registryHash,
      tokenRegistryMetadata: registryMetadata,
      settingsHash: "c".repeat(64),
      nowUnixSeconds: 1_000,
      plan,
    })).toThrow(expect.objectContaining({
      code: "EXECUTION_FAILED",
      details: {
        gate: "sweep_reasoning_gate",
        check: "executionPlan",
        verdict: "BLOCK",
        reasonCode: "execution_quote_expired",
        recoveryAction: "fresh_preview",
      },
    }));
    expect(JSON.stringify(decision)).not.toContain("quote-1");
  });

  it("returns BLOCK when current settings drift from the retained plan", () => {
    const plan = expiredSweepPlan();
    plan.settingsHash = "c".repeat(64);
    plan.steps[0]!.quote.expiresAtUnixSeconds = 1_100;

    const decision = evaluateSweepReasoningGate({
      expectedPreviewHash: previewHash,
      tokenRegistryHash: registryHash,
      tokenRegistryMetadata: registryMetadata,
      settingsHash: "d".repeat(64),
      nowUnixSeconds: 1_000,
      plan,
    });

    expect(decision).toMatchObject({
      verdict: "BLOCK",
      reasonCodes: ["settings_hash_mismatch"],
    });
  });

  it("returns BLOCK for invalid selected all-quotes binding", () => {
    const plan = expiredSweepPlan();
    plan.settingsHash = "c".repeat(64);
    plan.steps[0]!.quote.expiresAtUnixSeconds = 1_100;
    plan.steps[0]!.quote.selection = {
      mode: "all-quotes",
      candidateCount: 6,
      selectedIndex: 0,
      candidateSetHash: "invalid",
      selectedRouteHash: "d".repeat(64),
      appliedStrategy: ["cost", "speed"],
    };

    const decision = evaluateSweepReasoningGate({
      expectedPreviewHash: previewHash,
      tokenRegistryHash: registryHash,
      tokenRegistryMetadata: registryMetadata,
      settingsHash: "c".repeat(64),
      nowUnixSeconds: 1_000,
      plan,
    });

    expect(decision).toMatchObject({
      verdict: "BLOCK",
      reasonCodes: ["execution_quote_selection_invalid"],
    });
  });

  it("returns BLOCK for gasless fee-token economics drift", () => {
    const plan = expiredSweepPlan();
    plan.settingsHash = "c".repeat(64);
    plan.steps[0]!.quote.expiresAtUnixSeconds = 1_100;
    plan.steps[0]!.quote.selection = {
      mode: "all-quotes",
      candidateCount: 2,
      selectedIndex: 0,
      candidateSetHash: "c".repeat(64),
      selectedRouteHash: "d".repeat(64),
      appliedStrategy: ["cost", "speed"],
    };
    plan.steps[0]!.quote.gasEconomics = {
      paymentMode: "gasless-relay",
      gasSponsored: false,
      gasIncluded: true,
      gasIncluded7702: true,
      sourceAssetHash: "e".repeat(64),
      totalSourceAmountRaw: "1",
      swapSourceAmountRaw: "1",
      feeUsdCoverage: "complete",
      serviceFeeUsd: "0",
      gaslessRelayFeeUsd: "0.01",
      feeToken: {
        chainId: 8453,
        symbol: "DUST",
        decimals: 0,
        amountRaw: "1",
        amount: "1",
        usd: "0.02",
        assetHash: "e".repeat(64),
      },
    };

    const decision = evaluateSweepReasoningGate({
      expectedPreviewHash: previewHash,
      tokenRegistryHash: registryHash,
      tokenRegistryMetadata: registryMetadata,
      settingsHash: "c".repeat(64),
      nowUnixSeconds: 1_000,
      plan,
    });

    expect(decision).toMatchObject({
      verdict: "BLOCK",
      reasonCodes: ["execution_quote_gas_economics_invalid"],
    });
  });

  it("blocks tampered preview.guardModePolicy that drifts from plan.policy even when previewHash matches", () => {
    const plan = expiredSweepPlan();
    plan.settingsHash = "c".repeat(64);
    plan.steps[0]!.quote.expiresAtUnixSeconds = 1_100;
    const validNotice = buildGuardModePolicyNotice({
      userAccount: plan.policy.userAccount,
      sourceChainIds: plan.policy.sourceChainIds,
      maxDustUsdPerToken: "1",
      minNetProfitUsd: plan.policy.minNetProfitUsd,
      maxTotalSweepUsd: plan.policy.maxTotalSweepUsd,
      maxGasAndFeesUsd: plan.policy.maxGasAndFeesUsd,
      policyTtlSeconds: 200,
      expiryUnixSeconds: plan.policy.expiry.validUntilUnixSeconds,
      bridgingAllowed: true,
      riskMode: "safe-only",
    });
    expect(isGuardModePolicyBoundToPlan(plan.policy, validNotice)).toBe(true);

    const tamperedPreview = buildSweepPreview(plan, {
      includeRaw: false,
      guardModePolicyNotice: {
        ...validNotice,
        recommendedOutflowLimitUsd: "999999",
      },
    });
    expect(isGuardModePolicyBoundToPlan(plan.policy, tamperedPreview.guardModePolicy)).toBe(false);

    const decision = evaluateSweepReasoningGate({
      expectedPreviewHash: computePreviewHash(tamperedPreview),
      preview: tamperedPreview,
      plan,
      tokenRegistryHash: registryHash,
      tokenRegistryMetadata: registryMetadata,
      settingsHash: "c".repeat(64),
      nowUnixSeconds: 1_000,
    });

    expect(decision).toMatchObject({
      verdict: "BLOCK",
      reasonCodes: ["execution_plan_preview_mismatch"],
    });
    expect(decision.checks.find((check) => check.id === "planPreviewBinding")).toEqual({
      id: "planPreviewBinding",
      status: "block",
    });
  });
});

function expiredSweepPlan(): SweepPlan {
  const account = "0x1111111111111111111111111111111111111111";
  const token = "0x2222222222222222222222222222222222222222";
  const balance = {
    chainId: 8453,
    token,
    symbol: "DUST",
    decimals: 0,
    balanceRaw: 1n,
    humanAmount: "1",
    usdValue: "1",
    isDust: true,
  } as const;
  return {
    policy: {
      sweepMode: "single-destination",
      userAccount: account,
      recipient: account,
      sourceChainIds: [8453],
      nativeGasFundingChainIds: [8453],
      destinationChainId: 8453,
      destinationAsset: "native",
      destinationSymbol: "ETH",
      tokenPermissions: [{
        chainId: 8453,
        token,
        symbol: "DUST",
        decimals: 0,
        maxAmountRaw: 1n,
        maxUsdValue: "1",
      }],
      routerPermissions: [],
      bridgePermissions: [],
      maxTotalSweepUsd: "1",
      maxGasAndFeesUsd: "0.1",
      minNetProfitUsd: "0",
      expiry: {
        validAfterUnixSeconds: 900,
        validUntilUnixSeconds: 1_100,
        maxExecutions: 1,
      },
    },
    steps: [{
      type: "swap",
      chainId: 8453,
      balance,
      quote: {
        provider: "metamask-agent-wallet",
        chainId: 8453,
        sellToken: token,
        sellSymbol: "DUST",
        buyToken: "native",
        buySymbol: "ETH",
        sellAmountRaw: 1n,
        sellAmountHuman: "1",
        minBuyAmountRaw: 1n,
        estimatedFeesUsd: "0.01",
        valueRaw: 1n,
        estimatedGasRaw: 1n,
        expiresAtUnixSeconds: 1_000,
        agentWalletQuoteId: "quote-1",
        raw: "",
      },
    }],
    skipped: [],
    expectedDestinationAmountRaw: 0n,
    expectedNetProfitUsd: "0.99",
  };
}
