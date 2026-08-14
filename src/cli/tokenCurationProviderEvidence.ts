import { writeFileSync } from "node:fs";

import { parseTokenRegistry } from "../config/tokenRegistry.js";
import { SweepDustError } from "../domain/errors.js";
import { readBoundedJsonResponse } from "../security/boundedHttp.js";
import {
  hasCompleteGoPlusTokenRisk,
  hasUnsafeGoPlusOwnerOrControlRisk,
  parseGoPlusTaxBps,
} from "../risk/goPlusTokenRisk.js";
import type { HexAddress, TokenMetadata } from "../domain/types.js";
import { readOperatorJsonArtifact } from "./operatorArtifact.js";

interface TokenCurationProviderEvidenceCliInput {
  argv?: string[];
  env?: NodeJS.ProcessEnv;
  fetchProviderEvidence?: FetchProviderEvidence;
}

interface ProviderEvidenceResponse {
  ok: boolean;
  status: number;
  body?: ReadableStream<Uint8Array> | null;
  text: () => Promise<string>;
}

type FetchProviderEvidence = (
  url: string,
  init: { signal?: AbortSignal; headers?: Record<string, string>; redirect?: RequestRedirect },
) => Promise<ProviderEvidenceResponse>;

interface ProviderEvidenceArtifact {
  generatedAtUnixSeconds: number;
  metadata: MetadataEvidence[];
  liquidity: LiquidityEvidence[];
  sellability: SellabilityEvidence[];
  security: SecurityEvidence[];
}

interface MetadataEvidence {
  chainId: number;
  token: HexAddress;
  symbol: string;
  decimals: number;
  verified: true;
}

interface LiquidityEvidence {
  chainId: number;
  token: HexAddress;
  liquidityUsd: string;
}

interface SellabilityEvidence {
  chainId: number;
  token: HexAddress;
  sellable: boolean;
  buyTaxBps: number;
  sellTaxBps: number;
}

interface SecurityEvidence {
  chainId: number;
  token: HexAddress;
  honeypot: boolean;
  blacklisted: boolean;
  paused: boolean;
  frozen: boolean;
  proxy: boolean;
  ownerCanMint: boolean;
  ownerCanChangeFees: boolean;
  ownerCanChangeBlacklist: boolean;
  sanctionsRisk: boolean;
  coverage: SecurityEvidenceCoverage;
}

interface SecurityEvidenceCoverage {
  honeypot: boolean;
  blacklisted: boolean;
  paused: boolean;
  frozen: boolean;
  proxy: boolean;
  ownerCanMint: boolean;
  ownerCanChangeFees: boolean;
  ownerCanChangeBlacklist: boolean;
  sanctionsRisk: boolean;
}

const evmAddressPattern = /^0x[0-9a-fA-F]{40}$/;
const externalLookupConsent = "SEND_TOKEN_ADDRESSES_TO_EXTERNAL_PROVIDERS";
const defaultDexScreenerBaseUrl = "https://api.dexscreener.com/";
const defaultGeckoTerminalBaseUrl = "https://api.geckoterminal.com/api/v2/";
const defaultGoPlusBaseUrl = "https://api.gopluslabs.io/api/v1/";
const defaultTimeoutMs = 8_000;
const maxTimeoutMs = 30_000;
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
const unsafeExecutionKeys = new Set([
  "authorizationList",
  "calldata",
  "calls",
  "data",
  "permit",
  "pollingId",
  "quoteId",
  "recipient",
  "spender",
  "target",
  "transaction",
  "transactionHash",
  "transactionRequest",
  "txHash",
  "userOp",
  "userOperation",
  "value",
]);

export async function runTokenCurationProviderEvidenceCli(input: TokenCurationProviderEvidenceCliInput = {}): Promise<string> {
  const argv = input.argv ?? process.argv;
  const env = input.env ?? process.env;
  const draftPath = stringArg(argv, "--draft") ?? env["SWEEP_DUST_TOKEN_CURATION_DRAFT_PATH"];
  if (!draftPath) {
    throw new SweepDustError("Token curation provider evidence requires --draft or SWEEP_DUST_TOKEN_CURATION_DRAFT_PATH", "INVARIANT_FAILED");
  }
  const rawDraft = readOperatorJsonArtifact(draftPath, "Token curation draft artifact");
  rejectExecutionShapedFields(rawDraft);
  const draft = parseTokenRegistry(rawDraft);
  const hasInjectedProviderTransport = input.fetchProviderEvidence !== undefined;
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
  const timeoutMs = timeoutMsFromEnv(env);
  if (argv.includes("--preflight")) {
    return JSON.stringify({
      ok: true,
      result: {
        draftEntryCount: draft.length,
        externalLookupConsentConfigured: env["SWEEP_DUST_TOKEN_CURATION_EXTERNAL_LOOKUP_CONSENT"] === externalLookupConsent,
        externalLookupFlagPresent: argv.includes("--allow-external-token-address-lookup"),
        providerBaseUrlsHttps: [dexScreenerBaseUrl, geckoTerminalBaseUrl, goPlusBaseUrl].every((url) => url.protocol === "https:"),
        timeoutMs,
        dexScreenerSupportedCount: draft.filter((token) => dexScreenerChainSlugs.has(token.chainId)).length,
        geckoTerminalSupportedCount: draft.filter((token) => geckoTerminalNetworks.has(token.chainId)).length,
        unsupportedLiquidityChainCount: draft.filter((token) =>
          !dexScreenerChainSlugs.has(token.chainId) && !geckoTerminalNetworks.has(token.chainId)
        ).length,
        outputRequiredForFetch: true,
        nextAction: env["SWEEP_DUST_TOKEN_CURATION_EXTERNAL_LOOKUP_CONSENT"] === externalLookupConsent &&
            argv.includes("--allow-external-token-address-lookup")
          ? "run_curation_provider_evidence"
          : "set_external_lookup_consent_and_allow_flag",
      },
    }, null, 2);
  }
  const outputPath = stringArg(argv, "--output") ?? env["SWEEP_DUST_TOKEN_CURATION_PROVIDER_EVIDENCE_PATH"];
  if (!outputPath) {
    throw new SweepDustError("Token curation provider evidence requires --output or SWEEP_DUST_TOKEN_CURATION_PROVIDER_EVIDENCE_PATH", "INVARIANT_FAILED");
  }
  if (!argv.includes("--allow-external-token-address-lookup")) {
    throw new SweepDustError(
      "Token curation provider evidence requires --allow-external-token-address-lookup before sending token addresses to external providers",
      "INVARIANT_FAILED",
    );
  }
  if (env["SWEEP_DUST_TOKEN_CURATION_EXTERNAL_LOOKUP_CONSENT"] !== externalLookupConsent) {
    throw new SweepDustError(
      `Token curation provider evidence requires SWEEP_DUST_TOKEN_CURATION_EXTERNAL_LOOKUP_CONSENT=${externalLookupConsent}`,
      "INVARIANT_FAILED",
      { env: "SWEEP_DUST_TOKEN_CURATION_EXTERNAL_LOOKUP_CONSENT" },
    );
  }

  const fetchProviderEvidence = input.fetchProviderEvidence ?? fetchWithTimeout;
  const goPlusApiToken = env["SWEEP_DUST_GOPLUS_API_TOKEN"]?.trim();
  const artifact: ProviderEvidenceArtifact = {
    generatedAtUnixSeconds: Math.floor(Date.now() / 1_000),
    metadata: [],
    liquidity: [],
    sellability: [],
    security: [],
  };
  const skipped: Array<{ codes: string[] }> = [];

  for (const token of draft) {
    const result = await collectTokenEvidence(token, {
      dexScreenerBaseUrl,
      geckoTerminalBaseUrl,
      goPlusBaseUrl,
      ...(goPlusApiToken ? { goPlusApiToken } : {}),
      fetchProviderEvidence,
      timeoutMs,
    });
    if ("codes" in result) {
      skipped.push(result);
      continue;
    }
    artifact.metadata.push(result.metadata);
    artifact.liquidity.push(result.liquidity);
    artifact.sellability.push(result.sellability);
    artifact.security.push(result.security);
  }

  writeFileSync(outputPath, `${JSON.stringify(artifact, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
  return JSON.stringify({
    ok: true,
    result: {
      draftEntryCount: draft.length,
      metadataEvidenceCount: artifact.metadata.length,
      liquidityEvidenceCount: artifact.liquidity.length,
      sellabilityEvidenceCount: artifact.sellability.length,
      securityEvidenceCount: artifact.security.length,
      skippedCount: skipped.length,
      skippedCodeCounts: countSkippedCodes(skipped),
      outputWritten: true,
    },
  }, null, 2);
}

async function collectTokenEvidence(
  token: TokenMetadata,
  options: {
    dexScreenerBaseUrl: URL;
    geckoTerminalBaseUrl: URL;
    goPlusBaseUrl: URL;
    goPlusApiToken?: string;
    fetchProviderEvidence: FetchProviderEvidence;
    timeoutMs: number;
  },
): Promise<
  | {
    metadata: MetadataEvidence;
    liquidity: LiquidityEvidence;
    sellability: SellabilityEvidence;
    security: SecurityEvidence;
  }
  | { codes: string[] }
> {
  const dexScreenerChainSlug = dexScreenerChainSlugs.get(token.chainId);
  const geckoTerminalNetwork = geckoTerminalNetworks.get(token.chainId);
  if (!dexScreenerChainSlug && !geckoTerminalNetwork) {
    return { codes: ["unsupported_liquidity_chain"] };
  }
  const liquidityResponse = dexScreenerChainSlug
    ? await fetchDexScreenerTokenPairs(token, dexScreenerChainSlug, options)
    : { codes: ["unsupported_dexscreener_chain"] };
  const geckoTerminalResponse = geckoTerminalNetwork && (
    "codes" in liquidityResponse || !liquidityResponse.metadataVerified
  )
    ? await fetchGeckoTerminalTokenPools(token, geckoTerminalNetwork, options)
    : undefined;
  const fallbackLiquidityResponse = "codes" in liquidityResponse && geckoTerminalResponse
    ? geckoTerminalResponse
    : liquidityResponse;
  if ("codes" in fallbackLiquidityResponse) {
    return fallbackLiquidityResponse;
  }
  if (
    !fallbackLiquidityResponse.metadataVerified &&
    (!geckoTerminalResponse || "codes" in geckoTerminalResponse || !geckoTerminalResponse.metadataVerified)
  ) {
    return { codes: ["metadata_unverified"] };
  }
  const goPlusResponse = await fetchGoPlusTokenSecurity(token, options);
  if ("codes" in goPlusResponse) {
    return goPlusResponse;
  }

  const metadata: MetadataEvidence = {
    chainId: token.chainId,
    token: token.token,
    symbol: token.symbol,
    decimals: token.decimals,
    verified: true,
  };
  return {
    metadata,
    liquidity: {
      chainId: token.chainId,
      token: token.token,
      liquidityUsd: numericPolicyString(fallbackLiquidityResponse.liquidityUsd),
    },
    sellability: {
      chainId: token.chainId,
      token: token.token,
      sellable: !goPlusResponse.honeypot,
      buyTaxBps: goPlusResponse.buyTaxBps,
      sellTaxBps: goPlusResponse.sellTaxBps,
    },
    security: {
      chainId: token.chainId,
      token: token.token,
      honeypot: goPlusResponse.honeypot,
      blacklisted: goPlusResponse.blacklisted,
      paused: false,
      frozen: false,
      proxy: goPlusResponse.proxy,
      ownerCanMint: goPlusResponse.ownerCanMint,
      ownerCanChangeFees: goPlusResponse.ownerCanChangeFees,
      ownerCanChangeBlacklist: false,
      sanctionsRisk: false,
      coverage: {
        honeypot: true,
        blacklisted: true,
        paused: false,
        frozen: false,
        proxy: true,
        ownerCanMint: true,
        ownerCanChangeFees: true,
        ownerCanChangeBlacklist: false,
        sanctionsRisk: false,
      },
    },
  };
}

async function fetchDexScreenerTokenPairs(
  token: TokenMetadata,
  chainSlug: string,
  options: {
    dexScreenerBaseUrl: URL;
    fetchProviderEvidence: FetchProviderEvidence;
    timeoutMs: number;
  },
): Promise<{ liquidityUsd: number; metadataVerified: boolean } | { codes: string[] }> {
  const url = new URL(`token-pairs/v1/${chainSlug}/${token.token}`, options.dexScreenerBaseUrl);
  const value = await fetchJson(url, options.fetchProviderEvidence, options.timeoutMs);
  if (!Array.isArray(value)) {
    return { codes: ["dexscreener_malformed"] };
  }
  const matchingPairs = value.filter((entry) =>
    isRecord(entry) &&
    (dexScreenerTokenSideMatches(entry["baseToken"], token) || dexScreenerTokenSideMatches(entry["quoteToken"], token))
  );
  if (matchingPairs.length === 0) {
    return { codes: ["metadata_unverified"] };
  }
  const liquidityUsd = Math.max(...matchingPairs.map(pairLiquidityUsd).filter((value) => value > 0), 0);
  if (liquidityUsd <= 0) {
    return { codes: ["low_liquidity"] };
  }
  return {
    liquidityUsd,
    metadataVerified: matchingPairs.some((entry) =>
      isRecord(entry) && (
        dexScreenerTokenMetadataMatches(entry["baseToken"], token) ||
        dexScreenerTokenMetadataMatches(entry["quoteToken"], token)
      )
    ),
  };
}

async function fetchGeckoTerminalTokenPools(
  token: TokenMetadata,
  network: string,
  options: {
    geckoTerminalBaseUrl: URL;
    fetchProviderEvidence: FetchProviderEvidence;
    timeoutMs: number;
  },
): Promise<{ liquidityUsd: number; metadataVerified: true } | { codes: string[] }> {
  const url = new URL(`networks/${network}/tokens/${token.token}/pools`, options.geckoTerminalBaseUrl);
  url.searchParams.set("include", "base_token,quote_token");
  const value = await fetchJson(url, options.fetchProviderEvidence, options.timeoutMs);
  if (!isRecord(value) || !Array.isArray(value["data"])) {
    return { codes: ["geckoterminal_malformed"] };
  }
  if (!geckoTerminalTokenMetadataMatches(value, token)) {
    return { codes: ["metadata_unverified"] };
  }
  const liquidityUsd = Math.max(...value["data"].map(geckoTerminalPoolLiquidityUsd).filter((value) => value > 0), 0);
  if (liquidityUsd <= 0) {
    return { codes: ["low_liquidity"] };
  }
  return { liquidityUsd, metadataVerified: true };
}

async function fetchGoPlusTokenSecurity(
  token: TokenMetadata,
  options: {
    goPlusBaseUrl: URL;
    goPlusApiToken?: string;
    fetchProviderEvidence: FetchProviderEvidence;
    timeoutMs: number;
  },
): Promise<{
  honeypot: boolean;
  blacklisted: boolean;
  proxy: boolean;
  ownerCanMint: boolean;
  ownerCanChangeFees: boolean;
  buyTaxBps: number;
  sellTaxBps: number;
} | { codes: string[] }> {
  const url = new URL(`token_security/${token.chainId}`, options.goPlusBaseUrl);
  url.searchParams.set("contract_addresses", token.token);
  const value = await fetchJson(
    url,
    options.fetchProviderEvidence,
    options.timeoutMs,
    goPlusAuthorizationHeaders(url, options.goPlusApiToken),
  );
  if (!isRecord(value) || !(value["code"] === 1 || value["code"] === "1") || !isRecord(value["result"])) {
    return { codes: ["goplus_malformed"] };
  }
  const risk = recordValueByCaseInsensitiveKey(value["result"], token.token);
  if (!isRecord(risk)) {
    return { codes: ["goplus_missing_token"] };
  }
  if (!hasCompleteGoPlusTokenRisk(risk)) {
    return { codes: ["goplus_incomplete"] };
  }
  if (hasUnsafeGoPlusOwnerOrControlRisk(risk)) {
    return { codes: ["goplus_unsafe_owner_control"] };
  }
  const buyTaxBps = parseGoPlusTaxBps(risk["buy_tax"]);
  const sellTaxBps = parseGoPlusTaxBps(risk["sell_tax"]);
  if (buyTaxBps === undefined || sellTaxBps === undefined) {
    return { codes: ["goplus_incomplete"] };
  }
  return {
    honeypot: enabledRiskFlag(risk["is_honeypot"]) || enabledRiskFlag(risk["cannot_sell_all"]),
    blacklisted: enabledRiskFlag(risk["is_blacklisted"]),
    proxy: enabledRiskFlag(risk["is_proxy"]),
    ownerCanMint: enabledRiskFlag(risk["is_mintable"]),
    ownerCanChangeFees: enabledRiskFlag(risk["slippage_modifiable"]) || enabledRiskFlag(risk["personal_slippage_modifiable"]),
    buyTaxBps,
    sellTaxBps,
  };
}

async function fetchJson(
  url: URL,
  fetchProviderEvidence: FetchProviderEvidence,
  timeoutMs: number,
  headers: Record<string, string> = {},
): Promise<unknown> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchProviderEvidence(url.toString(), {
      signal: controller.signal,
      redirect: "error",
      headers: {
        accept: "application/json",
        ...headers,
      },
    });
    if (!response.ok) {
      return {};
    }
    return await readBoundedJsonResponse(response);
  } catch {
    return {};
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchWithTimeout(
  url: string,
  init: { signal?: AbortSignal; headers?: Record<string, string>; redirect?: RequestRedirect },
): Promise<ProviderEvidenceResponse> {
  const response = await fetch(url, init);
  return {
    ok: response.ok,
    status: response.status,
    body: response.body,
    text: () => response.text(),
  };
}

function rejectExecutionShapedFields(value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      rejectExecutionShapedFields(item);
    }
    return;
  }
  if (!isRecord(value)) {
    return;
  }
  for (const [key, nested] of Object.entries(value)) {
    if (unsafeExecutionKeys.has(key)) {
      throw new SweepDustError("Token curation provider evidence input contains execution-shaped fields", "INVARIANT_FAILED");
    }
    rejectExecutionShapedFields(nested);
  }
}

function dexScreenerTokenSideMatches(value: unknown, token: TokenMetadata): boolean {
  if (!isRecord(value) || typeof value["address"] !== "string") {
    return false;
  }
  return value["address"].toLowerCase() === token.token.toLowerCase();
}

function dexScreenerTokenMetadataMatches(value: unknown, token: TokenMetadata): boolean {
  if (!dexScreenerTokenSideMatches(value, token) || !isRecord(value)) {
    return false;
  }
  const symbol = typeof value["symbol"] === "string" ? value["symbol"] : "";
  const decimals = parseNonNegativeInteger(value["decimals"]);
  return symbol.toUpperCase() === token.symbol.toUpperCase() && decimals === token.decimals;
}

function pairLiquidityUsd(pair: unknown): number {
  if (!isRecord(pair) || !isRecord(pair["liquidity"])) {
    return 0;
  }
  return parseNonNegativeNumber(pair["liquidity"]["usd"]) ?? 0;
}

function recordValueByCaseInsensitiveKey(record: Record<string, unknown>, key: string): unknown {
  return record[key] ?? record[Object.keys(record).find((candidate) => candidate.toLowerCase() === key.toLowerCase()) ?? ""];
}

function geckoTerminalTokenMetadataMatches(value: Record<string, unknown>, token: TokenMetadata): boolean {
  const included = Array.isArray(value["included"]) ? value["included"] : [];
  return included.some((entry) => {
    if (!isRecord(entry) || !isRecord(entry["attributes"])) {
      return false;
    }
    const attributes = entry["attributes"];
    const address = typeof attributes["address"] === "string" ? attributes["address"].toLowerCase() : "";
    const id = typeof entry["id"] === "string" ? entry["id"].toLowerCase() : "";
    const symbol = typeof attributes["symbol"] === "string" ? attributes["symbol"] : "";
    const decimals = parseNonNegativeInteger(attributes["decimals"]);
    const addressMatches = address === token.token || id.endsWith(`_${token.token}`);
    const symbolMatches = symbol.toUpperCase() === token.symbol.toUpperCase();
    const decimalsMatch = decimals === token.decimals;
    return addressMatches && symbolMatches && decimalsMatch;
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
  return value === true || value === 1 || value === "1";
}

function parseProviderTaxBps(value: unknown): number {
  if (value === undefined || value === null || value === "" || value === "0") {
    return 0;
  }
  if (typeof value !== "number" && typeof value !== "string") {
    return 0;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return 0;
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
  const parsed = parseNonNegativeInteger(env["SWEEP_DUST_TOKEN_CURATION_PROVIDER_TIMEOUT_MS"]);
  if (parsed === undefined) {
    return defaultTimeoutMs;
  }
  return Math.min(parsed, maxTimeoutMs);
}

function countSkippedCodes(skipped: Array<{ codes: string[] }>): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const entry of skipped) {
    for (const code of entry.codes) {
      counts[code] = (counts[code] ?? 0) + 1;
    }
  }
  return Object.fromEntries(Object.entries(counts).sort(([left], [right]) => left.localeCompare(right)));
}

function stringArg(argv: string[], flag: string): string | undefined {
  const index = argv.indexOf(flag);
  if (index === -1) {
    return undefined;
  }
  const value = argv[index + 1];
  return value && !value.startsWith("--") ? value : undefined;
}

function parseNonNegativeNumber(value: unknown): number | undefined {
  const parsed = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN;
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

function parseNonNegativeInteger(value: unknown): number | undefined {
  const parsed = parseNonNegativeNumber(value);
  return parsed !== undefined && Number.isSafeInteger(parsed) ? parsed : undefined;
}

function numericPolicyString(value: number): string {
  return Number.isInteger(value) ? value.toFixed(0) : String(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
