import type { SkipReason } from "./types.js";

export const skippedDiagnosticCodes = [
  "risk_not_executable",
  "balance_raw_unavailable",
  "balance_zero_raw",
  "no_quote_insufficient_native_gas",
  "no_quote_unavailable",
  "preview_deadline",
  "quote_not_requested",
  "no_quote_agent_wallet_unavailable",
  "no_quote_agent_wallet_timeout",
  "no_quote_agent_wallet_rate_limited",
  "no_quote_agent_wallet_cannot_sell",
  "no_quote_route_unsupported",
  "no_quote_liquidity_unavailable",
  "no_quote_agent_wallet_identity_unverified",
  "no_quote_agent_wallet_validation_failed",
  "no_quote_agent_wallet_amount_validation_failed",
  "no_quote_agent_wallet_source_amount_validation_failed",
  "no_quote_agent_wallet_destination_amount_validation_failed",
  "no_quote_agent_wallet_token_validation_failed",
  "no_quote_agent_wallet_option_validation_failed",
  "no_quote_agent_wallet_route_validation_failed",
  "no_quote_agent_wallet_fee_validation_failed",
  "no_quote_agent_wallet_fee_usd_validation_failed",
  "no_quote_agent_wallet_network_fee_validation_failed",
  "no_quote_agent_wallet_network_fee_amount_validation_failed",
  "no_quote_agent_wallet_network_fee_symbol_validation_failed",
  "no_quote_agent_wallet_network_fee_shape_validation_failed",
  "no_quote_agent_wallet_gas_breakdown_validation_failed",
  "no_quote_agent_wallet_fee_token_validation_failed",
  "no_quote_agent_wallet_slippage_validation_failed",
  "no_quote_agent_wallet_candidate_set_validation_failed",
  "no_quote_agent_wallet_output_validation_failed",
  "no_quote_agent_wallet_security_warning",
  "no_quote_agent_wallet_quote_expired",
  "no_quote_agent_wallet_quote_handle_missing",
  "no_quote_agent_wallet_command_exception",
  "no_quote_agent_wallet_command_failed",
  "no_quote_agent_wallet_failed",
  "not_profitable",
  "policy_scope",
  "policy_dust_min",
  "policy_dust_max",
  "policy_not_dust",
  "policy_zero_balance",
  "policy_fee_cap",
  "policy_native_reserve_protected",
  "policy_native_gas_top_up",
  "policy_native_gas_top_up_scope",
  "policy_native_gas_top_up_quote_unavailable",
  "policy_native_gas_top_up_funding_reserve",
  "policy_native_gas_top_up_sweep_cap",
  "policy_native_gas_top_up_fee_cap",
  "policy_native_gas_top_up_route_quality",
  "policy_sweep_cap",
  "policy_route_quality",
  "policy_other",
  "execution",
  "unsupported_destination_native",
  "unsupported",
] as const;

export type SkippedDiagnosticCode = typeof skippedDiagnosticCodes[number];

export function skippedDiagnosticCounts(
  skipped: Array<Pick<SkipReason, "code" | "reason" | "diagnosticCode">>,
): Record<string, number> {
  const counts = new Map<string, number>();
  for (const item of skipped) {
    const diagnostic = skippedDiagnosticCode(item);
    counts.set(diagnostic, (counts.get(diagnostic) ?? 0) + 1);
  }
  return Object.fromEntries([...counts.entries()].sort(([left], [right]) => left.localeCompare(right)));
}

export function isSkippedDiagnosticCounts(value: unknown): value is Record<string, number> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const entries = Object.entries(value);
  return entries.length <= 48 && entries.every(([key, count]) =>
    isSkippedDiagnosticCode(key) &&
    typeof count === "number" &&
    Number.isSafeInteger(count) &&
    count >= 0
  );
}

export function skippedDiagnosticCode(item: Pick<SkipReason, "code" | "reason" | "diagnosticCode">): SkippedDiagnosticCode {
  if (item.diagnosticCode && isSkippedDiagnosticCode(item.diagnosticCode)) {
    return item.diagnosticCode;
  }

  const reason = item.reason.toLowerCase();
  switch (item.code) {
    case "risk":
      return "risk_not_executable";
    case "unsupported":
      if (reason.includes("raw balance is unavailable")) {
        return "balance_raw_unavailable";
      }
      if (reason.includes("raw balance is zero")) {
        return "balance_zero_raw";
      }
      return "unsupported";
    case "no_quote":
      if (
        reason.includes("critical security") ||
        reason.includes("security or simulation warning")
      ) {
        return "no_quote_agent_wallet_security_warning";
      }
      return reason.includes("insufficient_native_gas")
        ? "no_quote_insufficient_native_gas"
        : "no_quote_unavailable";
    case "not_profitable":
      return "not_profitable";
    case "policy":
      if (reason.includes("outside the signed sweep policy") || reason.includes("not allowed by policy")) {
        return "policy_scope";
      }
      if (reason.includes("fee") && (reason.includes("cap") || reason.includes("exceed"))) {
        return "policy_fee_cap";
      }
      if (reason.includes("total sweep") && (reason.includes("cap") || reason.includes("exceed"))) {
        return "policy_sweep_cap";
      }
      if (reason.includes("native gas") || reason.includes("top-up")) {
        return "policy_native_gas_top_up";
      }
      if (reason.includes("quote") || reason.includes("delta") || reason.includes("alternative")) {
        return "policy_route_quality";
      }
      return "policy_other";
    case "execution":
      return "execution";
  }
}

export function isSkippedDiagnosticCode(value: string): value is SkippedDiagnosticCode {
  return (skippedDiagnosticCodes as readonly string[]).includes(value);
}
