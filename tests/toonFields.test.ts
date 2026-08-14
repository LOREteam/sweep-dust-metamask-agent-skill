import { describe, expect, it } from "vitest";

import {
  parseUniqueToonDataFields,
  parseUniqueToonFields,
  parseUniqueToonReadinessFields,
} from "../src/agentWallet/toonFields.js";

describe("parseUniqueToonFields", () => {
  it("parses unique top-level readiness fields", () => {
    expect(parseUniqueToonFields(
      "ok: true\nwalletMode: server-wallet\ntradingMode: guard\n",
      ["walletMode", "tradingMode"],
    )).toEqual({
      walletMode: "server-wallet",
      tradingMode: "guard",
    });
  });

  it("rejects nested or whitespace-shifted readiness fields", () => {
    expect(() => parseUniqueToonFields(
      "ok: true\ndata:\n  walletMode: server-wallet\n  tradingMode: guard\n",
      ["walletMode", "tradingMode"],
    )).toThrow("ambiguous or excessive readiness fields");
    expect(() => parseUniqueToonFields(
      "walletMode : server-wallet\ntradingMode: guard\n",
      ["walletMode", "tradingMode"],
    )).toThrow("ambiguous or excessive readiness fields");
  });

  it("rejects duplicate top-level readiness fields", () => {
    expect(() => parseUniqueToonFields(
      "walletMode: byok\nwalletMode: server-wallet\n",
      ["walletMode"],
    )).toThrow("ambiguous or excessive readiness fields");
  });

  it("parses unique readiness fields only from the exact data wrapper", () => {
    expect(parseUniqueToonDataFields(
      [
        "ok: true",
        "data:",
        "  authenticated: true",
        "  initialized: true",
        "  compatible: true",
        "  env:",
        "    found: true",
      ].join("\n"),
      ["authenticated", "initialized", "compatible"],
    )).toEqual({
      authenticated: "true",
      initialized: "true",
      compatible: "true",
    });
  });

  it("rejects readiness fields outside or below the exact data wrapper", () => {
    expect(() => parseUniqueToonDataFields(
      "authenticated: false\ndata:\n  authenticated: true\n",
      ["authenticated"],
    )).toThrow("ambiguous or excessive readiness fields");
    expect(() => parseUniqueToonDataFields(
      "data:\n    authenticated: true\n",
      ["authenticated"],
    )).toThrow("ambiguous or excessive readiness fields");
  });

  it("accepts either one legacy top-level shape or one exact data wrapper", () => {
    expect(parseUniqueToonReadinessFields(
      "authenticated: true\n",
      ["authenticated"],
    )).toEqual({ authenticated: "true" });
    expect(parseUniqueToonReadinessFields(
      "ok: true\ndata:\n  authenticated: true\n",
      ["authenticated"],
    )).toEqual({ authenticated: "true" });
    expect(() => parseUniqueToonReadinessFields(
      "authenticated: false\ndata:\n  authenticated: true\n",
      ["authenticated"],
    )).toThrow("ambiguous or excessive readiness fields");
  });
});
