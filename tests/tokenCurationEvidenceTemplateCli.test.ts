import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { runTokenCurationEvidenceTemplateCli } from "../src/cli/tokenCurationEvidenceTemplate.js";
import { runTokenCurationEvidenceCli } from "../src/cli/tokenCurationEvidence.js";

describe("runTokenCurationEvidenceTemplateCli", () => {
  it("writes a conservative evidence template without leaking token addresses in stdout", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-token-curation-evidence-template-"));
    const draftPath = join(dir, "draft.json");
    const safetyFeedPath = join(dir, "safety-feed.json");
    const outputPath = join(dir, "evidence-template.json");
    writeFileSync(draftPath, JSON.stringify([
      draftEntry(8453, "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", "USDC"),
      draftEntry(59144, "0x176211869ca2b568f2a7d4ee941e073a821ee1ff", "USDC"),
    ]), "utf8");
    writeFileSync(safetyFeedPath, JSON.stringify([
      {
        chainId: 59144,
        token: "0x176211869ca2b568f2a7d4ee941e073a821ee1ff",
        level: "unsellable",
        reasons: ["Safety feed: sell simulation failed"],
      },
    ]), "utf8");

    const output = runTokenCurationEvidenceTemplateCli({
      argv: [
        "node",
        "src/createTokenCurationEvidenceTemplate.ts",
        "--draft",
        draftPath,
        "--safety-feed",
        safetyFeedPath,
        "--output",
        outputPath,
      ],
      env: {},
    });
    const parsedOutput = JSON.parse(output);
    const template = JSON.parse(readFileSync(outputPath, "utf8"));

    expect(parsedOutput).toEqual({
      ok: true,
      result: {
        draftEntryCount: 2,
        evidenceEntryCount: 2,
        safetyFeedMatchCount: 1,
        outputWritten: true,
      },
    });
    expect(output).not.toContain("0x833589fcd6edb6e08f4c7c32d4f71b54bda02913");
    expect(output).not.toContain(outputPath);
    expect(template).toEqual({
      generatedAtUnixSeconds: expect.any(Number),
      evidence: [
        expect.objectContaining({
          chainId: 8453,
          token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          symbol: "USDC",
          metadataVerified: false,
          sellable: false,
          liquidityUsd: "0",
          reviewStatus: "needs_positive_evidence",
        }),
        expect.objectContaining({
          chainId: 59144,
          token: "0x176211869ca2b568f2a7d4ee941e073a821ee1ff",
          symbol: "USDC",
          metadataVerified: false,
          sellable: false,
          liquidityUsd: "0",
          safetyFeedLevel: "unsellable",
          reviewStatus: "blocked_by_safety_feed",
        }),
      ],
    });

    const reviewOutput = runTokenCurationEvidenceCli({
      argv: ["node", "src/reviewTokenCuration.ts", "--draft", draftPath, "--evidence", outputPath],
      env: {},
    });
    expect(JSON.parse(reviewOutput)).toEqual({
      ok: true,
      result: {
        draftEntryCount: 2,
        eligibleForHumanReviewCount: 0,
        blockedCount: 2,
        blockedCodeCounts: {
          low_liquidity: 2,
          metadata_unverified: 2,
          not_sellable: 2,
        },
        outputWritten: false,
      },
    });
  });

  it("applies bounded positive evidence without overriding safety-feed blocks", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-token-curation-evidence-template-positive-"));
    const draftPath = join(dir, "draft.json");
    const safetyFeedPath = join(dir, "safety-feed.json");
    const positiveEvidencePath = join(dir, "positive-evidence.json");
    const outputPath = join(dir, "evidence-template.json");
    writeFileSync(draftPath, JSON.stringify([
      draftEntry(8453, "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", "USDC"),
      draftEntry(59144, "0x176211869ca2b568f2a7d4ee941e073a821ee1ff", "USDC"),
    ]), "utf8");
    writeFileSync(safetyFeedPath, JSON.stringify([
      {
        chainId: 59144,
        token: "0x176211869ca2b568f2a7d4ee941e073a821ee1ff",
        level: "unsellable",
        reasons: ["Safety feed: sell simulation failed"],
      },
    ]), "utf8");
    writeFileSync(positiveEvidencePath, JSON.stringify({
      generatedAtUnixSeconds: 1_000,
      evidence: [
        {
          chainId: 8453,
          token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          metadata: { symbol: "USDC", decimals: 6, verified: true },
          liquidity: { liquidityUsd: "2500000" },
          sellability: { sellable: true, buyTaxBps: 0, sellTaxBps: 0 },
          security: {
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
          },
        },
        {
          chainId: 59144,
          token: "0x176211869ca2b568f2a7d4ee941e073a821ee1ff",
          metadata: { symbol: "USDC", decimals: 6, verified: true },
          liquidity: { liquidityUsd: "2500000" },
          sellability: { sellable: true, buyTaxBps: 0, sellTaxBps: 0 },
          security: {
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
          },
        },
      ],
    }), "utf8");

    const output = runTokenCurationEvidenceTemplateCli({
      argv: [
        "node",
        "src/createTokenCurationEvidenceTemplate.ts",
        "--draft",
        draftPath,
        "--safety-feed",
        safetyFeedPath,
        "--positive-evidence",
        positiveEvidencePath,
        "--output",
        outputPath,
      ],
      env: {},
    });
    const template = JSON.parse(readFileSync(outputPath, "utf8"));

    expect(JSON.parse(output)).toEqual({
      ok: true,
      result: {
        draftEntryCount: 2,
        evidenceEntryCount: 2,
        safetyFeedMatchCount: 1,
        positiveEvidenceMatchCount: 2,
        positiveEvidenceAppliedCount: 1,
        outputWritten: true,
      },
    });
    expect(output).not.toContain("0x833589fcd6edb6e08f4c7c32d4f71b54bda02913");
    expect(output).not.toContain(outputPath);
    expect(template.evidence).toEqual([
      expect.objectContaining({
        chainId: 8453,
        token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        metadataVerified: true,
        sellable: true,
        liquidityUsd: "2500000",
        buyTaxBps: 0,
        sellTaxBps: 0,
        ownerCanChangeBlacklist: false,
        reviewStatus: "positive_evidence_collected",
      }),
      expect.objectContaining({
        chainId: 59144,
        token: "0x176211869ca2b568f2a7d4ee941e073a821ee1ff",
        metadataVerified: false,
        sellable: false,
        liquidityUsd: "0",
        safetyFeedLevel: "unsellable",
        reviewStatus: "blocked_by_safety_feed",
      }),
    ]);

    const reviewOutput = runTokenCurationEvidenceCli({
      argv: [
        "node",
        "src/reviewTokenCuration.ts",
        "--draft",
        draftPath,
        "--evidence",
        outputPath,
        "--min-liquidity-usd",
        "1000",
      ],
      env: {},
    });
    expect(JSON.parse(reviewOutput).result).toEqual(expect.objectContaining({
      eligibleForHumanReviewCount: 1,
      blockedCount: 1,
    }));
  });

  it("rejects duplicate positive evidence for the same chain and token", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-token-curation-evidence-template-duplicate-"));
    const draftPath = join(dir, "draft.json");
    const safetyFeedPath = join(dir, "safety-feed.json");
    const positiveEvidencePath = join(dir, "positive-evidence.json");
    const evidence = {
      chainId: 8453,
      token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
      metadata: { symbol: "USDC", decimals: 6, verified: true },
      liquidity: { liquidityUsd: "2500000" },
      sellability: { sellable: true, buyTaxBps: 0, sellTaxBps: 0 },
      security: {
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
      },
    };
    writeFileSync(draftPath, JSON.stringify([
      draftEntry(evidence.chainId, evidence.token, "USDC"),
    ]), "utf8");
    writeFileSync(safetyFeedPath, "[]", "utf8");
    writeFileSync(positiveEvidencePath, JSON.stringify({ evidence: [evidence, evidence] }), "utf8");

    expect(() => runTokenCurationEvidenceTemplateCli({
      argv: [
        "node",
        "src/createTokenCurationEvidenceTemplate.ts",
        "--draft",
        draftPath,
        "--safety-feed",
        safetyFeedPath,
        "--positive-evidence",
        positiveEvidencePath,
        "--output",
        join(dir, "output.json"),
      ],
      env: {},
    })).toThrow("duplicate token entries");
  });

  it("rejects duplicate safety-feed entries for the same chain and token", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-token-curation-safety-feed-duplicate-"));
    const draftPath = join(dir, "draft.json");
    const safetyFeedPath = join(dir, "safety-feed.json");
    const token = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
    writeFileSync(draftPath, JSON.stringify([draftEntry(8453, token, "USDC")]), "utf8");
    writeFileSync(safetyFeedPath, JSON.stringify([
      { chainId: 8453, token, level: "unsellable", reasons: ["Simulation blocked"] },
      { chainId: 8453, token, level: "safe", reasons: ["Remote feed says safe"] },
    ]), "utf8");

    expect(() => runTokenCurationEvidenceTemplateCli({
      argv: [
        "node",
        "src/createTokenCurationEvidenceTemplate.ts",
        "--draft",
        draftPath,
        "--safety-feed",
        safetyFeedPath,
        "--output",
        join(dir, "output.json"),
      ],
      env: {},
    })).toThrow("duplicate token entries");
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
