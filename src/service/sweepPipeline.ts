import type {
  AgentWalletExecuteBinding,
  AgentWalletQuoteGateway,
  AgentWalletReadOnlyOptions,
  AgentWalletStatusGateway,
  AgentWalletSweepGateway,
} from "../agentWallet/gateway.js";
import type { AgentWalletQuoteStrategy } from "../agentWallet/quoteStrategy.js";
import { isAuthenticatedAgentWalletStatus } from "../agentWallet/authStatus.js";
import { parseUniqueToonReadinessFields } from "../agentWallet/toonFields.js";
import {
  persistedAgentWalletExecutionAuthorityProvenance,
} from "../agentWallet/executionAuthority.js";
import {
  classifyAgentWalletQuoteFailure,
  insufficientNativeGasCode,
  type AgentWalletQuoteFailureCode,
} from "../agentWallet/failureClassifier.js";
import { agentWalletExecutionReadiness } from "../agentWallet/readiness.js";
import { SweepDustError } from "../domain/errors.js";
import { isBoundedUnsignedDecimalString, parseUint256DecimalString } from "../domain/decimal.js";
import type {
  BalanceScanCoverage,
  DustBalance,
  GasTopUpStep,
  HexAddress,
  NormalizedQuote,
  SweepStep,
  NativeBalance,
  NormalizedUserSweepRequest,
  SkipReason,
  SweepAssetExecutionOutcome,
  SweepExecutionResult,
  SweepPlan,
  SweepPolicy,
  SingleDestinationSweepPolicy,
  TokenFilter,
  TokenMetadata,
  SweepMode,
} from "../domain/types.js";
import { NATIVE_TOKEN_FILTER_ADDRESS, tokenFilterKey } from "../config/tokenFilters.js";
import { areNativeTokenSymbolsEquivalentForChain, SUPPORTED_CHAINS } from "../config/chains.js";
import {
  SweepExecutor,
  type SweepExecutionCheckpoint,
  type SweepExecutionCheckpointSink,
} from "../executor/executor.js";
import {
  postExecutionSourceBalanceCheck,
  postExecutionDestinationChainId,
  verifyPostExecutionDestinationBalance,
  verifyPostExecutionSourceBalance,
  type PostExecutionDestinationBalanceCheck,
  type PostExecutionNativeBalanceReader,
} from "../executor/postExecutionBalanceVerifier.js";
import { buildGuardModePolicyNotice } from "../guard/guardPolicy.js";
import {
  jobStatusFromExecutionResult,
  mergeSweepJobExecutionAttempt,
  sweepJobSubmissionStateUnknown,
  type SweepJob,
  type SweepJobStore,
  type SweepJobTransitionAuditInput,
} from "../jobs/sweepJobStore.js";
import { transitionSweepJobWithAudit } from "../jobs/sweepJobTransition.js";
import {
  buildSweepPreview,
  redactPlanRawQuotes,
  type SweepPreview,
} from "../output/sweepPresenter.js";
import {
  buildSweepExecutionGroups,
  createSweepPlan,
  noQuoteDiagnosticCode,
  type PlanningCandidate,
} from "../planner/planner.js";
import {
  buildNativeGasTopUpRequirement,
  nativeAmountForUsd,
  type NativeGasTopUpRequirement,
} from "../planner/nativeGasTopUp.js";
import {
  addDecimalStrings,
  compareDecimalStrings,
  expectedNetUsd,
  multiplyDecimalByPercent,
  subtractDecimalStrings,
} from "../planner/profitability.js";
import { selectSourceNativeConsolidationRoutes } from "../planner/sourceNativeConsolidation.js";
import { buildPolicy } from "../policy/policyBuilder.js";
import { assertPolicyActive } from "../policy/policyValidator.js";
import { estimateNativeNetworkFeeUsd, QuoteEngine } from "../quotes/quoteEngine.js";
import { DEFAULT_SLIPPAGE_PERCENT } from "../config/slippage.js";
import { ConservativeRiskEngine, tokenRiskAllowsQuoteAndExecution, type RiskTokenEntry } from "../risk/riskEngine.js";
import {
  loadAdaptiveTokenAdmissionFromEnv,
  type AdaptiveAdmissionPreviewTtlCache,
  type FetchAdaptiveAdmissionProvider,
} from "../risk/adaptiveTokenAdmission.js";
import { loadTokenSafetyFeedWithEvidenceFromEnv } from "../risk/tokenSafetyFeed.js";
import {
  assertSweepReasoningGate,
  evaluateSweepReasoningGate,
  sweepReasoningGateName,
  type SweepReasoningGateInput,
} from "../security/sweepReasoningGate.js";
import { previewSettingsHash } from "../security/previewIntent.js";
import {
  assertSignedTokenRegistryForExecute,
  assertTokenRegistryGovernanceForExecute,
  tokenRiskEntries,
  type LoadedTokenRegistry,
  type TokenRegistryMetadata,
} from "../config/tokenRegistry.js";
import {
  maxInventoryRowsBeforePipeline,
  type AgentWalletInventoryStats,
  type BalanceInventorySnapshot,
  type BalanceScanOptions,
  type BalanceScanner,
} from "../scanner/scanner.js";
import type { StatusStore } from "../status/statusStore.js";

const evmAddressPattern = /^0x[0-9a-fA-F]{40}$/;
const demoUserAccount = "0x0000000000000000000000000000000000000001" as const;

export type SweepPipelineMode = "dry-run" | "live-scan" | "quote" | "execute";
export type SweepPreviewProgressStage =
  | "inventory"
  | "metadata_risk"
  | "quoting"
  | "native_routes"
  | "complete";

export interface SweepPreviewProgress {
  stage: SweepPreviewProgressStage;
  totalSourceChainCount: number;
  completedSourceChainCount: number;
  completedSourceChainIds: number[];
  failedSourceChainIds?: number[];
  uncoveredSourceChainIds?: number[];
  totalCandidateCount?: number;
  completedCandidateCount?: number;
}

export interface SweepPipelineSettings {
  sweepMode?: SweepMode;
  sourceChainIds: number[];
  nativeGasFundingChainIds?: number[];
  destinationChainId?: number;
  destinationToken?: HexAddress | "native" | string;
  destinationSymbol?: string;
  minDustUsdPerToken: string;
  maxDustUsdPerToken: string;
  minNetProfitUsd: string;
  maxTotalSweepUsd: string;
  maxGasAndFeesUsd: string;
  maxTotalFeesUsd?: string;
  allowUneconomicSwaps?: boolean;
  nativeGasReserveUsd?: string;
  nativeMinBridgeUsd?: string;
  destinationNativeTargetUsd?: string;
  nativeSweepPercent?: string;
  slippagePercent?: string;
  maxSlippagePercent?: string;
  quoteStrategy?: AgentWalletQuoteStrategy;
  riskMode?: "safe-only" | "include-unknown";
  includeTokens?: TokenFilter[];
  ignoreTokens?: TokenFilter[];
}

export interface SweepPipelineInput {
  mode: SweepPipelineMode;
  allowDemoAccount: boolean;
  includeRaw: boolean;
  waitForMfa: boolean;
  settings: SweepPipelineSettings;
  nowUnixSeconds: number;
  currentUnixSeconds?: () => number;
  scanner: BalanceScanner;
  agentWallet?: AgentWalletSweepGateway;
  statusStore?: StatusStore;
  tokenRegistry: TokenMetadata[];
  tokenRegistryMetadata?: TokenRegistryMetadata;
  reloadTokenRegistry?: () => LoadedTokenRegistry;
  jobStore?: SweepJobStore;
  previewIntentHash?: string;
  tokenRegistryHash?: string;
  expectedPreviewHash?: string;
  reviewedPlan?: SweepPlan;
  reviewedPreview?: SweepPreview;
  sweepId?: string;
  env?: NodeJS.ProcessEnv;
  adaptiveAdmissionProviderFetch?: FetchAdaptiveAdmissionProvider;
  adaptiveAdmissionPreviewCache?: AdaptiveAdmissionPreviewTtlCache;
  onPreviewProgress?: (event: SweepPreviewProgress) => void;
  executionCheckpointSink?: SweepExecutionCheckpointSink;
  postExecutionNativeBalanceReader?: PostExecutionNativeBalanceReader;
  abortSignal?: AbortSignal;
  inventoryAlreadyScanned?: boolean;
  previewDeadlineMilliseconds?: number;
  nowMilliseconds?: () => number;
}

export interface SweepPipelineResult {
  mode: SweepPipelineMode;
  execute: boolean;
  preview: SweepPreview;
  policy: SweepPolicy;
  balances: DustBalance[];
  nativeBalances?: NativeBalance[];
  plan: SweepPlan;
  authStatus?: string;
  initShow?: string;
  executionResult?: SweepExecutionResult;
  audit?: ReturnType<StatusStore["events"]>;
  job?: SweepJob;
  inventoryStats?: AgentWalletInventoryStats;
  scanCoverage?: BalanceScanCoverage;
}

interface AgentWalletReadiness {
  authStatus: string;
  initShow: string;
}

const defaultNativeGasReserveUsd = "0.50";
const defaultNativeGasTopUpSafetyBufferBps = 2500;
const maxNativeBridgeFeeReserveQuoteAttempts = 3;
const maxNativeGasTopUpFeeReserveQuoteAttempts = 3;
const defaultPolicyTtlSeconds = 3_600;
const defaultQuoteConcurrency = 4;
const maxQuoteConcurrency = 4;
type PreplannedGasTopUps = Map<number, GasTopUpStep>;
const internalExecutionPlans = new WeakMap<SweepPipelineResult, SweepPlan>();

export function internalExecutionPlanForResult(result: SweepPipelineResult): SweepPlan {
  return internalExecutionPlans.get(result) ?? result.plan;
}

function retainInternalExecutionPlan(result: SweepPipelineResult, plan: SweepPlan): SweepPipelineResult {
  internalExecutionPlans.set(result, plan);
  return result;
}

const nativeSymbolsByChainId = new Map(
  SUPPORTED_CHAINS.map((chain) => [chain.chainId, chain.nativeTokenSymbol]),
);

export async function runSweepPipeline(input: SweepPipelineInput): Promise<SweepPipelineResult> {
  assertPreviewNotCancelled(input.abortSignal);
  if (input.mode === "execute" && input.reviewedPlan && input.reviewedPreview) {
    return runReviewedSweepPipeline(input);
  }
  const shouldQuote = input.mode === "quote" || input.mode === "execute";
  emitPreviewProgress(input, {
    stage: "inventory",
    totalSourceChainCount: input.settings.sourceChainIds.length,
    completedSourceChainCount: input.inventoryAlreadyScanned ? input.settings.sourceChainIds.length : 0,
    completedSourceChainIds: input.inventoryAlreadyScanned ? [...input.settings.sourceChainIds] : [],
  });
  if (input.mode === "execute") {
    assertSignedTokenRegistryForExecute(input.tokenRegistryMetadata, input.env ?? process.env);
    assertTokenRegistryGovernanceForExecute(input.tokenRegistry, input.env ?? process.env);
    assertExecuteReasoningGate(input, {
      expectedPreviewHash: input.expectedPreviewHash,
      tokenRegistryHash: input.tokenRegistryHash,
      tokenRegistryMetadata: input.tokenRegistryMetadata,
    });
  }
  const userAccount = await resolveUserAccount({
    allowDemoAccount: input.allowDemoAccount,
    agentWallet: input.agentWallet,
    env: input.env ?? process.env,
  });
  const readiness = input.mode === "execute"
    ? await assertAgentWalletReady(input.agentWallet, input.env ?? process.env)
    : undefined;
  const request = buildRequest(userAccount, input.settings, input.nowUnixSeconds, input.tokenRegistry);
  const completedInventoryChainIds = new Set<number>();
  const failedInventoryChainIds = new Set<number>();
  const uncoveredInventoryChainIds = new Set<number>();
  const onInventoryChainProgress = input.mode !== "execute" && input.onPreviewProgress
    ? (event: { chainId: number; status: "completed" | "failed" | "uncovered" }) => {
      completedInventoryChainIds.delete(event.chainId);
      failedInventoryChainIds.delete(event.chainId);
      uncoveredInventoryChainIds.delete(event.chainId);
      if (event.status === "completed") {
        completedInventoryChainIds.add(event.chainId);
      } else if (event.status === "failed") {
        failedInventoryChainIds.add(event.chainId);
      } else {
        uncoveredInventoryChainIds.add(event.chainId);
      }
      const completedSourceChainIds = request.sourceChainIds.filter((chainId) =>
        completedInventoryChainIds.has(chainId)
      );
      const failedSourceChainIds = request.sourceChainIds.filter((chainId) =>
        failedInventoryChainIds.has(chainId)
      );
      const uncoveredSourceChainIds = request.sourceChainIds.filter((chainId) =>
        uncoveredInventoryChainIds.has(chainId)
      );
      emitPreviewProgress(input, {
        stage: "inventory",
        totalSourceChainCount: request.sourceChainIds.length,
        completedSourceChainCount: completedSourceChainIds.length,
        completedSourceChainIds,
        ...(failedSourceChainIds.length ? { failedSourceChainIds } : {}),
        ...(uncoveredSourceChainIds.length ? { uncoveredSourceChainIds } : {}),
      });
    }
    : undefined;
  const scanOptions: BalanceScanOptions = {
    ...(input.abortSignal ? { signal: input.abortSignal } : {}),
    ...(input.mode === "quote" && request.riskMode === "safe-only"
      ? { rawBalanceResolution: "curated-only" as const }
      : {}),
    ...(onInventoryChainProgress ? { onChainProgress: onInventoryChainProgress } : {}),
  };
  const nativeInventoryChainIds = nativeInventoryChainIdsForRequest(request);
  const initialScanSnapshot: BalanceInventorySnapshot = shouldQuote && input.scanner.scanInventory
    ? await input.scanner.scanInventory(
      request.userAccount,
      request.sourceChainIds,
      nativeInventoryChainIds,
      request.maxDustUsdPerToken,
      scanOptions,
    )
    : input.scanner.scanSnapshot
    ? await input.scanner.scanSnapshot(
      request.userAccount,
      request.sourceChainIds,
      request.maxDustUsdPerToken,
      scanOptions,
    )
    : {
      balances: await input.scanner.scan(
        request.userAccount,
        request.sourceChainIds,
        request.maxDustUsdPerToken,
        scanOptions,
      ),
    };
  const scannedBalances = initialScanSnapshot.balances;
  const initialNativeBalances = initialScanSnapshot.nativeBalances;
  assertPreviewNotCancelled(input.abortSignal);
  const scanCoverage = validatedScanCoverage(
    initialScanSnapshot.scanCoverage ?? input.scanner.scanCoverage?.(),
    request.sourceChainIds,
  );
  const inventoryStats = initialScanSnapshot.inventoryStats ?? input.scanner.inventoryStats?.();
  if (input.mode === "execute") {
    assertCompleteScanCoverage(scanCoverage);
  }
  if (scannedBalances.length > maxInventoryRowsBeforePipeline) {
    throw new SweepDustError("Wallet inventory exceeds the bounded Preview limit", "INVARIANT_FAILED", {
      maxBalanceCount: maxInventoryRowsBeforePipeline,
    });
  }
  emitPreviewProgress(input, {
    stage: "inventory",
    totalSourceChainCount: request.sourceChainIds.length,
    completedSourceChainCount: scanCoverage?.completedChainIds.length ?? request.sourceChainIds.length,
    completedSourceChainIds: scanCoverage?.completedChainIds ?? [...request.sourceChainIds],
    ...(scanCoverage?.failedChainIds.length
      ? { failedSourceChainIds: scanCoverage.failedChainIds }
      : {}),
    ...(scanCoverage?.uncoveredChainIds.length
      ? { uncoveredSourceChainIds: scanCoverage.uncoveredChainIds }
      : {}),
  });
  emitPreviewProgress(input, {
    stage: "metadata_risk",
    totalSourceChainCount: request.sourceChainIds.length,
    completedSourceChainCount: 0,
    completedSourceChainIds: [],
  });
  const filteredBalances = applyUserTokenFilters(scannedBalances, input.settings);
  const quoteScopePolicy = buildPolicy(request, filteredBalances, input.nowUnixSeconds);
  const guardModePolicyNotice = buildGuardModePolicyNotice(request);
  const adaptiveAdmissionProviderFetch = input.adaptiveAdmissionProviderFetch &&
      input.previewDeadlineMilliseconds !== undefined
    ? deadlineBoundAdaptiveAdmissionProviderFetch({
      fetchProviderEvidence: input.adaptiveAdmissionProviderFetch,
      deadlineMilliseconds: input.previewDeadlineMilliseconds,
      nowMilliseconds: input.nowMilliseconds ?? Date.now,
    })
    : input.adaptiveAdmissionProviderFetch;
  let riskEngine: ConservativeRiskEngine;
  try {
    riskEngine = await runWithinPreviewDeadline({
      ...(input.previewDeadlineMilliseconds !== undefined
        ? { deadlineMilliseconds: input.previewDeadlineMilliseconds }
        : {}),
      nowMilliseconds: input.nowMilliseconds ?? Date.now,
      ...(input.abortSignal ? { parentSignal: input.abortSignal } : {}),
      operation: (signal) => createPipelineRiskEngine({
        tokenRegistry: input.tokenRegistry,
        balances: filteredBalances,
        riskMode: request.riskMode,
        env: input.env ?? process.env,
        ...(adaptiveAdmissionProviderFetch
          ? { adaptiveAdmissionProviderFetch }
          : {}),
        ...(input.mode !== "execute" && input.adaptiveAdmissionPreviewCache
          ? { adaptiveAdmissionPreviewCache: input.adaptiveAdmissionPreviewCache }
          : {}),
        ...(signal ? { abortSignal: signal } : {}),
      }),
    });
  } catch (error) {
    if (!isPreviewDeadlineFailure(error)) {
      throw error;
    }
    riskEngine = previewDeadlineRiskEngine(input.tokenRegistry, request.riskMode);
  }
  assertPreviewNotCancelled(input.abortSignal);
  const reviewedSlippagePercent = slippagePercent(input.settings, input.env ?? process.env);
  const reviewedMaxSlippagePercent = maxSlippagePercent(
    input.settings,
    input.env ?? process.env,
    reviewedSlippagePercent,
  );
  const quoteEngine = input.agentWallet
    ? new QuoteEngine(
      quoteGatewayForReviewedUserAccount(input.agentWallet, quoteScopePolicy.userAccount, {
        ...(input.previewDeadlineMilliseconds !== undefined
          ? { deadlineMilliseconds: input.previewDeadlineMilliseconds }
          : {}),
        ...(input.nowMilliseconds ? { nowMilliseconds: input.nowMilliseconds } : {}),
      }),
      Date.now,
      reviewedSlippagePercent,
      reviewedMaxSlippagePercent,
      input.abortSignal,
      input.settings.quoteStrategy,
      initialNativeBalances ?? [],
    )
    : undefined;
  const initialCandidates = await buildPlanningCandidates({
    balances: filteredBalances,
    policy: quoteScopePolicy,
    minDustUsdPerToken: request.minDustUsdPerToken ?? "0",
    maxDustUsdPerToken: request.maxDustUsdPerToken,
    riskEngine,
    quoteEngine,
    shouldQuote,
    preferRiskBeforeDeferredRaw: input.mode === "quote",
    sourceChainIds: request.sourceChainIds,
    quoteConcurrency: boundedQuoteConcurrency(input.env ?? process.env),
    ...(input.abortSignal ? { abortSignal: input.abortSignal } : {}),
    ...(input.onPreviewProgress ? { onProgress: input.onPreviewProgress } : {}),
    ...(input.previewDeadlineMilliseconds !== undefined
      ? { previewDeadlineMilliseconds: input.previewDeadlineMilliseconds }
      : {}),
    ...(input.nowMilliseconds ? { nowMilliseconds: input.nowMilliseconds } : {}),
  });
  assertPreviewNotCancelled(input.abortSignal);
  const balances = initialCandidates.map((candidate) => candidate.balance);
  const policy = buildPolicy(request, balances, input.nowUnixSeconds);
  const nativeGasReserve = nativeGasReserveUsd(input.settings, input.env ?? process.env);
  const allowsCrossChainSupport = policy.sweepMode !== "per-chain-native";
  const recovered = shouldQuote && quoteEngine && allowsCrossChainSupport
    ? await recoverInsufficientNativeGasCandidates({
      candidates: initialCandidates,
      scanner: input.scanner,
      userAccount,
      policy,
      quoteEngine,
      reserveUsd: nativeGasReserve,
      ...(input.previewDeadlineMilliseconds !== undefined
        ? { previewDeadlineMilliseconds: input.previewDeadlineMilliseconds }
        : {}),
      ...(input.nowMilliseconds ? { nowMilliseconds: input.nowMilliseconds } : {}),
      ...(input.abortSignal ? { abortSignal: input.abortSignal } : {}),
    })
    : { candidates: initialCandidates, preplannedGasTopUps: new Map<number, GasTopUpStep>() };
  assertPreviewNotCancelled(input.abortSignal);
  const directPlan = createSweepPlan(policy, recovered.candidates);
  const internalPlan = shouldQuote && quoteEngine && allowsCrossChainSupport
    ? await selectSourceNativeConsolidationRoutes({
      plan: directPlan,
      quoteEngine,
      fallbackCandidates: recovered.candidates,
      ...(input.previewDeadlineMilliseconds !== undefined
        ? { previewDeadlineMilliseconds: input.previewDeadlineMilliseconds }
        : {}),
      ...(input.nowMilliseconds ? { nowMilliseconds: input.nowMilliseconds } : {}),
      ...(input.abortSignal ? { abortSignal: input.abortSignal } : {}),
    })
    : directPlan;
  emitPreviewProgress(input, {
    stage: "native_routes",
    totalSourceChainCount: request.sourceChainIds.length,
    completedSourceChainCount: request.sourceChainIds.length,
    completedSourceChainIds: [...request.sourceChainIds],
  });
  const nativeGasPlan = shouldQuote && quoteEngine && allowsCrossChainSupport
    ? await addNativeGasTopUps({
      plan: internalPlan,
      scanner: input.scanner,
      userAccount,
      quoteEngine,
      reserveUsd: nativeGasReserve,
      ...(initialNativeBalances ? { nativeBalances: initialNativeBalances } : {}),
      preplannedGasTopUps: recovered.preplannedGasTopUps,
      ...(input.previewDeadlineMilliseconds !== undefined
        ? { previewDeadlineMilliseconds: input.previewDeadlineMilliseconds }
        : {}),
      ...(input.nowMilliseconds ? { nowMilliseconds: input.nowMilliseconds } : {}),
      ...(input.abortSignal ? { abortSignal: input.abortSignal } : {}),
    })
    : internalPlan;
  const nativeSweep = shouldQuote && quoteEngine && allowsCrossChainSupport
    ? await addNativeDustSweeps({
      plan: nativeGasPlan,
      scanner: input.scanner,
      quoteEngine,
      reserveUsd: nativeGasReserve,
      ...(initialNativeBalances ? { nativeBalances: initialNativeBalances } : {}),
      minBridgeUsd: nativeMinBridgeUsd(input.settings, input.env ?? process.env),
      destinationNativeTargetUsd: destinationNativeTargetUsd(input.settings, input.env ?? process.env),
      nativeSweepPercent: nativeSweepPercent(input.settings, input.env ?? process.env),
      maxDustUsdPerToken: input.settings.maxDustUsdPerToken,
      ...(input.settings.includeTokens ? { includeTokens: input.settings.includeTokens } : {}),
      ...(input.settings.ignoreTokens ? { ignoreTokens: input.settings.ignoreTokens } : {}),
      ...(input.previewDeadlineMilliseconds !== undefined
        ? { previewDeadlineMilliseconds: input.previewDeadlineMilliseconds }
        : {}),
      ...(input.nowMilliseconds ? { nowMilliseconds: input.nowMilliseconds } : {}),
      ...(input.abortSignal ? { abortSignal: input.abortSignal } : {}),
    })
    : { plan: nativeGasPlan };
  const executablePlan: SweepPlan = {
    ...nativeSweep.plan,
    settingsHash: previewSettingsHash(input.settings),
  };
  const basePreview = buildSweepPreview(executablePlan, {
    includeRaw: input.includeRaw,
    guardModePolicyNotice,
  });
  const preview: SweepPreview = scanCoverage
    ? { ...basePreview, scanCoverage }
    : basePreview;
  emitPreviewProgress(input, {
    stage: "complete",
    totalSourceChainCount: request.sourceChainIds.length,
    completedSourceChainCount: request.sourceChainIds.length,
    completedSourceChainIds: [...request.sourceChainIds],
  });
  const outputPlan = redactPlanRawQuotes(executablePlan, input.includeRaw);
  if (input.mode !== "execute") {
    return retainInternalExecutionPlan({
      mode: input.mode,
      execute: false,
      preview,
      policy,
      balances,
      ...(nativeSweep.nativeBalances ? { nativeBalances: nativeSweep.nativeBalances } : {}),
      plan: outputPlan,
      ...(inventoryStats ? { inventoryStats } : {}),
      ...(scanCoverage ? { scanCoverage } : {}),
    }, executablePlan);
  }

  if (input.mode === "execute") {
    const executeNowUnixSeconds = currentExecutionUnixSeconds(input);
    assertExecuteReasoningGate(input, {
      expectedPreviewHash: input.expectedPreviewHash,
      preview,
      plan: executablePlan,
      settingsHash: previewSettingsHash(input.settings),
      tokenRegistryHash: input.tokenRegistryHash,
      tokenRegistryMetadata: input.tokenRegistryMetadata,
      nowUnixSeconds: executeNowUnixSeconds,
    });
  }

  if (executablePlan.steps.length === 0) {
    throw new SweepDustError(
      "No executable sweep steps are available. Run preview again or lower the minimum net requirement.",
      "NO_EXECUTABLE_STEPS",
      {
        skippedCount: executablePlan.skipped.length,
      },
    );
  }

  if (!input.agentWallet) {
    throw new SweepDustError("Agent Wallet adapter is required for execute mode", "INVARIANT_FAILED");
  }
  if (!input.statusStore) {
    throw new SweepDustError("Status store is required for execute mode", "INVARIANT_FAILED");
  }

  const authStatus = readiness?.authStatus ?? await input.agentWallet.authStatus();
  const initShow = readiness?.initShow ?? await input.agentWallet.initShow();
  const sweepId = input.sweepId ?? "sweep-dust";
  const executionGroupCount = buildSweepExecutionGroups(executablePlan).length;
  const existingJob = input.jobStore?.get(sweepId);
  const jobDestination = jobDestinationBindingForRequest(request);
  const executionAuthorityProvenance = persistedAgentWalletExecutionAuthorityProvenance();
  const job =
    existingJob ??
    input.jobStore?.create({
      sweepId,
      mode: input.mode,
      ...(input.previewIntentHash ? { previewIntentHash: input.previewIntentHash } : {}),
      ...(input.tokenRegistryHash ? { tokenRegistryHash: input.tokenRegistryHash } : {}),
      ...(executionAuthorityProvenance
        ? { executionAuthorityProvenance }
        : {}),
      userAccount,
      sourceChainIds: request.sourceChainIds,
      ...jobDestination,
    });
  input.jobStore?.update(sweepId, {
    status: "running",
    userAccount,
    sourceChainIds: request.sourceChainIds,
    ...jobDestination,
    chainExecutionTotalCount: executionGroupCount,
    chainExecutionCompletedCount: 0,
    chainExecutionFailedCount: 0,
    chainExecutionRemainingCount: executionGroupCount,
  });
  const readinessWaitOptions = nativeGasReadinessWaitOptions(input.env ?? process.env);
  const postBalanceWaitOptions = postExecutionBalanceWaitOptions(input.env ?? process.env);
  const destinationBalanceChecks = new Map<string, PostExecutionDestinationBalanceCheck>();
  const executor = new SweepExecutor(
    input.agentWallet,
    input.statusStore,
    input.scanner,
    readinessWaitOptions,
    collectingDestinationBalanceCheckpointSink(
      input.executionCheckpointSink ?? executionCheckpointSink(input.jobStore, sweepId),
      destinationBalanceChecks,
    ),
    {
      requireDestinationNativeBalanceBaseline: true,
      destinationNativeBalanceReader: input.postExecutionNativeBalanceReader ?? input.scanner,
    },
    () => {
      freshExecutionTokenRegistry(input);
    },
    input.jobStore ? "coordinator" : "executor",
  );
  const submittedExecutionResult = await executor.execute(
    sweepId,
    executablePlan,
    currentExecutionUnixSeconds(input),
    input.waitForMfa,
    executeBindingContext({
      plan: executablePlan,
      ...(input.previewIntentHash ? { previewIntentHash: input.previewIntentHash } : {}),
      ...(input.tokenRegistryHash ? { tokenRegistryHash: input.tokenRegistryHash } : {}),
      nativeGasReserveUsd: nativeGasReserve,
      maxDustUsdPerToken: input.settings.maxDustUsdPerToken,
      slippagePercent: reviewedSlippagePercent,
      maxSlippagePercent: reviewedMaxSlippagePercent,
      quoteStrategy: [...(input.settings.quoteStrategy ?? [])],
    }),
  );
  const sourceVerifiedExecutionResult = await enforceTerminalSourceBalanceVerification({
    sweepId,
    plan: executablePlan,
    executionResult: submittedExecutionResult,
    scanner: input.scanner,
    statusStore: input.statusStore,
    maxAttempts: postBalanceWaitOptions.maxAttempts,
    delayMs: postBalanceWaitOptions.delayMs,
  });
  const executionResult = await enforceTerminalDestinationBalanceVerification({
    sweepId,
    plan: executablePlan,
    executionResult: sourceVerifiedExecutionResult,
    reader: input.postExecutionNativeBalanceReader ?? input.scanner,
    statusStore: input.statusStore,
    checks: destinationBalanceChecks,
    maxAttempts: postBalanceWaitOptions.maxAttempts,
    delayMs: postBalanceWaitOptions.delayMs,
  });
  const terminalStatus = jobStatusFromExecutionResult(
      executionResult,
      input.jobStore?.get(sweepId)?.status === "awaiting_mfa" ? "awaiting_mfa" : "running",
    );
  const terminalPatch = executionResultJobPatch(input.jobStore, sweepId, executionResult, executionGroupCount, {
    status: terminalStatus,
    errors: executionResult.errors,
  });
  const updatedJob = input.jobStore
    ? transitionSweepJobWithAudit(input.jobStore, input.statusStore, {
        sweepId,
        patch: terminalPatch,
        audit: executionResultTerminalAudit(executionResult, terminalStatus),
      }).job
    : undefined;

  const result: SweepPipelineResult = {
    mode: input.mode,
    execute: true,
    preview,
    policy,
    balances,
    ...(nativeSweep.nativeBalances ? { nativeBalances: nativeSweep.nativeBalances } : {}),
    plan: outputPlan,
    authStatus,
    initShow,
    executionResult,
    audit: input.statusStore.events(sweepId),
    ...(inventoryStats ? { inventoryStats } : {}),
    ...(scanCoverage ? { scanCoverage } : {}),
  };

  const finalJob = updatedJob ?? job;
  if (finalJob) {
    result.job = finalJob;
  }

  return retainInternalExecutionPlan(result, executablePlan);
}

async function runReviewedSweepPipeline(input: SweepPipelineInput): Promise<SweepPipelineResult> {
  const plan = input.reviewedPlan;
  const preview = input.reviewedPreview;
  if (!plan || !preview || !input.agentWallet || !input.statusStore) {
    throw new SweepDustError("Reviewed execute requires a retained preview plan and Agent Wallet", "INVARIANT_FAILED");
  }
  assertCompleteScanCoverage(preview.scanCoverage);

  assertSignedTokenRegistryForExecute(input.tokenRegistryMetadata, input.env ?? process.env);
  assertTokenRegistryGovernanceForExecute(input.tokenRegistry, input.env ?? process.env);
  assertReviewedSettingsBinding(input.settings, plan);
  assertReviewedPreviewExecutionBoundary(preview, plan);
  assertPolicyActive(plan.policy, currentExecutionUnixSeconds(input));
  const readiness = await assertAgentWalletReady(input.agentWallet, input.env ?? process.env);
  await assertActiveAgentWalletMatchesReviewedPlan(input.agentWallet, plan);
  await assertFreshReviewedExecutionState(input, plan);
  const nativeGasReserve = nativeGasReserveUsd(input.settings, input.env ?? process.env);
  const reviewedSlippagePercent = slippagePercent(input.settings, input.env ?? process.env);
  const reviewedMaxSlippagePercent = maxSlippagePercent(
    input.settings,
    input.env ?? process.env,
    reviewedSlippagePercent,
  );
  const executablePlan = plan;
  const executeNowUnixSeconds = currentExecutionUnixSeconds(input);
  assertExecuteReasoningGate(input, {
    expectedPreviewHash: input.expectedPreviewHash,
    preview,
    plan: executablePlan,
    settingsHash: previewSettingsHash(input.settings),
    tokenRegistryHash: input.tokenRegistryHash,
    tokenRegistryMetadata: input.tokenRegistryMetadata,
    nowUnixSeconds: executeNowUnixSeconds,
  });

  if (executablePlan.steps.length === 0) {
    throw new SweepDustError("No executable sweep steps are available in the reviewed preview", "NO_EXECUTABLE_STEPS");
  }

  const sweepId = input.sweepId ?? "sweep-dust";
  const executionGroupCount = buildSweepExecutionGroups(executablePlan).length;
  const existingJob = input.jobStore?.get(sweepId);
  const jobDestination = jobDestinationBindingForPolicy(plan.policy);
  const executionAuthorityProvenance = persistedAgentWalletExecutionAuthorityProvenance();
  const job = existingJob ?? input.jobStore?.create({
    sweepId,
    mode: "execute",
    ...(input.previewIntentHash ? { previewIntentHash: input.previewIntentHash } : {}),
    ...(input.tokenRegistryHash ? { tokenRegistryHash: input.tokenRegistryHash } : {}),
    ...(executionAuthorityProvenance
      ? { executionAuthorityProvenance }
      : {}),
    userAccount: plan.policy.userAccount,
    sourceChainIds: plan.policy.sourceChainIds,
    ...jobDestination,
  });
  input.jobStore?.update(sweepId, {
    status: "running",
    userAccount: plan.policy.userAccount,
    sourceChainIds: plan.policy.sourceChainIds,
    ...jobDestination,
    chainExecutionTotalCount: executionGroupCount,
    chainExecutionCompletedCount: 0,
    chainExecutionFailedCount: 0,
    chainExecutionRemainingCount: executionGroupCount,
  });

  const readinessWaitOptions = nativeGasReadinessWaitOptions(input.env ?? process.env);
  const postBalanceWaitOptions = postExecutionBalanceWaitOptions(input.env ?? process.env);
  const destinationBalanceChecks = new Map<string, PostExecutionDestinationBalanceCheck>();
  const executor = new SweepExecutor(
    input.agentWallet,
    input.statusStore,
    input.scanner,
    readinessWaitOptions,
    collectingDestinationBalanceCheckpointSink(
      input.executionCheckpointSink ?? executionCheckpointSink(input.jobStore, sweepId),
      destinationBalanceChecks,
    ),
    {
      requireDestinationNativeBalanceBaseline: true,
      destinationNativeBalanceReader: input.postExecutionNativeBalanceReader ?? input.scanner,
    },
    async ({ step }) => {
      const freshTokenRegistry = freshExecutionTokenRegistry(input);
      await assertFreshReviewedExecutionState({
        ...input,
        tokenRegistry: freshTokenRegistry.tokens,
        tokenRegistryMetadata: freshTokenRegistry.metadata,
      }, {
        ...executablePlan,
        steps: [step],
      });
    },
    input.jobStore ? "coordinator" : "executor",
  );
  const submittedExecutionResult = await executor.execute(
    sweepId,
    executablePlan,
    executeNowUnixSeconds,
    input.waitForMfa,
    executeBindingContext({
      plan: executablePlan,
      ...(input.previewIntentHash ? { previewIntentHash: input.previewIntentHash } : {}),
      ...(input.tokenRegistryHash ? { tokenRegistryHash: input.tokenRegistryHash } : {}),
      nativeGasReserveUsd: nativeGasReserve,
      maxDustUsdPerToken: input.settings.maxDustUsdPerToken,
      slippagePercent: reviewedSlippagePercent,
      maxSlippagePercent: reviewedMaxSlippagePercent,
      quoteStrategy: [...(input.settings.quoteStrategy ?? [])],
    }),
  );
  const sourceVerifiedExecutionResult = await enforceTerminalSourceBalanceVerification({
    sweepId,
    plan: executablePlan,
    executionResult: submittedExecutionResult,
    scanner: input.scanner,
    statusStore: input.statusStore,
    maxAttempts: postBalanceWaitOptions.maxAttempts,
    delayMs: postBalanceWaitOptions.delayMs,
  });
  const executionResult = await enforceTerminalDestinationBalanceVerification({
    sweepId,
    plan: executablePlan,
    executionResult: sourceVerifiedExecutionResult,
    reader: input.postExecutionNativeBalanceReader ?? input.scanner,
    statusStore: input.statusStore,
    checks: destinationBalanceChecks,
    maxAttempts: postBalanceWaitOptions.maxAttempts,
    delayMs: postBalanceWaitOptions.delayMs,
  });
  const terminalStatus = jobStatusFromExecutionResult(
      executionResult,
      input.jobStore?.get(sweepId)?.status === "awaiting_mfa" ? "awaiting_mfa" : "running",
    );
  const terminalPatch = executionResultJobPatch(input.jobStore, sweepId, executionResult, executionGroupCount, {
    status: terminalStatus,
    errors: executionResult.errors,
  });
  const updatedJob = input.jobStore
    ? transitionSweepJobWithAudit(input.jobStore, input.statusStore, {
        sweepId,
        patch: terminalPatch,
        audit: executionResultTerminalAudit(executionResult, terminalStatus),
      }).job
    : undefined;

  const result: SweepPipelineResult = {
    mode: "execute",
    execute: true,
    preview,
    policy: plan.policy,
    balances: [],
    plan: redactPlanRawQuotes(executablePlan, input.includeRaw),
    authStatus: readiness.authStatus,
    initShow: readiness.initShow,
    executionResult,
    audit: input.statusStore.events(sweepId),
  };
  const finalJob = updatedJob ?? job;
  if (finalJob) {
    result.job = finalJob;
  }
  return retainInternalExecutionPlan(result, executablePlan);
}

async function assertActiveAgentWalletMatchesReviewedPlan(
  agentWallet: NonNullable<SweepPipelineInput["agentWallet"]>,
  plan: SweepPlan,
): Promise<void> {
  const activeAddress = await agentWallet.walletAddress();
  if (activeAddress.toLowerCase() !== plan.policy.userAccount.toLowerCase()) {
    throw new SweepDustError(
      "Active Agent Wallet account changed after the reviewed Preview",
      "PREVIEW_INTENT_INVALID",
      { check: "activeWallet", reasonCode: "active_account_changed" },
    );
  }
}

function quoteGatewayForReviewedUserAccount(
  agentWallet: AgentWalletSweepGateway,
  reviewedUserAccount: HexAddress,
  deadline: {
    deadlineMilliseconds?: number;
    nowMilliseconds?: () => number;
  } = {},
): AgentWalletQuoteGateway {
  return {
    quoteSwap: async (quoteInput, options) => runWithinPreviewDeadline({
      ...(deadline.deadlineMilliseconds !== undefined
        ? { deadlineMilliseconds: deadline.deadlineMilliseconds }
        : {}),
      nowMilliseconds: deadline.nowMilliseconds ?? Date.now,
      ...(options?.signal ? { parentSignal: options.signal } : {}),
      operation: async (signal) => {
        const readOnlyOptions = signal ? { signal } : undefined;
        await assertActiveAgentWalletMatchesReviewedUserAccount(
          agentWallet,
          reviewedUserAccount,
          readOnlyOptions,
        );
        const quote = await agentWallet.quoteSwap(quoteInput, readOnlyOptions);
        await assertActiveAgentWalletMatchesReviewedUserAccount(
          agentWallet,
          reviewedUserAccount,
          readOnlyOptions,
        );
        return quote;
      },
    }),
  };
}

async function assertActiveAgentWalletMatchesReviewedUserAccount(
  agentWallet: Pick<AgentWalletStatusGateway, "walletAddress">,
  reviewedUserAccount: HexAddress,
  options?: AgentWalletReadOnlyOptions,
): Promise<void> {
  const activeAddress = await agentWallet.walletAddress(options);
  if (activeAddress.toLowerCase() !== reviewedUserAccount.toLowerCase()) {
    throw new SweepDustError(
      "Active Agent Wallet account changed during quote submission",
      "PREVIEW_INTENT_INVALID",
      { check: "activeWallet", reasonCode: "active_account_changed_during_quote" },
    );
  }
}

function assertReviewedSettingsBinding(settings: SweepPipelineSettings, plan: SweepPlan): void {
  if (!plan.settingsHash || plan.settingsHash !== previewSettingsHash(settings)) {
    throw new SweepDustError(
      "Submitted sweep settings no longer match the reviewed Preview",
      "PREVIEW_INTENT_INVALID",
      { check: "settingsHash", reasonCode: "settings_changed" },
    );
  }
}

function assertReviewedPreviewExecutionBoundary(preview: SweepPreview, plan: SweepPlan): void {
  const serviceFee = preview.guardModePolicy.serviceFee;
  const sweepMode = plan.policy.sweepMode;
  if (sweepMode !== "single-destination" && sweepMode !== "per-chain-native") {
    throw new SweepDustError(
      "Reviewed Preview execution boundary is invalid",
      "PREVIEW_INTENT_INVALID",
      { check: "reviewedPreview", reasonCode: "execution_boundary_changed" },
    );
  }
  const sourceChainIdsMatch =
    preview.policyScope.sourceChainIds.length === plan.policy.sourceChainIds.length &&
    preview.policyScope.sourceChainIds.every((chainId, index) => chainId === plan.policy.sourceChainIds[index]);
  if (
    preview.userAccount !== plan.policy.userAccount ||
    preview.policyScope.sweepMode !== sweepMode ||
    !sourceChainIdsMatch ||
    preview.policyScope.executableProvider !== "metamask-agent-wallet" ||
    preview.guardModePolicy.executableProvider !== "metamask-agent-wallet" ||
    preview.guardModePolicy.executionProvider !== "metamask-agent-wallet" ||
    serviceFee.enabled !== false ||
    serviceFee.bps !== "0" ||
    serviceFee.recipient !== null ||
    serviceFee.capUsd !== "0"
  ) {
    throw new SweepDustError(
      "Reviewed Preview execution boundary is invalid",
      "PREVIEW_INTENT_INVALID",
      { check: "reviewedPreview", reasonCode: "execution_boundary_changed" },
    );
  }
  if (sweepMode === "single-destination") {
    if (
      !preview.destination ||
      preview.destination.chainId !== plan.policy.destinationChainId ||
      preview.destination.symbol !== plan.policy.destinationSymbol ||
      preview.policyScope.destinationChainId !== plan.policy.destinationChainId ||
      (preview.policyScope.destinationToken !== undefined &&
        !sameDestinationAsset(preview.policyScope.destinationToken, plan.policy.destinationAsset)) ||
      preview.policyScope.destinationSymbol !== plan.policy.destinationSymbol
    ) {
      throw new SweepDustError(
        "Reviewed Preview execution boundary is invalid",
        "PREVIEW_INTENT_INVALID",
        { check: "reviewedPreview", reasonCode: "execution_boundary_changed" },
      );
    }
    return;
  }
  if (
    preview.destination !== undefined ||
    preview.policyScope.destinationChainId !== undefined ||
    preview.policyScope.destinationSymbol !== undefined
  ) {
    throw new SweepDustError(
      "Reviewed Preview execution boundary is invalid",
      "PREVIEW_INTENT_INVALID",
      { check: "reviewedPreview", reasonCode: "execution_boundary_changed" },
    );
  }
}

function currentExecutionUnixSeconds(input: SweepPipelineInput): number {
  const current = input.currentUnixSeconds?.() ?? input.nowUnixSeconds;
  if (!Number.isSafeInteger(current) || current < 0) {
    throw new SweepDustError("Execution clock returned an invalid Unix timestamp", "INVARIANT_FAILED", {
      field: "currentUnixSeconds",
    });
  }
  return Math.max(input.nowUnixSeconds, current);
}

function freshExecutionTokenRegistry(input: SweepPipelineInput): LoadedTokenRegistry {
  const freshTokenRegistry = input.reloadTokenRegistry?.() ?? {
    tokens: input.tokenRegistry,
    metadata: input.tokenRegistryMetadata,
  };
  assertSignedTokenRegistryForExecute(freshTokenRegistry.metadata, input.env ?? process.env);
  assertTokenRegistryGovernanceForExecute(freshTokenRegistry.tokens, input.env ?? process.env);
  if (
    !input.tokenRegistryHash ||
    !freshTokenRegistry.metadata ||
    freshTokenRegistry.metadata.sha256 !== input.tokenRegistryHash
  ) {
    throw new SweepDustError(
      "Current token registry no longer matches the reviewed Preview",
      "PREVIEW_INTENT_INVALID",
      { check: "fresh_token_registry", reasonCode: "registry_changed" },
    );
  }
  return {
    tokens: freshTokenRegistry.tokens,
    metadata: freshTokenRegistry.metadata,
  };
}

export async function assertFreshReviewedExecutionState(input: SweepPipelineInput, plan: SweepPlan): Promise<void> {
  const tokenSteps = plan.steps.filter(
    (step): step is Extract<SweepStep, { type: "swap" | "bridge" }> =>
      (step.type === "swap" || step.type === "bridge") && step.quote.sellToken !== "native",
  );
  const nativeSteps = plan.steps.filter(
    (step): step is Extract<SweepStep, { type: "gas_top_up" | "native_bridge" }> =>
      step.type === "gas_top_up" || step.type === "native_bridge",
  );
  const nativeSellSteps = plan.steps.filter(
    (step): step is Extract<SweepStep, { type: "swap" | "bridge" }> =>
      (step.type === "swap" || step.type === "bridge") && step.quote.sellToken === "native",
  );
  if (tokenSteps.length === 0 && nativeSteps.length === 0 && nativeSellSteps.length === 0) {
    return;
  }

  const currentTokenByKey = new Map<string, DustBalance>();
  const freshFeesByStep = new Map<SweepStep, string>();
  if (tokenSteps.length > 0) {
    const tokenStepChainIds = Array.from(new Set(tokenSteps.map((step) =>
      step.type === "swap" ? step.chainId : step.sourceChainId
    )));
    const scanSnapshot = input.scanner.scanSnapshot
      ? await input.scanner.scanSnapshot(
        plan.policy.userAccount,
        tokenStepChainIds,
        input.settings.maxDustUsdPerToken,
        input.abortSignal ? { signal: input.abortSignal } : undefined,
      )
      : {
        balances: await input.scanner.scan(
          plan.policy.userAccount,
          tokenStepChainIds,
          input.settings.maxDustUsdPerToken,
          input.abortSignal ? { signal: input.abortSignal } : undefined,
        ),
      };
    const scannedBalances = scanSnapshot.balances;
    assertPreviewNotCancelled(input.abortSignal);
    assertCompleteScanCoverage(validatedScanCoverage(
      scanSnapshot.scanCoverage ?? input.scanner.scanCoverage?.(),
      tokenStepChainIds,
    ));
    const currentByToken = new Map<string, DustBalance>();
    for (const balance of scannedBalances) {
      const key = `${balance.chainId}:${balance.token.toLowerCase()}`;
      const existing = currentByToken.get(key);
      if (!existing || balance.balanceRaw > existing.balanceRaw) {
        currentByToken.set(key, balance);
      }
    }

    const currentPlannedBalances: DustBalance[] = [];
    for (const step of tokenSteps) {
      const key = `${step.balance.chainId}:${step.balance.token.toLowerCase()}`;
      const current = currentByToken.get(key);
      const permission = plan.policy.tokenPermissions.find((candidate) =>
        candidate.chainId === step.balance.chainId && candidate.token.toLowerCase() === step.balance.token.toLowerCase()
      );
      const executionBalance = current && permission
        ? balanceWithReviewedQuoteValuation(current, step, permission.maxUsdValue)
        : undefined;
      if (
        !current ||
        !permission ||
        !executionBalance ||
        typeof current.balanceRaw !== "bigint" ||
        !Number.isInteger(current.decimals) ||
        current.decimals < 0 ||
        current.decimals > 36 ||
        current.rawBalanceState === "unavailable" ||
        current.decimals !== step.balance.decimals ||
        current.balanceRaw < step.quote.sellAmountRaw ||
        !executionBalance.isDust ||
        compareDecimalStrings(executionBalance.usdValue, permission.maxUsdValue) > 0
      ) {
        throw new SweepDustError(
          "Current token balance no longer matches the reviewed Preview",
          "PREVIEW_INTENT_INVALID",
          { check: "fresh_token_balance", reasonCode: "balance_or_value_changed" },
        );
      }
      currentPlannedBalances.push(executionBalance);
      currentTokenByKey.set(key, executionBalance);
      const currentFeesUsd = assertFreshTokenFeeCaps(step, executionBalance, plan);
      freshFeesByStep.set(step, currentFeesUsd);
      assertFreshPositiveNetBenefit(
        executionBalance.usdValue,
        currentFeesUsd,
        plan.policy.minNetProfitUsd,
        plan.policy.allowUneconomicSwaps === true,
      );
    }
    const riskEngine = await createPipelineRiskEngine({
      tokenRegistry: input.tokenRegistry,
      balances: currentPlannedBalances,
      env: input.env ?? process.env,
      ...(input.settings.riskMode ? { riskMode: input.settings.riskMode } : {}),
      ...(input.adaptiveAdmissionProviderFetch
        ? { adaptiveAdmissionProviderFetch: input.adaptiveAdmissionProviderFetch }
        : {}),
      ...(input.abortSignal ? { abortSignal: input.abortSignal } : {}),
    });
    for (const balance of currentPlannedBalances) {
      const assessment = await riskEngine.assess(balance);
      if (!tokenRiskAllowsQuoteAndExecution(assessment)) {
        throw new SweepDustError(
          "Current token risk evidence blocks the reviewed Preview",
          "PREVIEW_INTENT_INVALID",
          { check: "fresh_token_risk", reasonCode: "risk_not_executable" },
        );
      }
    }
  }

  if (
    nativeSteps.length > 0 ||
    nativeSellSteps.length > 0 ||
    (tokenSteps.length > 0 && input.scanner.scanNativeBalances)
  ) {
    const nativeFeesByStep = await assertFreshReviewedNativeState(
      input,
      plan,
      nativeSteps,
      nativeSellSteps,
      tokenSteps,
      currentTokenByKey,
    );
    for (const [step, feeUsd] of nativeFeesByStep) {
      freshFeesByStep.set(step, feeUsd);
    }
  }
  if (plan.policy.maxTotalFeesUsd !== undefined) {
    let totalFreshFeesUsd = "0";
    for (const step of plan.steps) {
      totalFreshFeesUsd = addDecimalStrings(
        totalFreshFeesUsd,
        freshFeesByStep.get(step) ?? step.quote.estimatedFeesUsd,
      );
    }
    if (compareDecimalStrings(totalFreshFeesUsd, plan.policy.maxTotalFeesUsd) > 0) {
      throw freshFeeTokenError("fee_cap_exceeded");
    }
  }
}

function balanceWithReviewedQuoteValuation(
  current: DustBalance,
  step: Extract<SweepStep, { type: "swap" | "bridge" }>,
  maxUsdValue: string,
): DustBalance | undefined {
  const sourceUsdValue = step.quote.sourceUsdValue;
  if (
    current.executionEvidenceState === "unverified"
    && (
      !sourceUsdValue
      || !isBoundedUnsignedDecimalString(sourceUsdValue)
      || compareDecimalStrings(sourceUsdValue, "0") <= 0
    )
  ) {
    return undefined;
  }
  if (!sourceUsdValue || !isBoundedUnsignedDecimalString(sourceUsdValue)) {
    return current;
  }
  const conservativeUsdValue = compareDecimalStrings(current.usdValue, sourceUsdValue) > 0
    ? current.usdValue
    : sourceUsdValue;
  if (current.executionEvidenceState !== "unverified") {
    return {
      ...current,
      usdValue: conservativeUsdValue,
      isDust: compareDecimalStrings(conservativeUsdValue, maxUsdValue) <= 0,
    };
  }
  const { executionEvidenceUnavailableReason: _unavailableReason, ...balance } = current;
  return {
    ...balance,
    balanceRaw: step.quote.sellAmountRaw,
    humanAmount: step.quote.sellAmountHuman,
    usdValue: conservativeUsdValue,
    isDust: compareDecimalStrings(conservativeUsdValue, maxUsdValue) <= 0,
    executionEvidenceState: "verified",
  };
}

async function assertFreshReviewedNativeState(
  input: SweepPipelineInput,
  plan: SweepPlan,
  nativeSteps: Array<Extract<SweepStep, { type: "gas_top_up" | "native_bridge" }>>,
  nativeSellSteps: Array<Extract<SweepStep, { type: "swap" | "bridge" }>>,
  tokenSteps: Array<Extract<SweepStep, { type: "swap" | "bridge" }>>,
  currentTokenByKey: ReadonlyMap<string, DustBalance>,
): Promise<ReadonlyMap<SweepStep, string>> {
  if (!input.scanner.scanNativeBalances) {
    throw freshNativeBalanceError("native_scan_unavailable");
  }
  const chainIds = Array.from(new Set([
    ...nativeSteps.flatMap((step) => [step.sourceChainId, step.destinationChainId]),
    ...nativeSellSteps.map((step) => step.type === "swap" ? step.chainId : step.sourceChainId),
    ...tokenSteps.map((step) => step.type === "swap" ? step.chainId : step.sourceChainId),
  ]));
  let balances: NativeBalance[];
  try {
    balances = await input.scanner.scanNativeBalances(
      plan.policy.userAccount,
      chainIds,
      input.abortSignal ? { signal: input.abortSignal } : undefined,
    );
  } catch {
    assertPreviewNotCancelled(input.abortSignal);
    throw freshNativeBalanceError("native_scan_unavailable");
  }
  assertPreviewNotCancelled(input.abortSignal);

  const currentByChain = new Map<number, NativeBalance>();
  for (const balance of balances) {
    if (
      !chainIds.includes(balance.chainId) ||
      !isBoundedUnsignedDecimalString(balance.amount) ||
      !isBoundedUnsignedDecimalString(balance.usdValue) ||
      (balance.amountRaw !== undefined && strictNativeAmountRaw(balance.amountRaw) === undefined)
    ) {
      continue;
    }
    const existing = currentByChain.get(balance.chainId);
    if (!existing || compareDecimalStrings(balance.usdValue, existing.usdValue) < 0) {
      currentByChain.set(balance.chainId, balance);
    }
  }
  const currentFeesUsdByStep = assertFreshNativeNetworkFeeCaps(plan, currentByChain, currentTokenByKey);

  const reserveUsd = nativeGasReserveUsd(input.settings, input.env ?? process.env);
  const projectedUsd = new Map<number, string>();
  const projectedHuman = new Map<number, string>();
  const projectedRaw = new Map<number, bigint | undefined>();
  for (const chainId of chainIds) {
    const balance = currentByChain.get(chainId);
    projectedUsd.set(chainId, balance?.usdValue ?? "0");
    projectedHuman.set(chainId, balance?.amount ?? "0");
    projectedRaw.set(chainId, strictNativeAmountRaw(balance?.amountRaw));
  }

  for (const step of plan.steps) {
    if (
      step.type !== "swap" ||
      step.routeRole !== "source_native_consolidation" ||
      step.quote.sellToken === "native"
    ) {
      continue;
    }
    const nativeCreditUsd = compareDecimalStrings(step.balance.usdValue, step.quote.estimatedFeesUsd) > 0
      ? subtractDecimalStrings(step.balance.usdValue, step.quote.estimatedFeesUsd)
      : "0";
    projectedUsd.set(
      step.chainId,
      addDecimalStrings(projectedUsd.get(step.chainId) ?? "0", nativeCreditUsd),
    );
    projectedHuman.set(
      step.chainId,
      addDecimalStrings(
        projectedHuman.get(step.chainId) ?? "0",
        nativeRawAmountToHuman(step.quote.minBuyAmountRaw),
      ),
    );
    projectedRaw.set(
      step.chainId,
      (projectedRaw.get(step.chainId) ?? 0n) + step.quote.minBuyAmountRaw,
    );
  }

  for (const step of nativeSellSteps) {
    const sourceChainId = step.type === "swap" ? step.chainId : step.sourceChainId;
    const current = currentByChain.get(sourceChainId);
    const sourceRaw = projectedRaw.get(sourceChainId);
    if (
      !current ||
      !areNativeTokenSymbolsEquivalentForChain(sourceChainId, current.symbol, step.quote.sellSymbol)
    ) {
      throw freshNativeBalanceError("native_asset_changed");
    }
    const currentSellUsd = estimateNativeNetworkFeeUsd(current, step.quote.sellAmountHuman);
    if (currentSellUsd === undefined) {
      throw freshNativeBalanceError("native_value_unavailable");
    }
    if (sourceRaw !== undefined && sourceRaw < step.quote.sellAmountRaw) {
      throw freshNativeBalanceError("raw_balance_changed");
    }
    if (sourceRaw === undefined && compareDecimalStrings(current.amount, step.quote.sellAmountHuman) < 0) {
      throw freshNativeBalanceError("balance_or_reserve_changed");
    }
    const currentFeesUsd = currentFeesUsdByStep.get(step) ?? step.quote.estimatedFeesUsd;
    if (compareDecimalStrings(currentFeesUsd, plan.policy.maxGasAndFeesUsd) > 0) {
      throw freshNativeFeeError("fee_cap_exceeded");
    }
    assertFreshPositiveNetBenefit(
      currentSellUsd,
      currentFeesUsd,
      plan.policy.minNetProfitUsd,
      plan.policy.allowUneconomicSwaps === true,
    );
    const sourceUsd = projectedUsd.get(sourceChainId) ?? "0";
    const routeDebitUsd = addDecimalStrings(currentSellUsd, currentFeesUsd);
    if (compareDecimalStrings(sourceUsd, addDecimalStrings(routeDebitUsd, reserveUsd)) < 0) {
      throw freshNativeBalanceError("balance_or_reserve_changed");
    }
    projectedUsd.set(sourceChainId, subtractDecimalStrings(sourceUsd, routeDebitUsd));
    projectedHuman.set(
      sourceChainId,
      subtractDecimalStrings(projectedHuman.get(sourceChainId) ?? "0", step.quote.sellAmountHuman),
    );
    if (sourceRaw !== undefined) {
      projectedRaw.set(sourceChainId, sourceRaw - step.quote.sellAmountRaw);
    }
  }

  for (const step of plan.steps) {
    if (step.type !== "gas_top_up" && step.type !== "native_bridge") {
      continue;
    }
    const current = currentByChain.get(step.sourceChainId);
    const sourceRaw = projectedRaw.get(step.sourceChainId);
    if (
      (current && current.symbol.toLowerCase() !== step.fromSymbol.toLowerCase()) ||
      (!current && sourceRaw === undefined)
    ) {
      throw freshNativeBalanceError("native_asset_changed");
    }
    const routeDebitUsd = addDecimalStrings(step.estimatedUsdValue, step.quote.estimatedFeesUsd);
    const minimumSourceUsd = addDecimalStrings(routeDebitUsd, reserveUsd);
    const sourceUsd = projectedUsd.get(step.sourceChainId) ?? "0";
    const sourceHuman = projectedHuman.get(step.sourceChainId) ?? "0";
    if (
      compareDecimalStrings(sourceUsd, minimumSourceUsd) < 0 ||
      (sourceRaw === undefined && compareDecimalStrings(sourceHuman, step.amountHuman) < 0)
    ) {
      throw freshNativeBalanceError("balance_or_reserve_changed");
    }
    if (sourceRaw !== undefined && sourceRaw < step.quote.sellAmountRaw) {
      throw freshNativeBalanceError("raw_balance_changed");
    }

    projectedUsd.set(step.sourceChainId, subtractDecimalStrings(sourceUsd, routeDebitUsd));
    projectedHuman.set(
      step.sourceChainId,
      compareDecimalStrings(sourceHuman, step.amountHuman) >= 0
        ? subtractDecimalStrings(sourceHuman, step.amountHuman)
        : "0",
    );
    if (sourceRaw !== undefined) {
      projectedRaw.set(step.sourceChainId, sourceRaw - step.quote.sellAmountRaw);
    }

    const destinationCreditUsd = compareDecimalStrings(step.estimatedUsdValue, step.quote.estimatedFeesUsd) > 0
      ? subtractDecimalStrings(step.estimatedUsdValue, step.quote.estimatedFeesUsd)
      : "0";
    projectedUsd.set(
      step.destinationChainId,
      addDecimalStrings(projectedUsd.get(step.destinationChainId) ?? "0", destinationCreditUsd),
    );
    projectedRaw.set(
      step.destinationChainId,
      (projectedRaw.get(step.destinationChainId) ?? 0n) + step.quote.minBuyAmountRaw,
    );
  }

  const localGasSufficiencyChainIds = new Set(plan.localGasSufficiencyChainIds ?? []);
  const dependentFeesUsdByChain = tokenStepUsdTotalsBySourceChain(tokenSteps, (step) => step.quote.estimatedFeesUsd);
  for (const [chainId, dependentFeesUsd] of dependentFeesUsdByChain) {
    const projectedChainUsd = projectedUsd.get(chainId) ?? "0";
    if (localGasSufficiencyChainIds.has(chainId)) {
      const bufferedDependentFeesUsd = addDecimalStrings(
        dependentFeesUsd,
        multiplyDecimalByPercent(dependentFeesUsd, "25"),
      );
      if (
        compareDecimalStrings(projectedChainUsd, "0") <= 0 ||
        compareDecimalStrings(projectedChainUsd, bufferedDependentFeesUsd) <= 0
      ) {
        throw freshNativeBalanceError("balance_or_reserve_changed");
      }
      continue;
    }
    const requiredPreExecutionUsd = addDecimalStrings(reserveUsd, dependentFeesUsd);
    if (compareDecimalStrings(projectedChainUsd, requiredPreExecutionUsd) < 0) {
      throw freshNativeBalanceError("balance_or_reserve_changed");
    }
  }
  return currentFeesUsdByStep;
}

function assertFreshNativeNetworkFeeCaps(
  plan: SweepPlan,
  currentByChain: ReadonlyMap<number, NativeBalance>,
  currentTokenByKey: ReadonlyMap<string, DustBalance>,
): ReadonlyMap<SweepStep, string> {
  const currentFeesUsdByStep = new Map<SweepStep, string>(
    plan.steps.map((step) => [step, step.quote.estimatedFeesUsd]),
  );
  for (const step of plan.steps) {
    const gas = step.quote.gasEconomics;
    if (gas?.paymentMode !== "native" || !gas.networkFee?.usd) {
      continue;
    }
    const currentNative = currentByChain.get(step.quote.chainId);
    if (
      !currentNative
      || !areNativeTokenSymbolsEquivalentForChain(
        step.quote.chainId,
        currentNative.symbol,
        gas.networkFee.symbol,
      )
    ) {
      throw freshNativeFeeError("native_fee_price_unavailable");
    }
    const currentNetworkFeeUsd = estimateNativeNetworkFeeUsd(
      currentNative,
      gas.networkFee.amount,
    );
    if (currentNetworkFeeUsd === undefined) {
      throw freshNativeFeeError("native_fee_price_unavailable");
    }
    if (compareDecimalStrings(step.quote.estimatedFeesUsd, gas.networkFee.usd) < 0) {
      throw freshNativeFeeError("native_fee_binding_invalid");
    }
    const key = step.type === "swap" || step.type === "bridge"
      ? `${step.balance.chainId}:${step.balance.token.toLowerCase()}`
      : undefined;
    const currentToken = key ? currentTokenByKey.get(key) : undefined;
    const feesBeforeNetworkReprice =
      currentToken && (step.type === "swap" || step.type === "bridge")
        ? currentTokenRouteFeesUsd(step, currentToken)
        : step.quote.estimatedFeesUsd;
    const nonNetworkFeesUsd = subtractDecimalStrings(feesBeforeNetworkReprice, gas.networkFee.usd);
    const currentTotalFeesUsd = addDecimalStrings(nonNetworkFeesUsd, currentNetworkFeeUsd);
    currentFeesUsdByStep.set(step, currentTotalFeesUsd);
    if (compareDecimalStrings(currentTotalFeesUsd, plan.policy.maxGasAndFeesUsd) > 0) {
      throw freshNativeFeeError("fee_cap_exceeded");
    }
    if (step.type === "swap" || step.type === "bridge") {
      if (step.quote.sellToken === "native") {
        continue;
      }
      if (!currentToken) {
        throw freshProfitabilityError("current_value_unavailable");
      }
      assertFreshPositiveNetBenefit(
        currentToken.usdValue,
        currentTotalFeesUsd,
        plan.policy.minNetProfitUsd,
        plan.policy.allowUneconomicSwaps === true,
      );
    } else if (step.type === "native_bridge") {
      assertFreshPositiveNetBenefit(
        step.estimatedUsdValue,
        currentTotalFeesUsd,
        plan.policy.minNetProfitUsd,
        step.routeRole === "source_native_consolidation" && plan.policy.allowUneconomicSwaps === true,
      );
    }
  }
  return currentFeesUsdByStep;
}

function assertFreshTokenFeeCaps(
  step: Extract<SweepStep, { type: "swap" | "bridge" }>,
  current: DustBalance,
  plan: SweepPlan,
): string {
  const currentFeesUsd = currentTokenRouteFeesUsd(step, current);
  if (compareDecimalStrings(currentFeesUsd, plan.policy.maxGasAndFeesUsd) > 0) {
    throw freshFeeTokenError("fee_cap_exceeded");
  }
  return currentFeesUsd;
}

function currentTokenRouteFeesUsd(
  step: Extract<SweepStep, { type: "swap" | "bridge" }>,
  current: DustBalance,
): string {
  const gas = step.quote.gasEconomics;
  if (!gas) {
    return step.quote.estimatedFeesUsd;
  }
  const components = [
    {
      quotedUsd: gas.serviceFeeUsd,
      token: gas.serviceFeeToken,
      required: gas.paymentMode !== "native" && compareDecimalStrings(gas.serviceFeeUsd, "0") > 0,
    },
    {
      quotedUsd: gas.gaslessRelayFeeUsd,
      token: gas.feeToken,
      required: compareDecimalStrings(gas.gaslessRelayFeeUsd, "0") > 0,
    },
  ] as const;
  let quotedSourceFeesUsd = "0";
  let currentSourceFeesUsd = "0";
  for (const component of components) {
    if (!component.token) {
      if (component.required) {
        throw freshFeeTokenError("fee_token_price_unavailable");
      }
      continue;
    }
    if (
      component.token.assetHash !== gas.sourceAssetHash
      || component.token.chainId !== current.chainId
      || component.token.symbol.toLowerCase() !== current.symbol.toLowerCase()
      || component.token.decimals !== current.decimals
      || compareDecimalStrings(component.token.usd, component.quotedUsd) !== 0
    ) {
      throw freshFeeTokenError("fee_token_binding_invalid");
    }
    const amountRaw = parseUint256DecimalString(component.token.amountRaw);
    if (amountRaw === undefined || amountRaw <= 0n || amountRaw > current.balanceRaw) {
      throw freshFeeTokenError("fee_token_binding_invalid");
    }
    const currentUsd = estimateRawTokenAmountUsd(current.usdValue, current.balanceRaw, amountRaw);
    if (currentUsd === undefined) {
      throw freshFeeTokenError("fee_token_price_unavailable");
    }
    quotedSourceFeesUsd = addDecimalStrings(quotedSourceFeesUsd, component.quotedUsd);
    currentSourceFeesUsd = addDecimalStrings(currentSourceFeesUsd, currentUsd);
  }
  if (compareDecimalStrings(step.quote.estimatedFeesUsd, quotedSourceFeesUsd) < 0) {
    throw freshFeeTokenError("fee_token_binding_invalid");
  }
  return addDecimalStrings(
    subtractDecimalStrings(step.quote.estimatedFeesUsd, quotedSourceFeesUsd),
    currentSourceFeesUsd,
  );
}

function estimateRawTokenAmountUsd(
  balanceUsd: string,
  balanceRaw: bigint,
  amountRaw: bigint,
): string | undefined {
  if (
    balanceRaw <= 0n
    || amountRaw < 0n
    || amountRaw > balanceRaw
    || !isBoundedUnsignedDecimalString(balanceUsd)
  ) {
    return undefined;
  }
  const [integer = "0", fraction = ""] = balanceUsd.split(".", 2);
  const scale = Math.max(fraction.length, 18);
  const scaledBalanceUsd = BigInt(`${integer}${fraction.padEnd(scale, "0")}`);
  const numerator = scaledBalanceUsd * amountRaw;
  const roundedUp = numerator === 0n ? 0n : (numerator + balanceRaw - 1n) / balanceRaw;
  const raw = roundedUp.toString().padStart(scale + 1, "0");
  const resultInteger = raw.slice(0, -scale);
  const resultFraction = raw.slice(-scale).replace(/0+$/u, "");
  return resultFraction.length === 0 ? resultInteger : `${resultInteger}.${resultFraction}`;
}

function freshFeeTokenError(reasonCode: string): SweepDustError {
  return new SweepDustError(
    "Current fee-token value no longer fits the reviewed operation",
    "PREVIEW_INTENT_INVALID",
    { check: "fresh_fee_token", reasonCode },
  );
}

function freshNativeFeeError(reasonCode: string): SweepDustError {
  return new SweepDustError(
    "Current native network fee no longer fits the reviewed fee cap",
    "PREVIEW_INTENT_INVALID",
    { check: "fresh_native_network_fee", reasonCode },
  );
}

function assertFreshPositiveNetBenefit(
  grossUsd: string,
  estimatedFeesUsd: string,
  minimumNetUsd: string,
  allowUneconomicSwaps: boolean,
): void {
  if (allowUneconomicSwaps) {
    if (compareDecimalStrings(grossUsd, "0") <= 0) {
      throw freshProfitabilityError("zero_value_changed");
    }
    return;
  }
  if (
    compareDecimalStrings(grossUsd, estimatedFeesUsd) <= 0 ||
    compareDecimalStrings(
      expectedNetUsd({ grossUsd, estimatedFeesUsd }),
      minimumNetUsd,
    ) < 0
  ) {
    throw freshProfitabilityError("net_benefit_changed");
  }
}

function freshProfitabilityError(reasonCode: string): SweepDustError {
  return new SweepDustError(
    "Current route no longer has a positive reviewed net benefit",
    "PREVIEW_INTENT_INVALID",
    { check: "fresh_profitability", reasonCode },
  );
}

function strictNativeAmountRaw(value: string | undefined): bigint | undefined {
  return parseUint256DecimalString(value);
}

function freshNativeBalanceError(reasonCode: string): SweepDustError {
  return new SweepDustError(
    "Current native balance no longer preserves the reviewed route and reserve",
    "PREVIEW_INTENT_INVALID",
    { check: "fresh_native_balance", reasonCode },
  );
}

async function createPipelineRiskEngine(input: {
  tokenRegistry: TokenMetadata[];
  balances: DustBalance[];
  riskMode?: "safe-only" | "include-unknown";
  env: NodeJS.ProcessEnv;
  adaptiveAdmissionProviderFetch?: FetchAdaptiveAdmissionProvider;
  adaptiveAdmissionPreviewCache?: AdaptiveAdmissionPreviewTtlCache;
  abortSignal?: AbortSignal;
}): Promise<ConservativeRiskEngine> {
  const safetyFeed = await loadTokenSafetyFeedWithEvidenceFromEnv(input.env, {
    tokenCandidates: tokenCandidatesForSafetyFeed(input.tokenRegistry, input.balances),
    ...(input.adaptiveAdmissionProviderFetch
      ? {
        fetchSafetyFeed: (url, options) => input.adaptiveAdmissionProviderFetch!(url, {
          signal: options.signal,
          ...(options.headers ? { headers: options.headers } : {}),
          ...(options.redirect ? { redirect: options.redirect } : {}),
        }),
      }
      : {}),
    ...(input.abortSignal ? { abortSignal: input.abortSignal } : {}),
  });
  assertPreviewNotCancelled(input.abortSignal);
  const adaptiveAdmission = await loadAdaptiveTokenAdmissionFromEnv(input.env, {
    tokenCandidates: tokenCandidatesForAdaptiveAdmission(input.tokenRegistry, input.balances),
    ...(input.adaptiveAdmissionProviderFetch
      ? { fetchProviderEvidence: input.adaptiveAdmissionProviderFetch }
      : {}),
    ...(input.adaptiveAdmissionPreviewCache
      ? { previewCache: input.adaptiveAdmissionPreviewCache }
      : {}),
    goPlusEvidenceByToken: safetyFeed.goPlusEvidenceByToken,
    ...(input.abortSignal ? { abortSignal: input.abortSignal } : {}),
  });
  assertPreviewNotCancelled(input.abortSignal);
  const adaptiveAdmissionEntries = [
    ...adaptiveAdmission.entries,
    ...(adaptiveAdmission.required
      ? tokenMetadataRejectsForAdaptiveAdmission(input.tokenRegistry, input.balances)
      : []),
  ];
  return new ConservativeRiskEngine({
    allowlist: tokenRiskEntries(input.tokenRegistry),
    blocklist: [],
    safetyFeed: safetyFeed.entries,
    unknownTokenMode: input.riskMode === "include-unknown" ? "adaptive" : "block",
    ...(adaptiveAdmission.configured || adaptiveAdmissionEntries.length > 0
      ? { adaptiveAdmission: adaptiveAdmissionEntries }
      : {}),
    requireAdaptiveAdmission: adaptiveAdmission.required,
  });
}

function assertExecuteReasoningGate(input: SweepPipelineInput, gateInput: SweepReasoningGateInput): void {
  const decision = evaluateSweepReasoningGate(gateInput);
  if (decision.verdict !== "ALLOW") {
    input.statusStore?.addEvent(
      input.sweepId ?? "sweep-dust",
      "policy",
      "Sweep reasoning gate blocked execution",
      {
        gate: sweepReasoningGateName,
        verdict: decision.verdict,
        stage: decision.stage,
        reasonCodes: decision.reasonCodes,
        checks: decision.checks,
      },
    );
  }
  assertSweepReasoningGate(gateInput, decision);
}

function collectingDestinationBalanceCheckpointSink(
  sink: SweepExecutionCheckpointSink | undefined,
  checks: Map<string, PostExecutionDestinationBalanceCheck>,
): SweepExecutionCheckpointSink {
  return async (checkpoint) => {
    await sink?.(checkpoint);
    if (checkpoint.postExecutionDestinationBalanceCheck) {
      checks.set(checkpoint.quoteId, { ...checkpoint.postExecutionDestinationBalanceCheck });
    }
  };
}

function executionCheckpointSink(
  jobStore: SweepJobStore | undefined,
  sweepId: string,
): ((checkpoint: SweepExecutionCheckpoint) => void) | undefined {
  if (!jobStore) {
    return undefined;
  }
  return (checkpoint) => {
    const current = jobStore.get(sweepId);
    if (!current) {
      throw new SweepDustError("Execution checkpoint job is unavailable", "INVARIANT_FAILED");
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

function executionResultTerminalAudit(
  result: SweepExecutionResult,
  jobStatus: SweepJob["status"],
): SweepJobTransitionAuditInput {
  const failedOutcomes = (result.assetOutcomes ?? []).filter((outcome) => outcome.status === "failed");
  const metadata = {
    completedSourceNetworkCount: result.executionGroupCompletedCount ?? 0,
    failedSourceNetworkCount: result.executionGroupFailedCount ?? 0,
    remainingSourceNetworkCount: result.executionGroupRemainingCount ?? 0,
    agentWalletQuoteIds: result.agentWalletQuoteIds,
    pollingIds: result.pollingIds,
    transactionHashes: result.transactionHashes,
    reasonCodes: [...new Set(result.errors)],
    affectedOperationCount: failedOutcomes.length,
    affectedChainIds: [...new Set(failedOutcomes.map((outcome) => outcome.chainId))],
  };
  if (jobStatus === "completed") {
    return { type: "completed", userVisibleMessage: "Sweep execution completed", metadata };
  }
  if (jobStatus === "awaiting_mfa") {
    return {
      type: "awaiting_mfa",
      userVisibleMessage: "Sweep execution is awaiting MetaMask approval",
      metadata,
    };
  }
  if (jobStatus === "cancelled") {
    return { type: "cancelled", userVisibleMessage: "Sweep execution was cancelled", metadata };
  }
  if (jobStatus === "failed") {
    return { type: "failed", userVisibleMessage: "Sweep execution finished with failures", metadata };
  }
  return { type: "executing", userVisibleMessage: "Sweep execution remains unresolved", metadata };
}

function executionResultJobPatch(
  jobStore: SweepJobStore | undefined,
  sweepId: string,
  result: SweepExecutionResult,
  executionGroupCount: number,
  terminal: Pick<SweepJob, "status" | "errors">,
): Pick<SweepJob,
  "status" |
  "errors" |
  "transactionHashes" |
  "quoteIds" |
  "pollingIds" |
  "creditedRecoveryQuoteIds" |
  "balanceVerifiedRecoveryQuoteIds"
> &
  Partial<Pick<SweepJob,
    "assetOutcomes" |
    "chainExecutionTotalCount" |
    "chainExecutionCompletedCount" |
    "chainExecutionFailedCount" |
    "chainExecutionRemainingCount"
  >> {
  const current = jobStore?.get(sweepId);
  const quoteIds = uniqueInternalIds([...(current?.quoteIds ?? []), ...result.agentWalletQuoteIds]);
  const pollingIds = uniqueInternalIds([...(current?.pollingIds ?? []), ...result.pollingIds]);
  const completedQuoteIds = uniqueInternalIds(result.completedAgentWalletQuoteIds ?? []);
  if (completedQuoteIds.some((quoteId) => !quoteIds.includes(quoteId))) {
    throw new SweepDustError("Executor returned an unknown completed quote id", "INVARIANT_FAILED");
  }
  const unresolvedSubmittedAttempt = result.executionStateUncertain === true ||
    (result.executionStateUncertain === undefined &&
      terminal.status === "failed" &&
      quoteIds.length > 0 &&
      !terminal.errors.includes("native_gas_top_up_not_ready"));
  const exactGroupProgress = executionGroupProgressPatch(result, executionGroupCount);
  return {
    status: unresolvedSubmittedAttempt ? "running" : terminal.status,
    errors: unresolvedSubmittedAttempt
      ? uniqueInternalIds([...terminal.errors, sweepJobSubmissionStateUnknown])
      : terminal.errors,
    transactionHashes: uniqueInternalIds([
      ...(current?.transactionHashes ?? []),
      ...result.transactionHashes,
    ]),
    quoteIds,
    pollingIds,
    creditedRecoveryQuoteIds: uniqueInternalIds([
      ...(current?.creditedRecoveryQuoteIds ?? []),
      ...completedQuoteIds,
    ]),
    balanceVerifiedRecoveryQuoteIds: terminal.status === "completed" && result.status === "completed"
      ? uniqueInternalIds([
        ...(current?.balanceVerifiedRecoveryQuoteIds ?? []),
        ...completedQuoteIds,
      ])
      : [...(current?.balanceVerifiedRecoveryQuoteIds ?? [])],
    ...(result.assetOutcomes
      ? { assetOutcomes: result.assetOutcomes.map(({ reason: _reason, ...outcome }) => outcome) }
      : {}),
    ...exactGroupProgress,
    ...(terminal.status === "completed"
      ? {
          chainExecutionTotalCount: executionGroupCount,
          chainExecutionCompletedCount: executionGroupCount,
          chainExecutionFailedCount: 0,
          chainExecutionRemainingCount: 0,
        }
      : {}),
  };
}

function executionGroupProgressPatch(
  result: SweepExecutionResult,
  expectedTotalCount: number,
): Partial<Pick<SweepJob,
  "chainExecutionTotalCount" |
  "chainExecutionCompletedCount" |
  "chainExecutionFailedCount" |
  "chainExecutionRemainingCount"
>> {
  const values = [
    result.executionGroupTotalCount,
    result.executionGroupCompletedCount,
    result.executionGroupFailedCount,
    result.executionGroupRemainingCount,
  ];
  if (!values.every((value) => Number.isSafeInteger(value) && value !== undefined && value >= 0)) {
    return {};
  }
  const [total, completed, failed, remaining] = values as [number, number, number, number];
  if (total !== expectedTotalCount || completed + failed + remaining !== total) {
    throw new SweepDustError("Executor returned inconsistent source-network progress", "INVARIANT_FAILED");
  }
  return {
    chainExecutionTotalCount: total,
    chainExecutionCompletedCount: completed,
    chainExecutionFailedCount: failed,
    chainExecutionRemainingCount: remaining,
  };
}

function uniqueInternalIds<T extends string>(values: T[]): T[] {
  return [...new Set(values)];
}

function executeBindingContext(input: {
  plan: SweepPlan;
  previewIntentHash?: string;
  tokenRegistryHash?: string;
  nativeGasReserveUsd: string;
  maxDustUsdPerToken: string;
  slippagePercent: string;
  maxSlippagePercent: string;
  quoteStrategy: AgentWalletQuoteStrategy;
}): AgentWalletExecuteBinding {
  if (!input.previewIntentHash) {
    throw new SweepDustError("Execute binding requires a reviewed preview intent hash", "PREVIEW_INTENT_REQUIRED");
  }
  if (!input.tokenRegistryHash) {
    throw new SweepDustError("Execute binding requires a governed token registry hash", "INVARIANT_FAILED");
  }
  const policy = input.plan.policy;
  const sweepMode = policy.sweepMode;
  if (sweepMode !== "single-destination" && sweepMode !== "per-chain-native") {
    throw new SweepDustError("Execute binding requires explicit sweepMode", "INVARIANT_FAILED", {
      field: "sweepMode",
    });
  }
  const common = {
    previewIntentHash: input.previewIntentHash,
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
  if (sweepMode === "per-chain-native") {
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

function validatedScanCoverage(
  coverage: BalanceScanCoverage | undefined,
  requestedChainIds: number[],
): BalanceScanCoverage | undefined {
  if (!coverage) {
    return undefined;
  }
  const requested = [...new Set(requestedChainIds)];
  const fields = [
    coverage.requestedChainIds,
    coverage.completedChainIds,
    coverage.failedChainIds,
    coverage.uncoveredChainIds,
  ];
  if (fields.some((values) =>
    !Array.isArray(values) ||
    values.some((chainId) => !Number.isSafeInteger(chainId) || !requested.includes(chainId)) ||
    new Set(values).size !== values.length
  )) {
    throw invalidScanCoverage();
  }
  if (
    coverage.requestedChainIds.length !== requested.length ||
    requested.some((chainId) => !coverage.requestedChainIds.includes(chainId))
  ) {
    throw invalidScanCoverage();
  }
  const completed = new Set(coverage.completedChainIds);
  const failed = new Set(coverage.failedChainIds);
  const uncovered = new Set(coverage.uncoveredChainIds);
  if (requested.some((chainId) =>
    Number(completed.has(chainId)) + Number(failed.has(chainId)) + Number(uncovered.has(chainId)) !== 1
  )) {
    throw invalidScanCoverage();
  }
  const normalized: BalanceScanCoverage = {
    requestedChainIds: requested,
    completedChainIds: requested.filter((chainId) => completed.has(chainId)),
    failedChainIds: requested.filter((chainId) => failed.has(chainId)),
    uncoveredChainIds: requested.filter((chainId) => uncovered.has(chainId)),
    complete: completed.size === requested.length && failed.size === 0 && uncovered.size === 0,
  };
  if (coverage.complete !== normalized.complete) {
    throw invalidScanCoverage();
  }
  return normalized;
}

function assertCompleteScanCoverage(coverage: BalanceScanCoverage | undefined): void {
  if (!coverage || coverage.complete) {
    return;
  }
  throw new SweepDustError(
    "Execution requires a complete source-chain inventory scan",
    "PREVIEW_INTENT_INVALID",
    {
      check: "scan_coverage",
      failedChainCount: coverage.failedChainIds.length,
      uncoveredChainCount: coverage.uncoveredChainIds.length,
    },
  );
}

function invalidScanCoverage(): SweepDustError {
  return new SweepDustError("Balance scanner returned invalid source-chain coverage", "INVARIANT_FAILED", {
    check: "scan_coverage",
  });
}

function applyUserTokenFilters(
  balances: DustBalance[],
  settings: Pick<SweepPipelineSettings, "includeTokens" | "ignoreTokens">,
): DustBalance[] {
  const include = new Set((settings.includeTokens ?? []).map(tokenFilterKey));
  const ignore = new Set((settings.ignoreTokens ?? []).map(tokenFilterKey));

  return balances.filter((balance) => {
    const key = tokenFilterKey(balance);
    if (ignore.has(key)) {
      return false;
    }
    return include.size === 0 || include.has(key);
  });
}

async function addNativeGasTopUps({
  plan,
  scanner,
  userAccount,
  quoteEngine,
  reserveUsd,
  nativeBalances: suppliedNativeBalances,
  preplannedGasTopUps,
  previewDeadlineMilliseconds,
  nowMilliseconds = Date.now,
  abortSignal,
}: {
  plan: SweepPlan;
  scanner: BalanceScanner;
  userAccount: HexAddress;
  quoteEngine: QuoteEngine;
  reserveUsd: string;
  nativeBalances?: NativeBalance[];
  preplannedGasTopUps?: PreplannedGasTopUps;
  previewDeadlineMilliseconds?: number;
  nowMilliseconds?: () => number;
  abortSignal?: AbortSignal;
}): Promise<SweepPlan> {
  assertPreviewNotCancelled(abortSignal);
  if (plan.steps.length === 0 || (!suppliedNativeBalances && !scanner.scanNativeBalances)) {
    return plan;
  }

  const relevantChainIds = nativeRouteScopeChainIds(
    plan.policy,
    plan.steps.map((step) => step.quote.chainId),
  );
  let nativeBalances = suppliedNativeBalances;
  if (!nativeBalances) {
    try {
      nativeBalances = await scanner.scanNativeBalances!(
        userAccount,
        relevantChainIds,
        abortSignal ? { signal: abortSignal } : undefined,
      );
    } catch {
      assertPreviewNotCancelled(abortSignal);
      return plan;
    }
  }
  const topUpsByTargetChainId = new Map<number, GasTopUpStep>();
  const localGasSufficiencyChainIds = new Set<number>();
  const blockedTargetChainReasons = new Map<number, {
    reason: string;
    diagnosticCode?: SweepPlan["skipped"][number]["diagnosticCode"];
  }>();
  const steps: SweepPlan["steps"] = [];
  const skipped = [...plan.skipped];
  const plannedFundingDebitsUsd = new Map<number, string>();
  const plannedNativeCredits = new Map<number, { amountRaw: bigint; usdValue: string }>();
  const dependentFeesUsdByChain = tokenStepUsdTotalsBySourceChain(plan.steps, (step) => step.quote.estimatedFeesUsd);
  let totalMovedUsd = "0";
  let expectedNetProfitUsd = "0";
  let totalFeesUsd = "0";

  for (const step of plan.steps) {
    if (step.type === "gas_top_up") {
      steps.push(step);
      totalFeesUsd = addDecimalStrings(totalFeesUsd, step.quote.estimatedFeesUsd);
      continue;
    }
    if (step.type === "native_bridge") {
      if (step.routeRole === "source_native_consolidation") {
        const reviewedSwaps = plan.steps.filter((candidate): candidate is Extract<SweepStep, { type: "swap" }> =>
          candidate.type === "swap" &&
          candidate.routeRole === "source_native_consolidation" &&
          candidate.chainId === step.sourceChainId
        );
        const retainedSwaps = steps.filter((candidate): candidate is Extract<SweepStep, { type: "swap" }> =>
          candidate.type === "swap" &&
          candidate.routeRole === "source_native_consolidation" &&
          candidate.chainId === step.sourceChainId
        );
        if (retainedSwaps.length !== reviewedSwaps.length) {
          const blocker = skipped.find((candidate) => reviewedSwaps.some((reviewed) =>
            candidate.chainId === reviewed.balance.chainId &&
            candidate.token.toLowerCase() === reviewed.balance.token.toLowerCase()
          ));
          for (const retained of retainedSwaps) {
            if (!skipped.some((candidate) =>
              candidate.chainId === retained.balance.chainId &&
              candidate.token.toLowerCase() === retained.balance.token.toLowerCase()
            )) {
              skipped.push({
                chainId: retained.balance.chainId,
                token: retained.balance.token,
                symbol: retained.balance.symbol,
                code: "policy",
                reason: blocker?.reason ?? "Source-native consolidation group is incomplete and cannot be executed safely",
                ...(blocker?.diagnosticCode ? { diagnosticCode: blocker.diagnosticCode } : {}),
              });
            }
          }
          removeSteps(steps, (candidate) =>
            candidate.type === "swap" &&
            candidate.routeRole === "source_native_consolidation" &&
            candidate.chainId === step.sourceChainId
          );
          const stillHasDependentStep = steps.some((candidate) =>
            "balance" in candidate && candidate.quote.chainId === step.sourceChainId
          );
          if (!stillHasDependentStep) {
            removeSteps(steps, (candidate) =>
              candidate.type === "gas_top_up" && candidate.destinationChainId === step.sourceChainId
            );
          }
          continue;
        }
      }
      steps.push(step);
      totalFeesUsd = addDecimalStrings(totalFeesUsd, step.quote.estimatedFeesUsd);
      if (isSingleDestinationPolicy(plan.policy)) {
        addPlannedDestinationNativeCredit(plannedNativeCredits, plan.policy.destinationChainId, step);
      }
      continue;
    }

    const targetChainId = step.quote.chainId;
    const existingTopUp = topUpsByTargetChainId.get(targetChainId);
    if (!existingTopUp && !blockedTargetChainReasons.has(targetChainId)) {
      const preplannedTopUp = preplannedGasTopUps?.get(targetChainId);
      const dependentFeesUsd = dependentFeesUsdByChain.get(targetChainId) ?? "0";
      const targetReserveUsd = addDecimalStrings(reserveUsd, dependentFeesUsd);
      const topUp = previewQuoteBudgetReached(previewDeadlineMilliseconds, nowMilliseconds)
        ? {
          status: "blocked" as const,
          reason: previewDeadlineReason,
          diagnosticCode: "preview_deadline",
        }
        : preplannedTopUp?.targetReserveUsd === targetReserveUsd
        ? { status: "quoted" as const, step: preplannedTopUp }
        : await quoteNativeGasTopUpForChain({
          targetChainId,
          preferredFundingSourceChainId: preferredNativeFundingChainId(plan.policy, targetChainId),
          candidateFundingSourceChainIds: relevantChainIds,
          targetReserveUsd,
          fundingReserveUsd: reserveUsd,
          maxGasAndFeesUsd: plan.policy.maxGasAndFeesUsd,
          dependentFeesUsd,
          nativeBalances: nativeBalancesWithPlannedCredits(nativeBalances, plannedNativeCredits),
          plannedFundingDebitsUsd,
          quoteEngine,
          userAccount: plan.policy.userAccount,
          recipient: plan.policy.recipient,
        });

      if (topUp.status === "quoted") {
        const feeWithTopUpAndStep = addDecimalStrings(
          totalFeesUsd,
          addDecimalStrings(topUp.step.quote.estimatedFeesUsd, step.quote.estimatedFeesUsd),
        );
        if (
          plan.policy.maxTotalFeesUsd !== undefined &&
          compareDecimalStrings(feeWithTopUpAndStep, plan.policy.maxTotalFeesUsd) > 0
        ) {
          blockedTargetChainReasons.set(targetChainId, {
            reason: `Native gas top-up fee would exceed batch fee cap ${plan.policy.maxTotalFeesUsd}`,
            diagnosticCode: "policy_fee_cap",
          });
        } else {
          const nextTotalMovedUsd = addDecimalStrings(totalMovedUsd, topUp.step.estimatedUsdValue);
          topUpsByTargetChainId.set(targetChainId, topUp.step);
          steps.push(topUp.step);
          totalFeesUsd = addDecimalStrings(totalFeesUsd, topUp.step.quote.estimatedFeesUsd);
          addPlannedFundingDebit(
            plannedFundingDebitsUsd,
            topUp.step.sourceChainId,
            addDecimalStrings(topUp.step.estimatedUsdValue, topUp.step.quote.estimatedFeesUsd),
          );
          totalMovedUsd = nextTotalMovedUsd;
          expectedNetProfitUsd = subtractDecimalStrings(
            expectedNetProfitUsd,
            topUp.step.quote.estimatedFeesUsd,
          );
        }
      } else if (topUp.status === "not_needed") {
        if (topUp.localGasSufficiency) {
          localGasSufficiencyChainIds.add(targetChainId);
        }
      } else if (topUp.status === "blocked") {
        blockedTargetChainReasons.set(targetChainId, {
          reason: topUp.reason,
          diagnosticCode: topUp.diagnosticCode,
        });
      }
    }

    const blocked = blockedTargetChainReasons.get(targetChainId);
    if (blocked) {
      skipped.push({
        chainId: step.balance.chainId,
        token: step.balance.token,
        symbol: step.balance.symbol,
        code: "policy",
        reason: blocked.reason,
        ...(blocked.diagnosticCode ? { diagnosticCode: blocked.diagnosticCode } : {}),
      });
      continue;
    }

    if (compareDecimalStrings(step.quote.estimatedFeesUsd, plan.policy.maxGasAndFeesUsd) > 0) {
      skipped.push({
        chainId: step.balance.chainId,
        token: step.balance.token,
        symbol: step.balance.symbol,
        code: "policy",
        reason: `Route fee ${step.quote.estimatedFeesUsd} USD would exceed per-operation fee cap ${plan.policy.maxGasAndFeesUsd}`,
        diagnosticCode: "policy_fee_cap",
      });
      continue;
    }

    if (
      plan.policy.maxTotalFeesUsd !== undefined &&
      compareDecimalStrings(addDecimalStrings(totalFeesUsd, step.quote.estimatedFeesUsd), plan.policy.maxTotalFeesUsd) > 0
    ) {
      skipped.push({
        chainId: step.balance.chainId,
        token: step.balance.token,
        symbol: step.balance.symbol,
        code: "policy",
        reason: `Route fee ${step.quote.estimatedFeesUsd} USD would exceed batch fee cap ${plan.policy.maxTotalFeesUsd}`,
        diagnosticCode: "policy_fee_cap",
      });
      continue;
    }

    steps.push(step);
    totalFeesUsd = addDecimalStrings(totalFeesUsd, step.quote.estimatedFeesUsd);
      if (isSingleDestinationPolicy(plan.policy)) {
        addPlannedDestinationNativeCredit(plannedNativeCredits, plan.policy.destinationChainId, step);
      }
    totalMovedUsd = addDecimalStrings(totalMovedUsd, step.balance.usdValue);
    expectedNetProfitUsd = addDecimalStrings(expectedNetProfitUsd, expectedNetUsd({
      grossUsd: step.balance.usdValue,
      estimatedFeesUsd: step.quote.estimatedFeesUsd,
    }));
  }

  const retainedLocalGasSufficiencyChainIds = [...localGasSufficiencyChainIds]
    .filter((chainId) => steps.some((step) =>
      (step.type === "swap" || step.type === "bridge") && step.quote.chainId === chainId
    ))
    .sort((left, right) => left - right);
  const { localGasSufficiencyChainIds: _ignoredLocalGasChains, ...basePlan } = plan;

  return {
    ...basePlan,
    steps,
    skipped,
    expectedNetProfitUsd: executableStepsNetUsd(steps),
    ...(retainedLocalGasSufficiencyChainIds.length > 0
      ? { localGasSufficiencyChainIds: retainedLocalGasSufficiencyChainIds }
      : {}),
  };
}

function removeSteps(
  steps: SweepPlan["steps"],
  predicate: (step: SweepPlan["steps"][number]) => boolean,
): void {
  for (let index = steps.length - 1; index >= 0; index -= 1) {
    const step = steps[index];
    if (step && predicate(step)) {
      steps.splice(index, 1);
    }
  }
}

function executableStepsNetUsd(steps: SweepPlan["steps"]): string {
  return steps.reduce((total, step) => {
    if (step.type === "gas_top_up") {
      return subtractDecimalStrings(total, step.quote.estimatedFeesUsd);
    }
    if (step.type === "native_bridge") {
      if (step.routeRole === "source_native_consolidation") {
        return subtractDecimalStrings(total, step.quote.estimatedFeesUsd);
      }
      return addDecimalStrings(total, expectedNetUsd({
        grossUsd: step.estimatedUsdValue,
        estimatedFeesUsd: step.quote.estimatedFeesUsd,
      }));
    }
    return addDecimalStrings(total, expectedNetUsd({
      grossUsd: step.balance.usdValue,
      estimatedFeesUsd: step.quote.estimatedFeesUsd,
    }));
  }, "0");
}

function addPlannedDestinationNativeCredit(
  plannedNativeCredits: Map<number, { amountRaw: bigint; usdValue: string }>,
  destinationChainId: number,
  step: SweepPlan["steps"][number],
): void {
  const creditedChainId = stepNativeCreditChainId(step);
  if (creditedChainId !== destinationChainId) {
    return;
  }
  if (step.quote.buyToken !== "native" || step.quote.valueRaw <= 0n) {
    return;
  }

  const creditUsd = stepNativeCreditUsd(step);
  if (compareDecimalStrings(creditUsd, "0") <= 0) {
    return;
  }

  const current = plannedNativeCredits.get(destinationChainId);
  plannedNativeCredits.set(destinationChainId, {
    amountRaw: (current?.amountRaw ?? 0n) + step.quote.valueRaw,
    usdValue: addDecimalStrings(current?.usdValue ?? "0", creditUsd),
  });
}

function stepNativeCreditChainId(step: SweepPlan["steps"][number]): number | undefined {
  if (step.type === "swap") {
    return step.chainId;
  }
  if (step.type === "bridge" || step.type === "gas_top_up" || step.type === "native_bridge") {
    return step.destinationChainId;
  }
  return undefined;
}

function stepNativeCreditUsd(step: SweepPlan["steps"][number]): string {
  if (step.type === "gas_top_up" || step.type === "native_bridge") {
    return step.estimatedUsdValue;
  }
  return expectedNetUsd({
    grossUsd: step.balance.usdValue,
    estimatedFeesUsd: step.quote.estimatedFeesUsd,
  });
}

function nativeBalancesWithPlannedCredits(
  nativeBalances: NativeBalance[],
  plannedNativeCredits: Map<number, { amountRaw: bigint; usdValue: string }>,
): NativeBalance[] {
  if (plannedNativeCredits.size === 0) {
    return nativeBalances;
  }

  const balancesByChainId = new Map(nativeBalances.map((balance) => [balance.chainId, balance]));
  for (const [chainId, credit] of plannedNativeCredits) {
    const current = balancesByChainId.get(chainId);
    balancesByChainId.set(chainId, {
      chainId,
      symbol: current?.symbol ?? nativeSymbolsByChainId.get(chainId) ?? "ETH",
      amount: addDecimalStrings(current?.amount ?? "0", nativeRawAmountToHuman(credit.amountRaw)),
      usdValue: addDecimalStrings(current?.usdValue ?? "0", credit.usdValue),
      assetId: current?.assetId ?? `eip155:${chainId}/slip44:60`,
    });
  }

  return Array.from(balancesByChainId.values());
}

function nativeRawAmountToHuman(valueRaw: bigint): string {
  const scale = 18;
  const raw = valueRaw.toString().padStart(scale + 1, "0");
  const integer = raw.slice(0, -scale);
  const fraction = raw.slice(-scale).replace(/0+$/, "");
  return fraction ? `${integer}.${fraction}` : integer;
}

async function addNativeDustSweeps({
  plan,
  scanner,
  quoteEngine,
  reserveUsd,
  nativeBalances: suppliedNativeBalances,
  minBridgeUsd,
  destinationNativeTargetUsd,
  nativeSweepPercent,
  maxDustUsdPerToken,
  includeTokens,
  ignoreTokens,
  previewDeadlineMilliseconds,
  nowMilliseconds = Date.now,
  abortSignal,
}: {
  plan: SweepPlan;
  scanner: BalanceScanner;
  quoteEngine: QuoteEngine;
  reserveUsd: string;
  nativeBalances?: NativeBalance[];
  minBridgeUsd: string;
  destinationNativeTargetUsd: string;
  nativeSweepPercent: string;
  maxDustUsdPerToken: string;
  includeTokens?: TokenFilter[];
  ignoreTokens?: TokenFilter[];
  previewDeadlineMilliseconds?: number;
  nowMilliseconds?: () => number;
  abortSignal?: AbortSignal;
}): Promise<{ plan: SweepPlan; nativeBalances?: NativeBalance[] }> {
  assertPreviewNotCancelled(abortSignal);
  if (!isSingleDestinationPolicy(plan.policy) || plan.policy.destinationAsset !== "native") {
    return { plan };
  }
  const policy = plan.policy;
  if (!suppliedNativeBalances && !scanner.scanNativeBalances) {
    return { plan };
  }

  let nativeBalances = suppliedNativeBalances;
  if (!nativeBalances) {
    try {
      nativeBalances = await scanner.scanNativeBalances!(
        policy.userAccount,
        Array.from(new Set([policy.destinationChainId, ...policy.sourceChainIds])),
        abortSignal ? { signal: abortSignal } : undefined,
      );
    } catch {
      assertPreviewNotCancelled(abortSignal);
      return { plan };
    }
  }
  const include = new Set((includeTokens ?? []).map(tokenFilterKey));
  const ignore = new Set((ignoreTokens ?? []).map(tokenFilterKey));
  const selectedNativeBalances = nativeBalances.filter((balance) => {
    const key = tokenFilterKey({ chainId: balance.chainId, token: NATIVE_TOKEN_FILTER_ADDRESS });
    return compareDecimalStrings(balance.usdValue, "0") > 0 &&
      !ignore.has(key) &&
      (include.size === 0 || include.has(key));
  });
  const destinationNativeBalance = nativeBalances.find(
    (balance) => balance.chainId === policy.destinationChainId,
  );
  const destinationTargetMet =
    compareDecimalStrings(destinationNativeTargetUsd, "0") > 0 &&
    destinationNativeBalance !== undefined &&
    compareDecimalStrings(destinationNativeBalance.usdValue, destinationNativeTargetUsd) >= 0;
  const steps: SweepPlan["steps"] = [...plan.steps];
  const skipped = [...plan.skipped];
  const nativeGasTopUpFundingChainIds = new Set(
    plan.steps
      .filter((step): step is GasTopUpStep => step.type === "gas_top_up")
      .map((step) => step.sourceChainId),
  );
  const consolidationBridgeSourceChainIds = new Set(
    plan.steps
      .filter((step): step is Extract<SweepStep, { type: "native_bridge" }> =>
        step.type === "native_bridge" && step.routeRole === "source_native_consolidation"
      )
      .map((step) => step.sourceChainId),
  );
  const nonNativeExecutionSourceChainIds = new Set(
    plan.steps
      .filter((step) => step.type === "swap" || step.type === "bridge")
      .map((step) => step.type === "swap" ? step.chainId : step.sourceChainId),
  );
  const dependentFeesUsdByChain = tokenStepUsdTotalsBySourceChain(plan.steps, (step) => step.quote.estimatedFeesUsd);
  let totalMovedUsd = plan.steps.reduce(
    (total, step) => addDecimalStrings(total, stepMovedUsdValue(step)),
    "0",
  );
  let totalFeesUsd = plan.steps.reduce(
    (total, step) => addDecimalStrings(total, step.quote.estimatedFeesUsd),
    "0",
  );
  let expectedNetProfitUsd = plan.expectedNetProfitUsd;

  for (const balance of selectedNativeBalances) {
    const protectedReserveUsd = addDecimalStrings(
      reserveUsd,
      dependentFeesUsdByChain.get(balance.chainId) ?? "0",
    );
    if (compareDecimalStrings(balance.usdValue, "0") <= 0) {
      continue;
    }
    if (balance.chainId === policy.destinationChainId) {
      if (policy.sourceChainIds.includes(balance.chainId)) {
        skipped.push(nativeSkip(
          balance,
          "Destination-chain native balance is not swept",
          "unsupported",
          "unsupported_destination_native",
        ));
      }
      continue;
    }
    if (!policy.sourceChainIds.includes(balance.chainId)) {
      continue;
    }
    if (consolidationBridgeSourceChainIds.has(balance.chainId)) {
      skipped.push(nativeSkip(
        balance,
        "Native balance remains protected while this chain uses one reviewed consolidation bridge",
        "policy",
        "policy_native_reserve_protected",
      ));
      continue;
    }
    if (nativeGasTopUpFundingChainIds.has(balance.chainId)) {
      skipped.push(nativeSkip(
        balance,
        "Native surplus bridge skipped because this chain is funding native gas top-ups",
        "policy",
        "policy_native_gas_top_up",
      ));
      continue;
    }
    if (compareDecimalStrings(balance.usdValue, protectedReserveUsd) <= 0) {
      if (nonNativeExecutionSourceChainIds.has(balance.chainId)) {
        continue;
      }
      skipped.push(nativeSkip(
        balance,
        "Native balance is at or below the protected native gas reserve",
        "policy",
        "policy_native_reserve_protected",
      ));
      continue;
    }
    if (destinationTargetMet && destinationNativeBalance) {
      skipped.push(nativeSkip(
        balance,
        `Destination native balance ${destinationNativeBalance.usdValue} USD already meets destination native target ${destinationNativeTargetUsd}`,
        "not_profitable",
        "not_profitable",
      ));
      continue;
    }

    if (compareDecimalStrings(nativeSweepPercent, "0") === 0) {
      skipped.push(nativeSkip(balance, "Native sweep percent is 0", "not_profitable", "not_profitable"));
      continue;
    }

    const fullSurplusUsdValue = subtractDecimalStrings(balance.usdValue, protectedReserveUsd);
    const bridgeUsdValue = multiplyDecimalByPercent(fullSurplusUsdValue, nativeSweepPercent);
    if (compareDecimalStrings(bridgeUsdValue, "0") <= 0) {
      skipped.push(nativeSkip(balance, "Native sweep amount is zero after applying nativeSweepPercent", "not_profitable", "not_profitable"));
      continue;
    }
    if (compareDecimalStrings(bridgeUsdValue, maxDustUsdPerToken) > 0) {
      skipped.push(nativeSkip(balance, `Native surplus ${bridgeUsdValue} USD exceeds dust max ${maxDustUsdPerToken}`, "policy", "policy_sweep_cap"));
      continue;
    }

    const toSymbol = nativeSymbolsByChainId.get(policy.destinationChainId);
    if (!toSymbol) {
      skipped.push(nativeSkip(balance, `Destination native symbol is unavailable for chain ${policy.destinationChainId}`, "unsupported", "unsupported"));
      continue;
    }

    try {
      if (previewQuoteBudgetReached(previewDeadlineMilliseconds, nowMilliseconds)) {
        skipped.push(nativeSkip(balance, previewDeadlineReason, "no_quote", "preview_deadline"));
        continue;
      }
      const quotedNativeBridge = await quoteNativeBridgeWithSourceFeeReserve({
        balance,
        surplusUsdValue: bridgeUsdValue,
        destinationChainId: policy.destinationChainId,
        toSymbol,
        quoteEngine,
        userAccount: plan.policy.userAccount,
        recipient: plan.policy.recipient,
      });
      const stepNetUsd = expectedNetUsd({
        grossUsd: quotedNativeBridge.bridgeUsdValue,
        estimatedFeesUsd: quotedNativeBridge.quote.estimatedFeesUsd,
      });
      if (compareDecimalStrings(quotedNativeBridge.bridgeUsdValue, minBridgeUsd) < 0) {
        skipped.push(nativeSkip(
          balance,
          `Native bridge value ${quotedNativeBridge.bridgeUsdValue} USD is below native bridge minimum ${minBridgeUsd}`,
          "not_profitable",
          "not_profitable",
        ));
        continue;
      }
      if (compareDecimalStrings(stepNetUsd, plan.policy.minNetProfitUsd) < 0) {
        skipped.push(nativeSkip(
          balance,
          `Native bridge net USD ${stepNetUsd} is below minimum ${plan.policy.minNetProfitUsd}`,
          "not_profitable",
          "not_profitable",
        ));
        continue;
      }

      if (compareDecimalStrings(quotedNativeBridge.quote.estimatedFeesUsd, plan.policy.maxGasAndFeesUsd) > 0) {
        skipped.push(nativeSkip(balance, `Native bridge fee would exceed per-operation fee cap ${plan.policy.maxGasAndFeesUsd}`, "policy", "policy_fee_cap"));
        continue;
      }
      if (
        plan.policy.maxTotalFeesUsd !== undefined &&
        compareDecimalStrings(addDecimalStrings(totalFeesUsd, quotedNativeBridge.quote.estimatedFeesUsd), plan.policy.maxTotalFeesUsd) > 0
      ) {
        skipped.push(nativeSkip(balance, `Native bridge fee would exceed batch fee cap ${plan.policy.maxTotalFeesUsd}`, "policy", "policy_fee_cap"));
        continue;
      }

      steps.push({
        type: "native_bridge",
        sourceChainId: balance.chainId,
        destinationChainId: policy.destinationChainId,
        fromSymbol: balance.symbol,
        toSymbol,
        amountHuman: quotedNativeBridge.amountHuman,
        estimatedUsdValue: quotedNativeBridge.bridgeUsdValue,
        quote: quotedNativeBridge.quote,
      });
      totalFeesUsd = addDecimalStrings(totalFeesUsd, quotedNativeBridge.quote.estimatedFeesUsd);
      totalMovedUsd = addDecimalStrings(totalMovedUsd, quotedNativeBridge.bridgeUsdValue);
      expectedNetProfitUsd = addDecimalStrings(expectedNetProfitUsd, expectedNetUsd({
        grossUsd: quotedNativeBridge.bridgeUsdValue,
        estimatedFeesUsd: quotedNativeBridge.quote.estimatedFeesUsd,
      }));
    } catch (error) {
      if (isPreviewDeadlineFailure(error)) {
        skipped.push(nativeSkip(balance, previewDeadlineReason, "no_quote", "preview_deadline"));
        continue;
      }
      const quoteFailureCode = classifyAgentWalletQuoteFailure(error);
      skipped.push(nativeSkip(
        balance,
        safeExecutableQuoteFailureReason(error, quoteFailureCode),
        "no_quote",
        noQuoteDiagnosticCode(quoteFailureCode),
        safeAgentWalletParseDiagnosticDetails(error),
      ));
    }
  }

  return {
    plan: {
      ...plan,
      steps,
      skipped,
      expectedNetProfitUsd,
    },
    nativeBalances: selectedNativeBalances,
  };
}

async function quoteNativeBridgeWithSourceFeeReserve({
  balance,
  surplusUsdValue,
  destinationChainId,
  toSymbol,
  quoteEngine,
  userAccount,
  recipient,
}: {
  balance: NativeBalance;
  surplusUsdValue: string;
  destinationChainId: number;
  toSymbol: string;
  quoteEngine: QuoteEngine;
  userAccount: HexAddress;
  recipient: HexAddress;
}): Promise<{
  amountHuman: string;
  bridgeUsdValue: string;
  quote: Awaited<ReturnType<QuoteEngine["quoteNativeGasTopUp"]>>;
}> {
  let bridgeUsdValue = surplusUsdValue;

  for (let attempt = 0; attempt < maxNativeBridgeFeeReserveQuoteAttempts; attempt += 1) {
    const amountHuman = nativeAmountForUsd({
      usdNeeded: bridgeUsdValue,
      referenceNativeAmount: balance.amount,
      referenceUsdValue: balance.usdValue,
    });
    if (compareDecimalStrings(amountHuman, "0") <= 0) {
      throw new SweepDustError("Native bridge amount is zero after reserving source gas fees", "INVARIANT_FAILED");
    }

    const quote = await quoteEngine.quoteNativeGasTopUp({
      fromChainId: balance.chainId,
      toChainId: destinationChainId,
      fromSymbol: balance.symbol,
      toSymbol,
      amountHuman,
      userAccount,
      recipient,
    });
    const feeReservedUsdValue = subtractDecimalStrings(surplusUsdValue, quote.estimatedFeesUsd);
    if (compareDecimalStrings(feeReservedUsdValue, "0") <= 0) {
      throw new SweepDustError("Native bridge fees consume the entire source-chain surplus", "INVARIANT_FAILED");
    }
    if (compareDecimalStrings(feeReservedUsdValue, bridgeUsdValue) >= 0) {
      return { amountHuman, bridgeUsdValue, quote };
    }
    bridgeUsdValue = feeReservedUsdValue;
  }

  throw new SweepDustError(
    "Native bridge fee estimate did not stabilize before preserving the source gas reserve",
    "INVARIANT_FAILED",
  );
}

async function quoteNativeGasTopUpForChain({
  targetChainId,
  preferredFundingSourceChainId,
  candidateFundingSourceChainIds,
  targetReserveUsd,
  fundingReserveUsd,
  maxGasAndFeesUsd,
  dependentFeesUsd,
  nativeBalances,
  plannedFundingDebitsUsd,
  quoteEngine,
  userAccount,
  recipient,
}: {
  targetChainId: number;
  preferredFundingSourceChainId: number;
  candidateFundingSourceChainIds: number[];
  targetReserveUsd: string;
  fundingReserveUsd: string;
  maxGasAndFeesUsd: string;
  dependentFeesUsd: string;
  nativeBalances: NativeBalance[];
  plannedFundingDebitsUsd: Map<number, string>;
  quoteEngine: QuoteEngine;
  userAccount: HexAddress;
  recipient: HexAddress;
}): Promise<
  | { status: "quoted"; step: GasTopUpStep }
  | { status: "not_needed"; localGasSufficiency?: boolean }
  | { status: "blocked"; reason: string; diagnosticCode: SweepPlan["skipped"][number]["diagnosticCode"] }
> {
  const currentNative = nativeBalances.find((balance) => balance.chainId === targetChainId);
  if (currentNative && compareDecimalStrings(currentNative.usdValue, targetReserveUsd) >= 0) {
    return { status: "not_needed" };
  }

  const fundingChainIds = [
    preferredFundingSourceChainId,
    ...candidateFundingSourceChainIds,
  ].filter((chainId, index, chainIds) =>
    chainId !== targetChainId && chainIds.indexOf(chainId) === index
  );
  const hasSupportedFundingScope = fundingChainIds.some((fundingSourceChainId) =>
    nativeSymbolsByChainId.has(targetChainId) && nativeSymbolsByChainId.has(fundingSourceChainId)
  );
  let sawRequirement = false;
  let lastBlocked: { reason: string; diagnosticCode: SweepPlan["skipped"][number]["diagnosticCode"] } | undefined;

  for (const fundingSourceChainId of fundingChainIds) {
    const baseRequirement = buildNativeGasTopUpRequirement({
      targetChainId,
      fundingSourceChainId,
      reserveUsd: targetReserveUsd,
      fundingReserveUsd,
      safetyBufferBps: defaultNativeGasTopUpSafetyBufferBps,
      nativeBalances,
      nativeSymbolsByChainId,
    });
    if (!baseRequirement) {
      continue;
    }
    sawRequirement = true;

    try {
      let quoteRequirement = baseRequirement;
      let acceptedRequirement: NativeGasTopUpRequirement | undefined;
      let acceptedQuote: Awaited<ReturnType<QuoteEngine["quoteNativeGasTopUp"]>> | undefined;
      for (let attempt = 0; attempt < maxNativeGasTopUpFeeReserveQuoteAttempts; attempt += 1) {
        const quote = await quoteEngine.quoteNativeGasTopUp({
          fromChainId: quoteRequirement.fundingSourceChainId,
          toChainId: quoteRequirement.targetChainId,
          fromSymbol: quoteRequirement.fromSymbol,
          toSymbol: quoteRequirement.toSymbol,
          amountHuman: quoteRequirement.bridgeAmountHuman,
          userAccount,
          recipient,
        });
        const minimumBufferedTopUpUsd = addDecimalStrings(
          baseRequirement.reserveShortfallUsd,
          quote.estimatedFeesUsd,
        );
        if (compareDecimalStrings(quoteRequirement.bridgeUsdValue, minimumBufferedTopUpUsd) >= 0) {
          acceptedRequirement = quoteRequirement;
          acceptedQuote = quote;
          break;
        }
        if (attempt + 1 >= maxNativeGasTopUpFeeReserveQuoteAttempts) {
          break;
        }
        const adjusted = buildNativeGasTopUpRequirement({
          targetChainId,
          fundingSourceChainId,
          reserveUsd: addDecimalStrings(targetReserveUsd, quote.estimatedFeesUsd),
          fundingReserveUsd,
          safetyBufferBps: defaultNativeGasTopUpSafetyBufferBps,
          nativeBalances,
          nativeSymbolsByChainId,
        });
        if (!adjusted) {
          break;
        }
        quoteRequirement = adjusted;
      }
      if (!acceptedRequirement || !acceptedQuote) {
        throw new SweepDustError(
          "Native gas top-up fee estimate did not stabilize before covering the target reserve",
          "INVARIANT_FAILED",
        );
      }
      const requirement = acceptedRequirement;
      const quote = acceptedQuote;
      if (compareDecimalStrings(quote.estimatedFeesUsd, maxGasAndFeesUsd) > 0) {
        lastBlocked = {
          reason: `Native gas top-up fee would exceed per-operation fee cap ${maxGasAndFeesUsd}`,
          diagnosticCode: "policy_native_gas_top_up_fee_cap",
        };
        continue;
      }
      const funding = nativeBalances.find((balance) => balance.chainId === requirement.fundingSourceChainId);
      const minimumFundingUsdValue = addDecimalStrings(
        plannedFundingDebitsUsd.get(requirement.fundingSourceChainId) ?? "0",
        addDecimalStrings(
          addDecimalStrings(requirement.bridgeUsdValue, quote.estimatedFeesUsd),
          fundingReserveUsd,
        ),
      );
      if (!funding || compareDecimalStrings(funding.usdValue, minimumFundingUsdValue) < 0) {
        lastBlocked = {
          reason: `Native gas top-up route from chain ${requirement.fundingSourceChainId} would drain funding native gas below ${fundingReserveUsd} USD after fees`,
          diagnosticCode: "policy_native_gas_top_up_funding_reserve",
        };
        continue;
      }

      return {
        status: "quoted",
        step: {
          type: "gas_top_up",
          sourceChainId: requirement.fundingSourceChainId,
          destinationChainId: requirement.targetChainId,
          fromSymbol: requirement.fromSymbol,
          toSymbol: requirement.toSymbol,
          amountHuman: requirement.bridgeAmountHuman,
          estimatedUsdValue: requirement.bridgeUsdValue,
          targetReserveUsd,
          postExecutionReserveUsd: fundingReserveUsd,
          dependentFeesUsd,
          currentNativeUsdValue: baseRequirement.currentUsdValue,
          reserveShortfallUsd: baseRequirement.reserveShortfallUsd,
          safetyBufferBps: requirement.safetyBufferBps,
          quote,
        },
      };
    } catch (error) {
      lastBlocked = {
        reason: isPreviewDeadlineFailure(error)
          ? previewDeadlineReason
          : safeExecutableQuoteFailureReason(error),
        diagnosticCode: isPreviewDeadlineFailure(error)
          ? "preview_deadline"
          : "policy_native_gas_top_up_quote_unavailable",
      };
    }
  }

  if (currentNative && compareDecimalStrings(currentNative.usdValue, "0") > 0) {
    const bufferedDependentFeesUsd = addDecimalStrings(
      dependentFeesUsd,
      multiplyDecimalByPercent(dependentFeesUsd, "25"),
    );
    if (compareDecimalStrings(currentNative.usdValue, bufferedDependentFeesUsd) > 0) {
      return { status: "not_needed", localGasSufficiency: true };
    }
  }

  return {
    status: "blocked",
    reason: sawRequirement && lastBlocked
      ? lastBlocked.reason
      : hasSupportedFundingScope
        ? `Native gas on chain ${targetChainId} is below ${targetReserveUsd} USD before dependent operations and no candidate funding chain can preserve its native gas reserve`
        : `Native gas on chain ${targetChainId} is below ${targetReserveUsd} USD before dependent operations and no safe top-up route is available`,
    diagnosticCode: sawRequirement && lastBlocked
      ? lastBlocked.diagnosticCode
      : hasSupportedFundingScope
        ? "policy_native_gas_top_up_funding_reserve"
        : "policy_native_gas_top_up_scope",
  };
}

function tokenStepUsdTotalsBySourceChain(
  steps: SweepPlan["steps"],
  value: (step: Extract<SweepStep, { type: "swap" | "bridge" }>) => string,
): Map<number, string> {
  const totals = new Map<number, string>();
  for (const step of steps) {
    if (step.type !== "swap" && step.type !== "bridge") {
      continue;
    }
    const chainId = step.type === "swap" ? step.chainId : step.sourceChainId;
    totals.set(chainId, addDecimalStrings(totals.get(chainId) ?? "0", value(step)));
  }
  return totals;
}

function addPlannedFundingDebit(
  plannedFundingDebitsUsd: Map<number, string>,
  chainId: number,
  debitUsd: string,
): void {
  plannedFundingDebitsUsd.set(
    chainId,
    addDecimalStrings(plannedFundingDebitsUsd.get(chainId) ?? "0", debitUsd),
  );
}

function stepMovedUsdValue(step: SweepPlan["steps"][number]): string {
  if (step.type === "native_bridge" && step.routeRole === "source_native_consolidation") {
    return "0";
  }
  if (step.type === "gas_top_up" || step.type === "native_bridge") {
    return step.estimatedUsdValue;
  }
  return step.balance.usdValue;
}

function nativeSkip(
  balance: NativeBalance,
  reason: string,
  code: SweepPlan["skipped"][number]["code"] = "policy",
  diagnosticCode?: SweepPlan["skipped"][number]["diagnosticCode"],
  diagnosticDetails?: SweepPlan["skipped"][number]["diagnosticDetails"],
): SweepPlan["skipped"][number] {
  return {
    chainId: balance.chainId,
    token: NATIVE_TOKEN_FILTER_ADDRESS,
    symbol: balance.symbol,
    code,
    reason,
    ...(diagnosticCode ? { diagnosticCode } : {}),
    ...(diagnosticDetails && Object.keys(diagnosticDetails).length > 0 ? { diagnosticDetails } : {}),
  };
}

function nativeGasReserveUsd(
  settings: Pick<SweepPipelineSettings, "nativeGasReserveUsd">,
  env: NodeJS.ProcessEnv,
): string {
  const value = settings.nativeGasReserveUsd ?? env["SWEEP_DUST_NATIVE_GAS_RESERVE_USD"] ?? defaultNativeGasReserveUsd;
  if (!/^\d+(?:\.\d+)?$/.test(value)) {
    throw new SweepDustError("nativeGasReserveUsd must be a non-negative decimal", "INVARIANT_FAILED", {
      field: settings.nativeGasReserveUsd ? "nativeGasReserveUsd" : "SWEEP_DUST_NATIVE_GAS_RESERVE_USD",
    });
  }
  return value;
}

function nativeGasReadinessWaitOptions(env: NodeJS.ProcessEnv): {
  nativeGasReadinessMaxAttempts: number;
  nativeGasReadinessDelayMs: number;
} {
  return {
    nativeGasReadinessMaxAttempts: boundedPositiveIntegerEnv(
      env,
      "SWEEP_DUST_NATIVE_GAS_READINESS_ATTEMPTS",
      30,
      120,
    ),
    nativeGasReadinessDelayMs: boundedNonNegativeIntegerEnv(
      env,
      "SWEEP_DUST_NATIVE_GAS_READINESS_DELAY_MS",
      10_000,
      60_000,
    ),
  };
}

function postExecutionBalanceWaitOptions(env: NodeJS.ProcessEnv): {
  maxAttempts: number;
  delayMs: number;
} {
  return {
    maxAttempts: boundedPositiveIntegerEnv(
      env,
      "SWEEP_DUST_POST_BALANCE_ATTEMPTS",
      3,
      10,
    ),
    delayMs: boundedNonNegativeIntegerEnv(
      env,
      "SWEEP_DUST_POST_BALANCE_DELAY_MS",
      2_000,
      10_000,
    ),
  };
}

function boundedPositiveIntegerEnv(
  env: NodeJS.ProcessEnv,
  key: string,
  fallback: number,
  max: number,
): number {
  const parsed = parseIntegerEnv(env[key]);
  if (parsed === undefined || parsed <= 0) {
    return fallback;
  }
  return Math.min(parsed, max);
}

function boundedNonNegativeIntegerEnv(
  env: NodeJS.ProcessEnv,
  key: string,
  fallback: number,
  max: number,
): number {
  const parsed = parseIntegerEnv(env[key]);
  if (parsed === undefined || parsed < 0) {
    return fallback;
  }
  return Math.min(parsed, max);
}

function parseIntegerEnv(value: string | undefined): number | undefined {
  if (!value || !/^\d+$/.test(value.trim())) {
    return undefined;
  }
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

function nativeMinBridgeUsd(
  settings: Pick<SweepPipelineSettings, "nativeMinBridgeUsd">,
  env: NodeJS.ProcessEnv,
): string {
  const value = settings.nativeMinBridgeUsd ?? env["SWEEP_DUST_NATIVE_MIN_BRIDGE_USD"] ?? "0";
  if (!/^\d+(?:\.\d+)?$/.test(value)) {
    throw new SweepDustError("nativeMinBridgeUsd must be a non-negative decimal", "INVARIANT_FAILED", {
      field: settings.nativeMinBridgeUsd ? "nativeMinBridgeUsd" : "SWEEP_DUST_NATIVE_MIN_BRIDGE_USD",
    });
  }
  return value;
}

function destinationNativeTargetUsd(
  settings: Pick<SweepPipelineSettings, "destinationNativeTargetUsd">,
  env: NodeJS.ProcessEnv,
): string {
  const value = settings.destinationNativeTargetUsd ?? env["SWEEP_DUST_DESTINATION_NATIVE_TARGET_USD"] ?? "0";
  if (!/^\d+(?:\.\d+)?$/.test(value)) {
    throw new SweepDustError("destinationNativeTargetUsd must be a non-negative decimal", "INVARIANT_FAILED", {
      field: settings.destinationNativeTargetUsd
        ? "destinationNativeTargetUsd"
        : "SWEEP_DUST_DESTINATION_NATIVE_TARGET_USD",
    });
  }
  return value;
}

function nativeSweepPercent(
  settings: Pick<SweepPipelineSettings, "nativeSweepPercent">,
  env: NodeJS.ProcessEnv,
): string {
  const value = settings.nativeSweepPercent ?? env["SWEEP_DUST_NATIVE_SWEEP_PERCENT"] ?? "100";
  if (!/^\d+(?:\.\d+)?$/.test(value) || compareDecimalStrings(value, "100") > 0) {
    throw new SweepDustError("nativeSweepPercent must be a decimal from 0 to 100", "INVARIANT_FAILED", {
      field: settings.nativeSweepPercent ? "nativeSweepPercent" : "SWEEP_DUST_NATIVE_SWEEP_PERCENT",
    });
  }
  return value;
}

function slippagePercent(
  settings: Pick<SweepPipelineSettings, "slippagePercent" | "maxSlippagePercent">,
  env: NodeJS.ProcessEnv,
): string {
  const configuredMax = settings.maxSlippagePercent ?? env["SWEEP_DUST_MAX_SLIPPAGE_PERCENT"];
  const defaultValue = configuredMax
    && /^\d+(?:\.\d+)?$/.test(configuredMax)
    && compareDecimalStrings(configuredMax, "10") <= 0
    && compareDecimalStrings(configuredMax, DEFAULT_SLIPPAGE_PERCENT) < 0
    ? configuredMax
    : DEFAULT_SLIPPAGE_PERCENT;
  const value = settings.slippagePercent
    ?? env["SWEEP_DUST_SLIPPAGE_PERCENT"]
    ?? defaultValue;
  if (!/^\d+(?:\.\d+)?$/.test(value) || compareDecimalStrings(value, "10") > 0) {
    throw new SweepDustError("slippagePercent must be a decimal from 0 to 10", "INVARIANT_FAILED", {
      field: settings.slippagePercent ? "slippagePercent" : "SWEEP_DUST_SLIPPAGE_PERCENT",
    });
  }
  return value;
}

function maxSlippagePercent(
  settings: Pick<SweepPipelineSettings, "maxSlippagePercent">,
  env: NodeJS.ProcessEnv,
  reviewedSlippagePercent: string,
): string {
  const value = settings.maxSlippagePercent ?? env["SWEEP_DUST_MAX_SLIPPAGE_PERCENT"] ?? reviewedSlippagePercent;
  if (!/^\d+(?:\.\d+)?$/.test(value) || compareDecimalStrings(value, "10") > 0) {
    throw new SweepDustError("maxSlippagePercent must be a decimal from 0 to 10", "INVARIANT_FAILED", {
      field: settings.maxSlippagePercent ? "maxSlippagePercent" : "SWEEP_DUST_MAX_SLIPPAGE_PERCENT",
    });
  }
  if (compareDecimalStrings(value, reviewedSlippagePercent) < 0) {
    throw new SweepDustError("maxSlippagePercent must be greater than or equal to slippagePercent", "INVARIANT_FAILED", {
      field: settings.maxSlippagePercent ? "maxSlippagePercent" : "SWEEP_DUST_MAX_SLIPPAGE_PERCENT",
    });
  }
  return value;
}

export async function assertAgentWalletReady(
  agentWallet: SweepPipelineInput["agentWallet"],
  env: NodeJS.ProcessEnv,
): Promise<AgentWalletReadiness> {
  if (!agentWallet) {
    throw new SweepDustError("Agent Wallet adapter is required for execute mode", "INVARIANT_FAILED");
  }

  const [authStatus, initShow] = await Promise.all([
    agentWallet.authStatus(),
    agentWallet.initShow(),
  ]);
  const authFields = parseUniqueToonReadinessFields(authStatus, ["authenticated", "status"]);
  const initFields = parseUniqueToonReadinessFields(initShow, ["walletMode", "tradingMode", "mnemonicEncrypted"]);
  const authenticated = isAuthenticatedAgentWalletStatus(authFields);
  const walletMode = initFields["walletMode"] ?? "unknown";
  const tradingMode = initFields["tradingMode"] ?? "unknown";
  const readinessWithByokEncryption = agentWalletExecutionReadiness(
    authenticated,
    walletMode,
    tradingMode,
    env,
    initFields["mnemonicEncrypted"],
  );

  if (!readinessWithByokEncryption.executionReady) {
    throw new SweepDustError(
      "MetaMask Agent Wallet is not ready for automated execution",
      "AGENT_WALLET_NOT_READY",
      {
        authenticated,
        walletMode,
        tradingMode,
        executionBoundary: readinessWithByokEncryption.executionBoundary,
        blockers: readinessWithByokEncryption.blockers,
      },
    );
  }

  return {
    authStatus: `authenticated: ${authenticated ? "true" : "false"}\n`,
    initShow: `walletMode: ${walletMode}\ntradingMode: ${tradingMode}\n`,
  };
}

async function buildPlanningCandidates({
  balances,
  policy,
  minDustUsdPerToken,
  maxDustUsdPerToken,
  riskEngine,
  quoteEngine,
  shouldQuote,
  preferRiskBeforeDeferredRaw,
  sourceChainIds,
  quoteConcurrency,
  onProgress,
  abortSignal,
  previewDeadlineMilliseconds,
  nowMilliseconds = Date.now,
}: {
  balances: DustBalance[];
  policy: SweepPolicy;
  minDustUsdPerToken: string;
  maxDustUsdPerToken: string;
  riskEngine: ConservativeRiskEngine;
  quoteEngine: QuoteEngine | undefined;
  shouldQuote: boolean;
  preferRiskBeforeDeferredRaw: boolean;
  sourceChainIds: number[];
  quoteConcurrency: number;
  onProgress?: (event: SweepPreviewProgress) => void;
  abortSignal?: AbortSignal;
  previewDeadlineMilliseconds?: number;
  nowMilliseconds?: () => number;
}): Promise<PlanningCandidate[]> {
  const candidates = await Promise.all(
    balances.map(async (balance): Promise<PlanningCandidate> => {
      assertPreviewNotCancelled(abortSignal);
      if (shouldQuote && previewQuoteBudgetReached(previewDeadlineMilliseconds, nowMilliseconds)) {
        return {
          balance,
          risk: {
            chainId: balance.chainId,
            token: balance.token,
            level: "unknown",
            reasons: [previewDeadlineReason],
            executableByDefault: true,
          },
          quoteFailureCode: "preview_deadline",
          quoteFailureReason: previewDeadlineReason,
        };
      }
      const requiresQuoteValuation = balance.executionEvidenceState === "unverified"
        && balance.rawBalanceState !== "unavailable"
        && balance.balanceRaw > 0n;
      const detectedPreRiskFailure = rawBalanceAvailabilityFailure(balance);
      const preRiskFailure = requiresQuoteValuation
        && detectedPreRiskFailure?.diagnosticCode === "discovery_valuation_unverified"
        ? undefined
        : detectedPreRiskFailure;
      if (
        preRiskFailure
        && (
          balance.rawBalanceUnavailableReason !== "deferred_until_quote"
          || !preferRiskBeforeDeferredRaw
        )
      ) {
        return {
          balance,
          risk: {
            chainId: balance.chainId,
            token: balance.token,
            level: "unknown",
            reasons: [],
            executableByDefault: true,
          },
          policyFailureCode: preRiskFailure.code,
          policyFailureReason: preRiskFailure.reason,
          policyFailureDiagnosticCode: preRiskFailure.diagnosticCode,
        };
      }
      if (
        policy.sweepMode !== "per-chain-native" &&
        policy.destinationAsset !== "native" &&
        balance.chainId === policy.destinationChainId &&
        balance.token.toLowerCase() === policy.destinationAsset.toLowerCase()
      ) {
        return {
          balance,
          risk: {
            chainId: balance.chainId,
            token: balance.token,
            level: "safe",
            reasons: ["Balance is already the selected destination token"],
            executableByDefault: true,
          },
          policyFailureCode: "unsupported",
          policyFailureReason: "Balance is already the selected destination token",
          policyFailureDiagnosticCode: "unsupported",
        };
      }
      const risk = await riskEngine.assess(balance);
      if (tokenRiskAllowsQuoteAndExecution(risk) && preRiskFailure) {
        return {
          balance,
          risk,
          policyFailureCode: preRiskFailure.code,
          policyFailureReason: preRiskFailure.reason,
          policyFailureDiagnosticCode: preRiskFailure.diagnosticCode,
        };
      }
      if (
        tokenRiskAllowsQuoteAndExecution(risk)
        && !requiresQuoteValuation
        && !policyAllowsBalance(policy, balance)
      ) {
        const policyFailure = policyBalanceFailure(balance, minDustUsdPerToken, maxDustUsdPerToken);
        return {
          balance,
          risk,
          policyFailureCode: policyFailure.code,
          policyFailureReason: policyFailure.reason,
          policyFailureDiagnosticCode: policyFailure.diagnosticCode,
        };
      }
      return { balance, risk };
    }),
  );

  if (!shouldQuote || !quoteEngine) {
    return candidates;
  }

  const quoteCandidates = candidates.filter((candidate) =>
    tokenRiskAllowsQuoteAndExecution(candidate.risk) && !candidate.policyFailureReason
  );
  const quoteCandidateCountsByChain = new Map<number, number>();
  for (const candidate of quoteCandidates) {
    quoteCandidateCountsByChain.set(
      candidate.balance.chainId,
      (quoteCandidateCountsByChain.get(candidate.balance.chainId) ?? 0) + 1,
    );
  }
  const completedQuoteCandidateCountsByChain = new Map<number, number>();
  let completedCandidateCount = 0;
  onProgress?.({
    stage: "quoting",
    totalSourceChainCount: sourceChainIds.length,
    completedSourceChainCount: 0,
    completedSourceChainIds: [],
    totalCandidateCount: quoteCandidates.length,
    completedCandidateCount: 0,
  });

  const quoteCandidateIndexes = fairQuoteCandidateIndexes(candidates, sourceChainIds);
  let nextQuoteCandidate = 0;
  const quoteWorker = async (): Promise<void> => {
    while (nextQuoteCandidate < quoteCandidateIndexes.length) {
      assertPreviewNotCancelled(abortSignal);
      const workIndex = nextQuoteCandidate;
      nextQuoteCandidate += 1;
      const index = quoteCandidateIndexes[workIndex];
      const candidate = index === undefined ? undefined : candidates[index];
      if (index === undefined || !candidate) {
        throw new SweepDustError("Preview quote worker received an invalid candidate", "INVARIANT_FAILED");
      }
      candidates[index] = previewDeadlineMilliseconds !== undefined && nowMilliseconds() >= previewDeadlineMilliseconds
        ? {
          ...candidate,
          quoteFailureCode: "preview_deadline",
          quoteFailureReason: previewDeadlineReason,
        }
        : applyQuoteVerifiedDiscoveryValuation(
          candidate,
          await quoteOrFailure(quoteEngine, candidate.balance, policy),
          minDustUsdPerToken,
          maxDustUsdPerToken,
        );
      assertPreviewNotCancelled(abortSignal);
      completedCandidateCount += 1;
      const completedForChain = (completedQuoteCandidateCountsByChain.get(candidate.balance.chainId) ?? 0) + 1;
      completedQuoteCandidateCountsByChain.set(candidate.balance.chainId, completedForChain);
      const completedSourceChainIds = sourceChainIds.filter((chainId) =>
        quoteCandidateCountsByChain.has(chainId)
        && completedQuoteCandidateCountsByChain.get(chainId) === quoteCandidateCountsByChain.get(chainId)
      );
      onProgress?.({
        stage: "quoting",
        totalSourceChainCount: sourceChainIds.length,
        completedSourceChainCount: completedSourceChainIds.length,
        completedSourceChainIds,
        totalCandidateCount: quoteCandidates.length,
        completedCandidateCount,
      });
    }
  };
  await Promise.all(Array.from(
    { length: Math.min(quoteConcurrency, quoteCandidateIndexes.length) },
    quoteWorker,
  ));
  onProgress?.({
    stage: "quoting",
    totalSourceChainCount: sourceChainIds.length,
    completedSourceChainCount: sourceChainIds.length,
    completedSourceChainIds: [...sourceChainIds],
    totalCandidateCount: quoteCandidates.length,
    completedCandidateCount: quoteCandidates.length,
  });
  return candidates;
}

function fairQuoteCandidateIndexes(
  candidates: PlanningCandidate[],
  sourceChainIds: number[],
): number[] {
  const indexesByChain = new Map<number, number[]>();
  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index];
    if (!candidate || !tokenRiskAllowsQuoteAndExecution(candidate.risk) || candidate.policyFailureReason) {
      continue;
    }
    const indexes = indexesByChain.get(candidate.balance.chainId) ?? [];
    indexes.push(index);
    indexesByChain.set(candidate.balance.chainId, indexes);
  }

  const orderedChainIds = [
    ...sourceChainIds.filter((chainId, index, chainIds) =>
      indexesByChain.has(chainId) && chainIds.indexOf(chainId) === index
    ),
    ...Array.from(indexesByChain.keys()).filter((chainId) => !sourceChainIds.includes(chainId)),
  ];
  const offsetsByChain = new Map<number, number>();
  const orderedIndexes: number[] = [];
  while (orderedIndexes.length < Array.from(indexesByChain.values()).reduce(
    (total, indexes) => total + indexes.length,
    0,
  )) {
    for (const chainId of orderedChainIds) {
      const indexes = indexesByChain.get(chainId) ?? [];
      const offset = offsetsByChain.get(chainId) ?? 0;
      const index = indexes[offset];
      if (index === undefined) {
        continue;
      }
      orderedIndexes.push(index);
      offsetsByChain.set(chainId, offset + 1);
    }
  }
  return orderedIndexes;
}

function boundedQuoteConcurrency(env: NodeJS.ProcessEnv): number {
  const configured = parseIntegerEnv(env["SWEEP_DUST_QUOTE_CONCURRENCY"]);
  if (configured === undefined) {
    return defaultQuoteConcurrency;
  }
  return Math.max(1, Math.min(configured, maxQuoteConcurrency));
}

function applyQuoteVerifiedDiscoveryValuation(
  candidate: PlanningCandidate,
  quoteResult: Pick<
    PlanningCandidate,
    "quote" | "quoteFailureReason" | "quoteFailureCode" | "quoteFailureDiagnosticDetails"
  >,
  minDustUsdPerToken: string,
  maxDustUsdPerToken: string,
): PlanningCandidate {
  if (!quoteResult.quote) {
    return { ...candidate, ...quoteResult };
  }
  const sourceUsdValue = quoteResult.quote.sourceUsdValue;
  if (
    candidate.balance.executionEvidenceState === "unverified"
    && (!sourceUsdValue || compareDecimalStrings(sourceUsdValue, "0") <= 0)
  ) {
    return {
      ...candidate,
      ...quoteResult,
      quote: undefined,
      policyFailureCode: "unsupported",
      policyFailureReason: "Agent Wallet quote did not independently verify the discovered token USD value",
      policyFailureDiagnosticCode: "discovery_valuation_unverified",
    };
  }
  if (!sourceUsdValue) {
    return { ...candidate, ...quoteResult };
  }
  const conservativeSourceUsdValue = compareDecimalStrings(candidate.balance.usdValue, sourceUsdValue) > 0
    ? candidate.balance.usdValue
    : sourceUsdValue;
  const { executionEvidenceUnavailableReason: _unavailableReason, ...balance } = candidate.balance;
  const verifiedBalance: DustBalance = {
    ...balance,
    usdValue: conservativeSourceUsdValue,
    isDust: compareDecimalStrings(conservativeSourceUsdValue, maxDustUsdPerToken) <= 0,
    executionEvidenceState: "verified",
  };
  if (compareDecimalStrings(conservativeSourceUsdValue, minDustUsdPerToken) < 0) {
    return {
      ...candidate,
      ...quoteResult,
      balance: verifiedBalance,
      policyFailureCode: "policy",
      policyFailureReason: "Token USD value is below minimum dust threshold",
      policyFailureDiagnosticCode: "policy_dust_min",
    };
  }
  if (!verifiedBalance.isDust) {
    return {
      ...candidate,
      ...quoteResult,
      balance: verifiedBalance,
      policyFailureCode: "policy",
      policyFailureReason: "Token USD value exceeds per-token dust cap",
      policyFailureDiagnosticCode: "policy_dust_max",
    };
  }
  return { ...candidate, ...quoteResult, balance: verifiedBalance };
}

function assertPreviewNotCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new SweepDustError("Preview was cancelled", "INVARIANT_FAILED", {
      stage: "preview_cancelled",
    });
  }
}

function emitPreviewProgress(input: SweepPipelineInput, event: SweepPreviewProgress): void {
  if (input.mode !== "execute") {
    input.onPreviewProgress?.(event);
  }
}

function rawBalanceUnavailableReason(balance: DustBalance): string {
  const base = "Token raw balance is unavailable after read-only balance resolution";
  switch (balance.rawBalanceUnavailableReason) {
    case "balance_of_unavailable":
      return `${base}: balanceOf unavailable`;
    case "decimals_unavailable":
      return `${base}: decimals unavailable`;
    case "decimals_and_balance_of_unavailable":
      return `${base}: decimals and balanceOf unavailable`;
    case "displayed_amount_rounds_to_zero":
      return `${base}: displayed amount rounds to zero raw units`;
    case "metadata_resolver_unavailable":
      return `${base}: read-only metadata resolver unavailable`;
    case "deferred_until_quote":
      return `${base}: deferred until quote Preview`;
    default:
      return base;
  }
}
function rawBalanceAvailabilityFailure(
  balance: DustBalance,
): { code: SkipReason["code"]; reason: string; diagnosticCode: string } | undefined {
  if (balance.executionEvidenceState === "unverified") {
    return {
      code: "unsupported",
      reason: "External discovery valuation is not independently verified for execution",
      diagnosticCode: balance.executionEvidenceUnavailableReason ?? "discovery_valuation_unverified",
    };
  }
  if (balance.rawBalanceState === "unavailable") {
    return {
      code: "unsupported",
      reason: rawBalanceUnavailableReason(balance),
      diagnosticCode: "balance_raw_unavailable",
    };
  }
  if (balance.balanceRaw <= 0n) {
    return {
      code: "unsupported",
      reason: "Token raw balance is zero after read-only balance resolution",
      diagnosticCode: "balance_zero_raw",
    };
  }
  return undefined;
}

function policyBalanceFailure(
  balance: DustBalance,
  minDustUsdPerToken: string,
  maxDustUsdPerToken: string,
): { code: SkipReason["code"]; reason: string; diagnosticCode: string } {
  if (balance.rawBalanceState === "unavailable") {
    return {
      code: "unsupported",
      reason: rawBalanceUnavailableReason(balance),
      diagnosticCode: "balance_raw_unavailable",
    };
  }
  if (balance.balanceRaw <= 0n) {
    return {
      code: "unsupported",
      reason: "Token raw balance is zero after read-only balance resolution",
      diagnosticCode: "balance_zero_raw",
    };
  }
  if (!balance.isDust) {
    return {
      code: "policy",
      reason: "Token balance is not classified as dust",
      diagnosticCode: "policy_not_dust",
    };
  }
  if (compareDecimalStrings(balance.usdValue, minDustUsdPerToken) < 0) {
    return {
      code: "policy",
      reason: "Token USD value is below minimum dust threshold",
      diagnosticCode: "policy_dust_min",
    };
  }
  if (compareDecimalStrings(balance.usdValue, maxDustUsdPerToken) > 0) {
    return {
      code: "policy",
      reason: "Token USD value exceeds per-token dust cap",
      diagnosticCode: "policy_dust_max",
    };
  }
  return {
    code: "policy",
    reason: "Token balance is outside the signed sweep policy",
    diagnosticCode: "policy_scope",
  };
}

function policyAllowsBalance(policy: SweepPolicy, balance: DustBalance): boolean {
  const token = balance.token.toLowerCase();
  return policy.tokenPermissions.some((permission) =>
    permission.chainId === balance.chainId && permission.token.toLowerCase() === token
  );
}

async function recoverInsufficientNativeGasCandidates({
  candidates,
  scanner,
  userAccount,
  policy,
  quoteEngine,
  reserveUsd,
  previewDeadlineMilliseconds,
  nowMilliseconds = Date.now,
  abortSignal,
}: {
  candidates: PlanningCandidate[];
  scanner: BalanceScanner;
  userAccount: HexAddress;
  policy: SweepPolicy;
  quoteEngine: QuoteEngine;
  reserveUsd: string;
  previewDeadlineMilliseconds?: number;
  nowMilliseconds?: () => number;
  abortSignal?: AbortSignal;
}): Promise<{ candidates: PlanningCandidate[]; preplannedGasTopUps: PreplannedGasTopUps }> {
  assertPreviewNotCancelled(abortSignal);
  const retryCandidates = candidates.filter((candidate) =>
    tokenRiskAllowsQuoteAndExecution(candidate.risk) &&
    !candidate.quote &&
    candidate.quoteFailureCode === insufficientNativeGasCode
  );
  const preplannedGasTopUps: PreplannedGasTopUps = new Map();
  const plannedFundingDebitsUsd = new Map<number, string>();
  if (retryCandidates.length === 0 || !scanner.scanNativeBalances) {
    return { candidates, preplannedGasTopUps };
  }

  let nativeBalances: NativeBalance[];
  try {
    nativeBalances = await scanner.scanNativeBalances(
      userAccount,
      nativeRouteScopeChainIds(policy, retryCandidates.map((candidate) => candidate.balance.chainId)),
      abortSignal ? { signal: abortSignal } : undefined,
    );
  } catch {
    assertPreviewNotCancelled(abortSignal);
    return { candidates, preplannedGasTopUps };
  }

  const blockedTargetChainIds = new Set<number>();
  const recoveredByToken = new Map<string, PlanningCandidate>();

  for (const candidate of retryCandidates) {
    if (previewQuoteBudgetReached(previewDeadlineMilliseconds, nowMilliseconds)) {
      recoveredByToken.set(candidateKey(candidate), {
        ...candidate,
        quote: undefined,
        quoteFailureCode: "preview_deadline",
        quoteFailureReason: previewDeadlineReason,
      });
      continue;
    }
    const targetChainId = candidate.balance.chainId;
    if (!preplannedGasTopUps.has(targetChainId) && !blockedTargetChainIds.has(targetChainId)) {
      const topUp = await quoteNativeGasTopUpForChain({
        targetChainId,
        preferredFundingSourceChainId: preferredNativeFundingChainId(policy, targetChainId),
        candidateFundingSourceChainIds: nativeRouteScopeChainIds(policy),
        targetReserveUsd: reserveUsd,
        fundingReserveUsd: reserveUsd,
        maxGasAndFeesUsd: policy.maxGasAndFeesUsd,
        dependentFeesUsd: "0",
        nativeBalances,
        plannedFundingDebitsUsd,
        quoteEngine,
        userAccount: policy.userAccount,
        recipient: policy.recipient,
      });

      if (topUp.status === "quoted") {
        preplannedGasTopUps.set(targetChainId, topUp.step);
        addPlannedFundingDebit(
          plannedFundingDebitsUsd,
          topUp.step.sourceChainId,
          addDecimalStrings(topUp.step.estimatedUsdValue, topUp.step.quote.estimatedFeesUsd),
        );
      } else if (topUp.status === "blocked") {
        blockedTargetChainIds.add(targetChainId);
      }
    }

    if (previewQuoteBudgetReached(previewDeadlineMilliseconds, nowMilliseconds)) {
      recoveredByToken.set(candidateKey(candidate), {
        ...candidate,
        quote: undefined,
        quoteFailureCode: "preview_deadline",
        quoteFailureReason: previewDeadlineReason,
      });
      continue;
    }

    if (blockedTargetChainIds.has(targetChainId)) {
      continue;
    }

    const quoteResult = await quoteOrFailure(quoteEngine, candidate.balance, policy);
    recoveredByToken.set(candidateKey(candidate), {
      ...candidate,
      quote: quoteResult.quote,
      quoteFailureReason: quoteResult.quoteFailureReason,
      quoteFailureCode: quoteResult.quoteFailureCode,
      quoteFailureDiagnosticDetails: quoteResult.quoteFailureDiagnosticDetails,
    });
  }

  return {
    candidates: candidates.map((candidate) => recoveredByToken.get(candidateKey(candidate)) ?? candidate),
    preplannedGasTopUps,
  };
}

const previewDeadlineReason = "Preview quote time budget reached; refine the selection or retry a fresh Preview";

function deadlineBoundAdaptiveAdmissionProviderFetch(input: {
  fetchProviderEvidence: FetchAdaptiveAdmissionProvider;
  deadlineMilliseconds: number;
  nowMilliseconds: () => number;
}): FetchAdaptiveAdmissionProvider {
  return async (url, init) => {
    try {
      return await runWithinPreviewDeadline({
        deadlineMilliseconds: input.deadlineMilliseconds,
        nowMilliseconds: input.nowMilliseconds,
        operation: (signal) => input.fetchProviderEvidence(url, {
          ...init,
          ...(signal
            ? { signal: init.signal ? AbortSignal.any([init.signal, signal]) : signal }
            : {}),
        }),
      });
    } catch (error) {
      if (!isPreviewDeadlineFailure(error)) {
        throw error;
      }
      return {
        ok: true,
        status: 200,
        text: async () => url.includes("token_security")
          ? '{"code":1,"result":{}}'
          : "[]",
      };
    }
  };
}

function previewDeadlineRiskEngine(
  tokenRegistry: TokenMetadata[],
  riskMode: "safe-only" | "include-unknown",
): ConservativeRiskEngine {
  return new ConservativeRiskEngine({
    allowlist: tokenRiskEntries(tokenRegistry),
    blocklist: [],
    unknownTokenMode: riskMode === "include-unknown" ? "adaptive" : "block",
  });
}

async function runWithinPreviewDeadline<T>(input: {
  deadlineMilliseconds?: number;
  nowMilliseconds: () => number;
  parentSignal?: AbortSignal;
  operation: (signal: AbortSignal | undefined) => Promise<T>;
}): Promise<T> {
  assertPreviewNotCancelled(input.parentSignal);
  if (input.deadlineMilliseconds === undefined) {
    return input.operation(input.parentSignal);
  }

  const remainingMilliseconds = input.deadlineMilliseconds - input.nowMilliseconds();
  if (remainingMilliseconds <= 0) {
    throw previewDeadlineFailure();
  }

  const controller = new AbortController();
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  let abortFromParent: (() => void) | undefined;
  const boundary = new Promise<never>((_resolve, reject) => {
    abortFromParent = () => {
      controller.abort(input.parentSignal?.reason);
      reject(previewCancelledFailure());
    };
    if (input.parentSignal?.aborted) {
      abortFromParent();
      return;
    }
    input.parentSignal?.addEventListener("abort", abortFromParent, { once: true });
    deadlineTimer = setTimeout(() => {
      const failure = previewDeadlineFailure();
      controller.abort(failure);
      reject(failure);
    }, remainingMilliseconds);
  });
  const operation = Promise.resolve().then(() => input.operation(controller.signal));

  try {
    const result = await Promise.race([operation, boundary]);
    if (previewQuoteBudgetReached(input.deadlineMilliseconds, input.nowMilliseconds)) {
      const failure = previewDeadlineFailure();
      controller.abort(failure);
      throw failure;
    }
    return result;
  } finally {
    if (deadlineTimer !== undefined) {
      clearTimeout(deadlineTimer);
    }
    if (abortFromParent) {
      input.parentSignal?.removeEventListener("abort", abortFromParent);
    }
  }
}

function previewDeadlineFailure(): SweepDustError {
  return new SweepDustError(previewDeadlineReason, "INVARIANT_FAILED", {
    stage: "preview_deadline",
  });
}

function previewCancelledFailure(): SweepDustError {
  return new SweepDustError("Preview was cancelled", "INVARIANT_FAILED", {
    stage: "preview_cancelled",
  });
}

function isPreviewDeadlineFailure(error: unknown): boolean {
  return error instanceof SweepDustError && error.details["stage"] === "preview_deadline";
}

function previewQuoteBudgetReached(
  deadlineMilliseconds: number | undefined,
  nowMilliseconds: () => number,
): boolean {
  return deadlineMilliseconds !== undefined && nowMilliseconds() >= deadlineMilliseconds;
}

function candidateKey(candidate: Pick<PlanningCandidate, "balance">): string {
  return `${candidate.balance.chainId}:${candidate.balance.token.toLowerCase()}`;
}

async function quoteOrFailure(
  quoteEngine: QuoteEngine,
  balance: DustBalance,
  policy: SweepPolicy,
): Promise<Pick<
  PlanningCandidate,
  "quote" | "quoteFailureReason" | "quoteFailureCode" | "quoteFailureDiagnosticDetails"
>> {
  try {
    if (policy.sweepMode === "per-chain-native") {
      const sourceNativeSymbol = nativeSymbolsByChainId.get(balance.chainId);
      if (!sourceNativeSymbol) {
        throw new SweepDustError("Source native symbol is unavailable for per-chain sweep", "INVARIANT_FAILED", {
          chainId: balance.chainId,
        });
      }
      return { quote: await quoteEngine.quoteToSourceNative(balance, sourceNativeSymbol) };
    }
    if (balance.chainId === policy.destinationChainId && policy.destinationAsset === "native") {
      return { quote: await quoteEngine.quoteToSourceNative(balance, policy.destinationSymbol) };
    }
    return { quote: await quoteEngine.quote(balance, policy) };
  } catch (error) {
    if (isPreviewDeadlineFailure(error)) {
      return {
        quoteFailureCode: "preview_deadline",
        quoteFailureReason: previewDeadlineReason,
      };
    }
    const quoteFailureCode = classifyAgentWalletQuoteFailure(error);
    return {
      quoteFailureCode,
      quoteFailureReason: safeExecutableQuoteFailureReason(error, quoteFailureCode),
      quoteFailureDiagnosticDetails: safeAgentWalletQuoteDiagnosticDetails(error, quoteFailureCode),
    };
  }
}

function safeAgentWalletQuoteDiagnosticDetails(
  error: unknown,
  quoteFailureCode: AgentWalletQuoteFailureCode,
): Record<string, string> | undefined {
  const parseDetails = safeAgentWalletParseDiagnosticDetails(error);
  if (parseDetails) {
    return parseDetails;
  }
  if (quoteFailureCode === "agent_wallet_quote_handle_missing") {
    return { agentWalletQuoteFailureShape: "quote_handle_missing_without_value_shape" };
  }
  const commandDetails = safeAgentWalletCommandFailureDiagnosticDetails(error);
  if (commandDetails) {
    return commandDetails;
  }
  return undefined;
}

function safeAgentWalletCommandFailureDiagnosticDetails(error: unknown): Record<string, string> | undefined {
  if (!(error instanceof SweepDustError) || error.code !== "AGENT_WALLET_COMMAND_FAILED") {
    return undefined;
  }
  const details = isPlainObject(error.details) ? error.details : {};
  const exitCode = safeExitCodeBucket(details["exitCode"]);
  const publicCode = safePublicAgentWalletErrorCode(details);
  return {
    agentWalletQuoteCommandFailureShape:
      `exit.${exitCode}.public_code.${publicCode ?? "absent"}`,
  };
}

function safeExitCodeBucket(value: unknown): "zero" | "positive" | "negative" | "non_integer" | "missing" {
  if (value === undefined) {
    return "missing";
  }
  if (typeof value !== "number" || !Number.isInteger(value)) {
    return "non_integer";
  }
  if (value === 0) {
    return "zero";
  }
  return value > 0 ? "positive" : "negative";
}

function safePublicAgentWalletErrorCode(value: unknown, depth = 0): string | undefined {
  if (depth > 4 || value === null || value === undefined) {
    return undefined;
  }
  if (typeof value === "string") {
    const match =
      /(?:^|[\r\n,{]\s*)["']?(?:code|errorCode|error_code)["']?\s*[:=]\s*["']?([a-z][a-z0-9_]{1,63})/imu.exec(value);
    return safePublicAgentWalletCodeValue(match?.[1]);
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const code = safePublicAgentWalletErrorCode(item, depth + 1);
      if (code) {
        return code;
      }
    }
    return undefined;
  }
  if (isPlainObject(value)) {
    for (const [key, item] of Object.entries(value)) {
      if (["code", "errorCode", "error_code"].includes(key)) {
        const code = safePublicAgentWalletCodeValue(item);
        if (code) {
          return code;
        }
      }
      const nested = safePublicAgentWalletErrorCode(item, depth + 1);
      if (nested) {
        return nested;
      }
    }
  }
  return undefined;
}

function safePublicAgentWalletCodeValue(value: unknown): string | undefined {
  const normalized = typeof value === "string" ? value.trim().toUpperCase() : undefined;
  if (normalized === "NO_QUOTES") {
    return "liquidity_unavailable";
  }
  return normalized && /^[A-Z][A-Z0-9_]{1,63}$/u.test(normalized)
    ? normalized
    : undefined;
}

function safeAgentWalletParseDiagnosticDetails(error: unknown): Record<string, string> | undefined {
  if (!(error instanceof SweepDustError) || error.code !== "AGENT_WALLET_PARSE_FAILED") {
    return undefined;
  }
  const details = error.details as { field?: unknown; valueShape?: unknown } | undefined;
  const field = typeof details?.field === "string" ? safeDiagnosticLabel(details.field) : undefined;
  const shape = safeValueShapeBucket(details?.valueShape);
  if (!field || !shape) {
    return undefined;
  }
  return { agentWalletQuoteParseShape: `${field}.${shape}` };
}

function safeValueShapeBucket(value: unknown): string | undefined {
  if (!isPlainObject(value)) {
    return undefined;
  }
  const type = safeDiagnosticLabel(value["type"]);
  if (!type) {
    return undefined;
  }
  if (type === "object") {
    const keys = Array.isArray(value["keys"])
      ? value["keys"].map(safeDiagnosticLabel).filter((key): key is string => Boolean(key)).slice(0, 12)
      : [];
    return keys.length > 0 ? `object.keys.${keys.join("_")}` : "object";
  }
  const stringLength = safeDiagnosticLabel(value["stringLength"]);
  if (type === "string" && stringLength) {
    const stringPattern = safeDiagnosticLabel(value["stringPattern"]);
    const stringUnitRelation = safeDiagnosticLabel(value["stringUnitRelation"]);
    const stringUnitCategory = safeDiagnosticLabel(value["stringUnitCategory"]);
    const stringSourceUnitRelation = safeDiagnosticLabel(value["stringSourceUnitRelation"]);
    const feeUsdEvidence = safeDiagnosticLabel(value["feeUsdEvidence"]);
    const unitCategory = stringUnitCategory ? `.category.${stringUnitCategory}` : "";
    const sourceUnit = stringSourceUnitRelation ? `.source.${stringSourceUnitRelation}` : "";
    const feeEvidence = feeUsdEvidence ? `.feeUsd.${feeUsdEvidence}` : "";
    if (stringPattern && stringUnitRelation) {
      return `string.${stringPattern}.unit.${stringUnitRelation}${unitCategory}${sourceUnit}${feeEvidence}.length.${stringLength}`;
    }
    if (stringPattern) {
      return `string.${stringPattern}.length.${stringLength}`;
    }
    return `string.length.${stringLength}`;
  }
  const itemCount = safeDiagnosticLabel(value["itemCount"]);
  if (type === "array" && itemCount) {
    return `array.count.${itemCount}`;
  }
  return type;
}

function safeDiagnosticLabel(value: unknown): string | undefined {
  return typeof value === "string" && /^[a-zA-Z0-9._-]{1,80}$/u.test(value)
    ? value
    : undefined;
}

async function enforceTerminalSourceBalanceVerification(input: {
  sweepId: string;
  plan: SweepPlan;
  executionResult: SweepExecutionResult;
  scanner: BalanceScanner;
  statusStore: StatusStore;
  maxAttempts?: number;
  delayMs?: number;
}): Promise<SweepExecutionResult> {
  if (
    input.executionResult.status !== "completed" &&
    input.executionResult.status !== "partially_completed"
  ) {
    return input.executionResult;
  }
  const completedQuoteIdSet = input.executionResult.completedAgentWalletQuoteIds !== undefined
    ? new Set(input.executionResult.completedAgentWalletQuoteIds)
    : undefined;
  const sourceSteps = input.plan.steps
    .filter((step) => completedQuoteIdSet === undefined || completedQuoteIdSet.has(step.quote.agentWalletQuoteId))
    .map((step) => ({ step, check: postExecutionSourceBalanceCheck(step) }))
    .filter((entry): entry is typeof entry & { check: NonNullable<typeof entry.check> } =>
      entry.check !== undefined
    );
  if (sourceSteps.length === 0) {
    return input.executionResult;
  }

  const failed: Array<{
    step: SweepStep;
    chainId: number;
    reasonCode: "post_execution_balance_unavailable" | "post_execution_balance_not_reduced";
  }> = [];
  for (const entry of sourceSteps) {
    const verification = await verifyPostExecutionSourceBalance({
      account: input.plan.policy.userAccount,
      check: entry.check,
      reader: input.scanner,
      options: {
        ...(input.maxAttempts === undefined ? {} : { maxAttempts: input.maxAttempts }),
        ...(input.delayMs === undefined ? {} : { delayMs: input.delayMs }),
      },
    });
    if (verification.status !== "verified") {
      failed.push({
        step: entry.step,
        chainId: entry.check.chainId,
        reasonCode: verification.status === "not_reduced"
          ? "post_execution_balance_not_reduced"
          : "post_execution_balance_unavailable",
      });
    }
  }
  if (failed.length === 0) {
    return input.executionResult;
  }

  const reasonCodes = [...new Set(failed.map((item) => item.reasonCode))];
  const failedQuoteIds = new Set(failed.map((item) => item.step.quote.agentWalletQuoteId));
  const completedAgentWalletQuoteIds = input.executionResult.completedAgentWalletQuoteIds
    ?.filter((quoteId) => !failedQuoteIds.has(quoteId));
  const assetOutcomes = input.executionResult.assetOutcomes
    ? markFailedVerificationAssetOutcomes(
        input.executionResult.assetOutcomes,
        failed,
        "Terminal source token balance verification failed",
      )
    : undefined;
  const nextStatus = postVerificationExecutionStatus({
    completedAgentWalletQuoteIds,
    assetOutcomes,
    failedCount: failed.length,
    verifiedCandidateCount: sourceSteps.length,
  });
  input.statusStore.addEvent(
    input.sweepId,
    nextStatus === "partially_completed" ? "executing" : "failed",
    "Terminal Agent Wallet status could not be confirmed by the source token balance check.",
    {
      affectedOperationCount: failed.length,
      affectedChainIds: [...new Set(failed.map((item) => item.chainId))],
      reasonCodes,
    },
  );
  return {
    ...input.executionResult,
    status: nextStatus,
    ...(completedAgentWalletQuoteIds !== undefined ? { completedAgentWalletQuoteIds } : {}),
    errors: [...new Set([...input.executionResult.errors, ...reasonCodes])],
    ...(assetOutcomes ? { assetOutcomes } : {}),
  };
}

async function enforceTerminalDestinationBalanceVerification(input: {
  sweepId: string;
  plan: SweepPlan;
  executionResult: SweepExecutionResult;
  reader: PostExecutionNativeBalanceReader;
  statusStore: StatusStore;
  checks: ReadonlyMap<string, PostExecutionDestinationBalanceCheck>;
  maxAttempts?: number;
  delayMs?: number;
}): Promise<SweepExecutionResult> {
  if (
    input.executionResult.status !== "completed" &&
    input.executionResult.status !== "partially_completed"
  ) {
    return input.executionResult;
  }
  const completedQuoteIdSet = input.executionResult.completedAgentWalletQuoteIds !== undefined
    ? new Set(input.executionResult.completedAgentWalletQuoteIds)
    : undefined;
  const destinationSteps = input.plan.steps.filter((step) =>
    (completedQuoteIdSet === undefined || completedQuoteIdSet.has(step.quote.agentWalletQuoteId)) &&
    postExecutionDestinationChainId(step) !== undefined
  );
  if (destinationSteps.length === 0) {
    return input.executionResult;
  }

  const failed: Array<{
    step: SweepStep;
    chainId: number;
    reasonCode:
      | "post_execution_destination_balance_unavailable"
      | "post_execution_destination_balance_not_increased";
  }> = [];
  for (const step of destinationSteps) {
    const chainId = postExecutionDestinationChainId(step)!;
    const check = input.checks.get(step.quote.agentWalletQuoteId);
    if (!check) {
      failed.push({
        step,
        chainId,
        reasonCode: "post_execution_destination_balance_unavailable",
      });
      continue;
    }
    const verification = await verifyPostExecutionDestinationBalance({
      account: input.plan.policy.userAccount,
      check,
      reader: input.reader,
      options: {
        ...(input.maxAttempts === undefined ? {} : { maxAttempts: input.maxAttempts }),
        ...(input.delayMs === undefined ? {} : { delayMs: input.delayMs }),
      },
    });
    if (verification.status !== "verified") {
      failed.push({
        step,
        chainId,
        reasonCode: verification.status === "not_increased"
          ? "post_execution_destination_balance_not_increased"
          : "post_execution_destination_balance_unavailable",
      });
    }
  }
  if (failed.length === 0) {
    return input.executionResult;
  }

  const reasonCodes = [...new Set(failed.map((item) => item.reasonCode))];
  const failedQuoteIds = new Set(failed.map((item) => item.step.quote.agentWalletQuoteId));
  const completedAgentWalletQuoteIds = input.executionResult.completedAgentWalletQuoteIds
    ?.filter((quoteId) => !failedQuoteIds.has(quoteId));
  const assetOutcomes = input.executionResult.assetOutcomes
    ? markFailedVerificationAssetOutcomes(
        input.executionResult.assetOutcomes,
        failed,
        "Terminal destination balance verification failed",
      )
    : undefined;
  const nextStatus = postVerificationExecutionStatus({
    completedAgentWalletQuoteIds,
    assetOutcomes,
    failedCount: failed.length,
    verifiedCandidateCount: destinationSteps.length,
  });
  input.statusStore.addEvent(
    input.sweepId,
    nextStatus === "partially_completed" ? "executing" : "failed",
    "Terminal Agent Wallet status could not be confirmed by the destination balance check.",
    {
      affectedOperationCount: failed.length,
      affectedDestinationChainIds: [...new Set(failed.map((item) => item.chainId))],
      reasonCodes,
    },
  );
  return {
    ...input.executionResult,
    status: nextStatus,
    ...(completedAgentWalletQuoteIds !== undefined ? { completedAgentWalletQuoteIds } : {}),
    errors: [...new Set([...input.executionResult.errors, ...reasonCodes])],
    ...(assetOutcomes ? { assetOutcomes } : {}),
  };
}

function markFailedVerificationAssetOutcomes(
  outcomes: readonly SweepAssetExecutionOutcome[],
  failedItems: ReadonlyArray<{ step: SweepStep; reasonCode: string }>,
  reason: string,
): SweepAssetExecutionOutcome[] {
  const nextOutcomes = outcomes.map((outcome) => ({ ...outcome }));
  const consumedIndices = new Set<number>();
  for (const item of failedItems) {
    const matchIndex = findMatchingCompletedOutcomeIndex(nextOutcomes, item.step, consumedIndices);
    if (matchIndex === -1) {
      continue;
    }
    consumedIndices.add(matchIndex);
    nextOutcomes[matchIndex] = {
      ...nextOutcomes[matchIndex]!,
      status: "failed",
      reasonCode: item.reasonCode,
      reason,
    };
  }
  return nextOutcomes;
}

function findMatchingCompletedOutcomeIndex(
  outcomes: readonly SweepAssetExecutionOutcome[],
  step: SweepStep,
  consumedIndices: ReadonlySet<number>,
): number {
  const stepUsdValue = step.type === "swap" || step.type === "bridge"
    ? step.balance.usdValue
    : step.estimatedUsdValue;
  const exactIndex = outcomes.findIndex((outcome, index) =>
    !consumedIndices.has(index) &&
    outcome.status === "completed" &&
    executionOutcomeMatchesStep(outcome, step) &&
    (outcome.estimatedUsdValue === undefined || outcome.estimatedUsdValue === stepUsdValue) &&
    (outcome.estimatedFeesUsd === undefined || outcome.estimatedFeesUsd === step.quote.estimatedFeesUsd)
  );
  if (exactIndex !== -1) {
    return exactIndex;
  }
  return outcomes.findIndex((outcome, index) =>
    !consumedIndices.has(index) &&
    outcome.status === "completed" &&
    executionOutcomeMatchesStep(outcome, step)
  );
}

function postVerificationExecutionStatus(input: {
  completedAgentWalletQuoteIds: readonly string[] | undefined;
  assetOutcomes: readonly SweepAssetExecutionOutcome[] | undefined;
  failedCount: number;
  verifiedCandidateCount: number;
}): SweepExecutionResult["status"] {
  if (input.completedAgentWalletQuoteIds !== undefined) {
    return input.completedAgentWalletQuoteIds.length > 0 ? "partially_completed" : "failed";
  }
  if (input.assetOutcomes !== undefined) {
    return input.assetOutcomes.some((outcome) => outcome.status === "completed")
      ? "partially_completed"
      : "failed";
  }
  return input.failedCount < input.verifiedCandidateCount ? "partially_completed" : "failed";
}

function executionOutcomeMatchesStep(
  outcome: SweepAssetExecutionOutcome,
  step: SweepStep,
): boolean {
  const sourceChainId = step.type === "swap" ? step.chainId : step.sourceChainId;
  const sourceSymbol = step.type === "swap" || step.type === "bridge"
    ? step.balance.symbol
    : step.fromSymbol;
  const targetChainId = step.type === "swap" ? step.chainId : step.destinationChainId;
  const targetSymbol = step.type === "gas_top_up" || step.type === "native_bridge"
    ? step.toSymbol
    : step.quote.buySymbol;
  return outcome.chainId === sourceChainId &&
    outcome.symbol === sourceSymbol &&
    outcome.stepType === step.type &&
    outcome.targetChainId === targetChainId &&
    outcome.targetSymbol === targetSymbol;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safeExecutableQuoteFailureReason(
  error: unknown,
  quoteFailureCode?: AgentWalletQuoteFailureCode,
): string {
  if (quoteFailureCode === insufficientNativeGasCode) {
    return `Quote unavailable: ${insufficientNativeGasCode}`;
  }

  const message = error instanceof Error ? error.message : "";
  if (quoteFailureCode && error instanceof SweepDustError && quoteFailureCode !== "agent_wallet_quote_failed") {
    return safeAgentWalletQuoteFailureReason(quoteFailureCode);
  }
  if (message === "MetaMask Agent Wallet command failed" && quoteFailureCode) {
    return safeAgentWalletQuoteFailureReason(quoteFailureCode);
  }
  if (!message || unsafeExecutableQuoteFailureMessage(message)) {
    return "Quote unavailable: MetaMask Agent Wallet quote failed";
  }
  return `Quote unavailable: ${message}`;
}

function safeAgentWalletQuoteFailureReason(quoteFailureCode: AgentWalletQuoteFailureCode): string {
  switch (quoteFailureCode) {
    case "agent_wallet_unavailable":
      return "Quote unavailable: MetaMask Agent Wallet unavailable";
    case "agent_wallet_quote_timeout":
      return "Quote unavailable: MetaMask Agent Wallet timeout";
    case "agent_wallet_rate_limited":
      return "Quote unavailable: MetaMask Agent Wallet rate limited";
    case "agent_wallet_cannot_sell":
      return "Quote unavailable: MetaMask Agent Wallet reports asset cannot be sold";
    case "agent_wallet_route_unsupported":
      return "Quote unavailable: MetaMask Agent Wallet route unsupported";
    case "agent_wallet_liquidity_unavailable":
      return "Quote unavailable: MetaMask Agent Wallet liquidity unavailable";
    case "agent_wallet_quote_identity_unverified":
      return "Quote unavailable: MetaMask Agent Wallet did not verify exact token identity";
    case "agent_wallet_quote_validation_failed":
      return "Quote unavailable: MetaMask Agent Wallet validation failed";
    case "agent_wallet_quote_amount_validation_failed":
      return "Quote unavailable: MetaMask Agent Wallet amount validation failed";
    case "agent_wallet_quote_source_amount_validation_failed":
      return "Quote unavailable: MetaMask Agent Wallet source amount validation failed";
    case "agent_wallet_quote_destination_amount_validation_failed":
      return "Quote unavailable: MetaMask Agent Wallet destination amount validation failed";
    case "agent_wallet_quote_token_validation_failed":
      return "Quote unavailable: MetaMask Agent Wallet token validation failed";
    case "agent_wallet_quote_option_validation_failed":
      return "Quote unavailable: MetaMask Agent Wallet option validation failed";
    case "agent_wallet_quote_route_validation_failed":
      return "Quote unavailable: MetaMask Agent Wallet route validation failed";
    case "agent_wallet_quote_fee_validation_failed":
      return "Quote unavailable: MetaMask Agent Wallet fee validation failed";
    case "agent_wallet_quote_fee_usd_validation_failed":
      return "Quote unavailable: MetaMask Agent Wallet fee USD validation failed";
    case "agent_wallet_quote_network_fee_validation_failed":
      return "Quote unavailable: MetaMask Agent Wallet network fee validation failed";
    case "agent_wallet_quote_network_fee_amount_validation_failed":
      return "Quote unavailable: MetaMask Agent Wallet network fee amount validation failed";
    case "agent_wallet_quote_network_fee_symbol_validation_failed":
      return "Quote unavailable: MetaMask Agent Wallet network fee symbol validation failed";
    case "agent_wallet_quote_network_fee_shape_validation_failed":
      return "Quote unavailable: MetaMask Agent Wallet network fee shape validation failed";
    case "agent_wallet_quote_gas_breakdown_validation_failed":
      return "Quote unavailable: MetaMask Agent Wallet gas breakdown validation failed";
    case "agent_wallet_quote_fee_token_validation_failed":
      return "Quote unavailable: MetaMask Agent Wallet fee token validation failed";
    case "agent_wallet_quote_slippage_validation_failed":
      return "Quote unavailable: MetaMask Agent Wallet slippage validation failed";
    case "agent_wallet_quote_candidate_set_validation_failed":
      return "Quote unavailable: MetaMask Agent Wallet quote candidate set validation failed";
    case "agent_wallet_quote_output_validation_failed":
      return "Quote unavailable: MetaMask Agent Wallet quote output validation failed";
    case "agent_wallet_quote_security_warning":
      return "Quote unavailable: MetaMask Agent Wallet returned a critical security or simulation warning";
    case "agent_wallet_quote_expired":
      return "Quote unavailable: MetaMask Agent Wallet quote expired";
    case "agent_wallet_quote_handle_missing":
      return "Quote unavailable: MetaMask Agent Wallet quote handle missing";
    case "agent_wallet_quote_command_exception":
      return "Quote unavailable: MetaMask Agent Wallet command exception";
    case "agent_wallet_quote_command_failed":
      return "Quote unavailable: MetaMask Agent Wallet command failed";
    case "agent_wallet_quote_failed":
      return "Quote unavailable: MetaMask Agent Wallet quote failed";
    case insufficientNativeGasCode:
      return `Quote unavailable: ${insufficientNativeGasCode}`;
  }
}

function unsafeExecutableQuoteFailureMessage(message: string): boolean {
  const normalized = message.toLowerCase();
  return message.includes("<") ||
    message.includes(">") ||
    normalized.includes("stdout") ||
    normalized.includes("stderr") ||
    normalized.includes("raw") ||
    normalized.includes("private key") ||
    normalized.includes("mnemonic") ||
    normalized.includes("password") ||
    normalized.includes("secret") ||
    normalized.includes("hunter2");
}

export async function resolveUserAccount(options: {
  allowDemoAccount: boolean;
  agentWallet?: Pick<AgentWalletStatusGateway, "walletAddress"> | undefined;
  env: NodeJS.ProcessEnv;
}): Promise<HexAddress> {
  if (options.agentWallet) {
    const activeUserAccount = await options.agentWallet.walletAddress();
    const existingWalletMode =
      options.env["SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE"]?.trim() === "existing-wallet-local-bounded";
    const expectedUserAccount = [
      options.env["SWEEP_DUST_EXPECTED_BYOK_ADDRESS"],
      options.env["SWEEP_DUST_USER_ACCOUNT"],
      ...(existingWalletMode ? [options.env["SWEEP_DUST_DEFAULT_RECIPIENT"]] : []),
    ].find((candidate): candidate is string => Boolean(candidate?.trim()))?.trim();
    if (expectedUserAccount && !evmAddressPattern.test(expectedUserAccount)) {
      throw invalidUserAccountError(
        "Expected BYOK address must be a valid 0x-prefixed 40-hex address.",
        expectedByokAddressEnvName(options.env),
        expectedUserAccount === options.env["SWEEP_DUST_DEFAULT_RECIPIENT"],
      );
    }
    if (expectedUserAccount && activeUserAccount.toLowerCase() !== expectedUserAccount.toLowerCase()) {
      throw new SweepDustError(
        "Expected BYOK address does not match the active Agent Wallet.",
        "INVARIANT_FAILED",
        { check: "activeByokAddress" },
      );
    }
    return activeUserAccount;
  }
  const preferredUserAccount = options.env["SWEEP_DUST_USER_ACCOUNT"];
  if (preferredUserAccount) {
    if (!evmAddressPattern.test(preferredUserAccount)) {
      throw invalidUserAccountError(
        "Set SWEEP_DUST_USER_ACCOUNT to a valid 0x-prefixed 40-hex address.",
        "SWEEP_DUST_USER_ACCOUNT",
        false,
      );
    }
    return preferredUserAccount as HexAddress;
  }

  const legacyUserAccount = options.env["SWEEP_DUST_DEFAULT_RECIPIENT"];
  if (legacyUserAccount) {
    if (!evmAddressPattern.test(legacyUserAccount)) {
      throw invalidUserAccountError(
        "SWEEP_DUST_DEFAULT_RECIPIENT legacy fallback must be a valid 0x-prefixed 40-hex address.",
        "SWEEP_DUST_DEFAULT_RECIPIENT",
        true,
      );
    }
    return legacyUserAccount as HexAddress;
  }

  if (options.allowDemoAccount) {
    return demoUserAccount;
  }

  throw invalidUserAccountError(
    "Set SWEEP_DUST_USER_ACCOUNT to a valid 0x-prefixed 40-hex address.",
    "SWEEP_DUST_USER_ACCOUNT",
    false,
  );
}

function expectedByokAddressEnvName(
  env: NodeJS.ProcessEnv,
): "SWEEP_DUST_EXPECTED_BYOK_ADDRESS" | "SWEEP_DUST_USER_ACCOUNT" | "SWEEP_DUST_DEFAULT_RECIPIENT" {
  if (env["SWEEP_DUST_EXPECTED_BYOK_ADDRESS"]?.trim()) {
    return "SWEEP_DUST_EXPECTED_BYOK_ADDRESS";
  }
  return env["SWEEP_DUST_USER_ACCOUNT"]?.trim()
    ? "SWEEP_DUST_USER_ACCOUNT"
    : "SWEEP_DUST_DEFAULT_RECIPIENT";
}

function invalidUserAccountError(
  message: string,
  envName: "SWEEP_DUST_EXPECTED_BYOK_ADDRESS" | "SWEEP_DUST_USER_ACCOUNT" | "SWEEP_DUST_DEFAULT_RECIPIENT",
  legacyFallback: boolean,
): SweepDustError {
  return new SweepDustError(message, "INVARIANT_FAILED", {
    envName,
    legacyFallback,
    fallbackEnvName: "SWEEP_DUST_DEFAULT_RECIPIENT",
  });
}

function buildRequest(
  userAccount: HexAddress,
  settings: SweepPipelineSettings,
  nowUnixSeconds: number,
  tokenRegistry: TokenMetadata[],
): NormalizedUserSweepRequest {
  const sweepMode = settings.sweepMode;
  if (sweepMode !== "single-destination" && sweepMode !== "per-chain-native") {
    throw new SweepDustError("sweepMode is required for Preview request binding", "INVARIANT_FAILED", {
      field: "sweepMode",
    });
  }
  if (
    settings.maxTotalFeesUsd !== undefined &&
    !isBoundedUnsignedDecimalString(settings.maxTotalFeesUsd)
  ) {
    throw new SweepDustError("maxTotalFeesUsd must be a bounded unsigned decimal", "INVARIANT_FAILED", {
      field: "maxTotalFeesUsd",
    });
  }
  const common = {
    userAccount,
    sweepMode,
    sourceChainIds: [...settings.sourceChainIds],
    nativeGasFundingChainIds: [...(settings.nativeGasFundingChainIds ?? [])],
    minDustUsdPerToken: settings.minDustUsdPerToken,
    maxDustUsdPerToken: settings.maxDustUsdPerToken,
    minNetProfitUsd: settings.minNetProfitUsd,
    maxTotalSweepUsd: settings.maxTotalSweepUsd,
    maxGasAndFeesUsd: settings.maxGasAndFeesUsd,
    ...(settings.maxTotalFeesUsd !== undefined ? { maxTotalFeesUsd: settings.maxTotalFeesUsd } : {}),
    allowUneconomicSwaps: settings.allowUneconomicSwaps === true,
    policyTtlSeconds: defaultPolicyTtlSeconds,
    expiryUnixSeconds: nowUnixSeconds + defaultPolicyTtlSeconds,
    bridgingAllowed: sweepMode !== "per-chain-native",
    riskMode: settings.riskMode ?? "safe-only",
    quoteStrategy: [...(settings.quoteStrategy ?? [])],
  };
  if (sweepMode === "per-chain-native") {
    assertNoPerChainDestinationSettings(settings);
    return { ...common, sweepMode };
  }
  const destination = singleDestinationForSettings(sweepMode, settings, tokenRegistry);
  return {
    ...common,
    sweepMode,
    destinationChainId: destination.chainId,
    destinationAsset: destination.token,
    destinationSymbol: destination.symbol,
  };
}

function nativeInventoryChainIdsForRequest(request: NormalizedUserSweepRequest): number[] {
  return Array.from(new Set([
    ...(request.sweepMode === "per-chain-native" ? [] : [request.destinationChainId]),
    ...request.sourceChainIds,
    ...(request.nativeGasFundingChainIds ?? []),
  ]));
}

function isSingleDestinationPolicy(policy: SweepPolicy): policy is SingleDestinationSweepPolicy {
  return policy.sweepMode !== "per-chain-native";
}

function singleDestinationPolicy(policy: SweepPolicy): SingleDestinationSweepPolicy {
  if (!isSingleDestinationPolicy(policy)) {
    throw new SweepDustError("single-destination policy is required for this route", "INVARIANT_FAILED", {
      sweepMode: policy.sweepMode,
    });
  }
  return policy;
}

function jobDestinationBindingForRequest(request: NormalizedUserSweepRequest): { destinationChainId?: number; destinationSymbol?: string } {
  if (request.sweepMode !== "per-chain-native") {
    return {
      destinationChainId: request.destinationChainId,
      destinationSymbol: request.destinationSymbol,
    };
  }
  return {};
}

function jobDestinationBindingForPolicy(policy: SweepPolicy): { destinationChainId?: number; destinationSymbol?: string } {
  if (isSingleDestinationPolicy(policy)) {
    return {
      destinationChainId: policy.destinationChainId,
      destinationSymbol: policy.destinationSymbol,
    };
  }
  return {};
}

function nativeRouteScopeChainIds(policy: SweepPolicy, extraChainIds: readonly number[] = []): number[] {
  return Array.from(new Set([
    ...(isSingleDestinationPolicy(policy) ? [policy.destinationChainId] : []),
    ...policy.sourceChainIds,
    ...policy.nativeGasFundingChainIds,
    ...extraChainIds,
  ]));
}

function preferredNativeFundingChainId(policy: SweepPolicy, targetChainId: number): number {
  if (isSingleDestinationPolicy(policy)) {
    return policy.destinationChainId;
  }
  return policy.nativeGasFundingChainIds.find((chainId) => chainId !== targetChainId) ??
    policy.sourceChainIds.find((chainId) => chainId !== targetChainId) ??
    targetChainId;
}

function assertNoPerChainDestinationSettings(settings: SweepPipelineSettings): void {
  if (
    settings.destinationChainId !== undefined ||
    settings.destinationToken !== undefined ||
    settings.destinationSymbol !== undefined
  ) {
    throw new SweepDustError(
      "per-chain-native sweep must not include destination settings",
      "INVARIANT_FAILED",
      { sweepMode: "per-chain-native", fields: ["destinationChainId", "destinationToken", "destinationSymbol"] },
    );
  }
}

function singleDestinationForSettings(
  sweepMode: SweepMode,
  settings: SweepPipelineSettings,
  tokenRegistry: TokenMetadata[],
): { chainId: number; token: HexAddress | "native"; symbol: string } {
  if (settings.destinationChainId === undefined) {
    throw new SweepDustError("destinationChainId is required for single-destination sweep", "INVARIANT_FAILED", {
      field: "destinationChainId",
      sweepMode,
    });
  }
  const rawToken = settings.destinationToken?.trim();
  if (rawToken === undefined || rawToken === "" || rawToken.toLowerCase() === "native") {
    if (settings.destinationSymbol === undefined) {
      throw new SweepDustError("destinationSymbol is required for single-destination sweep", "INVARIANT_FAILED", {
        field: "destinationSymbol",
        sweepMode,
      });
    }
    return {
      chainId: settings.destinationChainId,
      token: "native",
      symbol: normalizedNativeDestinationSymbol(settings.destinationChainId, settings.destinationSymbol),
    };
  }

  let resolved: TokenMetadata;
  if (evmAddressPattern.test(rawToken)) {
    const match = tokenRegistry.find(
      (entry) =>
        entry.chainId === settings.destinationChainId &&
        entry.token.toLowerCase() === rawToken.toLowerCase(),
    );
    if (!match) {
      throw new SweepDustError(
        "Destination ERC-20 token must be present in the governed token registry on the destination chain",
        "INVARIANT_FAILED",
        {
          field: "destinationToken",
          destinationChainId: settings.destinationChainId,
          sweepMode,
        },
      );
    }
    resolved = match;
  } else {
    const matches = tokenRegistry.filter(
      (entry) =>
        entry.chainId === settings.destinationChainId &&
        entry.symbol.toUpperCase() === rawToken.toUpperCase(),
    );
    if (matches.length === 0) {
      throw new SweepDustError(
        "Destination token could not be resolved in the governed token registry on the destination chain",
        "INVARIANT_FAILED",
        {
          field: "destinationToken",
          destinationChainId: settings.destinationChainId,
          sweepMode,
        },
      );
    }
    if (matches.length > 1) {
      throw new SweepDustError(
        "Destination token symbol is ambiguous on the destination chain; specify the token contract address",
        "INVARIANT_FAILED",
        {
          field: "destinationToken",
          destinationChainId: settings.destinationChainId,
          sweepMode,
        },
      );
    }
    resolved = matches[0]!;
  }

  if (resolved.riskLevel === "spam" || resolved.riskLevel === "unsellable") {
    throw new SweepDustError(
      "Destination ERC-20 token is blocked by the governed token registry",
      "INVARIANT_FAILED",
      {
        field: "destinationToken",
        destinationChainId: settings.destinationChainId,
        sweepMode,
      },
    );
  }
  if (
    settings.destinationSymbol !== undefined &&
    settings.destinationSymbol.trim().toUpperCase() !== resolved.symbol.toUpperCase()
  ) {
    throw new SweepDustError(
      "destinationSymbol must match the resolved destination token",
      "INVARIANT_FAILED",
      {
        field: "destinationSymbol",
        destinationChainId: settings.destinationChainId,
        expected: resolved.symbol,
        sweepMode,
      },
    );
  }
  return {
    chainId: settings.destinationChainId,
    token: resolved.token,
    symbol: resolved.symbol,
  };
}

function sameDestinationAsset(left: HexAddress | "native", right: HexAddress | "native"): boolean {
  if (left === "native" || right === "native") {
    return left === right;
  }
  return left.toLowerCase() === right.toLowerCase();
}

function nativeSymbolForChainId(chainId: number): string {
  const symbol = nativeSymbolsByChainId.get(chainId);
  if (!symbol) {
    throw new SweepDustError("Unsupported source chain id", "INVARIANT_FAILED", {
      field: "sourceChainIds",
      chainId,
    });
  }
  return symbol;
}

function tokenCandidatesForSafetyFeed(registry: TokenMetadata[], balances: DustBalance[]): TokenMetadata[] {
  const registryByKey = new Map<string, TokenMetadata>();
  for (const token of registry) {
    registryByKey.set(tokenCandidateKey(token.chainId, token.token), token);
  }
  const candidates = new Map<string, TokenMetadata>();
  for (const balance of balances) {
    const key = tokenCandidateKey(balance.chainId, balance.token);
    const curated = registryByKey.get(key);
    if (curated) {
      candidates.set(key, curated);
      continue;
    }
    if (balance.balanceRaw <= 0n || balance.decimals < 0 || balance.decimals > 36) {
      continue;
    }
    candidates.set(key, {
      chainId: balance.chainId,
      token: balance.token,
      symbol: balance.symbol,
      decimals: balance.decimals,
    });
  }
  return [...candidates.values()];
}

function tokenCandidatesForAdaptiveAdmission(registry: TokenMetadata[], balances: DustBalance[]): TokenMetadata[] {
  const registryKeys = nonAdaptiveRegistryKeys(registry);
  const candidates = new Map<string, TokenMetadata>();
  for (const balance of balances) {
    if (balance.balanceRaw <= 0n || balance.decimals < 0 || balance.decimals > 36) {
      continue;
    }
    const key = tokenCandidateKey(balance.chainId, balance.token);
    if (registryKeys.has(key) || candidates.has(key)) {
      continue;
    }
    candidates.set(key, {
      chainId: balance.chainId,
      token: balance.token,
      symbol: balance.symbol,
      decimals: balance.decimals,
    });
  }
  return [...candidates.values()];
}

function tokenMetadataRejectsForAdaptiveAdmission(registry: TokenMetadata[], balances: DustBalance[]): RiskTokenEntry[] {
  const registryKeys = nonAdaptiveRegistryKeys(registry);
  const rejects = new Map<string, Exclude<RiskTokenEntry, string>>();
  for (const balance of balances) {
    const key = tokenCandidateKey(balance.chainId, balance.token);
    if (registryKeys.has(key) || rejects.has(key)) {
      continue;
    }
    const reason = adaptiveAdmissionMetadataRejectReason(balance);
    if (!reason) {
      continue;
    }
    rejects.set(key, {
      chainId: balance.chainId,
      token: balance.token,
      level: "unknown",
      reasons: [reason],
      executableByDefault: false,
    });
  }
  return [...rejects.values()];
}

function nonAdaptiveRegistryKeys(registry: readonly TokenMetadata[]): Set<string> {
  return new Set(
    registry
      .filter((token) => !(token.riskLevel === "unknown" && token.executableByDefault !== true))
      .map((token) => tokenCandidateKey(token.chainId, token.token)),
  );
}

function adaptiveAdmissionMetadataRejectReason(balance: DustBalance): string | undefined {
  if (balance.rawBalanceState === "unavailable") {
    return "Adaptive admission blocked: raw balance amount is unavailable";
  }
  if (balance.balanceRaw <= 0n) {
    return "Adaptive admission blocked: raw balance amount resolved to zero";
  }
  if (balance.decimals < 0 || balance.decimals > 36) {
    return "Adaptive admission blocked: token decimals metadata is unavailable";
  }
  return undefined;
}

function tokenCandidateKey(chainId: number, token: HexAddress): string {
  return `${chainId}:${token.toLowerCase()}`;
}

function normalizedNativeDestinationSymbol(destinationChainId: number, destinationSymbol: string): string {
  const expected = nativeSymbolsByChainId.get(destinationChainId);
  const normalized = destinationSymbol.trim().toUpperCase();
  if (!expected || normalized !== expected) {
    throw new SweepDustError("destinationSymbol must match the destination chain native token", "INVARIANT_FAILED", {
      field: "destinationSymbol",
      destinationChainId,
      expected,
    });
  }
  return normalized;
}
