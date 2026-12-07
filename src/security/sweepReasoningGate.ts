import { isDeepStrictEqual } from "node:util";

import type { TokenRegistryMetadata } from "../config/tokenRegistry.js";
import { isBoundedUnsignedDecimalString } from "../domain/decimal.js";
import { SweepDustError } from "../domain/errors.js";
import type { SweepPlan } from "../domain/types.js";
import { validateExecutableSweepPlan } from "../executor/executionPlanValidator.js";
import type { ExecutionPlanValidationCheck } from "../executor/executionPlanValidator.js";
import { buildGuardModePolicyNotice, type GuardModePolicyNotice } from "../guard/guardPolicy.js";
import { buildSweepPreview, type SweepPreview } from "../output/sweepPresenter.js";
import { previewHash } from "./previewIntent.js";

export const sweepReasoningGateName = "sweep_reasoning_gate";

const safeHashPattern = /^[a-f0-9]{64}$/;

export type SweepReasoningGateVerdict = "ALLOW" | "BLOCK" | "UNCERTAIN";
export type SweepReasoningGateStage = "preflight" | "execution";
export type SweepReasoningGateCheckId =
  | "previewHash"
  | "tokenRegistryHash"
  | "settingsHash"
  | "currentPreview"
  | "planPreviewBinding"
  | "executionPlan";
export type SweepReasoningGateCheckStatus = "pass" | "block" | "uncertain" | "not_applicable";
export type SweepReasoningGateReasonCode =
  | "preview_hash_missing"
  | "preview_hash_invalid"
  | "preview_hash_mismatch"
  | "token_registry_hash_missing"
  | "token_registry_hash_invalid"
  | "token_registry_metadata_missing"
  | "token_registry_metadata_invalid"
  | "token_registry_hash_mismatch"
  | "settings_hash_missing"
  | "settings_hash_invalid"
  | "settings_hash_mismatch"
  | "execution_time_missing"
  | "execution_plan_preview_mismatch"
  | "execution_plan_invalid"
  | "execution_quote_expired"
  | "execution_quote_handle_invalid"
  | "execution_quote_selection_invalid"
  | "execution_quote_gas_economics_invalid"
  | "execution_raw_calldata"
  | "execution_fee_cap_exceeded"
  | "execution_total_cap_exceeded"
  | "execution_route_invalid"
  | "execution_balance_permission_invalid"
  | "execution_duplicate_asset";

export interface SweepReasoningGateCheck {
  id: SweepReasoningGateCheckId;
  status: SweepReasoningGateCheckStatus;
}

export interface SweepReasoningGateDecision {
  verdict: SweepReasoningGateVerdict;
  stage: SweepReasoningGateStage;
  mandateHash?: string;
  checks: SweepReasoningGateCheck[];
  reasonCodes: SweepReasoningGateReasonCode[];
}

export interface SweepReasoningGateInput {
  expectedPreviewHash: string | undefined;
  preview?: SweepPreview;
  plan?: SweepPlan;
  tokenRegistryHash: string | undefined;
  tokenRegistryMetadata: TokenRegistryMetadata | undefined;
  settingsHash?: string;
  nowUnixSeconds?: number;
}

export function evaluateSweepReasoningGate(input: SweepReasoningGateInput): SweepReasoningGateDecision {
  const stage: SweepReasoningGateStage = input.plan ? "execution" : "preflight";
  const checks: SweepReasoningGateCheck[] = [];
  const reasonCodes: SweepReasoningGateReasonCode[] = [];

  const previewHashValid = evaluateExpectedPreviewHash(input.expectedPreviewHash, checks, reasonCodes);
  evaluateTokenRegistryBinding(input, checks, reasonCodes);
  evaluateSettingsBinding(input, checks, reasonCodes);
  evaluateCurrentPreview(input, previewHashValid, checks, reasonCodes);
  evaluatePlanPreviewBinding(input, checks, reasonCodes);
  evaluateExecutionPlan(input, checks, reasonCodes);

  const mandateHash = previewHashValid && input.expectedPreviewHash ? input.expectedPreviewHash : undefined;
  return {
    verdict: verdictForChecks(checks),
    stage,
    ...(mandateHash ? { mandateHash } : {}),
    checks,
    reasonCodes,
  };
}

function evaluateSettingsBinding(
  input: SweepReasoningGateInput,
  checks: SweepReasoningGateCheck[],
  reasonCodes: SweepReasoningGateReasonCode[],
): void {
  if (!input.plan) {
    checks.push({ id: "settingsHash", status: "not_applicable" });
    return;
  }
  if (!input.settingsHash || !input.plan.settingsHash) {
    checks.push({ id: "settingsHash", status: "uncertain" });
    reasonCodes.push("settings_hash_missing");
    return;
  }
  if (!isSafeHash(input.settingsHash) || !isSafeHash(input.plan.settingsHash)) {
    checks.push({ id: "settingsHash", status: "block" });
    reasonCodes.push("settings_hash_invalid");
    return;
  }
  if (input.settingsHash !== input.plan.settingsHash) {
    checks.push({ id: "settingsHash", status: "block" });
    reasonCodes.push("settings_hash_mismatch");
    return;
  }
  checks.push({ id: "settingsHash", status: "pass" });
}

export function assertSweepReasoningGate(
  input: SweepReasoningGateInput,
  decision: SweepReasoningGateDecision = evaluateSweepReasoningGate(input),
): SweepReasoningGateDecision {
  if (decision.verdict === "ALLOW") {
    return decision;
  }

  throw reasoningGateError(input, decision);
}

function evaluateExpectedPreviewHash(
  expectedPreviewHash: string | undefined,
  checks: SweepReasoningGateCheck[],
  reasonCodes: SweepReasoningGateReasonCode[],
): boolean {
  if (!expectedPreviewHash) {
    checks.push({ id: "previewHash", status: "block" });
    reasonCodes.push("preview_hash_missing");
    return false;
  }
  if (!isSafeHash(expectedPreviewHash)) {
    checks.push({ id: "previewHash", status: "block" });
    reasonCodes.push("preview_hash_invalid");
    return false;
  }
  checks.push({ id: "previewHash", status: "pass" });
  return true;
}

function evaluateTokenRegistryBinding(
  input: SweepReasoningGateInput,
  checks: SweepReasoningGateCheck[],
  reasonCodes: SweepReasoningGateReasonCode[],
): boolean {
  if (!input.tokenRegistryHash) {
    checks.push({ id: "tokenRegistryHash", status: "uncertain" });
    reasonCodes.push("token_registry_hash_missing");
    return false;
  }
  if (!isSafeHash(input.tokenRegistryHash)) {
    checks.push({ id: "tokenRegistryHash", status: "block" });
    reasonCodes.push("token_registry_hash_invalid");
    return false;
  }
  if (!input.tokenRegistryMetadata) {
    checks.push({ id: "tokenRegistryHash", status: "uncertain" });
    reasonCodes.push("token_registry_metadata_missing");
    return false;
  }
  if (!isSafeHash(input.tokenRegistryMetadata.sha256)) {
    checks.push({ id: "tokenRegistryHash", status: "uncertain" });
    reasonCodes.push("token_registry_metadata_invalid");
    return false;
  }
  if (input.tokenRegistryHash !== input.tokenRegistryMetadata.sha256) {
    checks.push({ id: "tokenRegistryHash", status: "block" });
    reasonCodes.push("token_registry_hash_mismatch");
    return false;
  }
  checks.push({ id: "tokenRegistryHash", status: "pass" });
  return true;
}

function evaluateCurrentPreview(
  input: SweepReasoningGateInput,
  expectedPreviewHashValid: boolean,
  checks: SweepReasoningGateCheck[],
  reasonCodes: SweepReasoningGateReasonCode[],
): void {
  if (!input.preview) {
    checks.push({ id: "currentPreview", status: "not_applicable" });
    return;
  }
  if (!expectedPreviewHashValid || previewHash(input.preview) !== input.expectedPreviewHash) {
    checks.push({ id: "currentPreview", status: "block" });
    reasonCodes.push("preview_hash_mismatch");
    return;
  }
  checks.push({ id: "currentPreview", status: "pass" });
}

function evaluateExecutionPlan(
  input: SweepReasoningGateInput,
  checks: SweepReasoningGateCheck[],
  reasonCodes: SweepReasoningGateReasonCode[],
): void {
  if (!input.plan || input.plan.steps.length === 0) {
    checks.push({ id: "executionPlan", status: "not_applicable" });
    return;
  }
  if (input.nowUnixSeconds === undefined) {
    checks.push({ id: "executionPlan", status: "uncertain" });
    reasonCodes.push("execution_time_missing");
    return;
  }
  try {
    validateExecutableSweepPlan(input.plan, input.nowUnixSeconds);
    checks.push({ id: "executionPlan", status: "pass" });
  } catch (error) {
    checks.push({ id: "executionPlan", status: "block" });
    reasonCodes.push(executionPlanReasonCode(error));
  }
}

function evaluatePlanPreviewBinding(
  input: SweepReasoningGateInput,
  checks: SweepReasoningGateCheck[],
  reasonCodes: SweepReasoningGateReasonCode[],
): void {
  if (!input.plan || !input.preview) {
    checks.push({ id: "planPreviewBinding", status: "not_applicable" });
    return;
  }
  if (!isGuardModePolicyBoundToPlan(input.plan.policy, input.preview.guardModePolicy)) {
    checks.push({ id: "planPreviewBinding", status: "block" });
    reasonCodes.push("execution_plan_preview_mismatch");
    return;
  }
  const expectedPreview = buildSweepPreview(input.plan, {
    includeRaw: false,
    guardModePolicyNotice: input.preview.guardModePolicy,
  });
  const { scanCoverage: _scanCoverage, ...reviewedPreview } = input.preview;
  if (!isDeepStrictEqual(expectedPreview, reviewedPreview)) {
    checks.push({ id: "planPreviewBinding", status: "block" });
    reasonCodes.push("execution_plan_preview_mismatch");
    return;
  }
  checks.push({ id: "planPreviewBinding", status: "pass" });
}

export function isGuardModePolicyBoundToPlan(
  policy: SweepPlan["policy"],
  guardModePolicy: GuardModePolicyNotice | undefined,
): boolean {
  if (!guardModePolicy) {
    return false;
  }
  if (
    !isBoundedUnsignedDecimalString(policy.maxTotalSweepUsd) ||
    !isBoundedUnsignedDecimalString(policy.maxGasAndFeesUsd) ||
    !Number.isSafeInteger(policy.expiry?.validAfterUnixSeconds) ||
    !Number.isSafeInteger(policy.expiry?.validUntilUnixSeconds) ||
    policy.expiry.validUntilUnixSeconds <= policy.expiry.validAfterUnixSeconds
  ) {
    return false;
  }
  const policyTtlSeconds = policy.expiry.validUntilUnixSeconds - policy.expiry.validAfterUnixSeconds;
  const expectedNotice = buildGuardModePolicyNotice({
    userAccount: policy.userAccount,
    sourceChainIds: policy.sourceChainIds,
    maxDustUsdPerToken: "0",
    minNetProfitUsd: policy.minNetProfitUsd,
    maxTotalSweepUsd: policy.maxTotalSweepUsd,
    maxGasAndFeesUsd: policy.maxGasAndFeesUsd,
    policyTtlSeconds,
    expiryUnixSeconds: policy.expiry.validUntilUnixSeconds,
    bridgingAllowed: policy.sweepMode !== "per-chain-native",
    riskMode: "safe-only",
  });
  return isDeepStrictEqual(guardModePolicy, expectedNotice);
}

function executionPlanReasonCode(error: unknown): SweepReasoningGateReasonCode {
  if (!(error instanceof SweepDustError)) {
    return "execution_plan_invalid";
  }
  const check = error.details?.["check"] as ExecutionPlanValidationCheck | undefined;
  switch (check) {
    case "quote_expired":
      return "execution_quote_expired";
    case "quote_handle":
      return "execution_quote_handle_invalid";
    case "quote_selection":
      return "execution_quote_selection_invalid";
    case "quote_gas_economics":
      return "execution_quote_gas_economics_invalid";
    case "raw_calldata":
      return "execution_raw_calldata";
    case "fee_cap":
      return "execution_fee_cap_exceeded";
    case "total_cap":
      return "execution_total_cap_exceeded";
    case "route":
      return "execution_route_invalid";
    case "balance_permission":
      return "execution_balance_permission_invalid";
    case "duplicate_asset":
      return "execution_duplicate_asset";
    default:
      return "execution_plan_invalid";
  }
}

function verdictForChecks(checks: SweepReasoningGateCheck[]): SweepReasoningGateVerdict {
  if (checks.some((check) => check.status === "block")) {
    return "BLOCK";
  }
  if (checks.some((check) => check.status === "uncertain")) {
    return "UNCERTAIN";
  }
  return "ALLOW";
}

function reasoningGateError(input: SweepReasoningGateInput, decision: SweepReasoningGateDecision): SweepDustError {
  const reasonCode = decision.reasonCodes[0];
  const failedCheck = decision.checks.find((check) => check.status === "block" || check.status === "uncertain");
  const check = reasonCode === "preview_hash_mismatch" ? "previewHash" : failedCheck?.id ?? "executionPlan";
  const details = {
    gate: sweepReasoningGateName,
    check,
    verdict: decision.verdict,
    reasonCode,
    ...(reasonCode === "execution_quote_expired" ? { recoveryAction: "fresh_preview" } : {}),
  };

  if (reasonCode === "preview_hash_missing") {
    return new SweepDustError("Execute mode requires a reviewed preview hash", "PREVIEW_INTENT_INVALID", details);
  }
  if (reasonCode === "preview_hash_mismatch") {
    return new SweepDustError(
      "Preview intent no longer matches the current executable preview",
      "PREVIEW_INTENT_INVALID",
      {
        ...details,
        ...(input.expectedPreviewHash ? { expectedPreviewHash: input.expectedPreviewHash } : {}),
        ...(input.preview ? { receivedPreviewHash: previewHash(input.preview) } : {}),
      },
    );
  }
  if (reasonCode === "token_registry_hash_mismatch") {
    return new SweepDustError(
      "Execute mode token registry hash does not match the signed registry metadata",
      "PREVIEW_INTENT_INVALID",
      { ...details, field: "tokenRegistryHash" },
    );
  }
  if (check === "settingsHash") {
    return new SweepDustError(
      "Submitted sweep settings do not match the retained execution plan",
      "PREVIEW_INTENT_INVALID",
      { ...details, field: "settingsHash" },
    );
  }
  if (check === "executionPlan") {
    return new SweepDustError("Executable plan did not pass the sweep reasoning gate", "EXECUTION_FAILED", details);
  }
  return new SweepDustError("Execute mode requires a verified preview and token registry binding", "PREVIEW_INTENT_INVALID", details);
}

function isSafeHash(value: string): boolean {
  return safeHashPattern.test(value);
}
