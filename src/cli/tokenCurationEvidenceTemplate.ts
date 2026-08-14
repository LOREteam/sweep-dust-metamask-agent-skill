import { writeFileSync } from "node:fs";

import { parseTokenRegistry } from "../config/tokenRegistry.js";
import { SweepDustError } from "../domain/errors.js";
import type { HexAddress, RiskLevel, TokenMetadata } from "../domain/types.js";
import type { RiskTokenEntry } from "../risk/riskEngine.js";
import { parseTokenSafetyFeed } from "../risk/tokenSafetyFeed.js";
import { readOperatorJsonArtifact } from "./operatorArtifact.js";

interface TokenCurationEvidenceTemplateCliInput {
  argv?: string[];
  env?: NodeJS.ProcessEnv;
}

interface EvidenceTemplateEntry {
  chainId: number;
  token: HexAddress;
  symbol: string;
  metadataVerified: boolean;
  sellable: boolean;
  liquidityUsd: string;
  buyTaxBps: number;
  sellTaxBps: number;
  honeypot: boolean;
  blacklisted: boolean;
  paused: boolean;
  frozen: boolean;
  proxy: boolean;
  ownerCanMint: boolean;
  ownerCanChangeFees: boolean;
  ownerCanChangeBlacklist: boolean;
  sanctionsRisk: boolean;
  reviewStatus: "needs_positive_evidence" | "blocked_by_safety_feed" | "positive_evidence_collected";
  safetyFeedLevel?: RiskLevel;
}

interface PositiveEvidenceEntry {
  chainId: number;
  token: HexAddress;
  metadata: {
    symbol: string;
    decimals: number;
    verified: boolean;
  };
  liquidity: {
    liquidityUsd: number;
  };
  sellability: {
    sellable: boolean;
    buyTaxBps: number;
    sellTaxBps: number;
  };
  security: {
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
  };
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

export function runTokenCurationEvidenceTemplateCli(input: TokenCurationEvidenceTemplateCliInput = {}): string {
  const argv = input.argv ?? process.argv;
  const env = input.env ?? process.env;
  const draftPath = stringArg(argv, "--draft") ?? env["SWEEP_DUST_TOKEN_CURATION_DRAFT_PATH"];
  if (!draftPath) {
    throw new SweepDustError("Token curation evidence template requires --draft or SWEEP_DUST_TOKEN_CURATION_DRAFT_PATH", "INVARIANT_FAILED");
  }
  const outputPath = stringArg(argv, "--output") ?? env["SWEEP_DUST_TOKEN_CURATION_EVIDENCE_PATH"];
  if (!outputPath) {
    throw new SweepDustError("Token curation evidence template requires --output or SWEEP_DUST_TOKEN_CURATION_EVIDENCE_PATH", "INVARIANT_FAILED");
  }

  const rawDraft = readOperatorJsonArtifact(draftPath, "Token curation draft artifact");
  rejectExecutionShapedFields(rawDraft, "Token curation draft contains execution-shaped fields");
  const draft = parseTokenRegistry(rawDraft);
  const safetyFeedPath = stringArg(argv, "--safety-feed") ?? env["SWEEP_DUST_TOKEN_SAFETY_FEED_PATH"];
  const safetyFeedByToken = safetyFeedPath ? loadSafetyFeedMap(safetyFeedPath) : new Map<string, RiskLevel>();
  const positiveEvidencePath = stringArg(argv, "--positive-evidence") ?? env["SWEEP_DUST_TOKEN_CURATION_POSITIVE_EVIDENCE_PATH"];
  const positiveEvidenceByToken = positiveEvidencePath
    ? loadPositiveEvidenceMap(positiveEvidencePath)
    : new Map<string, PositiveEvidenceEntry>();
  const evidence = draft
    .map((token) => evidenceTemplateEntry(
      token,
      safetyFeedByToken.get(`${token.chainId}:${token.token}`),
      positiveEvidenceByToken.get(`${token.chainId}:${token.token}`),
    ))
    .sort((left, right) =>
      left.chainId - right.chainId ||
      left.symbol.localeCompare(right.symbol) ||
      left.token.localeCompare(right.token)
    );
  const safetyFeedMatchCount = evidence.filter((entry) => entry.safetyFeedLevel !== undefined).length;
  const positiveEvidenceMatchCount = draft.filter((token) => positiveEvidenceByToken.has(`${token.chainId}:${token.token}`)).length;
  const positiveEvidenceAppliedCount = evidence.filter((entry) => entry.reviewStatus === "positive_evidence_collected").length;
  writeFileSync(outputPath, `${JSON.stringify({
    generatedAtUnixSeconds: Math.floor(Date.now() / 1_000),
    evidence,
  }, null, 2)}\n`, { encoding: "utf8", flag: "wx" });

  return JSON.stringify({
    ok: true,
    result: {
      draftEntryCount: draft.length,
      evidenceEntryCount: evidence.length,
      safetyFeedMatchCount,
      ...(positiveEvidencePath ? { positiveEvidenceMatchCount, positiveEvidenceAppliedCount } : {}),
      outputWritten: true,
    },
  }, null, 2);
}

function loadSafetyFeedMap(safetyFeedPath: string): Map<string, RiskLevel> {
  const rawFeed = readOperatorJsonArtifact(safetyFeedPath, "Token safety feed artifact");
  rejectExecutionShapedFields(rawFeed, "Token safety feed contains execution-shaped fields");
  const result = new Map<string, RiskLevel>();
  for (const entry of parseTokenSafetyFeed(rawFeed).filter(isObjectRiskEntry)) {
    const key = `${entry.chainId}:${entry.token}`;
    if (result.has(key)) {
      throw new SweepDustError("Token safety feed contains duplicate token entries", "INVARIANT_FAILED");
    }
    result.set(key, entry.level ?? "unknown");
  }
  return result;
}

function loadPositiveEvidenceMap(positiveEvidencePath: string): Map<string, PositiveEvidenceEntry> {
  const rawEvidence = readOperatorJsonArtifact(
    positiveEvidencePath,
    "Token curation positive evidence artifact",
  );
  rejectExecutionShapedFields(rawEvidence, "Token curation positive evidence contains execution-shaped fields");
  if (!isRecord(rawEvidence) || !Array.isArray(rawEvidence["evidence"])) {
    throw new SweepDustError("Invalid token curation positive evidence artifact", "INVARIANT_FAILED");
  }
  const result = new Map<string, PositiveEvidenceEntry>();
  for (const entry of rawEvidence["evidence"]) {
    const parsed = parsePositiveEvidenceEntry(entry);
    const key = `${parsed.chainId}:${parsed.token}`;
    if (result.has(key)) {
      throw new SweepDustError("Token curation positive evidence contains duplicate token entries", "INVARIANT_FAILED");
    }
    result.set(key, parsed);
  }
  return result;
}

function isObjectRiskEntry(entry: RiskTokenEntry): entry is Exclude<RiskTokenEntry, string> {
  return typeof entry !== "string";
}

function evidenceTemplateEntry(
  token: TokenMetadata,
  safetyFeedLevel: RiskLevel | undefined,
  positiveEvidence: PositiveEvidenceEntry | undefined,
): EvidenceTemplateEntry {
  if (safetyFeedLevel === undefined && positiveEvidence && positiveEvidenceMatchesDraft(token, positiveEvidence)) {
    return {
      chainId: token.chainId,
      token: token.token,
      symbol: token.symbol,
      metadataVerified: positiveEvidence.metadata.verified,
      sellable: positiveEvidence.sellability.sellable,
      liquidityUsd: numericPolicyString(positiveEvidence.liquidity.liquidityUsd),
      buyTaxBps: positiveEvidence.sellability.buyTaxBps,
      sellTaxBps: positiveEvidence.sellability.sellTaxBps,
      honeypot: positiveEvidence.security.honeypot,
      blacklisted: positiveEvidence.security.blacklisted,
      paused: positiveEvidence.security.paused,
      frozen: positiveEvidence.security.frozen,
      proxy: positiveEvidence.security.proxy,
      ownerCanMint: positiveEvidence.security.ownerCanMint,
      ownerCanChangeFees: positiveEvidence.security.ownerCanChangeFees,
      ownerCanChangeBlacklist: positiveEvidence.security.ownerCanChangeBlacklist,
      sanctionsRisk: positiveEvidence.security.sanctionsRisk,
      reviewStatus: "positive_evidence_collected",
    };
  }
  return {
    chainId: token.chainId,
    token: token.token,
    symbol: token.symbol,
    metadataVerified: false,
    sellable: false,
    liquidityUsd: "0",
    buyTaxBps: 0,
    sellTaxBps: 0,
    honeypot: false,
    blacklisted: false,
    paused: false,
    frozen: false,
    proxy: false,
    ownerCanMint: false,
    ownerCanChangeFees: false,
    ownerCanChangeBlacklist: false,
    sanctionsRisk: false,
    reviewStatus: safetyFeedLevel === undefined ? "needs_positive_evidence" : "blocked_by_safety_feed",
    ...(safetyFeedLevel === undefined ? {} : { safetyFeedLevel }),
  };
}

function positiveEvidenceMatchesDraft(token: TokenMetadata, evidence: PositiveEvidenceEntry): boolean {
  return evidence.metadata.verified &&
    evidence.metadata.symbol === token.symbol &&
    evidence.metadata.decimals === token.decimals &&
    Object.values(evidence.security.coverage).every((covered) => covered);
}

function parsePositiveEvidenceEntry(value: unknown): PositiveEvidenceEntry {
  if (!isRecord(value)) {
    throw new SweepDustError("Invalid token curation positive evidence entry", "INVARIANT_FAILED");
  }
  const chainId = value["chainId"];
  const token = value["token"];
  const metadata = requiredObject(value, "metadata");
  const liquidity = requiredObject(value, "liquidity");
  const sellability = requiredObject(value, "sellability");
  const security = requiredObject(value, "security");
  const coverage = requiredObject(security, "coverage");
  const liquidityUsd = parseNonNegativeNumber(liquidity["liquidityUsd"]);
  const buyTaxBps = parseNonNegativeInteger(sellability["buyTaxBps"] ?? 0);
  const sellTaxBps = parseNonNegativeInteger(sellability["sellTaxBps"] ?? 0);
  if (
    typeof chainId !== "number" ||
    !Number.isSafeInteger(chainId) ||
    chainId <= 0 ||
    typeof token !== "string" ||
    !/^0x[0-9a-fA-F]{40}$/.test(token) ||
    typeof metadata["symbol"] !== "string" ||
    !/^[A-Za-z0-9._-]{1,32}$/.test(metadata["symbol"]) ||
    typeof metadata["decimals"] !== "number" ||
    !Number.isSafeInteger(metadata["decimals"]) ||
    metadata["decimals"] < 0 ||
    metadata["decimals"] > 36 ||
    typeof metadata["verified"] !== "boolean" ||
    liquidityUsd === undefined ||
    typeof sellability["sellable"] !== "boolean" ||
    buyTaxBps === undefined ||
    sellTaxBps === undefined
  ) {
    throw new SweepDustError("Invalid token curation positive evidence entry", "INVARIANT_FAILED");
  }
  return {
    chainId,
    token: token.toLowerCase() as HexAddress,
    metadata: {
      symbol: metadata["symbol"],
      decimals: metadata["decimals"],
      verified: metadata["verified"],
    },
    liquidity: {
      liquidityUsd,
    },
    sellability: {
      sellable: sellability["sellable"],
      buyTaxBps,
      sellTaxBps,
    },
    security: {
      honeypot: requiredBoolean(security, "honeypot"),
      blacklisted: requiredBoolean(security, "blacklisted"),
      paused: requiredBoolean(security, "paused"),
      frozen: requiredBoolean(security, "frozen"),
      proxy: requiredBoolean(security, "proxy"),
      ownerCanMint: requiredBoolean(security, "ownerCanMint"),
      ownerCanChangeFees: requiredBoolean(security, "ownerCanChangeFees"),
      ownerCanChangeBlacklist: requiredBoolean(security, "ownerCanChangeBlacklist"),
      sanctionsRisk: requiredBoolean(security, "sanctionsRisk"),
      coverage: {
        honeypot: requiredBoolean(coverage, "honeypot"),
        blacklisted: requiredBoolean(coverage, "blacklisted"),
        paused: requiredBoolean(coverage, "paused"),
        frozen: requiredBoolean(coverage, "frozen"),
        proxy: requiredBoolean(coverage, "proxy"),
        ownerCanMint: requiredBoolean(coverage, "ownerCanMint"),
        ownerCanChangeFees: requiredBoolean(coverage, "ownerCanChangeFees"),
        ownerCanChangeBlacklist: requiredBoolean(coverage, "ownerCanChangeBlacklist"),
        sanctionsRisk: requiredBoolean(coverage, "sanctionsRisk"),
      },
    },
  };
}

function rejectExecutionShapedFields(value: unknown, message: string): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      rejectExecutionShapedFields(item, message);
    }
    return;
  }
  if (!isRecord(value)) {
    return;
  }
  for (const [key, nested] of Object.entries(value)) {
    if (unsafeExecutionKeys.has(key)) {
      throw new SweepDustError(message, "INVARIANT_FAILED");
    }
    rejectExecutionShapedFields(nested, message);
  }
}

function stringArg(argv: string[], flag: string): string | undefined {
  const index = argv.indexOf(flag);
  if (index === -1) {
    return undefined;
  }
  const value = argv[index + 1];
  return value && !value.startsWith("--") ? value : undefined;
}

function requiredObject(value: Record<string, unknown>, key: string): Record<string, unknown> {
  const nested = value[key];
  if (!isRecord(nested)) {
    throw new SweepDustError("Invalid token curation positive evidence entry", "INVARIANT_FAILED");
  }
  return nested;
}

function requiredBoolean(value: Record<string, unknown>, key: string): boolean {
  const nested = value[key];
  if (typeof nested !== "boolean") {
    throw new SweepDustError("Invalid token curation positive evidence entry", "INVARIANT_FAILED");
  }
  return nested;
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
