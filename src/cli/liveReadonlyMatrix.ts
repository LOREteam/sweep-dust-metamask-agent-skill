import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import type {
  AgentWalletBalanceGateway,
  AgentWalletQuoteGateway,
  AgentWalletStatusGateway,
} from "../agentWallet/gateway.js";
import { classifyAgentWalletQuoteFailure } from "../agentWallet/failureClassifier.js";
import { parseAgentWalletQuoteStrategy } from "../agentWallet/quoteStrategy.js";
import {
  createTokenRegistryMetadata,
  loadTokenRegistryWithMetadata,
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
import type {
  DustBalance,
  HexAddress,
  NativeBalance,
  SkipReason,
  SourceNativeFallbackDiagnostics,
  SweepMode,
  TokenMetadata,
} from "../domain/types.js";
import {
  createLiveBalanceScanner,
  type BalanceInventorySnapshot,
  type BalanceScanner,
} from "../scanner/scanner.js";
import { addDecimalStrings, compareDecimalStrings } from "../planner/profitability.js";
import {
  runSweepPipeline,
  type SweepPipelineInput,
  type SweepPipelineSettings,
} from "../service/sweepPipeline.js";
import { containsUnsafeLogText } from "../security/redaction.js";
import { previewHash } from "../security/previewIntent.js";
import { hardenPrivateLocalPath, type PrivateLocalPathKind } from "../storage/privateLocalPath.js";
import type { SweepPreviewStep } from "../output/sweepPresenter.js";
import {
  skippedDiagnosticCode,
  skippedDiagnosticCounts,
} from "./skippedDiagnostics.js";

type LiveReadonlyStatus = "pass" | "partial" | "fail";
const EXTERNAL_NATIVE_DISCOVERY_CHAIN_IDS = new Set(
  SUPPORTED_CHAINS
    .filter((chain) => chain.executionSafe && !chain.agentWalletBalanceDiscoverySafe)
    .map((chain) => chain.chainId),
);
const customLiveReadonlyScenarioId = "live-readonly-custom-route";
const activeAgentWalletReadOnlyConsent = "READ_ACTIVE_AGENT_WALLET";

export interface LiveReadonlyMatrixScenarioResult {
  id: string;
  status: LiveReadonlyStatus;
  summary: Record<string, unknown>;
}

export interface LiveReadonlyMatrixReport {
  ok: boolean;
  generatedAtUnixSeconds: number;
  walletDiagnostics?: LiveReadonlyWalletDiagnostics;
  scenarios: LiveReadonlyMatrixScenarioResult[];
  privateCurationCandidates?: {
    written: boolean;
    candidateCount: number;
  };
}

export interface LiveReadonlyWalletDiagnostics {
  agentWalletAddressUnavailable?: true;
  activeAgentWalletReadOnlyConsent?: true;
}

export interface LiveReadonlyProgress {
  phase: "chain_complete";
  completedChainCount: number;
  totalChainCount: number;
}

interface SafeQuoteTraceEntry {
  route: string;
  status: "success" | "failed";
  sameChain: boolean;
  failureCode?: string;
}

interface SafeQuoteTraceCollector {
  enabled: boolean;
  entries: SafeQuoteTraceEntry[];
}

export interface LiveReadonlyAgentWallet
  extends Pick<AgentWalletStatusGateway, "walletAddress">,
    AgentWalletQuoteGateway,
    Partial<AgentWalletBalanceGateway> {
}

export interface LiveReadonlyMatrixInput {
  env?: NodeJS.ProcessEnv;
  nowUnixSeconds?: number;
  maxDurationMs?: number;
  allSupportedScanMaxDurationMs?: number;
  allSupportedScanConcurrency?: number;
  agentWallet: LiveReadonlyAgentWallet;
  scanner?: BalanceScanner;
  tokenRegistry?: TokenMetadata[];
  tokenRegistryHash?: string;
  tokenRegistryMetadata?: TokenRegistryMetadata;
  privateCurationCandidatesPath?: string;
  privatePathHardener?: (path: string, kind: PrivateLocalPathKind) => void;
  onProgress?: (event: LiveReadonlyProgress) => void;
}

interface MatrixScenario {
  id: string;
  sourceChainIds: number[];
  sweepMode?: "single-destination" | "per-chain-native";
  destinationChainId?: number;
  destinationSymbol?: string;
  destinationChainIds?: number[];
  mode?: "live-scan" | "quote";
}

const matrixScenarios: MatrixScenario[] = [
  {
    id: "live-readonly-all-supported-chains-scan",
    sweepMode: "per-chain-native",
    sourceChainIds: SUPPORTED_CHAINS.map((chain) => chain.chainId),
    destinationChainIds: SUPPORTED_CHAIN_IDS,
    mode: "live-scan",
  },
];

export async function runLiveReadonlyMatrix(input: LiveReadonlyMatrixInput): Promise<LiveReadonlyMatrixReport> {
  const env = input.env ?? process.env;
  const nowUnixSeconds = input.nowUnixSeconds ?? Math.floor(Date.now() / 1_000);
  const deadlineMs = input.maxDurationMs === undefined ? undefined : Date.now() + Math.max(0, input.maxDurationMs);
  const loadedRegistry = input.tokenRegistry
    ? {
      tokens: input.tokenRegistry,
      metadata: input.tokenRegistryMetadata ?? {
        ...createTokenRegistryMetadata(input.tokenRegistry),
        ...(input.tokenRegistryHash ? { sha256: input.tokenRegistryHash } : {}),
      },
    }
    : loadTokenRegistryWithMetadata(env["SWEEP_DUST_TOKEN_REGISTRY_PATH"], undefined, env);
  const scanner = input.scanner ?? buildLiveScanner(input.agentWallet, loadedRegistry.tokens, env);
  const walletDiagnostics = await liveReadonlyWalletDiagnostics(input.agentWallet, env);
  assertLiveReadonlyWalletAlignment(walletDiagnostics);
  const scenarios: LiveReadonlyMatrixScenarioResult[] = [];
  const privateCurationCandidates = createPrivateReviewCandidateAccumulator();
  for (const scenario of matrixScenariosForEnv(env)) {
    if (deadlineExceeded(deadlineMs)) {
      scenarios.push(timeoutScenarioResult(scenario, loadedRegistry.metadata.sha256));
      continue;
    }
    const scenarioDeadlineMs = scenario.mode === "live-scan" && scenario.sourceChainIds.length > 1
      ? earlierDeadline(
        deadlineMs,
        input.allSupportedScanMaxDurationMs === undefined
          ? undefined
          : Date.now() + Math.max(0, input.allSupportedScanMaxDurationMs),
      )
      : deadlineMs;
    scenarios.push(await runScenario({
      scenario,
      env,
      nowUnixSeconds,
      deadlineMs: scenarioDeadlineMs,
      allSupportedScanConcurrency: input.allSupportedScanConcurrency,
      agentWallet: input.agentWallet,
      scanner,
      tokenRegistry: loadedRegistry.tokens,
      tokenRegistryHash: loadedRegistry.metadata.sha256,
      privateCurationCandidates,
      ...(input.onProgress ? { onProgress: input.onProgress } : {}),
    }));
  }
  const privateCurationCandidatesSummary = input.privateCurationCandidatesPath
    ? writePrivateCurationCandidateArtifact({
      outputPath: input.privateCurationCandidatesPath,
      nowUnixSeconds,
      tokenRegistryHash: loadedRegistry.metadata.sha256,
      accumulator: privateCurationCandidates,
      hardenPrivatePath: input.privatePathHardener ?? hardenPrivateLocalPath,
    })
    : undefined;

  return {
    ok: scenarios.every((scenario) => scenario.status !== "fail"),
    generatedAtUnixSeconds: nowUnixSeconds,
    walletDiagnostics,
    scenarios,
    ...(privateCurationCandidatesSummary ? { privateCurationCandidates: privateCurationCandidatesSummary } : {}),
  };
}

export function liveReadonlyMatrixReportHasTimeout(report: LiveReadonlyMatrixReport): boolean {
  return report.scenarios.some((scenario) => scenario.summary["timedOut"] === true);
}

export function liveReadonlyMatrixExitCode(report: LiveReadonlyMatrixReport): 0 | 1 {
  return report.ok && !liveReadonlyMatrixReportHasTimeout(report) ? 0 : 1;
}

function matrixScenariosForEnv(env: NodeJS.ProcessEnv): MatrixScenario[] {
  const customScenario = customLiveReadonlyScenario(env);
  if (booleanEnv(env["SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM"])) {
    if (!customScenario) {
      throw new SweepDustError(
        "SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM requires a custom live readonly route",
        "INVARIANT_FAILED",
        {
          env: [
            "SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS",
            "SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAIN",
          ],
        },
      );
    }
    return [customScenario];
  }
  return customScenario ? [...matrixScenarios, customScenario] : matrixScenarios;
}

function booleanEnv(value: string | undefined): boolean {
  return value?.trim().toLowerCase() === "true";
}

function customLiveReadonlyScenario(env: NodeJS.ProcessEnv): MatrixScenario | undefined {
  const sourceChains = env["SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS"]?.trim();
  const destinationChain = env["SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAIN"]?.trim();
  const destinationSymbol = env["SWEEP_DUST_LIVE_READONLY_DESTINATION_SYMBOL"]?.trim();
  const destinationChains = env["SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAINS"]?.trim();
  const sweepMode = parseLiveReadonlySweepMode(env["SWEEP_DUST_SWEEP_MODE"]);
  const scenarioId = env["SWEEP_DUST_LIVE_READONLY_SCENARIO_ID"]?.trim() || customLiveReadonlyScenarioId;
  if (!sourceChains && !destinationChain && !destinationChains && !sweepMode) {
    return undefined;
  }
  if (!sourceChains) {
    throw new SweepDustError("Custom live readonly route requires explicit source and destination chains", "INVARIANT_FAILED", {
      env: [
        "SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS",
        "SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAIN",
        "SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAINS",
      ],
    });
  }
  if (!sweepMode) {
    throw new SweepDustError("Custom live readonly route requires explicit SWEEP_DUST_SWEEP_MODE", "INVARIANT_FAILED", {
      env: "SWEEP_DUST_SWEEP_MODE",
    });
  }
  const sourceChainIds = parseSupportedSourceChainSelection(
    sourceChains.split(",").map(normalizeAllSupportedSelectionPart),
    SUPPORTED_CHAIN_IDS,
    "SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS",
  );
  if (sweepMode === "per-chain-native") {
    if (destinationChain || destinationChains) {
      throw new SweepDustError("per-chain-native live readonly route must not include destination chains", "INVARIANT_FAILED", {
        env: [
          "SWEEP_DUST_SWEEP_MODE",
          "SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAIN",
          "SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAINS",
        ],
      });
    }
    return {
      id: safeScenarioId(scenarioId),
      sweepMode,
      sourceChainIds,
    };
  }
  if (!destinationChain && !destinationChains) {
    throw new SweepDustError("Custom live readonly route requires explicit source and destination chains", "INVARIANT_FAILED", {
      env: [
        "SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS",
        "SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAIN",
        "SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAINS",
      ],
    });
  }
  if (destinationChains) {
    const destinationChainIds = parseSupportedDestinationChainSelection(destinationChains);
    return {
      id: destinationChainIds.length === SUPPORTED_CHAIN_IDS.length && sourceChainIds.length === SUPPORTED_CHAIN_IDS.length
        ? "live-readonly-all-supported-chains-scan"
        : safeScenarioId(scenarioId),
      sweepMode: "single-destination",
      sourceChainIds,
      destinationChainIds,
      mode: "live-scan",
    };
  }
  const destinationChainId = parseSupportedChainId(destinationChain!, "SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAIN");
  return {
    id: safeScenarioId(scenarioId),
    sweepMode: "single-destination",
    sourceChainIds,
    destinationChainId,
    destinationSymbol: liveReadonlyDestinationSymbol(destinationChainId, destinationSymbol),
  };
}

function liveReadonlyDestinationSymbol(destinationChainId: number, destinationSymbol: string | undefined): string {
  const expectedSymbol = nativeSymbolForChainId(destinationChainId);
  if (!destinationSymbol || destinationSymbol.trim() === "") {
    throw new SweepDustError(
      "single-destination live readonly route requires explicit destination symbol",
      "INVARIANT_FAILED",
      {
        env: "SWEEP_DUST_LIVE_READONLY_DESTINATION_SYMBOL",
        destinationChainId,
      },
    );
  }
  const normalizedSymbol = destinationSymbol.trim().toUpperCase();
  if (normalizedSymbol !== expectedSymbol.toUpperCase()) {
    throw new SweepDustError(
      "SWEEP_DUST_LIVE_READONLY_DESTINATION_SYMBOL must match the selected destination chain native token",
      "INVARIANT_FAILED",
      {
        env: "SWEEP_DUST_LIVE_READONLY_DESTINATION_SYMBOL",
        destinationChainId,
        expectedSymbol,
      },
    );
  }
  return expectedSymbol;
}

function parseLiveReadonlySweepMode(value: string | undefined): "single-destination" | "per-chain-native" | undefined {
  const normalized = value?.trim();
  if (!normalized) {
    return undefined;
  }
  if (normalized === "single-destination" || normalized === "per-chain-native") {
    return normalized;
  }
  throw new SweepDustError("SWEEP_DUST_SWEEP_MODE must be single-destination or per-chain-native", "INVARIANT_FAILED", {
    env: "SWEEP_DUST_SWEEP_MODE",
  });
}

function safeScenarioId(value: string): string {
  return /^[a-z0-9._:-]{1,80}$/i.test(value) ? value : customLiveReadonlyScenarioId;
}

function normalizeAllSupportedSelectionPart(part: string): string {
  return part.trim().toLowerCase() === "all-supported" ? "all" : part.trim();
}

function parseSupportedDestinationChainSelection(value: string): number[] {
  const parts = value.split(",").map(normalizeAllSupportedSelectionPart).filter((part) => part.length > 0);
  if (parts.length === 0) {
    throw new SweepDustError("SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAINS must not be empty", "INVARIANT_FAILED", {
      env: "SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAINS",
    });
  }
  if (parts.includes("all")) {
    return SUPPORTED_CHAIN_IDS;
  }
  return Array.from(new Set(parts.map((part) => parseSupportedChainId(part, "SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAINS"))));
}

function assertLiveReadonlyWalletAlignment(diagnostics: LiveReadonlyWalletDiagnostics): void {
  if (!diagnostics.activeAgentWalletReadOnlyConsent) {
    throw new SweepDustError(
      `Live readonly requires SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT=${activeAgentWalletReadOnlyConsent}.`,
      "INVARIANT_FAILED",
    );
  }
  if (diagnostics.agentWalletAddressUnavailable) {
    throw new SweepDustError(
      "Live readonly could not verify the active Agent Wallet selected for read-only scanning.",
      "INVARIANT_FAILED",
    );
  }
}

async function liveReadonlyWalletDiagnostics(
  agentWallet: LiveReadonlyAgentWallet,
  env: NodeJS.ProcessEnv,
): Promise<LiveReadonlyWalletDiagnostics> {
  const activeWalletConsent = env["SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT"] ===
    activeAgentWalletReadOnlyConsent;
  const diagnostics: LiveReadonlyWalletDiagnostics = {
    ...(activeWalletConsent
      ? { activeAgentWalletReadOnlyConsent: true as const }
      : {}),
  };

  if (!activeWalletConsent) {
    return diagnostics;
  }

  try {
    await agentWallet.walletAddress();
  } catch {
    diagnostics.agentWalletAddressUnavailable = true;
  }

  return diagnostics;
}

function buildLiveScanner(
  agentWallet: LiveReadonlyAgentWallet,
  tokenRegistry: TokenMetadata[],
  env: NodeJS.ProcessEnv,
): BalanceScanner {
  if (!agentWallet.walletBalance) {
    throw new SweepDustError(
      "Live readonly matrix requires an Agent Wallet balance reader when no scanner is injected.",
      "INVARIANT_FAILED",
    );
  }
  return createLiveBalanceScanner({
    agentWallet: {
      walletAddress: agentWallet.walletAddress.bind(agentWallet),
      walletBalance: agentWallet.walletBalance.bind(agentWallet),
      ...(agentWallet.tokenAssets ? { tokenAssets: agentWallet.tokenAssets.bind(agentWallet) } : {}),
    },
    tokenRegistry,
    env,
  });
}

async function runScenario({
  scenario,
  env,
  nowUnixSeconds,
  deadlineMs,
  allSupportedScanConcurrency,
  agentWallet,
  scanner,
  tokenRegistry,
  tokenRegistryHash,
  privateCurationCandidates,
  onProgress,
}: {
  scenario: MatrixScenario;
  env: NodeJS.ProcessEnv;
  nowUnixSeconds: number;
  deadlineMs: number | undefined;
  allSupportedScanConcurrency: number | undefined;
  agentWallet: LiveReadonlyAgentWallet;
  scanner: BalanceScanner;
  tokenRegistry: TokenMetadata[];
  tokenRegistryHash: string;
  privateCurationCandidates: PrivateReviewCandidateAccumulator;
  onProgress?: (event: LiveReadonlyProgress) => void;
}): Promise<LiveReadonlyMatrixScenarioResult> {
  try {
    const quoteTrace = safeQuoteTraceCollector(env);
    if (scenario.mode === "live-scan" && scenario.sourceChainIds.length > 1) {
      return await runSplitLiveScanScenario({
        scenario,
        env,
        nowUnixSeconds,
        deadlineMs,
        concurrency: allSupportedScanConcurrency,
        agentWallet,
        scanner,
        tokenRegistry,
        tokenRegistryHash,
        privateCurationCandidates,
        ...(onProgress ? { onProgress } : {}),
      });
    }
    if ((scenario.mode ?? "quote") === "quote" && scenario.id === customLiveReadonlyScenarioId && scenario.sourceChainIds.length > 1) {
      return await runSplitQuoteScenario({
        scenario,
        env,
        nowUnixSeconds,
        deadlineMs,
        concurrency: allSupportedScanConcurrency,
        agentWallet,
        scanner,
        tokenRegistry,
        tokenRegistryHash,
        privateCurationCandidates,
        quoteTrace,
        ...(onProgress ? { onProgress } : {}),
      });
    }

    const settings = scenarioSettings(scenario, env);
    const mode = scenario.mode ?? "quote";
    const controller = new AbortController();
    const result = await promiseWithDeadline(runSweepPipeline({
      mode,
      allowDemoAccount: false,
      includeRaw: false,
      waitForMfa: false,
      settings,
      nowUnixSeconds,
      scanner,
      agentWallet: quoteOnlyPipelineWallet(agentWallet, quoteTrace),
      tokenRegistry,
      env,
      abortSignal: controller.signal,
    }), deadlineMs, () => controller.abort());
    if (result === liveReadonlyDeadlineExceeded) {
      return timeoutScenarioResult(scenario, tokenRegistryHash);
    }

    if (result.execute) {
      throw new SweepDustError("Live readonly matrix unexpectedly entered execute mode", "INVARIANT_FAILED");
    }

    const tokenSymbols = result.balances.map((balance) => balance.symbol).sort();
    addPrivateCurationCandidates(privateCurationCandidates, scenario.id, result.balances, result.preview.skipped);
    const executableStepCount = result.preview.steps.length;
    const dustExecutableStepCount = result.preview.steps.filter((step) =>
      step.type === "swap" || step.type === "bridge"
    ).length;
    const gasTopUpStepCount = result.preview.steps.filter((step) =>
      step.type === "gas_top_up"
    ).length;
    const nativeBridgeStepCount = result.preview.steps.filter((step) =>
      step.type === "native_bridge"
    ).length;
    const rawBalanceUnavailableCounts = rawBalanceUnavailableReasonCounts(result.preview.skipped);
    const rawBalanceUnavailableActions = rawBalanceUnavailableNextActions(rawBalanceUnavailableCounts);
    const sweepMode = explicitScenarioSettingsSweepMode(settings);
    const quoteUnavailableActions = quoteUnavailableNextActions(
      skippedDiagnosticCounts(result.preview.skipped),
      sweepMode,
    );
    const blockedGroups = blockedGroupsFromSkipped(result.preview.skipped, sweepMode);
    const blockedDiagnosticDetails = new Map<string, Map<string, number>>();
    addBlockedDiagnosticDetails(blockedDiagnosticDetails, result.preview.skipped);
    reconcileSafeQuoteTraceWithSkipped(quoteTrace, result.preview.skipped, settings);
    const gasPaymentSummary = summarizePreviewGasPayment(result.preview.steps);

    return {
      id: scenario.id,
      status: "pass",
      summary: {
        mode: result.mode,
        execute: result.execute,
        supportedChainCount: scenario.sourceChainIds.length,
        sourceChainIds: scenario.sourceChainIds,

        ...destinationSummaryFields(scenario, settings),

        tokenSymbols,
        balanceCount: result.balances.length,
        executableStepCount,
        dustExecutableStepCount,
        gasTopUpStepCount,
        nativeBridgeStepCount,
        ...gasPaymentSummary,
        estimatedFeesUsd: result.preview.totals.estimatedFeesUsd,
        maxEstimatedFeePerOperationUsd: maxEstimatedStepFeeUsd(result.preview.steps),
        maxFeePerOperationUsd: settings.maxGasAndFeesUsd,
        slippagePercent: settings.slippagePercent,
        maxSlippagePercent: settings.maxSlippagePercent,
        skippedCount: result.preview.skipped.length,
        skippedCodeCounts: skippedCodeCounts(result.preview.skipped),
        skippedReasonCounts: skippedReasonCounts(result.preview.skipped),
        skippedDiagnosticCounts: skippedDiagnosticCounts(result.preview.skipped),
        skippedSymbolCodeCounts: skippedSymbolCodeCounts(result.preview.skipped),
        skippedSymbolDiagnosticCounts: skippedSymbolDiagnosticCounts(result.preview.skipped),
        skippedSymbolReasonCounts: skippedSymbolReasonCounts(result.preview.skipped),
        skippedChainDiagnosticCounts: skippedChainDiagnosticCounts(result.preview.skipped),
        skippedChainReasonCounts: skippedChainReasonCounts(result.preview.skipped),
        ...(hasCounts(rawBalanceUnavailableCounts) ? {
          rawBalanceUnavailableReasonCounts: rawBalanceUnavailableCounts,
          rawBalanceUnavailableNextActions: rawBalanceUnavailableActions,
        } : {}),
        ...(hasCounts(quoteUnavailableActions) ? { quoteUnavailableNextActions: quoteUnavailableActions } : {}),
        ...blockedDiagnosticDetailsSummaryField(blockedDiagnosticDetails),
        ...sourceNativeFallbackDiagnosticsSummary(result.plan.sourceNativeFallbackDiagnostics),
        ...safeQuoteTraceSummary(quoteTrace),
        ...(blockedGroups.length > 0 ? { blockedGroups } : {}),
        reviewCandidates: reviewCandidateSummary(result.preview.skipped),
        previewHash: previewHash(result.preview),
        tokenRegistryHash,
      },
    };
  } catch (error) {
    return {
      id: scenario.id,
      status: "fail",
      summary: {
        code: error instanceof SweepDustError ? error.code : "UNEXPECTED_ERROR",
        message: error instanceof Error ? safeFailureMessage(error.message) : "Unknown live readonly matrix failure",
      },
    };
  }
}

async function runSplitQuoteScenario({
  scenario,
  env,
  nowUnixSeconds,
  deadlineMs,
  concurrency,
  agentWallet,
  scanner,
  tokenRegistry,
  tokenRegistryHash,
  privateCurationCandidates,
  quoteTrace,
  onProgress,
}: {
  scenario: MatrixScenario;
  env: NodeJS.ProcessEnv;
  nowUnixSeconds: number;
  deadlineMs: number | undefined;
  concurrency: number | undefined;
  agentWallet: LiveReadonlyAgentWallet;
  scanner: BalanceScanner;
  tokenRegistry: TokenMetadata[];
  tokenRegistryHash: string;
  privateCurationCandidates: PrivateReviewCandidateAccumulator;
  quoteTrace: SafeQuoteTraceCollector;
  onProgress?: (event: LiveReadonlyProgress) => void;
}): Promise<LiveReadonlyMatrixScenarioResult> {
  const successfulChainIds: number[] = [];
  const failedChainIds: number[] = [];
  const tokenSymbols = new Set<string>();
  const skippedCounts = new Map<string, number>();
  const skippedReasons = new Map<string, number>();
  const skippedDiagnostics = new Map<string, number>();
  const skippedSymbolCounts = new Map<string, Map<string, number>>();
  const skippedSymbolDiagnostics = new Map<string, Map<string, number>>();
  const skippedSymbolReasons = new Map<string, Map<string, number>>();
  const skippedChainDiagnostics = new Map<string, Map<string, number>>();
  const skippedChainReasons = new Map<string, Map<string, number>>();
  const blockedDiagnosticDetails = new Map<string, Map<string, number>>();
  const rawBalanceUnavailableReasons = new Map<string, number>();
  const blockedGroups = createBlockedGroupAccumulator();
  const reviewCandidates = createReviewCandidateAccumulator();
  const sourceNativeFallbackRejections = new Map<string, number>();
  const gasPaymentModeCounts = new Map<string, number>();
  const feeUsdCoverageCounts = new Map<string, number>();
  let firstFailure: unknown;
  let balanceCount = 0;
  let skippedCount = 0;
  let executableStepCount = 0;
  let dustExecutableStepCount = 0;
  let gasTopUpStepCount = 0;
  let nativeBridgeStepCount = 0;
  let gasSponsoredStepCount = 0;
  let gasPaymentUnavailableStepCount = 0;
  let sourceNativeFallbackAttemptedGroupCount = 0;
  let sourceNativeFallbackAcceptedGroupCount = 0;
  let estimatedFeesUsd = "0";
  let maxEstimatedFeePerOperationUsd = "0";
  let timedOut = false;
  const previewHashesByChain = new Map<number, string>();
  const maxConcurrency = boundedCustomRouteConcurrency(concurrency);
  const settings = scenarioSettings(scenario, env);
  const prefetchesNativeInventory = true;
  const prefetchedInventory = (concurrency ?? 1) > 1
    ? await prefetchSplitQuoteInventory({
      agentWallet,
      scanner,
      sourceChainIds: scenario.sourceChainIds,
      maxDustUsdPerToken: settings.maxDustUsdPerToken,
      deadlineMs,
      concurrency,
      includeNativeInventory: prefetchesNativeInventory,
    })
    : { scanner, concurrency: 1 };
  let nextChainIndex = 0;

  async function quoteNextChain(): Promise<void> {
    const chainIndex = nextChainIndex;
    nextChainIndex += 1;
    if (chainIndex >= scenario.sourceChainIds.length) {
      return;
    }
    if (deadlineExceeded(deadlineMs)) {
      timedOut = true;
      return;
    }
    const chainId = scenario.sourceChainIds[chainIndex];
    if (chainId === undefined) {
      return;
    }
    try {
      const chainScenario: MatrixScenario = {
        ...scenario,
        sourceChainIds: [chainId],
      };
      const chainSettings = scenarioSettings(chainScenario, env);
      const controller = new AbortController();
      const result = await promiseWithDeadline(runSweepPipeline({
        mode: "quote",
        allowDemoAccount: false,
        includeRaw: false,
        waitForMfa: false,
        settings: chainSettings,
        nowUnixSeconds,
        scanner: prefetchedInventory.scanner,
        agentWallet: quoteOnlyPipelineWallet(agentWallet, quoteTrace),
        tokenRegistry,
        env,
        abortSignal: controller.signal,
      }), deadlineMs, () => controller.abort());
      if (result === liveReadonlyDeadlineExceeded) {
        timedOut = true;
        return;
      }
      if (result.execute) {
        throw new SweepDustError("Live readonly matrix unexpectedly entered execute mode", "INVARIANT_FAILED");
      }
      successfulChainIds.push(chainId);
      reconcileSafeQuoteTraceWithSkipped(quoteTrace, result.preview.skipped, chainSettings);
      previewHashesByChain.set(chainId, previewHash(result.preview));
      balanceCount += result.balances.length;
      skippedCount += result.preview.skipped.length;
      executableStepCount += result.preview.steps.length;
      dustExecutableStepCount += result.preview.steps.filter((step) =>
        step.type === "swap" || step.type === "bridge"
      ).length;
      gasTopUpStepCount += result.preview.steps.filter((step) =>
        step.type === "gas_top_up"
      ).length;
      nativeBridgeStepCount += result.preview.steps.filter((step) =>
        step.type === "native_bridge"
      ).length;
      const chainGasPaymentSummary = summarizePreviewGasPayment(result.preview.steps);
      addGenericCounts(gasPaymentModeCounts, chainGasPaymentSummary.gasPaymentModeCounts);
      addGenericCounts(feeUsdCoverageCounts, chainGasPaymentSummary.feeUsdCoverageCounts);
      gasSponsoredStepCount += chainGasPaymentSummary.gasSponsoredStepCount;
      gasPaymentUnavailableStepCount += chainGasPaymentSummary.gasPaymentUnavailableStepCount;
      estimatedFeesUsd = addDecimalStrings(estimatedFeesUsd, result.preview.totals.estimatedFeesUsd);
      const chainMaxEstimatedFeeUsd = maxEstimatedStepFeeUsd(result.preview.steps);
      if (compareDecimalStrings(chainMaxEstimatedFeeUsd, maxEstimatedFeePerOperationUsd) > 0) {
        maxEstimatedFeePerOperationUsd = chainMaxEstimatedFeeUsd;
      }
      addPrivateCurationCandidates(privateCurationCandidates, scenario.id, result.balances, result.preview.skipped);
      addSkippedCodeCounts(skippedCounts, result.preview.skipped);
      addGenericCounts(skippedReasons, skippedReasonCounts(result.preview.skipped));
      addGenericCounts(skippedDiagnostics, skippedDiagnosticCounts(result.preview.skipped));
      addSkippedSymbolCodeCounts(skippedSymbolCounts, result.preview.skipped);
      addSkippedSymbolDiagnosticCounts(skippedSymbolDiagnostics, result.preview.skipped);
      addSkippedSymbolReasonCounts(skippedSymbolReasons, result.preview.skipped);
      addSkippedChainDiagnosticCounts(skippedChainDiagnostics, result.preview.skipped);
      addSkippedChainReasonCounts(skippedChainReasons, result.preview.skipped);
      addRawBalanceUnavailableReasonCounts(rawBalanceUnavailableReasons, result.preview.skipped);
      addBlockedDiagnosticDetails(blockedDiagnosticDetails, result.preview.skipped);
      addBlockedGroups(blockedGroups, result.preview.skipped);
      addReviewCandidates(reviewCandidates, result.preview.skipped);
      if (result.plan.sourceNativeFallbackDiagnostics) {
        sourceNativeFallbackAttemptedGroupCount += result.plan.sourceNativeFallbackDiagnostics.attemptedGroupCount;
        sourceNativeFallbackAcceptedGroupCount += result.plan.sourceNativeFallbackDiagnostics.acceptedGroupCount;
        addGenericCounts(sourceNativeFallbackRejections, result.plan.sourceNativeFallbackDiagnostics.rejectionCodeCounts);
      }
      for (const balance of result.balances) {
        tokenSymbols.add(balance.symbol);
      }
    } catch (error) {
      firstFailure ??= error;
      failedChainIds.push(chainId);
    }

    notifyLiveReadonlyProgress(onProgress, successfulChainIds.length + failedChainIds.length, scenario.sourceChainIds.length);
    await quoteNextChain();
  }

  await Promise.all(
    Array.from({ length: Math.min(maxConcurrency, scenario.sourceChainIds.length) }, () => quoteNextChain()),
  );

  const sourceOrder = new Map(scenario.sourceChainIds.map((chainId, index) => [chainId, index]));
  successfulChainIds.sort((left, right) => (sourceOrder.get(left) ?? 0) - (sourceOrder.get(right) ?? 0));
  failedChainIds.sort((left, right) => (sourceOrder.get(left) ?? 0) - (sourceOrder.get(right) ?? 0));
  const fatalDiscoveryFailure = isFatalLiveScanFailure(firstFailure);
  const status: LiveReadonlyStatus =
    timedOut ? "partial" :
    fatalDiscoveryFailure ? "fail" :
    failedChainIds.length === 0 ? "pass" : successfulChainIds.length > 0 ? "partial" : "fail";
  const rawBalanceUnavailableCounts = sortedCountsFromMap(rawBalanceUnavailableReasons);
  const rawBalanceUnavailableActions = rawBalanceUnavailableNextActions(rawBalanceUnavailableCounts);
  const quoteUnavailableActions = quoteUnavailableNextActions(
    sortedCountsFromMap(skippedDiagnostics),
    explicitScenarioSettingsSweepMode(settings),
  );
  const summary: Record<string, unknown> = {
    mode: "quote",
    execute: false,
    supportedChainCount: scenario.sourceChainIds.length,
    sourceChainIds: scenario.sourceChainIds,

    ...destinationSummaryFields(scenario, settings),

    tokenSymbols: [...tokenSymbols].sort(),
    balanceCount,
    executableStepCount,
    dustExecutableStepCount,
    gasTopUpStepCount,
    nativeBridgeStepCount,
    gasPaymentModeCounts: sortedCountsFromMap(gasPaymentModeCounts),
    feeUsdCoverageCounts: sortedCountsFromMap(feeUsdCoverageCounts),
    gasSponsoredStepCount,
    gasPaymentUnavailableStepCount,
    estimatedFeesUsd,
    maxEstimatedFeePerOperationUsd,
    maxFeePerOperationUsd: settings.maxGasAndFeesUsd,
    slippagePercent: settings.slippagePercent,
    maxSlippagePercent: settings.maxSlippagePercent,
    skippedCount,
    skippedCodeCounts: Object.fromEntries([...skippedCounts.entries()].sort(([left], [right]) => left.localeCompare(right))),
    skippedReasonCounts: Object.fromEntries([...skippedReasons.entries()].sort(([left], [right]) => left.localeCompare(right))),
    skippedDiagnosticCounts: Object.fromEntries([...skippedDiagnostics.entries()].sort(([left], [right]) => left.localeCompare(right))),
    skippedSymbolCodeCounts: skippedSymbolCodeCountsFromMap(skippedSymbolCounts),
    skippedSymbolDiagnosticCounts: skippedSymbolCodeCountsFromMap(skippedSymbolDiagnostics),
    skippedSymbolReasonCounts: skippedSymbolCodeCountsFromMap(skippedSymbolReasons),
    skippedChainDiagnosticCounts: skippedSymbolCodeCountsFromMap(skippedChainDiagnostics),
    skippedChainReasonCounts: skippedSymbolCodeCountsFromMap(skippedChainReasons),
    ...(hasCounts(rawBalanceUnavailableCounts) ? {
      rawBalanceUnavailableReasonCounts: rawBalanceUnavailableCounts,
      rawBalanceUnavailableNextActions: rawBalanceUnavailableActions,
    } : {}),
    ...(hasCounts(quoteUnavailableActions) ? { quoteUnavailableNextActions: quoteUnavailableActions } : {}),
    ...blockedDiagnosticDetailsSummaryField(blockedDiagnosticDetails),
    ...sourceNativeFallbackDiagnosticsSummaryFromCounts({
      attemptedGroupCount: sourceNativeFallbackAttemptedGroupCount,
      acceptedGroupCount: sourceNativeFallbackAcceptedGroupCount,
      rejectionCodeCounts: sortedCountsFromMap(sourceNativeFallbackRejections),
    }),
    ...safeQuoteTraceSummary(quoteTrace),
    ...blockedGroupsSummaryField(blockedGroups, explicitScenarioSettingsSweepMode(settings)),
    reviewCandidates: reviewCandidateSummaryFromAccumulator(reviewCandidates),
    successfulChainCount: successfulChainIds.length,
    failedChainCount: failedChainIds.length,
    failedChainIds,
    inventoryScanConcurrency: prefetchedInventory.concurrency,
    scanConcurrency: maxConcurrency,
    previewHash: aggregatePreviewHashes(previewHashesByChain),
    previewHashesByChain: hashMapBySourceOrder(previewHashesByChain, sourceOrder),
    tokenRegistryHash,
  };

  if (timedOut) {
    summary.timedOut = true;
    summary.reason = "live_readonly_deadline_exceeded";
    summary.remainingChainCount = scenario.sourceChainIds.length - successfulChainIds.length - failedChainIds.length;
  }

  if (status === "fail") {
    summary.code = firstFailure instanceof SweepDustError ? firstFailure.code : "UNEXPECTED_ERROR";
    summary.message = firstFailure instanceof Error
      ? safeFailureMessage(firstFailure.message)
      : "Unknown live readonly matrix failure";
  }

  return {
    id: scenario.id,
    status,
    summary,
  };
}

async function prefetchSplitQuoteInventory({
  agentWallet,
  scanner,
  sourceChainIds,
  maxDustUsdPerToken,
  deadlineMs,
  concurrency,
  includeNativeInventory,
}: {
  agentWallet: LiveReadonlyAgentWallet;
  scanner: BalanceScanner;
  sourceChainIds: number[];
  maxDustUsdPerToken: string;
  deadlineMs: number | undefined;
  concurrency: number | undefined;
  includeNativeInventory: boolean;
}): Promise<{ scanner: BalanceScanner; concurrency: number }> {
  const account = await agentWallet.walletAddress();
  const bulkPrefetch = await prefetchBulkSplitQuoteInventory({
    scanner,
    account,
    sourceChainIds,
    maxDustUsdPerToken,
    deadlineMs,
    includeNativeInventory,
  });
  if (bulkPrefetch) {
    return bulkPrefetch;
  }
  const balancesByChain = new Map<number, DustBalance[]>();
  const nativeBalancesByChain = new Map<number, NativeBalance[]>();
  const failuresByChain = new Map<number, Error>();
  const maxConcurrency = Math.min(Math.max(1, concurrency ?? 1), sourceChainIds.length);
  let nextChainIndex = 0;

  async function scanNextChain(): Promise<void> {
    const chainIndex = nextChainIndex;
    nextChainIndex += 1;
    const chainId = sourceChainIds[chainIndex];
    if (chainId === undefined) {
      return;
    }
    try {
      const controller = new AbortController();
      const result = await promiseWithDeadline(
        prefetchSplitQuoteInventoryChain(
          scanner,
          account,
          chainId,
          maxDustUsdPerToken,
          { signal: controller.signal },
          includeNativeInventory,
        ),
        deadlineMs,
        () => controller.abort(),
      );
      if (result === liveReadonlyDeadlineExceeded) {
        failuresByChain.set(chainId, new SweepDustError(
          "Live readonly inventory scan reached its deadline.",
          "INVARIANT_FAILED",
        ));
      } else {
        balancesByChain.set(chainId, result.balances.filter((balance) => balance.chainId === chainId));
        nativeBalancesByChain.set(
          chainId,
          (result.nativeBalances ?? []).filter((balance) => balance.chainId === chainId),
        );
      }
    } catch (error) {
      failuresByChain.set(
        chainId,
        error instanceof Error ? error : new Error("Live readonly inventory scan failed"),
      );
    }
    await scanNextChain();
  }

  await Promise.all(Array.from({ length: maxConcurrency }, () => scanNextChain()));

  const cachedScanner: BalanceScanner = {
    scan: async (_requestedAccount, chainIds) => {
      const balances: DustBalance[] = [];
      for (const chainId of chainIds) {
        const failure = failuresByChain.get(chainId);
        if (failure) {
          throw failure;
        }
        balances.push(...(balancesByChain.get(chainId) ?? []));
      }
      return balances;
    },
    ...(includeNativeInventory ? { scanInventory: async (_requestedAccount, chainIds, nativeChainIds) => {
      const balances: DustBalance[] = [];
      const nativeBalances: NativeBalance[] = [];
      for (const chainId of chainIds) {
        const failure = failuresByChain.get(chainId);
        if (failure) {
          throw failure;
        }
        balances.push(...(balancesByChain.get(chainId) ?? []));
      }
      for (const chainId of nativeChainIds) {
        const failure = failuresByChain.get(chainId);
        if (failure) {
          throw failure;
        }
        nativeBalances.push(...(nativeBalancesByChain.get(chainId) ?? []));
      }
      return {
        balances,
        nativeBalances,
      };
    } } : {}),
    ...(scanner.scanNativeBalances
      ? includeNativeInventory ? {
        scanNativeBalances: async (_requestedAccount: HexAddress, chainIds: number[]) => {
          const nativeBalances: NativeBalance[] = [];
          for (const chainId of chainIds) {
            const failure = failuresByChain.get(chainId);
            if (failure) {
              throw failure;
            }
            nativeBalances.push(...(nativeBalancesByChain.get(chainId) ?? []));
          }
          return nativeBalances;
        },
      } : { scanNativeBalances: scanner.scanNativeBalances.bind(scanner) }
      : {}),
    ...(scanner.inventoryStats
      ? { inventoryStats: scanner.inventoryStats.bind(scanner) }
      : {}),
  };

  return { scanner: cachedScanner, concurrency: maxConcurrency };
}

async function prefetchBulkSplitQuoteInventory({
  scanner,
  account,
  sourceChainIds,
  maxDustUsdPerToken,
  deadlineMs,
  includeNativeInventory,
}: {
  scanner: BalanceScanner;
  account: HexAddress;
  sourceChainIds: number[];
  maxDustUsdPerToken: string;
  deadlineMs: number | undefined;
  includeNativeInventory: boolean;
}): Promise<{ scanner: BalanceScanner; concurrency: number } | undefined> {
  if (!scanner.scanInventory) {
    return undefined;
  }
  try {
    const controller = new AbortController();
    const snapshot = await promiseWithDeadline(
      scanner.scanInventory(
        account,
        sourceChainIds,
        includeNativeInventory ? sourceChainIds : [],
        maxDustUsdPerToken,
        { signal: controller.signal },
      ),
      deadlineMs,
      () => controller.abort(),
    );
    if (snapshot === liveReadonlyDeadlineExceeded) {
      return undefined;
    }
    const balancesByChain = new Map<number, DustBalance[]>(
      sourceChainIds.map((chainId) => [
        chainId,
        snapshot.balances.filter((balance) => balance.chainId === chainId),
      ]),
    );
    const nativeBalancesByChain = new Map<number, NativeBalance[]>(
      sourceChainIds.map((chainId) => [
        chainId,
        (snapshot.nativeBalances ?? []).filter((balance) => balance.chainId === chainId),
      ]),
    );
    const cachedScanner: BalanceScanner = {
      scan: async (_requestedAccount, chainIds) => chainIds.flatMap((chainId) => balancesByChain.get(chainId) ?? []),
      scanInventory: async (_requestedAccount, chainIds, nativeChainIds) => ({
        balances: chainIds.flatMap((chainId) => balancesByChain.get(chainId) ?? []),
        nativeBalances: nativeChainIds.flatMap((chainId) => nativeBalancesByChain.get(chainId) ?? []),
      }),
      scanNativeBalances: async (_requestedAccount, chainIds) =>
        chainIds.flatMap((chainId) => nativeBalancesByChain.get(chainId) ?? []),
      ...(scanner.inventoryStats ? { inventoryStats: scanner.inventoryStats.bind(scanner) } : {}),
    };
    return { scanner: cachedScanner, concurrency: 1 };
  } catch {
    return undefined;
  }
}

async function prefetchSplitQuoteInventoryChain(
  scanner: BalanceScanner,
  account: HexAddress,
  chainId: number,
  maxDustUsdPerToken: string,
  options: { signal: AbortSignal },
  includeNativeInventory: boolean,
): Promise<BalanceInventorySnapshot> {
  if (includeNativeInventory && scanner.scanInventory) {
    return scanner.scanInventory(account, [chainId], [chainId], maxDustUsdPerToken, options);
  }
  const balances = await scanner.scan(account, [chainId], maxDustUsdPerToken, options);
  if (!includeNativeInventory || !scanner.scanNativeBalances) {
    return { balances };
  }
  try {
    return {
      balances,
      nativeBalances: await scanner.scanNativeBalances(account, [chainId], options),
    };
  } catch {
    return { balances };
  }
}

async function prefetchLiveScanInventory({
  scanner,
  account,
  sourceChainIds,
  maxDustUsdPerToken,
  deadlineMs,
}: {
  scanner: BalanceScanner;
  account: HexAddress;
  sourceChainIds: number[];
  maxDustUsdPerToken: string;
  deadlineMs: number | undefined;
}): Promise<{
  scanner: BalanceScanner;
  mode: "multi-chain" | "per-chain-fallback";
}> {
  try {
    const controller = new AbortController();
    const balances = await promiseWithDeadline(
      scanner.scan(account, sourceChainIds, maxDustUsdPerToken, {
        signal: controller.signal,
        rawBalanceResolution: "deferred",
      }),
      deadlineMs,
      () => controller.abort(),
    );
    if (balances === liveReadonlyDeadlineExceeded) {
      return { scanner, mode: "per-chain-fallback" };
    }

    const coverage = scanner.scanCoverage?.();
    const failedChainIds = new Set(coverage?.failedChainIds ?? []);
    const balancesByChain = new Map<number, DustBalance[]>(
      sourceChainIds.map((chainId) => [
        chainId,
        balances.filter((balance) => balance.chainId === chainId),
      ]),
    );
    const cachedScanner: BalanceScanner = {
      scan: async (_requestedAccount, chainIds) => {
        const selected: DustBalance[] = [];
        for (const chainId of chainIds) {
          if (failedChainIds.has(chainId)) {
            throw new SweepDustError(
              "Multi-chain read-only inventory did not cover the requested chain.",
              "AGENT_WALLET_COMMAND_FAILED",
            );
          }
          selected.push(...(balancesByChain.get(chainId) ?? []));
        }
        return selected;
      },
      ...(scanner.scanNativeBalances
        ? { scanNativeBalances: scanner.scanNativeBalances.bind(scanner) }
        : {}),
      ...(scanner.inventoryStats
        ? { inventoryStats: scanner.inventoryStats.bind(scanner) }
        : {}),
    };
    return { scanner: cachedScanner, mode: "multi-chain" };
  } catch {
    return { scanner, mode: "per-chain-fallback" };
  }
}

async function runSplitLiveScanScenario({
  scenario,
  env,
  nowUnixSeconds,
  deadlineMs,
  concurrency,
  agentWallet,
  scanner,
  tokenRegistry,
  tokenRegistryHash,
  privateCurationCandidates,
  onProgress,
}: {
  scenario: MatrixScenario;
  env: NodeJS.ProcessEnv;
  nowUnixSeconds: number;
  deadlineMs: number | undefined;
  concurrency: number | undefined;
  agentWallet: LiveReadonlyAgentWallet;
  scanner: BalanceScanner;
  tokenRegistry: TokenMetadata[];
  tokenRegistryHash: string;
  privateCurationCandidates: PrivateReviewCandidateAccumulator;
  onProgress?: (event: LiveReadonlyProgress) => void;
}): Promise<LiveReadonlyMatrixScenarioResult> {
  const successfulChainIds: number[] = [];
  const failedChainIds: number[] = [];
  const tokenSymbols = new Set<string>();
  const nativeSymbols = new Set<string>();
  const nativeBalanceChainIds = new Set<number>();
  const nativeFailedChainIds: number[] = [];
  const skippedCounts = new Map<string, number>();
  const skippedReasons = new Map<string, number>();
  const skippedDiagnostics = new Map<string, number>();
  const skippedSymbolCounts = new Map<string, Map<string, number>>();
  const skippedSymbolDiagnostics = new Map<string, Map<string, number>>();
  const skippedSymbolReasons = new Map<string, Map<string, number>>();
  const skippedChainDiagnostics = new Map<string, Map<string, number>>();
  const skippedChainReasons = new Map<string, Map<string, number>>();
  const blockedDiagnosticDetails = new Map<string, Map<string, number>>();
  const rawBalanceUnavailableReasons = new Map<string, number>();
  const blockedGroups = createBlockedGroupAccumulator();
  const reviewCandidates = createReviewCandidateAccumulator();
  let firstFailure: unknown;
  let balanceCount = 0;
  let nativeBalanceCount = 0;
  let skippedCount = 0;
  let timedOut = false;
  const maxConcurrency = boundedAllSupportedScanConcurrency(concurrency);
  let nextChainIndex = 0;
  const settings = scenarioSettings(scenario, env);
  const scanAccount = (await agentWallet.walletAddress()).toLowerCase() as HexAddress;
  const prefetchedInventory = await prefetchLiveScanInventory({
    scanner,
    account: scanAccount,
    sourceChainIds: scenario.sourceChainIds,
    maxDustUsdPerToken: settings.maxDustUsdPerToken,
    deadlineMs,
  });
  const inventoryScanner = prefetchedInventory.scanner;
  const nativeDiscoveryChainIds: number[] = [];

  async function scanNextChain(): Promise<void> {
    const chainIndex = nextChainIndex;
    nextChainIndex += 1;
    if (chainIndex >= scenario.sourceChainIds.length) {
      return;
    }
    if (deadlineExceeded(deadlineMs)) {
      timedOut = true;
      return;
    }
    const chainId = scenario.sourceChainIds[chainIndex];
    if (chainId === undefined) {
      return;
    }
    try {
      const chainScenario: MatrixScenario = {
        ...scenario,
        sourceChainIds: [chainId],
      };
      const chainSettings = scenarioSettings(chainScenario, env);
      const controller = new AbortController();
      const result = await promiseWithDeadline(runSweepPipeline({
        mode: "live-scan",
        allowDemoAccount: false,
        includeRaw: false,
        waitForMfa: false,
        settings: chainSettings,
        nowUnixSeconds,
        scanner: inventoryScanner,
        agentWallet: quoteOnlyPipelineWallet(agentWallet),
        tokenRegistry,
        env,
        abortSignal: controller.signal,
      }), deadlineMs, () => controller.abort());
      if (result === liveReadonlyDeadlineExceeded) {
        timedOut = true;
        return;
      }
      if (result.execute) {
        throw new SweepDustError("Live readonly matrix unexpectedly entered execute mode", "INVARIANT_FAILED");
      }
      successfulChainIds.push(chainId);
      balanceCount += result.balances.length;
      if (inventoryScanner.scanNativeBalances && EXTERNAL_NATIVE_DISCOVERY_CHAIN_IDS.has(chainId)) {
        nativeDiscoveryChainIds.push(chainId);
      }
      skippedCount += result.preview.skipped.length;
      const summarySkipped = liveScanSummarySkipped(result.preview.skipped);
      addPrivateCurationCandidates(privateCurationCandidates, scenario.id, result.balances, result.preview.skipped);
      addSkippedCodeCounts(skippedCounts, result.preview.skipped);
      addGenericCounts(skippedReasons, skippedReasonCounts(summarySkipped));
      addGenericCounts(skippedDiagnostics, skippedDiagnosticCounts(summarySkipped));
      addSkippedSymbolCodeCounts(skippedSymbolCounts, result.preview.skipped);
      addSkippedSymbolDiagnosticCounts(skippedSymbolDiagnostics, summarySkipped);
      addSkippedSymbolReasonCounts(skippedSymbolReasons, summarySkipped);
      addSkippedChainDiagnosticCounts(skippedChainDiagnostics, summarySkipped);
      addSkippedChainReasonCounts(skippedChainReasons, summarySkipped);
      addRawBalanceUnavailableReasonCounts(rawBalanceUnavailableReasons, summarySkipped);
      addBlockedDiagnosticDetails(blockedDiagnosticDetails, summarySkipped);
      addBlockedGroups(blockedGroups, summarySkipped);
      addReviewCandidates(reviewCandidates, summarySkipped);
      for (const balance of result.balances) {
        tokenSymbols.add(balance.symbol);
      }
    } catch (error) {
      firstFailure ??= error;
      failedChainIds.push(chainId);
    }

    notifyLiveReadonlyProgress(onProgress, successfulChainIds.length + failedChainIds.length, scenario.sourceChainIds.length);
    await scanNextChain();
  }

  await Promise.all(
    Array.from({ length: Math.min(maxConcurrency, scenario.sourceChainIds.length) }, () => scanNextChain()),
  );

  // Agent Wallet ERC-20 inventory drives the primary Preview. Supplementary native
  // RPC reads run only after it closes, so a slow fallback cannot hide later chains.
  await Promise.all(nativeDiscoveryChainIds.map(async (chainId) => {
    if (deadlineExceeded(deadlineMs)) {
      nativeFailedChainIds.push(chainId);
      return;
    }
    try {
      const controller = new AbortController();
      const nativeBalances = await promiseWithDeadline(
        inventoryScanner.scanNativeBalances!(scanAccount!, [chainId], { signal: controller.signal }),
        deadlineMs,
        () => controller.abort(),
      );
      if (nativeBalances === liveReadonlyDeadlineExceeded) {
        nativeFailedChainIds.push(chainId);
        return;
      }
      nativeBalanceCount += nativeBalances.length;
      for (const balance of nativeBalances) {
        nativeSymbols.add(balance.symbol);
        nativeBalanceChainIds.add(balance.chainId);
      }
    } catch {
      nativeFailedChainIds.push(chainId);
    }
  }));

  const sourceOrder = new Map(scenario.sourceChainIds.map((chainId, index) => [chainId, index]));
  successfulChainIds.sort((left, right) => (sourceOrder.get(left) ?? 0) - (sourceOrder.get(right) ?? 0));
  failedChainIds.sort((left, right) => (sourceOrder.get(left) ?? 0) - (sourceOrder.get(right) ?? 0));

  const fatalDiscoveryFailure = isFatalLiveScanFailure(firstFailure);
  const status: LiveReadonlyStatus =
    timedOut ? "partial" :
    fatalDiscoveryFailure ? "fail" :
    failedChainIds.length === 0 ? "pass" : successfulChainIds.length > 0 ? "partial" : "fail";

  const rawBalanceUnavailableCounts = sortedCountsFromMap(rawBalanceUnavailableReasons);
  const rawBalanceUnavailableActions = rawBalanceUnavailableNextActions(rawBalanceUnavailableCounts);
  const quoteUnavailableActions = quoteUnavailableNextActions(
    sortedCountsFromMap(skippedDiagnostics),
    explicitScenarioSettingsSweepMode(settings),
  );
  const summary: Record<string, unknown> = {
    mode: "live-scan",
    execute: false,
    quoteMode: "not_requested",
    inventoryPrefetchMode: prefetchedInventory.mode,
    supportedChainCount: scenario.sourceChainIds.length,
    sourceChainIds: scenario.sourceChainIds,

    ...destinationSummaryFields(scenario, settings),

    tokenSymbols: [...tokenSymbols].sort(),
    balanceCount,
    nativeSymbols: [...nativeSymbols].sort(),
    nativeBalanceCount,
    nativeBalanceChainIds: [...nativeBalanceChainIds].sort((left, right) => (sourceOrder.get(left) ?? 0) - (sourceOrder.get(right) ?? 0)),
    nativeFailedChainIds: nativeFailedChainIds.sort((left, right) => (sourceOrder.get(left) ?? 0) - (sourceOrder.get(right) ?? 0)),
    nativeScanConcurrency: Math.min(2, nativeDiscoveryChainIds.length),
    executableStepCount: 0,
    dustExecutableStepCount: 0,
    gasTopUpStepCount: 0,
    nativeBridgeStepCount: 0,
    skippedCount,
    skippedCodeCounts: Object.fromEntries([...skippedCounts.entries()].sort(([left], [right]) => left.localeCompare(right))),
    skippedReasonCounts: Object.fromEntries([...skippedReasons.entries()].sort(([left], [right]) => left.localeCompare(right))),
    skippedDiagnosticCounts: Object.fromEntries([...skippedDiagnostics.entries()].sort(([left], [right]) => left.localeCompare(right))),
    skippedSymbolCodeCounts: skippedSymbolCodeCountsFromMap(skippedSymbolCounts),
    skippedSymbolDiagnosticCounts: skippedSymbolCodeCountsFromMap(skippedSymbolDiagnostics),
    skippedSymbolReasonCounts: skippedSymbolCodeCountsFromMap(skippedSymbolReasons),
    skippedChainDiagnosticCounts: skippedSymbolCodeCountsFromMap(skippedChainDiagnostics),
    skippedChainReasonCounts: skippedSymbolCodeCountsFromMap(skippedChainReasons),
    ...(hasCounts(rawBalanceUnavailableCounts) ? {
      rawBalanceUnavailableReasonCounts: rawBalanceUnavailableCounts,
      rawBalanceUnavailableNextActions: rawBalanceUnavailableActions,
    } : {}),
    ...(hasCounts(quoteUnavailableActions) ? { quoteUnavailableNextActions: quoteUnavailableActions } : {}),
    ...blockedDiagnosticDetailsSummaryField(blockedDiagnosticDetails),
    ...blockedGroupsSummaryField(blockedGroups, explicitScenarioSettingsSweepMode(settings)),
    reviewCandidates: reviewCandidateSummaryFromAccumulator(reviewCandidates),
    successfulChainCount: successfulChainIds.length,
    failedChainCount: failedChainIds.length,
    failedChainIds,
    scanConcurrency: maxConcurrency,
    tokenRegistryHash,
  };

  if (timedOut) {
    summary.timedOut = true;
    summary.reason = "live_readonly_deadline_exceeded";
    summary.remainingChainCount = scenario.sourceChainIds.length - successfulChainIds.length - failedChainIds.length;
  }

  if (status === "fail") {
    summary.code = firstFailure instanceof SweepDustError ? firstFailure.code : "UNEXPECTED_ERROR";
    summary.message = firstFailure instanceof Error
      ? safeFailureMessage(firstFailure.message)
      : "Unknown live readonly matrix failure";
  }

  return {
    id: scenario.id,
    status,
    summary,
  };
}

function destinationSummaryFields(
  scenario: MatrixScenario,
  settings: SweepPipelineSettings,
): Record<string, unknown> {
  const sweepMode = explicitScenarioSettingsSweepMode(settings);
  if (scenario.destinationChainIds) {
    return { sweepMode, destinationChainIds: scenario.destinationChainIds };
  }
  if (sweepMode === "per-chain-native") {
    return { sweepMode: "per-chain-native" };
  }
  return {
    sweepMode: "single-destination",
    destinationChainId: scenario.destinationChainId,
    destinationSymbol: settings.destinationSymbol,
  };
}
const liveScanQuoteNotRequestedReason = "Quote not requested in inventory-only live scan";

function liveScanSummarySkipped<T extends Pick<SkipReason, "code" | "reason" | "diagnosticCode">>(skipped: T[]): T[] {
  return skipped.map((item) => {
    if (skippedDiagnosticCode(item) !== "no_quote_unavailable") {
      return item;
    }
    return {
      ...item,
      reason: liveScanQuoteNotRequestedReason,
      diagnosticCode: "quote_not_requested",
    };
  });
}
function skippedCodeCounts(skipped: Array<{ code: string }>): Record<string, number> {
  const counts = new Map<string, number>();
  addSkippedCodeCounts(counts, skipped);
  return Object.fromEntries([...counts.entries()].sort(([left], [right]) => left.localeCompare(right)));
}

function addSkippedCodeCounts(counts: Map<string, number>, skipped: Array<{ code: string }>): void {
  for (const item of skipped) {
    counts.set(item.code, (counts.get(item.code) ?? 0) + 1);
  }
}

function skippedReasonCounts(skipped: Array<{ reason: string }>): Record<string, number> {
  const counts = new Map<string, number>();
  for (const item of skipped) {
    const reason = safeSkippedReason(item.reason);
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  return Object.fromEntries([...counts.entries()].sort(([left], [right]) => left.localeCompare(right)));
}

function addGenericCounts(counts: Map<string, number>, addition: Record<string, number>): void {
  for (const [key, value] of Object.entries(addition)) {
    counts.set(key, (counts.get(key) ?? 0) + value);
  }
}

function hasCounts(counts: Record<string, number>): boolean {
  return Object.keys(counts).length > 0;
}

function aggregatePreviewHashes(input: Map<number, string>): string {
  return createHash("sha256")
    .update(JSON.stringify([...input.entries()].sort(([left], [right]) => left - right)))
    .digest("hex");
}

function hashMapBySourceOrder(input: Map<number, string>, sourceOrder: Map<number, number>): Record<string, string> {
  return Object.fromEntries([...input.entries()]
    .sort(([left], [right]) => (sourceOrder.get(left) ?? 0) - (sourceOrder.get(right) ?? 0))
    .map(([chainId, hash]) => [String(chainId), hash]));
}


function sortedCountsFromMap(counts: Map<string, number>): Record<string, number> {
  return Object.fromEntries([...counts.entries()].sort(([left], [right]) => left.localeCompare(right)));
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
  return sortedCountsFromMap(actions);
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

function rawBalanceUnavailableNextActions(reasonCounts: Record<string, number>): Record<string, number> {
  const actions = new Map<string, number>();
  for (const [reason, count] of Object.entries(reasonCounts)) {
    for (const action of rawBalanceUnavailableNextAction(reason)) {
      actions.set(action, (actions.get(action) ?? 0) + count);
    }
  }
  return sortedCountsFromMap(actions);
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

function rawBalanceUnavailableReasonCounts(
  skipped: Array<{ code: Parameters<typeof skippedDiagnosticCode>[0]["code"]; reason: string; diagnosticCode?: string }>,
): Record<string, number> {
  const counts = new Map<string, number>();
  addRawBalanceUnavailableReasonCounts(counts, skipped);
  return Object.fromEntries([...counts.entries()].sort(([left], [right]) => left.localeCompare(right)));
}

function addRawBalanceUnavailableReasonCounts(
  counts: Map<string, number>,
  skipped: Array<{ code: Parameters<typeof skippedDiagnosticCode>[0]["code"]; reason: string; diagnosticCode?: string }>,
): void {
  for (const item of skipped) {
    if (skippedDiagnosticCode(item) !== "balance_raw_unavailable") {
      continue;
    }
    const bucket = rawBalanceUnavailableReasonBucket(item.reason);
    counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
  }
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

function skippedSymbolCodeCounts(skipped: Array<{ code: string; symbol: string }>): Record<string, Record<string, number>> {
  const counts = new Map<string, Map<string, number>>();
  addSkippedSymbolCodeCounts(counts, skipped);
  return skippedSymbolCodeCountsFromMap(counts);
}

function addSkippedSymbolCodeCounts(
  counts: Map<string, Map<string, number>>,
  skipped: Array<{ code: string; symbol: string }>,
): void {
  for (const item of skipped) {
    const symbol = safeSummarySymbol(item.symbol);
    if (!symbol) {
      continue;
    }
    const symbolCounts = counts.get(symbol) ?? new Map<string, number>();
    symbolCounts.set(item.code, (symbolCounts.get(item.code) ?? 0) + 1);
    counts.set(symbol, symbolCounts);
  }
}

function skippedSymbolDiagnosticCounts(
  skipped: Array<{ code: Parameters<typeof skippedDiagnosticCode>[0]["code"]; reason: string; symbol: string }>,
): Record<string, Record<string, number>> {
  const counts = new Map<string, Map<string, number>>();
  addSkippedSymbolDiagnosticCounts(counts, skipped);
  return skippedSymbolCodeCountsFromMap(counts);
}

function addSkippedSymbolDiagnosticCounts(
  counts: Map<string, Map<string, number>>,
  skipped: Array<{ code: Parameters<typeof skippedDiagnosticCode>[0]["code"]; reason: string; symbol: string }>,
): void {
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
}

function skippedSymbolReasonCounts(
  skipped: Array<{ reason: string; symbol: string }>,
): Record<string, Record<string, number>> {
  const counts = new Map<string, Map<string, number>>();
  addSkippedSymbolReasonCounts(counts, skipped);
  return skippedSymbolCodeCountsFromMap(counts);
}

function addSkippedSymbolReasonCounts(
  counts: Map<string, Map<string, number>>,
  skipped: Array<{ reason: string; symbol: string }>,
): void {
  for (const item of skipped) {
    const symbol = safeSummarySymbol(item.symbol);
    if (!symbol) {
      continue;
    }
    const reason = safeSkippedReason(item.reason);
    const symbolCounts = counts.get(symbol) ?? new Map<string, number>();
    symbolCounts.set(reason, (symbolCounts.get(reason) ?? 0) + 1);
    counts.set(symbol, symbolCounts);
  }
}

function skippedChainDiagnosticCounts(
  skipped: Array<{ chainId: number; code: Parameters<typeof skippedDiagnosticCode>[0]["code"]; reason: string }>,
): Record<string, Record<string, number>> {
  const counts = new Map<string, Map<string, number>>();
  addSkippedChainDiagnosticCounts(counts, skipped);
  return skippedSymbolCodeCountsFromMap(counts);
}

function addSkippedChainDiagnosticCounts(
  counts: Map<string, Map<string, number>>,
  skipped: Array<{ chainId: number; code: Parameters<typeof skippedDiagnosticCode>[0]["code"]; reason: string; diagnosticCode?: string }>,
): void {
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
}

function skippedChainReasonCounts(
  skipped: Array<{ chainId: number; reason: string }>,
): Record<string, Record<string, number>> {
  const counts = new Map<string, Map<string, number>>();
  addSkippedChainReasonCounts(counts, skipped);
  return skippedSymbolCodeCountsFromMap(counts);
}

function addSkippedChainReasonCounts(
  counts: Map<string, Map<string, number>>,
  skipped: Array<{ chainId: number; reason: string }>,
): void {
  for (const item of skipped) {
    if (!Number.isSafeInteger(item.chainId) || item.chainId <= 0) {
      continue;
    }
    const chainId = String(item.chainId);
    const reason = safeSkippedReason(item.reason);
    const chainCounts = counts.get(chainId) ?? new Map<string, number>();
    chainCounts.set(reason, (chainCounts.get(reason) ?? 0) + 1);
    counts.set(chainId, chainCounts);
  }
}

interface BlockedGroupAccumulatorEntry {
  diagnosticCode: string;
  count: number;
  codes: Map<string, number>;
  symbols: Map<string, number>;
  chains: Map<string, number>;
}

type BlockedGroupAccumulator = Map<string, BlockedGroupAccumulatorEntry>;

type BlockedGroupSkippedRoute = Pick<SkipReason, "chainId" | "code" | "reason" | "symbol" | "diagnosticCode">;

function createBlockedGroupAccumulator(): BlockedGroupAccumulator {
  return new Map();
}

function blockedGroupsFromSkipped(skipped: BlockedGroupSkippedRoute[], sweepMode: SweepMode): Array<Record<string, unknown>> {
  const accumulator = createBlockedGroupAccumulator();
  addBlockedGroups(accumulator, skipped);
  return blockedGroupsFromAccumulator(accumulator, sweepMode);
}

function addBlockedGroups(accumulator: BlockedGroupAccumulator, skipped: BlockedGroupSkippedRoute[]): void {
  for (const item of skipped) {
    const diagnosticCode = skippedDiagnosticCode(item);
    const entry = accumulator.get(diagnosticCode) ?? {
      diagnosticCode,
      count: 0,
      codes: new Map<string, number>(),
      symbols: new Map<string, number>(),
      chains: new Map<string, number>(),
    };
    entry.count += 1;
    entry.codes.set(item.code, (entry.codes.get(item.code) ?? 0) + 1);
    const symbol = safeSummarySymbol(item.symbol);
    if (symbol) {
      entry.symbols.set(symbol, (entry.symbols.get(symbol) ?? 0) + 1);
    }
    if (Number.isSafeInteger(item.chainId) && item.chainId > 0) {
      const chainId = String(item.chainId);
      entry.chains.set(chainId, (entry.chains.get(chainId) ?? 0) + 1);
    }
    accumulator.set(diagnosticCode, entry);
  }
}

function blockedGroupsSummaryField(accumulator: BlockedGroupAccumulator, sweepMode: SweepMode): Record<string, unknown> {
  const blockedGroups = blockedGroupsFromAccumulator(accumulator, sweepMode);
  return blockedGroups.length > 0 ? { blockedGroups } : {};
}

function blockedGroupsFromAccumulator(accumulator: BlockedGroupAccumulator, sweepMode: SweepMode): Array<Record<string, unknown>> {
  return [...accumulator.values()]
    .sort((left, right) => left.diagnosticCode.localeCompare(right.diagnosticCode))
    .map((entry) => {
      const nextAction = blockedGroupNextAction(entry.diagnosticCode, sweepMode);
      return {
        diagnosticCode: entry.diagnosticCode,
        code: dominantCountKey(entry.codes),
        count: entry.count,
        symbolCounts: sortedStringCounts(entry.symbols),
        chainCounts: sortedNumericStringCounts(entry.chains),
        ...(nextAction ? { nextAction } : {}),
      };
    });
}

function dominantCountKey(counts: Map<string, number>): string {
  return [...counts.entries()]
    .sort(([leftKey, leftCount], [rightKey, rightCount]) => rightCount - leftCount || leftKey.localeCompare(rightKey))[0]?.[0] ?? "unknown";
}

function sortedStringCounts(counts: Map<string, number>): Record<string, number> {
  return Object.fromEntries([...counts.entries()].sort(([left], [right]) => left.localeCompare(right)));
}

function sortedNumericStringCounts(counts: Map<string, number>): Record<string, number> {
  return Object.fromEntries([...counts.entries()].sort(([left], [right]) => Number(left) - Number(right)));
}

function blockedGroupNextAction(diagnostic: string, sweepMode: SweepMode): string | undefined {
  return quoteUnavailableNextAction(diagnostic, sweepMode) ?? rawBalanceBlockedGroupNextAction(diagnostic) ?? policyBlockedGroupNextAction(diagnostic);
}

function rawBalanceBlockedGroupNextAction(diagnostic: string): string | undefined {
  return diagnostic === "balance_raw_unavailable" ? "configure_readonly_token_metadata_or_balanceof" : undefined;
}

function policyBlockedGroupNextAction(diagnostic: string): string | undefined {
  switch (diagnostic) {
    case "risk_not_executable":
      return "review_token_registry_or_keep_blocked";
    case "unsupported_destination_native":
      return "leave_destination_native_balance";
    case "policy_native_reserve_protected":
      return "adjust_native_reserve_or_leave_balance";
    default:
      return undefined;
  }
}
interface ReviewCandidateAccumulator {
  count: number;
  symbols: Map<string, number>;
  chains: Map<string, number>;
}

function createReviewCandidateAccumulator(): ReviewCandidateAccumulator {
  return {
    count: 0,
    symbols: new Map(),
    chains: new Map(),
  };
}

function reviewCandidateSummary(
  skipped: Array<{
    chainId: number;
    code: Parameters<typeof skippedDiagnosticCode>[0]["code"];
    reason: string;
    diagnosticCode?: string;
    symbol: string;
  }>,
): Record<string, unknown> {
  const accumulator = createReviewCandidateAccumulator();
  addReviewCandidates(accumulator, skipped);
  return reviewCandidateSummaryFromAccumulator(accumulator);
}

function addReviewCandidates(
  accumulator: ReviewCandidateAccumulator,
  skipped: Array<{
    chainId: number;
    code: Parameters<typeof skippedDiagnosticCode>[0]["code"];
    reason: string;
    diagnosticCode?: string;
    symbol: string;
  }>,
): void {
  for (const item of skipped) {
    if (skippedDiagnosticCode(item) !== "risk_not_executable") {
      continue;
    }
    const symbol = safeSummarySymbol(item.symbol);
    if (!symbol || !Number.isSafeInteger(item.chainId) || item.chainId <= 0) {
      continue;
    }
    const chainId = String(item.chainId);
    accumulator.count += 1;
    accumulator.symbols.set(symbol, (accumulator.symbols.get(symbol) ?? 0) + 1);
    accumulator.chains.set(chainId, (accumulator.chains.get(chainId) ?? 0) + 1);
  }
}

function reviewCandidateSummaryFromAccumulator(accumulator: ReviewCandidateAccumulator): Record<string, unknown> {
  return {
    count: accumulator.count,
    symbolCounts: Object.fromEntries([...accumulator.symbols.entries()].sort(([left], [right]) => left.localeCompare(right))),
    chainCounts: Object.fromEntries([...accumulator.chains.entries()].sort(([left], [right]) => Number(left) - Number(right))),
  };
}

interface PrivateCurationCandidate {
  chainId: number;
  token: HexAddress;
  symbol: string;
  decimals: number;
  discoveredInScenarioIds: Set<string>;
}

type PrivateReviewCandidateAccumulator = Map<string, PrivateCurationCandidate>;
type PrivateCurationSkippedRoute = {
  chainId: number;
  token: HexAddress;
  symbol: string;
  code: Parameters<typeof skippedDiagnosticCode>[0]["code"];
  reason: string;
  diagnosticCode?: string;
};

function createPrivateReviewCandidateAccumulator(): PrivateReviewCandidateAccumulator {
  return new Map();
}

function addPrivateCurationCandidates(
  accumulator: PrivateReviewCandidateAccumulator,
  scenarioId: string,
  balances: DustBalance[],
  skipped: PrivateCurationSkippedRoute[],
): void {
  const balancesByToken = new Map(balances.map((balance) => [`${balance.chainId}:${balance.token}`, balance]));
  for (const item of skipped) {
    if (skippedDiagnosticCode(item) !== "risk_not_executable") {
      continue;
    }
    const key = `${item.chainId}:${item.token}`;
    const balance = balancesByToken.get(key);
    if (!balance) {
      continue;
    }
    const existing = accumulator.get(key);
    if (existing) {
      existing.discoveredInScenarioIds.add(scenarioId);
      continue;
    }
    accumulator.set(key, {
      chainId: balance.chainId,
      token: balance.token,
      symbol: safeSummarySymbol(balance.symbol) ?? "UNKNOWN",
      decimals: balance.decimals,
      discoveredInScenarioIds: new Set([scenarioId]),
    });
  }
}

function writePrivateCurationCandidateArtifact({
  outputPath,
  nowUnixSeconds,
  tokenRegistryHash,
  accumulator,
  hardenPrivatePath,
}: {
  outputPath: string;
  nowUnixSeconds: number;
  tokenRegistryHash: string;
  accumulator: PrivateReviewCandidateAccumulator;
  hardenPrivatePath: (path: string, kind: PrivateLocalPathKind) => void;
}): { written: true; candidateCount: number } {
  const candidates = [...accumulator.values()]
    .sort((left, right) =>
      left.chainId - right.chainId ||
      left.symbol.localeCompare(right.symbol) ||
      left.token.localeCompare(right.token)
    )
    .map((candidate) => ({
      chainId: candidate.chainId,
      token: candidate.token,
      symbol: candidate.symbol,
      decimals: candidate.decimals,
      discoveredInScenarioIds: [...candidate.discoveredInScenarioIds].sort(),
    }));
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(
    outputPath,
    `${JSON.stringify({
      ok: true,
      generatedAtUnixSeconds: nowUnixSeconds,
      tokenRegistryHash,
      candidateCount: candidates.length,
      candidates,
    }, null, 2)}\n`,
    { encoding: "utf8", flag: "wx", mode: 0o600 },
  );
  try {
    hardenPrivatePath(outputPath, "file");
  } catch (error) {
    rmSync(outputPath, { force: true });
    throw error;
  }
  return {
    written: true,
    candidateCount: candidates.length,
  };
}

function skippedSymbolCodeCountsFromMap(
  counts: Map<string, Map<string, number>>,
): Record<string, Record<string, number>> {
  return Object.fromEntries([...counts.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([symbol, codeCounts]) => [
      symbol,
      Object.fromEntries([...codeCounts.entries()].sort(([left], [right]) => left.localeCompare(right))),
    ]));
}

function addBlockedDiagnosticDetails(
  counts: Map<string, Map<string, number>>,
  skipped: Array<Pick<SkipReason, "diagnosticDetails">>,
): void {
  for (const item of skipped) {
    const details = item.diagnosticDetails;
    if (!details || typeof details !== "object") {
      continue;
    }
    for (const [group, bucket] of Object.entries(details)) {
      const safeGroup = safeBlockedDiagnosticDetailGroup(group);
      const safeBucket = safeBlockedDiagnosticDetailBucket(safeGroup, bucket);
      if (!safeGroup || !safeBucket) {
        continue;
      }
      const groupCounts = counts.get(safeGroup) ?? new Map<string, number>();
      groupCounts.set(safeBucket, (groupCounts.get(safeBucket) ?? 0) + 1);
      counts.set(safeGroup, groupCounts);
    }
  }
}

function blockedDiagnosticDetailsSummaryField(
  counts: Map<string, Map<string, number>>,
): Record<string, unknown> {
  return counts.size > 0 ? { blockedDiagnosticDetails: skippedSymbolCodeCountsFromMap(counts) } : {};
}

const liveReadonlyBlockedDiagnosticDetailGroups = new Set([
  "agentWalletQuoteCommandFailureShape",
  "agentWalletQuoteFailureShape",
  "agentWalletQuoteParseShape",
]);

function safeBlockedDiagnosticDetailGroup(value: string): string | undefined {
  return liveReadonlyBlockedDiagnosticDetailGroups.has(value) ? value : undefined;
}

function safeBlockedDiagnosticDetailBucket(group: string | undefined, value: unknown): string | undefined {
  if (group === undefined || typeof value !== "string" || value.length === 0 || value.length > 160) {
    return undefined;
  }
  if (group === "agentWalletQuoteFailureShape") {
    return value === "quote_handle_missing_without_value_shape" ? value : undefined;
  }
  if (group === "agentWalletQuoteCommandFailureShape") {
    return /^exit\.(?:zero|positive|negative|non_integer|missing)\.public_code\.(?:absent|liquidity_unavailable|[A-Z][A-Z0-9_]{1,63})$/u.test(value)
      ? value
      : undefined;
  }
  if (group === "agentWalletQuoteParseShape") {
    return safeAgentWalletQuoteParseShapeBucket(value);
  }
  return undefined;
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

function safeSummarySymbol(symbol: string): string | undefined {
  const safe = symbol.trim().replace(/[^\w.-]/g, "").slice(0, 24);
  return safe.length > 0 ? safe : undefined;
}

function boundedAllSupportedScanConcurrency(value: number | undefined): number {
  if (!Number.isFinite(value) || value === undefined || value <= 0) {
    return 4;
  }
  return Math.min(Math.floor(value), 8);
}

function boundedCustomRouteConcurrency(value: number | undefined): number {
  return value === undefined ? 1 : boundedAllSupportedScanConcurrency(value);
}

function notifyLiveReadonlyProgress(
  onProgress: ((event: LiveReadonlyProgress) => void) | undefined,
  completedChainCount: number,
  totalChainCount: number,
): void {
  onProgress?.({
    phase: "chain_complete",
    completedChainCount,
    totalChainCount,
  });
}

function timeoutScenarioResult(
  scenario: MatrixScenario,
  tokenRegistryHash: string,
): LiveReadonlyMatrixScenarioResult {
  const settings = scenarioSettings(scenario, {});
  return {
    id: scenario.id,
    status: "partial",
    summary: {
      mode: scenario.mode ?? "quote",
      execute: false,
      supportedChainCount: scenario.sourceChainIds.length,
      sourceChainIds: scenario.sourceChainIds,

      ...destinationSummaryFields(scenario, settings),

      tokenSymbols: [],
      balanceCount: 0,
      executableStepCount: 0,
      dustExecutableStepCount: 0,
      gasTopUpStepCount: 0,
      nativeBridgeStepCount: 0,
      skippedCount: 0,
      timedOut: true,
      reason: "live_readonly_deadline_exceeded",
      tokenRegistryHash,
    },
  };
}

function deadlineExceeded(deadlineMs: number | undefined): boolean {
  return deadlineMs !== undefined && Date.now() >= deadlineMs;
}

const liveReadonlyDeadlineExceeded = Symbol("liveReadonlyDeadlineExceeded");

async function promiseWithDeadline<T>(
  promise: Promise<T>,
  deadlineMs: number | undefined,
  onDeadline?: () => void,
): Promise<T | typeof liveReadonlyDeadlineExceeded> {
  if (deadlineMs === undefined) {
    return promise;
  }
  const remainingMs = deadlineMs - Date.now();
  if (remainingMs <= 0) {
    onDeadline?.();
    return liveReadonlyDeadlineExceeded;
  }
  let timeout: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<typeof liveReadonlyDeadlineExceeded>((resolve) => {
        timeout = setTimeout(() => {
          onDeadline?.();
          resolve(liveReadonlyDeadlineExceeded);
        }, remainingMs);
      }),
    ]);
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
  }
}

function earlierDeadline(left: number | undefined, right: number | undefined): number | undefined {
  if (left === undefined) {
    return right;
  }
  if (right === undefined) {
    return left;
  }
  return Math.min(left, right);
}

function quoteOnlyPipelineWallet(
  agentWallet: LiveReadonlyAgentWallet,
  quoteTrace: SafeQuoteTraceCollector = { enabled: false, entries: [] },
): NonNullable<SweepPipelineInput["agentWallet"]> {
  const quoteSwap = serializedQuoteSwap(agentWallet, quoteTrace);
  return {
    walletAddress: () => agentWallet.walletAddress(),
    quoteSwap,
    authStatus: failIfExecutePathUsed,
    initShow: failIfExecutePathUsed,
    executeQuote: failIfExecutePathUsed,
    watchRequest: failIfExecutePathUsed,
    swapStatus: failIfExecutePathUsed,
  };
}

function maxEstimatedStepFeeUsd(steps: ReadonlyArray<{ estimatedFeesUsd: string }>): string {
  return steps.reduce(
    (maximum, step) => compareDecimalStrings(step.estimatedFeesUsd, maximum) > 0
      ? step.estimatedFeesUsd
      : maximum,
    "0",
  );
}

export function summarizePreviewGasPayment(
  steps: ReadonlyArray<Pick<SweepPreviewStep, "gasPayment">>,
): {
  gasPaymentModeCounts: Record<string, number>;
  feeUsdCoverageCounts: Record<string, number>;
  gasSponsoredStepCount: number;
  gasPaymentUnavailableStepCount: number;
} {
  const gasPaymentModeCounts = new Map<string, number>();
  const feeUsdCoverageCounts = new Map<string, number>();
  let gasSponsoredStepCount = 0;
  let gasPaymentUnavailableStepCount = 0;
  for (const step of steps) {
    const gasPayment = step.gasPayment;
    if (!gasPayment) {
      gasPaymentUnavailableStepCount += 1;
      continue;
    }
    gasPaymentModeCounts.set(
      gasPayment.mode,
      (gasPaymentModeCounts.get(gasPayment.mode) ?? 0) + 1,
    );
    feeUsdCoverageCounts.set(
      gasPayment.feeUsdCoverage,
      (feeUsdCoverageCounts.get(gasPayment.feeUsdCoverage) ?? 0) + 1,
    );
    if (gasPayment.gasSponsored) {
      gasSponsoredStepCount += 1;
    }
  }
  return {
    gasPaymentModeCounts: sortedCountsFromMap(gasPaymentModeCounts),
    feeUsdCoverageCounts: sortedCountsFromMap(feeUsdCoverageCounts),
    gasSponsoredStepCount,
    gasPaymentUnavailableStepCount,
  };
}

function serializedQuoteSwap(
  agentWallet: LiveReadonlyAgentWallet,
  quoteTrace: SafeQuoteTraceCollector = { enabled: false, entries: [] },
): NonNullable<SweepPipelineInput["agentWallet"]>["quoteSwap"] {
  let previous = Promise.resolve();
  return async (input) => {
    const current = previous.then(async () => {
      try {
        const quote = await agentWallet.quoteSwap(input);
        recordSafeQuoteTrace(quoteTrace, input, "success");
        return quote;
      } catch (error) {
        recordSafeQuoteTrace(quoteTrace, input, "failed", classifyAgentWalletQuoteFailure(error));
        throw error;
      }
    });
    previous = current.then(
      () => undefined,
      () => undefined,
    );
    return current;
  };
}

async function failIfExecutePathUsed(): Promise<never> {
  throw new SweepDustError("Live readonly matrix does not allow Agent Wallet execute-path methods.", "INVARIANT_FAILED");
}

function scenarioSettings(scenario: MatrixScenario, env: NodeJS.ProcessEnv): SweepPipelineSettings {
  const maxSlippagePercent = env["SWEEP_DUST_MAX_SLIPPAGE_PERCENT"]?.trim()
    || DEFAULT_MAX_SLIPPAGE_PERCENT;
  const defaultSlippagePercent = /^\d+(?:\.\d+)?$/.test(maxSlippagePercent)
    && compareDecimalStrings(maxSlippagePercent, DEFAULT_SLIPPAGE_PERCENT) < 0
    ? maxSlippagePercent
    : DEFAULT_SLIPPAGE_PERCENT;
  const slippagePercent = env["SWEEP_DUST_SLIPPAGE_PERCENT"]?.trim() || defaultSlippagePercent;
  const sweepMode = scenarioSettingsSweepMode(scenario);
  return {
    sourceChainIds: scenario.sourceChainIds,
    nativeGasFundingChainIds: SUPPORTED_CHAINS.map((chain) => chain.chainId),
    sweepMode,
    ...(sweepMode === "per-chain-native"
      ? {}
      : {
        destinationChainId: scenario.destinationChainId,
        destinationSymbol: scenario.destinationSymbol,
      }),
    minDustUsdPerToken: liveReadonlyDecimalEnv(env, "SWEEP_DUST_LIVE_READONLY_MIN_DUST_USD", "0"),
    maxDustUsdPerToken: liveReadonlyDecimalEnv(env, "SWEEP_DUST_LIVE_READONLY_MAX_DUST_USD", "100"),
    minNetProfitUsd: "0",
    maxTotalSweepUsd: liveReadonlyDecimalEnv(env, "SWEEP_DUST_LIVE_READONLY_MAX_TOTAL_USD", "10000"),
    maxGasAndFeesUsd: liveReadonlyDecimalEnv(
      env,
      "SWEEP_DUST_LIVE_READONLY_MAX_FEE_PER_OPERATION_USD",
      liveReadonlyDecimalEnv(env, "SWEEP_DUST_LIVE_READONLY_MAX_FEES_USD", "1"),
    ),
    allowUneconomicSwaps: env["SWEEP_DUST_ALLOW_UNECONOMIC_SWAPS"] === "true",
    nativeGasReserveUsd: liveReadonlyDecimalEnv(env, "SWEEP_DUST_LIVE_READONLY_NATIVE_GAS_RESERVE_USD", "0.50"),
    slippagePercent,
    maxSlippagePercent,
    quoteStrategy: parseAgentWalletQuoteStrategy(
      env["SWEEP_DUST_QUOTE_STRATEGY"]?.trim() || "provider-default",
      "SWEEP_DUST_QUOTE_STRATEGY",
    ),
    riskMode: liveRiskMode(env),
  };
}

function scenarioSettingsSweepMode(scenario: MatrixScenario): SweepMode {
  if (scenario.destinationChainIds) {
    return "per-chain-native";
  }
  if (scenario.sweepMode === "single-destination" || scenario.sweepMode === "per-chain-native") {
    return scenario.sweepMode;
  }
  throw new SweepDustError("Live readonly scenario requires explicit sweepMode", "INVARIANT_FAILED", {
    field: "sweepMode",
    scenarioId: scenario.id,
  });
}

function safeQuoteTraceCollector(env: NodeJS.ProcessEnv): SafeQuoteTraceCollector {
  return {
    enabled: env["SWEEP_DUST_LIVE_READONLY_QUOTE_TRACE"]?.trim() === "SAFE",
    entries: [],
  };
}

function recordSafeQuoteTrace(
  collector: SafeQuoteTraceCollector,
  input: Parameters<NonNullable<SweepPipelineInput["agentWallet"]>["quoteSwap"]>[0],
  status: SafeQuoteTraceEntry["status"],
  failureCode?: string,
): void {
  if (!collector.enabled || collector.entries.length >= 128) {
    return;
  }
  collector.entries.push({
    route: `${input.fromSymbol}:${input.fromChainId}->${input.toSymbol}:${input.toChainId}`,
    status,
    sameChain: input.fromChainId === input.toChainId,
    ...(failureCode ? { failureCode } : {}),
  });
}

function reconcileSafeQuoteTraceWithSkipped(
  collector: SafeQuoteTraceCollector,
  skipped: ReadonlyArray<Pick<SkipReason, "chainId" | "symbol" | "diagnosticCode" | "code" | "reason">>,
  settings: SweepPipelineSettings,
): void {
  if (!collector.enabled || skipped.length === 0) {
    return;
  }
  for (const item of skipped) {
    const failureCode = safeQuoteTraceFailureCodeForSkipped(item);
    if (!failureCode) {
      continue;
    }
    const route = safeQuoteTraceSkippedRoute(item, settings);
    if (!route) {
      continue;
    }
    const entry = collector.entries.find((candidate) =>
      candidate.route === route &&
      candidate.status === "success" &&
      !candidate.failureCode
    );
    if (!entry) {
      continue;
    }
    entry.status = "failed";
    entry.failureCode = failureCode;
  }
}

function safeQuoteTraceFailureCodeForSkipped(
  item: Pick<SkipReason, "diagnosticCode" | "code" | "reason">,
): string | undefined {
  switch (skippedDiagnosticCode(item)) {
    case "no_quote_agent_wallet_validation_failed":
      return "agent_wallet_quote_validation_failed";
    case "no_quote_agent_wallet_amount_validation_failed":
      return "agent_wallet_quote_amount_validation_failed";
    case "no_quote_agent_wallet_source_amount_validation_failed":
      return "agent_wallet_quote_source_amount_validation_failed";
    case "no_quote_agent_wallet_destination_amount_validation_failed":
      return "agent_wallet_quote_destination_amount_validation_failed";
    case "no_quote_agent_wallet_token_validation_failed":
      return "agent_wallet_quote_token_validation_failed";
    case "no_quote_agent_wallet_option_validation_failed":
      return "agent_wallet_quote_option_validation_failed";
    case "no_quote_agent_wallet_route_validation_failed":
      return "agent_wallet_quote_route_validation_failed";
    case "no_quote_agent_wallet_fee_validation_failed":
      return "agent_wallet_quote_fee_validation_failed";
    case "no_quote_agent_wallet_fee_usd_validation_failed":
      return "agent_wallet_quote_fee_usd_validation_failed";
    case "no_quote_agent_wallet_network_fee_validation_failed":
      return "agent_wallet_quote_network_fee_validation_failed";
    case "no_quote_agent_wallet_network_fee_amount_validation_failed":
      return "agent_wallet_quote_network_fee_amount_validation_failed";
    case "no_quote_agent_wallet_network_fee_symbol_validation_failed":
      return "agent_wallet_quote_network_fee_symbol_validation_failed";
    case "no_quote_agent_wallet_network_fee_shape_validation_failed":
      return "agent_wallet_quote_network_fee_shape_validation_failed";
    case "no_quote_agent_wallet_gas_breakdown_validation_failed":
      return "agent_wallet_quote_gas_breakdown_validation_failed";
    case "no_quote_agent_wallet_fee_token_validation_failed":
      return "agent_wallet_quote_fee_token_validation_failed";
    case "no_quote_agent_wallet_slippage_validation_failed":
      return "agent_wallet_quote_slippage_validation_failed";
    case "no_quote_agent_wallet_candidate_set_validation_failed":
      return "agent_wallet_quote_candidate_set_validation_failed";
    case "no_quote_agent_wallet_output_validation_failed":
      return "agent_wallet_quote_output_validation_failed";
    case "no_quote_agent_wallet_security_warning":
      return "agent_wallet_quote_security_warning";
    case "no_quote_agent_wallet_identity_unverified":
      return "agent_wallet_quote_identity_unverified";
    case "no_quote_agent_wallet_quote_handle_missing":
      return "agent_wallet_quote_handle_missing";
    default:
      return undefined;
  }
}

function safeQuoteTraceSkippedRoute(
  item: Pick<SkipReason, "chainId" | "symbol">,
  settings: SweepPipelineSettings,
): string | undefined {
  const fromSymbol = safeSummarySymbol(item.symbol);
  if (!fromSymbol || !Number.isSafeInteger(item.chainId) || item.chainId <= 0) {
    return undefined;
  }
  const sweepMode = explicitScenarioSettingsSweepMode(settings);
  const candidateToChainId = sweepMode === "per-chain-native" ? item.chainId : settings.destinationChainId;
  const toSymbol = sweepMode === "per-chain-native"
    ? nativeSymbolForChainId(item.chainId)
    : settings.destinationSymbol;
  if (!Number.isSafeInteger(candidateToChainId) || candidateToChainId === undefined || candidateToChainId <= 0 || !toSymbol) {
    return undefined;
  }
  return `${fromSymbol}:${item.chainId}->${toSymbol}:${candidateToChainId}`;
}

function explicitScenarioSettingsSweepMode(settings: SweepPipelineSettings): SweepMode {
  const sweepMode = settings.sweepMode;
  if (sweepMode === "single-destination" || sweepMode === "per-chain-native") {
    return sweepMode;
  }
  throw new SweepDustError("Live readonly scenarios require explicit sweepMode", "INVARIANT_FAILED", {
    field: "sweepMode",
  });
}

function safeQuoteTraceSummary(collector: SafeQuoteTraceCollector): Record<string, unknown> {
  if (!collector.enabled) {
    return {};
  }
  const routeCounts = new Map<string, number>();
  const statusCounts = new Map<string, number>();
  const failureCounts = new Map<string, number>();
  for (const entry of collector.entries) {
    routeCounts.set(entry.route, (routeCounts.get(entry.route) ?? 0) + 1);
    statusCounts.set(entry.status, (statusCounts.get(entry.status) ?? 0) + 1);
    if (entry.failureCode) {
      failureCounts.set(entry.failureCode, (failureCounts.get(entry.failureCode) ?? 0) + 1);
    }
  }
  return {
    safeQuoteTrace: {
      requestCount: collector.entries.length,
      routeCounts: sortedCountsFromMap(routeCounts),
      statusCounts: sortedCountsFromMap(statusCounts),
      ...(failureCounts.size > 0 ? { failureCounts: sortedCountsFromMap(failureCounts) } : {}),
    },
  };
}

function sourceNativeFallbackDiagnosticsSummary(
  diagnostics: SourceNativeFallbackDiagnostics | undefined,
): Record<string, unknown> {
  if (!diagnostics) {
    return {};
  }
  return sourceNativeFallbackDiagnosticsSummaryFromCounts({
    attemptedGroupCount: diagnostics.attemptedGroupCount,
    acceptedGroupCount: diagnostics.acceptedGroupCount,
    rejectionCodeCounts: sortedRecord(diagnostics.rejectionCodeCounts),
  });
}

function sourceNativeFallbackDiagnosticsSummaryFromCounts(diagnostics: {
  attemptedGroupCount: number;
  acceptedGroupCount: number;
  rejectionCodeCounts: Record<string, number>;
}): Record<string, unknown> {
  if (diagnostics.attemptedGroupCount === 0 && diagnostics.acceptedGroupCount === 0) {
    return {};
  }
  return {
    sourceNativeFallbackDiagnostics: {
      attemptedGroupCount: diagnostics.attemptedGroupCount,
      acceptedGroupCount: diagnostics.acceptedGroupCount,
      rejectionCodeCounts: diagnostics.rejectionCodeCounts,
    },
  };
}

function sortedRecord(record: Readonly<Record<string, number | undefined>>): Record<string, number> {
  return Object.fromEntries(
    Object.entries(record)
      .filter((entry): entry is [string, number] => entry[1] !== undefined)
      .sort(([left], [right]) => left.localeCompare(right)),
  );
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

function liveReadonlyDecimalEnv(env: NodeJS.ProcessEnv, name: string, fallback: string): string {
  const value = env[name]?.trim();
  return value ? value : fallback;
}

export function safeFailureMessage(message: string): string {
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
    return "Live readonly matrix scenario failed";
  }
  return message;
}

function safeSkippedReason(reason: string): string {
  const safe = safeFailureMessage(reason);
  return safe === "Live readonly matrix scenario failed" || safe.length > 160
    ? "Skipped reason redacted"
    : safe;
}

function nativeSymbolForChainId(chainId: number): string {
  const chain = SUPPORTED_CHAINS.find((item) => item.chainId === chainId);
  if (!chain) {
    throw new SweepDustError("Unsupported live-readonly chain id has no native token binding", "INVARIANT_FAILED", {
      chainId,
    });
  }
  return chain.nativeTokenSymbol;
}

function isFatalLiveScanFailure(error: unknown): boolean {
  return error instanceof SweepDustError && error.code === "AGENT_WALLET_UNAVAILABLE";
}

export function liveReadonlyJsonReplacer(_key: string, value: unknown): unknown {
  return typeof value === "bigint" ? value.toString() : value;
}

export function formatLiveReadonlyMatrixFatalError(error: unknown): {
  ok: false;
  code: "LIVE_READONLY_MATRIX_FAILED";
  message: string;
} {
  return {
    ok: false,
    code: "LIVE_READONLY_MATRIX_FAILED",
    message: error instanceof Error
      ? safeFailureMessage(error.message)
      : "Unknown live readonly matrix failure",
  };
}
