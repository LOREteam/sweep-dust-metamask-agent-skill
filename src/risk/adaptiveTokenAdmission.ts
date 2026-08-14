import { createHash } from "node:crypto";
import { existsSync } from "node:fs";

import { SUPPORTED_CHAIN_IDS } from "../config/supportedChains.js";
import { SweepDustError } from "../domain/errors.js";
import { linkedTimeoutAbort, waitForAbortableDelay } from "../domain/abort.js";
import { readBoundedJsonResponse } from "../security/boundedHttp.js";
import type { HexAddress, RiskLevel, TokenMetadata } from "../domain/types.js";
import { isBoundedUnsignedDecimalString } from "../domain/decimal.js";
import { containsUnsafeLogText } from "../security/redaction.js";
import type { RiskTokenEntry } from "./riskEngine.js";
import {
  goPlusTokenRiskEvidenceKey,
  goPlusTokenRiskSourceFingerprint,
  type GoPlusTokenRiskEvidence,
} from "./tokenSafetyFeed.js";
import {
  hasCompleteGoPlusTokenRisk,
  hasUnsafeGoPlusOwnerOrControlRisk,
  isEnabledGoPlusRiskFlag,
  parseGoPlusTaxBps,
} from "./goPlusTokenRisk.js";
import { readBoundedJsonFile } from "../storage/boundedFile.js";

const evmAddressPattern = /^0x[0-9a-fA-F]{40}$/;
const maxTaxBps = 100;
const externalLookupConsent = "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS";
const defaultDexScreenerBaseUrl = "https://api.dexscreener.com/";
const defaultGeckoTerminalBaseUrl = "https://api.geckoterminal.com/api/v2/";
const defaultGoPlusBaseUrl = "https://api.gopluslabs.io/api/v1/";
const defaultHoneypotIsBaseUrl = "https://api.honeypot.is/";
const defaultTimeoutMs = 8_000;
const maxTimeoutMs = 30_000;
const defaultRetryDelayMs = 1_500;
const maxRetryDelayMs = 5_000;
const maxProviderAttempts = 3;
const dexScreenerChainSlugs = new Map<number, string>([
  [1, "ethereum"],
  [10, "optimism"],
  [56, "bsc"],
  [137, "polygon"],
  [42161, "arbitrum"],
  [43114, "avalanche"],
  [42220, "celo"],
  [8453, "base"],
  [59144, "linea"],
]);
const geckoTerminalNetworks = new Map<number, string>([
  [1, "eth"],
  [10, "optimism"],
  [56, "bsc"],
  [137, "polygon_pos"],
  [42161, "arbitrum"],
  [43114, "avax"],
  [42220, "celo"],
  [8453, "base"],
  [59144, "linea"],
]);
const honeypotIsSupportedChains = new Set([1, 56, 8453]);
const unsafeExecutionKeys = new Set([
  "authorization",
  "authorizationlist",
  "calldata",
  "call",
  "calls",
  "data",
  "permit",
  "pollingid",
  "quoteid",
  "recipient",
  "spender",
  "target",
  "to",
  "transaction",
  "transactionrequest",
  "tx",
  "useroperation",
  "value",
]);

export interface AdaptiveAdmissionLoadResult {
  configured: boolean;
  required: boolean;
  entries: RiskTokenEntry[];
}

export interface AdaptiveAdmissionProviderResponse {
  ok: boolean;
  status: number;
  text: () => Promise<string>;
}

export type FetchAdaptiveAdmissionProvider = (
  url: string,
  init: { signal?: AbortSignal; headers?: Record<string, string>; redirect?: RequestRedirect },
) => Promise<AdaptiveAdmissionProviderResponse>;

export type AdaptiveAdmissionRetryDelay = (
  delayMs: number,
  signal: AbortSignal | undefined,
) => Promise<void>;

export interface LoadAdaptiveTokenAdmissionOptions {
  tokenCandidates?: TokenMetadata[];
  fetchProviderEvidence?: FetchAdaptiveAdmissionProvider;
  previewCache?: AdaptiveAdmissionPreviewTtlCache;
  cacheTtlMs?: number;
  cacheSourceVersion?: string;
  now?: () => number;
  waitForRetryDelay?: AdaptiveAdmissionRetryDelay;
  abortSignal?: AbortSignal;
  goPlusEvidenceByToken?: ReadonlyMap<string, GoPlusTokenRiskEvidence>;
}

export class AdaptiveAdmissionPreviewTtlCache {
  private readonly entries = new Map<string, {
    expiresAtMs: number;
    value: Promise<RiskTokenEntry | undefined>;
  }>();
  private lastSeenNowMs: number | undefined;

  constructor(private readonly maxEntries = 1_024) {
    if (!Number.isSafeInteger(maxEntries) || maxEntries < 1 || maxEntries > 5_000) {
      throw new SweepDustError("Adaptive admission Preview cache size is invalid", "INVARIANT_FAILED", {
        field: "maxEntries",
      });
    }
  }

  get(key: string, nowMs: number): Promise<RiskTokenEntry | undefined> | undefined {
    this.observeNow(nowMs);
    const entry = this.entries.get(key);
    if (!entry || entry.expiresAtMs <= nowMs) {
      this.entries.delete(key);
      return undefined;
    }
    return entry.value;
  }

  set(
    key: string,
    value: Promise<RiskTokenEntry | undefined>,
    expiresAtMs: number,
    nowMs: number,
  ): void {
    this.observeNow(nowMs);
    for (const [entryKey, entry] of this.entries) {
      if (entry.expiresAtMs <= nowMs) {
        this.entries.delete(entryKey);
      }
    }
    this.entries.delete(key);
    while (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value as string | undefined;
      if (!oldestKey) {
        break;
      }
      this.entries.delete(oldestKey);
    }
    this.entries.set(key, { expiresAtMs, value });
  }

  delete(key: string, value: Promise<RiskTokenEntry | undefined>): void {
    if (this.entries.get(key)?.value === value) {
      this.entries.delete(key);
    }
  }

  private observeNow(nowMs: number): void {
    if (this.lastSeenNowMs !== undefined && nowMs < this.lastSeenNowMs) {
      this.entries.clear();
    }
    this.lastSeenNowMs = nowMs;
  }
}

const maxAdaptiveAdmissionFileBytes = 4 * 1024 * 1024;

interface AdaptiveSecurityEvidence {
  coverageComplete?: boolean;
  sellable: boolean;
  honeypot: boolean;
  blacklisted: boolean;
  paused: boolean;
  frozen: boolean;
  proxy: boolean;
  ownerRisk: boolean;
  ownerCanMint: boolean;
  ownerCanChangeFees: boolean;
  ownerCanChangeBlacklist: boolean;
  sanctionsRisk: boolean;
  buyTaxBps: number;
  sellTaxBps: number;
}

type GoPlusSecurityLookup =
  | { evidence: AdaptiveSecurityEvidence }
  | { unavailableReason: string };

export async function loadAdaptiveTokenAdmissionFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  options: LoadAdaptiveTokenAdmissionOptions = {},
): Promise<AdaptiveAdmissionLoadResult> {
  const feedPath = env["SWEEP_DUST_ADAPTIVE_ADMISSION_PATH"]?.trim();
  const required = booleanEnv(env["SWEEP_DUST_ADAPTIVE_ADMISSION_REQUIRED"]);
  const autoEnabled = booleanEnv(env["SWEEP_DUST_ADAPTIVE_ADMISSION_AUTO"]);
  const entries: RiskTokenEntry[] = [];
  if (!feedPath) {
    if (autoEnabled) {
      entries.push(...await collectAdaptiveAdmissionEntries(env, options));
    }
    return { configured: autoEnabled, required, entries };
  }
  if (!existsSync(feedPath)) {
    throw new SweepDustError("Adaptive token admission file does not exist", "INVARIANT_FAILED", {
      env: "SWEEP_DUST_ADAPTIVE_ADMISSION_PATH",
    });
  }
  entries.push(...parseAdaptiveTokenAdmissionFeed(readBoundedJsonFile(feedPath, {
    maxBytes: maxAdaptiveAdmissionFileBytes,
    description: "Adaptive token admission file",
  })));
  if (autoEnabled) {
    entries.push(...await collectAdaptiveAdmissionEntries(env, options));
  }
  return {
    configured: true,
    required: true,
    entries: dedupeRiskEntries(entries),
  };
}

export function parseAdaptiveTokenAdmissionFeed(value: unknown): RiskTokenEntry[] {
  rejectExecutionShapedFields(value);
  const entries = Array.isArray(value)
    ? value
    : isRecord(value) && Array.isArray(value["admissions"])
    ? value["admissions"]
    : undefined;
  if (!entries) {
    throw invalidAdmissionEntry("Adaptive token admission feed must be an array or { admissions: [] }", value);
  }
  return entries.map((entry) => admissionEntryToRiskEntry(entry));
}

function admissionEntryToRiskEntry(entry: unknown): RiskTokenEntry {
  if (!isRecord(entry)) {
    throw invalidAdmissionEntry("Invalid adaptive token admission entry", entry);
  }
  const chainId = entry["chainId"];
  const token = entry["token"];
  const metadataVerified = entry["metadataVerified"];
  const liquidityUsd = entry["liquidityUsd"];
  const sellable = entry["sellable"];
  const buyTaxBps = optionalTaxBps(entry["buyTaxBps"]);
  const sellTaxBps = optionalTaxBps(entry["sellTaxBps"]);
  const riskFlags = [
    "honeypot",
    "blacklisted",
    "paused",
    "frozen",
    "proxy",
    "ownerRisk",
    "ownerCanMint",
    "ownerCanChangeFees",
    "ownerCanChangeBlacklist",
    "sanctionsRisk",
  ];
  if (
    typeof chainId !== "number" ||
    !Number.isSafeInteger(chainId) ||
    !SUPPORTED_CHAIN_IDS.includes(chainId) ||
    typeof token !== "string" ||
    !evmAddressPattern.test(token) ||
    metadataVerified !== true ||
    typeof liquidityUsd !== "string" ||
    !isPositiveDecimal(liquidityUsd) ||
    sellable !== true ||
    !Number.isSafeInteger(buyTaxBps) ||
    !Number.isSafeInteger(sellTaxBps) ||
    buyTaxBps > maxTaxBps ||
    sellTaxBps > maxTaxBps ||
    riskFlags.some((flag) => entry[flag] !== false)
  ) {
    throw invalidAdmissionEntry("Invalid adaptive token admission entry", entry);
  }
  const reasons = safeReasons(entry["reasons"]) ?? [
    "Adaptive admission: metadata, liquidity, and sellability verified",
  ];
  return {
    chainId,
    token: token.toLowerCase() as HexAddress,
    level: "safe",
    reasons,
    executableByDefault: true,
  };
}

function optionalTaxBps(value: unknown): number {
  return value === undefined
    ? 0
    : typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 10_000
    ? value
    : Number.NaN;
}

function safeReasons(value: unknown): string[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > 5 ||
    !value.every((item) =>
      typeof item === "string" &&
      item.trim().length > 0 &&
      item.length <= 160 &&
      !item.includes("<") &&
      !item.includes(">") &&
      !containsUnsafeLogText(item)
    )
  ) {
    throw invalidAdmissionEntry("Invalid adaptive token admission reasons", value);
  }
  return [...value];
}

function booleanEnv(value: string | undefined): boolean {
  return value?.trim().toLowerCase() === "true";
}

function enabledByDefault(value: string | undefined): boolean {
  return value === undefined || value.trim() === "" ? true : booleanEnv(value);
}

async function collectAdaptiveAdmissionEntries(
  env: NodeJS.ProcessEnv,
  options: LoadAdaptiveTokenAdmissionOptions,
): Promise<RiskTokenEntry[]> {
  if (env["SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT"] !== externalLookupConsent) {
    throw new SweepDustError(
      `Adaptive token admission auto-lookup requires SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT=${externalLookupConsent}`,
      "INVARIANT_FAILED",
      { env: "SWEEP_DUST_ADAPTIVE_ADMISSION_EXTERNAL_LOOKUP_CONSENT" },
    );
  }
  const hasInjectedProviderTransport = options.fetchProviderEvidence !== undefined;
  const fetchProviderEvidence = options.fetchProviderEvidence ?? fetchWithTimeout;
  const tokenCandidates = uniqueTokenCandidates(options.tokenCandidates ?? []);
  const dexScreenerBaseUrl = providerBaseUrl(
    env["SWEEP_DUST_DEXSCREENER_BASE_URL"],
    defaultDexScreenerBaseUrl,
    "SWEEP_DUST_DEXSCREENER_BASE_URL",
    hasInjectedProviderTransport,
  );
  const geckoTerminalBaseUrl = providerBaseUrl(
    env["SWEEP_DUST_GECKOTERMINAL_BASE_URL"],
    defaultGeckoTerminalBaseUrl,
    "SWEEP_DUST_GECKOTERMINAL_BASE_URL",
    hasInjectedProviderTransport,
  );
  const goPlusBaseUrl = providerBaseUrl(
    env["SWEEP_DUST_GOPLUS_BASE_URL"],
    defaultGoPlusBaseUrl,
    "SWEEP_DUST_GOPLUS_BASE_URL",
    hasInjectedProviderTransport,
  );
  const honeypotIsBaseUrl = providerBaseUrl(
    env["SWEEP_DUST_ADAPTIVE_ADMISSION_HONEYPOT_IS_BASE_URL"],
    defaultHoneypotIsBaseUrl,
    "SWEEP_DUST_ADAPTIVE_ADMISSION_HONEYPOT_IS_BASE_URL",
    hasInjectedProviderTransport,
  );
  const honeypotIsEnabled = enabledByDefault(env["SWEEP_DUST_ADAPTIVE_ADMISSION_HONEYPOT_IS_ENABLED"]);
  const reviewedSecurityEvidenceUrl = reviewedSecurityEvidenceUrlFromEnv(env, hasInjectedProviderTransport);
  const reviewedSecurityEvidence = reviewedSecurityEvidenceByTokenFromEnv(env);
  const timeoutMs = timeoutMsFromEnv(env);
  const retryDelayMs = retryDelayMsFromEnv(env);
  const concurrency = adaptiveAdmissionConcurrencyFromEnv(env);
  const goPlusApiToken = env["SWEEP_DUST_GOPLUS_API_TOKEN"]?.trim();
  const goPlusEvidenceSourceFingerprint = goPlusTokenRiskSourceFingerprint(
    env,
    hasInjectedProviderTransport,
  );
  const providerOptions = {
    dexScreenerBaseUrl,
    geckoTerminalBaseUrl,
    goPlusBaseUrl,
    ...(goPlusApiToken ? { goPlusApiToken } : {}),
    honeypotIsBaseUrl,
    honeypotIsEnabled,
    fetchProviderEvidence,
    reviewedSecurityEvidence,
    ...(reviewedSecurityEvidenceUrl ? { reviewedSecurityEvidenceUrl } : {}),
    timeoutMs,
    retryDelayMs,
    waitForRetryDelay: options.waitForRetryDelay ?? adaptiveAdmissionRetryDelay,
    ...(options.goPlusEvidenceByToken
      ? { goPlusEvidenceByToken: options.goPlusEvidenceByToken }
      : {}),
    goPlusEvidenceSourceFingerprint,
    ...(options.abortSignal ? { abortSignal: options.abortSignal } : {}),
  };
  const cacheTtlMs = adaptiveAdmissionPreviewCacheTtlMs(options.cacheTtlMs);
  const now = options.now ?? Date.now;
  const sourceFingerprint = adaptiveAdmissionSourceFingerprint({
    sourceVersion: adaptiveAdmissionCacheSourceVersion(options.cacheSourceVersion),
    dexScreenerBaseUrl,
    geckoTerminalBaseUrl,
    goPlusBaseUrl,
    honeypotIsBaseUrl,
    honeypotIsEnabled,
    ...(goPlusApiToken ? { goPlusApiToken } : {}),
    reviewedSecurityEvidence,
    ...(reviewedSecurityEvidenceUrl ? { reviewedSecurityEvidenceUrl } : {}),
  });
  const evidenceByToken = await mapWithConcurrency(tokenCandidates, concurrency, (token) => {
    const sharedGoPlusEvidence = reusableGoPlusEvidence(
      token,
      options.goPlusEvidenceByToken,
      goPlusEvidenceSourceFingerprint,
    );
    const cacheKey = `${sourceFingerprint}:${sharedGoPlusEvidence?.evidenceFingerprint ?? "no-shared-goplus"}:${tokenEvidenceKey(token)}:${token.symbol}:${token.decimals}`;
    const cached = options.previewCache?.get(cacheKey, now());
    if (cached) {
      return cached;
    }
    const pending = collectTokenAdmissionEvidence(token, providerOptions);
    options.previewCache?.set(cacheKey, pending, now() + cacheTtlMs, now());
    void pending.catch(() => options.previewCache?.delete(cacheKey, pending));
    return pending;
  });
  return evidenceByToken.filter((evidence): evidence is RiskTokenEntry => evidence !== undefined);
}

function adaptiveAdmissionPreviewCacheTtlMs(value: number | undefined): number {
  if (value === undefined) {
    return 60_000;
  }
  if (!Number.isSafeInteger(value) || value < 1 || value > 300_000) {
    throw new SweepDustError("Adaptive admission Preview cache TTL is invalid", "INVARIANT_FAILED", {
      field: "cacheTtlMs",
    });
  }
  return value;
}

function adaptiveAdmissionCacheSourceVersion(value: string | undefined): string {
  const version = value ?? "adaptive-admission-v1";
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(version)) {
    throw new SweepDustError("Adaptive admission cache source version is invalid", "INVARIANT_FAILED", {
      field: "cacheSourceVersion",
    });
  }
  return version;
}

function adaptiveAdmissionSourceFingerprint(input: {
  sourceVersion: string;
  dexScreenerBaseUrl: URL;
  geckoTerminalBaseUrl: URL;
  goPlusBaseUrl: URL;
  honeypotIsBaseUrl: URL;
  honeypotIsEnabled: boolean;
  goPlusApiToken?: string;
  reviewedSecurityEvidence: Map<string, AdaptiveSecurityEvidence>;
  reviewedSecurityEvidenceUrl?: URL;
}): string {
  const reviewedSecurityEvidence = [...input.reviewedSecurityEvidence.entries()]
    .sort(([left], [right]) => left.localeCompare(right));
  return createHash("sha256").update(JSON.stringify({
    sourceVersion: input.sourceVersion,
    dexScreenerBaseUrl: input.dexScreenerBaseUrl.toString(),
    geckoTerminalBaseUrl: input.geckoTerminalBaseUrl.toString(),
    goPlusBaseUrl: input.goPlusBaseUrl.toString(),
    honeypotIsBaseUrl: input.honeypotIsBaseUrl.toString(),
    honeypotIsEnabled: input.honeypotIsEnabled,
    goPlusApiTokenSha256: input.goPlusApiToken
      ? createHash("sha256").update(input.goPlusApiToken).digest("hex")
      : null,
    reviewedSecurityEvidence,
    reviewedSecurityEvidenceUrl: input.reviewedSecurityEvidenceUrl?.toString() ?? null,
  })).digest("hex");
}

async function mapWithConcurrency<Input, Output>(
  items: Input[],
  concurrency: number,
  mapper: (item: Input) => Promise<Output>,
): Promise<Output[]> {
  const results = new Array<Output>(items.length);
  let nextIndex = 0;
  const worker = async () => {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await mapper(items[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}

function adaptiveAdmissionConcurrencyFromEnv(env: NodeJS.ProcessEnv): number {
  const raw = env["SWEEP_DUST_ADAPTIVE_ADMISSION_CONCURRENCY"]?.trim();
  if (!raw) {
    return 4;
  }
  if (!/^[1-4]$/.test(raw)) {
    throw new SweepDustError(
      "SWEEP_DUST_ADAPTIVE_ADMISSION_CONCURRENCY must be an integer from 1 to 4",
      "INVARIANT_FAILED",
      { env: "SWEEP_DUST_ADAPTIVE_ADMISSION_CONCURRENCY" },
    );
  }
  return Number(raw);
}

async function collectTokenAdmissionEvidence(
  token: TokenMetadata,
  options: {
    dexScreenerBaseUrl: URL;
    geckoTerminalBaseUrl: URL;
    goPlusBaseUrl: URL;
    goPlusApiToken?: string;
    honeypotIsBaseUrl: URL;
    honeypotIsEnabled: boolean;
    fetchProviderEvidence: FetchAdaptiveAdmissionProvider;
    reviewedSecurityEvidence: Map<string, AdaptiveSecurityEvidence>;
    reviewedSecurityEvidenceUrl?: URL;
    timeoutMs: number;
    retryDelayMs: number;
    waitForRetryDelay: AdaptiveAdmissionRetryDelay;
    goPlusEvidenceByToken?: ReadonlyMap<string, GoPlusTokenRiskEvidence>;
    goPlusEvidenceSourceFingerprint: string;
    abortSignal?: AbortSignal;
  },
): Promise<RiskTokenEntry | undefined> {
  assertAdaptiveAdmissionNotCancelled(options.abortSignal);
  const dexScreenerChainSlug = dexScreenerChainSlugs.get(token.chainId);
  const geckoTerminalNetwork = geckoTerminalNetworks.get(token.chainId);
  if (!dexScreenerChainSlug && !geckoTerminalNetwork) {
    return adaptiveAdmissionWarning(token, "unknown", "Adaptive admission warning: provider lookup is unsupported for this chain");
  }
  const sharedGoPlusEvidence = reusableGoPlusEvidence(
    token,
    options.goPlusEvidenceByToken,
    options.goPlusEvidenceSourceFingerprint,
  );
  const liquidityPromise = (async () => {
    const liquidityResponse = dexScreenerChainSlug
      ? await fetchDexScreenerTokenPairs(token, dexScreenerChainSlug, options)
      : undefined;
    return liquidityResponse ?? (
      geckoTerminalNetwork ? await fetchGeckoTerminalTokenPools(token, geckoTerminalNetwork, options) : undefined
    );
  })();
  const securityPromise = (async () => {
    const goPlusSecurity = sharedGoPlusEvidence
      ? { evidence: adaptiveSecurityEvidenceFromGoPlus(sharedGoPlusEvidence) }
      : await fetchGoPlusTokenSecurity(token, options);
    const security = goPlusSecurity && "evidence" in goPlusSecurity
      ? goPlusSecurity.evidence
      : options.reviewedSecurityEvidence.get(tokenEvidenceKey(token))
        ?? await fetchHoneypotIsSecurityEvidence(token, options)
        ?? await fetchRemoteReviewedSecurityEvidence(token, options);
    return { goPlusSecurity, security };
  })();
  const [fallbackLiquidityResponse, { goPlusSecurity, security }] = await Promise.all([
    liquidityPromise,
    securityPromise,
  ]);
  if (!security) {
    return adaptiveAdmissionWarning(
      token,
      "unknown",
      goPlusSecurity && "unavailableReason" in goPlusSecurity
        ? goPlusSecurity.unavailableReason
        : "Adaptive admission warning: GoPlus security evidence is unavailable; quote and simulation required",
    );
  }
  const securityBlocker = adaptiveAdmissionSecurityBlocker(security);
  if (securityBlocker) {
    return securityBlocker.executionEligibility === "HARD_BLOCKED"
      ? adaptiveAdmissionHardBlock(token, securityBlocker.level, securityBlocker.reason)
      : adaptiveAdmissionWarning(token, securityBlocker.level, securityBlocker.reason);
  }
  if (!fallbackLiquidityResponse) {
    return adaptiveAdmissionWarning(
      token,
      "unknown",
      "Adaptive admission warning: liquidity evidence is unavailable; quote and simulation required",
    );
  }
  return {
    chainId: token.chainId,
    token: token.token,
    level: "safe",
    reasons: ["Adaptive admission: metadata, liquidity, and sellability verified"],
    executableByDefault: true,
  };
}

function reusableGoPlusEvidence(
  token: TokenMetadata,
  evidenceByToken: ReadonlyMap<string, GoPlusTokenRiskEvidence> | undefined,
  expectedSourceFingerprint: string,
): GoPlusTokenRiskEvidence | undefined {
  const evidence = evidenceByToken?.get(goPlusTokenRiskEvidenceKey(token.chainId, token.token));
  if (
    !evidence ||
    evidence.chainId !== token.chainId ||
    evidence.token.toLowerCase() !== token.token.toLowerCase() ||
    evidence.sourceFingerprint !== expectedSourceFingerprint ||
    !/^[0-9a-f]{64}$/u.test(evidence.sourceFingerprint) ||
    !/^[0-9a-f]{64}$/u.test(evidence.evidenceFingerprint) ||
    ![
      evidence.honeypot,
      evidence.cannotSellAll,
      evidence.blacklisted,
      evidence.proxy,
      evidence.mintable,
      evidence.ownerRisk,
      evidence.slippageModifiable,
      evidence.personalSlippageModifiable,
    ].every((value) => typeof value === "boolean") ||
    ![evidence.buyTaxBps, evidence.sellTaxBps].every((value) =>
      Number.isSafeInteger(value) && value >= 0 && value <= 10_000
    )
  ) {
    return undefined;
  }
  return evidence;
}

function adaptiveSecurityEvidenceFromGoPlus(
  evidence: GoPlusTokenRiskEvidence,
): AdaptiveSecurityEvidence {
  return {
    sellable: true,
    honeypot: evidence.honeypot || evidence.cannotSellAll,
    blacklisted: evidence.blacklisted,
    paused: false,
    frozen: false,
    proxy: evidence.proxy,
    ownerRisk: evidence.ownerRisk,
    ownerCanMint: evidence.mintable,
    ownerCanChangeFees: evidence.slippageModifiable || evidence.personalSlippageModifiable,
    ownerCanChangeBlacklist: false,
    sanctionsRisk: false,
    buyTaxBps: evidence.buyTaxBps,
    sellTaxBps: evidence.sellTaxBps,
  };
}

function adaptiveAdmissionHardBlock(
  token: TokenMetadata,
  level: Exclude<RiskLevel, "safe">,
  reason: string,
): Exclude<RiskTokenEntry, string> {
  return {
    chainId: token.chainId,
    token: token.token,
    level,
    reasons: [reason],
    executableByDefault: false,
  };
}

function adaptiveAdmissionWarning(
  token: TokenMetadata,
  level: Exclude<RiskLevel, "safe">,
  reason: string,
): Exclude<RiskTokenEntry, string> {
  return {
    chainId: token.chainId,
    token: token.token,
    level,
    reasons: [reason],
    executableByDefault: true,
    executionEligibility: "AUTO_ELIGIBLE",
  };
}

function adaptiveAdmissionSecurityBlocker(
  security: AdaptiveSecurityEvidence,
): { level: "suspicious" | "unsellable"; reason: string; executionEligibility: "AUTO_ELIGIBLE" | "HARD_BLOCKED" } | undefined {
  if (security.honeypot) {
    return {
      level: "unsellable",
      reason: "Adaptive admission blocked: GoPlus reports honeypot or cannot-sell risk",
      executionEligibility: "HARD_BLOCKED",
    };
  }
  if (!security.sellable) {
    return {
      level: "unsellable",
      reason: "Adaptive admission blocked: security evidence reports cannot-sell risk",
      executionEligibility: "HARD_BLOCKED",
    };
  }
  if (security.blacklisted) {
    return {
      level: "unsellable",
      reason: "Adaptive admission blocked: GoPlus reports blacklist risk",
      executionEligibility: "HARD_BLOCKED",
    };
  }
  if (security.paused || security.frozen) {
    return {
      level: "unsellable",
      reason: "Adaptive admission blocked: security evidence reports paused or frozen token risk",
      executionEligibility: "HARD_BLOCKED",
    };
  }
  if (security.sanctionsRisk) {
    return {
      level: "unsellable",
      reason: "Adaptive admission blocked: security evidence reports sanctions risk",
      executionEligibility: "HARD_BLOCKED",
    };
  }
  if (security.coverageComplete === false) {
    return {
      level: "suspicious",
      reason: "Adaptive admission warning: Honeypot fallback lacks owner, mint, and mutable-fee coverage",
      executionEligibility: "AUTO_ELIGIBLE",
    };
  }
  if (security.proxy) {
    return { level: "suspicious", reason: "Adaptive admission blocked: GoPlus reports proxy risk", executionEligibility: "HARD_BLOCKED" };
  }
  if (security.ownerRisk) {
    return {
      level: "suspicious",
      reason: "Adaptive admission blocked: security evidence reports owner risk",
      executionEligibility: "HARD_BLOCKED",
    };
  }
  if (security.ownerCanMint) {
    return { level: "suspicious", reason: "Adaptive admission blocked: GoPlus reports owner mint risk", executionEligibility: "HARD_BLOCKED" };
  }
  if (security.ownerCanChangeFees) {
    return { level: "suspicious", reason: "Adaptive admission blocked: GoPlus reports mutable fee risk", executionEligibility: "HARD_BLOCKED" };
  }
  if (security.ownerCanChangeBlacklist) {
    return {
      level: "suspicious",
      reason: "Adaptive admission blocked: security evidence reports mutable blacklist risk",
      executionEligibility: "HARD_BLOCKED",
    };
  }
  if (security.buyTaxBps > maxTaxBps || security.sellTaxBps > maxTaxBps) {
    return {
      level: "suspicious",
      reason: "Adaptive admission blocked: GoPlus reports token tax above policy",
      executionEligibility: "HARD_BLOCKED",
    };
  }
  return undefined;
}

async function fetchDexScreenerTokenPairs(
  token: TokenMetadata,
  chainSlug: string,
  options: {
    dexScreenerBaseUrl: URL;
    fetchProviderEvidence: FetchAdaptiveAdmissionProvider;
    timeoutMs: number;
    retryDelayMs: number;
    waitForRetryDelay: AdaptiveAdmissionRetryDelay;
    abortSignal?: AbortSignal;
  },
): Promise<{ liquidityUsd: number } | undefined> {
  const url = new URL(`token-pairs/v1/${chainSlug}/${token.token}`, options.dexScreenerBaseUrl);
  const value = await fetchJson(url, options.fetchProviderEvidence, options.timeoutMs, {}, options.retryDelayMs, options.abortSignal, options.waitForRetryDelay);
  if (!Array.isArray(value)) {
    return undefined;
  }
  const matchingPairs = value.filter((entry) =>
    isRecord(entry) &&
    (dexScreenerTokenSideMatches(entry["baseToken"], token) || dexScreenerTokenSideMatches(entry["quoteToken"], token))
  );
  const liquidityUsd = Math.max(...matchingPairs.map(pairLiquidityUsd).filter((value) => value > 0), 0);
  return liquidityUsd > 0 ? { liquidityUsd } : undefined;
}

async function fetchGeckoTerminalTokenPools(
  token: TokenMetadata,
  network: string,
  options: {
    geckoTerminalBaseUrl: URL;
    fetchProviderEvidence: FetchAdaptiveAdmissionProvider;
    timeoutMs: number;
    retryDelayMs: number;
    waitForRetryDelay: AdaptiveAdmissionRetryDelay;
    abortSignal?: AbortSignal;
  },
): Promise<{ liquidityUsd: number } | undefined> {
  const url = new URL(`networks/${network}/tokens/${token.token}/pools`, options.geckoTerminalBaseUrl);
  url.searchParams.set("include", "base_token,quote_token");
  const value = await fetchJson(url, options.fetchProviderEvidence, options.timeoutMs, {}, options.retryDelayMs, options.abortSignal, options.waitForRetryDelay);
  if (!isRecord(value) || !Array.isArray(value["data"]) || !geckoTerminalTokenMetadataMatches(value, token)) {
    return undefined;
  }
  const liquidityUsd = Math.max(...value["data"].map(geckoTerminalPoolLiquidityUsd).filter((value) => value > 0), 0);
  return liquidityUsd > 0 ? { liquidityUsd } : undefined;
}

async function fetchGoPlusTokenSecurity(
  token: TokenMetadata,
  options: {
    goPlusBaseUrl: URL;
    goPlusApiToken?: string;
    fetchProviderEvidence: FetchAdaptiveAdmissionProvider;
    timeoutMs: number;
    retryDelayMs: number;
    waitForRetryDelay: AdaptiveAdmissionRetryDelay;
    abortSignal?: AbortSignal;
  },
): Promise<GoPlusSecurityLookup> {
  const url = new URL(`token_security/${token.chainId}`, options.goPlusBaseUrl);
  url.searchParams.set("contract_addresses", token.token);
  const value = await fetchJson(
    url,
    options.fetchProviderEvidence,
    options.timeoutMs,
    goPlusAuthorizationHeaders(url, options.goPlusApiToken),
    options.retryDelayMs,
    options.abortSignal,
    options.waitForRetryDelay,
  );
  if (!isRecord(value) || !(value["code"] === 1 || value["code"] === "1") || !isRecord(value["result"])) {
    return { unavailableReason: "Adaptive admission warning: GoPlus security provider response is unavailable; quote and simulation required" };
  }
  const risk = recordValueByCaseInsensitiveKey(value["result"], token.token);
  if (!isRecord(risk)) {
    return { unavailableReason: "Adaptive admission warning: GoPlus omitted token security evidence; quote and simulation required" };
  }
  if (!hasCompleteGoPlusTokenRisk(risk)) {
    return { unavailableReason: "Adaptive admission warning: GoPlus security evidence is incomplete; quote and simulation required" };
  }
  return {
    evidence: {
      sellable: true,
      honeypot: enabledRiskFlag(risk["is_honeypot"]) || enabledRiskFlag(risk["cannot_sell_all"]),
      blacklisted: enabledRiskFlag(risk["is_blacklisted"]),
      paused: false,
      frozen: false,
      proxy: enabledRiskFlag(risk["is_proxy"]),
      ownerRisk: hasUnsafeGoPlusOwnerOrControlRisk(risk),
      ownerCanMint: enabledRiskFlag(risk["is_mintable"]),
      ownerCanChangeFees: enabledRiskFlag(risk["slippage_modifiable"]) || enabledRiskFlag(risk["personal_slippage_modifiable"]),
      ownerCanChangeBlacklist: false,
      sanctionsRisk: false,
      buyTaxBps: parseGoPlusTaxBps(risk["buy_tax"]) ?? 0,
      sellTaxBps: parseGoPlusTaxBps(risk["sell_tax"]) ?? 0,
    },
  };
}

async function fetchRemoteReviewedSecurityEvidence(
  token: TokenMetadata,
  options: {
    reviewedSecurityEvidenceUrl?: URL;
    fetchProviderEvidence: FetchAdaptiveAdmissionProvider;
    timeoutMs: number;
    retryDelayMs: number;
    waitForRetryDelay: AdaptiveAdmissionRetryDelay;
    abortSignal?: AbortSignal;
  },
): Promise<AdaptiveSecurityEvidence | undefined> {
  if (!options.reviewedSecurityEvidenceUrl) {
    return undefined;
  }
  const url = new URL(options.reviewedSecurityEvidenceUrl);
  url.searchParams.set("chainId", String(token.chainId));
  url.searchParams.set("token", token.token);
  const value = await fetchJson(url, options.fetchProviderEvidence, options.timeoutMs, {}, options.retryDelayMs, options.abortSignal, options.waitForRetryDelay);
  try {
    return parseReviewedSecurityEvidenceResponse(value).get(tokenEvidenceKey(token));
  } catch {
    return undefined;
  }
}

async function fetchHoneypotIsSecurityEvidence(
  token: TokenMetadata,
  options: {
    honeypotIsBaseUrl: URL;
    honeypotIsEnabled: boolean;
    fetchProviderEvidence: FetchAdaptiveAdmissionProvider;
    timeoutMs: number;
    retryDelayMs: number;
    waitForRetryDelay: AdaptiveAdmissionRetryDelay;
    abortSignal?: AbortSignal;
  },
): Promise<AdaptiveSecurityEvidence | undefined> {
  if (!options.honeypotIsEnabled || !honeypotIsSupportedChains.has(token.chainId)) {
    return undefined;
  }
  const url = new URL("v2/IsHoneypot", options.honeypotIsBaseUrl);
  url.searchParams.set("address", token.token);
  url.searchParams.set("chainID", String(token.chainId));
  const value = await fetchJson(url, options.fetchProviderEvidence, options.timeoutMs, {}, options.retryDelayMs, options.abortSignal, options.waitForRetryDelay);
  return parseHoneypotIsSecurityEvidence(value);
}

function parseHoneypotIsSecurityEvidence(value: unknown): AdaptiveSecurityEvidence | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const simulationSuccess = parseBooleanLike(value["simulationSuccess"]);
  const honeypotResult = optionalRecord(value["honeypotResult"]);
  const simulationResult = optionalRecord(value["simulationResult"]);
  const flags = value["flags"];
  const isHoneypot = parseBooleanLike(honeypotResult?.["isHoneypot"]);
  const buyTaxBps = parseProviderTaxBpsStrict(simulationResult?.["buyTax"]);
  const sellTaxBps = parseProviderTaxBpsStrict(simulationResult?.["sellTax"]);
  if (
    simulationSuccess !== true ||
    isHoneypot === undefined ||
    buyTaxBps === undefined ||
    sellTaxBps === undefined ||
    !Array.isArray(flags) ||
    !flags.every((flag) => typeof flag === "string")
  ) {
    return undefined;
  }
  const flagTexts = flags.map((flag) => flag.toLowerCase());
  const blacklisted = flagTexts.some((flag) => flag.includes("blacklist"));
  const paused = flagTexts.some((flag) => flag.includes("paused"));
  const proxy = flagTexts.some((flag) => flag.includes("proxy"));
  const ownerRisk = flagTexts.some((flag) => flag.includes("owner"));
  return {
    coverageComplete: false,
    sellable: !isHoneypot,
    honeypot: isHoneypot,
    blacklisted,
    paused,
    frozen: false,
    proxy,
    ownerRisk,
    ownerCanMint: false,
    ownerCanChangeFees: false,
    ownerCanChangeBlacklist: blacklisted,
    sanctionsRisk: false,
    buyTaxBps,
    sellTaxBps,
  };
}

async function fetchJson(
  url: URL,
  fetchProviderEvidence: FetchAdaptiveAdmissionProvider,
  timeoutMs: number,
  headers: Record<string, string> = {},
  retryDelayMs = defaultRetryDelayMs,
  abortSignal?: AbortSignal,
  waitForRetryDelay: AdaptiveAdmissionRetryDelay = adaptiveAdmissionRetryDelay,
): Promise<unknown> {
  for (let attempt = 0; attempt < maxProviderAttempts; attempt += 1) {
    assertAdaptiveAdmissionNotCancelled(abortSignal);
    const requestAbort = linkedTimeoutAbort(abortSignal, timeoutMs);
    try {
      const response = await fetchProviderEvidence(url.toString(), {
        signal: requestAbort.signal,
        redirect: "error",
        headers: {
          accept: "application/json",
          ...headers,
        },
      });
      if (!response.ok) {
        if (attempt < maxProviderAttempts - 1 && isTransientProviderStatus(response.status)) {
          await waitForRetryDelay(retryDelayMs, abortSignal);
          continue;
        }
        return {};
      }
      return await readBoundedJsonResponse(response);
    } catch {
      assertAdaptiveAdmissionNotCancelled(abortSignal);
      if (attempt < maxProviderAttempts - 1) {
        await waitForRetryDelay(retryDelayMs, abortSignal);
        continue;
      }
      return {};
    } finally {
      requestAbort.dispose();
    }
  }
  return {};
}

async function fetchWithTimeout(
  url: string,
  init: { signal?: AbortSignal; headers?: Record<string, string>; redirect?: RequestRedirect },
): Promise<AdaptiveAdmissionProviderResponse> {
  return fetch(url, init);
}

function uniqueTokenCandidates(candidates: TokenMetadata[]): TokenMetadata[] {
  const unique = new Map<string, TokenMetadata>();
  for (const candidate of candidates) {
    const key = `${candidate.chainId}:${candidate.token.toLowerCase()}`;
    if (!unique.has(key)) {
      unique.set(key, candidate);
    }
  }
  return [...unique.values()];
}

function dedupeRiskEntries(entries: RiskTokenEntry[]): RiskTokenEntry[] {
  const unique = new Map<string, RiskTokenEntry>();
  for (const entry of entries) {
    if (typeof entry === "string") {
      unique.set(`global:${entry.toLowerCase()}`, entry);
      continue;
    }
    unique.set(`${entry.chainId}:${entry.token.toLowerCase()}`, entry);
  }
  return [...unique.values()];
}

function reviewedSecurityEvidenceByTokenFromEnv(env: NodeJS.ProcessEnv): Map<string, AdaptiveSecurityEvidence> {
  const securityEvidencePath = env["SWEEP_DUST_ADAPTIVE_ADMISSION_SECURITY_EVIDENCE_PATH"]?.trim();
  if (!securityEvidencePath) {
    return new Map();
  }
  if (!existsSync(securityEvidencePath)) {
    throw new SweepDustError("Adaptive admission security evidence file does not exist", "INVARIANT_FAILED", {
      env: "SWEEP_DUST_ADAPTIVE_ADMISSION_SECURITY_EVIDENCE_PATH",
    });
  }
  return parseReviewedSecurityEvidenceFeed(readBoundedJsonFile(securityEvidencePath, {
    maxBytes: maxAdaptiveAdmissionFileBytes,
    description: "Reviewed token security evidence file",
  }));
}

async function adaptiveAdmissionRetryDelay(delayMs: number, signal: AbortSignal | undefined): Promise<void> {
  try {
    await waitForAbortableDelay(delayMs, signal);
  } catch {
    assertAdaptiveAdmissionNotCancelled(signal);
    throw new SweepDustError("Adaptive admission retry delay failed", "INVARIANT_FAILED");
  }
}

function assertAdaptiveAdmissionNotCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new SweepDustError("Preview was cancelled", "INVARIANT_FAILED", { stage: "preview_cancelled" });
  }
}

function reviewedSecurityEvidenceUrlFromEnv(
  env: NodeJS.ProcessEnv,
  hasInjectedProviderTransport: boolean,
): URL | undefined {
  const value = env["SWEEP_DUST_ADAPTIVE_ADMISSION_SECURITY_EVIDENCE_URL"]?.trim();
  if (!value) {
    return undefined;
  }
  if (!hasInjectedProviderTransport) {
    throw new SweepDustError(
      "SWEEP_DUST_ADAPTIVE_ADMISSION_SECURITY_EVIDENCE_URL requires an injected provider transport",
      "INVARIANT_FAILED",
      { env: "SWEEP_DUST_ADAPTIVE_ADMISSION_SECURITY_EVIDENCE_URL" },
    );
  }
  return safeHttpsEndpointUrl(
    value,
    "SWEEP_DUST_ADAPTIVE_ADMISSION_SECURITY_EVIDENCE_URL",
  );
}

function safeHttpsEndpointUrl(value: string, envKey: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new SweepDustError(`${envKey} must be a valid URL`, "INVARIANT_FAILED", { env: envKey });
  }
  if (parsed.protocol !== "https:") {
    throw new SweepDustError(`${envKey} must use https://`, "INVARIANT_FAILED", { env: envKey });
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new SweepDustError(`${envKey} must not include credentials, query, or fragment`, "INVARIANT_FAILED", { env: envKey });
  }
  return parsed;
}

function parseReviewedSecurityEvidenceFeed(value: unknown): Map<string, AdaptiveSecurityEvidence> {
  rejectExecutionShapedFields(value);
  const entries = Array.isArray(value)
    ? value
    : isRecord(value) && Array.isArray(value["security"])
    ? value["security"]
    : undefined;
  if (!entries) {
    throw invalidAdmissionEntry("Adaptive admission security evidence must be an array or { security: [] }", value);
  }
  const evidenceByToken = new Map<string, AdaptiveSecurityEvidence>();
  for (const entry of entries) {
    const parsed = reviewedSecurityEvidenceEntry(entry);
    evidenceByToken.set(parsed.key, parsed.evidence);
  }
  return evidenceByToken;
}

function parseReviewedSecurityEvidenceResponse(value: unknown): Map<string, AdaptiveSecurityEvidence> {
  if (isRecord(value) && !Array.isArray(value["security"]) && value["chainId"] !== undefined && value["token"] !== undefined) {
    const parsed = reviewedSecurityEvidenceEntry(value);
    return new Map([[parsed.key, parsed.evidence]]);
  }
  return parseReviewedSecurityEvidenceFeed(value);
}

function reviewedSecurityEvidenceEntry(entry: unknown): { key: string; evidence: AdaptiveSecurityEvidence } {
  if (!isRecord(entry)) {
    throw invalidAdmissionEntry("Invalid adaptive admission security evidence entry", entry);
  }
  const chainId = entry["chainId"];
  const token = entry["token"];
  const buyTaxBps = optionalTaxBps(entry["buyTaxBps"]);
  const sellTaxBps = optionalTaxBps(entry["sellTaxBps"]);
  const booleanFields = [
    "sellable",
    "honeypot",
    "blacklisted",
    "paused",
    "frozen",
    "proxy",
    "ownerRisk",
    "ownerCanMint",
    "ownerCanChangeFees",
    "ownerCanChangeBlacklist",
    "sanctionsRisk",
  ];
  if (
    typeof chainId !== "number" ||
    !Number.isSafeInteger(chainId) ||
    !SUPPORTED_CHAIN_IDS.includes(chainId) ||
    typeof token !== "string" ||
    !evmAddressPattern.test(token) ||
    !Number.isSafeInteger(buyTaxBps) ||
    !Number.isSafeInteger(sellTaxBps) ||
    booleanFields.some((field) => typeof entry[field] !== "boolean")
  ) {
    throw invalidAdmissionEntry("Invalid adaptive admission security evidence entry", entry);
  }
  return {
    key: tokenEvidenceKey({ chainId, token: token.toLowerCase() as HexAddress }),
    evidence: {
      sellable: booleanField(entry, "sellable"),
      honeypot: booleanField(entry, "honeypot"),
      blacklisted: booleanField(entry, "blacklisted"),
      paused: booleanField(entry, "paused"),
      frozen: booleanField(entry, "frozen"),
      proxy: booleanField(entry, "proxy"),
      ownerRisk: booleanField(entry, "ownerRisk"),
      ownerCanMint: booleanField(entry, "ownerCanMint"),
      ownerCanChangeFees: booleanField(entry, "ownerCanChangeFees"),
      ownerCanChangeBlacklist: booleanField(entry, "ownerCanChangeBlacklist"),
      sanctionsRisk: booleanField(entry, "sanctionsRisk"),
      buyTaxBps,
      sellTaxBps,
    },
  };
}

function booleanField(record: Record<string, unknown>, field: string): boolean {
  return record[field] === true;
}

function tokenEvidenceKey(token: Pick<TokenMetadata, "chainId" | "token">): string {
  return `${token.chainId}:${token.token.toLowerCase()}`;
}

function pairLiquidityUsd(pair: unknown): number {
  if (!isRecord(pair) || !isRecord(pair["liquidity"])) {
    return 0;
  }
  return parseNonNegativeNumber(pair["liquidity"]["usd"]) ?? 0;
}

function dexScreenerTokenSideMatches(value: unknown, token: TokenMetadata): boolean {
  if (!isRecord(value) || typeof value["address"] !== "string") {
    return false;
  }
  return value["address"].toLowerCase() === token.token.toLowerCase();
}

function recordValueByCaseInsensitiveKey(record: Record<string, unknown>, key: string): unknown {
  return record[key] ?? record[Object.keys(record).find((candidate) => candidate.toLowerCase() === key.toLowerCase()) ?? ""];
}

function geckoTerminalTokenMetadataMatches(value: Record<string, unknown>, token: TokenMetadata): boolean {
  const included = Array.isArray(value["included"]) ? value["included"] : [];
  const tokenAddress = token.token.toLowerCase();
  return included.some((entry) => {
    if (!isRecord(entry) || !isRecord(entry["attributes"])) {
      return false;
    }
    const attributes = entry["attributes"];
    const address = typeof attributes["address"] === "string" ? attributes["address"].toLowerCase() : "";
    const id = typeof entry["id"] === "string" ? entry["id"].toLowerCase() : "";
    const decimals = parseNonNegativeInteger(attributes["decimals"]);
    return (address === tokenAddress || id.endsWith(`_${tokenAddress}`)) &&
      (decimals === undefined || decimals === token.decimals);
  });
}

function geckoTerminalPoolLiquidityUsd(pool: unknown): number {
  if (!isRecord(pool) || !isRecord(pool["attributes"])) {
    return 0;
  }
  const attributes = pool["attributes"];
  return parseNonNegativeNumber(attributes["reserve_in_usd"]) ?? parseNonNegativeNumber(attributes["liquidity_usd"]) ?? 0;
}

function enabledRiskFlag(value: unknown): boolean {
  return isEnabledGoPlusRiskFlag(value);
}

function booleanLike(value: unknown): boolean {
  return parseBooleanLike(value) === true;
}

function parseBooleanLike(value: unknown): boolean | undefined {
  if (value === true || value === 1 || value === "1" || value === "true") {
    return true;
  }
  if (value === false || value === 0 || value === "0" || value === "false") {
    return false;
  }
  return undefined;
}

function parseProviderTaxBps(value: unknown): number {
  return parseProviderTaxBpsStrict(value) ?? 0;
}

function parseProviderTaxBpsStrict(value: unknown): number | undefined {
  if (typeof value !== "number" && typeof value !== "string") {
    return undefined;
  }
  if (typeof value === "string" && value.trim() === "") {
    return undefined;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return undefined;
  }
  return Math.min(10_000, Math.round(parsed <= 1 ? parsed * 10_000 : parsed <= 100 ? parsed * 100 : parsed));
}

function safeHttpsBaseUrl(value: string | undefined, fallback: string, envKey: string): URL {
  const raw = value?.trim() || fallback;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new SweepDustError(`${envKey} must be a valid URL`, "INVARIANT_FAILED", { env: envKey });
  }
  if (parsed.protocol !== "https:") {
    throw new SweepDustError(`${envKey} must use https://`, "INVARIANT_FAILED", { env: envKey });
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new SweepDustError(
      `${envKey} must not include credentials, query, or fragment`,
      "INVARIANT_FAILED",
      { env: envKey },
    );
  }
  return parsed;
}

function providerBaseUrl(
  value: string | undefined,
  officialBaseUrl: string,
  envKey: string,
  hasInjectedProviderTransport: boolean,
): URL {
  const parsed = safeHttpsBaseUrl(value, officialBaseUrl, envKey);
  if (!hasInjectedProviderTransport && parsed.toString() !== new URL(officialBaseUrl).toString()) {
    throw new SweepDustError(
      `${envKey} customization requires an injected provider transport`,
      "INVARIANT_FAILED",
      { env: envKey },
    );
  }
  return parsed;
}

function goPlusAuthorizationHeaders(url: URL, apiToken: string | undefined): Record<string, string> {
  if (!apiToken || !isOfficialGoPlusTokenSecurityUrl(url)) {
    return {};
  }
  return { authorization: `Bearer ${apiToken}` };
}

function isOfficialGoPlusTokenSecurityUrl(url: URL): boolean {
  const officialBaseUrl = new URL(defaultGoPlusBaseUrl);
  const officialPathPrefix = new URL("token_security/", officialBaseUrl).pathname;
  return url.origin === officialBaseUrl.origin &&
    url.pathname.startsWith(officialPathPrefix) &&
    /^\d+$/.test(url.pathname.slice(officialPathPrefix.length));
}

function timeoutMsFromEnv(env: NodeJS.ProcessEnv): number {
  const parsed = parseNonNegativeInteger(env["SWEEP_DUST_ADAPTIVE_ADMISSION_PROVIDER_TIMEOUT_MS"]);
  if (parsed === undefined) {
    return defaultTimeoutMs;
  }
  return Math.min(parsed, maxTimeoutMs);
}

function retryDelayMsFromEnv(env: NodeJS.ProcessEnv): number {
  const parsed = parseNonNegativeInteger(env["SWEEP_DUST_ADAPTIVE_ADMISSION_PROVIDER_RETRY_DELAY_MS"]);
  if (parsed === undefined) {
    return defaultRetryDelayMs;
  }
  return Math.min(parsed, maxRetryDelayMs);
}

function isTransientProviderStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

function parseNonNegativeNumber(value: unknown): number | undefined {
  const parsed = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN;
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

function parseNonNegativeInteger(value: unknown): number | undefined {
  const parsed = parseNonNegativeNumber(value);
  return parsed !== undefined && Number.isSafeInteger(parsed) ? parsed : undefined;
}

function isPositiveDecimal(value: string): boolean {
  return isBoundedUnsignedDecimalString(value) && value !== "0" && !/^0(?:\.0+)?$/.test(value);
}

function rejectExecutionShapedFields(value: unknown, depth = 0): void {
  if (depth > 4 || typeof value !== "object" || value === null) {
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      rejectExecutionShapedFields(item, depth + 1);
    }
    return;
  }
  for (const [key, nested] of Object.entries(value)) {
    if (unsafeExecutionKeys.has(key.toLowerCase())) {
      throw invalidAdmissionEntry("Adaptive token admission feed contains execution-shaped fields", value);
    }
    rejectExecutionShapedFields(nested, depth + 1);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalRecord(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

function invalidAdmissionEntry(message: string, entry: unknown): SweepDustError {
  return new SweepDustError(message, "INVARIANT_FAILED", { entry });
}
