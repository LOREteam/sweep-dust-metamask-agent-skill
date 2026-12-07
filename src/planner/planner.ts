import type {
  DustBalance,
  NormalizedQuote,
  SkipReason,
  SweepPlan,
  SweepPolicy,
  SweepStep,
  TokenExecutionEligibility,
  TokenRiskAssessment,
} from "../domain/types.js";
import {
  addDecimalStrings,
  compareDecimalStrings,
  expectedNetUsd,
} from "./profitability.js";
import { SweepDustError } from "../domain/errors.js";
import { tokenRiskAllowsQuoteAndExecution } from "../risk/riskEngine.js";

export interface PlanningCandidate {
  balance: DustBalance;
  risk: TokenRiskAssessment;
  policyFailureReason?: string | undefined;
  policyFailureDiagnosticCode?: string | undefined;
  policyFailureCode?: SkipReason["code"] | undefined;
  quote?: NormalizedQuote | undefined;
  quoteFailureReason?: string | undefined;
  quoteFailureCode?: string | undefined;
  quoteFailureDiagnosticDetails?: Record<string, string> | undefined;
}

export type SweepExecutionGroupBatchStatus =
  | "ready_when_supported"
  | "single_candidate"
  | "not_applicable";

export interface SweepExecutionGroup {
  id: string;
  sourceChainId: number;
  destinationChainId: number;
  stepIndexes: number[];
  stepCount: number;
  tokenStepCount: number;
  gasTopUpStepCount: number;
  nativeBridgeStepCount: number;
  batchCandidateStepCount: number;
  batchStatus: SweepExecutionGroupBatchStatus;
  currentExecutionMode: "sequential";
}

export function buildSweepExecutionGroups(
  plan: Pick<SweepPlan, "policy" | "steps">,
): SweepExecutionGroup[] {
  const grouped = new Map<number, number[]>();

  plan.steps.forEach((step, stepIndex) => {
    const sourceChainId = executionGroupChainId(step);
    const indexes = grouped.get(sourceChainId) ?? [];
    indexes.push(stepIndex);
    grouped.set(sourceChainId, indexes);
  });

  return [...grouped.entries()]
    .sort(([, leftIndexes], [, rightIndexes]) =>
      (leftIndexes[0] ?? Number.MAX_SAFE_INTEGER) -
        (rightIndexes[0] ?? Number.MAX_SAFE_INTEGER)
    )
    .map(([sourceChainId, stepIndexes]) => {
      const steps = stepIndexes.map((stepIndex) => plan.steps[stepIndex]!);
      const batchCandidateStepCount = steps.filter((step) => step.type === "swap").length;

      return {
        id: `source-chain:${sourceChainId}`,
        sourceChainId,
        destinationChainId: plan.policy.sweepMode === "per-chain-native"
          ? sourceChainId
          : plan.policy.destinationChainId,
        stepIndexes,
        stepCount: steps.length,
        tokenStepCount: steps.filter((step) => step.type === "swap" || step.type === "bridge").length,
        gasTopUpStepCount: steps.filter((step) => step.type === "gas_top_up").length,
        nativeBridgeStepCount: steps.filter((step) => step.type === "native_bridge").length,
        batchCandidateStepCount,
        batchStatus: batchCandidateStepCount >= 2
          ? "ready_when_supported"
          : batchCandidateStepCount === 1
            ? "single_candidate"
            : "not_applicable",
        currentExecutionMode: "sequential",
      };
    });
}

function executionGroupChainId(step: SweepStep): number {
  if (step.type === "swap") {
    return step.chainId;
  }
  if (step.type === "gas_top_up") {
    return step.destinationChainId;
  }
  return step.sourceChainId;
}

export function createSweepPlan(
  policy: SweepPolicy,
  candidates: PlanningCandidate[],
): SweepPlan {
  assertSweepPolicyRouteShape(policy);
  const sourceChainIds = new Set(policy.sourceChainIds);
  const steps: SweepPlan["steps"] = [];
  const skipped: SkipReason[] = [];
  let expectedNetProfitUsd = "0";
  let totalFeesUsd = "0";

  for (const candidate of deterministicPlanningCandidates(policy, candidates)) {
    const { balance, risk, quote } = candidate;

    if (!sourceChainIds.has(balance.chainId)) {
      skipped.push(skipReason(
        balance,
        "policy",
        "Token source chain is outside the selected source chains",
        "policy_source_chain",
      ));
      continue;
    }

    if (
      policy.sweepMode !== "per-chain-native" &&
      policy.destinationAsset !== "native" &&
      balance.chainId === policy.destinationChainId &&
      balance.token.toLowerCase() === policy.destinationAsset.toLowerCase()
    ) {
      skipped.push(skipReason(
        balance,
        "unsupported",
        "Balance is already the selected destination token",
        "unsupported",
      ));
      continue;
    }

    if (candidate.policyFailureReason) {
      skipped.push(skipReason(
        balance,
        candidate.policyFailureCode ?? "policy",
        candidate.policyFailureReason,
        candidate.policyFailureDiagnosticCode ?? "policy_scope",
      ));
      continue;
    }

    if (!tokenRiskAllowsQuoteAndExecution(risk)) {
      skipped.push(
        skipReason(
          balance,
          "risk",
          nonExecutableRiskReason(risk),
          "risk_not_executable",
          nonExecutableRiskAdmission(risk),
        ),
      );
      continue;
    }

    if (!quote) {
      skipped.push(skipReason(
        balance,
        "no_quote",
        candidate.quoteFailureReason ?? "No executable quote is available",
        noQuoteDiagnosticCode(candidate.quoteFailureCode),
        undefined,
        candidate.quoteFailureDiagnosticDetails,
      ));
      continue;
    }

    const candidateNet = expectedNetUsd({
      grossUsd: balance.usdValue,
      estimatedFeesUsd: quote.estimatedFeesUsd,
    });

    if (!policy.allowUneconomicSwaps && compareDecimalStrings(balance.usdValue, quote.estimatedFeesUsd) <= 0) {
      skipped.push(
        skipReason(
          balance,
          "not_profitable",
          `Expected net USD ${candidateNet} has no positive value after estimated fees`,
          "not_profitable",
        ),
      );
      continue;
    }

    if (!policy.allowUneconomicSwaps && compareDecimalStrings(candidateNet, policy.minNetProfitUsd) < 0) {
      skipped.push(
        skipReason(
          balance,
          "not_profitable",
          `Expected net USD ${candidateNet} is below minimum ${policy.minNetProfitUsd}`,
          "not_profitable",
        ),
      );
      continue;
    }

    if (compareDecimalStrings(quote.estimatedFeesUsd, policy.maxGasAndFeesUsd) > 0) {
      skipped.push(
        skipReason(
          balance,
          "policy",
          `Route fee ${quote.estimatedFeesUsd} USD would exceed per-operation fee cap ${policy.maxGasAndFeesUsd}`,
          "policy_fee_cap",
        ),
      );
      continue;
    }

    if (
      policy.maxTotalFeesUsd !== undefined &&
      compareDecimalStrings(addDecimalStrings(totalFeesUsd, quote.estimatedFeesUsd), policy.maxTotalFeesUsd) > 0
    ) {
      skipped.push(
        skipReason(
          balance,
          "policy",
          `Route fee ${quote.estimatedFeesUsd} USD would exceed batch fee cap ${policy.maxTotalFeesUsd}`,
          "policy_fee_cap",
        ),
      );
      continue;
    }

    totalFeesUsd = addDecimalStrings(totalFeesUsd, quote.estimatedFeesUsd);
    expectedNetProfitUsd = addDecimalStrings(expectedNetProfitUsd, candidateNet);

    if (policy.sweepMode === "per-chain-native" || balance.chainId === policy.destinationChainId) {
      steps.push({
        type: "swap",
        chainId: balance.chainId,
        balance,
        quote,
      });
    } else {
      steps.push({
        type: "bridge",
        sourceChainId: balance.chainId,
        destinationChainId: policy.destinationChainId,
        balance,
        quote,
      });
    }
  }

  return {
    policy,
    steps,
    skipped,
    expectedDestinationAmountRaw: 0n,
    expectedNetProfitUsd,
  };
}

function assertSweepPolicyRouteShape(policy: SweepPolicy): void {
  if (policy.sweepMode !== "single-destination") {
    return;
  }
  if (!Number.isSafeInteger(policy.destinationChainId) || policy.destinationChainId <= 0) {
    throw new SweepDustError("single-destination sweep requires an explicit destination chain", "INVARIANT_FAILED", {
      field: "destinationChainId",
      sweepMode: policy.sweepMode,
    });
  }
}

function deterministicPlanningCandidates(
  policy: Pick<SweepPolicy, "sourceChainIds">,
  candidates: PlanningCandidate[],
): PlanningCandidate[] {
  const sourceChainOrder = new Map(policy.sourceChainIds.map((chainId, index) => [chainId, index]));
  return [...candidates].sort((left, right) => {
    const leftChainOrder = sourceChainOrder.get(left.balance.chainId) ?? Number.MAX_SAFE_INTEGER;
    const rightChainOrder = sourceChainOrder.get(right.balance.chainId) ?? Number.MAX_SAFE_INTEGER;
    return leftChainOrder - rightChainOrder ||
      left.balance.chainId - right.balance.chainId ||
      left.balance.token.toLowerCase().localeCompare(right.balance.token.toLowerCase());
  });
}

export function noQuoteDiagnosticCode(code: string | undefined): string {
  switch (code) {
    case "preview_deadline":
      return "preview_deadline";
    case "insufficient_native_gas":
      return "no_quote_insufficient_native_gas";
    case "agent_wallet_unavailable":
      return "no_quote_agent_wallet_unavailable";
    case "agent_wallet_quote_timeout":
      return "no_quote_agent_wallet_timeout";
    case "agent_wallet_rate_limited":
      return "no_quote_agent_wallet_rate_limited";
    case "agent_wallet_cannot_sell":
      return "no_quote_agent_wallet_cannot_sell";
    case "agent_wallet_route_unsupported":
      return "no_quote_route_unsupported";
    case "agent_wallet_liquidity_unavailable":
      return "no_quote_liquidity_unavailable";
    case "agent_wallet_quote_identity_unverified":
      return "no_quote_agent_wallet_identity_unverified";
    case "agent_wallet_quote_validation_failed":
      return "no_quote_agent_wallet_validation_failed";
    case "agent_wallet_quote_amount_validation_failed":
      return "no_quote_agent_wallet_amount_validation_failed";
    case "agent_wallet_quote_source_amount_validation_failed":
      return "no_quote_agent_wallet_source_amount_validation_failed";
    case "agent_wallet_quote_destination_amount_validation_failed":
      return "no_quote_agent_wallet_destination_amount_validation_failed";
    case "agent_wallet_quote_token_validation_failed":
      return "no_quote_agent_wallet_token_validation_failed";
    case "agent_wallet_quote_option_validation_failed":
      return "no_quote_agent_wallet_option_validation_failed";
    case "agent_wallet_quote_route_validation_failed":
      return "no_quote_agent_wallet_route_validation_failed";
    case "agent_wallet_quote_fee_validation_failed":
      return "no_quote_agent_wallet_fee_validation_failed";
    case "agent_wallet_quote_fee_usd_validation_failed":
      return "no_quote_agent_wallet_fee_usd_validation_failed";
    case "agent_wallet_quote_network_fee_validation_failed":
      return "no_quote_agent_wallet_network_fee_validation_failed";
    case "agent_wallet_quote_network_fee_amount_validation_failed":
      return "no_quote_agent_wallet_network_fee_amount_validation_failed";
    case "agent_wallet_quote_network_fee_symbol_validation_failed":
      return "no_quote_agent_wallet_network_fee_symbol_validation_failed";
    case "agent_wallet_quote_network_fee_shape_validation_failed":
      return "no_quote_agent_wallet_network_fee_shape_validation_failed";
    case "agent_wallet_quote_gas_breakdown_validation_failed":
      return "no_quote_agent_wallet_gas_breakdown_validation_failed";
    case "agent_wallet_quote_fee_token_validation_failed":
      return "no_quote_agent_wallet_fee_token_validation_failed";
    case "agent_wallet_quote_slippage_validation_failed":
      return "no_quote_agent_wallet_slippage_validation_failed";
    case "agent_wallet_quote_candidate_set_validation_failed":
      return "no_quote_agent_wallet_candidate_set_validation_failed";
    case "agent_wallet_quote_output_validation_failed":
      return "no_quote_agent_wallet_output_validation_failed";
    case "agent_wallet_quote_security_warning":
      return "no_quote_agent_wallet_security_warning";
    case "agent_wallet_quote_expired":
      return "no_quote_agent_wallet_quote_expired";
    case "agent_wallet_quote_handle_missing":
      return "no_quote_agent_wallet_quote_handle_missing";
    case "agent_wallet_quote_command_exception":
      return "no_quote_agent_wallet_command_exception";
    case "agent_wallet_quote_command_failed":
      return "no_quote_agent_wallet_command_failed";
    case "agent_wallet_quote_failed":
      return "no_quote_agent_wallet_failed";
    default:
      return "no_quote_unavailable";
  }
}

function nonExecutableRiskReason(risk: TokenRiskAssessment): string {
  const reason = risk.reasons[0];
  return reason?.startsWith("Adaptive admission ")
    ? reason
    : `Risk level ${risk.level} is not executable by default`;
}

function nonExecutableRiskAdmission(
  risk: TokenRiskAssessment,
): Exclude<TokenExecutionEligibility, "AUTO_ELIGIBLE"> {
  if (risk.executionEligibility === "HARD_BLOCKED" || risk.executionEligibility === "TECHNICALLY_UNAVAILABLE") {
    return risk.executionEligibility;
  }
  if (risk.level === "unknown" || risk.level === "suspicious") {
    return "TECHNICALLY_UNAVAILABLE";
  }
  return "HARD_BLOCKED";
}

function skipReason(
  balance: DustBalance,
  code: SkipReason["code"],
  reason: string,
  diagnosticCode?: SkipReason["diagnosticCode"],
  admission?: Exclude<TokenExecutionEligibility, "AUTO_ELIGIBLE">,
  diagnosticDetails?: SkipReason["diagnosticDetails"],
): SkipReason {
  return {
    chainId: balance.chainId,
    token: balance.token,
    symbol: balance.symbol,
    code,
    reason,
    admission: admission ?? (code === "risk" ? "HARD_BLOCKED" : "TECHNICALLY_UNAVAILABLE"),
    ...(diagnosticCode ? { diagnosticCode } : {}),
    ...(diagnosticDetails && Object.keys(diagnosticDetails).length > 0 ? { diagnosticDetails } : {}),
  };
}
