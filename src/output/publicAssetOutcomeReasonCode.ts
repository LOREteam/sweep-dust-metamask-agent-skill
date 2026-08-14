import { skippedDiagnosticCodes } from "../domain/skippedDiagnostics.js";

export const publicAssetOutcomeReasonCodes = [
  "submitted",
  "failed",
  "skipped",
  "agent_wallet_execution_failed",
  "awaiting_mfa",
  "pending",
  "broadcasted",
  "execution_quote_expired",
  "balance_or_value_changed",
  "raw_balance_changed",
  "balance_or_reserve_changed",
  "fee_cap_exceeded",
  "net_benefit_changed",
  "unsafe_token",
  "native_gas_top_up_not_ready",
  "destination_balance_precheck_unavailable",
  "destination_balance_verification_unavailable",
  "destination_funds_not_confirmed",
  "execution_boundary_changed",
  "settings_changed",
  "preview_hash_mismatch",
  "token_registry_hash_mismatch",
  ...skippedDiagnosticCodes,
] as const;

export type PublicAssetOutcomeReasonCode = typeof publicAssetOutcomeReasonCodes[number];

const publicAssetOutcomeReasonCodeSet = new Set<string>(publicAssetOutcomeReasonCodes);
const publicAssetOutcomeReasonCodeAliases = new Map<string, PublicAssetOutcomeReasonCode>([
  ["destination_balance_baseline_unavailable", "destination_balance_precheck_unavailable"],
  ["post_execution_destination_balance_unavailable", "destination_balance_verification_unavailable"],
  ["post_execution_destination_balance_not_increased", "destination_funds_not_confirmed"],
]);

export function publicAssetOutcomeReasonCodeFromValue(
  reasonCode: string | undefined,
  status: "submitted" | "failed" | "skipped" | "completed",
): PublicAssetOutcomeReasonCode | undefined {
  const publicReasonCode = reasonCode
    ? publicAssetOutcomeReasonCodeAliases.get(reasonCode) ?? reasonCode
    : undefined;
  if (publicReasonCode && publicAssetOutcomeReasonCodeSet.has(publicReasonCode)) {
    return publicReasonCode as PublicAssetOutcomeReasonCode;
  }
  if (!reasonCode) {
    return undefined;
  }
  if (status === "submitted" || status === "failed" || status === "skipped") {
    return status;
  }
  return undefined;
}
