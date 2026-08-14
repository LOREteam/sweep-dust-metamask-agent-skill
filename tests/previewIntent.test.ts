import { describe, expect, it } from "vitest";

import { SweepDustError } from "../src/domain/errors.js";
import {
  createPreviewIntent,
  previewHash,
  previewSettingsHash,
  verifyPreviewIntent,
} from "../src/security/previewIntent.js";
import type { SweepPreview } from "../src/output/sweepPresenter.js";
import type { SweepPipelineSettings } from "../src/service/sweepPipeline.js";

function aggregateFeeBreakdown(aggregateRouteFeesUsd: string): SweepPreview["totals"]["feeBreakdown"] {
  return {
    reportingMode: "agent_wallet_aggregate_only",
    aggregateRouteFeesUsd,
    sweepDustServiceFeeUsd: "0",
    metamaskServiceFeeUsd: null,
    networkAndBridgeFeesUsd: null,
  };
}

describe("preview intents", () => {
  it("verifies a fresh token for the same sweep settings", () => {
    const settings = sweepSettings();
    const intent = createPreviewIntent({
      settings,
      nowUnixSeconds: 1_000,
      secret: "test-secret",
    });

    expect(verifyPreviewIntent({
      token: intent.token,
      settings,
      nowUnixSeconds: 1_100,
      secret: "test-secret",
    })).toMatchObject({
      settingsHash: intent.settingsHash,
      expiresAtUnixSeconds: 1_900,
    });
  });

  it("treats source chain order as the same reviewed scope", () => {
    const settings = sweepSettings();
    const intent = createPreviewIntent({
      settings,
      nowUnixSeconds: 1_000,
      secret: "test-secret",
    });

    expect(verifyPreviewIntent({
      token: intent.token,
      settings: { ...settings, sourceChainIds: [...settings.sourceChainIds].reverse() },
      nowUnixSeconds: 1_100,
      secret: "test-secret",
    })).toMatchObject({ settingsHash: intent.settingsHash });
  });

  it("changes the settings binding for every seeded reviewed-field mutation", () => {
    const baseline = sweepSettings();
    const baselineHash = previewSettingsHash(baseline);
    const random = seededRandom(0x1a2b3c4d);
    const mutate = [
      (value: SweepPipelineSettings) => ({ ...value, minDustUsdPerToken: decimalMutation(random) }),
      (value: SweepPipelineSettings) => ({ ...value, maxDustUsdPerToken: decimalMutation(random) }),
      (value: SweepPipelineSettings) => ({ ...value, minNetProfitUsd: decimalMutation(random) }),
      (value: SweepPipelineSettings) => ({ ...value, maxTotalSweepUsd: decimalMutation(random) }),
      (value: SweepPipelineSettings) => ({ ...value, maxGasAndFeesUsd: decimalMutation(random) }),
      (value: SweepPipelineSettings) => ({ ...value, maxSlippagePercent: decimalMutation(random) }),
      (value: SweepPipelineSettings) => ({ ...value, sourceChainIds: [1, ...value.sourceChainIds] }),
      (value: SweepPipelineSettings) => ({ ...value, destinationChainId: 8453 }),
      (value: SweepPipelineSettings) => ({ ...value, destinationSymbol: "USDC" }),
      (value: SweepPipelineSettings): SweepPipelineSettings => ({ ...value, quoteStrategy: ["output"] }),
    ];
    for (const mutateSettings of mutate) {
      const changed = mutateSettings(baseline);
      expect(previewSettingsHash(changed)).not.toBe(baselineHash);
    }
  });

  it("rejects settings hash creation without an explicit sweep mode", () => {
    const { sweepMode: _sweepMode, ...settingsWithoutMode } = sweepSettings();

    expect(() => previewSettingsHash(settingsWithoutMode as SweepPipelineSettings))
      .toThrow("Preview settings require explicit sweepMode");
  });

  it("rejects quote strategy drift after Preview", () => {
    const settings = sweepSettings();
    const intent = createPreviewIntent({
      settings: { ...settings, quoteStrategy: ["cost", "speed"] },
      nowUnixSeconds: 1_000,
      secret: "test-secret",
    });

    expect(() => verifyPreviewIntent({
      token: intent.token,
      settings: { ...settings, quoteStrategy: ["output", "cost"] },
      nowUnixSeconds: 1_100,
      secret: "test-secret",
    })).toThrow(SweepDustError);
  });

  it("requires the same retained execution plan hash when requested", () => {
    const settings = sweepSettings();
    const executionPlanHash = "a".repeat(64);
    const intent = createPreviewIntent({
      settings,
      executionPlanHash,
      nowUnixSeconds: 1_000,
      secret: "test-secret",
    });

    expect(verifyPreviewIntent({
      token: intent.token,
      settings,
      executionPlanHash,
      nowUnixSeconds: 1_100,
      secret: "test-secret",
      requireExecutionPlanHash: true,
    })).toMatchObject({ executionPlanHash });
    expect(() => verifyPreviewIntent({
      token: intent.token,
      settings,
      executionPlanHash: "b".repeat(64),
      nowUnixSeconds: 1_100,
      secret: "test-secret",
      requireExecutionPlanHash: true,
    })).toThrow(SweepDustError);
  });

  it("rejects a token without a required retained execution plan hash", () => {
    const settings = sweepSettings();
    const intent = createPreviewIntent({
      settings,
      nowUnixSeconds: 1_000,
      secret: "test-secret",
    });

    expect(() => verifyPreviewIntent({
      token: intent.token,
      settings,
      executionPlanHash: "a".repeat(64),
      nowUnixSeconds: 1_100,
      secret: "test-secret",
      requireExecutionPlanHash: true,
    })).toThrow(SweepDustError);
  });

  it("binds a reviewed preview hash into the token", () => {
    const reviewedPreviewHash = previewHash({
      userAccount: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
      destination: { chainId: 59144, symbol: "ETH" },
      policyScope: {
        sweepMode: "single-destination",
        sourceChainIds: [59144],
        nativeGasFundingChainIds: [59144],
        destinationChainId: 59144,
        destinationSymbol: "ETH",
        executableProvider: "metamask-agent-wallet",
        quoteStrategy: [],
        allowedTokens: [],
      },
      guardModePolicy: {
        recommendedOutflowLimitUsd: "23",
        tokenRecipientAllowlistAddress: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
        policyTtlSeconds: 3_600,
        validUntilUnixSeconds: 4_600,
        executableProvider: "metamask-agent-wallet",
        executionProvider: "metamask-agent-wallet",
        serviceFee: { enabled: false, bps: "0", recipient: null, capUsd: "0" },
        message: "Set Guard Mode policy.",
      },
      totals: {
        grossUsd: "1",
        estimatedFeesUsd: "0.01",
        feeBreakdown: aggregateFeeBreakdown("0.01"),
        expectedNetUsd: "0.99",
        expectedCleanupCostUsd: "0",
        expectedDestinationAmountRaw: "100",
        minDestinationAmountRaw: "99",
      },
      steps: [],
      skipped: [],
    });
    const intent = createPreviewIntent({
      settings: sweepSettings(),
      previewHash: reviewedPreviewHash,
      nowUnixSeconds: 1_000,
      secret: "test-secret",
    });

    expect(verifyPreviewIntent({
      token: intent.token,
      settings: sweepSettings(),
      nowUnixSeconds: 1_100,
      secret: "test-secret",
    })).toMatchObject({
      previewHash: reviewedPreviewHash,
    });
  });

  it("binds Guard Mode policy TTL and validity into the preview hash", () => {
    const base = previewWithStep({
      quoteId: "quote-1",
      raw: "raw quote body",
      requestId: "relay-request",
      expectedBuyAmountRaw: "100",
    });
    const changed = {
      ...base,
      guardModePolicy: {
        ...base.guardModePolicy,
        policyTtlSeconds: 7_200,
        validUntilUnixSeconds: 9_000,
      },
    };

    expect(previewHash(base)).not.toBe(previewHash(changed));
  });

  it("binds disabled service fee defaults into the preview hash", () => {
    const base = previewWithStep({
      quoteId: "quote-1",
      raw: "raw quote body",
      requestId: "relay-request",
      expectedBuyAmountRaw: "100",
    });
    const changed = {
      ...base,
      guardModePolicy: {
        ...base.guardModePolicy,
        serviceFee: {
          ...base.guardModePolicy.serviceFee,
          bps: "1",
        },
      },
    };

    expect(previewHash(base)).not.toBe(previewHash(changed as never));
  });

  it("binds selected all-quotes route and candidate set into the preview hash", () => {
    const base = previewWithStep({
      quoteId: "quote-1",
      raw: "raw quote body",
      requestId: "request-1",
      expectedBuyAmountRaw: "100",
    });
    base.steps[0]!.quoteSelection = {
      mode: "all-quotes",
      candidateCount: 6,
      selectedIndex: 0,
      candidateSetHash: "a".repeat(64),
      selectedRouteHash: "b".repeat(64),
      appliedStrategy: ["cost", "speed"],
    };
    const changed = structuredClone(base);
    changed.steps[0]!.quoteSelection!.selectedRouteHash = "c".repeat(64);

    expect(previewHash(base)).not.toBe(previewHash(changed));
  });

  it("binds gasless fee-token identity and amount into the preview hash", () => {
    const base = previewWithStep({
      quoteId: "quote-1",
      raw: "raw quote body",
      requestId: "request-1",
      expectedBuyAmountRaw: "100",
    });
    base.steps[0]!.gasPayment = {
      mode: "gasless-relay",
      gasSponsored: false,
      gasIncluded: true,
      gasIncluded7702: true,
      sourceAssetHash: "a".repeat(64),
      feeUsdCoverage: "complete",
      totalSourceAmountRaw: "1000000",
      swapSourceAmountRaw: "990000",
      serviceFeeUsd: "0.01",
      gaslessRelayFeeUsd: "0.012",
      serviceFeeToken: {
        chainId: 8453,
        symbol: "USDC",
        amount: "0.01",
        amountRaw: "10000",
        usd: "0.01",
        assetHash: "a".repeat(64),
      },
      feeToken: {
        chainId: 8453,
        symbol: "USDC",
        amount: "0.01",
        amountRaw: "10000",
        usd: "0.012",
        assetHash: "a".repeat(64),
      },
    };
    const changed = structuredClone(base);
    changed.steps[0]!.gasPayment!.feeToken!.amountRaw = "10001";

    expect(previewHash(base)).not.toBe(previewHash(changed));
  });

  it("binds bounded policy scope into the preview hash", () => {
    const base = previewWithStep({
      quoteId: "quote-1",
      raw: "raw quote body",
      requestId: "relay-request",
      expectedBuyAmountRaw: "100",
    });
    const changed = {
      ...base,
      policyScope: {
        ...base.policyScope,
        allowedTokens: [
          {
            chainId: 59144,
            token: "0x0000000000000000000000000000000000000002",
            symbol: "OTHER",
            maxUsdValue: "1",
          },
        ],
      },
    };

    expect(previewHash(base)).not.toBe(previewHash(changed));
  });

  it("binds source-chain execution groups into the preview hash", () => {
    const base = previewWithStep({
      quoteId: "quote-1",
      raw: "raw quote body",
      requestId: "relay-request",
      expectedBuyAmountRaw: "100",
    });
    const changed = {
      ...base,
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
          batchStatus: "single_candidate" as const,
          currentExecutionMode: "sequential" as const,
        },
      ],
    };

    expect(previewHash(base)).not.toBe(previewHash(changed));
  });

  it("binds skipped diagnostic codes into the preview hash", () => {
    const base = {
      ...previewWithStep({
        quoteId: "quote-1",
        raw: "raw quote body",
        requestId: "relay-request",
        expectedBuyAmountRaw: "100",
      }),
      steps: [],
      skipped: [
        {
          chainId: 59144,
          token: "0x0000000000000000000000000000000000000001" as const,
          symbol: "DUST",
          code: "policy" as const,
          diagnosticCode: "policy_fee_cap" as const,
          admission: "TECHNICALLY_UNAVAILABLE" as const,
          reason: "Adding 0.4 USD fees would exceed fee USD cap 1",
        },
      ],
    };
    const changed = {
      ...base,
      skipped: [
        {
          ...base.skipped[0]!,
          diagnosticCode: "policy_native_gas_top_up" as const,
        },
      ],
    };

    expect(previewHash(base)).not.toBe(previewHash(changed));
  });

  it("rejects invalid hash fields before creating a preview intent token", () => {
    expect(() =>
      createPreviewIntent({
        settings: sweepSettings(),
        previewHash: "not-a-hash",
        nowUnixSeconds: 1_000,
        secret: "test-secret",
      }),
    ).toThrow(SweepDustError);

    expect(() =>
      createPreviewIntent({
        settings: sweepSettings(),
        tokenRegistryHash: "ABC".repeat(22),
        nowUnixSeconds: 1_000,
        secret: "test-secret",
      }),
    ).toThrow(SweepDustError);
  });

  it("rejects invalid server binding fields before creating a preview intent token", () => {
    expect(() =>
      createPreviewIntent({
        settings: sweepSettings(),
        nowUnixSeconds: 1_000,
        secret: "test-secret",
        serverInstanceId: "../other-server",
      }),
    ).toThrow(SweepDustError);
  });

  it("ignores volatile quote identifiers while hashing reviewed preview economics", () => {
    const first = previewWithStep({
      quoteId: "quote-a",
      raw: "raw-a",
      requestId: "relay-request-a",
      expectedBuyAmountRaw: "100",
    });
    const sameEconomics = previewWithStep({
      quoteId: "quote-b",
      raw: "raw-b",
      requestId: "relay-request-b",
      expectedBuyAmountRaw: "100",
    });
    const changedEconomics = previewWithStep({
      quoteId: "quote-a",
      raw: "raw-a",
      requestId: "relay-request-a",
      expectedBuyAmountRaw: "101",
    });

    expect(previewHash(sameEconomics)).toBe(previewHash(first));
    expect(previewHash(changedEconomics)).not.toBe(previewHash(first));
  });

  it("binds visible route role and native gas top-up details into the preview hash", () => {
    const base = previewWithStep({
      quoteId: "quote-a",
      raw: "raw-a",
      requestId: "relay-request-a",
      expectedBuyAmountRaw: "100",
    });
    const changedRoute = structuredClone(base);
    changedRoute.steps[0]!.routeRole = "source_native_consolidation";
    const changedTopUp = structuredClone(base);
    changedTopUp.steps[0]!.nativeGasTopUp = {
      currentUsdValue: "0.01",
      reserveUsd: "0.10",
      reserveShortfallUsd: "0.09",
      safetyBufferBps: 2500,
      bufferedTopUpUsd: "0.1125",
      countsTowardTotalUsd: true,
      countsTowardFeeUsd: true,
    };

    expect(previewHash(changedRoute)).not.toBe(previewHash(base));
    expect(previewHash(changedTopUp)).not.toBe(previewHash(base));
  });

  it("rejects a token replayed with different settings", () => {
    const intent = createPreviewIntent({
      settings: sweepSettings(),
      nowUnixSeconds: 1_000,
      secret: "test-secret",
    });

    toThrowErrorCode(() =>
      verifyPreviewIntent({
        token: intent.token,
        settings: { ...sweepSettings(), maxTotalSweepUsd: "999" },
        nowUnixSeconds: 1_100,
        secret: "test-secret",
      }),
    "PREVIEW_INTENT_INVALID");
  });

  it("binds native gas reserve into the preview intent", () => {
    const intent = createPreviewIntent({
      settings: { ...sweepSettings(), nativeGasReserveUsd: "0.50" },
      nowUnixSeconds: 1_000,
      secret: "test-secret",
    });

    toThrowErrorCode(() =>
      verifyPreviewIntent({
        token: intent.token,
        settings: { ...sweepSettings(), nativeGasReserveUsd: "0.75" },
        nowUnixSeconds: 1_100,
        secret: "test-secret",
      }),
    "PREVIEW_INTENT_INVALID");
  });

  it("binds native gas funding chains into the preview intent", () => {
    const intent = createPreviewIntent({
      settings: { ...sweepSettings(), nativeGasFundingChainIds: [42161] },
      nowUnixSeconds: 1_000,
      secret: "test-secret",
    });

    toThrowErrorCode(() =>
      verifyPreviewIntent({
        token: intent.token,
        settings: { ...sweepSettings(), nativeGasFundingChainIds: [8453] },
        nowUnixSeconds: 1_100,
        secret: "test-secret",
      }),
    "PREVIEW_INTENT_INVALID");
  });

  it("binds native sweep percent into the preview intent", () => {
    const intent = createPreviewIntent({
      settings: { ...sweepSettings(), nativeSweepPercent: "100" },
      nowUnixSeconds: 1_000,
      secret: "test-secret",
    });

    toThrowErrorCode(() =>
      verifyPreviewIntent({
        token: intent.token,
        settings: { ...sweepSettings(), nativeSweepPercent: "50" },
        nowUnixSeconds: 1_100,
        secret: "test-secret",
      }),
    "PREVIEW_INTENT_INVALID");
  });

  it("binds slippage percent into the preview intent", () => {
    const intent = createPreviewIntent({
      settings: { ...sweepSettings(), slippagePercent: "0.5" },
      nowUnixSeconds: 1_000,
      secret: "test-secret",
    });

    toThrowErrorCode(() =>
      verifyPreviewIntent({
        token: intent.token,
        settings: { ...sweepSettings(), slippagePercent: "0.75" },
        nowUnixSeconds: 1_100,
        secret: "test-secret",
      }),
    "PREVIEW_INTENT_INVALID");
  });

  it("binds max slippage percent into the preview intent", () => {
    const intent = createPreviewIntent({
      settings: { ...sweepSettings(), maxSlippagePercent: "5" },
      nowUnixSeconds: 1_000,
      secret: "test-secret",
    });

    toThrowErrorCode(() =>
      verifyPreviewIntent({
        token: intent.token,
        settings: { ...sweepSettings(), maxSlippagePercent: "4" },
        nowUnixSeconds: 1_100,
        secret: "test-secret",
      }),
    "PREVIEW_INTENT_INVALID");
  });

  it("uses the safe product max slippage default when the setting is omitted", () => {
    const intent = createPreviewIntent({
      settings: { ...sweepSettings(), slippagePercent: "0.5" },
      nowUnixSeconds: 1_000,
      secret: "test-secret",
    });

    expect(() =>
      verifyPreviewIntent({
        token: intent.token,
        settings: { ...sweepSettings(), slippagePercent: "0.5", maxSlippagePercent: "0.5" },
        nowUnixSeconds: 1_100,
        secret: "test-secret",
      }),
    ).not.toThrow();
  });

  it("binds the minimum dust USD threshold into the preview intent", () => {
    const token = createPreviewIntent({
      settings: { ...sweepSettings(), minDustUsdPerToken: "0.05" },
      tokenRegistryHash: "a".repeat(64),
      secret: "secret",
      nowUnixSeconds: 1,
    });

    expect(() =>
      verifyPreviewIntent({
        token: token.token,
        settings: { ...sweepSettings(), minDustUsdPerToken: "0.06" },
        tokenRegistryHash: "a".repeat(64),
        secret: "secret",
        nowUnixSeconds: 2,
      }),
    ).toThrow(expect.objectContaining({ code: "PREVIEW_INTENT_INVALID" }));
  });

  it("binds token filters into the preview intent", () => {
    const intent = createPreviewIntent({
      settings: sweepSettings(),
      nowUnixSeconds: 1_000,
      secret: "test-secret",
    });

    toThrowErrorCode(() =>
      verifyPreviewIntent({
        token: intent.token,
        settings: {
          ...sweepSettings(),
          ignoreTokens: [
            {
              chainId: 59144,
              token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
            },
          ],
        },
        nowUnixSeconds: 1_100,
        secret: "test-secret",
      }),
    "PREVIEW_INTENT_INVALID");
  });

  it("rejects a token replayed after the token registry hash changes", () => {
    const intent = createPreviewIntent({
      settings: sweepSettings(),
      tokenRegistryHash: "a".repeat(64),
      nowUnixSeconds: 1_000,
      secret: "test-secret",
    });

    expect(verifyPreviewIntent({
      token: intent.token,
      settings: sweepSettings(),
      tokenRegistryHash: "a".repeat(64),
      nowUnixSeconds: 1_100,
      secret: "test-secret",
    })).toMatchObject({
      tokenRegistryHash: "a".repeat(64),
    });

    toThrowErrorCode(() =>
      verifyPreviewIntent({
        token: intent.token,
        settings: sweepSettings(),
        tokenRegistryHash: "b".repeat(64),
        nowUnixSeconds: 1_100,
        secret: "test-secret",
      }),
    "PREVIEW_INTENT_INVALID");
  });

  it("rejects a token from a different server instance when server binding is required", () => {
    const intent = createPreviewIntent({
      settings: sweepSettings(),
      nowUnixSeconds: 1_000,
      secret: "test-secret",
      serverInstanceId: "11111111-1111-4111-8111-111111111111",
    });

    expect(verifyPreviewIntent({
      token: intent.token,
      settings: sweepSettings(),
      nowUnixSeconds: 1_100,
      secret: "test-secret",
      serverInstanceId: "11111111-1111-4111-8111-111111111111",
      requireServerInstanceId: true,
    })).toMatchObject({
      serverInstanceId: "11111111-1111-4111-8111-111111111111",
    });

    toThrowErrorCode(() =>
      verifyPreviewIntent({
        token: intent.token,
        settings: sweepSettings(),
        nowUnixSeconds: 1_100,
        secret: "test-secret",
        serverInstanceId: "22222222-2222-4222-8222-222222222222",
        requireServerInstanceId: true,
      }),
    "PREVIEW_INTENT_INVALID");
  });

  it("rejects legacy preview tokens without a server instance when server binding is required", () => {
    const intent = createPreviewIntent({
      settings: sweepSettings(),
      nowUnixSeconds: 1_000,
      secret: "test-secret",
    });

    toThrowErrorCode(() =>
      verifyPreviewIntent({
        token: intent.token,
        settings: sweepSettings(),
        nowUnixSeconds: 1_100,
        secret: "test-secret",
        serverInstanceId: "11111111-1111-4111-8111-111111111111",
        requireServerInstanceId: true,
      }),
    "PREVIEW_INTENT_INVALID");
  });

  it("rejects expired tokens", () => {
    const intent = createPreviewIntent({
      settings: sweepSettings(),
      nowUnixSeconds: 1_000,
      secret: "test-secret",
      ttlSeconds: 10,
    });

    toThrowErrorCode(() =>
      verifyPreviewIntent({
        token: intent.token,
        settings: sweepSettings(),
        nowUnixSeconds: 1_010,
        secret: "test-secret",
      }),
    "PREVIEW_INTENT_EXPIRED");
  });

  it("rejects invalid or unbounded preview intent TTL values", () => {
    for (const ttlSeconds of [0, 3_601, 1.5]) {
      toThrowErrorCode(() => createPreviewIntent({
        settings: sweepSettings(),
        nowUnixSeconds: 1_000,
        secret: "test-secret",
        ttlSeconds,
      }), "PREVIEW_INTENT_INVALID");
    }
  });

  it("rejects a signed token when the current clock moved before its issuance", () => {
    const intent = createPreviewIntent({
      settings: sweepSettings(),
      nowUnixSeconds: 1_000,
      secret: "test-secret",
    });

    toThrowErrorCode(() => verifyPreviewIntent({
      token: intent.token,
      settings: sweepSettings(),
      nowUnixSeconds: 900,
      secret: "test-secret",
    }), "PREVIEW_INTENT_INVALID");
  });

  it("rejects tampered tokens", () => {
    const intent = createPreviewIntent({
      settings: sweepSettings(),
      nowUnixSeconds: 1_000,
      secret: "test-secret",
    });

    toThrowErrorCode(() =>
      verifyPreviewIntent({
        token: `${intent.token.slice(0, -2)}xx`,
        settings: sweepSettings(),
        nowUnixSeconds: 1_100,
        secret: "test-secret",
      }),
    "PREVIEW_INTENT_INVALID");
  });
});

function toThrowErrorCode(received: () => unknown, expectedCode: string): void {
  try {
    received();
  } catch (error) {
    expect(error).toBeInstanceOf(SweepDustError);
    expect((error as SweepDustError).code).toBe(expectedCode);
    return;
  }
  throw new Error(`expected function to throw SweepDustError code ${expectedCode}`);
}

function previewWithStep(options: {
  quoteId: string;
  raw: string;
  requestId: string;
  expectedBuyAmountRaw: string;
}): SweepPreview {
  return {
    userAccount: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
    destination: { chainId: 59144, symbol: "ETH" },
    policyScope: {
      sweepMode: "single-destination",
      sourceChainIds: [59144],
      nativeGasFundingChainIds: [59144],
      destinationChainId: 59144,
      destinationSymbol: "ETH",
      executableProvider: "metamask-agent-wallet",
      quoteStrategy: [],
      allowedTokens: [
        {
          chainId: 59144,
          token: "0x1789e0043623282d5dcc7f213d703c6d8bafbb04",
          symbol: "LINEA",
          maxUsdValue: "1",
        },
      ],
    },
    guardModePolicy: {
      recommendedOutflowLimitUsd: "23",
      tokenRecipientAllowlistAddress: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
      policyTtlSeconds: 3_600,
      validUntilUnixSeconds: 4_600,
      executableProvider: "metamask-agent-wallet",
      executionProvider: "metamask-agent-wallet",
      serviceFee: { enabled: false, bps: "0", recipient: null, capUsd: "0" },
      message: "Set Guard Mode policy.",
    },
    totals: {
      grossUsd: "1",
      estimatedFeesUsd: "0.01",
      feeBreakdown: aggregateFeeBreakdown("0.01"),
      expectedNetUsd: "0.99",
      expectedCleanupCostUsd: "0",
      expectedDestinationAmountRaw: options.expectedBuyAmountRaw,
      minDestinationAmountRaw: "99",
    },
    steps: [
      {
        admission: "AUTO_ELIGIBLE",
        type: "swap",
        chainId: 59144,
        sellSymbol: "LINEA",
        sellAmountHuman: "1",
        estimatedUsdValue: "1",
        buySymbol: "ETH",
        expectedBuyAmountRaw: options.expectedBuyAmountRaw,
        minBuyAmountRaw: "99",
        estimatedFeesUsd: "0.01",
        requiresApproval: true,
        quoteId: options.quoteId,
        provider: "metamask-agent-wallet",
        raw: options.raw,
      },
    ],
    skipped: [],
  };
}

function sweepSettings(): SweepPipelineSettings {
  return {
    sweepMode: "single-destination",
    sourceChainIds: [59144, 42161],
    destinationChainId: 59144,
    destinationSymbol: "ETH",
    minDustUsdPerToken: "0",
    maxDustUsdPerToken: "5",
    minNetProfitUsd: "0",
    maxTotalSweepUsd: "20",
    maxGasAndFeesUsd: "3",
  };
}

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

function decimalMutation(random: () => number): string {
  return `${100 + Math.floor(random() * 900)}.${Math.floor(random() * 1_000).toString().padStart(3, "0")}`;
}
