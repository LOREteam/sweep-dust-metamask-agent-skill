import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { runTokenCurationDraftCli } from "../src/cli/tokenCurationDraft.js";
import { parseTokenRegistry, tokenRegistryCurationFindings } from "../src/config/tokenRegistry.js";

describe("runTokenCurationDraftCli", () => {
  it("creates non-executable metadata-only registry draft entries without leaking token addresses in stdout", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-token-curation-draft-"));
    const inputPath = join(dir, "private-candidates.json");
    const outputPath = join(dir, "draft.json");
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

    const output = runTokenCurationDraftCli({
      argv: [
        "node",
        "src/draftTokenCuration.ts",
        "--input",
        inputPath,
        "--output",
        outputPath,
        "--reviewed-at",
        "2026-06-23",
      ],
      env: {},
    });
    const parsedOutput = JSON.parse(output);
    const draft = parseTokenRegistry(JSON.parse(readFileSync(outputPath, "utf8")));

    expect(parsedOutput).toEqual({
      ok: true,
      result: {
        inputCandidateCount: 2,
        draftEntryCount: 2,
        skippedExistingCount: 0,
        outputWritten: true,
      },
    });
    expect(output).not.toContain("0x833589fcd6edb6e08f4c7c32d4f71b54bda02913");
    expect(output).not.toContain(outputPath);
    expect(draft).toEqual([
      expect.objectContaining({
        chainId: 8453,
        token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        symbol: "USDC",
        decimals: 6,
        riskLevel: "unknown",
        executableByDefault: false,
        riskReasons: ["Private live-readonly curation candidate; not executable until safety review passes"],
        governance: expect.objectContaining({
          reviewedAt: "2026-06-23",
          reviewer: "local-curation-draft",
          evidence: expect.arrayContaining([
            "Private live-readonly curation candidate; metadata only",
            "sourceRegistryHash:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          ]),
        }),
      }),
      expect.objectContaining({
        chainId: 59144,
        token: "0x176211869ca2b568f2a7d4ee941e073a821ee1ff",
        symbol: "USDC",
        executableByDefault: false,
      }),
    ]);
    expect(tokenRegistryCurationFindings(draft)).toEqual([]);
  });

  it("rejects private candidate artifacts that contain execution-shaped fields", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-token-curation-draft-unsafe-"));
    const inputPath = join(dir, "private-candidates.json");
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
          data: "0xdeadbeef",
          discoveredInScenarioIds: ["live-readonly-all-supported-chains-scan"],
        },
      ],
    }), "utf8");

    expect(() =>
      runTokenCurationDraftCli({
        argv: ["node", "src/draftTokenCuration.ts", "--input", inputPath],
        env: {},
      }),
    ).toThrow(/execution-shaped fields/);
  });
});
