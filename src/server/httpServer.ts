import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { TextDecoder } from "node:util";

import { createConfiguredAgentWalletAdapter } from "../agentWallet/agentWalletFactory.js";
import type { CommandRunner } from "../agentWallet/commandRunner.js";
import {
  agentWalletExecutionAuthority,
  persistedAgentWalletExecutionAuthorityProvenance,
} from "../agentWallet/executionAuthority.js";
import type {
  AgentWalletHost,
  AgentWalletReadOnlyOptions,
  AgentWalletStatusGateway,
} from "../agentWallet/gateway.js";
import { parseAgentWalletQuoteStrategy } from "../agentWallet/quoteStrategy.js";
import {
  runWithAbortableTimeout,
  type AbortableTimeoutRunner,
} from "../domain/abort.js";
import { sweepDustByokExecutionReadiness } from "../agentWallet/readiness.js";
import { runDoctorReport } from "../cli/doctor.js";
import {
  assertSupportedChainId,
  assertSupportedChainIds,
  parseSupportedChainId,
  parseSupportedSourceChainSelection,
  SUPPORTED_CHAIN_IDS,
} from "../config/supportedChains.js";
import { normalizeTokenFilters } from "../config/tokenFilters.js";
import { previewQuoteBudgetMsFromEnv } from "../config/previewQuoteBudget.js";
import { DEFAULT_MAX_SLIPPAGE_PERCENT } from "../config/slippage.js";
import {
  createTokenRegistryMetadata,
  loadTokenRegistryWithMetadata,
  signedTokenRegistryRequiredForExecute,
  tokenRegistryGovernanceFindings,
  tokenRegistryRiskSummary,
  type LoadedTokenRegistry,
  type TokenRegistryMetadata,
} from "../config/tokenRegistry.js";
import { SweepDustError } from "../domain/errors.js";
import { MAX_DECIMAL_STRING_LENGTH, isBoundedUnsignedDecimalString } from "../domain/decimal.js";
import type { AuditEvent, HexAddress, TokenFilter, TokenMetadata } from "../domain/types.js";
import { SUPPORTED_CHAINS } from "../config/chains.js";
import { compareDecimalStrings } from "../planner/profitability.js";
import type { PostExecutionTokenBalanceReader } from "../executor/postExecutionBalanceVerifier.js";
import {
  maxPreviewNaturalIntentLength,
  previewArgumentsFromNaturalIntent,
} from "../intent/naturalPreviewIntent.js";
import {
  describeSweepJob,
  publicSweepJobDiagnostics,
  type PublicSweepJobDiagnostics,
  type SweepJobDiagnostics,
} from "../jobs/jobDiagnostics.js";
import { publicExecutionFailureCategoryFromErrors } from "../jobs/publicExecutionFailureCategory.js";
import { cancelStaleSweepJob } from "../jobs/sweepJobCancellation.js";
import {
  submitSweepJobRecovery,
  type RecoveryAgentWallet,
  type SubmitSweepJobRecoveryInput,
  type SweepJobRecoveryResult,
} from "../jobs/sweepJobRecovery.js";
import {
  isSweepJobTaskActive,
  submitSweepJob,
  type SweepJobRunnerInput,
} from "../jobs/sweepJobRunner.js";
import {
  isSweepJobSubmissionStateUnknownError,
  markSweepJobFailedOrUncertain,
  type SweepJob,
  type SweepJobStore,
} from "../jobs/sweepJobStore.js";
import {
  acquireSweepJobExecutionLease,
  isSweepJobExecutionLeaseLostError,
  sweepJobExecutionLeaseLossCount,
  type SweepJobExecutionLease,
} from "../jobs/sweepJobExecutionLease.js";
import {
  createLiveBalanceScanner,
  ReadOnlyMetadataTtlCache,
} from "../scanner/scanner.js";
import {
  createPreviewIntent,
  executionPlanBindingHash,
  previewHash as createSweepPreviewHash,
  previewSettingsHash,
  previewIntentTokenHash,
  verifyPreviewIntent,
  type PreviewIntent,
  type VerifyPreviewIntentInput,
  type CreatePreviewIntentInput,
} from "../security/previewIntent.js";
import { createPublicPreviewIntentToken } from "../security/publicPreviewIntentToken.js";

type QuoteProviderStatus = {
  provider: "metamask-agent-wallet";
  enabled: true;
  configured: true;
  executionMode: "quote-only";
  description: string;
};

function quoteProviderStatuses(): QuoteProviderStatus[] {
  return [{
    provider: "metamask-agent-wallet",
    enabled: true,
    configured: true,
    executionMode: "quote-only",
    description: "MetaMask Agent Wallet is available for read-only quotes; execution authority is not verified.",
  }];
}
import { localApiTokenFromEnv } from "../security/localApiToken.js";
import { publicTokenFingerprint } from "../security/publicIdentifier.js";
import { containsUnsafeLogText } from "../security/redaction.js";
import {
  publicAgentWalletReadiness,
  publicExecutionEvidence,
  publicExecutionOutcomeSummary,
  publicSweepExecutionPreview,
  publicSweepExecutionResult,
  publicSweepPipelineResult,
  type PublicSweepExecutionOutcomeSummary,
} from "../output/executionPresenter.js";
import {
  assertSkillSweepDustConsentMatchesBinding,
  buildSkillInventoryParitySummary,
  buildSkillSweepDustExecuteSubmission,
  buildSkillSweepDustPreviewResult,
  readSkillSweepDustConsent,
  skillSweepDustCleanupCostUsd,
} from "../skills/sweepDustSkill.js";
import {
  internalExecutionPlanForResult,
  runSweepPipeline,
  type SweepPipelineInput,
  type SweepPipelineResult,
  type SweepPipelineMode,
    type SweepPreviewProgress,
type SweepPipelineSettings,
} from "../service/sweepPipeline.js";
import { deriveAutomaticSweepBounds } from "../service/automaticSweepBounds.js";
import {
  assertStorageHardeningForExecution,
  assertSqliteStorageForExecution,
  createPersistentJobStore,
  createPersistentStatusStore,
  persistentStorageKind,
  readPersistentAuditEvents,
  storageHardeningBlockersForExecution,
  type PersistentStorePaths,
} from "../storage/persistentStores.js";
import {
  inspectStorageCapacity,
  type StorageCapacityReport,
} from "../storage/storageCapacity.js";
import {
  inspectSqliteIntegrity,
  inspectVerifiedSqliteBackupReceipt,
} from "../storage/sqliteStores.js";
import {
  auditEventStorageByteLength,
  InMemoryStatusStore,
  maxAuditBytesPerSweep,
  maxAuditEventsPerSweep,
  type StatusStore,
} from "../status/statusStore.js";
import { localStateOptionsFromEnv } from "../storage/localState.js";
import { apiContract } from "./apiContract.js";
import { SWEEP_HTTP_USD_SAFETY_CEILINGS } from "./sweepHttpLimits.js";
import { PreviewTokenSelectionStore, type PreviewTokenSelection } from "./previewTokenSelection.js";
import { createLocalRateLimiter, type LocalRateLimiter } from "./rateLimiter.js";
import { faviconSvg, frontendCss, frontendHtml, frontendJs } from "./webAssets.js";

export { localApiTokenFromEnv } from "../security/localApiToken.js";

export interface ParsedSweepHttpRequest {
  mode: SweepPipelineMode;
  includeRaw: boolean;
  externalTokenEvidenceConsent: boolean;
  waitForMfa: boolean;
  allowDemoAccount: boolean;
  executionConsent: boolean;
  idempotencyKey?: string;
  previewIntentToken?: string;
  previewIntentHash?: string;
  previewTokenSelectionContextId?: string;
  selectedPreviewTokenIds?: string[];
  expectedPreviewHash?: string;
  tokenRegistryHash?: string;
  sweepId?: string;
  autoNativeGasReserveUsd?: boolean;
  automaticSweepBounds?: {
    selectedPreviewValueUsd: Record<string, unknown>;
    nativeGasReserveUsd: Record<string, unknown>;
  };
  settings: SweepPipelineSettings;
}

export interface JsonResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}

type SweepPreflightCheckStatus = "pass" | "warn" | "block";

interface SweepPreflightCheck {
  id: "agent-wallet" | "execution-authority" | "storage" | "token-registry" | "quote-providers" | "preview-intent" | "active-job";
  status: SweepPreflightCheckStatus;
  message: string;
  blockers?: string[];
  previewHash?: string;
  tokenRegistryHash?: string;
  expiresAtUnixSeconds?: number;
  activeSweepId?: string;
  recoveryAction?: SweepJobDiagnostics["recoveryAction"];
  recoveryHint?: string;
}

interface SweepPreflightResponse {
  ready: boolean;
  generatedAtUnixSeconds: number;
  durationMs: number;
  tokenRegistryHash: string;
  activeJobDiagnostics?: PublicSweepJobDiagnostics;
  quoteProviders: QuoteProviderStatus[];
  checks: SweepPreflightCheck[];
  blockers: string[];
  warnings: string[];
}

export interface HttpRequestContext {
  method: string;
  path: string;
  body: unknown;
  headers?: Record<string, string | undefined>;
  tokenRegistry: TokenMetadata[];
  tokenRegistryMetadata?: TokenRegistryMetadata;
  reloadTokenRegistry?: () => LoadedTokenRegistry;
  jobStore?: SweepJobStore;
  statusStore?: StatusStore;
  submitSweepJob?: (input: SweepJobRunnerInput) => SweepJob;
  recoverSweepJob?: (input: SubmitSweepJobRecoveryInput) => SweepJobRecoveryResult;
  recoveryAgentWallet?: RecoveryAgentWallet;
  recoveryBalanceReader?: PostExecutionTokenBalanceReader;
  runSweepPipeline?: (
    parsed: ParsedSweepHttpRequest,
    tokenRegistry: TokenMetadata[],
    jobStore?: SweepJobStore,
    onPreviewProgress?: (event: SweepPreviewProgress) => void,
    abortSignal?: AbortSignal,
    executionLease?: SweepJobExecutionLease,
  ) => Promise<SweepPipelineResult>;
  createPreviewIntent?: (input: CreatePreviewIntentInput) => PreviewIntent;
  verifyPreviewIntent?: (input: VerifyPreviewIntentInput) => PreviewIntent;
  previewIntentSecret?: string;
  previewIntentServerInstanceId?: string;
  apiToken?: string;
  uiBootstrapToken?: string;
  agentWallet?: AgentWalletStatusGateway;
  doctorCommandRunner?: CommandRunner;
  previewJobTimeoutMs?: number;
  previewJobSetTimeout?: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  previewJobClearTimeout?: (timer: ReturnType<typeof setTimeout>) => void;
  nowUnixSeconds?: number;
  env?: NodeJS.ProcessEnv;
  storageCapacityReport?: StorageCapacityReport;
  operationalMetrics?: SafeOperationalMetrics;
  runtimeState?: HttpRuntimeState;
  nowMilliseconds?: () => number;
  timeoutRunner?: AbortableTimeoutRunner;
}

export interface SafeOperationalMetrics {
  backupVerificationStatus: "pass" | "stale" | "missing" | "unavailable";
  backupAgeSeconds: number | null;
  storageIntegrityStatus: "pass" | "fail" | "unavailable";
  auditPressure: "low" | "medium" | "high" | "unavailable";
  queueDepth: number;
  leaseLossCount: number | null;
  unknownSubmissionCount: number | null;
}

interface PreviewJobRecord {
  id: string;
  status: "running" | "completed" | "failed" | "cancelled";
  progress: SweepPreviewProgress;
  response?: Record<string, unknown>;
  failure?: Record<string, unknown>;
  abortController: AbortController;
  deadlineTimer?: ReturnType<typeof setTimeout>;
  completion?: Promise<void>;
  createdAtUnixSeconds: number;
  terminalAtUnixSeconds?: number;
  expiresAtUnixSeconds?: number;
}
interface RetainedPreviewRecord {
  previewIntent: PreviewIntent;
  publicPreviewIntentToken?: string;
  plan: SweepPipelineResult["plan"];
  preview: SweepPipelineResult["preview"];
  settings: SweepPipelineSettings;
  tokenRegistryHash: string;
  expiresAtUnixSeconds: number;
}

export interface HttpRuntimeState {
  readonly metadataCache: ReadOnlyMetadataTtlCache;
  readonly previewJobs: Map<string, PreviewJobRecord>;
  activeSynchronousPreviewOperations: number;
  readonly synchronousPreviewAbortControllers: Set<AbortController>;
  readonly synchronousPreviewCompletions: Set<Promise<void>>;
  readonly backgroundSweepJobCompletions: Set<Promise<void>>;
  readonly retainedPreviews: Map<string, RetainedPreviewRecord>;
  readonly previewTokenSelections: PreviewTokenSelectionStore;
  readonly protectedRouteRateLimiter: LocalRateLimiter;
  readonly previewIntentSecret: string;
  readonly previewIntentServerInstanceId: string;
  uiBootstrapTokenDigest: Buffer | undefined;
  readonly uiBootstrapExpiresAtUnixSeconds: number;
  uiBootstrapConsumed: boolean;
  uiSessionTokenDigest?: Buffer;
  uiSessionAbsoluteExpiresAtUnixSeconds?: number;
  uiSessionIdleExpiresAtUnixSeconds?: number;
  uiSessionRotateAtUnixSeconds?: number;
}

const maxPreviewJobs = 50;
const maxActivePreviewJobs = 2;
const failedPreviewJobRetentionSeconds = 10 * 60;
const maxPublicJobHistory = 100;
const defaultPreviewJobTimeoutMs = 300_000;
const defaultSettings = {
  sourceChainIds: SUPPORTED_CHAIN_IDS,
  minDustUsdPerToken: "0",
  maxDustUsdPerToken: "100",
  minNetProfitUsd: "0",
  maxTotalSweepUsd: "10000",
  maxGasAndFeesUsd: "1",
  allowUneconomicSwaps: true,
  nativeGasReserveUsd: "0.50",
  nativeMinBridgeUsd: "0",
  destinationNativeTargetUsd: "0",
  nativeSweepPercent: "100",
  slippagePercent: "0.5",
  maxSlippagePercent: DEFAULT_MAX_SLIPPAGE_PERCENT,
  quoteStrategy: [],
} satisfies Omit<SweepPipelineSettings, "sweepMode" | "destinationChainId" | "destinationSymbol">;
const requiredSweepSettingFields = [] as const;
const sweepHttpSettingFields = [
  "sweepMode",
  "sourceChainIds",
  "nativeGasFundingChainIds",
  "destinationChainId",
  "destinationToken",
  "destinationSymbol",
  "minDustUsdPerToken",
  "maxDustUsdPerToken",
  "minNetProfitUsd",
  "maxTotalSweepUsd",
  "maxGasAndFeesUsd",
  "maxFeePerOperationUsd",
  "allowUneconomicSwaps",
  "nativeGasReserveUsd",
  "nativeMinBridgeUsd",
  "destinationNativeTargetUsd",
  "nativeSweepPercent",
  "slippagePercent",
  "maxSlippagePercent",
  "quoteStrategy",
  "riskMode",
  "includeTokens",
  "ignoreTokens",
] as const;
export type SweepHttpRequestSurface = "preview" | "preflight" | "skill-execute" | "job-execute" | "execute";
const sweepHttpRequestFieldsBySurface: Record<SweepHttpRequestSurface, ReadonlySet<string>> = {
  preview: new Set([
    ...sweepHttpSettingFields,
    "intent",
    "externalTokenEvidenceConsent",
    "autoNativeGasReserveUsd",
    "includeRaw",
    "previewTokenSelectionContextId",
    "selectedPreviewTokenIds",
  ]),
  preflight: new Set([...sweepHttpSettingFields, "previewIntentToken"]),
  "skill-execute": new Set([
    ...sweepHttpSettingFields,
    "includeRaw",
    "waitForMfa",
    "consent",
    "idempotencyKey",
    "previewIntentToken",
  ]),
  "job-execute": new Set([
    ...sweepHttpSettingFields,
    "includeRaw",
    "waitForMfa",
    "consent",
    "idempotencyKey",
    "previewIntentToken",
  ]),
  execute: new Set([
    ...sweepHttpSettingFields,
    "includeRaw",
    "waitForMfa",
    "consent",
    "previewIntentToken",
  ]),
};

export function sweepHttpRequestFieldNames(surface: SweepHttpRequestSurface): string[] {
  return [...sweepHttpRequestFieldsBySurface[surface]].sort();
}
const httpUsdSafetyCeilings = SWEEP_HTTP_USD_SAFETY_CEILINGS;
const maxJsonBodyBytes = 65_536;
const localHttpServerLimits = {
  headersTimeoutMs: 10_000,
  requestTimeoutMs: 30_000,
  keepAliveTimeoutMs: 5_000,
  maxHeadersCount: 64,
  maxConnections: 64,
  maxRequestsPerSocket: 100,
} as const;
const defaultAgentWalletStatusTimeoutMs = 15_000;
const defaultProtectedRouteRateLimitPerMinute = 120;
const maxPublicAuditMetadataStringLength = 512;
const maxPublicAuditMetadataArrayItems = 20;
const maxPublicAuditMetadataObjectEntries = 50;
const maxPublicAuditMetadataDepth = 4;
const maxPublicErrorDetailValues = 200;
const processPreviewIntentSecret = randomBytes(32).toString("base64url");
export const processPreviewIntentServerInstanceId = randomUUID();
const processApiToken = randomBytes(32).toString("base64url");
const uiBootstrapTtlSeconds = 5 * 60;
const uiSessionAbsoluteTtlSeconds = 8 * 60 * 60;
const uiSessionIdleTtlSeconds = 15 * 60;
const uiSessionRotationIntervalSeconds = 5 * 60;

export function createUiBootstrapToken(): string {
  return randomBytes(32).toString("base64url");
}

export function createHttpRuntimeState(
  env: NodeJS.ProcessEnv = process.env,
  options: { uiBootstrapToken?: string; nowUnixSeconds?: number } = {},
): HttpRuntimeState {
  const nowUnixSeconds = options.nowUnixSeconds ?? Math.floor(Date.now() / 1_000);
  const uiBootstrapToken = options.uiBootstrapToken ?? createUiBootstrapToken();
  assertUiBootstrapTokenShape(uiBootstrapToken);
  return {
    metadataCache: new ReadOnlyMetadataTtlCache(),
    previewJobs: new Map<string, PreviewJobRecord>(),
    activeSynchronousPreviewOperations: 0,
    synchronousPreviewAbortControllers: new Set<AbortController>(),
    synchronousPreviewCompletions: new Set<Promise<void>>(),
    backgroundSweepJobCompletions: new Set<Promise<void>>(),
    retainedPreviews: new Map<string, RetainedPreviewRecord>(),
    previewTokenSelections: new PreviewTokenSelectionStore(),
    protectedRouteRateLimiter: createLocalRateLimiter({
      limitPerMinute: positiveIntegerEnv(
        env["SWEEP_DUST_PROTECTED_RATE_LIMIT_PER_MINUTE"],
        defaultProtectedRouteRateLimitPerMinute,
      ),
    }),
    previewIntentSecret: env["SWEEP_DUST_PREVIEW_INTENT_SECRET"] ?? randomBytes(32).toString("base64url"),
    previewIntentServerInstanceId: randomUUID(),
    uiBootstrapTokenDigest: tokenDigest(uiBootstrapToken),
    uiBootstrapExpiresAtUnixSeconds: nowUnixSeconds + uiBootstrapTtlSeconds,
    uiBootstrapConsumed: false,
  };
}

const defaultHttpRuntimeState: HttpRuntimeState = {
  ...createHttpRuntimeState(process.env),
  previewIntentSecret: processPreviewIntentSecret,
  previewIntentServerInstanceId: processPreviewIntentServerInstanceId,
};

function runtimeState(context: Pick<HttpRequestContext, "runtimeState">): HttpRuntimeState {
  return context.runtimeState ?? defaultHttpRuntimeState;
}

function bodyWithRetainedPreviewSettingsForExecute(
  body: unknown,
  context: HttpRequestContext,
): unknown {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return body;
  }
  const record = body as Record<string, unknown>;
  if (record["sourceChainIds"] !== undefined || typeof record["previewIntentToken"] !== "string") {
    return body;
  }
  const retained = retainedPreviewByClientToken(runtimeState(context), record["previewIntentToken"]);
  if (!retained) {
    throw new SweepDustError(
      "The reviewed Preview is no longer available on this server. Run a fresh Preview before execution.",
      "PREVIEW_INTENT_INVALID",
      { check: "retainedPreview" },
    );
  }
  return {
    ...httpRequestSettingsFromRetainedPreview(retained.settings),
    ...record,
  };
}

function httpRequestSettingsFromRetainedPreview(settings: SweepPipelineSettings): Record<string, unknown> {
  const sweepMode = explicitHttpSettingsSweepMode(settings);
  return {
    sweepMode,
    sourceChainIds: settings.sourceChainIds,
    ...(settings.nativeGasFundingChainIds ? { nativeGasFundingChainIds: settings.nativeGasFundingChainIds } : {}),
    ...(sweepMode === "single-destination"
      ? {
          destinationChainId: settings.destinationChainId,
          destinationToken: "native",
          destinationSymbol: settings.destinationSymbol,
        }
      : {}),
    minDustUsdPerToken: settings.minDustUsdPerToken,
    maxDustUsdPerToken: settings.maxDustUsdPerToken,
    minNetProfitUsd: settings.minNetProfitUsd,
    maxFeePerOperationUsd: settings.maxGasAndFeesUsd,
    allowUneconomicSwaps: settings.allowUneconomicSwaps === true,
    nativeGasReserveUsd: settings.nativeGasReserveUsd ?? "0.50",
    nativeMinBridgeUsd: settings.nativeMinBridgeUsd ?? "0",
    destinationNativeTargetUsd: settings.destinationNativeTargetUsd ?? "0",
    nativeSweepPercent: settings.nativeSweepPercent ?? "100",
    slippagePercent: settings.slippagePercent,
    maxSlippagePercent: settings.maxSlippagePercent,
    quoteStrategy: settings.quoteStrategy && settings.quoteStrategy.length > 0
      ? settings.quoteStrategy.join(",")
      : "provider-default",
    ...(settings.riskMode ? { riskMode: settings.riskMode } : {}),
  };
}

function assertHttpSettingsMatchRetainedPreview(
  requested: SweepPipelineSettings,
  retained: SweepPipelineSettings,
): void {
  if (previewSettingsHash(requested) !== previewSettingsHash(retained)) {
    throw new SweepDustError(
      "Execute settings do not match the retained reviewed Preview. Run a fresh Preview.",
      "PREVIEW_INTENT_INVALID",
      { check: "retainedPreviewSettings" },
    );
  }
}

export function parseSweepHttpRequest(
  surface: SweepHttpRequestSurface,
  body: unknown,
): ParsedSweepHttpRequest {
  const record = assertRecord(body);
  if (record["intent"] !== undefined && surface !== "preview") {
    throw new SweepDustError("Natural sweep intent is only valid when creating a fresh Preview.", "INVARIANT_FAILED", {
      field: "intent",
    });
  }
  assertKnownSweepHttpRequestFields(record, surface);
  const settingsRecord = surface === "preview" ? recordWithNaturalPreviewIntent(record) : record;
  const action = surface === "preview" || surface === "preflight" ? "preview" : "execute";
  const externalTokenEvidenceConsent = surface === "preview"
    ? booleanField(record, "externalTokenEvidenceConsent", false)
    : false;
  const executionConsent = record.consent === "EXECUTE_REAL_SWAPS";
  const idempotencyKey = optionalIdempotencyKeyField(record);
  const previewIntentToken = optionalPreviewIntentTokenField(record);
  const previewTokenSelection = optionalPreviewTokenSelectionFields(settingsRecord);
  const autoNativeGasReserveUsd = surface === "preview"
    ? previewAutoNativeGasReserveUsd(settingsRecord)
    : false;

  if (action === "execute" && !executionConsent) {
    throw new SweepDustError(
      "HTTP execute requires consent: EXECUTE_REAL_SWAPS",
      "INVARIANT_FAILED",
      { field: "consent" },
    );
  }

  if (action === "execute" && previewTokenSelection) {
    throw new SweepDustError("Preview token selection is only valid when creating a fresh Preview.", "INVARIANT_FAILED", {
      field: "previewTokenSelectionContextId",
    });
  }

  const includeTokens = optionalTokenFiltersField(settingsRecord, "includeTokens");
  if (previewTokenSelection && "includeTokens" in includeTokens) {
    throw new SweepDustError("Use either selected Preview tokens or includeTokens, not both.", "INVARIANT_FAILED", {
      field: "includeTokens",
    });
  }

  const sweepMode = sweepModeField(settingsRecord);
  for (const field of requiredSweepSettingFields) {
    requiredSweepSettingField(settingsRecord, field);
  }

  const sourceChainIds = requiredChainIdsField(settingsRecord, "sourceChainIds");
  const nativeGasFundingChainIds = chainIdsField(settingsRecord, "nativeGasFundingChainIds", []);
  const destination = destinationFieldsForSweepMode(settingsRecord, sweepMode);
  assertSupportedChainIds(sourceChainIds, "sourceChainIds");
  assertSupportedChainIds(nativeGasFundingChainIds, "nativeGasFundingChainIds");
  if (destination) {
    assertSupportedChainId(destination.destinationChainId, "destinationChainId");
  }
  const requestedMaxSlippagePercent = percentField(
    settingsRecord,
    "maxSlippagePercent",
    defaultSettings.maxSlippagePercent ?? DEFAULT_MAX_SLIPPAGE_PERCENT,
    "10",
  );
  const defaultSlippagePercent = compareDecimalStrings(
    defaultSettings.slippagePercent,
    requestedMaxSlippagePercent,
  ) <= 0
    ? defaultSettings.slippagePercent
    : requestedMaxSlippagePercent;
  const reviewedSlippagePercent = percentField(
    settingsRecord,
    "slippagePercent",
    defaultSlippagePercent,
    "10",
  );
  const reviewedMaxSlippagePercent = maxSlippagePercentField(
    settingsRecord,
    reviewedSlippagePercent,
    requestedMaxSlippagePercent,
  );

  const parsed: ParsedSweepHttpRequest = {
    mode: action === "execute" ? "execute" : "quote",
    includeRaw: booleanField(record, "includeRaw", false),
    externalTokenEvidenceConsent,
    waitForMfa: booleanField(record, "waitForMfa", false),
    allowDemoAccount: false,
    executionConsent,
    ...(idempotencyKey ? { idempotencyKey } : {}),
    ...(previewIntentToken ? { previewIntentToken } : {}),
    ...(previewTokenSelection ?? {}),
    ...(autoNativeGasReserveUsd ? { autoNativeGasReserveUsd: true } : {}),
    settings: {
      sweepMode,
      sourceChainIds,
      ...(nativeGasFundingChainIds.length > 0 ? { nativeGasFundingChainIds } : {}),
      ...(destination ?? {}),
      minDustUsdPerToken: cappedUsdDecimalField(
        settingsRecord,
        "minDustUsdPerToken",
        defaultSettings.minDustUsdPerToken,
      ),
      maxDustUsdPerToken: cappedUsdDecimalField(
        settingsRecord,
        "maxDustUsdPerToken",
        defaultSettings.maxDustUsdPerToken,
      ),
      minNetProfitUsd: decimalField(settingsRecord, "minNetProfitUsd", defaultSettings.minNetProfitUsd),
      maxTotalSweepUsd: defaultSettings.maxTotalSweepUsd,
      maxGasAndFeesUsd: maxFeePerOperationUsdField(settingsRecord),
      allowUneconomicSwaps: booleanField(settingsRecord, "allowUneconomicSwaps", defaultSettings.allowUneconomicSwaps),
      nativeGasReserveUsd: cappedUsdDecimalField(
        settingsRecord,
        "nativeGasReserveUsd",
        defaultSettings.nativeGasReserveUsd ?? "0.50",
      ),
      nativeMinBridgeUsd: cappedUsdDecimalField(settingsRecord, "nativeMinBridgeUsd", defaultSettings.nativeMinBridgeUsd ?? "0"),
      destinationNativeTargetUsd: cappedUsdDecimalField(
        settingsRecord,
        "destinationNativeTargetUsd",
        defaultSettings.destinationNativeTargetUsd ?? "0",
      ),
      nativeSweepPercent: percentField(settingsRecord, "nativeSweepPercent", defaultSettings.nativeSweepPercent ?? "100", "100"),
      slippagePercent: reviewedSlippagePercent,
      maxSlippagePercent: reviewedMaxSlippagePercent,
      quoteStrategy: parseAgentWalletQuoteStrategy(
        stringField(settingsRecord, "quoteStrategy", "provider-default"),
      ),
      ...optionalRiskModeField(settingsRecord),
      ...includeTokens,
      ...optionalTokenFiltersField(settingsRecord, "ignoreTokens"),
    },
  };
  if (externalTokenEvidenceConsent && parsed.settings.riskMode !== "include-unknown") {
    throw new SweepDustError(
      "External token evidence consent requires include-unknown risk mode",
      "INVARIANT_FAILED",
      { field: "riskMode" },
    );
  }
  return parsed;
}

function previewAutoNativeGasReserveUsd(settingsRecord: Record<string, unknown>): boolean {
  if (settingsRecord["autoNativeGasReserveUsd"] !== undefined) {
    return booleanField(settingsRecord, "autoNativeGasReserveUsd", false);
  }
  return settingsRecord["nativeGasReserveUsd"] === undefined;
}

function recordWithNaturalPreviewIntent(record: Record<string, unknown>): Record<string, unknown> {
  const intent = record["intent"];
  if (intent === undefined) {
    return record;
  }
  if (typeof intent !== "string" || intent.length === 0 || intent.length > maxPreviewNaturalIntentLength) {
    throw new SweepDustError("Invalid natural sweep intent", "INVARIANT_FAILED", {
      field: "intent",
      maxLength: maxPreviewNaturalIntentLength,
    });
  }
  const explicitArguments = httpPreviewArgumentsFromRecord(record);
  const intentArguments = previewArgumentsFromNaturalIntent(intent, explicitArguments);
  const merged = { ...record };
  applyHttpPreviewArguments(merged, intentArguments);
  if (merged["riskMode"] === undefined) {
    merged["riskMode"] = "include-unknown";
  }
  if (merged["sweepMode"] === "single-destination" && merged["destinationToken"] === undefined) {
    merged["destinationToken"] = "native";
  }
  return merged;
}

function httpPreviewArgumentsFromRecord(record: Record<string, unknown>): string[] {
  const args: string[] = [];
  pushHttpPreviewArgument(args, record, "sweepMode", "--sweep-mode");
  pushHttpPreviewArgument(args, record, "sourceChainIds", "--source-chains");
  pushHttpPreviewArgument(args, record, "destinationChainId", "--destination-chain");
  pushHttpPreviewArgument(args, record, "destinationSymbol", "--destination-symbol");
  pushHttpPreviewArgument(args, record, "minDustUsdPerToken", "--min-dust-usd");
  pushHttpPreviewArgument(args, record, "maxDustUsdPerToken", "--max-dust-usd");
  pushHttpPreviewArgument(args, record, "minNetProfitUsd", "--min-net-usd");
  pushHttpPreviewArgument(args, record, "maxFeePerOperationUsd", "--max-fee-per-operation-usd");
  pushHttpPreviewArgument(args, record, "allowUneconomicSwaps", "--allow-uneconomic-swaps");
  if (record["maxFeePerOperationUsd"] === undefined) {
    pushHttpPreviewArgument(args, record, "maxGasAndFeesUsd", "--max-fee-per-operation-usd");
  }
  pushHttpPreviewArgument(args, record, "nativeGasReserveUsd", "--native-gas-reserve-usd");
  pushHttpPreviewArgument(args, record, "nativeMinBridgeUsd", "--native-min-bridge-usd");
  pushHttpPreviewArgument(args, record, "destinationNativeTargetUsd", "--destination-native-target-usd");
  pushHttpPreviewArgument(args, record, "nativeSweepPercent", "--native-sweep-percent");
  pushHttpPreviewArgument(args, record, "maxSlippagePercent", "--max-slippage-percent");
  pushHttpPreviewArgument(args, record, "quoteStrategy", "--quote-strategy");
  pushHttpPreviewArgument(args, record, "riskMode", "--risk-mode");
  return args;
}

function pushHttpPreviewArgument(
  args: string[],
  record: Record<string, unknown>,
  field: string,
  flag: string,
): void {
  const value = record[field];
  if (value === undefined) {
    return;
  }
  if (Array.isArray(value)) {
    args.push(flag, value.map((item) => String(item)).join(","));
    return;
  }
  if (typeof value === "string" || typeof value === "number") {
    args.push(flag, String(value));
    return;
  }
  if (typeof value === "boolean") {
    args.push(flag, value ? "true" : "false");
    return;
  }
  throw new SweepDustError("Natural sweep intent conflicts with invalid explicit field", "INVARIANT_FAILED", {
    field,
  });
}

function applyHttpPreviewArguments(record: Record<string, unknown>, args: string[]): void {
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index]!;
    const value = args[index + 1]!;
    switch (flag) {
      case "--sweep-mode":
        record["sweepMode"] = value;
        break;
      case "--source-chains":
        record["sourceChainIds"] = value;
        break;
      case "--destination-chain":
        record["destinationChainId"] = value;
        break;
      case "--destination-symbol":
        record["destinationSymbol"] = value;
        break;
      case "--min-dust-usd":
        record["minDustUsdPerToken"] = value;
        break;
      case "--max-dust-usd":
        record["maxDustUsdPerToken"] = value;
        break;
      case "--min-net-usd":
        record["minNetProfitUsd"] = value;
        break;
      case "--max-fee-per-operation-usd":
        record["maxFeePerOperationUsd"] = value;
        break;
      case "--allow-uneconomic-swaps":
        if (value !== "true" && value !== "false") {
          throw new SweepDustError("Unsupported natural sweep intent field", "INVARIANT_FAILED", { field: flag });
        }
        record["allowUneconomicSwaps"] = value === "true";
        break;
      case "--native-gas-reserve-usd":
        record["nativeGasReserveUsd"] = value;
        break;
      case "--native-min-bridge-usd":
        record["nativeMinBridgeUsd"] = value;
        break;
      case "--destination-native-target-usd":
        record["destinationNativeTargetUsd"] = value;
        break;
      case "--native-sweep-percent":
        record["nativeSweepPercent"] = value;
        break;
      case "--max-slippage-percent":
        record["maxSlippagePercent"] = value;
        break;
      case "--quote-strategy":
        record["quoteStrategy"] = value;
        break;
      case "--risk-mode":
        record["riskMode"] = value;
        break;
      default:
        throw new SweepDustError("Unsupported natural sweep intent field", "INVARIANT_FAILED", { field: flag });
    }
  }
}

function assertKnownSweepHttpRequestFields(
  record: Record<string, unknown>,
  surface: SweepHttpRequestSurface,
): void {
  const allowedFields = sweepHttpRequestFieldsBySurface[surface];
  const unknownFieldCount = Object.keys(record).filter((field) => !allowedFields.has(field)).length;
  if (unknownFieldCount > 0) {
    throw new SweepDustError("Unknown HTTP sweep request field", "INVARIANT_FAILED", {
      unknownFieldCount,
    });
  }
}

function optionalRiskModeField(
  record: Record<string, unknown>,
): { riskMode: "safe-only" | "include-unknown" } | {} {
  const value = record["riskMode"];
  if (value === undefined) {
    return {};
  }
  if (value === "safe-only" || value === "include-unknown") {
    return { riskMode: value };
  }
  throw new SweepDustError("Invalid risk mode", "INVARIANT_FAILED", { field: "riskMode" });
}

function sweepModeField(record: Record<string, unknown>): "single-destination" | "per-chain-native" {
  if (record["sweepMode"] === undefined) {
    throw new SweepDustError("sweepMode is required for HTTP Preview, preflight, and execute routes", "INVARIANT_FAILED", {
      field: "sweepMode",
    });
  }
  const value = stringField(record, "sweepMode", "");
  if (value === "single-destination" || value === "per-chain-native") {
    return value;
  }
  throw new SweepDustError("Invalid sweep mode", "INVARIANT_FAILED", { field: "sweepMode" });
}

export function createJsonResponse(value: unknown, statusCode = 200): JsonResponse {
  return {
    statusCode,
    headers: {
      ...localResponseSecurityHeaders(),
      "content-type": "application/json; charset=utf-8",
    },
    body: JSON.stringify(value, (_key, item: unknown) =>
      typeof item === "bigint" ? item.toString() : item,
    ),
  };
}

export function createTextResponse(
  body: string,
  contentType: string,
  statusCode = 200,
): JsonResponse {
  return {
    statusCode,
    headers: {
      ...localResponseSecurityHeaders(),
      "content-type": contentType,
      ...(contentType.startsWith("text/html") ? { "content-security-policy": localFrontendCsp() } : {}),
    },
    body,
  };
}

export function loopbackPortFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env["SWEEP_DUST_PORT"]?.trim();
  if (!raw) {
    return 0;
  }
  if (!/^(?:0|[1-9][0-9]{0,4})$/u.test(raw)) {
    throw new Error("SWEEP_DUST_PORT must be a TCP port between 0 and 65535.");
  }
  const port = Number(raw);
  if (port > 65_535) {
    throw new Error("SWEEP_DUST_PORT must be a TCP port between 0 and 65535.");
  }
  return port;
}

export function startHttpServer(
  port = loopbackPortFromEnv(),
  uiBootstrapToken = createUiBootstrapToken(),
): Server {
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new Error("Loopback server port must be between 0 and 65535.");
  }
  const serverEnv = process.env;
  const serverJobStore = createPersistentJobStore(persistentStorePaths(serverEnv), serverEnv);
  const serverRuntimeState = createHttpRuntimeState(serverEnv, { uiBootstrapToken });
  const server = createServer((request, response) => {
    void route(request, serverJobStore, serverRuntimeState)
      .then((json) => writeResponseSafely(response, json))
      .catch((error: unknown) => writeResponseSafely(response, createErrorJsonResponse(error)));
  });
  applyLocalHttpServerSafetyLimits(server);

  server.on("clientError", (_error, socket) => handleLocalClientError(socket));
  server.on("close", () => {
    void closeHttpRuntimeState(serverRuntimeState).finally(() => {
      closeOptionalStoreSafely(serverJobStore);
      server.emit("sweepDustDrained");
    });
  });

  server.listen(port, "127.0.0.1", () => {
    const address = server.address();
    const boundPort = typeof address === "object" && address ? address.port : port;
    console.log(`Sweep Dust API listening on http://127.0.0.1:${boundPort}`);
  });

  return server;
}

export function applyLocalHttpServerSafetyLimits(server: Server): void {
  server.headersTimeout = localHttpServerLimits.headersTimeoutMs;
  server.requestTimeout = localHttpServerLimits.requestTimeoutMs;
  server.keepAliveTimeout = localHttpServerLimits.keepAliveTimeoutMs;
  server.maxHeadersCount = localHttpServerLimits.maxHeadersCount;
  server.maxConnections = localHttpServerLimits.maxConnections;
  server.maxRequestsPerSocket = localHttpServerLimits.maxRequestsPerSocket;
}

async function route(
  request: IncomingMessage,
  jobStore: SweepJobStore,
  serverRuntimeState: HttpRuntimeState,
): Promise<JsonResponse> {
  try {
    const method = request.method ?? "GET";
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const env = process.env;
    const headers = normalizeHeaders(request.headers);
    const apiToken = localApiTokenFromEnv(env, processApiToken);
    const accessContext = { method, path: url.pathname, headers, apiToken, runtimeState: serverRuntimeState };
    assertHostAllowed(accessContext);
    assertOriginAllowed(accessContext);
    if (method === "POST" || (method === "GET" && isSensitiveGetPath(url.pathname))) {
      assertApiToken(accessContext);
    }
    assertRouteRateLimit(method, url.pathname, request.socket.remoteAddress, serverRuntimeState);
    if (method === "POST") {
      assertJsonRequestHeaders(request.headers["content-type"], request.headers["content-encoding"]);
    }
    const body = method === "POST" ? await readJsonBody(request) : undefined;

    const tokenRegistry = loadTokenRegistryWithMetadata();
    return handleHttpRequest({
      method,
      path: url.pathname,
      body,
      headers,
      tokenRegistry: tokenRegistry.tokens,
      tokenRegistryMetadata: tokenRegistry.metadata,
      reloadTokenRegistry: () => loadTokenRegistryWithMetadata(
        tokenRegistry.metadata.sourcePath,
        undefined,
        env,
      ),
      jobStore,
      apiToken,
      ...(url.pathname === "/bootstrap" && url.searchParams.get("token")
        ? { uiBootstrapToken: url.searchParams.get("token")! }
        : {}),
      runtimeState: serverRuntimeState,
      previewIntentSecret: serverRuntimeState.previewIntentSecret,
      previewIntentServerInstanceId: serverRuntimeState.previewIntentServerInstanceId,
    });
  } catch (error) {
    return createErrorJsonResponse(error);
  }
}

function assertRouteRateLimit(
  method: string,
  path: string,
  remoteAddress: string | undefined,
  serverRuntimeState: HttpRuntimeState,
): void {
  if (method !== "POST" && !(method === "GET" && isSensitiveGetPath(path))) {
    return;
  }

  const result = serverRuntimeState.protectedRouteRateLimiter.check(remoteAddress ?? "local");
  if (!result.allowed) {
    throw new SweepDustError("Local API rate limit exceeded", "RATE_LIMITED", {
      retryAfterSeconds: result.retryAfterSeconds,
    });
  }
}

const pendingUiSessionRotations = new WeakMap<HttpRequestContext, string>();

export async function handleHttpRequest(context: HttpRequestContext): Promise<JsonResponse> {
  const response = await handleHttpRequestInner(context);
  const rotatedUiSessionToken = pendingUiSessionRotations.get(context);
  pendingUiSessionRotations.delete(context);
  if (rotatedUiSessionToken) {
    response.headers["set-cookie"] = uiSessionCookie(rotatedUiSessionToken);
  }
  return response;
}

async function handleHttpRequestInner(context: HttpRequestContext): Promise<JsonResponse> {
  try {
    assertHostAllowed(context);
    assertOriginAllowed(context);

    let protectedRouteAuth: ProtectedRouteAuth | undefined;
    if (context.method === "POST" || (context.method === "GET" && isSensitiveGetPath(context.path))) {
      protectedRouteAuth = assertApiToken(context, context);
    }

    if (context.method === "GET" && context.path === "/health") {
      return createJsonResponse({ ok: true });
    }

    if (context.method === "GET" && context.path === "/bootstrap") {
      const uiSessionToken = consumeUiBootstrapToken(context);
      const response = createTextResponse("", "text/plain; charset=utf-8", 303);
      response.headers["location"] = "/";
      response.headers["set-cookie"] = uiSessionCookie(uiSessionToken);
      return response;
    }

    if (context.method === "POST" && context.path === "/ui/session/rotate") {
      assertUiSessionRouteAuth(protectedRouteAuth);
      const response = createJsonResponse({ ok: true });
      response.headers["set-cookie"] = uiSessionCookie(rotateUiSession(context));
      return response;
    }

    if (context.method === "POST" && context.path === "/ui/session/logout") {
      assertUiSessionRouteAuth(protectedRouteAuth);
      invalidateUiSession(runtimeState(context));
      const response = createJsonResponse({ ok: true });
      response.headers["set-cookie"] = expiredUiSessionCookie();
      return response;
    }

    if (context.method === "GET" && context.path === "/") {
      return createTextResponse(frontendHtml, "text/html; charset=utf-8");
    }

    if (context.method === "GET" && context.path === "/assets/styles.css") {
      return createTextResponse(frontendCss, "text/css; charset=utf-8");
    }

    if (context.method === "GET" && context.path === "/assets/app.js") {
      return createTextResponse(frontendJs, "text/javascript; charset=utf-8");
    }

    if (context.method === "GET" && context.path === "/favicon.ico") {
      return createTextResponse(faviconSvg, "image/svg+xml; charset=utf-8");
    }

    if (context.method === "GET" && context.path === "/contract") {
      return createJsonResponse(apiContract);
    }

    if (context.method === "GET" && context.path === "/agent-wallet/status") {
      return createJsonResponse(await readAgentWalletStatusSafe(
        context.agentWallet,
        agentWalletStatusTimeoutMs(context.env ?? process.env),
        requestNow(context),
        context.env ?? process.env,
        context.nowMilliseconds ?? Date.now,
        context.timeoutRunner ?? runWithAbortableTimeout,
      ));
    }

    if (context.method === "GET" && context.path === "/quote-providers/status") {
      return createJsonResponse({
        providers: quoteProviderStatuses(),
      });
    }

    if (context.method === "GET" && context.path === "/metrics") {
      return createJsonResponse(buildSafeMetrics(context));
    }

    if (context.method === "GET" && context.path === "/ops/snapshot") {
      return createJsonResponse(buildSafeOperationsSnapshot(context));
    }

    if (context.method === "GET" && context.path === "/doctor") {
      return createJsonResponse(await runDoctorReport({
        env: context.env ?? process.env,
        ...(context.doctorCommandRunner ? { commandRunner: context.doctorCommandRunner } : {}),
      }));
    }

    if (context.method === "POST" && context.path === "/skills/sweep-dust/preview-jobs") {
      const parsed = parseSweepHttpRequest("preview", context.body);
      parsed.tokenRegistryHash = tokenRegistryHash(context);
      applyPreviewTokenSelection(parsed, context);
      assertPreviewOperationAvailable(runtimeState(context));
      const previewJob = createPreviewJob(
        parsed.settings.sourceChainIds,
        requestNow(context),
        runtimeState(context),
      );
      previewJob.completion = runPreviewJob(previewJob, parsed, context);
      void previewJob.completion;
      return createJsonResponse({ previewJob: publicPreviewJob(previewJob) }, 202);
    }

    const previewJobCancelMatch = /^\/skills\/sweep-dust\/preview-jobs\/([A-Za-z0-9._-]{1,96})\/cancel$/.exec(context.path);
    if (context.method === "POST" && previewJobCancelMatch) {
      const state = runtimeState(context);
      prunePreviewJobs(requestNow(context), state);
      const previewJob = state.previewJobs.get(previewJobCancelMatch[1]!);
      if (!previewJob) {
        throw new SweepDustError("Preview job was not found", "INVARIANT_FAILED", { field: "previewJobId" });
      }
      if (previewJob.status === "running") {
        previewJob.status = "cancelled";
        previewJob.terminalAtUnixSeconds = requestNow(context);
        previewJob.abortController.abort();
        if (previewJob.deadlineTimer) {
          (context.previewJobClearTimeout ?? clearTimeout)(previewJob.deadlineTimer);
          delete previewJob.deadlineTimer;
        }
      }
      return createJsonResponse({ previewJob: publicPreviewJob(previewJob) });
    }
    const previewJobMatch = /^\/skills\/sweep-dust\/preview-jobs\/([A-Za-z0-9._-]{1,96})$/.exec(context.path);
    if (context.method === "GET" && previewJobMatch) {
      const state = runtimeState(context);
      prunePreviewJobs(requestNow(context), state);
      const previewJob = state.previewJobs.get(previewJobMatch[1]!);
      if (!previewJob) {
        throw new SweepDustError("Preview job was not found", "INVARIANT_FAILED", { field: "previewJobId" });
      }
      return createJsonResponse({
        previewJob: publicPreviewJob(previewJob),
        ...(previewJob.response ?? {}),
      });
    }
    if (context.method === "POST" && context.path === "/skills/sweep-dust/preview") {
      const parsed = parseSweepHttpRequest("preview", context.body);
      parsed.tokenRegistryHash = tokenRegistryHash(context);
      applyPreviewTokenSelection(parsed, context);
      const jobStore = context.jobStore;
      const result = await runBoundedSynchronousPreview(runtimeState(context), (abortSignal) => context.runSweepPipeline
        ? context.runSweepPipeline(parsed, context.tokenRegistry, jobStore, undefined, abortSignal)
        : runHttpSweep(parsed, context, jobStore, undefined, undefined, abortSignal), context.previewJobTimeoutMs);
      const previewIntent = createHttpPreviewIntent(parsed, context, result);
      const publicPreviewIntentToken = createPublicPreviewIntentToken();
      retainReviewedPreview(previewIntent, result, context, parsed.settings, publicPreviewIntentToken);
      const tokenSelection = createPreviewTokenSelection(
        parsed,
        result,
        context,
        previewIntent,
        publicPreviewIntentToken,
      );
      return createJsonResponse({
        ...buildSkillSweepDustPreviewResult({
          result,
          settings: parsed.settings,
          previewIntent,
          publicPreviewIntentToken,
          includePublicPreviewIntentToken: true,
        }),
        ...(parsed.automaticSweepBounds ? { automaticBounds: parsed.automaticSweepBounds } : {}),
        ...(tokenSelection ? { tokenSelection } : {}),
      });
    }

    if (context.method === "POST" && context.path === "/sweeps/preflight") {
      const parsed = parseSweepHttpRequest("preflight", context.body);
      return createJsonResponse(await buildSweepPreflight(parsed, context));
    }

    if (context.method === "GET" && context.path === "/registry") {
      return createJsonResponse(publicTokenRegistryResponse(
        context.tokenRegistry,
        context.tokenRegistryMetadata ?? createTokenRegistryMetadata(context.tokenRegistry),
      ));
    }

    if (context.method === "GET" && context.path === "/jobs") {
      const env = context.env ?? process.env;
      const jobs = (context.jobStore ?? createPersistentJobStore(persistentStorePaths(env), env))
        .list(maxPublicJobHistory + 1);
      return createJsonResponse({
        jobs: jobs.slice(0, maxPublicJobHistory).map(publicSweepJob),
        limit: maxPublicJobHistory,
        truncated: jobs.length > maxPublicJobHistory,
      });
    }

    if (context.method === "GET" && context.path === "/jobs/active") {
      const env = context.env ?? process.env;
      const job = (context.jobStore ?? createPersistentJobStore(persistentStorePaths(env), env)).findActive();
      return createJsonResponse({
        job: job ? publicSweepJob(job) : null,
        diagnostics: job ? publicSweepJobDiagnostics(describeSweepJob(job, requestNow(context), {
          taskActiveHere: isSweepJobTaskActive(job.sweepId),
        })) : null,
      });
    }

    if (context.method === "POST" && context.path === "/skills/sweep-dust/execute") {
      const record = assertRecord(context.body);
      const skillConsent = readSkillSweepDustConsent(record);
      const parsed = parseSweepHttpRequest(
        "skill-execute",
        bodyWithRetainedPreviewSettingsForExecute({ ...record, consent: "EXECUTE_REAL_SWAPS" }, context),
      );
      parsed.tokenRegistryHash = tokenRegistryHash(context);
      const previewIntent = verifyHttpPreviewIntent(parsed, context);
      const retainedPreview = retainedPreviewForExecution(previewIntent, context);
      if (retainedPreview) {
        assertHttpSettingsMatchRetainedPreview(parsed.settings, retainedPreview.settings);
      }
      assertSkillSweepDustConsentMatchesBinding({
        consent: skillConsent,
        settings: parsed.settings,
        cleanupCostUsd: retainedPreview
          ? skillSweepDustCleanupCostUsd(retainedPreview.preview.totals)
          // Injected submit/run callbacks are test-only seams. Production execute
          // reaches this branch only with a retained Preview or fails closed above.
          : typeof skillConsent["cleanupCostUsd"] === "string"
            ? skillConsent["cleanupCostUsd"]
            : "",
        tokenRegistryHash: tokenRegistryHash(context),
        previewHash: previewIntent.previewHash ?? "",
      });
      const env = context.env ?? process.env;
      const jobStore = context.jobStore ?? createPersistentJobStore(persistentStorePaths(env), env);
      const job = submitHttpSweepJob(parsed, context, jobStore);
      return createJsonResponse(buildSkillSweepDustExecuteSubmission({
        settings: parsed.settings,
        job: publicSweepJob(job) as unknown as Record<string, unknown>,
      }), 202);
    }

    if (context.method === "POST" && context.path === "/jobs") {
      const parsed = parseSweepHttpRequest(
        "job-execute",
        bodyWithRetainedPreviewSettingsForExecute(context.body, context),
      );
      const env = context.env ?? process.env;
      const jobStore = context.jobStore ?? createPersistentJobStore(persistentStorePaths(env), env);
      const job = submitHttpSweepJob(parsed, context, jobStore);
      return createJsonResponse({ job: publicSweepJob(job) }, 202);
    }

    const recoverMatch = /^\/jobs\/([^/]+)\/recover$/.exec(context.path);
    if (context.method === "POST" && recoverMatch?.[1]) {
      return recoverHttpSweepJob(assertSafeSweepIdRouteParam(recoverMatch[1]), context);
    }

    const cancelStaleMatch = /^\/jobs\/([^/]+)\/cancel-stale$/.exec(context.path);
    if (context.method === "POST" && cancelStaleMatch?.[1]) {
      return cancelStaleHttpSweepJob(assertSafeSweepIdRouteParam(cancelStaleMatch[1]), context);
    }

    const jobMatch = /^\/jobs\/([^/]+)$/.exec(context.path);
    if (context.method === "GET" && jobMatch?.[1]) {
      const env = context.env ?? process.env;
      const sweepId = assertSafeSweepIdRouteParam(jobMatch[1]);
      const job = (context.jobStore ?? createPersistentJobStore(persistentStorePaths(env), env)).get(sweepId);
      return job
        ? createJsonResponse({ job: publicSweepJob(job) })
        : createJsonResponse({ ok: false, error: "job_not_found", code: "NOT_FOUND" }, 404);
    }

    const diagnosticsMatch = /^\/jobs\/([^/]+)\/diagnostics$/.exec(context.path);
    if (context.method === "GET" && diagnosticsMatch?.[1]) {
      const env = context.env ?? process.env;
      const sweepId = assertSafeSweepIdRouteParam(diagnosticsMatch[1]);
      const job = (context.jobStore ?? createPersistentJobStore(persistentStorePaths(env), env)).get(sweepId);
      return job
        ? createJsonResponse({
          job: publicSweepJob(job),
          diagnostics: publicSweepJobDiagnostics(describeSweepJob(job, requestNow(context), {
            taskActiveHere: isSweepJobTaskActive(job.sweepId),
          })),
        })
        : createJsonResponse({ ok: false, error: "job_not_found", code: "NOT_FOUND" }, 404);
    }

    if (context.method === "POST" && (context.path === "/sweeps/preview" || context.path === "/sweeps/execute")) {
      const isExecute = context.path === "/sweeps/execute";
      const parsed = parseSweepHttpRequest(
        isExecute ? "execute" : "preview",
        isExecute ? bodyWithRetainedPreviewSettingsForExecute(context.body, context) : context.body,
      );
      let jobStore = context.jobStore;
      let executionLease: SweepJobExecutionLease | undefined;
      let stopLeaseHeartbeat: () => void = () => undefined;
      if (isExecute) {
        const env = context.env ?? process.env;
        const executeJobStore = context.jobStore ?? createPersistentJobStore(persistentStorePaths(env), env);
        const reservation = reservePreviewIntentForExecution(parsed, context, executeJobStore);
        parsed.previewIntentHash = reservation.previewIntentHash;
        parsed.sweepId = reservation.sweepId;
        executionLease = acquireSweepJobExecutionLease({
          jobStore: executeJobStore,
          sweepId: reservation.sweepId,
          purpose: "execution",
          currentUnixSeconds: () => requestNow(context),
        });
        try {
          stopLeaseHeartbeat = executionLease.startHeartbeat();
        } catch (error) {
          executionLease.release();
          throw error;
        }
        jobStore = executionLease.jobStore;
      }
      parsed.tokenRegistryHash = tokenRegistryHash(context);
      if (!isExecute) {
        applyPreviewTokenSelection(parsed, context);
      }
      let result: SweepPipelineResult;
      try {
        const retainedPreview = isExecute
          ? retainedPreviewForExecution(verifyHttpPreviewIntent(parsed, context), context)
          : undefined;
        if (retainedPreview) {
          assertHttpSettingsMatchRetainedPreview(parsed.settings, retainedPreview.settings);
          parsed.settings = retainedPreview.settings;
        }
        const runPipeline = (abortSignal?: AbortSignal) => context.runSweepPipeline
          ? context.runSweepPipeline(
            parsed,
            context.tokenRegistry,
            jobStore,
            undefined,
            abortSignal,
            executionLease,
          )
          : runHttpSweep(parsed, context, jobStore, undefined, retainedPreview, abortSignal, executionLease);
        result = isExecute
          ? await runPipeline()
          : await runBoundedSynchronousPreview(
            runtimeState(context),
            runPipeline,
            context.previewJobTimeoutMs,
          );
      } catch (error) {
        if (isExecute && parsed.sweepId && jobStore) {
          try {
            markReservedExecuteJobFailed(jobStore, parsed.sweepId, error);
          } catch (markError) {
            if (!isSweepJobExecutionLeaseLostError(markError)) {
              throw markError;
            }
          }
        }
        throw error;
      } finally {
        stopLeaseHeartbeat();
        executionLease?.release();
      }
      if (!isExecute) {
        const previewIntent = createHttpPreviewIntent(parsed, context, result);
        retainReviewedPreview(previewIntent, result, context, parsed.settings);
        const tokenSelection = createPreviewTokenSelection(parsed, result, context, previewIntent);
        return createJsonResponse({
          ...publicPreviewSweepResult(result),
          settings: publicSweepSettings(parsed.settings),
          previewIntent,
          ...(parsed.automaticSweepBounds ? { automaticBounds: parsed.automaticSweepBounds } : {}),
          ...(tokenSelection ? { tokenSelection } : {}),
        });
      }
      return createJsonResponse(publicSynchronousExecuteResult(result, context.env ?? process.env));
    }

    const auditMatch = /^\/sweeps\/([^/]+)\/audit$/.exec(context.path);
    if (context.method === "GET" && auditMatch?.[1]) {
      const sweepId = assertSafeSweepIdRouteParam(auditMatch[1]);
      const audit = readPersistentAuditEvents(
        persistentStorePaths(context.env ?? process.env),
        sweepId,
        context.env ?? process.env,
      );
      return createJsonResponse({
        sweepId,
        audit: publicAuditEvents(audit),
      });
    }

    return createJsonResponse({ ok: false, error: "not_found", code: "NOT_FOUND" }, 404);
  } catch (error) {
    return createErrorJsonResponse(error);
  }
}

function createErrorJsonResponse(error: unknown): JsonResponse {
  const statusCode = error instanceof SweepDustError ? httpStatusCode(error) : 500;
  return createJsonResponse(errorResponseBody(error), statusCode);
}

function localFrontendCsp(): string {
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "connect-src 'self'",
    "img-src 'none'",
    "font-src 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "manifest-src 'none'",
    "base-uri 'none'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
  ].join("; ");
}

function localResponseSecurityHeaders(): Record<string, string> {
  return {
    "cache-control": "no-store",
    "cross-origin-opener-policy": "same-origin",
    "cross-origin-resource-policy": "same-origin",
    "permissions-policy": "camera=(), clipboard-read=(), clipboard-write=(), geolocation=(), microphone=(), payment=(), usb=()",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "x-permitted-cross-domain-policies": "none",
  };
}

function errorResponseBody(error: unknown): Record<string, unknown> {
  return {
    ok: false,
    error: sanitizeErrorMessage(error),
    code: error instanceof SweepDustError ? error.code : "INTERNAL_ERROR",
    ...(error instanceof SweepDustError ? safeSanitizedErrorDetails(error.details) : {}),
  };
}

function sanitizeErrorMessage(error: unknown): string {
  let message: string;
  try {
    message = error instanceof Error ? error.message : String(error);
  } catch {
    return "Internal error with diagnostics redacted";
  }
  if (!containsUnsafeErrorText(message)) {
    return message.length > maxPublicAuditMetadataStringLength
      ? `${message.slice(0, maxPublicAuditMetadataStringLength)}...[truncated]`
      : message;
  }
  if (error instanceof SweepDustError) {
    return `${error.code} failed with sensitive details redacted`;
  }
  return "Internal error with sensitive details redacted";
}

function containsUnsafeErrorText(value: string): boolean {
  return containsUnsafeLogText(value);
}

function safeSanitizedErrorDetails(details: Record<string, unknown>): Record<string, unknown> {
  try {
    return sanitizeErrorDetails(details, 0, new WeakSet<object>(), {
      remainingValues: maxPublicErrorDetailValues,
    });
  } catch {
    return { diagnostics: "[redacted]" };
  }
}

function sanitizeErrorDetails(
  details: Record<string, unknown>,
  depth: number,
  seen: WeakSet<object>,
  budget: { remainingValues: number },
): Record<string, unknown> {
  if (seen.has(details)) {
    return { diagnostics: "[circular]" };
  }
  seen.add(details);
  const safe: Record<string, unknown> = {};
  const entries = Object.entries(details);
  for (const [key, value] of entries.slice(0, maxPublicAuditMetadataObjectEntries)) {
    if (budget.remainingValues <= 0) {
      safe["_truncated"] = "Error detail budget exhausted";
      break;
    }
    budget.remainingValues -= 1;
    if (isUnsafeErrorDetailKey(key)) {
      continue;
    }
    const sanitized = sanitizeErrorDetailValue(value, depth, seen, budget);
    if (sanitized !== undefined) {
      safe[key] = sanitized;
    }
  }
  if (entries.length > maxPublicAuditMetadataObjectEntries) {
    safe["_truncated"] = `${maxPublicAuditMetadataObjectEntries} of ${entries.length} error fields shown`;
  }
  return safe;
}

function sanitizeErrorDetailValue(
  value: unknown,
  depth: number,
  seen: WeakSet<object>,
  budget: { remainingValues: number },
): unknown {
  if (Array.isArray(value)) {
    return sanitizeErrorDetailArray(value, depth, seen, budget);
  }
  if (typeof value === "string" && containsUnsafeErrorText(value)) {
    return "[redacted]";
  }
  if (typeof value === "string" && value.length > maxPublicAuditMetadataStringLength) {
    return `${value.slice(0, maxPublicAuditMetadataStringLength)}...[truncated]`;
  }
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "object" && value !== null) {
    if (seen.has(value)) {
      return "[circular]";
    }
    if (depth >= maxPublicAuditMetadataDepth) {
      return "[truncated]";
    }
    return sanitizeErrorDetails(value as Record<string, unknown>, depth + 1, seen, budget);
  }
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (value === null || typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))) {
    return value;
  }
  return undefined;
}

function sanitizeErrorDetailArray(
  value: unknown[],
  depth: number,
  seen: WeakSet<object>,
  budget: { remainingValues: number },
): unknown[] {
  if (seen.has(value)) {
    return ["[circular]"];
  }
  seen.add(value);
  let redactNext = false;
  const safe: unknown[] = [];
  for (const item of value.slice(0, maxPublicAuditMetadataArrayItems)) {
    if (budget.remainingValues <= 0) {
      safe.push("[truncated]");
      break;
    }
    budget.remainingValues -= 1;
    if (redactNext) {
      redactNext = false;
      safe.push("[redacted]");
      continue;
    }
    if (typeof item === "string" && isSensitiveCliValueFlag(item)) {
      redactNext = true;
      safe.push("[redacted]");
      continue;
    }
    safe.push(sanitizeErrorDetailValue(item, depth, seen, budget));
  }
  if (value.length > maxPublicAuditMetadataArrayItems) {
    safe.push("[truncated]");
  }
  return safe;
}

function isUnsafeErrorDetailKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, "");
  return normalized === "quoteid" ||
    normalized === "quoteids" ||
    normalized === "agentwalletquoteids" ||
    normalized === "pollingid" ||
    normalized === "pollingids" ||
    normalized === "transactionhash" ||
    normalized === "transactionhashes" ||
    normalized === "stdout" ||
    normalized === "stderr" ||
    normalized === "raw" ||
    normalized === "rawoutput" ||
    normalized === "commandoutput" ||
    normalized === "authorization" ||
    normalized === "apikey" ||
    normalized === "accesstoken" ||
    normalized === "refreshtoken" ||
    normalized === "authtoken" ||
    normalized === "sessiontoken" ||
    normalized === "bearertoken" ||
    normalized.includes("seedphrase") ||
    normalized.includes("recoveryphrase") ||
    normalized.includes("secret") ||
    normalized.includes("password") ||
    normalized.includes("mnemonic") ||
    normalized.includes("privatekey") ||
    normalized === "publickey" ||
    normalized.includes("keypem");
}

function cancelStaleHttpSweepJob(sweepId: string, context: HttpRequestContext): JsonResponse {
  const env = context.env ?? process.env;
  const paths = persistentStorePaths(env);
  const jobStore = context.jobStore ?? createPersistentJobStore(paths, env);
  const job = jobStore.get(sweepId);
  if (!job) {
    return createJsonResponse({ ok: false, error: "job_not_found", code: "NOT_FOUND" }, 404);
  }
  const body = typeof context.body === "object" && context.body !== null && !Array.isArray(context.body)
    ? context.body as Record<string, unknown>
    : {};
  const reason = optionalStaleCancelReasonField(body);
  const result = cancelStaleSweepJob({
    sweepId,
    jobStore,
    statusStore: statusStoreForContext(context, paths, env),
    nowUnixSeconds: requestNow(context),
    ...(reason ? { reason } : {}),
  });
  return createJsonResponse({
    job: publicSweepJob(result.job),
    diagnostics: publicSweepJobDiagnostics(result.diagnostics),
    cancelled: result.cancelled,
  });
}

function optionalStaleCancelReasonField(record: Record<string, unknown>): string | undefined {
  const value = record["reason"];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string" || value.length > 256) {
    throw new SweepDustError("Invalid stale cancellation reason", "INVARIANT_FAILED", {
      field: "reason",
      maxLength: 256,
    });
  }
  return value;
}

function statusStoreForContext(
  context: HttpRequestContext,
  paths: PersistentStorePaths,
  env: NodeJS.ProcessEnv,
): StatusStore {
  if (context.statusStore) {
    return context.statusStore;
  }
  if (context.jobStore) {
    return new InMemoryStatusStore();
  }
  return createPersistentStatusStore(paths, env);
}

function recoverHttpSweepJob(sweepId: string, context: HttpRequestContext): JsonResponse {
  const env = context.env ?? process.env;
  const paths = persistentStorePaths(env);
  const jobStore = context.jobStore ?? createPersistentJobStore(paths, env);
  const job = jobStore.get(sweepId);
  if (!job) {
    return createJsonResponse({ ok: false, error: "job_not_found", code: "NOT_FOUND" }, 404);
  }

  const diagnostics = describeSweepJob(job, requestNow(context), {
    taskActiveHere: isSweepJobTaskActive(job.sweepId),
  });
  if (diagnostics.isTerminal) {
    return createJsonResponse({
      job: publicSweepJob(job),
      diagnostics: publicSweepJobDiagnostics(diagnostics),
      scheduled: false,
    });
  }

  const configuredAgentWallet = context.recoveryAgentWallet
    ? undefined
    : createConfiguredAgentWalletAdapter({ env });
  const agentWallet = context.recoveryAgentWallet ?? configuredAgentWallet!;
  const balanceReader = context.recoveryBalanceReader ?? (configuredAgentWallet
    ? createLiveBalanceScanner({
        agentWallet: configuredAgentWallet,
        tokenRegistry: context.tokenRegistry,
        env,
      })
    : undefined);
  const recover = context.recoverSweepJob ?? submitSweepJobRecovery;
  const recovery = recover({
    sweepId,
    jobStore,
    statusStore: statusStoreForContext(context, paths, env),
    agentWallet,
    ...(balanceReader ? { balanceReader } : {}),
    nowUnixSeconds: requestNow(context),
  });

  return createJsonResponse(
    {
      job: publicSweepJob(recovery.job),
      diagnostics: publicSweepJobDiagnostics(recovery.diagnostics),
      scheduled: Boolean(recovery.scheduled),
    },
    recovery.scheduled ? 202 : 200,
  );
}

async function buildSweepPreflight(
  parsed: ParsedSweepHttpRequest,
  context: HttpRequestContext,
): Promise<SweepPreflightResponse> {
  const startedAtMs = Date.now();
  const generatedAtUnixSeconds = requestNow(context);
  const checks: SweepPreflightCheck[] = [];
  const blockers: string[] = [];
  const warnings: string[] = [];
  const env = context.env ?? process.env;
  let jobStore = context.jobStore;
  const activeTokenRegistryHash = tokenRegistryHash(context);
  const activeTokenRegistrySignatureVerified = tokenRegistrySignatureVerified(context);
  const quoteProviders = quoteProviderStatuses();
  const executionAuthority = agentWalletExecutionAuthority();

  if (!executionAuthority.verified && executionAuthority.blocker) {
    checks.push({
      id: "execution-authority",
      status: "block",
      message: "MetaMask Agent Wallet execution authority is not verified",
      blockers: [executionAuthority.blocker],
    });
  }

  const walletStatus = await readAgentWalletStatusForPreflight(
    context.agentWallet,
    agentWalletStatusTimeoutMs(context.env ?? process.env),
    env,
    context.timeoutRunner ?? runWithAbortableTimeout,
  );
  if (walletStatus.executionReady) {
    checks.push({
      id: "agent-wallet",
      status: "pass",
      message: "MetaMask Agent Wallet is ready for Guard Mode execution",
    });
  } else {
    const walletBlockers = walletStatus.blockers.length > 0
      ? walletStatus.blockers
      : ["Agent Wallet is not ready"];
    blockers.push(...walletBlockers);
    checks.push({
      id: "agent-wallet",
      status: "block",
      message: walletBlockers.length === 1 && walletBlockers[0] === "Agent Wallet status is unavailable"
        ? "Agent Wallet status is unavailable"
        : "MetaMask Agent Wallet is not ready for execution",
      blockers: walletBlockers,
    });
  }

  try {
    const storageKind = persistentStorageKind(env);
    localStateOptionsFromEnv(env);
    try {
      assertSqliteStorageForExecution(env);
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
      const storageBlockers = storageHardeningBlockersForExecution(
        persistentStorePaths(env),
        env,
        context.storageCapacityReport,
      );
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
      jobStore = jobStore ?? createPersistentJobStore(persistentStorePaths(env), env);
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

  if (signedTokenRegistryRequiredForExecute(env)) {
    if (activeTokenRegistrySignatureVerified) {
      const governanceFindings = tokenRegistryGovernanceFindings(context.tokenRegistry);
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

  if (!parsed.previewIntentToken) {
    const message = "Preview intent token is missing";
    blockers.push(message);
    checks.push({
      id: "preview-intent",
      status: "block",
      message,
    });
  } else {
    try {
      const previewIntent = verifyHttpPreviewIntent(parsed, context);
      const previewIntentHash = previewIntentTokenHash(previewIntent.token);
      const existingPreviewIntentJob = jobStore?.findByPreviewIntentHash(previewIntentHash);
      if (existingPreviewIntentJob) {
        const message = "Preview intent token was already used";
        blockers.push(message);
        checks.push({
          id: "preview-intent",
          status: "block",
          message,
          activeSweepId: existingPreviewIntentJob.sweepId,
          expiresAtUnixSeconds: previewIntent.expiresAtUnixSeconds,
          ...(previewIntent.previewHash ? { previewHash: previewIntent.previewHash } : {}),
          ...(previewIntent.tokenRegistryHash ? { tokenRegistryHash: previewIntent.tokenRegistryHash } : {}),
        });
      } else {
        checks.push({
          id: "preview-intent",
          status: "pass",
          message: "Preview intent token is fresh and matches submitted settings",
          expiresAtUnixSeconds: previewIntent.expiresAtUnixSeconds,
          ...(previewIntent.previewHash ? { previewHash: previewIntent.previewHash } : {}),
          ...(previewIntent.tokenRegistryHash ? { tokenRegistryHash: previewIntent.tokenRegistryHash } : {}),
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Preview intent token is invalid";
      blockers.push(message);
      checks.push({
        id: "preview-intent",
        status: "block",
        message,
      });
    }
  }

  checks.push({
      id: "quote-providers",
      status: "pass",
      message: "Read-only quote provider is configured",
  });

  const activeJob = jobStore?.findActive();
  const activeJobDiagnostics = activeJob
    ? describeSweepJob(activeJob, generatedAtUnixSeconds, {
        taskActiveHere: isSweepJobTaskActive(activeJob.sweepId),
      })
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

  return {
    ready: blockers.length === 0 && executionAuthority.verified,
    generatedAtUnixSeconds,
    durationMs: Math.max(0, Date.now() - startedAtMs),
    tokenRegistryHash: activeTokenRegistryHash,
    ...(activeJobDiagnostics ? { activeJobDiagnostics: publicSweepJobDiagnostics(activeJobDiagnostics) } : {}),
    quoteProviders,
    checks,
    blockers: blockers.length === 0 && executionAuthority.blocker
      ? [executionAuthority.blocker]
      : blockers,
    warnings,
  };
}

function buildSafeMetrics(context: HttpRequestContext): Record<string, unknown> {
  const env = context.env ?? process.env;
  const jobStore = context.jobStore ?? createPersistentJobStore(persistentStorePaths(env), env);
  const jobs = jobStore.summary();
  const quoteProviders = quoteProviderStatuses();
  const storageKind = persistentStorageKind(env);
  const paths = persistentStorePaths(env);
  const capacity = context.storageCapacityReport ?? inspectStorageCapacity(
    storageKind === "sqlite"
      ? paths.sqlitePath ?? ".sweep-dust/state.sqlite"
      : storageKind === "jsonl"
        ? paths.jobLogPath
        : paths.statePath,
  );
  const operations = normalizeSafeOperationalMetrics(
    context.operationalMetrics ?? observeSafeOperationalMetrics(jobStore, storageKind, paths, {
      env,
      ...(context.statusStore ? { statusStore: context.statusStore } : {}),
      readPersistentAudit: context.jobStore === undefined,
    }, requestNow(context)),
    jobs.byStatus.queued ?? 0,
  );

  return {
    generatedAtUnixSeconds: requestNow(context),
    jobs: {
      total: jobs.total,
      active: jobs.byStatus.queued + jobs.byStatus.running + jobs.byStatus.awaiting_mfa,
      byStatus: jobs.byStatus,
      latestUpdatedAtUnixSeconds: jobs.latestUpdatedAtUnixSeconds,
    },
    quoteProviders: {
      total: quoteProviders.length,
      enabled: quoteProviders.filter((provider) => provider.enabled).length,
      configured: quoteProviders.filter((provider) => provider.configured).length,
      executableConfigured: false,
      quoteOnlyEnabled: quoteProviders.filter((provider) =>
        provider.executionMode === "quote-only" && provider.enabled,
      ).length,
    },
    storage: {
      kind: storageKind,
      capacityStatus: capacity.status,
      minimumFreeMiB: capacity.minimumFreeBytes / (1024 * 1024),
    },
    operations,
  };
}

function observeSafeOperationalMetrics(
  jobStore: SweepJobStore,
  storageKind: ReturnType<typeof persistentStorageKind>,
  paths: PersistentStorePaths,
  audit: {
    env: NodeJS.ProcessEnv;
    statusStore?: StatusStore;
    readPersistentAudit: boolean;
  },
  nowUnixSeconds: number,
): SafeOperationalMetrics {
  const activeJob = jobStore.findActive();
  const sqliteIntegrity = storageKind === "sqlite"
    ? inspectSqliteIntegrity(paths.sqlitePath ?? ".sweep-dust/state.sqlite")
    : "missing";
  const backup = storageKind === "sqlite" && paths.sqlitePath
    ? inspectVerifiedSqliteBackupReceipt(paths.sqlitePath, nowUnixSeconds, localStateOptionsFromEnv(audit.env))
    : { status: "unavailable" as const, ageSeconds: null };
  return {
    backupVerificationStatus: backup.status,
    backupAgeSeconds: backup.ageSeconds,
    storageIntegrityStatus: sqliteIntegrity === "pass"
      ? "pass"
      : sqliteIntegrity === "fail"
        ? "fail"
        : "unavailable",
    auditPressure: observeActiveAuditPressure(activeJob?.sweepId, paths, audit),
    queueDepth: jobStore.summary().byStatus.queued ?? 0,
    leaseLossCount: sweepJobExecutionLeaseLossCount(),
    unknownSubmissionCount: activeJob?.errors.some(isSweepJobSubmissionStateUnknownError) ? 1 : 0,
  };
}

function observeActiveAuditPressure(
  sweepId: string | undefined,
  paths: PersistentStorePaths,
  input: {
    env: NodeJS.ProcessEnv;
    statusStore?: StatusStore;
    readPersistentAudit: boolean;
  },
): SafeOperationalMetrics["auditPressure"] {
  if (!sweepId) {
    return "low";
  }
  let events: AuditEvent[];
  try {
    if (input.statusStore) {
      events = input.statusStore.events(sweepId);
    } else if (input.readPersistentAudit) {
      events = readPersistentAuditEvents(paths, sweepId, input.env);
    } else {
      return "unavailable";
    }
  } catch {
    return "unavailable";
  }
  const byteCount = events.reduce(
    (total, event) => Math.min(Number.MAX_SAFE_INTEGER, total + auditEventStorageByteLength(event)),
    0,
  );
  const pressure = Math.max(
    events.length / maxAuditEventsPerSweep,
    byteCount / maxAuditBytesPerSweep,
  );
  return pressure >= 0.8 ? "high" : pressure >= 0.5 ? "medium" : "low";
}

function normalizeSafeOperationalMetrics(
  input: SafeOperationalMetrics | undefined,
  queueDepth: number,
): SafeOperationalMetrics {
  const nonnegativeIntegerOrNull = (value: number | null | undefined): number | null =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
  return {
    backupVerificationStatus: input?.backupVerificationStatus ?? "unavailable",
    backupAgeSeconds: nonnegativeIntegerOrNull(input?.backupAgeSeconds),
    storageIntegrityStatus: input?.storageIntegrityStatus ?? "unavailable",
    auditPressure: input?.auditPressure ?? "unavailable",
    queueDepth: nonnegativeIntegerOrNull(input?.queueDepth) ?? queueDepth,
    leaseLossCount: nonnegativeIntegerOrNull(input?.leaseLossCount),
    unknownSubmissionCount: nonnegativeIntegerOrNull(input?.unknownSubmissionCount),
  };
}

function buildSafeOperationsSnapshot(context: HttpRequestContext): Record<string, unknown> {
  const env = context.env ?? process.env;
  const jobStore = context.jobStore ?? createPersistentJobStore(persistentStorePaths(env), env);
  const activeJob = jobStore.findActive();
  const diagnostics = activeJob
    ? describeSweepJob(activeJob, requestNow(context), {
        taskActiveHere: isSweepJobTaskActive(activeJob.sweepId),
      })
    : undefined;

  return {
    generatedAtUnixSeconds: requestNow(context),
    activeJob: diagnostics ? {
      present: true,
      status: diagnostics.status,
      ageSeconds: diagnostics.ageSeconds,
      secondsSinceUpdate: diagnostics.secondsSinceUpdate,
      needsAttention: diagnostics.needsAttention,
      recoveryAction: diagnostics.recoveryAction,
      hasQuoteIds: diagnostics.quoteIds.length > 0,
      hasPollingIds: diagnostics.pollingIds.length > 0,
      errorCount: diagnostics.errors.length,
    } : {
      present: false,
    },
    metrics: buildSafeMetrics(context),
  };
}

async function readAgentWalletStatusForPreflight(
  agentWallet: HttpRequestContext["agentWallet"],
  timeoutMs = defaultAgentWalletStatusTimeoutMs,
  env: NodeJS.ProcessEnv = process.env,
  timeoutRunner: AbortableTimeoutRunner = runWithAbortableTimeout,
): Promise<{
  executionReady: boolean;
  blockers: string[];
}> {
  try {
    return await timeoutRunner(
      (signal) => readAgentWalletStatus(agentWallet, timeoutMs, env, { signal }),
      timeoutMs,
    );
  } catch {
    return {
      executionReady: false,
      blockers: ["Agent Wallet status is unavailable"],
    };
  }
}

async function readAgentWalletStatusSafe(
  agentWallet: AgentWalletStatusGateway | undefined,
  timeoutMs = defaultAgentWalletStatusTimeoutMs,
  generatedAtUnixSeconds = Math.floor(Date.now() / 1_000),
  env: NodeJS.ProcessEnv = process.env,
  nowMilliseconds: () => number = Date.now,
  timeoutRunner: AbortableTimeoutRunner = runWithAbortableTimeout,
) {
  const startedAtMs = nowMilliseconds();
  try {
    const status = await timeoutRunner(
      (signal) => readAgentWalletStatus(agentWallet, timeoutMs, env, { signal }, true),
      timeoutMs,
    );
    return {
      ...status,
      generatedAtUnixSeconds,
      durationMs: Math.max(0, nowMilliseconds() - startedAtMs),
    };
  } catch {
    return {
      walletConnected: false,
      activeAddressFingerprint: undefined,
      authenticated: false,
      walletMode: "unknown",
      tradingMode: "unknown",
      executionBoundary: "guard-mode",
      executionReady: false,
      blockers: ["Agent Wallet status is unavailable"],
      generatedAtUnixSeconds,
      durationMs: Math.max(0, nowMilliseconds() - startedAtMs),
    };
  }
}

function agentWalletStatusTimeoutMs(env: NodeJS.ProcessEnv): number {
  const parsed = Number(env["SWEEP_DUST_AGENT_STATUS_TIMEOUT_MS"]);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return defaultAgentWalletStatusTimeoutMs;
  }
  return Math.floor(parsed);
}


function submitHttpSweepJob(
  parsed: ParsedSweepHttpRequest,
  context: HttpRequestContext,
  jobStore: SweepJobStore,
) {
  const env = context.env ?? process.env;
  assertSqliteStorageForExecution(env);
  assertStorageHardeningForExecution(persistentStorePaths(env), env, context.storageCapacityReport);
  if (!parsed.idempotencyKey) {
    throw new SweepDustError(
      "POST /jobs requires idempotencyKey to prevent duplicate real swap execution",
      "INVARIANT_FAILED",
      { field: "idempotencyKey" },
    );
  }

  const previewIntent = verifyHttpPreviewIntent(parsed, context);
  const retainedPreview = retainedPreviewForExecution(previewIntent, context);
  if (retainedPreview) {
    assertHttpSettingsMatchRetainedPreview(parsed.settings, retainedPreview.settings);
    parsed.settings = retainedPreview.settings;
  }
  const previewIntentHash = previewIntentTokenHash(previewIntent.token);
  if (previewIntent.previewHash) {
    parsed.expectedPreviewHash = previewIntent.previewHash;
  }

  const existing = jobStore.findByIdempotencyKey(parsed.idempotencyKey);
  if (existing) {
    if (existing.previewIntentHash === previewIntentHash) {
      return existing;
    }
    throw idempotencyKeyConflictError(existing);
  }

  const existingPreviewIntentJob = jobStore.findByPreviewIntentHash(previewIntentHash);
  if (existingPreviewIntentJob) {
    throw previewIntentReplayedError(existingPreviewIntentJob);
  }

  assertNoActiveSweepJob(jobStore);

  const agentWallet = createConfiguredAgentWalletAdapter({ env: context.env ?? process.env });
  const input: SweepJobRunnerInput = {
    sweepId: createSweepId(),
    idempotencyKey: parsed.idempotencyKey,
    previewIntentHash,
    tokenRegistryHash: tokenRegistryHash(context),
    ...(parsed.expectedPreviewHash ? { expectedPreviewHash: parsed.expectedPreviewHash } : {}),
    ...(retainedPreview
      ? { reviewedPlan: retainedPreview.plan, reviewedPreview: retainedPreview.preview }
      : {}),
    settings: retainedPreview?.settings ?? parsed.settings,
    includeRaw: parsed.includeRaw,
    waitForMfa: parsed.waitForMfa,
    nowUnixSeconds: requestNow(context),
    currentUnixSeconds: () => requestNow(context),
    scanner: createLiveBalanceScanner({
      agentWallet,
      tokenRegistry: context.tokenRegistry,
      env: context.env ?? process.env,
    }),
    agentWallet,
    statusStore: createPersistentStatusStore(
      persistentStorePaths(context.env ?? process.env),
      context.env ?? process.env,
    ),
    jobStore,
    tokenRegistry: context.tokenRegistry,
    ...(context.tokenRegistryMetadata ? { tokenRegistryMetadata: context.tokenRegistryMetadata } : {}),
    ...(context.reloadTokenRegistry ? { reloadTokenRegistry: context.reloadTokenRegistry } : {}),
    env: context.env ?? process.env,
    schedule: (task) => scheduleRuntimeSweepJobTask(runtimeState(context), task),
  };

  const runner = context.submitSweepJob ?? submitSweepJob;
  return runner(input);
}

function assertNoActiveSweepJob(jobStore: SweepJobStore): void {
  const activeJob = jobStore.findActive();
  if (activeJob) {
    throw new SweepDustError(
      "A sweep job is already active. Reuse its idempotency key or wait until it reaches a terminal state.",
      "ACTIVE_JOB_EXISTS",
      { activeJob: publicJobConflictSummary(activeJob) },
    );
  }
}

function publicJobConflictSummary(job: ReturnType<SweepJobStore["findActive"]>): Record<string, unknown> | null {
  if (!job) {
    return null;
  }
  const chainExecutionTotalCount = job.chainExecutionTotalCount ?? job.sourceChainIds.length;
  const chainExecutionCompletedCount = job.chainExecutionCompletedCount ?? 0;
  const chainExecutionFailedCount = job.chainExecutionFailedCount ?? 0;
  return {
    sweepId: job.sweepId,
    status: job.status,
    updatedAtUnixSeconds: job.updatedAtUnixSeconds,
    chainExecutionTotalCount,
    chainExecutionCompletedCount,
    chainExecutionFailedCount,
    chainExecutionRemainingCount: job.chainExecutionRemainingCount ?? Math.max(
      0,
      chainExecutionTotalCount - chainExecutionCompletedCount - chainExecutionFailedCount,
    ),
  };
}

interface PublicSweepJob {
  sweepId: string;
  mode: SweepJob["mode"];
  status: SweepJob["status"];
  completionEvidence: ReturnType<typeof publicExecutionEvidence>["completionEvidence"];
  independentFinalityVerified: false;
  createdAtUnixSeconds: number;
  updatedAtUnixSeconds: number;
  quoteIdCount: number;
  pollingIdCount: number;
  transactionHashCount: number;
  errorCount: number;
  executionFailureCategory?: string;
  outcomeSummary?: PublicSweepExecutionOutcomeSummary;
  hasQuoteIds: boolean;
  hasPollingIds: boolean;
  hasTransactionHashes: boolean;
  chainExecutionTotalCount: number;
  chainExecutionCompletedCount: number;
  chainExecutionFailedCount: number;
  chainExecutionRemainingCount: number;
}

function publicSweepJob(job: SweepJob): PublicSweepJob {
  const chainExecutionTotalCount = job.chainExecutionTotalCount ?? job.sourceChainIds.length;
  const chainExecutionCompletedCount = job.chainExecutionCompletedCount ?? 0;
  const chainExecutionFailedCount = job.chainExecutionFailedCount ?? 0;
  const chainExecutionRemainingCount = job.chainExecutionRemainingCount ?? Math.max(
    0,
    chainExecutionTotalCount - chainExecutionCompletedCount - chainExecutionFailedCount,
  );

  return {
    sweepId: job.sweepId,
    mode: job.mode,
    status: job.status,
    ...publicExecutionEvidence(job.status, job.transactionHashes.length),
    createdAtUnixSeconds: job.createdAtUnixSeconds,
    updatedAtUnixSeconds: job.updatedAtUnixSeconds,
    quoteIdCount: job.quoteIds.length,
    pollingIdCount: job.pollingIds.length,
    transactionHashCount: job.transactionHashes.length,
    errorCount: job.errors.length,
    ...(job.errors.length > 0 ? { executionFailureCategory: publicExecutionFailureCategoryFromErrors(job.errors) } : {}),
    ...(job.assetOutcomes && job.assetOutcomes.length > 0
      ? { outcomeSummary: publicExecutionOutcomeSummary(job.assetOutcomes) }
      : {}),
    hasQuoteIds: job.quoteIds.length > 0,
    hasPollingIds: job.pollingIds.length > 0,
    hasTransactionHashes: job.transactionHashes.length > 0,
    chainExecutionTotalCount,
    chainExecutionCompletedCount,
    chainExecutionFailedCount,
    chainExecutionRemainingCount,
  };
}

function publicSynchronousExecuteResult(
  result: SweepPipelineResult,
  env: NodeJS.ProcessEnv = process.env,
): Record<string, unknown> {
  const { executionResult, audit, job, authStatus, initShow } = result;
  return {
    ...publicSweepPipelineResult(result),
    agentWallet: publicAgentWalletReadiness({ authStatus, initShow, env }),
    ...(executionResult ? { executionResult: publicSweepExecutionResult(executionResult) } : {}),
    ...(audit ? { audit: publicAuditEvents(audit) } : {}),
    ...(job ? { job: publicSweepJob(job) } : {}),
  };
}

function publicSweepSettings(settings: SweepPipelineSettings): Omit<SweepPipelineSettings, "includeTokens" | "ignoreTokens"> {
  const { includeTokens: _includeTokens, ignoreTokens: _ignoreTokens, ...safeSettings } = settings;
  return safeSettings;
}

function publicTokenRegistryResponse(
  tokens: TokenMetadata[],
  metadata: TokenRegistryMetadata,
): Record<string, unknown> {
  const signature = metadata.signature;
  return {
    metadata: {
      source: metadata.sourcePath === "in-memory" ? "in-memory" : "configured-file",
      sha256: metadata.sha256,
      tokenCount: metadata.tokenCount,
      signature: {
        verified: signature.verified,
        ...(signature.alg ? { alg: signature.alg } : {}),
        ...(signature.publicKeyFingerprint
          ? { publicKeyFingerprint: signature.publicKeyFingerprint }
          : {}),
        ...(signature.registrySha256 ? { registrySha256: signature.registrySha256 } : {}),
        ...(signature.registryByteLength !== undefined
          ? { registryByteLength: signature.registryByteLength }
          : {}),
        ...(signature.signedAtUnixSeconds !== undefined
          ? { signedAtUnixSeconds: signature.signedAtUnixSeconds }
          : {}),
      },
    },
    riskSummary: tokenRegistryRiskSummary(tokens),
    tokens: tokens.map((token) => ({
      chainId: token.chainId,
      tokenFingerprint: publicTokenFingerprint(token.chainId, token.token),
      symbol: token.symbol,
      decimals: token.decimals,
      riskLevel: token.riskLevel ?? "safe",
      riskReasonCount: token.riskReasons?.length ?? 0,
      executableByDefault: token.executableByDefault !== false,
      ...(token.governance
        ? {
            governance: {
              reviewedAt: token.governance.reviewedAt,
              evidenceCount: token.governance.evidence.length,
              reviewerPresent: token.governance.reviewer.length > 0,
              rollbackTriggerPresent: token.governance.rollbackTrigger.length > 0,
            },
          }
        : {}),
    })),
  };
}
function publicPreviewSweepResult(result: SweepPipelineResult): Record<string, unknown> {
  const { inventoryStats } = result;
  const { inventoryStats: _inventoryStats, ...safeResult } = publicSweepPipelineResult(result);
  return {
    ...safeResult,
    ...(inventoryStats
      ? {
        inventoryParity: buildSkillInventoryParitySummary({
          ...inventoryStats,
          result,
        }),
      }
      : {}),
  };
}

function previewIntentHashForNewExecution(
  parsed: ParsedSweepHttpRequest,
  context: HttpRequestContext,
): string {
  const previewIntent = verifyHttpPreviewIntent(parsed, context);
  const previewIntentHash = previewIntentTokenHash(previewIntent.token);
  if (previewIntent.previewHash) {
    parsed.expectedPreviewHash = previewIntent.previewHash;
  }
  return previewIntentHash;
}

function reservePreviewIntentForExecution(
  parsed: ParsedSweepHttpRequest,
  context: HttpRequestContext,
  jobStore: SweepJobStore,
): { previewIntentHash: string; sweepId: string } {
  const env = context.env ?? process.env;
  assertSqliteStorageForExecution(env);
  assertStorageHardeningForExecution(persistentStorePaths(env), env, context.storageCapacityReport);
  const previewIntentHash = previewIntentHashForNewExecution(parsed, context);
  const existingPreviewIntentJob = jobStore.findByPreviewIntentHash(previewIntentHash);
  if (existingPreviewIntentJob) {
    throw previewIntentReplayedError(existingPreviewIntentJob);
  }
  assertNoActiveSweepJob(jobStore);
  const sweepId = createSweepId();
  const reservation = jobStore.reserveExecution({
    sweepId,
    mode: "execute",
    previewIntentHash,
    tokenRegistryHash: tokenRegistryHash(context),
    userAccount: "pending",
    sourceChainIds: parsed.settings.sourceChainIds,
    ...jobDestinationBindingForSettings(parsed.settings),
  });
  if (reservation.duplicate) {
    throw previewIntentReplayedError(reservation.job);
  }
  return { previewIntentHash, sweepId: reservation.job.sweepId };
}

function jobDestinationBindingForSettings(settings: SweepPipelineSettings): { destinationChainId?: number; destinationSymbol?: string } {
  const sweepMode = explicitHttpSettingsSweepMode(settings);
  if (sweepMode === "per-chain-native") {
    return {};
  }
  if (settings.destinationChainId === undefined || settings.destinationSymbol === undefined) {
    throw new SweepDustError("Destination is required for single-destination execute", "INVARIANT_FAILED", {
      sweepMode,
    });
  }
  return {
    destinationChainId: settings.destinationChainId,
    destinationSymbol: settings.destinationSymbol,
  };
}

function explicitHttpSettingsSweepMode(settings: SweepPipelineSettings): "single-destination" | "per-chain-native" {
  if (settings.sweepMode === "single-destination" || settings.sweepMode === "per-chain-native") {
    return settings.sweepMode;
  }
  throw new SweepDustError("HTTP retained Preview settings require sweepMode", "INVARIANT_FAILED", {
    field: "sweepMode",
  });
}

function markReservedExecuteJobFailed(
  jobStore: SweepJobStore,
  sweepId: string,
  error: unknown,
): void {
  markSweepJobFailedOrUncertain(jobStore, sweepId, safeExecutionErrorCode(error));
}

function safeExecutionErrorCode(error: unknown): string {
  return error instanceof SweepDustError ? error.code : "synchronous_execute_failed";
}

function idempotencyKeyConflictError(existingJob: ReturnType<SweepJobStore["get"]>): SweepDustError {
  return new SweepDustError(
    "Idempotency key was already used with a different preview intent. Reuse the original request or create a fresh idempotency key after a fresh preview.",
    "IDEMPOTENCY_KEY_CONFLICT",
    {
      existingJob: publicJobConflictSummary(existingJob),
    },
  );
}

function previewIntentReplayedError(existingJob: ReturnType<SweepJobStore["get"]>): SweepDustError {
  if (!existingJob) {
    return new SweepDustError(
      "Preview intent token was already used. Run preview again before starting a new execution.",
      "PREVIEW_INTENT_REPLAYED",
    );
  }
  return new SweepDustError(
    "Preview intent token was already used for another sweep execution. Run preview again before starting a new execution.",
    "PREVIEW_INTENT_REPLAYED",
    {
      existingJob: {
        sweepId: existingJob.sweepId,
        status: existingJob.status,
        updatedAtUnixSeconds: existingJob.updatedAtUnixSeconds,
      },
    },
  );
}

function createHttpPreviewIntent(
  parsed: ParsedSweepHttpRequest,
  context: HttpRequestContext,
  result: SweepPipelineResult,
): PreviewIntent {
  const creator = context.createPreviewIntent ?? createPreviewIntent;
  const secret = previewIntentSecret(context);
  return creator({
    settings: parsed.settings,
    previewHash: createSweepPreviewHash(result.preview),
    tokenRegistryHash: tokenRegistryHash(context),
    executionPlanHash: httpExecutionPlanBindingHash(internalExecutionPlanForResult(result), secret),
    nowUnixSeconds: requestNow(context),
    secret,
    serverInstanceId: previewIntentServerInstanceId(context),
  });
}

function retainReviewedPreview(
  previewIntent: PreviewIntent,
  result: SweepPipelineResult,
  context: HttpRequestContext,
  settings: SweepPipelineSettings,
  publicPreviewIntentToken?: string,
): void {
  const nowUnixSeconds = requestNow(context);
  const state = runtimeState(context);
  const plan = internalExecutionPlanForResult(result);
  pruneExpiredRetainedPreviews(nowUnixSeconds, state);
  if (previewIntent.previewHash !== createSweepPreviewHash(result.preview)) {
    throw new SweepDustError(
      "Preview result does not match its signed intent",
      "INVARIANT_FAILED",
      { check: "retainedPreviewHash" },
    );
  }
  if (
    previewIntent.executionPlanHash !==
      httpExecutionPlanBindingHash(plan, previewIntentSecret(context))
  ) {
    throw new SweepDustError(
      "Preview result does not match its signed execution plan binding",
      "INVARIANT_FAILED",
      { check: "retainedExecutionPlanHash" },
    );
  }
  while (state.retainedPreviews.size >= maxPreviewJobs) {
    const oldest = state.retainedPreviews.keys().next().value;
    if (!oldest) {
      break;
    }
    state.retainedPreviews.delete(oldest);
  }
  state.retainedPreviews.set(previewIntentTokenHash(publicPreviewIntentToken ?? previewIntent.token), {
    previewIntent,
    ...(publicPreviewIntentToken ? { publicPreviewIntentToken } : {}),
    plan,
    preview: result.preview,
    settings: cloneSweepPipelineSettings(settings),
    tokenRegistryHash: tokenRegistryHash(context),
    expiresAtUnixSeconds: previewIntent.expiresAtUnixSeconds,
  });
}

function applyPreviewTokenSelection(parsed: ParsedSweepHttpRequest, context: HttpRequestContext): void {
  if (!parsed.previewTokenSelectionContextId || !parsed.selectedPreviewTokenIds) {
    return;
  }
  const selection = runtimeState(context).previewTokenSelections.resolveWithMetadata({
    selectionContextId: parsed.previewTokenSelectionContextId,
    selectedTokenIds: parsed.selectedPreviewTokenIds,
    scopeKey: previewTokenSelectionScopeKey(parsed.settings, tokenRegistryHash(context)),
    now: requestNow(context) * 1_000,
  });
  if (selection.invalidatesRetainedPreviewKey) {
    runtimeState(context).retainedPreviews.delete(selection.invalidatesRetainedPreviewKey);
  }
  parsed.settings = { ...parsed.settings, includeTokens: selection.filters };
}

function createPreviewTokenSelection(
  parsed: ParsedSweepHttpRequest,
  result: SweepPipelineResult,
  context: HttpRequestContext,
  previewIntent: PreviewIntent,
  clientPreviewIntentToken = previewIntent.token,
): PreviewTokenSelection | undefined {
  if (parsed.settings.includeTokens?.length && !parsed.previewTokenSelectionContextId) {
    return undefined;
  }
  const plan = internalExecutionPlanForResult(result);
  if (!plan.steps.some((step) => step.type === "swap" || step.type === "bridge" || step.type === "native_bridge")) {
    return undefined;
  }
  return runtimeState(context).previewTokenSelections.create({
    plan,
    scopeKey: previewTokenSelectionScopeKey(parsed.settings, tokenRegistryHash(context)),
    expiresAt: previewIntent.expiresAtUnixSeconds * 1_000,
    invalidatesRetainedPreviewKey: previewIntentTokenHash(clientPreviewIntentToken),
  });
}

function cloneSweepPipelineSettings(settings: SweepPipelineSettings): SweepPipelineSettings {
  return {
    ...settings,
    sourceChainIds: [...settings.sourceChainIds],
    ...(settings.nativeGasFundingChainIds ? { nativeGasFundingChainIds: [...settings.nativeGasFundingChainIds] } : {}),
    ...(settings.quoteStrategy ? { quoteStrategy: [...settings.quoteStrategy] } : {}),
    ...(settings.includeTokens
      ? { includeTokens: settings.includeTokens.map((item) => ({ ...item })) }
      : {}),
    ...(settings.ignoreTokens
      ? { ignoreTokens: settings.ignoreTokens.map((item) => ({ ...item })) }
      : {}),
  };
}

function previewTokenSelectionScopeKey(
  settings: SweepPipelineSettings,
  registryHash: string,
): string {
  const { includeTokens: _includeTokens, ...boundSettings } = settings;
  return JSON.stringify({ registryHash, settings: boundSettings });
}
function retainedPreviewForExecution(
  previewIntent: PreviewIntent,
  context: HttpRequestContext,
): RetainedPreviewRecord | undefined {
  const nowUnixSeconds = requestNow(context);
  const state = runtimeState(context);
  pruneExpiredRetainedPreviews(nowUnixSeconds, state);
  const record = retainedPreviewByInternalToken(state, previewIntent.token);
  if (
    record
    && record.expiresAtUnixSeconds >= nowUnixSeconds
    && record.tokenRegistryHash === tokenRegistryHash(context)
    && previewIntent.previewHash === createSweepPreviewHash(record.preview)
  ) {
    return record;
  }

  // Injected callbacks are a local test seam; the production server never sets them.
  if (context.runSweepPipeline || context.submitSweepJob) {
    return undefined;
  }
  throw new SweepDustError(
    "The reviewed Preview is no longer available on this server. Run a fresh Preview before execution.",
    "PREVIEW_INTENT_INVALID",
    { check: "retainedPreview" },
  );
}

function pruneExpiredRetainedPreviews(nowUnixSeconds: number, state: HttpRuntimeState): void {
  for (const [key, preview] of state.retainedPreviews) {
    if (preview.expiresAtUnixSeconds < nowUnixSeconds) {
      state.retainedPreviews.delete(key);
    }
  }
}

function retainedPreviewByClientToken(
  state: HttpRuntimeState,
  previewIntentToken: string,
): RetainedPreviewRecord | undefined {
  return state.retainedPreviews.get(previewIntentTokenHash(previewIntentToken));
}

function retainedPreviewByInternalToken(
  state: HttpRuntimeState,
  previewIntentToken: string,
): RetainedPreviewRecord | undefined {
  return state.retainedPreviews.get(previewIntentTokenHash(previewIntentToken)) ??
    [...state.retainedPreviews.values()].find((record) => record.previewIntent.token === previewIntentToken);
}

function verifyHttpPreviewIntent(
  parsed: ParsedSweepHttpRequest,
  context: HttpRequestContext,
): PreviewIntent {
  if (!parsed.previewIntentToken) {
    throw new SweepDustError(
      "POST /jobs requires previewIntentToken from a fresh preview response",
      "PREVIEW_INTENT_REQUIRED",
      { field: "previewIntentToken" },
    );
  }

  const verifier = context.verifyPreviewIntent ?? verifyPreviewIntent;
  const state = runtimeState(context);
  pruneExpiredRetainedPreviews(requestNow(context), state);
  const retained = retainedPreviewByClientToken(state, parsed.previewIntentToken);
  const retainedSettings = retained?.settings;
  const secret = previewIntentSecret(context);
  const previewIntent = verifier({
    token: retained?.previewIntent.token ?? parsed.previewIntentToken,
    settings: retainedSettings ?? parsed.settings,
    tokenRegistryHash: tokenRegistryHash(context),
    ...(retained
      ? { executionPlanHash: httpExecutionPlanBindingHash(retained.plan, secret) }
      : {}),
    nowUnixSeconds: requestNow(context),
    secret,
    serverInstanceId: previewIntentServerInstanceId(context),
    requireServerInstanceId: true,
    requireExecutionPlanHash: retained !== undefined,
  });
  if (!previewIntent.previewHash) {
    throw new SweepDustError(
      "Preview intent is missing the reviewed preview hash. Run preview again before starting execution.",
      "PREVIEW_INTENT_INVALID",
      { field: "previewIntent.previewHash" },
    );
  }
  return previewIntent;
}

function createPreviewJob(
  sourceChainIds: number[],
  nowUnixSeconds: number,
  state: HttpRuntimeState,
): PreviewJobRecord {
  prunePreviewJobs(nowUnixSeconds, state);
  while (state.previewJobs.size >= maxPreviewJobs) {
    const oldest = [...state.previewJobs.entries()].find(([, job]) => job.status !== "running")?.[0];
    if (!oldest) {
      throw new SweepDustError("Preview job registry is full", "RATE_LIMITED", { maxPreviewJobs });
    }
    state.previewJobs.delete(oldest);
  }
  const job: PreviewJobRecord = {
    id: `preview-${randomUUID()}`,
    status: "running",
    progress: {
      stage: "inventory",
      totalSourceChainCount: sourceChainIds.length,
      completedSourceChainCount: 0,
      completedSourceChainIds: [],
    },
    abortController: new AbortController(),
    createdAtUnixSeconds: nowUnixSeconds,
  };
  state.previewJobs.set(job.id, job);
  return job;
}

function activePreviewJobCount(state: HttpRuntimeState): number {
  return [...state.previewJobs.values()].filter((job) => job.status === "running").length;
}

function abortRunningPreviewJobs(state: HttpRuntimeState): void {
  for (const job of state.previewJobs.values()) {
    if (job.status === "running") {
      job.abortController.abort();
    }
  }
  for (const controller of state.synchronousPreviewAbortControllers) {
    controller.abort();
  }
}

async function drainServerBackgroundWork(state: HttpRuntimeState): Promise<void> {
  const previewCompletions = [...state.previewJobs.values()]
    .map((job) => job.completion)
    .filter((completion): completion is Promise<void> => completion !== undefined);
  await Promise.allSettled([
    ...previewCompletions,
    ...state.synchronousPreviewCompletions,
    ...state.backgroundSweepJobCompletions,
  ]);
  while (state.synchronousPreviewCompletions.size > 0 || state.backgroundSweepJobCompletions.size > 0) {
    await Promise.allSettled([
      ...state.synchronousPreviewCompletions,
      ...state.backgroundSweepJobCompletions,
    ]);
  }
}

function scheduleRuntimeSweepJobTask(
  state: HttpRuntimeState,
  task: () => Promise<void>,
): void {
  const completion = task();
  state.backgroundSweepJobCompletions.add(completion);
  void completion.then(
    () => state.backgroundSweepJobCompletions.delete(completion),
    () => state.backgroundSweepJobCompletions.delete(completion),
  );
}

export async function closeHttpRuntimeState(state: HttpRuntimeState): Promise<void> {
  abortRunningPreviewJobs(state);
  await drainServerBackgroundWork(state);
}

function activePreviewOperationCount(state: HttpRuntimeState): number {
  return activePreviewJobCount(state) + state.activeSynchronousPreviewOperations;
}

function assertPreviewOperationAvailable(state: HttpRuntimeState): void {
  if (activePreviewOperationCount(state) >= maxActivePreviewJobs) {
    throw new SweepDustError("Too many Preview operations are already running", "RATE_LIMITED", {
      maxActivePreviewJobs,
    });
  }
}

async function runBoundedSynchronousPreview<T>(
  state: HttpRuntimeState,
  operation: (abortSignal: AbortSignal) => Promise<T>,
  timeoutMs?: number,
): Promise<T> {
  assertPreviewOperationAvailable(state);
  state.activeSynchronousPreviewOperations += 1;
  const abortController = new AbortController();
  state.synchronousPreviewAbortControllers.add(abortController);
  let releaseWhenSettled = false;
  let operationPromise: Promise<T>;
  try {
    operationPromise = operation(abortController.signal);
  } catch (error) {
    state.synchronousPreviewAbortControllers.delete(abortController);
    releaseSynchronousPreviewOperation(state);
    throw error;
  }
  const trackedCompletion = operationPromise.then(
    () => undefined,
    () => undefined,
  );
  state.synchronousPreviewCompletions.add(trackedCompletion);
  void trackedCompletion.then(() => {
    state.synchronousPreviewCompletions.delete(trackedCompletion);
    state.synchronousPreviewAbortControllers.delete(abortController);
  });
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  const deadlinePromise = new Promise<never>((_resolve, reject) => {
    deadlineTimer = setTimeout(() => {
      releaseWhenSettled = true;
      abortController.abort();
      reject(new SweepDustError(
        "Preview timed out. Retry a fresh Preview.",
        "INVARIANT_FAILED",
        { reasonCode: "preview_sync_timeout" },
      ));
    }, boundedPreviewJobTimeoutMs(timeoutMs));
  });
  try {
    return await Promise.race([operationPromise, deadlinePromise]);
  } finally {
    if (deadlineTimer) {
      clearTimeout(deadlineTimer);
    }
    if (releaseWhenSettled) {
      void operationPromise.then(
        () => releaseSynchronousPreviewOperation(state),
        () => releaseSynchronousPreviewOperation(state),
      );
    } else {
      releaseSynchronousPreviewOperation(state);
    }
  }
}

function releaseSynchronousPreviewOperation(state: HttpRuntimeState): void {
  state.activeSynchronousPreviewOperations = Math.max(0, state.activeSynchronousPreviewOperations - 1);
}

function publicPreviewJob(job: PreviewJobRecord): Record<string, unknown> {
  return {
    id: job.id,
    status: job.status,
    progress: { ...job.progress },
    ...(job.failure ? { failure: { ...job.failure } } : {}),
  };
}

async function runPreviewJob(
  previewJob: PreviewJobRecord,
  parsed: ParsedSweepHttpRequest,
  context: HttpRequestContext,
): Promise<void> {
  try {
    previewJob.deadlineTimer = (context.previewJobSetTimeout ?? setTimeout)(() => {
      delete previewJob.deadlineTimer;
      if (previewJob.status !== "running") {
        return;
      }
      previewJob.abortController.abort();
      previewJob.status = "failed";
      previewJob.terminalAtUnixSeconds = requestNow(context);
      previewJob.progress = { ...previewJob.progress, stage: "complete" };
      previewJob.failure = errorResponseBody(new SweepDustError(
        "Preview job timed out. Retry a fresh Preview.",
        "INVARIANT_FAILED",
        { reasonCode: "preview_job_timeout" },
      ));
    }, boundedPreviewJobTimeoutMs(context.previewJobTimeoutMs));
    const jobStore = context.jobStore;
    const onPreviewProgress = (progress: SweepPreviewProgress) => {
      if (previewJob.status === "running") {
        previewJob.progress = progress;
      }
    };
    const result = context.runSweepPipeline
      ? await context.runSweepPipeline(
        parsed,
        context.tokenRegistry,
        jobStore,
        onPreviewProgress,
        previewJob.abortController.signal,
      )
      : await runHttpSweep(
        parsed,
        context,
        jobStore,
        onPreviewProgress,
        undefined,
        previewJob.abortController.signal,
      );
    if (previewJob.status !== "running") {
      return;
    }
    const previewIntent = createHttpPreviewIntent(parsed, context, result);
    const publicPreviewIntentToken = createPublicPreviewIntentToken();
    retainReviewedPreview(previewIntent, result, context, parsed.settings, publicPreviewIntentToken);
    const tokenSelection = createPreviewTokenSelection(
      parsed,
      result,
      context,
      previewIntent,
      publicPreviewIntentToken,
    );
    previewJob.response = {
      ...buildSkillSweepDustPreviewResult({
        result,
        settings: parsed.settings,
        previewIntent,
        publicPreviewIntentToken,
        includePublicPreviewIntentToken: true,
      }),
      preview: publicSweepExecutionPreview(result.preview),
      settings: publicSweepSettings(parsed.settings),
      ...(parsed.automaticSweepBounds ? { automaticBounds: parsed.automaticSweepBounds } : {}),
      ...(tokenSelection ? { tokenSelection } : {}),
    };
    previewJob.status = "completed";
    previewJob.terminalAtUnixSeconds = requestNow(context);
    previewJob.expiresAtUnixSeconds = previewIntent.expiresAtUnixSeconds;
    previewJob.progress = {
      stage: "complete",
      totalSourceChainCount: parsed.settings.sourceChainIds.length,
      completedSourceChainCount: parsed.settings.sourceChainIds.length,
      completedSourceChainIds: [...parsed.settings.sourceChainIds],
    };
  } catch (error) {
    if (previewJob.status !== "running") {
      return;
    }
    previewJob.status = "failed";
    previewJob.terminalAtUnixSeconds = requestNow(context);
    previewJob.progress = { ...previewJob.progress, stage: "complete" };
    previewJob.failure = errorResponseBody(error);
  } finally {
    if (previewJob.deadlineTimer) {
      (context.previewJobClearTimeout ?? clearTimeout)(previewJob.deadlineTimer);
      delete previewJob.deadlineTimer;
    }
  }
}

function prunePreviewJobs(nowUnixSeconds: number, state: HttpRuntimeState): void {
  for (const [id, job] of state.previewJobs) {
    if (job.status === "running") {
      continue;
    }
    const completedExpired = job.status === "completed" &&
      job.expiresAtUnixSeconds !== undefined &&
      job.expiresAtUnixSeconds < nowUnixSeconds;
    const failedExpired = job.status !== "completed" &&
      (job.terminalAtUnixSeconds ?? job.createdAtUnixSeconds) + failedPreviewJobRetentionSeconds < nowUnixSeconds;
    if (completedExpired || failedExpired) {
      state.previewJobs.delete(id);
    }
  }
}

function boundedPreviewJobTimeoutMs(value: number | undefined): number {
  if (value === undefined) {
    return defaultPreviewJobTimeoutMs;
  }
  if (!Number.isSafeInteger(value) || value < 1 || value > defaultPreviewJobTimeoutMs) {
    throw new SweepDustError("Preview job timeout is invalid", "INVARIANT_FAILED", {
      field: "previewJobTimeoutMs",
    });
  }
  return value;
}
async function runHttpSweep(
  parsed: ParsedSweepHttpRequest,
  context: Pick<
    HttpRequestContext,
    "tokenRegistry" | "tokenRegistryMetadata" | "reloadTokenRegistry" | "env" | "runtimeState"
  >,
  jobStore?: SweepJobStore,
  onPreviewProgress?: (event: SweepPreviewProgress) => void,
  retainedPreview?: RetainedPreviewRecord,
  abortSignal?: AbortSignal,
  executionLease?: SweepJobExecutionLease,
) {
  const env = context.env ?? process.env;
  const previewEnv = previewEnvironmentWithExternalTokenEvidenceConsent(env, parsed);
  const agentWallet = selectHttpSweepAgentWallet(
    parsed.mode,
    createConfiguredAgentWalletAdapter({ env: previewEnv }),
  );
  if (parsed.mode === "execute" && !executionLease) {
    throw new SweepDustError("HTTP execute requires an execution lease", "INVARIANT_FAILED", {
      stage: "execution_lease_unsupported",
    });
  }
  const pipelineAgentWallet = executionLease
    ? executionLease.bindAgentWallet(agentWallet)
    : agentWallet;
  let scanner = createLiveBalanceScanner({
    agentWallet,
    tokenRegistry: context.tokenRegistry,
    metadataCache: runtimeState(context).metadataCache,
    env: previewEnv,
  });
  const automaticBoundsRequested = parsed.mode === "quote" && parsed.autoNativeGasReserveUsd === true;
  if (automaticBoundsRequested) {
    const derived = await deriveAutomaticSweepBounds({
      settings: parsed.settings,
      scanner,
      agentWallet,
      env: previewEnv,
      autoMaxTotalSweepUsd: true,
      autoNativeGasReserveUsd: parsed.autoNativeGasReserveUsd === true,
      ...(abortSignal ? { abortSignal } : {}),
    });
    assertAutomaticHttpBoundsWithinSafetyCeilings(derived.settings);
    parsed.settings = derived.settings;
    parsed.automaticSweepBounds = {
      selectedPreviewValueUsd: derived.publicSelectedPreviewValueDerivation,
      nativeGasReserveUsd: derived.publicNativeReserveDerivation,
    };
    scanner = derived.scanner;
  }
  const previewDeadlineMilliseconds = parsed.mode === "quote"
    ? Date.now() + previewQuoteBudgetMsFromEnv(previewEnv)
    : undefined;
  const statusStore = parsed.mode === "execute"
    ? createPersistentStatusStore(persistentStorePaths(previewEnv), previewEnv)
    : undefined;
  const pipelineStatusStore = statusStore && executionLease
    ? executionLease.bindStatusStore(statusStore)
    : statusStore;
  try {
    return await runSweepPipeline({
    mode: parsed.mode,
    allowDemoAccount: parsed.allowDemoAccount,
    includeRaw: parsed.includeRaw,
    waitForMfa: parsed.waitForMfa,
    settings: parsed.settings,
    nowUnixSeconds: Math.floor(Date.now() / 1_000),
    currentUnixSeconds: () => Math.floor(Date.now() / 1_000),
    scanner,
    agentWallet: pipelineAgentWallet,
    tokenRegistry: context.tokenRegistry,
    ...(context.tokenRegistryMetadata ? { tokenRegistryMetadata: context.tokenRegistryMetadata } : {}),
    ...(context.reloadTokenRegistry ? { reloadTokenRegistry: context.reloadTokenRegistry } : {}),
    tokenRegistryHash: parsed.tokenRegistryHash ?? tokenRegistryHash(context),
    ...(jobStore ? { jobStore } : {}),
    ...(parsed.previewIntentHash ? { previewIntentHash: parsed.previewIntentHash } : {}),
    ...(parsed.expectedPreviewHash ? { expectedPreviewHash: parsed.expectedPreviewHash } : {}),
    ...(retainedPreview
      ? { reviewedPlan: retainedPreview.plan, reviewedPreview: retainedPreview.preview }
      : {}),
    ...(pipelineStatusStore ? { statusStore: pipelineStatusStore } : {}),
    sweepId: parsed.sweepId ?? createSweepId(),
    ...(onPreviewProgress ? { onPreviewProgress } : {}),
    ...(abortSignal ? { abortSignal } : {}),
    ...(previewDeadlineMilliseconds === undefined ? {} : { previewDeadlineMilliseconds }),
    ...(automaticBoundsRequested ? { inventoryAlreadyScanned: true } : {}),
    env: previewEnv,
    } satisfies SweepPipelineInput);
  } finally {
    closeOptionalStoreSafely(statusStore);
  }
}

export function previewEnvironmentWithExternalTokenEvidenceConsent(
  env: NodeJS.ProcessEnv,
  parsed: Pick<ParsedSweepHttpRequest, "mode" | "externalTokenEvidenceConsent">,
): NodeJS.ProcessEnv {
  if (parsed.mode !== "quote" || !parsed.externalTokenEvidenceConsent) {
    return {
      ...env,
      SWEEP_DUST_RISK_MODE: "safe-only",
      SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED: "false",
      SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO: "false",
      SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT: undefined,
      SWEEP_DUST_ERC20_METADATA_AUTO: "false",
      SWEEP_DUST_ERC20_METADATA_EXTERNAL_LOOKUP_CONSENT: undefined,
      SWEEP_DUST_GOPLUS_TOKEN_SECURITY_ENABLED: "false",
    };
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

export function selectHttpSweepAgentWallet(
  _mode: SweepPipelineMode,
  agentWallet: AgentWalletHost,
): AgentWalletHost {
  return agentWallet;
}

function assertAutomaticHttpBoundsWithinSafetyCeilings(settings: SweepPipelineSettings): void {
  const checks = [
    ["maxTotalSweepUsd", settings.maxTotalSweepUsd, httpUsdSafetyCeilings.maxTotalSweepUsd],
    ["nativeGasReserveUsd", settings.nativeGasReserveUsd ?? "0", httpUsdSafetyCeilings.nativeGasReserveUsd],
  ] as const;
  for (const [field, value, ceiling] of checks) {
    if (compareDecimalStrings(value, ceiling) > 0) {
      throw new SweepDustError(
        "Automatic Preview bounds exceed the local HTTP safety ceiling. Lower the token threshold or deselect assets.",
        "INVARIANT_FAILED",
        { field, ceilingUsd: ceiling },
      );
    }
  }
}

function closeOptionalStoreSafely(store: { close?(): void } | undefined): void {
  try {
    store?.close?.();
  } catch {
    // A cleanup failure must not replace an already persisted HTTP result.
  }
}

function createSweepId(): string {
  return `sweep-${randomUUID()}`;
}

function assertSafeSweepIdRouteParam(sweepId: string): string {
  if (!/^[A-Za-z0-9._-]{1,96}$/.test(sweepId)) {
    throw new SweepDustError("Invalid sweep id route parameter", "INVARIANT_FAILED", {
      field: "sweepId",
    });
  }
  return sweepId;
}

function tokenRegistryHash(context: Pick<HttpRequestContext, "tokenRegistry" | "tokenRegistryMetadata">): string {
  return context.tokenRegistryMetadata?.sha256 ?? createTokenRegistryMetadata(context.tokenRegistry).sha256;
}

function tokenRegistrySignatureVerified(context: Pick<HttpRequestContext, "tokenRegistryMetadata">): boolean {
  return context.tokenRegistryMetadata?.signature.verified === true;
}

async function readAgentWalletStatus(
  agentWallet: AgentWalletStatusGateway | undefined,
  timeoutMs?: number,
  env: NodeJS.ProcessEnv = process.env,
  options: AgentWalletReadOnlyOptions = {},
  sweepDustByokOnly = false,
) {
  const wallet = agentWallet ?? createConfiguredAgentWalletAdapter(
    timeoutMs === undefined
      ? { env }
      : { env, commandTimeoutMs: timeoutMs },
  );
  const activeAddress = await wallet.walletAddress(options);
  const authStatus = await wallet.authStatus(options);
  const initShow = await wallet.initShow(options);
  const publicReadiness = publicAgentWalletReadiness({ authStatus, initShow, env });
  const sweepDustReadiness = sweepDustByokOnly
    ? sweepDustByokExecutionReadiness({
        authenticated: publicReadiness.authenticated,
        walletMode: publicReadiness.walletMode,
        tradingMode: publicReadiness.tradingMode,
        mnemonicEncrypted: publicReadiness.mnemonicEncrypted,
        activeAddress,
        env,
      })
    : undefined;

  const authority = agentWalletExecutionAuthority();
  const authorityBlockers = sweepDustReadiness?.executionReady && !authority.verified && authority.blocker
    ? [authority.blocker]
    : [];
  return {
    walletConnected: true,
    activeAddressFingerprint: `${activeAddress.slice(0, 6)}…${activeAddress.slice(-4)}`,
    ...publicReadiness,
    ...(sweepDustReadiness
      ? {
          ...sweepDustReadiness,
          executionReady: sweepDustReadiness.executionReady && authority.verified,
          blockers: [...sweepDustReadiness.blockers, ...authorityBlockers],
        }
      : {}),
  };
}

function publicAuditEvents(events: AuditEvent[]): AuditEvent[] {
  return events.map((event) => ({
    id: event.id,
    timestampUnixSeconds: event.timestampUnixSeconds,
    sweepId: event.sweepId,
    type: event.type,
    userVisibleMessage: sanitizePublicAuditMessage(event.userVisibleMessage),
    metadata: sanitizePublicAuditMetadata(event.metadata),
  }));
}

function sanitizePublicAuditMessage(message: string): string {
  if (isUnsafePublicAuditString(message)) {
    return "[redacted]";
  }
  if (message.length > maxPublicAuditMetadataStringLength) {
    return `${message.slice(0, maxPublicAuditMetadataStringLength)}...[truncated]`;
  }
  return message;
}

function sanitizePublicAuditMetadata(
  metadata: Record<string, unknown>,
  depth = 0,
): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  const entries = Object.entries(metadata);
  for (const [key, value] of entries.slice(0, maxPublicAuditMetadataObjectEntries)) {
    safe[key] = sanitizePublicAuditValue(key, value, depth);
  }
  if (entries.length > maxPublicAuditMetadataObjectEntries) {
    safe["_truncated"] = `${maxPublicAuditMetadataObjectEntries} of ${entries.length} metadata fields shown`;
  }
  return safe;
}

function sanitizePublicAuditValue(key: string, value: unknown, depth: number): unknown {
  if (isUnsafePublicAuditKey(key)) {
    return "[redacted]";
  }
  if (Array.isArray(value)) {
    return sanitizePublicAuditArray(key, value, depth);
  }
  if (typeof value === "object" && value !== null) {
    if (depth >= maxPublicAuditMetadataDepth) {
      return "[truncated]";
    }
    return sanitizePublicAuditMetadata(value as Record<string, unknown>, depth + 1);
  }
  if (typeof value === "string" && isUnsafePublicAuditString(value)) {
    return "[redacted]";
  }
  if (typeof value === "string" && value.length > maxPublicAuditMetadataStringLength) {
    return `${value.slice(0, maxPublicAuditMetadataStringLength)}...[truncated]`;
  }
  return value;
}

function sanitizePublicAuditArray(key: string, value: unknown[], depth: number): unknown[] {
  let redactNext = false;
  const safe = value.slice(0, maxPublicAuditMetadataArrayItems).map((item) => {
    if (redactNext) {
      redactNext = false;
      return "[redacted]";
    }
    if (typeof item === "string" && isSensitiveCliValueFlag(item)) {
      redactNext = true;
      return "[redacted]";
    }
    return sanitizePublicAuditValue(key, item, depth);
  });
  if (value.length > maxPublicAuditMetadataArrayItems) {
    safe.push("[truncated]");
  }
  return safe;
}

function isUnsafePublicAuditKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, "");
  return normalized === "quoteid" ||
    normalized === "quoteids" ||
    normalized === "pollingid" ||
    normalized === "pollingids" ||
    normalized === "transactionhash" ||
    normalized === "transactionhashes" ||
    normalized === "txhash" ||
    normalized === "txhashes" ||
    normalized === "raw" ||
    normalized === "rawoutput" ||
    normalized === "stdout" ||
    normalized === "stderr" ||
    normalized === "command" ||
    normalized.includes("secret") ||
    normalized.includes("password") ||
    normalized.includes("mnemonic") ||
    normalized.includes("privatekey") ||
    normalized.includes("publickey") ||
    normalized.includes("keypem") ||
    normalized.includes("apikey") ||
    normalized.includes("accesstoken") ||
    normalized.includes("refreshtoken") ||
    normalized.includes("authorization") ||
    normalized.includes("bearer");
}

function isUnsafePublicAuditString(value: string): boolean {
  return /^0x[0-9a-fA-F]{64}$/.test(value) ||
    /\b0x[0-9a-fA-F]{40}\b/.test(value) ||
    /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(value) ||
    /\bquote\s+(?:id\s+)?[A-Za-z0-9._:-]{4,256}\b/i.test(value) ||
    /\bpolling\s+(?:id\s+)?[A-Za-z0-9._:-]{4,256}\b/i.test(value) ||
    containsUnsafeErrorText(value);
}

function isSensitiveCliValueFlag(value: string): boolean {
  const normalized = value.toLowerCase().replace(/[^a-z0-9]/g, "");
  return normalized === "apikey" ||
    normalized === "token" ||
    normalized === "accesstoken" ||
    normalized === "refreshtoken" ||
    normalized === "authorization" ||
    normalized === "bearer" ||
    normalized === "password" ||
    normalized === "secret" ||
    normalized === "privatekey" ||
    normalized === "mnemonic" ||
    normalized === "seed" ||
    normalized === "seedphrase" ||
    normalized === "recoveryphrase";
}

function auditLogPath(env: NodeJS.ProcessEnv = process.env): string {
  return env["SWEEP_DUST_AUDIT_LOG_PATH"] ?? ".sweep-dust/audit.jsonl";
}

function jobLogPath(env: NodeJS.ProcessEnv = process.env): string {
  return env["SWEEP_DUST_JOB_LOG_PATH"] ?? ".sweep-dust/jobs.jsonl";
}

function statePath(env: NodeJS.ProcessEnv = process.env): string {
  return env["SWEEP_DUST_STATE_PATH"] ?? ".sweep-dust/state.json";
}

function persistentStorePaths(env: NodeJS.ProcessEnv = process.env): PersistentStorePaths {
  return {
    statePath: statePath(env),
    jobLogPath: jobLogPath(env),
    auditLogPath: auditLogPath(env),
    sqlitePath: env["SWEEP_DUST_SQLITE_PATH"] ?? ".sweep-dust/state.sqlite",
  };
}

function requestNow(context: Pick<HttpRequestContext, "nowUnixSeconds">): number {
  return context.nowUnixSeconds ?? Math.floor(Date.now() / 1_000);
}

function previewIntentSecret(
  context: Pick<HttpRequestContext, "previewIntentSecret" | "env" | "runtimeState">,
): string {
  return context.previewIntentSecret ??
    context.runtimeState?.previewIntentSecret ??
    (context.env ?? process.env)["SWEEP_DUST_PREVIEW_INTENT_SECRET"] ??
    processPreviewIntentSecret;
}

function httpExecutionPlanBindingHash(
  plan: SweepPipelineResult["plan"],
  previewSecret: string,
): string {
  const bindingSecret = createHash("sha256")
    .update("sweep-dust-http-execution-plan-v1\0", "utf8")
    .update(previewSecret, "utf8")
    .digest("hex");
  return executionPlanBindingHash(plan, bindingSecret);
}

function previewIntentServerInstanceId(
  context: Pick<HttpRequestContext, "previewIntentServerInstanceId" | "runtimeState">,
): string {
  return context.previewIntentServerInstanceId ??
    context.runtimeState?.previewIntentServerInstanceId ??
    processPreviewIntentServerInstanceId;
}

function httpStatusCode(error: SweepDustError): number {
  if (error.code === "API_TOKEN_INVALID" || error.code === "ORIGIN_NOT_ALLOWED") {
    return 403;
  }
  if (error.code === "RATE_LIMITED") {
    return 429;
  }
  if (
    error.code === "ACTIVE_JOB_EXISTS" ||
    error.code === "IDEMPOTENCY_KEY_CONFLICT" ||
    error.code === "PREVIEW_INTENT_REPLAYED" ||
    error.code === "RECOVERY_NOT_POSSIBLE" ||
    error.code === "STALE_JOB_CANCEL_NOT_ALLOWED"
  ) {
    return 409;
  }
  return 400;
}

function positiveIntegerEnv(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

type ProtectedRouteAuth = "not-enforced" | "api-token" | "ui-session";

function assertApiToken(
  context: Pick<
    HttpRequestContext,
    "apiToken" | "headers" | "runtimeState" | "method" | "path" | "nowUnixSeconds"
  >,
  rotationContext?: HttpRequestContext,
): ProtectedRouteAuth {
  if (!context.apiToken) {
    return "not-enforced";
  }
  const receivedApiToken = context.headers?.["x-sweep-dust-token"];
  const receivedUiSession = cookieValue(context.headers?.["cookie"], "sweep_dust_ui_session");
  const apiTokenAccepted = receivedApiToken !== undefined && constantTimeTokenEqual(receivedApiToken, context.apiToken);
  if (apiTokenAccepted) {
    return "api-token";
  }

  if (receivedUiSession !== undefined && acceptUiSession(context, receivedUiSession)) {
    assertCookiePostOriginAndHost(context);
    refreshUiSessionIdle(context);
    rotateUiSessionWhenDue(context, rotationContext);
    return "ui-session";
  }

  throw new SweepDustError("Invalid or missing Sweep Dust API token", "API_TOKEN_INVALID");
}

function rotateUiSessionWhenDue(
  context: Pick<HttpRequestContext, "runtimeState" | "nowUnixSeconds" | "method" | "path">,
  rotationContext: HttpRequestContext | undefined,
): void {
  const state = context.runtimeState;
  if (
    !rotationContext ||
    context.method !== "POST" ||
    context.path === "/ui/session/rotate" ||
    context.path === "/ui/session/logout" ||
    state?.uiSessionRotateAtUnixSeconds === undefined
  ) {
    return;
  }
  const nowUnixSeconds = context.nowUnixSeconds ?? Math.floor(Date.now() / 1_000);
  if (nowUnixSeconds < state.uiSessionRotateAtUnixSeconds) {
    return;
  }
  pendingUiSessionRotations.set(rotationContext, rotateUiSession(context));
}

function acceptUiSession(
  context: Pick<HttpRequestContext, "runtimeState" | "nowUnixSeconds">,
  receivedUiSession: string,
): boolean {
  const state = context.runtimeState;
  if (
    !state?.uiSessionTokenDigest ||
    state.uiSessionAbsoluteExpiresAtUnixSeconds === undefined ||
    state.uiSessionIdleExpiresAtUnixSeconds === undefined
  ) {
    return false;
  }

  const nowUnixSeconds = context.nowUnixSeconds ?? Math.floor(Date.now() / 1_000);
  if (
    nowUnixSeconds >= state.uiSessionAbsoluteExpiresAtUnixSeconds ||
    nowUnixSeconds >= state.uiSessionIdleExpiresAtUnixSeconds
  ) {
    invalidateUiSession(state);
    return false;
  }

  if (!timingSafeEqual(tokenDigest(receivedUiSession), state.uiSessionTokenDigest)) {
    return false;
  }

  return true;
}

function refreshUiSessionIdle(
  context: Pick<HttpRequestContext, "runtimeState" | "nowUnixSeconds">,
): void {
  const state = context.runtimeState;
  if (state?.uiSessionAbsoluteExpiresAtUnixSeconds === undefined) {
    return;
  }
  const nowUnixSeconds = context.nowUnixSeconds ?? Math.floor(Date.now() / 1_000);
  state.uiSessionIdleExpiresAtUnixSeconds = Math.min(
    state.uiSessionAbsoluteExpiresAtUnixSeconds,
    nowUnixSeconds + uiSessionIdleTtlSeconds,
  );
}

function assertCookiePostOriginAndHost(
  context: Pick<HttpRequestContext, "method" | "headers">,
): void {
  if (context.method !== "POST") {
    return;
  }
  const host = headerValue(context.headers, "host");
  const origin = headerValue(context.headers, "origin");
  if (!host || !origin || !isAllowedLocalHost(host) || !isAllowedLocalOrigin(origin, host)) {
    throw new SweepDustError(
      "Cookie-authenticated POST requires an exact local Origin and Host",
      "ORIGIN_NOT_ALLOWED",
    );
  }
}

function assertUiSessionRouteAuth(auth: ProtectedRouteAuth | undefined): void {
  if (auth !== "ui-session") {
    throw new SweepDustError("A valid UI session is required", "API_TOKEN_INVALID");
  }
}

function constantTimeTokenEqual(received: string, expected: string): boolean {
  const receivedDigest = tokenDigest(received);
  const expectedDigest = tokenDigest(expected);
  return timingSafeEqual(receivedDigest, expectedDigest);
}

function tokenDigest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function assertUiBootstrapTokenShape(token: string): void {
  if (!/^[A-Za-z0-9_-]{43}$/u.test(token)) {
    throw new Error("UI bootstrap token must be a 32-byte base64url value.");
  }
}

function consumeUiBootstrapToken(
  context: Pick<HttpRequestContext, "uiBootstrapToken" | "runtimeState" | "nowUnixSeconds">,
): string {
  const state = context.runtimeState;
  const token = context.uiBootstrapToken;
  const nowUnixSeconds = context.nowUnixSeconds ?? Math.floor(Date.now() / 1_000);
  if (
    !state ||
    !token ||
    !/^[A-Za-z0-9_-]{43}$/u.test(token) ||
    state.uiBootstrapConsumed ||
    !state.uiBootstrapTokenDigest ||
    nowUnixSeconds > state.uiBootstrapExpiresAtUnixSeconds ||
    !timingSafeEqual(tokenDigest(token), state.uiBootstrapTokenDigest)
  ) {
    throw new SweepDustError("Invalid or expired UI bootstrap", "API_TOKEN_INVALID");
  }
  state.uiBootstrapConsumed = true;
  state.uiBootstrapTokenDigest = undefined;
  const uiSessionToken = createUiBootstrapToken();
  state.uiSessionTokenDigest = tokenDigest(uiSessionToken);
  state.uiSessionAbsoluteExpiresAtUnixSeconds = nowUnixSeconds + uiSessionAbsoluteTtlSeconds;
  state.uiSessionIdleExpiresAtUnixSeconds = Math.min(
    state.uiSessionAbsoluteExpiresAtUnixSeconds,
    nowUnixSeconds + uiSessionIdleTtlSeconds,
  );
  state.uiSessionRotateAtUnixSeconds = Math.min(
    state.uiSessionAbsoluteExpiresAtUnixSeconds,
    nowUnixSeconds + uiSessionRotationIntervalSeconds,
  );
  return uiSessionToken;
}

function rotateUiSession(
  context: Pick<HttpRequestContext, "runtimeState" | "nowUnixSeconds">,
): string {
  const state = context.runtimeState;
  if (
    !state?.uiSessionTokenDigest ||
    state.uiSessionAbsoluteExpiresAtUnixSeconds === undefined ||
    state.uiSessionIdleExpiresAtUnixSeconds === undefined
  ) {
    throw new SweepDustError("A valid UI session is required", "API_TOKEN_INVALID");
  }
  const nowUnixSeconds = context.nowUnixSeconds ?? Math.floor(Date.now() / 1_000);
  if (
    nowUnixSeconds >= state.uiSessionAbsoluteExpiresAtUnixSeconds ||
    nowUnixSeconds >= state.uiSessionIdleExpiresAtUnixSeconds
  ) {
    invalidateUiSession(state);
    throw new SweepDustError("A valid UI session is required", "API_TOKEN_INVALID");
  }

  const token = createUiBootstrapToken();
  state.uiSessionTokenDigest = tokenDigest(token);
  state.uiSessionIdleExpiresAtUnixSeconds = Math.min(
    state.uiSessionAbsoluteExpiresAtUnixSeconds,
    nowUnixSeconds + uiSessionIdleTtlSeconds,
  );
  state.uiSessionRotateAtUnixSeconds = Math.min(
    state.uiSessionAbsoluteExpiresAtUnixSeconds,
    nowUnixSeconds + uiSessionRotationIntervalSeconds,
  );
  return token;
}

function invalidateUiSession(state: HttpRuntimeState): void {
  delete state.uiSessionTokenDigest;
  delete state.uiSessionAbsoluteExpiresAtUnixSeconds;
  delete state.uiSessionIdleExpiresAtUnixSeconds;
  delete state.uiSessionRotateAtUnixSeconds;
}

function assertOriginAllowed(context: Pick<HttpRequestContext, "method" | "path" | "headers">): void {
  if (context.method !== "POST" && !(context.method === "GET" && isSensitiveGetPath(context.path))) {
    return;
  }

  const origin = headerValue(context.headers, "origin");
  if (!origin) {
    return;
  }

  if (!isAllowedLocalOrigin(origin, headerValue(context.headers, "host"))) {
    throw new SweepDustError("Origin is not allowed for this local API route", "ORIGIN_NOT_ALLOWED", {
      origin,
    });
  }
}

function assertHostAllowed(context: Pick<HttpRequestContext, "method" | "path" | "headers">): void {
  if (!requiresLocalHost(context.method, context.path)) {
    return;
  }

  const host = headerValue(context.headers, "host");
  if (!host) {
    return;
  }

  if (!isAllowedLocalHost(host)) {
    throw new SweepDustError("Host is not allowed for this local API route", "ORIGIN_NOT_ALLOWED", {
      host,
    });
  }
}

function isAllowedLocalOrigin(origin: string, expectedHost?: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }

  if (
    parsed.protocol !== "http:" ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== "/" ||
    parsed.search ||
    parsed.hash
  ) {
    return false;
  }

  const local = parsed.hostname === "127.0.0.1" ||
    parsed.hostname === "localhost" ||
    parsed.hostname === "[::1]" ||
    parsed.hostname === "::1";
  if (!local || !expectedHost) {
    return local;
  }
  if (!isAllowedLocalHost(expectedHost)) {
    return false;
  }
  try {
    return parsed.host.toLowerCase() === new URL(`http://${expectedHost}`).host.toLowerCase();
  } catch {
    return false;
  }
}

function isAllowedLocalHost(host: string): boolean {
  if (host.includes(",") || host !== host.trim()) {
    return false;
  }

  let parsed: URL;
  try {
    parsed = new URL(`http://${host}`);
  } catch {
    return false;
  }

  if (
    parsed.username ||
    parsed.password ||
    parsed.pathname !== "/" ||
    parsed.search ||
    parsed.hash
  ) {
    return false;
  }

  return parsed.hostname === "127.0.0.1" ||
    parsed.hostname === "localhost" ||
    parsed.hostname === "[::1]" ||
    parsed.hostname === "::1";
}

function headerValue(headers: Record<string, string | undefined> | undefined, name: string): string | undefined {
  if (!headers) {
    return undefined;
  }
  const direct = headers[name];
  if (direct !== undefined) {
    return direct;
  }
  const lowerName = name.toLowerCase();
  const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === lowerName);
  return entry?.[1];
}

function isSensitiveGetPath(path: string): boolean {
  return path === "/agent-wallet/status" ||
    path === "/quote-providers/status" ||
    path === "/metrics" ||
    path === "/ops/snapshot" ||
    path === "/doctor" ||
    path === "/registry" ||
    path === "/jobs" ||
    path === "/jobs/active" ||
    /^\/jobs\/[^/]+(?:\/diagnostics)?$/.test(path) ||
    /^\/sweeps\/[^/]+\/audit$/.test(path) ||
    /^\/skills\/sweep-dust\/preview-jobs\/[^/]+$/.test(path);
}

function requiresLocalHost(method: string, path: string): boolean {
  return path === "/" || path === "/bootstrap" || method === "POST" || (method === "GET" && isSensitiveGetPath(path));
}

function uiSessionCookie(uiSessionToken: string): string {
  return `sweep_dust_ui_session=${encodeURIComponent(uiSessionToken)}; HttpOnly; SameSite=Strict; Path=/`;
}

function expiredUiSessionCookie(): string {
  return "sweep_dust_ui_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT";
}

function cookieValue(cookieHeader: string | undefined, expectedName: string): string | undefined {
  if (!cookieHeader) {
    return undefined;
  }
  for (const part of cookieHeader.split(";")) {
    const [name, ...valueParts] = part.trim().split("=");
    if (name === expectedName) {
      try {
        return decodeURIComponent(valueParts.join("="));
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

function normalizeHeaders(headers: IncomingMessage["headers"]): Record<string, string | undefined> {
  const normalized: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(headers)) {
    normalized[key.toLowerCase()] = Array.isArray(value) ? value.join(", ") : value;
  }
  return normalized;
}

async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  assertJsonBodyContentLength(request.headers["content-length"]);
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  let chunkCount = 0;
  for await (const chunk of request) {
    chunkCount += 1;
    if (chunkCount > 1_024) {
      throw new SweepDustError("JSON body has too many chunks", "INVARIANT_FAILED");
    }
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buffer.byteLength;
    if (totalBytes > maxJsonBodyBytes) {
      throw new SweepDustError("JSON body is too large", "INVARIANT_FAILED", {
        maxJsonBodyBytes,
      });
    }
    chunks.push(buffer);
  }

  let raw: string;
  try {
    raw = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)).trim();
  } catch {
    throw new SweepDustError("JSON body is not valid UTF-8", "INVARIANT_FAILED");
  }
  return readJsonBodyFromString(raw);
}

export function assertJsonRequestHeaders(
  contentType: string | string[] | undefined,
  contentEncoding: string | string[] | undefined,
): void {
  if (
    Array.isArray(contentType) ||
    typeof contentType !== "string" ||
    contentType.split(";", 1)[0]?.trim().toLowerCase() !== "application/json"
  ) {
    throw new SweepDustError("POST requests require Content-Type application/json", "INVARIANT_FAILED");
  }
  if (
    Array.isArray(contentEncoding) ||
    (typeof contentEncoding === "string" && contentEncoding.trim().toLowerCase() !== "identity")
  ) {
    throw new SweepDustError("Compressed JSON request bodies are not supported", "INVARIANT_FAILED");
  }
}

export function assertJsonBodyContentLength(value: string | string[] | undefined): void {
  if (value === undefined) {
    return;
  }
  if (Array.isArray(value) || !/^\d+$/u.test(value)) {
    throw new SweepDustError("Invalid Content-Length header", "INVARIANT_FAILED");
  }
  const contentLength = Number(value);
  if (!Number.isSafeInteger(contentLength)) {
    throw new SweepDustError("Invalid Content-Length header", "INVARIANT_FAILED");
  }
  if (contentLength > maxJsonBodyBytes) {
    throw new SweepDustError("JSON body is too large", "INVARIANT_FAILED", {
      maxJsonBodyBytes,
    });
  }
}

export function readJsonBodyFromString(rawBody: string): unknown {
  const raw = rawBody.trim();
  if (Buffer.byteLength(raw, "utf8") > maxJsonBodyBytes) {
    throw new SweepDustError("JSON body is too large", "INVARIANT_FAILED", {
      maxJsonBodyBytes,
    });
  }
  if (!raw) {
    return {};
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new SweepDustError("Malformed JSON body", "INVARIANT_FAILED");
  }
}

export function writeResponseSafely(response: ServerResponse, json: JsonResponse): boolean {
  if (response.destroyed || response.writableEnded) {
    return false;
  }
  try {
    response.writeHead(json.statusCode, json.headers);
    response.end(json.body);
    return true;
  } catch {
    response.destroy();
    return false;
  }
}

export function handleLocalClientError(socket: {
  destroyed: boolean;
  writable: boolean;
  end(chunk: string): unknown;
  destroy(): unknown;
}): void {
  if (socket.destroyed) {
    return;
  }
  if (!socket.writable) {
    socket.destroy();
    return;
  }
  socket.end(
    "HTTP/1.1 400 Bad Request\r\n" +
    "Connection: close\r\n" +
    "Content-Length: 0\r\n\r\n",
  );
}

function assertRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new SweepDustError("Request body must be a JSON object", "INVARIANT_FAILED");
  }
  return value as Record<string, unknown>;
}

function requiredSweepSettingField(
  record: Record<string, unknown>,
  field: string,
): void {
  if (record[field] === undefined) {
    throw new SweepDustError("Missing required sweep setting", "INVARIANT_FAILED", { field });
  }
}

function booleanField(
  record: Record<string, unknown>,
  field: string,
  fallback: boolean,
): boolean {
  const value = record[field];
  if (value === undefined) {
    return fallback;
  }
  if (typeof value !== "boolean") {
    throw new SweepDustError("Invalid boolean field", "INVARIANT_FAILED", { field });
  }
  return value;
}

function stringField(
  record: Record<string, unknown>,
  field: string,
  fallback: string,
): string {
  const value = record[field];
  if (value === undefined) {
    return fallback;
  }
  if (typeof value !== "string" || value.length === 0) {
    throw new SweepDustError("Invalid string field", "INVARIANT_FAILED", { field });
  }
  return value;
}

function destinationTokenField(record: Record<string, unknown>): "native" {
  requiredSweepSettingField(record, "destinationToken");
  const value = stringField(record, "destinationToken", "").trim().toLowerCase();
  if (value !== "native") {
    throw new SweepDustError("destinationToken must be native for the Agent Wallet MVP", "INVARIANT_FAILED", {
      field: "destinationToken",
      expected: "native",
    });
  }
  return "native";
}

function destinationSymbolField(
  record: Record<string, unknown>,
  field: string,
  destinationChainId: number,
): string {
  requiredSweepSettingField(record, field);
  const value = stringField(record, field, "").trim().toUpperCase();
  const expected = nativeTokenSymbolForChainId(destinationChainId);
  if (value.length === 0 || value !== expected) {
    throw new SweepDustError("destinationSymbol must match the destination chain native token", "INVARIANT_FAILED", {
      field,
      destinationChainId,
      expected,
    });
  }
  return value;
}

function destinationFieldsForSweepMode(
  record: Record<string, unknown>,
  sweepMode: SweepPipelineSettings["sweepMode"],
): { destinationChainId: number; destinationToken: "native"; destinationSymbol: string } | undefined {
  if (sweepMode === "per-chain-native") {
    if (
      record["destinationChainId"] !== undefined ||
      record["destinationToken"] !== undefined ||
      record["destinationSymbol"] !== undefined
    ) {
      throw new SweepDustError("per-chain-native sweep must not include destination fields", "INVARIANT_FAILED", {
        sweepMode,
        fields: ["destinationChainId", "destinationToken", "destinationSymbol"],
      });
    }
    return undefined;
  }

  requiredSweepSettingField(record, "destinationChainId");
  requiredSweepSettingField(record, "destinationToken");
  requiredSweepSettingField(record, "destinationSymbol");
  const destinationChainId = requiredChainIdField(record, "destinationChainId");
  return {
    destinationChainId,
    destinationToken: destinationTokenField(record),
    destinationSymbol: destinationSymbolField(record, "destinationSymbol", destinationChainId),
  };
}

function nativeTokenSymbolForChainId(chainId: number): string {
  const chain = SUPPORTED_CHAINS.find((item) => item.chainId === chainId);
  if (!chain) {
    throw new SweepDustError("Unsupported chain id", "INVARIANT_FAILED", { field: "destinationChainId", chainId });
  }
  return chain.nativeTokenSymbol;
}

function decimalField(
  record: Record<string, unknown>,
  field: string,
  fallback: string,
): string {
  const value = stringField(record, field, fallback);
  if (!isBoundedUnsignedDecimalString(value)) {
    throw new SweepDustError("Invalid decimal field", "INVARIANT_FAILED", {
      field,
      value,
      maxLength: MAX_DECIMAL_STRING_LENGTH,
    });
  }
  return value;
}

function cappedUsdDecimalField(
  record: Record<string, unknown>,
  field: keyof typeof httpUsdSafetyCeilings,
  fallback: string,
): string {
  const value = decimalField(record, field, fallback);
  const hardMaximumUsd = httpUsdSafetyCeilings[field];
  if (compareDecimalStrings(value, hardMaximumUsd) > 0) {
    throw new SweepDustError(
      `${field} exceeds HTTP/UI safety ceiling`,
      "INVARIANT_FAILED",
      { field, hardMaximumUsd },
    );
  }
  return value;
}

function maxFeePerOperationUsdField(record: Record<string, unknown>): string {
  const alias = record["maxFeePerOperationUsd"];
  const legacy = record["maxGasAndFeesUsd"];
  if (alias !== undefined && legacy !== undefined) {
    const aliasValue = cappedUsdDecimalField(
      { maxGasAndFeesUsd: alias },
      "maxGasAndFeesUsd",
      defaultSettings.maxGasAndFeesUsd,
    );
    const legacyValue = cappedUsdDecimalField(record, "maxGasAndFeesUsd", defaultSettings.maxGasAndFeesUsd);
    if (aliasValue !== legacyValue) {
      throw new SweepDustError("Fee cap fields must match when both aliases are supplied", "INVARIANT_FAILED", {
        fields: ["maxFeePerOperationUsd", "maxGasAndFeesUsd"],
      });
    }
    return aliasValue;
  }
  if (alias !== undefined) {
    return cappedUsdDecimalField(
      { maxGasAndFeesUsd: alias },
      "maxGasAndFeesUsd",
      defaultSettings.maxGasAndFeesUsd,
    );
  }
  return cappedUsdDecimalField(record, "maxGasAndFeesUsd", defaultSettings.maxGasAndFeesUsd);
}

function percentField(
  record: Record<string, unknown>,
  field: string,
  fallback: string,
  max: string,
): string {
  const value = decimalField(record, field, fallback);
  if (compareDecimalStrings(value, max) > 0) {
    throw new SweepDustError("Invalid percent field", "INVARIANT_FAILED", {
      field,
      value,
      max,
    });
  }
  return value;
}

function maxSlippagePercentField(
  record: Record<string, unknown>,
  reviewedSlippagePercent: string,
  fallback: string,
): string {
  const value = percentField(record, "maxSlippagePercent", fallback, "10");
  if (compareDecimalStrings(value, reviewedSlippagePercent) < 0) {
    throw new SweepDustError("Invalid percent field", "INVARIANT_FAILED", {
      field: "maxSlippagePercent",
      value,
      min: reviewedSlippagePercent,
    });
  }
  return value;
}

function optionalIdempotencyKeyField(record: Record<string, unknown>): string | undefined {
  const value = record["idempotencyKey"];
  if (value === undefined) {
    return undefined;
  }
  if (
    typeof value !== "string" ||
    !/^[A-Za-z0-9._:-]{8,128}$/.test(value)
  ) {
    throw new SweepDustError("Invalid idempotency key", "INVARIANT_FAILED", {
      field: "idempotencyKey",
    });
  }
  return value;
}

function optionalPreviewIntentTokenField(record: Record<string, unknown>): string | undefined {
  const value = record["previewIntentToken"];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string" || value.length < 16 || value.length > 4096) {
    throw new SweepDustError("Invalid preview intent token", "PREVIEW_INTENT_INVALID", {
      field: "previewIntentToken",
    });
  }
  return value;
}

function optionalPreviewTokenSelectionFields(
  record: Record<string, unknown>,
): { previewTokenSelectionContextId: string; selectedPreviewTokenIds: string[] } | undefined {
  const contextId = record["previewTokenSelectionContextId"];
  const selectedTokenIds = record["selectedPreviewTokenIds"];
  if (contextId === undefined && selectedTokenIds === undefined) {
    return undefined;
  }
  if (
    typeof contextId !== "string"
    || !/^selection-[A-Za-z0-9-]{16,96}$/.test(contextId)
    || !Array.isArray(selectedTokenIds)
    || selectedTokenIds.length === 0
    || selectedTokenIds.length > 512
    || selectedTokenIds.some((item) => typeof item !== "string" || !/^selection-token-[A-Za-z0-9-]{16,96}$/.test(item))
  ) {
    throw new SweepDustError("Invalid Preview token selection", "INVARIANT_FAILED", {
      field: "previewTokenSelectionContextId",
    });
  }
  return {
    previewTokenSelectionContextId: contextId,
    selectedPreviewTokenIds: selectedTokenIds,
  };
}
function optionalTokenFiltersField(
  record: Record<string, unknown>,
  field: "includeTokens" | "ignoreTokens",
): Pick<SweepPipelineSettings, typeof field> | {} {
  const value = record[field];
  if (value === undefined) {
    return {};
  }
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new SweepDustError("Invalid token filter list", "INVARIANT_FAILED", { field });
  }
  return { [field]: normalizeTokenFilters(value as string[], field) } as Pick<SweepPipelineSettings, typeof field>;
}

function requiredChainIdField(
  record: Record<string, unknown>,
  field: string,
): number {
  const value = record[field];
  if (value === undefined) {
    throw new SweepDustError("Missing required sweep setting", "INVARIANT_FAILED", { field });
  }
  if (typeof value !== "number" && typeof value !== "string") {
    throw new SweepDustError("Invalid chain id field", "INVARIANT_FAILED", { field });
  }
  return parseSupportedChainId(value, field);
}

function requiredChainIdsField(
  record: Record<string, unknown>,
  field: string,
): number[] {
  if (record[field] === undefined) {
    throw new SweepDustError("Source chain scope is required", "INVARIANT_FAILED", { field });
  }
  return chainIdsField(record, field, []);
}
function chainIdsField(
  record: Record<string, unknown>,
  field: string,
  fallback: number[],
): number[] {
  const value = record[field];
  if (value === undefined) {
    return [...fallback];
  }
  if (typeof value === "string") {
    return parseSupportedSourceChainSelection(value.split(","), fallback, field);
  }
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.some((item) =>
      typeof item !== "string" && (!Number.isSafeInteger(item) || item <= 0)
    )
  ) {
    throw new SweepDustError("Invalid chain id list field", "INVARIANT_FAILED", { field });
  }
  if (value.some((item) => typeof item === "string")) {
    return parseSupportedSourceChainSelection(
      value.map((item) => typeof item === "string" ? item : String(item)),
      fallback,
      field,
    );
  }
  return [...new Set(value as number[])];
}
