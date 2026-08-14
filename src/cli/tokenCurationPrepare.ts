import { SweepDustError } from "../domain/errors.js";
import { runTokenCurationDraftCli } from "./tokenCurationDraft.js";
import { runTokenCurationEvidenceTemplateCli } from "./tokenCurationEvidenceTemplate.js";
import { runTokenCurationPositiveEvidenceCli } from "./tokenCurationPositiveEvidence.js";

interface TokenCurationPrepareCliInput {
  argv?: string[];
  env?: NodeJS.ProcessEnv;
}

export function runTokenCurationPrepareCli(input: TokenCurationPrepareCliInput = {}): string {
  const argv = input.argv ?? process.argv;
  const env = input.env ?? process.env;
  const privateCandidatesPath = stringArg(argv, "--input") ?? env["SWEEP_DUST_PRIVATE_CURATION_CANDIDATES_PATH"];
  if (!privateCandidatesPath) {
    throw new SweepDustError("Token curation prepare requires --input or SWEEP_DUST_PRIVATE_CURATION_CANDIDATES_PATH", "INVARIANT_FAILED");
  }
  const draftOutputPath = stringArg(argv, "--draft-output") ?? env["SWEEP_DUST_TOKEN_CURATION_DRAFT_PATH"];
  if (!draftOutputPath) {
    throw new SweepDustError("Token curation prepare requires --draft-output or SWEEP_DUST_TOKEN_CURATION_DRAFT_PATH", "INVARIANT_FAILED");
  }
  const evidenceOutputPath = stringArg(argv, "--evidence-output") ?? env["SWEEP_DUST_TOKEN_CURATION_EVIDENCE_PATH"];
  if (!evidenceOutputPath) {
    throw new SweepDustError("Token curation prepare requires --evidence-output or SWEEP_DUST_TOKEN_CURATION_EVIDENCE_PATH", "INVARIANT_FAILED");
  }
  const providerEvidencePath = stringArg(argv, "--provider-evidence") ?? env["SWEEP_DUST_TOKEN_CURATION_PROVIDER_EVIDENCE_PATH"];
  const positiveEvidenceOutputPath = stringArg(argv, "--positive-evidence-output") ?? env["SWEEP_DUST_TOKEN_CURATION_POSITIVE_EVIDENCE_PATH"];
  const existingPositiveEvidencePath = stringArg(argv, "--positive-evidence");
  if (providerEvidencePath && existingPositiveEvidencePath) {
    throw new SweepDustError("Token curation prepare accepts either --provider-evidence or --positive-evidence, not both", "INVARIANT_FAILED");
  }
  if (providerEvidencePath && !positiveEvidenceOutputPath) {
    throw new SweepDustError(
      "Token curation prepare requires --positive-evidence-output or SWEEP_DUST_TOKEN_CURATION_POSITIVE_EVIDENCE_PATH with --provider-evidence",
      "INVARIANT_FAILED",
    );
  }

  const draftArgv = [
    "node",
    "src/draftTokenCuration.ts",
    "--input",
    privateCandidatesPath,
    "--output",
    draftOutputPath,
    ...optionalForwardedArg(argv, "--reviewed-at"),
    ...optionalForwardedArg(argv, "--reviewer"),
    ...optionalForwardedArg(argv, "--registry"),
  ];
  const draftOutput = JSON.parse(runTokenCurationDraftCli({ argv: draftArgv, env: {} }));
  const positiveEvidenceOutput = providerEvidencePath && positiveEvidenceOutputPath
    ? JSON.parse(runTokenCurationPositiveEvidenceCli({
      argv: [
        "node",
        "src/createTokenCurationPositiveEvidence.ts",
        "--draft",
        draftOutputPath,
        "--provider-evidence",
        providerEvidencePath,
        "--output",
        positiveEvidenceOutputPath,
        ...optionalForwardedArg(argv, "--max-tax-bps"),
      ],
      env: {},
    }))
    : undefined;
  const positiveEvidencePath = positiveEvidenceOutputPath ?? existingPositiveEvidencePath;

  const evidenceArgv = [
    "node",
    "src/createTokenCurationEvidenceTemplate.ts",
    "--draft",
    draftOutputPath,
    "--output",
    evidenceOutputPath,
    ...optionalForwardedArg(argv, "--safety-feed"),
    ...(positiveEvidencePath ? ["--positive-evidence", positiveEvidencePath] : []),
  ];
  const evidenceOutput = JSON.parse(runTokenCurationEvidenceTemplateCli({ argv: evidenceArgv, env: {} }));
  const positiveEvidenceAppliedCount = evidenceOutput.result.positiveEvidenceAppliedCount;

  return JSON.stringify({
    ok: true,
    result: {
      inputCandidateCount: draftOutput.result.inputCandidateCount,
      draftEntryCount: draftOutput.result.draftEntryCount,
      evidenceEntryCount: evidenceOutput.result.evidenceEntryCount,
      safetyFeedMatchCount: evidenceOutput.result.safetyFeedMatchCount,
      ...(positiveEvidenceOutput ? { positiveEvidenceEntryCount: positiveEvidenceOutput.result.positiveEvidenceEntryCount } : {}),
      ...(typeof positiveEvidenceAppliedCount === "number" ? { positiveEvidenceAppliedCount } : {}),
      draftWritten: draftOutput.result.outputWritten,
      ...(positiveEvidenceOutput ? { positiveEvidenceWritten: positiveEvidenceOutput.result.outputWritten } : {}),
      evidenceTemplateWritten: evidenceOutput.result.outputWritten,
      nextAction: typeof positiveEvidenceAppliedCount === "number" && positiveEvidenceAppliedCount > 0
        ? "run_curation_review"
        : "fill_positive_evidence_then_run_curation_review",
    },
  }, null, 2);
}

function optionalForwardedArg(argv: string[], flag: string): string[] {
  const value = stringArg(argv, flag);
  return value ? [flag, value] : [];
}

function stringArg(argv: string[], flag: string): string | undefined {
  const index = argv.indexOf(flag);
  if (index === -1) {
    return undefined;
  }
  const value = argv[index + 1];
  return value && !value.startsWith("--") ? value : undefined;
}
