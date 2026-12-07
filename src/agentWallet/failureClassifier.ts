import { SweepDustError } from "../domain/errors.js";

export const insufficientNativeGasCode = "insufficient_native_gas";
export type AgentWalletQuoteFailureCode =
  | typeof insufficientNativeGasCode
  | "agent_wallet_unavailable"
  | "agent_wallet_quote_timeout"
  | "agent_wallet_rate_limited"
  | "agent_wallet_cannot_sell"
  | "agent_wallet_route_unsupported"
  | "agent_wallet_liquidity_unavailable"
  | "agent_wallet_quote_identity_unverified"
  | "agent_wallet_quote_validation_failed"
  | "agent_wallet_quote_amount_validation_failed"
  | "agent_wallet_quote_source_amount_validation_failed"
  | "agent_wallet_quote_destination_amount_validation_failed"
  | "agent_wallet_quote_token_validation_failed"
  | "agent_wallet_quote_option_validation_failed"
  | "agent_wallet_quote_route_validation_failed"
  | "agent_wallet_quote_fee_validation_failed"
  | "agent_wallet_quote_fee_usd_validation_failed"
  | "agent_wallet_quote_network_fee_validation_failed"
  | "agent_wallet_quote_network_fee_amount_validation_failed"
  | "agent_wallet_quote_network_fee_symbol_validation_failed"
  | "agent_wallet_quote_network_fee_shape_validation_failed"
  | "agent_wallet_quote_gas_breakdown_validation_failed"
  | "agent_wallet_quote_fee_token_validation_failed"
  | "agent_wallet_quote_slippage_validation_failed"
  | "agent_wallet_quote_candidate_set_validation_failed"
  | "agent_wallet_quote_output_validation_failed"
  | "agent_wallet_quote_security_warning"
  | "agent_wallet_quote_expired"
  | "agent_wallet_quote_handle_missing"
  | "agent_wallet_quote_command_exception"
  | "agent_wallet_quote_command_failed"
  | "agent_wallet_quote_failed";

export type AgentWalletExecutionFailureCode =
  | typeof insufficientNativeGasCode
  | "agent_wallet_policy_rejected"
  | "agent_wallet_policy_evaluation_failed"
  | "agent_wallet_quote_expired"
  | "agent_wallet_mfa_rejected"
  | "agent_wallet_mfa_expired"
  | "agent_wallet_mfa_not_emitted"
  | "agent_wallet_execution_timeout"
  | "agent_wallet_user_cancelled"
  | "agent_wallet_execute_handle_missing"
  | "agent_wallet_backend_auth_refresh_failed"
  | "agent_wallet_unavailable"
  | "agent_wallet_cannot_sell"
  | "agent_wallet_route_unsupported"
  | "agent_wallet_execution_failed";

export function classifyAgentWalletQuoteFailure(error: unknown): AgentWalletQuoteFailureCode {
  const text = collectFailureText(error).toLowerCase();
  const structuredCodeResult = classifyQuoteFailureCodes(collectFailureCodes(error));
  if (structuredCodeResult) {
    return structuredCodeResult;
  }
  if (isInsufficientNativeGasFailure(error)) {
    return insufficientNativeGasCode;
  }
  if (isAllQuotesIdentityFailure(error)) {
    return "agent_wallet_quote_identity_unverified";
  }
  const allQuotesValidation = classifyAllQuotesValidationFailure(error);
  if (allQuotesValidation) {
    return allQuotesValidation;
  }
  if (isAgentWalletQuoteSecurityWarning(error)) {
    return "agent_wallet_quote_security_warning";
  }
  if (!text) {
    return "agent_wallet_quote_failed";
  }
  if (
    text.includes("token_refresh_failed") ||
    text.includes("not authenticated") ||
    text.includes("unauthenticated") ||
    text.includes("auth_error") ||
    text.includes("fetch failed") ||
    text.includes("http 500") ||
    text.includes("http 502") ||
    text.includes("http 503") ||
    text.includes("http 504") ||
    text.includes("internal server error") ||
    text.includes("bad gateway") ||
    text.includes("service unavailable") ||
    text.includes("gateway timeout") ||
    text.includes("upstream") ||
    text.includes("agent wallet is unavailable") ||
    text.includes("wallet not found") ||
    text.includes("no wallet found") ||
    text.includes("enoent") ||
    text.includes("not recognized as an internal or external command")
  ) {
    return "agent_wallet_unavailable";
  }
  if (
    text.includes("command timed out") ||
    text.includes("timed out") ||
    text.includes("timeout") ||
    text.includes("deadline") ||
    text.includes("etimedout")
  ) {
    return "agent_wallet_quote_timeout";
  }
  if (text.includes("rate limit") || text.includes("too many requests") || text.includes("429")) {
    return "agent_wallet_rate_limited";
  }
  if (
    text.includes("quote expired") ||
    text.includes("expired quote") ||
    text.includes("quote stale") ||
    text.includes("stale quote")
  ) {
    return "agent_wallet_quote_expired";
  }
  if (
    text.includes("zero output") ||
    text.includes("zero destination") ||
    text.includes("no sell output") ||
    text.includes("no output amount") ||
    text.includes("unchanged sell output") ||
    text.includes("output amount is zero")
  ) {
    return "agent_wallet_quote_output_validation_failed";
  }
  if (
    text.includes("fee lacks bounded usd price evidence") ||
    text.includes("fee usd price evidence")
  ) {
    return "agent_wallet_quote_fee_usd_validation_failed";
  }
  if (
    text.includes("invalid amount") ||
    text.includes("minimum amount") ||
    text.includes("amount too small") ||
    text.includes("less than minimum")
  ) {
    return "agent_wallet_quote_amount_validation_failed";
  }
  if (
    text.includes("invalid asset") ||
    text.includes("invalid token")
  ) {
    return "agent_wallet_quote_token_validation_failed";
  }
  if (
    text.includes("required option") ||
    text.includes("missing required") ||
    text.includes("unknown option")
  ) {
    return "agent_wallet_quote_option_validation_failed";
  }
  if (
    text.includes("http 400") ||
    text.includes("http 422") ||
    text.includes("bad request") ||
    text.includes("validation") ||
    text.includes("invalid request")
  ) {
    return "agent_wallet_quote_validation_failed";
  }
  if (isCannotSellFailureText(text)) {
    return "agent_wallet_cannot_sell";
  }
  if (
    text.includes("unsupported") ||
    text.includes("not supported") ||
    text.includes("no route") ||
    text.includes("route not found") ||
    text.includes("pair not found") ||
    text.includes("token not found")
  ) {
    return "agent_wallet_route_unsupported";
  }
  if (
    text.includes("quote output did not include quoteid") ||
    text.includes("quote output did not include quote id") ||
    text.includes("missing quoteid") ||
    text.includes("missing quote id") ||
    text.includes("quote handle")
  ) {
    return "agent_wallet_quote_handle_missing";
  }
  if (
    text.includes("liquidity") ||
    text.includes("insufficient liquidity") ||
    text.includes("no_quotes") ||
    text.includes("no quotes") ||
    text.includes("no swap quote") ||
    text.includes("no quote") ||
    text.includes("cannot quote") ||
    text.includes("price impact")
  ) {
    return "agent_wallet_liquidity_unavailable";
  }
  if (
    text.includes("exception") ||
    text.includes("typeerror") ||
    text.includes("stack trace") ||
    text.includes("unhandled") ||
    text.includes("error:")
  ) {
    return "agent_wallet_quote_command_exception";
  }
  if (error instanceof SweepDustError && error.code === "AGENT_WALLET_COMMAND_FAILED") {
    return "agent_wallet_quote_command_failed";
  }
  return "agent_wallet_quote_failed";
}

function isAllQuotesIdentityFailure(error: unknown): boolean {
  if (!(error instanceof SweepDustError) || error.code !== "AGENT_WALLET_PARSE_FAILED") {
    return false;
  }
  if (error.message !== "MetaMask Agent Wallet all-quotes output is invalid") {
    return false;
  }
  const field = (error.details as { field?: unknown } | undefined)?.field;
  if (typeof field !== "string") {
    return false;
  }
  return [
    "srcAsset.assetId",
    "destAsset.assetId",
    "srcAsset.address",
    "destAsset.address",
    "srcAsset.chainId",
    "destAsset.chainId",
  ].includes(field);
}

function classifyAllQuotesValidationFailure(error: unknown): AgentWalletQuoteFailureCode | undefined {
  if (!(error instanceof SweepDustError) || error.code !== "AGENT_WALLET_PARSE_FAILED") {
    return undefined;
  }
  const field = (error.details as { field?: unknown } | undefined)?.field;
  if (field === "quoteGasEconomicsBinding" || field === "quoteEconomicsBinding") {
    return "agent_wallet_quote_output_validation_failed";
  }
  if (error.message !== "MetaMask Agent Wallet all-quotes output is invalid") {
    return undefined;
  }
  if (typeof field !== "string") {
    return "agent_wallet_quote_output_validation_failed";
  }
  if (field === "srcAssetAmount") {
    return "agent_wallet_quote_source_amount_validation_failed";
  }
  if (field === "destinationAmount" || field === "minDestAssetAmount") {
    return "agent_wallet_quote_destination_amount_validation_failed";
  }
  if (field.startsWith("srcAsset.") || field.startsWith("destAsset.")) {
    return "agent_wallet_quote_token_validation_failed";
  }
  if (field.endsWith(".asset")) {
    return "agent_wallet_quote_token_validation_failed";
  }
  if (field === "strategy") {
    return "agent_wallet_quote_option_validation_failed";
  }
  if (field === "route") {
    return "agent_wallet_quote_route_validation_failed";
  }
  if (field === "allQuotes") {
    return "agent_wallet_quote_candidate_set_validation_failed";
  }
  if (field === "quoteId" || field === "id" || field === "quote" || field === "selectedQuote" || field === "duplicateQuoteId") {
    return "agent_wallet_quote_handle_missing";
  }
  if (field === "slippage") {
    return "agent_wallet_quote_slippage_validation_failed";
  }
  if (
    field === "estimatedFeesUsd"
    || field.toLowerCase().includes("usd")
  ) {
    return "agent_wallet_quote_fee_usd_validation_failed";
  }
  if (field.startsWith("feeData.")) {
    return "agent_wallet_quote_fee_token_validation_failed";
  }
  if (field === "networkFee") {
    return "agent_wallet_quote_network_fee_validation_failed";
  }
  if (field === "networkFee.amount") {
    return "agent_wallet_quote_network_fee_amount_validation_failed";
  }
  if (field === "networkFee.symbol") {
    return "agent_wallet_quote_network_fee_symbol_validation_failed";
  }
  if (field.startsWith("networkFee.")) {
    return "agent_wallet_quote_network_fee_shape_validation_failed";
  }
  if (field === "gasIncludedBreakdown" || field.startsWith("gasIncludedBreakdown.")) {
    return "agent_wallet_quote_gas_breakdown_validation_failed";
  }
  if (field.endsWith(".amount")) {
    return "agent_wallet_quote_amount_validation_failed";
  }
  if (
    field === "gas"
  ) {
    return "agent_wallet_quote_fee_validation_failed";
  }
  return "agent_wallet_quote_output_validation_failed";
}

function isAgentWalletQuoteSecurityWarning(error: unknown): boolean {
  if (!(error instanceof SweepDustError) || error.code !== "AGENT_WALLET_PARSE_FAILED") {
    return false;
  }
  const field = (error.details as { field?: unknown } | undefined)?.field;
  return field === "securityWarning";
}

export function classifyAgentWalletExecutionFailure(
  error: unknown,
  options?: { executionBoundary?: "guard-mode" | "existing-wallet-local-bounded" },
): AgentWalletExecutionFailureCode {
  const text = collectFailureText(error).toLowerCase();
  const structuredCodeResult = classifyExecutionFailureCodes(collectFailureCodes(error));
  if (structuredCodeResult) {
    return structuredCodeResult;
  }
  if (isInsufficientNativeGasFailure(error)) {
    return insufficientNativeGasCode;
  }
  if (!text) {
    return "agent_wallet_execution_failed";
  }
  if (text.includes("token_refresh_failed")) {
    return "agent_wallet_backend_auth_refresh_failed";
  }
  if (
    text.includes("unsupported") ||
    text.includes("not supported") ||
    text.includes("no route") ||
    text.includes("route not found") ||
    text.includes("pair not found") ||
    text.includes("token not found")
  ) {
    return "agent_wallet_route_unsupported";
  }
  if (text.includes("mfa") && (text.includes("reject") || text.includes("denied") || text.includes("declined"))) {
    return "agent_wallet_mfa_rejected";
  }
  if (text.includes("mfa") && (text.includes("expired") || text.includes("timeout") || text.includes("timed out"))) {
    return "agent_wallet_mfa_expired";
  }
  if (
    text.includes("command timed out") ||
    text.includes("timed out after") ||
    text.includes("etimedout")
  ) {
    if (
      options?.executionBoundary === "guard-mode" ||
      text.includes("wallet requests watch") ||
      text.includes("guard mode")
    ) {
      return "agent_wallet_mfa_expired";
    }
    return "agent_wallet_execution_timeout";
  }
  if (text.includes("policy evaluation") && (text.includes("could not be completed") || text.includes("retry"))) {
    return "agent_wallet_policy_evaluation_failed";
  }
  if (
    text.includes("policy") ||
    text.includes("guard mode") ||
    text.includes("allowlist") ||
    text.includes("outflow") ||
    text.includes("not allowed") ||
    text.includes("unauthorized")
  ) {
    return "agent_wallet_policy_rejected";
  }
  if (text.includes("quote") && (text.includes("expired") || text.includes("stale"))) {
    return "agent_wallet_quote_expired";
  }
  if (
    text.includes("execute output did not include pollingid") ||
    text.includes("native agent wallet execute output did not include pollingid") ||
    text.includes("missing polling id for mfa request")
  ) {
    return "agent_wallet_execute_handle_missing";
  }
  if (
    text.includes("not authenticated") ||
    text.includes("unauthenticated") ||
    text.includes("auth_error") ||
    text.includes("fetch failed") ||
    text.includes("http 500") ||
    text.includes("http 502") ||
    text.includes("http 503") ||
    text.includes("http 504") ||
    text.includes("internal server error") ||
    text.includes("bad gateway") ||
    text.includes("service unavailable") ||
    text.includes("gateway timeout") ||
    text.includes("upstream") ||
    text.includes("agent wallet is unavailable") ||
    text.includes("wallet not found") ||
    text.includes("no wallet found") ||
    text.includes("enoent") ||
    text.includes("not recognized as an internal or external command")
  ) {
    return "agent_wallet_unavailable";
  }
  return "agent_wallet_execution_failed";
}

export function isInsufficientNativeGasFailure(error: unknown): boolean {
  const text = collectFailureText(error).toLowerCase();
  if (!text) {
    return false;
  }

  return (
    text.includes("insufficient funds for gas") ||
    text.includes("insufficient funds for intrinsic transaction cost") ||
    text.includes("insufficient native gas") ||
    (text.includes("not enough native") && text.includes("gas")) ||
    (text.includes("not enough") && text.includes("to cover gas"))
  );
}

function collectFailureText(value: unknown, depth = 0): string {
  if (depth > 3 || value === null || value === undefined) {
    return "";
  }
  if (typeof value === "string") {
    return value;
  }
  if (value instanceof SweepDustError) {
    return `${value.message}\n${collectFailureText(value.details, depth + 1)}`;
  }
  if (value instanceof Error) {
    return value.message;
  }
  if (Array.isArray(value)) {
    return value.map((item) => collectFailureText(item, depth + 1)).join("\n");
  }
  if (typeof value === "object") {
    return Object.values(value as Record<string, unknown>)
      .map((item) => collectFailureText(item, depth + 1))
      .join("\n");
  }
  return "";
}

function classifyQuoteFailureCodes(codes: ReadonlySet<string>): AgentWalletQuoteFailureCode | undefined {
  if (hasAnyCode(codes, ["INSUFFICIENT_NATIVE_GAS", "INSUFFICIENT_GAS", "INSUFFICIENT_FUNDS_FOR_GAS"])) {
    return insufficientNativeGasCode;
  }
  if (hasAnyCode(codes, [
    "ZERO_OUTPUT",
    "NO_OUTPUT",
    "NO_OUTPUT_AMOUNT",
    "ZERO_DESTINATION_AMOUNT",
    "DESTINATION_AMOUNT_ZERO",
    "OUTPUT_AMOUNT_ZERO",
  ])) {
    return "agent_wallet_quote_output_validation_failed";
  }
  if (hasAnyCode(codes, ["NO_QUOTES"])) {
    return "agent_wallet_liquidity_unavailable";
  }
  if (hasAnyCode(codes, [
    "CANNOT_SELL",
    "TOKEN_NOT_SELLABLE",
    "SELL_TOKEN_UNAVAILABLE",
    "ASSET_NOT_SELLABLE",
    "UNABLE_TO_SELL",
  ])) {
    return "agent_wallet_cannot_sell";
  }
  if (hasAnyCode(codes, [
    "TOKEN_NOT_FOUND",
    "NATIVE_ASSET_UNSUPPORTED",
    "NO_TRADE_DATA",
  ])) {
    return "agent_wallet_route_unsupported";
  }
  if (hasAnyCode(codes, [
    "MISSING_FLAG",
    "MISSING_INPUT",
    "MISSING_CHAIN",
    "MISSING_CHAIN_ID",
    "INVALID_CHAIN",
    "INVALID_INPUT",
    "INVALID_ASSET_ID",
    "MISSING_ASSET_IDS",
    "INVALID_SWAP_PARAMS",
    "MISSING_SWAP_PARAMS",
  ])) {
    return "agent_wallet_quote_validation_failed";
  }
  if (hasAnyCode(codes, [
    "QUOTE_NOT_FOUND",
    "QUOTE_EXPIRED",
    "EXPIRED_QUOTE",
    "QUOTE_HANDLE_EXPIRED",
    "QUOTE_STALE",
    "STALE_QUOTE",
  ])) {
    return "agent_wallet_quote_expired";
  }
  if (hasAnyCode(codes, ["QUOTE_PERSIST_FAILED"])) {
    return "agent_wallet_quote_handle_missing";
  }
  if (hasAnyCode(codes, [
    "ABORTED",
    "EXECUTE_FAILED",
    "STATUS_UNAVAILABLE",
    "SWAP_ERROR",
  ])) {
    return "agent_wallet_quote_failed";
  }
  if (hasAnyCode(codes, [
    "AUTH_FAILED",
    "AUTH_ERROR",
    "TOKEN_INVALID",
    "TOKEN_REFRESH_FAILED",
    "PAIRING_TIMEOUT",
    "PAIRING_EXPIRED",
    "INVALID_OTP",
    "MWP_TIMEOUT",
    "MWP_CANCELLED",
    "NO_AUTH_TOKEN",
    "NO_PROJECT_ID",
    "MISSING_PROJECT_ID",
    "NOT_INITIALIZED",
    "NO_WALLET",
    "WALLET_NOT_FOUND",
    "NETWORK_UNREACHABLE",
    "BRIDGE_API_ERROR",
  ])) {
    return "agent_wallet_unavailable";
  }
  return undefined;
}

function isCannotSellFailureText(text: string): boolean {
  return (
    text.includes("cannot sell") ||
    text.includes("can't sell") ||
    text.includes("not sellable") ||
    text.includes("sell token unavailable") ||
    text.includes("not able to sell") ||
    text.includes("unable to sell")
  );
}

function classifyExecutionFailureCodes(
  codes: ReadonlySet<string>,
): AgentWalletExecutionFailureCode | undefined {
  if (hasAnyCode(codes, ["INSUFFICIENT_NATIVE_GAS", "INSUFFICIENT_GAS", "INSUFFICIENT_FUNDS_FOR_GAS"])) {
    return insufficientNativeGasCode;
  }
  if (hasAnyCode(codes, ["ABORTED", "MWP_CANCELLED"])) {
    return "agent_wallet_user_cancelled";
  }
  if (hasAnyCode(codes, ["TOKEN_REFRESH_FAILED"])) {
    return "agent_wallet_backend_auth_refresh_failed";
  }
  if (hasAnyCode(codes, [
    "QUOTE_NOT_FOUND",
    "QUOTE_EXPIRED",
    "EXPIRED_QUOTE",
    "QUOTE_HANDLE_EXPIRED",
    "QUOTE_STALE",
    "STALE_QUOTE",
  ])) {
    return "agent_wallet_quote_expired";
  }
  if (hasAnyCode(codes, ["MISSING_QUOTE_ID", "QUOTE_PERSIST_FAILED"])) {
    return "agent_wallet_execute_handle_missing";
  }
  if (hasAnyCode(codes, [
    "NO_QUOTES",
    "TOKEN_NOT_FOUND",
    "NATIVE_ASSET_UNSUPPORTED",
    "NO_TRADE_DATA",
  ])) {
    return "agent_wallet_route_unsupported";
  }
  if (hasAnyCode(codes, [
    "CANNOT_SELL",
    "TOKEN_NOT_SELLABLE",
    "SELL_TOKEN_UNAVAILABLE",
    "ASSET_NOT_SELLABLE",
    "UNABLE_TO_SELL",
  ])) {
    return "agent_wallet_cannot_sell";
  }
  if (hasAnyCode(codes, ["INVALID_SWAP_PARAMS", "MISSING_SWAP_PARAMS", "EXECUTE_FAILED", "SWAP_ERROR"])) {
    return "agent_wallet_execution_failed";
  }
  if (hasAnyCode(codes, [
    "AUTH_FAILED",
    "AUTH_ERROR",
    "TOKEN_INVALID",
    "PAIRING_TIMEOUT",
    "PAIRING_EXPIRED",
    "INVALID_OTP",
    "MWP_TIMEOUT",
    "NO_AUTH_TOKEN",
    "NO_PROJECT_ID",
    "MISSING_PROJECT_ID",
    "NOT_INITIALIZED",
    "NO_WALLET",
    "WALLET_NOT_FOUND",
    "NETWORK_UNREACHABLE",
    "BRIDGE_API_ERROR",
    "STATUS_UNAVAILABLE",
  ])) {
    return "agent_wallet_unavailable";
  }
  return undefined;
}

function collectFailureCodes(value: unknown, depth = 0, output = new Set<string>()): ReadonlySet<string> {
  if (depth > 4 || value === null || value === undefined || output.size >= 16) {
    return output;
  }
  if (typeof value === "string") {
    const codePattern =
      /(?:^|[\r\n,{]\s*)["']?(?:code|errorCode|error_code)["']?\s*[:=]\s*["']?([a-z][a-z0-9_]{1,63})/gimu;
    for (const match of value.matchAll(codePattern)) {
      addFailureCode(output, match[1]);
    }
    return output;
  }
  if (value instanceof SweepDustError) {
    addFailureCode(output, value.code);
    collectFailureCodes(value.details, depth + 1, output);
    return output;
  }
  if (value instanceof Error) {
    const code = (value as Error & { code?: unknown }).code;
    if (typeof code === "string") {
      addFailureCode(output, code);
    }
    collectFailureCodes(value.message, depth + 1, output);
    return output;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectFailureCodes(item, depth + 1, output);
    }
    return output;
  }
  if (typeof value === "object") {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (["code", "errorCode", "error_code"].includes(key) && typeof item === "string") {
        addFailureCode(output, item);
      }
      collectFailureCodes(item, depth + 1, output);
    }
  }
  return output;
}

function addFailureCode(output: Set<string>, value: string | undefined): void {
  const normalized = value?.trim().toUpperCase();
  if (normalized && /^[A-Z][A-Z0-9_]{1,63}$/u.test(normalized) && output.size < 16) {
    output.add(normalized);
  }
}

function hasAnyCode(codes: ReadonlySet<string>, expected: readonly string[]): boolean {
  return expected.some((code) => codes.has(code));
}
