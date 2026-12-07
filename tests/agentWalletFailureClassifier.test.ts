import { describe, expect, it } from "vitest";

import { SweepDustError } from "../src/domain/errors.js";
import {
  classifyAgentWalletQuoteFailure,
  classifyAgentWalletExecutionFailure,
  insufficientNativeGasCode,
  isInsufficientNativeGasFailure,
} from "../src/agentWallet/failureClassifier.js";

describe("Agent Wallet failure classifier", () => {
  it("detects insufficient native gas without exposing command diagnostics", () => {
    const error = new SweepDustError("MetaMask Agent Wallet command failed", "AGENT_WALLET_COMMAND_FAILED", {
      stderr: "error: insufficient funds for gas * price + value\nquoteId: quote-secret",
      stdout: "",
    });

    expect(isInsufficientNativeGasFailure(error)).toBe(true);
    expect(insufficientNativeGasCode).toBe("insufficient_native_gas");
  });

  it("does not classify unrelated failures as gas funding issues", () => {
    const error = new SweepDustError("MetaMask Agent Wallet command failed", "AGENT_WALLET_COMMAND_FAILED", {
      stderr: "Policy evaluation could not be completed. Retry the request.",
    });

    expect(isInsufficientNativeGasFailure(error)).toBe(false);
  });

  it.each([
    ["Guard Mode policy rejected route: recipient not allowlisted", "agent_wallet_policy_rejected"],
    ["Policy evaluation could not be completed. Retry the request.", "agent_wallet_policy_evaluation_failed"],
    ["Quote expired before execution", "agent_wallet_quote_expired"],
    ["MFA request rejected by user", "agent_wallet_mfa_rejected"],
    ["MFA timed out before approval", "agent_wallet_mfa_expired"],
    ["Command timed out after 60000ms", "agent_wallet_execution_timeout"],
    ["Guard Mode command timed out after 60000ms", "agent_wallet_mfa_expired"],
    ["MetaMask Agent Wallet execute output did not include pollingId", "agent_wallet_execute_handle_missing"],
    ["TOKEN_REFRESH_FAILED auth error", "agent_wallet_backend_auth_refresh_failed"],
    ["Error: spawn mm ENOENT", "agent_wallet_unavailable"],
    ["'mm' is not recognized as an internal or external command", "agent_wallet_unavailable"],
    ["No wallet found for ref: active", "agent_wallet_unavailable"],
    ["Wallet not found for current Agent Wallet selection", "agent_wallet_unavailable"],
    ["No route found for token pair", "agent_wallet_route_unsupported"],
    ["unexpected wallet failure with quoteId quote-secret", "agent_wallet_execution_failed"],
  ] as const)("classifies %s as %s without exposing raw diagnostics", (message, expected) => {
    const error = new SweepDustError("MetaMask Agent Wallet command failed", "AGENT_WALLET_COMMAND_FAILED", {
      stderr: message,
    });

    expect(classifyAgentWalletExecutionFailure(error)).toBe(expected);
  });

  it.each([
    ["insufficient funds for gas * price + value", "insufficient_native_gas"],
    ["TOKEN_REFRESH_FAILED auth error", "agent_wallet_unavailable"],
    ["Command timed out after 30000ms", "agent_wallet_quote_timeout"],
    ["HTTP 429 too many requests", "agent_wallet_rate_limited"],
    ["HTTP 400 bad request: validation failed", "agent_wallet_quote_validation_failed"],
    ["Quote expired before it could be executed", "agent_wallet_quote_expired"],
    ["Stale quote handle returned by provider", "agent_wallet_quote_expired"],
    ["Quote output amount is zero", "agent_wallet_quote_output_validation_failed"],
    ["No sell output returned by simulation", "agent_wallet_quote_output_validation_failed"],
    ["Unchanged sell output balance after route simulation", "agent_wallet_quote_output_validation_failed"],
    ["invalid amount for quote", "agent_wallet_quote_amount_validation_failed"],
    ["MetaMask Agent Wallet native network fee lacks bounded USD price evidence", "agent_wallet_quote_fee_usd_validation_failed"],
    ["MetaMask Agent Wallet quote output did not include quoteId", "agent_wallet_quote_handle_missing"],
    ["HTTP 500 internal server error", "agent_wallet_unavailable"],
    ["503 service unavailable from upstream", "agent_wallet_unavailable"],
    ["No wallet found for ref: $env:SWEEP_DUST_LIVE_EXECUTE_EXPECTED_WALLET", "agent_wallet_unavailable"],
    ["Error: spawn mm ENOENT", "agent_wallet_unavailable"],
    ["'mm' is not recognized as an internal or external command", "agent_wallet_unavailable"],
    ["connect ETIMEDOUT quote backend", "agent_wallet_quote_timeout"],
    ["required option '--amount' missing", "agent_wallet_quote_option_validation_failed"],
    ["unknown option '--foo'", "agent_wallet_quote_option_validation_failed"],
    ["No route found for token pair", "agent_wallet_route_unsupported"],
    ["Provider says cannot sell this token", "agent_wallet_cannot_sell"],
    ["Asset is not sellable through this route", "agent_wallet_cannot_sell"],
    ["Sell token unavailable for quote", "agent_wallet_cannot_sell"],
    ["code: NO_QUOTES\nmessage: No swap quotes returned for this request.", "agent_wallet_liquidity_unavailable"],
    ["Insufficient liquidity for quote", "agent_wallet_liquidity_unavailable"],
    ["Unhandled exception: TypeError in quote command", "agent_wallet_quote_command_exception"],
    ["unexpected quote failure with quoteId quote-secret", "agent_wallet_quote_command_failed"],
  ] as const)("classifies quote failure %s as %s", (message, expected) => {
    const error = new SweepDustError("MetaMask Agent Wallet command failed", "AGENT_WALLET_COMMAND_FAILED", {
      stderr: message,
    });

    expect(classifyAgentWalletQuoteFailure(error)).toBe(expected);
  });

  it.each([
    "srcAsset.assetId",
    "destAsset.assetId",
    "srcAsset.address",
    "destAsset.address",
    "srcAsset.chainId",
    "destAsset.chainId",
  ])("classifies all-quotes %s parse failures as identity-unverified", (field) => {
    const error = new SweepDustError(
      "MetaMask Agent Wallet all-quotes output is invalid",
      "AGENT_WALLET_PARSE_FAILED",
      { field },
    );

    expect(classifyAgentWalletQuoteFailure(error)).toBe("agent_wallet_quote_identity_unverified");
  });

  it.each([
    ["output", "agent_wallet_quote_output_validation_failed"],
    ["recommendedQuote", "agent_wallet_quote_output_validation_failed"],
    ["gas", "agent_wallet_quote_fee_validation_failed"],
    ["srcAssetAmount", "agent_wallet_quote_source_amount_validation_failed"],
    ["destinationAmount", "agent_wallet_quote_destination_amount_validation_failed"],
    ["minDestAssetAmount", "agent_wallet_quote_destination_amount_validation_failed"],
    ["srcAsset.decimals", "agent_wallet_quote_token_validation_failed"],
    ["destAsset.symbol", "agent_wallet_quote_token_validation_failed"],
    ["route", "agent_wallet_quote_route_validation_failed"],
    ["slippage", "agent_wallet_quote_slippage_validation_failed"],
    ["estimatedFeesUsd", "agent_wallet_quote_fee_usd_validation_failed"],
    ["feeData.metabridge.amountUsd", "agent_wallet_quote_fee_usd_validation_failed"],
    ["feeData.txFee", "agent_wallet_quote_fee_token_validation_failed"],
    ["feeData.txFee.amount", "agent_wallet_quote_fee_token_validation_failed"],
    ["networkFee", "agent_wallet_quote_network_fee_validation_failed"],
    ["networkFee.amount", "agent_wallet_quote_network_fee_amount_validation_failed"],
    ["networkFee.symbol", "agent_wallet_quote_network_fee_symbol_validation_failed"],
    ["networkFee.kind", "agent_wallet_quote_network_fee_shape_validation_failed"],
    ["gasIncludedBreakdown", "agent_wallet_quote_gas_breakdown_validation_failed"],
    ["allQuotes", "agent_wallet_quote_candidate_set_validation_failed"],
    ["quoteId", "agent_wallet_quote_handle_missing"],
    ["id", "agent_wallet_quote_handle_missing"],
    ["quote", "agent_wallet_quote_handle_missing"],
    ["selectedQuote", "agent_wallet_quote_handle_missing"],
    ["duplicateQuoteId", "agent_wallet_quote_handle_missing"],
  ] as const)("classifies all-quotes %s parse failures as %s", (field, expected) => {
    const error = new SweepDustError(
      "MetaMask Agent Wallet all-quotes output is invalid",
      "AGENT_WALLET_PARSE_FAILED",
      { field },
    );

    expect(classifyAgentWalletQuoteFailure(error)).toBe(expected);
  });

  it.each([
    "quoteGasEconomicsBinding",
    "quoteEconomicsBinding",
  ] as const)("classifies typed/raw quote binding drift in %s as output validation", (field) => {
    const error = new SweepDustError(
      "MetaMask Agent Wallet typed gas economics drifted from the selected quote",
      "AGENT_WALLET_PARSE_FAILED",
      { field },
    );

    expect(classifyAgentWalletQuoteFailure(error)).toBe("agent_wallet_quote_output_validation_failed");
  });

  it("classifies critical Agent Wallet quote security warnings separately", () => {
    const error = new SweepDustError(
      "MetaMask Agent Wallet quote returned a critical security warning",
      "AGENT_WALLET_PARSE_FAILED",
      { field: "securityWarning" },
    );

    expect(classifyAgentWalletQuoteFailure(error)).toBe("agent_wallet_quote_security_warning");
  });

  it.each([
    ["INSUFFICIENT_NATIVE_GAS", "insufficient_native_gas"],
    ["INSUFFICIENT_GAS", "insufficient_native_gas"],
    ["INSUFFICIENT_FUNDS_FOR_GAS", "insufficient_native_gas"],
    ["ZERO_OUTPUT", "agent_wallet_quote_output_validation_failed"],
    ["NO_OUTPUT", "agent_wallet_quote_output_validation_failed"],
    ["NO_OUTPUT_AMOUNT", "agent_wallet_quote_output_validation_failed"],
    ["ZERO_DESTINATION_AMOUNT", "agent_wallet_quote_output_validation_failed"],
    ["DESTINATION_AMOUNT_ZERO", "agent_wallet_quote_output_validation_failed"],
    ["OUTPUT_AMOUNT_ZERO", "agent_wallet_quote_output_validation_failed"],
    ["NO_QUOTES", "agent_wallet_liquidity_unavailable"],
    ["BRIDGE_API_ERROR", "agent_wallet_unavailable"],
    ["TOKEN_NOT_FOUND", "agent_wallet_route_unsupported"],
    ["CANNOT_SELL", "agent_wallet_cannot_sell"],
    ["TOKEN_NOT_SELLABLE", "agent_wallet_cannot_sell"],
    ["SELL_TOKEN_UNAVAILABLE", "agent_wallet_cannot_sell"],
    ["ASSET_NOT_SELLABLE", "agent_wallet_cannot_sell"],
    ["UNABLE_TO_SELL", "agent_wallet_cannot_sell"],
    ["INVALID_SWAP_PARAMS", "agent_wallet_quote_validation_failed"],
    ["NATIVE_ASSET_UNSUPPORTED", "agent_wallet_route_unsupported"],
    ["QUOTE_PERSIST_FAILED", "agent_wallet_quote_handle_missing"],
    ["QUOTE_NOT_FOUND", "agent_wallet_quote_expired"],
    ["QUOTE_EXPIRED", "agent_wallet_quote_expired"],
    ["EXPIRED_QUOTE", "agent_wallet_quote_expired"],
    ["QUOTE_HANDLE_EXPIRED", "agent_wallet_quote_expired"],
    ["QUOTE_STALE", "agent_wallet_quote_expired"],
    ["STALE_QUOTE", "agent_wallet_quote_expired"],
    ["EXECUTE_FAILED", "agent_wallet_quote_failed"],
    ["NO_TRADE_DATA", "agent_wallet_route_unsupported"],
    ["STATUS_UNAVAILABLE", "agent_wallet_quote_failed"],
    ["SWAP_ERROR", "agent_wallet_quote_failed"],
    ["AUTH_FAILED", "agent_wallet_unavailable"],
    ["WALLET_NOT_FOUND", "agent_wallet_unavailable"],
    ["NO_WALLET", "agent_wallet_unavailable"],
    ["PAIRING_EXPIRED", "agent_wallet_unavailable"],
    ["MWP_TIMEOUT", "agent_wallet_unavailable"],
    ["NETWORK_UNREACHABLE", "agent_wallet_unavailable"],
  ] as const)("prioritizes structured quote code %s as %s", (code, expected) => {
    const error = new SweepDustError("MetaMask Agent Wallet command failed", "AGENT_WALLET_COMMAND_FAILED", {
      stderr: `ok: false\nerror:\n  code: ${code}\n  message: misleading no route auth_error`,
    });

    expect(classifyAgentWalletQuoteFailure(error)).toBe(expected);
  });

  it.each([
    ["INSUFFICIENT_NATIVE_GAS", "insufficient_native_gas"],
    ["INSUFFICIENT_GAS", "insufficient_native_gas"],
    ["INSUFFICIENT_FUNDS_FOR_GAS", "insufficient_native_gas"],
    ["ABORTED", "agent_wallet_user_cancelled"],
    ["MWP_CANCELLED", "agent_wallet_user_cancelled"],
    ["TOKEN_REFRESH_FAILED", "agent_wallet_backend_auth_refresh_failed"],
    ["QUOTE_NOT_FOUND", "agent_wallet_quote_expired"],
    ["QUOTE_EXPIRED", "agent_wallet_quote_expired"],
    ["EXPIRED_QUOTE", "agent_wallet_quote_expired"],
    ["QUOTE_HANDLE_EXPIRED", "agent_wallet_quote_expired"],
    ["QUOTE_STALE", "agent_wallet_quote_expired"],
    ["STALE_QUOTE", "agent_wallet_quote_expired"],
    ["MISSING_QUOTE_ID", "agent_wallet_execute_handle_missing"],
    ["QUOTE_PERSIST_FAILED", "agent_wallet_execute_handle_missing"],
    ["NO_QUOTES", "agent_wallet_route_unsupported"],
    ["CANNOT_SELL", "agent_wallet_cannot_sell"],
    ["TOKEN_NOT_SELLABLE", "agent_wallet_cannot_sell"],
    ["SELL_TOKEN_UNAVAILABLE", "agent_wallet_cannot_sell"],
    ["ASSET_NOT_SELLABLE", "agent_wallet_cannot_sell"],
    ["UNABLE_TO_SELL", "agent_wallet_cannot_sell"],
    ["INVALID_SWAP_PARAMS", "agent_wallet_execution_failed"],
    ["EXECUTE_FAILED", "agent_wallet_execution_failed"],
    ["NO_TRADE_DATA", "agent_wallet_route_unsupported"],
    ["STATUS_UNAVAILABLE", "agent_wallet_unavailable"],
    ["SWAP_ERROR", "agent_wallet_execution_failed"],
    ["WALLET_NOT_FOUND", "agent_wallet_unavailable"],
    ["NO_WALLET", "agent_wallet_unavailable"],
    ["PAIRING_TIMEOUT", "agent_wallet_unavailable"],
    ["MWP_TIMEOUT", "agent_wallet_unavailable"],
  ] as const)("prioritizes structured execute code %s as %s", (code, expected) => {
    const error = new SweepDustError("MetaMask Agent Wallet command failed", "AGENT_WALLET_COMMAND_FAILED", {
      response: {
        ok: false,
        error: {
          code,
          message: "misleading policy quote expired",
        },
      },
    });

    expect(classifyAgentWalletExecutionFailure(error)).toBe(expected);
  });

  it("ignores unbounded or malformed code values and keeps the safe fallback", () => {
    const error = new SweepDustError("MetaMask Agent Wallet command failed", "AGENT_WALLET_COMMAND_FAILED", {
      stderr: `error:\n  code: ${"A".repeat(80)}\n  message: unexpected`,
    });

    expect(classifyAgentWalletQuoteFailure(error)).toBe("agent_wallet_quote_command_exception");
    expect(classifyAgentWalletExecutionFailure(error)).toBe("agent_wallet_execution_failed");
  });

  it("keeps structured quote codes authoritative over misleading gas text", () => {
    const error = new SweepDustError("MetaMask Agent Wallet command failed", "AGENT_WALLET_COMMAND_FAILED", {
      stderr: "code: AUTH_ERROR\nmessage: insufficient funds for gas",
    });

    expect(classifyAgentWalletQuoteFailure(error)).toBe("agent_wallet_unavailable");
  });

  it("keeps structured execute codes authoritative over misleading gas text", () => {
    const error = new SweepDustError("MetaMask Agent Wallet command failed", "AGENT_WALLET_COMMAND_FAILED", {
      response: {
        error: {
          code: "QUOTE_NOT_FOUND",
          message: "insufficient native gas",
        },
      },
    });

    expect(classifyAgentWalletExecutionFailure(error)).toBe("agent_wallet_quote_expired");
  });

  it("classifies MetaMask wallet selection failures as Agent Wallet unavailable", () => {
    const error = new SweepDustError("MetaMask Agent Wallet command failed", "AGENT_WALLET_COMMAND_FAILED", {
      response: {
        ok: false,
        error: {
          code: "WALLET_NOT_FOUND",
          message: "No wallet found for ref",
          hint: "Run `mm wallet:list` to see available wallets.",
        },
      },
    });

    expect(classifyAgentWalletQuoteFailure(error)).toBe("agent_wallet_unavailable");
    expect(classifyAgentWalletExecutionFailure(error)).toBe("agent_wallet_unavailable");
  });

  it("distinguishes BYOK execution timeouts from Guard Mode MFA timeouts", () => {
    const error = new SweepDustError("MetaMask Agent Wallet command failed", "AGENT_WALLET_COMMAND_FAILED", {
      stderr: "Command timed out after 60000ms",
    });

    expect(classifyAgentWalletExecutionFailure(error, {
      executionBoundary: "existing-wallet-local-bounded",
    })).toBe("agent_wallet_execution_timeout");
    expect(classifyAgentWalletExecutionFailure(error, {
      executionBoundary: "guard-mode",
    })).toBe("agent_wallet_mfa_expired");
  });
});
