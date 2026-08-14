import { describe, expect, it } from "vitest";

import type { SweepPlan } from "../src/domain/types.js";
import { SweepDustError } from "../src/domain/errors.js";
import { PreviewTokenSelectionStore } from "../src/server/previewTokenSelection.js";

const token = "0x1789e0043623282d5dcc7f213d703c6d8bafbb04";

describe("PreviewTokenSelectionStore", () => {
  it("returns opaque selectable tokens and resolves them only within the reviewed scope", () => {
    const store = new PreviewTokenSelectionStore(4);
    const selection = store.create({
      plan: plan(),
      scopeKey: "same-preview-settings",
      expiresAt: 2_000,
    });

    expect(selection.tokens).toEqual([
      expect.objectContaining({
        chainId: 59144,
        tokenFingerprint: expect.stringMatching(/^[a-f0-9]{16}$/),
        symbol: "LINEA",
        valueUsd: "0.50",
        selected: true,
      }),
    ]);
    expect(JSON.stringify(selection)).not.toContain(token);

    expect(store.resolve({
      selectionContextId: selection.selectionContextId,
      selectedTokenIds: [selection.tokens[0]!.id],
      scopeKey: "same-preview-settings",
      now: 1_500,
    })).toEqual([{ chainId: 59144, token }]);

    expect(() => store.resolve({
      selectionContextId: selection.selectionContextId,
      selectedTokenIds: [selection.tokens[0]!.id],
      scopeKey: "changed-preview-settings",
      now: 1_500,
    })).toThrow(SweepDustError);
  });

  it("fails closed for expired or substituted selection ids", () => {
    const store = new PreviewTokenSelectionStore(4);
    const selection = store.create({
      plan: plan(),
      scopeKey: "same-preview-settings",
      expiresAt: 2_000,
    });

    expect(() => store.resolve({
      selectionContextId: selection.selectionContextId,
      selectedTokenIds: ["selection-token-substituted"],
      scopeKey: "same-preview-settings",
      now: 1_500,
    })).toThrow(SweepDustError);

    expect(() => store.resolve({
      selectionContextId: selection.selectionContextId,
      selectedTokenIds: [selection.tokens[0]!.id],
      scopeKey: "same-preview-settings",
      now: 2_000,
    })).toThrow(SweepDustError);
  });

  it("keeps 50+ same-symbol assets distinct by chain and opaque selection id", () => {
    const store = new PreviewTokenSelectionStore(4);
    const selection = store.create({
      plan: sameSymbolPlan(54),
      scopeKey: "same-preview-settings",
      expiresAt: 2_000,
    });

    expect(selection.tokens).toHaveLength(54);
    expect(new Set(selection.tokens.map((item) => item.id)).size).toBe(54);
    expect(new Set(selection.tokens.map((item) => `${item.chainId}:${item.tokenFingerprint}`)).size).toBe(54);
    expect(selection.tokens.every((item) => item.symbol === "USDC")).toBe(true);
    expect(JSON.stringify(selection)).not.toContain("0x");

    expect(store.resolve({
      selectionContextId: selection.selectionContextId,
      selectedTokenIds: [selection.tokens[0]!.id, selection.tokens.at(-1)!.id],
      scopeKey: "same-preview-settings",
      now: 1_500,
    })).toEqual([
      { chainId: 8453, token: "0x0000000000000000000000000000000000000001" },
      { chainId: 59144, token: "0x0000000000000000000000000000000000000036" },
    ]);
  });

  it("resolves a 50+ same-symbol selection after one asset is deselected", () => {
    const store = new PreviewTokenSelectionStore(4);
    const selection = store.create({
      plan: sameSymbolPlan(54),
      scopeKey: "same-preview-settings",
      expiresAt: 2_000,
    });
    const deselected = selection.tokens[27]!;
    const selectedTokenIds = selection.tokens
      .filter((item) => item.id !== deselected.id)
      .map((item) => item.id);

    const resolved = store.resolve({
      selectionContextId: selection.selectionContextId,
      selectedTokenIds,
      scopeKey: "same-preview-settings",
      now: 1_500,
    });

    expect(resolved).toHaveLength(53);
    expect(resolved).not.toContainEqual({
      chainId: deselected.chainId,
      token: "0x000000000000000000000000000000000000001c",
    });
    expect(new Set(resolved.map((item) => `${item.chainId}:${item.token}`)).size).toBe(53);
  });

  it("consumes a selection context after it is resolved once", () => {
    const store = new PreviewTokenSelectionStore(4);
    const selection = store.create({
      plan: plan(),
      scopeKey: "same-preview-settings",
      expiresAt: 2_000,
      invalidatesRetainedPreviewKey: "retained-preview-key",
    });

    expect(store.resolveWithMetadata({
      selectionContextId: selection.selectionContextId,
      selectedTokenIds: [selection.tokens[0]!.id],
      scopeKey: "same-preview-settings",
      now: 1_500,
    })).toEqual({
      filters: [{ chainId: 59144, token }],
      invalidatesRetainedPreviewKey: "retained-preview-key",
    });

    expect(() => store.resolve({
      selectionContextId: selection.selectionContextId,
      selectedTokenIds: [selection.tokens[0]!.id],
      scopeKey: "same-preview-settings",
      now: 1_501,
    })).toThrow(SweepDustError);
  });
});

function plan(): SweepPlan {
  return {
    steps: [{
      type: "swap",
      chainId: 59144,
      balance: {
        chainId: 59144,
        token,
        symbol: "LINEA",
        decimals: 18,
        balanceRaw: 1n,
        humanAmount: "1",
        usdValue: "0.50",
        isDust: true,
      },
    }],
  } as unknown as SweepPlan;
}

function sameSymbolPlan(count: number): SweepPlan {
  return {
    steps: Array.from({ length: count }, (_, index) => ({
      type: "swap",
      chainId: index % 2 === 0 ? 8453 : 59144,
      balance: {
        chainId: index % 2 === 0 ? 8453 : 59144,
        token: `0x${(index + 1).toString(16).padStart(40, "0")}`,
        symbol: "USDC",
        decimals: 6,
        balanceRaw: 1_000_000n,
        humanAmount: "1",
        usdValue: "1",
        isDust: true,
      },
    })),
  } as unknown as SweepPlan;
}
