import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  liveCanaryEvidenceFromReport,
  recordVerifiedLiveCanaryEvidence,
  releaseSourceSha256,
  validateLiveCanaryEvidenceSet,
  writeLiveCanaryEvidence,
  type LiveCanaryEvidenceWriteInput,
} from "../src/cli/liveCanaryEvidence.js";

const nowUnixSeconds = 1_800_000_000;

describe("live canary release evidence", () => {
  it("accepts one fresh source-bound terminal artifact for each required mode", () => {
    const rootDir = releaseRoot();
    writeEvidence(rootDir, perChainEvidence(nowUnixSeconds));
    writeEvidence(rootDir, singleDestinationEvidence(nowUnixSeconds + 1));

    expect(validateLiveCanaryEvidenceSet({ rootDir, nowUnixSeconds: nowUnixSeconds + 2 })).toEqual({
      ok: true,
      verifiedModes: ["per-chain-native", "single-destination"],
      issueCodes: [],
    });
  });

  it("fails when either required terminal canary is absent", () => {
    const rootDir = releaseRoot();
    writeEvidence(rootDir, perChainEvidence(nowUnixSeconds));

    expect(validateLiveCanaryEvidenceSet({ rootDir, nowUnixSeconds })).toMatchObject({
      ok: false,
      verifiedModes: ["per-chain-native"],
      issueCodes: ["canary_evidence_single_destination_missing_or_stale"],
    });
  });

  it("invalidates otherwise valid evidence after release source drift", () => {
    const rootDir = releaseRoot();
    writeEvidence(rootDir, perChainEvidence(nowUnixSeconds));
    writeEvidence(rootDir, singleDestinationEvidence(nowUnixSeconds + 1));
    writeFileSync(join(rootDir, "README.md"), "changed release source", "utf8");

    expect(validateLiveCanaryEvidenceSet({ rootDir, nowUnixSeconds: nowUnixSeconds + 2 })).toMatchObject({
      ok: false,
      verifiedModes: [],
      issueCodes: expect.arrayContaining([
        "canary_evidence_per_chain_native_missing_or_stale",
        "canary_evidence_single_destination_missing_or_stale",
      ]),
    });
  });

  it("rejects stale artifacts even when their release source matches", () => {
    const rootDir = releaseRoot();
    const staleTimestamp = nowUnixSeconds - (8 * 24 * 60 * 60);
    writeEvidence(rootDir, perChainEvidence(staleTimestamp));
    writeEvidence(rootDir, singleDestinationEvidence(staleTimestamp + 1));

    expect(validateLiveCanaryEvidenceSet({ rootDir, nowUnixSeconds })).toMatchObject({
      ok: false,
      verifiedModes: [],
    });
  });

  it("rejects extra fields and route claims that weaken the required canaries", () => {
    const rootDir = releaseRoot();
    const evidenceDir = join(rootDir, ".sweep-dust", "canary-evidence");
    mkdirSync(evidenceDir, { recursive: true });
    const unsafe = {
      ...completeArtifact(rootDir, perChainEvidence(nowUnixSeconds)),
      walletAddress: "must-not-be-recorded",
    };
    writeFileSync(
      join(evidenceDir, `per-chain-native-${nowUnixSeconds}.json`),
      JSON.stringify(unsafe),
      "utf8",
    );
    writeFileSync(
      join(evidenceDir, `single-destination-${nowUnixSeconds + 1}.json`),
      JSON.stringify({
        ...completeArtifact(rootDir, singleDestinationEvidence(nowUnixSeconds + 1)),
        crossChain: false,
      }),
      "utf8",
    );

    expect(validateLiveCanaryEvidenceSet({ rootDir, nowUnixSeconds: nowUnixSeconds + 2 })).toMatchObject({
      ok: false,
      verifiedModes: [],
      issueCodes: expect.arrayContaining(["canary_evidence_schema_invalid"]),
    });
  });

  it("records only a complete one-operation terminal report with MFA and replay evidence", () => {
    const rootDir = releaseRoot();
    const report = verifiedReport("per-chain-native", nowUnixSeconds);

    expect(liveCanaryEvidenceFromReport(report)).toMatchObject({
      mode: "per-chain-native",
      submittedOperationCount: 1,
      terminalSuccess: true,
      mfaCompleted: true,
    });
    expect(recordVerifiedLiveCanaryEvidence({ report, rootDir })).toBe(true);
    expect(validateLiveCanaryEvidenceSet({ rootDir, nowUnixSeconds })).toMatchObject({
      ok: false,
      verifiedModes: ["per-chain-native"],
    });
  });

  it("does not record same-chain single-destination or incomplete MFA evidence", () => {
    const rootDir = releaseRoot();
    const sameChain = verifiedReport("single-destination", nowUnixSeconds);
    sameChain.summary.destinationChainId = 8453;
    const noMfa = verifiedReport("per-chain-native", nowUnixSeconds + 1);
    noMfa.summary.mfaCompleted = false;

    expect(liveCanaryEvidenceFromReport(sameChain)).toBeUndefined();
    expect(recordVerifiedLiveCanaryEvidence({ report: noMfa, rootDir })).toBe(false);
    expect(validateLiveCanaryEvidenceSet({ rootDir, nowUnixSeconds: nowUnixSeconds + 1 })).toMatchObject({
      ok: false,
      verifiedModes: [],
    });
  });
});

function releaseRoot(): string {
  const rootDir = mkdtempSync(join(tmpdir(), "sweep-dust-canary-evidence-"));
  writeFileSync(join(rootDir, "package.json"), JSON.stringify({ name: "test-release", version: "1.0.0" }), "utf8");
  writeFileSync(join(rootDir, "README.md"), "release source", "utf8");
  return rootDir;
}

function writeEvidence(rootDir: string, evidence: LiveCanaryEvidenceWriteInput): void {
  writeLiveCanaryEvidence({ rootDir, evidence });
}

function completeArtifact(rootDir: string, evidence: LiveCanaryEvidenceWriteInput): Record<string, unknown> {
  return {
    schemaVersion: 1,
    ...evidence,
    releaseSourceSha256: releaseSourceSha256(rootDir),
    agentWalletCliVersion: "6.0.0",
  };
}

function perChainEvidence(generatedAtUnixSeconds: number): LiveCanaryEvidenceWriteInput {
  return {
    mode: "per-chain-native",
    generatedAtUnixSeconds,
    sourceChainCount: 1,
    submittedOperationCount: 1,
    explicitDestination: false,
    crossChain: false,
    bridgeUsed: false,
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
    estimatedFeeTotalUsd: "0.10",
    maxFeePerOperationUsd: "1",
  };
}

function singleDestinationEvidence(generatedAtUnixSeconds: number): LiveCanaryEvidenceWriteInput {
  return {
    ...perChainEvidence(generatedAtUnixSeconds),
    mode: "single-destination",
    explicitDestination: true,
    crossChain: true,
    bridgeUsed: true,
  };
}

function verifiedReport(
  mode: "per-chain-native" | "single-destination",
  generatedAtUnixSeconds: number,
): { ok: boolean; generatedAtUnixSeconds: number; summary: Record<string, unknown> } {
  const singleDestination = mode === "single-destination";
  return {
    ok: true,
    generatedAtUnixSeconds,
    summary: {
      sweepMode: mode,
      sourceChainIds: [8453],
      ...(singleDestination ? { destinationChainId: 59144 } : {}),
      dustExecutableStepCount: 1,
      nativeBridgeStepCount: singleDestination ? 1 : 0,
      executionStatus: "completed",
      canaryVerification: "verified",
      previewBindingVerified: true,
      activeAgentWalletBindingVerified: true,
      tokenRegistryBindingVerified: true,
      operationCountCapVerified: true,
      guardModeVerified: true,
      serviceFeeEnabled: false,
      mfaCompleted: true,
      repeatSubmitDuplicatePreventionVerified: true,
      destinationNativeBalanceVerification: singleDestination ? "increased" : "not_applicable",
      postExecutionPreviewVerification: "no_prior_dust_steps",
      estimatedFeeTotalUsd: "0.10",
      maxFeePerOperationUsd: "1",
    },
  };
}
