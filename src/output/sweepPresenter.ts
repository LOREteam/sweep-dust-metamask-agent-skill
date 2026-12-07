import type { GuardModePolicyNotice } from "../guard/guardPolicy.js";
import type {
  AdmissionVerdict,
  BalanceScanCoverage,
  HexAddress,
  NormalizedQuote,
  SkipReason,
  SweepPlan,
  SweepStep,
  SweepMode,
} from "../domain/types.js";
import { SweepDustError } from "../domain/errors.js";
import type { AgentWalletQuoteStrategy } from "../agentWallet/quoteStrategy.js";
import { skippedDiagnosticCode } from "../domain/skippedDiagnostics.js";
import { publicTokenFingerprint } from "../security/publicIdentifier.js";
import {
  buildSweepExecutionGroups,
  type SweepExecutionGroupBatchStatus,
} from "../planner/planner.js";
import {
  addDecimalStrings,
  compareDecimalStrings,
  subtractDecimalStrings,
} from "../planner/profitability.js";

export interface SweepPreviewOptions {
  includeRaw: boolean;
  guardModePolicyNotice: GuardModePolicyNotice;
}

export interface SweepPreview {
  userAccount: string;
  destination?: {
    chainId: number;
    symbol: string;
  };
  policyScope: SweepPreviewPolicyScope;
  guardModePolicy: GuardModePolicyNotice;
  totals: {
    grossUsd: string;
    estimatedFeesUsd: string;
    feeBreakdown: {
      reportingMode: "agent_wallet_components" | "agent_wallet_aggregate_only";
      aggregateRouteFeesUsd: string;
      sweepDustServiceFeeUsd: "0";
      metamaskServiceFeeUsd: string | null;
      networkAndBridgeFeesUsd: string | null;
    };
    expectedNetUsd: string;
    expectedCleanupCostUsd: string;
    /** @deprecated Compatibility alias for expectedCleanupCostUsd. */
    cleanupCostUsd?: string;
    expectedDestinationAmountRaw: string;
    minDestinationAmountRaw: string;
  };
  executionGroups?: SweepPreviewExecutionGroup[];
  steps: SweepPreviewStep[];
  skipped: SweepPreviewSkipReason[];
  scanCoverage?: BalanceScanCoverage;
}

export interface SweepPreviewExecutionGroup {
  id: string;
  sourceChainId: number;
  destinationChainId: number;
  stepIndexes: number[];
  stepCount: number;
  tokenStepCount: number;
  gasTopUpStepCount: number;
  nativeBridgeStepCount: number;
  batchCandidateStepCount: number;
  batchStatus: SweepExecutionGroupBatchStatus;
  currentExecutionMode: "sequential";
}

export interface SweepPreviewPolicyScope {
  sweepMode: NonNullable<SweepPlan["policy"]["sweepMode"]>;
  sourceChainIds: number[];
  nativeGasFundingChainIds: number[];
  destinationChainId?: number;
  destinationToken?: HexAddress | "native";
  destinationSymbol?: string;
  executableProvider: NormalizedQuote["provider"];
  quoteStrategy: AgentWalletQuoteStrategy;
  allowedTokens: SweepPreviewPolicyToken[];
}

export interface SweepPreviewPolicyToken {
  chainId: number;
  token: string;
  symbol: string;
  maxUsdValue: string;
}

export interface SweepPreviewStep {
  admission: Extract<AdmissionVerdict, "AUTO_ELIGIBLE">;
  type: SweepStep["type"];
  chainId: number;
  sourceChainId?: number;
  destinationChainId?: number;
  tokenFingerprint?: string;
  sellSymbol: string;
  sellAmountHuman: string;
  estimatedUsdValue: string;
  buySymbol: string;
  buyDecimals?: number;
  expectedBuyAmountRaw: string;
  minBuyAmountRaw: string;
  estimatedFeesUsd: string;
  slippagePercent?: string;
  requiresApproval: boolean;
  quoteId: string;
  provider: NormalizedQuote["provider"];
  quoteSelection?: NormalizedQuote["selection"];
  gasPayment?: {
    mode: NonNullable<NormalizedQuote["gasEconomics"]>["paymentMode"];
    gasSponsored: boolean;
    gasIncluded: boolean;
    gasIncluded7702: boolean;
    sourceAssetHash: string;
    feeUsdCoverage: NonNullable<NormalizedQuote["gasEconomics"]>["feeUsdCoverage"];
    totalSourceAmountRaw: string;
    swapSourceAmountRaw: string;
    serviceFeeUsd: string;
    gaslessRelayFeeUsd: string;
    networkFee?: {
      amount: string;
      symbol: string;
      usd?: string;
    };
    serviceFeeToken?: {
      chainId: number;
      symbol: string;
      amount: string;
      amountRaw: string;
      usd: string;
      assetHash: string;
    };
    feeToken?: {
      chainId: number;
      symbol: string;
      amount: string;
      amountRaw: string;
      usd: string;
      assetHash: string;
    };
  };
  routeRole?: "source_native_consolidation";
  nativeGasTopUp?: {
    currentUsdValue: string;
    reserveUsd: string;
    postExecutionReserveUsd?: string;
    dependentFeesUsd?: string;
    reserveShortfallUsd: string;
    safetyBufferBps: number;
    bufferedTopUpUsd: string;
    countsTowardTotalUsd: true;
    countsTowardFeeUsd: true;
  };
  raw?: string;
}
export interface SweepPreviewSkipReason extends SkipReason {
  diagnosticCode: ReturnType<typeof skippedDiagnosticCode>;
  admission: Exclude<AdmissionVerdict, "AUTO_ELIGIBLE">;
}

export function buildSweepPreview(
  plan: SweepPlan,
  options: SweepPreviewOptions,
): SweepPreview {
  const totals = plan.steps.reduce(
    (accumulator, step) => {
      if (step.type === "gas_top_up") {
        return {
          ...accumulator,
          estimatedFeesUsd: addDecimalStrings(accumulator.estimatedFeesUsd, step.quote.estimatedFeesUsd),
        };
      }

      return {
        grossUsd: step.type === "native_bridge" && step.routeRole === "source_native_consolidation"
          ? accumulator.grossUsd
          : addDecimalStrings(accumulator.grossUsd, stepEstimatedUsdValue(step)),
        estimatedFeesUsd: addDecimalStrings(accumulator.estimatedFeesUsd, step.quote.estimatedFeesUsd),
        expectedDestinationAmountRaw:
          step.type === "swap" && step.routeRole === "source_native_consolidation"
            ? accumulator.expectedDestinationAmountRaw
            : accumulator.expectedDestinationAmountRaw + step.quote.valueRaw,
        minDestinationAmountRaw:
          step.type === "swap" && step.routeRole === "source_native_consolidation"
            ? accumulator.minDestinationAmountRaw
            : accumulator.minDestinationAmountRaw + step.quote.minBuyAmountRaw,
      };
    },
    {
      grossUsd: "0",
      estimatedFeesUsd: "0",
      expectedDestinationAmountRaw: 0n,
      minDestinationAmountRaw: 0n,
    },
  );

  return {
    userAccount: plan.policy.userAccount,
    ...(plan.policy.sweepMode === "per-chain-native" ? {} : {
      destination: {
        chainId: plan.policy.destinationChainId,
        symbol: plan.policy.destinationSymbol,
      },
    }),
    policyScope: previewPolicyScope(plan),
    guardModePolicy: options.guardModePolicyNotice,
    totals: {
      grossUsd: totals.grossUsd,
      estimatedFeesUsd: totals.estimatedFeesUsd,
      feeBreakdown: previewFeeBreakdown(plan.steps, totals.estimatedFeesUsd),
      expectedNetUsd: plan.expectedNetProfitUsd,
      expectedCleanupCostUsd: compareDecimalStrings(totals.estimatedFeesUsd, totals.grossUsd) > 0
        ? subtractDecimalStrings(totals.estimatedFeesUsd, totals.grossUsd)
        : "0",
      cleanupCostUsd: compareDecimalStrings(totals.estimatedFeesUsd, totals.grossUsd) > 0
        ? subtractDecimalStrings(totals.estimatedFeesUsd, totals.grossUsd)
        : "0",
      expectedDestinationAmountRaw: totals.expectedDestinationAmountRaw.toString(),
      minDestinationAmountRaw: totals.minDestinationAmountRaw.toString(),
    },
    executionGroups: buildSweepExecutionGroups(plan),
    steps: plan.steps.map((step) => previewStep(step, options.includeRaw)),
    skipped: plan.skipped.map(previewSkipReason),
  };
}

function previewFeeBreakdown(
  steps: readonly SweepStep[],
  aggregateRouteFeesUsd: string,
): SweepPreview["totals"]["feeBreakdown"] {
  if (steps.length === 0) {
    return aggregateOnlyFeeBreakdown(aggregateRouteFeesUsd);
  }
  let metamaskServiceFeeUsd = "0";
  for (const step of steps) {
    const gas = step.quote.gasEconomics;
    if (
      !gas
      || gas.feeUsdCoverage !== "complete"
      || compareDecimalStrings(step.quote.estimatedFeesUsd, gas.serviceFeeUsd) < 0
    ) {
      return aggregateOnlyFeeBreakdown(aggregateRouteFeesUsd);
    }
    metamaskServiceFeeUsd = addDecimalStrings(metamaskServiceFeeUsd, gas.serviceFeeUsd);
  }
  if (compareDecimalStrings(aggregateRouteFeesUsd, metamaskServiceFeeUsd) < 0) {
    return aggregateOnlyFeeBreakdown(aggregateRouteFeesUsd);
  }
  return {
    reportingMode: "agent_wallet_components",
    aggregateRouteFeesUsd,
    sweepDustServiceFeeUsd: "0",
    metamaskServiceFeeUsd,
    networkAndBridgeFeesUsd: subtractDecimalStrings(
      aggregateRouteFeesUsd,
      metamaskServiceFeeUsd,
    ),
  };
}

function aggregateOnlyFeeBreakdown(
  aggregateRouteFeesUsd: string,
): SweepPreview["totals"]["feeBreakdown"] {
  return {
    reportingMode: "agent_wallet_aggregate_only",
    aggregateRouteFeesUsd,
    sweepDustServiceFeeUsd: "0",
    metamaskServiceFeeUsd: null,
    networkAndBridgeFeesUsd: null,
  };
}

function previewPolicyScope(plan: SweepPlan): SweepPreviewPolicyScope {
  const sweepMode = explicitPlanSweepMode(plan);
  const nativeGasFundingChainIds = Array.isArray(plan.policy.nativeGasFundingChainIds)
    ? plan.policy.nativeGasFundingChainIds
    : sweepMode === "per-chain-native"
      ? [...plan.policy.sourceChainIds]
      : [explicitPlanDestinationChainId(plan), ...plan.policy.sourceChainIds];
  const destinationFields = plan.policy.sweepMode === "per-chain-native" ? {} : {
    destinationChainId: explicitPlanDestinationChainId(plan),
    destinationToken: plan.policy.destinationAsset,
    destinationSymbol: explicitPlanDestinationSymbol(plan),
  };

  return {
    sweepMode,
    sourceChainIds: [...plan.policy.sourceChainIds],
    nativeGasFundingChainIds: Array.from(new Set(nativeGasFundingChainIds)),
    ...destinationFields,
    executableProvider: "metamask-agent-wallet",
    quoteStrategy: [...(plan.policy.quoteStrategy ?? [])],
    allowedTokens: plan.policy.tokenPermissions.map((permission) => ({
      chainId: permission.chainId,
      token: permission.token,
      symbol: permission.symbol,
      maxUsdValue: permission.maxUsdValue,
    })),
  };
}

function explicitPlanSweepMode(plan: SweepPlan): SweepMode {
  const sweepMode = plan.policy.sweepMode;
  if (sweepMode === "single-destination" || sweepMode === "per-chain-native") {
    return sweepMode;
  }
  throw new SweepDustError("Public Preview output requires explicit sweepMode", "INVARIANT_FAILED", {
    field: "sweepMode",
  });
}

function explicitPlanDestinationChainId(plan: SweepPlan): number {
  const destinationChainId = plan.policy.destinationChainId;
  if (Number.isSafeInteger(destinationChainId) && destinationChainId !== undefined && destinationChainId > 0) {
    return destinationChainId;
  }
  throw new SweepDustError("Public Preview output requires explicit destination chain for single-destination mode", "INVARIANT_FAILED", {
    field: "destinationChainId",
  });
}

function explicitPlanDestinationSymbol(plan: SweepPlan): string {
  const destinationSymbol = plan.policy.destinationSymbol;
  if (typeof destinationSymbol === "string" && destinationSymbol.trim().length > 0) {
    return destinationSymbol;
  }
  throw new SweepDustError("Public Preview output requires explicit destination symbol for single-destination mode", "INVARIANT_FAILED", {
    field: "destinationSymbol",
  });
}

export function redactPlanRawQuotes(plan: SweepPlan, includeRaw: boolean): SweepPlan {
  if (includeRaw) {
    return plan;
  }

  return {
    ...plan,
    steps: plan.steps.map((step) => ({
      ...step,
      quote: {
        ...step.quote,
        raw: "[redacted]",
      },
    })),
  };
}

function previewStep(step: SweepStep, includeRaw: boolean): SweepPreviewStep {
  const base: SweepPreviewStep = {
    admission: "AUTO_ELIGIBLE",
    type: step.type,
    chainId: step.quote.chainId,
    ...previewRouteFields(step),
    ...(step.quote.sellToken === "native"
      ? {}
      : { tokenFingerprint: publicTokenFingerprint(step.quote.chainId, step.quote.sellToken) }),
    sellSymbol: step.quote.sellSymbol,
    sellAmountHuman: step.quote.sellAmountHuman,
    estimatedUsdValue: stepEstimatedUsdValue(step),
    buySymbol: step.quote.buySymbol,
    ...(step.quote.buyDecimals !== undefined ? { buyDecimals: step.quote.buyDecimals } : {}),
    expectedBuyAmountRaw: step.quote.valueRaw.toString(),
    minBuyAmountRaw: step.quote.minBuyAmountRaw.toString(),
    estimatedFeesUsd: step.quote.estimatedFeesUsd,
    ...(step.quote.slippagePercent === undefined ? {} : { slippagePercent: step.quote.slippagePercent }),
    requiresApproval: requiresApproval(step.quote),
    quoteId: step.quote.agentWalletQuoteId,
    provider: step.quote.provider,
    ...(step.quote.selection
      ? {
          quoteSelection: {
            ...step.quote.selection,
            appliedStrategy: [...step.quote.selection.appliedStrategy],
          },
        }
      : {}),
    ...(step.quote.gasEconomics
      ? {
          gasPayment: {
            mode: step.quote.gasEconomics.paymentMode,
            gasSponsored: step.quote.gasEconomics.gasSponsored,
            gasIncluded: step.quote.gasEconomics.gasIncluded,
            gasIncluded7702: step.quote.gasEconomics.gasIncluded7702,
            sourceAssetHash: step.quote.gasEconomics.sourceAssetHash,
            feeUsdCoverage: step.quote.gasEconomics.feeUsdCoverage,
            totalSourceAmountRaw: step.quote.gasEconomics.totalSourceAmountRaw,
            swapSourceAmountRaw: step.quote.gasEconomics.swapSourceAmountRaw,
            serviceFeeUsd: step.quote.gasEconomics.serviceFeeUsd,
            gaslessRelayFeeUsd: step.quote.gasEconomics.gaslessRelayFeeUsd,
            ...(step.quote.gasEconomics.networkFee
              ? { networkFee: { ...step.quote.gasEconomics.networkFee } }
              : {}),
            ...(step.quote.gasEconomics.serviceFeeToken
              ? {
                  serviceFeeToken: {
                    chainId: step.quote.gasEconomics.serviceFeeToken.chainId,
                    symbol: step.quote.gasEconomics.serviceFeeToken.symbol,
                    amount: step.quote.gasEconomics.serviceFeeToken.amount,
                    amountRaw: step.quote.gasEconomics.serviceFeeToken.amountRaw,
                    usd: step.quote.gasEconomics.serviceFeeToken.usd,
                    assetHash: step.quote.gasEconomics.serviceFeeToken.assetHash,
                  },
                }
              : {}),
            ...(step.quote.gasEconomics.feeToken
              ? {
                  feeToken: {
                    chainId: step.quote.gasEconomics.feeToken.chainId,
                    symbol: step.quote.gasEconomics.feeToken.symbol,
                    amount: step.quote.gasEconomics.feeToken.amount,
                    amountRaw: step.quote.gasEconomics.feeToken.amountRaw,
                    usd: step.quote.gasEconomics.feeToken.usd,
                    assetHash: step.quote.gasEconomics.feeToken.assetHash,
                  },
                }
              : {}),
          },
        }
      : {}),
    ...((step.type === "swap" || step.type === "native_bridge") && step.routeRole
      ? { routeRole: step.routeRole }
      : {}),
  };

  if (step.type === "gas_top_up" &&
    step.targetReserveUsd !== undefined &&
    step.currentNativeUsdValue !== undefined &&
    step.reserveShortfallUsd !== undefined &&
    step.safetyBufferBps !== undefined) {
    base.nativeGasTopUp = {
      currentUsdValue: step.currentNativeUsdValue,
      reserveUsd: step.targetReserveUsd,
      ...(step.postExecutionReserveUsd === undefined
        ? {}
        : { postExecutionReserveUsd: step.postExecutionReserveUsd }),
      ...(step.dependentFeesUsd === undefined ? {} : { dependentFeesUsd: step.dependentFeesUsd }),
      reserveShortfallUsd: step.reserveShortfallUsd,
      safetyBufferBps: step.safetyBufferBps,
      bufferedTopUpUsd: step.estimatedUsdValue,
      countsTowardTotalUsd: true,
      countsTowardFeeUsd: true,
    };
  }

  return includeRaw ? { ...base, raw: step.quote.raw } : base;
}

function previewSkipReason(skip: SkipReason): SweepPreviewSkipReason {
  return {
    chainId: skip.chainId,
    token: skip.token,
    symbol: skip.symbol,
    code: skip.code,
    diagnosticCode: skippedDiagnosticCode(skip),
    admission: skippedAdmission(skip),
    reason: skip.reason,
    ...(skip.diagnosticDetails && Object.keys(skip.diagnosticDetails).length > 0
      ? { diagnosticDetails: skip.diagnosticDetails }
      : {}),
  };
}

function skippedAdmission(skip: SkipReason): Exclude<AdmissionVerdict, "AUTO_ELIGIBLE"> {
  if (skip.admission === "HARD_BLOCKED" || skip.admission === "TECHNICALLY_UNAVAILABLE") {
    return skip.admission;
  }
  return skip.code === "risk" ? "HARD_BLOCKED" : "TECHNICALLY_UNAVAILABLE";
}

function previewRouteFields(step: SweepStep): Pick<SweepPreviewStep, "sourceChainId" | "destinationChainId"> {
  if (step.type === "swap") {
    return {};
  }

  return {
    sourceChainId: step.sourceChainId,
    destinationChainId: step.destinationChainId,
  };
}

function stepEstimatedUsdValue(step: SweepStep): string {
  if (step.type === "gas_top_up" || step.type === "native_bridge") {
    return step.estimatedUsdValue;
  }
  return step.balance.usdValue;
}

function requiresApproval(quote: NormalizedQuote): boolean {
  return quote.requiresApproval === true;
}
