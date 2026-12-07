import {
  agentWalletExecutionAuthority,
  agentWalletExecutionAuthorityBlocker,
  agentWalletExecutionAuthorityReasonCode,
  agentWalletExecutionAuthorityRecoveryAction,
  type AgentWalletExecutionAuthority,
} from "../agentWallet/executionAuthority.js";
import { REVIEWED_AGENT_WALLET_CLI_VERSION } from "../config/agentWalletCliContract.js";
import { SweepDustError } from "../domain/errors.js";
import { supportedChainById } from "../config/chains.js";
import { SWEEP_DUST_VERSION } from "../config/productVersion.js";
import { DEFAULT_MAX_SLIPPAGE_PERCENT } from "../config/slippage.js";
import { skippedDiagnosticCode, skippedDiagnosticCounts } from "../domain/skippedDiagnostics.js";
import type { SkipReason, SourceNativeFallbackDiagnostics } from "../domain/types.js";
import { publicSweepExecutionPreview } from "../output/executionPresenter.js";
import { publicExecutionFailureCategoryFromValue } from "../jobs/publicExecutionFailureCategory.js";
import type { SweepExecutionGroup } from "../planner/planner.js";
import { compareDecimalStrings, subtractDecimalStrings } from "../planner/profitability.js";
import { isValidPublicPreviewIntentToken } from "../security/publicPreviewIntentToken.js";
import type { PreviewIntent } from "../security/previewIntent.js";
import type { SweepPipelineResult, SweepPipelineSettings } from "../service/sweepPipeline.js";
import { skillSkipCategoryCounts } from "./skillSkipCategories.js";

export interface SkillSweepDustPreviewInput {
  result: SweepPipelineResult;
  settings: SweepPipelineSettings;
  previewIntent: PreviewIntent;
  env?: NodeJS.ProcessEnv;
  publicPreviewIntentToken?: string;
  includePublicPreviewIntentToken?: boolean;
}

export interface SkillSweepDustConsentBinding {
  consent: Record<string, unknown>;
  settings: SweepPipelineSettings;
  cleanupCostUsd: string;
  tokenRegistryHash: string;
  previewHash: string;
}

export interface SkillInventoryParitySummaryInput {
  agentWalletInventoryCount: number;
  agentWalletErc20Count?: number;
  agentWalletNativeCount?: number;
  result: SweepPipelineResult;
}
export interface SkillSweepDustExecutionSubmissionInput {
  settings: SweepPipelineSettings;
  job: Record<string, unknown>;
}

type SkillBlockedReasonGroup =
  | "unsafeGoPlus"
  | "noLiquidityEvidence"
  | "rawBalanceUnavailable"
  | "noQuote"
  | "policyOrCaps"
  | "gasReserveProtected"
  | "notProfitable"
  | "execution"
  | "unsupported";

type SkillSkippedPreview = Pick<SkipReason, "code" | "reason" | "diagnosticCode"> & {
  admission?: NonNullable<SkipReason["admission"]>;
};

export function buildSkillInventoryParitySummary(
  input: SkillInventoryParitySummaryInput,
): Record<string, unknown> {
  const blockedReasonGroups = emptyBlockedReasonGroups();
  for (const skipped of input.result.preview.skipped) {
    blockedReasonGroups[blockedReasonGroup(skipped)] += 1;
  }
  const diagnosticDetails = blockedDiagnosticDetails(input.result.preview.skipped);
  const skippedByCategory = skillSkipCategoryCounts(input.result.preview.skipped);

  return {
    agentWalletInventoryCount: input.agentWalletInventoryCount,
    ...(input.agentWalletErc20Count === undefined ? {} : { agentWalletErc20Count: input.agentWalletErc20Count }),
    ...(input.agentWalletNativeCount === undefined ? {} : { agentWalletNativeCount: input.agentWalletNativeCount }),
    previewBalanceCount: input.result.balances.length,
    previewExecutableStepCount: input.result.preview.steps.length,
    previewBlockedCount: input.result.preview.skipped.length,
    inventoryCoverageDelta: Math.max(0, input.agentWalletInventoryCount - input.result.balances.length),
    inventoryCoverageExplanation: inventoryCoverageExplanation(
      Math.max(0, input.agentWalletInventoryCount - input.result.balances.length),
    ),
    blockedDiagnosticCounts: skippedDiagnosticCounts(input.result.preview.skipped),
    skippedByCategory,
    ...nonEmptyRecord("blockedDiagnosticDetails", diagnosticDetails),
    blockedReasonGroups,
    blockedReasonExplanations: blockedReasonExplanations(blockedReasonGroups, diagnosticDetails),
    redacted: true,
  };
}

export interface SkillSweepDustCleanupTotals {
  grossUsd: string;
  estimatedFeesUsd: string;
  expectedCleanupCostUsd?: string;
  cleanupCostUsd?: string;
}

export function skillSweepDustCleanupCostUsd(totals: SkillSweepDustCleanupTotals): string {
  return totals.expectedCleanupCostUsd ?? totals.cleanupCostUsd ?? (
    compareDecimalStrings(totals.estimatedFeesUsd, totals.grossUsd) > 0
      ? subtractDecimalStrings(totals.estimatedFeesUsd, totals.grossUsd)
      : "0"
  );
}

function inventoryCoverageExplanation(delta: number): Record<string, unknown> {
  if (delta === 0) {
    return {
      count: 0,
      explanation: "Every Agent Wallet inventory asset counted by the scanner is represented in the current dust preview balance set.",
      nextAction: "No inventory coverage action is needed for this preview.",
    };
  }

  return {
    count: delta,
    explanation: "Agent Wallet inventory can include assets that are outside the current dust preview after source-chain selection, review limits, exact-amount evidence, and safety/quote gates are applied.",
    nextAction: "Use previewBlockedCount, blockedReasonGroups, and blockedDiagnosticDetails for actionable blockers; change selected chains, token threshold, fee, or slippage only through a fresh preview.",
  };
}
export function resolveSkillExecutionAuthority(
  env?: NodeJS.ProcessEnv,
): AgentWalletExecutionAuthority {
  const authority = agentWalletExecutionAuthority(env);
  if (!authority.verified) {
    return authority;
  }
  const source = authority.provenance?.source;
  if (
    source !== undefined &&
    source !== "installed-signed-bundle" &&
    source !== "verified-installed-cli" &&
    source !== "local-operator-policy"
  ) {
    return {
      verified: false,
      blocker: agentWalletExecutionAuthorityBlocker,
      reasonCode: agentWalletExecutionAuthorityReasonCode,
      recoveryAction: agentWalletExecutionAuthorityRecoveryAction,
    };
  }
  return authority;
}

export function buildSkillSweepDustPreviewResult(
  input: SkillSweepDustPreviewInput,
): Record<string, unknown> {
  const preview = publicSweepExecutionPreview(input.result.preview);
  const sweepMode = explicitSkillSweepMode(input.settings);
  if (preview.policyScope.sweepMode !== sweepMode) {
    throw new SweepDustError("Skill Preview sweep mode binding mismatch", "INVARIANT_FAILED", {
      field: "sweepMode",
    });
  }
  const maxSlippagePercent = input.settings.maxSlippagePercent ?? DEFAULT_MAX_SLIPPAGE_PERCENT;
  const blockedReasonGroups = emptyBlockedReasonGroups();
  for (const skipped of preview.skipped) {
    blockedReasonGroups[blockedReasonGroup(skipped)] += 1;
  }
  const diagnosticDetails = blockedDiagnosticDetails(preview.skipped);
  const skippedByCategory = skillSkipCategoryCounts(preview.skipped);
  const sourceNativeFallback = sourceNativeFallbackSummary(input.result.plan.sourceNativeFallbackDiagnostics);
  const quotePlanReady = preview.steps.length > 0 && preview.scanCoverage?.complete !== false;
  const executionAuthorityVerified = resolveSkillExecutionAuthority(input.env).verified;
  const submissionReady = quotePlanReady && executionAuthorityVerified;
  // Compatibility alias: historically this meant only that a complete quoted plan exists.
  const executionReady = quotePlanReady;
  const cleanupCostUsd = skillSweepDustCleanupCostUsd(preview.totals);
  const feeBreakdown = preview.totals.feeBreakdown ?? {
    reportingMode: "agent_wallet_aggregate_only" as const,
    aggregateRouteFeesUsd: preview.totals.estimatedFeesUsd,
    sweepDustServiceFeeUsd: "0",
    metamaskServiceFeeUsd: null,
    networkAndBridgeFeesUsd: null,
  };
  return {
    skill: skillSweepDustDescriptor(),
    summary: {
      sweepMode: preview.policyScope.sweepMode,
      ...(preview.destination
        ? {
          destinationChainId: preview.destination.chainId,
          destinationToken: singleDestinationSkillFields(input.settings).destinationToken,
          destinationSymbol: preview.destination.symbol,
        }
        : {}),
      sourceChainIds: preview.policyScope.sourceChainIds,
      sourceAddressFingerprint: preview.sourceAddressFingerprint,
      totalDustUsd: preview.totals.grossUsd,
      maxTotalOutflowUsd: preview.guardModePolicy.recommendedOutflowLimitUsd,
      estimatedFeesUsd: preview.totals.estimatedFeesUsd,
      feeBreakdown,
      serviceFeeStatus: {
        enabled: false,
        sweepDustServiceFeeUsd: "0",
      },
      fees: {
        estimatedTotalUsd: preview.totals.estimatedFeesUsd,
        maxAllowedPerOperationUsd: input.settings.maxGasAndFeesUsd,
        sweepDustServiceFeeUsd: feeBreakdown.sweepDustServiceFeeUsd,
        metamaskServiceFeeUsd: feeBreakdown.metamaskServiceFeeUsd,
        networkAndBridgeFeesUsd: feeBreakdown.networkAndBridgeFeesUsd,
      },
      expectedNetUsd: preview.totals.expectedNetUsd,
      expectedCleanupCostUsd: cleanupCostUsd,
      cleanupCostUsd,
      executableStepCount: preview.steps.length,
      operationCount: preview.steps.length,
      quotePlanReady,
      executionAuthorityVerified,
      submissionReady,
      executionReady,
      executionGroupCount: preview.executionGroups?.length ?? 0,
      blockedCount: preview.skipped.length,
      skippedCount: preview.skipped.length,
      skippedGroups: preview.skipped.length,
      skippedByCategory,
      expectedResult: skillPreviewExpectedResult({
        sweepMode,
        executableStepCount: preview.steps.length,
        quotePlanReady,
        submissionReady,
        ...(preview.destination ? { destination: preview.destination } : {}),
      }),
      recommendedAction: skillPreviewRecommendedAction({
        sweepMode,
        executableStepCount: preview.steps.length,
        quotePlanReady,
        submissionReady,
        skipped: preview.skipped,
        ...(input.result.inventoryStats
          ? { agentWalletInventoryCount: input.result.inventoryStats.agentWalletInventoryCount }
          : {}),
      }),
      ...(preview.scanCoverage ? { scanCoverage: preview.scanCoverage } : {}),
      topSkipReasons: topSkillSkipReasons(preview.skipped),
      blockedReasonGroups,
      caps: {
        selectedPreviewValueUsd: preview.totals.grossUsd,
        maxDustUsdPerToken: input.settings.maxDustUsdPerToken,
        maxFeePerOperationUsd: input.settings.maxGasAndFeesUsd,
        ...(input.settings.maxTotalFeesUsd !== undefined
          ? { maxTotalFeesUsd: input.settings.maxTotalFeesUsd }
          : {}),
        allowUneconomicSwaps: input.settings.allowUneconomicSwaps === true,
      },
      maxSlippagePercent,
      quoteStrategy: [...(input.settings.quoteStrategy ?? [])],
      nativeGasReserveUsd: input.settings.nativeGasReserveUsd,
    },
    advanced: {
      redacted: true,
      executionGroups: skillExecutionGroups(preview.executionGroups),
      assetPreview: skillAssetPreview(preview.steps, preview.skipped, maxSlippagePercent),
      ...nonEmptyRecord("blockedDiagnosticDetails", diagnosticDetails),
      blockedReasonExplanations: blockedReasonExplanations(blockedReasonGroups, diagnosticDetails),
      ...sourceNativeFallback,
    },
    consent: {
      action: "SWEEP_DUST",
      executionBoundary: "metamask-agent-wallet",
      executionProvider: "metamask-agent-wallet",
      sourceChainIds: input.settings.sourceChainIds,
      sweepMode,
      ...(sweepMode === "single-destination"
        ? {
          destinationChainId: singleDestinationSkillFields(input.settings).destinationChainId,
          destinationToken: singleDestinationSkillFields(input.settings).destinationToken,
          destinationSymbol: singleDestinationSkillFields(input.settings).destinationSymbol,
        }
        : {}),
      maxTotalSweepUsd: input.settings.maxTotalSweepUsd,
      expectedCleanupCostUsd: cleanupCostUsd,
      cleanupCostUsd,
      maxDustUsdPerToken: input.settings.maxDustUsdPerToken,
      maxFeePerOperationUsd: input.settings.maxGasAndFeesUsd,
      ...(input.settings.maxTotalFeesUsd !== undefined
        ? { maxTotalFeesUsd: input.settings.maxTotalFeesUsd }
        : {}),
      allowUneconomicSwaps: input.settings.allowUneconomicSwaps === true,
      maxSlippagePercent,
      quoteStrategy: [...(input.settings.quoteStrategy ?? [])],
      nativeGasReserveUsd: input.settings.nativeGasReserveUsd,
      adaptiveMode: input.settings.riskMode ?? "safe-only",
      requiredConsent: "EXECUTE_REAL_SWAPS",
    },
    ...(input.result.inventoryStats
      ? {
        inventoryParity: buildSkillInventoryParitySummary({
          ...input.result.inventoryStats,
          result: input.result,
        }),
      }
      : {}),
    previewIntent: publicSkillPreviewIntent(
      input.previewIntent,
      input.includePublicPreviewIntentToken === true ? input.publicPreviewIntentToken : undefined,
    ),
  };
}

function sourceNativeFallbackSummary(
  diagnostics: SourceNativeFallbackDiagnostics | undefined,
): Record<string, unknown> {
  if (!diagnostics) {
    return {};
  }
  return {
    sourceNativeFallback: {
      attemptedGroupCount: diagnostics.attemptedGroupCount,
      acceptedGroupCount: diagnostics.acceptedGroupCount,
      rejectionCodeCounts: { ...diagnostics.rejectionCodeCounts },
      redacted: true,
    },
  };
}

function skillPreviewRecommendedAction(input: {
  sweepMode: "per-chain-native" | "single-destination";
  executableStepCount: number;
  quotePlanReady: boolean;
  submissionReady: boolean;
  skipped: SkillSkippedPreview[];
  agentWalletInventoryCount?: number;
}): string {
  const blockedCount = input.skipped.length;
  const groups = emptyBlockedReasonGroups();
  for (const skipped of input.skipped) {
    groups[blockedReasonGroup(skipped)] += 1;
  }

  if (input.executableStepCount > 0 && !input.quotePlanReady) {
    return "Source network inventory is incomplete. No swaps can be submitted from this Preview; run a fresh Preview after every selected network is fully scanned.";
  }
  if (input.executableStepCount > 0 && !input.submissionReady) {
    return "Review this complete quoted plan. Submission is disabled in the current quote-only build until an independently verified Agent Wallet execution authority is installed.";
  }
  if (input.executableStepCount > 0) {
    return "Review selected assets, uncheck tokens to keep, then execute this exact Preview with fresh consent.";
  }
  if (blockedCount > 0) {
    if (groups.notProfitable === blockedCount) {
      return "No executable routes are worth running right now because estimated fees consume the dust value. Wait for lower fees, leave these assets untouched, or run a fresh Preview with explicit cleanup-over-profit consent.";
    }
    if (input.sweepMode === "single-destination" && groups.noQuote + groups.notProfitable > 0) {
      return "No executable route is available to this destination right now. Try a fresh per-chain native Preview first, another explicit destination, or leave these assets untouched.";
    }
    if (input.sweepMode === "per-chain-native" && groups.noQuote + groups.notProfitable > 0) {
      return "No executable local native route is available right now. Try a fresh Preview later, choose one explicit destination, or leave these assets untouched.";
    }
    if (groups.unsafeGoPlus + groups.rawBalanceUnavailable + groups.noLiquidityEvidence === blockedCount) {
      return "No executable routes are available because safety, liquidity, or exact-balance evidence is missing. Leave these assets untouched until fresh evidence changes.";
    }
    return "No executable routes are available for this Preview. Run a fresh Preview with another sweep mode or explicit destination, or leave these assets untouched.";
  }
  if (input.agentWalletInventoryCount === 0) {
    return "No assets were found in the active MetaMask Agent Wallet. Select another Agent Wallet or fund this one, then run Preview again.";
  }
  if (input.sweepMode === "per-chain-native") {
    return "No dust matched this request. Run a fresh Preview after changing the source chains or dust threshold.";
  }
  return "No dust matched this request. Run a fresh Preview after changing the source chains, destination, or dust threshold.";
}

function skillPreviewExpectedResult(input: {
  sweepMode: "per-chain-native" | "single-destination";
  destination?: { chainId: number; symbol: string };
  executableStepCount: number;
  quotePlanReady: boolean;
  submissionReady: boolean;
}): string {
  if (input.executableStepCount === 0 || !input.quotePlanReady) {
    return "No swaps will be submitted from this Preview.";
  }
  if (!input.submissionReady) {
    return "A complete quoted plan is available for review, but no swaps can be submitted from this quote-only build.";
  }
  if (input.sweepMode === "per-chain-native") {
    return "Executable ERC-20 dust will be swapped into each source chain native token; no bridge is used.";
  }
  if (!input.destination) {
    return "Executable dust will be consolidated into the selected destination native token.";
  }
  const destinationName = supportedChainById(input.destination.chainId)?.name ?? `chain ${input.destination.chainId}`;
  return `Executable dust will be consolidated into ${input.destination.symbol} on ${destinationName}.`;
}

export function skillSweepDustDescriptor(): Record<string, unknown> {
  return {
    name: "sweep-dust",
    version: SWEEP_DUST_VERSION,
    executionBoundary: "metamask-agent-wallet",
    executionMode: "quote-only",
    reviewedCliVersion: REVIEWED_AGENT_WALLET_CLI_VERSION,
    flow: ["inventory_scan", "preview", "bounded_consent", "chain_by_chain_execution"],
  };
}

function publicSkillPreviewIntent(
  previewIntent: PreviewIntent,
  publicPreviewIntentToken?: string,
): Record<string, unknown> {
  if (publicPreviewIntentToken !== undefined && !isValidPublicPreviewIntentToken(publicPreviewIntentToken)) {
    throw new SweepDustError("Invalid local Preview session handle", "PREVIEW_INTENT_INVALID");
  }
  return {
    ...(publicPreviewIntentToken ? { token: publicPreviewIntentToken } : {}),
    expiresAtUnixSeconds: previewIntent.expiresAtUnixSeconds,
    binding: "local-encrypted-preview-session",
  };
}

function skillExecutionGroups(groups: SweepExecutionGroup[] | undefined): Array<Record<string, unknown>> {
  return (groups ?? []).map(({ stepIndexes, ...group }) => ({
    ...group,
    stepIndexCount: stepIndexes.length,
  }));
}

function skillAssetPreview(
  steps: Array<{
    type: string;
    chainId: number;
    sourceChainId?: number | undefined;
    destinationChainId?: number | undefined;
    tokenFingerprint?: string | undefined;
    sellSymbol: string;
    sellAmountHuman: string;
    estimatedUsdValue: string;
    buySymbol: string;
    expectedBuyAmountRaw: string;
    minBuyAmountRaw: string;
    estimatedFeesUsd: string;
    requiresApproval: boolean;
    provider: string;
    quoteSelection?: {
      mode: string;
      candidateCount: number;
      selectedIndex: number;
      appliedStrategy: readonly string[];
    } | undefined;
    gasPayment?: {
      mode: string;
      gasSponsored: boolean;
      gasIncluded: boolean;
      feeUsdCoverage: string;
      gaslessRelayFeeUsd: string;
      networkFee?: { amount: string; symbol: string; usd?: string };
    } | undefined;
    slippagePercent?: string | undefined;
    routeRole?: string | undefined;
  }>,
  skipped: Array<{
    chainId: number;
    code: SkipReason["code"];
    reason: string;
    diagnosticCode?: string;
    admission?: NonNullable<SkipReason["admission"]>;
  }>,
  boundMaxSlippagePercent: string,
): Record<string, unknown> {
  return {
    selectedAssetCount: steps.length,
    blockedAssetCount: skipped.length,
    selectedAssetOmittedCount: 0,
    blockedAssetOmittedCount: 0,
    selectedAssets: steps.map((step) => ({
      type: step.type,
      route: step.type,
      sourceChainId: step.sourceChainId ?? step.chainId,
      ...(step.destinationChainId === undefined ? {} : { destinationChainId: step.destinationChainId }),
      ...(step.tokenFingerprint === undefined ? {} : { tokenFingerprint: step.tokenFingerprint }),
      sellSymbol: step.sellSymbol,
      sellAmountHuman: step.sellAmountHuman,
      estimatedUsdValue: step.estimatedUsdValue,
      buySymbol: step.buySymbol,
      expectedReceiveAmountRaw: step.expectedBuyAmountRaw,
      minimumReceiveAmountRaw: step.minBuyAmountRaw,
      provider: step.provider,
      ...(step.quoteSelection
        ? {
          routeSelection: {
            mode: step.quoteSelection.mode,
            candidateCount: step.quoteSelection.candidateCount,
            selectedIndex: step.quoteSelection.selectedIndex,
            appliedStrategy: [...step.quoteSelection.appliedStrategy],
          },
        }
        : {}),
      slippagePercent: step.slippagePercent ?? boundMaxSlippagePercent,
      maxSlippagePercent: boundMaxSlippagePercent,
      estimatedFeeUsd: step.estimatedFeesUsd,
      requiresApproval: step.requiresApproval,
      ...(step.gasPayment
        ? {
          gasPayment: {
            mode: step.gasPayment.mode,
            gasSponsored: step.gasPayment.gasSponsored,
            gasIncluded: step.gasPayment.gasIncluded,
            feeUsdCoverage: step.gasPayment.feeUsdCoverage,
            gaslessRelayFeeUsd: step.gasPayment.gaslessRelayFeeUsd,
            ...(step.gasPayment.networkFee ? { networkFee: { ...step.gasPayment.networkFee } } : {}),
          },
        }
        : {}),
      admission: "AUTO_ELIGIBLE",
      ...(step.routeRole === undefined ? {} : { routeRole: step.routeRole }),
    })),
    blockedAssets: skipped.map((item) => ({
      chainId: item.chainId,
      group: blockedReasonGroup(item),
      reasonCode: item.diagnosticCode ?? skippedDiagnosticCode(item),
      reason: item.reason,
      admission: item.admission ?? (item.code === "risk" ? "HARD_BLOCKED" : "TECHNICALLY_UNAVAILABLE"),
    })),
    truncated: false,
    redacted: true,
  };
}

export function buildSkillSweepDustExecuteSubmission(
  input: SkillSweepDustExecutionSubmissionInput,
): Record<string, unknown> {
  const sweepMode = explicitSkillSweepMode(input.settings);
  return {
    skill: skillSweepDustDescriptor(),
    job: publicSkillExecutionJob(input.job),
    execution: {
      model: "chain-by-chain",
      scanConcurrency: 1,
      sourceChainIds: input.settings.sourceChainIds,
      sweepMode,
      ...(sweepMode === "single-destination"
        ? {
          destinationChainId: singleDestinationSkillFields(input.settings).destinationChainId,
          destinationToken: singleDestinationSkillFields(input.settings).destinationToken,
          destinationSymbol: singleDestinationSkillFields(input.settings).destinationSymbol,
        }
        : {}),
      progressSurface: "job",
      completionSemantics: {
        pendingIsSuccess: false,
        pendingStatuses: ["queued", "running", "awaiting_mfa"],
        terminalStatuses: ["completed", "failed", "cancelled"],
        recoverySurface: "job-diagnostics",
      },
      nextAction: "Track the returned job; the background runner processes one source chain at a time through MetaMask Agent Wallet.",
    },
  };
}

const publicSkillExecutionJobFields = [
  "sweepId",
  "mode",
  "status",
  "completionEvidence",
  "independentFinalityVerified",
  "createdAtUnixSeconds",
  "updatedAtUnixSeconds",
  "quoteIdCount",
  "pollingIdCount",
  "transactionHashCount",
  "errorCount",
  "executionFailureCategory",
  "outcomeSummary",
  "hasQuoteIds",
  "hasPollingIds",
  "hasTransactionHashes",
  "chainExecutionTotalCount",
  "chainExecutionCompletedCount",
  "chainExecutionFailedCount",
  "chainExecutionRemainingCount",
] as const;

function publicSkillExecutionJob(job: Record<string, unknown>): Record<string, unknown> {
  const safeJob: Record<string, unknown> = {};
  for (const field of publicSkillExecutionJobFields) {
    if (Object.prototype.hasOwnProperty.call(job, field)) {
      safeJob[field] = field === "executionFailureCategory"
        ? publicExecutionFailureCategoryFromValue(job[field])
        : job[field];
    }
  }
  return safeJob;
}
export function readSkillSweepDustConsent(record: Record<string, unknown>): Record<string, unknown> {
  const consent = record["consent"];
  if (!isPlainRecord(consent)) {
    throw new SweepDustError("Skill execute requires a bounded consent object", "INVARIANT_FAILED", {
      field: "consent",
    });
  }
  return consent;
}

export function assertSkillSweepDustConsentMatchesBinding(input: SkillSweepDustConsentBinding): void {
  assertSkillConsentExactKeys(input.consent);
  assertSkillConsentString(input.consent, "action", "SWEEP_DUST");
  assertSkillConsentString(input.consent, "executionBoundary", "metamask-agent-wallet");
  assertSkillConsentString(input.consent, "executionProvider", "metamask-agent-wallet");
  assertSkillConsentChainIds(input.consent, "sourceChainIds", input.settings.sourceChainIds);
  const sweepMode = explicitSkillSweepMode(input.settings);
  assertSkillConsentString(input.consent, "sweepMode", sweepMode);
  if (sweepMode === "single-destination") {
    const destination = singleDestinationSkillFields(input.settings);
    assertSkillConsentNumber(input.consent, "destinationChainId", destination.destinationChainId);
    assertSkillConsentString(input.consent, "destinationToken", destination.destinationToken);
    assertSkillConsentString(input.consent, "destinationSymbol", destination.destinationSymbol);
  } else if (
    input.consent["destinationChainId"] !== undefined ||
    input.consent["destinationToken"] !== undefined ||
    input.consent["destinationSymbol"] !== undefined
  ) {
    throw skillConsentMismatch("destination");
  }
  assertSkillConsentString(input.consent, "maxTotalSweepUsd", input.settings.maxTotalSweepUsd);
  if (input.consent["expectedCleanupCostUsd"] !== undefined) {
    assertSkillConsentString(input.consent, "expectedCleanupCostUsd", input.cleanupCostUsd);
  }
  assertSkillConsentString(input.consent, "cleanupCostUsd", input.cleanupCostUsd);
  assertSkillConsentString(input.consent, "maxDustUsdPerToken", input.settings.maxDustUsdPerToken);
  if (input.consent["maxGasAndFeesUsd"] !== undefined) {
    assertSkillConsentString(input.consent, "maxGasAndFeesUsd", input.settings.maxGasAndFeesUsd);
  }
  assertSkillConsentString(input.consent, "maxFeePerOperationUsd", input.settings.maxGasAndFeesUsd);
  if (input.settings.maxTotalFeesUsd !== undefined || input.consent["maxTotalFeesUsd"] !== undefined) {
    assertSkillConsentString(input.consent, "maxTotalFeesUsd", input.settings.maxTotalFeesUsd ?? "");
  }
  assertSkillConsentBoolean(input.consent, "allowUneconomicSwaps", input.settings.allowUneconomicSwaps === true);
  const maxSlippagePercent = input.settings.maxSlippagePercent ?? DEFAULT_MAX_SLIPPAGE_PERCENT;
  if (input.consent["slippagePercent"] !== undefined) {
    assertSkillConsentString(
      input.consent,
      "slippagePercent",
      input.settings.slippagePercent ?? maxSlippagePercent,
    );
  }
  assertSkillConsentString(input.consent, "maxSlippagePercent", maxSlippagePercent);
  assertSkillConsentQuoteStrategy(input.consent, input.settings.quoteStrategy ?? []);
  assertSkillConsentString(input.consent, "nativeGasReserveUsd", input.settings.nativeGasReserveUsd ?? "0.50");
  assertSkillConsentString(input.consent, "adaptiveMode", input.settings.riskMode ?? "safe-only");
  assertSkillConsentString(input.consent, "requiredConsent", "EXECUTE_REAL_SWAPS");
}

function explicitSkillSweepMode(settings: SweepPipelineSettings): "single-destination" | "per-chain-native" {
  if (settings.sweepMode === "single-destination" || settings.sweepMode === "per-chain-native") {
    return settings.sweepMode;
  }
  throw new SweepDustError("Skill sweepMode is required", "INVARIANT_FAILED", { field: "sweepMode" });
}

function singleDestinationSkillFields(settings: SweepPipelineSettings): {
  destinationChainId: number;
  destinationToken: string;
  destinationSymbol: string;
} {
  const destinationToken = settings.destinationToken ?? "native";
  if (
    settings.destinationChainId === undefined ||
    !destinationToken ||
    settings.destinationSymbol === undefined
  ) {
    throw new SweepDustError("Skill single-destination route fields are required", "INVARIANT_FAILED", {
      field: "destination",
    });
  }
  return {
    destinationChainId: settings.destinationChainId,
    destinationToken,
    destinationSymbol: settings.destinationSymbol,
  };
}

function nonEmptyRecord(key: string, value: Record<string, unknown>): Record<string, unknown> {
  return Object.keys(value).length === 0 ? {} : { [key]: value };
}

function blockedDiagnosticDetails(
  skippedItems: Array<Pick<SkipReason, "code" | "reason" | "diagnosticCode" | "diagnosticDetails">>,
): Record<string, Record<string, number>> {
  const details: Record<string, Record<string, number>> = {};
  for (const skipped of skippedItems) {
    for (const [group, bucket] of Object.entries(skipped.diagnosticDetails ?? {})) {
      const safeBucket = safeDiagnosticDetailEntry(group, bucket);
      if (!safeBucket) {
        continue;
      }
      const groupDetails = details[group] ?? {};
      groupDetails[safeBucket] = (groupDetails[safeBucket] ?? 0) + 1;
      details[group] = groupDetails;
    }

    const diagnostic = skippedDiagnosticCode(skipped);
    const detail = blockedDiagnosticDetail(diagnostic, skipped.reason);
    if (!detail) {
      continue;
    }
    const [group, bucket] = detail;
    const groupDetails = details[group] ?? {};
    groupDetails[bucket] = (groupDetails[bucket] ?? 0) + 1;
    details[group] = groupDetails;
  }
  return details;
}

const safeDiagnosticDetailGroups = new Set([
  "agentWalletQuoteCommandFailureShape",
  "agentWalletQuoteFailureShape",
  "agentWalletQuoteParseShape",
]);

function safeDiagnosticDetailEntry(group: string, bucket: unknown): string | undefined {
  if (!safeDiagnosticDetailGroups.has(group) || typeof bucket !== "string" || !safeDiagnosticDetailLabel(bucket)) {
    return undefined;
  }
  if (group === "agentWalletQuoteParseShape") {
    return safeAgentWalletQuoteParseShapeBucket(bucket);
  }
  return bucket;
}

function safeDiagnosticDetailLabel(value: string): boolean {
  return /^[a-zA-Z0-9._-]{1,160}$/u.test(value);
}

function safeAgentWalletQuoteParseShapeBucket(value: string): string | undefined {
  const dot = value.indexOf(".");
  if (dot <= 0) {
    return undefined;
  }
  const field = safeAgentWalletQuoteParseField(value.slice(0, dot));
  const shape = safeAgentWalletQuoteParseShape(value.slice(dot + 1));
  return field && shape ? `${field}.${shape}` : undefined;
}

function safeAgentWalletQuoteParseField(value: string): string | undefined {
  if (isUnsafeAgentWalletDiagnosticKey(value)) {
    return "unsafe-payload-key";
  }
  return /^(?:allQuotes|destAsset|destAssetAmount|destChainId|estimatedFeesUsd|feeData(?:\.[a-zA-Z0-9_-]{1,32})?(?:\.(?:amount|asset|usd))?|gasIncludedBreakdown(?:\.[a-zA-Z0-9_-]{1,64})?|minDestAssetAmount|networkFee(?:\.(?:amount|symbol|usd))?|quoteEconomicsBinding|slippage|srcAsset|srcAssetAmount|srcChainId|strategy)$/u.test(value)
    ? value
    : undefined;
}

function safeAgentWalletQuoteParseShape(value: string): string | undefined {
  const objectKeysPrefix = "object.keys.";
  if (value.startsWith(objectKeysPrefix)) {
    const key = value.slice(objectKeysPrefix.length);
    const safeKey = safeAgentWalletQuoteParseObjectKeys(key);
    if (!safeKey) {
      return undefined;
    }
    return `${objectKeysPrefix}${safeKey}`;
  }
  return /^(?:array\.count\.(?:0|1-4|5-16|>16)|boolean|null|number|object(?:\.keys\.[a-zA-Z0-9._-]{1,120})?|string(?:\.[a-zA-Z0-9._-]{1,120})?|undefined)$/u.test(value)
    ? value
    : undefined;
}

function safeAgentWalletQuoteParseObjectKeys(value: string): string | undefined {
  const safeParts: string[] = [];
  for (const part of value.split("_")) {
    if (part.length === 0 || part.length > 64 || !/^[a-zA-Z0-9.-]+$/u.test(part)) {
      return undefined;
    }
    const safePart = isUnsafeAgentWalletDiagnosticKey(part) ? "unsafe-payload-key" : part;
    if (safeParts[safeParts.length - 1] !== safePart) {
      safeParts.push(safePart);
    }
  }
  const safeValue = safeParts.join("_");
  return safeValue.length > 0 && safeValue.length <= 120 ? safeValue : undefined;
}

function isUnsafeAgentWalletDiagnosticKey(value: string): boolean {
  const normalized = value.replace(/[^a-z0-9]/giu, "").toLowerCase();
  return [
    "authorization",
    "authorizationlist",
    "calldata",
    "call",
    "calls",
    "data",
    "duplicatequoteid",
    "permit",
    "pollingid",
    "providerrequest",
    "quoteid",
    "rawdiagnostic",
    "rawdiagnostics",
    "recipient",
    "selectedquote",
    "spender",
    "target",
    "to",
    "tokenaddress",
    "transactionhash",
    "transactionid",
    "transactionrequest",
    "txhash",
    "useroperation",
    "value",
  ].includes(normalized);
}

function rawBalanceUnavailableBucket(reason: string): string {
  const normalized = reason.toLowerCase();
  if (normalized.includes("decimals and balanceof unavailable")) return "decimalsAndBalanceOfUnavailable";
  if (normalized.includes("decimals unavailable")) return "decimalsUnavailable";
  if (normalized.includes("balanceof unavailable")) return "balanceOfUnavailable";
  if (normalized.includes("deferred until quote preview")) return "deferredUntilQuote";
  if (normalized.includes("metadata resolver unavailable")) return "metadataResolverUnavailable";
  if (normalized.includes("rounds to zero")) return "displayedAmountRoundsToZero";
  return "readOnlyRawBalanceUnavailable";
}
function blockedDiagnosticDetail(diagnostic: string, reason = ""): [string, string] | undefined {
  switch (diagnostic) {
    case "balance_raw_unavailable":
      return ["rawBalanceUnavailable", rawBalanceUnavailableBucket(reason)];
    case "balance_zero_raw":
      return ["rawBalanceUnavailable", "resolvedZeroRawBalance"];
    case "no_quote_insufficient_native_gas":
      return ["noQuote", "insufficientNativeGas"];
    case "no_quote_unavailable":
      return ["noQuote", "quoteUnavailable"];
    case "quote_not_requested":
      return ["noQuote", "quoteNotRequested"];
    case "no_quote_agent_wallet_unavailable":
      return ["noQuote", "agentWalletUnavailable"];
    case "no_quote_agent_wallet_timeout":
      return ["noQuote", "agentWalletTimeout"];
    case "no_quote_agent_wallet_rate_limited":
      return ["noQuote", "agentWalletRateLimited"];
    case "no_quote_agent_wallet_cannot_sell":
      return ["noQuote", "agentWalletCannotSell"];
    case "no_quote_route_unsupported":
      return ["noQuote", "routeUnsupported"];
    case "no_quote_liquidity_unavailable":
      return ["noQuote", "liquidityUnavailable"];
    case "no_quote_agent_wallet_identity_unverified":
      return ["noQuote", "agentWalletIdentityUnverified"];
    case "no_quote_agent_wallet_validation_failed":
      return ["noQuote", "agentWalletValidationFailed"];
    case "no_quote_agent_wallet_amount_validation_failed":
      return ["noQuote", "agentWalletAmountValidationFailed"];
    case "no_quote_agent_wallet_source_amount_validation_failed":
      return ["noQuote", "agentWalletSourceAmountValidationFailed"];
    case "no_quote_agent_wallet_destination_amount_validation_failed":
      return ["noQuote", "agentWalletDestinationAmountValidationFailed"];
    case "no_quote_agent_wallet_token_validation_failed":
      return ["noQuote", "agentWalletTokenValidationFailed"];
    case "no_quote_agent_wallet_option_validation_failed":
      return ["noQuote", "agentWalletOptionValidationFailed"];
    case "no_quote_agent_wallet_route_validation_failed":
      return ["noQuote", "agentWalletRouteValidationFailed"];
    case "no_quote_agent_wallet_fee_validation_failed":
      return ["noQuote", "agentWalletFeeValidationFailed"];
    case "no_quote_agent_wallet_fee_usd_validation_failed":
      return ["noQuote", "agentWalletFeeUsdValidationFailed"];
    case "no_quote_agent_wallet_network_fee_validation_failed":
      return ["noQuote", "agentWalletNetworkFeeValidationFailed"];
    case "no_quote_agent_wallet_network_fee_amount_validation_failed":
      return ["noQuote", "agentWalletNetworkFeeAmountValidationFailed"];
    case "no_quote_agent_wallet_network_fee_symbol_validation_failed":
      return ["noQuote", "agentWalletNetworkFeeSymbolValidationFailed"];
    case "no_quote_agent_wallet_network_fee_shape_validation_failed":
      return ["noQuote", "agentWalletNetworkFeeShapeValidationFailed"];
    case "no_quote_agent_wallet_gas_breakdown_validation_failed":
      return ["noQuote", "agentWalletGasBreakdownValidationFailed"];
    case "no_quote_agent_wallet_fee_token_validation_failed":
      return ["noQuote", "agentWalletFeeTokenValidationFailed"];
    case "no_quote_agent_wallet_slippage_validation_failed":
      return ["noQuote", "agentWalletSlippageValidationFailed"];
    case "no_quote_agent_wallet_candidate_set_validation_failed":
      return ["noQuote", "agentWalletCandidateSetValidationFailed"];
    case "no_quote_agent_wallet_output_validation_failed":
      return ["noQuote", "agentWalletOutputValidationFailed"];
    case "no_quote_agent_wallet_quote_expired":
      return ["noQuote", "agentWalletQuoteExpired"];
    case "no_quote_agent_wallet_quote_handle_missing":
      return ["noQuote", "agentWalletQuoteHandleMissing"];
    case "no_quote_agent_wallet_command_exception":
      return ["noQuote", "agentWalletCommandException"];
    case "no_quote_agent_wallet_command_failed":
      return ["noQuote", "agentWalletCommandFailed"];
    case "no_quote_agent_wallet_failed":
      return ["noQuote", "agentWalletQuoteFailed"];
    default:
      return undefined;
  }
}

function blockedReasonExplanations(
  groups: Record<SkillBlockedReasonGroup, number>,
  diagnosticDetails: Record<string, Record<string, number>> = {},
): Array<{ group: SkillBlockedReasonGroup; count: number; explanation: string; nextAction: string }> {
  const explanations: Array<{ group: SkillBlockedReasonGroup; count: number; explanation: string; nextAction: string }> = [];
  for (const group of blockedReasonExplanationOrder) {
    const count = groups[group];
    if (count <= 0) {
      continue;
    }
    const text = blockedReasonExplanationText(group, diagnosticDetails);
    explanations.push({ group, count, ...text });
  }
  return explanations;
}

const blockedReasonExplanationOrder: SkillBlockedReasonGroup[] = [
  "unsafeGoPlus",
  "noLiquidityEvidence",
  "rawBalanceUnavailable",
  "noQuote",
  "policyOrCaps",
  "gasReserveProtected",
  "notProfitable",
  "execution",
  "unsupported",
];

function blockedReasonExplanationText(
  group: SkillBlockedReasonGroup,
  diagnosticDetails: Record<string, Record<string, number>>,
): { explanation: string; nextAction: string } {
  switch (group) {
    case "unsafeGoPlus":
      return {
        explanation: "Token risk checks marked these assets unsafe for execution.",
        nextAction: "Leave these assets blocked unless MetaMask or the risk provider changes the verdict in a fresh preview.",
      };
    case "noLiquidityEvidence":
      return {
        explanation: "Read-only liquidity evidence is missing or unavailable for these assets.",
        nextAction: "Refresh preview after read-only liquidity metadata is available; do not make them executable from this report alone.",
      };
    case "rawBalanceUnavailable":
      return {
        explanation: "The wallet could not prove the exact spendable amount for these assets.",
        nextAction: "Run a fresh preview; if this remains, leave those assets untouched until Agent Wallet or read-only chain data can verify the amount.",
      };
    case "noQuote":
      if (hasNoQuoteDiagnosticDetail(diagnosticDetails, [
        "agentWalletCommandFailed",
        "agentWalletCommandException",
        "agentWalletQuoteFailed",
      ])) {
        return {
          explanation: "MetaMask Agent Wallet could not build a quote for these assets right now. The Preview kept them visible but non-executable.",
          nextAction: "Refresh the Agent Wallet session and run a fresh Preview; if this repeats, try another explicit destination or leave these assets untouched.",
        };
      }
      return {
        explanation: "MetaMask Agent Wallet could not return an executable quote for these assets in the selected route; this can be route or destination quote coverage rather than inventory or token-risk failure.",
        nextAction: "Try a fresh preview with another supported destination chain or leave these assets untouched; do not use external router payloads as fallback.",
      };
    case "policyOrCaps":
      return {
        explanation: "The selected route or review limits excluded these assets.",
        nextAction: "Change token threshold, fee, slippage, or source/destination chains and run a fresh preview before any execution.",
      };
    case "gasReserveProtected":
      return {
        explanation: "Gas kept on each chain or gas top-up readiness protected these balances from being drained.",
        nextAction: "Keep the gas buffer or explicitly adjust gas settings and run a fresh preview.",
      };
    case "notProfitable":
      return {
        explanation: "Estimated fees make these routes not worth executing under the current policy.",
        nextAction: "Wait for better fees or adjust the fee limit in a fresh preview.",
      };
    case "execution":
      return {
        explanation: "Execution-state diagnostics blocked these items from becoming executable.",
        nextAction: "Resolve the execution-state issue and run a fresh preview; do not reuse stale consent.",
      };
    case "unsupported":
      return {
        explanation: "These items are outside the currently supported route or diagnostic surface.",
        nextAction: "Leave them untouched unless support is explicitly added and verified in a fresh preview.",
      };
  }
}

function hasNoQuoteDiagnosticDetail(
  diagnosticDetails: Record<string, Record<string, number>>,
  buckets: string[],
): boolean {
  const noQuote = diagnosticDetails["noQuote"] ?? {};
  return buckets.some((bucket) => (noQuote[bucket] ?? 0) > 0);
}
function emptyBlockedReasonGroups(): Record<SkillBlockedReasonGroup, number> {
  return {
    unsafeGoPlus: 0,
    noLiquidityEvidence: 0,
    rawBalanceUnavailable: 0,
    noQuote: 0,
    policyOrCaps: 0,
    gasReserveProtected: 0,
    notProfitable: 0,
    execution: 0,
    unsupported: 0,
  };
}

function blockedReasonGroup(skipped: SkillSkippedPreview): SkillBlockedReasonGroup {
  const diagnostic = skippedDiagnosticCode(skipped);
  const reason = skipped.reason.toLowerCase();
  if (diagnostic === "risk_not_executable") {
    return skipped.admission === "TECHNICALLY_UNAVAILABLE" ? "noLiquidityEvidence" : "unsafeGoPlus";
  }
  if (
    diagnostic === "no_quote_liquidity_unavailable" ||
    skipped.diagnosticCode === "liquidity_evidence_unavailable" ||
    reason.includes("liquidity evidence is unavailable")
  ) {
    return "noLiquidityEvidence";
  }
  if (diagnostic === "balance_raw_unavailable" || diagnostic === "balance_zero_raw") {
    return "rawBalanceUnavailable";
  }
  if (diagnostic === "policy_native_reserve_protected" || diagnostic.startsWith("policy_native_gas_top_up")) {
    return "gasReserveProtected";
  }
  if (diagnostic.startsWith("no_quote")) {
    return "noQuote";
  }
  if (diagnostic.startsWith("policy")) {
    return "policyOrCaps";
  }
  if (diagnostic === "not_profitable") {
    return "notProfitable";
  }
  if (diagnostic === "execution") {
    return "execution";
  }
  return "unsupported";
}
const skillConsentKeys = new Set([
  "action",
  "executionBoundary",
  "executionProvider",
  "sourceChainIds",
  "sweepMode",
  "destinationChainId",
  "destinationToken",
  "destinationSymbol",
  "maxTotalSweepUsd",
  "expectedCleanupCostUsd",
  "cleanupCostUsd",
  "maxDustUsdPerToken",
  "maxGasAndFeesUsd",
  "maxFeePerOperationUsd",
  "maxTotalFeesUsd",
  "allowUneconomicSwaps",
  "slippagePercent",
  "maxSlippagePercent",
  "quoteStrategy",
  "nativeGasReserveUsd",
  "adaptiveMode",
  "requiredConsent",
]);

function assertSkillConsentExactKeys(consent: Record<string, unknown>): void {
  const unknownFieldCount = Object.keys(consent).filter((key) => !skillConsentKeys.has(key)).length;
  if (unknownFieldCount > 0) {
    throw new SweepDustError("Skill consent contains an unbound field", "INVARIANT_FAILED", {
      unknownFieldCount,
    });
  }
}

function assertSkillConsentString(
  consent: Record<string, unknown>,
  key: string,
  expected: string,
): void {
  if (consent[key] !== expected) {
    throw skillConsentMismatch(key);
  }
}

function assertSkillConsentBoolean(
  consent: Record<string, unknown>,
  key: string,
  expected: boolean,
): void {
  if (consent[key] !== expected) {
    throw skillConsentMismatch(key);
  }
}

function assertSkillConsentNumber(
  consent: Record<string, unknown>,
  key: string,
  expected: number,
): void {
  if (consent[key] !== expected) {
    throw skillConsentMismatch(key);
  }
}

function assertSkillConsentChainIds(
  consent: Record<string, unknown>,
  key: string,
  expected: number[],
): void {
  const actual = consent[key];
  if (
    !Array.isArray(actual) ||
    actual.length !== expected.length ||
    actual.some((value, index) => value !== expected[index])
  ) {
    throw skillConsentMismatch(key);
  }
}

function assertSkillConsentQuoteStrategy(
  consent: Record<string, unknown>,
  expected: readonly string[],
): void {
  const actual = consent["quoteStrategy"];
  if (
    !Array.isArray(actual)
    || actual.length !== expected.length
    || actual.some((value, index) => value !== expected[index])
  ) {
    throw skillConsentMismatch("quoteStrategy");
  }
}

function skillConsentMismatch(key: string): SweepDustError {
  return new SweepDustError("Skill consent does not match the reviewed sweep request", "INVARIANT_FAILED", {
    field: `consent.${key}`,
  });
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function topSkillSkipReasons(
  skipped: Array<{ diagnosticCode?: string }>,
): Array<{ diagnosticCode: string; count: number }> {
  const counts = new Map<string, number>();
  for (const item of skipped) {
    const diagnosticCode = item.diagnosticCode ?? "unknown";
    counts.set(diagnosticCode, (counts.get(diagnosticCode) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([diagnosticCode, count]) => ({ diagnosticCode, count }))
    .sort((left, right) => right.count - left.count);
}
