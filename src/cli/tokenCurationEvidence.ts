import { writeFileSync } from "node:fs";

import { parseTokenRegistry } from "../config/tokenRegistry.js";
import { SweepDustError } from "../domain/errors.js";
import type { HexAddress, RiskLevel, TokenMetadata } from "../domain/types.js";
import { readOperatorJsonArtifact } from "./operatorArtifact.js";
import { runTokenCurationEvidenceTemplateCli } from "./tokenCurationEvidenceTemplate.js";
import { runTokenCurationPositiveEvidenceCli } from "./tokenCurationPositiveEvidence.js";

interface TokenCurationEvidenceCliInput {
  argv?: string[];
  env?: NodeJS.ProcessEnv;
}

interface EvidenceArtifact {
  generatedAtUnixSeconds?: number;
  evidence: EvidenceEntry[];
}

interface EvidenceEntry {
  chainId: number;
  token: HexAddress;
  metadataVerified: boolean;
  sellable: boolean;
  liquidityUsd: number;
  buyTaxBps: number;
  sellTaxBps: number;
  unsafeControlFlags: string[];
}

interface ReviewToken {
  chainId: number;
  token: HexAddress;
  symbol: string;
  riskLevel: RiskLevel;
  executableByDefault: false;
}

interface EligibleReviewToken extends ReviewToken {
  eligibleForHumanSafeReview: true;
}

interface BlockedReviewToken extends ReviewToken {
  codes: string[];
}

const evmAddressPattern = /^0x[0-9a-fA-F]{40}$/;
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
const unsafeEvidenceFlags = [
  "honeypot",
  "blacklisted",
  "paused",
  "frozen",
  "proxy",
  "ownerCanMint",
  "ownerCanChangeFees",
  "ownerCanChangeBlacklist",
  "sanctionsRisk",
  "mutableTradingRules",
  "transferBlacklist",
  "externalCallOnTransfer",
  "drainOnTransfer",
];

export function runTokenCurationEvidenceCli(input: TokenCurationEvidenceCliInput = {}): string {
  const argv = input.argv ?? process.argv;
  const env = input.env ?? process.env;
  const draftPath = stringArg(argv, "--draft") ?? env["SWEEP_DUST_TOKEN_CURATION_DRAFT_PATH"];
  if (!draftPath) {
    throw new SweepDustError("Token curation evidence review requires --draft or SWEEP_DUST_TOKEN_CURATION_DRAFT_PATH", "INVARIANT_FAILED");
  }
  const inputEvidencePath = stringArg(argv, "--evidence") ?? env["SWEEP_DUST_TOKEN_CURATION_EVIDENCE_PATH"];
  const providerEvidencePath = stringArg(argv, "--provider-evidence") ?? env["SWEEP_DUST_TOKEN_CURATION_PROVIDER_EVIDENCE_PATH"];
  if (inputEvidencePath && providerEvidencePath) {
    throw new SweepDustError("Token curation evidence review accepts either --evidence or --provider-evidence, not both", "INVARIANT_FAILED");
  }
  if (!inputEvidencePath && !providerEvidencePath) {
    throw new SweepDustError("Token curation evidence review requires --evidence, --provider-evidence, or configured evidence paths", "INVARIANT_FAILED");
  }
  const positiveEvidenceOutputPath = stringArg(argv, "--positive-evidence-output") ?? env["SWEEP_DUST_TOKEN_CURATION_POSITIVE_EVIDENCE_PATH"];
  const generatedEvidenceOutputPath = stringArg(argv, "--evidence-output") ?? env["SWEEP_DUST_TOKEN_CURATION_EVIDENCE_PATH"];
  if (providerEvidencePath && !positiveEvidenceOutputPath) {
    throw new SweepDustError(
      "Token curation evidence review requires --positive-evidence-output or SWEEP_DUST_TOKEN_CURATION_POSITIVE_EVIDENCE_PATH with --provider-evidence",
      "INVARIANT_FAILED",
    );
  }
  if (providerEvidencePath && !generatedEvidenceOutputPath) {
    throw new SweepDustError(
      "Token curation evidence review requires --evidence-output or SWEEP_DUST_TOKEN_CURATION_EVIDENCE_PATH with --provider-evidence",
      "INVARIANT_FAILED",
    );
  }
  const outputPath = stringArg(argv, "--output") ?? env["SWEEP_DUST_TOKEN_CURATION_REVIEW_PATH"];
  const minLiquidityUsd = nonNegativeNumberArg(argv, "--min-liquidity-usd") ?? nonNegativeNumberEnv(env, "SWEEP_DUST_TOKEN_CURATION_MIN_LIQUIDITY_USD") ?? 1_000;
  const maxTaxBps = nonNegativeIntegerArg(argv, "--max-tax-bps") ?? nonNegativeIntegerEnv(env, "SWEEP_DUST_TOKEN_CURATION_MAX_TAX_BPS") ?? 100;
  const positiveEvidenceOutput = providerEvidencePath && positiveEvidenceOutputPath
    ? JSON.parse(runTokenCurationPositiveEvidenceCli({
      argv: [
        "node",
        "src/createTokenCurationPositiveEvidence.ts",
        "--draft",
        draftPath,
        "--provider-evidence",
        providerEvidencePath,
        "--output",
        positiveEvidenceOutputPath,
        ...optionalForwardedArg(argv, "--max-tax-bps"),
      ],
      env: {},
    }))
    : undefined;
  const generatedEvidenceOutput = providerEvidencePath && generatedEvidenceOutputPath && positiveEvidenceOutputPath
    ? JSON.parse(runTokenCurationEvidenceTemplateCli({
      argv: [
        "node",
        "src/createTokenCurationEvidenceTemplate.ts",
        "--draft",
        draftPath,
        "--output",
        generatedEvidenceOutputPath,
        "--positive-evidence",
        positiveEvidenceOutputPath,
      ],
      env: {},
    }))
    : undefined;
  const evidencePath = inputEvidencePath ?? generatedEvidenceOutputPath;
  if (!evidencePath) {
    throw new SweepDustError("Token curation evidence review invariant failed", "INVARIANT_FAILED");
  }

  const draft = parseTokenRegistry(readOperatorJsonArtifact(draftPath, "Token curation draft artifact"));
  const artifact = parseEvidenceArtifact(readOperatorJsonArtifact(
    evidencePath,
    "Token curation evidence artifact",
  ));
  const evidenceByToken = new Map(artifact.evidence.map((entry) => [`${entry.chainId}:${entry.token}`, entry]));
  const eligibleForHumanReview: EligibleReviewToken[] = [];
  const blocked: BlockedReviewToken[] = [];

  for (const token of draft) {
    const evidence = evidenceByToken.get(`${token.chainId}:${token.token}`);
    const codes = evidenceReviewCodes(token, evidence, { minLiquidityUsd, maxTaxBps });
    const reviewToken = reviewTokenFromDraft(token);
    if (codes.length === 0) {
      eligibleForHumanReview.push({
        ...reviewToken,
        eligibleForHumanSafeReview: true,
      });
    } else {
      blocked.push({
        ...reviewToken,
        codes,
      });
    }
  }

  eligibleForHumanReview.sort(reviewTokenSort);
  blocked.sort(reviewTokenSort);
  const report = {
    ok: true,
    generatedAtUnixSeconds: artifact.generatedAtUnixSeconds ?? Math.floor(Date.now() / 1_000),
    policy: {
      minLiquidityUsd: numericPolicyString(minLiquidityUsd),
      maxTaxBps,
    },
    eligibleForHumanReview,
    blocked,
  };
  if (outputPath) {
    writeFileSync(outputPath, `${JSON.stringify(report, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
  }

  return JSON.stringify({
    ok: true,
    result: {
      draftEntryCount: draft.length,
      ...(positiveEvidenceOutput ? { positiveEvidenceEntryCount: positiveEvidenceOutput.result.positiveEvidenceEntryCount } : {}),
      ...(generatedEvidenceOutput ? { positiveEvidenceAppliedCount: generatedEvidenceOutput.result.positiveEvidenceAppliedCount } : {}),
      eligibleForHumanReviewCount: eligibleForHumanReview.length,
      blockedCount: blocked.length,
      blockedCodeCounts: countBlockedCodes(blocked),
      ...(positiveEvidenceOutput ? { positiveEvidenceWritten: positiveEvidenceOutput.result.outputWritten } : {}),
      ...(generatedEvidenceOutput ? { evidenceWritten: generatedEvidenceOutput.result.outputWritten } : {}),
      outputWritten: Boolean(outputPath),
    },
  }, null, 2);
}

function optionalForwardedArg(argv: string[], flag: string): string[] {
  const value = stringArg(argv, flag);
  return value ? [flag, value] : [];
}

function evidenceReviewCodes(
  token: TokenMetadata,
  evidence: EvidenceEntry | undefined,
  policy: { minLiquidityUsd: number; maxTaxBps: number },
): string[] {
  const codes: string[] = [];
  if (token.executableByDefault !== false || token.riskLevel === "safe") {
    codes.push("draft_entry_executable");
  }
  if (!evidence) {
    codes.push("missing_evidence");
    return codes;
  }
  if (!evidence.metadataVerified) {
    codes.push("metadata_unverified");
  }
  if (!evidence.sellable) {
    codes.push("not_sellable");
  }
  if (evidence.liquidityUsd < policy.minLiquidityUsd) {
    codes.push("low_liquidity");
  }
  if (evidence.buyTaxBps > policy.maxTaxBps || evidence.sellTaxBps > policy.maxTaxBps) {
    codes.push("high_tax");
  }
  if (evidence.unsafeControlFlags.length > 0) {
    codes.push("unsafe_token_controls");
  }
  return [...new Set(codes)];
}

function reviewTokenFromDraft(token: TokenMetadata): ReviewToken {
  return {
    chainId: token.chainId,
    token: token.token,
    symbol: token.symbol,
    riskLevel: token.riskLevel ?? "unknown",
    executableByDefault: false,
  };
}

function parseEvidenceArtifact(value: unknown): EvidenceArtifact {
  rejectExecutionShapedFields(value);
  if (!isRecord(value)) {
    throw new SweepDustError("Invalid token curation evidence artifact", "INVARIANT_FAILED");
  }
  const generatedAtUnixSeconds = value["generatedAtUnixSeconds"];
  const entries = value["evidence"] ?? value["entries"];
  if (
    generatedAtUnixSeconds !== undefined &&
    (typeof generatedAtUnixSeconds !== "number" || !Number.isSafeInteger(generatedAtUnixSeconds) || generatedAtUnixSeconds <= 0)
  ) {
    throw new SweepDustError("Invalid token curation evidence timestamp", "INVARIANT_FAILED");
  }
  if (!Array.isArray(entries)) {
    throw new SweepDustError("Invalid token curation evidence artifact", "INVARIANT_FAILED");
  }
  const evidence = entries.map(parseEvidenceEntry);
  assertUniqueEvidenceEntries(evidence);
  return {
    ...(generatedAtUnixSeconds === undefined ? {} : { generatedAtUnixSeconds }),
    evidence,
  };
}

function assertUniqueEvidenceEntries(entries: EvidenceEntry[]): void {
  const seen = new Set<string>();
  for (const entry of entries) {
    const key = `${entry.chainId}:${entry.token}`;
    if (seen.has(key)) {
      throw new SweepDustError("Token curation evidence contains duplicate token entries", "INVARIANT_FAILED");
    }
    seen.add(key);
  }
}

function parseEvidenceEntry(value: unknown): EvidenceEntry {
  if (!isRecord(value)) {
    throw new SweepDustError("Invalid token curation evidence entry", "INVARIANT_FAILED");
  }
  const chainId = value["chainId"];
  const token = value["token"];
  const metadataVerified = value["metadataVerified"];
  const sellable = value["sellable"];
  const liquidityUsd = parseNonNegativeNumber(value["liquidityUsd"]);
  const buyTaxBps = parseNonNegativeInteger(value["buyTaxBps"] ?? 0);
  const sellTaxBps = parseNonNegativeInteger(value["sellTaxBps"] ?? 0);
  if (
    typeof chainId !== "number" ||
    !Number.isSafeInteger(chainId) ||
    chainId <= 0 ||
    typeof token !== "string" ||
    !evmAddressPattern.test(token) ||
    typeof metadataVerified !== "boolean" ||
    typeof sellable !== "boolean" ||
    liquidityUsd === undefined ||
    buyTaxBps === undefined ||
    sellTaxBps === undefined
  ) {
    throw new SweepDustError("Invalid token curation evidence entry", "INVARIANT_FAILED");
  }
  return {
    chainId,
    token: token.toLowerCase() as HexAddress,
    metadataVerified,
    sellable,
    liquidityUsd,
    buyTaxBps,
    sellTaxBps,
    unsafeControlFlags: unsafeEvidenceFlags.filter((flag) => value[flag] === true),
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
      throw new SweepDustError("Token curation evidence artifact contains execution-shaped fields", "INVARIANT_FAILED");
    }
    rejectExecutionShapedFields(nested);
  }
}

function countBlockedCodes(blocked: BlockedReviewToken[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const entry of blocked) {
    for (const code of entry.codes) {
      counts[code] = (counts[code] ?? 0) + 1;
    }
  }
  return Object.fromEntries(Object.entries(counts).sort(([left], [right]) => left.localeCompare(right)));
}

function reviewTokenSort(left: ReviewToken, right: ReviewToken): number {
  return left.chainId - right.chainId || left.symbol.localeCompare(right.symbol) || left.token.localeCompare(right.token);
}

function stringArg(argv: string[], flag: string): string | undefined {
  const index = argv.indexOf(flag);
  if (index === -1) {
    return undefined;
  }
  const value = argv[index + 1];
  return value && !value.startsWith("--") ? value : undefined;
}

function nonNegativeNumberArg(argv: string[], flag: string): number | undefined {
  const value = stringArg(argv, flag);
  return value === undefined ? undefined : parseNonNegativeNumber(value);
}

function nonNegativeIntegerArg(argv: string[], flag: string): number | undefined {
  const value = stringArg(argv, flag);
  return value === undefined ? undefined : parseNonNegativeInteger(value);
}

function nonNegativeNumberEnv(env: NodeJS.ProcessEnv, key: string): number | undefined {
  const value = env[key];
  return value === undefined || value === "" ? undefined : parseNonNegativeNumber(value);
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
