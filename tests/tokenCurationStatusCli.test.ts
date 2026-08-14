import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { runTokenCurationStatusCli } from "../src/cli/tokenCurationStatus.js";
import { signTokenRegistryFile } from "../src/config/tokenRegistrySigner.js";

describe("runTokenCurationStatusCli", () => {
  it("reports aggregate curation artifact readiness without leaking addresses or paths", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-token-curation-status-"));
    const privateCandidatesPath = join(dir, "private-candidates.json");
    const draftPath = join(dir, "draft.json");
    const providerEvidencePath = join(dir, "provider-evidence.json");
    const positiveEvidencePath = join(dir, "positive-evidence.json");
    const evidencePath = join(dir, "evidence.json");
    const reviewPath = join(dir, "review.json");
    const proposedRegistryPath = join(dir, "proposed-registry.json");
    writeFileSync(privateCandidatesPath, JSON.stringify({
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
    writeFileSync(draftPath, JSON.stringify([
      registryEntry(false),
    ]), "utf8");
    writeFileSync(providerEvidencePath, JSON.stringify({
      metadata: [{ chainId: 8453, token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913" }],
      liquidity: [{ chainId: 8453, token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913" }],
      sellability: [{ chainId: 8453, token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913" }],
      security: [{ chainId: 8453, token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913" }],
    }), "utf8");
    writeFileSync(positiveEvidencePath, JSON.stringify({
      evidence: [{ chainId: 8453, token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913" }],
    }), "utf8");
    writeFileSync(evidencePath, JSON.stringify({
      evidence: [{ chainId: 8453, token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913" }],
    }), "utf8");
    writeFileSync(reviewPath, JSON.stringify({
      ok: true,
      eligibleForHumanReview: [{ chainId: 8453, token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913" }],
      blocked: [],
    }), "utf8");
    writeFileSync(proposedRegistryPath, JSON.stringify([
      registryEntry(true),
    ]), "utf8");

    const output = runTokenCurationStatusCli({
      argv: [
        "node",
        "src/statusTokenCuration.ts",
        "--private-candidates",
        privateCandidatesPath,
        "--draft",
        draftPath,
        "--provider-evidence",
        providerEvidencePath,
        "--positive-evidence",
        positiveEvidencePath,
        "--evidence",
        evidencePath,
        "--review",
        reviewPath,
        "--proposed-registry",
        proposedRegistryPath,
      ],
      env: {},
    });

    expect(JSON.parse(output)).toEqual({
      ok: true,
      result: {
        privateCandidates: { present: true, candidateCount: 1 },
        draft: { present: true, entryCount: 1, executableByDefaultCount: 0 },
        providerEvidence: { present: true, metadataCount: 1, liquidityCount: 1, sellabilityCount: 1, securityCount: 1 },
        positiveEvidence: { present: true, entryCount: 1 },
        evidence: { present: true, entryCount: 1 },
        review: { present: true, eligibleForHumanReviewCount: 1, blockedCount: 0 },
        proposedRegistry: { present: true, entryCount: 1, executableByDefaultCount: 1, governanceFindingCount: 0 },
        nextAction: "sign_and_verify_proposed_registry",
      },
    });
    expect(output).not.toContain("0x833589fcd6edb6e08f4c7c32d4f71b54bda02913");
    expect(output).not.toContain(privateCandidatesPath);
    expect(output).not.toContain(proposedRegistryPath);
  });

  it("reports verified signature status for a signed proposed registry without leaking key material", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-token-curation-status-signed-"));
    const proposedRegistryPath = join(dir, "proposed-registry.json");
    const signaturePath = join(dir, "proposed-registry.sig.json");
    const publicKeyPath = join(dir, "registry-public.pem");
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
    writeFileSync(publicKeyPath, publicKeyPem, "utf8");
    writeFileSync(proposedRegistryPath, JSON.stringify([
      registryEntry(true),
    ]), "utf8");
    signTokenRegistryFile({
      registryPath: proposedRegistryPath,
      signaturePath,
      privateKeyPem,
      signedAtUnixSeconds: 1_000,
    });

    const output = runTokenCurationStatusCli({
      argv: [
        "node",
        "src/statusTokenCuration.ts",
        "--proposed-registry",
        proposedRegistryPath,
        "--signature",
        signaturePath,
        "--public-key",
        publicKeyPath,
      ],
      env: {},
    });

    expect(JSON.parse(output).result.proposedRegistry).toEqual({
      present: true,
      entryCount: 1,
      executableByDefaultCount: 1,
      governanceFindingCount: 0,
      signatureVerified: true,
    });
    expect(JSON.parse(output).result.nextAction).toBe("run_fresh_live_readonly_with_signed_registry");
    expect(output).not.toContain(privateKeyPem);
    expect(output).not.toContain(publicKeyPem);
    expect(output).not.toContain(signaturePath);
    expect(output).not.toContain(proposedRegistryPath);
  });

  it("reports aggregate blocked review code counts without leaking blocked token details", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-token-curation-status-blocked-"));
    const reviewPath = join(dir, "review.json");
    writeFileSync(reviewPath, JSON.stringify({
      ok: true,
      eligibleForHumanReview: [],
      blocked: [
        {
          chainId: 8453,
          token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          symbol: "USDC",
          riskLevel: "unknown",
          executableByDefault: false,
          codes: ["metadata_unverified", "not_sellable", "low_liquidity"],
        },
        {
          chainId: 59144,
          token: "0x176211869ca2b568f2a7d4ee941e073a821ee1ff",
          symbol: "USDC",
          riskLevel: "unknown",
          executableByDefault: false,
          codes: ["metadata_unverified", "low_liquidity"],
        },
      ],
    }), "utf8");

    const output = runTokenCurationStatusCli({
      argv: ["node", "src/statusTokenCuration.ts", "--review", reviewPath],
      env: {},
    });

    expect(JSON.parse(output).result.review).toEqual({
      present: true,
      eligibleForHumanReviewCount: 0,
      blockedCount: 2,
      blockedCodeCounts: {
        low_liquidity: 2,
        metadata_unverified: 2,
        not_sellable: 1,
      },
    });
    expect(JSON.parse(output).result.nextAction).toBe("collect_or_fix_positive_evidence");
    expect(output).not.toContain("0x833589fcd6edb6e08f4c7c32d4f71b54bda02913");
    expect(output).not.toContain("0x176211869ca2b568f2a7d4ee941e073a821ee1ff");
    expect(output).not.toContain(reviewPath);
  });

  it("prefers explicit provider evidence collection when draft entries are blocked only by missing positive evidence", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-token-curation-status-evidence-gap-"));
    const draftPath = join(dir, "draft.json");
    const reviewPath = join(dir, "review.json");
    writeFileSync(draftPath, JSON.stringify([
      registryEntry(false),
    ]), "utf8");
    writeFileSync(reviewPath, JSON.stringify({
      ok: true,
      eligibleForHumanReview: [],
      blocked: [
        {
          chainId: 8453,
          token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          symbol: "USDC",
          riskLevel: "unknown",
          executableByDefault: false,
          codes: ["metadata_unverified", "not_sellable", "low_liquidity"],
        },
      ],
    }), "utf8");

    const output = runTokenCurationStatusCli({
      argv: ["node", "src/statusTokenCuration.ts", "--draft", draftPath, "--review", reviewPath],
      env: {},
    });

    expect(JSON.parse(output).result.nextAction).toBe("run_curation_provider_evidence_with_explicit_consent");
    expect(output).not.toContain("0x833589fcd6edb6e08f4c7c32d4f71b54bda02913");
    expect(output).not.toContain(draftPath);
    expect(output).not.toContain(reviewPath);
  });

  it("reports the live-readonly curation artifact as the next action when no artifacts are present", () => {
    const output = runTokenCurationStatusCli({
      argv: ["node", "src/statusTokenCuration.ts"],
      env: {},
    });

    expect(JSON.parse(output)).toEqual({
      ok: true,
      result: {
        privateCandidates: { present: false },
        draft: { present: false },
        providerEvidence: { present: false },
        positiveEvidence: { present: false },
        evidence: { present: false },
        review: { present: false },
        proposedRegistry: { present: false },
        nextAction: "run_live_readonly_with_private_curation_candidates_path",
      },
    });
  });
});

function registryEntry(executable: boolean): Record<string, unknown> {
  return {
    chainId: 8453,
    token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
    symbol: "USDC",
    decimals: 6,
    riskLevel: executable ? "safe" : "unknown",
    riskReasons: [executable ? "Human-reviewed token" : "Private live-readonly curation candidate"],
    executableByDefault: executable,
    governance: {
      reviewedAt: "2026-06-24",
      reviewer: executable ? "human-security-review" : "local-curation-draft",
      evidence: [executable ? "provider evidence passed" : "metadata candidate only"],
      rollbackTrigger: "Remove if evidence changes",
    },
  };
}
