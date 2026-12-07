import { createHash, createHmac, timingSafeEqual } from "node:crypto";

import { tokenFilterKey } from "../config/tokenFilters.js";
import { DEFAULT_MAX_SLIPPAGE_PERCENT, DEFAULT_SLIPPAGE_PERCENT } from "../config/slippage.js";
import { SweepDustError } from "../domain/errors.js";
import type { SweepPlan } from "../domain/types.js";
import type { SweepPreview } from "../output/sweepPresenter.js";
import type { SweepPipelineSettings } from "../service/sweepPipeline.js";

export interface CreatePreviewIntentInput {
  settings: SweepPipelineSettings;
  previewHash?: string;
  tokenRegistryHash?: string;
  executionPlanHash?: string;
  nowUnixSeconds: number;
  secret: string;
  ttlSeconds?: number;
  serverInstanceId?: string;
}

export interface VerifyPreviewIntentInput {
  token: string;
  settings: SweepPipelineSettings;
  tokenRegistryHash?: string;
  executionPlanHash?: string;
  nowUnixSeconds: number;
  secret: string;
  serverInstanceId?: string;
  requireServerInstanceId?: boolean;
  requireExecutionPlanHash?: boolean;
}

export interface PreviewIntent {
  token: string;
  settingsHash: string;
  previewHash?: string;
  tokenRegistryHash?: string;
  executionPlanHash?: string;
  serverInstanceId?: string;
  expiresAtUnixSeconds: number;
}

interface PreviewIntentPayload {
  version: 2;
  settingsHash: string;
  previewHash?: string;
  tokenRegistryHash?: string;
  executionPlanHash?: string;
  serverInstanceId?: string;
  issuedAtUnixSeconds: number;
  expiresAtUnixSeconds: number;
}

const defaultTtlSeconds = 15 * 60;
const maxTtlSeconds = 60 * 60;
const maxClockSkewSeconds = 30;

export function createPreviewIntent(input: CreatePreviewIntentInput): PreviewIntent {
  assertValidCreatePreviewIntentInput(input);
  const settingsHash = previewSettingsHash(input.settings);
  const ttlSeconds = input.ttlSeconds ?? defaultTtlSeconds;
  const payload: PreviewIntentPayload = {
    version: 2,
    settingsHash,
    ...(input.previewHash ? { previewHash: input.previewHash } : {}),
    ...(input.tokenRegistryHash ? { tokenRegistryHash: input.tokenRegistryHash } : {}),
    ...(input.executionPlanHash ? { executionPlanHash: input.executionPlanHash } : {}),
    ...(input.serverInstanceId ? { serverInstanceId: input.serverInstanceId } : {}),
    issuedAtUnixSeconds: input.nowUnixSeconds,
    expiresAtUnixSeconds: input.nowUnixSeconds + ttlSeconds,
  };
  const encodedPayload = encodeBase64Url(JSON.stringify(payload));
  const signature = sign(encodedPayload, input.secret);

  return {
    token: `${encodedPayload}.${signature}`,
    settingsHash,
    ...(payload.previewHash ? { previewHash: payload.previewHash } : {}),
    ...(payload.tokenRegistryHash ? { tokenRegistryHash: payload.tokenRegistryHash } : {}),
    ...(payload.executionPlanHash ? { executionPlanHash: payload.executionPlanHash } : {}),
    ...(payload.serverInstanceId ? { serverInstanceId: payload.serverInstanceId } : {}),
    expiresAtUnixSeconds: payload.expiresAtUnixSeconds,
  };
}

function assertValidCreatePreviewIntentInput(input: CreatePreviewIntentInput): void {
  const ttlSeconds = input.ttlSeconds ?? defaultTtlSeconds;
  if (
    !Number.isSafeInteger(input.nowUnixSeconds) ||
    input.nowUnixSeconds < 0 ||
    !Number.isSafeInteger(ttlSeconds) ||
    ttlSeconds < 1 ||
    ttlSeconds > maxTtlSeconds ||
    !Number.isSafeInteger(input.nowUnixSeconds + ttlSeconds)
  ) {
    throw invalidPreviewIntent();
  }
  if (input.previewHash !== undefined && !isSafeHash(input.previewHash)) {
    throw invalidPreviewIntent();
  }
  if (input.tokenRegistryHash !== undefined && !isSafeHash(input.tokenRegistryHash)) {
    throw invalidPreviewIntent();
  }
  if (input.executionPlanHash !== undefined && !isSafeHash(input.executionPlanHash)) {
    throw invalidPreviewIntent();
  }
  if (input.serverInstanceId !== undefined && !isSafeServerInstanceId(input.serverInstanceId)) {
    throw invalidPreviewIntent();
  }
}

export function verifyPreviewIntent(input: VerifyPreviewIntentInput): PreviewIntent {
  if (!Number.isSafeInteger(input.nowUnixSeconds) || input.nowUnixSeconds < 0) {
    throw invalidPreviewIntent();
  }
  const [encodedPayload, signature, extra] = input.token.split(".");
  if (!encodedPayload || !signature || extra !== undefined) {
    throw invalidPreviewIntent();
  }

  const expectedSignature = sign(encodedPayload, input.secret);
  if (!constantTimeEqual(signature, expectedSignature)) {
    throw invalidPreviewIntent();
  }

  const payload = parsePayload(encodedPayload);
  if (input.nowUnixSeconds + maxClockSkewSeconds < payload.issuedAtUnixSeconds) {
    throw new SweepDustError("Preview intent was issued after the current clock", "PREVIEW_INTENT_INVALID", {
      check: "clock",
    });
  }
  if (payload.expiresAtUnixSeconds <= input.nowUnixSeconds) {
    throw new SweepDustError("Preview intent has expired", "PREVIEW_INTENT_EXPIRED", {
      expiresAtUnixSeconds: payload.expiresAtUnixSeconds,
    });
  }

  const currentHash = previewSettingsHash(input.settings);
  if (payload.settingsHash !== currentHash) {
    throw new SweepDustError("Preview intent does not match submitted sweep settings", "PREVIEW_INTENT_INVALID", {
      expectedSettingsHash: payload.settingsHash,
      receivedSettingsHash: currentHash,
    });
  }

  if (payload.tokenRegistryHash && payload.tokenRegistryHash !== input.tokenRegistryHash) {
    throw new SweepDustError("Preview intent does not match the active token registry", "PREVIEW_INTENT_INVALID", {
      expectedTokenRegistryHash: payload.tokenRegistryHash,
      receivedTokenRegistryHash: input.tokenRegistryHash ?? "missing",
    });
  }

  if (input.requireExecutionPlanHash && !payload.executionPlanHash) {
    throw new SweepDustError("Preview intent is missing its retained execution plan binding", "PREVIEW_INTENT_INVALID", {
      check: "executionPlanHash",
    });
  }

  if (payload.executionPlanHash && payload.executionPlanHash !== input.executionPlanHash) {
    throw new SweepDustError("Preview intent does not match the retained execution plan", "PREVIEW_INTENT_INVALID", {
      check: "executionPlanHash",
    });
  }

  if (input.requireServerInstanceId && !payload.serverInstanceId) {
    throw new SweepDustError("Preview intent does not match this server process", "PREVIEW_INTENT_INVALID", {
      expectedServerInstanceId: input.serverInstanceId ?? "missing",
      receivedServerInstanceId: "missing",
    });
  }

  if (payload.serverInstanceId && payload.serverInstanceId !== input.serverInstanceId) {
    throw new SweepDustError("Preview intent does not match this server process", "PREVIEW_INTENT_INVALID", {
      expectedServerInstanceId: payload.serverInstanceId,
      receivedServerInstanceId: input.serverInstanceId ?? "missing",
    });
  }

  return {
    token: input.token,
    settingsHash: payload.settingsHash,
    ...(payload.previewHash ? { previewHash: payload.previewHash } : {}),
    ...(payload.tokenRegistryHash ? { tokenRegistryHash: payload.tokenRegistryHash } : {}),
    ...(payload.executionPlanHash ? { executionPlanHash: payload.executionPlanHash } : {}),
    ...(payload.serverInstanceId ? { serverInstanceId: payload.serverInstanceId } : {}),
    expiresAtUnixSeconds: payload.expiresAtUnixSeconds,
  };
}

export function previewSettingsHash(settings: SweepPipelineSettings): string {
  const sweepMode = settings.sweepMode;
  if (sweepMode !== "single-destination" && sweepMode !== "per-chain-native") {
    throw new SweepDustError("Preview settings require explicit sweepMode", "INVARIANT_FAILED", {
      field: "sweepMode",
    });
  }
  const normalized = {
    sweepMode,
    sourceChainIds: [...settings.sourceChainIds].sort((a, b) => a - b),
    nativeGasFundingChainIds: Array.from(new Set(settings.nativeGasFundingChainIds ?? [])).sort((a, b) => a - b),
    destinationChainId: sweepMode === "single-destination" ? settings.destinationChainId : null,
    destinationToken: sweepMode === "single-destination"
      ? normalizeDestinationTokenForHash(settings.destinationToken)
      : null,
    destinationSymbol: sweepMode === "single-destination" ? settings.destinationSymbol : null,
    minDustUsdPerToken: settings.minDustUsdPerToken,
    maxDustUsdPerToken: settings.maxDustUsdPerToken,
    minNetProfitUsd: settings.minNetProfitUsd,
    maxTotalSweepUsd: settings.maxTotalSweepUsd,
    maxGasAndFeesUsd: settings.maxGasAndFeesUsd,
    maxTotalFeesUsd: settings.maxTotalFeesUsd ?? null,
    allowUneconomicSwaps: settings.allowUneconomicSwaps === true,
    nativeGasReserveUsd: settings.nativeGasReserveUsd ?? "0.50",
    nativeMinBridgeUsd: settings.nativeMinBridgeUsd ?? "0",
    destinationNativeTargetUsd: settings.destinationNativeTargetUsd ?? "0",
    nativeSweepPercent: settings.nativeSweepPercent ?? "100",
    slippagePercent: settings.slippagePercent ?? settings.maxSlippagePercent ?? DEFAULT_SLIPPAGE_PERCENT,
    maxSlippagePercent: settings.maxSlippagePercent ?? DEFAULT_MAX_SLIPPAGE_PERCENT,
    quoteStrategy: [...(settings.quoteStrategy ?? [])],
    riskMode: settings.riskMode ?? "safe-only",
    includeTokens: [...(settings.includeTokens ?? [])].map(tokenFilterKey).sort(),
    ignoreTokens: [...(settings.ignoreTokens ?? [])].map(tokenFilterKey).sort(),
  } satisfies Record<keyof SweepPipelineSettings, unknown>;
  return createHmac("sha256", "sweep-dust-settings-v1")
    .update(JSON.stringify(normalized))
    .digest("hex");
}

export function previewIntentTokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function previewHash(preview: SweepPreview): string {
  return createHmac("sha256", "sweep-dust-preview-v1")
    .update(JSON.stringify(canonicalExecutionPlanValue(normalizedPreviewForHash(preview))))
    .digest("hex");
}

export function executionPlanBindingHash(plan: SweepPlan, secret: string): string {
  if (secret.trim().length < 16) {
    throw invalidPreviewIntent();
  }
  return createHmac("sha256", secret)
    .update("sweep-dust-execution-plan-v1\0")
    .update(JSON.stringify(canonicalExecutionPlanValue(plan)))
    .digest("hex");
}

function parsePayload(encodedPayload: string): PreviewIntentPayload {
  try {
    const raw = Buffer.from(encodedPayload, "base64url").toString("utf8");
    const parsed = JSON.parse(raw) as Partial<PreviewIntentPayload>;
    if (
      parsed.version !== 2 ||
      typeof parsed.settingsHash !== "string" ||
      typeof parsed.issuedAtUnixSeconds !== "number" ||
      !Number.isSafeInteger(parsed.issuedAtUnixSeconds) ||
      parsed.issuedAtUnixSeconds < 0 ||
      typeof parsed.expiresAtUnixSeconds !== "number" ||
      !Number.isSafeInteger(parsed.expiresAtUnixSeconds) ||
      parsed.expiresAtUnixSeconds <= parsed.issuedAtUnixSeconds ||
      parsed.expiresAtUnixSeconds - parsed.issuedAtUnixSeconds > maxTtlSeconds
    ) {
      throw invalidPreviewIntent();
    }
    if (parsed.previewHash !== undefined && !isSafeHash(parsed.previewHash)) {
      throw invalidPreviewIntent();
    }
    if (parsed.tokenRegistryHash !== undefined && !isSafeHash(parsed.tokenRegistryHash)) {
      throw invalidPreviewIntent();
    }
    if (parsed.executionPlanHash !== undefined && !isSafeHash(parsed.executionPlanHash)) {
      throw invalidPreviewIntent();
    }
    if (parsed.serverInstanceId !== undefined && !isSafeServerInstanceId(parsed.serverInstanceId)) {
      throw invalidPreviewIntent();
    }
    return {
      version: parsed.version,
      settingsHash: parsed.settingsHash,
      ...(parsed.previewHash ? { previewHash: parsed.previewHash } : {}),
      ...(parsed.tokenRegistryHash ? { tokenRegistryHash: parsed.tokenRegistryHash } : {}),
      ...(parsed.executionPlanHash ? { executionPlanHash: parsed.executionPlanHash } : {}),
      ...(parsed.serverInstanceId ? { serverInstanceId: parsed.serverInstanceId } : {}),
      issuedAtUnixSeconds: parsed.issuedAtUnixSeconds,
      expiresAtUnixSeconds: parsed.expiresAtUnixSeconds,
    };
  } catch (error) {
    if (error instanceof SweepDustError) {
      throw error;
    }
    throw invalidPreviewIntent();
  }
}

function canonicalExecutionPlanValue(value: unknown): unknown {
  if (typeof value === "bigint") {
    return { bigint: value.toString() };
  }
  if (Array.isArray(value)) {
    return value.map(canonicalExecutionPlanValue);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, item]) => item !== undefined)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, canonicalExecutionPlanValue(item)]),
    );
  }
  return value;
}

function normalizedPreviewForHash(preview: SweepPreview): unknown {
  return {
    userAccount: preview.userAccount,
    destination: preview.destination,
    policyScope: preview.policyScope,
    totals: preview.totals,
    guardModePolicy: {
      recommendedOutflowLimitUsd: preview.guardModePolicy.recommendedOutflowLimitUsd,
      tokenRecipientAllowlistAddress: preview.guardModePolicy.tokenRecipientAllowlistAddress,
      policyTtlSeconds: preview.guardModePolicy.policyTtlSeconds,
      validUntilUnixSeconds: preview.guardModePolicy.validUntilUnixSeconds,
      executableProvider: preview.guardModePolicy.executableProvider,
      executionProvider: preview.guardModePolicy.executionProvider,
      serviceFee: preview.guardModePolicy.serviceFee,
    },
    executionGroups: preview.executionGroups ?? [],
    scanCoverage: preview.scanCoverage,
    steps: preview.steps.map(publicPreviewStepForHash),
    skipped: preview.skipped,
  };
}

function publicPreviewStepForHash(step: SweepPreview["steps"][number]): unknown {
  const reviewed: Partial<SweepPreview["steps"][number]> = { ...step };
  delete reviewed.quoteId;
  delete reviewed.raw;
  return reviewed;
}

function normalizeDestinationTokenForHash(destinationToken: string | undefined): string {
  if (destinationToken === undefined) {
    return "native";
  }
  const trimmed = destinationToken.trim();
  if (trimmed === "" || trimmed.toLowerCase() === "native") {
    return "native";
  }
  if (/^0x[0-9a-fA-F]{40}$/u.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  return trimmed.toUpperCase();
}

function isSafeHash(value: string): boolean {
  return /^[a-f0-9]{64}$/.test(value);
}

function isSafeServerInstanceId(value: string): boolean {
  return /^[0-9a-fA-F-]{16,64}$/.test(value);
}

function sign(encodedPayload: string, secret: string): string {
  return createHmac("sha256", secret).update(encodedPayload).digest("base64url");
}

function encodeBase64Url(value: string): string {
  return Buffer.from(value, "utf8").toString("base64url");
}

function constantTimeEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left, "utf8");
  const rightBuffer = Buffer.from(right, "utf8");
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

function invalidPreviewIntent(): SweepDustError {
  return new SweepDustError("Preview intent token is invalid", "PREVIEW_INTENT_INVALID");
}
