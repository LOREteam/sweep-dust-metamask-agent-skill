import { existsSync, writeFileSync } from "node:fs";

import { DEFAULT_TOKEN_REGISTRY_PATH, parseTokenRegistry } from "../config/tokenRegistry.js";
import { SweepDustError } from "../domain/errors.js";
import type { HexAddress, TokenMetadata } from "../domain/types.js";
import { readOperatorJsonArtifact } from "./operatorArtifact.js";
import { runTokenCurationEvidenceCli } from "./tokenCurationEvidence.js";

interface TokenCurationRegistryPatchCliInput {
  argv?: string[];
  env?: NodeJS.ProcessEnv;
}

interface ReviewReport {
  ok: true;
  eligibleForHumanReview: EligibleReviewEntry[];
}

interface EligibleReviewEntry {
  chainId: number;
  token: HexAddress;
  symbol: string;
  executableByDefault: false;
  riskLevel: "unknown" | "suspicious" | "spam" | "unsellable";
  eligibleForHumanSafeReview: true;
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

export function runTokenCurationRegistryPatchCli(input: TokenCurationRegistryPatchCliInput = {}): string {
  const argv = input.argv ?? process.argv;
  const env = input.env ?? process.env;
  const preflight = argv.includes("--preflight");
  const baseRegistryPath = stringArg(argv, "--base-registry") ?? env["SWEEP_DUST_TOKEN_REGISTRY_PATH"] ?? DEFAULT_TOKEN_REGISTRY_PATH;
  const draftPath = stringArg(argv, "--draft") ?? env["SWEEP_DUST_TOKEN_CURATION_DRAFT_PATH"];
  if (!draftPath) {
    throw new SweepDustError("Token curation registry patch requires --draft or SWEEP_DUST_TOKEN_CURATION_DRAFT_PATH", "INVARIANT_FAILED");
  }
  const inputReviewPath = stringArg(argv, "--review");
  const providerEvidencePath = stringArg(argv, "--provider-evidence") ?? env["SWEEP_DUST_TOKEN_CURATION_PROVIDER_EVIDENCE_PATH"];
  if (inputReviewPath && providerEvidencePath) {
    throw new SweepDustError("Token curation registry patch accepts either --review or --provider-evidence, not both", "INVARIANT_FAILED");
  }
  const reviewOutputPath = stringArg(argv, "--review-output") ?? env["SWEEP_DUST_TOKEN_CURATION_REVIEW_PATH"];
  if (!inputReviewPath && !providerEvidencePath && !reviewOutputPath) {
    throw new SweepDustError("Token curation registry patch requires --review, --provider-evidence, or SWEEP_DUST_TOKEN_CURATION_REVIEW_PATH", "INVARIANT_FAILED");
  }
  if (providerEvidencePath && !reviewOutputPath) {
    throw new SweepDustError(
      "Token curation registry patch requires --review-output or SWEEP_DUST_TOKEN_CURATION_REVIEW_PATH with --provider-evidence",
      "INVARIANT_FAILED",
    );
  }
  const outputPath = stringArg(argv, "--output") ?? env["SWEEP_DUST_TOKEN_CURATION_PROPOSED_REGISTRY_PATH"];
  if (!preflight && !outputPath) {
    throw new SweepDustError("Token curation registry patch requires --output or SWEEP_DUST_TOKEN_CURATION_PROPOSED_REGISTRY_PATH", "INVARIANT_FAILED");
  }

  const reviewer = stringArg(argv, "--reviewer");
  const reviewedAt = stringArg(argv, "--reviewed-at");
  const riskReason = stringArg(argv, "--risk-reason");
  const rollbackTrigger = stringArg(argv, "--rollback-trigger");
  const evidence = repeatedStringArgs(argv, "--evidence");
  if (!preflight && !reviewer) {
    throw new SweepDustError("Token curation registry patch requires --reviewer", "INVARIANT_FAILED");
  }
  if (!preflight && !reviewedAt) {
    throw new SweepDustError("Token curation registry patch requires --reviewed-at", "INVARIANT_FAILED");
  }
  if (!preflight && !riskReason) {
    throw new SweepDustError("Token curation registry patch requires --risk-reason", "INVARIANT_FAILED");
  }
  if (!preflight && !rollbackTrigger) {
    throw new SweepDustError("Token curation registry patch requires --rollback-trigger", "INVARIANT_FAILED");
  }
  if (!preflight && evidence.length === 0) {
    throw new SweepDustError("Token curation registry patch requires at least one --evidence", "INVARIANT_FAILED");
  }
  const generatedReviewOutput = providerEvidencePath && reviewOutputPath
    ? JSON.parse(runTokenCurationEvidenceCli({
      argv: [
        "node",
        "src/reviewTokenCuration.ts",
        "--draft",
        draftPath,
        "--provider-evidence",
        providerEvidencePath,
        "--positive-evidence-output",
        requiredStringArg(
          argv,
          "--positive-evidence-output",
          "Token curation registry patch requires --positive-evidence-output with --provider-evidence",
        ),
        "--evidence-output",
        requiredStringArg(argv, "--evidence-output", "Token curation registry patch requires --evidence-output with --provider-evidence"),
        "--output",
        reviewOutputPath,
        ...optionalForwardedArg(argv, "--min-liquidity-usd"),
        ...optionalForwardedArg(argv, "--max-tax-bps"),
      ],
      env: {},
    }))
    : undefined;
  const reviewPath = inputReviewPath ?? reviewOutputPath;
  if (!reviewPath) {
    throw new SweepDustError("Token curation registry patch invariant failed", "INVARIANT_FAILED");
  }

  const baseRegistry = existsSync(baseRegistryPath)
    ? parseTokenRegistry(readOperatorJsonArtifact(baseRegistryPath, "Base token registry artifact"))
    : [];
  const draft = parseDraft(draftPath);
  const review = parseReviewReport(readOperatorJsonArtifact(reviewPath, "Token curation review artifact"));
  const draftByToken = new Map(draft.map((entry) => [`${entry.chainId}:${entry.token}`, entry]));
  const existingKeys = new Set(baseRegistry.map((entry) => `${entry.chainId}:${entry.token}`));
  const additions = review.eligibleForHumanReview
    .filter((entry) => !existingKeys.has(`${entry.chainId}:${entry.token}`))
    .map((entry): TokenMetadata => {
      const draftEntry = draftByToken.get(`${entry.chainId}:${entry.token}`);
      if (!draftEntry) {
        throw new SweepDustError("Eligible review entry is missing from draft metadata", "INVARIANT_FAILED");
      }
      return {
        chainId: draftEntry.chainId,
        token: draftEntry.token,
        symbol: draftEntry.symbol,
        decimals: draftEntry.decimals,
        riskLevel: "safe",
        riskReasons: [riskReason!],
        executableByDefault: true,
        governance: {
          reviewedAt: reviewedAt!,
          reviewer: reviewer!,
          evidence,
          rollbackTrigger: rollbackTrigger!,
        },
      };
    });
  const missingRequiredArgs = registryPatchMissingRequiredArgs({
    outputPath,
    reviewer,
    reviewedAt,
    riskReason,
    evidence,
    rollbackTrigger,
  });
  if (preflight) {
    return JSON.stringify({
      ok: true,
      result: {
        preflight: true,
        baseEntryCount: baseRegistry.length,
        eligibleReviewEntryCount: review.eligibleForHumanReview.length,
        existingEligibleEntryCount: review.eligibleForHumanReview.length - additions.length,
        newEligibleEntryCount: additions.length,
        outputConfigured: Boolean(outputPath),
        missingRequiredArgs,
        wouldWriteOutput: false,
        requiresDetachedSignature: true,
        requiresFreshPreview: true,
        nextAction: registryPatchPreflightNextAction(additions.length, missingRequiredArgs),
      },
    }, null, 2);
  }
  if (additions.length === 0) {
    throw new SweepDustError("Token curation registry patch has no new eligible entries to add", "INVARIANT_FAILED");
  }

  const proposed = parseTokenRegistry([...baseRegistry, ...additions].sort(tokenSort));
  writeFileSync(outputPath!, `${JSON.stringify(proposed, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
  return JSON.stringify({
    ok: true,
    result: {
      baseEntryCount: baseRegistry.length,
      ...(generatedReviewOutput ? { positiveEvidenceEntryCount: generatedReviewOutput.result.positiveEvidenceEntryCount } : {}),
      ...(generatedReviewOutput ? { positiveEvidenceAppliedCount: generatedReviewOutput.result.positiveEvidenceAppliedCount } : {}),
      ...(generatedReviewOutput ? { eligibleForHumanReviewCount: generatedReviewOutput.result.eligibleForHumanReviewCount } : {}),
      ...(generatedReviewOutput ? { blockedCount: generatedReviewOutput.result.blockedCount } : {}),
      eligibleReviewEntryCount: review.eligibleForHumanReview.length,
      addedEntryCount: additions.length,
      outputEntryCount: proposed.length,
      ...(generatedReviewOutput ? { positiveEvidenceWritten: generatedReviewOutput.result.positiveEvidenceWritten } : {}),
      ...(generatedReviewOutput ? { evidenceWritten: generatedReviewOutput.result.evidenceWritten } : {}),
      ...(generatedReviewOutput ? { reviewWritten: generatedReviewOutput.result.outputWritten } : {}),
      outputWritten: true,
      requiresDetachedSignature: true,
      requiresFreshPreview: true,
    },
  }, null, 2);
}

function registryPatchMissingRequiredArgs(input: {
  outputPath: string | undefined;
  reviewer: string | undefined;
  reviewedAt: string | undefined;
  riskReason: string | undefined;
  evidence: string[];
  rollbackTrigger: string | undefined;
}): string[] {
  return [
    ...(input.outputPath ? [] : ["--output"]),
    ...(input.reviewer ? [] : ["--reviewer"]),
    ...(input.reviewedAt ? [] : ["--reviewed-at"]),
    ...(input.riskReason ? [] : ["--risk-reason"]),
    ...(input.evidence.length > 0 ? [] : ["--evidence"]),
    ...(input.rollbackTrigger ? [] : ["--rollback-trigger"]),
  ];
}

function registryPatchPreflightNextAction(newEligibleEntryCount: number, missingRequiredArgs: string[]): string {
  if (newEligibleEntryCount === 0) {
    return "collect_or_fix_positive_evidence";
  }
  return missingRequiredArgs.length === 0 ? "run_curation_registry_patch" : "provide_registry_patch_output_and_governance_metadata";
}

function parseDraft(draftPath: string): TokenMetadata[] {
  const rawDraft = readOperatorJsonArtifact(draftPath, "Token curation draft artifact");
  rejectExecutionShapedFields(rawDraft);
  return parseTokenRegistry(rawDraft);
}

function parseReviewReport(value: unknown): ReviewReport {
  rejectExecutionShapedFields(value);
  if (!isRecord(value) || value["ok"] !== true || !Array.isArray(value["eligibleForHumanReview"])) {
    throw new SweepDustError("Invalid token curation review report", "INVARIANT_FAILED");
  }
  return {
    ok: true,
    eligibleForHumanReview: value["eligibleForHumanReview"].map(parseEligibleReviewEntry),
  };
}

function parseEligibleReviewEntry(value: unknown): EligibleReviewEntry {
  if (!isRecord(value)) {
    throw new SweepDustError("Invalid eligible token curation review entry", "INVARIANT_FAILED");
  }
  const chainId = value["chainId"];
  const token = value["token"];
  const symbol = value["symbol"];
  const riskLevel = value["riskLevel"];
  if (
    typeof chainId !== "number" ||
    !Number.isSafeInteger(chainId) ||
    chainId <= 0 ||
    typeof token !== "string" ||
    !evmAddressPattern.test(token) ||
    typeof symbol !== "string" ||
    !/^[A-Za-z0-9._-]{1,32}$/.test(symbol) ||
    value["executableByDefault"] !== false ||
    value["eligibleForHumanSafeReview"] !== true ||
    typeof riskLevel !== "string" ||
    !["unknown", "suspicious", "spam", "unsellable"].includes(riskLevel)
  ) {
    throw new SweepDustError("Invalid eligible token curation review entry", "INVARIANT_FAILED");
  }
  return {
    chainId,
    token: token.toLowerCase() as HexAddress,
    symbol,
    executableByDefault: false,
    eligibleForHumanSafeReview: true,
    riskLevel: riskLevel as EligibleReviewEntry["riskLevel"],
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
      throw new SweepDustError("Token curation registry patch input contains execution-shaped fields", "INVARIANT_FAILED");
    }
    rejectExecutionShapedFields(nested);
  }
}

function tokenSort(left: TokenMetadata, right: TokenMetadata): number {
  return left.chainId - right.chainId || left.symbol.localeCompare(right.symbol) || left.token.localeCompare(right.token);
}

function requiredStringArg(argv: string[], flag: string, message: string): string {
  const value = stringArg(argv, flag);
  if (!value) {
    throw new SweepDustError(message, "INVARIANT_FAILED");
  }
  return value;
}

function optionalForwardedArg(argv: string[], flag: string): string[] {
  const value = stringArg(argv, flag);
  return value ? [flag, value] : [];
}

function repeatedStringArgs(argv: string[], flag: string): string[] {
  const values: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] !== flag) {
      continue;
    }
    const value = argv[index + 1];
    if (value && !value.startsWith("--")) {
      values.push(value);
    }
  }
  return values;
}

function stringArg(argv: string[], flag: string): string | undefined {
  const index = argv.indexOf(flag);
  if (index === -1) {
    return undefined;
  }
  const value = argv[index + 1];
  return value && !value.startsWith("--") ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
