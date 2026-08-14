import "./loadDotenv.js";

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { createConfiguredAgentWalletAdapter } from "./agentWallet/agentWalletFactory.js";
import {
  formatLiveReadonlyMatrixFatalError,
  liveReadonlyMatrixExitCode,
  liveReadonlyJsonReplacer,
  runLiveReadonlyMatrix,
  safeFailureMessage,
} from "./cli/liveReadonlyMatrix.js";
import type { LiveReadonlyMatrixReport } from "./cli/liveReadonlyMatrix.js";
import { isBoundedUnsignedDecimalString } from "./domain/decimal.js";
import { SweepDustError } from "./domain/errors.js";
import { compareDecimalStrings } from "./planner/profitability.js";
import { supportedChainById } from "./config/chains.js";
import { parseSupportedChainId } from "./config/supportedChains.js";
import { containsUnsafeLogText } from "./security/redaction.js";

async function main(): Promise<void> {
  if (liveReadonlyHelpRequested(process.argv)) {
    process.stdout.write(liveReadonlyHelpText());
    return;
  }
  const env = liveReadonlyCliEnv(process.argv, process.env);
  const matrixTimeoutMs = liveReadonlyMatrixTimeoutMs(env);
  const agentWallet = createConfiguredAgentWalletAdapter({
    env,
    commandTimeoutMs: liveReadonlyCommandTimeoutMs(env),
    readOnlyRetryDelayMs: liveReadonlyRetryDelayMs(env),
  });
  const privateCurationCandidatesPath = env.SWEEP_DUST_PRIVATE_CURATION_CANDIDATES_PATH;
  const report = await runLiveReadonlyMatrix({
    env,
    agentWallet,
    maxDurationMs: matrixTimeoutMs,
    allSupportedScanMaxDurationMs: liveReadonlyAllSupportedScanTimeoutMs(env, matrixTimeoutMs),
    allSupportedScanConcurrency: liveReadonlyAllSupportedScanConcurrency(process.argv, env),
    ...(liveReadonlyProgressJsonlRequested(process.argv)
      ? {
        onProgress: (event) => {
          process.stderr.write(`${JSON.stringify(formatLiveReadonlyProgressJsonlEvent(event))}\n`);
        },
      }
      : {}),
    ...(privateCurationCandidatesPath ? { privateCurationCandidatesPath } : {}),
  });
  const output = liveReadonlySummaryOnlyRequested(process.argv)
    ? formatLiveReadonlyMatrixSummaryOnlyReport(report)
    : report;
  process.stdout.write(`${JSON.stringify(output, liveReadonlyJsonReplacer, 2)}\n`);
  const exitCode = liveReadonlyMatrixExitCode(report);
  process.exitCode = exitCode;
}

function isDirectEntrypoint(): boolean {
  const entrypoint = process.argv[1];
  return entrypoint !== undefined &&
    pathToFileURL(resolve(entrypoint)).href === import.meta.url;
}

export function liveReadonlyHelpRequested(argv: string[]): boolean {
  return argv.includes("--help") || argv.includes("-h");
}

export function liveReadonlyHelpText(): string {
  return [
    "Usage: npm.cmd run e2e:live-readonly -- [options]",
    "",
    "Read-only options:",
    "  --sweep-mode <single-destination|per-chain-native>",
    "  --source-chains <ids|all-supported>",
    "  --destination-chain <chain-id>",
    "  --destination-chain-id <chain-id>",
    "  --destination-symbol <native-symbol>",
    "  --destination-chains <ids|all-supported>",
    "  --risk-mode <safe-only|include-unknown>",
    "  --min-dust-usd <usd>",
    "  --max-dust-usd <usd>",
    "  --max-fee-per-operation-usd <usd>",
    "  --max-fee-per-transaction-usd <usd>",
    "  --max-fees-usd <usd>",
    "  --max-slippage-percent <0-10>",
    "  --max-slippage <0-10>",
    "  --allow-uneconomic-swaps",
    "  --max-duration-ms <ms>",
    "  --all-supported-scan-timeout-ms <ms>",
    "  --command-timeout-ms <ms>",
    "  --scan-concurrency <1-8>",
    "  --allow-external-token-risk-lookup",
    "  --summary-only",
    "  --progress-jsonl",
    "  --custom-only",
    "  --dry-run",
    "  -h, --help",
    "",
    "Custom quote routes require --sweep-mode. Use one destination chain in single-destination mode; per-chain-native omits destination and quotes source-chain native swaps.",
    "This command never executes swaps.",
    "",
  ].join("\n");
}

export function liveReadonlySummaryOnlyRequested(argv: string[]): boolean {
  return argv.includes("--summary-only");
}

export function liveReadonlyProgressJsonlRequested(argv: string[]): boolean {
  return argv.includes("--progress-jsonl");
}

export function formatLiveReadonlyProgressJsonlEvent(event: object): Record<string, unknown> {
  const source = event as Record<string, unknown>;
  const compact: Record<string, unknown> = { type: "live_readonly_progress" };
  const fields = [
    "phase",
    "completedChainCount",
    "totalChainCount",
  ];
  for (const field of fields) {
    const value = source[field];
    if (field === "phase") {
      const phase = safeCompactLabel(value);
      if (phase) {
        compact.phase = phase;
      }
      continue;
    }
    const numeric = numericSummaryField(value);
    if (numeric !== undefined && Number.isSafeInteger(numeric) && numeric >= 0) {
      compact[field] = numeric;
    }
  }
  return compact;
}

export function formatLiveReadonlyMatrixSummaryOnlyReport(
  report: LiveReadonlyMatrixReport,
): Record<string, unknown> {
  return {
    ok: liveReadonlyMatrixExitCode(report) === 0,
    scenarioCount: report.scenarios.length,
    scenarios: report.scenarios.map((scenario) => ({
      id: scenario.id,
      status: scenario.status,
      summary: compactLiveReadonlyScenarioSummary(scenario.summary),
    })),
  };
}

function compactLiveReadonlyScenarioSummary(summary: Record<string, unknown>): Record<string, unknown> {
  const compact: Record<string, unknown> = {};
  const fields = [
    "execute",
    "sweepMode",
    "supportedChainCount",
    "destinationChainId",
    "destinationSymbol",
    "executableStepCount",
    "estimatedFeesUsd",
    "maxEstimatedFeePerOperationUsd",
    "maxFeePerOperationUsd",
    "skippedCount",
    "timedOut",
    "remainingChainCount",
    "code",
    "message",
  ];
  for (const field of fields) {
    if (Object.prototype.hasOwnProperty.call(summary, field)) {
      const value = compactSummaryField(field, summary[field]);
      if (value !== undefined) {
        compact[field] = value;
      }
    }
  }
  const destination = liveReadonlyDestination(summary);
  if (destination) {
    compact.destination = destination;
  }
  const operationCount = numericSummaryField(summary.executableStepCount);
  if (operationCount !== undefined) {
    compact.operationCount = operationCount;
  }
  const discoveredAssetCount = nonNegativeIntegerSummaryField(summary.balanceCount);
  if (discoveredAssetCount !== undefined) {
    compact.discoveredAssetCount = discoveredAssetCount;
  }
  const skippedGroups = numericSummaryField(summary.skippedCount);
  if (skippedGroups !== undefined) {
    compact.skippedGroups = skippedGroups;
  }
  const fees = liveReadonlyFees(summary);
  if (fees) {
    compact.fees = fees;
  }
  const expectedResult = liveReadonlyExpectedResult(summary);
  if (expectedResult) {
    compact.expectedResult = expectedResult;
  }
  const recommendedAction = liveReadonlyRecommendedAction(summary);
  if (recommendedAction) {
    compact.recommendedAction = recommendedAction;
  }
  return compact;
}

function compactSummaryField(field: string, value: unknown): unknown {
  if (field === "message") {
    return typeof value === "string" ? safeFailureMessage(value) : undefined;
  }
  if (field === "code") {
    return safeCompactLabel(value);
  }
  if (field === "execute" || field === "timedOut") {
    return typeof value === "boolean" ? value : undefined;
  }
  if (field === "sweepMode") {
    return value === "single-destination" || value === "per-chain-native" ? value : undefined;
  }
  if (field === "destinationSymbol") {
    return typeof value === "string" && /^[A-Z0-9]{2,12}$/u.test(value) ? value : undefined;
  }
  if (field === "estimatedFeesUsd" ||
    field === "maxEstimatedFeePerOperationUsd" ||
    field === "maxFeePerOperationUsd") {
    return typeof value === "string" && isBoundedUnsignedDecimalString(value) ? value : undefined;
  }
  return nonNegativeIntegerSummaryField(value);
}

function safeCompactLabel(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length === 0 || value.length > 80 || containsUnsafeLogText(value)) {
    return undefined;
  }
  return /^[A-Za-z][A-Za-z0-9_.-]*$/u.test(value) ? value : undefined;
}

function liveReadonlyDestination(summary: Record<string, unknown>): string | undefined {
  if (summary.sweepMode === "per-chain-native") {
    return "Each source chain native token; no bridge.";
  }
  if (summary.sweepMode !== "single-destination") {
    return undefined;
  }
  const destinationChainId = numericSummaryField(summary.destinationChainId);
  const destinationSymbol = stringSummaryField(summary.destinationSymbol);
  if (destinationChainId === undefined || !destinationSymbol) {
    return undefined;
  }
  const chainName = supportedChainById(destinationChainId)?.name ?? `chain ${destinationChainId}`;
  return `${destinationSymbol} on ${chainName}`;
}

function liveReadonlyFees(summary: Record<string, unknown>): Record<string, string> | undefined {
  const fees: Record<string, string> = {};
  const estimatedTotalUsd = stringSummaryField(summary.estimatedFeesUsd);
  if (estimatedTotalUsd && !containsUnsafeLogText(estimatedTotalUsd)) {
    fees.estimatedTotalUsd = estimatedTotalUsd;
  }
  const maxEstimatedPerOperationUsd = stringSummaryField(summary.maxEstimatedFeePerOperationUsd);
  if (maxEstimatedPerOperationUsd && !containsUnsafeLogText(maxEstimatedPerOperationUsd)) {
    fees.maxEstimatedPerOperationUsd = maxEstimatedPerOperationUsd;
  }
  const maxAllowedPerOperationUsd = stringSummaryField(summary.maxFeePerOperationUsd);
  if (maxAllowedPerOperationUsd && !containsUnsafeLogText(maxAllowedPerOperationUsd)) {
    fees.maxAllowedPerOperationUsd = maxAllowedPerOperationUsd;
  }
  return Object.keys(fees).length ? fees : undefined;
}

function liveReadonlyExpectedResult(summary: Record<string, unknown>): string | undefined {
  const executableStepCount = numericSummaryField(summary.executableStepCount);
  if (executableStepCount === undefined) {
    return undefined;
  }
  if (executableStepCount === 0) {
    return "No swaps would be submitted from this Preview.";
  }

  if (summary.sweepMode === "per-chain-native") {
    return "Executable ERC-20 dust can be swapped into each source chain native token; no bridge is used.";
  }

  if (summary.sweepMode === "single-destination") {
    const destinationChainId = numericSummaryField(summary.destinationChainId);
    const destinationSymbol = stringSummaryField(summary.destinationSymbol);
    if (destinationChainId !== undefined && destinationSymbol) {
      const chainName = supportedChainById(destinationChainId)?.name ?? `chain ${destinationChainId}`;
      return `Executable dust can be consolidated into ${destinationSymbol} on ${chainName}.`;
    }
  }

  return "Executable dust can be quoted for the selected Preview settings.";
}

function liveReadonlyRecommendedAction(summary: Record<string, unknown>): string | undefined {
  const executableStepCount = numericSummaryField(summary.executableStepCount);
  if (executableStepCount === undefined) {
    return undefined;
  }
  if (executableStepCount === 0) {
    const discoveredAssetCount = nonNegativeIntegerSummaryField(summary.balanceCount);
    if (discoveredAssetCount === 0) {
      return "No token assets were found in the active Agent Wallet. Confirm the intended Agent Wallet, then create a fresh Preview.";
    }
    return "Review skipped groups before requesting execution.";
  }
  const skippedCount = numericSummaryField(summary.skippedCount);
  if (skippedCount !== undefined && skippedCount > 0) {
    return "Review skipped group counts, then create a fresh Preview before execution.";
  }
  return "Create a fresh Preview before execution.";
}

function numericSummaryField(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function nonNegativeIntegerSummaryField(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function stringSummaryField(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

export function liveReadonlyRetryDelayMs(env: NodeJS.ProcessEnv): number {
  const value = env.SWEEP_DUST_AGENT_READ_ONLY_RETRY_DELAY_MS;
  if (!value) {
    return 5_000;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return 5_000;
  }
  return Math.min(Math.floor(parsed), 30_000);
}

export function liveReadonlyCommandTimeoutMs(env: NodeJS.ProcessEnv): number {
  const value = env.SWEEP_DUST_LIVE_READONLY_COMMAND_TIMEOUT_MS;
  if (!value) {
    return 30_000;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return 30_000;
  }
  return Math.min(Math.floor(parsed), 120_000);
}

export function liveReadonlyMatrixTimeoutMs(env: NodeJS.ProcessEnv): number {
  const value = env.SWEEP_DUST_LIVE_READONLY_MATRIX_TIMEOUT_MS;
  if (!value) {
    return focusedAllSupportedCustomScan(env) ? 600_000 : 240_000;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return focusedAllSupportedCustomScan(env) ? 600_000 : 240_000;
  }
  return Math.min(Math.floor(parsed), 600_000);
}

export function liveReadonlyAllSupportedScanTimeoutMs(env: NodeJS.ProcessEnv, matrixTimeoutMs: number): number {
  const defaultValue = focusedAllSupportedCustomScan(env) || inventoryOnlyDefaultScan(env)
    ? matrixTimeoutMs
    : Math.min(60_000, Math.floor(matrixTimeoutMs * 0.6));
  const value = env.SWEEP_DUST_LIVE_READONLY_ALL_SUPPORTED_SCAN_TIMEOUT_MS;
  if (!value) {
    return defaultValue;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return defaultValue;
  }
  return Math.min(Math.floor(parsed), matrixTimeoutMs);
}

function inventoryOnlyDefaultScan(env: NodeJS.ProcessEnv): boolean {
  return !env.SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS?.trim() &&
    !env.SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAIN?.trim() &&
    !env.SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAINS?.trim();
}

function focusedAllSupportedCustomScan(env: NodeJS.ProcessEnv): boolean {
  return env.SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM === "true" &&
    env.SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS?.trim().toLowerCase() === "all-supported";
}
export function liveReadonlyCliEnv(argv: string[], env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  assertKnownLiveReadonlyCliArguments(argv);
  assertLiveReadonlyAliasGroupNotCombined(argv, ["--destination-chain", "--destination-chain-id"]);
  assertLiveReadonlyAliasGroupNotCombined(argv, [
    "--max-fee-per-operation-usd",
    "--max-fee-per-transaction-usd",
    "--max-fees-usd",
  ]);
  assertLiveReadonlyAliasGroupNotCombined(argv, ["--max-slippage-percent", "--max-slippage"]);
  const nextEnv: NodeJS.ProcessEnv = { ...env };
  // The user-facing CLI previews the wallet currently active in Agent Wallet.
  // Programmatic callers still need to opt in explicitly at the core boundary.
  nextEnv.SWEEP_DUST_LIVE_READONLY_ACTIVE_WALLET_CONSENT = "READ_ACTIVE_AGENT_WALLET";
  const sourceChains = argValue(argv, "--source-chains");
  const sweepMode = argValue(argv, "--sweep-mode");
  const destinationChain = firstArgValue(argv, ["--destination-chain", "--destination-chain-id"]);
  const destinationSymbol = argValue(argv, "--destination-symbol");
  const destinationChains = argValue(argv, "--destination-chains");
  const riskMode = argValue(argv, "--risk-mode");
  const minDustUsd = argValue(argv, "--min-dust-usd");
  const maxDustUsd = argValue(argv, "--max-dust-usd");
  const maxFeePerOperationUsd = firstArgValue(argv, [
    "--max-fee-per-operation-usd",
    "--max-fee-per-transaction-usd",
  ]);
  const maxFeesUsd = argValue(argv, "--max-fees-usd");
  const maxSlippagePercent = firstArgValue(argv, ["--max-slippage-percent", "--max-slippage"]);
  const maxDurationMs = argValue(argv, "--max-duration-ms");
  const allSupportedScanTimeoutMs = argValue(argv, "--all-supported-scan-timeout-ms");
  const commandTimeoutMs = argValue(argv, "--command-timeout-ms");
  const hasCustomRouteFlag = Boolean(sourceChains || destinationChain || destinationChains || destinationSymbol);

  if (destinationSymbol && !destinationChain) {
    throw new SweepDustError(
      "--destination-symbol requires one --destination-chain",
      "INVARIANT_FAILED",
      { flag: "--destination-symbol" },
    );
  }
  if (destinationChains && destinationSymbol) {
    throw new SweepDustError(
      "--destination-symbol cannot be combined with --destination-chains",
      "INVARIANT_FAILED",
      { flags: ["--destination-symbol", "--destination-chains"] },
    );
  }
  if (sweepMode) {
    if (sweepMode !== "single-destination" && sweepMode !== "per-chain-native") {
      throw new SweepDustError(
        "--sweep-mode must be single-destination or per-chain-native",
        "INVARIANT_FAILED",
        { flag: "--sweep-mode" },
      );
    }
    nextEnv.SWEEP_DUST_SWEEP_MODE = sweepMode;
    nextEnv.SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM = "true";
  }
  if (hasCustomRouteFlag && !sweepMode && !nextEnv.SWEEP_DUST_SWEEP_MODE?.trim()) {
    throw new SweepDustError(
      "--sweep-mode is required for custom live-readonly routes",
      "INVARIANT_FAILED",
      { flag: "--sweep-mode" },
    );
  }
  if (sourceChains) {
    nextEnv.SWEEP_DUST_LIVE_READONLY_SOURCE_CHAINS = sourceChains;
    nextEnv.SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM = "true";
  }
  if (destinationChain) {
    if (destinationSymbol) {
      assertLiveReadonlyDestinationSymbolMatchesChain(destinationChain, destinationSymbol);
    }
    nextEnv.SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAIN = destinationChain;
    if (destinationSymbol) {
      nextEnv.SWEEP_DUST_LIVE_READONLY_DESTINATION_SYMBOL = destinationSymbol.trim().toUpperCase();
    }
    nextEnv.SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM = "true";
  }
  if (destinationChains) {
    nextEnv.SWEEP_DUST_LIVE_READONLY_DESTINATION_CHAINS = destinationChains;
    nextEnv.SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM = "true";
  }
  if (argv.includes("--custom-only")) {
    nextEnv.SWEEP_DUST_LIVE_READONLY_ONLY_CUSTOM = "true";
  }
  if (argv.includes("--dry-run")) {
    nextEnv.SWEEP_DUST_LIVE_READONLY_DRY_RUN = "true";
  }
  if (riskMode) {
    nextEnv.SWEEP_DUST_RISK_MODE = riskMode;
  }
  if (minDustUsd) {
    nextEnv.SWEEP_DUST_LIVE_READONLY_MIN_DUST_USD = liveReadonlyUsdFlag(minDustUsd, "--min-dust-usd");
  }
  if (maxDustUsd) {
    nextEnv.SWEEP_DUST_LIVE_READONLY_MAX_DUST_USD = liveReadonlyUsdFlag(maxDustUsd, "--max-dust-usd");
  }
  if (maxFeePerOperationUsd && maxFeesUsd) {
    throw new SweepDustError(
      "--max-fee-per-operation-usd and --max-fees-usd cannot be combined",
      "INVARIANT_FAILED",
      { flag: "--max-fee-per-operation-usd" },
    );
  }
  const feeUsd = maxFeePerOperationUsd ?? maxFeesUsd;
  if (feeUsd) {
    const boundedFeeUsd = liveReadonlyUsdFlag(
      feeUsd,
      maxFeePerOperationUsd ? "--max-fee-per-operation-usd" : "--max-fees-usd",
    );
    nextEnv.SWEEP_DUST_LIVE_READONLY_MAX_FEE_PER_OPERATION_USD = boundedFeeUsd;
    nextEnv.SWEEP_DUST_LIVE_READONLY_MAX_FEES_USD = boundedFeeUsd;
  }
  if (maxSlippagePercent) {
    if (
      !isBoundedUnsignedDecimalString(maxSlippagePercent) ||
      compareDecimalStrings(maxSlippagePercent, "10") > 0
    ) {
      throw new SweepDustError(
        "--max-slippage-percent must be a decimal from 0 to 10",
        "INVARIANT_FAILED",
        { flag: "--max-slippage-percent", min: "0", max: "10" },
      );
    }
    nextEnv.SWEEP_DUST_MAX_SLIPPAGE_PERCENT = maxSlippagePercent;
  }
  if (maxDurationMs) {
    nextEnv.SWEEP_DUST_LIVE_READONLY_MATRIX_TIMEOUT_MS = liveReadonlyPositiveIntegerFlag(
      maxDurationMs,
      "--max-duration-ms",
    );
  }
  if (allSupportedScanTimeoutMs) {
    nextEnv.SWEEP_DUST_LIVE_READONLY_ALL_SUPPORTED_SCAN_TIMEOUT_MS = liveReadonlyPositiveIntegerFlag(
      allSupportedScanTimeoutMs,
      "--all-supported-scan-timeout-ms",
    );
  }
  if (commandTimeoutMs) {
    nextEnv.SWEEP_DUST_LIVE_READONLY_COMMAND_TIMEOUT_MS = liveReadonlyPositiveIntegerFlag(
      commandTimeoutMs,
      "--command-timeout-ms",
    );
  }
  if (argv.includes("--allow-uneconomic-swaps")) {
    nextEnv.SWEEP_DUST_ALLOW_UNECONOMIC_SWAPS = "true";
  }
  if (argv.includes("--allow-external-token-risk-lookup")) {
    nextEnv.SWEEP_DUST_RISK_MODE = "include-unknown";
    nextEnv.SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO = "true";
    nextEnv.SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT =
      "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS";
    nextEnv.SWEEP_DUST_ERC20_METADATA_AUTO = "true";
    nextEnv.SWEEP_DUST_ERC20_METADATA_EXTERNAL_LOOKUP_CONSENT =
      "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS";
  }
  return nextEnv;
}

const liveReadonlyBooleanCliFlags = new Set([
  "--allow-uneconomic-swaps",
  "--allow-external-token-risk-lookup",
  "--custom-only",
  "--dry-run",
  "--help",
  "-h",
  "--summary-only",
  "--progress-jsonl",
]);

const liveReadonlyValueCliFlags = new Set([
  "--all-supported-scan-timeout-ms",
  "--command-timeout-ms",
  "--destination-chain",
  "--destination-chain-id",
  "--destination-chains",
  "--destination-symbol",
  "--max-dust-usd",
  "--max-duration-ms",
  "--max-fee-per-operation-usd",
  "--max-fee-per-transaction-usd",
  "--max-fees-usd",
  "--max-slippage",
  "--max-slippage-percent",
  "--min-dust-usd",
  "--risk-mode",
  "--scan-concurrency",
  "--source-chains",
  "--sweep-mode",
]);

function assertKnownLiveReadonlyCliArguments(argv: string[]): void {
  const seen = new Set<string>();
  const firstCliFlagIndex = argv.findIndex((argument) => argument.startsWith("-"));
  for (let index = firstCliFlagIndex === -1 ? argv.length : firstCliFlagIndex; index < argv.length; index += 1) {
    const argument = argv[index]!;
    if (!liveReadonlyBooleanCliFlags.has(argument) && !liveReadonlyValueCliFlags.has(argument)) {
      throw new SweepDustError("Unknown live-readonly CLI argument", "INVARIANT_FAILED", {
        argumentIndex: index,
      });
    }
    if (seen.has(argument)) {
      throw new SweepDustError("Duplicate live-readonly CLI argument", "INVARIANT_FAILED", { flag: argument });
    }
    seen.add(argument);
    if (!liveReadonlyValueCliFlags.has(argument)) {
      continue;
    }
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) {
      throw new SweepDustError("Missing live-readonly CLI argument value", "INVARIANT_FAILED", { flag: argument });
    }
    index += 1;
  }
}

function assertLiveReadonlyAliasGroupNotCombined(argv: string[], flags: readonly string[]): void {
  const presentFlags = flags.filter((flag) => argv.includes(flag));
  if (presentFlags.length > 1) {
    throw new SweepDustError("Conflicting live-readonly CLI argument aliases", "INVARIANT_FAILED", {
      flags: presentFlags,
    });
  }
}

function assertLiveReadonlyDestinationSymbolMatchesChain(destinationChain: string, destinationSymbol: string): void {
  const chainId = parseSupportedChainId(destinationChain, "--destination-chain");
  const expectedSymbol = supportedChainById(chainId)?.nativeTokenSymbol;
  if (!expectedSymbol || expectedSymbol.toUpperCase() !== destinationSymbol.trim().toUpperCase()) {
    throw new SweepDustError(
      "--destination-symbol must match the selected destination chain native token",
      "INVARIANT_FAILED",
      {
        flag: "--destination-symbol",
        destinationChainId: chainId,
        expectedSymbol,
      },
    );
  }
}

function liveReadonlyPositiveIntegerFlag(value: string, flag: string): string {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || !Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new SweepDustError(
      `${flag} must be a positive integer`,
      "INVARIANT_FAILED",
      { flag },
    );
  }
  return String(parsed);
}

function liveReadonlyUsdFlag(value: string, flag: string): string {
  if (!isBoundedUnsignedDecimalString(value)) {
    throw new SweepDustError(
      `${flag} must be a bounded USD decimal`,
      "INVARIANT_FAILED",
      { flag },
    );
  }
  return value;
}

export function liveReadonlyAllSupportedScanConcurrency(argv: string[], env: NodeJS.ProcessEnv): number {
  const parsed = parsePositiveInteger(
    argValue(argv, "--scan-concurrency") ??
      env["SWEEP_DUST_LIVE_READONLY_ALL_SUPPORTED_SCAN_CONCURRENCY"] ??
      env["SWEEP_DUST_SCAN_CONCURRENCY"],
  );
  if (parsed === undefined) {
    return 4;
  }
  return Math.min(parsed, 8);
}

function parsePositiveInteger(value: string | undefined): number | undefined {
  if (!value) {
    return undefined;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || !Number.isSafeInteger(parsed) || parsed <= 0) {
    return undefined;
  }
  return parsed;
}

function argValue(argv: string[], flag: string): string | undefined {
  const index = argv.indexOf(flag);
  if (index === -1) {
    return undefined;
  }
  const value = argv[index + 1];
  return value && !value.startsWith("--") ? value : undefined;
}

function firstArgValue(argv: string[], flags: readonly string[]): string | undefined {
  for (const flag of flags) {
    const value = argValue(argv, flag);
    if (value !== undefined) {
      return value;
    }
  }
  return undefined;
}

if (isDirectEntrypoint()) {
  main().catch((error: unknown) => {
    console.error(JSON.stringify(formatLiveReadonlyMatrixFatalError(error), liveReadonlyJsonReplacer, 2));
    process.exitCode = 1;
  });
}
