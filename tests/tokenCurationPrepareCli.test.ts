import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { runTokenCurationPrepareCli } from "../src/cli/tokenCurationPrepare.js";
import { parseTokenRegistry } from "../src/config/tokenRegistry.js";

describe("runTokenCurationPrepareCli", () => {
  it("prepares draft and conservative evidence template without leaking addresses in stdout", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-token-curation-prepare-"));
    const inputPath = join(dir, "private-candidates.json");
    const draftPath = join(dir, "draft.json");
    const evidencePath = join(dir, "evidence.json");
    writeFileSync(inputPath, JSON.stringify({
      ok: true,
      generatedAtUnixSeconds: 1_000,
      tokenRegistryHash: "a".repeat(64),
      candidateCount: 2,
      candidates: [
        {
          chainId: 8453,
          token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          symbol: "USDC",
          decimals: 6,
          discoveredInScenarioIds: ["live-readonly-all-supported-chains-scan"],
        },
        {
          chainId: 59144,
          token: "0x176211869ca2b568f2a7d4ee941e073a821ee1ff",
          symbol: "USDC",
          decimals: 6,
          discoveredInScenarioIds: ["live-readonly-chain-59144-to-59144"],
        },
      ],
    }), "utf8");

    const output = runTokenCurationPrepareCli({
      argv: [
        "node",
        "src/prepareTokenCuration.ts",
        "--input",
        inputPath,
        "--draft-output",
        draftPath,
        "--evidence-output",
        evidencePath,
        "--reviewed-at",
        "2026-06-24",
      ],
      env: {},
    });
    const parsedOutput = JSON.parse(output);
    const draft = parseTokenRegistry(JSON.parse(readFileSync(draftPath, "utf8")));
    const evidence = JSON.parse(readFileSync(evidencePath, "utf8"));

    expect(parsedOutput).toEqual({
      ok: true,
      result: {
        inputCandidateCount: 2,
        draftEntryCount: 2,
        evidenceEntryCount: 2,
        safetyFeedMatchCount: 0,
        draftWritten: true,
        evidenceTemplateWritten: true,
        nextAction: "fill_positive_evidence_then_run_curation_review",
      },
    });
    expect(output).not.toContain("0x833589fcd6edb6e08f4c7c32d4f71b54bda02913");
    expect(output).not.toContain(draftPath);
    expect(output).not.toContain(evidencePath);
    expect(existsSync(draftPath)).toBe(true);
    expect(existsSync(evidencePath)).toBe(true);
    expect(draft).toHaveLength(2);
    expect(draft.every((entry) => entry.executableByDefault === false && entry.riskLevel === "unknown")).toBe(true);
    expect(evidence.evidence).toHaveLength(2);
    expect(evidence.evidence.every((entry: Record<string, unknown>) =>
      entry["metadataVerified"] === false &&
      entry["sellable"] === false &&
      entry["liquidityUsd"] === "0"
    )).toBe(true);
  });

  it("normalizes local provider evidence during prepare and forwards it to the evidence template", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-token-curation-prepare-provider-evidence-"));
    const inputPath = join(dir, "private-candidates.json");
    const draftPath = join(dir, "draft.json");
    const providerEvidencePath = join(dir, "provider-evidence.json");
    const positiveEvidencePath = join(dir, "positive-evidence.json");
    const evidencePath = join(dir, "evidence.json");
    writeFileSync(inputPath, JSON.stringify({
      ok: true,
      generatedAtUnixSeconds: 1_000,
      tokenRegistryHash: "a".repeat(64),
      candidateCount: 1,
      candidates: [
        {
          chainId: 8453,
          token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          symbol: "USDC",
          decimals: 6,
          discoveredInScenarioIds: ["live-readonly-all-supported-chains-scan"],
        },
      ],
    }), "utf8");
    writeFileSync(providerEvidencePath, JSON.stringify({
      generatedAtUnixSeconds: 1_000,
      metadata: [
        {
          chainId: 8453,
          token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          symbol: "USDC",
          decimals: 6,
          verified: true,
        },
      ],
      liquidity: [
        {
          chainId: 8453,
          token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          liquidityUsd: "2500000",
        },
      ],
      sellability: [
        {
          chainId: 8453,
          token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          sellable: true,
          buyTaxBps: 0,
          sellTaxBps: 0,
        },
      ],
      security: [safeSecurityEntry(8453, "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913")],
    }), "utf8");

    const output = runTokenCurationPrepareCli({
      argv: [
        "node",
        "src/prepareTokenCuration.ts",
        "--input",
        inputPath,
        "--draft-output",
        draftPath,
        "--evidence-output",
        evidencePath,
        "--provider-evidence",
        providerEvidencePath,
        "--positive-evidence-output",
        positiveEvidencePath,
        "--reviewed-at",
        "2026-06-24",
      ],
      env: {},
    });
    const parsedOutput = JSON.parse(output);
    const positiveEvidence = JSON.parse(readFileSync(positiveEvidencePath, "utf8"));
    const evidence = JSON.parse(readFileSync(evidencePath, "utf8"));

    expect(parsedOutput).toEqual({
      ok: true,
      result: {
        inputCandidateCount: 1,
        draftEntryCount: 1,
        evidenceEntryCount: 1,
        safetyFeedMatchCount: 0,
        positiveEvidenceEntryCount: 1,
        positiveEvidenceAppliedCount: 1,
        draftWritten: true,
        positiveEvidenceWritten: true,
        evidenceTemplateWritten: true,
        nextAction: "run_curation_review",
      },
    });
    expect(output).not.toContain("0x833589fcd6edb6e08f4c7c32d4f71b54bda02913");
    expect(output).not.toContain(providerEvidencePath);
    expect(output).not.toContain(positiveEvidencePath);
    expect(positiveEvidence.evidence).toHaveLength(1);
    expect(evidence.evidence).toHaveLength(1);
    expect(evidence.evidence[0]).toMatchObject({
      metadataVerified: true,
      sellable: true,
      liquidityUsd: "2500000",
      reviewStatus: "positive_evidence_collected",
    });
  });
});

function safeSecurityEntry(chainId: number, token: string): Record<string, unknown> {
  return {
    chainId,
    token,
    honeypot: false,
    blacklisted: false,
    paused: false,
    frozen: false,
    proxy: false,
    ownerCanMint: false,
    ownerCanChangeFees: false,
    ownerCanChangeBlacklist: false,
    sanctionsRisk: false,
    coverage: completeSecurityCoverage(),
  };
}

function completeSecurityCoverage(): Record<string, boolean> {
  return {
    honeypot: true,
    blacklisted: true,
    paused: true,
    frozen: true,
    proxy: true,
    ownerCanMint: true,
    ownerCanChangeFees: true,
    ownerCanChangeBlacklist: true,
    sanctionsRisk: true,
  };
}
