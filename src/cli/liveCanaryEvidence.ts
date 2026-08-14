import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { REVIEWED_AGENT_WALLET_CLI_VERSION } from "../config/agentWalletCliContract.js";
import { readBoundedJsonFile } from "../storage/boundedFile.js";
import { buildReleaseManifest } from "./releaseManifest.js";

export type RequiredLiveCanaryMode = "per-chain-native" | "single-destination";

export interface LiveCanaryEvidence {
  schemaVersion: 1;
  mode: RequiredLiveCanaryMode;
  generatedAtUnixSeconds: number;
  releaseSourceSha256: string;
  agentWalletCliVersion: string;
  sourceChainCount: 1;
  submittedOperationCount: 1;
  explicitDestination: boolean;
  crossChain: boolean;
  bridgeUsed: boolean;
  freshPreviewBindingVerified: true;
  activeAgentWalletBindingVerified: true;
  tokenRegistryBindingVerified: true;
  operationCountCapVerified: true;
  guardModeVerified: true;
  serviceFeeEnabled: false;
  mfaCompleted: true;
  terminalStatus: "completed";
  terminalSuccess: true;
  postExecutionReadOnlyVerified: true;
  repeatSubmitDuplicatePreventionVerified: true;
  estimatedFeeTotalUsd: string;
  maxFeePerOperationUsd: string;
}

export type LiveCanaryEvidenceWriteInput = Omit<
  LiveCanaryEvidence,
  "schemaVersion" | "releaseSourceSha256" | "agentWalletCliVersion"
>;

export interface LiveCanaryEvidenceSetResult {
  ok: boolean;
  verifiedModes: RequiredLiveCanaryMode[];
  issueCodes: string[];
}

const requiredModes: RequiredLiveCanaryMode[] = ["per-chain-native", "single-destination"];
const maxEvidenceFiles = 32;
const maxEvidenceBytes = 16 * 1024;
const maxEvidenceAgeSeconds = 7 * 24 * 60 * 60;
const maxFutureClockSkewSeconds = 5 * 60;
const evidenceFilenamePattern = /^(per-chain-native|single-destination)-([1-9][0-9]{0,11})\.json$/u;
const sha256Pattern = /^[a-f0-9]{64}$/u;
const boundedUsdPattern = /^(?:0|[1-9][0-9]{0,5})(?:\.[0-9]{1,6})?$/u;
const evidenceKeys = [
  "schemaVersion",
  "mode",
  "generatedAtUnixSeconds",
  "releaseSourceSha256",
  "agentWalletCliVersion",
  "sourceChainCount",
  "submittedOperationCount",
  "explicitDestination",
  "crossChain",
  "bridgeUsed",
  "freshPreviewBindingVerified",
  "activeAgentWalletBindingVerified",
  "tokenRegistryBindingVerified",
  "operationCountCapVerified",
  "guardModeVerified",
  "serviceFeeEnabled",
  "mfaCompleted",
  "terminalStatus",
  "terminalSuccess",
  "postExecutionReadOnlyVerified",
  "repeatSubmitDuplicatePreventionVerified",
  "estimatedFeeTotalUsd",
  "maxFeePerOperationUsd",
] as const;

export function liveCanaryEvidenceDirectory(rootDir = "."): string {
  return join(rootDir, ".sweep-dust", "canary-evidence");
}

export function releaseSourceSha256(rootDir = "."): string {
  const manifest = buildReleaseManifest({ rootDir, generatedAtUnixSeconds: 0 });
  const canonicalFiles = manifest.files.map((file) => [file.path, file.byteLength, file.sha256]);
  return createHash("sha256").update(JSON.stringify(canonicalFiles)).digest("hex");
}

export function writeLiveCanaryEvidence(input: {
  rootDir?: string;
  evidenceDir?: string;
  evidence: LiveCanaryEvidenceWriteInput;
}): string {
  const rootDir = input.rootDir ?? ".";
  const evidenceDir = input.evidenceDir ?? liveCanaryEvidenceDirectory(rootDir);
  ensurePrivateEvidenceDirectory(evidenceDir);
  const artifact: LiveCanaryEvidence = {
    schemaVersion: 1,
    ...input.evidence,
    releaseSourceSha256: releaseSourceSha256(rootDir),
    agentWalletCliVersion: REVIEWED_AGENT_WALLET_CLI_VERSION,
  };
  assertLiveCanaryEvidence(artifact);
  const path = join(evidenceDir, `${artifact.mode}-${artifact.generatedAtUnixSeconds}.json`);
  writeFileSync(path, `${JSON.stringify(artifact, null, 2)}\n`, {
    encoding: "utf8",
    flag: "wx",
    mode: 0o600,
  });
  return path;
}

export function recordVerifiedLiveCanaryEvidence(input: {
  report: unknown;
  rootDir?: string;
  evidenceDir?: string;
}): boolean {
  const evidence = liveCanaryEvidenceFromReport(input.report);
  if (!evidence) return false;
  try {
    writeLiveCanaryEvidence({
      ...(input.rootDir ? { rootDir: input.rootDir } : {}),
      ...(input.evidenceDir ? { evidenceDir: input.evidenceDir } : {}),
      evidence,
    });
    return true;
  } catch {
    return false;
  }
}

export function liveCanaryEvidenceFromReport(report: unknown): LiveCanaryEvidenceWriteInput | undefined {
  if (!isPlainRecord(report) || report["ok"] !== true || !isPlainRecord(report["summary"])) return undefined;
  const summary = report["summary"];
  const mode = summary["sweepMode"];
  const generatedAtUnixSeconds = report["generatedAtUnixSeconds"];
  const sourceChainIds = summary["sourceChainIds"];
  const destinationChainId = summary["destinationChainId"];
  const estimatedFeeTotalUsd = summary["estimatedFeeTotalUsd"];
  const maxFeePerOperationUsd = summary["maxFeePerOperationUsd"];
  if (
    (mode !== "per-chain-native" && mode !== "single-destination") ||
    !Number.isSafeInteger(generatedAtUnixSeconds) ||
    (generatedAtUnixSeconds as number) <= 0 ||
    !Array.isArray(sourceChainIds) ||
    sourceChainIds.length !== 1 ||
    !Number.isSafeInteger(sourceChainIds[0]) ||
    summary["dustExecutableStepCount"] !== 1 ||
    summary["executionStatus"] !== "completed" ||
    summary["canaryVerification"] !== "verified" ||
    summary["previewBindingVerified"] !== true ||
    summary["activeAgentWalletBindingVerified"] !== true ||
    summary["tokenRegistryBindingVerified"] !== true ||
    summary["operationCountCapVerified"] !== true ||
    summary["guardModeVerified"] !== true ||
    summary["serviceFeeEnabled"] !== false ||
    summary["mfaCompleted"] !== true ||
    summary["repeatSubmitDuplicatePreventionVerified"] !== true ||
    summary["postExecutionPreviewVerification"] !== "no_prior_dust_steps" ||
    typeof estimatedFeeTotalUsd !== "string" ||
    typeof maxFeePerOperationUsd !== "string"
  ) {
    return undefined;
  }
  const sourceChainId = sourceChainIds[0] as number;
  const singleDestination = mode === "single-destination";
  if (
    (!singleDestination && (
      summary["destinationChainId"] !== undefined ||
      summary["nativeBridgeStepCount"] !== 0 ||
      summary["destinationNativeBalanceVerification"] !== "not_applicable"
    )) ||
    (singleDestination && (
      !Number.isSafeInteger(destinationChainId) ||
      destinationChainId === sourceChainId ||
      summary["destinationNativeBalanceVerification"] !== "increased"
    ))
  ) {
    return undefined;
  }
  const evidence: LiveCanaryEvidenceWriteInput = {
    mode,
    generatedAtUnixSeconds: generatedAtUnixSeconds as number,
    sourceChainCount: 1,
    submittedOperationCount: 1,
    explicitDestination: singleDestination,
    crossChain: singleDestination,
    bridgeUsed: singleDestination,
    freshPreviewBindingVerified: true,
    activeAgentWalletBindingVerified: true,
    tokenRegistryBindingVerified: true,
    operationCountCapVerified: true,
    guardModeVerified: true,
    serviceFeeEnabled: false,
    mfaCompleted: true,
    terminalStatus: "completed",
    terminalSuccess: true,
    postExecutionReadOnlyVerified: true,
    repeatSubmitDuplicatePreventionVerified: true,
    estimatedFeeTotalUsd,
    maxFeePerOperationUsd,
  };
  try {
    assertLiveCanaryEvidence({
      schemaVersion: 1,
      ...evidence,
      releaseSourceSha256: "0".repeat(64),
      agentWalletCliVersion: REVIEWED_AGENT_WALLET_CLI_VERSION,
    });
    return evidence;
  } catch {
    return undefined;
  }
}

export function validateLiveCanaryEvidenceSet(input: {
  rootDir?: string;
  evidenceDir?: string;
  nowUnixSeconds?: number;
} = {}): LiveCanaryEvidenceSetResult {
  const rootDir = input.rootDir ?? ".";
  const evidenceDir = input.evidenceDir ?? liveCanaryEvidenceDirectory(rootDir);
  const nowUnixSeconds = input.nowUnixSeconds ?? Math.floor(Date.now() / 1_000);
  const verifiedModes = new Set<RequiredLiveCanaryMode>();
  const issueCodes = new Set<string>();

  if (!existsSync(evidenceDir)) {
    return missingEvidenceResult();
  }
  const directoryStats = lstatSync(evidenceDir);
  if (!directoryStats.isDirectory() || directoryStats.isSymbolicLink()) {
    return failedEvidenceResult("canary_evidence_directory_invalid");
  }
  const entries = readdirSync(evidenceDir, { withFileTypes: true });
  if (entries.length === 0 || entries.length > maxEvidenceFiles) {
    return failedEvidenceResult("canary_evidence_file_count_invalid");
  }

  const sourceSha256 = releaseSourceSha256(rootDir);
  for (const entry of entries) {
    const filenameMatch = evidenceFilenamePattern.exec(entry.name);
    if (!entry.isFile() || entry.isSymbolicLink() || !filenameMatch) {
      issueCodes.add("canary_evidence_file_invalid");
      continue;
    }
    try {
      const parsed = readBoundedJsonFile(join(evidenceDir, entry.name), {
        minBytes: 2,
        maxBytes: maxEvidenceBytes,
        description: "Live canary evidence",
      });
      const evidence = assertLiveCanaryEvidence(parsed);
      if (evidence.mode !== filenameMatch[1] || evidence.generatedAtUnixSeconds !== Number(filenameMatch[2])) {
        issueCodes.add("canary_evidence_filename_mismatch");
        continue;
      }
      if (evidence.releaseSourceSha256 !== sourceSha256) {
        continue;
      }
      if (
        evidence.generatedAtUnixSeconds < nowUnixSeconds - maxEvidenceAgeSeconds ||
        evidence.generatedAtUnixSeconds > nowUnixSeconds + maxFutureClockSkewSeconds
      ) {
        continue;
      }
      verifiedModes.add(evidence.mode);
    } catch {
      issueCodes.add("canary_evidence_schema_invalid");
    }
  }

  for (const mode of requiredModes) {
    if (!verifiedModes.has(mode)) {
      issueCodes.add(`canary_evidence_${mode.replaceAll("-", "_")}_missing_or_stale`);
    }
  }
  return {
    ok: issueCodes.size === 0,
    verifiedModes: requiredModes.filter((mode) => verifiedModes.has(mode)),
    issueCodes: [...issueCodes].sort(),
  };
}

export function assertLiveCanaryEvidence(value: unknown): LiveCanaryEvidence {
  if (!isPlainRecord(value) || !hasExactKeys(value, evidenceKeys)) {
    throw new Error("Live canary evidence has an invalid schema");
  }
  const mode = value["mode"];
  const generatedAtUnixSeconds = value["generatedAtUnixSeconds"];
  const estimatedFeeTotalUsd = value["estimatedFeeTotalUsd"];
  const maxFeePerOperationUsd = value["maxFeePerOperationUsd"];
  if (
    value["schemaVersion"] !== 1 ||
    (mode !== "per-chain-native" && mode !== "single-destination") ||
    !Number.isSafeInteger(generatedAtUnixSeconds) ||
    (generatedAtUnixSeconds as number) <= 0 ||
    typeof value["releaseSourceSha256"] !== "string" ||
    !sha256Pattern.test(value["releaseSourceSha256"] as string) ||
    value["agentWalletCliVersion"] !== REVIEWED_AGENT_WALLET_CLI_VERSION ||
    value["sourceChainCount"] !== 1 ||
    value["submittedOperationCount"] !== 1 ||
    value["freshPreviewBindingVerified"] !== true ||
    value["activeAgentWalletBindingVerified"] !== true ||
    value["tokenRegistryBindingVerified"] !== true ||
    value["operationCountCapVerified"] !== true ||
    value["guardModeVerified"] !== true ||
    value["serviceFeeEnabled"] !== false ||
    value["mfaCompleted"] !== true ||
    value["terminalStatus"] !== "completed" ||
    value["terminalSuccess"] !== true ||
    value["postExecutionReadOnlyVerified"] !== true ||
    value["repeatSubmitDuplicatePreventionVerified"] !== true ||
    typeof estimatedFeeTotalUsd !== "string" ||
    !boundedUsdPattern.test(estimatedFeeTotalUsd) ||
    Number(estimatedFeeTotalUsd) > 10_000 ||
    typeof maxFeePerOperationUsd !== "string" ||
    !boundedUsdPattern.test(maxFeePerOperationUsd) ||
    Number(maxFeePerOperationUsd) <= 0 ||
    Number(maxFeePerOperationUsd) > 25
  ) {
    throw new Error("Live canary evidence did not satisfy terminal release requirements");
  }
  if (
    mode === "per-chain-native" &&
    (value["explicitDestination"] !== false || value["crossChain"] !== false || value["bridgeUsed"] !== false)
  ) {
    throw new Error("Per-chain-native canary evidence must prove a same-chain route without a bridge");
  }
  if (
    mode === "single-destination" &&
    (value["explicitDestination"] !== true || value["crossChain"] !== true || value["bridgeUsed"] !== true)
  ) {
    throw new Error("Single-destination canary evidence must prove an explicit cross-chain route");
  }
  return value as unknown as LiveCanaryEvidence;
}

function ensurePrivateEvidenceDirectory(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const stats = lstatSync(path);
  if (!stats.isDirectory() || stats.isSymbolicLink()) {
    throw new Error("Live canary evidence directory must be a regular directory");
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const required = [...expected].sort();
  return actual.length === required.length && actual.every((key, index) => key === required[index]);
}

function missingEvidenceResult(): LiveCanaryEvidenceSetResult {
  return {
    ok: false,
    verifiedModes: [],
    issueCodes: requiredModes.map((mode) => `canary_evidence_${mode.replaceAll("-", "_")}_missing_or_stale`),
  };
}

function failedEvidenceResult(issueCode: string): LiveCanaryEvidenceSetResult {
  return { ok: false, verifiedModes: [], issueCodes: [issueCode] };
}
