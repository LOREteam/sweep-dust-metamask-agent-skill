import { describe, expect, it } from "vitest";

import {
  isSkippedDiagnosticCounts,
  skippedDiagnosticCounts,
} from "../src/cli/skippedDiagnostics.js";
import type { SkipReason } from "../src/domain/types.js";

describe("skipped diagnostics", () => {
  it("summarizes policy reasons into bounded operator diagnostics", () => {
    expect(skippedDiagnosticCounts([
      skip("policy", "Token balance is outside the signed sweep policy"),
      { ...skip("policy", "Token USD value is below minimum dust threshold"), diagnosticCode: "policy_dust_min" },
      { ...skip("policy", "Token USD value exceeds per-token dust cap"), diagnosticCode: "policy_dust_max" },
      { ...skip("policy", "Token balance is not classified as dust"), diagnosticCode: "policy_not_dust" },
      { ...skip("policy", "Token raw balance is zero"), diagnosticCode: "policy_zero_balance" },
      skip("unsupported", "Token raw balance is unavailable after read-only balance resolution"),
      skip("unsupported", "Token raw balance is zero after read-only balance resolution"),
      skip("policy", "Adding 1.2 USD would exceed total sweep USD cap 10"),
      skip("policy", "Adding 0.4 USD fees would exceed fee USD cap 1"),
      skip("policy", "Native gas top-up fees would exceed fee USD cap 1"),
      skip("policy", "Native gas on chain 59144 is below 0.25 USD and no safe top-up route is available"),
      skip("policy", "MetaMask quote is worse than best quote-only alternative by 400 bps"),
      {
        ...skip("policy", "Native gas top-up quote failed"),
        diagnosticCode: "policy_native_gas_top_up_quote_unavailable",
      },
      {
        ...skip("policy", "Native gas top-up route from chain 59144 would drain funding native gas below 0.50 USD after fees"),
        diagnosticCode: "policy_native_gas_top_up_funding_reserve",
      },
      {
        ...skip("policy", "Native balance is at or below the protected native gas reserve"),
        diagnosticCode: "policy_native_reserve_protected",
      },
      {
        ...skip("unsupported", "Destination-chain native balance is not swept"),
        diagnosticCode: "unsupported_destination_native",
      },
    ])).toEqual({
      balance_raw_unavailable: 1,
      balance_zero_raw: 1,
      policy_fee_cap: 2,
      policy_dust_max: 1,
      policy_dust_min: 1,
      policy_native_gas_top_up: 1,
      policy_native_gas_top_up_funding_reserve: 1,
      policy_native_gas_top_up_quote_unavailable: 1,
      policy_native_reserve_protected: 1,
      policy_not_dust: 1,
      policy_route_quality: 1,
      policy_scope: 1,
      policy_sweep_cap: 1,
      policy_zero_balance: 1,
      unsupported_destination_native: 1,
    });
  });

  it("maps quote and risk failures without exposing raw provider text", () => {
    expect(skippedDiagnosticCounts([
      skip("no_quote", "MetaMask quote timeout private key hunter2"),
      skip("no_quote", "insufficient_native_gas on target chain"),
      { ...skip("no_quote", "Agent Wallet route unsupported"), diagnosticCode: "no_quote_route_unsupported" },
      { ...skip("no_quote", "Agent Wallet liquidity unavailable"), diagnosticCode: "no_quote_liquidity_unavailable" },
      {
        ...skip("no_quote", "Agent Wallet did not verify exact token identity"),
        diagnosticCode: "no_quote_agent_wallet_identity_unverified",
      },
      { ...skip("no_quote", "Agent Wallet validation failed"), diagnosticCode: "no_quote_agent_wallet_validation_failed" },
      { ...skip("no_quote", "Agent Wallet amount validation failed"), diagnosticCode: "no_quote_agent_wallet_amount_validation_failed" },
      { ...skip("no_quote", "Agent Wallet source amount validation failed"), diagnosticCode: "no_quote_agent_wallet_source_amount_validation_failed" },
      { ...skip("no_quote", "Agent Wallet destination amount validation failed"), diagnosticCode: "no_quote_agent_wallet_destination_amount_validation_failed" },
      { ...skip("no_quote", "Agent Wallet token validation failed"), diagnosticCode: "no_quote_agent_wallet_token_validation_failed" },
      { ...skip("no_quote", "Agent Wallet option validation failed"), diagnosticCode: "no_quote_agent_wallet_option_validation_failed" },
      { ...skip("no_quote", "Agent Wallet route validation failed"), diagnosticCode: "no_quote_agent_wallet_route_validation_failed" },
      { ...skip("no_quote", "Agent Wallet fee validation failed"), diagnosticCode: "no_quote_agent_wallet_fee_validation_failed" },
      { ...skip("no_quote", "Agent Wallet fee USD validation failed"), diagnosticCode: "no_quote_agent_wallet_fee_usd_validation_failed" },
      { ...skip("no_quote", "Agent Wallet network fee validation failed"), diagnosticCode: "no_quote_agent_wallet_network_fee_validation_failed" },
      { ...skip("no_quote", "Agent Wallet network fee amount validation failed"), diagnosticCode: "no_quote_agent_wallet_network_fee_amount_validation_failed" },
      { ...skip("no_quote", "Agent Wallet network fee symbol validation failed"), diagnosticCode: "no_quote_agent_wallet_network_fee_symbol_validation_failed" },
      { ...skip("no_quote", "Agent Wallet network fee shape validation failed"), diagnosticCode: "no_quote_agent_wallet_network_fee_shape_validation_failed" },
      { ...skip("no_quote", "Agent Wallet gas breakdown validation failed"), diagnosticCode: "no_quote_agent_wallet_gas_breakdown_validation_failed" },
      { ...skip("no_quote", "Agent Wallet fee token validation failed"), diagnosticCode: "no_quote_agent_wallet_fee_token_validation_failed" },
      { ...skip("no_quote", "Agent Wallet slippage validation failed"), diagnosticCode: "no_quote_agent_wallet_slippage_validation_failed" },
      { ...skip("no_quote", "Agent Wallet output validation failed"), diagnosticCode: "no_quote_agent_wallet_output_validation_failed" },
      { ...skip("no_quote", "Agent Wallet quote expired"), diagnosticCode: "no_quote_agent_wallet_quote_expired" },
      { ...skip("no_quote", "Agent Wallet quote handle missing"), diagnosticCode: "no_quote_agent_wallet_quote_handle_missing" },
      { ...skip("no_quote", "Agent Wallet command exception"), diagnosticCode: "no_quote_agent_wallet_command_exception" },
      skip("risk", "malicious transfer raw feed details"),
    ])).toEqual({
      no_quote_insufficient_native_gas: 1,
      no_quote_liquidity_unavailable: 1,
      no_quote_agent_wallet_identity_unverified: 1,
      no_quote_agent_wallet_validation_failed: 1,
      no_quote_agent_wallet_amount_validation_failed: 1,
      no_quote_agent_wallet_source_amount_validation_failed: 1,
      no_quote_agent_wallet_destination_amount_validation_failed: 1,
      no_quote_agent_wallet_token_validation_failed: 1,
      no_quote_agent_wallet_option_validation_failed: 1,
      no_quote_agent_wallet_route_validation_failed: 1,
      no_quote_agent_wallet_fee_validation_failed: 1,
      no_quote_agent_wallet_fee_usd_validation_failed: 1,
      no_quote_agent_wallet_network_fee_validation_failed: 1,
      no_quote_agent_wallet_network_fee_amount_validation_failed: 1,
      no_quote_agent_wallet_network_fee_symbol_validation_failed: 1,
      no_quote_agent_wallet_network_fee_shape_validation_failed: 1,
      no_quote_agent_wallet_gas_breakdown_validation_failed: 1,
      no_quote_agent_wallet_fee_token_validation_failed: 1,
      no_quote_agent_wallet_slippage_validation_failed: 1,
      no_quote_agent_wallet_output_validation_failed: 1,
      no_quote_agent_wallet_quote_expired: 1,
      no_quote_agent_wallet_quote_handle_missing: 1,
      no_quote_agent_wallet_command_exception: 1,
      no_quote_route_unsupported: 1,
      no_quote_unavailable: 1,
      risk_not_executable: 1,
    });
  });

  it("prefers bounded machine diagnostic codes over human reason text", () => {
    expect(skippedDiagnosticCounts([
      {
        ...skip("policy", "Human text mentions fee cap and native gas but machine code says scope"),
        diagnosticCode: "policy_scope",
      },
      {
        ...skip("no_quote", "Human text mentions insufficient_native_gas but machine code says unavailable"),
        diagnosticCode: "no_quote_unavailable",
      },
    ])).toEqual({
      no_quote_unavailable: 1,
      policy_scope: 1,
    });
  });

  it("accepts only known diagnostic-count keys", () => {
    expect(isSkippedDiagnosticCounts({
      policy_fee_cap: 1,
      policy_native_reserve_protected: 1,
      balance_raw_unavailable: 1,
      balance_zero_raw: 1,
      policy_dust_max: 1,
      policy_dust_min: 1,
      policy_native_gas_top_up: 1,
      policy_native_gas_top_up_quote_unavailable: 1,
      policy_native_gas_top_up_funding_reserve: 1,
      policy_native_gas_top_up_sweep_cap: 1,
      policy_native_gas_top_up_fee_cap: 1,
      policy_native_gas_top_up_route_quality: 1,
      policy_native_gas_top_up_scope: 1,
      policy_not_dust: 1,
      policy_zero_balance: 1,
      no_quote_unavailable: 2,
      quote_not_requested: 1,
      no_quote_agent_wallet_unavailable: 1,
      no_quote_agent_wallet_timeout: 1,
      no_quote_agent_wallet_rate_limited: 1,
      no_quote_route_unsupported: 1,
      no_quote_liquidity_unavailable: 1,
      no_quote_agent_wallet_identity_unverified: 1,
      no_quote_agent_wallet_validation_failed: 1,
      no_quote_agent_wallet_amount_validation_failed: 1,
      no_quote_agent_wallet_source_amount_validation_failed: 1,
      no_quote_agent_wallet_destination_amount_validation_failed: 1,
      no_quote_agent_wallet_token_validation_failed: 1,
      no_quote_agent_wallet_option_validation_failed: 1,
      no_quote_agent_wallet_route_validation_failed: 1,
      no_quote_agent_wallet_fee_validation_failed: 1,
      no_quote_agent_wallet_fee_usd_validation_failed: 1,
      no_quote_agent_wallet_network_fee_validation_failed: 1,
      no_quote_agent_wallet_network_fee_amount_validation_failed: 1,
      no_quote_agent_wallet_network_fee_symbol_validation_failed: 1,
      no_quote_agent_wallet_network_fee_shape_validation_failed: 1,
      no_quote_agent_wallet_gas_breakdown_validation_failed: 1,
      no_quote_agent_wallet_fee_token_validation_failed: 1,
      no_quote_agent_wallet_slippage_validation_failed: 1,
      no_quote_agent_wallet_output_validation_failed: 1,
      no_quote_agent_wallet_quote_handle_missing: 1,
      no_quote_agent_wallet_command_exception: 1,
      no_quote_agent_wallet_failed: 1,
      risk_not_executable: 3,
      unsupported_destination_native: 1,
    })).toBe(true);

    expect(isSkippedDiagnosticCounts({
      "MetaMask quote timeout private key hunter2": 1,
    })).toBe(false);
  });
});

function skip(code: SkipReason["code"], reason: string): Pick<SkipReason, "code" | "reason"> {
  return { code, reason };
}
