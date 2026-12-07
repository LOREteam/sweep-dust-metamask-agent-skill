import type { DustBalance, HexAddress, NativeBalance, SweepAssetExecutionOutcome, SweepExecutionResult, SweepMode, SweepPolicy } from "../domain/types.js";
import type { GuardModePolicyNotice } from "../guard/guardPolicy.js";
import { isAuthenticatedAgentWalletStatus } from "../agentWallet/authStatus.js";
import { parseUniqueToonReadinessFields } from "../agentWallet/toonFields.js";
import { agentWalletExecutionReadiness } from "../agentWallet/readiness.js";
import { hasEncryptedByokRuntimeUnlock } from "../agentWallet/runtimeUnlock.js";
import { isBoundedUnsignedDecimalString } from "../domain/decimal.js";
import { SweepDustError } from "../domain/errors.js";
import { skippedDiagnosticCode } from "../domain/skippedDiagnostics.js";
import { containsUnsafeLogText } from "../security/redaction.js";
import { publicTokenFingerprint } from "../security/publicIdentifier.js";
import { addDecimalStrings, compareDecimalStrings, subtractDecimalStrings } from "../planner/profitability.js";
import type { SweepPipelineResult } from "../service/sweepPipeline.js";
import {
  publicAssetOutcomeReasonCodeFromValue,
  type PublicAssetOutcomeReasonCode,
} from "./publicAssetOutcomeReasonCode.js";
import type {
  SweepPreview,
  SweepPreviewPolicyScope,
  SweepPreviewPolicyToken,
  SweepPreviewSkipReason,
  SweepPreviewStep,
} from "./sweepPresenter.js";

export interface PublicSweepExecutionResult {
  status: SweepExecutionResult["status"];
  completionEvidence: PublicExecutionEvidenceLevel;
  independentFinalityVerified: false;
  transactionHashCount: number;
  userOperationHashCount: number;
  quoteIdCount: number;
  pollingIdCount: number;
  skippedCount: number;
  errorCount: number;
  hasTransactionHashes: boolean;
  hasUserOperationHashes: boolean;
  hasQuoteIds: boolean;
  hasPollingIds: boolean;
  executionStateUncertain?: boolean;
  executionGroupTotalCount?: number;
  executionGroupCompletedCount?: number;
  executionGroupFailedCount?: number;
  executionGroupRemainingCount?: number;
  finalDestinationAmountObserved?: boolean;
  outcomeSummary?: PublicSweepExecutionOutcomeSummary;
  needsAttention?: boolean;
  recoveryAction?: "inspect_audit";
  recoveryHint?: string;
}

export interface PublicSweepExecutionOutcomeSummary {
  assetOutcomeCount: number;
  completedAssetCount: number;
  submittedAssetCount: number;
  failedAssetCount: number;
  skippedAssetCount: number;
  summaryLimit: {
    maxOutcomeRows: 20;
    includedOutcomeCount: number;
    outcomeOmittedCount: number;
    submittedAssetOmittedCount: number;
    failedAssetOmittedCount: number;
    skippedAssetOmittedCount: number;
  };
  receivedAssets: PublicSweepReceivedAsset[];
    estimatedFeeUsdByChain: PublicSweepFeeByChain[];
    outcomeCountsByChain: PublicSweepOutcomeCountsByChain[];
    submittedAssets: PublicSweepSkippedAsset[];
    failedAssets: PublicSweepSkippedAsset[];
  skippedAssets: PublicSweepSkippedAsset[];
    outcomes: PublicSweepAssetExecutionOutcome[];
}

export interface PublicSweepOutcomeCountsByChain {
  chainId: number;
  completedAssetCount: number;
  submittedAssetCount: number;
  failedAssetCount: number;
  skippedAssetCount: number;
}

export interface PublicSweepReceivedAsset {
  chainId: number;
  symbol: string;
  completedOperationCount: number;
  estimatedSourceUsd: string;
  amountEvidence: "agent_wallet_terminal";
}

export interface PublicSweepFeeByChain {
  chainId: number;
  estimatedFeesUsd: string;
}

export interface PublicSweepSkippedAsset {
  chainId: number;
  symbol: string;
  reasonCode: PublicAssetOutcomeReasonCode;
  reason?: string;
}

export interface PublicSweepAssetExecutionOutcome {
  status: SweepAssetExecutionOutcome["status"];
  chainId: number;
  symbol: string;
  stepType?: SweepAssetExecutionOutcome["stepType"];
  targetChainId?: number;
  targetSymbol?: string;
  estimatedUsdValue?: string;
  estimatedFeesUsd?: string;
  reasonCode?: PublicAssetOutcomeReasonCode;
  reason?: string;
}

export type PublicExecutionEvidenceLevel =
  | "none"
  | "agent_wallet_terminal"
  | "transaction_hash_observed"
  | "user_operation_hash_observed";

export interface PublicAgentWalletReadiness {
  authenticated: boolean;
  walletMode: string;
  tradingMode: string;
  mnemonicEncrypted: boolean;
  runtimeUnlockConfigured: boolean;
  executionBoundary: string;
  executionReady: boolean;
  blockers: string[];
}

export type PublicSweepPipelineResult =
  Omit<SweepPipelineResult, "plan" | "preview" | "policy" | "balances" | "nativeBalances" | "authStatus" | "initShow" | "executionResult" | "audit" | "job"> & {
    previewSummary: PublicSweepPreviewSummary;
    preview: PublicSweepExecutionPreview;
    policy: PublicSweepPolicy;
    balances: PublicDustBalance[];
    nativeBalances?: PublicNativeBalance[];
    executionResult?: PublicSweepExecutionResult;
    auditEventCount?: number;
    job?: {
      sweepId: string;
      status: string;
      completionEvidence: PublicExecutionEvidenceLevel;
      independentFinalityVerified: false;
      quoteIdCount: number;
      pollingIdCount: number;
      transactionHashCount: number;
      errorCount: number;
    };
  };

export interface PublicSweepPipelineSummaryOnly {
  mode: "preview";
  sweepMode: SweepMode;
  destination: string;
  executableOperations: number;
  skippedGroups: number;
  fees: {
    estimatedTotalUsd: string;
    serviceFeeUsd: "0";
  };
  expectedResult: string;
}

export type PublicSweepExecutionPreviewStep = Omit<SweepPreviewStep, "quoteId" | "raw">;

export type PublicSweepExecutionPreviewSkipReason = Omit<SweepPreviewSkipReason, "token"> & {
  tokenFingerprint: string;
};

export type PublicSweepExecutionPreview =
  Omit<SweepPreview, "userAccount" | "policyScope" | "guardModePolicy" | "steps" | "skipped"> & {
    userAccount: "connected-wallet";
    sourceAddressFingerprint: string;
    policyScope: PublicSweepPreviewPolicyScope;
    guardModePolicy: PublicGuardModePolicyNotice;
    steps: PublicSweepExecutionPreviewStep[];
    skipped: PublicSweepExecutionPreviewSkipReason[];
  };

export interface PublicSweepPreviewSummary {
  sweepMode: SweepMode;
  destination?: {
    chainId: number;
    token: HexAddress | "native";
    symbol: string;
  };
  sourceChainIds: number[];
  totalDustUsd: string;
  estimatedFeesUsd: string;
  expectedNetUsd: string;
  expectedCleanupCostUsd: string;
  cleanupCostUsd: string;
  expectedResult: string;
  executableStepCount: number;
  skippedCount: number;
  executionGroupCount: number;
  topSkipReasons: Array<{
    diagnosticCode: string;
    count: number;
  }>;
  summaryLimit: {
    includedStepCount: 0;
    includedSkippedAssetCount: 0;
    maxTopSkipReasons: 5;
  };
  redacted: true;
}

export type PublicSweepPreviewPolicyScope =
  Omit<SweepPreviewPolicyScope, "allowedTokens"> & {
    allowedTokens: Array<Omit<SweepPreviewPolicyToken, "token">>;
  };

export type PublicGuardModePolicyNotice =
  Omit<GuardModePolicyNotice, "tokenRecipientAllowlistAddress" | "message"> & {
    tokenRecipientAllowlistAddress: "connected-wallet";
    message: string;
  };

export interface PublicSweepPolicy {
  sweepMode: NonNullable<SweepPolicy["sweepMode"]>;
  sourceChainIds: number[];
  nativeGasFundingChainIds: number[];
  destinationChainId?: number;
  destinationToken?: HexAddress | "native";
  destinationAssetType?: "native" | "erc20";
  destinationSymbol?: string;
  tokenPermissionCount: number;
  selectedPreviewValueUsd: string;
  maxFeePerOperationUsd: string;
  minNetProfitUsd: string;
  expiry: SweepPolicy["expiry"];
}

export interface PublicDustBalance {
  chainId: number;
  symbol: string;
  humanAmount: string;
  usdValue: string;
  isDust: boolean;
  rawBalanceState: "resolved" | "unavailable";
  executionEvidenceState: "verified" | "unverified";
}

export type PublicNativeBalance = Omit<NativeBalance, "assetId" | "amountRaw">;

export function publicAgentWalletReadiness(input: {
  authStatus?: string | undefined;
  initShow?: string | undefined;
  env?: NodeJS.ProcessEnv | undefined;
}): PublicAgentWalletReadiness {
  let authFields: Record<string, string>;
  let initFields: Record<string, string>;
  try {
    authFields = parseUniqueToonReadinessFields(input.authStatus ?? "", ["authenticated", "status"]);
    initFields = parseUniqueToonReadinessFields(input.initShow ?? "", ["walletMode", "tradingMode", "mnemonicEncrypted"]);
  } catch {
    authFields = {};
    initFields = {};
  }
  const authenticated = isAuthenticatedAgentWalletStatus(authFields);
  const walletMode = safeAgentWalletMode(initFields["walletMode"]);
  const tradingMode = safeAgentWalletMode(initFields["tradingMode"]);
  return {
    authenticated,
    walletMode,
    tradingMode,
    mnemonicEncrypted: isTruthyCliField(initFields["mnemonicEncrypted"]),
    runtimeUnlockConfigured: hasEncryptedByokRuntimeUnlock(input.env ?? process.env),
    ...agentWalletExecutionReadiness(
      authenticated,
      walletMode,
      tradingMode,
      input.env ?? process.env,
      initFields["mnemonicEncrypted"],
    ),
  };
}

function isTruthyCliField(value: string | undefined): boolean {
  const normalized = value?.trim().toLowerCase();
  return normalized === "true" || normalized === "1" || normalized === "yes";
}

export function publicSweepExecutionResult(
  result: SweepExecutionResult,
): PublicSweepExecutionResult {
  const guidance = publicExecutionGuidance(result.errors);
  return {
    status: result.status,
    ...publicExecutionEvidence(
      result.status,
      result.transactionHashes.length,
      result.userOperationHashes.length,
    ),
    transactionHashCount: result.transactionHashes.length,
    userOperationHashCount: result.userOperationHashes.length,
    quoteIdCount: result.agentWalletQuoteIds.length,
    pollingIdCount: result.pollingIds.length,
    skippedCount: result.skipped.length,
    errorCount: result.errors.length,
    hasTransactionHashes: result.transactionHashes.length > 0,
    hasUserOperationHashes: result.userOperationHashes.length > 0,
    hasQuoteIds: result.agentWalletQuoteIds.length > 0,
    hasPollingIds: result.pollingIds.length > 0,
    ...(result.executionStateUncertain !== undefined
      ? { executionStateUncertain: result.executionStateUncertain }
      : {}),
    ...(result.executionGroupTotalCount !== undefined
      ? { executionGroupTotalCount: result.executionGroupTotalCount }
      : {}),
    ...(result.executionGroupCompletedCount !== undefined
      ? { executionGroupCompletedCount: result.executionGroupCompletedCount }
      : {}),
    ...(result.executionGroupFailedCount !== undefined
      ? { executionGroupFailedCount: result.executionGroupFailedCount }
      : {}),
    ...(result.executionGroupRemainingCount !== undefined
      ? { executionGroupRemainingCount: result.executionGroupRemainingCount }
      : {}),
    ...(result.finalDestinationAmountRaw !== undefined
      ? { finalDestinationAmountObserved: true }
      : {}),
    ...(result.assetOutcomes
      ? { outcomeSummary: publicExecutionOutcomeSummary(result.assetOutcomes) }
      : {}),
    ...guidance,
  };
}

export function publicExecutionEvidence(
  status: string,
  transactionHashCount: number,
  userOperationHashCount = 0,
): { completionEvidence: PublicExecutionEvidenceLevel; independentFinalityVerified: false } {
  const completionEvidence = transactionHashCount > 0
    ? "transaction_hash_observed"
    : userOperationHashCount > 0
      ? "user_operation_hash_observed"
      : status === "completed"
        ? "agent_wallet_terminal"
        : "none";
  return { completionEvidence, independentFinalityVerified: false };
}

export function publicSweepExecutionPreview(preview: SweepPreview): PublicSweepExecutionPreview {
  return {
    ...preview,
    userAccount: "connected-wallet",
    sourceAddressFingerprint: publicAddressFingerprint(preview.userAccount),
    policyScope: {
      ...preview.policyScope,
      allowedTokens: preview.policyScope.allowedTokens.map(({ token: _token, ...permission }) => permission),
    },
    guardModePolicy: publicGuardModePolicy(preview.guardModePolicy),
    steps: preview.steps.map(publicSweepExecutionPreviewStep),
    skipped: preview.skipped.map(publicSweepExecutionPreviewSkipReason),
  };
}

export function publicSweepPipelineResult(result: SweepPipelineResult): PublicSweepPipelineResult {
  return {
    mode: result.mode,
    execute: result.execute,
    previewSummary: publicSweepPreviewSummary(result.preview),
    preview: publicSweepExecutionPreview(result.preview),
    policy: publicSweepPolicy(result.policy),
    balances: result.balances.map(publicDustBalance),
    ...(result.nativeBalances
      ? { nativeBalances: result.nativeBalances.map(publicNativeBalance) }
      : {}),
    ...(result.executionResult
      ? { executionResult: publicSweepExecutionResult(result.executionResult) }
      : {}),
    ...(result.audit ? { auditEventCount: result.audit.length } : {}),
    ...(result.job
      ? {
        job: {
          sweepId: result.job.sweepId,
          status: result.job.status,
          ...publicExecutionEvidence(result.job.status, result.job.transactionHashes.length),
          quoteIdCount: result.job.quoteIds.length,
          pollingIdCount: result.job.pollingIds.length,
          transactionHashCount: result.job.transactionHashes.length,
          errorCount: result.job.errors.length,
        },
      }
      : {}),
  };
}

export function formatPublicSweepPipelineSummaryOnly(
  result: PublicSweepPipelineResult,
): PublicSweepPipelineSummaryOnly {
  const summary = result.previewSummary;
  return {
    mode: "preview",
    sweepMode: summary.sweepMode,
    destination: summary.sweepMode === "per-chain-native"
      ? "Native token on each source chain; no bridge."
      : summary.destination
        ? `${summary.destination.symbol} on selected destination chain`
        : "No destination selected.",
    executableOperations: summary.executableStepCount,
    skippedGroups: summary.topSkipReasons.length,
    fees: {
      estimatedTotalUsd: summary.estimatedFeesUsd,
      serviceFeeUsd: result.preview.totals.feeBreakdown.sweepDustServiceFeeUsd,
    },
    expectedResult: summary.expectedResult,
  };
}

export function publicSweepPreviewSummary(preview: SweepPreview): PublicSweepPreviewSummary {
  const sweepMode = preview.policyScope.sweepMode;
  return {
    sweepMode,
    ...(preview.destination
      ? {
        destination: {
          chainId: preview.destination.chainId,
          token: preview.policyScope.destinationToken ?? "native",
          symbol: safePublicOutcomeSymbol(preview.destination.symbol),
        },
      }
      : {}),
    sourceChainIds: [...preview.policyScope.sourceChainIds],
    totalDustUsd: safePublicOutcomeDecimal(preview.totals.grossUsd) ?? "0",
    estimatedFeesUsd: safePublicOutcomeDecimal(preview.totals.estimatedFeesUsd) ?? "0",
    expectedNetUsd: safePublicOutcomeDecimal(preview.totals.expectedNetUsd) ?? "0",
    expectedCleanupCostUsd: safePublicOutcomeDecimal(preview.totals.expectedCleanupCostUsd) ??
      safePublicOutcomeDecimal(preview.totals.cleanupCostUsd) ?? (
        compareDecimalStrings(preview.totals.estimatedFeesUsd, preview.totals.grossUsd) > 0
          ? subtractDecimalStrings(preview.totals.estimatedFeesUsd, preview.totals.grossUsd)
          : "0"
      ),
    cleanupCostUsd: safePublicOutcomeDecimal(preview.totals.cleanupCostUsd) ?? (
      compareDecimalStrings(preview.totals.estimatedFeesUsd, preview.totals.grossUsd) > 0
        ? subtractDecimalStrings(preview.totals.estimatedFeesUsd, preview.totals.grossUsd)
        : "0"
    ),
    expectedResult: publicPreviewExpectedResult({
      sweepMode,
      executableStepCount: preview.steps.length,
      ...(preview.destination ? { destination: preview.destination } : {}),
    }),
    executableStepCount: preview.steps.length,
    skippedCount: preview.skipped.length,
    executionGroupCount: preview.executionGroups?.length ?? 0,
    topSkipReasons: topPreviewSkipReasons(preview.skipped),
    summaryLimit: {
      includedStepCount: 0,
      includedSkippedAssetCount: 0,
      maxTopSkipReasons: 5,
    },
    redacted: true,
  };
}

function publicSweepExecutionPreviewStep(step: SweepPreviewStep): PublicSweepExecutionPreviewStep {
  const { quoteId: _quoteId, raw: _raw, ...safeStep } = step;
  return safeStep;
}

function publicSweepExecutionPreviewSkipReason(
  skipped: SweepPreviewSkipReason,
): PublicSweepExecutionPreviewSkipReason {
  const { token, ...safeSkipped } = skipped;
  return {
    ...safeSkipped,
    tokenFingerprint: publicTokenFingerprint(skipped.chainId, token),
    reason: publicPreviewSkippedReason(safeSkipped),
  };
}

function topPreviewSkipReasons(
  skipped: readonly SweepPreviewSkipReason[],
): PublicSweepPreviewSummary["topSkipReasons"] {
  const counts = new Map<string, number>();
  for (const item of skipped) {
    const diagnostic = skippedDiagnosticCode(item);
    counts.set(diagnostic, (counts.get(diagnostic) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort(([leftCode, leftCount], [rightCode, rightCount]) =>
      rightCount - leftCount || leftCode.localeCompare(rightCode)
    )
    .slice(0, 5)
    .map(([diagnosticCode, count]) => ({ diagnosticCode, count }));
}

function publicPreviewExpectedResult(input: {
  sweepMode: SweepMode;
  executableStepCount: number;
  destination?: { chainId: number; symbol: string };
}): string {
  if (input.executableStepCount === 0) {
    return "No swaps will be submitted from this Preview.";
  }
  if (input.sweepMode === "per-chain-native") {
    return "Executable ERC-20 dust will be swapped into each source chain native token; no bridge is used.";
  }
  if (!input.destination) {
    return "Executable dust will be consolidated into the selected destination native token.";
  }
  return `Executable dust will be consolidated into ${safePublicOutcomeSymbol(input.destination.symbol)} on chain ${input.destination.chainId}.`;
}

function publicPreviewSkippedReason(
  skipped: Pick<SweepPreviewSkipReason, "code" | "reason" | "diagnosticCode">,
): string {
  const diagnostic = skippedDiagnosticCode(skipped);
  switch (diagnostic) {
    case "balance_raw_unavailable":
      return "Agent Wallet found this asset, but the exact spendable amount could not be verified.";
    case "balance_zero_raw":
      return "Agent Wallet found this asset, but the verified spendable amount is zero.";
    case "policy_fee_cap":
      return "The route would exceed the reviewed per-operation fee cap.";
    case "policy_native_reserve_protected":
      return "The native balance is protected as source-chain gas reserve.";
    case "policy_sweep_cap":
      return "The asset is outside the reviewed selected dust value.";
    case "policy_scope":
      return "The asset or route is outside the reviewed safety scope.";
    case "policy_route_quality":
      return "The executable quote is outside the reviewed route-quality tolerance.";
    case "no_quote_unavailable":
      return "MetaMask Agent Wallet could not return an executable quote for this route.";
    case "no_quote_agent_wallet_cannot_sell":
      return "MetaMask Agent Wallet reports this asset cannot be sold right now.";
    case "no_quote_route_unsupported":
      return "MetaMask Agent Wallet does not support this route right now.";
    case "no_quote_liquidity_unavailable":
      return "No executable liquidity route is available right now.";
    case "no_quote_agent_wallet_destination_amount_validation_failed":
      return "MetaMask Agent Wallet rejected the quoted destination amount.";
    case "no_quote_agent_wallet_identity_unverified":
      return "MetaMask Agent Wallet could not verify the exact token identity.";
    case "no_quote_agent_wallet_security_warning":
      return "MetaMask Agent Wallet returned a critical security warning for this route.";
    case "no_quote_agent_wallet_quote_expired":
      return "MetaMask Agent Wallet quote expired before it could become an executable Preview route.";
    case "no_quote_agent_wallet_command_failed":
    case "no_quote_agent_wallet_command_exception":
    case "no_quote_agent_wallet_failed":
      return "MetaMask Agent Wallet could not create a valid executable quote.";
    case "risk_not_executable":
      return "Token safety checks marked this asset unsafe for execution.";
    case "not_profitable":
      return "Estimated fees make this route not worth executing under the current policy.";
    case "unsupported_destination_native":
      return "Destination-chain native balance is already on the target network and is not swept.";
    case "quote_not_requested":
      return "This inventory scan did not request executable quotes.";
    case "execution":
      return "Execution readiness blocked this asset before wallet submission.";
    default:
      if (containsUnsafeLogText(skipped.reason)) {
        return "Blocked by the reviewed Sweep Dust safety policy";
      }
      return skipped.reason;
  }
}

function publicGuardModePolicy(policy: GuardModePolicyNotice): PublicGuardModePolicyNotice {
  return {
    ...policy,
    tokenRecipientAllowlistAddress: "connected-wallet",
    message: [
      "One application confirmation authorizes only this immutable Preview batch.",
      "The confirmation is single-use and expires with the Preview.",
      "Any wallet, route, token, amount, fee, slippage, chain, destination, registry, or execution-setting change requires a fresh Preview and confirmation.",
    ].join(" "),
  };
}

function publicAddressFingerprint(address: string): string {
  return /^0x[0-9a-fA-F]{40}$/u.test(address)
    ? `${address.slice(0, 6)}…${address.slice(-4)}`
    : "unavailable";
}

function publicSweepPolicy(policy: SweepPolicy): PublicSweepPolicy {
  const sweepMode = explicitPolicySweepMode(policy);
  return {
    sweepMode,
    sourceChainIds: [...policy.sourceChainIds],
    nativeGasFundingChainIds: [...policy.nativeGasFundingChainIds],
    ...(sweepMode === "per-chain-native"
      ? {}
      : {
          destinationChainId: policy.destinationChainId,
          destinationToken: policy.destinationAsset ?? "native",
          destinationAssetType: policy.destinationAsset === "native" ? "native" as const : "erc20" as const,
          destinationSymbol: policy.destinationSymbol,
    }),
    tokenPermissionCount: policy.tokenPermissions.length,
    selectedPreviewValueUsd: policy.maxTotalSweepUsd,
    maxFeePerOperationUsd: policy.maxGasAndFeesUsd,
    minNetProfitUsd: policy.minNetProfitUsd,
    expiry: { ...policy.expiry },
  };
}

function explicitPolicySweepMode(policy: SweepPolicy): SweepMode {
  const sweepMode = policy.sweepMode;
  if (sweepMode === "single-destination" || sweepMode === "per-chain-native") {
    return sweepMode;
  }
  throw new SweepDustError("Public execution output requires explicit sweepMode", "INVARIANT_FAILED", {
    field: "sweepMode",
  });
}

function publicDustBalance(balance: DustBalance): PublicDustBalance {
  return {
    chainId: balance.chainId,
    symbol: balance.symbol,
    humanAmount: balance.humanAmount,
    usdValue: balance.usdValue,
    isDust: balance.isDust,
    rawBalanceState: balance.rawBalanceState ?? "resolved",
    executionEvidenceState: balance.executionEvidenceState ?? "verified",
  };
}

function publicNativeBalance(balance: NativeBalance): PublicNativeBalance {
  return {
    chainId: balance.chainId,
    symbol: balance.symbol,
    amount: balance.amount,
    usdValue: balance.usdValue,
  };
}

export function publicExecutionOutcomeSummary(
  outcomes: SweepAssetExecutionOutcome[],
): PublicSweepExecutionOutcomeSummary {
  const safeOutcomes = outcomes.map(publicAssetExecutionOutcome);
  const submittedAssets = safeOutcomes
    .filter((outcome) => outcome.status === "submitted")
    .map((outcome) => publicOutcomeAssetSample(outcome, "submitted"));
  const failedAssets = safeOutcomes
    .filter((outcome) => outcome.status === "failed")
    .map((outcome) => publicOutcomeAssetSample(outcome, "failed"));
  const skippedAssets = safeOutcomes
    .filter((outcome) => outcome.status === "skipped")
    .map((outcome) => publicOutcomeAssetSample(outcome, "skipped"));
  return {
    assetOutcomeCount: safeOutcomes.length,
    completedAssetCount: safeOutcomes.filter((outcome) => outcome.status === "completed").length,
    submittedAssetCount: safeOutcomes.filter((outcome) => outcome.status === "submitted").length,
    failedAssetCount: safeOutcomes.filter((outcome) => outcome.status === "failed").length,
    skippedAssetCount: safeOutcomes.filter((outcome) => outcome.status === "skipped").length,
    summaryLimit: {
      maxOutcomeRows: maxPublicExecutionOutcomeSampleRows,
      includedOutcomeCount: Math.min(safeOutcomes.length, maxPublicExecutionOutcomeSampleRows),
      outcomeOmittedCount: Math.max(0, safeOutcomes.length - maxPublicExecutionOutcomeSampleRows),
      submittedAssetOmittedCount: Math.max(0, submittedAssets.length - maxPublicExecutionOutcomeSampleRows),
      failedAssetOmittedCount: Math.max(0, failedAssets.length - maxPublicExecutionOutcomeSampleRows),
      skippedAssetOmittedCount: Math.max(0, skippedAssets.length - maxPublicExecutionOutcomeSampleRows),
    },
      receivedAssets: publicReceivedAssets(safeOutcomes),
      estimatedFeeUsdByChain: publicFeeUsdByChain(safeOutcomes),
      outcomeCountsByChain: publicOutcomeCountsByChain(safeOutcomes),
      submittedAssets: submittedAssets.slice(0, maxPublicExecutionOutcomeSampleRows),
      failedAssets: failedAssets.slice(0, maxPublicExecutionOutcomeSampleRows),
      skippedAssets: skippedAssets.slice(0, maxPublicExecutionOutcomeSampleRows),
    outcomes: safeOutcomes.slice(0, maxPublicExecutionOutcomeSampleRows),
  };
}

const maxPublicExecutionOutcomeSampleRows = 20;

function publicOutcomeAssetSample(
  outcome: PublicSweepAssetExecutionOutcome,
  fallbackReasonCode: "submitted" | "failed" | "skipped",
): PublicSweepSkippedAsset {
  return {
    chainId: outcome.chainId,
    symbol: outcome.symbol,
    reasonCode: outcome.reasonCode ?? fallbackReasonCode,
    ...(outcome.reason ? { reason: outcome.reason } : {}),
  };
}

function publicAssetExecutionOutcome(
  outcome: SweepAssetExecutionOutcome,
): PublicSweepAssetExecutionOutcome {
  const safeReasonCode = publicAssetOutcomeReasonCodeFromValue(outcome.reasonCode, outcome.status);
  const safeReason = publicAssetOutcomeReason(safeReasonCode, outcome.reason);
  const estimatedUsdValue = safePublicOutcomeDecimal(outcome.estimatedUsdValue);
  const estimatedFeesUsd = safePublicOutcomeDecimal(outcome.estimatedFeesUsd);
  return {
    status: outcome.status,
    chainId: outcome.chainId,
    symbol: safePublicOutcomeSymbol(outcome.symbol),
    ...(outcome.stepType ? { stepType: outcome.stepType } : {}),
    ...(outcome.targetChainId !== undefined ? { targetChainId: outcome.targetChainId } : {}),
    ...(outcome.targetSymbol ? { targetSymbol: safePublicOutcomeSymbol(outcome.targetSymbol) } : {}),
    ...(estimatedUsdValue ? { estimatedUsdValue } : {}),
    ...(estimatedFeesUsd ? { estimatedFeesUsd } : {}),
    ...(safeReasonCode ? { reasonCode: safeReasonCode } : {}),
    ...(safeReason ? { reason: safeReason } : {}),
  };
}

function safePublicOutcomeSymbol(value: string): string {
  if (!value || value.length > 24 || containsUnsafeLogText(value) || /^0x[0-9a-fA-F]{40}$/u.test(value)) {
    return "UNKNOWN";
  }
  return /^[A-Za-z][A-Za-z0-9._-]{0,23}$/u.test(value) ? value : "UNKNOWN";
}

function safePublicOutcomeDecimal(value: string | undefined): string | undefined {
  if (!value || containsUnsafeLogText(value) || !isBoundedUnsignedDecimalString(value)) {
    return undefined;
  }
  return value;
}

function publicAssetOutcomeReason(reasonCode: string | undefined, reason: string | undefined): string | undefined {
  if (reasonCode) {
    const mapped = publicAssetOutcomeReasonByCode(reasonCode);
    if (mapped) {
      return mapped;
    }
  }
  if (!reason || containsUnsafeLogText(reason) || containsTechnicalOutcomeText(reason)) {
    return undefined;
  }
  return reason;
}

function publicAssetOutcomeReasonByCode(reasonCode: string): string | undefined {
  switch (reasonCode) {
    case "agent_wallet_execution_failed":
      return "MetaMask Agent Wallet did not complete this operation.";
    case "awaiting_mfa":
      return "MetaMask is waiting for MFA approval; this operation is not completed yet.";
    case "pending":
    case "broadcasted":
      return "MetaMask Agent Wallet submitted this operation, but it is not completed yet.";
    case "execution_quote_expired":
      return "The reviewed quote expired. Run a fresh Preview before retrying.";
    case "balance_or_value_changed":
    case "raw_balance_changed":
    case "balance_or_reserve_changed":
      return "Wallet balance changed after Preview. Run a fresh Preview before retrying.";
    case "fee_cap_exceeded":
      return "The current fee is above the reviewed per-operation fee cap.";
    case "net_benefit_changed":
      return "Current fees or output no longer satisfy the reviewed route economics.";
    case "risk_not_executable":
    case "unsafe_token":
      return "Token safety checks marked this asset unsafe for execution.";
    case "native_gas_top_up_not_ready":
      return "Native gas top-up is not ready yet. Wait for the target-chain reserve, then rerun Preview.";
    case "destination_balance_precheck_unavailable":
      return "The destination balance could not be checked before submission. No operation was submitted.";
    case "destination_balance_verification_unavailable":
      return "MetaMask reported completion, but the destination balance could not be checked. Check status again; do not resubmit yet.";
    case "destination_funds_not_confirmed":
      return "MetaMask reported completion, but destination funds were not confirmed. Check status again; do not resubmit yet.";
    case "execution_boundary_changed":
    case "settings_changed":
    case "preview_hash_mismatch":
    case "token_registry_hash_mismatch":
      return "The reviewed Preview no longer matches execution conditions. Run a fresh Preview.";
    default:
      return reasonCode.startsWith("no_quote_")
        ? "MetaMask Agent Wallet could not return an executable quote for this asset."
        : undefined;
  }
}

function containsTechnicalOutcomeText(reason: string): boolean {
  return /\b(raw balance|balanceOf|quote id|quote-id|quoteId|polling id|pollingId|calldata|stdout|stderr|provider request)\b/iu
    .test(reason);
}

function publicReceivedAssets(
  outcomes: PublicSweepAssetExecutionOutcome[],
): PublicSweepReceivedAsset[] {
  const grouped = new Map<string, PublicSweepReceivedAsset>();
  for (const outcome of outcomes) {
    if (outcome.status !== "completed") {
      continue;
    }
    const chainId = outcome.targetChainId ?? outcome.chainId;
    const symbol = outcome.targetSymbol ?? outcome.symbol;
    const key = `${chainId}:${symbol}`;
    const existing = grouped.get(key) ?? {
      chainId,
      symbol,
      completedOperationCount: 0,
      estimatedSourceUsd: "0",
      amountEvidence: "agent_wallet_terminal" as const,
    };
    existing.completedOperationCount += 1;
    existing.estimatedSourceUsd = addDecimalStrings(existing.estimatedSourceUsd, outcome.estimatedUsdValue ?? "0");
    grouped.set(key, existing);
  }
  return [...grouped.values()].sort((left, right) =>
    left.chainId - right.chainId || left.symbol.localeCompare(right.symbol));
}

function publicFeeUsdByChain(
  outcomes: PublicSweepAssetExecutionOutcome[],
): PublicSweepFeeByChain[] {
  const grouped = new Map<number, string>();
  for (const outcome of outcomes) {
    if (outcome.status === "skipped" || !outcome.estimatedFeesUsd) {
      continue;
    }
    grouped.set(outcome.chainId, addDecimalStrings(grouped.get(outcome.chainId) ?? "0", outcome.estimatedFeesUsd));
  }
  return [...grouped.entries()]
    .map(([chainId, estimatedFeesUsd]) => ({ chainId, estimatedFeesUsd }))
    .sort((left, right) => left.chainId - right.chainId);
}

function publicOutcomeCountsByChain(
  outcomes: PublicSweepAssetExecutionOutcome[],
): PublicSweepOutcomeCountsByChain[] {
  const grouped = new Map<number, PublicSweepOutcomeCountsByChain>();
  for (const outcome of outcomes) {
    const existing = grouped.get(outcome.chainId) ?? {
      chainId: outcome.chainId,
      completedAssetCount: 0,
      submittedAssetCount: 0,
      failedAssetCount: 0,
      skippedAssetCount: 0,
    };
    if (outcome.status === "completed") {
      existing.completedAssetCount += 1;
    } else if (outcome.status === "submitted") {
      existing.submittedAssetCount += 1;
    } else if (outcome.status === "failed") {
      existing.failedAssetCount += 1;
    } else if (outcome.status === "skipped") {
      existing.skippedAssetCount += 1;
    }
    grouped.set(outcome.chainId, existing);
  }
  return [...grouped.values()].sort((left, right) => left.chainId - right.chainId);
}

function safeAgentWalletMode(value: string | undefined): string {
  if (!value || value.length > 64 || containsUnsafeLogText(value)) {
    return "unknown";
  }
  return value;
}

function publicExecutionGuidance(
  errors: string[],
): Pick<PublicSweepExecutionResult, "needsAttention" | "recoveryAction" | "recoveryHint"> {
  if (!errors.includes("native_gas_top_up_not_ready")) {
    return {};
  }

  return {
    needsAttention: true,
    recoveryAction: "inspect_audit",
    recoveryHint:
      "Native gas top-up was submitted, but the target-chain reserve was not visible yet. Inspect the audit log, wait for the bridged native gas to arrive, rerun Preview, then start a new sweep job.",
  };
}
