import { existsSync } from "node:fs";

import {
  loadTokenRegistryWithMetadata,
  parseTokenRegistry,
  tokenRegistryCurationFindings,
  tokenRegistryRiskSummary,
} from "../config/tokenRegistry.js";
import { readOperatorJsonArtifact, readOperatorTextArtifact } from "./operatorArtifact.js";

interface TokenCurationStatusCliInput {
  argv?: string[];
  env?: NodeJS.ProcessEnv;
}

type NextAction =
  | "run_live_readonly_with_private_curation_candidates_path"
  | "run_curation_prepare"
  | "run_curation_provider_evidence_with_explicit_consent"
  | "run_curation_review"
  | "collect_or_fix_positive_evidence"
  | "run_curation_registry_patch"
  | "sign_and_verify_proposed_registry"
  | "run_fresh_live_readonly_with_signed_registry";

export function runTokenCurationStatusCli(input: TokenCurationStatusCliInput = {}): string {
  const argv = input.argv ?? process.argv;
  const env = input.env ?? process.env;
  const privateCandidates = privateCandidatesStatus(stringArg(argv, "--private-candidates") ?? env["SWEEP_DUST_PRIVATE_CURATION_CANDIDATES_PATH"]);
  const draft = draftStatus(stringArg(argv, "--draft") ?? env["SWEEP_DUST_TOKEN_CURATION_DRAFT_PATH"]);
  const providerEvidence = providerEvidenceStatus(
    stringArg(argv, "--provider-evidence") ?? env["SWEEP_DUST_TOKEN_CURATION_PROVIDER_EVIDENCE_PATH"],
  );
  const positiveEvidence = entriesStatus(stringArg(argv, "--positive-evidence") ?? env["SWEEP_DUST_TOKEN_CURATION_POSITIVE_EVIDENCE_PATH"]);
  const evidence = entriesStatus(stringArg(argv, "--evidence") ?? env["SWEEP_DUST_TOKEN_CURATION_EVIDENCE_PATH"]);
  const review = reviewStatus(stringArg(argv, "--review") ?? env["SWEEP_DUST_TOKEN_CURATION_REVIEW_PATH"]);
  const proposedRegistry = proposedRegistryStatus(
    stringArg(argv, "--proposed-registry") ?? env["SWEEP_DUST_TOKEN_CURATION_PROPOSED_REGISTRY_PATH"],
    {
      signaturePath: stringArg(argv, "--signature") ?? env["SWEEP_DUST_TOKEN_REGISTRY_SIGNATURE_PATH"],
      publicKeyPath: stringArg(argv, "--public-key") ?? env["SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY_PATH"],
      publicKeyPem: env["SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY"],
    },
  );

  return JSON.stringify({
    ok: true,
    result: {
      privateCandidates,
      draft,
      providerEvidence,
      positiveEvidence,
      evidence,
      review,
      proposedRegistry,
      nextAction: nextAction({ privateCandidates, draft, providerEvidence, positiveEvidence, evidence, review, proposedRegistry }),
    },
  }, null, 2);
}

function privateCandidatesStatus(path: string | undefined): { present: false } | { present: true; candidateCount: number } {
  const value = readJsonIfPresent(path);
  if (!isRecord(value)) {
    return { present: false };
  }
  const candidateCount = safeCount(value["candidateCount"]);
  const candidates = Array.isArray(value["candidates"]) ? value["candidates"] : [];
  return { present: true, candidateCount: candidateCount ?? candidates.length };
}

function draftStatus(path: string | undefined): { present: false } | { present: true; entryCount: number; executableByDefaultCount: number } {
  const value = readJsonIfPresent(path);
  if (value === undefined) {
    return { present: false };
  }
  const tokens = parseTokenRegistry(value);
  const summary = tokenRegistryRiskSummary(tokens);
  return { present: true, entryCount: tokens.length, executableByDefaultCount: summary.executableByDefault };
}

function providerEvidenceStatus(
  path: string | undefined,
): { present: false } | { present: true; metadataCount: number; liquidityCount: number; sellabilityCount: number; securityCount: number } {
  const value = readJsonIfPresent(path);
  if (!isRecord(value)) {
    return { present: false };
  }
  return {
    present: true,
    metadataCount: arrayCount(value["metadata"]),
    liquidityCount: arrayCount(value["liquidity"]),
    sellabilityCount: arrayCount(value["sellability"]),
    securityCount: arrayCount(value["security"]),
  };
}

function entriesStatus(path: string | undefined): { present: false } | { present: true; entryCount: number } {
  const value = readJsonIfPresent(path);
  if (!isRecord(value)) {
    return { present: false };
  }
  return { present: true, entryCount: arrayCount(value["evidence"] ?? value["entries"]) };
}

function reviewStatus(
  path: string | undefined,
): { present: false } | {
  present: true;
  eligibleForHumanReviewCount: number;
  blockedCount: number;
  blockedCodeCounts?: Record<string, number>;
} {
  const value = readJsonIfPresent(path);
  if (!isRecord(value)) {
    return { present: false };
  }
  const blocked = Array.isArray(value["blocked"]) ? value["blocked"] : [];
  const blockedCodeCounts = countBlockedCodes(blocked);
  return {
    present: true,
    eligibleForHumanReviewCount: arrayCount(value["eligibleForHumanReview"]),
    blockedCount: blocked.length,
    ...(Object.keys(blockedCodeCounts).length === 0 ? {} : { blockedCodeCounts }),
  };
}

function proposedRegistryStatus(
  path: string | undefined,
  signature: {
    signaturePath?: string | undefined;
    publicKeyPath?: string | undefined;
    publicKeyPem?: string | undefined;
  },
): { present: false } | {
  present: true;
  entryCount: number;
  executableByDefaultCount: number;
  governanceFindingCount: number;
  signatureVerified?: boolean;
} {
  if (!path) {
    return { present: false };
  }
  const value = readJsonIfPresent(path);
  if (value === undefined) {
    return { present: false };
  }
  const tokens = parseTokenRegistry(value);
  const summary = tokenRegistryRiskSummary(tokens);
  const signatureVerified = verifyRegistrySignature(path, signature);
  return {
    present: true,
    entryCount: tokens.length,
    executableByDefaultCount: summary.executableByDefault,
    governanceFindingCount: tokenRegistryCurationFindings(tokens).length,
    ...(signatureVerified === undefined ? {} : { signatureVerified }),
  };
}

function nextAction(status: {
  privateCandidates: ReturnType<typeof privateCandidatesStatus>;
  draft: ReturnType<typeof draftStatus>;
  providerEvidence: ReturnType<typeof providerEvidenceStatus>;
  positiveEvidence: ReturnType<typeof entriesStatus>;
  evidence: ReturnType<typeof entriesStatus>;
  review: ReturnType<typeof reviewStatus>;
  proposedRegistry: ReturnType<typeof proposedRegistryStatus>;
}): NextAction {
  if (status.proposedRegistry.present) {
    return status.proposedRegistry.signatureVerified === true
      ? "run_fresh_live_readonly_with_signed_registry"
      : "sign_and_verify_proposed_registry";
  }
  if (status.review.present) {
    if (status.review.eligibleForHumanReviewCount > 0) {
      return "run_curation_registry_patch";
    }
    if (
      status.draft.present
      && !status.providerEvidence.present
      && !status.positiveEvidence.present
      && blockedOnlyByProviderEvidenceGaps(status.review.blockedCodeCounts)
    ) {
      return "run_curation_provider_evidence_with_explicit_consent";
    }
    return "collect_or_fix_positive_evidence";
  }
  if (status.evidence.present) {
    return "run_curation_review";
  }
  if (status.providerEvidence.present) {
    return "run_curation_review";
  }
  if (status.draft.present) {
    return "run_curation_provider_evidence_with_explicit_consent";
  }
  if (status.privateCandidates.present) {
    return "run_curation_prepare";
  }
  return "run_live_readonly_with_private_curation_candidates_path";
}

function blockedOnlyByProviderEvidenceGaps(blockedCodeCounts: Record<string, number> | undefined): boolean {
  if (!blockedCodeCounts || Object.keys(blockedCodeCounts).length === 0) {
    return false;
  }
  return Object.keys(blockedCodeCounts).every((code) =>
    code === "metadata_unverified" || code === "not_sellable" || code === "low_liquidity"
  );
}

function readJsonIfPresent(path: string | undefined): unknown {
  if (!path || !existsSync(path)) {
    return undefined;
  }
  return readOperatorJsonArtifact(path, "Token curation status artifact");
}

function verifyRegistrySignature(
  registryPath: string,
  signature: {
    signaturePath?: string | undefined;
    publicKeyPath?: string | undefined;
    publicKeyPem?: string | undefined;
  },
): boolean | undefined {
  const publicKeyPem = nonEmptyString(signature.publicKeyPem) ?? readTextIfPresent(signature.publicKeyPath);
  if (!publicKeyPem) {
    return undefined;
  }
  try {
    return loadTokenRegistryWithMetadata(registryPath, {
      publicKeyPem,
      ...(signature.signaturePath ? { signaturePath: signature.signaturePath } : {}),
    }).metadata.signature.verified;
  } catch {
    return false;
  }
}

function readTextIfPresent(path: string | undefined): string | undefined {
  if (!path || !existsSync(path)) {
    return undefined;
  }
  return readOperatorTextArtifact(path, "Token curation status text artifact");
}

function nonEmptyString(value: string | undefined): string | undefined {
  return value?.trim() ? value : undefined;
}

function arrayCount(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

function countBlockedCodes(blocked: unknown[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const entry of blocked) {
    if (!isRecord(entry) || !Array.isArray(entry["codes"])) {
      continue;
    }
    for (const code of entry["codes"]) {
      if (typeof code !== "string" || !/^[a-z0-9_]{1,64}$/.test(code)) {
        continue;
      }
      counts[code] = (counts[code] ?? 0) + 1;
    }
  }
  return Object.fromEntries(Object.entries(counts).sort(([left], [right]) => left.localeCompare(right)));
}

function safeCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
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
