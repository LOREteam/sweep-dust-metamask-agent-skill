import { createHash } from "node:crypto";
import { existsSync } from "node:fs";

import { SWEEP_DUST_VERSION } from "../config/productVersion.js";
import { SweepDustError } from "../domain/errors.js";
import { linkedTimeoutAbort } from "../domain/abort.js";
import { assertBoundedJsonValue, readBoundedTextResponse } from "../security/boundedHttp.js";
import type { HexAddress, RiskLevel, TokenMetadata } from "../domain/types.js";
import { containsUnsafeLogText } from "../security/redaction.js";
import type { RiskTokenEntry } from "./riskEngine.js";
import {
  hasCompleteGoPlusTokenRisk,
  hasUnsafeGoPlusOwnerOrControlRisk,
  isDisabledGoPlusRiskFlag,
  isEnabledGoPlusRiskFlag,
  parseGoPlusTaxBps as parseStrictGoPlusTaxBps,
} from "./goPlusTokenRisk.js";
import { SUPPORTED_CHAIN_IDS } from "../config/supportedChains.js";
import { loadTokenSimulationFeedFromEnv, validateTokenSimulationFeedConfig } from "./tokenSimulationFeed.js";
import { readBoundedJsonFile } from "../storage/boundedFile.js";

const evmAddressPattern = /^0x[0-9a-fA-F]{40}$/;
const riskLevels = new Set<RiskLevel>(["safe", "unknown", "suspicious", "spam", "unsellable"]);
const defaultRemoteFeedTimeoutMs = 2_500;
const maxRemoteFeedTimeoutMs = 30_000;
const maxLocalSafetyFeedBytes = 4 * 1024 * 1024;
const maxAutoEligibleTokenTaxBps = 100;
const officialGoPlusBaseUrl = "https://api.gopluslabs.io/api/v1/";
const simulationBooleanFlags = [
  "maliciousTransfer",
  "approvalExpanding",
  "honeypot",
  "blacklisted",
  "paused",
  "frozen",
  "feeOnTransfer",
  "proxyUpgradeRisk",
  "cannotSellAll",
  "hiddenOwner",
  "ownerCanChangeBalance",
  "ownerCanTakeBackOwnership",
  "ownerCanChangeBlacklist",
  "ownerCanChangeFees",
  "ownerCanChangeTradingRules",
  "rebasing",
  "supplyMutable",
  "ownerCanMint",
  "sellable",
] as const;
const simulationBpsFlags = ["buyTaxBps", "sellTaxBps"] as const;

interface SafetyFeedResponse {
  ok: boolean;
  status: number;
  body?: ReadableStream<Uint8Array> | null;
  text?: () => Promise<string>;
  json?: () => Promise<unknown>;
}

export type FetchSafetyFeed = (
  url: string,
  init: { signal: AbortSignal; headers?: Record<string, string>; redirect?: RequestRedirect },
) => Promise<SafetyFeedResponse>;

type SimulationRiskAssessment = {
  level: RiskLevel;
  reasons: string[];
  executionEligibility?: "AUTO_ELIGIBLE" | "HARD_BLOCKED";
};

export interface LoadTokenSafetyFeedOptions {
  fetchSafetyFeed?: FetchSafetyFeed;
  tokenCandidates?: TokenMetadata[];
  abortSignal?: AbortSignal;
}

interface ValidateTokenSafetyFeedOptions {
  hasInjectedFetchTransport?: boolean;
}

export interface GoPlusTokenRiskEvidence {
  chainId: number;
  token: HexAddress;
  sourceFingerprint: string;
  evidenceFingerprint: string;
  honeypot: boolean;
  cannotSellAll: boolean;
  blacklisted: boolean;
  proxy: boolean;
  mintable: boolean;
  ownerRisk: boolean;
  slippageModifiable: boolean;
  personalSlippageModifiable: boolean;
  buyTaxBps: number;
  sellTaxBps: number;
}

export interface TokenSafetyFeedLoadResult {
  entries: RiskTokenEntry[];
  goPlusEvidenceByToken: ReadonlyMap<string, GoPlusTokenRiskEvidence>;
}

export async function loadTokenSafetyFeedFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  options: LoadTokenSafetyFeedOptions = {},
): Promise<RiskTokenEntry[]> {
  return (await loadTokenSafetyFeedWithEvidenceFromEnv(env, options)).entries;
}

export async function loadTokenSafetyFeedWithEvidenceFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  options: LoadTokenSafetyFeedOptions = {},
): Promise<TokenSafetyFeedLoadResult> {
  const hasInjectedFetchTransport = options.fetchSafetyFeed !== undefined;
  validateTokenSafetyFeedConfig(env, { hasInjectedFetchTransport });
  const entries: RiskTokenEntry[] = [];
  const goPlusEvidenceByToken = new Map<string, GoPlusTokenRiskEvidence>();
  const feedPath = env["SWEEP_DUST_TOKEN_SAFETY_FEED_PATH"]?.trim();
  if (feedPath) {
    entries.push(...parseTokenSafetyFeed(readBoundedJsonFile(feedPath, {
      maxBytes: maxLocalSafetyFeedBytes,
      description: "Token safety feed file",
    })));
  }

  entries.push(...loadTokenSimulationFeedFromEnv(env));

  const feedUrl = env["SWEEP_DUST_TOKEN_SAFETY_FEED_URL"]?.trim();
  if (feedUrl) {
    entries.push(...await loadRemoteTokenSafetyFeed(
      feedUrl,
      tokenSafetyFeedTimeoutMs(env),
      env["SWEEP_DUST_TOKEN_SAFETY_FEED_SHA256"]?.trim(),
      options.fetchSafetyFeed ?? fetchTokenSafetyFeed,
      options.abortSignal,
    ));
  }

  if (goPlusTokenSecurityEnabled(env)) {
    const goPlus = await loadGoPlusTokenSecurityFeed({
      env,
      tokenCandidates: options.tokenCandidates ?? [],
      fetchSafetyFeed: options.fetchSafetyFeed ?? fetchTokenSafetyFeed,
      allowCustomBaseUrl: hasInjectedFetchTransport,
      ...(options.abortSignal ? { abortSignal: options.abortSignal } : {}),
    });
    entries.push(...goPlus.entries);
    for (const [key, evidence] of goPlus.evidenceByToken) {
      goPlusEvidenceByToken.set(key, evidence);
    }
  }

  return { entries, goPlusEvidenceByToken };
}

export function validateTokenSafetyFeedConfig(
  env: NodeJS.ProcessEnv = process.env,
  options: ValidateTokenSafetyFeedOptions = {},
): void {
  const feedPath = env["SWEEP_DUST_TOKEN_SAFETY_FEED_PATH"]?.trim();
  if (feedPath && !existsSync(feedPath)) {
    throw new SweepDustError("Token safety feed file does not exist", "INVARIANT_FAILED", {
      feedPath,
    });
  }

  const feedUrl = env["SWEEP_DUST_TOKEN_SAFETY_FEED_URL"]?.trim();
  if (feedUrl) {
    let parsed: URL;
    try {
      parsed = new URL(feedUrl);
    } catch {
      throw new SweepDustError("SWEEP_DUST_TOKEN_SAFETY_FEED_URL must be a valid URL", "INVARIANT_FAILED", {
        env: "SWEEP_DUST_TOKEN_SAFETY_FEED_URL",
      });
    }
    if (parsed.protocol !== "https:") {
      throw new SweepDustError("SWEEP_DUST_TOKEN_SAFETY_FEED_URL must use https://", "INVARIANT_FAILED", {
        env: "SWEEP_DUST_TOKEN_SAFETY_FEED_URL",
      });
    }
  }

  const expectedSha256 = env["SWEEP_DUST_TOKEN_SAFETY_FEED_SHA256"]?.trim();
  if (expectedSha256 && !/^[0-9a-fA-F]{64}$/.test(expectedSha256)) {
    throw new SweepDustError(
      "SWEEP_DUST_TOKEN_SAFETY_FEED_SHA256 must be a 64-character hex string",
      "INVARIANT_FAILED",
      { env: "SWEEP_DUST_TOKEN_SAFETY_FEED_SHA256" },
    );
  }
  if (expectedSha256 && !feedUrl) {
    throw new SweepDustError(
      "SWEEP_DUST_TOKEN_SAFETY_FEED_SHA256 requires SWEEP_DUST_TOKEN_SAFETY_FEED_URL",
      "INVARIANT_FAILED",
      { env: "SWEEP_DUST_TOKEN_SAFETY_FEED_SHA256" },
    );
  }
  if (feedUrl && !options.hasInjectedFetchTransport) {
    throw new SweepDustError(
      "SWEEP_DUST_TOKEN_SAFETY_FEED_URL requires an injected fetch transport; native remote safety-feed fetch is disabled",
      "INVARIANT_FAILED",
      { env: "SWEEP_DUST_TOKEN_SAFETY_FEED_URL" },
    );
  }

  if (goPlusTokenSecurityEnabled(env)) {
    const apiToken = env["SWEEP_DUST_GOPLUS_API_TOKEN"]?.trim();
    if (!apiToken) {
      throw new SweepDustError(
        "SWEEP_DUST_GOPLUS_API_TOKEN is required when GoPlus token security is enabled",
        "INVARIANT_FAILED",
        { env: "SWEEP_DUST_GOPLUS_API_TOKEN" },
      );
    }
    parseGoPlusBaseUrl(env, options.hasInjectedFetchTransport === true);
    goPlusTimeoutMs(env);
  }

  tokenSafetyFeedTimeoutMs(env);
  validateTokenSimulationFeedConfig(env);
}

async function loadGoPlusTokenSecurityFeed({
  env,
  tokenCandidates,
  fetchSafetyFeed,
  allowCustomBaseUrl,
  abortSignal,
}: {
  env: NodeJS.ProcessEnv;
  tokenCandidates: TokenMetadata[];
  fetchSafetyFeed: FetchSafetyFeed;
  allowCustomBaseUrl: boolean;
  abortSignal?: AbortSignal;
}): Promise<{
  entries: RiskTokenEntry[];
  evidenceByToken: Map<string, GoPlusTokenRiskEvidence>;
}> {
  assertSafetyFeedNotCancelled(abortSignal);
  const uniqueCandidates = uniqueTokenCandidates(tokenCandidates);
  if (uniqueCandidates.length === 0) {
    return { entries: [], evidenceByToken: new Map() };
  }

  const baseUrl = parseGoPlusBaseUrl(env, allowCustomBaseUrl);
  const apiToken = env["SWEEP_DUST_GOPLUS_API_TOKEN"]?.trim();
  if (!apiToken) {
    throw new SweepDustError(
      "SWEEP_DUST_GOPLUS_API_TOKEN is required when GoPlus token security is enabled",
      "INVARIANT_FAILED",
      { env: "SWEEP_DUST_GOPLUS_API_TOKEN" },
    );
  }

  const entries: RiskTokenEntry[] = [];
  const evidenceByToken = new Map<string, GoPlusTokenRiskEvidence>();
  const sourceFingerprint = goPlusTokenRiskSourceFingerprint(env, allowCustomBaseUrl);
  for (const [chainId, tokens] of groupCandidatesByChain(uniqueCandidates)) {
    assertSafetyFeedNotCancelled(abortSignal);
    const url = new URL(`token_security/${chainId}`, baseUrl);
    url.searchParams.set("contract_addresses", tokens.map((token) => token.token).join(","));
    const response = await fetchGoPlusTokenSecurity(
      url.toString(),
      apiToken,
      goPlusTimeoutMs(env),
      fetchSafetyFeed,
      abortSignal,
    );
    const parsed = parseGoPlusTokenSecurityResponse(chainId, tokens, response, sourceFingerprint);
    entries.push(...parsed.entries);
    for (const [key, evidence] of parsed.evidenceByToken) {
      evidenceByToken.set(key, evidence);
    }
  }
  return { entries, evidenceByToken };
}

async function fetchGoPlusTokenSecurity(
  url: string,
  apiToken: string,
  timeoutMs: number,
  fetchSafetyFeed: FetchSafetyFeed,
  abortSignal?: AbortSignal,
): Promise<unknown> {
  assertSafetyFeedNotCancelled(abortSignal);
  const requestAbort = linkedTimeoutAbort(abortSignal, timeoutMs);
  try {
    const response = await fetchSafetyFeed(url, {
      signal: requestAbort.signal,
      redirect: "error",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${apiToken}`,
      },
    });
    if (!response.ok) {
      throw new SweepDustError(`GoPlus token security returned HTTP ${response.status}`, "INVARIANT_FAILED", {
        status: response.status,
      });
    }
    return parseRemoteSafetyFeedBody(await safetyFeedResponseText(response));
  } catch (error) {
    assertSafetyFeedNotCancelled(abortSignal);
    if (error instanceof SweepDustError) {
      throw error;
    }
    if (requestAbort.timedOut()) {
      throw new SweepDustError("GoPlus token security request timed out", "INVARIANT_FAILED", {
        timeoutMs,
      });
    }
    throw new SweepDustError("GoPlus token security request failed", "INVARIANT_FAILED");
  } finally {
    requestAbort.dispose();
  }
}

function parseGoPlusTokenSecurityResponse(
  chainId: number,
  candidates: TokenMetadata[],
  value: unknown,
  sourceFingerprint: string,
): { entries: RiskTokenEntry[]; evidenceByToken: Map<string, GoPlusTokenRiskEvidence> } {
  if (!isRecord(value)) {
    throw new SweepDustError("GoPlus token security returned malformed JSON", "INVARIANT_FAILED");
  }
  const code = value["code"];
  if (!(code === 1 || code === "1")) {
    throw new SweepDustError("GoPlus token security returned a non-success code", "INVARIANT_FAILED");
  }
  const result = value["result"];
  if (!isRecord(result)) {
    throw new SweepDustError("GoPlus token security returned malformed result data", "INVARIANT_FAILED");
  }

  const entries: RiskTokenEntry[] = [];
  const evidenceByToken = new Map<string, GoPlusTokenRiskEvidence>();
  for (const candidate of candidates) {
    const token = candidate.token.toLowerCase() as HexAddress;
    const risk = recordValueByCaseInsensitiveKey(result, token);
    if (!isRecord(risk)) {
      entries.push({
        chainId,
        token,
        level: "unknown",
        reasons: ["GoPlus token security warning: omitted requested token security evidence"],
        executableByDefault: true,
        executionEligibility: "AUTO_ELIGIBLE",
      });
      continue;
    }
    if (!hasCompleteGoPlusTokenRisk(risk)) {
      entries.push({
        chainId,
        token,
        level: "unknown",
        reasons: ["GoPlus token security warning: incomplete risk evidence"],
        executableByDefault: true,
        executionEligibility: "AUTO_ELIGIBLE",
      });
      continue;
    }
    const evidence = normalizeCompleteGoPlusTokenRisk(chainId, token, sourceFingerprint, risk);
    evidenceByToken.set(goPlusTokenRiskEvidenceKey(chainId, token), evidence);
    const assessment = goPlusRiskAssessment(risk);
    if (assessment) {
      entries.push({
        chainId,
        token,
        ...assessment,
      });
    }
  }
  return { entries, evidenceByToken };
}

function recordValueByCaseInsensitiveKey(record: Record<string, unknown>, key: string): unknown {
  return record[key] ?? record[Object.keys(record).find((candidate) => candidate.toLowerCase() === key.toLowerCase()) ?? ""];
}

function normalizeCompleteGoPlusTokenRisk(
  chainId: number,
  token: HexAddress,
  sourceFingerprint: string,
  risk: Record<string, unknown>,
): GoPlusTokenRiskEvidence {
  const normalized = {
    chainId,
    token,
    sourceFingerprint,
    honeypot: isEnabledGoPlusRiskFlag(risk["is_honeypot"]),
    cannotSellAll: isEnabledGoPlusRiskFlag(risk["cannot_sell_all"]),
    blacklisted: isEnabledGoPlusRiskFlag(risk["is_blacklisted"]),
    proxy: isEnabledGoPlusRiskFlag(risk["is_proxy"]),
    mintable: isEnabledGoPlusRiskFlag(risk["is_mintable"]),
    ownerRisk: hasUnsafeGoPlusOwnerOrControlRisk(risk),
    slippageModifiable: isEnabledGoPlusRiskFlag(risk["slippage_modifiable"]),
    personalSlippageModifiable: isEnabledGoPlusRiskFlag(risk["personal_slippage_modifiable"]),
    buyTaxBps: parseStrictGoPlusTaxBps(risk["buy_tax"])!,
    sellTaxBps: parseStrictGoPlusTaxBps(risk["sell_tax"])!,
  };
  return {
    ...normalized,
    evidenceFingerprint: createHash("sha256").update(JSON.stringify(normalized)).digest("hex"),
  };
}

function goPlusRiskAssessment(
  risk: Record<string, unknown>,
): Pick<
  Exclude<RiskTokenEntry, string>,
  "level" | "reasons" | "executableByDefault" | "executionEligibility"
> | undefined {
  const unsellableReasons = enabledGoPlusFlags(risk, ["is_honeypot", "cannot_sell_all"]);
  if (unsellableReasons.length > 0) {
    return {
      level: "unsellable",
      reasons: unsellableReasons.map((reason) => `GoPlus token security: ${reason}`),
      executableByDefault: false,
      executionEligibility: "HARD_BLOCKED",
    };
  }

  const spamReasons = enabledGoPlusFlags(risk, ["is_blacklisted"]);
  if (spamReasons.length > 0) {
    return {
      level: "spam",
      reasons: spamReasons.map((reason) => `GoPlus token security: ${reason}`),
      executableByDefault: false,
      executionEligibility: "HARD_BLOCKED",
    };
  }

  const hardBlockReasons = [
    ...enabledGoPlusFlags(risk, [
      "is_proxy",
      "is_mintable",
      "hidden_owner",
      "selfdestruct",
      "external_call",
      "owner_change_balance",
      "can_take_back_ownership",
      "slippage_modifiable",
      "personal_slippage_modifiable",
      "trading_cooldown",
    ]),
    ...goPlusTaxReasons(risk, (bps) => bps > maxAutoEligibleTokenTaxBps),
  ];
  if (hardBlockReasons.length > 0) {
    return {
      level: "suspicious",
      reasons: hardBlockReasons.map((reason) => `GoPlus token security: ${reason}`),
      executableByDefault: false,
      executionEligibility: "HARD_BLOCKED",
    };
  }

  const suspiciousReasons = [
    ...goPlusTaxReasons(risk, (bps) => bps > 0 && bps <= maxAutoEligibleTokenTaxBps),
    ...(isDisabledGoPlusRiskFlag(risk["is_open_source"]) ? ["is_open_source=0"] : []),
  ];
  if (suspiciousReasons.length > 0) {
    return {
      level: "suspicious",
      reasons: suspiciousReasons.map((reason) => `GoPlus token security warning: ${reason}`),
      executableByDefault: true,
      executionEligibility: "AUTO_ELIGIBLE",
    };
  }

  return undefined;
}

function goPlusTaxReasons(
  risk: Record<string, unknown>,
  include: (bps: number) => boolean,
): string[] {
  return ["buy_tax", "sell_tax"].flatMap((field) => {
    const bps = parseGoPlusTaxBps(risk[field]);
    return include(bps) ? [`${field} ${bps} bps`] : [];
  });
}

function parseGoPlusTaxBps(value: unknown): number {
  return parseStrictGoPlusTaxBps(value) ?? 0;
}

function enabledGoPlusFlags(risk: Record<string, unknown>, flags: string[]): string[] {
  return flags.filter((flag) => isEnabledRiskFlag(risk[flag]));
}

function isEnabledRiskFlag(value: unknown): boolean {
  return isEnabledGoPlusRiskFlag(value);
}

function uniqueTokenCandidates(tokenCandidates: TokenMetadata[]): TokenMetadata[] {
  const seen = new Set<string>();
  const result: TokenMetadata[] = [];
  for (const candidate of tokenCandidates) {
    const key = `${candidate.chainId}:${candidate.token.toLowerCase()}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push({
      ...candidate,
      token: candidate.token.toLowerCase() as HexAddress,
    });
  }
  return result;
}

function groupCandidatesByChain(tokenCandidates: TokenMetadata[]): Map<number, TokenMetadata[]> {
  const grouped = new Map<number, TokenMetadata[]>();
  for (const candidate of tokenCandidates) {
    const existing = grouped.get(candidate.chainId) ?? [];
    existing.push(candidate);
    grouped.set(candidate.chainId, existing);
  }
  return grouped;
}

function goPlusTokenSecurityEnabled(env: NodeJS.ProcessEnv): boolean {
  const value = env["SWEEP_DUST_GOPLUS_TOKEN_SECURITY_ENABLED"]?.trim().toLowerCase();
  return value === "true" || value === "1" || value === "yes";
}

export function goPlusTokenRiskEvidenceKey(chainId: number, token: string): string {
  return `${chainId}:${token.toLowerCase()}`;
}

export function goPlusTokenRiskSourceFingerprint(
  env: NodeJS.ProcessEnv,
  allowCustomBaseUrl = false,
): string {
  const apiToken = env["SWEEP_DUST_GOPLUS_API_TOKEN"]?.trim();
  return createHash("sha256").update(JSON.stringify({
    sourceVersion: "goplus-token-security-v1",
    baseUrl: parseGoPlusBaseUrl(env, allowCustomBaseUrl).toString(),
    apiTokenSha256: apiToken ? createHash("sha256").update(apiToken).digest("hex") : null,
  })).digest("hex");
}

function parseGoPlusBaseUrl(env: NodeJS.ProcessEnv, allowCustomBaseUrl = false): URL {
  const rawUrl = env["SWEEP_DUST_GOPLUS_BASE_URL"]?.trim() ?? officialGoPlusBaseUrl;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SweepDustError("SWEEP_DUST_GOPLUS_BASE_URL must be a valid URL", "INVARIANT_FAILED", {
      env: "SWEEP_DUST_GOPLUS_BASE_URL",
    });
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw new SweepDustError(
      "SWEEP_DUST_GOPLUS_BASE_URL must be an HTTPS base URL without credentials, query, or fragment",
      "INVARIANT_FAILED",
      { env: "SWEEP_DUST_GOPLUS_BASE_URL" },
    );
  }
  if (!parsed.pathname.endsWith("/")) {
    parsed.pathname = `${parsed.pathname}/`;
  }
  if (!allowCustomBaseUrl && parsed.toString() !== officialGoPlusBaseUrl) {
    throw new SweepDustError(
      "SWEEP_DUST_GOPLUS_BASE_URL must use the official GoPlus token-security base URL with native fetch",
      "INVARIANT_FAILED",
      { env: "SWEEP_DUST_GOPLUS_BASE_URL" },
    );
  }
  return parsed;
}

function goPlusTimeoutMs(env: NodeJS.ProcessEnv): number {
  const value = env["SWEEP_DUST_GOPLUS_TIMEOUT_MS"];
  if (!value) {
    return defaultRemoteFeedTimeoutMs;
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > maxRemoteFeedTimeoutMs) {
    throw new SweepDustError(
      "SWEEP_DUST_GOPLUS_TIMEOUT_MS must be an integer from 1 to 30000",
      "INVARIANT_FAILED",
      { env: "SWEEP_DUST_GOPLUS_TIMEOUT_MS" },
    );
  }
  return parsed;
}

async function loadRemoteTokenSafetyFeed(
  feedUrl: string,
  timeoutMs: number,
  expectedSha256: string | undefined,
  fetchSafetyFeed: FetchSafetyFeed,
  abortSignal?: AbortSignal,
): Promise<RiskTokenEntry[]> {
  assertSafetyFeedNotCancelled(abortSignal);
  const requestAbort = linkedTimeoutAbort(abortSignal, timeoutMs);
  try {
    const response = await fetchSafetyFeed(feedUrl, {
      signal: requestAbort.signal,
      redirect: "error",
    });
    if (!response.ok) {
      throw new SweepDustError(
        `Token safety feed URL returned HTTP ${response.status}`,
        "INVARIANT_FAILED",
        { status: response.status },
      );
    }
    const body = await safetyFeedResponseText(response);
    if (expectedSha256) {
      const receivedSha256 = createHash("sha256").update(body, "utf8").digest("hex");
      if (receivedSha256.toLowerCase() !== expectedSha256.toLowerCase()) {
        throw new SweepDustError("Token safety feed URL SHA-256 mismatch", "INVARIANT_FAILED", {
          receivedSha256,
        });
      }
    }
    return parseTokenSafetyFeed(parseRemoteSafetyFeedBody(body));
  } catch (error) {
    assertSafetyFeedNotCancelled(abortSignal);
    if (error instanceof SweepDustError) {
      throw error;
    }
    if (requestAbort.timedOut()) {
      throw new SweepDustError("Token safety feed URL request timed out", "INVARIANT_FAILED", {
        timeoutMs,
      });
    }
    throw new SweepDustError("Token safety feed URL request failed", "INVARIANT_FAILED");
  } finally {
    requestAbort.dispose();
  }
}

function assertSafetyFeedNotCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new SweepDustError("Preview was cancelled", "INVARIANT_FAILED", { stage: "preview_cancelled" });
  }
}

async function safetyFeedResponseText(response: SafetyFeedResponse): Promise<string> {
  if (response.body || response.text) {
    return readBoundedTextResponse({
      ...(response.body ? { body: response.body } : {}),
      ...(response.text ? { text: response.text.bind(response) } : {}),
    });
  }
  if (response.json) {
    const parsed = await response.json();
    assertBoundedJsonValue(parsed);
    const serialized = JSON.stringify(parsed);
    if (typeof serialized !== "string") {
      throw new SweepDustError("Token safety feed URL response body is unreadable", "INVARIANT_FAILED");
    }
    return readBoundedTextResponse({ text: async () => serialized });
  }
  throw new SweepDustError("Token safety feed URL response body is unreadable", "INVARIANT_FAILED");
}

function parseRemoteSafetyFeedBody(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    throw new SweepDustError("Token safety feed URL returned malformed JSON", "INVARIANT_FAILED");
  }
}

async function fetchTokenSafetyFeed(
  url: string,
  init: { signal: AbortSignal; headers?: Record<string, string>; redirect?: RequestRedirect },
): Promise<SafetyFeedResponse> {
  return fetch(url, {
    signal: init.signal,
    redirect: init.redirect ?? "error",
    headers: {
      ...init.headers,
      accept: "application/json",
      "user-agent": `sweep-dust-agent-wallet-mvp/${SWEEP_DUST_VERSION}`,
    },
  });
}

function tokenSafetyFeedTimeoutMs(env: NodeJS.ProcessEnv): number {
  const value = env["SWEEP_DUST_TOKEN_SAFETY_FEED_TIMEOUT_MS"];
  if (!value) {
    return defaultRemoteFeedTimeoutMs;
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > maxRemoteFeedTimeoutMs) {
    throw new SweepDustError(
      "SWEEP_DUST_TOKEN_SAFETY_FEED_TIMEOUT_MS must be an integer from 1 to 30000",
      "INVARIANT_FAILED",
      { env: "SWEEP_DUST_TOKEN_SAFETY_FEED_TIMEOUT_MS" },
    );
  }
  return parsed;
}

export function parseTokenSafetyFeed(value: unknown): RiskTokenEntry[] {
  if (!Array.isArray(value)) {
    throw invalidFeedEntry("Token safety feed must be a JSON array", value);
  }

  return value.map((entry) => {
    if (!isRecord(entry)) {
      throw invalidFeedEntry("Invalid token safety feed entry", entry);
    }

    const chainId = entry["chainId"];
    const token = entry["token"];
    const level = entry["level"];
    const reasons = entry["reasons"];
    const executableByDefault = entry["executableByDefault"];
    const simulation = entry["simulation"];
    if (
      typeof chainId !== "number" ||
      !Number.isSafeInteger(chainId) ||
      !SUPPORTED_CHAIN_IDS.includes(chainId) ||
      typeof token !== "string" ||
      !evmAddressPattern.test(token) ||
      (reasons !== undefined &&
        (!Array.isArray(reasons) || reasons.length > 5 || !reasons.every(isSafeReason))) ||
      (executableByDefault !== undefined && typeof executableByDefault !== "boolean") ||
      (level !== undefined && (typeof level !== "string" || !riskLevels.has(level as RiskLevel))) ||
      (simulation !== undefined && !isSimulationVerdict(simulation)) ||
      (level === undefined && simulation === undefined)
    ) {
      throw invalidFeedEntry("Invalid token safety feed entry", entry);
    }

    const explicitLevel = typeof level === "string" ? level as RiskLevel : undefined;
    const simulatedAssessment = isSimulationVerdict(simulation) ? riskFromSimulation(simulation) : undefined;
    const resolvedLevel = mostSevereRiskLevel(explicitLevel, simulatedAssessment?.level);
    if (!resolvedLevel || (executableByDefault === true && resolvedLevel !== "safe")) {
      throw invalidFeedEntry("Invalid token safety feed entry", entry);
    }

    const resolvedReasons = mergedSafetyReasons(
      reasons,
      simulatedAssessment,
      resolvedLevel,
      Boolean(explicitLevel && simulatedAssessment && riskSeverity(simulatedAssessment.level) > riskSeverity(explicitLevel)),
    );

    return {
      chainId,
      token: token.toLowerCase() as HexAddress,
      level: resolvedLevel,
      reasons: resolvedReasons,
      ...safetyFeedExecutionFields(resolvedLevel, executableByDefault, simulatedAssessment),
    };
  });
}

function safetyFeedExecutionFields(
  level: RiskLevel,
  executableByDefault: boolean | undefined,
  simulatedAssessment?: SimulationRiskAssessment,
): Pick<Exclude<RiskTokenEntry, string>, "executableByDefault" | "executionEligibility"> {
  if (simulatedAssessment?.executionEligibility === "HARD_BLOCKED") {
    return { executableByDefault: false, executionEligibility: "HARD_BLOCKED" };
  }
  if (executableByDefault !== undefined) {
    return { executableByDefault };
  }
  if (level === "safe") {
    return { executableByDefault: true };
  }
  if (level === "unknown" || level === "suspicious") {
    return {
      executableByDefault: true,
      executionEligibility: "AUTO_ELIGIBLE",
    };
  }
  return {
    executableByDefault: false,
  };
}

function mostSevereRiskLevel(
  explicitLevel: RiskLevel | undefined,
  simulatedLevel: RiskLevel | undefined,
): RiskLevel | undefined {
  if (!explicitLevel) {
    return simulatedLevel;
  }
  if (!simulatedLevel) {
    return explicitLevel;
  }
  return riskSeverity(simulatedLevel) > riskSeverity(explicitLevel) ? simulatedLevel : explicitLevel;
}

function mergedSafetyReasons(
  reasons: unknown,
  simulatedAssessment: SimulationRiskAssessment | undefined,
  resolvedLevel: RiskLevel,
  simulationDowngradedLevel: boolean,
): string[] {
  if (Array.isArray(reasons) && reasons.length > 0) {
    const explicitReasons = [...reasons] as string[];
    return simulationDowngradedLevel && simulatedAssessment
      ? [...explicitReasons, ...simulatedAssessment.reasons]
      : explicitReasons;
  }
  return simulatedAssessment?.reasons ?? [`Safety feed reports ${resolvedLevel}`];
}

function riskSeverity(level: RiskLevel): number {
  switch (level) {
    case "safe":
      return 0;
    case "unknown":
      return 1;
    case "suspicious":
      return 2;
    case "spam":
    case "unsellable":
      return 3;
  }
}

function isSimulationVerdict(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) {
    return false;
  }
  const booleanFlags = new Set<string>([...simulationBooleanFlags]);
  const bpsFlags = new Set<string>([...simulationBpsFlags]);
  return Object.entries(value).every(([key, item]) => {
    if (booleanFlags.has(key)) {
      return typeof item === "boolean";
    }
    if (bpsFlags.has(key)) {
      return typeof item === "number" &&
        Number.isSafeInteger(item) &&
        item >= 0 &&
        item <= 10_000;
    }
    return false;
  });
}

function riskFromSimulation(simulation: Record<string, unknown>): SimulationRiskAssessment {
  const reasons: string[] = [];
  if (simulation["maliciousTransfer"] === true) {
    reasons.push("Simulation: malicious transfer behavior");
  }
  if (simulation["approvalExpanding"] === true) {
    reasons.push("Simulation: approval expansion behavior");
  }
  if (simulation["blacklisted"] === true) {
    reasons.push("Simulation: blacklist behavior");
  }
  if (simulation["ownerCanChangeBlacklist"] === true) {
    reasons.push("Simulation: owner can change blacklist");
  }
  if (reasons.length > 0) {
    return { level: "spam", reasons };
  }

  if (simulation["honeypot"] === true) {
    reasons.push("Simulation: honeypot behavior");
  }
  if (simulation["paused"] === true) {
    reasons.push("Simulation: token paused");
  }
  if (simulation["frozen"] === true) {
    reasons.push("Simulation: account frozen");
  }
  if (simulation["cannotSellAll"] === true) {
    reasons.push("Simulation: cannot sell full balance");
  }
  if (simulation["sellable"] === false) {
    reasons.push("Simulation: sellability check failed");
  }
  if (reasons.length > 0) {
    return { level: "unsellable", reasons };
  }

  const hardBlockReasons: string[] = [];
  const buyTaxBps = simulation["buyTaxBps"];
  const sellTaxBps = simulation["sellTaxBps"];
  if (typeof buyTaxBps === "number" && buyTaxBps > maxAutoEligibleTokenTaxBps) {
    hardBlockReasons.push(`Simulation: buy tax ${buyTaxBps} bps`);
  }
  if (typeof sellTaxBps === "number" && sellTaxBps > maxAutoEligibleTokenTaxBps) {
    hardBlockReasons.push(`Simulation: sell tax ${sellTaxBps} bps`);
  }
  if (simulation["proxyUpgradeRisk"] === true) {
    hardBlockReasons.push("Simulation: proxy upgrade risk");
  }
  if (simulation["hiddenOwner"] === true) {
    hardBlockReasons.push("Simulation: hidden owner");
  }
  if (simulation["ownerCanChangeBalance"] === true) {
    hardBlockReasons.push("Simulation: owner can change balances");
  }
  if (simulation["ownerCanTakeBackOwnership"] === true) {
    hardBlockReasons.push("Simulation: owner can take back ownership");
  }
  if (simulation["ownerCanChangeFees"] === true) {
    hardBlockReasons.push("Simulation: owner can change fees");
  }
  if (simulation["ownerCanChangeTradingRules"] === true) {
    hardBlockReasons.push("Simulation: owner can change trading rules");
  }
  if (simulation["supplyMutable"] === true) {
    hardBlockReasons.push("Simulation: mutable token supply");
  }
  if (simulation["ownerCanMint"] === true) {
    hardBlockReasons.push("Simulation: owner can mint");
  }
  if (hardBlockReasons.length > 0) {
    return { level: "suspicious", reasons: hardBlockReasons, executionEligibility: "HARD_BLOCKED" };
  }

  if (simulation["feeOnTransfer"] === true) {
    reasons.push("Simulation: fee-on-transfer behavior");
  }
  if (typeof buyTaxBps === "number" && buyTaxBps > 0) {
    reasons.push(`Simulation: buy tax ${buyTaxBps} bps`);
  }
  if (typeof sellTaxBps === "number" && sellTaxBps > 0) {
    reasons.push(`Simulation: sell tax ${sellTaxBps} bps`);
  }
  if (simulation["rebasing"] === true) {
    reasons.push("Simulation: rebasing balance behavior");
  }
  if (reasons.length > 0) {
    return { level: "suspicious", reasons, executionEligibility: "AUTO_ELIGIBLE" };
  }

  return { level: "safe", reasons: ["Simulation: no blocking behavior detected"] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSafeReason(value: unknown): value is string {
  return typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= 160 &&
    !value.includes("<") &&
    !value.includes(">") &&
    !containsUnsafeLogText(value);
}

function invalidFeedEntry(message: string, entry: unknown): SweepDustError {
  return new SweepDustError(message, "INVARIANT_FAILED", { entry });
}
