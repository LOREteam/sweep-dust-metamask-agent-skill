import { describe, expect, it } from "vitest";

import {
  agentWalletQuoteStrategyArgument,
  isAgentWalletQuoteStrategy,
  parseAgentWalletQuoteStrategy,
} from "../src/agentWallet/quoteStrategy.js";

describe("Agent Wallet quote strategy", () => {
  it("parses provider default and ordered Agent Wallet criteria", () => {
    expect(parseAgentWalletQuoteStrategy("provider-default")).toEqual([]);
    expect(parseAgentWalletQuoteStrategy("output,cost,speed,impact")).toEqual([
      "output",
      "cost",
      "speed",
      "impact",
    ]);
    expect(agentWalletQuoteStrategyArgument(["cost", "speed"])).toBe("cost,speed");
  });

  it.each([
    "",
    "cost,cost",
    "cost,unknown",
    "cost,speed,impact,output,cost",
  ])("rejects an invalid or ambiguous strategy: %s", (value) => {
    expect(() => parseAgentWalletQuoteStrategy(value)).toThrow("Invalid Agent Wallet quote strategy");
  });

  it("validates persisted strategy arrays fail-closed", () => {
    expect(isAgentWalletQuoteStrategy(["cost", "speed"])).toBe(true);
    expect(isAgentWalletQuoteStrategy(["speed", "speed"])).toBe(false);
    expect(isAgentWalletQuoteStrategy(["cost", "unknown"])).toBe(false);
  });
});
