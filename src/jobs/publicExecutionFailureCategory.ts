import {
  isSweepJobSubmissionStateUnknownError,
  sweepJobSubmissionStateUnknown,
} from "./sweepJobStore.js";

export const publicExecutionFailureCategories = [
  sweepJobSubmissionStateUnknown,
  "quote_expired_requires_fresh_preview",
  "sweep_reasoning_gate_blocked",
  "agent_wallet_not_ready",
  "preview_binding_invalid",
  "execution_preflight_failed",
  "insufficient_native_gas",
  "agent_wallet_unavailable",
  "agent_wallet_quote_timeout",
  "agent_wallet_rate_limited",
  "agent_wallet_route_unsupported",
  "agent_wallet_liquidity_unavailable",
  "agent_wallet_quote_validation_failed",
  "agent_wallet_quote_output_validation_failed",
  "agent_wallet_quote_expired",
  "agent_wallet_quote_handle_missing",
  "agent_wallet_execute_handle_missing",
  "agent_wallet_cannot_sell",
  "agent_wallet_command_exception",
  "agent_wallet_quote_command_exception",
  "agent_wallet_quote_command_failed",
  "agent_wallet_quote_failed",
  "execution_failed",
] as const;

const publicExecutionFailureCategorySet = new Set<string>(publicExecutionFailureCategories);

export function publicExecutionFailureCategoryFromValue(category: unknown): string {
  return typeof category === "string" && publicExecutionFailureCategorySet.has(category)
    ? category
    : "execution_failed";
}

export function publicExecutionFailureCategoryFromErrors(errors: readonly string[]): string {
  if (errors.some(isSweepJobSubmissionStateUnknownError)) {
    return sweepJobSubmissionStateUnknown;
  }
  return publicExecutionFailureCategoryFromValue(errors[0]);
}
