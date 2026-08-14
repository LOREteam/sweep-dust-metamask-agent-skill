import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { runTokenCurationRegistryPatchCli } from "../src/cli/tokenCurationRegistryPatch.js";
import { parseTokenRegistry, tokenRegistryCurationFindings } from "../src/config/tokenRegistry.js";

describe("runTokenCurationRegistryPatchCli", () => {
  it("preflights registry patch readiness without writing a proposed registry or requiring governance metadata", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-token-curation-registry-patch-preflight-"));
    const baseRegistryPath = join(dir, "base-registry.json");
    const draftPath = join(dir, "draft.json");
    const reviewPath = join(dir, "review.json");
    const outputPath = join(dir, "proposed-registry.json");
    writeFileSync(baseRegistryPath, "[]", "utf8");
    writeFileSync(draftPath, JSON.stringify([
      draftEntry(8453, "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", "USDC"),
    ]), "utf8");
    writeFileSync(reviewPath, JSON.stringify({
      ok: true,
      eligibleForHumanReview: [
        {
          chainId: 8453,
          token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          symbol: "USDC",
          riskLevel: "unknown",
          executableByDefault: false,
          eligibleForHumanSafeReview: true,
        },
      ],
      blocked: [],
    }), "utf8");

    const output = runTokenCurationRegistryPatchCli({
      argv: [
        "node",
        "src/createTokenCurationRegistryPatch.ts",
        "--preflight",
        "--base-registry",
        baseRegistryPath,
        "--draft",
        draftPath,
        "--review",
        reviewPath,
      ],
      env: {},
    });

    expect(JSON.parse(output)).toEqual({
      ok: true,
      result: {
        preflight: true,
        baseEntryCount: 0,
        eligibleReviewEntryCount: 1,
        existingEligibleEntryCount: 0,
        newEligibleEntryCount: 1,
        outputConfigured: false,
        missingRequiredArgs: ["--output", "--reviewer", "--reviewed-at", "--risk-reason", "--evidence", "--rollback-trigger"],
        wouldWriteOutput: false,
        requiresDetachedSignature: true,
        requiresFreshPreview: true,
        nextAction: "provide_registry_patch_output_and_governance_metadata",
      },
    });
    expect(output).not.toContain("0x833589fcd6edb6e08f4c7c32d4f71b54bda02913");
    expect(output).not.toContain(baseRegistryPath);
    expect(output).not.toContain(reviewPath);
    expect(existsSync(outputPath)).toBe(false);
  });

  it("writes a governed proposed registry without signing or leaking token addresses in stdout", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-token-curation-registry-patch-"));
    const baseRegistryPath = join(dir, "base-registry.json");
    const draftPath = join(dir, "draft.json");
    const reviewPath = join(dir, "review.json");
    const outputPath = join(dir, "proposed-registry.json");
    writeFileSync(baseRegistryPath, "[]", "utf8");
    writeFileSync(draftPath, JSON.stringify([
      draftEntry(8453, "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", "USDC"),
      draftEntry(59144, "0x176211869ca2b568f2a7d4ee941e073a821ee1ff", "USDC"),
    ]), "utf8");
    writeFileSync(reviewPath, JSON.stringify({
      ok: true,
      generatedAtUnixSeconds: 1_000,
      policy: { minLiquidityUsd: "1000", maxTaxBps: 100 },
      eligibleForHumanReview: [
        {
          chainId: 8453,
          token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          symbol: "USDC",
          riskLevel: "unknown",
          executableByDefault: false,
          eligibleForHumanSafeReview: true,
        },
      ],
      blocked: [
        {
          chainId: 59144,
          token: "0x176211869ca2b568f2a7d4ee941e073a821ee1ff",
          symbol: "USDC",
          riskLevel: "unknown",
          executableByDefault: false,
          codes: ["low_liquidity"],
        },
      ],
    }), "utf8");

    const output = runTokenCurationRegistryPatchCli({
      argv: [
        "node",
        "src/createTokenCurationRegistryPatch.ts",
        "--base-registry",
        baseRegistryPath,
        "--draft",
        draftPath,
        "--review",
        reviewPath,
        "--output",
        outputPath,
        "--reviewer",
        "human-security-review",
        "--reviewed-at",
        "2026-06-23",
        "--risk-reason",
        "Human-reviewed canonical token",
        "--evidence",
        "issuer metadata verified",
        "--evidence",
        "simulator sell path passed",
        "--rollback-trigger",
        "Remove if safety, liquidity, issuer, or Agent Wallet quote evidence changes",
      ],
      env: {},
    });
    const proposed = parseTokenRegistry(JSON.parse(readFileSync(outputPath, "utf8")));

    expect(JSON.parse(output)).toEqual({
      ok: true,
      result: {
        baseEntryCount: 0,
        eligibleReviewEntryCount: 1,
        addedEntryCount: 1,
        outputEntryCount: 1,
        outputWritten: true,
        requiresDetachedSignature: true,
        requiresFreshPreview: true,
      },
    });
    expect(output).not.toContain("0x833589fcd6edb6e08f4c7c32d4f71b54bda02913");
    expect(output).not.toContain(outputPath);
    expect(proposed).toEqual([
      expect.objectContaining({
        chainId: 8453,
        token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        symbol: "USDC",
        decimals: 6,
        riskLevel: "safe",
        riskReasons: ["Human-reviewed canonical token"],
        executableByDefault: true,
        governance: {
          reviewedAt: "2026-06-23",
          reviewer: "human-security-review",
          evidence: [
            "issuer metadata verified",
            "simulator sell path passed",
          ],
          rollbackTrigger: "Remove if safety, liquidity, issuer, or Agent Wallet quote evidence changes",
        },
      }),
    ]);
    expect(tokenRegistryCurationFindings(proposed)).toEqual([]);
  });

  it("requires explicit governance metadata before writing a proposed executable registry", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-token-curation-registry-patch-missing-governance-"));
    const baseRegistryPath = join(dir, "base-registry.json");
    const draftPath = join(dir, "draft.json");
    const reviewPath = join(dir, "review.json");
    writeFileSync(baseRegistryPath, "[]", "utf8");
    writeFileSync(draftPath, JSON.stringify([
      draftEntry(8453, "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", "USDC"),
    ]), "utf8");
    writeFileSync(reviewPath, JSON.stringify({
      ok: true,
      eligibleForHumanReview: [
        {
          chainId: 8453,
          token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          symbol: "USDC",
          riskLevel: "unknown",
          executableByDefault: false,
          eligibleForHumanSafeReview: true,
        },
      ],
      blocked: [],
    }), "utf8");

    expect(() =>
      runTokenCurationRegistryPatchCli({
        argv: [
          "node",
          "src/createTokenCurationRegistryPatch.ts",
          "--base-registry",
          baseRegistryPath,
          "--draft",
          draftPath,
          "--review",
          reviewPath,
          "--output",
          join(dir, "proposed-registry.json"),
        ],
        env: {},
      }),
    ).toThrow(/requires --reviewer/);
  });

  it("can review local provider evidence before writing a governed proposed registry", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-token-curation-registry-patch-provider-"));
    const baseRegistryPath = join(dir, "base-registry.json");
    const draftPath = join(dir, "draft.json");
    const providerEvidencePath = join(dir, "provider-evidence.json");
    const positiveEvidencePath = join(dir, "positive-evidence.json");
    const evidencePath = join(dir, "evidence.json");
    const reviewPath = join(dir, "review.json");
    const outputPath = join(dir, "proposed-registry.json");
    writeFileSync(baseRegistryPath, "[]", "utf8");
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

    const output = runTokenCurationRegistryPatchCli({
      argv: [
        "node",
        "src/createTokenCurationRegistryPatch.ts",
        "--base-registry",
        baseRegistryPath,
        "--draft",
        draftPath,
        "--provider-evidence",
        providerEvidencePath,
        "--positive-evidence-output",
        positiveEvidencePath,
        "--evidence-output",
        evidencePath,
        "--review-output",
        reviewPath,
        "--output",
        outputPath,
        "--reviewer",
        "human-security-review",
        "--reviewed-at",
        "2026-06-24",
        "--risk-reason",
        "Human-reviewed provider evidence passed curation policy",
        "--evidence",
        "provider metadata, liquidity, sellability, and token-risk checks passed",
        "--rollback-trigger",
        "Remove if provider evidence, liquidity, safety, or Agent Wallet quote evidence changes",
      ],
      env: {},
    });
    const proposed = parseTokenRegistry(JSON.parse(readFileSync(outputPath, "utf8")));
    const review = JSON.parse(readFileSync(reviewPath, "utf8"));

    expect(JSON.parse(output)).toEqual({
      ok: true,
      result: {
        baseEntryCount: 0,
        positiveEvidenceEntryCount: 1,
        positiveEvidenceAppliedCount: 1,
        eligibleForHumanReviewCount: 1,
        blockedCount: 0,
        eligibleReviewEntryCount: 1,
        addedEntryCount: 1,
        outputEntryCount: 1,
        positiveEvidenceWritten: true,
        evidenceWritten: true,
        reviewWritten: true,
        outputWritten: true,
        requiresDetachedSignature: true,
        requiresFreshPreview: true,
      },
    });
    expect(output).not.toContain("0x833589fcd6edb6e08f4c7c32d4f71b54bda02913");
    expect(output).not.toContain(providerEvidencePath);
    expect(output).not.toContain(outputPath);
    expect(review.eligibleForHumanReview).toHaveLength(1);
    expect(proposed).toEqual([
      expect.objectContaining({
        chainId: 8453,
        token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        symbol: "USDC",
        riskLevel: "safe",
        executableByDefault: true,
      }),
    ]);
    expect(tokenRegistryCurationFindings(proposed)).toEqual([]);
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
