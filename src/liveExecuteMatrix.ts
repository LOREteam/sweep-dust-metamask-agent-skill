import "./loadDotenv.js";

import { createConfiguredAgentWalletAdapter } from "./agentWallet/agentWalletFactory.js";
import { buildDoctorReport } from "./cli/doctor.js";
import { supportedChainById } from "./config/chains.js";
import {
  parseSupportedChainId,
  parseSupportedSourceChainSelection,
  SUPPORTED_CHAIN_IDS,
} from "./config/supportedChains.js";
import {
  formatLiveExecuteMatrixFatalError,
  liveExecuteJsonReplacer,
  runLiveExecuteMatrix,
} from "./cli/liveExecuteMatrix.js";
import { recordVerifiedLiveCanaryEvidence } from "./cli/liveCanaryEvidence.js";
import {
  createPersistentJobStore,
  createPersistentStatusStore,
  type PersistentStorePaths,
} from "./storage/persistentStores.js";

interface LiveExecutePreflightReport {
  ok: boolean;
  mode: "live-execute-preflight";
  execute: false;
  generatedAtUnixSeconds: number;
  route?: {
    sweepMode?: string;
    sourceChainIds?: number[];
    destinationChainId?: number;
    destinationSymbol?: string;
  };
  caps?: Record<string, unknown>;
  hashes?: Record<string, unknown>;
  live?: {
    ready?: boolean;
    blockers?: unknown[];
    warnings?: unknown[];
  };
  check?: {
    id?: string;
    status?: string;
    message?: string;
    details?: Record<string, unknown>;
  };
}

async function main(): Promise<void> {
  if (liveExecuteHelpRequested(process.argv)) {
    process.stdout.write(liveExecuteHelpText());
    return;
  }
  if (process.argv.includes("--preflight-only")) {
    const doctor = buildDoctorReport(process.env);
    const liveCheck = doctor.checks.find((check) => check.id === "live-execute-readiness");
    const report: LiveExecutePreflightReport = {
      ok: doctor.live.ready,
      mode: "live-execute-preflight",
      execute: false,
      generatedAtUnixSeconds: Math.floor(Date.now() / 1_000),
      ...safePreflightExecutionSettings(process.env),
      live: doctor.live,
      ...(liveCheck
        ? {
          check: {
            id: liveCheck.id,
            status: liveCheck.status,
            message: liveCheck.message,
            ...(liveCheck.details ? { details: liveCheck.details } : {}),
          },
        }
        : {}),
    };
    console.log(JSON.stringify(
      process.argv.includes("--summary-only") ? formatLiveExecutePreflightSummaryOnlyReport(report) : report,
      null,
      2,
    ));
    process.exitCode = report.ok ? 0 : 1;
    return;
  }

  const agentWallet = createConfiguredAgentWalletAdapter({ env: process.env });
  const paths = persistentStorePaths(process.env);
  const report = await runLiveExecuteMatrix({
    agentWallet,
    statusStore: createPersistentStatusStore(paths),
    jobStore: createPersistentJobStore(paths),
  });
  report.summary["canaryEvidenceRecorded"] = recordVerifiedLiveCanaryEvidence({ report });
  console.log(JSON.stringify(report, liveExecuteJsonReplacer, 2));
  process.exitCode = report.ok ? 0 : 1;
}

export function liveExecuteHelpRequested(argv: string[]): boolean {
  return argv.includes("--help") || argv.includes("-h");
}

export function liveExecuteHelpText(): string {
  return [
    "Usage: npm.cmd run e2e:live-execute -- [options]",
    "",
    "Safety options:",
    "  --preflight-only  Report bounded readiness without requesting quotes or executing swaps.",
    "  --summary-only    With --preflight-only, emit compact output without internal binding hashes.",
    "  -h, --help        Print this help without accessing Agent Wallet.",
    "",
    "Real execution is configured only through the documented SWEEP_DUST_LIVE_EXECUTE_* guards.",
    "A fresh reviewed Preview and exact consent are required before every live run.",
    "",
  ].join("\n");
}

export function formatLiveExecutePreflightSummaryOnlyReport(report: LiveExecutePreflightReport): Record<string, unknown> {
  const missingBinding = typeof report.hashes?.previewHash !== "string" ||
    typeof report.hashes?.tokenRegistryHash !== "string";
  return {
    ok: report.ok,
    mode: report.mode,
    execute: false,
    route: report.route
      ? {
          sweepMode: report.route.sweepMode,
          sourceChainCount: Array.isArray(report.route.sourceChainIds) ? report.route.sourceChainIds.length : 0,
          ...(report.route.destinationChainId !== undefined
            ? {
                destinationChainId: report.route.destinationChainId,
                destinationSymbol: report.route.destinationSymbol,
              }
            : {}),
        }
      : undefined,
    capCount: report.caps ? Object.keys(report.caps).length : 0,
    bindingChecks: {
      previewHashPresent: typeof report.hashes?.previewHash === "string",
      tokenRegistryHashPresent: typeof report.hashes?.tokenRegistryHash === "string",
    },
    live: {
      ready: report.live?.ready === true,
      blockerCount: Array.isArray(report.live?.blockers) ? report.live.blockers.length : 0,
      warningCount: Array.isArray(report.live?.warnings) ? report.live.warnings.length : 0,
      checkStatus: report.check?.status ?? "missing",
    },
    recommendedAction: report.ok
      ? "Run a fresh Preview and collect exact consent before execute."
      : missingBinding
      ? "Create a fresh Preview in the local Skill/UI session, then approve that exact Preview before execute."
      : "Fix blockers, then rerun live execute preflight.",
  };
}

function safePreflightExecutionSettings(env: NodeJS.ProcessEnv): Record<string, unknown> {
  return {
    ...safePreflightRoute(env),
    ...safePreflightCaps(env),
    ...safePreflightHashes(env),
  };
}

function safePreflightRoute(env: NodeJS.ProcessEnv): Record<string, unknown> {
  const sweepMode = env["SWEEP_DUST_SWEEP_MODE"]?.trim() === "per-chain-native"
    ? "per-chain-native"
    : "single-destination";
  const sourceChains = env["SWEEP_DUST_LIVE_EXECUTE_SOURCE_CHAINS"]?.trim();
  const destinationChain = env["SWEEP_DUST_LIVE_EXECUTE_DESTINATION_CHAIN"]?.trim();
  const destinationSymbol = env["SWEEP_DUST_LIVE_EXECUTE_DESTINATION_SYMBOL"]?.trim();
  if (!sourceChains || (sweepMode === "single-destination" && (!destinationChain || !destinationSymbol))) return {};

  try {
    const sourceChainIds = parseSupportedSourceChainSelection(
      sourceChains.split(","),
      SUPPORTED_CHAIN_IDS,
      "SWEEP_DUST_LIVE_EXECUTE_SOURCE_CHAINS",
    );
    if (sweepMode === "per-chain-native") {
      return {
        route: {
          sweepMode,
          sourceChainIds,
        },
      };
    }
    const destinationChainId = parseSupportedChainId(
      destinationChain!,
      "SWEEP_DUST_LIVE_EXECUTE_DESTINATION_CHAIN",
    );
    const expectedSymbol = supportedChainById(destinationChainId)?.nativeTokenSymbol;
    if (!expectedSymbol || destinationSymbol!.toUpperCase() !== expectedSymbol.toUpperCase()) {
      return {};
    }
    return {
      route: {
        sweepMode,
        sourceChainIds,
        destinationChainId,
        destinationSymbol: expectedSymbol,
      },
    };
  } catch {
    return {};
  }
}

function safePreflightCaps(env: NodeJS.ProcessEnv): Record<string, unknown> {
  const caps: Record<string, string> = {};
  addSafeDecimalCap(caps, "minDustUsd", env["SWEEP_DUST_LIVE_EXECUTE_MIN_DUST_USD"]);
  addSafeDecimalCap(caps, "maxDustUsd", env["SWEEP_DUST_LIVE_EXECUTE_MAX_DUST_USD"]);
  addSafeDecimalCap(
    caps,
    "maxFeePerOperationUsd",
    liveExecuteFeePerOperationUsdEnvValue(env),
  );
  addSafeIntegerCap(caps, "maxOperationCount", env["SWEEP_DUST_LIVE_EXECUTE_MAX_OPERATION_COUNT"]);
  addSafeDecimalCap(caps, "nativeReserveUsd", env["SWEEP_DUST_LIVE_EXECUTE_NATIVE_GAS_RESERVE_USD"]);
  addSafeDecimalCap(caps, "minNetUsd", env["SWEEP_DUST_LIVE_EXECUTE_MIN_NET_USD"]);

  const riskMode = env["SWEEP_DUST_RISK_MODE"]?.trim();
  if (riskMode === "safe-only" || riskMode === "include-unknown") {
    caps.riskMode = riskMode;
  }
  if (env["SWEEP_DUST_ALLOW_UNECONOMIC_SWAPS"] === "true") {
    caps.allowUneconomicSwaps = "true";
  }

  return Object.keys(caps).length > 0 ? { caps } : {};
}

function liveExecuteFeePerOperationUsdEnvValue(env: NodeJS.ProcessEnv): string | undefined {
  return env["SWEEP_DUST_LIVE_EXECUTE_MAX_FEE_PER_OPERATION_USD"]
    ?? env["SWEEP_DUST_LIVE_EXECUTE_MAX_FEES_USD"];
}

function addSafeDecimalCap(target: Record<string, string>, key: string, value: string | undefined): void {
  const trimmed = value?.trim();
  if (!trimmed || trimmed.length > 32 || !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(trimmed)) return;
  target[key] = trimmed;
}

function addSafeIntegerCap(target: Record<string, string>, key: string, value: string | undefined): void {
  const trimmed = value?.trim();
  if (!trimmed || trimmed.length > 9 || !/^[1-9]\d*$/.test(trimmed)) return;
  target[key] = trimmed;
}

function safePreflightHashes(env: NodeJS.ProcessEnv): Record<string, unknown> {
  const hashes: Record<string, string> = {};
  addSafeHash(hashes, "previewHash", env["SWEEP_DUST_LIVE_EXECUTE_EXPECTED_PREVIEW_HASH"]);
  addSafeHash(hashes, "tokenRegistryHash", env["SWEEP_DUST_LIVE_EXECUTE_EXPECTED_TOKEN_REGISTRY_HASH"]);
  return Object.keys(hashes).length > 0 ? { hashes } : {};
}

function addSafeHash(target: Record<string, string>, key: string, value: string | undefined): void {
  const trimmed = value?.trim();
  if (!trimmed || !/^[0-9a-fA-F]{64}$/.test(trimmed)) return;
  target[key] = trimmed;
}

function persistentStorePaths(env: NodeJS.ProcessEnv): PersistentStorePaths {
  return {
    statePath: env["SWEEP_DUST_STATE_PATH"] ?? ".sweep-dust/state.json",
    jobLogPath: env["SWEEP_DUST_JOB_LOG_PATH"] ?? ".sweep-dust/jobs.jsonl",
    auditLogPath: env["SWEEP_DUST_AUDIT_LOG_PATH"] ?? ".sweep-dust/audit.jsonl",
    sqlitePath: env["SWEEP_DUST_SQLITE_PATH"] ?? ".sweep-dust/state.sqlite",
  };
}

main().catch((error: unknown) => {
  console.error(JSON.stringify(formatLiveExecuteMatrixFatalError(error), liveExecuteJsonReplacer, 2));
  process.exitCode = 1;
});
