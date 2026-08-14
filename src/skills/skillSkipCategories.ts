import { skippedDiagnosticCode } from "../domain/skippedDiagnostics.js";
import type { SkipReason } from "../domain/types.js";

export const skillSkipCategories = [
  "danger",
  "noBalance",
  "noGas",
  "providerUnavailable",
  "noRoute",
  "noLiquidity",
  "unsupportedToken",
  "malformedQuote",
  "feeCap",
  "notProfitable",
  "policy",
  "execution",
  "other",
] as const;

export type SkillSkipCategory = typeof skillSkipCategories[number];
export type SkillSkipCategoryCounts = Partial<Record<SkillSkipCategory, number>>;

type SkillSkipCategoryInput = Pick<
  SkipReason,
  "admission" | "code" | "diagnosticCode" | "reason"
>;

const skillSkipCategorySet = new Set<string>(skillSkipCategories);

export function skillSkipCategoryCounts(skipped: SkillSkipCategoryInput[]): SkillSkipCategoryCounts {
  const counts = new Map<SkillSkipCategory, number>();
  for (const item of skipped) {
    const category = skillSkipCategory(item);
    counts.set(category, (counts.get(category) ?? 0) + 1);
  }
  return Object.fromEntries(
    skillSkipCategories
      .filter((category) => (counts.get(category) ?? 0) > 0)
      .map((category) => [category, counts.get(category) ?? 0]),
  );
}

export function parseSkillSkipCategoryCounts(value: unknown): SkillSkipCategoryCounts | undefined {
  if (!isPlainObject(value)) {
    return undefined;
  }
  const entries = Object.entries(value);
  if (
    entries.length === 0 ||
    entries.length > skillSkipCategories.length ||
    entries.some(([category, count]) =>
      !skillSkipCategorySet.has(category) ||
      typeof count !== "number" ||
      !Number.isSafeInteger(count) ||
      count <= 0
    )
  ) {
    return undefined;
  }
  const parsed: SkillSkipCategoryCounts = {};
  for (const category of skillSkipCategories) {
    const count = value[category];
    if (typeof count === "number") {
      parsed[category] = count;
    }
  }
  return parsed;
}

function skillSkipCategory(item: SkillSkipCategoryInput): SkillSkipCategory {
  const diagnostic = skippedDiagnosticCode(item);
  const suppliedDiagnostic = item.diagnosticCode ?? diagnostic;

  if (
    diagnostic === "no_quote_agent_wallet_security_warning" ||
    (diagnostic === "risk_not_executable" && item.admission !== "TECHNICALLY_UNAVAILABLE")
  ) {
    return "danger";
  }
  if (
    diagnostic === "balance_raw_unavailable" ||
    diagnostic === "balance_zero_raw" ||
    diagnostic === "policy_zero_balance"
  ) {
    return "noBalance";
  }
  if (
    diagnostic === "policy_fee_cap" ||
    diagnostic === "policy_native_gas_top_up_fee_cap"
  ) {
    return "feeCap";
  }
  if (
    diagnostic === "no_quote_insufficient_native_gas" ||
    diagnostic === "policy_native_reserve_protected" ||
    diagnostic.startsWith("policy_native_gas_top_up")
  ) {
    return "noGas";
  }
  if (
    suppliedDiagnostic === "liquidity_evidence_unavailable" ||
    diagnostic === "no_quote_liquidity_unavailable"
  ) {
    return "noLiquidity";
  }
  if (diagnostic === "no_quote_route_unsupported") {
    return "noRoute";
  }
  if (
    diagnostic === "no_quote_agent_wallet_cannot_sell" ||
    diagnostic === "no_quote_agent_wallet_identity_unverified" ||
    diagnostic === "no_quote_agent_wallet_token_validation_failed" ||
    diagnostic === "unsupported_destination_native" ||
    diagnostic === "unsupported"
  ) {
    return "unsupportedToken";
  }
  if (
    diagnostic === "no_quote_agent_wallet_validation_failed" ||
    diagnostic.endsWith("_validation_failed") ||
    diagnostic === "no_quote_agent_wallet_quote_handle_missing"
  ) {
    return "malformedQuote";
  }
  if (
    diagnostic === "no_quote_unavailable" ||
    diagnostic === "quote_not_requested" ||
    diagnostic === "no_quote_agent_wallet_unavailable" ||
    diagnostic === "no_quote_agent_wallet_timeout" ||
    diagnostic === "no_quote_agent_wallet_rate_limited" ||
    diagnostic === "no_quote_agent_wallet_quote_expired" ||
    diagnostic === "no_quote_agent_wallet_command_exception" ||
    diagnostic === "no_quote_agent_wallet_command_failed" ||
    diagnostic === "no_quote_agent_wallet_failed"
  ) {
    return "providerUnavailable";
  }
  if (diagnostic === "not_profitable") {
    return "notProfitable";
  }
  if (diagnostic.startsWith("policy")) {
    return "policy";
  }
  if (diagnostic === "execution") {
    return "execution";
  }
  if (diagnostic === "risk_not_executable" && item.admission === "TECHNICALLY_UNAVAILABLE") {
    return "providerUnavailable";
  }
  return "other";
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
