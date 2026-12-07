import { existsSync } from "node:fs";
import { dirname } from "node:path";

import {
  DEFAULT_TOKEN_REGISTRY_PATH,
  loadTokenRegistryWithMetadata,
  readTokenRegistryPublicKeyFile,
  tokenRegistryGovernanceFindings,
} from "../config/tokenRegistry.js";
import { agentWalletAdapterMode } from "../agentWallet/agentWalletFactory.js";
import { AgentWalletAdapter } from "../agentWallet/agentWalletAdapter.js";
import {
  resolveTrustedAgentWalletEntryPoint,
  SpawnCommandRunner,
  type CommandRunner,
} from "../agentWallet/commandRunner.js";
import { normalizeSuccessfulReadOnlyCommandResult } from "../agentWallet/readOnlyCommandResult.js";
import { isAuthenticatedAgentWalletStatus } from "../agentWallet/authStatus.js";
import {
  parseUniqueToonReadinessFields,
} from "../agentWallet/toonFields.js";
import {
  isSupportedNodeRuntime,
  MINIMUM_NODE_RANGE,
} from "../config/runtimeRequirements.js";
import {
  isReviewedAgentWalletCliVersion,
  parseAgentWalletCliVersion,
} from "../config/agentWalletCliContract.js";
import {
  agentWalletExecutionReadiness,
  existingWalletLocalExecuteConsent,
} from "../agentWallet/readiness.js";
import { agentWalletRuntimeEnv } from "../agentWallet/byokRuntimeEnv.js";
import {
  agentWalletExecutionAuthority,
  agentWalletExecutionAuthorityBlocker,
  agentWalletExecutionAuthorityReasonCode,
  agentWalletExecutionAuthorityRecoveryAction,
} from "../agentWallet/executionAuthority.js";
import { SUPPORTED_CHAINS } from "../config/chains.js";
import { validateTokenSafetyFeedConfig } from "../risk/tokenSafetyFeed.js";
import { validateConfiguredLocalApiToken } from "../security/localApiToken.js";
import {
  persistentStorageKind,
  storageHardeningBlockersForExecution,
  type PersistentStorageKind,
  type PersistentStorePaths,
} from "../storage/persistentStores.js";
import { inspectSqliteIntegrity } from "../storage/sqliteStores.js";
import { localStateOptionsFromEnv } from "../storage/localState.js";
import { buildStorageHardeningReport } from "../storage/storageHardening.js";
import { inspectStorageCapacity } from "../storage/storageCapacity.js";
import { inspectPrivateLocalDirectorySecurity } from "../storage/privateLocalPath.js";
import { customLiveExecuteScenarioId, liveExecuteScenarioIds } from "./liveExecuteMatrix.js";
import {
  parseSupportedChainId,
  parseSupportedSourceChainSelection,
  SUPPORTED_CHAIN_IDS,
} from "../config/supportedChains.js";

type DoctorStatus = "pass" | "warn" | "block";
const liveExecuteMaxDustUsd = 100;
const liveExecuteMaxFeePerOperationUsd = 25;
type LiveExecuteGuardInvalidReason =
  | "invalid_decimal"
  | "exceeds_live_execute_hard_cap_25"
  | "exceeds_live_execute_hard_cap_100";
type DoctorLiveNextAction =
  | "ready"
  | "fix-invalid-guards"
  | "harden-storage"
  | "install-reviewed-agent-wallet-cli"
  | "install-verified-agent-wallet-bundle"
  | "refresh-agent-wallet-session"
  | "set-live-guards";

export interface DoctorCheck {
  id: string;
  status: DoctorStatus;
  message: string;
  details?: Record<string, unknown>;
}

export interface DoctorReport {
  ok: boolean;
  checks: DoctorCheck[];
  live: DoctorLiveReadinessSummary;
}

export interface DoctorLiveReadinessSummary {
  ready: boolean;
  status: DoctorStatus;
  nextAction: DoctorLiveNextAction;
  missing: string[];
  empty: string[];
  invalid: string[];
  storageBlockerCount: number;
  sourceWalletExecutionMode?: string;
}

export interface DoctorCliOptions {
  offline: boolean;
  summaryOnly: boolean;
  help: boolean;
}

const offlineExternalEvidenceBlockers = [
  "fresh-terminal-canary-evidence",
  "independent-final-bundle-review",
  "cross-platform-runtime-evidence",
] as const;

export function parseDoctorCliArgs(args: readonly string[]): DoctorCliOptions {
  const seen = new Set<string>();
  for (const arg of args) {
    if (!["--offline", "--summary-only", "--help"].includes(arg) || seen.has(arg)) {
      throw new Error("Doctor accepts only unique --offline, --summary-only, and --help flags");
    }
    seen.add(arg);
  }
  return {
    offline: seen.has("--offline"),
    summaryOnly: seen.has("--summary-only"),
    help: seen.has("--help"),
  };
}

export function doctorHelp(): string {
  return [
    "Usage: npm.cmd run doctor -- [--offline] [--summary-only]",
    "  --offline       Run local checks without loading .env or invoking Agent Wallet CLI/network probes.",
    "  --summary-only  Print only bounded counts, safe check ids, and blocker categories.",
  ].join("\n");
}

export function formatDoctorSummaryOnlyReport(report: DoctorReport): Record<string, unknown> {
  const checkCounts = { pass: 0, warn: 0, block: 0 };
  const blockingCheckIds: string[] = [];
  for (const check of report.checks) {
    checkCounts[check.status] += 1;
    if (check.status === "block" && /^[a-z0-9-]{1,80}$/u.test(check.id)) {
      blockingCheckIds.push(check.id);
    }
  }
  return {
    ok: report.ok,
    checkCounts,
    blockerCount: checkCounts.block,
    warningCount: checkCounts.warn,
    ...(blockingCheckIds.length > 0 ? { blockingCheckIds } : {}),
    live: {
      ready: report.live.ready,
      status: report.live.status,
      nextAction: report.live.nextAction,
      storageBlockerCount: report.live.storageBlockerCount,
    },
  };
}

export function formatDoctorOfflineSummaryOnlyReport(report: DoctorReport): Record<string, unknown> {
  const externalCheckIds = new Set(["agent-wallet-execution-authority"]);
  const offlineFixable = report.checks
    .filter((check) => check.status !== "pass" && !externalCheckIds.has(check.id))
    .map((check) => check.id)
    .filter((id) => /^[a-z0-9-]{1,80}$/u.test(id));
  const authorityBlocked = report.checks.some((check) =>
    check.id === "agent-wallet-execution-authority" && check.status !== "pass"
  );
  const externalBlockers = [
    ...(authorityBlocked ? ["agent-wallet-execution-authority"] : []),
    ...offlineExternalEvidenceBlockers,
  ];
  const checkCounts = { pass: 0, warn: 0, block: 0 };
  for (const check of report.checks) {
    checkCounts[check.status] += 1;
  }
  return {
    ok: offlineFixable.length === 0 && externalBlockers.length === 0,
    mode: "offline",
    offlineReady: offlineFixable.length === 0,
    submissionReady: false,
    checkCounts,
    offlineFixable,
    externalBlockers,
    probesPerformed: {
      envFile: false,
      agentWalletCli: false,
      network: false,
    },
  };
}

export function buildDoctorReport(env: NodeJS.ProcessEnv = process.env): DoctorReport {
  const liveExecuteReadiness = liveExecuteReadinessCheck(env);
  const storage = storageCheck(env);
  const checks: DoctorCheck[] = [
    nodeRuntimeCheck(),
    agentWalletAdapterCheck(env),
    mmCliPathCheck(env),
    mmHomeCheck(env),
    tokenRegistryCheck(env),
    storage,
    previewIntentSecretCheck(env),
    apiTokenCheck(env),
    tokenSafetyFeedCheck(env),
    readOnlyDiscoveryCheck(env),
    liveExecuteReadiness,
  ];

  return {
    ok: checks.every((check) => check.status !== "block"),
    checks,
    live: storage.status === "block"
      ? {
        ...liveReadinessSummary(liveExecuteReadiness),
        ready: false,
        status: "block",
        nextAction: "harden-storage",
      }
      : liveReadinessSummary(liveExecuteReadiness),
  };
}

export function nodeRuntimeCheck(nodeVersion: string = process.versions.node): DoctorCheck {
  const parsed = parseNodeVersion(nodeVersion);
  const supported = isSupportedNodeRuntime(nodeVersion);
  if (supported && parsed) {
    return {
      id: "node-runtime",
      status: "pass",
      message: "Node.js runtime supports node:sqlite and verified backup",
      details: {
        requiredNode: MINIMUM_NODE_RANGE,
        currentMajor: parsed.major,
        currentMinor: parsed.minor,
      },
    };
  }
  return {
    id: "node-runtime",
    status: "block",
    message: "Node.js runtime must support node:sqlite and verified backup",
    details: {
      requiredNode: MINIMUM_NODE_RANGE,
      ...(parsed ? { currentMajor: parsed.major, currentMinor: parsed.minor } : { currentVersionParseable: false }),
      recoveryAction: "Run project commands with the bundled Node 24 runtime, for example D:\\npm.cmd on this workspace.",
    },
  };
}

function parseNodeVersion(nodeVersion: string): { major: number; minor: number } | undefined {
  const match = /^(\d+)\.(\d+)\./.exec(nodeVersion.trim());
  if (!match) {
    return undefined;
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
  };
}

function agentWalletAdapterCheck(env: NodeJS.ProcessEnv): DoctorCheck {
  const raw = env["SWEEP_DUST_AGENT_WALLET_ADAPTER"]?.trim().toLowerCase();
  if (raw === "native") {
    return {
      id: "agent-wallet-adapter",
      status: "block",
      message: "Native MetaMask Agent Wallet API adapter is selected but no typed native client is configured in the local MVP",
      details: {
        mode: "native",
        configured: false,
      },
    };
  }
  if (raw && raw !== "cli") {
    return {
      id: "agent-wallet-adapter",
      status: "warn",
      message: "Unknown SWEEP_DUST_AGENT_WALLET_ADAPTER value; falling back to the CLI adapter",
      details: {
        mode: agentWalletAdapterMode(env),
      },
    };
  }
  return {
    id: "agent-wallet-adapter",
    status: "pass",
    message: "Using MetaMask Agent Wallet CLI adapter",
    details: {
      mode: "cli",
    },
  };
}

function mmCliPathCheck(env: NodeJS.ProcessEnv): DoctorCheck {
  const hasMmCliPath = Object.prototype.hasOwnProperty.call(env, "MM_CLI_PATH");
  const value = env["MM_CLI_PATH"]?.trim();
  const entryPoint = resolveTrustedAgentWalletEntryPoint(env);
  if (entryPoint) {
    return {
      id: "mm-cli-path",
      status: "pass",
      message: value
        ? "MM_CLI_PATH resolves to the reviewed MetaMask Agent Wallet package"
        : "Using the standard reviewed MetaMask Agent Wallet installation",
      details: {
        ...(hasMmCliPath ? { envPresent: true, empty: !value } : {}),
        source: value ? "explicit-reviewed-package" : "standard-global-package",
      },
    };
  }
  return {
    id: "mm-cli-path",
    status: value ? "warn" : "block",
    message: value
      ? "MM_CLI_PATH does not resolve to the reviewed MetaMask Agent Wallet package"
      : "Reviewed MetaMask Agent Wallet package was not found",
    ...(hasMmCliPath ? { details: { envPresent: true, empty: !value } } : {}),
  };
}

function mmHomeCheck(env: NodeJS.ProcessEnv): DoctorCheck {
  const byokMode = env["SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE"]?.trim() ===
    "existing-wallet-local-bounded";
  let value: string | undefined;
  try {
    value = agentWalletRuntimeEnv(env)["MM_HOME"];
  } catch {
    return {
      id: "mm-home",
      status: "block",
      message: "Dedicated BYOK Agent Wallet profile is not isolated",
      details: { profileKind: "byok" },
    };
  }
  if (!value) {
    return {
      id: "mm-home",
      status: "block",
      message: "MM_HOME is not set",
    };
  }
  const exists = existsSync(value);
  if (byokMode) {
    return {
      id: "mm-home",
      status: exists ? "pass" : "block",
      message: exists
        ? "Dedicated BYOK Agent Wallet profile is configured"
        : "Dedicated BYOK Agent Wallet profile directory was not found",
      details: { profileKind: "byok" },
    };
  }
  return {
    id: "mm-home",
    status: exists ? "pass" : "warn",
    message: exists ? "MM_HOME is configured" : "MM_HOME is set but the directory was not found",
  };
}

function tokenRegistryCheck(env: NodeJS.ProcessEnv): DoctorCheck {
  const registryPath = env["SWEEP_DUST_TOKEN_REGISTRY_PATH"] || DEFAULT_TOKEN_REGISTRY_PATH;
  try {
    const registry = loadTokenRegistryWithMetadata(registryPath, {
      publicKeyPem: nonEmptyEnvValue(env["SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY"]) ??
        readPublicKeyFromPath(env["SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY_PATH"]),
      signaturePath: env["SWEEP_DUST_TOKEN_REGISTRY_SIGNATURE_PATH"],
    });
    const governanceFindings = tokenRegistryGovernanceFindings(registry.tokens);
    return {
      id: "token-registry",
      status: "pass",
      message: "Token registry loaded",
      details: {
        sourcePath: registry.metadata.sourcePath,
        sha256: registry.metadata.sha256,
        tokenCount: registry.metadata.tokenCount,
        signatureVerified: registry.metadata.signature.verified,
        publicKeyFingerprint: registry.metadata.signature.publicKeyFingerprint ?? null,
        governedExecutableMetadata: governanceFindings.length === 0,
        governanceFindingCount: governanceFindings.length,
      },
    };
  } catch (error) {
    return {
      id: "token-registry",
      status: "block",
      message: error instanceof Error ? error.message : "Token registry could not be loaded",
    };
  }
}

function nonEmptyEnvValue(value: string | undefined): string | undefined {
  return value?.trim() ? value : undefined;
}

function readPublicKeyFromPath(publicKeyPath: string | undefined): string | undefined {
  if (!publicKeyPath?.trim()) {
    return undefined;
  }
  return readTokenRegistryPublicKeyFile(publicKeyPath);
}

export async function runDoctorReport(options: {
  env?: NodeJS.ProcessEnv;
  commandRunner?: CommandRunner;
  offline?: boolean;
} = {}): Promise<DoctorReport> {
  const env = options.env ?? process.env;
  const report = buildDoctorReport(env);
  if (options.offline) {
    const authority = agentWalletExecutionAuthority(env);
    const authorityCheck: DoctorCheck = authority.verified
      ? {
        id: "agent-wallet-execution-authority",
        status: "pass",
        message: "Installed Agent Wallet execution authority is verified",
      }
      : {
        id: "agent-wallet-execution-authority",
        status: "block",
        message: authority.blocker ?? agentWalletExecutionAuthorityBlocker,
        details: {
          reasonCode: authority.reasonCode ?? agentWalletExecutionAuthorityReasonCode,
          recoveryAction: authority.recoveryAction ?? agentWalletExecutionAuthorityRecoveryAction,
        },
      };
    const checks = insertAfterCheck(
      report.checks.filter((check) => check.id !== "live-execute-readiness"),
      "mm-home",
      authorityCheck,
    );
    return {
      ok: checks.every((check) => check.status !== "block"),
      checks,
      live: {
        ready: false,
        status: "block",
        nextAction: authority.verified ? "set-live-guards" : "install-verified-agent-wallet-bundle",
        missing: [],
        empty: [],
        invalid: [],
        storageBlockerCount: report.live.storageBlockerCount,
      },
    };
  }
  let runnerEnv: NodeJS.ProcessEnv;
  try {
    runnerEnv = agentWalletRuntimeEnv(env);
  } catch {
    const checks = insertAfterCheck(report.checks, "mm-home", {
      id: "agent-wallet-cli-health",
      status: "block",
      message: "Dedicated BYOK Agent Wallet profile is not isolated",
      details: { profileKind: "byok" },
    });
    return {
      ok: checks.every((check) => check.status !== "block"),
      checks,
      live: {
        ...report.live,
        ready: false,
        status: "block",
      },
    };
  }
  const health = await agentWalletCliHealthCheck(
    env,
    options.commandRunner ?? new SpawnCommandRunner({
      timeoutMs: 15_000,
      maxOutputBytes: 64 * 1024,
      env: runnerEnv,
    }),
  );
  const checks = insertAfterCheck(report.checks, "mm-home", health);
  const live = health.status === "pass"
    ? report.live
    : {
      ...report.live,
      ready: false,
      status: health.status,
      nextAction: health.details?.["category"] === "cli_version_incompatible"
        || health.details?.["category"] === "execution_capability_incompatible"
        ? "install-reviewed-agent-wallet-cli" as const
        : health.details?.["category"] === "execution_authority_unverified"
          ? "install-verified-agent-wallet-bundle" as const
        : "refresh-agent-wallet-session" as const,
    };
  return {
    ok: checks.every((check) => check.status !== "block"),
    checks,
    live,
  };
}

async function agentWalletCliHealthCheck(
  env: NodeJS.ProcessEnv,
  commandRunner: CommandRunner,
): Promise<DoctorCheck> {
  if (agentWalletAdapterMode(env) !== "cli") {
    return {
      id: "agent-wallet-cli-health",
      status: "pass",
      message: "MetaMask Agent Wallet CLI health check is not required for the native adapter",
      details: { mode: "native", required: false },
    };
  }

  let versionResult: Awaited<ReturnType<CommandRunner["run"]>>;
  try {
    versionResult = normalizeSuccessfulReadOnlyCommandResult(
      await commandRunner.run("mm", ["--version"]),
    );
  } catch {
    return agentWalletCliHealthFailure("unavailable");
  }
  if (versionResult.exitCode !== 0) {
    return agentWalletCliHealthFailure(agentWalletCliHealthFailureCategory(
      `${versionResult.stdout}\n${versionResult.stderr}`.toLowerCase(),
    ));
  }
  const cliVersion = parseAgentWalletCliVersion(versionResult.stdout);
  if (!cliVersion) {
    return agentWalletCliHealthFailure("invalid_output");
  }
  if (!isReviewedAgentWalletCliVersion(cliVersion)) {
    return {
      id: "agent-wallet-cli-health",
      status: "block",
      message: "MetaMask Agent Wallet CLI version is outside the reviewed execution contract",
      details: {
        category: "cli_version_incompatible",
        cliVersionCompatible: false,
        recoveryAction: "install_reviewed_agent_wallet_cli",
      },
    };
  }

  let authResult: Awaited<ReturnType<CommandRunner["run"]>>;
  try {
    authResult = await commandRunner.run("mm", ["auth", "status", "--toon"]);
  } catch {
    return agentWalletCliHealthFailure("unavailable");
  }
  authResult = normalizeSuccessfulReadOnlyCommandResult(authResult);
  if (authResult.exitCode !== 0) {
    const diagnostics = `${authResult.stdout}\n${authResult.stderr}`.toLowerCase();
    return agentWalletCliHealthFailure(agentWalletCliHealthFailureCategory(diagnostics));
  }

  let authenticated: boolean;
  try {
    const fields = parseUniqueToonReadinessFields(authResult.stdout, ["authenticated", "status"]);
    authenticated = isAuthenticatedAgentWalletStatus(fields);
  } catch {
    return agentWalletCliHealthFailure("invalid_output");
  }
  if (!authenticated) {
    return {
      id: "agent-wallet-cli-health",
      status: "warn",
      message: "MetaMask Agent Wallet CLI needs authentication",
      details: {
        authenticated: false,
        initialized: false,
        activeWallet: false,
        compatible: true,
        cliVersionCompatible: true,
        recoveryAction: "login_agent_wallet",
      },
    };
  }

  let initResult: Awaited<ReturnType<CommandRunner["run"]>>;
  try {
    initResult = await commandRunner.run("mm", ["init", "show", "--toon"]);
  } catch {
    return agentWalletCliHealthFailure("unavailable");
  }
  initResult = normalizeSuccessfulReadOnlyCommandResult(initResult);
  if (initResult.exitCode !== 0) {
    const diagnostics = `${initResult.stdout}\n${initResult.stderr}`.toLowerCase();
    if (requiresAgentWalletInitialization(diagnostics)) {
      return agentWalletInitializationWarning();
    }
    return agentWalletCliHealthFailure(agentWalletCliHealthFailureCategory(diagnostics));
  }

  let initialized: boolean;
  let walletMode = "unknown";
  let tradingMode = "unknown";
  let mnemonicEncrypted: string | undefined;
  try {
    const fields = parseUniqueToonReadinessFields(initResult.stdout, [
      "walletMode",
      "tradingMode",
      "mnemonicEncrypted",
    ]);
    walletMode = fields["walletMode"] ?? "unknown";
    tradingMode = fields["tradingMode"] ?? "unknown";
    mnemonicEncrypted = fields["mnemonicEncrypted"];
    initialized = isConfiguredAgentWalletMode(walletMode)
      && (walletMode.toLowerCase() !== "server-wallet" || isConfiguredAgentWalletMode(tradingMode));
  } catch {
    return agentWalletCliHealthFailure("invalid_output");
  }
  if (!initialized) {
    return agentWalletInitializationWarning();
  }
  const modeReadiness = agentWalletExecutionReadiness(
    true,
    walletMode,
    tradingMode,
    env,
    mnemonicEncrypted,
  );
  const modeBlockers = modeReadiness.blockers.filter((blocker) =>
    blocker !== "Encrypted BYOK runtime unlock is required for execution"
    && blocker !== "Existing-wallet local execution requires an explicit local BYOK risk acknowledgment",
  );
  if (modeBlockers.length > 0) {
    return {
      id: "agent-wallet-cli-health",
      status: "block",
      message: "MetaMask Agent Wallet CLI mode is incompatible with the configured execution boundary",
      details: {
        category: "execution_mode_incompatible",
        authenticated: true,
        initialized: true,
        compatible: false,
        cliVersionCompatible: true,
        executionBoundary: modeReadiness.executionBoundary,
        recoveryAction: modeReadiness.executionBoundary === "existing-wallet-local-bounded"
          ? "initialize_agent_wallet_byok_mode"
          : "initialize_agent_wallet_guard_mode",
      },
    };
  }

  let walletResult: Awaited<ReturnType<CommandRunner["run"]>>;
  try {
    walletResult = await commandRunner.run("mm", [
      "wallet",
      "address",
      "--chain-namespace",
      "evm",
      "--toon",
    ]);
  } catch {
    return agentWalletCliHealthFailure("unavailable");
  }
  walletResult = normalizeSuccessfulReadOnlyCommandResult(walletResult);
  if (walletResult.exitCode !== 0) {
    const diagnostics = `${walletResult.stdout}\n${walletResult.stderr}`.toLowerCase();
    if (requiresAgentWalletSelection(diagnostics)) {
      return agentWalletSelectionWarning();
    }
    return agentWalletCliHealthFailure(agentWalletCliHealthFailureCategory(diagnostics));
  }

  try {
    const fields = parseUniqueToonReadinessFields(walletResult.stdout, ["address"]);
    if (!fields["address"] || !/^0x[0-9a-fA-F]{40}$/.test(fields["address"])) {
      return agentWalletCliHealthFailure("invalid_output");
    }
  } catch {
    return agentWalletCliHealthFailure("invalid_output");
  }

  try {
    await new AgentWalletAdapter(commandRunner, {
      allowControlledExecution: true,
    }).assertExecutionCapability();
  } catch {
    return agentWalletCliHealthFailure("execution_capability_incompatible");
  }

  const authority = agentWalletExecutionAuthority(env);
  if (!authority.verified) {
    return {
      id: "agent-wallet-cli-health",
      status: "block",
      message: authority.blocker ?? agentWalletExecutionAuthorityBlocker,
      details: {
        category: "execution_authority_unverified",
        authenticated: true,
        initialized: true,
        activeWallet: true,
        cliVersionCompatible: true,
        helpCapabilityContractCompatible: true,
        executionAuthorized: false,
        reasonCode: authority.reasonCode ?? agentWalletExecutionAuthorityReasonCode,
        recoveryAction: authority.recoveryAction ?? agentWalletExecutionAuthorityRecoveryAction,
      },
    };
  }

  return {
    id: "agent-wallet-cli-health",
    status: "pass",
    message: "MetaMask Agent Wallet CLI is authenticated, initialized, and execution-authorized",
    details: {
      authenticated: true,
      initialized: true,
      activeWallet: true,
      compatible: true,
      cliVersionCompatible: true,
      executionCapability: true,
    },
  };
}

function agentWalletInitializationWarning(): DoctorCheck {
  return {
    id: "agent-wallet-cli-health",
    status: "warn",
    message: "MetaMask Agent Wallet CLI needs initialization",
    details: {
      authenticated: true,
      initialized: false,
      activeWallet: false,
      compatible: true,
      cliVersionCompatible: true,
      recoveryAction: "initialize_agent_wallet_guard_mode",
    },
  };
}

function agentWalletSelectionWarning(): DoctorCheck {
  return {
    id: "agent-wallet-cli-health",
    status: "warn",
    message: "MetaMask Agent Wallet CLI needs an active EVM wallet",
    details: {
      authenticated: true,
      initialized: true,
      activeWallet: false,
      compatible: true,
      cliVersionCompatible: true,
      recoveryAction: "select_agent_wallet",
    },
  };
}

function isConfiguredAgentWalletMode(value: string | undefined): boolean {
  return value !== undefined && !["", "none", "null", "unknown", "uninitialized"].includes(value.trim().toLowerCase());
}

function requiresAgentWalletInitialization(diagnostics: string): boolean {
  return /not initialized|initialization required|run [`']?mm init|missing init/u.test(diagnostics);
}

function requiresAgentWalletSelection(diagnostics: string): boolean {
  return /wallet_not_found|no wallet found|active wallet|wallet selection/u.test(diagnostics);
}

function agentWalletCliHealthFailure(
  category: AgentWalletCliHealthFailureCategory,
): DoctorCheck {
  return {
    id: "agent-wallet-cli-health",
    status: "block",
    message: "MetaMask Agent Wallet CLI health check failed",
    details: {
      category,
      recoveryAction: category === "authentication_required"
        ? "login_agent_wallet"
        : category === "cli_version_incompatible" || category === "execution_capability_incompatible"
          ? "install_reviewed_agent_wallet_cli"
          : "refresh_agent_wallet_session",
    },
  };
}

type AgentWalletCliHealthFailureCategory =
  | "timeout"
  | "authentication_required"
  | "backend_unreachable"
  | "cli_version_incompatible"
  | "execution_capability_incompatible"
  | "execution_mode_incompatible"
  | "execution_authority_unverified"
  | "unavailable"
  | "command_failed"
  | "invalid_output";

function agentWalletCliHealthFailureCategory(diagnostics: string): AgentWalletCliHealthFailureCategory {
  if (/command timed out|timed out|timeout|deadline|etimedout/u.test(diagnostics)) {
    return "timeout";
  }
  if (/fetch failed|enotfound|econnrefused|econnreset|network error|bad gateway|gateway timeout|service unavailable/u.test(diagnostics)) {
    return "backend_unreachable";
  }
  if (/token_refresh_failed|not authenticated|unauthenticated|auth_error|unauthorized/u.test(diagnostics)) {
    return "authentication_required";
  }
  if (/not recognized|enoent|agent wallet is unavailable/u.test(diagnostics)) {
    return "unavailable";
  }
  return "command_failed";
}

function insertAfterCheck(checks: DoctorCheck[], id: string, check: DoctorCheck): DoctorCheck[] {
  const index = checks.findIndex((candidate) => candidate.id === id);
  if (index < 0) {
    return [...checks, check];
  }
  return [...checks.slice(0, index + 1), check, ...checks.slice(index + 1)];
}

function storageCheck(env: NodeJS.ProcessEnv): DoctorCheck {
  let kind: PersistentStorageKind;
  try {
    kind = persistentStorageKind(env);
    localStateOptionsFromEnv(env);
  } catch (error) {
    return {
      id: "storage",
      status: "block",
      message: error instanceof Error ? error.message : "Storage configuration is invalid",
    };
  }
  const legacy = kind === "jsonl";
  const sqlite = kind === "sqlite";
  const encrypted = Boolean(env["SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY"]?.trim());
  const paths = persistentStorePathsFromEnv(env);
  const statePath = paths.statePath;
  const sqlitePath = paths.sqlitePath ?? ".sweep-dust/state.sqlite";
  const sqliteIntegrity = sqlite ? inspectSqliteIntegrity(sqlitePath) : undefined;
  const sqlitePrivatePermissions = sqlite && existsSync(sqlitePath)
    ? inspectPrivateLocalDirectorySecurity(dirname(sqlitePath))
    : "missing";
  const lockPath = `${statePath}.lock`;
  const hardening = buildStorageHardeningReport({
    statePath: paths.statePath,
    jobLogPath: paths.jobLogPath,
    auditLogPath: paths.auditLogPath,
    sqlitePath,
  }, encrypted);
  const capacity = inspectStorageCapacity(
    sqlite ? sqlitePath : legacy ? paths.jobLogPath : statePath,
  );
  const stateLockPresent = !legacy && hardening.atomicLockPresent;
  const storageStatus: DoctorStatus = sqliteIntegrity === "fail" ||
    (sqlite && (sqlitePrivatePermissions === "fail" || sqlitePrivatePermissions === "unavailable"))
    ? "block"
    : hardening.warnings.length > 0 || capacity.status !== "pass"
      ? "warn"
      : "pass";
  const capacityDetails = {
    status: capacity.status,
    minimumFreeMiB: capacity.minimumFreeBytes / (1024 * 1024),
    availableAtLeastMinimum: capacity.status === "unavailable"
      ? null
      : capacity.status === "pass",
    storageFilePresent: capacity.databaseBytes !== undefined,
  };
  return {
    id: "storage",
    status: storageStatus,
    message: sqlite
      ? sqliteIntegrity === "fail"
        ? "SQLite storage integrity check failed"
        : sqlitePrivatePermissions === "fail" || sqlitePrivatePermissions === "unavailable"
          ? "SQLite private storage permissions could not be verified"
        : "Using SQLite storage"
      : legacy
      ? "Using legacy JSONL storage"
      : stateLockPresent
        ? "Atomic local state lock file is present"
        : "Using atomic local state storage",
    details: sqlite
      ? {
          kind: "sqlite",
          sqlitePath,
          sqliteIntegrity,
          privatePermissions: sqlitePrivatePermissions,
          encrypted,
          hardening,
          capacity: capacityDetails,
        }
      : legacy
      ? {
          kind: "jsonl",
          jobLogPath: paths.jobLogPath,
          auditLogPath: paths.auditLogPath,
          encrypted,
          hardening,
          capacity: capacityDetails,
        }
      : {
          kind: "atomic-state",
          statePath,
          encrypted,
          ...(stateLockPresent ? { lockPath } : {}),
          hardening,
          capacity: capacityDetails,
        },
  };
}

function previewIntentSecretCheck(env: NodeJS.ProcessEnv): DoctorCheck {
  return {
    id: "preview-intent-secret",
    status: env["SWEEP_DUST_PREVIEW_INTENT_SECRET"] ? "pass" : "warn",
    message: env["SWEEP_DUST_PREVIEW_INTENT_SECRET"]
      ? "Preview intent secret is configured"
      : "SWEEP_DUST_PREVIEW_INTENT_SECRET is not set; the server will use a per-process secret",
  };
}

function apiTokenCheck(env: NodeJS.ProcessEnv): DoctorCheck {
  try {
    const result = validateConfiguredLocalApiToken(env);
    return {
      id: "api-token",
      status: result.configured ? "pass" : "warn",
      message: result.configured
        ? "Local API token is configured"
        : "SWEEP_DUST_API_TOKEN is not set; the server will use a per-process local API token",
    };
  } catch (error) {
    return {
      id: "api-token",
      status: "block",
      message: error instanceof Error ? error.message : "SWEEP_DUST_API_TOKEN is invalid",
    };
  }
}

function tokenSafetyFeedCheck(env: NodeJS.ProcessEnv): DoctorCheck {
  try {
    validateTokenSafetyFeedConfig(env);
    const configured = Boolean(
      env["SWEEP_DUST_TOKEN_SAFETY_FEED_PATH"]?.trim() ||
      env["SWEEP_DUST_TOKEN_SAFETY_FEED_URL"]?.trim() ||
      tokenSecurityProviderEnabled(env["SWEEP_DUST_GOPLUS_TOKEN_SECURITY_ENABLED"]),
    );
    return {
      id: "token-safety-feed",
      status: configured ? "pass" : "warn",
      message: configured
        ? "Token safety feed configuration is valid"
        : "No token safety feed is configured",
    };
  } catch (error) {
    return {
      id: "token-safety-feed",
      status: "block",
      message: error instanceof Error ? error.message : "Token safety feed configuration is invalid",
    };
  }
}

function tokenSecurityProviderEnabled(value: string | undefined): boolean {
  const normalized = value?.trim().toLowerCase();
  return normalized === "true" || normalized === "1" || normalized === "yes";
}

function readOnlyDiscoveryCheck(env: NodeJS.ProcessEnv): DoctorCheck {
  const executionChains = SUPPORTED_CHAINS.filter((chain) => chain.executionSafe);
  const nativeRpcRequiredChains = executionChains.filter((chain) =>
    !chain.agentWalletNativeBalanceDiscoverySafe
  );
  const nativeReadyChainIds: number[] = [];
  const nativeRpcFallbackChainIds: number[] = [];
  const nativePriceFallbackChainIds: number[] = [];
  const nativeMissingRpcEnvNames = new Set<string>();
  const nativeMissingPriceEnvNames = new Set<string>();

  for (const chain of nativeRpcRequiredChains) {
    const hasRpc = Boolean(env[chain.rpcUrlEnv]?.trim());
    const hasRpcFallback = Boolean(chain.readonlyRpcFallbackUrl);
    const hasRpcCoverage = hasRpc || hasRpcFallback;
    const priceEnvName = `SWEEP_DUST_NATIVE_PRICE_USD_${chain.nativeTokenSymbol}`;
    const hasNativePrice = Boolean(env[priceEnvName]?.trim());
    const hasNativePriceFallback = Boolean(chain.nativePriceCoingeckoId);
    const hasNativePriceCoverage = hasNativePrice || hasNativePriceFallback;
    if (hasRpcFallback && !hasRpc) {
      nativeRpcFallbackChainIds.push(chain.chainId);
    }
    if (hasNativePriceFallback && !hasNativePrice) {
      nativePriceFallbackChainIds.push(chain.chainId);
    }
    if (hasRpcCoverage && hasNativePriceCoverage) {
      nativeReadyChainIds.push(chain.chainId);
    }
    if (!hasRpcCoverage) {
      nativeMissingRpcEnvNames.add(chain.rpcUrlEnv);
    }
    if (!hasNativePriceCoverage) {
      nativeMissingPriceEnvNames.add(priceEnvName);
    }
  }

  const erc20MetadataRpc = erc20MetadataRpcReadiness(env);
  const agentWalletBalanceDiscoveryChainIds = executionChains
    .filter((chain) => chain.agentWalletBalanceDiscoverySafe)
    .map((chain) => chain.chainId);
  const details = {
    executionBoundary: "MetaMask Agent Wallet",
    agentWalletBalanceDiscoveryChainCount: agentWalletBalanceDiscoveryChainIds.length,
    externalDiscoveryRequiredChainIds: executionChains
      .filter((chain) => !chain.agentWalletBalanceDiscoverySafe)
      .map((chain) => chain.chainId),
    nativeRpcRequiredChainIds: nativeRpcRequiredChains.map((chain) => chain.chainId),
    nativeReadyChainIds,
    nativeRpcFallbackChainIds,
    nativePriceFallbackChainIds,
    nativeMissingRpcEnvNames: [...nativeMissingRpcEnvNames].sort(),
    nativeMissingPriceEnvNames: [...nativeMissingPriceEnvNames].sort(),
    erc20MetadataRpcReadyChainIds: erc20MetadataRpc.readyChainIds,
    erc20MetadataRpcFallbackChainIds: erc20MetadataRpc.fallbackChainIds,
    erc20MetadataRpcConfiguredChainIds: erc20MetadataRpc.configuredChainIds,
    erc20MetadataExtraRpcConfiguredChainIds: erc20MetadataRpc.extraConfiguredChainIds,
    erc20MetadataRpcEnvNames: erc20MetadataRpc.envNames,
    erc20MetadataExtraRpcEnvPrefix: "SWEEP_DUST_ERC20_METADATA_RPC_URLS_",
  };

  if (
    agentWalletBalanceDiscoveryChainIds.length < executionChains.length ||
    nativeReadyChainIds.length < nativeRpcRequiredChains.length ||
    erc20MetadataRpc.readyChainIds.length < executionChains.length
  ) {
    return {
      id: "read-only-discovery",
      status: "warn",
      message: "Read-only inventory coverage is partially configured",
      details,
    };
  }

  return {
    id: "read-only-discovery",
    status: "pass",
    message: "Read-only inventory coverage is configured",
    details,
  };
}

function erc20MetadataRpcReadiness(env: NodeJS.ProcessEnv): {
  readyChainIds: number[];
  fallbackChainIds: number[];
  configuredChainIds: number[];
  extraConfiguredChainIds: number[];
  envNames: string[];
} {
  const readyChainIds: number[] = [];
  const fallbackChainIds: number[] = [];
  const configuredChainIds: number[] = [];
  const extraConfiguredChainIds: number[] = [];
  const envNames = new Set<string>();

  for (const chain of SUPPORTED_CHAINS.filter((candidate) => candidate.executionSafe)) {
    envNames.add(chain.rpcUrlEnv);
    const extraEnvName = `SWEEP_DUST_ERC20_METADATA_RPC_URLS_${chain.chainId}`;
    const hasConfiguredRpc = Boolean(env[chain.rpcUrlEnv]?.trim());
    const hasPrimaryFallback = Boolean(chain.readonlyRpcFallbackUrl);
    const hasAdditionalFallbacks = Boolean(chain.readonlyRpcFallbackUrls?.length);
    const hasExtraConfiguredRpc = Boolean(env[extraEnvName]?.trim());

    if (hasConfiguredRpc) {
      configuredChainIds.push(chain.chainId);
    }
    if (hasExtraConfiguredRpc) {
      extraConfiguredChainIds.push(chain.chainId);
    }
    if (!hasConfiguredRpc && (hasPrimaryFallback || hasAdditionalFallbacks)) {
      fallbackChainIds.push(chain.chainId);
    }
    if (hasConfiguredRpc || hasPrimaryFallback || hasAdditionalFallbacks || hasExtraConfiguredRpc) {
      readyChainIds.push(chain.chainId);
    }
  }

  return {
    readyChainIds,
    fallbackChainIds,
    configuredChainIds,
    extraConfiguredChainIds,
    envNames: [...envNames].sort(),
  };
}

function liveReadinessSummary(check: DoctorCheck): DoctorLiveReadinessSummary {
  const details = check.details ?? {};
  const missing = stringArray(details["missing"]);
  const empty = stringArray(details["empty"]);
  const invalid = stringArray(details["invalid"]);
  const storageBlockerCount = stringArray(details["storageBlockers"]).length;
  const executionAuthorityBlocked = details["executionAuthorityVerified"] === false;
  return {
    ready: check.status === "pass",
    status: check.status,
    nextAction: executionAuthorityBlocked
      ? "install-verified-agent-wallet-bundle"
      : liveReadinessNextAction(check.status, missing, empty, invalid, storageBlockerCount),
    missing,
    empty,
    invalid,
    storageBlockerCount,
    ...(typeof details["sourceWalletExecutionMode"] === "string"
      ? { sourceWalletExecutionMode: details["sourceWalletExecutionMode"] }
      : {}),
  };
}

function liveReadinessNextAction(
  status: DoctorStatus,
  missing: string[],
  empty: string[],
  invalid: string[],
  storageBlockerCount: number,
): DoctorLiveNextAction {
  if (status === "pass") {
    return "ready";
  }
  if (invalid.length > 0) {
    return "fix-invalid-guards";
  }
  if (storageBlockerCount > 0) {
    return "harden-storage";
  }
  return "set-live-guards";
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function liveExecuteReadinessCheck(env: NodeJS.ProcessEnv): DoctorCheck {
  const missing: string[] = [];
  const empty: string[] = [];
  const invalid: string[] = [];
  const sourceWalletExecutionMode = env["SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE"]?.trim() || "guard-mode";
  const requireGuardMode = env["SWEEP_DUST_LIVE_EXECUTE_REQUIRE_GUARD_MODE"]?.trim().toLowerCase() !== "false";
  const scenarioId = env["SWEEP_DUST_LIVE_EXECUTE_SCENARIO_ID"]?.trim();
  const sweepMode = env["SWEEP_DUST_SWEEP_MODE"]?.trim();
  const requiredGuards = [
    "SWEEP_DUST_STORAGE_KIND",
    "SWEEP_DUST_SWEEP_MODE",
    "SWEEP_DUST_LIVE_EXECUTE_CONSENT",
    "SWEEP_DUST_LIVE_EXECUTE_EXPECTED_WALLET",
    "SWEEP_DUST_LIVE_EXECUTE_EXPECTED_PREVIEW_HASH",
    "SWEEP_DUST_LIVE_EXECUTE_EXPECTED_TOKEN_REGISTRY_HASH",
    "SWEEP_DUST_LIVE_EXECUTE_SCENARIO_ID",
    "SWEEP_DUST_LIVE_EXECUTE_MAX_DUST_USD",
    liveExecuteFeePerOperationUsdEnvName(),
  ];
  if (scenarioId === customLiveExecuteScenarioId) {
    requiredGuards.push("SWEEP_DUST_LIVE_EXECUTE_SOURCE_CHAINS");
    if (sweepMode !== "per-chain-native") {
      requiredGuards.push("SWEEP_DUST_LIVE_EXECUTE_DESTINATION_CHAIN");
      requiredGuards.push("SWEEP_DUST_LIVE_EXECUTE_DESTINATION_SYMBOL");
    }
  }
  if (sourceWalletExecutionMode === "existing-wallet-local-bounded") {
    requiredGuards.push("SWEEP_DUST_EXISTING_WALLET_LOCAL_EXECUTE_CONSENT");
    if (requireGuardMode) {
      invalid.push("SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE");
    }
  } else if (sourceWalletExecutionMode !== "guard-mode") {
    invalid.push("SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE");
  }

  for (const key of requiredGuards) {
    requireEnv(env, missing, empty, key);
  }

  const storageKind = env["SWEEP_DUST_STORAGE_KIND"]?.trim();
  const liveExecuteConsent = env["SWEEP_DUST_LIVE_EXECUTE_CONSENT"]?.trim();
  const existingWalletConsent = env["SWEEP_DUST_EXISTING_WALLET_LOCAL_EXECUTE_CONSENT"]?.trim();
  const expectedWallet = env["SWEEP_DUST_LIVE_EXECUTE_EXPECTED_WALLET"]?.trim();
  const customSourceChains = env["SWEEP_DUST_LIVE_EXECUTE_SOURCE_CHAINS"]?.trim();
  const customDestinationChain = env["SWEEP_DUST_LIVE_EXECUTE_DESTINATION_CHAIN"]?.trim();
  const customDestinationSymbol = env["SWEEP_DUST_LIVE_EXECUTE_DESTINATION_SYMBOL"]?.trim();
  const invalidGuardReasons: Record<string, LiveExecuteGuardInvalidReason> = {};

  if (storageKind && storageKind.toLowerCase() !== "sqlite") {
    invalid.push("SWEEP_DUST_STORAGE_KIND");
  }
  if (liveExecuteConsent && liveExecuteConsent !== "EXECUTE_REAL_SWAPS") {
    invalid.push("SWEEP_DUST_LIVE_EXECUTE_CONSENT");
  }
  if (
    sourceWalletExecutionMode === "existing-wallet-local-bounded" &&
    existingWalletConsent &&
    existingWalletConsent !== existingWalletLocalExecuteConsent
  ) {
    invalid.push("SWEEP_DUST_EXISTING_WALLET_LOCAL_EXECUTE_CONSENT");
  }
  if (expectedWallet && !/^0x[0-9a-fA-F]{40}$/.test(expectedWallet)) {
    invalid.push("SWEEP_DUST_LIVE_EXECUTE_EXPECTED_WALLET");
  }
  if (sweepMode && sweepMode !== "single-destination" && sweepMode !== "per-chain-native") {
    invalid.push("SWEEP_DUST_SWEEP_MODE");
  }
  const scenarioIdInvalid = Boolean(scenarioId && !liveExecuteScenarioIds.includes(scenarioId));
  if (scenarioIdInvalid) {
    pushUnique(invalid, "SWEEP_DUST_LIVE_EXECUTE_SCENARIO_ID");
  }
  if (scenarioId === customLiveExecuteScenarioId) {
    if (customSourceChains) {
      try {
        parseSupportedSourceChainSelection(
          customSourceChains.split(",").map((part) => part.trim()),
          SUPPORTED_CHAIN_IDS,
          "SWEEP_DUST_LIVE_EXECUTE_SOURCE_CHAINS",
        );
      } catch {
        invalid.push("SWEEP_DUST_LIVE_EXECUTE_SOURCE_CHAINS");
      }
    }
    if (customDestinationChain) {
      try {
        const destinationChainId = parseSupportedChainId(customDestinationChain, "SWEEP_DUST_LIVE_EXECUTE_DESTINATION_CHAIN");
        const expectedSymbol = SUPPORTED_CHAINS.find((chain) => chain.chainId === destinationChainId)?.nativeTokenSymbol;
        if (
          sweepMode === "single-destination" &&
          expectedSymbol &&
          customDestinationSymbol &&
          customDestinationSymbol.toUpperCase() !== expectedSymbol.toUpperCase()
        ) {
          invalid.push("SWEEP_DUST_LIVE_EXECUTE_DESTINATION_SYMBOL");
        }
      } catch {
        invalid.push("SWEEP_DUST_LIVE_EXECUTE_DESTINATION_CHAIN");
      }
    } else if (sweepMode === "single-destination") {
      pushUnique(invalid, "SWEEP_DUST_LIVE_EXECUTE_DESTINATION_CHAIN");
    }
    if (sweepMode === "single-destination" && !customDestinationSymbol) {
      pushUnique(invalid, "SWEEP_DUST_LIVE_EXECUTE_DESTINATION_SYMBOL");
    }
  }
  for (const key of [
    "SWEEP_DUST_LIVE_EXECUTE_MIN_DUST_USD",
    "SWEEP_DUST_LIVE_EXECUTE_MAX_DUST_USD",
    liveExecuteFeePerOperationUsdEnvName(),
    "SWEEP_DUST_LIVE_EXECUTE_MIN_NET_USD",
  ]) {
    const reason = env[key]
      ? liveExecuteDecimalGuardInvalidReason(key, env[key], key === "SWEEP_DUST_LIVE_EXECUTE_MIN_NET_USD")
      : undefined;
    if (reason) {
      invalid.push(key);
      invalidGuardReasons[key] = reason;
    }
  }

  const executionBoundary = "MetaMask Agent Wallet";
  const scenarioIdDiagnostics = scenarioIdInvalid
    ? {
      supportedScenarioIds: liveExecuteScenarioIds,
      scenarioIdRecoveryAction: "set_supported_live_execute_scenario_id",
    }
    : {};
  const invalidGuardDiagnostics = Object.keys(invalidGuardReasons).length > 0
    ? {
      invalidGuardReasons,
      liveExecuteGuardHardCaps: {
        maxDustUsd: liveExecuteMaxDustUsd,
        maxFeePerOperationUsd: liveExecuteMaxFeePerOperationUsd,
      },
    }
    : {};
  const storageBlockers = liveExecuteStorageBlockers(env);
  const storageSetup = liveExecuteStorageSetup();
  if (missing.length === 0 && invalid.length === 0 && storageBlockers.length === 0) {
    const authority = agentWalletExecutionAuthority(env);
    if (!authority.verified) {
      return {
        id: "live-execute-readiness",
        status: "block",
        message: authority.blocker ?? agentWalletExecutionAuthorityBlocker,
        details: {
          executionBoundary,
          sourceWalletExecutionMode,
          requireGuardMode,
          requiredGuards,
          storageBlockers,
          storageSetup,
          guardsConfigured: true,
          executionAuthorityVerified: false,
          authorityReasonCode: authority.reasonCode ?? agentWalletExecutionAuthorityReasonCode,
          authorityRecoveryAction: authority.recoveryAction ?? agentWalletExecutionAuthorityRecoveryAction,
          ...scenarioIdDiagnostics,
          ...(empty.length > 0 ? { empty } : {}),
        },
      };
    }
    return {
      id: "live-execute-readiness",
      status: "pass",
      message: "Controlled live execute guards are configured",
      details: {
        executionBoundary,
        sourceWalletExecutionMode,
        requireGuardMode,
        requiredGuards,
        storageBlockers,
        storageSetup,
        ...scenarioIdDiagnostics,
        ...(empty.length > 0 ? { empty } : {}),
      },
    };
  }

  return {
    id: "live-execute-readiness",
    status: "warn",
    message: "Controlled live execute is not ready",
    details: {
      missing,
      ...(empty.length > 0 ? { empty } : {}),
      invalid,
      ...invalidGuardDiagnostics,
      storageBlockers,
      storageSetup,
      executionBoundary,
      ...scenarioIdDiagnostics,
      sourceWalletExecutionMode,
      requireGuardMode,
      requiredGuards,
    },
  };
}

function pushUnique(values: string[], value: string): void {
  if (!values.includes(value)) {
    values.push(value);
  }
}

function liveExecuteStorageSetup(): Record<string, string | number> {
  return {
    requiredStorageKind: "sqlite",
    migrationDryRunCommand: "npm.cmd run storage:migrate",
    migrationApplyCommand: "npm.cmd run storage:migrate -- --apply",
    sqliteCheckpointDryRunCommand: "npm.cmd run storage:migrate -- --checkpoint-sqlite",
    sqliteCheckpointApplyCommand: "npm.cmd run storage:migrate -- --apply --checkpoint-sqlite",
    privateAclDryRunCommand: "npm.cmd run storage:migrate -- --harden-private-acl",
    privateAclApplyCommand: "npm.cmd run storage:migrate -- --apply --harden-private-acl",
    encryptionKeyEnv: "SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY",
    encryptionKeyMinimumLength: 16,
  };
}

function liveExecuteStorageBlockers(env: NodeJS.ProcessEnv): string[] {
  try {
    return storageHardeningBlockersForExecution(persistentStorePathsFromEnv(env), env);
  } catch {
    return ["Live execute storage hardening could not be checked"];
  }
}

function persistentStorePathsFromEnv(env: NodeJS.ProcessEnv): PersistentStorePaths {
  return {
    statePath: env["SWEEP_DUST_STATE_PATH"] ?? ".sweep-dust/state.json",
    jobLogPath: env["SWEEP_DUST_JOB_LOG_PATH"] ?? ".sweep-dust/jobs.jsonl",
    auditLogPath: env["SWEEP_DUST_AUDIT_LOG_PATH"] ?? ".sweep-dust/audit.jsonl",
    sqlitePath: env["SWEEP_DUST_SQLITE_PATH"] ?? ".sweep-dust/state.sqlite",
  };
}

function requireEnv(env: NodeJS.ProcessEnv, missing: string[], empty: string[], key: string): void {
  if (!env[key]?.trim()) {
    missing.push(key);
    if (Object.prototype.hasOwnProperty.call(env, key)) {
      empty.push(key);
    }
  }
}

function liveExecuteFeePerOperationUsdEnvName(): string {
  return "SWEEP_DUST_LIVE_EXECUTE_MAX_FEE_PER_OPERATION_USD";
}

function liveExecuteDecimalGuardInvalidReason(
  key: string,
  value: string,
  optional: boolean,
): LiveExecuteGuardInvalidReason | undefined {
  if (optional && value.trim() === "") {
    return undefined;
  }
  if (value.length > 32) {
    return "invalid_decimal";
  }
  if (!/^\d+(?:\.\d+)?$/.test(value)) {
    return "invalid_decimal";
  }
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return "invalid_decimal";
  }
  const maxAllowed = liveExecuteDecimalGuardMaxUsd(key);
  if (numeric > maxAllowed) {
    if (maxAllowed === liveExecuteMaxDustUsd) {
      return "exceeds_live_execute_hard_cap_100";
    }
    return "exceeds_live_execute_hard_cap_25";
  }
  return undefined;
}

function liveExecuteDecimalGuardMaxUsd(key: string): number {
  if (key === "SWEEP_DUST_LIVE_EXECUTE_MAX_DUST_USD") {
    return liveExecuteMaxDustUsd;
  }
  return liveExecuteMaxFeePerOperationUsd;
}
