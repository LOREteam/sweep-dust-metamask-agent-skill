import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { runTokenCurationPositiveEvidenceCli } from "../src/cli/tokenCurationPositiveEvidence.js";

describe("runTokenCurationPositiveEvidenceCli", () => {
  it("writes normalized positive evidence from local provider exports without leaking addresses in stdout", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-token-curation-positive-evidence-"));
    const draftPath = join(dir, "draft.json");
    const providerEvidencePath = join(dir, "provider-evidence.json");
    const outputPath = join(dir, "positive-evidence.json");
    writeFileSync(draftPath, JSON.stringify([
      draftEntry(8453, "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", "USDC"),
      draftEntry(59144, "0x176211869ca2b568f2a7d4ee941e073a821ee1ff", "USDC"),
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
        {
          chainId: 59144,
          token: "0x176211869ca2b568f2a7d4ee941e073a821ee1ff",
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
        {
          chainId: 59144,
          token: "0x176211869ca2b568f2a7d4ee941e073a821ee1ff",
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
        {
          chainId: 59144,
          token: "0x176211869ca2b568f2a7d4ee941e073a821ee1ff",
          sellable: false,
          buyTaxBps: 0,
          sellTaxBps: 0,
        },
      ],
      security: [
        safeSecurityEntry(8453, "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913"),
        {
          ...safeSecurityEntry(59144, "0x176211869ca2b568f2a7d4ee941e073a821ee1ff"),
          proxy: true,
        },
      ],
    }), "utf8");

    const output = runTokenCurationPositiveEvidenceCli({
      argv: [
        "node",
        "src/createTokenCurationPositiveEvidence.ts",
        "--draft",
        draftPath,
        "--provider-evidence",
        providerEvidencePath,
        "--output",
        outputPath,
      ],
      env: {},
    });
    const parsedOutput = JSON.parse(output);
    const positiveEvidence = JSON.parse(readFileSync(outputPath, "utf8"));

    expect(parsedOutput).toEqual({
      ok: true,
      result: {
        draftEntryCount: 2,
        positiveEvidenceEntryCount: 1,
        skippedCount: 1,
        skippedCodeCounts: {
          not_sellable: 1,
          security_risk: 1,
        },
        outputWritten: true,
      },
    });
    expect(output).not.toContain("0x833589fcd6edb6e08f4c7c32d4f71b54bda02913");
    expect(output).not.toContain(outputPath);
    expect(positiveEvidence).toEqual({
      generatedAtUnixSeconds: expect.any(Number),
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
      ],
    });
  });

  it("keeps tokens blocked when provider security coverage is incomplete", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-token-curation-incomplete-security-"));
    const draftPath = join(dir, "draft.json");
    const providerEvidencePath = join(dir, "provider-evidence.json");
    const outputPath = join(dir, "positive-evidence.json");
    const token = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
    writeFileSync(draftPath, JSON.stringify([draftEntry(8453, token, "USDC")]), "utf8");
    writeFileSync(providerEvidencePath, JSON.stringify({
      metadata: [{ chainId: 8453, token, symbol: "USDC", decimals: 6, verified: true }],
      liquidity: [{ chainId: 8453, token, liquidityUsd: "2500000" }],
      sellability: [{ chainId: 8453, token, sellable: true, buyTaxBps: 0, sellTaxBps: 0 }],
      security: [{
        ...safeSecurityEntry(8453, token),
        coverage: {
          ...completeSecurityCoverage(),
          sanctionsRisk: false,
        },
      }],
    }), "utf8");

    const output = JSON.parse(runTokenCurationPositiveEvidenceCli({
      argv: [
        "node",
        "src/createTokenCurationPositiveEvidence.ts",
        "--draft",
        draftPath,
        "--provider-evidence",
        providerEvidencePath,
        "--output",
        outputPath,
      ],
      env: {},
    }));
    const positiveEvidence = JSON.parse(readFileSync(outputPath, "utf8"));

    expect(output.result).toMatchObject({
      positiveEvidenceEntryCount: 0,
      skippedCount: 1,
      skippedCodeCounts: { incomplete_security_coverage: 1 },
    });
    expect(positiveEvidence.evidence).toEqual([]);
  });

  it("rejects duplicate identities in each provider evidence collection", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-token-curation-provider-duplicate-"));
    const draftPath = join(dir, "draft.json");
    const providerEvidencePath = join(dir, "provider-evidence.json");
    const token = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
    const metadata = { chainId: 8453, token, symbol: "USDC", decimals: 6, verified: true };
    writeFileSync(draftPath, JSON.stringify([draftEntry(8453, token, "USDC")]), "utf8");
    writeFileSync(providerEvidencePath, JSON.stringify({
      metadata: [metadata, metadata],
      liquidity: [{ chainId: 8453, token, liquidityUsd: "1000" }],
      sellability: [{ chainId: 8453, token, sellable: true, buyTaxBps: 0, sellTaxBps: 0 }],
      security: [safeSecurityEntry(8453, token)],
    }), "utf8");

    expect(() => runTokenCurationPositiveEvidenceCli({
      argv: [
        "node",
        "src/createTokenCurationPositiveEvidence.ts",
        "--draft",
        draftPath,
        "--provider-evidence",
        providerEvidencePath,
        "--output",
        join(dir, "positive-evidence.json"),
      ],
      env: {},
    })).toThrow("provider metadata evidence contains duplicate token entries");
  });

  it("rejects provider evidence that contains execution-shaped fields", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-token-curation-positive-evidence-unsafe-"));
    const draftPath = join(dir, "draft.json");
    const providerEvidencePath = join(dir, "provider-evidence.json");
    writeFileSync(draftPath, JSON.stringify([
      draftEntry(8453, "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", "USDC"),
    ]), "utf8");
    writeFileSync(providerEvidencePath, JSON.stringify({
      metadata: [
        {
          chainId: 8453,
          token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          symbol: "USDC",
          decimals: 6,
          verified: true,
          quoteId: "unsafe",
        },
      ],
    }), "utf8");

    expect(() =>
      runTokenCurationPositiveEvidenceCli({
        argv: [
          "node",
          "src/createTokenCurationPositiveEvidence.ts",
          "--draft",
          draftPath,
          "--provider-evidence",
          providerEvidencePath,
          "--output",
          join(dir, "positive-evidence.json"),
        ],
        env: {},
      }),
    ).toThrow(/execution-shaped fields/);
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
      reviewedAt: "2026-06-24",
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
