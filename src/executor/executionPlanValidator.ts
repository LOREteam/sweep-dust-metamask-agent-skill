import { assertSafeAgentWalletId } from "../agentWallet/idValidation.js";
import type { AgentWalletExecuteBinding } from "../agentWallet/gateway.js";
import { isAgentWalletQuoteStrategy } from "../agentWallet/quoteStrategy.js";
import {
  decimalToRawAmountExact,
  isBoundedUnsignedDecimalString,
  parseUint256DecimalString,
} from "../domain/decimal.js";
import { SweepDustError } from "../domain/errors.js";
import type {
  AgentWalletGasEconomics,
  DustBalance,
  HexAddress,
  NormalizedQuote,
  SweepPlan,
  SweepStep,
} from "../domain/types.js";
import { SUPPORTED_CHAINS } from "../config/chains.js";
import { minimumRawAmountForSlippage } from "../config/slippage.js";
import {
  addDecimalStrings,
  compareDecimalStrings,
  expectedNetUsd,
} from "../planner/profitability.js";

export type ExecutionPlanValidationCheck =
  | "quote_expired"
  | "quote_handle"
  | "quote_selection"
  | "quote_gas_economics"
  | "raw_calldata"
  | "fee_cap"
  | "profitability"
  | "total_cap"
  | "route"
  | "balance_permission"
  | "duplicate_asset"
  | "execute_binding"
  | "slippage"
  | "invalid";

export function validateStoredSweepPlan(plan: SweepPlan): void {
  validateSweepPlanEnvelope(plan);
  if (plan.steps.length === 0) {
    return;
  }
  validateExecutableSweepPlan(plan, 0);
  for (const step of plan.steps) {
    assert(step.quote.raw === "", "Stored executable quote contains raw diagnostics");
  }
}

export function sweepPlanMovedUsdValue(plan: SweepPlan): string {
  return plan.steps.reduce(
    (total, step) => addDecimalStrings(total, stepMovedUsdValue(step)),
    "0",
  );
}

export function validateExecutableSweepPlan(
  plan: SweepPlan,
  nowUnixSeconds: number,
  executeBinding?: AgentWalletExecuteBinding,
): void {
  validateSweepPlanEnvelope(plan);
  assert(plan.steps.length > 0, "Executable sweep plan has no steps");
  if (executeBinding) {
    validateExecuteBinding(plan, executeBinding);
  }

  const quoteIds = new Set<string>();
  const tokenAssetKeys = new Set<string>();
  const gasTopUpTargetChainIds = new Set<number>();
  const nativeBridgeSourceChainIds = new Set<number>();
  let totalEstimatedFeesUsd = "0";

  for (const step of plan.steps) {
    assert(isRecord(step), "Executable plan step shape is invalid");
    assert(
      step.type === "swap" || step.type === "bridge" || step.type === "gas_top_up" || step.type === "native_bridge",
      "Executable plan step type is invalid",
    );
    assert(isRecord(step.quote), "Executable plan quote shape is invalid");
    validateQuoteEnvelope(step.quote, nowUnixSeconds);
    if (executeBinding) {
      validateQuoteSlippage(step.quote, executeBinding);
    }
    assert(!quoteIds.has(step.quote.agentWalletQuoteId), "Executable quote id must be unique inside a sweep plan");
    quoteIds.add(step.quote.agentWalletQuoteId);
    assert(
      compareDecimalStrings(step.quote.estimatedFeesUsd, plan.policy.maxGasAndFeesUsd) <= 0,
      "Executable step exceeds the policy per-operation gas and fee USD cap",
    );
    totalEstimatedFeesUsd = addDecimalStrings(totalEstimatedFeesUsd, step.quote.estimatedFeesUsd);
    if (step.type === "swap" || step.type === "bridge") {
      assertPositiveStepNetValue(
        step.balance.usdValue,
        step.quote.estimatedFeesUsd,
        plan.policy.minNetProfitUsd,
        plan.policy.allowUneconomicSwaps === true,
      );
    } else if (step.type === "native_bridge") {
      assertPositiveStepNetValue(
        step.estimatedUsdValue,
        step.quote.estimatedFeesUsd,
        plan.policy.minNetProfitUsd,
        step.routeRole === "source_native_consolidation" && plan.policy.allowUneconomicSwaps === true,
      );
    }
    if (step.type === "swap") {
      assertUniqueTokenAssetStep(step.balance, tokenAssetKeys);
      validateSwapStep(step, plan);
      continue;
    }

    if (step.type === "bridge") {
      assertUniqueTokenAssetStep(step.balance, tokenAssetKeys);
      validateBridgeStep(step, plan);
      continue;
    }

    if (step.type === "gas_top_up") {
      assert(
        !gasTopUpTargetChainIds.has(step.destinationChainId),
        "Executable plan contains duplicate native gas top-up targets",
      );
      gasTopUpTargetChainIds.add(step.destinationChainId);
    } else {
      assert(
        !nativeBridgeSourceChainIds.has(step.sourceChainId),
        "Executable plan contains duplicate native bridge sources",
      );
      nativeBridgeSourceChainIds.add(step.sourceChainId);
    }

    validateNativeRouteStep(step, plan);
  }

  if (plan.policy.maxTotalFeesUsd !== undefined) {
    assert(
      compareDecimalStrings(totalEstimatedFeesUsd, plan.policy.maxTotalFeesUsd) <= 0,
      "Executable plan exceeds the policy batch fee USD cap",
    );
  }

  if (plan.localGasSufficiencyChainIds !== undefined) {
    for (const chainId of plan.localGasSufficiencyChainIds) {
      assert(
        !gasTopUpTargetChainIds.has(chainId),
        "Executable plan cannot combine local gas sufficiency with a gas top-up on the same chain",
      );
      assert(
        !nativeBridgeSourceChainIds.has(chainId),
        "Executable plan cannot combine local gas sufficiency with a native bridge sourced from the same chain",
      );
    }
  }

  validateSourceNativeConsolidation(plan);

}

function assertPositiveStepNetValue(
  grossUsd: string,
  estimatedFeesUsd: string,
  minimumNetUsd: string,
  allowUneconomicSwaps: boolean,
): void {
  if (allowUneconomicSwaps) {
    assert(
      compareDecimalStrings(grossUsd, "0") > 0,
      "Executable step has no positive gross value",
    );
    return;
  }
  assert(
    compareDecimalStrings(grossUsd, estimatedFeesUsd) > 0,
    "Executable step has no positive net value after estimated fees",
  );
  assert(
    compareDecimalStrings(expectedNetUsd({ grossUsd, estimatedFeesUsd }), minimumNetUsd) >= 0,
    "Executable step net value is below the policy minimum",
  );
}

function validateSweepPlanEnvelope(plan: SweepPlan): void {
  assert(isRecord(plan), "Executable sweep plan shape is invalid");
  assert(isRecord(plan.policy), "Executable sweep policy shape is invalid");
  assert(Array.isArray(plan.steps), "Executable sweep plan steps are invalid");
  assert(Array.isArray(plan.skipped), "Executable sweep plan skipped entries are invalid");
  assert(plan.steps.length <= 520, "Executable sweep plan has too many steps");
  assert(typeof plan.expectedDestinationAmountRaw === "bigint" && plan.expectedDestinationAmountRaw >= 0n, "Executable sweep plan destination amount is invalid");
  assert(isBoundedUnsignedDecimalString(plan.expectedNetProfitUsd), "Executable sweep plan net value is invalid");
  validatePolicyEnvelope(plan.policy);
  if (plan.localGasSufficiencyChainIds !== undefined) {
    assert(
      Array.isArray(plan.localGasSufficiencyChainIds),
      "Executable sweep plan local gas sufficiency chains are invalid",
    );
    const seenLocalGasChains = new Set<number>();
    for (const chainId of plan.localGasSufficiencyChainIds) {
      assert(
        Number.isSafeInteger(chainId) &&
          chainId > 0 &&
          plan.policy.sourceChainIds.includes(chainId) &&
          !seenLocalGasChains.has(chainId),
        "Executable sweep plan local gas sufficiency chains are invalid",
      );
      seenLocalGasChains.add(chainId);
    }
  }
}

function validateExecuteBinding(plan: SweepPlan, binding: AgentWalletExecuteBinding): void {
  assert(binding.executionProvider === "metamask-agent-wallet", "Execute binding provider does not match the plan");
  assert(
    binding.serviceFee.enabled === false &&
      binding.serviceFee.bps === "0" &&
      binding.serviceFee.recipient === null &&
      binding.serviceFee.capUsd === "0",
    "Execute binding service fee does not match the plan",
  );
  assert(sameAddress(binding.userAccount, plan.policy.userAccount), "Execute binding account does not match the plan");
  assert(sameAddress(binding.recipient, plan.policy.recipient), "Execute binding recipient does not match the plan");
  assert(
    binding.policyExpiresAtUnixSeconds === plan.policy.expiry.validUntilUnixSeconds,
    "Execute binding expiry does not match the plan",
  );
  assert(sameChainScope(binding.sourceChainIds, plan.policy.sourceChainIds), "Execute binding source chains do not match the plan");
  assert(
    sameChainScope(binding.nativeGasFundingChainIds, plan.policy.nativeGasFundingChainIds),
    "Execute binding gas funding chains do not match the plan",
  );
  const sweepMode = plan.policy.sweepMode;
  assert(sweepMode === "single-destination" || sweepMode === "per-chain-native", "Execute binding sweep mode does not match the plan");
  assert(binding.sweepMode === sweepMode, "Execute binding sweep mode does not match the plan");
  if (sweepMode === "single-destination") {
    assert(binding.sweepMode === "single-destination", "Execute binding sweep mode does not match the plan");
    assert(binding.destinationChainId === plan.policy.destinationChainId, "Execute binding destination chain does not match the plan");
    assert(sameAddress(binding.destinationAsset, plan.policy.destinationAsset), "Execute binding destination asset does not match the plan");
    assert(binding.destinationSymbol === plan.policy.destinationSymbol, "Execute binding destination symbol does not match the plan");
  } else {
    assert(!("destinationChainId" in binding), "Per-chain native binding must not include a destination chain");
    assert(!("destinationAsset" in binding), "Per-chain native binding must not include a destination asset");
    assert(!("destinationSymbol" in binding), "Per-chain native binding must not include a destination symbol");
  }
  assert(binding.maxTotalSweepUsd === plan.policy.maxTotalSweepUsd, "Execute binding selected preview value does not match the plan");
  assert(binding.maxGasAndFeesUsd === plan.policy.maxGasAndFeesUsd, "Execute binding fee cap does not match the plan");
  assert(binding.allowUneconomicSwaps === (plan.policy.allowUneconomicSwaps === true), "Execute binding profitability mode does not match the plan");
  assert(
    sameQuoteStrategy(binding.quoteStrategy, plan.policy.quoteStrategy ?? []),
    "Execute binding quote strategy does not match the plan",
  );
  assert(bindingTokenPermissionsMatch(plan, binding), "Execute binding token permissions do not match the plan");
  assert(
    isBoundedUnsignedDecimalString(binding.maxDustUsdPerToken) &&
      isBoundedUnsignedDecimalString(binding.slippagePercent) &&
      isBoundedUnsignedDecimalString(binding.maxSlippagePercent) &&
      compareDecimalStrings(binding.slippagePercent, binding.maxSlippagePercent) <= 0 &&
      compareDecimalStrings(binding.maxSlippagePercent, "10") <= 0,
    "Execute binding slippage bounds are invalid",
  );
}

function validateQuoteSlippage(quote: NormalizedQuote, binding: AgentWalletExecuteBinding): void {
  assert(
    quote.slippagePercent !== undefined && isBoundedUnsignedDecimalString(quote.slippagePercent),
    "Executable quote is missing reviewed slippage",
  );
  assert(
    compareDecimalStrings(quote.slippagePercent, binding.maxSlippagePercent) <= 0,
    "Executable quote exceeds reviewed maximum slippage",
  );
  assert(
    sameQuoteStrategy(quote.quoteStrategy ?? [], binding.quoteStrategy),
    "Executable quote strategy does not match the reviewed strategy",
  );
}

function sameQuoteStrategy(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((criterion, index) => criterion === right[index]);
}

function sameChainScope(left: number[], right: number[]): boolean {
  return left.length === right.length && left.every((chainId) => right.includes(chainId));
}

function bindingTokenPermissionsMatch(plan: SweepPlan, binding: AgentWalletExecuteBinding): boolean {
  if (binding.tokenPermissions.length !== plan.policy.tokenPermissions.length) {
    return false;
  }
  return plan.policy.tokenPermissions.every((permission) => binding.tokenPermissions.some((candidate) =>
    candidate.chainId === permission.chainId &&
    sameAddress(candidate.token, permission.token) &&
    candidate.maxAmountRaw === permission.maxAmountRaw.toString() &&
    candidate.maxUsdValue === permission.maxUsdValue
  ));
}

function assertUniqueTokenAssetStep(balance: DustBalance, assetKeys: Set<string>): void {
  const key = `${balance.chainId}:${balance.token.toLowerCase()}`;
  assert(!assetKeys.has(key), "Executable plan contains duplicate token asset steps");
  assetKeys.add(key);
}

function validateQuoteEnvelope(quote: NormalizedQuote, nowUnixSeconds: number): void {
  assert(Number.isSafeInteger(quote.chainId) && quote.chainId > 0, "Executable quote chain is invalid");
  assert(isAsset(quote.sellToken) && isAsset(quote.buyToken), "Executable quote token shape is invalid");
  assert(isBoundedLabel(quote.sellSymbol) && isBoundedLabel(quote.buySymbol), "Executable quote symbol is invalid");
  assert(isBoundedUnsignedDecimalString(quote.sellAmountHuman), "Executable quote human amount is invalid");
  assert(typeof quote.sellAmountRaw === "bigint", "Executable quote sell amount shape is invalid");
  assert(typeof quote.valueRaw === "bigint", "Executable quote destination amount shape is invalid");
  assert(typeof quote.minBuyAmountRaw === "bigint", "Executable quote minimum amount shape is invalid");
  assert(typeof quote.estimatedGasRaw === "bigint", "Executable quote gas estimate shape is invalid");
  assert(Number.isSafeInteger(quote.expiresAtUnixSeconds), "Executable quote expiry is invalid");
  assert(typeof quote.agentWalletQuoteId === "string", "Executable quote id shape is invalid");
  assert(typeof quote.raw === "string", "Executable quote raw diagnostics shape is invalid");
  assert(
    quote.slippagePercent === undefined || isBoundedUnsignedDecimalString(quote.slippagePercent),
    "Executable quote slippage shape is invalid",
  );
  assert(
    quote.sourceUsdValue === undefined || isBoundedUnsignedDecimalString(quote.sourceUsdValue),
    "Executable quote source USD value is invalid",
  );
  assert(isAgentWalletQuoteStrategy(quote.quoteStrategy ?? []), "Executable quote strategy shape is invalid");
  if (quote.selection !== undefined) {
    validateQuoteSelection(quote);
    assert(
      quote.gasEconomics !== undefined,
      "Executable quote gas economics are required for an all-quotes selection",
    );
  }
  assert(
    quote.requiresApproval === undefined || typeof quote.requiresApproval === "boolean",
    "Executable quote approval flag is invalid",
  );
  assert(quote.provider === "metamask-agent-wallet", "Executable quote provider must be MetaMask Agent Wallet");
  assertSafeExecutableQuoteId(quote.agentWalletQuoteId);
  assert(quote.expiresAtUnixSeconds > nowUnixSeconds, "Executable quote has expired");
  assert(quote.sellAmountRaw > 0n, "Executable quote sell amount must be positive");
  assert(quote.valueRaw > 0n, "Executable quote destination amount must be positive");
  assert(quote.minBuyAmountRaw > 0n, "Executable quote minimum destination amount must be positive");
  assert(quote.minBuyAmountRaw <= quote.valueRaw, "Executable quote minimum output exceeds expected output");
  if (quote.slippagePercent !== undefined) {
    const reviewedMinimum = minimumRawAmountForSlippage(quote.valueRaw, quote.slippagePercent);
    assert(
      reviewedMinimum !== undefined && quote.minBuyAmountRaw >= reviewedMinimum,
      "Executable quote minimum output exceeds reviewed slippage",
    );
  }
  assert(quote.estimatedGasRaw >= 0n, "Executable quote gas estimate cannot be negative");
  assert(isBoundedUnsignedDecimalString(quote.estimatedFeesUsd), "Executable quote fees must be a bounded decimal");
  if (quote.gasEconomics !== undefined) {
    validateQuoteGasEconomics(quote);
  }

  const rawExecutionMaterialKeys = [
    "target",
    "data",
    "calldata",
    "selector",
    "spender",
    "recipient",
    "transactionRequest",
    "providerRequest",
  ];
  if (rawExecutionMaterialKeys.some((key) => {
    const value = (quote as unknown as Record<string, unknown>)[key];
    return value !== undefined && value !== null;
  })) {
    throw invalidPlan("Executable Agent Wallet quotes must not carry raw transaction calldata");
  }
}

function validateQuoteGasEconomics(quote: NormalizedQuote): void {
  const gas = quote.gasEconomics;
  assert(isRecord(gas), "Executable quote gas economics shape is invalid");
  assert(
    gas.paymentMode === "native"
      || gas.paymentMode === "gas-included"
      || gas.paymentMode === "gasless-relay",
    "Executable quote gas economics payment mode is invalid",
  );
  assert(typeof gas.gasSponsored === "boolean", "Executable quote gas economics sponsored flag is invalid");
  assert(typeof gas.gasIncluded === "boolean", "Executable quote gas economics included flag is invalid");
  assert(typeof gas.gasIncluded7702 === "boolean", "Executable quote gas economics 7702 flag is invalid");
  assert(
    typeof gas.sourceAssetHash === "string" && /^[a-f0-9]{64}$/u.test(gas.sourceAssetHash),
    "Executable quote gas economics source asset hash is invalid",
  );
  assert(
    gas.feeUsdCoverage === "complete" || gas.feeUsdCoverage === "network-fee-unpriced",
    "Executable quote gas economics USD coverage is invalid",
  );
  assert(
    isBoundedUnsignedDecimalString(gas.serviceFeeUsd)
      && isBoundedUnsignedDecimalString(gas.gaslessRelayFeeUsd),
    "Executable quote gas economics fee values are invalid",
  );
  const totalSourceAmount = parseUint256DecimalString(gas.totalSourceAmountRaw);
  const swapSourceAmount = parseUint256DecimalString(gas.swapSourceAmountRaw);
  assert(
    totalSourceAmount !== undefined
      && swapSourceAmount !== undefined
      && totalSourceAmount === quote.sellAmountRaw
      && swapSourceAmount > 0n
      && swapSourceAmount <= totalSourceAmount,
    "Executable quote gas economics source amounts are invalid",
  );
  assert(
    compareDecimalStrings(
      quote.estimatedFeesUsd,
      addDecimalStrings(gas.serviceFeeUsd, gas.gaslessRelayFeeUsd),
    ) >= 0,
    "Executable quote gas economics exceed the bound fee estimate",
  );

  if (gas.paymentMode === "native") {
    assert(
      !gas.gasIncluded && !gas.gasIncluded7702,
      "Executable quote gas economics native mode conflicts with gasless flags",
    );
    assert(
      gas.feeUsdCoverage === "complete",
      "Executable quote gas economics native fee coverage is invalid",
    );
    assert(gas.feeToken === undefined, "Executable quote gas economics native mode cannot use a fee token");
    assert(
      compareDecimalStrings(gas.gaslessRelayFeeUsd, "0") === 0,
      "Executable quote gas economics native mode cannot include a relay fee",
    );
    if (!isRecord(gas.networkFee)) {
      assert(
        compareDecimalStrings(quote.estimatedFeesUsd, gas.serviceFeeUsd) >= 0,
        "Executable quote provider-priced native fee exceeds the bound fee estimate",
      );
      return;
    }
    const networkFeeUsd = gas.networkFee.usd;
    assert(
      isBoundedUnsignedDecimalString(gas.networkFee.amount)
        && isBoundedLabel(gas.networkFee.symbol)
        && typeof networkFeeUsd === "string"
        && isBoundedUnsignedDecimalString(networkFeeUsd),
      "Executable quote gas economics native network fee is invalid",
    );
    assert(
      compareDecimalStrings(
        quote.estimatedFeesUsd,
        addDecimalStrings(gas.serviceFeeUsd, networkFeeUsd),
      ) >= 0,
      "Executable quote native network fee exceeds the bound fee estimate",
    );
    return;
  }

  assert(gas.networkFee === undefined, "Executable quote gas economics included mode cannot expose native network fee");
  assert(
    gas.feeUsdCoverage === "complete",
    "Executable quote gas economics included fee coverage is invalid",
  );
  if (gas.paymentMode === "gasless-relay") {
    assert(gas.gasIncluded7702, "Executable quote gas economics relay mode requires 7702");
  } else {
    assert(
      gas.gasIncluded && !gas.gasIncluded7702,
      "Executable quote gas economics included mode flags are invalid",
    );
  }

  const feeToken = gas.feeToken;
  const serviceFeeToken = gas.serviceFeeToken;
  if (compareDecimalStrings(gas.gaslessRelayFeeUsd, "0") > 0 || swapSourceAmount < totalSourceAmount) {
    assert(isRecord(feeToken), "Executable quote gas economics fee token is missing");
  }
  if (serviceFeeToken) {
    validateFeeToken(
      serviceFeeToken,
      quote,
      gas.sourceAssetHash,
      gas.serviceFeeUsd,
      "service fee token",
    );
  }
  if (feeToken) {
    validateFeeToken(
      feeToken,
      quote,
      undefined,
      gas.gaslessRelayFeeUsd,
      "fee token",
    );
  }
}

function validateFeeToken(
  feeToken: NonNullable<AgentWalletGasEconomics["feeToken"]>,
  quote: NormalizedQuote,
  expectedAssetHash: string | undefined,
  expectedUsd: string,
  label: string,
): void {
  assert(
    Number.isSafeInteger(feeToken.chainId) && feeToken.chainId === quote.chainId,
    `Executable quote gas economics ${label} chain is invalid`,
  );
  assert(
    isBoundedLabel(feeToken.symbol)
      && Number.isSafeInteger(feeToken.decimals)
      && feeToken.decimals >= 0
      && feeToken.decimals <= 36,
    `Executable quote gas economics ${label} metadata is invalid`,
  );
  const feeAmountRaw = parseUint256DecimalString(feeToken.amountRaw);
  assert(
    feeAmountRaw !== undefined
      && feeAmountRaw > 0n
      && isBoundedUnsignedDecimalString(feeToken.amount)
      && decimalToRawAmountExact(feeToken.amount, feeToken.decimals) === feeAmountRaw,
    `Executable quote gas economics ${label} amount is invalid`,
  );
  assert(
    isBoundedUnsignedDecimalString(feeToken.usd)
      && compareDecimalStrings(feeToken.usd, expectedUsd) === 0,
    `Executable quote gas economics ${label} USD value is invalid`,
  );
  assert(
    typeof feeToken.assetHash === "string"
      && /^[a-f0-9]{64}$/u.test(feeToken.assetHash)
      && (expectedAssetHash === undefined || feeToken.assetHash === expectedAssetHash),
    `Executable quote gas economics ${label} hash is invalid`,
  );
}

function validateQuoteSelection(quote: NormalizedQuote): void {
  const selection = quote.selection;
  assert(isRecord(selection), "Executable quote selection binding is invalid");
  assert(selection.mode === "all-quotes", "Executable quote selection mode is invalid");
  assert(
    Number.isSafeInteger(selection.candidateCount)
      && selection.candidateCount > 0
      && selection.candidateCount <= 64,
    "Executable quote selection candidate count is invalid",
  );
  assert(
    Number.isSafeInteger(selection.selectedIndex)
      && selection.selectedIndex >= 0
      && selection.selectedIndex < selection.candidateCount,
    "Executable quote selection index is invalid",
  );
  assert(
    typeof selection.candidateSetHash === "string" && /^[a-f0-9]{64}$/u.test(selection.candidateSetHash),
    "Executable quote selection candidate hash is invalid",
  );
  assert(
    typeof selection.selectedRouteHash === "string" && /^[a-f0-9]{64}$/u.test(selection.selectedRouteHash),
    "Executable quote selection route hash is invalid",
  );
  assert(
    isAgentWalletQuoteStrategy(selection.appliedStrategy) && selection.appliedStrategy.length > 0,
    "Executable quote selection strategy is invalid",
  );
  if ((quote.quoteStrategy ?? []).length > 0) {
    assert(
      sameQuoteStrategy(selection.appliedStrategy, quote.quoteStrategy ?? []),
      "Executable quote selection strategy drifted from reviewed strategy",
    );
  }
}

function assertSafeExecutableQuoteId(quoteId: string): void {
  try {
    assertSafeAgentWalletId(quoteId, "quoteId");
  } catch {
    throw invalidPlan("Executable quote id is not safe to submit");
  }
}

function validateSwapStep(
  step: Extract<SweepStep, { type: "swap" }>,
  plan: SweepPlan,
): void {
  assert(plan.policy.sourceChainIds.includes(step.chainId), "Swap source chain is not allowed by policy");
  assert(step.chainId === step.quote.chainId, "Swap quote chain must match the step chain");
  assert(step.balance.chainId === step.chainId, "Swap balance chain must match the step chain");
  validateTokenQuote(step.balance, step.quote, plan);
  if (step.routeRole === "source_native_consolidation" || plan.policy.sweepMode === "per-chain-native") {
    if (step.routeRole === "source_native_consolidation") {
      assert(plan.policy.sweepMode !== "per-chain-native", "Per-chain native sweep must not use source-native consolidation route role");
      assert(step.chainId !== plan.policy.destinationChainId, "Consolidation swap must run outside the destination chain");
    } else {
      assert(step.routeRole === undefined, "Per-chain native swap route role is invalid");
    }
    validateSourceChainNativeSwapQuote(step);
  } else {
    assert(step.routeRole === undefined, "Swap route role is invalid");
    if (
      plan.policy.destinationAsset !== "native" &&
      step.chainId === plan.policy.destinationChainId
    ) {
      assert(
        !sameAddress(step.balance.token, plan.policy.destinationAsset),
        "Executable swap destination token cannot match the source token on the destination chain",
      );
    }
    validateDestinationQuote(step.quote, plan);
  }
}

function validateSourceChainNativeSwapQuote(
  step: Extract<SweepStep, { type: "swap" }>,
): void {
  const sourceChain = SUPPORTED_CHAINS.find((chain) => chain.chainId === step.chainId);
  assert(sourceChain !== undefined, "Source-chain native swap source chain must be supported");
  assert(step.quote.buyToken === "native", "Per-chain native swap must buy source-chain native gas");
  assert(step.quote.buySymbol === sourceChain.nativeTokenSymbol, "Per-chain native swap symbol must match its source chain");
}

function validateBridgeStep(
  step: Extract<SweepStep, { type: "bridge" }>,
  plan: SweepPlan,
): void {
  assert(plan.policy.sweepMode !== "per-chain-native", "Per-chain native sweep must not include bridge steps");
  assert(step.sourceChainId !== step.destinationChainId, "Bridge source and destination chains must differ");
  assert(plan.policy.sourceChainIds.includes(step.sourceChainId), "Bridge source chain is not allowed by policy");
  assert(step.destinationChainId === plan.policy.destinationChainId, "Bridge destination chain must match the policy destination chain");
  assert(step.quote.chainId === step.sourceChainId, "Bridge quote chain must match the source chain");
  assert(step.balance.chainId === step.sourceChainId, "Bridge balance chain must match the source chain");
  validateTokenQuote(step.balance, step.quote, plan);
  validateDestinationQuote(step.quote, plan);
}

function validateNativeRouteStep(
  step: Extract<SweepStep, { type: "gas_top_up" | "native_bridge" }>,
  plan: SweepPlan,
): void {
  assert(step.sourceChainId !== step.destinationChainId, "Native route source and destination chains must differ");
  if (step.type === "gas_top_up") {
    const allowedFundingChainIds = new Set([
      ...plan.policy.sourceChainIds,
      ...plan.policy.nativeGasFundingChainIds,
      ...(plan.policy.sweepMode === "per-chain-native" ? [] : [plan.policy.destinationChainId]),
    ]);
    assert(
      allowedFundingChainIds.has(step.sourceChainId),
      "Native gas top-up funding chain is not allowed by policy",
    );
    assert(
      plan.policy.sourceChainIds.includes(step.destinationChainId),
      "Native gas top-up target chain must be selected by policy",
    );
  } else {
    assert(plan.policy.sweepMode !== "per-chain-native", "Per-chain native sweep must not include native bridge steps");
    assert(
      plan.policy.destinationAsset === "native",
      "Native surplus bridge destination token requires a native destination asset",
    );
    assert(
      step.routeRole === undefined || step.routeRole === "source_native_consolidation",
      "Native bridge route role is invalid",
    );
    assert(plan.policy.sourceChainIds.includes(step.sourceChainId), "Native surplus bridge source chain is not allowed by policy");
    assert(
      step.destinationChainId === plan.policy.destinationChainId,
      "Native surplus bridge destination chain must match the policy destination chain",
    );
  }
  assert(step.quote.chainId === step.sourceChainId, "Native route quote chain must match the source chain");
  assert(step.quote.sellToken === "native", "Native route quote must sell native gas");
  assert(step.quote.buyToken === "native", "Native route quote must buy native gas");
  assert(step.quote.sellSymbol === step.fromSymbol, "Native route quote sell symbol must match the route source symbol");
  assert(step.quote.buySymbol === step.toSymbol, "Native route quote buy symbol must match the route destination symbol");
  assert(step.quote.sellAmountHuman === step.amountHuman, "Native route quote amount must match the route amount");
  assert(
    step.quote.sellAmountRaw === nativeHumanToRaw(step.amountHuman),
    "Native route quote raw amount must match the route amount",
  );
  assert(isBoundedUnsignedDecimalString(step.estimatedUsdValue), "Native route estimated USD value must be bounded");
  if (step.type === "gas_top_up" &&
    (step.postExecutionReserveUsd !== undefined || step.dependentFeesUsd !== undefined)) {
    assert(
      step.targetReserveUsd !== undefined &&
        step.postExecutionReserveUsd !== undefined &&
        step.dependentFeesUsd !== undefined &&
        isBoundedUnsignedDecimalString(step.targetReserveUsd) &&
        isBoundedUnsignedDecimalString(step.postExecutionReserveUsd) &&
        isBoundedUnsignedDecimalString(step.dependentFeesUsd),
      "Native gas top-up reserve breakdown must be bounded",
    );
    assert(
      step.targetReserveUsd === addDecimalStrings(step.postExecutionReserveUsd, step.dependentFeesUsd),
      "Native gas top-up pre-execution target must preserve dependent fees and post-execution reserve",
    );
  }
}

function validateTokenQuote(balance: DustBalance, quote: NormalizedQuote, plan: SweepPlan): void {
  validateDustBalanceEnvelope(balance);
  assert(balance.rawBalanceState !== "unavailable", "Executable swap requires a resolved raw balance");
  assert(balance.executionEvidenceState !== "unverified", "Executable swap requires verified balance evidence");
  assert(
    Number.isSafeInteger(balance.decimals) && balance.decimals >= 0 && balance.decimals <= 36,
    "Executable swap balance decimals must be valid",
  );
  assert(sameAddress(quote.sellToken, balance.token), "Swap quote sell token must match the balance token");
  assert(quote.sellSymbol === balance.symbol, "Swap quote sell symbol must match the balance symbol");
  assert(quote.sellAmountRaw === balance.balanceRaw, "Swap quote sell amount must match the balance amount");
  assert(quote.sellAmountHuman === balance.humanAmount, "Swap quote human amount must match the balance amount");
  const permissions = plan.policy.tokenPermissions.filter(
    (candidate) => candidate.chainId === balance.chainId && sameAddress(candidate.token, balance.token),
  );
  assert(permissions.length === 1, "Executable swap requires exactly one reviewed token permission");
  const permission = permissions[0];
  assert(permission, "Executable swap token is not allowed by reviewed policy");
  assert(permission.symbol === balance.symbol, "Executable swap symbol does not match reviewed token permission");
  assert(permission.decimals === balance.decimals, "Executable swap decimals do not match reviewed token permission");
  assert(
    quote.sellAmountRaw <= permission.maxAmountRaw && compareDecimalStrings(balance.usdValue, permission.maxUsdValue) <= 0,
    "Executable swap exceeds reviewed token permission",
  );
}

function validatePolicyEnvelope(policy: SweepPlan["policy"]): void {
  assert(isHexAddress(policy.userAccount), "Executable sweep policy user account is invalid");
  assert(isHexAddress(policy.recipient), "Executable sweep policy recipient is invalid");
  assert(isSafeChainList(policy.sourceChainIds, false), "Executable sweep policy source chains are invalid");
  assert(isSafeChainList(policy.nativeGasFundingChainIds, true), "Executable sweep policy funding chains are invalid");
  const sweepMode = policy.sweepMode;
  assert(sweepMode === "single-destination" || sweepMode === "per-chain-native", "Executable sweep policy mode is invalid");
  if (sweepMode === "single-destination") {
    assert(Number.isSafeInteger(policy.destinationChainId) && policy.destinationChainId > 0, "Executable sweep policy destination chain is invalid");
    assert(isAsset(policy.destinationAsset), "Executable sweep policy destination asset is invalid");
    assert(isBoundedLabel(policy.destinationSymbol), "Executable sweep policy destination symbol is invalid");
  } else {
    assert(!("destinationChainId" in policy), "Per-chain native policy must not include a destination chain");
    assert(!("destinationAsset" in policy), "Per-chain native policy must not include a destination asset");
    assert(!("destinationSymbol" in policy), "Per-chain native policy must not include a destination symbol");
  }
  assert(Array.isArray(policy.tokenPermissions) && policy.tokenPermissions.length <= 512, "Executable sweep token permissions are invalid");
  assert(Array.isArray(policy.routerPermissions) && policy.routerPermissions.length <= 128, "Executable sweep router permissions are invalid");
  assert(Array.isArray(policy.bridgePermissions) && policy.bridgePermissions.length <= 128, "Executable sweep bridge permissions are invalid");
  assert(isBoundedUnsignedDecimalString(policy.maxTotalSweepUsd), "Executable sweep selected preview value is invalid");
  assert(isBoundedUnsignedDecimalString(policy.maxGasAndFeesUsd), "Executable sweep fee cap is invalid");
  if (policy.maxTotalFeesUsd !== undefined) {
    assert(isBoundedUnsignedDecimalString(policy.maxTotalFeesUsd), "Executable sweep batch fee cap is invalid");
  }
  assert(isBoundedUnsignedDecimalString(policy.minNetProfitUsd), "Executable sweep minimum net value is invalid");
  assert(isAgentWalletQuoteStrategy(policy.quoteStrategy ?? []), "Executable sweep quote strategy is invalid");
  assert(isRecord(policy.expiry), "Executable sweep policy expiry is invalid");
  assert(
    Number.isSafeInteger(policy.expiry.validAfterUnixSeconds) &&
      Number.isSafeInteger(policy.expiry.validUntilUnixSeconds) &&
      policy.expiry.validAfterUnixSeconds < policy.expiry.validUntilUnixSeconds &&
      Number.isSafeInteger(policy.expiry.maxExecutions) &&
      policy.expiry.maxExecutions > 0 &&
      policy.expiry.maxExecutions <= 100,
    "Executable sweep policy expiry is invalid",
  );
  for (const permission of policy.tokenPermissions) {
    assert(isRecord(permission), "Executable sweep token permission shape is invalid");
    assert(Number.isSafeInteger(permission.chainId) && permission.chainId > 0, "Executable sweep token permission chain is invalid");
    assert(isHexAddress(permission.token), "Executable sweep token permission address is invalid");
    assert(isBoundedLabel(permission.symbol), "Executable sweep token permission symbol is invalid");
    assert(Number.isSafeInteger(permission.decimals) && permission.decimals >= 0 && permission.decimals <= 36, "Executable sweep token permission decimals are invalid");
    assert(typeof permission.maxAmountRaw === "bigint" && permission.maxAmountRaw >= 0n, "Executable sweep token permission amount is invalid");
    assert(isBoundedUnsignedDecimalString(permission.maxUsdValue), "Executable sweep token permission USD cap is invalid");
  }
}

function validateDustBalanceEnvelope(balance: DustBalance): void {
  assert(isRecord(balance), "Executable balance shape is invalid");
  assert(Number.isSafeInteger(balance.chainId) && balance.chainId > 0, "Executable balance chain is invalid");
  assert(isHexAddress(balance.token), "Executable balance token is invalid");
  assert(isBoundedLabel(balance.symbol), "Executable balance symbol is invalid");
  assert(typeof balance.balanceRaw === "bigint" && balance.balanceRaw >= 0n, "Executable balance raw amount is invalid");
  assert(isBoundedUnsignedDecimalString(balance.humanAmount), "Executable balance human amount is invalid");
  assert(isBoundedUnsignedDecimalString(balance.usdValue), "Executable balance USD value is invalid");
  assert(typeof balance.isDust === "boolean", "Executable balance dust flag is invalid");
}

function isSafeChainList(value: unknown, allowEmpty: boolean): value is number[] {
  return Array.isArray(value) &&
    value.length <= 32 &&
    (allowEmpty || value.length > 0) &&
    value.every((chainId) => Number.isSafeInteger(chainId) && chainId > 0) &&
    new Set(value).size === value.length;
}

function isAsset(value: unknown): value is HexAddress | "native" {
  return value === "native" || isHexAddress(value);
}

function isHexAddress(value: unknown): value is HexAddress {
  return typeof value === "string" && /^0x[0-9a-fA-F]{40}$/u.test(value);
}

function isBoundedLabel(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 64 && !/[\u0000-\u001f\u007f]/u.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateDestinationQuote(quote: NormalizedQuote, plan: SweepPlan): void {
  assert(plan.policy.sweepMode !== "per-chain-native", "Per-chain native sweep must not validate against a final destination");
  assert(
    quote.buyToken === "native" && plan.policy.destinationAsset === "native" ||
      quote.buyToken !== "native" &&
        plan.policy.destinationAsset !== "native" &&
        sameAddress(quote.buyToken, plan.policy.destinationAsset),
    "Executable quote destination token must match policy destination asset",
  );
  assert(quote.buySymbol === plan.policy.destinationSymbol, "Executable quote destination symbol must match policy");
}

function stepMovedUsdValue(step: SweepStep): string {
  if (step.type === "native_bridge" && step.routeRole === "source_native_consolidation") {
    return "0";
  }
  if (step.type === "gas_top_up" || step.type === "native_bridge") {
    return step.estimatedUsdValue;
  }
  return step.balance.usdValue;
}

function validateSourceNativeConsolidation(plan: SweepPlan): void {
  const swapsByChain = new Map<number, Array<{ index: number; step: Extract<SweepStep, { type: "swap" }> }>>();
  const bridgesByChain = new Map<number, Array<{ index: number; step: Extract<SweepStep, { type: "native_bridge" }> }>>();
  plan.steps.forEach((step, index) => {
    if (step.type === "swap" && step.routeRole === "source_native_consolidation") {
      const entries = swapsByChain.get(step.chainId) ?? [];
      entries.push({ index, step });
      swapsByChain.set(step.chainId, entries);
    }
    if (step.type === "native_bridge" && step.routeRole === "source_native_consolidation") {
      const entries = bridgesByChain.get(step.sourceChainId) ?? [];
      entries.push({ index, step });
      bridgesByChain.set(step.sourceChainId, entries);
    }
  });

  const chainIds = new Set([...swapsByChain.keys(), ...bridgesByChain.keys()]);
  for (const chainId of chainIds) {
    const swaps = swapsByChain.get(chainId) ?? [];
    const bridges = bridgesByChain.get(chainId) ?? [];
    assert(swaps.length >= 1, "Consolidation route requires at least one source-token swap");
    assert(bridges.length === 1, "Consolidation route requires exactly one source-native bridge");
    const bridge = bridges[0]!;
    assert(swaps.every(({ index }) => index < bridge.index), "Consolidation bridge must follow its source-token swaps");
    const minimumNativeOutputRaw = swaps.reduce(
      (total, { step }) => total + step.quote.minBuyAmountRaw,
      0n,
    );
    assert(
      bridge.step.quote.sellAmountRaw === minimumNativeOutputRaw,
      "Consolidation bridge amount must equal the reviewed minimum source-native output",
    );
  }
}

function sameAddress(a: HexAddress | "native", b: HexAddress | "native"): boolean {
  if (a === "native" || b === "native") {
    return a === b;
  }
  return a.toLowerCase() === b.toLowerCase();
}

function nativeHumanToRaw(amountHuman: string): bigint {
  const raw = decimalToRawAmountExact(amountHuman, 18);
  assert(raw !== undefined, "Native route amount must be an exact bounded decimal");
  return raw;
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw invalidPlan(message);
  }
}

function invalidPlan(message: string): SweepDustError {
  return new SweepDustError(message, "EXECUTION_FAILED", {
    validation: "execution-plan",
    check: executionPlanValidationCheck(message),
  });
}

function executionPlanValidationCheck(message: string): ExecutionPlanValidationCheck {
  if (message.includes("quote has expired")) {
    return "quote_expired";
  }
  if (message.includes("raw transaction calldata")) {
    return "raw_calldata";
  }
  if (message.includes("quote id")) {
    return "quote_handle";
  }
  if (message.includes("quote selection")) {
    return "quote_selection";
  }
  if (message.includes("quote gas economics")) {
    return "quote_gas_economics";
  }
  if (message.includes("duplicate")) {
    return "duplicate_asset";
  }
  if (message.includes("slippage")) {
    return "slippage";
  }
  if (message.includes("Execute binding")) {
    return "execute_binding";
  }
  if (message.includes("gas and fee USD cap") || message.includes("batch fee USD cap")) {
    return "fee_cap";
  }
  if (message.includes("net value")) {
    return "profitability";
  }
  if (message.includes("total sweep USD cap")) {
    return "total_cap";
  }
  if (message.includes("chain") || message.includes("destination token")) {
    return "route";
  }
  if (message.includes("balance") || message.includes("token permission") || message.includes("token is not allowed")) {
    return "balance_permission";
  }
  return "invalid";
}
