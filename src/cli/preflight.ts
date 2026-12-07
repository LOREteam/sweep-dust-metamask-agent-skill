import { isReviewedAgentWalletCliVersion } from "../config/agentWalletCliContract.js";
import type {
  AgentWalletExecutionGateway,
  AgentWalletExecutionCapabilities,
  AgentWalletReadOnlyOptions,
  AgentWalletStatusGateway,
} from "../agentWallet/gateway.js";
import { isAuthenticatedAgentWalletStatus } from "../agentWallet/authStatus.js";
import { parseUniqueToonReadinessFields } from "../agentWallet/toonFields.js";
import {
  agentWalletExecutionReadiness,
  sweepDustByokExecutionReadiness,
} from "../agentWallet/readiness.js";
import { agentWalletExecutionAuthority } from "../agentWallet/executionAuthority.js";
import type { TokenMetadata } from "../domain/types.js";
import { describeSweepJob, type SweepJobDiagnostics } from "../jobs/jobDiagnostics.js";
import type { SweepJobStore } from "../jobs/sweepJobStore.js";
import {
  assertSqliteStorageForExecution,
  persistentStorageKind,
  storageHardeningBlockersForExecution,
  type PersistentStorePaths,
} from "../storage/persistentStores.js";
import { localStateOptionsFromEnv } from "../storage/localState.js";
import { signedTokenRegistryRequiredForExecute, tokenRegistryGovernanceFindings } from "../config/tokenRegistry.js";
import {
  runWithAbortableTimeout,
  type AbortableTimeoutRunner,
} from "../domain/abort.js";

const defaultAgentWalletStatusTimeoutMs = 15_000;

export interface CliPreflightInput {
  agentWallet: AgentWalletStatusGateway & Partial<Pick<AgentWalletExecutionGateway, "executionCapabilities">>;
  jobStore: SweepJobStore;
  env: NodeJS.ProcessEnv;
  nowUnixSeconds?: number;
  tokenRegistryHash?: string;
  tokenRegistrySignatureVerified?: boolean;
  tokenRegistry?: TokenMetadata[];
  storagePaths?: PersistentStorePaths;
  nowMilliseconds?: () => number;
  timeoutRunner?: AbortableTimeoutRunner;
}

export interface CliPreflightCheck {
  id: "agent-wallet" | "execution-authority" | "storage" | "token-registry" | "quote-providers" | "active-job";
  status: "pass" | "block";
  message: string;
  blockers?: string[];
  details?: Record<string, unknown>;
  activeSweepId?: string;
  recoveryAction?: SweepJobDiagnostics["recoveryAction"];
  recoveryHint?: string;
}

export interface CliPreflightResult {
  mode: "preflight";
  ready: boolean;
  generatedAtUnixSeconds: number;
  durationMs: number;
  tokenRegistryHash?: string;
  activeSweepId?: string;
  activeJobDiagnostics?: SweepJobDiagnostics;
  checks: CliPreflightCheck[];
  blockers: string[];
  warnings: string[];
  quoteProviders: Array<{
    provider: "metamask-agent-wallet";
    enabled: true;
    configured: boolean;
    executionMode: "quote-only" | "unavailable";
    description: string;
    capabilitySummary: {
      reviewedCliMajor: number | null;
      quoteHandlesReady: boolean;
      statusPollingReady: boolean;
      sequentialFallback: true;
      experimentalExecutionDisabled: true;
      experimentalCapabilitiesAdvertised: boolean;
    };
    capabilities?: AgentWalletExecutionCapabilities;
  }>;
}

export interface CliPreflightSummaryOnlyReport {
  mode: "preflight";
  ready: boolean;
  checkCounts: {
    pass: number;
    block: number;
  };
  blockerCount: number;
  warningCount: number;
  provider: "metamask-agent-wallet";
  agentWallet: {
    ready: boolean;
    quoteHandlesReady: boolean;
    statusPollingReady: boolean;
    sequentialFallback: true;
    experimentalExecutionDisabled: true;
    experimentalCapabilitiesAdvertised: boolean;
  };
  storage: {
    ready: boolean;
  };
  tokenRegistry: {
    ready: boolean;
  };
  activeJob: {
    blocking: boolean;
  };
  recommendedAction: string;
}

export async function buildCliPreflight(input: CliPreflightInput): Promise<CliPreflightResult> {
  const nowMilliseconds = input.nowMilliseconds ?? Date.now;
  const startedAtMs = nowMilliseconds();
  const generatedAtUnixSeconds = input.nowUnixSeconds ?? Math.floor(startedAtMs / 1_000);
  const checks: CliPreflightCheck[] = [];
  const blockers: string[] = [];
  const warnings: string[] = [];
  const executionAuthority = agentWalletExecutionAuthority(input.env);

  if (!executionAuthority.verified && executionAuthority.blocker) {
    checks.push({
      id: "execution-authority",
      status: "block",
      message: "MetaMask Agent Wallet execution authority is not verified",
      blockers: [executionAuthority.blocker],
      details: {
        reasonCode: executionAuthority.reasonCode,
        recoveryAction: executionAuthority.recoveryAction,
      },
    });
  }

  try {
    const status = await (input.timeoutRunner ?? runWithAbortableTimeout)(
      (signal) => readAgentWalletStatus(input.agentWallet, input.env, { signal }),
      agentWalletStatusTimeoutMs(input.env),
    );
    if (status.executionReady) {
      checks.push({
        id: "agent-wallet",
        status: "pass",
        message: status.details.executionBoundary === "existing-wallet-local-bounded"
          ? "MetaMask Agent Wallet is ready for existing-wallet local execution"
          : "MetaMask Agent Wallet is ready for Guard Mode execution",
        details: status.details,
      });
    } else {
      blockers.push(...status.blockers);
      checks.push({
        id: "agent-wallet",
        status: "block",
        message: "MetaMask Agent Wallet is not ready for execution",
        blockers: status.blockers,
        details: status.details,
      });
    }
  } catch {
    const message = "Agent Wallet status is unavailable";
    blockers.push(message);
    checks.push({
      id: "agent-wallet",
      status: "block",
      message,
      blockers: [message],
    });
  }

  try {
    const storageKind = persistentStorageKind(input.env);
    localStateOptionsFromEnv(input.env);
    try {
      assertSqliteStorageForExecution(input.env);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Real execution requires SWEEP_DUST_STORAGE_KIND=sqlite";
      blockers.push(message);
      checks.push({
        id: "storage",
        status: "block",
        message: "Real execution requires SQLite storage",
        blockers: [message],
      });
    }
    if (storageKind === "sqlite") {
      const storageBlockers = input.storagePaths
        ? storageHardeningBlockersForExecution(input.storagePaths, input.env)
        : [];
      if (storageBlockers.length > 0) {
        blockers.push(...storageBlockers);
        checks.push({
          id: "storage",
          status: "block",
          message: "Real execution requires hardened local storage",
          blockers: storageBlockers,
        });
      } else {
        checks.push({
          id: "storage",
          status: "pass",
          message: "Using hardened SQLite storage",
        });
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Storage configuration is invalid";
    blockers.push(message);
    checks.push({
      id: "storage",
      status: "block",
      message,
      blockers: [message],
    });
  }

  const activeJob = input.jobStore.findActive();
  const activeJobDiagnostics = activeJob
    ? describeSweepJob(activeJob, generatedAtUnixSeconds)
    : undefined;
  if (activeJob) {
    const message = "A sweep job is already active";
    blockers.push(message);
    checks.push({
      id: "active-job",
      status: "block",
      message,
      activeSweepId: activeJob.sweepId,
      ...(activeJobDiagnostics
        ? {
            recoveryAction: activeJobDiagnostics.recoveryAction,
            recoveryHint: activeJobDiagnostics.recoveryHint,
          }
        : {}),
    });
  } else {
    checks.push({
      id: "active-job",
      status: "pass",
      message: "No active sweep job is blocking execution",
    });
  }

  if (signedTokenRegistryRequiredForExecute(input.env)) {
    if (input.tokenRegistrySignatureVerified) {
      const governanceFindings = input.tokenRegistry ? tokenRegistryGovernanceFindings(input.tokenRegistry) : [];
      if (governanceFindings.length > 0) {
        const message = "Real execution requires governed executable token registry metadata";
        blockers.push(message);
        checks.push({
          id: "token-registry",
          status: "block",
          message,
          blockers: [message],
        });
      } else {
        checks.push({
          id: "token-registry",
          status: "pass",
          message: "Token registry signature and executable metadata are verified",
        });
      }
    } else {
      const message = "Real execution requires a verified signed token registry";
      blockers.push(message);
      checks.push({
        id: "token-registry",
        status: "block",
        message,
        blockers: [message],
      });
    }
  }

  let quoteCapabilityReady = false;
  let executionCapabilities: AgentWalletExecutionCapabilities | undefined;
  try {
    const capabilities = await input.agentWallet.executionCapabilities?.();
    if (!isReviewedAgentWalletRequiredCapabilities(capabilities)) {
      throw new Error("all-quotes capability unavailable");
    }
    executionCapabilities = capabilities;
    quoteCapabilityReady = true;
    checks.push({
      id: "quote-providers",
      status: "pass",
      message: "MetaMask Agent Wallet read-only quote capabilities are verified",
      details: { capabilitySummary: agentWalletCapabilitySummary(capabilities) },
    });
  } catch {
    const message = "MetaMask Agent Wallet quote or execution capability is unavailable";
    blockers.push(message);
    checks.push({
      id: "quote-providers",
      status: "block",
      message,
      blockers: [message],
    });
  }
  const quoteProviders = [{
    provider: "metamask-agent-wallet" as const,
    enabled: true as const,
    configured: quoteCapabilityReady,
    executionMode: quoteCapabilityReady ? "quote-only" as const : "unavailable" as const,
    description: quoteCapabilityReady
      ? "MetaMask Agent Wallet read-only quote capabilities are verified; execution authority is not verified."
      : "MetaMask Agent Wallet quote or execution capability is unavailable.",
    capabilitySummary: agentWalletCapabilitySummary(executionCapabilities),
    ...(executionCapabilities ? { capabilities: publicAgentWalletCapabilities(executionCapabilities) } : {}),
  }];

  return {
    mode: "preflight",
    ready: blockers.length === 0 && executionAuthority.verified,
    generatedAtUnixSeconds,
    durationMs: Math.max(0, nowMilliseconds() - startedAtMs),
    ...(input.tokenRegistryHash ? { tokenRegistryHash: input.tokenRegistryHash } : {}),
    ...(activeJob ? { activeSweepId: activeJob.sweepId } : {}),
    ...(activeJobDiagnostics ? { activeJobDiagnostics } : {}),
    checks,
    blockers: blockers.length === 0 && executionAuthority.blocker
      ? [executionAuthority.blocker]
      : blockers,
    warnings,
    quoteProviders,
  };
}

export function formatCliPreflightSummaryOnlyReport(result: CliPreflightResult): CliPreflightSummaryOnlyReport {
  const provider = result.quoteProviders[0];
  const capabilitySummary = provider?.capabilitySummary;
  const checkStatus = (id: CliPreflightCheck["id"]): boolean =>
    result.checks.some((check) => check.id === id && check.status === "pass");
  return {
    mode: "preflight",
    ready: result.ready,
    checkCounts: {
      pass: result.checks.filter((check) => check.status === "pass").length,
      block: result.checks.filter((check) => check.status === "block").length,
    },
    blockerCount: result.blockers.length,
    warningCount: result.warnings.length,
    provider: "metamask-agent-wallet",
    agentWallet: {
      ready: checkStatus("agent-wallet"),
      quoteHandlesReady: capabilitySummary?.quoteHandlesReady === true,
      statusPollingReady: capabilitySummary?.statusPollingReady === true,
      sequentialFallback: true,
      experimentalExecutionDisabled: true,
      experimentalCapabilitiesAdvertised: capabilitySummary?.experimentalCapabilitiesAdvertised === true,
    },
    storage: {
      ready: checkStatus("storage"),
    },
    tokenRegistry: {
      ready: checkStatus("token-registry"),
    },
    activeJob: {
      blocking: result.checks.some((check) => check.id === "active-job" && check.status === "block"),
    },
    recommendedAction: preflightRecommendedAction(result),
  };
}

function preflightRecommendedAction(result: CliPreflightResult): string {
  if (result.ready) {
    return "Run a fresh Preview before execution.";
  }
  const agentWalletBlockers = result.checks
    .find((check) => check.id === "agent-wallet" && check.status === "block")
    ?.blockers ?? [];
  if (agentWalletBlockers.some((blocker) => blocker === "Agent Wallet is not authenticated" ||
    blocker === "Agent Wallet status is unavailable")) {
    return "Reconnect MetaMask Agent Wallet, then rerun Preflight.";
  }
  if (agentWalletBlockers.some((blocker) => blocker === "Wallet mode must be server-wallet or server" ||
    blocker === "Trading mode must be guard")) {
    return "Set up MetaMask Agent Wallet in Guard Mode, then rerun Preflight.";
  }
  if (agentWalletBlockers.length > 0) {
    return "Check MetaMask Agent Wallet setup, then rerun Preflight.";
  }
  return "Fix blockers, then rerun Preflight.";
}

function agentWalletCapabilitySummary(
  capabilities: AgentWalletExecutionCapabilities | undefined,
): CliPreflightResult["quoteProviders"][number]["capabilitySummary"] {
  const parsedMajor = capabilities?.cliMajor
    ?? (capabilities?.cliVersion ? Number(capabilities.cliVersion.split(".")[0]) : undefined);
  return {
    reviewedCliMajor: parsedMajor !== undefined && Number.isSafeInteger(parsedMajor) ? parsedMajor : null,
    quoteHandlesReady: capabilities?.quoteIdExecute === true,
    statusPollingReady: capabilities?.pollingIdWatch === true && capabilities?.quoteIdStatus === true,
    sequentialFallback: true,
    experimentalExecutionDisabled: true,
    experimentalCapabilitiesAdvertised: capabilities
      ? capabilities.smarterSwapRouting || capabilities.gaslessSwap || capabilities.atomicMultiTokenBatch
      : false,
  };
}

export function cliPreflightExitCode(result: Pick<CliPreflightResult, "ready">): number {
  return result.ready ? 0 : 2;
}

function isReviewedAgentWalletRequiredCapabilities(
  capabilities: unknown,
): capabilities is AgentWalletExecutionCapabilities {
  if (!capabilities || typeof capabilities !== "object") {
    return false;
  }
  const value = capabilities as Record<string, unknown>;
  const cliCompatible = isReviewedAgentWalletCliVersion(
    typeof value["cliVersion"] === "string" ? value["cliVersion"] : undefined,
  ) || (
    typeof value["cliMajor"] === "number"
    && Number.isSafeInteger(value["cliMajor"])
    && [5, 6, 8].includes(value["cliMajor"])
  );
  return cliCompatible
    && value["quoteIdExecute"] === true
    && value["pollingIdWatch"] === true
    && value["quoteIdStatus"] === true
    && value["quoteStrategy"] === true
    && value["allQuotes"] === true
    && value["transferGasToken"] === true
    && typeof value["smarterSwapRouting"] === "boolean"
    && typeof value["gaslessSwap"] === "boolean"
    && typeof value["atomicMultiTokenBatch"] === "boolean"
    && value["integratorServiceFee"] === false;
}

function publicAgentWalletCapabilities(
  capabilities: AgentWalletExecutionCapabilities,
): AgentWalletExecutionCapabilities {
  return {
    ...capabilities,
    smarterSwapRouting: false,
    gaslessSwap: false,
    atomicMultiTokenBatch: false,
  };
}

async function readAgentWalletStatus(
  agentWallet: AgentWalletStatusGateway,
  env: NodeJS.ProcessEnv,
  options: AgentWalletReadOnlyOptions = {},
): Promise<{
  executionReady: boolean;
  blockers: string[];
  details: {
    authenticated: boolean;
    walletMode: string;
    tradingMode: string;
    executionBoundary: string;
  };
}> {
  const activeAddress = await agentWallet.walletAddress(options);
  const authStatus = await agentWallet.authStatus(options);
  const initShow = await agentWallet.initShow(options);
  const authFields = parseUniqueToonReadinessFields(authStatus, ["authenticated", "status"]);
  const initFields = parseUniqueToonReadinessFields(initShow, ["walletMode", "tradingMode", "mnemonicEncrypted"]);
  const authenticated = isAuthenticatedAgentWalletStatus(authFields);
  const walletMode = initFields["walletMode"] ?? "unknown";
  const tradingMode = initFields["tradingMode"] ?? "unknown";
  const genericReadiness = agentWalletExecutionReadiness(
    authenticated,
    walletMode,
    tradingMode,
    env,
    initFields["mnemonicEncrypted"],
  );
  const readiness = genericReadiness.executionBoundary === "existing-wallet-local-bounded"
    ? sweepDustByokExecutionReadiness({
        authenticated,
        walletMode,
        tradingMode,
        mnemonicEncrypted: initFields["mnemonicEncrypted"],
        activeAddress,
        env,
      })
    : genericReadiness;

  return {
    executionReady: readiness.executionReady,
    blockers: readiness.blockers,
    details: {
      authenticated,
      walletMode,
      tradingMode,
      executionBoundary: readiness.executionBoundary,
    },
  };
}

function agentWalletStatusTimeoutMs(env: NodeJS.ProcessEnv): number {
  const parsed = Number(env["SWEEP_DUST_AGENT_STATUS_TIMEOUT_MS"]);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return defaultAgentWalletStatusTimeoutMs;
  }
  return Math.floor(parsed);
}
