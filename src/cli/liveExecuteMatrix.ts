import { createHash } from "node:crypto";
import type { AgentWalletExecuteBinding, AgentWalletHost } from "../agentWallet/gateway.js";
import {
  assertSignedTokenRegistryForExecute,
  assertTokenRegistryGovernanceForExecute,
  createTokenRegistryMetadata,
  loadTokenRegistryWithMetadata,
  type LoadedTokenRegistry,
  type TokenRegistryMetadata,
} from "../config/tokenRegistry.js";
import { SUPPORTED_CHAINS } from "../config/chains.js";
import { DEFAULT_MAX_SLIPPAGE_PERCENT, DEFAULT_SLIPPAGE_PERCENT } from "../config/slippage.js";
import {
  parseSupportedChainId,
  parseSupportedSourceChainSelection,
  SUPPORTED_CHAIN_IDS,
} from "../config/supportedChains.js";
import { SweepDustError } from "../domain/errors.js";
import { parseUint256DecimalString } from "../domain/decimal.js";
import type { HexAddress, NativeBalance, SkipReason, SweepMode, TokenMetadata } from "../domain/types.js";
import type { SweepExecutionResult, SweepPlan } from "../domain/types.js";
import {
  SweepExecutor,
  type SweepExecutionCheckpoint,
  type SweepExecutionCheckpointSink,
} from "../executor/executor.js";
import { buildSweepExecutionGroups } from "../planner/planner.js";
import { addDecimalStrings, compareDecimalStrings } from "../planner/profitability.js";
import { createLiveBalanceScanner, type BalanceScanner } from "../scanner/scanner.js";
import {
  assertFreshReviewedExecutionState,
  runSweepPipeline,
  type SweepPipelineResult,
  type SweepPipelineSettings,
} from "../service/sweepPipeline.js";
import {
  jobStatusFromExecutionResult,
  mergeSweepJobExecutionAttempt,
  type ReserveSweepExecutionInput,
  type SweepJobStore,
} from "../jobs/sweepJobStore.js";
import { acquireSweepJobExecutionLease } from "../jobs/sweepJobExecutionLease.js";
import type { StatusStore } from "../status/statusStore.js";
import { previewHash, previewSettingsHash } from "../security/previewIntent.js";
import { assertSweepReasoningGate } from "../security/sweepReasoningGate.js";
import { containsUnsafeLogText } from "../security/redaction.js";
import { assertStorageHardeningForExecution } from "../storage/persistentStores.js";
import {
  isSkippedDiagnosticCounts,
  skippedDiagnosticCode,
  skippedDiagnosticCounts,
} from "./skippedDiagnostics.js";

export interface LiveExecuteAgentWallet extends AgentWalletHost {}

export interface LiveExecuteMatrixInput {
  env?: NodeJS.ProcessEnv;
  nowUnixSeconds?: number;
  currentUnixSeconds?: () => number;
  agentWallet: LiveExecuteAgentWallet;
  scanner?: BalanceScanner;
  statusStore: StatusStore;
  jobStore: SweepJobStore;
  tokenRegistry?: TokenMetadata[];
  tokenRegistryHash?: string;
  tokenRegistryMetadata?: TokenRegistryMetadata;
  reloadTokenRegistry?: () => LoadedTokenRegistry;
}

export interface LiveExecuteMatrixReport {
  ok: boolean;
  generatedAtUnixSeconds: number;
  scenarioId: string;
  summary: Record<string, unknown>;
}

interface LiveExecuteScenario {
  id: string;
  sweepMode: SweepMode;
  sourceChainIds: number[];
  destinationChainId?: number;
  destinationSymbol?: string;
}

function liveExecuteSlippage(
  settings: Pick<SweepPipelineSettings, "slippagePercent" | "maxSlippagePercent">,
): { slippagePercent: string; maxSlippagePercent: string } {
  const maxSlippagePercent = settings.maxSlippagePercent
    ?? settings.slippagePercent
    ?? DEFAULT_MAX_SLIPPAGE_PERCENT;
  const defaultSlippagePercent = /^\d+(?:\.\d+)?$/.test(maxSlippagePercent)
    && compareDecimalStrings(maxSlippagePercent, DEFAULT_SLIPPAGE_PERCENT) < 0
    ? maxSlippagePercent
    : DEFAULT_SLIPPAGE_PERCENT;
  return {
    slippagePercent: settings.slippagePercent ?? defaultSlippagePercent,
    maxSlippagePercent,
  };
}

const maxAllowedLiveExecutePerTokenUsd = "100";
const maxAllowedLiveExecuteFeeReserveUsd = "25";
const maxAllowedLiveExecuteDerivedTotalUsd = "10000";
const maxLiveExecuteDecimalLength = 32;
const liveExecuteConsent = "EXECUTE_REAL_SWAPS";
const expectedPreviewHashEnv = "SWEEP_DUST_LIVE_EXECUTE_EXPECTED_PREVIEW_HASH";
const expectedTokenRegistryHashEnv = "SWEEP_DUST_LIVE_EXECUTE_EXPECTED_TOKEN_REGISTRY_HASH";
const maxOperationCountEnv = "SWEEP_DUST_LIVE_EXECUTE_MAX_OPERATION_COUNT";
const evmAddressPattern = /^0x[0-9a-fA-F]{40}$/;
export const customLiveExecuteScenarioId = "live-execute-custom-route";

export const liveExecuteScenarioIds = [customLiveExecuteScenarioId];

export async function runLiveExecuteMatrix(input: LiveExecuteMatrixInput): Promise<LiveExecuteMatrixReport> {
  const env = input.env ?? process.env;
  assertLiveExecuteEnv(env);
  const scenario = liveExecuteScenario(env);
  const expectedWalletAddress = expectedWallet(env);
  const walletAddress = await input.agentWallet.walletAddress();
  if (walletAddress.toLowerCase() !== expectedWalletAddress.toLowerCase()) {
    throw new SweepDustError("Live execute expected wallet does not match Agent Wallet address", "INVARIANT_FAILED", {
      expectedWalletAddress,
      walletAddress,
    });
  }

  const loadedRegistry = input.tokenRegistry
    ? {
      tokens: input.tokenRegistry,
      metadata: input.tokenRegistryMetadata ?? {
        ...createTokenRegistryMetadata(input.tokenRegistry),
        ...(input.tokenRegistryHash ? { sha256: input.tokenRegistryHash } : {}),
      },
    }
    : loadTokenRegistryWithMetadata(env["SWEEP_DUST_TOKEN_REGISTRY_PATH"]);
  const reloadTokenRegistry = input.reloadTokenRegistry ?? (
    input.tokenRegistry
      ? () => loadedRegistry
      : () => loadTokenRegistryWithMetadata(loadedRegistry.metadata.sourcePath, undefined, env)
  );
  const settings = scenarioSettings(scenario, env);
  const scanner = input.scanner ?? createLiveBalanceScanner({
    agentWallet: input.agentWallet,
    tokenRegistry: loadedRegistry.tokens,
    env,
  });
  const nowUnixSeconds = input.nowUnixSeconds ?? Math.floor(Date.now() / 1_000);
  const currentUnixSeconds = input.currentUnixSeconds ?? (input.nowUnixSeconds === undefined
    ? () => Math.floor(Date.now() / 1_000)
    : () => nowUnixSeconds);
  const destinationNativeBalanceBefore = scenario.sweepMode === "single-destination"
    ? await readDestinationNativeBalance(scanner, walletAddress, scenario.destinationChainId!)
    : undefined;
  if (scenario.id === customLiveExecuteScenarioId && scenario.sourceChainIds.length > 1) {
    return runSequentialCustomLiveExecute({
      env,
      scenario,
      walletAddress,
      scanner,
      statusStore: input.statusStore,
      jobStore: input.jobStore,
      agentWallet: input.agentWallet,
      tokenRegistry: loadedRegistry.tokens,
      tokenRegistryMetadata: loadedRegistry.metadata,
      reloadTokenRegistry,
      nowUnixSeconds,
      currentUnixSeconds,
      destinationNativeBalanceBefore,
    });
  }
  const reviewedPreview = await runSweepPipeline({
    mode: "quote",
    allowDemoAccount: false,
    includeRaw: false,
    waitForMfa: true,
    settings,
    nowUnixSeconds,
    scanner,
    agentWallet: input.agentWallet,
    tokenRegistry: loadedRegistry.tokens,
    tokenRegistryMetadata: loadedRegistry.metadata,
    tokenRegistryHash: loadedRegistry.metadata.sha256,
    env,
  });
  const sweepMode = explicitLiveExecuteSettingsSweepMode(settings);
  const reviewedCounts = previewStepCounts(reviewedPreview.preview, sweepMode);
  if (reviewedCounts.executableStepCount === 0) {
    throw new SweepDustError(
      "No executable sweep steps are available for the configured live execute scenario",
      "NO_EXECUTABLE_STEPS",
      {
        scenarioId: scenario.id,
        sourceChainIds: scenario.sourceChainIds,
        ...liveExecuteRouteSummary(scenario, settings),
        balanceCount: reviewedPreview.balances.length,
        ...reviewedCounts,
      },
    );
  }

  const reviewedPreviewHash = previewHash(reviewedPreview.preview);
  assertExpectedLiveExecuteHashes(env, reviewedPreviewHash, loadedRegistry.metadata.sha256);
  assertLiveExecutePlanAllowed({
    env,
    settings,
    reviewedPreview,
    reviewedPreviewHash,
    tokenRegistry: loadedRegistry.tokens,
    tokenRegistryMetadata: loadedRegistry.metadata,
    nowUnixSeconds: currentUnixSeconds(),
  });
  const sweepId = liveExecuteSweepId(scenario.id, reviewedPreviewHash);
  const destination = liveExecuteDestination(settings);
  const reservationInput: ReserveSweepExecutionInput = {
    sweepId,
    mode: "execute",
    previewIntentHash: reviewedPreviewHash,
    tokenRegistryHash: loadedRegistry.metadata.sha256,
    userAccount: walletAddress,
    sourceChainIds: settings.sourceChainIds,
    destinationChainId: destination.chainId,
    destinationSymbol: destination.symbol,
  };
  const reservation = input.jobStore.reserveExecution(reservationInput);
  assertFreshLiveExecutionReservation(reservation.duplicate);
  const executionGroupCount = buildSweepExecutionGroups(reviewedPreview.plan).length;
  const executionResult = await executeReservedLivePlan({
    sweepId,
    reservationInput,
    executionGroupCount,
    plan: reviewedPreview.plan,
    settings,
    bindingContext: liveExecuteBindingContext({
      plan: reviewedPreview.plan,
      previewHash: reviewedPreviewHash,
      tokenRegistryHash: loadedRegistry.metadata.sha256,
      nativeGasReserveUsd: settings.nativeGasReserveUsd ?? "0.50",
      maxDustUsdPerToken: settings.maxDustUsdPerToken,
      ...liveExecuteSlippage(settings),
      quoteStrategy: [...(settings.quoteStrategy ?? [])],
    }),
    currentUnixSeconds,
    jobStore: input.jobStore,
    statusStore: input.statusStore,
    agentWallet: input.agentWallet,
    scanner,
    reloadTokenRegistry,
    tokenRegistryHash: loadedRegistry.metadata.sha256,
    env,
  });
  const counts = previewStepCounts(reviewedPreview.preview, sweepMode);
  const destinationNativeBalanceAfter = executionResult.status === "completed" && scenario.sweepMode === "single-destination"
    ? await readDestinationNativeBalance(scanner, walletAddress, scenario.destinationChainId!)
    : undefined;
  const postExecutionPreviewVerification = await verifyPostExecutionPreview({
    executionStatus: executionResult.status,
    executedPlan: reviewedPreview.plan,
    settings,
    nowUnixSeconds: currentUnixSeconds(),
    scanner,
    agentWallet: input.agentWallet,
    tokenRegistry: loadedRegistry.tokens,
    tokenRegistryMetadata: loadedRegistry.metadata,
    env,
  });

  const destinationBalanceEvidence = destinationNativeBalanceVerification(
    executionResult.status,
    destinationNativeBalanceBefore,
    destinationNativeBalanceAfter,
    scenario.sweepMode === "single-destination",
  );
  const mfaCompleted = executionResult.status === "completed" &&
    input.statusStore.events(sweepId).some((event) => event.type === "awaiting_mfa");
  const repeatSubmitDuplicatePreventionVerified = executionResult.status === "completed" &&
    verifyLiveRepeatSubmitBlocked(input.jobStore, reservationInput);
  const canaryVerification = liveCanaryVerification(
    executionResult.status,
    destinationBalanceEvidence,
    postExecutionPreviewVerification,
    mfaCompleted,
    repeatSubmitDuplicatePreventionVerified,
  );

  return {
    ok: canaryVerification === "verified",
    generatedAtUnixSeconds: nowUnixSeconds,
    scenarioId: scenario.id,
    summary: {
      mode: "execute",
      execute: true,
      executionStatus: executionResult.status,
      sourceChainIds: scenario.sourceChainIds,
      ...liveExecuteRouteSummary(scenario, settings),
      tokenSymbols: reviewedPreview.balances.map((balance) => balance.symbol).sort(),
      balanceCount: reviewedPreview.balances.length,
      ...counts,
      transactionHashCount: executionResult.transactionHashes.length,
      quoteIdCount: executionResult.agentWalletQuoteIds.length,
      pollingIdCount: executionResult.pollingIds.length,
      errorCount: executionResult.errors.length,
      errorCodeCounts: safeExecutionErrorCounts(executionResult.errors),
      errorActionCounts: safeExecutionErrorActionCounts(executionResult.errors),
      estimatedFeeTotalUsd: reviewedPreview.preview.totals.estimatedFeesUsd,
      maxFeePerOperationUsd: reviewedPreview.plan.policy.maxGasAndFeesUsd,
      previewBindingVerified: true,
      activeAgentWalletBindingVerified: true,
      tokenRegistryBindingVerified: true,
      operationCountCapVerified: true,
      guardModeVerified: true,
      serviceFeeEnabled: false,
      mfaCompleted,
      repeatSubmitDuplicatePreventionVerified,
      destinationNativeBalanceVerification: destinationBalanceEvidence,
      postExecutionPreviewVerification,
      canaryVerification,
    },
  };
}

async function runSequentialCustomLiveExecute(input: {
  env: NodeJS.ProcessEnv;
  scenario: LiveExecuteScenario;
  walletAddress: HexAddress;
  scanner: BalanceScanner;
  statusStore: StatusStore;
  jobStore: SweepJobStore;
  agentWallet: LiveExecuteAgentWallet;
  tokenRegistry: TokenMetadata[];
  tokenRegistryMetadata: TokenRegistryMetadata;
  reloadTokenRegistry: () => LoadedTokenRegistry;
  nowUnixSeconds: number;
  currentUnixSeconds: () => number;
  destinationNativeBalanceBefore: NativeBalance | undefined;
}): Promise<LiveExecuteMatrixReport> {
  const tokenSymbols = new Set<string>();
  const successfulChainIds: number[] = [];
  const failedChainIds: number[] = [];
  let balanceCount = 0;
  let executableStepCount = 0;
  let dustExecutableStepCount = 0;
  let gasTopUpStepCount = 0;
  let nativeBridgeStepCount = 0;
  let estimatedFeeTotalUsd = "0";
  let skippedCount = 0;
  const skippedCodes = new Map<string, number>();
  const skippedDiagnostics = new Map<string, number>();
  const rawBalanceUnavailableReasons = new Map<string, number>();
  const rawBalanceUnavailableActions = new Map<string, number>();
  const quoteUnavailableActions = new Map<string, number>();
  const skippedSymbolCodes = new Map<string, Map<string, number>>();
  const skippedSymbolDiagnostics = new Map<string, Map<string, number>>();
  const skippedChainDiagnostics = new Map<string, Map<string, number>>();
  const transactionHashes: string[] = [];
  const quoteIds: string[] = [];
  const pollingIds: string[] = [];
  const errors: string[] = [];
  const previewHashesByChain = new Map<number, string>();
  const reviewedChains: Array<{
    chainId: number;
    settings: SweepPipelineSettings;
    reviewedPreview: SweepPipelineResult;
    reviewedPreviewHash: string;
  }> = [];
  const executedReservations: Array<{
    sweepId: string;
    reservationInput: ReserveSweepExecutionInput;
  }> = [];
  let chainExecutionCount = 0;
  let finalExecutionStatus: SweepExecutionResult["status"] = "completed";

  for (const chainId of input.scenario.sourceChainIds) {
    const chainScenario: LiveExecuteScenario = {
      ...input.scenario,
      sourceChainIds: [chainId],
    };
    const settings = scenarioSettings(chainScenario, input.env);
    const reviewedPreview = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings,
      nowUnixSeconds: input.nowUnixSeconds,
      scanner: input.scanner,
      agentWallet: input.agentWallet,
      tokenRegistry: input.tokenRegistry,
      tokenRegistryMetadata: input.tokenRegistryMetadata,
      tokenRegistryHash: input.tokenRegistryMetadata.sha256,
      env: input.env,
    });
    const counts = previewStepCounts(reviewedPreview.preview, explicitLiveExecuteSettingsSweepMode(settings));
    const reviewedPreviewHash = previewHash(reviewedPreview.preview);
    previewHashesByChain.set(chainId, reviewedPreviewHash);
    balanceCount += reviewedPreview.balances.length;
    executableStepCount += counts.executableStepCount;
    dustExecutableStepCount += counts.dustExecutableStepCount;
    gasTopUpStepCount += counts.gasTopUpStepCount;
    nativeBridgeStepCount += counts.nativeBridgeStepCount;
    estimatedFeeTotalUsd = addDecimalStrings(
      estimatedFeeTotalUsd,
      reviewedPreview.preview.totals.estimatedFeesUsd,
    );
    skippedCount += counts.skippedCount;
    mergeCountMap(skippedCodes, counts.skippedCodeCounts);
    mergeCountMap(skippedDiagnostics, counts.skippedDiagnosticCounts);
    mergeCountMap(rawBalanceUnavailableReasons, counts.rawBalanceUnavailableReasonCounts);
    mergeCountMap(rawBalanceUnavailableActions, counts.rawBalanceUnavailableNextActions);
    mergeCountMap(quoteUnavailableActions, counts.quoteUnavailableNextActions);
    mergeNestedCountMap(skippedSymbolCodes, counts.skippedSymbolCodeCounts);
    mergeNestedCountMap(skippedSymbolDiagnostics, counts.skippedSymbolDiagnosticCounts);
    mergeNestedCountMap(skippedChainDiagnostics, counts.skippedChainDiagnosticCounts);
    for (const balance of reviewedPreview.balances) {
      tokenSymbols.add(balance.symbol);
    }
    if (counts.executableStepCount === 0) {
      continue;
    }

    reviewedChains.push({
      chainId,
      settings,
      reviewedPreview,
      reviewedPreviewHash,
    });
  }

  if (executableStepCount === 0) {
    const settings = scenarioSettings(input.scenario, input.env);
    throw new SweepDustError(
      "No executable sweep steps are available for the configured live execute scenario",
      "NO_EXECUTABLE_STEPS",
      {
        scenarioId: input.scenario.id,
        sourceChainIds: input.scenario.sourceChainIds,
        ...liveExecuteRouteSummary(input.scenario, settings),
        balanceCount,
        executableStepCount,
        dustExecutableStepCount,
        gasTopUpStepCount,
        nativeBridgeStepCount,
        skippedCount,
        skippedCodeCounts: sortedCounts(skippedCodes),
        skippedDiagnosticCounts: sortedCounts(skippedDiagnostics),
        rawBalanceUnavailableReasonCounts: sortedCounts(rawBalanceUnavailableReasons),
        rawBalanceUnavailableNextActions: sortedCounts(rawBalanceUnavailableActions),
        quoteUnavailableNextActions: sortedCounts(quoteUnavailableActions),
        skippedSymbolCodeCounts: sortedNestedCounts(skippedSymbolCodes),
        skippedSymbolDiagnosticCounts: sortedNestedCounts(skippedSymbolDiagnostics),
        skippedChainDiagnosticCounts: sortedNestedCountsByNumber(skippedChainDiagnostics),
      },
    );
  }

  const aggregatePreviewHash = aggregatePreviewHashes(previewHashesByChain);
  assertExpectedLiveExecuteHashes(input.env, aggregatePreviewHash, input.tokenRegistryMetadata.sha256);
  for (const reviewedChain of reviewedChains) {
    assertLiveExecutePlanAllowed({
      env: input.env,
      settings: reviewedChain.settings,
      reviewedPreview: reviewedChain.reviewedPreview,
      reviewedPreviewHash: reviewedChain.reviewedPreviewHash,
      tokenRegistry: input.tokenRegistry,
      tokenRegistryMetadata: input.tokenRegistryMetadata,
      nowUnixSeconds: input.currentUnixSeconds(),
    });
  }
  for (const reviewedChain of reviewedChains) {
    chainExecutionCount += 1;
    const destination = liveExecuteDestination(reviewedChain.settings);
    const sweepId = liveExecuteSweepId(
      `${input.scenario.id}-${reviewedChain.chainId}`,
      reviewedChain.reviewedPreviewHash,
    );
    const reservationInput: ReserveSweepExecutionInput = {
      sweepId,
      mode: "execute",
      previewIntentHash: reviewedChain.reviewedPreviewHash,
      tokenRegistryHash: input.tokenRegistryMetadata.sha256,
      userAccount: input.walletAddress,
      sourceChainIds: reviewedChain.settings.sourceChainIds,
      destinationChainId: destination.chainId,
      destinationSymbol: destination.symbol,
    };
    const reservation = input.jobStore.reserveExecution(reservationInput);
    assertFreshLiveExecutionReservation(reservation.duplicate);
    executedReservations.push({ sweepId, reservationInput });
    const executionGroupCount = buildSweepExecutionGroups(reviewedChain.reviewedPreview.plan).length;
    const executionResult = await executeReservedLivePlan({
      sweepId,
      reservationInput,
      executionGroupCount,
      plan: reviewedChain.reviewedPreview.plan,
      settings: reviewedChain.settings,
      bindingContext: liveExecuteBindingContext({
        plan: reviewedChain.reviewedPreview.plan,
        previewHash: reviewedChain.reviewedPreviewHash,
        tokenRegistryHash: input.tokenRegistryMetadata.sha256,
        nativeGasReserveUsd: reviewedChain.settings.nativeGasReserveUsd ?? "0.50",
        maxDustUsdPerToken: reviewedChain.settings.maxDustUsdPerToken,
        ...liveExecuteSlippage(reviewedChain.settings),
        quoteStrategy: [...(reviewedChain.settings.quoteStrategy ?? [])],
      }),
      currentUnixSeconds: input.currentUnixSeconds,
      jobStore: input.jobStore,
      statusStore: input.statusStore,
      agentWallet: input.agentWallet,
      scanner: input.scanner,
      reloadTokenRegistry: input.reloadTokenRegistry,
      tokenRegistryHash: input.tokenRegistryMetadata.sha256,
      env: input.env,
    });

    transactionHashes.push(...executionResult.transactionHashes);
    quoteIds.push(...executionResult.agentWalletQuoteIds);
    pollingIds.push(...executionResult.pollingIds);
    errors.push(...executionResult.errors);
    if (executionResult.status === "completed") {
      successfulChainIds.push(reviewedChain.chainId);
      continue;
    }
    failedChainIds.push(reviewedChain.chainId);
    finalExecutionStatus = executionResult.status;
    break;
  }

  const settings = scenarioSettings(input.scenario, input.env);
  const destinationNativeBalanceAfter = finalExecutionStatus === "completed" && input.scenario.sweepMode === "single-destination"
    ? await readDestinationNativeBalance(input.scanner, input.walletAddress, input.scenario.destinationChainId!)
    : undefined;
  const postExecutionPreviewVerification = await combinePostExecutionPreviewVerifications(
    await Promise.all(reviewedChains.map((reviewedChain) => verifyPostExecutionPreview({
      executionStatus: finalExecutionStatus,
      executedPlan: reviewedChain.reviewedPreview.plan,
      settings: reviewedChain.settings,
      nowUnixSeconds: input.currentUnixSeconds(),
      scanner: input.scanner,
      agentWallet: input.agentWallet,
      tokenRegistry: input.tokenRegistry,
      tokenRegistryMetadata: input.tokenRegistryMetadata,
      env: input.env,
    }))),
  );
  const destinationBalanceEvidence = destinationNativeBalanceVerification(
    finalExecutionStatus,
    input.destinationNativeBalanceBefore,
    destinationNativeBalanceAfter,
    input.scenario.sweepMode === "single-destination",
  );
  const mfaCompleted = finalExecutionStatus === "completed" && executedReservations.length > 0 &&
    executedReservations.every(({ sweepId }) =>
      input.statusStore.events(sweepId).some((event) => event.type === "awaiting_mfa")
    );
  const repeatSubmitDuplicatePreventionVerified = finalExecutionStatus === "completed" &&
    executedReservations.length > 0 && executedReservations.every(({ reservationInput }) =>
      verifyLiveRepeatSubmitBlocked(input.jobStore, reservationInput)
    );
  const canaryVerification = liveCanaryVerification(
    finalExecutionStatus,
    destinationBalanceEvidence,
    postExecutionPreviewVerification,
    mfaCompleted,
    repeatSubmitDuplicatePreventionVerified,
  );
  return {
    ok: canaryVerification === "verified",
    generatedAtUnixSeconds: input.nowUnixSeconds,
    scenarioId: input.scenario.id,
    summary: {
      mode: "execute",
      execute: true,
      executionStatus: finalExecutionStatus,
      sourceChainIds: input.scenario.sourceChainIds,
      ...liveExecuteRouteSummary(input.scenario, settings),
      tokenSymbols: [...tokenSymbols].sort(),
      balanceCount,
      executableStepCount,
      dustExecutableStepCount,
      gasTopUpStepCount,
      nativeBridgeStepCount,
      skippedCount,
      skippedCodeCounts: sortedCounts(skippedCodes),
      skippedDiagnosticCounts: sortedCounts(skippedDiagnostics),
      rawBalanceUnavailableReasonCounts: sortedCounts(rawBalanceUnavailableReasons),
      rawBalanceUnavailableNextActions: sortedCounts(rawBalanceUnavailableActions),
      quoteUnavailableNextActions: sortedCounts(quoteUnavailableActions),
      skippedSymbolCodeCounts: sortedNestedCounts(skippedSymbolCodes),
      skippedSymbolDiagnosticCounts: sortedNestedCounts(skippedSymbolDiagnostics),
      skippedChainDiagnosticCounts: sortedNestedCountsByNumber(skippedChainDiagnostics),
      successfulChainCount: successfulChainIds.length,
      failedChainCount: failedChainIds.length,
      failedChainIds,
      chainExecutionCount,
      transactionHashCount: transactionHashes.length,
      quoteIdCount: quoteIds.length,
      pollingIdCount: pollingIds.length,
      errorCount: errors.length,
      errorCodeCounts: safeExecutionErrorCounts(errors),
      errorActionCounts: safeExecutionErrorActionCounts(errors),
      estimatedFeeTotalUsd,
      maxFeePerOperationUsd: settings.maxGasAndFeesUsd,
      previewBindingVerified: true,
      previewBindingChainCount: previewHashesByChain.size,
      activeAgentWalletBindingVerified: true,
      tokenRegistryBindingVerified: true,
      operationCountCapVerified: true,
      guardModeVerified: true,
      serviceFeeEnabled: false,
      mfaCompleted,
      repeatSubmitDuplicatePreventionVerified,
      destinationNativeBalanceVerification: destinationBalanceEvidence,
      postExecutionPreviewVerification,
      canaryVerification,
    },
  };
}

type PostExecutionPreviewVerification = "no_prior_dust_steps" | "repeated_dust_steps" | "unavailable" | "not_completed";

async function verifyPostExecutionPreview(input: {
  executionStatus: SweepExecutionResult["status"];
  executedPlan: SweepPlan;
  settings: SweepPipelineSettings;
  nowUnixSeconds: number;
  scanner: BalanceScanner;
  agentWallet: LiveExecuteAgentWallet;
  tokenRegistry: TokenMetadata[];
  tokenRegistryMetadata: TokenRegistryMetadata;
  env: NodeJS.ProcessEnv;
}): Promise<PostExecutionPreviewVerification> {
  if (input.executionStatus !== "completed") {
    return "not_completed";
  }
  const executedDustKeys = new Set(input.executedPlan.steps
    .filter((step) => step.type === "swap" || step.type === "bridge")
    .map((step) => `${step.balance.chainId}:${step.balance.token.toLowerCase()}`));
  if (executedDustKeys.size === 0) {
    return "unavailable";
  }
  try {
    const postExecutionPreview = await runSweepPipeline({
      mode: "quote",
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: true,
      settings: input.settings,
      nowUnixSeconds: input.nowUnixSeconds,
      scanner: input.scanner,
      agentWallet: input.agentWallet,
      tokenRegistry: input.tokenRegistry,
      tokenRegistryMetadata: input.tokenRegistryMetadata,
      tokenRegistryHash: input.tokenRegistryMetadata.sha256,
      env: input.env,
    });
    const repeated = postExecutionPreview.plan.steps.some((step) =>
      (step.type === "swap" || step.type === "bridge") &&
      executedDustKeys.has(`${step.balance.chainId}:${step.balance.token.toLowerCase()}`),
    );
    return repeated ? "repeated_dust_steps" : "no_prior_dust_steps";
  } catch {
    return "unavailable";
  }
}

function combinePostExecutionPreviewVerifications(
  verifications: PostExecutionPreviewVerification[],
): PostExecutionPreviewVerification {
  if (verifications.includes("repeated_dust_steps")) return "repeated_dust_steps";
  if (verifications.includes("unavailable")) return "unavailable";
  if (verifications.includes("not_completed")) return "not_completed";
  return "no_prior_dust_steps";
}
async function readDestinationNativeBalance(
  scanner: BalanceScanner,
  account: HexAddress,
  destinationChainId: number,
): Promise<NativeBalance | undefined> {
  if (!scanner.scanNativeBalances) {
    return undefined;
  }
  try {
    return (await scanner.scanNativeBalances(account, [destinationChainId]))
      .find((balance) => balance.chainId === destinationChainId);
  } catch {
    return undefined;
  }
}

function destinationNativeBalanceVerification(
  executionStatus: SweepExecutionResult["status"],
  before: NativeBalance | undefined,
  after: NativeBalance | undefined,
  required: boolean,
): "increased" | "unchanged_or_decreased" | "unavailable" | "not_completed" | "not_applicable" {
  if (executionStatus !== "completed") {
    return "not_completed";
  }
  if (!required) {
    return "not_applicable";
  }
  if (!before || !after) {
    return "unavailable";
  }
  const beforeAmountRaw = before.amountRaw;
  const afterAmountRaw = after.amountRaw;
  if (beforeAmountRaw !== undefined || afterAmountRaw !== undefined) {
    if (beforeAmountRaw === undefined || afterAmountRaw === undefined) {
      return "unavailable";
    }
    const beforeRaw = parseUint256DecimalString(beforeAmountRaw);
    const afterRaw = parseUint256DecimalString(afterAmountRaw);
    if (beforeRaw === undefined || afterRaw === undefined) {
      return "unavailable";
    }
    return afterRaw > beforeRaw ? "increased" : "unchanged_or_decreased";
  }
  return compareDecimalStrings(after.amount, before.amount) > 0
    ? "increased"
    : "unchanged_or_decreased";
}

function assertLiveExecutePlanAllowed(input: {
  env: NodeJS.ProcessEnv;
  settings: SweepPipelineSettings;
  reviewedPreview: SweepPipelineResult;
  reviewedPreviewHash: string;
  tokenRegistry: TokenMetadata[];
  tokenRegistryMetadata: TokenRegistryMetadata;
  nowUnixSeconds: number;
}): void {
  assertSignedTokenRegistryForExecute(input.tokenRegistryMetadata, input.env);
  assertTokenRegistryGovernanceForExecute(input.tokenRegistry, input.env);
  assertSweepReasoningGate({
    expectedPreviewHash: input.reviewedPreviewHash,
    preview: input.reviewedPreview.preview,
    plan: input.reviewedPreview.plan,
    tokenRegistryHash: input.tokenRegistryMetadata.sha256,
    tokenRegistryMetadata: input.tokenRegistryMetadata,
    settingsHash: previewSettingsHash(input.settings),
    nowUnixSeconds: input.nowUnixSeconds,
  });
  assertLiveExecuteOperationCountAllowed(input.env, input.reviewedPreview, input.settings);
}

function assertLiveExecuteOperationCountAllowed(
  env: NodeJS.ProcessEnv,
  reviewedPreview: SweepPipelineResult,
  settings: SweepPipelineSettings,
): void {
  const maxOperationCount = env[maxOperationCountEnv]?.trim();
  if (!maxOperationCount) {
    return;
  }
  const executableStepCount = previewStepCounts(
    reviewedPreview.preview,
    explicitLiveExecuteSettingsSweepMode(settings),
  ).executableStepCount;
  const maxAllowedOperationCount = liveExecutePositiveInteger(env, maxOperationCountEnv);
  if (executableStepCount > maxAllowedOperationCount) {
    throw new SweepDustError(
      "Live execute E2E Preview exceeds reviewed operation count cap",
      "INVARIANT_FAILED",
      {
        env: maxOperationCountEnv,
        executableStepCount,
        maxOperationCount: maxAllowedOperationCount,
      },
    );
  }
}

type LiveCanaryVerification =
  | "verified"
  | "not_completed"
  | "destination_balance_unavailable"
  | "destination_balance_not_increased"
  | "post_execution_preview_unavailable"
  | "executed_dust_still_planned"
  | "mfa_not_observed"
  | "repeat_submit_not_blocked";

function liveCanaryVerification(
  executionStatus: SweepExecutionResult["status"],
  destinationBalance: ReturnType<typeof destinationNativeBalanceVerification>,
  postExecutionPreview: PostExecutionPreviewVerification,
  mfaCompleted: boolean,
  repeatSubmitDuplicatePreventionVerified: boolean,
): LiveCanaryVerification {
  if (executionStatus !== "completed") return "not_completed";
  if (destinationBalance === "not_applicable") {
    if (postExecutionPreview === "unavailable") return "post_execution_preview_unavailable";
    if (postExecutionPreview !== "no_prior_dust_steps") return "executed_dust_still_planned";
  } else {
    if (destinationBalance === "unavailable") return "destination_balance_unavailable";
    if (destinationBalance !== "increased") return "destination_balance_not_increased";
    if (postExecutionPreview === "unavailable") return "post_execution_preview_unavailable";
    if (postExecutionPreview !== "no_prior_dust_steps") return "executed_dust_still_planned";
  }
  if (!mfaCompleted) return "mfa_not_observed";
  if (!repeatSubmitDuplicatePreventionVerified) return "repeat_submit_not_blocked";
  return "verified";
}

function verifyLiveRepeatSubmitBlocked(
  jobStore: SweepJobStore,
  reservationInput: ReserveSweepExecutionInput,
): boolean {
  try {
    return jobStore.reserveExecution(reservationInput).duplicate;
  } catch (error) {
    return error instanceof SweepDustError && error.code === "PREVIEW_INTENT_REPLAYED";
  }
}
function assertFreshLiveExecutionReservation(duplicate: boolean): void {
  if (duplicate) {
    throw new SweepDustError(
      "Controlled live execute Preview was already reserved; recover its saved status instead of submitting again",
      "PREVIEW_INTENT_REPLAYED",
    );
  }
}

function liveExecuteSweepId(scenarioId: string, reviewedPreviewHash: string): string {
  return `${scenarioId}-${reviewedPreviewHash.slice(0, 16)}`;
}

async function executeReservedLivePlan(input: {
  sweepId: string;
  reservationInput: ReserveSweepExecutionInput;
  executionGroupCount: number;
  plan: SweepPlan;
  settings: SweepPipelineSettings;
  bindingContext: AgentWalletExecuteBinding;
  currentUnixSeconds: () => number;
  jobStore: SweepJobStore;
  statusStore: StatusStore;
  agentWallet: LiveExecuteAgentWallet;
  scanner: BalanceScanner;
  reloadTokenRegistry: () => LoadedTokenRegistry;
  tokenRegistryHash: string;
  env: NodeJS.ProcessEnv;
}): Promise<SweepExecutionResult> {
  const lease = acquireSweepJobExecutionLease({
    jobStore: input.jobStore,
    sweepId: input.sweepId,
    purpose: "execution",
    currentUnixSeconds: input.currentUnixSeconds,
  });
  let stopHeartbeat: () => void = () => undefined;
  try {
    stopHeartbeat = lease.startHeartbeat();
    const jobStore = lease.jobStore;
    jobStore.update(input.sweepId, {
      status: "running",
      userAccount: input.reservationInput.userAccount,
      sourceChainIds: input.reservationInput.sourceChainIds,
      ...(input.reservationInput.destinationChainId !== undefined
        ? { destinationChainId: input.reservationInput.destinationChainId }
        : {}),
      ...(input.reservationInput.destinationSymbol !== undefined
        ? { destinationSymbol: input.reservationInput.destinationSymbol }
        : {}),
      chainExecutionTotalCount: input.executionGroupCount,
      chainExecutionCompletedCount: 0,
      chainExecutionFailedCount: 0,
      chainExecutionRemainingCount: input.executionGroupCount,
    });
    const executor = new SweepExecutor(
      lease.bindAgentWallet(input.agentWallet),
      lease.bindStatusStore(input.statusStore),
      input.scanner,
      {},
      liveExecutionCheckpointSink(jobStore, input.sweepId),
      { requireDestinationNativeBalanceBaseline: true },
      async ({ step }) => {
        const freshRegistry = assertFreshLiveExecuteTokenRegistry({
          reloadTokenRegistry: input.reloadTokenRegistry,
          expectedHash: input.tokenRegistryHash,
          env: input.env,
        });
        await assertFreshReviewedExecutionState({
          mode: "execute",
          allowDemoAccount: false,
          includeRaw: false,
          waitForMfa: true,
          settings: input.settings,
          nowUnixSeconds: input.currentUnixSeconds(),
          currentUnixSeconds: input.currentUnixSeconds,
          scanner: input.scanner,
          tokenRegistry: freshRegistry.tokens,
          tokenRegistryMetadata: freshRegistry.metadata,
          tokenRegistryHash: input.tokenRegistryHash,
          env: input.env,
        }, {
          ...input.plan,
          steps: [step],
        });
      },
    );
    const result = await executor.execute(
      input.sweepId,
      input.plan,
      input.currentUnixSeconds(),
      true,
      input.bindingContext,
    );
    persistLiveExecutionResult(jobStore, input.sweepId, result, input.executionGroupCount);
    return result;
  } finally {
    stopHeartbeat();
    lease.release();
  }
}

function assertFreshLiveExecuteTokenRegistry(input: {
  reloadTokenRegistry: () => LoadedTokenRegistry;
  expectedHash: string;
  env: NodeJS.ProcessEnv;
}): LoadedTokenRegistry {
  const fresh = input.reloadTokenRegistry();
  assertSignedTokenRegistryForExecute(fresh.metadata, input.env);
  assertTokenRegistryGovernanceForExecute(fresh.tokens, input.env);
  if (fresh.metadata.sha256 !== input.expectedHash) {
    throw new SweepDustError(
      "Current token registry no longer matches the reviewed live execute Preview",
      "PREVIEW_INTENT_INVALID",
      { check: "fresh_token_registry", reasonCode: "registry_changed" },
    );
  }
  return fresh;
}

function liveExecutionCheckpointSink(
  jobStore: SweepJobStore,
  sweepId: string,
): SweepExecutionCheckpointSink {
  return (checkpoint: SweepExecutionCheckpoint) => {
    const current = jobStore.get(sweepId);
    if (!current) {
      throw new SweepDustError("Controlled live execute checkpoint job is unavailable", "INVARIANT_FAILED");
    }
    jobStore.update(sweepId, {
      status: checkpoint.requestStatus === "AWAITING_MFA" ? "awaiting_mfa" : "running",
      quoteIds: uniqueInternalIds([...current.quoteIds, checkpoint.quoteId]),
      pollingIds: checkpoint.pollingId
        ? uniqueInternalIds([...current.pollingIds, checkpoint.pollingId])
        : current.pollingIds,
      executionAttempts: mergeSweepJobExecutionAttempt(current.executionAttempts ?? [], {
        quoteId: checkpoint.quoteId,
        phase: checkpoint.phase,
        stepType: checkpoint.stepType,
        quoteExpiresAtUnixSeconds: checkpoint.quoteExpiresAtUnixSeconds,
        ...(checkpoint.postExecutionSourceBalanceCheck
          ? { postExecutionSourceBalanceCheck: checkpoint.postExecutionSourceBalanceCheck }
          : {}),
        ...(checkpoint.postExecutionDestinationBalanceCheck
          ? { postExecutionDestinationBalanceCheck: checkpoint.postExecutionDestinationBalanceCheck }
          : {}),
        ...(checkpoint.pollingId ? { pollingId: checkpoint.pollingId } : {}),
        executionGroupChainId: checkpoint.executionGroupChainId,
        executionGroupStepCount: checkpoint.executionGroupStepCount,
      }),
    });
  };
}

function persistLiveExecutionResult(
  jobStore: SweepJobStore,
  sweepId: string,
  result: SweepExecutionResult,
  executionGroupCount: number,
): void {
  const current = jobStore.get(sweepId);
  if (!current) {
    throw new SweepDustError("Controlled live execute result job is unavailable", "INVARIANT_FAILED");
  }
  const quoteIds = uniqueInternalIds([...current.quoteIds, ...result.agentWalletQuoteIds]);
  const terminalStatus = jobStatusFromExecutionResult(
    result,
    current.status === "awaiting_mfa" ? "awaiting_mfa" : "running",
  );
  const unresolvedSubmission = terminalStatus === "failed" &&
    quoteIds.length > 0 &&
    !result.errors.includes("native_gas_top_up_not_ready");
  jobStore.update(sweepId, {
    status: unresolvedSubmission ? "running" : terminalStatus,
    transactionHashes: uniqueInternalIds([...current.transactionHashes, ...result.transactionHashes]),
    quoteIds,
    pollingIds: uniqueInternalIds([...current.pollingIds, ...result.pollingIds]),
    errors: unresolvedSubmission
      ? uniqueInternalIds([...result.errors, "agent_wallet_execution_state_uncertain"])
      : result.errors,
    ...(result.status === "completed"
      ? {
          chainExecutionTotalCount: executionGroupCount,
          chainExecutionCompletedCount: executionGroupCount,
          chainExecutionFailedCount: 0,
          chainExecutionRemainingCount: 0,
        }
      : terminalStatus === "failed" && !unresolvedSubmission
        ? {
            chainExecutionTotalCount: executionGroupCount,
            chainExecutionCompletedCount: 0,
            chainExecutionFailedCount: Math.min(1, executionGroupCount),
            chainExecutionRemainingCount: Math.max(0, executionGroupCount - 1),
          }
        : {}),
  });
}

function uniqueInternalIds<T extends string>(values: T[]): T[] {
  return [...new Set(values)];
}

function liveExecuteBindingContext(input: {
  plan: SweepPlan;
  previewHash: string;
  tokenRegistryHash: string;
  nativeGasReserveUsd: string;
  maxDustUsdPerToken: string;
  slippagePercent: string;
  maxSlippagePercent: string;
  quoteStrategy: AgentWalletExecuteBinding["quoteStrategy"];
}): AgentWalletExecuteBinding {
  const policy = input.plan.policy;
  const sweepMode = explicitPlanPolicySweepMode(policy);
  const common = {
    previewIntentHash: input.previewHash,
    tokenRegistryHash: input.tokenRegistryHash,
    executionProvider: "metamask-agent-wallet" as const,
    serviceFee: {
      enabled: false as const,
      bps: "0" as const,
      recipient: null,
      capUsd: "0" as const,
    },
    userAccount: policy.userAccount,
    recipient: policy.recipient,
    sweepMode,
    policyExpiresAtUnixSeconds: policy.expiry.validUntilUnixSeconds,
    sourceChainIds: [...policy.sourceChainIds],
    nativeGasFundingChainIds: [...policy.nativeGasFundingChainIds],
    tokenPermissions: policy.tokenPermissions.map((permission) => ({
      chainId: permission.chainId,
      token: permission.token,
      maxAmountRaw: permission.maxAmountRaw.toString(),
      maxUsdValue: permission.maxUsdValue,
    })),
    nativeGasReserveUsd: input.nativeGasReserveUsd,
    maxTotalSweepUsd: policy.maxTotalSweepUsd,
    maxDustUsdPerToken: input.maxDustUsdPerToken,
    maxGasAndFeesUsd: policy.maxGasAndFeesUsd,
    allowUneconomicSwaps: policy.allowUneconomicSwaps === true,
    slippagePercent: input.slippagePercent,
    maxSlippagePercent: input.maxSlippagePercent,
    quoteStrategy: [...input.quoteStrategy],
  };
  if (policy.sweepMode === "per-chain-native") {
    return { ...common, sweepMode: "per-chain-native" };
  }
  return {
    ...common,
    sweepMode: "single-destination",
    destinationChainId: policy.destinationChainId,
    destinationAsset: policy.destinationAsset,
    destinationSymbol: policy.destinationSymbol,
  };
}

function safeExecutionErrorCounts(errors: string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const error of errors) {
    const code = safeExecutionErrorCode(error);
    counts[code] = (counts[code] ?? 0) + 1;
  }
  return counts;
}

function safeExecutionErrorActionCounts(errors: string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const error of errors) {
    const action = safeExecutionErrorAction(error);
    counts[action] = (counts[action] ?? 0) + 1;
  }
  return counts;
}

function safeExecutionErrorAction(error: string): string {
  const code = safeExecutionErrorCode(error);
  switch (code) {
    case "native_gas_top_up_not_ready":
      return "fund_native_gas_top_up";
    case "insufficient_native_gas":
      return "fund_source_native_gas";
    case "agent_wallet_policy_rejected":
      return "review_policy_binding";
    case "agent_wallet_policy_evaluation_failed":
      return "retry_policy_evaluation";
    case "agent_wallet_quote_expired":
      return "refresh_preview_and_quote";
    case "agent_wallet_mfa_rejected":
      return "operator_rejected_mfa";
    case "agent_wallet_mfa_expired":
      return "rerun_with_fresh_mfa";
    case "agent_wallet_mfa_not_emitted":
      return "inspect_agent_wallet_mfa_surface";
    case "agent_wallet_user_cancelled":
      return "operator_cancelled_wallet_request";
    case "agent_wallet_execute_handle_missing":
      return "inspect_agent_wallet_execute_surface";
    case "agent_wallet_backend_auth_refresh_failed":
    case "agent_wallet_unavailable":
      return "refresh_agent_wallet_session";
    case "agent_wallet_route_unsupported":
      return "choose_supported_route";
    case "redacted_execution_error":
    case "agent_wallet_execution_failed":
    default:
      return "inspect_agent_wallet_execute_surface";
  }
}
function safeExecutionErrorCode(error: string): string {
  if (error === "native_gas_top_up_not_ready") {
    return error;
  }
  if (error === "insufficient_native_gas") {
    return error;
  }
  if (error === "agent_wallet_execution_failed") {
    return error;
  }
  if (
    error === "agent_wallet_policy_rejected" ||
    error === "agent_wallet_policy_evaluation_failed" ||
    error === "agent_wallet_quote_expired" ||
    error === "agent_wallet_mfa_rejected" ||
    error === "agent_wallet_mfa_expired" ||
    error === "agent_wallet_mfa_not_emitted" ||
    error === "agent_wallet_user_cancelled" ||
    error === "agent_wallet_execute_handle_missing" ||
    error === "agent_wallet_backend_auth_refresh_failed" ||
    error === "agent_wallet_unavailable" ||
    error === "agent_wallet_route_unsupported"
  ) {
    return error;
  }
  if (error === "Missing polling id for MFA request") {
    return "agent_wallet_execute_handle_missing";
  }
  if (containsUnsafeLogText(error)) {
    return "redacted_execution_error";
  }
  return "agent_wallet_execution_failed";
}

function previewStepCounts(preview: {
  steps: Array<{ type: string }>;
  skipped: Array<Pick<SkipReason, "chainId" | "code" | "reason" | "symbol">>;
}, sweepMode: SweepMode): {
  executableStepCount: number;
  dustExecutableStepCount: number;
  gasTopUpStepCount: number;
  nativeBridgeStepCount: number;
  skippedCount: number;
  skippedCodeCounts: Record<string, number>;
  skippedDiagnosticCounts: Record<string, number>;
  rawBalanceUnavailableReasonCounts: Record<string, number>;
  rawBalanceUnavailableNextActions: Record<string, number>;
  quoteUnavailableNextActions: Record<string, number>;
  skippedSymbolCodeCounts: Record<string, Record<string, number>>;
  skippedSymbolDiagnosticCounts: Record<string, Record<string, number>>;
  skippedChainDiagnosticCounts: Record<string, Record<string, number>>;
} {
  return {
    executableStepCount: preview.steps.length,
    dustExecutableStepCount: preview.steps.filter((step) =>
      step.type === "swap" || step.type === "bridge"
    ).length,
    gasTopUpStepCount: preview.steps.filter((step) =>
      step.type === "gas_top_up"
    ).length,
    nativeBridgeStepCount: preview.steps.filter((step) =>
      step.type === "native_bridge"
    ).length,
    skippedCount: preview.skipped.length,
    skippedCodeCounts: skippedCodeCounts(preview.skipped),
    skippedDiagnosticCounts: skippedDiagnosticCounts(preview.skipped),
    rawBalanceUnavailableReasonCounts: rawBalanceUnavailableReasonCounts(preview.skipped),
    rawBalanceUnavailableNextActions: rawBalanceUnavailableNextActions(rawBalanceUnavailableReasonCounts(preview.skipped)),
    quoteUnavailableNextActions: quoteUnavailableNextActions(skippedDiagnosticCounts(preview.skipped), sweepMode),
    skippedSymbolCodeCounts: skippedSymbolCodeCounts(preview.skipped),
    skippedSymbolDiagnosticCounts: skippedSymbolDiagnosticCounts(preview.skipped),
    skippedChainDiagnosticCounts: skippedChainDiagnosticCounts(preview.skipped),
  };
}

function rawBalanceUnavailableNextActions(reasonCounts: Record<string, number>): Record<string, number> {
  const actions = new Map<string, number>();
  for (const [reason, count] of Object.entries(reasonCounts)) {
    for (const action of rawBalanceUnavailableNextAction(reason)) {
      actions.set(action, (actions.get(action) ?? 0) + count);
    }
  }
  return sortedCounts(actions);
}

function rawBalanceUnavailableNextAction(reason: string): string[] {
  switch (reason) {
    case "decimalsUnavailable":
      return ["configure_readonly_token_metadata_or_discovery"];
    case "decimalsAndBalanceOfUnavailable":
      return ["configure_readonly_token_metadata_or_discovery", "configure_readonly_balanceof_or_discovery"];
    case "balanceOfUnavailable":
    case "displayedAmountRoundsToZero":
    case "readOnlyRawBalanceUnavailable":
      return ["configure_readonly_balanceof_or_discovery"];
    case "deferredUntilQuote":
      return ["select_token_and_run_quote_preview"];
    case "metadataResolverUnavailable":
    default:
      return ["configure_readonly_metadata_resolver"];
  }
}

function rawBalanceUnavailableReasonCounts(skipped: Array<Pick<SkipReason, "code" | "reason">>): Record<string, number> {
  const counts = new Map<string, number>();
  for (const item of skipped) {
    if (skippedDiagnosticCode(item) !== "balance_raw_unavailable") {
      continue;
    }
    const bucket = rawBalanceUnavailableReasonBucket(item.reason);
    counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
  }
  return sortedCounts(counts);
}

function rawBalanceUnavailableReasonBucket(reason: string): string {
  const normalized = reason.toLowerCase();
  if (normalized.includes("decimals and balanceof unavailable")) return "decimalsAndBalanceOfUnavailable";
  if (normalized.includes("decimals unavailable")) return "decimalsUnavailable";
  if (normalized.includes("balanceof unavailable")) return "balanceOfUnavailable";
  if (normalized.includes("metadata resolver unavailable")) return "metadataResolverUnavailable";
  if (normalized.includes("rounds to zero")) return "displayedAmountRoundsToZero";
  if (normalized.includes("deferred until quote preview")) return "deferredUntilQuote";
  return "readOnlyRawBalanceUnavailable";
}

function quoteUnavailableNextActions(diagnosticCounts: Record<string, number>, sweepMode: SweepMode): Record<string, number> {
  const actions = new Map<string, number>();
  for (const [diagnostic, count] of Object.entries(diagnosticCounts)) {
    const action = quoteUnavailableNextAction(diagnostic, sweepMode);
    if (!action) {
      continue;
    }
    actions.set(action, (actions.get(action) ?? 0) + count);
  }
  return sortedCounts(actions);
}

function quoteUnavailableNextAction(diagnostic: string, sweepMode: SweepMode): string | undefined {
  const sameChainAction = sweepMode === "per-chain-native" ? "retry_source_native_quote_or_leave_dust" : undefined;
  switch (diagnostic) {
    case "quote_not_requested":
      return "select_single_destination_chain_for_quotes";
    case "no_quote_agent_wallet_unavailable":
      return "refresh_agent_wallet_session";
    case "no_quote_agent_wallet_timeout":
    case "no_quote_agent_wallet_rate_limited":
      return "retry_readonly_preview";
    case "no_quote_route_unsupported":
      return sameChainAction ?? "choose_supported_destination_or_leave_dust";
    case "no_quote_liquidity_unavailable":
    case "no_quote_agent_wallet_identity_unverified":
      return sameChainAction ?? "choose_different_destination_or_leave_dust";
    case "no_quote_agent_wallet_validation_failed":
    case "no_quote_agent_wallet_option_validation_failed":
    case "no_quote_agent_wallet_output_validation_failed":
      return "inspect_agent_wallet_quote_parameters";
    case "no_quote_agent_wallet_candidate_set_validation_failed":
      return "retry_readonly_preview";
    case "no_quote_agent_wallet_fee_validation_failed":
    case "no_quote_agent_wallet_fee_usd_validation_failed":
    case "no_quote_agent_wallet_network_fee_validation_failed":
    case "no_quote_agent_wallet_network_fee_amount_validation_failed":
    case "no_quote_agent_wallet_network_fee_symbol_validation_failed":
    case "no_quote_agent_wallet_network_fee_shape_validation_failed":
    case "no_quote_agent_wallet_gas_breakdown_validation_failed":
    case "no_quote_agent_wallet_fee_token_validation_failed":
      return "inspect_agent_wallet_fee_shape";
    case "no_quote_agent_wallet_slippage_validation_failed":
      return "rerun_preview_with_reviewed_slippage";
    case "no_quote_agent_wallet_route_validation_failed":
      return sameChainAction ?? "choose_different_destination_or_leave_dust";
    case "no_quote_agent_wallet_amount_validation_failed":
    case "no_quote_agent_wallet_source_amount_validation_failed":
      return "raise_min_dust_or_leave_dust";
    case "no_quote_agent_wallet_destination_amount_validation_failed":
      return sameChainAction ?? "choose_different_destination_or_leave_dust";
    case "no_quote_agent_wallet_token_validation_failed":
      return sameChainAction ?? "choose_different_destination_or_leave_dust";
    case "no_quote_agent_wallet_quote_expired":
      return "rerun_preview_with_fresh_quotes";
    case "no_quote_agent_wallet_quote_handle_missing":
    case "no_quote_agent_wallet_command_exception":
    case "no_quote_agent_wallet_command_failed":
      return "inspect_agent_wallet_quote_surface";
    case "no_quote_insufficient_native_gas":
      return "fund_native_gas_for_quote";
    case "no_quote_unavailable":
    case "no_quote_agent_wallet_failed":
      return "inspect_agent_wallet_quote_surface";
    default:
      return undefined;
  }
}
function skippedCodeCounts(skipped: Array<{ code: string }>): Record<string, number> {
  const counts = new Map<string, number>();
  for (const item of skipped) {
    counts.set(item.code, (counts.get(item.code) ?? 0) + 1);
  }
  return Object.fromEntries([...counts.entries()].sort(([left], [right]) => left.localeCompare(right)));
}

function mergeCountMap(target: Map<string, number>, addition: Record<string, number>): void {
  for (const [key, value] of Object.entries(addition)) {
    target.set(key, (target.get(key) ?? 0) + value);
  }
}

function mergeNestedCountMap(
  target: Map<string, Map<string, number>>,
  addition: Record<string, Record<string, number>>,
): void {
  for (const [outerKey, counts] of Object.entries(addition)) {
    const targetCounts = target.get(outerKey) ?? new Map<string, number>();
    mergeCountMap(targetCounts, counts);
    target.set(outerKey, targetCounts);
  }
}

function sortedCounts(counts: Map<string, number>): Record<string, number> {
  return Object.fromEntries([...counts.entries()].sort(([left], [right]) => left.localeCompare(right)));
}

function aggregatePreviewHashes(input: Map<number, string>): string {
  return createHash("sha256")
    .update(JSON.stringify([...input.entries()].sort(([left], [right]) => left - right)))
    .digest("hex");
}

function sortedNestedCounts(counts: Map<string, Map<string, number>>): Record<string, Record<string, number>> {
  return Object.fromEntries([...counts.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => [key, sortedCounts(value)]));
}

function sortedNestedCountsByNumber(counts: Map<string, Map<string, number>>): Record<string, Record<string, number>> {
  return Object.fromEntries([...counts.entries()]
    .sort(([left], [right]) => Number(left) - Number(right))
    .map(([key, value]) => [key, sortedCounts(value)]));
}

function skippedSymbolCodeCounts(skipped: Array<{ code: string; symbol: string }>): Record<string, Record<string, number>> {
  const counts = new Map<string, Map<string, number>>();
  for (const item of skipped) {
    const symbol = safeSummarySymbol(item.symbol);
    if (!symbol) {
      continue;
    }
    const symbolCounts = counts.get(symbol) ?? new Map<string, number>();
    symbolCounts.set(item.code, (symbolCounts.get(item.code) ?? 0) + 1);
    counts.set(symbol, symbolCounts);
  }
  return Object.fromEntries([...counts.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([symbol, codeCounts]) => [
      symbol,
      Object.fromEntries([...codeCounts.entries()].sort(([left], [right]) => left.localeCompare(right))),
    ]));
}

function skippedSymbolDiagnosticCounts(
  skipped: Array<{ code: Parameters<typeof skippedDiagnosticCode>[0]["code"]; reason: string; symbol: string }>,
): Record<string, Record<string, number>> {
  const counts = new Map<string, Map<string, number>>();
  for (const item of skipped) {
    const symbol = safeSummarySymbol(item.symbol);
    if (!symbol) {
      continue;
    }
    const diagnostic = skippedDiagnosticCode(item);
    const symbolCounts = counts.get(symbol) ?? new Map<string, number>();
    symbolCounts.set(diagnostic, (symbolCounts.get(diagnostic) ?? 0) + 1);
    counts.set(symbol, symbolCounts);
  }
  return Object.fromEntries([...counts.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([symbol, diagnosticCounts]) => [
      symbol,
      Object.fromEntries([...diagnosticCounts.entries()].sort(([left], [right]) => left.localeCompare(right))),
    ]));
}

function skippedChainDiagnosticCounts(
  skipped: Array<{ chainId: number; code: Parameters<typeof skippedDiagnosticCode>[0]["code"]; reason: string }>,
): Record<string, Record<string, number>> {
  const counts = new Map<string, Map<string, number>>();
  for (const item of skipped) {
    if (!Number.isSafeInteger(item.chainId) || item.chainId <= 0) {
      continue;
    }
    const chainId = String(item.chainId);
    const diagnostic = skippedDiagnosticCode(item);
    const chainCounts = counts.get(chainId) ?? new Map<string, number>();
    chainCounts.set(diagnostic, (chainCounts.get(diagnostic) ?? 0) + 1);
    counts.set(chainId, chainCounts);
  }
  return Object.fromEntries([...counts.entries()]
    .sort(([left], [right]) => Number(left) - Number(right))
    .map(([chainId, diagnosticCounts]) => [
      chainId,
      Object.fromEntries([...diagnosticCounts.entries()].sort(([left], [right]) => left.localeCompare(right))),
    ]));
}

function safeSummarySymbol(symbol: string): string | undefined {
  const safe = symbol.trim().replace(/[^\w.-]/g, "").slice(0, 24);
  return safe.length > 0 ? safe : undefined;
}

function assertLiveExecuteEnv(env: NodeJS.ProcessEnv): void {
  if (env["SWEEP_DUST_LIVE_EXECUTE_CONSENT"] !== liveExecuteConsent) {
    throw new SweepDustError(
      "Live execute E2E requires SWEEP_DUST_LIVE_EXECUTE_CONSENT=EXECUTE_REAL_SWAPS",
      "INVARIANT_FAILED",
      { env: "SWEEP_DUST_LIVE_EXECUTE_CONSENT" },
    );
  }
  if ((env["SWEEP_DUST_STORAGE_KIND"] ?? "").trim().toLowerCase() !== "sqlite") {
    throw new SweepDustError("Live execute E2E requires SWEEP_DUST_STORAGE_KIND=sqlite", "INVARIANT_FAILED", {
      env: "SWEEP_DUST_STORAGE_KIND",
    });
  }
  expectedLiveExecuteHash(env, expectedPreviewHashEnv);
  expectedLiveExecuteHash(env, expectedTokenRegistryHashEnv);
  if (env[maxOperationCountEnv]?.trim()) {
    liveExecutePositiveInteger(env, maxOperationCountEnv);
  }
  assertStorageHardeningForExecution({
    statePath: env["SWEEP_DUST_STATE_PATH"] ?? ".sweep-dust/state.json",
    jobLogPath: env["SWEEP_DUST_JOB_LOG_PATH"] ?? ".sweep-dust/jobs.jsonl",
    auditLogPath: env["SWEEP_DUST_AUDIT_LOG_PATH"] ?? ".sweep-dust/audit.jsonl",
    sqlitePath: env["SWEEP_DUST_SQLITE_PATH"] ?? ".sweep-dust/state.sqlite",
  }, env);
}

function expectedLiveExecuteHash(env: NodeJS.ProcessEnv, key: string): string {
  const value = env[key]?.trim();
  if (!value) {
    throw new SweepDustError("Live execute E2E requires reviewed hash binding", "INVARIANT_FAILED", {
      env: key,
    });
  }
  return value;
}

function assertExpectedLiveExecuteHashes(
  env: NodeJS.ProcessEnv,
  actualPreviewHash: string,
  actualTokenRegistryHash: string,
): void {
  const expectedPreviewHash = expectedLiveExecuteHash(env, expectedPreviewHashEnv);
  if (expectedPreviewHash !== actualPreviewHash) {
    throw new SweepDustError(`Live execute reviewed preview hash does not match expected preview hash: expected ${expectedPreviewHash}, actual ${actualPreviewHash}`, "INVARIANT_FAILED", {
      env: expectedPreviewHashEnv,
      check: "previewHash",
      actualPreviewHash,
    });
  }
  const expectedTokenRegistryHash = expectedLiveExecuteHash(env, expectedTokenRegistryHashEnv);
  if (expectedTokenRegistryHash !== actualTokenRegistryHash) {
    throw new SweepDustError("Live execute token registry hash does not match expected token registry hash", "INVARIANT_FAILED", {
      env: expectedTokenRegistryHashEnv,
      check: "tokenRegistryHash",
      actualTokenRegistryHash,
    });
  }
}

function expectedWallet(env: NodeJS.ProcessEnv): HexAddress {
  const value = env["SWEEP_DUST_LIVE_EXECUTE_EXPECTED_WALLET"];
  if (!value || !evmAddressPattern.test(value)) {
    throw new SweepDustError(
      "Live execute E2E requires SWEEP_DUST_LIVE_EXECUTE_EXPECTED_WALLET",
      "INVARIANT_FAILED",
      { env: "SWEEP_DUST_LIVE_EXECUTE_EXPECTED_WALLET" },
    );
  }
  return value as HexAddress;
}

function liveExecuteScenario(env: NodeJS.ProcessEnv): LiveExecuteScenario {
  const scenarioId = env["SWEEP_DUST_LIVE_EXECUTE_SCENARIO_ID"];
  if (scenarioId !== customLiveExecuteScenarioId) {
    throw new SweepDustError("Unsupported or missing live execute scenario id", "INVARIANT_FAILED", {
      env: "SWEEP_DUST_LIVE_EXECUTE_SCENARIO_ID",
      supportedScenarioIds: liveExecuteScenarioIds,
    });
  }
  return customLiveExecuteScenario(env);
}

function customLiveExecuteScenario(env: NodeJS.ProcessEnv): LiveExecuteScenario {
  const sweepMode = liveExecuteSweepMode(env);
  const sourceChains = env["SWEEP_DUST_LIVE_EXECUTE_SOURCE_CHAINS"]?.trim();
  const destinationChain = env["SWEEP_DUST_LIVE_EXECUTE_DESTINATION_CHAIN"]?.trim();
  const destinationSymbol = env["SWEEP_DUST_LIVE_EXECUTE_DESTINATION_SYMBOL"]?.trim();
  if (!sourceChains || (sweepMode === "single-destination" && (!destinationChain || !destinationSymbol))) {
    throw new SweepDustError("Custom live execute route requires explicit source chains and destination only for single-destination sweeps", "INVARIANT_FAILED", {
      env: sweepMode === "single-destination"
        ? ["SWEEP_DUST_LIVE_EXECUTE_SOURCE_CHAINS", "SWEEP_DUST_LIVE_EXECUTE_DESTINATION_CHAIN", "SWEEP_DUST_LIVE_EXECUTE_DESTINATION_SYMBOL"]
        : ["SWEEP_DUST_LIVE_EXECUTE_SOURCE_CHAINS"],
      sweepMode,
    });
  }
  const scenario: LiveExecuteScenario = {
    id: customLiveExecuteScenarioId,
    sweepMode,
    sourceChainIds: parseSupportedSourceChainSelection(
      sourceChains.split(",").map((part) => part.trim()),
      SUPPORTED_CHAIN_IDS,
      "SWEEP_DUST_LIVE_EXECUTE_SOURCE_CHAINS",
    ),
  };
  if (sweepMode === "single-destination") {
    scenario.destinationChainId = parseSupportedChainId(destinationChain!, "SWEEP_DUST_LIVE_EXECUTE_DESTINATION_CHAIN");
    scenario.destinationSymbol = liveExecuteDestinationSymbol(scenario.destinationChainId, destinationSymbol!);
  }
  return scenario;
}

function scenarioSettings(scenario: LiveExecuteScenario, env: NodeJS.ProcessEnv): SweepPipelineSettings {
  const minDustUsdPerToken = env["SWEEP_DUST_LIVE_EXECUTE_MIN_DUST_USD"]
    ? cappedLiveDecimal(env, "SWEEP_DUST_LIVE_EXECUTE_MIN_DUST_USD")
    : "0";
  const maxDustUsdPerToken = cappedLiveDecimal(
    env,
    "SWEEP_DUST_LIVE_EXECUTE_MAX_DUST_USD",
    maxAllowedLiveExecutePerTokenUsd,
  );
  const maxTotalSweepUsd = maxAllowedLiveExecuteDerivedTotalUsd;
  const maxGasAndFeesUsd = cappedLiveDecimal(
    env,
    liveExecuteFeePerOperationUsdEnvName(),
    maxAllowedLiveExecuteFeeReserveUsd,
  );
  const nativeGasReserveUsd = env["SWEEP_DUST_LIVE_EXECUTE_NATIVE_GAS_RESERVE_USD"]
    ? cappedLiveDecimal(
      env,
      "SWEEP_DUST_LIVE_EXECUTE_NATIVE_GAS_RESERVE_USD",
      maxAllowedLiveExecuteFeeReserveUsd,
    )
    : undefined;
  const common = {
    sourceChainIds: scenario.sourceChainIds,
    nativeGasFundingChainIds: SUPPORTED_CHAINS.map((chain) => chain.chainId),
    minDustUsdPerToken,
    maxDustUsdPerToken,
    minNetProfitUsd: env["SWEEP_DUST_LIVE_EXECUTE_MIN_NET_USD"]
      ? liveDecimal(env, "SWEEP_DUST_LIVE_EXECUTE_MIN_NET_USD")
      : "0",
    maxTotalSweepUsd,
    maxGasAndFeesUsd,
    allowUneconomicSwaps: env["SWEEP_DUST_ALLOW_UNECONOMIC_SWAPS"] === "true",
    ...(nativeGasReserveUsd ? { nativeGasReserveUsd } : {}),
    riskMode: liveRiskMode(env),
  };
  if (scenario.sweepMode === "per-chain-native") {
    return {
      ...common,
      sweepMode: "per-chain-native",
    };
  }
  return {
    ...common,
    sweepMode: "single-destination",
    destinationChainId: scenario.destinationChainId!,
    destinationSymbol: scenario.destinationSymbol!,
  };
}

function liveExecuteDestinationSymbol(destinationChainId: number, destinationSymbol: string): string {
  const expectedSymbol = nativeSymbolForChainId(destinationChainId);
  const normalizedSymbol = destinationSymbol.trim().toUpperCase();
  if (normalizedSymbol !== expectedSymbol.toUpperCase()) {
    throw new SweepDustError(
      "SWEEP_DUST_LIVE_EXECUTE_DESTINATION_SYMBOL must match the selected destination chain native token",
      "INVARIANT_FAILED",
      {
        env: "SWEEP_DUST_LIVE_EXECUTE_DESTINATION_SYMBOL",
        destinationChainId,
        expectedSymbol,
      },
    );
  }
  return expectedSymbol;
}

function liveExecuteFeePerOperationUsdEnvName(): string {
  return "SWEEP_DUST_LIVE_EXECUTE_MAX_FEE_PER_OPERATION_USD";
}

function liveExecuteSweepMode(env: NodeJS.ProcessEnv): SweepMode {
  const value = env["SWEEP_DUST_SWEEP_MODE"]?.trim();
  if (!value) {
    throw new SweepDustError("Live execute requires explicit SWEEP_DUST_SWEEP_MODE", "INVARIANT_FAILED", {
      env: "SWEEP_DUST_SWEEP_MODE",
    });
  }
  if (value === "single-destination" || value === "per-chain-native") {
    return value;
  }
  throw new SweepDustError("SWEEP_DUST_SWEEP_MODE must be single-destination or per-chain-native", "INVARIANT_FAILED", {
    env: "SWEEP_DUST_SWEEP_MODE",
  });
}

function liveRiskMode(env: NodeJS.ProcessEnv): "safe-only" | "include-unknown" {
  const value = env["SWEEP_DUST_RISK_MODE"]?.trim() ?? "include-unknown";
  if (value === "safe-only" || value === "include-unknown") {
    return value;
  }
  throw new SweepDustError("SWEEP_DUST_RISK_MODE must be safe-only or include-unknown", "INVARIANT_FAILED", {
    env: "SWEEP_DUST_RISK_MODE",
  });
}

function cappedLiveDecimal(
  env: NodeJS.ProcessEnv,
  key: string,
  maxAllowedLiveExecuteUsd: string = maxAllowedLiveExecuteFeeReserveUsd,
): string {
  const value = liveDecimal(env, key);
  if (compareDecimalStrings(value, maxAllowedLiveExecuteUsd) > 0) {
    throw new SweepDustError("Live execute E2E cap is above the maximum allowed value", "INVARIANT_FAILED", {
      env: key,
      value,
      maxAllowedLiveExecuteUsd,
    });
  }
  return value;
}

function liveDecimal(env: NodeJS.ProcessEnv, key: string): string {
  const value = env[key];
  if (!value || value.length > maxLiveExecuteDecimalLength || !/^\d+(?:\.\d+)?$/.test(value)) {
    throw new SweepDustError("Live execute E2E requires a non-negative decimal env value", "INVARIANT_FAILED", {
      env: key,
    });
  }
  return value;
}

function liveExecutePositiveInteger(env: NodeJS.ProcessEnv, key: string): number {
  const value = env[key]?.trim();
  if (!value || value.length > 9 || !/^[1-9]\d*$/.test(value)) {
    throw new SweepDustError("Live execute E2E requires a positive integer env value", "INVARIANT_FAILED", {
      env: key,
    });
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new SweepDustError("Live execute E2E requires a positive integer env value", "INVARIANT_FAILED", {
      env: key,
    });
  }
  return parsed;
}

export function liveExecuteJsonReplacer(_key: string, value: unknown): unknown {
  return typeof value === "bigint" ? value.toString() : value;
}

export function formatLiveExecuteMatrixFatalError(error: unknown): {
  ok: false;
  code: "LIVE_EXECUTE_MATRIX_FAILED";
  message: string;
  details?: Record<string, unknown>;
} {
  const previewBindingMismatch = isSafePreviewBindingMismatch(error);
  const message = previewBindingMismatch
    ? "Live execute preview binding no longer matches. Run a fresh Preview before retrying."
    : error instanceof Error ? safeFailureMessage(error.message) : "Unknown live execute matrix failure";
  const details = safeFatalDetails(error);
  return {
    ok: false,
    code: "LIVE_EXECUTE_MATRIX_FAILED",
    message,
    ...(details ? { details } : {}),
  };
}

function isSafePreviewBindingMismatch(error: unknown): boolean {
  if (!(error instanceof SweepDustError)) {
    return false;
  }
  if (error.code !== "INVARIANT_FAILED" && error.code !== "PREVIEW_INTENT_INVALID") {
    return false;
  }
  return error.details["check"] === "previewHash" &&
    error.details["env"] === expectedPreviewHashEnv;
}

function isSafeExpectedWalletMismatch(error: unknown): boolean {
  if (!(error instanceof SweepDustError) || error.code !== "INVARIANT_FAILED") {
    return false;
  }
  return error.message === "Live execute expected wallet does not match Agent Wallet address" &&
    typeof error.details["expectedWalletAddress"] === "string" &&
    typeof error.details["walletAddress"] === "string";
}

function isSafeOperationCountCapExceeded(error: unknown): error is SweepDustError {
  if (!(error instanceof SweepDustError) || error.code !== "INVARIANT_FAILED") {
    return false;
  }
  return error.message === "Live execute E2E Preview exceeds reviewed operation count cap" &&
    error.details["env"] === maxOperationCountEnv &&
    typeof error.details["executableStepCount"] === "number" &&
    typeof error.details["maxOperationCount"] === "number";
}

function safeFatalDetails(error: unknown): Record<string, unknown> | undefined {
  if (isSafePreviewBindingMismatch(error)) {
    return {
      category: "preview_hash_mismatch",
      action: "retry_readonly_preview",
    };
  }
  if (isSafeExpectedWalletMismatch(error)) {
    return {
      category: "expected_wallet_mismatch",
      action: "select_expected_agent_wallet_or_create_fresh_preview_session",
    };
  }
  if (isSafeOperationCountCapExceeded(error)) {
    return {
      category: "operation_count_cap_exceeded",
      action: "refine_preview_to_reviewed_operation_count",
      executableStepCount: numberField(error.details, "executableStepCount"),
      maxOperationCount: numberField(error.details, "maxOperationCount"),
    };
  }
  if (!(error instanceof SweepDustError) || error.code !== "NO_EXECUTABLE_STEPS") {
    return undefined;
  }
  const details = error.details;
  const scenarioId = stringField(details, "scenarioId");
  if (!scenarioId || !liveExecuteScenarioIds.includes(scenarioId)) {
    return undefined;
  }
  const sweepMode = sweepModeField(details, "sweepMode");
  if (!sweepMode) {
    return undefined;
  }
  const destinationSymbol = stringField(details, "destinationSymbol");
  const sourceChainIds = numberArrayField(details, "sourceChainIds");
  const safeSkippedDiagnosticCounts = skippedDiagnosticCountsField(details, "skippedDiagnosticCounts");
  const safeDetails: Record<string, unknown> = {
    scenarioId,
    sweepMode,
    sourceChainIds,
    balanceCount: numberField(details, "balanceCount"),
    executableStepCount: numberField(details, "executableStepCount"),
    dustExecutableStepCount: numberField(details, "dustExecutableStepCount"),
    gasTopUpStepCount: numberField(details, "gasTopUpStepCount"),
    nativeBridgeStepCount: numberField(details, "nativeBridgeStepCount"),
    skippedCount: numberField(details, "skippedCount"),
    skippedCodeCounts: skippedCodeCountsField(details, "skippedCodeCounts"),
    skippedDiagnosticCounts: safeSkippedDiagnosticCounts,
    skippedSymbolCodeCounts: skippedSymbolCodeCountsField(details, "skippedSymbolCodeCounts"),
    skippedSymbolDiagnosticCounts: skippedSymbolDiagnosticCountsField(details, "skippedSymbolDiagnosticCounts"),
    skippedChainDiagnosticCounts: skippedChainDiagnosticCountsField(details, "skippedChainDiagnosticCounts"),
  };
  if (sweepMode === "single-destination") {
    safeDetails.destinationChainId = numberField(details, "destinationChainId");
    safeDetails.destinationSymbol = destinationSymbol;
  }
  if (
    sourceChainIds.length === 0 ||
    (sweepMode === "single-destination" && (typeof safeDetails.destinationChainId !== "number" || !destinationSymbol)) ||
    Object.values(safeDetails).some((value) => value === undefined)
  ) {
    return undefined;
  }
  const rawBalanceReasonCounts = rawBalanceUnavailableReasonCountsField(details, "rawBalanceUnavailableReasonCounts")
    ?? legacyRawBalanceUnavailableReasonCounts(safeSkippedDiagnosticCounts ?? {});
  const rawBalanceActions = actionCountsField(details, "rawBalanceUnavailableNextActions", [
    "configure_readonly_token_metadata_or_discovery",
    "configure_readonly_balanceof_or_discovery",
    "configure_readonly_metadata_resolver",
  ]) ?? rawBalanceUnavailableNextActions(rawBalanceReasonCounts);
  const quoteActions = actionCountsField(details, "quoteUnavailableNextActions", [
    "select_single_destination_chain_for_quotes",
    "refresh_agent_wallet_session",
    "retry_readonly_preview",
    "retry_source_native_quote_or_leave_dust",
    "choose_supported_destination_or_leave_dust",
    "choose_different_destination_or_leave_dust",
    "fund_native_gas_for_quote",
    "inspect_agent_wallet_quote_parameters",
    "inspect_agent_wallet_quote_surface",
  ]) ?? quoteUnavailableNextActions(safeSkippedDiagnosticCounts ?? {}, sweepMode);
  if (Object.keys(rawBalanceReasonCounts).length > 0) {
    safeDetails.rawBalanceUnavailableReasonCounts = rawBalanceReasonCounts;
  }
  if (Object.keys(rawBalanceActions).length > 0) {
    safeDetails.rawBalanceUnavailableNextActions = rawBalanceActions;
  }
  if (Object.keys(quoteActions).length > 0) {
    safeDetails.quoteUnavailableNextActions = quoteActions;
  }
  return safeDetails;
}

function numberField(details: Record<string, unknown>, field: string): number | undefined {
  const value = details[field];
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function sweepModeField(details: Record<string, unknown>, field: string): SweepMode | undefined {
  const value = stringField(details, field);
  return value === "single-destination" || value === "per-chain-native" ? value : undefined;
}

function numberArrayField(details: Record<string, unknown>, field: string): number[] {
  const value = details[field];
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is number => Number.isSafeInteger(item) && item > 0);
}

function rawBalanceUnavailableReasonCountsField(
  details: Record<string, unknown>,
  field: string,
): Record<string, number> | undefined {
  const value = details[field];
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const allowed = new Set([
    "decimalsUnavailable",
    "decimalsAndBalanceOfUnavailable",
    "balanceOfUnavailable",
    "metadataResolverUnavailable",
    "displayedAmountRoundsToZero",
    "readOnlyRawBalanceUnavailable",
    "deferredUntilQuote",
  ]);
  const entries = Object.entries(value);
  if (entries.length > allowed.size) {
    return undefined;
  }
  const safeEntries = entries.filter(([reason, count]) =>
    allowed.has(reason) &&
    typeof count === "number" &&
    Number.isSafeInteger(count) &&
    count >= 0
  );
  return safeEntries.length === entries.length
    ? Object.fromEntries(safeEntries.sort(([left], [right]) => left.localeCompare(right)))
    : undefined;
}

function legacyRawBalanceUnavailableReasonCounts(diagnosticCounts: Record<string, number>): Record<string, number> {
  const count = diagnosticCounts["balance_raw_unavailable"] ?? 0;
  return count > 0 ? { readOnlyRawBalanceUnavailable: count } : {};
}

function actionCountsField(
  details: Record<string, unknown>,
  field: string,
  allowedActions: string[],
): Record<string, number> | undefined {
  const value = details[field];
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const allowed = new Set(allowedActions);
  const entries = Object.entries(value);
  if (entries.length > allowed.size) {
    return undefined;
  }
  const safeEntries = entries.filter(([action, count]) =>
    allowed.has(action) &&
    typeof count === "number" &&
    Number.isSafeInteger(count) &&
    count >= 0
  );
  return safeEntries.length === entries.length
    ? Object.fromEntries(safeEntries.sort(([left], [right]) => left.localeCompare(right)))
    : undefined;
}
function skippedCodeCountsField(details: Record<string, unknown>, field: string): Record<string, number> | undefined {
  const value = details[field];
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const entries = Object.entries(value);
  if (entries.length > 8) {
    return undefined;
  }
  const safeEntries = entries.filter(([code, count]) =>
    /^(risk|no_quote|not_profitable|policy|execution|unsupported)$/.test(code) &&
    typeof count === "number" &&
    Number.isSafeInteger(count) &&
    count >= 0
  );
  return safeEntries.length === entries.length
    ? Object.fromEntries(safeEntries.sort(([left], [right]) => left.localeCompare(right)))
    : undefined;
}

function skippedDiagnosticCountsField(
  details: Record<string, unknown>,
  field: string,
): Record<string, number> | undefined {
  const value = details[field];
  return isSkippedDiagnosticCounts(value)
    ? Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right)))
    : undefined;
}

function skippedSymbolCodeCountsField(
  details: Record<string, unknown>,
  field: string,
): Record<string, Record<string, number>> | undefined {
  const value = details[field];
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const symbolEntries = Object.entries(value);
  if (symbolEntries.length > 32) {
    return undefined;
  }
  const result: Record<string, Record<string, number>> = {};
  for (const [symbol, codeCounts] of symbolEntries) {
    if (safeSummarySymbol(symbol) !== symbol || !codeCounts || typeof codeCounts !== "object" || Array.isArray(codeCounts)) {
      return undefined;
    }
    const safeCounts = skippedCodeCountsField({ codeCounts }, "codeCounts");
    if (!safeCounts) {
      return undefined;
    }
    result[symbol] = safeCounts;
  }
  return Object.fromEntries(Object.entries(result).sort(([left], [right]) => left.localeCompare(right)));
}

function skippedSymbolDiagnosticCountsField(
  details: Record<string, unknown>,
  field: string,
): Record<string, Record<string, number>> | undefined {
  const value = details[field];
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const symbolEntries = Object.entries(value);
  if (symbolEntries.length > 32) {
    return undefined;
  }
  const result: Record<string, Record<string, number>> = {};
  for (const [symbol, diagnosticCounts] of symbolEntries) {
    if (
      safeSummarySymbol(symbol) !== symbol ||
      !isSkippedDiagnosticCounts(diagnosticCounts)
    ) {
      return undefined;
    }
    result[symbol] = Object.fromEntries(
      Object.entries(diagnosticCounts).sort(([left], [right]) => left.localeCompare(right)),
    );
  }
  return Object.fromEntries(Object.entries(result).sort(([left], [right]) => left.localeCompare(right)));
}

function skippedChainDiagnosticCountsField(
  details: Record<string, unknown>,
  field: string,
): Record<string, Record<string, number>> | undefined {
  const value = details[field];
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const chainEntries = Object.entries(value);
  if (chainEntries.length > 32) {
    return undefined;
  }
  const result: Record<string, Record<string, number>> = {};
  for (const [chainId, diagnosticCounts] of chainEntries) {
    if (
      !/^[1-9]\d{0,9}$/.test(chainId) ||
      !isSkippedDiagnosticCounts(diagnosticCounts)
    ) {
      return undefined;
    }
    result[chainId] = Object.fromEntries(
      Object.entries(diagnosticCounts).sort(([left], [right]) => left.localeCompare(right)),
    );
  }
  return Object.fromEntries(Object.entries(result).sort(([left], [right]) => Number(left) - Number(right)));
}

function stringField(details: Record<string, unknown>, field: string): string | undefined {
  const value = details[field];
  if (typeof value !== "string" || value.length === 0 || value.length > 80 || containsUnsafeLogText(value)) {
    return undefined;
  }
  return value;
}

function nativeSymbolForChainId(chainId: number): string {
  const chain = SUPPORTED_CHAINS.find((item) => item.chainId === chainId);
  if (!chain) {
    throw new SweepDustError("Unsupported live-execute chain id has no native token binding", "INVARIANT_FAILED", {
      chainId,
    });
  }
  return chain.nativeTokenSymbol;
}

function liveExecuteRouteSummary(
  scenario: LiveExecuteScenario,
  settings: SweepPipelineSettings,
): Record<string, unknown> {
  if (scenario.sweepMode === "per-chain-native") {
    return {
      sweepMode: "per-chain-native",
    };
  }
  return {
    sweepMode: "single-destination",
    destinationChainId: scenario.destinationChainId,
    destinationSymbol: settings.destinationSymbol,
  };
}

function liveExecuteDestination(settings: {
  sweepMode?: string;
  sourceChainIds?: number[];
  destinationChainId?: number;
  destinationSymbol?: string;
}): { chainId: number; symbol: string } {
  if (explicitLiveExecuteSettingsSweepMode(settings) === "per-chain-native") {
    const firstSourceChainId = settings.sourceChainIds?.[0];
    const sourceChain = SUPPORTED_CHAINS.find((chain) => chain.chainId === firstSourceChainId);
    if (!sourceChain) {
      throw new SweepDustError("Controlled per-chain native live execute requires a supported source chain", "INVARIANT_FAILED", {
        sourceChainId: firstSourceChainId,
      });
    }
    return {
      chainId: sourceChain.chainId,
      symbol: sourceChain.nativeTokenSymbol,
    };
  }
  if (settings.destinationChainId === undefined || settings.destinationSymbol === undefined) {
    throw new SweepDustError("Controlled live execute requires destination settings", "INVARIANT_FAILED");
  }
  return {
    chainId: settings.destinationChainId,
    symbol: settings.destinationSymbol,
  };
}

function explicitLiveExecuteSettingsSweepMode(settings: { sweepMode?: string }): SweepMode {
  const sweepMode = settings.sweepMode;
  if (sweepMode === "single-destination" || sweepMode === "per-chain-native") {
    return sweepMode;
  }
  throw new SweepDustError("Controlled live execute requires explicit sweepMode", "INVARIANT_FAILED", {
    field: "sweepMode",
  });
}

function explicitPlanPolicySweepMode(policy: SweepPlan["policy"]): SweepMode {
  const sweepMode = policy.sweepMode;
  if (sweepMode === "single-destination" || sweepMode === "per-chain-native") {
    return sweepMode;
  }
  throw new SweepDustError("Controlled live execute binding requires explicit sweepMode", "INVARIANT_FAILED", {
    field: "sweepMode",
  });
}

function safeFailureMessage(message: string): string {
  const normalized = message.toLowerCase();
  if (
    message.includes("<") ||
    message.includes(">") ||
    normalized.includes("quoteid") ||
    normalized.includes("pollingid") ||
    normalized.includes("txhash") ||
    normalized.includes("transactionhash") ||
    normalized.includes("stdout") ||
    normalized.includes("stderr") ||
    normalized.includes("private key") ||
    normalized.includes("mnemonic") ||
    normalized.includes("password") ||
    normalized.includes("secret") ||
    normalized.includes("hunter2") ||
    containsUnsafeLogText(message)
  ) {
    return "Live execute matrix scenario failed";
  }
  return message;
}
