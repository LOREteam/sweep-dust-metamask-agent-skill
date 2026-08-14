import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { runTokenCurationEvidenceCli } from "../src/cli/tokenCurationEvidence.js";

describe("runTokenCurationEvidenceCli", () => {
  it("writes an eligible-for-human-review report without promoting draft entries to executable", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-token-curation-evidence-"));
    const draftPath = join(dir, "draft.json");
    const evidencePath = join(dir, "evidence.json");
    const outputPath = join(dir, "review.json");
    writeFileSync(draftPath, JSON.stringify([
      draftEntry(8453, "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", "USDC"),
      draftEntry(59144, "0x176211869ca2b568f2a7d4ee941e073a821ee1ff", "USDC"),
    ]), "utf8");
    writeFileSync(evidencePath, JSON.stringify({
      generatedAtUnixSeconds: 1_000,
      evidence: [
        {
          chainId: 8453,
          token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          metadataVerified: true,
          sellable: true,
          liquidityUsd: "10000",
          buyTaxBps: 0,
          sellTaxBps: 0,
          honeypot: false,
          blacklisted: false,
          paused: false,
          frozen: false,
          ownerCanMint: false,
          ownerCanChangeFees: false,
          sanctionsRisk: false,
        },
        {
          chainId: 59144,
          token: "0x176211869ca2b568f2a7d4ee941e073a821ee1ff",
          metadataVerified: true,
          sellable: true,
          liquidityUsd: "10",
          buyTaxBps: 0,
          sellTaxBps: 0,
          honeypot: false,
          blacklisted: false,
          paused: false,
          frozen: false,
          ownerCanMint: false,
          ownerCanChangeFees: false,
          sanctionsRisk: false,
        },
      ],
    }), "utf8");

    const output = runTokenCurationEvidenceCli({
      argv: [
        "node",
        "src/reviewTokenCuration.ts",
        "--draft",
        draftPath,
        "--evidence",
        evidencePath,
        "--output",
        outputPath,
        "--min-liquidity-usd",
        "1000",
      ],
      env: {},
    });
    const parsedOutput = JSON.parse(output);
    const report = JSON.parse(readFileSync(outputPath, "utf8"));

    expect(parsedOutput).toEqual({
      ok: true,
      result: {
        draftEntryCount: 2,
        eligibleForHumanReviewCount: 1,
        blockedCount: 1,
        blockedCodeCounts: {
          low_liquidity: 1,
        },
        outputWritten: true,
      },
    });
    expect(output).not.toContain("0x833589fcd6edb6e08f4c7c32d4f71b54bda02913");
    expect(output).not.toContain(outputPath);
    expect(report).toEqual({
      ok: true,
      generatedAtUnixSeconds: expect.any(Number),
      policy: {
        minLiquidityUsd: "1000",
        maxTaxBps: 100,
      },
      eligibleForHumanReview: [
        expect.objectContaining({
          chainId: 8453,
          token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          symbol: "USDC",
          eligibleForHumanSafeReview: true,
          executableByDefault: false,
          riskLevel: "unknown",
        }),
      ],
      blocked: [
        expect.objectContaining({
          chainId: 59144,
          token: "0x176211869ca2b568f2a7d4ee941e073a821ee1ff",
          symbol: "USDC",
          codes: ["low_liquidity"],
          executableByDefault: false,
          riskLevel: "unknown",
        }),
      ],
    });
  });

  it("rejects duplicate token identities in reviewed evidence", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-token-curation-evidence-duplicate-"));
    const draftPath = join(dir, "draft.json");
    const evidencePath = join(dir, "evidence.json");
    const token = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
    const evidence = {
      chainId: 8453,
      token,
      metadataVerified: true,
      sellable: true,
      liquidityUsd: "10000",
      buyTaxBps: 0,
      sellTaxBps: 0,
      honeypot: false,
      blacklisted: false,
      paused: false,
      frozen: false,
      ownerCanMint: false,
      ownerCanChangeFees: false,
      sanctionsRisk: false,
    };
    writeFileSync(draftPath, JSON.stringify([draftEntry(8453, token, "USDC")]), "utf8");
    writeFileSync(evidencePath, JSON.stringify({ evidence: [evidence, evidence] }), "utf8");

    expect(() => runTokenCurationEvidenceCli({
      argv: ["node", "src/reviewTokenCuration.ts", "--draft", draftPath, "--evidence", evidencePath],
      env: {},
    })).toThrow("duplicate token entries");
  });

  it("rejects evidence artifacts that contain execution-shaped fields", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-token-curation-evidence-unsafe-"));
    const draftPath = join(dir, "draft.json");
    const evidencePath = join(dir, "evidence.json");
    writeFileSync(draftPath, JSON.stringify([
      draftEntry(8453, "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", "USDC"),
    ]), "utf8");
    writeFileSync(evidencePath, JSON.stringify({
      evidence: [
        {
          chainId: 8453,
          token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          metadataVerified: true,
          calldata: "0xdeadbeef",
        },
      ],
    }), "utf8");

    expect(() =>
      runTokenCurationEvidenceCli({
        argv: ["node", "src/reviewTokenCuration.ts", "--draft", draftPath, "--evidence", evidencePath],
        env: {},
      }),
    ).toThrow(/execution-shaped fields/);
  });

  it("normalizes local provider evidence and reviews the generated evidence artifact", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-token-curation-evidence-provider-"));
    const draftPath = join(dir, "draft.json");
    const providerEvidencePath = join(dir, "provider-evidence.json");
    const positiveEvidencePath = join(dir, "positive-evidence.json");
    const evidencePath = join(dir, "evidence.json");
    const outputPath = join(dir, "review.json");
    writeFileSync(draftPath, JSON.stringify([
      draftEntry(8453, "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", "USDC"),
    ]), "utf8");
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

    const output = runTokenCurationEvidenceCli({
      argv: [
        "node",
        "src/reviewTokenCuration.ts",
        "--draft",
        draftPath,
        "--provider-evidence",
        providerEvidencePath,
        "--positive-evidence-output",
        positiveEvidencePath,
        "--evidence-output",
        evidencePath,
        "--output",
        outputPath,
        "--min-liquidity-usd",
        "1000",
      ],
      env: {},
    });
    const parsedOutput = JSON.parse(output);
    const evidence = JSON.parse(readFileSync(evidencePath, "utf8"));
    const report = JSON.parse(readFileSync(outputPath, "utf8"));

    expect(parsedOutput).toEqual({
      ok: true,
      result: {
        draftEntryCount: 1,
        positiveEvidenceEntryCount: 1,
        positiveEvidenceAppliedCount: 1,
        eligibleForHumanReviewCount: 1,
        blockedCount: 0,
        blockedCodeCounts: {},
        positiveEvidenceWritten: true,
        evidenceWritten: true,
        outputWritten: true,
      },
    });
    expect(output).not.toContain("0x833589fcd6edb6e08f4c7c32d4f71b54bda02913");
    expect(output).not.toContain(providerEvidencePath);
    expect(output).not.toContain(outputPath);
    expect(evidence.evidence[0]).toMatchObject({
      metadataVerified: true,
      sellable: true,
      liquidityUsd: "2500000",
      reviewStatus: "positive_evidence_collected",
    });
    expect(report.eligibleForHumanReview).toEqual([
      expect.objectContaining({
        chainId: 8453,
        token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        symbol: "USDC",
        eligibleForHumanSafeReview: true,
        executableByDefault: false,
        riskLevel: "unknown",
      }),
    ]);
  });
});

function draftEntry(chainId: number, token: string, symbol: string): Record<string, unknown> {
  return {
    chainId,
    token,
    symbol,
    decimals: 6,
    riskLevel: "unknown",
    riskReasons: ["Private live-readonly curation candidate; not executable until safety review passes"],
    executableByDefault: false,
    governance: {
      reviewedAt: "2026-06-23",
      reviewer: "local-curation-draft",
      evidence: ["Private live-readonly curation candidate; metadata only"],
      rollbackTrigger: "Keep disabled if safety cannot be verified",
    },
  };
}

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
