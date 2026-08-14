import { describe, expect, it } from "vitest";

import {
  classifyAgentWalletExecutionFailure,
  classifyAgentWalletQuoteFailure,
} from "../src/agentWallet/failureClassifier.js";

describe("Agent Wallet failure classifier", () => {
  it.each([
    ["QUOTE_EXPIRED", "agent_wallet_quote_expired"],
    ["STALE_QUOTE", "agent_wallet_quote_expired"],
    ["ZERO_OUTPUT", "agent_wallet_quote_output_validation_failed"],
    ["DESTINATION_AMOUNT_ZERO", "agent_wallet_quote_output_validation_failed"],
    ["CANNOT_SELL", "agent_wallet_cannot_sell"],
    ["TOKEN_NOT_SELLABLE", "agent_wallet_cannot_sell"],
    ["INSUFFICIENT_NATIVE_GAS", "insufficient_native_gas"],
  ] as const)("maps quote code %s to bounded reason %s", (code, expected) => {
    expect(classifyAgentWalletQuoteFailure({
      error: {
        code,
        message: "raw provider failure with quoteId quote-secret token 0x0000000000000000000000000000000000000001 calldata 0xabcdef",
      },
    })).toBe(expected);
  });

  it.each([
    ["QUOTE_HANDLE_EXPIRED", "agent_wallet_quote_expired"],
    ["MWP_CANCELLED", "agent_wallet_user_cancelled"],
    ["TOKEN_REFRESH_FAILED", "agent_wallet_backend_auth_refresh_failed"],
    ["INSUFFICIENT_FUNDS_FOR_GAS", "insufficient_native_gas"],
  ] as const)("maps execution code %s to bounded reason %s", (code, expected) => {
    expect(classifyAgentWalletExecutionFailure({
      nested: {
        code,
        details: "raw execution failure with pollingId poll-secret quoteId quote-secret tx 0xabcdef",
      },
    })).toBe(expected);
  });

  it("classifies quote expiry and cannot-sell text without exposing raw text", () => {
    expect(classifyAgentWalletQuoteFailure(
      "Quote expired for quoteId quote-secret calldata 0xabcdef",
    )).toBe("agent_wallet_quote_expired");
    expect(classifyAgentWalletQuoteFailure(
      "Cannot sell token 0x0000000000000000000000000000000000000001",
    )).toBe("agent_wallet_cannot_sell");
  });
});
