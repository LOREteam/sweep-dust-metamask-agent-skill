import { writeFileSync } from "node:fs";

import { parseTokenRegistry } from "../config/tokenRegistry.js";
import { SweepDustError } from "../domain/errors.js";
import type { HexAddress, TokenMetadata } from "../domain/types.js";
import { readOperatorJsonArtifact } from "./operatorArtifact.js";

interface TokenCurationPositiveEvidenceCliInput {
  argv?: string[];
  env?: NodeJS.ProcessEnv;
}

interface ProviderEvidenceArtifact {
  generatedAtUnixSeconds?: number;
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
  verified: boolean;
}

interface LiquidityEvidence {
  chainId: number;
  token: HexAddress;
  liquidityUsd: number;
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

interface PositiveEvidenceEntry {
  chainId: number;
  token: HexAddress;
  metadata: {
    symbol: string;
    decimals: number;
    verified: true;
  };
  liquidity: {
    liquidityUsd: string;
  };
  sellability: {
    sellable: true;
    buyTaxBps: number;
    sellTaxBps: number;
  };
  security: SecurityEvidenceFields;
}

type SecurityEvidenceFields = Omit<SecurityEvidence, "chainId" | "token">;

const evmAddressPattern = /^0x[0-9a-fA-F]{40}$/;
const safeSymbolPattern = /^[A-Za-z0-9._-]{1,32}$/;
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

export function runTokenCurationPositiveEvidenceCli(input: TokenCurationPositiveEvidenceCliInput = {}): string {
  const argv = input.argv ?? process.argv;
  const env = input.env ?? process.env;
  const draftPath = stringArg(argv, "--draft") ?? env["SWEEP_DUST_TOKEN_CURATION_DRAFT_PATH"];
  if (!draftPath) {
    throw new SweepDustError("Token curation positive evidence requires --draft or SWEEP_DUST_TOKEN_CURATION_DRAFT_PATH", "INVARIANT_FAILED");
  }
  const providerEvidencePath = stringArg(argv, "--provider-evidence") ?? env["SWEEP_DUST_TOKEN_CURATION_PROVIDER_EVIDENCE_PATH"];
  if (!providerEvidencePath) {
    throw new SweepDustError("Token curation positive evidence requires --provider-evidence or SWEEP_DUST_TOKEN_CURATION_PROVIDER_EVIDENCE_PATH", "INVARIANT_FAILED");
  }
  const outputPath = stringArg(argv, "--output") ?? env["SWEEP_DUST_TOKEN_CURATION_POSITIVE_EVIDENCE_PATH"];
  if (!outputPath) {
    throw new SweepDustError("Token curation positive evidence requires --output or SWEEP_DUST_TOKEN_CURATION_POSITIVE_EVIDENCE_PATH", "INVARIANT_FAILED");
  }
  const maxTaxBps = nonNegativeIntegerArg(argv, "--max-tax-bps") ?? nonNegativeIntegerEnv(env, "SWEEP_DUST_TOKEN_CURATION_MAX_TAX_BPS") ?? 100;

  const rawDraft = readOperatorJsonArtifact(draftPath, "Token curation draft artifact");
  rejectExecutionShapedFields(rawDraft);
  const draft = parseTokenRegistry(rawDraft);
  const providerEvidence = parseProviderEvidenceArtifact(readOperatorJsonArtifact(
    providerEvidencePath,
    "Token curation provider evidence artifact",
  ));
  const providerMaps = providerEvidenceMaps(providerEvidence);
  const positiveEvidence: PositiveEvidenceEntry[] = [];
  const skipped: Array<{ codes: string[] }> = [];

  for (const token of draft) {
    const codes = positiveEvidenceCodes(token, providerMaps, { maxTaxBps });
    if (codes.length > 0) {
      skipped.push({ codes });
      continue;
    }
    positiveEvidence.push(positiveEvidenceEntry(token, providerMaps));
  }

  writeFileSync(outputPath, `${JSON.stringify({
    generatedAtUnixSeconds: providerEvidence.generatedAtUnixSeconds ?? Math.floor(Date.now() / 1_000),
    evidence: positiveEvidence.sort((left, right) =>
      left.chainId - right.chainId ||
      left.metadata.symbol.localeCompare(right.metadata.symbol) ||
      left.token.localeCompare(right.token)
    ),
  }, null, 2)}\n`, { encoding: "utf8", flag: "wx" });

  return JSON.stringify({
    ok: true,
    result: {
      draftEntryCount: draft.length,
      positiveEvidenceEntryCount: positiveEvidence.length,
      skippedCount: skipped.length,
      skippedCodeCounts: countSkippedCodes(skipped),
      outputWritten: true,
    },
  }, null, 2);
}

function providerEvidenceMaps(providerEvidence: ProviderEvidenceArtifact): {
  metadata: Map<string, MetadataEvidence>;
  liquidity: Map<string, LiquidityEvidence>;
  sellability: Map<string, SellabilityEvidence>;
  security: Map<string, SecurityEvidence>;
} {
  return {
    metadata: new Map(providerEvidence.metadata.map((entry) => [evidenceKey(entry), entry])),
    liquidity: new Map(providerEvidence.liquidity.map((entry) => [evidenceKey(entry), entry])),
    sellability: new Map(providerEvidence.sellability.map((entry) => [evidenceKey(entry), entry])),
    security: new Map(providerEvidence.security.map((entry) => [evidenceKey(entry), entry])),
  };
}

function positiveEvidenceCodes(
  token: TokenMetadata,
  maps: ReturnType<typeof providerEvidenceMaps>,
  policy: { maxTaxBps: number },
): string[] {
  const key = `${token.chainId}:${token.token}`;
  const metadata = maps.metadata.get(key);
  const liquidity = maps.liquidity.get(key);
  const sellability = maps.sellability.get(key);
  const security = maps.security.get(key);
  const codes: string[] = [];

  if (!metadata) {
    codes.push("missing_metadata");
  } else if (!metadata.verified || metadata.symbol !== token.symbol || metadata.decimals !== token.decimals) {
    codes.push("metadata_mismatch");
  }
  if (!liquidity) {
    codes.push("missing_liquidity");
  } else if (liquidity.liquidityUsd <= 0) {
    codes.push("low_liquidity");
  }
  if (!sellability) {
    codes.push("missing_sellability");
  } else {
    if (!sellability.sellable) {
      codes.push("not_sellable");
    }
    if (sellability.buyTaxBps > policy.maxTaxBps || sellability.sellTaxBps > policy.maxTaxBps) {
      codes.push("high_tax");
    }
  }
  if (!security) {
    codes.push("missing_security");
  } else {
    if (!hasCompleteSecurityCoverage(security.coverage)) {
      codes.push("incomplete_security_coverage");
    }
    if (securityRiskFlags(security).length > 0) {
      codes.push("security_risk");
    }
  }
  return [...new Set(codes)];
}

function positiveEvidenceEntry(
  token: TokenMetadata,
  maps: ReturnType<typeof providerEvidenceMaps>,
): PositiveEvidenceEntry {
  const key = `${token.chainId}:${token.token}`;
  const metadata = requiredMapValue(maps.metadata, key);
  const liquidity = requiredMapValue(maps.liquidity, key);
  const sellability = requiredMapValue(maps.sellability, key);
  const security = requiredMapValue(maps.security, key);
  return {
    chainId: token.chainId,
    token: token.token,
    metadata: {
      symbol: metadata.symbol,
      decimals: metadata.decimals,
      verified: true,
    },
    liquidity: {
      liquidityUsd: numericPolicyString(liquidity.liquidityUsd),
    },
    sellability: {
      sellable: true,
      buyTaxBps: sellability.buyTaxBps,
      sellTaxBps: sellability.sellTaxBps,
    },
    security: {
      honeypot: security.honeypot,
      blacklisted: security.blacklisted,
      paused: security.paused,
      frozen: security.frozen,
      proxy: security.proxy,
      ownerCanMint: security.ownerCanMint,
      ownerCanChangeFees: security.ownerCanChangeFees,
      ownerCanChangeBlacklist: security.ownerCanChangeBlacklist,
      sanctionsRisk: security.sanctionsRisk,
      coverage: { ...security.coverage },
    },
  };
}

function parseProviderEvidenceArtifact(value: unknown): ProviderEvidenceArtifact {
  rejectExecutionShapedFields(value);
  if (!isRecord(value)) {
    throw new SweepDustError("Invalid token curation provider evidence artifact", "INVARIANT_FAILED");
  }
  const generatedAtUnixSeconds = value["generatedAtUnixSeconds"];
  if (
    generatedAtUnixSeconds !== undefined &&
    (typeof generatedAtUnixSeconds !== "number" || !Number.isSafeInteger(generatedAtUnixSeconds) || generatedAtUnixSeconds <= 0)
  ) {
    throw new SweepDustError("Invalid token curation provider evidence timestamp", "INVARIANT_FAILED");
  }
  const artifact: ProviderEvidenceArtifact = {
    ...(generatedAtUnixSeconds === undefined ? {} : { generatedAtUnixSeconds }),
    metadata: requiredArray(value, "metadata").map(parseMetadataEvidence),
    liquidity: requiredArray(value, "liquidity").map(parseLiquidityEvidence),
    sellability: requiredArray(value, "sellability").map(parseSellabilityEvidence),
    security: requiredArray(value, "security").map(parseSecurityEvidence),
  };
  assertUniqueProviderEvidence(artifact.metadata, "metadata");
  assertUniqueProviderEvidence(artifact.liquidity, "liquidity");
  assertUniqueProviderEvidence(artifact.sellability, "sellability");
  assertUniqueProviderEvidence(artifact.security, "security");
  return artifact;
}

function assertUniqueProviderEvidence(
  entries: Array<{ chainId: number; token: HexAddress }>,
  kind: "metadata" | "liquidity" | "sellability" | "security",
): void {
  const seen = new Set<string>();
  for (const entry of entries) {
    const key = evidenceKey(entry);
    if (seen.has(key)) {
      throw new SweepDustError(`Token curation provider ${kind} evidence contains duplicate token entries`, "INVARIANT_FAILED");
    }
    seen.add(key);
  }
}

function parseMetadataEvidence(value: unknown): MetadataEvidence {
  if (!isRecord(value)) {
    throw new SweepDustError("Invalid token metadata evidence entry", "INVARIANT_FAILED");
  }
  const chainId = parseChainId(value["chainId"]);
  const token = parseTokenAddress(value["token"]);
  const symbol = value["symbol"];
  const decimals = value["decimals"];
  const verified = value["verified"];
  if (
    chainId === undefined ||
    token === undefined ||
    typeof symbol !== "string" ||
    !safeSymbolPattern.test(symbol) ||
    typeof decimals !== "number" ||
    !Number.isSafeInteger(decimals) ||
    decimals < 0 ||
    decimals > 36 ||
    typeof verified !== "boolean"
  ) {
    throw new SweepDustError("Invalid token metadata evidence entry", "INVARIANT_FAILED");
  }
  return { chainId, token, symbol, decimals, verified };
}

function parseLiquidityEvidence(value: unknown): LiquidityEvidence {
  if (!isRecord(value)) {
    throw new SweepDustError("Invalid token liquidity evidence entry", "INVARIANT_FAILED");
  }
  const chainId = parseChainId(value["chainId"]);
  const token = parseTokenAddress(value["token"]);
  const liquidityUsd = parseNonNegativeNumber(value["liquidityUsd"]);
  if (chainId === undefined || token === undefined || liquidityUsd === undefined) {
    throw new SweepDustError("Invalid token liquidity evidence entry", "INVARIANT_FAILED");
  }
  return { chainId, token, liquidityUsd };
}

function parseSellabilityEvidence(value: unknown): SellabilityEvidence {
  if (!isRecord(value)) {
    throw new SweepDustError("Invalid token sellability evidence entry", "INVARIANT_FAILED");
  }
  const chainId = parseChainId(value["chainId"]);
  const token = parseTokenAddress(value["token"]);
  const sellable = value["sellable"];
  const buyTaxBps = parseNonNegativeInteger(value["buyTaxBps"] ?? 0);
  const sellTaxBps = parseNonNegativeInteger(value["sellTaxBps"] ?? 0);
  if (chainId === undefined || token === undefined || typeof sellable !== "boolean" || buyTaxBps === undefined || sellTaxBps === undefined) {
    throw new SweepDustError("Invalid token sellability evidence entry", "INVARIANT_FAILED");
  }
  return { chainId, token, sellable, buyTaxBps, sellTaxBps };
}

function parseSecurityEvidence(value: unknown): SecurityEvidence {
  if (!isRecord(value)) {
    throw new SweepDustError("Invalid token security evidence entry", "INVARIANT_FAILED");
  }
  const chainId = parseChainId(value["chainId"]);
  const token = parseTokenAddress(value["token"]);
  const coverage = value["coverage"];
  if (chainId === undefined || token === undefined) {
    throw new SweepDustError("Invalid token security evidence entry", "INVARIANT_FAILED");
  }
  if (!isRecord(coverage)) {
    throw new SweepDustError("Invalid token security evidence entry", "INVARIANT_FAILED");
  }
  return {
    chainId,
    token,
    honeypot: requiredBoolean(value, "honeypot", "Invalid token security evidence entry"),
    blacklisted: requiredBoolean(value, "blacklisted", "Invalid token security evidence entry"),
    paused: requiredBoolean(value, "paused", "Invalid token security evidence entry"),
    frozen: requiredBoolean(value, "frozen", "Invalid token security evidence entry"),
    proxy: requiredBoolean(value, "proxy", "Invalid token security evidence entry"),
    ownerCanMint: requiredBoolean(value, "ownerCanMint", "Invalid token security evidence entry"),
    ownerCanChangeFees: requiredBoolean(value, "ownerCanChangeFees", "Invalid token security evidence entry"),
    ownerCanChangeBlacklist: requiredBoolean(value, "ownerCanChangeBlacklist", "Invalid token security evidence entry"),
    sanctionsRisk: requiredBoolean(value, "sanctionsRisk", "Invalid token security evidence entry"),
    coverage: {
      honeypot: requiredBoolean(coverage, "honeypot", "Invalid token security evidence entry"),
      blacklisted: requiredBoolean(coverage, "blacklisted", "Invalid token security evidence entry"),
      paused: requiredBoolean(coverage, "paused", "Invalid token security evidence entry"),
      frozen: requiredBoolean(coverage, "frozen", "Invalid token security evidence entry"),
      proxy: requiredBoolean(coverage, "proxy", "Invalid token security evidence entry"),
      ownerCanMint: requiredBoolean(coverage, "ownerCanMint", "Invalid token security evidence entry"),
      ownerCanChangeFees: requiredBoolean(coverage, "ownerCanChangeFees", "Invalid token security evidence entry"),
      ownerCanChangeBlacklist: requiredBoolean(
        coverage,
        "ownerCanChangeBlacklist",
        "Invalid token security evidence entry",
      ),
      sanctionsRisk: requiredBoolean(coverage, "sanctionsRisk", "Invalid token security evidence entry"),
    },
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
      throw new SweepDustError("Token curation provider evidence contains execution-shaped fields", "INVARIANT_FAILED");
    }
    rejectExecutionShapedFields(nested);
  }
}

function securityRiskFlags(security: SecurityEvidence): string[] {
  return [
    "honeypot",
    "blacklisted",
    "paused",
    "frozen",
    "proxy",
    "ownerCanMint",
    "ownerCanChangeFees",
    "ownerCanChangeBlacklist",
    "sanctionsRisk",
  ].filter((field) => security[field as keyof SecurityEvidence] === true);
}

function hasCompleteSecurityCoverage(coverage: SecurityEvidenceCoverage): boolean {
  return Object.values(coverage).every((covered) => covered);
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

function evidenceKey(entry: { chainId: number; token: HexAddress }): string {
  return `${entry.chainId}:${entry.token}`;
}

function requiredMapValue<T>(map: Map<string, T>, key: string): T {
  const value = map.get(key);
  if (!value) {
    throw new SweepDustError("Token curation positive evidence invariant failed", "INVARIANT_FAILED");
  }
  return value;
}

function requiredArray(value: Record<string, unknown>, key: string): unknown[] {
  const nested = value[key];
  if (!Array.isArray(nested)) {
    throw new SweepDustError("Invalid token curation provider evidence artifact", "INVARIANT_FAILED");
  }
  return nested;
}

function requiredBoolean(value: Record<string, unknown>, key: string, message: string): boolean {
  const nested = value[key];
  if (typeof nested !== "boolean") {
    throw new SweepDustError(message, "INVARIANT_FAILED");
  }
  return nested;
}

function parseChainId(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function parseTokenAddress(value: unknown): HexAddress | undefined {
  return typeof value === "string" && evmAddressPattern.test(value) ? value.toLowerCase() as HexAddress : undefined;
}

function stringArg(argv: string[], flag: string): string | undefined {
  const index = argv.indexOf(flag);
  if (index === -1) {
    return undefined;
  }
  const value = argv[index + 1];
  return value && !value.startsWith("--") ? value : undefined;
}

function nonNegativeIntegerArg(argv: string[], flag: string): number | undefined {
  const value = stringArg(argv, flag);
  return value === undefined ? undefined : parseNonNegativeInteger(value);
}

function nonNegativeIntegerEnv(env: NodeJS.ProcessEnv, key: string): number | undefined {
  const value = env[key];
  return value === undefined || value === "" ? undefined : parseNonNegativeInteger(value);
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
