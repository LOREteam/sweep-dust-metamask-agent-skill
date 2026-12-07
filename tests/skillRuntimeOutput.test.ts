import { describe, expect, it } from "vitest";
import {
  formatSkillRuntimePreviewOutput,
  formatSkillRuntimePreviewSummaryOutput,
} from "../src/skills/skillRuntimeOutput.js";

function completePreviewResult(): Record<string, unknown> {
  return {
    skill: {
      name: "sweep-dust",
      executionBoundary: "metamask-agent-wallet",
      executionMode: "quote-only",
    },
    summary: {
      sweepMode: "per-chain-native",
      sourceChainIds: [8453],
      sourceAddressFingerprint: "0xee61…8354",
      operationCount: 2,
      skippedCount: 0,
      skippedGroups: 0,
      expectedResult: "Review two same-symbol assets.",
      recommendedAction: "Review this Preview.",
      fees: {
        estimatedTotalUsd: "0.12",
        maxAllowedPerOperationUsd: "1",
        sweepDustServiceFeeUsd: "0",
      },
    },
    advanced: {
      redacted: true,
      assetPreview: {
        selectedAssetCount: 2,
        selectedAssetOmittedCount: 0,
        selectedAssets: [
          { sourceChainId: 8453, sellSymbol: "DUST", tokenFingerprint: "1111111111111111" },
          { sourceChainId: 8453, sellSymbol: "DUST", tokenFingerprint: "2222222222222222" },
        ],
      },
      quoteId: "quote-private",
      pollingId: "polling-private",
      proof: "proof-private",
      sessionToken: "session-private",
      tokenAddress: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      calldata: "0xdeadbeef",
    },
    consent: {
      action: "SWEEP_DUST",
      executionBoundary: "metamask-agent-wallet",
      sourceChainIds: [8453],
      maxTotalSweepUsd: "2",
      requiredConsent: "EXECUTE_REAL_SWAPS",
    },
    previewIntent: {
      token: "preview_private",
      expiresAtUnixSeconds: 1_300,
      binding: "local-encrypted-preview-session",
    },
    assets: {
      totalCount: 2,
      displayedCount: 2,
      hiddenCount: 0,
      truncated: false,
      defaultSelectedCount: 2,
      selectionField: "selectionId",
      groups: [{
        chainId: 8453,
        assets: [
          {
            selectionId: "asset_first",
            assetType: "erc20",
            symbol: "DUST",
            tokenFingerprint: "1111111111111111",
            selected: true,
            status: "executable",
          },
          {
            selectionId: "asset_second",
            assetType: "erc20",
            symbol: "DUST",
            tokenFingerprint: "2222222222222222",
            selected: true,
            status: "executable",
          },
        ],
      }],
    },
    runtime: {
      kind: "skill-bundled",
      transport: "direct",
      sessionStorage: "local-encrypted-short-lived",
    },
    hashes: { previewHash: "a".repeat(64) },
  };
}

describe("formatSkillRuntimePreviewOutput", () => {
  it("keeps the complete safe whole-batch review and distinguishes duplicate symbols", () => {
    const output = formatSkillRuntimePreviewOutput(completePreviewResult());

    expect(output).toMatchObject({
      mode: "preview",
      summary: {
        sourceChainIds: [8453],
        operationCount: 2,
      },
      consent: {
        action: "SWEEP_DUST",
        maxTotalSweepUsd: "2",
        requiredConsent: "EXECUTE_REAL_SWAPS",
      },
      previewIntent: {
        expiresAtUnixSeconds: 1_300,
        binding: "local-encrypted-preview-session",
      },
      assets: {
        totalCount: 2,
        displayedCount: 2,
        hiddenCount: 0,
        truncated: false,
      },
    });
    const rows = ((output["assets"] as { groups: Array<{ assets: Array<Record<string, unknown>> }> })
      .groups.flatMap((group) => group.assets));
    expect(rows.map((row) => row["symbol"])).toEqual(["DUST", "DUST"]);
    expect(new Set(rows.map((row) => row["tokenFingerprint"])).size).toBe(2);

    const serialized = JSON.stringify(output);
    expect(serialized).not.toContain("quote-private");
    expect(serialized).not.toContain("polling-private");
    expect(serialized).not.toContain("proof-private");
    expect(serialized).not.toContain("session-private");
    expect(serialized).not.toContain("0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    expect(serialized).not.toContain("0xdeadbeef");
    expect(serialized).not.toContain("preview_private");
    expect(serialized).not.toContain("previewHash");
  });

  it("refuses to emit a consent-capable Preview when the reviewed binding is omitted", () => {
    const missingConsent = completePreviewResult();
    delete missingConsent["consent"];
    expect(() => formatSkillRuntimePreviewOutput(missingConsent)).toThrow(/consent binding is missing/u);

    const missingReviewBinding = completePreviewResult();
    missingReviewBinding["previewIntent"] = { expiresAtUnixSeconds: 1_300 };
    expect(() => formatSkillRuntimePreviewOutput(missingReviewBinding)).toThrow(/review binding is missing/u);
  });

  it("refuses a truncated or mismatched asset review", () => {
    const truncated = completePreviewResult();
    truncated["assets"] = {
      ...(truncated["assets"] as Record<string, unknown>),
      displayedCount: 1,
      hiddenCount: 1,
      truncated: true,
    };
    expect(() => formatSkillRuntimePreviewOutput(truncated)).toThrow(/asset review is incomplete/u);
  });

  it("emits every safe asset row through the bounded 512-row review surface", () => {
    const result = completePreviewResult();
    const rows = Array.from({ length: 512 }, (_, index) => ({
      selectionId: `asset_${index}`,
      assetType: "erc20",
      symbol: "DUST",
      tokenFingerprint: index.toString(16).padStart(16, "0"),
      selected: true,
      status: "executable",
    }));
    result["assets"] = {
      totalCount: rows.length,
      displayedCount: rows.length,
      hiddenCount: 0,
      truncated: false,
      defaultSelectedCount: rows.length,
      selectionField: "selectionId",
      groups: [{ chainId: 8453, assets: rows }],
    };

    const output = formatSkillRuntimePreviewOutput(result);
    const outputRows = (output["assets"] as { groups: Array<{ assets: unknown[] }> })
      .groups.flatMap((group) => group.assets);
    expect(outputRows).toHaveLength(512);
    expect(outputRows.at(-1)).toEqual(expect.objectContaining({
      tokenFingerprint: "00000000000001ff",
    }));
  });

  it("preserves and redacts refinement and inventory fields through the Preview formatter", () => {
    const result = completePreviewResult();
    result["inventory"] = {
      executionAllowed: false,
      quoteMode: "not_requested",
      sourceAddress: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      nextAction: "Active wallet 0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    };
    result["refinement"] = {
      selectionMode: "include",
      changedAssetCount: 1,
      oldPreviewInvalidated: true,
      quoteId: "should-be-stripped",
    };

    const output = formatSkillRuntimePreviewOutput(result);
    expect(output["mode"]).toBe("preview");
    expect(output["inventory"]).toEqual({
      executionAllowed: false,
      quoteMode: "not_requested",
      nextAction: "Active wallet [redacted-address]",
    });
    expect(output["refinement"]).toEqual({
      selectionMode: "include",
      changedAssetCount: 1,
      oldPreviewInvalidated: true,
    });
  });
});

describe("formatSkillRuntimePreviewSummaryOutput", () => {
  it("marks compact output as ineligible for consent", () => {
    expect(formatSkillRuntimePreviewSummaryOutput(completePreviewResult())).toMatchObject({
      mode: "preview-summary",
      reviewComplete: false,
      consentEligible: false,
      sweepMode: "per-chain-native",
      executableOperations: 2,
      skippedItems: 0,
      nextAction: expect.stringContaining("ordinary Preview"),
      fees: {
        estimatedTotalUsd: "0.12",
        maxAllowedPerOperationUsd: "1",
        serviceFeeUsd: "0",
      },
    });
  });
});
