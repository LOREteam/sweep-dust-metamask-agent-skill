import { describe, expect, it } from "vitest";

import { previewQuoteBudgetMsFromEnv } from "../src/config/previewQuoteBudget.js";

describe("previewQuoteBudgetMsFromEnv", () => {
  it("uses the bounded default for CLI and HTTP Preview paths", () => {
    expect(previewQuoteBudgetMsFromEnv({})).toBe(120_000);
  });

  it.each(["10000", "120000", "300000"])("accepts bounded budget %s", (value) => {
    expect(previewQuoteBudgetMsFromEnv({ SWEEP_DUST_PREVIEW_QUOTE_BUDGET_MS: value })).toBe(Number(value));
  });

  it.each(["0", "9999", "300001", "1.5", "invalid", "9007199254740992"])(
    "rejects unsafe budget %s",
    (value) => {
      expect(() => previewQuoteBudgetMsFromEnv({ SWEEP_DUST_PREVIEW_QUOTE_BUDGET_MS: value }))
        .toThrow(/between 10000 and 300000 milliseconds/);
    },
  );
});
