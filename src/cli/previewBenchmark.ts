import { performance } from "node:perf_hooks";

import type {
  AgentWalletQuoteGateway,
  AgentWalletSweepGateway,
  QuoteSwapInput,
} from "../agentWallet/gateway.js";
import type {
  AgentWalletPendingRequest,
  AgentWalletQuote,
  DustBalance,
  HexAddress,
  TokenMetadata,
} from "../domain/types.js";
import type { BalanceScanner } from "../scanner/scanner.js";
import {
  runSweepPipeline,
  type SweepPipelineSettings,
} from "../service/sweepPipeline.js";
import type { LiveReadonlyMatrixReport } from "./liveReadonlyMatrix.js";
import { DEFAULT_MAX_SLIPPAGE_PERCENT } from "../config/slippage.js";

const benchmarkChainId = 59144;
const benchmarkUserAccount = "0x00000000000000000000000000000000000000b1" as HexAddress;
const defaultAssetCounts = [1, 10, 50] as const;
const defaultP95BudgetsMs = new Map<number, number>([
  [1, 250],
  [10, 750],
  [50, 2_500],
]);

export interface PreviewBenchmarkScenario {
  assetCount: number;
  sampleCount: number;
  p50Ms: number;
  p95Ms: number;
  minMs: number;
  maxMs: number;
  executableCount: number;
  blockedCount: number;
  p95BudgetMs: number;
  budgetStatus: "pass" | "warn";
}

export interface LocalPreviewBenchmarkReport {
  ok: true;
  scope: "local-fixture";
  includesNetworkLatency: false;
  includesAgentWalletBackendLatency: false;
  warmupSamples: number;
  scenarios: PreviewBenchmarkScenario[];
  allWithinBudget: boolean;
}

export interface LocalPreviewBenchmarkOptions {
  assetCounts?: number[];
  samples?: number;
  warmupSamples?: number;
  nowMilliseconds?: () => number;
}

export interface LiveReadonlyPreviewBenchmarkReport {
  ok: boolean;
  scope: "live-readonly-provider";
  execute: false;
  includesNetworkLatency: true;
  includesAgentWalletBackendLatency: true;
  warmupSamples: number;
  sampleCount: number;
  p50Ms: number;
  p95Ms: number;
  minMs: number;
  maxMs: number;
  passCount: number;
  partialCount: number;
  failCount: number;
  timeoutCount: number;
  observed: {
    supportedChainCountMin: number;
    supportedChainCountMax: number;
    successfulChainCountMin: number;
    successfulChainCountMax: number;
    balanceCountMin: number;
    balanceCountMax: number;
    executableStepCountMin: number;
    executableStepCountMax: number;
  };
}

export interface LiveReadonlyPreviewBenchmarkOptions {
  samples?: number;
  warmupSamples?: number;
  runSample: () => Promise<LiveReadonlyMatrixReport>;
  nowMilliseconds?: () => number;
}

export async function runLocalPreviewBenchmark(
  options: LocalPreviewBenchmarkOptions = {},
): Promise<LocalPreviewBenchmarkReport> {
  const assetCounts = options.assetCounts ?? [...defaultAssetCounts];
  const samples = options.samples ?? 15;
  const warmupSamples = options.warmupSamples ?? 3;
  const nowMilliseconds = options.nowMilliseconds ?? (() => performance.now());
  assertPositiveInteger("samples", samples, 100);
  assertNonNegativeInteger("warmupSamples", warmupSamples, 20);
  if (assetCounts.length === 0 || assetCounts.length > 10) {
    throw new RangeError("assetCounts must contain between 1 and 10 entries");
  }

  const scenarios: PreviewBenchmarkScenario[] = [];
  for (const assetCount of assetCounts) {
    assertPositiveInteger("assetCount", assetCount, 500);
    const fixtures = benchmarkFixtures(assetCount);
    let executableCount = 0;
    let blockedCount = 0;
    const durationsMs: number[] = [];
    for (let sample = 0; sample < warmupSamples + samples; sample += 1) {
      const startedAt = nowMilliseconds();
      const result = await runSweepPipeline({
        mode: "quote",
        allowDemoAccount: false,
        includeRaw: false,
        waitForMfa: false,
        settings: benchmarkSettings(assetCount),
        nowUnixSeconds: 1_000,
        scanner: benchmarkScanner(fixtures.balances),
        agentWallet: benchmarkAgentWallet(),
        tokenRegistry: fixtures.tokenRegistry,
        env: {},
      });
      const durationMs = Math.max(0, nowMilliseconds() - startedAt);
      executableCount = result.preview.steps.length;
      blockedCount = result.preview.skipped.length;
      if (sample >= warmupSamples) {
        durationsMs.push(durationMs);
      }
    }
    scenarios.push(summarizePreviewBenchmarkScenario({
      assetCount,
      durationsMs,
      executableCount,
      blockedCount,
      p95BudgetMs: localP95BudgetMs(assetCount),
    }));
  }

  return {
    ok: true,
    scope: "local-fixture",
    includesNetworkLatency: false,
    includesAgentWalletBackendLatency: false,
    warmupSamples,
    scenarios,
    allWithinBudget: scenarios.every((scenario) => scenario.budgetStatus === "pass"),
  };
}

export async function runLiveReadonlyPreviewBenchmark(
  options: LiveReadonlyPreviewBenchmarkOptions,
): Promise<LiveReadonlyPreviewBenchmarkReport> {
  const samples = options.samples ?? 5;
  const warmupSamples = options.warmupSamples ?? 1;
  const nowMilliseconds = options.nowMilliseconds ?? (() => performance.now());
  assertPositiveInteger("samples", samples, 20);
  assertNonNegativeInteger("warmupSamples", warmupSamples, 3);

  const durationsMs: number[] = [];
  const measured: Array<ReturnType<typeof liveReadonlySampleSummary>> = [];
  for (let sample = 0; sample < warmupSamples + samples; sample += 1) {
    const startedAt = nowMilliseconds();
    const report = await options.runSample();
    const durationMs = Math.max(0, nowMilliseconds() - startedAt);
    const summary = liveReadonlySampleSummary(report);
    if (sample >= warmupSamples) {
      durationsMs.push(durationMs);
      measured.push(summary);
    }
  }

  const sortedDurations = [...durationsMs].sort((left, right) => left - right);
  const statusCount = (status: "pass" | "partial" | "fail") =>
    measured.filter((sample) => sample.status === status).length;
  return {
    ok: measured.every((sample) => sample.status === "pass" && !sample.timedOut),
    scope: "live-readonly-provider",
    execute: false,
    includesNetworkLatency: true,
    includesAgentWalletBackendLatency: true,
    warmupSamples,
    sampleCount: samples,
    p50Ms: roundedMilliseconds(nearestRank(sortedDurations, 0.5)),
    p95Ms: roundedMilliseconds(nearestRank(sortedDurations, 0.95)),
    minMs: roundedMilliseconds(sortedDurations[0]!),
    maxMs: roundedMilliseconds(sortedDurations.at(-1)!),
    passCount: statusCount("pass"),
    partialCount: statusCount("partial"),
    failCount: statusCount("fail"),
    timeoutCount: measured.filter((sample) => sample.timedOut).length,
    observed: {
      supportedChainCountMin: minimum(measured, "supportedChainCount"),
      supportedChainCountMax: maximum(measured, "supportedChainCount"),
      successfulChainCountMin: minimum(measured, "successfulChainCount"),
      successfulChainCountMax: maximum(measured, "successfulChainCount"),
      balanceCountMin: minimum(measured, "balanceCount"),
      balanceCountMax: maximum(measured, "balanceCount"),
      executableStepCountMin: minimum(measured, "executableStepCount"),
      executableStepCountMax: maximum(measured, "executableStepCount"),
    },
  };
}

export function summarizePreviewBenchmarkScenario(input: {
  assetCount: number;
  durationsMs: number[];
  executableCount: number;
  blockedCount: number;
  p95BudgetMs: number;
}): PreviewBenchmarkScenario {
  if (input.durationsMs.length === 0 || input.durationsMs.some((value) => !Number.isFinite(value) || value < 0)) {
    throw new RangeError("durationsMs must contain finite non-negative values");
  }
  const sorted = [...input.durationsMs].sort((left, right) => left - right);
  const p50Ms = roundedMilliseconds(nearestRank(sorted, 0.5));
  const p95Ms = roundedMilliseconds(nearestRank(sorted, 0.95));
  return {
    assetCount: input.assetCount,
    sampleCount: sorted.length,
    p50Ms,
    p95Ms,
    minMs: roundedMilliseconds(sorted[0]!),
    maxMs: roundedMilliseconds(sorted.at(-1)!),
    executableCount: input.executableCount,
    blockedCount: input.blockedCount,
    p95BudgetMs: input.p95BudgetMs,
    budgetStatus: p95Ms <= input.p95BudgetMs ? "pass" : "warn",
  };
}

export async function runLocalPreviewBenchmarkCli(
  argv = process.argv.slice(2),
): Promise<string> {
  const help = previewBenchmarkHelp(argv, "local");
  if (help) {
    return help;
  }
  const samples = integerArg(argv, "--samples", 15, 1, 100);
  const warmupSamples = integerArg(argv, "--warmups", 3, 0, 20);
  const report = await runLocalPreviewBenchmark({ samples, warmupSamples });
  if (argv.includes("--enforce-budgets") && !report.allWithinBudget) {
    process.exitCode = 2;
  }
  if (argv.includes("--summary-only")) {
    return `${JSON.stringify(formatLocalPreviewBenchmarkSummary(report), null, 2)}\n`;
  }
  return `${JSON.stringify(report, null, 2)}\n`;
}

export async function runLiveReadonlyPreviewBenchmarkCli(
  runSample: () => Promise<LiveReadonlyMatrixReport>,
  argv = process.argv.slice(2),
): Promise<string> {
  const help = previewBenchmarkHelp(argv, "live-readonly");
  if (help) {
    return help;
  }
  const samples = integerArg(argv, "--samples", 5, 1, 20);
  const warmupSamples = integerArg(argv, "--warmups", 1, 0, 3);
  const report = await runLiveReadonlyPreviewBenchmark({
    samples,
    warmupSamples,
    runSample,
  });
  if (!report.ok) {
    process.exitCode = 2;
  }
  if (argv.includes("--summary-only")) {
    return `${JSON.stringify(formatLiveReadonlyPreviewBenchmarkSummary(report), null, 2)}\n`;
  }
  return `${JSON.stringify(report, null, 2)}\n`;
}

export function formatLocalPreviewBenchmarkSummary(
  report: LocalPreviewBenchmarkReport,
): Record<string, unknown> {
  return {
    ok: report.ok,
    scope: report.scope,
    execute: false,
    sampleCount: report.scenarios[0]?.sampleCount ?? 0,
    warmupSamples: report.warmupSamples,
    allWithinBudget: report.allWithinBudget,
    scenarios: report.scenarios.map((scenario) => ({
      assetCount: scenario.assetCount,
      p50Ms: scenario.p50Ms,
      p95Ms: scenario.p95Ms,
      p95BudgetMs: scenario.p95BudgetMs,
      budgetStatus: scenario.budgetStatus,
      executableCount: scenario.executableCount,
      blockedCount: scenario.blockedCount,
    })),
    redacted: true,
  };
}

export function formatLiveReadonlyPreviewBenchmarkSummary(
  report: LiveReadonlyPreviewBenchmarkReport,
): Record<string, unknown> {
  return {
    ok: report.ok,
    scope: report.scope,
    execute: false,
    sampleCount: report.sampleCount,
    warmupSamples: report.warmupSamples,
    p50Ms: report.p50Ms,
    p95Ms: report.p95Ms,
    passCount: report.passCount,
    partialCount: report.partialCount,
    failCount: report.failCount,
    timeoutCount: report.timeoutCount,
    observed: {
      supportedChainCountMin: report.observed.supportedChainCountMin,
      supportedChainCountMax: report.observed.supportedChainCountMax,
      executableStepCountMin: report.observed.executableStepCountMin,
      executableStepCountMax: report.observed.executableStepCountMax,
    },
    redacted: true,
  };
}

export function previewBenchmarkHelp(
  argv: readonly string[],
  scope: "local" | "live-readonly",
): string | undefined {
  if (!argv.includes("--help") && !argv.includes("-h")) {
    return undefined;
  }
  if (scope === "live-readonly") {
    return [
      "Usage: npm.cmd run preview:benchmark-live-readonly -- [options]",
      "",
      "Options:",
      "  --samples <1-20>",
      "  --warmups <0-3>",
      "  --source-chains <ids|all-supported>",
      "  --destination-chain <chain-id>",
      "  --risk-mode <safe-only|include-unknown>",
      "  --scan-concurrency <1-8>",
      "  --summary-only",
      "  --dry-run",
      "  -h, --help",
      "",
      "This command measures read-only Preview latency and never executes swaps.",
      "",
    ].join("\n");
  }
  return [
    "Usage: npm.cmd run preview:benchmark-local -- [options]",
    "",
    "Options:",
    "  --samples <1-100>",
    "  --warmups <0-20>",
    "  --enforce-budgets",
    "  --summary-only",
    "  -h, --help",
    "",
  ].join("\n");
}

function liveReadonlySampleSummary(report: LiveReadonlyMatrixReport): {
  status: "pass" | "partial" | "fail";
  timedOut: boolean;
  supportedChainCount: number;
  successfulChainCount: number;
  balanceCount: number;
  executableStepCount: number;
} {
  if (report.scenarios.length !== 1) {
    throw new RangeError("Live Preview benchmark requires exactly one read-only scenario");
  }
  const scenario = report.scenarios[0]!;
  if (scenario.summary["execute"] !== false) {
    throw new Error("Live Preview benchmark accepts read-only scenarios only");
  }
  const supportedChainCount = boundedCount(scenario.summary, "supportedChainCount", 0);
  return {
    status: scenario.status,
    timedOut: scenario.summary["timedOut"] === true,
    supportedChainCount,
    successfulChainCount: boundedCount(
      scenario.summary,
      "successfulChainCount",
      scenario.status === "pass" ? supportedChainCount : 0,
    ),
    balanceCount: boundedCount(scenario.summary, "balanceCount", 0),
    executableStepCount: boundedCount(scenario.summary, "executableStepCount", 0),
  };
}

function boundedCount(
  summary: Record<string, unknown>,
  field: string,
  missingFallback?: number,
): number {
  const value = summary[field];
  if (value === undefined && missingFallback !== undefined) {
    return missingFallback;
  }
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new RangeError(`Live Preview benchmark ${field} must be a non-negative integer`);
  }
  return value as number;
}

function minimum(
  samples: Array<ReturnType<typeof liveReadonlySampleSummary>>,
  field: "supportedChainCount" | "successfulChainCount" | "balanceCount" | "executableStepCount",
): number {
  return Math.min(...samples.map((sample) => sample[field]));
}

function maximum(
  samples: Array<ReturnType<typeof liveReadonlySampleSummary>>,
  field: "supportedChainCount" | "successfulChainCount" | "balanceCount" | "executableStepCount",
): number {
  return Math.max(...samples.map((sample) => sample[field]));
}

function benchmarkSettings(assetCount: number): SweepPipelineSettings {
  return {
    sweepMode: "single-destination",
    sourceChainIds: [benchmarkChainId],
    destinationChainId: benchmarkChainId,
    destinationSymbol: "ETH",
    minDustUsdPerToken: "0",
    maxDustUsdPerToken: "2",
    minNetProfitUsd: "0",
    maxTotalSweepUsd: String(assetCount + 1),
    maxGasAndFeesUsd: "1",
    nativeGasReserveUsd: "0.1",
    maxSlippagePercent: DEFAULT_MAX_SLIPPAGE_PERCENT,
  };
}

function benchmarkFixtures(assetCount: number): {
  balances: DustBalance[];
  tokenRegistry: TokenMetadata[];
} {
  const balances: DustBalance[] = [];
  const tokenRegistry: TokenMetadata[] = [];
  for (let index = 0; index < assetCount; index += 1) {
    const token = benchmarkAddress(index + 1);
    const symbol = `T${String(index + 1).padStart(3, "0")}`;
    balances.push({
      chainId: benchmarkChainId,
      token,
      symbol,
      decimals: 18,
      balanceRaw: 1_000_000_000_000_000_000n,
      rawBalanceState: "resolved",
      executionEvidenceState: "verified",
      humanAmount: "1",
      usdValue: "1",
      isDust: true,
    });
    tokenRegistry.push({
      chainId: benchmarkChainId,
      token,
      symbol,
      decimals: 18,
      riskLevel: "safe",
      riskReasons: ["Synthetic local benchmark asset"],
      executableByDefault: true,
      governance: {
        reviewedAt: "2026-07-23",
        reviewer: "local-preview-benchmark",
        evidence: ["Synthetic fixture; never used for live execution"],
        rollbackTrigger: "Remove fixture when benchmark assumptions change",
      },
    });
  }
  return { balances, tokenRegistry };
}

function benchmarkScanner(balances: DustBalance[]): BalanceScanner {
  return {
    scan: async () => balances,
  };
}

function benchmarkAgentWallet(): AgentWalletSweepGateway {
  const quoteGateway: AgentWalletQuoteGateway = {
    quoteSwap: async (input: QuoteSwapInput): Promise<AgentWalletQuote> => ({
      quoteId: `benchmark-${input.fromSymbol}`,
      fromSymbol: input.fromSymbol,
      toSymbol: input.toSymbol,
      fromChainId: input.fromChainId,
      toChainId: input.toChainId,
      amount: input.amount,
      slippagePercent: input.slippagePercent,
      destAssetAmountRaw: "500000000000000",
      minDestAssetAmountRaw: "490000000000000",
      estimatedFeesUsd: "0.01",
      quoteStrategy: [...(input.quoteStrategy ?? [])],
      raw: `quote:
  destAssetAmount: "500000000000000"
  minDestAssetAmount: "490000000000000"
  feeData:
    metabridge:
      usd: "0.01"
  requiresApproval: true
synthetic local benchmark quote
`,
    }),
  };
  return {
    walletAddress: async () => benchmarkUserAccount,
    authStatus: async () => "authenticated: true\n",
    initShow: async () => "walletMode: server-wallet\ntradingMode: guard\n",
    quoteSwap: quoteGateway.quoteSwap.bind(quoteGateway),
    executeQuote: async (): Promise<AgentWalletPendingRequest> => {
      throw new Error("Local Preview benchmark must not execute quotes");
    },
    watchRequest: async (): Promise<AgentWalletPendingRequest> => {
      throw new Error("Local Preview benchmark must not watch wallet requests");
    },
    swapStatus: async () => {
      throw new Error("Local Preview benchmark must not read execution status");
    },
  };
}

function benchmarkAddress(value: number): HexAddress {
  return `0x${value.toString(16).padStart(40, "0")}` as HexAddress;
}

function localP95BudgetMs(assetCount: number): number {
  return defaultP95BudgetsMs.get(assetCount) ?? Math.max(250, assetCount * 50);
}

function nearestRank(sorted: number[], quantile: number): number {
  const index = Math.max(0, Math.ceil(sorted.length * quantile) - 1);
  return sorted[index]!;
}

function roundedMilliseconds(value: number): number {
  return Number(value.toFixed(3));
}

function integerArg(
  argv: string[],
  name: string,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  const index = argv.indexOf(name);
  if (index < 0) {
    return fallback;
  }
  const value = Number(argv[index + 1]);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new RangeError(`${name} must be an integer between ${minimum} and ${maximum}`);
  }
  return value;
}

function assertPositiveInteger(field: string, value: number, maximum: number): void {
  if (!Number.isSafeInteger(value) || value <= 0 || value > maximum) {
    throw new RangeError(`${field} must be a positive integer no greater than ${maximum}`);
  }
}

function assertNonNegativeInteger(field: string, value: number, maximum: number): void {
  if (!Number.isSafeInteger(value) || value < 0 || value > maximum) {
    throw new RangeError(`${field} must be a non-negative integer no greater than ${maximum}`);
  }
}
