import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";

import { createConfiguredAgentWalletAdapter } from "../agentWallet/agentWalletFactory.js";
import {
  agentWalletRuntimeEnv,
  existingWalletExecutionMode,
} from "../agentWallet/byokRuntimeEnv.js";
import {
  agentWalletExecutionAuthorityBlocker,
  agentWalletExecutionAuthorityReasonCode,
  agentWalletExecutionAuthorityRecoveryAction,
  persistedAgentWalletExecutionAuthorityProvenance,
  type AgentWalletExecutionAuthority,
} from "../agentWallet/executionAuthority.js";
import { isAuthenticatedAgentWalletStatus } from "../agentWallet/authStatus.js";
import type { AgentWalletExecutionCapabilities, AgentWalletHost } from "../agentWallet/gateway.js";
import {
  existingWalletLocalRiskAcknowledgment,
  isByokMnemonicEncryptedOnDisk,
  sweepDustByokExecutionReadiness,
} from "../agentWallet/readiness.js";
import { encryptedByokRuntimePassword } from "../agentWallet/runtimeUnlock.js";
import { parseUniqueToonReadinessFields } from "../agentWallet/toonFields.js";
import { isReviewedAgentWalletCliVersion } from "../config/agentWalletCliContract.js";
import { parseCliOptions } from "../config/cliArgs.js";
import { cliPipelineSettings } from "../config/cliPipelineSettings.js";
import { previewQuoteBudgetMsFromEnv } from "../config/previewQuoteBudget.js";
import { DEFAULT_MAX_SLIPPAGE_PERCENT } from "../config/slippage.js";
import { isSupportedNodeRuntime } from "../config/runtimeRequirements.js";
import { NATIVE_TOKEN_FILTER_ADDRESS } from "../config/tokenFilters.js";
import {
  assertSignedTokenRegistryForExecute,
  assertTokenRegistryGovernanceForExecute,
  loadTokenRegistryWithMetadata,
  tokenRegistryGovernanceFindings,
  type LoadedTokenRegistry,
} from "../config/tokenRegistry.js";
import { isBoundedUnsignedDecimalString } from "../domain/decimal.js";
import { SweepDustError } from "../domain/errors.js";
import type { DustBalance, NativeBalance, NormalizedQuote, SweepPlan, SweepStep } from "../domain/types.js";
import { compareDecimalStrings } from "../planner/profitability.js";
import {
  markSweepJobFailedOrUncertain,
  type SweepJob,
  type SweepJobStore,
} from "../jobs/sweepJobStore.js";
import {
  acquireSweepJobExecutionLease,
  isSweepJobExecutionLeaseLostError,
} from "../jobs/sweepJobExecutionLease.js";
import {
  maxPreviewNaturalIntentLength,
  previewArgumentsFromNaturalIntent,
  previewNaturalIntentArgument,
} from "../intent/naturalPreviewIntent.js";
import { describeSweepJob, publicSweepJobDiagnostics } from "../jobs/jobDiagnostics.js";
import { recoverSweepJobOnce } from "../jobs/sweepJobRecovery.js";
import {
  publicExecutionEvidence,
  publicExecutionOutcomeSummary,
  publicSweepExecutionResult,
} from "../output/executionPresenter.js";
import { skippedDiagnosticCode } from "../domain/skippedDiagnostics.js";
import type { BalanceScanner } from "../scanner/scanner.js";
import { createLiveBalanceScanner, ReadOnlyMetadataTtlCache } from "../scanner/scanner.js";
import {
  createPreviewIntent,
  executionPlanBindingHash,
  previewHash,
  previewIntentTokenHash,
  type PreviewIntent,
  verifyPreviewIntent,
} from "../security/previewIntent.js";
import { createPublicPreviewIntentToken } from "../security/publicPreviewIntentToken.js";
import { publicTokenFingerprint } from "../security/publicIdentifier.js";
import {
  assertAgentWalletReady,
  resolveUserAccount,
  runSweepPipeline,
  type SweepPipelineInput,
  type SweepPipelineResult,
  type SweepPipelineSettings,
} from "../service/sweepPipeline.js";
import { cacheAgentWalletAddress, deriveAutomaticSweepBounds } from "../service/automaticSweepBounds.js";
import type { StatusStore } from "../status/statusStore.js";
import { AdaptiveAdmissionPreviewTtlCache } from "../risk/adaptiveTokenAdmission.js";
import {
  assertSqliteStorageForExecution,
  assertStorageHardeningForExecution,
  createPersistentJobStore,
  createPersistentStatusStore,
  type PersistentStorePaths,
} from "../storage/persistentStores.js";
import { inspectSqliteRuntimeReadiness, type SqliteRuntimeReadiness } from "../storage/sqliteStores.js";
import {
  assertSkillSweepDustConsentMatchesBinding,
  buildSkillSweepDustPreviewResult,
  resolveSkillExecutionAuthority,
  skillSweepDustCleanupCostUsd,
  skillSweepDustDescriptor,
} from "./sweepDustSkill.js";
import { LocalPreviewSessionStore, type LocalPreviewSessionRecord } from "./localPreviewSessionStore.js";

export interface SkillRuntimePreviewDependencies {
  env?: NodeJS.ProcessEnv;
  nodeVersion?: string;
  nowUnixSeconds?: number;
  agentWallet?: AgentWalletHost;
  scanner?: BalanceScanner;
  metadataCache?: ReadOnlyMetadataTtlCache;
  adaptiveAdmissionPreviewCache?: AdaptiveAdmissionPreviewTtlCache;
  tokenRegistry?: LoadedTokenRegistry;
  reloadTokenRegistry?: () => LoadedTokenRegistry;
  sessionStore?: LocalPreviewSessionStore;
  runPipeline?: (input: SweepPipelineInput) => Promise<SweepPipelineResult>;
  jobStore?: SweepJobStore;
  statusStore?: StatusStore;
  onProgress?: SweepPipelineInput["onPreviewProgress"];
  abortSignal?: AbortSignal;
  nowMilliseconds?: () => number;
  promptByokPassword?: () => Promise<string | undefined>;
}

const skillPreviewMetadataCache = new ReadOnlyMetadataTtlCache();
const skillAdaptiveAdmissionPreviewCache = new AdaptiveAdmissionPreviewTtlCache();
const evmAddressPattern = /^0x[0-9a-fA-F]{40}$/u;

function skillAgentWalletRuntimeEnvironment(env: NodeJS.ProcessEnv): {
  configuredMode: string;
  isAutoMode: boolean;
  adapterEnv: NodeJS.ProcessEnv;
  runtimeEnv: NodeJS.ProcessEnv;
} {
  const configuredMode = env["SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE"]?.trim();
  if (!configuredMode) {
    const adapterEnv = {
      ...env,
      SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: existingWalletExecutionMode,
    };
    return {
      configuredMode: existingWalletExecutionMode,
      isAutoMode: false,
      adapterEnv,
      runtimeEnv: agentWalletRuntimeEnv(adapterEnv, { forceByokProfile: true }),
    };
  }
  if (configuredMode === "auto") {
    const adapterEnv = {
      ...env,
      SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "auto",
    };
    return {
      configuredMode: "auto",
      isAutoMode: true,
      adapterEnv,
      runtimeEnv: agentWalletRuntimeEnv(adapterEnv),
    };
  }
  if (configuredMode === "guard-mode") {
    const adapterEnv = {
      ...env,
      SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "guard-mode",
    };
    return {
      configuredMode: "guard-mode",
      isAutoMode: false,
      adapterEnv,
      runtimeEnv: agentWalletRuntimeEnv(adapterEnv),
    };
  }
  if (configuredMode === existingWalletExecutionMode) {
    const adapterEnv = {
      ...env,
      SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: existingWalletExecutionMode,
    };
    const isSkillBundled = env["SWEEP_DUST_RUNTIME_KIND"]?.trim() === "skill-bundled";
    return {
      configuredMode: existingWalletExecutionMode,
      isAutoMode: false,
      adapterEnv,
      runtimeEnv: agentWalletRuntimeEnv(adapterEnv, isSkillBundled ? {} : { forceByokProfile: true }),
    };
  }
  const adapterEnv = {
    ...env,
    SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: configuredMode,
  };
  return {
    configuredMode,
    isAutoMode: false,
    adapterEnv,
    runtimeEnv: adapterEnv,
  };
}

export async function runSkillRuntimeCommand(
  argv: string[] = process.argv.slice(2),
  dependencies: SkillRuntimePreviewDependencies = {},
): Promise<Record<string, unknown>> {
  const [command, ...commandArgs] = argv;
  if (command === "preview") {
    return runSkillRuntimePreview(commandArgs, dependencies);
  }
  if (command === "inventory") {
    return runSkillRuntimeInventory(commandArgs, dependencies);
  }
  if (command === "refine") {
    return runSkillRuntimeRefine(commandArgs, dependencies);
  }
  if (command === "consent") {
    return runSkillRuntimeConsent(commandArgs, dependencies);
  }
  if (command === "execute") {
    return runSkillRuntimeExecute(commandArgs, dependencies);
  }
  if (command === "status") {
    return runSkillRuntimeStatus(commandArgs, dependencies);
  }
  if (command === "preflight") {
    return runSkillRuntimePreflight(commandArgs, dependencies);
  }
  {
    throw new SweepDustError("Unknown bundled skill runtime command", "INVARIANT_FAILED", {
      supportedCommands: ["preflight", "inventory", "preview", "refine", "consent", "execute", "status"],
    });
  }
}

export async function runSkillRuntimeConsent(
  argv: string[],
  dependencies: SkillRuntimePreviewDependencies = {},
): Promise<Record<string, unknown>> {
  const env = dependencies.env ?? process.env;
  assertSkillRuntimeExecutionAuthority(env);
  const request = parseConsentArguments(argv);
  const nowUnixSeconds = dependencies.nowUnixSeconds ?? Math.floor(Date.now() / 1_000);
  const tokenRegistry = dependencies.tokenRegistry ?? loadTokenRegistryWithMetadata();
  const sessionStore = dependencies.sessionStore ?? localPreviewSessionStore(env);
  const previewIntentToken = request.previewIntentToken ?? sessionStore.singlePendingConsentToken(nowUnixSeconds);
  const reviewed = sessionStore.read(previewIntentToken, nowUnixSeconds);
  const secret = requiredPreviewIntentSecret(env);
  const reviewedPreviewHash = assertReviewedPreviewSessionBinding({
    previewIntentToken,
    reviewed,
    tokenRegistry,
    nowUnixSeconds,
    secret,
  });
  assertSkillSweepDustConsentMatchesBinding({
    consent: reviewed.consent,
    settings: reviewed.settings,
    cleanupCostUsd: skillSweepDustCleanupCostUsd(reviewed.preview.totals),
    tokenRegistryHash: tokenRegistry.metadata.sha256,
    previewHash: reviewedPreviewHash,
  });

  const proof = randomBytes(32).toString("base64url");
  const expiresAtUnixSeconds = Math.min(reviewed.expiresAtUnixSeconds, nowUnixSeconds + 5 * 60);
  sessionStore.authorizeConsent(previewIntentToken, {
    proofHash: skillConsentProofHash(previewIntentToken, proof, secret),
    issuedAtUnixSeconds: nowUnixSeconds,
    expiresAtUnixSeconds,
  }, nowUnixSeconds);

  return {
    skill: skillSweepDustDescriptor(),
    mode: "consent",
    execute: false,
    consentProof: proof,
    authorization: {
      expiresAtUnixSeconds,
      oneTime: true,
      binding: "local-encrypted-preview-session",
      nextAction: "Execute this exact reviewed Preview before the authorization expires.",
    },
  };
}

export async function runSkillRuntimePreflight(
  argv: string[],
  dependencies: SkillRuntimePreviewDependencies = {},
): Promise<Record<string, unknown>> {
  const offline = argv.length === 1 && argv[0] === "--offline";
  if (!offline && argv.length > 0) {
    throw new SweepDustError("Bundled skill preflight accepts only --offline", "INVARIANT_FAILED");
  }
  const runtimeEnvironment = skillAgentWalletRuntimeEnvironment(dependencies.env ?? process.env);
  const env = runtimeEnvironment.runtimeEnv;
  const nodeSupported = isSupportedNodeRuntime(dependencies.nodeVersion ?? process.versions.node);
  const runtimeBound = /^[a-f0-9]{64}$/u.test(env["SWEEP_DUST_RUNTIME_BINDING_SHA256"]?.trim() ?? "");
  const tokenRegistry = dependencies.tokenRegistry ?? loadTokenRegistryWithMetadata();
  const governed = tokenRegistryGovernanceFindings(tokenRegistry.tokens).length === 0;
  const localStateConfigured = Boolean(
    env["SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY"]?.trim() &&
    env["SWEEP_DUST_PREVIEW_INTENT_SECRET"]?.trim() &&
    env["SWEEP_DUST_PREVIEW_SESSION_DIR"]?.trim() &&
    env["SWEEP_DUST_SQLITE_PATH"]?.trim() &&
    runtimeBound
  );
  const sqliteReadiness: SqliteRuntimeReadiness = localStateConfigured
    ? inspectSqliteRuntimeReadiness(
      env["SWEEP_DUST_SQLITE_PATH"]!.trim(),
      env["SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY"]!.trim(),
    )
    : { ok: true, state: "missing" };
  const localStateReady = localStateConfigured && sqliteReadiness.ok;
  let agentWalletReady = false;
  let agentWalletActive = false;
  let agentWalletCapabilityReady = false;
  let agentWalletCapabilities: AgentWalletExecutionCapabilities | undefined;
  let activeWalletAddress: string | undefined;
  let detectedWalletMode: string | undefined;
  let passwordRequiredForExecute: boolean | undefined;
  let byokUnlockOnlyBlocker = false;
  let agentWalletReasonCode: string | undefined;
  let agentWalletRecoveryAction: string | undefined;
  if (!offline) {
    let agentWallet: AgentWalletHost | undefined;
    const unsupportedConfiguredMode =
      runtimeEnvironment.configuredMode !== "auto" &&
      runtimeEnvironment.configuredMode !== "guard-mode" &&
      runtimeEnvironment.configuredMode !== existingWalletExecutionMode;
    if (unsupportedConfiguredMode) {
      agentWalletReasonCode = "agent_wallet_not_ready";
      agentWalletRecoveryAction = "set_agent_wallet_guard_mode";
    } else if (runtimeEnvironment.isAutoMode) {
      try {
        agentWallet = dependencies.agentWallet ?? createConfiguredAgentWalletAdapter({
          env: runtimeEnvironment.adapterEnv,
          allowControlledCliExecution: true,
        });
        const autoMode = await resolveAutoSkillWalletMode(agentWallet, env);
        detectedWalletMode = autoMode.walletMode;
        passwordRequiredForExecute = autoMode.passwordRequiredForExecute;
        if (autoMode.ok) {
          agentWalletReady = true;
          agentWalletActive = true;
          activeWalletAddress = autoMode.activeAddress;
        } else {
          agentWalletReasonCode = autoMode.reasonCode;
          agentWalletRecoveryAction = autoMode.recoveryAction;
        }
      } catch (error) {
        const failure = skillAgentWalletReadinessFailure(error);
        agentWalletReasonCode = failure.reasonCode;
        agentWalletRecoveryAction = failure.recoveryAction;
      }
    } else {
      try {
        agentWallet = dependencies.agentWallet ?? createConfiguredAgentWalletAdapter({
          env: runtimeEnvironment.adapterEnv,
          allowControlledCliExecution: true,
        });
        await assertAgentWalletReady(agentWallet, env);
        agentWalletReady = true;
      } catch (error) {
        byokUnlockOnlyBlocker = isByokUnlockOnlyError(error);
        const failure = skillAgentWalletReadinessFailure(error);
        agentWalletReasonCode = failure.reasonCode;
        agentWalletRecoveryAction = failure.recoveryAction;
      }
      if (agentWalletReady && agentWallet) {
        try {
          const [currentActiveWalletAddress, authStatus, initShow] = await Promise.all([
            agentWallet.walletAddress(),
            agentWallet.authStatus(),
            agentWallet.initShow(),
          ]);
          activeWalletAddress = currentActiveWalletAddress;
          const authFields = parseUniqueToonReadinessFields(authStatus, ["authenticated", "status"]);
          const initFields = parseUniqueToonReadinessFields(initShow, [
            "walletMode",
            "tradingMode",
            "mnemonicEncrypted",
          ]);
          detectedWalletMode = initFields["walletMode"]?.trim() ?? (
            runtimeEnvironment.configuredMode === "guard-mode" ? "server-wallet" : "byok"
          );
          if (runtimeEnvironment.configuredMode === "guard-mode") {
            passwordRequiredForExecute = false;
            if (
              !isAuthenticatedAgentWalletStatus(authFields) ||
              (detectedWalletMode.toLowerCase() !== "server-wallet" && detectedWalletMode.toLowerCase() !== "server") ||
              (initFields["tradingMode"]?.trim().toLowerCase() ?? "") !== "guard"
            ) {
              agentWalletReasonCode = "agent_wallet_guard_mode_required";
              agentWalletRecoveryAction = "set_agent_wallet_guard_mode";
            } else if (!evmAddressPattern.test(activeWalletAddress)) {
              agentWalletReasonCode = "active_agent_wallet_unavailable";
              agentWalletRecoveryAction = "select_or_create_agent_wallet";
            } else {
              agentWalletActive = true;
            }
          } else {
            passwordRequiredForExecute = true;
            const byokAddressReadiness = sweepDustByokExecutionReadiness({
              authenticated: isAuthenticatedAgentWalletStatus(authFields),
              walletMode: initFields["walletMode"] ?? "unknown",
              tradingMode: initFields["tradingMode"] ?? "unknown",
              mnemonicEncrypted: initFields["mnemonicEncrypted"],
              activeAddress: activeWalletAddress,
              env,
            });
            if (byokAddressReadiness.blockers.some((blocker) => blocker.startsWith("Expected BYOK address"))) {
              agentWalletReasonCode = "active_byok_address_mismatch";
              agentWalletRecoveryAction = "select_expected_byok_wallet";
            } else if (byokAddressReadiness.blockers.some((blocker) => blocker.startsWith("Active Agent Wallet address"))) {
              agentWalletReasonCode = "active_agent_wallet_unavailable";
              agentWalletRecoveryAction = "select_or_create_agent_wallet";
            } else if (byokAddressReadiness.blockers.length > 0) {
              agentWalletReasonCode = "agent_wallet_not_ready";
              agentWalletRecoveryAction = "refresh_agent_wallet_session";
            } else {
              agentWalletActive = true;
            }
          }
        } catch {
          agentWalletReasonCode = "active_agent_wallet_unavailable";
          agentWalletRecoveryAction = "select_or_create_agent_wallet";
        }
      }
    }
    if (agentWalletReady && agentWalletActive && agentWallet) {
      if (!agentWallet.assertExecutionCapability) {
        agentWalletReasonCode = "execution_capability_unavailable";
        agentWalletRecoveryAction = "install_reviewed_agent_wallet_cli";
      } else {
        try {
          if (agentWallet.executionCapabilities) {
            agentWalletCapabilities = await agentWallet.executionCapabilities();
            if (
              agentWalletCapabilities.cliVersion !== undefined &&
              !isReviewedAgentWalletCliVersion(agentWalletCapabilities.cliVersion)
            ) {
              throw new SweepDustError("Unsupported Agent Wallet CLI version", "AGENT_WALLET_NOT_READY");
            }
          } else {
            await agentWallet.assertExecutionCapability();
          }
          agentWalletCapabilityReady = true;
        } catch {
          agentWalletReasonCode = "execution_capability_incompatible";
          agentWalletRecoveryAction = "install_reviewed_agent_wallet_cli";
        }
      }
    }
  }

  const registryReady = governed && tokenRegistry.metadata.signature.verified;
  const previewReady = nodeSupported && localStateConfigured && registryReady;
  const executionAuthority = resolveSkillExecutionAuthority(env);
  if (
    !offline &&
    agentWalletReady &&
    agentWalletActive &&
    agentWalletCapabilityReady &&
    !executionAuthority.verified
  ) {
    agentWalletReasonCode = executionAuthority.reasonCode;
    agentWalletRecoveryAction = executionAuthority.recoveryAction;
  }
  const agentWalletCheckReady =
    !offline &&
    agentWalletReady &&
    agentWalletActive &&
    agentWalletCapabilityReady &&
    executionAuthority.verified &&
    (runtimeEnvironment.isAutoMode || !byokUnlockOnlyBlocker);
  const executeReady =
    previewReady &&
    localStateReady &&
    agentWalletCheckReady;
  return {
    skill: skillSweepDustDescriptor(),
    mode: "preflight",
    execute: false,
    ready: previewReady,
    executeReady,
    checks: {
      runtime: {
        status: nodeSupported && runtimeBound ? "pass" : "block",
        nodeSupported,
        artifactBound: runtimeBound,
        serverRequired: false,
      },
      localState: {
        status: localStateReady ? "pass" : "block",
        encrypted: localStateConfigured,
        ...(!sqliteReadiness.ok
          ? {
            reasonCode: sqliteReadiness.reasonCode,
            recoveryAction: sqliteReadiness.recoveryAction,
          }
          : {}),
      },
      tokenRegistry: {
        status: registryReady ? "pass" : "block",
        loaded: true,
        tokenCount: tokenRegistry.metadata.tokenCount,
        signed: tokenRegistry.metadata.signature.verified,
        governed,
      },
      agentWallet: {
        status: offline
          ? "not_checked"
          : agentWalletCheckReady
            ? "pass"
            : "block",
        activeWallet: offline ? "not_checked" : agentWalletActive,
        executionCapability: offline
          ? "not_checked"
          : agentWalletCapabilityReady && executionAuthority.verified
            ? "pass"
            : "block",
        ...(detectedWalletMode !== undefined ? { walletMode: detectedWalletMode } : {}),
        ...(passwordRequiredForExecute !== undefined ? { passwordRequiredForExecute } : {}),
        capabilitySummary: skillAgentWalletCapabilitySummary(agentWalletCapabilities, agentWalletCapabilityReady),
        ...(agentWalletReasonCode ? { reasonCode: agentWalletReasonCode } : {}),
        ...(agentWalletRecoveryAction ? { recoveryAction: agentWalletRecoveryAction } : {}),
      },
    },
    boundaries: {
      serverRequired: false,
      externalComparisonProviders: false,
      thirdPartyExecution: false,
      executionProvider: "metamask-agent-wallet",
      walletScope: "active-agent-wallet",
      walletIdentifierInput: false,
      serviceFee: {
        enabled: false,
        mechanism: "none",
        activationRequires: "reviewed-provider-capability",
      },
    },
  };
}

function isTruthyCliField(value: string | undefined): boolean {
  const normalized = value?.trim().toLowerCase();
  return normalized === "true" || normalized === "1" || normalized === "yes";
}

function skillAgentWalletReadinessFailure(error: unknown): {
  reasonCode: string;
  recoveryAction: string;
} {
  if (error instanceof SweepDustError && error.code === "AGENT_WALLET_NOT_READY") {
    if (error.details["authenticated"] === false) {
      return {
        reasonCode: "agent_wallet_not_authenticated",
        recoveryAction: "login_agent_wallet",
      };
    }
    const blockers = Array.isArray(error.details["blockers"])
      ? error.details["blockers"].filter((value): value is string => typeof value === "string")
      : [];
    if (blockers.includes("Sweep Dust requires the existing BYOK wallet that owns the assets.")) {
      return {
        reasonCode: "existing_byok_wallet_required",
        recoveryAction: "initialize_or_select_byok_wallet",
      };
    }
    if (blockers.some((blocker) => blocker.includes("Trading mode must be guard"))) {
      return {
        reasonCode: "agent_wallet_guard_mode_required",
        recoveryAction: "set_agent_wallet_guard_mode",
      };
    }
    if (blockers.some((blocker) => blocker.includes("Wallet mode must be"))) {
      return {
        reasonCode: "agent_wallet_server_mode_required",
        recoveryAction: "initialize_agent_wallet_guard_mode",
      };
    }
  }
  return {
    reasonCode: "agent_wallet_not_ready",
    recoveryAction: "refresh_agent_wallet_session",
  };
}

function skillAgentWalletCapabilitySummary(
  capabilities: AgentWalletExecutionCapabilities | undefined,
  capabilityReady: boolean,
) {
  return {
    reviewedCliVersion: capabilities?.cliVersion ?? null,
    reviewedCliMajor: capabilities?.cliMajor ?? null,
    quoteHandlesReady: capabilities ? capabilities.quoteIdExecute === true : capabilityReady,
    statusPollingReady: capabilities
      ? capabilities.pollingIdWatch === true && capabilities.quoteIdStatus === true
      : capabilityReady,
    sequentialFallback: true,
    experimentalExecutionDisabled: true,
    experimentalCapabilitiesAdvertised: capabilities
      ? capabilities.smarterSwapRouting || capabilities.gaslessSwap || capabilities.atomicMultiTokenBatch
      : false,
  };
}

type AutoSkillWalletResolution =
  | {
    ok: true;
    resolvedExecutionMode: "guard-mode" | "existing-wallet-local-bounded";
    walletMode: string;
    passwordRequiredForExecute: boolean;
    activeAddress: string;
  }
  | {
    ok: false;
    walletMode: string;
    passwordRequiredForExecute: boolean;
    reasonCode: string;
    recoveryAction: string;
    blockers: string[];
  };

async function resolveAutoSkillWalletMode(
  agentWallet: AgentWalletHost,
  env: NodeJS.ProcessEnv,
): Promise<AutoSkillWalletResolution> {
  const [authStatus, initShow] = await Promise.all([
    agentWallet.authStatus(),
    agentWallet.initShow(),
  ]);
  const authFields = parseUniqueToonReadinessFields(authStatus, ["authenticated", "status"]);
  const initFields = parseUniqueToonReadinessFields(initShow, [
    "walletMode",
    "tradingMode",
    "mnemonicEncrypted",
  ]);
  const authenticated = isAuthenticatedAgentWalletStatus(authFields);
  const walletMode = initFields["walletMode"]?.trim() ?? "unknown";
  const normalizedWalletMode = walletMode.toLowerCase();
  const normalizedTradingMode = (initFields["tradingMode"]?.trim() ?? "unknown").toLowerCase();
  const isByok = normalizedWalletMode === "byok";

  if (!authenticated) {
    return {
      ok: false,
      walletMode,
      passwordRequiredForExecute: isByok,
      reasonCode: "agent_wallet_not_authenticated",
      recoveryAction: "login_agent_wallet",
      blockers: ["Agent Wallet is not authenticated"],
    };
  }
  if (normalizedWalletMode === "server-wallet" || normalizedWalletMode === "server") {
    if (normalizedTradingMode !== "guard") {
      return {
        ok: false,
        walletMode,
        passwordRequiredForExecute: false,
        reasonCode: "agent_wallet_guard_mode_required",
        recoveryAction: "set_agent_wallet_guard_mode",
        blockers: ["Trading mode must be guard"],
      };
    }
    const activeAddress = await agentWallet.walletAddress();
    if (!evmAddressPattern.test(activeAddress)) {
      return {
        ok: false,
        walletMode,
        passwordRequiredForExecute: false,
        reasonCode: "active_agent_wallet_unavailable",
        recoveryAction: "select_or_create_agent_wallet",
        blockers: ["Active Agent Wallet address must be a valid 0x-prefixed 40-hex address."],
      };
    }
    return {
      ok: true,
      resolvedExecutionMode: "guard-mode",
      walletMode,
      passwordRequiredForExecute: false,
      activeAddress,
    };
  }
  if (isByok) {
    if (normalizedTradingMode === "beast") {
      return {
        ok: false,
        walletMode,
        passwordRequiredForExecute: true,
        reasonCode: "agent_wallet_guard_mode_required",
        recoveryAction: "set_agent_wallet_guard_mode",
        blockers: ["Trading mode beast is not allowed"],
      };
    }
    const mnemonicEncrypted = initFields["mnemonicEncrypted"] === undefined
      ? isByokMnemonicEncryptedOnDisk(env, { useActiveProfile: true })
      : isTruthyCliField(initFields["mnemonicEncrypted"]);
    if (!mnemonicEncrypted) {
      return {
        ok: false,
        walletMode,
        passwordRequiredForExecute: true,
        reasonCode: "agent_wallet_not_ready",
        recoveryAction: "refresh_agent_wallet_session",
        blockers: ["Sweep Dust execution requires an encrypted BYOK mnemonic"],
      };
    }
    const activeAddress = await agentWallet.walletAddress();
    const byokAddressReadiness = sweepDustByokExecutionReadiness({
      authenticated: true,
      walletMode: initFields["walletMode"] ?? "byok",
      tradingMode: initFields["tradingMode"] ?? "",
      mnemonicEncrypted: true,
      activeAddress,
      env: {
        ...env,
        MM_PASSWORD: encryptedByokRuntimePassword(env) ?? "preflight-unlock-placeholder",
        SWEEP_DUST_EXISTING_WALLET_LOCAL_EXECUTE_CONSENT: existingWalletLocalRiskAcknowledgment,
      },
    });
    if (byokAddressReadiness.blockers.some((blocker) => blocker.startsWith("Expected BYOK address"))) {
      return {
        ok: false,
        walletMode,
        passwordRequiredForExecute: true,
        reasonCode: "active_byok_address_mismatch",
        recoveryAction: "select_expected_byok_wallet",
        blockers: byokAddressReadiness.blockers,
      };
    }
    if (byokAddressReadiness.blockers.some((blocker) => blocker.startsWith("Active Agent Wallet address"))) {
      return {
        ok: false,
        walletMode,
        passwordRequiredForExecute: true,
        reasonCode: "active_agent_wallet_unavailable",
        recoveryAction: "select_or_create_agent_wallet",
        blockers: byokAddressReadiness.blockers,
      };
    }
    if (byokAddressReadiness.blockers.length > 0) {
      return {
        ok: false,
        walletMode,
        passwordRequiredForExecute: true,
        reasonCode: "agent_wallet_not_ready",
        recoveryAction: "refresh_agent_wallet_session",
        blockers: byokAddressReadiness.blockers,
      };
    }
    return {
      ok: true,
      resolvedExecutionMode: "existing-wallet-local-bounded",
      walletMode,
      passwordRequiredForExecute: true,
      activeAddress,
    };
  }
  return {
    ok: false,
    walletMode,
    passwordRequiredForExecute: false,
    reasonCode: "agent_wallet_not_ready",
    recoveryAction: "initialize_agent_wallet_guard_mode",
    blockers: ["Wallet mode must be server-wallet or encrypted byok"],
  };
}

function isByokUnlockOnlyError(error: unknown): boolean {
  if (!(error instanceof SweepDustError) || error.code !== "AGENT_WALLET_NOT_READY") {
    return false;
  }
  const blockers = Array.isArray(error.details["blockers"])
    ? error.details["blockers"].filter((value): value is string => typeof value === "string")
    : [];
  return blockers.length === 1 && blockers[0] === "Encrypted BYOK runtime unlock is required for execution";
}

export async function runSkillRuntimeRefine(
  argv: string[],
  dependencies: SkillRuntimePreviewDependencies = {},
): Promise<Record<string, unknown>> {
  const request = parseRefineArguments(argv);
  const baseEnv = dependencies.env ?? process.env;
  const nowUnixSeconds = dependencies.nowUnixSeconds ?? Math.floor(Date.now() / 1_000);
  const tokenRegistry = dependencies.tokenRegistry ?? loadTokenRegistryWithMetadata();
  const sessionStore = dependencies.sessionStore ?? localPreviewSessionStore(baseEnv);
  const previewIntentToken = request.previewIntentToken ??
    sessionStore.singleRefinementToken(nowUnixSeconds);
  const reservation = sessionStore.reserveForRefinement(previewIntentToken, nowUnixSeconds);
  const reviewed = reservation.record;
  const allowExternalTokenRiskLookup =
    request.allowExternalTokenRiskLookup || reviewed.settings.riskMode === "include-unknown";
  const env = applyExternalTokenRiskLookupConsent(baseEnv, allowExternalTokenRiskLookup);
  try {
  const secret = env["SWEEP_DUST_PREVIEW_INTENT_SECRET"]?.trim();
  if (!secret) {
    throw new SweepDustError("Bundled skill Preview secret is not configured", "INVARIANT_FAILED");
  }
  const instanceId = reviewed.previewIntent.serverInstanceId;
  if (!instanceId || reviewed.tokenRegistryHash !== tokenRegistry.metadata.sha256) {
    throw new SweepDustError("Local Preview refinement binding changed", "PREVIEW_INTENT_INVALID");
  }
  const verifiedIntent = verifyPreviewIntent({
    token: reviewed.previewIntent.token,
    settings: reviewed.settings,
    tokenRegistryHash: tokenRegistry.metadata.sha256,
    executionPlanHash: executionPlanBindingHash(reviewed.plan, secret),
    nowUnixSeconds,
    secret,
    serverInstanceId: instanceId,
    requireServerInstanceId: true,
    requireExecutionPlanHash: true,
  });
  const reviewedPreviewHash = previewHash(reviewed.preview);
  if (verifiedIntent.previewHash !== reviewedPreviewHash) {
    throw new SweepDustError("Local Preview refinement hash changed", "PREVIEW_INTENT_INVALID");
  }
  const availableSelection = reviewed.assetSelection;
  if (!availableSelection || availableSelection.length === 0) {
    throw new SweepDustError("Local Preview has no selectable assets", "INVARIANT_FAILED");
  }
  const selectionById = new Map(availableSelection.map((item) => [item.selectionId, item]));
  const unknownIds = request.selectionIds.filter((selectionId) => !selectionById.has(selectionId));
  if (unknownIds.length > 0) {
    throw new SweepDustError("Preview selection contains unknown or stale asset ids", "PREVIEW_INTENT_INVALID", {
      unknownSelectionCount: unknownIds.length,
    });
  }
  const requestedAssets = request.selectionIds.map((selectionId) => selectionById.get(selectionId)!);
  const baseNextSettings: SweepPipelineSettings = request.mode === "exclude"
    ? {
      ...reviewed.settings,
      ignoreTokens: mergeTokenFilters(reviewed.settings.ignoreTokens ?? [], requestedAssets),
    }
    : {
      ...reviewed.settings,
      includeTokens: requestedAssets.map(({ chainId, token }) => ({ chainId, token })),
    };
  const nextSettings: SweepPipelineSettings = request.maxTotalFeesUsd !== undefined
    ? { ...baseNextSettings, maxTotalFeesUsd: request.maxTotalFeesUsd }
    : baseNextSettings;

  const refinementArguments = settingsToPreviewArguments(nextSettings, {
    includeNativeGasReserveUsd: reviewed.autoNativeGasReserveUsd !== true,
  });
  if (allowExternalTokenRiskLookup) {
    refinementArguments.push("--allow-external-token-risk-lookup");
  }
  const refined = await runSkillRuntimePreview(refinementArguments, {
    ...dependencies,
    env,
    nowUnixSeconds,
    tokenRegistry,
    sessionStore,
    ...(reviewed.previewMode === "inventory" ? { scanner: retainedInventoryScanner(reviewed) } : {}),
  }, { allowSelectionFilters: true });
  reservation.commit();
  return {
    ...refined,
    refinement: {
      selectionMode: request.mode,
      changedAssetCount: request.selectionIds.length,
      oldPreviewInvalidated: true,
    },
  };
  } catch (error) {
    reservation.rollback();
    throw error;
  }
}

export async function runSkillRuntimeInventory(
  argv: string[],
  dependencies: SkillRuntimePreviewDependencies = {},
): Promise<Record<string, unknown>> {
  return runSkillRuntimePreview(argv, dependencies, { inventoryOnly: true });
}

export async function runSkillRuntimePreview(
  argv: string[],
  dependencies: SkillRuntimePreviewDependencies = {},
  internalOptions: { allowSelectionFilters?: boolean; inventoryOnly?: boolean } = {},
): Promise<Record<string, unknown>> {
  const runtimeEnvironment = skillAgentWalletRuntimeEnvironment(dependencies.env ?? process.env);
  const env = runtimeEnvironment.runtimeEnv;
  assertRuntimePreviewNotCancelled(dependencies.abortSignal);
  const nowMilliseconds = dependencies.nowMilliseconds ?? Date.now;
  const previewQuoteBudgetMilliseconds = previewQuoteBudgetMsFromEnv(env);
  const previewDeadlineMilliseconds = nowMilliseconds() + previewQuoteBudgetMilliseconds;
  const parsedArguments = parseSkillRuntimePreviewArguments(argv, internalOptions, env);
  const normalizedArgv = parsedArguments.normalizedArgv;
  const effectiveEnv = applyExternalTokenRiskLookupConsent(env, parsedArguments.allowExternalTokenRiskLookup);
  const options = parseCliOptions(["node", "sweep-dust-skill", "--quote", ...normalizedArgv], effectiveEnv);
  if (options.includeRaw) {
    throw new SweepDustError("Bundled skill Preview cannot expose raw output", "INVARIANT_FAILED", {
      field: "includeRaw",
    });
  }
  const nowUnixSeconds = dependencies.nowUnixSeconds ?? Math.floor(Date.now() / 1_000);
  const tokenRegistry = dependencies.tokenRegistry ?? loadTokenRegistryWithMetadata();
  const configuredAgentWallet = dependencies.agentWallet ?? createConfiguredAgentWalletAdapter({
    env: applyExternalTokenRiskLookupConsent(
      runtimeEnvironment.adapterEnv,
      parsedArguments.allowExternalTokenRiskLookup,
    ),
  });
  const agentWallet = cacheAgentWalletAddress(configuredAgentWallet);
  const scanner = dependencies.scanner ?? createLiveBalanceScanner({
    agentWallet,
    tokenRegistry: tokenRegistry.tokens,
    env: effectiveEnv,
    metadataCache: dependencies.metadataCache ?? skillPreviewMetadataCache,
  });
  let settings = cliPipelineSettings(options);
  let pipelineScanner = scanner;
  const autoMaxTotalSweepUsd = true;
  let selectedPreviewValueDerivation: Record<string, unknown> = {
    mode: "auto",
  };
  const autoNativeGasReserveUsd =
    !normalizedArgv.includes("--native-gas-reserve-usd") && !effectiveEnv["SWEEP_DUST_NATIVE_GAS_RESERVE_USD"]?.trim();
  let nativeReserveDerivation: Record<string, unknown> = {
    mode: "manual",
    valueUsd: settings.nativeGasReserveUsd ?? "0.50",
  };
  if (autoMaxTotalSweepUsd || autoNativeGasReserveUsd) {
    dependencies.onProgress?.({
      stage: "inventory",
      totalSourceChainCount: settings.sourceChainIds.length,
      completedSourceChainCount: 0,
      completedSourceChainIds: [],
    });
    const derived = await deriveAutomaticSweepBounds({
      settings,
      scanner,
      agentWallet,
      env: effectiveEnv,
      autoMaxTotalSweepUsd,
      autoNativeGasReserveUsd,
      ...(dependencies.abortSignal ? { abortSignal: dependencies.abortSignal } : {}),
    });
    settings = derived.settings;
    pipelineScanner = derived.scanner;
    selectedPreviewValueDerivation = derived.publicSelectedPreviewValueDerivation;
    nativeReserveDerivation = derived.publicNativeReserveDerivation;
  }
  const pipeline = dependencies.runPipeline ?? runSweepPipeline;
  assertRuntimePreviewNotCancelled(dependencies.abortSignal);
  const result = await pipeline({
    mode: internalOptions.inventoryOnly === true ? "dry-run" : "quote",
    allowDemoAccount: false,
    includeRaw: false,
    waitForMfa: false,
    settings,
    nowUnixSeconds,
    scanner: pipelineScanner,
    agentWallet,
    tokenRegistry: tokenRegistry.tokens,
    tokenRegistryMetadata: tokenRegistry.metadata,
    tokenRegistryHash: tokenRegistry.metadata.sha256,
    sweepId: `preview-${randomUUID()}`,
    env: effectiveEnv,
    adaptiveAdmissionPreviewCache:
      dependencies.adaptiveAdmissionPreviewCache ?? skillAdaptiveAdmissionPreviewCache,
    inventoryAlreadyScanned: autoNativeGasReserveUsd,
    previewDeadlineMilliseconds,
    nowMilliseconds,
    ...(dependencies.abortSignal ? { abortSignal: dependencies.abortSignal } : {}),
    ...(dependencies.onProgress ? { onPreviewProgress: dependencies.onProgress } : {}),
  });

  if (settings.sweepMode === "single-destination" && result.plan.policy.sweepMode !== "per-chain-native") {
    settings = {
      ...settings,
      ...(settings.destinationSymbol === undefined ? { destinationSymbol: result.plan.policy.destinationSymbol } : {}),
      ...(settings.destinationToken === undefined
        ? { destinationToken: result.plan.policy.destinationAsset }
        : {}),
    };
  }
  const secret = effectiveEnv["SWEEP_DUST_PREVIEW_INTENT_SECRET"]?.trim();
  if (!secret) {
    throw new SweepDustError("Bundled skill Preview secret is not configured", "INVARIANT_FAILED");
  }
  const sessionPlan = retainedSessionPlan(result.plan);
  const retainedScanCoverage = pipelineScanner.scanCoverage?.();
  const retainedInventoryStats = pipelineScanner.inventoryStats?.();
  const inventorySnapshot = internalOptions.inventoryOnly === true
    ? {
      account: sessionPlan.policy.userAccount,
      sourceChainIds: [...settings.sourceChainIds],
      nativeChainIds: nativeChainIdsForPreviewSettings(settings),
      maxDustUsdPerToken: settings.maxDustUsdPerToken,
      balances: result.balances.map((balance) => ({ ...balance })),
      nativeBalances: (result.nativeBalances ?? []).map((balance) => ({ ...balance })),
      ...(retainedScanCoverage
        ? { scanCoverage: cloneRuntimeScanCoverage(retainedScanCoverage) }
        : {}),
      ...(retainedInventoryStats
        ? { inventoryStats: { ...retainedInventoryStats } }
        : {}),
    }
    : undefined;
  const previewIntent = createPreviewIntent({
    settings,
    previewHash: previewHash(result.preview),
    tokenRegistryHash: tokenRegistry.metadata.sha256,
    executionPlanHash: executionPlanBindingHash(sessionPlan, secret),
    nowUnixSeconds,
    secret,
    ttlSeconds: previewTtlSeconds(sessionPlan, nowUnixSeconds),
    serverInstanceId: randomUUID(),
  });
  const publicPreviewIntentToken = createPublicPreviewIntentToken();
  const assetSelection = buildRuntimeAssetSelection(
    result.balances,
    result.nativeBalances ?? [],
    result.plan,
    previewIntent,
    secret,
  );
  const response: Record<string, unknown> = {
    ...buildSkillSweepDustPreviewResult({ result, settings, previewIntent, env, publicPreviewIntentToken }),
    assets: publicRuntimeAssetSelection(
      assetSelection,
      result.balances,
      result.nativeBalances ?? [],
      result.plan,
      internalOptions.inventoryOnly === true,
    ),
    ...(internalOptions.inventoryOnly === true
      ? {
        inventory: {
          executionAllowed: false,
          quoteMode: "not_requested",
          nextAction: "Select assets, then run refine for a fresh executable Preview.",
        },
      }
      : {}),
  };
  const consent = response["consent"];
  if (!isRecord(consent)) {
    throw new SweepDustError("Bundled skill Preview did not produce exact consent", "INVARIANT_FAILED");
  }
  const sessionStore = dependencies.sessionStore ?? localPreviewSessionStore(effectiveEnv);
  sessionStore.save({
    schemaVersion: 2,
    runtimeBindingHash: sessionStore.runtimeBindingHash,
    publicPreviewIntentToken,
    previewIntent,
    settings,
    plan: sessionPlan,
    preview: result.preview,
    tokenRegistryHash: tokenRegistry.metadata.sha256,
    consent,
    assetSelection,
    ...(inventorySnapshot ? { inventorySnapshot } : {}),
    ...(internalOptions.inventoryOnly === true ? { previewMode: "inventory" as const } : { previewMode: "quote" as const }),
    autoMaxTotalSweepUsd,
    autoNativeGasReserveUsd,
    createdAtUnixSeconds: nowUnixSeconds,
    expiresAtUnixSeconds: previewIntent.expiresAtUnixSeconds,
  }, nowUnixSeconds);

  return {
    ...response,
    runtime: {
      kind: "skill-bundled",
      transport: "direct",
      sessionStorage: "local-encrypted-short-lived",
      serverRequired: false,
      previewQuoteBudgetMilliseconds,
      selectedPreviewValueUsd: {
        mode: selectedPreviewValueDerivation["mode"] === "internal" ? "derived-preview" : "manual",
        valueUsd: result.preview.totals.grossUsd,
      },
      nativeGasReserveUsd: nativeReserveDerivation,
      previewMode: internalOptions.inventoryOnly === true ? "inventory" : "quote",
      externalTokenRiskLookup: parsedArguments.allowExternalTokenRiskLookup,
    },
  };
}

function retainedInventoryScanner(record: LocalPreviewSessionRecord): BalanceScanner {
  const snapshot = record.inventorySnapshot;
  if (!snapshot) {
    throw new SweepDustError("Local inventory snapshot is unavailable", "PREVIEW_INTENT_INVALID");
  }
  const assertScope = (
    account: string,
    chainIds: number[],
    maxDustUsdPerToken?: string,
    nativeChainIds?: number[],
    signal?: AbortSignal,
  ) => {
    assertRuntimePreviewNotCancelled(signal);
    if (
      account.toLowerCase() !== snapshot.account.toLowerCase() ||
      !sameRuntimeChainScope(chainIds, snapshot.sourceChainIds) ||
      (maxDustUsdPerToken !== undefined && maxDustUsdPerToken !== snapshot.maxDustUsdPerToken) ||
      (nativeChainIds !== undefined && !sameRuntimeChainScope(nativeChainIds, snapshot.nativeChainIds))
    ) {
      throw new SweepDustError("Local inventory snapshot scope changed", "PREVIEW_INTENT_INVALID", {
        check: "inventory_snapshot_scope",
      });
    }
  };
  const cloneBalances = () => snapshot.balances.map((balance) => ({ ...balance }));
  const cloneNativeBalances = () => snapshot.nativeBalances.map((balance) => ({ ...balance }));
  const scanner: BalanceScanner = {
    scan: async (account, chainIds, maxDustUsdPerToken, options) => {
      assertScope(account, chainIds, maxDustUsdPerToken, undefined, options?.signal);
      return cloneBalances();
    },
    scanSnapshot: async (account, chainIds, maxDustUsdPerToken, options) => {
      assertScope(account, chainIds, maxDustUsdPerToken, undefined, options?.signal);
      return {
        balances: cloneBalances(),
        ...(snapshot.scanCoverage ? { scanCoverage: cloneRuntimeScanCoverage(snapshot.scanCoverage) } : {}),
        ...(snapshot.inventoryStats ? { inventoryStats: { ...snapshot.inventoryStats } } : {}),
      };
    },
    scanNativeBalances: async (account, chainIds, options) => {
      assertScope(account, snapshot.sourceChainIds, undefined, chainIds, options?.signal);
      return cloneNativeBalances();
    },
    scanInventory: async (account, chainIds, nativeChainIds, maxDustUsdPerToken, options) => {
      assertScope(account, chainIds, maxDustUsdPerToken, nativeChainIds, options?.signal);
      return {
        balances: cloneBalances(),
        nativeBalances: cloneNativeBalances(),
        ...(snapshot.scanCoverage ? { scanCoverage: cloneRuntimeScanCoverage(snapshot.scanCoverage) } : {}),
        ...(snapshot.inventoryStats ? { inventoryStats: { ...snapshot.inventoryStats } } : {}),
      };
    },
    inventoryStats: () => snapshot.inventoryStats ? { ...snapshot.inventoryStats } : undefined,
    scanCoverage: () => snapshot.scanCoverage ? cloneRuntimeScanCoverage(snapshot.scanCoverage) : undefined,
  };
  return scanner;
}

function sameRuntimeChainScope(left: number[], right: number[]): boolean {
  return [...new Set(left)].sort((a, b) => a - b).join(",") ===
    [...new Set(right)].sort((a, b) => a - b).join(",");
}

function cloneRuntimeScanCoverage(coverage: NonNullable<ReturnType<NonNullable<BalanceScanner["scanCoverage"]>>>) {
  return {
    ...coverage,
    requestedChainIds: [...coverage.requestedChainIds],
    completedChainIds: [...coverage.completedChainIds],
    failedChainIds: [...coverage.failedChainIds],
    uncoveredChainIds: [...coverage.uncoveredChainIds],
  };
}

function buildRuntimeAssetSelection(
  balances: DustBalance[],
  nativeBalances: NativeBalance[],
  plan: SweepPlan,
  previewIntent: PreviewIntent,
  secret: string,
): NonNullable<LocalPreviewSessionRecord["assetSelection"]> {
  const instanceId = previewIntent.serverInstanceId;
  if (!instanceId) {
    throw new SweepDustError("Local Preview selection binding is missing", "PREVIEW_INTENT_INVALID");
  }
  const seen = new Set<string>();
  const assets = [
    ...balances.map((balance) => ({ kind: "erc20" as const, chainId: balance.chainId, token: balance.token })),
    ...nativeBalances.map((balance) => ({
      kind: "native" as const,
      chainId: balance.chainId,
      token: NATIVE_TOKEN_FILTER_ADDRESS,
    })),
  ];
  return assets.map((asset) => {
    const selectionId = `asset_${createHmac("sha256", secret)
      .update(`${instanceId}:${asset.kind}:${asset.chainId}:${asset.token.toLowerCase()}`)
      .digest("base64url")
      .slice(0, 24)}`;
    if (seen.has(selectionId)) {
      throw new SweepDustError("Local Preview asset selection collision", "INVARIANT_FAILED");
    }
    seen.add(selectionId);
    return { selectionId, kind: asset.kind, chainId: asset.chainId, token: asset.token };
  });
}

const maxPublicRuntimeAssetRows = 512;

function publicRuntimeAssetSelection(
  selection: NonNullable<LocalPreviewSessionRecord["assetSelection"]>,
  balances: DustBalance[],
  nativeBalances: NativeBalance[],
  plan: SweepPlan,
  inventoryOnly = false,
): Record<string, unknown> {
  const executable = new Map<string, SweepStep>();
  for (const step of plan.steps) {
    if (step.type === "swap" || step.type === "bridge") {
      executable.set(`erc20:${step.balance.chainId}:${step.balance.token.toLowerCase()}`, step);
    } else if (step.type === "native_bridge" && step.routeRole !== "source_native_consolidation") {
      executable.set(`native:${step.sourceChainId}:${NATIVE_TOKEN_FILTER_ADDRESS}`, step);
    }
  }
  const blocked = new Map(plan.skipped.map((skip) => [
    `${skip.token.toLowerCase() === NATIVE_TOKEN_FILTER_ADDRESS ? "native" : "erc20"}:${skip.chainId}:${skip.token.toLowerCase()}`,
    skippedDiagnosticCode(skip),
  ]));
  const selectionByToken = new Map(selection.map((item) => [
    `${item.kind}:${item.chainId}:${item.token.toLowerCase()}`,
    item.selectionId,
  ]));
  const groups = new Map<number, Array<Record<string, unknown>>>();

  const displayAssets = [
    ...balances.map((balance) => ({
      kind: "erc20" as const,
      chainId: balance.chainId,
      token: balance.token,
      symbol: balance.symbol,
      amount: balance.humanAmount,
      usdValue: balance.usdValue,
    })),
    ...nativeBalances.map((balance) => ({
      kind: "native" as const,
      chainId: balance.chainId,
      token: NATIVE_TOKEN_FILTER_ADDRESS,
      symbol: balance.symbol,
      amount: balance.amount,
      usdValue: balance.usdValue,
    })),
  ];
  if (displayAssets.length > maxPublicRuntimeAssetRows) {
    throw new SweepDustError("Wallet inventory exceeds the complete public Preview review limit", "INVARIANT_FAILED", {
      maxAssetCount: maxPublicRuntimeAssetRows,
    });
  }
  const publicDisplayAssets = displayAssets;
  for (const asset of publicDisplayAssets) {
    const key = `${asset.kind}:${asset.chainId}:${asset.token.toLowerCase()}`;
    const executableStep = executable.get(key);
    const selected = inventoryOnly || executableStep !== undefined;
    const row = {
      selectionId: selectionByToken.get(key),
      assetType: asset.kind,
      symbol: asset.symbol,
      tokenFingerprint: publicTokenFingerprint(asset.chainId, asset.token),
      amount: asset.amount,
      usdValue: asset.usdValue,
      selected,
      status: inventoryOnly ? "selected" : executableStep ? "executable" : "blocked",
      ...(executableStep
        ? publicAssetExecutionRoute(
            executableStep,
            plan.policy.sweepMode === "per-chain-native" ? undefined : plan.policy.destinationChainId,
          )
        : {}),
      ...(blocked.has(key) ? { reasonCode: blocked.get(key) } : {}),
    };
    const chainRows = groups.get(asset.chainId) ?? [];
    chainRows.push(row);
    groups.set(asset.chainId, chainRows);
  }

  return {
    totalCount: displayAssets.length,
    displayedCount: publicDisplayAssets.length,
    hiddenCount: Math.max(0, displayAssets.length - publicDisplayAssets.length),
    truncated: displayAssets.length > publicDisplayAssets.length,
    defaultSelectedCount: inventoryOnly
      ? displayAssets.length
      : displayAssets.filter((asset) =>
        executable.has(`${asset.kind}:${asset.chainId}:${asset.token.toLowerCase()}`)
      ).length,
    selectionField: "selectionId",
    groups: [...groups.entries()]
      .sort(([left], [right]) => left - right)
      .map(([chainId, assets]) => ({ chainId, assets })),
  };
}

function publicAssetExecutionRoute(step: SweepStep, policyDestinationChainId?: number): Record<string, unknown> {
  const sourceChainId = step.type === "swap" ? step.chainId : step.sourceChainId;
  const sourceNativeConsolidation = step.type === "swap" && step.routeRole === "source_native_consolidation";
  const routeRole = step.type === "swap" || step.type === "native_bridge" ? step.routeRole : undefined;
  const destinationChainId = sourceNativeConsolidation
    ? step.chainId
    : step.type === "swap"
      ? policyDestinationChainId ?? step.chainId
      : step.destinationChainId;
  return {
    route: {
      operation: step.type,
      strategy: routeRole ?? "direct",
      sourceChainId,
      destinationChainId,
      ...(sourceNativeConsolidation && policyDestinationChainId !== undefined
        ? { finalDestinationChainId: policyDestinationChainId }
        : {}),
      provider: step.quote.provider,
    },
    expectedReceive: {
      symbol: step.quote.buySymbol,
      amount: formatAssetReceiveAmount(step.quote.valueRaw, step.quote),
      stage: sourceNativeConsolidation ? "source_chain_before_shared_bridge" : "final_destination",
    },
    minimumReceive: {
      symbol: step.quote.buySymbol,
      amount: formatAssetReceiveAmount(step.quote.minBuyAmountRaw, step.quote),
      stage: sourceNativeConsolidation ? "source_chain_before_shared_bridge" : "final_destination",
    },
    estimatedFeeUsd: step.quote.estimatedFeesUsd,
    ...(step.quote.slippagePercent ? { slippagePercent: step.quote.slippagePercent } : {}),
  };
}

function skillJobDestinationBinding(plan: SweepPlan): { destinationChainId?: number; destinationSymbol?: string } {
  if (plan.policy.sweepMode !== "per-chain-native") {
    return {
      destinationChainId: plan.policy.destinationChainId,
      destinationSymbol: plan.policy.destinationSymbol,
    };
  }
  return {};
}

function formatAssetReceiveAmount(valueRaw: bigint, quote: NormalizedQuote): string {
  const decimals = quote.buyToken === "native"
    ? (quote.buyDecimals ?? 18)
    : quote.buyDecimals;
  if (
    decimals === undefined ||
    !Number.isSafeInteger(decimals) ||
    decimals < 0 ||
    decimals > 36
  ) {
    throw new SweepDustError(
      "ERC-20 destination quote is missing valid buyDecimals",
      "INVARIANT_FAILED",
      { field: "buyDecimals" },
    );
  }
  if (decimals === 0) {
    return valueRaw.toString();
  }
  const scale = 10n ** BigInt(decimals);
  const whole = valueRaw / scale;
  const fraction = (valueRaw % scale).toString().padStart(decimals, "0").replace(/0+$/u, "");
  return fraction.length > 0 ? `${whole}.${fraction}` : whole.toString();
}

function requiredPreviewIntentSecret(env: NodeJS.ProcessEnv): string {
  const secret = env["SWEEP_DUST_PREVIEW_INTENT_SECRET"]?.trim();
  if (!secret) {
    throw new SweepDustError("Bundled skill Preview secret is not configured", "INVARIANT_FAILED");
  }
  return secret;
}

function assertReviewedPreviewSessionBinding(input: {
  previewIntentToken: string;
  reviewed: LocalPreviewSessionRecord;
  tokenRegistry: LoadedTokenRegistry;
  nowUnixSeconds: number;
  secret: string;
}): string {
  if (input.reviewed.previewMode === "inventory") {
    throw new SweepDustError(
      "Inventory session cannot execute; refine the selected assets into a fresh executable Preview first",
      "PREVIEW_INTENT_INVALID",
    );
  }
  if (input.reviewed.tokenRegistryHash !== input.tokenRegistry.metadata.sha256) {
    throw new SweepDustError("Local Preview session registry binding changed", "PREVIEW_INTENT_INVALID");
  }
  const serverInstanceId = input.reviewed.previewIntent.serverInstanceId;
  if (!serverInstanceId) {
    throw new SweepDustError("Local Preview session instance binding is missing", "PREVIEW_INTENT_INVALID");
  }
  const verifiedIntent = verifyPreviewIntent({
    token: input.reviewed.previewIntent.token,
    settings: input.reviewed.settings,
    tokenRegistryHash: input.tokenRegistry.metadata.sha256,
    executionPlanHash: executionPlanBindingHash(input.reviewed.plan, input.secret),
    nowUnixSeconds: input.nowUnixSeconds,
    secret: input.secret,
    serverInstanceId,
    requireServerInstanceId: true,
    requireExecutionPlanHash: true,
  });
  const reviewedPreviewHash = previewHash(input.reviewed.preview);
  if (verifiedIntent.previewHash !== reviewedPreviewHash) {
    throw new SweepDustError("Local Preview session hash binding changed", "PREVIEW_INTENT_INVALID");
  }
  return reviewedPreviewHash;
}

function skillConsentProofHash(previewIntentToken: string, proof: string, secret: string): string {
  return createHmac("sha256", secret)
    .update("sweep-dust-skill-consent-proof-v1\0")
    .update(previewIntentTokenHash(previewIntentToken))
    .update("\0")
    .update(proof)
    .digest("hex");
}

function assertSkillConsentProof(input: {
  previewIntentToken: string;
  proof: string;
  reviewed: LocalPreviewSessionRecord;
  nowUnixSeconds: number;
  secret: string;
}): void {
  const authorization = input.reviewed.consentAuthorization;
  if (!authorization) {
    throw new SweepDustError(
      "Bundled skill execute requires a fresh one-time consent proof",
      "PREVIEW_INTENT_INVALID",
      { check: "consent_proof_missing" },
    );
  }
  if (authorization.expiresAtUnixSeconds <= input.nowUnixSeconds) {
    throw new SweepDustError(
      "Bundled skill consent proof has expired",
      "PREVIEW_INTENT_EXPIRED",
      { check: "consent_proof_expired" },
    );
  }
  const expected = Buffer.from(authorization.proofHash, "hex");
  const actual = Buffer.from(
    skillConsentProofHash(input.previewIntentToken, input.proof, input.secret),
    "hex",
  );
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    throw new SweepDustError(
      "Bundled skill consent proof is invalid",
      "PREVIEW_INTENT_INVALID",
      { check: "consent_proof_invalid" },
    );
  }
}

export async function runSkillRuntimeExecute(
  argv: string[],
  dependencies: SkillRuntimePreviewDependencies = {},
): Promise<Record<string, unknown>> {
  const runtimeEnvironment = skillAgentWalletRuntimeEnvironment(dependencies.env ?? process.env);
  const env = runtimeEnvironment.runtimeEnv;
  const request = parseExecuteArguments(argv);
  const executionAuthority = assertSkillRuntimeExecutionAuthority(env);
  if (
    !runtimeEnvironment.isAutoMode &&
    runtimeEnvironment.configuredMode !== "guard-mode" &&
    runtimeEnvironment.configuredMode !== existingWalletExecutionMode
  ) {
    throw new SweepDustError("Unsupported Agent Wallet execution mode", "AGENT_WALLET_NOT_READY", {
      executionBoundary: runtimeEnvironment.configuredMode,
      reasonCode: "agent_wallet_not_ready",
      recoveryAction: "set_agent_wallet_guard_mode",
    });
  }
  const nowUnixSeconds = dependencies.nowUnixSeconds ?? Math.floor(Date.now() / 1_000);
  const paths = persistentStorePaths(env);
  if ((dependencies.jobStore === undefined) !== (dependencies.statusStore === undefined)) {
    throw new SweepDustError("Bundled skill execute requires job and status stores together", "INVARIANT_FAILED");
  }
  if (!dependencies.jobStore) {
    assertSqliteStorageForExecution(env);
    assertStorageHardeningForExecution(paths, env);
  }
  const jobStore = dependencies.jobStore ?? createPersistentJobStore(paths, env);
  const closeJobStore = dependencies.jobStore === undefined;
  const sessionStore = dependencies.sessionStore ?? localPreviewSessionStore(env);
  let statusStore = dependencies.statusStore;
  let closeStatusStore = false;

  try {
    if (!request.previewIntentToken && request.idempotencyKey) {
      const existingByIdempotency = jobStore.findByIdempotencyKey(request.idempotencyKey);
      if (existingByIdempotency) {
        return runtimeExecutionResponse(existingByIdempotency, undefined, true);
      }
    }
    const previewIntentToken = request.previewIntentToken ?? sessionStore.singleAuthorizedExecutionToken(nowUnixSeconds);
    const previewIntentHash = previewIntentTokenHash(previewIntentToken);
    const idempotencyKey = request.idempotencyKey ?? `skill:${previewIntentHash}`;
    const existingByIdempotency = jobStore.findByIdempotencyKey(idempotencyKey);
    if (existingByIdempotency) {
      if (existingByIdempotency.previewIntentHash !== previewIntentHash) {
        throw new SweepDustError(
          "Idempotency key was already used for a different Preview",
          "IDEMPOTENCY_KEY_CONFLICT",
        );
      }
      return runtimeExecutionResponse(existingByIdempotency, undefined, true);
    }
    if (jobStore.findByPreviewIntentHash(previewIntentHash)) {
      throw new SweepDustError("Preview was already submitted with another idempotency key", "PREVIEW_INTENT_REPLAYED");
    }
    const activeJob = jobStore.findActive();
    if (activeJob) {
      throw new SweepDustError("Another Sweep Dust execution is already active", "ACTIVE_JOB_EXISTS");
    }

    const tokenRegistry = dependencies.tokenRegistry ?? loadTokenRegistryWithMetadata();
    const reloadTokenRegistry = dependencies.reloadTokenRegistry ?? (
      dependencies.tokenRegistry === undefined
        ? () => loadTokenRegistryWithMetadata(tokenRegistry.metadata.sourcePath, undefined, env)
        : undefined
    );
    const reviewed = sessionStore.read(previewIntentToken, nowUnixSeconds);
    const secret = requiredPreviewIntentSecret(env);
    const reviewedPreviewHash = assertReviewedPreviewSessionBinding({
      previewIntentToken,
      reviewed,
      tokenRegistry,
      nowUnixSeconds,
      secret,
    });
    assertSkillSweepDustConsentMatchesBinding({
      consent: reviewed.consent,
      settings: reviewed.settings,
      cleanupCostUsd: skillSweepDustCleanupCostUsd(reviewed.preview.totals),
      tokenRegistryHash: tokenRegistry.metadata.sha256,
      previewHash: reviewedPreviewHash,
    });
    assertSkillConsentProof({
      previewIntentToken,
      proof: request.consentProof,
      reviewed,
      nowUnixSeconds,
      secret,
    });
    assertSignedTokenRegistryForExecute(tokenRegistry.metadata, env);
    assertTokenRegistryGovernanceForExecute(tokenRegistry.tokens, env);

    let executionEnv = env;
    let adapterExecutionEnv = runtimeEnvironment.adapterEnv;
    if (runtimeEnvironment.isAutoMode) {
      const readOnlyAgentWallet = dependencies.agentWallet ?? createConfiguredAgentWalletAdapter({
        env: runtimeEnvironment.adapterEnv,
        allowControlledCliExecution: false,
      });
      const autoMode = await resolveAutoSkillWalletMode(readOnlyAgentWallet, env);
      if (!autoMode.ok) {
        throw new SweepDustError(
          autoMode.blockers[0] ?? "MetaMask Agent Wallet is not ready for automated execution",
          "AGENT_WALLET_NOT_READY",
          {
            walletMode: autoMode.walletMode,
            executionBoundary: "auto",
            reasonCode: autoMode.reasonCode,
            recoveryAction: autoMode.recoveryAction,
            blockers: autoMode.blockers,
          },
        );
      }
      if (autoMode.resolvedExecutionMode === "guard-mode") {
        executionEnv = {
          ...env,
          SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "guard-mode",
        };
        adapterExecutionEnv = {
          ...runtimeEnvironment.adapterEnv,
          SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "guard-mode",
        };
      } else {
        let unlockPassword = encryptedByokRuntimePassword(env);
        if (!unlockPassword) {
          const prompt = dependencies.promptByokPassword ?? promptHiddenByokPasswordFromTty;
          const entered = await prompt();
          if (typeof entered === "string" && entered.trim().length > 0) {
            unlockPassword = entered;
          }
        }
        if (!unlockPassword) {
          throw new SweepDustError(
            "Encrypted BYOK execution requires local runtime unlock. Run this execute command directly in your terminal to unlock locally.",
            "AGENT_WALLET_NOT_READY",
            {
              check: "byok_runtime_unlock_required",
              walletMode: autoMode.walletMode,
              passwordRequiredForExecute: true,
              recoveryAction: "run_execute_in_interactive_terminal",
            },
          );
        }
        executionEnv = {
          ...env,
          SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: existingWalletExecutionMode,
          SWEEP_DUST_EXISTING_WALLET_LOCAL_EXECUTE_CONSENT: existingWalletLocalRiskAcknowledgment,
          MM_PASSWORD: unlockPassword,
        };
        adapterExecutionEnv = {
          ...runtimeEnvironment.adapterEnv,
          SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: existingWalletExecutionMode,
          SWEEP_DUST_EXISTING_WALLET_LOCAL_EXECUTE_CONSENT: existingWalletLocalRiskAcknowledgment,
          MM_PASSWORD: unlockPassword,
        };
      }
    }

    const agentWallet = dependencies.agentWallet ?? createConfiguredAgentWalletAdapter({
      env: adapterExecutionEnv,
      allowControlledCliExecution: true,
    });
    await assertAgentWalletReady(agentWallet, executionEnv);
    await resolveUserAccount({
      allowDemoAccount: false,
      agentWallet,
      env: executionEnv,
    });
    const scanner = dependencies.scanner ?? createLiveBalanceScanner({
      agentWallet,
      tokenRegistry: tokenRegistry.tokens,
      env: executionEnv,
    });
    statusStore = dependencies.statusStore ?? createPersistentStatusStore(paths, env);
    closeStatusStore = dependencies.statusStore === undefined;

    const sweepId = `sweep-${randomUUID()}`;
    const executionAuthorityProvenance = persistedAgentWalletExecutionAuthorityProvenance(executionAuthority);
    const reservation = jobStore.reserveExecution({
      sweepId,
      mode: "execute",
      idempotencyKey,
      previewIntentHash,
      tokenRegistryHash: tokenRegistry.metadata.sha256,
      ...(executionAuthorityProvenance
        ? { executionAuthorityProvenance }
        : {}),
      userAccount: reviewed.plan.policy.userAccount,
      sourceChainIds: reviewed.plan.policy.sourceChainIds,
      ...skillJobDestinationBinding(reviewed.plan),
    });
    if (reservation.duplicate) {
      return runtimeExecutionResponse(reservation.job, undefined, true);
    }

    const currentUnixSeconds = dependencies.nowUnixSeconds === undefined
      ? () => Math.floor(Date.now() / 1_000)
      : () => nowUnixSeconds;
    const executionLease = acquireSweepJobExecutionLease({
      jobStore,
      sweepId,
      purpose: "execution",
      currentUnixSeconds,
    });
    let stopLeaseHeartbeat: () => void = () => undefined;
    try {
      stopLeaseHeartbeat = executionLease.startHeartbeat();
      const consumed = sessionStore.consume(previewIntentToken, nowUnixSeconds);
      const pipeline = dependencies.runPipeline ?? runSweepPipeline;
      const result = await pipeline({
        mode: "execute",
        allowDemoAccount: false,
        includeRaw: false,
        waitForMfa: request.waitForMfa,
        settings: consumed.settings,
        nowUnixSeconds,
        currentUnixSeconds,
        scanner,
        agentWallet: executionLease.bindAgentWallet(agentWallet),
        tokenRegistry: tokenRegistry.tokens,
        tokenRegistryMetadata: tokenRegistry.metadata,
        ...(reloadTokenRegistry ? { reloadTokenRegistry } : {}),
        tokenRegistryHash: tokenRegistry.metadata.sha256,
        expectedPreviewHash: reviewedPreviewHash,
        previewIntentHash,
        reviewedPlan: consumed.plan,
        reviewedPreview: consumed.preview,
        statusStore: executionLease.bindStatusStore(statusStore),
        jobStore: executionLease.jobStore,
        sweepId,
        env: executionEnv,
      });
      const job = result.job ?? executionLease.jobStore.get(sweepId);
      if (!job) {
        throw new SweepDustError("Bundled skill execute did not produce a job", "INVARIANT_FAILED");
      }
      return runtimeExecutionResponse(job, result.executionResult);
    } catch (error) {
      try {
        markSweepJobFailedOrUncertain(executionLease.jobStore, sweepId, "execution_preflight_failed");
      } catch (markError) {
        if (!isSweepJobExecutionLeaseLostError(markError)) {
          throw markError;
        }
      }
      throw error;
    } finally {
      stopLeaseHeartbeat();
      executionLease.release();
    }
  } finally {
    if (closeStatusStore && statusStore) {
      closeRuntimeStoreSafely(statusStore);
    }
    if (closeJobStore) {
      closeRuntimeStoreSafely(jobStore);
    }
  }
}

function assertSkillRuntimeExecutionAuthority(
  env?: NodeJS.ProcessEnv,
): AgentWalletExecutionAuthority {
  const authority = resolveSkillExecutionAuthority(env);
  if (authority.verified) {
    return authority;
  }
  throw new SweepDustError(
    authority.blocker ?? agentWalletExecutionAuthorityBlocker,
    "AGENT_WALLET_NOT_READY",
    {
      check: "agent_wallet_execution_authority",
      reasonCode: authority.reasonCode ?? agentWalletExecutionAuthorityReasonCode,
      recoveryAction: authority.recoveryAction ?? agentWalletExecutionAuthorityRecoveryAction,
    },
  );
}

async function promptHiddenByokPasswordFromTty(): Promise<string | undefined> {
  if (!process.stdin.isTTY || !process.stderr.isTTY) {
    return undefined;
  }
  const stdin = process.stdin;
  const stderr = process.stderr;
  const wasRaw = typeof stdin.isRaw === "boolean" ? stdin.isRaw : false;
  stderr.write("Enter MetaMask Agent Wallet local unlock passphrase: ");
  return new Promise<string | undefined>((resolvePromise) => {
    let buffer = "";
    const cleanup = () => {
      stdin.removeListener("data", onData);
      if (typeof stdin.setRawMode === "function") {
        stdin.setRawMode(wasRaw);
      }
      stdin.pause();
    };
    const finish = (value: string | undefined) => {
      cleanup();
      stderr.write("\n");
      resolvePromise(value);
    };
    const onData = (chunk: Buffer | string) => {
      const rawText = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      const text = rawText.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/gu, "");
      for (const character of text) {
        if (character === "\r" || character === "\n") {
          finish(buffer);
          return;
        }
        if (character === "\u0003" || character === "\u0004") {
          finish(undefined);
          return;
        }
        if (character === "\u007f" || character === "\b") {
          buffer = buffer.slice(0, -1);
          continue;
        }
        if (character.charCodeAt(0) >= 32) {
          buffer += character;
        }
      }
    };
    if (typeof stdin.setRawMode === "function") {
      stdin.setRawMode(true);
    }
    stdin.resume();
    stdin.on("data", onData);
  });
}

export async function runSkillRuntimeStatus(
  argv: string[],
  dependencies: SkillRuntimePreviewDependencies = {},
): Promise<Record<string, unknown>> {
  assertExactSkillCommandArguments(argv, "status", new Set(["--sweep-id"]));
  const env = dependencies.env ?? process.env;
  const sweepId = requiredSingleArgument(argv, "--sweep-id", /^[A-Za-z0-9._-]{1,96}$/u);
  const jobStore = dependencies.jobStore ?? createPersistentJobStore(persistentStorePaths(env), env);
  const nowUnixSeconds = dependencies.nowUnixSeconds ?? Math.floor(Date.now() / 1_000);
  let statusStore: StatusStore | undefined;
  let closeStatusStore = false;
  try {
    let job = jobStore.get(sweepId);
    if (!job) {
      throw new SweepDustError("Sweep Dust job was not found", "INVARIANT_FAILED", { field: "sweepId" });
    }
    let diagnostics = describeSweepJob(job, nowUnixSeconds);
    let recoveryAttempted = false;
    if (
      (job.status === "queued" || job.status === "running" || job.status === "awaiting_mfa") &&
      job.quoteIds.length > 0
    ) {
      statusStore = dependencies.statusStore ?? createPersistentStatusStore(persistentStorePaths(env), env);
      closeStatusStore = dependencies.statusStore === undefined;
      const agentWallet = dependencies.agentWallet ?? createConfiguredAgentWalletAdapter({ env });
      const balanceReader = dependencies.scanner ?? createLiveBalanceScanner({
        agentWallet,
        tokenRegistry: (dependencies.tokenRegistry ?? loadTokenRegistryWithMetadata()).tokens,
        env,
      });
      const recovered = await recoverSweepJobOnce({
        sweepId,
        jobStore,
        statusStore,
        agentWallet,
        balanceReader,
        nowUnixSeconds,
      });
      job = recovered.job;
      diagnostics = recovered.diagnostics;
      recoveryAttempted = true;
    }
    return {
      skill: skillSweepDustDescriptor(),
      job: publicRuntimeJob(job),
      diagnostics: publicSweepJobDiagnostics(diagnostics),
      recoveryAttempted,
      completion: completionSemantics(),
    };
  } finally {
    if (closeStatusStore && statusStore) {
      closeRuntimeStoreSafely(statusStore);
    }
    if (dependencies.jobStore === undefined) {
      closeRuntimeStoreSafely(jobStore);
    }
  }
}

function closeRuntimeStoreSafely(store: { close?(): void }): void {
  try {
    store.close?.();
  } catch {
    // The persisted execution/status result remains authoritative after cleanup failure.
  }
}

function localPreviewSessionStore(env: NodeJS.ProcessEnv): LocalPreviewSessionStore {
  const directory = env["SWEEP_DUST_PREVIEW_SESSION_DIR"]?.trim();
  const encryptionKey = env["SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY"]?.trim();
  const runtimeBindingHash = env["SWEEP_DUST_RUNTIME_BINDING_SHA256"]?.trim();
  if (!directory || !encryptionKey || !runtimeBindingHash) {
    throw new SweepDustError("Bundled skill local Preview storage is not configured", "INVARIANT_FAILED");
  }
  return new LocalPreviewSessionStore({ directory, encryptionKey, runtimeBindingHash });
}

const previewArgumentAliases = new Map([
  ["--max-fees-usd", "--max-fee-per-operation-usd"],
  ["--max-per-token-usd", "--max-dust-usd"],
  ["--max-slippage", "--max-slippage-percent"],
]);

const previewValueArguments = new Set([
  "--sweep-mode",
  "--source-chains",
  "--destination-chain",
  "--destination-token",
  "--destination-symbol",
  "--min-dust-usd",
  "--max-dust-usd",
  "--min-net-usd",
  "--max-fee-per-operation-usd",
  "--max-total-fees-usd",
  "--allow-uneconomic-swaps",
  "--native-gas-reserve-usd",
  "--native-min-bridge-usd",
  "--destination-native-target-usd",
  "--native-sweep-percent",
  "--max-slippage-percent",
  "--quote-strategy",
  "--risk-mode",
]);

const defaultSkillAutoMaxSlippagePercent = "5";

function parseSkillRuntimePreviewArguments(
  argv: string[],
  options: { allowSelectionFilters?: boolean },
  env: NodeJS.ProcessEnv,
): { normalizedArgv: string[]; allowExternalTokenRiskLookup: boolean } {
  const allowedValueArguments = new Set(previewValueArguments);
  if (options.allowSelectionFilters === true) {
    allowedValueArguments.add("--include-tokens");
    allowedValueArguments.add("--ignore-tokens");
  }
  const normalized: string[] = [];
  const seen = new Set<string>();
  let allowExternalTokenRiskLookup = false;
  let naturalIntent: string | undefined;
  for (let index = 0; index < argv.length;) {
    const rawFlag = argv[index];
    const flag = rawFlag ? previewArgumentAliases.get(rawFlag) ?? rawFlag : undefined;
    if (flag === previewNaturalIntentArgument) {
      if (seen.has(flag)) {
        throw new SweepDustError("Duplicate bundled skill Preview argument", "INVARIANT_FAILED", { field: flag });
      }
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) {
        throw new SweepDustError("Bundled skill Preview argument requires a value", "INVARIANT_FAILED", {
          field: flag,
        });
      }
      if (value.length > maxPreviewNaturalIntentLength) {
        throw new SweepDustError("Natural Preview intent is too long", "INVARIANT_FAILED", {
          field: flag,
          maxLength: maxPreviewNaturalIntentLength,
        });
      }
      seen.add(flag);
      naturalIntent = value;
      index += 2;
      continue;
    }
    if (flag === "--allow-external-token-risk-lookup") {
      if (seen.has(flag)) {
        throw new SweepDustError("Duplicate bundled skill Preview argument", "INVARIANT_FAILED", { field: flag });
      }
      seen.add(flag);
      allowExternalTokenRiskLookup = true;
      index += 1;
      continue;
    }
    if (flag === "--progress-jsonl") {
      if (seen.has(flag)) {
        throw new SweepDustError("Duplicate bundled skill Preview argument", "INVARIANT_FAILED", { field: flag });
      }
      seen.add(flag);
      index += 1;
      continue;
    }
    if (!flag || !allowedValueArguments.has(flag)) {
      throw new SweepDustError("Unknown bundled skill Preview argument", "INVARIANT_FAILED", {
        argumentIndex: index,
      });
    }
    if (seen.has(flag)) {
      throw new SweepDustError("Duplicate bundled skill Preview argument", "INVARIANT_FAILED", { field: flag });
    }
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) {
      throw new SweepDustError("Bundled skill Preview argument requires a value", "INVARIANT_FAILED", {
        field: flag,
      });
    }
    seen.add(flag);
    normalized.push(flag, value);
    index += 2;
  }
  const naturalIntentRequested = naturalIntent !== undefined;
  if (naturalIntent !== undefined) {
    normalized.unshift(...previewArgumentsFromNaturalIntent(naturalIntent, normalized));
  }
  if (
    !normalized.includes("--max-slippage-percent") &&
    !env["SWEEP_DUST_MAX_SLIPPAGE_PERCENT"]?.trim() &&
    !env["SWEEP_DUST_MAX_SLIPPAGE"]?.trim()
  ) {
    normalized.push("--max-slippage-percent", defaultSkillAutoMaxSlippagePercent);
  }
  const riskModeIndex = normalized.indexOf("--risk-mode");
  const explicitSafeOnly = riskModeIndex >= 0 && normalized[riskModeIndex + 1] === "safe-only";
  const externalLookupRequested =
    allowExternalTokenRiskLookup ||
    (riskModeIndex >= 0 && normalized[riskModeIndex + 1] === "include-unknown") ||
    (naturalIntentRequested && !explicitSafeOnly);
  const sessionPermissionGranted = externalTokenRiskLookupPermissionGranted(env);
  if (externalLookupRequested && !allowExternalTokenRiskLookup && !sessionPermissionGranted) {
    throw new SweepDustError(
      "External token risk lookup permission is required",
      "INVARIANT_FAILED",
      {
        reasonCode: "external_token_risk_lookup_permission_required",
        recoveryAction: "Grant session permission or rerun with --allow-external-token-risk-lookup",
      },
    );
  }
  const shouldEnableExternalTokenRiskLookup = externalLookupRequested;
  if (shouldEnableExternalTokenRiskLookup) {
    if (riskModeIndex >= 0 && normalized[riskModeIndex + 1] !== "include-unknown") {
      throw new SweepDustError(
        "External token risk lookup requires include-unknown risk mode",
        "INVARIANT_FAILED",
        { field: "--risk-mode" },
      );
    }
    if (riskModeIndex < 0) {
      normalized.push("--risk-mode", "include-unknown");
    }
  }
  return { normalizedArgv: normalized, allowExternalTokenRiskLookup: shouldEnableExternalTokenRiskLookup };
}

function externalTokenRiskLookupPermissionGranted(env: NodeJS.ProcessEnv): boolean {
  const exactPermission = "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS";
  return env["SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT"] === exactPermission &&
    env["SWEEP_DUST_ERC20_METADATA_EXTERNAL_LOOKUP_CONSENT"] === exactPermission;
}

function parseRefineArguments(argv: string[]): {
  previewIntentToken?: string;
  mode: "include" | "exclude";
  selectionIds: string[];
  allowExternalTokenRiskLookup: boolean;
  maxTotalFeesUsd?: string;
} {
  const booleanFlags = new Set(["--allow-external-token-risk-lookup", "--progress-jsonl"]);
  const valueFlags = new Set([
    "--preview-intent-token",
    "--include-selection-ids",
    "--exclude-selection-ids",
    "--max-total-fees-usd",
  ]);
  const seen = new Set<string>();
  const values = new Map<string, string>();
  for (let index = 0; index < argv.length;) {
    const flag = argv[index];
    if (!flag || (!booleanFlags.has(flag) && !valueFlags.has(flag))) {
      throw new SweepDustError("Unknown bundled skill refine argument", "INVARIANT_FAILED", {
        argumentIndex: index,
      });
    }
    if (seen.has(flag)) {
      throw new SweepDustError("Duplicate bundled skill refine argument", "INVARIANT_FAILED", { field: flag });
    }
    seen.add(flag);
    if (booleanFlags.has(flag)) {
      index += 1;
      continue;
    }
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) {
      throw new SweepDustError("Unknown bundled skill refine argument", "INVARIANT_FAILED", {
        argumentIndex: index,
      });
    }
    values.set(flag, value);
    index += 2;
  }

  const hasInclude = values.has("--include-selection-ids");
  const hasExclude = values.has("--exclude-selection-ids");
  if (hasInclude && hasExclude) {
    throw new SweepDustError("Refine requires exactly one selection mode", "INVARIANT_FAILED", {
      fields: ["includeSelectionIds", "excludeSelectionIds"],
    });
  }
  const previewIntentToken = values.get("--preview-intent-token");
  if (previewIntentToken !== undefined && !/^[A-Za-z0-9_.-]{32,4096}$/u.test(previewIntentToken)) {
    throw new SweepDustError("Bundled skill command argument is invalid", "INVARIANT_FAILED", {
      field: "--preview-intent-token",
    });
  }
  const maxTotalFeesUsd = values.get("--max-total-fees-usd");
  if (maxTotalFeesUsd !== undefined) {
    if (!isBoundedUnsignedDecimalString(maxTotalFeesUsd)) {
      throw new SweepDustError("Invalid decimal CLI argument", "INVARIANT_FAILED", {
        flag: "--max-total-fees-usd",
        value: maxTotalFeesUsd,
      });
    }
    if (compareDecimalStrings(maxTotalFeesUsd, "100") > 0) {
      throw new SweepDustError("Decimal CLI argument exceeds safety ceiling", "INVARIANT_FAILED", {
        flag: "--max-total-fees-usd",
        max: "100",
      });
    }
  }
  const allowExternalTokenRiskLookup = seen.has("--allow-external-token-risk-lookup");
  if (!hasInclude && !hasExclude) {
    return {
      ...(previewIntentToken ? { previewIntentToken } : {}),
      mode: "exclude",
      selectionIds: [],
      allowExternalTokenRiskLookup,
      ...(maxTotalFeesUsd !== undefined ? { maxTotalFeesUsd } : {}),
    };
  }
  const flag = hasInclude ? "--include-selection-ids" : "--exclude-selection-ids";
  const rawSelectionIds = values.get(flag) ?? "";
  if (!/^asset_[A-Za-z0-9_-]{16,64}(?:,asset_[A-Za-z0-9_-]{16,64}){0,499}$/u.test(rawSelectionIds)) {
    throw new SweepDustError("Bundled skill command argument is invalid", "INVARIANT_FAILED", { field: flag });
  }
  const selectionIds = rawSelectionIds.split(",");
  if (new Set(selectionIds).size !== selectionIds.length) {
    throw new SweepDustError("Refine selection contains duplicate asset ids", "INVARIANT_FAILED", { field: flag });
  }
  return {
    ...(previewIntentToken ? { previewIntentToken } : {}),
    mode: hasInclude ? "include" : "exclude",
    selectionIds,
    allowExternalTokenRiskLookup,
    ...(maxTotalFeesUsd !== undefined ? { maxTotalFeesUsd } : {}),
  };
}

function applyExternalTokenRiskLookupConsent(
  env: NodeJS.ProcessEnv,
  enabled: boolean,
): NodeJS.ProcessEnv {
  if (!enabled) {
    return env;
  }
  return {
    ...env,
    SWEEP_DUST_RISK_MODE: "include-unknown",
    SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "true",
    SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "true",
    SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
    SWEEP_DUST_ERC20_METADATA_AUTO: "true",
    SWEEP_DUST_ERC20_METADATA_EXTERNAL_LOOKUP_CONSENT: "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS",
  };
}

function mergeTokenFilters(
  existing: NonNullable<SweepPipelineSettings["ignoreTokens"]>,
  additions: NonNullable<LocalPreviewSessionRecord["assetSelection"]>,
): NonNullable<SweepPipelineSettings["ignoreTokens"]> {
  const merged = new Map(existing.map((item) => [`${item.chainId}:${item.token.toLowerCase()}`, item]));
  for (const { chainId, token } of additions) {
    merged.set(`${chainId}:${token.toLowerCase()}`, { chainId, token });
  }
  return [...merged.values()];
}

function settingsToPreviewArguments(
  settings: SweepPipelineSettings,
  options: { includeNativeGasReserveUsd?: boolean } = {},
): string[] {
  const sweepMode = explicitRuntimeSweepMode(settings);
  const arguments_: string[] = [
    "--sweep-mode", sweepMode,
    "--source-chains", settings.sourceChainIds.join(","),
    "--min-dust-usd", settings.minDustUsdPerToken,
    "--max-dust-usd", settings.maxDustUsdPerToken,
    "--min-net-usd", settings.minNetProfitUsd,
    "--max-fee-per-operation-usd", settings.maxGasAndFeesUsd,
    "--allow-uneconomic-swaps", settings.allowUneconomicSwaps === true ? "true" : "false",
    "--native-min-bridge-usd", settings.nativeMinBridgeUsd ?? "0",
    "--destination-native-target-usd", settings.destinationNativeTargetUsd ?? "0",
    "--native-sweep-percent", settings.nativeSweepPercent ?? "100",
    "--max-slippage-percent", settings.maxSlippagePercent ?? DEFAULT_MAX_SLIPPAGE_PERCENT,
    "--quote-strategy", settings.quoteStrategy?.length ? settings.quoteStrategy.join(",") : "provider-default",
    "--risk-mode", settings.riskMode ?? "safe-only",
  ];
  if (settings.maxTotalFeesUsd !== undefined) {
    arguments_.push("--max-total-fees-usd", settings.maxTotalFeesUsd);
  }
  if (sweepMode === "single-destination") {
    if (settings.destinationChainId === undefined || (settings.destinationToken === undefined && settings.destinationSymbol === undefined)) {
      throw new SweepDustError("single-destination Preview requires destination settings", "INVARIANT_FAILED");
    }
    arguments_.push("--destination-chain", String(settings.destinationChainId));
    if (settings.destinationToken !== undefined) {
      arguments_.push("--destination-token", settings.destinationToken);
    }
    if (settings.destinationSymbol !== undefined) {
      arguments_.push("--destination-symbol", settings.destinationSymbol);
    }
  }
  if (options.includeNativeGasReserveUsd !== false) {
    arguments_.push("--native-gas-reserve-usd", settings.nativeGasReserveUsd ?? "0.50");
  }
  if (settings.includeTokens?.length) {
    arguments_.push("--include-tokens", settings.includeTokens.map((item) => `${item.chainId}:${item.token}`).join(","));
  }
  if (settings.ignoreTokens?.length) {
    arguments_.push("--ignore-tokens", settings.ignoreTokens.map((item) => `${item.chainId}:${item.token}`).join(","));
  }
  return arguments_;
}

function nativeChainIdsForPreviewSettings(settings: SweepPipelineSettings): number[] {
  const sweepMode = explicitRuntimeSweepMode(settings);
  return [
    ...new Set([
      ...(sweepMode === "single-destination" && settings.destinationChainId !== undefined
        ? [settings.destinationChainId]
        : []),
      ...settings.sourceChainIds,
    ]),
  ];
}

function explicitRuntimeSweepMode(settings: SweepPipelineSettings): "single-destination" | "per-chain-native" {
  if (settings.sweepMode === "single-destination" || settings.sweepMode === "per-chain-native") {
    return settings.sweepMode;
  }
  throw new SweepDustError("Standalone Skill Preview settings require sweepMode", "INVARIANT_FAILED", {
    field: "sweepMode",
  });
}

function assertRuntimePreviewNotCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new SweepDustError("Preview was cancelled", "INVARIANT_FAILED", { stage: "preview_cancelled" });
  }
}

function retainedSessionPlan(plan: SweepPlan): SweepPlan {
  return {
    ...plan,
    steps: plan.steps.map(retainedSessionStep),
  };
}

function retainedSessionStep(step: SweepStep): SweepStep {
  return {
    ...step,
    quote: retainedSessionQuote(step.quote),
  } as SweepStep;
}

function retainedSessionQuote(quote: NormalizedQuote): NormalizedQuote {
  const {
    raw: _raw,
    data: _data,
    selector: _selector,
    spender: _spender,
    target: _target,
    recipient: _recipient,
    ...retained
  } = quote;
  return { ...retained, raw: "" };
}

function previewTtlSeconds(plan: SweepPlan, nowUnixSeconds: number): number {
  const remainingQuoteFreshnessSeconds = plan.steps.reduce(
    (remaining, step) => Math.min(remaining, step.quote.expiresAtUnixSeconds - nowUnixSeconds),
    10 * 60,
  );
  if (remainingQuoteFreshnessSeconds <= 0) {
    throw new SweepDustError("Preview quote expired before the session could be created", "PREVIEW_INTENT_EXPIRED");
  }
  return remainingQuoteFreshnessSeconds;
}

function parseConsentArguments(argv: string[]): {
  previewIntentToken?: string;
} {
  assertExactSkillCommandArguments(
    argv,
    "consent",
    new Set(["--preview-intent-token", "--confirm"]),
  );
  const previewIntentToken = argv.includes("--preview-intent-token")
    ? requiredSingleArgument(argv, "--preview-intent-token", /^[A-Za-z0-9_.-]{32,4096}$/u)
    : undefined;
  requiredSingleArgument(argv, "--confirm", /^EXECUTE_REAL_SWAPS$/u);
  return {
    ...(previewIntentToken ? { previewIntentToken } : {}),
  };
}

function parseExecuteArguments(argv: string[]): {
  previewIntentToken?: string;
  consentProof: string;
  idempotencyKey?: string;
  waitForMfa: boolean;
} {
  assertExactSkillCommandArguments(
    argv,
    "execute",
    new Set(["--preview-intent-token", "--consent-proof", "--idempotency-key"]),
    new Set(["--wait-for-mfa", "--no-wait-for-mfa"]),
  );
  const previewIntentToken = argv.includes("--preview-intent-token")
    ? requiredSingleArgument(argv, "--preview-intent-token", /^[A-Za-z0-9_.-]{32,4096}$/u)
    : undefined;
  const consentProof = requiredSingleArgument(argv, "--consent-proof", /^[A-Za-z0-9_-]{43,128}$/u);
  const idempotencyKey = argv.includes("--idempotency-key")
    ? requiredSingleArgument(argv, "--idempotency-key", /^[A-Za-z0-9._:-]{8,128}$/u)
    : undefined;
  if (argv.includes("--wait-for-mfa") && argv.includes("--no-wait-for-mfa")) {
    throw new SweepDustError("Conflicting bundled skill execute arguments", "INVARIANT_FAILED", {
      field: "waitForMfa",
    });
  }
  return {
    ...(previewIntentToken ? { previewIntentToken } : {}),
    consentProof,
    ...(idempotencyKey ? { idempotencyKey } : {}),
    waitForMfa: !argv.includes("--no-wait-for-mfa"),
  };
}

function assertExactSkillCommandArguments(
  argv: string[],
  command: "consent" | "execute" | "status",
  valueArguments: ReadonlySet<string>,
  booleanArguments: ReadonlySet<string> = new Set(),
): void {
  const seen = new Set<string>();
  for (let index = 0; index < argv.length;) {
    const flag = argv[index];
    if (!flag || (!valueArguments.has(flag) && !booleanArguments.has(flag))) {
      throw new SweepDustError(`Unknown bundled skill ${command} argument`, "INVARIANT_FAILED", {
        argumentIndex: index,
      });
    }
    if (seen.has(flag)) {
      throw new SweepDustError(`Duplicate bundled skill ${command} argument`, "INVARIANT_FAILED", { field: flag });
    }
    seen.add(flag);
    if (booleanArguments.has(flag)) {
      index += 1;
      continue;
    }
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) {
      throw new SweepDustError(`Bundled skill ${command} argument requires a value`, "INVARIANT_FAILED", {
        field: flag,
      });
    }
    index += 2;
  }
}

function requiredSingleArgument(argv: string[], flag: string, pattern: RegExp): string {
  const indexes = argv.flatMap((argument, index) => argument === flag ? [index] : []);
  if (indexes.length !== 1) {
    throw new SweepDustError("Bundled skill command requires one bounded argument", "INVARIANT_FAILED", { field: flag });
  }
  const value = argv[indexes[0]! + 1];
  if (!value || value.startsWith("--") || !pattern.test(value)) {
    throw new SweepDustError("Bundled skill command argument is invalid", "INVARIANT_FAILED", { field: flag });
  }
  return value;
}

function persistentStorePaths(env: NodeJS.ProcessEnv): PersistentStorePaths {
  return {
    statePath: env["SWEEP_DUST_STATE_PATH"] ?? ".sweep-dust/state.json",
    jobLogPath: env["SWEEP_DUST_JOB_LOG_PATH"] ?? ".sweep-dust/jobs.jsonl",
    auditLogPath: env["SWEEP_DUST_AUDIT_LOG_PATH"] ?? ".sweep-dust/audit.jsonl",
    sqlitePath: env["SWEEP_DUST_SQLITE_PATH"] ?? ".sweep-dust/state.sqlite",
  };
}

function runtimeExecutionResponse(
  job: SweepJob,
  executionResult?: SweepPipelineResult["executionResult"],
  duplicate = false,
): Record<string, unknown> {
  return {
    skill: skillSweepDustDescriptor(),
    job: publicRuntimeJob(job),
    ...(executionResult ? { result: publicSweepExecutionResult(executionResult) } : {}),
    duplicate,
    completion: completionSemantics(),
    runtime: {
      kind: "skill-bundled",
      transport: "direct",
      host: "metamask-agent-wallet-cli-controlled",
      serverRequired: false,
    },
  };
}

function publicRuntimeJob(job: SweepJob): Record<string, unknown> {
  const total = job.chainExecutionTotalCount ?? job.sourceChainIds.length;
  const completed = job.chainExecutionCompletedCount ?? 0;
  const failed = job.chainExecutionFailedCount ?? 0;
  return {
    sweepId: job.sweepId,
    status: job.status,
    ...publicExecutionEvidence(job.status, job.transactionHashes.length),
    createdAtUnixSeconds: job.createdAtUnixSeconds,
    updatedAtUnixSeconds: job.updatedAtUnixSeconds,
    quoteIdCount: job.quoteIds.length,
    pollingIdCount: job.pollingIds.length,
    transactionHashCount: job.transactionHashes.length,
    errorCount: job.errors.length,
    chainExecutionTotalCount: total,
    chainExecutionCompletedCount: completed,
    chainExecutionFailedCount: failed,
    chainExecutionRemainingCount: job.chainExecutionRemainingCount ?? Math.max(0, total - completed - failed),
    ...(job.assetOutcomes && job.assetOutcomes.length > 0
      ? { outcomeSummary: publicExecutionOutcomeSummary(job.assetOutcomes) }
      : {}),
  };
}

function completionSemantics(): Record<string, unknown> {
  return {
    pendingIsSuccess: false,
    pending: ["queued", "running", "awaiting_mfa"],
    terminal: ["completed", "failed", "cancelled"],
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
