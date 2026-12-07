import { describe, expect, it, vi } from "vitest";

import * as executionAuthorityModule from "../src/agentWallet/executionAuthority.js";
import {
  assertSkillSweepDustConsentMatchesBinding as assertSkillSweepDustConsentMatchesBindingWithCleanupCost,
  buildSkillInventoryParitySummary,
  buildSkillSweepDustExecuteSubmission,
  buildSkillSweepDustPreviewResult,
  readSkillSweepDustConsent,
  resolveSkillExecutionAuthority,
} from "../src/skills/sweepDustSkill.js";
import type { SkillSweepDustConsentBinding } from "../src/skills/sweepDustSkill.js";
import type { PreviewIntent } from "../src/security/previewIntent.js";
import type { SweepPipelineResult, SweepPipelineSettings } from "../src/service/sweepPipeline.js";

const settings: SweepPipelineSettings = {
  sweepMode: "single-destination",
  sourceChainIds: [59144, 8453],
  destinationChainId: 10,
  destinationToken: "native",
  destinationSymbol: "ETH",
  minDustUsdPerToken: "0.01",
  maxDustUsdPerToken: "4",
  minNetProfitUsd: "0",
  maxTotalSweepUsd: "12",
  maxGasAndFeesUsd: "3",
  nativeGasReserveUsd: "0.75",
  slippagePercent: "0.4",
  maxSlippagePercent: "0.8",
  riskMode: "include-unknown",
};

const assertSkillSweepDustConsentMatchesBinding = (
  input: Omit<SkillSweepDustConsentBinding, "cleanupCostUsd"> & { cleanupCostUsd?: string },
): void => {
  assertSkillSweepDustConsentMatchesBindingWithCleanupCost({
    ...input,
    cleanupCostUsd: input.cleanupCostUsd ?? "0",
  });
};

const previewIntent: PreviewIntent = {
  token: "preview-token",
  settingsHash: "settings-hash",
  previewHash: "a".repeat(64),
  tokenRegistryHash: "b".repeat(64),
  expiresAtUnixSeconds: 1_900,
};

describe("Sweep Dust Skill orchestration", () => {
  it("rejects Skill preview and execute summaries without an explicit sweep mode", () => {
    const { sweepMode: _sweepMode, ...settingsWithoutMode } = settings;

    expect(() => buildSkillSweepDustPreviewResult({
      result: sweepResult(),
      settings: settingsWithoutMode,
      previewIntent,
    })).toThrow(/Skill sweepMode is required/);

    expect(() => buildSkillSweepDustExecuteSubmission({
      settings: settingsWithoutMode,
      job: { sweepId: "sweep_123", status: "queued" },
    })).toThrow(/Skill sweepMode is required/);

    expect(() => assertSkillSweepDustConsentMatchesBinding({
      consent: {
        action: "SWEEP_DUST",
        executionBoundary: "metamask-agent-wallet",
        executionProvider: "metamask-agent-wallet",
        sourceChainIds: [59144, 8453],
        sweepMode: "single-destination",
        destinationChainId: 10,
        destinationToken: "native",
        destinationSymbol: "ETH",
        maxTotalSweepUsd: "12",
        maxDustUsdPerToken: "4",
        maxFeePerOperationUsd: "3",
        maxSlippagePercent: "0.8",
        quoteStrategy: [],
        nativeGasReserveUsd: "0.75",
        adaptiveMode: "include-unknown",
        cleanupCostUsd: "0",
        requiredConsent: "EXECUTE_REAL_SWAPS",
      },
      settings: settingsWithoutMode,
      tokenRegistryHash: "b".repeat(64),
      previewHash: "a".repeat(64),
    })).toThrow(/Skill sweepMode is required/);
  });

  it("builds a compact preview summary and exact consent binding", () => {
    const response = buildSkillSweepDustPreviewResult({
      result: sweepResult(),
      settings,
      previewIntent,

    });

    expect(response).toMatchObject({
      skill: {
        name: "sweep-dust",
        version: "0.1.0",
        executionBoundary: "metamask-agent-wallet",
        executionMode: "quote-only",
        reviewedCliVersion: "8.0.0",
        flow: ["inventory_scan", "preview", "bounded_consent", "chain_by_chain_execution"],
      },
      summary: {
        destinationChainId: 10,
        destinationToken: "native",
        destinationSymbol: "ETH",
        sourceChainIds: [59144, 8453],
        sourceAddressFingerprint: "0x0000…0001",
        totalDustUsd: "3.25",
        estimatedFeesUsd: "0.40",
        feeBreakdown: {
          reportingMode: "agent_wallet_aggregate_only",
          aggregateRouteFeesUsd: "0.40",
          sweepDustServiceFeeUsd: "0",
          metamaskServiceFeeUsd: null,
          networkAndBridgeFeesUsd: null,
        },
        serviceFeeStatus: {
          enabled: false,
          sweepDustServiceFeeUsd: "0",
        },
        expectedNetUsd: "2.85",
        cleanupCostUsd: "0",
        executableStepCount: 0,
        operationCount: 0,
        quotePlanReady: false,
        executionAuthorityVerified: false,
        submissionReady: false,
        executionReady: false,
        blockedCount: 3,
        skippedCount: 3,
        skippedGroups: 3,
        skippedByCategory: {
          danger: 2,
          noLiquidity: 1,
        },
        fees: {
          estimatedTotalUsd: "0.40",
          maxAllowedPerOperationUsd: "3",
          sweepDustServiceFeeUsd: "0",
          metamaskServiceFeeUsd: null,
          networkAndBridgeFeesUsd: null,
        },
        expectedResult: "No swaps will be submitted from this Preview.",
        recommendedAction: "No executable routes are available because safety, liquidity, or exact-balance evidence is missing. Leave these assets untouched until fresh evidence changes.",
        scanCoverage: {
          requestedChainIds: [59144, 8453],
          completedChainIds: [59144, 8453],
          failedChainIds: [],
          uncoveredChainIds: [],
          complete: true,
        },
        topSkipReasons: [
          { diagnosticCode: "risk_not_executable", count: 2 },
          { diagnosticCode: "liquidity_evidence_unavailable", count: 1 },
        ],
        blockedReasonGroups: {
          unsafeGoPlus: 2,
          noLiquidityEvidence: 1,
          rawBalanceUnavailable: 0,
          noQuote: 0,
          policyOrCaps: 0,
          gasReserveProtected: 0,
          notProfitable: 0,
          execution: 0,
          unsupported: 0,
        },
        caps: {
          selectedPreviewValueUsd: "3.25",
          maxDustUsdPerToken: "4",
          maxFeePerOperationUsd: "3",
        },
        maxSlippagePercent: "0.8",
        quoteStrategy: [],
        nativeGasReserveUsd: "0.75",
      },
      consent: {
        action: "SWEEP_DUST",
        executionBoundary: "metamask-agent-wallet",
        executionProvider: "metamask-agent-wallet",
        sourceChainIds: [59144, 8453],
        destinationChainId: 10,
        destinationToken: "native",
        destinationSymbol: "ETH",
        maxDustUsdPerToken: "4",
        maxFeePerOperationUsd: "3",
        maxSlippagePercent: "0.8",
        quoteStrategy: [],
        nativeGasReserveUsd: "0.75",
        adaptiveMode: "include-unknown",
        cleanupCostUsd: "0",
        requiredConsent: "EXECUTE_REAL_SWAPS",
      },
      previewIntent: {
        expiresAtUnixSeconds: 1_900,
        binding: "local-encrypted-preview-session",
      },
    });
    expect(response.advanced).toMatchObject({
      redacted: true,
      executionGroups: expect.any(Array),
      blockedReasonExplanations: expect.arrayContaining([
        expect.objectContaining({ group: "unsafeGoPlus", count: 2 }),
        expect.objectContaining({ group: "noLiquidityEvidence", count: 1 }),
      ]),
    });
    expect(response).not.toHaveProperty("executionGroups");
    expect((response["consent"] as Record<string, unknown>)).toHaveProperty("maxTotalSweepUsd", "12");
    expect((response["consent"] as Record<string, unknown>)).not.toHaveProperty("serviceFee");
    expect((response["summary"] as Record<string, unknown>)).not.toHaveProperty("slippagePercent");
    expect((response["consent"] as Record<string, unknown>)).not.toHaveProperty("slippagePercent");
    expect((response["summary"] as Record<string, unknown>)).not.toHaveProperty("assetPreview");
    expect((response["summary"] as Record<string, unknown>)).not.toHaveProperty("blockedDiagnosticDetails");
    expect((response["summary"] as Record<string, unknown>)).not.toHaveProperty("blockedReasonExplanations");
    expect((response["summary"] as Record<string, unknown>)).not.toHaveProperty("previewHash");
    expect((response["summary"] as Record<string, unknown>)).not.toHaveProperty("tokenRegistryHash");
    expect(JSON.stringify(response["summary"])).not.toContain("preview-token");
    expect(JSON.stringify(response["summary"])).not.toContain("quote-secret");
    expect(JSON.stringify(response)).not.toContain("0x0000000000000000000000000000000000000001");
    expect(JSON.stringify(response["summary"])).not.toContain("quoteId");
    expect(JSON.stringify(response["summary"])).not.toContain("calldata");
    expect((response["consent"] as Record<string, unknown>)).not.toHaveProperty("previewHash");
    expect((response["consent"] as Record<string, unknown>)).not.toHaveProperty("tokenRegistryHash");
  });

  it("shows every operation and blocked asset in a 50+ token Skill Preview without private identifiers", () => {
    const base = sweepResult();
    const selectedSteps = Array.from({ length: 30 }, (_, index) => ({
      type: "swap",
      chainId: 8453,
      sourceChainId: 8453,
      destinationChainId: 10,
      sellSymbol: `TOK${index}`,
      sellAmountHuman: `1.${index.toString().padStart(2, "0")}`,
      estimatedUsdValue: "0.10",
      buySymbol: "ETH",
      expectedBuyAmountRaw: `${1_000 + index}`,
      minBuyAmountRaw: `${900 + index}`,
      estimatedFeesUsd: "0.01",
      provider: "metamask-agent-wallet",
      slippagePercent: `0.${index.toString().padStart(2, "0")}`,
      quoteId: `quote-secret-${index}`,
      raw: { calldata: `0xraw${index}`, token: `0x${index.toString(16).padStart(40, "0")}` },
    }));
    const blocked = Array.from({ length: 30 }, (_, index) => ({
      chainId: 8453,
      token: `0x${(index + 100).toString(16).padStart(40, "0")}`,
      symbol: `BAD${index}`,
      code: "no_quote",
      reason: "Raw provider diagnostics must not be shown",
      diagnosticCode: "no_quote_agent_wallet_cannot_sell",
    }));

    const response = buildSkillSweepDustPreviewResult({
      result: {
        ...base,
        preview: {
          ...base.preview,
          totals: {
            ...base.preview.totals,
            grossUsd: "6.00",
            estimatedFeesUsd: "0.30",
            expectedNetUsd: "5.70",
          },
          steps: selectedSteps,
          skipped: blocked,
        },
      } as unknown as SweepPipelineResult,
      settings,
      previewIntent,
    });

    expect(response.summary).toMatchObject({
      executableStepCount: 30,
      operationCount: 30,
      blockedCount: 30,
      skippedCount: 30,
      skippedGroups: 30,
      fees: {
        estimatedTotalUsd: "0.30",
        maxAllowedPerOperationUsd: "3",
        sweepDustServiceFeeUsd: "0",
        metamaskServiceFeeUsd: null,
        networkAndBridgeFeesUsd: null,
      },
      quotePlanReady: true,
      executionAuthorityVerified: false,
      submissionReady: false,
      expectedResult: "A complete quoted plan is available for review, but no swaps can be submitted from this quote-only build.",
    });
    expect(response.summary).not.toHaveProperty("assetPreview");
    const assetPreview = (response.advanced as Record<string, unknown>)["assetPreview"] as Record<string, unknown>;
    expect(assetPreview).toMatchObject({
      selectedAssetCount: 30,
      blockedAssetCount: 30,
      selectedAssetOmittedCount: 0,
      blockedAssetOmittedCount: 0,
      truncated: false,
      redacted: true,
    });
    const visibleOperations = assetPreview["selectedAssets"] as Array<Record<string, unknown>>;
    const visibleBlockedAssets = assetPreview["blockedAssets"] as Array<Record<string, unknown>>;
    expect(visibleOperations).toHaveLength(30);
    expect(visibleBlockedAssets).toHaveLength(30);
    expect(visibleOperations[29]).toMatchObject({
      route: "swap",
      sourceChainId: 8453,
      destinationChainId: 10,
      sellSymbol: "TOK29",
      sellAmountHuman: "1.29",
      buySymbol: "ETH",
      expectedReceiveAmountRaw: "1029",
      minimumReceiveAmountRaw: "929",
      provider: "metamask-agent-wallet",
      slippagePercent: "0.29",
      estimatedFeeUsd: "0.01",
      admission: "AUTO_ELIGIBLE",
    });
    expect(visibleBlockedAssets[29]).toMatchObject({
      chainId: 8453,
      reasonCode: "no_quote_agent_wallet_cannot_sell",
      reason: "MetaMask Agent Wallet reports this asset cannot be sold right now.",
      admission: "TECHNICALLY_UNAVAILABLE",
    });
    expect(visibleBlockedAssets[29]).not.toHaveProperty("symbol");
    const serialized = JSON.stringify(response);
    expect(serialized).not.toContain("quote-secret");
    expect(serialized).not.toContain("quoteId");
    expect(serialized).not.toContain("0xraw");
    expect(serialized).not.toContain("calldata");
    expect(serialized).not.toContain("Raw provider diagnostics");
    expect(serialized).not.toContain("0x0000000000000000000000000000000000000064");
    expect(serialized).not.toContain("a".repeat(64));
    expect(serialized).not.toContain("b".repeat(64));
    expect(JSON.stringify(response.summary)).not.toContain("preview-token");
    expect(JSON.stringify(response.advanced)).not.toContain("preview-token");
    expect(JSON.stringify(response.consent)).not.toContain("preview-token");
  });

  it("blocks Skill execution readiness when source-chain inventory coverage is incomplete", () => {
    const base = sweepResult();
    const response = buildSkillSweepDustPreviewResult({
      result: {
        ...base,
        preview: {
          ...base.preview,
          steps: [{}],
          scanCoverage: {
            requestedChainIds: [59144, 8453],
            completedChainIds: [59144],
            failedChainIds: [],
            uncoveredChainIds: [8453],
            complete: false,
          },
        },
      } as unknown as SweepPipelineResult,
      settings,
      previewIntent,
    });

    expect(response.summary).toMatchObject({
      executableStepCount: 1,
      executionReady: false,
      recommendedAction: "Source network inventory is incomplete. No swaps can be submitted from this Preview; run a fresh Preview after every selected network is fully scanned.",
      scanCoverage: {
        complete: false,
      },
    });
  });

  it("binds the explicit cleanup loss when route fees exceed gross dust value", () => {
    const base = sweepResult();
    const result = {
      ...base,
      preview: {
        ...base.preview,
        totals: {
          ...base.preview.totals,
          grossUsd: "1",
          estimatedFeesUsd: "3",
          expectedNetUsd: "0",
        },
      },
    } as SweepPipelineResult;
    const response = buildSkillSweepDustPreviewResult({ result, settings, previewIntent });
    const summary = response.summary as Record<string, unknown>;
    const consent = response.consent as Record<string, unknown>;

    expect(summary.cleanupCostUsd).toBe("2");
    expect(summary.expectedCleanupCostUsd).toBe("2");
    expect(consent.cleanupCostUsd).toBe("2");
    expect(consent.expectedCleanupCostUsd).toBe("2");
    expect(() => assertSkillSweepDustConsentMatchesBinding({
      consent,
      settings,
      tokenRegistryHash: "b".repeat(64),
      previewHash: "a".repeat(64),
      cleanupCostUsd: "2",
    })).not.toThrow();
    expect(() => assertSkillSweepDustConsentMatchesBinding({
      consent: { ...consent, cleanupCostUsd: "1" },
      settings,
      tokenRegistryHash: "b".repeat(64),
      previewHash: "a".repeat(64),
      cleanupCostUsd: "2",
    })).toThrow(/Skill consent does not match/);
    expect(() => assertSkillSweepDustConsentMatchesBinding({
      consent: { ...consent, expectedCleanupCostUsd: "1" },
      settings,
      tokenRegistryHash: "b".repeat(64),
      previewHash: "a".repeat(64),
      cleanupCostUsd: "2",
    })).toThrow(/Skill consent does not match/);
  });

  it("includes bounded blocker details in the compact preview summary", () => {
    const base = sweepResult();
    const response = buildSkillSweepDustPreviewResult({
      result: {
        ...base,
        preview: {
          ...base.preview,
          skipped: [
            {
              chainId: 8453,
              token: "0x00000000000000000000000000000000000000dd",
              symbol: "FEE",
              code: "no_quote",
              reason: "MetaMask Agent Wallet network fee amount validation failed",
              diagnosticCode: "no_quote_agent_wallet_network_fee_amount_validation_failed",
            },
          ],
        },
      } as unknown as SweepPipelineResult,
      settings,
      previewIntent,
    });

    expect(response.summary).toMatchObject({
      blockedReasonGroups: {
        noQuote: 1,
      },
      skippedByCategory: {
        malformedQuote: 1,
      },
    });
    expect(response.advanced).toMatchObject({
      blockedDiagnosticDetails: {
        noQuote: {
          agentWalletNetworkFeeAmountValidationFailed: 1,
        },
      },
      blockedReasonExplanations: expect.arrayContaining([
        expect.objectContaining({
          group: "noQuote",
          nextAction: expect.stringContaining("another supported destination"),
        }),
      ]),
    });
    expect(JSON.stringify(response)).not.toContain("0x00000000000000000000000000000000000000dd");
    expect(JSON.stringify(response)).not.toContain("FEE");
  });

  it("keeps actionable quote failures separate in the ordinary summary", () => {
    const base = sweepResult();
    const response = buildSkillSweepDustPreviewResult({
      result: {
        ...base,
        preview: {
          ...base.preview,
          skipped: [
            {
              chainId: 8453,
              token: "0x0000000000000000000000000000000000000001",
              symbol: "A",
              code: "no_quote",
              reason: "Agent Wallet timeout",
              diagnosticCode: "no_quote_agent_wallet_timeout",
            },
            {
              chainId: 8453,
              token: "0x0000000000000000000000000000000000000002",
              symbol: "B",
              code: "no_quote",
              reason: "No supported route",
              diagnosticCode: "no_quote_route_unsupported",
            },
            {
              chainId: 8453,
              token: "0x0000000000000000000000000000000000000003",
              symbol: "C",
              code: "no_quote",
              reason: "No liquidity",
              diagnosticCode: "no_quote_liquidity_unavailable",
            },
            {
              chainId: 8453,
              token: "0x0000000000000000000000000000000000000004",
              symbol: "D",
              code: "no_quote",
              reason: "Insufficient native gas",
              diagnosticCode: "no_quote_insufficient_native_gas",
            },
            {
              chainId: 8453,
              token: "0x0000000000000000000000000000000000000005",
              symbol: "E",
              code: "no_quote",
              reason: "Token identity unavailable",
              diagnosticCode: "no_quote_agent_wallet_identity_unverified",
            },
            {
              chainId: 8453,
              token: "0x0000000000000000000000000000000000000006",
              symbol: "F",
              code: "no_quote",
              reason: "Malformed quote output",
              diagnosticCode: "no_quote_agent_wallet_output_validation_failed",
            },
            {
              chainId: 8453,
              token: "0x0000000000000000000000000000000000000007",
              symbol: "G",
              code: "policy",
              reason: "Fee exceeds the selected cap",
              diagnosticCode: "policy_fee_cap",
            },
          ],
        },
      } as unknown as SweepPipelineResult,
      settings,
      previewIntent,
    });

    expect(response.summary).toMatchObject({
      skippedByCategory: {
        noGas: 1,
        providerUnavailable: 1,
        noRoute: 1,
        noLiquidity: 1,
        unsupportedToken: 1,
        malformedQuote: 1,
        feeCap: 1,
      },
    });
    const serialized = JSON.stringify(response.summary);
    expect(serialized).not.toContain("0x0000000000000000000000000000000000000001");
    expect(serialized).not.toContain("Malformed quote output");
  });

  it("keeps Preview session handles out of the ordinary Skill preview response", () => {
    const response = buildSkillSweepDustPreviewResult({
      result: sweepResult(),
      settings,
      previewIntent,
    });

    expect(response.previewIntent).toEqual({
      expiresAtUnixSeconds: 1_900,
      binding: "local-encrypted-preview-session",
    });
    expect(JSON.stringify(response)).not.toContain("preview-token");
    expect(JSON.stringify(response)).not.toContain("settings-hash");
    expect(JSON.stringify(response)).not.toContain("a".repeat(64));
    expect(JSON.stringify(response)).not.toContain("b".repeat(64));
    expect(response.previewIntent).not.toHaveProperty("token");
    expect(response.previewIntent).not.toHaveProperty("settingsHash");
    expect(response.previewIntent).not.toHaveProperty("previewHash");
    expect(response.previewIntent).not.toHaveProperty("tokenRegistryHash");
  });

  it("keeps wallet and local runtime bindings out of ordinary Skill summary and consent", () => {
    const response = buildSkillSweepDustPreviewResult({
      result: sweepResult(),
      settings,
      previewIntent,
    });
    const summary = response.summary as Record<string, unknown>;
    const consent = response.consent as Record<string, unknown>;

    for (const container of [summary, consent]) {
      expect(container).not.toHaveProperty("userAccount");
      expect(container).not.toHaveProperty("walletAddress");
      expect(container).not.toHaveProperty("recipient");
      expect(container).not.toHaveProperty("previewHash");
      expect(container).not.toHaveProperty("tokenRegistryHash");
      expect(container).not.toHaveProperty("serviceFee");
      expect(container).not.toHaveProperty("env");
      expect(container).not.toHaveProperty("MM_HOME");
      expect(container).not.toHaveProperty("MM_CLI_PATH");
    }

    const serialized = JSON.stringify({ summary, consent });
    expect(serialized).not.toContain("0x0000000000000000000000000000000000000001");
    expect(serialized).not.toContain("preview-token");
    expect(serialized).not.toContain("settings-hash");
    expect(serialized).not.toContain("MM_HOME");
    expect(serialized).not.toContain("MM_CLI_PATH");
  });

  it("can return the public Preview session handle only for local UI transport", () => {
    const publicPreviewIntentToken = `preview_${"a".repeat(43)}`;
    const response = buildSkillSweepDustPreviewResult({
      result: sweepResult(),
      settings,
      previewIntent,
      publicPreviewIntentToken,
      includePublicPreviewIntentToken: true,
    });

    expect(response.previewIntent).toEqual({
      token: publicPreviewIntentToken,
      expiresAtUnixSeconds: 1_900,
      binding: "local-encrypted-preview-session",
    });
    expect(JSON.stringify(response)).not.toContain("settings-hash");
    expect(JSON.stringify(response)).not.toContain("a".repeat(64));
    expect(JSON.stringify(response)).not.toContain("b".repeat(64));
  });

  it("rejects invalid public Preview session handles before echoing them", () => {
    const unsafeToken = "private key hunter2";

    expect(() => buildSkillSweepDustPreviewResult({
      result: sweepResult(),
      settings,
      previewIntent,
      publicPreviewIntentToken: unsafeToken,
      includePublicPreviewIntentToken: true,
    })).toThrow(expect.objectContaining({
      code: "PREVIEW_INTENT_INVALID",
      message: "Invalid local Preview session handle",
    }));
  });

  it("recommends waiting when every blocked asset is not profitable", () => {
    const base = sweepResult();
    const response = buildSkillSweepDustPreviewResult({
      result: {
        ...base,
        preview: {
          ...base.preview,
          skipped: [
            {
              chainId: 8453,
              token: "0x00000000000000000000000000000000000000aa",
              symbol: "DUST",
              code: "policy",
              reason: "Expected net USD 0 has no positive value after estimated fees",
              diagnosticCode: "not_profitable",
            },
          ],
        },
      } as unknown as SweepPipelineResult,
      settings,
      previewIntent,
    });

    expect(response.summary).toMatchObject({
      recommendedAction: "No executable routes are worth running right now because estimated fees consume the dust value. Wait for lower fees, leave these assets untouched, or run a fresh Preview with explicit cleanup-over-profit consent.",
    });
    expect(JSON.stringify(response.summary)).not.toContain("0x00000000000000000000000000000000000000aa");
  });

  it("recommends per-chain-native first when single-destination quote coverage fails", () => {
    const base = sweepResult();
    const response = buildSkillSweepDustPreviewResult({
      result: {
        ...base,
        preview: {
          ...base.preview,
          skipped: [
            {
              chainId: 8453,
              token: "0x00000000000000000000000000000000000000aa",
              symbol: "DUST",
              code: "no_quote",
              reason: "MetaMask Agent Wallet route unsupported for destination",
              diagnosticCode: "no_quote_route_unsupported",
            },
          ],
        },
      } as unknown as SweepPipelineResult,
      settings,
      previewIntent,
    });

    expect(response.summary).toMatchObject({
      recommendedAction: "No executable route is available to this destination right now. Try a fresh per-chain native Preview first, another explicit destination, or leave these assets untouched.",
    });
    expect(JSON.stringify(response.summary)).not.toContain("0x00000000000000000000000000000000000000aa");
  });

  it("recommends another explicit destination when per-chain-native quote coverage fails", () => {
    const base = sweepResult();
    const {
      destinationChainId: _settingsDestinationChainId,
      destinationToken: _settingsDestinationToken,
      destinationSymbol: _settingsDestinationSymbol,
      ...settingsWithoutDestination
    } = settings;
    const {
      destinationChainId: _scopeDestinationChainId,
      destinationSymbol: _scopeDestinationSymbol,
      ...policyScopeWithoutDestination
    } = base.preview.policyScope;
    const response = buildSkillSweepDustPreviewResult({
      result: {
        ...base,
        preview: {
          ...base.preview,
          destination: undefined,
          policyScope: {
            ...policyScopeWithoutDestination,
            sweepMode: "per-chain-native" as const,
          },
          skipped: [
            {
              chainId: 8453,
              token: "0x00000000000000000000000000000000000000aa",
              symbol: "DUST",
              code: "no_quote",
              reason: "MetaMask Agent Wallet quote identity is unverified",
              diagnosticCode: "no_quote_agent_wallet_identity_unverified",
            },
          ],
        },
      } as unknown as SweepPipelineResult,
      settings: {
        ...settingsWithoutDestination,
        sweepMode: "per-chain-native",
      },
      previewIntent,
    });

    expect(response.summary).toMatchObject({
      recommendedAction: "No executable local native route is available right now. Try a fresh Preview later, choose one explicit destination, or leave these assets untouched.",
    });
    expect(response.summary).not.toHaveProperty("destinationChainId");
    expect(JSON.stringify(response.summary)).not.toContain("0x00000000000000000000000000000000000000aa");
  });

  it("surfaces selected and blocked assets without internal identifiers", () => {
    const base = sweepResult();
    const result = {
      ...base,
      preview: {
        ...base.preview,
        steps: [
          {
            admission: "AUTO_ELIGIBLE",
            type: "swap",
            chainId: 59144,
            sellSymbol: "LINEA",
            sellAmountHuman: "250",
            estimatedUsdValue: "0.62",
            buySymbol: "ETH",
            expectedBuyAmountRaw: "100",
            minBuyAmountRaw: "95",
            estimatedFeesUsd: "0.01",
            requiresApproval: true,
            quoteId: "quote-secret-that-must-stay-private",
            provider: "metamask-agent-wallet",
          },
          {
            admission: "AUTO_ELIGIBLE",
            type: "native_bridge",
            chainId: 8453,
            sourceChainId: 8453,
            destinationChainId: 10,
            sellSymbol: "ETH",
            sellAmountHuman: "0.001",
            estimatedUsdValue: "2.63",
            buySymbol: "ETH",
            expectedBuyAmountRaw: "200",
            minBuyAmountRaw: "190",
            estimatedFeesUsd: "0.05",
            requiresApproval: false,
            quoteId: "bridge-quote-secret-that-must-stay-private",
            provider: "metamask-agent-wallet",
          },
        ],
      },
    } as unknown as SweepPipelineResult;

    const response = buildSkillSweepDustPreviewResult({
      result,
      settings,
      previewIntent,
    });

    expect(response.summary).toMatchObject({
      expectedResult: "A complete quoted plan is available for review, but no swaps can be submitted from this quote-only build.",
      recommendedAction: "Review this complete quoted plan. Submission is disabled in the current quote-only build until an independently verified Agent Wallet execution authority is installed.",
    });
    expect(response.advanced).toMatchObject({
      assetPreview: {
        selectedAssetCount: 2,
        blockedAssetCount: 3,
        selectedAssets: expect.arrayContaining([
          expect.objectContaining({
            type: "swap",
            sourceChainId: 59144,
            sellSymbol: "LINEA",
            estimatedUsdValue: "0.62",
            buySymbol: "ETH",
            estimatedFeeUsd: "0.01",
            admission: "AUTO_ELIGIBLE",
          }),
          expect.objectContaining({
            type: "native_bridge",
            sourceChainId: 8453,
            destinationChainId: 10,
            sellSymbol: "ETH",
            buySymbol: "ETH",
            admission: "AUTO_ELIGIBLE",
          }),
        ]),
        blockedAssets: expect.arrayContaining([
          expect.objectContaining({
            chainId: 8453,
            group: "unsafeGoPlus",
            reasonCode: "risk_not_executable",
            admission: "HARD_BLOCKED",
          }),
          expect.objectContaining({
            chainId: 59144,
            group: "noLiquidityEvidence",
            reasonCode: "liquidity_evidence_unavailable",
            admission: "TECHNICALLY_UNAVAILABLE",
          }),
        ]),
        redacted: true,
      },
    });
    expect(JSON.stringify(response.summary)).not.toContain("quote-secret");
    expect(JSON.stringify(response.summary)).not.toContain("0x00000000000000000000000000000000000000aa");
    expect(JSON.stringify(response.summary)).not.toContain("SCAM");
    expect(JSON.stringify(response.advanced)).not.toContain("quote-secret");
    expect(JSON.stringify(response.advanced)).not.toContain("0x00000000000000000000000000000000000000aa");
    expect(JSON.stringify(response.advanced)).not.toContain("SCAM");
  });

  it("shows safe token identities and review-critical route details without private quote data", () => {
    const base = sweepResult();
    const response = buildSkillSweepDustPreviewResult({
      result: {
        ...base,
        preview: {
          ...base.preview,
          guardModePolicy: {
            recommendedOutflowLimitUsd: "15",
            tokenRecipientAllowlistAddress: "0x0000000000000000000000000000000000000001",
            policyTtlSeconds: 3600,
            validUntilUnixSeconds: 2_000,
            executableProvider: "metamask-agent-wallet",
            executionProvider: "metamask-agent-wallet",
            serviceFee: { enabled: false, bps: "0", recipient: null, capUsd: "0" },
            message: "private policy detail",
          },
          steps: [
            {
              admission: "AUTO_ELIGIBLE",
              type: "swap",
              chainId: 8453,
              sellToken: "0x00000000000000000000000000000000000000a1",
              tokenFingerprint: "5d0a31a8a8c44bd1",
              sellSymbol: "USDC",
              sellAmountHuman: "1.250000",
              estimatedUsdValue: "1.25",
              buySymbol: "ETH",
              expectedBuyAmountRaw: "100",
              minBuyAmountRaw: "99",
              estimatedFeesUsd: "0.02",
              requiresApproval: true,
              quoteId: "quote-private-a",
              provider: "metamask-agent-wallet",
              slippagePercent: "0.15",
              quoteSelection: {
                mode: "all-quotes",
                candidateCount: 3,
                selectedIndex: 1,
                candidateSetHash: "candidate-set-private",
                selectedRouteHash: "selected-route-private",
                appliedStrategy: ["best-return"],
              },
              gasPayment: {
                mode: "gas-included",
                gasSponsored: false,
                gasIncluded: true,
                gasIncluded7702: false,
                sourceAssetHash: "source-asset-private",
                feeUsdCoverage: "complete",
                totalSourceAmountRaw: "1250000",
                swapSourceAmountRaw: "1250000",
                serviceFeeUsd: "0",
                gaslessRelayFeeUsd: "0",
                networkFee: { amount: "0.0001", symbol: "ETH", usd: "0.02" },
              },
            },
            {
              admission: "AUTO_ELIGIBLE",
              type: "swap",
              chainId: 8453,
              sellToken: "0x00000000000000000000000000000000000000a2",
              tokenFingerprint: "f89e74c8b002ed0a",
              sellSymbol: "USDC",
              sellAmountHuman: "2.500000",
              estimatedUsdValue: "2.50",
              buySymbol: "ETH",
              expectedBuyAmountRaw: "200",
              minBuyAmountRaw: "198",
              estimatedFeesUsd: "0.03",
              requiresApproval: false,
              quoteId: "quote-private-b",
              provider: "metamask-agent-wallet",
            },
          ],
        },
      } as unknown as SweepPipelineResult,
      settings,
      previewIntent,
    });

    expect(response.summary).toMatchObject({
      maxTotalOutflowUsd: "15",
      serviceFeeStatus: { enabled: false, sweepDustServiceFeeUsd: "0" },
    });
    const assets = ((response.advanced as Record<string, unknown>).assetPreview as Record<string, unknown>)
      .selectedAssets as Array<Record<string, unknown>>;
    expect(assets).toEqual(expect.arrayContaining([
      expect.objectContaining({
        tokenFingerprint: "5d0a31a8a8c44bd1",
        sellSymbol: "USDC",
        sellAmountHuman: "1.250000",
        sourceChainId: 8453,
        provider: "metamask-agent-wallet",
        expectedReceiveAmountRaw: "100",
        minimumReceiveAmountRaw: "99",
        slippagePercent: "0.15",
        maxSlippagePercent: "0.8",
        estimatedFeeUsd: "0.02",
        requiresApproval: true,
        routeSelection: { mode: "all-quotes", candidateCount: 3, selectedIndex: 1, appliedStrategy: ["best-return"] },
        gasPayment: {
          mode: "gas-included",
          gasSponsored: false,
          gasIncluded: true,
          feeUsdCoverage: "complete",
          gaslessRelayFeeUsd: "0",
          networkFee: { amount: "0.0001", symbol: "ETH", usd: "0.02" },
        },
      }),
      expect.objectContaining({
        tokenFingerprint: "f89e74c8b002ed0a",
        sellSymbol: "USDC",
        sellAmountHuman: "2.500000",
        requiresApproval: false,
      }),
    ]));
    expect(assets).toHaveLength(2);
    expect(assets[0]!.tokenFingerprint).not.toBe(assets[1]!.tokenFingerprint);

    const serialized = JSON.stringify(response);
    for (const privateValue of [
      "0x00000000000000000000000000000000000000a1",
      "0x00000000000000000000000000000000000000a2",
      "quote-private",
      "candidate-set-private",
      "selected-route-private",
      "source-asset-private",
      "1250000",
      "private policy detail",
    ]) {
      expect(serialized).not.toContain(privateValue);
    }
  });

  it("bounds Advanced asset previews for large wallets without raw routing details", () => {
    const base = sweepResult();
    const assetCount = 512;
    const steps = Array.from({ length: assetCount }, (_, index) => ({
      admission: "AUTO_ELIGIBLE",
      type: "swap",
      chainId: index % 2 === 0 ? 59144 : 8453,
      sourceChainId: index % 2 === 0 ? 59144 : 8453,
      sellToken: `0x${(index + 1).toString(16).padStart(40, "0")}`,
      sellSymbol: `DUST${index}`,
      sellAmountRaw: `${index + 1}`,
      sellAmountHuman: `0.${index + 1}`,
      estimatedUsdValue: "0.62",
      buyToken: "native",
      buySymbol: "ETH",
      expectedBuyAmountRaw: "100",
      minBuyAmountRaw: "95",
      estimatedFeesUsd: "0.01",
      requiresApproval: true,
      quoteId: `quote-secret-${index}`,
      calldata: `0xdeadbeef${index}`,
      provider: "metamask-agent-wallet",
    }));
    const skipped = Array.from({ length: assetCount }, (_, index) => ({
      chainId: index % 2 === 0 ? 59144 : 8453,
      token: `0x${(index + 101).toString(16).padStart(40, "0")}`,
      symbol: `BLOCKED${index}`,
      code: index % 2 === 0 ? "risk" : "no_quote",
      reason: `raw diagnostic secret ${index}`,
      diagnosticCode: index % 2 === 0 ? "risk_not_executable" : "no_quote_agent_wallet_command_failed",
      diagnosticDetails: {
        rawCalldata: `0xfeed${index}`,
        quoteId: `blocked-quote-secret-${index}`,
      },
    }));
    const response = buildSkillSweepDustPreviewResult({
      result: {
        ...base,
        preview: {
          ...base.preview,
          executionGroups: [{
            id: "source-chain:59144",
            sourceChainId: 59144,
            destinationChainId: 59144,
            stepIndexes: Array.from({ length: assetCount }, (_item, index) => index),
            stepCount: assetCount,
            tokenStepCount: assetCount,
            gasTopUpStepCount: 0,
            nativeBridgeStepCount: 0,
            batchCandidateStepCount: assetCount,
            batchStatus: "ready_when_supported",
            currentExecutionMode: "sequential",
          }],
          steps,
          skipped,
        },
      } as unknown as SweepPipelineResult,
      settings,
      previewIntent,
    });
    const summary = response.summary as Record<string, unknown>;
    const advanced = response.advanced as Record<string, unknown>;
    const assetPreview = advanced["assetPreview"] as Record<string, unknown>;

    expect(summary).not.toHaveProperty("assetPreview");
    expect(assetPreview).toMatchObject({
      selectedAssetCount: assetCount,
      blockedAssetCount: assetCount,
      selectedAssetOmittedCount: 0,
      blockedAssetOmittedCount: 0,
      truncated: false,
      redacted: true,
    });
    expect(assetPreview["selectedAssets"]).toHaveLength(assetCount);
    expect(assetPreview["blockedAssets"]).toHaveLength(assetCount);
    for (const item of assetPreview["selectedAssets"] as Array<Record<string, unknown>>) {
      expect(item).not.toHaveProperty("sellToken");
      expect(item).not.toHaveProperty("buyToken");
      expect(item).not.toHaveProperty("sellAmountRaw");
      expect(item).not.toHaveProperty("expectedBuyAmountRaw");
      expect(item).not.toHaveProperty("minBuyAmountRaw");
      expect(item).not.toHaveProperty("quoteId");
      expect(item).not.toHaveProperty("calldata");
      expect(item["provider"]).toBe("metamask-agent-wallet");
    }
    for (const item of assetPreview["blockedAssets"] as Array<Record<string, unknown>>) {
      expect(item).not.toHaveProperty("token");
      expect(item).not.toHaveProperty("symbol");
      expect(item["reason"]).toEqual(expect.any(String));
      expect((item["reason"] as string).length).toBeGreaterThan(0);
      expect((item["reason"] as string).length).toBeLessThanOrEqual(160);
      expect(item).not.toHaveProperty("diagnosticDetails");
    }
    expect((advanced["executionGroups"] as Array<Record<string, unknown>>)[0]).toMatchObject({
      id: "source-chain:59144",
      stepCount: assetCount,
      stepIndexCount: assetCount,
      currentExecutionMode: "sequential",
    });
    expect((advanced["executionGroups"] as Array<Record<string, unknown>>)[0]).not.toHaveProperty("stepIndexes");

    const serialized = JSON.stringify(response);
    expect(JSON.stringify(summary).length).toBeLessThan(3_000);
    expect(JSON.stringify(assetPreview).length).toBeLessThan(384_000);
    expect(serialized.length).toBeLessThan(400_000);
    expect(serialized).not.toContain("quote-secret");
    expect(serialized).not.toContain("blocked-quote-secret");
    expect(serialized).not.toContain("deadbeef");
    expect(serialized).not.toContain("feed");
    expect(serialized).not.toContain("raw diagnostic secret");
    expect(serialized).not.toContain("0x0000000000000000000000000000000000000001");
    expect(serialized).not.toContain("0x0000000000000000000000000000000000000065");
  });

  it("returns redacted source-native fallback diagnostics in Skill preview summaries", () => {
    const result = {
      ...sweepResult(),
      plan: {
        sourceNativeFallbackDiagnostics: {
          attemptedGroupCount: 3,
          acceptedGroupCount: 1,
          rejectionCodeCounts: {
            bridge_quote_network_fee_unpriced: 1,
            local_quote_parse_failed: 1,
          },
        },
      },
    } as unknown as SweepPipelineResult;

    const response = buildSkillSweepDustPreviewResult({
      result,
      settings,
      previewIntent,
    });

    expect(response.advanced).toMatchObject({
      sourceNativeFallback: {
        attemptedGroupCount: 3,
        acceptedGroupCount: 1,
        rejectionCodeCounts: {
          bridge_quote_network_fee_unpriced: 1,
          local_quote_parse_failed: 1,
        },
        redacted: true,
      },
    });
    expect(JSON.stringify(response.summary)).not.toContain("typed gas economics drifted");
    expect(JSON.stringify(response.summary)).not.toContain("quote-secret");
  });

  it("builds per-chain-native Skill preview and consent without destination fields", () => {
    const {
      destinationChainId: _settingsDestinationChainId,
      destinationToken: _settingsDestinationToken,
      destinationSymbol: _settingsDestinationSymbol,
      ...settingsWithoutDestination
    } = settings;
    const baseResult = sweepResult();
    const {
      destinationChainId: _scopeDestinationChainId,
      destinationSymbol: _scopeDestinationSymbol,
      ...policyScopeWithoutDestination
    } = baseResult.preview.policyScope;
    const perChainResult = {
      ...baseResult,
      preview: {
        ...baseResult.preview,
        destination: undefined,
        policyScope: {
          ...policyScopeWithoutDestination,
          sweepMode: "per-chain-native" as const,
        },
      },
    } as unknown as SweepPipelineResult;
    const response = buildSkillSweepDustPreviewResult({
      result: perChainResult,
      settings: {
        ...settingsWithoutDestination,
        sweepMode: "per-chain-native",
      },
      previewIntent,
    });

    expect(response.summary).toMatchObject({
      sweepMode: "per-chain-native",
      sourceChainIds: [59144, 8453],
      maxSlippagePercent: "0.8",
      expectedResult: "No swaps will be submitted from this Preview.",
    });
    expect(response.consent).toMatchObject({
      action: "SWEEP_DUST",
      sweepMode: "per-chain-native",
      sourceChainIds: [59144, 8453],
      maxDustUsdPerToken: "4",
      maxFeePerOperationUsd: "3",
      allowUneconomicSwaps: false,
      maxSlippagePercent: "0.8",
      requiredConsent: "EXECUTE_REAL_SWAPS",
    });
    expect(response.summary).not.toHaveProperty("serviceFee");
    expect(response.consent).not.toHaveProperty("serviceFee");
    for (const container of [response.summary, response.consent]) {
      expect(container).not.toHaveProperty("destinationChainId");
      expect(container).not.toHaveProperty("destinationToken");
      expect(container).not.toHaveProperty("destinationSymbol");
      expect(container).not.toHaveProperty("slippagePercent");
    }
    expect(() => assertSkillSweepDustConsentMatchesBinding({
      consent: response.consent as Record<string, unknown>,
      settings: {
        ...settingsWithoutDestination,
        sweepMode: "per-chain-native",
      },
      tokenRegistryHash: "b".repeat(64),
      previewHash: "a".repeat(64),
    })).not.toThrow();
  });

  it("rejects legacy hash fields in ordinary Skill consent", () => {
    const response = buildSkillSweepDustPreviewResult({
      result: sweepResult(),
      settings,
      previewIntent,
    });
    const consent = response.consent as Record<string, unknown>;

    expect(consent).not.toHaveProperty("previewHash");
    expect(consent).not.toHaveProperty("tokenRegistryHash");
    expect(() => assertSkillSweepDustConsentMatchesBinding({
      consent: {
        ...consent,
        previewHash: "a".repeat(64),
        tokenRegistryHash: "b".repeat(64),
      },
      settings,
      tokenRegistryHash: "b".repeat(64),
      previewHash: "a".repeat(64),
    })).toThrow(/unbound field/);
  });

  it("does not suggest changing destination for an empty per-chain-native Preview", () => {
    const {
      destinationChainId: _settingsDestinationChainId,
      destinationToken: _settingsDestinationToken,
      destinationSymbol: _settingsDestinationSymbol,
      ...settingsWithoutDestination
    } = settings;
    const baseResult = sweepResult();
    const {
      destinationChainId: _scopeDestinationChainId,
      destinationSymbol: _scopeDestinationSymbol,
      ...policyScopeWithoutDestination
    } = baseResult.preview.policyScope;
    const response = buildSkillSweepDustPreviewResult({
      result: {
        ...baseResult,
        balances: [],
        preview: {
          ...baseResult.preview,
          destination: undefined,
          policyScope: {
            ...policyScopeWithoutDestination,
            sweepMode: "per-chain-native" as const,
          },
          totals: {
            ...baseResult.preview.totals,
            grossUsd: "0",
            estimatedFeesUsd: "0",
            expectedNetUsd: "0",
            expectedDestinationAmountRaw: "0",
            minDestinationAmountRaw: "0",
          },
          steps: [],
          skipped: [],
        },
      } as unknown as SweepPipelineResult,
      settings: {
        ...settingsWithoutDestination,
        sweepMode: "per-chain-native",
      },
      previewIntent,
    });

    expect(response.summary).toMatchObject({
      sweepMode: "per-chain-native",
      executableStepCount: 0,
      executionReady: false,
      blockedCount: 0,
      recommendedAction:
        "No dust matched this request. Run a fresh Preview after changing the source chains or dust threshold.",
    });
    expect(JSON.stringify(response.summary)).not.toContain("destination");
  });

  it("directs an empty active Agent Wallet to selection or funding without env setup", () => {
    const baseResult = sweepResult();
    const response = buildSkillSweepDustPreviewResult({
      result: {
        ...baseResult,
        balances: [],
        inventoryStats: {
          agentWalletInventoryCount: 0,
          agentWalletErc20Count: 0,
          agentWalletNativeCount: 0,
        },
        preview: {
          ...baseResult.preview,
          totals: {
            ...baseResult.preview.totals,
            grossUsd: "0",
            estimatedFeesUsd: "0",
            expectedNetUsd: "0",
            expectedDestinationAmountRaw: "0",
            minDestinationAmountRaw: "0",
          },
          steps: [],
          skipped: [],
        },
      } as SweepPipelineResult,
      settings,
      previewIntent,
    });

    expect(response.summary).toMatchObject({
      sourceAddressFingerprint: "0x0000…0001",
      executableStepCount: 0,
      blockedCount: 0,
      recommendedAction:
        "No assets were found in the active MetaMask Agent Wallet. Select another Agent Wallet or fund this one, then run Preview again.",
    });
    const serialized = JSON.stringify(response.summary);
    expect(serialized).not.toContain(".env");
    expect(serialized).not.toContain("0x0000000000000000000000000000000000000001");
  });

  it("rejects monetized per-chain-native consent until service fees are explicitly enabled", () => {
    const {
      destinationChainId: _destinationChainId,
      destinationToken: _destinationToken,
      destinationSymbol: _destinationSymbol,
      ...settingsWithoutDestination
    } = settings;
    const perChainSettings = {
      ...settingsWithoutDestination,
      sweepMode: "per-chain-native" as const,
    };
    const baseResult = sweepResult();
    const {
      destinationChainId: _scopeDestinationChainId,
      destinationSymbol: _scopeDestinationSymbol,
      ...policyScopeWithoutDestination
    } = baseResult.preview.policyScope;
    const response = buildSkillSweepDustPreviewResult({
      result: {
        ...baseResult,
        preview: {
          ...baseResult.preview,
          destination: undefined,
          policyScope: {
            ...policyScopeWithoutDestination,
            sweepMode: "per-chain-native" as const,
          },
        },
      } as unknown as SweepPipelineResult,
      settings: perChainSettings,
      previewIntent,
    });
    const validConsent = response.consent as Record<string, unknown>;

    expect(() => assertSkillSweepDustConsentMatchesBinding({
      consent: validConsent,
      settings: perChainSettings,
      tokenRegistryHash: "b".repeat(64),
      previewHash: "a".repeat(64),
    })).not.toThrow();

    expect(() => assertSkillSweepDustConsentMatchesBinding({
      consent: {
        ...validConsent,
        serviceFee: {
          enabled: true,
          bps: "62.5",
          recipient: "0x1111111111111111111111111111111111111111",
          capUsd: "1",
        },
      },
      settings: perChainSettings,
      tokenRegistryHash: "b".repeat(64),
      previewHash: "a".repeat(64),
    })).toThrow(/unbound field/);
  });

  it("builds a Skill execute submission summary for chain-by-chain background progress", () => {
    const response = buildSkillSweepDustExecuteSubmission({
      settings,
      job: {
        sweepId: "sweep_123",
        status: "queued",
        hasQuoteIds: false,
        hasPollingIds: false,
        hasTransactionHashes: false,
      },
    });

    expect(response).toEqual({
      skill: {
        name: "sweep-dust",
        version: "0.1.0",
        executionBoundary: "metamask-agent-wallet",
        executionMode: "quote-only",
        reviewedCliVersion: "8.0.0",
        flow: ["inventory_scan", "preview", "bounded_consent", "chain_by_chain_execution"],
      },
      job: {
        sweepId: "sweep_123",
        status: "queued",
        hasQuoteIds: false,
        hasPollingIds: false,
        hasTransactionHashes: false,
      },
      execution: {
        model: "chain-by-chain",
        scanConcurrency: 1,
        sweepMode: "single-destination",
        sourceChainIds: [59144, 8453],
        destinationChainId: 10,
        destinationToken: "native",
        destinationSymbol: "ETH",
        progressSurface: "job",
        completionSemantics: {
          pendingIsSuccess: false,
          pendingStatuses: ["queued", "running", "awaiting_mfa"],
          terminalStatuses: ["completed", "failed", "cancelled"],
          recoverySurface: "job-diagnostics",
        },
        nextAction: "Track the returned job; the background runner processes one source chain at a time through MetaMask Agent Wallet.",
      },
    });
  });

  it("redacts internal job bindings from Skill execute submission even when caller passes them", () => {
    const response = buildSkillSweepDustExecuteSubmission({
      settings,
      job: {
        sweepId: "sweep_123",
        mode: "execute",
        status: "awaiting_mfa",
        previewIntentHash: "a".repeat(64),
        tokenRegistryHash: "b".repeat(64),
        idempotencyKey: "button-click-secret",
        userAccount: "0x1111111111111111111111111111111111111111",
        quoteIds: ["quote-secret"],
        pollingIds: ["poll-secret"],
        transactionHashes: ["0x" + "2".repeat(64)],
        errors: ["raw provider quote-secret error"],
        rawDiagnostics: "quoteId quote-secret calldata 0xdeadbeef",
        executionFailureCategory: "agent_wallet_quote_expired",
        quoteIdCount: 1,
        pollingIdCount: 1,
        transactionHashCount: 1,
        errorCount: 1,
        hasQuoteIds: true,
        hasPollingIds: true,
        hasTransactionHashes: true,
      },
    });

    const serialized = JSON.stringify(response);

    expect(response.job).toEqual({
      sweepId: "sweep_123",
      mode: "execute",
      status: "awaiting_mfa",
      quoteIdCount: 1,
      pollingIdCount: 1,
      transactionHashCount: 1,
      errorCount: 1,
      executionFailureCategory: "agent_wallet_quote_expired",
      hasQuoteIds: true,
      hasPollingIds: true,
      hasTransactionHashes: true,
    });
    expect(serialized).not.toContain("previewIntentHash");
    expect(serialized).not.toContain("tokenRegistryHash");
    expect(serialized).not.toContain("button-click-secret");
    expect(serialized).not.toContain("0x1111111111111111111111111111111111111111");
    expect(serialized).not.toContain("quote-secret");
    expect(serialized).not.toContain("poll-secret");
    expect(serialized).not.toContain("0x" + "2".repeat(64));
    expect(serialized).not.toContain("rawDiagnostics");
    expect(serialized).not.toContain("0xdeadbeef");
  });

  it("normalizes unsafe Skill execute failure categories", () => {
    const response = buildSkillSweepDustExecuteSubmission({
      settings,
      job: {
        sweepId: "sweep_123",
        mode: "execute",
        status: "failed",
        executionFailureCategory: "raw quoteId quote-secret calldata 0xdeadbeef private key hunter2",
      },
    });
    const serialized = JSON.stringify(response);

    expect(response.job).toMatchObject({
      status: "failed",
      executionFailureCategory: "execution_failed",
    });
    expect(serialized).not.toContain("quote-secret");
    expect(serialized).not.toContain("0xdeadbeef");
    expect(serialized).not.toContain("hunter2");
    expect(serialized).not.toContain("private key");
  });

  it("rejects execution consent that no longer matches the reviewed route", () => {
    const consent = readSkillSweepDustConsent({
      consent: {
        action: "SWEEP_DUST",
        executionBoundary: "metamask-agent-wallet",
        executionProvider: "metamask-agent-wallet",
        sourceChainIds: [59144, 8453],
        destinationChainId: 42161,
        destinationToken: "native",
        destinationSymbol: "ETH",
        maxDustUsdPerToken: "4",
        maxGasAndFeesUsd: "3",
        slippagePercent: "0.4",
        maxSlippagePercent: "0.8",
        quoteStrategy: [],
        nativeGasReserveUsd: "0.75",
        adaptiveMode: "include-unknown",
        cleanupCostUsd: "0",
        requiredConsent: "EXECUTE_REAL_SWAPS",
      },
    });

    expect(() => assertSkillSweepDustConsentMatchesBinding({
      consent,
      settings,
      tokenRegistryHash: "b".repeat(64),
      previewHash: "a".repeat(64),
    })).toThrow(/Skill consent does not match/);
  });

  it("rejects stale execution consent for every bound field", () => {
    const validConsent = {
      action: "SWEEP_DUST",
      executionBoundary: "metamask-agent-wallet",
      executionProvider: "metamask-agent-wallet",
      sourceChainIds: [59144, 8453],
      sweepMode: "single-destination",
      destinationChainId: 10,
      destinationToken: "native",
      destinationSymbol: "ETH",
      maxTotalSweepUsd: "12",
      maxDustUsdPerToken: "4",
      maxFeePerOperationUsd: "3",
      maxSlippagePercent: "0.8",
      quoteStrategy: [],
      nativeGasReserveUsd: "0.75",
      adaptiveMode: "include-unknown",
      cleanupCostUsd: "0",
      requiredConsent: "EXECUTE_REAL_SWAPS",
    };

    const staleCases: Array<[string, Record<string, unknown>]> = [
      ["action", { action: "SWEEP_ALL" }],
      ["executionBoundary", { executionBoundary: "external-router" }],
      ["executionProvider", { executionProvider: "external-router" }],
      ["sourceChainIds", { sourceChainIds: [8453, 59144] }],
      ["destinationChainId", { destinationChainId: 42161 }],
      ["destinationToken", { destinationToken: "0x0000000000000000000000000000000000000000" }],
      ["destinationSymbol", { destinationSymbol: "USDC" }],
      ["maxDustUsdPerToken", { maxDustUsdPerToken: "5" }],
      ["maxGasAndFeesUsd", { maxGasAndFeesUsd: "4" }],
      ["maxFeePerOperationUsd", { maxFeePerOperationUsd: "4" }],
      ["maxSlippagePercent", { maxSlippagePercent: "0.9" }],
      ["quoteStrategy", { quoteStrategy: ["cost", "speed"] }],
      ["nativeGasReserveUsd", { nativeGasReserveUsd: "0.50" }],
      ["adaptiveMode", { adaptiveMode: "safe-only" }],
      ["cleanupCostUsd", { cleanupCostUsd: "1" }],
      ["requiredConsent", { requiredConsent: "PREVIEW_ONLY" }],
    ];

    for (const [field, override] of staleCases) {
      expect(() => assertSkillSweepDustConsentMatchesBinding({
        consent: { ...validConsent, ...override },
        settings,
        tokenRegistryHash: "b".repeat(64),
        previewHash: "a".repeat(64),
      }), field).toThrow(/Skill consent does not match/);
    }
  });

  it("accepts matching legacy first-attempt slippage in consent and rejects drift", () => {
    const legacyConsent = {
      action: "SWEEP_DUST",
      executionBoundary: "metamask-agent-wallet",
      executionProvider: "metamask-agent-wallet",
      sourceChainIds: [59144, 8453],
      sweepMode: "single-destination",
      destinationChainId: 10,
      destinationToken: "native",
      destinationSymbol: "ETH",
      maxTotalSweepUsd: "12",
      maxDustUsdPerToken: "4",
      maxFeePerOperationUsd: "3",
      allowUneconomicSwaps: false,
      slippagePercent: "0.4",
      maxSlippagePercent: "0.8",
      quoteStrategy: [],
      nativeGasReserveUsd: "0.75",
      adaptiveMode: "include-unknown",
      cleanupCostUsd: "0",
      requiredConsent: "EXECUTE_REAL_SWAPS",
    };

    expect(() => assertSkillSweepDustConsentMatchesBinding({
      consent: legacyConsent,
      settings,
      tokenRegistryHash: "b".repeat(64),
      previewHash: "a".repeat(64),
    })).not.toThrow();

    expect(() => assertSkillSweepDustConsentMatchesBinding({
      consent: { ...legacyConsent, slippagePercent: "0.5" },
      settings,
      tokenRegistryHash: "b".repeat(64),
      previewHash: "a".repeat(64),
    })).toThrow(/Skill consent does not match/);
  });

  it("requires the exact aggregate total outflow cap in Skill consent", () => {
    expect(() => assertSkillSweepDustConsentMatchesBinding({
      consent: {
        action: "SWEEP_DUST",
        executionBoundary: "metamask-agent-wallet",
        executionProvider: "metamask-agent-wallet",
        sourceChainIds: [59144, 8453],
        sweepMode: "single-destination",
        destinationChainId: 10,
        destinationToken: "native",
        destinationSymbol: "ETH",
        maxTotalSweepUsd: "12",
        maxDustUsdPerToken: "4",
        maxFeePerOperationUsd: "3",
        allowUneconomicSwaps: false,
        maxSlippagePercent: "0.8",
        quoteStrategy: [],
        nativeGasReserveUsd: "0.75",
        adaptiveMode: "include-unknown",
        cleanupCostUsd: "0",
        requiredConsent: "EXECUTE_REAL_SWAPS",
      },
      settings,
      tokenRegistryHash: "b".repeat(64),
      previewHash: "a".repeat(64),
    })).not.toThrow();

    expect(() => assertSkillSweepDustConsentMatchesBinding({
      consent: {
        action: "SWEEP_DUST",
        executionBoundary: "metamask-agent-wallet",
        executionProvider: "metamask-agent-wallet",
        sourceChainIds: [59144, 8453],
        sweepMode: "single-destination",
        destinationChainId: 10,
        destinationToken: "native",
        destinationSymbol: "ETH",
        maxTotalSweepUsd: "13",
        maxDustUsdPerToken: "4",
        maxFeePerOperationUsd: "3",
        allowUneconomicSwaps: false,
        maxSlippagePercent: "0.8",
        quoteStrategy: [],
        nativeGasReserveUsd: "0.75",
        adaptiveMode: "include-unknown",
        cleanupCostUsd: "0",
        requiredConsent: "EXECUTE_REAL_SWAPS",
      },
      settings,
      tokenRegistryHash: "b".repeat(64),
      previewHash: "a".repeat(64),
    })).toThrow(/Skill consent does not match/);
  });

  it("includes redacted inventory parity in the Skill preview when scanner stats are available", () => {
    const response = buildSkillSweepDustPreviewResult({
      result: {
        ...sweepResult(),
        inventoryStats: {
          agentWalletInventoryCount: 6,
          agentWalletErc20Count: 4,
          agentWalletNativeCount: 2,
        },
      } as SweepPipelineResult,
      settings,
      previewIntent,
    });

    expect(response).toMatchObject({
      inventoryParity: {
        agentWalletInventoryCount: 6,
        agentWalletErc20Count: 4,
        agentWalletNativeCount: 2,
        previewBalanceCount: 0,
        previewExecutableStepCount: 0,
        previewBlockedCount: 3,
        inventoryCoverageDelta: 6,
        blockedReasonGroups: {
          noLiquidityEvidence: 1,
          unsafeGoPlus: 2,
        },
        redacted: true,
      },
    });
    expect(JSON.stringify(response)).not.toContain("0x00000000000000000000000000000000000000aa");
    expect(JSON.stringify(response)).not.toContain("SCAM");
  });

  it("summarizes inventory parity without exposing token addresses or symbols", () => {
    const summary = buildSkillInventoryParitySummary({
      agentWalletInventoryCount: 7,
      agentWalletErc20Count: 5,
      agentWalletNativeCount: 2,
      result: sweepResult(),
    });

    expect(summary).toEqual({
      agentWalletInventoryCount: 7,
      agentWalletErc20Count: 5,
      agentWalletNativeCount: 2,
      previewBalanceCount: 0,
      previewExecutableStepCount: 0,
      previewBlockedCount: 3,
      inventoryCoverageDelta: 7,
      inventoryCoverageExplanation: {
        count: 7,
        explanation: "Agent Wallet inventory can include assets that are outside the current dust preview after source-chain selection, review limits, exact-amount evidence, and safety/quote gates are applied.",
        nextAction: "Use previewBlockedCount, blockedReasonGroups, and blockedDiagnosticDetails for actionable blockers; change selected chains, token threshold, fee, or slippage only through a fresh preview.",
      },
      blockedDiagnosticCounts: {
        policy_other: 1,
        risk_not_executable: 2,
      },
      skippedByCategory: {
        danger: 2,
        noLiquidity: 1,
      },
      blockedReasonGroups: {
        execution: 0,
        gasReserveProtected: 0,
        noLiquidityEvidence: 1,
        noQuote: 0,
        notProfitable: 0,
        policyOrCaps: 0,
        rawBalanceUnavailable: 0,
        unsafeGoPlus: 2,
        unsupported: 0,
      },
      blockedReasonExplanations: [
        {
          group: "unsafeGoPlus",
          count: 2,
          explanation: "Token risk checks marked these assets unsafe for execution.",
          nextAction: "Leave these assets blocked unless MetaMask or the risk provider changes the verdict in a fresh preview.",
        },
        {
          group: "noLiquidityEvidence",
          count: 1,
          explanation: "Read-only liquidity evidence is missing or unavailable for these assets.",
          nextAction: "Refresh preview after read-only liquidity metadata is available; do not make them executable from this report alone.",
        },
      ],
      redacted: true,
    });
    expect(JSON.stringify(summary)).not.toContain("0x00000000000000000000000000000000000000aa");
    expect(JSON.stringify(summary)).not.toContain("SCAM");
  });

  it("separates hard-blocked risk from technically unavailable risk evidence", () => {
    const summary = buildSkillInventoryParitySummary({
      agentWalletInventoryCount: 2,
      result: {
        ...sweepResult(),
        preview: {
          ...sweepResult().preview,
          skipped: [
            {
              chainId: 8453,
              token: "0x00000000000000000000000000000000000000aa",
              symbol: "SCAM",
              code: "risk",
              reason: "GoPlus blacklist risk",
              diagnosticCode: "risk_not_executable",
              admission: "HARD_BLOCKED",
            },
            {
              chainId: 59144,
              token: "0x00000000000000000000000000000000000000bb",
              symbol: "OLD",
              code: "risk",
              reason: "Positive execution evidence is unavailable",
              diagnosticCode: "risk_not_executable",
              admission: "TECHNICALLY_UNAVAILABLE",
            },
          ],
        },
      },
    });

    expect(summary).toMatchObject({
      blockedReasonGroups: {
        noLiquidityEvidence: 1,
        unsafeGoPlus: 1,
      },
    });
    expect(JSON.stringify(summary)).not.toContain("0x00000000000000000000000000000000000000aa");
    expect(JSON.stringify(summary)).not.toContain("OLD");
  });

  it("explains raw-balance blockers without requiring RPC knowledge", () => {
    const summary = buildSkillInventoryParitySummary({
      agentWalletInventoryCount: 1,
      result: {
        ...sweepResult(),
        preview: {
          ...sweepResult().preview,
          skipped: [
            {
              chainId: 42161,
              token: "0x00000000000000000000000000000000000000bb",
              symbol: "DUST",
              code: "policy",
              diagnosticCode: "balance_raw_unavailable",
              reason: "Token raw balance is unavailable after read-only balance resolution",
              admission: "TECHNICALLY_UNAVAILABLE",
            },
          ],
        },
      },
    });

    expect(summary.blockedReasonExplanations).toContainEqual({
      group: "rawBalanceUnavailable",
      count: 1,
      explanation: "The wallet could not prove the exact spendable amount for these assets.",
      nextAction: "Run a fresh preview; if this remains, leave those assets untouched until Agent Wallet or read-only chain data can verify the amount.",
    });
    expect(JSON.stringify(summary)).not.toContain("0x00000000000000000000000000000000000000bb");
  });

  it("summarizes bounded diagnostic details without exposing token data", () => {
    const summary = buildSkillInventoryParitySummary({
      agentWalletInventoryCount: 8,
      result: {
        mode: "quote",
        execute: false,
        balances: [],
        policy: {} as SweepPipelineResult["policy"],
        plan: {} as SweepPipelineResult["plan"],
        preview: {
          userAccount: "0x0000000000000000000000000000000000000001",
          destination: { chainId: 10, symbol: "ETH" },
          policyScope: {
            sourceChainIds: [8453],
            nativeGasFundingChainIds: [8453, 10],
            destinationChainId: 10,
            destinationSymbol: "ETH",
            executableProvider: "metamask-agent-wallet",
            allowedTokens: [],
          },
          guardModePolicy: { mode: "guard", warnings: [] },
          totals: {
            grossUsd: "0",
            estimatedFeesUsd: "0",
            expectedNetUsd: "0",
            expectedDestinationAmountRaw: "0",
            minDestinationAmountRaw: "0",
          },
          steps: [],
          skipped: [
            {
              chainId: 8453,
              token: "0x00000000000000000000000000000000000000aa",
              symbol: "RAW",
              code: "policy",
              reason: "Token raw balance is unavailable after read-only balance resolution: decimals unavailable",
              diagnosticCode: "balance_raw_unavailable",
            },
            {
              chainId: 8453,
              token: "0x00000000000000000000000000000000000000bb",
              symbol: "ZERO",
              code: "policy",
              reason: "Token raw balance resolved to zero",
              diagnosticCode: "balance_zero_raw",
            },
            {
              chainId: 8453,
              token: "0x00000000000000000000000000000000000000cc",
              symbol: "QUOTE",
              code: "no_quote",
              reason: "MetaMask Agent Wallet quote failed",
              diagnosticCode: "no_quote_agent_wallet_validation_failed",
              diagnosticDetails: {
                agentWalletQuoteParseShape: "allQuotes.object.keys.status_quoteId_calldata",
              },
            },
            {
              chainId: 8453,
              token: "0x00000000000000000000000000000000000000dd",
              symbol: "FEE",
              code: "no_quote",
              reason: "MetaMask Agent Wallet network fee amount validation failed",
              diagnosticCode: "no_quote_agent_wallet_network_fee_amount_validation_failed",
            },
          ],
        },
      } as unknown as SweepPipelineResult,
    });

    expect(summary).toMatchObject({
      blockedDiagnosticDetails: {
        rawBalanceUnavailable: {
          decimalsUnavailable: 1,
          resolvedZeroRawBalance: 1,
        },
        noQuote: {
          agentWalletValidationFailed: 1,
          agentWalletNetworkFeeAmountValidationFailed: 1,
        },
        agentWalletQuoteParseShape: {
          "allQuotes.object.keys.status_unsafe-payload-key": 1,
        },
      },
      blockedReasonExplanations: expect.arrayContaining([
        expect.objectContaining({
          group: "noQuote",
          explanation: expect.stringContaining("route or destination quote coverage"),
          nextAction: expect.stringContaining("another supported destination"),
        }),
      ]),
    });
    expect(JSON.stringify(summary)).not.toContain("0x00000000000000000000000000000000000000aa");
    expect(JSON.stringify(summary)).not.toContain("RAW");
    expect(JSON.stringify(summary)).not.toContain("QUOTE");
    expect(JSON.stringify(summary)).not.toContain("quoteId");
    expect(JSON.stringify(summary)).not.toContain("calldata");
  });

  it("explains Agent Wallet command quote blockers without raw diagnostics", () => {
    const response = buildSkillSweepDustPreviewResult({
      settings,
      previewIntent,
      result: {
        ...sweepResult(),
        preview: {
          ...sweepResult().preview,
          steps: [],
          skipped: [
            {
              chainId: 8453,
              token: "0x00000000000000000000000000000000000000ee",
              symbol: "CMD",
              code: "no_quote",
              reason: "MetaMask Agent Wallet command failed: private key hunter2",
              diagnosticCode: "no_quote_agent_wallet_command_failed",
              diagnosticDetails: {
                agentWalletQuoteCommandFailureShape: "exit.positive.public_code.ROUTER_EMPTY",
              },
            },
          ],
        },
      } as unknown as SweepPipelineResult,
    });
    const summary = response.summary as Record<string, unknown>;
    const advanced = response.advanced as Record<string, unknown>;

    expect(summary).toMatchObject({
      blockedReasonGroups: {
        noQuote: 1,
      },
    });
    expect(summary).not.toHaveProperty("blockedDiagnosticDetails");
    expect(summary).not.toHaveProperty("blockedReasonExplanations");
    expect(advanced).toMatchObject({
      blockedDiagnosticDetails: {
        noQuote: {
          agentWalletCommandFailed: 1,
        },
        agentWalletQuoteCommandFailureShape: {
          "exit.positive.public_code.ROUTER_EMPTY": 1,
        },
      },
      blockedReasonExplanations: expect.arrayContaining([
        expect.objectContaining({
          group: "noQuote",
          explanation: expect.stringContaining("could not build a quote"),
          nextAction: expect.stringContaining("fresh Preview"),
        }),
      ]),
    });
    const serialized = JSON.stringify(response);
    expect(serialized).not.toContain("0x00000000000000000000000000000000000000ee");
    expect(serialized).not.toContain("private key");
    expect(serialized).not.toContain("hunter2");
    expect(serialized).not.toContain("CMD");
  });

  it("accepts verified-installed-cli provenance in resolveSkillExecutionAuthority", () => {
    const spy = vi.spyOn(executionAuthorityModule, "agentWalletExecutionAuthority").mockReturnValue({
      verified: true,
      provenance: {
        source: "verified-installed-cli",
        packageName: "@metamask/agent-wallet",
        packageVersion: "8.0.0",
        platform: process.platform,
        architecture: process.arch,
        nodeRuntime: process.version,
        keyId: "verified-installed-cli-8.0.0",
        validFromUnixSeconds: 1,
        validUntilUnixSeconds: 2_000_000_000,
        sequence: 1,
        entryPoint: "dist/index.js",
        fileCount: 2,
        totalByteLength: 200,
        manifestSha256: "a".repeat(64),
      },
    } as never);
    try {
      const authority = resolveSkillExecutionAuthority({ SWEEP_DUST_RUNTIME_KIND: "skill-bundled" });
      expect(authority.verified).toBe(true);
      expect(authority.provenance?.source).toBe("verified-installed-cli");
    } finally {
      spy.mockRestore();
    }
  });
});

function sweepResult(): SweepPipelineResult {
  return {
    mode: "quote",
    execute: false,
    balances: [],
    policy: {} as SweepPipelineResult["policy"],
    plan: {} as SweepPipelineResult["plan"],
    preview: {
      userAccount: "0x0000000000000000000000000000000000000001",
      destination: { chainId: 10, symbol: "ETH" },
      policyScope: {
        sweepMode: "single-destination",
        sourceChainIds: [59144, 8453],
        nativeGasFundingChainIds: [59144, 8453, 10],
        destinationChainId: 10,
        destinationSymbol: "ETH",
        executableProvider: "metamask-agent-wallet",
        allowedTokens: [],
      },
      guardModePolicy: { mode: "guard", warnings: [] },
      scanCoverage: {
        requestedChainIds: [59144, 8453],
        completedChainIds: [59144, 8453],
        failedChainIds: [],
        uncoveredChainIds: [],
        complete: true,
      },
      totals: {
        grossUsd: "3.25",
        estimatedFeesUsd: "0.40",
        expectedNetUsd: "2.85",
        expectedDestinationAmountRaw: "100",
        minDestinationAmountRaw: "95",
      },
      steps: [],
      skipped: [
        {
          chainId: 8453,
          token: "0x00000000000000000000000000000000000000aa",
          symbol: "SCAM",
          code: "risk",
          reason: "GoPlus blacklist risk",
          diagnosticCode: "risk_not_executable",
        },
        {
          chainId: 8453,
          token: "0x00000000000000000000000000000000000000bb",
          symbol: "MINT",
          code: "risk",
          reason: "GoPlus owner mint risk",
          diagnosticCode: "risk_not_executable",
        },
        {
          chainId: 59144,
          token: "0x00000000000000000000000000000000000000cc",
          symbol: "UNK",
          code: "policy",
          reason: "Adaptive admission blocked: liquidity evidence is unavailable",
          diagnosticCode: "liquidity_evidence_unavailable",
        },
      ],
    },
  } as unknown as SweepPipelineResult;
}
