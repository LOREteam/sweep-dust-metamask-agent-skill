import { describe, expect, it } from "vitest";

import {
  hasCompleteGoPlusTokenRisk,
  hasUnsafeGoPlusOwnerOrControlRisk,
  isDisabledGoPlusRiskFlag,
  isEnabledGoPlusRiskFlag,
  parseGoPlusTaxBps,
} from "../src/risk/goPlusTokenRisk.js";

const completeSafeGoPlusRisk = {
  is_honeypot: "0",
  cannot_sell_all: "0",
  is_blacklisted: "0",
  is_proxy: "0",
  is_mintable: "0",
  hidden_owner: "0",
  selfdestruct: "0",
  external_call: "0",
  owner_change_balance: "0",
  can_take_back_ownership: "0",
  slippage_modifiable: "0",
  personal_slippage_modifiable: "0",
  trading_cooldown: "0",
  is_open_source: "1",
  buy_tax: "0",
  sell_tax: "0.25",
};

describe("goPlusTokenRisk", () => {
  it("requires complete bounded GoPlus fields before adaptive admission can trust evidence", () => {
    expect(hasCompleteGoPlusTokenRisk(completeSafeGoPlusRisk)).toBe(true);
    expect(hasCompleteGoPlusTokenRisk({
      ...completeSafeGoPlusRisk,
      is_proxy: "unknown",
    })).toBe(false);
    expect(hasCompleteGoPlusTokenRisk({
      ...completeSafeGoPlusRisk,
      buy_tax: "",
    })).toBe(false);
    expect(hasCompleteGoPlusTokenRisk({
      ...completeSafeGoPlusRisk,
      sell_tax: "not-a-number",
    })).toBe(false);
    expect(hasCompleteGoPlusTokenRisk({
      ...completeSafeGoPlusRisk,
      is_blacklisted: ["0"],
    })).toBe(false);
    expect(hasCompleteGoPlusTokenRisk({
      ...completeSafeGoPlusRisk,
      is_honeypot: " ",
    })).toBe(false);
  });

  it("treats owner-control and closed-source GoPlus signals as unsafe control risk", () => {
    expect(hasUnsafeGoPlusOwnerOrControlRisk(completeSafeGoPlusRisk)).toBe(false);
    expect(hasUnsafeGoPlusOwnerOrControlRisk({
      ...completeSafeGoPlusRisk,
      hidden_owner: "yes",
    })).toBe(true);
    expect(hasUnsafeGoPlusOwnerOrControlRisk({
      ...completeSafeGoPlusRisk,
      is_open_source: "false",
    })).toBe(true);
  });

  it("parses only explicit GoPlus boolean flags and bounded tax values", () => {
    expect(isEnabledGoPlusRiskFlag("yes")).toBe(true);
    expect(isDisabledGoPlusRiskFlag("no")).toBe(true);
    expect(isEnabledGoPlusRiskFlag("maybe")).toBe(false);
    expect(isDisabledGoPlusRiskFlag("maybe")).toBe(false);

    expect(parseGoPlusTaxBps("0.0125")).toBe(125);
    expect(parseGoPlusTaxBps("1")).toBe(10_000);
    expect(parseGoPlusTaxBps("2.5")).toBe(250);
    expect(parseGoPlusTaxBps("250")).toBe(250);
    expect(parseGoPlusTaxBps("999999")).toBe(10_000);
    expect(parseGoPlusTaxBps("-1")).toBeUndefined();
    expect(parseGoPlusTaxBps("")).toBeUndefined();
  });
});
